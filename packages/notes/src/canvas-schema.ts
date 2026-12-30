import type { DatabaseSync } from "node:sqlite";
import {
  CanvasDocumentSchema,
  CanvasEdgeSchema,
  CanvasNodeSchema,
  CanvasSummarySchema,
  type CanvasBackgroundStyle,
  type CanvasDocument,
  type CanvasEdge,
  type CanvasEnd,
  type CanvasKind,
  type CanvasNode,
  type CanvasSide,
  type CanvasSummary,
} from "../../contracts/src/v055-canvas.ts";
import { SurfaceSpecV1Schema, surfaceSpecToCleanMarkdown, type SurfaceSpecV1 } from "../../contracts/src/v055-surface.ts";
import type { NoteBlockAuthor } from "../../contracts/src/v03-cognition.ts";
import { ftsTableNeedsTrigramUpgrade, runFtsMigrationInSavepoint } from "../../memory/src/index.ts";

export interface CanvasRow {
  id: string;
  space_id: string;
  compartment_id: string;
  title: string;
  kind: CanvasKind;
  revision: number;
  meta_revision: number;
  tags_json: string;
  created_at_ms: number;
  updated_at_ms: number;
}

export interface CanvasNodeRow {
  id: string;
  canvas_id: string;
  space_id: string;
  compartment_id: string;
  type: "text" | "file" | "link" | "group";
  x: number;
  y: number;
  width: number;
  height: number;
  z_index: number;
  color: string | null;
  text_content: string | null;
  file_path: string | null;
  subpath: string | null;
  link_url: string | null;
  group_label: string | null;
  background: string | null;
  background_style: CanvasBackgroundStyle | null;
  ref_note_id: string | null;
  ref_block_id: string | null;
  ref_surface_id: string | null;
  ref_space_id: string | null;
  source_ref: string | null;
  surface_spec_json: string | null;
  author: NoteBlockAuthor;
  actor_id: string;
  node_revision: number;
  updated_at_ms: number;
}

export interface CanvasEdgeRow {
  id: string;
  canvas_id: string;
  space_id: string;
  compartment_id: string;
  from_node: string;
  to_node: string;
  from_side: CanvasSide | null;
  to_side: CanvasSide | null;
  from_end: CanvasEnd | null;
  to_end: CanvasEnd | null;
  color: string | null;
  label: string | null;
  relation_kind: string | null;
  author: NoteBlockAuthor;
  actor_id: string;
  edge_revision: number;
  updated_at_ms: number;
}

export interface CanvasOpLogRow {
  seq: number;
  canvas_id: string;
  compartment_id: string;
  revision: number;
  item_kind: "node" | "edge" | "meta";
  item_id: string;
  op_kind: "upsert" | "move" | "delete" | "update";
  created_at_ms: number;
}

function createCanvasFtsTable(db: DatabaseSync): void {
  db.exec(`
    CREATE VIRTUAL TABLE IF NOT EXISTS canvas_fts USING fts5(
      canvas_id UNINDEXED,
      item_id UNINDEXED,
      item_kind UNINDEXED,
      space_id UNINDEXED,
      compartment_id UNINDEXED,
      title,
      label,
      content,
      tokenize = 'trigram'
    );
  `);
}

export function initCanvasSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS canvases (
      id TEXT PRIMARY KEY,
      space_id TEXT NOT NULL,
      compartment_id TEXT NOT NULL,
      title TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'freeform' CHECK(kind IN ('freeform', 'mindmap', 'evidence_board', 'comparison')),
      revision INTEGER NOT NULL CHECK(revision >= 1),
      meta_revision INTEGER NOT NULL DEFAULT 1 CHECK(meta_revision >= 1),
      tags_json TEXT NOT NULL DEFAULT '[]',
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_canvases_space ON canvases(space_id, updated_at_ms DESC);
    CREATE INDEX IF NOT EXISTS idx_canvases_compartment ON canvases(compartment_id);

    CREATE TABLE IF NOT EXISTS canvas_nodes (
      id TEXT NOT NULL,
      canvas_id TEXT NOT NULL REFERENCES canvases(id) ON DELETE CASCADE,
      space_id TEXT NOT NULL,
      compartment_id TEXT NOT NULL,
      type TEXT NOT NULL CHECK(type IN ('text', 'file', 'link', 'group')),
      x REAL NOT NULL,
      y REAL NOT NULL,
      width REAL NOT NULL CHECK(width > 0),
      height REAL NOT NULL CHECK(height > 0),
      z_index INTEGER NOT NULL DEFAULT 0,
      color TEXT,
      text_content TEXT,
      file_path TEXT,
      subpath TEXT,
      link_url TEXT,
      group_label TEXT,
      background TEXT,
      background_style TEXT CHECK(background_style IS NULL OR background_style IN ('cover', 'ratio', 'repeat')),
      ref_note_id TEXT,
      ref_block_id TEXT,
      ref_surface_id TEXT,
      ref_space_id TEXT,
      source_ref TEXT,
      surface_spec_json TEXT,
      author TEXT NOT NULL CHECK(author IN ('user', 'silan', 'persona')),
      actor_id TEXT NOT NULL,
      node_revision INTEGER NOT NULL CHECK(node_revision >= 1),
      updated_at_ms INTEGER NOT NULL,
      PRIMARY KEY (canvas_id, id)
    );
    CREATE INDEX IF NOT EXISTS idx_canvas_nodes_canvas_z ON canvas_nodes(canvas_id, z_index ASC, id ASC);
    CREATE INDEX IF NOT EXISTS idx_canvas_nodes_compartment ON canvas_nodes(compartment_id);
    CREATE INDEX IF NOT EXISTS idx_canvas_nodes_ref_note ON canvas_nodes(ref_note_id);

    CREATE TABLE IF NOT EXISTS canvas_edges (
      id TEXT NOT NULL,
      canvas_id TEXT NOT NULL REFERENCES canvases(id) ON DELETE CASCADE,
      space_id TEXT NOT NULL,
      compartment_id TEXT NOT NULL,
      from_node TEXT NOT NULL,
      to_node TEXT NOT NULL,
      from_side TEXT CHECK(from_side IS NULL OR from_side IN ('top', 'right', 'bottom', 'left')),
      to_side TEXT CHECK(to_side IS NULL OR to_side IN ('top', 'right', 'bottom', 'left')),
      from_end TEXT CHECK(from_end IS NULL OR from_end IN ('none', 'arrow')),
      to_end TEXT CHECK(to_end IS NULL OR to_end IN ('none', 'arrow')),
      color TEXT,
      label TEXT,
      relation_kind TEXT,
      author TEXT NOT NULL CHECK(author IN ('user', 'silan', 'persona')),
      actor_id TEXT NOT NULL,
      edge_revision INTEGER NOT NULL CHECK(edge_revision >= 1),
      updated_at_ms INTEGER NOT NULL,
      PRIMARY KEY (canvas_id, id)
    );
    CREATE INDEX IF NOT EXISTS idx_canvas_edges_canvas ON canvas_edges(canvas_id, id ASC);
    CREATE INDEX IF NOT EXISTS idx_canvas_edges_compartment ON canvas_edges(compartment_id);
    CREATE INDEX IF NOT EXISTS idx_canvas_edges_nodes ON canvas_edges(canvas_id, from_node, to_node);

    CREATE TABLE IF NOT EXISTS canvas_op_log (
      seq INTEGER PRIMARY KEY,
      canvas_id TEXT NOT NULL REFERENCES canvases(id) ON DELETE CASCADE,
      compartment_id TEXT NOT NULL,
      revision INTEGER NOT NULL CHECK(revision >= 1),
      item_kind TEXT NOT NULL CHECK(item_kind IN ('node', 'edge', 'meta')),
      item_id TEXT NOT NULL,
      op_kind TEXT NOT NULL CHECK(op_kind IN ('upsert', 'move', 'delete', 'update')),
      created_at_ms INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_canvas_op_log_canvas_rev ON canvas_op_log(canvas_id, revision ASC);
    CREATE INDEX IF NOT EXISTS idx_canvas_op_log_compartment ON canvas_op_log(compartment_id);
  `);

  ensureCanvasV059Columns(db);
  ensureCanvasFtsTrigram(db);
}

function ensureCanvasV059Columns(db: DatabaseSync): void {
  const cols = db.prepare(`PRAGMA table_info(canvas_nodes)`).all() as unknown as Array<{ name: string }>;
  if (!cols.some((c) => c.name === "ref_block_id")) {
    db.exec(`ALTER TABLE canvas_nodes ADD COLUMN ref_block_id TEXT`);
  }
  db.exec(`CREATE INDEX IF NOT EXISTS idx_canvas_nodes_ref_note_block ON canvas_nodes(ref_note_id, ref_block_id);`);
}

function ensureCanvasFtsTrigram(db: DatabaseSync): void {
  const status = ftsTableNeedsTrigramUpgrade(db, "canvas_fts");
  if (!status.exists) {
    createCanvasFtsTable(db);
    return;
  }
  if (!status.needsUpgrade) return;

  runFtsMigrationInSavepoint(db, "sp_upgrade_canvas_fts_trigram", () => {
    db.exec(`DROP TABLE canvas_fts`);
    createCanvasFtsTable(db);
    const canvasRows = db.prepare(`SELECT * FROM canvases`).all() as unknown as CanvasRow[];
    for (const row of canvasRows) {
      const nodeRows = db
        .prepare(`SELECT * FROM canvas_nodes WHERE canvas_id = ? ORDER BY z_index ASC, id ASC`)
        .all(row.id) as unknown as CanvasNodeRow[];
      const edgeRows = db
        .prepare(`SELECT * FROM canvas_edges WHERE canvas_id = ? ORDER BY id ASC`)
        .all(row.id) as unknown as CanvasEdgeRow[];
      const doc = mapCanvasDocument(row, nodeRows, edgeRows);
      rebuildCanvasFtsInTx(db, doc);
    }
  });
}

export function mapCanvasNodeRow(row: CanvasNodeRow): CanvasNode {
  let surfaceSpec: SurfaceSpecV1 | undefined;
  if (row.surface_spec_json) {
    surfaceSpec = SurfaceSpecV1Schema.parse(JSON.parse(row.surface_spec_json));
  }
  const silan = {
    author: row.author,
    actorId: row.actor_id,
    nodeRevision: row.node_revision,
    ...(row.ref_note_id ? { refNoteId: row.ref_note_id } : {}),
    ...(row.ref_block_id && row.ref_note_id ? { refBlockId: row.ref_block_id } : {}),
    ...(row.ref_surface_id ? { refSurfaceId: row.ref_surface_id } : {}),
    ...(row.ref_space_id ? { refSpaceId: row.ref_space_id } : {}),
    ...(row.source_ref ? { sourceRef: row.source_ref } : {}),
    ...(surfaceSpec ? { surfaceSpec } : {}),
  };

  const base = {
    id: row.id,
    x: row.x,
    y: row.y,
    width: row.width,
    height: row.height,
    ...(row.color !== null ? { color: row.color } : {}),
    silan,
  };

  switch (row.type) {
    case "text":
      return CanvasNodeSchema.parse({ ...base, type: "text", text: row.text_content ?? "" });
    case "file":
      return CanvasNodeSchema.parse({
        ...base,
        type: "file",
        file: row.file_path ?? "",
        ...(row.subpath !== null ? { subpath: row.subpath } : {}),
      });
    case "link":
      return CanvasNodeSchema.parse({ ...base, type: "link", url: row.link_url ?? "" });
    case "group":
      return CanvasNodeSchema.parse({
        ...base,
        type: "group",
        ...(row.group_label !== null ? { label: row.group_label } : {}),
        ...(row.background !== null ? { background: row.background } : {}),
        ...(row.background_style !== null ? { backgroundStyle: row.background_style } : {}),
      });
  }
}

export function mapCanvasEdgeRow(row: CanvasEdgeRow): CanvasEdge {
  const silan = {
    author: row.author,
    actorId: row.actor_id,
    edgeRevision: row.edge_revision,
    ...(row.relation_kind ? { relationKind: row.relation_kind } : {}),
  };
  return CanvasEdgeSchema.parse({
    id: row.id,
    fromNode: row.from_node,
    toNode: row.to_node,
    ...(row.from_side !== null ? { fromSide: row.from_side } : {}),
    ...(row.to_side !== null ? { toSide: row.to_side } : {}),
    ...(row.from_end !== null ? { fromEnd: row.from_end } : {}),
    ...(row.to_end !== null ? { toEnd: row.to_end } : {}),
    ...(row.color !== null ? { color: row.color } : {}),
    ...(row.label !== null ? { label: row.label } : {}),
    silan,
  });
}

export function mapCanvasDocument(
  row: CanvasRow,
  nodeRows: readonly CanvasNodeRow[],
  edgeRows: readonly CanvasEdgeRow[],
): CanvasDocument {
  return CanvasDocumentSchema.parse({
    id: row.id,
    spaceId: row.space_id,
    compartmentId: row.compartment_id,
    title: row.title,
    kind: row.kind,
    revision: row.revision,
    tags: JSON.parse(row.tags_json) as string[],
    nodes: nodeRows.map(mapCanvasNodeRow),
    edges: edgeRows.map(mapCanvasEdgeRow),
    createdAtMs: row.created_at_ms,
    updatedAtMs: row.updated_at_ms,
  });
}

export function mapCanvasSummary(row: CanvasRow, nodeCount: number, edgeCount: number): CanvasSummary {
  return CanvasSummarySchema.parse({
    id: row.id,
    spaceId: row.space_id,
    compartmentId: row.compartment_id,
    title: row.title,
    kind: row.kind,
    revision: row.revision,
    tags: JSON.parse(row.tags_json) as string[],
    nodeCount,
    edgeCount,
    createdAtMs: row.created_at_ms,
    updatedAtMs: row.updated_at_ms,
  });
}

export function extractCanvasNodeIndexFields(node: CanvasNode): { label: string; content: string } {
  const surfaceMd = node.silan?.surfaceSpec ? surfaceSpecToCleanMarkdown(node.silan.surfaceSpec) : "";
  switch (node.type) {
    case "text": {
      const label = node.silan?.surfaceSpec?.title ?? "";
      const content =
        surfaceMd && node.text.trim() !== surfaceMd.trim()
          ? [surfaceMd, node.text].filter((s) => s.trim().length > 0).join("\n")
          : surfaceMd || node.text;
      return { label, content };
    }
    case "file":
      return {
        label: node.file,
        content: [node.file, node.subpath ?? "", surfaceMd].filter(Boolean).join(" "),
      };
    case "link":
      return {
        label: node.url,
        content: [node.url, surfaceMd].filter(Boolean).join(" "),
      };
    case "group":
      return {
        label: node.label ?? "",
        content: [node.label ?? "", surfaceMd].filter(Boolean).join(" "),
      };
  }
}

export function rebuildCanvasFtsInTx(db: DatabaseSync, canvas: CanvasDocument): void {
  db.prepare(`DELETE FROM canvas_fts WHERE canvas_id = ?`).run(canvas.id);
  const insert = db.prepare(
    `INSERT INTO canvas_fts(canvas_id, item_id, item_kind, space_id, compartment_id, title, label, content)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );

  insert.run(canvas.id, "", "canvas", canvas.spaceId, canvas.compartmentId, canvas.title, canvas.tags.join(" "), "");

  for (const node of canvas.nodes) {
    const { label, content } = extractCanvasNodeIndexFields(node);
    insert.run(canvas.id, node.id, "node", canvas.spaceId, canvas.compartmentId, canvas.title, label, content);
  }

  for (const edge of canvas.edges) {
    const edgeLabel = edge.label?.trim() ?? "";
    if (!edgeLabel) continue;
    insert.run(canvas.id, edge.id, "edge", canvas.spaceId, canvas.compartmentId, canvas.title, edgeLabel, edgeLabel);
  }
}
