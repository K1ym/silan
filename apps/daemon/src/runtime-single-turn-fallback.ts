import type { ModelPort, ModelStreamHandle, ModelTurnRequest, ModelTurnResult } from "../../../packages/ports/src/model/index.ts";
import { buildTurnRedactor, formatSseFrame } from "./runtime-tools.ts";

export function buildEmptyModelReplyFallback(locale: "zh" | "en", stopReason: string, hadToolCalls: boolean): string {
  if (locale === "en") {
    return hadToolCalls || stopReason === "toolUse"
      ? "The model attempted a tool call without returning text. Please retry or phrase your question directly using the workspace context."
      : "The model completed without returning visible reply text. Please retry or adjust the output limit / thinking depth in Settings.";
  }
  return hadToolCalls || stopReason === "toolUse"
    ? "模型本次尝试调用工具而未返回正文。请重试，或直接基于当前空间上下文提问。"
    : "模型本次未返回可见正文内容。请重试，或在设置中调整输出上限或思考深度。";
}

function buildNoToolContinuationReq(baseReq: ModelTurnRequest, toolNames: readonly string[], locale: "zh" | "en"): ModelTurnRequest {
  const note =
    locale === "en"
      ? `[Single-turn reply mode] Direct tool execution (${toolNames.join(", ") || "tools"}) is unavailable in this turn. Answer the user directly in clear prose using the context already provided above.`
      : `[单轮直接回复模式] 当前回合无法执行工具调用（${toolNames.join("、") || "工具"}）。请直接基于上方已提供的上下文用自然语言完整回答用户，不要再次调用工具。`;
  return {
    ...baseReq,
    tools: [],
    dynamicContext: baseReq.dynamicContext ? `${baseReq.dynamicContext}\n\n${note}` : note,
  };
}

function mergeUsage(a: ModelTurnResult["usage"], b: ModelTurnResult["usage"]): ModelTurnResult["usage"] {
  const inputTokens = a.inputTokens + b.inputTokens;
  const outputTokens = a.outputTokens + b.outputTokens;
  const cacheReadTokens = a.cacheReadTokens + b.cacheReadTokens;
  const cacheWriteTokens = a.cacheWriteTokens + b.cacheWriteTokens;
  const totalPrompt = inputTokens + cacheReadTokens + cacheWriteTokens;
  return {
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    totalTokens: a.totalTokens + b.totalTokens,
    cachedRatio: totalPrompt > 0 ? Math.min(1, cacheReadTokens / totalPrompt) : 0,
    costUsd: Number((a.costUsd + b.costUsd).toFixed(8)),
  };
}

/**
 * Ensures single-turn `model` paths never emit an empty `replyText: ""` bubble (`E0-S3`):
 * on `stopReason === "toolUse"` or `toolCalls.length > 0` with blank text, runs at most 1 bounded
 * no-tool continuation (`tools: []`), streaming deltas when in SSE mode, and falls back to a
 * concise localized message if still empty. Preserves `primaryResult.mountedToolNames`.
 */
export async function ensureNonEmptySingleTurnResult(params: {
  primaryResult: ModelTurnResult;
  modelPort: ModelPort;
  baseReq: ModelTurnRequest;
  turnRedactor: ReturnType<typeof buildTurnRedactor>;
  locale: "zh" | "en";
  checkBasis: () => { ok: true } | { ok: false; status: number; payload: Record<string, unknown> };
  signal: AbortSignal;
  emitTextDelta?: (delta: string) => void;
  emitThinkingDelta?: (delta: string) => void;
}): Promise<{ ok: true; result: ModelTurnResult } | { ok: false; status: number; payload: Record<string, unknown> }> {
  const { primaryResult, modelPort, baseReq, turnRedactor, locale, checkBasis, signal } = params;
  if (primaryResult.text.trim().length > 0) return { ok: true, result: primaryResult };

  const hadToolCalls = primaryResult.stopReason === "toolUse" || primaryResult.toolCalls.length > 0;
  let followUp: ModelTurnResult | null = null;

  if (hadToolCalls && !signal.aborted) {
    const basis = checkBasis();
    if (!basis.ok) return basis;
    try {
      const retryReq = buildNoToolContinuationReq(
        baseReq,
        primaryResult.toolCalls.map((tc) => tc.name),
        locale,
      );
      const retryHandle = modelPort.streamTurn(retryReq);
      if (params.emitTextDelta || params.emitThinkingDelta) {
        for await (const ev of retryHandle.events) {
          if (ev.type === "text_delta" || ev.type === "thinking_delta") {
            const b = checkBasis();
            if (!b.ok) return b;
            if (ev.type === "text_delta" && params.emitTextDelta) {
              const safe = turnRedactor.pushText(ev.delta);
              if (safe) params.emitTextDelta(safe);
            } else if (ev.type === "thinking_delta" && params.emitThinkingDelta) {
              const safe = turnRedactor.pushThinking(ev.delta);
              if (safe) params.emitThinkingDelta(safe);
            }
          } else if (ev.type === "done") {
            followUp = turnRedactor.redactUnknown(ev.result);
          }
        }
      } else {
        followUp = turnRedactor.redactUnknown(await retryHandle.result());
      }
    } catch {
      followUp = null;
    }
  }

  // Drain any held-back continuation streaming buffers so failed/empty retries never leak trailing fragments after fallback.
  const flushedThink = params.emitThinkingDelta ? turnRedactor.flushThinking() : "";
  const flushedText = params.emitTextDelta ? turnRedactor.flushText() : "";
  const hasFollowUpText = Boolean(followUp?.text.trim());
  if (hasFollowUpText) {
    if (flushedThink && params.emitThinkingDelta) params.emitThinkingDelta(flushedThink);
    if (flushedText && params.emitTextDelta) params.emitTextDelta(flushedText);
  }

  const finalText = hasFollowUpText
    ? followUp!.text
    : buildEmptyModelReplyFallback(locale, primaryResult.stopReason, hadToolCalls);
  if (!hasFollowUpText && params.emitTextDelta) {
    params.emitTextDelta(finalText);
  }
  return {
    ok: true,
    result: {
      ...primaryResult,
      text: finalText,
      thinking: followUp?.thinking ? `${primaryResult.thinking}${followUp.thinking}` : primaryResult.thinking,
      stopReason: followUp?.text.trim() ? followUp.stopReason : primaryResult.stopReason,
      usage: followUp ? mergeUsage(primaryResult.usage, followUp.usage) : primaryResult.usage,
      latencyMs: primaryResult.latencyMs + (followUp?.latencyMs ?? 0),
    },
  };
}

/** Isomorphic SSE response builder for `POST /api/quick-summon` (`stream: true`, `E0-S2`). */
export function createQuickSummonSseResponse(params: {
  handle?: ModelStreamHandle;
  meta: Record<string, unknown>;
  staticReply?: { text?: string; donePayload: Record<string, unknown> };
  turnRedactor?: ReturnType<typeof buildTurnRedactor>;
  onAbort?: () => void;
  onFinally?: () => void;
  formatError?: (err: unknown, rawMessage: string) => Record<string, unknown>;
  buildDonePayload?: (replyText: string) => Record<string, unknown>;
}): Response {
  const enc = new TextEncoder();
  let closed = false;
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (ev: string, data: unknown) => {
        if (closed) return;
        try { controller.enqueue(enc.encode(formatSseFrame(ev, data))); } catch { closed = true; }
      };
      try {
        send("meta", params.meta);
        if (params.staticReply) {
          if (params.staticReply.text) send("text_delta", { delta: params.staticReply.text });
          send("done", params.staticReply.donePayload);
          return;
        }
        if (!params.handle || !params.turnRedactor) return;
        for await (const ev of params.handle.events) {
          if (closed) break;
          if (ev.type === "text_delta") {
            const safe = params.turnRedactor.pushText(ev.delta);
            if (safe) send("text_delta", { delta: safe });
          } else if (ev.type === "thinking_delta") {
            const safe = params.turnRedactor.pushThinking(ev.delta);
            if (safe) send("thinking_delta", { delta: safe });
          } else if (ev.type === "done") {
            const tailThink = params.turnRedactor.flushThinking();
            if (tailThink) send("thinking_delta", { delta: tailThink });
            const tailText = params.turnRedactor.flushText();
            if (tailText) send("text_delta", { delta: tailText });
            const safeText = params.turnRedactor.redactText(ev.result.text);
            send("done", params.buildDonePayload ? params.buildDonePayload(safeText) : { ...params.meta, replyText: safeText });
          } else if (ev.type === "error") {
            const tailText = params.turnRedactor.flushText();
            if (tailText) send("text_delta", { delta: tailText });
            const errPayload = params.formatError ? params.formatError(new Error(ev.errorMessage), ev.errorMessage) : { error: ev.errorMessage };
            send("error", errPayload);
          }
        }
      } catch (err) {
        const raw = err instanceof Error ? err.message : "QuickSummonStreamFailed";
        send("error", params.formatError ? params.formatError(err, raw) : { error: raw });
      } finally {
        params.turnRedactor?.clear();
        params.onFinally?.();
        if (!closed) {
          closed = true;
          try { controller.close(); } catch { /* already closed */ }
        }
      }
    },
    cancel() {
      closed = true;
      params.onAbort?.();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache" },
  });
}

/**
 * Shared SSE stream pipe enforcing mid-stream RunBasis/crypto-shred checks BEFORE emitting deltas
 * or flushing tails, allowlist filtering of model-emitted tool calls, split-chunk secret redaction,
 * `ReadableStream.cancel()` disconnect abort, and optional non-empty `E0-S3` continuation.
 */
export function createGuardedTurnSseResponse(params: {
  handle: ModelStreamHandle;
  safeMeta: Record<string, unknown>;
  turnRedactor: ReturnType<typeof buildTurnRedactor>;
  allowedToolNames: ReadonlySet<string>;
  checkBasis: () => { ok: true } | { ok: false; status: number; payload: Record<string, unknown> };
  commit: (replyText: string) => { ok: true } | { ok: false; status: number; payload: Record<string, unknown> };
  onInvalidate: () => void;
  onFinally: () => void;
  formatError: (err: unknown, rawMessage: string) => Record<string, unknown>;
  buildDonePayload: (safeResult: ModelTurnResult) => Record<string, unknown>;
  onEmptyResult?: (
    safeResult: ModelTurnResult,
    emit: { textDelta: (d: string) => void; thinkingDelta: (d: string) => void },
  ) => Promise<{ ok: true; result: ModelTurnResult } | { ok: false; status: number; payload: Record<string, unknown> }>;
}): Response {
  const enc = new TextEncoder();
  let closed = false;
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (ev: string, data: unknown) => {
        if (closed) return;
        try { controller.enqueue(enc.encode(formatSseFrame(ev, data))); } catch { closed = true; }
      };
      try {
        send("meta", params.safeMeta);
        for await (const ev of params.handle.events) {
          if (closed) break;
          if (ev.type === "text_delta" || ev.type === "thinking_delta" || ev.type === "tool_call") {
            const basis = params.checkBasis();
            if (!basis.ok) {
              params.onInvalidate();
              send("error", { ...basis.payload, status: basis.status });
              break;
            }
            if (ev.type === "text_delta") {
              const safeDelta = params.turnRedactor.pushText(ev.delta);
              if (safeDelta) send("text_delta", { delta: safeDelta });
            } else if (ev.type === "thinking_delta") {
              const safeThink = params.turnRedactor.pushThinking(ev.delta);
              if (safeThink) send("thinking_delta", { delta: safeThink });
            } else if (params.allowedToolNames.has(ev.toolCall.name)) {
              send("tool_call", { toolCall: params.turnRedactor.redactUnknown(ev.toolCall) });
            }
          } else if (ev.type === "done") {
            const rawSafeResult = params.turnRedactor.redactUnknown(ev.result);
            let safeResult: ModelTurnResult = {
              ...rawSafeResult,
              toolCalls: rawSafeResult.toolCalls.filter((tc) => params.allowedToolNames.has(tc.name)),
            };
            const tailThink = params.turnRedactor.flushThinking();
            if (tailThink) send("thinking_delta", { delta: tailThink });
            const tailText = params.turnRedactor.flushText();
            if (tailText) send("text_delta", { delta: tailText });
            if (safeResult.text.trim().length === 0 && params.onEmptyResult) {
              const resolved = await params.onEmptyResult(safeResult, {
                textDelta: (d) => send("text_delta", { delta: d }),
                thinkingDelta: (d) => send("thinking_delta", { delta: d }),
              });
              if (!resolved.ok) {
                params.onInvalidate();
                send("error", { ...resolved.payload, status: resolved.status });
                break;
              }
              const fThink = params.turnRedactor.flushThinking();
              if (fThink) send("thinking_delta", { delta: fThink });
              const fText = params.turnRedactor.flushText();
              if (fText) send("text_delta", { delta: fText });
              safeResult = resolved.result;
            }
            const committed = params.commit(safeResult.text);
            if (!committed.ok) {
              params.onInvalidate();
              send("error", { ...committed.payload, status: committed.status });
              break;
            }
            send("done", params.buildDonePayload(safeResult));
          } else if (ev.type === "error") {
            const basis = params.checkBasis();
            if (!basis.ok) {
              params.onInvalidate();
              send("error", { ...basis.payload, status: basis.status });
              break;
            }
            const tailText = params.turnRedactor.flushText();
            if (tailText) send("text_delta", { delta: tailText });
            send("error", params.formatError(new Error(ev.errorMessage), ev.errorMessage));
          }
        }
      } catch (err) {
        const basis = params.checkBasis();
        if (!basis.ok) send("error", { ...basis.payload, status: basis.status });
        else send("error", params.formatError(err, err instanceof Error ? err.message : "StreamFailed"));
      } finally {
        params.turnRedactor.clear();
        params.onFinally();
        if (!closed) {
          closed = true;
          try { controller.close(); } catch { /* already closed */ }
        }
      }
    },
    cancel() {
      closed = true;
      params.onInvalidate();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache" },
  });
}
