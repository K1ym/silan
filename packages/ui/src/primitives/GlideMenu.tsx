import { useRef, useState, type ReactNode } from "react";
import { motion } from "motion/react";
import { SILAN_SPRING_GLIDE, SILAN_TRANSITION_INSTANT } from "../lib/motionPresets";
import { useSilanReducedMotion } from "./SilanMotionProvider";
import { cn } from "../lib/cn";

export type GlideMenuProps = {
  children: ReactNode;
  className?: string;
  highlightClassName?: string;
  rowSelector?: string;
};

/**
 * GPU-composited GlideMenu (`transform: translateY` + `opacity` only; zero `top`/`height` transitions).
 */
export function GlideMenu({
  children,
  className = "",
  highlightClassName = "inset-x-0 rounded-row bg-hover",
  rowSelector = "[data-menu-row]",
}: GlideMenuProps) {
  const reducedMotion = useSilanReducedMotion();
  const ref = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<{ top: number; height: number } | null>(null);
  const [visible, setVisible] = useState(false);

  const moveTo = (target: EventTarget | null) => {
    const container = ref.current;
    if (!(target instanceof Element) || !container) return;
    const row = target.closest(rowSelector);
    if (!(row instanceof HTMLElement) || !container.contains(row)) return;
    const containerRect = container.getBoundingClientRect();
    const rowRect = row.getBoundingClientRect();
    setBox({ top: rowRect.top - containerRect.top, height: rowRect.height });
    setVisible(true);
  };

  return (
    <div
      ref={ref}
      onMouseOver={(event) => moveTo(event.target)}
      onMouseLeave={() => setVisible(false)}
      onFocusCapture={(event) => moveTo(event.target)}
      onBlurCapture={(event) => {
        if (!ref.current?.contains(event.relatedTarget as Node | null)) setVisible(false);
      }}
      className={cn("group/glide-menu relative", className)}
    >
      <motion.span
        aria-hidden
        initial={false}
        animate={{ y: box?.top ?? 0, opacity: box && visible ? 1 : 0 }}
        transition={reducedMotion ? SILAN_TRANSITION_INSTANT : SILAN_SPRING_GLIDE}
        className={cn("pointer-events-none absolute top-0 will-change-transform", highlightClassName)}
        style={{ height: box?.height ?? 0 }}
      />
      {children}
    </div>
  );
}
