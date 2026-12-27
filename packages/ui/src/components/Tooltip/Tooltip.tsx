import type { HTMLAttributes, ReactElement, ReactNode, Ref } from "react";
import { cn } from "../../lib/utils.ts";
import { TooltipPrimitive } from "../../primitives/index.ts";
import { Kbd } from "../Button/Kbd.tsx";

export interface TooltipProviderProps {
  delay?: number;
  timeout?: number;
  children?: ReactNode;
}

export interface TooltipProps extends Omit<HTMLAttributes<HTMLDivElement>, "content"> {
  ref?: Ref<HTMLDivElement>;
  content: ReactNode;
  shortcut?: string;
  side?: "top" | "bottom" | "left" | "right";
  sideOffset?: number;
  delay?: number;
  disabled?: boolean;
  children: ReactElement;
}

function TooltipProvider({ delay = 450, timeout = 300, children }: TooltipProviderProps) {
  return (
    <TooltipPrimitive.Provider delay={delay} timeout={timeout}>
      {children}
    </TooltipPrimitive.Provider>
  );
}

function TooltipRoot({
  ref,
  content,
  shortcut,
  side = "top",
  sideOffset = 6,
  delay,
  disabled = false,
  className,
  children,
  ...rest
}: TooltipProps) {
  if (disabled) {
    return children;
  }

  return (
    <TooltipPrimitive.Root>
      <TooltipPrimitive.Trigger delay={delay} render={children} />
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Positioner
          side={side}
          sideOffset={sideOffset}
          collisionPadding={12}
          className="z-50"
        >
          <TooltipPrimitive.Popup
            ref={ref}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-md border bg-popover px-2 py-1 text-xs font-medium text-popover-foreground shadow-md/5",
              "before:pointer-events-none before:absolute before:inset-0 before:rounded-[calc(var(--radius-sm)-1px)] before:shadow-[0_1px_--theme(--color-black/4%)] dark:before:shadow-[0_-1px_--theme(--color-white/6%)]",
              className,
            )}
            {...rest}
          >
            <span>{content}</span>
            {shortcut ? <Kbd className="h-4.5 min-w-4.5 text-[11px]">{shortcut}</Kbd> : null}
          </TooltipPrimitive.Popup>
        </TooltipPrimitive.Positioner>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  );
}

export const Tooltip = Object.assign(TooltipRoot, {
  Provider: TooltipProvider,
});
