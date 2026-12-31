import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import type { Space } from "@silan/contracts";
import {
  Button,
  Dialog,
  Icon,
  Input,
  SegmentedControl,
  SelectField,
  Switch,
  type IconName,
} from "@silan/ui/components";
import { useLabMode } from "../lib/lab-mode.ts";
import { systemApi } from "../transport/system-api.ts";
import { AuthConnectionSettingsPanel } from "./AuthConnectionSettingsPanel.tsx";
import { BackupPrivacySettingsPanel } from "./BackupPrivacySettingsPanel.tsx";
import { ExecutionPolicySettingsCard } from "./ExecutionPolicySettingsCard.tsx";
import { ImeDevicesSettingsPanel } from "./ImeDevicesSettingsPanel.tsx";
import { ModelsRoutingSettingsPanel } from "./ModelsRoutingSettingsPanel.tsx";
import { VaultBudgetSettingsPanel } from "./VaultBudgetSettingsPanel.tsx";

const LazyConnectorsMcpPanel = lazy(() =>
  import("./ConnectorsMcpPanel.tsx").then((m) => ({ default: m.ConnectorsMcpPanel })),
);

export type SettingsCategory =
  | "models"
  | "auth"
  | "vault"
  | "connectors"
  | "devices"
  | "privacy"
  | "general";
export type SettingsTab = SettingsCategory | "model" | "shared" | "appearance";
export type ThemeChoice = "light" | "dark" | "system";

export interface SettingsDialogViewProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly activeSpace: Space | null;
  readonly spaces?: readonly Space[];
  readonly activeSpaceId?: string | null;
  readonly initialTab?: SettingsTab;
  readonly theme: ThemeChoice;
  readonly onThemeChange: (next: ThemeChoice) => void;
  readonly onMountFolder: (spaceId: string, folderPath: string) => Promise<void>;
  readonly onForgetSpace: (spaceId: string) => Promise<void>;
  readonly onSettingsSaved?: () => void;
  readonly onSpacesChanged?: () => void;
  readonly onLogout?: () => Promise<void>;
  readonly connectedDeviceLabel?: string | null;
  readonly onSwitchDevice?: () => void;
  readonly onSignOutCloud?: () => Promise<void>;
  readonly onToast: (msg: string) => void;
}

const SETTINGS_NAV_ITEMS: ReadonlyArray<{
  readonly value: SettingsCategory;
  readonly label: string;
  readonly icon: IconName;
}> = [
  { value: "models", label: "模型与服务", icon: "sparkles" },
  { value: "auth", label: "授权与连接", icon: "link" },
  { value: "vault", label: "费用与凭据", icon: "key" },
  { value: "connectors", label: "连接与扩展", icon: "wrench" },
  { value: "devices", label: "设备与配对", icon: "smartphone" },
  { value: "privacy", label: "隐私、权限与备份", icon: "shield" },
  { value: "general", label: "常规与外观", icon: "sliders" },
];

function normalizeSettingsTab(input?: SettingsTab): SettingsCategory {
  if (!input || input === "model" || input === "models") return "models";
  if (
    input === "auth" ||
    input === "vault" ||
    input === "connectors" ||
    input === "devices" ||
    input === "privacy"
  ) {
    return input;
  }
  if (input === "appearance" || input === "general") return "general";
  return "models";
}

function SettingsTabSkeleton({ label }: { readonly label: string }) {
  return (
    <div
      aria-label={label}
      className="min-h-[420px] h-full flex flex-col justify-start space-y-4 py-1"
    >
      <div className="h-6 w-40 rounded-sm bg-recessed" />
      <div className="h-24 w-full rounded-control bg-recessed" />
      <div className="h-24 w-full rounded-control bg-recessed" />
    </div>
  );
}

export function SettingsDialogView({
  open,
  onOpenChange,
  activeSpace,
  spaces,
  activeSpaceId,
  initialTab,
  theme,
  onThemeChange,
  onMountFolder,
  onForgetSpace,
  onSettingsSaved,
  onLogout,
  connectedDeviceLabel,
  onSwitchDevice,
  onSignOutCloud,
  onToast,
}: SettingsDialogViewProps) {
  const [labMode, setLabMode] = useLabMode();
  const [category, setCategory] = useState<SettingsCategory>(() => normalizeSettingsTab(initialTab));
  const [secretsRefreshTick, setSecretsRefreshTick] = useState(0);

  const [mountPath, setMountPath] = useState("");
  const [confirmForget, setConfirmForget] = useState(false);
  const [confirmLock, setConfirmLock] = useState(false);
  const [lockingSystem, setLockingSystem] = useState(false);

  useEffect(() => {
    if (open && initialTab) setCategory(normalizeSettingsTab(initialTab));
  }, [open, initialTab]);

  useEffect(() => {
    if (!open) return;
    setConfirmForget(false);
    setConfirmLock(false);
  }, [open]);

  const resolvedSpaces = useMemo(
    () => (spaces && spaces.length > 0 ? spaces : activeSpace ? [activeSpace] : []),
    [spaces, activeSpace],
  );
  const resolvedActiveSpaceId = activeSpaceId ?? activeSpace?.id ?? null;

  const handleLockSystem = async () => {
    setLockingSystem(true);
    try {
      const res = await systemApi.lockSystem();
      setConfirmLock(false);
      onToast(`已锁定工作区（锁定版本 #${res.lockEpoch}）`);
    } catch (err) {
      onToast(`锁定失败：${err instanceof Error ? err.message : "未知错误"}`);
    } finally {
      setLockingSystem(false);
    }
  };

  const activeNavItem =
    SETTINGS_NAV_ITEMS.find((item) => item.value === category) ?? SETTINGS_NAV_ITEMS[0]!;

  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="设置" size="settings" hideHeader>
      <div className="flex-1 min-h-0 h-full flex flex-col sm:flex-row overflow-hidden">
        {/* Headerless Flush Left Vertical Navigation Rail (184px) */}
        <nav
          aria-label="设置分类"
          className="hidden sm:flex sm:flex-col sm:justify-between sm:w-[184px] sm:shrink-0 bg-inspector border-r border-hairline p-3 overflow-y-auto select-none"
        >
          <div className="space-y-1">
            <div className="px-2.5 pb-1.5 text-micro font-medium text-ink-muted">设置</div>
            {SETTINGS_NAV_ITEMS.map((item) => {
              const active = category === item.value;
              return (
                <button
                  key={item.value}
                  type="button"
                  aria-current={active ? "page" : undefined}
                  onClick={() => setCategory(item.value)}
                  className={`w-full h-8 px-2.5 rounded-sm flex items-center gap-2 text-caption whitespace-nowrap transition-colors cursor-pointer ${
                    active
                      ? "bg-nav-active text-ink font-medium"
                      : "text-ink-secondary hover:text-ink hover:bg-nav-hover"
                  }`}
                >
                  <Icon
                    name={item.icon}
                    size="sm"
                    className={active ? "text-ink shrink-0" : "text-ink-muted shrink-0"}
                  />
                  <span className="truncate">{item.label}</span>
                </button>
              );
            })}
          </div>
        </nav>

        {/* Right Pane: Sticky Section Header with [×] + Independent Scroll Body */}
        <div className="flex-1 min-w-0 min-h-0 flex flex-col bg-surface overflow-hidden">
          <div className="h-11 px-4 sm:px-6 border-b border-hairline flex items-center justify-between gap-3 shrink-0 bg-surface">
            <div className="hidden sm:block text-ui font-semibold text-ink">
              {activeNavItem.label}
            </div>
            <div className="sm:hidden flex-1 min-w-0">
              <SelectField
                ariaLabel="选择设置分类"
                value={category}
                onValueChange={(next) => setCategory(next as SettingsCategory)}
                options={SETTINGS_NAV_ITEMS.map((item) => ({
                  value: item.value,
                  label: item.label,
                }))}
                leading={
                  <Icon name={activeNavItem.icon} size="sm" className="text-ink-secondary" />
                }
              />
            </div>
            <Button
              variant="ghost"
              size="iconSm"
              aria-label="关闭"
              onClick={() => onOpenChange(false)}
            >
              <Icon name="x" size="sm" />
            </Button>
          </div>

          <div
            data-testid="settings-content-pane"
            className="flex-1 min-w-0 min-h-0 overflow-y-auto [scrollbar-gutter:stable] py-5 px-4 sm:px-6 space-y-6"
          >
            {category === "models" ? (
              <ModelsRoutingSettingsPanel
                open={open && category === "models"}
                activeSpace={activeSpace}
                refreshTick={secretsRefreshTick}
                onSettingsSaved={onSettingsSaved}
                onToast={onToast}
              />
            ) : null}

            {category === "auth" ? (
              <AuthConnectionSettingsPanel
                open={open && category === "auth"}
                connectedDeviceLabel={connectedDeviceLabel}
                onSwitchDevice={onSwitchDevice}
                onSignOutCloud={onSignOutCloud}
                onLogout={onLogout}
                onCloseDialog={() => onOpenChange(false)}
                onToast={onToast}
              />
            ) : null}

            {category === "vault" ? (
              <VaultBudgetSettingsPanel
                open={open && category === "vault"}
                activeSpace={activeSpace}
                labMode={labMode}
                onSecretsChanged={() => {
                  setSecretsRefreshTick((v) => v + 1);
                  onSettingsSaved?.();
                }}
                onToast={onToast}
              />
            ) : null}

            {category === "connectors" ? (
              <Suspense fallback={<SettingsTabSkeleton label="正在载入连接与扩展" />}>
                <LazyConnectorsMcpPanel
                  spaces={resolvedSpaces}
                  activeSpaceId={resolvedActiveSpaceId}
                  open={open && category === "connectors"}
                  labMode={labMode}
                  onToast={onToast}
                />
              </Suspense>
            ) : null}

            {category === "devices" ? (
              <ImeDevicesSettingsPanel
                open={open && category === "devices"}
                activeSpace={activeSpace}
                onToast={onToast}
              />
            ) : null}

            {category === "privacy" ? (
              <div className="space-y-6">
                <ExecutionPolicySettingsCard
                  open={open && category === "privacy"}
                  onToast={onToast}
                />

                <div className="rounded-card border border-hairline bg-surface divide-y divide-hairline">
                  <section
                    aria-label="立即锁定工作区"
                    className="px-4 py-3 flex flex-wrap items-center justify-between gap-4"
                  >
                    <div>
                      <div className="text-caption font-medium text-ink">立即锁定工作区</div>
                      <div className="text-micro text-ink-muted mt-0.5">
                        清除内存中的解密密钥，锁定后需重新解锁。
                      </div>
                    </div>
                    {!confirmLock ? (
                      <Button variant="secondary" size="xs" onClick={() => setConfirmLock(true)}>
                        <Icon name="lock" size="sm" />
                        立即锁定
                      </Button>
                    ) : (
                      <div className="flex items-center gap-2">
                        <Button
                          variant="danger"
                          size="xs"
                          disabled={lockingSystem}
                          onClick={() => void handleLockSystem()}
                        >
                          {lockingSystem ? "锁定中…" : "确认锁定"}
                        </Button>
                        <Button variant="ghost" size="xs" onClick={() => setConfirmLock(false)}>
                          取消
                        </Button>
                      </div>
                    )}
                  </section>

                  {activeSpace ? (
                    <section
                      aria-label="彻底遗忘当前空间"
                      className="px-4 py-3 flex flex-wrap items-center justify-between gap-4"
                    >
                      <div>
                        <div className="text-caption font-medium text-danger">
                          彻底遗忘当前空间
                        </div>
                        <div className="text-micro text-ink-muted mt-0.5">
                          销毁「{activeSpace.name}」的加密密钥并清除关联记忆，不可恢复。
                        </div>
                      </div>
                      {!confirmForget ? (
                        <Button variant="danger" size="xs" onClick={() => setConfirmForget(true)}>
                          <Icon name="trash" size="sm" />
                          彻底遗忘
                        </Button>
                      ) : (
                        <div className="flex items-center gap-2">
                          <Button
                            variant="danger"
                            size="xs"
                            onClick={() =>
                              void onForgetSpace(activeSpace.id).then(() => {
                                setConfirmForget(false);
                                onOpenChange(false);
                              })
                            }
                          >
                            确认彻底销毁
                          </Button>
                          <Button variant="ghost" size="xs" onClick={() => setConfirmForget(false)}>
                            取消
                          </Button>
                        </div>
                      )}
                    </section>
                  ) : null}
                </div>

                <BackupPrivacySettingsPanel
                  open={open && category === "privacy"}
                  labMode={labMode}
                  onToast={onToast}
                />
              </div>
            ) : null}

            {category === "general" ? (
              <div className="space-y-4">
                <div className="rounded-card border border-hairline bg-surface divide-y divide-hairline">
                  <div className="px-4 py-3 flex flex-wrap items-center justify-between gap-4">
                    <div className="text-caption font-medium text-ink">外观主题</div>
                    <SegmentedControl
                      ariaLabel="外观主题选择"
                      value={theme}
                      onValueChange={onThemeChange}
                      options={[
                        { value: "light", label: "浅色" },
                        { value: "dark", label: "深色" },
                        { value: "system", label: "跟随系统" },
                      ]}
                    />
                  </div>

                  <div className="px-4 py-3 flex items-center justify-between gap-4">
                    <div className="min-w-0 space-y-0.5">
                      <div className="text-caption font-medium text-ink">实验室与高级功能</div>
                      <p className="text-micro text-ink-muted">演化、联邦与实验开关</p>
                    </div>
                    <Switch
                      ariaLabel="实验室与高级功能"
                      checked={labMode}
                      onCheckedChange={(next) => {
                        setLabMode(next);
                        onToast(next ? "已开启实验室与高级功能" : "已关闭实验室与高级功能");
                      }}
                    />
                  </div>

                  {activeSpace ? (
                    <div className="px-4 py-3 space-y-2">
                      <div className="text-caption font-medium text-ink">
                        关联本地文件夹到「{activeSpace.name}」
                      </div>
                      <div className="flex items-center gap-2">
                        <div className="flex-1 min-w-0">
                          <Input
                            size="sm"
                            variant="surface"
                            aria-label="本地文件夹绝对路径"
                            prefixIcon="folder"
                            value={mountPath}
                            onValueChange={setMountPath}
                            placeholder="例如 /Users/you/Documents/Project"
                          />
                        </div>
                        <Button
                          variant="secondary"
                          size="xs"
                          disabled={!mountPath.trim()}
                          onClick={() => {
                            const t = mountPath.trim();
                            if (t) {
                              void onMountFolder(activeSpace.id, t).then(() => setMountPath(""));
                            }
                          }}
                        >
                          关联文件夹
                        </Button>
                      </div>
                    </div>
                  ) : null}

                  {connectedDeviceLabel && onSwitchDevice ? (
                    <div className="px-4 py-3 flex flex-wrap items-center justify-between gap-4">
                      <div className="min-w-0">
                        <div className="text-caption font-medium text-ink">当前连接设备</div>
                        <p className="text-micro text-ink-muted mt-0.5 truncate">
                          {connectedDeviceLabel}
                        </p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <Button
                          variant="secondary"
                          size="xs"
                          onClick={() => {
                            onOpenChange(false);
                            onSwitchDevice();
                          }}
                        >
                          切换设备
                        </Button>
                        {onSignOutCloud ? (
                          <Button
                            variant="ghost"
                            size="xs"
                            onClick={() => {
                              onOpenChange(false);
                              void onSignOutCloud();
                            }}
                          >
                            退出账号
                          </Button>
                        ) : null}
                      </div>
                    </div>
                  ) : null}

                  {onLogout && !onSignOutCloud ? (
                    <div className="px-4 py-3 flex flex-wrap items-center justify-between gap-4">
                      <div className="text-caption font-medium text-ink">当前浏览器会话</div>
                      <Button variant="secondary" size="xs" onClick={() => void onLogout()}>
                        退出登录
                      </Button>
                    </div>
                  ) : null}
                </div>
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </Dialog>
  );
}
