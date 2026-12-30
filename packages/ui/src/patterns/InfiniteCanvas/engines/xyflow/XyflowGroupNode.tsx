import { useState } from "react";
import { Handle, NodeResizer, Position, type Node, type NodeProps } from "@xyflow/react";
import { Icon } from "../../../../components/Icon/Icon.tsx";
import { cn } from "../../../../lib/cn.ts";
import type {
  InfiniteCanvasNode,
  InfiniteCanvasNodeResize,
} from "../../types.ts";

export interface XyflowGroupNodeData extends Record<string, unknown> {
  readonly canvasNode: InfiniteCanvasNode;
  readonly readOnly: boolean;
  readonly onResizeNode?: (resize: InfiniteCanvasNodeResize) => void;
  readonly onGroupLabelChange?: (nodeId: string, label: string) => void;
}

export type XyflowGroupFlowNode = Node<XyflowGroupNodeData, "silanGroup">;

const GROUP_HANDLES: ReadonlyArray<{ readonly id: string; readonly position: Position }> = [
  { id: "top", position: Position.Top },
  { id: "right", position: Position.Right },
  { id: "bottom", position: Position.Bottom },
  { id: "left", position: Position.Left },
];

export function XyflowGroupNode({
  id,
  data,
  selected = false,
}: NodeProps<XyflowGroupFlowNode>) {
  const canEdit = !data.readOnly;
  const labelText = data.canvasNode.label ?? "分组";
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(labelText);

  const commitLabel = () => {
    setEditing(false);
    const trimmed = draft.trim();
    if (trimmed && trimmed !== labelText) {
      data.onGroupLabelChange?.(id, trimmed);
    } else {
      setDraft(labelText);
    }
  };

  return (
    <div
      className={cn(
        "group relative w-full h-full rounded-card bg-recessed/70 border border-dashed transition-colors",
        selected ? "border-accent bg-accent-soft/25" : "border-subtle",
      )}
    >
      {canEdit ? (
        <NodeResizer
          isVisible={selected}
          minWidth={240}
          minHeight={160}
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

      {GROUP_HANDLES.map((side) => (
        <Handle
          key={side.id}
          id={side.id}
          type="source"
          position={side.position}
          isConnectable={canEdit}
          className={cn(
            "silan-xyflow-handle opacity-0 group-hover:opacity-100",
            selected && "opacity-100",
          )}
        />
      ))}

      <div
        className={cn(
          "px-3.5 py-2 flex items-center gap-1.5 select-none",
          canEdit ? "cursor-grab active:cursor-grabbing" : "cursor-default",
        )}
      >
        <Icon name="group" size="sm" className="text-ink-muted shrink-0" />
        {editing && canEdit && data.onGroupLabelChange ? (
          <input
            type="text"
            value={draft}
            autoFocus
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commitLabel}
            onKeyDown={(e) => {
              if (e.key === "Enter") commitLabel();
              else if (e.key === "Escape") {
                setDraft(labelText);
                setEditing(false);
              }
            }}
            className="nodrag nowheel bg-surface px-2 py-0.5 rounded-sm border border-accent text-caption font-medium text-ink outline-none"
          />
        ) : (
          <span
            onDoubleClick={() => {
              if (!canEdit || !data.onGroupLabelChange) return;
              setDraft(labelText);
              setEditing(true);
            }}
            className="text-caption font-medium text-ink-secondary truncate"
          >
            {labelText}
          </span>
        )}
      </div>
    </div>
  );
}
