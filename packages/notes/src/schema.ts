import type { DatabaseSync } from "node:sqlite";
import { NoteBlockSchema, NoteDocumentSchema, NoteSectionSchema } from "../../contracts/src/v03-cognition.ts";
import { NoteSpaceMountSchema, NoteWikiLinkSchema } from "../../contracts/src/v055-memory-wiki.ts";
import { ftsTableNeedsTrigramUpgrade, runFtsMigrationInSavepoint } from "../../memory/src/index.ts";
import { initCanvasSchema } from "./canvas-schema.ts";
import { extractBlockIndexText } from "./markdown.ts";
import { initNoteRevisionsSchema } from "./revisions.ts";
import type {
  NoteBlock,
  NoteBlockAuthor,
  NoteBlockKind,
  NoteDocument,
  NoteMountScope,
  NoteOwnershipMode,
  NotePageKind,
  NoteSection,
  NoteSpaceMount,
  NoteWikiLink,
  WikiPageStatus,
} from "./types.ts";

export interface NoteRow {
  id: string;
  space_id: string;
  compartment_id: string;
  title: string;
  revision: number;
  tags_json: string;
  ownership_mode?: NoteOwnershipMode;
  page_kind?: NotePageKind;
  daily_date?: string | null;
  canonical_slug?: string | null;
  aliases_json?: string;
  wiki_status?: WikiPageStatus;
  created_at_ms: number;
  updated_at_ms: number;
}

export interface NoteBlockRow {
  id: string;
  note_id: string;
  space_id: string;
  compartment_id: string;
  section_id: string | null;
  position: number;
  kind: NoteBlockKind;
  heading_level: number | null;
  content: string;
  content_hash: string;
  author: NoteBlockAuthor;
  actor_id: string;
  source_ref: string | null;
  block_revision: number;
  created_at_ms: number;
  updated_at_ms: number;
}

export interface NoteSectionRow {
  id: string;
  note_id: string;
  space_id: string;
  compartment_id: string;
  heading_block_id: string | null;
  title: string;
  level: number;
  position: number;
  summary: string;
  block_count: number;
  estimated_tokens: number;
}

export interface NoteSpaceMountRow {
  note_id: string;
  space_id: string;
  space_compartment_id: string;
  mount_scope: NoteMountScope;
  block_id: string;
  mounted_by: string;
  mounted_at_ms: number;
}

export interface NoteWikiLinkRow {
  id: string;
  src_note_id: string;
  src_block_id: string;
  src_compartment_id: string;
  raw_target: string;
  normalized_target: string;
  target_heading: string | null;
  display_alias: string | null;
  relation_kind: string;
  dst_note_id: string | null;
  dst_compartment_id: string | null;
  resolved: number;
  updated_at_ms: number;
}

const NOTE_BLOCKS_DDL_BODY = `(
  id TEXT NOT NULL,
  note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  space_id TEXT NOT NULL,
  compartment_id TEXT NOT NULL,
  section_id TEXT,
  position INTEGER NOT NULL CHECK(position >= 0),
  kind TEXT NOT NULL CHECK(kind IN ('heading', 'paragraph', 'list', 'code', 'quote', 'table', 'divider', 'surface')),
  heading_level INTEGER CHECK(heading_level IS NULL OR (heading_level >= 1 AND heading_level <= 6)),
  content TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  author TEXT NOT NULL CHECK(author IN ('user', 'silan', 'persona')),
  actor_id TEXT NOT NULL,
  source_ref TEXT,
  block_revision INTEGER NOT NULL CHECK(block_revision >= 1),
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL,
  PRIMARY KEY (note_id, id)
)`;

function ensureNotesV055Columns(db: DatabaseSync): void {
  const cols = db.prepare(`PRAGMA table_info(notes)`).all() as unknown as Array<{ name: string }>;
  const existing = new Set(cols.map((c) => c.name));
  const migrations: ReadonlyArray<[string, string]> = [
    [
      "ownership_mode",
      `ALTER TABLE notes ADD COLUMN ownership_mode TEXT NOT NULL DEFAULT 'space_exclusive' CHECK(ownership_mode IN ('space_exclusive', 'personal_mountable', 'shared_snapshot'))`,
    ],
    [
      "page_kind",
      `ALTER TABLE notes ADD COLUMN page_kind TEXT NOT NULL DEFAULT 'standard' CHECK(page_kind IN ('standard', 'daily', 'wiki'))`,
    ],
    ["daily_date", `ALTER TABLE notes ADD COLUMN daily_date TEXT`],
    ["canonical_slug", `ALTER TABLE notes ADD COLUMN canonical_slug TEXT`],
    ["aliases_json", `ALTER TABLE notes ADD COLUMN aliases_json TEXT NOT NULL DEFAULT '[]'`],
    [
      "wiki_status",
      `ALTER TABLE notes ADD COLUMN wiki_status TEXT NOT NULL DEFAULT 'active' CHECK(wiki_status IN ('seed', 'growing', 'evergreen', 'active', 'archived'))`,
    ],
  ];
  for (const [colName, ddl] of migrations) {
    if (!existing.has(colName)) db.exec(ddl);
  }
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_notes_daily_date ON notes(page_kind, daily_date DESC, compartment_id);
    CREATE INDEX IF NOT EXISTS idx_notes_wiki_slug ON notes(page_kind, canonical_slug, compartment_id);
  `);
}

function ensureNoteBlocksSurfaceCheck(db: DatabaseSync): void {
  const meta = db
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'note_blocks'`)
    .get() as { sql?: string } | undefined;
  if (!meta?.sql || meta.sql.includes("'surface'")) return;

  db.exec(`SAVEPOINT sp_upgrade_note_blocks_v055`);
  try {
    db.exec(`
      CREATE TABLE note_blocks_v055 ${NOTE_BLOCKS_DDL_BODY};
      INSERT INTO note_blocks_v055 (
        id, note_id, space_id, compartment_id, section_id, position, kind, heading_level,
        content, content_hash, author, actor_id, source_ref, block_revision, created_at_ms, updated_at_ms
      )
      SELECT
        id, note_id, space_id, compartment_id, section_id, position, kind, heading_level,
        content, content_hash, author, actor_id, source_ref, block_revision, created_at_ms, updated_at_ms
      FROM note_blocks;
      DROP TABLE note_blocks;
      ALTER TABLE note_blocks_v055 RENAME TO note_blocks;
      CREATE INDEX IF NOT EXISTS idx_note_blocks_note_pos ON note_blocks(note_id, position ASC);
      CREATE INDEX IF NOT EXISTS idx_note_blocks_section ON note_blocks(note_id, section_id, position ASC);
      CREATE INDEX IF NOT EXISTS idx_note_blocks_compartment ON note_blocks(compartment_id);
    `);
    db.exec(`RELEASE SAVEPOINT sp_upgrade_note_blocks_v055`);
  } catch (err) {
    db.exec(`ROLLBACK TO SAVEPOINT sp_upgrade_note_blocks_v055`);
    db.exec(`RELEASE SAVEPOINT sp_upgrade_note_blocks_v055`);
    throw err;
  }
}

export function initNotesSchema(db: DatabaseSync): void {
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    PRAGMA secure_delete = ON;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS notes (
      id TEXT PRIMARY KEY,
      space_id TEXT NOT NULL,
      compartment_id TEXT NOT NULL,
      title TEXT NOT NULL,
      revision INTEGER NOT NULL CHECK(revision >= 1),
      tags_json TEXT NOT NULL DEFAULT '[]',
      ownership_mode TEXT NOT NULL DEFAULT 'space_exclusive' CHECK(ownership_mode IN ('space_exclusive', 'personal_mountable', 'shared_snapshot')),
      page_kind TEXT NOT NULL DEFAULT 'standard' CHECK(page_kind IN ('standard', 'daily', 'wiki')),
      daily_date TEXT,
      canonical_slug TEXT,
      aliases_json TEXT NOT NULL DEFAULT '[]',
      wiki_status TEXT NOT NULL DEFAULT 'active' CHECK(wiki_status IN ('seed', 'growing', 'evergreen', 'active', 'archived')),
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_notes_space ON notes(space_id, updated_at_ms DESC);
    CREATE INDEX IF NOT EXISTS idx_notes_compartment ON notes(compartment_id);

    CREATE TABLE IF NOT EXISTS note_sections (
      id TEXT NOT NULL,
      note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
      space_id TEXT NOT NULL,
      compartment_id TEXT NOT NULL,
      heading_block_id TEXT,
      title TEXT NOT NULL,
      level INTEGER NOT NULL CHECK(level >= 0 AND level <= 6),
      position INTEGER NOT NULL CHECK(position >= 0),
      summary TEXT NOT NULL DEFAULT '',
      block_count INTEGER NOT NULL DEFAULT 0,
      estimated_tokens INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (note_id, id)
    );
    CREATE INDEX IF NOT EXISTS idx_note_sections_note_pos ON note_sections(note_id, position ASC);
    CREATE INDEX IF NOT EXISTS idx_note_sections_compartment ON note_sections(compartment_id);

    CREATE TABLE IF NOT EXISTS note_blocks ${NOTE_BLOCKS_DDL_BODY};
    CREATE INDEX IF NOT EXISTS idx_note_blocks_note_pos ON note_blocks(note_id, position ASC);
    CREATE INDEX IF NOT EXISTS idx_note_blocks_section ON note_blocks(note_id, section_id, position ASC);
    CREATE INDEX IF NOT EXISTS idx_note_blocks_compartment ON note_blocks(compartment_id);
  `);

  // Upgrade legacy notes columns & note_blocks CHECK BEFORE creating v0.5.5 tables.
  ensureNotesV055Columns(db);
  ensureNoteBlocksSurfaceCheck(db);

  db.exec(`
    CREATE TABLE IF NOT EXISTS note_space_mounts (
      note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
      space_id TEXT NOT NULL,
      space_compartment_id TEXT NOT NULL,
      mount_scope TEXT NOT NULL DEFAULT 'page' CHECK(mount_scope IN ('page', 'block')),
      block_id TEXT NOT NULL DEFAULT '',
      mounted_by TEXT NOT NULL,
      mounted_at_ms INTEGER NOT NULL,
      PRIMARY KEY (note_id, space_id, mount_scope, block_id)
    );
    CREATE INDEX IF NOT EXISTS idx_note_space_mounts_space ON note_space_mounts(space_id);
    CREATE INDEX IF NOT EXISTS idx_note_space_mounts_compartment ON note_space_mounts(space_compartment_id);

    CREATE TABLE IF NOT EXISTS note_wiki_links (
      id TEXT PRIMARY KEY,
      src_note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
      src_block_id TEXT NOT NULL,
      src_compartment_id TEXT NOT NULL,
      raw_target TEXT NOT NULL,
      normalized_target TEXT NOT NULL,
      target_heading TEXT,
      display_alias TEXT,
      relation_kind TEXT NOT NULL DEFAULT 'references',
      dst_note_id TEXT,
      dst_compartment_id TEXT,
      resolved INTEGER NOT NULL DEFAULT 0 CHECK(resolved IN (0, 1)),
      updated_at_ms INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_note_wiki_links_src ON note_wiki_links(src_note_id);
    CREATE INDEX IF NOT EXISTS idx_note_wiki_links_dst ON note_wiki_links(dst_note_id);
    CREATE INDEX IF NOT EXISTS idx_note_wiki_links_target ON note_wiki_links(normalized_target);
    CREATE INDEX IF NOT EXISTS idx_note_wiki_links_src_cmp ON note_wiki_links(src_compartment_id);
    CREATE INDEX IF NOT EXISTS idx_note_wiki_links_dst_cmp ON note_wiki_links(dst_compartment_id);

    -- CRITICAL CASCADE GUARD: reference notes(id) ONLY, NEVER note_blocks, so saving edits never wipes taint!
    CREATE TABLE IF NOT EXISTS note_block_source_compartments (
      note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
      block_id TEXT NOT NULL,
      source_compartment_id TEXT NOT NULL,
      PRIMARY KEY (note_id, block_id, source_compartment_id)
    );
    CREATE INDEX IF NOT EXISTS idx_note_block_src_cmp ON note_block_source_compartments(source_compartment_id);
  `);

  ensureNoteFtsTrigram(db);
  initNoteRevisionsSchema(db);
  initCanvasSchema(db);
}

function createNoteFtsTable(db: DatabaseSync): void {
  db.exec(`
    CREATE VIRTUAL TABLE IF NOT EXISTS note_fts USING fts5(
      note_id UNINDEXED, block_id UNINDEXED, section_id UNINDEXED, space_id UNINDEXED, compartment_id UNINDEXED,
      title, section_title, content, tokenize = 'trigram'
    );
  `);
}

function ensureNoteFtsTrigram(db: DatabaseSync): void {
  const status = ftsTableNeedsTrigramUpgrade(db, "note_fts");
  if (!status.exists) {
    createNoteFtsTable(db);
    return;
  }
  if (!status.needsUpgrade) return;

  runFtsMigrationInSavepoint(db, "sp_upgrade_note_fts_trigram", () => {
    db.exec(`DROP TABLE note_fts`);
    createNoteFtsTable(db);

    const noteRows = db
      .prepare(`SELECT id, space_id, compartment_id, title FROM notes`)
      .all() as unknown as Array<{ id: string; space_id: string; compartment_id: string; title: string }>;
    const sectionRows = db
      .prepare(`SELECT id, note_id, title, position FROM note_sections ORDER BY note_id ASC, position ASC`)
      .all() as unknown as Array<{ id: string; note_id: string; title: string; position: number }>;
    const blockRows = db
      .prepare(`SELECT id, note_id, section_id, space_id, compartment_id, kind, content FROM note_blocks ORDER BY note_id ASC, position ASC`)
      .all() as unknown as Array<{
      id: string;
      note_id: string;
      section_id: string | null;
      space_id: string;
      compartment_id: string;
      kind: NoteBlockKind;
      content: string;
    }>;

    const noteMap = new Map(noteRows.map((n) => [n.id, n]));
    const sectionTitleByKey = new Map<string, string>();
    const firstSectionByNote = new Map<string, string>();
    for (const sec of sectionRows) {
      sectionTitleByKey.set(`${sec.note_id}:${sec.id}`, sec.title);
      if (!firstSectionByNote.has(sec.note_id)) firstSectionByNote.set(sec.note_id, sec.id);
    }

    const insertFts = db.prepare(
      `INSERT INTO note_fts(note_id, block_id, section_id, space_id, compartment_id, title, section_title, content)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const notesWithBlocks = new Set<string>();
    for (const blk of blockRows) {
      const note = noteMap.get(blk.note_id);
      if (!note) continue;
      notesWithBlocks.add(blk.note_id);
      const secTitle = blk.section_id ? (sectionTitleByKey.get(`${blk.note_id}:${blk.section_id}`) ?? note.title) : note.title;
      insertFts.run(
        blk.note_id,
        blk.id,
        blk.section_id ?? "",
        blk.space_id,
        blk.compartment_id,
        note.title,
        secTitle,
        extractBlockIndexText(blk.kind, blk.content),
      );
    }
    for (const note of noteRows) {
      if (notesWithBlocks.has(note.id)) continue;
      insertFts.run(note.id, "", firstSectionByNote.get(note.id) ?? "", note.space_id, note.compartment_id, note.title, note.title, "");
    }
  });
}

export function mapNoteBlockRow(row: NoteBlockRow): NoteBlock {
  return NoteBlockSchema.parse({
    id: row.id,
    noteId: row.note_id,
    sectionId: row.section_id,
    position: row.position,
    kind: row.kind,
    headingLevel: row.heading_level,
    content: row.content,
    contentHash: row.content_hash,
    author: row.author,
    attribution: {
      author: row.author,
      actorId: row.actor_id,
      createdAtMs: row.created_at_ms,
      updatedAtMs: row.updated_at_ms,
      revision: row.block_revision,
      ...(row.source_ref ? { sourceRef: row.source_ref } : {}),
    },
  });
}

export function mapNoteSectionRow(row: NoteSectionRow): NoteSection {
  return NoteSectionSchema.parse({
    id: row.id,
    noteId: row.note_id,
    headingBlockId: row.heading_block_id,
    title: row.title,
    level: row.level,
    position: row.position,
    summary: row.summary,
    blockCount: row.block_count,
    estimatedTokens: row.estimated_tokens,
  });
}

export function mapNoteSpaceMountRow(row: NoteSpaceMountRow): NoteSpaceMount {
  return NoteSpaceMountSchema.parse({
    noteId: row.note_id,
    spaceId: row.space_id,
    spaceCompartmentId: row.space_compartment_id,
    mountScope: row.mount_scope,
    blockId: row.block_id,
    mountedBy: row.mounted_by,
    mountedAtMs: row.mounted_at_ms,
  });
}

export function mapNoteWikiLinkRow(row: NoteWikiLinkRow): NoteWikiLink {
  return NoteWikiLinkSchema.parse({
    id: row.id,
    srcNoteId: row.src_note_id,
    srcBlockId: row.src_block_id,
    srcCompartmentId: row.src_compartment_id,
    rawTarget: row.raw_target,
    normalizedTarget: row.normalized_target,
    targetHeading: row.target_heading,
    displayAlias: row.display_alias,
    relationKind: row.relation_kind,
    dstNoteId: row.dst_note_id,
    dstCompartmentId: row.dst_compartment_id,
    resolved: row.resolved === 1,
    updatedAtMs: row.updated_at_ms,
  });
}

export function mapNoteDocument(
  row: NoteRow,
  blockRows: readonly NoteBlockRow[],
  sectionRows: readonly NoteSectionRow[],
  mountedSpaceIds?: readonly string[],
): NoteDocument {
  const aliases = row.aliases_json ? (JSON.parse(row.aliases_json) as string[]) : [];
  return NoteDocumentSchema.parse({
    id: row.id,
    spaceId: row.space_id,
    compartmentId: row.compartment_id,
    title: row.title,
    revision: row.revision,
    blocks: blockRows.map(mapNoteBlockRow),
    sections: sectionRows.map(mapNoteSectionRow),
    tags: JSON.parse(row.tags_json) as string[],
    ownershipMode: row.ownership_mode ?? "space_exclusive",
    pageKind: row.page_kind ?? "standard",
    dailyDate: row.daily_date ?? null,
    canonicalSlug: row.canonical_slug ?? null,
    aliases,
    wikiStatus: row.wiki_status ?? "active",
    ...(mountedSpaceIds !== undefined ? { mountedSpaceIds: [...mountedSpaceIds] } : {}),
    createdAtMs: row.created_at_ms,
    updatedAtMs: row.updated_at_ms,
  });
}
