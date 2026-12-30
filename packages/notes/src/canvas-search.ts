import type { DatabaseSync } from "node:sqlite";
import { CompartmentIdSchema } from "../../contracts/src/common.ts";
import {
  buildTokenLikeFilter,
  parseSearchQuery,
  quoteFtsTerm,
  scoreTextMatch,
} from "../../memory/src/index.ts";

export interface SearchCanvasesParams {
  query: string;
  spaceId?: string;
  allowedSpaceIds?: readonly string[];
  compartmentId?: string;
  excludedCompartmentIds?: readonly string[];
  limit?: number;
}

export interface CanvasSearchHit {
  canvasId: string;
  itemId: string;
  itemKind: "canvas" | "node" | "edge";
  spaceId: string;
  compartmentId: string;
  title: string;
  label: string;
  snippet: string;
  score: number;
  updatedAtMs: number;
  matchKind: "fts5" | "substring_fallback";
}

export interface PurgeCompartmentCanvasesResult {
  deletedCanvases: number;
  deletedCanvasNodes: number;
  deletedCanvasEdges: number;
  deletedCanvasFtsRows: number;
}

const CANVAS_FTS_LIKE_COLS = ["f.title", "f.label", "f.content"] as const;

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

/** Bilingual FTS5 trigram + 1–2 char LIKE fallback search over canvases, nodes, and edge labels. */
export function searchCanvasesInDb(db: DatabaseSync, params: SearchCanvasesParams): CanvasSearchHit[] {
  const parsed = parseSearchQuery(params.query);
  if (!parsed.raw) return [];
  const limit = Math.min(100, Math.max(1, Math.floor(params.limit ?? 20)));
  const fetchLimit = Math.min(250, Math.max(limit * 3, 30));

  const where: string[] = [];
  const sqlParams: Array<string | number> = [];

  if (params.spaceId !== undefined) {
    where.push(`c.space_id = ?`);
    sqlParams.push(params.spaceId);
  }
  if (params.allowedSpaceIds !== undefined) {
    if (params.allowedSpaceIds.length === 0) return [];
    const ph = params.allowedSpaceIds.map(() => "?").join(", ");
    where.push(`c.space_id IN (${ph})`);
    sqlParams.push(...params.allowedSpaceIds);
  }
  if (params.compartmentId !== undefined) {
    where.push(`c.compartment_id = ?`);
    sqlParams.push(params.compartmentId);
  }
  if (params.excludedCompartmentIds && params.excludedCompartmentIds.length > 0) {
    const ph = params.excludedCompartmentIds.map(() => "?").join(", ");
    where.push(`c.compartment_id NOT IN (${ph})`);
    sqlParams.push(...params.excludedCompartmentIds);
  }

  const extraWhere = where.length > 0 ? `AND ${where.join(" AND ")}` : "";
  const baseWhere = where.length > 0 ? `${where.join(" AND ")} AND` : "";
  const hitMap = new Map<string, CanvasSearchHit>();

  const addHit = (
    r: {
      canvas_id: string;
      item_id: string;
      item_kind: "canvas" | "node" | "edge";
      space_id: string;
      compartment_id: string;
      title: string;
      label: string;
      content: string;
      updated_at_ms: number;
    },
    matchKind: "fts5" | "substring_fallback",
    bm25Rank?: number,
  ) => {
    const key = `${r.canvas_id}:${r.item_kind}:${r.item_id}`;
    const score = scoreTextMatch({ title: `${r.title} ${r.label}`, body: r.content }, parsed, { bm25Rank });
    const prev = hitMap.get(key);
    if (!prev || score > prev.score || (prev.matchKind === "substring_fallback" && matchKind === "fts5")) {
      hitMap.set(key, {
        canvasId: r.canvas_id,
        itemId: r.item_id,
        itemKind: r.item_kind,
        spaceId: r.space_id,
        compartmentId: r.compartment_id,
        title: r.title,
        label: r.label,
        snippet: buildSnippet(r.content || r.label || r.title, parsed.raw),
        score,
        updatedAtMs: r.updated_at_ms,
        matchKind,
      });
    }
  };

  const runFts = (matchExpr: string, shortTokens?: readonly string[], shortMode: "AND" | "OR" = "AND") => {
    const like =
      shortTokens && shortTokens.length > 0 ? buildTokenLikeFilter(CANVAS_FTS_LIKE_COLS, shortTokens, shortMode) : null;
    const sql = `
      SELECT f.canvas_id, f.item_id, f.item_kind, f.space_id, f.compartment_id,
             f.title, f.label, f.content, c.updated_at_ms, bm25(canvas_fts) AS bm25_rank
      FROM canvas_fts f
      JOIN canvases c ON c.id = f.canvas_id
      WHERE canvas_fts MATCH ? ${extraWhere} ${like ? `AND ${like.clause}` : ""}
      ORDER BY bm25_rank ASC, c.updated_at_ms DESC
      LIMIT ?
    `;
    const rows = db.prepare(sql).all(matchExpr, ...sqlParams, ...(like?.params ?? []), fetchLimit) as unknown as Array<{
      canvas_id: string;
      item_id: string;
      item_kind: "canvas" | "node" | "edge";
      space_id: string;
      compartment_id: string;
      title: string;
      label: string;
      content: string;
      updated_at_ms: number;
      bm25_rank: number;
    }>;
    for (const r of rows) addHit(r, "fts5", r.bm25_rank);
  };

  const runTokenLike = (tokens: readonly string[], mode: "AND" | "OR") => {
    if (tokens.length === 0) return;
    const like = buildTokenLikeFilter(CANVAS_FTS_LIKE_COLS, tokens, mode);
    const sql = `
      SELECT f.canvas_id, f.item_id, f.item_kind, f.space_id, f.compartment_id,
             f.title, f.label, f.content, c.updated_at_ms
      FROM canvas_fts f
      JOIN canvases c ON c.id = f.canvas_id
      WHERE ${baseWhere} ${like.clause}
      ORDER BY c.updated_at_ms DESC
      LIMIT ?
    `;
    const rows = db.prepare(sql).all(...sqlParams, ...like.params, fetchLimit) as unknown as Array<{
      canvas_id: string;
      item_id: string;
      item_kind: "canvas" | "node" | "edge";
      space_id: string;
      compartment_id: string;
      title: string;
      label: string;
      content: string;
      updated_at_ms: number;
    }>;
    for (const r of rows) addHit(r, "substring_fallback");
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
    .sort((a, b) => b.score - a.score || b.updatedAtMs - a.updatedAtMs || a.canvasId.localeCompare(b.canvasId))
    .slice(0, limit);
}

/** Purges all canvases, nodes, edges, op logs, and FTS5 index entries for `compartmentId` inside an active tx. */
export function purgeCompartmentCanvasesInTx(db: DatabaseSync, compartmentId: string): PurgeCompartmentCanvasesResult {
  const validCompartment = CompartmentIdSchema.parse(compartmentId);

  db.prepare(
    `UPDATE canvas_nodes
     SET ref_note_id = NULL, ref_block_id = NULL
     WHERE ref_note_id IN (SELECT id FROM notes WHERE compartment_id = ?)`,
  ).run(validCompartment);

  db.prepare(
    `UPDATE canvas_nodes
     SET ref_space_id = NULL
     WHERE ref_space_id IN (
       SELECT DISTINCT space_id FROM canvases WHERE compartment_id = ?
       UNION
       SELECT DISTINCT space_id FROM notes WHERE compartment_id = ?
     )`,
  ).run(validCompartment, validCompartment);

  const ftsDel = db.prepare(`DELETE FROM canvas_fts WHERE compartment_id = ?`).run(validCompartment);
  db.prepare(`DELETE FROM canvas_op_log WHERE compartment_id = ?`).run(validCompartment);
  const edgeDel = db.prepare(`DELETE FROM canvas_edges WHERE compartment_id = ?`).run(validCompartment);
  const nodeDel = db.prepare(`DELETE FROM canvas_nodes WHERE compartment_id = ?`).run(validCompartment);
  const canvasDel = db.prepare(`DELETE FROM canvases WHERE compartment_id = ?`).run(validCompartment);
  db.exec(`INSERT INTO canvas_fts(canvas_fts) VALUES('optimize')`);

  return {
    deletedCanvases: Number(canvasDel.changes),
    deletedCanvasNodes: Number(nodeDel.changes),
    deletedCanvasEdges: Number(edgeDel.changes),
    deletedCanvasFtsRows: Number(ftsDel.changes),
  };
}
