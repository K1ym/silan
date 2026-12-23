/**
 * Pure A1 S2 resume receipt & error interpreter (zero DOM/React/IO).
 * Strictly separates:
 * 1) What action actually happened (`committed` / `confirmed` / `dispatched` / `rejected` / `rolled_back` / `compensation_incomplete` / `still_staged` / `wake_rejected`)
 * 2) What happened to continuation (`suspended_again` > `failed` > `legacy_unsupported` > `legacy_unknown` > `not_requested` > `no_reply` / `reply_received`)
 * 3) Honest note delivery (`not_forwarded` / `recorded_for_rejection_only` / `forwarded_to_rejection_continuation`)
 * 4) Error classification distinguishing 409 `wake_rejected`, 409 `already_settled`, 409 other conflicts, and 410 `shredded`.
 * Never claims overall task completion from a reply or action alone.
 */

import type { DetachedRunStatusView } from "../api/silanWebLiveTypes.ts";
import {
  WORKSPACE_GRANT_MAX_FINITE_EXPIRES_AT_MS,
  type BatchCoEditManifest,
  type S2FiberResumeOutcome,
  type S2FiberResumeSuccessOutcome,
  type S2WakeRejectedOutcome,
  type WorkspaceGrantOutcome,
  type WorkspaceGrantRevokeOutcome,
  type WorkspaceGrantTerm,
} from "./v05Contracts.ts";
export {
  classifyS2BatchQueryError,
  classifyS2ResumeError,
  hasAmbiguousBatchOutcome,
  type S2BatchQueryErrorInfo,
  type S2BatchQueryErrorKind,
  type S2ResumeErrorInfo,
  type S2ResumeErrorKind,
} from "./s2ResumeError.ts";

export type S2ActionKind =
  | "batch_committed"
  | "confirmed"
  | "dispatched"
  | "rejected"
  | "rolled_back"
  | "compensation_incomplete"
  | "still_staged"
  | "outcome_unknown"
  | "wake_rejected";

export type S2ContinuationKind =
  | "not_applicable"
  | "running_detached"
  | "suspended_again"
  | "failed"
  | "legacy_unsupported"
  | "legacy_unknown"
  | "not_requested"
  | "reply_received"
  | "no_reply";

export type S2NoteDeliveryStatus =
  | "none"
  | "not_forwarded"
  | "recorded_for_rejection_only"
  | "forwarded_to_rejection_continuation";

export type S2GrantReceiptKind =
  | "not_requested"
  | "once_only"
  | "created"
  | "failed"
  | "missing_outcome"
  | "revoked"
  | "already_revoked"
  | "revoke_failed"
  | "revoke_missing_outcome";

export interface S2GrantReceipt {
  kind: S2GrantReceiptKind;
  label: string | null;
  shortLabel: string | null;
  detail: string | null;
  grantId: string | null;
  grantVersion: number | null;
  term: WorkspaceGrantTerm | null;
  canonicalMountRoot?: string | null;
  isProblem: boolean;
}

export interface S2ActionReceipt {
  kind: S2ActionKind;
  rawStatus: S2FiberResumeOutcome["status"];
  label: string;
  detail: string | null;
  nextBatchStatus: BatchCoEditManifest["status"] | null;
  canUndoBatch: boolean;
  isNegativeOrFailed: boolean;
  requiresManualFileCheck: boolean;
  batchId: string | null;
  fiberId: string | null;
  wakeRejected: S2WakeRejectedOutcome | null;
}

export interface S2ContinuationReceipt {
  kind: S2ContinuationKind;
  label: string | null;
  shortLabel: string | null;
  detail: string | null;
  requestedContinueRun: boolean | null;
  legacyFallback: boolean;
  detachedRunId?: string | null;
  detachedAttemptId?: string | null;
  nextSuspendedFiberId: string | null;
  nextBatchIds: string[];
  replyText: string | null;
  replyExcerpt: string | null;
  budgetExhausted: boolean;
  zeroRemainingFuel: boolean;
}

export interface S2ResumeReceiptContext {
  approved?: boolean;
  note?: string;
  requestedContinueRun?: boolean;
  /** `true` when user requested standing grant; `false` when user explicitly declined grant on a C1 card (`只做这一次`). */
  requestedGrantDecision?: boolean;
  /** Explicit grant decision mode (`"entrust"` for C1/C2, `"revoke"` for C3). */
  requestedGrantDecisionMode?: "entrust" | "revoke";
  legacyFallback?: boolean;
}

export interface S2ResumeReceipt {
  action: S2ActionReceipt;
  grant: S2GrantReceipt;
  continuation: S2ContinuationReceipt;
  noteStatus: S2NoteDeliveryStatus;
  noteNotice: string | null;
  /** Always false: a resume receipt alone never proves the whole task is complete. */
  declaresOverallComplete: false;
  combinedText: string;
  toast: string;
  failureNotice: string | null;
  infoNotice: string | null;
  timelineSettledStatus: "completed" | "rejected" | "failed";
  timelineBadgeStatus: "running" | "suspended" | "paused" | "rejected" | "failed";
}

function cleanText(raw?: string | null): string {
  return typeof raw === "string" ? raw.trim() : "";
}

function summarizeReply(reply: string, maxLen = 140): string {
  const singleLine = reply.replace(/\s+/g, " ").trim();
  return singleLine.length <= maxLen ? singleLine : `${singleLine.slice(0, maxLen - 1)}…`;
}

function extractNextSuspendedFiberId(res: S2FiberResumeSuccessOutcome): string | null {
  const direct = cleanText(res.suspendedFiberId);
  if (direct) return direct;
  const fromTrace = cleanText(res.s2Trace?.suspendedFiberId);
  return fromTrace || null;
}

function buildActionReceipt(res: S2FiberResumeOutcome): S2ActionReceipt {
  if (res.status === "wake_rejected") {
    const detail = `状态：${res.wakeState}${res.reason ? `，${res.reason}` : ""}`;
    return {
      kind: "wake_rejected", rawStatus: res.status, label: "该确认点已失效或已被处理", detail,
      nextBatchStatus: null, canUndoBatch: false, isNegativeOrFailed: true, requiresManualFileCheck: false,
      batchId: null, fiberId: res.fiberId, wakeRejected: res,
    };
  }
  if (res.status === "committed") {
    return {
      kind: "batch_committed", rawStatus: res.status, label: "本轮批量改动已应用", detail: null,
      nextBatchStatus: "committed", canUndoBatch: true, isNegativeOrFailed: false, requiresManualFileCheck: false,
      batchId: res.batchId, fiberId: res.fiberId, wakeRejected: null,
    };
  }
  if (res.status === "confirmed") {
    return {
      kind: "confirmed", rawStatus: res.status, label: "已确认本次请求", detail: null,
      nextBatchStatus: null, canUndoBatch: false, isNegativeOrFailed: false, requiresManualFileCheck: false,
      batchId: null, fiberId: res.fiberId, wakeRejected: null,
    };
  }
  if (res.status === "dispatched") {
    const target = cleanText(res.toolName) || cleanText(res.connectorId);
    const effectState = cleanText(res.effectState);
    if (effectState === "OutcomeUnknown" || effectState === "Dispatched") {
      const label =
        effectState === "OutcomeUnknown"
          ? "外部工具结果未知（未核实，禁止自动重试）"
          : "外部工具已派发但结果未核实（禁止自动重试）";
      const detail = `${target ? `${target}：` : ""}调用已发出但未收到外部最终确认，请先核对外部系统状态，系统不会自动重放`;
      return {
        kind: "dispatched", rawStatus: res.status, label, detail,
        nextBatchStatus: null, canUndoBatch: false, isNegativeOrFailed: true, requiresManualFileCheck: true,
        batchId: null, fiberId: res.fiberId, wakeRejected: null,
      };
    }
    const detail = target ? `${target} 已派发，外部结果需另行核对` : "外部结果需另行核对";
    return {
      kind: "dispatched", rawStatus: res.status, label: "已派发外部工具调用", detail,
      nextBatchStatus: null, canUndoBatch: false, isNegativeOrFailed: false, requiresManualFileCheck: false,
      batchId: null, fiberId: res.fiberId, wakeRejected: null,
    };
  }
  if (res.status === "rejected") {
    const isMcp = res.kind === "mcp_effect";
    return {
      kind: "rejected", rawStatus: res.status, label: isMcp ? "已拒绝外部工具调用" : "已拒绝本轮改动", detail: null,
      nextBatchStatus: isMcp ? null : "rejected", canUndoBatch: false, isNegativeOrFailed: true, requiresManualFileCheck: false,
      batchId: res.batchId ?? null, fiberId: res.fiberId, wakeRejected: null,
    };
  }
  if (res.status === "rolled_back") {
    const detail = cleanText(res.error) || null;
    return {
      kind: "rolled_back", rawStatus: res.status, label: "执行回滚，未提交改动", detail,
      nextBatchStatus: "rolled_back", canUndoBatch: false, isNegativeOrFailed: true, requiresManualFileCheck: false,
      batchId: res.batchId, fiberId: res.fiberId, wakeRejected: null,
    };
  }
  if (res.status === "compensation_incomplete") {
    const detail = cleanText(res.error) || null;
    return {
      kind: "compensation_incomplete", rawStatus: res.status, label: "补偿未完成，请核查文件状态", detail,
      nextBatchStatus: "compensation_incomplete", canUndoBatch: false, isNegativeOrFailed: true, requiresManualFileCheck: true,
      batchId: res.batchId, fiberId: res.fiberId, wakeRejected: null,
    };
  }
  if (res.status === "suspended") {
    return {
      kind: "still_staged", rawStatus: res.status, label: "仍处于等待确认状态", detail: cleanText(res.error) || null,
      nextBatchStatus: "staged", canUndoBatch: false, isNegativeOrFailed: false, requiresManualFileCheck: false,
      batchId: res.batchId, fiberId: res.fiberId, wakeRejected: null,
    };
  }
  const unknownRes = res as { status?: string; batchId?: string | null; fiberId?: string | null; error?: string };
  return {
    kind: "outcome_unknown",
    rawStatus: res.status,
    label: "操作结果未知，请先核对原件与最新状态",
    detail: cleanText(unknownRes.error) || "服务端返回了未识别的状态，系统不会自动重放",
    nextBatchStatus: null,
    canUndoBatch: false,
    isNegativeOrFailed: true,
    requiresManualFileCheck: true,
    batchId: typeof unknownRes.batchId === "string" ? unknownRes.batchId : null,
    fiberId: typeof unknownRes.fiberId === "string" ? unknownRes.fiberId : null,
    wakeRejected: null,
  };
}

function buildContinuationReceipt(
  res: S2FiberResumeOutcome,
  action: S2ActionReceipt,
  ctx: S2ResumeReceiptContext,
): S2ContinuationReceipt {
  const requested = ctx.requestedContinueRun ?? null;
  const legacyFallback = ctx.legacyFallback === true;
  const base: S2ContinuationReceipt = {
    kind: "not_applicable", label: null, shortLabel: null, detail: null,
    requestedContinueRun: requested, legacyFallback,
    detachedRunId: null, detachedAttemptId: null,
    nextSuspendedFiberId: null, nextBatchIds: [], replyText: null, replyExcerpt: null,
    budgetExhausted: false, zeroRemainingFuel: false,
  };
  if (res.status === "wake_rejected" || action.kind === "still_staged" || action.kind === "outcome_unknown") return base;

  const nextSuspendedFiberId = extractNextSuspendedFiberId(res);
  const nextBatchIds = Array.isArray(res.batchIds) ? res.batchIds.filter((x): x is string => typeof x === "string" && x.length > 0) : [];
  const replyText = cleanText(res.replyText) || null;
  const replyExcerpt = replyText ? summarizeReply(replyText) : null;
  const zeroRemainingFuel = res.s2Trace !== undefined && res.s2Trace.remainingFuel <= 0;

  // Priority 1: New pause point always wins over continuationCompleted === true.
  if (nextSuspendedFiberId) {
    return {
      ...base, kind: "suspended_again", nextSuspendedFiberId, nextBatchIds, replyText, replyExcerpt, zeroRemainingFuel,
      label: "后续执行再次暂停，请优先处理新的待确认项",
      shortLabel: "后续再次暂停，请处理新确认项",
    };
  }

  // Priority 2: Explicit continuation failure (including budget exhaustion).
  const contErr = cleanText(res.continuationError) || null;
  if (res.continuationCompleted === false || contErr !== null) {
    const budgetExhausted = Boolean(contErr && /BudgetExceeded|budget\s+exhausted/i.test(contErr));
    return {
      ...base, kind: "failed", detail: contErr, nextBatchIds, replyText, replyExcerpt, budgetExhausted, zeroRemainingFuel,
      label: budgetExhausted
        ? `后续执行因预算耗尽已停止，任务未完成${contErr ? `（${contErr}）` : ""}`
        : `后续执行失败，任务未完成${contErr ? `（${contErr}）` : ""}`,
      shortLabel: budgetExhausted ? "后续因预算耗尽已停止" : "后续执行失败，任务未完成",
    };
  }

  // Priority 2.5: Accepted detached continuation (HTTP 202 `continuationDetached: true`) — never claims completion.
  if (res.continuationDetached === true && !action.isNegativeOrFailed) {
    const detachedRunId = cleanText(res.continuationRunId) || null;
    const detachedAttemptId = cleanText(res.continuationAttemptId) || null;
    return {
      ...base,
      kind: "running_detached",
      detachedRunId,
      detachedAttemptId,
      label: "后续任务已在后台继续执行（离开页面不会停止，系统将在状态变化时同步真实结果）",
      shortLabel: "后台继续执行中",
    };
  }

  // Priority 3: Legacy fallback when user requested continueRun on an old strict daemon.
  if (legacyFallback && requested === true) {
    return {
      ...base, kind: "legacy_unsupported",
      label: "旧版服务不支持自动续跑，后续任务未继续",
      shortLabel: "旧版服务不支持自动续跑",
    };
  }

  // Priority 4: Explicit continuationCompleted === true without a new pause point.
  if (res.continuationCompleted === true) {
    if (!replyText) {
      return {
        ...base, kind: "no_reply", nextBatchIds, zeroRemainingFuel,
        label: "续跑已结束但未返回答复，不能判定整件事完成，请核对原件",
        shortLabel: "续跑无答复，请核对原件",
      };
    }
    const fuelHint = zeroRemainingFuel ? "（剩余步数已用尽）" : "";
    return {
      ...base, kind: "reply_received", nextBatchIds, replyText, replyExcerpt, zeroRemainingFuel,
      label: `续跑已返回答复${fuelHint}：「${replyExcerpt}」（请核对原件，勿仅凭答复判定完成）`,
      shortLabel: "续跑已返回答复，请核对原件",
    };
  }

  // Priority 5: Caller requested continueRun, but server returned 200 without continuation status (legacy / stripped field).
  if (requested === true) {
    return {
      ...base, kind: "legacy_unknown",
      label: "服务端未返回续跑结果（可能为旧版服务），后续状态未知，请核对原件，勿盲目重做",
      shortLabel: "未返回续跑结果，后续状态未知",
    };
  }

  // Priority 6: Not requested (default continueRun: false) or unknown intent with no continuation fields.
  return {
    ...base, kind: "not_requested",
    label: requested === false ? "未请求自动续跑，后续任务未继续" : "未续跑（未请求续跑或服务端未返回续跑结果）",
    shortLabel: requested === false ? "未请求自动续跑" : "未续跑",
  };
}

function evaluateNoteDelivery(
  note: string,
  action: S2ActionReceipt,
  continuation: S2ContinuationReceipt,
): { noteStatus: S2NoteDeliveryStatus; noteNotice: string | null } {
  const trimmed = cleanText(note);
  if (!trimmed) return { noteStatus: "none", noteNotice: null };
  if (action.kind === "wake_rejected") {
    return { noteStatus: "not_forwarded", noteNotice: "暂停点已失效，附言未透传" };
  }
  if (action.kind === "rejected") {
    if (
      continuation.kind === "reply_received" ||
      continuation.kind === "suspended_again" ||
      continuation.kind === "no_reply"
    ) {
      return {
        noteStatus: "forwarded_to_rejection_continuation",
        noteNotice: "附言已作为拒绝原因传给续跑，是否采纳请核对答复与原件",
      };
    }
    return {
      noteStatus: "recorded_for_rejection_only",
      noteNotice: "附言仅记作拒绝备注，未透传到后续执行",
    };
  }
  // Daemon `resume-runner.ts` never forwards `reason` into approved commits or approved continuation history.
  return {
    noteStatus: "not_forwarded",
    noteNotice: "附言未透传给本次执行或续跑，未采纳",
  };
}

function parseValidGrantOutcome(raw: unknown): WorkspaceGrantOutcome | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  if (rec.status === "failed" && typeof rec.reason === "string" && rec.reason.trim()) return { status: "failed", reason: rec.reason.trim() };
  if (
    rec.status === "created" && typeof rec.grantId === "string" && rec.grantId.trim() &&
    typeof rec.grantVersion === "number" && Number.isInteger(rec.grantVersion) && rec.grantVersion >= 1 &&
    rec.term && typeof rec.term === "object" && !Array.isArray(rec.term)
  ) {
    const term = rec.term as Record<string, unknown>;
    const keys = Object.keys(term);
    if (term.kind === "until_revoked" && keys.length === 1) {
      return { status: "created", grantId: rec.grantId.trim(), grantVersion: rec.grantVersion, term: { kind: "until_revoked" } };
    }
    if (
      term.kind === "finite" && keys.length === 2 && typeof term.expiresAtMs === "number" &&
      Number.isSafeInteger(term.expiresAtMs) && term.expiresAtMs > 0 && term.expiresAtMs <= WORKSPACE_GRANT_MAX_FINITE_EXPIRES_AT_MS
    ) {
      return { status: "created", grantId: rec.grantId.trim(), grantVersion: rec.grantVersion, term: { kind: "finite", expiresAtMs: term.expiresAtMs } };
    }
  }
  return null;
}

function parseValidGrantRevokeOutcome(raw: unknown): WorkspaceGrantRevokeOutcome | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  if (rec.status === "failed" && typeof rec.reason === "string" && rec.reason.trim()) return { status: "failed", reason: rec.reason.trim() };
  if (
    (rec.status === "revoked" || rec.status === "already_revoked") &&
    typeof rec.grantId === "string" && rec.grantId.trim() &&
    typeof rec.grantVersion === "number" && Number.isInteger(rec.grantVersion) && rec.grantVersion >= 1 &&
    typeof rec.canonicalMountRoot === "string" && rec.canonicalMountRoot.trim()
  ) {
    const base = { grantId: rec.grantId.trim(), grantVersion: rec.grantVersion, canonicalMountRoot: rec.canonicalMountRoot.trim() };
    if (rec.status === "already_revoked") return { status: "already_revoked", ...base };
    const abortedRunCount = typeof rec.abortedRunCount === "number" && Number.isInteger(rec.abortedRunCount) && rec.abortedRunCount >= 0 ? rec.abortedRunCount : undefined;
    const staledFiberIds = Array.isArray(rec.staledFiberIds) ? rec.staledFiberIds.filter((id): id is string => typeof id === "string" && id.trim().length > 0) : undefined;
    return { status: "revoked", ...base, ...(abortedRunCount !== undefined ? { abortedRunCount } : {}), ...(staledFiberIds !== undefined ? { staledFiberIds } : {}) };
  }
  return null;
}

function buildGrantReceipt(
  res: S2FiberResumeOutcome,
  action: S2ActionReceipt,
  ctx: S2ResumeReceiptContext,
): S2GrantReceipt {
  const empty: S2GrantReceipt = {
    kind: "not_requested", label: null, shortLabel: null, detail: null,
    grantId: null, grantVersion: null, term: null, canonicalMountRoot: null, isProblem: false,
  };
  if (
    res.status === "wake_rejected" ||
    action.kind === "rejected" ||
    action.kind === "still_staged" ||
    action.kind === "outcome_unknown" ||
    action.kind === "rolled_back" ||
    action.kind === "compensation_incomplete"
  ) {
    return empty;
  }

  const parsedGrant = "grantOutcome" in res ? parseValidGrantOutcome(res.grantOutcome) : null;
  const parsedRevoke = "grantRevokeOutcome" in res ? parseValidGrantRevokeOutcome(res.grantRevokeOutcome) : null;
  const requestedMode =
    ctx.requestedGrantDecisionMode ?? (ctx.requestedGrantDecision === true ? "entrust" : undefined);

  // Fail-closed: mutually exclusive outcomes must never both succeed on the same resume.
  if (parsedGrant && parsedRevoke) {
    return {
      kind: requestedMode === "revoke" ? "revoke_missing_outcome" : "missing_outcome",
      label: "服务端同时返回了冲突的授权与撤权回执，请核对当前授权状态，勿重复提交",
      shortLabel: "授权状态异常，请核对",
      detail: "conflicting_grant_and_revoke_outcome",
      grantId: null, grantVersion: null, term: null, canonicalMountRoot: null, isProblem: true,
    };
  }

  if (parsedRevoke || requestedMode === "revoke") {
    if (parsedRevoke?.status === "revoked") {
      const extraParts: string[] = [];
      if (parsedRevoke.abortedRunCount && parsedRevoke.abortedRunCount > 0) {
        extraParts.push(`已中止 ${parsedRevoke.abortedRunCount} 个在跑任务`);
      }
      if (parsedRevoke.staledFiberIds && parsedRevoke.staledFiberIds.length > 0) {
        extraParts.push(`已关闭 ${parsedRevoke.staledFiberIds.length} 个关联待确认项`);
      }
      const extra = extraParts.length > 0 ? `（${extraParts.join("，")}）` : "";
      return {
        kind: "revoked",
        label: `已收回目录持续托付${extra}，已保存的本地改动保留、未触发撤回`,
        shortLabel: "已收回目录持续托付",
        detail: null,
        grantId: parsedRevoke.grantId,
        grantVersion: parsedRevoke.grantVersion,
        term: null,
        canonicalMountRoot: parsedRevoke.canonicalMountRoot,
        isProblem: false,
      };
    }
    if (parsedRevoke?.status === "already_revoked") {
      return {
        kind: "already_revoked",
        label: "该目录持续托付此前已收回，后续改动均须重新确认（已保存的本地改动保留）",
        shortLabel: "该目录托付此前已收回",
        detail: null,
        grantId: parsedRevoke.grantId,
        grantVersion: parsedRevoke.grantVersion,
        term: null,
        canonicalMountRoot: parsedRevoke.canonicalMountRoot,
        isProblem: false,
      };
    }
    if (parsedRevoke?.status === "failed") {
      return {
        kind: "revoke_failed",
        label: `收回目录持续托付未生效（${parsedRevoke.reason}），原权限状态可能未变更，系统不会自动重试`,
        shortLabel: "收回持续托付未生效",
        detail: parsedRevoke.reason,
        grantId: null, grantVersion: null, term: null, canonicalMountRoot: null, isProblem: true,
      };
    }
    return {
      kind: "revoke_missing_outcome",
      label: "服务端未确认目录持续托付是否已收回，请核对当前授权状态，勿重复提交",
      shortLabel: "撤权状态未确认",
      detail: "missing_or_invalid_grant_revoke_outcome",
      grantId: null, grantVersion: null, term: null, canonicalMountRoot: null, isProblem: true,
    };
  }

  if (parsedGrant?.status === "created") {
    const termDesc = parsedGrant.term.kind === "until_revoked" ? "持续有效，直到你撤销" : "按指定有限期生效";
    return {
      kind: "created",
      label: `已开启目录持续托付（${termDesc}）`,
      shortLabel: "已开启持续托付",
      detail: null,
      grantId: parsedGrant.grantId,
      grantVersion: parsedGrant.grantVersion,
      term: parsedGrant.term,
      canonicalMountRoot: null,
      isProblem: false,
    };
  }
  if (parsedGrant?.status === "failed") {
    return {
      kind: "failed",
      label: `持续托付未生效（${parsedGrant.reason}），系统不会自动重试`,
      shortLabel: "持续托付未生效",
      detail: parsedGrant.reason,
      grantId: null, grantVersion: null, term: null, canonicalMountRoot: null, isProblem: true,
    };
  }
  if (requestedMode === "entrust") {
    return {
      kind: "missing_outcome",
      label: "服务端未确认持续托付是否生效，请核对当前授权状态，勿重复提交",
      shortLabel: "持续托付状态未确认",
      detail: "missing_or_invalid_grant_outcome",
      grantId: null, grantVersion: null, term: null, canonicalMountRoot: null, isProblem: true,
    };
  }
  if (ctx.requestedGrantDecision === false) {
    return {
      kind: "once_only",
      label: "仅本次有效，未开启目录持续托付",
      shortLabel: "仅本次放行",
      detail: null,
      grantId: null, grantVersion: null, term: null, canonicalMountRoot: null, isProblem: false,
    };
  }
  return empty;
}

function composeReceiptSummary(params: {
  action: S2ActionReceipt;
  grant: S2GrantReceipt;
  continuation: S2ContinuationReceipt;
  noteStatus: S2NoteDeliveryStatus;
  noteNotice: string | null;
}): S2ResumeReceipt {
  const { action, grant, continuation, noteStatus, noteNotice } = params;
  const actionText = action.detail ? `${action.label}（${action.detail}）` : action.label;
  const parts = [actionText];
  if (grant.label) parts.push(grant.label);
  if (continuation.label) parts.push(continuation.label);
  if (noteNotice) parts.push(noteNotice);
  const combinedText = parts.join("；");

  const toastParts = [action.label];
  if (grant.shortLabel) toastParts.push(grant.shortLabel);
  if (continuation.shortLabel) toastParts.push(continuation.shortLabel);
  const toast = toastParts.join("；");

  const isContinuationProblem =
    continuation.kind === "failed" ||
    continuation.kind === "legacy_unsupported" ||
    continuation.kind === "legacy_unknown" ||
    continuation.kind === "no_reply";

  const isActionFailure =
    action.kind === "rolled_back" ||
    action.kind === "compensation_incomplete" ||
    action.kind === "outcome_unknown" ||
    (action.kind === "dispatched" && action.isNegativeOrFailed);
  const isGrantProblem = grant.isProblem;
  const failureNotice =
    isActionFailure || isGrantProblem || isContinuationProblem
      ? `${combinedText}。`
      : action.kind === "still_staged"
        ? action.detail
        : null;

  const infoNotice =
    !failureNotice && action.kind !== "still_staged" && action.kind !== "wake_rejected"
      ? `${combinedText}。`
      : null;

  const timelineSettledStatus: "completed" | "rejected" | "failed" =
    action.kind === "rejected"
      ? "rejected"
      : action.kind === "wake_rejected" || isActionFailure || isGrantProblem || isContinuationProblem
        ? "failed"
        : "completed";

  // Header badge NEVER jumps to green "已完成" on a resume receipt alone:
  // failures/rejections -> "未完成", running_detached -> "处理中", pauses/uncontinued/reply-to-verify -> "等待确认".
  const timelineBadgeStatus: "running" | "suspended" | "paused" | "rejected" | "failed" =
    action.kind === "rejected"
      ? "rejected"
      : action.kind === "wake_rejected" || isActionFailure || isGrantProblem || isContinuationProblem
        ? "failed"
        : continuation.kind === "running_detached"
          ? "running"
          : action.kind === "still_staged" || continuation.kind === "suspended_again"
            ? "suspended"
            : "paused";

  return {
    action,
    grant,
    continuation,
    noteStatus,
    noteNotice,
    declaresOverallComplete: false,
    combinedText,
    toast,
    failureNotice,
    infoNotice,
    timelineSettledStatus,
    timelineBadgeStatus,
  };
}

export function describeS2ResumeReceipt(
  res: S2FiberResumeOutcome,
  ctx: S2ResumeReceiptContext = {},
): S2ResumeReceipt {
  const action = buildActionReceipt(res);
  const grant = buildGrantReceipt(res, action, ctx);
  const continuation = buildContinuationReceipt(res, action, ctx);
  const { noteStatus, noteNotice } = evaluateNoteDelivery(ctx.note ?? "", action, continuation);
  return composeReceiptSummary({ action, grant, continuation, noteStatus, noteNotice });
}

function formatDetachedCostSuffix(run: DetachedRunStatusView): string {
  const known = run.knownCostUsd > 0 ? `$${run.knownCostUsd.toFixed(4)}` : "";
  if (run.costState === "unsettled") return known ? `（费用待结算，已知 ${known}）` : "（费用待结算）";
  if (run.costState === "estimated") return known ? `（估算费用 ${known}）` : "（费用估算中）";
  if (run.costState === "reported" && known) return `（已知费用 ${known}）`;
  return "";
}

/**
 * Pure reducer reconciling a `running_detached` resume receipt with a live read-only `DetachedRunStatusView`
 * delivered via stop/WS/re-entry/focus sync (zero polling, preserves Phase 1 action & grant receipts).
 */
export function reconcileDetachedContinuationReceipt(
  baseReceipt: S2ResumeReceipt,
  run: DetachedRunStatusView,
): S2ResumeReceipt {
  const baseCont = baseReceipt.continuation;
  const costSuffix = formatDetachedCostSuffix(run);
  const unknownCount = run.unknownEffectIds.length;
  const unknownSuffix =
    unknownCount > 0
      ? `；存在 ${unknownCount} 项结果未核实的外部或写入操作，禁止自动重放，请先核对原件`
      : run.replayForbidden
        ? "；请先核对已落盘产物，系统不会自动重放"
        : "";
  const commonCont: S2ContinuationReceipt = {
    ...baseCont,
    detachedRunId: run.runId,
    detachedAttemptId: run.attemptId,
  };

  let nextCont: S2ContinuationReceipt;
  if (run.runStatus === "running") {
    nextCont = {
      ...commonCont, kind: "running_detached", shortLabel: "后台继续执行中",
      label: `后续任务已在后台继续执行${costSuffix}（离开页面不会停止，系统将在状态变化时同步真实结果）`,
    };
  } else if (run.runStatus === "suspended") {
    const nextFiber = cleanText(run.suspendedFiberId) || null;
    const nextBatches: string[] = [];
    for (const b of run.batches) if (b.status === "staged" && b.batchId && !nextBatches.includes(b.batchId)) nextBatches.push(b.batchId);
    const reply = cleanText(run.turn?.assistantReply) || cleanText(run.replyText) || null;
    nextCont = nextFiber
      ? {
          ...commonCont, kind: "suspended_again", nextSuspendedFiberId: nextFiber, nextBatchIds: nextBatches,
          replyText: reply, replyExcerpt: reply ? summarizeReply(reply) : null,
          label: `后续执行再次暂停，请优先处理新的待确认项${costSuffix}`, shortLabel: "后续再次暂停，请处理新确认项",
        }
      : {
          ...commonCont, kind: "no_reply", shortLabel: "后台续跑已暂停，请刷新核对",
          label: `后台续跑已暂停但未找到新的待确认项${costSuffix}，请刷新核对原件`,
        };
  } else if (run.runStatus === "completed") {
    const reply = cleanText(run.turn?.assistantReply) || cleanText(run.replyText) || null;
    if (unknownCount > 0) {
      nextCont = {
        ...commonCont, kind: "failed", detail: `unknown_effects:${unknownCount}`,
        replyText: reply, replyExcerpt: reply ? summarizeReply(reply) : null, shortLabel: "结果未核实，禁止自动重放",
        label: `后台续跑已结束，但存在 ${unknownCount} 项结果未核实的外部或写入操作，禁止自动重放，请先核对原件${costSuffix}`,
      };
    } else if (reply) {
      const excerpt = summarizeReply(reply);
      nextCont = {
        ...commonCont, kind: "reply_received", replyText: reply, replyExcerpt: excerpt, shortLabel: "后台续跑已返回答复，请核对原件",
        label: `后台续跑已返回答复：「${excerpt}」${costSuffix}（请核对原件，勿仅凭答复判定完成）`,
      };
    } else {
      nextCont = {
        ...commonCont, kind: "no_reply", shortLabel: "续跑无答复，请核对原件",
        label: `后台续跑已结束但未返回答复${costSuffix}，不能判定整件事完成，请核对原件`,
      };
    }
  } else if (run.runStatus === "stopped") {
    nextCont = { ...commonCont, kind: "failed", detail: run.stopReason ?? "user_stop", label: `后台续跑已按你的要求停止${costSuffix}${unknownSuffix}`, shortLabel: "后台续跑已停止" };
  } else if (run.runStatus === "revoked") {
    nextCont = { ...commonCont, kind: "failed", detail: run.stopReason ?? "authority_revoked", label: `后台续跑因权限收回已中止${costSuffix}${unknownSuffix}`, shortLabel: "因撤权已中止" };
  } else if (run.runStatus === "interrupted") {
    const reason = cleanText(run.stopReason) || "daemon_restart";
    nextCont = { ...commonCont, kind: "failed", detail: reason, label: `后台续跑因服务中断已停止（${reason}）${costSuffix}${unknownSuffix || "，请先核对已落盘产物，系统不会自动重放"}`, shortLabel: "后台续跑已中断" };
  } else {
    const dirtyHint = run.runStatus === "failed_dirty" ? "（可能已有部分改动落盘，请核对原件，禁止自动重放）" : "";
    const reason = cleanText(run.stopReason) || run.runStatus;
    nextCont = { ...commonCont, kind: "failed", detail: reason, label: `后台续跑失败（${reason}）${dirtyHint}${costSuffix}${unknownSuffix}`, shortLabel: "后台续跑失败" };
  }

  return composeReceiptSummary({ action: baseReceipt.action, grant: baseReceipt.grant, continuation: nextCont, noteStatus: baseReceipt.noteStatus, noteNotice: baseReceipt.noteNotice });
}
