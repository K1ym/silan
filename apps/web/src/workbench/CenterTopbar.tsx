import { Icon, IconButton, SidebarTrigger, Tooltip, TopBar, type TopBarBreadcrumb } from "@silan/ui/components";
import type { ConnectionMode, PrimaryNavTabId } from "./types.ts";

export interface CenterTopbarProps {
  activePrimaryTab: PrimaryNavTabId;
  spaceName: string;
  threadTitle: string;
  isMainInbox: boolean;
  isMobile?: boolean;
  connectionMode: ConnectionMode;
  observerDisconnected: boolean;
  rightWorkbenchOpen: boolean;
  onSelectSpaceHome: () => void;
  onOpenCommandPalette: () => void;
  onToggleRightWorkbench: () => void;
  onOpenAuthOrReconnect: () => void;
}

const PRIMARY_TAB_TITLES: Readonly<Record<PrimaryNavTabId, string>> = {
  chat: "对话协同",
  feed: "今日计划",
  memory: "文档与知识",
  tasks: "设置与安全",
  spaces: "空间与画布",
};

/**
 * Minimalist 48px TopBar (Studio v2.6 / Craft 3.x discipline):
 * - Left: SidebarTrigger + clean space/conversation breadcrumb
 * - Center: Quiet compact ⌘K global search trigger
 * - Right: Silent sync micro-dot + Right Workbench toggle (ZERO giant gray banners, ZERO topbar pill rings)
 */
export function CenterTopbar({
  activePrimaryTab,
  spaceName,
  threadTitle,
  isMainInbox,
  isMobile = false,
  connectionMode,
  observerDisconnected,
  rightWorkbenchOpen,
  onSelectSpaceHome,
  onOpenCommandPalette,
  onToggleRightWorkbench,
  onOpenAuthOrReconnect,
}: CenterTopbarProps) {
  const displayTitle = activePrimaryTab === "chat" ? threadTitle : PRIMARY_TAB_TITLES[activePrimaryTab];

  const breadcrumbs: TopBarBreadcrumb[] = isMobile
    ? [{ id: "current", label: displayTitle }]
    : activePrimaryTab === "chat" && !isMainInbox
      ? [
          { id: "space", label: spaceName, onClick: onSelectSpaceHome },
          { id: "thread", label: displayTitle },
        ]
      : [
          { id: "space", label: spaceName, onClick: onSelectSpaceHome },
          { id: "view", label: displayTitle },
        ];

  const syncDotMeta =
    connectionMode === "live" && !observerDisconnected
      ? { colorClass: "bg-success", label: "本机服务已连接 · 实时同步" }
      : connectionMode === "live" && observerDisconnected
        ? { colorClass: "bg-warning", label: "实时连接重连中 · 后台任务不受影响" }
        : connectionMode === "checking"
          ? { colorClass: "bg-muted-foreground/60", label: "正在连接本机工作区…" }
          : { colorClass: "bg-muted-foreground/45", label: "离线预览模式 · 点击可连接本机服务" };

  return (
    <TopBar
      data-center-topbar=""
      className="border-border/70 px-3"
      left={
        <SidebarTrigger
          id="mobileMenuBtn"
          aria-label="切换左侧导航栏"
          className="shrink-0 text-muted-foreground hover:text-foreground"
        />
      }
      breadcrumbs={breadcrumbs}
      center={
        <button
          type="button"
          onClick={onOpenCommandPalette}
          aria-label="打开快捷检索命令面板"
          data-topbar-cmdk-trigger=""
          className="hidden h-8 w-44 cursor-pointer items-center justify-between gap-2 rounded-lg border border-border/80 bg-surface-subtle/65 px-2.5 text-xs text-muted-foreground transition-colors hover:border-border-strong hover:bg-surface-subtle hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:inline-flex xl:w-52"
        >
          <span className="inline-flex min-w-0 items-center gap-1.5">
            <Icon name="search" size="xs" className="shrink-0" />
            <span className="truncate">检索对话、文档或命令…</span>
          </span>
          <kbd className="shrink-0 rounded-[4px] border border-border/75 bg-card px-1 py-0.5 font-mono text-[10px] leading-none text-muted-foreground">
            ⌘K
          </kbd>
        </button>
      }
      right={
        <div className="flex items-center gap-1" data-topbar-controls="2">
          <IconButton
            size="sm"
            variant="ghost"
            aria-label="打开快捷检索"
            onClick={onOpenCommandPalette}
            className="sm:hidden"
          >
            <Icon name="search" size="xs" />
          </IconButton>

          <Tooltip content={syncDotMeta.label} side="bottom">
            <button
              type="button"
              aria-label={syncDotMeta.label}
              data-sync-status-dot={connectionMode}
              onClick={connectionMode === "live" ? undefined : onOpenAuthOrReconnect}
              className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md transition-colors hover:bg-accent"
            >
              <span className={`size-2 rounded-full ${syncDotMeta.colorClass}`} aria-hidden="true" />
            </button>
          </Tooltip>

          <IconButton
            size="sm"
            variant="ghost"
            aria-label={rightWorkbenchOpen ? "收起右侧工作台" : "展开右侧工作台"}
            tooltip={rightWorkbenchOpen ? "收起右侧工作台" : "展开右侧工作台"}
            shortcut="⌘."
            pressed={rightWorkbenchOpen}
            data-right-toggle=""
            onClick={onToggleRightWorkbench}
          >
            <Icon name="panel-right" size="sm" />
          </IconButton>
        </div>
      }
    />
  );
}
