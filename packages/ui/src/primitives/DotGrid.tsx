import { forwardRef, type CSSProperties, type HTMLAttributes, type ReactNode } from "react";
import { cn } from "../lib/cn";

export type DotGridProps = HTMLAttributes<HTMLDivElement> & {
  gap?: number;
  className?: string;
  children?: ReactNode;
};

type DotGridStyle = CSSProperties & {
  "--silan-dot-gap"?: string;
};

/**
 * Ultra-subtle architectural dot-grid canvas backdrop driven by `.silan-dot-grid`.
 * Automatically adapts between Porcelain light and Obsidian dark themes via CSS tokens.
 */
export const DotGrid = forwardRef<HTMLDivElement, DotGridProps>(function DotGrid(
  { gap = 20, className, style, children, "aria-hidden": ariaHidden, ...props },
  ref,
) {
  const resolvedGap = Math.max(8, Math.round(Number.isFinite(gap) ? gap : 20));
  const mergedStyle: DotGridStyle = {
    ...style,
    "--silan-dot-gap": `${resolvedGap}px`,
  };

  return (
    <div
      ref={ref}
      aria-hidden={ariaHidden ?? (children === undefined ? true : undefined)}
      data-dot-gap={resolvedGap}
      style={mergedStyle}
      className={cn("silan-dot-grid relative", className)}
      {...props}
    >
      {children}
    </div>
  );
});
