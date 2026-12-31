import { isValidElement, type ReactElement, type ReactNode } from "react";
import { Tooltip as BaseUiTooltip } from "@base-ui/react/tooltip";
import { cn } from "../lib/cn.ts";

export interface BaseTooltipProviderProps {
  readonly delay?: number;
  readonly closeDelay?: number;
  readonly timeout?: number;
  readonly children?: ReactNode;
}

export function BaseTooltipProvider({
  delay = 360,
  closeDelay = 0,
  timeout = 320,
  children,
}: BaseTooltipProviderProps) {
  return (
    <BaseUiTooltip.Provider delay={delay} closeDelay={closeDelay} timeout={timeout}>
      {children}
    </BaseUiTooltip.Provider>
  );
}

export interface BaseTooltipProps {
  readonly content: ReactNode;
  readonly side?: "top" | "right" | "bottom" | "left";
  readonly sideOffset?: number;
  readonly delay?: number;
  readonly disabled?: boolean;
  readonly popupClassName?: string;
  readonly children: ReactNode;
}

export function BaseTooltip({
  content,
  side = "top",
  sideOffset = 6,
  delay,
  disabled = false,
  popupClassName,
  children,
}: BaseTooltipProps) {
  if (disabled || content === null || content === undefined || content === false) {
    return <>{children}</>;
  }

  const triggerNode = isValidElement(children) ? (
    <BaseUiTooltip.Trigger
      delay={delay}
      render={children as ReactElement<Record<string, unknown>>}
    />
  ) : (
    <BaseUiTooltip.Trigger
      delay={delay}
      render={<span className="inline-flex items-center" />}
    >
      {children}
    </BaseUiTooltip.Trigger>
  );

  return (
    <BaseUiTooltip.Root>
      {triggerNode}
      <BaseUiTooltip.Portal>
        <BaseUiTooltip.Positioner side={side} sideOffset={sideOffset} className="z-50">
          <BaseUiTooltip.Popup
            className={cn(
              "rounded-sm bg-solid text-solid-fg dark:bg-surface-elevated dark:text-ink px-2.5 py-1.5 text-micro font-medium leading-tight select-none pointer-events-none",
              "transition-opacity duration-150 data-[starting-style]:opacity-0 data-[ending-style]:opacity-0",
              popupClassName,
            )}
            style={{ boxShadow: "var(--shadow-popover)" }}
          >
            {content}
          </BaseUiTooltip.Popup>
        </BaseUiTooltip.Positioner>
      </BaseUiTooltip.Portal>
    </BaseUiTooltip.Root>
  );
}
