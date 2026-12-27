export type ThemeMode = "light" | "dark";
export type AccentPresetId =
  | "pearl-cobalt"
  | "obsidian-ink"
  | "apple-cobalt"
  | "linear-indigo"
  | "nordic-teal"
  | "editorial-amber"
  | "silan-cerulean";

export interface AccentPresetMeta {
  readonly id: AccentPresetId;
  readonly name: string;
  readonly benchmark: string;
  readonly lightHex: string;
  readonly darkHex: string;
  readonly lightContrast: string;
  readonly darkContrast: string;
  readonly summary: string;
}

export const SILAN_ACCENT_PRESETS: readonly AccentPresetMeta[] = [
  {
    id: "pearl-cobalt",
    name: "勿忘我钴蓝",
    benchmark: "Silan 路线 A 珠光磨砂默认母本",
    lightHex: "#1B5AE0",
    darkHex: "#2B66EC",
    lightContrast: "AA 5.8:1",
    darkContrast: "AA 4.9:1",
    summary: "路线 A 默认缎面蓝宝石勿忘我钴蓝，带细腻顶弧内高光与柔和环境投射影，仅锚定高权重主确认与激活焦点。",
  },
  {
    id: "obsidian-ink",
    name: "纯墨极简",
    benchmark: "Notion / Claude / OpenAI 极客基准",
    lightHex: "#141414",
    darkHex: "#F4F4F5",
    lightContrast: "AAA 18.4:1",
    darkContrast: "AAA 16.9:1",
    summary: "极致黑白中性秩序，完全让位于文字、结构与文档本身。",
  },
  {
    id: "apple-cobalt",
    name: "清透钴蓝",
    benchmark: "Apple / Craft 基准",
    lightHex: "#0066D6",
    darkHex: "#409CFF",
    lightContrast: "AA 5.4:1",
    darkContrast: "AA 6.6:1",
    summary: "清透克制的系统钴蓝，仅用于开关、焦点与高权重确认落点。",
  },
  {
    id: "linear-indigo",
    name: "冷雾靛蓝",
    benchmark: "Linear / Raycast 基准",
    lightHex: "#4F5BD5",
    darkHex: "#7C86FF",
    lightContrast: "AA 5.5:1",
    darkContrast: "AA 6.0:1",
    summary: "冷静克制的微紫调靛蓝，带有前沿桌面工具的锐利微点缀感。",
  },
  {
    id: "nordic-teal",
    name: "北欧深青",
    benchmark: "沉静生产力基准",
    lightHex: "#0E7478",
    darkHex: "#36B5B0",
    lightContrast: "AA 5.5:1",
    darkContrast: "AAA 7.0:1",
    summary: "温和低噪的深青点缀，长时间阅读与整理零视觉疲劳。",
  },
  {
    id: "editorial-amber",
    name: "温润陶土",
    benchmark: "Claude / Craft 暖纸基准",
    lightHex: "#B85A2B",
    darkHex: "#E88B5A",
    lightContrast: "AA 4.6:1",
    darkContrast: "AAA 7.4:1",
    summary: "带有书刊温度的陶土琥珀，为中性架构注入极克制的人性呼吸感。",
  },
  {
    id: "silan-cerulean",
    name: "原版霁青蓝",
    benchmark: "Silan 初始基准对照",
    lightHex: "#1D689E",
    darkHex: "#226DA3",
    lightContrast: "AA 6.0:1",
    darkContrast: "AA 5.6:1",
    summary: "初版霁青色基准，便于与其他五套微点缀色直接同屏比对。",
  },
];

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
