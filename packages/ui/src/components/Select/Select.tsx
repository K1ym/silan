import type { ReactNode } from "react";
import { type ControlSize, cx } from "../../foundation/index.ts";
import { SelectPrimitive } from "../../primitives/index.ts";
import { Icon } from "../Icon/Icon.tsx";
import styles from "./Select.module.css";

export type SelectTriggerVariant = "field" | "inline-ghost";
export type SelectTriggerTone = "neutral" | "primary" | "accent" | "warning";

export interface SelectProps {
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  disabled?: boolean;
  name?: string;
  items?: ReadonlyArray<{ value: string; label: string }> | Record<string, string>;
  children: ReactNode;
}

export interface SelectTriggerProps {
  triggerVariant?: SelectTriggerVariant;
  size?: ControlSize;
  tone?: SelectTriggerTone;
  leading?: ReactNode;
  "aria-label"?: string;
  className?: string;
  children: ReactNode;
}

export interface SelectValueProps {
  placeholder?: string;
  className?: string;
}

export interface SelectContentProps {
  side?: "top" | "bottom" | "left" | "right";
  align?: "start" | "center" | "end";
  sideOffset?: number;
  className?: string;
  children: ReactNode;
}

export interface SelectGroupProps {
  className?: string;
  children: ReactNode;
}

export interface SelectGroupLabelProps {
  className?: string;
  children: ReactNode;
}

export interface SelectItemProps {
  value: string;
  label?: string;
  description?: ReactNode;
  disabled?: boolean;
  className?: string;
  children: ReactNode;
}

function SelectRoot({
  value,
  defaultValue,
  onValueChange,
  open,
  defaultOpen,
  onOpenChange,
  disabled,
  name,
  items,
  children,
}: SelectProps) {
  return (
    <SelectPrimitive.Root
      value={value}
      defaultValue={defaultValue}
      onValueChange={(next) => {
        if (typeof next === "string") onValueChange?.(next);
      }}
      open={open}
      defaultOpen={defaultOpen}
      onOpenChange={(next) => onOpenChange?.(next)}
      disabled={disabled}
      name={name}
      items={items}
    >
      {children}
    </SelectPrimitive.Root>
  );
}

function SelectTrigger({
  triggerVariant = "field",
  size = "md",
  tone = "neutral",
  leading,
  "aria-label": ariaLabel,
  className,
  children,
}: SelectTriggerProps) {
  const isInline = triggerVariant === "inline-ghost";
  return (
    <SelectPrimitive.Trigger
      aria-label={ariaLabel}
      data-trigger-variant={triggerVariant}
      className={cx(
        isInline ? styles.triggerInlineGhost : styles.triggerField,
        !isInline && size === "sm" && styles.sm,
        !isInline && size === "lg" && styles.lg,
        isInline && tone === "accent" && styles.toneAccent,
        isInline && tone === "warning" && styles.toneWarning,
        isInline && tone === "primary" && styles.tonePrimary,
        className,
      )}
    >
      <span className={styles.triggerInner}>
        {leading}
        {children}
      </span>
      <SelectPrimitive.Icon className={styles.triggerIcon}>
        <Icon name={isInline ? "chevron-down" : "chevrons-up-down"} size="xs" />
      </SelectPrimitive.Icon>
    </SelectPrimitive.Trigger>
  );
}

function SelectValue({ placeholder, className }: SelectValueProps) {
  return <SelectPrimitive.Value placeholder={placeholder} className={className} />;
}

function SelectPortal({ children }: { children: ReactNode }) {
  return <SelectPrimitive.Portal>{children}</SelectPrimitive.Portal>;
}

function SelectContent({
  side = "bottom",
  align = "start",
  sideOffset = 6,
  className,
  children,
}: SelectContentProps) {
  return (
    <>
      <SelectPrimitive.Backdrop className={styles.backdrop} />
      <SelectPrimitive.Positioner
        side={side}
        align={align}
        sideOffset={sideOffset}
        alignItemWithTrigger={false}
        collisionPadding={12}
        className={styles.positioner}
      >
        <SelectPrimitive.Popup className={cx(styles.popup, className)}>
          <SelectPrimitive.List>{children}</SelectPrimitive.List>
        </SelectPrimitive.Popup>
      </SelectPrimitive.Positioner>
    </>
  );
}

function SelectGroup({ className, children }: SelectGroupProps) {
  return <SelectPrimitive.Group className={className}>{children}</SelectPrimitive.Group>;
}

function SelectGroupLabel({ className, children }: SelectGroupLabelProps) {
  return (
    <SelectPrimitive.GroupLabel className={cx(styles.groupLabel, className)}>
      {children}
    </SelectPrimitive.GroupLabel>
  );
}

function SelectItem({ value, label, description, disabled = false, className, children }: SelectItemProps) {
  return (
    <SelectPrimitive.Item
      value={value}
      label={label}
      disabled={disabled}
      className={cx(styles.item, className)}
    >
      <span className={styles.itemTextWrap}>
        <SelectPrimitive.ItemText>{children}</SelectPrimitive.ItemText>
        {description ? <span className={styles.itemDesc}>{description}</span> : null}
      </span>
      <SelectPrimitive.ItemIndicator className={styles.indicatorSlot}>
        <Icon name="check" size="xs" />
      </SelectPrimitive.ItemIndicator>
    </SelectPrimitive.Item>
  );
}

function SelectSeparator({ className }: { className?: string }) {
  return <SelectPrimitive.Separator className={cx(styles.separator, className)} />;
}

export const Select = {
  Root: SelectRoot,
  Trigger: SelectTrigger,
  Value: SelectValue,
  Portal: SelectPortal,
  Content: SelectContent,
  Group: SelectGroup,
  GroupLabel: SelectGroupLabel,
  Item: SelectItem,
  Separator: SelectSeparator,
};
