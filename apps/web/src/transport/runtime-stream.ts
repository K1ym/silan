import {
  recordDiagnosticHttpError,
  recordDiagnosticStreamError,
} from "../lib/diagnostics-collector.ts";
import type {
  TurnCitationView,
  TurnExecutionResult,
  TurnStreamEvent,
  TurnToolCallView,
} from "./types.ts";
import {
  deriveSubAgentFromToolStep,
  findMatchingStreamCallId,
  isSubAgentToolName,
  normalizeCitations,
  normalizeTurnPayload,
  readStringField,
  sanitizeSubAgentLabel,
  stripRawToolJsonFromProse,
  type RuntimeSubAgentStreamUpdate,
} from "./turn-normalizer.ts";

export {
  deriveSubAgentFromToolStep,
  isSubAgentToolName,
  normalizeTurnPayload,
  stripRawToolJsonFromProse,
  type RuntimeSubAgentStreamUpdate,
};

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

export type ExtendedTurnStreamEvent = TurnStreamEvent | RuntimeSubAgentStreamUpdate;

export interface RuntimeTurnInput {
  readonly spaceId: string;
  readonly contextSpaceId?: string;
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
  readonly onStreamEvent?: (ev: ExtendedTurnStreamEvent) => void;
}

export interface RuntimeTurnRequest extends RuntimeTurnInput {
  readonly url?: string;
  readonly credentials?: RequestCredentials;
  readonly headers: HeadersInit;
  readonly createError: (message: string, status: number, code?: string, body?: unknown) => Error;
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
  const resolvedContextSpaceId = input.contextSpaceId?.trim();
  const hasAttachments = Boolean(input.attachments && input.attachments.length > 0);

  const res = await fetch(targetUrl, {
    method: "POST",
    credentials: input.credentials ?? "same-origin",
    signal: input.signal,
    headers: input.headers,
    body: JSON.stringify({
      spaceId: input.spaceId,
      ...(resolvedContextSpaceId ? { contextSpaceId: resolvedContextSpaceId } : {}),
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
      const runId = readStringField(data, "runId", "subtaskId", "collaborationId", "id");
      const id = runId || `sub_${Date.now().toString(36)}`;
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
        ...(runId ? { runId } : {}),
        agentName: sanitizeSubAgentLabel(
          (typeof data.agentName === "string" && data.agentName) ||
            (typeof data.botName === "string" && data.botName) ||
            "协作者",
          "协作者",
        ),
        role: typeof data.role === "string" ? data.role : undefined,
        objective: sanitizeSubAgentLabel(
          (typeof data.objective === "string" && data.objective) ||
            (typeof data.goal === "string" && data.goal) ||
            (typeof data.summary === "string" && data.summary) ||
            "执行协作任务",
          "执行协作任务",
        ),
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

export const streamRuntimeTurn = executeRuntimeTurnStream;
