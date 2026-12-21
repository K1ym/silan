import type { KeyboardEvent, ReactNode } from "react";
import { Dialog } from "@base-ui/react/dialog";
import { cn } from "../lib/cn";

export type OverlayModalProps = {
  open: boolean;
  label: string;
  align?: "center" | "top";
  maxWidthClass?: string;
  panelClassName?: string;
  forceBackdrop?: boolean;
  onClose: () => void;
  onKeyDown?: (e: KeyboardEvent<HTMLDivElement>) => void;
  children: ReactNode;
};

/**
 * Single-Source Accessible Modal Portal Primitive (`@base-ui/react` Dialog):
 * - Owns the ONLY modal `fixed inset-0` + `.mat-scrim` + `.mat-glass-chrome` container.
 * - Natively supports nested `<OverlayModal>` with top-most-only `Escape` dismissal,
 *   focus trapping, and opener focus restoration.
 */
export function OverlayModal({
  open,
  label,
  align = "center",
  maxWidthClass = "max-w-[560px]",
  panelClassName,
  forceBackdrop = false,
  onClose,
  onKeyDown,
  children,
}: OverlayModalProps) {
  return (
    <Dialog.Root
      open={open}
      modal
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop
          forceRender={forceBackdrop}
          className="mat-scrim anim-fade-in fixed inset-0 z-50"
        />
        <Dialog.Viewport
          className={cn(
            "fixed inset-0 z-50 flex justify-center px-3 sm:px-4",
            align === "top" ? "items-start pt-[10%]" : "items-center py-3 sm:py-4",
          )}
        >
          <Dialog.Popup
            aria-label={label}
            onKeyDown={onKeyDown}
            className={cn(
              "mat-glass-chrome anim-pop-in relative z-10 w-full overflow-hidden rounded-chin outline-none",
              maxWidthClass,
              panelClassName,
            )}
          >
            <Dialog.Title className="sr-only">{label}</Dialog.Title>
            {children}
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
