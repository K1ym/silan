import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "../lib/cn";

export type OpticalSurfaceVariant =
  | "frosted"
  | "refraction"
  | "cobalt-halo"
  | "porcelain";

export type OpticalSurfacePadding = "none" | "sm" | "md" | "lg";

export interface OpticalSurfaceProps extends HTMLAttributes<HTMLDivElement> {
  variant?: OpticalSurfaceVariant;
  padding?: OpticalSurfacePadding;
  interactive?: boolean;
  children?: ReactNode;
}

const VARIANT_CLASS: Record<OpticalSurfaceVariant, string> = {
  frosted: "mat-frosted-panel rounded-card",
  refraction: "mat-optical-surface rounded-drawer",
  "cobalt-halo": "mat-optical-halo rounded-sheet",
  porcelain: "mat-card rounded-card",
};

const PADDING_CLASS: Record<OpticalSurfacePadding, string> = {
  none: "",
  sm: "p-3",
  md: "p-4",
  lg: "p-6",
};

/**
 * Refined frosted glass & daylight cobalt refraction surface primitive (`@silan/ui/core`).
 * Strictly driven by `tokens.css` & `materials.css` master dials (zero cheap neon / purple glow)
 * with automatic fallback under `prefers-reduced-transparency` and `data-perf-mode="smooth"`.
 */
export function OpticalSurface({
  variant = "frosted",
  padding = "md",
  interactive = false,
  className,
  children,
  ...rest
}: OpticalSurfaceProps) {
  return (
    <div
      data-silan-surface={variant}
      className={cn(
        VARIANT_CLASS[variant],
        PADDING_CLASS[padding],
        interactive &&
          "transition-[border-color,box-shadow,transform] duration-fast hover:border-line-accent hover:shadow-raised",
        className,
      )}
      {...rest}
    >
      {children}
    </div>
  );
}

/** Semantic alias emphasizing frosted translucent glass panels for floating chrome & showcases. */
export function FrostedPanel({
  variant = "frosted",
  ...props
}: OpticalSurfaceProps) {
  return <OpticalSurface variant={variant} {...props} />;
}
