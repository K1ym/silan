import { BotAvatar } from "@silan/ui/ai";
import { SilanLogo } from "@silan/ui/brand";
import { Icon, Tooltip } from "@silan/ui/components";
import type { SilanLiveStatus } from "@silan/ui/foundation";
import type { PrimaryDestination } from "./AppSidebar.tsx";
import { UserAvatarProfileMenu } from "./UserAvatarProfileMenu.tsx";

function isMacPlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  return /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || "");
}

export interface CollapsedFloatingSidebarProps {
  readonly destination: PrimaryDestination;
  readonly inStudio: boolean;
  readonly todayDayNum: number;
  readonly pendingCount: number;
  readonly silanStatus: SilanLiveStatus;
  readonly principalName?: string | null;
  readonly modelLabel?: string;
  readonly modelStatusLabel: string;
  readonly modelConfigured: boolean;
  readonly isDark: boolean;
  readonly onExpandSidebar: () => void;
  readonly onSelectDestination: (dest: PrimaryDestination) => void;
  readonly onOpenQuickCapture?: () => void;
  readonly onOpenSearch: () => void;
  readonly onToggleTheme?: () => void;
  readonly onOpenSettings: () => void;
  readonly onOpenFeedback: () => void;
}

/**
 * 3-Part Physically Separated Collapsed Left Sidebar (`DESIGN.md §4` Three-Column Floating Trio):
 * 1. Top-Left Anchor: `44×44px` `rounded-card bg-surface shadow-[var(--shadow-card)]` SilanLogo expand button.
 * 2. Center Floating Island Dock: `w-11 py-2 rounded-card bg-surface shadow-[var(--shadow-card)]` with Velvet Forget-Me-Not active icons.
 * 3. Bottom-Left Anchor: Standalone User Avatar + Theme Toggle + Settings floating island.
 */
export function CollapsedFloatingSidebar({
  destination,
  inStudio,
  todayDayNum,
  pendingCount,
  silanStatus,
  principalName,
  modelLabel,
  modelStatusLabel,
  modelConfigured,
  isDark,
  onExpandSidebar,
  onSelectDestination,
  onOpenQuickCapture,
  onOpenSearch,
  onToggleTheme,
  onOpenSettings,
  onOpenFeedback,
}: CollapsedFloatingSidebarProps) {
  const isMac = isMacPlatform();
  const toggleShortcut = isMac ? "⌘\\" : "Ctrl+\\";
  const searchShortcut = isMac ? "⌘K" : "Ctrl+K";

  const isChatActive = destination === "chat" && !inStudio;
  const isBotsActive = destination === "bots" && !inStudio;
  const isTodayActive = destination === "today" && !inStudio;
  const isArtifactsActive = destination === "artifacts" && !inStudio;
  const isKnowledgeActive = destination === "knowledge" && !inStudio;
  const isSpaceActive = (destination === "space" || destination === "shared-spaces") && !inStudio;

  const iconBtnClass = (active: boolean) =>
    `w-8 h-8 min-w-[32px] min-h-[32px] rounded-control inline-flex items-center justify-center transition-colors cursor-pointer ${
      active
        ? "bg-accent-soft text-accent-text font-medium"
        : "text-ink-muted hover:bg-surface-hover hover:text-ink"
    }`;

  return (
    <aside
      aria-label="主侧栏"
      data-tauri-drag-region=""
      onContextMenu={(e) => e.preventDefault()}
      className="hidden md:flex shrink-0 self-stretch w-11 md:mr-2.5 flex-col items-center justify-between select-none"
    >
      {/* Anchor 1: Top-Left Standalone Silan Logo */}
      <Tooltip content="展开侧栏" shortcut={toggleShortcut} side="right">
        <button
          type="button"
          aria-label="展开侧栏"
          onClick={onExpandSidebar}
          className="w-11 h-11 rounded-card bg-surface shadow-[var(--shadow-card)] border border-hairline hover:bg-surface-hover inline-flex items-center justify-center transition-colors cursor-pointer shrink-0"
        >
          <SilanLogo variant="cobalt" size={20} decorative />
        </button>
      </Tooltip>

      {/* Anchor 2: Center Floating Capsule Island */}
      <nav
        aria-label="主导航"
        className="w-11 py-2 rounded-card bg-surface shadow-[var(--shadow-card)] border border-hairline flex flex-col items-center gap-1"
      >
        <Tooltip content="对话" side="right">
          <button
            type="button"
            aria-label="对话"
            onClick={() => onSelectDestination("chat")}
            className={`relative ${iconBtnClass(isChatActive)}`}
          >
            <BotAvatar
              role="core"
              size={18}
              status={silanStatus === "running" ? "running" : "idle"}
              decorative
            />
            {pendingCount > 0 || silanStatus === "waiting" ? (
              <span
                aria-hidden="true"
                className="absolute top-1 right-1 size-2 rounded-pill bg-confirm-dot"
              />
            ) : silanStatus === "running" ? (
              <span
                aria-hidden="true"
                className="absolute top-1 right-1 size-2 rounded-pill bg-accent"
              />
            ) : null}
          </button>
        </Tooltip>

        <Tooltip content="AI 助手" side="right">
          <button
            type="button"
            aria-label="AI 助手"
            onClick={() => onSelectDestination("bots")}
            className={iconBtnClass(isBotsActive)}
          >
            <Icon name="bot" size="md" />
          </button>
        </Tooltip>

        <Tooltip content="今天" side="right">
          <button
            type="button"
            aria-label="今天"
            onClick={() => onSelectDestination("today")}
            className={iconBtnClass(isTodayActive)}
          >
            <span
              aria-hidden="true"
              className={`w-[22px] h-[22px] rounded-xs inline-flex items-center justify-center text-micro leading-none font-semibold tabular-nums ${
                isTodayActive
                  ? "bg-accent text-accent-fg"
                  : "bg-accent-soft text-accent-text"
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
            className={iconBtnClass(isArtifactsActive)}
          >
            <Icon name="layoutGrid" size="md" />
          </button>
        </Tooltip>

        <Tooltip content="知识库" side="right">
          <button
            type="button"
            aria-label="知识库"
            onClick={() => onSelectDestination("knowledge")}
            className={iconBtnClass(isKnowledgeActive)}
          >
            <Icon name="bookMarked" size="md" />
          </button>
        </Tooltip>

        <Tooltip content="空间" side="right">
          <button
            type="button"
            aria-label="空间"
            onClick={() => onSelectDestination("space")}
            className={iconBtnClass(isSpaceActive)}
          >
            <Icon name="folder" size="md" />
          </button>
        </Tooltip>

        <div className="w-5 h-px bg-hairline my-0.5" aria-hidden="true" />

        {onOpenQuickCapture ? (
          <Tooltip content="快速录入" side="right">
            <button
              type="button"
              aria-label="快速录入"
              onClick={onOpenQuickCapture}
              className={iconBtnClass(false)}
            >
              <Icon name="sparkles" size="sm" />
            </button>
          </Tooltip>
        ) : null}

        <Tooltip content="搜索" shortcut={searchShortcut} side="right">
          <button
            type="button"
            aria-label="全局搜索"
            onClick={onOpenSearch}
            className={iconBtnClass(false)}
          >
            <Icon name="search" size="sm" />
          </button>
        </Tooltip>
      </nav>

      {/* Anchor 3: Bottom-Left Standalone User Avatar + Theme Toggle + Settings Island */}
      <UserAvatarProfileMenu
        variant="collapsed"
        principalName={principalName}
        modelLabel={modelLabel}
        modelStatusLabel={modelStatusLabel}
        modelConfigured={modelConfigured}
        isDark={isDark}
        onToggleTheme={onToggleTheme}
        onOpenSettings={onOpenSettings}
        onOpenFeedback={onOpenFeedback}
      />
    </aside>
  );
}
