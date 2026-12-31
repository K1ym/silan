import type { ReactNode } from "react";
import { BaseContextMenu } from "../../primitives/BaseContextMenu.tsx";
import type { BaseMenuItem } from "../../primitives/BaseMenu.tsx";
import { Icon, type IconName } from "../Icon/Icon.tsx";
import { Kbd } from "../Kbd/Kbd.tsx";

export interface ContextMenuItem {
  readonly id: string;
  readonly label: string;
  readonly icon?: IconName;
  readonly shortcut?: string;
  readonly checked?: boolean;
  readonly danger?: boolean;
  readonly disabled?: boolean;
  readonly separatorBefore?: boolean;
  readonly groupLabel?: string;
  readonly submenu?: readonly ContextMenuItem[];
  readonly onSelect?: () => void;
}

export interface ContextMenuProps {
  readonly items: readonly ContextMenuItem[];
  readonly disabled?: boolean;
  readonly className?: string;
  readonly popupClassName?: string;
  readonly children: ReactNode;
}

function mapContextItems(items: readonly ContextMenuItem[]): BaseMenuItem[] {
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
    submenu: item.submenu ? mapContextItems(item.submenu) : undefined,
  }));
}

export function ContextMenu({
  items,
  disabled = false,
  className,
  popupClassName,
  children,
}: ContextMenuProps) {
  return (
    <BaseContextMenu
      items={mapContextItems(items)}
      disabled={disabled}
      className={className}
      popupClassName={popupClassName}
    >
      {children}
    </BaseContextMenu>
  );
}
