import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Columns3,
  LayoutGrid,
  Plus,
  Table2,
  X,
} from "lucide-react";
import type { HTMLAttributes, ReactNode } from "react";
import { useMemo, useState } from "react";
import { cn } from "../../lib/utils.ts";
import { ContentCard, type ContentCardTone } from "../coss/card.tsx";

export type CollectionTagTone = "sage" | "amber" | "mist" | "stone";
export type CollectionLayoutMode = "table" | "gallery" | "kanban";
export type CollectionItemStatus = "todo" | "in_progress" | "done";

export interface CollectionGroupDef {
  readonly id: string;
  readonly label: string;
  readonly tone: CollectionTagTone;
}

export interface CollectionItem {
  readonly id: string;
  readonly title: string;
  readonly topic: string;
  readonly groupId: string;
  readonly creator: string;
  readonly status?: CollectionItemStatus;
  readonly summary?: string;
  readonly updatedLabel?: string;
}

export interface CollectionFilterTab {
  readonly id: string;
  readonly label: string;
  readonly groupByType?: boolean;
  readonly statusFilter?: CollectionItemStatus;
}

export interface CollectionColumnLabels {
  readonly title?: string;
  readonly topic?: string;
  readonly type?: string;
  readonly creator?: string;
}

export interface CollectionTagProps extends HTMLAttributes<HTMLSpanElement> {
  tone?: CollectionTagTone;
  children: ReactNode;
}

const TAG_TONE_CLASS: Readonly<Record<CollectionTagTone, string>> = {
  sage: "silan-tag-sage",
  amber: "silan-tag-amber",
  mist: "silan-tag-mist",
  stone: "silan-tag-stone",
};

const TAG_TO_CARD_TONE: Readonly<Record<CollectionTagTone, ContentCardTone>> = {
  sage: "sage",
  amber: "warm",
  mist: "mist",
  stone: "stone",
};

const STATUS_LABEL: Readonly<Record<CollectionItemStatus, string>> = {
  todo: "待开始",
  in_progress: "进行中",
  done: "已整理",
};

export function CollectionTag({
  tone = "stone",
  className,
  children,
  ...rest
}: CollectionTagProps) {
  return (
    <span
      data-slot="collection-tag"
      data-tone={tone}
      className={cn(
        "inline-flex h-5 max-w-full shrink-0 items-center truncate rounded-[5px] border px-1.5 text-[11px] font-medium leading-none",
        TAG_TONE_CLASS[tone],
        className,
      )}
      {...rest}
    >
      {children}
    </span>
  );
}

const DEFAULT_FILTER_TABS: readonly CollectionFilterTab[] = [
  { id: "all", label: "全部条目", groupByType: false },
  { id: "todo", label: "待开始", groupByType: false, statusFilter: "todo" },
  { id: "by-type", label: "按类型分组", groupByType: true },
];

export interface CollectionViewProps extends Omit<HTMLAttributes<HTMLElement>, "title"> {
  title: string;
  subtitle?: string;
  groups: readonly CollectionGroupDef[];
  items: readonly CollectionItem[];
  onItemsChange?: (next: CollectionItem[]) => void;
  onAddItem?: (draft: Omit<CollectionItem, "id">) => void;
  onItemSelect?: (item: CollectionItem) => void;
  filterTabs?: readonly CollectionFilterTab[];
  defaultTabId?: string;
  layout?: CollectionLayoutMode;
  defaultLayout?: CollectionLayoutMode;
  onLayoutChange?: (next: CollectionLayoutMode) => void;
  columnLabels?: CollectionColumnLabels;
  onCreateView?: () => void;
  addPlaceholder?: string;
}

const LAYOUT_OPTIONS: readonly {
  readonly id: CollectionLayoutMode;
  readonly label: string;
  readonly IconComp: typeof Table2;
}[] = [
  { id: "table", label: "表格", IconComp: Table2 },
  { id: "gallery", label: "画廊", IconComp: LayoutGrid },
  { id: "kanban", label: "看板", IconComp: Columns3 },
];

export function CollectionView({
  title,
  subtitle,
  groups,
  items,
  onItemsChange,
  onAddItem,
  onItemSelect,
  filterTabs = DEFAULT_FILTER_TABS,
  defaultTabId = "by-type",
  layout: controlledLayout,
  defaultLayout = "table",
  onLayoutChange,
  columnLabels,
  onCreateView,
  addPlaceholder = "输入条目名称后回车…",
  className,
  ...rest
}: CollectionViewProps) {
  const [activeTabId, setActiveTabId] = useState(defaultTabId);
  const [extraTabs, setExtraTabs] = useState<CollectionFilterTab[]>([]);
  const [sortCol, setSortCol] = useState<"title" | "topic" | "groupId" | "creator" | null>(null);
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");
  const [internalLayout, setInternalLayout] = useState<CollectionLayoutMode>(defaultLayout);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [addingGroupId, setAddingGroupId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState("");
  const [draftTopic, setDraftTopic] = useState("");

  const layout = controlledLayout ?? internalLayout;
  const setLayout = (next: CollectionLayoutMode) => {
    setInternalLayout(next);
    onLayoutChange?.(next);
  };

  const cols = {
    title: columnLabels?.title ?? "标题",
    topic: columnLabels?.topic ?? "主题",
    type: columnLabels?.type ?? "类型",
    creator: columnLabels?.creator ?? "作者 / 来源",
  };

  const groupMap = useMemo(() => {
    const m = new Map<string, CollectionGroupDef>();
    for (const g of groups) m.set(g.id, g);
    return m;
  }, [groups]);

  const effectiveTabs = useMemo(() => {
    if (extraTabs.length === 0) return filterTabs;
    return [...filterTabs, ...extraTabs];
  }, [filterTabs, extraTabs]);

  const BUILTIN_EXTRA_VIEWS: readonly CollectionFilterTab[] = [
    { id: "__done__", label: "已整理", groupByType: false, statusFilter: "done" },
    { id: "__in_progress__", label: "进行中", groupByType: false, statusFilter: "in_progress" },
  ];
  const nextBuiltinExtra = BUILTIN_EXTRA_VIEWS.find(
    (candidate) => !effectiveTabs.some((t) => t.id === candidate.id),
  );
  const showAddViewBtn = Boolean(nextBuiltinExtra) || Boolean(onCreateView);

  const activeTab = useMemo(
    () => effectiveTabs.find((t) => t.id === activeTabId) ?? effectiveTabs[0]!,
    [effectiveTabs, activeTabId],
  );

  const visibleItems = useMemo(() => {
    const filtered = activeTab?.statusFilter
      ? items.filter((item) => item.status === activeTab.statusFilter)
      : items;
    if (!sortCol) return filtered;
    const dir = sortDir === "asc" ? 1 : -1;
    return [...filtered].sort((a, b) => {
      const av = sortCol === "groupId" ? (groupMap.get(a.groupId)?.label ?? a.groupId) : a[sortCol];
      const bv = sortCol === "groupId" ? (groupMap.get(b.groupId)?.label ?? b.groupId) : b[sortCol];
      return av.localeCompare(bv, "zh-Hans-CN") * dir;
    });
  }, [items, activeTab, sortCol, sortDir, groupMap]);

  const toggleSort = (col: "title" | "topic" | "groupId" | "creator") => {
    if (sortCol !== col) {
      setSortCol(col);
      setSortDir("asc");
    } else if (sortDir === "asc") {
      setSortDir("desc");
    } else {
      setSortCol(null);
    }
  };

  const cycleItemGroup = (item: CollectionItem) => {
    if (!onItemsChange || groups.length < 2) return;
    const idx = groups.findIndex((g) => g.id === item.groupId);
    const nextGroup = groups[(idx + 1) % groups.length];
    if (!nextGroup) return;
    onItemsChange(
      items.map((entry) => (entry.id === item.id ? { ...entry, groupId: nextGroup.id } : entry)),
    );
  };

  const toggleGroup = (groupId: string) => {
    setCollapsedGroups((prev) => ({ ...prev, [groupId]: !prev[groupId] }));
  };

  const commitDraft = (targetGroupId: string) => {
    const cleanTitle = draftTitle.trim();
    if (!cleanTitle) {
      setAddingGroupId(null);
      setDraftTitle("");
      setDraftTopic("");
      return;
    }
    const draft: Omit<CollectionItem, "id"> = {
      title: cleanTitle,
      topic: draftTopic.trim() || "待归类",
      groupId: targetGroupId,
      creator: "本机新增",
      status: activeTab?.statusFilter ?? "todo",
      summary: "刚刚加入的结构化条目，可随时补充摘要与关联文档。",
      updatedLabel: "刚刚",
    };
    if (onAddItem) {
      onAddItem(draft);
    } else if (onItemsChange) {
      onItemsChange([
        ...items,
        { ...draft, id: `col-${Date.now()}-${items.length + 1}` },
      ]);
    }
    setAddingGroupId(null);
    setDraftTitle("");
    setDraftTopic("");
  };

  const startAdding = (groupId: string) => {
    setCollapsedGroups((prev) => ({ ...prev, [groupId]: false }));
    setAddingGroupId(groupId);
    setDraftTitle("");
    setDraftTopic("");
  };

  const renderTableRow = (item: CollectionItem, index: number) => {
    const grp = groupMap.get(item.groupId);
    return (
      <div
        key={item.id}
        role="row"
        data-collection-row=""
        onClick={() => onItemSelect?.(item)}
        className={cn(
          "grid h-9 grid-cols-[36px_minmax(150px,1.45fr)_minmax(100px,1fr)_84px_minmax(90px,0.85fr)] items-center divide-x divide-border/45 text-[13px] transition-colors hover:bg-accent/45",
          onItemSelect && "cursor-pointer",
        )}
      >
        <div
          role="cell"
          className="flex h-full items-center justify-center font-mono text-xs tabular-nums text-muted-foreground/75"
        >
          {index + 1}
        </div>
        <div role="cell" className="flex h-full min-w-0 items-center px-3 font-normal text-foreground">
          <span className="truncate">{item.title}</span>
        </div>
        <div role="cell" className="flex h-full min-w-0 items-center px-3 text-muted-foreground">
          <span className="truncate">{item.topic}</span>
        </div>
        <div role="cell" className="flex h-full items-center px-2.5">
          {grp ? (
            onItemsChange && groups.length > 1 ? (
              <button
                type="button"
                title="点击原地切换类型分组"
                aria-label={`切换「${item.title}」类型（当前：${grp.label}）`}
                onClick={(e) => {
                  e.stopPropagation();
                  cycleItemGroup(item);
                }}
                className="cursor-pointer rounded-[5px] transition-opacity hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <CollectionTag tone={grp.tone}>{grp.label}</CollectionTag>
              </button>
            ) : (
              <CollectionTag tone={grp.tone}>{grp.label}</CollectionTag>
            )
          ) : null}
        </div>
        <div role="cell" className="flex h-full min-w-0 items-center px-3 text-foreground/85">
          <span className="truncate">{item.creator}</span>
        </div>
      </div>
    );
  };

  const renderInlineAddRow = (groupId: string) => {
    const grp = groupMap.get(groupId);
    if (addingGroupId === groupId) {
      return (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            commitDraft(groupId);
          }}
          className="grid h-9 grid-cols-[36px_minmax(150px,1.45fr)_minmax(100px,1fr)_84px_minmax(90px,0.85fr)] items-center divide-x divide-border/45 border-t border-border/55 bg-surface-subtle/50 text-[13px]"
        >
          <div className="flex h-full items-center justify-center text-muted-foreground/75">
            <Plus className="size-3.5" aria-hidden="true" />
          </div>
          <div className="flex h-full min-w-0 items-center px-2.5">
            <input
              type="text"
              autoFocus
              value={draftTitle}
              onChange={(e) => setDraftTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  setAddingGroupId(null);
                  setDraftTitle("");
                  setDraftTopic("");
                }
              }}
              placeholder={addPlaceholder}
              aria-label={`新增${grp?.label ?? ""}条目名称`}
              className="h-7 w-full border-0 bg-transparent text-[13px] text-foreground placeholder:text-muted-foreground outline-none"
            />
          </div>
          <div className="flex h-full min-w-0 items-center px-2.5">
            <input
              type="text"
              value={draftTopic}
              onChange={(e) => setDraftTopic(e.target.value)}
              placeholder="主题（可选）"
              aria-label="新条目主题"
              className="h-7 w-full border-0 bg-transparent text-xs text-foreground placeholder:text-muted-foreground outline-none"
            />
          </div>
          <div className="flex h-full items-center px-2.5">
            {grp ? <CollectionTag tone={grp.tone}>{grp.label}</CollectionTag> : null}
          </div>
          <div className="flex h-full items-center justify-end gap-1 px-2">
            <button
              type="submit"
              className="inline-flex h-6 cursor-pointer items-center rounded-[5px] bg-primary px-2 text-[11px] font-medium text-primary-foreground transition-opacity hover:opacity-90"
            >
              添加
            </button>
            <button
              type="button"
              onClick={() => setAddingGroupId(null)}
              className="inline-flex h-6 cursor-pointer items-center rounded-[5px] px-1.5 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              取消
            </button>
          </div>
        </form>
      );
    }

    return (
      <button
        type="button"
        data-collection-add={groupId}
        onClick={() => startAdding(groupId)}
        className="group/add flex h-8 w-full cursor-pointer items-center border-t border-border/55 bg-card text-left text-xs text-muted-foreground/70 transition-colors hover:bg-accent/40 hover:text-foreground"
      >
        <span className="flex w-9 shrink-0 items-center justify-center">
          <Plus className="size-3.5" aria-hidden="true" />
        </span>
        <span className="px-3 opacity-0 transition-opacity group-hover/add:opacity-100">
          在「{grp?.label ?? "合集"}」中新增条目
        </span>
      </button>
    );
  };

  const canMutate = Boolean(onAddItem || onItemsChange);
  const defaultAddGroupId = groups[0]?.id ?? "default";

  return (
    <section
      data-slot="collection-view"
      data-layout={layout}
      className={cn("flex flex-col gap-3", className)}
      {...rest}
    >
      {/* Header: Craft clean title + hairline rule */}
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-border/65 pb-2.5">
        <div className="flex items-baseline gap-2.5">
          <h2 className="m-0 text-[16px] font-semibold tracking-[-0.015em] text-foreground">
            {title}
          </h2>
          {subtitle ? <span className="text-xs text-muted-foreground">{subtitle}</span> : null}
        </div>
        <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
          {visibleItems.length} 条记录
        </span>
      </div>

      {/* View Filter Tabs (Left) + 3-Layout Switcher (Right) */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          role="tablist"
          aria-label="合集筛选视图"
          className="flex flex-wrap items-center gap-1"
        >
          {effectiveTabs.map((tab) => {
            const active = tab.id === activeTab?.id;
            const isExtra = extraTabs.some((t) => t.id === tab.id);
            const removeExtra = () => {
              setExtraTabs((prev) => prev.filter((t) => t.id !== tab.id));
              if (activeTabId === tab.id) setActiveTabId(defaultTabId);
            };
            return (
              <span key={tab.id} className="inline-flex items-center">
                <button
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setActiveTabId(tab.id)}
                  className={cn(
                    "inline-flex h-7 cursor-pointer items-center gap-1 rounded-[6px] px-2.5 text-xs transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    active
                      ? "bg-fill-active font-medium text-foreground"
                      : "font-normal text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                  )}
                >
                  <span>{tab.label}</span>
                  {isExtra ? (
                    <span
                      role="button"
                      tabIndex={0}
                      aria-label={`移除${tab.label}视图`}
                      onClick={(e) => {
                        e.stopPropagation();
                        removeExtra();
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          e.stopPropagation();
                          removeExtra();
                        }
                      }}
                      className="inline-flex size-4 items-center justify-center rounded text-muted-foreground/80 hover:text-foreground"
                    >
                      <X className="size-3" aria-hidden="true" />
                    </span>
                  ) : null}
                </button>
              </span>
            );
          })}
          {showAddViewBtn ? (
            <button
              type="button"
              aria-label={nextBuiltinExtra ? `新建${nextBuiltinExtra.label}筛选视图` : "新建筛选视图"}
              title={nextBuiltinExtra ? `新增「${nextBuiltinExtra.label}」筛选视图` : "新建筛选视图"}
              onClick={() => {
                if (nextBuiltinExtra) {
                  setExtraTabs((prev) => [...prev, nextBuiltinExtra]);
                  setActiveTabId(nextBuiltinExtra.id);
                }
                onCreateView?.();
              }}
              className="inline-flex size-7 cursor-pointer items-center justify-center rounded-[6px] text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground"
            >
              <Plus className="size-3.5" aria-hidden="true" />
            </button>
          ) : null}
        </div>

        <div
          role="radiogroup"
          aria-label="合集展示形态"
          className="inline-flex items-center gap-0.5 rounded-[8px] bg-card-tray p-0.5 border border-border/50"
        >
          {LAYOUT_OPTIONS.map(({ id, label, IconComp }) => {
            const active = layout === id;
            return (
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => setLayout(id)}
                className={cn(
                  "inline-flex h-6 cursor-pointer items-center gap-1.5 rounded-[6px] px-2 text-[11.5px] transition-all outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  active
                    ? "bg-card font-medium text-foreground shadow-xs"
                    : "font-normal text-muted-foreground hover:text-foreground",
                )}
              >
                <IconComp className="size-3.5 shrink-0" aria-hidden="true" />
                <span>{label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Layout 1: Craft Grouped Table (1:1 craft-organize-collections-full.png) */}
      {layout === "table" ? (
        <div
          data-collection-surface="table"
          className="overflow-x-auto rounded-[14px] border border-border/55 bg-card-tray p-2.5"
        >
          <div className="min-w-[540px]">
            {/* Quiet tray-level clickable sortable column header row */}
            <div
              role="row"
              className="grid grid-cols-[36px_minmax(150px,1.45fr)_minmax(100px,1fr)_84px_minmax(90px,0.85fr)] items-center pb-2 text-[11.5px] font-normal text-muted-foreground"
            >
              <span className="text-center font-mono">#</span>
              {(
                [
                  { id: "title", label: cols.title, px: "px-3" },
                  { id: "topic", label: cols.topic, px: "px-3" },
                  { id: "groupId", label: cols.type, px: "px-2.5" },
                  { id: "creator", label: cols.creator, px: "px-3" },
                ] as const
              ).map((col) => {
                const isSorted = sortCol === col.id;
                return (
                  <button
                    key={col.id}
                    type="button"
                    onClick={() => toggleSort(col.id)}
                    className={cn(
                      "inline-flex cursor-pointer items-center gap-1 text-left transition-colors hover:text-foreground",
                      col.px,
                      isSorted && "font-medium text-foreground",
                    )}
                  >
                    <span>{col.label}</span>
                    {isSorted ? (
                      sortDir === "asc" ? (
                        <ArrowUp className="size-3 opacity-75" aria-hidden="true" />
                      ) : (
                        <ArrowDown className="size-3 opacity-75" aria-hidden="true" />
                      )
                    ) : null}
                  </button>
                );
              })}
            </div>

            {activeTab?.groupByType ? (
              <div className="flex flex-col gap-2.5">
                {groups.map((grp) => {
                  const groupRows = visibleItems.filter((item) => item.groupId === grp.id);
                  const isCollapsed = Boolean(collapsedGroups[grp.id]);
                  return (
                    <div
                      key={grp.id}
                      role="rowgroup"
                      data-collection-group={grp.id}
                      className="overflow-hidden rounded-[10px] border border-border/75 bg-card shadow-xs"
                    >
                      <button
                        type="button"
                        aria-expanded={!isCollapsed}
                        onClick={() => toggleGroup(grp.id)}
                        className="flex h-9 w-full cursor-pointer items-center gap-1 bg-card pr-3 text-left transition-colors hover:bg-accent/35"
                      >
                        <span className="flex w-9 shrink-0 items-center justify-center text-muted-foreground/75">
                          {isCollapsed ? (
                            <ChevronRight className="size-3.5" aria-hidden="true" />
                          ) : (
                            <ChevronDown className="size-3.5" aria-hidden="true" />
                          )}
                        </span>
                        <span className="px-2 text-[13px] font-medium text-foreground">
                          {grp.label}
                        </span>
                        <span className="font-mono text-[11px] tabular-nums text-muted-foreground/70">
                          {groupRows.length}
                        </span>
                      </button>

                      {!isCollapsed ? (
                        <div className="divide-y divide-border/55 border-t border-border/55">
                          {groupRows.map((item, idx) => renderTableRow(item, idx))}
                          {canMutate ? renderInlineAddRow(grp.id) : null}
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="overflow-hidden rounded-[10px] border border-border/75 bg-card shadow-xs">
                <div className="divide-y divide-border/55">
                  {visibleItems.length > 0 ? (
                    visibleItems.map((item, idx) => renderTableRow(item, idx))
                  ) : (
                    <div className="px-4 py-6 text-center text-xs text-muted-foreground">
                      当前筛选条件下暂无条目
                    </div>
                  )}
                  {canMutate ? renderInlineAddRow(defaultAddGroupId) : null}
                </div>
              </div>
            )}
          </div>
        </div>
      ) : null}

      {/* Layout 2: Craft Paper Gallery (3px ultra-delicate rim ContentCard, respects groupByType) */}
      {layout === "gallery" ? (
        <div
          data-collection-surface="gallery"
          className="flex flex-col gap-4 rounded-[14px] border border-border/55 bg-card-tray p-3.5"
        >
          {activeTab?.groupByType ? (
            groups.map((grp) => {
              const groupItems = visibleItems.filter((item) => item.groupId === grp.id);
              if (groupItems.length === 0) return null;
              return (
                <div key={grp.id} data-collection-gallery-group={grp.id} className="flex flex-col gap-2.5">
                  <div className="flex items-center gap-2 px-0.5">
                    <CollectionTag tone={grp.tone}>{grp.label}</CollectionTag>
                    <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                      {groupItems.length}
                    </span>
                  </div>
                  <div className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
                    {groupItems.map((item) => (
                      <ContentCard
                        key={item.id}
                        tone={TAG_TO_CARD_TONE[grp.tone]}
                        title={item.title}
                        meta={`${item.topic} · ${item.creator}`}
                        badge={<CollectionTag tone={grp.tone}>{grp.label}</CollectionTag>}
                        onClick={() => onItemSelect?.(item)}
                        preview={
                          <p className="m-0 line-clamp-3 text-[12px] leading-[1.65] text-muted-foreground">
                            {item.summary ??
                              `${item.topic} 方向核心资料，来自 ${item.creator}，已收录至本机结构化合集。`}
                          </p>
                        }
                        footer={
                          <>
                            <span>{item.status ? STATUS_LABEL[item.status] : "已收录"}</span>
                            <span>{item.updatedLabel ?? "本机索引"}</span>
                          </>
                        }
                      />
                    ))}
                  </div>
                </div>
              );
            })
          ) : (
            <div className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
              {visibleItems.map((item) => {
                const grp = groupMap.get(item.groupId);
                return (
                  <ContentCard
                    key={item.id}
                    tone={grp ? TAG_TO_CARD_TONE[grp.tone] : "none"}
                    title={item.title}
                    meta={`${item.topic} · ${item.creator}`}
                    badge={grp ? <CollectionTag tone={grp.tone}>{grp.label}</CollectionTag> : undefined}
                    onClick={() => onItemSelect?.(item)}
                    preview={
                      <p className="m-0 line-clamp-3 text-[12px] leading-[1.65] text-muted-foreground">
                        {item.summary ??
                          `${item.topic} 方向核心资料，来自 ${item.creator}，已收录至本机结构化合集。`}
                      </p>
                    }
                    footer={
                      <>
                        <span>{item.status ? STATUS_LABEL[item.status] : "已收录"}</span>
                        <span>{item.updatedLabel ?? "本机索引"}</span>
                      </>
                    }
                  />
                );
              })}
            </div>
          )}
        </div>
      ) : null}

      {/* Layout 3: Structured Kanban Columns */}
      {layout === "kanban" ? (
        <div
          data-collection-surface="kanban"
          className="grid gap-3 rounded-[14px] border border-border/55 bg-card-tray p-3 md:grid-cols-3"
        >
          {groups.map((grp) => {
            const colItems = visibleItems.filter((item) => item.groupId === grp.id);
            return (
              <div
                key={grp.id}
                data-collection-kanban-col={grp.id}
                className="flex flex-col gap-2 rounded-[11px] border border-border/50 bg-background/55 p-2.5 dark:bg-background/35"
              >
                <div className="flex items-center justify-between px-1 pb-0.5">
                  <div className="flex items-center gap-2">
                    <CollectionTag tone={grp.tone}>{grp.label}</CollectionTag>
                    <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                      {colItems.length}
                    </span>
                  </div>
                </div>

                <div className="flex flex-col gap-2">
                  {colItems.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => onItemSelect?.(item)}
                      className="flex cursor-pointer flex-col gap-1.5 rounded-[10px] border border-border/75 bg-card p-3 text-left shadow-card transition-[transform,box-shadow,border-color] duration-150 hover:-translate-y-0.5 hover:border-border-strong hover:shadow-card-lifted"
                    >
                      <span className="text-[13px] font-medium leading-snug text-foreground">
                        {item.title}
                      </span>
                      <span className="line-clamp-2 text-[11.5px] leading-relaxed text-muted-foreground">
                        {item.summary ?? item.topic}
                      </span>
                      <div className="flex items-center justify-between border-t border-border/45 pt-1.5 text-[11px] text-muted-foreground">
                        <span className="truncate">{item.creator}</span>
                        <span className="shrink-0">{item.topic}</span>
                      </div>
                    </button>
                  ))}
                </div>

                {canMutate ? (
                  addingGroupId === grp.id ? (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        commitDraft(grp.id);
                      }}
                      className="flex flex-col gap-1.5 rounded-[10px] border border-input bg-card p-2.5 shadow-xs"
                    >
                      <input
                        type="text"
                        autoFocus
                        value={draftTitle}
                        onChange={(e) => setDraftTitle(e.target.value)}
                        placeholder={addPlaceholder}
                        aria-label={`在${grp.label}列新增条目`}
                        className="h-7 w-full border-0 bg-transparent text-xs text-foreground placeholder:text-muted-foreground outline-none"
                      />
                      <div className="flex items-center justify-end gap-1">
                        <button
                          type="button"
                          onClick={() => setAddingGroupId(null)}
                          className="h-6 cursor-pointer rounded-[5px] px-2 text-[11px] text-muted-foreground hover:bg-accent"
                        >
                          取消
                        </button>
                        <button
                          type="submit"
                          className="h-6 cursor-pointer rounded-[5px] bg-primary px-2 text-[11px] font-medium text-primary-foreground"
                        >
                          添加
                        </button>
                      </div>
                    </form>
                  ) : (
                    <button
                      type="button"
                      onClick={() => startAdding(grp.id)}
                      className="mt-auto inline-flex h-7 w-full cursor-pointer items-center gap-1.5 rounded-[7px] px-2 text-xs text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground"
                    >
                      <Plus className="size-3.5" aria-hidden="true" />
                      <span>新增{grp.label}</span>
                    </button>
                  )
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}
    </section>
  );
}
