import { useState } from "react";
import type { CanvasDocument, NoteDocument, Space } from "@silan/contracts";
import { ArtifactCard, Button, DropdownMenu, Icon, MobileGlassButton } from "@silan/ui";
import { COVER_SAINTE_ADRESSE, COVER_STORM_BANNER } from "../lib/covers.ts";
import { extractNoteSnippet, formatRelativeTime } from "../lib/note-ops.ts";
import {
  silanApi,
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
  readonly onOpenNote: (note: NoteDocument) => void;
  readonly onOpenCanvas: (canvas: CanvasDocument) => void;
  readonly onOpenFile: (filePath: string) => void;
  readonly onCreateNote: () => void;
  readonly onCreateCanvas: () => void;
  readonly onMountFolder: (folderPath: string) => Promise<void>;
  readonly onRefresh: () => void;
  readonly onInspectApproval: () => void;
  readonly onOpenSpacesDrawer?: () => void;
  readonly onMobileBackHome?: () => void;
}

export function SpaceHomeView({
  space,
  contents,
  activity,
  loading,
  onOpenNote,
  onOpenCanvas,
  onOpenFile,
  onCreateNote,
  onCreateCanvas,
  onMountFolder,
  onRefresh,
  onInspectApproval,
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
  const recentEntries = activity?.recentEntries ?? [];

  const artifactTotal = notes.length + canvases.length;

  return (
    <div className="h-full w-full flex flex-col bg-surface md:bg-studio overflow-hidden">
      <div className="flex-1 min-h-0 px-0 md:p-3 flex">
        <div className="flex-1 min-h-0 overflow-y-auto rounded-none md:rounded-card bg-surface md:shadow-[var(--shadow-paper)]">
          <div className="max-w-[1120px] mx-auto px-4 sm:px-8 pt-6 sm:pt-8 pb-24 md:pb-32 space-y-6 sm:space-y-8">
        {/* Clean Left-Aligned Craft Header */}
        <header className="flex items-start sm:items-center justify-between gap-3">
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
                <p className="hidden sm:block text-caption text-ink-muted mt-1 line-clamp-1">
                  {space.description}
                </p>
              ) : null}
            </div>
          </div>

          {/* Mobile: Compact + & Base UI Overflow Menu */}
          <div className="flex sm:hidden items-center gap-2 shrink-0">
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
                { id: "mount", label: "挂载本机目录", icon: "folderOpen", onSelect: () => setMounting((v) => !v) },
              ]}
            />
          </div>

          {/* Desktop/Tablet Actions */}
          <div className="hidden sm:flex items-center gap-2 shrink-0">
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
        </header>

        {mounting ? (
          <form
            onSubmit={(e) => void handleMountSubmit(e)}
            className="rounded-control bg-recessed p-4 flex flex-col sm:flex-row items-stretch sm:items-center gap-3"
          >
            <input
              type="text"
              value={mountInput}
              onChange={(e) => setMountInput(e.target.value)}
              placeholder="输入本机绝对目录路径（仅引用原处文件，不复制）…"
              className="flex-1 min-w-0 h-10 px-3 rounded-sm bg-surface border border-hairline text-ui text-ink placeholder:text-ink-muted outline-none focus:border-accent"
            />
            <div className="flex items-center gap-2 justify-end">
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
                <div className="flex items-center sm:items-start gap-3 min-w-0">
                  <span className="h-2 w-2 rounded-pill bg-confirm-dot shrink-0 sm:mt-2" />
                  <div className="min-w-0">
                    <div className="text-caption sm:text-ui font-medium text-ink truncate sm:line-clamp-2">{item.label}</div>
                    <div className="hidden sm:block text-micro text-ink-muted mt-1">批准前不会写入或外发</div>
                  </div>
                </div>
                <Button variant="secondary" size="xs" className="shrink-0" onClick={onInspectApproval}>
                  查看
                </Button>
              </div>
            ))}
            {unverifiedEffects.map((item) => (
              <div key={item.id} className="rounded-control bg-confirm-surface px-4 py-3 flex items-center gap-3">
                <Icon name="alert" size="md" className="text-confirm shrink-0" />
                <div className="min-w-0">
                  <div className="text-ui font-medium text-ink line-clamp-2">{item.label}</div>
                  <div className="text-micro text-ink-muted">
                    {item.outcome === "approved_unverified" ? "已批准待核实" : "外部结果未知，未自动重放"}
                  </div>
                </div>
              </div>
            ))}
          </section>
        ) : null}

        {/* Space Artifacts */}
        <section aria-label="空间成果" className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-caption font-semibold text-ink-muted">成果</h2>
            <span className="text-micro text-ink-muted">{artifactTotal} 项</span>
          </div>

          {loading ? (
            <div className="py-8 text-caption text-ink-muted">正在加载空间内容…</div>
          ) : notes.length === 0 && canvases.length === 0 ? (
            <div className="rounded-card bg-recessed px-6 py-12 text-center space-y-3">
              <div className="text-ui font-medium text-ink">空间已就绪，按需打开工具即可开始</div>
              <p className="text-caption text-ink-muted max-w-md mx-auto">
                想写方案时新建动态笔记，想并排梳理关系时打开无边画布，也可以直接在底部唤起 Silan 一起整理。
              </p>
              <div className="flex items-center justify-center gap-2 pt-1">
                <Button variant="solid" size="sm" onClick={onCreateNote}>
                  新建动态笔记
                </Button>
                <Button variant="secondary" size="sm" onClick={onCreateCanvas}>
                  新建无边画布
                </Button>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 sm:gap-4">
              {notes.map((note, idx) => (
                <ArtifactCard
                  key={note.id}
                  title={note.title}
                  snippet={extractNoteSnippet(note)}
                  kindLabel={note.pageKind === "wiki" ? "Wiki 词条" : note.pageKind === "daily" ? "每日页" : "动态笔记"}
                  icon={note.pageKind === "wiki" ? "bookOpen" : "fileText"}
                  coverSrc={idx === 0 ? COVER_SAINTE_ADRESSE : idx === 1 ? COVER_STORM_BANNER : null}
                  rimTone={idx % 3 === 0 ? "sky" : idx % 3 === 1 ? "sand" : "sage"}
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
              <div className="rounded-sm bg-confirm-surface text-confirm px-4 py-2 text-caption flex items-center gap-2">
                <Icon name="alert" size="sm" className="shrink-0" />
                <span>有 {contents.unavailableMountCount} 个挂载目录当前不可访问，其余可见目录仍可正常浏览。</span>
              </div>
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
                    <div className="px-4 py-6 text-caption text-danger">{mountError}</div>
                  ) : mountEntries.length === 0 ? (
                    <div className="px-4 py-6 text-caption text-ink-muted">此目录下暂无可见文件</div>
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

        {/* Recent Space Activity (Honest Provenance) */}
        {recentEntries.length > 0 ? (
          <section aria-label="最近进展" className="space-y-3">
            <h2 className="text-caption font-semibold text-ink-muted">最近进展</h2>
            <div className="divide-y divide-hairline border-t border-hairline">
              {recentEntries.map((item) => (
                <div
                  key={item.id}
                  className="py-3 flex items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span
                        className={`text-micro px-2 h-6 inline-flex items-center rounded-pill font-medium shrink-0 ${
                          item.actorKind === "assistant"
                            ? "bg-accent-soft text-accent-text"
                            : "bg-recessed text-ink-secondary"
                        }`}
                      >
                        {item.actorKind === "assistant" ? "Silan" : item.actorKind === "human" ? "你" : "系统"}
                      </span>
                      <span className="text-ui font-medium text-ink truncate">{item.label}</span>
                    </div>
                    {item.detail ? <p className="text-caption text-ink-muted mt-1">{item.detail}</p> : null}
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="text-micro text-ink-muted">{formatRelativeTime(item.updatedAtMs)}</span>
                    {item.targetNoteId ? (
                      <Button
                        variant="ghost"
                        size="xs"
                        onClick={() => {
                          const target = notes.find((n) => n.id === item.targetNoteId);
                          if (target) onOpenNote(target);
                        }}
                      >
                        打开
                      </Button>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          </section>
        ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}
