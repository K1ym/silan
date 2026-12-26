import type { ComponentProps } from "react";
import {
  Group,
  Panel,
  Separator,
  type GroupProps,
  type PanelProps,
  type SeparatorProps,
} from "react-resizable-panels";
import { cn } from "../../lib/utils.ts";

export type ResizablePanelGroupProps = GroupProps;
export type ResizablePanelProps = PanelProps;
export interface ResizableHandleProps extends SeparatorProps {
  withHandle?: boolean;
}

export function ResizablePanelGroup({ className, ...props }: ResizablePanelGroupProps) {
  return (
    <Group
      data-slot="resizable-panel-group"
      className={cn(
        "flex h-full w-full aria-[orientation=vertical]:flex-col",
        className,
      )}
      {...props}
    />
  );
}

export function ResizablePanel({ className, ...props }: ResizablePanelProps) {
  return (
    <Panel
      data-slot="resizable-panel"
      className={cn("min-w-0 min-h-0", className)}
      {...props}
    />
  );
}

export function ResizableHandle({
  withHandle = false,
  className,
  ...props
}: ResizableHandleProps & ComponentProps<typeof Separator>) {
  return (
    <Separator
      data-slot="resizable-handle"
      className={cn(
        "group relative flex w-px shrink-0 items-center justify-center bg-border transition-colors",
        "after:absolute after:inset-y-0 after:left-1/2 after:w-2.5 after:-translate-x-1/2",
        "hover:bg-brand focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-brand",
        "data-[separator=active]:bg-brand",
        "aria-[orientation=horizontal]:h-px aria-[orientation=horizontal]:w-full aria-[orientation=horizontal]:after:inset-x-0 aria-[orientation=horizontal]:after:top-1/2 aria-[orientation=horizontal]:after:h-2.5 aria-[orientation=horizontal]:after:w-full aria-[orientation=horizontal]:after:-translate-y-1/2 aria-[orientation=horizontal]:after:translate-x-0",
        className,
      )}
      {...props}
    >
      {withHandle ? (
        <div className="z-10 flex h-6 w-2.5 items-center justify-center rounded-xs border border-border bg-card shadow-xs transition-colors group-hover:border-brand/50">
          <span className="h-2.5 w-0.5 rounded-full bg-muted-foreground/45 group-hover:bg-brand" />
        </div>
      ) : null}
    </Separator>
  );
}
