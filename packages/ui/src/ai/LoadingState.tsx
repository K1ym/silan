import { memo } from "react";
import { motion } from "motion/react";
import { cn } from "../lib/cn";
import { useSilanReducedMotion } from "../primitives/SilanMotionProvider";

export type LoadingStateProps = {
  label?: string;
  compact?: boolean;
  announce?: boolean;
  className?: string;
};

/**
 * Calm single-line waiting indicator honoring `useSilanReducedMotion()`.
 * Never emits an unconditional live-status region by default (pass `announce` only for standalone loaders).
 */
export const LoadingState = memo(function LoadingState({
  label = "正在加载…",
  compact = false,
  announce = false,
  className,
}: LoadingStateProps) {
  const reducedMotion = useSilanReducedMotion();

  return (
    <div
      role={announce ? "status" : undefined}
      aria-live={announce ? "polite" : undefined}
      className={cn(
        "inline-flex items-center gap-2 text-meta text-ink-3",
        compact ? "py-0.5" : "px-1 py-6",
        className,
      )}
    >
      <motion.span
        aria-hidden
        className="size-1.5 shrink-0 rounded-full bg-ink-4"
        animate={reducedMotion ? { opacity: 0.65 } : { opacity: [0.3, 0.9, 0.3] }}
        transition={reducedMotion ? { duration: 0 } : { duration: 1.2, repeat: Infinity, ease: "easeInOut" }}
      />
      <span>{label}</span>
    </div>
  );
});
