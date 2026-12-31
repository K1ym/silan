import type { ReactNode } from "react";
import { XyflowAdapter } from "./engines/xyflow/XyflowAdapter.tsx";
import type {
  InfiniteCanvasConnection,
  InfiniteCanvasEdge,
  InfiniteCanvasNode,
  InfiniteCanvasNodeMove,
  InfiniteCanvasNodeResize,
  InfiniteCanvasReconnect,
  InfiniteCanvasRenderNodeContext,
  InfiniteCanvasSelectionDelete,
} from "./types.ts";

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

export function InfiniteCanvas(props: InfiniteCanvasProps) {
  return <XyflowAdapter {...props} />;
}
