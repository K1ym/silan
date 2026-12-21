import { Popover } from "@base-ui/react/popover";
import { Check, SilanUiIcon, X } from "../icons";
import { cn } from "../lib/cn";
import { Badge } from "../primitives/Badge";

export type NoteMarginStatus = "pending" | "accepted" | "dismissed";

export type NoteMarginItem = {
  id: string;
  blockId?: string | null;
  blockIndex?: number;
  authorLabel?: string;
  summary: string;
  detail?: string;
  evidenceQuote?: string | null;
  suggestion?: string;
  status: NoteMarginStatus;
  dismissCount?: number;
};

export type NoteEdgeMarginsViewProps = {
  items: readonly NoteMarginItem[];
  busy?: boolean;
  activeAnchorId?: string | null;
  onHoverAnchor?: (anchorId: string | null) => void;
  onLocateAnchor?: (anchorId: string) => void;
  onAccept?: (item: NoteMarginItem) => Promise<void> | void;
  onDismiss?: (item: NoteMarginItem) => Promise<void> | void;
  acceptLabel?: string;
  dismissLabel?: string;
  className?: string;
};

type MarginAnchorGroup = {
  anchorId: string;
  items: NoteMarginItem[];
};

function resolveAnchorId(item: NoteMarginItem): string {
  const explicit = item.blockId?.trim();
  if (explicit) return explicit;
  if (typeof item.blockIndex === "number" && Number.isFinite(item.blockIndex)) {
    return `block-${item.blockIndex}`;
  }
  return item.id;
}

function groupMarginsByAnchor(items: readonly NoteMarginItem[]): MarginAnchorGroup[] {
  const byAnchor = new Map<string, NoteMarginItem[]>();
  const order: string[] = [];
  for (const item of items) {
    const key = resolveAnchorId(item);
    const list = byAnchor.get(key);
    if (list) list.push(item);
    else {
      byAnchor.set(key, [item]);
      order.push(key);
    }
  }
  return order.map((anchorId) => ({ anchorId, items: byAnchor.get(anchorId) ?? [] }));
}

function isArchivedItem(item: NoteMarginItem): boolean {
  return item.status === "dismissed" || (item.dismissCount ?? 0) >= 2;
}

/**
 * Pure Props-only paper-edge margin pins + Base UI Popover.
 * Renders subtle cobalt margin pins (`margin-dot`) with suggestion preview,
 * accept/dismiss actions, and honest 2-dismiss archive feedback.
 */
export function NoteEdgeMarginsView({
  items,
  busy = false,
  activeAnchorId = null,
  onHoverAnchor,
  onLocateAnchor,
  onAccept,
  onDismiss,
  acceptLabel = "接受并写入",
  dismissLabel = "忽略",
  className,
}: NoteEdgeMarginsViewProps) {
  const groups = groupMarginsByAnchor(items);
  if (groups.length === 0) return null;

  return (
    <aside aria-label="纸边边注锚点" className={cn("silan-edge-margins", className)}>
      {groups.map(({ anchorId, items: groupItems }) => {
        const first = groupItems[0];
        if (!first) return null;
        const active = activeAnchorId === anchorId;
        const hasPending = groupItems.some((it) => it.status === "pending" && !isArchivedItem(it));
        const allAccepted = groupItems.every((it) => it.status === "accepted");
        const allArchived = groupItems.every((it) => isArchivedItem(it));

        return (
          <Popover.Root key={anchorId}>
            <Popover.Trigger
              onMouseEnter={() => onHoverAnchor?.(anchorId)}
              onMouseLeave={() => onHoverAnchor?.(null)}
              onFocus={() => onHoverAnchor?.(anchorId)}
              onBlur={() => onHoverAnchor?.(null)}
              onClick={() => onLocateAnchor?.(anchorId)}
              data-active={active}
              data-margin-pin="true"
              data-status={hasPending ? "pending" : allAccepted ? "accepted" : "dismissed"}
              className={cn(
                "inline-flex h-6.5 max-w-56 items-center gap-1.5 rounded-badge border px-2 text-micro font-medium transition-colors",
                hasPending
                  ? "border-line-accent bg-accent-tint text-accent-ink hover:bg-hover-2"
                  : allAccepted
                    ? "border-line-soft bg-green-tint text-green hover:bg-hover"
                    : "border-line-soft bg-inset text-ink-4 hover:bg-hover hover:text-ink-2",
                active && "ring-2 ring-ring-accent",
              )}
            >
              <span
                aria-hidden="true"
                className={cn(
                  "margin-dot size-1.5 shrink-0 rounded-full",
                  hasPending ? "bg-accent" : allAccepted ? "bg-green" : "bg-line-strong",
                )}
              />
              <SilanUiIcon name="margin-note" size={12} active={hasPending} />
              <span className="truncate">{first.summary}</span>
              {groupItems.length > 1 && (
                <span className="shrink-0 tabular-nums text-ink-4">+{groupItems.length - 1}</span>
              )}
              {allArchived && (
                <span className="shrink-0 text-micro text-ink-4">已归档</span>
              )}
            </Popover.Trigger>

            <Popover.Portal>
              <Popover.Positioner side="bottom" align="start" sideOffset={6} className="z-40">
                <Popover.Popup className="mat-glass-chrome anim-pop-in w-80 max-w-[90vw] rounded-card p-3">
                  <div className="mb-2 flex items-center justify-between border-b border-line-soft pb-2">
                    <span className="inline-flex items-center gap-1.5 text-ui font-medium text-ink">
                      <span aria-hidden="true" className="margin-dot size-1.5 rounded-full bg-accent" />
                      <span>
                        纸边边注
                        {typeof first.blockIndex === "number" ? ` · 第 ${first.blockIndex + 1} 段` : " · 锚定段落"}
                      </span>
                    </span>
                    <Popover.Close
                      aria-label="关闭边注卡片"
                      className="flex size-6 items-center justify-center rounded-control text-ink-3 hover:bg-hover hover:text-ink"
                    >
                      <X size={13} />
                    </Popover.Close>
                  </div>

                  <div className="flex max-h-64 flex-col gap-2 overflow-y-auto">
                    {groupItems.map((mn) => {
                      const archived = isArchivedItem(mn);
                      const dismissedOnce = !archived && mn.status === "pending" && (mn.dismissCount ?? 0) === 1;
                      return (
                        <div key={mn.id} className="rounded-row border border-line-soft bg-page p-2.5">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0 text-ui font-medium text-ink">{mn.summary}</div>
                            {mn.authorLabel && (
                              <span className="shrink-0 text-micro text-ink-4">{mn.authorLabel}</span>
                            )}
                          </div>

                          {mn.detail && (
                            <p className="mt-1 text-meta leading-relaxed text-ink-2">{mn.detail}</p>
                          )}

                          {mn.evidenceQuote && (
                            <p className="mt-1.5 border-l-2 border-line-accent pl-2 text-micro text-ink-3">
                              依据：{mn.evidenceQuote}
                            </p>
                          )}

                          {mn.suggestion && (
                            <div className="mt-2 rounded-control border border-line-soft bg-canvas px-2.5 py-2">
                              <div className="text-micro text-ink-4">建议写入内容</div>
                              <p className="mt-0.5 whitespace-pre-wrap text-meta leading-relaxed text-ink">
                                {mn.suggestion}
                              </p>
                            </div>
                          )}

                          {mn.status === "accepted" ? (
                            <div className="mt-2 flex items-center justify-end">
                              <Badge tone="green">已接受并写入</Badge>
                            </div>
                          ) : archived ? (
                            <div className="mt-2 flex items-center justify-between gap-2">
                              <span className="text-micro text-ink-4">连续忽略 2 次后自动归档</span>
                              <Badge tone="neutral">已归档</Badge>
                            </div>
                          ) : (
                            <div className="mt-2 flex flex-col gap-1.5">
                              {dismissedOnce && (
                                <p className="text-micro text-ink-3">
                                  已忽略 1 次，再次忽略将自动归档此建议
                                </p>
                              )}
                              <div className="flex items-center justify-end gap-1.5">
                                {onDismiss && (
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => void onDismiss(mn)}
                                    className="h-6.5 rounded-control px-2 text-micro text-ink-3 transition-colors hover:bg-hover hover:text-ink disabled:opacity-40"
                                  >
                                    {dismissLabel}
                                  </button>
                                )}
                                {onAccept && (
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => void onAccept(mn)}
                                    className="inline-flex h-6.5 items-center gap-1 rounded-control bg-ink px-2 text-micro font-medium text-surface transition-opacity hover:opacity-90 disabled:opacity-40"
                                  >
                                    <Check size={11} weight="bold" />
                                    <span>{acceptLabel}</span>
                                  </button>
                                )}
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </Popover.Popup>
              </Popover.Positioner>
            </Popover.Portal>
          </Popover.Root>
        );
      })}
    </aside>
  );
}
