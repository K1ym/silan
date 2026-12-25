import type { ReactElement, ReactNode } from "react";
import { cx } from "../../foundation/index.ts";
import { PopoverPrimitive } from "../../primitives/index.ts";
import styles from "./Popover.module.css";

export type PopoverSize = "bar" | "sm" | "md";

export interface PopoverProps {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
}

export interface PopoverTriggerProps {
  render?: ReactElement;
  className?: string;
  children?: ReactNode;
}

export interface PopoverContentProps {
  size?: PopoverSize;
  side?: "top" | "bottom" | "left" | "right";
  align?: "start" | "center" | "end";
  sideOffset?: number;
  className?: string;
  children: ReactNode;
}

export interface PopoverCloseProps {
  render?: ReactElement;
  className?: string;
  children?: ReactNode;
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

function PopoverTrigger({ render, className, children }: PopoverTriggerProps) {
  return (
    <PopoverPrimitive.Trigger render={render} className={className}>
      {children}
    </PopoverPrimitive.Trigger>
  );
}

function PopoverPortal({ children }: { children: ReactNode }) {
  return <PopoverPrimitive.Portal>{children}</PopoverPrimitive.Portal>;
}

function PopoverContent({
  size = "md",
  side = "bottom",
  align = "start",
  sideOffset = 6,
  className,
  children,
}: PopoverContentProps) {
  const isBar = size === "bar";
  return (
    <>
      {!isBar ? <PopoverPrimitive.Backdrop className={styles.backdrop} /> : null}
      <PopoverPrimitive.Positioner
        side={side}
        align={align}
        sideOffset={sideOffset}
        collisionPadding={12}
        className={cx(styles.positioner, !isBar && styles.sheetPositioner)}
      >
        <PopoverPrimitive.Popup
          data-size={size}
          className={cx(
            styles.popup,
            size === "sm" && styles.sm,
            isBar && styles.bar,
            !isBar && styles.sheetPopup,
            className,
          )}
        >
          {children}
        </PopoverPrimitive.Popup>
      </PopoverPrimitive.Positioner>
    </>
  );
}

function PopoverHeader({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cx(styles.header, className)}>{children}</div>;
}

function PopoverTitle({ className, children }: { className?: string; children: ReactNode }) {
  return <PopoverPrimitive.Title className={cx(styles.title, className)}>{children}</PopoverPrimitive.Title>;
}

function PopoverDescription({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <PopoverPrimitive.Description className={cx(styles.description, className)}>
      {children}
    </PopoverPrimitive.Description>
  );
}

function PopoverClose({ render, className, children }: PopoverCloseProps) {
  return (
    <PopoverPrimitive.Close render={render} className={className}>
      {children}
    </PopoverPrimitive.Close>
  );
}

function PopoverBar({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cx(styles.barSurface, className)}>{children}</div>;
}

function PopoverBarSeparator({ className }: { className?: string }) {
  return <span className={cx(styles.barSeparator, className)} aria-hidden="true" />;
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
