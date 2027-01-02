import { useEffect, useMemo, useRef, useState } from "react";
import type {
  CanvasDocument,
  NoteDocument,
  Space,
  WorkspaceConversationSummary,
} from "@silan/contracts";
import { BotAvatar } from "@silan/ui/ai";
import { SilanLogo } from "@silan/ui/brand";
import {
  Badge,
  ContextMenu,
  Icon,
  Tooltip,
} from "@silan/ui/components";
import type { SilanLiveStatus } from "@silan/ui/foundation";
import type { BotItem } from "../transport/api.ts";
import type { ArtifactMutationBridge } from "./ArtifactContextMenuHelper.ts";
import { CollapsedFloatingSidebar } from "./CollapsedFloatingSidebar.tsx";
import { MobileSidebarSheet } from "./MobileSidebarSheet.tsx";
import type { ThemeChoice } from "./SettingsDialogView.tsx";
import {
  SidebarPinnedSection,
  SidebarRecentConversationsList,
} from "./SidebarQuickSections.tsx";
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
  readonly botCount?: number;
  readonly pendingCount: number;
  readonly silanStatus?: SilanLiveStatus;
  readonly conversations?: readonly WorkspaceConversationSummary[];
  readonly activeConversationId?: string;
  readonly onStartNewConversation?: () => void;
  readonly onSelectConversation?: (conversationId: string) => void;
  readonly onRenameConversation?: (conversationId: string, nextTitle: string) => void;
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
  readonly onRenameSpace?: (spaceId: string, nextName: string) => Promise<void> | void;
  readonly onArchiveOrForgetSpace?: (spaceId: string) => Promise<void> | void;
  readonly onRequestMountSpaceFolder?: (spaceId: string) => void;
  readonly onRequestInviteSpace?: (spaceId: string) => void;
  readonly onWakeSpace?: (spaceId: string) => Promise<void>;
  readonly onCreateNote?: (spaceId?: string) => void;
  readonly onCreateCanvas?: (spaceId?: string) => void;
  readonly onOpenQuickCapture?: () => void;
  readonly onOpenNote: (noteId: string) => void;
  readonly onOpenCanvas: (canvasId: string) => void;
  readonly onOpenSplitWithSilan?: (kind: "note" | "canvas", id: string, spaceId: string) => void;
  readonly onViewAllSpaceArtifacts?: (spaceId: string) => void;
  readonly onSpacesChanged?: () => void;
  readonly mutationBridge?: ArtifactMutationBridge;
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
    .replace(/^qwen/i, "Qwen")
    .replace(/-(\d+)-(\d+)$/, " $1.$2");
}

function isMacPlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  return /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || "");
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
  pendingCount,
  silanStatus = "idle",
  conversations = [],
  activeConversationId,
  onStartNewConversation,
  onSelectConversation,
  onRenameConversation,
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
  onRenameSpace,
  onArchiveOrForgetSpace,
  onRequestMountSpaceFolder,
  onRequestInviteSpace,
  onWakeSpace,
  onCreateNote,
  onCreateCanvas,
  onOpenQuickCapture,
  onOpenNote,
  onOpenCanvas,
  onOpenSplitWithSilan,
  onViewAllSpaceArtifacts,
  onSpacesChanged,
  mutationBridge,
  onOpenSearch,
  onOpenSettings,
  onOpenFeedback = () => {},
  connectedDeviceLabel,
  onSwitchDevice,
}: AppSidebarProps) {
  const [chatHistoryOpen, setChatHistoryOpen] = useState(() => conversations.length > 0);
  const userToggledChatHistoryRef = useRef(false);

  useEffect(() => {
    if (!userToggledChatHistoryRef.current && conversations.length > 0) {
      setChatHistoryOpen(true);
    }
  }, [conversations.length]);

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
    `w-full h-8 px-2.5 rounded-sm flex items-center justify-between gap-2 text-caption transition-colors cursor-pointer ${
      active
        ? "bg-accent-soft text-accent-text font-medium"
        : "text-ink-secondary hover:bg-surface-hover hover:text-ink"
    }`;

  const navIconClass = (active: boolean) =>
    active ? "text-accent-text shrink-0" : "text-ink-muted shrink-0";

  const renderChatTrailing = () => {
    if (silanStatus === "running") {
      return (
        <span className="flex items-center gap-0.5 h-3 shrink-0" aria-hidden="true">
          <span className="silan-wave-bar" />
          <span className="silan-wave-bar" />
          <span className="silan-wave-bar" />
        </span>
      );
    }
    if (silanStatus === "waiting" || pendingCount > 0) {
      return (
        <Badge tone="confirm" size="xs" dot className="tabular-nums">
          {pendingCount > 0 ? `${pendingCount}` : "待确认"}
        </Badge>
      );
    }
    return null;
  };

  const isMac = isMacPlatform();
  const toggleShortcut = isMac ? "⌘\\" : "Ctrl+\\";
  const searchShortcut = isMac ? "⌘K" : "Ctrl+K";

  const desktopExpandedRail = (
    <div
      onContextMenu={(e) => {
        const target = e.target as HTMLElement | null;
        if (target && !target.closest("input, textarea, [contenteditable='true']")) {
          e.preventDefault();
        }
      }}
      className="h-full w-full flex flex-col bg-surface select-none"
    >
      {/* Top 44px Brand & Drag Region Header */}
      <div
        data-tauri-drag-region=""
        className="h-11 px-3 flex items-center justify-between gap-2 shrink-0"
      >
        <button
          type="button"
          onClick={() => onSelectDestination("chat")}
          className="flex items-center gap-2 rounded-sm hover:opacity-85 transition-opacity cursor-pointer"
        >
          <SilanLogo variant="cobalt" size={18} decorative className="shrink-0" />
          <span className="text-ui font-semibold text-ink tracking-tight">Silan</span>
        </button>

        {onToggleDesktopCollapse ? (
          <Tooltip content="收起侧栏" shortcut={toggleShortcut} side="bottom">
            <button
              type="button"
              aria-label="收起侧栏"
              onClick={onToggleDesktopCollapse}
              className="w-7 h-7 min-w-[28px] min-h-[28px] rounded-sm text-ink-muted hover:text-ink hover:bg-surface-hover inline-flex items-center justify-center transition-colors cursor-pointer"
            >
              <Icon name="panelLeft" size="sm" />
            </button>
          </Tooltip>
        ) : null}
      </div>

      {/* Quiet Tonal Search Trigger (Zero harsh border-b divider, zero boxy bordered kbd) */}
      <div className="px-2.5 pb-2 shrink-0">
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
          <span className="text-micro text-ink-muted shrink-0">{searchShortcut}</span>
        </button>
      </div>

      {/* Zone 1: Primary OS Destinations (Velvet Forget-Me-Not Active Discipline) */}
      <nav aria-label="主导航" className="px-2.5 pb-2 space-y-0.5 shrink-0">
        <div className="space-y-0.5">
          <div
            className={`group/chat w-full h-8 px-2.5 rounded-sm flex items-center justify-between gap-1 text-caption transition-colors ${
              isChatActive
                ? "bg-accent-soft text-accent-text font-medium"
                : "text-ink-secondary hover:bg-surface-hover hover:text-ink"
            }`}
          >
            <button
              type="button"
              onClick={() => onSelectDestination("chat")}
              className="flex-1 min-w-0 h-full flex items-center gap-2 text-left cursor-pointer"
            >
              <span className="w-[22px] h-[22px] inline-flex items-center justify-center shrink-0">
                <BotAvatar
                  role="core"
                  size={17}
                  status={silanStatus === "running" ? "running" : "idle"}
                  decorative
                />
              </span>
              <span className="truncate">对话</span>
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
                    className="opacity-0 group-hover/chat:opacity-100 focus-visible:opacity-100 size-5 rounded-xs text-ink-muted hover:text-ink hover:bg-surface-active inline-flex items-center justify-center transition-opacity cursor-pointer"
                  >
                    <Icon name="plus" size={13} />
                  </button>
                </Tooltip>
              ) : null}
              <Tooltip content={chatHistoryOpen ? "收起对话记录" : "展开近期对话"} side="bottom">
                <button
                  type="button"
                  aria-label="展开或收起近期对话"
                  onClick={(e) => {
                    e.stopPropagation();
                    userToggledChatHistoryRef.current = true;
                    setChatHistoryOpen((v) => !v);
                  }}
                  className={`${
                    chatHistoryOpen
                      ? "opacity-100"
                      : "opacity-0 group-hover/chat:opacity-100 focus-visible:opacity-100"
                  } size-5 rounded-xs text-ink-muted hover:text-ink hover:bg-surface-active inline-flex items-center justify-center transition-opacity cursor-pointer`}
                >
                  <Icon name={chatHistoryOpen ? "chevronUp" : "chevronDown"} size={13} />
                </button>
              </Tooltip>
            </div>
          </div>

          {chatHistoryOpen ? (
            <SidebarRecentConversationsList
              conversations={conversations}
              activeConversationId={activeConversationId}
              onSelectConversation={onSelectConversation}
              onRenameConversation={onRenameConversation}
              onDeleteConversation={onDeleteConversation}
              onOpenChatDestination={() => onSelectDestination("chat")}
            />
          ) : null}
        </div>

        {/* 2. AI 助手 (Bots) */}
        <div className="space-y-0.5">
          <ContextMenu
            items={[
              {
                id: "open-bots",
                label: "打开 AI 助手目录",
                icon: "bot",
                onSelect: () => onSelectDestination("bots"),
              },
              {
                id: "toggle-bots-sidebar",
                label: showBotsInSidebar ? "隐藏侧栏 AI 助手列表" : "显示侧栏 AI 助手列表",
                icon: showBotsInSidebar ? "eyeOff" : "eye",
                checked: showBotsInSidebar,
                separatorBefore: true,
                onSelect: toggleShowBots,
              },
            ]}
          >
            <button
              type="button"
              onClick={() => onSelectDestination("bots")}
              className={navBtnClass(isBotsActive)}
            >
              <span className="flex items-center gap-2 min-w-0">
                <span className="w-[22px] h-[22px] inline-flex items-center justify-center shrink-0">
                  <Icon name="bot" size="md" className={navIconClass(isBotsActive)} />
                </span>
                <span className="truncate">AI 助手</span>
              </span>
            </button>
          </ContextMenu>

          {showBotsInSidebar && bots.length > 0 ? (
            <div
              aria-label="侧栏 AI 助手快捷列表"
              className="ml-3 pl-2.5 border-l border-hairline space-y-0.5"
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
                      className="flex-1 min-w-0 flex items-center gap-1.5 text-left cursor-pointer"
                    >
                      <BotAvatar role="researcher" size={15} status="idle" decorative />
                      <span className="truncate">{bot.name}</span>
                    </button>
                    <button
                      type="button"
                      aria-label={
                        pinned ? `取消置顶 AI 助手 ${bot.name}` : `置顶 AI 助手 ${bot.name}`
                      }
                      title={pinned ? "取消置顶" : "置顶到侧栏"}
                      onClick={(e) => {
                        e.stopPropagation();
                        togglePinBot(bot.id);
                      }}
                      className={`size-5 rounded-xs items-center justify-center cursor-pointer shrink-0 ${
                        pinned
                          ? "inline-flex text-accent"
                          : "hidden group-hover/botrow:inline-flex text-ink-muted hover:text-ink"
                      }`}
                    >
                      <Icon name="pin" size={12} />
                    </button>
                  </div>
                );
              })}
            </div>
          ) : null}
        </div>

        {/* 3. 今天 — 22×22px Velvet Forget-Me-Not tinted date squircle */}
        <button
          type="button"
          onClick={() => onSelectDestination("today")}
          className={navBtnClass(isTodayActive)}
        >
          <span className="flex items-center gap-2 min-w-0">
            <span
              aria-hidden="true"
              className={`w-[22px] h-[22px] rounded-xs inline-flex items-center justify-center text-micro leading-none font-semibold tabular-nums shrink-0 ${
                isTodayActive
                  ? "bg-accent text-accent-fg"
                  : "bg-accent-soft text-accent-text"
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
            <span className="w-[22px] h-[22px] inline-flex items-center justify-center shrink-0">
              <Icon name="layoutGrid" size="md" className={navIconClass(isArtifactsActive)} />
            </span>
            <span className="truncate">成果</span>
          </span>
        </button>

        {/* 5. 知识库 */}
        <button
          type="button"
          onClick={() => onSelectDestination("knowledge")}
          className={navBtnClass(isKnowledgeActive)}
        >
          <span className="flex items-center gap-2 min-w-0">
            <span className="w-[22px] h-[22px] inline-flex items-center justify-center shrink-0">
              <Icon name="bookMarked" size="md" className={navIconClass(isKnowledgeActive)} />
            </span>
            <span className="truncate">知识库</span>
          </span>
        </button>
      </nav>

      {/* Scrollable Middle: Pinned Quick-Return + Expandable Spaces (integrating Shared Spaces) */}
      <div className="flex-1 min-h-0 overflow-y-auto px-2.5 pb-2 space-y-3">
        <SidebarPinnedSection
          pinnedBots={pinnedBots}
          pinnedNotes={pinnedNotes}
          pinnedCanvases={pinnedCanvases}
          pinnedCanvasIds={pinnedCanvasIds}
          activeNoteId={activeNoteId}
          activeCanvasId={activeCanvasId}
          mutationBridge={mutationBridge}
          onTogglePinBot={togglePinBot}
          onTogglePinCanvas={togglePinCanvas}
          onSummonOrOpenBot={(bot) => {
            if (onSummonBot) onSummonBot(bot);
            else onSelectDestination("bots");
          }}
          onOpenNote={onOpenNote}
          onOpenCanvas={onOpenCanvas}
          onOpenSplitWithSilan={onOpenSplitWithSilan}
        />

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
          mutationBridge={mutationBridge}
          onSelectSpace={onSelectSpace}
          onCreateSpace={onCreateSpace}
          onRenameSpace={onRenameSpace}
          onArchiveOrForgetSpace={onArchiveOrForgetSpace}
          onRequestMountSpaceFolder={onRequestMountSpaceFolder}
          onRequestInviteSpace={onRequestInviteSpace}
          onWakeSpace={onWakeSpace}
          onCreateNote={onCreateNote}
          onCreateCanvas={onCreateCanvas}
          onOpenNote={onOpenNote}
          onOpenCanvas={onOpenCanvas}
          onOpenSplitWithSilan={onOpenSplitWithSilan}
          onViewAllSpaceArtifacts={onViewAllSpaceArtifacts}
          onOpenSharedSpaces={() => onSelectDestination("shared-spaces")}
          onSpacesChanged={onSpacesChanged}
        />
      </div>

      {connectedDeviceLabel && onSwitchDevice ? (
        <div className="px-2.5 py-1.5 border-t border-hairline flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-1.5 min-w-0 text-micro text-ink-secondary">
            <span className="size-1.5 rounded-pill bg-success-dot shrink-0" aria-hidden="true" />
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
        modelLabel={modelLabel}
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
          modelLabel={modelLabel}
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
          className="hidden md:flex shrink-0 self-stretch w-[var(--left-rail-w)] rounded-card bg-surface shadow-[var(--shadow-card)] border border-hairline overflow-hidden flex-col"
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
        onOpenSharedSpaces={() => onSelectDestination("shared-spaces")}
        onSpacesChanged={onSpacesChanged}
        onOpenSearch={onOpenSearch}
        onOpenSettings={onOpenSettings}
        onOpenFeedback={onOpenFeedback}
        onToggleTheme={onToggleTheme}
      />
    </>
  );
}
