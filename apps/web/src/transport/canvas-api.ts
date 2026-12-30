import type {
  CanvasBlockTransclusion,
  CanvasBlockTransclusionStatus,
  CanvasDocument,
  CanvasEdge,
  CanvasEdgeInput,
  CanvasNode,
  CanvasNodeInput,
  CanvasPatchOp,
  DegradedCanvasBlockTransclusion,
  ImportJsonCanvasHttpBody,
  JsonCanvas10File,
  NoteBlock,
  PatchNoteBlockBody,
  PatchNoteBlockResponse,
  ResolvedCanvasBlockTransclusion,
} from "@silan/contracts";
import {
  SilanApiError,
  buildQueryString,
  defaultHttpClient,
  type SilanHttpClient,
} from "./http.ts";
import type { CanvasRefNoteSummary } from "./types.ts";

export type {
  CanvasBlockTransclusion,
  CanvasBlockTransclusionStatus,
  DegradedCanvasBlockTransclusion,
  PatchNoteBlockBody,
  PatchNoteBlockResponse,
  ResolvedCanvasBlockTransclusion,
};

export interface CanvasDocumentWithTransclusions {
  readonly canvas: CanvasDocument;
  readonly refNotes?: Record<string, CanvasRefNoteSummary>;
  readonly transclusions?: Record<string, CanvasBlockTransclusion>;
}

export interface CanvasTransclusionConflictPayload {
  readonly code: string;
  readonly message: string;
  readonly noteId?: string;
  readonly blockId?: string;
  readonly expectedRevision?: number;
  readonly actualRevision?: number;
  readonly expectedBlockRevision?: number;
  readonly actualBlockRevision?: number;
  readonly currentBlock?: NoteBlock;
  readonly conflicts?: readonly unknown[];
}

export function extractTransclusionConflict(
  err: unknown,
): CanvasTransclusionConflictPayload | null {
  if (!(err instanceof SilanApiError) || err.status !== 409) return null;
  const rec =
    err.body && typeof err.body === "object" && !Array.isArray(err.body)
      ? (err.body as Record<string, unknown>)
      : null;
  const currentBlock =
    rec?.currentBlock && typeof rec.currentBlock === "object" && !Array.isArray(rec.currentBlock)
      ? (rec.currentBlock as NoteBlock)
      : undefined;
  return {
    code: typeof rec?.code === "string" ? rec.code : err.code ?? "revision_conflict",
    message: err.message,
    ...(typeof rec?.noteId === "string" ? { noteId: rec.noteId } : {}),
    ...(typeof rec?.blockId === "string" ? { blockId: rec.blockId } : {}),
    ...(typeof rec?.expectedRevision === "number" ? { expectedRevision: rec.expectedRevision } : {}),
    ...(typeof rec?.actualRevision === "number" ? { actualRevision: rec.actualRevision } : {}),
    ...(typeof rec?.expectedBlockRevision === "number"
      ? { expectedBlockRevision: rec.expectedBlockRevision }
      : {}),
    ...(typeof rec?.actualBlockRevision === "number"
      ? { actualBlockRevision: rec.actualBlockRevision }
      : {}),
    ...(currentBlock ? { currentBlock } : {}),
    ...(Array.isArray(rec?.conflicts) ? { conflicts: rec.conflicts } : {}),
  };
}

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
 * while preserving valid `refNoteId` / `refBlockId` transclusion references and user-authored
 * `silan.surfaceSpec` content.
 */
export function sanitizeCanvasNodeInput<T extends Record<string, unknown>>(node: T): CanvasNodeInput {
  const cleaned = stripForbiddenKeys(node);
  if (cleaned.silan && typeof cleaned.silan === "object" && !Array.isArray(cleaned.silan)) {
    const cleanSilan = stripForbiddenKeys(cleaned.silan as Record<string, unknown>);
    if (typeof cleanSilan.refNoteId === "string") {
      const trimmedNoteId = cleanSilan.refNoteId.trim();
      if (trimmedNoteId.length > 0) {
        cleanSilan.refNoteId = trimmedNoteId;
      } else {
        delete cleanSilan.refNoteId;
      }
    }
    if (typeof cleanSilan.refBlockId === "string") {
      const trimmedBlockId = cleanSilan.refBlockId.trim();
      if (trimmedBlockId.length > 0 && typeof cleanSilan.refNoteId === "string") {
        cleanSilan.refBlockId = trimmedBlockId;
      } else {
        delete cleanSilan.refBlockId;
      }
    } else if ("refBlockId" in cleanSilan && cleanSilan.refBlockId === undefined) {
      delete cleanSilan.refBlockId;
    }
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
      opts?: { readonly includeTransclusions?: boolean },
    ): Promise<CanvasDocumentWithTransclusions> {
      const qs = opts?.includeTransclusions === false
        ? buildQueryString({ includeTransclusions: false })
        : "";
      return http.fetchJson<CanvasDocumentWithTransclusions>(
        `/api/spaces/${encodeURIComponent(spaceId)}/canvases/${encodeURIComponent(canvasId)}${qs}`,
      );
    },

    patchCanvasNodeTransclusion(
      spaceId: string,
      canvasId: string,
      nodeId: string,
      body: PatchNoteBlockBody,
    ): Promise<PatchNoteBlockResponse> {
      if (body.baseBlockRevision === undefined && body.baseNoteRevision === undefined) {
        return Promise.reject(
          new SilanApiError(
            "Provide baseBlockRevision and/or baseNoteRevision for optimistic concurrency control",
            400,
            "missing_base_revision",
          ),
        );
      }
      const raw = stripForbiddenKeys(body as unknown as Record<string, unknown>);
      const payload: Record<string, unknown> = {
        content: typeof raw.content === "string" ? raw.content : "",
      };
      if (typeof raw.baseBlockRevision === "number") payload.baseBlockRevision = raw.baseBlockRevision;
      if (typeof raw.baseNoteRevision === "number") payload.baseNoteRevision = raw.baseNoteRevision;
      if (typeof raw.kind === "string") payload.kind = raw.kind;
      if (raw.headingLevel === null || typeof raw.headingLevel === "number") {
        payload.headingLevel = raw.headingLevel;
      }
      if (typeof raw.sourceRef === "string" && raw.sourceRef.trim().length > 0) {
        payload.sourceRef = raw.sourceRef.trim().slice(0, 512);
      }
      if (typeof raw.changeSummary === "string" && raw.changeSummary.trim().length > 0) {
        payload.changeSummary = raw.changeSummary.trim().slice(0, 300);
      }
      return http.fetchJson<PatchNoteBlockResponse>(
        `/api/spaces/${encodeURIComponent(spaceId)}/canvases/${encodeURIComponent(canvasId)}/nodes/${encodeURIComponent(nodeId)}/transclusion`,
        {
          method: "PATCH",
          body: JSON.stringify(payload),
        },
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

const defaultCanvasApi = createCanvasApi(defaultHttpClient);

export const patchCanvasNodeTransclusion = defaultCanvasApi.patchCanvasNodeTransclusion;
