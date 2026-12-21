import { useState } from "react";
import { CaretDown, CaretRight, Check, ShieldWarning, X } from "../icons";
import { cn } from "../lib/cn";
import type { ApprovalItem } from "../lib/types";
import { Badge } from "../primitives/Badge";
import { Button } from "../primitives/Button";

export type ApprovalCardProps = {
  item: ApprovalItem;
  spaceName?: string | null;
  busy?: boolean;
  compact?: boolean;
  onAuthorize?: (id: string) => void;
  onCancel?: (id: string) => void;
  onSnooze?: (id: string) => void;
};

/**
 * Canonical Chinese External-Action Confirmation Card.
 * Honestly separates `暂缓` (local snooze) from `取消` (explicit cancel)
 * and renders in-progress authorized items clearly without repeating approval controls.
 */
export function ApprovalCard({
  item,
  spaceName,
  busy = false,
  compact = false,
  onAuthorize,
  onCancel,
  onSnooze,
}: ApprovalCardProps) {
  const [detailsOpen, setDetailsOpen] = useState(false);

  return (
    <div
      className={cn(
        compact
          ? "py-2.5 first:pt-0"
          : "mat-card rounded-drawer p-4",
      )}
    >
      <div className="flex flex-wrap items-start justify-between gap-2.5">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={item.statusTone}>
              {item.actionable && <ShieldWarning size={11} className="shrink-0" />}
              <span>{item.statusLabel}</span>
            </Badge>
            <span className="truncate text-ui font-medium text-ink">{item.title}</span>
            {spaceName && (
              <span className="truncate text-meta text-ink-3">· {spaceName}</span>
            )}
          </div>

          <div className="mt-1 text-meta text-ink-3">{item.subtitle}</div>

          {item.target && (
            <div className="mt-1 truncate font-mono text-micro text-ink-2" title={item.target}>
              {item.target}
            </div>
          )}

          {item.inProgress && (
            <div className="mt-1.5 text-micro text-accent-ink">
              已获你的确认授权，正在等待执行回执，无需重复批准。
            </div>
          )}
        </div>

        {item.actionable && (
          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            {onSnooze && (
              <Button
                variant="quiet"
                size={compact ? "xs" : "sm"}
                disabled={busy}
                onClick={() => onSnooze(item.id)}
              >
                暂缓
              </Button>
            )}
            {onCancel && (
              <Button
                variant="ghost"
                size={compact ? "xs" : "sm"}
                disabled={busy}
                onClick={() => onCancel(item.id)}
              >
                <X size={12.5} />
                <span>取消</span>
              </Button>
            )}
            {onAuthorize && (
              <Button
                variant="primary"
                size={compact ? "xs" : "sm"}
                disabled={busy}
                onClick={() => onAuthorize(item.id)}
              >
                <Check size={12.5} weight="bold" />
                <span>{busy ? "处理中…" : "确认执行"}</span>
              </Button>
            )}
          </div>
        )}
      </div>

      <button
        type="button"
        aria-expanded={detailsOpen}
        onClick={() => setDetailsOpen((v) => !v)}
        className="mt-2 inline-flex items-center gap-1 text-micro text-ink-4 transition-colors hover:text-ink-2"
      >
        {detailsOpen ? <CaretDown size={11} /> : <CaretRight size={11} />}
        <span>{detailsOpen ? "收起详情" : "查看详情"}</span>
      </button>

      {detailsOpen && (
        <div className="mt-1.5 rounded-row bg-canvas px-2.5 py-2 text-micro text-ink-3">
          <div className="truncate">动作类型：{item.title}（{item.statusLabel}）</div>
          {item.target && <div className="mt-0.5 break-all font-mono">目标路径：{item.target}</div>}
          {item.outcomeDetail && <div className="mt-0.5">回执说明：{item.outcomeDetail}</div>}
        </div>
      )}
    </div>
  );
}
