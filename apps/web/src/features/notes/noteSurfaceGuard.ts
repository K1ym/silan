import type { JSONContent } from "@tiptap/core";
import type { EditorState, Transaction } from "@tiptap/pm/state";
import type { Node as PMNode } from "@tiptap/pm/model";
import type { CanonicalNoteBlock } from "@/features/notes/noteBlockAdapter";
import type { NoteEditBatchPayload, NoteEditOp } from "@/features/notes/noteBlockDiff";

export const PROTECTED_SURFACE_BLOCK_KIND = "surface";

export function isProtectedSurfaceAttrs(attrs: Record<string, unknown> | null | undefined): boolean {
  if (!attrs) return false;
  return attrs.blockKind === PROTECTED_SURFACE_BLOCK_KIND || attrs.editable === false;
}

export function isSurfaceTiptapNode(node: JSONContent | null | undefined): boolean {
  return Boolean(node?.attrs && node.attrs.blockKind === PROTECTED_SURFACE_BLOCK_KIND);
}

/**
 * Encodes a `kind: "surface"` block into a lossless, non-editable Tiptap paragraph
 * carrying the verbatim raw JSON string in `surfaceContent` (zero inline Markdown parsing,
 * zero DOM/layout/style changes).
 */
export function encodeSurfaceBlockToTiptap(
  block: CanonicalNoteBlock,
  attrs: Record<string, unknown>,
): JSONContent {
  return {
    type: "paragraph",
    attrs: {
      ...attrs,
      editable: false,
      blockKind: PROTECTED_SURFACE_BLOCK_KIND,
      surfaceContent: block.content,
    },
    content: block.content ? [{ type: "text", text: block.content }] : [],
  };
}

/** Restores a `surface` block verbatim from Tiptap JSON without Turndown/Markdown mangling. */
export function decodeSurfaceTiptapNode(
  node: JSONContent,
  id: string,
  meta: Omit<CanonicalNoteBlock, "id" | "kind" | "headingLevel" | "content">,
  plainText: string,
): CanonicalNoteBlock {
  const raw = typeof node.attrs?.surfaceContent === "string" ? node.attrs.surfaceContent : plainText;
  return { id, kind: "surface", headingLevel: null, content: raw, ...meta };
}

/**
 * ProseMirror `filterTransaction` guard: rejects interactive transactions that modify,
 * split, convert, duplicate, or delete any protected (`surface` / `editable: false`) block,
 * while permitting programmatic hydration (`preventUpdate`) and edits to adjacent blocks.
 */
export function isProtectedSurfaceTransactionAllowed(
  tr: Transaction,
  oldState: EditorState,
): boolean {
  if (!tr.docChanged || tr.getMeta("preventUpdate")) return true;
  const protectedById = new Map<string, PMNode>();
  let protectedCount = 0;
  oldState.doc.forEach((node) => {
    if (!isProtectedSurfaceAttrs(node.attrs as Record<string, unknown>)) return;
    protectedCount += 1;
    const id = typeof node.attrs.blockId === "string" ? node.attrs.blockId.trim() : "";
    if (id && !protectedById.has(id)) protectedById.set(id, node);
  });
  if (protectedCount === 0) return true;
  if (protectedById.size !== protectedCount) return false;

  const matchedIds = new Set<string>();
  let valid = true;
  tr.doc.forEach((node) => {
    if (!valid) return;
    const id = typeof node.attrs.blockId === "string" ? node.attrs.blockId.trim() : "";
    const expected = id ? protectedById.get(id) : undefined;
    if (!expected) return;
    if (matchedIds.has(id) || !node.eq(expected)) {
      valid = false;
      return;
    }
    matchedIds.add(id);
  });
  return valid && matchedIds.size === protectedById.size;
}

/**
 * Selects the minimal no-op operation needed by `EditNoteBodySchema.min(1)` for metadata-only
 * edits (title/tags) without ever emitting `update` or `delete` on a `surface` block or
 * overwriting a `surface` block's attribution.
 */
export function selectMetadataOnlyOp(
  prevBlocks: readonly CanonicalNoteBlock[],
  nextBlocks: readonly CanonicalNoteBlock[],
): NoteEditOp {
  const blocks = nextBlocks.length > 0 ? nextBlocks : prevBlocks;
  const first = blocks[0];
  if (!first) {
    return { op: "insert", afterBlockId: null, kind: "paragraph", headingLevel: null, content: "" };
  }
  if (first.kind === "surface") {
    const nonSurfaceIdx = blocks.findIndex((b) => b.kind !== "surface");
    if (nonSurfaceIdx >= 0) {
      const target = blocks[nonSurfaceIdx];
      return {
        op: "move",
        blockId: target.id,
        afterBlockId: nonSurfaceIdx > 0 ? blocks[nonSurfaceIdx - 1].id : null,
      };
    }
    return { op: "move", blockId: first.id, afterBlockId: null };
  }
  return { op: "update", blockId: first.id, content: first.content };
}

/** Returns any `update` or `delete` operations targeting a pre-existing `surface` block. */
export function findProtectedSurfaceMutations(
  prevBlocks: readonly CanonicalNoteBlock[],
  batches: readonly NoteEditBatchPayload[],
): NoteEditOp[] {
  const surfaceIds = new Set(prevBlocks.filter((b) => b.kind === "surface").map((b) => b.id));
  if (surfaceIds.size === 0) return [];
  const unsafe: NoteEditOp[] = [];
  for (const batch of batches) {
    for (const op of batch.operations) {
      if ((op.op === "update" || op.op === "delete") && surfaceIds.has(op.blockId)) {
        unsafe.push(op);
      }
    }
  }
  return unsafe;
}
