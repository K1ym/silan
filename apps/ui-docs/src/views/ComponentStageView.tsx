import {
  Accordion,
  AccordionItem,
  AccordionPanel,
  AccordionTrigger,
  Alert,
  AlertDescription,
  AlertDialog,
  AlertTitle,
  Avatar,
  AvatarFallback,
  Badge,
  Button,
  Calendar,
  Card,
  CardDescription,
  CardFooter,
  CardHeader,
  CardPanel,
  CardTitle,
  Checkbox,
  Collapsible,
  CollapsiblePanel,
  CollapsibleTrigger,
  Combobox,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  Command,
  CommandEmpty,
  CommandGroup,
  CommandGroupLabel,
  CommandInput,
  CommandItem,
  CommandList,
  CommandPanel,
  DataTable,
  Dialog,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  Field,
  FileUpload,
  FileUploadDropzone,
  FileUploadItem,
  FileUploadItemDelete,
  FileUploadItemMetadata,
  FileUploadItemPreview,
  FileUploadList,
  FileUploadTrigger,
  Frame,
  FrameDescription,
  FrameHeader,
  FramePanel,
  FrameTitle,
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
  Icon,
  IconButton,
  Input,
  Kbd,
  Menu,
  Mention,
  MentionContent,
  MentionInput,
  MentionItem,
  Popover,
  Progress,
  ProgressIndicator,
  ProgressLabel,
  ProgressTrack,
  ProgressValue,
  SegmentedControl,
  Select,
  Separator,
  Sheet,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetPanel,
  SheetPopup,
  SheetTitle,
  SheetTrigger,
  Skeleton,
  Sortable,
  SortableContent,
  SortableItem,
  SortableItemHandle,
  StatusDot,
  Switch,
  Tabs,
  TagsInput,
  TagsInputInput,
  TagsInputItem,
  TagsInputList,
  Textarea,
  ToggleGroup,
  ToggleGroupItem,
  Tooltip,
  formatCalendarDate,
  toastManager,
} from "@silan/ui/components";
import { useState, type ReactNode } from "react";
import { findNavItem, type StudioRouteId } from "../nav-catalog.ts";

interface ComponentStageViewProps {
  route: StudioRouteId;
  onOpenCommand: () => void;
}

const SAMPLE_TABLE_DATA = [
  { name: "京都秋季 5 日行程清单", space: "旅行规划", updated: "5 分钟前", status: "已同步" },
  { name: "12 月家庭支出与预算", space: "生活账本", updated: "2 小时前", status: "待确认" },
  { name: "公开课 · 认知科学第 4 讲", space: "学习资料", updated: "昨天", status: "离线可用" },
  { name: "阅读摘录 · 建筑与秩序", space: "个人阅读", updated: "3 天前", status: "已同步" },
];

const SELECT_TERM_ITEMS: Record<string, string> = {
  once: "仅限本次",
  today: "今天内有效",
  "7d": "7 天内有效",
  until_revoked: "持续有效直到撤销",
};

const COMMAND_ITEMS = [
  { value: "new-note", label: "新建动态笔记", hint: "⌘N" },
  { value: "today", label: "打开今日计划", hint: "⌘T" },
  { value: "search-space", label: "检索全部空间", hint: "⌘⇧F" },
  { value: "export-md", label: "导出为 Markdown", hint: "⌘E" },
];

function StageFrame({
  title,
  summary,
  controls,
  children,
}: {
  title: string;
  summary: string;
  controls?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-8 py-10">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-brand-text">基础组件</span>
          <h1 className="m-0 text-3xl font-semibold tracking-tight text-foreground">{title}</h1>
          <p className="m-0 text-sm text-muted-foreground">{summary}</p>
        </div>
        {controls ? <div className="flex items-center gap-2">{controls}</div> : null}
      </header>

      <div className="flex min-h-[400px] w-full flex-col items-center justify-center rounded-2xl bg-surface-app/75 p-10">
        {children}
      </div>
    </div>
  );
}

export function ComponentStageView({ route, onOpenCommand }: ComponentStageViewProps) {
  const meta = findNavItem(route);

  // Interactive states for each single-component stage
  const [btnSize, setBtnSize] = useState<"sm" | "md" | "lg">("md");
  const [btnLoading, setBtnLoading] = useState(false);
  const [inputVal, setInputVal] = useState("京都秋季旅行规划");
  const [inputInvalid, setInputInvalid] = useState(false);
  const [selectVal, setSelectVal] = useState("7d");
  const [checks, setChecks] = useState<string[]>(["notes"]);
  const [segVal, setSegVal] = useState("today");
  const [date, setDate] = useState<Date | undefined>(new Date(2026, 11, 26));
  const [tags, setTags] = useState<string[]>(["旅行清单", "阅读摘录", "长期记忆"]);
  const [files, setFiles] = useState<File[]>([]);
  const [sortItems, setSortItems] = useState([
    { id: "1", title: "确认往返航班与酒店入住时间" },
    { id: "2", title: "整理本周公开课核心复习要点" },
    { id: "3", title: "核对 12 月家庭固定开支明细" },
  ]);

  if (route === "comp-button") {
    return (
      <StageFrame
        title={meta.title}
        summary={meta.summary}
        controls={
          <>
            <SegmentedControl
              aria-label="按钮尺寸"
              size="sm"
              value={btnSize}
              onValueChange={(v) => setBtnSize(v as "sm" | "md" | "lg")}
            >
              <SegmentedControl.Item value="sm">小</SegmentedControl.Item>
              <SegmentedControl.Item value="md">标准</SegmentedControl.Item>
              <SegmentedControl.Item value="lg">大</SegmentedControl.Item>
            </SegmentedControl>
            <Switch size="sm" checked={btnLoading} onCheckedChange={setBtnLoading} label="加载态" />
          </>
        }
      >
        <div className="flex flex-col items-center gap-7">
          <div className="flex flex-wrap items-center justify-center gap-3">
            <Button variant="primary" size={btnSize} loading={btnLoading} shortcut="↵">
              主要操作
            </Button>
            <Button variant="accent" size={btnSize} loading={btnLoading} shape="pill">
              霁青确认
            </Button>
            <Button variant="secondary" size={btnSize} loading={btnLoading}>
              次要按钮
            </Button>
            <Button variant="ghost" size={btnSize}>
              轻按钮
            </Button>
            <Button variant="danger" size={btnSize}>
              彻底遗忘
            </Button>
            <Button variant="danger-ghost" size={btnSize}>
              撤销授权
            </Button>
          </div>
          <Separator className="w-72" />
          <div className="flex items-center gap-3">
            <IconButton aria-label="收藏" variant="secondary" size={btnSize} tooltip="加入星标" shortcut="⌘D">
              <Icon name="star" size="sm" />
            </IconButton>
            <IconButton aria-label="搜索" variant="ghost" size={btnSize} tooltip="快捷检索" shortcut="⌘K">
              <Icon name="search" size="sm" />
            </IconButton>
            <IconButton aria-label="新建" variant="primary" shape="circle" size={btnSize}>
              <Icon name="plus" size="sm" />
            </IconButton>
            <span className="ml-2 inline-flex items-center gap-1.5 text-xs text-muted-foreground">
              快捷键 <Kbd>⌘</Kbd> <Kbd>K</Kbd> <Kbd>↵</Kbd>
            </span>
          </div>
        </div>
      </StageFrame>
    );
  }

  if (route === "comp-input") {
    return (
      <StageFrame
        title={meta.title}
        summary={meta.summary}
        controls={<Switch size="sm" checked={inputInvalid} onCheckedChange={setInputInvalid} label="校验报错态" />}
      >
        <div className="flex w-full max-w-md flex-col gap-5">
          <Field.Root invalid={inputInvalid}>
            <Field.Label optionalLabel="必填">空间名称</Field.Label>
            <Input
              value={inputVal}
              onValueChange={setInputVal}
              clearable
              leading={<Icon name="folder" size="xs" />}
              placeholder="输入个人空间名称…"
            />
            <Field.Footer>
              {inputInvalid ? (
                <Field.Error>空间名称不能为空且不超过 20 字</Field.Error>
              ) : (
                <Field.Helper>仅存于本机加密容器，可随时重命名。</Field.Helper>
              )}
              <Field.Counter current={inputVal.length} max={20} />
            </Field.Footer>
          </Field.Root>

          <Field.Root>
            <Field.Label optionalLabel="可选">空间备注</Field.Label>
            <Textarea
              autoResize
              defaultValue="集中存放 5 日行程草稿、交通卡攻略、餐宿预算与同行确认清单。"
              placeholder="添加简短说明…"
            />
          </Field.Root>
        </div>
      </StageFrame>
    );
  }

  if (route === "comp-select") {
    return (
      <StageFrame title={meta.title} summary={meta.summary}>
        <div className="grid w-full max-w-xl gap-6 sm:grid-cols-2">
          <Field.Root>
            <Field.Label>授权有效期限</Field.Label>
            <Select.Root
              value={selectVal}
              onValueChange={setSelectVal}
              items={SELECT_TERM_ITEMS}
            >
              <Select.Trigger>
                <Select.Value placeholder="选择有效期" />
              </Select.Trigger>
              <Select.Portal>
                <Select.Content>
                  <Select.Item value="once">仅限本次</Select.Item>
                  <Select.Item value="today" description="今日 23:59 自动失效">
                    今天内有效
                  </Select.Item>
                  <Select.Item value="7d" description="推荐范围">
                    7 天内有效
                  </Select.Item>
                  <Select.Separator />
                  <Select.Item value="until_revoked">持续有效直到撤销</Select.Item>
                </Select.Content>
              </Select.Portal>
            </Select.Root>
          </Field.Root>

          <Field.Root>
            <Field.Label>快速归档空间（Combobox）</Field.Label>
            <Combobox items={["个人阅读", "旅行规划", "课程资料", "家庭预算", "周度复盘"]}>
              <ComboboxInput placeholder="输入关键字筛选空间…" />
              <ComboboxPopup>
                <ComboboxList>
                  {(item: string) => (
                    <ComboboxItem key={item} value={item}>
                      {item}
                    </ComboboxItem>
                  )}
                </ComboboxList>
              </ComboboxPopup>
            </Combobox>
          </Field.Root>
        </div>
      </StageFrame>
    );
  }

  if (route === "comp-controls") {
    return (
      <StageFrame title={meta.title} summary={meta.summary}>
        <div className="grid w-full max-w-xl gap-8 sm:grid-cols-2">
          <div className="flex flex-col gap-4">
            <Switch defaultChecked label="离页自动继续" description="切换页面后后台继续完成整理" />
            <Switch label="高对比度边框" description="增强弱光环境下的边界可读性" />
            <Separator />
            <Checkbox.Group
              value={checks}
              onValueChange={setChecks}
              allValues={["notes", "calendar", "files"]}
            >
              <Checkbox parent label="全部本地资料来源" />
              <Checkbox value="notes" indent label="动态笔记与草稿" />
              <Checkbox value="calendar" indent label="今日日程与提醒" />
              <Checkbox value="files" indent label="授权文件夹附件" />
            </Checkbox.Group>
          </div>

          <div className="flex flex-col items-start gap-5">
            <div className="flex flex-col gap-2">
              <span className="text-xs font-medium text-muted-foreground">SegmentedControl</span>
              <SegmentedControl aria-label="视图切换" value={segVal} onValueChange={setSegVal}>
                <SegmentedControl.Item value="inbox">收件箱</SegmentedControl.Item>
                <SegmentedControl.Item value="today">今天</SegmentedControl.Item>
                <SegmentedControl.Item value="all">全部</SegmentedControl.Item>
              </SegmentedControl>
            </div>
            <div className="flex flex-col gap-2">
              <span className="text-xs font-medium text-muted-foreground">ToggleGroup</span>
              <ToggleGroup defaultValue={["grid"]}>
                <ToggleGroupItem value="grid">卡片网格</ToggleGroupItem>
                <ToggleGroupItem value="list">列表视图</ToggleGroupItem>
                <ToggleGroupItem value="board">看板</ToggleGroupItem>
              </ToggleGroup>
            </div>
          </div>
        </div>
      </StageFrame>
    );
  }

  if (route === "comp-dialogs") {
    return (
      <StageFrame title={meta.title} summary={meta.summary}>
        <div className="flex flex-wrap items-center justify-center gap-3">
          <Dialog.Root>
            <Dialog.Trigger render={<Button variant="primary">标准对话框</Button>} />
            <Dialog.Portal>
              <Dialog.Content>
                <Dialog.Header>
                  <Dialog.Title>新建协作空间</Dialog.Title>
                  <Dialog.Description>独立存放此主题的笔记、附件与权限边界。</Dialog.Description>
                </Dialog.Header>
                <Dialog.Body>
                  <Field.Root>
                    <Field.Label>空间名称</Field.Label>
                    <Input defaultValue="夏日新品筹备" />
                  </Field.Root>
                </Dialog.Body>
                <Dialog.Footer>
                  <Dialog.Close render={<Button variant="secondary">取消</Button>} />
                  <Dialog.Close render={<Button variant="accent">创建空间</Button>} />
                </Dialog.Footer>
              </Dialog.Content>
            </Dialog.Portal>
          </Dialog.Root>

          <AlertDialog.Root>
            <AlertDialog.Trigger render={<Button variant="danger-ghost">安全确认弹窗</Button>} />
            <AlertDialog.Portal>
              <AlertDialog.Content>
                <AlertDialog.Eyebrow tone="danger">立即生效 · 无法撤回</AlertDialog.Eyebrow>
                <AlertDialog.Title>彻底遗忘「2025 体检记录」？</AlertDialog.Title>
                <AlertDialog.Description>
                  确认后将立即清除本地加密索引与全部摘要，默认聚焦安全取消按钮。
                </AlertDialog.Description>
                <AlertDialog.Footer>
                  <AlertDialog.Cancel render={<Button variant="secondary">取消</Button>} />
                  <AlertDialog.Action render={<Button variant="danger">确认彻底遗忘</Button>} />
                </AlertDialog.Footer>
              </AlertDialog.Content>
            </AlertDialog.Portal>
          </AlertDialog.Root>

          <Sheet>
            <SheetTrigger render={<Button variant="secondary">右侧抽屉 Sheet</Button>} />
            <SheetPopup side="right">
              <SheetHeader>
                <SheetTitle>文档属性与历史</SheetTitle>
                <SheetDescription>查看当前动态笔记的更新时间、来源链接与本地权限。</SheetDescription>
              </SheetHeader>
              <SheetPanel>
                <div className="flex flex-col gap-3 text-sm text-muted-foreground">
                  <div className="flex justify-between">
                    <span>所属空间</span>
                    <span className="font-medium text-foreground">个人阅读</span>
                  </div>
                  <Separator />
                  <div className="flex justify-between">
                    <span>最后保存</span>
                    <span className="font-mono text-xs text-foreground">2026-12-26 09:42</span>
                  </div>
                  <Separator />
                  <div className="flex justify-between">
                    <span>同步状态</span>
                    <Badge variant="soft" tone="success">
                      本机已校验
                    </Badge>
                  </div>
                </div>
              </SheetPanel>
              <SheetFooter>
                <Button variant="secondary" size="sm">
                  导出 Markdown
                </Button>
              </SheetFooter>
            </SheetPopup>
          </Sheet>
        </div>
      </StageFrame>
    );
  }

  if (route === "comp-overlays") {
    return (
      <StageFrame title={meta.title} summary={meta.summary}>
        <div className="flex flex-wrap items-center justify-center gap-3">
          <Popover.Root>
            <Popover.Trigger render={<Button variant="secondary">打开 Popover</Button>} />
            <Popover.Portal>
              <Popover.Content size="sm">
                <Popover.Title>引用原文摘录</Popover.Title>
                <Popover.Description className="mt-1">
                  岚山竹林建议清晨 07:30 前抵达，避开人流后可沿渡月桥步行至天龙寺。
                </Popover.Description>
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>

          <Menu.Root>
            <Menu.Trigger render={<Button variant="secondary">操作菜单 Menu</Button>} />
            <Menu.Portal>
              <Menu.Content>
                <Menu.Group>
                  <Menu.GroupLabel>文档操作</Menu.GroupLabel>
                  <Menu.Item leading={<Icon name="copy" size="xs" />} shortcut="⌘C">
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

          <HoverCard>
            <HoverCardTrigger
              delay={150}
              render={<Button variant="ghost">悬停预览 HoverCard</Button>}
            />
            <HoverCardContent className="w-72 p-4">
              <div className="text-sm font-semibold text-foreground">京都秋季 5 日行程清单</div>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                包含每日步行路线、交通票券对比与餐宿预算表，支持直接展开编辑。
              </p>
            </HoverCardContent>
          </HoverCard>

          <Tooltip.Provider delay={120}>
            <Tooltip content="快捷键唤起全部命令" shortcut="⌘K">
              <Button variant="ghost">悬停提示 Tooltip</Button>
            </Tooltip>
          </Tooltip.Provider>

          <Button
            variant="accent"
            onClick={() =>
              toastManager.add({
                title: "已复制 Markdown",
                description: "当前动态笔记内容已写入系统剪贴板。",
                type: "success",
              })
            }
          >
            弹出 Toast 通知
          </Button>
        </div>
      </StageFrame>
    );
  }

  if (route === "comp-surfaces") {
    return (
      <StageFrame title={meta.title} summary={meta.summary}>
        <div className="grid w-full max-w-2xl gap-6">
          <div className="grid gap-4 sm:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>标准内容卡片</CardTitle>
                <CardDescription>纯白表面与发丝边框，暗态带微弱顶高光。</CardDescription>
              </CardHeader>
              <CardPanel className="text-sm text-muted-foreground">
                承载简短结构化信息，保持单层清爽不套盒。
              </CardPanel>
              <CardFooter className="justify-end">
                <Button size="sm" variant="secondary">
                  查看详情
                </Button>
              </CardFooter>
            </Card>

            <Frame>
              <FrameHeader>
                <FrameTitle>柔底分组外框 Frame</FrameTitle>
                <FrameDescription>用于承载列表或嵌套摘要面板</FrameDescription>
              </FrameHeader>
              <FramePanel className="text-sm text-muted-foreground">
                外层浅矿物灰与内层纯白形成自然层次。
              </FramePanel>
            </Frame>
          </div>

          <Tabs.Root variant="underline" defaultValue="t1" accentIndicator>
            <Tabs.List>
              <Tabs.Tab value="t1">文档内容</Tabs.Tab>
              <Tabs.Tab value="t2" count={3}>
                引用来源
              </Tabs.Tab>
              <Tabs.Tab value="t3">历史快照</Tabs.Tab>
            </Tabs.List>
            <Tabs.Content value="t1" className="pt-2 text-sm text-muted-foreground">
              采用纯文本或发丝底线页签，切换干脆无多余装饰。
            </Tabs.Content>
            <Tabs.Content value="t2" className="pt-2 text-sm text-muted-foreground">
              已关联 3 份本地文件与今日笔记片段。
            </Tabs.Content>
            <Tabs.Content value="t3" className="pt-2 text-sm text-muted-foreground">
              每一步批量修改均自动保留一键恢复点。
            </Tabs.Content>
          </Tabs.Root>

          <div className="grid gap-4 sm:grid-cols-2">
            <Accordion>
              <AccordionItem value="a1">
                <AccordionTrigger>什么是本地优先？</AccordionTrigger>
                <AccordionPanel>所有核心笔记与历史均保存在你的设备上，离线亦可阅读与编辑。</AccordionPanel>
              </AccordionItem>
            </Accordion>

            <Collapsible defaultOpen className="rounded-xl border border-border px-4 py-2.5">
              <CollapsibleTrigger className="flex w-full cursor-pointer items-center justify-between text-sm font-medium text-foreground">
                <span>折叠详情 Collapsible</span>
                <Icon name="chevron-down" size="xs" />
              </CollapsibleTrigger>
              <CollapsiblePanel className="pt-2 text-xs text-muted-foreground">
                支持平顺展开与收起，作为思维链与工具面板的通用底座。
              </CollapsiblePanel>
            </Collapsible>
          </div>
        </div>
      </StageFrame>
    );
  }

  if (route === "comp-feedback") {
    return (
      <StageFrame title={meta.title} summary={meta.summary}>
        <div className="flex w-full max-w-xl flex-col gap-6">
          <div className="flex flex-wrap items-center gap-3">
            <Badge variant="plain" tone="accent">
              霁青纯字眉标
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

          <Alert variant="info">
            <AlertTitle>本地索引校验通过</AlertTitle>
            <AlertDescription>全部 14 篇动态笔记已完成离线加密校验。</AlertDescription>
          </Alert>

          <div className="grid items-center gap-6 sm:grid-cols-2">
            <Progress value={72}>
              <div className="flex items-center justify-between text-xs">
                <ProgressLabel>离线归档进度</ProgressLabel>
                <ProgressValue />
              </div>
              <ProgressTrack>
                <ProgressIndicator />
              </ProgressTrack>
            </Progress>

            <div className="flex items-center gap-3">
              <Avatar>
                <AvatarFallback>SL</AvatarFallback>
              </Avatar>
              <div className="flex flex-1 flex-col gap-1.5">
                <Skeleton className="h-3.5 w-32" />
                <Skeleton className="h-3 w-20" />
              </div>
            </div>
          </div>

          <Empty className="py-6">
            <EmptyHeader>
              <EmptyTitle>还没有星标笔记</EmptyTitle>
              <EmptyDescription>把常看的文档加入星标，随时在侧栏直达。</EmptyDescription>
            </EmptyHeader>
          </Empty>
        </div>
      </StageFrame>
    );
  }

  if (route === "comp-data") {
    return (
      <StageFrame title={meta.title} summary={meta.summary}>
        <div className="grid w-full items-start gap-8 lg:grid-cols-[auto_1fr]">
          <div className="rounded-xl border border-border bg-background p-2">
            <Calendar mode="single" selected={date} onSelect={setDate} />
          </div>
          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>点击表头可实时排序</span>
              <span className="font-mono tabular-nums">
                已选日期：{formatCalendarDate(date) || "未选择"}
              </span>
            </div>
            <DataTable
              columns={[
                { accessorKey: "name", header: "文档名称" },
                { accessorKey: "space", header: "空间" },
                { accessorKey: "updated", header: "更新" },
                {
                  accessorKey: "status",
                  header: "状态",
                  cell: ({ row }) => (
                    <Badge
                      variant="soft"
                      tone={row.original.status === "待确认" ? "warning" : "success"}
                    >
                      {row.original.status}
                    </Badge>
                  ),
                },
              ]}
              data={SAMPLE_TABLE_DATA}
            />
          </div>
        </div>
      </StageFrame>
    );
  }

  if (route === "comp-rich") {
    return (
      <StageFrame title={meta.title} summary={meta.summary}>
        <div className="grid w-full max-w-2xl gap-6 sm:grid-cols-2">
          <div className="flex flex-col gap-4">
            <TagsInput value={tags} onValueChange={setTags}>
              <span className="text-xs font-medium text-muted-foreground">TagsInput · 标签输入</span>
              <TagsInputList>
                {tags.map((t) => (
                  <TagsInputItem key={t} value={t}>
                    {t}
                  </TagsInputItem>
                ))}
                <TagsInputInput placeholder="输入后回车…" />
              </TagsInputList>
            </TagsInput>

            <Mention>
              <span className="text-xs font-medium text-muted-foreground">Mention · 输入 @ 提及</span>
              <MentionInput placeholder="输入 @ 引用空间文档…" />
              <MentionContent>
                <MentionItem value="京都秋季行程清单">京都秋季行程清单</MentionItem>
                <MentionItem value="12 月家庭预算">12 月家庭预算</MentionItem>
                <MentionItem value="本周学习复盘">本周学习复盘</MentionItem>
              </MentionContent>
            </Mention>

            <FileUpload value={files} onValueChange={setFiles} maxFiles={3}>
              <FileUploadDropzone className="py-5">
                <div className="flex flex-col items-center gap-1.5 text-center">
                  <Icon name="upload" size="md" className="text-muted-foreground" />
                  <span className="text-xs font-medium text-foreground">拖拽文件到此处，或点击选取</span>
                  <FileUploadTrigger render={<Button size="sm" variant="secondary">选择本地文件</Button>} />
                </div>
              </FileUploadDropzone>
              <FileUploadList>
                {files.map((file, idx) => (
                  <FileUploadItem key={`${file.name}-${idx}`} value={file}>
                    <FileUploadItemPreview />
                    <FileUploadItemMetadata />
                    <FileUploadItemDelete render={<IconButton aria-label="移除文件" size="sm"><Icon name="x" size="xs" /></IconButton>} />
                  </FileUploadItem>
                ))}
              </FileUploadList>
            </FileUpload>
          </div>

          <div className="flex flex-col gap-2">
            <span className="text-xs font-medium text-muted-foreground">Sortable · 拖拽排序</span>
            <Sortable value={sortItems} onValueChange={setSortItems} getItemValue={(i) => i.id}>
              <SortableContent className="flex flex-col gap-2">
                {sortItems.map((item) => (
                  <SortableItem
                    key={item.id}
                    value={item.id}
                    className="flex items-center justify-between rounded-xl border border-border bg-background px-3.5 py-2.5 text-sm shadow-xs/5"
                  >
                    <span className="text-foreground">{item.title}</span>
                    <SortableItemHandle className="cursor-grab text-muted-foreground hover:text-foreground">
                      <Icon name="more-vertical" size="xs" />
                    </SortableItemHandle>
                  </SortableItem>
                ))}
              </SortableContent>
            </Sortable>
          </div>
        </div>
      </StageFrame>
    );
  }

  return (
    <StageFrame
      title={meta.title}
      summary={meta.summary}
      controls={
        <Button size="sm" variant="accent" shortcut="⌘K" onClick={onOpenCommand}>
          唤起全屏命令面板
        </Button>
      }
    >
      <div className="w-full max-w-md overflow-hidden rounded-2xl border border-border bg-popover shadow-md">
        <Command items={COMMAND_ITEMS}>
          <CommandInput placeholder="输入文档名或快捷操作…" />
          <CommandPanel>
            <CommandEmpty>没有找到匹配条目</CommandEmpty>
            <CommandList>
              {(item: (typeof COMMAND_ITEMS)[number]) => (
                <CommandGroup key={item.value}>
                  {item.value === "new-note" ? <CommandGroupLabel>快捷操作</CommandGroupLabel> : null}
                  <CommandItem
                    value={item}
                    onClick={() =>
                      toastManager.add({
                        title: `已执行：${item.label}`,
                        type: "info",
                      })
                    }
                  >
                    <span className="flex-1">{item.label}</span>
                    <Kbd>{item.hint}</Kbd>
                  </CommandItem>
                </CommandGroup>
              )}
            </CommandList>
          </CommandPanel>
        </Command>
      </div>
    </StageFrame>
  );
}
