import type { NoteBlock, NoteDocument } from "@silan/contracts";
import type { PaperBlockItem, PaperBlockKind } from "@silan/ui";

export type HttpNoteEditOp =
  | {
      readonly op: "insert";
      readonly id?: string;
      readonly afterBlockId?: string | null;
      readonly kind: PaperBlockKind;
      readonly headingLevel?: number | null;
      readonly content: string;
    }
  | {
      readonly op: "update";
      readonly blockId: string;
      readonly content: string;
      readonly kind?: PaperBlockKind;
      readonly headingLevel?: number | null;
    }
  | {
      readonly op: "delete";
      readonly blockId: string;
    };

export function daemonBlocksToPaper(blocks: readonly NoteBlock[]): PaperBlockItem[] {
  return [...blocks]
    .sort((a, b) => a.position - b.position)
    .map((b) => ({
      id: b.id,
      kind: b.kind,
      headingLevel: b.headingLevel ?? null,
      content: b.content,
      author: b.author,
    }));
}

/**
 * Computes minimal lossless HttpNoteEditOp[] from previous server blocks to current UI blocks.
 * Strictly preserves untouched blocks (especially `surface`, `table`, `code`, `quote`) and NEVER
 * sends forged `author`/`actorId` fields.
 */
export function buildLosslessNoteEditOps(
  previous: readonly NoteBlock[],
  next: readonly PaperBlockItem[],
): HttpNoteEditOp[] {
  const prevById = new Map(previous.map((b) => [b.id, b]));
  const nextIds = new Set(next.map((b) => b.id));
  const ops: HttpNoteEditOp[] = [];

  for (const prev of previous) {
    if (!nextIds.has(prev.id)) {
      ops.push({ op: "delete", blockId: prev.id });
    }
  }

  let lastKnownId: string | null = null;
  for (const blk of next) {
    const prev = prevById.get(blk.id);
    if (!prev) {
      ops.push({
        op: "insert",
        id: blk.id,
        afterBlockId: lastKnownId,
        kind: blk.kind,
        headingLevel: blk.kind === "heading" ? (blk.headingLevel ?? 2) : null,
        content: blk.content,
      });
      lastKnownId = blk.id;
      continue;
    }

    const contentChanged = prev.content !== blk.content;
    const kindChanged = prev.kind !== blk.kind;
    const levelChanged = (prev.headingLevel ?? null) !== (blk.kind === "heading" ? (blk.headingLevel ?? 2) : null);

    if (contentChanged || kindChanged || levelChanged) {
      ops.push({
        op: "update",
        blockId: blk.id,
        content: blk.content,
        ...(kindChanged ? { kind: blk.kind } : {}),
        ...(kindChanged || levelChanged
          ? { headingLevel: blk.kind === "heading" ? (blk.headingLevel ?? 2) : null }
          : {}),
      });
    }
    lastKnownId = blk.id;
  }

  return ops;
}

export function extractNoteSnippet(note: NoteDocument): string {
  for (const blk of note.blocks) {
    if (blk.kind === "surface") {
      try {
        const parsed = JSON.parse(blk.content) as { title?: string };
        if (parsed.title) return `交互工具：${parsed.title}`;
      } catch {
        return "包含交互工具块";
      }
    }
    const text = blk.content.trim();
    if (text.length > 0) return text.slice(0, 110);
  }
  return "空白动态笔记";
}

export function noteToMarkdown(title: string, blocks: readonly PaperBlockItem[]): string {
  const lines: string[] = [`# ${title.trim() || "无标题"}`, ""];
  for (const blk of blocks) {
    if (blk.kind === "heading") {
      lines.push(`${"#".repeat(blk.headingLevel ?? 2)} ${blk.content}`, "");
    } else if (blk.kind === "quote") {
      lines.push(
        blk.content
          .split("\n")
          .map((l) => `> ${l}`)
          .join("\n"),
        "",
      );
    } else if (blk.kind === "code") {
      lines.push("```", blk.content, "```", "");
    } else if (blk.kind === "divider") {
      lines.push("---", "");
    } else if (blk.kind === "surface") {
      lines.push("```silan-surface", blk.content, "```", "");
    } else {
      lines.push(blk.content, "");
    }
  }
  return lines.join("\n").trimEnd();
}

export function formatRelativeTime(epochMs: number): string {
  const diff = Math.max(0, Date.now() - epochMs);
  const mins = Math.floor(diff / 60_000);
  if (mins < 1) return "刚刚";
  if (mins < 60) return `${mins} 分钟前`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  if (days === 1) return "昨天";
  if (days < 7) return `${days} 天前`;
  const d = new Date(epochMs);
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日`;
}

export function createClientBlockId(): string {
  return `blk_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}
