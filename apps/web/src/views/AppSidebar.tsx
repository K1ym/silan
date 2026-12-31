import { useMemo, useState } from "react";
import type {
  CanvasDocument,
  NoteDocument,
  Space,
  WorkspaceConversationSummary,
} from "@silan/contracts";
import { BotAvatar } from "@silan/ui/ai";
import { SilanLogo } from "@silan/ui/brand";
import { Badge, Icon, Tooltip } from "@silan/ui/components";
import type { SilanLiveStatus } from "@silan/ui/foundation";
import type { BotItem } from "../transport/api.ts";
import { CollapsedFloatingSidebar } from "./CollapsedFloatingSidebar.tsx";
import { MobileSidebarSheet } from "./MobileSidebarSheet.tsx";
import type { ThemeChoice } from "./SettingsDialogView.tsx";
import { SidebarSpacesSection } from "./SidebarSpacesSection.tsx";
import { UserAvatarProfileMenu } from "./UserAvatarProfileMenu.tsx";

export type PrimaryDestination =
  | "chat"
  | "today"
  | "artifacts"
  | "knowledge"
  | "bots"
  | "shared-spaces"
  | "space";

const SHOW_BOTS_STORAGE_KEY = "silan.sidebar.showBots.v1";
const PINNED_BOT_IDS_KEY = "silan.sidebar.pinnedBots.v1";
const PINNED_CANVAS_IDS_KEY = "silan.sidebar.pinnedCanvases.v1";

function loadStoredBoolean(key: string, fallback: boolean): boolean {
  try {
    const raw = localStorage.getItem(key);
    if (raw === "true") return true;
    if (raw === "false") return false;
  } catch {
    // Ignore storage errors
  }
  return fallback;
}

function loadStoredIdSet(key: string): Set<string> {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed)) {
      return new Set(parsed.filter((x): x is string => typeof x === "string" && x.length > 0));
    }
  } catch {
    // Ignore storage errors
  }
  return new Set();
}

function saveStoredIdSet(key: string, ids: ReadonlySet<string>): void {
  try {
    localStorage.setItem(key, JSON.stringify([...ids]));
  } catch {
    // Ignore storage errors
  }
}

export interface AppSidebarProps {
  readonly spaces: readonly Space[];
  readonly archivedSpaces?: readonly Space[];
  readonly activeSpace: Space | null;
  readonly destination: PrimaryDestination;
  readonly allNotes: readonly NoteDocument[];
  readonly allCanvases: readonly CanvasDocument[];
  readonly activeNoteId: string | null;
  readonly activeCanvasId: string | null;
  readonly bots?: readonly BotItem[];
  readonly botCount: number;
  readonly pendingCount: number;
  readonly silanStatus?: SilanLiveStatus;
  readonly conversations?: readonly WorkspaceConversationSummary[];
  readonly activeConversationId?: string;
  readonly onStartNewConversation?: () => void;
  readonly onSelectConversation?: (conversationId: string) => void;
  readonly onDeleteConversation?: (conversationId: string) => void;
  readonly onSummonBot?: (bot: BotItem) => void;
  readonly principalName?: string | null;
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
  readonly onOpenQuickCapture?: () => void;
  readonly onOpenNote: (noteId: string) => void;
  readonly onOpenCanvas: (canvasId: string) => void;
  readonly onViewAllSpaceArtifacts?: (spaceId: string) => void;
  readonly onOpenSearch: () => void;
  readonly onOpenSettings: () => void;
  readonly onOpenFeedback?: () => void;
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
  bots = [],
  botCount,
  pendingCount,
  silanStatus = "idle",
  conversations = [],
  activeConversationId,
  onStartNewConversation,
  onSelectConversation,
  onDeleteConversation,
  onSummonBot,
  principalName,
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
  onOpenQuickCapture,
  onOpenNote,
  onOpenCanvas,
  onViewAllSpaceArtifacts,
  onOpenSearch,
  onOpenSettings,
  onOpenFeedback = () => {},
  connectedDeviceLabel,
  onSwitchDevice,
}: AppSidebarProps) {
  const [chatHistoryOpen, setChatHistoryOpen] = useState(false);
  const [showBotsInSidebar, setShowBotsInSidebar] = useState(() =>
    loadStoredBoolean(SHOW_BOTS_STORAGE_KEY, true),
  );
  const [pinnedBotIds, setPinnedBotIds] = useState<Set<string>>(() =>
    loadStoredIdSet(PINNED_BOT_IDS_KEY),
  );
  const [pinnedCanvasIds, setPinnedCanvasIds] = useState<Set<string>>(() =>
    loadStoredIdSet(PINNED_CANVAS_IDS_KEY),
  );

  const todayDayNum = useMemo(() => new Date().getDate(), []);
  const wikiCount = useMemo(() => allNotes.filter(isWikiNote).length, [allNotes]);
  const totalArtifacts = allNotes.length + allCanvases.length;
  const pinnedNotes = useMemo(
    () => allNotes.filter((n) => n.tags?.includes("pinned")),
    [allNotes],
  );
  const pinnedBots = useMemo(
    () => bots.filter((b) => pinnedBotIds.has(b.id)),
    [bots, pinnedBotIds],
  );
  const pinnedCanvases = useMemo(
    () => allCanvases.filter((c) => pinnedCanvasIds.has(c.id) || c.tags?.includes("pinned")),
    [allCanvases, pinnedCanvasIds],
  );

  const isDark = theme === "dark";
  const inStudio = Boolean(activeNoteId || activeCanvasId);

  const isChatActive = destination === "chat" && !inStudio;
  const isBotsActive = destination === "bots" && !inStudio;
  const isTodayActive = destination === "today" && !inStudio;
  const isArtifactsActive = destination === "artifacts" && !inStudio;
  const isKnowledgeActive = destination === "knowledge" && !inStudio;
  const isSharedActive = destination === "shared-spaces" && !inStudio;

  const modelStatusLabel = modelConfigured ? formatShortModel(modelLabel) : "未配置模型";

  const toggleShowBots = () => {
    setShowBotsInSidebar((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(SHOW_BOTS_STORAGE_KEY, String(next));
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  };

  const togglePinBot = (botId: string) => {
    setPinnedBotIds((prev) => {
      const next = new Set(prev);
      if (next.has(botId)) next.delete(botId);
      else next.add(botId);
      saveStoredIdSet(PINNED_BOT_IDS_KEY, next);
      return next;
    });
  };

  const togglePinCanvas = (canvasId: string) => {
    setPinnedCanvasIds((prev) => {
      const next = new Set(prev);
      if (next.has(canvasId)) next.delete(canvasId);
      else next.add(canvasId);
      saveStoredIdSet(PINNED_CANVAS_IDS_KEY, next);
      return next;
    });
  };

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

  const hasPinnedSection =
    pinnedBots.length > 0 || pinnedNotes.length > 0 || pinnedCanvases.length > 0;

  const desktopExpandedRail = (
    <div className="h-full w-full flex flex-col bg-surface select-none">
      {/* Header: Brand Mark + Lightweight Quick Capture, New Note & Collapse Toggle */}
      <div className="px-4 pt-4 pb-2 flex items-center justify-between gap-2 shrink-0">
        <button
          type="button"
          onClick={() => onSelectDestination("chat")}
          className="flex items-center gap-2 rounded-sm hover:opacity-85 transition-opacity cursor-pointer"
        >
          <SilanLogo variant="cobalt" size={20} decorative className="shrink-0" />
          <span className="text-heading font-semibold text-ink tracking-tight">Silan</span>
        </button>

        <div className="flex items-center gap-0.5 shrink-0">
          {onOpenQuickCapture ? (
            <Tooltip content="快速录入" side="bottom">
              <button
                type="button"
                aria-label="快速录入"
                onClick={onOpenQuickCapture}
                className="size-8 rounded-sm text-ink-muted hover:text-ink hover:bg-surface-hover inline-flex items-center justify-center transition-colors cursor-pointer"
              >
                <Icon name="sparkles" size="sm" />
              </button>
            </Tooltip>
          ) : null}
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

      {/* Zone 1: Primary OS Destinations (思岚对话 -> 协作 -> 今天 -> 成果 -> 知识库 -> 共享空间) */}
      <nav aria-label="主导航" className="px-3 pb-3 space-y-1 shrink-0">
        {/* 1. 思岚对话 with Inline + New Chat & Chevron History Dropdown */}
        <div className="space-y-1">
          <div
            className={`group/chat w-full h-8 px-2 rounded-sm flex items-center justify-between gap-1 text-caption transition-colors ${
              isChatActive
                ? "bg-recessed text-ink font-semibold"
                : "text-ink-secondary hover:bg-surface-hover hover:text-ink"
            }`}
          >
            <button
              type="button"
              onClick={() => onSelectDestination("chat")}
              className="flex-1 min-w-0 h-full flex items-center gap-2 text-left cursor-pointer"
            >
              <span className="size-6 inline-flex items-center justify-center shrink-0">
                <SilanLogo variant="cobalt" size={18} decorative />
              </span>
              <span className="truncate">思岚对话</span>
            </button>

            <div className="flex items-center gap-0.5 shrink-0">
              {renderChatTrailing()}
              {onStartNewConversation ? (
                <Tooltip content="新建对话" side="bottom">
                  <button
                    type="button"
                    aria-label="新建对话"
                    onClick={(e) => {
                      e.stopPropagation();
                      onStartNewConversation();
                      onSelectDestination("chat");
                    }}
                    className="size-6 rounded-sm text-ink-muted hover:text-ink hover:bg-surface-active inline-flex items-center justify-center transition-colors cursor-pointer"
                  >
                    <Icon name="plus" size="sm" />
                  </button>
                </Tooltip>
              ) : null}
              <Tooltip content={chatHistoryOpen ? "收起对话记录" : "展开近期对话"} side="bottom">
                <button
                  type="button"
                  aria-label="展开或收起近期对话"
                  onClick={(e) => {
                    e.stopPropagation();
                    setChatHistoryOpen((v) => !v);
                  }}
                  className="size-6 rounded-sm text-ink-muted hover:text-ink hover:bg-surface-active inline-flex items-center justify-center transition-colors cursor-pointer"
                >
                  <Icon name={chatHistoryOpen ? "chevronUp" : "chevronDown"} size="sm" />
                </button>
              </Tooltip>
            </div>
          </div>

          {chatHistoryOpen ? (
            <div
              aria-label="近期对话列表"
              className="ml-3 pl-3 border-l border-hairline space-y-0.5 max-h-48 overflow-y-auto"
            >
              {conversations.length === 0 ? (
                <div className="px-2 py-1.5 text-micro text-ink-muted">暂无历史对话</div>
              ) : (
                conversations.slice(0, 12).map((conv) => {
                  const isCurrent = conv.conversationId === activeConversationId;
                  const titleText = conv.preview.trim() || "新对话";
                  return (
                    <div
                      key={conv.conversationId}
                      className={`group/conv h-7 px-2 rounded-sm flex items-center justify-between gap-1 text-micro transition-colors ${
                        isCurrent
                          ? "bg-accent-soft text-accent-text font-medium"
                          : "text-ink-muted hover:bg-surface-hover hover:text-ink"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          onSelectConversation?.(conv.conversationId);
                          onSelectDestination("chat");
                        }}
                        className="flex-1 min-w-0 text-left truncate cursor-pointer"
                      >
                        {titleText}
                      </button>
                      {onDeleteConversation ? (
                        <button
                          type="button"
                          aria-label={`删除对话 ${titleText}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            onDeleteConversation(conv.conversationId);
                          }}
                          className="hidden group-hover/conv:inline-flex size-5 rounded-sm items-center justify-center text-ink-muted hover:text-danger cursor-pointer shrink-0"
                        >
                          <Icon name="trash" size="sm" />
                        </button>
                      ) : null}
                    </div>
                  );
                })
              )}
            </div>
          ) : null}
        </div>

        {/* 2. 协作 (Bots) — Reordered directly below 思岚对话 and above 今天, with sidebar visibility & pinning */}
        <div className="space-y-1">
          <div
            className={`group/bots w-full h-8 px-2 rounded-sm flex items-center justify-between gap-1 text-caption transition-colors ${
              isBotsActive
                ? "bg-recessed text-ink font-semibold"
                : "text-ink-secondary hover:bg-surface-hover hover:text-ink"
            }`}
          >
            <button
              type="button"
              onClick={() => onSelectDestination("bots")}
              className="flex-1 min-w-0 h-full flex items-center gap-2 text-left cursor-pointer"
            >
              <span className="size-6 inline-flex items-center justify-center shrink-0">
                <Icon name="bot" size="md" className={isBotsActive ? "text-accent" : "opacity-80"} />
              </span>
              <span className="truncate">协作</span>
            </button>

            <div className="flex items-center gap-1 shrink-0">
              {botCount > 0 ? (
                <Badge tone="neutral" size="xs" className="tabular-nums">
                  {botCount}
                </Badge>
              ) : null}
              {bots.length > 0 ? (
                <Tooltip
                  content={showBotsInSidebar ? "在侧栏隐藏协作者列表" : "在侧栏显示已创建的协作者"}
                  side="bottom"
                >
                  <button
                    type="button"
                    aria-label={showBotsInSidebar ? "隐藏侧栏协作者列表" : "显示侧栏协作者列表"}
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleShowBots();
                    }}
                    className="size-6 rounded-sm text-ink-muted hover:text-ink hover:bg-surface-active inline-flex items-center justify-center transition-colors cursor-pointer"
                  >
                    <Icon name={showBotsInSidebar ? "eye" : "eyeOff"} size="sm" />
                  </button>
                </Tooltip>
              ) : null}
            </div>
          </div>

          {showBotsInSidebar && bots.length > 0 ? (
            <div
              aria-label="侧栏协作者快捷列表"
              className="ml-3 pl-3 border-l border-hairline space-y-0.5"
            >
              {bots.slice(0, 8).map((bot) => {
                const pinned = pinnedBotIds.has(bot.id);
                return (
                  <div
                    key={bot.id}
                    className="group/botrow h-7 px-2 rounded-sm flex items-center justify-between gap-1 text-caption text-ink-muted hover:bg-surface-hover hover:text-ink transition-colors"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        if (onSummonBot) onSummonBot(bot);
                        else onSelectDestination("bots");
                      }}
                      className="flex-1 min-w-0 flex items-center gap-2 text-left cursor-pointer"
                    >
                      <BotAvatar role="researcher" size={16} status="idle" decorative />
                      <span className="truncate">{bot.name}</span>
                    </button>
                    <button
                      type="button"
                      aria-label={pinned ? `取消置顶协作者 ${bot.name}` : `置顶协作者 ${bot.name}`}
                      title={pinned ? "取消置顶" : "置顶到侧栏"}
                      onClick={(e) => {
                        e.stopPropagation();
                        togglePinBot(bot.id);
                      }}
                      className={`size-5 rounded-sm items-center justify-center cursor-pointer shrink-0 ${
                        pinned
                          ? "inline-flex text-accent"
                          : "hidden group-hover/botrow:inline-flex text-ink-muted hover:text-ink"
                      }`}
                    >
                      <Icon name="pin" size="sm" />
                    </button>
                  </div>
                );
              })}
            </div>
          ) : null}
        </div>

        {/* 3. 今天 */}
        <button
          type="button"
          onClick={() => onSelectDestination("today")}
          className={navBtnClass(isTodayActive)}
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
        </button>

        {/* 4. 成果 */}
        <button
          type="button"
          onClick={() => onSelectDestination("artifacts")}
          className={navBtnClass(isArtifactsActive)}
        >
          <span className="flex items-center gap-2 min-w-0">
            <span className="size-6 inline-flex items-center justify-center shrink-0">
              <Icon
                name="layoutGrid"
                size="md"
                className={isArtifactsActive ? "text-accent" : "opacity-80"}
              />
            </span>
            <span className="truncate">成果</span>
          </span>
          {totalArtifacts > 0 ? (
            <Badge tone="neutral" size="xs" className="tabular-nums">
              {totalArtifacts}
            </Badge>
          ) : null}
        </button>

        {/* 5. 知识库 */}
        <button
          type="button"
          onClick={() => onSelectDestination("knowledge")}
          className={navBtnClass(isKnowledgeActive)}
        >
          <span className="flex items-center gap-2 min-w-0">
            <span className="size-6 inline-flex items-center justify-center shrink-0">
              <Icon
                name="bookMarked"
                size="md"
                className={isKnowledgeActive ? "text-accent" : "opacity-80"}
              />
            </span>
            <span className="truncate">知识库</span>
          </span>
          {wikiCount > 0 ? (
            <Badge tone="neutral" size="xs" className="tabular-nums">
              {wikiCount}
            </Badge>
          ) : null}
        </button>

        {/* 6. 共享空间 */}
        <button
          type="button"
          onClick={() => onSelectDestination("shared-spaces")}
          className={navBtnClass(isSharedActive)}
        >
          <span className="flex items-center gap-2 min-w-0">
            <span className="size-6 inline-flex items-center justify-center shrink-0">
              <Icon
                name="users"
                size="md"
                className={isSharedActive ? "text-accent" : "opacity-80"}
              />
            </span>
            <span className="truncate">共享空间</span>
          </span>
        </button>
      </nav>

      {/* Scrollable Middle: Pinned Quick-Return (Bots, Notes & Canvases) + Expandable Spaces */}
      <div className="flex-1 min-h-0 overflow-y-auto px-3 pb-3 space-y-4">
        {hasPinnedSection ? (
          <section aria-label="置顶" className="pt-3 border-t border-hairline space-y-1">
            <div className="px-2 py-1 text-micro font-semibold text-ink-muted">置顶</div>

            {pinnedBots.map((bot) => (
              <div
                key={`pin_bot_${bot.id}`}
                className="group/pin w-full h-8 px-2 rounded-sm flex items-center justify-between gap-1 text-caption text-ink-secondary hover:bg-surface-hover hover:text-ink transition-colors"
              >
                <button
                  type="button"
                  onClick={() => {
                    if (onSummonBot) onSummonBot(bot);
                    else onSelectDestination("bots");
                  }}
                  className="flex-1 min-w-0 flex items-center gap-2 text-left cursor-pointer"
                >
                  <span className="size-6 rounded-sm bg-recessed inline-flex items-center justify-center shrink-0">
                    <BotAvatar role="researcher" size={16} status="idle" decorative />
                  </span>
                  <span className="truncate">{bot.name}</span>
                </button>
                <button
                  type="button"
                  aria-label={`取消置顶 ${bot.name}`}
                  onClick={() => togglePinBot(bot.id)}
                  className="hidden group-hover/pin:inline-flex size-5 rounded-sm items-center justify-center text-ink-muted hover:text-ink cursor-pointer shrink-0"
                >
                  <Icon name="x" size="sm" />
                </button>
              </div>
            ))}

            {pinnedNotes.map((note) => {
              const active = activeNoteId === note.id;
              return (
                <button
                  key={`pin_note_${note.id}`}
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

            {pinnedCanvases.map((canvas) => {
              const active = activeCanvasId === canvas.id;
              return (
                <div
                  key={`pin_cv_${canvas.id}`}
                  className={`group/pincv w-full h-8 px-2 rounded-sm flex items-center justify-between gap-1 text-caption transition-colors ${
                    active
                      ? "bg-recessed text-ink font-semibold"
                      : "text-ink-secondary hover:bg-surface-hover hover:text-ink"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => onOpenCanvas(canvas.id)}
                    className="flex-1 min-w-0 flex items-center gap-2 text-left cursor-pointer"
                  >
                    <span className="size-6 rounded-sm bg-recessed inline-flex items-center justify-center shrink-0 text-ink-muted">
                      <Icon name="layers" size="sm" />
                    </span>
                    <span className="truncate">{canvas.title || "未命名画布"}</span>
                  </button>
                  {pinnedCanvasIds.has(canvas.id) ? (
                    <button
                      type="button"
                      aria-label={`取消置顶画布 ${canvas.title}`}
                      onClick={() => togglePinCanvas(canvas.id)}
                      className="hidden group-hover/pincv:inline-flex size-5 rounded-sm items-center justify-center text-ink-muted hover:text-ink cursor-pointer shrink-0"
                    >
                      <Icon name="x" size="sm" />
                    </button>
                  ) : null}
                </div>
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
          pinnedCanvasIds={pinnedCanvasIds}
          onTogglePinCanvas={togglePinCanvas}
          onSelectSpace={onSelectSpace}
          onCreateSpace={onCreateSpace}
          onWakeSpace={onWakeSpace}
          onCreateNote={onCreateNote}
          onOpenNote={onOpenNote}
          onOpenCanvas={onOpenCanvas}
          onViewAllSpaceArtifacts={onViewAllSpaceArtifacts}
        />
      </div>

      {/* Zone 4: Connected Device Strip (if hosted) + User Avatar / Feedback / Settings Bar */}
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

      <UserAvatarProfileMenu
        variant="expanded"
        principalName={principalName}
        modelStatusLabel={modelStatusLabel}
        modelConfigured={modelConfigured}
        isDark={isDark}
        onToggleTheme={onToggleTheme}
        onOpenSettings={onOpenSettings}
        onOpenFeedback={onOpenFeedback}
      />
    </div>
  );

  return (
    <>
      {collapsedDesktop ? (
        <CollapsedFloatingSidebar
          destination={destination}
          inStudio={inStudio}
          todayDayNum={todayDayNum}
          pendingCount={pendingCount}
          silanStatus={silanStatus}
          principalName={principalName}
          modelStatusLabel={modelStatusLabel}
          modelConfigured={modelConfigured}
          isDark={isDark}
          onExpandSidebar={() => onToggleDesktopCollapse?.()}
          onSelectDestination={onSelectDestination}
          onOpenQuickCapture={onOpenQuickCapture}
          onOpenSearch={onOpenSearch}
          onToggleTheme={onToggleTheme}
          onOpenSettings={onOpenSettings}
          onOpenFeedback={onOpenFeedback}
        />
      ) : (
        <aside
          aria-label="主侧栏"
          className="hidden lg:flex shrink-0 self-stretch my-3 ml-3 w-[256px] rounded-card bg-surface overflow-hidden"
          style={{ boxShadow: "var(--shadow-paper)" }}
        >
          {desktopExpandedRail}
        </aside>
      )}

      <MobileSidebarSheet
        open={mobileOpen}
        onOpenChange={onMobileOpenChange}
        spaces={spaces}
        archivedSpaces={archivedSpaces}
        activeSpace={activeSpace}
        destination={destination}
        inStudio={inStudio}
        allNotes={allNotes}
        allCanvases={allCanvases}
        activeNoteId={activeNoteId}
        activeCanvasId={activeCanvasId}
        todayDayNum={todayDayNum}
        totalArtifacts={totalArtifacts}
        wikiCount={wikiCount}
        botCount={botCount}
        pendingCount={pendingCount}
        isDark={isDark}
        connectedDeviceLabel={connectedDeviceLabel}
        onSwitchDevice={onSwitchDevice}
        onSelectDestination={onSelectDestination}
        onSelectSpace={onSelectSpace}
        onCreateSpace={onCreateSpace}
        onWakeSpace={onWakeSpace}
        onOpenQuickCapture={onOpenQuickCapture}
        onOpenNote={onOpenNote}
        onOpenCanvas={onOpenCanvas}
        onViewAllSpaceArtifacts={onViewAllSpaceArtifacts}
        onOpenSearch={onOpenSearch}
        onOpenSettings={onOpenSettings}
        onOpenFeedback={onOpenFeedback}
        onToggleTheme={onToggleTheme}
      />
    </>
  );
}
