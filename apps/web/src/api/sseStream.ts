/**
 * Spec-compliant SSE stream reader powered by `eventsource-parser` (`createParser`).
 * Handles Silan turn events (`meta`, `thinking_delta`, `text_delta`, `tool_call`, `done`, `error`)
 * and collaboration execution events (`meta`, `executor`, `round`, `done`, `error`),
 * gracefully handling JSON fallback responses based on `Content-Type`.
 */

import { createParser } from "eventsource-parser";

export type DaemonSseEvent =
  | { type: "meta"; runId?: string; data: Record<string, unknown> }
  | { type: "thinking_delta"; delta: string }
  | { type: "text_delta"; delta: string }
  | { type: "tool_call"; toolCall: Record<string, unknown> }
  | { type: "tool_start"; callId: string; toolName: string; stepIndex?: number; data: Record<string, unknown> }
  | { type: "tool_update"; callId: string; toolName?: string; stream?: string; delta: string; data: Record<string, unknown> }
  | { type: "tool_end"; callId: string; toolName?: string; status: "done" | "error"; durationMs?: number; outputSha256?: string; data: Record<string, unknown> }
  | { type: "s2_status"; kind: string; detail: string; attempt?: number; maxAttempts?: number; runId?: string; data: Record<string, unknown> }
  | { type: "executor"; data: Record<string, unknown> }
  | { type: "round"; data: Record<string, unknown> }
  | { type: "done"; data: Record<string, unknown> }
  | { type: "error"; data: Record<string, unknown> };

export type CollaborationSseEvent = Extract<
  DaemonSseEvent,
  { type: "meta" | "executor" | "round" | "done" | "error" }
>;

function readNonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function readFiniteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function normalizeToolEndStatus(raw: unknown): "done" | "error" {
  if (raw === "error" || raw === "failed" || raw === "blocked") return "error";
  return "done";
}

function dispatchParsedSse(
  eventName: string | undefined,
  rawData: string,
  onEvent: (ev: DaemonSseEvent) => void,
): void {
  let parsed: Record<string, unknown>;
  try {
    const val = JSON.parse(rawData) as unknown;
    parsed = val && typeof val === "object" ? (val as Record<string, unknown>) : { value: val };
  } catch {
    parsed = { raw: rawData };
  }
  const kind = eventName ?? "message";
  if (kind === "text_delta" && typeof parsed.delta === "string") {
    onEvent({ type: "text_delta", delta: parsed.delta });
  } else if (kind === "thinking_delta" && typeof parsed.delta === "string") {
    onEvent({ type: "thinking_delta", delta: parsed.delta });
  } else if (kind === "tool_call") {
    const tc = (
      parsed.toolCall && typeof parsed.toolCall === "object" ? parsed.toolCall : parsed
    ) as Record<string, unknown>;
    onEvent({ type: "tool_call", toolCall: tc });
  } else if (kind === "tool_start") {
    const callId = readNonEmptyString(parsed.callId);
    const toolName = readNonEmptyString(parsed.toolName);
    if (callId && toolName) {
      const stepIndex = readFiniteNumber(parsed.stepIndex);
      onEvent({
        type: "tool_start",
        callId,
        toolName,
        ...(stepIndex !== undefined ? { stepIndex } : {}),
        data: parsed,
      });
    }
  } else if (kind === "tool_update") {
    const callId = readNonEmptyString(parsed.callId);
    if (callId && typeof parsed.delta === "string") {
      const toolName = readNonEmptyString(parsed.toolName);
      const stream = readNonEmptyString(parsed.stream);
      onEvent({
        type: "tool_update",
        callId,
        ...(toolName ? { toolName } : {}),
        ...(stream ? { stream } : {}),
        delta: parsed.delta,
        data: parsed,
      });
    }
  } else if (kind === "tool_end") {
    const callId = readNonEmptyString(parsed.callId);
    if (callId) {
      const toolName = readNonEmptyString(parsed.toolName);
      const durationMs = readFiniteNumber(parsed.durationMs);
      const outputSha256 = readNonEmptyString(parsed.outputSha256);
      onEvent({
        type: "tool_end",
        callId,
        ...(toolName ? { toolName } : {}),
        status: normalizeToolEndStatus(parsed.status),
        ...(durationMs !== undefined ? { durationMs } : {}),
        ...(outputSha256 ? { outputSha256 } : {}),
        data: parsed,
      });
    }
  } else if (kind === "s2_status") {
    const statusKind = readNonEmptyString(parsed.kind) ?? "status";
    const detail = typeof parsed.detail === "string" ? parsed.detail : "";
    const attempt = readFiniteNumber(parsed.attempt);
    const maxAttempts = readFiniteNumber(parsed.maxAttempts);
    const runId = readNonEmptyString(parsed.runId);
    onEvent({
      type: "s2_status",
      kind: statusKind,
      detail,
      ...(attempt !== undefined ? { attempt } : {}),
      ...(maxAttempts !== undefined ? { maxAttempts } : {}),
      ...(runId ? { runId } : {}),
      data: parsed,
    });
  } else if (kind === "meta") {
    const runId = readNonEmptyString(parsed.runId);
    onEvent({ type: "meta", ...(runId ? { runId } : {}), data: parsed });
  } else if (kind === "executor") {
    onEvent({ type: "executor", data: parsed });
  } else if (kind === "round") {
    onEvent({ type: "round", data: parsed });
  } else if (kind === "done") {
    onEvent({ type: "done", data: parsed });
  } else if (kind === "error") {
    onEvent({ type: "error", data: parsed });
  }
}

export async function consumeSseStream(
  res: Response,
  onEvent: (ev: DaemonSseEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  if (signal?.aborted) return;
  const ct = (res.headers.get("content-type") ?? "").toLowerCase();
  if (ct.includes("application/json")) {
    const json = (await res.json()) as Record<string, unknown>;
    if (!signal?.aborted) onEvent({ type: "done", data: json });
    return;
  }
  if (!ct.includes("text/event-stream")) {
    const text = await res.text();
    if (signal?.aborted) return;
    const trimmed = text.trim();
    if (trimmed.startsWith("{")) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          onEvent({ type: "done", data: parsed as Record<string, unknown> });
          return;
        }
      } catch {
        /* fall through to SSE parser */
      }
    }
    const parser = createParser({
      onEvent: (msg) => {
        if (!signal?.aborted) dispatchParsedSse(msg.event, msg.data, onEvent);
      },
    });
    parser.feed(text);
    parser.reset({ consume: true });
    return;
  }
  if (!res.body) return;
  const parser = createParser({
    onEvent: (msg) => {
      if (!signal?.aborted) dispatchParsedSse(msg.event, msg.data, onEvent);
    },
  });
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const onAbort = () => {
    void reader.cancel().catch(() => {});
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    while (true) {
      if (signal?.aborted) break;
      const { value, done } = await reader.read();
      if (done || signal?.aborted) break;
      if (value) parser.feed(decoder.decode(value, { stream: true }));
    }
    if (!signal?.aborted) {
      const tail = decoder.decode();
      if (tail) parser.feed(tail);
      parser.reset({ consume: true });
    }
  } catch (err) {
    if (signal?.aborted) return;
    throw err;
  } finally {
    signal?.removeEventListener("abort", onAbort);
    reader.releaseLock();
  }
}
