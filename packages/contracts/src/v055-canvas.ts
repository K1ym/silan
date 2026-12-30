import { z } from "zod";
import { CompartmentIdSchema, IdSchema, NonNegativeEpochMsSchema, SpaceIdSchema } from "./common.ts";
import { NoteBlockAuthorSchema } from "./v03-cognition.ts";
import { SurfaceSpecV1Schema } from "./v055-surface.ts";

// ============================================================================
// Silan v0.5.5-W3: Infinite Canvas (Obsidian JSON Canvas 1.0 + Silan Extension)
// ============================================================================

const CONTROL_CHAR_RX = /[\u0000-\u001f\u007f]/;
const ENCODED_TRAVERSAL_RX = /(?:%25(?:2e|2f|5c|00)|%2e|%2f|%5c|%00)/i;
const WINDOWS_DRIVE_RX = /^[a-zA-Z]:/;
const URL_SCHEME_RX = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

export const CANVAS_MAX_NODES = 500;
export const CANVAS_MAX_EDGES = 1000;

export const CANVAS_PRESET_COLORS = ["1", "2", "3", "4", "5", "6"] as const;
export const CanvasColorSchema = z.union([
  z.enum(CANVAS_PRESET_COLORS),
  z.string().regex(/^#[0-9a-fA-F]{6}$/, "Expected preset color '1'..'6' or #RRGGBB hex"),
]);
export type CanvasColor = z.infer<typeof CanvasColorSchema>;

export const CANVAS_SIDES = ["top", "right", "bottom", "left"] as const;
export const CanvasSideSchema = z.enum(CANVAS_SIDES);
export type CanvasSide = z.infer<typeof CanvasSideSchema>;

export const CANVAS_ENDS = ["none", "arrow"] as const;
export const CanvasEndSchema = z.enum(CANVAS_ENDS);
export type CanvasEnd = z.infer<typeof CanvasEndSchema>;

export const CANVAS_KINDS = ["freeform", "mindmap", "evidence_board", "comparison"] as const;
export const CanvasKindSchema = z.enum(CANVAS_KINDS);
export type CanvasKind = z.infer<typeof CanvasKindSchema>;

export const CANVAS_BACKGROUND_STYLES = ["cover", "ratio", "repeat"] as const;
export const CanvasBackgroundStyleSchema = z.enum(CANVAS_BACKGROUND_STYLES);
export type CanvasBackgroundStyle = z.infer<typeof CanvasBackgroundStyleSchema>;

/** Validates a safe relative canvas file/background path (strictly rejects `..`, NUL, control chars, leading `/` or `~`, drive prefixes, encoded traversal, and backslashes). */
export function isSafeCanvasFilePath(raw: string): boolean {
  if (raw.length === 0 || raw.length > 1024) return false;
  if (CONTROL_CHAR_RX.test(raw)) return false;
  if (raw.includes("\\")) return false;
  if (raw.startsWith("/") || raw.startsWith("~")) return false;
  if (WINDOWS_DRIVE_RX.test(raw)) return false;
  if (URL_SCHEME_RX.test(raw)) return false;
  if (ENCODED_TRAVERSAL_RX.test(raw)) return false;
  const segments = raw.split("/");
  for (const seg of segments) {
    if (seg.length === 0 || seg === "." || seg === "..") return false;
  }
  return true;
}

/** Validates an external canvas link URL strictly as `http://` or `https://` (fails closed on `javascript:`, `data:`, `vbscript:`, `file:`, and control chars). */
export function isSafeCanvasLinkUrl(raw: string): boolean {
  if (raw.length === 0 || raw.length > 2048) return false;
  if (CONTROL_CHAR_RX.test(raw)) return false;
  if (!/^https?:\/\//i.test(raw)) return false;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
    if (!parsed.hostname || parsed.hostname.length === 0) return false;
    return true;
  } catch {
    return false;
  }
}

export const CanvasFilePathSchema = z
  .string()
  .trim()
  .min(1)
  .max(1024)
  .refine(isSafeCanvasFilePath, "Invalid canvas file path: must be a safe relative path without '..', leading '/', or control characters");

export const CanvasSubpathSchema = z
  .string()
  .trim()
  .min(2)
  .max(256)
  .refine((v) => v.startsWith("#") && !CONTROL_CHAR_RX.test(v), "Subpath must start with '#' and contain no control characters");

export const CanvasLinkUrlSchema = z
  .string()
  .trim()
  .min(1)
  .max(2048)
  .refine(isSafeCanvasLinkUrl, "Invalid canvas link URL: only safe http:// or https:// URLs are permitted");

// --- Silan Extension Metadata (Stored vs Client Input) ---

const CanvasNodeSilanMetaInputBaseFields = {
  refNoteId: IdSchema.optional(),
  refBlockId: IdSchema.optional(),
  refSurfaceId: IdSchema.optional(),
  refSpaceId: SpaceIdSchema.optional(),
  sourceRef: z.string().trim().min(1).max(512).optional(),
  surfaceSpec: SurfaceSpecV1Schema.optional(),
};

function validateCanvasNodeSilanRefBlock(
  val: { refNoteId?: string; refBlockId?: string },
  ctx: z.RefinementCtx,
): void {
  if (val.refBlockId !== undefined && val.refNoteId === undefined) {
    ctx.addIssue({
      code: "custom",
      path: ["refBlockId"],
      message: "refBlockId requires refNoteId",
    });
  }
}

export const CanvasNodeSilanMetaInputSchema = z
  .object(CanvasNodeSilanMetaInputBaseFields)
  .strict()
  .superRefine(validateCanvasNodeSilanRefBlock);
export type CanvasNodeSilanMetaInput = z.infer<typeof CanvasNodeSilanMetaInputSchema>;

export const CanvasNodeSilanMetaSchema = z
  .object({
    ...CanvasNodeSilanMetaInputBaseFields,
    author: NoteBlockAuthorSchema.optional(),
    actorId: IdSchema.optional(),
    nodeRevision: z.number().int().min(1).optional(),
  })
  .strict()
  .superRefine(validateCanvasNodeSilanRefBlock);
export type CanvasNodeSilanMeta = z.infer<typeof CanvasNodeSilanMetaSchema>;

export const CanvasEdgeSilanMetaInputSchema = z
  .object({
    relationKind: z.string().trim().min(1).max(64).optional(),
  })
  .strict();
export type CanvasEdgeSilanMetaInput = z.infer<typeof CanvasEdgeSilanMetaInputSchema>;

export const CanvasEdgeSilanMetaSchema = CanvasEdgeSilanMetaInputSchema.extend({
  author: NoteBlockAuthorSchema.optional(),
  actorId: IdSchema.optional(),
  edgeRevision: z.number().int().min(1).optional(),
}).strict();
export type CanvasEdgeSilanMeta = z.infer<typeof CanvasEdgeSilanMetaSchema>;

// --- Standard JSON Canvas 1.0 Node Schemas (Canonical Stored & Client Input) ---

const CanvasNodeBaseFields = {
  id: IdSchema,
  x: z.number().finite(),
  y: z.number().finite(),
  width: z.number().finite().positive(),
  height: z.number().finite().positive(),
  color: CanvasColorSchema.optional(),
};

export const CanvasTextNodeSchema = z
  .object({
    ...CanvasNodeBaseFields,
    type: z.literal("text"),
    text: z.string().max(64_000),
    silan: CanvasNodeSilanMetaSchema.optional(),
  })
  .strict();

export const CanvasFileNodeSchema = z
  .object({
    ...CanvasNodeBaseFields,
    type: z.literal("file"),
    file: CanvasFilePathSchema,
    subpath: CanvasSubpathSchema.optional(),
    silan: CanvasNodeSilanMetaSchema.optional(),
  })
  .strict();

export const CanvasLinkNodeSchema = z
  .object({
    ...CanvasNodeBaseFields,
    type: z.literal("link"),
    url: CanvasLinkUrlSchema,
    silan: CanvasNodeSilanMetaSchema.optional(),
  })
  .strict();

export const CanvasGroupNodeSchema = z
  .object({
    ...CanvasNodeBaseFields,
    type: z.literal("group"),
    label: z.string().max(500).optional(),
    background: CanvasFilePathSchema.optional(),
    backgroundStyle: CanvasBackgroundStyleSchema.optional(),
    silan: CanvasNodeSilanMetaSchema.optional(),
  })
  .strict();

export const CanvasNodeSchema = z.discriminatedUnion("type", [
  CanvasTextNodeSchema,
  CanvasFileNodeSchema,
  CanvasLinkNodeSchema,
  CanvasGroupNodeSchema,
]);
export type CanvasNode = z.infer<typeof CanvasNodeSchema>;

/** Client-supplied node schema (strictly omits `author`, `actorId`, and `nodeRevision`). */
export const CanvasNodeInputSchema = z.discriminatedUnion("type", [
  z
    .object({
      ...CanvasNodeBaseFields,
      type: z.literal("text"),
      text: z.string().max(64_000),
      silan: CanvasNodeSilanMetaInputSchema.optional(),
    })
    .strict(),
  z
    .object({
      ...CanvasNodeBaseFields,
      type: z.literal("file"),
      file: CanvasFilePathSchema,
      subpath: CanvasSubpathSchema.optional(),
      silan: CanvasNodeSilanMetaInputSchema.optional(),
    })
    .strict(),
  z
    .object({
      ...CanvasNodeBaseFields,
      type: z.literal("link"),
      url: CanvasLinkUrlSchema,
      silan: CanvasNodeSilanMetaInputSchema.optional(),
    })
    .strict(),
  z
    .object({
      ...CanvasNodeBaseFields,
      type: z.literal("group"),
      label: z.string().max(500).optional(),
      background: CanvasFilePathSchema.optional(),
      backgroundStyle: CanvasBackgroundStyleSchema.optional(),
      silan: CanvasNodeSilanMetaInputSchema.optional(),
    })
    .strict(),
]);
export type CanvasNodeInput = z.infer<typeof CanvasNodeInputSchema>;

// --- Standard JSON Canvas 1.0 Edge Schemas (Canonical Stored & Client Input) ---

const CanvasEdgeBaseFields = {
  id: IdSchema,
  fromNode: IdSchema,
  toNode: IdSchema,
  fromSide: CanvasSideSchema.optional(),
  toSide: CanvasSideSchema.optional(),
  fromEnd: CanvasEndSchema.optional(),
  toEnd: CanvasEndSchema.optional(),
  color: CanvasColorSchema.optional(),
  label: z.string().max(500).optional(),
};

export const CanvasEdgeSchema = z
  .object({
    ...CanvasEdgeBaseFields,
    silan: CanvasEdgeSilanMetaSchema.optional(),
  })
  .strict();
export type CanvasEdge = z.infer<typeof CanvasEdgeSchema>;

/** Client-supplied edge schema (strictly omits `author`, `actorId`, and `edgeRevision`). */
export const CanvasEdgeInputSchema = z
  .object({
    ...CanvasEdgeBaseFields,
    silan: CanvasEdgeSilanMetaInputSchema.optional(),
  })
  .strict();
export type CanvasEdgeInput = z.infer<typeof CanvasEdgeInputSchema>;

// --- Obsidian JSON Canvas 1.0 File Contract ---

export const JsonCanvas10SilanHeaderSchema = z
  .object({
    schemaVersion: z.literal(1),
    title: z.string().trim().min(1).max(300).optional(),
    kind: CanvasKindSchema.optional(),
    tags: z.array(z.string().trim().min(1).max(64)).max(32).optional(),
  })
  .strict();
export type JsonCanvas10SilanHeader = z.infer<typeof JsonCanvas10SilanHeaderSchema>;

function validateGraphIntegrity(
  nodes: ReadonlyArray<{ id: string }>,
  edges: ReadonlyArray<{ id: string; fromNode: string; toNode: string }>,
  ctx: z.RefinementCtx,
): void {
  const nodeIds = new Set<string>();
  nodes.forEach((n, idx) => {
    if (nodeIds.has(n.id)) {
      ctx.addIssue({ code: "custom", path: ["nodes", idx, "id"], message: `Duplicate node id '${n.id}'` });
    }
    nodeIds.add(n.id);
  });
  const edgeIds = new Set<string>();
  edges.forEach((e, idx) => {
    if (edgeIds.has(e.id)) {
      ctx.addIssue({ code: "custom", path: ["edges", idx, "id"], message: `Duplicate edge id '${e.id}'` });
    }
    edgeIds.add(e.id);
    if (!nodeIds.has(e.fromNode)) {
      ctx.addIssue({
        code: "custom",
        path: ["edges", idx, "fromNode"],
        message: `Edge '${e.id}' references missing fromNode '${e.fromNode}'`,
      });
    }
    if (!nodeIds.has(e.toNode)) {
      ctx.addIssue({
        code: "custom",
        path: ["edges", idx, "toNode"],
        message: `Edge '${e.id}' references missing toNode '${e.toNode}'`,
      });
    }
  });
}

export const JsonCanvas10FileSchema = z
  .object({
    nodes: z.array(CanvasNodeSchema).max(CANVAS_MAX_NODES).default([]),
    edges: z.array(CanvasEdgeSchema).max(CANVAS_MAX_EDGES).default([]),
    silan: JsonCanvas10SilanHeaderSchema.optional(),
  })
  .strict()
  .superRefine((val, ctx) => validateGraphIntegrity(val.nodes, val.edges, ctx));
export type JsonCanvas10File = z.infer<typeof JsonCanvas10FileSchema>;

// --- Canonical Canvas Document & Summary ---

export const CanvasSummarySchema = z
  .object({
    id: IdSchema,
    spaceId: SpaceIdSchema,
    compartmentId: CompartmentIdSchema,
    title: z.string().trim().min(1).max(300),
    kind: CanvasKindSchema.default("freeform"),
    revision: z.number().int().min(1),
    tags: z.array(z.string().trim().min(1).max(64)).max(32).default([]),
    nodeCount: z.number().int().nonnegative(),
    edgeCount: z.number().int().nonnegative(),
    createdAtMs: NonNegativeEpochMsSchema,
    updatedAtMs: NonNegativeEpochMsSchema,
  })
  .strict();
export type CanvasSummary = z.infer<typeof CanvasSummarySchema>;

export const CanvasDocumentSchema = z
  .object({
    id: IdSchema,
    spaceId: SpaceIdSchema,
    compartmentId: CompartmentIdSchema,
    title: z.string().trim().min(1).max(300),
    kind: CanvasKindSchema.default("freeform"),
    revision: z.number().int().min(1),
    tags: z.array(z.string().trim().min(1).max(64)).max(32).default([]),
    nodes: z.array(CanvasNodeSchema).max(CANVAS_MAX_NODES),
    edges: z.array(CanvasEdgeSchema).max(CANVAS_MAX_EDGES),
    createdAtMs: NonNegativeEpochMsSchema,
    updatedAtMs: NonNegativeEpochMsSchema,
  })
  .strict()
  .superRefine((val, ctx) => validateGraphIntegrity(val.nodes, val.edges, ctx));
export type CanvasDocument = z.infer<typeof CanvasDocumentSchema>;

// --- Patch Operations & HTTP Input Contracts (Zero Client-Supplied Authorship) ---

export const CanvasPatchOpSchema = z.discriminatedUnion("op", [
  z
    .object({
      op: z.literal("upsert_node"),
      node: CanvasNodeInputSchema,
      zIndex: z.number().int().nonnegative().max(100_000).optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal("move_node"),
      nodeId: IdSchema,
      x: z.number().finite(),
      y: z.number().finite(),
      width: z.number().finite().positive().optional(),
      height: z.number().finite().positive().optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal("delete_node"),
      nodeId: IdSchema,
    })
    .strict(),
  z
    .object({
      op: z.literal("upsert_edge"),
      edge: CanvasEdgeInputSchema,
    })
    .strict(),
  z
    .object({
      op: z.literal("delete_edge"),
      edgeId: IdSchema,
    })
    .strict(),
  z
    .object({
      op: z.literal("update_meta"),
      title: z.string().trim().min(1).max(300).optional(),
      kind: CanvasKindSchema.optional(),
      tags: z.array(z.string().trim().min(1).max(64)).max(32).optional(),
    })
    .strict()
    .refine(
      (v) => v.title !== undefined || v.kind !== undefined || v.tags !== undefined,
      "update_meta requires at least one of title, kind, or tags",
    ),
]);
export type CanvasPatchOp = z.infer<typeof CanvasPatchOpSchema>;

export const CreateCanvasHttpBodySchema = z
  .object({
    id: IdSchema.optional(),
    title: z.string().trim().min(1).max(300),
    kind: CanvasKindSchema.optional(),
    tags: z.array(z.string().trim().min(1).max(64)).max(32).optional(),
    nodes: z.array(CanvasNodeInputSchema).max(CANVAS_MAX_NODES).optional(),
    edges: z.array(CanvasEdgeInputSchema).max(CANVAS_MAX_EDGES).optional(),
  })
  .strict()
  .superRefine((val, ctx) => validateGraphIntegrity(val.nodes ?? [], val.edges ?? [], ctx));
export type CreateCanvasHttpBody = z.infer<typeof CreateCanvasHttpBodySchema>;

export const ApplyCanvasPatchHttpBodySchema = z
  .object({
    baseRevision: z.number().int().min(1),
    operations: z.array(CanvasPatchOpSchema).min(1).max(256),
  })
  .strict();
export type ApplyCanvasPatchHttpBody = z.infer<typeof ApplyCanvasPatchHttpBodySchema>;

export const ImportJsonCanvasHttpBodySchema = z
  .object({
    id: IdSchema.optional(),
    title: z.string().trim().min(1).max(300).optional(),
    kind: CanvasKindSchema.optional(),
    tags: z.array(z.string().trim().min(1).max(64)).max(32).optional(),
    canvas: JsonCanvas10FileSchema,
  })
  .strict();
export type ImportJsonCanvasHttpBody = z.infer<typeof ImportJsonCanvasHttpBodySchema>;
