import type {
  HysteresisCompactionDiagnostics,
  S2FailureDecision,
  S2HistoryMessage,
  S2ModelStepResult,
  S2OutcomeDecision,
} from "../../../cognition/src/index.ts";
import { estimateS2HistoryTokens } from "../../../cognition/src/index.ts";
import type { S2SoftHarnessPolicy, SpendRecord, UsageOrigin } from "../../../contracts/src/index.ts";
import type { OutputRedactor, PreSendSecretScanner } from "../../../secrets/src/index.ts";
import {
  BudgetExceededError,
  estimateModelPricingCostUsd,
  estimateOperationCostBreakdown,
  estimateToolSchemaTokens,
  formatModelRuntimePromptSection,
  ModelTurnFailedError,
  resolveProactiveCompactionContextWindow,
  resolveRunModelProfile,
  resolveWorkingContextTargetTokens,
  TurnCostLedger,
  UnverifiedModelPricingError,
  type CostCallCategory,
  type ModelCalibrationSnapshot,
  type ModelPort,
  type ResolvedModelProfile,
  type TurnCostAccountingSummary,
} from "../model/index.ts";
import { createPiAiS2RecoveryClassifiers } from "./s2-adapter-helpers.ts";
import {
  assertOutboundPromptClean,
  redactOutboundWireText,
  type ExecutorStepRequest,
  type S2ModelRuntimeInspection,
} from "./types.ts";

export interface S2BudgetRuntimeParams {
  readonly modelPort: ModelPort;
  readonly req: ExecutorStepRequest;
  readonly resolvedTaskId: string;
  readonly turnCapUsd: number | null;
  readonly useSectionedPrompt: boolean;
  readonly activeRedactor?: OutputRedactor;
  readonly outboundRedactor?: OutputRedactor;
  readonly activeScanner?: PreSendSecretScanner;
  readonly nowMs: () => number;
  readonly getTotalCostUsd: () => number;
  readonly onBeforeProviderDispatch: () => void;
  readonly onSpendSettled: (record: SpendRecord) => UsageOrigin;
  readonly onLatchUnsettled: (beforeDispatched: number, beforeSettled: number) => void;
}

export interface S2CallHooks {
  readonly onBeforeProviderDispatch: () => void;
  readonly onSpendSettled: (record: SpendRecord) => void;
  readonly finalize: (beforeDispatched: number, beforeSettled: number) => void;
}

/**
 * Cohesive run-scoped budget, calibration-feedback, and cost-accounting controller for `S2ExecutorAdapter`.
 * Owns exact-model profile resolution, calibrated pre-flight cost/turn-cap estimation (covering main steps,
 * retries, and compaction summarizer calls), overflow/compaction calibration feedback, and inspection assembly.
 */
export class S2BudgetRuntime {
  readonly modelProfile: ResolvedModelProfile;
  readonly hardContextWindow: number;
  readonly hardContextWindowKnown: boolean;
  readonly hardContextWindowSource: ResolvedModelProfile["source"];
  readonly catalogMaxTokens?: number;
  readonly effectiveStepMaxTokens?: number;
  readonly resolvedDesiredMaxOutput: number;
  readonly workingContextTargetTokens?: number;
  readonly effectiveRecoveryWorkingTargetTokens?: number;
  readonly proactiveCompactionContextWindow: number;
  readonly scrubbedModelRuntimeSection: string;
  readonly injectViaExtraSection: boolean;
  readonly injectViaStaticPrefix: boolean;
  readonly promptSectionKey: S2ModelRuntimeInspection["promptSectionKey"];
  readonly promptMetadataInjected: boolean;
  readonly rawBasePromptTokens: number;
  readonly estimatedBasePromptTokens: number;

  private readonly params: S2BudgetRuntimeParams;
  private readonly callerConstrainedHardWindow: boolean;
  private readonly callerConstrainedWorkingWindow: boolean;
  private readonly piRecoveryClassifiers: ReturnType<typeof createPiAiS2RecoveryClassifiers>;
  private readonly costLedger: TurnCostLedger;
  private readonly initialBudgetSnapshot: {
    readonly enabled: boolean;
    readonly allowUnpricedUsage: boolean;
    readonly remainingDailyUsd: number;
    readonly remainingTaskUsd: number;
    readonly dailyLimitUsd: number;
    readonly perTaskLimitUsd: number;
    readonly dailyCapUsd: number | null;
    readonly perTaskCapUsd: number | null;
  };
  private preflightChecksExecuted = 0;
  private compactionSummarizerSkippedByBudget = false;
  private observedCompactionCalls = 0;
  private lastCalibratedStepInputTokens = 0;
  private readonly stepAttemptCounts = new Map<number, number>();
  private readonly compactionsAtStepAttempt = new Map<number, number>();

  constructor(params: S2BudgetRuntimeParams) {
    this.params = params;
    const { modelPort, req, turnCapUsd, useSectionedPrompt, activeRedactor, outboundRedactor, activeScanner } = params;

    const baseProfile = modelPort.resolveModelProfile(req.provider, req.modelId);
    this.callerConstrainedHardWindow =
      req.s2ContextWindowOverride !== undefined && req.s2ContextWindowOverride < baseProfile.contextWindow;
    this.callerConstrainedWorkingWindow =
      this.callerConstrainedHardWindow ||
      (req.s2WorkingContextWindowOverride !== undefined &&
        req.s2WorkingContextWindowOverride < baseProfile.workingContext.tokens);
    this.modelProfile = resolveRunModelProfile(baseProfile, {
      requestCap: req.s2ContextWindowOverride,
      workingOverride: req.s2WorkingContextWindowOverride,
      softRatio: req.s2Policy?.compaction.softCompactionRatio,
    });
    this.hardContextWindow = this.modelProfile.contextWindow;
    this.hardContextWindowKnown = this.modelProfile.contextWindowKnown;
    this.hardContextWindowSource = this.modelProfile.source;
    this.catalogMaxTokens = this.modelProfile.maxTokens;
    this.effectiveStepMaxTokens =
      req.maxTokens !== undefined && this.catalogMaxTokens !== undefined
        ? Math.min(req.maxTokens, this.catalogMaxTokens)
        : req.maxTokens;
    this.resolvedDesiredMaxOutput =
      this.effectiveStepMaxTokens !== undefined
        ? this.effectiveStepMaxTokens
        : (this.catalogMaxTokens ?? 4096);

    const policyHasSoftRatio = req.s2Policy?.compaction.softCompactionRatio !== undefined;
    this.workingContextTargetTokens = resolveWorkingContextTargetTokens({
      hardContextWindow: this.hardContextWindow,
      contextWindowKnown: this.hardContextWindowKnown,
      workingContext: this.modelProfile.workingContext,
    });
    this.proactiveCompactionContextWindow = resolveProactiveCompactionContextWindow({
      hardContextWindow: this.hardContextWindow,
      contextWindowKnown: this.hardContextWindowKnown,
      workingContext: this.modelProfile.workingContext,
      policyHasSoftRatio,
    });

    // Hard overflow classification ALWAYS uses `hardContextWindow` — NEVER treats recommended/working context as hard limit!
    this.piRecoveryClassifiers = createPiAiS2RecoveryClassifiers({
      provider: req.provider,
      modelId: req.modelId,
      contextWindow: this.hardContextWindow,
      desiredMaxOutput: this.resolvedDesiredMaxOutput,
    });

    const rawModelRuntimeSection = formatModelRuntimePromptSection({
      provider: req.provider,
      modelId: req.modelId,
      hardContextWindow: this.hardContextWindow,
      hardContextWindowKnown: this.hardContextWindowKnown,
      hardContextWindowSource: this.hardContextWindowSource,
      maxOutputTokens: this.catalogMaxTokens,
      maxOutputTokensSource: this.modelProfile.maxTokensSource,
      workingContext: this.modelProfile.workingContext,
      proactiveCompactionContextWindow: this.proactiveCompactionContextWindow,
      pricing: this.modelProfile.pricing,
      turnCapUsd,
    });
    this.scrubbedModelRuntimeSection = redactOutboundWireText(
      rawModelRuntimeSection,
      activeRedactor,
      outboundRedactor,
    );
    assertOutboundPromptClean(activeScanner, { staticSystemPrefix: this.scrubbedModelRuntimeSection });

    this.injectViaExtraSection = useSectionedPrompt && !req.staticSystemSections;
    this.injectViaStaticPrefix = !useSectionedPrompt;
    this.promptSectionKey = this.injectViaExtraSection
      ? "model_runtime"
      : this.injectViaStaticPrefix
        ? "static_prefix"
        : "caller_frozen_sections";
    this.promptMetadataInjected =
      this.injectViaExtraSection ||
      this.injectViaStaticPrefix ||
      Boolean(req.staticSystemSections?.model_runtime);

    this.costLedger = new TurnCostLedger(this.modelProfile.pricing);
    this.initialBudgetSnapshot = this.getRemainingTaskBudgetUsd();

    const baseSystemTextLength = req.staticSystemSections
      ? Object.values(req.staticSystemSections).reduce((sum, s) => sum + s.length, 0)
      : req.staticSystemPrefix.length +
        (this.injectViaExtraSection || this.injectViaStaticPrefix ? this.scrubbedModelRuntimeSection.length : 0);
    this.rawBasePromptTokens =
      Math.ceil(baseSystemTextLength / 4) + estimateToolSchemaTokens(req.turnTools ?? []);
    // Keep compaction prompt accounting 1:1 aligned with `prior-history.ts` (overflow/compaction feedback already
    // flows through `modelProfile.workingContext` -> `workingContextTargetTokens`, while `tokenScaleFactor` calibrates
    // pre-flight token/cost estimation & failover sizing without creating Step-0 split-brain compaction).
    this.estimatedBasePromptTokens = this.rawBasePromptTokens;
    this.effectiveRecoveryWorkingTargetTokens = this.workingContextTargetTokens;
  }

  getRemainingTaskBudgetUsd(): {
    readonly enabled: boolean;
    readonly allowUnpricedUsage: boolean;
    readonly remainingDailyUsd: number;
    readonly remainingTaskUsd: number;
    readonly dailyLimitUsd: number;
    readonly perTaskLimitUsd: number;
    readonly dailyCapUsd: number | null;
    readonly perTaskCapUsd: number | null;
  } {
    const status = this.params.modelPort.getBudgetStatus();
    const enabled = status.enabled !== false;
    const activeDailyCap = enabled
      ? (status.dailyCapUsd !== undefined ? status.dailyCapUsd : status.dailyLimitUsd)
      : null;
    const activeTaskCap = enabled
      ? (status.perTaskCapUsd !== undefined
          ? status.perTaskCapUsd
          : (status.perTaskLimitUsd > 0 ? status.perTaskLimitUsd : null))
      : null;
    const taskSpent =
      activeTaskCap !== null
        ? this.params.modelPort
            .getSpendRecords()
            .reduce((acc, r) => (r.taskId === this.params.resolvedTaskId ? acc + r.costUsd : acc), 0)
        : 0;
    const remainingDailyUsd =
      activeDailyCap !== null ? status.remainingDailyUsd : Number.POSITIVE_INFINITY;
    const remainingTaskUsd =
      activeTaskCap !== null
        ? Math.max(0, activeTaskCap - Math.max(this.params.getTotalCostUsd(), taskSpent))
        : Number.POSITIVE_INFINITY;
    return {
      enabled,
      allowUnpricedUsage: Boolean(status.allowUnpricedUsage),
      remainingDailyUsd,
      remainingTaskUsd,
      dailyLimitUsd: status.dailyLimitUsd,
      perTaskLimitUsd: status.perTaskLimitUsd,
      dailyCapUsd: activeDailyCap,
      perTaskCapUsd: activeTaskCap,
    };
  }

  hasRemainingBudget = (): boolean => {
    const totalCostUsd = this.params.getTotalCostUsd();
    if (this.params.turnCapUsd !== null && totalCostUsd >= this.params.turnCapUsd) return false;
    const b = this.getRemainingTaskBudgetUsd();
    if (b.dailyCapUsd !== null && b.remainingDailyUsd <= 0) return false;
    if (b.perTaskCapUsd !== null && b.remainingTaskUsd <= 0) return false;
    return true;
  };

  noteCompactionEvent(): void {
    this.observedCompactionCalls += 1;
  }

  makeCallHooks(category: CostCallCategory): S2CallHooks {
    const handle = this.costLedger.createCallHandle(category);
    return {
      onBeforeProviderDispatch: (): void => {
        this.costLedger.markDispatched(handle);
        this.params.onBeforeProviderDispatch();
      },
      onSpendSettled: (record: SpendRecord): void => {
        const origin = this.params.onSpendSettled(record);
        this.costLedger.recordSettled(handle, record, origin);
      },
      finalize: (beforeDispatched: number, beforeSettled: number): void => {
        this.costLedger.finalizeIfUnsettled(handle);
        this.params.onLatchUnsettled(beforeDispatched, beforeSettled);
      },
    };
  }

  classifyError = (err: unknown, attempt: number, policy: S2SoftHarnessPolicy): S2FailureDecision => {
    const decision = this.piRecoveryClassifiers.classifyError(err, attempt, policy);
    if (decision.action === "overflow_compact") {
      this.observedCompactionCalls += 1;
      if (!this.callerConstrainedHardWindow) {
        const reportedInput =
          err instanceof ModelTurnFailedError
            ? err.terminalAssistantMeta.usage.input + err.terminalAssistantMeta.usage.cacheRead
            : 0;
        const observed = reportedInput > 0 ? reportedInput : this.lastCalibratedStepInputTokens;
        if (observed > 0) {
          this.params.modelPort.recordCalibrationFeedback(this.params.req.provider, this.params.req.modelId, {
            kind: "hard_overflow",
            observedInputTokens: observed,
            nowMs: this.params.nowMs(),
          });
        }
      }
    }
    return decision;
  };

  classifyResult = (
    result: S2ModelStepResult,
    rawToolCallCount: number,
    policy: S2SoftHarnessPolicy,
  ): S2OutcomeDecision => {
    const decision = this.piRecoveryClassifiers.classifyResult(result, rawToolCallCount, policy);
    if (decision.action === "overflow_compact" && decision.reason === "silent_context_overflow") {
      this.observedCompactionCalls += 1;
      if (!this.callerConstrainedHardWindow) {
        const observed =
          (result.usage?.inputTokens ?? 0) + (result.usage?.cacheReadTokens ?? 0) ||
          this.lastCalibratedStepInputTokens;
        if (observed > 0) {
          this.params.modelPort.recordCalibrationFeedback(this.params.req.provider, this.params.req.modelId, {
            kind: "silent_overflow",
            observedInputTokens: observed,
            nowMs: this.params.nowMs(),
          });
        }
      }
    }
    return decision;
  };

  /** Checks budget & records calibrated compaction pre-flight cost estimate; returns `{ allowed, summaryMaxTokens, wireMaxTokens }`. */
  prepareCompactionSummarizerBudget(params: {
    readonly systemPromptLength: number;
    readonly scrubbedUserPromptLength: number;
  }): { readonly allowed: boolean; readonly summaryMaxTokens: number; readonly wireMaxTokens?: number } {
    this.observedCompactionCalls += 1;
    const totalCostUsd = this.params.getTotalCostUsd();
    const { turnCapUsd, req } = this.params;
    if (turnCapUsd !== null && totalCostUsd >= turnCapUsd * 0.92) {
      this.compactionSummarizerSkippedByBudget = true;
      return { allowed: false, summaryMaxTokens: 0 };
    }
    if (!this.hasRemainingBudget()) {
      this.compactionSummarizerSkippedByBudget = true;
      return { allowed: false, summaryMaxTokens: 0 };
    }
    const remBudgetForGate = this.getRemainingTaskBudgetUsd();
    if (
      this.modelProfile.pricing.status === "unknown" &&
      (turnCapUsd !== null ||
        (remBudgetForGate.enabled &&
          !remBudgetForGate.allowUnpricedUsage &&
          (remBudgetForGate.dailyCapUsd !== null || remBudgetForGate.perTaskCapUsd !== null)))
    ) {
      this.compactionSummarizerSkippedByBudget = true;
      return { allowed: false, summaryMaxTokens: 0 };
    }
    const dynamicSummaryTarget = Math.max(
      1024,
      Math.min(
        req.s2Policy?.compaction.reserveTokensCap ?? Math.floor(this.hardContextWindow * 0.125),
        Math.floor(this.hardContextWindow * 0.25),
      ),
    );
    let summaryMaxTokens =
      this.catalogMaxTokens !== undefined
        ? Math.min(dynamicSummaryTarget, this.catalogMaxTokens)
        : dynamicSummaryTarget;
    const rawSummaryInputTokens = Math.ceil((params.systemPromptLength + params.scrubbedUserPromptLength) / 3.2);
    const estSummaryInputTokens = this.params.modelPort
      .getCalibrator()
      .scaleEstimatedTokens(this.modelProfile.calibrationIdentity, rawSummaryInputTokens);

    const hasExplicitUsdConstraint =
      turnCapUsd !== null ||
      (remBudgetForGate.enabled &&
        (remBudgetForGate.dailyCapUsd !== null || remBudgetForGate.perTaskCapUsd !== null));

    if (
      hasExplicitUsdConstraint &&
      this.modelProfile.pricing.status === "known" &&
      !this.modelProfile.pricing.isFree
    ) {
      const remBudget = this.getRemainingTaskBudgetUsd();
      const remainingTurnUsd = turnCapUsd !== null ? Math.max(0, turnCapUsd - totalCostUsd) : Number.POSITIVE_INFINITY;
      const availableUsd = Math.min(remainingTurnUsd, remBudget.remainingDailyUsd, remBudget.remainingTaskUsd);
      const minInputUsd =
        estimateModelPricingCostUsd({
          pricing: this.modelProfile.pricing,
          inputTokens: estSummaryInputTokens,
          outputTokens: 0,
          cacheRetention: "none",
          mode: "conservative",
        }) ?? 0;
      const maxOutRate = Math.max(
        this.modelProfile.pricing.outputUsdPerMillion ?? 0,
        this.modelProfile.pricing.imageOutputUsdPerMillion ?? 0,
      );
      if (maxOutRate > 0 && Number.isFinite(availableUsd) && availableUsd > minInputUsd) {
        const affordableOutTokens = Math.floor(((availableUsd - minInputUsd) * 1_000_000) / maxOutRate);
        if (affordableOutTokens >= 512 && affordableOutTokens < summaryMaxTokens) {
          summaryMaxTokens = affordableOutTokens;
        }
      }
    }

    this.costLedger.recordPreflight(
      estimateOperationCostBreakdown({
        pricing: this.modelProfile.pricing,
        inputTokens: 0,
        outputTokens: 0,
        expectedRetries: 0,
        expectedCompactions: 1,
        compactionInputTokens: estSummaryInputTokens,
        compactionOutputTokens: summaryMaxTokens,
        turnCapUsd,
      }),
    );

    const estSummaryCost = estimateModelPricingCostUsd({
      pricing: this.modelProfile.pricing,
      inputTokens: estSummaryInputTokens,
      outputTokens: summaryMaxTokens,
      cacheRetention: "none",
      mode: "conservative",
    });
    if (estSummaryCost !== null) {
      const remBudget = this.getRemainingTaskBudgetUsd();
      const remainingTurnUsd = turnCapUsd !== null ? Math.max(0, turnCapUsd - totalCostUsd) : Number.POSITIVE_INFINITY;
      if (
        estSummaryCost > remainingTurnUsd ||
        estSummaryCost > remBudget.remainingDailyUsd ||
        estSummaryCost > remBudget.remainingTaskUsd
      ) {
        this.compactionSummarizerSkippedByBudget = true;
        return { allowed: false, summaryMaxTokens };
      }
    }
    return {
      allowed: true,
      summaryMaxTokens,
      ...(hasExplicitUsdConstraint ? { wireMaxTokens: summaryMaxTokens } : {}),
    };
  }

  /** Classifies step attempt category, records calibrated pre-flight cost breakdown, and enforces `turnCapUsd`. */
  prepareModelStep(params: {
    readonly stepIndex: number;
    readonly history: readonly S2HistoryMessage[];
    readonly imageCount: number;
  }): S2CallHooks {
    const prevAttempts = this.stepAttemptCounts.get(params.stepIndex) ?? 0;
    this.stepAttemptCounts.set(params.stepIndex, prevAttempts + 1);
    const prevCompactions = this.compactionsAtStepAttempt.get(params.stepIndex) ?? 0;
    this.compactionsAtStepAttempt.set(params.stepIndex, this.observedCompactionCalls);
    const baseCategory: CostCallCategory = this.params.req.costCallCategory ?? "main_step";
    const callCategory: CostCallCategory =
      prevAttempts === 0
        ? baseCategory
        : this.observedCompactionCalls > prevCompactions
          ? "overflow_recovery_step"
          : "transient_retry";

    const rawStepInputTokens =
      this.rawBasePromptTokens + estimateS2HistoryTokens(params.history) + params.imageCount * 1000;
    const calibratedStepInputTokens = this.params.modelPort
      .getCalibrator()
      .scaleEstimatedTokens(this.modelProfile.calibrationIdentity, rawStepInputTokens);
    this.lastCalibratedStepInputTokens = calibratedStepInputTokens;

    const { req, turnCapUsd } = this.params;
    this.costLedger.recordPreflight(
      estimateOperationCostBreakdown({
        pricing: this.modelProfile.pricing,
        inputTokens: calibratedStepInputTokens,
        outputTokens: this.resolvedDesiredMaxOutput,
        cacheRetention: "short",
        expectedRetries:
          prevAttempts === 0 && req.s2Policy?.retry.enabled
            ? Math.min(req.s2Policy.retry.maxRetries, 1)
            : 0,
        expectedCompactions: prevAttempts === 0 && req.s2Policy?.compaction.enabled ? 1 : 0,
        turnCapUsd,
      }),
    );

    const budgetState = this.getRemainingTaskBudgetUsd();
    if (this.modelProfile.pricing.status === "unknown") {
      if (turnCapUsd !== null) {
        this.preflightChecksExecuted += 1;
        throw new UnverifiedModelPricingError({
          scope: "task",
          spentUsd: this.params.getTotalCostUsd(),
          limitUsd: turnCapUsd,
          provider: req.provider,
          modelId: req.modelId,
        });
      }
      if (
        budgetState.enabled &&
        !budgetState.allowUnpricedUsage &&
        (budgetState.dailyCapUsd !== null || budgetState.perTaskCapUsd !== null)
      ) {
        this.preflightChecksExecuted += 1;
        const isDaily = budgetState.dailyCapUsd !== null;
        const status = this.params.modelPort.getBudgetStatus();
        throw new UnverifiedModelPricingError({
          scope: isDaily ? "daily" : "task",
          spentUsd: isDaily ? status.dailySpentUsd : this.params.getTotalCostUsd(),
          limitUsd: (budgetState.dailyCapUsd ?? budgetState.perTaskCapUsd)!,
          provider: req.provider,
          modelId: req.modelId,
        });
      }
    }

    if (turnCapUsd !== null) {
      this.preflightChecksExecuted += 1;
      const totalCostUsd = this.params.getTotalCostUsd();
      if (totalCostUsd >= turnCapUsd) {
        throw new BudgetExceededError("task", totalCostUsd, turnCapUsd);
      }
      const estMinInputCost = estimateModelPricingCostUsd({
        pricing: this.modelProfile.pricing,
        inputTokens: calibratedStepInputTokens,
        outputTokens: 0,
        cacheRetention: "short",
        mode: "min_input",
      });
      if (estMinInputCost !== null && totalCostUsd + estMinInputCost > turnCapUsd) {
        throw new BudgetExceededError("task", totalCostUsd + estMinInputCost, turnCapUsd);
      }
    }

    return this.makeCallHooks(callCategory);
  }

  finalizeRun(params: {
    readonly finalUsageOrigin: UsageOrigin;
    readonly compactionDiagnostics?: readonly HysteresisCompactionDiagnostics[];
  }): {
    readonly costAccounting: TurnCostAccountingSummary;
    readonly latestCalibration?: ModelCalibrationSnapshot;
    readonly finalProfile: ResolvedModelProfile;
    readonly inspection: S2ModelRuntimeInspection;
  } {
    const { req } = this.params;
    if (!this.callerConstrainedWorkingWindow) {
      for (const diag of params.compactionDiagnostics ?? []) {
        this.params.modelPort.recordCalibrationFeedback(req.provider, req.modelId, {
          kind: "proactive_compaction",
          totalTokensBefore: diag.totalTokensBefore,
          totalTokensAfter: diag.totalTokensAfter,
          achievedHysteresisTarget: diag.achievedHysteresisTarget,
          triggerThresholdTokens: diag.triggerThresholdTokens,
          nowMs: this.params.nowMs(),
        });
      }
    }
    const latestCalibration = this.params.modelPort.getCalibrationSnapshot(req.provider, req.modelId);
    const costAccounting = this.costLedger.getSummary(params.finalUsageOrigin);
    const finalProfile: ResolvedModelProfile = latestCalibration
      ? { ...this.modelProfile, calibration: latestCalibration }
      : this.modelProfile;

    const inspection: S2ModelRuntimeInspection = {
      provider: req.provider,
      modelId: req.modelId,
      ...(this.modelProfile.matchedKey ? { matchedKey: this.modelProfile.matchedKey } : {}),
      hardContextWindow: this.hardContextWindow,
      hardContextWindowKnown: this.hardContextWindowKnown,
      hardContextWindowSource: this.hardContextWindowSource,
      ...(this.catalogMaxTokens !== undefined ? { maxOutputTokens: this.catalogMaxTokens } : {}),
      maxOutputTokensSource: this.modelProfile.maxTokensSource,
      effectiveDesiredMaxOutput: this.resolvedDesiredMaxOutput,
      workingContext: this.modelProfile.workingContext,
      proactiveCompactionContextWindow: this.proactiveCompactionContextWindow,
      pricing: this.modelProfile.pricing,
      budget: {
        enabled: this.initialBudgetSnapshot.enabled,
        turnCapUsd: this.params.turnCapUsd,
        dailyLimitUsd: this.initialBudgetSnapshot.dailyLimitUsd,
        perTaskLimitUsd: this.initialBudgetSnapshot.perTaskLimitUsd,
        dailyCapUsd: this.initialBudgetSnapshot.dailyCapUsd,
        perTaskCapUsd: this.initialBudgetSnapshot.perTaskCapUsd,
        preflightChecksExecuted: this.preflightChecksExecuted,
        compactionSummarizerSkippedByBudget: this.compactionSummarizerSkippedByBudget,
      },
      costAccounting,
      ...(latestCalibration ? { calibration: latestCalibration } : {}),
      ...(req.s2FailoverRebudgetDiagnostics ? { failoverRebudget: req.s2FailoverRebudgetDiagnostics } : {}),
      promptMetadataInjected: this.promptMetadataInjected,
      promptSectionKey: this.promptSectionKey,
      ...(params.compactionDiagnostics?.length ? { compactionDiagnostics: params.compactionDiagnostics } : {}),
    };

    return { costAccounting, latestCalibration, finalProfile, inspection };
  }
}
