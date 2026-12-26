import {
  ChainOfThought,
  ChainOfThoughtContent,
  ChainOfThoughtItem,
  ChainOfThoughtStep,
  ChainOfThoughtTrigger,
  Composer,
  ComposerActions,
  ComposerInput,
  ComposerSubmit,
  ContextWindowRing,
  Markdown,
  getComposerText,
  type ComposerValue,
} from "@silan/ui/ai";
import {
  Badge,
  Button,
  Editor,
  EditorBubbleMenu,
  EditorContent,
  EditorMark,
  EditorSlashMenu,
  EditorToolbarSeparator,
  Icon,
  IconButton,
  SegmentedControl,
  Switch,
  toastManager,
} from "@silan/ui/components";
import { SILAN_ACCENT_PRESETS, type AccentPresetId } from "@silan/ui/foundation";
import { useState } from "react";
import { SILAN_EDITOR_LABELS } from "../editor-labels.ts";
import type { StudioRouteId } from "../nav-catalog.ts";

interface OverviewViewProps {
  theme: "light" | "dark";
  accent: AccentPresetId;
  onAccentChange: (next: AccentPresetId) => void;
  onNavigate: (route: StudioRouteId) => void;
  onOpenCommand: () => void;
}

const OVERVIEW_MD = `已汇总 **京都秋季 5 日行程草稿**，按顺路度优先串联岚山清晨步行与东山慢逛，预算控制在 **¥8,600** 以内。`;

const CRAFT_SAMPLE_MD = `# 周度阅读摘录与思考

本周精读《建筑的模式语言》前三章。划选任意文字即可唤起浮动格式条，输入 \`/\` 直接插入标题、待办或引用块。

- [x] 摘录「室内自然采光」与「安静角落」段落
- [ ] 整理 3 条可落地的书房收纳改进点`;

export function OverviewView({
  theme,
  accent,
  onAccentChange,
  onNavigate,
  onOpenCommand,
}: OverviewViewProps) {
  const [viewMode, setViewMode] = useState("paper");
  const [autoSync, setAutoSync] = useState(true);
  const [composerVal, setComposerVal] = useState<ComposerValue>([]);
  const [noteMd, setNoteMd] = useState(CRAFT_SAMPLE_MD);

  const activePreset =
    SILAN_ACCENT_PRESETS.find((p) => p.id === accent) ?? SILAN_ACCENT_PRESETS[0]!;

  const handleQuickSend = () => {
    const text = getComposerText(composerVal).trim();
    if (!text) return;
    setComposerVal([]);
    toastManager.add({ title: "已收到指令", description: text, type: "info" });
  };

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-14 px-6 py-10 sm:px-8">
      {/* Hero */}
      <section className="flex flex-col gap-5">
        <div className="inline-flex w-fit items-center gap-2 rounded-full border border-border bg-card px-3 py-1 text-xs font-medium text-muted-foreground shadow-xs/5">
          <span className="size-2 rounded-full bg-brand" aria-hidden="true" />
          <span>Silan 设计系统 · 原子组件库 + 组合场景</span>
        </div>

        <h1 className="m-0 max-w-2xl text-4xl font-semibold leading-[1.15] tracking-tight text-foreground">
          冷润纸面，克制秩序。
        </h1>

        <p className="m-0 max-w-2xl text-base leading-relaxed text-muted-foreground">
          清晰区分「独立原子组件（含实时预览、调用代码与 Props 速查）」与「高保真整页组合 Demo」。支持 6 套一线旗舰主题色实时切换与明暗双态校验。
        </p>

        <div className="flex flex-wrap items-center gap-2.5 pt-1">
          <Button variant="accent" shape="pill" onClick={() => onNavigate("foundation-colors")}>
            对比 6 套主题色
          </Button>
          <Button variant="primary" shape="pill" onClick={() => onNavigate("atom-sidebar")}>
            试玩 Sidebar / 检查器
          </Button>
          <Button
            variant="secondary"
            shape="pill"
            leading={<Icon name="search" size="xs" />}
            shortcut="⌘K"
            onClick={onOpenCommand}
          >
            检索 53 枚原子组件
          </Button>
          <Button variant="ghost" shape="pill" onClick={() => onNavigate("demo-workbench")}>
            查看组合场景 Demo
          </Button>
        </div>

        {/* Interactive 6-Accent Live Strip right on Overview */}
        <div className="mt-2 flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-surface-app/80 px-4 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium text-muted-foreground">快速热切主题色</span>
            <div className="flex flex-wrap items-center gap-1.5">
              {SILAN_ACCENT_PRESETS.map((preset) => {
                const isSelected = preset.id === accent;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    data-accent={preset.id}
                    onClick={() => onAccentChange(preset.id)}
                    className={`inline-flex cursor-pointer items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium transition-all ${
                      isSelected
                        ? "bg-background text-foreground shadow-xs/5 ring-1 ring-brand-border"
                        : "text-muted-foreground hover:bg-background/70 hover:text-foreground"
                    }`}
                  >
                    <span className="size-2.5 rounded-full bg-brand" aria-hidden="true" />
                    <span>{preset.name}</span>
                  </button>
                );
              })}
            </div>
          </div>
          <span className="font-mono text-[11px] text-muted-foreground">
            当前：{activePreset.name} ({theme === "dark" ? activePreset.darkHex : activePreset.lightHex})
          </span>
        </div>
      </section>

      {/* Quick Architecture Entry Grid */}
      <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {[
          {
            eyebrow: "22 枚通用原子",
            title: "基础交互与浮层",
            desc: "Button、Input、Select、Dialog、Sheet、Calendar、Command 等独立单页与代码。",
            route: "atom-button" as StudioRouteId,
            icon: "circle-dot" as const,
          },
          {
            eyebrow: "3 枚布局骨架",
            title: "Sidebar 与右侧检查器",
            desc: "展开 / 极细图标轨收起态 Sidebar，以及 Craft 级 4 页签 RightInspector。",
            route: "atom-sidebar" as StudioRouteId,
            icon: "panel-left" as const,
          },
          {
            eyebrow: "18 枚 AI 原子",
            title: "对话、流式与治理",
            desc: "PromptBar、Markdown、Shiki、思维链、容量环、授权确认卡与诚实回执。",
            route: "atom-promptbar" as StudioRouteId,
            icon: "message-square" as const,
          },
          {
            eyebrow: "4 套整页装配",
            title: "组合场景 Demo",
            desc: "主工作台完整装配、Craft 纸面文档、今日日程合集与跨设备审批流程。",
            route: "demo-workbench" as StudioRouteId,
            icon: "monitor" as const,
          },
        ].map((card) => (
          <button
            key={card.route}
            type="button"
            onClick={() => onNavigate(card.route)}
            className="group flex cursor-pointer flex-col justify-between gap-4 rounded-2xl border border-border bg-card p-5 text-left shadow-xs/5 transition-all hover:border-brand-border hover:shadow-sm"
          >
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-medium text-brand-text">{card.eyebrow}</span>
              <Icon
                name={card.icon}
                size="xs"
                className="text-muted-foreground transition-colors group-hover:text-brand-text"
              />
            </div>
            <div className="flex flex-col gap-1">
              <span className="text-sm font-semibold text-foreground">{card.title}</span>
              <span className="text-xs leading-relaxed text-muted-foreground">{card.desc}</span>
            </div>
          </button>
        ))}
      </section>

      {/* Live Preview Trio: Base + AI + Craft Paper */}
      <section className="grid gap-6 lg:grid-cols-2">
        <div className="flex flex-col justify-between gap-5 rounded-2xl border border-border bg-card p-6 shadow-xs/5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-brand-text">实时联动 · 控件与对话</span>
            <ContextWindowRing percent={34} usageLabel="43k / 128k" />
          </div>

          <div className="flex flex-col gap-4">
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" variant="accent">
                主题确认
              </Button>
              <Button size="sm" variant="primary">
                主墨色
              </Button>
              <Button size="sm" variant="secondary">
                次要
              </Button>
              <Badge variant="soft" tone="accent">
                在线同步
              </Badge>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <SegmentedControl
                aria-label="展示模式"
                size="sm"
                value={viewMode}
                onValueChange={setViewMode}
              >
                <SegmentedControl.Item value="paper">纸面</SegmentedControl.Item>
                <SegmentedControl.Item value="outline">大纲</SegmentedControl.Item>
                <SegmentedControl.Item value="board">看板</SegmentedControl.Item>
              </SegmentedControl>
              <Switch size="sm" checked={autoSync} onCheckedChange={setAutoSync} label="自动归档" />
            </div>

            <ChainOfThought>
              <ChainOfThoughtStep defaultOpen={false}>
                <ChainOfThoughtTrigger>已核对本机 3 份京都旅行攻略与预算表</ChainOfThoughtTrigger>
                <ChainOfThoughtContent>
                  <ChainOfThoughtItem>合并岚山清晨步行与东山寺社动线</ChainOfThoughtItem>
                </ChainOfThoughtContent>
              </ChainOfThoughtStep>
            </ChainOfThought>

            <Markdown>{OVERVIEW_MD}</Markdown>
          </div>

          <Composer value={composerVal} onValueChange={setComposerVal} onSubmit={handleQuickSend}>
            <ComposerInput placeholder="直接输入指令试玩，Enter 发送…" />
            <ComposerActions>
              <span className="text-xs text-muted-foreground">主题色即时联动</span>
              <ComposerSubmit
                render={
                  <IconButton size="sm" variant="primary" shape="circle" aria-label="发送">
                    <Icon name="arrow-up" size="xs" />
                  </IconButton>
                }
              />
            </ComposerActions>
          </Composer>
        </div>

        {/* Craft Paper Mini Live Editor */}
        <div className="flex flex-col justify-between gap-4 rounded-2xl bg-surface-app p-5">
          <div className="flex items-center justify-between px-1">
            <span className="text-xs font-medium text-brand-text">实时联动 · Craft 无框纸面</span>
            <button
              type="button"
              onClick={() => onNavigate("demo-craft-doc")}
              className="inline-flex cursor-pointer items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground"
            >
              <span>完整文档与检查器</span>
              <Icon name="arrow-right" size="xs" />
            </button>
          </div>

          <div className="flex-1 rounded-2xl bg-background px-6 py-5 shadow-md">
            <Editor
              format="markdown"
              value={noteMd}
              onValueChange={setNoteMd}
              labels={SILAN_EDITOR_LABELS}
              placeholder="开始记录，输入 / 唤起命令菜单…"
              className="border-0 bg-transparent shadow-none focus-within:ring-0 dark:bg-transparent"
            >
              <EditorContent className="silan-editor-prose min-h-48 *:px-0 *:py-0" />
              <EditorBubbleMenu>
                <EditorMark mark="bold" />
                <EditorMark mark="italic" />
                <EditorMark mark="underline" />
                <EditorToolbarSeparator />
                <EditorMark mark="code" />
              </EditorBubbleMenu>
              <EditorSlashMenu />
            </Editor>
          </div>
        </div>
      </section>
    </div>
  );
}
