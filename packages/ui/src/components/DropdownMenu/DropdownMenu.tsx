import type { ReactElement } from "react";
import { BaseMenu, type BaseMenuItem } from "../../primitives/BaseMenu.tsx";
import { Icon, type IconName } from "../Icon/Icon.tsx";
import { Kbd } from "../Kbd/Kbd.tsx";

export interface DropdownMenuItem {
  readonly id: string;
  readonly label: string;
  readonly icon?: IconName;
  readonly shortcut?: string;
  readonly checked?: boolean;
  readonly danger?: boolean;
  readonly disabled?: boolean;
  readonly separatorBefore?: boolean;
  readonly groupLabel?: string;
  readonly submenu?: readonly DropdownMenuItem[];
  readonly onSelect?: () => void;
}

export interface DropdownMenuProps {
  readonly trigger: ReactElement;
  readonly items: readonly DropdownMenuItem[];
  readonly align?: "start" | "center" | "end";
  readonly side?: "top" | "bottom" | "left" | "right";
  readonly sideOffset?: number;
  readonly popupClassName?: string;
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
}

function mapDropdownItems(items: readonly DropdownMenuItem[]): BaseMenuItem[] {
  return items.map((item) => ({
    id: item.id,
    label: item.label,
    checked: item.checked,
    danger: item.danger,
    disabled: item.disabled,
    separatorBefore: item.separatorBefore,
    groupLabel: item.groupLabel,
    onSelect: item.onSelect,
    icon: item.icon ? <Icon name={item.icon} size="sm" /> : undefined,
    shortcut: item.shortcut ? <Kbd>{item.shortcut}</Kbd> : undefined,
    submenu: item.submenu ? mapDropdownItems(item.submenu) : undefined,
  }));
}

export function DropdownMenu({
  trigger,
  items,
  align = "start",
  side = "bottom",
  sideOffset = 6,
  popupClassName,
  open,
  onOpenChange,
}: DropdownMenuProps) {
  return (
    <BaseMenu
      trigger={trigger}
      items={mapDropdownItems(items)}
      align={align}
      side={side}
      sideOffset={sideOffset}
      popupClassName={popupClassName}
      open={open}
      onOpenChange={onOpenChange}
    />
  );
}
