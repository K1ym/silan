import "@xyflow/react/dist/base.css";
import "./canvas.css";
import { JsonCanvas10FileSchema } from "@silan/contracts";
import {
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  ReactFlow,
  addEdge,
  useEdgesState,
  useNodesState,
  type Connection,
  type Edge,
  type NodeTypes,
  type ReactFlowInstance,
} from "@xyflow/react";
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Badge, Button, Dialog, Icon, Input, Textarea } from "@silan/ui";
import { describeDaemonError } from "../../transport/live-actions.ts";
import type { SilanDaemonClient } from "../../transport/daemon-client.ts";
import {
  createW3bClient,
  type SilanW3bClient,
  type W3bShredded410Handler,
} from "../../transport/w3b-client.ts";
import type {
  CanvasDocument,
  CanvasSummary,
  ResolvedRefNoteSummaryView,
} from "../../transport/w3b-types.ts";
import type { ConnectionMode, WorkbenchNoteItem, WorkbenchSpaceItem } from "../../workbench/types.ts";
import { buildDefaultPricingSurfaceSpec } from "../personal-software/personal-software-helpers.ts";
import { SilanCanvasNode } from "./CanvasCustomNodes.tsx";
import {
  canvasDocToJsonCanvas10,
  canvasEdgeToFlowEdge,
  canvasNodeToFlowNode,
  createDemoCanvasDocument,
  type SilanFlowNode,
} from "./canvas-helpers.ts";

const PersonalSoftwareEvolutionPanel = lazy(() =>
  import("../personal-software/PersonalSoftwareEvolutionPanel.tsx").then((m) => ({
    default: m.PersonalSoftwareEvolutionPanel,
  })),
);

const NODE_TYPES: NodeTypes = {
  silanCard: SilanCanvasNode,
};

export interface InfiniteCanvasViewProps {
  readonly connectionMode: ConnectionMode;
  readonly daemonClient?: SilanDaemonClient;
  readonly w3bClient?: SilanW3bClient;
  readonly onShredded410?: W3bShredded410Handler;
  readonly activeSpace: WorkbenchSpaceItem | null;
  readonly notes?: Readonly<Record<string, WorkbenchNoteItem>>;
  readonly compact?: boolean;
  readonly onOpenRightTab?: (tabId: string) => void;
  readonly onClose?: () => void;
  readonly onNotify: (message: string) => void;
}

/**
 * 100% Fullscreen Lazy Infinite Canvas backed by `@xyflow/react` (MIT) & JSON Canvas 1.0:
 * - Zero KB in initial `index` chunk (loaded strictly via `React.lazy`).
 * - Floating minimalist pill toolbar over full-bleed dot-grid canvas (`compact` adapts smoothly for sidepane).
 * - Preserves drag/connect persistence, C1 personal software nodes, and `.canvas` import/export.
 */
export function InfiniteCanvasView({
  connectionMode,
  daemonClient,
  w3bClient: injectedW3bClient,
  onShredded410,
  activeSpace,
  notes = {},
  compact = false,
  onOpenRightTab,
  onClose,
  onNotify,
}: InfiniteCanvasViewProps) {
  const isLive = connectionMode === "live";
  const onShredded410Ref = useRef(onShredded410);
  onShredded410Ref.current = onShredded410;
  const w3bClient = useMemo(
    () =>
      injectedW3bClient ??
      createW3bClient(daemonClient!, {
        onShredded410: (s, h) => onShredded410Ref.current?.(s, h),
      }),
    [daemonClient, injectedW3bClient],
  );
  const spaceId = activeSpace?.id ?? "";
  const spaceName = activeSpace?.name ?? "当前空间";

  const [canvases, setCanvases] = useState<readonly CanvasSummary[]>([]);
  const [activeDoc, setActiveDoc] = useState<CanvasDocument | null>(null);
  const [refNotes, setRefNotes] = useState<Readonly<Record<string, ResolvedRefNoteSummaryView>>>({});
  const [nodes, setNodes, onNodesChange] = useNodesState<SilanFlowNode>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);
  const [loading, setLoading] = useState(isLive);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [newCanvasOpen, setNewCanvasOpen] = useState(false);
  const [newCanvasTitle, setNewCanvasTitle] = useState(() => (isLive ? "" : "思路与资料梳理画布"));
  const [importOpen, setImportOpen] = useState(false);
  const [importJsonDraft, setImportJsonDraft] = useState("");
  const [evolutionNodeId, setEvolutionNodeId] = useState<string | null>(null);

  const importFileInputRef = useRef<HTMLInputElement | null>(null);
  const demoDocsByIdRef = useRef<Record<string, CanvasDocument>>({});
  const rfInstanceRef = useRef<ReactFlowInstance<SilanFlowNode, Edge> | null>(null);

  const handleOpenRefNote = useCallback(
    (noteId: string) => {
      onOpenRightTab?.(`tab_note_${noteId}`);
    },
    [onOpenRightTab],
  );

  const activeDocRef = useRef<CanvasDocument | null>(null);
  activeDocRef.current = activeDoc;
  const refNotesRef = useRef<Readonly<Record<string, ResolvedRefNoteSummaryView>>>({});
  refNotesRef.current = refNotes;

  const commitDemoDoc = useCallback((doc: CanvasDocument) => {
    demoDocsByIdRef.current[doc.id] = doc;
    setActiveDoc(doc);
  }, []);

  const handleDeleteNode = useCallback(
    async (nodeId: string) => {
      const current = activeDocRef.current;
      if (!current) return;
      setErrorMsg(null);
      if (!isLive) {
        const nextDoc: CanvasDocument = {
          ...current,
          revision: current.revision + 1,
          nodes: current.nodes.filter((n) => n.id !== nodeId),
          edges: current.edges.filter((e) => e.fromNode !== nodeId && e.toNode !== nodeId),
        };
        commitDemoDoc(nextDoc);
        onNotify("已移除画布卡片。");
        return;
      }
      setBusy(true);
      try {
        const patched = await w3bClient.patchCanvas(spaceId, current.id, {
          baseRevision: current.revision,
          operations: [{ op: "delete_node", nodeId }],
        });
        setActiveDoc(patched.canvas);
        onNotify("已保存画布变更（移除卡片）。");
      } catch (err) {
        const msg = describeDaemonError(err, "移除画布节点失败");
        setErrorMsg(msg);
        onNotify(msg);
      } finally {
        setBusy(false);
      }
    },
    [commitDemoDoc, isLive, onNotify, spaceId, w3bClient],
  );

  const projectCanonicalDocToFlow = useCallback(
    (
      doc: CanvasDocument | null,
      notesMap: Readonly<Record<string, ResolvedRefNoteSummaryView>>,
    ) => {
      if (!doc) {
        setNodes([]);
        setEdges([]);
        return;
      }
      setNodes(
        doc.nodes.map((node) =>
          canvasNodeToFlowNode(node, notesMap, {
            onOpenEvolution: (nid) => setEvolutionNodeId(nid),
            onOpenRefNote: handleOpenRefNote,
            onDeleteNode: (nid) => void handleDeleteNode(nid),
          }),
        ),
      );
      setEdges(doc.edges.map(canvasEdgeToFlowEdge));
    },
    [handleDeleteNode, handleOpenRefNote, setEdges, setNodes],
  );

  useEffect(() => {
    projectCanonicalDocToFlow(activeDoc, refNotes);
  }, [activeDoc, projectCanonicalDocToFlow, refNotes]);

  const loadCanvasById = useCallback(
    async (targetCanvasId: string) => {
      if (!isLive || !spaceId) return;
      setLoading(true);
      setErrorMsg(null);
      try {
        const detail = await w3bClient.getCanvas(spaceId, targetCanvasId);
        setActiveDoc(detail.canvas);
        setRefNotes(detail.refNotes);
      } catch (err) {
        setErrorMsg(describeDaemonError(err, "读取画布详情失败"));
      } finally {
        setLoading(false);
      }
    },
    [isLive, spaceId, w3bClient],
  );

  const loadSpaceCanvases = useCallback(async () => {
    if (!isLive) {
      const demo = createDemoCanvasDocument(spaceId || "sp_travel_kyoto");
      setCanvases([
        {
          id: demo.canvas.id,
          spaceId: demo.canvas.spaceId,
          compartmentId: demo.canvas.compartmentId,
          title: demo.canvas.title,
          kind: demo.canvas.kind,
          revision: demo.canvas.revision,
          tags: demo.canvas.tags,
          nodeCount: demo.canvas.nodes.length,
          edgeCount: demo.canvas.edges.length,
          createdAtMs: demo.canvas.createdAtMs,
          updatedAtMs: demo.canvas.updatedAtMs,
        },
      ]);
      demoDocsByIdRef.current = { [demo.canvas.id]: demo.canvas };
      setActiveDoc(demo.canvas);
      setRefNotes(demo.refNotes);
      setErrorMsg(null);
      setLoading(false);
      return;
    }

    if (!spaceId) {
      setCanvases([]);
      setActiveDoc(null);
      setLoading(false);
      return;
    }

    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await w3bClient.listCanvases(spaceId);
      setCanvases(res.canvases);
      if (res.canvases.length > 0) {
        const first = res.canvases[0]!;
        const detail = await w3bClient.getCanvas(spaceId, first.id);
        setActiveDoc(detail.canvas);
        setRefNotes(detail.refNotes);
      } else {
        setActiveDoc(null);
        setRefNotes({});
      }
    } catch (err) {
      setErrorMsg(describeDaemonError(err, "读取空间画布清单失败"));
    } finally {
      setLoading(false);
    }
  }, [isLive, spaceId, w3bClient]);

  useEffect(() => {
    void loadSpaceCanvases();
  }, [loadSpaceCanvases]);

  const handleCreateCanvas = async () => {
    const title = newCanvasTitle.trim();
    if (!title || busy) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const initialSpec = buildDefaultPricingSurfaceSpec(`surf_cnv_${Date.now().toString(36)}`);
      if (!isLive) {
        const now = Date.now();
        const doc: CanvasDocument = {
          id: `cnv_demo_${now}`,
          spaceId: spaceId || "sp_travel_kyoto",
          compartmentId: activeSpace?.compartmentId ?? "cmp_travel_kyoto",
          title,
          kind: "freeform",
          revision: 1,
          tags: [],
          nodes: [
            {
              id: `node_calc_${now}`,
              type: "text",
              x: 80,
              y: 100,
              width: 300,
              height: 190,
              text: initialSpec.title,
              silan: { surfaceSpec: initialSpec },
            },
          ],
          edges: [],
          createdAtMs: now,
          updatedAtMs: now,
        };
        setCanvases((prev) => [
          {
            id: doc.id,
            spaceId: doc.spaceId,
            compartmentId: doc.compartmentId,
            title: doc.title,
            kind: doc.kind,
            revision: 1,
            tags: [],
            nodeCount: 1,
            edgeCount: 0,
            createdAtMs: now,
            updatedAtMs: now,
          },
          ...prev,
        ]);
        commitDemoDoc(doc);
        setNewCanvasOpen(false);
        onNotify(`已新建画布「${title}」。`);
        return;
      }

      if (!spaceId) {
        setErrorMsg("请先选择一个有效空间后再新建画布。");
        return;
      }
      const created = await w3bClient.createCanvas(spaceId, {
        title,
        kind: "freeform",
        nodes: [
          {
            id: `node_intro_${Date.now().toString(36)}`,
            type: "text",
            x: 60,
            y: 90,
            width: 280,
            height: 150,
            text: `${title}\n拖拽卡片整理思路，也可嵌入动态笔记或个人小工具。`,
          },
          {
            id: `node_tool_${Date.now().toString(36)}`,
            type: "text",
            x: 400,
            y: 90,
            width: 300,
            height: 190,
            text: initialSpec.title,
            silan: { surfaceSpec: initialSpec },
          },
        ],
        edges: [],
      });
      setActiveDoc(created.canvas);
      const listRes = await w3bClient.listCanvases(spaceId);
      setCanvases(listRes.canvases);
      setNewCanvasOpen(false);
      onNotify(`已在本机新建画布「${created.canvas.title}」。`);
    } catch (err) {
      const msg = describeDaemonError(err, "新建画布失败");
      setErrorMsg(msg);
      onNotify(msg);
    } finally {
      setBusy(false);
    }
  };

  const handleAddNode = async (mode: "text" | "note" | "surface") => {
    if (!activeDoc || busy) return;
    const offset = activeDoc.nodes.length;
    const x = 80 + (offset % 3) * 340;
    const y = 100 + Math.floor(offset / 3) * 210;
    const newId = `node_${mode}_${Date.now().toString(36)}`;
    // [B3] STRICT space boundary: NEVER pull notes from another (potentially private) space!
    const firstNote = spaceId
      ? Object.values(notes).find((n) => n.spaceId === spaceId)
      : undefined;
    if (mode === "note" && !firstNote) {
      const msg = "当前空间还没有可嵌入的文档，请先在当前空间新建文档。";
      setErrorMsg(msg);
      onNotify(msg);
      return;
    }

    const newNode =
      mode === "surface"
        ? {
            id: newId,
            type: "text" as const,
            x,
            y,
            width: 300,
            height: 190,
            text: "通用成本测算器",
            silan: {
              surfaceSpec: buildDefaultPricingSurfaceSpec(`surf_${Date.now().toString(36)}`),
            },
          }
        : mode === "note" && firstNote
          ? {
              id: newId,
              type: "text" as const,
              x,
              y,
              width: 280,
              height: 160,
              text: `${firstNote.title}\n关联动态笔记第 ${firstNote.revision} 版`,
              silan: { refNoteId: firstNote.id },
            }
          : {
              id: newId,
              type: "text" as const,
              x,
              y,
              width: 260,
              height: 140,
              text: `新思路卡片 #${offset + 1}\n拖拽整理你的要点，拖动圆点建立关联。`,
            };

    if (!isLive) {
      commitDemoDoc({
        ...activeDoc,
        revision: activeDoc.revision + 1,
        nodes: [...activeDoc.nodes, newNode],
      });
      onNotify(
        mode === "surface"
          ? "已在画布加入个人小工具节点。"
          : mode === "note"
            ? "已嵌入动态笔记卡片。"
            : "已新增画布卡片。",
      );
      return;
    }

    setBusy(true);
    setErrorMsg(null);
    try {
      const patched = await w3bClient.patchCanvas(spaceId, activeDoc.id, {
        baseRevision: activeDoc.revision,
        operations: [{ op: "upsert_node", node: newNode }],
      });
      setActiveDoc(patched.canvas);
      const detail = await w3bClient.getCanvas(spaceId, patched.canvas.id);
      setRefNotes(detail.refNotes);
      onNotify("已保存新节点到本机画布。");
    } catch (err) {
      const msg = describeDaemonError(err, "添加画布节点失败");
      setErrorMsg(msg);
      onNotify(msg);
    } finally {
      setBusy(false);
    }
  };

  const handleNodeDragStop = useCallback(
    async (_evt: unknown, draggedNode: SilanFlowNode) => {
      const current = activeDocRef.current;
      if (!current) return;
      const x = Math.round(draggedNode.position.x);
      const y = Math.round(draggedNode.position.y);

      if (!isLive) {
        commitDemoDoc({
          ...current,
          revision: current.revision + 1,
          nodes: current.nodes.map((n) => (n.id === draggedNode.id ? { ...n, x, y } : n)),
        });
        return;
      }

      try {
        const patched = await w3bClient.patchCanvas(spaceId, current.id, {
          baseRevision: current.revision,
          operations: [{ op: "move_node", nodeId: draggedNode.id, x, y }],
        });
        setActiveDoc(patched.canvas);
      } catch (err) {
        projectCanonicalDocToFlow(activeDocRef.current, refNotesRef.current);
        const msg = describeDaemonError(err, "保存节点拖拽位置失败，已恢复原位置");
        setErrorMsg(msg);
        onNotify(msg);
      }
    },
    [commitDemoDoc, isLive, onNotify, projectCanonicalDocToFlow, spaceId, w3bClient],
  );

  const handleConnect = useCallback(
    async (connection: Connection) => {
      const current = activeDocRef.current;
      if (!current || !connection.source || !connection.target) return;
      const edgeId = `edge_${Date.now().toString(36)}`;
      setEdges((eds) => addEdge({ ...connection, id: edgeId, type: "smoothstep" }, eds));

      const newEdge = {
        id: edgeId,
        fromNode: connection.source,
        toNode: connection.target,
        label: "关联",
      };

      if (!isLive) {
        commitDemoDoc({
          ...current,
          revision: current.revision + 1,
          edges: [...current.edges, newEdge],
        });
        onNotify("已建立节点连线。");
        return;
      }

      try {
        const patched = await w3bClient.patchCanvas(spaceId, current.id, {
          baseRevision: current.revision,
          operations: [{ op: "upsert_edge", edge: newEdge }],
        });
        setActiveDoc(patched.canvas);
        onNotify("已保存节点连线到本机画布。");
      } catch (err) {
        projectCanonicalDocToFlow(activeDocRef.current, refNotesRef.current);
        const msg = describeDaemonError(err, "保存画布连线失败，已撤销未落盘连线");
        setErrorMsg(msg);
        onNotify(msg);
      }
    },
    [commitDemoDoc, isLive, onNotify, projectCanonicalDocToFlow, setEdges, spaceId, w3bClient],
  );

  const handleExportObsidianCanvas = async () => {
    if (!activeDoc || busy) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const jsonCanvas = isLive
        ? await w3bClient.exportJsonCanvas(spaceId, activeDoc.id)
        : canvasDocToJsonCanvas10(activeDoc);
      const text = JSON.stringify(jsonCanvas, null, 2);
      if (typeof window !== "undefined" && typeof URL.createObjectURL === "function") {
        const blob = new Blob([text], { type: "application/json;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = `${activeDoc.title.replace(/[^\w\u4e00-\u9fa5.-]+/g, "-") || activeDoc.id}.canvas`;
        anchor.click();
        URL.revokeObjectURL(url);
      }
      onNotify(`已导出标准 Obsidian JSON Canvas（${jsonCanvas.nodes.length} 个节点）。`);
    } catch (err) {
      const msg = describeDaemonError(err, "导出 .canvas 文件失败");
      setErrorMsg(msg);
      onNotify(msg);
    } finally {
      setBusy(false);
    }
  };

  const handleImportObsidianCanvas = async () => {
    const rawText = importJsonDraft.trim();
    if (!rawText || busy) return;
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawText);
    } catch {
      setErrorMsg("导入内容不是有效的 JSON Canvas (.canvas) 格式。");
      return;
    }

    const validated = JsonCanvas10FileSchema.safeParse(parsedJson);
    if (!validated.success) {
      setErrorMsg(
        "导入内容不符合 JSON Canvas 1.0 结构规范，请检查 nodes / edges 字段是否完整合法。",
      );
      return;
    }

    const sourceTitle = validated.data.silan?.title?.trim() || undefined;
    const resolvedTitle = sourceTitle ?? "导入的 Obsidian 画布";

    setBusy(true);
    setErrorMsg(null);
    try {
      if (!isLive) {
        const now = Date.now();
        const imported: CanvasDocument = {
          id: `cnv_imp_${now}`,
          spaceId: spaceId || "sp_travel_kyoto",
          compartmentId: activeSpace?.compartmentId ?? "cmp_travel_kyoto",
          title: resolvedTitle,
          kind: validated.data.silan?.kind ?? "freeform",
          revision: 1,
          tags: validated.data.silan?.tags ?? ["imported"],
          nodes: validated.data.nodes,
          edges: validated.data.edges,
          createdAtMs: now,
          updatedAtMs: now,
        };
        commitDemoDoc(imported);
        setCanvases((prev) => [
          {
            id: imported.id,
            spaceId: imported.spaceId,
            compartmentId: imported.compartmentId,
            title: imported.title,
            kind: imported.kind,
            revision: 1,
            tags: imported.tags,
            nodeCount: imported.nodes.length,
            edgeCount: imported.edges.length,
            createdAtMs: now,
            updatedAtMs: now,
          },
          ...prev,
        ]);
        setImportOpen(false);
        setImportJsonDraft("");
        onNotify(`已导入「${imported.title}」（${imported.nodes.length} 个节点）。`);
        return;
      }

      if (!spaceId) {
        setErrorMsg("请先选择一个有效空间后再导入画布。");
        return;
      }
      const res = await w3bClient.importJsonCanvas(
        spaceId,
        sourceTitle
          ? { canvas: validated.data }
          : { title: resolvedTitle, canvas: validated.data },
      );
      setActiveDoc(res.canvas);
      const listRes = await w3bClient.listCanvases(spaceId);
      setCanvases(listRes.canvases);
      setImportOpen(false);
      setImportJsonDraft("");
      onNotify(`已成功导入「${res.canvas.title}」（${res.canvas.nodes.length} 个节点）。`);
    } catch (err) {
      const msg = describeDaemonError(err, "导入 .canvas 失败");
      setErrorMsg(msg);
      onNotify(msg);
    } finally {
      setBusy(false);
    }
  };

  const flowDefaultViewport = useMemo(
    () => ({ x: 24, y: 80, zoom: compact ? 0.78 : 0.92 }),
    [compact],
  );

  return (
    <div
      data-infinite-canvas-view=""
      className={`w3b-canvas-shell ${compact ? "is-compact" : ""}`}
    >
      {/* Floating Minimalist Pill Toolbar */}
      <div className="w3b-canvas-floating-top">
        <div className="w3b-canvas-pill-bar">
          <div className="flex flex-wrap items-center gap-1.5">
            {onClose ? (
              <Button
                size="sm"
                variant="ghost"
                leading={<Icon name="arrow-left" size="xs" />}
                onClick={onClose}
              >
                返回空间
              </Button>
            ) : null}
            <span className="px-1 text-xs font-semibold text-foreground">{spaceName}</span>
            {activeDoc ? (
              <Badge variant="outline" className="tabular-nums" data-canvas-revision="">
                第 {activeDoc.revision} 版 · {activeDoc.nodes.length} 卡片
              </Badge>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-1">
            <Button
              size="sm"
              variant="secondary"
              disabled={!activeDoc || busy}
              data-canvas-add-text=""
              onClick={() => void handleAddNode("text")}
            >
              + 思路卡片
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={!activeDoc || busy}
              data-canvas-add-note=""
              onClick={() => void handleAddNode("note")}
            >
              + 嵌入笔记
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={!activeDoc || busy}
              data-canvas-add-surface=""
              onClick={() => void handleAddNode("surface")}
            >
              + 小工具
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={!activeDoc}
              onClick={() =>
                rfInstanceRef.current?.fitView({ padding: 0.36, maxZoom: 0.94, duration: 240 })
              }
            >
              适应视图
            </Button>
            <Button
              size="sm"
              variant="ghost"
              leading={<Icon name="upload" size="xs" />}
              data-canvas-import-btn=""
              onClick={() => setImportOpen(true)}
            >
              导入
            </Button>
            <Button
              size="sm"
              variant="ghost"
              leading={<Icon name="download" size="xs" />}
              disabled={!activeDoc || busy}
              data-canvas-export-btn=""
              onClick={() => void handleExportObsidianCanvas()}
            >
              导出
            </Button>
            <Button
              size="sm"
              variant="primary"
              disabled={busy}
              data-canvas-new-btn=""
              onClick={() => {
                if (isLive) setNewCanvasTitle("");
                setNewCanvasOpen(true);
              }}
            >
              新建画布
            </Button>
          </div>
        </div>

        {canvases.length > 0 ? (
          <div
            className="w3b-canvas-picker-strip"
            role="tablist"
            aria-label="空间画布列表"
          >
            {canvases.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={activeDoc?.id === item.id}
                className={`w3b-canvas-tab-btn${activeDoc?.id === item.id ? " is-active" : ""}`}
                data-canvas-tab={item.id}
                onClick={() => {
                  if (isLive) {
                    void loadCanvasById(item.id);
                  } else {
                    const found = demoDocsByIdRef.current[item.id];
                    if (found) setActiveDoc(found);
                  }
                }}
              >
                {item.title}
              </button>
            ))}
          </div>
        ) : null}

        {errorMsg ? (
          <div
            role="alert"
            data-canvas-error=""
            className="pointer-events-auto flex items-center justify-between gap-3 rounded-xl border border-danger-border bg-danger-bg px-3.5 py-2 text-xs text-danger-text shadow-sm"
          >
            <div className="flex items-center gap-2">
              <Icon name="alert-circle" size="xs" />
              <span>{errorMsg}</span>
            </div>
            <Button size="sm" variant="ghost" onClick={() => setErrorMsg(null)}>
              知道了
            </Button>
          </div>
        ) : null}
      </div>

      {/* 100% Fullscreen Canvas Stage */}
      {loading ? (
        <div className="flex flex-1 items-center justify-center bg-surface-subtle text-xs text-muted-foreground">
          正在加载空间无边画布…
        </div>
      ) : !activeDoc ? (
        <div
          data-canvas-empty=""
          className="flex flex-1 flex-col items-center justify-center gap-2 bg-surface-subtle px-6 text-center text-xs text-muted-foreground"
        >
          <Icon name="grid" size="md" />
          <span>当前空间尚未建立无边画布；点击上方「新建画布」或导入 Obsidian `.canvas` 即可开始。</span>
        </div>
      ) : (
        <div className="w3b-canvas-stage" data-canvas-stage={activeDoc.id}>
          <ReactFlow
            nodes={nodes}
            edges={edges}
            nodeTypes={NODE_TYPES}
            onInit={(inst) => {
              rfInstanceRef.current = inst;
              requestAnimationFrame(() => {
                void inst.fitView({ padding: 0.36, maxZoom: 0.94 });
              });
            }}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onNodeDragStop={handleNodeDragStop}
            onConnect={handleConnect}
            defaultViewport={flowDefaultViewport}
            proOptions={{ hideAttribution: true }}
            fitView
            fitViewOptions={{ padding: 0.36, maxZoom: 0.94 }}
          >
            <Background variant={BackgroundVariant.Dots} gap={20} size={1.2} />
            <Controls className="w3b-canvas-controls" showInteractive={false} />
            {!compact ? (
              <MiniMap position="bottom-right" className="w3b-canvas-minimap" pannable zoomable />
            ) : null}
          </ReactFlow>

          <div className="w3b-canvas-footer-bar">
            <span className="w3b-canvas-footer-hint">拖拽卡片整理思路，拖动圆点建立关联连线</span>
            <span className="w3b-canvas-attribution" data-xyflow-attribution="">
              画布引擎：@xyflow/react (MIT) · JSON Canvas 1.0
            </span>
          </div>
        </div>
      )}

      {/* New Canvas Dialog */}
      <Dialog.Root open={newCanvasOpen} onOpenChange={setNewCanvasOpen}>
        <Dialog.Portal>
          <Dialog.Content aria-label="新建无边画布" data-new-canvas-dialog="">
            <Dialog.Header>
              <div>
                <Dialog.Title>新建无边画布</Dialog.Title>
                <Dialog.Description>
                  遵循开放 JSON Canvas 1.0 标准，随时可导出给 Obsidian 或其他工具继续编辑。
                </Dialog.Description>
              </div>
            </Dialog.Header>
            <Dialog.Body>
              <div className="flex flex-col gap-1.5">
                <label className="text-xs font-medium text-foreground" htmlFor="w3b-new-canvas-title">
                  画布名称
                </label>
                <Input
                  id="w3b-new-canvas-title"
                  size="sm"
                  value={newCanvasTitle}
                  onValueChange={setNewCanvasTitle}
                  placeholder="例如：项目思路与资料看板"
                  data-new-canvas-title-input=""
                />
              </div>
            </Dialog.Body>
            <Dialog.Footer split>
              <Button variant="secondary" onClick={() => setNewCanvasOpen(false)}>
                取消
              </Button>
              <Button
                variant="primary"
                loading={busy}
                disabled={newCanvasTitle.trim().length === 0}
                data-confirm-new-canvas-btn=""
                onClick={() => void handleCreateCanvas()}
              >
                创建画布
              </Button>
            </Dialog.Footer>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      {/* Import Obsidian .canvas Dialog */}
      <Dialog.Root open={importOpen} onOpenChange={setImportOpen}>
        <Dialog.Portal>
          <Dialog.Content aria-label="导入 Obsidian .canvas" data-import-canvas-dialog="">
            <Dialog.Header>
              <div>
                <Dialog.Title>导入 Obsidian `.canvas` 文件</Dialog.Title>
                <Dialog.Description>
                  选择本地 `.canvas` 文件或直接粘贴 JSON Canvas 1.0 内容，所有节点与连线将原样导入当前空间。
                </Dialog.Description>
              </div>
            </Dialog.Header>
            <Dialog.Body>
              <div className="flex flex-col gap-3">
                <input
                  ref={importFileInputRef}
                  type="file"
                  accept=".canvas,.json,application/json"
                  className="hidden"
                  onChange={async (e) => {
                    const inputEl = e.currentTarget;
                    const file = inputEl.files?.[0];
                    try {
                      if (!file) return;
                      const text = await file.text();
                      setImportJsonDraft(text);
                    } catch {
                      setErrorMsg("读取本地 .canvas 文件失败，请检查文件权限后重试。");
                    } finally {
                      inputEl.value = "";
                    }
                  }}
                />
                <Button
                  size="sm"
                  variant="secondary"
                  leading={<Icon name="upload" size="xs" />}
                  onClick={() => importFileInputRef.current?.click()}
                >
                  选择本地 .canvas 文件
                </Button>
                <Textarea
                  aria-label="粘贴 .canvas JSON 内容"
                  value={importJsonDraft}
                  onValueChange={setImportJsonDraft}
                  rows={6}
                  placeholder='{"nodes": [...], "edges": [...]}'
                  data-import-canvas-textarea=""
                />
              </div>
            </Dialog.Body>
            <Dialog.Footer split>
              <Button variant="secondary" onClick={() => setImportOpen(false)}>
                取消
              </Button>
              <Button
                variant="primary"
                loading={busy}
                disabled={importJsonDraft.trim().length === 0}
                data-confirm-import-canvas-btn=""
                onClick={() => void handleImportObsidianCanvas()}
              >
                导入画布
              </Button>
            </Dialog.Footer>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      {/* C1 Rule Evolution Dialog */}
      {evolutionNodeId && activeDoc ? (
        <Suspense fallback={null}>
          <PersonalSoftwareEvolutionPanel
            open={true}
            connectionMode={connectionMode}
            w3bClient={w3bClient}
            spaceId={spaceId || activeDoc.spaceId}
            spaceName={spaceName}
            initialCanvasId={activeDoc.id}
            initialNodeId={evolutionNodeId}
            onClose={() => setEvolutionNodeId(null)}
            onNotify={onNotify}
            onEvolved={(updatedSpec) => {
              setActiveDoc((prev) =>
                prev
                  ? {
                      ...prev,
                      revision: prev.revision + 1,
                      nodes: prev.nodes.map((n) =>
                        n.id === evolutionNodeId
                          ? { ...n, silan: { ...(n.silan ?? {}), surfaceSpec: updatedSpec } }
                          : n,
                      ),
                    }
                  : prev,
              );
            }}
          />
        </Suspense>
      ) : null}
    </div>
  );
}

export default InfiniteCanvasView;
