import { useEffect, useRef, useState, type ReactNode } from "react";
import { motion } from "motion/react";
import {
  Badge, Button, DotGrid, FrostedPanel, OpticalSurface, ProgressiveBlur,
  SILAN_EASE, SILAN_SPRING_GLIDE, SILAN_SPRING_SNAPPY, SILAN_TRANSITION_INSTANT,
  Snippet, copyText, useSilanReducedMotion, type OpticalSurfaceVariant,
} from "@silan/ui/core";
import { Check, Copy, Moon, Play, Pulse, SlidersHorizontal, Sun } from "@silan/ui/icons";

export interface DesignTokensBoardProps {
  dark: boolean;
  notify: (msg: string) => void;
}

interface SwatchSpec {
  cssVar: string;
  label: string;
  lightHex: string;
  darkHex: string;
  role: string;
}

const BRAND_SWATCHES: readonly SwatchSpec[] = [
  { cssVar: "--accent", label: "勿忘我钴蓝", lightHex: "#2F5FA8", darkHex: "#76B4FA", role: "主脑专属强调 · 聚焦指示" },
  { cssVar: "--accent-ink", label: "钴蓝文字", lightHex: "#254C88", darkHex: "#9CC9FC", role: "高对比钴蓝文本与图标" },
  { cssVar: "--accent-tint", label: "钴蓝浅染", lightHex: "9% 瓷白柔染", darkHex: "13% 曜石柔染", role: "激活态 / 选中背景底色" },
];

const SEMANTIC_SWATCHES = [
  { name: "琥珀矿色", en: "Ochre", mainVar: "--amber", tintVar: "--amber-tint", lightHex: "#745002", darkHex: "#E2B66D", usage: "确认门禁 · 待确认提醒" },
  { name: "苔藓矿绿", en: "Moss", mainVar: "--green", tintVar: "--green-tint", lightHex: "#376139", darkHex: "#69A67D", usage: "已验证可逆 · 正常回执" },
  { name: "陶砖矿红", en: "Brick", mainVar: "--red", tintVar: "--red-tint", lightHex: "#A34743", darkHex: "#C97974", usage: "隐私拦截 · 彻底遗忘警示" },
] as const;

const NEUTRAL_SURFACES: readonly SwatchSpec[] = [
  { cssVar: "--page", label: "页底", lightHex: "#FFFFFF", darkHex: "#0E0E0F", role: "主画布零噪声底" },
  { cssVar: "--canvas", label: "画布", lightHex: "#FBFBFB", darkHex: "#121214", role: "侧栏与次级面板" },
  { cssVar: "--surface", label: "瓷面", lightHex: "#FFFFFF", darkHex: "#18181B", role: "浮起卡片与控件" },
  { cssVar: "--bubble", label: "气泡", lightHex: "#F4F4F6", darkHex: "#212126", role: "用户消息容器" },
  { cssVar: "--inset", label: "内凹", lightHex: "#F4F4F6", darkHex: "#151519", role: "轨道与轻分组底" },
  { cssVar: "--field", label: "输入域", lightHex: "#F5F5F6", darkHex: "#202025", role: "文本框与检索栏" },
];

const INK_STEPS: readonly SwatchSpec[] = [
  { cssVar: "--ink", label: "主墨", lightHex: "#111113", darkHex: "#F4F4F5", role: "标题与正文主色" },
  { cssVar: "--ink-2", label: "次墨", lightHex: "#4A4A50", darkHex: "#A8A8B2", role: "说明段落与次级操作" },
  { cssVar: "--ink-3", label: "三阶墨", lightHex: "#616169", darkHex: "#9696A1", role: "辅助标签与图标" },
  { cssVar: "--ink-4", label: "四阶墨", lightHex: "#65656D", darkHex: "#90909B", role: "微距元信息与占位符" },
];

const LINE_STEPS: readonly SwatchSpec[] = [
  { cssVar: "--line", label: "标准发丝线", lightHex: "#E9E9EE", darkHex: "rgba(255,255,255,0.085)", role: "默认 1px 建筑边界" },
  { cssVar: "--line-strong", label: "强调发丝线", lightHex: "#D6D6DE", darkHex: "rgba(255,255,255,0.16)", role: "交互控件与聚焦描边" },
  { cssVar: "--line-soft", label: "柔光分隔线", lightHex: "#F1F1F5", darkHex: "rgba(255,255,255,0.05)", role: "列表内部分隔发丝" },
];

const OPTICAL_SURFACES: readonly { variant: OpticalSurfaceVariant; badgeTone: "neutral" | "accent"; title: string; desc: string }[] = [
  { variant: "frosted", badgeTone: "neutral", title: "FrostedPanel 磨砂板", desc: "14px 柔和毛玻璃 + 顶部 1px 镜面高光，适配浮层展板。" },
  { variant: "refraction", badgeTone: "accent", title: "日光折射面", desc: "右上角 11% 勿忘我钴蓝微光，克制呈现品牌光感。" },
  { variant: "cobalt-halo", badgeTone: "accent", title: "钴蓝柔晕面", desc: "双象限淡钴折射 + 抬升落影，用于 Hero 主舞台。" },
  { variant: "porcelain", badgeTone: "neutral", title: "标准瓷面", desc: "纯白 / 曜石建筑基面，日常内容卡片默认规格。" },
];

const RADIUS_STEPS = [
  { cssVar: "--radius-badge", basePx: 4, role: "徽章 / 快捷键帽" },
  { cssVar: "--radius-control", basePx: 6, role: "按钮 / 输入框" },
  { cssVar: "--radius-row", basePx: 8, role: "菜单行 / 列表项" },
  { cssVar: "--radius-popover", basePx: 10, role: "气泡 / 下拉浮层" },
  { cssVar: "--radius-card", basePx: 12, role: "标准瓷面卡片" },
  { cssVar: "--radius-drawer", basePx: 14, role: "折射面板 / 侧栏" },
  { cssVar: "--radius-sheet", basePx: 20, role: "浮动页 / 抽屉外壳" },
] as const;

const SHADOW_STEPS = [
  { tokenVar: "--shadow-hairline", cssVar: "--silan-shadow-hairline", label: "发丝描边", usage: "零弥散 1px 清晰轮廓" },
  { tokenVar: "--shadow-card", cssVar: "--silan-shadow-card", label: "瓷面卡片", usage: "顶部高光 + 极克制落影" },
  { tokenVar: "--shadow-composer", cssVar: "--silan-shadow-composer", label: "输入底座", usage: "常驻交互焦平面浮感" },
  { tokenVar: "--shadow-raised", cssVar: "--silan-shadow-raised", label: "抬升浮板", usage: "交互悬停 / 光感卡片" },
  { tokenVar: "--shadow-overlay", cssVar: "--silan-shadow-overlay", label: "液态浮层", usage: "弹窗 / 右键菜单 / Popover" },
] as const;

const DURATION_STEPS = [
  { cssVar: "--dur-micro", ms: "100ms", usage: "按键按压 / 微反馈" },
  { cssVar: "--dur-fast", ms: "150ms", usage: "颜色切换 / 气泡淡入" },
  { cssVar: "--dur-base", ms: "180ms", usage: "面板展开 / 列表淡入" },
  { cssVar: "--dur-sheet", ms: "220ms", usage: "抽屉滑入 / 开关位移" },
  { cssVar: "--dur-slow", ms: "300ms", usage: "大面积空间转场" },
] as const;

const MOTION_TRACKS = [
  { label: "SILAN_SPRING_SNAPPY", spec: "stiffness 460 · damping 36 · mass 0.72", transition: SILAN_SPRING_SNAPPY },
  { label: "SILAN_SPRING_GLIDE", spec: "stiffness 520 · damping 40 · mass 0.65", transition: SILAN_SPRING_GLIDE },
  { label: "--ease-out-strong", spec: "cubic-bezier(0.23, 1, 0.32, 1) · 180ms", transition: { duration: 0.18, ease: SILAN_EASE } },
  { label: "--ease-rail", spec: "cubic-bezier(0.16, 1, 0.3, 1) · 220ms", transition: { duration: 0.22, ease: [0.16, 1, 0.3, 1] as const } },
] as const;

const GLASS_DIALS = ["--glass-blur-scale", "--glass-alpha-chrome", "--glass-alpha-rail", "--glass-tint-strength"] as const;

function BoardSection({ index, title, subtitle, children }: { index: string; title: string; subtitle: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-4 rounded-card border border-line bg-surface p-4 md:p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-line-soft pb-2.5">
        <div className="flex items-baseline gap-2">
          <span className="font-mono text-micro text-accent-ink tabular-nums">{index}</span>
          <h2 className="font-display text-subhead font-heading text-ink">{title}</h2>
        </div>
        <span className="text-meta text-ink-3">{subtitle}</span>
      </div>
      {children}
    </section>
  );
}

function TokenChip({ cssVar, copiedVar, onCopy }: { cssVar: string; copiedVar: string | null; onCopy: (cssVar: string) => void }) {
  const isCopied = copiedVar === cssVar;
  return (
    <button
      type="button"
      onClick={() => onCopy(cssVar)}
      title={`点击复制 var(${cssVar})`}
      className="inline-flex max-w-full items-center gap-1 rounded-badge border border-line bg-canvas px-1.5 py-0.5 font-mono text-micro leading-none text-ink-2 transition-colors duration-fast hover:border-line-accent hover:bg-accent-tint hover:text-accent-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring-accent"
    >
      <span className="truncate">{cssVar}</span>
      {isCopied ? <Check size={10.5} weight="bold" className="shrink-0 text-green" /> : <Copy size={10.5} className="shrink-0 text-ink-4" />}
    </button>
  );
}

/**
 * Interactive Porcelain / Obsidian Design Tokens Specification Board (`0. Design Tokens`).
 * All swatches, optical glass layers, concentric radii, shadows, and VSync motion tracks
 * respond live to the Studio 7-Dial Token Tuner and Light/Dark theme switch.
 */
export function DesignTokensBoard({ dark, notify }: DesignTokensBoardProps) {
  const reducedMotion = useSilanReducedMotion();
  const [copiedVar, setCopiedVar] = useState<string | null>(null);
  const [motionStep, setMotionStep] = useState(false);
  const timerRef = useRef<ReturnType<typeof globalThis.setTimeout> | null>(null);

  useEffect(() => () => { if (timerRef.current !== null) globalThis.clearTimeout(timerRef.current); }, []);

  const handleCopyVar = (cssVar: string) => {
    const payload = `var(${cssVar})`;
    void copyText(payload).then((ok) => {
      if (ok) {
        setCopiedVar(cssVar);
        if (timerRef.current !== null) globalThis.clearTimeout(timerRef.current);
        timerRef.current = globalThis.setTimeout(() => setCopiedVar(null), 1400);
        notify(`已复制 ${payload}`);
      } else {
        notify("剪贴板不可用，请手动选中复制");
      }
    });
  };

  return (
    <div className="flex min-w-0 flex-col gap-5">
      {/* Hero Overview */}
      <OpticalSurface variant="refraction" padding="lg" className="flex flex-col gap-3.5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone="accent" pill>0. Design Tokens</Badge>
              <Badge tone="neutral" pill>{dark ? <Moon size={11} /> : <Sun size={11} />}<span>{dark ? "Obsidian 曜石黑" : "Porcelain 纯瓷白"}</span></Badge>
              <Badge tone="neutral" mono>95% Neutral + 5% Cobalt</Badge>
            </div>
            <h1 className="mt-2 font-display text-heading font-title tracking-display text-ink">Silan 单一 CSS 变量规范板</h1>
            <p className="mt-1 max-w-2xl text-ui leading-prose text-ink-2">
              全部色彩、发丝线、同心圆角、磨砂折射材质与 VSync 动效均由单一 CSS 变量驱动；点击任意变量芯片即复制{" "}
              <code className="font-mono text-meta text-accent-ink">var(--token)</code>，并与 7-Dial 调音台及明暗切换实时联动。
            </p>
          </div>
          <div className="flex items-center gap-1.5 rounded-row border border-line bg-surface px-2.5 py-1.5 text-meta text-ink-2 shadow-hairline">
            <SlidersHorizontal size={13.5} className="text-accent-ink" /><span>7-Dial 实时联动</span>
          </div>
        </div>
        <Snippet label="令牌入口" code='@import "@silan/ui/tokens";' onCopied={(ok) => notify(ok ? "已复制令牌导入语句" : "复制失败")} />
      </OpticalSurface>

      {/* 1. Brand Cobalt & Mineral Semantics */}
      <BoardSection index="01" title="品牌色与克制语义色板" subtitle="Forget-Me-Not Cobalt 专属于主脑焦点 · 矿物低饱和语义色">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          {BRAND_SWATCHES.map((sw) => (
            <div key={sw.cssVar} className="flex flex-col gap-2 rounded-row border border-line bg-canvas p-3">
              <div className="flex h-14 items-end justify-between rounded-control border border-line-soft p-2" style={{ background: `var(${sw.cssVar})` }}>
                <span className={`rounded-badge px-1.5 py-0.5 font-mono text-micro ${sw.cssVar === "--accent-tint" ? "bg-surface text-accent-ink" : "bg-page/90 text-ink"}`}>
                  {dark ? sw.darkHex : sw.lightHex}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-ui font-medium text-ink">{sw.label}</span>
                <TokenChip cssVar={sw.cssVar} copiedVar={copiedVar} onCopy={handleCopyVar} />
              </div>
              <p className="text-meta text-ink-3">{sw.role}</p>
            </div>
          ))}
        </div>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          {SEMANTIC_SWATCHES.map((sem) => (
            <div key={sem.mainVar} className="flex flex-col gap-2 rounded-row border border-line bg-canvas p-3">
              <div className="grid grid-cols-2 gap-1.5">
                <div className="h-9 rounded-control border border-line-soft" style={{ background: `var(${sem.mainVar})` }} />
                <div className="flex h-9 items-center justify-center rounded-control border border-line-soft text-meta" style={{ background: `var(${sem.tintVar})`, color: `var(${sem.mainVar})` }}>
                  {sem.en} Tint
                </div>
              </div>
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-ui font-medium text-ink">{sem.name}</span>
                <span className="font-mono text-micro text-ink-4">{dark ? sem.darkHex : sem.lightHex}</span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                <TokenChip cssVar={sem.mainVar} copiedVar={copiedVar} onCopy={handleCopyVar} />
                <TokenChip cssVar={sem.tintVar} copiedVar={copiedVar} onCopy={handleCopyVar} />
              </div>
              <p className="text-meta text-ink-3">{sem.usage}</p>
            </div>
          ))}
        </div>
      </BoardSection>

      {/* 2. Neutral Porcelain / Obsidian Scale */}
      <BoardSection index="02" title="双极中性阶梯（95% 纯中性瓷白 / 曜石黑）" subtitle="六层表面 · 四阶墨色 · 三档发丝线">
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
          {NEUTRAL_SURFACES.map((s) => (
            <div key={s.cssVar} className="flex flex-col gap-1.5 rounded-row border border-line bg-page p-2.5">
              <div className="h-11 w-full rounded-control border border-line" style={{ background: `var(${s.cssVar})` }} />
              <div className="flex items-center justify-between gap-1">
                <span className="text-meta font-medium text-ink">{s.label}</span>
                <span className="font-mono text-micro text-ink-4">{dark ? s.darkHex : s.lightHex}</span>
              </div>
              <TokenChip cssVar={s.cssVar} copiedVar={copiedVar} onCopy={handleCopyVar} />
              <span className="text-micro text-ink-4">{s.role}</span>
            </div>
          ))}
        </div>
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          <div className="grid grid-cols-2 gap-2 rounded-row border border-line-soft bg-canvas p-3">
            {INK_STEPS.map((ink) => (
              <div key={ink.cssVar} className="flex flex-col gap-1.5 rounded-control border border-line-soft bg-surface p-2.5">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="font-display text-title" style={{ color: `var(${ink.cssVar})` }}>Aa 思</span>
                  <span className="font-mono text-micro text-ink-4">{dark ? ink.darkHex : ink.lightHex}</span>
                </div>
                <TokenChip cssVar={ink.cssVar} copiedVar={copiedVar} onCopy={handleCopyVar} />
                <span className="text-micro text-ink-3">{ink.label} · {ink.role}</span>
              </div>
            ))}
          </div>
          <div className="flex flex-col justify-between gap-2 rounded-row border border-line-soft bg-canvas p-3">
            {LINE_STEPS.map((line) => (
              <div key={line.cssVar} className="flex flex-col gap-1.5 rounded-control bg-surface p-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-meta font-medium text-ink">{line.label}</span>
                  <div className="flex items-center gap-1.5">
                    <span className="font-mono text-micro text-ink-4">{dark ? line.darkHex : line.lightHex}</span>
                    <TokenChip cssVar={line.cssVar} copiedVar={copiedVar} onCopy={handleCopyVar} />
                  </div>
                </div>
                <div className="h-0.5 w-full rounded-full" style={{ background: `var(${line.cssVar})` }} />
                <span className="text-micro text-ink-3">{line.role}</span>
              </div>
            ))}
          </div>
        </div>
      </BoardSection>

      {/* 3. Frosted Glass & Daylight Cobalt Optical Refraction */}
      <BoardSection index="03" title="高级磨砂玻璃与日光折射光感材质展板" subtitle="克制日光折射 · 零廉价紫粉霓虹 · 自动尊重降低透明度偏好">
        <DotGrid gap={16} className="overflow-hidden rounded-drawer border border-line bg-canvas p-4">
          <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
            <div className="absolute -top-10 right-6 h-36 w-56 rounded-full opacity-35 blur-2xl" style={{ background: "radial-gradient(circle, var(--accent) 0%, transparent 72%)" }} />
            <div className="absolute bottom-2 left-10 h-24 w-44 rounded-full opacity-20 blur-xl" style={{ background: "radial-gradient(circle, var(--accent) 0%, transparent 70%)" }} />
          </div>
          <div className="relative z-10 grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
            {OPTICAL_SURFACES.map((card) => (
              <OpticalSurface key={card.variant} variant={card.variant} padding="sm" interactive>
                <Badge tone={card.badgeTone} mono>{card.variant}</Badge>
                <div className="mt-2 text-ui font-medium text-ink">{card.title}</div>
                <p className="mt-0.5 text-meta text-ink-3">{card.desc}</p>
              </OpticalSurface>
            ))}
          </div>
          <div className="relative z-10 mt-3 grid grid-cols-1 gap-3 lg:grid-cols-3">
            <FrostedPanel variant="frosted" padding="none" className="mat-glass-chrome rounded-popover p-3">
              <div className="flex items-center justify-between gap-2"><span className="text-ui font-medium text-ink">液态浮层铬面</span><code className="font-mono text-micro text-accent-ink">.mat-glass-chrome</code></div>
              <p className="mt-1 text-meta text-ink-3">88% 半透瓷面 + 8px 柔焦，供 Popover、右键菜单与弹窗共享。</p>
            </FrostedPanel>
            <div className="mat-glass-rail rounded-drawer p-3">
              <div className="flex items-center justify-between gap-2"><span className="text-ui font-medium text-ink">侧栏磨砂导轨</span><code className="font-mono text-micro text-accent-ink">.mat-glass-rail</code></div>
              <p className="mt-1 text-meta text-ink-3">86% 侧栏通透层次 + 10px 模糊，导航栏与目录抽屉专用。</p>
            </div>
            <div className="mat-composer flex flex-col justify-between gap-1.5 p-3">
              <div className="flex items-center justify-between gap-2"><span className="text-ui font-medium text-ink">焦平面输入底座</span><code className="font-mono text-micro text-accent-ink">.mat-composer</code></div>
              <input type="text" defaultValue="点击聚焦，体验钴蓝折射光环" aria-label="输入底座聚焦示例" className="w-full bg-transparent text-meta text-ink outline-none placeholder:text-ink-3" />
            </div>
          </div>
          <div className="relative z-10 mt-3 flex flex-wrap items-center justify-between gap-3 rounded-row border border-line bg-surface p-3">
            <div className="relative h-16 min-w-52 flex-1 overflow-hidden rounded-control border border-line-soft bg-surface px-3 py-2">
              <div className="space-y-1 text-meta text-ink-2">
                <div>01 · ProgressiveBlur 光学边缘渐隐（顶/底柔和融于瓷面）</div>
                <div>02 · 长文档滚动与对话流顶部自动羽化，告别生硬截断</div>
                <div>03 · 直接绑定 var(--surface) 与明暗主题同步切换</div>
              </div>
              <ProgressiveBlur edge="bottom" surface="surface" size={32} />
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {GLASS_DIALS.map((d) => <TokenChip key={d} cssVar={d} copiedVar={copiedVar} onCopy={handleCopyVar} />)}
            </div>
          </div>
        </DotGrid>
      </BoardSection>

      {/* 4. Concentric Radius Scale */}
      <BoardSection index="04" title="同心圆角阶梯（--radius-scale 实时联动）" subtitle="外圆角 = 内圆角 + 边距，保持精密建筑同心度">
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_240px]">
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            {RADIUS_STEPS.map((r) => (
              <div key={r.cssVar} className="flex flex-col gap-2 rounded-row border border-line-soft bg-canvas p-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="size-9 border border-line-accent bg-accent-tint" style={{ borderRadius: `var(${r.cssVar})` }} />
                  <span className="font-mono text-meta text-ink tabular-nums">{r.basePx}px</span>
                </div>
                <TokenChip cssVar={r.cssVar} copiedVar={copiedVar} onCopy={handleCopyVar} />
                <span className="text-micro text-ink-3">{r.role}</span>
              </div>
            ))}
          </div>
          <div className="flex flex-col justify-between border border-line bg-canvas p-3" style={{ borderRadius: "var(--radius-sheet)" }}>
            <div className="border border-line bg-surface p-3 shadow-hairline" style={{ borderRadius: "var(--radius-card)" }}>
              <div className="border border-line-accent bg-accent-tint p-2.5" style={{ borderRadius: "var(--radius-row)" }}>
                <div className="flex items-center justify-between border border-line bg-surface px-2 py-1.5" style={{ borderRadius: "var(--radius-control)" }}>
                  <span className="text-micro text-ink-2">同心嵌套预览</span>
                  <span className="bg-accent px-1.5 py-0.5 font-mono text-micro text-page" style={{ borderRadius: "var(--radius-badge)" }}>4px</span>
                </div>
              </div>
            </div>
            <div className="mt-2.5 flex items-center justify-between px-1 text-micro text-ink-4">
              <span>sheet → card → row</span>
              <TokenChip cssVar="--radius-scale" copiedVar={copiedVar} onCopy={handleCopyVar} />
            </div>
          </div>
        </div>
      </BoardSection>

      {/* 5. Shadows & Typography Scale */}
      <BoardSection index="05" title="阴影与字栈字重阶梯" subtitle="Outfit 400–500 展示 · IBM Plex Mono 严格 400 · 系统无衬线中文">
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="flex flex-col gap-2.5 rounded-row border border-line-soft bg-canvas p-3">
            {(
              [
                { label: "展示与数字 · Outfit (400–500)", cssVar: "--font-display", sample: <div className="mt-1 font-display text-display font-title tracking-display text-ink tabular-nums">Silan OS · 2026.10 · 1,280</div> },
                { label: "等宽元数据 · IBM Plex Mono（严格 400 字重）", cssVar: "--font-mono", sample: <div className="mt-1 font-mono text-ui text-ink tabular-nums">--accent: {dark ? "#76b4fa" : "#2f5fa8"} · rev #48 · 00:18.42 · 240Hz</div> },
                { label: "中文正文与界面 · System CJK + tabular-nums", cssVar: "--font-sans", sample: <p className="mt-1 text-ui leading-prose text-ink-2 tabular-nums">所有本地文档、动态笔记与长期记忆均留存在个人设备，排版区分 UI（1.50）与长文阅读（1.66）。</p> },
              ] as const
            ).map((sp) => (
              <div key={sp.cssVar} className="rounded-control border border-line bg-surface p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-micro text-ink-4">{sp.label}</span>
                  <TokenChip cssVar={sp.cssVar} copiedVar={copiedVar} onCopy={handleCopyVar} />
                </div>
                {sp.sample}
              </div>
            ))}
          </div>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            {SHADOW_STEPS.map((sh, idx) => (
              <div key={sh.tokenVar} className={`flex flex-col justify-between gap-2 rounded-card bg-surface p-3 ${idx === SHADOW_STEPS.length - 1 ? "sm:col-span-2" : ""}`} style={{ boxShadow: `var(${sh.cssVar})` }}>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-ui font-medium text-ink">{sh.label}</span>
                  <TokenChip cssVar={sh.tokenVar} copiedVar={copiedVar} onCopy={handleCopyVar} />
                </div>
                <span className="text-meta text-ink-3">{sh.usage}</span>
              </div>
            ))}
          </div>
        </div>
      </BoardSection>

      {/* 6. Native Refresh-Rate VSync Motion Spec */}
      <BoardSection index="06" title="原生刷新率 VSync 动效规范" subtitle="仅 GPU 合成（transform / opacity）· 60Hz–240Hz requestAnimationFrame 零掉帧">
        <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-row border border-line-soft bg-canvas px-3 py-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={reducedMotion ? "amber" : "accent"} pill>
              <Pulse size={11.5} /><span>{reducedMotion ? "prefers-reduced-motion · 零偏移直达" : "原生 VSync · 60Hz–240Hz 物理弹簧"}</span>
            </Badge>
            <TokenChip cssVar="--ease-out-strong" copiedVar={copiedVar} onCopy={handleCopyVar} />
            <TokenChip cssVar="--ease-rail" copiedVar={copiedVar} onCopy={handleCopyVar} />
          </div>
          <Button size="xs" variant="primary" onClick={() => setMotionStep((v) => !v)}><Play size={11.5} /><span>对比曲线与弹簧节奏</span></Button>
        </div>
        <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
          {MOTION_TRACKS.map((track) => (
            <div key={track.label} className="flex flex-col gap-1.5 rounded-row border border-line-soft bg-canvas p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-meta text-ink">{track.label}</span>
                <span className="font-mono text-micro text-ink-4">{track.spec}</span>
              </div>
              <div className="relative h-6 rounded-full border border-line bg-surface p-1">
                <motion.div
                  animate={{ x: motionStep ? 132 : 0 }}
                  transition={reducedMotion ? SILAN_TRANSITION_INSTANT : track.transition}
                  className="size-3.5 rounded-full bg-accent shadow-thumb will-change-transform"
                />
              </div>
            </div>
          ))}
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
          {DURATION_STEPS.map((d) => (
            <div key={d.cssVar} className="flex flex-col gap-1.5 rounded-row border border-line-soft bg-canvas p-2.5">
              <div className="flex items-center justify-between gap-1">
                <TokenChip cssVar={d.cssVar} copiedVar={copiedVar} onCopy={handleCopyVar} />
                <span className="font-mono text-micro text-ink-2 tabular-nums">{d.ms}</span>
              </div>
              <span className="text-micro text-ink-4">{d.usage}</span>
            </div>
          ))}
        </div>
      </BoardSection>
    </div>
  );
}
