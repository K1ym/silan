import { IdSchema } from "../../contracts/src/common.ts";
import { NoteBlockAuthorSchema, NoteBlockSchema } from "../../contracts/src/v03-cognition.ts";
import { applyEditOperationsToBlocks, buildStaleConflicts, normalizeNoteTags } from "./edits.ts";
import { computeBlockContentHash } from "./markdown.ts";
import { deriveNoteRevisionActorKind, type NoteRevisionWriteMeta } from "./revisions.ts";
import { NoteValidationError, RevisionConflictError } from "./types.ts";
import type { ApplyNoteEditsInput, NoteBlock, NoteBlockAuthor, NoteDocument } from "./types.ts";

export interface BatchNoteEditItem {
  noteId: string;
  batchId?: string | null;
  input: ApplyNoteEditsInput;
}

export interface BatchNoteEditOutcome {
  noteId: string;
  priorSnapshot: {
    noteId: string;
    title: string;
    tags: string[];
    priorRevision: number;
    newRevision: number;
    blocks: NoteBlock[];
  };
  updated: NoteDocument;
}

export interface BatchNoteSnapshotRestoreItem {
  noteId: string;
  spaceId?: string;
  batchId?: string | null;
  author?: NoteBlockAuthor;
  actorId?: string;
  expectedCurrentRevision: number;
  title: string;
  tags: readonly string[];
  blocks: readonly NoteBlock[];
  nowMs?: number;
}

export type BatchNoteRestoreResult =
  | {
      status: "Restored";
      restored: NoteDocument[];
    }
  | {
      status: "ConflictPreservedUserEdit";
      conflicts: Array<{ noteId: string; expectedRevision: number; actualRevision: number }>;
    };

export interface NoteBatchTxCallbacks {
  loadNoteInTx: (noteId: string, expectedSpaceId?: string) => NoteDocument;
  persistNoteStateInTx: (params: {
    id: string;
    spaceId: string;
    compartmentId: string;
    title: string;
    revision: number;
    tags: readonly string[];
    blocks: readonly NoteBlock[];
    createdAtMs: number;
    updatedAtMs: number;
    isNew: boolean;
    revisionMeta?: NoteRevisionWriteMeta;
  }) => NoteDocument;
  maxRevisionsPerNote?: number;
  nowMs: () => number;
}

/**
 * Applies edits to 1..N notes inside a single caller-managed SQLite `BEGIN IMMEDIATE` transaction.
 * Rejects duplicate noteIds, stale `baseRevision`, or `HumanBlockProtectedError` cleanly so SQLite rolls back atomically.
 */
export function applyBatchNoteEditsInTx(
  items: readonly BatchNoteEditItem[],
  cb: NoteBatchTxCallbacks,
): BatchNoteEditOutcome[] {
  if (items.length === 0) return [];
  const seenNoteIds = new Set<string>();
  const outcomes: BatchNoteEditOutcome[] = [];

  for (const item of items) {
    const validNoteId = IdSchema.parse(item.noteId);
    if (seenNoteIds.has(validNoteId)) {
      throw new NoteValidationError(`DuplicateNoteInBatch: '${validNoteId}' appears more than once in batch`);
    }
    seenNoteIds.add(validNoteId);

    const { input } = item;
    if (!Number.isInteger(input.baseRevision) || input.baseRevision < 1) {
      throw new NoteValidationError("baseRevision must be an integer >= 1");
    }
    const callerAuthor = NoteBlockAuthorSchema.parse(input.author);
    const callerActorId = IdSchema.parse(input.actorId);
    const current = cb.loadNoteInTx(validNoteId, input.spaceId);

    if (current.revision !== input.baseRevision) {
      throw new RevisionConflictError({
        noteId: validNoteId,
        expectedRevision: input.baseRevision,
        actualRevision: current.revision,
        conflicts: buildStaleConflicts(
          validNoteId,
          input.baseRevision,
          current.revision,
          current.blocks,
          input.operations,
          callerAuthor,
        ),
      });
    }

    const nextRevision = current.revision + 1;
    const now = Math.max(current.updatedAtMs, input.nowMs ?? cb.nowMs());
    const nextBlocks = applyEditOperationsToBlocks({
      current,
      operations: input.operations,
      callerAuthor,
      callerActorId,
      nextRevision,
      now,
    });
    const nextTitle = input.title !== undefined ? input.title.trim() : current.title;
    if (!nextTitle) throw new NoteValidationError("Note title must be non-empty");
    const nextTags = input.tags !== undefined ? normalizeNoteTags(input.tags) : current.tags;

    const updated = cb.persistNoteStateInTx({
      id: current.id,
      spaceId: current.spaceId,
      compartmentId: current.compartmentId,
      title: nextTitle,
      revision: nextRevision,
      tags: nextTags,
      blocks: nextBlocks,
      createdAtMs: current.createdAtMs,
      updatedAtMs: now,
      isNew: false,
      revisionMeta: {
        author: callerAuthor,
        actorId: callerActorId,
        actorKind: input.actorKind ?? deriveNoteRevisionActorKind(callerAuthor, callerActorId),
        sourceKind: input.sourceKind ?? "batch_commit",
        changeSummary: input.changeSummary ?? "Batch edit committed",
        batchId: item.batchId ?? input.batchId ?? null,
        maxRevisionsPerNote: cb.maxRevisionsPerNote,
      },
    });

    outcomes.push({
      noteId: current.id,
      priorSnapshot: {
        noteId: current.id,
        title: current.title,
        tags: [...current.tags],
        priorRevision: current.revision,
        newRevision: updated.revision,
        blocks: current.blocks.map((b) => ({ ...b, attribution: { ...b.attribution } })),
      },
      updated,
    });
  }
  return outcomes;
}

/**
 * Restores exact prior note snapshots (preserving original block `author`, `actorId`, `createdAtMs`,
 * `updatedAtMs`, `block_revision`, and `source_ref`!) inside a single transaction.
 * If ANY note's current revision drifted due to a concurrent edit, preserves user edits and returns
 * `ConflictPreservedUserEdit` with zero writes!
 */
export function restoreBatchNoteSnapshotsInTx(
  items: readonly BatchNoteSnapshotRestoreItem[],
  cb: NoteBatchTxCallbacks,
): BatchNoteRestoreResult {
  if (items.length === 0) return { status: "Restored", restored: [] };

  const loaded: Array<{ item: BatchNoteSnapshotRestoreItem; current: NoteDocument }> = [];
  const conflicts: Array<{ noteId: string; expectedRevision: number; actualRevision: number }> = [];

  for (const item of items) {
    const validNoteId = IdSchema.parse(item.noteId);
    const current = cb.loadNoteInTx(validNoteId, item.spaceId);
    if (current.revision !== item.expectedCurrentRevision) {
      conflicts.push({
        noteId: validNoteId,
        expectedRevision: item.expectedCurrentRevision,
        actualRevision: current.revision,
      });
    } else {
      loaded.push({ item, current });
    }
  }

  if (conflicts.length > 0) {
    return { status: "ConflictPreservedUserEdit", conflicts };
  }

  const restored: NoteDocument[] = [];
  for (const { item, current } of loaded) {
    const now = Math.max(current.updatedAtMs, item.nowMs ?? cb.nowMs());
    const normalizedBlocks = item.blocks.map((b, idx) => {
      const parsed = NoteBlockSchema.parse(b);
      return {
        ...parsed,
        noteId: current.id,
        position: idx,
        contentHash: computeBlockContentHash(parsed.kind, parsed.headingLevel, parsed.content),
      };
    });
    const restoreAuthor = item.author ? NoteBlockAuthorSchema.parse(item.author) : "silan";
    const restoreActorId = item.actorId ? IdSchema.parse(item.actorId) : "daemon:batch_undo";
    const doc = cb.persistNoteStateInTx({
      id: current.id,
      spaceId: current.spaceId,
      compartmentId: current.compartmentId,
      title: item.title.trim() || current.title,
      revision: current.revision + 1,
      tags: normalizeNoteTags(item.tags),
      blocks: normalizedBlocks,
      createdAtMs: current.createdAtMs,
      updatedAtMs: now,
      isNew: false,
      revisionMeta: {
        author: restoreAuthor,
        actorId: restoreActorId,
        actorKind: deriveNoteRevisionActorKind(restoreAuthor, restoreActorId),
        sourceKind: "batch_undo",
        changeSummary: "Batch edit undone",
        batchId: item.batchId ?? null,
        maxRevisionsPerNote: cb.maxRevisionsPerNote,
      },
    });
    restored.push(doc);
  }
  return { status: "Restored", restored };
}
