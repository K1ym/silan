import type { DatabaseSync } from "node:sqlite";
import { IdSchema } from "../../contracts/src/common.ts";
import {
  NoteBlockAuthorSchema,
  NoteBlockKindSchema,
  NoteBlockSchema,
} from "../../contracts/src/v03-cognition.ts";
import type { CanvasDocument, CanvasNodeInput } from "../../contracts/src/v055-canvas.ts";
import {
  BlockCanvasReferenceSchema,
  CanvasBlockTransclusionSchema,
  type BlockCanvasReference,
  type CanvasBlockTransclusion,
  type NoteRevisionActorKind,
  type NoteRevisionSourceKind,
} from "../../contracts/src/v059-notes-canvas-policy.ts";
import { resolveHeadingLevel } from "./edits.ts";
import { computeBlockContentHash, deriveNoteSections } from "./markdown.ts";
import { loadNoteDocumentFromDb, persistNoteStateHelperInTx } from "./mounts.ts";
import { deriveNoteRevisionActorKind } from "./revisions.ts";
import type { NoteBlockRow, NoteRow } from "./schema.ts";
import {
  BlockRevisionConflictError,
  HumanBlockProtectedError,
  NoteBlockNotFoundError,
  NoteBoundaryError,
  NoteNotFoundError,
  NoteValidationError,
  type NoteBlock,
  type NoteBlockAuthor,
  type NoteBlockKind,
  type NoteDocument,
} from "./types.ts";

export interface NoteBlockAccessOptions {
  strictCompartmentId?: string | null;
}

export type SpaceNoteMountAccess =
  | { readonly mode: "owner" }
  | { readonly mode: "page_mount" }
  | { readonly mode: "block_mount"; readonly mountedBlockIds: ReadonlySet<string> }
  | { readonly mode: "none" };

export function getSpaceNoteMountAccessInDb(
  db: DatabaseSync,
  noteRow: Pick<NoteRow, "id" | "space_id" | "compartment_id" | "ownership_mode">,
  spaceId: string,
  opts?: NoteBlockAccessOptions,
): SpaceNoteMountAccess {
  if (opts?.strictCompartmentId !== undefined && opts.strictCompartmentId !== null) {
    return noteRow.space_id === spaceId && noteRow.compartment_id === opts.strictCompartmentId
      ? { mode: "owner" }
      : { mode: "none" };
  }
  if (noteRow.space_id === spaceId) return { mode: "owner" };
  if ((noteRow.ownership_mode ?? "space_exclusive") !== "personal_mountable") return { mode: "none" };
  const rows = db
    .prepare(`SELECT mount_scope, block_id FROM note_space_mounts WHERE note_id = ? AND space_id = ?`)
    .all(noteRow.id, spaceId) as Array<{ mount_scope: string; block_id: string }>;
  if (rows.length === 0) return { mode: "none" };
  if (rows.some((r) => r.mount_scope === "page")) return { mode: "page_mount" };
  const mountedBlockIds = new Set<string>(
    rows.filter((r) => r.mount_scope === "block" && r.block_id.length > 0).map((r) => r.block_id),
  );
  return mountedBlockIds.size > 0 ? { mode: "block_mount", mountedBlockIds } : { mode: "none" };
}

/**
 * Filters a list of `blockIds` down to only those readable by `spaceId` (M2: prevents leaking unmounted
 * sibling block IDs to spaces that only hold `mount_scope = 'block'` mounts).
 */
export function filterAccessibleBlockIdsForSpaceInDb(
  db: DatabaseSync,
  noteId: string,
  spaceId: string,
  blockIds: readonly string[],
  opts?: NoteBlockAccessOptions,
): string[] {
  const noteRow = db
    .prepare(`SELECT id, space_id, compartment_id, ownership_mode FROM notes WHERE id = ?`)
    .get(noteId) as Pick<NoteRow, "id" | "space_id" | "compartment_id" | "ownership_mode"> | undefined;
  if (!noteRow) return [];
  const access = getSpaceNoteMountAccessInDb(db, noteRow, spaceId, opts);
  if (access.mode === "none") return [];
  if (access.mode === "owner" || access.mode === "page_mount") return [...blockIds];
  return blockIds.filter((id) => access.mountedBlockIds.has(id));
}

/**
 * Checks whether `spaceId` is allowed to read/reference `(noteRow.id, blockId)`.
 * - Mode A Shared Spaces (`strictCompartmentId !== null`): strictly same-space, same-compartment only.
 * - Personal Spaces: owning space OR `personal_mountable` note with a `'page'` mount OR matching `'block'` mount.
 */
export function canAccessNoteBlockInSpace(
  db: DatabaseSync,
  noteRow: Pick<NoteRow, "id" | "space_id" | "compartment_id" | "ownership_mode">,
  blockId: string,
  spaceId: string,
  opts?: NoteBlockAccessOptions,
): boolean {
  const access = getSpaceNoteMountAccessInDb(db, noteRow, spaceId, opts);
  if (access.mode === "owner" || access.mode === "page_mount") return true;
  if (access.mode === "block_mount") return access.mountedBlockIds.has(blockId);
  return false;
}

/**
 * Validates that every block-level transclusion node (`silan.refBlockId !== undefined`) targets a readable
 * note and an existing block within the caller's space (preventing cross-space IDOR).
 * Legacy `refNoteId`-only nodes (without `refBlockId`) are left untouched for backwards compatibility.
 */
export function validateCanvasBlockRefsInDb(
  db: DatabaseSync,
  params: {
    spaceId: string;
    strictCompartmentId?: string | null;
    excludedCompartmentIds?: readonly string[];
    nodes: ReadonlyArray<Pick<CanvasNodeInput, "id" | "silan">>;
  },
): void {
  const excludedSet = new Set(params.excludedCompartmentIds ?? []);
  const noteStmt = db.prepare(`SELECT id, space_id, compartment_id, ownership_mode FROM notes WHERE id = ?`);
  const blockStmt = db.prepare(`SELECT 1 AS ok FROM note_blocks WHERE note_id = ? AND id = ? LIMIT 1`);

  for (const node of params.nodes) {
    const refBlockId = node.silan?.refBlockId;
    if (refBlockId === undefined) continue;
    const refNoteId = node.silan?.refNoteId;
    if (refNoteId === undefined) {
      throw new NoteValidationError(
        `CanvasBlockRefInvalid: node '${node.id}' sets refBlockId '${refBlockId}' without refNoteId`,
      );
    }
    const validNoteId = IdSchema.parse(refNoteId);
    const validBlockId = IdSchema.parse(refBlockId);
    const noteRow = noteStmt.get(validNoteId) as
      | Pick<NoteRow, "id" | "space_id" | "compartment_id" | "ownership_mode">
      | undefined;
    if (!noteRow) {
      throw new NoteNotFoundError(validNoteId);
    }
    if (excludedSet.has(noteRow.compartment_id)) {
      throw new NoteBoundaryError(validNoteId, params.spaceId, noteRow.space_id);
    }
    if (
      !canAccessNoteBlockInSpace(db, noteRow, validBlockId, params.spaceId, {
        strictCompartmentId: params.strictCompartmentId,
      })
    ) {
      throw new NoteBoundaryError(validNoteId, params.spaceId, noteRow.space_id);
    }
    const blkHit = blockStmt.get(validNoteId, validBlockId) as { ok?: number } | undefined;
    if (blkHit?.ok !== 1) {
      throw new NoteBlockNotFoundError(validNoteId, validBlockId);
    }
  }
}

/**
 * Live Single-Source-of-Truth projection for canvas block transclusion nodes.
 * Degrades gracefully to `missing_note` / `missing_block` / `access_denied` without ever throwing 500.
 */
export function resolveCanvasBlockTransclusionsInDb(
  db: DatabaseSync,
  params: {
    spaceId: string;
    strictCompartmentId?: string | null;
    excludedCompartmentIds?: readonly string[];
    canvas: CanvasDocument;
  },
): Record<string, CanvasBlockTransclusion> {
  const result: Record<string, CanvasBlockTransclusion> = Object.create(null) as Record<string, CanvasBlockTransclusion>;
  const excludedSet = new Set(params.excludedCompartmentIds ?? []);
  const noteStmt = db.prepare(
    `SELECT id, space_id, compartment_id, title, revision, ownership_mode FROM notes WHERE id = ?`,
  );
  const blockStmt = db.prepare(`SELECT * FROM note_blocks WHERE note_id = ? AND id = ? LIMIT 1`);
  const noteCache = new Map<
    string,
    Pick<NoteRow, "id" | "space_id" | "compartment_id" | "title" | "revision" | "ownership_mode"> | null
  >();

  for (const node of params.canvas.nodes) {
    const refNoteId = node.silan?.refNoteId;
    const refBlockId = node.silan?.refBlockId;
    if (!refNoteId || !refBlockId) continue;

    let noteRow = noteCache.get(refNoteId);
    if (noteRow === undefined) {
      noteRow =
        (noteStmt.get(refNoteId) as
          | Pick<NoteRow, "id" | "space_id" | "compartment_id" | "title" | "revision" | "ownership_mode">
          | undefined) ?? null;
      noteCache.set(refNoteId, noteRow);
    }

    if (!noteRow) {
      result[node.id] = CanvasBlockTransclusionSchema.parse({
        nodeId: node.id,
        refNoteId,
        refBlockId,
        status: "missing_note",
      });
      continue;
    }

    if (
      excludedSet.has(noteRow.compartment_id) ||
      !canAccessNoteBlockInSpace(db, noteRow, refBlockId, params.spaceId, {
        strictCompartmentId: params.strictCompartmentId,
      })
    ) {
      result[node.id] = CanvasBlockTransclusionSchema.parse({
        nodeId: node.id,
        refNoteId,
        refBlockId,
        status: "access_denied",
      });
      continue;
    }

    const blkRow = blockStmt.get(refNoteId, refBlockId) as NoteBlockRow | undefined;
    if (!blkRow) {
      result[node.id] = CanvasBlockTransclusionSchema.parse({
        nodeId: node.id,
        refNoteId,
        refBlockId,
        status: "missing_block",
      });
      continue;
    }

    result[node.id] = CanvasBlockTransclusionSchema.parse({
      nodeId: node.id,
      refNoteId,
      refBlockId,
      status: "resolved",
      noteSpaceId: noteRow.space_id,
      noteTitle: noteRow.title,
      noteRevision: noteRow.revision,
      blockId: blkRow.id,
      kind: blkRow.kind,
      headingLevel: blkRow.heading_level,
      content: blkRow.content,
      contentHash: blkRow.content_hash,
      author: blkRow.author,
      actorId: blkRow.actor_id,
      blockRevision: blkRow.block_revision,
      updatedAtMs: blkRow.updated_at_ms,
    });
  }

  return result;
}

export interface ListBlockCanvasReferencesOptions {
  spaceId: string;
  strictCompartmentId?: string | null;
  allowedSpaceIds?: readonly string[];
  excludedCompartmentIds?: readonly string[];
}

/**
 * Lists all canvases/nodes referencing `(noteId, blockId)` across spaces authorized for the caller.
 * Strictly prevents leaking canvas titles/IDs from unauthorized, unmounted, archived, shared, or shredded spaces.
 */
export function listBlockCanvasReferencesInDb(
  db: DatabaseSync,
  noteId: string,
  blockId: string,
  opts: ListBlockCanvasReferencesOptions,
): BlockCanvasReference[] {
  const validNoteId = IdSchema.parse(noteId);
  const validBlockId = IdSchema.parse(blockId);
  const excludedSet = new Set(opts.excludedCompartmentIds ?? []);

  const noteRow = db
    .prepare(`SELECT id, space_id, compartment_id, ownership_mode FROM notes WHERE id = ?`)
    .get(validNoteId) as Pick<NoteRow, "id" | "space_id" | "compartment_id" | "ownership_mode"> | undefined;
  if (!noteRow) throw new NoteNotFoundError(validNoteId);
  if (excludedSet.has(noteRow.compartment_id)) {
    throw new NoteBoundaryError(validNoteId, opts.spaceId, noteRow.space_id);
  }
  if (
    !canAccessNoteBlockInSpace(db, noteRow, validBlockId, opts.spaceId, {
      strictCompartmentId: opts.strictCompartmentId,
    })
  ) {
    throw new NoteBoundaryError(validNoteId, opts.spaceId, noteRow.space_id);
  }

  const blkExists = db
    .prepare(`SELECT 1 AS ok FROM note_blocks WHERE note_id = ? AND id = ? LIMIT 1`)
    .get(validNoteId, validBlockId) as { ok?: number } | undefined;
  if (blkExists?.ok !== 1) throw new NoteBlockNotFoundError(validNoteId, validBlockId);

  const allowedSet = opts.allowedSpaceIds ? new Set(opts.allowedSpaceIds) : null;
  const rows = db
    .prepare(
      `SELECT n.canvas_id, c.title AS canvas_title, c.space_id, c.compartment_id,
              n.id AS node_id, n.type AS node_type, n.x, n.y, n.width, n.height,
              n.node_revision, n.updated_at_ms
       FROM canvas_nodes n
       JOIN canvases c ON c.id = n.canvas_id
       WHERE n.ref_note_id = ? AND n.ref_block_id = ?
       ORDER BY c.updated_at_ms DESC, n.canvas_id ASC, n.id ASC`,
    )
    .all(validNoteId, validBlockId) as unknown as Array<{
    canvas_id: string;
    canvas_title: string;
    space_id: string;
    compartment_id: string;
    node_id: string;
    node_type: "text" | "file" | "link" | "group";
    x: number;
    y: number;
    width: number;
    height: number;
    node_revision: number;
    updated_at_ms: number;
  }>;

  const references: BlockCanvasReference[] = [];
  for (const r of rows) {
    if (excludedSet.has(r.compartment_id)) continue;
    if (opts.strictCompartmentId !== undefined && opts.strictCompartmentId !== null) {
      if (r.space_id !== opts.spaceId || r.compartment_id !== opts.strictCompartmentId) continue;
    } else {
      if (allowedSet !== null && !allowedSet.has(r.space_id)) continue;
      if (r.space_id !== opts.spaceId && !canAccessNoteBlockInSpace(db, noteRow, validBlockId, r.space_id)) {
        continue;
      }
    }
    references.push(
      BlockCanvasReferenceSchema.parse({
        canvasId: r.canvas_id,
        canvasTitle: r.canvas_title,
        spaceId: r.space_id,
        nodeId: r.node_id,
        nodeType: r.node_type,
        x: r.x,
        y: r.y,
        width: r.width,
        height: r.height,
        nodeRevision: r.node_revision,
        updatedAtMs: r.updated_at_ms,
      }),
    );
  }
  return references;
}

/**
 * Discovers live canvases referencing any of `blockIds` (or the whole note if `blockIds` omitted),
 * grouped by `spaceId`, strictly checking space mount access and excluding shredded/excluded compartments.
 */
export function listAffectedCanvasIdsBySpaceInDb(
  db: DatabaseSync,
  params: {
    noteId: string;
    blockIds?: readonly string[];
    excludedCompartmentIds?: readonly string[];
    allowedSpaceIds?: readonly string[];
  },
): Map<string, string[]> {
  const validNoteId = IdSchema.parse(params.noteId);
  const bySpace = new Map<string, Set<string>>();
  const noteRow = db
    .prepare(`SELECT id, space_id, compartment_id, ownership_mode FROM notes WHERE id = ?`)
    .get(validNoteId) as Pick<NoteRow, "id" | "space_id" | "compartment_id" | "ownership_mode"> | undefined;
  if (!noteRow) return new Map();

  const excludedSet = new Set(params.excludedCompartmentIds ?? []);
  const allowedSet = params.allowedSpaceIds ? new Set(params.allowedSpaceIds) : null;
  const blockIds = params.blockIds?.filter((b) => b.length > 0);

  let rows: Array<{ canvas_id: string; space_id: string; compartment_id: string; ref_block_id: string | null }>;
  if (blockIds && blockIds.length > 0) {
    const ph = blockIds.map(() => "?").join(", ");
    rows = db
      .prepare(
        `SELECT DISTINCT n.canvas_id, c.space_id, c.compartment_id, n.ref_block_id
         FROM canvas_nodes n
         JOIN canvases c ON c.id = n.canvas_id
         WHERE n.ref_note_id = ? AND n.ref_block_id IN (${ph})
         ORDER BY c.space_id ASC, n.canvas_id ASC`,
      )
      .all(validNoteId, ...blockIds) as unknown as typeof rows;
  } else {
    rows = db
      .prepare(
        `SELECT DISTINCT n.canvas_id, c.space_id, c.compartment_id, n.ref_block_id
         FROM canvas_nodes n
         JOIN canvases c ON c.id = n.canvas_id
         WHERE n.ref_note_id = ? AND n.ref_block_id IS NOT NULL
         ORDER BY c.space_id ASC, n.canvas_id ASC`,
      )
      .all(validNoteId) as unknown as typeof rows;
  }

  for (const r of rows) {
    if (excludedSet.has(r.compartment_id)) continue;
    if (allowedSet !== null && !allowedSet.has(r.space_id)) continue;
    if (r.ref_block_id && !canAccessNoteBlockInSpace(db, noteRow, r.ref_block_id, r.space_id)) continue;
    let set = bySpace.get(r.space_id);
    if (!set) {
      set = new Set<string>();
      bySpace.set(r.space_id, set);
    }
    set.add(r.canvas_id);
  }

  const out = new Map<string, string[]>();
  for (const [spId, set] of bySpace.entries()) {
    out.set(spId, [...set].sort());
  }
  return out;
}

export interface PatchNoteBlockInput {
  spaceId?: string;
  strictCompartmentId?: string | null;
  baseBlockRevision?: number;
  baseNoteRevision?: number;
  content: string;
  kind?: NoteBlockKind;
  headingLevel?: number | null;
  sourceRef?: string;
  author: NoteBlockAuthor;
  actorId: string;
  actorKind?: NoteRevisionActorKind;
  sourceKind?: NoteRevisionSourceKind;
  changeSummary?: string;
  nowMs?: number;
  maxRevisionsPerNote?: number;
}

export interface PatchNoteBlockResult {
  note: NoteDocument;
  block: NoteBlock;
}

/**
 * Atomic in-place block write-through with block-level / note-level optimistic locking,
 * human-block anti-overwrite enforcement, and atomic `note_revisions` snapshot recording.
 */
export function patchNoteBlockInDb(
  db: DatabaseSync,
  noteId: string,
  blockId: string,
  input: PatchNoteBlockInput,
  nowMs: () => number,
): PatchNoteBlockResult {
  const validNoteId = IdSchema.parse(noteId);
  const validBlockId = IdSchema.parse(blockId);
  if (input.baseBlockRevision === undefined && input.baseNoteRevision === undefined) {
    throw new NoteValidationError("Provide baseBlockRevision and/or baseNoteRevision");
  }
  if (
    input.baseBlockRevision !== undefined &&
    (!Number.isInteger(input.baseBlockRevision) || input.baseBlockRevision < 1)
  ) {
    throw new NoteValidationError("baseBlockRevision must be an integer >= 1");
  }
  if (
    input.baseNoteRevision !== undefined &&
    (!Number.isInteger(input.baseNoteRevision) || input.baseNoteRevision < 1)
  ) {
    throw new NoteValidationError("baseNoteRevision must be an integer >= 1");
  }
  const callerAuthor = NoteBlockAuthorSchema.parse(input.author);
  const callerActorId = IdSchema.parse(input.actorId);

  const inOuterTx = db.isTransaction;
  if (!inOuterTx) db.exec("BEGIN IMMEDIATE");
  try {
    const noteRow = db
      .prepare(`SELECT id, space_id, compartment_id, ownership_mode FROM notes WHERE id = ?`)
      .get(validNoteId) as Pick<NoteRow, "id" | "space_id" | "compartment_id" | "ownership_mode"> | undefined;
    if (!noteRow) throw new NoteNotFoundError(validNoteId);
    const mountAccess: SpaceNoteMountAccess | null =
      input.spaceId !== undefined
        ? getSpaceNoteMountAccessInDb(db, noteRow, input.spaceId, {
            strictCompartmentId: input.strictCompartmentId,
          })
        : null;
    if (
      mountAccess !== null &&
      (mountAccess.mode === "none" ||
        (mountAccess.mode === "block_mount" && !mountAccess.mountedBlockIds.has(validBlockId)))
    ) {
      throw new NoteBoundaryError(validNoteId, input.spaceId!, noteRow.space_id);
    }

    const current = loadNoteDocumentFromDb(db, validNoteId);
    if (!current) throw new NoteNotFoundError(validNoteId);

    const targetIdx = current.blocks.findIndex((b) => b.id === validBlockId);
    if (targetIdx === -1) throw new NoteBlockNotFoundError(validNoteId, validBlockId);
    const target = current.blocks[targetIdx]!;

    // L1: Enforce human-block protection BEFORE optimistic-lock staleness so non-human callers
    // touching a human block with a stale revision immediately get 403 without echoing `currentBlock`.
    if (target.author === "user" && callerAuthor !== "user") {
      throw new HumanBlockProtectedError({
        noteId: validNoteId,
        blockId: validBlockId,
        attemptedBy: callerAuthor,
        actualRevision: current.revision,
        conflicts: [
          {
            blockId: validBlockId,
            kind: "human_protected",
            currentAuthor: "user",
            currentContent: target.content,
            attemptedContent: input.content,
            reason: `Cannot update user-authored block '${validBlockId}' as '${callerAuthor}'`,
          },
        ],
      });
    }

    const noteStale = input.baseNoteRevision !== undefined && current.revision !== input.baseNoteRevision;
    const blockStale =
      input.baseBlockRevision !== undefined && target.attribution.revision !== input.baseBlockRevision;

    if (noteStale || blockStale) {
      const reason = blockStale
        ? `Block '${validBlockId}' revision advanced from ${input.baseBlockRevision} to ${target.attribution.revision}`
        : `Note '${validNoteId}' revision advanced from ${input.baseNoteRevision} to ${current.revision}`;
      throw new BlockRevisionConflictError({
        noteId: validNoteId,
        blockId: validBlockId,
        expectedRevision: input.baseNoteRevision ?? current.revision,
        actualRevision: current.revision,
        expectedBlockRevision: input.baseBlockRevision,
        actualBlockRevision: target.attribution.revision,
        currentBlock: target,
        conflicts: [
          {
            blockId: validBlockId,
            kind: "modified",
            currentAuthor: target.author,
            currentContent: target.content,
            attemptedContent: input.content,
            reason,
          },
        ],
      });
    }

    const nextRevision = current.revision + 1;
    const now = Math.max(current.updatedAtMs, input.nowMs ?? nowMs());
    const nextKind = input.kind ? NoteBlockKindSchema.parse(input.kind) : target.kind;
    const nextHeadingLevel = resolveHeadingLevel(
      nextKind,
      input.headingLevel !== undefined
        ? input.headingLevel
        : nextKind === "heading"
          ? target.headingLevel
          : null,
    );
    const updatedBlock = NoteBlockSchema.parse({
      ...target,
      kind: nextKind,
      headingLevel: nextHeadingLevel,
      content: input.content,
      contentHash: computeBlockContentHash(nextKind, nextHeadingLevel, input.content),
      author: callerAuthor,
      attribution: {
        author: callerAuthor,
        actorId: callerActorId,
        createdAtMs: target.attribution.createdAtMs,
        updatedAtMs: now,
        revision: nextRevision,
        ...(input.sourceRef ?? target.attribution.sourceRef
          ? { sourceRef: input.sourceRef ?? target.attribution.sourceRef }
          : {}),
      },
    });

    const nextBlocks = current.blocks.map((b, idx) => (idx === targetIdx ? updatedBlock : b));
    const updatedNote = persistNoteStateHelperInTx(db, {
      id: current.id,
      spaceId: current.spaceId,
      compartmentId: current.compartmentId,
      title: current.title,
      revision: nextRevision,
      tags: current.tags,
      blocks: nextBlocks,
      createdAtMs: current.createdAtMs,
      updatedAtMs: now,
      isNew: false,
      revisionMeta: {
        author: callerAuthor,
        actorId: callerActorId,
        actorKind: input.actorKind ?? deriveNoteRevisionActorKind(callerAuthor, callerActorId),
        sourceKind: input.sourceKind ?? "block_transclusion_edit",
        changeSummary: input.changeSummary?.trim() || `Edited block ${validBlockId}`,
        maxRevisionsPerNote: input.maxRevisionsPerNote,
      },
    });
    const hydratedBlock = updatedNote.blocks.find((b) => b.id === validBlockId)!;

    // H1: When caller only holds `mount_scope = 'block'`, project `note` strictly to mounted blocks
    // and re-derive sections so unmounted private sibling blocks NEVER leak in the write-through response.
    let responseNote = updatedNote;
    if (mountAccess?.mode === "block_mount") {
      const visibleBlocks = updatedNote.blocks
        .filter((b) => mountAccess.mountedBlockIds.has(b.id))
        .map((b, idx) => ({ ...b, position: idx }));
      const { sections, blocksWithSections } = deriveNoteSections(updatedNote.id, updatedNote.title, visibleBlocks);
      responseNote = {
        ...updatedNote,
        blocks: blocksWithSections,
        sections,
      };
    }

    if (!inOuterTx) db.exec("COMMIT");
    return { note: responseNote, block: hydratedBlock };
  } catch (err) {
    if (!inOuterTx) db.exec("ROLLBACK");
    throw err;
  }
}
