import crypto from "node:crypto";
import type { ImageContent, TextContent, ToolCall } from "@earendil-works/pi-ai";
import {
  runS2ExecutionLoop,
  type S2HistoryMessage,
  type S2ToolBackend,
  type S2ToolDescriptor,
} from "../../../cognition/src/index.ts";
import type { CapToken, Microkernel, Right } from "../../../kernel/src/index.ts";
import {
  zeroBuffer,
  type OutputRedactor,
  type PreSendSecretScanner,
} from "../../../secrets/src/index.ts";
import {
  BudgetExceededError,
  type ModelPort,
  type ModelTurnMessage,
  type ModelTurnResult,
  type TurnToolDefinition,
} from "../model/index.ts";
import {
  assertOutboundPromptClean,
  createExecutorStreamRedactors,
  emitRedactedExecutorEvent,
  parseStructuredPayload,
  redactExecutorText,
  resolveStepApiKeyBuffer,
  sha256Text,
  type ExecutorCapabilities,
  type ExecutorPort,
  type ExecutorStepRequest,
  type ExecutorStepResult,
  type ExecutorToolTranscript,
} from "./types.ts";

export interface S2ExecutorAdapterOptions {
  modelPort: ModelPort;
  kernel?: Microkernel;
  backendFactory?: (req: ExecutorStepRequest) => S2ToolBackend;
  capFactory?: (req: ExecutorStepRequest) => CapToken;
  capCeilingResolver?: (req: ExecutorStepRequest) => { allowedRights: Right[]; allowFileWrite: boolean };
  redactor?: OutputRedactor;
  scanner?: PreSendSecretScanner;
  nowMs?: () => number;
}

function defaultS2Cap(kernel: Microkernel, req: ExecutorStepRequest, allowFileWrite: boolean): CapToken {
  const bootNow = kernel.clock.bootNowMs();
  const rights: Right[] = (req.capCeiling.allowedRights as Right[]).filter(
    (r) => r === "ReadPlain" || r === "Propose" || (r === "Commit" && req.spaceId !== null),
  );
  if (!rights.includes("ReadPlain")) rights.push("ReadPlain");
  const target = req.spaceId ? `space:${req.spaceId}` : `compartment:${req.compartmentId}`;
  return {
    id: `cap_s2_${crypto.randomUUID().slice(0, 12)}`,
    issuer: "s2-executor",
    subject: req.botId ?? "brain",
    compartment: req.compartmentId,
    allowedActions: rights.flatMap((right) => [
      { right, target, purpose: "*", worldScope: "real" as const },
      ...(right === "Commit" && allowFileWrite && req.spaceId !== null
        ? [{ right, target: "*", purpose: "file_write", worldScope: "real" as const }]
        : []),
    ]),
    issuedEpoch: kernel.getAuthorityEpoch(),
    execExpiresBootMs: bootNow + 10 * 60_000,
    kekExpiresBootMs: bootNow + 10 * 60_000,
    worldScope: "real",
    maxDisclosureBits: 0,
  };
}

function createNoopReadOnlyBackend(): S2ToolBackend {
  const fail = (name: string): Promise<never> =>
    Promise.reject(new Error(`S2BackendNotConfigured: '${name}' requires a daemon Space backend`));
  return {
    docCatalog: () => fail("doc_catalog"),
    docReadWindow: () => fail("doc_read_window"),
    docSearch: () => fail("doc_search"),
    sandboxCompute: () => fail("sandbox_compute"),
    notePatchBlocks: () => fail("note_patch_blocks"),
    filesPatchBatch: () => fail("files_patch_batch"),
    verifyRecipe: () => fail("verify_recipe"),
    requestConfirmation: () => fail("request_confirmation"),
  };
}

function modelHistoryToS2(history: readonly ModelTurnMessage[] | undefined): S2HistoryMessage[] {
  if (!history || history.length === 0) return [];
  return history.map((m) => {
    const text =
      typeof m.content === "string"
        ? m.content
        : m.content
            .filter((b): b is TextContent => b.type === "text")
            .map((b) => b.text)
            .join("");
    if (m.role === "toolResult") {
      return {
        role: "toolResult",
        content: text,
        toolCallId: m.toolCallId,
        toolName: m.toolName,
        isError: m.isError,
        timestampMs: m.timestampMs,
      };
    }
    if (m.role === "assistant") {
      return {
        role: "assistant",
        content: text,
        toolCalls: m.toolCalls?.map((tc) => ({
          id: tc.id,
          name: tc.name,
          arguments: tc.arguments,
        })),
        timestampMs: m.timestampMs,
      };
    }
    return { role: "user", content: text, timestampMs: m.timestampMs };
  });
}

function redactUnknownForHistory(value: unknown, redactor: OutputRedactor | undefined): unknown {
  if (typeof value === "string") return redactExecutorText(value, redactor);
  if (Array.isArray(value)) return value.map((v) => redactUnknownForHistory(v, redactor));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = redactUnknownForHistory(v, redactor);
    }
    return out;
  }
  return value;
}

function s2HistoryToModel(
  s2History: readonly S2HistoryMessage[],
  initialUserIndex: number,
  images: readonly ImageContent[] | undefined,
  redactor: OutputRedactor | undefined,
): ModelTurnMessage[] {
  return s2History.map((m, idx) => {
    if (m.role === "toolResult") {
      return {
        role: "toolResult",
        toolCallId: m.toolCallId ?? `tc_${idx}`,
        toolName: m.toolName ?? "tool",
        content: redactExecutorText(m.content, redactor),
        isError: m.isError,
        timestampMs: m.timestampMs,
      };
    }
    if (m.role === "assistant") {
      const toolCalls: ToolCall[] | undefined = m.toolCalls?.map((tc) => ({
        type: "toolCall",
        id: tc.id,
        name: tc.name,
        arguments: redactUnknownForHistory(tc.arguments, redactor) as ToolCall["arguments"],
      }));
      return {
        role: "assistant",
        content: redactExecutorText(m.content, redactor),
        ...(toolCalls && toolCalls.length > 0 ? { toolCalls } : {}),
        timestampMs: m.timestampMs,
      };
    }
    if (idx === initialUserIndex && images && images.length > 0) {
      return {
        role: "user",
        content: [{ type: "text", text: m.content }, ...images],
        timestampMs: m.timestampMs,
      };
    }
    return { role: "user", content: m.content, timestampMs: m.timestampMs };
  });
}

function toTurnToolDefs(tools: readonly S2ToolDescriptor[]): TurnToolDefinition[] {
  return tools.map((t) => ({
    name: t.name,
    description: t.description,
    parameters: t.parameters,
    tier: t.tier,
    priority: t.priority,
    requiresFileWrite: t.requiresFileWrite,
  }));
}

/**
 * Built-in Ring-1.5 `S2` lightweight execution kernel adapter (`harness: "s2"`).
 * Composes strictly over `ModelPort` (`@earendil-works/pi-ai`) + frozen Ring-1 `packages/vm` — ZERO external CLI dependency.
 */
export class S2ExecutorAdapter implements ExecutorPort {
  readonly recordsSpendDirectly = true;
  readonly capabilities: ExecutorCapabilities = {
    harness: "s2",
    supportsStreaming: true,
    supportsResume: true,
    supportsToolCalls: true,
    supportsStructuredOutput: true,
    requiresExternalBinary: false,
  };

  private readonly opts: S2ExecutorAdapterOptions;
  private readonly nowMs: () => number;

  constructor(opts: S2ExecutorAdapterOptions) {
    this.opts = opts;
    this.nowMs = opts.nowMs ?? (() => Date.now());
  }

  async isAvailable(): Promise<{ available: boolean; reason?: string }> {
    return { available: true };
  }

  async executeStep(req: ExecutorStepRequest): Promise<ExecutorStepResult> {
    const activeRedactor = req.redactor ?? this.opts.redactor;
    const activeScanner = req.scanner ?? this.opts.scanner;
    assertOutboundPromptClean(activeScanner, req);
    if (req.signal.aborted) {
      throw new Error("ExecutorAborted: signal already aborted before S2 dispatch");
    }

    const kernel = req.s2Kernel ?? this.opts.kernel;
    if (!kernel) {
      throw new Error("S2KernelMissing: S2ExecutorAdapter requires a Ring-0 Microkernel");
    }
    const backend =
      req.s2Backend ??
      (this.opts.backendFactory ? this.opts.backendFactory(req) : createNoopReadOnlyBackend());
    const resolvedCap = this.opts.capCeilingResolver ? this.opts.capCeilingResolver(req) : null;
    const effectiveAllowedRights = resolvedCap
      ? resolvedCap.allowedRights
      : (req.capCeiling.allowedRights as Right[]);
    const effectiveAllowFileWrite =
      (resolvedCap ? resolvedCap.allowFileWrite : req.capCeiling.allowFileWrite) && req.spaceId !== null;
    const cap =
      req.s2Cap ??
      (this.opts.capFactory
        ? this.opts.capFactory(req)
        : defaultS2Cap(kernel, req, effectiveAllowFileWrite));

    const startMs = this.nowMs();
    emitRedactedExecutorEvent(req.onEvent, activeRedactor, { type: "status", state: "thinking" });

    const userText = req.outputSchema
      ? `${req.prompt}\n\nRespond with a valid JSON object matching this schema:\n${JSON.stringify(req.outputSchema)}`
      : req.prompt;
    const initialUserPayload = req.dynamicContext ? `${req.dynamicContext}\n\n${userText}` : userText;
    const baseHistory = modelHistoryToS2(req.history);
    const initialUserIndex = baseHistory.length;
    const initialHistory: S2HistoryMessage[] = [
      ...baseHistory,
      { role: "user", content: initialUserPayload, timestampMs: startMs },
    ];

    let totalInputTokens = 0;
    let totalOutputTokens = 0;
    let totalCacheReadTokens = 0;
    let totalCacheWriteTokens = 0;
    let totalCostUsd = 0;
    let anyUsageObserved = false;
    let sawErrorOrAbort = false;
    let lastTurnResult: ModelTurnResult | null = null;
    const allToolCalls: ToolCall[] = [];

    const turnCapUsd =
      Number.isFinite(req.maxCostUsd) && req.maxCostUsd > 0 ? req.maxCostUsd : null;

    const emitAggregatedUsage = (origin: "reported" | "estimated"): void => {
      if (!anyUsageObserved) return;
      req.onUsageObserved?.({
        inputTokens: totalInputTokens,
        outputTokens: totalOutputTokens,
        cacheReadTokens: totalCacheReadTokens,
        cacheWriteTokens: totalCacheWriteTokens,
        costUsd: totalCostUsd,
        usageOrigin: origin,
      });
    };

    const allowedRights = effectiveAllowedRights;
    const allowedToolNames =
      req.allowedTools && req.allowedTools.length > 0 ? req.allowedTools : undefined;
    const isStandaloneTurn =
      req.turnKind === "space_runtime" || req.turnKind === "bot_direct";
    const passthroughTurnTools =
      req.turnTools && req.turnTools.length > 0 ? req.turnTools : undefined;

    try {
      const loopRes = await runS2ExecutionLoop({
        runId: req.runId,
        spaceId: req.spaceId,
        compartmentId: req.compartmentId,
        kernel,
        cap,
        allowedRights,
        allowFileWrite: effectiveAllowFileWrite,
        allowedToolNames,
        passthroughNonS2ToolCalls: isStandaloneTurn,
        initialHistory,
        maxToolSteps: req.maxToolSteps,
        chunkSteps: req.s2ChunkSteps,
        softInlineTokenCeiling: req.s2SoftInlineTokenCeiling,
        targetTokens: req.s2TargetTokens,
        signal: req.signal,
        validateRunBasis: req.validateRunBasis,
        backend,
        nowMs: this.nowMs,
        callModel: async ({ stepIndex, history, tools, signal }) => {
          if (turnCapUsd !== null && totalCostUsd >= turnCapUsd) {
            throw new BudgetExceededError("task", totalCostUsd, turnCapUsd);
          }
          const stepKeyBuf = resolveStepApiKeyBuffer(req);
          let handle: ReturnType<ModelPort["streamTurn"]>;
          try {
            const apiKeyStr = stepKeyBuf ? stepKeyBuf.toString("utf8") : undefined;
            const turnTools =
              stepIndex === 0 &&
              passthroughTurnTools &&
              (tools.length === 0 || passthroughTurnTools.every((t) => !tools.some((s) => s.name === t.name)))
                ? passthroughTurnTools
                : toTurnToolDefs(tools);
            const common = {
              provider: req.provider,
              modelId: req.modelId,
              spaceId: req.spaceId,
              taskId: req.taskId ?? `s2:${req.runId}`,
              staticSystemPrefix: req.staticSystemPrefix,
              tools: turnTools,
              thinkingEffort: req.thinkingEffort,
              explicitWeight:
                req.explicitWeight ?? (turnTools.length > 0 ? "heavyweight" : "lightweight"),
              maxTokens: req.maxTokens,
              apiKey: apiKeyStr,
              onSpendSettled: (record: {
                inputTokens: number;
                outputTokens: number;
                cacheReadTokens: number;
                cacheWriteTokens: number;
                costUsd: number;
              }) => {
                anyUsageObserved = true;
                totalInputTokens += record.inputTokens;
                totalOutputTokens += record.outputTokens;
                totalCacheReadTokens += record.cacheReadTokens;
                totalCacheWriteTokens += record.cacheWriteTokens;
                totalCostUsd += record.costUsd;
              },
              signal,
            };

            handle =
              stepIndex === 0
                ? this.opts.modelPort.streamTurn({
                    ...common,
                    dynamicContext: req.dynamicContext,
                    userText,
                    images: req.images,
                    history: req.history,
                  })
                : this.opts.modelPort.streamTurn({
                    ...common,
                    dynamicContext: undefined,
                    userText: "",
                    history: s2HistoryToModel(history, initialUserIndex, req.images, activeRedactor),
                  });
            if (stepIndex === 0) req.onStreamReady?.();
          } finally {
            if (stepKeyBuf) zeroBuffer(stepKeyBuf);
          }

          const streamRedactors = createExecutorStreamRedactors(req.onEvent, activeRedactor);
          try {
            for await (const ev of handle.events) {
              if (ev.type === "text_delta") {
                const safe = streamRedactors.pushDelta(ev.delta);
                if (safe) req.onModelStreamEvent?.({ type: "text_delta", delta: safe });
              } else if (ev.type === "thinking_delta") {
                const safe = streamRedactors.pushThinking(ev.delta);
                if (safe) req.onModelStreamEvent?.({ type: "thinking_delta", delta: safe });
              } else if (ev.type === "tool_call") {
                const safeToolCall: ToolCall = {
                  ...ev.toolCall,
                  arguments: redactUnknownForHistory(ev.toolCall.arguments, activeRedactor) as ToolCall["arguments"],
                };
                allToolCalls.push(safeToolCall);
                req.onModelStreamEvent?.({ type: "tool_call", toolCall: safeToolCall });
                emitRedactedExecutorEvent(req.onEvent, activeRedactor, {
                  type: "tool_start",
                  toolName: ev.toolCall.name,
                  callId: ev.toolCall.id,
                });
              } else if (ev.type === "error") {
                sawErrorOrAbort = true;
                const tail = streamRedactors.flushAll();
                if (tail.thinkingTail) req.onModelStreamEvent?.({ type: "thinking_delta", delta: tail.thinkingTail });
                if (tail.deltaTail) req.onModelStreamEvent?.({ type: "text_delta", delta: tail.deltaTail });
                const safeErr = redactExecutorText(ev.errorMessage, activeRedactor);
                req.onModelStreamEvent?.({ type: "error", errorMessage: safeErr });
              }
            }
            const endTail = streamRedactors.flushAll();
            if (endTail.thinkingTail) req.onModelStreamEvent?.({ type: "thinking_delta", delta: endTail.thinkingTail });
            if (endTail.deltaTail) req.onModelStreamEvent?.({ type: "text_delta", delta: endTail.deltaTail });
            const turn = await handle.result();
            lastTurnResult = turn;
            if (turnCapUsd !== null && totalCostUsd > turnCapUsd) {
              throw new BudgetExceededError("task", totalCostUsd, turnCapUsd);
            }
            return {
              text: redactExecutorText(turn.text, activeRedactor),
              thinking: redactExecutorText(turn.thinking, activeRedactor),
              toolCalls: turn.toolCalls.map((tc) => ({
                id: tc.id,
                name: tc.name,
                arguments: tc.arguments,
              })),
              stopReason: turn.stopReason,
            };
          } catch (err) {
            sawErrorOrAbort = true;
            streamRedactors.flushAll();
            try {
              await handle.result();
            } catch {
              // Ensure ModelPort spend settles before propagating
            }
            throw err;
          }
        },
      });

      const safeText = redactExecutorText(loopRes.text, activeRedactor);
      const safeThinking = redactExecutorText(loopRes.thinking, activeRedactor);
      const durationMs = Math.max(0, this.nowMs() - startMs);
      const totalTokens = totalInputTokens + totalOutputTokens;
      const denom = totalInputTokens + totalCacheReadTokens;
      const cachedRatio = denom > 0 ? totalCacheReadTokens / denom : 0;

      const toolTranscripts: ExecutorToolTranscript[] = loopRes.trace.toolCalls.map((t) => {
        const excerpt = redactExecutorText(
          `${t.toolName}(${t.status}${t.batchId ? `, batch=${t.batchId}` : ""}${t.fiberId ? `, fiber=${t.fiberId}` : ""})`,
          activeRedactor,
        );
        const status: ExecutorToolTranscript["status"] =
          t.status === "blocked" ? "blocked" : t.status === "error" ? "error" : "ok";
        emitRedactedExecutorEvent(req.onEvent, activeRedactor, {
          type: "tool_end",
          toolName: t.toolName,
          callId: t.callId,
          status,
          outputSha256: sha256Text(excerpt),
        });
        return { toolName: t.toolName, status, outputSha256: sha256Text(excerpt), excerpt };
      });

      emitAggregatedUsage("reported");
      emitRedactedExecutorEvent(req.onEvent, activeRedactor, {
        type: "usage",
        inputTokens: totalInputTokens,
        outputTokens: totalOutputTokens,
        costUsd: totalCostUsd,
      });
      emitRedactedExecutorEvent(req.onEvent, activeRedactor, { type: "status", state: "done" });

      const aggregatedTurn: ModelTurnResult | undefined = lastTurnResult
        ? {
            ...(lastTurnResult as ModelTurnResult),
            text: safeText,
            thinking: safeThinking,
            toolCalls: allToolCalls,
            stopReason: loopRes.stopReason as ModelTurnResult["stopReason"],
            usage: {
              inputTokens: totalInputTokens,
              outputTokens: totalOutputTokens,
              cacheReadTokens: totalCacheReadTokens,
              cacheWriteTokens: totalCacheWriteTokens,
              totalTokens,
              cachedRatio,
              costUsd: totalCostUsd,
            },
            latencyMs: durationMs,
          }
        : undefined;

      if (aggregatedTurn) {
        req.onModelStreamEvent?.({ type: "done", result: aggregatedTurn });
      }

      const structuredPayload = parseStructuredPayload(safeText);
      return {
        text: safeText,
        ...(structuredPayload ? { structuredPayload } : {}),
        toolTranscripts,
        usage: {
          inputTokens: totalInputTokens,
          outputTokens: totalOutputTokens,
          cacheReadTokens: totalCacheReadTokens,
          cacheWriteTokens: totalCacheWriteTokens,
          costUsd: totalCostUsd,
          durationMs,
        },
        usageOrigin: anyUsageObserved ? "reported" : "unavailable",
        harness: "s2",
        provider: req.provider,
        modelId: req.modelId,
        ...(aggregatedTurn ? { modelTurnResult: aggregatedTurn } : {}),
        s2Trace: loopRes.trace,
        batchIds: loopRes.batchIds,
        suspendedFiberId: loopRes.suspendedFiberId,
      };
    } catch (err) {
      sawErrorOrAbort = true;
      emitAggregatedUsage("estimated");
      emitRedactedExecutorEvent(req.onEvent, activeRedactor, {
        type: "status",
        state: "error",
        detail: redactExecutorText(err instanceof Error ? err.message : String(err), activeRedactor),
      });
      throw err;
    }
  }
}
