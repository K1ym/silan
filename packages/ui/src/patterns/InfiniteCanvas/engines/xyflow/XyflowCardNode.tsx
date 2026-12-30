import type { ReactNode } from "react";
import { Handle, NodeResizer, Position, type Node, type NodeProps } from "@xyflow/react";
import { cn } from "../../../../lib/cn.ts";
import type {
  InfiniteCanvasNode,
  InfiniteCanvasNodeResize,
  InfiniteCanvasRenderNodeContext,
} from "../../types.ts";

export interface XyflowCardNodeData extends Record<string, unknown> {
  readonly canvasNode: InfiniteCanvasNode;
  readonly renderNode: (
    node: InfiniteCanvasNode,
    ctx: InfiniteCanvasRenderNodeContext,
  ) => ReactNode;
  readonly readOnly: boolean;
  readonly onResizeNode?: (resize: InfiniteCanvasNodeResize) => void;
}

export type XyflowCardFlowNode = Node<XyflowCardNodeData, "silanCard">;

const HANDLE_SIDES: ReadonlyArray<{ readonly id: string; readonly position: Position }> = [
  { id: "top", position: Position.Top },
  { id: "right", position: Position.Right },
  { id: "bottom", position: Position.Bottom },
  { id: "left", position: Position.Left },
];

export function XyflowCardNode({
  id,
  data,
  selected = false,
}: NodeProps<XyflowCardFlowNode>) {
  const canEdit = !data.readOnly;

  return (
    <div
      className={cn(
        "group relative w-full h-full flex flex-col rounded-card bg-surface text-left transition-shadow",
        selected
          ? "ring-2 ring-accent shadow-[var(--shadow-card-hover)]"
          : "border border-hairline shadow-[var(--shadow-card)] hover:shadow-[var(--shadow-card-hover)]",
      )}
    >
      {canEdit ? (
        <NodeResizer
          isVisible={selected}
          minWidth={180}
          minHeight={96}
          lineClassName="silan-xyflow-resize-line"
          handleClassName="silan-xyflow-resize-handle"
          onResizeEnd={(_event, params) => {
            data.onResizeNode?.({
              id,
              x: Math.round(params.x),
              y: Math.round(params.y),
              width: Math.round(params.width),
              height: Math.round(params.height),
            });
          }}
        />
      ) : null}

      {/* 4-side hover-only micro-handles (ConnectionMode.Loose supports any side -> any side) */}
      {HANDLE_SIDES.map((side) => (
        <Handle
          key={side.id}
          id={side.id}
          type="source"
          position={side.position}
          isConnectable={canEdit}
          className={cn(
            "silan-xyflow-handle opacity-0 group-hover:opacity-100 group-focus-within:opacity-100",
            selected && "opacity-100",
          )}
        />
      ))}

      {/* Quiet Muse/Craft drag bar — keeps dragging effortless while inner slot stays natively interactive */}
      <div
        className={cn(
          "h-5 px-3 flex items-center justify-center shrink-0 select-none rounded-t-card",
          canEdit ? "cursor-grab active:cursor-grabbing" : "cursor-default",
        )}
      >
        <span
          aria-hidden="true"
          className="w-8 h-1 rounded-pill bg-subtle opacity-0 group-hover:opacity-80 transition-opacity"
        />
      </div>

      {/* Interactive content slot: native text selection, focus, scrolling, and SurfaceSpecV1 controls */}
      <div className="nodrag nowheel nopan flex-1 min-h-0 overflow-auto px-4 pb-3.5 select-text cursor-auto">
        {data.renderNode(data.canvasNode, { selected })}
      </div>
    </div>
  );
}
