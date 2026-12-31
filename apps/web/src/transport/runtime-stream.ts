import {
  recordDiagnosticHttpError,
  recordDiagnosticStreamError,
} from "../lib/diagnostics-collector.ts";
import type {
  TurnCitationView,
  TurnExecutionResult,
  TurnStreamEvent,
  TurnToolCallView,
} from "./api.ts";

export type RuntimeAllowedImageMime = "image/png" | "image/jpeg" | "image/webp" | "image/gif";

export type RuntimeTurnAttachmentPayload =
  | {
      readonly kind: "image";
      readonly mimeType: RuntimeAllowedImageMime;
      readonly dataBase64: string;
      readonly filename?: string;
    }
  | {
      readonly kind: "table";
      readonly format?: "csv" | "tsv";
      readonly text: string;
      readonly filename?: string;
      readonly maxPreviewRows?: number;
    }
  | {
      readonly kind: "pdf";
      readonly dataBase64: string;
      readonly filename?: string;
      readonly maxChars?: number;
    }
  | {
      readonly kind: "text";
      readonly format?: "text" | "markdown";
      readonly text: string;
      readonly filename?: string;
      readonly maxChars?: number;
    };

export interface RuntimeSubAgentStreamUpdate {
  readonly type: "subagent_update";
  readonly id: string;
  readonly agentName: string;
  readonly role?: string;
  readonly objective: string;
  readonly status: "running" | "done" | "error";
  readonly summary?: string;
  readonly durationMs?: number;
}

export type ExtendedTurnStreamEvent = TurnStreamEvent | RuntimeSubAgentStreamUpdate;

export interface RuntimeTurnRequest {
  readonly spaceId: string;
  readonly conversationId?: string;
  readonly prompt: string;
  readonly provider?: string;
  readonly providerId?: string;
  readonly modelId?: string;
  readonly thinkingEffort?: "off" | "low" | "medium" | "high";
  readonly attachments?: readonly RuntimeTurnAttachmentPayload[];
  readonly detachOnDisconnect?: boolean;
  readonly clientRequestId?: string;
  readonly signal?: AbortSignal;
  readonly url?: string;
  readonly credentials?: RequestCredentials;
  readonly headers: HeadersInit;
  readonly onStreamEvent?: (ev: ExtendedTurnStreamEvent) => void;
  readonly createError: (message: string, status: number, code?: string, body?: unknown) => Error;
}

function normalizeCitations(rawList: unknown): TurnCitationView[] {
  if (!Array.isArray(rawList)) return [];
  const out: TurnCitationView[] = [];
  rawList.forEach((entry, idx) => {
    if (typeof entry === "string" && entry.trim()) {
      out.push({ id: `cit_${idx}`, title: entry.trim() });
    } else if (entry && typeof entry === "object") {
      const rec = entry as Record<string, unknown>;
      const title =
        (typeof rec.title === "string" && rec.title) ||
        (typeof rec.label === "string" && rec.label) ||
        "";
      if (title) {
        out.push({
          id: typeof rec.id === "string" ? rec.id : `cit_${idx}`,
          title,
          scope: typeof rec.scope === "string" ? rec.scope : undefined,
          evidenceQuote: typeof rec.evidenceQuote === "string" ? rec.evidenceQuote : undefined,
        });
      }
    }
  });
  return out;
}

function findMatchingStreamCallId(
  map: Map<string, TurnToolCallView>,
  rawCallId: unknown,
  toolName: string,
  preferRunningOnly: boolean,
): string {
  if (typeof rawCallId === "string" && rawCallId.trim()) {
    return rawCallId.trim();
  }
  const entries = [...map.values()];
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const item = entries[i]!;
    if (item.toolName === toolName && (!preferRunningOnly || item.status === "running")) {
      return item.callId;
    }
  }
  return `tc_${map.size}`;
}

function mergeToolCallArray(
  map: Map<string, TurnToolCallView>,
  rawList: unknown,
): void {
  if (!Array.isArray(rawList)) return;
  rawList.forEach((item, idx) => {
    if (!item || typeof item !== "object") return;
    const rec = item as Record<string, unknown>;
    const toolName =
      (typeof rec.toolName === "string" && rec.toolName.trim()) ||
      (typeof rec.name === "string" && rec.name.trim()) ||
      "tool";
    const explicitId =
      typeof rec.callId === "string" && rec.callId.trim()
        ? rec.callId.trim()
        : typeof rec.id === "string" && rec.id.trim()
          ? rec.id.trim()
          : null;
    const callId = explicitId ?? findMatchingStreamCallId(map, null, toolName, false) ?? `tc_${idx}`;
    const prev = map.get(callId);
    const statusRaw = typeof rec.status === "string" ? rec.status : prev?.status ?? "ok";
    const status: TurnToolCallView["status"] =
      statusRaw === "running" ||
      statusRaw === "ok" ||
      statusRaw === "error" ||
      statusRaw === "blocked" ||
      statusRaw === "suspended"
        ? statusRaw
        : "ok";
    const effectRaw = typeof rec.effectClass === "string" ? rec.effectClass : prev?.effectClass;
    const effectClass: TurnToolCallView["effectClass"] =
      effectRaw === "pure_read" || effectRaw === "reversible" || effectRaw === "irreversible"
        ? effectRaw
        : undefined;
    map.set(callId, {
      callId,
      toolName: toolName !== "tool" ? toolName : (prev?.toolName ?? "tool"),
      status,
      effectClass,
      durationMs: typeof rec.durationMs === "number" ? rec.durationMs : prev?.durationMs,
      arguments:
        rec.arguments && typeof rec.arguments === "object"
          ? (rec.arguments as Record<string, unknown>)
          : prev?.arguments,
      outputPreview:
        typeof rec.outputPreview === "string" ? rec.outputPreview : prev?.outputPreview,
      errorText: typeof rec.errorText === "string" ? rec.errorText : prev?.errorText,
    });
  });
}

function normalizeToolCalls(
  raw: Record<string, unknown>,
  modelResult: Record<string, unknown> | null,
  s2Trace: Record<string, unknown> | null,
  streamed?: readonly TurnToolCallView[],
): TurnToolCallView[] {
  const map = new Map<string, TurnToolCallView>();
  for (const tc of streamed ?? []) map.set(tc.callId, tc);

  mergeToolCallArray(map, modelResult?.toolCalls);
  mergeToolCallArray(map, raw.toolCalls);
  mergeToolCallArray(map, s2Trace?.toolCalls);

  return [...map.values()];
}

function extractModifiedNoteIds(
  raw: Record<string, unknown>,
  s2Trace: Record<string, unknown> | null,
): string[] {
  const ids = new Set<string>();
  if (Array.isArray(raw.modifiedNoteIds)) {
    for (const id of raw.modifiedNoteIds) {
      if (typeof id === "string" && id.trim()) ids.add(id.trim());
    }
  }
  if (Array.isArray(raw.touchedNotes)) {
    for (const item of raw.touchedNotes) {
      if (item && typeof item === "object") {
        const noteId = (item as Record<string, unknown>).noteId;
        if (typeof noteId === "string" && noteId.trim()) ids.add(noteId.trim());
      }
    }
  }
  if (Array.isArray(s2Trace?.toolCalls)) {
    for (const call of s2Trace.toolCalls) {
      if (!call || typeof call !== "object") continue;
      const rec = call as Record<string, unknown>;
      if (
        (rec.toolName === "note_patch_blocks" || rec.toolName === "note_create") &&
        rec.status === "ok" &&
        typeof rec.noteId === "string" &&
        rec.noteId.trim()
      ) {
        ids.add(rec.noteId.trim());
      }
    }
  }
  return [...ids];
}

function extractBatchIds(
  raw: Record<string, unknown>,
  s2Trace: Record<string, unknown> | null,
): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  const push = (val: unknown) => {
    if (typeof val === "string" && val.trim() && !seen.has(val.trim())) {
      seen.add(val.trim());
      ids.push(val.trim());
    }
  };
  if (Array.isArray(raw.batchIds)) {
    for (const id of raw.batchIds) push(id);
  }
  if (Array.isArray(s2Trace?.batchIds)) {
    for (const id of s2Trace.batchIds) push(id);
  }
  push(raw.batchId);
  return ids;
}

export function isSubAgentToolName(toolName: string): boolean {
  return (
    toolName.startsWith("subtask_") ||
    toolName.startsWith("subagent_") ||
    toolName.startsWith("collaboration_") ||
    toolName === "bot_delegate" ||
    toolName === "delegate_subtask"
  );
}

export function deriveSubAgentFromToolStep(
  callId: string,
  toolName: string,
  status: TurnToolCallView["status"],
  args?: Record<string, unknown>,
  outputPreview?: string,
  durationMs?: number,
): RuntimeSubAgentStreamUpdate | null {
  if (!isSubAgentToolName(toolName)) return null;
  const agentName =
    (typeof args?.botName === "string" && args.botName.trim()) ||
    (typeof args?.agentName === "string" && args.agentName.trim()) ||
    (typeof args?.role === "string" && args.role.trim()) ||
    (typeof args?.handle === "string" && `@${args.handle.trim()}`) ||
    "子智能体协作者";
  const role =
    typeof args?.role === "string" && args.role.trim()
      ? args.role.trim()
      : typeof args?.discipline === "string" && args.discipline.trim()
        ? args.discipline.trim()
        : undefined;
  const objective =
    (typeof args?.objective === "string" && args.objective.trim()) ||
    (typeof args?.task === "string" && args.task.trim()) ||
    (typeof args?.prompt === "string" && args.prompt.trim()) ||
    (typeof args?.goal === "string" && args.goal.trim()) ||
    (typeof args?.title === "string" && args.title.trim()) ||
    "执行子任务协作分析";
  const mappedStatus: RuntimeSubAgentStreamUpdate["status"] =
    status === "running" ? "running" : status === "ok" ? "done" : "error";

  return {
    type: "subagent_update",
    id: callId,
    agentName,
    role,
    objective,
    status: mappedStatus,
    summary: outputPreview,
    durationMs,
  };
}

export function normalizeTurnPayload(
  raw: Record<string, unknown>,
  fallbackConversationId: string | undefined,
  streamed?: {
    readonly reply?: string;
    readonly thinking?: string;
    readonly thinkingDurationMs?: number;
    readonly toolCalls?: readonly TurnToolCallView[];
    readonly citations?: readonly TurnCitationView[];
  },
): TurnExecutionResult {
  const modelResult =
    raw.modelResult && typeof raw.modelResult === "object"
      ? (raw.modelResult as Record<string, unknown>)
      : null;

  const s2Trace =
    raw.s2Trace && typeof raw.s2Trace === "object"
      ? (raw.s2Trace as Record<string, unknown>)
      : null;

  const speaker =
    raw.speaker && typeof raw.speaker === "object"
      ? (raw.speaker as Record<string, unknown>)
      : null;

  const reply =
    (typeof raw.replyText === "string" && raw.replyText) ||
    (typeof modelResult?.text === "string" && modelResult.text) ||
    (typeof raw.reply === "string" && raw.reply) ||
    (typeof raw.assistantText === "string" && raw.assistantText) ||
    (typeof raw.text === "string" && raw.text) ||
    (streamed?.reply && streamed.reply.length > 0 ? streamed.reply : "") ||
    "";

  const thinking =
    (typeof modelResult?.thinking === "string" && modelResult.thinking) ||
    (typeof raw.thinkingText === "string" && raw.thinkingText) ||
    (typeof raw.thinking === "string" && raw.thinking) ||
    (streamed?.thinking && streamed.thinking.trim() ? streamed.thinking : undefined);

  const thinkingDurationMs =
    typeof raw.thinkingDurationMs === "number"
      ? raw.thinkingDurationMs
      : streamed?.thinkingDurationMs;

  const conversationId =
    typeof raw.conversationId === "string"
      ? raw.conversationId
      : (fallbackConversationId ?? `conv_${Date.now()}`);

  const isLocalFallback =
    raw.mode === "local_context_only" ||
    raw.fallback === true ||
    raw.mode === "local_fallback";

  const spendRecord =
    modelResult?.spendRecord && typeof modelResult.spendRecord === "object"
      ? (modelResult.spendRecord as Record<string, unknown>)
      : null;
  const usageObj =
    modelResult?.usage && typeof modelResult.usage === "object"
      ? (modelResult.usage as Record<string, unknown>)
      : null;

  const pricingUnknown =
    spendRecord?.pricingStatus === "unknown" || spendRecord?.usageOrigin === "unavailable";

  let costUsd: number | null = null;
  let costKnown = false;
  let costLabel: string;

  if (isLocalFallback && !modelResult) {
    costUsd = 0;
    costKnown = true;
    costLabel = "未计费";
  } else if (
    !pricingUnknown &&
    typeof spendRecord?.costUsd === "number" &&
    Number.isFinite(spendRecord.costUsd)
  ) {
    costUsd = spendRecord.costUsd;
    costKnown = true;
    costLabel = `$${costUsd.toFixed(4)}`;
  } else if (
    !pricingUnknown &&
    typeof usageObj?.costUsd === "number" &&
    Number.isFinite(usageObj.costUsd)
  ) {
    costUsd = usageObj.costUsd;
    costKnown = true;
    costLabel = `$${costUsd.toFixed(4)}`;
  } else {
    costUsd = null;
    costKnown = false;
    costLabel = "费用未知";
  }

  const rawSuspendedFiberId =
    typeof raw.suspendedFiberId === "string" && raw.suspendedFiberId.trim().length > 0
      ? raw.suspendedFiberId.trim()
      : typeof s2Trace?.suspendedFiberId === "string" && s2Trace.suspendedFiberId.trim().length > 0
        ? s2Trace.suspendedFiberId.trim()
        : null;

  const batchIds = extractBatchIds(raw, s2Trace);
  const modifiedNoteIds = extractModifiedNoteIds(raw, s2Trace);

  const parsedCitations = [
    ...normalizeCitations(raw.citations),
    ...normalizeCitations(raw.memoryCitations),
  ];
  const citations = parsedCitations.length > 0 ? parsedCitations : [...(streamed?.citations ?? [])];
  const toolCalls = normalizeToolCalls(raw, modelResult, s2Trace, streamed?.toolCalls);

  const modelLabel =
    (typeof modelResult?.modelId === "string" && modelResult.modelId) ||
    (typeof raw.modelId === "string" && raw.modelId) ||
    (typeof speaker?.model === "string" && speaker.model) ||
    undefined;

  const provider =
    (typeof modelResult?.provider === "string" && modelResult.provider) ||
    (typeof speaker?.provider === "string" && speaker.provider) ||
    undefined;

  const status: TurnExecutionResult["status"] = rawSuspendedFiberId
    ? "waiting"
    : raw.status === "interrupted" ||
        raw.status === "failed" ||
        raw.status === "aborted" ||
        raw.status === "failed_clean" ||
        raw.status === "failed_dirty"
      ? "interrupted"
      : raw.status === "unknown"
        ? "unknown"
        : "done";

  return {
    turnId: typeof raw.turnId === "string" ? raw.turnId : undefined,
    runId: typeof raw.runId === "string" ? raw.runId : undefined,
    conversationId,
    reply,
    thinking,
    thinkingDurationMs,
    toolCalls,
    provider,
    modelLabel,
    isLocalFallback,
    costUsd,
    costKnown,
    costLabel,
    citations,
    suspendedFiberId: rawSuspendedFiberId,
    suspendedFiber: rawSuspendedFiberId
      ? {
          fiberId: rawSuspendedFiberId,
          summary: "",
          scopeText: "",
        }
      : null,
    modifiedNoteIds,
    batchIds,
    batchId: batchIds[0],
    status,
  };
}

/**
 * Executes `POST /api/runtime/turn` using canonical `prompt` with `stream: true`.
 * Forwards selected `provider` (from `provider` or `providerId`), `modelId`, `thinkingEffort`,
 * and structured `attachments`, with deterministic `callId` normalization and sub-agent stream updates.
 */
export async function executeRuntimeTurnStream(input: RuntimeTurnRequest): Promise<TurnExecutionResult> {
  const targetUrl = input.url ?? "/api/runtime/turn";
  const resolvedProvider = (input.provider ?? input.providerId)?.trim();
  const resolvedModelId = input.modelId?.trim();
  const hasAttachments = Boolean(input.attachments && input.attachments.length > 0);

  const res = await fetch(targetUrl, {
    method: "POST",
    credentials: input.credentials ?? "same-origin",
    signal: input.signal,
    headers: input.headers,
    body: JSON.stringify({
      spaceId: input.spaceId,
      ...(input.conversationId ? { conversationId: input.conversationId } : {}),
      ...(resolvedProvider ? { provider: resolvedProvider } : {}),
      ...(resolvedModelId ? { modelId: resolvedModelId } : {}),
      ...(input.thinkingEffort ? { thinkingEffort: input.thinkingEffort } : {}),
      ...(hasAttachments ? { hasAttachments: true, attachments: [...input.attachments!] } : {}),
      ...(input.detachOnDisconnect ? { detachOnDisconnect: true } : {}),
      ...(input.clientRequestId ? { clientRequestId: input.clientRequestId } : {}),
      prompt: input.prompt,
      stream: true,
    }),
  });

  const contentType = (res.headers.get("content-type") ?? "").toLowerCase();

  if (!res.ok) {
    const errText = await res.text();
    let parsed: Record<string, unknown> | null = null;
    try {
      parsed = JSON.parse(errText) as Record<string, unknown>;
    } catch {
      parsed = null;
    }
    const msg =
      (typeof parsed?.message === "string" && parsed.message) ||
      (typeof parsed?.error === "string" && parsed.error) ||
      `HTTP ${res.status}`;
    const code =
      (typeof parsed?.code === "string" && parsed.code) ||
      (typeof parsed?.error === "string" && parsed.error) ||
      undefined;
    recordDiagnosticHttpError({
      method: "POST",
      url: targetUrl,
      status: res.status,
      message: msg,
      code,
    });
    throw input.createError(msg, res.status, code, parsed);
  }

  if (!contentType.includes("text/event-stream") || !res.body) {
    const raw = (await res.json()) as Record<string, unknown>;
    return normalizeTurnPayload(raw, input.conversationId);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let streamedReply = "";
  let streamedThinking = "";
  let thinkStartMs: number | null = null;
  let thinkEndMs: number | null = null;
  let metaPayload: Record<string, unknown> = {};
  const streamState: {
    donePayload: Record<string, unknown> | null;
    error: { message: string; status: number; code?: string; body?: unknown } | null;
  } = { donePayload: null, error: null };
  const streamedTools = new Map<string, TurnToolCallView>();
  let streamedCitations: TurnCitationView[] = [];

  const dispatchFrame = (eventName: string, dataStr: string) => {
    if (!dataStr.trim()) return;
    let data: Record<string, unknown>;
    try {
      data = JSON.parse(dataStr) as Record<string, unknown>;
    } catch {
      return;
    }

    if (eventName === "meta") {
      metaPayload = { ...metaPayload, ...data };
      const cits = [...normalizeCitations(data.citations), ...normalizeCitations(data.memoryCitations)];
      if (cits.length > 0) streamedCitations = cits;
      input.onStreamEvent?.({
        type: "meta",
        conversationId: typeof data.conversationId === "string" ? data.conversationId : undefined,
        runId: typeof data.runId === "string" ? data.runId : undefined,
        citations: streamedCitations,
      });
    } else if (eventName === "thinking_delta" && typeof data.delta === "string") {
      if (thinkStartMs === null) thinkStartMs = Date.now();
      thinkEndMs = Date.now();
      streamedThinking += data.delta;
      input.onStreamEvent?.({ type: "thinking_delta", delta: data.delta });
    } else if (eventName === "text_delta" && typeof data.delta === "string") {
      if (thinkStartMs !== null && thinkEndMs === null) thinkEndMs = Date.now();
      streamedReply += data.delta;
      input.onStreamEvent?.({ type: "text_delta", delta: data.delta });
    } else if (eventName === "tool_start") {
      const toolName =
        (typeof data.toolName === "string" && data.toolName.trim()) ||
        (typeof data.name === "string" && data.name.trim()) ||
        "tool";
      const callId = findMatchingStreamCallId(streamedTools, data.callId ?? data.id, toolName, true);
      streamedTools.set(callId, { callId, toolName, status: "running" });
      input.onStreamEvent?.({ type: "tool_start", callId, toolName });
      const sub = deriveSubAgentFromToolStep(callId, toolName, "running");
      if (sub) input.onStreamEvent?.(sub);
    } else if (eventName === "tool_call") {
      const tc =
        data.toolCall && typeof data.toolCall === "object"
          ? (data.toolCall as Record<string, unknown>)
          : data;
      const toolName =
        (typeof tc.name === "string" && tc.name.trim()) ||
        (typeof tc.toolName === "string" && tc.toolName.trim()) ||
        (typeof data.toolName === "string" && data.toolName.trim()) ||
        "tool";
      const callId = findMatchingStreamCallId(
        streamedTools,
        tc.callId ?? tc.id ?? data.callId ?? data.id,
        toolName,
        true,
      );
      const args =
        tc.arguments && typeof tc.arguments === "object"
          ? (tc.arguments as Record<string, unknown>)
          : undefined;
      const prev = streamedTools.get(callId);
      streamedTools.set(callId, {
        callId,
        toolName,
        status: prev?.status ?? "running",
        arguments: args,
        outputPreview: prev?.outputPreview,
      });
      input.onStreamEvent?.({ type: "tool_call", callId, toolName, arguments: args });
      const sub = deriveSubAgentFromToolStep(callId, toolName, prev?.status ?? "running", args, prev?.outputPreview);
      if (sub) input.onStreamEvent?.(sub);
    } else if (eventName === "tool_update" && typeof data.delta === "string") {
      const rawToolName = typeof data.toolName === "string" && data.toolName.trim() ? data.toolName.trim() : "tool";
      const callId = findMatchingStreamCallId(streamedTools, data.callId ?? data.id, rawToolName, true);
      const prev = streamedTools.get(callId);
      const toolName = rawToolName !== "tool" ? rawToolName : (prev?.toolName ?? "tool");
      const nextPreview = `${prev?.outputPreview ?? ""}${data.delta}`.slice(0, 1200);
      streamedTools.set(callId, {
        ...(prev ?? { callId, toolName, status: "running" }),
        outputPreview: nextPreview,
      });
      input.onStreamEvent?.({ type: "tool_update", callId, toolName, delta: data.delta });
      const sub = deriveSubAgentFromToolStep(callId, toolName, prev?.status ?? "running", prev?.arguments, nextPreview);
      if (sub) input.onStreamEvent?.(sub);
    } else if (eventName === "tool_end") {
      const rawToolName = typeof data.toolName === "string" && data.toolName.trim() ? data.toolName.trim() : "tool";
      const callId = findMatchingStreamCallId(streamedTools, data.callId ?? data.id, rawToolName, true);
      const prev = streamedTools.get(callId);
      const toolName = rawToolName !== "tool" ? rawToolName : (prev?.toolName ?? "tool");
      const statusRaw = typeof data.status === "string" ? data.status : "ok";
      const status: TurnToolCallView["status"] =
        statusRaw === "ok" || statusRaw === "error" || statusRaw === "blocked" || statusRaw === "suspended"
          ? statusRaw
          : "ok";
      const durationMs = typeof data.durationMs === "number" ? data.durationMs : prev?.durationMs;
      const outputPreview =
        typeof data.outputPreview === "string" && data.outputPreview.trim()
          ? data.outputPreview
          : prev?.outputPreview;
      streamedTools.set(callId, {
        ...(prev ?? { callId, toolName }),
        status,
        durationMs,
        ...(outputPreview ? { outputPreview } : {}),
      });
      input.onStreamEvent?.({ type: "tool_end", callId, toolName, status, durationMs });
      const sub = deriveSubAgentFromToolStep(callId, toolName, status, prev?.arguments, outputPreview, durationMs);
      if (sub) input.onStreamEvent?.(sub);
    } else if (
      eventName === "subtask_start" ||
      eventName === "subtask_update" ||
      eventName === "subtask_end" ||
      eventName.startsWith("collaboration.")
    ) {
      const id =
        (typeof data.subtaskId === "string" && data.subtaskId) ||
        (typeof data.collaborationId === "string" && data.collaborationId) ||
        (typeof data.id === "string" && data.id) ||
        `sub_${Date.now().toString(36)}`;
      const status: RuntimeSubAgentStreamUpdate["status"] =
        eventName === "subtask_end" || eventName === "collaboration.completed"
          ? data.status === "error" || data.status === "failed"
            ? "error"
            : "done"
          : eventName === "collaboration.stalled" ||
              eventName === "collaboration.cancelled" ||
              eventName === "collaboration.revoked" ||
              data.status === "error"
            ? "error"
            : "running";
      input.onStreamEvent?.({
        type: "subagent_update",
        id,
        agentName:
          (typeof data.agentName === "string" && data.agentName) ||
          (typeof data.botName === "string" && data.botName) ||
          "协作者",
        role: typeof data.role === "string" ? data.role : undefined,
        objective:
          (typeof data.objective === "string" && data.objective) ||
          (typeof data.goal === "string" && data.goal) ||
          (typeof data.summary === "string" && data.summary) ||
          "协作执行子任务",
        status,
        summary:
          (typeof data.resultSummary === "string" && data.resultSummary) ||
          (typeof data.outputPreview === "string" && data.outputPreview) ||
          undefined,
        durationMs: typeof data.durationMs === "number" ? data.durationMs : undefined,
      });
    } else if (eventName === "s2_status" && typeof data.detail === "string") {
      input.onStreamEvent?.({ type: "s2_status", detail: data.detail });
    } else if (eventName === "done") {
      streamState.donePayload = data;
    } else if (eventName === "error") {
      const errMessage =
        (typeof data.message === "string" && data.message) ||
        (typeof data.error === "string" && data.error) ||
        "流式响应中断";
      const errStatus = typeof data.status === "number" ? data.status : 500;
      const errCode =
        (typeof data.code === "string" && data.code) ||
        (typeof data.error === "string" && data.error) ||
        undefined;
      recordDiagnosticStreamError({
        url: targetUrl,
        message: errMessage,
        code: errCode,
        status: errStatus,
      });
      streamState.error = {
        message: errMessage,
        status: errStatus,
        code: errCode,
        body: data,
      };
    }
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
      let sep = buffer.indexOf("\n\n");
      while (sep !== -1) {
        const frame = buffer.slice(0, sep);
        buffer = buffer.slice(sep + 2);
        let eventName = "message";
        const dataLines: string[] = [];
        for (const line of frame.split("\n")) {
          if (line.startsWith("event:")) eventName = line.slice(6).trim();
          else if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
        }
        if (dataLines.length > 0) dispatchFrame(eventName, dataLines.join("\n"));
        sep = buffer.indexOf("\n\n");
      }
    }
  } finally {
    reader.releaseLock();
  }

  if (streamState.error) {
    throw input.createError(
      streamState.error.message,
      streamState.error.status,
      streamState.error.code,
      streamState.error.body,
    );
  }

  const mergedRaw = { ...metaPayload, ...(streamState.donePayload ?? {}) };
  return normalizeTurnPayload(mergedRaw, input.conversationId, {
    reply: streamedReply,
    thinking: streamedThinking,
    thinkingDurationMs:
      thinkStartMs !== null && thinkEndMs !== null ? Math.max(200, thinkEndMs - thinkStartMs) : undefined,
    toolCalls: [...streamedTools.values()],
    citations: streamedCitations,
  });
}
