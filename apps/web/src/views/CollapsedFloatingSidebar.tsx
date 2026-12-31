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
 * Lev's 3-Part Physically Separated Collapsed Left Sidebar (44px Axis):
 * 1. Top-Left Anchor: Standalone Silan Logo button (clicking immediately expands full left sidebar).
 * 2. Center Floating Island Dock: Vertically centered compact capsule island with BotAvatar chat companion + core navigation + Quick Capture + Search.
 * 3. Bottom-Left Anchor: Standalone User Avatar + Settings floating capsule pill.
 */
export function CollapsedFloatingSidebar({
  destination,
  inStudio,
  todayDayNum,
  pendingCount,
  silanStatus,
  principalName,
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
  const isSharedActive = destination === "shared-spaces" && !inStudio;

  return (
    <aside
      aria-label="主侧栏"
      className="hidden md:flex shrink-0 self-stretch my-3 ml-3 w-[44px] flex-col items-center justify-between select-none"
    >
      {/* Anchor 1: Top-Left Standalone Silan Logo (1-Click Expand Full Sidebar) */}
      <Tooltip content="展开侧栏" shortcut={toggleShortcut} side="right">
        <button
          type="button"
          aria-label="展开侧栏"
          onClick={onExpandSidebar}
          className="w-[44px] h-[44px] rounded-card bg-surface hover:bg-surface-hover inline-flex items-center justify-center transition-colors cursor-pointer shrink-0"
          style={{ boxShadow: "var(--shadow-paper)" }}
        >
          <SilanLogo variant="cobalt" size={20} decorative />
        </button>
      </Tooltip>

      {/* Anchor 2: Center Vertically-Centered Floating Island Dock */}
      <nav
        aria-label="主导航"
        className="w-[44px] py-2 rounded-card bg-surface flex flex-col items-center gap-1"
        style={{ boxShadow: "var(--shadow-paper)" }}
      >
        <Tooltip content="思岚对话" side="right">
          <button
            type="button"
            aria-label="思岚对话"
            onClick={() => onSelectDestination("chat")}
            className={`relative w-8 h-8 min-w-[32px] min-h-[32px] rounded-control inline-flex items-center justify-center transition-colors cursor-pointer ${
              isChatActive ? "bg-accent-soft text-accent-text" : "hover:bg-surface-hover"
            }`}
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

        <Tooltip content="协作" side="right">
          <button
            type="button"
            aria-label="协作"
            onClick={() => onSelectDestination("bots")}
            className={`w-8 h-8 min-w-[32px] min-h-[32px] rounded-control inline-flex items-center justify-center transition-colors cursor-pointer ${
              isBotsActive
                ? "bg-accent-soft text-accent-text"
                : "text-ink-secondary hover:bg-surface-hover hover:text-ink"
            }`}
          >
            <Icon name="bot" size="md" />
          </button>
        </Tooltip>

        <Tooltip content="今天" side="right">
          <button
            type="button"
            aria-label="今天"
            onClick={() => onSelectDestination("today")}
            className={`w-8 h-8 min-w-[32px] min-h-[32px] rounded-control inline-flex items-center justify-center transition-colors cursor-pointer ${
              isTodayActive ? "bg-recessed" : "hover:bg-surface-hover"
            }`}
          >
            <span
              aria-hidden="true"
              className={`w-6 h-6 min-w-[24px] min-h-[24px] rounded-sm inline-flex items-center justify-center text-micro leading-none font-semibold tabular-nums ${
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
            className={`w-8 h-8 min-w-[32px] min-h-[32px] rounded-control inline-flex items-center justify-center transition-colors cursor-pointer ${
              isArtifactsActive
                ? "bg-accent-soft text-accent-text"
                : "text-ink-secondary hover:bg-surface-hover hover:text-ink"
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
            className={`w-8 h-8 min-w-[32px] min-h-[32px] rounded-control inline-flex items-center justify-center transition-colors cursor-pointer ${
              isKnowledgeActive
                ? "bg-accent-soft text-accent-text"
                : "text-ink-secondary hover:bg-surface-hover hover:text-ink"
            }`}
          >
            <Icon name="bookMarked" size="md" />
          </button>
        </Tooltip>

        <Tooltip content="共享空间" side="right">
          <button
            type="button"
            aria-label="共享空间"
            onClick={() => onSelectDestination("shared-spaces")}
            className={`w-8 h-8 min-w-[32px] min-h-[32px] rounded-control inline-flex items-center justify-center transition-colors cursor-pointer ${
              isSharedActive
                ? "bg-accent-soft text-accent-text"
                : "text-ink-secondary hover:bg-surface-hover hover:text-ink"
            }`}
          >
            <Icon name="users" size="md" />
          </button>
        </Tooltip>

        <div className="w-5 h-px bg-hairline my-1" aria-hidden="true" />

        {onOpenQuickCapture ? (
          <Tooltip content="快速录入" side="right">
            <button
              type="button"
              aria-label="快速录入"
              onClick={onOpenQuickCapture}
              className="w-8 h-8 min-w-[32px] min-h-[32px] rounded-control text-ink-secondary hover:bg-surface-hover hover:text-ink inline-flex items-center justify-center transition-colors cursor-pointer"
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
            className="w-8 h-8 min-w-[32px] min-h-[32px] rounded-control text-ink-secondary hover:bg-surface-hover hover:text-ink inline-flex items-center justify-center transition-colors cursor-pointer"
          >
            <Icon name="search" size="sm" />
          </button>
        </Tooltip>
      </nav>

      {/* Anchor 3: Bottom-Left Standalone User Avatar + Settings Capsule Pill */}
      <UserAvatarProfileMenu
        variant="collapsed"
        principalName={principalName}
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
