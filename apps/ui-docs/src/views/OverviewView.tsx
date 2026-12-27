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
    refLabel: "ChatGPT / Codex × B1",
    summary: "浮起用户气泡、无框工具轨迹、内嵌签收条、单行撤回回执与磨砂输入胶囊。",
  },
  {
    id: "demo-g2-living-doc",
    code: "G2",
    title: "活文档共写与轻透检查器",
    refLabel: "Craft / Notion × A1 · C3 · B4",
    summary: "实色阅读纸面、划选气泡条、手改保留块、双选合并条、决策队列与浮岛检查器。",
  },
  {
    id: "demo-g3-docs-today",
    code: "G3",
    title: "全部文档水彩画廊与今日概览",
    refLabel: "Craft / Things 3 × A3 · C1",
    summary: "4 套内置水彩与等高线无外框雕塑文档卡 + 今日圆框待办与提问胶囊。",
  },
  {
    id: "demo-g4-canvas-settings",
    code: "G4",
    title: "无边画布 & 模型密钥/纯行记忆",
    refLabel: "Apple / Linear × B3 · B2 · C2",
    summary: "点阵画布活卡片（预算测算器/茶室清单）与极简模型密钥卡、零徽章纯行记忆。",
  },
  {
    id: "demo-g5-mobile-thumb",
    code: "G5",
    title: "折叠屏 700px / 手机 390px 底置拇指坞",
    refLabel: "移动端底置横栏 × C6",
    summary: "顶部仅留空间切换，底部双层磨砂拇指横栏现场切换「文稿 / 对话 / 文档 / 今日」。",
  },
];

interface BlueprintBoardProps {
  boardId: string;
  modeLabel: string;
  canvasHex: string;
  paperHex: string;
  onNavigate: (route: StudioRouteId) => void;
}

function BlueprintFourColumnBoard({
  boardId,
  modeLabel,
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
      className="flex flex-col gap-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/75 pb-3">
        <div className="flex items-center gap-2.5">
          <SilanLogo variant="cobalt" size={22} decorative />
          <span className="text-[15px] font-semibold tracking-tight text-foreground">
            Silan 设计系统 — Studio Blueprint
          </span>
        </div>
        <span className="font-mono text-xs tabular-nums text-muted-foreground">
          {modeLabel} · 画布 {canvasHex} · 实色纸面 {paperHex}
        </span>
      </div>

      {/* 1:1 B6 Four-Column Orthographic Grid (frameless columns directly on warm pearl / obsidian canvas) */}
      <div className="grid grid-cols-1 gap-6 md:grid-cols-2 xl:grid-cols-4">
        {/* Column 1: SURFACES & ELEVATION */}
        <div className="flex flex-col gap-3.5">
          <h2 className="m-0 text-xs font-semibold tracking-wider text-muted-foreground">
            01 · 表面与景深阶梯
          </h2>

          <div className="flex flex-col gap-1 rounded-2xl border border-border bg-background p-4">
            <span className="text-[13.5px] font-semibold text-foreground">温润珠光基底画布</span>
            <span className="font-mono text-xs tabular-nums text-muted-foreground">
              {canvasHex} · 静谧低眩光工作底面
            </span>
          </div>

          <div className="relative">
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-3 top-2 h-8 rounded-full bg-brand/15"
            />
            <div
              aria-hidden="true"
              className="pointer-events-none absolute right-4 bottom-2 h-7 w-24 rounded-full bg-success/16"
            />
            <div className="silan-liquid-glass relative flex flex-col gap-1 rounded-2xl p-4">
              <span className="text-[13.5px] font-semibold text-foreground">
                控制层克制磨砂玻璃
              </span>
              <span className="text-xs text-muted-foreground">
                仅限悬浮侧栏与胶囊 · 微发丝边透射
              </span>
            </div>
          </div>

          <div className="flex flex-col gap-1 rounded-2xl border border-border bg-card p-4 shadow-card">
            <span className="text-[13.5px] font-semibold text-foreground">雕塑实色阅读纸面</span>
            <span className="font-mono text-xs tabular-nums text-muted-foreground">
              {paperHex} · 100% 实色 · 物理漫射柔影
            </span>
          </div>
        </div>

        {/* Column 2: CORE CONTROLS */}
        <div className="flex flex-col gap-3.5">
          <h2 className="m-0 text-xs font-semibold tracking-wider text-muted-foreground">
            02 · 核心控件
          </h2>

          <div className="flex flex-col gap-3.5 rounded-2xl border border-border bg-card p-4 shadow-card">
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

            <div className="flex items-center justify-between gap-3 border-t border-border/65 pt-3">
              <Switch
                size="sm"
                checked={syncEnabled}
                onCheckedChange={setSyncEnabled}
                label="本机自动归档"
              />
              <span className="inline-flex items-center gap-2 text-xs text-muted-foreground">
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

          <div className="flex flex-col gap-2 rounded-2xl border border-border bg-card p-4 shadow-card">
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
                className="cursor-pointer text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground"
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
            title="2026 年度意图"
            meta="今日更新 · 3 项"
            onClick={() => onNavigate("demo-g3-docs-today")}
          />

          <div className="flex flex-col divide-y divide-border/65 rounded-2xl border border-border bg-card px-4 py-1.5 shadow-card">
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
            <span>路线 A · 珠光磨砂风（Warm Pearl &amp; Volcanic Obsidian）</span>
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
              <SegmentedControl.Item value="dual">同屏浅/深双态 (B6)</SegmentedControl.Item>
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
              珠光实色纸面，轻透悬浮控制层。
            </h1>
            <p className="m-0 max-w-2xl text-[14.5px] leading-relaxed text-muted-foreground">
              内容纸面与对话正文保持 100% 实色静面；磨砂透射严格限定于悬浮侧栏、分段胶囊、浮动输入条与移动端底置拇指坞。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button variant="accent" onClick={() => onNavigate("demo-g1-chat")}>
              进入 G1–G5 样板间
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

      {/* B6 Four-Column Blueprint Stage (Single Active Theme OR Stacked Light + Dark Orthographic Board) */}
      {boardLayout === "dual" ? (
        <div className="flex flex-col gap-8">
          <div
            data-theme="light"
            data-accent={accent}
            className="rounded-3xl border border-border bg-background p-6 text-foreground"
          >
            <BlueprintFourColumnBoard
              boardId="light"
              modeLabel="浅色温润珠光"
              canvasHex="#F6F5F2"
              paperHex="#FFFFFF"
              onNavigate={onNavigate}
            />
          </div>

          <div
            data-theme="dark"
            data-accent={accent}
            className="rounded-3xl border border-border bg-background p-6 text-foreground"
          >
            <BlueprintFourColumnBoard
              boardId="dark"
              modeLabel="暗夜火山黑曜"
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
          canvasHex={theme === "dark" ? "#0B0C0F" : "#F6F5F2"}
          paperHex={theme === "dark" ? "#14171D" : "#FFFFFF"}
          onNavigate={onNavigate}
        />
      )}

      {/* Control-Layer Restrained Apple HIG Frosted Backdrop Translucency & C6 Mobile Thumb Dock Stage */}
      <section
        aria-label="控制层磨砂透射实景与移动端底置拇指坞预览"
        data-liquid-glass-refraction-stage=""
        className="relative overflow-hidden rounded-3xl border border-border p-6 sm:p-7 silan-cover-warm"
      >
        {/* Subtle underlying watercolor bands so real backdrop-filter translucency speaks quietly */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 left-1/4 w-48 rounded-full bg-brand/12"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute right-10 bottom-4 size-40 rounded-full bg-success/14"
        />

        <div className="relative grid grid-cols-1 items-center gap-6 lg:grid-cols-[1.15fr_0.85fr]">
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-1">
              <span className="text-xs font-semibold tracking-wider text-muted-foreground">
                控制层克制磨砂透射实景 · APPLE HIG DISCIPLINE
              </span>
              <h2 className="m-0 text-xl font-semibold tracking-tight text-foreground">
                靠真实背底柔色透射，不画刺白高光银圈
              </h2>
              <p className="m-0 text-[13.5px] leading-relaxed text-muted-foreground">
                划选格式气泡、悬浮分段器与移动端底置拇指坞均走语义级{" "}
                <code className="rounded bg-background/80 px-1.5 py-0.5 font-mono text-xs text-foreground">
                  .silan-liquid-glass-pill
                </code>
                ，在{" "}
                <code className="rounded bg-background/80 px-1.5 py-0.5 font-mono text-xs text-foreground">
                  prefers-reduced-transparency
                </code>{" "}
                下自动回退为高对比不透明实面。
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
                onClick={() => onAccentChange(accent === "pearl-cobalt" ? "obsidian-ink" : "pearl-cobalt")}
                className="silan-liquid-glass-pill inline-flex h-9 cursor-pointer items-center gap-2 rounded-full px-3.5 text-xs font-medium text-foreground transition-transform active:scale-98"
              >
                <span className="size-2 rounded-full bg-brand" aria-hidden="true" />
                <span>
                  切换焦点色（当前：{activePreset.name}）
                </span>
              </button>
            </div>
          </div>

          {/* C6 Mobile Bottom Thumb Dock Live Preview */}
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between px-2 text-xs text-muted-foreground">
              <span>C6 · 移动端底置双层拇指坞（点击现场切换）</span>
              <button
                type="button"
                onClick={() => onNavigate("demo-g5-mobile-thumb")}
                className="cursor-pointer font-medium text-brand-text underline underline-offset-4 hover:opacity-85"
              >
                打开 700px / 390px 沙盒 →
              </button>
            </div>
            <MobileBottomThumbDock
              activeTab={mobileThumbTab}
              onTabChange={setMobileThumbTab}
              onPromptSubmit={(val) =>
                toastManager.add({ title: "拇指坞提问已发送", description: val, type: "info" })
              }
              onSettingsClick={() => onNavigate("demo-g4-canvas-settings")}
              className="px-0 pb-0"
            />
          </div>
        </div>
      </section>

      {/* G1–G5 1:1 Page-Group Showcases Directory */}
      <section aria-label="G1 至 G5 页面分组 1:1 样板间" className="flex flex-col gap-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="m-0 text-lg font-semibold tracking-tight text-foreground">
            页面分组 1:1 复刻样板间（G1 – G5）
          </h2>
          <span className="text-xs text-muted-foreground">零工程黑话 · 零嵌套卡套卡</span>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {SHOWCASE_CARDS.map((card) => (
            <button
              key={card.id}
              type="button"
              onClick={() => onNavigate(card.id)}
              className="group flex cursor-pointer flex-col justify-between gap-3 rounded-2xl border border-border bg-card p-5 text-left shadow-card transition-[transform,box-shadow,border-color] duration-200 hover:-translate-y-0.5 hover:border-border-strong hover:shadow-card-lifted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="rounded-md bg-brand-soft px-2 py-0.5 font-mono text-xs font-semibold text-brand-text">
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
