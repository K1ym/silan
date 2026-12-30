import { useMemo, useState } from "react";
import type { CanvasDocument, NoteDocument, Space } from "@silan/contracts";
import {
  Badge,
  Button,
  CollapsibleSection,
  Drawer,
  Icon,
  Input,
  Tooltip,
} from "@silan/ui/components";
import { SilanLogo } from "@silan/ui/brand";
import type { SilanLiveStatus } from "@silan/ui/foundation";
import type { ThemeChoice } from "./SettingsDialogView.tsx";

export type PrimaryDestination = "chat" | "today" | "bots" | "knowledge" | "space";

export interface AppSidebarProps {
  readonly spaces: readonly Space[];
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
  readonly theme?: ThemeChoice;
  readonly collapsedDesktop: boolean;
  readonly mobileOpen: boolean;
  readonly onMobileOpenChange: (open: boolean) => void;
  readonly onToggleDesktopCollapse?: () => void;
  readonly onToggleTheme?: () => void;
  readonly onSelectDestination: (dest: PrimaryDestination) => void;
  readonly onSelectSpace: (spaceId: string) => void;
  readonly onCreateSpace: (name: string) => Promise<void>;
  readonly onCreateNote?: (spaceId?: string) => void;
  readonly onOpenNote: (noteId: string) => void;
  readonly onOpenCanvas: (canvasId: string) => void;
  readonly onOpenSearch: () => void;
  readonly onOpenSettings: () => void;
}

function formatShortModel(label?: string): string {
  if (!label) return "本机就绪";
  return label
    .replace(/^claude-/i, "Claude ")
    .replace(/^gpt-/i, "GPT-")
    .replace(/-(\d+)-(\d+)$/, " $1.$2");
}

function SpaceAvatarTile({ active }: { readonly active: boolean }) {
  return (
    <span
      className={`size-6 rounded-sm inline-flex items-center justify-center shrink-0 ${
        active ? "bg-accent-soft text-accent" : "bg-recessed text-ink-secondary"
      }`}
    >
      <Icon name={active ? "folderOpen" : "folder"} size="sm" />
    </span>
  );
}

function isWikiNote(note: NoteDocument): boolean {
  return Boolean(
    note.tags?.includes("wiki") || note.pageKind === "wiki" || note.spaceId === "personal",
  );
}

export function AppSidebar({
  spaces,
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
  theme = "light",
  collapsedDesktop,
  mobileOpen,
  onMobileOpenChange,
  onToggleDesktopCollapse,
  onToggleTheme,
  onSelectDestination,
  onSelectSpace,
  onCreateSpace,
  onCreateNote,
  onOpenNote,
  onOpenCanvas,
  onOpenSearch,
  onOpenSettings,
}: AppSidebarProps) {
  const [spacesExpanded, setSpacesExpanded] = useState(true);
  const [expandedSpaceIds, setExpandedSpaceIds] = useState<Record<string, boolean>>(() => {
    const init: Record<string, boolean> = { personal: false };
    if (activeSpace) init[activeSpace.id] = true;
    return init;
  });
  const [creatingSpace, setCreatingSpace] = useState(false);
  const [newSpaceName, setNewSpaceName] = useState("");
  const [submittingSpace, setSubmittingSpace] = useState(false);

  const todayDayNum = useMemo(() => new Date().getDate(), []);

  const toggleSpaceTree = (spaceId: string) => {
    setExpandedSpaceIds((prev) => ({ ...prev, [spaceId]: !prev[spaceId] }));
  };

  const handleCreateSpace = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newSpaceName.trim();
    if (!trimmed) return;
    setSubmittingSpace(true);
    try {
      await onCreateSpace(trimmed);
      setNewSpaceName("");
      setCreatingSpace(false);
      onMobileOpenChange(false);
    } finally {
      setSubmittingSpace(false);
    }
  };

  const wikiNotes = useMemo(() => allNotes.filter(isWikiNote), [allNotes]);
  // Derive pinned items strictly from persisted `pinned` tags — zero synthetic slicing.
  const pinnedNotes = useMemo(
    () => allNotes.filter((n) => n.tags?.includes("pinned")),
    [allNotes],
  );
  const isDark = theme === "dark";

  const isChatActive = destination === "chat" && !activeNoteId && !activeCanvasId;
  const isTodayActive = destination === "today" && !activeNoteId && !activeCanvasId;
  const isBotsActive = destination === "bots" && !activeNoteId && !activeCanvasId;
  const isKnowledgeActive = destination === "knowledge" && !activeNoteId && !activeCanvasId;

  const desktopExpandedRail = (
    <div className="h-full w-full flex flex-col bg-surface select-none">
      {/* Craft macOS 26 Header: Brand Mark + Quick New Note & Collapse Toggle */}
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

      {/* Tactile Full-Width Search & Command Trigger */}
      <div className="px-3 pb-3 shrink-0">
        <button
          type="button"
          aria-label="全局搜索"
          onClick={onOpenSearch}
          className="w-full h-8 px-3 rounded-control bg-recessed hover:bg-surface-hover flex items-center justify-between gap-2 text-caption text-ink-muted hover:text-ink transition-colors cursor-pointer"
        >
          <span className="inline-flex items-center gap-2 min-w-0">
            <Icon name="search" size="sm" className="shrink-0" />
            <span className="truncate">搜索或指令…</span>
          </span>
          <span className="text-micro text-ink-muted shrink-0">⌘K</span>
        </button>
      </div>

      {/* Zone 1: Primary OS Destinations */}
      <nav aria-label="主导航" className="px-3 pb-3 space-y-1 shrink-0">
        <button
          type="button"
          onClick={() => onSelectDestination("chat")}
          className={`w-full h-8 px-2 rounded-sm flex items-center justify-between gap-2 text-caption transition-colors cursor-pointer ${
            isChatActive
              ? "bg-recessed text-ink font-semibold"
              : "text-ink-secondary hover:bg-surface-hover hover:text-ink"
          }`}
        >
          <span className="flex items-center gap-2 min-w-0">
            <span className="size-6 inline-flex items-center justify-center shrink-0">
              <SilanLogo variant="cobalt" size={18} decorative />
            </span>
            <span className="truncate">Silan 对话</span>
          </span>
          {silanStatus === "running" ? (
            <span className="flex items-center gap-1 h-3 shrink-0" aria-hidden="true">
              <span className="silan-wave-bar" />
              <span className="silan-wave-bar" />
              <span className="silan-wave-bar" />
            </span>
          ) : silanStatus === "waiting" ? (
            <Badge tone="confirm" size="xs" dot>
              待确认
            </Badge>
          ) : null}
        </button>

        <button
          type="button"
          onClick={() => onSelectDestination("today")}
          className={`w-full h-8 px-2 rounded-sm flex items-center justify-between gap-2 text-caption transition-colors cursor-pointer ${
            isTodayActive
              ? "bg-recessed text-ink font-semibold"
              : "text-ink-secondary hover:bg-surface-hover hover:text-ink"
          }`}
        >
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
          {pendingCount > 0 ? (
            <Badge tone="accent" size="xs" className="tabular-nums">
              {pendingCount}
            </Badge>
          ) : null}
        </button>

        <button
          type="button"
          onClick={() => onSelectDestination("bots")}
          className={`w-full h-8 px-2 rounded-sm flex items-center justify-between gap-2 text-caption transition-colors cursor-pointer ${
            isBotsActive
              ? "bg-recessed text-ink font-semibold"
              : "text-ink-secondary hover:bg-surface-hover hover:text-ink"
          }`}
        >
          <span className="flex items-center gap-2 min-w-0">
            <span className="size-6 inline-flex items-center justify-center shrink-0">
              <Icon name="bot" size="md" className={isBotsActive ? "text-accent" : "opacity-80"} />
            </span>
            <span className="truncate">Bot</span>
          </span>
          {botCount > 0 ? (
            <Badge tone="neutral" size="xs" className="tabular-nums">
              {botCount}
            </Badge>
          ) : null}
        </button>
      </nav>

      {/* Scrollable Middle: Pinned Quick-Return + Expandable Spaces */}
      <div className="flex-1 min-h-0 overflow-y-auto px-3 pb-3 space-y-4">
        {/* Zone 2: Persisted Pinned Artifacts (Only Rendered When Real `pinned` Tags Exist) */}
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

        {/* Zone 3: Expandable Spaces Tree (Built-In Knowledge Base + Dynamic Project Spaces) */}
        <div className="pt-3 border-t border-hairline">
          <CollapsibleSection
            open={spacesExpanded}
            onOpenChange={setSpacesExpanded}
            triggerClassName="w-full px-2 py-1 flex items-center justify-between text-micro font-semibold text-ink-muted hover:text-ink transition-colors"
            trigger={
              <>
                <span className="inline-flex items-center gap-1">
                  <Icon name={spacesExpanded ? "chevronDown" : "chevronRight"} size="sm" />
                  <span>空间</span>
                </span>
                <span
                  role="button"
                  tabIndex={0}
                  aria-label="新建空间"
                  onClick={(e) => {
                    e.stopPropagation();
                    setSpacesExpanded(true);
                    setCreatingSpace((v) => !v);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      e.stopPropagation();
                      setSpacesExpanded(true);
                      setCreatingSpace((v) => !v);
                    }
                  }}
                  className="size-6 rounded-sm inline-flex items-center justify-center text-ink-muted hover:text-ink hover:bg-surface-hover"
                >
                  <Icon name="plus" size="sm" />
                </span>
              </>
            }
            panelClassName="pt-1 space-y-1"
          >
            {creatingSpace ? (
              <form onSubmit={(e) => void handleCreateSpace(e)} className="px-1 pb-2 flex items-center gap-2">
                <div className="flex-1 min-w-0">
                  <Input
                    size="sm"
                    aria-label="新空间名称"
                    value={newSpaceName}
                    onValueChange={setNewSpaceName}
                    placeholder="新空间名称…"
                    autoFocus
                  />
                </div>
                <Button type="submit" variant="primary" size="xs" disabled={submittingSpace}>
                  建
                </Button>
              </form>
            ) : null}

            {/* Built-In Personal Knowledge Space */}
            <div className="space-y-1">
              <div
                className={`group flex items-center h-8 rounded-sm transition-colors ${
                  isKnowledgeActive
                    ? "bg-recessed text-ink font-semibold"
                    : "text-ink-secondary hover:bg-surface-hover hover:text-ink"
                }`}
              >
                <button
                  type="button"
                  aria-label="展开或收起知识库"
                  onClick={() => toggleSpaceTree("personal")}
                  className="size-6 inline-flex items-center justify-center text-ink-muted hover:text-ink shrink-0 cursor-pointer"
                >
                  <Icon name={expandedSpaceIds.personal ? "chevronDown" : "chevronRight"} size="sm" />
                </button>
                <button
                  type="button"
                  onClick={() => onSelectDestination("knowledge")}
                  className="flex-1 min-w-0 h-8 pr-2 flex items-center justify-between gap-2 text-left text-caption cursor-pointer"
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <span className="size-6 rounded-sm bg-accent-soft text-accent inline-flex items-center justify-center shrink-0">
                      <Icon name="bookMarked" size="sm" />
                    </span>
                    <span className="truncate">知识库</span>
                  </span>
                  {wikiNotes.length > 0 ? (
                    <Badge tone="neutral" size="xs" className="tabular-nums">
                      {wikiNotes.length}
                    </Badge>
                  ) : null}
                </button>
              </div>

              {expandedSpaceIds.personal ? (
                <div className="ml-3 pl-3 border-l border-hairline space-y-1">
                  {wikiNotes.slice(0, 5).map((note) => (
                    <button
                      key={note.id}
                      type="button"
                      onClick={() => onOpenNote(note.id)}
                      className={`w-full h-8 px-2 rounded-sm flex items-center gap-2 text-left text-caption transition-colors cursor-pointer ${
                        activeNoteId === note.id
                          ? "bg-recessed text-ink font-medium"
                          : "text-ink-muted hover:bg-surface-hover hover:text-ink"
                      }`}
                    >
                      <Icon name="bookOpen" size="sm" className="shrink-0 opacity-75" />
                      <span className="truncate">{note.title || "未命名词条"}</span>
                    </button>
                  ))}
                </div>
              ) : null}
            </div>

            {/* Project Spaces with Semantic Folder Tile & Hover Quick-Add */}
            {spaces.map((space) => {
              const isActiveSpace =
                destination === "space" && activeSpace?.id === space.id && !activeNoteId && !activeCanvasId;
              const isExpanded = Boolean(expandedSpaceIds[space.id]);
              const sNotes = allNotes.filter((n) => n.spaceId === space.id);
              const sCanvases = allCanvases.filter((c) => c.spaceId === space.id);
              const artifactCount = sNotes.length + sCanvases.length;

              return (
                <div key={space.id} className="space-y-1">
                  <div
                    className={`group flex items-center h-8 rounded-sm transition-colors ${
                      isActiveSpace
                        ? "bg-recessed text-ink font-semibold"
                        : "text-ink-secondary hover:bg-surface-hover hover:text-ink"
                    }`}
                  >
                    <button
                      type="button"
                      aria-label={`展开或收起 ${space.name}`}
                      onClick={() => toggleSpaceTree(space.id)}
                      className="size-6 inline-flex items-center justify-center text-ink-muted hover:text-ink shrink-0 cursor-pointer"
                    >
                      <Icon name={isExpanded ? "chevronDown" : "chevronRight"} size="sm" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onSelectSpace(space.id);
                        setExpandedSpaceIds((prev) => ({ ...prev, [space.id]: true }));
                      }}
                      className="flex-1 min-w-0 h-8 pr-1 flex items-center gap-2 text-left text-caption cursor-pointer"
                    >
                      <SpaceAvatarTile active={isActiveSpace || isExpanded} />
                      <span className="truncate flex-1">{space.name}</span>
                    </button>
                    <div className="pr-2 shrink-0 flex items-center">
                      {onCreateNote ? (
                        <Tooltip content={`在「${space.name}」新建笔记`} side="right">
                          <button
                            type="button"
                            aria-label={`在 ${space.name} 新建笔记`}
                            onClick={(e) => {
                              e.stopPropagation();
                              onCreateNote(space.id);
                            }}
                            className="hidden group-hover:inline-flex size-6 rounded-sm items-center justify-center text-ink-muted hover:text-ink hover:bg-surface-active cursor-pointer"
                          >
                            <Icon name="plus" size="sm" />
                          </button>
                        </Tooltip>
                      ) : null}
                      <span
                        className={`text-micro text-ink-muted tabular-nums ${
                          onCreateNote ? "group-hover:hidden" : ""
                        }`}
                      >
                        {artifactCount}
                      </span>
                    </div>
                  </div>

                  {isExpanded ? (
                    <div className="ml-3 pl-3 border-l border-hairline space-y-1">
                      {sNotes.slice(0, 8).map((note) => (
                        <button
                          key={note.id}
                          type="button"
                          onClick={() => onOpenNote(note.id)}
                          className={`w-full h-8 px-2 rounded-sm flex items-center gap-2 text-left text-caption transition-colors cursor-pointer ${
                            activeNoteId === note.id
                              ? "bg-recessed text-ink font-medium"
                              : "text-ink-muted hover:bg-surface-hover hover:text-ink"
                          }`}
                        >
                          <Icon
                            name={isWikiNote(note) ? "bookOpen" : "fileText"}
                            size="sm"
                            className="shrink-0 opacity-75"
                          />
                          <span className="truncate">{note.title || "未命名笔记"}</span>
                        </button>
                      ))}
                      {sCanvases.slice(0, 6).map((canvas) => (
                        <button
                          key={canvas.id}
                          type="button"
                          onClick={() => onOpenCanvas(canvas.id)}
                          className={`w-full h-8 px-2 rounded-sm flex items-center gap-2 text-left text-caption transition-colors cursor-pointer ${
                            activeCanvasId === canvas.id
                              ? "bg-recessed text-ink font-medium"
                              : "text-ink-muted hover:bg-surface-hover hover:text-ink"
                          }`}
                        >
                          <Icon name="layers" size="sm" className="shrink-0 opacity-75" />
                          <span className="truncate">{canvas.title || "未命名画布"}</span>
                        </button>
                      ))}
                      {artifactCount === 0 ? (
                        <div className="px-2 py-1 text-micro text-ink-muted">空空间</div>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </CollapsibleSection>
        </div>
      </div>

      {/* Zone 4: Craft × Agentic OS Bottom Utility Bar */}
      <div className="px-3 py-2 border-t border-hairline flex items-center justify-between gap-2 shrink-0">
        <Tooltip content="查看本机运行时与模型配置" side="top">
          <button
            type="button"
            onClick={onOpenSettings}
            className="h-8 px-2 rounded-sm hover:bg-surface-hover flex items-center gap-2 min-w-0 text-micro text-ink-muted hover:text-ink transition-colors cursor-pointer"
          >
            <span className="size-2 rounded-pill bg-success-dot shrink-0" aria-hidden="true" />
            <span className="truncate">{formatShortModel(modelLabel)}</span>
          </button>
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

  /* Compact Collapsed Floating Icon Dock (48px — Zero Overlap With Page Headers!) */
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
            className={`size-8 rounded-sm inline-flex items-center justify-center transition-colors cursor-pointer ${
              isChatActive ? "bg-recessed" : "hover:bg-surface-hover"
            }`}
          >
            <SilanLogo variant="cobalt" size={18} decorative />
          </button>
        </Tooltip>
        <Tooltip content="今天" side="right">
          <button
            type="button"
            aria-label="今天"
            onClick={() => onSelectDestination("today")}
            className={`relative size-8 rounded-sm inline-flex items-center justify-center transition-colors cursor-pointer ${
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
            {pendingCount > 0 ? (
              <span aria-hidden="true" className="absolute top-1 right-1 size-2 rounded-pill bg-accent" />
            ) : null}
          </button>
        </Tooltip>
        <Tooltip content="Bot" side="right">
          <button
            type="button"
            aria-label="Bot"
            onClick={() => onSelectDestination("bots")}
            className={`size-8 rounded-sm inline-flex items-center justify-center transition-colors cursor-pointer ${
              isBotsActive ? "bg-recessed text-accent" : "text-ink-secondary hover:bg-surface-hover hover:text-ink"
            }`}
          >
            <Icon name="bot" size="md" />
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

  const mobileSheetBody = (
    <div className="w-full flex flex-col bg-surface select-none pb-[max(16px,env(safe-area-inset-bottom))]">
      {/* Mobile Bottom Sheet Header: Search + Settings */}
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
          <span className="truncate">搜索文档、画布或指令…</span>
        </button>
        <button
          type="button"
          aria-label="设置"
          onClick={() => {
            onOpenSettings();
            onMobileOpenChange(false);
          }}
          className="size-10 rounded-pill bg-recessed text-ink-secondary hover:text-ink inline-flex items-center justify-center shrink-0 transition-colors cursor-pointer"
        >
          <Icon name="settings" size="md" />
        </button>
      </div>

      {/* Expandable Spaces & Built-in Knowledge Space */}
      <div className="flex-1 min-h-0 overflow-y-auto px-4 pb-2 space-y-3">
        <div className="flex items-center justify-between">
          <span className="text-micro font-semibold text-ink-muted">切换空间</span>
          <button
            type="button"
            onClick={() => setCreatingSpace((v) => !v)}
            className="inline-flex items-center gap-1 h-8 px-3 rounded-pill bg-recessed text-micro font-medium text-ink-secondary hover:text-ink transition-colors cursor-pointer"
          >
            <Icon name="plus" size="sm" />
            <span>新建空间</span>
          </button>
        </div>

        {creatingSpace ? (
          <form onSubmit={(e) => void handleCreateSpace(e)} className="flex items-center gap-2">
            <div className="flex-1 min-w-0">
              <Input
                aria-label="输入新空间名称"
                value={newSpaceName}
                onValueChange={setNewSpaceName}
                placeholder="输入新空间名称…"
                autoFocus
              />
            </div>
            <Button type="submit" variant="primary" size="md" disabled={submittingSpace}>
              创建
            </Button>
          </form>
        ) : null}

        <div className="space-y-1">
          {/* Pinned Knowledge Space */}
          <button
            type="button"
            onClick={() => {
              onSelectDestination("knowledge");
              onMobileOpenChange(false);
            }}
            className={`w-full min-h-12 px-4 rounded-control flex items-center justify-between gap-3 text-left transition-colors cursor-pointer ${
              isKnowledgeActive
                ? "bg-accent-soft text-accent-text font-semibold"
                : "bg-recessed/70 text-ink hover:bg-surface-hover"
            }`}
          >
            <span className="flex items-center gap-3 min-w-0">
              <Icon name="bookMarked" size="md" className="text-accent shrink-0" />
              <span className="text-body truncate">知识库</span>
            </span>
            <Badge tone="neutral" size="xs" className="tabular-nums">
              {wikiNotes.length} 词条
            </Badge>
          </button>

          {/* Project Spaces with Quick Artifact Tree */}
          {spaces.map((space) => {
            const isActiveSpace =
              destination === "space" && activeSpace?.id === space.id && !activeNoteId && !activeCanvasId;
            const isExpanded = Boolean(expandedSpaceIds[space.id]);
            const sNotes = allNotes.filter((n) => n.spaceId === space.id);
            const sCanvases = allCanvases.filter((c) => c.spaceId === space.id);
            const artifactCount = sNotes.length + sCanvases.length;

            return (
              <div key={space.id} className="space-y-1">
                <div
                  className={`flex items-center rounded-control transition-colors ${
                    isActiveSpace
                      ? "bg-accent-soft text-accent-text font-semibold"
                      : "text-ink hover:bg-surface-hover"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      onSelectSpace(space.id);
                      setExpandedSpaceIds((prev) => ({ ...prev, [space.id]: true }));
                      onMobileOpenChange(false);
                    }}
                    className="flex-1 min-w-0 min-h-12 pl-4 pr-2 flex items-center gap-3 text-left cursor-pointer"
                  >
                    <SpaceAvatarTile active={isActiveSpace} />
                    <span className="text-body truncate flex-1">{space.name}</span>
                    {isActiveSpace ? (
                      <Icon name="check" size="md" strokeWidth={2} className="text-accent shrink-0" />
                    ) : artifactCount > 0 ? (
                      <Badge tone="neutral" size="xs" className="tabular-nums">
                        {artifactCount}
                      </Badge>
                    ) : null}
                  </button>
                  {artifactCount > 0 ? (
                    <button
                      type="button"
                      aria-label={`展开或收起 ${space.name}`}
                      onClick={() => toggleSpaceTree(space.id)}
                      className="size-11 inline-flex items-center justify-center text-ink-muted hover:text-ink shrink-0 cursor-pointer"
                    >
                      <Icon name={isExpanded ? "chevronDown" : "chevronRight"} size="md" />
                    </button>
                  ) : null}
                </div>

                {isExpanded && artifactCount > 0 ? (
                  <div className="pl-8 pr-2 pb-1 space-y-1">
                    {sNotes.slice(0, 6).map((note) => (
                      <button
                        key={note.id}
                        type="button"
                        onClick={() => {
                          onOpenNote(note.id);
                          onMobileOpenChange(false);
                        }}
                        className={`w-full min-h-10 px-3 rounded-sm flex items-center gap-2 text-left text-caption transition-colors cursor-pointer ${
                          activeNoteId === note.id
                            ? "bg-recessed text-ink font-medium"
                            : "text-ink-secondary hover:bg-surface-hover hover:text-ink"
                        }`}
                      >
                        <Icon
                          name={isWikiNote(note) ? "bookOpen" : "fileText"}
                          size="sm"
                          className="shrink-0 opacity-70"
                        />
                        <span className="truncate">{note.title || "未命名笔记"}</span>
                      </button>
                    ))}
                    {sCanvases.slice(0, 4).map((canvas) => (
                      <button
                        key={canvas.id}
                        type="button"
                        onClick={() => {
                          onOpenCanvas(canvas.id);
                          onMobileOpenChange(false);
                        }}
                        className={`w-full min-h-10 px-3 rounded-sm flex items-center gap-2 text-left text-caption transition-colors cursor-pointer ${
                          activeCanvasId === canvas.id
                            ? "bg-recessed text-ink font-medium"
                            : "text-ink-secondary hover:bg-surface-hover hover:text-ink"
                        }`}
                      >
                        <Icon name="layers" size="sm" className="shrink-0 opacity-70" />
                        <span className="truncate">{canvas.title || "未命名画布"}</span>
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            );
          })}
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
        popupClassName="w-full max-w-[560px] max-h-[80%] rounded-t-card bg-surface outline-none flex flex-col overflow-hidden"
      >
        {mobileSheetBody}
      </Drawer>
    </>
  );
}
