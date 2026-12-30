import type {
  CanvasDocument,
  CanvasEdge,
  CanvasEdgeInput,
  CanvasNode,
  CanvasNodeInput,
  CanvasPatchOp,
  ImportJsonCanvasHttpBody,
  JsonCanvas10File,
} from "@silan/contracts";
import type { SilanHttpClient } from "./http.ts";
import type { CanvasRefNoteSummary } from "./types.ts";

const FORBIDDEN_CANVAS_ENVELOPE_KEYS = new Set([
  "author",
  "actorId",
  "attribution",
  "nodeRevision",
  "edgeRevision",
]);

function stripForbiddenKeys(obj: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (FORBIDDEN_CANVAS_ENVELOPE_KEYS.has(k)) continue;
    out[k] = v;
  }
  return out;
}

/**
 * Strips server-owned authorship & revision fields (`author`, `actorId`, `attribution`,
 * `nodeRevision`, `edgeRevision`) from top-level and `silan.*` on a canvas node/edge envelope
 * without altering user-authored `silan.surfaceSpec` content.
 */
export function sanitizeCanvasNodeInput<T extends Record<string, unknown>>(node: T): CanvasNodeInput {
  const cleaned = stripForbiddenKeys(node);
  if (cleaned.silan && typeof cleaned.silan === "object" && !Array.isArray(cleaned.silan)) {
    const cleanSilan = stripForbiddenKeys(cleaned.silan as Record<string, unknown>);
    if (Object.keys(cleanSilan).length > 0) {
      cleaned.silan = cleanSilan;
    } else {
      delete cleaned.silan;
    }
  }
  return cleaned as unknown as CanvasNodeInput;
}

export function sanitizeCanvasEdgeInput<T extends Record<string, unknown>>(edge: T): CanvasEdgeInput {
  const cleaned = stripForbiddenKeys(edge);
  if (cleaned.silan && typeof cleaned.silan === "object" && !Array.isArray(cleaned.silan)) {
    const cleanSilan = stripForbiddenKeys(cleaned.silan as Record<string, unknown>);
    if (Object.keys(cleanSilan).length > 0) {
      cleaned.silan = cleanSilan;
    } else {
      delete cleaned.silan;
    }
  }
  return cleaned as unknown as CanvasEdgeInput;
}

export function sanitizeCanvasPatchOperation(
  op: CanvasPatchOp | Record<string, unknown>,
): Record<string, unknown> {
  const cleaned = stripForbiddenKeys(op as Record<string, unknown>);
  if (cleaned.op === "upsert_node" && cleaned.node && typeof cleaned.node === "object" && !Array.isArray(cleaned.node)) {
    cleaned.node = sanitizeCanvasNodeInput(cleaned.node as Record<string, unknown>);
  } else if (
    cleaned.op === "upsert_edge" &&
    cleaned.edge &&
    typeof cleaned.edge === "object" &&
    !Array.isArray(cleaned.edge)
  ) {
    cleaned.edge = sanitizeCanvasEdgeInput(cleaned.edge as Record<string, unknown>);
  } else if (cleaned.op === "move_node") {
    const movePayload: Record<string, unknown> = {
      op: "move_node",
      nodeId: cleaned.nodeId,
      x: cleaned.x,
      y: cleaned.y,
    };
    if (typeof cleaned.width === "number" && Number.isFinite(cleaned.width) && cleaned.width > 0) {
      movePayload.width = cleaned.width;
    }
    if (typeof cleaned.height === "number" && Number.isFinite(cleaned.height) && cleaned.height > 0) {
      movePayload.height = cleaned.height;
    }
    return movePayload;
  } else if (cleaned.op === "update_meta") {
    const metaPayload: Record<string, unknown> = { op: "update_meta" };
    if (typeof cleaned.title === "string") metaPayload.title = cleaned.title;
    if (typeof cleaned.kind === "string") metaPayload.kind = cleaned.kind;
    if (Array.isArray(cleaned.tags)) metaPayload.tags = cleaned.tags;
    return metaPayload;
  }
  return cleaned;
}

export function createCanvasApi(http: SilanHttpClient) {
  return {
    async listCanvases(spaceId: string): Promise<{ canvases: CanvasDocument[] }> {
      const res = await http.fetchJson<{
        canvases?: Array<
          Partial<CanvasDocument> & {
            readonly id: string;
            readonly spaceId: string;
            readonly title: string;
            readonly nodeCount?: number;
            readonly edgeCount?: number;
          }
        >;
      }>(`/api/spaces/${encodeURIComponent(spaceId)}/canvases`);
      return {
        canvases: (res.canvases ?? []).map((c) => ({
          ...c,
          nodes: Array.isArray(c.nodes) ? c.nodes : [],
          edges: Array.isArray(c.edges) ? c.edges : [],
        })) as CanvasDocument[],
      };
    },

    getCanvas(
      spaceId: string,
      canvasId: string,
    ): Promise<{ canvas: CanvasDocument; refNotes?: Record<string, CanvasRefNoteSummary> }> {
      return http.fetchJson(
        `/api/spaces/${encodeURIComponent(spaceId)}/canvases/${encodeURIComponent(canvasId)}`,
      );
    },

    createCanvas(
      spaceId: string,
      input: {
        id?: string;
        title: string;
        kind?: "freeform" | "mindmap" | "evidence_board" | "comparison";
        tags?: string[];
        nodes?: Array<CanvasNode | CanvasNodeInput>;
        edges?: Array<CanvasEdge | CanvasEdgeInput>;
      },
    ): Promise<{ canvas: CanvasDocument }> {
      const payload: Record<string, unknown> = {
        ...(input.id ? { id: input.id } : {}),
        title: input.title,
        ...(input.kind ? { kind: input.kind } : {}),
        ...(input.tags ? { tags: input.tags } : {}),
        ...(input.nodes
          ? { nodes: input.nodes.map((n) => sanitizeCanvasNodeInput(n as unknown as Record<string, unknown>)) }
          : {}),
        ...(input.edges
          ? { edges: input.edges.map((e) => sanitizeCanvasEdgeInput(e as unknown as Record<string, unknown>)) }
          : {}),
      };
      return http.fetchJson(`/api/spaces/${encodeURIComponent(spaceId)}/canvases`, {
        method: "POST",
        body: JSON.stringify(payload),
      });
    },

    patchCanvas(
      spaceId: string,
      canvasId: string,
      input: {
        baseRevision: number;
        operations: readonly (CanvasPatchOp | Record<string, unknown>)[];
      },
    ): Promise<{ canvas: CanvasDocument; rebased?: boolean }> {
      const sanitizedOps = input.operations.map((op) => sanitizeCanvasPatchOperation(op));
      return http.fetchJson(
        `/api/spaces/${encodeURIComponent(spaceId)}/canvases/${encodeURIComponent(canvasId)}`,
        {
          method: "PATCH",
          body: JSON.stringify({
            baseRevision: input.baseRevision,
            operations: sanitizedOps,
          }),
        },
      );
    },

    deleteCanvas(
      spaceId: string,
      canvasId: string,
    ): Promise<{ deleted: true; canvasId: string; spaceId: string }> {
      return http.fetchJson(
        `/api/spaces/${encodeURIComponent(spaceId)}/canvases/${encodeURIComponent(canvasId)}`,
        { method: "DELETE" },
      );
    },

    exportCanvas(spaceId: string, canvasId: string): Promise<JsonCanvas10File> {
      return http.fetchJson<JsonCanvas10File>(
        `/api/spaces/${encodeURIComponent(spaceId)}/canvases/${encodeURIComponent(canvasId)}/export.canvas`,
      );
    },

    importCanvas(
      spaceId: string,
      payload: ImportJsonCanvasHttpBody | JsonCanvas10File,
    ): Promise<{ canvas: CanvasDocument }> {
      return http.fetchJson(`/api/spaces/${encodeURIComponent(spaceId)}/canvases/import`, {
        method: "POST",
        body: JSON.stringify(payload),
      });
    },
  };
}
