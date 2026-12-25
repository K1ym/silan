import type { DatabaseSync } from "node:sqlite";
import { CompartmentIdSchema } from "../../contracts/src/common.ts";
import {
  buildTokenLikeFilter,
  deleteNoteEmbeddingsInTx,
  parseSearchQuery,
  quoteFtsTerm,
  runStrictWalTruncateAndVacuum,
  scoreTextMatch,
} from "../../memory/src/index.ts";
import { purgeCompartmentCanvasesInTx } from "./canvas-store.ts";
import { extractBlockIndexText } from "./markdown.ts";
import { writeNoteProjectionInTx } from "./mounts.ts";
import { mapNoteBlockRow, type NoteBlockRow, type NoteRow } from "./schema.ts";
import type {
  NoteBlockKind,
  NoteSearchHit,
  PurgeCompartmentNotesResult,
  SearchNotesParams,
} from "./types.ts";

function buildSnippet(content: string, query: string): string {
  const collapsed = content.replace(/\s+/g, " ").trim();
  if (!collapsed) return "";
  const lower = collapsed.toLowerCase();
  const tokens = parseSearchQuery(query).allTokens.map((t) => t.toLowerCase());
  let hitIdx = -1;
  for (const tok of tokens) {
    const idx = lower.indexOf(tok);
    if (idx !== -1 && (hitIdx === -1 || idx < hitIdx)) hitIdx = idx;
  }
  const start = hitIdx === -1 ? 0 : Math.max(0, hitIdx - 48);
  const end = Math.min(collapsed.length, start + 220);
  return `${start > 0 ? "…" : ""}${collapsed.slice(start, end)}${end < collapsed.length ? "…" : ""}`;
}

const NOTE_FTS_LIKE_COLS = ["f.title", "f.section_title", "f.content"] as const;
const NOTE_JOIN_LIKE_COLS = ["n.title", "COALESCE(s.title, '')", "COALESCE(b.content, '')"] as const;

export function searchNotesInDb(db: DatabaseSync, params: SearchNotesParams): NoteSearchHit[] {
  const parsed = parseSearchQuery(params.query);
  if (!parsed.raw) return [];
  const limit = Math.min(100, Math.max(1, Math.floor(params.limit ?? 20)));
  const fetchLimit = Math.min(250, Math.max(limit * 3, 30));

  const where: string[] = [];
  const sqlParams: Array<string | number> = [];

  if (params.spaceId !== undefined) {
    where.push(
      `(n.space_id = ? OR (n.ownership_mode = 'personal_mountable' AND EXISTS (SELECT 1 FROM note_space_mounts m WHERE m.note_id = n.id AND m.space_id = ?)))`,
    );
    sqlParams.push(params.spaceId, params.spaceId);
  }
  if (params.allowedSpaceIds !== undefined) {
    if (params.allowedSpaceIds.length === 0) return [];
    const ph = params.allowedSpaceIds.map(() => "?").join(", ");
    where.push(
      `(n.space_id IN (${ph}) OR (n.ownership_mode = 'personal_mountable' AND EXISTS (SELECT 1 FROM note_space_mounts m WHERE m.note_id = n.id AND m.space_id IN (${ph}))))`,
    );
    sqlParams.push(...params.allowedSpaceIds, ...params.allowedSpaceIds);
  }
  if (params.compartmentId !== undefined) {
    where.push(`n.compartment_id = ?`);
    sqlParams.push(params.compartmentId);
  }
  if (params.excludedCompartmentIds && params.excludedCompartmentIds.length > 0) {
    const ph = params.excludedCompartmentIds.map(() => "?").join(", ");
    where.push(`n.compartment_id NOT IN (${ph})`);
    sqlParams.push(...params.excludedCompartmentIds);
  }

  const extraWhere = where.length > 0 ? `AND ${where.join(" AND ")}` : "";
  const baseWhere = where.length > 0 ? `${where.join(" AND ")} AND` : "";
  const hitMap = new Map<string, NoteSearchHit>();

  const addHit = (
    r: {
      note_id: string;
      block_id: string;
      section_id: string | null;
      space_id: string;
      compartment_id: string;
      title: string;
      section_title: string;
      content: string;
      updated_at_ms: number;
    },
    matchKind: "fts5" | "substring_fallback",
    bm25Rank?: number,
  ) => {
    const key = `${r.note_id}:${r.block_id}`;
    const score = scoreTextMatch({ title: `${r.title} ${r.section_title}`, body: r.content }, parsed, { bm25Rank });
    const prev = hitMap.get(key);
    if (!prev || score > prev.score || (prev.matchKind === "substring_fallback" && matchKind === "fts5")) {
      hitMap.set(key, {
        noteId: r.note_id,
        blockId: r.block_id,
        sectionId: r.section_id || null,
        spaceId: r.space_id,
        compartmentId: r.compartment_id,
        title: r.title,
        sectionTitle: r.section_title,
        snippet: buildSnippet(r.content || r.title, parsed.raw),
        score,
        updatedAtMs: r.updated_at_ms,
        matchKind,
      });
    }
  };

  const runFts = (matchExpr: string, shortTokens?: readonly string[], shortMode: "AND" | "OR" = "AND") => {
    const like = shortTokens && shortTokens.length > 0 ? buildTokenLikeFilter(NOTE_FTS_LIKE_COLS, shortTokens, shortMode) : null;
    const sql = `
      SELECT f.note_id, f.block_id, f.section_id, f.space_id, f.compartment_id,
             f.title, f.section_title, f.content, n.updated_at_ms, bm25(note_fts) AS bm25_rank
      FROM note_fts f
      JOIN notes n ON n.id = f.note_id
      WHERE note_fts MATCH ? ${extraWhere} ${like ? `AND ${like.clause}` : ""}
      ORDER BY bm25_rank ASC, n.updated_at_ms DESC
      LIMIT ?
    `;
    const rows = db.prepare(sql).all(matchExpr, ...sqlParams, ...(like?.params ?? []), fetchLimit) as unknown as Array<{
      note_id: string;
      block_id: string;
      section_id: string;
      space_id: string;
      compartment_id: string;
      title: string;
      section_title: string;
      content: string;
      updated_at_ms: number;
      bm25_rank: number;
    }>;
    for (const r of rows) addHit(r, "fts5", r.bm25_rank);
  };

  const runTokenLike = (tokens: readonly string[], mode: "AND" | "OR") => {
    if (tokens.length === 0) return;
    const like = buildTokenLikeFilter(NOTE_JOIN_LIKE_COLS, tokens, mode);
    const sql = `
      SELECT n.id AS note_id, COALESCE(b.id, '') AS block_id, b.section_id, n.space_id, n.compartment_id,
             n.title, COALESCE(s.title, n.title) AS section_title, b.kind AS block_kind,
             COALESCE(b.content, '') AS content, n.updated_at_ms
      FROM notes n
      LEFT JOIN note_blocks b ON b.note_id = n.id
      LEFT JOIN note_sections s ON s.note_id = n.id AND s.id = b.section_id
      WHERE ${baseWhere} ${like.clause}
      ORDER BY n.updated_at_ms DESC, COALESCE(b.position, 0) ASC
      LIMIT ?
    `;
    const rows = db.prepare(sql).all(...sqlParams, ...like.params, fetchLimit) as unknown as Array<{
      note_id: string;
      block_id: string;
      section_id: string | null;
      space_id: string;
      compartment_id: string;
      title: string;
      section_title: string;
      block_kind: NoteBlockKind | null;
      content: string;
      updated_at_ms: number;
    }>;
    for (const r of rows) {
      const content = r.block_kind ? extractBlockIndexText(r.block_kind, r.content) : r.content;
      addHit({ ...r, content }, "substring_fallback");
    }
  };

  if (parsed.longTokens.length > 0) {
    const andExpr = parsed.longTokens.map(quoteFtsTerm).join(" ");
    runFts(andExpr, parsed.shortTokens, "AND");
    if (hitMap.size < limit && parsed.longTokens.length > 1) runFts(parsed.longTokens.map(quoteFtsTerm).join(" OR "));
    else if (hitMap.size < limit && parsed.shortTokens.length > 0) runFts(andExpr);
    if (hitMap.size < limit && parsed.cjkTrigrams.length > 0) runFts(parsed.cjkTrigrams.map(quoteFtsTerm).join(" OR "));
    if (hitMap.size < limit && parsed.shortTokens.length > 0) {
      runTokenLike(parsed.shortTokens, "AND");
      if (hitMap.size < limit && parsed.shortTokens.length > 1) runTokenLike(parsed.shortTokens, "OR");
    }
    if (hitMap.size === 0 && parsed.cjkBigrams.length > 0) runTokenLike(parsed.cjkBigrams, "OR");
  } else if (parsed.shortTokens.length > 0) {
    runTokenLike(parsed.shortTokens, "AND");
    if (hitMap.size < limit && parsed.shortTokens.length > 1) runTokenLike(parsed.shortTokens, "OR");
  }

  return [...hitMap.values()]
    .sort((a, b) => b.score - a.score || b.updatedAtMs - a.updatedAtMs || a.noteId.localeCompare(b.noteId))
    .slice(0, limit);
}

function rebuildSurvivingNoteAfterStripInTx(db: DatabaseSync, noteId: string, nowMs: number): boolean {
  const row = db.prepare(`SELECT * FROM notes WHERE id = ?`).get(noteId) as NoteRow | undefined;
  if (!row) return false;

  const remainingRows = db
    .prepare(`SELECT * FROM note_blocks WHERE note_id = ? ORDER BY position ASC`)
    .all(noteId) as unknown as NoteBlockRow[];
  // R1-B4: When an AI-compiled Personal Wiki page (`page_kind = 'wiki'`) loses all blocks on compartment
  // shred (zero human blocks retained), hard-delete its metadata/FTS/links/mounts/embeddings for 0-byte Forget.
  if (remainingRows.length === 0 && row.page_kind === "wiki") {
    db.prepare(`DELETE FROM note_fts WHERE note_id = ?`).run(row.id);
    db.prepare(`DELETE FROM note_sections WHERE note_id = ?`).run(row.id);
    db.prepare(`DELETE FROM note_space_mounts WHERE note_id = ?`).run(row.id);
    db.prepare(`DELETE FROM note_wiki_links WHERE src_note_id = ? OR dst_note_id = ?`).run(row.id, row.id);
    db.prepare(`DELETE FROM note_block_source_compartments WHERE note_id = ?`).run(row.id);
    if (db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'memory_embeddings'`).get()) {
      deleteNoteEmbeddingsInTx(db, [row.id]);
    }
    db.prepare(`DELETE FROM notes WHERE id = ?`).run(row.id);
    return true;
  }

  const nextUpdatedAt = Math.max(row.updated_at_ms, nowMs);
  db.prepare(`UPDATE notes SET revision = ?, updated_at_ms = ? WHERE id = ?`).run(row.revision + 1, nextUpdatedAt, row.id);

  writeNoteProjectionInTx(db, {
    noteId: row.id,
    spaceId: row.space_id,
    compartmentId: row.compartment_id,
    title: row.title,
    ownershipMode: row.ownership_mode ?? "space_exclusive",
    canonicalSlug: row.canonical_slug ?? null,
    aliases: row.aliases_json ? (JSON.parse(row.aliases_json) as string[]) : [],
    blocks: remainingRows.map(mapNoteBlockRow),
    updatedAtMs: nextUpdatedAt,
    clearExisting: true,
  });
  return false;
}

/**
 * Selective compartment forget:
 * 1. Hard-deletes exclusive/snapshot notes owned by `compartmentId`.
 * 2. Unbinds cross-space mounts targeting `space_compartment_id = compartmentId`.
 * 3. Strips ONLY non-user (`author != 'user'`) compiled blocks sourced from `compartmentId` on surviving notes,
 *    re-deriving sections/FTS/wiki-links and returning `strippedNoteIds` for vector cleanup.
 * 4. Deletes all `note_wiki_links` touching `compartmentId` (zero title shadows).
 * 5. Optimizes FTS5 and runs strict WAL TRUNCATE + VACUUM outside an existing tx.
 */
export function purgeCompartmentNotes(
  db: DatabaseSync,
  compartmentId: string,
  opts?: { inExistingTx?: boolean; skipVacuum?: boolean },
): PurgeCompartmentNotesResult {
  const validCompartment = CompartmentIdSchema.parse(compartmentId);

  const execDelete = (): PurgeCompartmentNotesResult => {
    const nowMs = Date.now();
    const canvasPurge = purgeCompartmentCanvasesInTx(db, validCompartment);
    let deletedWikiLinks = Number(
      db.prepare(`DELETE FROM note_wiki_links WHERE src_compartment_id = ? OR dst_compartment_id = ?`).run(validCompartment, validCompartment).changes,
    );

    const ownedNoteIds = (
      db.prepare(`SELECT id FROM notes WHERE compartment_id = ?`).all(validCompartment) as Array<{ id: string }>
    ).map((r) => r.id);
    const ftsDel = db.prepare(`DELETE FROM note_fts WHERE compartment_id = ?`).run(validCompartment);
    const blockDel = db.prepare(`DELETE FROM note_blocks WHERE compartment_id = ?`).run(validCompartment);
    const sectionDel = db.prepare(`DELETE FROM note_sections WHERE compartment_id = ?`).run(validCompartment);
    db.prepare(`DELETE FROM note_space_mounts WHERE note_id IN (SELECT id FROM notes WHERE compartment_id = ?)`).run(validCompartment);
    db.prepare(`DELETE FROM note_block_source_compartments WHERE note_id IN (SELECT id FROM notes WHERE compartment_id = ?)`).run(validCompartment);
    const noteDel = db.prepare(`DELETE FROM notes WHERE compartment_id = ?`).run(validCompartment);

    const mountDel = db.prepare(`DELETE FROM note_space_mounts WHERE space_compartment_id = ?`).run(validCompartment);

    const tainted = db
      .prepare(`SELECT DISTINCT note_id, block_id FROM note_block_source_compartments WHERE source_compartment_id = ?`)
      .all(validCompartment) as unknown as Array<{ note_id: string; block_id: string }>;
    const stripBlockStmt = db.prepare(`DELETE FROM note_blocks WHERE note_id = ? AND id = ? AND author != 'user'`);
    const affectedNoteIds = new Set<string>();
    let strippedCompiledBlocks = 0;

    for (const row of tainted) {
      const count = Number(stripBlockStmt.run(row.note_id, row.block_id).changes);
      if (count > 0) {
        strippedCompiledBlocks += count;
        affectedNoteIds.add(row.note_id);
      }
    }
    db.prepare(`DELETE FROM note_block_source_compartments WHERE source_compartment_id = ?`).run(validCompartment);

    const strippedNoteIds = [...affectedNoteIds].sort();
    let deletedEmptyWikiNotes = 0;
    for (const noteId of strippedNoteIds) {
      if (rebuildSurvivingNoteAfterStripInTx(db, noteId, nowMs)) {
        deletedEmptyWikiNotes += 1;
      }
    }

    const noteIdsForEmbeddings = [...new Set([...ownedNoteIds, ...strippedNoteIds])];
    if (
      noteIdsForEmbeddings.length > 0 &&
      db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'memory_embeddings'`).get()
    ) {
      deleteNoteEmbeddingsInTx(db, noteIdsForEmbeddings);
    }

    deletedWikiLinks += Number(
      db.prepare(`DELETE FROM note_wiki_links WHERE src_compartment_id = ? OR dst_compartment_id = ?`).run(validCompartment, validCompartment).changes,
    );
    db.exec(`INSERT INTO note_fts(note_fts) VALUES('optimize')`);

    return {
      compartmentId: validCompartment,
      deletedNotes: Number(noteDel.changes) + deletedEmptyWikiNotes,
      deletedBlocks: Number(blockDel.changes),
      deletedSections: Number(sectionDel.changes),
      deletedFtsRows: Number(ftsDel.changes),
      unboundMounts: Number(mountDel.changes),
      strippedCompiledBlocks,
      deletedWikiLinks,
      strippedNoteIds,
      deletedCanvases: canvasPurge.deletedCanvases,
      deletedCanvasNodes: canvasPurge.deletedCanvasNodes,
      deletedCanvasEdges: canvasPurge.deletedCanvasEdges,
      deletedCanvasFtsRows: canvasPurge.deletedCanvasFtsRows,
    };
  };

  if (opts?.inExistingTx) return execDelete();

  db.exec("PRAGMA secure_delete = ON;");
  let result: PurgeCompartmentNotesResult;
  db.exec("BEGIN IMMEDIATE");
  try {
    result = execDelete();
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }

  runStrictWalTruncateAndVacuum(db, `notes:${validCompartment}`, { skipVacuum: opts?.skipVacuum });
  return result;
}
