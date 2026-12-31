import type {
  TurnCitationView,
  TurnExecutionResult,
  TurnStreamEvent,
  TurnToolCallView,
} from "./api.ts";

export interface RuntimeTurnRequest {
  readonly spaceId: string;
  readonly conversationId?: string;
  readonly prompt: string;
  readonly thinkingEffort?: "off" | "low" | "medium" | "high";
  readonly detachOnDisconnect?: boolean;
  readonly clientRequestId?: string;
  readonly signal?: AbortSignal;
  readonly url?: string;
  readonly credentials?: RequestCredentials;
  readonly headers: HeadersInit;
  readonly onStreamEvent?: (ev: TurnStreamEvent) => void;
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

function mergeToolCallArray(
  map: Map<string, TurnToolCallView>,
  rawList: unknown,
): void {
  if (!Array.isArray(rawList)) return;
  rawList.forEach((item, idx) => {
    if (!item || typeof item !== "object") return;
    const rec = item as Record<string, unknown>;
    const callId =
      typeof rec.callId === "string"
        ? rec.callId
        : typeof rec.id === "string"
          ? rec.id
          : `tc_${idx}`;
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
      toolName:
        (typeof rec.toolName === "string" && rec.toolName) ||
        (typeof rec.name === "string" && rec.name) ||
        prev?.toolName ||
        "tool",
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

  // Merge non-streaming toolCalls from modelResult, s2Trace, and top-level payloads.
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
      if (rec.toolName === "note_patch_blocks" && rec.status === "ok" && typeof rec.noteId === "string" && rec.noteId.trim()) {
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

  // Extract real cost strictly from `modelResult.spendRecord?.costUsd` (with `modelResult.usage?.costUsd` fallback).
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

  // Real daemon emits `suspendedFiberId: string | null` (top-level and inside `s2Trace`).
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
 * Executes `POST /api/runtime/turn` using canonical `prompt` (NEVER `userMessage`) with `stream: true`.
 * Parses real daemon SSE frames (`meta`, `thinking_delta`, `text_delta`, `tool_start/call/update/end`,
 * `s2_status`, `done`, `error`) and handles non-streaming JSON responses identically.
 */
export async function executeRuntimeTurnStream(input: RuntimeTurnRequest): Promise<TurnExecutionResult> {
  const res = await fetch(input.url ?? "/api/runtime/turn", {
    method: "POST",
    credentials: input.credentials ?? "same-origin",
    signal: input.signal,
    headers: input.headers,
    body: JSON.stringify({
      spaceId: input.spaceId,
      ...(input.conversationId ? { conversationId: input.conversationId } : {}),
      ...(input.thinkingEffort ? { thinkingEffort: input.thinkingEffort } : {}),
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
    } else if (eventName === "tool_start" && typeof data.callId === "string") {
      const toolName = typeof data.toolName === "string" ? data.toolName : "tool";
      streamedTools.set(data.callId, { callId: data.callId, toolName, status: "running" });
      input.onStreamEvent?.({ type: "tool_start", callId: data.callId, toolName });
    } else if (eventName === "tool_call" && data.toolCall && typeof data.toolCall === "object") {
      const tc = data.toolCall as Record<string, unknown>;
      const callId = typeof tc.id === "string" ? tc.id : `tc_${streamedTools.size}`;
      const toolName = typeof tc.name === "string" ? tc.name : "tool";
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
    } else if (eventName === "tool_update" && typeof data.callId === "string" && typeof data.delta === "string") {
      const prev = streamedTools.get(data.callId);
      const toolName = typeof data.toolName === "string" ? data.toolName : (prev?.toolName ?? "tool");
      streamedTools.set(data.callId, {
        ...(prev ?? { callId: data.callId, toolName, status: "running" }),
        outputPreview: `${prev?.outputPreview ?? ""}${data.delta}`.slice(0, 1200),
      });
      input.onStreamEvent?.({ type: "tool_update", callId: data.callId, toolName, delta: data.delta });
    } else if (eventName === "tool_end" && typeof data.callId === "string") {
      const prev = streamedTools.get(data.callId);
      const toolName = typeof data.toolName === "string" ? data.toolName : (prev?.toolName ?? "tool");
      const statusRaw = typeof data.status === "string" ? data.status : "ok";
      const status: TurnToolCallView["status"] =
        statusRaw === "ok" || statusRaw === "error" || statusRaw === "blocked" || statusRaw === "suspended"
          ? statusRaw
          : "ok";
      const durationMs = typeof data.durationMs === "number" ? data.durationMs : prev?.durationMs;
      streamedTools.set(data.callId, { ...(prev ?? { callId: data.callId, toolName }), status, durationMs });
      input.onStreamEvent?.({ type: "tool_end", callId: data.callId, toolName, status, durationMs });
    } else if (eventName === "s2_status" && typeof data.detail === "string") {
      input.onStreamEvent?.({ type: "s2_status", detail: data.detail });
    } else if (eventName === "done") {
      streamState.donePayload = data;
    } else if (eventName === "error") {
      streamState.error = {
        message:
          (typeof data.message === "string" && data.message) ||
          (typeof data.error === "string" && data.error) ||
          "流式响应中断",
        status: typeof data.status === "number" ? data.status : 500,
        code:
          (typeof data.code === "string" && data.code) ||
          (typeof data.error === "string" && data.error) ||
          undefined,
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
