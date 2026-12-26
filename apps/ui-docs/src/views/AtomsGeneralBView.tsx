import {
  Accordion,
  AccordionItem,
  AccordionPanel,
  AccordionTrigger,
  Alert,
  AlertDescription,
  AlertTitle,
  Avatar,
  AvatarFallback,
  Badge,
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
  Button,
  Calendar,
  Card,
  CardDescription,
  CardFooter,
  CardHeader,
  CardPanel,
  CardTitle,
  Collapsible,
  CollapsiblePanel,
  CollapsibleTrigger,
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
  CommandPanel,
  ContentCard,
  ContextMenu,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  Frame,
  FrameDescription,
  FrameHeader,
  FramePanel,
  FrameTitle,
  Group,
  GroupSeparator,
  Icon,
  Kbd,
  Menu,
  Pagination,
  PaginationContent,
  PaginationItem,
  PaginationLink,
  PaginationNext,
  PaginationPrevious,
  SegmentedControl,
  Skeleton,
  Spinner,
  StatusDot,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Tabs,
  ToggleGroup,
  ToggleGroupItem,
  Toolbar,
  ToolbarButton,
  ToolbarGroup,
  ToolbarSeparator,
  Tooltip,
  formatCalendarDate,
  toastManager,
} from "@silan/ui/components";
import { useState } from "react";
import { AtomicDocStage } from "../components/AtomicDocStage.tsx";
import { getAtomDoc } from "../docs/index.ts";
import { findNavItem, type GeneralAtomRouteId } from "../nav-catalog.ts";

export type GeneralAtomBRouteId = Extract<
  GeneralAtomRouteId,
  | "atom-menu"
  | "atom-tooltip"
  | "atom-tabs"
  | "atom-card-frame"
  | "atom-badge-avatar"
  | "atom-alert-toast"
  | "atom-accordion"
  | "atom-table-pagination"
  | "atom-breadcrumb-empty"
  | "atom-calendar"
  | "atom-command-toolbar"
>;

const COMMAND_ITEMS = [
  { value: "new-note", label: "新建动态笔记", hint: "⌘N" },
  { value: "today", label: "打开今日计划", hint: "⌘T" },
  { value: "search-space", label: "检索全部空间", hint: "⌘⇧F" },
  { value: "export-md", label: "导出为 Markdown", hint: "⌘E" },
];

interface Props {
  route: GeneralAtomBRouteId;
  theme: "light" | "dark";
  onOpenCommand: () => void;
}

export function AtomsGeneralBView({ route, theme, onOpenCommand }: Props) {
  const meta = findNavItem(route);
  const doc = getAtomDoc(route);

  const [segVal, setSegVal] = useState("today");
  const [page, setPage] = useState(1);
  const [date, setDate] = useState<Date | undefined>(new Date(2026, 11, 26));

  if (route === "atom-menu") {
    return (
      <AtomicDocStage
        category={meta.groupLabel}
        title={meta.title}
        subtitle={meta.subtitle}
        summary={meta.summary}
        doc={doc}
        theme={theme}
      >
        <div className="flex flex-wrap items-center justify-center gap-6">
          <Menu.Root>
            <Menu.Trigger render={<Button variant="secondary">打开操作菜单 Menu</Button>} />
            <Menu.Portal>
              <Menu.Content>
                <Menu.Group>
                  <Menu.GroupLabel>文档操作</Menu.GroupLabel>
                  <Menu.Item
                    leading={<Icon name="copy" size="xs" />}
                    shortcut="⌘C"
                    onClick={() => toastManager.add({ title: "已复制 Markdown", type: "success" })}
                  >
                    复制 Markdown
                  </Menu.Item>
                  <Menu.CheckboxItem defaultChecked>置顶到侧栏</Menu.CheckboxItem>
                </Menu.Group>
                <Menu.Separator />
                <Menu.Item tone="danger" leading={<Icon name="trash-2" size="xs" />}>
                  移至废纸篓
                </Menu.Item>
              </Menu.Content>
            </Menu.Portal>
          </Menu.Root>

          <ContextMenu.Root>
            <ContextMenu.Trigger>
              <div className="flex h-28 w-64 cursor-context-menu items-center justify-center rounded-xl border border-dashed border-input bg-background px-4 text-center text-xs text-muted-foreground">
                在此区域右键点击，唤起 ContextMenu 上下文菜单
              </div>
            </ContextMenu.Trigger>
            <ContextMenu.Portal>
              <ContextMenu.Content>
                <ContextMenu.Item leading={<Icon name="pencil" size="xs" />}>重命名文档</ContextMenu.Item>
                <ContextMenu.Item leading={<Icon name="copy" size="xs" />}>创建副本</ContextMenu.Item>
                <ContextMenu.Separator />
                <ContextMenu.Item tone="danger" leading={<Icon name="trash-2" size="xs" />}>
                  移至废纸篓
                </ContextMenu.Item>
              </ContextMenu.Content>
            </ContextMenu.Portal>
          </ContextMenu.Root>
        </div>
      </AtomicDocStage>
    );
  }

  if (route === "atom-tooltip") {
    return (
      <AtomicDocStage
        category={meta.groupLabel}
        title={meta.title}
        subtitle={meta.subtitle}
        summary={meta.summary}
        doc={doc}
        theme={theme}
      >
        <div className="flex flex-wrap items-center justify-center gap-4">
          <Tooltip content="折叠或展开主侧边栏" shortcut="⌘B" side="top">
            <Button variant="secondary">上方提示（Top）</Button>
          </Tooltip>
          <Tooltip content="打开全局命令面板" shortcut="⌘K" side="right">
            <Button variant="secondary">右侧提示（Right）</Button>
          </Tooltip>
          <Tooltip content="快速切换到今日计划" shortcut="⌘T" side="bottom">
            <Button variant="secondary">下方提示（Bottom）</Button>
          </Tooltip>
        </div>
      </AtomicDocStage>
    );
  }

  if (route === "atom-tabs") {
    return (
      <AtomicDocStage
        category={meta.groupLabel}
        title={meta.title}
        subtitle={meta.subtitle}
        summary={meta.summary}
        doc={doc}
        theme={theme}
      >
        <div className="flex w-full max-w-xl flex-col gap-7">
          <Tabs.Root variant="underline" defaultValue="t1" accentIndicator>
            <Tabs.List>
              <Tabs.Tab value="t1">文档内容</Tabs.Tab>
              <Tabs.Tab value="t2" count={3}>
                引用来源
              </Tabs.Tab>
              <Tabs.Tab value="t3">历史快照</Tabs.Tab>
            </Tabs.List>
            <Tabs.Content value="t1" className="pt-3 text-sm text-muted-foreground">
              纯文本发丝底线页签，底部高亮点自动跟随当前主题色。
            </Tabs.Content>
            <Tabs.Content value="t2" className="pt-3 text-sm text-muted-foreground">
              已关联 3 份本机笔记与参考资料片段。
            </Tabs.Content>
            <Tabs.Content value="t3" className="pt-3 text-sm text-muted-foreground">
              每次批量修改自动生成本机增量回滚点。
            </Tabs.Content>
          </Tabs.Root>

          <div className="flex flex-wrap items-center justify-between gap-4 border-t border-border pt-5">
            <SegmentedControl aria-label="视图切换" value={segVal} onValueChange={setSegVal}>
              <SegmentedControl.Item value="inbox">收件箱</SegmentedControl.Item>
              <SegmentedControl.Item value="today">今天</SegmentedControl.Item>
              <SegmentedControl.Item value="all">全部</SegmentedControl.Item>
            </SegmentedControl>

            <ToggleGroup defaultValue={["grid"]}>
              <ToggleGroupItem value="grid">卡片网格</ToggleGroupItem>
              <ToggleGroupItem value="list">列表</ToggleGroupItem>
              <ToggleGroupItem value="board">看板</ToggleGroupItem>
            </ToggleGroup>
          </div>
        </div>
      </AtomicDocStage>
    );
  }

  if (route === "atom-card-frame") {
    return (
      <AtomicDocStage
        category={meta.groupLabel}
        title={meta.title}
        subtitle={meta.subtitle}
        summary={meta.summary}
        doc={doc}
        theme={theme}
        surface="tray"
      >
        <div className="flex w-full max-w-3xl flex-col gap-5">
          <div className="grid gap-4 md:grid-cols-2">
            {/* 1. Compartmentalized Elevated Card (Linear / Apple precision) */}
            <Card>
              <CardHeader>
                <div className="flex items-center justify-between gap-2">
                  <CardTitle>空间同步与保护</CardTitle>
                  <Badge variant="soft" tone="success" size="sm">
                    已开启
                  </Badge>
                </div>
                <CardDescription>
                  本地加密存储与增量快照策略，确保所有整理记录随时可回退。
                </CardDescription>
              </CardHeader>
              <CardPanel className="flex flex-col gap-2 text-xs">
                <div className="flex items-center justify-between border-t border-border/55 pt-2.5">
                  <span className="text-muted-foreground">本地密钥校验</span>
                  <span className="font-medium text-foreground">仅存于本机设备</span>
                </div>
                <div className="flex items-center justify-between border-t border-border/55 pt-2.5">
                  <span className="text-muted-foreground">增量回滚频率</span>
                  <span className="font-mono tabular-nums text-foreground">每 15 分钟</span>
                </div>
              </CardPanel>
              <CardFooter surface="tinted" className="mt-auto justify-end">
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => toastManager.add({ title: "已恢复默认策略", type: "info" })}
                >
                  重置
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  onClick={() => toastManager.add({ title: "已保存空间配置", type: "success" })}
                >
                  保存配置
                </Button>
              </CardFooter>
            </Card>

            {/* 2. Craft Physical ContentCard (Atmospheric Rim + Inner Paper Preview) */}
            <ContentCard
              tone="mist"
              title="京都秋季 5 日慢逛手册"
              meta="京都秋季旅行 · 刚刚更新"
              icon={<Icon name="book-open" size="xs" />}
              onClick={() => toastManager.add({ title: "打开文档：京都秋季 5 日慢逛手册", type: "info" })}
              preview={
                <div className="flex flex-col gap-2">
                  <p className="m-0 line-clamp-2 text-[12px] leading-relaxed text-muted-foreground">
                    清晨 07:30 走岚山竹林与渡月桥，避开高峰客流；第 3 天安排宇治抹茶体验与平等院慢逛。
                  </p>
                  <div className="flex flex-col gap-1 rounded-[8px] bg-surface-subtle/90 px-2.5 py-2 text-[11px] text-foreground/85">
                    <span className="inline-flex items-center gap-1.5">
                      <Icon name="check" size="xs" className="text-muted-foreground" />
                      <span>往返航班与关西机场快线</span>
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <Icon name="check" size="xs" className="text-muted-foreground" />
                      <span>岚山与东山清晨步行路线</span>
                    </span>
                  </div>
                </div>
              }
              footer={
                <>
                  <span>6 篇子文档 · 仅存本机</span>
                  <span className="font-mono tabular-nums">¥8,600</span>
                </>
              }
            />
          </div>

          {/* 3. Tight Multi-Panel Frame (Zero Dead Whitespace) */}
          <Frame>
            <FrameHeader>
              <FrameTitle>本机备份与权限分组（Frame）</FrameTitle>
              <FrameDescription>
                柔和承托底框承载多条高密度实体面板，适合设置项与状态列表
              </FrameDescription>
            </FrameHeader>
            <FramePanel className="flex items-center justify-between gap-3">
              <div className="flex min-w-0 flex-col gap-0.5">
                <span className="text-[13px] font-medium text-foreground">增量回滚快照</span>
                <span className="text-xs text-muted-foreground">
                  每次 AI 整理写入前自动生成独立版本点，支持一键还原。
                </span>
              </div>
              <Badge variant="soft" tone="neutral" size="sm">
                已启用
              </Badge>
            </FramePanel>
            <FramePanel className="flex items-center justify-between gap-3">
              <div className="flex min-w-0 flex-col gap-0.5">
                <span className="text-[13px] font-medium text-foreground">外部投递审批护栏</span>
                <span className="text-xs text-muted-foreground">
                  凡涉及发送邮件、外链同步或删除操作，均先征求明确授权。
                </span>
              </div>
              <Badge variant="soft" tone="neutral" size="sm">
                默认拦截
              </Badge>
            </FramePanel>
          </Frame>

          {/* 4. Seamless Control Group */}
          <div className="flex items-center justify-between gap-3 pt-0.5">
            <span className="text-xs text-muted-foreground">无缝拼接控制组（Group）</span>
            <Group>
              <Button variant="secondary" size="sm">
                昨日
              </Button>
              <GroupSeparator />
              <Button variant="secondary" size="sm">
                今天
              </Button>
              <GroupSeparator />
              <Button variant="secondary" size="sm">
                明日
              </Button>
            </Group>
          </div>
        </div>
      </AtomicDocStage>
    );
  }

  if (route === "atom-badge-avatar") {
    return (
      <AtomicDocStage
        category={meta.groupLabel}
        title={meta.title}
        subtitle={meta.subtitle}
        summary={meta.summary}
        doc={doc}
        theme={theme}
      >
        <div className="flex w-full max-w-xl flex-col gap-6">
          <div className="flex flex-wrap items-center gap-2.5">
            <Badge variant="plain" tone="accent">
              主题纯字眉标
            </Badge>
            <Badge variant="soft" tone="accent">
              7 天内有效
            </Badge>
            <Badge variant="soft" tone="success">
              已同步
            </Badge>
            <Badge variant="soft" tone="warning">
              待确认
            </Badge>
            <Badge variant="outline" tone="danger">
              不可撤回
            </Badge>
          </div>

          <div className="flex flex-wrap items-center gap-5">
            <StatusDot status="thinking" />
            <StatusDot status="working" />
            <StatusDot status="waiting" />
            <StatusDot status="done" />
            <StatusDot status="error" />
          </div>

          <div className="flex items-center gap-4">
            <Avatar>
              <AvatarFallback>SL</AvatarFallback>
            </Avatar>
            <Avatar className="size-9">
              <AvatarFallback>LV</AvatarFallback>
            </Avatar>
            <Spinner className="size-4 text-brand" />
            <span className="text-xs text-muted-foreground">Avatar + Spinner 轻量加载环</span>
          </div>
        </div>
      </AtomicDocStage>
    );
  }

  if (route === "atom-alert-toast") {
    return (
      <AtomicDocStage
        category={meta.groupLabel}
        title={meta.title}
        subtitle={meta.subtitle}
        summary={meta.summary}
        doc={doc}
        theme={theme}
      >
        <div className="flex w-full max-w-xl flex-col gap-4">
          <Alert variant="info">
            <AlertTitle>本地索引校验通过</AlertTitle>
            <AlertDescription>全部 14 篇动态笔记已完成离线加密校验。</AlertDescription>
          </Alert>
          <Alert variant="warning">
            <AlertTitle>限时授权即将到期</AlertTitle>
            <AlertDescription>「旅行规划」目录写入授权将在今日 23:59 自动失效。</AlertDescription>
          </Alert>
          <div className="flex flex-wrap gap-2.5 pt-2">
            <Button
              size="sm"
              variant="primary"
              onClick={() =>
                toastManager.add({
                  title: "已保存快照",
                  description: "刚刚完成「周度复盘」本地增量保存。",
                  type: "success",
                })
              }
            >
              触发成功 Toast
            </Button>
            <Button
              size="sm"
              variant="secondary"
              onClick={() =>
                toastManager.add({
                  title: "已复制引用链接",
                  description: "仅在本机空间内有效。",
                  type: "info",
                })
              }
            >
              触发提示 Toast
            </Button>
          </div>
        </div>
      </AtomicDocStage>
    );
  }

  if (route === "atom-accordion") {
    return (
      <AtomicDocStage
        category={meta.groupLabel}
        title={meta.title}
        subtitle={meta.subtitle}
        summary={meta.summary}
        doc={doc}
        theme={theme}
      >
        <div className="grid w-full max-w-2xl gap-5 sm:grid-cols-2">
          <div className="rounded-xl border border-border bg-background px-4 py-2">
            <Accordion defaultValue={["a1"]}>
              <AccordionItem value="a1">
                <AccordionTrigger>什么是本机优先存储？</AccordionTrigger>
                <AccordionPanel>
                  核心笔记与历史快照默认留在你的设备本地，断网也能完整阅读与编辑。
                </AccordionPanel>
              </AccordionItem>
              <AccordionItem value="a2">
                <AccordionTrigger>如何收回限时授权？</AccordionTrigger>
                <AccordionPanel>
                  在任意空间顶部权限条中一键撤销，已授予的临时权限立即终止。
                </AccordionPanel>
              </AccordionItem>
            </Accordion>
          </div>

          <Collapsible
            defaultOpen
            className="h-fit rounded-xl border border-border bg-background px-4 py-3"
          >
            <CollapsibleTrigger className="flex w-full cursor-pointer items-center justify-between text-sm font-medium text-foreground">
              <span>单区块折叠 Collapsible</span>
              <Icon name="chevron-down" size="xs" />
            </CollapsibleTrigger>
            <CollapsiblePanel className="pt-2.5 text-xs leading-relaxed text-muted-foreground">
              采用平滑高度过渡，同时也是思维链、执行步骤与工具检视卡的通用折叠底座。
            </CollapsiblePanel>
          </Collapsible>
        </div>
      </AtomicDocStage>
    );
  }

  if (route === "atom-table-pagination") {
    const rows = [
      { name: "京都秋季 5 日行程清单", space: "旅行规划", updated: "5 分钟前" },
      { name: "12 月家庭预算与开支", space: "生活账本", updated: "2 小时前" },
      { name: "认知科学公开课第 4 讲", space: "学习资料", updated: "昨天" },
      { name: "阅读摘录 · 建筑与秩序", space: "个人阅读", updated: "3 天前" },
    ];
    return (
      <AtomicDocStage
        category={meta.groupLabel}
        title={meta.title}
        subtitle={meta.subtitle}
        summary={meta.summary}
        doc={doc}
        theme={theme}
      >
        <div className="flex w-full max-w-2xl flex-col gap-5">
          <div className="overflow-hidden rounded-xl border border-border bg-background">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>文档名称</TableHead>
                  <TableHead>所属空间</TableHead>
                  <TableHead className="text-right">更新时间</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((r) => (
                  <TableRow key={r.name}>
                    <TableCell className="font-medium text-foreground">{r.name}</TableCell>
                    <TableCell className="text-muted-foreground">{r.space}</TableCell>
                    <TableCell className="text-right font-mono text-xs text-muted-foreground">
                      {r.updated}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>

          <Pagination>
            <PaginationContent>
              <PaginationItem>
                <PaginationPrevious
                  href="#prev"
                  onClick={(e) => {
                    e.preventDefault();
                    setPage((p) => Math.max(1, p - 1));
                  }}
                />
              </PaginationItem>
              {[1, 2, 3].map((p) => (
                <PaginationItem key={p}>
                  <PaginationLink
                    href={`#p${p}`}
                    isActive={page === p}
                    onClick={(e) => {
                      e.preventDefault();
                      setPage(p);
                    }}
                  >
                    {p}
                  </PaginationLink>
                </PaginationItem>
              ))}
              <PaginationItem>
                <PaginationNext
                  href="#next"
                  onClick={(e) => {
                    e.preventDefault();
                    setPage((p) => Math.min(3, p + 1));
                  }}
                />
              </PaginationItem>
            </PaginationContent>
          </Pagination>
        </div>
      </AtomicDocStage>
    );
  }

  if (route === "atom-breadcrumb-empty") {
    return (
      <AtomicDocStage
        category={meta.groupLabel}
        title={meta.title}
        subtitle={meta.subtitle}
        summary={meta.summary}
        doc={doc}
        theme={theme}
      >
        <div className="flex w-full max-w-xl flex-col gap-6">
          <div className="rounded-lg border border-border bg-surface-subtle/40 px-4 py-3">
            <Breadcrumb>
              <BreadcrumbList>
                <BreadcrumbItem>
                  <BreadcrumbLink href="#spaces" onClick={(e) => e.preventDefault()}>
                    全部空间
                  </BreadcrumbLink>
                </BreadcrumbItem>
                <BreadcrumbSeparator />
                <BreadcrumbItem>
                  <BreadcrumbLink href="#travel" onClick={(e) => e.preventDefault()}>
                    旅行规划
                  </BreadcrumbLink>
                </BreadcrumbItem>
                <BreadcrumbSeparator />
                <BreadcrumbItem>
                  <BreadcrumbPage>京都秋季 5 日行程</BreadcrumbPage>
                </BreadcrumbItem>
              </BreadcrumbList>
            </Breadcrumb>
          </div>

          <div className="rounded-lg border border-border bg-background p-5">
            <Empty className="py-4">
              <EmptyHeader>
                <EmptyTitle>还没有星标文档</EmptyTitle>
                <EmptyDescription>把常看的笔记加入星标，随时在侧栏直达。</EmptyDescription>
              </EmptyHeader>
            </Empty>
          </div>

          <div className="flex items-center gap-3 rounded-lg border border-border bg-background p-4">
            <Skeleton className="size-10 rounded-full" />
            <div className="flex flex-1 flex-col gap-2">
              <Skeleton className="h-3.5 w-44" />
              <Skeleton className="h-3 w-28" />
            </div>
          </div>
        </div>
      </AtomicDocStage>
    );
  }

  if (route === "atom-calendar") {
    return (
      <AtomicDocStage
        category={meta.groupLabel}
        title={meta.title}
        subtitle={meta.subtitle}
        summary={meta.summary}
        doc={doc}
        theme={theme}
      >
        <div className="flex flex-col items-center gap-4">
          <div className="rounded-2xl border border-border bg-background p-3 shadow-xs/5">
            <Calendar mode="single" selected={date} onSelect={setDate} />
          </div>
          <span className="font-mono text-xs tabular-nums text-muted-foreground">
            已选日期：{formatCalendarDate(date) || "未选择"}
          </span>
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
      controls={
        <Button size="sm" variant="accent" shortcut="⌘K" onClick={onOpenCommand}>
          唤起全屏命令面板
        </Button>
      }
    >
      <div className="flex w-full max-w-md flex-col items-center gap-5">
        <Toolbar>
          <ToolbarGroup>
            <ToolbarButton
              onClick={() => toastManager.add({ title: "加粗", type: "info" })}
            >
              <Icon name="bold" size="xs" />
            </ToolbarButton>
            <ToolbarButton
              onClick={() => toastManager.add({ title: "斜体", type: "info" })}
            >
              <Icon name="italic" size="xs" />
            </ToolbarButton>
            <ToolbarButton
              onClick={() => toastManager.add({ title: "下划线", type: "info" })}
            >
              <Icon name="underline" size="xs" />
            </ToolbarButton>
          </ToolbarGroup>
          <ToolbarSeparator />
          <ToolbarGroup>
            <ToolbarButton
              onClick={() => toastManager.add({ title: "插入代码块", type: "info" })}
            >
              <Icon name="code" size="xs" />
            </ToolbarButton>
            <ToolbarButton
              onClick={() => toastManager.add({ title: "插入链接", type: "info" })}
            >
              <Icon name="link" size="xs" />
            </ToolbarButton>
          </ToolbarGroup>
        </Toolbar>

        <div className="w-full overflow-hidden rounded-2xl border border-border bg-popover shadow-md">
          <Command items={COMMAND_ITEMS}>
            <CommandInput placeholder="输入文档名或快捷操作…" />
            <CommandPanel>
              <CommandEmpty>没有找到匹配条目</CommandEmpty>
              <CommandList>
                {(item: (typeof COMMAND_ITEMS)[number]) => (
                  <CommandItem
                    key={item.value}
                    value={item.label}
                    onClick={() => toastManager.add({ title: `执行：${item.label}`, type: "info" })}
                    className="justify-between px-3 py-2"
                  >
                    <span>{item.label}</span>
                    <Kbd>{item.hint}</Kbd>
                  </CommandItem>
                )}
              </CommandList>
            </CommandPanel>
          </Command>
        </div>
      </div>
    </AtomicDocStage>
  );
}
