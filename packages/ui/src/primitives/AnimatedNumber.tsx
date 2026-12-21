import { useEffect, useState } from "react";
import { useSpring } from "motion/react";
import { cn } from "../lib/cn";
import { useSilanReducedMotion } from "./SilanMotionProvider";

export type AnimatedNumberProps = {
  value: number;
  format?: (n: number) => string;
  className?: string;
};

function defaultFormat(n: number): string {
  return Math.round(n).toLocaleString();
}

/**
 * Spring-interpolated `tabular-nums` counter powered by `motion/react` `useSpring`.
 * Snaps immediately to target values when `useSilanReducedMotion()` is active.
 */
export function AnimatedNumber({ value, format, className }: AnimatedNumberProps) {
  const safeValue = Number.isFinite(value) ? value : 0;
  const reducedMotion = useSilanReducedMotion();
  const spring = useSpring(safeValue, { stiffness: 260, damping: 30, mass: 0.8 });
  const [display, setDisplay] = useState<number>(safeValue);

  useEffect(() => {
    if (reducedMotion) {
      spring.jump(safeValue);
      setDisplay(safeValue);
      return;
    }
    spring.set(safeValue);
  }, [safeValue, reducedMotion, spring]);

  useEffect(() => {
    if (reducedMotion) return;
    return spring.on("change", (latest) => {
      setDisplay(latest);
    });
  }, [reducedMotion, spring]);

  const shown = reducedMotion ? safeValue : display;
  const formatted = format ? format(shown) : defaultFormat(shown);

  return <span className={cn("tabular-nums", className)}>{formatted}</span>;
}
