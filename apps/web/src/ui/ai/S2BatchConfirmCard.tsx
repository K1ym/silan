import { memo, useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowCounterClockwise, Check, CheckCircle, GitDiff, Warning, X } from "@/ui/icons";
import { extractS2WakeRejected, resumeS2Fiber, undoS2Batch } from "@/api/s2Api";
import { useS2BatchQuery } from "@/hooks/useV05DomainQueries";
import { queryKeys } from "@/lib/queryKeys";
import { describeBatchUndoOutcome, describeS2Status, formatHarnessLabel, parseUnifiedDiffLines, type BatchUndoCopy } from "@/lib/s2TimelineSummary";
import type { BatchCoEditManifest, S2FiberResumeOutcome, S2WakeRejectedOutcome } from "@/lib/v05Contracts";
import type { ConversationTurn } from "@/types/domain";
import { Badge } from "@/ui/Badge";
import { Button } from "@/ui/Button";
import { S2ExecutionTimeline } from "@/ui/ai/S2ExecutionTimeline";
import { cn } from "@/lib/cn";

type DiffTab = { id: string; label: string; diff: string; bytesChanged: number };

function buildDiffTabs(m: BatchCoEditManifest): DiffTab[] {
  return [
    ...m.files.map((f) => ({ id: `file:${f.path}`, label: `文件 · ${f.path}`, diff: f.unifiedDiff, bytesChanged: f.bytesChanged })),
    ...m.notes.map((n) => ({ id: `note:${n.noteId}`, label: `动态笔记 · ${n.title || n.noteId}`, diff: n.unifiedDiff, bytesChanged: n.bytesChanged })),
  ];
}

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

/** Unified Batch Co-Edit Confirmation & Atomic Undo Card (`F-06.01`). */
export const S2BatchConfirmCard = memo(function S2BatchConfirmCard({
  spaceId, batchId, batch = null, compact = false, defaultContinueRun = false, onResume, onNotify,
}: {
  spaceId: string; batchId?: string; batch?: BatchCoEditManifest | null; compact?: boolean;
  defaultContinueRun?: boolean;
  onResume?: (approved: boolean, reason?: string, continueRun?: boolean) => Promise<S2FiberResumeOutcome | void> | void;
  onNotify?: (msg: string) => void;
}) {
  const queryClient = useQueryClient();
  const batchQuery = useS2BatchQuery(spaceId, batchId ?? null, { enabled: !batch && Boolean(spaceId && batchId) });
  const manifest = batch ?? batchQuery.data ?? null;

  const [activeIdx, setActiveIdx] = useState(0);
  const [continueRun, setContinueRun] = useState(defaultContinueRun);
  const [busy, setBusy] = useState<"approve" | "reject" | "undo" | null>(null);
  const [wakeRejected, setWakeRejected] = useState<S2WakeRejectedOutcome | null>(null);
  const [undoCopy, setUndoCopy] = useState<BatchUndoCopy | null>(null);
  const [localStatus, setLocalStatus] = useState<BatchCoEditManifest["status"] | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const tabs = useMemo(() => (manifest ? buildDiffTabs(manifest) : []), [manifest]);

  useEffect(() => { setLocalStatus(null); }, [manifest?.batchId, manifest?.status, manifest?.updatedAtMs]);

  if (!manifest) {
    return batchQuery.isLoading ? <div className="rounded-row border border-line-soft bg-canvas px-3 py-2 text-meta text-ink-3">正在载入批量改动详情…</div> : null;
  }

  const effectiveStatus = localStatus ?? manifest.status;
  const statusInfo = describeS2Status(effectiveStatus);
  const safeIdx = Math.min(activeIdx, Math.max(0, tabs.length - 1));
  const activeTab = tabs[safeIdx] ?? null;
  const diffLines = activeTab ? parseUnifiedDiffLines(activeTab.diff) : [];
  const totalTargets = manifest.files.length + manifest.notes.length;

  const invalidateRelated = () => Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.s2Batches(spaceId) }),
    queryClient.invalidateQueries({ queryKey: queryKeys.s2Batch(spaceId, manifest.batchId) }),
    queryClient.invalidateQueries({ queryKey: queryKeys.trustCells(spaceId) }),
    queryClient.invalidateQueries({ queryKey: queryKeys.spaceSnapshot(spaceId) }),
  ]);

  const handleDecision = async (approved: boolean) => {
    if (!manifest.fiberId || busy) return;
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
    if (busy) return;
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

  const displayConflictPaths = undoCopy?.conflictPaths.length ? undoCopy.conflictPaths : manifest.conflictPaths;
  const isConflict = undoCopy?.kind === "conflict" || effectiveStatus === "undo_partial_conflict";

  return (
    <section
      aria-label="批量共改确认卡"
      className={cn("rounded-card border bg-surface", effectiveStatus === "staged" ? "border-line-amber" : "border-line", compact ? "p-2.5" : "p-3.5")}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5 text-ui font-medium text-ink">
          <GitDiff size={14} className={effectiveStatus === "staged" ? "shrink-0 text-amber" : "shrink-0 text-ink-3"} />
          <span className="truncate">{manifest.summary || `批量共改 ${totalTargets} 份对象`}</span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <span className="font-mono text-micro text-ink-3 tabular-nums">{totalTargets} 份对象</span>
          <Badge tone={statusInfo.tone} pill>{statusInfo.label}</Badge>
        </div>
      </div>

      {tabs.length > 0 && (
        <div className="mt-2.5">
          <div className="flex gap-1 overflow-x-auto pb-1 [scrollbar-width:none]" role="tablist" aria-label="改动对象列表">
            {tabs.map((tab, idx) => (
              <button
                key={tab.id} type="button" role="tab" aria-selected={idx === safeIdx} onClick={() => setActiveIdx(idx)}
                className={cn("h-6.5 shrink-0 rounded-control px-2 text-meta transition-colors", idx === safeIdx ? "bg-hover-2 font-medium text-ink" : "text-ink-3 hover:bg-hover hover:text-ink")}
              >{tab.label}</button>
            ))}
          </div>
          {activeTab && (
            <div className="mt-1.5 max-h-48 overflow-auto rounded-row border border-line-soft bg-canvas font-mono text-micro">
              {diffLines.length > 0 ? diffLines.map((line, i) => (
                <div
                  key={i}
                  className={cn("flex gap-2 whitespace-pre-wrap break-all px-2.5 py-0.5 leading-relaxed", line.kind === "add" && "bg-green-tint text-green", line.kind === "del" && "bg-red-tint text-red", line.kind === "hunk" && "bg-inset text-ink-3", line.kind === "ctx" && "text-ink-2")}
                >
                  <span className="w-3 shrink-0 select-none text-center opacity-75">{line.kind === "add" ? "+" : line.kind === "del" ? "-" : line.kind === "hunk" ? "@" : " "}</span>
                  <span className="min-w-0 flex-1">{line.text}</span>
                </div>
              )) : <div className="px-2.5 py-2 text-ink-3">本次共改包含 {activeTab.bytesChanged} 字节更新。</div>}
            </div>
          )}
        </div>
      )}

      {wakeRejected && (
        <div className="mt-2.5 flex items-start gap-1.5 rounded-row border border-line-amber bg-amber-tint px-2.5 py-2 text-meta text-ink">
          <Warning size={13.5} className="mt-0.5 shrink-0 text-amber" />
          <span>确认点已失效或已被处理（当前状态：{wakeRejected.wakeState}{wakeRejected.reason ? `，${wakeRejected.reason}` : ""}）。</span>
        </div>
      )}

      {(undoCopy || effectiveStatus === "undone" || effectiveStatus === "undo_partial_conflict") && (
        <div className={cn("mt-2.5 rounded-row border px-2.5 py-2 text-meta", isConflict ? "border-line-amber bg-amber-tint text-ink" : "border-line bg-canvas text-ink-2")}>
          <div className="flex items-center gap-1.5 font-medium text-ink">
            {isConflict ? <Warning size={13.5} className="shrink-0 text-amber" /> : <CheckCircle size={13.5} className="shrink-0 text-green" />}
            <span>{undoCopy?.title ?? (isConflict ? "检测到手工修改冲突：已保留你的改动并保存对照副本" : "全部已安全撤回")}</span>
          </div>
          {undoCopy?.detail && <p className="mt-1 text-micro leading-relaxed text-ink-2">{undoCopy.detail}</p>}
          {displayConflictPaths.length > 0 && (
            <ul className="mt-1.5 flex flex-col gap-0.5 font-mono text-micro text-ink-3">
              {displayConflictPaths.map((p) => <li key={p} className="break-all">对照副本：{p}</li>)}
            </ul>
          )}
        </div>
      )}

      {(errMsg || effectiveStatus === "rolled_back" || effectiveStatus === "compensation_incomplete") && (
        <div role="alert" className="mt-2.5 flex items-start gap-1.5 rounded-row border border-line-danger bg-red-tint px-2.5 py-2 text-meta text-red">
          <Warning size={13.5} className="mt-0.5 shrink-0" />
          <span>{errMsg ?? (effectiveStatus === "compensation_incomplete" ? "补偿未完成，请核查文件状态。" : "执行回滚，未提交改动。")}</span>
        </div>
      )}

      <div className="mt-2.5 flex flex-wrap items-center justify-end gap-1.5">
        {effectiveStatus === "staged" && manifest.fiberId && !wakeRejected && (
          <>
            <label className="mr-auto inline-flex cursor-pointer items-center gap-1.5 text-micro text-ink-3 select-none hover:text-ink">
              <input type="checkbox" checked={continueRun} onChange={(e) => setContinueRun(e.target.checked)} className="size-3.5 accent-accent" />
              <span>批准后自动继续执行</span>
            </label>
            <Button size="xs" variant="secondary" disabled={busy !== null} onClick={() => void handleDecision(false)}>
              <X size={12} /><span>{busy === "reject" ? "拒绝中…" : "拒绝改动"}</span>
            </Button>
            <Button size="xs" variant="primary" disabled={busy !== null} onClick={() => void handleDecision(true)}>
              <Check size={12} /><span>{busy === "approve" ? "执行中…" : "批准并执行"}</span>
            </Button>
          </>
        )}
        {effectiveStatus === "committed" && (
          <Button size="xs" variant="secondary" disabled={busy !== null} onClick={() => void handleUndo()}>
            <ArrowCounterClockwise size={12} /><span>{busy === "undo" ? "撤回中…" : "一键撤回本轮全部改动"}</span>
          </Button>
        )}
      </div>
    </section>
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