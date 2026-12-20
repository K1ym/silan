import { ArrowClockwise } from "@/ui/icons";

const STOP_REASON_HINTS: Record<string, string> = {
  toolUse: "（模型请求了工具调用，未附带额外正文）",
  length: "（输出已达长度上限）",
  aborted: "（生成已中止）",
  error: "（模型响应中断）",
  stop: "",
  end_turn: "",
};

export function emptyReplyHint(stopReason?: string): string {
  if (!stopReason) return "";
  return stopReason in STOP_REASON_HINTS ? STOP_REASON_HINTS[stopReason] : "（生成已提前结束）";
}

export function EmptyReplyNotice({
  turnId,
  stopReason,
  disabled = false,
  onRetryTurn,
}: {
  turnId: string;
  stopReason?: string;
  disabled?: boolean;
  onRetryTurn?: (turnId: string) => void;
}) {
  return (
    <div
      role="status"
      className="flex items-center justify-between gap-3 rounded-row border border-line-soft border-l-2 border-l-line-strong bg-canvas px-3 py-2 text-meta text-ink-3"
    >
      <span>本轮未返回正文回复{emptyReplyHint(stopReason)}</span>
      {onRetryTurn && !disabled && (
        <button
          type="button"
          onClick={() => onRetryTurn(turnId)}
          className="inline-flex h-6.5 shrink-0 items-center gap-1 rounded-control border border-line-strong bg-surface px-2.5 text-meta font-medium text-ink transition-colors hover:bg-hover"
        >
          <ArrowClockwise size={12.5} />
          <span>重新生成</span>
        </button>
      )}
    </div>
  );
}
