import { SilanLogo } from "@silan/ui/brand";
import {
  Badge,
  Button,
  Collapsible,
  CollapsiblePanel,
  CollapsibleTrigger,
  Icon,
  Kbd,
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
  SegmentedControl,
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  SidebarProvider,
  SidebarRail,
  SidebarSeparator,
  SidebarTrigger,
  toastManager,
} from "@silan/ui/components";
import { useState } from "react";
import { AtomicDocStage } from "../components/AtomicDocStage.tsx";
import {
  CRAFT_PAPER_BACKDROPS,
  CraftInspectorPanel,
  type CraftInspectorTabId,
  type CraftPaperBackdrop,
  type CraftPaperFont,
} from "../components/CraftInspectorContent.tsx";
import { getAtomDoc } from "../docs/index.ts";
import { findNavItem, type NavigationAtomRouteId } from "../nav-catalog.ts";

interface Props {
  route: NavigationAtomRouteId;
  theme: "light" | "dark";
}

const PRIMARY_NAV = [
  { id: "today", label: "今日计划", icon: "calendar" as const, shortcut: "⌘1" },
  { id: "chat", label: "对话与协作", icon: "message-square" as const, shortcut: "⌘2" },
  { id: "docs", label: "全部文档", icon: "book-open" as const, shortcut: "⌘3" },
  { id: "inbox", label: "待确认事项", icon: "inbox" as const, shortcut: "⌘4" },
] as const;

const SPACES = [
  { id: "travel", label: "京都秋季旅行", docs: ["5 日步行路线", "交通预算表"] },
  { id: "reading", label: "建筑与设计阅读", docs: ["模式语言摘录", "书房收纳灵感"] },
] as const;

export function AtomsNavigationView({ route, theme }: Props) {
  const meta = findNavItem(route);
  const doc = getAtomDoc(route);

  // Sidebar live interactive state (strictly single active item)
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [activeNav, setActiveNav] = useState<string>("today");
  const [activeDoc, setActiveDoc] = useState<string | null>(null);

  // RightInspector live interactive state
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [inspectorTab, setInspectorTab] = useState<CraftInspectorTabId>("insert");
  const [paperWidth, setPaperWidth] = useState<"comfortable" | "wide">("comfortable");
  const [paperFont, setPaperFont] = useState<CraftPaperFont>("sans");
  const [paperBackdrop, setPaperBackdrop] = useState<CraftPaperBackdrop>("mist");
  const [showOutline, setShowOutline] = useState(true);
  const [insertedLog, setInsertedLog] = useState<string[]>([
    "二级标题：今日阅读重点",
    "待办清单：核对 5 日行程预算",
  ]);

  if (route === "atom-sidebar") {
    return (
      <AtomicDocStage
        category={meta.groupLabel}
        title={meta.title}
        subtitle={meta.subtitle}
        summary={meta.summary}
        doc={doc}
        theme={theme}
        flush
        controls={
          <SegmentedControl
            aria-label="侧边栏展开或收起态"
            size="sm"
            value={sidebarOpen ? "expanded" : "collapsed"}
            onValueChange={(v) => setSidebarOpen(v === "expanded")}
          >
            <SegmentedControl.Item value="expanded">展开态 (248px)</SegmentedControl.Item>
            <SegmentedControl.Item value="collapsed">图标轨收起态 (54px)</SegmentedControl.Item>
          </SegmentedControl>
        }
      >
        <div
          data-sidebar-demo=""
          className="h-[460px] w-full overflow-hidden rounded-xl border border-border bg-surface-app shadow-xs/5"
        >
          <SidebarProvider
            contained
            enableShortcut
            open={sidebarOpen}
            onOpenChange={setSidebarOpen}
            className="h-full"
          >
            <Sidebar collapsible="icon">
              <SidebarHeader className="px-2.5 pt-3 pb-1">
                <div className="flex items-center gap-2.5 px-1 group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:px-0">
                  <SilanLogo variant="cobalt" size={22} decorative />
                  <div className="min-w-0 flex-1 group-data-[collapsible=icon]:hidden">
                    <div className="truncate text-sm font-semibold text-foreground">个人工作区</div>
                    <div className="truncate text-[11px] text-muted-foreground">本机离线可用</div>
                  </div>
                </div>
              </SidebarHeader>

              <SidebarContent>
                <SidebarGroup>
                  <SidebarGroupLabel>工作台</SidebarGroupLabel>
                  <SidebarGroupContent>
                    <SidebarMenu>
                      {PRIMARY_NAV.map((item) => (
                        <SidebarMenuItem key={item.id}>
                          <SidebarMenuButton
                            isActive={activeDoc === null && activeNav === item.id}
                            tooltip={`${item.label} · ${item.shortcut}`}
                            onClick={() => {
                              setActiveNav(item.id);
                              setActiveDoc(null);
                            }}
                          >
                            <Icon name={item.icon} size="xs" />
                            <span>{item.label}</span>
                          </SidebarMenuButton>
                        </SidebarMenuItem>
                      ))}
                    </SidebarMenu>
                  </SidebarGroupContent>
                </SidebarGroup>

                <SidebarSeparator />

                <SidebarGroup>
                  <SidebarGroupLabel>个人空间</SidebarGroupLabel>
                  <SidebarGroupContent>
                    <SidebarMenu>
                      {SPACES.map((space) => (
                        <Collapsible key={space.id} defaultOpen>
                          <SidebarMenuItem>
                            <CollapsibleTrigger
                              render={
                                <SidebarMenuButton tooltip={space.label}>
                                  <Icon name="folder" size="xs" />
                                  <span>{space.label}</span>
                                </SidebarMenuButton>
                              }
                            />
                            <CollapsiblePanel>
                              <SidebarMenuSub>
                                {space.docs.map((d) => (
                                  <SidebarMenuSubItem key={d}>
                                    <SidebarMenuSubButton
                                      isActive={activeDoc === d}
                                      onClick={() => {
                                        setActiveDoc(d);
                                        setActiveNav("");
                                      }}
                                    >
                                      <span>{d}</span>
                                    </SidebarMenuSubButton>
                                  </SidebarMenuSubItem>
                                ))}
                              </SidebarMenuSub>
                            </CollapsiblePanel>
                          </SidebarMenuItem>
                        </Collapsible>
                      ))}
                    </SidebarMenu>
                  </SidebarGroupContent>
                </SidebarGroup>
              </SidebarContent>

              <SidebarFooter className="border-t border-sidebar-border/70 p-2">
                <SidebarMenu>
                  <SidebarMenuItem>
                    <SidebarMenuButton
                      tooltip="切换侧边栏 · ⌘B"
                      onClick={() => setSidebarOpen((o) => !o)}
                    >
                      <Icon name="panel-left" size="xs" />
                      <span>{sidebarOpen ? "收起为图标轨" : "展开侧边栏"}</span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                  <SidebarMenuItem>
                    <SidebarMenuButton
                      tooltip="本机偏好设置"
                      onClick={() => toastManager.add({ title: "打开偏好设置", type: "info" })}
                    >
                      <Icon name="settings" size="xs" />
                      <span>偏好设置</span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                </SidebarMenu>
              </SidebarFooter>
              <SidebarRail />
            </Sidebar>

            <SidebarInset className="flex flex-col bg-background">
              <header className="flex h-12 shrink-0 items-center justify-between border-b border-border/70 px-4">
                <div className="flex items-center gap-2.5">
                  <SidebarTrigger />
                  <span className="text-sm font-medium text-foreground">
                    {activeDoc ?? PRIMARY_NAV.find((n) => n.id === activeNav)?.label ?? "全部文档"}
                  </span>
                  <Badge variant="soft" tone="neutral" size="sm">
                    {sidebarOpen ? "展开态" : "图标轨态"}
                  </Badge>
                </div>
                <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                  快捷切换 <Kbd>⌘</Kbd> <Kbd>B</Kbd>
                </span>
              </header>

              <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
                <div className="text-base font-semibold text-foreground">
                  {sidebarOpen
                    ? "展开态：清晰展示空间层级与折叠文档树"
                    : "收起态：54px 极细居中图标轨，悬停任意图标自动浮现中文 Tooltip"}
                </div>
                <p className="m-0 max-w-md text-xs leading-relaxed text-muted-foreground">
                  点击左上角切换钮、底部收起钮、分割边线或按 ⌘B，实时体验展开态与极细图标轨的顺滑过渡。当前选中：
                  {activeDoc ?? PRIMARY_NAV.find((n) => n.id === activeNav)?.label ?? "今日计划"}。
                </p>
                <Button
                  size="sm"
                  variant="primary"
                  onClick={() => setSidebarOpen((o) => !o)}
                >
                  {sidebarOpen ? "立刻收起为图标轨" : "展开完整侧边栏"}
                </Button>
              </div>
            </SidebarInset>
          </SidebarProvider>
        </div>
      </AtomicDocStage>
    );
  }

  if (route === "atom-right-inspector") {
    return (
      <AtomicDocStage
        category={meta.groupLabel}
        title={meta.title}
        subtitle={meta.subtitle}
        summary={meta.summary}
        doc={doc}
        theme={theme}
        flush
        controls={
          <div className="flex items-center gap-2">
            <SegmentedControl
              aria-label="检查器页签预览"
              size="sm"
              value={inspectorTab}
              onValueChange={(v) => {
                setInspectorTab(v as CraftInspectorTabId);
                setInspectorOpen(true);
              }}
            >
              <SegmentedControl.Item value="insert">插入</SegmentedControl.Item>
              <SegmentedControl.Item value="format">格式</SegmentedControl.Item>
              <SegmentedControl.Item value="style">样式</SegmentedControl.Item>
              <SegmentedControl.Item value="info">信息</SegmentedControl.Item>
            </SegmentedControl>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => setInspectorOpen((o) => !o)}
            >
              {inspectorOpen ? "收起检查器" : "展开检查器"}
            </Button>
          </div>
        }
      >
        <div
          data-right-inspector-demo=""
          className="h-[540px] w-full overflow-hidden rounded-xl border border-border bg-surface-app shadow-xs"
        >
          <ResizablePanelGroup orientation="horizontal">
            <ResizablePanel defaultSize="64%" minSize="42%">
              <div
                className={`flex h-full flex-col p-5 transition-colors sm:p-6 ${
                  (CRAFT_PAPER_BACKDROPS.find((b) => b.id === paperBackdrop) ??
                    CRAFT_PAPER_BACKDROPS[0]!).className
                }`}
              >
                <div className="mb-3 flex items-center justify-between">
                  <span className="text-xs font-medium text-muted-foreground">
                    纸面联动区（{paperWidth === "wide" ? "宽幅" : "标准"} ·{" "}
                    {paperFont === "mono" ? "等宽" : paperFont === "serif" ? "阅读感" : "无衬线"}）
                  </span>
                  {!inspectorOpen ? (
                    <Button size="sm" variant="secondary" onClick={() => setInspectorOpen(true)}>
                      重新打开右侧检查器
                    </Button>
                  ) : null}
                </div>

                <div
                  className={`mx-auto flex w-full flex-1 flex-col gap-3 rounded-2xl bg-background p-6 shadow-md transition-all dark:border dark:border-white/8 dark:bg-card ${
                    paperWidth === "wide" ? "max-w-full" : "max-w-md"
                  } ${paperFont === "mono" ? "font-mono" : paperFont === "serif" ? "font-serif" : ""}`}
                >
                  {showOutline ? (
                    <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                      <Icon name="folder" size="xs" />
                      <span>阅读与计划</span>
                      <span>/</span>
                      <span className="text-foreground">本周思考与摘录</span>
                    </div>
                  ) : null}
                  <h3 className="m-0 text-lg font-semibold text-foreground">
                    Craft 风格纯白纸面与右侧检查器
                  </h3>
                  <p className="m-0 text-xs leading-relaxed text-muted-foreground">
                    点击右侧「插入」胶囊可即时向下方追加内容块；切到「样式」切换宽幅、字体、底纸与导航开关，左侧纸面同步变化；中间发丝手柄可自由拖拽调宽。
                  </p>
                  <div className="mt-2 flex flex-col gap-1.5 border-t border-border/70 pt-3">
                    <span className="text-[11px] font-medium text-muted-foreground">最近插入记录</span>
                    {insertedLog.slice(-4).map((entry, i) => (
                      <div
                        key={`${entry}-${i}`}
                        className="rounded-lg bg-surface-subtle px-3 py-1.5 text-xs text-foreground"
                      >
                        {entry}
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </ResizablePanel>

            {inspectorOpen ? (
              <>
                <ResizableHandle withHandle />
                <ResizablePanel defaultSize="36%" minSize="28%" maxSize="48%">
                  <CraftInspectorPanel
                    open={inspectorOpen}
                    onClose={() => setInspectorOpen(false)}
                    activeTab={inspectorTab}
                    onTabChange={setInspectorTab}
                    paperWidth={paperWidth}
                    onPaperWidthChange={setPaperWidth}
                    paperFont={paperFont}
                    onPaperFontChange={setPaperFont}
                    paperBackdrop={paperBackdrop}
                    onPaperBackdropChange={setPaperBackdrop}
                    showOutline={showOutline}
                    onShowOutlineChange={setShowOutline}
                    onInsertBlock={(_snippet, label) => {
                      setInsertedLog((prev) => [...prev, `已插入：${label}`]);
                      toastManager.add({ title: `已向纸面插入「${label}」`, type: "success" });
                    }}
                    widthClassName="w-full"
                    className="border-l-0"
                  />
                </ResizablePanel>
              </>
            ) : null}
          </ResizablePanelGroup>
        </div>
      </AtomicDocStage>
    );
  }

  return (
    <AtomicDocStage
      category={meta.groupLabel}
      title={meta.title}
      subtitle={meta.subtitle}
      summary={meta.summary}
      doc={doc}
      theme={theme}
      flush
    >
      <div className="h-72 w-full overflow-hidden rounded-xl border border-border bg-surface-app shadow-xs/5">
        <ResizablePanelGroup orientation="horizontal">
          <ResizablePanel defaultSize="24%" minSize="16%">
            <div className="flex h-full flex-col gap-1.5 p-4">
              <span className="px-2 text-[11px] font-medium text-muted-foreground">空间目录</span>
              <div className="rounded-[7px] bg-fill-active px-2.5 py-1.5 text-xs font-medium text-foreground">
                京都秋季 5 日行程清单
              </div>
              <div className="rounded-[7px] px-2.5 py-1.5 text-xs text-muted-foreground">
                交通周游券对比
              </div>
              <div className="rounded-[7px] px-2.5 py-1.5 text-xs text-muted-foreground">
                行前必备物品
              </div>
            </div>
          </ResizablePanel>
          <ResizableHandle withHandle />
          <ResizablePanel defaultSize="52%" minSize="30%">
            <div className="flex h-full flex-col justify-between bg-background p-6">
              <div className="flex flex-col gap-2">
                <span className="text-xs font-medium text-muted-foreground">主画布</span>
                <h3 className="m-0 text-base font-semibold text-foreground">
                  拖拽发丝手柄自由调整栏宽
                </h3>
                <p className="m-0 text-xs leading-relaxed text-muted-foreground">
                  同时支持焦点定位手柄后使用键盘左右方向键微调，适合桌面三栏工作台。
                </p>
              </div>
              <span className="text-[11px] text-muted-foreground">最小宽度保护防止内容坍塌</span>
            </div>
          </ResizablePanel>
          <ResizableHandle withHandle />
          <ResizablePanel defaultSize="24%" minSize="16%">
            <div className="flex h-full flex-col gap-2 p-4">
              <span className="px-2 text-[11px] font-medium text-muted-foreground">大纲速览</span>
              <div className="flex flex-col gap-1 px-2 text-xs text-muted-foreground">
                <span>· 第 1 天：岚山清晨</span>
                <span>· 第 2 天：东山寺社</span>
                <span>· 预算与交通汇总</span>
              </div>
            </div>
          </ResizablePanel>
        </ResizablePanelGroup>
      </div>
    </AtomicDocStage>
  );
}
