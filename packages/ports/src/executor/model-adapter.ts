import crypto from "node:crypto";
import { zeroBuffer, type OutputRedactor, type PreSendSecretScanner } from "../../../secrets/src/index.ts";
import type { ModelPort } from "../model/index.ts";
import { redactModelHistoryForWire } from "./s2-adapter-helpers.ts";
import {
  assertOutboundPromptClean,
  createExecutorStreamRedactors,
  emitRedactedExecutorEvent,
  parseStructuredPayload,
  redactExecutorText,
  redactOutboundWireText,
  resolveStepApiKeyBuffer,
  sha256Text,
  type ExecutorCapabilities,
  type ExecutorPort,
  type ExecutorStepRequest,
  type ExecutorStepResult,
  type ExecutorToolTranscript,
} from "./types.ts";

export interface ModelExecutorAdapterOptions {
  modelPort: ModelPort;
  redactor?: OutputRedactor;
  scanner?: PreSendSecretScanner;
  nowMs?: () => number;
}

/**
 * Built-in default ExecutorPort over @earendil-works/pi-ai (`ModelPort`).
 * Streams redacted delta/thinking/tool/usage events and reports exact token + cache + USD accounting.
 */
export class ModelExecutorAdapter implements ExecutorPort {
  readonly recordsSpendDirectly = true;
  readonly capabilities: ExecutorCapabilities = {
    harness: "model",
    supportsStreaming: true,
    supportsResume: false,
    supportsToolCalls: true,
    supportsStructuredOutput: true,
    requiresExternalBinary: false,
  };

  private readonly modelPort: ModelPort;
  private readonly redactor?: OutputRedactor;
  private readonly scanner?: PreSendSecretScanner;
  private readonly nowMs: () => number;

  constructor(opts: ModelExecutorAdapterOptions) {
    this.modelPort = opts.modelPort;
    this.redactor = opts.redactor;
    this.scanner = opts.scanner;
    this.nowMs = opts.nowMs ?? (() => Date.now());
  }

  async isAvailable(): Promise<{ available: boolean; reason?: string }> {
    return { available: true };
  }

  async executeStep(req: ExecutorStepRequest): Promise<ExecutorStepResult> {
    const activeRedactor = req.redactor ?? this.redactor;
    const activeScanner = req.scanner ?? this.scanner;
    assertOutboundPromptClean(activeScanner, req);
    if (req.signal.aborted) {
      throw new Error("ExecutorAborted: signal already aborted before model dispatch");
    }

    const startMs = this.nowMs();
    emitRedactedExecutorEvent(req.onEvent, activeRedactor, { type: "status", state: "thinking" });

    const userText = req.outputSchema
      ? `${req.prompt}\n\nRespond with a valid JSON object matching this schema:\n${JSON.stringify(req.outputSchema)}`
      : req.prompt;

    const keyBuf = resolveStepApiKeyBuffer(req);
    let sawErrorOrAbort = false;
    let usageNotified = false;
    let handle: ReturnType<ModelPort["streamTurn"]>;
    try {
      const apiKeyStr = keyBuf ? keyBuf.toString("utf8") : undefined;
      handle = this.modelPort.streamTurn({
        provider: req.provider,
        modelId: req.modelId,
        spaceId: req.spaceId,
        taskId: req.taskId ?? `collab:${req.runId}`,
        staticSystemPrefix: redactOutboundWireText(req.staticSystemPrefix, activeRedactor, req.outboundRedactor),
        dynamicContext: req.dynamicContext
          ? redactOutboundWireText(req.dynamicContext, activeRedactor, req.outboundRedactor)
          : req.dynamicContext,
        userText: redactOutboundWireText(userText, activeRedactor, req.outboundRedactor),
        history: redactModelHistoryForWire(req.history, activeRedactor, req.outboundRedactor),
        images: req.images,
        tools: req.turnTools,
        thinkingEffort: req.thinkingEffort,
        explicitWeight: req.explicitWeight ?? "heavyweight",
        maxTokens: req.maxTokens,
        apiKey: apiKeyStr,
        onSpendSettled: (record) => {
          usageNotified = true;
          req.onUsageObserved?.({
            inputTokens: record.inputTokens,
            outputTokens: record.outputTokens,
            cacheReadTokens: record.cacheReadTokens,
            cacheWriteTokens: record.cacheWriteTokens,
            costUsd: record.costUsd,
            usageOrigin: sawErrorOrAbort || req.signal.aborted ? "estimated" : "reported",
          });
        },
        signal: req.signal,
      });
      req.onStreamReady?.();
    } finally {
      if (keyBuf) zeroBuffer(keyBuf);
    }

    const streamRedactors = createExecutorStreamRedactors(req.onEvent, activeRedactor);
    const toolTranscripts: ExecutorToolTranscript[] = [];
    try {
      for await (const ev of handle.events) {
        if (ev.type === "text_delta") {
          const safe = streamRedactors.pushDelta(ev.delta);
          if (safe) req.onModelStreamEvent?.({ type: "text_delta", delta: safe });
        } else if (ev.type === "thinking_delta") {
          const safe = streamRedactors.pushThinking(ev.delta);
          if (safe) req.onModelStreamEvent?.({ type: "thinking_delta", delta: safe });
        } else if (ev.type === "tool_call") {
          req.onModelStreamEvent?.({ type: "tool_call", toolCall: ev.toolCall });
          const callId = `tc_${crypto.randomUUID().slice(0, 12)}`;
          const serialized = redactExecutorText(JSON.stringify(ev.toolCall), activeRedactor);
          const outputSha256 = sha256Text(serialized);
          emitRedactedExecutorEvent(req.onEvent, activeRedactor, {
            type: "tool_start",
            toolName: ev.toolCall.name,
            callId,
          });
          emitRedactedExecutorEvent(req.onEvent, activeRedactor, {
            type: "tool_end",
            toolName: ev.toolCall.name,
            callId,
            status: "ok",
            outputSha256,
          });
          toolTranscripts.push({
            toolName: ev.toolCall.name,
            status: "ok",
            outputSha256,
            excerpt: serialized.slice(0, 400),
          });
        } else if (ev.type === "error") {
          sawErrorOrAbort = true;
          const tail = streamRedactors.flushAll();
          if (tail.thinkingTail) req.onModelStreamEvent?.({ type: "thinking_delta", delta: tail.thinkingTail });
          if (tail.deltaTail) req.onModelStreamEvent?.({ type: "text_delta", delta: tail.deltaTail });
          const safeErr = redactExecutorText(ev.errorMessage, activeRedactor);
          req.onModelStreamEvent?.({ type: "error", errorMessage: safeErr });
          emitRedactedExecutorEvent(req.onEvent, activeRedactor, {
            type: "status",
            state: "error",
            detail: safeErr,
          });
        }
      }

      const endTail = streamRedactors.flushAll();
      if (endTail.thinkingTail) req.onModelStreamEvent?.({ type: "thinking_delta", delta: endTail.thinkingTail });
      if (endTail.deltaTail) req.onModelStreamEvent?.({ type: "text_delta", delta: endTail.deltaTail });
      const turn = await handle.result();
      const safeText = redactExecutorText(turn.text, activeRedactor);
      const safeThinking = redactExecutorText(turn.thinking, activeRedactor);
      const safeTurn = { ...turn, text: safeText, thinking: safeThinking };
      req.onModelStreamEvent?.({ type: "done", result: safeTurn });
      const structuredPayload = parseStructuredPayload(safeText);
      const durationMs = Math.max(0, this.nowMs() - startMs);

      if (!usageNotified) {
        usageNotified = true;
        req.onUsageObserved?.({
          inputTokens: turn.usage.inputTokens,
          outputTokens: turn.usage.outputTokens,
          cacheReadTokens: turn.usage.cacheReadTokens,
          cacheWriteTokens: turn.usage.cacheWriteTokens,
          costUsd: turn.usage.costUsd,
          usageOrigin: "reported",
        });
      }
      emitRedactedExecutorEvent(req.onEvent, activeRedactor, {
        type: "usage",
        inputTokens: turn.usage.inputTokens,
        outputTokens: turn.usage.outputTokens,
        costUsd: turn.usage.costUsd,
      });
      emitRedactedExecutorEvent(req.onEvent, activeRedactor, { type: "status", state: "done" });

      return {
        text: safeText,
        ...(structuredPayload ? { structuredPayload } : {}),
        toolTranscripts,
        usage: {
          inputTokens: turn.usage.inputTokens,
          outputTokens: turn.usage.outputTokens,
          cacheReadTokens: turn.usage.cacheReadTokens,
          cacheWriteTokens: turn.usage.cacheWriteTokens,
          costUsd: turn.usage.costUsd,
          durationMs,
        },
        usageOrigin: "reported",
        harness: "model",
        provider: req.provider,
        modelId: req.modelId,
        modelTurnResult: safeTurn,
      };
    } catch (err) {
      sawErrorOrAbort = true;
      streamRedactors.flushAll();
      // Always wait for ModelPort settlement so `onSpendSettled` -> `onUsageObserved` fires BEFORE exiting.
      let settlementErr: unknown = null;
      try {
        await handle.result();
      } catch (rErr) {
        settlementErr = rErr;
      }
      if (settlementErr && settlementErr !== err) {
        const msg = settlementErr instanceof Error ? settlementErr.message : String(settlementErr);
        if (/Spend|SQLITE|Persistence/i.test(msg)) throw settlementErr;
      }
      throw err;
    } finally {
      streamRedactors.flushAll();
    }
  }
}
