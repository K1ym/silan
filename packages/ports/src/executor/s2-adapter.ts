import type { ToolCall } from "@earendil-works/pi-ai";
import {
  estimateS2HistoryTokens,
  filterS2ToolsForCapabilities,
  getS2ToolDescriptor,
  isRuntimeS2CheckpointMessage,
  runS2ExecutionLoop,
  S2PinnedMediaOverflowError,
  type S2HistoryMessage,
  type S2ToolBackend,
} from "../../../cognition/src/index.ts";
import type { SpendRecord } from "../../../contracts/src/index.ts";
import type { CapToken, Microkernel, Right } from "../../../kernel/src/index.ts";
import {
  zeroBuffer,
  type OutputRedactor,
  type PreSendSecretScanner,
} from "../../../secrets/src/index.ts";
import {
  BudgetExceededError,
  estimateToolSchemaTokens,
  selectLightweightToolsWithActivation,
  type ModelPort,
  type ModelTurnResult,
} from "../model/index.ts";
import { S2BudgetRuntime } from "./s2-budget-runtime.ts";
import {
  createInitialUserOriginToken,
  createNoopReadOnlyBackend,
  createS2LifecycleForwarder,
  defaultS2Cap,
  findInitialUserMessageIndexByOrigin,
  isInitialUserMessageOrigin,
  modelHistoryToS2,
  normalizeToolCallId,
  redactModelHistoryForWire,
  redactSectionsForWire,
  redactUnknownForHistory,
  s2HistoryToModel,
  stampVaultEntriesWithOrigin,
  stripInitialUserMessageOrigin,
  tagInitialUserMessageOrigin,
  toTurnToolDefs,
} from "./s2-adapter-helpers.ts";
import {
  assertOutboundPromptClean,
  createExecutorStreamRedactors,
  emitRedactedExecutorEvent,
  parseStructuredPayload,
  redactExecutorText,
  redactOutboundWireText,
  resolveEffectiveStepCostCapUsd,
  resolveStepApiKeyBuffer,
  sha256Text,
  type ExecutorCapabilities,
  type ExecutorPort,
  type ExecutorStepRequest,
  type ExecutorStepResult,
  type ExecutorToolTranscript,
  type UsageOrigin,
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
    const outboundRedactor = req.outboundRedactor;
    const activeScanner = req.scanner ?? this.opts.scanner;
    assertOutboundPromptClean(activeScanner, req);
    const rawExternalConstraints = req.externalActiveConstraintsBlock;
    const scrubbedExternalConstraints =
      rawExternalConstraints && rawExternalConstraints.trim().length > 0
        ? redactOutboundWireText(rawExternalConstraints, activeRedactor, outboundRedactor).trim()
        : undefined;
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
    const isResumedRun = Boolean(req.s2InitialHistory && req.s2InitialHistory.length > 0);
    const initialUserPayload = req.dynamicContext ? `${req.dynamicContext}\n\n${userText}` : userText;
    const baseHistory = isResumedRun ? [] : modelHistoryToS2(req.history);
    const initialUserOriginToken = isResumedRun ? null : createInitialUserOriginToken();
    const initialHistory: S2HistoryMessage[] = isResumedRun
      ? req.s2InitialHistory!.map((m) => ({ ...m }))
      : [
          ...baseHistory,
          tagInitialUserMessageOrigin(
            {
              role: "user",
              content: initialUserPayload,
              timestampMs: startMs,
              isCurrentTurn: true,
              producerBotId: req.botId ?? null,
              producerCompartmentId: req.botCompartmentId ?? null,
            },
            initialUserOriginToken!,
          ),
        ];

    let totalInputTokens = 0;
    let totalOutputTokens = 0;
    let totalCacheReadTokens = 0;
    let totalCacheWriteTokens = 0;
    let totalCostUsd = 0;
    let dispatchedProviderCalls = 0;
    let settledProviderCalls = 0;
    let sawReportedUsage = false;
    let sawEstimatedUsage = false;
    let sawUnavailableUsage = false;
    let emittedForCurrentState = false;
    let lastTurnResult: ModelTurnResult | null = null;
    const allToolCalls: ToolCall[] = [];

    const turnCapUsd = resolveEffectiveStepCostCapUsd(req.maxCostUsd, req.capCeiling.maxSpendUsdPerTurn);

    const resolveAggregatedUsageOrigin = (): UsageOrigin => {
      if (dispatchedProviderCalls === 0 && settledProviderCalls === 0) return "unavailable";
      if (sawUnavailableUsage || settledProviderCalls < dispatchedProviderCalls) return "unavailable";
      if (sawEstimatedUsage) return "estimated";
      if (sawReportedUsage) return "reported";
      return "unavailable";
    };

    const emitAggregatedUsage = (): UsageOrigin => {
      const origin = resolveAggregatedUsageOrigin();
      if (dispatchedProviderCalls > 0 || settledProviderCalls > 0) {
        emittedForCurrentState = true;
        req.onUsageObserved?.({
          inputTokens: totalInputTokens,
          outputTokens: totalOutputTokens,
          cacheReadTokens: totalCacheReadTokens,
          cacheWriteTokens: totalCacheWriteTokens,
          costUsd: totalCostUsd,
          usageOrigin: origin,
        });
      }
      return origin;
    };

    const handleBeforeProviderDispatch = (): void => {
      req.onBeforeProviderDispatch?.();
      dispatchedProviderCalls += 1;
      emittedForCurrentState = false;
    };

    const recordSettledStepSpend = (record: SpendRecord): UsageOrigin => {
      settledProviderCalls += 1;
      const origin: UsageOrigin =
        record.usageOrigin ??
        (record.costUsd > 0 ||
        record.inputTokens > 0 ||
        record.outputTokens > 0 ||
        record.cacheReadTokens > 0 ||
        record.cacheWriteTokens > 0
          ? "reported"
          : "unavailable");
      if (origin === "unavailable") {
        sawUnavailableUsage = true;
      } else {
        if (origin === "estimated") sawEstimatedUsage = true;
        else sawReportedUsage = true;
        totalInputTokens += record.inputTokens;
        totalOutputTokens += record.outputTokens;
        totalCacheReadTokens += record.cacheReadTokens;
        totalCacheWriteTokens += record.cacheWriteTokens;
        totalCostUsd += record.costUsd;
      }
      emitAggregatedUsage();
      return origin;
    };

    const latchIfDispatchedWithoutSettlement = (beforeDispatched: number, beforeSettled: number): void => {
      if (dispatchedProviderCalls > beforeDispatched && settledProviderCalls === beforeSettled) {
        sawUnavailableUsage = true;
        emitAggregatedUsage();
      }
    };

    // RT3-W1-B1: Preserve explicit empty `authorizedTools: []` / `initialMountedTools: []` (0 authorized tools)
    // instead of coercing to `undefined` ("all tools"), while keeping legacy `allowedTools` non-empty fallback.
    const authorizedToolNames =
      req.authorizedTools !== undefined
        ? req.authorizedTools
        : req.allowedTools && req.allowedTools.length > 0
          ? req.allowedTools
          : undefined;
    // RT-W1-B5: Pre-compute lightweight initialMountedToolNames (with activate_tools at priority 110) when caller
    // invokes S2ExecutorAdapter directly with `explicitWeight: "lightweight"` and omits `initialMountedTools`.
    let initialMountedToolNames: readonly string[] | undefined =
      req.initialMountedTools !== undefined ? req.initialMountedTools : undefined;
    if (initialMountedToolNames === undefined && req.explicitWeight === "lightweight") {
      const authDescs = req.s2ToolRegistry
        ? req.s2ToolRegistry.filterForCapabilities({
            spaceId: req.spaceId,
            allowFileWrite: effectiveAllowFileWrite,
            allowedRights: effectiveAllowedRights,
            allowedToolNames: authorizedToolNames,
          })
        : filterS2ToolsForCapabilities({
            spaceId: req.spaceId,
            allowFileWrite: effectiveAllowFileWrite,
            allowedRights: effectiveAllowedRights,
            allowedToolNames: authorizedToolNames,
          });
      const actDesc = req.s2ToolRegistry?.get("activate_tools")?.descriptor ?? getS2ToolDescriptor("activate_tools");
      const preSelected = selectLightweightToolsWithActivation({
        allTools: toTurnToolDefs(authDescs, req.s2PromptBundle),
        activateTool: actDesc ? toTurnToolDefs([actDesc], req.s2PromptBundle)[0] : null,
        canActivate: effectiveAllowedRights.includes("ReadPlain"),
        maxLightweightTokens: req.s2Policy?.routing.lightweightToolBudgetTokens,
      });
      initialMountedToolNames = preSelected.tools.map((t) => t.name);
    }
    const isStandaloneTurn =
      req.turnKind === "space_runtime" || req.turnKind === "bot_direct";
    const passthroughTurnTools =
      req.turnTools && req.turnTools.length > 0 ? req.turnTools : undefined;
    const useSectionedPrompt = Boolean(req.s2PromptBundle || req.staticSystemSections);
    const forwardLifecycle = createS2LifecycleForwarder(req.onEvent, activeRedactor, outboundRedactor);
    const resolvedTaskId = req.taskId ?? `s2:${req.runId}`;
    const budgetRuntime = new S2BudgetRuntime({
      modelPort: this.opts.modelPort,
      req,
      resolvedTaskId,
      turnCapUsd,
      useSectionedPrompt,
      activeRedactor,
      outboundRedactor,
      activeScanner,
      nowMs: this.nowMs,
      getTotalCostUsd: () => totalCostUsd,
      onBeforeProviderDispatch: handleBeforeProviderDispatch,
      onSpendSettled: recordSettledStepSpend,
      onLatchUnsettled: latchIfDispatchedWithoutSettlement,
    });

    try {
      const loopRes = await runS2ExecutionLoop({
        runId: req.runId,
        spaceId: req.spaceId,
        compartmentId: req.compartmentId,
        kernel,
        cap,
        allowedRights: effectiveAllowedRights,
        allowFileWrite: effectiveAllowFileWrite,
        authorizedToolNames,
        initialMountedToolNames,
        passthroughNonS2ToolCalls: isStandaloneTurn,
        initialHistory,
        policy: req.s2Policy,
        promptBundle: req.s2PromptBundle,
        promptBundleHash: req.s2PromptBundleHash,
        policyHash: req.s2PolicyHash,
        modelInfo: { provider: req.provider, modelId: req.modelId },
        workspaceSummary: req.s2WorkspaceSummary,
        spaceInstructions: req.s2SpaceInstructions,
        extraGuidelines: req.s2ExtraGuidelines,
        ...(budgetRuntime.injectViaExtraSection
          ? { extraSections: { model_runtime: budgetRuntime.scrubbedModelRuntimeSection } }
          : {}),
        maxToolSteps: req.maxToolSteps,
        chunkSteps: req.s2ChunkSteps,
        softInlineTokenCeiling: req.s2SoftInlineTokenCeiling,
        targetTokens: req.s2TargetTokens,
        signal: req.signal,
        validateRunBasis: req.validateRunBasis,
        steerQueue: req.s2SteerQueue,
        toolRegistry: req.s2ToolRegistry,
        middlewares: req.s2Middlewares,
        initialVaultEntries: req.s2InitialVaultEntries,
        ...(scrubbedExternalConstraints
          ? { externalActiveConstraintsBlock: scrubbedExternalConstraints }
          : {}),
        recovery: {
          contextWindow: budgetRuntime.hardContextWindow,
          ...(budgetRuntime.effectiveRecoveryWorkingTargetTokens !== undefined
            ? { workingContextTargetTokens: budgetRuntime.effectiveRecoveryWorkingTargetTokens }
            : {}),
          hardContextWindow: budgetRuntime.hardContextWindow,
          ...(initialUserOriginToken && req.images && req.images.length > 0
            ? {
                isPinnedCurrentTurnMessage: (m: S2HistoryMessage) =>
                  isInitialUserMessageOrigin(m, initialUserOriginToken),
                pinnedMessageExtraTokens: req.images.length * 1000,
              }
            : {}),
          desiredMaxOutput: budgetRuntime.resolvedDesiredMaxOutput,
          estimatedBasePromptTokens: budgetRuntime.estimatedBasePromptTokens,
          hasRemainingBudget: budgetRuntime.hasRemainingBudget,
          classifyError: budgetRuntime.classifyError,
          classifyResult: budgetRuntime.classifyResult,
          summarizeCompaction: async ({ systemPrompt, userPrompt, signal }) => {
            const scrubbedUserPrompt = redactOutboundWireText(userPrompt, activeRedactor, outboundRedactor);
            assertOutboundPromptClean(activeScanner, { staticSystemPrefix: systemPrompt, prompt: scrubbedUserPrompt });
            const prep = budgetRuntime.prepareCompactionSummarizerBudget({
              systemPromptLength: systemPrompt.length,
              scrubbedUserPromptLength: scrubbedUserPrompt.length,
            });
            if (!prep.allowed) return null;
            const keyBuf = resolveStepApiKeyBuffer(req);
            const beforeDispatched = dispatchedProviderCalls;
            const beforeSettled = settledProviderCalls;
            const callHooks = budgetRuntime.makeCallHooks("compaction_summarizer");
            try {
              const summaryTurn = await this.opts.modelPort.completeTurn({
                provider: req.provider,
                modelId: req.modelId,
                spaceId: req.spaceId,
                taskId: resolvedTaskId,
                runId: req.runId,
                ...(req.turnId !== undefined ? { turnId: req.turnId } : {}),
                staticSystemPrefix: systemPrompt,
                userText: scrubbedUserPrompt,
                tools: [],
                explicitWeight: "lightweight",
                cacheRetention: "none",
                ...(prep.wireMaxTokens !== undefined ? { maxTokens: prep.wireMaxTokens } : {}),
                apiKey: keyBuf ? keyBuf.toString("utf8") : undefined,
                onBeforeProviderDispatch: callHooks.onBeforeProviderDispatch,
                onSpendSettled: callHooks.onSpendSettled,
                signal,
              });
              return redactExecutorText(summaryTurn.text, activeRedactor);
            } finally {
              callHooks.finalize(beforeDispatched, beforeSettled);
              if (keyBuf) zeroBuffer(keyBuf);
            }
          },
        },
        onLifecycleEvent: (ev) => {
          if (ev.type === "s2_status" && ev.kind === "compaction") budgetRuntime.noteCompactionEvent();
          forwardLifecycle(ev);
        },
        backend,
        nowMs: this.nowMs,
        callModel: async ({ stepIndex, history, tools, initialTools, initialSystemSections, signal }) => {
          const boundInitialUserIndex = findInitialUserMessageIndexByOrigin(history, initialUserOriginToken);
          const hasCurrentTurnImages = Boolean(initialUserOriginToken && req.images && req.images.length > 0);
          if (hasCurrentTurnImages && boundInitialUserIndex === -1) {
            throw new S2PinnedMediaOverflowError({
              hardContextWindow: budgetRuntime.hardContextWindow,
              requiredTokens:
                budgetRuntime.estimatedBasePromptTokens +
                estimateS2HistoryTokens(history) +
                (req.images?.length ?? 0) * 1000,
              reason: "Current-turn attached image(s) and original prompt could not be retained in compacted history",
            });
          }
          const callHooks = budgetRuntime.prepareModelStep({
            stepIndex,
            history,
            imageCount: hasCurrentTurnImages ? (req.images?.length ?? 0) : 0,
          });
          const stepKeyBuf = resolveStepApiKeyBuffer(req);
          const beforeDispatched = dispatchedProviderCalls;
          const beforeSettled = settledProviderCalls;
          let handle: ReturnType<ModelPort["streamTurn"]>;
          try {
            const apiKeyStr = stepKeyBuf ? stepKeyBuf.toString("utf8") : undefined;
            const usePassthroughTools =
              stepIndex === 0 &&
              req.maxToolSteps !== 0 &&
              passthroughTurnTools &&
              (tools.length === 0 || passthroughTurnTools.every((t) => !tools.some((s) => s.name === t.name)));
            const hasTranscriptDeltas = history.some((h) => h.role === "system");
            // Keep leading `SystemMessage` byte-identical across steps when sectioned prompt / deltas are active!
            const leadingTools = usePassthroughTools
              ? passthroughTurnTools
              : useSectionedPrompt || hasTranscriptDeltas
                ? toTurnToolDefs(initialTools, req.s2PromptBundle)
                : toTurnToolDefs(tools, req.s2PromptBundle);
            const trailingToolsRemoved =
              (useSectionedPrompt || hasTranscriptDeltas) && tools.length === 0 && initialTools.length > 0
                ? [...new Set([
                    ...initialTools.map((t) => t.name),
                    ...history.flatMap((h) => (h.role === "system" && h.toolsAdded ? h.toolsAdded.map((t) => t.name) : [])),
                  ])].map((name) => ({ name }))
                : undefined;

            const staticSystemSections = useSectionedPrompt
              ? redactSectionsForWire(req.staticSystemSections ?? initialSystemSections, activeRedactor, outboundRedactor)
              : undefined;
            // RT-W1-B3 & RT-W2-B3 (3b/3c): Scan rendered system sections, deltas, and dynamic user inputs using
            // caller-authorized scanner; pre-scrub ONLY runtime-synthesized checkpoints (never user text quoting the marker).
            const hasL2Checkpoint = history.some((m) => isRuntimeS2CheckpointMessage(m));
            const deltaSectionTexts: Record<string, string> = {};
            const dynamicUserTexts: string[] = [];
            history.forEach((h, hIdx) => {
              if (h.role === "system" && h.sections) {
                for (const [k, v] of Object.entries(h.sections)) {
                  if (typeof v === "string") {
                    deltaSectionTexts[`delta_${hIdx}_${k}`] = redactOutboundWireText(v, activeRedactor, outboundRedactor);
                  }
                }
              } else if (h.role === "user" && (hasL2Checkpoint || hIdx !== boundInitialUserIndex)) {
                dynamicUserTexts.push(
                  isRuntimeS2CheckpointMessage(h)
                    ? redactOutboundWireText(h.content, activeRedactor, outboundRedactor)
                    : h.content,
                );
              }
            });
            assertOutboundPromptClean(activeScanner, {
              staticSystemSections: {
                ...(staticSystemSections ?? {}),
                ...deltaSectionTexts,
              },
              ...(dynamicUserTexts.length > 0 ? { prompt: dynamicUserTexts.join("\n") } : {}),
            });

            const baseStaticPrefix = redactOutboundWireText(req.staticSystemPrefix, activeRedactor, outboundRedactor);
            const effectiveStaticPrefix = budgetRuntime.injectViaStaticPrefix
              ? baseStaticPrefix
                ? `${baseStaticPrefix}\n\n${budgetRuntime.scrubbedModelRuntimeSection}`
                : budgetRuntime.scrubbedModelRuntimeSection
              : baseStaticPrefix;
            const common = {
              provider: req.provider,
              modelId: req.modelId,
              spaceId: req.spaceId,
              taskId: resolvedTaskId,
              runId: req.runId,
              ...(req.turnId !== undefined ? { turnId: req.turnId } : {}),
              staticSystemPrefix: effectiveStaticPrefix,
              ...(staticSystemSections ? { staticSystemSections } : {}),
              tools: leadingTools,
              thinkingEffort: req.thinkingEffort,
              explicitWeight:
                req.explicitWeight ?? (leadingTools.length > 0 ? "heavyweight" : "lightweight"),
              // RT2-W1-B3 + RT4-W1-NB1: Prevent conflicting pruning for sectioned S2 prompts, while keeping
              // passthrough legacy tool whitelists strictly subject to `lightweightToolBudgetTokens`.
              maxLightweightToolTokens:
                (useSectionedPrompt || hasTranscriptDeltas) && !usePassthroughTools
                  ? Math.max(
                      req.s2Policy?.routing.lightweightToolBudgetTokens ?? 1500,
                      estimateToolSchemaTokens(leadingTools) + 1,
                    )
                  : req.s2Policy?.routing.lightweightToolBudgetTokens,
              maxTokens: budgetRuntime.effectiveStepMaxTokens,
              apiKey: apiKeyStr,
              onBeforeProviderDispatch: callHooks.onBeforeProviderDispatch,
              onSpendSettled: callHooks.onSpendSettled,
              signal,
            };

            const redactedStep0User = redactOutboundWireText(userText, activeRedactor, outboundRedactor);
            const step0UserText = scrubbedExternalConstraints
              ? redactedStep0User
                ? `${redactedStep0User}\n\n${scrubbedExternalConstraints}`
                : scrubbedExternalConstraints
              : redactedStep0User;

            handle =
              stepIndex === 0 && !hasL2Checkpoint && !isResumedRun
                ? this.opts.modelPort.streamTurn({
                    ...common,
                    dynamicContext: req.dynamicContext
                      ? redactOutboundWireText(req.dynamicContext, activeRedactor, outboundRedactor)
                      : undefined,
                    userText: step0UserText,
                    images: req.images,
                    history: redactModelHistoryForWire(req.history, activeRedactor, outboundRedactor),
                  })
                : this.opts.modelPort.streamTurn({
                    ...common,
                    dynamicContext: undefined,
                    userText: "",
                    history: s2HistoryToModel(
                      history,
                      boundInitialUserIndex,
                      req.images,
                      activeRedactor,
                      trailingToolsRemoved,
                      req.s2PromptBundle,
                      outboundRedactor,
                    ),
                  });
            if (stepIndex === 0) req.onStreamReady?.();
          } catch (err) {
            callHooks.finalize(beforeDispatched, beforeSettled);
            throw err;
          } finally {
            if (stepKeyBuf) zeroBuffer(stepKeyBuf);
          }

          const streamRedactors = createExecutorStreamRedactors(req.onEvent, activeRedactor, outboundRedactor);
          try {
            for await (const ev of handle.events) {
              if (ev.type === "text_delta") {
                const safe = streamRedactors.pushDelta(ev.delta);
                if (safe) req.onModelStreamEvent?.({ type: "text_delta", delta: safe });
              } else if (ev.type === "thinking_delta") {
                const safe = streamRedactors.pushThinking(ev.delta);
                if (safe) req.onModelStreamEvent?.({ type: "thinking_delta", delta: safe });
              } else if (ev.type === "error") {
                streamRedactors.flushAll();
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
            const normalizedRawCalls = turn.toolCalls.map((tc, idx) => ({
              ...tc,
              id: normalizeToolCallId(tc.id, stepIndex, idx),
            }));
            if (turn.stopReason !== "length") {
              for (const tc of normalizedRawCalls) {
                const safeCall: ToolCall = {
                  ...tc,
                  arguments: redactUnknownForHistory(tc.arguments, activeRedactor, outboundRedactor) as ToolCall["arguments"],
                };
                allToolCalls.push(safeCall);
                req.onModelStreamEvent?.({ type: "tool_call", toolCall: safeCall });
              }
            }
            return {
              text: redactOutboundWireText(turn.text, activeRedactor, outboundRedactor),
              thinking: redactOutboundWireText(turn.thinking, activeRedactor, outboundRedactor),
              // Keep raw `tc.arguments` for internal Ring-1.5/backend execution so OutboundLeakFirewall fails closed
              // on secret exfiltration attempts; `s2HistoryToModel` recursively redacts arguments before step >= 1 upstream.
              toolCalls: normalizedRawCalls.map((tc) => ({
                id: tc.id,
                name: tc.name,
                arguments: tc.arguments,
              })),
              stopReason: turn.stopReason,
              usage: {
                inputTokens: turn.usage.inputTokens,
                outputTokens: turn.usage.outputTokens,
                cacheReadTokens: turn.usage.cacheReadTokens,
                cacheWriteTokens: turn.usage.cacheWriteTokens,
              },
            };
          } catch (err) {
            streamRedactors.flushAll();
            try {
              await handle.result();
            } catch {
              // Ensure ModelPort spend settles before propagating
            }
            callHooks.finalize(beforeDispatched, beforeSettled);
            throw err;
          }
        },
      });

      const safeText = redactOutboundWireText(loopRes.text, activeRedactor, outboundRedactor);
      const safeThinking = redactOutboundWireText(loopRes.thinking, activeRedactor, outboundRedactor);
      const durationMs = Math.max(0, this.nowMs() - startMs);
      const totalTokens = totalInputTokens + totalOutputTokens;
      const denom = totalInputTokens + totalCacheReadTokens;
      const cachedRatio = denom > 0 ? totalCacheReadTokens / denom : 0;

      // Tool lifecycle (`tool_start`/`tool_update`/`tool_end`) was already emitted in real time via `onLifecycleEvent`.
      const toolTranscripts: ExecutorToolTranscript[] = loopRes.trace.toolCalls.map((t) => {
        const excerpt = redactOutboundWireText(
          `${t.toolName}(${t.status}${t.batchId ? `, batch=${t.batchId}` : ""}${t.fiberId ? `, fiber=${t.fiberId}` : ""})`,
          activeRedactor,
          outboundRedactor,
        );
        const status: ExecutorToolTranscript["status"] =
          t.status === "blocked" ? "blocked" : t.status === "error" ? "error" : "ok";
        return { toolName: t.toolName, status, outputSha256: sha256Text(excerpt), excerpt };
      });

      const finalUsageOrigin = emittedForCurrentState ? resolveAggregatedUsageOrigin() : emitAggregatedUsage();
      emitRedactedExecutorEvent(req.onEvent, activeRedactor, {
        type: "usage",
        inputTokens: totalInputTokens,
        outputTokens: totalOutputTokens,
        costUsd: totalCostUsd,
      });
      emitRedactedExecutorEvent(req.onEvent, activeRedactor, { type: "status", state: "done" });

      const finalizedBudget = budgetRuntime.finalizeRun({
        finalUsageOrigin,
        compactionDiagnostics: loopRes.compactionDiagnostics,
      });
      const aggregatedTurn: ModelTurnResult | undefined = lastTurnResult
        ? {
            ...(lastTurnResult as ModelTurnResult),
            text: safeText,
            thinking: safeThinking,
            toolCalls: allToolCalls,
            stopReason: loopRes.stopReason as ModelTurnResult["stopReason"],
            contextWindow: finalizedBudget.finalProfile,
            usage: {
              inputTokens: totalInputTokens,
              outputTokens: totalOutputTokens,
              cacheReadTokens: totalCacheReadTokens,
              cacheWriteTokens: totalCacheWriteTokens,
              totalTokens,
              cachedRatio,
              costUsd: totalCostUsd,
              usageOrigin: finalUsageOrigin,
              pricingStatus: budgetRuntime.modelProfile.pricing.status,
              costKnown: finalizedBudget.costAccounting.costKnown,
            },
            latencyMs: durationMs,
          }
        : undefined;

      if (aggregatedTurn) {
        req.onModelStreamEvent?.({ type: "done", result: aggregatedTurn });
      }

      const structuredPayload = parseStructuredPayload(safeText);
      const safeDeliveredQueuedMessages = loopRes.deliveredQueuedMessages?.length
        ? loopRes.deliveredQueuedMessages.map((m) => ({
            ...m,
            text: redactOutboundWireText(m.text, activeRedactor, outboundRedactor),
          }))
        : undefined;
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
        usageOrigin: finalUsageOrigin,
        harness: "s2",
        provider: req.provider,
        modelId: req.modelId,
        ...(aggregatedTurn ? { modelTurnResult: aggregatedTurn } : {}),
        s2Trace: loopRes.trace,
        batchIds: loopRes.batchIds,
        suspendedFiberId: loopRes.suspendedFiberId,
        s2History: stripInitialUserMessageOrigin(loopRes.history),
        s2VaultEntries: stampVaultEntriesWithOrigin(loopRes.vaultEntries, req.s2InitialVaultEntries, req.botId, req.botCompartmentId),
        s2MountedToolNames: loopRes.mountedToolNames,
        s2AuthorizedToolNames: loopRes.authorizedToolNames,
        s2PendingToolCallId: loopRes.pendingToolCallId ?? null,
        s2PendingToolName: loopRes.pendingToolName ?? null,
        ...(safeDeliveredQueuedMessages ? { s2DeliveredQueuedMessages: safeDeliveredQueuedMessages } : {}),
        s2ModelRuntime: finalizedBudget.inspection,
      };
    } catch (err) {
      if (!emittedForCurrentState) emitAggregatedUsage();
      emitRedactedExecutorEvent(req.onEvent, activeRedactor, {
        type: "status",
        state: "error",
        detail: redactOutboundWireText(err instanceof Error ? err.message : String(err), activeRedactor, outboundRedactor),
      }, outboundRedactor);
      throw err;
    }
  }
}
