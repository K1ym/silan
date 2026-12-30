import type { ReactElement, ReactNode } from "react";
import { Popover as BaseUiPopover } from "@base-ui/react/popover";
import { cn } from "../lib/cn.ts";

export interface BasePopoverProps {
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly trigger: ReactElement;
  readonly children: ReactNode;
  readonly align?: "start" | "center" | "end";
  readonly side?: "top" | "bottom" | "left" | "right";
  readonly sideOffset?: number;
  readonly popupClassName?: string;
}

export function BasePopover({
  open,
  onOpenChange,
  trigger,
  children,
  align = "start",
  side = "bottom",
  sideOffset = 6,
  popupClassName,
}: BasePopoverProps) {
  return (
    <BaseUiPopover.Root open={open} onOpenChange={onOpenChange}>
      <BaseUiPopover.Trigger render={trigger} />
      <BaseUiPopover.Portal>
        <BaseUiPopover.Positioner align={align} side={side} sideOffset={sideOffset} className="z-50">
          <BaseUiPopover.Popup
            className={cn(
              "rounded-control bg-surface p-3 text-ink outline-none",
              popupClassName,
            )}
            style={{ boxShadow: "var(--shadow-popover)" }}
          >
            {children}
          </BaseUiPopover.Popup>
        </BaseUiPopover.Positioner>
      </BaseUiPopover.Portal>
    </BaseUiPopover.Root>
  );
}
