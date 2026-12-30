import type {
  CanvasEdge,
  CanvasNode,
  CanvasPatchOp,
  NoteDocument,
  SurfaceSpecV1,
} from "@silan/contracts";
import type {
  InfiniteCanvasConnection,
  InfiniteCanvasEdge,
  InfiniteCanvasNode,
  InfiniteCanvasNodeKind,
  InfiniteCanvasNodeMove,
  InfiniteCanvasNodeResize,
  InfiniteCanvasReconnect,
  InfiniteCanvasSelectionDelete,
} from "@silan/ui/patterns";
import type { CanvasRefNoteSummary } from "../transport/api.ts";

export interface CanvasNodeCardData {
  readonly rawNode: CanvasNode;
  readonly title?: string;
  readonly body: string;
  readonly refNoteId?: string;
  readonly filePath?: string;
  readonly subpath?: string;
  readonly url?: string;
  readonly surfaceSpec?: SurfaceSpecV1;
  readonly surfaceSummary?: string;
}

export function resolveNodeKind(node: CanvasNode): InfiniteCanvasNodeKind {
  if (node.type === "group") return "group";
  if (node.silan?.surfaceSpec || node.silan?.refSurfaceId) return "surface";
  if (node.silan?.refNoteId) return "note";
  if (node.type === "file") return "file";
  if (node.type === "link") return "link";
  return "text";
}

export function toInfiniteNode(
  node: CanvasNode,
  notesById: ReadonlyMap<string, NoteDocument>,
  refNotes: Readonly<Record<string, CanvasRefNoteSummary>>,
): InfiniteCanvasNode<CanvasNodeCardData> {
  const kind = resolveNodeKind(node);
  const refNoteId = node.silan?.refNoteId;
  const linkedNote = refNoteId ? notesById.get(refNoteId) : undefined;
  const refSummary = refNoteId ? refNotes[refNoteId] : undefined;

  let title: string | undefined;
  let body = "";
  let filePath: string | undefined;
  let subpath: string | undefined;
  let url: string | undefined;
  let surfaceSpec: SurfaceSpecV1 | undefined;
  let surfaceSummary: string | undefined;

  if (node.type === "group") {
    title = node.label ?? "分组";
    body = title;
  } else if (kind === "surface") {
    const spec = node.silan?.surfaceSpec;
    surfaceSpec = spec;
    title = spec?.title ?? (node.type === "text" ? node.text.slice(0, 48) : "工具卡片");
    surfaceSummary = spec?.summary;
    body =
      spec?.summary ??
      (spec?.primitive?.kind
        ? `结构化视图 · ${spec.primitive.kind}`
        : node.type === "text"
          ? node.text
          : "结构化工具视图");
  } else if (kind === "note") {
    title = linkedNote?.title ?? refSummary?.title ?? (node.type === "text" ? node.text : "引用动态笔记");
    body =
      linkedNote?.blocks.find((b) => b.content.trim().length > 0)?.content.trim().slice(0, 120) ??
      (refSummary ? `共 ${refSummary.blockCount} 个内容块 · 第 ${refSummary.revision} 版` : "点击右上角打开原稿");
  } else if (node.type === "file") {
    filePath = node.file;
    subpath = node.subpath;
    title = node.file.split("/").pop() ?? node.file;
    body = node.subpath ? `${node.file}${node.subpath}` : node.file;
  } else if (node.type === "link") {
    url = node.url;
    try {
      title = new URL(node.url).hostname;
    } catch {
      title = "外部链接";
    }
    body = node.url;
  } else {
    body = node.text;
  }

  return {
    id: node.id,
    kind,
    x: node.x,
    y: node.y,
    width: node.width || (kind === "group" ? 420 : kind === "surface" ? 380 : 260),
    height: node.height || (kind === "group" ? 280 : kind === "surface" ? 320 : 140),
    label: node.type === "group" ? (node.label ?? "分组") : title ?? body.slice(0, 32),
    color: node.color,
    data: {
      rawNode: node,
      title,
      body,
      refNoteId,
      filePath,
      subpath,
      url,
      surfaceSpec,
      surfaceSummary,
    },
  };
}

export function toInfiniteEdges(edges: readonly CanvasEdge[]): InfiniteCanvasEdge[] {
  return edges.map((e) => ({
    id: e.id,
    fromNode: e.fromNode,
    toNode: e.toNode,
    fromSide: e.fromSide,
    toSide: e.toSide,
    label: e.label,
    color: e.color,
  }));
}

export function getSafeExternalHref(url?: string): string | null {
  if (!url) return null;
  return /^https?:\/\//i.test(url) ? url : null;
}

export function buildTextNodeUpsertOp(existingCount: number, rawText: string): CanvasPatchOp {
  const id = `node_${Date.now().toString(36)}`;
  const x = 100 + (existingCount % 4) * 280;
  const y = 80 + Math.floor(existingCount / 4) * 180;
  const text = rawText.trim() || "新的想法卡片";
  return {
    op: "upsert_node",
    node: {
      id,
      type: "text",
      x,
      y,
      width: 260,
      height: 140,
      text,
    },
  };
}

export function buildGroupNodeUpsertOp(existingCount: number, rawLabel: string): {
  readonly op: CanvasPatchOp;
  readonly label: string;
} {
  const id = `grp_${Date.now().toString(36)}`;
  const x = 60 + (existingCount % 3) * 140;
  const y = 60 + Math.floor(existingCount / 3) * 120;
  const label = rawLabel.trim() || "新分组";
  return {
    label,
    op: {
      op: "upsert_node",
      node: {
        id,
        type: "group",
        x,
        y,
        width: 420,
        height: 280,
        label,
      },
    },
  };
}

export function buildCiteNoteUpsertOp(existingCount: number, note: NoteDocument): CanvasPatchOp {
  const id = `ref_${note.id}_${Date.now().toString(36).slice(-4)}`;
  const x = 120 + (existingCount % 3) * 300;
  const y = 90 + Math.floor(existingCount / 3) * 200;
  return {
    op: "upsert_node",
    node: {
      id,
      type: "text",
      x,
      y,
      width: 270,
      height: 150,
      text: note.title,
      silan: { refNoteId: note.id },
    },
  };
}

export function buildMoveNodesOps(moves: readonly InfiniteCanvasNodeMove[]): CanvasPatchOp[] {
  return moves.map((m) => ({
    op: "move_node",
    nodeId: m.id,
    x: Math.round(m.x),
    y: Math.round(m.y),
  }));
}

export function buildResizeNodeOp(resize: InfiniteCanvasNodeResize): CanvasPatchOp {
  return {
    op: "move_node",
    nodeId: resize.id,
    x: Math.round(resize.x),
    y: Math.round(resize.y),
    width: Math.max(120, Math.round(resize.width)),
    height: Math.max(80, Math.round(resize.height)),
  };
}

export function buildConnectEdgeOp(connection: InfiniteCanvasConnection): CanvasPatchOp {
  const edgeId = `edge_${Date.now().toString(36)}`;
  return {
    op: "upsert_edge",
    edge: {
      id: edgeId,
      fromNode: connection.fromNode,
      toNode: connection.toNode,
      ...(connection.fromSide ? { fromSide: connection.fromSide } : {}),
      ...(connection.toSide ? { toSide: connection.toSide } : {}),
    },
  };
}

export function buildReconnectEdgeOp(
  edges: readonly CanvasEdge[],
  reconnect: InfiniteCanvasReconnect,
): CanvasPatchOp {
  const existing = edges.find((e) => e.id === reconnect.edgeId);
  return {
    op: "upsert_edge",
    edge: {
      id: reconnect.edgeId,
      fromNode: reconnect.fromNode,
      toNode: reconnect.toNode,
      ...(reconnect.fromSide ? { fromSide: reconnect.fromSide } : {}),
      ...(reconnect.toSide ? { toSide: reconnect.toSide } : {}),
      ...(existing?.fromEnd ? { fromEnd: existing.fromEnd } : {}),
      ...(existing?.toEnd ? { toEnd: existing.toEnd } : {}),
      ...(existing?.color ? { color: existing.color } : {}),
      ...(existing?.label ? { label: existing.label } : {}),
      ...(existing?.silan?.relationKind
        ? { silan: { relationKind: existing.silan.relationKind } }
        : {}),
    },
  };
}

export function buildEdgeLabelOp(
  edges: readonly CanvasEdge[],
  edgeId: string,
  label: string,
): CanvasPatchOp | null {
  const existing = edges.find((e) => e.id === edgeId);
  if (!existing) return null;
  const trimmed = label.trim();
  return {
    op: "upsert_edge",
    edge: {
      id: existing.id,
      fromNode: existing.fromNode,
      toNode: existing.toNode,
      ...(existing.fromSide ? { fromSide: existing.fromSide } : {}),
      ...(existing.toSide ? { toSide: existing.toSide } : {}),
      ...(existing.fromEnd ? { fromEnd: existing.fromEnd } : {}),
      ...(existing.toEnd ? { toEnd: existing.toEnd } : {}),
      ...(existing.color ? { color: existing.color } : {}),
      ...(trimmed ? { label: trimmed } : {}),
      ...(existing.silan?.relationKind
        ? { silan: { relationKind: existing.silan.relationKind } }
        : {}),
    },
  };
}

export function buildGroupLabelOp(
  nodes: readonly CanvasNode[],
  nodeId: string,
  label: string,
): CanvasPatchOp | null {
  const existing = nodes.find((n) => n.id === nodeId);
  if (!existing || existing.type !== "group") return null;
  return {
    op: "upsert_node",
    node: {
      id: existing.id,
      type: "group",
      x: existing.x,
      y: existing.y,
      width: existing.width,
      height: existing.height,
      ...(existing.color ? { color: existing.color } : {}),
      ...(existing.background ? { background: existing.background } : {}),
      ...(existing.backgroundStyle ? { backgroundStyle: existing.backgroundStyle } : {}),
      label,
    },
  };
}

export function buildDeleteSelectionOps(
  edges: readonly CanvasEdge[],
  selection: InfiniteCanvasSelectionDelete,
): CanvasPatchOp[] {
  const nodeIdSet = new Set(selection.nodeIds);
  const edgeIdsToDelete = new Set(selection.edgeIds);
  for (const edge of edges) {
    if (nodeIdSet.has(edge.fromNode) || nodeIdSet.has(edge.toNode)) {
      edgeIdsToDelete.add(edge.id);
    }
  }
  return [
    ...[...edgeIdsToDelete].map((edgeId) => ({ op: "delete_edge" as const, edgeId })),
    ...selection.nodeIds.map((nodeId) => ({ op: "delete_node" as const, nodeId })),
  ];
}
