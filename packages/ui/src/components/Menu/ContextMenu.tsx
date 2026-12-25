import type { HTMLAttributes, ReactNode, Ref } from "react";
import { cx } from "../../foundation/index.ts";
import { ContextMenuPrimitive } from "../../primitives/index.ts";
import { Icon } from "../Icon/Icon.tsx";
import styles from "./Menu.module.css";

export interface ContextMenuProps {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
}

export interface ContextMenuTriggerProps extends HTMLAttributes<HTMLDivElement> {
  ref?: Ref<HTMLDivElement>;
  children: ReactNode;
}

export interface ContextMenuContentProps extends HTMLAttributes<HTMLDivElement> {
  ref?: Ref<HTMLDivElement>;
  children: ReactNode;
}

export interface ContextMenuItemProps extends Omit<HTMLAttributes<HTMLElement>, "onSelect"> {
  ref?: Ref<HTMLElement>;
  leading?: ReactNode;
  tone?: "default" | "danger";
  disabled?: boolean;
  onSelect?: () => void;
  children: ReactNode;
}

function ContextMenuRoot({ open, defaultOpen, onOpenChange, children }: ContextMenuProps) {
  return (
    <ContextMenuPrimitive.Root
      open={open}
      defaultOpen={defaultOpen}
      onOpenChange={(next) => onOpenChange?.(next)}
    >
      {children}
    </ContextMenuPrimitive.Root>
  );
}

function ContextMenuTrigger({ ref, className, children, ...rest }: ContextMenuTriggerProps) {
  return (
    <ContextMenuPrimitive.Trigger ref={ref} className={className} {...rest}>
      {children}
    </ContextMenuPrimitive.Trigger>
  );
}

function ContextMenuPortal({ children }: { children: ReactNode }) {
  return <ContextMenuPrimitive.Portal>{children}</ContextMenuPrimitive.Portal>;
}

function ContextMenuContent({ ref, className, children, ...rest }: ContextMenuContentProps) {
  return (
    <>
      <ContextMenuPrimitive.Backdrop className={styles.backdrop} />
      <ContextMenuPrimitive.Positioner collisionPadding={12} className={styles.positioner}>
        <ContextMenuPrimitive.Popup ref={ref} className={cx(styles.popup, className)} {...rest}>
          {children}
        </ContextMenuPrimitive.Popup>
      </ContextMenuPrimitive.Positioner>
    </>
  );
}

function ContextMenuItem({
  ref,
  leading,
  tone = "default",
  disabled = false,
  onSelect,
  onClick,
  className,
  children,
  ...rest
}: ContextMenuItemProps) {
  return (
    <ContextMenuPrimitive.Item
      ref={ref}
      disabled={disabled}
      onClick={(event) => {
        if (!disabled) {
          onSelect?.();
          onClick?.(event);
        }
      }}
      data-tone={tone}
      className={cx(styles.item, tone === "danger" && styles.danger, className)}
      {...rest}
    >
      <span className={styles.itemLeft}>
        {leading ? <span className={styles.leadingSlot}>{leading}</span> : null}
        <span>{children}</span>
      </span>
    </ContextMenuPrimitive.Item>
  );
}

function ContextMenuSeparator({ ref, className, ...rest }: HTMLAttributes<HTMLDivElement> & { ref?: Ref<HTMLDivElement> }) {
  return <ContextMenuPrimitive.Separator ref={ref} className={cx(styles.separator, className)} {...rest} />;
}

function ContextMenuSub({ children }: { children: ReactNode }) {
  return <ContextMenuPrimitive.SubmenuRoot>{children}</ContextMenuPrimitive.SubmenuRoot>;
}

function ContextMenuSubTrigger({
  ref,
  leading,
  disabled = false,
  className,
  children,
  ...rest
}: HTMLAttributes<HTMLElement> & {
  ref?: Ref<HTMLElement>;
  leading?: ReactNode;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <ContextMenuPrimitive.SubmenuTrigger ref={ref} disabled={disabled} className={cx(styles.item, className)} {...rest}>
      <span className={styles.itemLeft}>
        {leading ? <span className={styles.leadingSlot}>{leading}</span> : null}
        <span>{children}</span>
      </span>
      <span className={styles.subArrow}>
        <Icon name="chevron-right" size="xs" />
      </span>
    </ContextMenuPrimitive.SubmenuTrigger>
  );
}

function ContextMenuSubContent({ ref, className, children, ...rest }: HTMLAttributes<HTMLDivElement> & { ref?: Ref<HTMLDivElement>; children: ReactNode }) {
  return (
    <ContextMenuPrimitive.Portal>
      <ContextMenuPrimitive.Positioner side="right" align="start" sideOffset={4} collisionPadding={12} className={styles.positioner}>
        <ContextMenuPrimitive.Popup ref={ref} className={cx(styles.popup, className)} {...rest}>
          {children}
        </ContextMenuPrimitive.Popup>
      </ContextMenuPrimitive.Positioner>
    </ContextMenuPrimitive.Portal>
  );
}

export const ContextMenu = {
  Root: ContextMenuRoot,
  Trigger: ContextMenuTrigger,
  Portal: ContextMenuPortal,
  Content: ContextMenuContent,
  Item: ContextMenuItem,
  Separator: ContextMenuSeparator,
  Sub: ContextMenuSub,
  SubTrigger: ContextMenuSubTrigger,
  SubContent: ContextMenuSubContent,
};
