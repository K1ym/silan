import {
  Composer,
  ComposerActions,
  ComposerInput,
  ComposerSubmit,
  ContextWindowRing,
  getComposerText,
  type ComposerValue,
} from "@silan/ui/ai";
import {
  Button,
  Checkbox,
  Icon,
  IconButton,
  Input,
  SegmentedControl,
  Switch,
  Tooltip,
  toastManager,
} from "@silan/ui/components";
import { SILAN_ACCENT_PRESETS, type AccentPresetId } from "@silan/ui/foundation";
import { useState } from "react";
import type { StudioRouteId } from "../nav-catalog.ts";

interface OverviewViewProps {
  theme: "light" | "dark";
  accent: AccentPresetId;
  onAccentChange: (next: AccentPresetId) => void;
  onNavigate: (route: StudioRouteId) => void;
  onOpenCommand: () => void;
}

const ARCHITECTURE_INDEX = [
  {
    title: "通用原子原语",
    count: "22",
    desc: "Button, Input, Select, Dialog, Calendar, Command",
    route: "atom-button" as StudioRouteId,
  },
  {
    title: "表单与设置原语",
    count: "6",
    desc: "DatePicker, Stepper, SettingsRow, FilterBar, SecretField, QuotaMeter",
    route: "atom-datepicker" as StudioRouteId,
  },
  {
    title: "导航与布局骨架",
    count: "6",
    desc: "Sidebar (248px / 54px), RightInspector, TopBar, DocumentOutline, FloatingDock",
    route: "atom-sidebar" as StudioRouteId,
  },
  {
    title: "AI 原生与治理原语",
    count: "22",
    desc: "PromptBar, DiffPreview, VoiceRecorderBar, ArtifactCard, ModelSelector, ApprovalCard",
    route: "atom-promptbar" as StudioRouteId,
  },
  {
    title: "高阶与文档原语",
    count: "13",
    desc: "无框纸面 Editor, CollectionView, TreeView, AttachmentGallery, Kanban",
    route: "atom-editor" as StudioRouteId,
  },
  {
    title: "整页组合样板",
    count: "6",
    desc: "主工作台, Craft 纸面, 今日合集, 审批跨设备, 全部文档画廊, 2 栏设置中心",
    route: "demo-workbench" as StudioRouteId,
  },
] as const;

export function OverviewView({
  theme,
  accent,
  onAccentChange,
  onNavigate,
  onOpenCommand,
}: OverviewViewProps) {
  const [viewMode, setViewMode] = useState("paper");
  const [autoSync, setAutoSync] = useState(true);
  const [autoRevoke, setAutoRevoke] = useState(true);
  const [draftTitle, setDraftTitle] = useState("京都秋季 5 日慢逛手册");
  const [composerVal, setComposerVal] = useState<ComposerValue>([]);

  const activePreset =
    SILAN_ACCENT_PRESETS.find((p) => p.id === accent) ?? SILAN_ACCENT_PRESETS[0]!;

  const handleQuickSend = () => {
    const text = getComposerText(composerVal).trim();
    if (!text) return;
    setComposerVal([]);
    toastManager.add({ title: "已记录指令", description: text, type: "info" });
  };

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-10 px-6 py-10 sm:px-10 sm:py-12">
      {/* Editorial Minimalist Header (coss.com/ui & Craft discipline) */}
      <header className="flex flex-col gap-4">
        <div className="text-xs font-normal text-muted-foreground">
          Silan Design System · 69 枚独立原子 · 6 套整页组合
        </div>

        <h1 className="m-0 max-w-xl text-[28px] font-semibold leading-[1.2] tracking-[-0.02em] text-foreground">
          无彩秩序，纸面手感。
        </h1>

        <p className="m-0 max-w-2xl text-sm leading-relaxed text-muted-foreground">
          96% 纯中性架构白与碳墨黑承托内容本体，3% 以内微点缀色仅落于开关、焦点与高权重确认。
        </p>

        <div className="flex flex-wrap items-center gap-2.5 pt-1">
          <Button variant="primary" onClick={() => onNavigate("demo-workbench")}>
            查看组合样板
          </Button>
          <Button
            variant="secondary"
            leading={<Icon name="search" size="xs" />}
            shortcut="⌘K"
            onClick={onOpenCommand}
          >
            检索 69 枚原子
          </Button>
        </div>
      </header>

      {/* Full-Width Single-Layer Elevated Architectural Specimen Stage */}
      <section
        data-overview-specimen=""
        className="grid overflow-hidden rounded-[16px] border border-border/80 bg-card shadow-card lg:grid-cols-[1.25fr_0.75fr] lg:divide-x lg:divide-border/80"
      >
        {/* Left: Interactive Live Controls + Micro-Accent Switcher + PromptBar */}
        <div className="flex flex-col gap-5 p-6 sm:p-7">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/70 pb-3.5">
            <div className="flex items-center gap-2.5">
              <span className="text-xs font-medium text-foreground">实时交互标本</span>
              <span className="text-xs text-muted-foreground/50">·</span>
              <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                {activePreset.name} ({theme === "dark" ? activePreset.darkHex : activePreset.lightHex})
              </span>
            </div>

            <div
              role="radiogroup"
              aria-label="标本微点缀色切换"
              className="inline-flex items-center gap-1.5"
            >
              {SILAN_ACCENT_PRESETS.map((preset) => {
                const isSelected = preset.id === accent;
                return (
                  <Tooltip key={preset.id} content={preset.name} side="top">
                    <button
                      type="button"
                      role="radio"
                      aria-checked={isSelected}
                      aria-label={`标本切换微点缀色：${preset.name}`}
                      data-accent={preset.id}
                      onClick={() => onAccentChange(preset.id)}
                      className={`size-3.5 cursor-pointer rounded-full bg-brand transition-transform hover:scale-110 ${
                        isSelected
                          ? "ring-[1.5px] ring-foreground/65 ring-offset-[1.5px] ring-offset-background"
                          : "opacity-75 hover:opacity-100"
                      }`}
                    />
                  </Tooltip>
                );
              })}
            </div>
          </div>

          <div className="flex flex-col gap-5">
            {/* Action Hierarchy (Zero Duplicate Black Buttons under Obsidian Ink) */}
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant="accent"
                onClick={() => toastManager.add({ title: "高权重授权已确认", type: "info" })}
              >
                确认授权
              </Button>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => onNavigate("demo-craft-doc")}
              >
                打开纸面
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => toastManager.add({ title: "已保存至本机空间", type: "success" })}
              >
                保存快照
              </Button>
            </div>

            {/* Segmented + Switch + Checkbox */}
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

              <div className="flex flex-wrap items-center gap-4">
                <Switch
                  size="sm"
                  checked={autoSync}
                  onCheckedChange={setAutoSync}
                  label="自动归档"
                />
                <Checkbox
                  checked={autoRevoke}
                  onCheckedChange={(checked) => setAutoRevoke(Boolean(checked))}
                  label="到期收回"
                />
              </div>
            </div>

            {/* Compact Input Row */}
            <div className="flex items-center gap-2">
              <Input
                size="sm"
                value={draftTitle}
                onChange={(e) => setDraftTitle(e.target.value)}
                aria-label="文档标题示例"
              />
              <Button
                size="sm"
                variant="secondary"
                onClick={() =>
                  toastManager.add({
                    title: "标题已更新",
                    description: draftTitle || "未命名文档",
                    type: "info",
                  })
                }
              >
                同步
              </Button>
            </div>
          </div>

          {/* Compact Neutral Conversation Preview + Live PromptBar */}
          <div className="mt-auto flex flex-col gap-3 border-t border-border/60 pt-4">
            <div className="flex flex-col gap-2">
              <div className="flex justify-end">
                <span className="rounded-xl bg-surface-bubble px-3 py-1.5 text-xs text-foreground">
                  把本周 3 篇建筑阅读摘录整理成纸面清单
                </span>
              </div>
              <p className="m-0 text-xs leading-relaxed text-muted-foreground">
                已整理完成并留存本机快照，可随时在右侧纸面继续修订。
              </p>
            </div>

            <Composer value={composerVal} onValueChange={setComposerVal} onSubmit={handleQuickSend}>
              <ComposerInput placeholder="直接输入试玩 PromptBar，Enter 提交…" />
              <ComposerActions>
                <div className="flex items-center gap-0.5">
                  <IconButton
                    size="sm"
                    variant="ghost"
                    aria-label="添加本机文档"
                    tooltip="添加本机文档"
                    className="size-6.5"
                    onClick={() => toastManager.add({ title: "选择本机文档", type: "info" })}
                  >
                    <Icon name="plus" size="xs" />
                  </IconButton>
                  <button
                    type="button"
                    onClick={() => setComposerVal((prev) => [...prev, { type: "text", text: "@" }])}
                    className="inline-flex h-6.5 cursor-pointer items-center rounded-md px-1.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                  >
                    @ 引用
                  </button>
                </div>
                <div className="flex items-center gap-1.5">
                  <ContextWindowRing percent={34} usageLabel="43k / 128k" />
                  <ComposerSubmit
                    render={
                      <IconButton size="sm" variant="primary" shape="circle" aria-label="发送">
                        <Icon name="arrow-up" size="xs" />
                      </IconButton>
                    }
                  />
                </div>
              </ComposerActions>
            </Composer>
          </div>
        </div>

        {/* Right: Architectural Component Directory Index (Tinted Receding Compartment) */}
        <div className="flex flex-col bg-card-tray/75">
          <div className="flex items-center justify-between border-b border-border px-5 py-3.5">
            <span className="text-xs font-medium text-foreground">组件架构索引</span>
            <button
              type="button"
              onClick={() => onNavigate("foundation-colors")}
              className="inline-flex cursor-pointer items-center gap-1 text-xs font-normal text-muted-foreground transition-colors hover:text-foreground"
            >
              <span>对比 6 套微点缀色</span>
              <Icon name="arrow-right" size="xs" />
            </button>
          </div>

          <div className="flex flex-1 flex-col divide-y divide-border">
            {ARCHITECTURE_INDEX.map((row) => (
              <button
                key={row.route}
                type="button"
                onClick={() => onNavigate(row.route)}
                className="group flex cursor-pointer items-start justify-between gap-3 px-5 py-3.5 text-left transition-colors hover:bg-accent/70"
              >
                <div className="flex min-w-0 flex-col gap-0.5">
                  <div className="flex items-center gap-2">
                    <span className="text-[13px] font-medium text-foreground">{row.title}</span>
                    <span className="font-mono text-[11px] tabular-nums text-muted-foreground/75">
                      {row.count}
                    </span>
                  </div>
                  <span className="truncate text-xs text-muted-foreground">{row.desc}</span>
                </div>
                <Icon
                  name="arrow-right"
                  size="xs"
                  className="mt-0.5 shrink-0 text-muted-foreground/50 transition-transform group-hover:translate-x-0.5 group-hover:text-foreground"
                />
              </button>
            ))}
          </div>

          <div className="border-t border-border px-5 py-3 text-[11px] text-muted-foreground">
            每枚原子均含实时预览、≤ 80 列代码与 Props 速查。
          </div>
        </div>
      </section>
    </div>
  );
}
