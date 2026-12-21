import { createContext, useContext } from "react";
import {
  Group,
  Panel,
  Separator,
  useGroupRef,
  usePanelRef,
  type GroupImperativeHandle,
  type GroupProps,
  type Layout,
  type Orientation,
  type PanelImperativeHandle,
  type PanelProps,
  type PanelSize,
  type SeparatorProps,
} from "react-resizable-panels";
import { cn } from "../lib/cn";

const ResizableOrientationContext = createContext<Orientation>("horizontal");

export type ResizablePanelGroupProps = GroupProps;
export type ResizablePanelProps = PanelProps;

export interface ResizableHandleProps extends SeparatorProps {
  /** Override group orientation when rendering a handle outside `ResizablePanelGroup`. */
  orientation?: Orientation;
  /** Render restrained tactile grip dots centered along the resize handle. */
  withGrip?: boolean;
  /** Accessible label fallback when `aria-label` is not explicitly provided. */
  ariaLabel?: string;
}

/**
 * Headless resizable split-pane group wrapping `react-resizable-panels` v4 `Group`.
 * Preserves direct DOM child invariants for `ResizablePanel` and `ResizableHandle`.
 */
export function ResizablePanelGroup({
  orientation = "horizontal",
  className,
  children,
  ...props
}: ResizablePanelGroupProps) {
  return (
    <ResizableOrientationContext.Provider value={orientation}>
      <Group
        orientation={orientation}
        data-silan-control="resizable-group"
        className={cn("min-h-0 min-w-0 overflow-hidden", className)}
        {...props}
      >
        {children}
      </Group>
    </ResizableOrientationContext.Provider>
  );
}

/**
 * Individual resizable pane wrapping `react-resizable-panels` v4 `Panel`.
 */
export function ResizablePanel({ className, ...props }: ResizablePanelProps) {
  return (
    <Panel
      data-silan-control="resizable-panel"
      className={cn("min-h-0 min-w-0", className)}
      {...props}
    />
  );
}

/**
 * Tactile resize separator wrapping `react-resizable-panels` v4 `Separator`.
 * Skins with `.silan-resize-sep` for horizontal groups and a matching hairline grip for vertical groups.
 */
export function ResizableHandle({
  orientation,
  withGrip = false,
  ariaLabel,
  "aria-label": ariaLabelProp,
  className,
  children,
  ...props
}: ResizableHandleProps) {
  const groupOrientation = useContext(ResizableOrientationContext);
  const resolvedOrientation = orientation ?? groupOrientation;
  const isVerticalGroup = resolvedOrientation === "vertical";
  const accessibleLabel =
    ariaLabelProp ?? ariaLabel ?? (isVerticalGroup ? "调整上下区域高度" : "调整左右面板宽度");

  return (
    <Separator
      aria-label={accessibleLabel}
      data-silan-control="resizable-handle"
      data-group-orientation={resolvedOrientation}
      className={cn(
        isVerticalGroup
          ? "group/resize relative flex h-2.5 w-full shrink-0 cursor-row-resize items-center justify-center bg-transparent outline-none focus-visible:ring-2 focus-visible:ring-ring-accent"
          : "silan-resize-sep group/resize flex shrink-0 items-center justify-center focus-visible:ring-2 focus-visible:ring-ring-accent",
        className,
      )}
      {...props}
    >
      {isVerticalGroup && !withGrip && (
        <span
          aria-hidden="true"
          className="h-0.5 w-10 rounded-full bg-line transition-colors duration-fast group-hover/resize:bg-line-accent group-focus-visible/resize:bg-accent group-data-[separator=hover]/resize:bg-line-accent group-data-[separator=active]/resize:bg-accent"
        />
      )}
      {withGrip && (
        <span
          aria-hidden="true"
          className={cn(
            "relative z-10 inline-flex items-center justify-center rounded-badge border border-line bg-surface text-ink-4 shadow-hairline transition-colors duration-fast",
            "group-hover/resize:border-line-accent group-hover/resize:text-accent-ink",
            "group-focus-visible/resize:border-accent group-focus-visible/resize:text-accent-ink",
            "group-data-[separator=active]/resize:border-accent group-data-[separator=active]/resize:text-accent-ink",
            isVerticalGroup ? "h-2 flex-row gap-1 px-2" : "w-2 flex-col gap-1 py-2",
          )}
        >
          <span className="size-0.5 rounded-full bg-current" />
          <span className="size-0.5 rounded-full bg-current" />
          <span className="size-0.5 rounded-full bg-current" />
        </span>
      )}
      {children}
    </Separator>
  );
}

export {
  useGroupRef,
  usePanelRef,
  type GroupImperativeHandle,
  type Layout,
  type PanelImperativeHandle,
  type PanelSize,
};
