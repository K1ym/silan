import { Suspense, lazy, useMemo, useState } from "react";
import {
  AuthorizedDeviceListPanel,
  Badge,
  Button,
  Command,
  CommandDialog,
  CommandDialogPopup,
  CommandEmpty,
  CommandFooter,
  CommandGroup,
  CommandGroupLabel,
  CommandInput,
  CommandItem,
  CommandList,
  CommandPanel,
  CommandShortcut,
  Dialog,
  Icon,
  Input,
  IrreversibleForgetDialog,
  Kbd,
  SecretField,
  SegmentedControl,
  type AuthorizedDeviceItem,
  type IconName,
  type RevokedDeviceReceipt,
} from "@silan/ui";
import {
  SILAN_ACCENT_PRESETS,
  type AccentPresetId,
  type MotionMode,
  type ThemeMode,
} from "@silan/ui/foundation";
import type { SilanDaemonClient } from "../transport/daemon-client.ts";
import type { W3bShredded410Handler } from "../transport/w3b-client.ts";
import type {
  ConnectionMode,
  PrimaryNavTabId,
  WorkbenchNoteItem,
  WorkbenchSpaceItem,
  WorkbenchThreadItem,
} from "./types.ts";

const CrossDeviceControlPanel = lazy(() =>
  import("../features/cross-device/CrossDeviceControlPanel.tsx").then((m) => ({
    default: m.CrossDeviceControlPanel,
  })),
);

const UpgradeRollbackPanel = lazy(() =>
  import("../features/connectors-backup/UpgradeRollbackPanel.tsx").then((m) => ({
    default: m.UpgradeRollbackPanel,
  })),
);

interface CommandEntry {
  readonly id: string;
  readonly title: string;
  readonly subtitle?: string;
  readonly icon: IconName;
  readonly shortcut?: string;
  readonly keywords: string;
  readonly onSelect: () => void;
}

interface CommandGroupBucket {
  readonly value: string;
  readonly items: readonly CommandEntry[];
}

export interface OverlaysAndModalsProps {
  isOfflineDemo: boolean;
  daemonClient?: SilanDaemonClient;
  onShredded410?: W3bShredded410Handler;
  activeSpaceId?: string;
  onNotify?: (message: string) => void;
  commandPaletteOpen: boolean;
  settingsOpen: boolean;
  authModalOpen: boolean;
  createSpaceOpen: boolean;
  forgetDialogSpace: WorkbenchSpaceItem | null;
  connectionMode: ConnectionMode;
  connectionMessage: string | null;
  sessionPrincipal: string | null;
  theme: ThemeMode;
  accent: AccentPresetId;
  motion: MotionMode;
  threads: readonly WorkbenchThreadItem[];
  notes: Readonly<Record<string, WorkbenchNoteItem>>;
  spaces: readonly WorkbenchSpaceItem[];
  devices: readonly AuthorizedDeviceItem[];
  revokedDeviceReceipt: RevokedDeviceReceipt | null;
  spendSummaryMonthlyLabel: string;
  onCloseCommandPalette: () => void;
  onCloseSettings: () => void;
  onCloseAuthModal: () => void;
  onCloseCreateSpace: () => void;
  onSelectPrimaryTab: (tab: PrimaryNavTabId) => void;
  onSelectThread: (threadId: string) => void;
  onOpenNoteById: (noteId: string) => void;
  onSelectSpace: (spaceId: string) => void;
  onCreatePersonalSpace: (input: { name: string; description?: string }) => Promise<boolean>;
  onNewSidechat: () => void;
  onToggleRightWorkbench: () => void;
  onTriggerSampleConflict: () => void;
  onOpenSettings: () => void;
  onThemeChange: (theme: ThemeMode) => void;
  onAccentChange: (accent: AccentPresetId) => void;
  onMotionChange: (motion: MotionMode) => void;
  onRevokeDevice: (deviceId: string) => void;
  onArchiveForgetSpace: (spaceId: string) => void;
  onConfirmForgetSpace: (spaceId: string) => void;
  onCancelForgetSpace: () => void;
  onSubmitAuthToken: (token: string) => Promise<boolean>;
  onRetryDaemonConnect: () => Promise<boolean>;
  onLogoutSession: () => void;
}

export function OverlaysAndModals({
  isOfflineDemo,
  daemonClient,
  onShredded410,
  activeSpaceId,
  onNotify,
  commandPaletteOpen,
  settingsOpen,
  authModalOpen,
  createSpaceOpen,
  forgetDialogSpace,
  connectionMode,
  connectionMessage,
  sessionPrincipal,
  theme,
  accent,
  motion,
  threads,
  notes,
  spaces,
  devices,
  revokedDeviceReceipt,
  spendSummaryMonthlyLabel,
  onCloseCommandPalette,
  onCloseSettings,
  onCloseAuthModal,
  onCloseCreateSpace,
  onSelectPrimaryTab,
  onSelectThread,
  onOpenNoteById,
  onSelectSpace,
  onCreatePersonalSpace,
  onNewSidechat,
  onToggleRightWorkbench,
  onTriggerSampleConflict,
  onOpenSettings,
  onThemeChange,
  onAccentChange,
  onMotionChange,
  onRevokeDevice,
  onArchiveForgetSpace,
  onConfirmForgetSpace,
  onCancelForgetSpace,
  onSubmitAuthToken,
  onRetryDaemonConnect,
  onLogoutSession,
}: OverlaysAndModalsProps) {
  const [cmdQuery, setCmdQuery] = useState("");
  const [tokenDraft, setTokenDraft] = useState("");
  const [authSubmitting, setAuthSubmitting] = useState(false);
  const [settingsExtraTab, setSettingsExtraTab] = useState<"none" | "relay" | "backup">("none");
  const [newSpaceName, setNewSpaceName] = useState("");
  const [newSpaceDesc, setNewSpaceDesc] = useState("");
  const [creatingSpace, setCreatingSpace] = useState(false);

  const runAndCloseCmd = (fn: () => void) => {
    setCmdQuery("");
    onCloseCommandPalette();
    fn();
  };

  const commandGroups = useMemo<readonly CommandGroupBucket[]>(() => {
    const q = cmdQuery.trim().toLowerCase();

    const quickActions: CommandEntry[] = [
      {
        id: "act_new_thread",
        title: "新建独立对话",
        subtitle: "保持当前上下文清爽",
        icon: "plus",
        shortcut: "⌘N",
        keywords: "新建 对话 chat new",
        onSelect: () => runAndCloseCmd(onNewSidechat),
      },
      {
        id: "act_toggle_right",
        title: "展开或收起右侧工作台",
        subtitle: "Craft 纸面笔记与关联上下文",
        icon: "panel-right",
        shortcut: "⌘.",
        keywords: "右侧 工作台 笔记 note panel",
        onSelect: () => runAndCloseCmd(onToggleRightWorkbench),
      },
      ...(isOfflineDemo
        ? [
            {
              id: "act_demo_conflict",
              title: "演练共写双版本合并",
              subtitle: "体验手改与建议并存时的段落保留决策",
              icon: "git-compare" as const,
              keywords: "冲突 合并 双版本 共写 conflict",
              onSelect: () => runAndCloseCmd(onTriggerSampleConflict),
            },
          ]
        : []),
      {
        id: "act_settings",
        title: "打开偏好设置与已授权设备",
        subtitle: "主题色、深浅切换与设备安全",
        icon: "settings",
        keywords: "设置 偏好 设备 theme accent settings",
        onSelect: () => runAndCloseCmd(onOpenSettings),
      },
    ];

    const viewEntries: CommandEntry[] = [
      {
        id: "nav_chat",
        title: "对话",
        subtitle: "与 Silan 协同沟通",
        icon: "message-square",
        shortcut: "⌘1",
        keywords: "对话 协同 chat",
        onSelect: () => runAndCloseCmd(() => onSelectPrimaryTab("chat")),
      },
      {
        id: "nav_feed",
        title: "今日",
        subtitle: "今日待办、随笔与日程",
        icon: "calendar",
        shortcut: "⌘2",
        keywords: "今日 计划 today feed",
        onSelect: () => runAndCloseCmd(() => onSelectPrimaryTab("feed")),
      },
      {
        id: "nav_memory",
        title: "文档",
        subtitle: "全部文档与纸面阅读",
        icon: "book-open",
        shortcut: "⌘3",
        keywords: "文档 笔记 docs memory",
        onSelect: () => runAndCloseCmd(() => onSelectPrimaryTab("memory")),
      },
      {
        id: "nav_spaces",
        title: "空间",
        subtitle: "个人空间、协作与无边画布",
        icon: "layers",
        shortcut: "⌘4",
        keywords: "空间 画布 spaces canvas",
        onSelect: () => runAndCloseCmd(() => onSelectPrimaryTab("spaces")),
      },
      {
        id: "nav_tasks",
        title: "设置",
        subtitle: "外观、记忆、权限与设备",
        icon: "shield-check",
        shortcut: "⌘5",
        keywords: "设置 记忆 权限 设备 settings tasks",
        onSelect: () => runAndCloseCmd(() => onSelectPrimaryTab("tasks")),
      },
    ];

    const noteEntries: CommandEntry[] = Object.values(notes).map((note) => ({
      id: `note_${note.id}`,
      title: note.title,
      subtitle: `文档 · ${note.updatedAtLabel}`,
      icon: "file-text",
      keywords: `笔记 文档 note ${note.title}`,
      onSelect: () => runAndCloseCmd(() => onOpenNoteById(note.id)),
    }));

    const threadEntries: CommandEntry[] = threads.map((thread) => ({
      id: `thread_${thread.id}`,
      title: thread.title,
      subtitle: thread.updatedLabel,
      icon: "message-square",
      keywords: `对话 thread ${thread.title}`,
      onSelect: () => runAndCloseCmd(() => onSelectThread(thread.id)),
    }));

    const spaceEntries: CommandEntry[] = spaces.map((space) => ({
      id: `space_${space.id}`,
      title: space.name,
      subtitle: space.kind === "shared" ? `共享空间 · ${space.members.length} 人` : "个人私人空间",
      icon: space.kind === "shared" ? "layers" : "folder",
      keywords: `空间 space ${space.name} ${space.description}`,
      onSelect: () => runAndCloseCmd(() => onSelectSpace(space.id)),
    }));

    const rawGroups: CommandGroupBucket[] = [
      { value: "快捷操作", items: quickActions },
      { value: "动态笔记", items: noteEntries },
      { value: "最近对话", items: threadEntries },
      { value: "空间切换", items: spaceEntries },
      { value: "工作区视图", items: viewEntries },
    ];

    return rawGroups
      .map((group) => ({
        value: group.value,
        items: group.items.filter((item) => {
          if (!q) return true;
          return (
            item.title.toLowerCase().includes(q) ||
            (item.subtitle?.toLowerCase().includes(q) ?? false) ||
            item.keywords.toLowerCase().includes(q)
          );
        }),
      }))
      .filter((g) => g.items.length > 0);
  }, [
    cmdQuery,
    isOfflineDemo,
    notes,
    threads,
    spaces,
    onNewSidechat,
    onToggleRightWorkbench,
    onTriggerSampleConflict,
    onOpenSettings,
    onSelectPrimaryTab,
    onOpenNoteById,
    onSelectThread,
    onSelectSpace,
  ]);

  const handleAuthSubmit = async () => {
    if (!tokenDraft.trim()) return;
    setAuthSubmitting(true);
    try {
      const ok = await onSubmitAuthToken(tokenDraft.trim());
      if (ok) {
        setTokenDraft("");
      }
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleCreateSpaceSubmit = async () => {
    const trimmed = newSpaceName.trim();
    if (!trimmed) return;
    setCreatingSpace(true);
    try {
      const ok = await onCreatePersonalSpace({
        name: trimmed,
        description: newSpaceDesc.trim() || undefined,
      });
      if (ok) {
        setNewSpaceName("");
        setNewSpaceDesc("");
        onCloseCreateSpace();
      }
    } finally {
      setCreatingSpace(false);
    }
  };

  return (
    <>
      {/* 1. Global coss CommandDialog (⌘K) */}
      <CommandDialog
        open={commandPaletteOpen}
        onOpenChange={(open) => {
          if (!open) {
            setCmdQuery("");
            onCloseCommandPalette();
          }
        }}
      >
        <CommandDialogPopup
          aria-label="快捷指令与全局检索"
          data-command-palette=""
          className="overflow-hidden"
        >
          <Command items={commandGroups} value={cmdQuery} onValueChange={setCmdQuery}>
            <CommandInput
              aria-label="搜索快捷指令"
              placeholder="搜索对话、动态笔记、空间或快捷指令…"
              className="relative z-10"
            />
            <CommandPanel className="relative z-10 max-h-80 overflow-y-auto">
              <CommandEmpty>没有找到匹配结果，试试输入笔记名称、空间名或「新建对话」。</CommandEmpty>
              <CommandList>
                {(group: CommandGroupBucket) => (
                  <CommandGroup key={group.value} items={group.items}>
                    <CommandGroupLabel>{group.value}</CommandGroupLabel>
                    {group.items.map((item) => (
                      <CommandItem
                        key={item.id}
                        value={`${item.title} ${item.subtitle ?? ""}`}
                        onClick={item.onSelect}
                        className="items-center gap-2.5 px-3 py-2"
                      >
                        <Icon
                          name={item.icon}
                          size="xs"
                          className="shrink-0 text-muted-foreground"
                        />
                        <div className="flex min-w-0 flex-1 flex-col">
                          <span className="truncate text-[13px] font-medium text-foreground">
                            {item.title}
                          </span>
                          {item.subtitle ? (
                            <span className="truncate text-[11.5px] text-muted-foreground">
                              {item.subtitle}
                            </span>
                          ) : null}
                        </div>
                        {item.shortcut ? (
                          <CommandShortcut>{item.shortcut}</CommandShortcut>
                        ) : null}
                      </CommandItem>
                    ))}
                  </CommandGroup>
                )}
              </CommandList>
            </CommandPanel>
            <CommandFooter className="relative z-10 bg-card/95 text-muted-foreground">
              <span className="inline-flex items-center gap-3">
                <span className="inline-flex items-center gap-1">
                  <Kbd>↑</Kbd>
                  <Kbd>↓</Kbd>
                  <span>选择</span>
                </span>
                <span className="inline-flex items-center gap-1">
                  <Kbd>↵</Kbd>
                  <span>打开</span>
                </span>
              </span>
              <span className="inline-flex items-center gap-1">
                <Kbd>Esc</Kbd>
                <span>关闭</span>
              </span>
            </CommandFooter>
          </Command>
        </CommandDialogPopup>
      </CommandDialog>

      {/* 2. Settings, Theme/Accent & Authorized Devices Dialog */}
      <Dialog.Root
        open={settingsOpen}
        onOpenChange={(open) => {
          if (!open) onCloseSettings();
        }}
      >
        <Dialog.Portal>
          <Dialog.Content aria-label="偏好设置与已授权设备" data-settings-dialog="">
            <Dialog.Header>
              <div>
                <Dialog.Title>偏好与设备</Dialog.Title>
                <Dialog.Description>
                  外观明暗、强调色、动效偏好、已授权个人设备与本机连接状态。
                </Dialog.Description>
              </div>
            </Dialog.Header>
            <Dialog.Body className="min-h-0 flex-1 overflow-y-auto pr-1">
              <div className="flex flex-col gap-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <span className="text-sm font-medium text-foreground">外观主题</span>
                  <SegmentedControl
                    variant="floating"
                    size="sm"
                    value={theme}
                    onValueChange={(val) => onThemeChange(val === "dark" ? "dark" : "light")}
                    aria-label="外观主题"
                  >
                    <SegmentedControl.Item value="light">浅色纸面</SegmentedControl.Item>
                    <SegmentedControl.Item value="dark">深邃炭黑</SegmentedControl.Item>
                  </SegmentedControl>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3">
                  <span className="text-sm font-medium text-foreground">微点缀色</span>
                  <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="切换微点缀色">
                    {SILAN_ACCENT_PRESETS.map((preset) => {
                      const active = accent === preset.id;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          aria-label={preset.name}
                          aria-pressed={active}
                          data-accent={preset.id}
                          onClick={() => onAccentChange(preset.id)}
                          className={`inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md border px-2 text-xs transition-colors ${
                            active
                              ? "border-border-strong bg-fill-active font-medium text-foreground"
                              : "border-border/70 bg-background text-muted-foreground hover:bg-accent hover:text-foreground"
                          }`}
                        >
                          <span
                            className="size-2.5 rounded-full bg-brand"
                            aria-hidden="true"
                          />
                          <span>{preset.name}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3">
                  <span className="text-sm font-medium text-foreground">界面动效</span>
                  <SegmentedControl
                    variant="floating"
                    size="sm"
                    value={motion}
                    onValueChange={(val) => onMotionChange(val === "reduced" ? "reduced" : "full")}
                    aria-label="界面动效偏好"
                  >
                    <SegmentedControl.Item value="full">自然过渡</SegmentedControl.Item>
                    <SegmentedControl.Item value="reduced">减弱动效</SegmentedControl.Item>
                  </SegmentedControl>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/75 bg-surface-subtle p-3.5">
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-medium text-foreground">本机工作区状态</div>
                    <div className="mt-0.5 text-xs text-muted-foreground">
                      {connectionMode === "live"
                        ? `已连接本机服务（当前身份：${sessionPrincipal ?? "本机用户"}）`
                        : connectionMessage ?? "离线体验模式，可随时接回本机服务"}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => void onRetryDaemonConnect()}
                    >
                      重新检查连接
                    </Button>
                    {connectionMode === "live" ? (
                      <Button size="sm" variant="ghost" onClick={onLogoutSession}>
                        锁定退出
                      </Button>
                    ) : null}
                  </div>
                </div>

                <AuthorizedDeviceListPanel
                  devices={devices}
                  recentlyRevokedReceipt={revokedDeviceReceipt}
                  onRequestRevokeDevice={onRevokeDevice}
                />

                {daemonClient ? (
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/75 bg-surface-subtle p-3.5">
                    <span className="text-xs font-medium text-foreground">跨设备中继与升级快照</span>
                    <div className="flex items-center gap-2">
                      <Button
                        size="sm"
                        variant={settingsExtraTab === "relay" ? "primary" : "secondary"}
                        data-settings-open-relay=""
                        onClick={() =>
                          setSettingsExtraTab((prev) => (prev === "relay" ? "none" : "relay"))
                        }
                      >
                        跨设备节点
                      </Button>
                      <Button
                        size="sm"
                        variant={settingsExtraTab === "backup" ? "primary" : "secondary"}
                        data-settings-open-backup=""
                        onClick={() =>
                          setSettingsExtraTab((prev) => (prev === "backup" ? "none" : "backup"))
                        }
                      >
                        数据保护与回退
                      </Button>
                    </div>
                  </div>
                ) : null}

                {daemonClient && settingsExtraTab === "relay" ? (
                  <Suspense
                    fallback={
                      <p className="text-xs text-muted-foreground">正在读取跨设备节点与中继状态…</p>
                    }
                  >
                    <CrossDeviceControlPanel
                      connectionMode={connectionMode}
                      daemonClient={daemonClient}
                      onShredded410={onShredded410}
                      activeSpaceId={activeSpaceId}
                      compact
                      onNotify={onNotify ?? (() => {})}
                    />
                  </Suspense>
                ) : null}

                {daemonClient && settingsExtraTab === "backup" ? (
                  <Suspense
                    fallback={
                      <p className="text-xs text-muted-foreground">正在读取升级前快照…</p>
                    }
                  >
                    <UpgradeRollbackPanel
                      connectionMode={connectionMode}
                      daemonClient={daemonClient}
                      onShredded410={onShredded410}
                      onNotify={onNotify ?? (() => {})}
                    />
                  </Suspense>
                ) : null}

                <div className="flex items-center justify-between gap-3 rounded-xl border border-border/75 bg-surface-subtle p-3.5 text-xs">
                  <span className="text-muted-foreground">智能体用量概览（仅在设置页展示）</span>
                  <Badge variant="outline" tone="neutral">
                    {spendSummaryMonthlyLabel}
                  </Badge>
                </div>
              </div>
            </Dialog.Body>
            <Dialog.Footer split className="shrink-0">
              <Button
                variant="ghost"
                onClick={() => {
                  onCloseSettings();
                  onSelectPrimaryTab("tasks");
                }}
              >
                模型密钥与完整设置
              </Button>
              <Button variant="secondary" onClick={onCloseSettings}>
                完成
              </Button>
            </Dialog.Footer>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      {/* 3. Quick Create Personal Space Dialog (from Sidebar space switcher) */}
      <Dialog.Root
        open={createSpaceOpen}
        onOpenChange={(open) => {
          if (!open) onCloseCreateSpace();
        }}
      >
        <Dialog.Portal>
          <Dialog.Content aria-label="新建个人空间" data-sidebar-create-space-dialog="">
            <Dialog.Header>
              <div>
                <Dialog.Title>新建个人空间</Dialog.Title>
                <Dialog.Description>
                  为一段独立的生活、学习或项目主题建立本机隔离空间，资料与记忆默认互不混杂。
                </Dialog.Description>
              </div>
            </Dialog.Header>
            <Dialog.Body>
              <div className="flex flex-col gap-3">
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="silan-quick-space-name" className="text-xs font-medium text-foreground">
                    空间名称
                  </label>
                  <Input
                    id="silan-quick-space-name"
                    size="sm"
                    value={newSpaceName}
                    onValueChange={setNewSpaceName}
                    placeholder="例如：书单与写作笔记"
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="silan-quick-space-desc" className="text-xs font-medium text-foreground">
                    空间简介（选填）
                  </label>
                  <Input
                    id="silan-quick-space-desc"
                    size="sm"
                    value={newSpaceDesc}
                    onValueChange={setNewSpaceDesc}
                    placeholder="简单写下这个空间用来装什么"
                  />
                </div>
              </div>
            </Dialog.Body>
            <Dialog.Footer split>
              <Button variant="secondary" onClick={onCloseCreateSpace}>
                取消
              </Button>
              <Button
                variant="primary"
                loading={creatingSpace}
                disabled={newSpaceName.trim().length === 0}
                onClick={() => void handleCreateSpaceSubmit()}
              >
                创建空间
              </Button>
            </Dialog.Footer>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      {/* 4. Irreversible Forget AlertDialog (Focus locked on Cancel) */}
      <IrreversibleForgetDialog
        open={forgetDialogSpace !== null}
        targetName={forgetDialogSpace?.name ?? ""}
        externalCopyBoundaryNote="已发送给外部联系人的消息或先前导出到其他应用的副本，不受此次清理影响。"
        onArchiveInstead={() => {
          if (forgetDialogSpace) onArchiveForgetSpace(forgetDialogSpace.id);
        }}
        onCancel={onCancelForgetSpace}
        onConfirmForget={() => {
          if (forgetDialogSpace) onConfirmForgetSpace(forgetDialogSpace.id);
        }}
      />

      {/* 5. Optional On-Demand Local Auth Dialog (when connecting from offline preview) */}
      <Dialog.Root
        open={authModalOpen}
        onOpenChange={(open) => {
          if (!open) onCloseAuthModal();
        }}
      >
        <Dialog.Portal>
          <Dialog.Content aria-label="连接本机工作区" data-auth-dialog="">
            <Dialog.Header>
              <div>
                <Dialog.Title>连接本机 Silan 工作区</Dialog.Title>
                <Dialog.Description data-auth-message="">
                  {connectionMessage ?? "输入本机访问口令后即可与你的真实空间和动态笔记实时同步。"}
                </Dialog.Description>
              </div>
            </Dialog.Header>
            <Dialog.Body>
              <SecretField
                value={tokenDraft}
                onValueChange={setTokenDraft}
                placeholder="输入本机访问口令…"
                allowCopy={false}
                aria-label="本机访问口令"
              />
            </Dialog.Body>
            <Dialog.Footer split>
              <Button variant="ghost" onClick={onCloseAuthModal}>
                继续离线预览
              </Button>
              <Button
                variant="primary"
                loading={authSubmitting}
                disabled={tokenDraft.trim().length === 0}
                onClick={() => void handleAuthSubmit()}
              >
                连接工作区
              </Button>
            </Dialog.Footer>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
}
