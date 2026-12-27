import {
  ApprovalCard,
  PromptBar,
  ThinkingLoader,
  Tool,
  type ApprovalDecisionState,
} from "@silan/ui/ai";
import { SilanLogo } from "@silan/ui/brand";
import {
  Button,
  ContentCard,
  FloatingFormatToolbar,
  Icon,
  IconButton,
  Kbd,
  MobileBottomThumbDock,
  SegmentedControl,
  Switch,
  toastManager,
} from "@silan/ui/components";
import { SILAN_ACCENT_PRESETS, type AccentPresetId } from "@silan/ui/foundation";
import { useState } from "react";
import type { StudioRouteId } from "../nav-catalog.ts";

interface OverviewViewProps {
  theme: "light" | "dark";
  accent: AccentPresetId;
  onAccentChange: (next: AccentPresetId) => void;
  onThemeToggle?: () => void;
  onNavigate: (route: StudioRouteId) => void;
  onOpenCommand: () => void;
}

const SHOWCASE_CARDS: ReadonlyArray<{
  id: StudioRouteId;
  code: string;
  title: string;
  refLabel: string;
  summary: string;
}> = [
  {
    id: "demo-g1-chat",
    code: "G1",
    title: "主对话与内嵌签收",
    refLabel: "静默协同对话",
    summary: "浮起用户气泡、无框单行工具轨迹、内嵌签收条、单行撤回回执与悬浮液态玻璃提问岛。",
  },
  {
    id: "demo-g2-living-doc",
    code: "G2",
    title: "活文档同屏共写与检查器",
    refLabel: "纸实而器透",
    summary: "满幅光雾封面、时间轴零偏移手改保留、纸内单行合并条、伴随共创流与按需液态玻璃检查器。",
  },
  {
    id: "demo-g3-docs-today",
    code: "G3",
    title: "全部文档水彩画廊与今日概览",
    refLabel: "文档与日程",
    summary: "4 套水彩与草木等高线无外框雕塑文档卡 + 今日柔雾日程与悬浮液态玻璃提问胶囊。",
  },
  {
    id: "demo-g4-canvas-settings",
    code: "G4",
    title: "空间画布与模型设置",
    refLabel: "画布与保险库",
    summary: "点阵画布活卡片（圆形锚点贝塞尔连线/预算测算器）与模型密钥保险库、纯行记忆设置。",
  },
  {
    id: "demo-g5-mobile-thumb",
    code: "G5",
    title: "折叠屏 700px / 手机 390px 底置拇指坞",
    refLabel: "移动拇指区",
    summary: "顶部仅留空间切换，底部双层液态玻璃拇指坞悬浮叠压在真实滚动文稿与对话上方。",
  },
];

interface BlueprintBoardProps {
  boardId: string;
  modeLabel: string;
  canvasTitle: string;
  canvasHex: string;
  paperHex: string;
  onNavigate: (route: StudioRouteId) => void;
}

function BlueprintFourColumnBoard({
  boardId,
  modeLabel,
  canvasTitle,
  canvasHex,
  paperHex,
  onNavigate,
}: BlueprintBoardProps) {
  const [segment, setSegment] = useState("note");
  const [syncEnabled, setSyncEnabled] = useState(true);
  const [thinkingDone, setThinkingDone] = useState(false);
  const [promptText, setPromptText] = useState("");
  const [slipState, setSlipState] = useState<ApprovalDecisionState>("pending");
  const [checkedRows, setCheckedRows] = useState<Record<string, boolean>>({
    r1: true,
    r2: false,
  });

  const toggleRow = (key: string) => {
    setCheckedRows((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  return (
    <section
      aria-label={`路线 A 组件总览板 · ${modeLabel}`}
      data-blueprint-board={boardId}
      className="flex flex-col gap-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
        <div className="flex items-center gap-2.5">
          <SilanLogo variant="cobalt" size={22} decorative />
          <span className="text-[15px] font-semibold tracking-[-0.02em] text-foreground">
            Silan 设计系统 — 珠光与液态玻璃总览
          </span>
        </div>
        <span className="font-mono text-xs tabular-nums text-muted-foreground">
          {modeLabel} · 画布 {canvasHex} · 实色纸面 {paperHex}
        </span>
      </div>

      {/* Four-Column Orthographic Grid */}
      <div className="grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-4">
        {/* Column 1: SURFACES & ELEVATION */}
        <div className="flex flex-col gap-3.5">
          <h2 className="m-0 text-xs font-semibold tracking-wider text-muted-foreground">
            01 · 表面与景深阶梯
          </h2>

          <div className="flex flex-col gap-1 rounded-2xl border border-border-strong/55 bg-background p-4">
            <span className="text-[13.5px] font-semibold text-foreground">{canvasTitle}</span>
            <span className="font-mono text-xs tabular-nums text-muted-foreground">
              {canvasHex} · 静谧低眩光工作底面
            </span>
          </div>

          <div className="relative">
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-3 top-2 h-8 rounded-full bg-brand/16"
            />
            <div
              aria-hidden="true"
              className="pointer-events-none absolute right-3 bottom-2 h-7 w-24 rounded-full bg-success/18"
            />
            <div className="silan-liquid-glass relative flex flex-col gap-1 rounded-2xl p-4">
              <span className="text-[13.5px] font-semibold text-foreground">
                悬浮控制层液态玻璃
              </span>
              <span className="text-xs text-muted-foreground">
                仅限悬浮侧栏与浮岛 · 轻盈透光内亮边
              </span>
            </div>
          </div>

          <div className="flex flex-col gap-1 rounded-2xl bg-card p-4 shadow-card">
            <span className="text-[13.5px] font-semibold text-foreground">雕塑实色阅读纸面</span>
            <span className="font-mono text-xs tabular-nums text-muted-foreground">
              {paperHex} · 纯实色漫射柔影
            </span>
          </div>
        </div>

        {/* Column 2: CORE CONTROLS */}
        <div className="flex flex-col gap-3.5">
          <h2 className="m-0 text-xs font-semibold tracking-wider text-muted-foreground">
            02 · 核心控件
          </h2>

          <div className="flex flex-col gap-3.5 rounded-2xl bg-card p-4 shadow-card">
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant="accent"
                onClick={() => toastManager.add({ title: "已允许本次操作", type: "info" })}
              >
                允许本次
              </Button>
              <Button size="sm" variant="secondary">
                跳过
              </Button>
              <Button size="sm" variant="ghost">
                忽略
              </Button>
            </div>

            <SegmentedControl
              fullWidth
              size="sm"
              aria-label={`${boardId} 视图切换`}
              value={segment}
              onValueChange={setSegment}
            >
              <SegmentedControl.Item value="note">文稿</SegmentedControl.Item>
              <SegmentedControl.Item value="chat">对话</SegmentedControl.Item>
              <SegmentedControl.Item value="docs">文档</SegmentedControl.Item>
            </SegmentedControl>

            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-t border-border pt-3">
              <Switch
                size="sm"
                checked={syncEnabled}
                onCheckedChange={setSyncEnabled}
                label="本机自动归档"
                className="shrink-0 whitespace-nowrap"
              />
              <span className="inline-flex shrink-0 items-center gap-2.5 whitespace-nowrap text-xs text-muted-foreground">
                <span className="inline-flex items-center gap-1">
                  <span className="size-1.5 rounded-full bg-brand" aria-hidden="true" />
                  <span>运行</span>
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="size-1.5 rounded-full bg-success" aria-hidden="true" />
                  <span>就绪</span>
                </span>
              </span>
            </div>
          </div>
        </div>

        {/* Column 3: AI & CO-WRITING PRIMITIVES */}
        <div className="flex flex-col gap-3.5">
          <h2 className="m-0 text-xs font-semibold tracking-wider text-muted-foreground">
            03 · AI 与人机共写原语
          </h2>

          <div className="flex flex-col gap-2 rounded-2xl bg-card p-4 shadow-card">
            <Tool
              toolPart={{
                type: "已核对 3 项营业时间",
                state: "output-available",
                durationLabel: "0.4s",
                input: { 地点: "岚山天龙寺 · 筛月料理" },
                output: { 周一开放: "08:30 – 17:00" },
              }}
            />
            <div className="flex items-center justify-between gap-2">
              <ThinkingLoader
                status={thinkingDone ? "settled" : "thinking"}
                elapsedSeconds={2}
              />
              <button
                type="button"
                onClick={() => setThinkingDone((v) => !v)}
                className="shrink-0 cursor-pointer whitespace-nowrap text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground"
              >
                {thinkingDone ? "演示思考态" : "演示完成态"}
              </button>
            </div>
          </div>

          <PromptBar
            variant="pill"
            value={promptText}
            onValueChange={setPromptText}
            onSubmit={({ value }) => {
              setPromptText("");
              toastManager.add({ title: "已发送提问", description: value, type: "info" });
            }}
          >
            <PromptBar.Input
              aria-label={`${boardId} 向 Silan 提问`}
              placeholder="向 Silan 提问..."
            />
            <div className="flex shrink-0 items-center gap-1">
              <IconButton size="sm" variant="ghost" shape="circle" aria-label="添加附件">
                <Icon name="paperclip" size="xs" />
              </IconButton>
              <PromptBar.SubmitOrStopButton sendLabel="发送提问" />
            </div>
          </PromptBar>

          <ApprovalCard
            variant="slip"
            fiberId={`bp-slip-${boardId}`}
            decisionState={slipState}
            horizon={{ kind: "once_this_turn" }}
            question="同步修改至本地目录"
            settledSummary="已保存 2 处修改至本地目录"
            onApprove={() => setSlipState("settled")}
            onReject={() => setSlipState("rejected")}
            onUndo={() => setSlipState("pending")}
          />
        </div>

        {/* Column 4: CONTENT CARDS & ROWS */}
        <div className="flex flex-col gap-3.5">
          <h2 className="m-0 text-xs font-semibold tracking-wider text-muted-foreground">
            04 · 文档封面卡与纯净行
          </h2>

          <ContentCard
            cover="sage-wash"
            coverHeightClassName="h-20"
            title="2026 年度创作意图"
            meta="今日更新 · 3 项"
            onClick={() => onNavigate("demo-g3-docs-today")}
          />

          <div className="flex flex-col divide-y divide-border rounded-2xl bg-card px-4 py-1.5 shadow-card">
            {[
              { id: "r1", label: "核对工作室冬季刊随笔" },
              { id: "r2", label: "清晨安静写作 45 分钟" },
            ].map((row) => {
              const done = Boolean(checkedRows[row.id]);
              return (
                <button
                  key={row.id}
                  type="button"
                  role="checkbox"
                  aria-checked={done}
                  onClick={() => toggleRow(row.id)}
                  className="flex min-h-10 w-full cursor-pointer items-center gap-2.5 py-2 text-left text-[13.5px] transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <span
                    aria-hidden="true"
                    className={`inline-flex size-4.5 shrink-0 items-center justify-center rounded-full border transition-colors ${
                      done
                        ? "border-brand bg-brand text-brand-foreground"
                        : "border-border-strong bg-transparent"
                    }`}
                  >
                    {done ? <Icon name="check" size="xs" /> : null}
                  </span>
                  <span className={done ? "text-muted-foreground line-through" : "text-foreground"}>
                    {row.label}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </section>
  );
}

export function OverviewView({
  theme,
  accent,
  onAccentChange,
  onThemeToggle,
  onNavigate,
  onOpenCommand,
}: OverviewViewProps) {
  const [boardLayout, setBoardLayout] = useState<"active" | "dual">("active");
  const [formatIds, setFormatIds] = useState<string[]>(["bold"]);
  const [mobileThumbTab, setMobileThumbTab] = useState("chat");

  const activePreset =
    SILAN_ACCENT_PRESETS.find((p) => p.id === accent) ?? SILAN_ACCENT_PRESETS[0]!;

  const toggleFormat = (id: string) => {
    setFormatIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-10 px-5 py-8 sm:px-8 sm:py-10">
      {/* Hero & Quick Action Header */}
      <header className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex items-center gap-2 text-xs font-medium text-muted-foreground">
            <span>路线 A · 珠光实色纸面与克制液态玻璃</span>
            <span>·</span>
            <span className="font-mono tabular-nums">
              焦点色 {activePreset.name}{" "}
              {theme === "dark" ? activePreset.darkHex : activePreset.lightHex}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <SegmentedControl
              size="sm"
              aria-label="总览板对照模式"
              value={boardLayout}
              onValueChange={(v) => setBoardLayout(v === "dual" ? "dual" : "active")}
            >
              <SegmentedControl.Item value="active">当前主题单态</SegmentedControl.Item>
              <SegmentedControl.Item value="dual">同屏浅/深双态</SegmentedControl.Item>
            </SegmentedControl>

            {onThemeToggle ? (
              <Button size="sm" variant="secondary" onClick={onThemeToggle}>
                {theme === "light" ? "切换火山黑曜暗态" : "切换温润珠光浅态"}
              </Button>
            ) : null}
          </div>
        </div>

        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="flex flex-col gap-1.5">
            <h1 className="m-0 text-[26px] font-semibold leading-tight tracking-[-0.02em] text-foreground sm:text-[28px]">
              珠光实色纸面，轻透液态玻璃浮岛。
            </h1>
            <p className="m-0 max-w-2xl text-[14.5px] leading-relaxed text-muted-foreground">
              阅读纸面、内容卡片与行内控件保持 100% 实色无灰框静面；通透液态玻璃严格限定于真正悬浮在内容上方的侧栏、划选气泡、提问岛与移动端底置拇指坞。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button variant="accent" onClick={() => onNavigate("demo-g2-living-doc")}>
              体验活文档共写
            </Button>
            <Button
              variant="secondary"
              leading={<Icon name="search" size="xs" />}
              trailing={<Kbd>⌘K</Kbd>}
              onClick={onOpenCommand}
            >
              全局命令面板
            </Button>
          </div>
        </div>
      </header>

      {/* Four-Column Blueprint Stage (Single Active Theme OR Stacked Light + Dark Orthographic Board) */}
      {boardLayout === "dual" ? (
        <div className="flex flex-col gap-7">
          <div
            data-theme="light"
            data-accent={accent}
            className="rounded-3xl bg-background p-4 text-foreground shadow-card sm:p-5"
          >
            <BlueprintFourColumnBoard
              boardId="light"
              modeLabel="浅色温润珠光"
              canvasTitle="温润珠光基底画布"
              canvasHex="#F6F5F2"
              paperHex="#FFFFFF"
              onNavigate={onNavigate}
            />
          </div>

          <div
            data-theme="dark"
            data-accent={accent}
            className="rounded-3xl bg-background p-4 text-foreground shadow-card sm:p-5"
          >
            <BlueprintFourColumnBoard
              boardId="dark"
              modeLabel="暗夜火山黑曜"
              canvasTitle="火山黑曜基底画布"
              canvasHex="#0B0C0F"
              paperHex="#14171D"
              onNavigate={onNavigate}
            />
          </div>
        </div>
      ) : (
        <BlueprintFourColumnBoard
          boardId="current"
          modeLabel={theme === "dark" ? "暗夜火山黑曜" : "浅色温润珠光"}
          canvasTitle={theme === "dark" ? "火山黑曜基底画布" : "温润珠光基底画布"}
          canvasHex={theme === "dark" ? "#0B0C0F" : "#F6F5F2"}
          paperHex={theme === "dark" ? "#14171D" : "#FFFFFF"}
          onNavigate={onNavigate}
        />
      )}

      {/* Apple HIG "Solid Paper Beneath Translucent Floating Chrome" Live Stage */}
      <section
        aria-label="纸实而器透光学透射实景与底置拇指坞预览"
        data-liquid-glass-refraction-stage=""
        className="relative overflow-hidden rounded-3xl bg-card p-6 shadow-card sm:p-7"
      >
        {/* Miniature Watercolor Header Wash Dissolving Into Solid Paper */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-28 silan-cover-sage"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-12 h-20 bg-gradient-to-b from-transparent to-card"
        />

        <div className="relative grid grid-cols-1 items-end gap-6 lg:grid-cols-[1.15fr_0.85fr]">
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-1">
              <span className="text-xs font-semibold tracking-wider text-muted-foreground">
                纸实而器透 · 真实文稿背底光学透射
              </span>
              <h2 className="m-0 text-xl font-semibold tracking-[-0.02em] text-foreground">
                悬浮浮岛通透轻盈，正文纸面沉静实色
              </h2>
              <p className="m-0 text-[14px] leading-relaxed text-muted-foreground">
                07:30 岚山竹林晨雾慢行 — 清晨穿过野宫神社与竹林小径，11:30 沿哲学之道拜访手作陶器铺。下方悬浮格式浮条与右侧移动端拇指坞直接叠压在实色正文与水彩画卷之上。
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <FloatingFormatToolbar
                activeIds={formatIds}
                onAction={toggleFormat}
                onAskSilan={() => onNavigate("demo-g2-living-doc")}
              />

              <button
                type="button"
                onClick={() =>
                  onAccentChange(accent === "pearl-cobalt" ? "obsidian-ink" : "pearl-cobalt")
                }
                className="silan-liquid-glass-pill inline-flex h-9 cursor-pointer items-center gap-2 rounded-full px-3.5 text-xs font-medium text-foreground transition-transform active:scale-98"
              >
                <span className="size-2 rounded-full bg-brand" aria-hidden="true" />
                <span>切换焦点色（当前：{activePreset.name}）</span>
              </button>
            </div>
          </div>

          {/* Mobile Bottom Thumb Dock Floating Over Real Underlying Itinerary Text */}
          <div className="relative flex flex-col gap-2 pt-2">
            <div className="flex items-center justify-between px-2 text-xs text-muted-foreground">
              <span>移动端底置双层液态玻璃拇指坞</span>
              <button
                type="button"
                onClick={() => onNavigate("demo-g5-mobile-thumb")}
                className="cursor-pointer font-medium text-brand-text underline underline-offset-4 hover:opacity-85"
              >
                打开 700px / 390px 沙盒 →
              </button>
            </div>

            <div className="relative pt-8">
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-3 top-0.5 flex flex-col gap-2 text-xs leading-relaxed text-muted-foreground/85"
              >
                <div className="flex items-center justify-between font-mono tabular-nums">
                  <span>11:30 哲学之道红叶漫步 · 手改已保留</span>
                  <span className="text-brand-text">免费</span>
                </div>
                <div className="h-16 rounded-xl silan-cover-warm" />
              </div>

              <MobileBottomThumbDock
                activeTab={mobileThumbTab}
                onTabChange={setMobileThumbTab}
                onPromptSubmit={(val) =>
                  toastManager.add({ title: "拇指坞提问已发送", description: val, type: "info" })
                }
                onSettingsClick={() => onNavigate("demo-g4-canvas-settings")}
                className="relative z-10 px-0 pb-0"
              />
            </div>
          </div>
        </div>
      </section>

      {/* G1–G5 Page-Group Showcases Directory */}
      <section aria-label="G1 至 G5 产品样板间" className="flex flex-col gap-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="m-0 text-lg font-semibold tracking-[-0.02em] text-foreground">
            产品分组样板间（G1 – G5）
          </h2>
          <span className="text-xs text-muted-foreground">零生硬灰框 · 零嵌套卡套卡</span>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {SHOWCASE_CARDS.map((card) => (
            <button
              key={card.id}
              type="button"
              onClick={() => onNavigate(card.id)}
              className="group flex cursor-pointer flex-col justify-between gap-3 rounded-2xl bg-card p-5 text-left shadow-card transition-[transform,box-shadow] duration-200 hover:-translate-y-0.5 hover:shadow-card-lifted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="rounded-md bg-brand-soft px-2 py-0.5 font-mono text-xs font-semibold tabular-nums text-brand-text">
                    {card.code}
                  </span>
                  <span className="text-xs text-muted-foreground">{card.refLabel}</span>
                </div>
                <h3 className="m-0 pt-1 text-[15.5px] font-semibold text-foreground group-hover:text-brand-text">
                  {card.title}
                </h3>
                <p className="m-0 text-[13px] leading-relaxed text-muted-foreground">
                  {card.summary}
                </p>
              </div>
              <span className="inline-flex items-center gap-1 text-xs font-medium text-brand-text">
                <span>进入样板间</span>
                <Icon name="arrow-right" size="xs" />
              </span>
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}
