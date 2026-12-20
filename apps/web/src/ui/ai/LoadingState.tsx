import { memo } from "react";
import { motion } from "motion/react";
import { useSilanReducedMotion } from "@/ui/SilanMotionProvider";
import { cn } from "@/lib/cn";

/**
 * Calm neutral loading indicator honoring `useSilanReducedMotion()`.
 * Zero raw colors, zero inline `animation:` strings.
 */
export const LoadingState = memo(function LoadingState({
  label = "正在加载…",
  compact = false,
  className,
}: {
  label?: string;
  compact?: boolean;
  className?: string;
}) {
  const reducedMotion = useSilanReducedMotion();

  return (
    <div
      role="status"
      aria-live="polite"
      className={cn(
        "inline-flex items-center gap-2 text-meta text-ink-3",
        compact ? "py-1" : "px-1 py-6",
        className,
      )}
    >
      <span className="inline-flex items-center gap-1" aria-hidden>
        {[0, 1, 2].map((i) => (
          <motion.span
            key={i}
            className="size-1.5 rounded-full bg-ink-4"
            animate={reducedMotion ? { opacity: 0.65 } : { opacity: [0.3, 0.9, 0.3] }}
            transition={
              reducedMotion
                ? { duration: 0 }
                : { duration: 1.2, repeat: Infinity, delay: i * 0.18, ease: "easeInOut" }
            }
          />
        ))}
      </span>
      <span>{label}</span>
    </div>
  );
});
