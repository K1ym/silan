import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  SurfaceSpecV1Schema,
  type CanvasDocument,
  type CanvasPatchOp,
  type NoteDocument,
} from "@silan/contracts";
import {
  Badge,
  ErrorBanner,
  Icon,
  Input,
  MobileGlassButton,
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
  buildCiteNoteUpsertOp,
  buildConnectEdgeOp,
  buildDeleteSelectionOps,
  buildEdgeLabelOp,
  buildGroupLabelOp,
  buildGroupNodeUpsertOp,
  buildMoveNodesOps,
  buildReconnectEdgeOp,
  buildResizeNodeOp,
  buildTextNodeUpsertOp,
  getSafeExternalHref,
  toInfiniteEdges,
  toInfiniteNode,
  type CanvasNodeCardData,
} from "../lib/canvas-adapter.ts";
import { silanApi, type CanvasRefNoteSummary } from "../transport/api.ts";
import { CanvasInspectorPanel } from "./CanvasInspectorPanel.tsx";
import { SurfaceSpecRunner } from "./SurfaceSpecRunner.tsx";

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
  spaceId,
  spaceName,
  canvas,
  notes,
  hideRightRail = false,
  onCanvasUpdated,
  onCanvasDeleted,
  onOpenNote,
  onBack,
  onToast,
}: CanvasWorkspaceViewProps) {
  const notesById = useMemo(() => new Map(notes.map((n) => [n.id, n])), [notes]);
  const [title, setTitle] = useState(canvas.title);
  const [refNotes, setRefNotes] = useState<Record<string, CanvasRefNoteSummary>>({});
  const [saving, setSaving] = useState(false);
  const [canvasError, setCanvasError] = useState<string | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [rightOpen, setRightOpen] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth >= 1280 : true,
  );
  const [showGrid, setShowGrid] = useState(true);

  const canvasRef = useRef(canvas);
  canvasRef.current = canvas;

  const reloadCanvas = useCallback(async () => {
    setCanvasError(null);
    try {
      const res = await silanApi.getCanvas(spaceId, canvas.id);
      if (res?.canvas && Array.isArray(res.canvas.nodes)) {
        onCanvasUpdated(res.canvas);
      }
      if (res?.refNotes) {
        setRefNotes(res.refNotes);
      }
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
        if (res?.canvas && Array.isArray(res.canvas.nodes)) {
          onCanvasUpdated(res.canvas);
        }
        if (res?.refNotes) {
          setRefNotes(res.refNotes);
        }
      })
      .catch((err) => {
        if (!active) return;
        setCanvasError(err instanceof Error ? err.message : "读取画布最新内容失败");
      });
    return () => {
      active = false;
    };
  }, [spaceId, canvas.id]);

  useEffect(() => {
    setTitle(canvas.title);
  }, [canvas.title]);

  const infiniteNodes = useMemo(
    () => (canvas.nodes ?? []).map((n) => toInfiniteNode(n, notesById, refNotes)),
    [canvas.nodes, notesById, refNotes],
  );

  const infiniteEdges = useMemo(
    () => toInfiniteEdges(canvas.edges ?? []),
    [canvas.edges],
  );

  const applyCanvasPatch = useCallback(
    async (operations: readonly CanvasPatchOp[], successMsg?: string) => {
      if (operations.length === 0) return;
      const latest = canvasRef.current;
      setSaving(true);
      setCanvasError(null);
      try {
        const res = await silanApi.patchCanvas(spaceId, latest.id, {
          baseRevision: latest.revision,
          operations,
        });
        onCanvasUpdated(res.canvas);
        if (successMsg) onToast(successMsg);
      } catch (err) {
        const msg = err instanceof Error ? err.message : "保存画布失败，请重试";
        setCanvasError(msg);
        onToast(`保存画布失败：${msg}`);
      } finally {
        setSaving(false);
      }
    },
    [spaceId, onCanvasUpdated, onToast],
  );

  const handleAddTextNode = useCallback(
    async (rawText: string) => {
      const op = buildTextNodeUpsertOp((canvasRef.current.nodes ?? []).length, rawText);
      await applyCanvasPatch([op], "已添加画布卡片");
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
    async (note: NoteDocument) => {
      const op = buildCiteNoteUpsertOp((canvasRef.current.nodes ?? []).length, note);
      await applyCanvasPatch([op], `已引用《${note.title}》到画布`);
    },
    [applyCanvasPatch],
  );

  const handleMoveNodes = useCallback(
    (moves: readonly InfiniteCanvasNodeMove[]) => {
      void applyCanvasPatch(buildMoveNodesOps(moves));
    },
    [applyCanvasPatch],
  );

  const handleResizeNode = useCallback(
    (resize: InfiniteCanvasNodeResize) => {
      void applyCanvasPatch([buildResizeNodeOp(resize)]);
    },
    [applyCanvasPatch],
  );

  const handleConnect = useCallback(
    (connection: InfiniteCanvasConnection) => {
      void applyCanvasPatch([buildConnectEdgeOp(connection)]);
    },
    [applyCanvasPatch],
  );

  const handleReconnectEdge = useCallback(
    (reconnect: InfiniteCanvasReconnect) => {
      void applyCanvasPatch([buildReconnectEdgeOp(canvasRef.current.edges ?? [], reconnect)]);
    },
    [applyCanvasPatch],
  );

  const handleEdgeLabelChange = useCallback(
    (edgeId: string, label: string) => {
      const op = buildEdgeLabelOp(canvasRef.current.edges ?? [], edgeId, label);
      if (op) void applyCanvasPatch([op]);
    },
    [applyCanvasPatch],
  );

  const handleGroupLabelChange = useCallback(
    (nodeId: string, label: string) => {
      const op = buildGroupLabelOp(canvasRef.current.nodes ?? [], nodeId, label);
      if (op) void applyCanvasPatch([op]);
    },
    [applyCanvasPatch],
  );

  const handleDeleteSelection = useCallback(
    (selection: InfiniteCanvasSelectionDelete) => {
      const ops = buildDeleteSelectionOps(canvasRef.current.edges ?? [], selection);
      if (ops.length === 0) return;
      if (selectedNodeId && selection.nodeIds.includes(selectedNodeId)) {
        setSelectedNodeId(null);
      }
      void applyCanvasPatch(ops, "已删除选中内容");
    },
    [applyCanvasPatch, selectedNodeId],
  );

  const handleTitleCommit = () => {
    const trimmed = title.trim();
    if (!trimmed) {
      setTitle(canvas.title);
      return;
    }
    if (trimmed === canvas.title) return;
    void applyCanvasPatch([{ op: "update_meta", title: trimmed }]);
  };

  const handleExportCanvas = useCallback(async () => {
    setCanvasError(null);
    try {
      const exported = await silanApi.exportCanvas(spaceId, canvas.id);
      const blob = new Blob([JSON.stringify(exported, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      const safeFileName = (canvas.title || "canvas").replace(/[\\/:*?"<>|]+/g, "_");
      anchor.href = url;
      anchor.download = `${safeFileName}.canvas`;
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
      if (onCanvasDeleted) {
        onCanvasDeleted(canvas.id);
      } else {
        onBack();
      }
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
        return (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1 text-micro font-medium text-ink-muted">
                <Icon name="fileText" size="sm" />
                <span>引用动态笔记</span>
              </span>
              {data.refNoteId ? (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenNote(data.refNoteId!);
                  }}
                  className="text-micro font-medium text-accent-text hover:underline cursor-pointer shrink-0"
                >
                  打开原稿 →
                </button>
              ) : null}
            </div>
            {data.title ? (
              <div className="text-ui font-semibold text-ink line-clamp-2">{data.title}</div>
            ) : null}
            <p className="text-caption text-ink-secondary whitespace-pre-wrap break-words line-clamp-4">
              {data.body}
            </p>
          </div>
        );
      }

      if (node.kind === "file") {
        return (
          <div className="space-y-1.5">
            <div className="inline-flex items-center gap-1 text-micro font-medium text-ink-muted">
              <Icon name="file" size="sm" />
              <span>引用文件</span>
            </div>
            <div className="text-ui font-semibold text-ink truncate">{data.title ?? data.filePath}</div>
            <p className="text-micro font-mono text-ink-muted break-all">{data.body}</p>
          </div>
        );
      }

      if (node.kind === "link") {
        const safeHref = getSafeExternalHref(data.url);
        return (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1 text-micro font-medium text-ink-muted">
                <Icon name="link" size="sm" />
                <span>外部链接</span>
              </span>
              {safeHref ? (
                <a
                  href={safeHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={(e) => e.stopPropagation()}
                  className="text-micro font-medium text-accent-text hover:underline inline-flex items-center gap-1 shrink-0"
                >
                  <span>访问</span>
                  <Icon name="externalLink" size={12} />
                </a>
              ) : null}
            </div>
            <div className="text-ui font-semibold text-ink truncate">{data.title}</div>
            <p className="text-micro text-ink-muted break-all line-clamp-2">{data.body}</p>
          </div>
        );
      }

      if (node.kind === "surface") {
        const parsedSpec = data.surfaceSpec
          ? SurfaceSpecV1Schema.safeParse(data.surfaceSpec)
          : null;
        if (parsedSpec?.success) {
          return (
            <div className="nodrag nowheel nopan">
              <SurfaceSpecRunner
                spaceId={spaceId}
                canvasId={canvas.id}
                nodeId={node.id}
                canvasRevision={canvas.revision}
                spec={parsedSpec.data}
                compact
                onSpecUpdated={() => void reloadCanvas()}
                onToast={onToast}
              />
            </div>
          );
        }
        return (
          <div className="space-y-1.5">
            <div className="inline-flex items-center gap-1 text-micro font-medium text-accent-text">
              <Icon name="wrench" size="sm" />
              <span>工具视图</span>
            </div>
            {data.title ? <div className="text-ui font-semibold text-ink">{data.title}</div> : null}
            {data.surfaceSummary ? (
              <p className="text-caption text-ink-secondary">{data.surfaceSummary}</p>
            ) : null}
            <p className="text-micro text-ink-muted whitespace-pre-wrap break-words line-clamp-4">
              {data.body}
            </p>
          </div>
        );
      }

      return (
        <div className="space-y-1.5">
          <div className="inline-flex items-center gap-1 text-micro font-medium text-ink-muted">
            <Icon name="layers" size="sm" />
            <span>画布卡片</span>
          </div>
          <div className="text-ui text-ink whitespace-pre-wrap break-words">
            {data.body || "空白卡片"}
          </div>
        </div>
      );
    },
    [canvas.id, canvas.revision, onOpenNote, onToast, reloadCanvas, spaceId],
  );

  const showRight = rightOpen && !hideRightRail;

  return (
    <div className="h-full w-full flex bg-surface md:bg-studio text-ink overflow-hidden">
      {/* Center Column: Desktop Quiet Strip + Full-Bleed Borderless Mobile Canvas */}
      <div className="flex-1 min-w-0 h-full flex flex-col relative overflow-hidden">
        {/* Desktop Only Top Bar */}
        <header className="hidden md:flex h-12 px-4 items-center justify-between gap-2 shrink-0 select-none">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={onBack}
              className="h-8 px-2 rounded-sm text-ink-secondary hover:text-ink inline-flex items-center gap-2 text-caption font-medium transition-colors cursor-pointer shrink-0"
            >
              <Icon name="arrowLeft" size="md" className="shrink-0" />
              <span className="truncate max-w-[144px]">{spaceName ?? "空间"}</span>
            </button>
            <div className="w-[224px] min-w-0">
              <Input
                variant="ghost"
                size="sm"
                aria-label="画布标题"
                value={title}
                onValueChange={setTitle}
                onBlur={handleTitleCommit}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.currentTarget.blur();
                  }
                }}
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
                type="button"
                aria-label="添加卡片与画布设置"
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

        {/* Genuine Konsta UI v5.6 Liquid Glass Corner Controls on Mobile (< md) */}
        <div className="md:hidden pointer-events-none absolute inset-x-0 top-3 z-20 px-4 flex items-center justify-between">
          <div className="pointer-events-auto">
            <MobileGlassButton ariaLabel="返回空间" onClick={onBack}>
              <Icon name="arrowLeft" size="md" />
            </MobileGlassButton>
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
            <ErrorBanner
              title="画布同步提示"
              message={canvasError}
              onRetry={() => void reloadCanvas()}
              onDismiss={() => setCanvasError(null)}
            />
          </div>
        ) : null}

        {/* CENTER STAGE: Floating White Canvas on Desktop, Full-Bleed Edge-to-Edge on Mobile */}
        <div className="flex-1 min-h-0 px-0 md:px-3 pb-0 md:pb-3 flex">
          <div className="flex-1 min-h-0 rounded-none md:rounded-card bg-surface overflow-hidden relative md:shadow-[var(--shadow-paper)]">
            <InfiniteCanvas
              nodes={infiniteNodes}
              edges={infiniteEdges}
              renderNode={renderCanvasNode}
              onMoveNodes={handleMoveNodes}
              onResizeNode={handleResizeNode}
              onConnect={handleConnect}
              onReconnectEdge={handleReconnectEdge}
              onEdgeLabelChange={handleEdgeLabelChange}
              onGroupLabelChange={handleGroupLabelChange}
              onDeleteSelection={handleDeleteSelection}
              onSelectNode={setSelectedNodeId}
              showGrid={showGrid}
            />
          </div>
        </div>
      </div>

      {/* DETACHED FLOATING RIGHT COMPANION PANEL */}
      <CanvasInspectorPanel
        open={showRight}
        onOpenChange={setRightOpen}
        canvas={canvas}
        infiniteNodes={infiniteNodes}
        notes={notes}
        selectedNodeId={selectedNodeId}
        showGrid={showGrid}
        saving={saving}
        onSelectNode={setSelectedNodeId}
        onAddTextNode={handleAddTextNode}
        onAddGroup={handleAddGroup}
        onCiteNote={handleCiteNote}
        onDeleteNode={(nodeId) => handleDeleteSelection({ nodeIds: [nodeId], edgeIds: [] })}
        onOpenNote={onOpenNote}
        onShowGridChange={setShowGrid}
        onExportCanvas={handleExportCanvas}
        onDeleteCanvas={handleDeleteCanvas}
      />
    </div>
  );
}
