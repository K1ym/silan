import type { HTMLAttributes, ReactElement, ReactNode, Ref } from "react";
import { cn } from "../../lib/utils.ts";
import { MenuPrimitive } from "../../primitives/index.ts";
import { Icon } from "../Icon/Icon.tsx";

export interface MenuProps {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
}

export interface MenuTriggerProps extends HTMLAttributes<HTMLButtonElement> {
  ref?: Ref<HTMLButtonElement>;
  render?: ReactElement;
  children?: ReactNode;
}

export interface MenuContentProps extends HTMLAttributes<HTMLDivElement> {
  ref?: Ref<HTMLDivElement>;
  side?: "top" | "bottom" | "left" | "right";
  align?: "start" | "center" | "end";
  sideOffset?: number;
  children: ReactNode;
}

export interface MenuItemProps extends Omit<HTMLAttributes<HTMLElement>, "onSelect"> {
  ref?: Ref<HTMLElement>;
  leading?: ReactNode;
  shortcut?: string;
  tone?: "default" | "danger";
  disabled?: boolean;
  closeOnClick?: boolean;
  onSelect?: () => void;
  children: ReactNode;
}

export interface MenuCheckboxItemProps extends HTMLAttributes<HTMLElement> {
  ref?: Ref<HTMLElement>;
  checked?: boolean;
  defaultChecked?: boolean;
  onCheckedChange?: (checked: boolean) => void;
  disabled?: boolean;
  children: ReactNode;
}

export interface MenuRadioGroupProps extends Omit<HTMLAttributes<HTMLDivElement>, "defaultValue"> {
  ref?: Ref<HTMLDivElement>;
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  children: ReactNode;
}

export interface MenuRadioItemProps extends HTMLAttributes<HTMLElement> {
  ref?: Ref<HTMLElement>;
  value: string;
  disabled?: boolean;
  children: ReactNode;
}

export interface MenuSubTriggerProps extends HTMLAttributes<HTMLElement> {
  ref?: Ref<HTMLElement>;
  leading?: ReactNode;
  disabled?: boolean;
  children: ReactNode;
}

const POPUP_CLS =
  "relative min-w-48 rounded-xl border bg-popover not-dark:bg-clip-padding p-1 text-popover-foreground shadow-lg/5 outline-none before:pointer-events-none before:absolute before:inset-0 before:rounded-[calc(var(--radius-lg)-1px)] before:shadow-[0_1px_--theme(--color-black/4%)] dark:before:shadow-[0_-1px_--theme(--color-white/6%)]";

const ITEM_CLS =
  "flex cursor-default select-none items-center justify-between gap-3 rounded-md px-2.5 py-1.5 text-sm text-foreground outline-none data-highlighted:bg-accent data-highlighted:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50";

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

function MenuTrigger({ ref, render, className, children, ...rest }: MenuTriggerProps) {
  return (
    <MenuPrimitive.Trigger ref={ref} render={render} className={className} {...rest}>
      {children}
    </MenuPrimitive.Trigger>
  );
}

function MenuPortal({ children }: { children: ReactNode }) {
  return <MenuPrimitive.Portal>{children}</MenuPrimitive.Portal>;
}

function MenuContent({
  ref,
  side = "bottom",
  align = "start",
  sideOffset = 6,
  className,
  children,
  ...rest
}: MenuContentProps) {
  return (
    <>
      <MenuPrimitive.Backdrop className="fixed inset-0 z-40" />
      <MenuPrimitive.Positioner
        side={side}
        align={align}
        sideOffset={sideOffset}
        collisionPadding={12}
        className="z-50"
      >
        <MenuPrimitive.Popup ref={ref} className={cn(POPUP_CLS, className)} {...rest}>
          {children}
        </MenuPrimitive.Popup>
      </MenuPrimitive.Positioner>
    </>
  );
}

function MenuGroup({ ref, className, children, ...rest }: HTMLAttributes<HTMLDivElement> & { ref?: Ref<HTMLDivElement>; children: ReactNode }) {
  return (
    <MenuPrimitive.Group ref={ref} className={className} {...rest}>
      {children}
    </MenuPrimitive.Group>
  );
}

function MenuGroupLabel({ ref, className, children, ...rest }: HTMLAttributes<HTMLDivElement> & { ref?: Ref<HTMLDivElement>; children: ReactNode }) {
  return (
    <MenuPrimitive.GroupLabel ref={ref} className={cn("px-2.5 py-1.5 text-xs font-medium text-muted-foreground", className)} {...rest}>
      {children}
    </MenuPrimitive.GroupLabel>
  );
}

function MenuItem({
  ref,
  leading,
  shortcut,
  tone = "default",
  disabled = false,
  closeOnClick = true,
  onSelect,
  onClick,
  className,
  children,
  ...rest
}: MenuItemProps) {
  return (
    <MenuPrimitive.Item
      ref={ref}
      disabled={disabled}
      closeOnClick={closeOnClick}
      onClick={(event) => {
        if (!disabled) {
          onSelect?.();
          onClick?.(event);
        }
      }}
      data-tone={tone}
      className={cn(
        ITEM_CLS,
        tone === "danger" && "text-destructive-foreground data-highlighted:bg-destructive/10 data-highlighted:text-destructive-foreground",
        className,
      )}
      {...rest}
    >
      <span className="inline-flex items-center gap-2">
        {leading ? <span className="inline-flex shrink-0 opacity-80">{leading}</span> : null}
        <span>{children}</span>
      </span>
      {shortcut ? <span className="font-mono text-xs text-muted-foreground">{shortcut}</span> : null}
    </MenuPrimitive.Item>
  );
}

function MenuCheckboxItem({
  ref,
  checked,
  defaultChecked,
  onCheckedChange,
  disabled = false,
  className,
  children,
  ...rest
}: MenuCheckboxItemProps) {
  return (
    <MenuPrimitive.CheckboxItem
      ref={ref}
      checked={checked}
      defaultChecked={defaultChecked}
      disabled={disabled}
      onCheckedChange={(next) => onCheckedChange?.(next)}
      className={cn(ITEM_CLS, className)}
      {...rest}
    >
      <span className="inline-flex items-center gap-2">
        <span className="inline-flex size-4 items-center justify-center text-brand">
          <MenuPrimitive.CheckboxItemIndicator>
            <Icon name="check" size="xs" />
          </MenuPrimitive.CheckboxItemIndicator>
        </span>
        <span>{children}</span>
      </span>
    </MenuPrimitive.CheckboxItem>
  );
}

function MenuRadioGroup({ ref, value, defaultValue, onValueChange, children, ...rest }: MenuRadioGroupProps) {
  return (
    <MenuPrimitive.RadioGroup
      ref={ref}
      value={value}
      defaultValue={defaultValue}
      onValueChange={(next) => {
        if (typeof next === "string") onValueChange?.(next);
      }}
      {...rest}
    >
      {children}
    </MenuPrimitive.RadioGroup>
  );
}

function MenuRadioItem({ ref, value, disabled = false, className, children, ...rest }: MenuRadioItemProps) {
  return (
    <MenuPrimitive.RadioItem ref={ref} value={value} disabled={disabled} className={cn(ITEM_CLS, className)} {...rest}>
      <span className="inline-flex items-center gap-2">
        <span className="inline-flex size-4 items-center justify-center">
          <MenuPrimitive.RadioItemIndicator>
            <span className="size-1.5 rounded-full bg-brand" aria-hidden="true" />
          </MenuPrimitive.RadioItemIndicator>
        </span>
        <span>{children}</span>
      </span>
    </MenuPrimitive.RadioItem>
  );
}

function MenuSeparator({ ref, className, ...rest }: HTMLAttributes<HTMLDivElement> & { ref?: Ref<HTMLDivElement> }) {
  return <MenuPrimitive.Separator ref={ref} className={cn("my-1 h-px bg-border", className)} {...rest} />;
}

function MenuSub({ children }: { children: ReactNode }) {
  return <MenuPrimitive.SubmenuRoot>{children}</MenuPrimitive.SubmenuRoot>;
}

function MenuSubTrigger({ ref, leading, disabled = false, className, children, ...rest }: MenuSubTriggerProps) {
  return (
    <MenuPrimitive.SubmenuTrigger ref={ref} disabled={disabled} className={cn(ITEM_CLS, className)} {...rest}>
      <span className="inline-flex items-center gap-2">
        {leading ? <span className="inline-flex shrink-0 opacity-80">{leading}</span> : null}
        <span>{children}</span>
      </span>
      <span className="opacity-65">
        <Icon name="chevron-right" size="xs" />
      </span>
    </MenuPrimitive.SubmenuTrigger>
  );
}

function MenuSubContent({ ref, className, children, ...rest }: HTMLAttributes<HTMLDivElement> & { ref?: Ref<HTMLDivElement>; children: ReactNode }) {
  return (
    <MenuPrimitive.Portal>
      <MenuPrimitive.Positioner side="right" align="start" sideOffset={4} collisionPadding={12} className="z-50">
        <MenuPrimitive.Popup ref={ref} className={cn(POPUP_CLS, className)} {...rest}>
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
