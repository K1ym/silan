import type { HTMLAttributes, ReactElement, ReactNode, Ref, RefObject } from "react";
import { cn } from "../../lib/utils.ts";
import { DialogPrimitive } from "../../primitives/index.ts";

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
  return (
    <DialogPrimitive.Backdrop
      ref={ref}
      className={cn(
        "fixed inset-0 z-50 bg-[var(--color-scrim)] transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0",
        className,
      )}
      {...rest}
    />
  );
}

function DialogContent({ ref, initialFocus, finalFocus, className, children, ...rest }: DialogContentProps) {
  return (
    <>
      <DialogBackdrop />
      <DialogPrimitive.Viewport className="fixed inset-0 z-50 flex items-center justify-center p-4">
        <DialogPrimitive.Popup
          ref={ref}
          initialFocus={initialFocus}
          finalFocus={finalFocus}
          className={cn(
            "relative flex max-h-[85%] w-full max-w-lg flex-col rounded-2xl border bg-popover not-dark:bg-clip-padding p-6 text-popover-foreground shadow-lg transition-[opacity,transform] duration-150",
            "before:pointer-events-none before:absolute before:inset-0 before:rounded-[calc(var(--radius-xl)-1px)] before:shadow-[0_1px_--theme(--color-black/4%)] dark:before:shadow-[0_-1px_--theme(--color-white/6%)]",
            "data-ending-style:scale-98 data-ending-style:opacity-0 data-starting-style:scale-98 data-starting-style:opacity-0",
            className,
          )}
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
    <div ref={ref} className={cn("flex flex-col gap-1.5 pb-4", className)} {...rest}>
      {children}
    </div>
  );
}

function DialogTitle({ ref, className, children, ...rest }: HTMLAttributes<HTMLHeadingElement> & { ref?: Ref<HTMLHeadingElement>; children: ReactNode }) {
  return (
    <DialogPrimitive.Title ref={ref} className={cn("text-lg font-semibold tracking-tight text-foreground", className)} {...rest}>
      {children}
    </DialogPrimitive.Title>
  );
}

function DialogDescription({ ref, className, children, ...rest }: HTMLAttributes<HTMLParagraphElement> & { ref?: Ref<HTMLParagraphElement>; children: ReactNode }) {
  return (
    <DialogPrimitive.Description ref={ref} className={cn("text-sm leading-relaxed text-muted-foreground", className)} {...rest}>
      {children}
    </DialogPrimitive.Description>
  );
}

function DialogBody({ ref, className, children, ...rest }: HTMLAttributes<HTMLDivElement> & { ref?: Ref<HTMLDivElement>; children: ReactNode }) {
  return (
    <div ref={ref} className={cn("flex flex-col gap-3 py-1", className)} {...rest}>
      {children}
    </div>
  );
}

function DialogFooter({ ref, split = false, className, children, ...rest }: DialogFooterProps) {
  return (
    <div
      ref={ref}
      className={cn(
        "mt-5 flex items-center gap-2 pt-4 border-t border-border",
        split ? "justify-between" : "justify-end",
        className,
      )}
      {...rest}
    >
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
