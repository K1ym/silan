import { memo, useEffect, useState } from "react";
import { ArrowCounterClockwise, Check, CheckCircle, GitDiff, Warning, X } from "../icons";
import { cn } from "../lib/cn";
import { parseUnifiedDiffLines } from "../lib/diffLines";
import type { BatchConfirmItem } from "../lib/types";
import { Badge } from "../primitives/Badge";
import { Button } from "../primitives/Button";

export type BatchConfirmAction = "approve" | "reject" | "undo";

export type BatchConfirmCardProps = {
  item: BatchConfirmItem | null;
  loading?: boolean;
  compact?: boolean;
  defaultContinueRun?: boolean;
  busyAction?: BatchConfirmAction | null;
  onApprove?: (continueRun: boolean) => Promise<void> | void;
  onReject?: () => Promise<void> | void;
  onUndo?: () => Promise<void> | void;
};

/** Unified Batch Co-Edit Confirmation & Atomic Undo Card (pure Props-Only). */
export const BatchConfirmCard = memo(function BatchConfirmCard({
  item,
  loading = false,
  compact = false,
  defaultContinueRun = false,
  busyAction = null,
  onApprove,
  onReject,
  onUndo,
}: BatchConfirmCardProps) {
  const [activeIdx, setActiveIdx] = useState(0);
  const [continueRun, setContinueRun] = useState(defaultContinueRun);
  const [localBusy, setLocalBusy] = useState<BatchConfirmAction | null>(null);
  const [localStatus, setLocalStatus] = useState<string | null>(null);

  useEffect(() => {
    setLocalStatus(null);
  }, [item?.batchId, item?.status]);

  if (!item) {
    return loading ? (
      <div className="rounded-row border border-line-soft bg-canvas px-3 py-2 text-meta text-ink-3">
        正在载入批量改动详情…
      </div>
    ) : null;
  }

  const effectiveBusy = busyAction ?? localBusy;
  const effectiveStatus = localStatus ?? item.status;
  const tabs = item.tabs;
  const safeIdx = Math.min(activeIdx, Math.max(0, tabs.length - 1));
  const activeTab = tabs[safeIdx] ?? null;
  const diffLines = activeTab ? parseUnifiedDiffLines(activeTab.diff) : [];

  const displayConflictPaths = item.undoNotice?.conflictPaths?.length
    ? item.undoNotice.conflictPaths
    : (item.conflictPaths ?? []);
  const isConflict = item.undoNotice?.kind === "conflict" || effectiveStatus === "undo_partial_conflict";
  const showUndoNotice = Boolean(item.undoNotice) || effectiveStatus === "undone" || effectiveStatus === "undo_partial_conflict";
  const showError = Boolean(item.errorCopy) || effectiveStatus === "rolled_back" || effectiveStatus === "compensation_incomplete";
  const isStaged = effectiveStatus === "staged";
  const showDecide = item.canDecide && !item.wakeRejectedCopy;

  const runAction = async (kind: BatchConfirmAction, fn?: () => Promise<void> | void) => {
    if (!fn || effectiveBusy !== null) return;
    setLocalBusy(kind);
    try {
      await fn();
    } catch {
      /* caller surfaces error via item.errorCopy / item.wakeRejectedCopy */
    } finally {
      setLocalBusy(null);
    }
  };

  return (
    <section
      aria-label="批量共改确认卡"
      className={cn(
        "rounded-card border bg-surface",
        isStaged ? "border-line-amber" : "border-line",
        compact ? "p-2.5" : "p-3.5",
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5 text-ui font-medium text-ink">
          <GitDiff size={14} className={isStaged ? "shrink-0 text-amber" : "shrink-0 text-ink-3"} />
          <span className="truncate">{item.summary || `批量共改 ${item.totalTargets} 份对象`}</span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <span className="font-mono text-micro text-ink-3 tabular-nums">{item.totalTargets} 份对象</span>
          <Badge tone={item.statusTone} pill>{item.statusLabel}</Badge>
        </div>
      </div>

      {tabs.length > 0 && (
        <div className="mt-2.5">
          <div className="flex gap-1 overflow-x-auto pb-1 [scrollbar-width:none]" role="tablist" aria-label="改动对象列表">
            {tabs.map((tab, idx) => (
              <button
                key={tab.id} type="button" role="tab" aria-selected={idx === safeIdx} onClick={() => setActiveIdx(idx)}
                className={cn(
                  "h-6.5 shrink-0 rounded-control px-2 text-meta transition-colors",
                  idx === safeIdx ? "bg-hover-2 font-medium text-ink" : "text-ink-3 hover:bg-hover hover:text-ink",
                )}
              >
                {tab.label}
              </button>
            ))}
          </div>
          {activeTab && (
            <div className="mt-1.5 max-h-48 overflow-auto rounded-row border border-line-soft bg-canvas font-mono text-micro">
              {diffLines.length > 0 ? diffLines.map((line, i) => (
                <div
                  key={i}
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
              )) : <div className="px-2.5 py-2 text-ink-3">本次共改包含 {activeTab.bytesChanged} 字节更新。</div>}
            </div>
          )}
        </div>
      )}

      {item.wakeRejectedCopy && (
        <div className="mt-2.5 flex items-start gap-1.5 rounded-row border border-line-amber bg-amber-tint px-2.5 py-2 text-meta text-ink">
          <Warning size={13.5} className="mt-0.5 shrink-0 text-amber" />
          <span>{item.wakeRejectedCopy}</span>
        </div>
      )}

      {showUndoNotice && (
        <div className={cn("mt-2.5 rounded-row border px-2.5 py-2 text-meta", isConflict ? "border-line-amber bg-amber-tint text-ink" : "border-line bg-canvas text-ink-2")}>
          <div className="flex items-center gap-1.5 font-medium text-ink">
            {isConflict ? <Warning size={13.5} className="shrink-0 text-amber" /> : <CheckCircle size={13.5} className="shrink-0 text-green" />}
            <span>{item.undoNotice?.title ?? (isConflict ? "检测到手工修改冲突：已保留你的改动并保存对照副本" : "全部已安全撤回")}</span>
          </div>
          {item.undoNotice?.detail && <p className="mt-1 text-micro leading-relaxed text-ink-2">{item.undoNotice.detail}</p>}
          {displayConflictPaths.length > 0 && (
            <ul className="mt-1.5 flex flex-col gap-0.5 font-mono text-micro text-ink-3">
              {displayConflictPaths.map((p) => <li key={p} className="break-all">对照副本：{p}</li>)}
            </ul>
          )}
        </div>
      )}

      {showError && (
        <div role="alert" className="mt-2.5 flex items-start gap-1.5 rounded-row border border-line-danger bg-red-tint px-2.5 py-2 text-meta text-red">
          <Warning size={13.5} className="mt-0.5 shrink-0" />
          <span>{item.errorCopy ?? (effectiveStatus === "compensation_incomplete" ? "补偿未完成，请核查文件状态。" : "执行回滚，未提交改动。")}</span>
        </div>
      )}

      <div className="mt-2.5 flex flex-wrap items-center justify-end gap-1.5">
        {showDecide && (
          <>
            <label className="mr-auto inline-flex cursor-pointer items-center gap-1.5 text-micro text-ink-3 select-none hover:text-ink">
              <input type="checkbox" checked={continueRun} onChange={(e) => setContinueRun(e.target.checked)} className="size-3.5 accent-accent" />
              <span>批准后自动继续执行</span>
            </label>
            <Button size="xs" variant="secondary" disabled={effectiveBusy !== null} onClick={() => void runAction("reject", onReject)}>
              <X size={12} /><span>{effectiveBusy === "reject" ? "拒绝中…" : "拒绝改动"}</span>
            </Button>
            <Button size="xs" variant="primary" disabled={effectiveBusy !== null} onClick={() => void runAction("approve", onApprove ? () => onApprove(continueRun) : undefined)}>
              <Check size={12} /><span>{effectiveBusy === "approve" ? "执行中…" : "批准并执行"}</span>
            </Button>
          </>
        )}
        {item.canUndo && (
          <Button size="xs" variant="secondary" disabled={effectiveBusy !== null} onClick={() => void runAction("undo", onUndo)}>
            <ArrowCounterClockwise size={12} /><span>{effectiveBusy === "undo" ? "撤回中…" : "一键撤回本轮全部改动"}</span>
          </Button>
        )}
      </div>
    </section>
  );
});
