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
  readonly signal?: AbortSignal;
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

function normalizeToolCalls(
  raw: Record<string, unknown>,
  streamed?: readonly TurnToolCallView[],
): TurnToolCallView[] {
  const map = new Map<string, TurnToolCallView>();
  for (const tc of streamed ?? []) map.set(tc.callId, tc);

  const traceObj =
    raw.executionTrace && typeof raw.executionTrace === "object"
      ? (raw.executionTrace as Record<string, unknown>)
      : null;
  const rawList = Array.isArray(traceObj?.toolCalls)
    ? traceObj.toolCalls
    : Array.isArray(raw.toolCalls)
      ? raw.toolCalls
      : [];

  rawList.forEach((item, idx) => {
    if (!item || typeof item !== "object") return;
    const rec = item as Record<string, unknown>;
    const callId =
      typeof rec.callId === "string" ? rec.callId : typeof rec.id === "string" ? rec.id : `tc_${idx}`;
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

  return [...map.values()];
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

  const reply =
    (typeof raw.replyText === "string" && raw.replyText) ||
    (typeof modelResult?.text === "string" && modelResult.text) ||
    (typeof raw.reply === "string" && raw.reply) ||
    (typeof raw.assistantText === "string" && raw.assistantText) ||
    (typeof raw.text === "string" && raw.text) ||
    (streamed?.reply && streamed.reply.trim() ? streamed.reply : "") ||
    (typeof raw.message === "string" && raw.message) ||
    "已收到请求。";

  const thinking =
    (typeof raw.thinkingText === "string" && raw.thinkingText) ||
    (typeof raw.thinking === "string" && raw.thinking) ||
    (typeof modelResult?.thinking === "string" && modelResult.thinking) ||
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
    raw.mode === "local_fallback" ||
    reply.includes("尚未配置可用的云端模型密钥");

  const costObj = raw.cost && typeof raw.cost === "object" ? (raw.cost as Record<string, unknown>) : null;
  const costLabel =
    typeof costObj?.totalUsd === "number" && costObj.pricingKnown !== false
      ? `$${costObj.totalUsd.toFixed(4)}`
      : "费用未知";

  const rawSuspended =
    raw.suspendedFiber && typeof raw.suspendedFiber === "object"
      ? (raw.suspendedFiber as Record<string, unknown>)
      : null;

  const modifiedNoteIds = Array.isArray(raw.modifiedNoteIds)
    ? raw.modifiedNoteIds.filter((x): x is string => typeof x === "string")
    : [];

  const parsedCitations = [
    ...normalizeCitations(raw.citations),
    ...normalizeCitations(raw.memoryCitations),
  ];
  const citations = parsedCitations.length > 0 ? parsedCitations : [...(streamed?.citations ?? [])];
  const toolCalls = normalizeToolCalls(raw, streamed?.toolCalls);

  const status: TurnExecutionResult["status"] = rawSuspended
    ? "waiting"
    : raw.status === "interrupted" || raw.status === "failed"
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
    modelLabel:
      (typeof modelResult?.model === "string" && modelResult.model) ||
      (typeof raw.modelId === "string" ? raw.modelId : undefined),
    isLocalFallback,
    costLabel,
    citations,
    suspendedFiber: rawSuspended
      ? {
          fiberId: String(rawSuspended.fiberId ?? rawSuspended.id ?? ""),
          summary: String(rawSuspended.summary ?? "此操作需要你确认后继续。"),
          scopeText: String(rawSuspended.scope ?? "仅限本次明确授权的范围。"),
        }
      : null,
    modifiedNoteIds,
    batchId: typeof raw.batchId === "string" ? raw.batchId : undefined,
    status,
  };
}

/**
 * Executes `POST /api/runtime/turn` using canonical `prompt` (NEVER `userMessage`) with `stream: true`.
 * Parses real daemon SSE frames (`meta`, `thinking_delta`, `text_delta`, `tool_start/call/update/end`,
 * `s2_status`, `done`, `error`) and falls back gracefully to JSON when `Content-Type` is not SSE.
 */
export async function executeRuntimeTurnStream(input: RuntimeTurnRequest): Promise<TurnExecutionResult> {
  const res = await fetch("/api/runtime/turn", {
    method: "POST",
    credentials: "same-origin",
    signal: input.signal,
    headers: input.headers,
    body: JSON.stringify({
      spaceId: input.spaceId,
      ...(input.conversationId ? { conversationId: input.conversationId } : {}),
      ...(input.thinkingEffort ? { thinkingEffort: input.thinkingEffort } : {}),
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
    throw input.createError(msg, res.status, typeof parsed?.error === "string" ? parsed.error : undefined, parsed);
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
    error: { message: string; status: number } | null;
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
    throw input.createError(streamState.error.message, streamState.error.status);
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
