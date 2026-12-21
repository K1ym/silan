import type { ReactElement, ReactNode } from "react";
import { Tooltip as BaseTooltip } from "@base-ui/react/tooltip";
import { cn } from "../lib/cn";

export const TooltipProvider = BaseTooltip.Provider;

export interface SilanTooltipProps {
  content: ReactNode;
  children: ReactElement;
  side?: "top" | "bottom" | "left" | "right";
  sideOffset?: number;
  delay?: number;
  disabled?: boolean;
  className?: string;
}

/**
 * Unified Silan Tooltip wrapping `@base-ui/react/tooltip`:
 * - Replaces native browser `title="..."` attributes on key icon controls.
 * - Uses `render={children}` so trigger DOM structure and focus semantics stay untouched.
 * - Safe for SSR (`renderToStaticMarkup`).
 */
export function Tooltip({
  content,
  children,
  side = "bottom",
  sideOffset = 6,
  delay = 320,
  disabled = false,
  className,
}: SilanTooltipProps) {
  if (disabled || !content) return children;
  return (
    <BaseTooltip.Provider delay={delay}>
      <BaseTooltip.Root>
        <BaseTooltip.Trigger render={children} />
        <BaseTooltip.Portal>
          <BaseTooltip.Positioner side={side} sideOffset={sideOffset} className="z-50">
            <BaseTooltip.Popup
              className={cn(
                "mat-glass-chrome anim-pop-in max-w-64 rounded-control px-2.5 py-1 text-micro text-ink",
                className,
              )}
            >
              {content}
            </BaseTooltip.Popup>
          </BaseTooltip.Positioner>
        </BaseTooltip.Portal>
      </BaseTooltip.Root>
    </BaseTooltip.Provider>
  );
}
