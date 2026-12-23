import { silanClient } from "@/api/silanClient";
import type { DaemonMarginNote, DaemonNote } from "@/api/silanTypes";
import { redactAllSecrets } from "@/lib/promptHelpers";
import { generateBlockId, normalizeDaemonBlock, type CanonicalNoteBlock } from "@/features/notes/noteBlockAdapter";
import { buildEditNoteBatches, planConflictReplay, submitNoteEditBatches, type NoteEditBatchPayload, type NoteReplayBaseSnapshot } from "@/features/notes/noteBlockDiff";
import { NoteConflictReplayBlockedError, sameBlockPayload } from "@/features/notes/noteConflictReplay";
import { findProtectedSurfaceMutations } from "@/features/notes/noteSurfaceGuard";
import type { SpaceNote } from "@/types/domain";
export { NoteConflictReplayBlockedError };

export function prepareSafeNoteSaveBatches(
  prevBlocks: readonly CanonicalNoteBlock[], nextBlocks: readonly CanonicalNoteBlock[],
  meta: { baseRevision: number; title?: string; prevTitle?: string; tags?: string[]; prevTags?: string[] },
): { ok: true; batches: NoteEditBatchPayload[] } | { ok: false; message: string } {
  const batches = buildEditNoteBatches(prevBlocks, nextBlocks, meta);
  if (findProtectedSurfaceMutations(prevBlocks, batches).length > 0) {
    return { ok: false, message: "检测到受保护的结构化组件改动，已阻止保存以保留原内容" };
  }
  return { ok: true, batches };
}

export function fallbackCanonicalBlocks(note: SpaceNote): CanonicalNoteBlock[] {
  if (note.rawBlocks && note.rawBlocks.length > 0) return note.rawBlocks.map(normalizeDaemonBlock);
  const out: CanonicalNoteBlock[] = [];
  for (const b of note.blocks) {
    const author = b.author === "human" ? "user" : "silan";
    if (b.heading && b.daemonKind !== "heading") {
      out.push({ id: b.headingBlockId ?? generateBlockId(), kind: "heading", headingLevel: 2, content: b.heading, author });
    }
    out.push({
      id: b.id, kind: b.daemonKind ?? "paragraph",
      headingLevel: b.daemonKind === "heading" ? 2 : null,
      content: b.daemonKind === "heading" ? (b.heading ?? b.body) : b.body, author,
    });
  }
  return out;
}

export async function replayLocalNoteEdits(
  spaceId: string, noteId: string, localBlocks: readonly CanonicalNoteBlock[], title: string, base?: NoteReplayBaseSnapshot,
): Promise<DaemonNote> {
  const { note: latestDoc } = await silanClient.getNote(spaceId, noteId);
  const plan = planConflictReplay(latestDoc, localBlocks, { title, ...(base ? { base } : {}) });
  if (plan.status === "blocked") throw new NoteConflictReplayBlockedError(plan.reason, plan.message, latestDoc, plan.conflicts);
  if (plan.status === "noop") return latestDoc;
  const updated = await submitNoteEditBatches((sp, id, p) => silanClient.editNote(sp, id, p), spaceId, noteId, plan.batches);
  return updated ?? latestDoc;
}

export async function appendConflictAsNewBlocks(
  spaceId: string, noteId: string, localBlocks: readonly CanonicalNoteBlock[], base?: NoteReplayBaseSnapshot,
): Promise<{ note: DaemonNote; appendedCount: number }> {
  const { note: latestDoc } = await silanClient.getNote(spaceId, noteId);
  const latestBlocks = latestDoc.blocks.map(normalizeDaemonBlock);
  const latestById = new Map(latestBlocks.map((b) => [b.id, b]));
  const baseById = base && base.reliable !== false ? new Map(base.blocks.map((b) => [b.id, b])) : null;
  const appended: CanonicalNoteBlock[] = localBlocks
    .filter((b) => {
      if (b.kind === "surface" || !b.content.trim()) return false;
      const latest = latestById.get(b.id);
      if (latest && sameBlockPayload(latest, b)) return false;
      if (baseById) { const orig = baseById.get(b.id); if (orig && sameBlockPayload(orig, b)) return false; }
      return true;
    })
    .map((b) => ({ ...b, id: generateBlockId(), author: "user" }));
  if (appended.length === 0) return { note: latestDoc, appendedCount: 0 };
  const batches = buildEditNoteBatches(latestBlocks, [...latestBlocks, ...appended], { baseRevision: latestDoc.revision });
  const updated = await submitNoteEditBatches((sp, id, p) => silanClient.editNote(sp, id, p), spaceId, noteId, batches);
  return { note: updated ?? latestDoc, appendedCount: appended.length };
}

/** Inserts margin note as a new user-confirmed block (`sourceRef: "margin_note:<id>"`) with valid anchor & secret scrubbing. */
export async function acceptMarginNoteAsNewBlock(
  spaceId: string, noteId: string, mn: DaemonMarginNote,
): Promise<DaemonNote> {
  const { note: latestDoc } = await silanClient.getNote(spaceId, noteId);
  const validAnchor = mn.blockId && latestDoc.blocks.some((b) => b.id === mn.blockId)
    ? mn.blockId
    : (latestDoc.blocks.at(-1)?.id ?? null);
  const safeCombined = redactAllSecrets(`${mn.title}\n${mn.body}`).cleaned;
  const [safeTitle, ...rest] = safeCombined.split("\n");
  const res = await silanClient.editNote(spaceId, noteId, {
    baseRevision: latestDoc.revision,
    operations: [{
      op: "insert", id: generateBlockId(), afterBlockId: validAnchor,
      kind: "paragraph", headingLevel: null,
      content: `${safeTitle}：${rest.join("\n")}`, sourceRef: `margin_note:${mn.id}`,
    }],
  });
  await silanClient.acceptMarginNote(mn.id);
  return res.note;
}

export function serializeCanonicalNoteMarkdown(title: string, blocks: readonly CanonicalNoteBlock[]): string {
  return [
    `# ${title}`, "",
    ...blocks.map((b) => (b.kind === "heading" ? `${"#".repeat(b.headingLevel ?? 2)} ${b.content}` : b.content)),
  ].join("\n\n");
}
