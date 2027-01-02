import type { DatabaseSync } from "node:sqlite";
import { CompartmentIdSchema, IdSchema, SpaceIdSchema } from "../../contracts/src/common.ts";
import { NoteBlockAuthorSchema } from "../../contracts/src/v03-cognition.ts";
import { loadNoteDocumentFromDb, normalizeNoteAliases, writeNoteProjectionInTx } from "./mounts.ts";
import {
  capturePreWriteBaselineRevisionIfMissingInTx,
  deriveNoteRevisionActorKind,
  recordNoteRevisionSnapshotInTx,
} from "./revisions.ts";
import type { NoteRow } from "./schema.ts";
import { deleteNoteTodayWidgetsInTx, personalSoftwareTableExists } from "./surface-evolution.ts";
import {
  NoteBoundaryError,
  NoteNotFoundError,
  NoteValidationError,
  type NoteBlockAuthor,
  type NoteDocument,
  type NoteOwnershipMode,
} from "./types.ts";

export interface MoveNoteToSpaceInput {
  readonly expectedSourceSpaceId?: string;
  readonly targetSpaceId: string;
  readonly targetCompartmentId: string;
  readonly targetIsSharedSpace?: boolean;
  readonly author: NoteBlockAuthor;
  readonly actorId: string;
  readonly changeSummary?: string;
  readonly maxRevisionsPerNote?: number;
  readonly nowMs?: number;
}

export interface MoveNoteToSpaceResult {
  readonly note: NoteDocument;
  readonly sourceSpaceId: string;
  readonly sourceCompartmentId: string;
}

/**
 * Atomically moves an existing note to `targetSpaceId` + `targetCompartmentId` in a single transaction:
 * - Preserves `id`, `title`, `tags`, and every block (`id`, `kind`, `headingLevel`, `content`, `sourceRef`, `author`, `actorId`).
 * - Updates `space_id` and `compartment_id` across `notes`, `note_sections`, `note_blocks`, `note_fts`, and `note_revisions`
 *   so crypto-shredding / Forget on the target compartment wipes 100% of live + historical snapshots.
 */
export function moveNoteToSpaceInDb(
  db: DatabaseSync,
  noteId: string,
  input: MoveNoteToSpaceInput,
  clockNowMs: () => number,
): MoveNoteToSpaceResult {
  const validNoteId = IdSchema.parse(noteId);
  const targetSpaceId = SpaceIdSchema.parse(input.targetSpaceId);
  const targetCompartmentId = CompartmentIdSchema.parse(input.targetCompartmentId);
  const callerAuthor = NoteBlockAuthorSchema.parse(input.author);
  const callerActorId = IdSchema.parse(input.actorId);
  if (targetSpaceId === "spc_personal_inbox") {
    throw new NoteValidationError("InvalidTargetSpace: cannot move notes into spc_personal_inbox");
  }

  db.exec("BEGIN IMMEDIATE");
  try {
    const rawRow = db.prepare(`SELECT * FROM notes WHERE id = ?`).get(validNoteId) as NoteRow | undefined;
    if (!rawRow) throw new NoteNotFoundError(validNoteId);
    if (input.expectedSourceSpaceId !== undefined && rawRow.space_id !== input.expectedSourceSpaceId) {
      throw new NoteBoundaryError(validNoteId, input.expectedSourceSpaceId, rawRow.space_id);
    }
    const sourceSpaceId = rawRow.space_id;
    const sourceCompartmentId = rawRow.compartment_id;
    const current = loadNoteDocumentFromDb(db, validNoteId);
    if (!current) throw new NoteNotFoundError(validNoteId);
    if (sourceSpaceId === targetSpaceId && sourceCompartmentId === targetCompartmentId) {
      db.exec("COMMIT");
      return { note: current, sourceSpaceId, sourceCompartmentId };
    }

    capturePreWriteBaselineRevisionIfMissingInTx(db, validNoteId);

    const now = Math.max(current.updatedAtMs, input.nowMs ?? clockNowMs());
    const nextRevision = current.revision + 1;
    const nextOwnershipMode: NoteOwnershipMode = input.targetIsSharedSpace
      ? "space_exclusive"
      : (current.ownershipMode ?? "space_exclusive");
    const aliases = normalizeNoteAliases(current.aliases);

    if (input.targetIsSharedSpace) {
      db.prepare(`DELETE FROM note_space_mounts WHERE note_id = ?`).run(validNoteId);
      deleteNoteTodayWidgetsInTx(db, validNoteId);
    } else {
      db.prepare(`DELETE FROM note_space_mounts WHERE note_id = ? AND space_id = ?`).run(validNoteId, targetSpaceId);
      if (personalSoftwareTableExists(db, "today_pinned_widgets")) {
        db.prepare(
          `UPDATE today_pinned_widgets SET space_id = ?, source_compartment_id = ?, updated_at_ms = ? WHERE note_id = ?`,
        ).run(targetSpaceId, targetCompartmentId, now, validNoteId);
      }
    }

    if (sourceCompartmentId !== targetCompartmentId) {
      db.prepare(
        `UPDATE note_wiki_links SET dst_note_id = NULL, dst_compartment_id = NULL, resolved = 0 WHERE dst_note_id = ? AND src_compartment_id != ?`,
      ).run(validNoteId, targetCompartmentId);
      db.prepare(
        `UPDATE note_wiki_links SET dst_compartment_id = ? WHERE dst_note_id = ? AND src_compartment_id = ?`,
      ).run(targetCompartmentId, validNoteId, targetCompartmentId);
    }

    db.prepare(
      `UPDATE notes SET space_id = ?, compartment_id = ?, ownership_mode = ?, revision = ?, updated_at_ms = ? WHERE id = ?`,
    ).run(targetSpaceId, targetCompartmentId, nextOwnershipMode, nextRevision, now, validNoteId);

    db.prepare(`UPDATE note_revisions SET space_id = ?, compartment_id = ? WHERE note_id = ?`).run(
      targetSpaceId,
      targetCompartmentId,
      validNoteId,
    );

    writeNoteProjectionInTx(db, {
      noteId: validNoteId,
      spaceId: targetSpaceId,
      compartmentId: targetCompartmentId,
      title: current.title,
      ownershipMode: nextOwnershipMode,
      canonicalSlug: current.canonicalSlug ?? null,
      aliases,
      blocks: current.blocks,
      updatedAtMs: now,
      clearExisting: true,
    });

    const moved = loadNoteDocumentFromDb(db, validNoteId);
    if (!moved) throw new NoteNotFoundError(validNoteId);
    recordNoteRevisionSnapshotInTx(db, moved, {
      author: callerAuthor,
      actorId: callerActorId,
      actorKind: deriveNoteRevisionActorKind(callerAuthor, callerActorId),
      sourceKind: "sync",
      changeSummary: input.changeSummary ?? `Moved note from '${sourceSpaceId}' to '${targetSpaceId}'`,
      maxRevisionsPerNote: input.maxRevisionsPerNote,
    });

    db.exec("COMMIT");
    return { note: moved, sourceSpaceId, sourceCompartmentId };
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}
