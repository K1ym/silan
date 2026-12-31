import type { ReactNode } from "react";

export type InfiniteCanvasSide = "top" | "right" | "bottom" | "left";

export type InfiniteCanvasNodeKind =
  | "text"
  | "file"
  | "link"
  | "group"
  | "note"
  | "surface";

export interface InfiniteCanvasNode<TData = unknown> {
  readonly id: string;
  readonly kind: InfiniteCanvasNodeKind;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly label?: string;
  readonly color?: string;
  readonly selected?: boolean;
  readonly data?: TData;
}

export interface InfiniteCanvasEdge {
  readonly id: string;
  readonly fromNode: string;
  readonly toNode: string;
  readonly fromSide?: InfiniteCanvasSide;
  readonly toSide?: InfiniteCanvasSide;
  readonly label?: string;
  readonly color?: string;
}

export interface InfiniteCanvasNodeMove {
  readonly id: string;
  readonly x: number;
  readonly y: number;
}

export interface InfiniteCanvasNodeResize {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface InfiniteCanvasConnection {
  readonly fromNode: string;
  readonly toNode: string;
  readonly fromSide?: InfiniteCanvasSide;
  readonly toSide?: InfiniteCanvasSide;
}

export interface InfiniteCanvasReconnect {
  readonly edgeId: string;
  readonly fromNode: string;
  readonly toNode: string;
  readonly fromSide?: InfiniteCanvasSide;
  readonly toSide?: InfiniteCanvasSide;
}

export interface InfiniteCanvasSelectionDelete {
  readonly nodeIds: string[];
  readonly edgeIds: string[];
}

export interface InfiniteCanvasRenderNodeContext {
  readonly selected: boolean;
}

export interface InfiniteCanvasProps {
  readonly nodes: readonly InfiniteCanvasNode[];
  readonly edges: readonly InfiniteCanvasEdge[];
  readonly renderNode: (
    node: InfiniteCanvasNode,
    ctx: InfiniteCanvasRenderNodeContext,
  ) => ReactNode;
  readonly onMoveNodes?: (moves: readonly InfiniteCanvasNodeMove[]) => void;
  readonly onResizeNode?: (resize: InfiniteCanvasNodeResize) => void;
  readonly onConnect?: (edge: InfiniteCanvasConnection) => void;
  readonly onReconnectEdge?: (reconnect: InfiniteCanvasReconnect) => void;
  readonly onDeleteSelection?: (selection: InfiniteCanvasSelectionDelete) => void;
  readonly onSelectNode?: (nodeId: string | null) => void;
  readonly onEdgeLabelChange?: (edgeId: string, label: string) => void;
  readonly onGroupLabelChange?: (nodeId: string, label: string) => void;
  readonly showGrid?: boolean;
  readonly readOnly?: boolean;
  readonly className?: string;
}
