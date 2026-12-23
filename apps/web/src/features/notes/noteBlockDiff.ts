import type { DaemonNote, DaemonNoteBlockKind } from "@/api/silanTypes";
import type { CanonicalNoteBlock } from "@/features/notes/noteBlockAdapter";
import { planConflictReplay, type ConflictReplayBlockedReason, type ConflictReplayMeta, type ConflictReplayPlan, type NoteReplayBaseSnapshot } from "@/features/notes/noteConflictReplay";
import { selectMetadataOnlyOp } from "@/features/notes/noteSurfaceGuard";
export { planConflictReplay };
export type { ConflictReplayBlockedReason, ConflictReplayMeta, ConflictReplayPlan, NoteReplayBaseSnapshot };

export const MAX_EDIT_OPS_PER_BATCH = 256;

export type NoteEditOp =
  | { op: "insert"; id?: string; afterBlockId?: string | null; kind: DaemonNoteBlockKind; headingLevel?: number | null; content: string; sourceRef?: string }
  | { op: "update"; blockId: string; content: string; kind?: DaemonNoteBlockKind; headingLevel?: number | null; sourceRef?: string }
  | { op: "delete"; blockId: string }
  | { op: "move"; blockId: string; afterBlockId: string | null };

export type NoteEditBatchPayload = { baseRevision: number; title?: string; tags?: string[]; operations: NoteEditOp[] };

const normLevel = (b: Pick<CanonicalNoteBlock, "kind" | "headingLevel">): number | null =>
  b.kind === "heading" ? Math.min(6, Math.max(1, b.headingLevel ?? 2)) : null;

/** Minimal `NoteEditOp[]` differ — strictly omits `author`, `actorId`, and `attribution`. */
export function diffBlocksToNoteEditOps(prevBlocks: readonly CanonicalNoteBlock[], nextBlocks: readonly CanonicalNoteBlock[]): NoteEditOp[] {
  const prevById = new Map(prevBlocks.map((b) => [b.id, b]));
  const nextIds = new Set(nextBlocks.map((b) => b.id));
  const ops: NoteEditOp[] = [];
  const simOrder: string[] = [];
  for (const prev of prevBlocks) {
    if (!nextIds.has(prev.id)) ops.push({ op: "delete", blockId: prev.id });
    else simOrder.push(prev.id);
  }
  let anchor: string | null = null;
  for (const next of nextBlocks) {
    const prev = prevById.get(next.id);
    const nextLevel = normLevel(next);
    if (!prev) {
      ops.push({ op: "insert", id: next.id, afterBlockId: anchor, kind: next.kind, headingLevel: nextLevel, content: next.content, ...(next.sourceRef ? { sourceRef: next.sourceRef } : {}) });
      simOrder.splice(anchor === null ? 0 : simOrder.indexOf(anchor) + 1, 0, next.id);
    } else {
      const prevLevel = normLevel(prev);
      if (prev.content !== next.content || prev.kind !== next.kind || prevLevel !== nextLevel || (Boolean(next.sourceRef) && next.sourceRef !== prev.sourceRef)) {
        ops.push({ op: "update", blockId: next.id, content: next.content, ...(prev.kind !== next.kind ? { kind: next.kind } : {}), ...(prev.kind !== next.kind || prevLevel !== nextLevel ? { headingLevel: nextLevel } : {}), ...(next.sourceRef && next.sourceRef !== prev.sourceRef ? { sourceRef: next.sourceRef } : {}) });
      }
      const curIdx = simOrder.indexOf(next.id);
      const expectedIdx = anchor === null ? 0 : simOrder.indexOf(anchor) + 1;
      if (curIdx !== expectedIdx) {
        ops.push({ op: "move", blockId: next.id, afterBlockId: anchor });
        simOrder.splice(curIdx, 1);
        simOrder.splice(anchor === null ? 0 : simOrder.indexOf(anchor) + 1, 0, next.id);
      }
    }
    anchor = next.id;
  }
  return ops;
}
export function buildEditNoteBatches(
  prevBlocks: readonly CanonicalNoteBlock[], nextBlocks: readonly CanonicalNoteBlock[],
  meta: { baseRevision: number; title?: string; prevTitle?: string; tags?: string[]; prevTags?: string[] },
): NoteEditBatchPayload[] {
  const ops = diffBlocksToNoteEditOps(prevBlocks, nextBlocks);
  const titleChanged = Boolean(meta.title && meta.title.trim() && meta.title !== meta.prevTitle);
  const tagsChanged = Boolean(meta.tags && JSON.stringify(meta.tags) !== JSON.stringify(meta.prevTags ?? []));
  if (ops.length === 0 && !titleChanged && !tagsChanged) return [];
  if (ops.length === 0) ops.push(selectMetadataOnlyOp(prevBlocks, nextBlocks));
  const batches: NoteEditBatchPayload[] = [];
  for (let i = 0; i < ops.length; i += MAX_EDIT_OPS_PER_BATCH) {
    batches.push({
      baseRevision: meta.baseRevision + batches.length,
      ...(i === 0 && titleChanged && meta.title ? { title: meta.title.trim() } : {}),
      ...(i === 0 && tagsChanged && meta.tags ? { tags: meta.tags } : {}),
      operations: ops.slice(i, i + MAX_EDIT_OPS_PER_BATCH),
    });
  }
  return batches;
}

export function computeConflictReplayPayload(
  latestDoc: DaemonNote, localBlocks: readonly CanonicalNoteBlock[], meta?: ConflictReplayMeta,
): NoteEditBatchPayload[] {
  const plan = planConflictReplay(latestDoc, localBlocks, meta);
  return plan.status === "ready" ? plan.batches : [];
}

export async function submitNoteEditBatches(
  editNote: (spaceId: string, noteId: string, payload: NoteEditBatchPayload) => Promise<{ note: DaemonNote }>,
  spaceId: string, noteId: string, batches: readonly NoteEditBatchPayload[],
): Promise<DaemonNote | null> {
  let latest: DaemonNote | null = null;
  let rev = batches[0]?.baseRevision ?? 1;
  for (const batch of batches) {
    const res = await editNote(spaceId, noteId, { ...batch, baseRevision: rev });
    latest = res.note;
    rev = res.note.revision;
  }
  return latest;
}
