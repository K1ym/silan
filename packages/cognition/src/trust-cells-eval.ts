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
  if (metrics.bytesChanged > e.maxBytesChanged) {
    return {
      ok: false,
      rollingOps,
      detail: `本次改动体积（${metrics.bytesChanged} B）超出单次自动放行限额（${e.maxBytesChanged} B），已转为需手动确认`,
    };
  }
  if (metrics.filesCount > e.maxFilesPerAction) {
    return {
      ok: false,
      rollingOps,
      detail: `本次涉及 ${metrics.filesCount} 个文件，超出单次自动放行限额（${e.maxFilesPerAction} 个文件），已转为需手动确认`,
    };
  }
  if (metrics.costUsd > e.maxCostUsdPerOp) {
    return {
      ok: false,
      rollingOps,
      detail: `本次操作开销（$${metrics.costUsd}）超出单次自动放行限额（$${e.maxCostUsdPerOp}），已转为需手动确认`,
    };
  }
  if (rollingOps > e.maxOpsPerHour) {
    return {
      ok: false,
      rollingOps,
      detail: `本小时操作次数（${rollingOps} 次）超出自动放行限额（${e.maxOpsPerHour} 次/小时），已转为需手动确认`,
    };
  }
  return { ok: true, rollingOps };
}

/** Normalizes legacy English or machine-code trust/grant reasons into human-friendly plain Chinese. */
export function translateTrustReasonToPlainChinese(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const filesMatch = /^Files count \((\d+)\) exceeded cell limit \((\d+)\)$/i.exec(trimmed);
  if (filesMatch) {
    return `本次涉及 ${filesMatch[1]} 个文件，超出单次自动放行限额（${filesMatch[2]} 个文件），已转为需手动确认`;
  }
  const bytesMatch = /^Changed bytes \((\d+)\) exceeded cell limit \((\d+)\)$/i.exec(trimmed);
  if (bytesMatch) {
    return `本次改动体积（${bytesMatch[1]} B）超出单次自动放行限额（${bytesMatch[2]} B），已转为需手动确认`;
  }
  const costMatch = /^Cost \(\$([^)]+)\) exceeded cell limit \(\$([^)]+)\)$/i.exec(trimmed);
  if (costMatch) {
    return `本次操作开销（$${costMatch[1]}）超出单次自动放行限额（$${costMatch[2]}），已转为需手动确认`;
  }
  const opsMatch = /^Hourly ops \((\d+)\) exceeded cell limit \((\d+)\)$/i.exec(trimmed);
  if (opsMatch) {
    return `本小时操作次数（${opsMatch[1]} 次）超出自动放行限额（${opsMatch[2]} 次/小时），已转为需手动确认`;
  }

  switch (trimmed) {
    case "Authority epoch advanced":
    case "authority_epoch_advanced":
      return "空间权限基线已更新，需重新累计确认";
    case "Space mandates changed":
    case "mandate_changed":
    case "mandate_flipped":
      return "空间指令与约束已变更，需重新累计确认";
    case "Human undid amortized file action":
      return "你撤回了自动执行的改动，已暂停自动放行";
    case "Human cancelled staged effect":
    case "Human cancelled staged file effect":
      return "你取消了待确认的改动，已暂停自动放行";
    case "Frozen by user":
      return "已由你手动冻结";
    case "Revoked by user":
    case "User rejected":
    case "user_revoked":
      return "已由你手动撤销";
    case "mount_removed":
      return "关联的本地目录已移除，授权自动结束";
    case "authorization_mode_rollback":
      return "授权模式已切回单次确认，持续托付自动结束";
    default:
      return trimmed;
  }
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
      transition: { nextState: "revoked", eventKind: "epoch_revoked", revokedReason: "空间权限基线已更新，需重新累计确认", resetConfirmations: true, escalateThreshold: true },
    };
  }
  if (cell.mandateFingerprint !== params.currentMandateFingerprint) {
    return {
      decision: "ASK", eligible: true, reason: "mandate_flip_revoked",
      transition: { nextState: "revoked", eventKind: "mandate_flip_revoked", revokedReason: "空间指令与约束已变更，需重新累计确认", resetConfirmations: true, escalateThreshold: true },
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
