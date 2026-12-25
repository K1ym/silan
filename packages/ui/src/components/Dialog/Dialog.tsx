import type { ReactElement, ReactNode, RefObject } from "react";
import { cx } from "../../foundation/index.ts";
import { DialogPrimitive } from "../../primitives/index.ts";
import styles from "./Dialog.module.css";

export interface DialogProps {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
}

export interface DialogTriggerProps {
  render?: ReactElement;
  className?: string;
  children?: ReactNode;
}

export interface DialogContentProps {
  initialFocus?: boolean | RefObject<HTMLElement | null>;
  finalFocus?: boolean | RefObject<HTMLElement | null>;
  className?: string;
  children: ReactNode;
}

export interface DialogFooterProps {
  split?: boolean;
  className?: string;
  children: ReactNode;
}

function DialogRoot({ open, defaultOpen, onOpenChange, children }: DialogProps) {
  return (
    <DialogPrimitive.Root
      open={open}
      defaultOpen={defaultOpen}
      onOpenChange={(next) => onOpenChange?.(next)}
    >
      {children}
    </DialogPrimitive.Root>
  );
}

function DialogTrigger({ render, className, children }: DialogTriggerProps) {
  return (
    <DialogPrimitive.Trigger render={render} className={className}>
      {children}
    </DialogPrimitive.Trigger>
  );
}

function DialogPortal({ children }: { children: ReactNode }) {
  return <DialogPrimitive.Portal>{children}</DialogPrimitive.Portal>;
}

function DialogBackdrop({ className }: { className?: string }) {
  return <DialogPrimitive.Backdrop className={cx(styles.backdrop, className)} />;
}

function DialogContent({ initialFocus, finalFocus, className, children }: DialogContentProps) {
  return (
    <>
      <DialogBackdrop />
      <DialogPrimitive.Viewport className={styles.viewport}>
        <DialogPrimitive.Popup
          initialFocus={initialFocus}
          finalFocus={finalFocus}
          className={cx(styles.popup, className)}
        >
          {children}
        </DialogPrimitive.Popup>
      </DialogPrimitive.Viewport>
    </>
  );
}

function DialogHeader({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cx(styles.header, className)}>{children}</div>;
}

function DialogTitle({ className, children }: { className?: string; children: ReactNode }) {
  return <DialogPrimitive.Title className={cx(styles.title, className)}>{children}</DialogPrimitive.Title>;
}

function DialogDescription({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <DialogPrimitive.Description className={cx(styles.description, className)}>
      {children}
    </DialogPrimitive.Description>
  );
}

function DialogBody({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cx(styles.body, className)}>{children}</div>;
}

function DialogFooter({ split = false, className, children }: DialogFooterProps) {
  return <div className={cx(styles.footer, split && styles.footerSplit, className)}>{children}</div>;
}

function DialogClose({
  render,
  className,
  children,
}: {
  render?: ReactElement;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <DialogPrimitive.Close render={render} className={className}>
      {children}
    </DialogPrimitive.Close>
  );
}

export const Dialog = {
  Root: DialogRoot,
  Trigger: DialogTrigger,
  Portal: DialogPortal,
  Backdrop: DialogBackdrop,
  Content: DialogContent,
  Header: DialogHeader,
  Title: DialogTitle,
  Description: DialogDescription,
  Body: DialogBody,
  Footer: DialogFooter,
  Close: DialogClose,
};
