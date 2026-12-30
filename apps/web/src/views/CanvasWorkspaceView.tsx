import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  addEdge,
  Background,
  Controls,
  Handle,
  Position,
  ReactFlow,
  useEdgesState,
  useNodesState,
  useReactFlow,
  type Connection,
  type Edge,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import type { CanvasDocument, CanvasNode, NoteDocument } from "@silan/contracts";
import { Button, FloatingSidePanel, Icon, MobileGlassButton, Switch } from "@silan/ui";
import { silanApi } from "../transport/api.ts";
import { RightRailPortal } from "./RightRailPortal.tsx";

type CanvasInspectorTab = "add" | "nodes" | "style" | "info";

export interface CanvasWorkspaceViewProps {
  readonly spaceId: string;
  readonly spaceName?: string;
  readonly canvas: CanvasDocument;
  readonly notes: readonly NoteDocument[];
  readonly hideRightRail?: boolean;
  readonly onCanvasUpdated: (next: CanvasDocument) => void;
  readonly onOpenNote: (noteId: string) => void;
  readonly onBack: () => void;
  readonly onToast: (msg: string) => void;
}

interface SilanFlowNodeData extends Record<string, unknown> {
  readonly title?: string;
  readonly label: string;
  readonly kind: "note_ref" | "text" | "group" | "file" | "link";
  readonly refNoteId?: string;
  readonly onOpenRefNote?: (noteId: string) => void;
}

function SilanCanvasCardNode({ data }: NodeProps<Node<SilanFlowNodeData>>) {
  const isNoteRef = data.kind === "note_ref" && Boolean(data.refNoteId);
  return (
    <div
      className="min-w-[208px] max-w-[248px] sm:min-w-[240px] sm:max-w-[304px] rounded-card bg-surface p-4 text-left transition-shadow"
      style={{ boxShadow: "var(--shadow-card)" }}
    >
      <Handle type="target" position={Position.Left} className="w-2 h-2 bg-accent border-0" />
      <div className="flex items-center justify-between gap-2 mb-2">
        <span className="inline-flex items-center gap-1 text-micro font-medium text-ink-muted">
          <Icon name={isNoteRef ? "fileText" : "layers"} size="sm" />
          {isNoteRef ? "引用动态笔记" : "画布卡片"}
        </span>
        {isNoteRef && data.refNoteId && data.onOpenRefNote ? (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              data.onOpenRefNote?.(data.refNoteId!);
            }}
            className="text-micro font-medium text-accent-text hover:underline cursor-pointer shrink-0"
          >
            打开原稿 →
          </button>
        ) : null}
      </div>
      {data.title ? (
        <div className="text-ui font-semibold text-ink mb-1">{data.title}</div>
      ) : null}
      <div className={`whitespace-pre-wrap break-words line-clamp-3 ${data.title ? "text-caption text-ink-secondary" : "text-ui text-ink"}`}>
        {data.label || "空白卡片"}
      </div>
      <Handle type="source" position={Position.Right} className="w-2 h-2 bg-accent border-0" />
    </div>
  );
}

const NODE_TYPES = { silanCard: SilanCanvasCardNode };

// @xyflow/react v13 parses plain numbers as pixels (0.24 => 0px!), so use explicit pixel padding!
const CANVAS_FIT_VIEW_OPTIONS = {
  padding: { x: 24, y: 36 },
  minZoom: 0.2,
  maxZoom: 1,
} as const;

/**
 * Muse-inspired Mobile Spatial Navigator:
 * Instead of shrinking 390px canvases down to 40% unreadable ant-text, focuses
 * on the active card at crisp ~0.88x readable zoom with one-tap card switching
 * pills right above the single floating Silan bar, plus a quick Overview toggle.
 */
function CanvasMobileNavigator({
  nodes,
  overviewMode,
  onToggleOverview,
}: {
  readonly nodes: readonly Node<SilanFlowNodeData>[];
  readonly overviewMode: boolean;
  readonly onToggleOverview: () => void;
}) {
  const { setCenter, fitView } = useReactFlow();
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const initializedRef = useRef(false);

  const focusNode = useCallback(
    (node: Node<SilanFlowNodeData>, duration = 260) => {
      setFocusedId(node.id);
      void setCenter(node.position.x + 150, node.position.y + 65, {
        zoom: 0.86,
        duration,
      });
    },
    [setCenter],
  );

  useEffect(() => {
    if (typeof window === "undefined" || window.innerWidth >= 768) return;
    if (nodes.length === 0) return;
    if (overviewMode) {
      void fitView({ padding: { x: 24, y: 80 }, duration: 240, maxZoom: 0.95 });
      return;
    }
    const first = nodes[0];
    if (!first) return;
    const timer = window.setTimeout(() => {
      focusNode(first, initializedRef.current ? 240 : 0);
      initializedRef.current = true;
    }, 60);
    return () => window.clearTimeout(timer);
  }, [fitView, focusNode, nodes.length, overviewMode]);

  if (nodes.length === 0) return null;

  return (
    <div className="md:hidden pointer-events-none absolute inset-x-0 bottom-20 z-20 px-4">
      <div className="pointer-events-auto flex items-center gap-2 overflow-x-auto pb-1">
        <button
          type="button"
          onClick={onToggleOverview}
          aria-label={overviewMode ? "聚焦单卡" : "全览画布"}
          className={`h-8 px-3 rounded-pill text-micro font-medium shrink-0 inline-flex items-center gap-1 transition-colors cursor-pointer ${
            overviewMode
              ? "bg-accent text-accent-fg"
              : "silan-glass-dock text-ink"
          }`}
        >
          <Icon name={overviewMode ? "minimize" : "maximize"} size="sm" />
          <span>{overviewMode ? "聚焦" : "总览"}</span>
        </button>
        {nodes.map((node) => {
          const active = !overviewMode && (focusedId ?? nodes[0]?.id) === node.id;
          const label = node.data.title ?? node.data.label.slice(0, 14);
          return (
            <button
              key={node.id}
              type="button"
              onClick={() => {
                if (overviewMode) onToggleOverview();
                focusNode(node, 260);
              }}
              className={`h-8 px-3 rounded-pill text-micro max-w-[160px] truncate shrink-0 transition-colors cursor-pointer ${
                active
                  ? "bg-accent-soft text-accent-text font-semibold shadow-[var(--shadow-card)]"
                  : "silan-glass-dock text-ink-secondary hover:text-ink"
              }`}
            >
              {label || "卡片"}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function toFlowNode(node: CanvasNode, notesById: Map<string, NoteDocument>, onOpenNote: (id: string) => void): Node<SilanFlowNodeData> {
  const refNoteId = node.silan?.refNoteId;
  const linkedNote = refNoteId ? notesById.get(refNoteId) : undefined;
  let title: string | undefined;
  let label = "";
  let kind: SilanFlowNodeData["kind"] = "text";

  if (linkedNote) {
    kind = "note_ref";
    title = linkedNote.title;
    label = linkedNote.blocks.find((b) => b.content.trim().length > 0)?.content.trim().slice(0, 96) ?? "点击右上角打开原稿";
  } else if (node.type === "text") {
    label = node.text;
    kind = refNoteId ? "note_ref" : "text";
  } else if (node.type === "group") {
    label = node.label ?? "分组";
    kind = "group";
  } else if (node.type === "file") {
    label = node.file;
    kind = "file";
  } else {
    label = node.url;
    kind = "link";
  }

  return {
    id: node.id,
    type: "silanCard",
    position: { x: node.x, y: node.y },
    data: {
      title,
      label,
      kind,
      refNoteId,
      onOpenRefNote: onOpenNote,
    },
  };
}

export function CanvasWorkspaceView({
  spaceId,
  spaceName,
  canvas,
  notes,
  hideRightRail = false,
  onCanvasUpdated,
  onOpenNote,
  onBack,
  onToast,
}: CanvasWorkspaceViewProps) {
  const notesById = useMemo(() => new Map(notes.map((n) => [n.id, n])), [notes]);
  const [title, setTitle] = useState(canvas.title);
  const [saving, setSaving] = useState(false);
  const [rightOpen, setRightOpen] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth >= 1280 : true,
  );
  const [inspectorTab, setInspectorTab] = useState<CanvasInspectorTab>("add");
  const [showGrid, setShowGrid] = useState(true);
  const [newCardText, setNewCardText] = useState("");
  const [mobileOverview, setMobileOverview] = useState(false);

  const initialNodes = useMemo(
    () => canvas.nodes.map((n) => toFlowNode(n, notesById, onOpenNote)),
    [canvas.nodes, notesById, onOpenNote],
  );
  const initialEdges = useMemo<Edge[]>(
    () =>
      canvas.edges.map((e) => ({
        id: e.id,
        source: e.fromNode,
        target: e.toNode,
        label: e.label,
      })),
    [canvas.edges],
  );

  const [nodes, setNodes, onNodesChange] = useNodesState<Node<SilanFlowNodeData>>(initialNodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>(initialEdges);

  useEffect(() => {
    let active = true;
    void silanApi
      .getCanvas(spaceId, canvas.id)
      .then((res) => {
        if (active && res?.canvas && Array.isArray(res.canvas.nodes)) {
          onCanvasUpdated(res.canvas);
        }
      })
      .catch(() => {
        // Keep current canvas state if detail fetch is unavailable
      });
    return () => {
      active = false;
    };
  }, [spaceId, canvas.id]);

  useEffect(() => {
    setTitle(canvas.title);
    setNodes((canvas.nodes ?? []).map((n) => toFlowNode(n, notesById, onOpenNote)));
    setEdges(
      (canvas.edges ?? []).map((e) => ({
        id: e.id,
        source: e.fromNode,
        target: e.toNode,
        label: e.label,
      })),
    );
  }, [canvas, notesById, onOpenNote, setNodes, setEdges]);

  const applyCanvasPatch = useCallback(
    async (
      operations: Parameters<typeof silanApi.patchCanvas>[2]["operations"],
      successMsg?: string,
    ) => {
      setSaving(true);
      try {
        const res = await silanApi.patchCanvas(spaceId, canvas.id, {
          baseRevision: canvas.revision,
          operations,
        });
        onCanvasUpdated(res.canvas);
        if (successMsg) onToast(successMsg);
      } catch (err) {
        onToast(`保存画布失败：${err instanceof Error ? err.message : "请重试"}`);
      } finally {
        setSaving(false);
      }
    },
    [spaceId, canvas.id, canvas.revision, onCanvasUpdated, onToast],
  );

  const handleAddTextNode = async (textOverride?: string) => {
    const id = `node_${Date.now().toString(36)}`;
    const x = 100 + (nodes.length % 4) * 280;
    const y = 80 + Math.floor(nodes.length / 4) * 180;
    const text = (textOverride ?? newCardText).trim() || "新的想法卡片";
    await applyCanvasPatch(
      [
        {
          op: "upsert_node",
          node: {
            id,
            type: "text",
            x,
            y,
            width: 260,
            height: 130,
            text,
          },
        },
      ],
      "已添加画布卡片",
    );
    setNewCardText("");
    if (typeof window !== "undefined" && window.innerWidth < 1024) setRightOpen(false);
  };

  const handleCiteNote = async (note: NoteDocument) => {
    const id = `ref_${note.id}_${Date.now().toString(36).slice(-4)}`;
    const x = 120 + (nodes.length % 3) * 300;
    const y = 90 + Math.floor(nodes.length / 3) * 200;
    await applyCanvasPatch(
      [
        {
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
        },
      ],
      `已引用《${note.title}》到画布`,
    );
    if (typeof window !== "undefined" && window.innerWidth < 1024) setRightOpen(false);
  };

  const handleNodeDragStop = (_event: unknown, dragged: Node) => {
    const existing = canvas.nodes.find((n) => n.id === dragged.id);
    if (!existing) return;
    void applyCanvasPatch([
      {
        op: "upsert_node",
        node: {
          ...existing,
          x: Math.round(dragged.position.x),
          y: Math.round(dragged.position.y),
        },
      },
    ]);
  };

  const handleConnect = (connection: Connection) => {
    if (!connection.source || !connection.target) return;
    const edgeId = `edge_${Date.now().toString(36)}`;
    setEdges((eds) => addEdge({ ...connection, id: edgeId }, eds));
    void applyCanvasPatch([
      {
        op: "upsert_edge",
        edge: {
          id: edgeId,
          fromNode: connection.source,
          toNode: connection.target,
        },
      },
    ]);
  };

  const handleTitleBlur = () => {
    const trimmed = title.trim();
    if (!trimmed || trimmed === canvas.title) return;
    void applyCanvasPatch([{ op: "set_title", title: trimmed }]);
  };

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
              className="h-8 px-2 rounded-sm text-ink-secondary hover:text-ink inline-flex items-center gap-2 text-caption font-medium transition-colors cursor-pointer"
            >
              <Icon name="arrowLeft" size="md" className="shrink-0" />
              <span className="truncate max-w-[144px]">{spaceName ?? "空间"}</span>
            </button>
            <input
              type="text"
              aria-label="画布标题"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              onBlur={handleTitleBlur}
              className="text-caption font-medium text-ink-secondary bg-transparent outline-none truncate max-w-[224px]"
            />
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <span className="text-micro text-ink-muted">
              {saving ? "保存中…" : `第 ${canvas.revision} 版 · ${canvas.nodes.length} 节点`}
            </span>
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

        {/* CENTER STAGE: Floating White Canvas on Desktop, Full-Bleed Edge-to-Edge on Mobile */}
        <div className="flex-1 min-h-0 px-0 md:px-3 pb-0 md:pb-3 flex">
          <div className="silan-flow flex-1 min-h-0 rounded-none md:rounded-card bg-surface overflow-hidden relative md:shadow-[var(--shadow-paper)]">
            <ReactFlow
              nodes={nodes}
              edges={edges}
              nodeTypes={NODE_TYPES}
              onNodesChange={onNodesChange}
              onEdgesChange={onEdgesChange}
              onNodeDragStop={handleNodeDragStop}
              onConnect={handleConnect}
              minZoom={0.2}
              fitView
              fitViewOptions={CANVAS_FIT_VIEW_OPTIONS}
              proOptions={{ hideAttribution: true }}
            >
              {showGrid ? <Background gap={24} size={1} /> : null}
              <Controls
                className="!hidden md:!flex"
                position="bottom-right"
                showInteractive={false}
                fitViewOptions={CANVAS_FIT_VIEW_OPTIONS}
              />
              <CanvasMobileNavigator
                nodes={nodes}
                overviewMode={mobileOverview}
                onToggleOverview={() => setMobileOverview((v) => !v)}
              />
            </ReactFlow>
          </div>
        </div>
      </div>

      {/* DETACHED FLOATING RIGHT COMPANION PANEL */}
      <RightRailPortal>
        <FloatingSidePanel
          open={showRight}
          onOpenChange={setRightOpen}
          title="画布卡片与设置"
          width="sm"
        >
        <div className="h-full flex flex-col px-4 pt-4 pb-6 select-none overflow-y-auto">
          <div className="flex items-center justify-between gap-2 pb-3 border-b border-hairline shrink-0">
            <div className="flex items-center gap-4 text-caption">
              {(
                [
                  ["add", "添加"],
                  ["nodes", "节点"],
                  ["style", "样式"],
                  ["info", "信息"],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setInspectorTab(id)}
                  className={`cursor-pointer transition-colors ${
                    inspectorTab === id
                      ? "text-ink font-semibold"
                      : "text-ink-muted hover:text-ink-secondary"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <Button
              variant="ghost"
              size="icon"
              aria-label="关闭画布右侧栏"
              onClick={() => setRightOpen(false)}
            >
              <Icon name="x" size="sm" />
            </Button>
          </div>

          <div className="pt-4 space-y-6">
            {inspectorTab === "add" ? (
              <>
                <div className="space-y-3">
                  <div className="text-caption font-medium text-ink-secondary">新增文字卡片</div>
                  <textarea
                    value={newCardText}
                    onChange={(e) => setNewCardText(e.target.value)}
                    rows={3}
                    placeholder="记下一条想法或结论…"
                    className="w-full rounded-control bg-recessed p-3 text-caption text-ink placeholder:text-ink-muted outline-none resize-none focus:ring-1 focus:ring-accent"
                  />
                  <Button
                    variant="primary"
                    size="sm"
                    className="w-full justify-center"
                    disabled={saving || !newCardText.trim()}
                    onClick={() => void handleAddTextNode()}
                  >
                    <Icon name="plus" size="sm" />
                    放到画布
                  </Button>
                </div>

                <div className="space-y-2">
                  <div className="text-caption font-medium text-ink-secondary">引用本空间动态笔记</div>
                  {notes.length === 0 ? (
                    <div className="rounded-control bg-recessed p-4 text-center text-caption text-ink-muted">
                      本空间暂无动态笔记
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {notes.map((n) => (
                        <button
                          key={n.id}
                          type="button"
                          onClick={() => void handleCiteNote(n)}
                          className="w-full px-3 py-2 rounded-control bg-recessed hover:bg-surface-hover flex items-center justify-between gap-2 text-left text-caption text-ink transition-colors cursor-pointer"
                        >
                          <span className="inline-flex items-center gap-2 min-w-0">
                            <Icon name="fileText" size="sm" className="text-ink-muted shrink-0" />
                            <span className="truncate">{n.title}</span>
                          </span>
                          <Icon name="plus" size="sm" className="text-accent shrink-0" />
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </>
            ) : inspectorTab === "nodes" ? (
              <div className="space-y-2">
                {nodes.length === 0 ? (
                  <p className="text-caption text-ink-muted">画布还没有节点</p>
                ) : (
                  nodes.map((node) => (
                    <button
                      key={node.id}
                      type="button"
                      onClick={() => {
                        if (node.data.refNoteId) onOpenNote(node.data.refNoteId);
                      }}
                      className="w-full px-3 py-2 rounded-control bg-recessed hover:bg-surface-hover flex items-center gap-2 text-left text-caption text-ink transition-colors cursor-pointer"
                    >
                      <Icon name={node.data.refNoteId ? "fileText" : "layers"} size="sm" className="text-ink-muted shrink-0" />
                      <span className="truncate">{node.data.title ?? node.data.label}</span>
                    </button>
                  ))
                )}
              </div>
            ) : inspectorTab === "style" ? (
              <div className="space-y-4">
                <div className="flex items-center justify-between py-1">
                  <span className="text-caption font-medium text-ink-secondary">显示细点网格</span>
                  <Switch checked={showGrid} onCheckedChange={setShowGrid} ariaLabel="显示细点网格" />
                </div>
                <p className="text-caption text-ink-muted">
                  拖动卡片调整二维排布，从右侧圆点连线到另一张卡片左侧圆点即可建立关联。
                </p>
              </div>
            ) : (
              <div className="rounded-control bg-recessed p-4 space-y-3 text-caption">
                <div className="flex justify-between">
                  <span className="text-ink-muted">当前版本</span>
                  <span className="text-ink font-medium">第 {canvas.revision} 版</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-ink-muted">节点数量</span>
                  <span className="text-ink font-medium">{canvas.nodes.length}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-ink-muted">连线数量</span>
                  <span className="text-ink font-medium">{canvas.edges.length}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-ink-muted">格式兼容</span>
                  <span className="text-ink">JSON Canvas 1.0</span>
                </div>
              </div>
            )}
          </div>
        </div>
        </FloatingSidePanel>
      </RightRailPortal>
    </div>
  );
}
