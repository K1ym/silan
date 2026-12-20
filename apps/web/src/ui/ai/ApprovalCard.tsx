import { useState } from "react";
import { CaretDown, CaretRight, Check, ShieldWarning, X } from "@/ui/icons";
import type { DaemonEffectSummary } from "@/api/silanTypes";
import { describeEffectState, summarizeEffectAction } from "@/lib/effectCopy";
import { Badge } from "@/ui/Badge";
import { Button } from "@/ui/Button";
import { cn } from "@/lib/cn";

export type ApprovalCardProps = {
  effect: DaemonEffectSummary;
  spaceName?: string | null;
  busy?: boolean;
  compact?: boolean;
  onAuthorize?: (effectId: string) => void;
  onCancel?: (effectId: string) => void;
  onSnooze?: (effectId: string) => void;
};

/**
 * Canonical Chinese External-Action Confirmation Card (`<= 160 LOC`).
 * Honestly separates `暂缓` (local snooze) from `取消` (explicit cancelEffect)
 * and renders `Authorized` clearly as in-progress rather than pending or confirmed.
 */
export function ApprovalCard({
  effect,
  spaceName,
  busy = false,
  compact = false,
  onAuthorize,
  onCancel,
  onSnooze,
}: ApprovalCardProps) {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const status = describeEffectState(effect.state);
  const summary = summarizeEffectAction(effect);
  const canDecide = status.actionable;
  const isAuthorized = effect.state === "Authorized";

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
            <Badge tone={status.tone}>
              {status.actionable && <ShieldWarning size={11} className="shrink-0" />}
              <span>{status.label}</span>
            </Badge>
            <span className="truncate text-ui font-medium text-ink">{summary.title}</span>
            {spaceName && (
              <span className="truncate text-meta text-ink-3">· {spaceName}</span>
            )}
          </div>

          <div className="mt-1 text-meta text-ink-3">{summary.subtitle}</div>

          {summary.target && (
            <div className="mt-1 truncate font-mono text-micro text-ink-2" title={summary.target}>
              {summary.target}
            </div>
          )}

          {isAuthorized && (
            <div className="mt-1.5 text-micro text-accent-ink">
              已获你的确认授权，正在等待执行回执，无需重复批准。
            </div>
          )}
        </div>

        {canDecide && (
          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            {onSnooze && (
              <Button
                variant="quiet"
                size={compact ? "xs" : "sm"}
                disabled={busy}
                onClick={() => onSnooze(effect.effectId)}
              >
                暂缓
              </Button>
            )}
            {onCancel && (
              <Button
                variant="ghost"
                size={compact ? "xs" : "sm"}
                disabled={busy}
                onClick={() => onCancel(effect.effectId)}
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
                onClick={() => onAuthorize(effect.effectId)}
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
          <div className="truncate">动作类型：{summary.title}（{status.label}）</div>
          {summary.target && <div className="mt-0.5 break-all font-mono">目标路径：{summary.target}</div>}
          {effect.outcomeDetail && <div className="mt-0.5">回执说明：{effect.outcomeDetail}</div>}
        </div>
      )}
    </div>
  );
}
