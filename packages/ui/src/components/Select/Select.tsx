import type { ButtonHTMLAttributes, HTMLAttributes, ReactNode, Ref } from "react";
import { type ControlSize } from "../../foundation/index.ts";
import { cn } from "../../lib/utils.ts";
import { SelectPrimitive } from "../../primitives/index.ts";
import { Icon } from "../Icon/Icon.tsx";
import { useFieldContext } from "../Input/Field.tsx";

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
      className={cn(
        "relative inline-flex cursor-pointer items-center justify-between gap-2 outline-none transition-colors disabled:pointer-events-none disabled:opacity-55",
        isInline
          ? cn(
              "h-7 rounded-md px-2 text-xs font-medium hover:bg-accent",
              tone === "accent" && "text-brand-text",
              tone === "warning" && "text-warning-foreground",
              tone === "primary" && "text-foreground",
              tone === "neutral" && "text-muted-foreground",
            )
          : cn(
              "w-full min-w-32 rounded-lg border border-input bg-background not-dark:bg-clip-padding text-sm text-foreground shadow-xs/5",
              "before:pointer-events-none before:absolute before:inset-0 before:rounded-[calc(var(--radius-lg)-1px)] before:shadow-[0_1px_--theme(--color-black/4%)] dark:bg-input/32 dark:before:shadow-[0_-1px_--theme(--color-white/6%)]",
              "focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/20",
              size === "sm" && "h-7 px-2.5 text-xs",
              size === "md" && "h-8 px-3 text-sm",
              size === "lg" && "h-10 px-3.5 text-sm",
              invalid && "border-destructive",
            ),
        className,
      )}
      {...rest}
    >
      <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
        {leading}
        {children}
      </span>
      <SelectPrimitive.Icon className="shrink-0 opacity-70">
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
      <SelectPrimitive.Backdrop className="fixed inset-0 z-40" />
      <SelectPrimitive.Positioner
        side={side}
        align={align}
        sideOffset={sideOffset}
        alignItemWithTrigger={false}
        collisionPadding={12}
        className="z-50 select-none"
      >
        <SelectPrimitive.Popup
          ref={ref}
          className={cn(
            "relative min-w-[var(--anchor-width)] rounded-xl border bg-popover not-dark:bg-clip-padding p-1 text-popover-foreground shadow-lg/5",
            "before:pointer-events-none before:absolute before:inset-0 before:rounded-[calc(var(--radius-lg)-1px)] before:shadow-[0_1px_--theme(--color-black/4%)] dark:before:shadow-[0_-1px_--theme(--color-white/6%)]",
            className,
          )}
          {...rest}
        >
          <SelectPrimitive.List className="max-h-72 overflow-y-auto">{children}</SelectPrimitive.List>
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
    <SelectPrimitive.GroupLabel ref={ref} className={cn("px-2 py-1.5 text-xs font-medium text-muted-foreground", className)} {...rest}>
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
      className={cn(
        "flex cursor-default select-none items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-sm text-foreground outline-none",
        "data-highlighted:bg-accent data-highlighted:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50",
        className,
      )}
      {...rest}
    >
      <span className="flex flex-col gap-0.5">
        <SelectPrimitive.ItemText>{children}</SelectPrimitive.ItemText>
        {description ? <span className="text-xs text-muted-foreground">{description}</span> : null}
      </span>
      <SelectPrimitive.ItemIndicator className="shrink-0 text-brand">
        <Icon name="check" size="xs" />
      </SelectPrimitive.ItemIndicator>
    </SelectPrimitive.Item>
  );
}

function SelectSeparator({ ref, className, ...rest }: HTMLAttributes<HTMLDivElement> & { ref?: Ref<HTMLDivElement> }) {
  return <SelectPrimitive.Separator ref={ref} className={cn("my-1 h-px bg-border", className)} {...rest} />;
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
