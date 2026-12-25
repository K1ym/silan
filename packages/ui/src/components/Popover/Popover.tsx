import type { HTMLAttributes, ReactElement, ReactNode, Ref } from "react";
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
      {!isBar ? <PopoverPrimitive.Backdrop className={styles.backdrop} /> : null}
      <PopoverPrimitive.Positioner
        side={side}
        align={align}
        sideOffset={sideOffset}
        collisionPadding={12}
        className={cx(styles.positioner, !isBar && styles.sheetPositioner)}
      >
        <PopoverPrimitive.Popup
          ref={ref}
          data-size={size}
          className={cx(
            styles.popup,
            size === "sm" && styles.sm,
            isBar && styles.bar,
            !isBar && styles.sheetPopup,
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
    <div ref={ref} className={cx(styles.header, className)} {...rest}>
      {children}
    </div>
  );
}

function PopoverTitle({ ref, className, children, ...rest }: HTMLAttributes<HTMLHeadingElement> & { ref?: Ref<HTMLHeadingElement>; children: ReactNode }) {
  return (
    <PopoverPrimitive.Title ref={ref} className={cx(styles.title, className)} {...rest}>
      {children}
    </PopoverPrimitive.Title>
  );
}

function PopoverDescription({ ref, className, children, ...rest }: HTMLAttributes<HTMLParagraphElement> & { ref?: Ref<HTMLParagraphElement>; children: ReactNode }) {
  return (
    <PopoverPrimitive.Description ref={ref} className={cx(styles.description, className)} {...rest}>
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
    <div ref={ref} role={role} className={cx(styles.barSurface, className)} {...rest}>
      {children}
    </div>
  );
}

function PopoverBarSeparator({ ref, className, ...rest }: HTMLAttributes<HTMLSpanElement> & { ref?: Ref<HTMLSpanElement> }) {
  return <span ref={ref} className={cx(styles.barSeparator, className)} aria-hidden="true" {...rest} />;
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
