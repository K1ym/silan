import crypto from "node:crypto";
import fs from "node:fs";
import { z } from "zod";
import type { UsageOrigin } from "../../../contracts/src/index.ts";

export const ModelCalibrationPolicySchema = z
  .object({
    schemaVersion: z.literal(1),
    tokenEstimation: z
      .object({
        ewmaAlpha: z.number().finite().min(0.05).max(0.95),
        minTrustedSamplesForDownscale: z.number().int().min(1).max(100),
        immediateUpscaleTriggerRatio: z.number().finite().min(1.01).max(3.0),
        minObservedRatioClamp: z.number().finite().min(0.25).max(1.0),
        maxObservedRatioClamp: z.number().finite().min(1.0).max(5.0),
        minTokenScaleFactor: z.number().finite().min(0.5).max(1.0),
        maxTokenScaleFactor: z.number().finite().min(1.0).max(4.0),
        minEstimatedTokensForCalibration: z.number().int().min(1).max(10_000),
      })
      .strict(),
    overflowFeedback: z
      .object({
        hardOverflowBackoffRatio: z.number().finite().min(0.4).max(0.98),
        silentOverflowBackoffRatio: z.number().finite().min(0.4).max(0.98),
        minCalibratedWorkingTokens: z.number().int().min(512).max(65_536),
        minKnownHardWindowRatio: z.number().finite().min(0).max(0.8).default(0.25),
        compactionThrashCountThreshold: z.number().int().min(1).max(20),
        compactionThrashTightenRatio: z.number().finite().min(0.5).max(0.98),
      })
      .strict(),
    evalSelection: z
      .object({
        minSampleCount: z.number().int().min(1).max(10_000),
        minQualityScore: z.number().finite().min(0).max(1),
        minTaskPassRate: z.number().finite().min(0).max(1),
        qualityFrontierTolerance: z.number().finite().min(0).max(0.5),
        preferBelowPricingTierWithinTolerance: z.boolean(),
        maxAllowedOverflowCount: z.number().int().min(0).max(100),
      })
      .strict(),
    costReservation: z
      .object({
        defaultCompactionOutputTokens: z.number().int().min(64).max(16_384),
        compactionInputTokenShare: z.number().finite().min(0.1).max(1.0),
        defaultExpectedRetriesForPreEstimate: z.number().int().min(0).max(5),
      })
      .strict(),
  })
  .strict();

export type ModelCalibrationPolicy = z.infer<typeof ModelCalibrationPolicySchema>;

const CALIBRATION_POLICY_URL = new URL("../../../../config/models/calibration-policy.json", import.meta.url);

function loadValidatedCalibrationPolicy(): ModelCalibrationPolicy {
  const raw = JSON.parse(fs.readFileSync(CALIBRATION_POLICY_URL, "utf8")) as unknown;
  const parsed = ModelCalibrationPolicySchema.parse(raw);
  return Object.freeze({
    ...parsed,
    tokenEstimation: Object.freeze({ ...parsed.tokenEstimation }),
    overflowFeedback: Object.freeze({ ...parsed.overflowFeedback }),
    evalSelection: Object.freeze({ ...parsed.evalSelection }),
    costReservation: Object.freeze({ ...parsed.costReservation }),
  });
}

export const DEFAULT_MODEL_CALIBRATION_POLICY: ModelCalibrationPolicy = loadValidatedCalibrationPolicy();

export const ModelCalibrationIdentitySchema = z
  .object({
    provider: z.string().trim().min(1).max(64),
    modelId: z.string().trim().min(1).max(128),
    /** Opaque SHA-256 fingerprint of normalized gateway endpoint (zero URL/IP/credential echo). */
    gatewayFingerprint: z.string().regex(/^[a-f0-9]{16}$/i).optional(),
    apiFormat: z.string().trim().min(1).max(64).optional(),
  })
  .strict();

export type ModelCalibrationIdentity = z.infer<typeof ModelCalibrationIdentitySchema>;

export const WorkingWindowEvalPointSchema = z
  .object({
    candidateWorkingTokens: z.number().int().min(1_000).max(10_000_000),
    qualityScore: z.number().finite().min(0).max(1),
    taskPassRate: z.number().finite().min(0).max(1),
    medianLatencyMs: z.number().finite().nonnegative(),
    totalCostUsd: z.number().finite().nonnegative().nullable(),
    costKnown: z.boolean(),
    pricingStatus: z.enum(["known", "unknown"]),
    compactionCount: z.number().int().nonnegative(),
    overflowCount: z.number().int().nonnegative(),
    sampleCount: z.number().int().min(1),
  })
  .strict()
  .refine(
    (p) => (p.pricingStatus === "unknown" || !p.costKnown ? p.totalCostUsd === null : p.totalCostUsd !== null),
    "Unknown pricing points must set totalCostUsd=null (never misreport unknown pricing as $0)",
  );

export type WorkingWindowEvalPoint = z.infer<typeof WorkingWindowEvalPointSchema>;

export const MeasuredWorkingWindowRecordSchema = z
  .object({
    schemaVersion: z.literal(1),
    identity: ModelCalibrationIdentitySchema,
    taskSuiteId: z.string().trim().min(1).max(128),
    taskSuiteSha256: z.string().regex(/^[a-f0-9]{64}$/i, "taskSuiteSha256 must be a 64-char hex digest"),
    measuredAtMs: z.number().int().nonnegative(),
    mode: z.enum(["deterministic_local", "live_provider"]),
    points: z.array(WorkingWindowEvalPointSchema).min(1).max(64),
  })
  .strict();

export type MeasuredWorkingWindowRecord = z.infer<typeof MeasuredWorkingWindowRecordSchema>;

export type CalibratedCeilingSource = "runtime-overflow-feedback" | "runtime-compaction-feedback";

export interface ModelCalibrationSnapshot {
  readonly key: string;
  readonly identity: ModelCalibrationIdentity;
  /** Number of trusted `usageOrigin === "reported"` observations integrated into estimation calibration. */
  readonly trustedUsageSamples: number;
  /** Number of untrusted (`estimated` / `unavailable`) observations explicitly ignored. */
  readonly ignoredUntrustedSamples: number;
  /** Calibrated multiplier applied to heuristic input-token estimates (1.0 when uncalibrated). */
  readonly tokenScaleFactor: number;
  readonly lastObservedTokenRatio: number | null;
  /** Largest non-overflowing reported prompt tokens observed (diagnostic ONLY; NEVER widens hard window). */
  readonly maxObservedSafeInputTokens: number | null;
  readonly overflowEvents: number;
  readonly minOverflowInputTokens: number | null;
  readonly compactionEvents: number;
  readonly failedHysteresisCompactions: number;
  /** Conservative downward working-window bound derived from actual overflow/compaction feedback (never widens). */
  readonly calibratedWorkingCeilingTokens: number | null;
  readonly calibratedCeilingSource: CalibratedCeilingSource | null;
  readonly medianObservedLatencyMs: number | null;
  readonly updatedAtMs: number;
}

export interface RejectedWorkingWindowPoint {
  readonly candidateWorkingTokens: number;
  readonly reason: string;
}

export interface WorkingWindowSelectionDecision {
  readonly selectedTokens: number;
  readonly selectedPoint: WorkingWindowEvalPoint;
  readonly basis: "measured_quality";
  readonly evidenceKind: "same_task_measured_quality";
  readonly source: "same-task-eval";
  readonly identity: ModelCalibrationIdentity;
  readonly taskSuiteId: string;
  readonly taskSuiteSha256: string;
  readonly measuredAtMs: number;
  readonly mode: "deterministic_local" | "live_provider";
  readonly pricingTierRespected: boolean;
  readonly rejectedPoints: readonly RejectedWorkingWindowPoint[];
  readonly rationale: string;
}

export interface TrustedUsageObservation {
  readonly identity: ModelCalibrationIdentity;
  readonly usageOrigin: UsageOrigin;
  readonly estimatedInputTokens: number;
  readonly reportedInputTokens: number;
  readonly latencyMs?: number;
  readonly overflowed?: boolean;
  readonly nowMs?: number;
}

export type CalibrationFeedbackEvent =
  | {
      readonly kind: "hard_overflow" | "silent_overflow";
      readonly identity: ModelCalibrationIdentity;
      readonly observedInputTokens: number;
      readonly knownHardContextWindow?: number;
      readonly nowMs?: number;
    }
  | {
      readonly kind: "proactive_compaction";
      readonly identity: ModelCalibrationIdentity;
      readonly totalTokensBefore: number;
      readonly totalTokensAfter: number;
      readonly achievedHysteresisTarget: boolean;
      readonly triggerThresholdTokens?: number;
      readonly knownHardContextWindow?: number;
      readonly nowMs?: number;
    };

/**
 * Strips credentials, query strings, and fragments from a gateway base URL and returns a
 * deterministic 16-hex-char SHA-256 fingerprint so calibration keys isolate exact gateway endpoints
 * without ever echoing raw URLs, hostnames, ports, or credentials into profile API responses.
 */
export function normalizeCalibrationGatewayFingerprint(rawBaseUrl?: string | null): string | undefined {
  if (!rawBaseUrl) return undefined;
  const trimmed = rawBaseUrl.trim();
  if (!trimmed) return undefined;
  if (/^[a-f0-9]{16}$/i.test(trimmed)) return trimmed.toLowerCase();
  try {
    const parsed = new URL(trimmed);
    const cleanPath = parsed.pathname.replace(/\/+$/, "");
    const canonicalOrigin = `${parsed.protocol.toLowerCase()}//${parsed.host.toLowerCase()}${cleanPath}`;
    return crypto.createHash("sha256").update(canonicalOrigin, "utf8").digest("hex").slice(0, 16);
  } catch {
    return undefined;
  }
}

export function normalizeCalibrationIdentity(raw: {
  readonly provider?: string | null;
  readonly modelId: string;
  readonly gatewayBaseUrl?: string | null;
  readonly gatewayFingerprint?: string | null;
  readonly apiFormat?: string | null;
}): ModelCalibrationIdentity | null {
  const provider = raw.provider?.trim();
  const modelId = raw.modelId.trim();
  if (!provider || !modelId) return null;
  const gatewayFingerprint = normalizeCalibrationGatewayFingerprint(raw.gatewayFingerprint ?? raw.gatewayBaseUrl);
  const apiFormat = raw.apiFormat?.trim() || undefined;
  return {
    provider,
    modelId,
    ...(gatewayFingerprint ? { gatewayFingerprint } : {}),
    ...(apiFormat ? { apiFormat } : {}),
  };
}

/**
 * Exact canonical key isolating `(provider, modelId, gatewayFingerprint?, apiFormat?)`.
 * Different providers, different model versions, or different gateway endpoints NEVER alias.
 */
export function buildModelCalibrationKey(identity: ModelCalibrationIdentity): string {
  const parts = [identity.provider.trim(), identity.modelId.trim()];
  if (identity.gatewayFingerprint) parts.push(`gw=${identity.gatewayFingerprint.trim()}`);
  if (identity.apiFormat) parts.push(`api=${identity.apiFormat.trim()}`);
  return parts.join("::");
}

function medianOf(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const val = sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
  return Number(val.toFixed(2));
}

/**
 * Selects a usable working context window strictly from reproducible same-task quality / latency / cost
 * measurements for an exact model/gateway identity.
 *
 * Guarantees:
 * - Never extrapolates across different model versions, providers, or gateway endpoints.
 * - Never claims global optimality: scopes rationale explicitly to `taskSuiteId` and recorded conditions.
 * - Never treats unknown pricing (`costKnown: false`, `totalCostUsd: null`) as `$0` / free.
 * - Rejects points exceeding `hardContextWindow`, failing quality/pass-rate/sample floors, or showing overflows.
 */
export function selectWorkingWindowFromMeasurements(params: {
  readonly record: MeasuredWorkingWindowRecord;
  readonly hardContextWindow: number;
  readonly expectedIdentity?: ModelCalibrationIdentity;
  readonly pricingTierCeilingTokens?: number;
  readonly maxCostUsd?: number;
  readonly maxMedianLatencyMs?: number;
  readonly policy?: ModelCalibrationPolicy;
}): WorkingWindowSelectionDecision | null {
  const parsed = MeasuredWorkingWindowRecordSchema.parse(params.record);
  const policy = params.policy ?? DEFAULT_MODEL_CALIBRATION_POLICY;
  const sel = policy.evalSelection;
  const hard = Math.max(1_000, Math.floor(params.hardContextWindow));

  if (params.expectedIdentity) {
    if (buildModelCalibrationKey(parsed.identity) !== buildModelCalibrationKey(params.expectedIdentity)) {
      return null;
    }
  }

  const qualifying: WorkingWindowEvalPoint[] = [];
  const rejected: RejectedWorkingWindowPoint[] = [];

  for (const point of parsed.points) {
    if (point.candidateWorkingTokens > hard) {
      rejected.push({
        candidateWorkingTokens: point.candidateWorkingTokens,
        reason: `exceeds_hard_window(${hard})`,
      });
      continue;
    }
    if (point.sampleCount < sel.minSampleCount) {
      rejected.push({
        candidateWorkingTokens: point.candidateWorkingTokens,
        reason: `insufficient_samples(${point.sampleCount}<${sel.minSampleCount})`,
      });
      continue;
    }
    if (point.overflowCount > sel.maxAllowedOverflowCount) {
      rejected.push({
        candidateWorkingTokens: point.candidateWorkingTokens,
        reason: `overflows_observed(${point.overflowCount})`,
      });
      continue;
    }
    if (point.qualityScore < sel.minQualityScore) {
      rejected.push({
        candidateWorkingTokens: point.candidateWorkingTokens,
        reason: `quality_below_floor(${point.qualityScore.toFixed(3)}<${sel.minQualityScore})`,
      });
      continue;
    }
    if (point.taskPassRate < sel.minTaskPassRate) {
      rejected.push({
        candidateWorkingTokens: point.candidateWorkingTokens,
        reason: `pass_rate_below_floor(${point.taskPassRate.toFixed(3)}<${sel.minTaskPassRate})`,
      });
      continue;
    }
    if (params.maxMedianLatencyMs !== undefined && point.medianLatencyMs > params.maxMedianLatencyMs) {
      rejected.push({
        candidateWorkingTokens: point.candidateWorkingTokens,
        reason: `latency_exceeds_limit(${point.medianLatencyMs}>${params.maxMedianLatencyMs})`,
      });
      continue;
    }
    if (params.maxCostUsd !== undefined) {
      if (!point.costKnown || point.totalCostUsd === null) {
        rejected.push({
          candidateWorkingTokens: point.candidateWorkingTokens,
          reason: "cost_unknown_cannot_verify_cap",
        });
        continue;
      }
      if (point.totalCostUsd > params.maxCostUsd) {
        rejected.push({
          candidateWorkingTokens: point.candidateWorkingTokens,
          reason: `cost_exceeds_limit(${point.totalCostUsd}>${params.maxCostUsd})`,
        });
        continue;
      }
    }
    qualifying.push(point);
  }

  if (qualifying.length === 0) return null;

  const bestQuality = Math.max(...qualifying.map((p) => p.qualityScore));
  const frontier = qualifying.filter((p) => p.qualityScore >= bestQuality - sel.qualityFrontierTolerance);
  for (const p of qualifying) {
    if (!frontier.includes(p)) {
      rejected.push({
        candidateWorkingTokens: p.candidateWorkingTokens,
        reason: `below_quality_frontier(${p.qualityScore.toFixed(3)}<${(bestQuality - sel.qualityFrontierTolerance).toFixed(3)})`,
      });
    }
  }

  const tierCeiling =
    typeof params.pricingTierCeilingTokens === "number" &&
    Number.isFinite(params.pricingTierCeilingTokens) &&
    params.pricingTierCeilingTokens >= 1_000
      ? Math.floor(params.pricingTierCeilingTokens)
      : undefined;
  const belowTierFrontier =
    sel.preferBelowPricingTierWithinTolerance && tierCeiling !== undefined
      ? frontier.filter((p) => p.candidateWorkingTokens <= tierCeiling)
      : [];
  const candidates = belowTierFrontier.length > 0 ? belowTierFrontier : frontier;
  const pricingTierRespected = tierCeiling !== undefined && belowTierFrontier.length > 0;
  const allCandidatesCostKnown = candidates.every((p) => p.costKnown && p.totalCostUsd !== null);

  const ranked = [...candidates].sort((a, b) => {
    if (allCandidatesCostKnown) {
      const costDiff = (a.totalCostUsd ?? 0) - (b.totalCostUsd ?? 0);
      if (Math.abs(costDiff) > 1e-9) return costDiff;
    }
    if (a.compactionCount !== b.compactionCount) return a.compactionCount - b.compactionCount;
    if (Math.abs(a.medianLatencyMs - b.medianLatencyMs) > 0.5) return a.medianLatencyMs - b.medianLatencyMs;
    if (Math.abs(b.qualityScore - a.qualityScore) > 1e-6) return b.qualityScore - a.qualityScore;
    return a.candidateWorkingTokens - b.candidateWorkingTokens;
  });

  const chosen = ranked[0]!;
  for (const other of frontier) {
    if (other.candidateWorkingTokens === chosen.candidateWorkingTokens) continue;
    rejected.push({
      candidateWorkingTokens: other.candidateWorkingTokens,
      reason:
        pricingTierRespected && tierCeiling !== undefined && other.candidateWorkingTokens > tierCeiling
          ? `above_pricing_tier_within_quality_tolerance(${tierCeiling})`
          : "dominated_on_cost_compaction_or_latency",
    });
  }

  const costText =
    chosen.costKnown && chosen.totalCostUsd !== null
      ? `$${Number(chosen.totalCostUsd.toFixed(6))} USD`
      : "unknown (NOT verified free)";
  const tierNote = pricingTierRespected && tierCeiling !== undefined
    ? `; stayed within pricing tier <=${tierCeiling} at equal quality`
    : "";
  const rationale =
    `Same-task measured working window (${chosen.candidateWorkingTokens} tokens) from suite '${parsed.taskSuiteId}' ` +
    `(${parsed.mode}, n=${chosen.sampleCount}, quality=${chosen.qualityScore.toFixed(3)}, passRate=${chosen.taskPassRate.toFixed(3)}, ` +
    `medianLatency=${chosen.medianLatencyMs.toFixed(1)}ms, cost=${costText}${tierNote}; scoped strictly to measured suite & exact model/gateway, NOT a universal optimal claim).`;

  return {
    selectedTokens: chosen.candidateWorkingTokens,
    selectedPoint: chosen,
    basis: "measured_quality",
    evidenceKind: "same_task_measured_quality",
    source: "same-task-eval",
    identity: parsed.identity,
    taskSuiteId: parsed.taskSuiteId,
    taskSuiteSha256: parsed.taskSuiteSha256,
    measuredAtMs: parsed.measuredAtMs,
    mode: parsed.mode,
    pricingTierRespected,
    rejectedPoints: rejected,
    rationale,
  };
}

interface MutableCalibrationState {
  readonly key: string;
  readonly identity: ModelCalibrationIdentity;
  trustedUsageSamples: number;
  ignoredUntrustedSamples: number;
  tokenScaleFactor: number;
  lastObservedTokenRatio: number | null;
  maxObservedSafeInputTokens: number | null;
  overflowEvents: number;
  minOverflowInputTokens: number | null;
  compactionEvents: number;
  failedHysteresisCompactions: number;
  calibratedWorkingCeilingTokens: number | null;
  calibratedCeilingSource: CalibratedCeilingSource | null;
  latenciesMs: number[];
  updatedAtMs: number;
}

const MAX_RETAINED_LATENCIES = 64;

/**
 * In-process exact `(provider, modelId, gatewayOrigin?, apiFormat?)` runtime calibrator &
 * verified same-task working-window registry.
 *
 * Strict invariants:
 * - Only `usageOrigin === "reported"` updates token estimation calibration; untrusted origins are ignored.
 * - Compaction & overflow feedback only tighten working targets downward — NEVER expand `hardContextWindow`.
 * - Exact key isolation: never cross-pollinates across providers, model versions, or gateway URLs.
 */
export class ModelProfileCalibrator {
  private readonly policy: ModelCalibrationPolicy;
  private readonly nowMs: () => number;
  private readonly states = new Map<string, MutableCalibrationState>();
  private readonly measuredRecords = new Map<string, MeasuredWorkingWindowRecord>();

  constructor(opts?: { readonly policy?: ModelCalibrationPolicy; readonly nowMs?: () => number }) {
    this.policy = opts?.policy ?? DEFAULT_MODEL_CALIBRATION_POLICY;
    this.nowMs = opts?.nowMs ?? (() => Date.now());
  }

  getPolicy(): ModelCalibrationPolicy {
    return this.policy;
  }

  private getOrCreateState(identity: ModelCalibrationIdentity, nowMs: number): MutableCalibrationState {
    const clean = ModelCalibrationIdentitySchema.parse(identity);
    const key = buildModelCalibrationKey(clean);
    let st = this.states.get(key);
    if (!st) {
      st = {
        key,
        identity: clean,
        trustedUsageSamples: 0,
        ignoredUntrustedSamples: 0,
        tokenScaleFactor: 1,
        lastObservedTokenRatio: null,
        maxObservedSafeInputTokens: null,
        overflowEvents: 0,
        minOverflowInputTokens: null,
        compactionEvents: 0,
        failedHysteresisCompactions: 0,
        calibratedWorkingCeilingTokens: null,
        calibratedCeilingSource: null,
        latenciesMs: [],
        updatedAtMs: nowMs,
      };
      this.states.set(key, st);
    }
    return st;
  }

  recordTrustedUsage(obs: TrustedUsageObservation): ModelCalibrationSnapshot {
    const ts = obs.nowMs ?? this.nowMs();
    const st = this.getOrCreateState(obs.identity, ts);
    const cfg = this.policy.tokenEstimation;

    if (
      obs.usageOrigin !== "reported" ||
      !Number.isFinite(obs.reportedInputTokens) ||
      obs.reportedInputTokens <= 0 ||
      !Number.isFinite(obs.estimatedInputTokens) ||
      obs.estimatedInputTokens < cfg.minEstimatedTokensForCalibration
    ) {
      st.ignoredUntrustedSamples += 1;
      st.updatedAtMs = ts;
      return this.toSnapshot(st);
    }

    const rawRatio = obs.reportedInputTokens / obs.estimatedInputTokens;
    const clampedRatio = Math.min(cfg.maxObservedRatioClamp, Math.max(cfg.minObservedRatioClamp, rawRatio));
    st.trustedUsageSamples += 1;
    st.lastObservedTokenRatio = Number(clampedRatio.toFixed(4));

    const ewma =
      st.trustedUsageSamples === 1
        ? clampedRatio
        : st.tokenScaleFactor * (1 - cfg.ewmaAlpha) + clampedRatio * cfg.ewmaAlpha;

    let nextScale: number;
    if (clampedRatio >= cfg.immediateUpscaleTriggerRatio) {
      // Under-estimation risks silent overflow and budget underestimation -> allow immediate upward adjustment.
      nextScale = Math.max(st.tokenScaleFactor, ewma);
    } else if (ewma < 1 && st.trustedUsageSamples < cfg.minTrustedSamplesForDownscale) {
      // Do not relax safety margin downward on fewer than `minTrustedSamplesForDownscale` trusted observations.
      nextScale = Math.max(1, st.tokenScaleFactor);
    } else {
      nextScale = ewma;
    }

    st.tokenScaleFactor = Number(
      Math.min(cfg.maxTokenScaleFactor, Math.max(cfg.minTokenScaleFactor, nextScale)).toFixed(4),
    );

    if (!obs.overflowed) {
      st.maxObservedSafeInputTokens =
        st.maxObservedSafeInputTokens === null
          ? Math.floor(obs.reportedInputTokens)
          : Math.max(st.maxObservedSafeInputTokens, Math.floor(obs.reportedInputTokens));
    }
    if (typeof obs.latencyMs === "number" && Number.isFinite(obs.latencyMs) && obs.latencyMs >= 0) {
      st.latenciesMs.push(obs.latencyMs);
      if (st.latenciesMs.length > MAX_RETAINED_LATENCIES) st.latenciesMs.shift();
    }
    st.updatedAtMs = ts;
    return this.toSnapshot(st);
  }

  recordFeedback(event: CalibrationFeedbackEvent): ModelCalibrationSnapshot {
    const ts = event.nowMs ?? this.nowMs();
    const st = this.getOrCreateState(event.identity, ts);
    const fb = this.policy.overflowFeedback;
    const knownHardFloor =
      typeof event.knownHardContextWindow === "number" &&
      Number.isFinite(event.knownHardContextWindow) &&
      event.knownHardContextWindow > 0
        ? Math.floor(event.knownHardContextWindow * fb.minKnownHardWindowRatio)
        : 0;
    const effectiveMinWorkingTokens = Math.max(fb.minCalibratedWorkingTokens, knownHardFloor);

    if (event.kind !== "proactive_compaction") {
      st.overflowEvents += 1;
      const observed = Number.isFinite(event.observedInputTokens) && event.observedInputTokens > 0
        ? Math.floor(event.observedInputTokens)
        : 0;
      if (observed > 0) {
        st.minOverflowInputTokens =
          st.minOverflowInputTokens === null ? observed : Math.min(st.minOverflowInputTokens, observed);
        const ratio =
          event.kind === "hard_overflow" ? fb.hardOverflowBackoffRatio : fb.silentOverflowBackoffRatio;
        const proposed = Math.max(effectiveMinWorkingTokens, Math.floor(observed * ratio));
        st.calibratedWorkingCeilingTokens =
          st.calibratedWorkingCeilingTokens === null
            ? proposed
            : Math.min(st.calibratedWorkingCeilingTokens, proposed);
        st.calibratedCeilingSource = "runtime-overflow-feedback";
      }
      st.updatedAtMs = ts;
      return this.toSnapshot(st);
    }

    st.compactionEvents += 1;
    if (!event.achievedHysteresisTarget) {
      st.failedHysteresisCompactions += 1;
    }
    if (
      st.failedHysteresisCompactions >= fb.compactionThrashCountThreshold &&
      Number.isFinite(event.totalTokensBefore) &&
      event.totalTokensBefore > effectiveMinWorkingTokens
    ) {
      const anchor =
        event.triggerThresholdTokens && event.triggerThresholdTokens > 0
          ? Math.min(event.triggerThresholdTokens, event.totalTokensBefore)
          : event.totalTokensBefore;
      const proposed = Math.max(
        effectiveMinWorkingTokens,
        Math.floor(anchor * fb.compactionThrashTightenRatio),
      );
      if (st.calibratedWorkingCeilingTokens === null || proposed < st.calibratedWorkingCeilingTokens) {
        st.calibratedWorkingCeilingTokens = proposed;
        if (st.calibratedCeilingSource !== "runtime-overflow-feedback") {
          st.calibratedCeilingSource = "runtime-compaction-feedback";
        }
      }
    }
    st.updatedAtMs = ts;
    return this.toSnapshot(st);
  }

  registerMeasuredWorkingWindow(record: MeasuredWorkingWindowRecord): string {
    const parsed = MeasuredWorkingWindowRecordSchema.parse(record);
    const key = buildModelCalibrationKey(parsed.identity);
    this.measuredRecords.set(key, parsed);
    return key;
  }

  getMeasuredWorkingWindowRecord(identity: ModelCalibrationIdentity): MeasuredWorkingWindowRecord | undefined {
    return this.measuredRecords.get(buildModelCalibrationKey(identity));
  }

  selectMeasuredWorkingWindow(params: {
    readonly identity: ModelCalibrationIdentity;
    readonly hardContextWindow: number;
    readonly pricingTierCeilingTokens?: number;
    readonly maxCostUsd?: number;
    readonly maxMedianLatencyMs?: number;
  }): WorkingWindowSelectionDecision | null {
    const record = this.getMeasuredWorkingWindowRecord(params.identity);
    if (!record) return null;
    return selectWorkingWindowFromMeasurements({
      record,
      expectedIdentity: params.identity,
      hardContextWindow: params.hardContextWindow,
      pricingTierCeilingTokens: params.pricingTierCeilingTokens,
      maxCostUsd: params.maxCostUsd,
      maxMedianLatencyMs: params.maxMedianLatencyMs,
      policy: this.policy,
    });
  }

  getSnapshot(identity: ModelCalibrationIdentity): ModelCalibrationSnapshot | undefined {
    const st = this.states.get(buildModelCalibrationKey(identity));
    return st ? this.toSnapshot(st) : undefined;
  }

  scaleEstimatedTokens(identity: ModelCalibrationIdentity | null | undefined, rawTokens: number): number {
    if (!Number.isFinite(rawTokens) || rawTokens <= 0) return 0;
    const base = Math.ceil(rawTokens);
    if (!identity) return base;
    const st = this.states.get(buildModelCalibrationKey(identity));
    if (!st || st.tokenScaleFactor === 1) return base;
    return Math.max(1, Math.ceil(base * st.tokenScaleFactor));
  }

  private toSnapshot(st: MutableCalibrationState): ModelCalibrationSnapshot {
    return {
      key: st.key,
      identity: st.identity,
      trustedUsageSamples: st.trustedUsageSamples,
      ignoredUntrustedSamples: st.ignoredUntrustedSamples,
      tokenScaleFactor: st.tokenScaleFactor,
      lastObservedTokenRatio: st.lastObservedTokenRatio,
      maxObservedSafeInputTokens: st.maxObservedSafeInputTokens,
      overflowEvents: st.overflowEvents,
      minOverflowInputTokens: st.minOverflowInputTokens,
      compactionEvents: st.compactionEvents,
      failedHysteresisCompactions: st.failedHysteresisCompactions,
      calibratedWorkingCeilingTokens: st.calibratedWorkingCeilingTokens,
      calibratedCeilingSource: st.calibratedCeilingSource,
      medianObservedLatencyMs: medianOf(st.latenciesMs),
      updatedAtMs: st.updatedAtMs,
    };
  }
}
