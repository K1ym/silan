import { useState } from "react";
import { Button } from "../../components/Button/Button.tsx";
import { DiffView } from "../../components/DiffView/DiffView.tsx";
import { Icon } from "../../components/Icon/Icon.tsx";
import { BaseCollapsible } from "../../primitives/BaseCollapsible.tsx";

export interface ApprovalSlipDiff {
  readonly path?: string;
  readonly diff: string;
}

export interface ApprovalSlipProps {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly scopeText: string;
  readonly actorLabel?: string;
  readonly status: "pending" | "approved" | "rejected" | "unknown";
  readonly busy?: boolean;
  readonly unifiedDiffs?: readonly ApprovalSlipDiff[];
  readonly onApprove: (note?: string) => void;
  readonly onApproveAndContinue?: (note?: string) => void;
  readonly onReject: (note?: string) => void;
}

export function ApprovalSlip({
  title,
  summary,
  scopeText,
  actorLabel,
  status,
  busy = false,
  unifiedDiffs,
  onApprove,
  onApproveAndContinue,
  onReject,
}: ApprovalSlipProps) {
  const [note, setNote] = useState("");
  const [showNoteInput, setShowNoteInput] = useState(false);
  const [diffsOpen, setDiffsOpen] = useState(status === "pending");
  const hasDiffs = Boolean(unifiedDiffs && unifiedDiffs.length > 0);

  return (
    <div className="rounded-card bg-surface border border-hairline overflow-hidden">
      <div className="px-4 py-3 border-b border-hairline flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          {status === "approved" ? (
            <Icon name="checkCircle" size="sm" className="text-accent shrink-0" />
          ) : status === "rejected" ? (
            <Icon name="x" size="sm" className="text-ink-muted shrink-0" />
          ) : (
            <span className="h-2 w-2 rounded-pill bg-confirm-dot shrink-0" />
          )}
          <span className="text-ui font-semibold text-ink truncate">{title}</span>
          {actorLabel ? (
            <span className="text-micro text-ink-muted truncate">· {actorLabel}</span>
          ) : null}
        </div>
        <span className="text-micro font-medium text-ink-muted shrink-0">
          {status === "pending"
            ? "等待确认"
            : status === "approved"
              ? "已允许"
              : status === "rejected"
                ? "已暂缓"
                : "状态未知"}
        </span>
      </div>

      <div className="px-4 py-3 space-y-2.5">
        <p className="text-ui text-ink-secondary">{summary}</p>
        <div className="text-micro text-ink-muted flex items-center gap-2">
          <Icon name="shield" size="sm" className="shrink-0 opacity-75" />
          <span>{scopeText}</span>
        </div>

        {hasDiffs && unifiedDiffs ? (
          <BaseCollapsible
            open={diffsOpen}
            onOpenChange={setDiffsOpen}
            className="pt-1"
            triggerClassName="inline-flex items-center gap-1.5 text-micro font-medium text-ink-secondary hover:text-ink transition-colors"
            trigger={
              <>
                <Icon
                  name={diffsOpen ? "chevronDown" : "chevronRight"}
                  size="sm"
                  className="text-ink-muted"
                />
                <Icon name="gitCompare" size="sm" className="text-ink-muted" />
                <span>
                  {diffsOpen ? "收起变更预览" : "查看变更预览"}（{unifiedDiffs.length}）
                </span>
              </>
            }
            panelClassName="pt-2 space-y-2 max-h-60 overflow-y-auto"
          >
            {unifiedDiffs.map((item, index) => (
              <DiffView
                key={item.path ?? `diff-${index}`}
                title={item.path ?? `变更 ${index + 1}`}
                unifiedDiff={item.diff}
              />
            ))}
          </BaseCollapsible>
        ) : null}
      </div>

      {status === "pending" ? (
        <div className="px-4 py-3 border-t border-hairline space-y-3">
          {showNoteInput ? (
            <input
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="附言（仅本次生效，不扩大授权）…"
              autoFocus
              className="w-full h-8 px-3 rounded-control bg-recessed text-caption text-ink placeholder:text-ink-muted outline-none focus:ring-1 focus:ring-accent"
            />
          ) : null}
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setShowNoteInput((v) => !v)}
              className="text-micro text-ink-muted hover:text-ink transition-colors cursor-pointer"
            >
              {showNoteInput ? "收起附言" : "添加附言"}
            </button>
            <div className="flex items-center gap-2">
              <Button variant="ghost" size="xs" disabled={busy} onClick={() => onReject(note.trim() || undefined)}>
                暂不执行
              </Button>
              {onApproveAndContinue ? (
                <>
                  <Button
                    variant="secondary"
                    size="xs"
                    className="rounded-pill px-3"
                    disabled={busy}
                    onClick={() => onApprove(note.trim() || undefined)}
                  >
                    允许本次操作
                  </Button>
                  <Button
                    variant="primary"
                    size="xs"
                    className="rounded-pill px-3"
                    disabled={busy}
                    onClick={() => onApproveAndContinue(note.trim() || undefined)}
                  >
                    允许并继续
                  </Button>
                </>
              ) : (
                <Button
                  variant="primary"
                  size="xs"
                  className="rounded-pill px-3"
                  disabled={busy}
                  onClick={() => onApprove(note.trim() || undefined)}
                >
                  允许本次操作
                </Button>
              )}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
