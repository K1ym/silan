import fs from "node:fs";
import type { Api, CacheRetention, Model, Models } from "@earendil-works/pi-ai";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import { z } from "zod";
import {
  renderModelRuntimePromptSection,
  type S2PromptFragments,
} from "../../../cognition/src/index.ts";
import {
  hasExplicitTurnSpendCap,
  S2SoftHarnessPolicySchema,
  type GatewayModelCost,
  type GatewayModelPricingMode,
  type ModelMetadataOverride,
} from "../../../contracts/src/index.ts";
import type { GatewayModelMetadataRecord } from "./openai-compatible.ts";
import type {
  ModelCalibrationIdentity,
  ModelCalibrationSnapshot,
  ModelProfileCalibrator,
  WorkingWindowSelectionDecision,
} from "./profile-calibration.ts";

const ModelProfileDefaultsConfigSchema = z
  .object({
    schemaVersion: z.literal(1),
    fallbackContextWindowTokens: z.number().int().min(1_000).max(10_000_000),
    unknownContextWorkingRatio: z.number().finite().min(0.2).max(0.95),
  })
  .strict();

const PROFILE_DEFAULTS_URL = new URL("../../../../config/models/profile-defaults.json", import.meta.url);
const HARNESS_POLICY_DEFAULTS_URL = new URL("../../../../config/s2/harness-policy.json", import.meta.url);

function loadValidatedModelProfileDefaults(): {
  readonly fallbackContextWindowTokens: number;
  readonly knownContextWorkingRatio: number;
  readonly unknownContextWorkingRatio: number;
} {
  const rawDefaults = JSON.parse(fs.readFileSync(PROFILE_DEFAULTS_URL, "utf8")) as unknown;
  const parsedDefaults = ModelProfileDefaultsConfigSchema.parse(rawDefaults);
  const rawPolicy = JSON.parse(fs.readFileSync(HARNESS_POLICY_DEFAULTS_URL, "utf8")) as unknown;
  const parsedPolicy = S2SoftHarnessPolicySchema.parse(rawPolicy);
  if (parsedPolicy.compaction.softCompactionRatio === undefined) {
    throw new Error("InvalidHarnessPolicyDefaults: config/s2/harness-policy.json must define compaction.softCompactionRatio");
  }
  return Object.freeze({
    fallbackContextWindowTokens: parsedDefaults.fallbackContextWindowTokens,
    knownContextWorkingRatio: parsedPolicy.compaction.softCompactionRatio,
    unknownContextWorkingRatio: parsedDefaults.unknownContextWorkingRatio,
  });
}

const VALIDATED_MODEL_PROFILE_DEFAULTS = loadValidatedModelProfileDefaults();

export const DEFAULT_CONTEXT_WINDOW = VALIDATED_MODEL_PROFILE_DEFAULTS.fallbackContextWindowTokens;
export const DEFAULT_CONSERVATIVE_WORKING_CONTEXT_RATIO =
  VALIDATED_MODEL_PROFILE_DEFAULTS.knownContextWorkingRatio;
export const UNKNOWN_CONTEXT_CONSERVATIVE_WORKING_RATIO =
  VALIDATED_MODEL_PROFILE_DEFAULTS.unknownContextWorkingRatio;

export type ContextWindowSource =
  | "override"
  | "gateway-config"
  | "pi-ai-catalog"
  | "builtin-table"
  | "fallback";

export type MaxTokensSource = "override" | "gateway-config" | "pi-ai-catalog" | "unknown";

export type WorkingContextBasis =
  | "configured_override"
  | "measured_quality"
  | "evidenced_recommendation"
  | "calibrated_estimate"
  | "conservative_fallback";

/** Explicitly distinguishes configuration, same-task measured quality, pricing tier, runtime calibration, and policy fallback. */
export type WorkingContextEvidenceKind =
  | "configured"
  | "same_task_measured_quality"
  | "pricing_tier"
  | "calibrated_estimate"
  | "policy_estimate";

export type WorkingContextSource =
  | "override"
  | "gateway-config"
  | "same-task-eval"
  | "pi-ai-pricing-tier"
  | "gateway-pricing-tier"
  | "override-pricing-tier"
  | "runtime-overflow-feedback"
  | "runtime-compaction-feedback"
  | "conservative-policy";

export interface WorkingContextMeasuredQualitySummary {
  readonly taskSuiteId: string;
  readonly taskSuiteSha256: string;
  readonly qualityScore: number;
  readonly taskPassRate: number;
  readonly medianLatencyMs: number;
  readonly costUsd: number | null;
  readonly costKnown: boolean;
  readonly sampleCount: number;
  readonly windowTokens: number;
  readonly measuredAtMs: number;
  readonly mode: "deterministic_local" | "live_provider";
}

export interface ResolvedWorkingContext {
  /** Effective working context window in tokens (always <= hard contextWindow). */
  readonly tokens: number;
  /** Separates explicit override / measured quality / pricing-tier evidence / calibrated estimate / conservative fallback. */
  readonly basis: WorkingContextBasis;
  /** Explicit evidence category separating pricing tier, configuration, runtime estimation, and same-task measured quality. */
  readonly evidenceKind: WorkingContextEvidenceKind;
  /** Provenance of `tokens`. */
  readonly source: WorkingContextSource;
  /** True ONLY when backed by explicit config override, same-task measured quality, or verifiable pricing-tier evidence. */
  readonly hasEvidence: boolean;
  /** Conservative ratio applied when `basis === "conservative_fallback"`. */
  readonly conservativeRatio?: number;
  /** Cost-escalation pricing tier boundary when present (always surfaced separately from quality evidence). */
  readonly pricingTierCeilingTokens?: number;
  /** Same-task verified quality/latency/cost summary when exact-model eval evidence exists. */
  readonly measuredQuality?: WorkingContextMeasuredQualitySummary;
  /** Conservative downward ceiling from observed overflow/compaction feedback when present. */
  readonly calibratedCeilingTokens?: number;
  /** Short human-auditable rationale (zero secrets). */
  readonly rationale: string;
}

export type ModelPricingStatus = "known" | "unknown";

export type ModelPricingSource = "override" | "gateway-config" | "pi-ai-catalog" | "unknown";

export interface ResolvedModelPricingTier {
  readonly inputTokensAbove: number;
  readonly inputUsdPerMillion: number;
  readonly outputUsdPerMillion: number;
  readonly cacheReadUsdPerMillion: number;
  readonly cacheWriteUsdPerMillion: number;
}

export interface ResolvedModelPricing {
  /** Strictly separates verified/configured pricing from unknown pricing (unknown is NEVER reported as free). */
  readonly status: ModelPricingStatus;
  readonly source: ModelPricingSource;
  readonly currency: "USD";
  readonly unit: "usd_per_1m_tokens";
  /** True ONLY when explicitly verified free (pi-ai `free: true` or explicit gateway/override `pricingMode: "free"`). */
  readonly isFree: boolean;
  /** Null whenever `status === "unknown"` so callers never mistake unknown for $0. */
  readonly inputUsdPerMillion: number | null;
  readonly outputUsdPerMillion: number | null;
  readonly cacheReadUsdPerMillion: number | null;
  readonly cacheWriteUsdPerMillion: number | null;
  readonly imageOutputUsdPerMillion?: number | null;
  readonly tiers?: readonly ResolvedModelPricingTier[];
}

export interface ResolvedContextWindow {
  contextWindow: number;
  source: ContextWindowSource;
  matchedKey?: string;
  /** Resolved model catalog max output tokens when available (`RT-W2-B1` / `QA-W2-NB2`). */
  maxTokens?: number;
  /** True when `contextWindow` came from override, gateway-config, or exact pi-ai catalog match. */
  contextWindowKnown?: boolean;
  maxTokensSource?: MaxTokensSource;
  workingContext?: ResolvedWorkingContext;
  pricing?: ResolvedModelPricing;
}

export interface ResolvedModelProfile extends ResolvedContextWindow {
  readonly provider?: string;
  readonly modelId: string;
  readonly contextWindowKnown: boolean;
  readonly maxTokensSource: MaxTokensSource;
  readonly workingContext: ResolvedWorkingContext;
  readonly pricing: ResolvedModelPricing;
  /** Exact normalized identity used to isolate calibration & same-task quality evidence (zero secrets). */
  readonly calibrationIdentity?: ModelCalibrationIdentity;
  /** Exact-model runtime calibration snapshot when trusted usage or compaction/overflow feedback has been observed. */
  readonly calibration?: ModelCalibrationSnapshot;
}

export interface ResolveModelProfileParams {
  provider?: string;
  modelId: string;
  /** Legacy hard context window overrides keyed by `"provider/modelId"` (preferred) or bare `"modelId"`. */
  overrides?: Readonly<Record<string, number>>;
  /** Explicit working context window overrides keyed by `"provider/modelId"` (preferred) or bare `"modelId"`. */
  workingContextOverrides?: Readonly<Record<string, number>>;
  /** Structured exact `"provider/modelId"` overrides (hard context, working context, max output, pricing). */
  modelOverrides?: Readonly<Record<string, ModelMetadataOverride>>;
  /** Exact `(provider, modelId)` custom gateway metadata record when `provider` is a managed custom gateway. */
  gatewayMetadata?: GatewayModelMetadataRecord | null;
  /** True when `provider` is registered as a managed custom gateway (prevents synthesized defaults masquerading as pi-ai-catalog). */
  isCustomGatewayProvider?: boolean;
  /**
   * Optional pi-ai `Models` collection. When explicitly provided, ONLY this collection is consulted;
   * when omitted (`undefined`), lazily consults built-in pi-ai models strictly by exact `provider + modelId`.
   */
  models?: Models;
  /** Exact normalized `(provider, modelId, gatewayOrigin?, apiFormat?)` identity for calibration & measured quality lookup. */
  calibrationIdentity?: ModelCalibrationIdentity | null;
  /** Optional runtime calibrator supplying trusted usage scale, overflow feedback, and same-task measured quality evidence. */
  calibrator?: Pick<ModelProfileCalibrator, "getSnapshot" | "selectMeasuredWorkingWindow">;
}

const UNKNOWN_MODEL_PRICING: ResolvedModelPricing = Object.freeze({
  status: "unknown",
  source: "unknown",
  currency: "USD",
  unit: "usd_per_1m_tokens",
  isFree: false,
  inputUsdPerMillion: null,
  outputUsdPerMillion: null,
  cacheReadUsdPerMillion: null,
  cacheWriteUsdPerMillion: null,
});

let cachedDefaultBuiltinModels: Models | null = null;

function getDefaultBuiltinModels(): Models {
  if (!cachedDefaultBuiltinModels) {
    cachedDefaultBuiltinModels = builtinModels();
  }
  return cachedDefaultBuiltinModels;
}

function isValidWindow(n: unknown): n is number {
  return typeof n === "number" && Number.isSafeInteger(n) && n >= 1_000;
}

function isValidMaxTokens(n: unknown): n is number {
  return typeof n === "number" && Number.isFinite(n) && n >= 16;
}

function isFiniteNonNeg(n: unknown): n is number {
  return typeof n === "number" && Number.isFinite(n) && n >= 0;
}

function normalizeTiers(
  rawTiers:
    | ReadonlyArray<{
        inputTokensAbove: number;
        input: number;
        output: number;
        cacheRead: number;
        cacheWrite: number;
      }>
    | undefined,
): ResolvedModelPricingTier[] | undefined {
  if (!rawTiers || rawTiers.length === 0) return undefined;
  const out: ResolvedModelPricingTier[] = [];
  for (const t of rawTiers) {
    if (
      !isFiniteNonNeg(t.inputTokensAbove) ||
      !isFiniteNonNeg(t.input) ||
      !isFiniteNonNeg(t.output) ||
      !isFiniteNonNeg(t.cacheRead) ||
      !isFiniteNonNeg(t.cacheWrite)
    ) {
      continue;
    }
    out.push({
      inputTokensAbove: Math.floor(t.inputTokensAbove),
      inputUsdPerMillion: t.input,
      outputUsdPerMillion: t.output,
      cacheReadUsdPerMillion: t.cacheRead,
      cacheWriteUsdPerMillion: t.cacheWrite,
    });
  }
  if (out.length === 0) return undefined;
  out.sort((a, b) => a.inputTokensAbove - b.inputTokensAbove);
  return out;
}

function resolvePricingFromCostConfig(
  cost: Partial<GatewayModelCost> | undefined,
  pricingMode: GatewayModelPricingMode | undefined,
  source: "override" | "gateway-config",
): ResolvedModelPricing | null {
  if (pricingMode === "unknown") {
    return UNKNOWN_MODEL_PRICING;
  }
  const input = isFiniteNonNeg(cost?.input) ? cost.input : 0;
  const output = isFiniteNonNeg(cost?.output) ? cost.output : 0;
  const cacheRead = isFiniteNonNeg(cost?.cacheRead) ? cost.cacheRead : 0;
  const cacheWrite = isFiniteNonNeg(cost?.cacheWrite) ? cost.cacheWrite : 0;
  const tiers = normalizeTiers(cost?.tiers);
  const hasPositiveTier = Boolean(
    tiers?.some(
      (t) =>
        t.inputUsdPerMillion > 0 ||
        t.outputUsdPerMillion > 0 ||
        t.cacheReadUsdPerMillion > 0 ||
        t.cacheWriteUsdPerMillion > 0,
    ),
  );
  const hasPositiveRate = input > 0 || output > 0 || cacheRead > 0 || cacheWrite > 0 || hasPositiveTier;

  if (hasPositiveRate) {
    return {
      status: "known",
      source,
      currency: "USD",
      unit: "usd_per_1m_tokens",
      isFree: false,
      inputUsdPerMillion: input,
      outputUsdPerMillion: output,
      cacheReadUsdPerMillion: cacheRead,
      cacheWriteUsdPerMillion: cacheWrite,
      ...(tiers ? { tiers } : {}),
    };
  }
  if (pricingMode === "free") {
    return {
      status: "known",
      source,
      currency: "USD",
      unit: "usd_per_1m_tokens",
      isFree: true,
      inputUsdPerMillion: 0,
      outputUsdPerMillion: 0,
      cacheReadUsdPerMillion: 0,
      cacheWriteUsdPerMillion: 0,
    };
  }
  if (pricingMode === "known") {
    // Only explicit `pricingMode: "free"` may report free ($0); missing or all-zero rates stay unknown.
    return UNKNOWN_MODEL_PRICING;
  }
  return null;
}

function resolvePricingFromPiModel(model: Model<Api>): ResolvedModelPricing {
  const cost = model.cost;
  if (!cost) return UNKNOWN_MODEL_PRICING;
  const input = isFiniteNonNeg(cost.input) ? cost.input : 0;
  const output = isFiniteNonNeg(cost.output) ? cost.output : 0;
  const cacheRead = isFiniteNonNeg(cost.cacheRead) ? cost.cacheRead : 0;
  const cacheWrite = isFiniteNonNeg(cost.cacheWrite) ? cost.cacheWrite : 0;
  const imageOutput = isFiniteNonNeg(cost.imageOutput) ? cost.imageOutput : undefined;
  const tiers = normalizeTiers(cost.tiers);
  const hasPositiveTier = Boolean(
    tiers?.some(
      (t) =>
        t.inputUsdPerMillion > 0 ||
        t.outputUsdPerMillion > 0 ||
        t.cacheReadUsdPerMillion > 0 ||
        t.cacheWriteUsdPerMillion > 0,
    ),
  );
  const hasPositiveRate =
    input > 0 ||
    output > 0 ||
    cacheRead > 0 ||
    cacheWrite > 0 ||
    (imageOutput !== undefined && imageOutput > 0) ||
    hasPositiveTier;

  if (hasPositiveRate) {
    return {
      status: "known",
      source: "pi-ai-catalog",
      currency: "USD",
      unit: "usd_per_1m_tokens",
      isFree: false,
      inputUsdPerMillion: input,
      outputUsdPerMillion: output,
      cacheReadUsdPerMillion: cacheRead,
      cacheWriteUsdPerMillion: cacheWrite,
      ...(imageOutput !== undefined ? { imageOutputUsdPerMillion: imageOutput } : {}),
      ...(tiers ? { tiers } : {}),
    };
  }
  if ((model as Model<Api> & { free?: boolean }).free === true) {
    return {
      status: "known",
      source: "pi-ai-catalog",
      currency: "USD",
      unit: "usd_per_1m_tokens",
      isFree: true,
      inputUsdPerMillion: 0,
      outputUsdPerMillion: 0,
      cacheReadUsdPerMillion: 0,
      cacheWriteUsdPerMillion: 0,
    };
  }
  // All-zero cost without explicit `free: true` (e.g. token plans, router meta-models, unpriced entries)
  // MUST stay honestly unknown rather than being misreported as free.
  return UNKNOWN_MODEL_PRICING;
}

function findEscalatingPricingTierCeiling(
  pricing: ResolvedModelPricing,
  hardContextWindow: number,
): number | undefined {
  if (pricing.status !== "known" || !pricing.tiers || pricing.tiers.length === 0) return undefined;
  const baseIn = pricing.inputUsdPerMillion ?? 0;
  const baseOut = pricing.outputUsdPerMillion ?? 0;
  const baseCacheRead = pricing.cacheReadUsdPerMillion ?? 0;
  const baseCacheWrite = pricing.cacheWriteUsdPerMillion ?? 0;

  let lowest: number | undefined;
  for (const t of pricing.tiers) {
    if (t.inputTokensAbove < 1_000 || t.inputTokensAbove >= hardContextWindow) continue;
    const escalates =
      t.inputUsdPerMillion > baseIn ||
      t.outputUsdPerMillion > baseOut ||
      t.cacheReadUsdPerMillion > baseCacheRead ||
      t.cacheWriteUsdPerMillion > baseCacheWrite;
    if (!escalates) continue;
    if (lowest === undefined || t.inputTokensAbove < lowest) {
      lowest = t.inputTokensAbove;
    }
  }
  return lowest;
}

function toMeasuredQualitySummary(
  decision: WorkingWindowSelectionDecision | null | undefined,
): WorkingContextMeasuredQualitySummary | undefined {
  if (!decision) return undefined;
  return {
    taskSuiteId: decision.taskSuiteId,
    taskSuiteSha256: decision.taskSuiteSha256,
    qualityScore: decision.selectedPoint.qualityScore,
    taskPassRate: decision.selectedPoint.taskPassRate,
    medianLatencyMs: decision.selectedPoint.medianLatencyMs,
    costUsd: decision.selectedPoint.totalCostUsd,
    costKnown: decision.selectedPoint.costKnown,
    sampleCount: decision.selectedPoint.sampleCount,
    windowTokens: decision.selectedTokens,
    measuredAtMs: decision.measuredAtMs,
    mode: decision.mode,
  };
}

/**
 * Resolves effective working context window strictly bounded to `<= hardContextWindow`,
 * explicitly separating explicit configuration, same-task measured quality, pricing-tier ceiling,
 * runtime overflow/compaction calibration, and conservative policy fallback.
 */
export function resolveEffectiveWorkingContext(params: {
  readonly hardContextWindow: number;
  readonly contextWindowKnown: boolean;
  readonly explicitOverrideTokens?: number;
  readonly gatewayConfiguredTokens?: number;
  readonly pricing: ResolvedModelPricing;
  /** Optional soft-policy ratio from active `harness-policy.json` (`compaction.softCompactionRatio`). */
  readonly knownConservativeRatio?: number;
  /** Optional same-task measured quality working-window selection for this exact model/gateway. */
  readonly measuredQuality?: WorkingWindowSelectionDecision | null;
  /** Optional runtime calibration snapshot for this exact model/gateway. */
  readonly calibration?: ModelCalibrationSnapshot | null;
}): ResolvedWorkingContext {
  const hard = Math.max(1_000, Math.floor(params.hardContextWindow));
  const tierCeiling = findEscalatingPricingTierCeiling(params.pricing, hard);
  const measuredSummary = toMeasuredQualitySummary(params.measuredQuality);
  const rawCalCeiling = params.calibration?.calibratedWorkingCeilingTokens ?? undefined;
  const calCeiling =
    typeof rawCalCeiling === "number" && Number.isFinite(rawCalCeiling) && rawCalCeiling >= 1_000
      ? Math.min(hard, Math.floor(rawCalCeiling))
      : undefined;
  const calSource: WorkingContextSource =
    params.calibration?.calibratedCeilingSource ?? "runtime-overflow-feedback";
  const sharedMeta = {
    ...(tierCeiling !== undefined ? { pricingTierCeilingTokens: tierCeiling } : {}),
    ...(measuredSummary ? { measuredQuality: measuredSummary } : {}),
    ...(calCeiling !== undefined ? { calibratedCeilingTokens: calCeiling } : {}),
  };

  if (isValidWindow(params.explicitOverrideTokens)) {
    const clamped = Math.min(params.explicitOverrideTokens, hard);
    return {
      tokens: clamped,
      basis: "configured_override",
      evidenceKind: "configured",
      source: "override",
      hasEvidence: true,
      ...sharedMeta,
      rationale:
        clamped < params.explicitOverrideTokens
          ? `Configured working context override (${params.explicitOverrideTokens}) clamped to hard context window (${hard}).`
          : `Explicitly configured working context override (${clamped} tokens; hard limit ${hard}).`,
    };
  }

  if (isValidWindow(params.gatewayConfiguredTokens)) {
    const clamped = Math.min(params.gatewayConfiguredTokens, hard);
    return {
      tokens: clamped,
      basis: "configured_override",
      evidenceKind: "configured",
      source: "gateway-config",
      hasEvidence: true,
      ...sharedMeta,
      rationale:
        clamped < params.gatewayConfiguredTokens
          ? `Gateway working context (${params.gatewayConfiguredTokens}) clamped to hard context window (${hard}).`
          : `Gateway-configured working context (${clamped} tokens; hard limit ${hard}).`,
    };
  }

  if (params.measuredQuality && isValidWindow(params.measuredQuality.selectedTokens)) {
    const measuredClamped = Math.min(params.measuredQuality.selectedTokens, hard);
    if (calCeiling !== undefined && calCeiling < measuredClamped) {
      return {
        tokens: calCeiling,
        basis: "calibrated_estimate",
        evidenceKind: "calibrated_estimate",
        source: calSource,
        hasEvidence: false,
        ...sharedMeta,
        rationale: `Runtime ${calSource} (${calCeiling} tokens) tightened below same-task measured window (${measuredClamped} tokens; hard limit ${hard}).`,
      };
    }
    return {
      tokens: measuredClamped,
      basis: "measured_quality",
      evidenceKind: "same_task_measured_quality",
      source: "same-task-eval",
      hasEvidence: true,
      ...sharedMeta,
      rationale: params.measuredQuality.rationale,
    };
  }

  if (tierCeiling !== undefined) {
    if (calCeiling !== undefined && calCeiling < tierCeiling) {
      return {
        tokens: calCeiling,
        basis: "calibrated_estimate",
        evidenceKind: "calibrated_estimate",
        source: calSource,
        hasEvidence: false,
        ...sharedMeta,
        rationale: `Runtime ${calSource} (${calCeiling} tokens) tightened below pricing tier ceiling (${tierCeiling} tokens; hard limit ${hard}).`,
      };
    }
    const source: WorkingContextSource =
      params.pricing.source === "gateway-config"
        ? "gateway-pricing-tier"
        : params.pricing.source === "override"
          ? "override-pricing-tier"
          : "pi-ai-pricing-tier";
    return {
      tokens: tierCeiling,
      basis: "evidenced_recommendation",
      evidenceKind: "pricing_tier",
      source,
      hasEvidence: true,
      ...sharedMeta,
      rationale: `Base pricing tier ceiling (${tierCeiling} input tokens; cost-tier boundary where pricing escalates—NOT a quality-optimal claim and NOT a hard limit; hard limit is ${hard}).`,
    };
  }

  const knownRatio =
    typeof params.knownConservativeRatio === "number" &&
    Number.isFinite(params.knownConservativeRatio) &&
    params.knownConservativeRatio >= 0.4 &&
    params.knownConservativeRatio <= 0.95
      ? params.knownConservativeRatio
      : DEFAULT_CONSERVATIVE_WORKING_CONTEXT_RATIO;
  const ratio = params.contextWindowKnown
    ? knownRatio
    : UNKNOWN_CONTEXT_CONSERVATIVE_WORKING_RATIO;
  const policyTokens = Math.max(Math.min(1_024, hard), Math.floor(hard * ratio));
  if (calCeiling !== undefined && calCeiling < policyTokens) {
    return {
      tokens: calCeiling,
      basis: "calibrated_estimate",
      evidenceKind: "calibrated_estimate",
      source: calSource,
      hasEvidence: false,
      ...sharedMeta,
      rationale: `Calibrated downward working target (${calCeiling} tokens) from exact-model ${calSource} (hard window ${hard}; NOT a quality-optimal claim).`,
    };
  }
  return {
    tokens: policyTokens,
    basis: "conservative_fallback",
    evidenceKind: "policy_estimate",
    source: "conservative-policy",
    hasEvidence: false,
    conservativeRatio: ratio,
    ...sharedMeta,
    rationale: params.contextWindowKnown
      ? `No evidenced working-context recommendation or override; using conservative ${Math.round(ratio * 100)}% working target of ${hard} hard window (not a model-optimal claim).`
      : `Hard context window and working context are unknown; using conservative ${Math.round(ratio * 100)}% working target of ${hard} fallback window (not a model-optimal claim).`,
  };
}

/** Apply this turn's limits without mutating the shared catalog or treating a request as capacity evidence. */
export function resolveRunModelProfile(
  profile: ResolvedModelProfile,
  limits: { requestCap?: number; workingOverride?: number; softRatio?: number },
): ResolvedModelProfile {
  const hard = isValidWindow(limits.requestCap) ? Math.min(profile.contextWindow, limits.requestCap) : profile.contextWindow;
  const prior = profile.workingContext;
  const hasOverride = isValidWindow(limits.workingOverride);
  const isCalibrated = prior.basis === "calibrated_estimate";
  const needsEstimate =
    !prior.hasEvidence &&
    (hard !== profile.contextWindow ||
      isCalibrated ||
      (profile.contextWindowKnown && limits.softRatio !== undefined && limits.softRatio !== prior.conservativeRatio));
  if (hard === profile.contextWindow && !hasOverride && !needsEstimate) return profile;

  let workingContext: ResolvedWorkingContext;
  if (hasOverride) {
    workingContext = resolveEffectiveWorkingContext({
      hardContextWindow: hard,
      contextWindowKnown: profile.contextWindowKnown,
      explicitOverrideTokens: limits.workingOverride,
      pricing: profile.pricing,
      knownConservativeRatio: limits.softRatio,
      calibration: profile.calibration,
    });
    if (prior.measuredQuality && !workingContext.measuredQuality) {
      workingContext = { ...workingContext, measuredQuality: prior.measuredQuality };
    }
  } else if (prior.hasEvidence) {
    workingContext = { ...prior, tokens: Math.min(prior.tokens, hard) };
  } else if (isCalibrated) {
    const policyCandidate = resolveEffectiveWorkingContext({
      hardContextWindow: hard,
      contextWindowKnown: profile.contextWindowKnown,
      pricing: profile.pricing,
      knownConservativeRatio: limits.softRatio,
      calibration: profile.calibration,
    });
    const clampedPrior = Math.min(prior.tokens, hard);
    workingContext =
      policyCandidate.tokens < clampedPrior
        ? policyCandidate
        : {
            ...prior,
            tokens: clampedPrior,
            ...(policyCandidate.pricingTierCeilingTokens !== undefined
              ? { pricingTierCeilingTokens: policyCandidate.pricingTierCeilingTokens }
              : {}),
          };
  } else {
    workingContext = resolveEffectiveWorkingContext({
      hardContextWindow: hard,
      contextWindowKnown: profile.contextWindowKnown,
      pricing: profile.pricing,
      knownConservativeRatio: limits.softRatio,
      calibration: profile.calibration,
    });
  }
  return {
    ...profile,
    contextWindow: hard,
    workingContext,
    source: hard < profile.contextWindow ? "override" : profile.source,
  };
}

/**
 * Resolves exact `(provider, modelId)` hard context window, max output tokens,
 * effective working context window (evidenced/override vs conservative fallback),
 * and pricing (known/free vs unknown).
 *
 * Strict invariants:
 * - Exact `provider + modelId` lookup only: mismatched providers NEVER borrow another provider's
 *   context window, max output tokens, or pricing.
 * - Zero hardcoded model-name prefix tables or guessed parameters/prices.
 * - Unknown pricing is NEVER reported as free (`isFree: false`, rates `null`).
 */
export function resolveModelProfile(params: ResolveModelProfileParams): ResolvedModelProfile {
  const cleanProvider = params.provider?.trim() || undefined;
  const cleanModelId = params.modelId.trim();
  const compositeKey = cleanProvider ? `${cleanProvider}/${cleanModelId}` : undefined;
  const structuredOverride = compositeKey ? params.modelOverrides?.[compositeKey] : undefined;

  const gwMeta =
    params.gatewayMetadata &&
    cleanProvider &&
    params.gatewayMetadata.providerId === cleanProvider &&
    params.gatewayMetadata.modelId === cleanModelId
      ? params.gatewayMetadata
      : undefined;

  let piModel: Model<Api> | undefined;
  if (cleanProvider && !params.isCustomGatewayProvider) {
    const modelsToQuery = params.models ?? getDefaultBuiltinModels();
    piModel = modelsToQuery.getModel(cleanProvider, cleanModelId);
  }

  // 1. Hard context window resolution (exact provider+model; never cross-provider or guessed table)
  let contextWindow = DEFAULT_CONTEXT_WINDOW;
  let source: ContextWindowSource = "fallback";
  let contextWindowKnown = false;
  let matchedKey: string | undefined;

  if (isValidWindow(structuredOverride?.contextWindow)) {
    contextWindow = structuredOverride.contextWindow;
    source = "override";
    contextWindowKnown = true;
    matchedKey = compositeKey;
  } else if (params.overrides && compositeKey && isValidWindow(params.overrides[compositeKey])) {
    contextWindow = params.overrides[compositeKey];
    source = "override";
    contextWindowKnown = true;
    matchedKey = compositeKey;
  } else if (params.overrides && isValidWindow(params.overrides[cleanModelId])) {
    contextWindow = params.overrides[cleanModelId];
    source = "override";
    contextWindowKnown = true;
    matchedKey = cleanModelId;
  } else if (gwMeta?.contextWindowConfigured && isValidWindow(gwMeta.contextWindow)) {
    contextWindow = gwMeta.contextWindow;
    source = "gateway-config";
    contextWindowKnown = true;
    matchedKey = compositeKey;
  } else if (piModel && isValidWindow(piModel.contextWindow)) {
    contextWindow = piModel.contextWindow;
    source = "pi-ai-catalog";
    contextWindowKnown = true;
    matchedKey = `${piModel.provider}/${piModel.id}`;
  }

  // 2. Hard max output tokens (exact provider+model only)
  let maxTokens: number | undefined;
  let maxTokensSource: MaxTokensSource = "unknown";
  if (isValidMaxTokens(structuredOverride?.maxTokens)) {
    maxTokens = Math.ceil(structuredOverride.maxTokens);
    maxTokensSource = "override";
  } else if (gwMeta?.maxTokensConfigured && isValidMaxTokens(gwMeta.maxTokens)) {
    maxTokens = Math.ceil(gwMeta.maxTokens);
    maxTokensSource = "gateway-config";
  } else if (piModel && isValidMaxTokens(piModel.maxTokens)) {
    maxTokens = Math.ceil(piModel.maxTokens);
    maxTokensSource = "pi-ai-catalog";
  }

  // 3. Pricing resolution (strictly exact provider+model; unknown never reported as free)
  let pricing: ResolvedModelPricing = UNKNOWN_MODEL_PRICING;
  const overridePricing =
    structuredOverride && (structuredOverride.cost !== undefined || structuredOverride.pricingMode !== undefined)
      ? resolvePricingFromCostConfig(structuredOverride.cost, structuredOverride.pricingMode, "override")
      : null;
  if (overridePricing) {
    pricing = overridePricing;
  } else if (params.isCustomGatewayProvider) {
    pricing =
      resolvePricingFromCostConfig(gwMeta?.cost, gwMeta?.pricingMode, "gateway-config") ??
      UNKNOWN_MODEL_PRICING;
  } else if (piModel) {
    pricing = resolvePricingFromPiModel(piModel);
  }

  // 4. Exact-model calibration & same-task measured quality lookup (zero cross-provider/version bleed)
  const calibrationIdentity: ModelCalibrationIdentity | undefined =
    params.calibrationIdentity ??
    (cleanProvider ? { provider: cleanProvider, modelId: cleanModelId } : undefined);
  const pricingTierCeiling = findEscalatingPricingTierCeiling(pricing, contextWindow);
  const calibrationSnapshot =
    calibrationIdentity && params.calibrator ? params.calibrator.getSnapshot(calibrationIdentity) : undefined;
  const measuredQuality =
    calibrationIdentity && params.calibrator
      ? params.calibrator.selectMeasuredWorkingWindow({
          identity: calibrationIdentity,
          hardContextWindow: contextWindow,
          pricingTierCeilingTokens: pricingTierCeiling,
        })
      : null;

  // 5. Effective working context (explicit override -> gateway config -> same-task measured -> pricing tier -> calibrated -> conservative fallback)
  const explicitWorkingOverride =
    structuredOverride?.workingContextWindow ??
    (compositeKey && isValidWindow(params.workingContextOverrides?.[compositeKey])
      ? params.workingContextOverrides![compositeKey]
      : isValidWindow(params.workingContextOverrides?.[cleanModelId])
        ? params.workingContextOverrides![cleanModelId]
        : undefined);
  const workingContext = resolveEffectiveWorkingContext({
    hardContextWindow: contextWindow,
    contextWindowKnown,
    explicitOverrideTokens: explicitWorkingOverride,
    gatewayConfiguredTokens: gwMeta?.workingContextWindow,
    pricing,
    measuredQuality,
    calibration: calibrationSnapshot,
  });

  return {
    ...(cleanProvider ? { provider: cleanProvider } : {}),
    modelId: cleanModelId,
    contextWindow,
    source,
    ...(matchedKey ? { matchedKey } : {}),
    ...(maxTokens !== undefined ? { maxTokens } : {}),
    contextWindowKnown,
    maxTokensSource,
    workingContext,
    pricing,
    ...(calibrationIdentity ? { calibrationIdentity } : {}),
    ...(calibrationSnapshot ? { calibration: calibrationSnapshot } : {}),
  };
}

/**
 * Backward-compatible context-window resolution helper delegating to exact `resolveModelProfile`.
 */
export function resolveContextWindow(params: ResolveModelProfileParams): ResolvedContextWindow {
  return resolveModelProfile(params);
}

/**
 * Returns the direct proactive-compaction soft ceiling in tokens when the working context is backed by
 * explicit config / pricing-tier evidence or an unknown-hard-window conservative target, or `undefined`
 * when the model has a known hard window without separate working evidence (so policy `softCompactionRatio`
 * applies ONCE to `hardContextWindow` without double-discounting).
 */
export function resolveWorkingContextTargetTokens(params: {
  readonly hardContextWindow: number;
  readonly contextWindowKnown: boolean;
  readonly workingContext: ResolvedWorkingContext;
}): number | undefined {
  if (
    !params.workingContext.hasEvidence &&
    params.workingContext.basis !== "calibrated_estimate" &&
    params.contextWindowKnown
  ) {
    return undefined;
  }
  const hard = Math.max(1_000, Math.floor(params.hardContextWindow));
  return Math.min(hard, Math.max(1_000, Math.floor(params.workingContext.tokens)));
}

/**
 * Single source of truth for the effective proactive-compaction / memory window ceiling
 * (strictly `<= hardContextWindow`):
 * - Uses `workingContext.tokens` directly when backed by explicit override / pricing-tier evidence
 *   or when the hard window is an unknown fallback.
 * - When the hard window is known and no separate working evidence exists, ALWAYS returns `hardContextWindow`
 *   (both in hysteresis mode and in legacy mode where `softCompactionRatio` is absent) so `prior-history.ts`
 *   and `s2-adapter.ts` stay 1:1 aligned (policy ratio or hard-reserve applies ONCE, never double-discounted).
 */
export function resolveProactiveCompactionContextWindow(params: {
  readonly hardContextWindow: number;
  readonly contextWindowKnown: boolean;
  readonly workingContext: ResolvedWorkingContext;
  readonly policyHasSoftRatio?: boolean;
}): number {
  const hard = Math.max(1_000, Math.floor(params.hardContextWindow));
  const target = resolveWorkingContextTargetTokens(params);
  return target ?? hard;
}

/** Renders static, cache-safe, zero-secret model runtime metadata for S2 prompt & prior-history parity. */
export function formatModelRuntimePromptSection(params: {
  readonly provider: string;
  readonly modelId: string;
  readonly hardContextWindow: number;
  readonly hardContextWindowKnown: boolean;
  readonly hardContextWindowSource: string;
  readonly maxOutputTokens?: number;
  readonly maxOutputTokensSource: string;
  readonly workingContext: ResolvedWorkingContext;
  readonly proactiveCompactionContextWindow: number;
  readonly pricing: ResolvedModelPricing;
  readonly turnCapUsd?: number | null;
  readonly promptFragments?: S2PromptFragments;
}): string {
  const turnCapUsd = hasExplicitTurnSpendCap(params.turnCapUsd) ? params.turnCapUsd : null;
  return renderModelRuntimePromptSection({ ...params, turnCapUsd });
}

/**
 * Estimates USD cost for a turn/summarizer call from `ResolvedModelPricing`.
 * Returns `null` whenever pricing is unknown (NEVER pretends $0 for unknown pricing).
 */
export function estimateModelPricingCostUsd(params: {
  readonly pricing: ResolvedModelPricing;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheRetention?: CacheRetention;
  readonly mode?: "conservative" | "min_input";
}): number | null {
  const { pricing } = params;
  if (pricing.status !== "known") return null;
  if (pricing.isFree) return 0;

  const inputTokens = Number.isFinite(params.inputTokens) && params.inputTokens > 0 ? Math.ceil(params.inputTokens) : 0;
  const outputTokens = Number.isFinite(params.outputTokens) && params.outputTokens > 0 ? Math.ceil(params.outputTokens) : 0;
  const baseIn = pricing.inputUsdPerMillion ?? 0;
  const baseOut = pricing.outputUsdPerMillion ?? 0;
  const baseCacheRead = pricing.cacheReadUsdPerMillion ?? 0;
  const baseCacheWrite = pricing.cacheWriteUsdPerMillion ?? 0;
  const retention = params.cacheRetention ?? "none";

  if (params.mode === "min_input") {
    let activeIn = baseIn;
    let activeCacheRead = baseCacheRead;
    for (const t of pricing.tiers ?? []) {
      if (inputTokens > t.inputTokensAbove) {
        activeIn = t.inputUsdPerMillion;
        activeCacheRead = t.cacheReadUsdPerMillion;
      }
    }
    const minRate =
      retention !== "none" && activeCacheRead > 0 ? Math.min(activeIn, activeCacheRead) : activeIn;
    return Math.max(0, (minRate * inputTokens) / 1_000_000);
  }

  let maxIn = baseIn;
  let maxOut = Math.max(baseOut, pricing.imageOutputUsdPerMillion ?? 0);
  let maxCacheRead = baseCacheRead;
  let maxCacheWrite = baseCacheWrite;
  for (const t of pricing.tiers ?? []) {
    if (inputTokens > t.inputTokensAbove) {
      maxIn = Math.max(maxIn, t.inputUsdPerMillion);
      maxOut = Math.max(maxOut, t.outputUsdPerMillion);
      maxCacheRead = Math.max(maxCacheRead, t.cacheReadUsdPerMillion);
      maxCacheWrite = Math.max(maxCacheWrite, t.cacheWriteUsdPerMillion);
    }
  }
  const effectiveInRate =
    retention === "long"
      ? Math.max(maxIn, maxCacheRead, maxCacheWrite, maxIn * 2)
      : retention === "short"
        ? Math.max(maxIn, maxCacheRead, maxCacheWrite)
        : Math.max(maxIn, maxCacheRead);
  return Math.max(0, (effectiveInRate * inputTokens + maxOut * outputTokens) / 1_000_000);
}

/**
 * Applies explicit runtime metadata overrides (`contextWindow`, `maxTokens`, explicit known `pricing`)
 * onto a shallow clone of a `pi-ai` `Model<Api>` without weakening existing built-in pricing when
 * an override leaves pricing unset or unknown.
 */
export function applyModelProfileOverridesToPiModel(
  model: Model<Api>,
  profile: ResolvedModelProfile,
): Model<Api> {
  const overrideCtx = profile.source === "override";
  const overrideMax = profile.maxTokensSource === "override" && profile.maxTokens !== undefined;
  const overrideCost = profile.pricing.source === "override" && profile.pricing.status === "known";
  if (!overrideCtx && !overrideMax && !overrideCost) {
    return model;
  }
  const nextCost = overrideCost
    ? {
        input: profile.pricing.inputUsdPerMillion ?? 0,
        output: profile.pricing.outputUsdPerMillion ?? 0,
        cacheRead: profile.pricing.cacheReadUsdPerMillion ?? 0,
        cacheWrite: profile.pricing.cacheWriteUsdPerMillion ?? 0,
        ...(profile.pricing.tiers?.length
          ? {
              tiers: profile.pricing.tiers.map((t) => ({
                inputTokensAbove: t.inputTokensAbove,
                input: t.inputUsdPerMillion,
                output: t.outputUsdPerMillion,
                cacheRead: t.cacheReadUsdPerMillion,
                cacheWrite: t.cacheWriteUsdPerMillion,
              })),
            }
          : {}),
      }
    : model.cost;
  return {
    ...model,
    ...(overrideCtx ? { contextWindow: profile.contextWindow } : {}),
    ...(overrideMax ? { maxTokens: profile.maxTokens! } : {}),
    cost: nextCost,
  };
}
