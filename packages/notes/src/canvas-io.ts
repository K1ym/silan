import {
  JsonCanvas10FileSchema,
  type CanvasDocument,
  type CanvasEdge,
  type CanvasEdgeInput,
  type CanvasKind,
  type CanvasNode,
  type CanvasNodeInput,
  type JsonCanvas10File,
} from "../../contracts/src/v055-canvas.ts";
import { surfaceSpecToCleanMarkdown, type SurfaceSpecV1 } from "../../contracts/src/v055-surface.ts";
import type { NoteBlockAuthor } from "../../contracts/src/v03-cognition.ts";
import { NoteValidationError } from "./types.ts";

export interface ImportJsonCanvasInput {
  id?: string;
  spaceId: string;
  compartmentId: string;
  title?: string;
  kind?: CanvasKind;
  tags?: readonly string[];
  canvas: unknown;
  author: NoteBlockAuthor;
  actorId: string;
  strictCompartmentId?: string | null;
  excludedCompartmentIds?: readonly string[];
  nowMs?: number;
}

export interface NormalizedCanvasImportDraft {
  id?: string;
  spaceId: string;
  compartmentId: string;
  title: string;
  kind: CanvasKind;
  tags: string[];
  nodes: CanvasNodeInput[];
  edges: CanvasEdgeInput[];
  author: NoteBlockAuthor;
  actorId: string;
  strictCompartmentId?: string | null;
  excludedCompartmentIds?: readonly string[];
  nowMs?: number;
}

function sanitizeImportedSurfaceSpec(spec: SurfaceSpecV1, targetSpaceId: string): SurfaceSpecV1 {
  let nextBinding = spec.binding;
  if (nextBinding && nextBinding.spaceId !== undefined && nextBinding.spaceId !== targetSpaceId) {
    const { spaceId: _dropped, ...rest } = nextBinding;
    nextBinding = rest;
  }

  let nextProvenance = spec.provenance;
  if (nextProvenance && nextProvenance.spaceId !== undefined && nextProvenance.spaceId !== targetSpaceId) {
    const { spaceId: _dropped, ...rest } = nextProvenance;
    nextProvenance = Object.keys(rest).length > 0 ? rest : undefined;
  }

  if (nextBinding === spec.binding && nextProvenance === spec.provenance) return spec;
  const out: SurfaceSpecV1 = { ...spec };
  if (nextBinding !== undefined) out.binding = nextBinding;
  else delete out.binding;
  if (nextProvenance !== undefined) out.provenance = nextProvenance;
  else delete out.provenance;
  return out;
}

function stripNodeServerFields(node: CanvasNode, targetSpaceId: string): CanvasNodeInput {
  const sanitizedSurface =
    node.silan?.surfaceSpec !== undefined
      ? sanitizeImportedSurfaceSpec(node.silan.surfaceSpec, targetSpaceId)
      : undefined;
  const safeRefSpaceId =
    node.silan?.refSpaceId !== undefined && node.silan.refSpaceId === targetSpaceId
      ? node.silan.refSpaceId
      : undefined;
  const cleanSilan = node.silan
    ? {
        ...(node.silan.refNoteId !== undefined ? { refNoteId: node.silan.refNoteId } : {}),
        ...(node.silan.refNoteId !== undefined && node.silan.refBlockId !== undefined
          ? { refBlockId: node.silan.refBlockId }
          : {}),
        ...(node.silan.refSurfaceId !== undefined ? { refSurfaceId: node.silan.refSurfaceId } : {}),
        ...(safeRefSpaceId !== undefined ? { refSpaceId: safeRefSpaceId } : {}),
        ...(node.silan.sourceRef !== undefined ? { sourceRef: node.silan.sourceRef } : {}),
        ...(sanitizedSurface !== undefined ? { surfaceSpec: sanitizedSurface } : {}),
      }
    : undefined;
  const hasSilan = cleanSilan !== undefined && Object.keys(cleanSilan).length > 0;

  const base = {
    id: node.id,
    x: node.x,
    y: node.y,
    width: node.width,
    height: node.height,
    ...(node.color !== undefined ? { color: node.color } : {}),
    ...(hasSilan ? { silan: cleanSilan } : {}),
  };

  switch (node.type) {
    case "text": {
      const text =
        node.text.trim().length === 0 && cleanSilan?.surfaceSpec
          ? surfaceSpecToCleanMarkdown(cleanSilan.surfaceSpec)
          : node.text;
      return { ...base, type: "text", text };
    }
    case "file":
      return {
        ...base,
        type: "file",
        file: node.file,
        ...(node.subpath !== undefined ? { subpath: node.subpath } : {}),
      };
    case "link":
      return { ...base, type: "link", url: node.url };
    case "group":
      return {
        ...base,
        type: "group",
        ...(node.label !== undefined ? { label: node.label } : {}),
        ...(node.background !== undefined ? { background: node.background } : {}),
        ...(node.backgroundStyle !== undefined ? { backgroundStyle: node.backgroundStyle } : {}),
      };
  }
}

function stripEdgeServerFields(edge: CanvasEdge): CanvasEdgeInput {
  const cleanSilan =
    edge.silan?.relationKind !== undefined ? { relationKind: edge.silan.relationKind } : undefined;
  return {
    id: edge.id,
    fromNode: edge.fromNode,
    toNode: edge.toNode,
    ...(edge.fromSide !== undefined ? { fromSide: edge.fromSide } : {}),
    ...(edge.toSide !== undefined ? { toSide: edge.toSide } : {}),
    ...(edge.fromEnd !== undefined ? { fromEnd: edge.fromEnd } : {}),
    ...(edge.toEnd !== undefined ? { toEnd: edge.toEnd } : {}),
    ...(edge.color !== undefined ? { color: edge.color } : {}),
    ...(edge.label !== undefined ? { label: edge.label } : {}),
    ...(cleanSilan ? { silan: cleanSilan } : {}),
  };
}

/** Exports a canonical `CanvasDocument` as a validated Obsidian JSON Canvas 1.0 `.canvas` object. */
export function canvasDocumentToJsonCanvas10(canvas: CanvasDocument): JsonCanvas10File {
  const exported: JsonCanvas10File = {
    nodes: canvas.nodes.map((node) => {
      if (node.type === "text" && node.text.trim().length === 0 && node.silan?.surfaceSpec) {
        return { ...node, text: surfaceSpecToCleanMarkdown(node.silan.surfaceSpec) };
      }
      return node;
    }),
    edges: canvas.edges,
    silan: {
      schemaVersion: 1,
      title: canvas.title,
      kind: canvas.kind,
      ...(canvas.tags.length > 0 ? { tags: [...canvas.tags] } : {}),
    },
  };
  return JsonCanvas10FileSchema.parse(exported);
}

/**
 * Parses and normalizes an Obsidian JSON Canvas 1.0 payload for safe server-side import.
 * Strictly validates URLs, relative file paths, graph integrity, and embedded SurfaceSpecV1,
 * while stripping imported `author`/`actorId`/`nodeRevision`/`edgeRevision` so server authorship always wins.
 */
export function parseJsonCanvas10ForImport(input: ImportJsonCanvasInput): NormalizedCanvasImportDraft {
  const parsed = JsonCanvas10FileSchema.safeParse(input.canvas);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new NoteValidationError(
      `InvalidJsonCanvas10: ${issue?.path.join(".") || "canvas"} ${issue?.message ?? "validation failed"}`,
    );
  }
  const file = parsed.data;
  const title = (input.title ?? file.silan?.title ?? "Untitled Canvas").trim();
  if (!title) throw new NoteValidationError("Canvas title must be non-empty");
  const kind: CanvasKind = input.kind ?? file.silan?.kind ?? "freeform";
  const tags = [...(input.tags ?? file.silan?.tags ?? [])];

  return {
    id: input.id,
    spaceId: input.spaceId,
    compartmentId: input.compartmentId,
    title,
    kind,
    tags,
    nodes: file.nodes.map((node) => stripNodeServerFields(node, input.spaceId)),
    edges: file.edges.map(stripEdgeServerFields),
    author: input.author,
    actorId: input.actorId,
    ...(input.strictCompartmentId !== undefined ? { strictCompartmentId: input.strictCompartmentId } : {}),
    ...(input.excludedCompartmentIds !== undefined ? { excludedCompartmentIds: input.excludedCompartmentIds } : {}),
    nowMs: input.nowMs,
  };
}
