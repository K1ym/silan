import type { DatabaseSync } from "node:sqlite";
import { CompartmentIdSchema, IdSchema } from "../../contracts/src/common.ts";
import {
  NoteBlockAuthorSchema,
  NoteBlockSchema,
} from "../../contracts/src/v03-cognition.ts";
import {
  NoteRevisionBlockSnapshotSchema,
  NoteRevisionDiffSchema,
  NoteRevisionSnapshotSchema,
  NoteRevisionSourceKindSchema,
  NoteRevisionSummarySchema,
  type NoteRevisionActorKind,
  type NoteRevisionBlockSnapshot,
  type NoteRevisionDiff,
  type NoteRevisionSnapshot,
  type NoteRevisionSourceKind,
  type NoteRevisionSummary,
} from "../../contracts/src/v059-notes-canvas-policy.ts";
import { computeBlockContentHash } from "./markdown.ts";
import { canAccessNoteInSpace, loadNoteDocumentFromDb, persistNoteStateHelperInTx } from "./mounts.ts";
import type { NoteRow } from "./schema.ts";
import {
  HumanBlockProtectedError,
  NoteBoundaryError,
  NoteNotFoundError,
  NoteRevisionNotFoundError,
  NoteValidationError,
  RevisionConflictError,
  type NoteBlock,
  type NoteBlockAuthor,
  type NoteDocument,
} from "./types.ts";

export const DEFAULT_MAX_REVISIONS_PER_NOTE = 200;

export interface NoteRevisionRow {
  note_id: string;
  revision: number;
  space_id: string;
  compartment_id: string;
  title: string;
  tags_json: string;
  blocks_json: string;
  author: NoteBlockAuthor;
  actor_id: string;
  actor_kind: NoteRevisionActorKind;
  source_kind: NoteRevisionSourceKind;
  change_summary: string;
  batch_id: string | null;
  restored_from_revision: number | null;
  created_at_ms: number;
}

export interface NoteRevisionWriteMeta {
  author: NoteBlockAuthor;
  actorId: string;
  actorKind?: NoteRevisionActorKind;
  sourceKind: NoteRevisionSourceKind;
  changeSummary?: string;
  batchId?: string | null;
  restoredFromRevision?: number | null;
  maxRevisionsPerNote?: number;
}

export interface ListNoteRevisionsOptions {
  spaceId?: string;
  strictCompartmentId?: string | null;
  beforeRevision?: number;
  limit?: number;
}

export interface ListNoteRevisionsResult {
  noteId: string;
  spaceId: string;
  currentRevision: number;
  revisions: NoteRevisionSummary[];
  nextBeforeRevision: number | null;
  hasMore: boolean;
}

export interface GetNoteRevisionOptions {
  spaceId?: string;
  strictCompartmentId?: string | null;
  compareTo?: number | "current" | null;
}

export interface GetNoteRevisionResult {
  revision: NoteRevisionSnapshot;
  diff: NoteRevisionDiff | null;
}

export interface RestoreNoteRevisionInput {
  baseRevision: number;
  author: NoteBlockAuthor;
  actorId: string;
  actorKind?: NoteRevisionActorKind;
  spaceId?: string;
  strictCompartmentId?: string | null;
  allowMountedSpaceRestore?: boolean;
  changeSummary?: string;
  nowMs?: number;
  maxRevisionsPerNote?: number;
}

export interface RestoreNoteRevisionResult {
  note: NoteDocument;
  restoredFromRevision: number;
  revision: NoteRevisionSummary;
}

export function initNoteRevisionsSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS note_revisions (
      note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
      revision INTEGER NOT NULL CHECK(revision >= 1),
      space_id TEXT NOT NULL,
      compartment_id TEXT NOT NULL,
      title TEXT NOT NULL,
      tags_json TEXT NOT NULL DEFAULT '[]',
      blocks_json TEXT NOT NULL,
      author TEXT NOT NULL CHECK(author IN ('user', 'silan', 'persona')),
      actor_id TEXT NOT NULL,
      actor_kind TEXT NOT NULL CHECK(actor_kind IN ('human', 'assistant', 'system')),
      source_kind TEXT NOT NULL CHECK(source_kind IN ('create', 'edit', 'import_markdown', 'batch_commit', 'batch_undo', 'block_transclusion_edit', 'restore', 'sync')),
      change_summary TEXT NOT NULL DEFAULT '',
      batch_id TEXT,
      restored_from_revision INTEGER CHECK(restored_from_revision IS NULL OR restored_from_revision >= 1),
      created_at_ms INTEGER NOT NULL,
      PRIMARY KEY (note_id, revision)
    );
    CREATE INDEX IF NOT EXISTS idx_note_revisions_note_rev_desc ON note_revisions(note_id, revision DESC);
    CREATE INDEX IF NOT EXISTS idx_note_revisions_compartment ON note_revisions(compartment_id);
    CREATE INDEX IF NOT EXISTS idx_note_revisions_space ON note_revisions(space_id, created_at_ms DESC);

    -- Persistent revision-level taint provenance (B2): survives block deletion/re-edit so Forget scrubs historical snapshots too.
    CREATE TABLE IF NOT EXISTS note_revision_source_compartments (
      note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
      block_id TEXT NOT NULL,
      source_compartment_id TEXT NOT NULL,
      PRIMARY KEY (note_id, block_id, source_compartment_id)
    );
    CREATE INDEX IF NOT EXISTS idx_note_rev_src_cmp ON note_revision_source_compartments(source_compartment_id);
  `);
}

function hasRevisionSourceTable(db: DatabaseSync): boolean {
  return Boolean(
    db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'note_revision_source_compartments'`).get(),
  );
}

export function recordRevisionSourceCompartmentsInTx(
  db: DatabaseSync,
  noteId: string,
  blockId: string,
  sourceCompartmentIds: readonly string[],
): void {
  if (sourceCompartmentIds.length === 0 || !hasRevisionSourceTable(db)) return;
  const validNoteId = IdSchema.parse(noteId);
  const validBlockId = IdSchema.parse(blockId);
  const stmt = db.prepare(
    `INSERT OR IGNORE INTO note_revision_source_compartments(note_id, block_id, source_compartment_id) VALUES (?, ?, ?)`,
  );
  for (const rawCmp of sourceCompartmentIds) {
    stmt.run(validNoteId, validBlockId, CompartmentIdSchema.parse(rawCmp));
  }
}

export function copyBlockTaintToRevisionTaintInTx(db: DatabaseSync, noteId: string): void {
  if (!hasRevisionSourceTable(db)) return;
  db.prepare(
    `INSERT OR IGNORE INTO note_revision_source_compartments(note_id, block_id, source_compartment_id)
     SELECT note_id, block_id, source_compartment_id
     FROM note_block_source_compartments
     WHERE note_id = ?`,
  ).run(noteId);
}

export function deriveNoteRevisionActorKind(author: NoteBlockAuthor, actorId: string): NoteRevisionActorKind {
  if (author === "user") return "human";
  if (actorId.startsWith("daemon:") || actorId.startsWith("system:")) return "system";
  return "assistant";
}

export function serializeNoteBlocksForRevision(blocks: readonly NoteBlock[]): NoteRevisionBlockSnapshot[] {
  return blocks.map((b) =>
    NoteRevisionBlockSnapshotSchema.parse({
      id: b.id,
      kind: b.kind,
      headingLevel: b.headingLevel,
      content: b.content,
      contentHash: b.contentHash,
      author: b.author,
      actorId: b.attribution.actorId,
      ...(b.attribution.sourceRef ? { sourceRef: b.attribution.sourceRef } : {}),
      blockRevision: b.attribution.revision,
      createdAtMs: b.attribution.createdAtMs,
      updatedAtMs: b.attribution.updatedAtMs,
    }),
  );
}

function inferActorFromDocument(doc: NoteDocument): {
  author: NoteBlockAuthor;
  actorId: string;
  actorKind: NoteRevisionActorKind;
} {
  let picked: NoteBlock | undefined;
  for (const blk of doc.blocks) {
    if (!picked || blk.attribution.revision >= picked.attribution.revision) {
      picked = blk;
    }
  }
  const author: NoteBlockAuthor = picked?.author ?? "user";
  const actorId = picked?.attribution.actorId ?? "human:legacy";
  return {
    author,
    actorId,
    actorKind: deriveNoteRevisionActorKind(author, actorId),
  };
}

function parseRevisionBlocks(blocksJson: string): NoteRevisionBlockSnapshot[] {
  const raw = JSON.parse(blocksJson) as unknown[];
  return raw.map((item) => NoteRevisionBlockSnapshotSchema.parse(item));
}

function mapRevisionSummaryRow(row: NoteRevisionRow, blockCount?: number): NoteRevisionSummary {
  const count = blockCount ?? parseRevisionBlocks(row.blocks_json).length;
  return NoteRevisionSummarySchema.parse({
    noteId: row.note_id,
    spaceId: row.space_id,
    compartmentId: row.compartment_id,
    revision: row.revision,
    title: row.title,
    author: row.author,
    actorId: row.actor_id,
    actorKind: row.actor_kind,
    sourceKind: row.source_kind,
    changeSummary: row.change_summary,
    batchId: row.batch_id,
    restoredFromRevision: row.restored_from_revision,
    blockCount: count,
    createdAtMs: row.created_at_ms,
  });
}

function mapRevisionSnapshotRow(row: NoteRevisionRow): NoteRevisionSnapshot {
  const blocks = parseRevisionBlocks(row.blocks_json);
  const tags = JSON.parse(row.tags_json) as string[];
  return NoteRevisionSnapshotSchema.parse({
    noteId: row.note_id,
    spaceId: row.space_id,
    compartmentId: row.compartment_id,
    revision: row.revision,
    title: row.title,
    tags,
    blocks,
    author: row.author,
    actorId: row.actor_id,
    actorKind: row.actor_kind,
    sourceKind: row.source_kind,
    changeSummary: row.change_summary,
    batchId: row.batch_id,
    restoredFromRevision: row.restored_from_revision,
    blockCount: blocks.length,
    createdAtMs: row.created_at_ms,
  });
}

function synthesizeSnapshotFromLiveDoc(doc: NoteDocument): NoteRevisionSnapshot {
  const actor = inferActorFromDocument(doc);
  const blocks = serializeNoteBlocksForRevision(doc.blocks);
  return NoteRevisionSnapshotSchema.parse({
    noteId: doc.id,
    spaceId: doc.spaceId,
    compartmentId: doc.compartmentId,
    revision: doc.revision,
    title: doc.title,
    tags: [...doc.tags],
    blocks,
    author: actor.author,
    actorId: actor.actorId,
    actorKind: actor.actorKind,
    sourceKind: doc.revision === 1 ? "create" : "sync",
    changeSummary: "Baseline snapshot",
    batchId: null,
    restoredFromRevision: null,
    blockCount: blocks.length,
    createdAtMs: doc.updatedAtMs,
  });
}

/**
 * Ensures pre-upgrade legacy notes (at `revision = N` with no row in `note_revisions`) record
 * their `revision = N` baseline inside the same SQLite transaction right before upgrading to `N + 1`.
 */
export function capturePreWriteBaselineRevisionIfMissingInTx(db: DatabaseSync, noteId: string): void {
  const existingRow = db
    .prepare(`SELECT revision FROM notes WHERE id = ?`)
    .get(noteId) as { revision: number } | undefined;
  if (!existingRow) return;

  const hasBaseline = db
    .prepare(`SELECT 1 AS ok FROM note_revisions WHERE note_id = ? AND revision = ? LIMIT 1`)
    .get(noteId, existingRow.revision) as { ok?: number } | undefined;
  if (hasBaseline?.ok === 1) return;

  const currentDoc = loadNoteDocumentFromDb(db, noteId);
  if (!currentDoc) return;
  const actor = inferActorFromDocument(currentDoc);
  const serialized = serializeNoteBlocksForRevision(currentDoc.blocks);

  db.prepare(
    `INSERT OR IGNORE INTO note_revisions(
       note_id, revision, space_id, compartment_id, title, tags_json, blocks_json,
       author, actor_id, actor_kind, source_kind, change_summary, batch_id, restored_from_revision, created_at_ms
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?)`,
  ).run(
    currentDoc.id,
    currentDoc.revision,
    currentDoc.spaceId,
    currentDoc.compartmentId,
    currentDoc.title,
    JSON.stringify(currentDoc.tags),
    JSON.stringify(serialized),
    actor.author,
    actor.actorId,
    actor.actorKind,
    currentDoc.revision === 1 ? "create" : "sync",
    "Pre-upgrade baseline snapshot",
    currentDoc.updatedAtMs,
  );
}

/**
 * Prunes intermediate snapshots beyond `maxRevisionsPerNote` while preserving the earliest baseline
 * revision and the newest `(maxRevisionsPerNote - 1)` revisions. Never throws to avoid interrupting writes.
 */
export function pruneNoteRevisionsInTx(db: DatabaseSync, noteId: string, maxRevisionsPerNote?: number): number {
  const cap =
    maxRevisionsPerNote !== undefined && Number.isInteger(maxRevisionsPerNote) && maxRevisionsPerNote >= 1
      ? maxRevisionsPerNote
      : DEFAULT_MAX_REVISIONS_PER_NOTE;
  try {
    const countRow = db
      .prepare(`SELECT COUNT(*) AS cnt FROM note_revisions WHERE note_id = ?`)
      .get(noteId) as { cnt: number } | undefined;
    const total = Number(countRow?.cnt ?? 0);
    if (total <= cap) return 0;

    if (cap === 1) {
      const latest = db
        .prepare(`SELECT revision FROM note_revisions WHERE note_id = ? ORDER BY revision DESC LIMIT 1`)
        .get(noteId) as { revision: number } | undefined;
      if (!latest) return 0;
      const res = db
        .prepare(`DELETE FROM note_revisions WHERE note_id = ? AND revision != ?`)
        .run(noteId, latest.revision);
      return Number(res.changes ?? 0);
    }

    const earliest = db
      .prepare(`SELECT MIN(revision) AS min_rev FROM note_revisions WHERE note_id = ?`)
      .get(noteId) as { min_rev: number | null } | undefined;
    const recentRows = db
      .prepare(`SELECT revision FROM note_revisions WHERE note_id = ? ORDER BY revision DESC LIMIT ?`)
      .all(noteId, cap - 1) as Array<{ revision: number }>;

    const keep = new Set<number>(recentRows.map((r) => Number(r.revision)));
    if (earliest?.min_rev !== null && earliest?.min_rev !== undefined) {
      keep.add(Number(earliest.min_rev));
    }
    const keepList = [...keep];
    if (keepList.length === 0) return 0;
    const ph = keepList.map(() => "?").join(", ");
    const res = db
      .prepare(`DELETE FROM note_revisions WHERE note_id = ? AND revision NOT IN (${ph})`)
      .run(noteId, ...keepList);
    return Number(res.changes ?? 0);
  } catch {
    return 0;
  }
}

export function recordNoteRevisionSnapshotInTx(
  db: DatabaseSync,
  doc: NoteDocument,
  meta?: NoteRevisionWriteMeta,
): NoteRevisionSummary {
  const inferred = inferActorFromDocument(doc);
  const author = meta?.author ? NoteBlockAuthorSchema.parse(meta.author) : inferred.author;
  const actorId = meta?.actorId ? IdSchema.parse(meta.actorId) : inferred.actorId;
  const actorKind = meta?.actorKind ?? deriveNoteRevisionActorKind(author, actorId);
  const sourceKind = NoteRevisionSourceKindSchema.parse(
    meta?.sourceKind ?? (doc.revision === 1 ? "create" : "edit"),
  );
  const changeSummary = (meta?.changeSummary ?? "").trim().slice(0, 500);
  const batchId = meta?.batchId ? IdSchema.parse(meta.batchId) : null;
  const restoredFromRevision =
    meta?.restoredFromRevision !== undefined && meta.restoredFromRevision !== null
      ? meta.restoredFromRevision
      : null;
  const serialized = serializeNoteBlocksForRevision(doc.blocks);

  db.prepare(
    `INSERT OR REPLACE INTO note_revisions(
       note_id, revision, space_id, compartment_id, title, tags_json, blocks_json,
       author, actor_id, actor_kind, source_kind, change_summary, batch_id, restored_from_revision, created_at_ms
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    doc.id,
    doc.revision,
    doc.spaceId,
    doc.compartmentId,
    doc.title,
    JSON.stringify(doc.tags),
    JSON.stringify(serialized),
    author,
    actorId,
    actorKind,
    sourceKind,
    changeSummary,
    batchId,
    restoredFromRevision,
    doc.updatedAtMs,
  );

  pruneNoteRevisionsInTx(db, doc.id, meta?.maxRevisionsPerNote);

  return NoteRevisionSummarySchema.parse({
    noteId: doc.id,
    spaceId: doc.spaceId,
    compartmentId: doc.compartmentId,
    revision: doc.revision,
    title: doc.title,
    author,
    actorId,
    actorKind,
    sourceKind,
    changeSummary,
    batchId,
    restoredFromRevision,
    blockCount: serialized.length,
    createdAtMs: doc.updatedAtMs,
  });
}

function longestIncreasingSubsequenceSet(values: readonly number[]): Set<number> {
  const n = values.length;
  if (n === 0) return new Set();
  const tails: number[] = [];
  const prev = new Array<number>(n).fill(-1);

  for (let i = 0; i < n; i++) {
    const v = values[i]!;
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (values[tails[mid]!]! < v) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) prev[i] = tails[lo - 1]!;
    tails[lo] = i;
  }

  const kept = new Set<number>();
  let idx = tails.length > 0 ? tails[tails.length - 1]! : -1;
  while (idx !== -1) {
    kept.add(idx);
    idx = prev[idx]!;
  }
  return kept;
}

/** Computes a deterministic structured block-level diff from `fromSnap` to `toSnap`. */
export function computeNoteRevisionDiff(
  fromSnap: Pick<NoteRevisionSnapshot, "revision" | "title" | "tags" | "blocks">,
  toSnap: Pick<NoteRevisionSnapshot, "revision" | "title" | "tags" | "blocks">,
): NoteRevisionDiff {
  const fromById = new Map<string, { block: NoteRevisionBlockSnapshot; pos: number }>();
  fromSnap.blocks.forEach((block, pos) => fromById.set(block.id, { block, pos }));

  const toById = new Map<string, { block: NoteRevisionBlockSnapshot; pos: number }>();
  toSnap.blocks.forEach((block, pos) => toById.set(block.id, { block, pos }));

  const added: NoteRevisionDiff["added"] = [];
  const removed: NoteRevisionDiff["removed"] = [];
  const modified: NoteRevisionDiff["modified"] = [];
  const commonInToOrder: Array<{
    blockId: string;
    fromPos: number;
    toPos: number;
    block: NoteRevisionBlockSnapshot;
  }> = [];

  for (let toPos = 0; toPos < toSnap.blocks.length; toPos++) {
    const next = toSnap.blocks[toPos]!;
    const prevEntry = fromById.get(next.id);
    if (!prevEntry) {
      added.push({
        blockId: next.id,
        position: toPos,
        kind: next.kind,
        headingLevel: next.headingLevel,
        content: next.content,
        author: next.author,
      });
      continue;
    }
    commonInToOrder.push({ blockId: next.id, fromPos: prevEntry.pos, toPos, block: next });
    const prev = prevEntry.block;
    if (
      prev.contentHash !== next.contentHash ||
      prev.kind !== next.kind ||
      prev.headingLevel !== next.headingLevel
    ) {
      modified.push({
        blockId: next.id,
        previousPosition: prevEntry.pos,
        position: toPos,
        previousKind: prev.kind,
        kind: next.kind,
        previousHeadingLevel: prev.headingLevel,
        headingLevel: next.headingLevel,
        previousContent: prev.content,
        content: next.content,
        previousAuthor: prev.author,
        author: next.author,
      });
    }
  }

  for (let fromPos = 0; fromPos < fromSnap.blocks.length; fromPos++) {
    const prev = fromSnap.blocks[fromPos]!;
    if (!toById.has(prev.id)) {
      removed.push({
        blockId: prev.id,
        previousPosition: fromPos,
        kind: prev.kind,
        headingLevel: prev.headingLevel,
        content: prev.content,
        author: prev.author,
      });
    }
  }

  const lisIndices = longestIncreasingSubsequenceSet(commonInToOrder.map((c) => c.fromPos));
  const moved: NoteRevisionDiff["moved"] = [];
  commonInToOrder.forEach((entry, idx) => {
    if (!lisIndices.has(idx)) {
      moved.push({
        blockId: entry.blockId,
        fromPosition: entry.fromPos,
        toPosition: entry.toPos,
        kind: entry.block.kind,
        content: entry.block.content,
      });
    }
  });

  const titleChanged = fromSnap.title !== toSnap.title;
  const tagsChanged = JSON.stringify(fromSnap.tags) !== JSON.stringify(toSnap.tags);

  return NoteRevisionDiffSchema.parse({
    fromRevision: fromSnap.revision,
    toRevision: toSnap.revision,
    titleChanged,
    ...(titleChanged ? { previousTitle: fromSnap.title, nextTitle: toSnap.title } : {}),
    tagsChanged,
    added,
    removed,
    modified,
    moved,
  });
}

interface NoteRevisionAccessGrant {
  noteRow: NoteRow;
  mountedAtMs: number | null;
  isMountedAccess: boolean;
}

function assertNoteAccessibleForRevision(
  db: DatabaseSync,
  noteId: string,
  opts?: { spaceId?: string; strictCompartmentId?: string | null },
): NoteRevisionAccessGrant {
  const row = db.prepare(`SELECT * FROM notes WHERE id = ?`).get(noteId) as NoteRow | undefined;
  if (!row) throw new NoteNotFoundError(noteId);
  if (opts?.strictCompartmentId !== undefined && opts.strictCompartmentId !== null) {
    if (
      (opts.spaceId !== undefined && row.space_id !== opts.spaceId) ||
      row.compartment_id !== opts.strictCompartmentId
    ) {
      throw new NoteBoundaryError(noteId, opts.spaceId ?? opts.strictCompartmentId, row.space_id);
    }
    return { noteRow: row, mountedAtMs: null, isMountedAccess: false };
  }
  if (opts?.spaceId !== undefined && row.space_id !== opts.spaceId) {
    if ((row.ownership_mode ?? "space_exclusive") !== "personal_mountable") {
      throw new NoteBoundaryError(noteId, opts.spaceId, row.space_id);
    }
    // H1: Whole-note revision timeline requires an active `page` mount (block-only mounts cannot read full note history).
    const mountRow = db
      .prepare(
        `SELECT MIN(mounted_at_ms) AS mounted_at_ms
         FROM note_space_mounts
         WHERE note_id = ? AND space_id = ? AND mount_scope = 'page'`,
      )
      .get(row.id, opts.spaceId) as { mounted_at_ms: number | null } | undefined;
    if (mountRow?.mounted_at_ms === null || mountRow?.mounted_at_ms === undefined) {
      throw new NoteBoundaryError(noteId, opts.spaceId, row.space_id);
    }
    return { noteRow: row, mountedAtMs: Number(mountRow.mounted_at_ms), isMountedAccess: true };
  }
  return { noteRow: row, mountedAtMs: null, isMountedAccess: false };
}

export function listNoteRevisionsFromDb(
  db: DatabaseSync,
  noteId: string,
  opts?: ListNoteRevisionsOptions,
): ListNoteRevisionsResult {
  const validNoteId = IdSchema.parse(noteId);
  const { noteRow, mountedAtMs } = assertNoteAccessibleForRevision(db, validNoteId, opts);
  const limit = Math.min(200, Math.max(1, Math.floor(opts?.limit ?? 50)));
  const beforeRevision = opts?.beforeRevision;

  if (beforeRevision !== undefined && (!Number.isInteger(beforeRevision) || beforeRevision < 1)) {
    throw new NoteValidationError("beforeRevision must be an integer >= 1");
  }

  const totalCountRow = db
    .prepare(`SELECT COUNT(*) AS cnt FROM note_revisions WHERE note_id = ?`)
    .get(validNoteId) as { cnt: number } | undefined;
  const totalStored = Number(totalCountRow?.cnt ?? 0);

  if (totalStored === 0) {
    if (
      (beforeRevision !== undefined && noteRow.revision >= beforeRevision) ||
      (mountedAtMs !== null && noteRow.updated_at_ms < mountedAtMs)
    ) {
      return {
        noteId: validNoteId,
        spaceId: noteRow.space_id,
        currentRevision: noteRow.revision,
        revisions: [],
        nextBeforeRevision: null,
        hasMore: false,
      };
    }
    const liveDoc = loadNoteDocumentFromDb(db, validNoteId);
    if (!liveDoc) throw new NoteNotFoundError(validNoteId);
    const snap = synthesizeSnapshotFromLiveDoc(liveDoc);
    const summary = NoteRevisionSummarySchema.parse({
      noteId: snap.noteId,
      spaceId: snap.spaceId,
      compartmentId: snap.compartmentId,
      revision: snap.revision,
      title: snap.title,
      author: snap.author,
      actorId: snap.actorId,
      actorKind: snap.actorKind,
      sourceKind: snap.sourceKind,
      changeSummary: snap.changeSummary,
      batchId: snap.batchId,
      restoredFromRevision: snap.restoredFromRevision,
      blockCount: snap.blockCount,
      createdAtMs: snap.createdAtMs,
    });
    return {
      noteId: validNoteId,
      spaceId: noteRow.space_id,
      currentRevision: noteRow.revision,
      revisions: [summary],
      nextBeforeRevision: null,
      hasMore: false,
    };
  }

  const whereParts = [`note_id = ?`];
  const queryParams: Array<string | number> = [validNoteId];
  if (beforeRevision !== undefined) {
    whereParts.push(`revision < ?`);
    queryParams.push(beforeRevision);
  }
  if (mountedAtMs !== null) {
    whereParts.push(`created_at_ms >= ?`);
    queryParams.push(mountedAtMs);
  }
  queryParams.push(limit + 1);

  const rows = db
    .prepare(
      `SELECT * FROM note_revisions
       WHERE ${whereParts.join(" AND ")}
       ORDER BY revision DESC
       LIMIT ?`,
    )
    .all(...queryParams) as unknown as NoteRevisionRow[];

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const revisions = pageRows.map((row) => mapRevisionSummaryRow(row));
  const nextBeforeRevision =
    hasMore && revisions.length > 0 ? revisions[revisions.length - 1]!.revision : null;

  return {
    noteId: validNoteId,
    spaceId: noteRow.space_id,
    currentRevision: noteRow.revision,
    revisions,
    nextBeforeRevision,
    hasMore,
  };
}

function loadRevisionSnapshotOrLegacyFallback(
  db: DatabaseSync,
  noteRow: NoteRow,
  targetRevision: number,
  minCreatedAtMs?: number | null,
): NoteRevisionSnapshot | null {
  const row = db
    .prepare(`SELECT * FROM note_revisions WHERE note_id = ? AND revision = ?`)
    .get(noteRow.id, targetRevision) as NoteRevisionRow | undefined;
  if (row) {
    if (minCreatedAtMs !== undefined && minCreatedAtMs !== null && row.created_at_ms < minCreatedAtMs) {
      return null;
    }
    return mapRevisionSnapshotRow(row);
  }

  if (targetRevision === noteRow.revision) {
    const countRow = db
      .prepare(`SELECT COUNT(*) AS cnt FROM note_revisions WHERE note_id = ?`)
      .get(noteRow.id) as { cnt: number } | undefined;
    if (Number(countRow?.cnt ?? 0) === 0) {
      const liveDoc = loadNoteDocumentFromDb(db, noteRow.id);
      if (liveDoc) {
        const snap = synthesizeSnapshotFromLiveDoc(liveDoc);
        if (minCreatedAtMs !== undefined && minCreatedAtMs !== null && snap.createdAtMs < minCreatedAtMs) {
          return null;
        }
        return snap;
      }
    }
  }
  return null;
}

export function getNoteRevisionFromDb(
  db: DatabaseSync,
  noteId: string,
  revision: number,
  opts?: GetNoteRevisionOptions,
): GetNoteRevisionResult {
  const validNoteId = IdSchema.parse(noteId);
  if (!Number.isInteger(revision) || revision < 1) {
    throw new NoteValidationError("revision must be an integer >= 1");
  }
  const { noteRow, mountedAtMs } = assertNoteAccessibleForRevision(db, validNoteId, opts);
  const target = loadRevisionSnapshotOrLegacyFallback(db, noteRow, revision, mountedAtMs);
  if (!target) throw new NoteRevisionNotFoundError(validNoteId, revision);

  let diff: NoteRevisionDiff | null = null;
  if (opts?.compareTo !== null) {
    if (opts?.compareTo === "current") {
      const currentSnap =
        loadRevisionSnapshotOrLegacyFallback(db, noteRow, noteRow.revision, mountedAtMs) ??
        (() => {
          const live = loadNoteDocumentFromDb(db, validNoteId);
          if (!live) return null;
          const snap = synthesizeSnapshotFromLiveDoc(live);
          if (mountedAtMs !== null && snap.createdAtMs < mountedAtMs) return null;
          return snap;
        })();
      if (currentSnap) diff = computeNoteRevisionDiff(currentSnap, target);
    } else if (typeof opts?.compareTo === "number") {
      if (!Number.isInteger(opts.compareTo) || opts.compareTo < 1) {
        throw new NoteValidationError("compareTo must be an integer >= 1 or 'current'");
      }
      const baseSnap = loadRevisionSnapshotOrLegacyFallback(db, noteRow, opts.compareTo, mountedAtMs);
      if (!baseSnap) throw new NoteRevisionNotFoundError(validNoteId, opts.compareTo);
      diff = computeNoteRevisionDiff(baseSnap, target);
    } else {
      const prevRow = (
        mountedAtMs !== null
          ? db
              .prepare(
                `SELECT * FROM note_revisions
                 WHERE note_id = ? AND revision < ? AND created_at_ms >= ?
                 ORDER BY revision DESC LIMIT 1`,
              )
              .get(validNoteId, revision, mountedAtMs)
          : db
              .prepare(
                `SELECT * FROM note_revisions WHERE note_id = ? AND revision < ? ORDER BY revision DESC LIMIT 1`,
              )
              .get(validNoteId, revision)
      ) as NoteRevisionRow | undefined;
      if (prevRow) {
        diff = computeNoteRevisionDiff(mapRevisionSnapshotRow(prevRow), target);
      }
    }
  }

  return { revision: target, diff };
}

function assertRestoreRespectsHumanBlocks(params: {
  current: NoteDocument;
  target: NoteRevisionSnapshot;
  callerAuthor: NoteBlockAuthor;
}): void {
  const { current, target, callerAuthor } = params;
  if (callerAuthor === "user") return;

  const targetById = new Map(target.blocks.map((b) => [b.id, b]));
  const currentUserBlocks = current.blocks.filter((b) => b.author === "user");
  const currentUserById = new Map(currentUserBlocks.map((b) => [b.id, b]));

  for (const curBlk of currentUserBlocks) {
    const targetBlk = targetById.get(curBlk.id);
    if (!targetBlk) {
      throw new HumanBlockProtectedError({
        noteId: current.id,
        blockId: curBlk.id,
        attemptedBy: callerAuthor,
        actualRevision: current.revision,
        conflicts: [
          {
            blockId: curBlk.id,
            kind: "human_protected",
            currentAuthor: "user",
            currentContent: curBlk.content,
            reason: `Restoring revision ${target.revision} by '${callerAuthor}' would delete user-authored block '${curBlk.id}'`,
          },
        ],
      });
    }
    // B1: Non-human restore must NEVER downgrade authorship of a human-authored block back to non-human.
    if (targetBlk.author !== "user") {
      throw new HumanBlockProtectedError({
        noteId: current.id,
        blockId: curBlk.id,
        attemptedBy: callerAuthor,
        actualRevision: current.revision,
        conflicts: [
          {
            blockId: curBlk.id,
            kind: "human_protected",
            currentAuthor: "user",
            currentContent: curBlk.content,
            attemptedContent: targetBlk.content,
            reason: `Restoring revision ${target.revision} by '${callerAuthor}' would downgrade authorship of user-authored block '${curBlk.id}' to '${targetBlk.author}'`,
          },
        ],
      });
    }
    if (
      targetBlk.kind !== curBlk.kind ||
      targetBlk.headingLevel !== curBlk.headingLevel ||
      targetBlk.contentHash !== curBlk.contentHash
    ) {
      throw new HumanBlockProtectedError({
        noteId: current.id,
        blockId: curBlk.id,
        attemptedBy: callerAuthor,
        actualRevision: current.revision,
        conflicts: [
          {
            blockId: curBlk.id,
            kind: "human_protected",
            currentAuthor: "user",
            currentContent: curBlk.content,
            attemptedContent: targetBlk.content,
            reason: `Restoring revision ${target.revision} by '${callerAuthor}' would overwrite user-authored block '${curBlk.id}'`,
          },
        ],
      });
    }
  }

  for (const targetBlk of target.blocks) {
    if (targetBlk.author === "user" && !currentUserById.has(targetBlk.id)) {
      throw new HumanBlockProtectedError({
        noteId: current.id,
        blockId: targetBlk.id,
        attemptedBy: callerAuthor,
        actualRevision: current.revision,
        conflicts: [
          {
            blockId: targetBlk.id,
            kind: "human_protected",
            currentAuthor: "user",
            attemptedContent: targetBlk.content,
            reason: `Non-human '${callerAuthor}' cannot restore deleted user-authored block '${targetBlk.id}'`,
          },
        ],
      });
    }
  }

  const expectedOrder = currentUserBlocks.map((b) => b.id);
  const actualOrder = target.blocks.filter((b) => currentUserById.has(b.id)).map((b) => b.id);
  for (let i = 0; i < expectedOrder.length; i++) {
    if (expectedOrder[i] !== actualOrder[i]) {
      const movedId = expectedOrder[i]!;
      throw new HumanBlockProtectedError({
        noteId: current.id,
        blockId: movedId,
        attemptedBy: callerAuthor,
        actualRevision: current.revision,
        conflicts: [
          {
            blockId: movedId,
            kind: "human_protected",
            currentAuthor: "user",
            currentContent: currentUserById.get(movedId)?.content,
            reason: `Restoring revision ${target.revision} by '${callerAuthor}' would reorder user-authored block '${movedId}'`,
          },
        ],
      });
    }
  }
}

export function restoreNoteRevisionInDb(
  db: DatabaseSync,
  noteId: string,
  targetRevision: number,
  input: RestoreNoteRevisionInput,
  nowMs: () => number,
): RestoreNoteRevisionResult {
  const validNoteId = IdSchema.parse(noteId);
  if (!Number.isInteger(targetRevision) || targetRevision < 1) {
    throw new NoteValidationError("targetRevision must be an integer >= 1");
  }
  if (!Number.isInteger(input.baseRevision) || input.baseRevision < 1) {
    throw new NoteValidationError("baseRevision must be an integer >= 1");
  }
  const callerAuthor = NoteBlockAuthorSchema.parse(input.author);
  const callerActorId = IdSchema.parse(input.actorId);

  const inOuterTx = db.isTransaction;
  if (!inOuterTx) db.exec("BEGIN IMMEDIATE");
  try {
    const access = assertNoteAccessibleForRevision(db, validNoteId, {
      spaceId: input.spaceId,
      strictCompartmentId: input.strictCompartmentId,
    });
    // H1: Restoring a mounted personal note via a mounted space is restricted strictly to sovereign human authority.
    if (access.isMountedAccess && !input.allowMountedSpaceRestore) {
      throw new NoteBoundaryError(validNoteId, input.spaceId ?? "", access.noteRow.space_id);
    }
    const current = loadNoteDocumentFromDb(db, validNoteId);
    if (!current) throw new NoteNotFoundError(validNoteId);

    if (current.revision !== input.baseRevision) {
      throw new RevisionConflictError({
        noteId: validNoteId,
        expectedRevision: input.baseRevision,
        actualRevision: current.revision,
        conflicts: [
          {
            blockId: validNoteId,
            kind: "revision_stale",
            reason: `Restore targeted stale baseRevision ${input.baseRevision} (latest is ${current.revision})`,
          },
        ],
      });
    }

    const minCreatedAt = access.isMountedAccess && !input.allowMountedSpaceRestore ? access.mountedAtMs : null;
    const target = loadRevisionSnapshotOrLegacyFallback(db, access.noteRow, targetRevision, minCreatedAt);
    if (!target) throw new NoteRevisionNotFoundError(validNoteId, targetRevision);

    assertRestoreRespectsHumanBlocks({ current, target, callerAuthor });

    const nextRevision = current.revision + 1;
    const now = Math.max(current.updatedAtMs, input.nowMs ?? nowMs());
    const currentById = new Map(current.blocks.map((b) => [b.id, b]));

    const restoredBlocks: NoteBlock[] = target.blocks.map((sb, idx) => {
      const prev = currentById.get(sb.id);
      const contentHash = computeBlockContentHash(sb.kind, sb.headingLevel, sb.content);
      const unchanged = Boolean(
        prev &&
          prev.kind === sb.kind &&
          prev.headingLevel === sb.headingLevel &&
          prev.contentHash === contentHash &&
          prev.author === sb.author,
      );
      const blockAuthor = callerAuthor === "user" ? sb.author : unchanged ? prev!.author : callerAuthor;
      // B1 defense-in-depth: never allow non-human restore to emit non-user authorship for a currently user-authored block.
      if (callerAuthor !== "user" && prev?.author === "user" && blockAuthor !== "user") {
        throw new HumanBlockProtectedError({
          noteId: current.id,
          blockId: sb.id,
          attemptedBy: callerAuthor,
          actualRevision: current.revision,
          conflicts: [
            {
              blockId: sb.id,
              kind: "human_protected",
              currentAuthor: "user",
              currentContent: prev.content,
              attemptedContent: sb.content,
              reason: `Defense-in-depth: non-human '${callerAuthor}' cannot strip user authorship from block '${sb.id}'`,
            },
          ],
        });
      }
      const blockActorId =
        callerAuthor === "user" ? sb.actorId : unchanged ? prev!.attribution.actorId : callerActorId;
      return NoteBlockSchema.parse({
        id: sb.id,
        noteId: current.id,
        sectionId: null,
        position: idx,
        kind: sb.kind,
        headingLevel: sb.headingLevel,
        content: sb.content,
        contentHash,
        author: blockAuthor,
        attribution: {
          author: blockAuthor,
          actorId: blockActorId,
          createdAtMs: sb.createdAtMs ?? prev?.attribution.createdAtMs ?? now,
          updatedAtMs: unchanged ? prev!.attribution.updatedAtMs : now,
          revision: unchanged ? prev!.attribution.revision : nextRevision,
          ...(sb.sourceRef ? { sourceRef: sb.sourceRef } : {}),
        },
      });
    });

    const changeSummary = input.changeSummary?.trim() || `Restored from revision ${targetRevision}`;
    const updated = persistNoteStateHelperInTx(db, {
      id: current.id,
      spaceId: current.spaceId,
      compartmentId: current.compartmentId,
      title: target.title,
      revision: nextRevision,
      tags: target.tags,
      blocks: restoredBlocks,
      createdAtMs: current.createdAtMs,
      updatedAtMs: now,
      isNew: false,
      revisionMeta: {
        author: callerAuthor,
        actorId: callerActorId,
        actorKind: input.actorKind ?? deriveNoteRevisionActorKind(callerAuthor, callerActorId),
        sourceKind: "restore",
        changeSummary,
        restoredFromRevision: targetRevision,
        maxRevisionsPerNote: input.maxRevisionsPerNote,
      },
    });

    const savedRow = db
      .prepare(`SELECT * FROM note_revisions WHERE note_id = ? AND revision = ?`)
      .get(current.id, updated.revision) as unknown as NoteRevisionRow;
    const summary = mapRevisionSummaryRow(savedRow, restoredBlocks.length);

    if (!inOuterTx) db.exec("COMMIT");
    return { note: updated, restoredFromRevision: targetRevision, revision: summary };
  } catch (err) {
    if (!inOuterTx) db.exec("ROLLBACK");
    throw err;
  }
}

export function deleteNoteRevisionsInTx(db: DatabaseSync, noteId: string): number {
  if (hasRevisionSourceTable(db)) {
    db.prepare(`DELETE FROM note_revision_source_compartments WHERE note_id = ?`).run(noteId);
  }
  const res = db.prepare(`DELETE FROM note_revisions WHERE note_id = ?`).run(noteId);
  return Number(res.changes ?? 0);
}

export function purgeCompartmentNoteRevisionsInTx(db: DatabaseSync, compartmentId: string): number {
  if (hasRevisionSourceTable(db)) {
    db.prepare(
      `DELETE FROM note_revision_source_compartments
       WHERE note_id IN (SELECT id FROM notes WHERE compartment_id = ?)`,
    ).run(compartmentId);
  }
  const res = db
    .prepare(
      `DELETE FROM note_revisions
       WHERE compartment_id = ? OR note_id IN (SELECT id FROM notes WHERE compartment_id = ?)`,
    )
    .run(compartmentId, compartmentId);
  return Number(res.changes ?? 0);
}

function isTokenChar(ch: string | undefined): boolean {
  return Boolean(ch && /[A-Za-z0-9_-]/.test(ch));
}

export function matchesForgottenBotActorId(actor: string | null | undefined, botId: string): boolean {
  if (!actor || !botId) return false;
  if (actor === botId || actor === `bot:${botId}`) return true;
  let pos = actor.indexOf(botId);
  while (pos !== -1) {
    const before = pos > 0 ? actor[pos - 1] : undefined;
    const after = pos + botId.length < actor.length ? actor[pos + botId.length] : undefined;
    if (!isTokenChar(before) && !isTokenChar(after)) return true;
    pos = actor.indexOf(botId, pos + 1);
  }
  return false;
}

function scrubBotIdentifierInText(text: string, botId: string): string {
  if (!text || !botId || !text.includes(botId)) return text;
  let out = text.replaceAll(`bot:${botId}`, "[forgotten-actor]");
  if (!out.includes(botId)) return out;
  let result = "";
  let idx = 0;
  while (idx < out.length) {
    const hit = out.indexOf(botId, idx);
    if (hit === -1) {
      result += out.slice(idx);
      break;
    }
    const before = hit > 0 ? out[hit - 1] : undefined;
    const after = hit + botId.length < out.length ? out[hit + botId.length] : undefined;
    if (!isTokenChar(before) && !isTokenChar(after)) {
      result += out.slice(idx, hit) + "[forgotten-actor]";
      idx = hit + botId.length;
    } else {
      result += out.slice(idx, hit + 1);
      idx = hit + 1;
    }
  }
  return result;
}

/**
 * Strips non-user blocks authored by a forgotten Bot AND scrubs its `actor_id`/identifiers
 * across all persisted `note_revisions`, guaranteeing 0-byte Forget when deleting a Bot (B2).
 */
export function scrubBotFromNoteRevisionsInTx(db: DatabaseSync, botId: string): number {
  const cleanBotId = IdSchema.parse(botId);
  if (!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'note_revisions'`).get()) {
    return 0;
  }
  const rows = db
    .prepare(`SELECT note_id, revision, title, blocks_json, author, actor_id, change_summary FROM note_revisions`)
    .all() as Array<{
    note_id: string;
    revision: number;
    title: string;
    blocks_json: string;
    author: NoteBlockAuthor;
    actor_id: string;
    change_summary: string;
  }>;

  const updateStmt = db.prepare(
    `UPDATE note_revisions
     SET title = ?, blocks_json = ?, actor_id = ?, change_summary = ?
     WHERE note_id = ? AND revision = ?`,
  );
  let scrubbedRows = 0;

  for (const row of rows) {
    let dirty = false;
    const rowAuthoredByBot = row.author !== "user" && matchesForgottenBotActorId(row.actor_id, cleanBotId);

    let nextActorId = row.actor_id;
    if (matchesForgottenBotActorId(row.actor_id, cleanBotId)) {
      nextActorId = "silan:forgotten_actor";
      dirty = true;
    }

    let nextSummary = row.change_summary;
    if (rowAuthoredByBot) {
      nextSummary = "Revision redacted (actor forgotten)";
      if (nextSummary !== row.change_summary) dirty = true;
    } else {
      const scrubbedSummary = scrubBotIdentifierInText(row.change_summary, cleanBotId);
      if (scrubbedSummary !== row.change_summary) {
        nextSummary = scrubbedSummary;
        dirty = true;
      }
    }

    let nextTitle = row.title;
    const scrubbedTitle = scrubBotIdentifierInText(row.title, cleanBotId);
    if (scrubbedTitle !== row.title) {
      nextTitle = scrubbedTitle;
      dirty = true;
    }

    let nextBlocksJson = row.blocks_json;
    try {
      const parsed = parseRevisionBlocks(row.blocks_json);
      let blocksChanged = false;
      const retained: NoteRevisionBlockSnapshot[] = [];
      for (const blk of parsed) {
        if (blk.author !== "user" && matchesForgottenBotActorId(blk.actorId, cleanBotId)) {
          blocksChanged = true;
          continue;
        }
        let nextBlk = blk;
        if (matchesForgottenBotActorId(blk.actorId, cleanBotId)) {
          nextBlk = { ...nextBlk, actorId: "silan:forgotten_actor" };
          blocksChanged = true;
        }
        if (blk.sourceRef && matchesForgottenBotActorId(blk.sourceRef, cleanBotId)) {
          const { sourceRef: _omit, ...rest } = nextBlk;
          nextBlk = rest;
          blocksChanged = true;
        }
        retained.push(nextBlk);
      }
      if (blocksChanged) {
        nextBlocksJson = JSON.stringify(retained);
        dirty = true;
      }
    } catch {
      const scrubbedRaw = scrubBotIdentifierInText(row.blocks_json, cleanBotId);
      if (scrubbedRaw !== row.blocks_json) {
        nextBlocksJson = scrubbedRaw;
        dirty = true;
      }
    }

    if (dirty) {
      updateStmt.run(nextTitle, nextBlocksJson, nextActorId, nextSummary, row.note_id, row.revision);
      scrubbedRows += 1;
    }
  }
  return scrubbedRows;
}

/**
 * Strips non-user blocks sourced from a forgotten compartment out of all persisted revision snapshots
 * of a surviving note (e.g. a Personal Wiki page), guaranteeing 0-byte Forget across history too.
 */
export function scrubStrippedBlocksFromNoteRevisionsInTx(
  db: DatabaseSync,
  noteId: string,
  strippedBlockIds: ReadonlySet<string>,
): number {
  if (strippedBlockIds.size === 0) return 0;
  const rows = db
    .prepare(`SELECT revision, blocks_json FROM note_revisions WHERE note_id = ?`)
    .all(noteId) as Array<{ revision: number; blocks_json: string }>;
  const updateStmt = db.prepare(`UPDATE note_revisions SET blocks_json = ? WHERE note_id = ? AND revision = ?`);
  let updatedCount = 0;
  for (const row of rows) {
    let parsed: NoteRevisionBlockSnapshot[];
    try {
      parsed = parseRevisionBlocks(row.blocks_json);
    } catch {
      continue;
    }
    const filtered = parsed.filter((b) => !(strippedBlockIds.has(b.id) && b.author !== "user"));
    if (filtered.length !== parsed.length) {
      updateStmt.run(JSON.stringify(filtered), noteId, row.revision);
      updatedCount += 1;
    }
  }
  return updatedCount;
}
