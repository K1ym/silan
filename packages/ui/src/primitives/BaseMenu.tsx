import type { ReactElement, ReactNode } from "react";
import { Menu as BaseUiMenu } from "@base-ui/react/menu";
import { cn } from "../lib/cn.ts";

export interface BaseMenuItem {
  readonly id: string;
  readonly label: string;
  readonly icon?: ReactNode;
  readonly danger?: boolean;
  readonly disabled?: boolean;
  readonly onSelect: () => void;
}

export interface BaseMenuProps {
  readonly trigger: ReactElement;
  readonly items: readonly BaseMenuItem[];
  readonly align?: "start" | "center" | "end";
  readonly side?: "top" | "bottom" | "left" | "right";
  readonly sideOffset?: number;
  readonly popupClassName?: string;
}

export function BaseMenu({
  trigger,
  items,
  align = "start",
  side = "bottom",
  sideOffset = 8,
  popupClassName,
}: BaseMenuProps) {
  return (
    <BaseUiMenu.Root>
      <BaseUiMenu.Trigger render={trigger} />
      <BaseUiMenu.Portal>
        <BaseUiMenu.Positioner align={align} side={side} sideOffset={sideOffset} className="z-50">
          <BaseUiMenu.Popup
            className={cn(
              "min-w-[176px] rounded-control bg-surface p-1 text-ink outline-none",
              popupClassName,
            )}
            style={{ boxShadow: "var(--shadow-popover)" }}
          >
            {items.map((item) => (
              <BaseUiMenu.Item
                key={item.id}
                disabled={item.disabled}
                onClick={item.onSelect}
                className={cn(
                  "flex items-center gap-2 rounded-sm px-3 py-2 text-caption select-none outline-none cursor-pointer transition-colors",
                  item.danger
                    ? "text-danger data-[highlighted]:bg-danger-surface"
                    : "text-ink data-[highlighted]:bg-surface-hover",
                  item.disabled && "opacity-45 cursor-not-allowed",
                )}
              >
                {item.icon ? <span className="shrink-0 text-ink-muted">{item.icon}</span> : null}
                <span className="truncate">{item.label}</span>
              </BaseUiMenu.Item>
            ))}
          </BaseUiMenu.Popup>
        </BaseUiMenu.Positioner>
      </BaseUiMenu.Portal>
    </BaseUiMenu.Root>
  );
}
