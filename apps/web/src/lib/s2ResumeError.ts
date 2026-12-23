/**
 * Pure S2 resume & batch-query error classifier (zero DOM/React/IO), re-exported by `s2ResumeOutcome.ts`.
 * Distinguishes 409 `wake_rejected`, 409 `already_settled`, 409 state/grant conflicts, 410 `shredded`,
 * 404 `not_found`, 401/403 permission failures, unknown-outcome network/5xx faults, and ambiguous manifests.
 */

import { extractS2WakeRejected } from "../api/s2Api.ts";
import { SilanApiError } from "../api/silanTransport.ts";
import type { BatchCoEditManifest, S2WakeRejectedOutcome } from "./v05Contracts.ts";

export type S2ResumeErrorKind =
  | "wake_rejected"
  | "already_settled"
  | "conflict"
  | "shredded"
  | "not_found"
  | "unknown_outcome"
  | "error";

export interface S2ResumeErrorInfo {
  kind: S2ResumeErrorKind;
  httpStatus: number | null;
  code: string | null;
  detail: string;
  toast: string;
  notice: string;
  wakeRejected: S2WakeRejectedOutcome | null;
  shouldRefresh: boolean;
  shouldDisableDecision: boolean;
  shouldClearStaleDisplay: boolean;
}

export type S2BatchQueryErrorKind = "shredded" | "gone" | "forbidden" | "error";

export interface S2BatchQueryErrorInfo {
  kind: S2BatchQueryErrorKind;
  detail: string;
  notice: string;
}

function extractApiErrorDetail(err: SilanApiError): string {
  const detailErr = typeof err.details?.error === "string" ? err.details.error.trim() : "";
  if (detailErr) return detailErr;
  const code = err.code && !/^HTTP_\d+$/.test(err.code) ? err.code.trim() : "";
  const msg = err.message.trim();
  if (code && msg && !code.includes(msg)) return `${code} (${msg})`;
  return code || msg || `HTTP ${err.status}`;
}

export function classifyS2ResumeError(err: unknown): S2ResumeErrorInfo {
  const wakeRejected = extractS2WakeRejected(err);
  if (wakeRejected) {
    const detail = `状态：${wakeRejected.wakeState}${wakeRejected.reason ? `，${wakeRejected.reason}` : ""}`;
    const isSuperseded = Boolean(wakeRejected.reason && /GrantSupersededByReentrust/i.test(wakeRejected.reason));
    const isGrantRevoked = Boolean(wakeRejected.reason && /GrantRevoked/i.test(wakeRejected.reason));
    return {
      kind: "wake_rejected", httpStatus: 409, code: "wake_rejected", detail,
      toast: isSuperseded
        ? "原托付已被新授权覆盖，旧撤权确认点已失效"
        : isGrantRevoked
          ? "该目录持续托付已撤销，原确认点已失效"
          : "该确认点已失效或已被处理",
      notice: isSuperseded
        ? "原目录持续托付已被新的授权覆盖，本次旧撤权确认卡已失效（未撤销当前新托付），如需收回请重新在对话中说明。"
        : isGrantRevoked
          ? "该目录持续托付已撤销，原确认点已失效。"
          : `该确认点已失效或已被处理（${detail}）。`,
      wakeRejected, shouldRefresh: true, shouldDisableDecision: true, shouldClearStaleDisplay: false,
    };
  }

  if (err instanceof SilanApiError) {
    const detail = extractApiErrorDetail(err);
    const probe = `${err.code} ${err.message} ${detail}`;

    if (err.status === 410 || /CompartmentShredded/i.test(probe)) {
      return {
        kind: "shredded", httpStatus: 410, code: err.code, detail,
        toast: "相关数据已彻底遗忘，已停止并清理失效确认项",
        notice: "相关数据已彻底遗忘，已停止操作并清理失效展示。",
        wakeRejected: null, shouldRefresh: false, shouldDisableDecision: true, shouldClearStaleDisplay: true,
      };
    }

    if (err.status === 409) {
      if (/FiberAlreadySettled|BatchManifestNotStaged/i.test(probe)) {
        return {
          kind: "already_settled", httpStatus: 409, code: err.code, detail,
          toast: "该暂停点已在其他位置处理，正在刷新最新结果",
          notice: "该暂停点已在其他位置处理，正在刷新最新结果。",
          wakeRejected: null, shouldRefresh: true, shouldDisableDecision: true, shouldClearStaleDisplay: false,
        };
      }
      const conflictMsg = /PreStateMismatch/i.test(probe)
        ? "目标文件在确认前已变化，未提交改动，请核对最新内容。"
        : /NoteRevisionConflict/i.test(probe)
          ? "目标笔记在确认前已更新，存在版本冲突，未提交改动。"
          : /SpaceArchived/i.test(probe)
            ? "所属空间已归档，无法继续处理该确认点。"
            : /GrantSupersededByReentrust/i.test(probe)
              ? "原目录持续托付已被新的授权覆盖，本次旧撤权确认卡已失效（未撤销当前新托付），如需收回请重新在对话中说明。"
              : /GrantRevoked/i.test(probe)
                ? "该目录持续托付已撤销，原确认点已失效。"
                : /GrantProposalExpired/i.test(probe)
                  ? "授权/撤权提案已过期，未变更权限，请重新在对话中说明。"
                  : /GrantProposalDigestMismatch|GrantProposalScopeMismatch/i.test(probe)
                    ? "确认摘要或作用范围与服务端不一致，已阻止执行，请刷新核对。"
                    : /StaleRunBasis/i.test(probe)
                      ? "执行前提已变化，当前确认点已失效，请重新核对。"
                      : `当前状态冲突，未能直接应用（${detail}），请刷新核对。`;
      return {
        kind: "conflict", httpStatus: 409, code: err.code, detail,
        toast: conflictMsg.replace(/。$/, ""),
        notice: conflictMsg,
        wakeRejected: null, shouldRefresh: true, shouldDisableDecision: true, shouldClearStaleDisplay: false,
      };
    }

    if (err.status === 404) {
      return {
        kind: "not_found", httpStatus: 404, code: err.code, detail,
        toast: "未找到该暂停点，可能已失效或被清理",
        notice: "未找到该暂停点，可能已失效或被清理，正在刷新最新状态。",
        wakeRejected: null, shouldRefresh: true, shouldDisableDecision: true, shouldClearStaleDisplay: false,
      };
    }

    if (err.status === 401 || err.status === 403) {
      return {
        kind: "error", httpStatus: err.status, code: err.code, detail,
        toast: `无权限执行该操作：${detail}`,
        notice: `当前身份无权执行该确认操作（${detail}）。`,
        wakeRejected: null, shouldRefresh: false, shouldDisableDecision: true, shouldClearStaleDisplay: false,
      };
    }

    if (err.code === "InvalidResponseEnvelope" || err.status === 408 || err.status >= 500) {
      return {
        kind: "unknown_outcome", httpStatus: err.status, code: err.code, detail,
        toast: "请求结果未知，请先核对原件与最新状态，勿重复提交",
        notice: `连接中断或响应异常，本次操作结果未知（${detail}）。系统不会自动重放，请先刷新核对原件与最新状态。`,
        wakeRejected: null, shouldRefresh: true, shouldDisableDecision: true, shouldClearStaleDisplay: false,
      };
    }

    return {
      kind: "error", httpStatus: err.status, code: err.code, detail,
      toast: `确认处理失败：${detail}`,
      notice: detail,
      wakeRejected: null, shouldRefresh: false, shouldDisableDecision: false, shouldClearStaleDisplay: false,
    };
  }

  const detail = err instanceof Error && err.message.trim() ? err.message.trim() : "网络或连接异常";
  return {
    kind: "unknown_outcome", httpStatus: null, code: null, detail,
    toast: "请求结果未知，请先核对原件与最新状态，勿重复提交",
    notice: `连接中断或响应异常，本次操作结果未知（${detail}）。系统不会自动重放，请先刷新核对原件与最新状态。`,
    wakeRejected: null, shouldRefresh: true, shouldDisableDecision: true, shouldClearStaleDisplay: false,
  };
}

export function classifyS2BatchQueryError(err: unknown): S2BatchQueryErrorInfo | null {
  if (!err) return null;
  if (err instanceof SilanApiError) {
    const detail = extractApiErrorDetail(err);
    const probe = `${err.code} ${err.message} ${detail}`;
    if (err.status === 410 || /CompartmentShredded/i.test(probe)) {
      return { kind: "shredded", detail, notice: "相关数据已彻底遗忘，已停止操作并清理失效展示。" };
    }
    if (err.status === 404) {
      return { kind: "gone", detail, notice: "未找到该待确认批次，可能已失效或被清理。" };
    }
    if (err.status === 401 || err.status === 403) {
      return { kind: "forbidden", detail, notice: "当前身份无权读取或操作该批次。" };
    }
    return { kind: "error", detail, notice: `读取批次最新状态失败（${detail}），当前操作已暂停，请刷新核对。` };
  }
  const detail = err instanceof Error && err.message.trim() ? err.message.trim() : "未知错误";
  return { kind: "error", detail, notice: `读取批次最新状态失败（${detail}），当前操作已暂停，请刷新核对。` };
}

export function hasAmbiguousBatchOutcome(
  manifest: Pick<BatchCoEditManifest, "ambiguousEffectIds" | "files"> | null | undefined,
): boolean {
  if (!manifest) return false;
  if (Array.isArray(manifest.ambiguousEffectIds) && manifest.ambiguousEffectIds.length > 0) return true;
  return Array.isArray(manifest.files) && manifest.files.some((f) => f.commitState === "outcome_unknown");
}
