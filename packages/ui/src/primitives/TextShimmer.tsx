import { memo, type ReactNode } from "react";
import { cn } from "../lib/cn";
import { useSilanReducedMotion } from "./SilanMotionProvider";

export type TextShimmerElement = "span" | "div" | "p";

export type TextShimmerProps = {
  active?: boolean;
  as?: TextShimmerElement;
  children: ReactNode;
  className?: string;
};

/**
 * Restrained low-contrast editorial shimmer label driven by `.silan-text-shimmer`.
 * Automatically degrades to calm static `text-ink-3` when inactive or under reduced motion.
 */
export const TextShimmer = memo(function TextShimmer({
  active = true,
  as: Tag = "span",
  children,
  className,
}: TextShimmerProps) {
  const reducedMotion = useSilanReducedMotion();
  const shimmering = active && !reducedMotion;

  return (
    <Tag
      data-shimmer={shimmering ? "true" : undefined}
      className={cn(shimmering ? "silan-text-shimmer" : "text-ink-3", className)}
    >
      {children}
    </Tag>
  );
});
