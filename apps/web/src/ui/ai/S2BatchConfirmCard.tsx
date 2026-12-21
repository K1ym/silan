import { memo, useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Badge } from "@silan/ui/core";
import { BatchConfirmCard, type BatchConfirmItem } from "@silan/ui/ai";
import { extractS2WakeRejected, resumeS2Fiber, undoS2Batch } from "@/api/s2Api";
import { useS2BatchQuery } from "@/hooks/useV05DomainQueries";
import { queryKeys } from "@/lib/queryKeys";
import { describeBatchUndoOutcome, describeS2Status, formatHarnessLabel, type BatchUndoCopy } from "@/lib/s2TimelineSummary";
import type { BatchCoEditManifest, S2FiberResumeOutcome, S2WakeRejectedOutcome } from "@/lib/v05Contracts";
import type { ConversationTurn } from "@/types/domain";
import { S2ExecutionTimeline } from "@/ui/ai/S2ExecutionTimeline";

export function describeBatchResumeOutcome(res: S2FiberResumeOutcome): {
  nextStatus: BatchCoEditManifest["status"] | null; toast: string; failureNotice: string | null; wakeRejected: S2WakeRejectedOutcome | null;
} {
  if (res.status === "committed") return { nextStatus: "committed", toast: "已批准并完成本轮批量改动", failureNotice: null, wakeRejected: null };
  if (res.status === "confirmed") return { nextStatus: "committed", toast: "已确认并完成处理", failureNotice: null, wakeRejected: null };
  if (res.status === "rejected") return { nextStatus: "rejected", toast: "已拒绝本轮批量改动", failureNotice: null, wakeRejected: null };
  if (res.status === "rolled_back") return { nextStatus: "rolled_back", toast: "执行回滚，未提交改动", failureNotice: res.error ? `执行回滚，未提交改动：${res.error}` : "执行回滚，未提交改动。", wakeRejected: null };
  if (res.status === "compensation_incomplete") return { nextStatus: "compensation_incomplete", toast: "补偿未完成，请核查文件状态", failureNotice: res.error ? `补偿未完成，请核查文件状态：${res.error}` : "补偿未完成，请核查文件状态。", wakeRejected: null };
  if (res.status === "wake_rejected") return { nextStatus: null, toast: "该确认请求已失效或已被处理", failureNotice: null, wakeRejected: res };
  return { nextStatus: "staged", toast: "仍处于等待确认状态", failureNotice: res.error ?? null, wakeRejected: null };
}

/** Connected S2 batch adapter wiring queries & resume/undo APIs to pure `@silan/ui/ai` `BatchConfirmCard`. */
export const S2BatchConfirmCard = memo(function S2BatchConfirmCard({
  spaceId, batchId, batch = null, compact = false, defaultContinueRun = false, onResume, onNotify,
}: {
  spaceId: string; batchId?: string; batch?: BatchCoEditManifest | null; compact?: boolean; defaultContinueRun?: boolean;
  onResume?: (approved: boolean, reason?: string, continueRun?: boolean) => Promise<S2FiberResumeOutcome | void> | void;
  onNotify?: (msg: string) => void;
}) {
  const queryClient = useQueryClient();
  const batchQuery = useS2BatchQuery(spaceId, batchId ?? null, { enabled: !batch && Boolean(spaceId && batchId) });
  const manifest = batch ?? batchQuery.data ?? null;

  const [busy, setBusy] = useState<"approve" | "reject" | "undo" | null>(null);
  const [wakeRejected, setWakeRejected] = useState<S2WakeRejectedOutcome | null>(null);
  const [undoCopy, setUndoCopy] = useState<BatchUndoCopy | null>(null);
  const [localStatus, setLocalStatus] = useState<BatchCoEditManifest["status"] | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  useEffect(() => { setLocalStatus(null); }, [manifest?.batchId, manifest?.status, manifest?.updatedAtMs]);

  const invalidateRelated = () => Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.s2Batches(spaceId) }),
    ...(manifest ? [queryClient.invalidateQueries({ queryKey: queryKeys.s2Batch(spaceId, manifest.batchId) })] : []),
    queryClient.invalidateQueries({ queryKey: queryKeys.trustCells(spaceId) }),
    queryClient.invalidateQueries({ queryKey: queryKeys.spaceSnapshot(spaceId) }),
  ]);

  const handleDecision = async (approved: boolean, continueRun = false) => {
    if (!manifest?.fiberId || busy) return;
    setBusy(approved ? "approve" : "reject"); setWakeRejected(null); setErrMsg(null);
    const reason = approved ? undefined : "用户拒绝本次批量共改";
    try {
      const res = onResume
        ? await onResume(approved, reason, approved ? continueRun : false)
        : await resumeS2Fiber(spaceId, manifest.fiberId, { approved, ...(reason ? { reason } : {}), ...(approved && continueRun ? { continueRun: true } : {}) });
      if (res) {
        const outcome = describeBatchResumeOutcome(res);
        if (outcome.wakeRejected) setWakeRejected(outcome.wakeRejected);
        if (outcome.nextStatus) setLocalStatus(outcome.nextStatus);
        if (outcome.failureNotice) setErrMsg(outcome.failureNotice);
        onNotify?.(outcome.toast);
      }
      await invalidateRelated();
    } catch (err) {
      const rej = extractS2WakeRejected(err);
      if (rej) { setWakeRejected(rej); onNotify?.("该确认请求已失效或已被处理"); }
      else { const msg = err instanceof Error ? err.message : "操作失败"; setErrMsg(msg); onNotify?.(`批量确认处理失败：${msg}`); }
    } finally { setBusy(null); }
  };

  const handleUndo = async () => {
    if (!manifest || busy) return;
    setBusy("undo"); setErrMsg(null);
    try {
      const res = await undoS2Batch(spaceId, manifest.batchId);
      const copy = describeBatchUndoOutcome(res);
      setUndoCopy(copy); setLocalStatus(res.status);
      await invalidateRelated(); onNotify?.(copy.title);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "撤回失败";
      setErrMsg(msg); onNotify?.(`一键撤回失败：${msg}`);
    } finally { setBusy(null); }
  };

  const item = useMemo<BatchConfirmItem | null>(() => {
    if (!manifest) return null;
    const effectiveStatus = localStatus ?? manifest.status;
    const statusInfo = describeS2Status(effectiveStatus);
    const totalTargets = manifest.files.length + manifest.notes.length;
    return {
      batchId: manifest.batchId,
      summary: manifest.summary || `批量共改 ${totalTargets} 份对象`,
      totalTargets,
      status: effectiveStatus,
      statusLabel: statusInfo.label,
      statusTone: statusInfo.tone,
      canDecide: effectiveStatus === "staged" && Boolean(manifest.fiberId) && !wakeRejected,
      canUndo: effectiveStatus === "committed",
      tabs: [
        ...manifest.files.map((f) => ({ id: `file:${f.path}`, label: `文件 · ${f.path}`, diff: f.unifiedDiff, bytesChanged: f.bytesChanged })),
        ...manifest.notes.map((n) => ({ id: `note:${n.noteId}`, label: `动态笔记 · ${n.title || n.noteId}`, diff: n.unifiedDiff, bytesChanged: n.bytesChanged })),
      ],
      conflictPaths: manifest.conflictPaths,
      undoNotice: undoCopy ? { kind: undoCopy.kind, title: undoCopy.title, detail: undoCopy.detail, conflictPaths: undoCopy.conflictPaths } : null,
      wakeRejectedCopy: wakeRejected ? `确认点已失效或已被处理（当前状态：${wakeRejected.wakeState}${wakeRejected.reason ? `，${wakeRejected.reason}` : ""}）。` : null,
      errorCopy: errMsg,
    };
  }, [manifest, localStatus, wakeRejected, undoCopy, errMsg]);

  return (
    <BatchConfirmCard
      item={item}
      loading={batchQuery.isLoading}
      compact={compact}
      defaultContinueRun={defaultContinueRun}
      busyAction={busy}
      onApprove={(cont) => handleDecision(true, cont)}
      onReject={() => handleDecision(false, false)}
      onUndo={handleUndo}
    />
  );
});

/** Compact S2 harness badge, timeline, and batch cards for committed agent turns. */
export const S2TurnAttachment = memo(function S2TurnAttachment({
  turn, onNotify,
}: {
  turn: Extract<ConversationTurn, { role: "agent" }>; onNotify?: (msg: string) => void;
}) {
  const hasTimeline = Boolean(turn.s2Trace || turn.suspendedFiberId);
  const batchIds = turn.batchIds ?? [];
  const hasHarness = Boolean(turn.executedHarness);
  if (!hasTimeline && batchIds.length === 0 && !hasHarness) return null;
  return (
    <div className="flex flex-col gap-2">
      {hasHarness && !hasTimeline && <Badge tone="neutral" mono>执行器 · {formatHarnessLabel(turn.executedHarness)}</Badge>}
      {hasTimeline && (
        <S2ExecutionTimeline
          trace={turn.s2Trace ?? null} harness={turn.executedHarness ?? turn.speakerHarness ?? "s2"}
          spaceId={turn.turnSpaceId ?? null} suspendedFiberId={turn.suspendedFiberId ?? null} onNotify={onNotify}
        />
      )}
      {turn.turnSpaceId && batchIds.map((bid) => <S2BatchConfirmCard key={bid} spaceId={turn.turnSpaceId!} batchId={bid} compact onNotify={onNotify} />)}
    </div>
  );
});
