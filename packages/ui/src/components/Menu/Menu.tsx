import type { ReactElement, ReactNode } from "react";
import { cx } from "../../foundation/index.ts";
import { MenuPrimitive } from "../../primitives/index.ts";
import { Icon } from "../Icon/Icon.tsx";
import styles from "./Menu.module.css";

export interface MenuProps {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
}

export interface MenuTriggerProps {
  render?: ReactElement;
  className?: string;
  children?: ReactNode;
}

export interface MenuContentProps {
  side?: "top" | "bottom" | "left" | "right";
  align?: "start" | "center" | "end";
  sideOffset?: number;
  className?: string;
  children: ReactNode;
}

export interface MenuItemProps {
  leading?: ReactNode;
  shortcut?: string;
  tone?: "default" | "danger";
  disabled?: boolean;
  closeOnClick?: boolean;
  onSelect?: () => void;
  className?: string;
  children: ReactNode;
}

export interface MenuCheckboxItemProps {
  checked?: boolean;
  defaultChecked?: boolean;
  onCheckedChange?: (checked: boolean) => void;
  disabled?: boolean;
  className?: string;
  children: ReactNode;
}

export interface MenuRadioGroupProps {
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  children: ReactNode;
}

export interface MenuRadioItemProps {
  value: string;
  disabled?: boolean;
  className?: string;
  children: ReactNode;
}

export interface MenuSubTriggerProps {
  leading?: ReactNode;
  disabled?: boolean;
  className?: string;
  children: ReactNode;
}

function MenuRoot({ open, defaultOpen, onOpenChange, children }: MenuProps) {
  return (
    <MenuPrimitive.Root
      open={open}
      defaultOpen={defaultOpen}
      onOpenChange={(next) => onOpenChange?.(next)}
    >
      {children}
    </MenuPrimitive.Root>
  );
}

function MenuTrigger({ render, className, children }: MenuTriggerProps) {
  return (
    <MenuPrimitive.Trigger render={render} className={className}>
      {children}
    </MenuPrimitive.Trigger>
  );
}

function MenuPortal({ children }: { children: ReactNode }) {
  return <MenuPrimitive.Portal>{children}</MenuPrimitive.Portal>;
}

function MenuContent({
  side = "bottom",
  align = "start",
  sideOffset = 6,
  className,
  children,
}: MenuContentProps) {
  return (
    <>
      <MenuPrimitive.Backdrop className={styles.backdrop} />
      <MenuPrimitive.Positioner
        side={side}
        align={align}
        sideOffset={sideOffset}
        collisionPadding={12}
        className={styles.positioner}
      >
        <MenuPrimitive.Popup className={cx(styles.popup, className)}>
          {children}
        </MenuPrimitive.Popup>
      </MenuPrimitive.Positioner>
    </>
  );
}

function MenuGroup({ className, children }: { className?: string; children: ReactNode }) {
  return <MenuPrimitive.Group className={className}>{children}</MenuPrimitive.Group>;
}

function MenuGroupLabel({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <MenuPrimitive.GroupLabel className={cx(styles.groupLabel, className)}>
      {children}
    </MenuPrimitive.GroupLabel>
  );
}

function MenuItem({
  leading,
  shortcut,
  tone = "default",
  disabled = false,
  closeOnClick = true,
  onSelect,
  className,
  children,
}: MenuItemProps) {
  return (
    <MenuPrimitive.Item
      disabled={disabled}
      closeOnClick={closeOnClick}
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
      {shortcut ? <span className={styles.shortcut}>{shortcut}</span> : null}
    </MenuPrimitive.Item>
  );
}

function MenuCheckboxItem({
  checked,
  defaultChecked,
  onCheckedChange,
  disabled = false,
  className,
  children,
}: MenuCheckboxItemProps) {
  return (
    <MenuPrimitive.CheckboxItem
      checked={checked}
      defaultChecked={defaultChecked}
      disabled={disabled}
      onCheckedChange={(next) => onCheckedChange?.(next)}
      className={cx(styles.item, className)}
    >
      <span className={styles.itemLeft}>
        <span className={styles.checkSlot}>
          <MenuPrimitive.CheckboxItemIndicator>
            <Icon name="check" size="xs" />
          </MenuPrimitive.CheckboxItemIndicator>
        </span>
        <span>{children}</span>
      </span>
    </MenuPrimitive.CheckboxItem>
  );
}

function MenuRadioGroup({ value, defaultValue, onValueChange, children }: MenuRadioGroupProps) {
  return (
    <MenuPrimitive.RadioGroup
      value={value}
      defaultValue={defaultValue}
      onValueChange={(next) => {
        if (typeof next === "string") onValueChange?.(next);
      }}
    >
      {children}
    </MenuPrimitive.RadioGroup>
  );
}

function MenuRadioItem({ value, disabled = false, className, children }: MenuRadioItemProps) {
  return (
    <MenuPrimitive.RadioItem value={value} disabled={disabled} className={cx(styles.item, className)}>
      <span className={styles.itemLeft}>
        <span className={styles.checkSlot}>
          <MenuPrimitive.RadioItemIndicator>
            <span className={styles.radioDot} aria-hidden="true" />
          </MenuPrimitive.RadioItemIndicator>
        </span>
        <span>{children}</span>
      </span>
    </MenuPrimitive.RadioItem>
  );
}

function MenuSeparator({ className }: { className?: string }) {
  return <MenuPrimitive.Separator className={cx(styles.separator, className)} />;
}

function MenuSub({ children }: { children: ReactNode }) {
  return <MenuPrimitive.SubmenuRoot>{children}</MenuPrimitive.SubmenuRoot>;
}

function MenuSubTrigger({ leading, disabled = false, className, children }: MenuSubTriggerProps) {
  return (
    <MenuPrimitive.SubmenuTrigger disabled={disabled} className={cx(styles.item, className)}>
      <span className={styles.itemLeft}>
        {leading ? <span className={styles.leadingSlot}>{leading}</span> : null}
        <span>{children}</span>
      </span>
      <span className={styles.subArrow}>
        <Icon name="chevron-right" size="xs" />
      </span>
    </MenuPrimitive.SubmenuTrigger>
  );
}

function MenuSubContent({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <MenuPrimitive.Portal>
      <MenuPrimitive.Positioner side="right" align="start" sideOffset={4} collisionPadding={12} className={styles.positioner}>
        <MenuPrimitive.Popup className={cx(styles.popup, className)}>
          {children}
        </MenuPrimitive.Popup>
      </MenuPrimitive.Positioner>
    </MenuPrimitive.Portal>
  );
}

export const Menu = {
  Root: MenuRoot,
  Trigger: MenuTrigger,
  Portal: MenuPortal,
  Content: MenuContent,
  Group: MenuGroup,
  GroupLabel: MenuGroupLabel,
  Item: MenuItem,
  CheckboxItem: MenuCheckboxItem,
  RadioGroup: MenuRadioGroup,
  RadioItem: MenuRadioItem,
  Separator: MenuSeparator,
  Sub: MenuSub,
  SubTrigger: MenuSubTrigger,
  SubContent: MenuSubContent,
};
