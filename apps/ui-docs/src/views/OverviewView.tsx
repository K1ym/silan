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
  Markdown,
  Source,
  SourceContent,
  SourceTrigger,
  getComposerText,
  type ComposerValue,
} from "@silan/ui/ai";
import {
  Avatar,
  AvatarFallback,
  Badge,
  Button,
  Dialog,
  Editor,
  EditorBubbleMenu,
  EditorContent,
  EditorMark,
  EditorSlashMenu,
  EditorToolbarSeparator,
  Icon,
  IconButton,
  Kbd,
  Popover,
  SegmentedControl,
  Switch,
  TextShimmer,
  toastManager,
} from "@silan/ui/components";
import { useState } from "react";
import { SILAN_EDITOR_LABELS } from "../editor-labels.ts";
import type { StudioRouteId } from "../nav-catalog.ts";

interface OverviewViewProps {
  onNavigate: (route: StudioRouteId) => void;
  onOpenCommand: () => void;
}

const OVERVIEW_MARKDOWN = `已汇总 **京都秋季 5 日行程草稿**，按动线顺路程度优先安排岚山晨间步行与东山慢逛，预算控制在 **¥8,600** 以内。

\`\`\`ts
export const kyotoPlan = {
  days: 5,
  season: "深秋红叶",
  budgetCny: 8600,
} as const;
\`\`\``;

const CRAFT_SAMPLE_MD = `# 周度阅读摘录与思考

本周精读《建筑的模式语言》前三章。选中任意文字可唤起浮动格式条，输入 \`/\` 可直接插入标题、待办或引用块。

- [x] 摘录「室内自然采光」与「安静角落」段落
- [ ] 整理 3 条可落地的书房收纳改进点

> 保持纸面留白与清晰层次，让长期笔记与协作对话自然共生。`;

export function OverviewView({ onNavigate, onOpenCommand }: OverviewViewProps) {
  const [viewMode, setViewMode] = useState("paper");
  const [autoSync, setAutoSync] = useState(true);
  const [composerVal, setComposerVal] = useState<ComposerValue>([]);
  const [lastSent, setLastSent] = useState<string | null>(null);
  const [noteMd, setNoteMd] = useState(CRAFT_SAMPLE_MD);

  const handleQuickSend = () => {
    const text = getComposerText(composerVal).trim();
    if (!text) return;
    setLastSent(text);
    setComposerVal([]);
    toastManager.add({
      title: "已收到指令",
      description: text,
      type: "info",
    });
  };

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-16 px-8 py-12">
      {/* Hero */}
      <section className="flex flex-col gap-5">
        <div className="inline-flex w-fit items-center gap-2 rounded-full border border-border bg-card px-3 py-1 text-xs font-medium text-muted-foreground shadow-xs/5">
          <span className="size-1.5 rounded-full bg-brand" aria-hidden="true" />
          <span>Silan 设计系统 · 2.0</span>
        </div>

        <h1 className="m-0 max-w-2xl text-4xl font-semibold tracking-tight text-foreground leading-[1.15]">
          冷润纸面，克制秩序。
        </h1>

        <p className="m-0 max-w-xl text-base leading-relaxed text-muted-foreground">
          为本机优先的个人协同与长期记忆打造的界面语言。冷润矿物灰承载纸面呼吸感，唯一霁青蓝落于关键聚焦与确认。
        </p>

        <div className="mt-1 flex flex-wrap items-center gap-3">
          <Button variant="primary" shape="pill" onClick={() => onNavigate("comp-button")}>
            浏览基础组件
          </Button>
          <Button
            variant="secondary"
            shape="pill"
            leading={<Icon name="search" size="xs" />}
            shortcut="⌘K"
            onClick={onOpenCommand}
          >
            快捷检索
          </Button>
          <Button variant="ghost" shape="pill" onClick={() => onNavigate("foundation-colors")}>
            色彩与排印规范
          </Button>
        </div>

        <p className="m-0 pt-1 text-xs text-muted-foreground">
          冷润矿物灰 · 同心圆角 · 暗态 0.5px 顶高光 · 零运行时冗余
        </p>
      </section>

      {/* Showcase 1: Interactive Base Controls & Overlays */}
      <section className="flex flex-col gap-5">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="flex flex-col gap-1">
            <span className="text-xs font-medium text-brand-text">01 · 基础交互</span>
            <h2 className="m-0 text-xl font-semibold tracking-tight text-foreground">
              发丝边框、微阴影与暗态顶高光
            </h2>
          </div>
          <button
            type="button"
            onClick={() => onNavigate("comp-button")}
            className="inline-flex cursor-pointer items-center gap-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
          >
            <span>查看全部基础组件</span>
            <Icon name="arrow-right" size="xs" />
          </button>
        </div>

        <div className="rounded-2xl border border-border bg-card p-8 shadow-xs/5">
          <div className="grid gap-8 md:grid-cols-2">
            {/* Left column: buttons, segmented, switch */}
            <div className="flex flex-col gap-6">
              <div className="flex flex-wrap items-center gap-2.5">
                <Button variant="primary">主要操作</Button>
                <Button variant="accent">霁青确认</Button>
                <Button variant="secondary">次要操作</Button>
                <Button variant="ghost">轻按钮</Button>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-4 border-t border-border pt-5">
                <SegmentedControl
                  aria-label="展示模式"
                  variant="floating"
                  value={viewMode}
                  onValueChange={setViewMode}
                >
                  <SegmentedControl.Item value="paper">纸面阅读</SegmentedControl.Item>
                  <SegmentedControl.Item value="outline">目录大纲</SegmentedControl.Item>
                  <SegmentedControl.Item value="timeline">时间轴</SegmentedControl.Item>
                </SegmentedControl>

                <Switch
                  checked={autoSync}
                  onCheckedChange={setAutoSync}
                  label="本机自动归档"
                />
              </div>
            </div>

            {/* Right column: popover, dialog, toast */}
            <div className="flex flex-col justify-between gap-5 border-t border-border pt-6 md:border-t-0 md:border-l md:pt-0 md:pl-8">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <Avatar className="size-8">
                    <AvatarFallback>SL</AvatarFallback>
                  </Avatar>
                  <div>
                    <div className="text-sm font-medium text-foreground">个人阅读与摘录空间</div>
                    <div className="text-xs text-muted-foreground">
                      模式：{viewMode === "paper" ? "纸面阅读" : viewMode === "outline" ? "目录大纲" : "时间轴"} ·{" "}
                      {autoSync ? "已开启归档" : "仅手动保存"}
                    </div>
                  </div>
                </div>
                <Badge variant="soft" tone="accent">
                  在线同步
                </Badge>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Popover.Root>
                  <Popover.Trigger render={<Button size="sm" variant="secondary">来源浮层</Button>} />
                  <Popover.Portal>
                    <Popover.Content size="sm" side="bottom" align="start">
                      <Popover.Title>本地文档来源</Popover.Title>
                      <Popover.Description className="mt-1">
                        引用自「周度阅读摘录」第 2 节，所有内容仅存于本机加密空间。
                      </Popover.Description>
                    </Popover.Content>
                  </Popover.Portal>
                </Popover.Root>

                <Dialog.Root>
                  <Dialog.Trigger render={<Button size="sm" variant="secondary">打开对话框</Button>} />
                  <Dialog.Portal>
                    <Dialog.Content>
                      <Dialog.Header>
                        <Dialog.Title>重命名当前空间</Dialog.Title>
                        <Dialog.Description>修改后将同步更新侧栏导航与关联笔记索引。</Dialog.Description>
                      </Dialog.Header>
                      <Dialog.Footer>
                        <Dialog.Close render={<Button variant="secondary">取消</Button>} />
                        <Dialog.Close render={<Button variant="accent">保存修改</Button>} />
                      </Dialog.Footer>
                    </Dialog.Content>
                  </Dialog.Portal>
                </Dialog.Root>

                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    toastManager.add({
                      title: "已保存快照",
                      description: "刚刚完成「个人阅读与摘录空间」本地增量校验。",
                      type: "success",
                    })
                  }
                >
                  触发通知
                </Button>

                <span className="ml-auto inline-flex items-center gap-1 text-xs text-muted-foreground">
                  <Kbd>⌘</Kbd>
                  <Kbd>K</Kbd>
                </span>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Showcase 2: AI Native Conversation Stream */}
      <section className="flex flex-col gap-5">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="flex flex-col gap-1">
            <span className="text-xs font-medium text-brand-text">02 · AI 原生体验</span>
            <h2 className="m-0 text-xl font-semibold tracking-tight text-foreground">
              思维链、流式 CJK 排版与原生输入框
            </h2>
          </div>
          <button
            type="button"
            onClick={() => onNavigate("ai-stream")}
            className="inline-flex cursor-pointer items-center gap-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
          >
            <span>进入完整 AI 展台</span>
            <Icon name="arrow-right" size="xs" />
          </button>
        </div>

        <div className="rounded-2xl border border-border bg-card p-7 shadow-xs/5">
          <div className="mx-auto flex max-w-2xl flex-col gap-5">
            <div className="flex justify-end">
              <div className="max-w-md rounded-2xl bg-surface-bubble px-4 py-2.5 text-sm text-foreground">
                帮我整理京都秋季 5 日行程草稿，按动线顺路度排好预算。
              </div>
            </div>

            <div className="flex flex-col gap-3">
              <ChainOfThought>
                <ChainOfThoughtStep defaultOpen>
                  <ChainOfThoughtTrigger>已核对本机 3 篇旅行攻略与预算笔记</ChainOfThoughtTrigger>
                  <ChainOfThoughtContent>
                    <ChainOfThoughtItem>读取「京都红叶季清单.md」与「机酒预算记录」</ChainOfThoughtItem>
                    <ChainOfThoughtItem>按片区合并步行路线，避开早高峰拥堵时段</ChainOfThoughtItem>
                  </ChainOfThoughtContent>
                </ChainOfThoughtStep>
              </ChainOfThought>

              <Markdown>{OVERVIEW_MARKDOWN}</Markdown>

              <div className="flex flex-wrap items-center gap-2 pt-1">
                <Source href="#kyoto-notes">
                  <SourceTrigger label="1 · 京都红叶季清单" showFavicon />
                  <SourceContent
                    sourceLabel="本地文档"
                    title="京都红叶季清单（本地）"
                    description="岚山晨间步行、东山寺社与 5 日餐宿预算明细。"
                  />
                </Source>
                <TextShimmer className="text-xs">可继续追问或生成每日清单…</TextShimmer>
              </div>

              {lastSent ? (
                <div className="rounded-xl bg-muted/55 px-3.5 py-2 text-xs text-muted-foreground">
                  刚刚发送：<span className="font-medium text-foreground">{lastSent}</span>
                </div>
              ) : null}
            </div>

            <Composer
              value={composerVal}
              onValueChange={setComposerVal}
              onSubmit={handleQuickSend}
              className="mt-1"
            >
              <ComposerInput placeholder="继续追问，或告诉 Silan 下一步安排…" />
              <ComposerActions>
                <span className="text-xs text-muted-foreground">Enter 发送</span>
                <ComposerSubmit
                  render={
                    <IconButton
                      size="sm"
                      variant="primary"
                      shape="circle"
                      aria-label="发送消息"
                    >
                      <Icon name="arrow-up" size="xs" />
                    </IconButton>
                  }
                />
              </ComposerActions>
            </Composer>
          </div>
        </div>
      </section>

      {/* Showcase 3: Craft Frameless Paper Editor */}
      <section className="flex flex-col gap-5">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="flex flex-col gap-1">
            <span className="text-xs font-medium text-brand-text">03 · Craft 纸面与协作</span>
            <h2 className="m-0 text-xl font-semibold tracking-tight text-foreground">
              无框纸面动态笔记，专注书写本身
            </h2>
          </div>
          <button
            type="button"
            onClick={() => onNavigate("craft-paper")}
            className="inline-flex cursor-pointer items-center gap-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
          >
            <span>体验三栏纸面工作台</span>
            <Icon name="arrow-right" size="xs" />
          </button>
        </div>

        <div className="rounded-2xl bg-surface-app p-5 sm:p-7">
          <div className="mx-auto max-w-2xl rounded-2xl bg-background px-8 py-7 shadow-md">
            <Editor
              format="markdown"
              value={noteMd}
              onValueChange={setNoteMd}
              labels={SILAN_EDITOR_LABELS}
              placeholder="开始记录，输入 / 唤起命令菜单…"
              className="border-0 bg-transparent shadow-none focus-within:ring-0 dark:bg-transparent"
            >
              <EditorContent className="silan-editor-prose min-h-44 *:px-0 *:py-0" />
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
