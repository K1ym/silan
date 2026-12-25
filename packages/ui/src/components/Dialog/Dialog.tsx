import type { HTMLAttributes, ReactElement, ReactNode, Ref, RefObject } from "react";
import { cx } from "../../foundation/index.ts";
import { DialogPrimitive } from "../../primitives/index.ts";
import styles from "./Dialog.module.css";

export interface DialogProps {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
}

export interface DialogTriggerProps extends HTMLAttributes<HTMLButtonElement> {
  ref?: Ref<HTMLButtonElement>;
  render?: ReactElement;
  children?: ReactNode;
}

export interface DialogContentProps extends HTMLAttributes<HTMLDivElement> {
  ref?: Ref<HTMLDivElement>;
  initialFocus?: boolean | RefObject<HTMLElement | null>;
  finalFocus?: boolean | RefObject<HTMLElement | null>;
  children: ReactNode;
}

export interface DialogFooterProps extends HTMLAttributes<HTMLDivElement> {
  ref?: Ref<HTMLDivElement>;
  split?: boolean;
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

function DialogTrigger({ ref, render, className, children, ...rest }: DialogTriggerProps) {
  return (
    <DialogPrimitive.Trigger ref={ref} render={render} className={className} {...rest}>
      {children}
    </DialogPrimitive.Trigger>
  );
}

function DialogPortal({ children }: { children: ReactNode }) {
  return <DialogPrimitive.Portal>{children}</DialogPrimitive.Portal>;
}

function DialogBackdrop({ ref, className, ...rest }: HTMLAttributes<HTMLDivElement> & { ref?: Ref<HTMLDivElement> }) {
  return <DialogPrimitive.Backdrop ref={ref} className={cx(styles.backdrop, className)} {...rest} />;
}

function DialogContent({ ref, initialFocus, finalFocus, className, children, ...rest }: DialogContentProps) {
  return (
    <>
      <DialogBackdrop />
      <DialogPrimitive.Viewport className={styles.viewport}>
        <DialogPrimitive.Popup
          ref={ref}
          initialFocus={initialFocus}
          finalFocus={finalFocus}
          className={cx(styles.popup, className)}
          {...rest}
        >
          {children}
        </DialogPrimitive.Popup>
      </DialogPrimitive.Viewport>
    </>
  );
}

function DialogHeader({ ref, className, children, ...rest }: HTMLAttributes<HTMLDivElement> & { ref?: Ref<HTMLDivElement>; children: ReactNode }) {
  return (
    <div ref={ref} className={cx(styles.header, className)} {...rest}>
      {children}
    </div>
  );
}

function DialogTitle({ ref, className, children, ...rest }: HTMLAttributes<HTMLHeadingElement> & { ref?: Ref<HTMLHeadingElement>; children: ReactNode }) {
  return (
    <DialogPrimitive.Title ref={ref} className={cx(styles.title, className)} {...rest}>
      {children}
    </DialogPrimitive.Title>
  );
}

function DialogDescription({ ref, className, children, ...rest }: HTMLAttributes<HTMLParagraphElement> & { ref?: Ref<HTMLParagraphElement>; children: ReactNode }) {
  return (
    <DialogPrimitive.Description ref={ref} className={cx(styles.description, className)} {...rest}>
      {children}
    </DialogPrimitive.Description>
  );
}

function DialogBody({ ref, className, children, ...rest }: HTMLAttributes<HTMLDivElement> & { ref?: Ref<HTMLDivElement>; children: ReactNode }) {
  return (
    <div ref={ref} className={cx(styles.body, className)} {...rest}>
      {children}
    </div>
  );
}

function DialogFooter({ ref, split = false, className, children, ...rest }: DialogFooterProps) {
  return (
    <div ref={ref} className={cx(styles.footer, split && styles.footerSplit, className)} {...rest}>
      {children}
    </div>
  );
}

function DialogClose({
  ref,
  render,
  className,
  children,
  ...rest
}: HTMLAttributes<HTMLButtonElement> & {
  ref?: Ref<HTMLButtonElement>;
  render?: ReactElement;
  children?: ReactNode;
}) {
  return (
    <DialogPrimitive.Close ref={ref} render={render} className={className} {...rest}>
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
