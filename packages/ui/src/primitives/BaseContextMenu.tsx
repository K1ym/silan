import { Fragment, type ReactNode } from "react";
import { ContextMenu as BaseUiContextMenu } from "@base-ui/react/context-menu";
import { Check, ChevronRight } from "lucide-react";
import { cn } from "../lib/cn.ts";
import type { BaseMenuItem } from "./BaseMenu.tsx";

export interface BaseContextMenuProps {
  readonly items: readonly BaseMenuItem[];
  readonly disabled?: boolean;
  readonly className?: string;
  readonly popupClassName?: string;
  readonly children: ReactNode;
}

function renderContextMenuEntries(items: readonly BaseMenuItem[]): ReactNode {
  return items.map((item) => (
    <Fragment key={item.id}>
      {item.separatorBefore ? (
        <BaseUiContextMenu.Separator className="my-1 h-px bg-hairline" />
      ) : null}
      {item.groupLabel ? (
        <div className="px-2.5 pt-1.5 pb-1 text-micro font-medium text-ink-muted select-none">
          {item.groupLabel}
        </div>
      ) : null}
      {item.submenu && item.submenu.length > 0 ? (
        <BaseUiContextMenu.SubmenuRoot>
          <BaseUiContextMenu.SubmenuTrigger
            disabled={item.disabled}
            className={cn(
              "flex items-center justify-between gap-3 h-7 rounded-sm px-2.5 text-caption select-none outline-none cursor-pointer transition-colors",
              "text-ink data-[highlighted]:bg-surface-hover data-[popup-open]:bg-surface-hover",
              item.disabled && "opacity-45 cursor-not-allowed",
            )}
          >
            <span className="flex items-center gap-2 min-w-0">
              {item.icon ? <span className="shrink-0 text-ink-muted">{item.icon}</span> : null}
              <span className="truncate">{item.label}</span>
            </span>
            <ChevronRight size={13} strokeWidth={1.75} className="shrink-0 text-ink-muted" />
          </BaseUiContextMenu.SubmenuTrigger>
          <BaseUiContextMenu.Portal>
            <BaseUiContextMenu.Positioner side="right" align="start" sideOffset={4} className="z-[75]">
              <BaseUiContextMenu.Popup
                className="min-w-[168px] rounded-control bg-surface p-1 text-ink outline-none"
                style={{ boxShadow: "var(--shadow-popover)" }}
              >
                {renderContextMenuEntries(item.submenu)}
              </BaseUiContextMenu.Popup>
            </BaseUiContextMenu.Positioner>
          </BaseUiContextMenu.Portal>
        </BaseUiContextMenu.SubmenuRoot>
      ) : (
        <BaseUiContextMenu.Item
          disabled={item.disabled}
          onClick={item.onSelect}
          className={cn(
            "flex items-center justify-between gap-3 h-7 rounded-sm px-2.5 text-caption select-none outline-none cursor-pointer transition-colors",
            item.danger
              ? "text-danger data-[highlighted]:bg-danger-surface"
              : "text-ink data-[highlighted]:bg-surface-hover",
            item.disabled && "opacity-45 cursor-not-allowed",
          )}
        >
          <span className="flex items-center gap-2 min-w-0">
            {item.icon ? (
              <span className={cn("shrink-0", item.danger ? "text-danger" : "text-ink-muted")}>
                {item.icon}
              </span>
            ) : null}
            <span className="truncate">{item.label}</span>
          </span>
          {item.checked || item.trailing || item.shortcut ? (
            <span className="flex items-center gap-1.5 shrink-0">
              {item.trailing}
              {item.shortcut}
              {item.checked ? (
                <Check size={13} strokeWidth={2.2} className="text-accent shrink-0" />
              ) : null}
            </span>
          ) : null}
        </BaseUiContextMenu.Item>
      )}
    </Fragment>
  ));
}

export function BaseContextMenu({
  items,
  disabled = false,
  className,
  popupClassName,
  children,
}: BaseContextMenuProps) {
  if (disabled || items.length === 0) {
    return <>{children}</>;
  }

  return (
    <BaseUiContextMenu.Root>
      <BaseUiContextMenu.Trigger className={cn("contents", className)}>
        {children}
      </BaseUiContextMenu.Trigger>
      <BaseUiContextMenu.Portal>
        <BaseUiContextMenu.Positioner className="z-[75]">
          <BaseUiContextMenu.Popup
            className={cn(
              "min-w-[192px] rounded-control bg-surface p-1 text-ink outline-none",
              popupClassName,
            )}
            style={{ boxShadow: "var(--shadow-popover)" }}
          >
            {renderContextMenuEntries(items)}
          </BaseUiContextMenu.Popup>
        </BaseUiContextMenu.Positioner>
      </BaseUiContextMenu.Portal>
    </BaseUiContextMenu.Root>
  );
}
