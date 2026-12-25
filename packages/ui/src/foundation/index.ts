export type ThemeMode = "light" | "dark";
export type MotionMode = "full" | "reduced";
export type ControlSize = "sm" | "md" | "lg";
export type SemanticTone = "neutral" | "accent" | "success" | "warning" | "danger";
export type IconSizeToken = "xs" | "sm" | "md" | "lg" | "xl";

export interface IconOpticalMetric {
  readonly px: number;
  readonly targetStrokePx: number;
  readonly viewBoxStrokeWidth: number;
}

/**
 * Locked optical stroke compensation ladder (iconography.md §2.1, Decision #3 = A).
 * Eliminates the historical 1.0px thin-stroke defect on 16px icons.
 */
export const ICON_OPTICAL_SPEC: Readonly<Record<IconSizeToken, IconOpticalMetric>> = {
  xs: { px: 14, targetStrokePx: 1.35, viewBoxStrokeWidth: 2.31 },
  sm: { px: 16, targetStrokePx: 1.5, viewBoxStrokeWidth: 2.25 },
  md: { px: 18, targetStrokePx: 1.55, viewBoxStrokeWidth: 2.07 },
  lg: { px: 20, targetStrokePx: 1.65, viewBoxStrokeWidth: 1.98 },
  xl: { px: 24, targetStrokePx: 1.75, viewBoxStrokeWidth: 1.75 },
};

/**
 * Computes exact viewBox stroke-width from target rendered stroke width:
 * sw_viewBox = targetStrokePx * (viewBoxSize / renderedPx).
 */
export function computeOpticalStrokeWidth(
  renderedPx: number,
  targetStrokePx: number,
  viewBoxSize: number = 24,
): number {
  if (renderedPx <= 0) return targetStrokePx;
  return Number(((targetStrokePx * viewBoxSize) / renderedPx).toFixed(2));
}

/**
 * Workspace width & breakpoint invariants (spacing-layout.md §3–§4, Decision #1 = A).
 */
export const WORKSPACE_LAYOUT_CONSTRAINTS = {
  topbarHeight: 48,
  sidebar: { min: 200, default: 240, max: 280 },
  stream: { min: 520, max: 680 },
  artifact: { min: 320, default: 400, max: 560 },
  liveTrayHeight: 40,
  hitTargetDesktop: 32,
  hitTargetCoarse: 44,
  breakpoints: {
    mobileMax: 599,
    tabletMax: 1023,
    desktopWideMin: 1440,
  },
} as const;

export const MOTION_DURATIONS_MS = {
  instant: 0,
  press: 80,
  micro: 100,
  hoverOut: 120,
  fast: 160,
  popoverIn: 180,
  exitFast: 120,
  base: 240,
  exitBase: 180,
  slow: 320,
  pulse: 2200,
} as const;

/**
 * Clamps frame delta time (in seconds) to <= 50ms for real-time 60–240 Hz rAF motion (motion.md §3.1).
 */
export function clampDeltaSeconds(nowMs: number, prevMs: number): number {
  const raw = (nowMs - prevMs) / 1000;
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  return Math.min(raw, 0.05);
}

/**
 * Frame-rate-independent exponential smoothing factor: 1 - exp(-lambda * dt).
 */
export function dampAlpha(lambda: number, dtSeconds: number): number {
  if (dtSeconds <= 0 || lambda <= 0) return 0;
  return 1 - Math.exp(-lambda * dtSeconds);
}

/**
 * Reads dual-track reduced motion state (explicit data-motion attribute or OS prefers-reduced-motion).
 */
export function prefersReducedMotion(): boolean {
  try {
    const explicit = document.documentElement.getAttribute("data-motion");
    if (explicit === "reduced") return true;
    if (explicit === "full") return false;
  } catch {
    // Non-DOM environments default safely to false
  }
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

/**
 * Detects compact mobile viewport (< 600px) for #C4 = A bottom-sheet degradation.
 */
export function isMobileViewport(): boolean {
  try {
    return window.matchMedia("(max-width: 599px)").matches;
  } catch {
    return false;
  }
}

/**
 * Joins conditional CSS class names cleanly without external runtime dependencies.
 */
export function cx(...parts: ReadonlyArray<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}
