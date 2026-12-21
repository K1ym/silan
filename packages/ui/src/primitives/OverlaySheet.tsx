import type { ReactNode, RefObject } from "react";
import { Drawer } from "@base-ui/react/drawer";
import { cn } from "../lib/cn";

export type OverlaySheetProps = {
  open: boolean;
  side: "left" | "right";
  label: string;
  containerRef?: RefObject<HTMLDivElement | null>;
  className?: string;
  onClose: () => void;
  children: ReactNode;
};

/**
 * Single-Source Floating Side Overlay Sheet Primitive (`@base-ui/react` Drawer):
 * - Owns side-sheet `fixed inset-0` + `.mat-scrim` + `.anim-slide-left/right`.
 * - Ensures drawer popup strictly stacks above the scrim (`z-50` viewport/popup over `z-40` backdrop).
 */
export function OverlaySheet({
  open,
  side,
  label,
  containerRef,
  className,
  onClose,
  children,
}: OverlaySheetProps) {
  return (
    <Drawer.Root
      open={open}
      modal
      swipeDirection={side}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
    >
      <Drawer.Portal>
        <Drawer.Backdrop className="mat-scrim anim-fade-in fixed inset-0 z-40" />
        <Drawer.Viewport
          className={cn(
            "fixed inset-0 z-50 flex p-2 sm:p-3",
            side === "right" ? "justify-end" : "justify-start",
          )}
        >
          <Drawer.Popup
            ref={containerRef}
            aria-label={label}
            className={cn(
              "relative z-10 h-full max-w-[calc(100vw-16px)] outline-none",
              side === "right" ? "anim-slide-right" : "anim-slide-left",
              className,
            )}
          >
            <Drawer.Title className="sr-only">{label}</Drawer.Title>
            {children}
          </Drawer.Popup>
        </Drawer.Viewport>
      </Drawer.Portal>
    </Drawer.Root>
  );
}
