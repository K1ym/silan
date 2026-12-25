import { AiSourceIcon, Icon, IconButton, StatusDot, type ApprovalDecisionState } from "@silan/ui";
import { cx } from "@silan/ui/foundation";
import type { ConnectedChannelItem, WorkbenchSpaceItem, WorkbenchThreadItem } from "./types.ts";

export interface SidebarListProps {
  searchQuery: string;
  channelsExpanded: boolean;
  activeSpaceId: string;
  activeThreadId: string;
  spaces: readonly WorkbenchSpaceItem[];
  threads: readonly WorkbenchThreadItem[];
  channels: readonly ConnectedChannelItem[];
  fiberDecisions: Readonly<Record<string, ApprovalDecisionState>>;
  onSearchChange: (q: string) => void;
  onToggleCollapse: () => void;
  onToggleChannels: () => void;
  onSelectSpace: (spaceId: string) => void;
  onSelectThread: (threadId: string) => void;
  onNewSidechat: () => void;
  onOpenCommandPalette: () => void;
  onOpenSettings: () => void;
}

export function SidebarList({
  searchQuery,
  channelsExpanded,
  activeSpaceId,
  activeThreadId,
  spaces,
  threads,
  channels,
  fiberDecisions,
  onSearchChange,
  onToggleCollapse,
  onToggleChannels,
  onSelectSpace,
  onSelectThread,
  onNewSidechat,
  onOpenCommandPalette,
  onOpenSettings,
}: SidebarListProps) {
  const q = searchQuery.trim().toLowerCase();
  const mainThread = threads.find((t) => t.kind === "main_inbox") ?? null;
  const visibleSpaces = spaces.filter(
    (s) => !s.archived && (!q || s.name.toLowerCase().includes(q) || s.description.toLowerCase().includes(q)),
  );
  const sideThreads = threads.filter(
    (t) =>
      t.kind !== "main_inbox" &&
      (q ? t.title.toLowerCase().includes(q) : t.spaceId === activeSpaceId),
  );

  const threadHasPendingApproval = (thread: WorkbenchThreadItem): boolean =>
    thread.messages.some(
      (m) => m.approval && (fiberDecisions[m.approval.fiberId] ?? "pending") === "pending",
    );

  return (
    <aside className="wb-sidebar" id="leftSidebar" aria-label="对话与空间列表" data-sidebar-list="">
      <div className="wb-sb-topbar">
        <label className="wb-sb-search" aria-label="搜索对话与笔记">
          <Icon name="search" size="xs" />
          <input
            type="search"
            className="wb-sb-search-input"
            placeholder="搜索对话与笔记"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
          />
        </label>
        <IconButton
          size="sm"
          aria-label="收起列表栏"
          tooltip="收起列表栏"
          shortcut="⌘B"
          onClick={onToggleCollapse}
        >
          <Icon name="panel-left" size="sm" />
        </IconButton>
      </div>

      <div className="wb-sb-scroll">
        {/* Pinned Main Chat (Inbox) */}
        {mainThread && (!q || mainThread.title.toLowerCase().includes(q)) ? (
          <div className="wb-sb-group">
            {(() => {
              const mainPending = threadHasPendingApproval(mainThread);
              return (
                <button
                  type="button"
                  className={cx("wb-sb-row", activeThreadId === mainThread.id && "is-active")}
                  data-thread-row={mainThread.id}
                  onClick={() => onSelectThread(mainThread.id)}
                >
                  <span className="wb-sb-row-left">
                    {mainPending ? (
                      <StatusDot status="waiting" showLabel={false} />
                    ) : (
                      <Icon name="message-square" size="xs" />
                    )}
                    <span className="wb-sb-row-text">{mainThread.title}</span>
                  </span>
                  {mainPending ? (
                    <span className="wb-sb-meta-warn">待确认</span>
                  ) : (
                    <span className="wb-sb-meta">总管</span>
                  )}
                </button>
              );
            })()}
          </div>
        ) : null}

        {/* Collapsible Connected Channels (official source icons silently omitted when null) */}
        <div className="wb-sb-group">
          <div className="wb-sb-sec-head">
            <button
              type="button"
              className="wb-sb-sec-btn"
              aria-expanded={channelsExpanded}
              onClick={onToggleChannels}
            >
              <span>已连通道</span>
              <Icon name={channelsExpanded ? "chevron-down" : "chevron-right"} size="xs" />
            </button>
          </div>
          {channelsExpanded ? (
            <>
              {channels.map((ch) => (
                <button
                  key={ch.id}
                  type="button"
                  className="wb-sb-row"
                  title={ch.scopeSummary}
                  onClick={onOpenSettings}
                >
                  <span className="wb-sb-row-left">
                    <AiSourceIcon spec={ch.sourceIcon} size={16} />
                    <span className="wb-sb-row-text">{ch.name}</span>
                  </span>
                  <span className="wb-sb-meta">{ch.statusLabel}</span>
                </button>
              ))}
            </>
          ) : null}
        </div>

        {/* Spaces & Sidechats */}
        <div className="wb-sb-group">
          <div className="wb-sb-sec-head">
            <span>支线与空间</span>
            <IconButton size="sm" aria-label="新建支线对话" tooltip="新建支线对话" onClick={onNewSidechat}>
              <Icon name="plus" size="xs" />
            </IconButton>
          </div>

          {visibleSpaces.map((sp) => (
            <button
              key={sp.id}
              type="button"
              className={cx("wb-sb-row", activeSpaceId === sp.id && "is-space-selected")}
              data-space-row={sp.id}
              onClick={() => onSelectSpace(sp.id)}
            >
              <span className="wb-sb-row-left">
                <Icon name={sp.pinned ? "pin" : "folder"} size="xs" />
                <span className="wb-sb-row-text">{sp.name}</span>
              </span>
              {sp.kind === "shared" ? <span className="wb-sb-meta">共享</span> : null}
            </button>
          ))}

          {sideThreads.map((thread) => {
            const pending = threadHasPendingApproval(thread);
            const active = activeThreadId === thread.id;
            const dotStatus = pending ? "waiting" : thread.status === "idle" ? "done" : thread.status;
            return (
              <button
                key={thread.id}
                type="button"
                className={cx("wb-sb-row", active && "is-active")}
                data-thread-row={thread.id}
                onClick={() => onSelectThread(thread.id)}
              >
                <span className="wb-sb-row-left">
                  <StatusDot status={dotStatus} showLabel={false} />
                  <span className="wb-sb-row-text">{thread.title}</span>
                </span>
                {pending ? (
                  <span className="wb-sb-meta-warn">待确认</span>
                ) : (
                  <span className="wb-sb-meta">{thread.updatedLabel}</span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      <div className="wb-sb-foot">
        <button type="button" className="wb-sb-row" onClick={onOpenCommandPalette}>
          <span className="wb-sb-row-left">
            <Icon name="search" size="xs" />
            <span className="wb-sb-row-text">快速跳转与指令</span>
          </span>
          <span className="wb-sb-meta">⌘K</span>
        </button>
        <button type="button" className="wb-sb-row" onClick={onOpenSettings}>
          <span className="wb-sb-row-left">
            <Icon name="sliders" size="xs" />
            <span className="wb-sb-row-text">设备与偏好设置</span>
          </span>
        </button>
      </div>
    </aside>
  );
}
