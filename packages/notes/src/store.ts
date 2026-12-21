import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { CompartmentIdSchema, IdSchema, SpaceIdSchema } from "../../contracts/src/common.ts";
import {
  NoteBlockAuthorSchema,
  NoteBlockKindSchema,
  NoteBlockSchema,
} from "../../contracts/src/v03-cognition.ts";
import {
  DailyDateKeySchema,
  NoteOwnershipModeSchema,
  NotePageKindSchema,
  WikiPageStatusSchema,
} from "../../contracts/src/v055-memory-wiki.ts";
import {
  applyCanvasPatchInDb,
  createCanvasInDb,
  deleteCanvasInDb,
  exportJsonCanvas10FromDb,
  getCanvasFromDb,
  importJsonCanvas10InDb,
  listCanvasesFromDb,
  searchCanvasesInDb,
  type ApplyCanvasPatchInput,
  type ApplyCanvasPatchResult,
  type CanvasSearchHit,
  type CreateCanvasInput,
  type DeleteCanvasResult,
  type ListCanvasesOptions,
  type SearchCanvasesParams,
} from "./canvas-store.ts";
import type { ImportJsonCanvasInput } from "./canvas-io.ts";
import type { CanvasDocument, CanvasSummary, JsonCanvas10File } from "../../contracts/src/v055-canvas.ts";
import {
  applyBatchNoteEditsInTx,
  restoreBatchNoteSnapshotsInTx,
  type BatchNoteEditItem,
  type BatchNoteEditOutcome,
  type BatchNoteRestoreResult,
  type BatchNoteSnapshotRestoreItem,
} from "./batch.ts";
import {
  applyEditOperationsToBlocks,
  buildStaleConflicts,
  mergeImportedMarkdownBlocks,
  normalizeNoteTags,
  resolveHeadingLevel,
} from "./edits.ts";
import {
  computeBlockContentHash,
  exportBlocksToMarkdown,
  parseMarkdownToBlocks,
} from "./markdown.ts";
import {
  canAccessNoteInSpace,
  listNoteSpaceMounts,
  listNotesFromDb,
  loadNoteDocumentFromDb,
  mountNoteToSpaces,
  normalizeNoteAliases,
  persistNoteStateHelperInTx,
  replaceNoteSpaceMounts,
  unmountNoteFromSpace,
  type MountTargetSpec,
  type PersistNoteStateParams,
} from "./mounts.ts";
import {
  initNotesSchema,
  mapNoteBlockRow,
  mapNoteSectionRow,
  type NoteBlockRow,
  type NoteRow,
  type NoteSectionRow,
} from "./schema.ts";
import { purgeCompartmentNotes, searchNotesInDb } from "./search.ts";
import {
  NoteBoundaryError,
  NoteNotFoundError,
  NoteValidationError,
  RevisionConflictError,
  type ApplyNoteEditsInput,
  type CreateNoteInput,
  type ExportMarkdownOptions,
  type ImportMarkdownIntoNoteInput,
  type ListNotesOptions,
  type NoteBacklinkSummary,
  type NoteBlock,
  type NoteBlockDraft,
  type NoteDocument,
  type NoteMountScope,
  type NoteSearchHit,
  type NoteSection,
  type NoteSpaceMount,
  type NoteStoreOptions,
  type PurgeCompartmentNotesResult,
  type ReadNoteSectionResult,
  type SearchNotesParams,
} from "./types.ts";
import { listNoteBacklinks, recordBlockSourceCompartmentsInTx } from "./wiki-links.ts";

/**
 * Ring-1.5 Canonical Block-Note Store (`F-01.06` + v0.5.5 multi-space mounts, Today & personal Wiki).
 * Guarantees baseRevision optimistic locking, human-block anti-overwrite protection,
 * deterministic bidirectional Markdown import/export, zero-copy multi-space mounts,
 * section catalog reads, and selective 0-byte compartment purge.
 */
export class NoteStore {
  readonly dbPath: string | null;
  private readonly db: DatabaseSync;
  private readonly ownsDb: boolean;
  private readonly nowMs: () => number;
  private closed = false;

  constructor(opts: NoteStoreOptions = {}) {
    if (opts.db && opts.dbPath) {
      throw new NoteValidationError("Provide either 'db' or 'dbPath', not both");
    }
    this.ownsDb = !opts.db;
    this.dbPath = opts.db ? null : (opts.dbPath ?? ":memory:");
    this.db = opts.db ?? new DatabaseSync(this.dbPath!);
    this.nowMs = opts.nowMs ?? (() => Date.now());
    initNotesSchema(this.db);
  }

  getDatabase(): DatabaseSync {
    return this.db;
  }

  private runInTx<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const res = fn();
      this.db.exec("COMMIT");
      return res;
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  private loadNoteInTx(noteId: string, expectedSpaceId?: string): NoteDocument {
    const doc = loadNoteDocumentFromDb(this.db, noteId, expectedSpaceId);
    if (!doc) throw new NoteNotFoundError(noteId);
    return doc;
  }

  private persistNoteStateInTx(params: PersistNoteStateParams): NoteDocument {
    return persistNoteStateHelperInTx(this.db, params);
  }

  createNote(input: CreateNoteInput): NoteDocument {
    const id = input.id ? IdSchema.parse(input.id) : `note_${crypto.randomUUID().slice(0, 12)}`;
    const spaceId = SpaceIdSchema.parse(input.spaceId);
    const compartmentId = CompartmentIdSchema.parse(input.compartmentId);
    const title = input.title.trim();
    if (!title) throw new NoteValidationError("Note title must be non-empty");
    const defaultAuthor = NoteBlockAuthorSchema.parse(input.author);
    const defaultActorId = IdSchema.parse(input.actorId);
    const now = input.nowMs ?? this.nowMs();
    const tags = normalizeNoteTags(input.tags);
    const ownershipMode = input.ownershipMode ? NoteOwnershipModeSchema.parse(input.ownershipMode) : "space_exclusive";
    const pageKind = input.pageKind ? NotePageKindSchema.parse(input.pageKind) : "standard";
    const dailyDate = input.dailyDate ? DailyDateKeySchema.parse(input.dailyDate) : null;
    const canonicalSlug = input.canonicalSlug ? input.canonicalSlug.trim().slice(0, 160) : null;
    const aliases = normalizeNoteAliases(input.aliases);
    const wikiStatus = input.wikiStatus ? WikiPageStatusSchema.parse(input.wikiStatus) : "active";

    if (input.markdown !== undefined && input.blocks !== undefined) {
      throw new NoteValidationError("Provide either 'blocks' or 'markdown', not both");
    }

    const drafts: NoteBlockDraft[] = [];
    if (input.markdown !== undefined) {
      for (const parsed of parseMarkdownToBlocks(input.markdown)) {
        const author = defaultAuthor === "user" && parsed.anchorAuthor ? parsed.anchorAuthor : defaultAuthor;
        drafts.push({
          id: parsed.anchorId,
          kind: parsed.kind,
          headingLevel: parsed.headingLevel,
          content: parsed.content,
          author,
          actorId: defaultActorId,
        });
      }
    } else if (input.blocks) {
      for (const b of input.blocks) {
        const blockAuthor = b.author ?? defaultAuthor;
        if (defaultAuthor !== "user" && blockAuthor === "user") {
          throw new NoteValidationError("Non-user caller cannot forge user-authored blocks");
        }
        drafts.push(b);
      }
    }

    const seenIds = new Set<string>();
    const blocks: NoteBlock[] = drafts.map((d, idx) => {
      const kind = NoteBlockKindSchema.parse(d.kind);
      const headingLevel = resolveHeadingLevel(kind, d.headingLevel);
      const blockId = d.id ? IdSchema.parse(d.id) : `blk_${crypto.randomUUID().slice(0, 12)}`;
      if (seenIds.has(blockId)) {
        throw new NoteValidationError(`Duplicate block id '${blockId}' in note '${id}'`);
      }
      seenIds.add(blockId);
      const author = NoteBlockAuthorSchema.parse(d.author ?? defaultAuthor);
      const actorId = IdSchema.parse(d.actorId ?? defaultActorId);
      return NoteBlockSchema.parse({
        id: blockId,
        noteId: id,
        sectionId: null,
        position: idx,
        kind,
        headingLevel,
        content: d.content,
        contentHash: computeBlockContentHash(kind, headingLevel, d.content),
        author,
        attribution: {
          author,
          actorId,
          createdAtMs: now,
          updatedAtMs: now,
          revision: 1,
          ...(d.sourceRef ? { sourceRef: d.sourceRef } : {}),
        },
      });
    });

    return this.runInTx(() => {
      const exists = this.db.prepare(`SELECT id FROM notes WHERE id = ?`).get(id) as { id: string } | undefined;
      if (exists) {
        throw new NoteValidationError(`DuplicateNoteId: note '${id}' already exists`);
      }
      return this.persistNoteStateInTx({
        id,
        spaceId,
        compartmentId,
        title,
        revision: 1,
        tags,
        blocks,
        createdAtMs: now,
        updatedAtMs: now,
        isNew: true,
        ownershipMode,
        pageKind,
        dailyDate,
        canonicalSlug,
        aliases,
        wikiStatus,
      });
    });
  }

  getNote(noteId: string, opts?: { spaceId?: string }): NoteDocument | null {
    return loadNoteDocumentFromDb(this.db, noteId, opts?.spaceId);
  }

  listNotes(opts?: ListNotesOptions): NoteDocument[] {
    return listNotesFromDb(this.db, opts);
  }

  applyEdits(noteId: string, input: ApplyNoteEditsInput): NoteDocument {
    const validNoteId = IdSchema.parse(noteId);
    if (!Number.isInteger(input.baseRevision) || input.baseRevision < 1) {
      throw new NoteValidationError("baseRevision must be an integer >= 1");
    }
    const callerAuthor = NoteBlockAuthorSchema.parse(input.author);
    const callerActorId = IdSchema.parse(input.actorId);

    return this.runInTx(() => {
      const current = this.loadNoteInTx(validNoteId, input.spaceId);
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
      const now = Math.max(current.updatedAtMs, input.nowMs ?? this.nowMs());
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

      return this.persistNoteStateInTx({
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
        ...(input.aliases !== undefined ? { aliases: normalizeNoteAliases(input.aliases) } : {}),
        ...(input.wikiStatus !== undefined ? { wikiStatus: WikiPageStatusSchema.parse(input.wikiStatus) } : {}),
        ...(input.canonicalSlug !== undefined
          ? { canonicalSlug: input.canonicalSlug ? input.canonicalSlug.trim().slice(0, 160) : null }
          : {}),
      });
    });
  }

  applyBatchEdits(items: readonly BatchNoteEditItem[]): BatchNoteEditOutcome[] {
    return this.runInTx(() =>
      applyBatchNoteEditsInTx(items, {
        loadNoteInTx: (id, sp) => this.loadNoteInTx(id, sp),
        persistNoteStateInTx: (p) => this.persistNoteStateInTx(p),
        nowMs: this.nowMs,
      }),
    );
  }

  restoreBatchSnapshots(items: readonly BatchNoteSnapshotRestoreItem[]): BatchNoteRestoreResult {
    return this.runInTx(() =>
      restoreBatchNoteSnapshotsInTx(items, {
        loadNoteInTx: (id, sp) => this.loadNoteInTx(id, sp),
        persistNoteStateInTx: (p) => this.persistNoteStateInTx(p),
        nowMs: this.nowMs,
      }),
    );
  }

  exportMarkdown(noteId: string, opts?: ExportMarkdownOptions & { spaceId?: string }): string {
    const doc = this.getNote(noteId, opts?.spaceId !== undefined ? { spaceId: opts.spaceId } : undefined);
    if (!doc) throw new NoteNotFoundError(noteId);
    return exportBlocksToMarkdown(doc.blocks, { includeAnchors: opts?.includeAnchors });
  }

  importMarkdownIntoNote(noteId: string, input: ImportMarkdownIntoNoteInput): NoteDocument {
    const validNoteId = IdSchema.parse(noteId);
    if (!Number.isInteger(input.baseRevision) || input.baseRevision < 1) {
      throw new NoteValidationError("baseRevision must be an integer >= 1");
    }
    const callerAuthor = NoteBlockAuthorSchema.parse(input.author);
    const callerActorId = IdSchema.parse(input.actorId);

    return this.runInTx(() => {
      const current = this.loadNoteInTx(validNoteId, input.spaceId);
      if (current.revision !== input.baseRevision) {
        throw new RevisionConflictError({
          noteId: validNoteId,
          expectedRevision: input.baseRevision,
          actualRevision: current.revision,
          conflicts: [
            {
              blockId: validNoteId,
              kind: "revision_stale",
              reason: `Markdown import targeted stale baseRevision ${input.baseRevision} (latest is ${current.revision})`,
            },
          ],
        });
      }

      const nextRevision = current.revision + 1;
      const now = Math.max(current.updatedAtMs, input.nowMs ?? this.nowMs());
      const nextBlocks = mergeImportedMarkdownBlocks({
        current,
        markdown: input.markdown,
        callerAuthor,
        callerActorId,
        nextRevision,
        now,
      });

      const nextTitle = input.title !== undefined ? input.title.trim() : current.title;
      if (!nextTitle) throw new NoteValidationError("Note title must be non-empty");
      const nextTags = input.tags !== undefined ? normalizeNoteTags(input.tags) : current.tags;

      return this.persistNoteStateInTx({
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
      });
    });
  }

  /** Lightweight section catalog for L1 memory assembly (eliminates silent truncation). */
  listSections(noteId: string, opts?: { spaceId?: string }): NoteSection[] {
    const noteRow = this.db
      .prepare(`SELECT id, space_id, ownership_mode FROM notes WHERE id = ?`)
      .get(noteId) as Pick<NoteRow, "id" | "space_id" | "ownership_mode"> | undefined;
    if (!noteRow) throw new NoteNotFoundError(noteId);
    if (opts?.spaceId !== undefined && !canAccessNoteInSpace(this.db, noteRow, opts.spaceId)) {
      throw new NoteBoundaryError(noteId, opts.spaceId, noteRow.space_id);
    }
    const rows = this.db
      .prepare(`SELECT * FROM note_sections WHERE note_id = ? ORDER BY position ASC`)
      .all(noteId) as unknown as NoteSectionRow[];
    return rows.map(mapNoteSectionRow);
  }

  /** Lossless full-section read by sectionId. */
  readSection(
    noteId: string,
    sectionId: string,
    opts?: { spaceId?: string; includeAnchors?: boolean },
  ): ReadNoteSectionResult | null {
    const noteRow = this.db
      .prepare(`SELECT id, space_id, compartment_id, revision, ownership_mode FROM notes WHERE id = ?`)
      .get(noteId) as Pick<NoteRow, "id" | "space_id" | "compartment_id" | "revision" | "ownership_mode"> | undefined;
    if (!noteRow) throw new NoteNotFoundError(noteId);
    if (opts?.spaceId !== undefined && !canAccessNoteInSpace(this.db, noteRow, opts.spaceId)) {
      throw new NoteBoundaryError(noteId, opts.spaceId, noteRow.space_id);
    }
    const sectionRow = this.db
      .prepare(`SELECT * FROM note_sections WHERE note_id = ? AND id = ?`)
      .get(noteId, sectionId) as NoteSectionRow | undefined;
    if (!sectionRow) return null;
    const blockRows = this.db
      .prepare(`SELECT * FROM note_blocks WHERE note_id = ? AND section_id = ? ORDER BY position ASC`)
      .all(noteId, sectionId) as unknown as NoteBlockRow[];
    const section = mapNoteSectionRow(sectionRow);
    const blocks = blockRows.map(mapNoteBlockRow);
    return {
      noteId: noteRow.id,
      spaceId: noteRow.space_id,
      compartmentId: noteRow.compartment_id,
      revision: noteRow.revision,
      section,
      blocks,
      markdown: exportBlocksToMarkdown(blocks, { includeAnchors: opts?.includeAnchors ?? true }),
    };
  }

  searchNotes(params: SearchNotesParams): NoteSearchHit[] {
    return searchNotesInDb(this.db, params);
  }

  listNoteMounts(noteId: string): NoteSpaceMount[] {
    return listNoteSpaceMounts(this.db, noteId);
  }

  mountNote(noteId: string, mounts: readonly MountTargetSpec[], mountedBy: string, nowMs?: number): NoteSpaceMount[] {
    return mountNoteToSpaces(this.db, { noteId, mounts, mountedBy, nowMs: nowMs ?? this.nowMs() });
  }

  replaceNoteMounts(noteId: string, mounts: readonly MountTargetSpec[], mountedBy: string, nowMs?: number): NoteSpaceMount[] {
    return replaceNoteSpaceMounts(this.db, { noteId, mounts, mountedBy, nowMs: nowMs ?? this.nowMs() });
  }

  unmountNote(noteId: string, spaceId: string, opts?: { mountScope?: NoteMountScope; blockId?: string }): number {
    return unmountNoteFromSpace(this.db, { noteId, spaceId, ...opts });
  }

  listBacklinks(noteId: string, opts?: { excludedCompartmentIds?: readonly string[] }): NoteBacklinkSummary {
    return listNoteBacklinks(this.db, noteId, opts);
  }

  recordBlockSourceCompartments(noteId: string, blockId: string, sourceCompartmentIds: readonly string[]): void {
    recordBlockSourceCompartmentsInTx(this.db, noteId, blockId, sourceCompartmentIds);
  }

  deleteNote(
    noteId: string,
    spaceId?: string,
  ): { deleted: true; noteId: string; spaceId: string; compartmentId: string; deletedBlocks: number } {
    const validNoteId = IdSchema.parse(noteId);
    return this.runInTx(() => {
      const row = this.db
        .prepare(`SELECT id, space_id, compartment_id FROM notes WHERE id = ?`)
        .get(validNoteId) as { id: string; space_id: string; compartment_id: string } | undefined;
      if (!row) throw new NoteNotFoundError(validNoteId);
      // Ownership check: cannot delete a personal note from a space where it is only mounted.
      if (spaceId !== undefined && row.space_id !== spaceId) {
        throw new NoteBoundaryError(validNoteId, spaceId, row.space_id);
      }
      this.db
        .prepare(
          `UPDATE note_wiki_links SET dst_note_id = NULL, dst_compartment_id = NULL, resolved = 0 WHERE dst_note_id = ?`,
        )
        .run(validNoteId);
      this.db.prepare(`UPDATE canvas_nodes SET ref_note_id = NULL WHERE ref_note_id = ?`).run(validNoteId);
      this.db.prepare(`DELETE FROM note_fts WHERE note_id = ?`).run(validNoteId);
      this.db.exec(`INSERT INTO note_fts(note_fts) VALUES('optimize')`);
      const blkDel = this.db.prepare(`DELETE FROM note_blocks WHERE note_id = ?`).run(validNoteId);
      this.db.prepare(`DELETE FROM note_sections WHERE note_id = ?`).run(validNoteId);
      this.db.prepare(`DELETE FROM notes WHERE id = ?`).run(validNoteId);
      return {
        deleted: true as const,
        noteId: row.id,
        spaceId: row.space_id,
        compartmentId: row.compartment_id,
        deletedBlocks: Number(blkDel.changes),
      };
    });
  }

  createCanvas(input: CreateCanvasInput): CanvasDocument {
    return createCanvasInDb(this.db, input, this.nowMs);
  }

  getCanvas(canvasId: string, opts?: { spaceId?: string }): CanvasDocument | null {
    return getCanvasFromDb(this.db, canvasId, opts);
  }

  listCanvases(opts?: ListCanvasesOptions): CanvasSummary[] {
    return listCanvasesFromDb(this.db, opts);
  }

  applyCanvasPatch(canvasId: string, input: ApplyCanvasPatchInput): ApplyCanvasPatchResult {
    return applyCanvasPatchInDb(this.db, canvasId, input, this.nowMs);
  }

  deleteCanvas(canvasId: string, spaceId?: string, opts?: { skipVacuum?: boolean }): DeleteCanvasResult {
    return deleteCanvasInDb(this.db, canvasId, spaceId, opts);
  }

  searchCanvases(params: SearchCanvasesParams): CanvasSearchHit[] {
    return searchCanvasesInDb(this.db, params);
  }

  exportJsonCanvas10(canvasId: string, opts?: { spaceId?: string }): JsonCanvas10File {
    return exportJsonCanvas10FromDb(this.db, canvasId, opts);
  }

  importJsonCanvas10(input: ImportJsonCanvasInput): CanvasDocument {
    return importJsonCanvas10InDb(this.db, input, this.nowMs);
  }

  purgeCompartmentNotes(
    compartmentId: string,
    opts?: { inExistingTx?: boolean; skipVacuum?: boolean },
  ): PurgeCompartmentNotesResult {
    return purgeCompartmentNotes(this.db, compartmentId, opts);
  }

  close(): void {
    if (this.closed) return;
    if (this.ownsDb) this.db.close();
    this.closed = true;
  }
}
