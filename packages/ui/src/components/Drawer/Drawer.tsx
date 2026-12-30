import type { ReactNode } from "react";
import { BaseDrawer, type BaseDrawerSide } from "../../primitives/BaseDrawer.tsx";

export type DrawerSide = BaseDrawerSide;

export interface DrawerProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly side?: DrawerSide;
  readonly title: string;
  readonly description?: string;
  readonly children: ReactNode;
  readonly popupClassName?: string;
}

export function Drawer({
  open,
  onOpenChange,
  side = "bottom",
  title,
  description,
  children,
  popupClassName,
}: DrawerProps) {
  return (
    <BaseDrawer
      open={open}
      onOpenChange={onOpenChange}
      side={side}
      title={title}
      description={description}
      popupClassName={popupClassName}
    >
      {children}
    </BaseDrawer>
  );
}
