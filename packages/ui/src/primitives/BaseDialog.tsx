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

function isElementTrulyVisibleAndInteractive(el: HTMLElement): boolean {
  if (el.hasAttribute("data-closed")) return false;
  let cur: HTMLElement | null = el;
  while (cur && cur !== document.documentElement) {
    if (cur.hidden || cur.getAttribute("aria-hidden") === "true" || cur.hasAttribute("data-closed")) {
      return false;
    }
    const cs = window.getComputedStyle(cur);
    if (
      cs.display === "none" ||
      cs.visibility === "hidden" ||
      cs.pointerEvents === "none" ||
      parseFloat(cs.opacity || "1") < 0.05
    ) {
      return false;
    }
    cur = cur.parentElement;
  }
  const r = el.getBoundingClientRect();
  return r.width > 1 && r.height > 1;
}

function hasVisibleFloatingMenuOrListbox(): boolean {
  if (typeof document === "undefined") return false;
  const candidates = document.querySelectorAll('[role="menu"], [role="listbox"]');
  for (const el of candidates) {
    if (el instanceof HTMLElement && isElementTrulyVisibleAndInteractive(el)) {
      return true;
    }
  }
  return false;
}

function handleGlobalDialogEscape(e: KeyboardEvent): void {
  if (e.key !== "Escape") return;
  if (hasVisibleFloatingMenuOrListbox()) return;
  const topmost = openDialogStack[openDialogStack.length - 1];
  if (!topmost || topmost.closedByEscape) return;
  topmost.closedByEscape = true;
  e.preventDefault();
  e.stopPropagation();
  topmost.close();
}

function syncGlobalEscapeListener(): void {
  if (typeof window === "undefined") return;
  if (openDialogStack.length > 0 && !windowEscapeListenerInstalled) {
    window.addEventListener("keydown", handleGlobalDialogEscape, true);
    windowEscapeListenerInstalled = true;
  } else if (openDialogStack.length === 0 && windowEscapeListenerInstalled) {
    window.removeEventListener("keydown", handleGlobalDialogEscape, true);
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
          data-silan-dialog="true"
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
