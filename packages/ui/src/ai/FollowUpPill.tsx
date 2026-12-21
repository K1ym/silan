import { Check, CheckCircle, Clock } from "../icons";
import { cn } from "../lib/cn";
import { Badge } from "../primitives/Badge";

export type FollowUpDirection = "mine" | "theirs";
export type FollowUpStatus = "open" | "done" | "snoozed";

export const FOLLOW_UP_DIRECTION_LABELS: Readonly<Record<FollowUpDirection, string>> = {
  mine: "我来跟进",
  theirs: "对方跟进",
};

export interface FollowUpItem {
  id: string;
  title: string;
  direction: FollowUpDirection;
  status: FollowUpStatus;
  spaceId?: string;
  spaceName?: string;
  counterparty?: string;
  dueLabel?: string;
  dueToday?: boolean;
  overdue?: boolean;
  disabled?: boolean;
}

export interface FollowUpPillProps {
  item: FollowUpItem;
  highlighted?: boolean;
  compact?: boolean;
  showDirectionBadge?: boolean;
  onToggleComplete?: (item: FollowUpItem) => void;
  onSnooze?: (item: FollowUpItem) => void;
  onReopen?: (item: FollowUpItem) => void;
  onOpenSpace?: (spaceId: string) => void;
  className?: string;
}

/**
 * Pure Props-Only unboxed follow-up row (`我来跟进` / `对方跟进`).
 * Matches Silan's quiet Things-3 editorial aesthetic with circular check toggle,
 * snooze/reopen actions, and tabular due indicators.
 */
export function FollowUpPill({
  item,
  highlighted = false,
  compact = false,
  showDirectionBadge = false,
  onToggleComplete,
  onSnooze,
  onReopen,
  onOpenSpace,
  className,
}: FollowUpPillProps) {
  const isDone = item.status === "done";
  const isSnoozed = item.status === "snoozed";
  const isOpen = item.status === "open";

  const handleToggle = () => {
    if (item.disabled) return;
    if (isDone && onReopen) onReopen(item);
    else onToggleComplete?.(item);
  };

  return (
    <div
      data-followup-id={item.id}
      data-followup-direction={item.direction}
      data-followup-status={item.status}
      className={cn(
        "group flex items-start gap-2.5 rounded-row px-2 transition-colors hover:bg-hover",
        compact ? "py-1.5" : "py-2",
        highlighted && "bg-accent-tint",
        className,
      )}
    >
      <button
        type="button"
        disabled={item.disabled || (!onToggleComplete && !(isDone && onReopen))}
        aria-label={isDone ? `重新打开 ${item.title}` : `完成 ${item.title}`}
        aria-pressed={isDone}
        onClick={handleToggle}
        className={cn(
          "mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border transition-colors disabled:opacity-40",
          isDone
            ? "border-accent bg-accent text-page"
            : isSnoozed
              ? "border-line-amber bg-amber-tint text-amber"
              : "border-line-strong hover:border-accent",
        )}
      >
        {isDone ? <Check size={10} weight="bold" /> : isSnoozed ? <Clock size={9.5} /> : null}
      </button>

      <div className="min-w-0 flex-1">
        <div
          className={cn(
            compact ? "text-ui leading-ui" : "text-base leading-ui",
            isDone ? "text-ink-4 line-through" : isSnoozed ? "text-ink-3" : "text-ink",
          )}
        >
          {item.title}
        </div>
        {(showDirectionBadge || item.spaceName || item.counterparty || !isOpen) && (
          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-micro text-ink-4">
            {showDirectionBadge && (
              <Badge tone={item.direction === "mine" ? "accent" : "neutral"}>
                {FOLLOW_UP_DIRECTION_LABELS[item.direction]}
              </Badge>
            )}
            {item.spaceName &&
              (item.spaceId && onOpenSpace ? (
                <button
                  type="button"
                  onClick={() => onOpenSpace(item.spaceId!)}
                  className="inline-flex items-center gap-1.5 transition-colors hover:text-ink"
                >
                  <span className="size-1.5 rounded-full bg-accent" aria-hidden="true" />
                  <span>{item.spaceName}</span>
                </button>
              ) : (
                <span className="inline-flex items-center gap-1.5">
                  <span className="size-1.5 rounded-full bg-accent" aria-hidden="true" />
                  <span>{item.spaceName}</span>
                </span>
              ))}
            {item.counterparty && <span>· {item.counterparty}</span>}
            {isDone && (
              <span className="inline-flex items-center gap-0.5 text-green">
                <CheckCircle size={11} weight="duotone" />
                <span>已完成</span>
              </span>
            )}
            {isSnoozed && (
              <span className="inline-flex items-center gap-0.5 text-amber">
                <Clock size={11} />
                <span>已暂缓</span>
              </span>
            )}
          </div>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-1.5 pt-0.5">
        {item.dueLabel && (
          <span
            className={cn(
              "text-micro tabular-nums",
              item.overdue
                ? "font-medium text-red"
                : item.dueToday
                  ? "font-medium text-accent-ink"
                  : "text-ink-4",
            )}
          >
            {item.dueLabel}
          </span>
        )}
        {isOpen && onSnooze && (
          <button
            type="button"
            disabled={item.disabled}
            aria-label={`暂缓 ${item.title}`}
            onClick={() => onSnooze(item)}
            className="rounded-control px-1.5 py-0.5 text-micro text-ink-4 transition-colors hover:bg-hover-2 hover:text-ink disabled:opacity-40"
          >
            暂缓
          </button>
        )}
        {(isSnoozed || isDone) && onReopen && (
          <button
            type="button"
            disabled={item.disabled}
            aria-label={`恢复 ${item.title}`}
            onClick={() => onReopen(item)}
            className="rounded-control px-1.5 py-0.5 text-micro text-ink-3 transition-colors hover:bg-hover-2 hover:text-ink disabled:opacity-40"
          >
            恢复
          </button>
        )}
      </div>
    </div>
  );
}

export interface FollowUpListProps {
  items: readonly FollowUpItem[];
  layout?: "split" | "flat";
  highlightedId?: string | null;
  compact?: boolean;
  showCompleted?: boolean;
  onToggleShowCompleted?: () => void;
  onToggleComplete?: (item: FollowUpItem) => void;
  onSnooze?: (item: FollowUpItem) => void;
  onReopen?: (item: FollowUpItem) => void;
  onOpenSpace?: (spaceId: string) => void;
  emptyText?: string;
  mineTitle?: string;
  theirsTitle?: string;
  className?: string;
}

/**
 * Pure Props-Only bidirectional follow-up list (`我来跟进` / `对方跟进`).
 * Honestly returns `null` when empty and `emptyText` is omitted.
 */
export function FollowUpList({
  items,
  layout = "split",
  highlightedId = null,
  compact = false,
  showCompleted,
  onToggleShowCompleted,
  onToggleComplete,
  onSnooze,
  onReopen,
  onOpenSpace,
  emptyText,
  mineTitle = FOLLOW_UP_DIRECTION_LABELS.mine,
  theirsTitle = FOLLOW_UP_DIRECTION_LABELS.theirs,
  className,
}: FollowUpListProps) {
  const effectiveShowCompleted = showCompleted ?? !onToggleShowCompleted;
  const openItems = items.filter((item) => item.status !== "done");
  const doneItems = items.filter((item) => item.status === "done");
  const visibleItems = effectiveShowCompleted ? items : openItems;

  if (visibleItems.length === 0 && !effectiveShowCompleted) {
    if (doneItems.length === 0 || !onToggleShowCompleted) {
      return emptyText ? <p className={cn("py-2 text-meta text-ink-4", className)}>{emptyText}</p> : null;
    }
  } else if (visibleItems.length === 0) {
    return emptyText ? <p className={cn("py-2 text-meta text-ink-4", className)}>{emptyText}</p> : null;
  }

  const mineItems = visibleItems.filter((item) => item.direction === "mine");
  const theirsItems = visibleItems.filter((item) => item.direction === "theirs");

  return (
    <section aria-label="跟进事项" data-module="followups" className={cn("min-w-0", className)}>
      {layout === "split" ? (
        <div className="grid grid-cols-1 gap-6 md:grid-cols-2 md:gap-10">
          <FollowUpColumn
            title={mineTitle}
            items={mineItems}
            highlightedId={highlightedId}
            compact={compact}
            onToggleComplete={onToggleComplete}
            onSnooze={onSnooze}
            onReopen={onReopen}
            onOpenSpace={onOpenSpace}
          />
          <FollowUpColumn
            title={theirsTitle}
            items={theirsItems}
            highlightedId={highlightedId}
            compact={compact}
            onToggleComplete={onToggleComplete}
            onSnooze={onSnooze}
            onReopen={onReopen}
            onOpenSpace={onOpenSpace}
          />
        </div>
      ) : (
        <div className="-mx-2 flex flex-col gap-0.5">
          {visibleItems.map((item) => (
            <FollowUpPill
              key={item.id}
              item={item}
              highlighted={highlightedId === item.id}
              compact={compact}
              showDirectionBadge
              onToggleComplete={onToggleComplete}
              onSnooze={onSnooze}
              onReopen={onReopen}
              onOpenSpace={onOpenSpace}
            />
          ))}
        </div>
      )}

      {doneItems.length > 0 && onToggleShowCompleted && (
        <div className="mt-3 flex justify-end">
          <button
            type="button"
            onClick={onToggleShowCompleted}
            className="text-micro text-ink-3 transition-colors hover:text-ink"
          >
            {effectiveShowCompleted ? "隐藏已完成" : `查看已完成 (${doneItems.length})`}
          </button>
        </div>
      )}
    </section>
  );
}

function FollowUpColumn({
  title,
  items,
  highlightedId,
  compact,
  onToggleComplete,
  onSnooze,
  onReopen,
  onOpenSpace,
}: {
  title: string;
  items: readonly FollowUpItem[];
  highlightedId: string | null;
  compact: boolean;
  onToggleComplete?: (item: FollowUpItem) => void;
  onSnooze?: (item: FollowUpItem) => void;
  onReopen?: (item: FollowUpItem) => void;
  onOpenSpace?: (spaceId: string) => void;
}) {
  return (
    <div className="min-w-0">
      <div className="mb-2 flex items-center gap-1.5">
        <h2 className="text-meta font-heading tracking-caps text-ink-3">{title}</h2>
        <span className="font-mono text-micro text-ink-4 tabular-nums">{items.length}</span>
      </div>

      {items.length === 0 ? (
        <p className="py-2 text-meta text-ink-4">暂无跟进项</p>
      ) : (
        <div className="-mx-2 flex flex-col gap-0.5">
          {items.map((item) => (
            <FollowUpPill
              key={item.id}
              item={item}
              highlighted={highlightedId === item.id}
              compact={compact}
              onToggleComplete={onToggleComplete}
              onSnooze={onSnooze}
              onReopen={onReopen}
              onOpenSpace={onOpenSpace}
            />
          ))}
        </div>
      )}
    </div>
  );
}
