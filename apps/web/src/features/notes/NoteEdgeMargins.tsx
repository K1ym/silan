import { useEffect, type RefObject } from "react";
import { Popover } from "@base-ui/react/popover";
import { Check, X } from "@/ui/icons";
import { SilanUiIcon } from "@/ui/SilanUiIcon";
import type { DaemonMarginNote } from "@/api/silanTypes";

export type MarginNoteAnchorSummary = {
  byBlockId: Map<string, DaemonMarginNote[]>;
  anchoredBlockIds: string[];
  unanchored: DaemonMarginNote[];
};

/** Groups open margin notes by their `blockId` anchor (optionally filtering to existing blocks). */
export function groupMarginNotesByBlock(
  marginNotes: readonly DaemonMarginNote[],
  knownBlockIds?: ReadonlySet<string>,
): MarginNoteAnchorSummary {
  const byBlockId = new Map<string, DaemonMarginNote[]>();
  const anchoredBlockIds: string[] = [];
  const unanchored: DaemonMarginNote[] = [];

  for (const mn of marginNotes) {
    const bid = mn.blockId?.trim() || null;
    if (bid && (!knownBlockIds || knownBlockIds.has(bid))) {
      const list = byBlockId.get(bid);
      if (list) list.push(mn);
      else {
        byBlockId.set(bid, [mn]);
        anchoredBlockIds.push(bid);
      }
    } else {
      unanchored.push(mn);
    }
  }
  return { byBlockId, anchoredBlockIds, unanchored };
}

function findBlockElement(container: HTMLElement | null, blockId: string): HTMLElement | null {
  if (!container || !blockId) return null;
  const nodes = container.querySelectorAll<HTMLElement>("[data-block-id]");
  for (const el of nodes) {
    if (el.dataset.blockId === blockId) return el;
  }
  return null;
}

const focusTimers = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>();

/** Scrolls to `[data-block-id="..."]` and briefly highlights the anchored block. */
export function scrollToAnchoredBlock(container: HTMLElement | null, blockId: string): boolean {
  const target = findBlockElement(container, blockId);
  if (!target) return false;
  target.scrollIntoView({ behavior: "smooth", block: "center" });
  target.setAttribute("data-margin-focused", "true");
  const prev = focusTimers.get(target);
  if (prev) clearTimeout(prev);
  const timer = setTimeout(() => {
    target.removeAttribute("data-margin-focused");
    focusTimers.delete(target);
  }, 1600);
  focusTimers.set(target, timer);
  return true;
}

/** Keeps `data-has-margin-note` and `data-margin-hovered` synced onto anchored ProseMirror blocks. */
export function useAnchoredMarginHighlights(
  containerRef: RefObject<HTMLElement | null>,
  marginNotes: readonly DaemonMarginNote[],
  hoveredBlockId: string | null,
): void {
  useEffect(() => {
    const root = containerRef.current;
    if (!root) return;
    const anchored = new Set(
      marginNotes.map((m) => m.blockId?.trim()).filter((id): id is string => Boolean(id)),
    );
    const nodes = root.querySelectorAll<HTMLElement>("[data-block-id]");
    for (const el of nodes) {
      const id = el.dataset.blockId ?? "";
      if (anchored.has(id)) el.setAttribute("data-has-margin-note", "true");
      else el.removeAttribute("data-has-margin-note");

      if (hoveredBlockId && id === hoveredBlockId) el.setAttribute("data-margin-hovered", "true");
      else el.removeAttribute("data-margin-hovered");
    }
  }, [containerRef, marginNotes, hoveredBlockId]);
}

export function NoteEdgeMargins({
  marginNotes,
  busy,
  hoveredBlockId,
  onHoverBlock,
  onLocateBlock,
  onAccept,
  onDismiss,
}: {
  marginNotes: readonly DaemonMarginNote[];
  busy: boolean;
  hoveredBlockId: string | null;
  onHoverBlock: (blockId: string | null) => void;
  onLocateBlock: (blockId: string) => void;
  onAccept: (mn: DaemonMarginNote) => Promise<void>;
  onDismiss: (mn: DaemonMarginNote) => Promise<void>;
}) {
  const { byBlockId, anchoredBlockIds } = groupMarginNotesByBlock(marginNotes);
  if (anchoredBlockIds.length === 0) return null;

  return (
    <aside aria-label="纸边边注锚点" className="silan-edge-margins">
      {anchoredBlockIds.map((blockId) => {
        const items = byBlockId.get(blockId) ?? [];
        const first = items[0];
        if (!first) return null;
        const active = hoveredBlockId === blockId;
        return (
          <Popover.Root key={blockId}>
            <Popover.Trigger
              onMouseEnter={() => onHoverBlock(blockId)}
              onMouseLeave={() => onHoverBlock(null)}
              onFocus={() => onHoverBlock(blockId)}
              onBlur={() => onHoverBlock(null)}
              onClick={() => onLocateBlock(blockId)}
              data-active={active}
              className="silan-edge-margin-chip"
            >
              <SilanUiIcon name="margin-note" size={12} />
              <span className="truncate">{first.title}</span>
              {items.length > 1 && <span className="tabular-nums text-ink-4">+{items.length - 1}</span>}
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Positioner side="bottom" align="start" sideOffset={6} className="z-40">
                <Popover.Popup className="mat-glass-chrome anim-pop-in w-80 max-w-[90vw] rounded-card p-3">
                  <div className="mb-2 flex items-center justify-between border-b border-line-soft pb-2">
                    <span className="text-ui font-medium text-ink">纸边边注 · 锚定段落</span>
                    <Popover.Close
                      aria-label="关闭边注卡片"
                      className="flex size-6 items-center justify-center rounded-control text-ink-3 hover:bg-hover hover:text-ink"
                    >
                      <X size={13} />
                    </Popover.Close>
                  </div>
                  <div className="flex max-h-64 flex-col gap-2 overflow-y-auto">
                    {items.map((mn) => (
                      <div key={mn.id} className="rounded-row border border-line-soft bg-page p-2.5">
                        <div className="text-ui font-medium text-ink">{mn.title}</div>
                        <p className="mt-1 text-meta leading-relaxed text-ink-2">{mn.body}</p>
                        {mn.evidenceQuote && (
                          <p className="mt-1 border-l-2 border-line-amber pl-2 text-micro text-ink-3">
                            依据：{mn.evidenceQuote}
                          </p>
                        )}
                        <div className="mt-2 flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void onDismiss(mn)}
                            className="h-6.5 rounded-control px-2 text-micro text-ink-3 transition-colors hover:bg-hover hover:text-ink disabled:opacity-40"
                          >
                            暂不需要
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void onAccept(mn)}
                            className="inline-flex h-6.5 items-center gap-1 rounded-control bg-ink px-2 text-micro font-medium text-surface transition-opacity hover:opacity-90 disabled:opacity-40"
                          >
                            <Check size={11} weight="bold" />
                            <span>采纳为新段落</span>
                          </button>
                        </div>
                      </div>
                    ))}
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
