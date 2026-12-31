import { useMemo } from "react";
import type { CanvasDocument, NoteDocument, Space } from "@silan/contracts";
import { Badge, Drawer, Icon, Tooltip } from "@silan/ui/components";
import { SilanLogo } from "@silan/ui/brand";
import type { SilanLiveStatus } from "@silan/ui/foundation";
import type { ThemeChoice } from "./SettingsDialogView.tsx";
import { SidebarSpacesSection } from "./SidebarSpacesSection.tsx";

export type PrimaryDestination =
  | "chat"
  | "today"
  | "artifacts"
  | "knowledge"
  | "bots"
  | "shared-spaces"
  | "space";

export interface AppSidebarProps {
  readonly spaces: readonly Space[];
  readonly archivedSpaces?: readonly Space[];
  readonly activeSpace: Space | null;
  readonly destination: PrimaryDestination;
  readonly allNotes: readonly NoteDocument[];
  readonly allCanvases: readonly CanvasDocument[];
  readonly activeNoteId: string | null;
  readonly activeCanvasId: string | null;
  readonly botCount: number;
  readonly pendingCount: number;
  readonly silanStatus?: SilanLiveStatus;
  readonly modelLabel?: string;
  readonly modelConfigured?: boolean;
  readonly theme?: ThemeChoice;
  readonly collapsedDesktop: boolean;
  readonly mobileOpen: boolean;
  readonly onMobileOpenChange: (open: boolean) => void;
  readonly onToggleDesktopCollapse?: () => void;
  readonly onToggleTheme?: () => void;
  readonly onSelectDestination: (dest: PrimaryDestination) => void;
  readonly onSelectSpace: (spaceId: string) => void;
  readonly onCreateSpace: (name: string) => Promise<void>;
  readonly onWakeSpace?: (spaceId: string) => Promise<void>;
  readonly onCreateNote?: (spaceId?: string) => void;
  readonly onOpenNote: (noteId: string) => void;
  readonly onOpenCanvas: (canvasId: string) => void;
  readonly onViewAllSpaceArtifacts?: (spaceId: string) => void;
  readonly onOpenSearch: () => void;
  readonly onOpenSettings: () => void;
  readonly connectedDeviceLabel?: string | null;
  readonly onSwitchDevice?: () => void;
}

function formatShortModel(label?: string): string {
  if (!label) return "本机就绪";
  return label
    .replace(/^claude-/i, "Claude ")
    .replace(/^gpt-/i, "GPT-")
    .replace(/-(\d+)-(\d+)$/, " $1.$2");
}

function isWikiNote(note: NoteDocument): boolean {
  return Boolean(
    note.tags?.includes("wiki") || note.pageKind === "wiki" || note.spaceId === "personal",
  );
}

export function AppSidebar({
  spaces,
  archivedSpaces = [],
  activeSpace,
  destination,
  allNotes,
  allCanvases,
  activeNoteId,
  activeCanvasId,
  botCount,
  pendingCount,
  silanStatus = "idle",
  modelLabel,
  modelConfigured = false,
  theme = "light",
  collapsedDesktop,
  mobileOpen,
  onMobileOpenChange,
  onToggleDesktopCollapse,
  onToggleTheme,
  onSelectDestination,
  onSelectSpace,
  onCreateSpace,
  onWakeSpace,
  onCreateNote,
  onOpenNote,
  onOpenCanvas,
  onViewAllSpaceArtifacts,
  onOpenSearch,
  onOpenSettings,
  connectedDeviceLabel,
  onSwitchDevice,
}: AppSidebarProps) {
  const todayDayNum = useMemo(() => new Date().getDate(), []);
  const wikiCount = useMemo(() => allNotes.filter(isWikiNote).length, [allNotes]);
  const totalArtifacts = allNotes.length + allCanvases.length;
  const pinnedNotes = useMemo(
    () => allNotes.filter((n) => n.tags?.includes("pinned")),
    [allNotes],
  );
  const isDark = theme === "dark";
  const inStudio = Boolean(activeNoteId || activeCanvasId);

  const isChatActive = destination === "chat" && !inStudio;
  const isTodayActive = destination === "today" && !inStudio;
  const isArtifactsActive = destination === "artifacts" && !inStudio;
  const isKnowledgeActive = destination === "knowledge" && !inStudio;
  const isBotsActive = destination === "bots" && !inStudio;
  const isSharedActive = destination === "shared-spaces" && !inStudio;

  const navBtnClass = (active: boolean) =>
    `w-full h-8 px-2 rounded-sm flex items-center justify-between gap-2 text-caption transition-colors cursor-pointer ${
      active
        ? "bg-recessed text-ink font-semibold"
        : "text-ink-secondary hover:bg-surface-hover hover:text-ink"
    }`;

  const renderChatTrailing = () => {
    if (silanStatus === "running") {
      return (
        <span className="flex items-center gap-1 h-3 shrink-0" aria-hidden="true">
          <span className="silan-wave-bar" />
          <span className="silan-wave-bar" />
          <span className="silan-wave-bar" />
        </span>
      );
    }
    if (silanStatus === "waiting" || pendingCount > 0) {
      return (
        <Badge tone="confirm" size="xs" dot className="tabular-nums">
          {pendingCount > 0 ? `${pendingCount} 待确认` : "待确认"}
        </Badge>
      );
    }
    return null;
  };

  const modelStatusButton = (closeAfter?: boolean) => (
    <button
      type="button"
      onClick={() => {
        onOpenSettings();
        if (closeAfter) onMobileOpenChange(false);
      }}
      className="h-8 px-2 rounded-sm hover:bg-surface-hover flex items-center gap-2 min-w-0 text-micro text-ink-muted hover:text-ink transition-colors cursor-pointer"
    >
      <span
        className={`size-2 rounded-pill shrink-0 ${
          modelConfigured ? "bg-success-dot" : "bg-ink-muted/40"
        }`}
        aria-hidden="true"
      />
      <span className="truncate">
        {modelConfigured ? formatShortModel(modelLabel) : "未配置模型"}
      </span>
    </button>
  );

  const desktopExpandedRail = (
    <div className="h-full w-full flex flex-col bg-surface select-none">
      {/* Header: Brand Mark + Quick New Note & Collapse Toggle */}
      <div className="px-4 pt-4 pb-2 flex items-center justify-between gap-2 shrink-0">
        <button
          type="button"
          onClick={() => onSelectDestination("today")}
          className="flex items-center gap-2 rounded-sm hover:opacity-85 transition-opacity cursor-pointer"
        >
          <SilanLogo variant="cobalt" size={20} decorative className="shrink-0" />
          <span className="text-heading font-semibold text-ink tracking-tight">Silan</span>
        </button>

        <div className="flex items-center gap-1 shrink-0">
          {onCreateNote ? (
            <Tooltip content="新建动态笔记" side="bottom">
              <button
                type="button"
                aria-label="新建动态笔记"
                onClick={() => onCreateNote()}
                className="size-8 rounded-sm text-ink-muted hover:text-ink hover:bg-surface-hover inline-flex items-center justify-center transition-colors cursor-pointer"
              >
                <Icon name="squarePen" size="sm" />
              </button>
            </Tooltip>
          ) : null}
          {onToggleDesktopCollapse ? (
            <Tooltip content="收起侧栏" shortcut="⌘\" side="bottom">
              <button
                type="button"
                aria-label="收起侧栏"
                onClick={onToggleDesktopCollapse}
                className="size-8 rounded-sm text-ink-muted hover:text-ink hover:bg-surface-hover inline-flex items-center justify-center transition-colors cursor-pointer"
              >
                <Icon name="panelLeft" size="sm" />
              </button>
            </Tooltip>
          ) : null}
        </div>
      </div>

      {/* Full-Width Search & Command Trigger */}
      <div className="px-3 pb-3 shrink-0">
        <button
          type="button"
          aria-label="全局搜索"
          onClick={onOpenSearch}
          className="w-full h-8 px-3 rounded-control bg-recessed hover:bg-surface-hover flex items-center justify-between gap-2 text-caption text-ink-muted hover:text-ink transition-colors cursor-pointer"
        >
          <span className="inline-flex items-center gap-2 min-w-0">
            <Icon name="search" size="sm" className="shrink-0" />
            <span className="truncate">搜索…</span>
          </span>
          <span className="text-micro text-ink-muted shrink-0">⌘K</span>
        </button>
      </div>

      {/* Zone 1: Primary OS Destinations */}
      <nav aria-label="主导航" className="px-3 pb-3 space-y-1 shrink-0">
        <button type="button" onClick={() => onSelectDestination("chat")} className={navBtnClass(isChatActive)}>
          <span className="flex items-center gap-2 min-w-0">
            <span className="size-6 inline-flex items-center justify-center shrink-0">
              <SilanLogo variant="cobalt" size={18} decorative />
            </span>
            <span className="truncate">Silan 对话</span>
          </span>
          {renderChatTrailing()}
        </button>

        <button type="button" onClick={() => onSelectDestination("today")} className={navBtnClass(isTodayActive)}>
          <span className="flex items-center gap-2 min-w-0">
            <span
              aria-hidden="true"
              className={`size-6 rounded-sm inline-flex items-center justify-center text-micro leading-none font-semibold tabular-nums shrink-0 ${
                isTodayActive ? "bg-accent text-accent-fg" : "bg-accent-soft text-accent-text"
              }`}
            >
              {todayDayNum}
            </span>
            <span className="truncate">今天</span>
          </span>
        </button>

        <button type="button" onClick={() => onSelectDestination("artifacts")} className={navBtnClass(isArtifactsActive)}>
          <span className="flex items-center gap-2 min-w-0">
            <span className="size-6 inline-flex items-center justify-center shrink-0">
              <Icon name="layoutGrid" size="md" className={isArtifactsActive ? "text-accent" : "opacity-80"} />
            </span>
            <span className="truncate">成果</span>
          </span>
          {totalArtifacts > 0 ? (
            <Badge tone="neutral" size="xs" className="tabular-nums">
              {totalArtifacts}
            </Badge>
          ) : null}
        </button>

        <button type="button" onClick={() => onSelectDestination("knowledge")} className={navBtnClass(isKnowledgeActive)}>
          <span className="flex items-center gap-2 min-w-0">
            <span className="size-6 inline-flex items-center justify-center shrink-0">
              <Icon name="bookMarked" size="md" className={isKnowledgeActive ? "text-accent" : "opacity-80"} />
            </span>
            <span className="truncate">知识库</span>
          </span>
          {wikiCount > 0 ? (
            <Badge tone="neutral" size="xs" className="tabular-nums">
              {wikiCount}
            </Badge>
          ) : null}
        </button>

        <button type="button" onClick={() => onSelectDestination("bots")} className={navBtnClass(isBotsActive)}>
          <span className="flex items-center gap-2 min-w-0">
            <span className="size-6 inline-flex items-center justify-center shrink-0">
              <Icon name="bot" size="md" className={isBotsActive ? "text-accent" : "opacity-80"} />
            </span>
            <span className="truncate">协作者</span>
          </span>
          {botCount > 0 ? (
            <Badge tone="neutral" size="xs" className="tabular-nums">
              {botCount}
            </Badge>
          ) : null}
        </button>

        <button type="button" onClick={() => onSelectDestination("shared-spaces")} className={navBtnClass(isSharedActive)}>
          <span className="flex items-center gap-2 min-w-0">
            <span className="size-6 inline-flex items-center justify-center shrink-0">
              <Icon name="users" size="md" className={isSharedActive ? "text-accent" : "opacity-80"} />
            </span>
            <span className="truncate">共享空间</span>
          </span>
        </button>
      </nav>

      {/* Scrollable Middle: Pinned Quick-Return + Expandable Spaces */}
      <div className="flex-1 min-h-0 overflow-y-auto px-3 pb-3 space-y-4">
        {pinnedNotes.length > 0 ? (
          <section aria-label="置顶成果" className="pt-3 border-t border-hairline space-y-1">
            <div className="px-2 py-1 text-micro font-semibold text-ink-muted">置顶</div>
            {pinnedNotes.map((note) => {
              const active = activeNoteId === note.id;
              return (
                <button
                  key={note.id}
                  type="button"
                  onClick={() => onOpenNote(note.id)}
                  className={`w-full h-8 px-2 rounded-sm flex items-center gap-2 text-left text-caption transition-colors cursor-pointer ${
                    active
                      ? "bg-recessed text-ink font-semibold"
                      : "text-ink-secondary hover:bg-surface-hover hover:text-ink"
                  }`}
                >
                  <span className="size-6 rounded-sm bg-recessed inline-flex items-center justify-center shrink-0 text-ink-muted">
                    <Icon name={isWikiNote(note) ? "bookOpen" : "pin"} size="sm" />
                  </span>
                  <span className="truncate">{note.title || "未命名笔记"}</span>
                </button>
              );
            })}
          </section>
        ) : null}

        <SidebarSpacesSection
          variant="desktop"
          spaces={spaces}
          archivedSpaces={archivedSpaces}
          activeSpace={activeSpace}
          destination={destination}
          allNotes={allNotes}
          allCanvases={allCanvases}
          activeNoteId={activeNoteId}
          activeCanvasId={activeCanvasId}
          onSelectSpace={onSelectSpace}
          onCreateSpace={onCreateSpace}
          onWakeSpace={onWakeSpace}
          onCreateNote={onCreateNote}
          onOpenNote={onOpenNote}
          onOpenCanvas={onOpenCanvas}
          onViewAllSpaceArtifacts={onViewAllSpaceArtifacts}
        />
      </div>

      {/* Zone 4: Bottom Utility Bar */}
      {connectedDeviceLabel && onSwitchDevice ? (
        <div className="px-3 pt-2 pb-1 border-t border-hairline flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0 text-micro text-ink-secondary">
            <span className="size-2 rounded-pill bg-success-dot shrink-0" aria-hidden="true" />
            <span className="truncate">{connectedDeviceLabel}</span>
          </div>
          <button
            type="button"
            onClick={onSwitchDevice}
            className="text-micro text-accent-text hover:underline shrink-0 cursor-pointer bg-transparent border-0 p-0"
          >
            切换设备
          </button>
        </div>
      ) : null}
      <div className="px-3 py-2 border-t border-hairline flex items-center justify-between gap-2 shrink-0">
        <Tooltip
          content={modelConfigured ? "查看本机运行时与模型配置" : "前往「设置 → 模型与服务」配置模型"}
          side="top"
        >
          {modelStatusButton(false)}
        </Tooltip>

        <div className="flex items-center gap-1 shrink-0">
          {onToggleTheme ? (
            <Tooltip content={isDark ? "切换浅色" : "切换深色"} side="top">
              <button
                type="button"
                aria-label={isDark ? "切换到浅色主题" : "切换到深色主题"}
                onClick={onToggleTheme}
                className="size-8 rounded-sm text-ink-muted hover:text-ink hover:bg-surface-hover inline-flex items-center justify-center transition-colors cursor-pointer"
              >
                <Icon name={isDark ? "sun" : "moon"} size="sm" />
              </button>
            </Tooltip>
          ) : null}
          <Tooltip content="设置" side="top">
            <button
              type="button"
              aria-label="设置"
              onClick={onOpenSettings}
              className="size-8 rounded-sm text-ink-muted hover:text-ink hover:bg-surface-hover inline-flex items-center justify-center transition-colors cursor-pointer"
            >
              <Icon name="settings" size="sm" />
            </button>
          </Tooltip>
        </div>
      </div>
    </div>
  );

  /* Compact Collapsed Floating Icon Dock (48px) */
  const desktopCollapsedRail = (
    <aside
      aria-label="主侧栏"
      className="hidden lg:flex shrink-0 self-stretch my-3 ml-3 w-12 py-3 rounded-card bg-surface flex-col items-center justify-between select-none"
      style={{ boxShadow: "var(--shadow-paper)" }}
    >
      <div className="flex flex-col items-center gap-1">
        {onToggleDesktopCollapse ? (
          <Tooltip content="展开侧栏" shortcut="⌘\" side="right">
            <button
              type="button"
              aria-label="展开侧栏"
              onClick={onToggleDesktopCollapse}
              className="size-8 rounded-sm text-ink-muted hover:text-ink hover:bg-surface-hover inline-flex items-center justify-center transition-colors cursor-pointer"
            >
              <Icon name="panelLeft" size="md" />
            </button>
          </Tooltip>
        ) : null}
        {onCreateNote ? (
          <Tooltip content="新建动态笔记" side="right">
            <button
              type="button"
              aria-label="新建动态笔记"
              onClick={() => onCreateNote()}
              className="size-8 rounded-sm text-ink-muted hover:text-ink hover:bg-surface-hover inline-flex items-center justify-center transition-colors cursor-pointer"
            >
              <Icon name="squarePen" size="sm" />
            </button>
          </Tooltip>
        ) : null}
        <Tooltip content="搜索" shortcut="⌘K" side="right">
          <button
            type="button"
            aria-label="全局搜索"
            onClick={onOpenSearch}
            className="size-8 rounded-sm text-ink-muted hover:text-ink hover:bg-surface-hover inline-flex items-center justify-center transition-colors cursor-pointer"
          >
            <Icon name="search" size="sm" />
          </button>
        </Tooltip>
      </div>

      <nav aria-label="主导航" className="flex flex-col items-center gap-2 py-3 border-y border-hairline">
        <Tooltip content="Silan 对话" side="right">
          <button
            type="button"
            aria-label="Silan 对话"
            onClick={() => onSelectDestination("chat")}
            className={`relative size-8 rounded-sm inline-flex items-center justify-center transition-colors cursor-pointer ${
              isChatActive ? "bg-recessed" : "hover:bg-surface-hover"
            }`}
          >
            <SilanLogo variant="cobalt" size={18} decorative />
            {pendingCount > 0 || silanStatus === "waiting" ? (
              <span aria-hidden="true" className="absolute top-1 right-1 size-2 rounded-pill bg-confirm-dot" />
            ) : null}
          </button>
        </Tooltip>
        <Tooltip content="今天" side="right">
          <button
            type="button"
            aria-label="今天"
            onClick={() => onSelectDestination("today")}
            className={`size-8 rounded-sm inline-flex items-center justify-center transition-colors cursor-pointer ${
              isTodayActive ? "bg-recessed" : "hover:bg-surface-hover"
            }`}
          >
            <span
              aria-hidden="true"
              className={`size-6 rounded-sm inline-flex items-center justify-center text-micro leading-none font-semibold tabular-nums ${
                isTodayActive ? "bg-accent text-accent-fg" : "bg-accent-soft text-accent-text"
              }`}
            >
              {todayDayNum}
            </span>
          </button>
        </Tooltip>
        <Tooltip content="成果" side="right">
          <button
            type="button"
            aria-label="成果"
            onClick={() => onSelectDestination("artifacts")}
            className={`size-8 rounded-sm inline-flex items-center justify-center transition-colors cursor-pointer ${
              isArtifactsActive ? "bg-recessed text-accent" : "text-ink-secondary hover:bg-surface-hover hover:text-ink"
            }`}
          >
            <Icon name="layoutGrid" size="md" />
          </button>
        </Tooltip>
        <Tooltip content="知识库" side="right">
          <button
            type="button"
            aria-label="知识库"
            onClick={() => onSelectDestination("knowledge")}
            className={`size-8 rounded-sm inline-flex items-center justify-center transition-colors cursor-pointer ${
              isKnowledgeActive ? "bg-accent-soft text-accent" : "text-ink-secondary hover:bg-surface-hover hover:text-ink"
            }`}
          >
            <Icon name="bookMarked" size="md" />
          </button>
        </Tooltip>
        <Tooltip content="协作者" side="right">
          <button
            type="button"
            aria-label="协作者"
            onClick={() => onSelectDestination("bots")}
            className={`size-8 rounded-sm inline-flex items-center justify-center transition-colors cursor-pointer ${
              isBotsActive ? "bg-recessed text-accent" : "text-ink-secondary hover:bg-surface-hover hover:text-ink"
            }`}
          >
            <Icon name="bot" size="md" />
          </button>
        </Tooltip>
        <Tooltip content="共享空间" side="right">
          <button
            type="button"
            aria-label="共享空间"
            onClick={() => onSelectDestination("shared-spaces")}
            className={`size-8 rounded-sm inline-flex items-center justify-center transition-colors cursor-pointer ${
              isSharedActive ? "bg-recessed text-accent" : "text-ink-secondary hover:bg-surface-hover hover:text-ink"
            }`}
          >
            <Icon name="users" size="md" />
          </button>
        </Tooltip>
      </nav>

      <div className="flex flex-col items-center gap-1">
        {onToggleTheme ? (
          <Tooltip content={isDark ? "切换浅色" : "切换深色"} side="right">
            <button
              type="button"
              aria-label={isDark ? "切换到浅色主题" : "切换到深色主题"}
              onClick={onToggleTheme}
              className="size-8 rounded-sm text-ink-muted hover:text-ink hover:bg-surface-hover inline-flex items-center justify-center transition-colors cursor-pointer"
            >
              <Icon name={isDark ? "sun" : "moon"} size="sm" />
            </button>
          </Tooltip>
        ) : null}
        <Tooltip content="设置" side="right">
          <button
            type="button"
            aria-label="设置"
            onClick={onOpenSettings}
            className="size-8 rounded-sm text-ink-muted hover:text-ink hover:bg-surface-hover inline-flex items-center justify-center transition-colors cursor-pointer"
          >
            <Icon name="settings" size="sm" />
          </button>
        </Tooltip>
      </div>
    </aside>
  );

  const selectFromSheet = (dest: PrimaryDestination) => {
    onSelectDestination(dest);
    onMobileOpenChange(false);
  };

  /* Tablet (768–1023px) & Mobile Complete Navigation Sheet — Zero Black Hole! */
  const mobileSheetBody = (
    <div className="w-full flex flex-col bg-surface select-none pb-[max(16px,env(safe-area-inset-bottom))]">
      <div className="px-4 pt-2 pb-3 flex items-center gap-2 shrink-0">
        <button
          type="button"
          onClick={() => {
            onOpenSearch();
            onMobileOpenChange(false);
          }}
          className="flex-1 min-w-0 h-10 px-4 rounded-pill bg-recessed text-ink-muted hover:text-ink flex items-center gap-2 text-caption transition-colors cursor-pointer"
        >
          <Icon name="search" size="md" className="shrink-0" />
          <span className="truncate">搜索…</span>
        </button>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto px-4 pb-3 space-y-4">
        <nav aria-label="快捷导航" className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => selectFromSheet("chat")}
            className={`min-h-11 px-3 rounded-control flex items-center justify-between gap-2 text-left text-caption transition-colors cursor-pointer ${
              isChatActive ? "bg-accent-soft text-accent-text font-semibold" : "bg-recessed/70 text-ink hover:bg-surface-hover"
            }`}
          >
            <span className="inline-flex items-center gap-2 min-w-0">
              <SilanLogo variant="cobalt" size={16} decorative className="shrink-0" />
              <span className="truncate">Silan 对话</span>
            </span>
            {pendingCount > 0 ? (
              <Badge tone="confirm" size="xs" dot className="tabular-nums">
                {pendingCount}
              </Badge>
            ) : null}
          </button>

          <button
            type="button"
            onClick={() => selectFromSheet("today")}
            className={`min-h-11 px-3 rounded-control flex items-center gap-2 text-left text-caption transition-colors cursor-pointer ${
              isTodayActive ? "bg-accent-soft text-accent-text font-semibold" : "bg-recessed/70 text-ink hover:bg-surface-hover"
            }`}
          >
            <span
              aria-hidden="true"
              className={`size-5 rounded-sm inline-flex items-center justify-center text-micro font-semibold tabular-nums shrink-0 ${
                isTodayActive ? "bg-accent text-accent-fg" : "bg-accent-soft text-accent-text"
              }`}
            >
              {todayDayNum}
            </span>
            <span className="truncate">今天</span>
          </button>

          <button
            type="button"
            onClick={() => selectFromSheet("artifacts")}
            className={`min-h-11 px-3 rounded-control flex items-center justify-between gap-2 text-left text-caption transition-colors cursor-pointer ${
              isArtifactsActive ? "bg-accent-soft text-accent-text font-semibold" : "bg-recessed/70 text-ink hover:bg-surface-hover"
            }`}
          >
            <span className="inline-flex items-center gap-2 min-w-0">
              <Icon name="layoutGrid" size="sm" className="text-accent shrink-0" />
              <span className="truncate">成果</span>
            </span>
            {totalArtifacts > 0 ? (
              <Badge tone="neutral" size="xs" className="tabular-nums">
                {totalArtifacts}
              </Badge>
            ) : null}
          </button>

          <button
            type="button"
            onClick={() => selectFromSheet("knowledge")}
            className={`min-h-11 px-3 rounded-control flex items-center justify-between gap-2 text-left text-caption transition-colors cursor-pointer ${
              isKnowledgeActive ? "bg-accent-soft text-accent-text font-semibold" : "bg-recessed/70 text-ink hover:bg-surface-hover"
            }`}
          >
            <span className="inline-flex items-center gap-2 min-w-0">
              <Icon name="bookMarked" size="sm" className="text-accent shrink-0" />
              <span className="truncate">知识库</span>
            </span>
            {wikiCount > 0 ? (
              <Badge tone="neutral" size="xs" className="tabular-nums">
                {wikiCount}
              </Badge>
            ) : null}
          </button>

          <button
            type="button"
            onClick={() => selectFromSheet("bots")}
            className={`min-h-11 px-3 rounded-control flex items-center justify-between gap-2 text-left text-caption transition-colors cursor-pointer ${
              isBotsActive ? "bg-accent-soft text-accent-text font-semibold" : "bg-recessed/70 text-ink hover:bg-surface-hover"
            }`}
          >
            <span className="inline-flex items-center gap-2 min-w-0">
              <Icon name="bot" size="sm" className="text-accent shrink-0" />
              <span className="truncate">协作者</span>
            </span>
            {botCount > 0 ? (
              <Badge tone="neutral" size="xs" className="tabular-nums">
                {botCount}
              </Badge>
            ) : null}
          </button>

          <button
            type="button"
            onClick={() => selectFromSheet("shared-spaces")}
            className={`min-h-11 px-3 rounded-control flex items-center gap-2 text-left text-caption transition-colors cursor-pointer ${
              isSharedActive ? "bg-accent-soft text-accent-text font-semibold" : "bg-recessed/70 text-ink hover:bg-surface-hover"
            }`}
          >
            <Icon name="users" size="sm" className="text-accent shrink-0" />
            <span className="truncate">共享空间</span>
          </button>
        </nav>

        <SidebarSpacesSection
          variant="sheet"
          spaces={spaces}
          archivedSpaces={archivedSpaces}
          activeSpace={activeSpace}
          destination={destination}
          allNotes={allNotes}
          allCanvases={allCanvases}
          activeNoteId={activeNoteId}
          activeCanvasId={activeCanvasId}
          onSelectSpace={onSelectSpace}
          onCreateSpace={onCreateSpace}
          onWakeSpace={onWakeSpace}
          onOpenNote={onOpenNote}
          onOpenCanvas={onOpenCanvas}
          onViewAllSpaceArtifacts={onViewAllSpaceArtifacts}
          onCloseSheet={() => onMobileOpenChange(false)}
        />
      </div>

      <div className="px-4 pt-3 border-t border-hairline flex items-center justify-between gap-2 shrink-0">
        {connectedDeviceLabel && onSwitchDevice ? (
          <button
            type="button"
            onClick={() => {
              onMobileOpenChange(false);
              onSwitchDevice();
            }}
            className="h-9 px-2 rounded-sm hover:bg-surface-hover flex items-center gap-2 min-w-0 text-micro text-ink-secondary hover:text-ink transition-colors cursor-pointer"
          >
            <span className="size-2 rounded-pill bg-success-dot shrink-0" aria-hidden="true" />
            <span className="truncate">{connectedDeviceLabel}</span>
            <span className="text-accent-text shrink-0">切换</span>
          </button>
        ) : (
          modelStatusButton(true)
        )}
        <div className="flex items-center gap-1 shrink-0">
          {onToggleTheme ? (
            <button
              type="button"
              aria-label={isDark ? "切换到浅色主题" : "切换到深色主题"}
              onClick={onToggleTheme}
              className="size-9 rounded-sm text-ink-muted hover:text-ink hover:bg-surface-hover inline-flex items-center justify-center transition-colors cursor-pointer"
            >
              <Icon name={isDark ? "sun" : "moon"} size="sm" />
            </button>
          ) : null}
          <button
            type="button"
            aria-label="打开设置"
            onClick={() => {
              onOpenSettings();
              onMobileOpenChange(false);
            }}
            className="h-9 px-3 rounded-sm text-caption text-ink-secondary hover:text-ink hover:bg-surface-hover inline-flex items-center gap-1 transition-colors cursor-pointer"
          >
            <Icon name="settings" size="sm" />
            <span>设置</span>
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <>
      {collapsedDesktop ? (
        desktopCollapsedRail
      ) : (
        <aside
          aria-label="主侧栏"
          className="hidden lg:flex shrink-0 self-stretch my-3 ml-3 w-[256px] rounded-card bg-surface overflow-hidden"
          style={{ boxShadow: "var(--shadow-paper)" }}
        >
          {desktopExpandedRail}
        </aside>
      )}

      <Drawer
        open={mobileOpen}
        onOpenChange={onMobileOpenChange}
        side="bottom"
        title="切换空间与导航"
        popupClassName="w-full max-w-[560px] max-h-[82%] rounded-t-card bg-surface outline-none flex flex-col overflow-hidden"
      >
        {mobileSheetBody}
      </Drawer>
    </>
  );
}
