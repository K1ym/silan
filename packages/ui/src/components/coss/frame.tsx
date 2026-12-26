import type * as React from "react";
import { cn } from "../../lib/utils.ts";

export function Frame({
  className,
  ...props
}: React.ComponentProps<"div">): React.ReactElement {
  return (
    <div
      className={cn(
        "relative flex flex-col rounded-[16px] border border-border/60 bg-card-tray p-1.5",
        "*:[[data-slot=frame-panel]+[data-slot=frame-panel]]:mt-1.5",
        className,
      )}
      data-slot="frame"
      {...props}
    />
  );
}

export function FramePanel({
  className,
  ...props
}: React.ComponentProps<"div">): React.ReactElement {
  return (
    <div
      className={cn(
        "relative rounded-[10px] border border-border/80 bg-card bg-clip-padding p-4 shadow-xs",
        className,
      )}
      data-slot="frame-panel"
      {...props}
    />
  );
}

export function FrameHeader({
  className,
  ...props
}: React.ComponentProps<"header">): React.ReactElement {
  return (
    <header
      className={cn("flex flex-col gap-0.5 px-3.5 pt-2.5 pb-2", className)}
      data-slot="frame-panel-header"
      {...props}
    />
  );
}

export function FrameTitle({
  className,
  ...props
}: React.ComponentProps<"div">): React.ReactElement {
  return (
    <div
      className={cn("text-[13px] font-semibold leading-snug text-foreground", className)}
      data-slot="frame-panel-title"
      {...props}
    />
  );
}

export function FrameDescription({
  className,
  ...props
}: React.ComponentProps<"div">): React.ReactElement {
  return (
    <div
      className={cn("text-xs leading-relaxed text-muted-foreground", className)}
      data-slot="frame-panel-description"
      {...props}
    />
  );
}

export function FrameFooter({
  className,
  ...props
}: React.ComponentProps<"footer">): React.ReactElement {
  return (
    <footer
      className={cn("px-3.5 pt-2 pb-1.5 text-xs text-muted-foreground", className)}
      data-slot="frame-panel-footer"
      {...props}
    />
  );
}
