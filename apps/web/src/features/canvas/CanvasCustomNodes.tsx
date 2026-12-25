import { Handle, Position, type NodeProps } from "@xyflow/react";
import { Badge, Button, Icon, IconButton } from "@silan/ui";
import type { SilanFlowNode } from "./canvas-helpers.ts";

/**
 * Custom cool-mineral card node for Silan Infinite Canvas:
 * - Supports Dynamic Note cards (with refNote revision/tags + open trigger),
 *   Live Personal Software Surface cards (with calculated preview + C1 rule evolution trigger),
 *   and standard JSON Canvas 1.0 text/file/link/group nodes.
 */
export function SilanCanvasNode({ data, selected }: NodeProps<SilanFlowNode>) {
  return (
    <div
      className={`w3b-canvas-node${selected ? " is-selected" : ""}${data.surfaceSpec ? " is-surface" : ""}`}
      data-canvas-node-card={data.nodeId}
      data-canvas-node-kind={data.surfaceSpec ? "surface" : data.refNote ? "note" : data.nodeType}
    >
      <Handle type="target" position={Position.Left} className="w3b-canvas-handle" />
      <Handle type="source" position={Position.Right} className="w3b-canvas-handle" />

      <div className="w3b-canvas-node-head">
        <Badge
          variant={data.surfaceSpec ? "soft" : "outline"}
          tone={data.surfaceSpec ? "accent" : "neutral"}
        >
          {data.badgeLabel}
        </Badge>
        {data.onDeleteNode ? (
          <IconButton
            size="sm"
            aria-label={`移除节点 ${data.title}`}
            data-delete-canvas-node={data.nodeId}
            onClick={(e) => {
              e.stopPropagation();
              data.onDeleteNode?.(data.nodeId);
            }}
          >
            <Icon name="x" size="xs" />
          </IconButton>
        ) : null}
      </div>

      <div className="w3b-canvas-node-title">{data.title}</div>

      {data.surfaceValueLabel ? (
        <div className="w3b-canvas-node-metric" data-canvas-surface-value={data.nodeId}>
          {data.surfaceValueLabel}
        </div>
      ) : null}

      <p className="w3b-canvas-node-body">{data.body}</p>

      {data.isEvolvableSurface || data.refNote ? (
        <div className="w3b-canvas-node-foot">
          {data.isEvolvableSurface && data.onOpenEvolution ? (
            <Button
              size="sm"
              variant="secondary"
              data-canvas-evolve-btn={data.nodeId}
              onClick={(e) => {
                e.stopPropagation();
                data.onOpenEvolution?.(data.nodeId);
              }}
            >
              演进规则…
            </Button>
          ) : null}
          {data.refNote && data.onOpenRefNote ? (
            <Button
              size="sm"
              variant="ghost"
              data-canvas-open-note={data.refNote.id}
              onClick={(e) => {
                e.stopPropagation();
                data.onOpenRefNote?.(data.refNote!.id);
              }}
            >
              打开笔记
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
