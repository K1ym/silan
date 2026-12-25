import type {
  ApiConflictError,
  DetachedPublicRunStatus,
  DetachedRunCostState,
  DetachedRunEffectState,
  MonotonicCursor,
  S2ResumeResponse,
  ThreadLedgerEffectAction,
  ThreadLedgerEntry,
  ThreadLedgerPhase,
  ThreadLedgerRuleId,
} from "@silan/contracts";
import type {
  Conflict409Route,
  ReplayLockInfo,
  ReplayLockedReason,
  TerminalRunOutcome,
  ThreadId,
} from "./types.ts";

export const THREAD_ID_SEPARATOR = "::" as const;

export function makeThreadId(spaceId: string, conversationId: string): ThreadId {
  return `${spaceId}${THREAD_ID_SEPARATOR}${conversationId}`;
}

/** Browser-pure recursive freeze ensuring immutable snapshots for React 19 `useSyncExternalStore`. */
export function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== "object") return value;
  if (Object.isFrozen(value)) return value;
  Object.freeze(value);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      deepFreeze(value[i]);
    }
  } else {
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
  }
  return value;
}

/** Browser-pure deep clone for plain JSON-like structures (defensive isolation against caller mutation). */
export function deepClonePlain<T>(value: T): T {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) {
    return value.map((item) => deepClonePlain(item)) as unknown as T;
  }
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value as Record<string, unknown>)) {
    out[key] = deepClonePlain((value as Record<string, unknown>)[key]);
  }
  return out as T;
}

export function dedupeAppend<T>(existing: readonly T[], additions: readonly T[]): T[] {
  if (additions.length === 0) return [...existing];
  const seen = new Set<T>(existing);
  const next = [...existing];
  for (const item of additions) {
    if (!seen.has(item)) {
      seen.add(item);
      next.push(item);
    }
  }
  return next;
}

export function dedupeRules(rules: readonly ThreadLedgerRuleId[]): ThreadLedgerRuleId[] {
  return dedupeAppend([], rules);
}

export function dedupeActions(actions: readonly ThreadLedgerEffectAction[]): ThreadLedgerEffectAction[] {
  const unique = dedupeAppend([], actions).filter((action) => action !== "none");
  return unique.length > 0 ? unique : ["none"];
}

/** Monotonic cost state lattice (`unsettled > estimated > reported > none`), matching daemon `run-status.ts`. */
const COST_STATE_RANK: Readonly<Record<DetachedRunCostState, number>> = {
  none: 0,
  reported: 1,
  estimated: 2,
  unsettled: 3,
};

export function mergeMonotonicCostState(
  current: DetachedRunCostState,
  candidate: DetachedRunCostState | null | undefined,
): DetachedRunCostState {
  if (!candidate) return current;
  return COST_STATE_RANK[candidate] > COST_STATE_RANK[current] ? candidate : current;
}

export function extractSnapshotCursor(meta: {
  readonly snapshotCursor?: MonotonicCursor;
  readonly cursor?: MonotonicCursor;
  readonly streamCursor?: MonotonicCursor;
}): MonotonicCursor | undefined {
  return meta.snapshotCursor ?? meta.cursor ?? meta.streamCursor;
}

export function isActiveStreamingPhase(phase: ThreadLedgerPhase): boolean {
  return phase === "streaming" || phase === "stopping";
}

export function isLiveNonTerminalPhase(phase: ThreadLedgerPhase): boolean {
  return phase === "streaming" || phase === "detached_running" || phase === "stopping";
}

export function isTerminalPhase(phase: ThreadLedgerPhase): boolean {
  return phase === "settled" || phase === "shredded";
}

export function routeConflict409(error: ApiConflictError): Conflict409Route {
  switch (error.code) {
    case "already_settled":
      return "refresh_terminal";
    case "wake_rejected":
      return "invalidate_fiber_card";
    case "stale_run_basis":
      return error.compartmentShredded === true ? "shredded_purge" : "reread_stale_basis";
    case "revision_conflict":
      return "preserve_revision_diff";
    case "idempotency_conflict":
      return "attach_existing_run";
    case "space_archived":
      return "space_archived";
  }
}

export interface ReplaySignalInput {
  readonly phase?: ThreadLedgerPhase;
  readonly runStatus?: DetachedPublicRunStatus | string | null;
  readonly attemptStatus?: string | null;
  readonly stopReason?: string | null;
  readonly replayForbidden?: boolean;
  readonly effectState?: DetachedRunEffectState | string | null;
  readonly unknownEffectIds?: readonly string[];
  readonly hasAmbiguousBatch?: boolean;
  readonly tombstoned?: boolean;
}

export function hasHardReplayLockSignal(input: ReplaySignalInput): boolean {
  if (input.replayForbidden === true) return true;
  if (input.runStatus === "interrupted" || input.runStatus === "failed_dirty") return true;
  if (input.attemptStatus === "interrupted" || input.attemptStatus === "failed_dirty") return true;
  if (input.stopReason === "daemon_restart" || input.stopReason === "daemon_shutdown") return true;
  if (
    input.effectState === "outcome_unknown" ||
    input.effectState === "OutcomeUnknown" ||
    input.effectState === "dispatched" ||
    input.effectState === "Dispatched" ||
    input.effectState === "compensation_incomplete"
  ) {
    return true;
  }
  if ((input.unknownEffectIds?.length ?? 0) > 0) return true;
  if (input.hasAmbiguousBatch === true) return true;
  return false;
}

/**
 * Rule 9 single source of truth:
 * computes deterministic `canReplay` and `replayLockedReason` for every ledger entry.
 */
export function resolveReplayLock(input: ReplaySignalInput): ReplayLockInfo {
  if (input.tombstoned === true || input.phase === "shredded") {
    return { canReplay: false, replayLockedReason: "compartment_shredded" };
  }
  if (
    input.effectState === "outcome_unknown" ||
    input.effectState === "OutcomeUnknown" ||
    input.effectState === "dispatched" ||
    input.effectState === "Dispatched" ||
    (input.unknownEffectIds?.length ?? 0) > 0 ||
    input.hasAmbiguousBatch === true
  ) {
    return { canReplay: false, replayLockedReason: "outcome_unknown" };
  }
  if (input.effectState === "compensation_incomplete") {
    return { canReplay: false, replayLockedReason: "compensation_incomplete" };
  }
  if (input.stopReason === "daemon_restart") {
    return { canReplay: false, replayLockedReason: "interrupted_daemon_restart" };
  }
  if (input.stopReason === "daemon_shutdown") {
    return { canReplay: false, replayLockedReason: "interrupted_daemon_shutdown" };
  }
  if (input.runStatus === "failed_dirty" || input.attemptStatus === "failed_dirty") {
    return { canReplay: false, replayLockedReason: "failed_dirty" };
  }
  if (input.runStatus === "interrupted" || input.attemptStatus === "interrupted") {
    return { canReplay: false, replayLockedReason: "interrupted_run" };
  }
  if (input.replayForbidden === true) {
    return { canReplay: false, replayLockedReason: "replay_forbidden_by_server" };
  }
  if (
    input.phase === "streaming" ||
    input.phase === "detached_running" ||
    input.phase === "stopping" ||
    input.phase === "suspended"
  ) {
    return { canReplay: false, replayLockedReason: "run_in_progress" };
  }
  return { canReplay: true, replayLockedReason: null };
}

/**
 * Rule 9 honest terminal outcome projection:
 * NEVER collapses interrupted, failed_dirty, OutcomeUnknown, stopped, revoked, rejected,
 * rolled_back, compensation_incomplete, or partial continuation into `"completed"`.
 */
export function resolveHonestTerminalOutcome(params: {
  readonly runStatus?: DetachedPublicRunStatus | string | null;
  readonly stopReason?: string | null;
  readonly effectState?: DetachedRunEffectState | string | null;
  readonly unknownEffectIds?: readonly string[];
  readonly replayForbidden?: boolean;
  readonly resumeStatus?: S2ResumeResponse["status"] | null;
  readonly continuationCompleted?: boolean;
  readonly continuationError?: string;
}): TerminalRunOutcome | null {
  if (
    params.effectState === "outcome_unknown" ||
    params.effectState === "OutcomeUnknown" ||
    params.effectState === "dispatched" ||
    params.effectState === "Dispatched" ||
    (params.unknownEffectIds?.length ?? 0) > 0
  ) {
    return "outcome_unknown";
  }
  if (params.effectState === "compensation_incomplete" || params.resumeStatus === "compensation_incomplete") {
    return "compensation_incomplete";
  }
  if (params.resumeStatus === "rejected") return "rejected";
  if (params.resumeStatus === "rolled_back") return "rolled_back";
  if (params.runStatus === "interrupted" || params.stopReason === "daemon_restart" || params.stopReason === "daemon_shutdown") {
    return "interrupted";
  }
  if (params.runStatus === "failed_dirty") return "failed_dirty";
  if (params.runStatus === "failed_clean") return "failed_clean";
  if (params.runStatus === "revoked" || params.stopReason === "authority_revoked" || params.stopReason === "authority_flipped") {
    return "revoked";
  }
  if (params.runStatus === "stopped" || params.stopReason === "user_stop") return "stopped";
  if (params.continuationError !== undefined && params.continuationError.length > 0) {
    return "continuation_incomplete";
  }
  if (params.continuationCompleted === false) {
    return "continuation_incomplete";
  }
  // B4: Normal completed runs with dispatched effects legitimately carry `replayForbidden: true`
  // (`apps/daemon/src/s2/run-status.ts:414-421`). Preserve `"completed"` while keeping `canReplay: false`.
  if (params.runStatus === "completed") return "completed";
  if (params.replayForbidden === true) {
    return "outcome_unknown";
  }
  return null;
}

export function isNonNullString(v: unknown): v is string {
  return typeof v === "string" && v.trim().length > 0;
}

export function findEntryIndex(
  entries: readonly ThreadLedgerEntry[],
  match: { readonly entryId?: string | null; readonly runId?: string | null; readonly turnId?: string | null; readonly fiberId?: string | null },
): number {
  if (match.entryId) {
    const idx = entries.findIndex((e) => e.entryId === match.entryId);
    if (idx !== -1) return idx;
  }
  if (match.fiberId) {
    const idx = entries.findIndex((e) => e.suspendedFiberId === match.fiberId);
    if (idx !== -1) return idx;
  }
  if (match.runId) {
    const idx = entries.findIndex((e) => e.runId === match.runId);
    if (idx !== -1) return idx;
  }
  if (match.turnId) {
    const idx = entries.findIndex((e) => e.turnId === match.turnId);
    if (idx !== -1) return idx;
  }
  return -1;
}

export function mapPublicRunStatusToPhase(
  runStatus: DetachedPublicRunStatus | string | undefined,
  observerConnected: boolean,
): ThreadLedgerPhase | null {
  switch (runStatus) {
    case "running":
      return observerConnected ? "streaming" : "detached_running";
    case "suspended":
      return "suspended";
    case "completed":
    case "stopped":
    case "revoked":
    case "interrupted":
    case "failed_clean":
    case "failed_dirty":
      return "settled";
    default:
      return null;
  }
}

export function asReplayLockedReason(reason: ReplayLockedReason | null): ReplayLockedReason {
  return reason ?? "replay_forbidden_by_server";
}
