import { memo } from "react";
import { motion } from "motion/react";
import { cn } from "../lib/cn";
import { SILAN_SPRING_GLIDE, SILAN_TRANSITION_INSTANT } from "../lib/motionPresets";
import { useSilanReducedMotion } from "./SilanMotionProvider";

export type GlideHighlightVariant = "pill" | "row" | "underline";

export type GlideHighlightProps = {
  layoutId: string;
  variant?: GlideHighlightVariant;
  className?: string;
};

const VARIANT_CLASSES: Record<GlideHighlightVariant, string> = {
  pill: "inset-0 -z-10 rounded-full bg-surface shadow-hairline",
  row: "inset-0 -z-10 rounded-row bg-hover",
  underline: "inset-x-1.5 bottom-0 h-0.5 rounded-full bg-accent",
};

/**
 * Shared GPU-composited `layoutId` spring highlight indicator for tabs, pills, and menu rows.
 * Collapses to an instant transition whenever reduced motion is active.
 */
export const GlideHighlight = memo(function GlideHighlight({
  layoutId,
  variant = "pill",
  className,
}: GlideHighlightProps) {
  const reducedMotion = useSilanReducedMotion();

  return (
    <motion.span
      aria-hidden="true"
      layoutId={layoutId}
      data-glide-variant={variant}
      transition={reducedMotion ? SILAN_TRANSITION_INSTANT : SILAN_SPRING_GLIDE}
      className={cn(
        "pointer-events-none absolute will-change-transform",
        VARIANT_CLASSES[variant],
        className,
      )}
    />
  );
});
