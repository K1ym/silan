import type { ReactNode } from "react";

export type StudioTab = "craft" | "flows" | "lab";
export type StudioViewport = "desktop" | "mobile";
export type ComponentTier = "core" | "brand" | "ai" | "workspace";
export type StudioDensity = "compact" | "comfortable" | "spacious";

export const TIER_META: Record<
  ComponentTier,
  { label: string; badge: string; importPath: string; description: string }
> = {
  core: {
    label: "基础原语",
    badge: "@silan/ui/core",
    importPath: "@silan/ui/core",
    description: "按钮、表单、浮层、计时、代码差异与滚动边缘等通用交互积木",
  },
  brand: {
    label: "品牌与图腾",
    badge: "@silan/ui/brand",
    importPath: "@silan/ui/brand",
    description: "勿忘我标准标志与自然动效、瓷石协作者图腾、18 枚领域图标与空态插画",
  },
  ai: {
    label: "AI 与代理原语",
    badge: "@silan/ui/ai",
    importPath: "@silan/ui/ai",
    description: "对话输入框、思考与执行时间线、待确认边界、记忆引用、边注与跟进",
  },
  workspace: {
    label: "工作区复合视图",
    badge: "@silan/ui/workspace",
    importPath: "@silan/ui/workspace",
    description: "纯 Props 驱动的侧栏、命令检索、Today、动态笔记浮栏、信任单元与计划视图",
  },
};

export type StoryControlSpec =
  | { key: string; label: string; kind: "boolean" }
  | { key: string; label: string; kind: "select"; options: readonly { value: string; label: string }[] }
  | { key: string; label: string; kind: "text"; placeholder?: string }
  | { key: string; label: string; kind: "range"; min: number; max: number; step?: number; unit?: string };

export interface PropApiRow {
  name: string;
  type: string;
  defaultValue: string;
  description: string;
}

export interface MatrixCell {
  id: string;
  label: string;
  hint?: string;
  narrow?: boolean;
  node: ReactNode;
}

export interface StoryRenderContext {
  dark: boolean;
  viewport: StudioViewport;
  notify: (msg: string) => void;
}

export interface ComponentStoryEntry<P extends Record<string, unknown> = Record<string, unknown>> {
  id: string;
  name: string;
  titleZh: string;
  tier: ComponentTier;
  importPath: string;
  summary: string;
  keywords?: readonly string[];
  initialProps: P;
  controls: readonly StoryControlSpec[];
  api: readonly PropApiRow[];
  renderPreview: (props: P, ctx: StoryRenderContext) => ReactNode;
  renderMatrix: (ctx: StoryRenderContext) => readonly MatrixCell[];
  buildCode: (props: P) => string;
}

export interface TokenTuneState {
  radiusScale: number;
  borderContrast: number;
  surfaceLift: number;
  cobaltLightness: number;
  leadingScale: number;
  shadowDepth: number;
  density: StudioDensity;
  reducedMotion: boolean;
}

export const DEFAULT_TOKEN_TUNE: TokenTuneState = {
  radiusScale: 1,
  borderContrast: 1,
  surfaceLift: 0,
  cobaltLightness: 0,
  leadingScale: 1,
  shadowDepth: 1,
  density: "comfortable",
  reducedMotion: false,
};

export function isTokenTuneDirty(state: TokenTuneState): boolean {
  return (
    state.radiusScale !== DEFAULT_TOKEN_TUNE.radiusScale ||
    state.borderContrast !== DEFAULT_TOKEN_TUNE.borderContrast ||
    state.surfaceLift !== DEFAULT_TOKEN_TUNE.surfaceLift ||
    state.cobaltLightness !== DEFAULT_TOKEN_TUNE.cobaltLightness ||
    state.leadingScale !== DEFAULT_TOKEN_TUNE.leadingScale ||
    state.shadowDepth !== DEFAULT_TOKEN_TUNE.shadowDepth ||
    state.density !== DEFAULT_TOKEN_TUNE.density ||
    state.reducedMotion !== DEFAULT_TOKEN_TUNE.reducedMotion
  );
}

export function buildTokenCssVars(state: TokenTuneState, dark: boolean): Record<string, string> {
  const vars: Record<string, string> = {};
  if (state.radiusScale !== 1) {
    const r = (base: number) => `${Math.round(base * state.radiusScale * 10) / 10}px`;
    vars["--radius-badge"] = r(6);
    vars["--radius-control"] = r(8);
    vars["--radius-row"] = r(10);
    vars["--radius-popover"] = r(14);
    vars["--radius-card"] = r(16);
    vars["--radius-drawer"] = r(18);
    vars["--radius-sheet"] = r(22);
  }
  if (state.borderContrast !== 1) {
    const pct = Math.round(Math.min(28, Math.max(4, (dark ? 12 : 10) * state.borderContrast)));
    const strongPct = Math.round(Math.min(44, Math.max(8, (dark ? 22 : 18) * state.borderContrast)));
    const mixBase = dark ? "#ffffff" : "#0e0e0f";
    vars["--line"] = `color-mix(in oklab, ${mixBase} ${pct}%, transparent)`;
    vars["--line-strong"] = `color-mix(in oklab, ${mixBase} ${strongPct}%, transparent)`;
  }
  if (state.surfaceLift !== 0) {
    const basePage = dark ? "#0e0e0f" : "#ffffff";
    const liftMix = dark ? "#ffffff" : "#0e0e0f";
    const amt = Math.min(8, Math.max(1, Math.abs(state.surfaceLift)));
    vars["--canvas"] = `color-mix(in oklab, ${basePage} ${100 - amt}%, ${liftMix})`;
    vars["--surface"] =
      state.surfaceLift > 0
        ? `color-mix(in oklab, ${basePage} ${100 - Math.max(1, Math.round(amt * 0.6))}%, ${liftMix})`
        : basePage;
  }
  if (state.cobaltLightness !== 0) {
    const baseAccent = dark ? "#76b4fa" : "#2f5fa8";
    const target = state.cobaltLightness > 0 ? "#ffffff" : "#0e0e0f";
    const pct = Math.min(24, Math.abs(state.cobaltLightness));
    vars["--accent"] = `color-mix(in oklab, ${baseAccent} ${100 - pct}%, ${target})`;
    vars["--accent-ink"] = vars["--accent"];
  }
  if (state.leadingScale !== 1) {
    vars["--leading-ui"] = String(Math.round(1.45 * state.leadingScale * 100) / 100);
    vars["--leading-prose"] = String(Math.round(1.7 * state.leadingScale * 100) / 100);
  }
  if (state.shadowDepth !== 1) {
    vars["--shadow-card"] =
      state.shadowDepth === 0
        ? "0 0 0 1px var(--line)"
        : `0 ${Math.round(8 * state.shadowDepth)}px ${Math.round(24 * state.shadowDepth)}px -8px color-mix(in oklab, var(--ink) ${Math.round(9 * state.shadowDepth)}%, transparent), 0 0 0 1px var(--line)`;
  }
  return vars;
}

export function buildTokenCssDiff(state: TokenTuneState, dark: boolean): string {
  const vars = buildTokenCssVars(state, dark);
  const entries = Object.entries(vars);
  if (entries.length === 0 && state.density === "comfortable" && !state.reducedMotion) {
    return "/* 当前全部 Token 均保持 Silan 基准瓷白 / 曜石默认值（零偏移） */";
  }
  const selector = dark ? ":root.dark" : ":root";
  const lines = [
    `/* Silan UI Craft Tuner Diff (${dark ? "Dark 曜石黑" : "Light 瓷白"} · 密度: ${state.density}) */`,
    `${selector} {`,
    ...entries.map(([k, v]) => `  ${k}: ${v};`),
    ...(state.reducedMotion ? ["  /* 配合 html[data-reduced-motion=\"true\"] */", "  --motion-scale: 0;"] : []),
    "}",
  ];
  return lines.join("\n");
}
