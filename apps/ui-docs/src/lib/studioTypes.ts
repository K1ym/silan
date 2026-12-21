import type { ReactNode } from "react";

export type StudioTab = "craft" | "flows" | "lab";
export type StudioViewport = "desktop" | "mobile";
export type StudioDensity = "compact" | "comfortable" | "spacious";

/**
 * Lobe UI–aligned 11-group orthogonal taxonomy (Design Charter v2.0 §五.4).
 */
export type ComponentCategory =
  | "tokens"
  | "general"
  | "layout"
  | "navigation"
  | "data-entry"
  | "data-display"
  | "feedback"
  | "ai-chat"
  | "a2ui"
  | "workspace"
  | "brand-craft";

export type ComponentTier = ComponentCategory;

export const CATEGORY_ORDER: readonly ComponentCategory[] = [
  "tokens",
  "general",
  "layout",
  "navigation",
  "data-entry",
  "data-display",
  "feedback",
  "ai-chat",
  "a2ui",
  "workspace",
  "brand-craft",
];

export const CATEGORY_META: Record<
  ComponentCategory,
  { index: string; label: string; shortEn: string; badge: string; importPath: string; description: string }
> = {
  tokens: {
    index: "0",
    label: "0. Design Tokens",
    shortEn: "Design Tokens",
    badge: "@silan/ui/tokens",
    importPath: "@silan/ui/tokens",
    description: "单一 CSS 变量规范板：勿忘我钴蓝与语义色、双极中性阶梯、同心圆角、磨砂折射材质、字栈与 VSync 动效",
  },
  general: {
    index: "1",
    label: "1. General",
    shortEn: "通用",
    badge: "@silan/ui/core",
    importPath: "@silan/ui/core",
    description: "按钮、动作图标组、复制片段、键盘徽标、行内编辑与通用标签原语",
  },
  layout: {
    index: "2",
    label: "2. Layout",
    shortEn: "布局",
    badge: "@silan/ui/core",
    importPath: "@silan/ui/core",
    description: "发丝分隔线、可拖拽分栏、瓷面容器、滚动边缘渐隐与回底浮钮",
  },
  navigation: {
    index: "3",
    label: "3. Navigation",
    shortEn: "导航",
    badge: "@silan/ui/core",
    importPath: "@silan/ui/core",
    description: "无障碍标签页、手风琴、面包屑、右键菜单、滑动高亮与动态笔记目录大纲",
  },
  "data-entry": {
    index: "4",
    label: "4. Data Entry",
    shortEn: "数据录入",
    badge: "@silan/ui/core",
    importPath: "@silan/ui/core",
    description: "输入框、自增高文本域、复选/单选/开关、滑块、搜索栏、多选空间 Combobox 与快捷键录制",
  },
  "data-display": {
    index: "5",
    label: "5. Data Display",
    shortEn: "数据展示",
    badge: "@silan/ui/core",
    importPath: "@silan/ui/core",
    description: "头像组、文件语义图标、键值描述、代码差异与变更比例条、实时计时、平滑数字与二维码",
  },
  feedback: {
    index: "6",
    label: "6. Feedback",
    shortEn: "反馈与浮层",
    badge: "@silan/ui/core",
    importPath: "@silan/ui/core",
    description: "语义轻横幅、进度条、低对比瓷面骨架屏、模态弹窗、抽屉、气泡浮层与品牌空态插画",
  },
  "ai-chat": {
    index: "7",
    label: "7. AI & Chat",
    shortEn: "对话与思考流",
    badge: "@silan/ui/ai",
    importPath: "@silan/ui/ai",
    description: "流式 Reasoning 思考流、多步 ChainOfThought 链路、输入框、2PC 待确认、工具芯片、记忆引用、边注与密钥防漏",
  },
  a2ui: {
    index: "8",
    label: "8. A2UI",
    shortEn: "声明式动态卡片",
    badge: "@silan/ui/core",
    importPath: "@silan/ui/core",
    description: "面向未来动态界面生成的声明式指标卡（StatCard / MetricStrip）与 SurfaceSpec 组合画布",
  },
  workspace: {
    index: "9",
    label: "9. Workspace & Sovereignty",
    shortEn: "工作区与主权边界",
    badge: "@silan/ui/workspace",
    importPath: "@silan/ui/workspace",
    description: "侧栏、顶栏、命令检索、折入托盘、动态笔记共编浮栏、Today 日历、信任单元、冲突合并与设置外壳",
  },
  "brand-craft": {
    index: "10",
    label: "10. Brand & Craft Effects",
    shortEn: "品牌与高级光感材质",
    badge: "@silan/ui/brand",
    importPath: "@silan/ui/brand",
    description: "勿忘我自然动效标志、1,152 瓷石协作者图腾、18 枚领域图标、高级磨砂/日光折射光感面板与微质感原语",
  },
};

export const TIER_META = CATEGORY_META;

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
  category: ComponentCategory;
  importPath: string;
  summary: string;
  keywords?: readonly string[];
  isTokensBoard?: boolean;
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
    vars["--radius-scale"] = String(state.radiusScale);
    vars["--radius-badge"] = r(4);
    vars["--radius-control"] = r(6);
    vars["--radius-row"] = r(8);
    vars["--radius-popover"] = r(10);
    vars["--radius-card"] = r(12);
    vars["--radius-drawer"] = r(14);
    vars["--radius-sheet"] = r(20);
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
    vars["--leading-ui"] = String(Math.round(1.5 * state.leadingScale * 100) / 100);
    vars["--leading-prose"] = String(Math.round(1.66 * state.leadingScale * 100) / 100);
  }
  if (state.shadowDepth !== 1) {
    vars["--silan-shadow-card"] =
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
