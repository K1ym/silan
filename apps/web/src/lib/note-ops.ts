import type { NoteBlock, NoteBlockConflictDiff, NoteDocument } from "@silan/contracts";
import type { PaperBlockItem, PaperBlockKind } from "@silan/ui";

export type HttpNoteEditOp =
  | {
      readonly op: "insert";
      readonly id?: string;
      readonly afterBlockId?: string | null;
      readonly kind: PaperBlockKind;
      readonly headingLevel?: number | null;
      readonly content: string;
      readonly sourceRef?: string;
    }
  | {
      readonly op: "update";
      readonly blockId: string;
      readonly content: string;
      readonly kind?: PaperBlockKind;
      readonly headingLevel?: number | null;
      readonly sourceRef?: string;
    }
  | {
      readonly op: "delete";
      readonly blockId: string;
    }
  | {
      readonly op: "move";
      readonly blockId: string;
      readonly afterBlockId: string | null;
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
    const levelChanged =
      (prev.headingLevel ?? null) !== (blk.kind === "heading" ? (blk.headingLevel ?? 2) : null);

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

function isSameBlockContent(
  a: Pick<NoteBlock | PaperBlockItem, "kind" | "headingLevel" | "content">,
  b: Pick<NoteBlock | PaperBlockItem, "kind" | "headingLevel" | "content">,
): boolean {
  const levelA = a.kind === "heading" ? (a.headingLevel ?? 2) : null;
  const levelB = b.kind === "heading" ? (b.headingLevel ?? 2) : null;
  return a.kind === b.kind && levelA === levelB && a.content === b.content;
}

export interface ThreeWayMergeResult {
  readonly blocks: PaperBlockItem[];
  readonly preservedServerBlockIds: string[];
  readonly conflictedBlockIds: string[];
}

/**
 * Block-level 3-way merge for 409 optimistic-locking conflicts.
 * Strictly preserves concurrent server/AI-added blocks and untouched server updates in ALL modes
 * (`keep_mine`, `merge_both`, `accept_agent`) so resolving a conflict NEVER deletes concurrent AI work.
 */
export function mergeNoteBlocksThreeWay(params: {
  readonly baseBlocks: readonly NoteBlock[];
  readonly localBlocks: readonly PaperBlockItem[];
  readonly serverBlocks: readonly NoteBlock[];
  readonly mode: "keep_mine" | "accept_agent" | "merge_both";
}): ThreeWayMergeResult {
  const { baseBlocks, localBlocks, serverBlocks, mode } = params;
  const serverPaper = daemonBlocksToPaper(serverBlocks);

  if (mode === "accept_agent") {
    return {
      blocks: serverPaper,
      preservedServerBlockIds: serverPaper.map((b) => b.id),
      conflictedBlockIds: [],
    };
  }

  const baseById = new Map(baseBlocks.map((b) => [b.id, b]));
  const localById = new Map(localBlocks.map((b) => [b.id, b]));
  const serverById = new Map(serverPaper.map((b) => [b.id, b]));

  const merged: PaperBlockItem[] = [];
  const preservedServerBlockIds: string[] = [];
  const conflictedBlockIds: string[] = [];

  for (const srv of serverPaper) {
    const base = baseById.get(srv.id);
    const loc = localById.get(srv.id);

    if (!base) {
      // Concurrently added on server (e.g. by Silan): ALWAYS preserve.
      if (loc && !isSameBlockContent(srv, loc)) {
        conflictedBlockIds.push(srv.id);
        merged.push(
          mode === "merge_both"
            ? { ...loc, content: `${loc.content}\n\n---\n${srv.content}` }
            : loc,
        );
      } else {
        merged.push(srv);
        preservedServerBlockIds.push(srv.id);
      }
      continue;
    }

    if (!loc) {
      // Human deleted this block locally.
      const serverChanged = !isSameBlockContent(base, srv);
      if (serverChanged) {
        conflictedBlockIds.push(srv.id);
        if (mode === "merge_both") {
          merged.push(srv);
          preservedServerBlockIds.push(srv.id);
        }
      }
      continue;
    }

    const localChanged = !isSameBlockContent(base, loc);
    const serverChanged = !isSameBlockContent(base, srv);

    if (!localChanged && !serverChanged) {
      merged.push(srv);
    } else if (!localChanged && serverChanged) {
      merged.push(srv);
      preservedServerBlockIds.push(srv.id);
    } else if (localChanged && !serverChanged) {
      merged.push(loc);
    } else if (isSameBlockContent(srv, loc)) {
      merged.push(loc);
    } else {
      conflictedBlockIds.push(srv.id);
      if (mode === "merge_both") {
        merged.push({
          ...loc,
          content: `${loc.content}\n\n---\n${srv.content}`,
        });
      } else {
        merged.push(loc);
      }
    }
  }

  // Re-attach blocks newly added locally, plus locally edited blocks deleted concurrently on server.
  for (let i = 0; i < localBlocks.length; i += 1) {
    const loc = localBlocks[i];
    if (serverById.has(loc.id)) continue;

    const base = baseById.get(loc.id);
    if (base) {
      if (isSameBlockContent(base, loc)) {
        // Untouched locally and deleted on server -> honor server deletion.
        continue;
      }
      conflictedBlockIds.push(loc.id);
    }

    let inserted = false;
    for (let j = i - 1; j >= 0; j -= 1) {
      const anchorId = localBlocks[j].id;
      const anchorIdx = merged.findIndex((m) => m.id === anchorId);
      if (anchorIdx !== -1) {
        merged.splice(anchorIdx + 1, 0, loc);
        inserted = true;
        break;
      }
    }
    if (!inserted) {
      if (i === 0) merged.unshift(loc);
      else merged.push(loc);
    }
  }

  return {
    blocks: merged,
    preservedServerBlockIds,
    conflictedBlockIds,
  };
}

/** Extracts typed `NoteBlockConflictDiff[]` from a daemon 409 conflict response body. */
export function parseRevisionConflicts(body: unknown): NoteBlockConflictDiff[] {
  if (!body || typeof body !== "object") return [];
  const rawList = (body as Record<string, unknown>).conflicts;
  if (!Array.isArray(rawList)) return [];

  const validKinds = new Set<NoteBlockConflictDiff["kind"]>([
    "modified",
    "deleted",
    "added",
    "human_protected",
    "revision_stale",
  ]);
  const out: NoteBlockConflictDiff[] = [];
  for (const entry of rawList) {
    if (!entry || typeof entry !== "object") continue;
    const rec = entry as Record<string, unknown>;
    const blockId = typeof rec.blockId === "string" ? rec.blockId : "";
    const kind = typeof rec.kind === "string" && validKinds.has(rec.kind as NoteBlockConflictDiff["kind"])
      ? (rec.kind as NoteBlockConflictDiff["kind"])
      : null;
    const reason = typeof rec.reason === "string" ? rec.reason : "";
    if (!blockId || !kind || !reason) continue;
    const currentAuthor =
      rec.currentAuthor === "user" || rec.currentAuthor === "silan" || rec.currentAuthor === "persona"
        ? rec.currentAuthor
        : undefined;
    out.push({
      blockId,
      kind,
      ...(currentAuthor ? { currentAuthor } : {}),
      ...(typeof rec.currentContent === "string" ? { currentContent: rec.currentContent } : {}),
      ...(typeof rec.attemptedContent === "string" ? { attemptedContent: rec.attemptedContent } : {}),
      reason,
    });
  }
  return out;
}

function stripInlineMarkdownSyntax(raw: string): string {
  return raw
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`+([^`]*)`+/g, "$1")
    .replace(/\*\*\*([^*]+)\*\*\*/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/___([^_]+)___/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/~~([^~]+)~~/g, "$1")
    .replace(/[*`#]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function sanitizeSnippetBlockContent(raw: string, kind: NoteBlock["kind"]): string {
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const cleanedLines: string[] = [];
  let hasTableRow = kind === "table";

  for (const line of lines) {
    if (
      /^\|?(?:\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?$/.test(line) ||
      /^\|?\s*:?-{2,}:?\s*\|?$/.test(line)
    ) {
      continue;
    }
    if (kind === "table" || line.includes("|")) {
      hasTableRow = true;
      const cells = line
        .replace(/^\|/, "")
        .replace(/\|$/, "")
        .split("|")
        .map((cell) => stripInlineMarkdownSyntax(cell))
        .filter((cell) => cell.length > 0 && !/^:?-{2,}:?$/.test(cell));
      if (cells.length > 0) cleanedLines.push(cells.join(" · "));
    } else {
      const prose = stripInlineMarkdownSyntax(
        line
          .replace(/^#{1,6}\s+/, "")
          .replace(/^>\s?/, "")
          .replace(/^(?:[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d+\.\s+)/, ""),
      );
      if (prose.length > 0) cleanedLines.push(prose);
    }
  }

  return cleanedLines.join(hasTableRow ? "；" : " ").trim();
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
    const text = sanitizeSnippetBlockContent(blk.content, blk.kind);
    if (text.length > 0) return text.slice(0, 110);
  }
  return "空白笔记";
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
