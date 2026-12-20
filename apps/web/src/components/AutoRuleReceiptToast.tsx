import { useEffect, useState } from "react";
import { ArrowCounterClockwise, CheckCircle, Pause, Warning, X } from "@/ui/icons";
import { undoSpaceFile } from "@/api/executionApi";
import { freezeTrustCell } from "@/api/governanceApi";
import type { UndoFileOutcome } from "@/lib/v04Contracts";
import { Button } from "@/ui/Button";
import { IconButton } from "@/ui/IconButton";
import { cn } from "@/lib/cn";

export type AutoRuleReceiptEvent = {
  id: string;
  effectId: string;
  cellId?: string | null;
  spaceId: string;
  targetPath?: string | null;
  summary?: string;
  receivedAtMs: number;
};

export interface UndoOutcomeCopy {
  kind: "undone" | "pending" | "conflict";
  title: string;
  detail: string;
  conflictPath?: string;
}

/** Pure interpreter for all 3 daemon `UndoFileOutcome` variants (`Undone`, `PendingApproval`, `ConflictPreservedUserEdit`). */
export function describeUndoOutcome(outcome: UndoFileOutcome): UndoOutcomeCopy {
  if (outcome.status === "Undone") {
    return {
      kind: "undone",
      title: "已撤回本次自动改动",
      detail: outcome.restoredAction === "deleted_created_file"
        ? `已移除自动新建的文件：${outcome.targetPath}`
        : `已无损恢复文件原内容：${outcome.targetPath}`,
    };
  }
  if (outcome.status === "PendingApproval") {
    return {
      kind: "pending",
      title: "撤回动作已进入待确认",
      detail: `涉及 ${outcome.targetPath} 的撤回请求需要你确认后才会生效。`,
    };
  }
  return {
    kind: "conflict",
    title: "已保留你的手工编辑",
    detail: `检测到 ${outcome.targetPath} 已有最新手工修改，原文件未被覆盖；撤回版本已另存至 ${outcome.conflictPath}。`,
    conflictPath: outcome.conflictPath,
  };
}

const RECEIPT_WINDOW_SEC = 8;

export function AutoRuleReceiptToast({
  event,
  onDismiss,
  onUndone,
  onFrozen,
  onNotify,
}: {
  event: AutoRuleReceiptEvent | null;
  onDismiss: () => void;
  onUndone?: (outcome: UndoFileOutcome) => void;
  onFrozen?: (cellId: string) => void;
  onNotify?: (msg: string) => void;
}) {
  const [remainingSec, setRemainingSec] = useState(RECEIPT_WINDOW_SEC);
  const [paused, setPaused] = useState(false);
  const [busy, setBusy] = useState<"undo" | "freeze" | null>(null);
  const [frozen, setFrozen] = useState(false);
  const [outcomeCopy, setOutcomeCopy] = useState<UndoOutcomeCopy | null>(null);
  const [targetPathOverride, setTargetPathOverride] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    setRemainingSec(RECEIPT_WINDOW_SEC);
    setPaused(false);
    setBusy(null);
    setFrozen(false);
    setOutcomeCopy(null);
    setTargetPathOverride(null);
    setErrorMsg(null);
  }, [event?.id]);

  const timerHold = paused || busy !== null || outcomeCopy?.kind === "conflict";

  useEffect(() => {
    if (!event || timerHold) return;
    if (remainingSec <= 0) {
      onDismiss();
      return;
    }
    const id = window.setTimeout(() => setRemainingSec((s) => Math.max(0, s - 1)), 1000);
    return () => window.clearTimeout(id);
  }, [event, timerHold, remainingSec, onDismiss]);

  if (!event) return null;

  const displayTarget = targetPathOverride ?? event.targetPath ?? null;
  const headline =
    outcomeCopy?.title ??
    (frozen
      ? "已冻结此自动规则"
      : event.summary || (displayTarget ? `已按自动规则更新 ${displayTarget}` : "已静默执行一条自动规则"));

  const handleUndo = async () => {
    if (busy) return;
    setBusy("undo");
    setErrorMsg(null);
    try {
      const outcome = await undoSpaceFile(event.spaceId, { effectId: event.effectId });
      const copy = describeUndoOutcome(outcome);
      setOutcomeCopy(copy);
      setTargetPathOverride(outcome.targetPath);
      onUndone?.(outcome);
      onNotify?.(copy.title);
      if (copy.kind !== "conflict") setRemainingSec(3);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "撤回失败";
      setErrorMsg(msg);
      onNotify?.(`撤回改动失败：${msg}`);
    } finally {
      setBusy(null);
    }
  };

  const handleFreeze = async () => {
    if (!event.cellId || busy) return;
    setBusy("freeze");
    setErrorMsg(null);
    try {
      await freezeTrustCell(event.cellId, { unfreeze: false });
      setFrozen(true);
      onFrozen?.(event.cellId);
      onNotify?.("已冻结此自动规则，后续同类动作将先向你确认");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "冻结失败";
      setErrorMsg(msg);
      onNotify?.(`冻结自动规则失败：${msg}`);
    } finally {
      setBusy(null);
    }
  };

  return (
    <aside
      role="status"
      aria-live="polite"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocusCapture={() => setPaused(true)}
      onBlurCapture={() => setPaused(false)}
      className="silan-auto-receipt anim-fade-up p-3.5"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 text-ui font-medium text-ink">
            {outcomeCopy?.kind === "conflict" ? <Warning size={14} className="shrink-0 text-amber" />
              : outcomeCopy?.kind === "undone" ? <CheckCircle size={14} className="shrink-0 text-green" />
                : <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-accent" />}
            <span className="break-words">{headline}</span>
          </div>
          {!outcomeCopy && (
            <p className="mt-1 text-meta text-ink-3">
              {displayTarget && <span className="break-all font-mono">{displayTarget} · </span>}
              <span>{timerHold ? "已暂停倒计时" : `剩余 ${remainingSec} 秒可一键撤回`}</span>
            </p>
          )}
        </div>
        <IconButton size="xs" aria-label="关闭自动规则回执" onClick={onDismiss}><X size={13.5} /></IconButton>
      </div>

      {outcomeCopy && (
        <div className={cn("mt-2.5 border-l-2 bg-canvas px-2.5 py-2 text-meta leading-relaxed text-ink-2", outcomeCopy.kind === "conflict" ? "border-amber" : "border-line-strong")}>
          <p className="break-words">{outcomeCopy.detail}</p>
          {outcomeCopy.kind === "conflict" && outcomeCopy.conflictPath && (
            <div className="mt-1.5 flex flex-col gap-0.5 text-micro text-ink-3">
              {displayTarget && <div className="break-all font-mono">原文件（保留）：{displayTarget}</div>}
              <div className="break-all font-mono text-ink-2">撤回副本：{outcomeCopy.conflictPath}</div>
            </div>
          )}
        </div>
      )}

      {errorMsg && <p className="mt-2 text-meta text-red">{errorMsg}</p>}

      <div className="mt-3 flex flex-wrap items-center gap-1.5">
        {outcomeCopy === null && (
          <Button size="xs" variant="primary" disabled={busy !== null} onClick={() => void handleUndo()}>
            <ArrowCounterClockwise size={12} /><span>{busy === "undo" ? "撤回中…" : "撤回改动"}</span>
          </Button>
        )}
        {event.cellId && !frozen && (
          <Button size="xs" variant="secondary" disabled={busy !== null} onClick={() => void handleFreeze()}>
            <Pause size={12} /><span>{busy === "freeze" ? "冻结中…" : "冻结此自动规则"}</span>
          </Button>
        )}
        <Button size="xs" variant="quiet" onClick={onDismiss}>关闭</Button>
      </div>
    </aside>
  );
}
