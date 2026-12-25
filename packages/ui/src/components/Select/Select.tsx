import type { ButtonHTMLAttributes, HTMLAttributes, ReactNode, Ref } from "react";
import { type ControlSize, cx } from "../../foundation/index.ts";
import { SelectPrimitive } from "../../primitives/index.ts";
import { Icon } from "../Icon/Icon.tsx";
import { useFieldContext } from "../Input/Field.tsx";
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

export interface SelectTriggerProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> {
  ref?: Ref<HTMLButtonElement>;
  triggerVariant?: SelectTriggerVariant;
  size?: ControlSize;
  tone?: SelectTriggerTone;
  invalid?: boolean;
  leading?: ReactNode;
  children: ReactNode;
}

export interface SelectValueProps extends HTMLAttributes<HTMLSpanElement> {
  ref?: Ref<HTMLSpanElement>;
  placeholder?: string;
}

export interface SelectContentProps extends HTMLAttributes<HTMLDivElement> {
  ref?: Ref<HTMLDivElement>;
  side?: "top" | "bottom" | "left" | "right";
  align?: "start" | "center" | "end";
  sideOffset?: number;
  children: ReactNode;
}

export interface SelectGroupProps extends HTMLAttributes<HTMLDivElement> {
  ref?: Ref<HTMLDivElement>;
  children: ReactNode;
}

export interface SelectGroupLabelProps extends HTMLAttributes<HTMLDivElement> {
  ref?: Ref<HTMLDivElement>;
  children: ReactNode;
}

export interface SelectItemProps extends HTMLAttributes<HTMLElement> {
  ref?: Ref<HTMLElement>;
  value: string;
  label?: string;
  description?: ReactNode;
  disabled?: boolean;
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
  ref,
  triggerVariant = "field",
  size = "md",
  tone = "neutral",
  invalid: invalidProp,
  disabled: disabledProp,
  id: idProp,
  "aria-describedby": ariaDescribedByProp,
  leading,
  className,
  children,
  ...rest
}: SelectTriggerProps) {
  const field = useFieldContext();
  const isInline = triggerVariant === "inline-ghost";
  const invalid = invalidProp ?? field?.invalid ?? false;
  const disabled = disabledProp ?? field?.disabled;
  const id = idProp ?? field?.controlId;
  const describedByParts = [
    ariaDescribedByProp,
    field?.hasError ? field.errorId : undefined,
    field?.hasHelper ? field.helperId : undefined,
  ].filter(Boolean);
  const ariaDescribedBy = describedByParts.length > 0 ? describedByParts.join(" ") : undefined;

  return (
    <SelectPrimitive.Trigger
      ref={ref}
      id={id}
      disabled={disabled}
      aria-invalid={invalid || undefined}
      aria-describedby={ariaDescribedBy}
      data-invalid={invalid ? "true" : undefined}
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
      {...rest}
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

function SelectValue({ ref, placeholder, className, ...rest }: SelectValueProps) {
  return <SelectPrimitive.Value ref={ref} placeholder={placeholder} className={className} {...rest} />;
}

function SelectPortal({ children }: { children: ReactNode }) {
  return <SelectPrimitive.Portal>{children}</SelectPrimitive.Portal>;
}

function SelectContent({
  ref,
  side = "bottom",
  align = "start",
  sideOffset = 6,
  className,
  children,
  ...rest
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
        <SelectPrimitive.Popup ref={ref} className={cx(styles.popup, className)} {...rest}>
          <SelectPrimitive.List>{children}</SelectPrimitive.List>
        </SelectPrimitive.Popup>
      </SelectPrimitive.Positioner>
    </>
  );
}

function SelectGroup({ ref, className, children, ...rest }: SelectGroupProps) {
  return (
    <SelectPrimitive.Group ref={ref} className={className} {...rest}>
      {children}
    </SelectPrimitive.Group>
  );
}

function SelectGroupLabel({ ref, className, children, ...rest }: SelectGroupLabelProps) {
  return (
    <SelectPrimitive.GroupLabel ref={ref} className={cx(styles.groupLabel, className)} {...rest}>
      {children}
    </SelectPrimitive.GroupLabel>
  );
}

function SelectItem({
  ref,
  value,
  label,
  description,
  disabled = false,
  className,
  children,
  ...rest
}: SelectItemProps) {
  return (
    <SelectPrimitive.Item
      ref={ref}
      value={value}
      label={label}
      disabled={disabled}
      className={cx(styles.item, className)}
      {...rest}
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

function SelectSeparator({ ref, className, ...rest }: HTMLAttributes<HTMLDivElement> & { ref?: Ref<HTMLDivElement> }) {
  return <SelectPrimitive.Separator ref={ref} className={cx(styles.separator, className)} {...rest} />;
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
