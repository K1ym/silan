import {
  formatListBlockContent,
  parseListBlockContent,
  type SlashBlockPresetId,
} from "./markdown-inline.ts";
import type { PaperBlockAuthor, PaperBlockItem } from "./PaperBlockEditor.tsx";
import type { BlockActionMenuItem } from "./PaperFloatingMenus.tsx";

export const BLOCK_DRAG_SLOP_PX = 5;
export const MAX_STRUCTURAL_UNDO_DEPTH = 24;

let localBlockCounter = 0;
export function mintBlockId(): string {
  localBlockCounter += 1;
  return `blk_${Date.now().toString(36)}_${localBlockCounter.toString(36)}`;
}

export function describeBlockLabel(block: PaperBlockItem): string {
  if (block.kind === "heading") {
    return block.headingLevel === 1 ? "H1" : block.headingLevel === 3 ? "H3" : "H2";
  }
  if (block.kind === "quote") return "引用";
  if (block.kind === "code") return "代码";
  if (block.kind === "table") return "表格";
  if (block.kind === "divider") return "分割线";
  if (block.kind === "list") {
    const v = parseListBlockContent(block.content).variant;
    return v === "todo" ? "待办" : v === "numbered" ? "编号" : "列表";
  }
  return "正文";
}

export function buildDragGhostLabel(block: PaperBlockItem, count: number): string {
  if (count > 1) return `已选 ${count} 个内容块`;
  const raw = block.kind === "list" ? parseListBlockContent(block.content).body : block.content;
  const trimmed = raw.replace(/\s+/g, " ").trim();
  const label = describeBlockLabel(block);
  return trimmed ? `${label} · ${trimmed.slice(0, 22)}` : label;
}

export function stripBlockBodyText(blk: PaperBlockItem): string {
  if (blk.kind === "list") return parseListBlockContent(blk.content).body;
  if (blk.kind === "divider") return "";
  return blk.content;
}

export function buildBlockFromPreset(
  preset: SlashBlockPresetId,
  seedBody: string,
  baseId?: string,
  author: PaperBlockAuthor = "user",
): PaperBlockItem {
  const id = baseId ?? mintBlockId();
  if (preset === "h1") return { id, kind: "heading", headingLevel: 1, content: seedBody, author };
  if (preset === "h2") return { id, kind: "heading", headingLevel: 2, content: seedBody, author };
  if (preset === "h3") return { id, kind: "heading", headingLevel: 3, content: seedBody, author };
  if (preset === "todo") return { id, kind: "list", headingLevel: null, content: formatListBlockContent("todo", seedBody, false), author };
  if (preset === "bullet") return { id, kind: "list", headingLevel: null, content: formatListBlockContent("bullet", seedBody), author };
  if (preset === "numbered") return { id, kind: "list", headingLevel: null, content: formatListBlockContent("numbered", seedBody, false, 1), author };
  if (preset === "quote") return { id, kind: "quote", headingLevel: null, content: seedBody, author };
  if (preset === "code") return { id, kind: "code", headingLevel: null, content: seedBody, author };
  if (preset === "divider") return { id, kind: "divider", headingLevel: null, content: "---", author };
  if (preset === "table") {
    return {
      id,
      kind: "table",
      headingLevel: null,
      content: seedBody.includes("|") ? seedBody : "| 列 1 | 列 2 |\n| --- | --- |\n| 内容 | 内容 |",
      author,
    };
  }
  return { id, kind: "paragraph", headingLevel: null, content: seedBody, author };
}

export interface BlockLayoutMetric {
  readonly id: string;
  readonly top: number;
  readonly bottom: number;
}

export interface DropSlotComputation {
  readonly dropIndex: number;
  readonly indicatorViewportY: number;
}

export function exceedsBlockDragSlop(
  startX: number,
  startY: number,
  currentX: number,
  currentY: number,
  slopPx = BLOCK_DRAG_SLOP_PX,
): boolean {
  return Math.hypot(currentX - startX, currentY - startY) >= slopPx;
}

export function computeDropSlotFromPointerY(
  metrics: readonly BlockLayoutMetric[],
  clientY: number,
): DropSlotComputation {
  if (metrics.length === 0) return { dropIndex: 0, indicatorViewportY: clientY };

  for (let idx = 0; idx < metrics.length; idx += 1) {
    const m = metrics[idx]!;
    const midpoint = (m.top + m.bottom) / 2;
    if (clientY < midpoint) {
      const prev = idx > 0 ? metrics[idx - 1] : null;
      const indicatorViewportY = prev ? Math.round((prev.bottom + m.top) / 2) : Math.round(m.top - 2);
      return { dropIndex: idx, indicatorViewportY };
    }
  }

  const last = metrics[metrics.length - 1]!;
  return { dropIndex: metrics.length, indicatorViewportY: Math.round(last.bottom + 2) };
}

export function reorderBlocksForDrop(
  blocks: readonly PaperBlockItem[],
  draggedIds: ReadonlySet<string>,
  dropIndex: number,
): PaperBlockItem[] | null {
  if (blocks.length <= 1 || draggedIds.size === 0) return null;

  const moving: PaperBlockItem[] = [];
  const remaining: PaperBlockItem[] = [];
  let removedBeforeDrop = 0;

  blocks.forEach((blk, idx) => {
    if (draggedIds.has(blk.id)) {
      moving.push(blk);
      if (idx < dropIndex) removedBeforeDrop += 1;
    } else {
      remaining.push(blk);
    }
  });

  if (moving.length === 0) return null;
  const clampedInsertIdx = Math.max(0, Math.min(dropIndex - removedBeforeDrop, remaining.length));
  const next = [
    ...remaining.slice(0, clampedInsertIdx),
    ...moving,
    ...remaining.slice(clampedInsertIdx),
  ];

  const unchanged = next.every((blk, idx) => blk.id === blocks[idx]?.id);
  return unchanged ? null : next;
}

export function moveBlockByDirection(
  blocks: readonly PaperBlockItem[],
  blockId: string,
  direction: -1 | 1,
): PaperBlockItem[] | null {
  const idx = blocks.findIndex((b) => b.id === blockId);
  if (idx === -1) return null;
  const targetIdx = idx + direction;
  if (targetIdx < 0 || targetIdx >= blocks.length) return null;

  const next = [...blocks];
  const current = next[idx]!;
  next[idx] = next[targetIdx]!;
  next[targetIdx] = current;
  return next;
}

export function computeContiguousBlockSelection(
  blocks: readonly PaperBlockItem[],
  anchorBlockId: string | null,
  targetBlockId: string,
): Set<string> {
  const targetIdx = blocks.findIndex((b) => b.id === targetBlockId);
  if (targetIdx === -1) return new Set();
  const anchorIdxRaw = anchorBlockId ? blocks.findIndex((b) => b.id === anchorBlockId) : -1;
  const anchorIdx = anchorIdxRaw === -1 ? targetIdx : anchorIdxRaw;
  const lo = Math.min(anchorIdx, targetIdx);
  const hi = Math.max(anchorIdx, targetIdx);
  return new Set(blocks.slice(lo, hi + 1).map((b) => b.id));
}

export function serializeBlocksToMarkdown(blocks: readonly PaperBlockItem[]): string {
  const lines: string[] = [];
  let numberedRun = 0;

  for (const blk of blocks) {
    if (blk.kind === "list") {
      const parsed = parseListBlockContent(blk.content);
      if (parsed.variant === "numbered") {
        numberedRun += 1;
        lines.push(formatListBlockContent("numbered", parsed.body, false, numberedRun));
      } else {
        numberedRun = 0;
        lines.push(formatListBlockContent(parsed.variant, parsed.body, parsed.checked));
      }
      continue;
    }

    numberedRun = 0;
    if (blk.kind === "heading") {
      const level = Math.max(1, Math.min(3, blk.headingLevel ?? 2));
      lines.push(`${"#".repeat(level)} ${blk.content}`);
    } else if (blk.kind === "quote") {
      lines.push(blk.content.split("\n").map((line) => `> ${line}`).join("\n"));
    } else if (blk.kind === "code") {
      lines.push("```", blk.content, "```");
    } else if (blk.kind === "divider") {
      lines.push("---");
    } else if (blk.kind === "surface") {
      lines.push("```silan-surface", blk.content, "```");
    } else {
      lines.push(blk.content);
    }
  }

  return lines.join("\n\n").trim();
}

export function deleteSelectedBlocksWithFallback(
  blocks: readonly PaperBlockItem[],
  selectedIds: ReadonlySet<string>,
  createEmptyParagraph: () => PaperBlockItem,
): { readonly nextBlocks: PaperBlockItem[]; readonly focusBlockId: string } {
  let firstDeletedIdx = -1;
  const remaining: PaperBlockItem[] = [];

  blocks.forEach((blk, idx) => {
    if (selectedIds.has(blk.id)) {
      if (firstDeletedIdx === -1) firstDeletedIdx = idx;
    } else {
      remaining.push(blk);
    }
  });

  if (remaining.length === 0) {
    const fresh = createEmptyParagraph();
    return { nextBlocks: [fresh], focusBlockId: fresh.id };
  }

  const focusIdx = firstDeletedIdx <= 0 ? 0 : Math.min(firstDeletedIdx - 1, remaining.length - 1);
  return { nextBlocks: remaining, focusBlockId: remaining[focusIdx]!.id };
}

export function pushStructuralUndoSnapshot(
  stack: readonly (readonly PaperBlockItem[])[],
  snapshot: readonly PaperBlockItem[],
): Array<readonly PaperBlockItem[]> {
  const copy = snapshot.map((b) => ({ ...b }));
  const next = [...stack, copy];
  return next.length > MAX_STRUCTURAL_UNDO_DEPTH
    ? next.slice(next.length - MAX_STRUCTURAL_UNDO_DEPTH)
    : next;
}

export function buildBlockActionMenuItems(params: {
  readonly block: PaperBlockItem;
  readonly index: number;
  readonly total: number;
  readonly onTransform: (preset: SlashBlockPresetId) => void;
  readonly onDuplicate: () => void;
  readonly onMove: (direction: -1 | 1) => void;
  readonly onAskSilan?: () => void;
  readonly onDelete: () => void;
}): BlockActionMenuItem[] {
  const { block, index, total, onTransform, onDuplicate, onMove, onAskSilan, onDelete } = params;
  const items: BlockActionMenuItem[] = [
    { id: "turn-p", label: "转为正文", icon: "fileText", onSelect: () => onTransform("paragraph") },
    { id: "turn-h1", label: "转为一级标题", icon: "heading1", onSelect: () => onTransform("h1") },
    { id: "turn-h2", label: "转为二级标题", icon: "heading2", onSelect: () => onTransform("h2") },
    { id: "turn-h3", label: "转为三级标题", icon: "heading3", onSelect: () => onTransform("h3") },
    { id: "turn-todo", label: "转为待办事项", icon: "checkSquare", onSelect: () => onTransform("todo") },
    { id: "turn-bullet", label: "转为项目列表", icon: "list", onSelect: () => onTransform("bullet") },
    { id: "turn-num", label: "转为编号列表", icon: "listOrdered", onSelect: () => onTransform("numbered") },
    { id: "turn-quote", label: "转为引用", icon: "quote", onSelect: () => onTransform("quote") },
    { id: "turn-code", label: "转为代码块", icon: "code", onSelect: () => onTransform("code") },
    { id: "duplicate", label: "复制此块", icon: "copy", separatorBefore: true, onSelect: onDuplicate },
  ];
  if (index > 0) items.push({ id: "move-up", label: "上移此块", icon: "arrowUp", onSelect: () => onMove(-1) });
  if (index < total - 1) items.push({ id: "move-down", label: "下移此块", icon: "arrowDown", onSelect: () => onMove(1) });
  if (onAskSilan && block) items.push({ id: "ask", label: "问思岚", icon: "sparkles", onSelect: onAskSilan });
  items.push({ id: "delete", label: "删除此块", icon: "trash", danger: true, separatorBefore: true, onSelect: onDelete });
  return items;
}
