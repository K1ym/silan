import { useState } from "react";
import { SilanLogo } from "@silan/ui/brand";
import {
  Icon,
  IconButton,
  Menu,
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupAction,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  SidebarSeparator,
  StatusDot,
  Tooltip,
  useSidebar,
  type IconName,
} from "@silan/ui/components";
import type { ApprovalDecisionState } from "@silan/ui/ai";
import type { AccentPresetId, ThemeMode } from "@silan/ui/foundation";
import type {
  ConnectionMode,
  PrimaryNavTabId,
  WorkbenchSpaceItem,
  WorkbenchThreadItem,
} from "./types.ts";

export interface PrimaryNavDescriptor {
  readonly id: PrimaryNavTabId;
  readonly label: string;
  readonly icon: IconName;
  readonly shortcut: string;
}

export const PRIMARY_NAV_ITEMS: readonly PrimaryNavDescriptor[] = [
  { id: "chat", label: "对话", icon: "message-square", shortcut: "⌘1" },
  { id: "feed", label: "今日", icon: "calendar", shortcut: "⌘2" },
  { id: "memory", label: "文档", icon: "book-open", shortcut: "⌘3" },
  { id: "spaces", label: "空间", icon: "layers", shortcut: "⌘4" },
  { id: "tasks", label: "设置", icon: "shield-check", shortcut: "⌘5" },
];

export const SIDEBAR_NAV_ITEMS: readonly PrimaryNavDescriptor[] = PRIMARY_NAV_ITEMS;
export const MOBILE_NAV_ITEMS: readonly PrimaryNavDescriptor[] = PRIMARY_NAV_ITEMS;

export interface WorkbenchSidebarProps {
  activePrimaryTab: PrimaryNavTabId;
  activeSpaceId: string;
  activeThreadId: string;
  spaces: readonly WorkbenchSpaceItem[];
  threads: readonly WorkbenchThreadItem[];
  fiberDecisions: Readonly<Record<string, ApprovalDecisionState>>;
  hasUnreadFeed: boolean;
  theme: ThemeMode;
  accent: AccentPresetId;
  connectionMode: ConnectionMode;
  observerDisconnected?: boolean;
  onSelectPrimaryTab: (tab: PrimaryNavTabId) => void;
  onSelectSpace: (spaceId: string) => void;
  onSelectThread: (threadId: string) => void;
  onNewSidechat: () => void;
  onCreateSpaceQuick: () => void;
  onToggleTheme: () => void;
  onOpenSettings: () => void;
  onLockOrLogout: () => void;
}

export function WorkbenchSidebar({
  activePrimaryTab,
  activeSpaceId,
  activeThreadId,
  spaces,
  threads,
  fiberDecisions,
  hasUnreadFeed,
  theme,
  connectionMode,
  observerDisconnected = false,
  onSelectPrimaryTab,
  onSelectSpace,
  onSelectThread,
  onNewSidechat,
  onCreateSpaceQuick,
  onToggleTheme,
  onOpenSettings,
  onLockOrLogout,
}: WorkbenchSidebarProps) {
  const { setOpenMobile } = useSidebar();
  const [spacesExpanded, setSpacesExpanded] = useState(true);

  const visibleSpaces = spaces.filter((s) => !s.archived);
  const activeSpace = visibleSpaces.find((s) => s.id === activeSpaceId) ?? visibleSpaces[0] ?? null;

  const activeSpaceThreads = threads.filter((t) => t.spaceId === activeSpaceId);
  const orderedThreads = [
    ...activeSpaceThreads.filter((t) => t.kind === "main_inbox"),
    ...activeSpaceThreads.filter((t) => t.kind !== "main_inbox"),
  ];

  const threadHasPendingApproval = (thread: WorkbenchThreadItem): boolean =>
    thread.messages.some(
      (m) => m.approval && (fiberDecisions[m.approval.fiberId] ?? "pending") === "pending",
    );

  const closeMobile = () => setOpenMobile(false);

  return (
    <Sidebar collapsible="icon" data-workbench-sidebar="">
      {/* Header: Clean Silan Logo + Space Switcher */}
      <SidebarHeader className="px-2.5 pt-2.5 pb-1">
        <div className="flex h-8 items-center gap-2 group-data-[collapsible=icon]:justify-center">
          <Menu.Root>
            <Menu.Trigger
              render={
                <button
                  type="button"
                  aria-label="切换当前空间"
                  data-space-switcher=""
                  className="flex h-8 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-[7px] px-1.5 text-left transition-colors hover:bg-sidebar-accent group-data-[collapsible=icon]:size-9 group-data-[collapsible=icon]:flex-none group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:px-0"
                >
                  <SilanLogo variant="cobalt" size={20} decorative />
                  <span className="min-w-0 flex-1 truncate text-[13.5px] font-semibold tracking-[-0.01em] text-foreground group-data-[collapsible=icon]:hidden">
                    {activeSpace?.name ?? "Silan"}
                  </span>
                  <Icon
                    name="chevrons-up-down"
                    size="xs"
                    className="shrink-0 text-muted-foreground/75 group-data-[collapsible=icon]:hidden"
                  />
                </button>
              }
            />
            <Menu.Portal>
              <Menu.Content side="bottom" align="start" sideOffset={6} className="w-56">
                <Menu.Group>
                  <Menu.GroupLabel>切换空间</Menu.GroupLabel>
                  {visibleSpaces.map((sp) => (
                    <Menu.Item
                      key={sp.id}
                      leading={<Icon name={sp.kind === "shared" ? "layers" : "folder"} size="xs" />}
                      shortcut={sp.id === activeSpaceId ? "当前" : undefined}
                      onSelect={() => {
                        onSelectSpace(sp.id);
                        closeMobile();
                      }}
                    >
                      {sp.name}
                    </Menu.Item>
                  ))}
                </Menu.Group>
                <Menu.Separator />
                <Menu.Item
                  leading={<Icon name="plus" size="xs" />}
                  onSelect={() => {
                    onCreateSpaceQuick();
                    closeMobile();
                  }}
                >
                  新建个人空间…
                </Menu.Item>
              </Menu.Content>
            </Menu.Portal>
          </Menu.Root>
        </div>
      </SidebarHeader>

      <SidebarContent>
        {/* 1. Core 5 Navigation Entries */}
        <SidebarGroup className="py-1.5">
          <SidebarGroupContent>
            <SidebarMenu>
              {SIDEBAR_NAV_ITEMS.map((item) => {
                const active = activePrimaryTab === item.id;
                return (
                  <SidebarMenuItem key={item.id}>
                    <SidebarMenuButton
                      isActive={active}
                      tooltip={`${item.label} (${item.shortcut})`}
                      aria-current={active ? "page" : undefined}
                      data-rail-tab={item.id}
                      onClick={() => {
                        onSelectPrimaryTab(item.id);
                        closeMobile();
                      }}
                    >
                      <Icon name={item.icon} size="xs" weight={active ? "solid" : "outline"} />
                      <span>{item.label}</span>
                    </SidebarMenuButton>
                    {item.id === "feed" && hasUnreadFeed ? (
                      <SidebarMenuBadge className="text-[11px] font-medium text-warning-foreground">
                        待确认
                      </SidebarMenuBadge>
                    ) : null}
                  </SidebarMenuItem>
                );
              })}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>

        <SidebarSeparator />

        {/* 2. Recent Threads + New Chat */}
        <SidebarGroup className="py-1.5 group-data-[collapsible=icon]:hidden">
          <SidebarGroupLabel>最近对话</SidebarGroupLabel>
          <SidebarGroupAction
            title="新建对话 (⌘N)"
            aria-label="新建对话"
            data-rail-action="new"
            onClick={() => {
              onNewSidechat();
              closeMobile();
            }}
          >
            <Icon name="plus" size="xs" />
          </SidebarGroupAction>
          <SidebarGroupContent>
            <SidebarMenu>
              {orderedThreads.map((thread) => {
                const pending = threadHasPendingApproval(thread);
                const active = activePrimaryTab === "chat" && activeThreadId === thread.id;
                return (
                  <SidebarMenuItem key={thread.id}>
                    <SidebarMenuButton
                      isActive={active}
                      tooltip={thread.title}
                      data-thread-row={thread.id}
                      onClick={() => {
                        onSelectThread(thread.id);
                        closeMobile();
                      }}
                    >
                      {pending ? (
                        <StatusDot status="waiting" showLabel={false} />
                      ) : (
                        <Icon name="message-square" size="xs" />
                      )}
                      <span className="min-w-0 flex-1 truncate">{thread.title}</span>
                      {pending ? (
                        <span className="ml-auto shrink-0 rounded-full bg-warning/15 px-1.5 py-0.5 text-[11px] font-medium text-warning-foreground">
                          待确认
                        </span>
                      ) : null}
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                );
              })}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>

        {/* 3. Collapsible Spaces List */}
        <SidebarGroup className="py-1.5 group-data-[collapsible=icon]:hidden">
          <div className="flex items-center justify-between px-2 pb-1">
            <button
              type="button"
              aria-expanded={spacesExpanded}
              onClick={() => setSpacesExpanded((v) => !v)}
              className="inline-flex cursor-pointer items-center gap-1 text-[11px] font-medium text-muted-foreground/80 transition-colors hover:text-foreground"
            >
              <span>空间列表</span>
              <Icon name={spacesExpanded ? "chevron-down" : "chevron-right"} size="xs" />
            </button>
            <button
              type="button"
              aria-label="新建空间"
              onClick={() => {
                onCreateSpaceQuick();
                closeMobile();
              }}
              className="inline-flex size-5 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground"
            >
              <Icon name="plus" size="xs" />
            </button>
          </div>

          {spacesExpanded ? (
            <SidebarGroupContent>
              <SidebarMenu>
                {visibleSpaces.map((sp) => {
                  const isCurrent = sp.id === activeSpaceId;
                  return (
                    <SidebarMenuItem key={sp.id}>
                      <SidebarMenuButton
                        isActive={isCurrent && activePrimaryTab !== "spaces"}
                        tooltip={sp.name}
                        data-space-row={sp.id}
                        onClick={() => {
                          onSelectSpace(sp.id);
                          closeMobile();
                        }}
                      >
                        <Icon name={sp.kind === "shared" ? "layers" : "folder"} size="xs" />
                        <span>{sp.name}</span>
                      </SidebarMenuButton>
                      {sp.kind === "shared" ? (
                        <SidebarMenuBadge className="text-[11px] font-normal text-muted-foreground/75">
                          共享
                        </SidebarMenuBadge>
                      ) : null}
                    </SidebarMenuItem>
                  );
                })}
              </SidebarMenu>
            </SidebarGroupContent>
          ) : null}
        </SidebarGroup>
      </SidebarContent>

      {/* Footer: Calm Local Status + Theme + Settings + Lock/Logout (zero debug swatch dots) */}
      <SidebarFooter className="border-t border-sidebar-border/70 px-2.5 py-2">
        {/* Expanded Footer */}
        <div className="flex flex-col gap-2 group-data-[collapsible=icon]:hidden">
          <div className="flex items-center justify-between gap-2 px-1">
            <span className="inline-flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
              <span
                aria-hidden="true"
                className={`size-1.5 shrink-0 rounded-full ${
                  connectionMode === "live" && observerDisconnected
                    ? "bg-warning"
                    : connectionMode === "live"
                      ? "bg-success"
                      : "bg-muted-foreground/55"
                }`}
              />
              <span className="truncate">
                {connectionMode === "live" && observerDisconnected
                  ? "实时连接重连中"
                  : connectionMode === "live"
                    ? "本机加密同步"
                    : "本机离线预览"}
              </span>
            </span>

            <div className="flex items-center gap-0.5">
              <IconButton
                size="sm"
                variant="ghost"
                aria-label={theme === "light" ? "切换深色主题" : "切换浅色主题"}
                tooltip={theme === "light" ? "深色主题" : "浅色主题"}
                onClick={onToggleTheme}
                className="size-7"
              >
                <Icon name={theme === "light" ? "moon" : "sun"} size="xs" />
              </IconButton>

              <IconButton
                size="sm"
                variant="ghost"
                aria-label="设备与偏好设置"
                tooltip="设备与偏好设置"
                data-rail-action="settings"
                onClick={() => {
                  onOpenSettings();
                  closeMobile();
                }}
                className="size-7"
              >
                <Icon name="sliders" size="xs" />
              </IconButton>

              <IconButton
                size="sm"
                variant="ghost"
                aria-label={connectionMode === "live" ? "锁定并退出登录" : "连接本机工作区"}
                tooltip={connectionMode === "live" ? "锁定工作区" : "登录本机工作区"}
                data-auth-lock-btn=""
                onClick={() => {
                  onLockOrLogout();
                  closeMobile();
                }}
                className="size-7"
              >
                <Icon name="lock" size="xs" />
              </IconButton>
            </div>
          </div>
        </div>

        {/* Collapsed 54px Icon-Rail Footer */}
        <div className="hidden flex-col items-center gap-1 group-data-[collapsible=icon]:flex">
          <Tooltip content="新建对话 (⌘N)" side="right">
            <IconButton
              size="sm"
              variant="ghost"
              aria-label="新建对话"
              onClick={onNewSidechat}
              className="size-8"
            >
              <Icon name="plus" size="xs" />
            </IconButton>
          </Tooltip>
          <Tooltip content={theme === "light" ? "深色主题" : "浅色主题"} side="right">
            <IconButton
              size="sm"
              variant="ghost"
              aria-label={theme === "light" ? "切换深色主题" : "切换浅色主题"}
              onClick={onToggleTheme}
              className="size-8"
            >
              <Icon name={theme === "light" ? "moon" : "sun"} size="xs" />
            </IconButton>
          </Tooltip>
          <Tooltip content="设备与偏好设置" side="right">
            <IconButton
              size="sm"
              variant="ghost"
              aria-label="设备与偏好设置"
              onClick={onOpenSettings}
              className="size-8"
            >
              <Icon name="sliders" size="xs" />
            </IconButton>
          </Tooltip>
          <Tooltip content={connectionMode === "live" ? "锁定工作区" : "登录本机工作区"} side="right">
            <IconButton
              size="sm"
              variant="ghost"
              aria-label={connectionMode === "live" ? "锁定并退出登录" : "连接本机工作区"}
              onClick={onLockOrLogout}
              className="size-8"
            >
              <Icon name="lock" size="xs" />
            </IconButton>
          </Tooltip>
        </div>
      </SidebarFooter>

      <SidebarRail />
    </Sidebar>
  );
}
