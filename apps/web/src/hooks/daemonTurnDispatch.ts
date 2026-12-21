import { silanClient, type DaemonSseEvent } from "@/api/silanClient";
import type { BotDirectTurnResponse, QuickSummonResponse, RuntimeTurnResponse } from "@/api/silanTypes";
import { buildLiveAgentTurn, buildQuickSummonTurn, mapPersistedTurnsToConversation, type StreamedTurnExtras } from "@/hooks/daemonMappers";
import {
  appendNoteExcerptsToPrompt, MAX_TOTAL_ATTACHMENT_UTF8_BYTES, prepareLiveTurnInput, resolveActiveBot,
  resolveNoteChipAttachments, scrubSecretsFixpoint, type NoteResolutionScope, type PreparedLiveTurnInput,
  type ResolvedNoteAttachment, type SpaceScopeMeta,
} from "@/hooks/turnAttachments";
import { useStreamStore, type StreamingToolCall } from "@/stores/useStreamStore";
import type {
  AgentToolCall, AgentToolCallStatus, AttachedChip, BotRecord,
  ConversationTurn, Persona, SessionThreadSummary, SpaceNote,
} from "@/types/domain";

export {
  MAX_TOTAL_ATTACHMENT_UTF8_BYTES, prepareLiveTurnInput, resolveNoteChipAttachments, scrubSecretsFixpoint,
  type NoteResolutionScope, type PreparedLiveTurnInput, type ResolvedNoteAttachment, type SpaceScopeMeta,
};

export type LiveTurnDispatchParams = {
  prompt: string;
  speaker: Persona;
  spaceId: string | null;
  bots: BotRecord[];
  spaces?: readonly SpaceScopeMeta[];
  allowedSpaceIds?: readonly string[];
  chips?: AttachedChip[];
  notesBySpace?: Record<string, SpaceNote[]>;
  conversationId?: string;
  includeArchived?: boolean;
  thinkingEffort?: string;
  streamKey?: string;
  signal?: AbortSignal;
};

export type LiveTurnDispatchResult =
  | {
      ok: true;
      turn: Extract<ConversationTurn, { role: "agent" }>;
      conversationId?: string;
      autoAttachedBot: boolean;
      attachedBotName?: string;
    }
  | { ok: false; error: string };

function scrubToolValue(v: unknown, depth = 0): unknown {
  if (typeof v === "string") return scrubSecretsFixpoint(v);
  if (depth > 4 || !v || typeof v !== "object") return v;
  if (Array.isArray(v)) return v.map((x) => scrubToolValue(x, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) out[k] = scrubToolValue(val, depth + 1);
  return out;
}

/**
 * Normalizes tool calls across `pi-ai` (`arguments`) and legacy daemon (`args`).
 * Redacts secret-bearing args and full result previews BEFORE truncation (B5).
 */
export function normalizeAgentToolCall(
  raw: Record<string, unknown>,
  defaultStatus: AgentToolCallStatus = "requested",
): AgentToolCall {
  const name = typeof raw.name === "string" && raw.name ? raw.name : "tool";
  const rawArgs = raw.arguments ?? raw.args;
  const args =
    rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs)
      ? (scrubToolValue(rawArgs) as Record<string, unknown>)
      : undefined;

  let status: AgentToolCallStatus = defaultStatus;
  if (raw.status === "completed" || raw.status === "done") status = "completed";
  else if (raw.status === "failed" || raw.status === "error" || (typeof raw.error === "string" && raw.error)) status = "failed";
  else if (raw.status === "running") status = "running";
  else if (raw.status === "requested") status = "requested";
  else if (raw.result !== undefined) status = "completed";

  const rawPreview = typeof raw.result === "string" ? raw.result : typeof raw.error === "string" ? raw.error : undefined;
  const resultPreview = rawPreview !== undefined ? scrubSecretsFixpoint(rawPreview).slice(0, 240) : undefined;

  return { id: typeof raw.id === "string" ? raw.id : undefined, name, arguments: args, status, resultPreview };
}

const TOOL_STATUS_RANK: Record<AgentToolCallStatus, number> = { requested: 0, running: 1, completed: 2, failed: 2 };

function toStoreToolCall(tc: AgentToolCall): StreamingToolCall {
  const status: StreamingToolCall["status"] =
    tc.status === "completed" ? "done" : tc.status === "failed" ? "error" : tc.status === "running" ? "running" : "requested";
  return { id: tc.id, name: tc.name, args: tc.arguments, status, resultPreview: tc.resultPreview };
}

function mergeToolCall(prev: AgentToolCall, incoming: AgentToolCall): AgentToolCall {
  const status = TOOL_STATUS_RANK[incoming.status] >= TOOL_STATUS_RANK[prev.status] ? incoming.status : prev.status;
  return {
    ...prev,
    ...incoming,
    status,
    arguments: incoming.arguments ?? prev.arguments,
    resultPreview: incoming.resultPreview ?? prev.resultPreview,
  };
}

function upsertToolCall(list: AgentToolCall[], incoming: AgentToolCall): void {
  const idx = incoming.id
    ? list.findIndex((t) => t.id === incoming.id)
    : list.findIndex((t) => !t.id && t.name === incoming.name);
  if (idx >= 0) { list[idx] = mergeToolCall(list[idx], incoming); return; }
  list.push(incoming);
}

export function reconcileDoneToolCalls(
  streamed: readonly AgentToolCall[],
  rawModelTools: unknown,
): AgentToolCall[] | undefined {
  const merged: AgentToolCall[] = streamed.map((t) => ({ ...t }));
  if (Array.isArray(rawModelTools)) {
    for (const item of rawModelTools) {
      if (!item || typeof item !== "object") continue;
      upsertToolCall(merged, normalizeAgentToolCall(item as Record<string, unknown>, "requested"));
    }
  }
  return merged.length > 0 ? merged : undefined;
}

export async function executeStreamedTurn<
  T extends RuntimeTurnResponse | BotDirectTurnResponse | QuickSummonResponse,
>(
  streamKey: string | undefined,
  spaceId: string | null,
  conversationId: string | undefined,
  signal: AbortSignal | undefined,
  run: (onEvent: (ev: DaemonSseEvent) => void) => Promise<void>,
): Promise<{ ok: true; payload: T; extras: StreamedTurnExtras } | { ok: false; error: string }> {
  const store = streamKey ? useStreamStore.getState() : null;
  if (store && streamKey) {
    store.startStream(streamKey, { spaceId, conversationId: conversationId ?? null });
  }
  let donePayload: T | null = null;
  let streamError: string | null = null;
  let accumulatedText = "";
  let accumulatedThinking = "";
  const accumulatedToolCalls: AgentToolCall[] = [];

  const handleEvent = (ev: DaemonSseEvent) => {
    if (ev.type === "meta") {
      if (store && streamKey) {
        const runId = ev.runId ?? (typeof ev.data.runId === "string" && ev.data.runId ? ev.data.runId : null);
        const cur = useStreamStore.getState().buffers[streamKey];
        if (!cur || (!cur.text && !cur.thinking && cur.toolCalls.length === 0 && cur.liveSteps.length === 0 && !cur.runtimeNotice)) {
          store.startStream(streamKey, {
            turnId: typeof ev.data.turnId === "string" ? ev.data.turnId : null,
            spaceId: typeof ev.data.spaceId === "string" ? ev.data.spaceId : spaceId,
            conversationId:
              typeof ev.data.conversationId === "string" ? ev.data.conversationId : (conversationId ?? null),
            runId,
          });
        } else if (runId) {
          store.setRunId(streamKey, runId);
        }
      }
    } else if (ev.type === "thinking_delta") {
      accumulatedThinking += ev.delta;
      if (store && streamKey) store.appendThinkingDelta(streamKey, ev.delta);
    } else if (ev.type === "text_delta") {
      accumulatedText += ev.delta;
      if (store && streamKey) store.appendTextDelta(streamKey, ev.delta);
    } else if (ev.type === "tool_call") {
      const normalized = normalizeAgentToolCall(ev.toolCall, "requested");
      upsertToolCall(accumulatedToolCalls, normalized);
      if (store && streamKey) store.pushToolCall(streamKey, toStoreToolCall(normalized));
    } else if (ev.type === "tool_start") {
      if (store && streamKey) store.startToolStep(streamKey, { callId: ev.callId, toolName: ev.toolName, stepIndex: ev.stepIndex });
    } else if (ev.type === "tool_update") {
      if (store && streamKey) store.appendToolStepUpdate(streamKey, ev.callId, ev.delta);
    } else if (ev.type === "tool_end") {
      if (store && streamKey) store.finishToolStep(streamKey, { callId: ev.callId, toolName: ev.toolName, status: ev.status, durationMs: ev.durationMs, outputSha256: ev.outputSha256 });
    } else if (ev.type === "s2_status") {
      if (store && streamKey) {
        if (ev.runId) store.setRunId(streamKey, ev.runId);
        store.setRuntimeNotice(streamKey, { kind: ev.kind, detail: ev.detail, attempt: ev.attempt, maxAttempts: ev.maxAttempts, atMs: Date.now() });
      }
    } else if (ev.type === "done") {
      const raw = ev.data as Record<string, unknown>;
      const rawReply = typeof raw.replyText === "string" ? raw.replyText : "";
      const finalText = rawReply.length > 0 ? rawReply : accumulatedText;
      donePayload = { ...(raw as T), replyText: finalText };
      if (store && streamKey) store.completeStream(streamKey, finalText);
    } else if (ev.type === "error") {
      const msg =
        typeof ev.data.message === "string" && ev.data.message
          ? ev.data.message
          : typeof ev.data.error === "string" && ev.data.error
            ? ev.data.error
            : "流式响应中断";
      streamError = msg;
      if (store && streamKey) store.failStream(streamKey, msg);
    }
  };

  await run(handleEvent);
  if (signal?.aborted) {
    if (store && streamKey) store.clearStream(streamKey);
    return { ok: false, error: "已取消发送" };
  }
  if (streamError) return { ok: false, error: streamError };
  const finished = donePayload as T | null;
  if (finished) {
    const modelRes = "modelResult" in finished ? finished.modelResult : null;
    const thinking = modelRes?.thinking?.trim() ? modelRes.thinking : accumulatedThinking.trim() ? accumulatedThinking : undefined;
    const toolCalls = reconcileDoneToolCalls(accumulatedToolCalls, modelRes?.toolCalls);
    const stopReason = modelRes?.stopReason;
    return { ok: true, payload: finished, extras: { thinking, toolCalls, stopReason } };
  }
  const incompleteMsg = "流式连接在完成前中断";
  if (store && streamKey) store.failStream(streamKey, incompleteMsg);
  return { ok: false, error: incompleteMsg };
}

/**
 * 100% Real Wave A Turn Dispatcher (Zero mock/fixture fallback):
 * - Role persona without registered active Bot -> fails CLOSED
 * - Bot Home 1v1 (`spaceId === null && botId`) -> `POST /api/bots/:id/turn` (live SSE)
 * - Space turn (`spaceId !== null`) -> `POST /api/runtime/turn` (live SSE; `@Bot` & `@Note`)
 * - Unscoped Silan one-shot ask -> `POST /api/quick-summon` (`stream: true` w/ HTTP 400 fallback)
 */
export async function dispatchLiveTurn(params: LiveTurnDispatchParams): Promise<LiveTurnDispatchResult> {
  const prepared = prepareLiveTurnInput({
    prompt: params.prompt,
    chips: params.chips,
    spaceId: params.spaceId,
    notesBySpace: params.notesBySpace,
    spaces: params.spaces,
    speaker: params.speaker,
    bots: params.bots,
    allowedSpaceIds: params.allowedSpaceIds,
  });
  if (!prepared.ok) return prepared;

  const botId = resolveActiveBot(params.speaker, params.bots)?.id;
  if (params.speaker.isRole && !botId) {
    return { ok: false, error: `角色「${params.speaker.name}」未在宿主注册或已归档，已阻止回退至全知主脑` };
  }

  const thinkingOpt = params.thinkingEffort ? { thinkingEffort: params.thinkingEffort } : {};

  try {
    if (params.spaceId === null && botId) {
      const promptWithNotes = appendNoteExcerptsToPrompt(prepared.effectivePrompt, prepared.resolvedNotes, 180_000);
      const streamed = await executeStreamedTurn<BotDirectTurnResponse>(
        params.streamKey,
        null,
        params.conversationId,
        params.signal,
        (onEvent) =>
          silanClient.streamBotDirectTurn(
            botId,
            { prompt: promptWithNotes, conversationId: params.conversationId, includeArchived: params.includeArchived, locale: "zh", ...thinkingOpt },
            onEvent,
            params.signal,
          ),
      );
      if (!streamed.ok) return streamed;
      return {
        ok: true,
        turn: buildLiveAgentTurn(streamed.payload, streamed.extras),
        conversationId: streamed.payload.conversationId,
        autoAttachedBot: false,
      };
    }

    if (params.spaceId) {
      const attachments = prepared.resolvedNotes.map((n) => n.attachment);
      const streamed = await executeStreamedTurn<RuntimeTurnResponse>(
        params.streamKey,
        params.spaceId,
        params.conversationId,
        params.signal,
        (onEvent) =>
          silanClient.streamRuntimeTurn(
            {
              spaceId: params.spaceId!,
              prompt: prepared.effectivePrompt,
              conversationId: params.conversationId,
              targetBotId: botId,
              includeArchived: params.includeArchived,
              ...(attachments.length > 0 ? { attachments } : {}),
              locale: "zh",
              ...thinkingOpt,
            },
            onEvent,
            params.signal,
          ),
      );
      if (!streamed.ok) return streamed;
      return {
        ok: true,
        turn: buildLiveAgentTurn(streamed.payload, streamed.extras),
        conversationId: streamed.payload.conversationId,
        autoAttachedBot: streamed.payload.autoAttachedBot,
        attachedBotName: streamed.payload.speaker.botName,
      };
    }

    const qsText = appendNoteExcerptsToPrompt(prepared.effectivePrompt, prepared.resolvedNotes, 32_000);
    const streamed = await executeStreamedTurn<QuickSummonResponse>(
      params.streamKey,
      null,
      undefined,
      params.signal,
      (onEvent) =>
        silanClient.quickSummonStream(
          { mode: "ask", text: qsText, locale: "zh" },
          onEvent,
          params.signal,
        ),
    );
    if (!streamed.ok) return streamed;
    return {
      ok: true,
      turn: buildQuickSummonTurn(streamed.payload, streamed.extras),
      autoAttachedBot: false,
    };
  } catch (err) {
    if (params.signal?.aborted) {
      if (params.streamKey) useStreamStore.getState().clearStream(params.streamKey);
      return { ok: false, error: "已取消发送" };
    }
    const msg = err instanceof Error ? err.message : "本地宿主调用失败";
    if (params.streamKey) useStreamStore.getState().failStream(params.streamKey, msg);
    return { ok: false, error: msg };
  }
}

export async function loadPersistedThreadTurns(
  thread: SessionThreadSummary,
  bots: readonly BotRecord[],
): Promise<ConversationTurn[]> {
  if (!thread.conversationId) return [];
  if (thread.scopeKind === "space" && thread.spaceId) {
    const res = await silanClient.listSpaceTurns(thread.spaceId, { conversationId: thread.conversationId, limit: 100 });
    return mapPersistedTurnsToConversation(res.turns, { spaceId: thread.spaceId });
  }
  if (thread.scopeKind === "bot" && thread.botId) {
    const bot = bots.find((b) => b.id === thread.botId) ?? null;
    const res = await silanClient.listBotTurns(thread.botId, { conversationId: thread.conversationId, limit: 100 });
    return mapPersistedTurnsToConversation(res.turns, { spaceId: null, bot });
  }
  return [];
}
