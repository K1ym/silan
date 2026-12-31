import type { ReactNode } from "react";
import { Drawer as BaseUiDrawer } from "@base-ui/react/drawer";
import { cn } from "../lib/cn.ts";

export type BaseDrawerSide = "left" | "right" | "bottom";

export interface BaseDrawerProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly side?: BaseDrawerSide;
  readonly title: string;
  readonly description?: string;
  readonly children: ReactNode;
  readonly popupClassName?: string;
  readonly hideHandle?: boolean;
}

const SWIPE_BY_SIDE: Readonly<Record<BaseDrawerSide, "left" | "right" | "down">> = {
  left: "left",
  right: "right",
  bottom: "down",
};

const VIEWPORT_ALIGN: Readonly<Record<BaseDrawerSide, string>> = {
  left: "fixed inset-0 z-50 flex items-stretch justify-start",
  right: "fixed inset-0 z-50 flex items-stretch justify-end",
  bottom: "fixed inset-0 z-50 flex items-end justify-center",
};

const POPUP_DEFAULT: Readonly<Record<BaseDrawerSide, string>> = {
  left: "h-full w-[min(290px,84%)] bg-studio flex flex-col overflow-hidden outline-none transition-transform duration-200",
  right: "h-full w-[min(360px,90%)] bg-surface flex flex-col overflow-hidden outline-none transition-transform duration-200",
  bottom: "w-full max-h-[82%] rounded-t-card bg-surface flex flex-col overflow-hidden outline-none transition-transform duration-200",
};

export function BaseDrawer({
  open,
  onOpenChange,
  side = "bottom",
  title,
  description,
  children,
  popupClassName,
  hideHandle = false,
}: BaseDrawerProps) {
  return (
    <BaseUiDrawer.Root
      open={open}
      onOpenChange={onOpenChange}
      swipeDirection={SWIPE_BY_SIDE[side]}
    >
      <BaseUiDrawer.Portal>
        <BaseUiDrawer.Backdrop className="fixed inset-0 z-50 bg-overlay transition-opacity duration-200" />
        <BaseUiDrawer.Viewport className={VIEWPORT_ALIGN[side]}>
          <BaseUiDrawer.Popup
            aria-label={title}
            className={cn(POPUP_DEFAULT[side], popupClassName)}
            style={{ boxShadow: "var(--shadow-popover)" }}
          >
            <BaseUiDrawer.Title className="sr-only">{title}</BaseUiDrawer.Title>
            {description ? (
              <BaseUiDrawer.Description className="sr-only">
                {description}
              </BaseUiDrawer.Description>
            ) : null}
            {side === "bottom" && !hideHandle ? (
              <div className="flex justify-center pt-2 pb-1 shrink-0" aria-hidden="true">
                <span className="h-1 w-10 rounded-pill bg-strong" />
              </div>
            ) : null}
            <BaseUiDrawer.Content className="flex-1 min-h-0 flex flex-col overflow-hidden">
              {children}
            </BaseUiDrawer.Content>
          </BaseUiDrawer.Popup>
        </BaseUiDrawer.Viewport>
      </BaseUiDrawer.Portal>
    </BaseUiDrawer.Root>
  );
}
