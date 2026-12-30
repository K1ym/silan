import type { S2SoftHarnessPolicy } from "../../../../packages/contracts/src/index.ts";
import {
  DEFAULT_CONTEXT_WINDOW,
  resolveRunModelProfile,
  resolveProactiveCompactionContextWindow,
  resolveWorkingContextTargetTokens,
  type ModelCalibrationSnapshot,
  type ModelPort,
  type ResolvedModelProfile,
  type ResolvedWorkingContext,
  type WorkingContextEvidenceKind,
} from "../../../../packages/ports/src/model/index.ts";

const MIN_CONTEXT_WINDOW_TOKENS = 1_000;
const MAX_CONTEXT_WINDOW_TOKENS = 10_000_000;

function normalizeRequestedWindow(raw: number | undefined): number | undefined {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return undefined;
  const n = Math.floor(raw);
  if (n < MIN_CONTEXT_WINDOW_TOKENS) return undefined;
  return Math.min(MAX_CONTEXT_WINDOW_TOKENS, n);
}

export interface ResolveTurnContextBudgetsParams {
  readonly modelPort: Pick<ModelPort, "resolveModelProfile">;
  readonly provider?: string | null;
  readonly modelId?: string | null;
  /** Explicit caller-supplied request cap (`body.contextWindowTokens`), `undefined` when omitted. */
  readonly requestedContextWindowTokens?: number;
  readonly policy?: S2SoftHarnessPolicy;
}

export interface TurnContextBudgets {
  readonly modelProfile: ResolvedModelProfile | null;
  /** Effective hard context ceiling (never exceeds resolved model hard window; honors smaller explicit request cap). */
  readonly hardContextWindow: number;
  readonly hardContextWindowKnown: boolean;
  readonly workingContext: ResolvedWorkingContext | null;
  readonly workingContextEvidenceKind?: WorkingContextEvidenceKind;
  /** Exact-model runtime calibration snapshot when available (zero secrets). */
  readonly calibration?: ModelCalibrationSnapshot;
  /** Calibrated multiplier for heuristic token estimation (1.0 when uncalibrated). */
  readonly tokenScaleFactor: number;
  /** Direct soft-compaction target when backed by override/measured/pricing-tier/calibrated evidence or unknown fallback (`undefined` when policy ratio applies once to `hardContextWindow`). */
  readonly workingContextTargetTokens?: number;
  /** Single-source window for proactive compaction & Step-0 prior-history (no double-discounting). */
  readonly proactiveCompactionContextWindow: number;
  /** Window passed to `memoryStore.assembleL0/L1` (aligned with resolved model profile & smaller explicit request cap). */
  readonly memoryWindowTokens: number;
  /** Preserved whenever caller explicitly supplied `requestedContextWindowTokens` (so larger failover candidates still honor the request cap while smaller candidates clamp down in S2). */
  readonly s2ContextWindowOverride?: number;
  readonly requestCapApplied: boolean;
}

/**
 * Single source of truth for Space turns, Bot direct turns, and S2 resume live-context assembly:
 * - Resolves exact `(provider, modelId)` profile via `modelPort.resolveModelProfile`.
 * - Respects an explicitly supplied smaller `requestedContextWindowTokens` without ever exceeding the model's real hard window
 *   and without treating omitted legacy defaults (`128_000`) as an explicit user cap.
 * - Aligns L0/L1 memory assembly, prior-history budgeting, and S2 proactive compaction without double-discounting conservative ratios.
 * - Remains 100% offline/local-safe (falls back cleanly to `requestedContextWindowTokens ?? DEFAULT_CONTEXT_WINDOW` when no model is configured).
 */
export function resolveTurnContextBudgets(
  params: ResolveTurnContextBudgetsParams,
): TurnContextBudgets {
  const cleanProvider = params.provider?.trim() || undefined;
  const cleanModelId = params.modelId?.trim() || undefined;
  const reqCap = normalizeRequestedWindow(params.requestedContextWindowTokens);

  let modelProfile: ResolvedModelProfile | null = null;
  if (cleanModelId) {
    try {
      modelProfile = params.modelPort.resolveModelProfile(cleanProvider, cleanModelId);
    } catch {
      modelProfile = null;
    }
  }

  if (!modelProfile) {
    const windowTokens = reqCap ?? DEFAULT_CONTEXT_WINDOW;
    return {
      modelProfile: null,
      hardContextWindow: windowTokens,
      hardContextWindowKnown: false,
      workingContext: null,
      tokenScaleFactor: 1,
      proactiveCompactionContextWindow: windowTokens,
      memoryWindowTokens: windowTokens,
      ...(reqCap !== undefined ? { s2ContextWindowOverride: reqCap } : {}),
      requestCapApplied: reqCap !== undefined,
    };
  }

  const modelHardWindow = Math.max(
    MIN_CONTEXT_WINDOW_TOKENS,
    Math.min(MAX_CONTEXT_WINDOW_TOKENS, Math.floor(modelProfile.contextWindow)),
  );
  const requestCapApplied = reqCap !== undefined && reqCap < modelHardWindow;
  const hardContextWindow = requestCapApplied ? reqCap : modelHardWindow;
  // A caller request cap constrains budget monotonically and NEVER proves an unknown model's true capacity.
  const hardContextWindowKnown = modelProfile.contextWindowKnown;

  const { workingContext } = resolveRunModelProfile(modelProfile, {
    requestCap: hardContextWindow,
    softRatio: params.policy?.compaction.softCompactionRatio,
  });

  // Default to hysteresis-aware (`softCompactionRatio` present) when caller omits policy so conservative fallback is never double-discounted.
  const policyHasSoftRatio = params.policy ? params.policy.compaction.softCompactionRatio !== undefined : true;
  const workingContextTargetTokens = resolveWorkingContextTargetTokens({
    hardContextWindow,
    contextWindowKnown: hardContextWindowKnown,
    workingContext,
  });
  const proactiveCompactionContextWindow = resolveProactiveCompactionContextWindow({
    hardContextWindow,
    contextWindowKnown: hardContextWindowKnown,
    workingContext,
    policyHasSoftRatio,
  });
  const memoryWindowTokens = Math.max(
    MIN_CONTEXT_WINDOW_TOKENS,
    Math.min(hardContextWindow, proactiveCompactionContextWindow),
  );

  const tokenScaleFactor = modelProfile.calibration?.tokenScaleFactor ?? 1;

  return {
    modelProfile,
    hardContextWindow,
    hardContextWindowKnown,
    workingContext,
    workingContextEvidenceKind: workingContext.evidenceKind,
    ...(modelProfile.calibration ? { calibration: modelProfile.calibration } : {}),
    tokenScaleFactor,
    ...(workingContextTargetTokens !== undefined ? { workingContextTargetTokens } : {}),
    proactiveCompactionContextWindow,
    memoryWindowTokens,
    ...(reqCap !== undefined ? { s2ContextWindowOverride: reqCap } : {}),
    requestCapApplied,
  };
}
