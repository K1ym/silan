import type { ReactNode } from "react";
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

export interface ContextMenuTriggerProps {
  className?: string;
  children: ReactNode;
}

export interface ContextMenuContentProps {
  className?: string;
  children: ReactNode;
}

export interface ContextMenuItemProps {
  leading?: ReactNode;
  tone?: "default" | "danger";
  disabled?: boolean;
  onSelect?: () => void;
  className?: string;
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

function ContextMenuTrigger({ className, children }: ContextMenuTriggerProps) {
  return <ContextMenuPrimitive.Trigger className={className}>{children}</ContextMenuPrimitive.Trigger>;
}

function ContextMenuPortal({ children }: { children: ReactNode }) {
  return <ContextMenuPrimitive.Portal>{children}</ContextMenuPrimitive.Portal>;
}

function ContextMenuContent({ className, children }: ContextMenuContentProps) {
  return (
    <>
      <ContextMenuPrimitive.Backdrop className={styles.backdrop} />
      <ContextMenuPrimitive.Positioner collisionPadding={12} className={styles.positioner}>
        <ContextMenuPrimitive.Popup className={cx(styles.popup, className)}>
          {children}
        </ContextMenuPrimitive.Popup>
      </ContextMenuPrimitive.Positioner>
    </>
  );
}

function ContextMenuItem({
  leading,
  tone = "default",
  disabled = false,
  onSelect,
  className,
  children,
}: ContextMenuItemProps) {
  return (
    <ContextMenuPrimitive.Item
      disabled={disabled}
      onClick={() => {
        if (!disabled) onSelect?.();
      }}
      data-tone={tone}
      className={cx(styles.item, tone === "danger" && styles.danger, className)}
    >
      <span className={styles.itemLeft}>
        {leading ? <span className={styles.leadingSlot}>{leading}</span> : null}
        <span>{children}</span>
      </span>
    </ContextMenuPrimitive.Item>
  );
}

function ContextMenuSeparator({ className }: { className?: string }) {
  return <ContextMenuPrimitive.Separator className={cx(styles.separator, className)} />;
}

function ContextMenuSub({ children }: { children: ReactNode }) {
  return <ContextMenuPrimitive.SubmenuRoot>{children}</ContextMenuPrimitive.SubmenuRoot>;
}

function ContextMenuSubTrigger({
  leading,
  disabled = false,
  className,
  children,
}: {
  leading?: ReactNode;
  disabled?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <ContextMenuPrimitive.SubmenuTrigger disabled={disabled} className={cx(styles.item, className)}>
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

function ContextMenuSubContent({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <ContextMenuPrimitive.Portal>
      <ContextMenuPrimitive.Positioner side="right" align="start" sideOffset={4} collisionPadding={12} className={styles.positioner}>
        <ContextMenuPrimitive.Popup className={cx(styles.popup, className)}>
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
