import { SilanUiIcon } from "../brand/SilanUiIcon";
import { ArrowCounterClockwise, Check } from "../icons";
import { cn } from "../lib/cn";
import { Badge } from "../primitives/Badge";

export type MarginNoteStatus = "pending" | "accepted" | "dismissed";

export interface MarginNoteCardProps {
  id?: string;
  title?: string;
  status?: MarginNoteStatus;
  authorLabel?: string;
  body: string;
  rationale?: string | null;
  evidenceQuote?: string | null;
  anchorLabel?: string | null;
  dismissCount?: number;
  archiveThreshold?: number;
  busy?: boolean;
  compact?: boolean;
  acceptLabel?: string;
  dismissLabel?: string;
  restoreLabel?: string;
  onAccept?: () => Promise<void> | void;
  onDismiss?: () => Promise<void> | void;
  onRestore?: () => Promise<void> | void;
  onLocateAnchor?: () => void;
  className?: string;
}

/**
 * Pure Props-Only Quiet Margin Note Card (`边注`).
 * Supports `"pending" | "accepted" | "dismissed"` lifecycle states, rationale/evidence excerpts,
 * 2-dismiss auto-archive feedback, and compact popover density.
 */
export function MarginNoteCard({
  id,
  title,
  status = "pending",
  authorLabel = "Silan 边注",
  body,
  rationale,
  evidenceQuote,
  anchorLabel,
  dismissCount = 0,
  archiveThreshold = 2,
  busy = false,
  compact = false,
  acceptLabel = "采纳",
  dismissLabel = "暂不需要",
  restoreLabel = "恢复边注",
  onAccept,
  onDismiss,
  onRestore,
  onLocateAnchor,
  className,
}: MarginNoteCardProps) {
  const isPending = status === "pending";
  const isAccepted = status === "accepted";
  const isDismissed = status === "dismissed";
  const isAutoArchived = dismissCount >= archiveThreshold;
  const rationaleText = rationale?.trim() || evidenceQuote?.trim() || null;

  const statusTone = isPending ? "amber" : isAccepted ? "green" : "neutral";
  const statusLabel = isPending
    ? "待审阅"
    : isAccepted
      ? "已采纳"
      : isAutoArchived
        ? "已静默归档"
        : "已忽略";

  return (
    <article
      data-margin-note-id={id}
      data-margin-note-status={status}
      data-margin-archived={isAutoArchived ? "true" : undefined}
      className={cn(
        "border transition-colors",
        compact ? "rounded-row p-2.5" : "rounded-card p-3.5",
        isPending
          ? "border-line-amber bg-surface"
          : isAccepted
            ? "border-line bg-canvas"
            : "border-line-soft bg-canvas",
        !compact && isPending && "shadow-hairline",
        className,
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <SilanUiIcon
            name="margin-note"
            size={compact ? 12.5 : 13.5}
            active={isPending}
            className={cn("shrink-0", isPending ? "text-amber" : "text-ink-3")}
          />
          <div className="min-w-0">
            {title ? (
              <div className="flex flex-wrap items-baseline gap-1.5">
                <span className={cn("truncate text-ui font-medium", isDismissed ? "text-ink-3" : "text-ink")}>
                  {title}
                </span>
                {authorLabel && (
                  <span className="truncate text-micro text-ink-4">{authorLabel}</span>
                )}
              </div>
            ) : (
              <span className={cn("truncate text-ui font-medium", isDismissed ? "text-ink-3" : "text-ink")}>
                {authorLabel}
              </span>
            )}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {onLocateAnchor && (
            <button
              type="button"
              onClick={onLocateAnchor}
              className="shrink-0 rounded-control px-1.5 py-0.5 text-micro text-accent-ink transition-colors hover:bg-accent-tint"
            >
              {anchorLabel ?? "定位段落"}
            </button>
          )}
          <Badge tone={statusTone}>{statusLabel}</Badge>
        </div>
      </div>

      <p
        className={cn(
          "mt-1.5 leading-relaxed",
          compact ? "text-meta" : "text-ui",
          isDismissed ? "text-ink-3" : "text-ink-2",
        )}
      >
        {body}
      </p>

      {rationaleText && (
        <p className="mt-1.5 border-l-2 border-line-amber pl-2 text-micro leading-relaxed text-ink-3">
          依据：{rationaleText}
        </p>
      )}

      {isAutoArchived && (
        <div
          role="status"
          className="mt-2 rounded-control bg-inset px-2 py-1 text-micro text-ink-3"
        >
          已忽略 {dismissCount} 次，此类边注已自动静默归档，不再主动打扰。
        </div>
      )}

      {isPending && dismissCount > 0 && dismissCount < archiveThreshold && (
        <div className="mt-2 text-micro text-ink-4 tabular-nums">
          已忽略 {dismissCount}/{archiveThreshold} 次，再次忽略将静默归档此类边注
        </div>
      )}

      {(isPending ? Boolean(onAccept || onDismiss) : Boolean(onRestore)) && (
        <div className="mt-2.5 flex flex-wrap items-center justify-end gap-1.5">
          {isPending && onDismiss && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void onDismiss()}
              className="h-6.5 rounded-control px-2 text-micro text-ink-3 transition-colors hover:bg-hover hover:text-ink disabled:opacity-40"
            >
              {dismissLabel}
            </button>
          )}
          {isPending && onAccept && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void onAccept()}
              className="inline-flex h-6.5 items-center gap-1 rounded-control bg-ink px-2 text-micro font-medium text-surface transition-opacity hover:opacity-90 disabled:opacity-40"
            >
              <Check size={11} weight="bold" />
              <span>{acceptLabel}</span>
            </button>
          )}
          {!isPending && onRestore && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void onRestore()}
              className="inline-flex h-6.5 items-center gap-1 rounded-control px-2 text-micro text-ink-3 transition-colors hover:bg-hover hover:text-ink disabled:opacity-40"
            >
              <ArrowCounterClockwise size={11.5} />
              <span>{restoreLabel}</span>
            </button>
          )}
        </div>
      )}
    </article>
  );
}
