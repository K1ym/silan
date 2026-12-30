import type {
  CanvasBlockTransclusion,
  CanvasEdge,
  CanvasNode,
  CanvasPatchOp,
  NoteBlock,
  NoteDocument,
  PatchNoteBlockResponse,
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
  readonly refBlockId?: string;
  readonly transclusion?: CanvasBlockTransclusion;
  readonly filePath?: string;
  readonly subpath?: string;
  readonly url?: string;
  readonly surfaceSpec?: SurfaceSpecV1;
  readonly surfaceSummary?: string;
}

export const DEGRADED_TRANSCLUSION_LABELS: Readonly<
  Record<Exclude<CanvasBlockTransclusion["status"], "resolved">, { readonly badge: string; readonly detail: string }>
> = {
  access_denied: {
    badge: "无权读取",
    detail: "当前空间没有读取该段落原文的权限，请联系空间所有者确认挂载范围。",
  },
  missing_block: {
    badge: "段落已删除",
    detail: "原笔记中的对应段落已被移除，无法继续写回。",
  },
  missing_note: {
    badge: "原笔记缺失",
    detail: "引用的原始笔记已不存在或已被移除。",
  },
};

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
  transclusions?: Readonly<Record<string, CanvasBlockTransclusion>>,
): InfiniteCanvasNode<CanvasNodeCardData> {
  const kind = resolveNodeKind(node);
  const refNoteId = node.silan?.refNoteId;
  const refBlockId = node.silan?.refBlockId;
  const linkedNote = refNoteId ? notesById.get(refNoteId) : undefined;
  const refSummary = refNoteId ? refNotes[refNoteId] : undefined;
  const transclusion = transclusions?.[node.id];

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
    if (transclusion?.status === "resolved") {
      title = transclusion.noteTitle;
      body = transclusion.content;
    } else if (transclusion) {
      title =
        linkedNote?.title ??
        refSummary?.title ??
        (node.type === "text" && node.text.trim().length > 0 ? node.text : "引用的笔记段落");
      body = DEGRADED_TRANSCLUSION_LABELS[transclusion.status].detail;
    } else if (refBlockId) {
      const matchedBlock = linkedNote?.blocks.find((b) => b.id === refBlockId);
      title = linkedNote?.title ?? refSummary?.title ?? (node.type === "text" ? node.text : "引用动态笔记");
      body =
        matchedBlock?.content ??
        (node.type === "text" && node.text.trim().length > 0 ? node.text : "正在同步原段落内容…");
    } else {
      title = linkedNote?.title ?? refSummary?.title ?? (node.type === "text" ? node.text : "引用动态笔记");
      body =
        linkedNote?.blocks.find((b) => b.content.trim().length > 0)?.content.trim().slice(0, 120) ??
        (refSummary ? `共 ${refSummary.blockCount} 个内容块 · 第 ${refSummary.revision} 版` : "点击右上角打开原稿");
    }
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

  const defaultWidth = kind === "group" ? 420 : kind === "surface" ? 380 : refBlockId ? 320 : 260;
  const defaultHeight = kind === "group" ? 280 : kind === "surface" ? 320 : refBlockId ? 220 : 140;

  return {
    id: node.id,
    kind,
    x: node.x,
    y: node.y,
    width: node.width || defaultWidth,
    height: node.height || defaultHeight,
    label: node.type === "group" ? (node.label ?? "分组") : title ?? body.slice(0, 32),
    color: node.color,
    data: {
      rawNode: node,
      title,
      body,
      refNoteId,
      refBlockId,
      transclusion,
      filePath,
      subpath,
      url,
      surfaceSpec,
      surfaceSummary,
    },
  };
}

export function applyPatchedBlockToTransclusions(
  prev: Readonly<Record<string, CanvasBlockTransclusion>>,
  res: Pick<PatchNoteBlockResponse, "note" | "block">,
): Record<string, CanvasBlockTransclusion> {
  let changed = false;
  const next: Record<string, CanvasBlockTransclusion> = { ...prev };
  for (const [nodeId, entry] of Object.entries(prev)) {
    if (entry.refNoteId !== res.note.id || entry.refBlockId !== res.block.id) continue;
    next[nodeId] = {
      nodeId,
      refNoteId: res.note.id,
      refBlockId: res.block.id,
      status: "resolved",
      noteSpaceId: res.note.spaceId,
      noteTitle: res.note.title,
      noteRevision: res.note.revision,
      blockId: res.block.id,
      kind: res.block.kind,
      headingLevel: res.block.headingLevel,
      content: res.block.content,
      contentHash: res.block.contentHash,
      author: res.block.author,
      actorId: res.block.attribution.actorId,
      blockRevision: res.block.attribution.revision,
      updatedAtMs: res.block.attribution.updatedAtMs,
    };
    changed = true;
  }
  return changed ? next : (prev as Record<string, CanvasBlockTransclusion>);
}

export function applyServerBlockSnapshotToTransclusion(
  prev: Readonly<Record<string, CanvasBlockTransclusion>>,
  nodeId: string,
  block: NoteBlock,
  noteRevision?: number,
): Record<string, CanvasBlockTransclusion> {
  const existing = prev[nodeId];
  if (!existing || existing.status !== "resolved") return prev as Record<string, CanvasBlockTransclusion>;
  return {
    ...prev,
    [nodeId]: {
      ...existing,
      noteRevision: noteRevision ?? existing.noteRevision,
      kind: block.kind,
      headingLevel: block.headingLevel,
      content: block.content,
      contentHash: block.contentHash,
      author: block.author,
      actorId: block.attribution.actorId,
      blockRevision: block.attribution.revision,
      updatedAtMs: block.attribution.updatedAtMs,
    },
  };
}

export const TRANSCLUSION_SYNC_EVENT = "silan:transclusion-updated";

export interface TransclusionSyncEventDetail {
  readonly spaceId: string;
  readonly noteId: string;
  readonly blockId: string;
  readonly affectedCanvasIds: readonly string[];
  readonly sourceInstanceId?: string;
}

export function shouldReloadCanvasForTransclusionSync(
  canvasId: string,
  nodes: readonly CanvasNode[],
  detail: TransclusionSyncEventDetail,
  currentInstanceId?: string,
): boolean {
  if (currentInstanceId && detail.sourceInstanceId === currentInstanceId) return false;
  if (detail.affectedCanvasIds.includes(canvasId)) return true;
  return nodes.some(
    (n) => n.silan?.refNoteId === detail.noteId && n.silan?.refBlockId === detail.blockId,
  );
}

export function buildRefNotesRevisionSignature(
  nodes: readonly CanvasNode[],
  notesById: ReadonlyMap<string, NoteDocument>,
): string {
  const ids = new Set<string>();
  for (const node of nodes) {
    if (node.silan?.refNoteId) ids.add(node.silan.refNoteId);
  }
  return [...ids]
    .sort()
    .map((id) => {
      const n = notesById.get(id);
      return n ? `${id}:${n.revision}:${n.updatedAtMs}` : `${id}:missing`;
    })
    .join("|");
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

export function buildCiteNoteUpsertOp(
  existingCount: number,
  note: NoteDocument,
  refBlock?: Pick<NoteBlock, "id" | "content"> | null,
): CanvasPatchOp {
  const suffix = Date.now().toString(36).slice(-4);
  const rawId = refBlock ? `ref_${note.id}_${refBlock.id}_${suffix}` : `ref_${note.id}_${suffix}`;
  const id = rawId.slice(0, 96);
  const x = 120 + (existingCount % 3) * 300;
  const y = 90 + Math.floor(existingCount / 3) * 200;
  const previewText = refBlock?.content.trim()
    ? refBlock.content.trim().slice(0, 240)
    : note.title;
  return {
    op: "upsert_node",
    node: {
      id,
      type: "text",
      x,
      y,
      width: refBlock ? 320 : 270,
      height: refBlock ? 220 : 150,
      text: previewText,
      silan: refBlock
        ? { refNoteId: note.id, refBlockId: refBlock.id }
        : { refNoteId: note.id },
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
