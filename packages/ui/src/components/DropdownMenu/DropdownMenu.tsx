import type { ReactElement } from "react";
import { BaseMenu, type BaseMenuItem } from "../../primitives/BaseMenu.tsx";
import { Icon, type IconName } from "../Icon/Icon.tsx";

export interface DropdownMenuItem {
  readonly id: string;
  readonly label: string;
  readonly icon?: IconName;
  readonly danger?: boolean;
  readonly disabled?: boolean;
  readonly onSelect: () => void;
}

export interface DropdownMenuProps {
  readonly trigger: ReactElement;
  readonly items: readonly DropdownMenuItem[];
  readonly align?: "start" | "center" | "end";
  readonly side?: "top" | "bottom" | "left" | "right";
  readonly sideOffset?: number;
  readonly popupClassName?: string;
}

export function DropdownMenu({
  trigger,
  items,
  align = "start",
  side = "bottom",
  sideOffset = 8,
  popupClassName,
}: DropdownMenuProps) {
  const mapped: BaseMenuItem[] = items.map((item) => ({
    id: item.id,
    label: item.label,
    danger: item.danger,
    disabled: item.disabled,
    onSelect: item.onSelect,
    icon: item.icon ? <Icon name={item.icon} size="sm" /> : undefined,
  }));

  return (
    <BaseMenu
      trigger={trigger}
      items={mapped}
      align={align}
      side={side}
      sideOffset={sideOffset}
      popupClassName={popupClassName}
    />
  );
}
