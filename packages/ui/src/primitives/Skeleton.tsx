import type { CSSProperties } from "react";
import { cn } from "../lib/cn";

export type SkeletonVariant = "text" | "block" | "circle";

export type SkeletonProps = {
  variant?: SkeletonVariant;
  lines?: number;
  width?: string | number;
  height?: string | number;
  className?: string;
};

function toCssSize(value?: string | number): string | undefined {
  if (value === undefined) return undefined;
  return typeof value === "number" ? `${value}px` : value;
}

/**
 * Low-contrast porcelain skeleton placeholder backed by `.silan-skeleton`
 * (honors `prefers-reduced-motion`, `[data-reduced-motion="true"]`, and smooth perf mode).
 */
export function Skeleton({
  variant = "block",
  lines = 1,
  width,
  height,
  className,
}: SkeletonProps) {
  const cssWidth = toCssSize(width);
  const cssHeight = toCssSize(height);

  if (variant === "text") {
    const lineCount = Number.isFinite(lines) ? Math.max(1, Math.floor(lines)) : 1;
    if (lineCount > 1) {
      const containerStyle: CSSProperties | undefined =
        cssWidth !== undefined ? { width: cssWidth } : undefined;
      const lineStyle: CSSProperties | undefined =
        cssHeight !== undefined ? { height: cssHeight } : undefined;

      return (
        <div
          aria-hidden="true"
          data-silan-control="skeleton"
          data-variant="text"
          style={containerStyle}
          className={cn("flex w-full flex-col gap-2", className)}
        >
          {Array.from({ length: lineCount }, (_, idx) => (
            <span
              key={idx}
              style={lineStyle}
              className={cn(
                "silan-skeleton block h-3.5 rounded-badge",
                idx === lineCount - 1 ? "w-3/4" : "w-full",
              )}
            />
          ))}
        </div>
      );
    }

    const singleStyle: CSSProperties | undefined =
      cssWidth !== undefined || cssHeight !== undefined
        ? { width: cssWidth, height: cssHeight }
        : undefined;

    return (
      <span
        aria-hidden="true"
        data-silan-control="skeleton"
        data-variant="text"
        style={singleStyle}
        className={cn("silan-skeleton block h-3.5 w-full rounded-badge", className)}
      />
    );
  }

  if (variant === "circle") {
    const resolvedSize = cssWidth ?? cssHeight;
    const circleStyle: CSSProperties | undefined =
      resolvedSize !== undefined
        ? { width: cssWidth ?? resolvedSize, height: cssHeight ?? resolvedSize }
        : undefined;

    return (
      <span
        aria-hidden="true"
        data-silan-control="skeleton"
        data-variant="circle"
        style={circleStyle}
        className={cn("silan-skeleton inline-block size-9 shrink-0 rounded-full", className)}
      />
    );
  }

  const blockStyle: CSSProperties | undefined =
    cssWidth !== undefined || cssHeight !== undefined
      ? { width: cssWidth, height: cssHeight }
      : undefined;

  return (
    <div
      aria-hidden="true"
      data-silan-control="skeleton"
      data-variant="block"
      style={blockStyle}
      className={cn("silan-skeleton h-10 w-full rounded-row", className)}
    />
  );
}
