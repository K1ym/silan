import { useState } from "react";
import type { CanvasDocument, NoteDocument, Space } from "@silan/contracts";
import {
  ArtifactCard,
  Badge,
  Button,
  Dialog,
  DropdownMenu,
  EmptyState,
  ErrorBanner,
  Icon,
  Input,
  MobileGlassButton,
} from "@silan/ui/components";
import { extractNoteSnippet, formatRelativeTime } from "../lib/note-ops.ts";
import {
  silanApi,
  type SpaceActivityViewModel,
  type SpaceContentsView,
  type SpaceMountEntryView,
  type SpaceMountRootView,
  type UpgradeSharedSpaceResult,
} from "../transport/api.ts";
import type { SpaceDrawerKind } from "./SpaceGovernanceDrawers.tsx";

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
  readonly onOpenSpaceDetails?: () => void;
  readonly onSpaceUpgraded?: (newSharedSpaceId?: string) => void;
  readonly onToast?: (msg: string) => void;
  readonly labMode?: boolean;
  readonly activeDrawer?: SpaceDrawerKind | null;
  readonly onOpenDrawer?: (drawer: SpaceDrawerKind) => void;
  readonly onOpenSpacesDrawer?: () => void;
  readonly onMobileBackHome?: () => void;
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
  onOpenSpaceDetails,
  onSpaceUpgraded,
  onToast,
  onOpenDrawer,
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

  const [inviteOpen, setInviteOpen] = useState(false);
  const [upgradingShared, setUpgradingShared] = useState(false);
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [inviteResult, setInviteResult] = useState<UpgradeSharedSpaceResult | null>(null);

  const loadMount = async (mount: SpaceMountRootView, subpath?: string) => {
    setExpandedMountRef(mount.snapshotRef);
    setMountSubpath(subpath);
    setMountLoading(true);
    setMountError(null);
    try {
      const entries = await silanApi.browseMountFolder(space.id, mount, subpath);
      setMountEntries(entries);
    } catch (err) {
      setMountError(err instanceof Error ? err.message : "目录暂不可读取，请刷新文件夹");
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

  const handleOpenSpaceDetails = () => {
    if (onOpenSpaceDetails) {
      onOpenSpaceDetails();
    } else if (onOpenDrawer) {
      onOpenDrawer("cognition");
    }
  };

  const handleUpgradeAndInvite = async () => {
    setUpgradingShared(true);
    setInviteError(null);
    try {
      const res = await silanApi.upgradeSpaceToShared(space.id);
      setInviteResult(res);
      onToast?.("已升级为共享空间并生成邀请码");
      onSpaceUpgraded?.(res.sharedSpaceId);
      onRefresh();
    } catch (err) {
      setInviteError(err instanceof Error ? err.message : "升级共享空间失败，请稍后重试");
    } finally {
      setUpgradingShared(false);
    }
  };

  const notes = contents?.notes ?? [];
  const canvases = contents?.canvases ?? [];
  const mounts = contents?.mounts ?? [];
  const pendingApprovals = activity?.pendingApprovals ?? [];
  const unverifiedEffects = activity?.unverifiedEffects ?? [];
  const isFolderEmpty = notes.length === 0 && canvases.length === 0 && mounts.length === 0;

  return (
    <div className="h-full w-full flex flex-col bg-surface md:bg-studio overflow-hidden">
      <div className="flex-1 min-h-0 px-0 md:p-3 flex">
        <div className="flex-1 min-h-0 overflow-y-auto rounded-none md:rounded-card bg-surface md:shadow-[var(--shadow-paper)]">
          <div className="@container max-w-[1120px] mx-auto px-4 sm:px-8 pt-6 sm:pt-8 pb-24 md:pb-32 space-y-6">
            {/* Pure Folder Header */}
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
                  <div className="inline-flex items-center gap-2 max-w-full">
                    <h1
                      onClick={() => {
                        if (
                          onOpenSpacesDrawer &&
                          typeof window !== "undefined" &&
                          window.innerWidth < 768
                        ) {
                          onOpenSpacesDrawer();
                        }
                      }}
                      className={`font-editorial text-display font-semibold tracking-tight text-ink truncate ${
                        onOpenSpacesDrawer ? "cursor-pointer md:cursor-default" : ""
                      }`}
                    >
                      {space.name}
                    </h1>
                    {space.spaceKind === "shared" ? (
                      <Badge tone="accent" size="xs">
                        共享空间
                      </Badge>
                    ) : null}
                  </div>
                  {space.description ? (
                    <p className="hidden md:block text-caption text-ink-muted mt-1 line-clamp-1">
                      {space.description}
                    </p>
                  ) : null}
                </div>
              </div>

              {/* Mobile & Foldable (< 768px): Compact + & Folder Actions */}
              <div className="flex md:hidden items-center gap-2 shrink-0">
                <button
                  type="button"
                  aria-label="新建笔记"
                  onClick={onCreateNote}
                  className="size-10 rounded-control bg-accent text-accent-fg hover:bg-accent-hover inline-flex items-center justify-center transition-colors cursor-pointer"
                >
                  <Icon name="plus" size="md" strokeWidth={2} />
                </button>
                <DropdownMenu
                  align="end"
                  trigger={
                    <button
                      type="button"
                      aria-label="更多空间操作"
                      className="size-10 rounded-control bg-surface border border-hairline text-ink-secondary hover:bg-surface-hover inline-flex items-center justify-center transition-colors cursor-pointer"
                    >
                      <Icon name="more" size="md" />
                    </button>
                  }
                  items={[
                    { id: "new-note", label: "新建笔记", icon: "filePlus", onSelect: onCreateNote },
                    { id: "new-canvas", label: "新建画布", icon: "layers", onSelect: onCreateCanvas },
                    {
                      id: "mount",
                      label: "关联文件夹",
                      icon: "folderOpen",
                      onSelect: () => setMounting((v) => !v),
                    },
                    {
                      id: "invite",
                      label: "邀请成员",
                      icon: "users",
                      onSelect: () => {
                        setInviteError(null);
                        setInviteResult(null);
                        setInviteOpen(true);
                      },
                    },
                    {
                      id: "details",
                      label: "空间详情",
                      icon: "sliders",
                      onSelect: handleOpenSpaceDetails,
                    },
                  ]}
                />
              </div>

              {/* Compact Desktop (768px..1279px, e.g. 960x640): Preserve Full Folder Title + Overflow Menu */}
              <div className="hidden md:flex xl:hidden items-center justify-end gap-2 shrink-0 pr-10">
                <button
                  type="button"
                  onClick={onCreateCanvas}
                  className="h-8 px-3 rounded-control bg-surface border border-hairline text-ink hover:bg-surface-hover text-caption font-medium inline-flex items-center gap-2 transition-colors cursor-pointer"
                >
                  <Icon name="layers" size="sm" />
                  <span>新建画布</span>
                </button>
                <Button variant="primary" size="sm" onClick={onCreateNote}>
                  <Icon name="plus" size="sm" />
                  新建笔记
                </Button>
                <DropdownMenu
                  align="end"
                  trigger={
                    <button
                      type="button"
                      aria-label="更多空间操作"
                      className="size-8 rounded-control bg-surface border border-hairline text-ink-secondary hover:bg-surface-hover inline-flex items-center justify-center transition-colors cursor-pointer"
                    >
                      <Icon name="more" size="sm" />
                    </button>
                  }
                  items={[
                    {
                      id: "mount",
                      label: "关联文件夹",
                      icon: "folderOpen",
                      onSelect: () => setMounting((v) => !v),
                    },
                    {
                      id: "invite",
                      label: "邀请成员",
                      icon: "users",
                      onSelect: () => {
                        setInviteError(null);
                        setInviteResult(null);
                        setInviteOpen(true);
                      },
                    },
                    {
                      id: "details",
                      label: "空间详情",
                      icon: "sliders",
                      onSelect: handleOpenSpaceDetails,
                    },
                  ]}
                />
              </div>

              {/* Wide Desktop (>= 1280px): Pure Folder Actions */}
              <div className="hidden xl:flex flex-wrap items-center justify-end gap-2 shrink-0 pr-10">
                <button
                  type="button"
                  onClick={() => {
                    setInviteError(null);
                    setInviteResult(null);
                    setInviteOpen(true);
                  }}
                  className="h-8 px-3 rounded-control bg-surface border border-hairline text-ink hover:bg-surface-hover text-caption font-medium inline-flex items-center gap-2 transition-colors cursor-pointer"
                >
                  <Icon name="users" size="sm" />
                  <span>邀请成员</span>
                </button>
                <button
                  type="button"
                  onClick={handleOpenSpaceDetails}
                  className="h-8 px-3 rounded-control bg-surface border border-hairline text-ink hover:bg-surface-hover text-caption font-medium inline-flex items-center gap-2 transition-colors cursor-pointer"
                >
                  <Icon name="sliders" size="sm" />
                  <span>空间详情</span>
                </button>
                <button
                  type="button"
                  onClick={() => setMounting((v) => !v)}
                  className="h-8 px-3 rounded-control bg-surface border border-hairline text-ink hover:bg-surface-hover text-caption font-medium inline-flex items-center gap-2 transition-colors cursor-pointer"
                >
                  <Icon name="folderOpen" size="sm" />
                  <span>关联文件夹</span>
                </button>
                <button
                  type="button"
                  onClick={onCreateCanvas}
                  className="h-8 px-3 rounded-control bg-surface border border-hairline text-ink hover:bg-surface-hover text-caption font-medium inline-flex items-center gap-2 transition-colors cursor-pointer"
                >
                  <Icon name="layers" size="sm" />
                  <span>新建画布</span>
                </button>
                <Button variant="primary" size="sm" onClick={onCreateNote}>
                  <Icon name="plus" size="sm" />
                  新建笔记
                </Button>
              </div>
            </header>

            {error ? (
              <ErrorBanner title="文件夹同步异常" message={error} onRetry={onRefresh} />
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
                    {mountBusy ? "关联中…" : "确认关联"}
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
                      <div className="text-caption sm:text-ui font-medium text-ink truncate">
                        {item.label}
                      </div>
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

            {/* Unified Folder Contents: Mounted Directories, Notes & Canvases */}
            <section aria-label="文件夹内容" className="@container space-y-5">
              {mounts.length > 0 ? (
                <div className="space-y-3">
                  {contents && contents.unavailableMountCount > 0 ? (
                    <ErrorBanner
                      tone="confirm"
                      message={`有 ${contents.unavailableMountCount} 个挂载目录当前不可访问，其余可见目录仍可正常浏览。`}
                      onRetry={onRefresh}
                    />
                  ) : null}

                  <div className="flex flex-wrap items-center gap-2">
                    {mounts.map((mnt) => {
                      const active = expandedMountRef === mnt.snapshotRef;
                      return (
                        <button
                          key={mnt.snapshotRef}
                          type="button"
                          onClick={() => {
                            if (active) {
                              setExpandedMountRef(null);
                              setMountSubpath(undefined);
                            } else {
                              void loadMount(mnt);
                            }
                          }}
                          className={`inline-flex items-center gap-2 h-9 px-3.5 rounded-control text-caption font-medium transition-colors cursor-pointer ${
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
                    <Button variant="ghost" size="xs" onClick={onRefresh}>
                      <Icon name="refresh" size="sm" />
                      刷新目录
                    </Button>
                  </div>

                  {expandedMountRef ? (
                    <div className="rounded-control bg-recessed overflow-hidden">
                      <div className="px-4 py-2.5 flex items-center justify-between gap-2 text-micro text-ink-muted border-b border-hairline">
                        <span className="truncate">
                          {mountSubpath ? `目录：${mountSubpath}` : "本机挂载目录"}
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
                            返回上一级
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
                              className="w-full px-4 py-2.5 flex items-center justify-between gap-3 text-left hover:bg-surface-hover transition-colors cursor-pointer"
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
              ) : null}

              {loading ? (
                <div className="py-8 text-caption text-ink-muted">正在加载文件夹内容…</div>
              ) : isFolderEmpty ? (
                <div className="rounded-card bg-recessed">
                  <EmptyState
                    icon="folderOpen"
                    title="这个文件夹还是空的"
                    description="从右上角新建笔记、画布或关联本地文件夹开始。"
                  />
                </div>
              ) : notes.length > 0 || canvases.length > 0 ? (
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
                            : "笔记"
                      }
                      icon={isWikiNote(note) ? "bookOpen" : "fileText"}
                      updatedLabel={formatRelativeTime(note.updatedAtMs)}
                      mountedBadge={note.spaceId !== space.id}
                      onClick={() => onOpenNote(note)}
                    />
                  ))}
                  {canvases.map((cv) => {
                    const summary = cv as CanvasDocument & {
                      readonly nodeCount?: number;
                      readonly edgeCount?: number;
                    };
                    const nodeCount = summary.nodeCount ?? cv.nodes?.length ?? 0;
                    const edgeCount = summary.edgeCount ?? cv.edges?.length ?? 0;
                    return (
                      <ArtifactCard
                        key={cv.id}
                        title={cv.title}
                        snippet={`包含 ${nodeCount} 个画布节点与 ${edgeCount} 条连线`}
                        kindLabel="画布"
                        icon="layoutGrid"
                        rimTone="neutral"
                        updatedLabel={formatRelativeTime(cv.updatedAtMs)}
                        onClick={() => onOpenCanvas(cv)}
                      />
                    );
                  })}
                </div>
              ) : null}
            </section>
          </div>
        </div>
      </div>

      {/* 1-Step Personal Space Direct Invite -> Auto-Upgrade to Shared Space Dialog */}
      <Dialog
        open={inviteOpen}
        onOpenChange={(next) => {
          setInviteOpen(next);
          if (!next) {
            setInviteError(null);
          }
        }}
        title="邀请成员协作"
        width="md"
      >
        <div className="p-6 space-y-5">
          <div className="rounded-control bg-recessed p-4 space-y-2">
            <div className="text-ui font-medium text-ink">
              {space.spaceKind === "shared"
                ? `生成「${space.name}」协作邀请码`
                : `将「${space.name}」升级为共享空间`}
            </div>
            <p className="text-caption text-ink-secondary">
              邀请协作成员后，此文件夹将自动升级为端到端加密的共享空间。所有成员改动与代理授权均保持独立边界与清晰溯源。
            </p>
          </div>

          {inviteError ? (
            <ErrorBanner message={inviteError} onDismiss={() => setInviteError(null)} />
          ) : null}

          {inviteResult ? (
            <div className="space-y-4">
              <div className="space-y-1.5">
                <div className="text-micro font-medium text-ink-secondary">协作邀请链接 / 邀请码</div>
                <div
                  className="rounded-control bg-code px-3.5 py-2.5 text-caption text-ink break-all"
                  style={{ fontFamily: "var(--font-mono)" }}
                >
                  {inviteResult.inviteLink ||
                    (inviteResult.inviteCode
                      ? `silan://join/${inviteResult.inviteCode}`
                      : `silan://join/${inviteResult.sharedSpaceId ?? space.id}`)}
                </div>
              </div>

              <div className="flex items-center justify-end gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    const copyValue =
                      inviteResult.inviteLink ||
                      (inviteResult.inviteCode
                        ? `silan://join/${inviteResult.inviteCode}`
                        : `silan://join/${inviteResult.sharedSpaceId ?? space.id}`);
                    void navigator.clipboard?.writeText(copyValue);
                    onToast?.("已复制邀请码");
                  }}
                >
                  <Icon name="copy" size="sm" />
                  复制邀请码
                </Button>
                <Button variant="primary" size="sm" onClick={() => setInviteOpen(false)}>
                  完成
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex items-center justify-end gap-2">
              <Button variant="ghost" size="sm" onClick={() => setInviteOpen(false)}>
                取消
              </Button>
              <Button
                variant="primary"
                size="sm"
                disabled={upgradingShared}
                onClick={() => void handleUpgradeAndInvite()}
              >
                <Icon name="users" size="sm" />
                {upgradingShared ? "正在升级并生成…" : "升级并生成邀请码"}
              </Button>
            </div>
          )}
        </div>
      </Dialog>
    </div>
  );
}
