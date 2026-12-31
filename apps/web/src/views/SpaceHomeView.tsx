import { useState } from "react";
import type { CanvasDocument, NoteDocument, Space } from "@silan/contracts";
import {
  ArtifactCard,
  Badge,
  Button,
  DropdownMenu,
  EmptyState,
  ErrorBanner,
  Icon,
  Input,
  MobileGlassButton,
  type BadgeTone,
} from "@silan/ui/components";
import type { SpaceDrawerKind } from "./SpaceGovernanceDrawers.tsx";
import {
  formatActivityActionLabel,
  formatActivityVersionLabel,
} from "../lib/activity-labels.ts";
import { extractNoteSnippet, formatRelativeTime } from "../lib/note-ops.ts";
import {
  silanApi,
  type SpaceActivityItem,
  type SpaceActivityViewModel,
  type SpaceContentsView,
  type SpaceMountEntryView,
  type SpaceMountRootView,
} from "../transport/api.ts";

export interface SpaceHomeViewProps {
  readonly space: Space;
  readonly contents: SpaceContentsView | null;
  readonly activity: SpaceActivityViewModel | null;
  readonly loading: boolean;
  readonly error?: string | null;
  readonly onOpenNote: (note: NoteDocument) => void;
  readonly onOpenCanvas: (canvas: CanvasDocument) => void;
  readonly onOpenFile: (filePath: string) => void;
  readonly onCreateNote: () => void;
  readonly onCreateCanvas: () => void;
  readonly onMountFolder: (folderPath: string) => Promise<void>;
  readonly onRefresh: () => void;
  readonly onInspectApproval: () => void;
  readonly onOpenQuickCapture?: () => void;
  readonly labMode?: boolean;
  readonly activeDrawer?: SpaceDrawerKind | null;
  readonly onOpenDrawer?: (drawer: SpaceDrawerKind) => void;
  readonly onOpenConversationHistory?: () => void;
  readonly onOpenSpacesDrawer?: () => void;
  readonly onMobileBackHome?: () => void;
}

function getActorBadge(item: SpaceActivityItem): { readonly label: string; readonly tone: BadgeTone } {
  if (item.actor.kind === "assistant") {
    return {
      label: item.actor.botId ? `Bot · ${item.actor.botId}` : "Silan",
      tone: "accent",
    };
  }
  if (item.actor.kind === "human") {
    return { label: "你", tone: "neutral" };
  }
  if (item.actor.kind === "system") {
    return { label: "系统", tone: "neutral" };
  }
  return { label: "未知来源", tone: "confirm" };
}

function getOutcomeBadge(outcome: string): { readonly label: string; readonly tone: BadgeTone } {
  if (outcome === "pending_approval") return { label: "待确认", tone: "confirm" };
  if (outcome === "approved_unverified") return { label: "已批准待核实", tone: "confirm" };
  if (outcome === "outcome_unknown") return { label: "结果未知", tone: "confirm" };
  if (
    outcome === "rejected" ||
    outcome === "cancelled" ||
    outcome === "failed" ||
    outcome === "stopped" ||
    outcome === "revoked" ||
    outcome === "stale_or_revoked" ||
    outcome === "interrupted"
  ) {
    return { label: "未执行", tone: "danger" };
  }
  return { label: "已记录", tone: "success" };
}

function isWikiNote(note: NoteDocument): boolean {
  return Boolean(note.tags?.includes("wiki") || note.pageKind === "wiki");
}

export function SpaceHomeView({
  space,
  contents,
  activity,
  loading,
  error,
  onOpenNote,
  onOpenCanvas,
  onOpenFile,
  onCreateNote,
  onCreateCanvas,
  onMountFolder,
  onRefresh,
  onInspectApproval,
  onOpenQuickCapture,
  labMode = false,
  activeDrawer = null,
  onOpenDrawer,
  onOpenConversationHistory,
  onOpenSpacesDrawer,
  onMobileBackHome,
}: SpaceHomeViewProps) {
  const [mounting, setMounting] = useState(false);
  const [mountInput, setMountInput] = useState("");
  const [mountBusy, setMountBusy] = useState(false);

  const [expandedMountRef, setExpandedMountRef] = useState<string | null>(null);
  const [mountSubpath, setMountSubpath] = useState<string | undefined>(undefined);
  const [mountEntries, setMountEntries] = useState<readonly SpaceMountEntryView[]>([]);
  const [mountLoading, setMountLoading] = useState(false);
  const [mountError, setMountError] = useState<string | null>(null);

  const loadMount = async (mount: SpaceMountRootView, subpath?: string) => {
    setExpandedMountRef(mount.snapshotRef);
    setMountSubpath(subpath);
    setMountLoading(true);
    setMountError(null);
    try {
      const entries = await silanApi.browseMountFolder(space.id, mount, subpath);
      setMountEntries(entries);
    } catch (err) {
      setMountError(err instanceof Error ? err.message : "目录暂不可读取，请刷新空间目录");
      setMountEntries([]);
    } finally {
      setMountLoading(false);
    }
  };

  const handleMountSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = mountInput.trim();
    if (!trimmed) return;
    setMountBusy(true);
    try {
      await onMountFolder(trimmed);
      setMountInput("");
      setMounting(false);
    } finally {
      setMountBusy(false);
    }
  };

  const notes = contents?.notes ?? [];
  const canvases = contents?.canvases ?? [];
  const mounts = contents?.mounts ?? [];
  const pendingApprovals = activity?.pendingApprovals ?? [];
  const unverifiedEffects = activity?.unverifiedEffects ?? [];
  const activityItems = activity?.items ?? [];

  const artifactTotal = notes.length + canvases.length;
  const openHistoryDrawer = onOpenDrawer
    ? () => onOpenDrawer("history")
    : onOpenConversationHistory;
  const managementActive =
    activeDrawer === "cognition" || activeDrawer === "authority" || activeDrawer === "automation";
  const managementMenuItems = onOpenDrawer
    ? [
        {
          id: "cognition",
          label: "空间摘要与复盘",
          icon: "brain" as const,
          onSelect: () => onOpenDrawer("cognition"),
        },
        {
          id: "authority",
          label: "权限与边界",
          icon: "shield" as const,
          onSelect: () => onOpenDrawer("authority"),
        },
        {
          id: "automation",
          label: labMode ? "常用流程与配方 · 实验室：演化与自动化" : "常用流程与配方",
          icon: "sliders" as const,
          onSelect: () => onOpenDrawer("automation"),
        },
      ]
    : [];

  const compactManagementMenuItems = [
    { id: "new-canvas", label: "新建无边画布", icon: "layers" as const, onSelect: onCreateCanvas },
    ...(onOpenQuickCapture
      ? [{ id: "quick-capture", label: "快速录入", icon: "sparkles" as const, onSelect: onOpenQuickCapture }]
      : []),
    { id: "mount", label: "挂载本机目录", icon: "folderOpen" as const, onSelect: () => setMounting((v) => !v) },
    ...managementMenuItems,
  ];

  return (
    <div className="h-full w-full flex flex-col bg-surface md:bg-studio overflow-hidden">
      <div className="flex-1 min-h-0 px-0 md:p-3 flex">
        <div className="flex-1 min-h-0 overflow-y-auto rounded-none md:rounded-card bg-surface md:shadow-[var(--shadow-paper)]">
          <div className="@container max-w-[1120px] mx-auto px-4 sm:px-8 pt-6 sm:pt-8 pb-24 md:pb-32 space-y-6 sm:space-y-8">
            {/* Clean Left-Aligned Craft Header */}
            <header className="flex items-start md:items-center justify-between gap-3">
              <div className="min-w-0 flex items-center gap-3">
                {onMobileBackHome ? (
                  <div className="md:hidden shrink-0">
                    <MobileGlassButton ariaLabel="返回首页" onClick={onMobileBackHome}>
                      <Icon name="arrowLeft" size="md" />
                    </MobileGlassButton>
                  </div>
                ) : null}
                <div className="min-w-0">
                  <div className="inline-flex items-center gap-1 max-w-full">
                    <h1
                      onClick={() => {
                        if (onOpenSpacesDrawer && typeof window !== "undefined" && window.innerWidth < 768) {
                          onOpenSpacesDrawer();
                        }
                      }}
                      className={`font-editorial text-display font-semibold tracking-tight text-ink truncate ${
                        onOpenSpacesDrawer ? "cursor-pointer md:cursor-default" : ""
                      }`}
                    >
                      {space.name}
                    </h1>
                  </div>
                  {space.description ? (
                    <p className="hidden md:block text-caption text-ink-muted mt-1 line-clamp-1">
                      {space.description}
                    </p>
                  ) : null}
                </div>
              </div>

              {/* Mobile & Foldable (< 768px): Compact + & Overflow Menu (Aligned Strictly With md:hidden Back Button) */}
              <div className="flex md:hidden items-center gap-2 shrink-0">
                <button
                  type="button"
                  aria-label="新建动态笔记"
                  onClick={onCreateNote}
                  className="size-10 rounded-pill bg-recessed text-ink hover:bg-surface-hover inline-flex items-center justify-center transition-colors cursor-pointer"
                >
                  <Icon name="plus" size="md" strokeWidth={2} />
                </button>
                <DropdownMenu
                  align="end"
                  trigger={
                    <button
                      type="button"
                      aria-label="更多空间操作"
                      className="size-10 rounded-pill text-ink-secondary hover:bg-surface-hover inline-flex items-center justify-center transition-colors cursor-pointer"
                    >
                      <Icon name="more" size="md" />
                    </button>
                  }
                  items={[
                    { id: "new-note", label: "新建动态笔记", icon: "filePlus", onSelect: onCreateNote },
                    { id: "new-canvas", label: "新建无边画布", icon: "layers", onSelect: onCreateCanvas },
                    ...(onOpenQuickCapture
                      ? [{ id: "quick-capture", label: "快速录入", icon: "sparkles" as const, onSelect: onOpenQuickCapture }]
                      : []),
                    { id: "mount", label: "挂载本机目录", icon: "folderOpen", onSelect: () => setMounting((v) => !v) },
                    ...managementMenuItems,
                    ...(openHistoryDrawer
                      ? [{ id: "history", label: "对话历史", icon: "clock" as const, onSelect: openHistoryDrawer }]
                      : []),
                  ]}
                />
              </div>

              {/* Desktop/Tablet (>= 768px) Container-Aware Labeled Actions */}
              <div className="hidden md:block shrink-0">
                {/* Compact strip (< @3xl container, e.g. 820px tablet or right drawer open) */}
                <div className="flex @3xl:hidden items-center justify-end gap-1.5">
                  {openHistoryDrawer ? (
                    <Button
                      variant={activeDrawer === "history" ? "secondary" : "ghost"}
                      size="sm"
                      onClick={openHistoryDrawer}
                      className="whitespace-nowrap"
                    >
                      <Icon name="clock" size="sm" />
                      对话历史
                    </Button>
                  ) : null}
                  <DropdownMenu
                    align="end"
                    trigger={
                      <Button
                        variant={managementActive || mounting ? "secondary" : "ghost"}
                        size="sm"
                        className="whitespace-nowrap"
                      >
                        <Icon name="sliders" size="sm" />
                        空间管理
                        <Icon name="chevronDown" size="sm" />
                      </Button>
                    }
                    items={compactManagementMenuItems}
                  />
                  <Button variant="solid" size="sm" onClick={onCreateNote} className="whitespace-nowrap">
                    <Icon name="plus" size="sm" />
                    新建笔记
                  </Button>
                </div>

                {/* Full wide strip (>= @3xl container) */}
                <div className="hidden @3xl:flex flex-wrap items-center justify-end gap-1.5">
                  {onOpenQuickCapture ? (
                    <Button variant="ghost" size="sm" onClick={onOpenQuickCapture}>
                      <Icon name="sparkles" size="sm" />
                      快速录入
                    </Button>
                  ) : null}
                  {openHistoryDrawer ? (
                    <Button
                      variant={activeDrawer === "history" ? "secondary" : "ghost"}
                      size="sm"
                      onClick={openHistoryDrawer}
                    >
                      <Icon name="clock" size="sm" />
                      对话历史
                    </Button>
                  ) : null}
                  {managementMenuItems.length > 0 ? (
                    <DropdownMenu
                      align="end"
                      trigger={
                        <Button variant={managementActive ? "secondary" : "ghost"} size="sm">
                          <Icon name="sliders" size="sm" />
                          空间管理
                          <Icon name="chevronDown" size="sm" />
                        </Button>
                      }
                      items={managementMenuItems}
                    />
                  ) : null}
                  <Button variant="ghost" size="sm" onClick={() => setMounting((v) => !v)}>
                    <Icon name="folderOpen" size="sm" />
                    挂载目录
                  </Button>
                  <Button variant="ghost" size="sm" onClick={onCreateCanvas}>
                    <Icon name="layers" size="sm" />
                    新建画布
                  </Button>
                  <Button variant="solid" size="sm" onClick={onCreateNote}>
                    <Icon name="plus" size="sm" />
                    新建笔记
                  </Button>
                </div>
              </div>
            </header>

            {error ? (
              <ErrorBanner
                title="空间同步异常"
                message={error}
                onRetry={onRefresh}
              />
            ) : null}

            {mounting ? (
              <form
                onSubmit={(e) => void handleMountSubmit(e)}
                className="rounded-control bg-recessed p-4 flex flex-col sm:flex-row items-stretch sm:items-center gap-3"
              >
                <div className="flex-1 min-w-0">
                  <Input
                    variant="surface"
                    prefixIcon="folder"
                    aria-label="本机目录绝对路径"
                    value={mountInput}
                    onValueChange={setMountInput}
                    placeholder="输入本机目录绝对路径…"
                  />
                </div>
                <div className="flex items-center gap-2 justify-end shrink-0">
                  <Button variant="ghost" size="sm" onClick={() => setMounting(false)}>
                    取消
                  </Button>
                  <Button type="submit" variant="primary" size="sm" disabled={mountBusy}>
                    {mountBusy ? "挂载中…" : "确认挂载"}
                  </Button>
                </div>
              </form>
            ) : null}

            {/* Pending Confirmations — Whisper-Light Single-Line Tonal Strip */}
            {pendingApprovals.length > 0 || unverifiedEffects.length > 0 ? (
              <section aria-label="待确认与核实" className="space-y-2">
                {pendingApprovals.map((item) => (
                  <div
                    key={item.id}
                    className="rounded-control bg-recessed px-4 py-3 flex items-center justify-between gap-3"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <Badge tone="confirm" size="xs" dot>
                        待确认
                      </Badge>
                      <div className="text-caption sm:text-ui font-medium text-ink truncate">{item.label}</div>
                    </div>
                    <Button variant="secondary" size="xs" className="shrink-0" onClick={onInspectApproval}>
                      查看
                    </Button>
                  </div>
                ))}
                {unverifiedEffects.map((item) => (
                  <ErrorBanner
                    key={item.id}
                    tone="confirm"
                    title={item.label}
                    message={
                      item.outcome === "approved_unverified"
                        ? "已批准待核实"
                        : "外部结果未知，未自动重放"
                    }
                  />
                ))}
              </section>
            ) : null}

            {/* Space Artifacts (Container-Responsive Grid Reflows Smoothly Alongside Right Drawers) */}
            <section aria-label="空间成果" className="@container space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-caption font-semibold text-ink-muted">成果</h2>
                <Badge tone="neutral" size="xs" className="tabular-nums">
                  {artifactTotal} 项
                </Badge>
              </div>

              {loading ? (
                <div className="py-8 text-caption text-ink-muted">正在加载空间内容…</div>
              ) : notes.length === 0 && canvases.length === 0 ? (
                <div className="rounded-card bg-recessed">
                  <EmptyState
                    icon="layers"
                    title="空间已就绪"
                    action={
                      <Button variant="solid" size="sm" onClick={onCreateNote}>
                        新建动态笔记
                      </Button>
                    }
                    secondaryAction={
                      <Button variant="secondary" size="sm" onClick={onCreateCanvas}>
                        新建无边画布
                      </Button>
                    }
                  />
                </div>
              ) : (
                <div className="grid grid-cols-1 @sm:grid-cols-2 @2xl:grid-cols-3 @4xl:grid-cols-4 gap-3 sm:gap-4">
                  {notes.map((note) => (
                    <ArtifactCard
                      key={note.id}
                      title={note.title}
                      snippet={extractNoteSnippet(note)}
                      kindLabel={
                        isWikiNote(note)
                          ? "Wiki 词条"
                          : note.pageKind === "daily" || note.tags?.includes("daily")
                            ? "每日页"
                            : "动态笔记"
                      }
                      icon={isWikiNote(note) ? "bookOpen" : "fileText"}
                      updatedLabel={formatRelativeTime(note.updatedAtMs)}
                      mountedBadge={note.spaceId !== space.id}
                      onClick={() => onOpenNote(note)}
                    />
                  ))}
                  {canvases.map((cv) => {
                    const summary = cv as CanvasDocument & { readonly nodeCount?: number; readonly edgeCount?: number };
                    const nodeCount = summary.nodeCount ?? cv.nodes?.length ?? 0;
                    const edgeCount = summary.edgeCount ?? cv.edges?.length ?? 0;
                    return (
                      <ArtifactCard
                        key={cv.id}
                        title={cv.title}
                        snippet={`包含 ${nodeCount} 个画布节点与 ${edgeCount} 条连线`}
                        kindLabel="无边画布"
                        icon="layoutGrid"
                        rimTone="neutral"
                        updatedLabel={formatRelativeTime(cv.updatedAtMs)}
                        onClick={() => onOpenCanvas(cv)}
                      />
                    );
                  })}
                </div>
              )}
            </section>

            {/* Mounted Local Folders */}
            {mounts.length > 0 ? (
              <section aria-label="空间目录与挂载原件" className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-caption font-semibold text-ink-muted">本机挂载目录</h2>
                  <Button variant="ghost" size="xs" onClick={onRefresh}>
                    <Icon name="refresh" size="sm" />
                    刷新
                  </Button>
                </div>

                {contents && contents.unavailableMountCount > 0 ? (
                  <ErrorBanner
                    tone="confirm"
                    message={`有 ${contents.unavailableMountCount} 个挂载目录当前不可访问，其余可见目录仍可正常浏览。`}
                    onRetry={onRefresh}
                  />
                ) : null}

                <div className="space-y-3">
                  <div className="flex flex-wrap gap-2">
                    {mounts.map((mnt) => {
                      const active = expandedMountRef === mnt.snapshotRef;
                      return (
                        <button
                          key={mnt.snapshotRef}
                          type="button"
                          onClick={() => void loadMount(mnt)}
                          className={`inline-flex items-center gap-2 h-8 px-3 rounded-pill text-caption font-medium transition-colors cursor-pointer ${
                            active
                              ? "bg-accent-soft text-accent-text"
                              : "bg-recessed text-ink-secondary hover:bg-surface-hover hover:text-ink"
                          }`}
                        >
                          <Icon name={active ? "folderOpen" : "folder"} size="sm" />
                          <span>
                            {mnt.name}
                            {mnt.duplicateNameOrdinal ? ` (${mnt.duplicateNameOrdinal})` : ""}
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  {expandedMountRef ? (
                    <div className="rounded-control border border-hairline bg-surface overflow-hidden">
                      <div className="px-4 py-2 bg-recessed flex items-center justify-between gap-2 text-micro text-ink-muted">
                        <span className="truncate">
                          {mountSubpath ? `子目录：${mountSubpath}` : "本机目录只读预览"}
                        </span>
                        {mountSubpath ? (
                          <button
                            type="button"
                            onClick={() => {
                              const mnt = mounts.find((m) => m.snapshotRef === expandedMountRef);
                              if (mnt) void loadMount(mnt, undefined);
                            }}
                            className="text-accent-text hover:underline cursor-pointer shrink-0"
                          >
                            返回根目录
                          </button>
                        ) : null}
                      </div>
                      {mountLoading ? (
                        <div className="px-4 py-6 text-caption text-ink-muted">正在读取目录条目…</div>
                      ) : mountError ? (
                        <div className="p-3">
                          <ErrorBanner
                            message={mountError}
                            onRetry={() => {
                              const mnt = mounts.find((m) => m.snapshotRef === expandedMountRef);
                              if (mnt) void loadMount(mnt, mountSubpath);
                            }}
                          />
                        </div>
                      ) : mountEntries.length === 0 ? (
                        <EmptyState compact icon="folderOpen" title="此目录下暂无可见文件" />
                      ) : (
                        <div className="divide-y divide-hairline max-h-64 overflow-y-auto">
                          {mountEntries.map((entry) => (
                            <button
                              key={entry.relativePath}
                              type="button"
                              onClick={() => {
                                const mnt = mounts.find((m) => m.snapshotRef === expandedMountRef);
                                if (entry.kind === "directory" && mnt) {
                                  void loadMount(mnt, entry.relativePath);
                                } else {
                                  onOpenFile(entry.relativePath);
                                }
                              }}
                              className="w-full px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-surface-hover transition-colors cursor-pointer"
                            >
                              <span className="inline-flex items-center gap-3 min-w-0 text-caption text-ink">
                                <Icon
                                  name={entry.kind === "directory" ? "folder" : "file"}
                                  size="sm"
                                  className="text-ink-muted shrink-0"
                                />
                                <span className="truncate">{entry.name}</span>
                              </span>
                              <span className="text-micro text-ink-muted shrink-0">
                                {entry.kind === "directory"
                                  ? "打开目录"
                                  : entry.sizeBytes !== null
                                    ? `${Math.max(1, Math.round(entry.sizeBytes / 1024))} KB`
                                    : "查看原件"}
                              </span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  ) : null}
                </div>
              </section>
            ) : null}

            {/* Recent Space Activity (Honest Real `SpaceActivityItem` Provenance & Outcome) */}
            {activityItems.length > 0 ? (
              <section aria-label="最近进展" className="space-y-3">
                <h2 className="text-caption font-semibold text-ink-muted">最近进展</h2>
                <div className="divide-y divide-hairline border-t border-hairline">
                  {activityItems.map((item) => {
                    const actorBadge = getActorBadge(item);
                    const outcomeBadge = getOutcomeBadge(item.outcome);
                    const actionLabel = formatActivityActionLabel(item);
                    const versionLabel = formatActivityVersionLabel(item.target.observedVersion);
                    const targetNote =
                      item.target.kind === "note"
                        ? notes.find((n) => n.id === item.target.id)
                        : undefined;
                    const targetCanvas =
                      item.target.kind === "canvas"
                        ? canvases.find((c) => c.id === item.target.id)
                        : undefined;
                    return (
                      <div
                        key={item.entryId}
                        className="py-3 flex items-center justify-between gap-3"
                      >
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Badge tone={actorBadge.tone} size="xs">
                              {actorBadge.label}
                            </Badge>
                            <Badge tone={outcomeBadge.tone} size="xs">
                              {outcomeBadge.label}
                            </Badge>
                            <span className="text-ui font-medium text-ink truncate">
                              {item.target.label ?? actionLabel}
                            </span>
                          </div>
                          {item.target.label || versionLabel || item.target.superseded ? (
                            <p className="text-micro text-ink-muted">
                              {item.target.label ? actionLabel : null}
                              {versionLabel ? `${item.target.label ? " · " : ""}${versionLabel}` : ""}
                              {item.target.superseded ? "（已有更新版本）" : ""}
                            </p>
                          ) : null}
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <span className="text-micro text-ink-muted">
                            {formatRelativeTime(item.occurredAtMs)}
                          </span>
                          {targetNote ? (
                            <Button
                              variant="ghost"
                              size="xs"
                              onClick={() => onOpenNote(targetNote)}
                            >
                              打开
                            </Button>
                          ) : targetCanvas ? (
                            <Button
                              variant="ghost"
                              size="xs"
                              onClick={() => onOpenCanvas(targetCanvas)}
                            >
                              打开
                            </Button>
                          ) : null}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}
