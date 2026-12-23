import type { DetachedSessionCandidate } from "@/api/s2RunApi";
import { silanClient, SilanApiError, type DaemonSseEvent } from "@/api/silanClient";
import type { BotDirectTurnResponse, QuickSummonResponse, RuntimeTurnResponse } from "@/api/silanTypes";
import type { WorkspaceBootstrapResponse } from "@/api/workspaceTypes";
import { buildLiveAgentTurn, buildQuickSummonTurn, type StreamedTurnExtras } from "@/hooks/daemonMappers";
import {
  extractLiveTurnStreamMeta, loadPersistedThreadWithRuns, resolveDetachedTurnRequestOptions,
  type LiveTurnStreamMeta, type PersistedThreadLoadOptions, type PersistedThreadLoadResult,
} from "@/hooks/detachedRunSync";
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
  loadPersistedThreadWithRuns, MAX_TOTAL_ATTACHMENT_UTF8_BYTES, prepareLiveTurnInput,
  resolveNoteChipAttachments, scrubSecretsFixpoint,
  type LiveTurnStreamMeta, type NoteResolutionScope, type PersistedThreadLoadOptions,
  type PersistedThreadLoadResult, type PreparedLiveTurnInput, type ResolvedNoteAttachment, type SpaceScopeMeta,
};

export type LiveTurnDispatchSpaceMeta = SpaceScopeMeta & { spaceKind?: "personal" | "shared"; status?: string; archivedAtMs?: number | null };
export type DetachedTurnDisconnectReason = "local_detached" | "deduplicated_running" | "stream_disconnected";

export type LiveTurnDispatchParams = {
  prompt: string; speaker: Persona; spaceId: string | null; bots: BotRecord[];
  spaces?: readonly LiveTurnDispatchSpaceMeta[]; allowedSpaceIds?: readonly string[];
  chips?: AttachedChip[]; notesBySpace?: Record<string, SpaceNote[]>;
  conversationId?: string; includeArchived?: boolean; thinkingEffort?: string;
  streamKey?: string; signal?: AbortSignal;
  bootstrap?: WorkspaceBootstrapResponse | null; authSession?: DetachedSessionCandidate | null;
  detachedRunsClientEnabled?: boolean; detachedRunsServerEnabled?: boolean;
  clientRequestId?: string; onMeta?: (meta: LiveTurnStreamMeta) => void;
};

export type LiveTurnDispatchResult =
  | { ok: true; turn: Extract<ConversationTurn, { role: "agent" }>; conversationId?: string; autoAttachedBot: boolean; attachedBotName?: string; runId?: string | null }
  | { ok: false; error: string; detached?: true; detachedReason?: DetachedTurnDisconnectReason; runId?: string | null; conversationId?: string; turnId?: string | null; replayForbidden?: boolean; runStatus?: string };

export type StreamedTurnOutcome<T> =
  | { ok: true; payload: T; extras: StreamedTurnExtras; meta?: LiveTurnStreamMeta }
  | { ok: false; error: string; detached?: true; detachedReason?: DetachedTurnDisconnectReason; runId?: string | null; conversationId?: string; turnId?: string | null; replayForbidden?: boolean; runStatus?: string };

function scrubToolValue(v: unknown, depth = 0): unknown {
  if (typeof v === "string") return scrubSecretsFixpoint(v);
  if (depth > 4 || !v || typeof v !== "object") return v;
  if (Array.isArray(v)) return v.map((x) => scrubToolValue(x, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) out[k] = scrubToolValue(val, depth + 1);
  return out;
}

/** Normalizes tool calls (`arguments`/`args`) and redacts secrets BEFORE 240-char truncation (B5). */
export function normalizeAgentToolCall(raw: Record<string, unknown>, defaultStatus: AgentToolCallStatus = "requested"): AgentToolCall {
  const name = typeof raw.name === "string" && raw.name ? raw.name : "tool";
  const rawArgs = raw.arguments ?? raw.args;
  const args = rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs) ? (scrubToolValue(rawArgs) as Record<string, unknown>) : undefined;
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
  return { ...prev, ...incoming, status, arguments: incoming.arguments ?? prev.arguments, resultPreview: incoming.resultPreview ?? prev.resultPreview };
}

function upsertToolCall(list: AgentToolCall[], incoming: AgentToolCall): void {
  const idx = incoming.id ? list.findIndex((t) => t.id === incoming.id) : list.findIndex((t) => !t.id && t.name === incoming.name);
  if (idx >= 0) { list[idx] = mergeToolCall(list[idx], incoming); return; }
  list.push(incoming);
}

export function reconcileDoneToolCalls(streamed: readonly AgentToolCall[], rawModelTools: unknown): AgentToolCall[] | undefined {
  const merged: AgentToolCall[] = streamed.map((t) => ({ ...t }));
  if (Array.isArray(rawModelTools)) {
    for (const item of rawModelTools) {
      if (item && typeof item === "object") upsertToolCall(merged, normalizeAgentToolCall(item as Record<string, unknown>, "requested"));
    }
  }
  return merged.length > 0 ? merged : undefined;
}

export async function executeStreamedTurn<T extends RuntimeTurnResponse | BotDirectTurnResponse | QuickSummonResponse>(
  streamKey: string | undefined,
  spaceId: string | null,
  conversationId: string | undefined,
  signal: AbortSignal | undefined,
  run: (onEvent: (ev: DaemonSseEvent) => void) => Promise<void>,
  onMeta?: (meta: LiveTurnStreamMeta) => void,
): Promise<StreamedTurnOutcome<T>> {
  const store = streamKey ? useStreamStore.getState() : null;
  if (store && streamKey) store.startStream(streamKey, { spaceId, conversationId: conversationId ?? null });
  const st: {
    donePayload: T | null;
    streamError: string | null;
    errorReplayForbidden: boolean;
    errorRunStatus?: string;
    lastMeta: LiveTurnStreamMeta | null;
    dedupRunning: { runId: string | null; detail: string } | null;
    text: string;
    thinking: string;
    toolCalls: AgentToolCall[];
  } = { donePayload: null, streamError: null, errorReplayForbidden: false, lastMeta: null, dedupRunning: null, text: "", thinking: "", toolCalls: [] };

  const handleEvent = (ev: DaemonSseEvent) => {
    if (ev.type === "meta") {
      const meta = extractLiveTurnStreamMeta(ev, spaceId, conversationId);
      st.lastMeta = meta;
      if (store && streamKey) {
        const cur = useStreamStore.getState().buffers[streamKey];
        if (!cur || (!cur.text && !cur.thinking && cur.toolCalls.length === 0 && cur.liveSteps.length === 0 && !cur.runtimeNotice)) {
          store.startStream(streamKey, { turnId: meta.turnId, spaceId: meta.spaceId, conversationId: meta.conversationId, runId: meta.runId });
        } else if (meta.runId) store.setRunId(streamKey, meta.runId);
      }
      onMeta?.(meta);
    } else if (ev.type === "thinking_delta") {
      st.thinking += ev.delta;
      if (store && streamKey) store.appendThinkingDelta(streamKey, ev.delta);
    } else if (ev.type === "text_delta") {
      st.text += ev.delta;
      if (store && streamKey) store.appendTextDelta(streamKey, ev.delta);
    } else if (ev.type === "tool_call") {
      const normalized = normalizeAgentToolCall(ev.toolCall, "requested");
      upsertToolCall(st.toolCalls, normalized);
      if (store && streamKey) store.pushToolCall(streamKey, toStoreToolCall(normalized));
    } else if (ev.type === "tool_start") {
      if (store && streamKey) store.startToolStep(streamKey, { callId: ev.callId, toolName: ev.toolName, stepIndex: ev.stepIndex });
    } else if (ev.type === "tool_update") {
      if (store && streamKey) store.appendToolStepUpdate(streamKey, ev.callId, ev.delta);
    } else if (ev.type === "tool_end") {
      if (store && streamKey) store.finishToolStep(streamKey, { callId: ev.callId, toolName: ev.toolName, status: ev.status, durationMs: ev.durationMs, outputSha256: ev.outputSha256 });
    } else if (ev.type === "s2_status") {
      if (ev.runId && st.lastMeta && !st.lastMeta.runId) { st.lastMeta = { ...st.lastMeta, runId: ev.runId }; onMeta?.(st.lastMeta); }
      if (ev.kind === "deduplicated_running") st.dedupRunning = { runId: ev.runId ?? st.lastMeta?.runId ?? null, detail: ev.detail };
      if (store && streamKey) {
        if (ev.runId) store.setRunId(streamKey, ev.runId);
        store.setRuntimeNotice(streamKey, { kind: ev.kind, detail: ev.detail, attempt: ev.attempt, maxAttempts: ev.maxAttempts, atMs: Date.now() });
      }
    } else if (ev.type === "done") {
      const raw = ev.data as Record<string, unknown>;
      const finalText = typeof raw.replyText === "string" && raw.replyText.length > 0 ? raw.replyText : st.text;
      st.donePayload = { ...(raw as T), replyText: finalText };
      if (store && streamKey) store.completeStream(streamKey, finalText);
    } else if (ev.type === "error") {
      const msg = typeof ev.data.message === "string" && ev.data.message ? ev.data.message : typeof ev.data.error === "string" && ev.data.error ? ev.data.error : "流式响应中断";
      st.streamError = msg;
      if (ev.data.replayForbidden === true) st.errorReplayForbidden = true;
      if (typeof ev.data.runStatus === "string" && ev.data.runStatus) st.errorRunStatus = ev.data.runStatus;
      if (store && streamKey) store.failStream(streamKey, msg);
    }
  };

  const makeDetachedOutcome = (reason: DetachedTurnDisconnectReason, error: string, runIdOverride?: string | null): StreamedTurnOutcome<T> => {
    if (store && streamKey) store.clearStream(streamKey);
    return {
      ok: false, detached: true, detachedReason: reason, error,
      runId: runIdOverride !== undefined ? runIdOverride : (st.lastMeta?.runId ?? null),
      conversationId: st.lastMeta?.conversationId ?? undefined,
      turnId: st.lastMeta?.turnId ?? null,
    };
  };

  try {
    await run(handleEvent);
  } catch (err) {
    if (signal?.aborted) {
      if (st.lastMeta?.detached) return makeDetachedOutcome("local_detached", "已断开实时流，任务仍在后台运行");
      if (store && streamKey) store.clearStream(streamKey);
      return { ok: false, error: "已取消发送" };
    }
    if (st.lastMeta?.detached && !(err instanceof SilanApiError)) {
      return makeDetachedOutcome("stream_disconnected", "实时连接已断开，任务可能仍在后台运行，正在只读核对状态");
    }
    throw err;
  }

  if (signal?.aborted) {
    if (st.lastMeta?.detached) return makeDetachedOutcome("local_detached", "已断开实时流，任务仍在后台运行");
    if (store && streamKey) store.clearStream(streamKey);
    return { ok: false, error: "已取消发送" };
  }
  if (st.dedupRunning && !st.donePayload && !st.streamError) {
    return makeDetachedOutcome("deduplicated_running", st.dedupRunning.detail || "该请求已在后台运行中", st.dedupRunning.runId);
  }
  if (st.streamError) {
    return {
      ok: false, error: st.streamError,
      ...(st.lastMeta?.detached ? { runId: st.lastMeta.runId, conversationId: st.lastMeta.conversationId ?? undefined, turnId: st.lastMeta.turnId } : {}),
      ...(st.errorReplayForbidden ? { replayForbidden: true } : {}),
      ...(st.errorRunStatus ? { runStatus: st.errorRunStatus } : {}),
    };
  }
  if (st.donePayload) {
    const modelRes = "modelResult" in st.donePayload ? st.donePayload.modelResult : null;
    const thinking = modelRes?.thinking?.trim() ? modelRes.thinking : st.thinking.trim() ? st.thinking : undefined;
    const toolCalls = reconcileDoneToolCalls(st.toolCalls, modelRes?.toolCalls);
    return { ok: true, payload: st.donePayload, extras: { thinking, toolCalls, stopReason: modelRes?.stopReason }, ...(st.lastMeta ? { meta: st.lastMeta } : {}) };
  }
  if (st.lastMeta?.detached) {
    return makeDetachedOutcome("stream_disconnected", "实时连接已断开，任务可能仍在后台运行，正在只读核对状态");
  }
  const incompleteMsg = "流式连接在完成前中断";
  if (store && streamKey) store.failStream(streamKey, incompleteMsg);
  return { ok: false, error: incompleteMsg };
}

/** 100% Real Wave A Turn Dispatcher (Zero mock/fixture fallback; A3-2b double-gated detached turn opt-in). */
export async function dispatchLiveTurn(params: LiveTurnDispatchParams): Promise<LiveTurnDispatchResult> {
  const prepared = prepareLiveTurnInput({
    prompt: params.prompt, chips: params.chips, spaceId: params.spaceId, notesBySpace: params.notesBySpace,
    spaces: params.spaces, speaker: params.speaker, bots: params.bots, allowedSpaceIds: params.allowedSpaceIds,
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
        params.streamKey, null, params.conversationId, params.signal,
        (onEvent) => silanClient.streamBotDirectTurn(
          botId,
          { prompt: promptWithNotes, conversationId: params.conversationId, includeArchived: params.includeArchived, locale: "zh", ...thinkingOpt },
          onEvent, params.signal,
        ),
        params.onMeta,
      );
      if (!streamed.ok) return streamed;
      return { ok: true, turn: buildLiveAgentTurn(streamed.payload, streamed.extras), conversationId: streamed.payload.conversationId, autoAttachedBot: false };
    }

    if (params.spaceId) {
      const attachments = prepared.resolvedNotes.map((n) => n.attachment);
      const detachedOpt = resolveDetachedTurnRequestOptions({
        spaceId: params.spaceId, prompt: prepared.effectivePrompt, speaker: params.speaker, botId,
        bots: params.bots, spaces: params.spaces, bootstrap: params.bootstrap, session: params.authSession,
        clientEnabled: params.detachedRunsClientEnabled, serverEnabled: params.detachedRunsServerEnabled,
        clientRequestId: params.clientRequestId,
      });
      const streamed = await executeStreamedTurn<RuntimeTurnResponse>(
        params.streamKey, params.spaceId, params.conversationId, params.signal,
        (onEvent) => silanClient.streamRuntimeTurn(
          {
            spaceId: params.spaceId!, prompt: prepared.effectivePrompt, conversationId: params.conversationId,
            targetBotId: botId, includeArchived: params.includeArchived,
            ...(attachments.length > 0 ? { attachments } : {}),
            locale: "zh", ...thinkingOpt,
            ...(detachedOpt.enabled ? { detachOnDisconnect: true, clientRequestId: detachedOpt.clientRequestId } : {}),
          },
          onEvent, params.signal,
        ),
        params.onMeta,
      );
      if (!streamed.ok) return streamed;
      return {
        ok: true, turn: buildLiveAgentTurn(streamed.payload, streamed.extras),
        conversationId: streamed.payload.conversationId,
        autoAttachedBot: streamed.payload.autoAttachedBot === true,
        attachedBotName: streamed.payload.speaker?.botName,
        runId: streamed.meta?.runId ?? null,
      };
    }

    const qsText = appendNoteExcerptsToPrompt(prepared.effectivePrompt, prepared.resolvedNotes, 32_000);
    const streamed = await executeStreamedTurn<QuickSummonResponse>(
      params.streamKey, null, undefined, params.signal,
      (onEvent) => silanClient.quickSummonStream({ mode: "ask", text: qsText, locale: "zh" }, onEvent, params.signal),
      params.onMeta,
    );
    if (!streamed.ok) return streamed;
    return { ok: true, turn: buildQuickSummonTurn(streamed.payload, streamed.extras), autoAttachedBot: false };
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

export async function loadPersistedThreadTurns(thread: SessionThreadSummary, bots: readonly BotRecord[]): Promise<ConversationTurn[]> {
  return (await loadPersistedThreadWithRuns(thread, bots)).turns;
}
