import type { DatabaseSync } from "node:sqlite";
import { IdSchema } from "../../contracts/src/common.ts";
import { NoteBlockAuthorSchema, type NoteBlockAuthor, type NoteBlockConflictDiff } from "../../contracts/src/v03-cognition.ts";
import {
  CANVAS_MAX_EDGES,
  CANVAS_MAX_NODES,
  CanvasPatchOpSchema,
  type CanvasDocument,
  type CanvasPatchOp,
} from "../../contracts/src/v055-canvas.ts";
import {
  mapCanvasDocument,
  rebuildCanvasFtsInTx,
  type CanvasEdgeRow,
  type CanvasNodeRow,
  type CanvasOpLogRow,
  type CanvasRow,
} from "./canvas-schema.ts";
import { normalizeNoteTags } from "./edits.ts";
import { validateCanvasBlockRefsInDb } from "./transclusion.ts";
import {
  HumanBlockProtectedError,
  NoteNotFoundError,
  NoteValidationError,
  RevisionConflictError,
} from "./types.ts";

export interface ApplyCanvasPatchInput {
  baseRevision: number;
  operations: readonly CanvasPatchOp[];
  author: NoteBlockAuthor;
  actorId: string;
  spaceId?: string;
  strictCompartmentId?: string | null;
  excludedCompartmentIds?: readonly string[];
  nowMs?: number;
}

export interface ApplyCanvasPatchResult {
  canvas: CanvasDocument;
  rebased: boolean;
}

export interface CanvasPatchDbHelpers {
  runWithTxOrSavepoint: <T>(db: DatabaseSync, savepointName: string, fn: () => T) => { result: T; inOuterTx: boolean };
  loadCanvasRows: (
    db: DatabaseSync,
    canvasId: string,
    expectedSpaceId?: string,
  ) => { row: CanvasRow; nodeRows: CanvasNodeRow[]; edgeRows: CanvasEdgeRow[] } | null;
  normalizeNodeRowFromInput: (params: {
    canvasId: string;
    spaceId: string;
    compartmentId: string;
    node: Extract<CanvasPatchOp, { op: "upsert_node" }>["node"];
    zIndex: number;
    author: NoteBlockAuthor;
    actorId: string;
    nodeRevision: number;
    now: number;
  }) => CanvasNodeRow;
  normalizeEdgeRowFromInput: (params: {
    canvasId: string;
    spaceId: string;
    compartmentId: string;
    edge: Extract<CanvasPatchOp, { op: "upsert_edge" }>["edge"];
    author: NoteBlockAuthor;
    actorId: string;
    edgeRevision: number;
    now: number;
  }) => CanvasEdgeRow;
  insertNodeRow: (db: DatabaseSync, row: CanvasNodeRow) => void;
  insertEdgeRow: (db: DatabaseSync, row: CanvasEdgeRow) => void;
  appendOpLogInTx: (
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
  ) => void;
}

function assertHumanAuthorAllowed(params: {
  canvasId: string;
  itemId: string;
  itemKind: "node" | "edge";
  existingAuthor: NoteBlockAuthor;
  callerAuthor: NoteBlockAuthor;
  action: string;
  actualRevision: number;
}): void {
  if (params.existingAuthor === "user" && params.callerAuthor !== "user") {
    throw new HumanBlockProtectedError({
      noteId: params.canvasId,
      blockId: params.itemId,
      attemptedBy: params.callerAuthor,
      actualRevision: params.actualRevision,
      conflicts: [
        {
          blockId: params.itemId,
          kind: "human_protected",
          currentAuthor: "user",
          reason: `Cannot ${params.action} user-authored canvas ${params.itemKind} '${params.itemId}' as '${params.callerAuthor}'`,
        },
      ],
    });
  }
}

function detectRebaseConflicts(params: {
  db: DatabaseSync;
  canvasId: string;
  baseRevision: number;
  currentRow: CanvasRow;
  nodeRows: readonly CanvasNodeRow[];
  edgeRows: readonly CanvasEdgeRow[];
  edgeMap: ReadonlyMap<string, CanvasEdgeRow>;
  ops: readonly CanvasPatchOp[];
}): NoteBlockConflictDiff[] {
  const { db, canvasId, baseRevision, currentRow, nodeRows, edgeRows, edgeMap, ops } = params;
  const logRows = db
    .prepare(`SELECT * FROM canvas_op_log WHERE canvas_id = ? AND revision > ? ORDER BY seq ASC`)
    .all(canvasId, baseRevision) as unknown as CanvasOpLogRow[];

  const changedNodeIds = new Set<string>();
  const deletedNodeIds = new Set<string>();
  const changedEdgeIds = new Set<string>();
  const deletedEdgeIds = new Set<string>();
  let metaChanged = currentRow.meta_revision > baseRevision;

  for (const n of nodeRows) {
    if (n.node_revision > baseRevision) changedNodeIds.add(n.id);
  }
  for (const e of edgeRows) {
    if (e.edge_revision > baseRevision) changedEdgeIds.add(e.id);
  }
  for (const entry of logRows) {
    if (entry.item_kind === "node") {
      changedNodeIds.add(entry.item_id);
      if (entry.op_kind === "delete") deletedNodeIds.add(entry.item_id);
      else deletedNodeIds.delete(entry.item_id);
    } else if (entry.item_kind === "edge") {
      changedEdgeIds.add(entry.item_id);
      if (entry.op_kind === "delete") deletedEdgeIds.add(entry.item_id);
      else deletedEdgeIds.delete(entry.item_id);
    } else if (entry.item_kind === "meta") {
      metaChanged = true;
    }
  }

  const conflicts: NoteBlockConflictDiff[] = [];
  const seenConflict = new Set<string>();
  const pushConflict = (c: NoteBlockConflictDiff) => {
    const key = `${c.blockId}:${c.kind}`;
    if (!seenConflict.has(key)) {
      seenConflict.add(key);
      conflicts.push(c);
    }
  };

  const newlyCreatedInPatch = new Set<string>();
  for (const op of ops) {
    switch (op.op) {
      case "upsert_node": {
        const nid = op.node.id;
        if (changedNodeIds.has(nid)) {
          pushConflict({
            blockId: nid,
            kind: deletedNodeIds.has(nid) ? "deleted" : "modified",
            reason: `Node '${nid}' was concurrently ${deletedNodeIds.has(nid) ? "deleted" : "modified"} since revision ${baseRevision}`,
          });
        }
        newlyCreatedInPatch.add(nid);
        break;
      }
      case "move_node": {
        if (changedNodeIds.has(op.nodeId)) {
          pushConflict({
            blockId: op.nodeId,
            kind: deletedNodeIds.has(op.nodeId) ? "deleted" : "modified",
            reason: `Node '${op.nodeId}' was concurrently ${deletedNodeIds.has(op.nodeId) ? "deleted" : "modified"} since revision ${baseRevision}`,
          });
        }
        break;
      }
      case "delete_node": {
        if (changedNodeIds.has(op.nodeId)) {
          pushConflict({
            blockId: op.nodeId,
            kind: deletedNodeIds.has(op.nodeId) ? "deleted" : "modified",
            reason: `Node '${op.nodeId}' was concurrently ${deletedNodeIds.has(op.nodeId) ? "deleted" : "modified"} since revision ${baseRevision}`,
          });
        }
        for (const edge of edgeMap.values()) {
          if ((edge.from_node === op.nodeId || edge.to_node === op.nodeId) && changedEdgeIds.has(edge.id)) {
            pushConflict({
              blockId: edge.id,
              kind: "modified",
              reason: `Edge '${edge.id}' attached to deleted node '${op.nodeId}' was concurrently modified since revision ${baseRevision}`,
            });
          }
        }
        break;
      }
      case "upsert_edge": {
        const eid = op.edge.id;
        if (changedEdgeIds.has(eid)) {
          pushConflict({
            blockId: eid,
            kind: deletedEdgeIds.has(eid) ? "deleted" : "modified",
            reason: `Edge '${eid}' was concurrently ${deletedEdgeIds.has(eid) ? "deleted" : "modified"} since revision ${baseRevision}`,
          });
        }
        if (deletedNodeIds.has(op.edge.fromNode) && !newlyCreatedInPatch.has(op.edge.fromNode)) {
          pushConflict({
            blockId: op.edge.fromNode,
            kind: "deleted",
            reason: `Edge '${eid}' references fromNode '${op.edge.fromNode}' deleted since revision ${baseRevision}`,
          });
        }
        if (deletedNodeIds.has(op.edge.toNode) && !newlyCreatedInPatch.has(op.edge.toNode)) {
          pushConflict({
            blockId: op.edge.toNode,
            kind: "deleted",
            reason: `Edge '${eid}' references toNode '${op.edge.toNode}' deleted since revision ${baseRevision}`,
          });
        }
        break;
      }
      case "delete_edge": {
        if (changedEdgeIds.has(op.edgeId)) {
          pushConflict({
            blockId: op.edgeId,
            kind: deletedEdgeIds.has(op.edgeId) ? "deleted" : "modified",
            reason: `Edge '${op.edgeId}' was concurrently ${deletedEdgeIds.has(op.edgeId) ? "deleted" : "modified"} since revision ${baseRevision}`,
          });
        }
        break;
      }
      case "update_meta": {
        if (metaChanged) {
          pushConflict({
            blockId: canvasId,
            kind: "modified",
            reason: `Canvas metadata was concurrently modified since revision ${baseRevision}`,
          });
        }
        break;
      }
    }
  }

  return conflicts;
}

/**
 * Applies a batch of sub-item canvas patch operations with deterministic auto-rebase and human-author protection.
 */
export function applyCanvasPatchCore(
  db: DatabaseSync,
  canvasId: string,
  input: ApplyCanvasPatchInput,
  nowMs: () => number,
  helpers: CanvasPatchDbHelpers,
): ApplyCanvasPatchResult {
  const validCanvasId = IdSchema.parse(canvasId);
  if (!Number.isInteger(input.baseRevision) || input.baseRevision < 1) {
    throw new NoteValidationError("baseRevision must be an integer >= 1");
  }
  const callerAuthor = NoteBlockAuthorSchema.parse(input.author);
  const callerActorId = IdSchema.parse(input.actorId);
  if (!Array.isArray(input.operations) || input.operations.length === 0) {
    throw new NoteValidationError("operations must be a non-empty array");
  }
  const ops: CanvasPatchOp[] = input.operations.map((op) => CanvasPatchOpSchema.parse(op));

  const { result } = helpers.runWithTxOrSavepoint(db, "silan_patch_canvas", () => {
    const loaded = helpers.loadCanvasRows(db, validCanvasId, input.spaceId);
    if (!loaded) throw new NoteNotFoundError(validCanvasId);

    const { row: currentRow, nodeRows, edgeRows } = loaded;
    if (input.baseRevision > currentRow.revision) {
      throw new RevisionConflictError({
        noteId: validCanvasId,
        expectedRevision: input.baseRevision,
        actualRevision: currentRow.revision,
        conflicts: [
          {
            blockId: validCanvasId,
            kind: "revision_stale",
            reason: `baseRevision ${input.baseRevision} exceeds current canvas revision ${currentRow.revision}`,
          },
        ],
      });
    }

    const nodeMap = new Map<string, CanvasNodeRow>(nodeRows.map((n) => [n.id, { ...n }]));
    const edgeMap = new Map<string, CanvasEdgeRow>(edgeRows.map((e) => [e.id, { ...e }]));
    const rebased = input.baseRevision < currentRow.revision;

    if (rebased) {
      const conflicts = detectRebaseConflicts({
        db,
        canvasId: validCanvasId,
        baseRevision: input.baseRevision,
        currentRow,
        nodeRows,
        edgeRows,
        edgeMap,
        ops,
      });
      if (conflicts.length > 0) {
        throw new RevisionConflictError({
          noteId: validCanvasId,
          expectedRevision: input.baseRevision,
          actualRevision: currentRow.revision,
          conflicts,
        });
      }
    }

    const upsertNodes = ops
      .filter((op): op is Extract<CanvasPatchOp, { op: "upsert_node" }> => op.op === "upsert_node")
      .map((op) => op.node);
    if (upsertNodes.length > 0) {
      validateCanvasBlockRefsInDb(db, {
        spaceId: currentRow.space_id,
        strictCompartmentId: input.strictCompartmentId,
        excludedCompartmentIds: input.excludedCompartmentIds,
        nodes: upsertNodes,
      });
    }

    const nextRevision = currentRow.revision + 1;
    const now = Math.max(currentRow.updated_at_ms, input.nowMs ?? nowMs());
    let nextTitle = currentRow.title;
    let nextKind = currentRow.kind;
    let nextTags = JSON.parse(currentRow.tags_json) as string[];
    let nextMetaRevision = currentRow.meta_revision;
    let maxZ = nodeRows.reduce((acc, n) => Math.max(acc, n.z_index), -1);

    const logEntries: Array<{
      itemKind: "node" | "edge" | "meta";
      itemId: string;
      opKind: "upsert" | "move" | "delete" | "update";
    }> = [];

    for (const op of ops) {
      switch (op.op) {
        case "upsert_node": {
          const existing = nodeMap.get(op.node.id);
          if (existing) {
            assertHumanAuthorAllowed({
              canvasId: validCanvasId,
              itemId: existing.id,
              itemKind: "node",
              existingAuthor: existing.author,
              callerAuthor,
              action: "modify",
              actualRevision: currentRow.revision,
            });
          } else if (nodeMap.size >= CANVAS_MAX_NODES) {
            throw new NoteValidationError(`Canvas node count would exceed max ${CANVAS_MAX_NODES}`);
          }
          const zIndex = op.zIndex !== undefined ? op.zIndex : existing ? existing.z_index : ++maxZ;
          if (zIndex > maxZ) maxZ = zIndex;
          const nextRow = helpers.normalizeNodeRowFromInput({
            canvasId: validCanvasId,
            spaceId: currentRow.space_id,
            compartmentId: currentRow.compartment_id,
            node: op.node,
            zIndex,
            author: callerAuthor,
            actorId: callerActorId,
            nodeRevision: nextRevision,
            now,
          });
          nodeMap.set(nextRow.id, nextRow);
          logEntries.push({ itemKind: "node", itemId: nextRow.id, opKind: "upsert" });
          break;
        }

        case "move_node": {
          const existing = nodeMap.get(op.nodeId);
          if (!existing) {
            throw new NoteValidationError(`CanvasNodeNotFound: node '${op.nodeId}' not found in canvas '${validCanvasId}'`);
          }
          assertHumanAuthorAllowed({
            canvasId: validCanvasId,
            itemId: existing.id,
            itemKind: "node",
            existingAuthor: existing.author,
            callerAuthor,
            action: "move",
            actualRevision: currentRow.revision,
          });
          nodeMap.set(existing.id, {
            ...existing,
            x: op.x,
            y: op.y,
            width: op.width ?? existing.width,
            height: op.height ?? existing.height,
            author: callerAuthor,
            actor_id: callerActorId,
            node_revision: nextRevision,
            updated_at_ms: now,
          });
          logEntries.push({ itemKind: "node", itemId: existing.id, opKind: "move" });
          break;
        }

        case "delete_node": {
          const existing = nodeMap.get(op.nodeId);
          if (!existing) {
            throw new NoteValidationError(`CanvasNodeNotFound: node '${op.nodeId}' not found in canvas '${validCanvasId}'`);
          }
          assertHumanAuthorAllowed({
            canvasId: validCanvasId,
            itemId: existing.id,
            itemKind: "node",
            existingAuthor: existing.author,
            callerAuthor,
            action: "delete",
            actualRevision: currentRow.revision,
          });
          const attachedEdges = [...edgeMap.values()].filter(
            (e) => e.from_node === op.nodeId || e.to_node === op.nodeId,
          );
          for (const edge of attachedEdges) {
            assertHumanAuthorAllowed({
              canvasId: validCanvasId,
              itemId: edge.id,
              itemKind: "edge",
              existingAuthor: edge.author,
              callerAuthor,
              action: "delete",
              actualRevision: currentRow.revision,
            });
          }
          nodeMap.delete(op.nodeId);
          logEntries.push({ itemKind: "node", itemId: op.nodeId, opKind: "delete" });
          for (const edge of attachedEdges) {
            edgeMap.delete(edge.id);
            logEntries.push({ itemKind: "edge", itemId: edge.id, opKind: "delete" });
          }
          break;
        }

        case "upsert_edge": {
          const existing = edgeMap.get(op.edge.id);
          if (existing) {
            assertHumanAuthorAllowed({
              canvasId: validCanvasId,
              itemId: existing.id,
              itemKind: "edge",
              existingAuthor: existing.author,
              callerAuthor,
              action: "modify",
              actualRevision: currentRow.revision,
            });
          } else if (edgeMap.size >= CANVAS_MAX_EDGES) {
            throw new NoteValidationError(`Canvas edge count would exceed max ${CANVAS_MAX_EDGES}`);
          }
          if (!nodeMap.has(op.edge.fromNode)) {
            throw new NoteValidationError(`CanvasEdgeTargetMissing: fromNode '${op.edge.fromNode}' does not exist`);
          }
          if (!nodeMap.has(op.edge.toNode)) {
            throw new NoteValidationError(`CanvasEdgeTargetMissing: toNode '${op.edge.toNode}' does not exist`);
          }
          const nextEdge = helpers.normalizeEdgeRowFromInput({
            canvasId: validCanvasId,
            spaceId: currentRow.space_id,
            compartmentId: currentRow.compartment_id,
            edge: op.edge,
            author: callerAuthor,
            actorId: callerActorId,
            edgeRevision: nextRevision,
            now,
          });
          edgeMap.set(nextEdge.id, nextEdge);
          logEntries.push({ itemKind: "edge", itemId: nextEdge.id, opKind: "upsert" });
          break;
        }

        case "delete_edge": {
          const existing = edgeMap.get(op.edgeId);
          if (!existing) {
            throw new NoteValidationError(`CanvasEdgeNotFound: edge '${op.edgeId}' not found in canvas '${validCanvasId}'`);
          }
          assertHumanAuthorAllowed({
            canvasId: validCanvasId,
            itemId: existing.id,
            itemKind: "edge",
            existingAuthor: existing.author,
            callerAuthor,
            action: "delete",
            actualRevision: currentRow.revision,
          });
          edgeMap.delete(op.edgeId);
          logEntries.push({ itemKind: "edge", itemId: op.edgeId, opKind: "delete" });
          break;
        }

        case "update_meta": {
          if (op.title !== undefined) {
            const trimmed = op.title.trim();
            if (!trimmed) throw new NoteValidationError("Canvas title must be non-empty");
            nextTitle = trimmed;
          }
          if (op.kind !== undefined) nextKind = op.kind;
          if (op.tags !== undefined) nextTags = normalizeNoteTags(op.tags);
          nextMetaRevision = nextRevision;
          logEntries.push({ itemKind: "meta", itemId: validCanvasId, opKind: "update" });
          break;
        }
      }
    }

    const sortedNodes = [...nodeMap.values()].sort((a, b) => a.z_index - b.z_index || a.id.localeCompare(b.id));
    const sortedEdges = [...edgeMap.values()].sort((a, b) => a.id.localeCompare(b.id));

    const updatedRow: CanvasRow = {
      ...currentRow,
      title: nextTitle,
      kind: nextKind,
      revision: nextRevision,
      meta_revision: nextMetaRevision,
      tags_json: JSON.stringify(nextTags),
      updated_at_ms: now,
    };

    const nextDoc = mapCanvasDocument(updatedRow, sortedNodes, sortedEdges);

    db.prepare(
      `UPDATE canvases
       SET title = ?, kind = ?, revision = ?, meta_revision = ?, tags_json = ?, updated_at_ms = ?
       WHERE id = ?`,
    ).run(
      updatedRow.title,
      updatedRow.kind,
      updatedRow.revision,
      updatedRow.meta_revision,
      updatedRow.tags_json,
      updatedRow.updated_at_ms,
      updatedRow.id,
    );

    db.prepare(`DELETE FROM canvas_edges WHERE canvas_id = ?`).run(validCanvasId);
    db.prepare(`DELETE FROM canvas_nodes WHERE canvas_id = ?`).run(validCanvasId);
    for (const nr of sortedNodes) helpers.insertNodeRow(db, nr);
    for (const er of sortedEdges) helpers.insertEdgeRow(db, er);

    for (const entry of logEntries) {
      helpers.appendOpLogInTx(db, {
        canvasId: validCanvasId,
        compartmentId: currentRow.compartment_id,
        revision: nextRevision,
        itemKind: entry.itemKind,
        itemId: entry.itemId,
        opKind: entry.opKind,
        now,
      });
    }

    rebuildCanvasFtsInTx(db, nextDoc);
    return { canvas: nextDoc, rebased };
  });

  return result;
}
