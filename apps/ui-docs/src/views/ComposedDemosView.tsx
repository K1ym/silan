import {
  ArtifactCard,
  ChatContainerContent,
  ChatContainerRoot,
  ChatContainerScrollAnchor,
  Composer,
  ComposerActionGroup,
  ComposerActions,
  ComposerInput,
  ComposerItem,
  ComposerList,
  ComposerPopup,
  ComposerSubmit,
  ContextWindowRing,
  FeedbackBar,
  Markdown,
  ModelSelector,
  PromptSuggestion,
  Source,
  SourceContent,
  SourceTrigger,
  Tool,
  getComposerText,
  type ComposerItemValue,
  type ComposerTrigger,
  type ComposerValue,
} from "@silan/ui/ai";
import { SilanLogo } from "@silan/ui/brand";
import {
  Button,
  DocumentOutline,
  Editor,
  EditorBubbleMenu,
  EditorContent,
  EditorMark,
  EditorSlashMenu,
  EditorToolbarSeparator,
  Icon,
  IconButton,
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
  RightInspector,
  RightInspectorAction,
  RightInspectorBody,
  RightInspectorHeader,
  RightInspectorRow,
  RightInspectorSection,
  RightInspectorTabs,
  SegmentedControl,
  Separator,
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarRail,
  SidebarTrigger,
  Textarea,
  toastManager,
} from "@silan/ui/components";
import { useMemo, useState } from "react";
import {
  CRAFT_PAPER_BACKDROPS,
  CraftInspectorPanel,
  type CraftInspectorTabId,
  type CraftPaperBackdrop,
  type CraftPaperFont,
} from "../components/CraftInspectorContent.tsx";
import { SILAN_EDITOR_LABELS } from "../editor-labels.ts";
import { findNavItem, type ComposedDemoRouteId } from "../nav-catalog.ts";
import { DemoAllDocsAndSettingsView } from "./DemoAllDocsAndSettingsView.tsx";
import { DemoTodayAndGovView } from "./DemoTodayAndGovView.tsx";
import {
  ShowcaseG1ChatView,
  ShowcaseG2LivingDocView,
  ShowcaseG3DocsTodayView,
} from "./RouteAShowcasesG1G3View.tsx";
import {
  ShowcaseG4CanvasAndSettingsView,
  ShowcaseG5MobileThumbView,
} from "./RouteAShowcasesG4G5View.tsx";

interface Props {
  route: ComposedDemoRouteId;
  onOpenCommand?: () => void;
  onThemeToggle?: () => void;
}

const WORKBENCH_REPLY = `已整合本机 **京都秋季 5 日行程笔记** 与 **12 月预算表**：

- **第 1–2 天（岚山 + 东山）**：清晨 07:30 走竹林与渡月桥，避开高峰客流；
- **第 3 天（宇治半日）**：抹茶体验与平等院慢逛，往返交通刷 IC 卡更灵活；
- **总预算控制**：机酒与餐食合计 **¥8,600**，留有 ¥600 机动余量。`;

const WB_MENTIONS: readonly ComposerItemValue[] = [
  { id: "m1", label: "京都红叶季行程", description: "旅行规划 · 刚刚更新", type: "mention", kind: "file" },
  { id: "m2", label: "家庭月度预算", description: "生活账本 · 12 月", type: "mention", kind: "file" },
];

const WB_SLASH: readonly ComposerItemValue[] = [
  { id: "c1", label: "生成每日清单", description: "拆解为可勾选的早中晚日程", type: "action", kind: "command" },
  { id: "c2", label: "导出行程摘要", description: "输出只读 Markdown 方便分享", type: "action", kind: "command" },
];

const INITIAL_CRAFT_DOC = `# 京都秋季 5 日慢逛手册

这是一份专注书写本身的 **Craft 风格无框纸面动态笔记**。顶部没有固定工具栏干扰：划选文字即可浮现轻气泡格式条，输入 \`/\` 直接插入标题、待办或引用块。

## 出发前核对清单

- [x] 确认往返航班时刻与关西机场快线
- [x] 整理岚山与东山清晨步行路线
- [ ] 核对同行朋友的饮食偏好与酒店入住时间

> 清晨 07:30 前抵达岚山渡月桥与竹林小径，可以避开 90% 的团队客流，留出从容的拍照与早餐时间。`;

const ASSISTANT_PROMPTS = [
  {
    id: "sum",
    icon: "align-left" as const,
    label: "提炼 3 条核心摘要",
    reply: "本手册覆盖京都 5 日慢逛路线：航班与岚山/东山路线已确认，仅剩同行饮食偏好与入住时间待最后核对。",
  },
  {
    id: "polish",
    icon: "pencil" as const,
    label: "润色行前提醒段落",
    reply: "建议将行前提醒精简为「证件与交通卡」「清晨保暖外套」「离线行程备份」三条，阅读更清爽。",
  },
  {
    id: "todo",
    icon: "check-circle" as const,
    label: "提取未完成待办",
    reply: "当前未完成待办（1 项）：核对同行朋友的饮食偏好与酒店入住时间。",
  },
] as const;

const WORKBENCH_CONTEXT_TABS = [
  { id: "context", label: "关联资料" },
  { id: "artifacts", label: "产物草稿" },
] as const;

const CRAFT_DOC_OUTLINE = [
  { id: "doc-title", label: "京都秋季 5 日慢逛手册", level: 1 as const },
  { id: "doc-check", label: "出发前核对清单", level: 2 as const },
  { id: "doc-tip", label: "岚山错峰步行建议", level: 3 as const },
  { id: "sub-arashiyama", label: "岚山清晨步行路线", level: 2 as const, kind: "subpage" as const },
  { id: "sub-budget", label: "5 日交通与餐宿预算", level: 2 as const, kind: "subpage" as const },
] as const;

export function ComposedDemosView({ route, onOpenCommand, onThemeToggle }: Props) {
  if (route === "demo-g1-chat") {
    return <ShowcaseG1ChatView />;
  }
  if (route === "demo-g2-living-doc") {
    return <ShowcaseG2LivingDocView />;
  }
  if (route === "demo-g3-docs-today") {
    return <ShowcaseG3DocsTodayView />;
  }
  if (route === "demo-g4-canvas-settings") {
    return <ShowcaseG4CanvasAndSettingsView />;
  }
  if (route === "demo-g5-mobile-thumb") {
    return (
      <ShowcaseG5MobileThumbView
        onOpenCommand={onOpenCommand}
        onThemeToggle={onThemeToggle}
      />
    );
  }
  if (route === "demo-today-collections" || route === "demo-governance-collab") {
    return <DemoTodayAndGovView route={route} />;
  }
  if (route === "demo-all-docs" || route === "demo-settings-security") {
    return <DemoAllDocsAndSettingsView route={route} />;
  }

  return <WorkbenchAndCraftView route={route} />;
}

function WorkbenchAndCraftView({
  route,
}: {
  route: Extract<ComposedDemoRouteId, "demo-workbench" | "demo-craft-doc">;
}) {
  const meta = findNavItem(route);

  const [wbSidebarOpen, setWbSidebarOpen] = useState(true);
  const [wbContextOpen, setWbContextOpen] = useState(true);
  const [wbContextTab, setWbContextTab] = useState<"context" | "artifacts">("context");
  const [wbActiveNav, setWbActiveNav] = useState("chat");
  const [wbExecutor, setWbExecutor] = useState("s2-local");
  const [wbComposer, setWbComposer] = useState<ComposerValue>([]);
  const [wbTurns, setWbTurns] = useState<{ q: string; a: string }[]>([]);

  const [docMd, setDocMd] = useState(INITIAL_CRAFT_DOC);
  const [docMode, setDocMode] = useState<"paper" | "source">("paper");
  const [docOutlineOpen, setDocOutlineOpen] = useState(true);
  const [docActiveHeading, setDocActiveHeading] = useState("doc-check");
  const [rightSlotMode, setRightSlotMode] = useState<"inspector" | "assistant" | "closed">(
    "inspector",
  );
  const [docTab, setDocTab] = useState<CraftInspectorTabId>("insert");
  const [docWidth, setDocWidth] = useState<"comfortable" | "wide">("comfortable");
  const [docFont, setDocFont] = useState<CraftPaperFont>("sans");
  const [docBackdrop, setDocBackdrop] = useState<CraftPaperBackdrop>("mist");
  const [docShowOutline, setDocShowOutline] = useState(true);
  const [assistantInput, setAssistantInput] = useState("");
  const [assistantLog, setAssistantLog] = useState<{ q: string; a: string }[]>([]);

  const wbTriggers = useMemo<readonly ComposerTrigger[]>(
    () => [
      { character: "@", items: WB_MENTIONS },
      { character: "/", items: WB_SLASH },
    ],
    [],
  );

  const docStats = useMemo(() => {
    const plain = docMd.replace(/[#>*`[\]-]/g, "").trim();
    const chars = plain.replace(/\s+/g, "").length;
    const lines = docMd.split("\n").filter((l) => l.trim().length > 0).length;
    const todos = (docMd.match(/-\s+\[[ xX]\]/g) ?? []).length;
    return { chars, lines, todos };
  }, [docMd]);

  const askDocAssistant = (q: string, preset?: string) => {
    const trimmed = q.trim();
    if (!trimmed) return;
    setAssistantLog((prev) => [
      ...prev,
      {
        q: trimmed,
        a:
          preset ??
          `已结合当前文档「京都秋季 5 日慢逛手册」（${docStats.chars} 字）整理建议：可直接切回检查器一键插入小节，未经确认绝不改写你的正文。`,
      },
    ]);
    setAssistantInput("");
  };

  if (route === "demo-workbench") {
    return (
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-5 px-6 py-8 sm:px-10">
        <header className="flex flex-wrap items-end justify-between gap-4">
          <div className="flex flex-col gap-1">
            <span className="text-xs text-muted-foreground">{meta.groupLabel} / 01</span>
            <h1 className="m-0 text-2xl font-semibold tracking-tight text-foreground">
              {meta.title}
            </h1>
            <p className="m-0 text-sm text-muted-foreground">{meta.summary}</p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="secondary"
              leading={<Icon name="panel-left" size="xs" />}
              onClick={() => setWbSidebarOpen((o) => !o)}
            >
              {wbSidebarOpen ? "收起左侧栏" : "展开左侧栏"}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              leading={<Icon name="panel-right" size="xs" />}
              onClick={() => setWbContextOpen((o) => !o)}
            >
              {wbContextOpen ? "收起上下文" : "展开上下文"}
            </Button>
          </div>
        </header>

        <section
          data-demo-workbench=""
          className="h-[620px] w-full overflow-hidden rounded-xl border border-border bg-surface-app shadow-xs"
        >
          <SidebarProvider
            contained
            enableShortcut
            open={wbSidebarOpen}
            onOpenChange={setWbSidebarOpen}
            className="h-full"
          >
            <Sidebar collapsible="icon">
              <SidebarHeader className="px-2.5 pt-3 pb-1">
                <div className="flex items-center gap-2.5 px-1 group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:px-0">
                  <SilanLogo variant="cobalt" size={20} decorative />
                  <span className="truncate text-sm font-semibold text-foreground group-data-[collapsible=icon]:hidden">
                    Silan 工作台
                  </span>
                </div>
              </SidebarHeader>

              <SidebarContent>
                <SidebarGroup>
                  <SidebarGroupLabel>日常视图</SidebarGroupLabel>
                  <SidebarGroupContent>
                    <SidebarMenu>
                      {[
                        { id: "today", label: "今日计划", icon: "calendar" as const },
                        { id: "chat", label: "对话协同", icon: "message-square" as const },
                        { id: "docs", label: "全部文档", icon: "book-open" as const },
                        { id: "spaces", label: "空间与权限", icon: "shield-check" as const },
                      ].map((item) => (
                        <SidebarMenuItem key={item.id}>
                          <SidebarMenuButton
                            isActive={wbActiveNav === item.id}
                            tooltip={item.label}
                            onClick={() => setWbActiveNav(item.id)}
                          >
                            <Icon name={item.icon} size="xs" />
                            <span>{item.label}</span>
                          </SidebarMenuButton>
                        </SidebarMenuItem>
                      ))}
                    </SidebarMenu>
                  </SidebarGroupContent>
                </SidebarGroup>

                <SidebarGroup>
                  <SidebarGroupLabel>最近空间</SidebarGroupLabel>
                  <SidebarGroupContent>
                    <SidebarMenu>
                      <SidebarMenuItem>
                        <SidebarMenuButton tooltip="京都秋季旅行">
                          <Icon name="folder" size="xs" />
                          <span>京都秋季旅行</span>
                        </SidebarMenuButton>
                      </SidebarMenuItem>
                      <SidebarMenuItem>
                        <SidebarMenuButton tooltip="公开课学习资料">
                          <Icon name="folder" size="xs" />
                          <span>公开课学习资料</span>
                        </SidebarMenuButton>
                      </SidebarMenuItem>
                    </SidebarMenu>
                  </SidebarGroupContent>
                </SidebarGroup>
              </SidebarContent>

              <SidebarRail />
            </Sidebar>

            <SidebarInset className="flex min-w-0 flex-1 flex-row overflow-hidden bg-background">
              <div className="flex min-w-0 flex-1 flex-col">
                <header className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-border/60 px-4">
                  <div className="flex items-center gap-2">
                    <SidebarTrigger />
                    <span className="truncate text-[13px] font-medium text-foreground">
                      京都秋季 5 日慢逛规划
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <IconButton
                      size="sm"
                      variant="ghost"
                      aria-label={wbContextOpen ? "收起对话上下文面板" : "展开对话上下文面板"}
                      onClick={() => setWbContextOpen((o) => !o)}
                    >
                      <Icon name="panel-right" size="xs" />
                    </IconButton>
                  </div>
                </header>

                <ChatContainerRoot className="min-h-0 flex-1 px-6 py-5">
                  <ChatContainerContent className="mx-auto max-w-2xl gap-4">
                    <div className="flex justify-end">
                      <div className="max-w-md rounded-2xl bg-surface-bubble px-4 py-2.5 text-sm text-foreground">
                        把本机 3 份京都攻略整合成一份步调舒缓的 5 日行程与预算摘要。
                      </div>
                    </div>

                    <div className="flex flex-col gap-3">
                      <Tool
                        defaultOpen={false}
                        toolPart={{
                          type: "已检索 3 份京都旅行笔记并核对预算",
                          state: "output-available",
                          input: {
                            空间: "京都秋季旅行",
                            引用文档: "京都红叶季行程、12 月家庭预算、交通备忘",
                          },
                          output: {
                            行程节奏: "5 日舒缓步行",
                            预估总预算: "¥8,600（留余 ¥600）",
                          },
                        }}
                      />

                      <Markdown>{WORKBENCH_REPLY}</Markdown>

                      <ArtifactCard
                        title="京都 5 日慢逛摘要与预算清单"
                        kind="plan"
                        statusLabel="v2 草稿 · ¥8,600"
                        updatedLabel="已自动留存本机可回滚草稿"
                        excerpt="涵盖岚山清晨步行、东山寺社与宇治半日行程，点击可在右侧面板直接核对并保存为动态笔记。"
                        active={wbContextOpen && wbContextTab === "artifacts"}
                        onOpen={() => {
                          setWbContextOpen(true);
                          setWbContextTab("artifacts");
                        }}
                      />

                      <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <Source href="#wb-kyoto">
                            <SourceTrigger label="1 · 京都红叶季行程" showFavicon />
                            <SourceContent
                              sourceLabel="本地文档"
                              title="京都红叶季行程"
                              description="5 日步行动线与开放时间备忘。"
                            />
                          </Source>
                        </div>
                        <FeedbackBar
                          onCopy={() => {
                            void navigator.clipboard?.writeText(WORKBENCH_REPLY);
                            toastManager.add({ title: "已复制行程摘要", type: "success" });
                          }}
                          onRetry={() => toastManager.add({ title: "已重新整理行程", type: "info" })}
                          onHelpful={() => toastManager.add({ title: "已记录正向反馈", type: "success" })}
                          onNotHelpful={() => toastManager.add({ title: "已记录改进建议", type: "info" })}
                        />
                      </div>
                    </div>

                    {wbTurns.map((t, idx) => (
                      <div key={idx} className="flex flex-col gap-3">
                        <div className="flex justify-end">
                          <div className="max-w-md rounded-2xl bg-surface-bubble px-4 py-2.5 text-sm text-foreground">
                            {t.q}
                          </div>
                        </div>
                        <Markdown>{t.a}</Markdown>
                      </div>
                    ))}
                    <ChatContainerScrollAnchor />
                  </ChatContainerContent>
                </ChatContainerRoot>

                <div className="shrink-0 px-6 pb-4 pt-2">
                  <div className="mx-auto max-w-2xl">
                    <Composer
                      value={wbComposer}
                      onValueChange={setWbComposer}
                      triggers={wbTriggers}
                      onSubmit={() => {
                        const text = getComposerText(wbComposer).trim();
                        if (!text) return;
                        setWbTurns((prev) => [
                          ...prev,
                          {
                            q: text,
                            a: `已记录你的补充要求「${text}」，并同步更新本机草稿；外部发送前会再次征询确认。`,
                          },
                        ]);
                        setWbComposer([]);
                      }}
                    >
                      <ComposerInput placeholder="继续追问，输入 @ 引用文档或 / 唤起快捷指令…" />
                      <ComposerPopup>
                        <ComposerList>
                          {(item) => (
                            <ComposerItem key={item.id} value={item}>
                              <span className="text-sm font-medium">{item.label}</span>
                            </ComposerItem>
                          )}
                        </ComposerList>
                      </ComposerPopup>
                      <ComposerActions>
                        <ComposerActionGroup>
                          <IconButton
                            size="sm"
                            variant="ghost"
                            aria-label="添加本地附件"
                            tooltip="添加本地附件"
                            className="size-6.5"
                            onClick={() => toastManager.add({ title: "选择本机附件", type: "info" })}
                          >
                            <Icon name="plus" size="xs" />
                          </IconButton>
                          <button
                            type="button"
                            onClick={() =>
                              setWbComposer((prev) => [...prev, { type: "text", text: "@" }])
                            }
                            className="inline-flex h-6.5 cursor-pointer items-center rounded-md px-1.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                          >
                            @ 引用
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setWbComposer((prev) => [...prev, { type: "text", text: "/" }])
                            }
                            className="inline-flex h-6.5 cursor-pointer items-center rounded-md px-1.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                          >
                            / 指令
                          </button>
                          <span className="mx-0.5 h-3.5 w-px bg-border" aria-hidden="true" />
                          <ModelSelector
                            value={wbExecutor}
                            onValueChange={(next) => {
                              setWbExecutor(next);
                              toastManager.add({ title: `已切换执行器：${next}`, type: "info" });
                            }}
                            side="top"
                          />
                        </ComposerActionGroup>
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
              </div>

              <RightInspector
                open={wbContextOpen}
                aria-label="对话上下文与产物面板"
                widthClassName="w-72"
              >
                <RightInspectorHeader
                  closeLabel="收起对话上下文面板"
                  onClose={() => setWbContextOpen(false)}
                >
                  <RightInspectorTabs
                    items={WORKBENCH_CONTEXT_TABS}
                    value={wbContextTab}
                    onValueChange={setWbContextTab}
                    aria-label="对话上下文页签"
                  />
                </RightInspectorHeader>

                <RightInspectorBody>
                  {wbContextTab === "context" ? (
                    <>
                      <RightInspectorSection title="已引用本机资料">
                        <RightInspectorAction
                          icon={<Icon name="file-text" size="xs" />}
                          label="京都红叶季行程"
                          trailing="刚刚"
                          onClick={() =>
                            toastManager.add({ title: "打开文档：京都红叶季行程", type: "info" })
                          }
                        />
                        <RightInspectorAction
                          icon={<Icon name="file-text" size="xs" />}
                          label="12 月家庭预算"
                          trailing="昨天"
                          onClick={() =>
                            toastManager.add({ title: "打开文档：12 月家庭预算", type: "info" })
                          }
                        />
                        <RightInspectorAction
                          icon={<Icon name="book-open" size="xs" />}
                          label="关西交通卡备忘"
                          trailing="3 天前"
                          onClick={() =>
                            toastManager.add({ title: "打开文档：关西交通卡备忘", type: "info" })
                          }
                        />
                      </RightInspectorSection>

                      <Separator />

                      <RightInspectorSection title="本轮执行边界">
                        <RightInspectorRow
                          icon={<Icon name="folder" size="xs" />}
                          label="所在空间"
                          value="京都秋季旅行"
                        />
                        <RightInspectorRow
                          icon={<Icon name="shield-check" size="xs" />}
                          label="权限范围"
                          value="仅本机只读"
                        />
                        <RightInspectorRow
                          icon={<Icon name="lock" size="xs" />}
                          label="外部发送"
                          value="0 次"
                        />
                      </RightInspectorSection>
                    </>
                  ) : (
                    <>
                      <RightInspectorSection title="已生成草稿产物">
                        <div className="flex flex-col gap-2 rounded-[10px] border border-border/70 bg-background p-3 dark:bg-card">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[13px] font-medium text-foreground">
                              京都 5 日慢逛摘要
                            </span>
                            <span className="font-mono text-[11px] text-muted-foreground">¥8,600</span>
                          </div>
                          <p className="m-0 text-xs leading-relaxed text-muted-foreground">
                            涵盖岚山清晨步行、东山寺社与宇治半日行程，已自动留存本机可回滚草稿。
                          </p>
                        </div>
                      </RightInspectorSection>

                      <RightInspectorSection title="快捷动作">
                        <RightInspectorAction
                          icon={<Icon name="book-open" size="xs" />}
                          label="保存为动态笔记"
                          onClick={() =>
                            toastManager.add({ title: "已保存至「京都秋季旅行」", type: "success" })
                          }
                        />
                        <RightInspectorAction
                          icon={<Icon name="copy" size="xs" />}
                          label="复制为 Markdown"
                          trailing="⌘⇧C"
                          onClick={() => {
                            void navigator.clipboard?.writeText(WORKBENCH_REPLY);
                            toastManager.add({ title: "已复制行程摘要", type: "success" });
                          }}
                        />
                      </RightInspectorSection>
                    </>
                  )}
                </RightInspectorBody>
              </RightInspector>
            </SidebarInset>
          </SidebarProvider>
        </section>
      </div>
    );
  }

  const activeBackdrop =
    CRAFT_PAPER_BACKDROPS.find((b) => b.id === docBackdrop) ?? CRAFT_PAPER_BACKDROPS[0]!;

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-5 px-6 py-8 sm:px-10">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-col gap-1">
          <span className="text-xs text-muted-foreground">{meta.groupLabel} / 02</span>
          <h1 className="m-0 text-2xl font-semibold tracking-tight text-foreground">
            {meta.title}
          </h1>
          <p className="m-0 text-sm text-muted-foreground">{meta.summary}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="secondary"
            leading={<Icon name="panel-left" size="xs" />}
            onClick={() => setDocOutlineOpen((o) => !o)}
          >
            {docOutlineOpen ? "收起大纲" : "展开大纲"}
          </Button>
          <SegmentedControl
            aria-label="文档视图"
            size="sm"
            value={docMode}
            onValueChange={(v) => setDocMode(v as "paper" | "source")}
          >
            <SegmentedControl.Item value="paper">纸面编辑</SegmentedControl.Item>
            <SegmentedControl.Item value="source">Markdown</SegmentedControl.Item>
          </SegmentedControl>

          <SegmentedControl
            aria-label="右侧面板模式"
            size="sm"
            value={rightSlotMode}
            onValueChange={(v) => setRightSlotMode(v as "inspector" | "assistant" | "closed")}
          >
            <SegmentedControl.Item value="inspector">检查器</SegmentedControl.Item>
            <SegmentedControl.Item value="assistant">文档助手</SegmentedControl.Item>
            <SegmentedControl.Item value="closed">专注隐藏</SegmentedControl.Item>
          </SegmentedControl>
        </div>
      </header>

      <section
        data-demo-craft-doc=""
        className="flex h-[640px] w-full overflow-hidden rounded-xl border border-border bg-surface-app shadow-xs"
      >
        {docOutlineOpen ? (
          <aside
            aria-label="左侧文档大纲"
            className="hidden w-[228px] shrink-0 flex-col border-r border-border/75 bg-surface-subtle/75 p-3 lg:flex"
          >
            <div className="mb-3 flex flex-col gap-0.5 px-2 pt-0.5">
              <span className="truncate text-[13px] font-semibold text-foreground">
                京都秋季 5 日慢逛手册
              </span>
              <span className="text-[11px] text-muted-foreground">刚刚编辑 · {docStats.chars} 字</span>
            </div>
            <DocumentOutline
              title="目录与子页"
              items={CRAFT_DOC_OUTLINE}
              activeId={docActiveHeading}
              onSelect={(id) => {
                setDocActiveHeading(id);
                const hit = CRAFT_DOC_OUTLINE.find((item) => item.id === id);
                if (hit) toastManager.add({ title: `定位至「${hit.label}」`, type: "info" });
              }}
            />
          </aside>
        ) : null}

        <ResizablePanelGroup orientation="horizontal" className="min-w-0 flex-1">
          <ResizablePanel defaultSize={rightSlotMode === "closed" ? "100%" : "68%"} minSize="48%">
            <div
              data-craft-backdrop=""
              className={`flex h-full flex-col overflow-y-auto p-6 transition-colors sm:p-8 ${activeBackdrop.className}`}
            >
              <article
                data-craft-paper=""
                className={`mx-auto flex w-full flex-1 flex-col rounded-2xl bg-background px-7 py-7 shadow-md transition-all sm:px-10 sm:py-9 dark:border dark:border-white/8 dark:bg-card ${
                  docWidth === "wide" ? "max-w-3xl" : "max-w-xl"
                } ${docFont === "mono" ? "font-mono" : docFont === "serif" ? "font-serif" : ""}`}
              >
                {docShowOutline ? (
                  <div className="mb-5 flex items-center justify-between text-xs text-muted-foreground">
                    <span className="inline-flex items-center gap-1.5">
                      <Icon name="folder" size="xs" />
                      <span>京都秋季旅行</span>
                      <span>/</span>
                      <span className="text-foreground">动态笔记</span>
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <Icon name="lock" size="xs" />
                      <span>本机自动保存</span>
                    </span>
                  </div>
                ) : null}

                {docMode === "paper" ? (
                  <Editor
                    format="markdown"
                    value={docMd}
                    onValueChange={setDocMd}
                    labels={SILAN_EDITOR_LABELS}
                    placeholder="直接书写，或输入 / 唤起命令菜单…"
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
                  <Textarea
                    value={docMd}
                    onChange={(e) => setDocMd(e.target.value)}
                    rows={15}
                    className="font-mono text-xs leading-relaxed"
                    aria-label="Markdown 源码"
                  />
                )}

                <div className="mt-auto grid gap-2.5 border-t border-border/60 pt-5 sm:grid-cols-2">
                  <button
                    type="button"
                    onClick={() => toastManager.add({ title: "打开子页：岚山清晨路线", type: "info" })}
                    className="flex cursor-pointer items-center gap-3 rounded-xl border border-border/60 bg-surface-subtle/80 px-3.5 py-2.5 text-left transition-colors hover:border-border hover:bg-surface-app"
                  >
                    <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg border border-border/60 bg-background text-foreground/75">
                      <Icon name="clock" size="sm" />
                    </span>
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium text-foreground">
                        岚山清晨步行路线
                      </span>
                      <span className="block truncate text-xs text-muted-foreground">
                        07:30 竹林与渡月桥
                      </span>
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => toastManager.add({ title: "打开子页：5 日交通预算表", type: "info" })}
                    className="flex cursor-pointer items-center gap-3 rounded-xl border border-border/60 bg-surface-subtle/80 px-3.5 py-2.5 text-left transition-colors hover:border-border hover:bg-surface-app"
                  >
                    <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg border border-border/60 bg-background text-foreground/75">
                      <Icon name="file-text" size="sm" />
                    </span>
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium text-foreground">
                        5 日交通与餐宿预算
                      </span>
                      <span className="block truncate text-xs text-muted-foreground">
                        合计预估 ¥8,600
                      </span>
                    </span>
                  </button>
                </div>
              </article>
            </div>
          </ResizablePanel>

          {rightSlotMode !== "closed" ? (
            <>
              <ResizableHandle withHandle />
              <ResizablePanel defaultSize="32%" minSize="26%" maxSize="44%">
                {rightSlotMode === "inspector" ? (
                  <CraftInspectorPanel
                    open
                    onClose={() => setRightSlotMode("closed")}
                    activeTab={docTab}
                    onTabChange={setDocTab}
                    paperWidth={docWidth}
                    onPaperWidthChange={setDocWidth}
                    paperFont={docFont}
                    onPaperFontChange={setDocFont}
                    paperBackdrop={docBackdrop}
                    onPaperBackdropChange={setDocBackdrop}
                    showOutline={docShowOutline}
                    onShowOutlineChange={setDocShowOutline}
                    stats={docStats}
                    locationLabel="京都秋季旅行"
                    onInsertBlock={(snippet, label) => {
                      setDocMd((prev) => `${prev.trimEnd()}\n\n${snippet}`);
                      toastManager.add({ title: `已向纸面插入「${label}」`, type: "success" });
                    }}
                    onCopyMarkdown={() => {
                      void navigator.clipboard?.writeText(docMd);
                      toastManager.add({ title: "已复制 Markdown 正文", type: "success" });
                    }}
                    onResetNote={() => {
                      setDocMd(INITIAL_CRAFT_DOC);
                      toastManager.add({ title: "已恢复示例正文", type: "info" });
                    }}
                    widthClassName="w-full"
                    className="border-l-0"
                  />
                ) : (
                  <RightInspector
                    open
                    aria-label="文档轻浮助手"
                    widthClassName="w-full"
                    className="border-l-0"
                  >
                    <RightInspectorHeader onClose={() => setRightSlotMode("closed")}>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setRightSlotMode("inspector")}
                          className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                        >
                          <Icon name="arrow-left" size="xs" />
                          <span>返回检查器</span>
                        </button>
                        <span className="text-xs font-semibold text-foreground">文档助手</span>
                      </div>
                    </RightInspectorHeader>

                    <RightInspectorBody className="justify-between">
                      <div className="flex flex-col gap-3">
                        {assistantLog.length === 0 ? (
                          <div className="flex flex-col gap-1 pt-1">
                            <span className="px-2 pb-1 text-[11px] font-medium text-muted-foreground">
                              快捷建议
                            </span>
                            {ASSISTANT_PROMPTS.map((item) => (
                              <PromptSuggestion
                                key={item.id}
                                layout="list"
                                icon={<Icon name={item.icon} size="xs" />}
                                onClick={() => askDocAssistant(item.label, item.reply)}
                              >
                                {item.label}
                              </PromptSuggestion>
                            ))}
                          </div>
                        ) : (
                          <div className="flex flex-col gap-3">
                            {assistantLog.map((entry, idx) => (
                              <div
                                key={idx}
                                className="flex flex-col gap-1.5 rounded-xl bg-background p-3 shadow-xs dark:bg-card"
                              >
                                <span className="text-xs font-medium text-foreground">
                                  {entry.q}
                                </span>
                                <span className="text-xs leading-relaxed text-muted-foreground">
                                  {entry.a}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      <form
                        className="flex flex-col gap-2 rounded-[14px] border border-input bg-background p-2.5 shadow-composer dark:bg-card"
                        onSubmit={(e) => {
                          e.preventDefault();
                          askDocAssistant(assistantInput);
                        }}
                      >
                        <div className="flex items-center gap-1.5">
                          <span className="inline-flex h-6 items-center gap-1.5 rounded-[6px] bg-muted px-2 text-[11px] font-medium text-foreground">
                            <Icon name="file-text" size="xs" className="text-muted-foreground" />
                            <span className="max-w-44 truncate">京都秋季 5 日慢逛手册</span>
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <input
                            type="text"
                            value={assistantInput}
                            onChange={(e) => setAssistantInput(e.target.value)}
                            placeholder="围绕当前文档提问…"
                            aria-label="向文档助手提问"
                            className="h-7 min-w-0 flex-1 border-0 bg-transparent px-1 text-xs text-foreground placeholder:text-muted-foreground outline-none"
                          />
                          <IconButton
                            size="sm"
                            variant="primary"
                            shape="circle"
                            type="submit"
                            aria-label="发送"
                          >
                            <Icon name="arrow-up" size="xs" />
                          </IconButton>
                        </div>
                      </form>
                    </RightInspectorBody>
                  </RightInspector>
                )}
              </ResizablePanel>
            </>
          ) : null}
        </ResizablePanelGroup>
      </section>
    </div>
  );
}
