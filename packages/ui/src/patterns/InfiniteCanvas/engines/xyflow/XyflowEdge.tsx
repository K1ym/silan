import { useState } from "react";
import {
  BaseEdge,
  EdgeLabelRenderer,
  EdgeToolbar,
  getBezierPath,
  type Edge,
  type EdgeProps,
} from "@xyflow/react";
import { Icon } from "../../../../components/Icon/Icon.tsx";
import { cn } from "../../../../lib/cn.ts";

export interface XyflowEdgeData extends Record<string, unknown> {
  readonly label?: string;
  readonly readOnly: boolean;
  readonly onEdgeLabelChange?: (edgeId: string, label: string) => void;
  readonly onDeleteEdge?: (edgeId: string) => void;
}

export type XyflowCustomEdge = Edge<XyflowEdgeData, "silanEdge">;

export function XyflowEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  selected = false,
  data,
  markerEnd,
}: EdgeProps<XyflowCustomEdge>) {
  const [edgePath, labelX, labelY] = getBezierPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
  });

  const label = data?.label ?? "";
  const canEdit = !data?.readOnly;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(label);

  const commitLabel = () => {
    setEditing(false);
    const trimmed = draft.trim();
    if (trimmed !== label) {
      data?.onEdgeLabelChange?.(id, trimmed);
    }
  };

  return (
    <>
      <BaseEdge
        id={id}
        path={edgePath}
        markerEnd={markerEnd}
        interactionWidth={22}
        style={{
          stroke: selected
            ? "var(--color-accent-solid)"
            : "var(--color-border-strong)",
          strokeWidth: selected ? 2 : 1.5,
        }}
      />

      {label && !editing ? (
        <EdgeLabelRenderer>
          <div
            style={{
              position: "absolute",
              transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
              pointerEvents: "all",
            }}
            className={cn(
              "nodrag nopan px-2 py-0.5 rounded-pill text-micro font-medium border border-hairline bg-surface text-ink-secondary shadow-[var(--shadow-card)]",
              selected && "border-accent text-ink",
            )}
          >
            {label}
          </div>
        </EdgeLabelRenderer>
      ) : null}

      {canEdit && (data?.onEdgeLabelChange || data?.onDeleteEdge) ? (
        <EdgeToolbar edgeId={id} x={labelX} y={labelY} isVisible={selected || editing}>
          <div
            className="nodrag nopan flex items-center gap-1 rounded-pill bg-surface border border-hairline px-1.5 py-1 text-micro text-ink"
            style={{ boxShadow: "var(--shadow-popover)" }}
          >
            {editing ? (
              <input
                type="text"
                value={draft}
                autoFocus
                placeholder="连线说明…"
                onChange={(e) => setDraft(e.target.value)}
                onBlur={commitLabel}
                onKeyDown={(e) => {
                  if (e.key === "Enter") commitLabel();
                  else if (e.key === "Escape") {
                    setDraft(label);
                    setEditing(false);
                  }
                }}
                className="w-28 h-6 px-2 rounded-pill bg-recessed text-micro text-ink outline-none focus:ring-1 focus:ring-accent"
              />
            ) : (
              <>
                {data?.onEdgeLabelChange ? (
                  <button
                    type="button"
                    aria-label="编辑连线文字"
                    onClick={() => {
                      setDraft(label);
                      setEditing(true);
                    }}
                    className="h-6 px-2 rounded-pill inline-flex items-center gap-1 text-ink-secondary hover:text-ink hover:bg-surface-hover transition-colors cursor-pointer"
                  >
                    <Icon name="pencil" size={12} />
                    <span>{label ? "改标签" : "加标签"}</span>
                  </button>
                ) : null}
                {data?.onDeleteEdge ? (
                  <button
                    type="button"
                    aria-label="删除连线"
                    onClick={() => data.onDeleteEdge?.(id)}
                    className="size-6 rounded-pill inline-flex items-center justify-center text-danger hover:bg-danger-surface transition-colors cursor-pointer"
                  >
                    <Icon name="trash" size={12} />
                  </button>
                ) : null}
              </>
            )}
          </div>
        </EdgeToolbar>
      ) : null}
    </>
  );
}
