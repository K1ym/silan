import { createContext, useContext, type ReactNode } from "react";
import { ContextMenu as BaseContextMenu } from "@base-ui/react/context-menu";
import { cn } from "../lib/cn";
import { Hotkey } from "./Hotkey";
import { useSilanReducedMotion } from "./SilanMotionProvider";

const InsideMenuGroupContext = createContext(false);

export type ContextMenuEntry =
  | { kind: "separator"; id?: string }
  | { kind: "label"; id?: string; label: ReactNode }
  | {
      kind?: "item";
      id?: string;
      label: ReactNode;
      icon?: ReactNode;
      shortcut?: string | readonly string[];
      tone?: "default" | "danger";
      danger?: boolean;
      disabled?: boolean;
      closeOnClick?: boolean;
      onSelect?: () => void;
    };

export interface ContextMenuProps extends BaseContextMenu.Root.Props {
  /** Optional declarative menu entries. When provided, `children` becomes the right-click trigger area. */
  items?: readonly ContextMenuEntry[];
  contentClassName?: string;
  triggerClassName?: string;
}

export interface ContextMenuTriggerProps extends Omit<BaseContextMenu.Trigger.Props, "className"> {
  className?: string;
}

export interface ContextMenuContentProps extends Omit<BaseContextMenu.Popup.Props, "className"> {
  sideOffset?: BaseContextMenu.Positioner.Props["sideOffset"];
  alignOffset?: BaseContextMenu.Positioner.Props["alignOffset"];
  container?: BaseContextMenu.Portal.Props["container"];
  keepMounted?: boolean;
  items?: readonly ContextMenuEntry[];
  className?: string;
}

export interface ContextMenuItemProps extends Omit<BaseContextMenu.Item.Props, "className"> {
  icon?: ReactNode;
  shortcut?: string | readonly string[];
  tone?: "default" | "danger";
  danger?: boolean;
  onSelect?: () => void;
  className?: string;
}

export interface ContextMenuSeparatorProps
  extends Omit<BaseContextMenu.Separator.Props, "className"> {
  className?: string;
}

export interface ContextMenuGroupProps extends Omit<BaseContextMenu.Group.Props, "className"> {
  className?: string;
}

export interface ContextMenuGroupLabelProps
  extends Omit<BaseContextMenu.GroupLabel.Props, "className"> {
  className?: string;
}

function renderMenuEntryItem(
  entry: Extract<ContextMenuEntry, { kind?: "item" }>,
  key: string,
): ReactNode {
  return (
    <ContextMenuItem
      key={key}
      icon={entry.icon}
      shortcut={entry.shortcut}
      tone={entry.tone}
      danger={entry.danger}
      disabled={entry.disabled}
      closeOnClick={entry.closeOnClick}
      onSelect={entry.onSelect}
    >
      {entry.label}
    </ContextMenuItem>
  );
}

function renderContextMenuEntries(items: readonly ContextMenuEntry[]): ReactNode[] {
  const nodes: ReactNode[] = [];
  let idx = 0;

  while (idx < items.length) {
    const entry = items[idx]!;
    if (entry.kind === "separator") {
      nodes.push(<ContextMenuSeparator key={entry.id ?? `sep-${idx}`} />);
      idx += 1;
      continue;
    }

    if (entry.kind === "label") {
      const groupItems: ReactNode[] = [];
      const groupKey = entry.id ?? `grp-${idx}`;
      idx += 1;
      while (idx < items.length) {
        const next = items[idx]!;
        if (next.kind === "label" || next.kind === "separator") break;
        groupItems.push(renderMenuEntryItem(next, next.id ?? `item-${idx}`));
        idx += 1;
      }
      nodes.push(
        <ContextMenuGroup key={groupKey}>
          <ContextMenuGroupLabel>{entry.label}</ContextMenuGroupLabel>
          {groupItems}
        </ContextMenuGroup>,
      );
      continue;
    }

    nodes.push(renderMenuEntryItem(entry, entry.id ?? `item-${idx}`));
    idx += 1;
  }

  return nodes;
}

/**
 * Headless right-click / long-press ContextMenu wrapping `@base-ui/react/context-menu`.
 * Supports both composable sub-components and a declarative `items` prop.
 */
export function ContextMenu({
  items,
  contentClassName,
  triggerClassName,
  children,
  ...props
}: ContextMenuProps) {
  if (items) {
    return (
      <BaseContextMenu.Root {...props}>
        <ContextMenuTrigger className={triggerClassName}>{children}</ContextMenuTrigger>
        <ContextMenuContent items={items} className={contentClassName} />
      </BaseContextMenu.Root>
    );
  }

  return <BaseContextMenu.Root {...props}>{children}</BaseContextMenu.Root>;
}

export function ContextMenuTrigger({ className, ...props }: ContextMenuTriggerProps) {
  return (
    <BaseContextMenu.Trigger
      data-silan-control="context-menu-trigger"
      className={cn(className)}
      {...props}
    />
  );
}

export function ContextMenuContent({
  sideOffset,
  alignOffset,
  container,
  keepMounted,
  items,
  className,
  children,
  ...props
}: ContextMenuContentProps) {
  const reducedMotion = useSilanReducedMotion();

  return (
    <BaseContextMenu.Portal container={container} keepMounted={keepMounted}>
      <BaseContextMenu.Positioner
        sideOffset={sideOffset}
        alignOffset={alignOffset}
        className="z-50 outline-none"
      >
        <BaseContextMenu.Popup
          data-silan-control="context-menu-content"
          className={cn(
            "mat-glass-chrome min-w-44 rounded-popover p-1 shadow-overlay outline-none",
            !reducedMotion && "anim-pop-in",
            className,
          )}
          {...props}
        >
          {items ? renderContextMenuEntries(items) : children}
        </BaseContextMenu.Popup>
      </BaseContextMenu.Positioner>
    </BaseContextMenu.Portal>
  );
}

export function ContextMenuItem({
  icon,
  shortcut,
  tone = "default",
  danger = false,
  onSelect,
  onClick,
  className,
  children,
  ...props
}: ContextMenuItemProps) {
  const isDanger = danger || tone === "danger";

  return (
    <BaseContextMenu.Item
      data-silan-control="context-menu-item"
      data-tone={isDanger ? "danger" : "default"}
      onClick={(event) => {
        onClick?.(event);
        if (!event.defaultPrevented) onSelect?.();
      }}
      className={cn(
        "flex min-h-8 w-full cursor-default select-none items-center justify-between gap-3 rounded-row px-2.5 py-1.5 text-left text-ui outline-none transition-colors duration-micro max-sm:min-h-10",
        "data-[disabled]:pointer-events-none data-[disabled]:opacity-45",
        isDanger
          ? "text-red hover:bg-red-tint data-[highlighted]:bg-red-tint data-[highlighted]:text-red"
          : "text-ink-2 data-[highlighted]:bg-hover data-[highlighted]:text-ink",
        className,
      )}
      {...props}
    >
      <span className="inline-flex min-w-0 flex-1 items-center gap-2">
        {icon && (
          <span
            aria-hidden="true"
            className={cn(
              "inline-flex shrink-0 items-center",
              isDanger ? "text-red" : "text-ink-3",
            )}
          >
            {icon}
          </span>
        )}
        <span className="min-w-0 truncate">{children}</span>
      </span>
      {shortcut && <Hotkey keys={shortcut} size="xs" className="ml-2 shrink-0" />}
    </BaseContextMenu.Item>
  );
}

export function ContextMenuSeparator({ className, ...props }: ContextMenuSeparatorProps) {
  return (
    <BaseContextMenu.Separator
      data-silan-control="context-menu-separator"
      className={cn("my-1 h-px bg-line-soft", className)}
      {...props}
    />
  );
}

export function ContextMenuGroup({ className, children, ...props }: ContextMenuGroupProps) {
  return (
    <InsideMenuGroupContext.Provider value={true}>
      <BaseContextMenu.Group
        data-silan-control="context-menu-group"
        className={cn("flex flex-col", className)}
        {...props}
      >
        {children}
      </BaseContextMenu.Group>
    </InsideMenuGroupContext.Provider>
  );
}

export function ContextMenuGroupLabel({ className, children, ...props }: ContextMenuGroupLabelProps) {
  const insideGroup = useContext(InsideMenuGroupContext);
  const labelClass = cn(
    "select-none px-2.5 pb-1 pt-1.5 text-micro font-medium leading-ui tracking-caps text-ink-4",
    className,
  );

  if (insideGroup) {
    return (
      <BaseContextMenu.GroupLabel
        data-silan-control="context-menu-group-label"
        className={labelClass}
        {...props}
      >
        {children}
      </BaseContextMenu.GroupLabel>
    );
  }

  return (
    <div
      role="presentation"
      data-silan-control="context-menu-group-label"
      className={labelClass}
    >
      {children}
    </div>
  );
}
