import { TakeoverBanner, type TakeoverBannerMode } from "@silan/ui/ai";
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
  Input,
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
  SegmentedControl,
  Separator,
  Textarea,
  toastManager,
} from "@silan/ui/components";
import { RemoteExecutionAttributionBar } from "@silan/ui/patterns";
import { useMemo, useState } from "react";
import { SILAN_EDITOR_LABELS } from "../editor-labels.ts";
import { findNavItem, type StudioRouteId } from "../nav-catalog.ts";

interface CraftPaperViewProps {
  route: Extract<StudioRouteId, "craft-paper" | "craft-workspace">;
}

const INITIAL_CRAFT_NOTE = `# 春季花材与冷链备货手册

这是一份可直接编辑的 **Craft 风格无框纸面动态笔记**。顶部没有喧宾夺主的固定工具栏：选中任意文本会自动浮现轻气泡格式条，输入 \`/\` 可唤起斜杠块菜单。

## 本周关键核对

- [x] 核对青禾花艺、云栖园艺与北岸花集三家报价
- [x] 确认冷链一号车 07:15 卸货时段与温度记录
- [ ] 在明早 09:00 前发出首单 20 扎试单确认邮件

> 纸面应当足够安静，让思考、长期记录与轻浮协作在同一个空间里自然生长。`;

const ASSISTANT_SUGGESTIONS = [
  {
    id: "sum",
    label: "生成摘要",
    reply: "本手册聚焦春季花材备货：已完成三家报价与冷链排班核对，仅余明早 09:00 前确认 20 扎试单邮件。",
  },
  {
    id: "polish",
    label: "优化表达",
    reply: "建议将「发出首单 20 扎试单确认邮件」细化为含单价与到货时间的一句话确认模板，便于对方直接回复。",
  },
  {
    id: "todo",
    label: "提取待办",
    reply: "当前未完成待办（1 项）：明早 09:00 前向青禾花艺发送首单 20 扎试单确认邮件。",
  },
] as const;

const COLLECTIONS_ITEMS = [
  {
    id: "c1",
    title: "每周复盘与计划",
    count: "12 篇文档",
    updated: "刚刚更新",
    tag: "周期笔记",
    tintClass: "bg-brand-soft/60",
    accentIcon: "calendar" as const,
  },
  {
    id: "c2",
    title: "京都秋季旅行",
    count: "6 篇文档",
    updated: "昨天",
    tag: "行程攻略",
    tintClass: "bg-muted/85",
    accentIcon: "book-open" as const,
  },
  {
    id: "c3",
    title: "公开课学习资料",
    count: "9 篇文档",
    updated: "3 天前",
    tag: "长期积累",
    tintClass: "bg-surface-bubble",
    accentIcon: "layers" as const,
  },
  {
    id: "c4",
    title: "家庭月度预算",
    count: "14 篇文档",
    updated: "上周",
    tag: "生活账本",
    tintClass: "bg-muted/65",
    accentIcon: "bookmark" as const,
  },
] as const;

type InspectorTab = "insert" | "format" | "style" | "info";
type PaperWidth = "comfortable" | "wide";

export function CraftPaperView({ route }: CraftPaperViewProps) {
  const meta = findNavItem(route);

  // ── Craft Paper & Inspector State ──
  const [markdown, setMarkdown] = useState(INITIAL_CRAFT_NOTE);
  const [editorMode, setEditorMode] = useState<"paper" | "source">("paper");
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("info");
  const [infoSubTab, setInfoSubTab] = useState<"page" | "actions">("page");
  const [paperWidth, setPaperWidth] = useState<PaperWidth>("comfortable");
  const [assistantOpen, setAssistantOpen] = useState(true);
  const [assistantInput, setAssistantInput] = useState("");
  const [assistantLog, setAssistantLog] = useState<readonly { q: string; a: string }[]>([]);

  // ── Workspace & Cross-Device State ──
  const [workspaceTab, setWorkspaceTab] = useState("collections");
  const [remoteStopped, setRemoteStopped] = useState(false);
  const [takeoverMode, setTakeoverMode] = useState<TakeoverBannerMode>("manual_edit_unread");

  const stats = useMemo(() => {
    const plain = markdown.replace(/[#>*`[\]-]/g, "").trim();
    const chars = plain.replace(/\s+/g, "").length;
    const lines = markdown.split("\n").filter((l) => l.trim().length > 0).length;
    const todos = (markdown.match(/-\s+\[[ xX]\]/g) ?? []).length;
    return { chars, lines, todos };
  }, [markdown]);

  const appendMarkdownBlock = (snippet: string, label: string) => {
    setMarkdown((prev) => `${prev.trimEnd()}\n\n${snippet}`);
    toastManager.add({ title: `已插入「${label}」`, type: "info" });
  };

  const askAssistant = (question: string, presetAnswer?: string) => {
    const trimmed = question.trim();
    if (!trimmed) return;
    setAssistantLog((prev) => [
      ...prev,
      {
        q: trimmed,
        a:
          presetAnswer ??
          `已结合当前文档「春季花材与冷链备货手册」（${stats.chars} 字）整理建议：可直接点击右侧插入区补充小节，不会自动改写你的正文。`,
      },
    ]);
    setAssistantInput("");
  };

  if (route === "craft-paper") {
    return (
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-8 py-10">
        <header className="flex flex-wrap items-end justify-between gap-4">
          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-brand-text">{meta.groupLabel}</span>
            <h1 className="m-0 text-3xl font-semibold tracking-tight text-foreground">
              {meta.title}
            </h1>
            <p className="m-0 max-w-2xl text-sm leading-relaxed text-muted-foreground">
              {meta.summary}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <SegmentedControl
              aria-label="编辑视图"
              size="sm"
              value={editorMode}
              onValueChange={(v) => setEditorMode(v as "paper" | "source")}
            >
              <SegmentedControl.Item value="paper">纸面编辑</SegmentedControl.Item>
              <SegmentedControl.Item value="source">Markdown 源码</SegmentedControl.Item>
            </SegmentedControl>

            <Button
              size="sm"
              variant={assistantOpen ? "accent" : "secondary"}
              leading={<Icon name="message-square" size="xs" />}
              onClick={() => setAssistantOpen((open) => !open)}
            >
              {assistantOpen ? "收起浮窗助手" : "打开浮窗助手"}
            </Button>
          </div>
        </header>

        {/* Authentic Craft Outer Cool-Mineral Chrome + Rounded Pure Paper + Frameless Inspector */}
        <section className="relative flex min-h-145 flex-col gap-5 rounded-2xl bg-surface-app p-4 sm:p-6 lg:flex-row">
          {/* Center Paper Sheet (pure surface floating on cool mineral chrome) */}
          <div className="flex min-w-0 flex-1 flex-col items-center">
            <article
              className={`w-full rounded-2xl bg-background px-7 py-7 shadow-md transition-all sm:px-10 sm:py-9 ${
                paperWidth === "wide" ? "max-w-3xl" : "max-w-2xl"
              }`}
            >
              {/* Quiet Craft-style top breadcrumb line */}
              <div className="mb-6 flex items-center justify-between text-xs text-muted-foreground">
                <span className="inline-flex items-center gap-1.5">
                  <Icon name="folder" size="xs" />
                  <span>春季花材备货</span>
                  <span>/</span>
                  <span className="text-foreground">动态笔记</span>
                </span>
                <span className="inline-flex items-center gap-1.5 tabular-nums">
                  <Icon name="lock" size="xs" />
                  <span>仅存于本机 · 自动保存</span>
                </span>
              </div>

              {editorMode === "paper" ? (
                <Editor
                  format="markdown"
                  value={markdown}
                  onValueChange={setMarkdown}
                  labels={SILAN_EDITOR_LABELS}
                  placeholder="直接输入正文，或输入 / 唤起斜杠菜单…"
                  className="border-0 bg-transparent shadow-none focus-within:ring-0 dark:bg-transparent"
                >
                  <EditorContent className="silan-editor-prose min-h-72 *:px-0 *:py-0" />
                  <EditorBubbleMenu>
                    <EditorMark mark="bold" />
                    <EditorMark mark="italic" />
                    <EditorMark mark="underline" />
                    <EditorToolbarSeparator />
                    <EditorMark mark="code" />
                  </EditorBubbleMenu>
                  <EditorSlashMenu />
                </Editor>
              ) : (
                <div className="flex flex-col gap-2">
                  <span className="text-xs text-muted-foreground">
                    与纸面编辑器实时双向同步 Markdown
                  </span>
                  <Textarea
                    value={markdown}
                    onChange={(e) => setMarkdown(e.target.value)}
                    rows={14}
                    className="font-mono text-xs leading-relaxed"
                    aria-label="Markdown 源码"
                  />
                </div>
              )}

              {/* Craft-inspired quiet child sub-page links */}
              <div className="mt-8 grid gap-2.5 border-t border-border/60 pt-5 sm:grid-cols-2">
                <button
                  type="button"
                  onClick={() =>
                    toastManager.add({ title: "子页：冷链一号车时刻表", type: "info" })
                  }
                  className="flex cursor-pointer items-center gap-3 rounded-xl bg-surface-app/75 px-3.5 py-2.5 text-left transition-colors hover:bg-accent"
                >
                  <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-background text-muted-foreground shadow-xs/5">
                    <Icon name="clock" size="sm" />
                  </span>
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-medium text-foreground">
                      冷链一号车时刻表
                    </span>
                    <span className="block truncate text-xs text-muted-foreground">
                      每日 07:15 卸货窗口
                    </span>
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() =>
                    toastManager.add({ title: "子页：青禾花艺质检记录", type: "info" })
                  }
                  className="flex cursor-pointer items-center gap-3 rounded-xl bg-surface-app/75 px-3.5 py-2.5 text-left transition-colors hover:bg-accent"
                >
                  <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-background text-muted-foreground shadow-xs/5">
                    <Icon name="file-text" size="sm" />
                  </span>
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-medium text-foreground">
                      青禾花艺质检记录
                    </span>
                    <span className="block truncate text-xs text-muted-foreground">
                      近 30 天损耗率 1.8%
                    </span>
                  </span>
                </button>
              </div>
            </article>
          </div>

          {/* Frameless Right Craft Inspector (transparent on cool mineral surface, zero box chrome!) */}
          <aside className="flex w-full shrink-0 flex-col gap-4 px-1 pb-4 lg:w-60 lg:pb-64">
            {/* Pure-text top tabs matching Craft's Insert | Format | Style | Info */}
            <div
              role="tablist"
              aria-label="文档检查器"
              className="flex items-center justify-between border-b border-border/60 pb-2 text-xs"
            >
              {(
                [
                  { id: "insert", label: "插入" },
                  { id: "format", label: "格式" },
                  { id: "style", label: "样式" },
                  { id: "info", label: "信息" },
                ] as const
              ).map((t) => {
                const active = inspectorTab === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setInspectorTab(t.id)}
                    className={`cursor-pointer rounded-md px-2 py-1 transition-colors ${
                      active
                        ? "bg-background font-medium text-foreground shadow-xs/5"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {t.label}
                  </button>
                );
              })}
            </div>

            {inspectorTab === "info" ? (
              <div className="flex flex-col gap-4">
                <SegmentedControl
                  aria-label="信息分组"
                  size="sm"
                  value={infoSubTab}
                  onValueChange={(v) => setInfoSubTab(v as "page" | "actions")}
                >
                  <SegmentedControl.Item value="page">页面信息</SegmentedControl.Item>
                  <SegmentedControl.Item value="actions">快捷操作</SegmentedControl.Item>
                </SegmentedControl>

                {infoSubTab === "page" ? (
                  <div className="flex flex-col gap-3 text-xs">
                    <span className="px-2 text-[11px] font-medium text-muted-foreground">
                      文档统计
                    </span>
                    <div className="flex flex-col gap-1">
                      <div className="flex items-center justify-between rounded-lg px-2 py-1.5">
                        <span className="text-muted-foreground">字符数</span>
                        <span className="font-mono font-medium tabular-nums text-foreground">
                          {stats.chars}
                        </span>
                      </div>
                      <div className="flex items-center justify-between rounded-lg px-2 py-1.5">
                        <span className="text-muted-foreground">有效段落</span>
                        <span className="font-mono font-medium tabular-nums text-foreground">
                          {stats.lines}
                        </span>
                      </div>
                      <div className="flex items-center justify-between rounded-lg px-2 py-1.5">
                        <span className="text-muted-foreground">待办条目</span>
                        <span className="font-mono font-medium tabular-nums text-foreground">
                          {stats.todos}
                        </span>
                      </div>
                    </div>

                    <Separator />

                    <span className="px-2 text-[11px] font-medium text-muted-foreground">
                      存放位置
                    </span>
                    <div className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-foreground">
                      <Icon name="folder" size="xs" className="text-muted-foreground" />
                      <span>本机空间 / 春季花材备货</span>
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-col gap-1 text-xs">
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard?.writeText(markdown);
                        toastManager.add({ title: "已复制 Markdown 正文", type: "success" });
                      }}
                      className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-foreground transition-colors hover:bg-accent"
                    >
                      <Icon name="copy" size="xs" className="text-muted-foreground" />
                      <span>复制为 Markdown</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMarkdown(INITIAL_CRAFT_NOTE);
                        toastManager.add({ title: "已恢复示例正文", type: "info" });
                      }}
                      className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-foreground transition-colors hover:bg-accent"
                    >
                      <Icon name="rotate-ccw" size="xs" className="text-muted-foreground" />
                      <span>恢复初始范例</span>
                    </button>
                  </div>
                )}
              </div>
            ) : null}

            {inspectorTab === "insert" ? (
              <div className="flex flex-col gap-1 text-xs">
                <span className="px-2 pb-1 text-[11px] font-medium text-muted-foreground">
                  快捷插入块
                </span>
                <button
                  type="button"
                  onClick={() => appendMarkdownBlock("## 新增小节\n\n在此补充要点。", "二级标题")}
                  className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-foreground transition-colors hover:bg-accent"
                >
                  <Icon name="align-left" size="xs" className="text-muted-foreground" />
                  <span>二级标题段落</span>
                </button>
                <button
                  type="button"
                  onClick={() => appendMarkdownBlock("- [ ] 新增核对事项", "待办项")}
                  className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-foreground transition-colors hover:bg-accent"
                >
                  <Icon name="check-circle" size="xs" className="text-muted-foreground" />
                  <span>待办核对项</span>
                </button>
                <button
                  type="button"
                  onClick={() => appendMarkdownBlock("> 记录一条重要提醒或决策背景。", "引用块")}
                  className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-foreground transition-colors hover:bg-accent"
                >
                  <Icon name="book-open" size="xs" className="text-muted-foreground" />
                  <span>静默引用块</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    appendMarkdownBlock("```ts\nexport const coldChainReady = true;\n```", "代码块")
                  }
                  className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-foreground transition-colors hover:bg-accent"
                >
                  <Icon name="code" size="xs" className="text-muted-foreground" />
                  <span>代码片段</span>
                </button>
              </div>
            ) : null}

            {inspectorTab === "format" ? (
              <div className="flex flex-col gap-2 text-xs text-muted-foreground">
                <p className="m-0 px-2 leading-relaxed">
                  在左侧纸面中划选任意文字，即可触发无框浮动气泡工具栏（加粗、斜体、下划线、行内代码）。
                </p>
                <p className="m-0 px-2 leading-relaxed">
                  行首输入 <code className="rounded bg-background px-1 py-0.5 text-foreground">/</code>{" "}
                  可直接选择标题、列表或代码块，无需离开键盘。
                </p>
              </div>
            ) : null}

            {inspectorTab === "style" ? (
              <div className="flex flex-col gap-3 text-xs">
                <span className="px-2 text-[11px] font-medium text-muted-foreground">
                  纸面阅读宽度
                </span>
                <SegmentedControl
                  aria-label="纸面宽度"
                  size="sm"
                  value={paperWidth}
                  onValueChange={(v) => setPaperWidth(v as PaperWidth)}
                >
                  <SegmentedControl.Item value="comfortable">标准纸宽</SegmentedControl.Item>
                  <SegmentedControl.Item value="wide">宽幅排布</SegmentedControl.Item>
                </SegmentedControl>
              </div>
            ) : null}
          </aside>

          {/* Craft-inspired Bottom-Right Floating Assistant Popover */}
          {assistantOpen ? (
            <div
              role="region"
              aria-label="浮窗助手"
              className="mt-2 flex w-full flex-col gap-3 rounded-2xl border border-border bg-popover p-3.5 shadow-lg lg:absolute lg:right-5 lg:bottom-5 lg:mt-0 lg:w-80"
            >
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-foreground">
                  <span className="size-1.5 rounded-full bg-brand" aria-hidden="true" />
                  <span>新建对话</span>
                </span>
                <IconButton
                  size="sm"
                  variant="ghost"
                  aria-label="收起浮窗助手"
                  onClick={() => setAssistantOpen(false)}
                >
                  <Icon name="x" size="xs" />
                </IconButton>
              </div>

              {assistantLog.length === 0 ? (
                <div className="flex flex-col gap-0.5">
                  {ASSISTANT_SUGGESTIONS.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => askAssistant(item.label, item.reply)}
                      className="flex cursor-pointer items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                    >
                      <span>{item.label}</span>
                      <Icon name="arrow-right" size="xs" />
                    </button>
                  ))}
                </div>
              ) : (
                <div className="flex max-h-40 flex-col gap-2 overflow-y-auto text-xs">
                  {assistantLog.map((entry, idx) => (
                    <div key={idx} className="flex flex-col gap-1">
                      <span className="font-medium text-foreground">{entry.q}</span>
                      <span className="leading-relaxed text-muted-foreground">{entry.a}</span>
                    </div>
                  ))}
                </div>
              )}

              {/* Context chip embedded cleanly above feather-light input */}
              <div className="flex flex-col gap-2 rounded-xl border border-border bg-background p-2">
                <div className="flex items-center gap-1.5">
                  <span className="inline-flex items-center gap-1 rounded-md bg-muted px-2 py-0.5 text-[11px] font-medium text-foreground">
                    <Icon name="file-text" size="xs" className="text-brand-text" />
                    <span className="max-w-44 truncate">春季花材与冷链备货手册</span>
                  </span>
                </div>
                <form
                  className="flex items-center gap-1.5"
                  onSubmit={(e) => {
                    e.preventDefault();
                    askAssistant(assistantInput);
                  }}
                >
                  <Input
                    size="sm"
                    variant="subtle"
                    value={assistantInput}
                    onChange={(e) => setAssistantInput(e.target.value)}
                    placeholder="围绕当前文档提问…"
                    aria-label="向浮窗助手提问"
                  />
                  <IconButton
                    size="sm"
                    variant="primary"
                    shape="circle"
                    type="submit"
                    aria-label="发送给浮窗助手"
                  >
                    <Icon name="arrow-up" size="xs" />
                  </IconButton>
                </form>
              </div>
            </div>
          ) : null}
        </section>
      </div>
    );
  }

  // ── Craft Collections + Resizable Panels + Cross-Device Showcase ──
  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-8 px-8 py-12">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-brand-text">{meta.groupLabel}</span>
          <h1 className="m-0 text-3xl font-semibold tracking-tight text-foreground">
            {meta.title}
          </h1>
          <p className="m-0 max-w-2xl text-sm leading-relaxed text-muted-foreground">
            {meta.summary}
          </p>
        </div>

        <SegmentedControl
          aria-label="协作工作台视图"
          value={workspaceTab}
          onValueChange={setWorkspaceTab}
        >
          <SegmentedControl.Item value="collections">柔底集合与拖拽分栏</SegmentedControl.Item>
          <SegmentedControl.Item value="crossdevice">跨设备与接管提示</SegmentedControl.Item>
        </SegmentedControl>
      </header>

      {workspaceTab === "collections" ? (
        <div className="flex flex-col gap-8">
          {/* Craft-style soft-tinted Collections gallery (zero heavy borders) */}
          <section className="flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <h2 className="m-0 text-sm font-medium text-foreground">柔底空间集合</h2>
              <span className="text-xs text-muted-foreground">4 个活跃集合 · 本机实时索引</span>
            </div>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {COLLECTIONS_ITEMS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() =>
                    toastManager.add({ title: `打开集合：${item.title}`, type: "info" })
                  }
                  className={`group flex cursor-pointer flex-col justify-between gap-6 rounded-2xl p-5 text-left transition-all hover:shadow-sm ${item.tintClass}`}
                >
                  <div className="flex items-center justify-between">
                    <span className="inline-flex size-9 items-center justify-center rounded-xl bg-background text-foreground shadow-xs/5">
                      <Icon name={item.accentIcon} size="sm" />
                    </span>
                    <Badge variant="plain" tone="neutral">
                      {item.tag}
                    </Badge>
                  </div>
                  <div className="flex flex-col gap-1">
                    <span className="text-sm font-semibold text-foreground">{item.title}</span>
                    <span className="text-xs text-muted-foreground">
                      {item.count} · {item.updated}
                    </span>
                  </div>
                </button>
              ))}
            </div>
          </section>

          {/* Live ResizablePanelGroup */}
          <section className="flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <h2 className="m-0 text-sm font-medium text-foreground">
                可拖拽三栏工作台
              </h2>
              <span className="text-xs text-muted-foreground">拖动发丝分割线实时调整栏宽</span>
            </div>

            <div className="h-72 overflow-hidden rounded-2xl border border-border bg-surface-app shadow-xs/5">
              <ResizablePanelGroup orientation="horizontal">
                <ResizablePanel defaultSize={24} minSize={16}>
                  <div className="flex h-full flex-col gap-1.5 p-4">
                    <span className="px-2 text-[11px] font-medium text-muted-foreground">
                      导航目录
                    </span>
                    <div className="rounded-lg bg-background px-2.5 py-1.5 text-xs font-medium text-foreground shadow-xs/5">
                      京都秋季 5 日行程清单
                    </div>
                    <div className="rounded-lg px-2.5 py-1.5 text-xs text-muted-foreground">
                      交通周游券对比
                    </div>
                    <div className="rounded-lg px-2.5 py-1.5 text-xs text-muted-foreground">
                      行前必备物品
                    </div>
                  </div>
                </ResizablePanel>

                <ResizableHandle withHandle />

                <ResizablePanel defaultSize={52} minSize={30}>
                  <div className="flex h-full flex-col justify-between bg-background p-6">
                    <div className="flex flex-col gap-2">
                      <span className="text-xs text-brand-text">主纸面画布</span>
                      <h3 className="m-0 text-lg font-semibold text-foreground">
                        京都秋季 5 日行程清单
                      </h3>
                      <p className="m-0 text-sm leading-relaxed text-muted-foreground">
                        左右任意拖拽分割线，纸面始终保持舒适的阅读留白，不会出现生硬滚动条或重叠裁剪。
                      </p>
                    </div>
                    <span className="text-xs text-muted-foreground">
                      支持键盘方向键精准微调栏宽
                    </span>
                  </div>
                </ResizablePanel>

                <ResizableHandle withHandle />

                <ResizablePanel defaultSize={24} minSize={16}>
                  <div className="flex h-full flex-col gap-2 p-4">
                    <span className="px-2 text-[11px] font-medium text-muted-foreground">
                      大纲与属性
                    </span>
                    <div className="flex flex-col gap-1 px-2 text-xs text-muted-foreground">
                      <span>· 第 1 天：岚山与渡月桥</span>
                      <span>· 第 2 天：东山与哲学之道</span>
                      <span>· 预算与交通汇总</span>
                    </div>
                  </div>
                </ResizablePanel>
              </ResizablePanelGroup>
            </div>
          </section>
        </div>
      ) : (
        <section className="flex flex-col gap-6 rounded-2xl border border-border bg-surface-app/70 p-8">
          <div className="mx-auto flex w-full max-w-2xl flex-col gap-6">
            <RemoteExecutionAttributionBar
              executorDeviceName="书房 MacBook Pro"
              executorDeviceKind="laptop"
              runStatus={remoteStopped ? "done" : "working"}
              stopped={remoteStopped}
              taskSummary="正在整理本周公开课摘录与复习清单，完成后将同步摘要至当前设备。"
              elapsedLabel="00:24"
              dataLocalityNote="原始文件仅留在书房 MacBook Pro，不上传至第三方云端。"
              onInspectProgress={() =>
                toastManager.add({ title: "已打开远程执行实时进展", type: "info" })
              }
              onStopRemote={() => {
                setRemoteStopped(true);
                toastManager.add({ title: "已停止书房 MacBook Pro 上的处理", type: "info" });
              }}
            />

            <div className="flex flex-col gap-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-muted-foreground">协作接管提示条</span>
                <SegmentedControl
                  aria-label="接管提示状态"
                  size="sm"
                  value={takeoverMode}
                  onValueChange={(v) => setTakeoverMode(v as TakeoverBannerMode)}
                >
                  <SegmentedControl.Item value="manual_edit_unread">手改未重读</SegmentedControl.Item>
                  <SegmentedControl.Item value="revision_conflict">双版本冲突</SegmentedControl.Item>
                  <SegmentedControl.Item value="interrupted_restart">中断恢复</SegmentedControl.Item>
                </SegmentedControl>
              </div>

              <TakeoverBanner
                mode={takeoverMode}
                title={
                  takeoverMode === "manual_edit_unread"
                    ? "你刚刚手动修改了第 2 天行程安排"
                    : takeoverMode === "revision_conflict"
                      ? "检测到两处并发修改，已完整保留双版本"
                      : "应用重启中断了上一轮家庭月度预算汇总"
                }
                description={
                  takeoverMode === "manual_edit_unread"
                    ? "Silan 尚未读取你的最新手改内容；点击让其重新阅读后再继续续写。"
                    : takeoverMode === "revision_conflict"
                      ? "你的手改内容已安全保留，不会静默覆盖；可随时打开对比视图决定采纳方式。"
                      : "已完成进度已保存，不会在未经你确认的情况下重复执行外部动作。"
                }
                primaryAction={{
                  label:
                    takeoverMode === "manual_edit_unread"
                      ? "让 Silan 重读最新内容"
                      : takeoverMode === "revision_conflict"
                        ? "打开双版本对比"
                        : "从断点继续检查",
                  onClick: () =>
                    toastManager.add({ title: "已响应接管操作", type: "success" }),
                }}
                secondaryAction={{
                  label: "暂不处理",
                  onClick: () => toastManager.add({ title: "已暂时忽略提示", type: "info" }),
                }}
              />
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
