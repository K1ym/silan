import type { CacheRetention } from "@earendil-works/pi-ai";
import type { SpendRecord, UsageOrigin } from "../../../contracts/src/index.ts";
import {
  estimateModelPricingCostUsd,
  type ModelPricingStatus,
  type ResolvedModelPricing,
} from "./context-window.ts";
import {
  DEFAULT_MODEL_CALIBRATION_POLICY,
  type ModelCalibrationPolicy,
} from "./profile-calibration.ts";

export type CostCallCategory =
  | "main_step"
  | "subtask"
  | "transient_retry"
  | "overflow_recovery_step"
  | "compaction_summarizer";

const ALL_COST_CATEGORIES: readonly CostCallCategory[] = [
  "main_step",
  "subtask",
  "transient_retry",
  "overflow_recovery_step",
  "compaction_summarizer",
];

export interface PreFlightTurnCostEstimate {
  readonly pricingStatus: ModelPricingStatus;
  readonly costKnown: boolean;
  readonly isFree: boolean;
  readonly estimatedInputTokens: number;
  readonly estimatedOutputTokens: number;
  readonly expectedRetries: number;
  readonly expectedCompactions: number;
  /** Estimated USD cost for the base model step (`null` when pricing is unknown; NEVER `$0`). */
  readonly baseStepCostUsd: number | null;
  /** Additional worst-case USD reserve for transient retries (`null` when pricing is unknown). */
  readonly retryReserveCostUsd: number | null;
  /** Additional worst-case USD reserve for compaction summarizer calls (`null` when pricing is unknown). */
  readonly compactionReserveCostUsd: number | null;
  /** Sum of base + retry + compaction pre-flight USD estimate (`null` when pricing is unknown). */
  readonly totalEstimatedCostUsd: number | null;
  /** `null` when `turnCapUsd` is set but pricing is unknown (honest: cap cannot be verified). */
  readonly exceedsTurnCapUsd: boolean | null;
}

export interface TurnCostCategoryBreakdown {
  readonly dispatchedCalls: number;
  readonly settledCalls: number;
  readonly unsettledCalls: number;
  readonly reportedCalls: number;
  readonly estimatedCalls: number;
  readonly unavailableCalls: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  /** Numeric USD sum of settled spend records for compatibility. */
  readonly costUsd: number;
  /** Verified USD total (`null` whenever any call in this category is unsettled or has unknown pricing). */
  readonly verifiedCostUsd: number | null;
  readonly costKnown: boolean;
}

export interface TurnCostAccountingSummary {
  readonly pricingStatus: ModelPricingStatus;
  readonly isFree: boolean;
  readonly usageOrigin: UsageOrigin;
  /** True ONLY when at least one call ran, all dispatched calls settled with verifiable origin, and pricing was known or provider-billed for EVERY call. */
  readonly costKnown: boolean;
  readonly actualCostUsd: number;
  /** Strictly `null` whenever `costKnown === false` so unknown spend is never reported as verified `$0`. */
  readonly verifiedTotalCostUsd: number | null;
  readonly preflight: {
    readonly checksExecuted: number;
    readonly lastEstimate: PreFlightTurnCostEstimate | null;
    readonly totalEstimatedBaseStepUsd: number | null;
    readonly totalEstimatedRetryReserveUsd: number | null;
    readonly totalEstimatedCompactionReserveUsd: number | null;
  };
  readonly byCategory: Readonly<Record<CostCallCategory, TurnCostCategoryBreakdown>>;
}

/**
 * Estimates pre-flight USD cost covering the base step, bounded retry reserve, and compaction
 * summarizer reserve. Returns `null` dollar amounts whenever pricing is unknown (never `$0`).
 */
export function estimateOperationCostBreakdown(params: {
  readonly pricing: ResolvedModelPricing;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheRetention?: CacheRetention;
  readonly expectedRetries?: number;
  readonly expectedCompactions?: number;
  readonly compactionInputTokens?: number;
  readonly compactionOutputTokens?: number;
  readonly turnCapUsd?: number | null;
  readonly policy?: ModelCalibrationPolicy;
}): PreFlightTurnCostEstimate {
  const policy = params.policy ?? DEFAULT_MODEL_CALIBRATION_POLICY;
  const inputTokens = Number.isFinite(params.inputTokens) && params.inputTokens > 0 ? Math.ceil(params.inputTokens) : 0;
  const outputTokens = Number.isFinite(params.outputTokens) && params.outputTokens > 0 ? Math.ceil(params.outputTokens) : 0;
  const expectedRetries =
    params.expectedRetries !== undefined && Number.isFinite(params.expectedRetries) && params.expectedRetries >= 0
      ? Math.floor(params.expectedRetries)
      : policy.costReservation.defaultExpectedRetriesForPreEstimate;
  const expectedCompactions =
    params.expectedCompactions !== undefined && Number.isFinite(params.expectedCompactions) && params.expectedCompactions >= 0
      ? Math.floor(params.expectedCompactions)
      : 0;

  if (params.pricing.status !== "known") {
    return {
      pricingStatus: "unknown",
      costKnown: false,
      isFree: false,
      estimatedInputTokens: inputTokens,
      estimatedOutputTokens: outputTokens,
      expectedRetries,
      expectedCompactions,
      baseStepCostUsd: null,
      retryReserveCostUsd: null,
      compactionReserveCostUsd: null,
      totalEstimatedCostUsd: null,
      exceedsTurnCapUsd: params.turnCapUsd !== undefined && params.turnCapUsd !== null ? null : false,
    };
  }

  const baseStepCostUsd =
    estimateModelPricingCostUsd({
      pricing: params.pricing,
      inputTokens,
      outputTokens,
      cacheRetention: params.cacheRetention ?? "short",
      mode: "conservative",
    }) ?? 0;

  const retryReserveCostUsd = expectedRetries > 0 ? baseStepCostUsd * expectedRetries : 0;

  const compInputTokens =
    params.compactionInputTokens !== undefined && Number.isFinite(params.compactionInputTokens) && params.compactionInputTokens >= 0
      ? Math.ceil(params.compactionInputTokens)
      : Math.ceil(inputTokens * policy.costReservation.compactionInputTokenShare);
  const compOutputTokens =
    params.compactionOutputTokens !== undefined && Number.isFinite(params.compactionOutputTokens) && params.compactionOutputTokens >= 0
      ? Math.ceil(params.compactionOutputTokens)
      : policy.costReservation.defaultCompactionOutputTokens;

  const singleCompactionCost =
    expectedCompactions > 0
      ? estimateModelPricingCostUsd({
          pricing: params.pricing,
          inputTokens: compInputTokens,
          outputTokens: compOutputTokens,
          cacheRetention: "none",
          mode: "conservative",
        }) ?? 0
      : 0;
  const compactionReserveCostUsd = singleCompactionCost * expectedCompactions;
  const totalEstimatedCostUsd = baseStepCostUsd + retryReserveCostUsd + compactionReserveCostUsd;
  const exceedsTurnCapUsd =
    params.turnCapUsd !== undefined && params.turnCapUsd !== null
      ? totalEstimatedCostUsd > params.turnCapUsd
      : false;

  return {
    pricingStatus: "known",
    costKnown: true,
    isFree: params.pricing.isFree,
    estimatedInputTokens: inputTokens,
    estimatedOutputTokens: outputTokens,
    expectedRetries,
    expectedCompactions,
    baseStepCostUsd,
    retryReserveCostUsd,
    compactionReserveCostUsd,
    totalEstimatedCostUsd,
    exceedsTurnCapUsd,
  };
}

interface MutableCategoryState {
  dispatchedCalls: number;
  settledCalls: number;
  unsettledCalls: number;
  reportedCalls: number;
  estimatedCalls: number;
  unavailableCalls: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number;
  anyCostUnknown: boolean;
}

function emptyCategoryState(): MutableCategoryState {
  return {
    dispatchedCalls: 0,
    settledCalls: 0,
    unsettledCalls: 0,
    reportedCalls: 0,
    estimatedCalls: 0,
    unavailableCalls: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: 0,
    anyCostUnknown: false,
  };
}

export interface TurnCostCallHandle {
  readonly category: CostCallCategory;
  dispatched: boolean;
  settled: boolean;
}

/**
 * Per-run cost ledger separating main steps, transient retries, overflow-recovery re-calls,
 * and compaction summarizer calls, with honest unknown-pricing and unsettled-dispatch tracking.
 */
export class TurnCostLedger {
  private readonly pricing: ResolvedModelPricing;
  private readonly categories: Record<CostCallCategory, MutableCategoryState>;
  private preflightChecksExecuted = 0;
  private lastEstimate: PreFlightTurnCostEstimate | null = null;
  private preflightBaseSum: number | null = 0;
  private preflightRetrySum: number | null = 0;
  private preflightCompactionSum: number | null = 0;

  constructor(pricing: ResolvedModelPricing) {
    this.pricing = pricing;
    this.categories = {
      main_step: emptyCategoryState(),
      subtask: emptyCategoryState(),
      transient_retry: emptyCategoryState(),
      overflow_recovery_step: emptyCategoryState(),
      compaction_summarizer: emptyCategoryState(),
    };
  }

  recordPreflight(estimate: PreFlightTurnCostEstimate): void {
    this.preflightChecksExecuted += 1;
    this.lastEstimate = estimate;
    if (estimate.baseStepCostUsd === null || this.preflightBaseSum === null) {
      this.preflightBaseSum = null;
    } else {
      this.preflightBaseSum += estimate.baseStepCostUsd;
    }
    if (estimate.retryReserveCostUsd === null || this.preflightRetrySum === null) {
      this.preflightRetrySum = null;
    } else {
      this.preflightRetrySum += estimate.retryReserveCostUsd;
    }
    if (estimate.compactionReserveCostUsd === null || this.preflightCompactionSum === null) {
      this.preflightCompactionSum = null;
    } else {
      this.preflightCompactionSum += estimate.compactionReserveCostUsd;
    }
  }

  createCallHandle(category: CostCallCategory): TurnCostCallHandle {
    return { category, dispatched: false, settled: false };
  }

  markDispatched(handle: TurnCostCallHandle): void {
    handle.dispatched = true;
    this.categories[handle.category].dispatchedCalls += 1;
  }

  recordSettled(handle: TurnCostCallHandle, record: SpendRecord, origin: UsageOrigin): void {
    handle.settled = true;
    const cat = this.categories[handle.category];
    cat.settledCalls += 1;
    if (origin === "unavailable") {
      cat.unavailableCalls += 1;
      cat.anyCostUnknown = true;
      return;
    }
    if (origin === "estimated") cat.estimatedCalls += 1;
    else cat.reportedCalls += 1;

    cat.inputTokens += record.inputTokens;
    cat.outputTokens += record.outputTokens;
    cat.cacheReadTokens += record.cacheReadTokens;
    cat.cacheWriteTokens += record.cacheWriteTokens;
    cat.costUsd += record.costUsd;

    const callCostKnown = this.pricing.status === "known" || record.costUsd > 0;
    if (!callCostKnown) {
      cat.anyCostUnknown = true;
    }
  }

  finalizeIfUnsettled(handle: TurnCostCallHandle): void {
    if (handle.dispatched && !handle.settled) {
      const cat = this.categories[handle.category];
      cat.unsettledCalls += 1;
      cat.anyCostUnknown = true;
    }
  }

  getSummary(finalUsageOrigin: UsageOrigin): TurnCostAccountingSummary {
    let totalDispatched = 0;
    let totalSettled = 0;
    let totalCostUsd = 0;
    let anyCategoryUnknown = false;

    const byCategory = {} as Record<CostCallCategory, TurnCostCategoryBreakdown>;
    for (const key of ALL_COST_CATEGORIES) {
      const st = this.categories[key];
      totalDispatched += st.dispatchedCalls;
      totalSettled += st.settledCalls;
      totalCostUsd += st.costUsd;

      const catHasActivity = st.dispatchedCalls > 0 || st.settledCalls > 0;
      const catCostKnown =
        !catHasActivity
          ? this.pricing.status === "known"
          : st.unsettledCalls === 0 && st.unavailableCalls === 0 && !st.anyCostUnknown;
      if (catHasActivity && !catCostKnown) {
        anyCategoryUnknown = true;
      }

      byCategory[key] = {
        dispatchedCalls: st.dispatchedCalls,
        settledCalls: st.settledCalls,
        unsettledCalls: st.unsettledCalls,
        reportedCalls: st.reportedCalls,
        estimatedCalls: st.estimatedCalls,
        unavailableCalls: st.unavailableCalls,
        inputTokens: st.inputTokens,
        outputTokens: st.outputTokens,
        cacheReadTokens: st.cacheReadTokens,
        cacheWriteTokens: st.cacheWriteTokens,
        costUsd: st.costUsd,
        verifiedCostUsd: catCostKnown ? st.costUsd : null,
        costKnown: catCostKnown,
      };
    }

    const costKnown =
      (totalDispatched > 0 || totalSettled > 0) &&
      finalUsageOrigin !== "unavailable" &&
      !anyCategoryUnknown;

    return {
      pricingStatus: this.pricing.status,
      isFree: this.pricing.isFree,
      usageOrigin: finalUsageOrigin,
      costKnown,
      actualCostUsd: totalCostUsd,
      verifiedTotalCostUsd: costKnown ? totalCostUsd : null,
      preflight: {
        checksExecuted: this.preflightChecksExecuted,
        lastEstimate: this.lastEstimate,
        totalEstimatedBaseStepUsd: this.preflightChecksExecuted > 0 ? this.preflightBaseSum : null,
        totalEstimatedRetryReserveUsd: this.preflightChecksExecuted > 0 ? this.preflightRetrySum : null,
        totalEstimatedCompactionReserveUsd: this.preflightChecksExecuted > 0 ? this.preflightCompactionSum : null,
      },
      byCategory,
    };
  }
}
