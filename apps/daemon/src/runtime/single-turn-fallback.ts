import {
  DEFAULT_S2_PROMPT_BUNDLE,
  DEFAULT_S2_PROMPT_FRAGMENTS,
  renderSafePromptTemplate,
  type S2PromptFragments,
} from "../../../../packages/cognition/src/index.ts";
import type { S2PromptBundle } from "../../../../packages/contracts/src/index.ts";
import {
  redactModelHistoryForWire,
  redactOutboundWireText,
  type ExecutorEvent,
} from "../../../../packages/ports/src/executor/index.ts";
import type { ModelPort, ModelStreamHandle, ModelTurnRequest, ModelTurnResult } from "../../../../packages/ports/src/model/index.ts";
import { createPatternStreamingScrubber, type OutputRedactor } from "../../../../packages/secrets/src/index.ts";
import { buildTurnRedactor, formatSseFrame } from "./tools.ts";

function createObserverLocalScrubber(executorRedactor: OutputRedactor) {
  let carry = "";
  const patternScrubber = createPatternStreamingScrubber();
  return {
    push(chunk: string): string {
      if (!chunk) return "";
      let mid = chunk;
      if (executorRedactor.size() > 0) {
        carry += chunk;
        const r = executorRedactor.redactSafeStreamingPrefix(carry);
        carry = r.remainder;
        mid = r.emitted;
      }
      return mid ? patternScrubber.push(mid) : "";
    },
    flush(): string {
      let mid = "";
      if (carry) {
        mid = executorRedactor.size() > 0 ? executorRedactor.redactText(carry) : carry;
        carry = "";
      }
      const p1 = mid ? patternScrubber.push(mid) : "";
      return `${p1}${patternScrubber.flush()}`;
    },
  };
}

export function buildLocalSpaceContextReply(params: {
  locale: "zh" | "en";
  spaceName: string;
  spaceCompartmentId: string;
  speakerKind: "silan" | "bot";
  bot?: { name: string; handle: string; compartmentId: string } | null;
  l0Entries: ReadonlyArray<{ title: string; botId?: string | null; compartmentId: string }>;
  activeMandateSummary?: string | null;
  synthesisRevision?: number | null;
  triggeredFlipsCount: number;
  topTensionSkeleton?: string | null;
}): string {
  const summaryEntries =
    params.speakerKind === "silan"
      ? params.l0Entries.filter((e) => !e.botId && e.compartmentId === params.spaceCompartmentId)
      : params.l0Entries.filter(
          (e) => e.compartmentId === params.spaceCompartmentId || e.compartmentId === params.bot?.compartmentId,
        );
  const speakerLabel =
    params.speakerKind === "bot" && params.bot
      ? `${params.bot.name} (@${params.bot.handle})`
      : params.locale === "zh"
        ? "Silan 主助手"
        : "Silan";
  if (params.locale === "zh") {
    const lines = [
      "当前尚未配置可用的云端模型密钥，已为你整理好本地工作区上下文（本地笔记、记忆搜索与记录均可离线使用）。",
      `当前工作区：${params.spaceName}（对话角色：${speakerLabel}）`,
    ];
    if (params.activeMandateSummary) lines.push(`当前目标与约束：${params.activeMandateSummary}`);
    if (params.synthesisRevision) lines.push(`已载入工作区现状摘要（第 ${params.synthesisRevision} 版）`);
    if (summaryEntries.length > 0) {
      lines.push(`已参考 ${summaryEntries.length} 条本地记忆：${summaryEntries.map((e) => e.title).join("、")}`);
    }
    if (params.triggeredFlipsCount > 0) {
      lines.push(`重要提醒：检测到 ${params.triggeredFlipsCount} 项关键决策前提已变化，建议先复核后再继续推进。`);
    }
    if (params.topTensionSkeleton) lines.push(`跨领域参考思路：${params.topTensionSkeleton}`);
    lines.push("如需启用智能回复，请在设置中配置模型服务或 API Key。");
    return lines.join("\n");
  }
  const lines = [
    "No live model API key is configured yet. Your local workspace context is ready, and notes, memory search, and records remain fully available offline.",
    `Workspace: ${params.spaceName} (Speaker: ${speakerLabel})`,
  ];
  if (params.activeMandateSummary) lines.push(`Active goal constraint: ${params.activeMandateSummary}`);
  if (params.synthesisRevision) lines.push(`Workspace summary loaded (revision ${params.synthesisRevision})`);
  if (summaryEntries.length > 0) {
    lines.push(`Referenced ${summaryEntries.length} local memory item(s): ${summaryEntries.map((e) => e.title).join(", ")}`);
  }
  if (params.triggeredFlipsCount > 0) {
    lines.push(`Important notice: ${params.triggeredFlipsCount} key decision assumption(s) changed — please review before proceeding.`);
  }
  if (params.topTensionSkeleton) lines.push(`Related cross-domain pattern: ${params.topTensionSkeleton}`);
  lines.push("To enable live AI replies, configure a model provider or API key in Settings.");
  return lines.join("\n");
}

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

/** Renders the single-turn no-tool continuation note using an explicit override, locale fragment, or bundled default template. */
export function renderNoToolContinuationNote(params: {
  toolNames: readonly string[];
  locale: "zh" | "en";
  template?: string;
  promptBundle?: S2PromptBundle;
  promptFragments?: S2PromptFragments;
}): string {
  const frag = (params.promptFragments ?? DEFAULT_S2_PROMPT_FRAGMENTS).noToolContinuation;
  const joinedTools =
    params.toolNames.join(frag.listSeparator[params.locale]) || frag.defaultToolLabel[params.locale];
  const resolvedTemplate =
    params.template?.trim() ||
    (params.locale === "zh"
      ? frag.zhTemplate
      : params.promptBundle?.templates.noToolContinuation?.trim() ||
        DEFAULT_S2_PROMPT_BUNDLE.templates.noToolContinuation?.trim());
  if (!resolvedTemplate) {
    throw new Error("MissingPromptTemplate: templates.noToolContinuation is not configured");
  }
  return renderSafePromptTemplate(resolvedTemplate, { toolNames: joinedTools });
}

function buildNoToolContinuationReq(
  baseReq: ModelTurnRequest,
  toolNames: readonly string[],
  locale: "zh" | "en",
  template?: string,
  promptFragments?: S2PromptFragments,
): ModelTurnRequest {
  const note = renderNoToolContinuationNote({
    toolNames,
    locale,
    template,
    promptFragments,
  });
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
  /** Full-Vault redactor for anonymous outbound wire scrubbing (`RT2-W2-B1` / `QA-R2-W2-B1`). */
  outboundRedactor?: OutputRedactor;
  locale: "zh" | "en";
  noToolContinuationTemplate?: string;
  promptFragments?: S2PromptFragments;
  checkBasis: () => { ok: true } | { ok: false; status: number; payload: Record<string, unknown> };
  signal: AbortSignal;
  emitTextDelta?: (delta: string) => void;
  emitThinkingDelta?: (delta: string) => void;
}): Promise<{ ok: true; result: ModelTurnResult } | { ok: false; status: number; payload: Record<string, unknown> }> {
  const { primaryResult, modelPort, baseReq, turnRedactor, locale, checkBasis, signal } = params;
  if (primaryResult.text.trim().length > 0) return { ok: true, result: primaryResult };

  const hadToolCalls = primaryResult.stopReason === "toolUse" || primaryResult.toolCalls.length > 0;
  let followUp: ModelTurnResult | null = null;
  const extraKeyRedactor =
    baseReq.apiKey && baseReq.apiKey.length >= 4
      ? buildTurnRedactor(turnRedactor.executorRedactor, baseReq.apiKey)
      : null;
  const contRedactor = extraKeyRedactor ?? turnRedactor;

  try {
    if (hadToolCalls && !signal.aborted) {
      const basis = checkBasis();
      if (!basis.ok) return basis;
      try {
        const retryReq = buildNoToolContinuationReq(
          baseReq,
          primaryResult.toolCalls.map((tc) => tc.name),
          locale,
          params.noToolContinuationTemplate,
          params.promptFragments,
        );
        const authRed = contRedactor.executorRedactor;
        const outRed = params.outboundRedactor;
        const scrubbedRetryReq: ModelTurnRequest = {
          ...retryReq,
          staticSystemPrefix: redactOutboundWireText(retryReq.staticSystemPrefix, authRed, outRed),
          ...(retryReq.dynamicContext !== undefined
            ? { dynamicContext: redactOutboundWireText(retryReq.dynamicContext, authRed, outRed) }
            : {}),
          userText: redactOutboundWireText(retryReq.userText, authRed, outRed),
          ...(retryReq.history !== undefined
            ? { history: redactModelHistoryForWire(retryReq.history, authRed, outRed) }
            : {}),
        };
        const retryHandle = modelPort.streamTurn(scrubbedRetryReq);
        if (params.emitTextDelta || params.emitThinkingDelta) {
          for await (const ev of retryHandle.events) {
            if (ev.type === "text_delta" || ev.type === "thinking_delta") {
              const b = checkBasis();
              if (!b.ok) return b;
              if (ev.type === "text_delta" && params.emitTextDelta) {
                const safe = contRedactor.pushText(ev.delta);
                if (safe) params.emitTextDelta(safe);
              } else if (ev.type === "thinking_delta" && params.emitThinkingDelta) {
                const safe = contRedactor.pushThinking(ev.delta);
                if (safe) params.emitThinkingDelta(safe);
              }
            } else if (ev.type === "done") {
              followUp = contRedactor.redactUnknown(ev.result);
            }
          }
        } else {
          followUp = contRedactor.redactUnknown(await retryHandle.result());
        }
      } catch {
        followUp = null;
      }
    }

    // Drain any held-back continuation streaming buffers so failed/empty retries never leak trailing fragments after fallback.
    const flushedThink = params.emitThinkingDelta ? contRedactor.flushThinking() : "";
    const flushedText = params.emitTextDelta ? contRedactor.flushText() : "";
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
  } finally {
    extraKeyRedactor?.clear();
  }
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
  commit: (
    replyText: string,
    safeResult?: ModelTurnResult,
  ) => { ok: true } | { ok: false; status: number; payload: Record<string, unknown> };
  onInvalidate: () => void;
  onFinally: () => void;
  subscribeExecutorEvents?: (listener: (ev: ExecutorEvent) => void) => () => void;
  formatError: (err: unknown, rawMessage: string) => Record<string, unknown>;
  buildDonePayload: (safeResult: ModelTurnResult) => Record<string, unknown>;
  onEmptyResult?: (
    safeResult: ModelTurnResult,
    emit: { textDelta: (d: string) => void; thinkingDelta: (d: string) => void },
  ) => Promise<{ ok: true; result: ModelTurnResult } | { ok: false; status: number; payload: Record<string, unknown> }>;
  /**
   * When `true` (A3-2a-1 `detachOnDisconnect: true`), disconnecting SSE ONLY unsubscribes & wakes the observer:
   * it NEVER calls `onInvalidate()`, NEVER clears the shared `turnRedactor`, and keeps local chunk buffers isolated (`B1`).
   */
  detachedMode?: boolean;
  /** Invoked on `ReadableStream.cancel()` in `detachedMode` to wake & exit the observer iterator cleanly. */
  onObserverDetach?: () => void;
  /** When `true`, `done` was already committed by the background completion chain so SSE skips re-committing (`B4`). */
  skipCommitInSse?: boolean;
}): Response {
  const enc = new TextEncoder();
  const isDetached = params.detachedMode === true;
  const localText = isDetached ? createObserverLocalScrubber(params.turnRedactor.executorRedactor) : null;
  const localThink = isDetached ? createObserverLocalScrubber(params.turnRedactor.executorRedactor) : null;
  const pushText = (d: string) => (localText ? localText.push(d) : params.turnRedactor.pushText(d));
  const flushText = () => (localText ? localText.flush() : params.turnRedactor.flushText());
  const pushThinking = (d: string) => (localThink ? localThink.push(d) : params.turnRedactor.pushThinking(d));
  const flushThinking = () => (localThink ? localThink.flush() : params.turnRedactor.flushThinking());
  let closed = false;
  let streamClosed = false;
  let unsubscribeExec: (() => void) | null = null;
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const closeStream = () => {
        closed = true;
        if (streamClosed) return;
        streamClosed = true;
        try { controller.close(); } catch { /* already closed */ }
      };
      const send = (ev: string, data: unknown) => {
        if (closed) return;
        try { controller.enqueue(enc.encode(formatSseFrame(ev, data))); } catch { closeStream(); }
      };
      try {
        send("meta", params.safeMeta);
        if (params.subscribeExecutorEvents) {
          unsubscribeExec = params.subscribeExecutorEvents((ev) => {
            if (closed) return;
            const basis = params.checkBasis();
            if (!basis.ok) {
              params.onInvalidate();
              send("error", { ...basis.payload, status: basis.status });
              closeStream();
              return;
            }
            if (ev.type === "tool_start") {
              send("tool_start", {
                callId: ev.callId,
                toolName: ev.toolName,
                ...(ev.stepIndex !== undefined ? { stepIndex: ev.stepIndex } : {}),
              });
            } else if (ev.type === "tool_update") {
              const safeDelta = params.turnRedactor.redactText(ev.delta);
              if (safeDelta) {
                send("tool_update", {
                  callId: ev.callId,
                  toolName: ev.toolName,
                  stream: ev.stream,
                  delta: safeDelta,
                });
              }
            } else if (ev.type === "tool_end") {
              send("tool_end", {
                callId: ev.callId,
                toolName: ev.toolName,
                status: ev.status,
                ...(ev.durationMs !== undefined ? { durationMs: ev.durationMs } : {}),
                outputSha256: ev.outputSha256,
              });
            } else if (ev.type === "s2_status") {
              send("s2_status", {
                kind: ev.kind,
                detail: params.turnRedactor.redactText(ev.detail),
                ...(ev.attempt !== undefined ? { attempt: ev.attempt } : {}),
                ...(ev.maxAttempts !== undefined ? { maxAttempts: ev.maxAttempts } : {}),
              });
            }
          });
        }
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
              const safeDelta = pushText(ev.delta);
              if (safeDelta) send("text_delta", { delta: safeDelta });
            } else if (ev.type === "thinking_delta") {
              const safeThink = pushThinking(ev.delta);
              if (safeThink) send("thinking_delta", { delta: safeThink });
            } else if (params.allowedToolNames.has(ev.toolCall.name)) {
              send("tool_call", { toolCall: params.turnRedactor.redactUnknown(ev.toolCall) });
            }
          } else if (ev.type === "done") {
            const tailThink = flushThinking();
            if (tailThink) send("thinking_delta", { delta: tailThink });
            const tailText = flushText();
            if (tailText) send("text_delta", { delta: tailText });
            if (params.skipCommitInSse) {
              send("done", params.buildDonePayload(ev.result));
              continue;
            }
            const rawSafeResult = params.turnRedactor.redactUnknown(ev.result);
            let safeResult: ModelTurnResult = {
              ...rawSafeResult,
              toolCalls: rawSafeResult.toolCalls.filter((tc) => params.allowedToolNames.has(tc.name)),
            };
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
              const fThink = flushThinking();
              if (fThink) send("thinking_delta", { delta: fThink });
              const fText = flushText();
              if (fText) send("text_delta", { delta: fText });
              safeResult = resolved.result;
            }
            const committed = params.commit(safeResult.text, safeResult);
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
            const tailText = flushText();
            if (tailText) send("text_delta", { delta: tailText });
            send("error", params.formatError(new Error(ev.errorMessage), ev.errorMessage));
          }
        }
      } catch (err) {
        if (!closed) {
          const basis = params.checkBasis();
          if (!basis.ok) send("error", { ...basis.payload, status: basis.status });
          else send("error", params.formatError(err, err instanceof Error ? err.message : "StreamFailed"));
        }
      } finally {
        unsubscribeExec?.();
        unsubscribeExec = null;
        if (!isDetached) {
          params.turnRedactor.clear();
          params.onFinally();
        } else {
          params.onObserverDetach?.();
        }
        closeStream();
      }
    },
    cancel() {
      closed = true;
      streamClosed = true;
      unsubscribeExec?.();
      unsubscribeExec = null;
      if (isDetached) {
        params.onObserverDetach?.();
      } else {
        params.onInvalidate();
      }
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache" },
  });
}
