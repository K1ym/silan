import type { ReactNode } from "react";
import { Dialog as BaseUiDialog } from "@base-ui/react/dialog";

export interface BaseDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly title: string;
  readonly description?: string;
  readonly children: ReactNode;
  readonly panelClassName?: string;
  readonly backdropClassName?: string;
}

export function BaseDialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  panelClassName,
  backdropClassName,
}: BaseDialogProps) {
  return (
    <BaseUiDialog.Root open={open} onOpenChange={onOpenChange}>
      <BaseUiDialog.Portal>
        <BaseUiDialog.Backdrop
          className={
            backdropClassName ??
            "fixed inset-0 z-50 bg-overlay transition-opacity duration-150"
          }
        />
        <BaseUiDialog.Popup
          aria-label={title}
          className={
            panelClassName ??
            "fixed left-1/2 top-1/2 z-50 w-full max-w-[680px] -translate-x-1/2 -translate-y-1/2 rounded-card bg-surface border border-hairline overflow-hidden"
          }
          style={{ boxShadow: "var(--shadow-popover)" }}
        >
          <BaseUiDialog.Title className="sr-only">{title}</BaseUiDialog.Title>
          {description ? (
            <BaseUiDialog.Description className="sr-only">
              {description}
            </BaseUiDialog.Description>
          ) : null}
          {children}
        </BaseUiDialog.Popup>
      </BaseUiDialog.Portal>
    </BaseUiDialog.Root>
  );
}
