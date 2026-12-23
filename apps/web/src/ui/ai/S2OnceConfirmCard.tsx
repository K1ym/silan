import { memo, useEffect, useState } from "react";
import type { BatchConfirmAction } from "@silan/ui/ai";
import { Badge, Button, cn, parseUnifiedDiffLines, type BatchConfirmItem } from "@silan/ui/core";
import type { SpendSummaryResponse } from "@/api/silanTypes";
import type { SpaceSnapshotResponse, WorkspaceBootstrapResponse } from "@/api/workspaceTypes";
import type { RevokeGrantActionResult } from "@/hooks/useS2Decision";
import { redactAllSecrets } from "@/lib/promptHelpers";
import type { S2ResumeReceipt } from "@/lib/s2ResumeOutcome";
import type { BatchCoEditManifest, WorkspaceGrantOutcome } from "@/lib/v05Contracts";
import {
  GRANT_HARD_BOUNDARY_COPY,
  describeGrantOutcomeCopy,
  formatExecutorAndBudgetCopy,
  formatGrantTermDetail,
  formatGrantTermShort,
  isEligibleOnceInlineBatch,
  validateWorkspaceGrantProposal,
  type ResolvedCardGrantState,
} from "@/ui/ai/s2GrantProposal";
import { ArrowCounterClockwise, Check, CheckCircle, CheckSquare, FileText, ShieldCheck, Warning, X } from "@/ui/icons";

export { isEligibleOnceInlineBatch, type OnceInlineBatchEligibilityInput } from "@/ui/ai/s2GrantProposal";

export interface S2OnceConfirmCardProps {
  item: BatchConfirmItem;
  manifest: BatchCoEditManifest;
  bootstrap?: WorkspaceBootstrapResponse | null;
  spaceSnapshot?: SpaceSnapshotResponse | null;
  spend?: SpendSummaryResponse | null;
  receipt?: S2ResumeReceipt | null;
  grantOutcome?: WorkspaceGrantOutcome | null;
  requestedGrantDecision?: boolean;
  grantState?: ResolvedCardGrantState;
  revokeBusy?: boolean;
  revokeResult?: RevokeGrantActionResult | null;
  wakeWarningCopy?: string | null;
  infoNoticeCopy?: string | null;
  actionErrorCopy?: string | null;
  busyAction?: BatchConfirmAction | null;
  defaultExpandedPath?: string | null;
  nowMs?: number;
  onApprove: () => Promise<void> | void;
  onApproveOnceOnly?: () => Promise<void> | void;
  onApproveWithGrant?: (proposalDigestSha256: string) => Promise<void> | void;
  onRevokeGrant?: (grantId: string) => Promise<void> | void;
  onReject: () => Promise<void> | void;
  onUndo: () => Promise<void> | void;
}

/** Compact in-conversation card for A3-1 Path B (one-shot), Path C1 (batch + standing grant), and grant-hit receipts. */
export const S2OnceConfirmCard = memo(function S2OnceConfirmCard({
  item,
  manifest,
  bootstrap = null,
  spaceSnapshot = null,
  spend = null,
  receipt = null,
  grantOutcome = null,
  requestedGrantDecision = false,
  grantState = { kind: "none" },
  revokeBusy = false,
  revokeResult = null,
  wakeWarningCopy = null,
  infoNoticeCopy = null,
  actionErrorCopy,
  busyAction = null,
  defaultExpandedPath = null,
  nowMs,
  onApprove,
  onApproveOnceOnly,
  onApproveWithGrant,
  onRevokeGrant,
  onReject,
  onUndo,
}: S2OnceConfirmCardProps) {
  const [expandedPath, setExpandedPath] = useState<string | null>(defaultExpandedPath);
  const [localBusy, setLocalBusy] = useState<BatchConfirmAction | null>(null);
  const [localExpiredMsg, setLocalExpiredMsg] = useState<string | null>(null);

  useEffect(() => {
    setExpandedPath(defaultExpandedPath);
    setLocalExpiredMsg(null);
  }, [manifest.batchId, defaultExpandedPath]);

  const effectiveBusy = busyAction ?? localBusy;
  const effectiveStatus = item.status;
  const isStaged = effectiveStatus === "staged";
  const showDecide = item.canDecide && !wakeWarningCopy;
  const displayConflictPaths = item.undoNotice?.conflictPaths?.length
    ? item.undoNotice.conflictPaths
    : (item.conflictPaths ?? []);
  const isUndoConflict = item.undoNotice?.kind === "conflict" || effectiveStatus === "undo_partial_conflict";
  const isUndone = effectiveStatus === "undone" && !isUndoConflict;
  const showUndoNotice = Boolean(item.undoNotice) || effectiveStatus === "undone" || effectiveStatus === "undo_partial_conflict";

  const proposalCheck = validateWorkspaceGrantProposal(
    manifest.grantProposal,
    {
      spaceId: manifest.spaceId,
      ownerActorId: manifest.actorId,
      canonicalMountRoot: manifest.targetScope,
      authorityEpoch: manifest.authorityEpoch,
      mandateFingerprint: manifest.mandateFingerprint,
      bootstrap,
      spaceSnapshot,
    },
    nowMs ?? Date.now(),
  );
  const activeProposal = proposalCheck.status === "valid" && !localExpiredMsg ? proposalCheck.proposal : null;
  const isProposalExpired = proposalCheck.status === "expired" || Boolean(localExpiredMsg);
  const isPendingCombinedC1 = isStaged && Boolean(activeProposal && onApproveWithGrant);

  const executedUnderGrant = Boolean(manifest.grantId?.trim());
  const createdGrantInSession = grantOutcome?.status === "created";
  const matchedGrantByProvenance =
    !executedUnderGrant &&
    (grantState.kind === "active" || grantState.kind === "revoked" || grantState.kind === "expired");
  const createdGrant = createdGrantInSession || matchedGrantByProvenance;
  const settledWithGrant = !isStaged && (createdGrant || executedUnderGrant);
  const activeLiveGrant = grantState.kind === "active" ? grantState.grant : null;
  const isGrantRevoked = grantState.kind === "revoked";
  const isGrantExpired = grantState.kind === "expired";
  const isGrantGone = grantState.kind === "gone";
  const isProvenanceLoading = !isStaged && !settledWithGrant && grantState.kind === "loading";
  const isProvenanceUnverified =
    !isStaged && !settledWithGrant && (grantState.kind === "unavailable" || grantState.kind === "gone");
  const hasUncertainGrantProvenance = isProvenanceLoading || isProvenanceUnverified;

  const rawGrantNotice =
    effectiveStatus === "committed"
      ? describeGrantOutcomeCopy({ kind: "c1", requestedGrantDecision, grantOutcome })
      : null;
  const grantFailed = rawGrantNotice?.tone === "red";
  const grantUnconfirmed = rawGrantNotice?.tone === "amber";

  const continuation = receipt?.continuation ?? null;
  const isDetachedRunning = continuation?.kind === "running_detached";
  const continuationIsError = Boolean(
    continuation &&
      (continuation.kind === "failed" ||
        continuation.kind === "legacy_unsupported" ||
        continuation.kind === "legacy_unknown" ||
        continuation.kind === "no_reply"),
  );
  const continuationCopy =
    !isStaged && !wakeWarningCopy && continuation && continuation.kind !== "not_applicable" && continuation.label
      ? redactAllSecrets(continuation.label).cleaned
      : null;
  const fallbackInfoCopy = !continuationCopy && !wakeWarningCopy ? infoNoticeCopy : null;

  const resolvedActionError =
    actionErrorCopy !== undefined
      ? actionErrorCopy
      : !grantFailed && !grantUnconfirmed && !continuationIsError
        ? item.errorCopy
        : null;
  const showActionError =
    Boolean(resolvedActionError) || effectiveStatus === "rolled_back" || effectiveStatus === "compensation_incomplete";
  const hasAnyError = showActionError || continuationIsError || grantFailed || Boolean(revokeResult && !revokeResult.ok);

  const safeSummary = redactAllSecrets(item.summary || `仅本次修改 ${manifest.files.length} 份文件`).cleaned;
  const safeScope = redactAllSecrets(
    (isPendingCombinedC1 ? activeProposal?.canonicalMountRoot : null) ??
      activeLiveGrant?.canonicalMountRoot ??
      manifest.targetScope,
  ).cleaned;
  const executorBudgetCopy = formatExecutorAndBudgetCopy(spend ?? bootstrap?.spend ?? null);

  const runAction = async (kind: BatchConfirmAction, fn: () => Promise<void> | void) => {
    if (effectiveBusy !== null) return;
    setLocalBusy(kind);
    try {
      await fn();
    } catch {
      /* errors surface via shared decision state / item.errorCopy */
    } finally {
      setLocalBusy(null);
    }
  };

  const handleConfirmWithGrant = () => {
    if (!activeProposal || !onApproveWithGrant) return;
    if (activeProposal.term.kind === "finite" && activeProposal.term.expiresAtMs <= (nowMs ?? Date.now())) {
      setLocalExpiredMsg("持续托付提案已过期，本次仅支持「只做这一次」或「取消」，不会自动开启长期权限。");
      return;
    }
    void runAction("approve", () => onApproveWithGrant(activeProposal.proposalDigestSha256));
  };

  if (effectiveStatus === "rejected" && !showActionError && !continuationIsError && !wakeWarningCopy && !showUndoNotice) {
    return (
      <section aria-label="仅本次改动确认卡" data-a3-once-card="rejected" className="silan-once-card silan-once-card-settled">
        <div className="flex flex-wrap items-center gap-2 text-meta text-ink-2">
          <Badge tone="neutral" pill>已取消</Badge>
          <span className="font-medium text-ink">{safeSummary}</span>
        </div>
        <p className="text-micro leading-relaxed text-ink-3">
          {continuationCopy && continuation?.kind !== "not_requested"
            ? `${continuationCopy} 未改动本地文件，未变更任何权限。`
            : "已取消本次改动，未改动本地文件，未变更任何权限。"}
        </p>
      </section>
    );
  }

  const cardMode = isPendingCombinedC1
    ? "c1_combined"
    : settledWithGrant
      ? "grant_settled"
      : "once";

  const badgeTone =
    effectiveBusy === "approve" || effectiveBusy === "reject"
      ? "accent"
      : isStaged && showDecide
        ? "amber"
        : isUndoConflict
          ? "amber"
          : isUndone
            ? "neutral"
            : effectiveStatus === "committed"
              ? grantFailed || grantUnconfirmed || showActionError || continuationIsError
                ? "amber"
                : isDetachedRunning
                  ? "accent"
                  : settledWithGrant && (isGrantRevoked || isGrantExpired || isGrantGone)
                    ? "neutral"
                    : "green"
              : item.statusTone;

  const badgeLabel =
    effectiveBusy === "approve"
      ? "继续执行中…"
      : effectiveBusy === "reject"
        ? "取消中…"
        : isStaged && showDecide
          ? isPendingCombinedC1
            ? "待确认 · 本次与持续"
            : "待确认 · 仅本次"
          : isUndoConflict
            ? "撤回部分冲突"
            : isUndone
              ? "已撤回"
              : effectiveStatus === "committed"
                ? grantFailed
                  ? "已保存 · 托付未生效"
                  : grantUnconfirmed
                    ? "已保存 · 待核对托付"
                    : showActionError || continuationIsError
                      ? "已保存 · 需核对"
                      : isDetachedRunning
                        ? "已保存 · 后台继续中"
                        : settledWithGrant
                          ? isGrantRevoked
                            ? "已保存 · 托付已收回"
                            : isGrantExpired
                              ? "已保存 · 托付已到期"
                              : isGrantGone
                                ? "已保存 · 托付未生效"
                                : createdGrant
                                  ? "已保存并托付"
                                  : "已保存 · 持续托付"
                          : hasUncertainGrantProvenance
                            ? "已保存"
                            : "已保存 · 仅本次"
                : item.statusLabel;

  const scopeCaption = isPendingCombinedC1
    ? `本次修改 ${manifest.files.length} 份本地文件；持续范围仅限此目录内可逆文件改动（不含其他目录、笔记或空间）`
    : settledWithGrant
      ? isGrantRevoked
        ? `本次修改 ${manifest.files.length} 份本地文件；该目录持续托付已收回，后续改动将重新请你确认`
        : isGrantExpired
          ? `本次修改 ${manifest.files.length} 份本地文件；该目录持续托付已到期失效，后续改动将重新请你确认`
          : isGrantGone
            ? `本次修改 ${manifest.files.length} 份本地文件；该持续托付当前已不生效，后续改动将重新请你确认`
            : activeLiveGrant
              ? `本次修改 ${manifest.files.length} 份本地文件；当前目录持续托付生效中（${formatGrantTermShort(activeLiveGrant.term)}）`
              : `本次修改 ${manifest.files.length} 份本地文件（按目录持续托付执行，可随时撤回本次改动）`
      : isProvenanceLoading
        ? `本次已写入 ${manifest.files.length} 份本地文件，正在核对关联目录权限状态`
        : isProvenanceUnverified
          ? `本次已写入 ${manifest.files.length} 份本地文件（暂无法确认是否同时开启目录持续托付，可随时撤回本次改动）`
          : !isStaged && requestedGrantDecision && !createdGrant
            ? `共 ${manifest.files.length} 份本地文件（本次未确认开启目录持续托付，可随时撤回）`
            : `共 ${manifest.files.length} 份本地文件，仅本次生效，可随时撤回`;

  const liveGrantBanner: { tone: "green" | "amber" | "red" | "neutral"; text: string } | null = (() => {
    if (rawGrantNotice && (rawGrantNotice.tone === "red" || rawGrantNotice.tone === "amber")) {
      return rawGrantNotice;
    }
    if (isProvenanceLoading) {
      return {
        tone: "neutral",
        text: "本轮本地文件改动已写入；正在通过授权记录核对该批次是否关联目录持续托付…",
      };
    }
    if (isProvenanceUnverified) {
      return {
        tone: "neutral",
        text:
          grantState.kind === "gone"
            ? "本轮本地文件改动已写入；当前授权记录中未匹配到由本批次创建的持续托付（可能仅本次放行或当时未生效），系统不会按目录路径猜测。"
            : "本轮本地文件改动已写入；当前无法核实该批次是否同步开启了目录持续托付（权限记录暂不可查或缺少精确来源标识），系统不会按目录路径猜测或依赖过期缓存。",
      };
    }
    if (!settledWithGrant) return null;
    if (isGrantRevoked) {
      return {
        tone: "neutral",
        text: revokeResult?.ok
          ? revokeResult.notice
          : isUndone || isUndoConflict
            ? "该目录持续托付已收回，后续改动将重新请你确认。"
            : executedUnderGrant
              ? "本轮改动按当时目录持续托付执行；该目录托付现已收回，后续改动将重新请你确认（已保存改动保留）。"
              : "本轮改动已应用；该目录持续托付已收回，后续改动将重新请你确认（已保存改动保留）。",
      };
    }
    if (isGrantExpired) {
      return {
        tone: "neutral",
        text: "该目录持续托付已到期失效，后续改动将重新请你确认（已保存改动保留）。",
      };
    }
    if (isGrantGone) {
      return {
        tone: "neutral",
        text: "该目录持续托付当前已不在生效列表，后续改动将重新请你确认。",
      };
    }
    if (activeLiveGrant) {
      const termShort = formatGrantTermShort(activeLiveGrant.term);
      return {
        tone: "green",
        text:
          isUndone || isUndoConflict
            ? `该目录持续托付仍生效中（${termShort}）；撤回本次改动不影响目录权限。`
            : createdGrant
              ? `本轮改动已应用，并已开启该目录持续托付（${termShort}）。`
              : `已在目录持续托付范围内直接应用（0 次重复确认，${termShort}）。`,
      };
    }
    if (createdGrantInSession && grantOutcome) {
      const suffix = grantState.kind === "loading" ? "正在核对实时授权状态…" : "";
      return {
        tone: "green",
        text: `本轮改动已应用，并已开启该目录持续托付（${formatGrantTermShort(grantOutcome.term)}）。${suffix}`,
      };
    }
    if (executedUnderGrant) {
      return {
        tone: "green",
        text: grantState.kind === "loading"
          ? "本轮改动按目录持续托付直接应用，正在核对实时授权状态…"
          : "本轮改动按目录持续托付直接应用（撤回改动不会影响目录权限）。",
      };
    }
    return null;
  })();

  const canRevokeLiveGrant = Boolean(settledWithGrant && activeLiveGrant && onRevokeGrant);

  return (
    <section
      aria-label={isPendingCombinedC1 ? "本次改动与目录持续托付确认卡" : settledWithGrant ? "目录持续托付批次回执卡" : "仅本次改动确认卡"}
      data-a3-once-card={effectiveStatus}
      data-a3-card-mode={cardMode}
      className={cn(
        "silan-once-card",
        isStaged && showDecide ? "silan-once-card-pending" : hasAnyError ? "silan-once-card-danger" : null,
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5 text-ui font-medium text-ink">
          {hasAnyError ? (
            <Warning size={14} className="shrink-0 text-red" />
          ) : isUndoConflict ? (
            <Warning size={14} className="shrink-0 text-amber" />
          ) : isUndone ? (
            <ArrowCounterClockwise size={14} className="shrink-0 text-ink-3" />
          ) : effectiveStatus === "committed" ? (
            <CheckCircle size={14} className="shrink-0 text-green" />
          ) : isPendingCombinedC1 ? (
            <ShieldCheck size={14} className="shrink-0 text-amber" />
          ) : (
            <CheckSquare size={14} className={cn("shrink-0", isStaged ? "text-amber" : "text-ink-3")} />
          )}
          <span className="truncate">{safeSummary}</span>
        </div>
        <Badge tone={badgeTone} pill>{badgeLabel}</Badge>
      </div>

      <div className="silan-once-facts">
        <div className="silan-once-fact-row text-meta">
          <span className="text-micro text-ink-3">{isPendingCombinedC1 ? "本次动作" : "具体改动"}</span>
          <div className="flex min-w-0 flex-col gap-1.5">
            {manifest.files.map((file) => {
              const safePath = redactAllSecrets(file.path).cleaned;
              const isOpen = expandedPath === file.path;
              const diffLines = isOpen ? parseUnifiedDiffLines(redactAllSecrets(file.unifiedDiff).cleaned) : [];
              return (
                <div key={file.path} className="border-b border-line-soft pb-1.5 last:border-b-0 last:pb-0">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <FileText size={13} className="shrink-0 text-ink-3" />
                      <span className="truncate font-mono text-micro text-ink">{safePath}</span>
                      <span className="shrink-0 font-mono text-micro text-ink-4 tabular-nums">{file.bytesChanged} B</span>
                      {file.commitState === "outcome_unknown" && <Badge tone="red" pill>结果未知</Badge>}
                      {file.commitState === "conflict" && <Badge tone="amber" pill>冲突</Badge>}
                    </div>
                    <button
                      type="button"
                      aria-expanded={isOpen}
                      onClick={() => setExpandedPath(isOpen ? null : file.path)}
                      className="shrink-0 rounded-control px-1.5 py-0.5 text-micro text-ink-3 transition-colors hover:bg-hover hover:text-ink"
                    >
                      {isOpen ? "收起 Diff" : "查看 Diff"}
                    </button>
                  </div>
                  {isOpen && (
                    <div className="mt-1.5 max-h-48 overflow-auto rounded-row border border-line-soft bg-canvas font-mono text-micro">
                      {diffLines.length > 0 ? (
                        diffLines.map((line, idx) => (
                          <div
                            key={idx}
                            className={cn(
                              "flex gap-2 whitespace-pre-wrap break-all px-2.5 py-0.5 leading-relaxed",
                              line.kind === "add" && "bg-green-tint text-green",
                              line.kind === "del" && "bg-red-tint text-red",
                              line.kind === "hunk" && "bg-inset text-ink-3",
                              line.kind === "ctx" && "text-ink-2",
                            )}
                          >
                            <span className="w-3 shrink-0 select-none text-center opacity-75">
                              {line.kind === "add" ? "+" : line.kind === "del" ? "-" : line.kind === "hunk" ? "@" : " "}
                            </span>
                            <span className="min-w-0 flex-1">{line.text}</span>
                          </div>
                        ))
                      ) : (
                        <div className="px-2.5 py-2 text-ink-3">本次共改包含 {file.bytesChanged} 字节更新。</div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {isPendingCombinedC1 && (
          <div className="silan-once-fact-row text-meta">
            <span className="text-micro text-ink-3">谁来执行</span>
            <span className="text-micro leading-relaxed text-ink-2">{executorBudgetCopy}</span>
          </div>
        )}

        <div className="silan-once-fact-row text-meta">
          <span className="text-micro text-ink-3">作用范围</span>
          <div className="min-w-0 text-ink">
            <span className="silan-once-path font-mono text-micro text-ink">{safeScope}</span>
            <span className="mt-0.5 block text-micro text-ink-3">{scopeCaption}</span>
          </div>
        </div>

        {isStaged && (
          <div className="silan-once-fact-row text-meta">
            <span className="text-micro text-ink-3">适用多久</span>
            <span className="text-micro leading-relaxed text-ink-2">
              {activeProposal
                ? formatGrantTermDetail(activeProposal.term)
                : "仅本次有效（不会开启长期目录授权，不触碰其他目录或外发）"}
            </span>
          </div>
        )}

        {isPendingCombinedC1 && (
          <div className="silan-once-fact-row text-meta">
            <span className="text-micro text-ink-3">始终确认</span>
            <span className="text-micro leading-relaxed text-ink-2">{GRANT_HARD_BOUNDARY_COPY}</span>
          </div>
        )}
      </div>

      {isStaged && isProposalExpired && (
        <div className="flex items-start gap-1.5 rounded-row border border-line-amber bg-amber-tint px-2.5 py-2 text-meta text-ink">
          <Warning size={13.5} className="mt-0.5 shrink-0 text-amber" />
          <span>{localExpiredMsg ?? "持续托付提案已过期，本次仅支持「只做这一次」或「取消」，不会自动开启长期权限。"}</span>
        </div>
      )}

      {wakeWarningCopy && (
        <div className="flex items-start gap-1.5 rounded-row border border-line-amber bg-amber-tint px-2.5 py-2 text-meta text-ink">
          <Warning size={13.5} className="mt-0.5 shrink-0 text-amber" />
          <span>{wakeWarningCopy}</span>
        </div>
      )}

      {liveGrantBanner && (
        <div
          role={liveGrantBanner.tone === "red" ? "alert" : undefined}
          className={cn(
            "flex items-start gap-1.5 rounded-row border px-2.5 py-2 text-meta",
            liveGrantBanner.tone === "red"
              ? "border-line-danger bg-red-tint text-red"
              : liveGrantBanner.tone === "amber"
                ? "border-line-amber bg-amber-tint text-ink"
                : liveGrantBanner.tone === "green"
                  ? "border-line-soft bg-green-tint text-green"
                  : "border-line-soft bg-canvas text-ink-2",
          )}
        >
          {liveGrantBanner.tone === "green" ? (
            <CheckCircle size={13.5} className="mt-0.5 shrink-0" />
          ) : liveGrantBanner.tone === "neutral" ? (
            <ShieldCheck size={13.5} className="mt-0.5 shrink-0 text-ink-3" />
          ) : (
            <Warning size={13.5} className={cn("mt-0.5 shrink-0", liveGrantBanner.tone === "amber" && "text-amber")} />
          )}
          <span>{liveGrantBanner.text}</span>
        </div>
      )}

      {revokeResult && !revokeResult.ok && (
        <div role="alert" className="flex items-start gap-1.5 rounded-row border border-line-danger bg-red-tint px-2.5 py-2 text-meta text-red">
          <Warning size={13.5} className="mt-0.5 shrink-0" />
          <span>{revokeResult.notice}</span>
        </div>
      )}

      {continuationCopy && (
        <div
          role={continuationIsError ? "alert" : undefined}
          className={cn(
            "flex items-start gap-1.5 rounded-row border px-2.5 py-1.5 text-micro leading-relaxed",
            continuationIsError
              ? "border-line-danger bg-red-tint text-red"
              : continuation?.kind === "suspended_again"
                ? "border-line-amber bg-amber-tint text-ink"
                : isDetachedRunning
                  ? "border-line bg-inset text-ink"
                  : "border-line-soft bg-canvas text-ink-2",
          )}
        >
          {continuationIsError && <Warning size={13.5} className="mt-0.5 shrink-0" />}
          <span>{continuationCopy}</span>
        </div>
      )}

      {!continuationCopy && !showActionError && fallbackInfoCopy && (
        <div className="rounded-row border border-line-soft bg-canvas px-2.5 py-1.5 text-micro leading-relaxed text-ink-2">
          {fallbackInfoCopy}
        </div>
      )}

      {showUndoNotice && (
        <div className={cn("rounded-row border px-2.5 py-2 text-meta", isUndoConflict ? "border-line-amber bg-amber-tint text-ink" : "border-line bg-canvas text-ink-2")}>
          <div className="flex items-center gap-1.5 font-medium text-ink">
            {isUndoConflict ? <Warning size={13.5} className="shrink-0 text-amber" /> : <CheckCircle size={13.5} className="shrink-0 text-green" />}
            <span>{item.undoNotice?.title ?? (isUndoConflict ? "检测到手工修改冲突：已保留你的改动并保存对照副本" : "全部已安全撤回")}</span>
          </div>
          {item.undoNotice?.detail && <p className="mt-1 text-micro leading-relaxed text-ink-2">{item.undoNotice.detail}</p>}
          {displayConflictPaths.length > 0 && (
            <ul className="mt-1.5 flex flex-col gap-0.5 font-mono text-micro text-ink-3">
              {displayConflictPaths.map((p) => <li key={p} className="break-all">对照副本：{p}</li>)}
            </ul>
          )}
        </div>
      )}

      {showActionError && (
        <div role="alert" className="flex items-start gap-1.5 rounded-row border border-line-danger bg-red-tint px-2.5 py-2 text-meta text-red">
          <Warning size={13.5} className="mt-0.5 shrink-0" />
          <span>{resolvedActionError ?? (effectiveStatus === "compensation_incomplete" ? "补偿未完成，请核查文件状态。" : "执行回滚，未提交改动。")}</span>
        </div>
      )}

      {showDecide && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            {isPendingCombinedC1 ? (
              <>
                <Button size="xs" variant="primary" data-action="entrust-confirm" disabled={effectiveBusy !== null} onClick={handleConfirmWithGrant}>
                  <Check size={12} />
                  <span>{effectiveBusy === "approve" ? "继续执行中…" : "确认托付并继续"}</span>
                </Button>
                <Button
                  size="xs"
                  variant="secondary"
                  data-action="once-only-confirm"
                  disabled={effectiveBusy !== null}
                  onClick={() => void runAction("approve", onApproveOnceOnly ?? onApprove)}
                >
                  <span>只做这一次</span>
                </Button>
              </>
            ) : (
              <Button size="xs" variant="primary" data-action="once-confirm" disabled={effectiveBusy !== null} onClick={() => void runAction("approve", onApprove)}>
                <Check size={12} />
                <span>{effectiveBusy === "approve" ? "继续执行中…" : isProposalExpired ? "仅本次并继续" : "确认并继续"}</span>
              </Button>
            )}
            <Button size="xs" variant="ghost" data-action="once-reject" disabled={effectiveBusy !== null} onClick={() => void runAction("reject", onReject)}>
              <X size={12} />
              <span>{effectiveBusy === "reject" ? "取消中…" : "取消"}</span>
            </Button>
          </div>
          <p className="text-micro leading-relaxed text-ink-4">
            {isPendingCombinedC1
              ? "确认后会直接完成本次改动并开启上述目录持续托付；也可以只做这一次，或取消不执行。"
              : "确认后会直接应用以上改动并继续当前任务；取消不执行改动。"}
          </p>
        </>
      )}

      {canRevokeLiveGrant && activeLiveGrant && onRevokeGrant && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line-soft pt-2">
          <span className="text-micro text-ink-4">收回权限仅停用后续自动处理，不撤回已保存改动</span>
          <Button
            size="xs"
            variant="secondary"
            data-action="revoke-grant"
            disabled={revokeBusy || effectiveBusy !== null}
            onClick={() => void onRevokeGrant(activeLiveGrant.id)}
          >
            <X size={12} />
            <span>{revokeBusy ? "收回中…" : "收回目录权限"}</span>
          </Button>
        </div>
      )}

      {item.canUndo && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-micro text-ink-4">
            {settledWithGrant
              ? isGrantRevoked
                ? "撤回仅恢复本次本地改动（目录持续托付已收回）"
                : isGrantExpired
                  ? "撤回仅恢复本次本地改动（目录持续托付已到期）"
                  : "撤回仅恢复本次本地改动，不影响目录持续托付"
              : hasUncertainGrantProvenance
                ? "撤回仅恢复本次本地改动"
                : "仅本次放行（未开启长期目录授权）"}
          </span>
          <Button size="xs" variant="secondary" data-action="once-undo" disabled={effectiveBusy !== null} onClick={() => void runAction("undo", onUndo)}>
            <ArrowCounterClockwise size={12} />
            <span>{effectiveBusy === "undo" ? "撤回中…" : "撤回改动"}</span>
          </Button>
        </div>
      )}
    </section>
  );
});
