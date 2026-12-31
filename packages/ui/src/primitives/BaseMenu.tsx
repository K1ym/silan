import { Fragment, type ReactElement, type ReactNode } from "react";
import { Menu as BaseUiMenu } from "@base-ui/react/menu";
import { Check, ChevronRight } from "lucide-react";
import { cn } from "../lib/cn.ts";

export interface BaseMenuItem {
  readonly id: string;
  readonly label: string;
  readonly icon?: ReactNode;
  readonly shortcut?: ReactNode;
  readonly trailing?: ReactNode;
  readonly checked?: boolean;
  readonly danger?: boolean;
  readonly disabled?: boolean;
  readonly separatorBefore?: boolean;
  readonly groupLabel?: string;
  readonly submenu?: readonly BaseMenuItem[];
  readonly onSelect?: () => void;
}

export interface BaseMenuProps {
  readonly trigger: ReactElement;
  readonly items: readonly BaseMenuItem[];
  readonly align?: "start" | "center" | "end";
  readonly side?: "top" | "bottom" | "left" | "right";
  readonly sideOffset?: number;
  readonly popupClassName?: string;
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
}

function renderMenuEntries(items: readonly BaseMenuItem[]): ReactNode {
  return items.map((item) => (
    <Fragment key={item.id}>
      {item.separatorBefore ? (
        <BaseUiMenu.Separator className="my-1 h-px bg-hairline" />
      ) : null}
      {item.groupLabel ? (
        <div className="px-2.5 pt-1.5 pb-1 text-micro font-medium text-ink-muted select-none">
          {item.groupLabel}
        </div>
      ) : null}
      {item.submenu && item.submenu.length > 0 ? (
        <BaseUiMenu.SubmenuRoot>
          <BaseUiMenu.SubmenuTrigger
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
          </BaseUiMenu.SubmenuTrigger>
          <BaseUiMenu.Portal>
            <BaseUiMenu.Positioner side="right" align="start" sideOffset={4} className="z-[75]">
              <BaseUiMenu.Popup
                className="min-w-[168px] rounded-control bg-surface p-1 text-ink outline-none"
                style={{ boxShadow: "var(--shadow-popover)" }}
              >
                {renderMenuEntries(item.submenu)}
              </BaseUiMenu.Popup>
            </BaseUiMenu.Positioner>
          </BaseUiMenu.Portal>
        </BaseUiMenu.SubmenuRoot>
      ) : (
        <BaseUiMenu.Item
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
        </BaseUiMenu.Item>
      )}
    </Fragment>
  ));
}

export function BaseMenu({
  trigger,
  items,
  align = "start",
  side = "bottom",
  sideOffset = 6,
  popupClassName,
  open,
  onOpenChange,
}: BaseMenuProps) {
  return (
    <BaseUiMenu.Root open={open} onOpenChange={onOpenChange}>
      <BaseUiMenu.Trigger render={trigger} />
      <BaseUiMenu.Portal>
        <BaseUiMenu.Positioner align={align} side={side} sideOffset={sideOffset} className="z-[75]">
          <BaseUiMenu.Popup
            className={cn(
              "min-w-[184px] rounded-control bg-surface p-1 text-ink outline-none",
              popupClassName,
            )}
            style={{ boxShadow: "var(--shadow-popover)" }}
          >
            {renderMenuEntries(items)}
          </BaseUiMenu.Popup>
        </BaseUiMenu.Positioner>
      </BaseUiMenu.Portal>
    </BaseUiMenu.Root>
  );
}
