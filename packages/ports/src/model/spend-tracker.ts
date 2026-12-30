import type { Api, CacheRetention, Model } from "@earendil-works/pi-ai";
import type {
  ParsedSpendBudgetConfig,
  SpendBudgetConfigInput,
  SpendRecord,
} from "../../../contracts/src/index.ts";
import {
  DEFAULT_REFERENCE_DAILY_BUDGET_USD,
  EXPLICIT_TURN_SPEND_CAP_MAX_USD,
  EXPLICIT_TURN_SPEND_CAP_MIN_USD,
  IdSchema,
  SpendBudgetConfigSchema,
  SpendRecordSchema,
  UNBOUNDED_BOT_TURN_SPEND_USD,
  UNBOUNDED_SPEND_BUDGET_USD,
} from "../../../contracts/src/index.ts";

export class BudgetExceededError extends Error {
  readonly scope: "daily" | "task";
  readonly spentUsd: number;
  readonly limitUsd: number;
  readonly status: number = 402;
  readonly statusCode: number = 402;

  constructor(scope: "daily" | "task", spentUsd: number, limitUsd: number) {
    super(
      `SpendBudgetExceeded (${scope}): spent=$${spentUsd.toFixed(6)} limit=$${limitUsd.toFixed(6)}`,
    );
    this.name = "BudgetExceededError";
    this.scope = scope;
    this.spentUsd = spentUsd;
    this.limitUsd = limitUsd;
  }
}

export class UnverifiedModelPricingError extends BudgetExceededError {
  readonly code = "UnverifiedModelPricingUnderActiveBudget" as const;
  readonly provider?: string;
  readonly modelId?: string;

  constructor(params: {
    scope: "daily" | "task";
    spentUsd: number;
    limitUsd: number;
    provider?: string;
    modelId?: string;
  }) {
    const target = [params.provider, params.modelId].filter(Boolean).join("/") || "unknown-model";
    super(params.scope, params.spentUsd, params.limitUsd);
    this.name = "UnverifiedModelPricingError";
    this.provider = params.provider;
    this.modelId = params.modelId;
    this.message =
      `UnverifiedModelPricingUnderActiveBudget (${params.scope}): model '${target}' has unknown USD pricing ` +
      `while a hard spend cap ($${params.limitUsd.toFixed(6)}) is active (spent=$${params.spentUsd.toFixed(6)}). ` +
      `Configure model pricing, enable allowUnpricedUsage, or disable the hard spend budget.`;
  }
}

export class UnrepresentableSpendCapError extends BudgetExceededError {
  readonly code = "SpendCapBelowMinimumRepresentableUsd" as const;
  readonly requestedUsd: number;
  readonly minimumRepresentableUsd: number;

  constructor(params: { requestedUsd: number; minimumRepresentableUsd?: number }) {
    const minUsd = params.minimumRepresentableUsd ?? EXPLICIT_TURN_SPEND_CAP_MIN_USD;
    super("task", 0, params.requestedUsd);
    this.name = "UnrepresentableSpendCapError";
    this.requestedUsd = params.requestedUsd;
    this.minimumRepresentableUsd = minUsd;
    this.message =
      `SpendCapBelowMinimumRepresentableUsd: explicit spend cap $${params.requestedUsd} is below minimum ` +
      `representable positive USD quantum ($${minUsd}); refusing to round up or zero out.`;
  }
}

/**
 * Resolves an optional explicit per-turn/per-step USD spend cap (`null` when unset).
 * Explicitly rejects invalid (`<= 0` negative, `NaN`, `Infinity`, `> EXPLICIT_TURN_SPEND_CAP_MAX_USD`)
 * and unrepresentable sub-quantum (`(0, EXPLICIT_TURN_SPEND_CAP_MIN_USD)`) limits instead of silently dropping them.
 */
export function resolveOptionalExplicitSpendCapUsd(
  raw: number | null | undefined,
  label = "maxCostUsd",
): number | null {
  if (raw === undefined || raw === null || raw === 0 || raw === UNBOUNDED_BOT_TURN_SPEND_USD) {
    return null;
  }
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0) {
    throw new RangeError(
      `InvalidSpendCapUsd: ${label} must be a positive finite USD amount or null (got ${String(raw)})`,
    );
  }
  if (raw < EXPLICIT_TURN_SPEND_CAP_MIN_USD) {
    throw new UnrepresentableSpendCapError({
      requestedUsd: raw,
      minimumRepresentableUsd: EXPLICIT_TURN_SPEND_CAP_MIN_USD,
    });
  }
  if (raw > EXPLICIT_TURN_SPEND_CAP_MAX_USD) {
    throw new RangeError(
      `InvalidSpendCapUsd: ${label} ($${raw}) exceeds maximum explicit cap ($${EXPLICIT_TURN_SPEND_CAP_MAX_USD})`,
    );
  }
  return raw;
}

export function isSpendRecordUnpriced(
  rec: SpendRecord,
  resolvePricingStatus?: (provider: string, modelId: string) => "known" | "unknown",
): boolean {
  if (rec.usageOrigin === "unavailable") return true;
  if (rec.pricingStatus === "unknown") return true;
  if (rec.pricingStatus === "known") return false;
  if (rec.costUsd > 0) return false;
  if (resolvePricingStatus) {
    return resolvePricingStatus(rec.provider, rec.model) === "unknown";
  }
  return false;
}

export function toUtcDayKey(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * Optional persistent ledger adapter so SpendTracker enforces caps accurately across restarts.
 */
export interface SpendPersistenceStore {
  getDailySpendUsd(utcDay: string): number;
  getTaskSpendUsd(taskId: string): number;
  recordSpend?(record: SpendRecord): void | Promise<void>;
  getRecords?(): readonly SpendRecord[];
}

export interface SpendCheckParams {
  taskId?: string;
  estimatedCostUsd?: number;
  pricingStatus?: "known" | "unknown";
  provider?: string;
  modelId?: string;
  /**
   * Single-call explicit spend ceiling (`ModelTurnRequest.maxCostUsd`), NOT a lifetime `taskId` cap.
   * Multi-step per-turn accumulation is enforced by `S2BudgetRuntime` (`turnCapUsd` across main steps,
   * retries, compaction, and `/resume`), while lifetime `taskId` + concurrent subtask accumulation is
   * enforced by `SpendBudgetConfig.perTaskLimitUsd` (`activeTaskCap`) and `collaboration-admission`.
   */
  explicitMaxCostUsd?: number | null;
}

export interface SpendTrackerOptions {
  budget?: SpendBudgetConfigInput;
  nowMs?: () => number;
  onRecord?: (record: SpendRecord) => void | Promise<void>;
  /** Hydrate initial spend ledger from persisted records on startup/restart. */
  initialRecords?: readonly SpendRecord[];
  /** Optional live persistence store backing daily/task spend queries across restarts. */
  spendStore?: SpendPersistenceStore;
  /** Optional resolver identifying whether `(provider, modelId)` has known vs unknown USD pricing. */
  resolvePricingStatus?: (provider: string, modelId: string) => "known" | "unknown";
}

/**
 * Default thinking token budgets used by @earendil-works/pi-ai's adjustMaxTokensForThinking()
 * for budget-thinking APIs (Anthropic Messages without forceAdaptiveThinking, Bedrock Converse).
 */
const PI_AI_DEFAULT_THINKING_BUDGETS: Readonly<Record<string, number>> = {
  minimal: 1024,
  low: 2048,
  medium: 8192,
  high: 16384,
  xhigh: 16384,
  max: 16384,
};

/**
 * Resolves the effective max output token ceiling that pi-ai will transmit on the wire,
 * accounting for provider-side thinking budget expansion (Anthropic / Bedrock) and
 * OpenAI Responses' 16-token minimum floor.
 */
export function resolveEffectiveMaxOutputTokens(params: {
  model: Model<Api>;
  maxOutputTokens?: number;
  reasoning?: string;
}): number {
  if (params.maxOutputTokens !== undefined) {
    if (!Number.isSafeInteger(params.maxOutputTokens) || params.maxOutputTokens <= 0) {
      throw new Error("InvalidMaxTokens: maxTokens must be a positive safe integer");
    }
  }
  if (!Number.isFinite(params.model.maxTokens) || params.model.maxTokens <= 0) {
    throw new Error("InvalidModelMaxTokens: model.maxTokens must be a positive finite number");
  }
  const modelMax = Math.ceil(params.model.maxTokens);
  let output = params.maxOutputTokens === undefined ? modelMax : params.maxOutputTokens;

  const activeReasoning =
    params.reasoning && params.reasoning !== "off" && params.model.reasoning ? params.reasoning : undefined;
  if (activeReasoning) {
    const isAdaptiveAnthropic =
      params.model.api === "anthropic-messages" &&
      (params.model.compat as { forceAdaptiveThinking?: boolean } | undefined)?.forceAdaptiveThinking === true;
    const expandsForThinkingBudget =
      (params.model.api === "anthropic-messages" && !isAdaptiveAnthropic) ||
      params.model.api === "bedrock-converse-stream";
    if (expandsForThinkingBudget) {
      const thinkingBudget = PI_AI_DEFAULT_THINKING_BUDGETS[activeReasoning] ?? 16384;
      output =
        params.maxOutputTokens === undefined
          ? modelMax
          : Math.min(params.maxOutputTokens + thinkingBudget, Math.max(params.maxOutputTokens, modelMax));
    }
  }

  if (
    params.model.api === "openai-responses" ||
    params.model.api === "openai-codex-responses" ||
    params.model.api === "azure-openai-responses"
  ) {
    output = Math.max(output, 16);
  }
  return output;
}

function validateCostRates(rates: {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  imageOutput?: number;
}): void {
  if (
    !rates ||
    !Number.isFinite(rates.input) ||
    rates.input < 0 ||
    !Number.isFinite(rates.output) ||
    rates.output < 0 ||
    !Number.isFinite(rates.cacheRead) ||
    rates.cacheRead < 0 ||
    !Number.isFinite(rates.cacheWrite) ||
    rates.cacheWrite < 0 ||
    (rates.imageOutput !== undefined && (!Number.isFinite(rates.imageOutput) || rates.imageOutput < 0))
  ) {
    throw new Error("InvalidModelCost: model cost rates must be non-negative finite numbers");
  }
}

/**
 * Computes a conservative worst-case USD reservation for a turn from model catalog pricing,
 * highest applicable cost tier, prompt-cache write premiums (short/long), estimated input tokens,
 * thinking budget expansion, and the turn's effective maxTokens ceiling.
 */
export function estimateConservativeTurnCostUsd(params: {
  model: Model<Api>;
  estimatedInputTokens: number;
  maxOutputTokens?: number;
  reasoning?: string;
  cacheRetention?: CacheRetention;
}): number {
  if (!Number.isFinite(params.estimatedInputTokens) || params.estimatedInputTokens < 0) {
    throw new Error("InvalidEstimatedInputTokens: must be a non-negative finite number");
  }
  const cost = params.model.cost;
  validateCostRates(cost);
  let maxInputRate = cost.input;
  let maxOutputRate = cost.output;
  let maxCacheReadRate = cost.cacheRead;
  let maxCacheWriteRate = cost.cacheWrite;
  let maxImageOutputRate = cost.imageOutput ?? 0;

  for (const tier of cost.tiers ?? []) {
    if (!Number.isFinite(tier.inputTokensAbove) || tier.inputTokensAbove < 0) {
      throw new Error("InvalidModelCost: tier threshold must be a non-negative finite number");
    }
    validateCostRates(tier);
    maxInputRate = Math.max(maxInputRate, tier.input);
    maxOutputRate = Math.max(maxOutputRate, tier.output);
    maxCacheReadRate = Math.max(maxCacheReadRate, tier.cacheRead);
    maxCacheWriteRate = Math.max(maxCacheWriteRate, tier.cacheWrite);
  }

  const input = Math.ceil(params.estimatedInputTokens);
  const output = resolveEffectiveMaxOutputTokens({
    model: params.model,
    maxOutputTokens: params.maxOutputTokens,
    reasoning: params.reasoning,
  });

  const retention = params.cacheRetention ?? "none";
  const effectiveInputRate =
    retention === "long"
      ? Math.max(maxInputRate, maxCacheReadRate, maxCacheWriteRate, maxInputRate * 2)
      : retention === "short"
        ? Math.max(maxInputRate, maxCacheReadRate, maxCacheWriteRate)
        : Math.max(maxInputRate, maxCacheReadRate);
  const effectiveOutputRate = Math.max(maxOutputRate, maxImageOutputRate);

  const total = (effectiveInputRate * input + effectiveOutputRate * output) / 1_000_000;
  if (!Number.isFinite(total) || total < 0) {
    throw new Error("InvalidConservativeCostEstimate: model pricing produced a non-finite or negative cost");
  }
  return total;
}

export class SpendTracker {
  private enabled = false;
  private allowUnpricedUsage = false;
  private dailyLimitUsd: number = DEFAULT_REFERENCE_DAILY_BUDGET_USD;
  private perTaskLimitUsd = 0;
  private dailyCapUsd: number | null = null;
  private perTaskCapUsd: number | null = null;
  private readonly nowMs: () => number;
  private readonly onRecord?: (record: SpendRecord) => void | Promise<void>;
  private readonly spendStore?: SpendPersistenceStore;
  private readonly resolvePricingStatus?: (provider: string, modelId: string) => "known" | "unknown";
  private readonly records: SpendRecord[] = [];
  private readonly spentByDay = new Map<string, number>();
  private readonly spentByTask = new Map<string, number>();
  private readonly reservedByDay = new Map<string, number>();
  private readonly reservedByTask = new Map<string, number>();

  constructor(opts?: SpendTrackerOptions) {
    const hasExplicitBudgetInput =
      opts?.budget !== undefined &&
      Object.values(opts.budget).some((v) => v !== undefined);
    if (hasExplicitBudgetInput) {
      this.applyParsedBudget(SpendBudgetConfigSchema.parse(opts!.budget));
    }
    this.nowMs = opts?.nowMs ?? (() => Date.now());
    this.onRecord = opts?.onRecord;
    this.spendStore = opts?.spendStore;
    this.resolvePricingStatus = opts?.resolvePricingStatus;

    for (const raw of opts?.initialRecords ?? []) {
      const rec = SpendRecordSchema.parse(raw);
      this.records.push(rec);
      const day = toUtcDayKey(rec.recordedAtMs);
      this.spentByDay.set(day, (this.spentByDay.get(day) ?? 0) + rec.costUsd);
      if (rec.taskId) {
        this.spentByTask.set(rec.taskId, (this.spentByTask.get(rec.taskId) ?? 0) + rec.costUsd);
      }
    }
  }

  private applyParsedBudget(parsed: ParsedSpendBudgetConfig): void {
    this.enabled = parsed.enabled;
    this.allowUnpricedUsage = parsed.allowUnpricedUsage;
    this.dailyLimitUsd = parsed.dailyLimitUsd;
    this.perTaskLimitUsd = parsed.perTaskLimitUsd;
    this.dailyCapUsd = parsed.dailyCapUsd;
    this.perTaskCapUsd = parsed.perTaskCapUsd;
  }

  setBudget(next: SpendBudgetConfigInput): void {
    this.applyParsedBudget(SpendBudgetConfigSchema.parse(next));
  }

  getDailySpend(dayUtc = toUtcDayKey(this.nowMs())): number {
    const mem = this.spentByDay.get(dayUtc) ?? 0;
    if (this.spendStore) {
      return Math.max(mem, this.spendStore.getDailySpendUsd(dayUtc));
    }
    return mem;
  }

  private normalizeTaskId(taskId: string | undefined): string | undefined {
    if (taskId === undefined) return undefined;
    const parsed = IdSchema.safeParse(taskId);
    if (!parsed.success) {
      throw new Error("InvalidTaskId: taskId must be a non-empty identifier (1..128 chars, no control chars)");
    }
    return parsed.data;
  }

  getTaskSpend(taskId: string): number {
    const normalized = this.normalizeTaskId(taskId)!;
    const mem = this.spentByTask.get(normalized) ?? 0;
    if (this.spendStore) {
      return Math.max(mem, this.spendStore.getTaskSpendUsd(normalized));
    }
    return mem;
  }

  private assertValidEstimate(raw: number | undefined): number {
    if (raw === undefined) return 0;
    if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0) {
      throw new Error("InvalidEstimatedCost: estimatedCostUsd must be a non-negative finite number");
    }
    return raw;
  }

  checkCanSpend(params?: SpendCheckParams): void {
    const est = this.assertValidEstimate(params?.estimatedCostUsd);
    const taskId = this.normalizeTaskId(params?.taskId);
    const day = toUtcDayKey(this.nowMs());
    const dailyUsed = this.getDailySpend(day) + (this.reservedByDay.get(day) ?? 0);
    const taskUsed = taskId ? this.getTaskSpend(taskId) + (this.reservedByTask.get(taskId) ?? 0) : 0;
    const explicitCap = resolveOptionalExplicitSpendCapUsd(params?.explicitMaxCostUsd, "explicitMaxCostUsd");
    const activeDailyCap = this.enabled ? this.dailyCapUsd : null;
    const activeTaskCap = this.enabled ? this.perTaskCapUsd : null;
    const effectivePricingStatus =
      params?.pricingStatus ??
      (params?.provider && params?.modelId && this.resolvePricingStatus
        ? this.resolvePricingStatus(params.provider, params.modelId)
        : undefined);

    if (effectivePricingStatus === "unknown") {
      if (explicitCap !== null) {
        throw new UnverifiedModelPricingError({
          scope: "task",
          spentUsd: taskUsed,
          limitUsd: explicitCap,
          provider: params?.provider,
          modelId: params?.modelId,
        });
      }
      if (this.enabled && !this.allowUnpricedUsage && (activeDailyCap !== null || activeTaskCap !== null)) {
        const isDaily = activeDailyCap !== null;
        throw new UnverifiedModelPricingError({
          scope: isDaily ? "daily" : "task",
          spentUsd: isDaily ? dailyUsed : taskUsed,
          limitUsd: (activeDailyCap ?? activeTaskCap)!,
          provider: params?.provider,
          modelId: params?.modelId,
        });
      }
    }

    if (activeDailyCap !== null && (dailyUsed >= activeDailyCap || dailyUsed + est > activeDailyCap)) {
      throw new BudgetExceededError("daily", dailyUsed, activeDailyCap);
    }
    if (taskId && activeTaskCap !== null && (taskUsed >= activeTaskCap || taskUsed + est > activeTaskCap)) {
      throw new BudgetExceededError("task", taskUsed, activeTaskCap);
    }
    if (explicitCap !== null && est > explicitCap) {
      throw new BudgetExceededError("task", est, explicitCap);
    }
  }

  /** Reserves estimated spend across concurrent in-flight model turns until released. */
  reserve(params?: SpendCheckParams): () => void {
    const est = this.assertValidEstimate(params?.estimatedCostUsd);
    const taskId = this.normalizeTaskId(params?.taskId);
    const day = toUtcDayKey(this.nowMs());
    this.checkCanSpend({
      ...params,
      taskId,
      estimatedCostUsd: est,
    });
    if (est > 0) {
      this.reservedByDay.set(day, (this.reservedByDay.get(day) ?? 0) + est);
      if (taskId) {
        this.reservedByTask.set(taskId, (this.reservedByTask.get(taskId) ?? 0) + est);
      }
    }
    let released = false;
    return () => {
      if (released || est <= 0) return;
      released = true;
      const nextDay = Math.max(0, (this.reservedByDay.get(day) ?? 0) - est);
      if (nextDay === 0) this.reservedByDay.delete(day);
      else this.reservedByDay.set(day, nextDay);
      if (taskId) {
        const nextTask = Math.max(0, (this.reservedByTask.get(taskId) ?? 0) - est);
        if (nextTask === 0) this.reservedByTask.delete(taskId);
        else this.reservedByTask.set(taskId, nextTask);
      }
    };
  }

  async recordSpend(raw: SpendRecord): Promise<SpendRecord> {
    const record = SpendRecordSchema.parse(raw);
    this.records.push(record);
    const day = toUtcDayKey(record.recordedAtMs);
    this.spentByDay.set(day, (this.spentByDay.get(day) ?? 0) + record.costUsd);
    if (record.taskId) {
      this.spentByTask.set(record.taskId, (this.spentByTask.get(record.taskId) ?? 0) + record.costUsd);
    }
    await this.spendStore?.recordSpend?.(record);
    await this.onRecord?.(record);
    return record;
  }

  getBudgetStatus(): {
    utcDay: string;
    enabled: boolean;
    allowUnpricedUsage: boolean;
    dailyLimitUsd: number;
    perTaskLimitUsd: number;
    dailyCapUsd: number | null;
    perTaskCapUsd: number | null;
    dailySpentUsd: number;
    remainingDailyUsd: number;
    unpricedRecordCount: number;
    hasUnpricedUsage: boolean;
    costKnown: boolean;
  } {
    const utcDay = toUtcDayKey(this.nowMs());
    const dailySpentUsd = this.getDailySpend(utcDay);
    const activeDailyCap = this.enabled ? this.dailyCapUsd : null;
    const remainingDailyUsd =
      activeDailyCap !== null
        ? Math.max(0, activeDailyCap - dailySpentUsd)
        : UNBOUNDED_SPEND_BUDGET_USD;
    const allRecords = this.getRecords();
    let unpricedRecordCount = 0;
    for (const rec of allRecords) {
      if (isSpendRecordUnpriced(rec, this.resolvePricingStatus)) {
        unpricedRecordCount += 1;
      }
    }
    const hasUnpricedUsage = unpricedRecordCount > 0;
    return {
      utcDay,
      enabled: this.enabled,
      allowUnpricedUsage: this.allowUnpricedUsage,
      dailyLimitUsd: this.dailyLimitUsd,
      perTaskLimitUsd: this.perTaskLimitUsd,
      dailyCapUsd: activeDailyCap,
      perTaskCapUsd: this.enabled ? this.perTaskCapUsd : null,
      dailySpentUsd,
      remainingDailyUsd,
      unpricedRecordCount,
      hasUnpricedUsage,
      costKnown: !hasUnpricedUsage,
    };
  }

  getRecords(): readonly SpendRecord[] {
    if (this.spendStore?.getRecords) return this.spendStore.getRecords();
    return this.records;
  }
}
