import {
  Badge,
  Button,
  Icon,
  MorphSurface,
  SegmentedControl,
  Switch,
  TextMorph,
  TextShimmer,
  TransitionPanel,
} from "@silan/ui/components";
import { SILAN_ACCENT_PRESETS, type AccentPresetId } from "@silan/ui/foundation";
import { useState } from "react";
import type { FoundationRouteId } from "../nav-catalog.ts";

interface ColorSwatch {
  readonly label: string;
  readonly token: string;
  readonly lightHex: string;
  readonly darkHex: string;
  readonly contrast?: string;
}

const NEUTRAL_RAMP: readonly ColorSwatch[] = [
  { label: "纯白纸面 0", token: "--color-neutral-0", lightHex: "#FFFFFF", darkHex: "#111214" },
  { label: "浅岩微灰 1", token: "--color-neutral-1", lightHex: "#F7F8FA", darkHex: "#17181B" },
  { label: "冷矿物底 2", token: "--color-neutral-2", lightHex: "#EFF2F5", darkHex: "#1E2024" },
  { label: "柔和分割 3", token: "--color-neutral-3", lightHex: "#E6E9EE", darkHex: "#26282D" },
  { label: "浅灰边框 4", token: "--color-neutral-4", lightHex: "#D8DCE3", darkHex: "#31343A" },
  { label: "中灰描边 5", token: "--color-neutral-5", lightHex: "#C7CCD4", darkHex: "#42464E" },
  { label: "弱禁用灰 6", token: "--color-neutral-6", lightHex: "#B0B5BE", darkHex: "#5A5E68" },
  { label: "占位符灰 7", token: "--color-neutral-7", lightHex: "#8C919B", darkHex: "#767B86" },
  { label: "辅助文本 8", token: "--color-neutral-8", lightHex: "#6E737D", darkHex: "#9A9FA9", contrast: "AA 4.8:1" },
  { label: "次级正文 9", token: "--color-neutral-9", lightHex: "#525760", darkHex: "#C5C9D1", contrast: "AAA 7.3:1" },
  { label: "深炭黑 10", token: "--color-neutral-10", lightHex: "#272A30", darkHex: "#E4E6EB", contrast: "AAA 14.2:1" },
  { label: "主墨色 11", token: "--color-neutral-11", lightHex: "#141619", darkHex: "#F2F3F6", contrast: "AAA 18.1:1" },
];

const SURFACE_TOKENS: readonly ColorSwatch[] = [
  { label: "应用外围底面", token: "--color-bg-app", lightHex: "#EFF2F5", darkHex: "#111214" },
  { label: "纯白阅读画布", token: "--color-bg-canvas", lightHex: "#FFFFFF", darkHex: "#17181B" },
  { label: "柔底嵌入式容器", token: "--color-bg-subtle", lightHex: "#F7F8FA", darkHex: "#1E2024" },
  { label: "浮层与弹窗表面", token: "--color-bg-elevated", lightHex: "#FFFFFF", darkHex: "#26282D" },
  { label: "用户对话气泡（随主题色）", token: "--color-bg-user-bubble", lightHex: "动态", darkHex: "动态" },
  { label: "主按钮墨色底", token: "--color-control-primary-bg", lightHex: "#141619", darkHex: "#E8EBF0", contrast: "AAA 18.1:1" },
];

const SEMANTIC_TOKENS: readonly ColorSwatch[] = [
  { label: "当前主题主色", token: "--color-accent-solid", lightHex: "动态", darkHex: "动态", contrast: "WCAG AA+" },
  { label: "主题色悬停", token: "--color-accent-solid-hover", lightHex: "动态", darkHex: "动态" },
  { label: "主题色文本", token: "--color-accent-text", lightHex: "动态", darkHex: "动态", contrast: "WCAG AA+" },
  { label: "主题色柔底", token: "--color-accent-soft", lightHex: "动态", darkHex: "动态" },
  { label: "完成成功", token: "--color-success-solid", lightHex: "#1C7C4D", darkHex: "#238052", contrast: "AA 5.2:1" },
  { label: "提示预警", token: "--color-warning-solid", lightHex: "#A66000", darkHex: "#D8982E", contrast: "AA 5.1:1" },
  { label: "危险操作", token: "--color-danger-solid", lightHex: "#C9353B", darkHex: "#C2383E", contrast: "AA 5.1:1" },
  { label: "危险柔和底", token: "--color-danger-soft", lightHex: "#FCECEE", darkHex: "#301A1D" },
];

const TYPE_SCALE = [
  { name: "页面大标题", token: "--type-title-lg-size", sizePx: "26px / 34px", weight: "600", sample: "周度复盘与下周计划" },
  { name: "区块标题", token: "--type-title-md-size", sizePx: "20px / 28px", weight: "600", sample: "今日计划与待确认事项" },
  { name: "卡片标题", token: "--type-title-sm-size", sizePx: "17px / 24px", weight: "600", sample: "秋季旅行预算与交通清单" },
  { name: "标准阅读正文", token: "--type-body-size", sizePx: "15px / 24px", weight: "400", sample: "保持冷静清晰的信息层级，让每一次阅读与协作都轻松自然。" },
  { name: "紧凑正文", token: "--type-body-sm-size", sizePx: "14px / 22px", weight: "400", sample: "已整理 3 篇公开课笔记，重点提炼为 5 条复习卡片。" },
  { name: "界面控件字号", token: "--type-ui-size", sizePx: "13px / 18px", weight: "500", sample: "授权至今日 23:59 · 仅限当前目录整理" },
  { name: "辅助说明", token: "--type-caption-size", sizePx: "12px / 17px", weight: "400", sample: "最后更新于 2026-12-26 09:42 · 离线可用" },
  { name: "微标与键帽", token: "--type-micro-size", sizePx: "11px / 15px", weight: "500", sample: "PROPERTIES · ⌘K · TABULAR 12,480.00" },
] as const;

const RADIUS_SCALE = [
  { label: "微圆角 xs", token: "--radius-xs", px: "4px", cls: "rounded-xs" },
  { label: "小圆角 sm", token: "--radius-sm", px: "6px", cls: "rounded-sm" },
  { label: "标准圆角 md", token: "--radius-md", px: "8px", cls: "rounded-md" },
  { label: "卡片圆角 lg", token: "--radius-lg", px: "12px", cls: "rounded-lg" },
  { label: "浮层圆角 xl", token: "--radius-xl", px: "16px", cls: "rounded-xl" },
  { label: "纸面圆角 2xl", token: "--radius-2xl", px: "20px", cls: "rounded-2xl" },
  { label: "胶囊 full", token: "--radius-full", px: "9999px", cls: "rounded-full" },
] as const;

function SwatchGrid({
  title,
  subtitle,
  items,
}: {
  title: string;
  subtitle: string;
  items: readonly ColorSwatch[];
}) {
  return (
    <section className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2 className="m-0 text-lg font-semibold tracking-tight text-foreground">{title}</h2>
        <p className="m-0 text-sm text-muted-foreground">{subtitle}</p>
      </div>

      <div className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
        {items.map((item) => (
          <div
            key={item.token}
            className="flex flex-col overflow-hidden rounded-xl border border-border bg-card shadow-xs/5"
          >
            <div
              className="h-14 w-full border-b border-border"
              style={{ backgroundColor: `var(${item.token})` }}
            />
            <div className="flex flex-col gap-1.5 p-3.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-medium text-foreground">{item.label}</span>
                {item.contrast ? (
                  <Badge variant="soft" tone="neutral" size="sm">
                    {item.contrast}
                  </Badge>
                ) : null}
              </div>
              <code className="break-all font-mono text-xs text-brand-text">{item.token}</code>
              <div className="flex items-center justify-between pt-0.5 font-mono text-[11px] tabular-nums text-muted-foreground">
                <span>亮 {item.lightHex}</span>
                <span>暗 {item.darkHex}</span>
              </div>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

export interface FoundationViewProps {
  route: FoundationRouteId;
  accent: AccentPresetId;
  onAccentChange: (next: AccentPresetId) => void;
}

export function FoundationView({ route, accent, onAccentChange }: FoundationViewProps) {
  const [morphIndex, setMorphIndex] = useState(0);
  const [panelTab, setPanelTab] = useState("0");
  const [capturedNote, setCapturedNote] = useState<string | null>(null);
  const morphLabels = ["等待确认", "正在整理资料", "已同步至本机"];

  if (route === "foundation-colors") {
    return (
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-12 px-6 py-9 sm:px-8">
        <header className="flex flex-col gap-2">
          <span className="text-xs font-medium text-brand-text">视觉基础 · 主题色重选实验室</span>
          <h1 className="m-0 text-3xl font-semibold tracking-tight text-foreground">
            色彩系统与 6 套候选主题色对比
          </h1>
          <p className="m-0 max-w-3xl text-sm leading-relaxed text-muted-foreground">
            冷润矿物灰保持沉静底色；下方 6 套 2026 一线旗舰候选主题色均通过明暗双态 WCAG AA/AAA 对比度校验。点击任意卡片即可全站实时热切。
          </p>
        </header>

        {/* 6-Theme Side-by-Side Live Comparison Board */}
        <section data-accent-comparison-board="" className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="m-0 text-lg font-semibold tracking-tight text-foreground">
              同机位 6 色实战对比展板
            </h2>
            <span className="text-xs text-muted-foreground">
              每张展板独立预览：按钮 · 开关 · 侧栏激活态 · 对话气泡 · Today 标题 · 确认卡
            </span>
          </div>

          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {SILAN_ACCENT_PRESETS.map((preset) => {
              const selected = accent === preset.id;
              return (
                <article
                  key={preset.id}
                  data-accent={preset.id}
                  data-selected={selected ? "true" : "false"}
                  className={`flex flex-col justify-between gap-4 rounded-2xl border bg-card p-5 transition-all ${
                    selected
                      ? "border-brand-border ring-2 ring-brand/25 shadow-sm"
                      : "border-border shadow-xs/5 hover:border-input"
                  }`}
                >
                  {/* Top identity row */}
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-2.5">
                      <span
                        className="size-7 shrink-0 rounded-full bg-brand shadow-xs"
                        aria-hidden="true"
                      />
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="text-sm font-semibold text-foreground">
                            {preset.name}
                          </span>
                          {selected ? (
                            <Badge variant="soft" tone="accent" size="sm">
                              当前生效
                            </Badge>
                          ) : null}
                        </div>
                        <div className="text-[11px] text-muted-foreground">{preset.benchmark}</div>
                      </div>
                    </div>
                    <Button
                      size="sm"
                      variant={selected ? "accent" : "secondary"}
                      onClick={() => onAccentChange(preset.id)}
                    >
                      {selected ? "已应用" : "应用"}
                    </Button>
                  </div>

                  {/* Mini Real-World Component Composition */}
                  <div className="flex flex-col gap-3 rounded-xl bg-surface-app/75 p-3.5">
                    {/* Craft Today heading + Active pill */}
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-base font-semibold tracking-tight text-brand-text">
                        Today · 12 月 26 日
                      </span>
                      <Badge variant="soft" tone="accent" size="sm">
                        3 项待办
                      </Badge>
                    </div>

                    {/* Active Sidebar Item pill + Primary Accent Button + Switch */}
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 rounded-lg bg-brand-soft px-2.5 py-1 text-xs font-medium text-brand-text">
                        <Icon name="home" size="xs" />
                        <span>今日工作台</span>
                      </span>
                      <div className="flex items-center gap-2.5">
                        <Switch size="sm" defaultChecked aria-label={`${preset.name} 开关示例`} />
                        <Button size="sm" variant="accent">
                          主操作
                        </Button>
                      </div>
                    </div>

                    {/* User AI Message Bubble */}
                    <div className="flex justify-end">
                      <div className="rounded-xl bg-surface-bubble px-3 py-1.5 text-xs text-foreground">
                        整理本周公开课摘录并生成复习清单
                      </div>
                    </div>

                    {/* Compact Approval Strip */}
                    <div className="flex items-center justify-between gap-2 rounded-lg bg-background px-2.5 py-1.5 text-[11px]">
                      <span className="truncate text-muted-foreground">授权至今日 23:59</span>
                      <span className="shrink-0 font-medium text-brand-text">确认授权 →</span>
                    </div>
                  </div>

                  {/* Hex & contrast footer */}
                  <div className="flex flex-col gap-1">
                    <div className="flex items-center justify-between gap-2 whitespace-nowrap font-mono text-[10.5px] tabular-nums text-muted-foreground">
                      <span>
                        亮 {preset.lightHex} · {preset.lightContrast}
                      </span>
                      <span>
                        暗 {preset.darkHex} · {preset.darkContrast}
                      </span>
                    </div>
                    <p className="m-0 text-xs text-muted-foreground">{preset.summary}</p>
                  </div>
                </article>
              );
            })}
          </div>
        </section>

        <SwatchGrid
          title="冷润矿物中性色阶（0 – 11）"
          subtitle="从纯白纸面到深炭主墨色的 12 级平滑灰度，明暗双态自动镜像。"
          items={NEUTRAL_RAMP}
        />

        <SwatchGrid
          title="核心表面与容器层次"
          subtitle="外围冷灰底面、中央纯白画布、柔底嵌入卡片与动态主题气泡表面。"
          items={SURFACE_TOKENS}
        />

        <SwatchGrid
          title="动态主题色与功能语义色"
          subtitle="上方切换任意候选主题色时，前四枚主题色槽位会即时联动更新。"
          items={SEMANTIC_TOKENS}
        />
      </div>
    );
  }

  if (route === "foundation-typography") {
    return (
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-10 px-8 py-10">
        <header className="flex flex-col gap-2">
          <span className="text-xs font-medium text-brand-text">视觉基础 · 排印系统</span>
          <h1 className="m-0 text-3xl font-semibold tracking-tight text-foreground">字体与排印标尺</h1>
          <p className="m-0 max-w-2xl text-sm leading-relaxed text-muted-foreground">
            内置开源 Inter Variable 与 JetBrains Mono Variable，中文自然衔接苹方与思源黑体，数字列表统一采用等宽对齐。
          </p>
        </header>

        <div className="grid gap-4 md:grid-cols-2">
          <div className="rounded-2xl border border-border bg-card p-6 shadow-xs/5">
            <div className="text-xs font-medium text-muted-foreground">正文与标题字体栈</div>
            <div className="mt-3 text-3xl font-semibold tracking-tight text-foreground">
              Aa 永和九年 · Silan 2026
            </div>
            <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
              Inter Variable + PingFang SC / Noto Sans CJK SC · 字重收敛于 400 / 500 / 600 / 700
            </p>
          </div>
          <div className="rounded-2xl border border-border bg-card p-6 shadow-xs/5">
            <div className="text-xs font-medium text-muted-foreground">等宽代码与金额对齐</div>
            <div className="mt-3 font-mono text-2xl font-medium tabular-nums text-foreground">
              ¥18,420.50 · 07:15:00
            </div>
            <p className="mt-2 font-mono text-xs text-muted-foreground">
              JetBrains Mono Variable · tabular-nums lining-nums
            </p>
          </div>
        </div>

        <div className="divide-y divide-border rounded-2xl border border-border bg-card shadow-xs/5">
          {TYPE_SCALE.map((row) => (
            <div key={row.token} className="grid items-baseline gap-4 px-6 py-4 md:grid-cols-[180px_120px_1fr]">
              <div className="flex flex-col gap-0.5">
                <span className="text-sm font-medium text-foreground">{row.name}</span>
                <code className="font-mono text-[11px] text-muted-foreground">{row.token}</code>
              </div>
              <div className="font-mono text-xs tabular-nums text-muted-foreground">
                {row.sizePx} · {row.weight}
              </div>
              <div
                className="text-foreground"
                style={{
                  fontSize: `var(${row.token})`,
                  fontWeight: Number(row.weight),
                }}
              >
                {row.sample}
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (route === "foundation-elevation") {
    return (
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-12 px-8 py-10">
        <header className="flex flex-col gap-2">
          <span className="text-xs font-medium text-brand-text">视觉基础 · 几何与材质</span>
          <h1 className="m-0 text-3xl font-semibold tracking-tight text-foreground">圆角、层次与高光</h1>
          <p className="m-0 max-w-2xl text-sm leading-relaxed text-muted-foreground">
            坚持纯实体表面与同心圆角阶梯。亮态以发丝边框与柔扩散阴影区分层次，暗态叠加 0.5px 顶高光勾勒精致边缘。
          </p>
        </header>

        <section className="flex flex-col gap-4">
          <h2 className="m-0 text-lg font-semibold text-foreground">同心圆角阶梯</h2>
          <div className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-4">
            {RADIUS_SCALE.map((r) => (
              <div key={r.token} className="flex items-center gap-3.5 rounded-xl border border-border bg-card p-4 shadow-xs/5">
                <div className={`size-11 shrink-0 border border-input bg-muted ${r.cls}`} />
                <div className="min-w-0">
                  <div className="text-sm font-medium text-foreground">{r.label}</div>
                  <div className="font-mono text-xs text-muted-foreground">{r.px}</div>
                </div>
              </div>
            ))}
          </div>
        </section>

        <section className="flex flex-col gap-4">
          <h2 className="m-0 text-lg font-semibold text-foreground">四级实体层次与暗态顶高光</h2>
          <div className="grid gap-5 rounded-2xl bg-surface-app p-7 md:grid-cols-4">
            {[
              {
                name: "层级 0 · 平面画布",
                surface: "bg-background shadow-none",
                desc: "长文阅读与编辑底纸，零阴影与零高光",
              },
              {
                name: "层级 1 · 轻卡片",
                surface: "bg-card shadow-sm",
                desc: "条目卡片与次要控件，发丝边与轻微浮起",
              },
              {
                name: "层级 2 · 悬浮菜单",
                surface: "bg-card shadow-md",
                desc: "Popover、下拉与气泡条，清晰实体投影",
              },
              {
                name: "层级 3 · 模态浮层",
                surface: "bg-card shadow-lg",
                desc: "Dialog、命令面板与助手，最高层级与暗态顶高光",
              },
            ].map((lvl) => (
              <div
                key={lvl.name}
                className={`relative flex flex-col gap-2 rounded-2xl p-5 ${lvl.surface}`}
              >
                <span className="text-sm font-semibold text-foreground">{lvl.name}</span>
                <span className="text-xs leading-relaxed text-muted-foreground">{lvl.desc}</span>
              </div>
            ))}
          </div>
        </section>
      </div>
    );
  }

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-10 px-8 py-10">
      <header className="flex flex-col gap-2">
        <span className="text-xs font-medium text-brand-text">视觉基础 · 动效节奏</span>
        <h1 className="m-0 text-3xl font-semibold tracking-tight text-foreground">克制动效</h1>
        <p className="m-0 max-w-2xl text-sm leading-relaxed text-muted-foreground">
          所有动效均为状态反馈服务，采用临界阻尼曲线，并在系统减弱动效模式下立即平滑降级。
        </p>
      </header>

      <div className="grid gap-6 md:grid-cols-2">
        <div className="flex flex-col justify-between gap-5 rounded-2xl border border-border bg-card p-6 shadow-xs/5">
          <div>
            <div className="text-xs font-medium text-muted-foreground">TextShimmer · 思考流光</div>
            <div className="mt-4 text-base font-medium">
              <TextShimmer>正在检索本地空间与历史笔记…</TextShimmer>
            </div>
          </div>
          <p className="m-0 text-xs text-muted-foreground">用于 AI 正在检索或生成时的柔和状态指示。</p>
        </div>

        <div className="flex flex-col justify-between gap-5 rounded-2xl border border-border bg-card p-6 shadow-xs/5">
          <div>
            <div className="text-xs font-medium text-muted-foreground">TextMorph · 字符级状态过渡</div>
            <div className="mt-4 text-xl font-semibold text-foreground">
              <TextMorph>{morphLabels[morphIndex]!}</TextMorph>
            </div>
          </div>
          <div>
            <Button size="sm" variant="secondary" onClick={() => setMorphIndex((i) => (i + 1) % morphLabels.length)}>
              切换下一状态
            </Button>
          </div>
        </div>

        <div className="flex flex-col gap-4 rounded-2xl border border-border bg-card p-6 shadow-xs/5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-muted-foreground">TransitionPanel · 面板切换</span>
            <SegmentedControl aria-label="面板切换" size="sm" value={panelTab} onValueChange={setPanelTab}>
              <SegmentedControl.Item value="0">摘要</SegmentedControl.Item>
              <SegmentedControl.Item value="1">来源</SegmentedControl.Item>
              <SegmentedControl.Item value="2">历史</SegmentedControl.Item>
            </SegmentedControl>
          </div>
          <TransitionPanel activeIndex={Number(panelTab)}>
            {[
              <p key="0" className="m-0 text-sm leading-relaxed text-foreground">
                本周 3 篇公开课摘录已整理完毕，并汇总出 5 条待复习要点。
              </p>,
              <p key="1" className="m-0 text-sm leading-relaxed text-foreground">
                引用自「设计心理学摘录.md」与「第 4 周学习复盘」。
              </p>,
              <p key="2" className="m-0 text-sm leading-relaxed text-foreground">
                最近一次人工修订于 10 分钟前，已生成可回滚快照。
              </p>,
            ]}
          </TransitionPanel>
        </div>

        <div className="flex flex-col justify-between gap-4 rounded-2xl border border-border bg-card p-6 shadow-xs/5">
          <div className="text-xs font-medium text-muted-foreground">MorphSurface · 胶囊变形浮层</div>
          <div className="flex min-h-24 items-center justify-center">
            <MorphSurface
              triggerLabel="快速记一笔"
              title="随时记录灵感"
              onSubmit={(val) => setCapturedNote(val)}
            />
          </div>
          <p className="m-0 text-xs text-muted-foreground">
            {capturedNote ? `刚刚记录：${capturedNote}` : "点击胶囊原地平滑展开输入面板，Esc 随时收起。"}
          </p>
        </div>
      </div>
    </div>
  );
}
