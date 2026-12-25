/**
 * Ring-1.5 Paired Positive/Negative Flip (Fixes / Breaks / NFR) & Sliced Eval Metrics (`BE-W2-C`).
 *
 * Pure, zero-I/O metrics module shared by `evals/` benchmarks and the CLS-RSI MVP-1
 * Playbook V2 shadow regression gate. Measures whether a candidate improves failing cases
 * (`fixes`) without regressing previously passing baseline cases (`breaks`, `negativeFlipRate`).
 */

export type EvalTemporalSlice = "long_term_preference" | "single_period_exception" | "general";

export interface PairedCaseComparison {
  readonly caseId: string;
  readonly baselinePassed: boolean;
  readonly candidatePassed: boolean;
  /** User persona or domain profile (e.g. `writer`, `shop_owner`, `developer`, `continuity`). */
  readonly profile?: string;
  /** Temporal slice separating durable rules/preferences from single-period exceptions. */
  readonly temporalSlice?: EvalTemporalSlice | string;
  readonly detail?: string;
}

export interface PairedFlipMetrics {
  readonly totalCases: number;
  readonly baselinePassed: number;
  readonly candidatePassed: number;
  /** Baseline failed -> Candidate passed. */
  readonly fixes: number;
  /** Baseline passed -> Candidate failed (negative flip / regression). */
  readonly breaks: number;
  readonly unchangedPass: number;
  readonly unchangedFail: number;
  /** `breaks / Math.max(1, baselinePassed)` — 0 when no baseline-passing case regressed. */
  readonly negativeFlipRate: number;
  /** `fixes - breaks`. */
  readonly netGain: number;
  /** Strict zero-regression bar: `breaks === 0`. */
  readonly passedZeroRegressionGate: boolean;
  readonly fixedCaseIds: readonly string[];
  readonly brokenCaseIds: readonly string[];
}

export interface SlicedPairedFlipSummary {
  readonly overall: PairedFlipMetrics;
  readonly byProfile: Readonly<Record<string, PairedFlipMetrics>>;
  readonly byTemporalSlice: Readonly<Record<string, PairedFlipMetrics>>;
  readonly oneLineSummary: string;
}

function normalizeSliceKey(raw: string | undefined, fallback: string): string {
  if (typeof raw !== "string") return fallback;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : fallback;
}

/**
 * Computes exact paired positive/negative flip metrics (`fixes`, `breaks`, `negativeFlipRate`,
 * `netGain`, `passedZeroRegressionGate`) over a paired baseline-vs-candidate case list.
 */
export function computePairedFlipMetrics(cases: readonly PairedCaseComparison[]): PairedFlipMetrics {
  let baselinePassed = 0;
  let candidatePassed = 0;
  let fixes = 0;
  let breaks = 0;
  let unchangedPass = 0;
  let unchangedFail = 0;
  const fixedCaseIds: string[] = [];
  const brokenCaseIds: string[] = [];

  for (const item of cases) {
    if (item.baselinePassed) baselinePassed += 1;
    if (item.candidatePassed) candidatePassed += 1;

    if (!item.baselinePassed && item.candidatePassed) {
      fixes += 1;
      fixedCaseIds.push(item.caseId);
    } else if (item.baselinePassed && !item.candidatePassed) {
      breaks += 1;
      brokenCaseIds.push(item.caseId);
    } else if (item.baselinePassed && item.candidatePassed) {
      unchangedPass += 1;
    } else {
      unchangedFail += 1;
    }
  }

  const negativeFlipRate = breaks / Math.max(1, baselinePassed);
  const netGain = fixes - breaks;
  return {
    totalCases: cases.length,
    baselinePassed,
    candidatePassed,
    fixes,
    breaks,
    unchangedPass,
    unchangedFail,
    negativeFlipRate,
    netGain,
    passedZeroRegressionGate: breaks === 0,
    fixedCaseIds,
    brokenCaseIds,
  };
}

/** Formats a compact single-line summary for reports, logs, and shadow gate evidence. */
export function formatPairedFlipOneLineSummary(
  metrics: PairedFlipMetrics,
  opts?: { label?: string },
): string {
  const prefix = opts?.label ? `${opts.label}: ` : "";
  const gate = metrics.passedZeroRegressionGate ? "PASS(NFR=0)" : `FAIL(NFR=${metrics.negativeFlipRate.toFixed(2)})`;
  return (
    `${prefix}Fixes=${metrics.fixes}, Breaks=${metrics.breaks}, ` +
    `NFR=${metrics.negativeFlipRate.toFixed(4)}, NetGain=${metrics.netGain >= 0 ? `+${metrics.netGain}` : String(metrics.netGain)}, ` +
    `Pass=${metrics.candidatePassed}/${metrics.totalCases} (base ${metrics.baselinePassed}/${metrics.totalCases}) [${gate}]`
  );
}

/**
 * Computes overall paired flip metrics plus deterministic slices by user profile/domain
 * (`profile`) and temporal boundary (`long_term_preference` vs `single_period_exception`).
 */
export function computeSlicedPairedFlipMetrics(
  cases: readonly PairedCaseComparison[],
  opts?: { label?: string },
): SlicedPairedFlipSummary {
  const overall = computePairedFlipMetrics(cases);
  const profileBuckets = new Map<string, PairedCaseComparison[]>();
  const temporalBuckets = new Map<string, PairedCaseComparison[]>();

  for (const item of cases) {
    const profileKey = normalizeSliceKey(item.profile, "general");
    const temporalKey = normalizeSliceKey(item.temporalSlice, "general");

    const pList = profileBuckets.get(profileKey) ?? [];
    pList.push(item);
    profileBuckets.set(profileKey, pList);

    const tList = temporalBuckets.get(temporalKey) ?? [];
    tList.push(item);
    temporalBuckets.set(temporalKey, tList);
  }

  const byProfile: Record<string, PairedFlipMetrics> = {};
  for (const key of [...profileBuckets.keys()].sort()) {
    byProfile[key] = computePairedFlipMetrics(profileBuckets.get(key)!);
  }

  const byTemporalSlice: Record<string, PairedFlipMetrics> = {};
  for (const key of [...temporalBuckets.keys()].sort()) {
    byTemporalSlice[key] = computePairedFlipMetrics(temporalBuckets.get(key)!);
  }

  return {
    overall,
    byProfile,
    byTemporalSlice,
    oneLineSummary: formatPairedFlipOneLineSummary(overall, opts),
  };
}
