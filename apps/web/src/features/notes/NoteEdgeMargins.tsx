import { useEffect, useMemo, type RefObject } from "react";
import { NoteEdgeMarginsView, type NoteMarginItem } from "@silan/ui/workspace";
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

function toNoteMarginItem(mn: DaemonMarginNote): NoteMarginItem {
  return {
    id: mn.id,
    blockId: mn.blockId,
    summary: mn.title,
    detail: mn.body,
    evidenceQuote: mn.evidenceQuote || null,
    status: mn.status === "accepted" ? "accepted" : mn.status === "dismissed" || mn.status === "archived" ? "dismissed" : "pending",
    dismissCount: mn.ignoreCount,
  };
}

/** Thin wrapper mapping anchored `DaemonMarginNote`s to `@silan/ui/workspace` `NoteEdgeMarginsView`. */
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
  const { items, noteById } = useMemo(() => {
    const { byBlockId, anchoredBlockIds } = groupMarginNotesByBlock(marginNotes);
    const map = new Map<string, DaemonMarginNote>();
    const list: NoteMarginItem[] = [];
    for (const blockId of anchoredBlockIds) {
      for (const mn of byBlockId.get(blockId) ?? []) {
        map.set(mn.id, mn);
        list.push(toNoteMarginItem(mn));
      }
    }
    return { items: list, noteById: map };
  }, [marginNotes]);

  if (items.length === 0) return null;

  return (
    <NoteEdgeMarginsView
      items={items}
      busy={busy}
      activeAnchorId={hoveredBlockId}
      onHoverAnchor={onHoverBlock}
      onLocateAnchor={onLocateBlock}
      onAccept={(item) => {
        const mn = noteById.get(item.id);
        if (mn) return onAccept(mn);
      }}
      onDismiss={(item) => {
        const mn = noteById.get(item.id);
        if (mn) return onDismiss(mn);
      }}
      acceptLabel="采纳为新段落"
      dismissLabel="暂不需要"
    />
  );
}
