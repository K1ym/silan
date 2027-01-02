import { useEffect, useMemo, useState } from "react";
import type { CanvasDocument, NoteDocument, Space } from "@silan/contracts";
import {
  ArtifactCard,
  Badge,
  Button,
  Combobox,
  EmptyState,
  Icon,
  Input,
  SegmentedControl,
  type IconName,
} from "@silan/ui/components";
import { formatRelativeTime } from "../lib/note-ops.ts";
import type { SpaceMountRootView } from "../transport/types.ts";
import { buildRichNoteExcerpt } from "./SpaceHomeView.tsx";

export type ArtifactScopeMode = "deliverables" | "all";
export type ArtifactFilterTab = "all" | "notes" | "canvases" | "tools" | "pinned";
export type ArtifactSortMode = "updated" | "title";
export type ArtifactViewMode = "grid" | "list";
export type ArtifactMountRef = SpaceMountRootView | string;

export interface ArtifactsLibraryViewProps {
  readonly spaces: readonly Space[];
  readonly notesBySpace: Readonly<Record<string, readonly NoteDocument[]>>;
  readonly canvasesBySpace: Readonly<Record<string, readonly CanvasDocument[]>>;
  readonly mountsBySpace?: Readonly<Record<string, readonly ArtifactMountRef[]>>;
  readonly initialSpaceId?: string | null;
  readonly onOpenNote: (spaceId: string, noteId: string) => void;
  readonly onOpenCanvas: (spaceId: string, canvasId: string) => void;
  readonly onOpenSpace: (spaceId: string) => void;
  readonly onCreateNote: (spaceId: string) => void;
  readonly onCreateCanvas: (spaceId: string) => void;
  readonly onTogglePinNote?: (spaceId: string, noteId: string, nextPinned: boolean) => Promise<void> | void;
  readonly onOpenMobileMenu?: () => void;
  readonly onToast?: (msg: string) => void;
}

interface UnifiedArtifactItem {
  readonly id: string;
  readonly kind: "note" | "canvas";
  readonly spaceId: string;
  readonly spaceName: string;
  readonly title: string;
  readonly snippet: string;
  readonly kindLabel: string;
  readonly icon: IconName;
  readonly updatedAtMs: number;
  readonly isTool: boolean;
  readonly isPinned: boolean;
  readonly isDeliverable: boolean;
  readonly isMounted: boolean;
  readonly searchText: string;
}

const ALL_SPACES_VALUE = "__all__";
const DELIVERABLE_TAGS = new Set([
  "pinned",
  "定稿",
  "成果",
  "精选",
  "deliverable",
  "published",
  "featured",
]);

function hasDeliverableTag(tags?: readonly string[]): boolean {
  if (!tags || tags.length === 0) return false;
  return tags.some((raw) => {
    const clean = raw.trim().replace(/^#/, "");
    return DELIVERABLE_TAGS.has(clean) || DELIVERABLE_TAGS.has(clean.toLowerCase());
  });
}

function isNotePersonalTool(note: NoteDocument): boolean {
  return note.blocks.some((b) => b.kind === "surface");
}

function isCanvasPersonalTool(canvas: CanvasDocument): boolean {
  return (canvas.nodes ?? []).some((n) => Boolean(n.silan?.surfaceSpec));
}

function getNoteKindInfo(note: NoteDocument, isTool: boolean): { readonly label: string; readonly icon: IconName } {
  if (isTool) return { label: "个人工具", icon: "wrench" };
  if (note.pageKind === "wiki" || note.tags?.includes("wiki")) {
    return { label: "知识词条", icon: "bookOpen" };
  }
  if (note.pageKind === "daily" || note.tags?.includes("daily")) {
    return { label: "每日页", icon: "calendar" };
  }
  return { label: "动态笔记", icon: "fileText" };
}

function buildCanvasSnippet(canvas: CanvasDocument, isTool: boolean): string {
  const nodes = canvas.nodes ?? [];
  const surfaceNode = nodes.find((n) => Boolean(n.silan?.surfaceSpec));
  if (isTool && surfaceNode?.silan?.surfaceSpec) {
    const spec = surfaceNode.silan.surfaceSpec;
    return spec.summary ? `${spec.title} · ${spec.summary}` : `交互工具：${spec.title}`;
  }
  const textPreviews = nodes
    .filter((n): n is Extract<typeof n, { type: "text" }> => n.type === "text" && Boolean(n.text?.trim()))
    .map((n) => n.text.replace(/\s+/g, " ").trim())
    .slice(0, 2);
  if (textPreviews.length > 0) {
    const joined = textPreviews.join(" · ");
    return joined.length > 160 ? `${joined.slice(0, 160)}…` : joined;
  }
  const summary = canvas as CanvasDocument & { readonly nodeCount?: number; readonly edgeCount?: number };
  const nodeCount = summary.nodeCount ?? nodes.length;
  const edgeCount = summary.edgeCount ?? canvas.edges?.length ?? 0;
  return `包含 ${nodeCount} 个节点与 ${edgeCount} 条连线`;
}

export function ArtifactsLibraryView({
  spaces,
  notesBySpace,
  canvasesBySpace,
  mountsBySpace = {},
  initialSpaceId,
  onOpenNote,
  onOpenCanvas,
  onOpenSpace,
  onCreateNote,
  onCreateCanvas,
  onTogglePinNote,
  onOpenMobileMenu,
  onToast,
}: ArtifactsLibraryViewProps) {
  const [scopeMode, setScopeMode] = useState<ArtifactScopeMode>("deliverables");
  const [filterTab, setFilterTab] = useState<ArtifactFilterTab>("all");
  const [spaceFilter, setSpaceFilter] = useState<string>(initialSpaceId || ALL_SPACES_VALUE);
  const [searchQuery, setSearchQuery] = useState("");
  const [sortMode, setSortMode] = useState<ArtifactSortMode>("updated");
  const [viewMode, setViewMode] = useState<ArtifactViewMode>("grid");
  const [togglingPinId, setTogglingPinId] = useState<string | null>(null);

  useEffect(() => {
    if (initialSpaceId !== undefined) {
      setSpaceFilter(initialSpaceId || ALL_SPACES_VALUE);
    }
  }, [initialSpaceId]);

  const spaceNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const sp of spaces) map.set(sp.id, sp.name);
    return map;
  }, [spaces]);

  const spaceOptions = useMemo(
    () => [
      { value: ALL_SPACES_VALUE, label: "全部空间" },
      ...spaces.map((sp) => ({
        value: sp.id,
        label: sp.name,
        description: mountsBySpace[sp.id]?.length ? `含 ${mountsBySpace[sp.id]!.length} 个挂载目录` : undefined,
      })),
    ],
    [mountsBySpace, spaces],
  );

  const scopedArtifacts = useMemo<UnifiedArtifactItem[]>(() => {
    const isAllSpaces = spaceFilter === ALL_SPACES_VALUE;
    const noteMap = new Map<string, { readonly spaceKey: string; readonly note: NoteDocument }>();
    const canvasMap = new Map<string, { readonly spaceKey: string; readonly canvas: CanvasDocument }>();

    const spaceKeys = isAllSpaces
      ? [...new Set([...spaces.map((s) => s.id), ...Object.keys(notesBySpace), ...Object.keys(canvasesBySpace)])]
      : [spaceFilter];

    for (const spaceKey of spaceKeys) {
      for (const note of notesBySpace[spaceKey] ?? []) {
        const existing = noteMap.get(note.id);
        if (!existing || (isAllSpaces && spaceKey === note.spaceId)) {
          noteMap.set(note.id, { spaceKey, note });
        }
      }
      for (const canvas of canvasesBySpace[spaceKey] ?? []) {
        const existing = canvasMap.get(canvas.id);
        if (!existing || (isAllSpaces && spaceKey === canvas.spaceId)) {
          canvasMap.set(canvas.id, { spaceKey, canvas });
        }
      }
    }

    const items: UnifiedArtifactItem[] = [];

    for (const { spaceKey, note } of noteMap.values()) {
      const targetSpaceId = isAllSpaces ? note.spaceId : spaceKey;
      const spaceName = spaceNameMap.get(targetSpaceId) ?? spaceNameMap.get(note.spaceId) ?? "未命名空间";
      const isTool = isNotePersonalTool(note);
      const isPinned = Boolean(note.tags?.includes("pinned"));
      const isDeliverable = hasDeliverableTag(note.tags);
      const richExcerpt = buildRichNoteExcerpt(note);
      const snippet = richExcerpt || "空白笔记";
      const kindInfo = getNoteKindInfo(note, isTool);
      const tagsText = (note.tags ?? []).join(" ");
      items.push({
        id: note.id,
        kind: "note",
        spaceId: targetSpaceId,
        spaceName,
        title: note.title || "未命名动态笔记",
        snippet,
        kindLabel: kindInfo.label,
        icon: kindInfo.icon,
        updatedAtMs: note.updatedAtMs ?? note.createdAtMs ?? 0,
        isTool,
        isPinned,
        isDeliverable,
        isMounted: note.spaceId !== spaceKey,
        searchText: `${note.title} ${snippet} ${spaceName} ${tagsText}`.toLowerCase(),
      });
    }

    for (const { spaceKey, canvas } of canvasMap.values()) {
      const targetSpaceId = isAllSpaces ? canvas.spaceId : spaceKey;
      const spaceName = spaceNameMap.get(targetSpaceId) ?? spaceNameMap.get(canvas.spaceId) ?? "未命名空间";
      const isTool = isCanvasPersonalTool(canvas);
      const isPinned = Boolean(canvas.tags?.includes("pinned"));
      const isDeliverable = hasDeliverableTag(canvas.tags);
      const snippet = buildCanvasSnippet(canvas, isTool);
      const tagsText = (canvas.tags ?? []).join(" ");
      items.push({
        id: canvas.id,
        kind: "canvas",
        spaceId: targetSpaceId,
        spaceName,
        title: canvas.title || "未命名无边画布",
        snippet,
        kindLabel: isTool ? "个人工具画布" : "无边画布",
        icon: isTool ? "wrench" : "layoutGrid",
        updatedAtMs: canvas.updatedAtMs ?? canvas.createdAtMs ?? 0,
        isTool,
        isPinned,
        isDeliverable,
        isMounted: false,
        searchText: `${canvas.title} ${snippet} ${spaceName} ${tagsText}`.toLowerCase(),
      });
    }

    return items;
  }, [canvasesBySpace, notesBySpace, spaceFilter, spaceNameMap, spaces]);

  const deliverableCount = useMemo(
    () => scopedArtifacts.filter((item) => item.isDeliverable).length,
    [scopedArtifacts],
  );

  const baseModeArtifacts = useMemo(
    () => (scopeMode === "deliverables" ? scopedArtifacts.filter((i) => i.isDeliverable) : scopedArtifacts),
    [scopeMode, scopedArtifacts],
  );

  const counts = useMemo(() => {
    let notes = 0;
    let canvases = 0;
    let tools = 0;
    let pinned = 0;
    for (const item of baseModeArtifacts) {
      if (item.kind === "note") notes += 1;
      else canvases += 1;
      if (item.isTool) tools += 1;
      if (item.isPinned) pinned += 1;
    }
    return { all: baseModeArtifacts.length, notes, canvases, tools, pinned };
  }, [baseModeArtifacts]);

  const visibleArtifacts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const filtered = baseModeArtifacts.filter((item) => {
      if (filterTab === "notes" && item.kind !== "note") return false;
      if (filterTab === "canvases" && item.kind !== "canvas") return false;
      if (filterTab === "tools" && !item.isTool) return false;
      if (filterTab === "pinned" && !item.isPinned) return false;
      if (q && !item.searchText.includes(q)) return false;
      return true;
    });

    return [...filtered].sort((a, b) => {
      if (sortMode === "title") {
        return a.title.localeCompare(b.title, "zh-CN");
      }
      return b.updatedAtMs - a.updatedAtMs;
    });
  }, [baseModeArtifacts, filterTab, searchQuery, sortMode]);

  const activeCreateSpaceId =
    spaceFilter !== ALL_SPACES_VALUE && spaces.some((s) => s.id === spaceFilter)
      ? spaceFilter
      : (spaces[0]?.id ?? null);

  const selectedSpaceMountCount =
    spaceFilter !== ALL_SPACES_VALUE
      ? (mountsBySpace[spaceFilter]?.length ?? 0)
      : Object.values(mountsBySpace).reduce((sum, list) => sum + (list?.length ?? 0), 0);

  const handleTogglePin = async (item: UnifiedArtifactItem) => {
    if (!onTogglePinNote || item.kind !== "note") return;
    setTogglingPinId(item.id);
    try {
      await onTogglePinNote(item.spaceId, item.id, !item.isPinned);
      onToast?.(!item.isPinned ? `已选为定稿成果「${item.title}」` : `已取消置顶「${item.title}」`);
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : "更新定稿置顶状态失败");
    } finally {
      setTogglingPinId(null);
    }
  };

  const handleOpenItem = (item: UnifiedArtifactItem) => {
    if (item.kind === "note") onOpenNote(item.spaceId, item.id);
    else onOpenCanvas(item.spaceId, item.id);
  };

  const hasActiveFilter =
    filterTab !== "all" || spaceFilter !== ALL_SPACES_VALUE || searchQuery.trim().length > 0;
  const candidateDraftNotes = useMemo(
    () => scopedArtifacts.filter((i) => i.kind === "note" && !i.isDeliverable).slice(0, 3),
    [scopedArtifacts],
  );

  return (
    <div className="h-full w-full flex flex-col bg-surface overflow-hidden">
      <div className="flex-1 min-h-0 overflow-y-auto">
        <div className="@container w-full max-w-[1080px] mx-auto px-6 md:px-10 pt-7 pb-12 space-y-6">
          <header className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-3 min-w-0">
              {onOpenMobileMenu ? (
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="打开导航"
                  onClick={onOpenMobileMenu}
                  className="md:hidden shrink-0"
                >
                  <Icon name="menu" size="md" />
                </Button>
              ) : null}
              <div className="flex items-baseline gap-3 min-w-0">
                <h1 className="font-editorial text-display font-semibold tracking-tight text-ink">
                  成果
                </h1>
                <span className="text-caption text-ink-muted tabular-nums shrink-0">
                  {scopeMode === "deliverables"
                    ? `已定稿 ${deliverableCount} 项 · 共 ${scopedArtifacts.length} 项`
                    : `共 ${scopedArtifacts.length} 项`}
                </span>
                {selectedSpaceMountCount > 0 ? (
                  <Badge tone="neutral" size="xs" icon="folder" className="hidden sm:inline-flex tabular-nums">
                    {selectedSpaceMountCount} 个挂载目录
                  </Badge>
                ) : null}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <SegmentedControl
                ariaLabel="成果范围切换"
                value={scopeMode}
                onValueChange={(next) => setScopeMode(next as ArtifactScopeMode)}
                options={[
                  { value: "deliverables", label: "已定稿成果", count: deliverableCount },
                  { value: "all", label: "全部作品", count: scopedArtifacts.length },
                ]}
              />
              {activeCreateSpaceId ? (
                <>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => onCreateCanvas(activeCreateSpaceId)}
                    className="hidden sm:inline-flex"
                  >
                    <Icon name="layers" size="sm" />
                    新建画布
                  </Button>
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => onCreateNote(activeCreateSpaceId)}
                  >
                    <Icon name="plus" size="sm" />
                    新建笔记
                  </Button>
                </>
              ) : null}
            </div>
          </header>

          {/* Unified Single-Row Filter, Space & Sort Toolbar */}
          <div className="flex flex-col gap-3 @3xl:flex-row @3xl:items-center @3xl:justify-between border-b border-hairline pb-4">
            <div className="overflow-x-auto">
              <SegmentedControl
                ariaLabel="成果类型筛选"
                value={filterTab}
                onValueChange={(next) => setFilterTab(next as ArtifactFilterTab)}
                options={[
                  { value: "all", label: "全部", count: counts.all },
                  { value: "notes", label: "笔记", count: counts.notes },
                  { value: "canvases", label: "画布", count: counts.canvases },
                  { value: "tools", label: "个人工具", count: counts.tools },
                  { value: "pinned", label: "已置顶", count: counts.pinned },
                ]}
              />
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <div className="w-48 min-w-[168px]">
                <Input
                  aria-label="搜索成果"
                  size="sm"
                  prefixIcon="search"
                  clearable
                  value={searchQuery}
                  onValueChange={setSearchQuery}
                  placeholder="搜索标题、正文或标签…"
                />
              </div>

              <div className="w-40 shrink-0">
                <Combobox
                  ariaLabel="按空间筛选"
                  size="sm"
                  allowCustomValue={false}
                  prefixIcon="folder"
                  value={spaceFilter}
                  onValueChange={(next) => setSpaceFilter(next || ALL_SPACES_VALUE)}
                  options={spaceOptions}
                  placeholder="全部空间"
                  emptyMessage="未找到匹配空间"
                />
              </div>

              <SegmentedControl
                ariaLabel="排序方式"
                value={sortMode}
                onValueChange={setSortMode}
                options={[
                  { value: "updated", label: "最近更新" },
                  { value: "title", label: "标题" },
                ]}
              />

              <div className="hidden sm:inline-flex items-center gap-1">
                <Button
                  variant={viewMode === "grid" ? "secondary" : "ghost"}
                  size="icon"
                  aria-label="卡片网格视图"
                  aria-pressed={viewMode === "grid"}
                  onClick={() => setViewMode("grid")}
                >
                  <Icon name="layoutGrid" size="sm" />
                </Button>
                <Button
                  variant={viewMode === "list" ? "secondary" : "ghost"}
                  size="icon"
                  aria-label="列表视图"
                  aria-pressed={viewMode === "list"}
                  onClick={() => setViewMode("list")}
                >
                  <Icon name="list" size="sm" />
                </Button>
              </div>
            </div>
          </div>

          {/* Content Area */}
          {visibleArtifacts.length === 0 ? (
            <div className="rounded-card border border-hairline bg-surface p-4 space-y-4">
              {scopeMode === "deliverables" && scopedArtifacts.length > 0 && !hasActiveFilter ? (
                <>
                  <EmptyState
                    icon="pin"
                    title="尚未标记已定稿成果"
                    description="在空间或「全部作品」中将完成的笔记置顶，或添加 #定稿 / #成果 标签，即可将日常草稿与定稿作品清晰区分。"
                    action={
                      <Button variant="primary" size="sm" onClick={() => setScopeMode("all")}>
                        浏览全部作品（{scopedArtifacts.length}）
                      </Button>
                    }
                  />
                  {onTogglePinNote && candidateDraftNotes.length > 0 ? (
                    <div className="pt-3 border-t border-hairline space-y-2">
                      <span className="text-micro font-medium text-ink-muted">
                        一键将近期笔记标为定稿成果：
                      </span>
                      <div className="flex flex-wrap items-center gap-2">
                        {candidateDraftNotes.map((draft) => (
                          <Button
                            key={draft.id}
                            variant="secondary"
                            size="xs"
                            disabled={togglingPinId === draft.id}
                            onClick={() => void handleTogglePin(draft)}
                          >
                            <Icon name="pin" size="sm" />
                            <span>设为定稿：{draft.title}</span>
                          </Button>
                        ))}
                      </div>
                    </div>
                  ) : null}
                </>
              ) : (
                <EmptyState
                  icon={filterTab === "tools" ? "wrench" : filterTab === "pinned" ? "pin" : "layers"}
                  title={
                    spaces.length === 0
                      ? "还没有可用的工作空间"
                      : hasActiveFilter
                        ? "当前筛选条件下暂无成果"
                        : "这里会汇集你全部的笔记、画布与个人工具"
                  }
                  description={
                    !hasActiveFilter && spaces.length > 0
                      ? "将完成的文稿或画布置顶，或添加 #定稿 标签，即可收入「已定稿成果」。"
                      : undefined
                  }
                  action={
                    hasActiveFilter ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => {
                          setFilterTab("all");
                          setSpaceFilter(ALL_SPACES_VALUE);
                          setSearchQuery("");
                        }}
                      >
                        重置筛选
                      </Button>
                    ) : activeCreateSpaceId ? (
                      <Button
                        variant="primary"
                        size="sm"
                        onClick={() => onCreateNote(activeCreateSpaceId)}
                      >
                        新建动态笔记
                      </Button>
                    ) : undefined
                  }
                  secondaryAction={
                    !hasActiveFilter && activeCreateSpaceId ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => onCreateCanvas(activeCreateSpaceId)}
                      >
                        新建无边画布
                      </Button>
                    ) : undefined
                  }
                />
              )}
            </div>
          ) : viewMode === "grid" ? (
            <div
              aria-label="成果网格列表"
              className="grid grid-cols-1 @sm:grid-cols-2 @2xl:grid-cols-3 @4xl:grid-cols-4 gap-4"
            >
              {visibleArtifacts.map((item) => {
                const canTogglePin = Boolean(onTogglePinNote && item.kind === "note");
                const isBusy = togglingPinId === item.id;
                return (
                  <article key={`${item.kind}:${item.id}`} className="flex flex-col">
                    <ArtifactCard
                      title={item.title}
                      snippet={item.snippet}
                      kindLabel={item.kindLabel}
                      icon={item.icon}
                      spaceName={item.spaceName}
                      onSpaceClick={() => onOpenSpace(item.spaceId)}
                      updatedLabel={formatRelativeTime(item.updatedAtMs)}
                      statusLabel={item.isDeliverable ? "已定稿" : undefined}
                      statusTone="accent"
                      mountedBadge={item.isMounted}
                      headerAction={
                        canTogglePin ? (
                          <button
                            type="button"
                            disabled={isBusy}
                            aria-label={item.isPinned ? `取消置顶 ${item.title}` : `置顶 ${item.title}`}
                            aria-pressed={item.isPinned}
                            title={item.isPinned ? "取消定稿置顶" : "标为已定稿成果"}
                            onClick={() => void handleTogglePin(item)}
                            className={`h-6 px-1.5 rounded-pill inline-flex items-center gap-1 text-micro transition-colors cursor-pointer ${
                              item.isPinned
                                ? "bg-accent-soft text-accent-text font-medium"
                                : "text-ink-muted hover:bg-surface-hover hover:text-ink"
                            }`}
                          >
                            <Icon name="pin" size="sm" strokeWidth={item.isPinned ? 2 : 1.75} />
                            {!item.isDeliverable ? <span>定稿</span> : null}
                          </button>
                        ) : undefined
                      }
                      onClick={() => handleOpenItem(item)}
                    />
                  </article>
                );
              })}
            </div>
          ) : (
            <div
              aria-label="成果精简列表"
              className="divide-y divide-hairline border-t border-b border-hairline"
            >
              {visibleArtifacts.map((item) => {
                const canTogglePin = Boolean(onTogglePinNote && item.kind === "note");
                const isBusy = togglingPinId === item.id;
                return (
                  <div
                    key={`${item.kind}:${item.id}`}
                    className="py-3.5 flex flex-wrap sm:flex-nowrap items-start justify-between gap-3"
                  >
                    <button
                      type="button"
                      onClick={() => handleOpenItem(item)}
                      className="flex-1 min-w-0 flex items-start gap-3 text-left rounded-sm hover:bg-surface-hover px-2 py-1 -mx-2 transition-colors cursor-pointer"
                    >
                      <span className="size-8 rounded-sm bg-recessed text-ink-secondary inline-flex items-center justify-center shrink-0 mt-0.5">
                        <Icon name={item.icon} size="md" />
                      </span>
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="text-ui font-medium text-ink truncate">{item.title}</span>
                          {item.isDeliverable ? (
                            <Badge tone="accent" size="xs">
                              已定稿
                            </Badge>
                          ) : null}
                        </div>
                        <p className="text-caption text-ink-secondary line-clamp-2">{item.snippet}</p>
                      </div>
                    </button>

                    <div className="flex items-center gap-2 shrink-0 pt-1">
                      <button
                        type="button"
                        aria-label={`进入空间 ${item.spaceName}`}
                        onClick={() => onOpenSpace(item.spaceId)}
                        className="h-6 px-2 rounded-pill bg-recessed text-micro text-ink-secondary hover:text-ink inline-flex items-center gap-1 transition-colors cursor-pointer"
                      >
                        <Icon name="folder" size="sm" />
                        <span>{item.spaceName}</span>
                      </button>
                      <span className="text-micro text-ink-muted tabular-nums min-w-[64px] text-right">
                        {formatRelativeTime(item.updatedAtMs)}
                      </span>
                      {canTogglePin ? (
                        <Button
                          variant={item.isPinned ? "secondary" : "ghost"}
                          size="xs"
                          disabled={isBusy}
                          aria-label={item.isPinned ? `取消置顶 ${item.title}` : `置顶 ${item.title}`}
                          aria-pressed={item.isPinned}
                          onClick={() => void handleTogglePin(item)}
                        >
                          <Icon name="pin" size="sm" className={item.isPinned ? "text-accent-text" : undefined} />
                          <span>{item.isPinned ? "已定稿" : "设为定稿"}</span>
                        </Button>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
