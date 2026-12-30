import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Background,
  ConnectionMode,
  Panel,
  ReactFlow,
  ReactFlowProvider,
  SelectionMode,
  ViewportPortal,
  useReactFlow,
  useViewport,
  type Connection,
  type Node,
  type OnEdgesChange,
  type OnNodesChange,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { Button } from "../../../../components/Button/Button.tsx";
import { Icon } from "../../../../components/Icon/Icon.tsx";
import { cn } from "../../../../lib/cn.ts";
import {
  computeSnapAndGuides,
  findContainedNodeIds,
  translateContainedNodes,
  type CanvasRect,
} from "../../geometry.ts";
import type {
  InfiniteCanvasEdge,
  InfiniteCanvasNode,
  InfiniteCanvasNodeMove,
  InfiniteCanvasProps,
  InfiniteCanvasSide,
} from "../../types.ts";
import { XyflowCardNode, type XyflowCardFlowNode } from "./XyflowCardNode.tsx";
import { XyflowEdge, type XyflowCustomEdge } from "./XyflowEdge.tsx";
import { XyflowGroupNode, type XyflowGroupFlowNode } from "./XyflowGroupNode.tsx";

type AnyXyflowNode = XyflowCardFlowNode | XyflowGroupFlowNode;

const NODE_TYPES = {
  silanCard: XyflowCardNode,
  silanGroup: XyflowGroupNode,
} as const;

const EDGE_TYPES = {
  silanEdge: XyflowEdge,
} as const;

const FIT_VIEW_OPTIONS = {
  padding: { x: 28, y: 40 },
  minZoom: 0.2,
  maxZoom: 1,
} as const;

const VALID_SIDES: ReadonlySet<string> = new Set(["top", "right", "bottom", "left"]);

function parseSide(handleId?: string | null): InfiniteCanvasSide | undefined {
  if (handleId && VALID_SIDES.has(handleId)) {
    return handleId as InfiniteCanvasSide;
  }
  return undefined;
}

function toFlowRect(node: AnyXyflowNode): CanvasRect {
  const width =
    typeof node.measured?.width === "number"
      ? node.measured.width
      : typeof node.width === "number"
        ? node.width
        : node.data.canvasNode.width;
  const height =
    typeof node.measured?.height === "number"
      ? node.measured.height
      : typeof node.height === "number"
        ? node.height
        : node.data.canvasNode.height;
  return {
    id: node.id,
    x: node.position.x,
    y: node.position.y,
    width,
    height,
  };
}

function toXyflowNode(
  node: InfiniteCanvasNode,
  props: Pick<
    InfiniteCanvasProps,
    "renderNode" | "readOnly" | "onResizeNode" | "onGroupLabelChange"
  >,
): AnyXyflowNode {
  const readOnly = Boolean(props.readOnly);
  if (node.kind === "group") {
    return {
      id: node.id,
      type: "silanGroup",
      position: { x: node.x, y: node.y },
      width: node.width,
      height: node.height,
      selected: node.selected,
      zIndex: -10,
      data: {
        canvasNode: node,
        readOnly,
        onResizeNode: props.onResizeNode,
        onGroupLabelChange: props.onGroupLabelChange,
      },
    };
  }
  return {
    id: node.id,
    type: "silanCard",
    position: { x: node.x, y: node.y },
    width: node.width,
    height: node.height,
    selected: node.selected,
    zIndex: 0,
    data: {
      canvasNode: node,
      renderNode: props.renderNode,
      readOnly,
      onResizeNode: props.onResizeNode,
    },
  };
}

function toXyflowEdge(
  edge: InfiniteCanvasEdge,
  readOnly: boolean,
  onEdgeLabelChange?: (edgeId: string, label: string) => void,
  onDeleteEdge?: (edgeId: string) => void,
): XyflowCustomEdge {
  return {
    id: edge.id,
    type: "silanEdge",
    source: edge.fromNode,
    target: edge.toNode,
    sourceHandle: edge.fromSide ?? "right",
    targetHandle: edge.toSide ?? "left",
    data: {
      label: edge.label,
      readOnly,
      onEdgeLabelChange,
      onDeleteEdge,
    },
  };
}

function ZoomControls() {
  const { zoomIn, zoomOut, fitView } = useReactFlow();
  const { zoom } = useViewport();

  return (
    <Panel position="bottom-right" className="hidden md:block">
      <div
        className="flex items-center gap-0.5 rounded-control bg-surface border border-hairline p-1"
        style={{ boxShadow: "var(--shadow-card)" }}
      >
        <Button
          variant="ghost"
          size="icon"
          aria-label="缩小画布"
          title="缩小"
          onClick={() => void zoomOut({ duration: 160 })}
        >
          <Icon name="zoomOut" size="sm" />
        </Button>
        <span className="px-1.5 text-micro text-ink-muted tabular-nums select-none min-w-[42px] text-center">
          {Math.round(zoom * 100)}%
        </span>
        <Button
          variant="ghost"
          size="icon"
          aria-label="放大画布"
          title="放大"
          onClick={() => void zoomIn({ duration: 160 })}
        >
          <Icon name="zoomIn" size="sm" />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          aria-label="适应全览"
          title="适应全览"
          onClick={() => void fitView({ ...FIT_VIEW_OPTIONS, duration: 220 })}
        >
          <Icon name="scan" size="sm" />
        </Button>
      </div>
    </Panel>
  );
}

interface ActiveGroupDrag {
  readonly groupId: string;
  readonly startX: number;
  readonly startY: number;
  readonly containedStarts: readonly InfiniteCanvasNodeMove[];
}

function XyflowInner({
  nodes,
  edges,
  renderNode,
  onMoveNodes,
  onResizeNode,
  onConnect,
  onReconnectEdge,
  onDeleteSelection,
  onSelectNode,
  onEdgeLabelChange,
  onGroupLabelChange,
  showGrid = true,
  readOnly = false,
  className,
}: InfiniteCanvasProps) {
  const handleDeleteSingleEdge = useCallback(
    (edgeId: string) => {
      onDeleteSelection?.({ nodeIds: [], edgeIds: [edgeId] });
    },
    [onDeleteSelection],
  );

  const syncedNodes = useMemo(
    () =>
      nodes.map((n) =>
        toXyflowNode(n, { renderNode, readOnly, onResizeNode, onGroupLabelChange }),
      ),
    [nodes, renderNode, readOnly, onResizeNode, onGroupLabelChange],
  );

  const syncedEdges = useMemo(
    () =>
      edges.map((e) =>
        toXyflowEdge(
          e,
          readOnly,
          onEdgeLabelChange,
          onDeleteSelection ? handleDeleteSingleEdge : undefined,
        ),
      ),
    [edges, readOnly, onEdgeLabelChange, onDeleteSelection, handleDeleteSingleEdge],
  );

  const [flowNodes, setFlowNodes] = useState<AnyXyflowNode[]>(syncedNodes);
  const [flowEdges, setFlowEdges] = useState<XyflowCustomEdge[]>(syncedEdges);
  const [guides, setGuides] = useState<{
    vertical?: number;
    horizontal?: number;
  }>({});
  const groupDragRef = useRef<ActiveGroupDrag | null>(null);
  const flowNodesRef = useRef(flowNodes);
  flowNodesRef.current = flowNodes;

  useEffect(() => {
    setFlowNodes((prev) => {
      const selectedById = new Map(prev.map((n) => [n.id, Boolean(n.selected)]));
      return syncedNodes.map((n) => ({
        ...n,
        selected: n.selected ?? selectedById.get(n.id) ?? false,
      }));
    });
  }, [syncedNodes]);

  useEffect(() => {
    setFlowEdges((prev) => {
      const selectedById = new Map(prev.map((e) => [e.id, Boolean(e.selected)]));
      return syncedEdges.map((e) => ({
        ...e,
        selected: selectedById.get(e.id) ?? false,
      }));
    });
  }, [syncedEdges]);

  const handleNodesChange: OnNodesChange<AnyXyflowNode> = useCallback((changes) => {
    setFlowNodes((nds) => changes.applyTo(nds));
  }, []);

  const handleEdgesChange: OnEdgesChange<XyflowCustomEdge> = useCallback((changes) => {
    setFlowEdges((eds) => changes.applyTo(eds));
  }, []);

  const handleNodeDragStart = useCallback((_event: unknown, dragged: AnyXyflowNode) => {
    if (dragged.type !== "silanGroup") {
      groupDragRef.current = null;
      return;
    }
    const allRects = flowNodesRef.current.map(toFlowRect);
    const groupRect = toFlowRect(dragged);
    const containedIds = new Set(findContainedNodeIds(groupRect, allRects));
    const containedStarts: InfiniteCanvasNodeMove[] = flowNodesRef.current
      .filter((n) => containedIds.has(n.id))
      .map((n) => ({ id: n.id, x: n.position.x, y: n.position.y }));

    groupDragRef.current = {
      groupId: dragged.id,
      startX: dragged.position.x,
      startY: dragged.position.y,
      containedStarts,
    };
  }, []);

  const handleNodeDrag = useCallback((_event: unknown, dragged: AnyXyflowNode) => {
    const activeGroup = groupDragRef.current;
    if (activeGroup && activeGroup.groupId === dragged.id) {
      const dx = dragged.position.x - activeGroup.startX;
      const dy = dragged.position.y - activeGroup.startY;
      if (activeGroup.containedStarts.length > 0) {
        const carried = new Map(
          translateContainedNodes(activeGroup.containedStarts, dx, dy).map((m) => [
            m.id,
            m,
          ]),
        );
        setFlowNodes((prev) =>
          prev.map((n) => {
            const nextPos = carried.get(n.id);
            return nextPos ? { ...n, position: { x: nextPos.x, y: nextPos.y } } : n;
          }),
        );
      }
      setGuides({});
      return;
    }

    const movingRect = toFlowRect(dragged);
    const candidateRects = flowNodesRef.current
      .filter((n) => n.id !== dragged.id && !n.selected)
      .map(toFlowRect);

    const snapped = computeSnapAndGuides(movingRect, candidateRects, 6);
    setGuides({
      vertical: snapped.verticalGuide,
      horizontal: snapped.horizontalGuide,
    });

    if (snapped.x !== movingRect.x || snapped.y !== movingRect.y) {
      setFlowNodes((prev) =>
        prev.map((n) =>
          n.id === dragged.id
            ? { ...n, position: { x: snapped.x, y: snapped.y } }
            : n,
        ),
      );
    }
  }, []);

  const handleNodeDragStop = useCallback(
    (_event: unknown, dragged: AnyXyflowNode, draggedNodes?: AnyXyflowNode[]) => {
      setGuides({});
      const activeGroup = groupDragRef.current;
      groupDragRef.current = null;

      if (!onMoveNodes) return;

      if (activeGroup && activeGroup.groupId === dragged.id) {
        const dx = dragged.position.x - activeGroup.startX;
        const dy = dragged.position.y - activeGroup.startY;
        const groupMove: InfiniteCanvasNodeMove = {
          id: dragged.id,
          x: Math.round(dragged.position.x),
          y: Math.round(dragged.position.y),
        };
        const carriedMoves = translateContainedNodes(
          activeGroup.containedStarts,
          dx,
          dy,
        );
        onMoveNodes([groupMove, ...carriedMoves]);
        return;
      }

      const targets =
        draggedNodes && draggedNodes.length > 0 ? draggedNodes : [dragged];
      const latestById = new Map(flowNodesRef.current.map((n) => [n.id, n]));
      const moves: InfiniteCanvasNodeMove[] = targets.map((t) => {
        const latest = latestById.get(t.id) ?? t;
        return {
          id: latest.id,
          x: Math.round(latest.position.x),
          y: Math.round(latest.position.y),
        };
      });
      onMoveNodes(moves);
    },
    [onMoveNodes],
  );

  const handleConnect = useCallback(
    (connection: Connection) => {
      if (!connection.source || !connection.target || !onConnect) return;
      onConnect({
        fromNode: connection.source,
        toNode: connection.target,
        fromSide: parseSide(connection.sourceHandle),
        toSide: parseSide(connection.targetHandle),
      });
    },
    [onConnect],
  );

  const handleReconnect = useCallback(
    (oldEdge: XyflowCustomEdge, newConnection: Connection) => {
      if (!newConnection.source || !newConnection.target || !onReconnectEdge) return;
      onReconnectEdge({
        edgeId: oldEdge.id,
        fromNode: newConnection.source,
        toNode: newConnection.target,
        fromSide: parseSide(newConnection.sourceHandle),
        toSide: parseSide(newConnection.targetHandle),
      });
    },
    [onReconnectEdge],
  );

  const handleDelete = useCallback(
    (deleted: { nodes: Node[]; edges: { id: string }[] }) => {
      if (!onDeleteSelection) return;
      const nodeIds = deleted.nodes.map((n) => n.id);
      const edgeIds = deleted.edges.map((e) => e.id);
      if (nodeIds.length > 0 || edgeIds.length > 0) {
        onDeleteSelection({ nodeIds, edgeIds });
      }
    },
    [onDeleteSelection],
  );

  const handleSelectionChange = useCallback(
    (selection: { nodes: Node[]; edges: { id: string }[] }) => {
      if (!onSelectNode) return;
      onSelectNode(selection.nodes[0]?.id ?? null);
    },
    [onSelectNode],
  );

  return (
    <div className={cn("silan-xyflow relative w-full h-full overflow-hidden", className)}>
      <ReactFlow
        nodes={flowNodes}
        edges={flowEdges}
        nodeTypes={NODE_TYPES}
        edgeTypes={EDGE_TYPES}
        connectionMode={ConnectionMode.Loose}
        selectionMode={SelectionMode.Partial}
        panOnScroll
        zoomOnPinch
        selectionOnDrag={!readOnly}
        onlyRenderVisibleElements
        autoPanOnNodeDrag={!readOnly}
        nodesDraggable={!readOnly}
        nodesConnectable={!readOnly && Boolean(onConnect)}
        edgesReconnectable={!readOnly && Boolean(onReconnectEdge)}
        deleteKeyCode={readOnly ? null : ["Backspace", "Delete"]}
        onNodesChange={handleNodesChange}
        onEdgesChange={handleEdgesChange}
        onNodeDragStart={handleNodeDragStart}
        onNodeDrag={handleNodeDrag}
        onNodeDragStop={handleNodeDragStop}
        onConnect={handleConnect}
        onReconnect={onReconnectEdge ? handleReconnect : undefined}
        onDelete={onDeleteSelection ? handleDelete : undefined}
        onSelectionChange={onSelectNode ? handleSelectionChange : undefined}
        minZoom={0.2}
        maxZoom={2.5}
        fitView
        fitViewOptions={FIT_VIEW_OPTIONS}
        proOptions={{ hideAttribution: true }}
      >
        {showGrid ? <Background gap={24} size={1} /> : null}
        {guides.vertical !== undefined || guides.horizontal !== undefined ? (
          <ViewportPortal>
            {guides.vertical !== undefined ? (
              <div
                aria-hidden="true"
                className="silan-xyflow-guide-v"
                style={{ left: `${guides.vertical}px` }}
              />
            ) : null}
            {guides.horizontal !== undefined ? (
              <div
                aria-hidden="true"
                className="silan-xyflow-guide-h"
                style={{ top: `${guides.horizontal}px` }}
              />
            ) : null}
          </ViewportPortal>
        ) : null}
        <ZoomControls />
      </ReactFlow>
    </div>
  );
}

export function XyflowAdapter(props: InfiniteCanvasProps) {
  return (
    <ReactFlowProvider>
      <XyflowInner {...props} />
    </ReactFlowProvider>
  );
}
