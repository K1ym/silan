import { useId } from "react";
import { motion } from "motion/react";
import { SILAN_SPRING_GLIDE, SILAN_TRANSITION_INSTANT } from "../lib/motionPresets";
import { useSilanReducedMotion } from "./SilanMotionProvider";
import { cn } from "../lib/cn";

export type SegmentedControlProps<T extends string> = {
  options: readonly T[];
  value: T;
  onChange: (next: T) => void;
  labels?: Partial<Record<T, string>>;
  className?: string;
};

/**
 * GPU-composited SegmentedControl powered by `motion` `layoutId` spring thumb.
 */
export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  labels,
  className,
}: SegmentedControlProps<T>) {
  const thumbId = useId();
  const reducedMotion = useSilanReducedMotion();

  return (
    <div
      role="tablist"
      className={cn(
        "mat-segmented relative inline-grid h-8 select-none rounded-full p-0.5",
        className,
      )}
      style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}
    >
      {options.map((opt) => {
        const active = opt === value;
        return (
          <button
            key={opt}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(opt)}
            className={cn(
              "relative z-10 whitespace-nowrap rounded-full px-3 text-ui font-medium transition-colors duration-fast",
              active ? "text-ink" : "text-ink-3 hover:text-ink-2",
            )}
          >
            {active && (
              <motion.span
                aria-hidden
                layoutId={thumbId}
                transition={reducedMotion ? SILAN_TRANSITION_INSTANT : SILAN_SPRING_GLIDE}
                className="pointer-events-none absolute inset-0 -z-10 rounded-full bg-surface shadow-hairline"
              />
            )}
            <span className="relative z-10">{labels?.[opt] ?? opt}</span>
          </button>
        );
      })}
    </div>
  );
}
