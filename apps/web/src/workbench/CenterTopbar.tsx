import { Icon, IconButton, Popover } from "@silan/ui";
import { cx } from "@silan/ui/foundation";
import { ContextWindowPopover } from "./ContextWindowPopover.tsx";
import type { ContextWindowSnapshot, PrimaryNavTabId } from "./types.ts";

export interface CenterTopbarProps {
  activePrimaryTab: PrimaryNavTabId;
  spaceName: string;
  threadTitle: string;
  isMainInbox: boolean;
  scrolled: boolean;
  rightWorkbenchOpen: boolean;
  contextPopoverOpen: boolean;
  contextSnapshot: ContextWindowSnapshot;
  onExpandLeftDesktop: () => void;
  onOpenMobileDrawer: () => void;
  onContextPopoverOpenChange: (open: boolean) => void;
  onToggleRightWorkbench: () => void;
  onStartFreshThread: () => void;
  onInspectGrantScope: () => void;
  onRevokeGrant: (grantId: string) => void;
}

const PRIMARY_TAB_TITLES: Readonly<Record<PrimaryNavTabId, string>> = {
  chat: "对话",
  feed: "今日与动态",
  memory: "灵感与记忆",
  tasks: "待办与治理",
  spaces: "空间与协作者",
};

const RING_RADIUS = 6.2;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

/**
 * 48px shared optical baseline topbar for Center Conversation Axis.
 * Strictly capped at ONLY 2 right-side controls:
 * 1) 16px Context Window ring (#S3 = A: minimal monochrome ring, >=80% shifts amber + shows %)
 * 2) PanelRight toggle (#S1 = A: right workbench collapsed by default, on-demand expand)
 */
export function CenterTopbar({
  activePrimaryTab,
  spaceName,
  threadTitle,
  isMainInbox,
  scrolled,
  rightWorkbenchOpen,
  contextPopoverOpen,
  contextSnapshot,
  onExpandLeftDesktop,
  onOpenMobileDrawer,
  onContextPopoverOpenChange,
  onToggleRightWorkbench,
  onStartFreshThread,
  onInspectGrantScope,
  onRevokeGrant,
}: CenterTopbarProps) {
  const clampedPct = Math.max(0, Math.min(100, Math.round(contextSnapshot.usagePercent)));
  const isWarn = clampedPct >= 80;
  const dashOffset = RING_CIRCUMFERENCE * (1 - clampedPct / 100);
  const displayTitle = activePrimaryTab === "chat" ? threadTitle : PRIMARY_TAB_TITLES[activePrimaryTab];

  return (
    <header className={cx("wb-center-topbar", scrolled && "is-scrolled")} data-center-topbar="">
      <div className="wb-topbar-left">
        <IconButton
          id="mobileMenuBtn"
          className="wb-mobile-menu-btn"
          size="sm"
          aria-label="打开对话与空间列表"
          onClick={onOpenMobileDrawer}
        >
          <Icon name="panel-left" size="sm" />
        </IconButton>

        <IconButton
          className="wb-desktop-expand-btn"
          size="sm"
          aria-label="展开列表栏"
          tooltip="展开列表栏"
          shortcut="⌘B"
          onClick={onExpandLeftDesktop}
        >
          <Icon name="panel-left" size="sm" />
        </IconButton>

        <div className="wb-crumb">
          {activePrimaryTab === "chat" && !isMainInbox ? (
            <>
              <span className="wb-crumb-space">{spaceName}</span>
              <span className="wb-crumb-sep" aria-hidden="true">
                /
              </span>
            </>
          ) : null}
          <span className="wb-crumb-title">{displayTitle}</span>
          <span className="wb-crumb-mobile-sub">
            {activePrimaryTab === "chat" ? (isMainInbox ? "Silan 总管收件箱" : spaceName) : spaceName}
          </span>
        </div>
      </div>

      {/* Strictly ONLY 2 controls on topbar right */}
      <div className="wb-topbar-right" data-topbar-controls="2">
        <Popover.Root open={contextPopoverOpen} onOpenChange={onContextPopoverOpenChange}>
          <Popover.Trigger
            render={
              <button
                type="button"
                className={cx("wb-ctx-trigger", isWarn && "is-warn")}
                aria-label={`当前上下文 ${clampedPct}%，查看协作与权限浮窗`}
                aria-expanded={contextPopoverOpen}
                data-ctx-trigger=""
                data-ctx-warn={isWarn ? "true" : "false"}
                title={`当前上下文 ${clampedPct}% · 查看协作与权限`}
              >
                <svg className="wb-ctx-ring" viewBox="0 0 16 16" aria-hidden="true">
                  <circle className="wb-ctx-ring-track" cx="8" cy="8" r={RING_RADIUS} />
                  <circle
                    className="wb-ctx-ring-arc"
                    cx="8"
                    cy="8"
                    r={RING_RADIUS}
                    strokeDasharray={RING_CIRCUMFERENCE}
                    strokeDashoffset={dashOffset}
                  />
                </svg>
                {isWarn ? <span className="wb-ctx-pct">{clampedPct}%</span> : null}
              </button>
            }
          />
          <Popover.Portal>
            <Popover.Content size="md" side="bottom" align="end" sideOffset={6} aria-label="协作与上下文浮窗">
              <ContextWindowPopover
                snapshot={contextSnapshot}
                onStartFreshThread={() => {
                  onContextPopoverOpenChange(false);
                  onStartFreshThread();
                }}
                onInspectGrantScope={() => {
                  onContextPopoverOpenChange(false);
                  onInspectGrantScope();
                }}
                onRevokeGrant={onRevokeGrant}
              />
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>

        <IconButton
          className="wb-right-toggle-btn"
          size="sm"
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
    </header>
  );
}
