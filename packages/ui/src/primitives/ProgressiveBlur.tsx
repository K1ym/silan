import { memo, type CSSProperties } from "react";
import { cn } from "../lib/cn";
import { useSilanReducedMotion } from "./SilanMotionProvider";

export type ProgressiveBlurEdge = "top" | "bottom" | "left" | "right";
export type ProgressiveBlurSurface = "page" | "surface" | "canvas";

export type ProgressiveBlurProps = {
  edge: ProgressiveBlurEdge;
  size?: number;
  visible?: boolean;
  surface?: ProgressiveBlurSurface;
  className?: string;
  style?: CSSProperties;
};

type BlurStyle = CSSProperties & {
  "--silan-blur-bg"?: string;
};

const EDGE_CLASSES: Record<ProgressiveBlurEdge, string> = {
  top: "silan-progressive-blur-top inset-x-0 top-0",
  bottom: "silan-progressive-blur-bottom inset-x-0 bottom-0",
  left: "silan-progressive-blur-left inset-y-0 left-0",
  right: "silan-progressive-blur-right inset-y-0 right-0",
};

const SURFACE_VARS: Record<ProgressiveBlurSurface, string> = {
  page: "var(--page)",
  surface: "var(--surface)",
  canvas: "var(--canvas)",
};

/**
 * Soft optical scroll-edge fade overlay mapped cleanly to semantic surface tokens
 * (`--page`, `--surface`, `--canvas`) with zero raw colors.
 */
export const ProgressiveBlur = memo(function ProgressiveBlur({
  edge,
  size = 28,
  visible = true,
  surface = "page",
  className,
  style,
}: ProgressiveBlurProps) {
  const reducedMotion = useSilanReducedMotion();
  const px = Math.max(0, Math.round(size));
  const isVertical = edge === "top" || edge === "bottom";

  const mergedStyle: BlurStyle = {
    ...style,
    "--silan-blur-bg": SURFACE_VARS[surface],
    ...(isVertical ? { height: `${px}px` } : { width: `${px}px` }),
  };

  return (
    <div
      aria-hidden="true"
      data-edge={edge}
      data-visible={visible ? "true" : "false"}
      style={mergedStyle}
      className={cn(
        "pointer-events-none absolute z-10 select-none",
        EDGE_CLASSES[edge],
        !reducedMotion && "transition-opacity duration-fast ease-out",
        visible ? "opacity-100" : "opacity-0",
        className,
      )}
    />
  );
});
