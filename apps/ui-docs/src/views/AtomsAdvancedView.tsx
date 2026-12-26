import {
  Badge,
  Button,
  CollectionView,
  ColorPicker,
  ColorPickerAlphaSlider,
  ColorPickerArea,
  ColorPickerFormatSelect,
  ColorPickerHueSlider,
  ColorPickerInput,
  ColorPickerSwatch,
  DataTable,
  Editor,
  EditorBubbleMenu,
  EditorContent,
  EditorMark,
  EditorSlashMenu,
  EditorToolbarSeparator,
  FileUpload,
  FileUploadDropzone,
  FileUploadItem,
  FileUploadItemDelete,
  FileUploadItemMetadata,
  FileUploadItemPreview,
  FileUploadList,
  FileUploadTrigger,
  Icon,
  IconButton,
  Kanban,
  KanbanBoard,
  KanbanColumn,
  KanbanItem,
  Mention,
  MentionContent,
  MentionInput,
  MentionItem,
  Scroller,
  Sortable,
  SortableContent,
  SortableItem,
  SortableItemHandle,
  TagsInput,
  TagsInputInput,
  TagsInputItem,
  TagsInputList,
  Timeline,
  TimelineConnector,
  TimelineContent,
  TimelineDescription,
  TimelineDot,
  TimelineHeader,
  TimelineItem,
  TimelineTime,
  TimelineTitle,
  VirtualList,
  toastManager,
  type CollectionGroupDef,
  type CollectionItem,
} from "@silan/ui/components";
import { useMemo, useState } from "react";
import { AtomicDocStage } from "../components/AtomicDocStage.tsx";
import { getAtomDoc } from "../docs/index.ts";
import { SILAN_EDITOR_LABELS } from "../editor-labels.ts";
import { findNavItem, type AdvancedAtomRouteId } from "../nav-catalog.ts";

interface Props {
  route: AdvancedAtomRouteId;
  theme: "light" | "dark";
}

const INITIAL_EDITOR_MD = `# 无框纸面动态笔记

选中任意文字可浮现格式气泡条，行首输入 \`/\` 直接插入标题、待办清单或引用块。

- [x] 保持零固定工具栏压迫感
- [ ] 支持原生 Markdown 双向无损读写`;

const TABLE_ROWS = [
  { name: "京都秋季 5 日行程清单", space: "旅行规划", updated: "5 分钟前", status: "已同步" },
  { name: "12 月家庭支出与预算", space: "生活账本", updated: "2 小时前", status: "待确认" },
  { name: "公开课 · 认知科学第 4 讲", space: "学习资料", updated: "昨天", status: "离线可用" },
  { name: "阅读摘录 · 建筑与秩序", space: "个人阅读", updated: "3 天前", status: "已同步" },
];

const ATOM_COLLECTION_GROUPS: readonly CollectionGroupDef[] = [
  { id: "article", label: "文章", tone: "sage" },
  { id: "book", label: "书籍", tone: "amber" },
  { id: "course", label: "课程", tone: "mist" },
];

const ATOM_COLLECTION_INITIAL: readonly CollectionItem[] = [
  {
    id: "ac1",
    title: "慢思考与长期主义写作指南",
    topic: "个人表达",
    groupId: "article",
    creator: "林清玄",
    status: "done",
    summary: "如何通过每天 20 分钟无干扰纸面书写，沉淀可长期复用的个人思考与随笔。",
    updatedLabel: "刚刚",
  },
  {
    id: "ac2",
    title: "掌控习惯（Atomic Habits）",
    topic: "效率与复盘",
    groupId: "book",
    creator: "James Clear",
    status: "done",
    summary: "用环境提示与微习惯回路代替意志力消耗，建立可持续的每日复盘节奏。",
    updatedLabel: "3 天前",
  },
  {
    id: "ac3",
    title: "模式语言：城镇·建筑·构造",
    topic: "空间设计",
    groupId: "book",
    creator: "Christopher Alexander",
    status: "todo",
    summary: "探讨日常空间里的采光、尺度、留白与呼吸感，对工作台界面秩序很有启发。",
    updatedLabel: "上周",
  },
  {
    id: "ac4",
    title: "认知科学公开课：心智模型与反馈",
    topic: "思维方法",
    groupId: "course",
    creator: "MIT OpenCourseWare",
    status: "in_progress",
    summary: "第 4 讲系统梳理示能性、心智模型与即时反馈闭环，已提炼 5 张复习卡片。",
    updatedLabel: "2 天前",
  },
];

export function AtomsAdvancedView({ route, theme }: Props) {
  const meta = findNavItem(route);
  const doc = getAtomDoc(route);

  const [editorMd, setEditorMd] = useState(INITIAL_EDITOR_MD);
  const [collectionItems, setCollectionItems] = useState<CollectionItem[]>(() => [
    ...ATOM_COLLECTION_INITIAL,
  ]);
  const [kanbanCols, setKanbanCols] = useState<
    Record<string, { id: string; title: string; tag: string }[]>
  >({
    todo: [
      { id: "k1", title: "确认岚山清晨步行路线", tag: "行程" },
      { id: "k2", title: "预订往返高铁座位", tag: "交通" },
    ],
    doing: [{ id: "k3", title: "整理 12 月家庭月度预算", tag: "生活" }],
    done: [{ id: "k4", title: "完成公开课第 4 讲复习卡", tag: "学习" }],
  });
  const [files, setFiles] = useState<File[]>([]);
  const [tags, setTags] = useState<string[]>(["旅行清单", "阅读摘录", "长期记忆"]);
  const [sortItems, setSortItems] = useState([
    { id: "1", title: "确认往返航班与酒店入住时间" },
    { id: "2", title: "整理本周公开课核心复习要点" },
    { id: "3", title: "核对 12 月家庭固定开支明细" },
  ]);
  const [pickedColor, setPickedColor] = useState("#0066D6");
  const virtualRows = useMemo(
    () =>
      Array.from({ length: 400 }, (_, i) => ({
        id: `snap-${i + 1}`,
        title: `本机增量快照 #${String(i + 1).padStart(3, "0")}`,
        space: i % 3 === 0 ? "旅行规划" : i % 3 === 1 ? "个人阅读" : "生活账本",
        time: `${Math.max(1, 59 - (i % 55))} 分钟前`,
      })),
    [],
  );

  if (route === "atom-editor") {
    return (
      <AtomicDocStage
        category={meta.groupLabel}
        title={meta.title}
        subtitle={meta.subtitle}
        summary={meta.summary}
        doc={doc}
        theme={theme}
      >
        <div className="w-full max-w-2xl rounded-2xl bg-background px-8 py-7 shadow-md">
          <Editor
            format="markdown"
            value={editorMd}
            onValueChange={setEditorMd}
            labels={SILAN_EDITOR_LABELS}
            placeholder="开始记录，输入 / 唤起斜杠菜单…"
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
      </AtomicDocStage>
    );
  }

  if (route === "atom-collection-view") {
    return (
      <AtomicDocStage
        category={meta.groupLabel}
        title={meta.title}
        subtitle={meta.subtitle}
        summary={meta.summary}
        doc={doc}
        theme={theme}
      >
        <div className="w-full max-w-4xl">
          <CollectionView
            title="个人知识与资料合集"
            subtitle="支持视图筛选、分组折叠、行内新增与三态布局切换"
            groups={ATOM_COLLECTION_GROUPS}
            items={collectionItems}
            onItemsChange={setCollectionItems}
            onItemSelect={(item) =>
              toastManager.add({
                title: item.title,
                description: `${item.topic} · ${item.creator}`,
                type: "info",
              })
            }
            onCreateView={() =>
              toastManager.add({ title: "已打开新建视图面板", type: "info" })
            }
          />
        </div>
      </AtomicDocStage>
    );
  }

  if (route === "atom-datatable") {
    return (
      <AtomicDocStage
        category={meta.groupLabel}
        title={meta.title}
        subtitle={meta.subtitle}
        summary={meta.summary}
        doc={doc}
        theme={theme}
      >
        <div className="w-full max-w-3xl">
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
            data={TABLE_ROWS}
          />
        </div>
      </AtomicDocStage>
    );
  }

  if (route === "atom-kanban") {
    const colMeta: Record<string, string> = {
      todo: "待开始",
      doing: "进行中",
      done: "已完成",
    };
    return (
      <AtomicDocStage
        category={meta.groupLabel}
        title={meta.title}
        subtitle={meta.subtitle}
        summary={meta.summary}
        doc={doc}
        theme={theme}
      >
        <div className="w-full max-w-3xl">
          <Kanban
            value={kanbanCols}
            onValueChange={(next) => setKanbanCols(next)}
            getItemValue={(item) => item.id}
          >
            <KanbanBoard className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              {Object.entries(kanbanCols).map(([colKey, items]) => (
                <KanbanColumn
                  key={colKey}
                  value={colKey}
                  className="flex flex-col gap-2.5 rounded-xl bg-background/85 p-3 shadow-xs/5"
                >
                  <div className="flex items-center justify-between px-1">
                    <span className="text-xs font-semibold text-foreground">
                      {colMeta[colKey] ?? colKey}
                    </span>
                    <Badge variant="soft" tone="neutral" size="sm">
                      {items.length}
                    </Badge>
                  </div>
                  <div className="flex flex-col gap-2">
                    {items.map((item) => (
                      <KanbanItem
                        key={item.id}
                        value={item.id}
                        asHandle
                        className="flex flex-col gap-1.5 rounded-lg border border-border bg-card p-3 shadow-xs/5"
                      >
                        <span className="text-xs font-medium text-foreground">{item.title}</span>
                        <Badge variant="soft" tone="accent" size="sm" className="w-fit">
                          {item.tag}
                        </Badge>
                      </KanbanItem>
                    ))}
                  </div>
                </KanbanColumn>
              ))}
            </KanbanBoard>
          </Kanban>
        </div>
      </AtomicDocStage>
    );
  }

  if (route === "atom-fileupload") {
    return (
      <AtomicDocStage
        category={meta.groupLabel}
        title={meta.title}
        subtitle={meta.subtitle}
        summary={meta.summary}
        doc={doc}
        theme={theme}
      >
        <div className="w-full max-w-md">
          <FileUpload value={files} onValueChange={setFiles} maxFiles={3}>
            <FileUploadDropzone className="bg-background py-8">
              <div className="flex flex-col items-center gap-2 text-center">
                <Icon name="upload" size="md" className="text-muted-foreground" />
                <span className="text-sm font-medium text-foreground">
                  拖拽本地文件到这里，或点击选取
                </span>
                <span className="text-xs text-muted-foreground">
                  仅在本地解析预览，不会静默上传至外部云端
                </span>
                <FileUploadTrigger
                  render={
                    <Button size="sm" variant="secondary" className="mt-1">
                      选择本地文件
                    </Button>
                  }
                />
              </div>
            </FileUploadDropzone>
            <FileUploadList>
              {files.map((file, idx) => (
                <FileUploadItem key={`${file.name}-${idx}`} value={file}>
                  <FileUploadItemPreview />
                  <FileUploadItemMetadata />
                  <FileUploadItemDelete
                    render={
                      <IconButton aria-label="移除文件" size="sm">
                        <Icon name="x" size="xs" />
                      </IconButton>
                    }
                  />
                </FileUploadItem>
              ))}
            </FileUploadList>
          </FileUpload>
        </div>
      </AtomicDocStage>
    );
  }

  if (route === "atom-tags-input") {
    return (
      <AtomicDocStage
        category={meta.groupLabel}
        title={meta.title}
        subtitle={meta.subtitle}
        summary={meta.summary}
        doc={doc}
        theme={theme}
      >
        <div className="w-full max-w-md">
          <TagsInput value={tags} onValueChange={setTags}>
            <span className="mb-1 block text-xs font-medium text-muted-foreground">
              空间主题标签（回车新增，退格删末项）
            </span>
            <TagsInputList>
              {tags.map((t) => (
                <TagsInputItem key={t} value={t}>
                  {t}
                </TagsInputItem>
              ))}
              <TagsInputInput placeholder="输入新标签后回车…" />
            </TagsInputList>
          </TagsInput>
        </div>
      </AtomicDocStage>
    );
  }

  if (route === "atom-mention") {
    return (
      <AtomicDocStage
        category={meta.groupLabel}
        title={meta.title}
        subtitle={meta.subtitle}
        summary={meta.summary}
        doc={doc}
        theme={theme}
      >
        <div className="w-full max-w-md">
          <Mention>
            <span className="mb-1.5 block text-xs font-medium text-muted-foreground">
              输入 @ 唤起本地文档提及列表
            </span>
            <MentionInput placeholder="试试输入 @ 引用空间或文档…" />
            <MentionContent>
              <MentionItem value="京都秋季行程清单">京都秋季行程清单</MentionItem>
              <MentionItem value="12 月家庭预算">12 月家庭预算</MentionItem>
              <MentionItem value="本周学习复盘">本周学习复盘</MentionItem>
            </MentionContent>
          </Mention>
        </div>
      </AtomicDocStage>
    );
  }

  if (route === "atom-sortable") {
    return (
      <AtomicDocStage
        category={meta.groupLabel}
        title={meta.title}
        subtitle={meta.subtitle}
        summary={meta.summary}
        doc={doc}
        theme={theme}
      >
        <div className="w-full max-w-md">
          <Sortable value={sortItems} onValueChange={setSortItems} getItemValue={(i) => i.id}>
            <SortableContent className="flex flex-col gap-2.5">
              {sortItems.map((item) => (
                <SortableItem
                  key={item.id}
                  value={item.id}
                  className="flex items-center justify-between rounded-xl border border-border bg-background px-4 py-3 text-sm shadow-xs/5"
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
      </AtomicDocStage>
    );
  }

  if (route === "atom-timeline") {
    return (
      <AtomicDocStage
        category={meta.groupLabel}
        title={meta.title}
        subtitle={meta.subtitle}
        summary={meta.summary}
        doc={doc}
        theme={theme}
      >
        <div className="w-full max-w-lg">
          <Timeline activeIndex={1}>
            <TimelineItem>
              <TimelineDot />
              <TimelineConnector />
              <TimelineContent className="flex flex-col gap-1">
                <TimelineHeader>
                  <TimelineTime>09:15</TimelineTime>
                  <TimelineTitle>整理本周公开课摘录</TimelineTitle>
                </TimelineHeader>
                <TimelineDescription>已完成 4 篇课堂笔记归类并生成增量快照。</TimelineDescription>
              </TimelineContent>
            </TimelineItem>
            <TimelineItem>
              <TimelineDot />
              <TimelineConnector />
              <TimelineContent className="flex flex-col gap-1">
                <TimelineHeader>
                  <TimelineTime>10:30</TimelineTime>
                  <TimelineTitle>核对京都 5 日行程与预算</TimelineTitle>
                </TimelineHeader>
                <TimelineDescription>正在等待你确认第 3 天宇治行程安排。</TimelineDescription>
              </TimelineContent>
            </TimelineItem>
            <TimelineItem>
              <TimelineDot />
              <TimelineContent className="flex flex-col gap-1">
                <TimelineHeader>
                  <TimelineTime>16:00</TimelineTime>
                  <TimelineTitle>导出周末纸面复盘手册</TimelineTitle>
                </TimelineHeader>
                <TimelineDescription>按本周阅读与计划自动排版归档。</TimelineDescription>
              </TimelineContent>
            </TimelineItem>
          </Timeline>
        </div>
      </AtomicDocStage>
    );
  }

  if (route === "atom-color-picker") {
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
          <ColorPicker
            value={pickedColor}
            onValueChange={setPickedColor}
            inline
            className="w-80 rounded-2xl border border-border bg-background p-4 shadow-xs/5"
          >
            <ColorPickerArea className="h-36" />
            <div className="mt-3 flex flex-col gap-2.5">
              <ColorPickerHueSlider />
              <ColorPickerAlphaSlider />
            </div>
            <div className="mt-3 flex items-center gap-2">
              <ColorPickerSwatch />
              <ColorPickerFormatSelect />
              <ColorPickerInput />
            </div>
          </ColorPicker>
          <span className="font-mono text-xs text-muted-foreground">当前色值：{pickedColor}</span>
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
    >
      <div className="grid w-full max-w-3xl gap-5 md:grid-cols-2">
        <div className="flex flex-col gap-2">
          <span className="text-xs font-medium text-muted-foreground">
            VirtualList · 400 条快照零卡顿虚拟滚动
          </span>
          <VirtualList
            items={virtualRows}
            estimateSize={44}
            className="h-64 rounded-xl border border-border bg-background"
            getItemKey={(row) => row.id}
            renderItem={(row) => (
              <div className="flex items-center justify-between border-b border-border/60 px-4 py-2.5 text-xs">
                <span className="font-medium text-foreground">{row.title}</span>
                <span className="text-muted-foreground">
                  {row.space} · {row.time}
                </span>
              </div>
            )}
          />
        </div>

        <div className="flex flex-col gap-2">
          <span className="text-xs font-medium text-muted-foreground">
            Scroller · 边界柔隐滚动容器
          </span>
          <Scroller className="h-64 rounded-xl border border-border bg-background p-4">
            <div className="flex flex-col gap-2.5">
              {Array.from({ length: 12 }, (_, idx) => (
                <div
                  key={idx}
                  className="rounded-lg bg-surface-app/75 px-3 py-2 text-xs text-foreground"
                >
                  第 {idx + 1} 条灵感卡片：滚动时自动在顶部与底部呈现柔和渐隐边界。
                </div>
              ))}
            </div>
          </Scroller>
        </div>
      </div>
    </AtomicDocStage>
  );
}
