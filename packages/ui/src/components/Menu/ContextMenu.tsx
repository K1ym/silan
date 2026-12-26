import type { HTMLAttributes, ReactNode, Ref } from "react";
import { cn } from "../../lib/utils.ts";
import { ContextMenuPrimitive } from "../../primitives/index.ts";
import { Icon } from "../Icon/Icon.tsx";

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

const POPUP_CLS =
  "relative min-w-44 rounded-xl border bg-popover not-dark:bg-clip-padding p-1 text-popover-foreground shadow-lg/5 outline-none before:pointer-events-none before:absolute before:inset-0 before:rounded-[calc(var(--radius-lg)-1px)] before:shadow-[0_1px_--theme(--color-black/4%)] dark:before:shadow-[0_-1px_--theme(--color-white/6%)]";

const ITEM_CLS =
  "flex cursor-default select-none items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-sm text-foreground outline-none data-highlighted:bg-accent data-highlighted:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50";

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
      <ContextMenuPrimitive.Backdrop className="fixed inset-0 z-40" />
      <ContextMenuPrimitive.Positioner collisionPadding={12} className="z-50">
        <ContextMenuPrimitive.Popup ref={ref} className={cn(POPUP_CLS, className)} {...rest}>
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
    </ContextMenuPrimitive.Item>
  );
}

function ContextMenuSeparator({ ref, className, ...rest }: HTMLAttributes<HTMLDivElement> & { ref?: Ref<HTMLDivElement> }) {
  return <ContextMenuPrimitive.Separator ref={ref} className={cn("my-1 h-px bg-border", className)} {...rest} />;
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
    <ContextMenuPrimitive.SubmenuTrigger ref={ref} disabled={disabled} className={cn(ITEM_CLS, className)} {...rest}>
      <span className="inline-flex items-center gap-2">
        {leading ? <span className="inline-flex shrink-0 opacity-80">{leading}</span> : null}
        <span>{children}</span>
      </span>
      <span className="opacity-65">
        <Icon name="chevron-right" size="xs" />
      </span>
    </ContextMenuPrimitive.SubmenuTrigger>
  );
}

function ContextMenuSubContent({ ref, className, children, ...rest }: HTMLAttributes<HTMLDivElement> & { ref?: Ref<HTMLDivElement>; children: ReactNode }) {
  return (
    <ContextMenuPrimitive.Portal>
      <ContextMenuPrimitive.Positioner side="right" align="start" sideOffset={4} collisionPadding={12} className="z-50">
        <ContextMenuPrimitive.Popup ref={ref} className={cn(POPUP_CLS, className)} {...rest}>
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
