import { ArrowClockwise } from "../icons";
import { cn } from "../lib/cn";

export const STOP_REASON_HINTS: Readonly<Record<string, string>> = {
  toolUse: "（模型请求了工具调用，未附带额外正文）",
  length: "（输出已达长度上限）",
  aborted: "（生成已中止）",
  error: "（模型响应中断）",
  stop: "",
  end_turn: "",
};

export function emptyReplyHint(stopReason?: string): string {
  if (!stopReason) return "";
  return stopReason in STOP_REASON_HINTS ? STOP_REASON_HINTS[stopReason]! : "（生成已提前结束）";
}

export type EmptyReplyNoticeProps = {
  turnId?: string;
  stopReason?: string;
  disabled?: boolean;
  message?: string;
  retryLabel?: string;
  onRetry?: () => void;
  onRetryTurn?: (turnId: string) => void;
  className?: string;
};

/**
 * Calm inline notice when a turn finishes without prose output,
 * showing a domain-neutral `stopReason` hint and an interactive Retry control only when enabled.
 */
export function EmptyReplyNotice({
  turnId,
  stopReason,
  disabled = false,
  message = "本轮未返回正文回复",
  retryLabel = "重新生成",
  onRetry,
  onRetryTurn,
  className,
}: EmptyReplyNoticeProps) {
  const handleRetry = onRetry
    ? () => onRetry()
    : onRetryTurn
      ? () => onRetryTurn(turnId ?? "")
      : undefined;

  return (
    <div
      role="status"
      className={cn(
        "flex items-center justify-between gap-3 rounded-row border border-line-soft border-l-2 border-l-line-strong bg-canvas px-3 py-2 text-meta text-ink-3",
        className,
      )}
    >
      <span>
        {message}
        {emptyReplyHint(stopReason)}
      </span>
      {handleRetry && !disabled && (
        <button
          type="button"
          onClick={handleRetry}
          className="inline-flex h-6.5 shrink-0 items-center gap-1 rounded-control border border-line-strong bg-surface px-2.5 text-meta font-medium text-ink transition-colors hover:bg-hover"
        >
          <ArrowClockwise size={12.5} />
          <span>{retryLabel}</span>
        </button>
      )}
    </div>
  );
}
