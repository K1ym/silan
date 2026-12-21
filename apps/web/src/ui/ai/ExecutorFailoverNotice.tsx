import { ArrowsClockwise, X } from "@/ui/icons";
import { formatHarnessLabel } from "@/lib/s2TimelineSummary";
import type { ExecutorFailoverEvent } from "@/types/domain";
import { Badge } from "@/ui/Badge";
import { IconButton } from "@/ui/IconButton";
import { cn } from "@/lib/cn";

const REASON_LABELS: Record<string, string> = {
  quota_exhausted: "当前通道额度已用尽",
  rate_limited: "上游请求频率受限",
  overloaded: "当前通道负载过高",
  binary_unavailable: "本地执行器暂不可用",
  auth_expired: "通道凭据已过期",
};

export function describeFailoverReason(reason: string): string {
  const key = reason.trim().toLowerCase();
  return REASON_LABELS[key] ?? (reason.trim() || "当前通道不可用");
}

/**
 * Calm floating or inline receipt when Silan seamlessly hands off execution
 * across 4-CLI / S2 executors (`executor.failover`).
 */
export function ExecutorFailoverNotice({
  event,
  onDismiss,
  variant = "floating",
  offsetForSiblingToast = false,
}: {
  event: ExecutorFailoverEvent | null;
  onDismiss?: () => void;
  variant?: "floating" | "inline";
  offsetForSiblingToast?: boolean;
}) {
  if (!event) return null;

  const fromLabel = formatHarnessLabel(event.fromHarness);
  const toLabel = formatHarnessLabel(event.toHarness);
  const reasonCopy = describeFailoverReason(event.reason);

  return (
    <aside
      role="status"
      aria-live="polite"
      data-executor-failover={event.id}
      style={variant === "floating" && offsetForSiblingToast ? { bottom: "7.5rem" } : undefined}
      className={cn(
        variant === "floating"
          ? "silan-auto-receipt anim-fade-up p-3.5"
          : "mat-card-subtle rounded-card border border-line-accent bg-accent-tint px-3 py-2.5",
      )}
    >
      <div className="flex items-start justify-between gap-2.5">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5 text-ui font-medium text-ink">
            <ArrowsClockwise size={13.5} className="shrink-0 text-accent-ink" />
            <span>已自动切换执行通道</span>
            <Badge tone="accent" mono pill>
              {fromLabel} → {toLabel}
            </Badge>
          </div>
          <p className="mt-1 text-meta leading-relaxed text-ink-2">
            原因：{reasonCopy}。上下文与约束已无损接续，无需重复输入。
          </p>
        </div>
        {onDismiss && (
          <IconButton size="xs" aria-label="关闭切换回执" onClick={onDismiss}>
            <X size={13} />
          </IconButton>
        )}
      </div>
    </aside>
  );
}
