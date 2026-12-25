import { Suspense, lazy, useMemo, useState } from "react";
import {
  AuthorizedDeviceListPanel,
  Badge,
  Button,
  Dialog,
  Icon,
  Input,
  IrreversibleForgetDialog,
  Kbd,
  ListRow,
  SegmentedControl,
  type AuthorizedDeviceItem,
  type RevokedDeviceReceipt,
} from "@silan/ui";
import type { MotionMode, ThemeMode } from "@silan/ui/foundation";
import type { SilanDaemonClient } from "../transport/daemon-client.ts";
import type { W3bShredded410Handler } from "../transport/w3b-client.ts";
import type {
  ConnectionMode,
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

export interface OverlaysAndModalsProps {
  isOfflineDemo: boolean;
  daemonClient?: SilanDaemonClient;
  onShredded410?: W3bShredded410Handler;
  activeSpaceId?: string;
  onNotify?: (message: string) => void;
  commandPaletteOpen: boolean;
  settingsOpen: boolean;
  authModalOpen: boolean;
  forgetDialogSpace: WorkbenchSpaceItem | null;
  connectionMode: ConnectionMode;
  connectionMessage: string | null;
  sessionPrincipal: string | null;
  theme: ThemeMode;
  motion: MotionMode;
  threads: readonly WorkbenchThreadItem[];
  spaces: readonly WorkbenchSpaceItem[];
  devices: readonly AuthorizedDeviceItem[];
  revokedDeviceReceipt: RevokedDeviceReceipt | null;
  spendSummaryMonthlyLabel: string;
  onCloseCommandPalette: () => void;
  onCloseSettings: () => void;
  onCloseAuthModal: () => void;
  onSelectThread: (threadId: string) => void;
  onSelectSpace: (spaceId: string) => void;
  onNewSidechat: () => void;
  onToggleRightWorkbench: () => void;
  onTriggerSampleConflict: () => void;
  onOpenSettings: () => void;
  onThemeChange: (theme: ThemeMode) => void;
  onMotionChange: (motion: MotionMode) => void;
  onRevokeDevice: (deviceId: string) => void;
  onArchiveForgetSpace: (spaceId: string) => void;
  onConfirmForgetSpace: (spaceId: string) => void;
  onCancelForgetSpace: () => void;
  onSubmitAuthToken: (token: string) => Promise<boolean>;
  onRetryDaemonConnect: () => Promise<boolean>;
}

/**
 * Global overlays & dialogs:
 * - Cmd+K command palette (fast thread/space switching & workbench actions)
 * - Settings & Authorized Devices dialog (Theme/Motion toggles, AuthorizedDeviceListPanel, Settings-only spend summary)
 * - IrreversibleForgetDialog (focus locked on Cancel, reversible Archive escape, external copy disclaimer)
 * - Graceful Local Auth / Connection dialog (cold-start login without white-screen crash)
 */
export function OverlaysAndModals({
  isOfflineDemo,
  daemonClient,
  onShredded410,
  activeSpaceId,
  onNotify,
  commandPaletteOpen,
  settingsOpen,
  authModalOpen,
  forgetDialogSpace,
  connectionMode,
  connectionMessage,
  sessionPrincipal,
  theme,
  motion,
  threads,
  spaces,
  devices,
  revokedDeviceReceipt,
  spendSummaryMonthlyLabel,
  onCloseCommandPalette,
  onCloseSettings,
  onCloseAuthModal,
  onSelectThread,
  onSelectSpace,
  onNewSidechat,
  onToggleRightWorkbench,
  onTriggerSampleConflict,
  onOpenSettings,
  onThemeChange,
  onMotionChange,
  onRevokeDevice,
  onArchiveForgetSpace,
  onConfirmForgetSpace,
  onCancelForgetSpace,
  onSubmitAuthToken,
  onRetryDaemonConnect,
}: OverlaysAndModalsProps) {
  const [cmdQuery, setCmdQuery] = useState("");
  const [tokenDraft, setTokenDraft] = useState("");
  const [authSubmitting, setAuthSubmitting] = useState(false);
  const [settingsExtraTab, setSettingsExtraTab] = useState<"none" | "relay" | "backup">("none");

  const normalizedQuery = cmdQuery.trim().toLowerCase();

  const matchingThreads = useMemo(
    () =>
      threads.filter((t) =>
        normalizedQuery.length === 0 ? true : t.title.toLowerCase().includes(normalizedQuery),
      ),
    [threads, normalizedQuery],
  );

  const matchingSpaces = useMemo(
    () =>
      spaces.filter((s) =>
        normalizedQuery.length === 0 ? true : s.name.toLowerCase().includes(normalizedQuery),
      ),
    [spaces, normalizedQuery],
  );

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

  return (
    <>
      {/* 1. Cmd+K Command Palette */}
      <Dialog.Root
        open={commandPaletteOpen}
        onOpenChange={(open) => {
          if (!open) {
            setCmdQuery("");
            onCloseCommandPalette();
          }
        }}
      >
        <Dialog.Portal>
          <Dialog.Content aria-label="快捷指令与跳转" data-command-palette="">
            <Dialog.Header>
              <div>
                <Dialog.Title>快捷指令</Dialog.Title>
                <Dialog.Description>快速切换对话、空间或展开右侧工作台。</Dialog.Description>
              </div>
            </Dialog.Header>
            <Dialog.Body>
              <div className="wb-settings-grid">
                <Input
                  value={cmdQuery}
                  onValueChange={setCmdQuery}
                  placeholder="搜索对话、空间或动作…"
                  leading={<Icon name="search" size="xs" />}
                  clearable
                  aria-label="搜索快捷指令"
                />

                <div className="wb-cmdk-list" role="list" aria-label="匹配项目">
                  <div role="listitem">
                    <ListRow
                      surface="plain"
                      density="compact"
                      onSelect={() => {
                        onNewSidechat();
                        onCloseCommandPalette();
                      }}
                    >
                      <ListRow.Leading>
                        <Icon name="plus" size="xs" />
                      </ListRow.Leading>
                      <ListRow.Title>新建独立支线对话</ListRow.Title>
                      <ListRow.Trail>
                        <ListRow.Meta>
                          <Kbd>⌘N</Kbd>
                        </ListRow.Meta>
                      </ListRow.Trail>
                    </ListRow>
                  </div>

                  <div role="listitem">
                    <ListRow
                      surface="plain"
                      density="compact"
                      onSelect={() => {
                        onToggleRightWorkbench();
                        onCloseCommandPalette();
                      }}
                    >
                      <ListRow.Leading>
                        <Icon name="panel-right" size="xs" />
                      </ListRow.Leading>
                      <ListRow.Title>展开或收起右侧工作台</ListRow.Title>
                      <ListRow.Trail>
                        <ListRow.Meta>
                          <Kbd>⌘.</Kbd>
                        </ListRow.Meta>
                      </ListRow.Trail>
                    </ListRow>
                  </div>

                  {isOfflineDemo ? (
                    <div role="listitem">
                      <ListRow
                        surface="plain"
                        density="compact"
                        onSelect={() => {
                          onTriggerSampleConflict();
                          onCloseCommandPalette();
                        }}
                      >
                        <ListRow.Leading>
                          <Icon name="git-compare" size="xs" />
                        </ListRow.Leading>
                        <ListRow.Title>演练共写双版本合并</ListRow.Title>
                      </ListRow>
                    </div>
                  ) : null}

                  <div role="listitem">
                    <ListRow
                      surface="plain"
                      density="compact"
                      onSelect={() => {
                        onCloseCommandPalette();
                        onOpenSettings();
                      }}
                    >
                      <ListRow.Leading>
                        <Icon name="settings" size="xs" />
                      </ListRow.Leading>
                      <ListRow.Title>打开偏好设置与已授权设备</ListRow.Title>
                    </ListRow>
                  </div>

                  {matchingThreads.map((thread) => (
                    <div key={thread.id} role="listitem">
                      <ListRow
                        surface="plain"
                        density="compact"
                        onSelect={() => {
                          onSelectThread(thread.id);
                          onCloseCommandPalette();
                        }}
                      >
                        <ListRow.Leading>
                          <Icon name="message-square" size="xs" />
                        </ListRow.Leading>
                        <ListRow.Title>{thread.title}</ListRow.Title>
                        <ListRow.Trail>
                          <ListRow.Meta>
                            <Badge variant="outline">{thread.updatedLabel}</Badge>
                          </ListRow.Meta>
                        </ListRow.Trail>
                      </ListRow>
                    </div>
                  ))}

                  {matchingSpaces.map((space) => (
                    <div key={space.id} role="listitem">
                      <ListRow
                        surface="plain"
                        density="compact"
                        onSelect={() => {
                          onSelectSpace(space.id);
                          onCloseCommandPalette();
                        }}
                      >
                        <ListRow.Leading>
                          <Icon name="folder" size="xs" />
                        </ListRow.Leading>
                        <ListRow.Title>空间 · {space.name}</ListRow.Title>
                      </ListRow>
                    </div>
                  ))}
                </div>
              </div>
            </Dialog.Body>
            <Dialog.Footer>
              <Button variant="secondary" onClick={onCloseCommandPalette}>
                关闭
              </Button>
            </Dialog.Footer>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      {/* 2. Settings, Devices & Theme/Motion Dialog */}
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
                  界面外观、动效偏好、已授权个人设备与本机连接状态。
                </Dialog.Description>
              </div>
            </Dialog.Header>
            <Dialog.Body>
              <div className="wb-settings-grid">
                <div className="wb-settings-row">
                  <span>外观主题</span>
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

                <div className="wb-settings-row">
                  <span>界面动效</span>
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

                <div className="wb-subtle-box">
                  <div className="wb-settings-row">
                    <div>
                      <div className="wb-surface-title">本机工作区状态</div>
                      <div className="wb-ctx-note">
                        {connectionMode === "live"
                          ? `已连接本机服务（当前身份：${sessionPrincipal ?? "本机用户"}）`
                          : connectionMessage ?? "离线体验模式，可随时接回本机服务"}
                      </div>
                    </div>
                    <Button size="sm" variant="secondary" onClick={() => void onRetryDaemonConnect()}>
                      重新检查连接
                    </Button>
                  </div>
                </div>

                <AuthorizedDeviceListPanel
                  devices={devices}
                  recentlyRevokedReceipt={revokedDeviceReceipt}
                  onRequestRevokeDevice={onRevokeDevice}
                />

                {daemonClient ? (
                  <div className="wb-subtle-box">
                    <div className="wb-settings-row">
                      <span>跨设备中继与升级快照</span>
                      <div className="w3b-action-group">
                        <Button
                          size="sm"
                          variant={settingsExtraTab === "relay" ? "primary" : "secondary"}
                          data-settings-open-relay=""
                          onClick={() => setSettingsExtraTab((prev) => (prev === "relay" ? "none" : "relay"))}
                        >
                          跨设备节点
                        </Button>
                        <Button
                          size="sm"
                          variant={settingsExtraTab === "backup" ? "primary" : "secondary"}
                          data-settings-open-backup=""
                          onClick={() => setSettingsExtraTab((prev) => (prev === "backup" ? "none" : "backup"))}
                        >
                          数据保护与回退
                        </Button>
                      </div>
                    </div>
                  </div>
                ) : null}

                {daemonClient && settingsExtraTab === "relay" ? (
                  <Suspense fallback={<p className="w3a-muted">正在读取跨设备节点与中继状态…</p>}>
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
                  <Suspense fallback={<p className="w3a-muted">正在读取升级前快照…</p>}>
                    <UpgradeRollbackPanel
                      connectionMode={connectionMode}
                      daemonClient={daemonClient}
                      onShredded410={onShredded410}
                      onNotify={onNotify ?? (() => {})}
                    />
                  </Suspense>
                ) : null}

                {/* Model spend stays exclusively in Settings, never in daily collaboration cards */}
                <div className="wb-subtle-box">
                  <div className="wb-settings-row">
                    <span className="wb-ctx-note">智能体用量概览（仅在设置页展示）</span>
                    <span className="wb-ctx-tabular">{spendSummaryMonthlyLabel}</span>
                  </div>
                </div>
              </div>
            </Dialog.Body>
            <Dialog.Footer>
              <Button variant="secondary" onClick={onCloseSettings}>
                完成
              </Button>
            </Dialog.Footer>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      {/* 3. Irreversible Forget AlertDialog (Focus locked on Cancel) */}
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

      {/* 4. Graceful Cold-Start Local Auth Dialog */}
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
              <Input
                type="password"
                value={tokenDraft}
                onValueChange={setTokenDraft}
                placeholder="输入本机访问口令"
                aria-label="本机访问口令"
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void handleAuthSubmit();
                  }
                }}
              />
            </Dialog.Body>
            <Dialog.Footer split>
              <Button variant="ghost" onClick={onCloseAuthModal}>
                先用离线预览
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
