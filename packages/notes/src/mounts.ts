import type { DatabaseSync } from "node:sqlite";
import { CompartmentIdSchema, IdSchema, SpaceIdSchema } from "../../contracts/src/common.ts";
import {
  MountRecommendationSchema,
  NoteMountScopeSchema,
  NoteOwnershipModeSchema,
  NotePageKindSchema,
  WikiPageStatusSchema,
  type DailyDateKey,
  type MountRecommendation,
  type NoteMountScope,
  type NoteOwnershipMode,
  type NotePageKind,
  type NoteSpaceMount,
  type WikiPageStatus,
} from "../../contracts/src/v055-memory-wiki.ts";
import { deriveNoteSections, extractBlockIndexText } from "./markdown.ts";
import {
  mapNoteDocument,
  mapNoteSpaceMountRow,
  type NoteBlockRow,
  type NoteRow,
  type NoteSectionRow,
  type NoteSpaceMountRow,
} from "./schema.ts";
import type { NoteStore } from "./store.ts";
import {
  NoteBoundaryError,
  NoteNotFoundError,
  NoteValidationError,
  type ListNoteSummariesOptions,
  type ListNotesOptions,
  type NoteBlock,
  type NoteBlockDraft,
  type NoteDocument,
  type NoteSummary,
} from "./types.ts";
import {
  capturePreWriteBaselineRevisionIfMissingInTx,
  copyBlockTaintToRevisionTaintInTx,
  recordNoteRevisionSnapshotInTx,
  type NoteRevisionWriteMeta,
} from "./revisions.ts";
import { syncNoteWikiLinksInTx } from "./wiki-links.ts";

export interface MountTargetSpec {
  spaceId: string;
  spaceCompartmentId: string;
  mountScope?: NoteMountScope;
  blockId?: string;
}

export interface PersistNoteStateParams {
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
  ownershipMode?: NoteOwnershipMode;
  pageKind?: NotePageKind;
  dailyDate?: DailyDateKey | null;
  canonicalSlug?: string | null;
  aliases?: readonly string[];
  wikiStatus?: WikiPageStatus;
  revisionMeta?: NoteRevisionWriteMeta;
}

export function normalizeNoteAliases(aliases?: readonly string[]): string[] {
  if (!aliases || aliases.length === 0) return [];
  return [...new Set(aliases.map((a) => a.trim()).filter((a) => a.length > 0 && a.length <= 120))].slice(0, 32);
}

/** Returns true if a note is owned by `expectedSpaceId` OR is `personal_mountable` and mounted into it. */
export function canAccessNoteInSpace(
  db: DatabaseSync,
  row: Pick<NoteRow, "id" | "space_id" | "ownership_mode">,
  expectedSpaceId: string,
): boolean {
  if (row.space_id === expectedSpaceId) return true;
  if ((row.ownership_mode ?? "space_exclusive") !== "personal_mountable") return false;
  return (
    db.prepare(`SELECT 1 AS ok FROM note_space_mounts WHERE note_id = ? AND space_id = ? LIMIT 1`).get(row.id, expectedSpaceId) !==
    undefined
  );
}

export function listMountedSpaceIdsForNote(db: DatabaseSync, noteId: string): string[] {
  const rows = db
    .prepare(`SELECT DISTINCT space_id FROM note_space_mounts WHERE note_id = ? ORDER BY space_id ASC`)
    .all(noteId) as unknown as Array<{ space_id: string }>;
  return rows.map((r) => r.space_id);
}

function hydrateNoteRow(db: DatabaseSync, row: NoteRow): NoteDocument {
  const blockRows = db.prepare(`SELECT * FROM note_blocks WHERE note_id = ? ORDER BY position ASC`).all(row.id) as unknown as NoteBlockRow[];
  const sectionRows = db.prepare(`SELECT * FROM note_sections WHERE note_id = ? ORDER BY position ASC`).all(row.id) as unknown as NoteSectionRow[];
  const mounted = (row.ownership_mode ?? "space_exclusive") === "personal_mountable" ? listMountedSpaceIdsForNote(db, row.id) : undefined;
  return mapNoteDocument(row, blockRows, sectionRows, mounted);
}

export function loadNoteDocumentFromDb(db: DatabaseSync, noteId: string, expectedSpaceId?: string): NoteDocument | null {
  const row = db.prepare(`SELECT * FROM notes WHERE id = ?`).get(noteId) as NoteRow | undefined;
  if (!row) return null;
  if (expectedSpaceId !== undefined && !canAccessNoteInSpace(db, row, expectedSpaceId)) {
    throw new NoteBoundaryError(noteId, expectedSpaceId, row.space_id);
  }
  return hydrateNoteRow(db, row);
}

export function listNotesFromDb(db: DatabaseSync, opts?: ListNotesOptions): NoteDocument[] {
  const where: string[] = [];
  const params: string[] = [];
  if (opts?.spaceId) {
    where.push(
      opts.includeMounted === false
        ? `n.space_id = ?`
        : `(n.space_id = ? OR (n.ownership_mode = 'personal_mountable' AND EXISTS (SELECT 1 FROM note_space_mounts m WHERE m.note_id = n.id AND m.space_id = ?)))`,
    );
    params.push(...(opts.includeMounted === false ? [opts.spaceId] : [opts.spaceId, opts.spaceId]));
  }
  if (opts?.compartmentId) { where.push(`n.compartment_id = ?`); params.push(opts.compartmentId); }
  if (opts?.pageKind) { where.push(`n.page_kind = ?`); params.push(NotePageKindSchema.parse(opts.pageKind)); }
  if (opts?.ownershipMode) { where.push(`n.ownership_mode = ?`); params.push(NoteOwnershipModeSchema.parse(opts.ownershipMode)); }
  if (opts?.wikiStatus) { where.push(`n.wiki_status = ?`); params.push(WikiPageStatusSchema.parse(opts.wikiStatus)); }
  if (opts?.excludedCompartmentIds && opts.excludedCompartmentIds.length > 0) {
    where.push(`n.compartment_id NOT IN (${opts.excludedCompartmentIds.map(() => "?").join(", ")})`);
    params.push(...opts.excludedCompartmentIds);
  }
  const clause = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
  const rows = db.prepare(`SELECT * FROM notes n ${clause} ORDER BY n.updated_at_ms DESC, n.id ASC`).all(...params) as unknown as NoteRow[];
  return rows.map((row) => hydrateNoteRow(db, row));
}

interface NoteSummaryRow {
  id: string;
  space_id: string;
  compartment_id: string;
  title: string;
  revision: number;
  tags_json: string;
  ownership_mode: NoteOwnershipMode | null;
  page_kind: NotePageKind | null;
  daily_date: string | null;
  canonical_slug: string | null;
  wiki_status: WikiPageStatus | null;
  created_at_ms: number;
  updated_at_ms: number;
  block_count: number;
  section_count: number;
}

/** Builds the parameterized storage-layer metadata-only SQL query for notes (zero body/section text reads). */
export function buildListNoteSummariesQuery(opts?: ListNoteSummariesOptions): { sql: string; params: string[] } {
  const where: string[] = [];
  const params: string[] = [];
  if (opts?.spaceId) {
    if (opts.includeMounted === false) {
      where.push(`n.space_id = ?`);
      params.push(opts.spaceId);
    } else {
      where.push(
        `n.id IN (SELECT id FROM notes WHERE space_id = ? UNION SELECT m.note_id FROM note_space_mounts m WHERE m.space_id = ?) AND (n.space_id = ? OR n.ownership_mode = 'personal_mountable')`,
      );
      params.push(opts.spaceId, opts.spaceId, opts.spaceId);
    }
  }
  if (opts?.compartmentId) {
    where.push(`n.compartment_id = ?`);
    params.push(opts.compartmentId);
  }
  if (opts?.pageKind) {
    where.push(`n.page_kind = ?`);
    params.push(NotePageKindSchema.parse(opts.pageKind));
  }
  if (opts?.ownershipMode) {
    where.push(`n.ownership_mode = ?`);
    params.push(NoteOwnershipModeSchema.parse(opts.ownershipMode));
  }
  if (opts?.wikiStatus) {
    where.push(`n.wiki_status = ?`);
    params.push(WikiPageStatusSchema.parse(opts.wikiStatus));
  }
  if (opts?.excludeArchivedWikiStatus) {
    where.push(`COALESCE(n.wiki_status, 'active') != 'archived'`);
  }
  if (opts?.excludedCompartmentIds && opts.excludedCompartmentIds.length > 0) {
    where.push(`n.compartment_id NOT IN (${opts.excludedCompartmentIds.map(() => "?").join(", ")})`);
    params.push(...opts.excludedCompartmentIds);
  }
  const clause = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
  const sql = `SELECT n.id, n.space_id, n.compartment_id, n.title, n.revision, n.tags_json,
              n.ownership_mode, n.page_kind, n.daily_date, n.canonical_slug, n.wiki_status,
              n.created_at_ms, n.updated_at_ms,
              (SELECT COUNT(*) FROM note_blocks b WHERE b.note_id = n.id) AS block_count,
              (SELECT COUNT(*) FROM note_sections s WHERE s.note_id = n.id) AS section_count
       FROM notes n
       ${clause}
       ORDER BY n.updated_at_ms DESC, n.id ASC`;
  return { sql, params };
}

/**
 * Storage-layer metadata-only projection for notes (never reads `note_blocks.content` or `note_sections.summary`).
 * Reuses existing indexes (`idx_notes_space`, `idx_note_space_mounts_space`, `idx_note_blocks_note_pos`,
 * `idx_note_sections_note_pos`) with zero schema changes and zero N+1 hydration queries.
 */
export function listNoteSummariesFromDb(db: DatabaseSync, opts?: ListNoteSummariesOptions): NoteSummary[] {
  const { sql, params } = buildListNoteSummariesQuery(opts);
  const rows = db.prepare(sql).all(...params) as unknown as NoteSummaryRow[];

  return rows.map((row) => ({
    id: row.id,
    spaceId: row.space_id,
    compartmentId: row.compartment_id,
    title: row.title,
    revision: Number(row.revision),
    tags: JSON.parse(row.tags_json) as string[],
    ownershipMode: row.ownership_mode ?? "space_exclusive",
    pageKind: row.page_kind ?? "standard",
    dailyDate: row.daily_date ?? null,
    canonicalSlug: row.canonical_slug ?? null,
    wikiStatus: row.wiki_status ?? "active",
    blockCount: Number(row.block_count),
    sectionCount: Number(row.section_count),
    createdAtMs: Number(row.created_at_ms),
    updatedAtMs: Number(row.updated_at_ms),
  }));
}

/** Shared projection writer: replaces sections/blocks/FTS, prunes removed taint rows (B2), and syncs wiki links. */
export function writeNoteProjectionInTx(
  db: DatabaseSync,
  params: {
    noteId: string;
    spaceId: string;
    compartmentId: string;
    title: string;
    ownershipMode: NoteOwnershipMode;
    canonicalSlug: string | null;
    aliases: readonly string[];
    blocks: readonly NoteBlock[];
    updatedAtMs: number;
    clearExisting: boolean;
  },
): void {
  const { sections, blocksWithSections } = deriveNoteSections(params.noteId, params.title, params.blocks);
  const sectionTitles = new Map(sections.map((s) => [s.id, s.title]));

  if (params.clearExisting) {
    db.prepare(`DELETE FROM note_fts WHERE note_id = ?`).run(params.noteId);
    db.prepare(`DELETE FROM note_blocks WHERE note_id = ?`).run(params.noteId);
    db.prepare(`DELETE FROM note_sections WHERE note_id = ?`).run(params.noteId);
  }

  const insSec = db.prepare(
    `INSERT INTO note_sections(id, note_id, space_id, compartment_id, heading_block_id, title, level, position, summary, block_count, estimated_tokens)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const s of sections) {
    insSec.run(s.id, params.noteId, params.spaceId, params.compartmentId, s.headingBlockId, s.title, s.level, s.position, s.summary, s.blockCount, s.estimatedTokens);
  }

  const insBlk = db.prepare(
    `INSERT INTO note_blocks(id, note_id, space_id, compartment_id, section_id, position, kind, heading_level, content, content_hash, author, actor_id, source_ref, block_revision, created_at_ms, updated_at_ms)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const insFts = db.prepare(
    `INSERT INTO note_fts(note_id, block_id, section_id, space_id, compartment_id, title, section_title, content) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  if (blocksWithSections.length === 0) {
    insFts.run(params.noteId, "", sections[0]?.id ?? "", params.spaceId, params.compartmentId, params.title, params.title, "");
  }
  for (const b of blocksWithSections) {
    insBlk.run(
      b.id, params.noteId, params.spaceId, params.compartmentId, b.sectionId, b.position, b.kind, b.headingLevel,
      b.content, b.contentHash, b.author, b.attribution.actorId, b.attribution.sourceRef ?? null,
      b.attribution.revision, b.attribution.createdAtMs, b.attribution.updatedAtMs,
    );
    insFts.run(
      params.noteId, b.id, b.sectionId ?? "", params.spaceId, params.compartmentId, params.title,
      b.sectionId ? (sectionTitles.get(b.sectionId) ?? params.title) : params.title,
      extractBlockIndexText(b.kind, b.content),
    );
  }

  // B2 CASCADE GUARD: persist taint provenance into revision-level table BEFORE pruning removed live blocks,
  // so deleting or overwriting a tainted block never orphans its compartment provenance in historical `note_revisions`.
  copyBlockTaintToRevisionTaintInTx(db, params.noteId);
  const retained = new Set(blocksWithSections.map((b) => b.id));
  const tracked = db.prepare(`SELECT DISTINCT block_id FROM note_block_source_compartments WHERE note_id = ?`).all(params.noteId) as unknown as Array<{ block_id: string }>;
  const prune = db.prepare(`DELETE FROM note_block_source_compartments WHERE note_id = ? AND block_id = ?`);
  for (const tr of tracked) {
    if (!retained.has(tr.block_id)) prune.run(params.noteId, tr.block_id);
  }

  syncNoteWikiLinksInTx(db, {
    noteId: params.noteId,
    compartmentId: params.compartmentId,
    ownershipMode: params.ownershipMode,
    title: params.title,
    canonicalSlug: params.canonicalSlug,
    aliases: params.aliases,
    blocks: blocksWithSections,
    nowMs: params.updatedAtMs,
  });
}

export function persistNoteStateHelperInTx(db: DatabaseSync, params: PersistNoteStateParams): NoteDocument {
  let ownershipMode: NoteOwnershipMode = params.ownershipMode ?? "space_exclusive";
  let canonicalSlug: string | null = params.canonicalSlug ?? null;
  let aliases: string[] = normalizeNoteAliases(params.aliases);

  if (params.isNew) {
    db.prepare(
      `INSERT INTO notes(id, space_id, compartment_id, title, revision, tags_json, ownership_mode, page_kind, daily_date, canonical_slug, aliases_json, wiki_status, created_at_ms, updated_at_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      params.id, params.spaceId, params.compartmentId, params.title, params.revision, JSON.stringify(params.tags),
      ownershipMode, params.pageKind ?? "standard", params.dailyDate ?? null, canonicalSlug, JSON.stringify(aliases),
      params.wikiStatus ?? "active", params.createdAtMs, params.updatedAtMs,
    );
  } else {
    capturePreWriteBaselineRevisionIfMissingInTx(db, params.id);
    const existing = db.prepare(`SELECT ownership_mode, canonical_slug, aliases_json, wiki_status FROM notes WHERE id = ?`).get(params.id) as
      | { ownership_mode: NoteOwnershipMode; canonical_slug: string | null; aliases_json: string; wiki_status: WikiPageStatus }
      | undefined;
    ownershipMode = params.ownershipMode ?? existing?.ownership_mode ?? "space_exclusive";
    canonicalSlug = params.canonicalSlug !== undefined ? params.canonicalSlug : (existing?.canonical_slug ?? null);
    aliases = params.aliases !== undefined ? normalizeNoteAliases(params.aliases) : existing?.aliases_json ? (JSON.parse(existing.aliases_json) as string[]) : [];
    const wikiStatus = params.wikiStatus ?? existing?.wiki_status ?? "active";
    db.prepare(
      `UPDATE notes SET title = ?, revision = ?, tags_json = ?, canonical_slug = ?, aliases_json = ?, wiki_status = ?, updated_at_ms = ? WHERE id = ?`,
    ).run(params.title, params.revision, JSON.stringify(params.tags), canonicalSlug, JSON.stringify(aliases), wikiStatus, params.updatedAtMs, params.id);
  }

  writeNoteProjectionInTx(db, {
    noteId: params.id,
    spaceId: params.spaceId,
    compartmentId: params.compartmentId,
    title: params.title,
    ownershipMode,
    canonicalSlug,
    aliases,
    blocks: params.blocks,
    updatedAtMs: params.updatedAtMs,
    clearExisting: !params.isNew,
  });

  const loaded = loadNoteDocumentFromDb(db, params.id);
  if (!loaded) throw new NoteNotFoundError(params.id);
  recordNoteRevisionSnapshotInTx(db, loaded, params.revisionMeta);
  return loaded;
}

function assertMountableAndValidateTargets(db: DatabaseSync, noteId: string, mounts: readonly MountTargetSpec[]) {
  const row = db.prepare(`SELECT id, ownership_mode FROM notes WHERE id = ?`).get(noteId) as { id: string; ownership_mode: NoteOwnershipMode } | undefined;
  if (!row) throw new NoteNotFoundError(noteId);
  if (row.ownership_mode !== "personal_mountable") {
    throw new NoteValidationError(`NoteMountRejected: note '${noteId}' has ownership_mode '${row.ownership_mode}'; only 'personal_mountable' notes can be mounted`);
  }
  const dedup = new Map<string, { spaceId: string; spaceCompartmentId: string; mountScope: NoteMountScope; blockId: string }>();
  const checkBlock = db.prepare(`SELECT 1 AS ok FROM note_blocks WHERE note_id = ? AND id = ? LIMIT 1`);
  for (const m of mounts) {
    const spaceId = SpaceIdSchema.parse(m.spaceId);
    const spaceCompartmentId = CompartmentIdSchema.parse(m.spaceCompartmentId);
    const mountScope = NoteMountScopeSchema.parse(m.mountScope ?? "page");
    let blockId = "";
    if (mountScope === "block") {
      if (!m.blockId) throw new NoteValidationError("MountBlockRequired: mountScope 'block' requires blockId");
      blockId = IdSchema.parse(m.blockId);
      if (!checkBlock.get(noteId, blockId)) throw new NoteValidationError(`MountBlockNotFound: block '${blockId}' not found in note '${noteId}'`);
    }
    dedup.set(`${spaceId}\u0000${mountScope}\u0000${blockId}`, { spaceId, spaceCompartmentId, mountScope, blockId });
  }
  return [...dedup.values()];
}

export function listNoteSpaceMounts(db: DatabaseSync, noteId: string): NoteSpaceMount[] {
  const rows = db
    .prepare(`SELECT * FROM note_space_mounts WHERE note_id = ? ORDER BY mounted_at_ms ASC, space_id ASC, mount_scope ASC, block_id ASC`)
    .all(IdSchema.parse(noteId)) as unknown as NoteSpaceMountRow[];
  return rows.map(mapNoteSpaceMountRow);
}

export function listMountedNoteIdsForSpace(db: DatabaseSync, spaceId: string): string[] {
  const rows = db
    .prepare(
      `SELECT DISTINCT m.note_id FROM note_space_mounts m JOIN notes n ON n.id = m.note_id
       WHERE m.space_id = ? AND n.ownership_mode = 'personal_mountable' ORDER BY n.updated_at_ms DESC, m.note_id ASC`,
    )
    .all(SpaceIdSchema.parse(spaceId)) as unknown as Array<{ note_id: string }>;
  return rows.map((r) => r.note_id);
}

function writeMountsTx(db: DatabaseSync, params: { noteId: string; mounts: readonly MountTargetSpec[]; mountedBy: string; nowMs?: number }, replace: boolean): NoteSpaceMount[] {
  const validNoteId = IdSchema.parse(params.noteId);
  const validActor = IdSchema.parse(params.mountedBy);
  const now = params.nowMs ?? Date.now();
  db.exec("BEGIN IMMEDIATE");
  try {
    const validated = assertMountableAndValidateTargets(db, validNoteId, params.mounts);
    if (replace) db.prepare(`DELETE FROM note_space_mounts WHERE note_id = ?`).run(validNoteId);
    const stmt = db.prepare(
      `INSERT INTO note_space_mounts(note_id, space_id, space_compartment_id, mount_scope, block_id, mounted_by, mounted_at_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(note_id, space_id, mount_scope, block_id)
       DO UPDATE SET space_compartment_id = excluded.space_compartment_id, mounted_by = excluded.mounted_by, mounted_at_ms = excluded.mounted_at_ms`,
    );
    for (const m of validated) stmt.run(validNoteId, m.spaceId, m.spaceCompartmentId, m.mountScope, m.blockId, validActor, now);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  return listNoteSpaceMounts(db, validNoteId);
}

export const mountNoteToSpaces = (
  db: DatabaseSync,
  params: { noteId: string; mounts: readonly MountTargetSpec[]; mountedBy: string; nowMs?: number },
): NoteSpaceMount[] => writeMountsTx(db, params, false);

export const replaceNoteSpaceMounts = (
  db: DatabaseSync,
  params: { noteId: string; mounts: readonly MountTargetSpec[]; mountedBy: string; nowMs?: number },
): NoteSpaceMount[] => writeMountsTx(db, params, true);

export function unmountNoteFromSpace(
  db: DatabaseSync,
  params: { noteId: string; spaceId: string; mountScope?: NoteMountScope; blockId?: string },
): number {
  const validNoteId = IdSchema.parse(params.noteId);
  const validSpaceId = SpaceIdSchema.parse(params.spaceId);
  if (params.mountScope) {
    const scope = NoteMountScopeSchema.parse(params.mountScope);
    const blockId = scope === "block" ? IdSchema.parse(params.blockId ?? "") : "";
    return Number(
      db.prepare(`DELETE FROM note_space_mounts WHERE note_id = ? AND space_id = ? AND mount_scope = ? AND block_id = ?`).run(validNoteId, validSpaceId, scope, blockId).changes,
    );
  }
  return Number(db.prepare(`DELETE FROM note_space_mounts WHERE note_id = ? AND space_id = ?`).run(validNoteId, validSpaceId).changes);
}

function tokenizeBilingual(text: string): Set<string> {
  const tokens = new Set<string>();
  const lower = text.normalize("NFKC").toLowerCase();
  for (const m of lower.matchAll(/[a-z0-9][a-z0-9_-]{1,31}/g)) tokens.add(m[0]);
  for (const m of lower.matchAll(/[\u4e00-\u9fff]{2,}/g)) {
    if (m[0].length <= 12) tokens.add(m[0]);
    for (let i = 0; i + 2 <= m[0].length && tokens.size < 256; i++) tokens.add(m[0].slice(i, i + 2));
  }
  return tokens;
}

export function recommendSpacesForNote(
  db: DatabaseSync,
  params: {
    noteId: string;
    candidateSpaces: ReadonlyArray<{ id: string; name: string; description?: string; tags: readonly string[]; compartmentId: string }>;
    limit?: number;
  },
): MountRecommendation[] {
  const doc = loadNoteDocumentFromDb(db, IdSchema.parse(params.noteId));
  if (!doc) throw new NoteNotFoundError(params.noteId);
  const mountedSet = new Set(listMountedSpaceIdsForNote(db, doc.id));
  const titleText = `${doc.title} ${(doc.aliases ?? []).join(" ")}`.toLowerCase();
  const fullText = `${titleText} ${doc.blocks.map((b) => extractBlockIndexText(b.kind, b.content)).join(" ").toLowerCase()}`;
  const noteTags = new Set(doc.tags.map((t) => t.toLowerCase()));
  const titleTokens = tokenizeBilingual(titleText);
  const noteTokens = tokenizeBilingual(`${fullText} ${doc.tags.join(" ")}`);
  const maxResults = Math.min(3, Math.max(1, Math.floor(params.limit ?? 3)));

  const scored: MountRecommendation[] = [];
  for (const sp of params.candidateSpaces) {
    if (sp.id === doc.spaceId) continue;
    let score = 0;
    const matched = new Set<string>();
    const spName = sp.name.trim().toLowerCase();
    if (spName.length >= 2 && fullText.includes(spName)) {
      score += titleText.includes(spName) ? 5 : 3.5;
      matched.add(sp.name.trim().slice(0, 64));
    }
    for (const tag of sp.tags) {
      const tl = tag.trim().toLowerCase();
      if (tl && noteTags.has(tl)) {
        score += 3;
        matched.add(tag.trim().slice(0, 64));
      } else if (tl && fullText.includes(tl)) {
        score += 1.5;
        matched.add(tag.trim().slice(0, 64));
      }
    }
    for (const tok of tokenizeBilingual(`${sp.name} ${sp.description ?? ""} ${sp.tags.join(" ")}`)) {
      if (noteTokens.has(tok)) {
        score += titleTokens.has(tok) ? 1.5 : 0.75;
        if (matched.size < 12) matched.add(tok.slice(0, 64));
      }
    }
    if (score <= 0) continue;
    const matchedTerms = [...matched].slice(0, 12);
    scored.push(
      MountRecommendationSchema.parse({
        spaceId: sp.id,
        spaceName: sp.name,
        score: Math.round(score * 100) / 100,
        reason: `Matched ${matchedTerms.slice(0, 4).join(", ")}`,
        matchedTerms,
        alreadyMounted: mountedSet.has(sp.id),
      }),
    );
  }
  return scored
    .sort((a, b) => b.score - a.score || Number(a.alreadyMounted) - Number(b.alreadyMounted) || a.spaceName.localeCompare(b.spaceName))
    .slice(0, maxResults);
}

/** Creates an isolated `shared_snapshot` copy in a shared space; NEVER creates a live pointer mount. */
export function createSharedSpaceSnapshotFromNote(
  noteStore: NoteStore,
  params: {
    sourceNoteId: string;
    targetSpaceId: string;
    targetCompartmentId: string;
    actorId: string;
    sanitizedBlocks?: ReadonlyArray<Pick<NoteBlockDraft, "kind" | "headingLevel" | "content">>;
    nowMs?: number;
  },
): NoteDocument {
  const source = noteStore.getNote(IdSchema.parse(params.sourceNoteId));
  if (!source) throw new NoteNotFoundError(params.sourceNoteId);
  const sourceRef = `snapshot:${source.id}`;
  const srcList = params.sanitizedBlocks ?? source.blocks;
  return noteStore.createNote({
    spaceId: SpaceIdSchema.parse(params.targetSpaceId),
    compartmentId: CompartmentIdSchema.parse(params.targetCompartmentId),
    title: source.title,
    author: "user",
    actorId: IdSchema.parse(params.actorId),
    ownershipMode: "shared_snapshot",
    pageKind: "standard",
    tags: [...new Set([...source.tags, "shared-snapshot"])],
    blocks: srcList.map((b) => ({ kind: b.kind, headingLevel: b.headingLevel, content: b.content, author: "user", actorId: params.actorId, sourceRef })),
    nowMs: params.nowMs,
  });
}
