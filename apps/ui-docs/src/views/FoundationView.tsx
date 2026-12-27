import {
  Badge,
  Button,
  Checkbox,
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
  { label: "雕塑纯白纸面 0", token: "--color-neutral-0", lightHex: "#FFFFFF", darkHex: "#0B0C0F" },
  { label: "象牙微暖底 1", token: "--color-neutral-1", lightHex: "#FAF9F6", darkHex: "#111318" },
  { label: "内敛珠光槽 2", token: "--color-neutral-2", lightHex: "#ECEAE4", darkHex: "#171A22" },
  { label: "柔和填充 3", token: "--color-neutral-3", lightHex: "#E4E1D9", darkHex: "#1E222D" },
  { label: "暖灰轨道 4", token: "--color-neutral-4", lightHex: "#D8D4CA", darkHex: "#2A303F" },
  { label: "细微描边 5", token: "--color-neutral-5", lightHex: "#C5C0B5", darkHex: "#3A4154" },
  { label: "弱禁用灰 6", token: "--color-neutral-6", lightHex: "#9F9A8F", darkHex: "#545D73" },
  { label: "边界辅助灰 7", token: "--color-neutral-7", lightHex: "#7A766C", darkHex: "#768096" },
  { label: "辅助文本 8", token: "--color-neutral-8", lightHex: "#5E5B54", darkHex: "#949CAB", contrast: "AA 6.3:1" },
  { label: "次级正文 9", token: "--color-neutral-9", lightHex: "#4A4740", darkHex: "#B8BFCC", contrast: "AAA 8.6:1" },
  { label: "深暖炭墨 10", token: "--color-neutral-10", lightHex: "#292723", darkHex: "#E4E7EE", contrast: "AAA 14.5:1" },
  { label: "主阅读墨色 11", token: "--color-neutral-11", lightHex: "#181714", darkHex: "#F3F4F6", contrast: "AAA 17.6:1" },
];

const SURFACE_TOKENS: readonly ColorSwatch[] = [
  { label: "温润珠光工作底面", token: "--color-bg-app", lightHex: "#F6F5F2", darkHex: "#0B0C0F" },
  { label: "主画布底面", token: "--color-bg-canvas", lightHex: "#F6F5F2", darkHex: "#0B0C0F" },
  { label: "雕塑实色阅读纸面", token: "--color-bg-paper", lightHex: "#FFFFFF", darkHex: "#14171D" },
  { label: "柔雾次级表面", token: "--color-bg-subtle", lightHex: "#F1EFEA", darkHex: "#191D26" },
  { label: "用户对话浮起气泡", token: "--color-bg-user-bubble", lightHex: "#FFFFFF", darkHex: "#191D26" },
  { label: "主操作勿忘我钴蓝", token: "--color-control-primary-bg", lightHex: "#1D63ED", darkHex: "#2563EB", contrast: "AA 5.2:1" },
];

const SEMANTIC_TOKENS: readonly ColorSwatch[] = [
  { label: "当前微点缀实底", token: "--color-accent-solid", lightHex: "动态", darkHex: "动态", contrast: "WCAG AA+" },
  { label: "微点缀悬停", token: "--color-accent-solid-hover", lightHex: "动态", darkHex: "动态" },
  { label: "微点缀链接文字", token: "--color-accent-text", lightHex: "动态", darkHex: "动态", contrast: "WCAG AA+" },
  { label: "微点缀轻柔底", token: "--color-accent-soft", lightHex: "动态", darkHex: "动态" },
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
        <h2 className="m-0 text-base font-semibold tracking-tight text-foreground">{title}</h2>
        <p className="m-0 text-sm text-muted-foreground">{subtitle}</p>
      </div>

      <div className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
        {items.map((item) => (
          <div
            key={item.token}
            className="flex flex-col overflow-hidden rounded-xl border border-border bg-card"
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
              <code className="break-all font-mono text-xs text-foreground">{item.token}</code>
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
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-12 px-6 py-9 sm:px-10">
        <header className="flex flex-col gap-2">
          <div className="text-xs text-muted-foreground">视觉基础 / 色彩与焦点色</div>
          <h1 className="m-0 text-2xl font-semibold tracking-[-0.02em] text-foreground sm:text-[28px]">
            温润珠光与火山黑曜 · 7 套焦点色实验室
          </h1>
          <p className="m-0 max-w-3xl text-sm leading-relaxed text-muted-foreground">
            画布与纸面保持温润珠光（#F6F5F2 / #FFFFFF）与火山黑曜（#0B0C0F / #14171D）实色层次；默认首选勿忘我宝石钴蓝（#1D63ED / #2563EB），并提供 7 套高对比焦点色即点即换。
          </p>
        </header>

        {/* 7-Accent Side-by-Side Surgical Comparison Board */}
        <section data-accent-comparison-board="" className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="m-0 text-base font-semibold tracking-tight text-foreground">
              同机位 7 套焦点色对比
            </h2>
            <span className="text-xs text-muted-foreground">
              中性底座固定不变，仅对比：开关 · 复选框 · 焦点环 · 链接 · 高权重确认钮
            </span>
          </div>

          <div className="grid gap-4 rounded-[18px] border border-border/55 bg-card-tray p-4 sm:p-5 md:grid-cols-2 xl:grid-cols-3">
            {SILAN_ACCENT_PRESETS.map((preset) => {
              const selected = accent === preset.id;
              return (
                <article
                  key={preset.id}
                  data-accent={preset.id}
                  data-selected={selected ? "true" : "false"}
                  className={`flex flex-col justify-between gap-4 rounded-[14px] border bg-card p-5 shadow-card transition-all ${
                    selected
                      ? "border-foreground/50 ring-1 ring-foreground/15"
                      : "border-border/80 hover:border-border-strong hover:shadow-card-lifted"
                  }`}
                >
                  {/* Top identity row */}
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-2.5">
                      <span
                        className="size-6 shrink-0 rounded-full border border-border/60 bg-brand"
                        aria-hidden="true"
                      />
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="text-sm font-semibold text-foreground">
                            {preset.name}
                          </span>
                          {selected ? (
                            <Badge variant="soft" tone="neutral" size="sm">
                              当前生效
                            </Badge>
                          ) : null}
                        </div>
                        <div className="text-[11px] text-muted-foreground">{preset.benchmark}</div>
                      </div>
                    </div>
                    <Button
                      size="sm"
                      variant={selected ? "primary" : "secondary"}
                      onClick={() => onAccentChange(preset.id)}
                    >
                      {selected ? "已应用" : "应用"}
                    </Button>
                  </div>

                  {/* Restrained 96% Neutral + <3% Surgical Accent Specimen */}
                  <div className="flex flex-col gap-3 rounded-lg border border-border/70 bg-surface-subtle/70 p-3.5">
                    {/* Neutral sidebar pill + surgical inline link */}
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 rounded-[7px] bg-fill-active px-2 py-1 text-xs font-medium text-foreground">
                        <Icon name="home" size="xs" />
                        <span>今日工作台</span>
                      </span>
                      <span className="truncate text-xs font-medium text-brand-text underline decoration-brand-border underline-offset-4">
                        京都行程草稿
                      </span>
                    </div>

                    {/* Surgical Switch + Checkbox + Focus Ring */}
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-3">
                        <Switch size="sm" defaultChecked aria-label={`${preset.name} 开关示例`} />
                        <Checkbox defaultChecked label="自动收回" />
                      </div>
                      <span className="rounded-md border border-brand-border bg-background px-2 py-0.5 text-[11px] font-medium text-foreground ring-2 ring-brand/30">
                        焦点环
                      </span>
                    </div>

                    {/* Neutral User Message Bubble (NEVER blue/purple) */}
                    <div className="flex justify-end">
                      <div className="rounded-xl bg-surface-bubble px-3 py-1.5 text-xs text-foreground">
                        整理本周公开课摘录并生成复习清单
                      </div>
                    </div>

                    {/* Standard Ink Primary vs Surgical Accent Confirm */}
                    <div className="flex items-center justify-between gap-2 border-t border-border/60 pt-2.5">
                      <span className="truncate text-[11px] text-muted-foreground">授权至今日 23:59</span>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <Button size="sm" variant="primary">
                          保存
                        </Button>
                        <Button size="sm" variant="accent">
                          确认授权
                        </Button>
                      </div>
                    </div>
                  </div>

                  {/* Hex & contrast footer */}
                  <div className="flex flex-col gap-1">
                    <div className="flex items-center justify-between gap-2 whitespace-nowrap font-mono text-[11px] tabular-nums text-muted-foreground">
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
          title="纯中性架构灰与碳黑石墨（0 – 11）"
          subtitle="彻底去除蓝青偏色的 12 级纯中性阶梯，亮态清透、暗态转为纯碳黑石墨。"
          items={NEUTRAL_RAMP}
        />

        <SwatchGrid
          title="核心表面与容器层次"
          subtitle="纯中性外围底面、白纸阅读画布、中性用户气泡与墨黑常规主操作按钮。"
          items={SURFACE_TOKENS}
        />

        <SwatchGrid
          title="动态微点缀色与功能语义色"
          subtitle="上方切换任意微点缀色时，前四枚点缀槽位即时联动，功能色保持稳定语义。"
          items={SEMANTIC_TOKENS}
        />
      </div>
    );
  }

  if (route === "foundation-typography") {
    return (
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-10 px-6 py-10 sm:px-10">
        <header className="flex flex-col gap-2">
          <div className="text-xs text-muted-foreground">视觉基础 / 排印系统</div>
          <h1 className="m-0 text-2xl font-semibold tracking-tight text-foreground sm:text-[28px]">
            字体与排印标尺
          </h1>
          <p className="m-0 max-w-2xl text-sm leading-relaxed text-muted-foreground">
            内置开源 Inter Variable 与 JetBrains Mono Variable，中文自然衔接苹方与思源黑体，全站字重严守 400 / 500 / 600 纪律。
          </p>
        </header>

        <div className="grid gap-4 md:grid-cols-2">
          <div className="rounded-xl border border-border bg-background p-6">
            <div className="text-xs font-medium text-muted-foreground">正文与标题字体栈</div>
            <div className="mt-3 text-3xl font-semibold tracking-tight text-foreground">
              Aa 永和九年 · Silan 2026
            </div>
            <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
              Inter Variable + PingFang SC / Noto Sans CJK SC · 字重收敛于 400 / 500 / 600
            </p>
          </div>
          <div className="rounded-xl border border-border bg-background p-6">
            <div className="text-xs font-medium text-muted-foreground">等宽代码与金额对齐</div>
            <div className="mt-3 font-mono text-2xl font-medium tabular-nums text-foreground">
              ¥18,420.50 · 07:15:00
            </div>
            <p className="mt-2 font-mono text-xs text-muted-foreground">
              JetBrains Mono Variable · tabular-nums lining-nums
            </p>
          </div>
        </div>

        <div className="divide-y divide-border rounded-xl border border-border bg-background">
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
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-10 px-6 py-10 sm:px-10">
        <header className="flex flex-col gap-2">
          <div className="text-xs text-muted-foreground">视觉基础 / 几何与材质</div>
          <h1 className="m-0 text-2xl font-semibold tracking-tight text-foreground sm:text-[28px]">
            圆角、层次与高光
          </h1>
          <p className="m-0 max-w-2xl text-sm leading-relaxed text-muted-foreground">
            坚持纯实体表面与克制圆角阶梯。亮态以极轻发丝边与贴地微影区分层次，暗态叠加 0.5px 顶高光勾勒物理切边。
          </p>
        </header>

        <section className="flex flex-col gap-4">
          <h2 className="m-0 text-base font-semibold text-foreground">同心圆角阶梯</h2>
          <div className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-4">
            {RADIUS_SCALE.map((r) => (
              <div key={r.token} className="flex items-center gap-3.5 rounded-xl border border-border bg-background p-4">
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
          <h2 className="m-0 text-base font-semibold text-foreground">四级实体层次与暗态顶高光</h2>
          <div className="grid gap-5 rounded-xl border border-border bg-surface-app p-7 md:grid-cols-4">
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
                className={`relative flex flex-col gap-2 rounded-xl p-5 ${lvl.surface}`}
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
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-10 px-6 py-10 sm:px-10">
      <header className="flex flex-col gap-2">
        <div className="text-xs text-muted-foreground">视觉基础 / 动效节奏</div>
        <h1 className="m-0 text-2xl font-semibold tracking-tight text-foreground sm:text-[28px]">
          克制动效
        </h1>
        <p className="m-0 max-w-2xl text-sm leading-relaxed text-muted-foreground">
          所有动效均为状态反馈服务，采用临界阻尼曲线，并在系统减弱动效模式下立即平滑降级。
        </p>
      </header>

      <div className="grid gap-5 md:grid-cols-2">
        <div className="flex flex-col justify-between gap-5 rounded-xl border border-border bg-background p-6">
          <div>
            <div className="text-xs font-medium text-muted-foreground">TextShimmer · 思考流光</div>
            <div className="mt-4 text-base font-medium">
              <TextShimmer>正在检索本地空间与历史笔记…</TextShimmer>
            </div>
          </div>
          <p className="m-0 text-xs text-muted-foreground">用于 AI 正在检索或生成时的柔和状态指示。</p>
        </div>

        <div className="flex flex-col justify-between gap-5 rounded-xl border border-border bg-background p-6">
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

        <div className="flex flex-col gap-4 rounded-xl border border-border bg-background p-6">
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

        <div className="flex flex-col justify-between gap-4 rounded-xl border border-border bg-background p-6">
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
