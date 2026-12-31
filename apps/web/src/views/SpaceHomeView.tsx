import { useEffect, useMemo, useState, type DragEvent } from "react";
import type { CanvasDocument, NoteDocument, Space } from "@silan/contracts";
import {
  ArtifactCard,
  Badge,
  Button,
  ContextMenu,
  DropdownMenu,
  EmptyState,
  ErrorBanner,
  Icon,
  InlineRenameInput,
  MobileGlassButton,
  Tooltip,
  toast,
  type ArtifactCoverToken,
} from "@silan/ui/components";
import {
  NOTE_VIEW_PREFS_EVENT,
  normalizePaperToneId,
  type PaperToneId,
} from "../hooks/usePaperEditor.ts";
import { isCustomCoverUrl, type DocumentCoverId } from "../lib/covers.ts";
import { extractNoteSnippet, formatRelativeTime } from "../lib/note-ops.ts";
import { markdownToNotePayload } from "../lib/shell-layout.ts";
import {
  silanApi,
  type SpaceActivityViewModel,
  type SpaceContentsView,
} from "../transport/api.ts";
import {
  buildCanvasContextMenuItems,
  buildNoteContextMenuItems,
  renameCanvasTitle,
  renameNoteTitle,
  type ArtifactMutationBridge,
} from "./ArtifactContextMenuHelper.ts";
import { useRightRailShellChrome } from "./RightRailPortal.tsx";
import {
  SpaceInviteUpgradeDialog,
  SpaceMountedBrowserSection,
  SpaceMountFolderDialog,
} from "./SpaceFolderDialogs.tsx";
import type { SpaceDrawerKind } from "./SpaceGovernanceDrawers.tsx";

const SPACE_VIEW_MODE_KEY = "silan.space.view-mode.v1";
const COVER_STORAGE_KEY = "silan.note.covers.v1";
const VIEW_PREFS_STORAGE_KEY = "silan.note.view-prefs.v1";

const CURATED_COVER_TOKENS = new Set<ArtifactCoverToken>([
  "storm-cobalt",
  "collab-cobalt",
  "memory-cobalt",
  "hero-cobalt",
  "sainte-adresse",
  "vantage",
  "ionian",
  "chalk-cliffs",
  "monk-cobalt",
]);

type SpaceSortMode = "updated" | "title";

function loadSavedViewMode(): "grid" | "list" {
  try {
    return localStorage.getItem(SPACE_VIEW_MODE_KEY) === "list" ? "list" : "grid";
  } catch {
    return "grid";
  }
}

function loadNoteStationeryMaps(): {
  readonly tones: Record<string, PaperToneId>;
  readonly covers: Record<string, DocumentCoverId>;
} {
  let tones: Record<string, PaperToneId> = {};
  let covers: Record<string, DocumentCoverId> = {};
  try {
    const rawPrefs = localStorage.getItem(VIEW_PREFS_STORAGE_KEY);
    if (rawPrefs) {
      const parsed = JSON.parse(rawPrefs) as Record<string, { paperTone?: unknown }>;
      for (const [id, entry] of Object.entries(parsed)) {
        if (entry && typeof entry === "object") {
          tones[id] = normalizePaperToneId(entry.paperTone);
        }
      }
    }
  } catch {
    tones = {};
  }
  try {
    const rawCovers = localStorage.getItem(COVER_STORAGE_KEY);
    if (rawCovers) {
      covers = JSON.parse(rawCovers) as Record<string, DocumentCoverId>;
    }
  } catch {
    covers = {};
  }
  return { tones, covers };
}

function resolveCardCoverVisual(coverId: DocumentCoverId | undefined): {
  readonly coverToken: ArtifactCoverToken | null;
  readonly coverSrc: string | null;
} {
  if (!coverId || coverId === "none") return { coverToken: null, coverSrc: null };
  const normalized = coverId === "parasol" || coverId === "parasol-sky" ? "collab-cobalt" : coverId;
  if (CURATED_COVER_TOKENS.has(normalized as ArtifactCoverToken)) {
    return { coverToken: normalized as ArtifactCoverToken, coverSrc: null };
  }
  if (isCustomCoverUrl(normalized)) {
    return { coverToken: null, coverSrc: normalized.trim() };
  }
  return { coverToken: null, coverSrc: null };
}

function isWikiNote(note: NoteDocument): boolean {
  return Boolean(note.tags?.includes("wiki") || note.pageKind === "wiki");
}

export interface SpaceHomeViewProps {
  readonly space: Space;
  readonly contents: SpaceContentsView | null;
  readonly activity: SpaceActivityViewModel | null;
  readonly loading: boolean;
  readonly error?: string | null;
  readonly mutationBridge?: ArtifactMutationBridge;
  readonly externalMountOpenTick?: number;
  readonly externalInviteOpenTick?: number;
  readonly onOpenNote: (note: NoteDocument) => void;
  readonly onOpenCanvas: (canvas: CanvasDocument) => void;
  readonly onOpenSplitWithSilan?: (kind: "note" | "canvas", id: string, spaceId: string) => void;
  readonly onOpenFile: (filePath: string) => void;
  readonly onCreateNote: () => void;
  readonly onCreateCanvas: () => void;
  readonly onRenameSpace?: (spaceId: string, nextName: string) => Promise<void> | void;
  readonly onNoteImported?: (note: NoteDocument) => void;
  readonly onMountFolder: (folderPath: string) => Promise<void>;
  readonly onRefresh: () => void;
  readonly onInspectApproval: () => void;
  readonly onOpenSpaceDetails?: () => void;
  readonly onSpaceUpgraded?: (newSharedSpaceId?: string) => void;
  readonly onToast?: (msg: string) => void;
  readonly labMode?: boolean;
  readonly activeDrawer?: SpaceDrawerKind | null;
  readonly onOpenDrawer?: (drawer: SpaceDrawerKind) => void;
  readonly onOpenSpacesDrawer?: () => void;
  readonly onMobileBackHome?: () => void;
}

export function SpaceHomeView({
  space,
  contents,
  activity,
  loading,
  error,
  mutationBridge,
  externalMountOpenTick = 0,
  externalInviteOpenTick = 0,
  onOpenNote,
  onOpenCanvas,
  onOpenSplitWithSilan,
  onOpenFile,
  onCreateNote,
  onCreateCanvas,
  onRenameSpace,
  onNoteImported,
  onMountFolder,
  onRefresh,
  onInspectApproval,
  onOpenSpaceDetails,
  onSpaceUpgraded,
  onToast,
  onOpenDrawer,
  onOpenSpacesDrawer,
  onMobileBackHome,
}: SpaceHomeViewProps) {
  const shellChrome = useRightRailShellChrome();
  const [viewMode, setViewMode] = useState<"grid" | "list">(loadSavedViewMode);
  const [sortMode, setSortMode] = useState<SpaceSortMode>("updated");
  const [stationery, setStationery] = useState(loadNoteStationeryMaps);

  const [renamingSpaceTitle, setRenamingSpaceTitle] = useState(false);
  const [renamingArtifactKey, setRenamingArtifactKey] = useState<string | null>(null);
  const [localSpaceTitle, setLocalSpaceTitle] = useState<string | null>(null);

  const [mounting, setMounting] = useState(false);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [dragImporting, setDragImporting] = useState(false);

  useEffect(() => {
    setLocalSpaceTitle(null);
    setRenamingSpaceTitle(false);
  }, [space.id, space.name]);

  useEffect(() => {
    if (externalMountOpenTick > 0) setMounting(true);
  }, [externalMountOpenTick]);

  useEffect(() => {
    if (externalInviteOpenTick > 0) setInviteOpen(true);
  }, [externalInviteOpenTick]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const sync = () => setStationery(loadNoteStationeryMaps());
    window.addEventListener(NOTE_VIEW_PREFS_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(NOTE_VIEW_PREFS_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, [contents]);

  const fallbackBridge = useMemo<ArtifactMutationBridge>(
    () =>
      mutationBridge ?? {
        spaces: [space],
        upsertNote: () => onRefresh(),
        removeNote: () => onRefresh(),
        upsertCanvas: () => onRefresh(),
        removeCanvas: () => onRefresh(),
        togglePinNote: async (spaceId, noteId, nextPinned) => {
          const cur = (await silanApi.getNote(spaceId, noteId)).note;
          const base = (cur.tags ?? []).filter((t) => t !== "pinned");
          const tags = (nextPinned ?? !cur.tags?.includes("pinned")) ? [...base, "pinned"] : base;
          const res = await silanApi.editNote(spaceId, noteId, {
            baseRevision: cur.revision,
            tags,
            operations: [],
          });
          onRefresh();
          return res.note;
        },
        onToast: (msg) => onToast?.(msg),
      },
    [mutationBridge, onRefresh, onToast, space],
  );

  const updateViewMode = (next: "grid" | "list") => {
    setViewMode(next);
    try {
      localStorage.setItem(SPACE_VIEW_MODE_KEY, next);
    } catch {
      // Ignore private-mode storage failures
    }
  };

  const handleOpenSpaceDetails = () => {
    if (onOpenSpaceDetails) onOpenSpaceDetails();
    else if (onOpenDrawer) onOpenDrawer("cognition");
  };

  const handleDropFiles = async (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragImporting(false);
    const rawFiles = Array.from(e.dataTransfer?.files ?? []);
    const importable = rawFiles.filter(
      (f) =>
        /\.(md|markdown|txt)$/i.test(f.name) ||
        f.type === "text/markdown" ||
        f.type === "text/plain",
    );
    if (importable.length === 0) {
      if (rawFiles.length > 0) onToast?.("当前支持拖拽导入 .md 或 .txt 文稿");
      return;
    }

    let count = 0;
    for (const file of importable) {
      try {
        const text = await file.text();
        const fallbackTitle = file.name.replace(/\.(md|markdown|txt)$/i, "").trim() || "导入文稿";
        const parsed = markdownToNotePayload(text, fallbackTitle);
        const created = await silanApi.createNote(space.id, {
          title: parsed.title,
          blocks: parsed.blocks,
        });
        onNoteImported?.(created.note);
        count += 1;
      } catch {
        // Continue importing remaining valid files
      }
    }

    if (count > 0) {
      onRefresh();
      const msg = `已导入 ${count} 篇文稿`;
      toast.success(msg);
      onToast?.(msg);
    }
  };

  const sortedNotes = useMemo(() => {
    const raw = [...(contents?.notes ?? [])];
    if (sortMode === "title") return raw.sort((a, b) => a.title.localeCompare(b.title, "zh-CN"));
    return raw.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  }, [contents?.notes, sortMode]);

  const sortedCanvases = useMemo(() => {
    const raw = [...(contents?.canvases ?? [])];
    if (sortMode === "title") return raw.sort((a, b) => a.title.localeCompare(b.title, "zh-CN"));
    return raw.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  }, [contents?.canvases, sortMode]);

  const mounts = contents?.mounts ?? [];
  const pendingApprovals = activity?.pendingApprovals ?? [];
  const unverifiedEffects = activity?.unverifiedEffects ?? [];
  const isFolderEmpty =
    sortedNotes.length === 0 && sortedCanvases.length === 0 && mounts.length === 0;
  const effectiveSpaceName = localSpaceTitle ?? space.name;

  return (
    <div
      onDragOver={(e) => {
        if (e.dataTransfer?.types.includes("Files")) {
          e.preventDefault();
          if (!dragImporting) setDragImporting(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragImporting(false);
      }}
      onDrop={(e) => void handleDropFiles(e)}
      className="h-full w-full flex flex-col bg-surface overflow-hidden relative"
    >
      {dragImporting ? (
        <div
          data-testid="space-drop-import-overlay"
          className="pointer-events-none absolute inset-3 z-30 rounded-card border-2 border-dashed border-accent bg-accent-soft flex items-center justify-center"
        >
          <div className="inline-flex items-center gap-2 text-ui font-medium text-accent-text">
            <Icon name="filePlus" size="md" />
            <span>释放以导入 .md / .txt 文稿到「{effectiveSpaceName}」</span>
          </div>
        </div>
      ) : null}

      {/* Integrated 40px Top Drag-Region Toolbar */}
      <div
        data-tauri-drag-region=""
        className={`h-10 px-4 border-b border-hairline flex items-center justify-between gap-2 shrink-0 select-none ${
          shellChrome.reserveCenterWindowControlsInset ? "md:pr-[140px]" : ""
        }`}
      >
        <div className="flex items-center gap-2 min-w-0">
          {onMobileBackHome ? (
            <div className="md:hidden shrink-0">
              <MobileGlassButton ariaLabel="返回首页" onClick={onMobileBackHome}>
                <Icon name="arrowLeft" size="md" />
              </MobileGlassButton>
            </div>
          ) : null}
          <Icon
            name={space.spaceKind === "shared" ? "users" : "folder"}
            size="sm"
            className="text-ink-muted shrink-0"
          />
          <span className="text-caption font-medium text-ink-secondary truncate">
            {effectiveSpaceName}
          </span>
          {space.spaceKind === "shared" ? (
            <Badge tone="accent" size="xs" className="shrink-0">
              共享空间
            </Badge>
          ) : null}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <div
            role="group"
            aria-label="视图模式"
            className="inline-flex items-center p-0.5 rounded-sm bg-recessed border border-hairline"
          >
            <button
              type="button"
              aria-label="网格视图"
              aria-pressed={viewMode === "grid"}
              onClick={() => updateViewMode("grid")}
              className={`h-6 px-2 rounded-xs inline-flex items-center gap-1 text-micro font-medium transition-colors cursor-pointer ${
                viewMode === "grid" ? "bg-surface text-ink" : "text-ink-muted hover:text-ink"
              }`}
            >
              <Icon name="layoutGrid" size={12} />
              <span className="hidden sm:inline">网格</span>
            </button>
            <button
              type="button"
              aria-label="列表视图"
              aria-pressed={viewMode === "list"}
              onClick={() => updateViewMode("list")}
              className={`h-6 px-2 rounded-xs inline-flex items-center gap-1 text-micro font-medium transition-colors cursor-pointer ${
                viewMode === "list" ? "bg-surface text-ink" : "text-ink-muted hover:text-ink"
              }`}
            >
              <Icon name="list" size={12} />
              <span className="hidden sm:inline">列表</span>
            </button>
          </div>

          <DropdownMenu
            align="end"
            items={[
              {
                id: "sort-updated",
                label: "最近更新",
                icon: "clock",
                checked: sortMode === "updated",
                onSelect: () => setSortMode("updated"),
              },
              {
                id: "sort-title",
                label: "标题 A-Z",
                icon: "list",
                checked: sortMode === "title",
                onSelect: () => setSortMode("title"),
              },
            ]}
            trigger={
              <button
                type="button"
                aria-label="排序方式"
                className="h-7 px-2 rounded-sm text-micro font-medium text-ink-secondary hover:text-ink hover:bg-nav-hover inline-flex items-center gap-1 transition-colors cursor-pointer"
              >
                <span>{sortMode === "updated" ? "最近更新" : "标题 A-Z"}</span>
                <Icon name="chevronDown" size={12} />
              </button>
            }
          />

          <Tooltip content="关联本地文件夹" side="bottom">
            <Button
              variant="ghost"
              size="iconSm"
              aria-label="关联文件夹"
              onClick={() => setMounting(true)}
            >
              <Icon name="folderOpen" size="sm" />
            </Button>
          </Tooltip>

          <Tooltip content="邀请成员协作" side="bottom">
            <Button
              variant="ghost"
              size="iconSm"
              aria-label="邀请成员"
              onClick={() => setInviteOpen(true)}
            >
              <Icon name="users" size="sm" />
            </Button>
          </Tooltip>

          <Tooltip content="空间详情" side="bottom">
            <Button
              variant="ghost"
              size="iconSm"
              aria-label="空间详情"
              onClick={handleOpenSpaceDetails}
            >
              <Icon name="sliders" size="sm" />
            </Button>
          </Tooltip>

          <Tooltip
            content={shellChrome.rightRailEffectiveOpen ? "收起右侧栏" : "展开右侧协作栏"}
            side="bottom"
          >
            <Button
              variant="ghost"
              size="iconSm"
              aria-label={
                shellChrome.rightRailEffectiveOpen ? "收起右侧协作栏" : "展开右侧协作栏"
              }
              onClick={shellChrome.toggleRightRail}
              className="hidden md:inline-flex"
            >
              <Icon name="panelRight" size="sm" />
            </Button>
          </Tooltip>
        </div>
      </div>

      {/* Main Scrollable Folder Stage */}
      <div className="flex-1 min-h-0 overflow-y-auto">
        <div className="@container max-w-[1120px] mx-auto px-4 sm:px-8 pt-6 pb-24 md:pb-28 space-y-6">
          {/* Clean Hero Header: Inline-Renameable Space Title + Strictly 2 Action Buttons */}
          <header className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 flex-1">
              {renamingSpaceTitle ? (
                <div className="max-w-[360px]">
                  <InlineRenameInput
                    value={effectiveSpaceName}
                    ariaLabel="重命名空间标题"
                    className="text-title font-semibold py-1"
                    onCommit={(nextName) => {
                      setRenamingSpaceTitle(false);
                      setLocalSpaceTitle(nextName);
                      if (onRenameSpace) {
                        void onRenameSpace(space.id, nextName);
                      } else {
                        void silanApi
                          .patchSpace(space.id, { name: nextName })
                          .then(() => onRefresh())
                          .catch(() => undefined);
                      }
                    }}
                    onCancel={() => setRenamingSpaceTitle(false)}
                  />
                </div>
              ) : (
                <h1
                  tabIndex={0}
                  onClick={() => {
                    if (
                      onOpenSpacesDrawer &&
                      typeof window !== "undefined" &&
                      window.innerWidth < 768
                    ) {
                      onOpenSpacesDrawer();
                      return;
                    }
                    setRenamingSpaceTitle(true);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "F2" || e.key === "Enter") {
                      e.preventDefault();
                      setRenamingSpaceTitle(true);
                    }
                  }}
                  title="点击或按 F2 重命名空间"
                  className="font-editorial text-display font-semibold tracking-tight text-ink truncate cursor-text outline-none focus-visible:ring-1 focus-visible:ring-accent rounded-xs inline-block max-w-full"
                >
                  {effectiveSpaceName}
                </h1>
              )}
              {space.description ? (
                <p className="hidden md:block text-caption text-ink-muted mt-0.5 line-clamp-1">
                  {space.description}
                </p>
              ) : null}
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <Button variant="secondary" size="sm" onClick={onCreateCanvas}>
                <Icon name="layers" size="sm" />
                <span>新建画布</span>
              </Button>
              <Button variant="primary" size="sm" onClick={onCreateNote}>
                <Icon name="plus" size="sm" />
                <span>新建笔记</span>
              </Button>
            </div>
          </header>

          {error ? (
            <ErrorBanner title="文件夹同步异常" message={error} onRetry={onRefresh} />
          ) : null}

          {pendingApprovals.length > 0 || unverifiedEffects.length > 0 ? (
            <section aria-label="待确认与核实" className="space-y-2">
              {pendingApprovals.map((item) => (
                <div
                  key={item.id}
                  className="rounded-control border border-hairline bg-confirm-surface px-3.5 py-2.5 flex items-center justify-between gap-3"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Badge tone="confirm" size="xs" dot>
                      待确认
                    </Badge>
                    <div className="text-caption font-medium text-ink truncate">{item.label}</div>
                  </div>
                  <Button
                    variant="secondary"
                    size="xs"
                    className="shrink-0"
                    onClick={onInspectApproval}
                  >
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

          {/* Unified Folder Contents */}
          <section aria-label="文件夹内容" className="@container space-y-5">
            <SpaceMountedBrowserSection
              spaceId={space.id}
              mounts={mounts}
              unavailableMountCount={contents?.unavailableMountCount ?? 0}
              onOpenFile={onOpenFile}
              onRefresh={onRefresh}
            />

            {loading ? (
              <div className="py-8 text-caption text-ink-muted">正在加载文件夹内容…</div>
            ) : isFolderEmpty ? (
              <div className="rounded-card border border-hairline bg-inspector">
                <EmptyState
                  icon="folderOpen"
                  title="这个文件夹还是空的"
                  description="新建笔记、画布，或直接将本机 .md / .txt 文稿拖入此处。"
                />
              </div>
            ) : (
              <div
                data-testid="space-artifacts-container"
                data-view-mode={viewMode}
                className={
                  viewMode === "list"
                    ? "rounded-card border border-hairline bg-surface divide-y divide-hairline p-1"
                    : "grid grid-cols-1 @sm:grid-cols-2 @2xl:grid-cols-3 @4xl:grid-cols-4 gap-3.5"
                }
              >
                {sortedNotes.map((note) => {
                  const key = `note:${note.id}`;
                  const tone = stationery.tones[note.id] ?? "pure";
                  const coverVisual = resolveCardCoverVisual(stationery.covers[note.id]);
                  if (renamingArtifactKey === key) {
                    return (
                      <div
                        key={note.id}
                        className="rounded-card border border-accent bg-surface p-3 flex items-center gap-2"
                      >
                        <Icon name="fileText" size="sm" className="text-ink-muted shrink-0" />
                        <InlineRenameInput
                          value={note.title}
                          ariaLabel={`重命名笔记 ${note.title}`}
                          onCommit={(nextTitle) => {
                            setRenamingArtifactKey(null);
                            void renameNoteTitle(note, nextTitle, fallbackBridge);
                          }}
                          onCancel={() => setRenamingArtifactKey(null)}
                        />
                      </div>
                    );
                  }
                  return (
                    <ContextMenu
                      key={note.id}
                      items={buildNoteContextMenuItems({
                        note,
                        bridge: fallbackBridge,
                        onOpen: () => onOpenNote(note),
                        onOpenSplitWithSilan: () => {
                          if (onOpenSplitWithSilan) {
                            onOpenSplitWithSilan("note", note.id, note.spaceId);
                          } else {
                            onOpenNote(note);
                            shellChrome.openRightRail({ miniChat: true });
                          }
                        },
                        onStartRename: () => setRenamingArtifactKey(key),
                      })}
                    >
                      <div
                        onKeyDown={(e) => {
                          if (e.key === "F2") {
                            e.preventDefault();
                            setRenamingArtifactKey(key);
                          }
                        }}
                      >
                        <ArtifactCard
                          title={note.title}
                          snippet={extractNoteSnippet(note)}
                          kindLabel={
                            isWikiNote(note)
                              ? "Wiki 词条"
                              : note.pageKind === "daily" || note.tags?.includes("daily")
                                ? "每日页"
                                : "笔记"
                          }
                          icon={isWikiNote(note) ? "bookOpen" : "fileText"}
                          paperTone={tone}
                          coverSrc={coverVisual.coverSrc}
                          coverToken={coverVisual.coverToken}
                          viewMode={viewMode}
                          statusLabel={note.tags?.includes("pinned") ? "已置顶" : undefined}
                          statusTone="accent"
                          updatedLabel={formatRelativeTime(note.updatedAtMs)}
                          mountedBadge={note.spaceId !== space.id}
                          onClick={() => onOpenNote(note)}
                        />
                      </div>
                    </ContextMenu>
                  );
                })}

                {sortedCanvases.map((cv) => {
                  const key = `canvas:${cv.id}`;
                  const summary = cv as CanvasDocument & {
                    readonly nodeCount?: number;
                    readonly edgeCount?: number;
                  };
                  const nodeCount = summary.nodeCount ?? cv.nodes?.length ?? 0;
                  const edgeCount = summary.edgeCount ?? cv.edges?.length ?? 0;

                  if (renamingArtifactKey === key) {
                    return (
                      <div
                        key={cv.id}
                        className="rounded-card border border-accent bg-surface p-3 flex items-center gap-2"
                      >
                        <Icon name="layoutGrid" size="sm" className="text-ink-muted shrink-0" />
                        <InlineRenameInput
                          value={cv.title}
                          ariaLabel={`重命名画布 ${cv.title}`}
                          onCommit={(nextTitle) => {
                            setRenamingArtifactKey(null);
                            void renameCanvasTitle(cv, nextTitle, fallbackBridge);
                          }}
                          onCancel={() => setRenamingArtifactKey(null)}
                        />
                      </div>
                    );
                  }

                  return (
                    <ContextMenu
                      key={cv.id}
                      items={buildCanvasContextMenuItems({
                        canvas: cv,
                        isPinned: Boolean(cv.tags?.includes("pinned")),
                        bridge: fallbackBridge,
                        onOpen: () => onOpenCanvas(cv),
                        onOpenSplitWithSilan: () => {
                          if (onOpenSplitWithSilan) {
                            onOpenSplitWithSilan("canvas", cv.id, cv.spaceId);
                          } else {
                            onOpenCanvas(cv);
                            shellChrome.openRightRail({ miniChat: true });
                          }
                        },
                        onStartRename: () => setRenamingArtifactKey(key),
                      })}
                    >
                      <div
                        onKeyDown={(e) => {
                          if (e.key === "F2") {
                            e.preventDefault();
                            setRenamingArtifactKey(key);
                          }
                        }}
                      >
                        <ArtifactCard
                          title={cv.title}
                          snippet={`包含 ${nodeCount} 个画布节点与 ${edgeCount} 条连线`}
                          kindLabel="画布"
                          icon="layoutGrid"
                          viewMode={viewMode}
                          updatedLabel={formatRelativeTime(cv.updatedAtMs)}
                          onClick={() => onOpenCanvas(cv)}
                        />
                      </div>
                    </ContextMenu>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      </div>

      <SpaceMountFolderDialog
        open={mounting}
        onOpenChange={setMounting}
        spaceName={effectiveSpaceName}
        onMountFolder={onMountFolder}
        onToast={onToast}
      />

      <SpaceInviteUpgradeDialog
        open={inviteOpen}
        onOpenChange={setInviteOpen}
        space={space}
        spaceName={effectiveSpaceName}
        onSpaceUpgraded={onSpaceUpgraded}
        onRefresh={onRefresh}
        onToast={onToast}
      />
    </div>
  );
}
