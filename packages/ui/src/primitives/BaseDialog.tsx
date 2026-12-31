import { useEffect, useRef, type ReactNode } from "react";
import { Dialog as BaseUiDialog } from "@base-ui/react/dialog";

interface OpenDialogStackEntry {
  readonly id: number;
  readonly close: () => void;
  closedByEscape: boolean;
}

let dialogStackSeq = 0;
const openDialogStack: OpenDialogStackEntry[] = [];
let windowEscapeListenerInstalled = false;

function handleGlobalDialogEscape(e: KeyboardEvent): void {
  if (e.key !== "Escape" || e.defaultPrevented) return;
  const topmost = openDialogStack[openDialogStack.length - 1];
  if (!topmost || topmost.closedByEscape) return;
  topmost.closedByEscape = true;
  e.preventDefault();
  topmost.close();
}

function syncGlobalEscapeListener(): void {
  if (typeof window === "undefined") return;
  if (openDialogStack.length > 0 && !windowEscapeListenerInstalled) {
    // Capture-phase fallback only acts when target didn't consume Escape in bubble phase:
    // use bubble phase on window so inner popovers/menus/inputs get first chance to preventDefault(),
    // while focus on document.body still bubbles cleanly to window.
    window.addEventListener("keydown", handleGlobalDialogEscape);
    windowEscapeListenerInstalled = true;
  } else if (openDialogStack.length === 0 && windowEscapeListenerInstalled) {
    window.removeEventListener("keydown", handleGlobalDialogEscape);
    windowEscapeListenerInstalled = false;
  }
}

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
  const onOpenChangeRef = useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;
  const entryRef = useRef<OpenDialogStackEntry | null>(null);

  useEffect(() => {
    if (!open) return;
    const entry: OpenDialogStackEntry = {
      id: ++dialogStackSeq,
      close: () => onOpenChangeRef.current(false),
      closedByEscape: false,
    };
    entryRef.current = entry;
    openDialogStack.push(entry);
    syncGlobalEscapeListener();

    return () => {
      const idx = openDialogStack.findIndex((item) => item.id === entry.id);
      if (idx !== -1) openDialogStack.splice(idx, 1);
      if (entryRef.current?.id === entry.id) entryRef.current = null;
      syncGlobalEscapeListener();
    };
  }, [open]);

  return (
    <BaseUiDialog.Root
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && entryRef.current) {
          entryRef.current.closedByEscape = true;
        }
        onOpenChange(nextOpen);
      }}
    >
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
