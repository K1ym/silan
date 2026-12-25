import type { HTMLAttributes, ReactElement, ReactNode, Ref } from "react";
import { cx } from "../../foundation/index.ts";
import { TooltipPrimitive } from "../../primitives/index.ts";
import { Kbd } from "../Button/Kbd.tsx";
import styles from "./Tooltip.module.css";

export interface TooltipProviderProps {
  /** Initial hover delay in ms (default 450ms per actions-inputs.md §2.3). */
  delay?: number;
  /** Warmup window in ms allowing 0ms instant switching between adjacent tooltips (default 300ms). */
  timeout?: number;
  children?: ReactNode;
}

export interface TooltipProps extends Omit<HTMLAttributes<HTMLDivElement>, "content"> {
  ref?: Ref<HTMLDivElement>;
  content: ReactNode;
  shortcut?: string;
  side?: "top" | "bottom" | "left" | "right";
  sideOffset?: number;
  /** Optional per-trigger override; omit to inherit Tooltip.Provider delay & warmup window. */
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
          className={styles.positioner}
        >
          <TooltipPrimitive.Popup ref={ref} className={cx(styles.popup, className)} {...rest}>
            <span>{content}</span>
            {shortcut ? <Kbd className={styles.kbd}>{shortcut}</Kbd> : null}
          </TooltipPrimitive.Popup>
        </TooltipPrimitive.Positioner>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  );
}

export const Tooltip = Object.assign(TooltipRoot, {
  Provider: TooltipProvider,
});
