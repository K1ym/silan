import { silanClient } from "@/api/silanClient";
import type { DaemonMarginNote, DaemonNote } from "@/api/silanTypes";
import { redactAllSecrets } from "@/lib/promptHelpers";
import { generateBlockId, normalizeDaemonBlock, type CanonicalNoteBlock } from "@/features/notes/noteBlockAdapter";
import { computeConflictReplayPayload, submitNoteEditBatches } from "@/features/notes/noteBlockDiff";
import type { SpaceNote } from "@/types/domain";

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
  spaceId: string, noteId: string, localBlocks: readonly CanonicalNoteBlock[], title: string,
): Promise<DaemonNote> {
  const { note: latestDoc } = await silanClient.getNote(spaceId, noteId);
  const batches = computeConflictReplayPayload(latestDoc, localBlocks, { title });
  if (batches.length === 0) return latestDoc;
  const updated = await submitNoteEditBatches((sp, id, p) => silanClient.editNote(sp, id, p), spaceId, noteId, batches);
  return updated ?? latestDoc;
}

export async function appendConflictAsNewBlocks(
  spaceId: string, noteId: string, localBlocks: readonly CanonicalNoteBlock[],
): Promise<{ note: DaemonNote; appendedCount: number }> {
  const { note: latestDoc } = await silanClient.getNote(spaceId, noteId);
  const latestBlocks = latestDoc.blocks.map(normalizeDaemonBlock);
  const latestById = new Map(latestBlocks.map((b) => [b.id, b.content]));
  const appended: CanonicalNoteBlock[] = localBlocks
    .filter((b) => b.content.trim() && latestById.get(b.id) !== b.content)
    .map((b) => ({ ...b, id: generateBlockId(), author: "user" }));
  if (appended.length === 0) return { note: latestDoc, appendedCount: 0 };
  const batches = computeConflictReplayPayload(latestDoc, [...latestBlocks, ...appended], { title: latestDoc.title });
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
