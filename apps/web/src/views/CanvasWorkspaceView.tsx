import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  SurfaceSpecV1Schema,
  type CanvasDocument,
  type CanvasPatchOp,
  type NoteBlock,
  type NoteDocument,
  type PatchNoteBlockResponse,
} from "@silan/contracts";
import {
  Badge,
  Button,
  ErrorBanner,
  Icon,
  Input,
  MobileGlassButton,
  Textarea,
} from "@silan/ui/components";
import {
  InfiniteCanvas,
  type InfiniteCanvasConnection,
  type InfiniteCanvasNode,
  type InfiniteCanvasNodeMove,
  type InfiniteCanvasNodeResize,
  type InfiniteCanvasReconnect,
  type InfiniteCanvasSelectionDelete,
} from "@silan/ui/patterns";
import {
  DEGRADED_TRANSCLUSION_LABELS,
  TRANSCLUSION_SYNC_EVENT,
  applyPatchedBlockToTransclusions,
  applyServerBlockSnapshotToTransclusion,
  buildCiteNoteUpsertOp,
  buildConnectEdgeOp,
  buildDeleteSelectionOps,
  buildEdgeLabelOp,
  buildGroupLabelOp,
  buildGroupNodeUpsertOp,
  buildMoveNodesOps,
  buildReconnectEdgeOp,
  buildRefNotesRevisionSignature,
  buildResizeNodeOp,
  buildTextNodeUpsertOp,
  getSafeExternalHref,
  shouldReloadCanvasForTransclusionSync,
  toInfiniteEdges,
  toInfiniteNode,
  type CanvasNodeCardData,
  type TransclusionSyncEventDetail,
} from "../lib/canvas-adapter.ts";
import { silanApi, type CanvasRefNoteSummary } from "../transport/api.ts";
import {
  extractTransclusionConflict,
  type CanvasBlockTransclusion,
  type CanvasTransclusionConflictPayload,
} from "../transport/canvas-api.ts";
import { isHumanBlockProtectedError } from "../transport/note-revisions-api.ts";
import { CanvasInspectorPanel } from "./CanvasInspectorPanel.tsx";
import { SurfaceSpecRunner } from "./SurfaceSpecRunner.tsx";

interface TransclusionNodeCardProps {
  readonly spaceId: string;
  readonly canvasId: string;
  readonly nodeId: string;
  readonly data: CanvasNodeCardData;
  readonly onOpenNote: (noteId: string) => void;
  readonly onReloadCanvas: () => Promise<void>;
  readonly onPatched: (res: PatchNoteBlockResponse) => void;
  readonly onAdoptServerBlock: (nodeId: string, block: NoteBlock, noteRevision?: number) => void;
  readonly onToast: (msg: string) => void;
}

function TransclusionNodeCard({
  spaceId, canvasId, nodeId, data, onOpenNote, onReloadCanvas, onPatched, onAdoptServerBlock, onToast,
}: TransclusionNodeCardProps) {
  const tr = data.transclusion;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(data.body);
  const [savingEdit, setSavingEdit] = useState(false);
  const [conflict, setConflict] = useState<CanvasTransclusionConflictPayload | null>(null);
  const [editError, setEditError] = useState<string | null>(null);

  useEffect(() => {
    if (!editing && !conflict) setDraft(data.body);
  }, [data.body, editing, conflict]);

  if (tr && tr.status !== "resolved") {
    const info = DEGRADED_TRANSCLUSION_LABELS[tr.status];
    return (
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1 text-micro font-medium text-ink-muted">
            <Icon name={tr.status === "access_denied" ? "lock" : "alertTriangle"} size="sm" />
            <span>实时段落引用</span>
          </span>
          <Badge tone={tr.status === "access_denied" ? "danger" : "confirm"} size="xs">{info.badge}</Badge>
        </div>
        {data.title ? <div className="text-ui font-semibold text-ink line-clamp-2">{data.title}</div> : null}
        <p className="text-caption text-ink-secondary leading-relaxed">{info.detail}</p>
        <div className="nodrag nowheel nopan flex items-center gap-2 pt-1">
          {tr.status === "missing_block" && data.refNoteId ? (
            <Button variant="secondary" size="xs" onClick={() => onOpenNote(data.refNoteId!)}>打开原稿</Button>
          ) : null}
          <Button variant="ghost" size="xs" onClick={() => void onReloadCanvas()}>重新检查</Button>
        </div>
      </div>
    );
  }

  const submitWriteThrough = async (baseBlockRevision: number, baseNoteRevision?: number) => {
    setSavingEdit(true);
    setEditError(null);
    try {
      const res = await silanApi.patchCanvasNodeTransclusion(spaceId, canvasId, nodeId, {
        baseBlockRevision,
        ...(baseNoteRevision !== undefined ? { baseNoteRevision } : {}),
        content: draft,
      });
      setConflict(null);
      setEditing(false);
      onPatched(res);
      onToast("已写回原笔记段落并同步关联画布");
    } catch (err) {
      const conflictPayload = extractTransclusionConflict(err);
      if (conflictPayload) {
        setConflict(conflictPayload);
      } else if (isHumanBlockProtectedError(err)) {
        setEditError("该段落受人类作者保护，当前身份无法直接改写。");
      } else {
        setEditError(err instanceof Error ? err.message : "写回原段落失败，请重试");
      }
    } finally {
      setSavingEdit(false);
    }
  };

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <Icon name="link" size="sm" className="text-accent shrink-0" />
          <span className="text-micro font-medium text-ink-secondary truncate">
            {tr ? tr.noteTitle : (data.title ?? "实时段落引用")}
          </span>
        </div>
        {data.refNoteId ? (
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); onOpenNote(data.refNoteId!); }}
            className="text-micro font-medium text-accent-text hover:underline cursor-pointer shrink-0"
          >
            打开原稿 →
          </button>
        ) : null}
      </div>

      {tr ? (
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone={tr.author === "silan" ? "accent" : "neutral"} size="xs">
            {tr.author === "silan" ? "Silan" : "你"}
          </Badge>
          <Badge tone="neutral" size="xs" className="tabular-nums">段落 v{tr.blockRevision}</Badge>
          <span className="text-micro text-ink-muted tabular-nums">笔记第 {tr.noteRevision} 版</span>
        </div>
      ) : null}

      {editing ? (
        <div className="nodrag nowheel nopan space-y-2">
          <Textarea aria-label="编辑引用段落原文" variant="surface" rows={4} value={draft} onValueChange={setDraft} />
          {editError ? <ErrorBanner title="写回失败" message={editError} onDismiss={() => setEditError(null)} /> : null}
          {conflict ? (
            <div className="rounded-control bg-confirm-surface p-3 space-y-2">
              <div className="text-micro font-semibold text-confirm">
                原段落已被更新（最新段落 v{conflict.actualBlockRevision ?? "?"}）
              </div>
              {conflict.currentBlock ? (
                <div className="rounded-sm bg-surface p-2 text-micro text-ink whitespace-pre-wrap break-words">
                  {conflict.currentBlock.content}
                </div>
              ) : null}
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="secondary"
                  size="xs"
                  disabled={savingEdit}
                  onClick={() => {
                    if (conflict.currentBlock) {
                      onAdoptServerBlock(nodeId, conflict.currentBlock, conflict.actualRevision);
                      setDraft(conflict.currentBlock.content);
                    } else {
                      void onReloadCanvas();
                    }
                    setConflict(null);
                    setEditing(false);
                  }}
                >
                  采用最新原文
                </Button>
                <Button
                  variant="primary"
                  size="xs"
                  disabled={savingEdit || !conflict.actualBlockRevision}
                  onClick={() =>
                    void submitWriteThrough(
                      conflict.actualBlockRevision ?? tr?.blockRevision ?? 1,
                      conflict.actualRevision,
                    )
                  }
                >
                  {savingEdit ? "写回中…" : "重试覆盖"}
                </Button>
              </div>
            </div>
          ) : null}
          <div className="flex items-center gap-2">
            <Button
              variant="primary"
              size="xs"
              disabled={savingEdit || !tr}
              onClick={() => tr && void submitWriteThrough(tr.blockRevision, tr.noteRevision)}
            >
              {savingEdit ? "写回中…" : "写回原段落"}
            </Button>
            <Button
              variant="ghost"
              size="xs"
              disabled={savingEdit}
              onClick={() => { setEditing(false); setConflict(null); setEditError(null); setDraft(data.body); }}
            >
              取消
            </Button>
          </div>
        </div>
      ) : (
        <div className="space-y-2">
          <p className="text-caption text-ink whitespace-pre-wrap break-words leading-relaxed">{data.body}</p>
          {tr ? (
            <div className="nodrag nowheel nopan flex items-center justify-end pt-2 border-t border-hairline">
              <Button
                variant="secondary"
                size="xs"
                onClick={() => { setDraft(tr.content); setConflict(null); setEditError(null); setEditing(true); }}
              >
                <Icon name="pencil" size="sm" />
                编辑原文
              </Button>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}

export interface CanvasWorkspaceViewProps {
  readonly spaceId: string;
  readonly spaceName?: string;
  readonly canvas: CanvasDocument;
  readonly notes: readonly NoteDocument[];
  readonly hideRightRail?: boolean;
  readonly onCanvasUpdated: (next: CanvasDocument) => void;
  readonly onCanvasDeleted?: (canvasId: string) => void;
  readonly onOpenNote: (noteId: string) => void;
  readonly onBack: () => void;
  readonly onToast: (msg: string) => void;
}

export function CanvasWorkspaceView({
  spaceId, spaceName, canvas, notes, hideRightRail = false,
  onCanvasUpdated, onCanvasDeleted, onOpenNote, onBack, onToast,
}: CanvasWorkspaceViewProps) {
  const notesById = useMemo(() => new Map(notes.map((n) => [n.id, n])), [notes]);
  const [title, setTitle] = useState(canvas.title);
  const [refNotes, setRefNotes] = useState<Record<string, CanvasRefNoteSummary>>({});
  const [transclusions, setTransclusions] = useState<Record<string, CanvasBlockTransclusion>>({});
  const [saving, setSaving] = useState(false);
  const [canvasError, setCanvasError] = useState<string | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [rightOpen, setRightOpen] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth >= 1280 : true,
  );
  const [showGrid, setShowGrid] = useState(true);

  const canvasRef = useRef(canvas);
  canvasRef.current = canvas;
  const instanceIdRef = useRef(`cv_inst_${Math.random().toString(36).slice(2, 10)}`);

  const reloadCanvas = useCallback(async () => {
    setCanvasError(null);
    try {
      const res = await silanApi.getCanvas(spaceId, canvas.id);
      if (res?.canvas && Array.isArray(res.canvas.nodes)) onCanvasUpdated(res.canvas);
      if (res?.refNotes) setRefNotes(res.refNotes);
      if (res?.transclusions) setTransclusions(res.transclusions);
    } catch (err) {
      setCanvasError(err instanceof Error ? err.message : "读取画布最新内容失败");
    }
  }, [spaceId, canvas.id, onCanvasUpdated]);

  useEffect(() => {
    let active = true;
    setCanvasError(null);
    void silanApi
      .getCanvas(spaceId, canvas.id)
      .then((res) => {
        if (!active) return;
        if (res?.canvas && Array.isArray(res.canvas.nodes)) onCanvasUpdated(res.canvas);
        if (res?.refNotes) setRefNotes(res.refNotes);
        setTransclusions(res?.transclusions ?? {});
      })
      .catch((err) => {
        if (!active) return;
        setCanvasError(err instanceof Error ? err.message : "读取画布最新内容失败");
      });
    return () => { active = false; };
  }, [spaceId, canvas.id]);

  const refNotesSignature = useMemo(
    () => buildRefNotesRevisionSignature(canvas.nodes ?? [], notesById),
    [canvas.nodes, notesById],
  );
  const prevRefSigRef = useRef(refNotesSignature);
  useEffect(() => {
    if (prevRefSigRef.current === refNotesSignature) return;
    prevRefSigRef.current = refNotesSignature;
    if ((canvasRef.current.nodes ?? []).some((n) => Boolean(n.silan?.refBlockId))) void reloadCanvas();
  }, [refNotesSignature, reloadCanvas]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onExternalSync = (ev: Event) => {
      const detail = (ev as CustomEvent<TransclusionSyncEventDetail>).detail;
      if (
        detail &&
        shouldReloadCanvasForTransclusionSync(
          canvasRef.current.id,
          canvasRef.current.nodes ?? [],
          detail,
          instanceIdRef.current,
        )
      ) {
        void reloadCanvas();
      }
    };
    window.addEventListener(TRANSCLUSION_SYNC_EVENT, onExternalSync);
    return () => window.removeEventListener(TRANSCLUSION_SYNC_EVENT, onExternalSync);
  }, [reloadCanvas]);

  useEffect(() => { setTitle(canvas.title); }, [canvas.title]);

  const infiniteNodes = useMemo(
    () => (canvas.nodes ?? []).map((n) => toInfiniteNode(n, notesById, refNotes, transclusions)),
    [canvas.nodes, notesById, refNotes, transclusions],
  );
  const infiniteEdges = useMemo(() => toInfiniteEdges(canvas.edges ?? []), [canvas.edges]);

  const applyCanvasPatch = useCallback(
    async (operations: readonly CanvasPatchOp[], successMsg?: string, refreshTransclusions = false) => {
      if (operations.length === 0) return;
      const latest = canvasRef.current;
      setSaving(true);
      setCanvasError(null);
      try {
        const res = await silanApi.patchCanvas(spaceId, latest.id, { baseRevision: latest.revision, operations });
        onCanvasUpdated(res.canvas);
        if (refreshTransclusions) await reloadCanvas();
        if (successMsg) onToast(successMsg);
      } catch (err) {
        const msg = err instanceof Error ? err.message : "保存画布失败，请重试";
        setCanvasError(msg);
        onToast(`保存画布失败：${msg}`);
      } finally {
        setSaving(false);
      }
    },
    [spaceId, onCanvasUpdated, onToast, reloadCanvas],
  );

  const handleAddTextNode = useCallback(
    async (rawText: string) => {
      await applyCanvasPatch([buildTextNodeUpsertOp((canvasRef.current.nodes ?? []).length, rawText)], "已添加画布卡片");
    },
    [applyCanvasPatch],
  );

  const handleAddGroup = useCallback(
    async (rawLabel: string) => {
      const { op, label } = buildGroupNodeUpsertOp((canvasRef.current.nodes ?? []).length, rawLabel);
      await applyCanvasPatch([op], `已添加分组框「${label}」`);
    },
    [applyCanvasPatch],
  );

  const handleCiteNote = useCallback(
    async (note: NoteDocument, refBlock?: Pick<NoteBlock, "id" | "content"> | null) => {
      const op = buildCiteNoteUpsertOp((canvasRef.current.nodes ?? []).length, note, refBlock);
      await applyCanvasPatch(
        [op],
        refBlock ? `已嵌入《${note.title}》的实时段落` : `已引用《${note.title}》到画布`,
        Boolean(refBlock),
      );
    },
    [applyCanvasPatch],
  );

  const handleTransclusionPatched = useCallback((res: PatchNoteBlockResponse) => {
    setTransclusions((prev) => applyPatchedBlockToTransclusions(prev, res));
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent<TransclusionSyncEventDetail>(TRANSCLUSION_SYNC_EVENT, {
        detail: {
          spaceId,
          noteId: res.note.id,
          blockId: res.block.id,
          affectedCanvasIds: res.affectedCanvasIds,
          sourceInstanceId: instanceIdRef.current,
        },
      }));
    }
  }, [spaceId]);

  const handleAdoptServerBlock = useCallback((nodeId: string, block: NoteBlock, noteRevision?: number) => {
    setTransclusions((prev) => applyServerBlockSnapshotToTransclusion(prev, nodeId, block, noteRevision));
  }, []);

  const handleMoveNodes = useCallback((moves: readonly InfiniteCanvasNodeMove[]) => void applyCanvasPatch(buildMoveNodesOps(moves)), [applyCanvasPatch]);
  const handleResizeNode = useCallback((resize: InfiniteCanvasNodeResize) => void applyCanvasPatch([buildResizeNodeOp(resize)]), [applyCanvasPatch]);
  const handleConnect = useCallback((conn: InfiniteCanvasConnection) => void applyCanvasPatch([buildConnectEdgeOp(conn)]), [applyCanvasPatch]);
  const handleReconnectEdge = useCallback((rec: InfiniteCanvasReconnect) => void applyCanvasPatch([buildReconnectEdgeOp(canvasRef.current.edges ?? [], rec)]), [applyCanvasPatch]);
  const handleEdgeLabelChange = useCallback((edgeId: string, label: string) => {
    const op = buildEdgeLabelOp(canvasRef.current.edges ?? [], edgeId, label);
    if (op) void applyCanvasPatch([op]);
  }, [applyCanvasPatch]);
  const handleGroupLabelChange = useCallback((nodeId: string, label: string) => {
    const op = buildGroupLabelOp(canvasRef.current.nodes ?? [], nodeId, label);
    if (op) void applyCanvasPatch([op]);
  }, [applyCanvasPatch]);
  const handleDeleteSelection = useCallback((selection: InfiniteCanvasSelectionDelete) => {
    const ops = buildDeleteSelectionOps(canvasRef.current.edges ?? [], selection);
    if (ops.length === 0) return;
    if (selectedNodeId && selection.nodeIds.includes(selectedNodeId)) setSelectedNodeId(null);
    void applyCanvasPatch(ops, "已删除选中内容");
  }, [applyCanvasPatch, selectedNodeId]);

  const handleTitleCommit = () => {
    const trimmed = title.trim();
    if (!trimmed) { setTitle(canvas.title); return; }
    if (trimmed !== canvas.title) void applyCanvasPatch([{ op: "update_meta", title: trimmed }]);
  };

  const handleExportCanvas = useCallback(async () => {
    setCanvasError(null);
    try {
      const exported = await silanApi.exportCanvas(spaceId, canvas.id);
      const url = URL.createObjectURL(new Blob([JSON.stringify(exported, null, 2)], { type: "application/json" }));
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `${(canvas.title || "canvas").replace(/[\\/:*?"<>|]+/g, "_")}.canvas`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      onToast("已导出 JSON Canvas (.canvas) 文件");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "导出失败";
      setCanvasError(msg);
      onToast(`导出失败：${msg}`);
    }
  }, [spaceId, canvas.id, canvas.title, onToast]);

  const handleDeleteCanvas = useCallback(async () => {
    setCanvasError(null);
    try {
      await silanApi.deleteCanvas(spaceId, canvas.id);
      onToast("无边画布已删除");
      if (onCanvasDeleted) onCanvasDeleted(canvas.id);
      else onBack();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "删除失败";
      setCanvasError(msg);
      onToast(`删除画布失败：${msg}`);
    }
  }, [spaceId, canvas.id, onBack, onCanvasDeleted, onToast]);

  const renderCanvasNode = useCallback(
    (node: InfiniteCanvasNode) => {
      const data = node.data as CanvasNodeCardData | undefined;
      if (!data) return null;

      if (node.kind === "note") {
        if (data.refBlockId || data.transclusion) {
          return (
            <TransclusionNodeCard
              spaceId={spaceId}
              canvasId={canvas.id}
              nodeId={node.id}
              data={data}
              onOpenNote={onOpenNote}
              onReloadCanvas={reloadCanvas}
              onPatched={handleTransclusionPatched}
              onAdoptServerBlock={handleAdoptServerBlock}
              onToast={onToast}
            />
          );
        }
        return (
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1 text-micro font-medium text-ink-muted">
                <Icon name="fileText" size="sm" /><span>引用动态笔记</span>
              </span>
              {data.refNoteId ? (
                <button type="button" onClick={(e) => { e.stopPropagation(); onOpenNote(data.refNoteId!); }} className="text-micro font-medium text-accent-text hover:underline cursor-pointer shrink-0">
                  打开原稿 →
                </button>
              ) : null}
            </div>
            {data.title ? <div className="text-ui font-semibold text-ink line-clamp-2">{data.title}</div> : null}
            <p className="text-caption text-ink-secondary whitespace-pre-wrap break-words line-clamp-4">{data.body}</p>
          </div>
        );
      }

      if (node.kind === "file") {
        return (
          <div className="space-y-2">
            <div className="inline-flex items-center gap-1 text-micro font-medium text-ink-muted">
              <Icon name="file" size="sm" /><span>引用文件</span>
            </div>
            <div className="text-ui font-semibold text-ink truncate">{data.title ?? data.filePath}</div>
            <p className="text-micro font-mono text-ink-muted break-all">{data.body}</p>
          </div>
        );
      }

      if (node.kind === "link") {
        const safeHref = getSafeExternalHref(data.url);
        return (
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1 text-micro font-medium text-ink-muted">
                <Icon name="link" size="sm" /><span>外部链接</span>
              </span>
              {safeHref ? (
                <a href={safeHref} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()} className="text-micro font-medium text-accent-text hover:underline inline-flex items-center gap-1 shrink-0">
                  <span>访问</span><Icon name="externalLink" size={12} />
                </a>
              ) : null}
            </div>
            <div className="text-ui font-semibold text-ink truncate">{data.title}</div>
            <p className="text-micro text-ink-muted break-all line-clamp-2">{data.body}</p>
          </div>
        );
      }

      if (node.kind === "surface") {
        const parsedSpec = data.surfaceSpec ? SurfaceSpecV1Schema.safeParse(data.surfaceSpec) : null;
        if (parsedSpec?.success) {
          return (
            <div className="nodrag nowheel nopan">
              <SurfaceSpecRunner
                spaceId={spaceId} canvasId={canvas.id} nodeId={node.id}
                canvasRevision={canvas.revision} spec={parsedSpec.data} compact
                onSpecUpdated={() => void reloadCanvas()} onToast={onToast}
              />
            </div>
          );
        }
        return (
          <div className="space-y-2">
            <div className="inline-flex items-center gap-1 text-micro font-medium text-accent-text">
              <Icon name="wrench" size="sm" /><span>工具视图</span>
            </div>
            {data.title ? <div className="text-ui font-semibold text-ink">{data.title}</div> : null}
            {data.surfaceSummary ? <p className="text-caption text-ink-secondary">{data.surfaceSummary}</p> : null}
            <p className="text-micro text-ink-muted whitespace-pre-wrap break-words line-clamp-4">{data.body}</p>
          </div>
        );
      }

      return (
        <div className="space-y-2">
          <div className="inline-flex items-center gap-1 text-micro font-medium text-ink-muted">
            <Icon name="layers" size="sm" /><span>画布卡片</span>
          </div>
          <div className="text-ui text-ink whitespace-pre-wrap break-words">{data.body || "空白卡片"}</div>
        </div>
      );
    },
    [canvas.id, canvas.revision, handleAdoptServerBlock, handleTransclusionPatched, onOpenNote, onToast, reloadCanvas, spaceId],
  );

  const showRight = rightOpen && !hideRightRail;

  return (
    <div className="h-full w-full flex bg-surface md:bg-studio text-ink overflow-hidden">
      <div className="flex-1 min-w-0 h-full flex flex-col relative overflow-hidden">
        <header className="hidden md:flex h-12 px-4 items-center justify-between gap-2 shrink-0 select-none">
          <div className="flex items-center gap-2 min-w-0">
            <button type="button" onClick={onBack} className="h-8 px-2 rounded-sm text-ink-secondary hover:text-ink inline-flex items-center gap-2 text-caption font-medium transition-colors cursor-pointer shrink-0">
              <Icon name="arrowLeft" size="md" className="shrink-0" />
              <span className="truncate max-w-[144px]">{spaceName ?? "空间"}</span>
            </button>
            <div className="w-[224px] min-w-0">
              <Input
                variant="ghost" size="sm" aria-label="画布标题"
                value={title} onValueChange={setTitle} onBlur={handleTitleCommit}
                onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
                inputClassName="font-medium text-ink"
              />
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <Badge tone="neutral" size="xs" className="tabular-nums">
              {saving ? "保存中…" : `第 ${canvas.revision} 版 · ${canvas.nodes.length} 节点`}
            </Badge>
            {!hideRightRail ? (
              <button
                type="button" aria-label="添加卡片与画布设置"
                onClick={() => setRightOpen((v) => !v)}
                className={`size-8 rounded-sm inline-flex items-center justify-center transition-colors cursor-pointer ${
                  rightOpen ? "bg-surface-active text-ink" : "text-ink-secondary hover:text-ink hover:bg-surface-hover"
                }`}
              >
                <Icon name="panelRight" size="md" />
              </button>
            ) : null}
          </div>
        </header>

        <div className="md:hidden pointer-events-none absolute inset-x-0 top-3 z-20 px-4 flex items-center justify-between">
          <div className="pointer-events-auto">
            <MobileGlassButton ariaLabel="返回空间" onClick={onBack}><Icon name="arrowLeft" size="md" /></MobileGlassButton>
          </div>
          {!hideRightRail ? (
            <div className="pointer-events-auto">
              <MobileGlassButton ariaLabel="添加卡片与画布设置" onClick={() => setRightOpen((v) => !v)}>
                <Icon name="plus" size="md" />
              </MobileGlassButton>
            </div>
          ) : null}
        </div>

        {canvasError ? (
          <div className="px-4 pb-2 shrink-0">
            <ErrorBanner title="画布同步提示" message={canvasError} onRetry={() => void reloadCanvas()} onDismiss={() => setCanvasError(null)} />
          </div>
        ) : null}

        <div className="flex-1 min-h-0 px-0 md:px-3 pb-0 md:pb-3 flex">
          <div className="flex-1 min-h-0 rounded-none md:rounded-card bg-surface overflow-hidden relative md:shadow-[var(--shadow-paper)]">
            <InfiniteCanvas
              nodes={infiniteNodes} edges={infiniteEdges} renderNode={renderCanvasNode}
              onMoveNodes={handleMoveNodes} onResizeNode={handleResizeNode}
              onConnect={handleConnect} onReconnectEdge={handleReconnectEdge}
              onEdgeLabelChange={handleEdgeLabelChange} onGroupLabelChange={handleGroupLabelChange}
              onDeleteSelection={handleDeleteSelection} onSelectNode={setSelectedNodeId}
              showGrid={showGrid}
            />
          </div>
        </div>
      </div>

      <CanvasInspectorPanel
        open={showRight} onOpenChange={setRightOpen} canvas={canvas}
        infiniteNodes={infiniteNodes} notes={notes} selectedNodeId={selectedNodeId}
        showGrid={showGrid} saving={saving} onSelectNode={setSelectedNodeId}
        onAddTextNode={handleAddTextNode} onAddGroup={handleAddGroup} onCiteNote={handleCiteNote}
        onDeleteNode={(nodeId) => handleDeleteSelection({ nodeIds: [nodeId], edgeIds: [] })}
        onOpenNote={onOpenNote} onShowGridChange={setShowGrid}
        onExportCanvas={handleExportCanvas} onDeleteCanvas={handleDeleteCanvas}
      />
    </div>
  );
}
