import type {
  BotCapPreset,
  ExecutorAttemptStatus,
  FailoverCandidate,
  FailoverReason,
  SpaceCapabilities,
} from "../../../contracts/src/index.ts";
import { BudgetExceededError } from "../model/spend-tracker.ts";

export interface FailoverClassification {
  readonly eligible: boolean;
  readonly reason?: FailoverReason;
  readonly blockedBy?: string;
}

const NON_FAILOVER_PATTERNS: ReadonlyArray<[RegExp, string]> = [
  [/PreSendSecretBlocked|SecretLeakBlocked/i, "secret_blocked"],
  [/StaleRunBasis|authority_epoch/i, "stale_run_basis"],
  [/CompartmentShredded|410/i, "compartment_shredded"],
  [/CapCeilingDenied|SovereignGateDenied|SpaceRequiredForEffectClass/i, "capability_denied"],
  [/BudgetExceededError|budget_exhausted/i, "user_budget_exceeded"],
  [/OutcomeUnknown/i, "outcome_unknown"],
  [/ExecutorAborted|AbortError|aborted/i, "aborted"],
  [/SpaceArchived|BotArchived/i, "archived"],
  [/HardSandboxUnavailable/i, "sandbox_unavailable"],
];

/**
 * Classifies an executor error for safe-checkpoint failover (`<= 120 LOC`).
 * Strict fail-closed on security/authority/budget/dirty-effect errors (ZERO failover).
 */
export function classifyExecutorFailoverError(err: unknown): FailoverClassification {
  if (err instanceof BudgetExceededError) {
    return { eligible: false, blockedBy: "user_budget_exceeded" };
  }
  const msg = err instanceof Error ? err.message : String(err ?? "");
  for (const [rx, blockedBy] of NON_FAILOVER_PATTERNS) {
    if (rx.test(msg)) return { eligible: false, blockedBy };
  }
  if (/\b429\b|rate[_ -]?limit|too many requests/i.test(msg)) {
    return { eligible: true, reason: "rate_limited" };
  }
  if (/\b402\b|quota[_ -]?exhausted|insufficient[_ -]?quota|billing[_ -]?hard[_ -]?limit/i.test(msg)) {
    return { eligible: true, reason: "quota_exhausted" };
  }
  if (/\b502\b|\b503\b|\b504\b|\b529\b|bad[_ -]?gateway|gateway[_ -]?timeout|overloaded|service[_ -]?unavailable/i.test(msg)) {
    return { eligible: true, reason: "overloaded" };
  }
  if (/auth[_ -]?expired|token[_ -]?expired|oauth[_ -]?expired/i.test(msg)) {
    return { eligible: true, reason: "auth_expired" };
  }
  if (/ENOENT|SpawnFailed|binary[_ -]?unavailable|Unavailable|not found/i.test(msg)) {
    return { eligible: true, reason: "binary_unavailable" };
  }
  return { eligible: false, blockedBy: "unclassified_error" };
}

/**
 * Computes the authorized fallback provider set across all 3 execution contexts (default-deny `[]`):
 * 1. Brain-only Space turn (`spaceId != null && botId == null`): `space.allowedFallbackProviders` + `currentProvider`
 * 2. Mounted Bot in Space (`spaceId != null && botId != null`): `intersect(space, attenuatedBotCap)` + `currentProvider`
 * 3. Bot Home 1v1 (`spaceId == null && botId != null`): `botCap.allowedFallbackProviders` + `currentProvider`
 */
export function resolveAllowedFallbackProviders(params: {
  spaceId: string | null;
  botId: string | null;
  currentProvider: string;
  spaceCapabilities?: SpaceCapabilities | null;
  attenuatedBotCap?: BotCapPreset | null;
}): Set<string> {
  const allowed = new Set<string>([params.currentProvider]);
  const spaceList = params.spaceCapabilities?.allowedFallbackProviders ?? [];
  const botList = params.attenuatedBotCap?.allowedFallbackProviders ?? [];
  if (params.spaceId !== null && params.botId === null) {
    for (const p of spaceList) allowed.add(p);
  } else if (params.spaceId !== null && params.botId !== null) {
    const botSet = new Set(botList);
    for (const p of spaceList) {
      if (botSet.has(p)) allowed.add(p);
    }
  } else if (params.spaceId === null && params.botId !== null) {
    for (const p of botList) allowed.add(p);
  }
  return allowed;
}

export interface SafeCheckpointFailoverDecision {
  readonly allowed: boolean;
  readonly reason?: FailoverReason;
  readonly deniedReason?: string;
}

/**
 * Evaluates ALL 4 mandatory safety gates before permitting execution failover (`Plan §4.1`).
 */
export function evaluateSafeCheckpointFailover(params: {
  err: unknown;
  validateBasis: () => { ok: true } | { ok: false; reason: string };
  attemptStatus: ExecutorAttemptStatus;
  dispatchedEffectIds: readonly string[];
  allowedProviders: ReadonlySet<string>;
  nextCandidate: FailoverCandidate | null;
  hasTargetAdapter: boolean;
}): SafeCheckpointFailoverDecision {
  const basis = params.validateBasis();
  if (!basis.ok) return { allowed: false, deniedReason: `basis_invalid:${basis.reason}` };
  if (params.attemptStatus === "failed_dirty" || params.dispatchedEffectIds.length > 0) {
    return { allowed: false, deniedReason: "dirty_attempt_or_dispatched_effects" };
  }
  const classified = classifyExecutorFailoverError(params.err);
  if (!classified.eligible || !classified.reason) {
    return { allowed: false, deniedReason: classified.blockedBy ?? "error_not_failover_eligible" };
  }
  if (!params.nextCandidate || !params.hasTargetAdapter) {
    return { allowed: false, deniedReason: "no_fallback_candidate" };
  }
  if (!params.allowedProviders.has(params.nextCandidate.provider)) {
    return { allowed: false, deniedReason: `fallback_provider_not_authorized:${params.nextCandidate.provider}` };
  }
  return { allowed: true, reason: classified.reason };
}
