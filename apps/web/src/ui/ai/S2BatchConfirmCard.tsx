import { memo, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { BatchConfirmCard, type BatchConfirmItem } from "@silan/ui/ai";
import { undoS2Batch } from "@/api/s2Api";
import type { SpendSummaryResponse } from "@/api/silanTypes";
import type { SpaceSnapshotResponse, WorkspaceBootstrapResponse } from "@/api/workspaceTypes";
import {
  evictStaleS2BatchCache, getS2DecisionState, purgeShreddedS2Cache, useCardGrantRevoke, useS2Decision,
} from "@/hooks/useS2Decision";
import { useS2BatchQuery } from "@/hooks/useV05DomainQueries";
import { redactAllSecrets } from "@/lib/promptHelpers";
import { queryKeys } from "@/lib/queryKeys";
import {
  classifyS2BatchQueryError, describeS2ResumeReceipt, hasAmbiguousBatchOutcome,
  type S2ResumeReceipt, type S2ResumeReceiptContext,
} from "@/lib/s2ResumeOutcome";
import { describeBatchUndoOutcome, describeS2Status, type BatchUndoCopy } from "@/lib/s2TimelineSummary";
import type { BatchCoEditManifest, S2FiberResumeOutcome, S2WakeRejectedOutcome, WorkspaceGrantDecision } from "@/lib/v05Contracts";
import { describeBatchCardStatus, hasValidBatchGrantProposal, isEligibleOnceInlineBatch, resolveBatchGrantLookup } from "@/ui/ai/s2GrantProposal";
import { S2OnceConfirmCard } from "@/ui/ai/S2OnceConfirmCard";

export { S2TurnAttachment } from "@/ui/ai/S2TurnAttachment";

export function describeBatchResumeOutcome(
  res: S2FiberResumeOutcome,
  opts?: S2ResumeReceiptContext,
): {
  nextStatus: BatchCoEditManifest["status"] | null; toast: string; failureNotice: string | null;
  infoNotice: string | null; wakeRejected: S2WakeRejectedOutcome | null; receipt: S2ResumeReceipt;
} {
  const receipt = describeS2ResumeReceipt(res, opts);
  return {
    nextStatus: receipt.action.nextBatchStatus, toast: receipt.toast, failureNotice: receipt.failureNotice,
    infoNotice: receipt.infoNotice, wakeRejected: receipt.action.wakeRejected, receipt,
  };
}

/** Connected S2 batch adapter wiring shared `useS2Decision` + queries/undo/revoke APIs to `@silan/ui/ai` or A3 inline card. */
export const S2BatchConfirmCard = memo(function S2BatchConfirmCard({
  spaceId, batchId, batch = null, expectedFiberId = null, compact = false, defaultContinueRun = false, conversationInline = false, onResume, onNotify,
}: {
  spaceId: string; batchId?: string; batch?: BatchCoEditManifest | null; expectedFiberId?: string | null;
  compact?: boolean; defaultContinueRun?: boolean; conversationInline?: boolean;
  onResume?: (
    approved: boolean, reason?: string, continueRun?: boolean, grantDecision?: WorkspaceGrantDecision,
  ) => Promise<S2FiberResumeOutcome | void> | void;
  onNotify?: (msg: string) => void;
}) {
  const queryClient = useQueryClient();
  const [undoBusy, setUndoBusy] = useState(false);
  const [undoCopy, setUndoCopy] = useState<BatchUndoCopy | null>(null);
  const [localStatus, setLocalStatus] = useState<BatchCoEditManifest["status"] | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const [undoShredded, setUndoShredded] = useState(false);

  const bootstrapQuery = useQuery<WorkspaceBootstrapResponse | null>({
    queryKey: queryKeys.workspaceBootstrap, enabled: false, staleTime: Infinity,
    queryFn: () => queryClient.getQueryData<WorkspaceBootstrapResponse>(queryKeys.workspaceBootstrap) ?? null,
  });
  const spaceSnapshotQuery = useQuery<SpaceSnapshotResponse | null>({
    queryKey: spaceId ? queryKeys.spaceSnapshot(spaceId) : (["spaceSnapshot", "__none__"] as const), enabled: false, staleTime: Infinity,
    queryFn: () => (spaceId ? (queryClient.getQueryData<SpaceSnapshotResponse>(queryKeys.spaceSnapshot(spaceId)) ?? null) : null),
  });
  const spendQuery = useQuery<SpendSummaryResponse | null>({
    queryKey: queryKeys.spend, enabled: false, staleTime: Infinity,
    queryFn: () => queryClient.getQueryData<SpendSummaryResponse>(queryKeys.spend) ?? null,
  });

  const preShredded = Boolean(getS2DecisionState(queryClient, spaceId, batch?.fiberId ?? expectedFiberId)?.error?.shouldClearStaleDisplay);
  const batchQuery = useS2BatchQuery(spaceId, batchId ?? null, { enabled: !batch && Boolean(spaceId && batchId) && !preShredded && !undoShredded });
  const batchQueryErr = useMemo(() => (!batch && batchQuery.isError ? classifyS2BatchQueryError(batchQuery.error) : null), [batch, batchQuery.isError, batchQuery.error]);
  const manifest = batch ?? (batchQueryErr && batchQueryErr.kind !== "error" ? null : (batchQuery.data ?? null));
  const decision = useS2Decision(spaceId, manifest?.fiberId ?? expectedFiberId ?? null);
  const decisionState = decision.state;

  const targetKey = `${spaceId}\0${batchId ?? manifest?.batchId ?? ""}`;
  const targetKeyRef = useRef(targetKey);
  targetKeyRef.current = targetKey;

  useEffect(() => { setLocalStatus(null); }, [manifest?.batchId, manifest?.status, manifest?.updatedAtMs]);
  useEffect(() => { setUndoCopy(null); setErrMsg(null); setUndoShredded(false); }, [spaceId, batchId, manifest?.batchId]);
  useEffect(() => {
    if (!batchQueryErr || !spaceId) return;
    if (batchQueryErr.kind === "shredded") {
      purgeShreddedS2Cache(queryClient, spaceId, { fiberId: expectedFiberId, batchId, detail: batchQueryErr.detail });
    } else if ((batchQueryErr.kind === "gone" || batchQueryErr.kind === "forbidden") && batchId) {
      evictStaleS2BatchCache(queryClient, spaceId, batchId);
    }
  }, [batchQueryErr, queryClient, spaceId, batchId, expectedFiberId]);

  const invalidateRelated = () => Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.s2Batches(spaceId) }),
    ...(manifest ? [queryClient.invalidateQueries({ queryKey: queryKeys.s2Batch(spaceId, manifest.batchId) })] : []),
    queryClient.invalidateQueries({ queryKey: queryKeys.trustCells(spaceId) }),
    queryClient.invalidateQueries({ queryKey: queryKeys.spaceSnapshot(spaceId) }),
  ]);

  const handleDecision = async (approved: boolean, continueRun = false, grantDecision?: WorkspaceGrantDecision, explicitOnceOnly = false) => {
    if (!manifest?.fiberId || undoBusy || decision.isSubmitting || decision.isDisabled) return;
    if (expectedFiberId && manifest.fiberId !== expectedFiberId) return;
    if (hasAmbiguousBatchOutcome(manifest)) return;
    setErrMsg(null);
    const reason = approved ? undefined : "用户拒绝本次批量共改";
    const result = await decision.submit({
      batchId: manifest.batchId, approved, reason, continueRun: approved ? continueRun : false,
      grantDecision: approved ? grantDecision : undefined, explicitOnceOnly: approved && !grantDecision ? explicitOnceOnly : false,
      entrySource: conversationInline ? "inline_card" : "workbench", customResume: onResume,
    });
    if (result.deduplicated) return;
    if (result.error) { onNotify?.(result.error.toast); return; }
    if (result.receipt) onNotify?.(result.receipt.toast);
  };

  const handleUndo = async () => {
    if (!manifest || undoBusy || decision.isSubmitting) return;
    const reqKey = targetKeyRef.current;
    setUndoBusy(true); setErrMsg(null);
    try {
      const res = await undoS2Batch(spaceId, manifest.batchId);
      if (targetKeyRef.current !== reqKey) return;
      const copy = describeBatchUndoOutcome(res);
      setUndoCopy(copy); setLocalStatus(res.status);
      await invalidateRelated(); onNotify?.(copy.title);
    } catch (err) {
      if (targetKeyRef.current !== reqKey) return;
      const errInfo = classifyS2BatchQueryError(err);
      if (errInfo?.kind === "shredded") {
        setUndoShredded(true);
        purgeShreddedS2Cache(queryClient, spaceId, { fiberId: manifest.fiberId, batchId: manifest.batchId, detail: errInfo.detail });
        onNotify?.("相关数据已彻底遗忘，已停止并清理失效确认项");
        return;
      }
      const msg = err instanceof Error ? err.message : "撤回失败";
      setErrMsg(msg); onNotify?.(`一键撤回失败：${msg}`);
    } finally {
      if (targetKeyRef.current === reqKey) setUndoBusy(false);
    }
  };

  const useOnceInline = isEligibleOnceInlineBatch({
    conversationInline, spaceId, manifest, bootstrap: bootstrapQuery.data, spaceSnapshot: spaceSnapshotQuery.data,
  });
  const workbenchGrantBlocked = !conversationInline && hasValidBatchGrantProposal({
    spaceId, manifest, bootstrap: bootstrapQuery.data, spaceSnapshot: spaceSnapshotQuery.data,
  });
  const settledBatchStatus = localStatus ?? (manifest?.status !== "staged" ? manifest?.status : decisionState?.receipt?.action.nextBatchStatus);
  const grantLookup = resolveBatchGrantLookup({
    useOnceInline, manifest, settledStatus: settledBatchStatus,
    inSessionCreatedGrantId: decisionState?.grantOutcome?.status === "created" ? decisionState.grantOutcome.grantId : null,
    hasInSessionDecision: Boolean(decisionState), expectedFiberId, disabled: preShredded || undoShredded,
  });
  const { grantState, revokeBusy, revokeResult, grantsShredded, handleRevokeGrant } = useCardGrantRevoke({
    spaceId, ...grantLookup, bootstrap: bootstrapQuery.data, spaceSnapshot: spaceSnapshotQuery.data, onNotify,
  });

  const isShredded = Boolean(decisionState?.error?.shouldClearStaleDisplay) || batchQueryErr?.kind === "shredded" || undoShredded || grantsShredded;
  const isBatchGone = batchQueryErr?.kind === "gone" || batchQueryErr?.kind === "forbidden";
  const wakeWarningCopy = useMemo(() => {
    const errorInfo = decisionState?.error ?? null;
    const receipt = decisionState?.receipt ?? null;
    if (errorInfo && (errorInfo.kind === "wake_rejected" || errorInfo.kind === "already_settled" || errorInfo.kind === "not_found")) {
      return redactAllSecrets(errorInfo.notice).cleaned;
    }
    if (receipt?.action.kind === "wake_rejected") return `${redactAllSecrets(receipt.combinedText).cleaned}。`;
    return workbenchGrantBlocked ? "该确认项包含目录持续托付提案，请在当前对话内的确认卡中处理。" : null;
  }, [decisionState, workbenchGrantBlocked]);
  const infoNoticeCopy = useMemo(
    () => (decisionState?.receipt?.infoNotice ? redactAllSecrets(decisionState.receipt.infoNotice).cleaned : null),
    [decisionState],
  );
  const actionErrorCopy = useMemo(() => {
    if (!manifest || isShredded || isBatchGone) return null;
    const errorInfo = decisionState?.error ?? null;
    const hasFiberMismatch = Boolean(expectedFiberId && manifest.fiberId && manifest.fiberId !== expectedFiberId);
    if (errMsg) return errMsg;
    if (errorInfo && (errorInfo.kind === "conflict" || errorInfo.kind === "unknown_outcome" || errorInfo.kind === "error")) {
      return redactAllSecrets(errorInfo.notice).cleaned;
    }
    if (decisionState?.receipt?.action.isNegativeOrFailed && decisionState.receipt.action.kind !== "rejected" && decisionState.receipt.action.kind !== "wake_rejected") {
      return redactAllSecrets(decisionState.receipt.action.detail || decisionState.receipt.action.label).cleaned;
    }
    if (batchQueryErr?.kind === "error") return redactAllSecrets(batchQueryErr.notice).cleaned;
    if (hasAmbiguousBatchOutcome(manifest)) return "检测到结果未知的改动，请先核对原件状态，勿重复提交或盲目撤回。";
    if (hasFiberMismatch) return "待确认批次与当前暂停点不一致，已停止直接操作，请刷新核对。";
    return null;
  }, [manifest, isShredded, isBatchGone, decisionState, errMsg, batchQueryErr, expectedFiberId]);

  const item = useMemo<BatchConfirmItem | null>(() => {
    if (!manifest || isShredded || isBatchGone) return null;
    const receipt = decisionState?.receipt ?? null;
    const effectiveStatus = localStatus ?? (manifest.status !== "staged" ? manifest.status : (receipt?.action.nextBatchStatus ?? manifest.status));
    const statusInfo = describeBatchCardStatus(effectiveStatus, describeS2Status(effectiveStatus));
    const totalTargets = manifest.files.length + manifest.notes.length;
    const hasFiberMismatch = Boolean(expectedFiberId && manifest.fiberId && manifest.fiberId !== expectedFiberId);
    const hasAmbiguous = hasAmbiguousBatchOutcome(manifest);
    const wakeRejectedCopy = wakeWarningCopy ?? infoNoticeCopy;
    const errorCopy = actionErrorCopy ?? (receipt?.failureNotice ? redactAllSecrets(receipt.failureNotice).cleaned : null);
    return {
      batchId: manifest.batchId, summary: manifest.summary || `批量共改 ${totalTargets} 份对象`, totalTargets,
      status: effectiveStatus, statusLabel: statusInfo.label, statusTone: statusInfo.tone,
      canDecide: effectiveStatus === "staged" && Boolean(manifest.fiberId) && !hasFiberMismatch && !hasAmbiguous && !batchQueryErr && !decision.isSubmitting && !decision.isDisabled && !wakeRejectedCopy && !workbenchGrantBlocked,
      canUndo: effectiveStatus === "committed" && !hasAmbiguous && !batchQueryErr,
      tabs: [
        ...manifest.files.map((f) => ({ id: `file:${f.path}`, label: `文件 · ${f.path}`, diff: f.unifiedDiff, bytesChanged: f.bytesChanged })),
        ...manifest.notes.map((n) => ({ id: `note:${n.noteId}`, label: `动态笔记 · ${n.title || n.noteId}`, diff: n.unifiedDiff, bytesChanged: n.bytesChanged })),
      ],
      conflictPaths: manifest.conflictPaths,
      undoNotice: undoCopy ? { kind: undoCopy.kind, title: undoCopy.title, detail: undoCopy.detail, conflictPaths: undoCopy.conflictPaths } : null,
      wakeRejectedCopy, errorCopy,
    };
  }, [manifest, isShredded, isBatchGone, decisionState, decision.isSubmitting, decision.isDisabled, localStatus, undoCopy, actionErrorCopy, expectedFiberId, batchQueryErr, wakeWarningCopy, infoNoticeCopy, workbenchGrantBlocked]);

  if (useOnceInline && manifest && item) {
    return (
      <S2OnceConfirmCard
        item={item} manifest={manifest} bootstrap={bootstrapQuery.data} spaceSnapshot={spaceSnapshotQuery.data}
        spend={spendQuery.data} receipt={decisionState?.receipt ?? null}
        grantOutcome={decisionState?.grantOutcome ?? null} requestedGrantDecision={Boolean(decisionState?.requestedGrantDecision)}
        grantState={grantState} revokeBusy={revokeBusy} revokeResult={revokeResult}
        wakeWarningCopy={wakeWarningCopy} infoNoticeCopy={infoNoticeCopy} actionErrorCopy={actionErrorCopy}
        busyAction={undoBusy ? "undo" : decision.pendingAction}
        onApprove={() => handleDecision(true, true)}
        onApproveOnceOnly={() => handleDecision(true, true, undefined, true)}
        onApproveWithGrant={(proposalDigestSha256) => handleDecision(true, true, { mode: "entrust", proposalDigestSha256 })}
        onRevokeGrant={handleRevokeGrant}
        onReject={() => handleDecision(false, false)} onUndo={handleUndo}
      />
    );
  }

  return (
    <BatchConfirmCard
      item={item} loading={!isShredded && !isBatchGone && batchQuery.isLoading} compact={compact}
      defaultContinueRun={defaultContinueRun} busyAction={undoBusy ? "undo" : decision.pendingAction}
      onApprove={(cont) => handleDecision(true, cont)} onReject={() => handleDecision(false, false)} onUndo={handleUndo}
    />
  );
});
