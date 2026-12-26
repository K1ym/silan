import type { HTMLAttributes, ReactElement, ReactNode, Ref } from "react";
import { cn } from "../../lib/utils.ts";
import { PopoverPrimitive } from "../../primitives/index.ts";

export type PopoverSize = "bar" | "sm" | "md";

export interface PopoverProps {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
}

export interface PopoverTriggerProps extends HTMLAttributes<HTMLButtonElement> {
  ref?: Ref<HTMLButtonElement>;
  render?: ReactElement;
  children?: ReactNode;
}

export interface PopoverContentProps extends HTMLAttributes<HTMLDivElement> {
  ref?: Ref<HTMLDivElement>;
  size?: PopoverSize;
  side?: "top" | "bottom" | "left" | "right";
  align?: "start" | "center" | "end";
  sideOffset?: number;
  children: ReactNode;
}

export interface PopoverCloseProps extends HTMLAttributes<HTMLButtonElement> {
  ref?: Ref<HTMLButtonElement>;
  render?: ReactElement;
  children?: ReactNode;
}

export interface PopoverBarProps extends HTMLAttributes<HTMLDivElement> {
  ref?: Ref<HTMLDivElement>;
  children: ReactNode;
}

function PopoverRoot({ open, defaultOpen, onOpenChange, children }: PopoverProps) {
  return (
    <PopoverPrimitive.Root
      open={open}
      defaultOpen={defaultOpen}
      onOpenChange={(next) => onOpenChange?.(next)}
    >
      {children}
    </PopoverPrimitive.Root>
  );
}

function PopoverTrigger({ ref, render, className, children, ...rest }: PopoverTriggerProps) {
  return (
    <PopoverPrimitive.Trigger ref={ref} render={render} className={className} {...rest}>
      {children}
    </PopoverPrimitive.Trigger>
  );
}

function PopoverPortal({ children }: { children: ReactNode }) {
  return <PopoverPrimitive.Portal>{children}</PopoverPrimitive.Portal>;
}

function PopoverContent({
  ref,
  size = "md",
  side = "bottom",
  align = "start",
  sideOffset = 6,
  className,
  children,
  ...rest
}: PopoverContentProps) {
  const isBar = size === "bar";
  return (
    <>
      {!isBar ? <PopoverPrimitive.Backdrop className="fixed inset-0 z-40" /> : null}
      <PopoverPrimitive.Positioner
        side={side}
        align={align}
        sideOffset={sideOffset}
        collisionPadding={12}
        className="z-50"
      >
        <PopoverPrimitive.Popup
          ref={ref}
          data-size={size}
          className={cn(
            "relative rounded-xl border bg-popover not-dark:bg-clip-padding text-popover-foreground shadow-lg/5 outline-none",
            "before:pointer-events-none before:absolute before:inset-0 before:rounded-[calc(var(--radius-lg)-1px)] before:shadow-[0_1px_--theme(--color-black/4%)] dark:before:shadow-[0_-1px_--theme(--color-white/6%)]",
            isBar ? "p-1" : size === "sm" ? "w-64 p-3.5" : "w-88 p-4",
            className,
          )}
          {...rest}
        >
          {children}
        </PopoverPrimitive.Popup>
      </PopoverPrimitive.Positioner>
    </>
  );
}

function PopoverHeader({ ref, className, children, ...rest }: HTMLAttributes<HTMLDivElement> & { ref?: Ref<HTMLDivElement>; children: ReactNode }) {
  return (
    <div ref={ref} className={cn("mb-2 flex items-start justify-between gap-2", className)} {...rest}>
      {children}
    </div>
  );
}

function PopoverTitle({ ref, className, children, ...rest }: HTMLAttributes<HTMLHeadingElement> & { ref?: Ref<HTMLHeadingElement>; children: ReactNode }) {
  return (
    <PopoverPrimitive.Title ref={ref} className={cn("text-sm font-semibold text-foreground", className)} {...rest}>
      {children}
    </PopoverPrimitive.Title>
  );
}

function PopoverDescription({ ref, className, children, ...rest }: HTMLAttributes<HTMLParagraphElement> & { ref?: Ref<HTMLParagraphElement>; children: ReactNode }) {
  return (
    <PopoverPrimitive.Description ref={ref} className={cn("text-xs leading-relaxed text-muted-foreground", className)} {...rest}>
      {children}
    </PopoverPrimitive.Description>
  );
}

function PopoverClose({ ref, render, className, children, ...rest }: PopoverCloseProps) {
  return (
    <PopoverPrimitive.Close ref={ref} render={render} className={className} {...rest}>
      {children}
    </PopoverPrimitive.Close>
  );
}

function PopoverBar({ ref, role = "toolbar", className, children, ...rest }: PopoverBarProps) {
  return (
    <div
      ref={ref}
      role={role}
      className={cn(
        "inline-flex items-center gap-0.5 rounded-xl border bg-popover p-1 shadow-md",
        className,
      )}
      {...rest}
    >
      {children}
    </div>
  );
}

function PopoverBarSeparator({ ref, className, ...rest }: HTMLAttributes<HTMLSpanElement> & { ref?: Ref<HTMLSpanElement> }) {
  return <span ref={ref} className={cn("mx-1 h-4 w-px bg-border", className)} aria-hidden="true" {...rest} />;
}

export const Popover = {
  Root: PopoverRoot,
  Trigger: PopoverTrigger,
  Portal: PopoverPortal,
  Content: PopoverContent,
  Header: PopoverHeader,
  Title: PopoverTitle,
  Description: PopoverDescription,
  Close: PopoverClose,
  Bar: PopoverBar,
  BarSeparator: PopoverBarSeparator,
};
