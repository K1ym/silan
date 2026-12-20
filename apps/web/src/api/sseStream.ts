/**
 * Spec-compliant SSE stream reader powered by `eventsource-parser` (`createParser`).
 * Handles Silan turn events (`meta`, `thinking_delta`, `text_delta`, `tool_call`, `done`, `error`)
 * and collaboration execution events (`meta`, `executor`, `round`, `done`, `error`),
 * gracefully handling JSON fallback responses based on `Content-Type`.
 */

import { createParser } from "eventsource-parser";

export type DaemonSseEvent =
  | { type: "meta"; data: Record<string, unknown> }
  | { type: "thinking_delta"; delta: string }
  | { type: "text_delta"; delta: string }
  | { type: "tool_call"; toolCall: Record<string, unknown> }
  | { type: "executor"; data: Record<string, unknown> }
  | { type: "round"; data: Record<string, unknown> }
  | { type: "done"; data: Record<string, unknown> }
  | { type: "error"; data: Record<string, unknown> };

export type CollaborationSseEvent = Extract<
  DaemonSseEvent,
  { type: "meta" | "executor" | "round" | "done" | "error" }
>;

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
  } else if (kind === "meta") {
    onEvent({ type: "meta", data: parsed });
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
