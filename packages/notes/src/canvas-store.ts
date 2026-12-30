import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { CompartmentIdSchema, IdSchema, SpaceIdSchema } from "../../contracts/src/common.ts";
import { NoteBlockAuthorSchema, type NoteBlockAuthor } from "../../contracts/src/v03-cognition.ts";
import {
  CANVAS_MAX_EDGES,
  CANVAS_MAX_NODES,
  CanvasEdgeInputSchema,
  CanvasKindSchema,
  CanvasNodeInputSchema,
  type CanvasDocument,
  type CanvasEdgeInput,
  type CanvasKind,
  type CanvasNodeInput,
  type CanvasSummary,
  type JsonCanvas10File,
} from "../../contracts/src/v055-canvas.ts";
import { surfaceSpecToCleanMarkdown } from "../../contracts/src/v055-surface.ts";
import { runStrictWalTruncateAndVacuum } from "../../memory/src/index.ts";
import {
  canvasDocumentToJsonCanvas10,
  parseJsonCanvas10ForImport,
  type ImportJsonCanvasInput,
} from "./canvas-io.ts";
import {
  applyCanvasPatchCore,
  type ApplyCanvasPatchInput,
  type ApplyCanvasPatchResult,
} from "./canvas-patch.ts";
import {
  mapCanvasDocument,
  mapCanvasSummary,
  rebuildCanvasFtsInTx,
  type CanvasEdgeRow,
  type CanvasNodeRow,
  type CanvasRow,
} from "./canvas-schema.ts";
import {
  purgeCompartmentCanvasesInTx,
  searchCanvasesInDb,
  type CanvasSearchHit,
  type PurgeCompartmentCanvasesResult,
  type SearchCanvasesParams,
} from "./canvas-search.ts";
import { deleteCanvasPersonalSoftwareInTx } from "./surface-evolution.ts";
import { validateCanvasBlockRefsInDb } from "./transclusion.ts";
import { normalizeNoteTags } from "./edits.ts";
import { NoteBoundaryError, NoteNotFoundError, NoteValidationError } from "./types.ts";

export {
  purgeCompartmentCanvasesInTx,
  searchCanvasesInDb,
  type ApplyCanvasPatchInput,
  type ApplyCanvasPatchResult,
  type CanvasSearchHit,
  type PurgeCompartmentCanvasesResult,
  type SearchCanvasesParams,
};

export interface CreateCanvasInput {
  id?: string;
  spaceId: string;
  compartmentId: string;
  title: string;
  kind?: CanvasKind;
  tags?: readonly string[];
  nodes?: readonly CanvasNodeInput[];
  edges?: readonly CanvasEdgeInput[];
  author: NoteBlockAuthor;
  actorId: string;
  strictCompartmentId?: string | null;
  excludedCompartmentIds?: readonly string[];
  nowMs?: number;
}

export interface ListCanvasesOptions {
  spaceId?: string;
  compartmentId?: string;
  kind?: CanvasKind;
  excludedCompartmentIds?: readonly string[];
}

export interface DeleteCanvasResult {
  deleted: true;
  canvasId: string;
  spaceId: string;
  compartmentId: string;
  deletedNodes: number;
  deletedEdges: number;
}

function runWithTxOrSavepoint<T>(db: DatabaseSync, savepointName: string, fn: () => T): { result: T; inOuterTx: boolean } {
  const inOuterTx = db.isTransaction;
  if (inOuterTx) {
    db.exec(`SAVEPOINT ${savepointName}`);
    try {
      const result = fn();
      db.exec(`RELEASE SAVEPOINT ${savepointName}`);
      return { result, inOuterTx: true };
    } catch (err) {
      try {
        db.exec(`ROLLBACK TO SAVEPOINT ${savepointName}`);
        db.exec(`RELEASE SAVEPOINT ${savepointName}`);
      } catch {
        // preserve original error
      }
      throw err;
    }
  }
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return { result, inOuterTx: false };
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

function loadCanvasRows(
  db: DatabaseSync,
  canvasId: string,
  expectedSpaceId?: string,
): { row: CanvasRow; nodeRows: CanvasNodeRow[]; edgeRows: CanvasEdgeRow[] } | null {
  const row = db.prepare(`SELECT * FROM canvases WHERE id = ?`).get(canvasId) as CanvasRow | undefined;
  if (!row) return null;
  if (expectedSpaceId !== undefined && row.space_id !== expectedSpaceId) {
    throw new NoteBoundaryError(canvasId, expectedSpaceId, row.space_id);
  }
  const nodeRows = db
    .prepare(`SELECT * FROM canvas_nodes WHERE canvas_id = ? ORDER BY z_index ASC, id ASC`)
    .all(canvasId) as unknown as CanvasNodeRow[];
  const edgeRows = db
    .prepare(`SELECT * FROM canvas_edges WHERE canvas_id = ? ORDER BY id ASC`)
    .all(canvasId) as unknown as CanvasEdgeRow[];
  return { row, nodeRows, edgeRows };
}

function normalizeNodeRowFromInput(params: {
  canvasId: string;
  spaceId: string;
  compartmentId: string;
  node: CanvasNodeInput;
  zIndex: number;
  author: NoteBlockAuthor;
  actorId: string;
  nodeRevision: number;
  now: number;
}): CanvasNodeRow {
  const parsed = CanvasNodeInputSchema.parse(params.node);
  const silan = parsed.silan;
  if (silan?.refSpaceId !== undefined && silan.refSpaceId !== params.spaceId) {
    throw new NoteBoundaryError(parsed.id, params.spaceId, silan.refSpaceId);
  }
  if (silan?.surfaceSpec?.binding?.spaceId !== undefined && silan.surfaceSpec.binding.spaceId !== params.spaceId) {
    throw new NoteBoundaryError(parsed.id, params.spaceId, silan.surfaceSpec.binding.spaceId);
  }
  if (silan?.surfaceSpec?.provenance?.spaceId !== undefined && silan.surfaceSpec.provenance.spaceId !== params.spaceId) {
    throw new NoteBoundaryError(parsed.id, params.spaceId, silan.surfaceSpec.provenance.spaceId);
  }
  const textContent =
    parsed.type === "text"
      ? parsed.text.trim().length === 0 && silan?.surfaceSpec
        ? surfaceSpecToCleanMarkdown(silan.surfaceSpec)
        : parsed.text
      : null;

  return {
    id: parsed.id,
    canvas_id: params.canvasId,
    space_id: params.spaceId,
    compartment_id: params.compartmentId,
    type: parsed.type,
    x: parsed.x,
    y: parsed.y,
    width: parsed.width,
    height: parsed.height,
    z_index: params.zIndex,
    color: parsed.color ?? null,
    text_content: textContent,
    file_path: parsed.type === "file" ? parsed.file : null,
    subpath: parsed.type === "file" ? (parsed.subpath ?? null) : null,
    link_url: parsed.type === "link" ? parsed.url : null,
    group_label: parsed.type === "group" ? (parsed.label ?? null) : null,
    background: parsed.type === "group" ? (parsed.background ?? null) : null,
    background_style: parsed.type === "group" ? (parsed.backgroundStyle ?? null) : null,
    ref_note_id: silan?.refNoteId ?? null,
    ref_block_id: silan?.refBlockId ?? null,
    ref_surface_id: silan?.refSurfaceId ?? null,
    ref_space_id: silan?.refSpaceId ?? null,
    source_ref: silan?.sourceRef ?? null,
    surface_spec_json: silan?.surfaceSpec ? JSON.stringify(silan.surfaceSpec) : null,
    author: params.author,
    actor_id: params.actorId,
    node_revision: params.nodeRevision,
    updated_at_ms: params.now,
  };
}

function normalizeEdgeRowFromInput(params: {
  canvasId: string;
  spaceId: string;
  compartmentId: string;
  edge: CanvasEdgeInput;
  author: NoteBlockAuthor;
  actorId: string;
  edgeRevision: number;
  now: number;
}): CanvasEdgeRow {
  const parsed = CanvasEdgeInputSchema.parse(params.edge);
  return {
    id: parsed.id,
    canvas_id: params.canvasId,
    space_id: params.spaceId,
    compartment_id: params.compartmentId,
    from_node: parsed.fromNode,
    to_node: parsed.toNode,
    from_side: parsed.fromSide ?? null,
    to_side: parsed.toSide ?? null,
    from_end: parsed.fromEnd ?? null,
    to_end: parsed.toEnd ?? null,
    color: parsed.color ?? null,
    label: parsed.label ?? null,
    relation_kind: parsed.silan?.relationKind ?? null,
    author: params.author,
    actor_id: params.actorId,
    edge_revision: params.edgeRevision,
    updated_at_ms: params.now,
  };
}

function insertNodeRow(db: DatabaseSync, row: CanvasNodeRow): void {
  db.prepare(
    `INSERT INTO canvas_nodes(
       id, canvas_id, space_id, compartment_id, type, x, y, width, height, z_index, color,
       text_content, file_path, subpath, link_url, group_label, background, background_style,
       ref_note_id, ref_block_id, ref_surface_id, ref_space_id, source_ref, surface_spec_json,
       author, actor_id, node_revision, updated_at_ms
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    row.id,
    row.canvas_id,
    row.space_id,
    row.compartment_id,
    row.type,
    row.x,
    row.y,
    row.width,
    row.height,
    row.z_index,
    row.color,
    row.text_content,
    row.file_path,
    row.subpath,
    row.link_url,
    row.group_label,
    row.background,
    row.background_style,
    row.ref_note_id,
    row.ref_block_id,
    row.ref_surface_id,
    row.ref_space_id,
    row.source_ref,
    row.surface_spec_json,
    row.author,
    row.actor_id,
    row.node_revision,
    row.updated_at_ms,
  );
}

function insertEdgeRow(db: DatabaseSync, row: CanvasEdgeRow): void {
  db.prepare(
    `INSERT INTO canvas_edges(
       id, canvas_id, space_id, compartment_id, from_node, to_node,
       from_side, to_side, from_end, to_end, color, label, relation_kind,
       author, actor_id, edge_revision, updated_at_ms
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    row.id,
    row.canvas_id,
    row.space_id,
    row.compartment_id,
    row.from_node,
    row.to_node,
    row.from_side,
    row.to_side,
    row.from_end,
    row.to_end,
    row.color,
    row.label,
    row.relation_kind,
    row.author,
    row.actor_id,
    row.edge_revision,
    row.updated_at_ms,
  );
}

function appendOpLogInTx(
  db: DatabaseSync,
  entry: {
    canvasId: string;
    compartmentId: string;
    revision: number;
    itemKind: "node" | "edge" | "meta";
    itemId: string;
    opKind: "upsert" | "move" | "delete" | "update";
    now: number;
  },
): void {
  db.prepare(
    `INSERT INTO canvas_op_log(canvas_id, compartment_id, revision, item_kind, item_id, op_kind, created_at_ms)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(entry.canvasId, entry.compartmentId, entry.revision, entry.itemKind, entry.itemId, entry.opKind, entry.now);
}

export function createCanvasInDb(db: DatabaseSync, input: CreateCanvasInput, nowMs: () => number): CanvasDocument {
  const id = input.id ? IdSchema.parse(input.id) : `cnv_${crypto.randomUUID().slice(0, 12)}`;
  const spaceId = SpaceIdSchema.parse(input.spaceId);
  const compartmentId = CompartmentIdSchema.parse(input.compartmentId);
  const title = input.title.trim();
  if (!title) throw new NoteValidationError("Canvas title must be non-empty");
  const kind = input.kind ? CanvasKindSchema.parse(input.kind) : "freeform";
  const tags = normalizeNoteTags(input.tags);
  const author = NoteBlockAuthorSchema.parse(input.author);
  const actorId = IdSchema.parse(input.actorId);
  const now = input.nowMs ?? nowMs();

  const rawNodes = input.nodes ?? [];
  const rawEdges = input.edges ?? [];
  if (rawNodes.length > CANVAS_MAX_NODES) {
    throw new NoteValidationError(`Canvas node count ${rawNodes.length} exceeds max ${CANVAS_MAX_NODES}`);
  }
  if (rawEdges.length > CANVAS_MAX_EDGES) {
    throw new NoteValidationError(`Canvas edge count ${rawEdges.length} exceeds max ${CANVAS_MAX_EDGES}`);
  }

  const nodeIds = new Set<string>();
  const nodeRows: CanvasNodeRow[] = rawNodes.map((n, idx) => {
    const row = normalizeNodeRowFromInput({
      canvasId: id,
      spaceId,
      compartmentId,
      node: n,
      zIndex: idx,
      author,
      actorId,
      nodeRevision: 1,
      now,
    });
    if (nodeIds.has(row.id)) {
      throw new NoteValidationError(`Duplicate canvas node id '${row.id}'`);
    }
    nodeIds.add(row.id);
    return row;
  });

  const edgeIds = new Set<string>();
  const edgeRows: CanvasEdgeRow[] = rawEdges.map((e) => {
    const row = normalizeEdgeRowFromInput({
      canvasId: id,
      spaceId,
      compartmentId,
      edge: e,
      author,
      actorId,
      edgeRevision: 1,
      now,
    });
    if (edgeIds.has(row.id)) {
      throw new NoteValidationError(`Duplicate canvas edge id '${row.id}'`);
    }
    if (!nodeIds.has(row.from_node)) {
      throw new NoteValidationError(`Canvas edge '${row.id}' references missing fromNode '${row.from_node}'`);
    }
    if (!nodeIds.has(row.to_node)) {
      throw new NoteValidationError(`Canvas edge '${row.id}' references missing toNode '${row.to_node}'`);
    }
    edgeIds.add(row.id);
    return row;
  });

  const canvasRow: CanvasRow = {
    id,
    space_id: spaceId,
    compartment_id: compartmentId,
    title,
    kind,
    revision: 1,
    meta_revision: 1,
    tags_json: JSON.stringify(tags),
    created_at_ms: now,
    updated_at_ms: now,
  };

  const doc = mapCanvasDocument(canvasRow, nodeRows, edgeRows);

  runWithTxOrSavepoint(db, "silan_create_canvas", () => {
    const exists = db.prepare(`SELECT id FROM canvases WHERE id = ?`).get(id) as { id: string } | undefined;
    if (exists) {
      throw new NoteValidationError(`DuplicateCanvasId: canvas '${id}' already exists`);
    }
    validateCanvasBlockRefsInDb(db, {
      spaceId,
      strictCompartmentId: input.strictCompartmentId,
      excludedCompartmentIds: input.excludedCompartmentIds,
      nodes: rawNodes,
    });
    db.prepare(
      `INSERT INTO canvases(id, space_id, compartment_id, title, kind, revision, meta_revision, tags_json, created_at_ms, updated_at_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      canvasRow.id,
      canvasRow.space_id,
      canvasRow.compartment_id,
      canvasRow.title,
      canvasRow.kind,
      canvasRow.revision,
      canvasRow.meta_revision,
      canvasRow.tags_json,
      canvasRow.created_at_ms,
      canvasRow.updated_at_ms,
    );
    for (const nr of nodeRows) insertNodeRow(db, nr);
    for (const er of edgeRows) insertEdgeRow(db, er);
    rebuildCanvasFtsInTx(db, doc);
  });

  return doc;
}

export function getCanvasFromDb(
  db: DatabaseSync,
  canvasId: string,
  opts?: { spaceId?: string },
): CanvasDocument | null {
  const validId = IdSchema.parse(canvasId);
  const loaded = loadCanvasRows(db, validId, opts?.spaceId);
  if (!loaded) return null;
  return mapCanvasDocument(loaded.row, loaded.nodeRows, loaded.edgeRows);
}

export function listCanvasesFromDb(db: DatabaseSync, opts?: ListCanvasesOptions): CanvasSummary[] {
  const where: string[] = [];
  const params: Array<string | number> = [];

  if (opts?.spaceId !== undefined) {
    where.push(`c.space_id = ?`);
    params.push(opts.spaceId);
  }
  if (opts?.compartmentId !== undefined) {
    where.push(`c.compartment_id = ?`);
    params.push(opts.compartmentId);
  }
  if (opts?.kind !== undefined) {
    where.push(`c.kind = ?`);
    params.push(opts.kind);
  }
  if (opts?.excludedCompartmentIds && opts.excludedCompartmentIds.length > 0) {
    const ph = opts.excludedCompartmentIds.map(() => "?").join(", ");
    where.push(`c.compartment_id NOT IN (${ph})`);
    params.push(...opts.excludedCompartmentIds);
  }

  const whereClause = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
  const rows = db
    .prepare(
      `SELECT c.*,
              (SELECT COUNT(*) FROM canvas_nodes n WHERE n.canvas_id = c.id) AS node_count,
              (SELECT COUNT(*) FROM canvas_edges e WHERE e.canvas_id = c.id) AS edge_count
       FROM canvases c
       ${whereClause}
       ORDER BY c.updated_at_ms DESC, c.id ASC`,
    )
    .all(...params) as unknown as Array<CanvasRow & { node_count: number; edge_count: number }>;

  return rows.map((r) => mapCanvasSummary(r, Number(r.node_count), Number(r.edge_count)));
}

export function applyCanvasPatchInDb(
  db: DatabaseSync,
  canvasId: string,
  input: ApplyCanvasPatchInput,
  nowMs: () => number,
): ApplyCanvasPatchResult {
  return applyCanvasPatchCore(db, canvasId, input, nowMs, {
    runWithTxOrSavepoint,
    loadCanvasRows,
    normalizeNodeRowFromInput,
    normalizeEdgeRowFromInput,
    insertNodeRow,
    insertEdgeRow,
    appendOpLogInTx,
  });
}

/**
 * Hard-deletes a canvas, its nodes/edges/op-log, and optimizes `canvas_fts`.
 * Always enables `PRAGMA secure_delete = ON`. When invoked inside an existing outer transaction
 * (`db.isTransaction === true`), uses a `SAVEPOINT` and relies on the outer caller to run
 * `runStrictWalTruncateAndVacuum` after `COMMIT` for 0-byte physical erasure.
 */
export function deleteCanvasInDb(
  db: DatabaseSync,
  canvasId: string,
  spaceId?: string,
  opts?: { skipVacuum?: boolean },
): DeleteCanvasResult {
  const validCanvasId = IdSchema.parse(canvasId);
  const inOuterTx = db.isTransaction;
  db.exec("PRAGMA secure_delete = ON;");

  const { result } = runWithTxOrSavepoint(db, "silan_delete_canvas", () => {
    const row = db
      .prepare(`SELECT id, space_id, compartment_id FROM canvases WHERE id = ?`)
      .get(validCanvasId) as { id: string; space_id: string; compartment_id: string } | undefined;
    if (!row) throw new NoteNotFoundError(validCanvasId);
    if (spaceId !== undefined && row.space_id !== spaceId) {
      throw new NoteBoundaryError(validCanvasId, spaceId, row.space_id);
    }

    deleteCanvasPersonalSoftwareInTx(db, validCanvasId);
    db.prepare(`DELETE FROM canvas_fts WHERE canvas_id = ?`).run(validCanvasId);
    db.exec(`INSERT INTO canvas_fts(canvas_fts) VALUES('optimize')`);
    db.prepare(`DELETE FROM canvas_op_log WHERE canvas_id = ?`).run(validCanvasId);
    const edgeDel = db.prepare(`DELETE FROM canvas_edges WHERE canvas_id = ?`).run(validCanvasId);
    const nodeDel = db.prepare(`DELETE FROM canvas_nodes WHERE canvas_id = ?`).run(validCanvasId);
    db.prepare(`DELETE FROM canvases WHERE id = ?`).run(validCanvasId);

    return {
      deleted: true as const,
      canvasId: row.id,
      spaceId: row.space_id,
      compartmentId: row.compartment_id,
      deletedNodes: Number(nodeDel.changes),
      deletedEdges: Number(edgeDel.changes),
    };
  });

  if (!inOuterTx) {
    runStrictWalTruncateAndVacuum(db, `canvas:delete:${validCanvasId}`, { skipVacuum: opts?.skipVacuum });
  }
  return result;
}

export function exportJsonCanvas10FromDb(
  db: DatabaseSync,
  canvasId: string,
  opts?: { spaceId?: string },
): JsonCanvas10File {
  const doc = getCanvasFromDb(db, canvasId, opts);
  if (!doc) throw new NoteNotFoundError(canvasId);
  return canvasDocumentToJsonCanvas10(doc);
}

export function importJsonCanvas10InDb(
  db: DatabaseSync,
  input: ImportJsonCanvasInput,
  nowMs: () => number,
): CanvasDocument {
  const draft = parseJsonCanvas10ForImport(input);
  return createCanvasInDb(db, draft, nowMs);
}
