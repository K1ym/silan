import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "../lib/cn";

export type AmbientBackdropTone = "cobalt" | "porcelain" | "studio";
export type AmbientBackdropIntensity = "subtle" | "balanced" | "vivid";

export interface AmbientBackdropProps extends HTMLAttributes<HTMLDivElement> {
  tone?: AmbientBackdropTone;
  intensity?: AmbientBackdropIntensity;
  /** Subtle architectural dot lattice underneath optical washes. */
  grid?: boolean;
  /** Soft Forget-Me-Not geometric optical shapes for visible frosted-glass refraction. */
  botanicalShapes?: boolean;
  rounded?: boolean;
  children?: ReactNode;
}

/**
 * Daylight Forget-Me-Not Cobalt & Deep Obsidian ambient optical backdrop (`@silan/ui/core`).
 * Purpose-built for Heroes, launch showcases, onboarding stages, and frosted glass panels
 * so translucent `FrostedPanel` & `OpticalSurface` layers reveal genuine depth and refraction
 * without cheap purple-pink AI neon.
 */
export function AmbientBackdrop({
  tone = "cobalt",
  intensity = "balanced",
  grid = true,
  botanicalShapes = true,
  rounded = true,
  className,
  children,
  ...rest
}: AmbientBackdropProps) {
  return (
    <div
      data-silan-surface="ambient-backdrop"
      data-ambient-tone={tone}
      data-ambient-intensity={intensity}
      className={cn(
        "mat-ambient-backdrop relative isolate overflow-hidden",
        rounded && "rounded-sheet",
        className,
      )}
      {...rest}
    >
      {grid && (
        <div
          aria-hidden="true"
          className="mat-ambient-grid pointer-events-none absolute inset-0 opacity-55"
        />
      )}

      {botanicalShapes && (
        <svg
          aria-hidden="true"
          viewBox="0 0 960 440"
          preserveAspectRatio="xMidYMid slice"
          className="pointer-events-none absolute inset-0 h-full w-full text-accent"
        >
          <defs>
            <radialGradient id="silan-amb-petal-a" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="currentColor" stopOpacity="0.28" />
              <stop offset="55%" stopColor="currentColor" stopOpacity="0.09" />
              <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
            </radialGradient>
            <radialGradient id="silan-amb-petal-b" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="currentColor" stopOpacity="0.2" />
              <stop offset="60%" stopColor="currentColor" stopOpacity="0.05" />
              <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
            </radialGradient>
          </defs>
          <ellipse cx="760" cy="110" rx="260" ry="185" fill="url(#silan-amb-petal-a)" />
          <ellipse cx="620" cy="310" rx="220" ry="150" fill="url(#silan-amb-petal-b)" />
          <ellipse cx="140" cy="370" rx="230" ry="155" fill="url(#silan-amb-petal-b)" />
          <circle cx="770" cy="126" r="108" fill="none" stroke="currentColor" strokeOpacity="0.14" />
          <circle cx="770" cy="126" r="168" fill="none" stroke="currentColor" strokeOpacity="0.08" />
        </svg>
      )}

      <div className="relative z-10">{children}</div>
    </div>
  );
}
