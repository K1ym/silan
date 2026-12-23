import { memo, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ExecutionTimeline, formatRuntimeNoticeLabel,
  type ExecutionNoticeItem, type ExecutionStepItem, type SettledTimelineCopy,
} from "@silan/ui/ai";
import { extractS2WakeRejected } from "@/api/s2Api";
import { SilanApiError } from "@/api/silanClient";
import type { SpaceSnapshotResponse, WorkspaceBootstrapResponse } from "@/api/workspaceTypes";
import { s2FiberQueryKey, useS2Decision } from "@/hooks/useS2Decision";
import { useS2BatchQuery } from "@/hooks/useV05DomainQueries";
import { redactAllSecrets } from "@/lib/promptHelpers";
import { queryKeys } from "@/lib/queryKeys";
import {
  classifyS2BatchQueryError, describeS2ResumeReceipt, hasAmbiguousBatchOutcome,
  type S2ResumeReceipt, type S2ResumeReceiptContext,
} from "@/lib/s2ResumeOutcome";
import { describeS2Status, formatHarnessLabel, formatS2ToolLabel, isS2ToolName, summarizeS2Trace } from "@/lib/s2TimelineSummary";
import type { BatchCoEditManifest, S2ExecutionTrace, S2FiberReadSummary, S2FiberResumeOutcome } from "@/lib/v05Contracts";
import type { S2LiveToolStep, S2RuntimeNotice } from "@/lib/v055Contracts";
import type { AgentToolCall } from "@/types/domain";
import { evaluateC2GrantFiber, evaluateC3GrantRevokeFiber, hasValidBatchGrantProposal, isEligibleOnceInlineBatch } from "@/ui/ai/s2GrantProposal";
import { resolveToolDisplayName } from "@/ui/ai/ToolChips";

export function describeTimelineResumeOutcome(
  res: S2FiberResumeOutcome, note = "", opts?: Omit<S2ResumeReceiptContext, "note">,
): SettledTimelineCopy & { toast: string; receipt: S2ResumeReceipt } {
  const receipt = describeS2ResumeReceipt(res, { ...opts, note });
  return { status: receipt.timelineSettledStatus, text: receipt.combinedText, toast: receipt.toast, receipt };
}

function mapStepStatus(raw: string): ExecutionStepItem["status"] {
  if (raw === "running" || raw === "working") return "running";
  if (raw === "done" || raw === "completed" || raw === "ok") return "done";
  if (raw === "error" || raw === "failed" || raw === "blocked") return "error";
  return "waiting";
}

/** Connected S2 adapter wiring shared `useS2Decision` Query state to pure `@silan/ui/ai` `ExecutionTimeline`. */
export const S2ExecutionTimeline = memo(function S2ExecutionTimeline({
  trace = null, liveTools = [], liveSteps = [], runtimeNotice = null, isStreaming = false,
  harness = "s2", spaceId = null, suspendedFiberId = null, batchId = null, batchIds, conversationInline = false, onNotify, onFiberResumed,
}: {
  trace?: S2ExecutionTrace | null; liveTools?: readonly AgentToolCall[]; liveSteps?: readonly S2LiveToolStep[];
  runtimeNotice?: S2RuntimeNotice | null; isStreaming?: boolean; harness?: string | null;
  spaceId?: string | null; suspendedFiberId?: string | null; batchId?: string | null;
  batchIds?: readonly string[]; conversationInline?: boolean;
  onNotify?: (msg: string) => void; onFiberResumed?: () => void;
}) {
  const queryClient = useQueryClient();
  const fiberId = suspendedFiberId ?? trace?.suspendedFiberId ?? null;
  const allBatchIds = useMemo(() => {
    const out: string[] = [];
    for (const id of [batchId, ...(batchIds ?? []), ...(trace?.batchIds ?? [])]) {
      if (id && !out.includes(id)) out.push(id);
    }
    return out;
  }, [batchId, batchIds, trace?.batchIds]);
  const primaryBatchId = allBatchIds.length > 0 ? allBatchIds[0] : null;
  const linkedBatchId = fiberId ? (batchId ?? (allBatchIds.length === 1 ? allBatchIds[0] : null)) : null;

  const decision = useS2Decision(spaceId, fiberId);
  const decisionState = decision.state;
  const primaryBatchQuery = useS2BatchQuery(spaceId, primaryBatchId, { enabled: false });
  const bootstrapQuery = useQuery<WorkspaceBootstrapResponse | null>({
    queryKey: queryKeys.workspaceBootstrap, enabled: false, staleTime: Infinity,
    queryFn: () => queryClient.getQueryData<WorkspaceBootstrapResponse>(queryKeys.workspaceBootstrap) ?? null,
  });
  const spaceSnapshotQuery = useQuery<SpaceSnapshotResponse | null>({
    queryKey: spaceId ? queryKeys.spaceSnapshot(spaceId) : (["spaceSnapshot", "__none__"] as const), enabled: false, staleTime: Infinity,
    queryFn: () => (spaceId ? (queryClient.getQueryData<SpaceSnapshotResponse>(queryKeys.spaceSnapshot(spaceId)) ?? null) : null),
  });
  const fiberQuery = useQuery<S2FiberReadSummary | null>({
    queryKey: spaceId && fiberId ? s2FiberQueryKey(spaceId, fiberId) : (["s2Fiber", "__none__"] as const), enabled: false, staleTime: Infinity,
    queryFn: () => (spaceId && fiberId ? (queryClient.getQueryData<S2FiberReadSummary>(s2FiberQueryKey(spaceId, fiberId)) ?? null) : null),
  });

  const linkedBatchErr = useMemo(
    () => (linkedBatchId && primaryBatchQuery.isError ? classifyS2BatchQueryError(primaryBatchQuery.error) : null),
    [linkedBatchId, primaryBatchQuery.isError, primaryBatchQuery.error],
  );
  const rawLinkedBatch = !linkedBatchErr && linkedBatchId ? (primaryBatchQuery.data ?? null) : null;
  const linkedBatchMismatch = Boolean(fiberId && rawLinkedBatch?.fiberId && rawLinkedBatch.fiberId !== fiberId);
  const linkedBatch = !linkedBatchMismatch ? rawLinkedBatch : null;
  const linkedBatchAmbiguous = hasAmbiguousBatchOutcome(linkedBatch);
  const linkedBatchSettledElsewhere = Boolean(fiberId && !decisionState && linkedBatch && linkedBatch.status !== "staged");
  const isLegacyFiberRouteMissing = Boolean(
    fiberQuery.isError && fiberQuery.error instanceof SilanApiError &&
    (fiberQuery.error.status === 405 || fiberQuery.error.status === 501 ||
      (fiberQuery.error.status === 404 && !/SuspendedFiberNotFound|FiberNotFound|SpaceNotFound/i.test(`${fiberQuery.error.code} ${fiberQuery.error.message}`))),
  );
  const fiberErr = useMemo(
    () => (fiberId && fiberQuery.isError && !isLegacyFiberRouteMissing ? classifyS2BatchQueryError(fiberQuery.error) : null),
    [fiberId, fiberQuery.isError, fiberQuery.error, isLegacyFiberRouteMissing],
  );
  const rawFiber = !fiberErr && fiberId ? (fiberQuery.data ?? null) : null;
  const fiberMismatch = Boolean(fiberId && rawFiber && (rawFiber.fiberId !== fiberId || (spaceId && rawFiber.spaceId !== spaceId)));
  const fiberSummary = !fiberMismatch ? rawFiber : null;
  const fiberSettledOrStale = Boolean(fiberId && fiberSummary && typeof fiberSummary.status === "string" && fiberSummary.status !== "suspended");
  const fiberInvalidated = Boolean(fiberId && spaceId && fiberSummary && queryClient.getQueryState(s2FiberQueryKey(spaceId, fiberId))?.isInvalidated);
  const queryFetching = primaryBatchQuery.fetchStatus === "fetching" || fiberQuery.fetchStatus === "fetching";

  const dedicatedCardOwnsFiber = useMemo(() => {
    if (!fiberId || !spaceId) return false;
    if (linkedBatch && linkedBatch.status === "staged") {
      if (isEligibleOnceInlineBatch({ conversationInline: true, spaceId, manifest: linkedBatch, bootstrap: bootstrapQuery.data, spaceSnapshot: spaceSnapshotQuery.data })) return true;
      if (hasValidBatchGrantProposal({ spaceId, manifest: linkedBatch, bootstrap: bootstrapQuery.data, spaceSnapshot: spaceSnapshotQuery.data })) return true;
    }
    if (fiberSummary) {
      if (evaluateC2GrantFiber({ conversationInline: true, spaceId, fiberId, fiber: fiberSummary, bootstrap: bootstrapQuery.data, spaceSnapshot: spaceSnapshotQuery.data }) !== null) return true;
      if (evaluateC3GrantRevokeFiber({ conversationInline: true, spaceId, fiberId, fiber: fiberSummary, bootstrap: bootstrapQuery.data, spaceSnapshot: spaceSnapshotQuery.data }) !== null) return true;
    }
    if (conversationInline && queryFetching) return true;
    return false;
  }, [fiberId, spaceId, linkedBatch, fiberSummary, queryFetching, bootstrapQuery.data, spaceSnapshotQuery.data, conversationInline]);

  const steps = useMemo<ExecutionStepItem[]>(() => {
    if (trace?.toolCalls?.length) {
      return trace.toolCalls.map((tc) => {
        const st = describeS2Status(tc.status);
        return { id: tc.callId || `step-${tc.stepIndex}`, title: formatS2ToolLabel(tc.toolName), status: mapStepStatus(tc.status), statusLabel: st.label, statusTone: st.tone, durationMs: tc.durationMs, isSandbox: tc.toolName === "sandbox_compute" };
      });
    }
    return liveTools.map((tc, idx) => {
      const st = describeS2Status(tc.status);
      return { id: tc.id ?? `${tc.name}-${idx}`, title: formatS2ToolLabel(tc.name), status: mapStepStatus(tc.status), statusLabel: st.label, statusTone: st.tone, outputPreview: tc.resultPreview, isSandbox: tc.name === "sandbox_compute" || Boolean(tc.resultPreview) };
    });
  }, [trace, liveTools]);

  const mappedLiveSteps = useMemo<ExecutionStepItem[]>(() =>
    liveSteps.map((s) => {
      const st = describeS2Status(s.status);
      return { id: s.callId, stepIndex: s.stepIndex, title: isS2ToolName(s.toolName) ? formatS2ToolLabel(s.toolName) : resolveToolDisplayName(s.toolName), status: mapStepStatus(s.status), statusLabel: st.label, statusTone: st.tone, startedAtMs: s.startedAtMs, endedAtMs: s.endedAtMs, durationMs: s.durationMs, outputPreview: s.outputPreview };
    }), [liveSteps]);

  const mappedNotice = useMemo<ExecutionNoticeItem | null>(
    () => runtimeNotice ? { label: formatRuntimeNoticeLabel(runtimeNotice.kind), detail: runtimeNotice.detail, attempt: runtimeNotice.attempt, maxAttempts: runtimeNotice.maxAttempts } : null,
    [runtimeNotice],
  );

  const wakeRejectedCopy = useMemo<string | null>(() => {
    const err = decisionState?.error;
    if (err && (err.kind === "wake_rejected" || err.kind === "already_settled" || err.kind === "shredded" || err.kind === "not_found")) return redactAllSecrets(err.notice).cleaned;
    if (decisionState?.receipt?.action.kind === "wake_rejected") return `${redactAllSecrets(decisionState.receipt.combinedText).cleaned}。`;
    if (!decisionState && linkedBatchErr && linkedBatchErr.kind !== "error") return redactAllSecrets(linkedBatchErr.notice).cleaned;
    if (linkedBatchSettledElsewhere && !linkedBatchAmbiguous && linkedBatch && linkedBatch.status !== "rolled_back" && linkedBatch.status !== "compensation_incomplete") {
      return "该确认点已在其他位置处理，当前批次状态已更新，请核对原件。";
    }
    if (!decision.isDisabled && fiberErr && fiberErr.kind !== "error") {
      return fiberErr.kind === "gone" ? "未找到该确认点，可能已失效或被清理。" : fiberErr.kind === "forbidden" ? "当前身份无权读取或操作该确认点。" : redactAllSecrets(fiberErr.notice).cleaned;
    }
    if (!decision.isDisabled && fiberSettledOrStale && fiberSummary) {
      return fiberSummary.status === "stale" ? "该确认点已过期或失效，无法继续操作，请刷新核对。" : "该确认点已在其他位置处理，当前状态已更新，请核对最新结果。";
    }
    return null;
  }, [decision.isDisabled, decisionState, fiberErr, fiberSettledOrStale, fiberSummary, linkedBatch, linkedBatchAmbiguous, linkedBatchErr, linkedBatchSettledElsewhere]);

  const settled = useMemo<SettledTimelineCopy | null>(() => {
    const receipt = decisionState?.receipt;
    if (receipt && receipt.action.kind !== "wake_rejected" && receipt.action.kind !== "still_staged") {
      return { status: receipt.timelineSettledStatus, text: redactAllSecrets(receipt.combinedText).cleaned };
    }
    const err = decisionState?.error;
    if (err && (err.kind === "conflict" || err.kind === "unknown_outcome" || err.kind === "error")) return { status: "failed", text: redactAllSecrets(err.notice).cleaned };
    if (!decisionState && linkedBatchMismatch) return { status: "failed", text: "待确认批次与当前暂停点不一致，已停止直接操作，请刷新核对。" };
    if (!decisionState && linkedBatchAmbiguous) return { status: "failed", text: "检测到结果未知的改动，请先核对原件状态，勿重复提交。" };
    if (!decisionState && linkedBatch && (linkedBatch.status === "rolled_back" || linkedBatch.status === "compensation_incomplete")) {
      return { status: "failed", text: linkedBatch.status === "compensation_incomplete" ? "补偿未完成，请核查文件状态。" : "执行回滚，未提交改动。" };
    }
    if (!decisionState && linkedBatchErr?.kind === "error") return { status: "failed", text: redactAllSecrets(linkedBatchErr.notice).cleaned };
    if (!decision.isDisabled && fiberMismatch) return { status: "failed", text: "待确认记录与当前暂停点不一致，已停止直接操作，请刷新核对。" };
    if (!decision.isDisabled && fiberErr?.kind === "error") return { status: "failed", text: redactAllSecrets(fiberErr.notice).cleaned };
    return null;
  }, [decision.isDisabled, decisionState, fiberErr, fiberMismatch, linkedBatch, linkedBatchAmbiguous, linkedBatchErr, linkedBatchMismatch]);

  const rawStatus = decision.isSubmitting ? "running"
    : decisionState?.receipt ? decisionState.receipt.timelineBadgeStatus
    : decisionState?.error ? (decisionState.error.kind === "already_settled" ? "paused" : "failed")
    : linkedBatchErr || linkedBatchAmbiguous || linkedBatchMismatch || fiberErr || fiberMismatch ? "failed"
    : linkedBatchSettledElsewhere && linkedBatch
      ? (linkedBatch.status === "rejected" || linkedBatch.status === "rolled_back" || linkedBatch.status === "compensation_incomplete" ? linkedBatch.status : "paused")
    : !decision.isDisabled && fiberSettledOrStale && fiberSummary
      ? (fiberSummary.status === "stale" ? "failed" : fiberSummary.status === "rejected" ? "rejected" : "paused")
    : fiberId ? "suspended" : isStreaming ? "running" : steps.some((s) => s.status === "error") ? "failed" : "completed";
  const statusInfo = describeS2Status(rawStatus);
  const summaryTools = liveTools.length > 0 ? liveTools : liveSteps.map((s) => ({ name: s.toolName }));
  const summaryLine = useMemo(() => {
    const base = summarizeS2Trace(trace, summaryTools);
    const hasBatchTool = Boolean(trace?.toolCalls?.some((c) => c.toolName === "files_patch_batch") || summaryTools.some((t) => t.name === "files_patch_batch"));
    if (!hasBatchTool || !/共改 \d+ 份对象/.test(base)) return base;
    let totalTargets = 0;
    let loadedBatches = 0;
    if (spaceId && allBatchIds.length > 0) {
      for (const bid of allBatchIds) {
        const m = bid === primaryBatchId ? (primaryBatchQuery.data ?? null) : (queryClient.getQueryData<BatchCoEditManifest>(queryKeys.s2Batch(spaceId, bid)) ?? null);
        if (m) { loadedBatches += 1; totalTargets += m.files.length + m.notes.length; }
      }
    }
    const standaloneNotes = trace?.toolCalls?.filter((c) => c.toolName === "note_patch_blocks").length ?? 0;
    if (allBatchIds.length > 0 && loadedBatches === allBatchIds.length && totalTargets + standaloneNotes > 0) {
      return base.replace(/共改 \d+ 份对象/, `共改 ${totalTargets + standaloneNotes} 份对象`);
    }
    return base.replace(/共改 (\d+) 份对象/, "批量共改 $1 组对象");
  }, [trace, summaryTools, spaceId, allBatchIds, primaryBatchId, primaryBatchQuery.data, queryClient]);

  const handleInterject = async (approved: boolean, note: string) => {
    if (!spaceId || !fiberId || dedicatedCardOwnsFiber || fiberSettledOrStale || fiberInvalidated || fiberMismatch || fiberErr || queryFetching) return;
    try {
      const result = await decision.submit({
        batchId: linkedBatchId, approved, reason: note || (approved ? undefined : "用户暂停并插话调整方向"),
        note, continueRun: false, entrySource: "timeline",
      });
      if (result.deduplicated) return;
      if (result.error) { onNotify?.(result.error.toast); return; }
      if (result.receipt) { onNotify?.(result.receipt.toast); onFiberResumed?.(); }
    } catch (err) {
      const rej = extractS2WakeRejected(err);
      if (rej) onNotify?.("该确认点已失效或已被处理");
      else onNotify?.(`操作失败：${err instanceof Error ? err.message : "未知错误"}`);
    }
  };

  return (
    <ExecutionTimeline
      summaryLine={summaryLine} statusLabel={statusInfo.label} statusTone={statusInfo.tone}
      harnessLabel={formatHarnessLabel(harness)} steps={steps} liveSteps={trace?.toolCalls?.length ? [] : mappedLiveSteps}
      notice={mappedNotice} isStreaming={isStreaming}
      canInterject={Boolean(
        fiberId && spaceId && !dedicatedCardOwnsFiber && !decision.isSubmitting && !decision.isDisabled &&
        !settled && !wakeRejectedCopy && !linkedBatchSettledElsewhere && !linkedBatchAmbiguous && !linkedBatchMismatch && !linkedBatchErr &&
        !fiberSettledOrStale && !fiberInvalidated && !fiberMismatch && !fiberErr && !queryFetching,
      )}
      wakeRejectedCopy={wakeRejectedCopy} settledCopy={settled} redactor={redactAllSecrets} onInterject={handleInterject}
    />
  );
});
