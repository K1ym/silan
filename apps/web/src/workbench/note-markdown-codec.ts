import type { NoteEditOperationInput } from "../transport/types.ts";
import type { WorkbenchNoteBlock } from "./types.ts";

export interface ProseSegment {
  readonly type: "prose";
  readonly key: string;
  readonly blocks: readonly WorkbenchNoteBlock[];
  /**
   * Anchor block ID before this prose segment:
   * - `string`: insert directly after that block ID
   * - `null`: insert at the very beginning of the note (e.g., before a leading `surface` block or empty note)
   */
  readonly afterBlockId: string | null;
  readonly initialMarkdown: string;
}

export interface SurfaceSegment {
  readonly type: "surface";
  readonly key: string;
  readonly block: WorkbenchNoteBlock;
}

export type NoteSegment = ProseSegment | SurfaceSegment;

export interface ParsedMarkdownBlock {
  readonly kind: "heading" | "paragraph" | "list";
  readonly headingLevel: 1 | 2 | 3 | null;
  readonly content: string;
}

export function normalizeMd(md: string): string {
  return md.replace(/\r\n/g, "\n").trim();
}

function clampHeadingLevel(level: number | null | undefined): 1 | 2 | 3 {
  if (level === 1 || level === 2 || level === 3) return level;
  if (typeof level === "number" && Number.isFinite(level)) {
    return Math.max(1, Math.min(3, Math.round(level))) as 1 | 2 | 3;
  }
  return 2;
}

export function serializeProseBlocks(blocks: readonly WorkbenchNoteBlock[]): string {
  return blocks
    .map((block) => {
      if (block.kind === "heading") {
        const clean = block.content.replace(/^#{1,6}\s+/, "").trim();
        const level = clampHeadingLevel(block.headingLevel);
        return `${"#".repeat(level)} ${clean}`;
      }
      if (block.kind === "list") {
        return block.content
          .split("\n")
          .map((line) => {
            const trimmed = line.trim();
            if (!trimmed) return "";
            if (/^([-*+]|\d+\.)\s/.test(trimmed)) return trimmed;
            return `- ${trimmed}`;
          })
          .filter(Boolean)
          .join("\n");
      }
      return block.content;
    })
    .filter((chunk) => chunk.trim().length > 0)
    .join("\n\n");
}

export function parseMarkdownBlocks(markdown: string): ParsedMarkdownBlock[] {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const chunks: string[] = [];
  let buf: string[] = [];
  let inFence = false;

  const flush = () => {
    const joined = buf.join("\n").trim();
    if (joined) chunks.push(joined);
    buf = [];
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith("```")) {
      inFence = !inFence;
      buf.push(line);
      continue;
    }
    if (!inFence && trimmed === "") {
      flush();
      continue;
    }
    buf.push(line);
  }
  flush();

  return chunks.map((chunk) => {
    const chunkLines = chunk.split("\n");
    const headingMatch =
      chunkLines.length === 1 ? /^(#{1,6})\s+(.+)$/.exec(chunkLines[0]!) : null;
    if (headingMatch) {
      const level = clampHeadingLevel(headingMatch[1]!.length);
      return {
        kind: "heading",
        headingLevel: level,
        content: headingMatch[2]!.trim(),
      };
    }
    const isList = chunkLines.every((l) => /^\s*([-*+]|\d+\.)\s+/.test(l));
    if (isList) {
      return { kind: "list", headingLevel: null, content: chunk };
    }
    return { kind: "paragraph", headingLevel: null, content: chunk };
  });
}

export function partitionNoteBlocks(blocks: readonly WorkbenchNoteBlock[]): NoteSegment[] {
  const segments: NoteSegment[] = [];
  let proseBuf: WorkbenchNoteBlock[] = [];
  let segIndex = 0;
  let lastBlockId: string | null = null;

  const flushProse = (afterId: string | null) => {
    if (proseBuf.length === 0) return;
    segments.push({
      type: "prose",
      key: `prose_${segIndex}`,
      blocks: proseBuf,
      afterBlockId: afterId,
      initialMarkdown: serializeProseBlocks(proseBuf),
    });
    segIndex += 1;
    proseBuf = [];
  };

  let segmentStartAfterId: string | null = null;
  for (const block of blocks) {
    if (block.kind === "surface") {
      flushProse(segmentStartAfterId);
      segments.push({
        type: "surface",
        key: `surface_${block.id}`,
        block,
      });
      lastBlockId = block.id;
      segmentStartAfterId = block.id;
    } else {
      if (proseBuf.length === 0) {
        segmentStartAfterId = lastBlockId;
      }
      proseBuf.push(block);
      lastBlockId = block.id;
    }
  }
  flushProse(segmentStartAfterId);

  if (!segments.some((s) => s.type === "prose")) {
    segments.unshift({
      type: "prose",
      key: "prose_empty",
      blocks: [],
      // Explicit `null` instructs Daemon & local reducer to `unshift` before any leading surface block.
      afterBlockId: null,
      initialMarkdown: "",
    });
  }

  return segments;
}

export function buildInitialDraftMap(segments: readonly NoteSegment[]): Record<string, string> {
  const map: Record<string, string> = {};
  for (const seg of segments) {
    if (seg.type === "prose") {
      map[seg.key] = seg.initialMarkdown;
    }
  }
  return map;
}

/**
 * Computes exact Daemon `NoteEditOperationInput[]` for dirty prose segments.
 * - Preserves `headingLevel` (`1 | 2 | 3`) on headings and `null` on non-headings.
 * - Emits multi-block `insert` operations in REVERSE order against the shared `afterBlockId`
 *   so sequential `splice(idx + 1, 0, created)` / `unshift(created)` writes land in exact forward order.
 */
export function buildNoteEditOperations(
  segments: readonly NoteSegment[],
  drafts: Readonly<Record<string, string>>,
  baselineDrafts: Readonly<Record<string, string>>,
): NoteEditOperationInput[] {
  const ops: NoteEditOperationInput[] = [];

  for (const seg of segments) {
    if (seg.type !== "prose") continue;
    const currentMd = drafts[seg.key] ?? "";
    const baseMd = baselineDrafts[seg.key] ?? "";
    if (normalizeMd(currentMd) === normalizeMd(baseMd)) continue;

    const parsed = parseMarkdownBlocks(currentMd);
    const orig = seg.blocks;
    const sharedLen = Math.min(orig.length, parsed.length);

    for (let i = 0; i < sharedLen; i += 1) {
      const prevBlock = orig[i]!;
      const nextBlock = parsed[i]!;
      const prevHeading = prevBlock.kind === "heading" ? clampHeadingLevel(prevBlock.headingLevel) : null;
      const nextHeading = nextBlock.kind === "heading" ? clampHeadingLevel(nextBlock.headingLevel) : null;
      if (
        prevBlock.content !== nextBlock.content ||
        prevBlock.kind !== nextBlock.kind ||
        prevHeading !== nextHeading
      ) {
        ops.push({
          op: "update",
          blockId: prevBlock.id,
          kind: nextBlock.kind,
          headingLevel: nextHeading,
          content: nextBlock.content,
        });
      }
    }

    if (parsed.length > orig.length) {
      const anchorAfterId: string | null =
        orig.length > 0 ? orig[orig.length - 1]!.id : seg.afterBlockId;
      for (let i = parsed.length - 1; i >= orig.length; i -= 1) {
        const nextBlock = parsed[i]!;
        ops.push({
          op: "insert",
          afterBlockId: anchorAfterId,
          kind: nextBlock.kind,
          ...(nextBlock.kind === "heading"
            ? { headingLevel: clampHeadingLevel(nextBlock.headingLevel) }
            : {}),
          content: nextBlock.content,
        });
      }
    } else if (parsed.length < orig.length) {
      for (let i = parsed.length; i < orig.length; i += 1) {
        ops.push({
          op: "delete",
          blockId: orig[i]!.id,
        });
      }
    }
  }

  return ops;
}
