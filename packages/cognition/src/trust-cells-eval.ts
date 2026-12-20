import type { CapabilityCell, TrustCellEventKind, TrustCellObservedMetrics, TrustCellState } from "../../contracts/src/index.ts";

export const TRUST_CELL_IDLE_DECAY_MS = 7 * 86_400_000;
export const TRUST_CELL_HARD_TTL_MS = 30 * 86_400_000;
export const TRUST_CELL_DEFAULT_REQUIRED = 5;
export const TRUST_CELL_MIN_REQUIRED = 3;
export const TRUST_CELL_MAX_REQUIRED = 20;
export const TRUST_CELL_WINDOW_MS = 3_600_000;

export interface TrustCellTransition {
  readonly nextState: TrustCellState;
  readonly eventKind: TrustCellEventKind;
  readonly revokedReason?: string;
  readonly resetConfirmations?: boolean;
  readonly escalateThreshold?: boolean;
}

export interface TrustCellEvaluation {
  readonly decision: "AUTO_EXECUTE" | "ASK";
  readonly eligible: boolean;
  readonly reason: string;
  readonly detail?: string;
  readonly rollingOpsInWindow?: number;
  readonly transition?: TrustCellTransition;
}

export function computeEscalatedThreshold(currentRequired: number): number {
  return Math.min(TRUST_CELL_MAX_REQUIRED, Math.max(TRUST_CELL_MIN_REQUIRED, currentRequired * 2));
}

export function checkEnvelopeDrift(
  cell: Pick<CapabilityCell, "envelope" | "opsInWindow" | "windowStartMs">,
  metrics: Pick<TrustCellObservedMetrics, "bytesChanged" | "filesCount" | "costUsd">,
  nowMs: number,
): { ok: true; rollingOps: number } | { ok: false; detail: string; rollingOps: number } {
  const rollingOps = (nowMs - cell.windowStartMs >= TRUST_CELL_WINDOW_MS ? 0 : cell.opsInWindow) + 1;
  const e = cell.envelope;
  if (metrics.bytesChanged > e.maxBytesChanged) return { ok: false, rollingOps, detail: `Changed bytes (${metrics.bytesChanged}) exceeded cell limit (${e.maxBytesChanged})` };
  if (metrics.filesCount > e.maxFilesPerAction) return { ok: false, rollingOps, detail: `Files count (${metrics.filesCount}) exceeded cell limit (${e.maxFilesPerAction})` };
  if (metrics.costUsd > e.maxCostUsdPerOp) return { ok: false, rollingOps, detail: `Cost ($${metrics.costUsd}) exceeded cell limit ($${e.maxCostUsdPerOp})` };
  if (rollingOps > e.maxOpsPerHour) return { ok: false, rollingOps, detail: `Hourly ops (${rollingOps}) exceeded cell limit (${e.maxOpsPerHour})` };
  return { ok: true, rollingOps };
}

/** Pure white-box trust amortization evaluator (`F-05.08`, §7 Decision 1 Option A). */
export function evaluateTrustCell(params: {
  effectClass: string;
  cell: CapabilityCell | null;
  currentAuthorityEpoch: number;
  currentMandateFingerprint: string;
  metrics: Pick<TrustCellObservedMetrics, "bytesChanged" | "filesCount" | "costUsd">;
  nowMs: number;
}): TrustCellEvaluation {
  if (params.effectClass !== "pure_read" && params.effectClass !== "reversible") {
    return { decision: "ASK", eligible: false, reason: "ineligible_effect_class" };
  }
  const { cell, nowMs } = params;
  if (!cell) return { decision: "ASK", eligible: true, reason: "learning_new_cell" };
  if (cell.state === "frozen_by_user") return { decision: "ASK", eligible: true, reason: "frozen_by_user" };
  if (cell.authorityEpoch !== params.currentAuthorityEpoch) {
    return {
      decision: "ASK", eligible: true, reason: "epoch_revoked",
      transition: { nextState: "revoked", eventKind: "epoch_revoked", revokedReason: "Authority epoch advanced", resetConfirmations: true, escalateThreshold: true },
    };
  }
  if (cell.mandateFingerprint !== params.currentMandateFingerprint) {
    return {
      decision: "ASK", eligible: true, reason: "mandate_flip_revoked",
      transition: { nextState: "revoked", eventKind: "mandate_flip_revoked", revokedReason: "Space mandates changed", resetConfirmations: true, escalateThreshold: true },
    };
  }
  if (cell.state === "amortized") {
    const expiredHard = cell.expiresAtMs !== null && nowMs > cell.expiresAtMs;
    const expiredIdle = cell.lastUsedAtMs !== null && nowMs - cell.lastUsedAtMs > TRUST_CELL_IDLE_DECAY_MS;
    if (expiredHard || expiredIdle) {
      return { decision: "ASK", eligible: true, reason: "ttl_expired", transition: { nextState: "learning", eventKind: "ttl_expired", resetConfirmations: true } };
    }
  }
  const drift = checkEnvelopeDrift(cell, params.metrics, nowMs);
  if (!drift.ok) {
    return {
      decision: "ASK", eligible: true, reason: "drift_revoked", detail: drift.detail, rollingOpsInWindow: drift.rollingOps,
      transition: { nextState: "revoked", eventKind: "drift_revoked", revokedReason: drift.detail, resetConfirmations: true, escalateThreshold: true },
    };
  }
  if (cell.state === "amortized") {
    return { decision: "AUTO_EXECUTE", eligible: true, reason: "amortized_within_envelope", rollingOpsInWindow: drift.rollingOps };
  }
  return { decision: "ASK", eligible: true, reason: cell.state === "revoked" ? "revoked_requires_relearning" : "learning_in_progress", rollingOpsInWindow: drift.rollingOps };
}
