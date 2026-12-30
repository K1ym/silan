import { useEffect, useState } from "react";
import type { RuntimeModelSettings, Space } from "@silan/contracts";
import { Button, Dialog, Icon, SegmentedControl, SelectField } from "@silan/ui";
import {
  silanApi,
  type ModelCatalogEntry,
  type PrivacyDeviceView,
} from "../transport/api.ts";

type SettingsTab = "model" | "privacy" | "appearance";

export type ThemeChoice = "light" | "dark" | "system";

export interface SettingsDialogViewProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly activeSpace: Space | null;
  readonly theme: ThemeChoice;
  readonly onThemeChange: (next: ThemeChoice) => void;
  readonly onMountFolder: (spaceId: string, folderPath: string) => Promise<void>;
  readonly onForgetSpace: (spaceId: string) => Promise<void>;
  readonly onLogout?: () => Promise<void>;
  readonly onToast: (msg: string) => void;
}

const PROVIDER_SECRET_NAMES: Readonly<Record<string, string>> = {
  openai: "OPENAI_API_KEY",
  anthropic: "ANTHROPIC_API_KEY",
  google: "GEMINI_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
  deepseek: "DEEPSEEK_API_KEY",
  xai: "XAI_API_KEY",
  groq: "GROQ_API_KEY",
  mistral: "MISTRAL_API_KEY",
};

const PROVIDER_OPTIONS = [
  { id: "openai", label: "OpenAI" },
  { id: "anthropic", label: "Anthropic" },
  { id: "google", label: "Google Gemini" },
  { id: "deepseek", label: "DeepSeek" },
  { id: "openrouter", label: "OpenRouter" },
] as const;

function formatConnectionState(state: PrivacyDeviceView["liveConnectionState"]): string {
  if (state === "direct_ws_connected") return "直连在线";
  if (state === "not_connected") return "未连接";
  return "无法观测实时连接";
}

function formatAuthStatus(status: PrivacyDeviceView["authorizationStatus"]): string {
  if (status === "active") return "授权有效";
  if (status === "revoked") return "已吊销";
  if (status === "expired") return "已过期";
  return "未启用";
}

export function SettingsDialogView({
  open,
  onOpenChange,
  activeSpace,
  theme,
  onThemeChange,
  onMountFolder,
  onForgetSpace,
  onLogout,
  onToast,
}: SettingsDialogViewProps) {
  const [tab, setTab] = useState<SettingsTab>("model");

  // Model & Vault
  const [settings, setSettings] = useState<RuntimeModelSettings | null>(null);
  const [catalog, setCatalog] = useState<ModelCatalogEntry[]>([]);
  const [secrets, setSecrets] = useState<Array<{ id: string; name: string; revoked: boolean }>>([]);
  const [provider, setProvider] = useState("openai");
  const [modelId, setModelId] = useState("");
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [savingModel, setSavingModel] = useState(false);

  // Privacy & Devices
  const [devices, setDevices] = useState<PrivacyDeviceView[]>([]);
  const [loadingDevices, setLoadingDevices] = useState(false);

  // Mount & Forget
  const [mountPath, setMountPath] = useState("");
  const [confirmForget, setConfirmForget] = useState(false);

  useEffect(() => {
    if (!open) return;
    setConfirmForget(false);
    void Promise.all([
      silanApi.getModelSettings().catch(() => null),
      silanApi.getModelCatalog(),
      silanApi.listSecrets(),
    ]).then(([ms, cat, secs]) => {
      if (ms?.settings) {
        setSettings(ms.settings);
        if (ms.settings.defaultProvider) setProvider(ms.settings.defaultProvider);
        if (ms.settings.defaultModelId) setModelId(ms.settings.defaultModelId);
      }
      setCatalog(cat);
      setSecrets(secs.filter((s) => !s.revoked));
    });
  }, [open]);

  useEffect(() => {
    if (!open || tab !== "privacy") return;
    setLoadingDevices(true);
    silanApi
      .getPrivacyDevices()
      .then(setDevices)
      .finally(() => setLoadingDevices(false));
  }, [open, tab]);

  const matchingModels = catalog.filter(
    (m) => m.providerFamily.toLowerCase() === provider.toLowerCase(),
  );
  const selectedCatalogModel = catalog.find(
    (m) => m.id === modelId || m.displayName === modelId,
  );
  const expectedSecretName = PROVIDER_SECRET_NAMES[provider] ?? `${provider.toUpperCase()}_API_KEY`;
  const hasStoredKey = secrets.some((s) => s.name.toUpperCase() === expectedSecretName);

  const handleSaveModelAndKey = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingModel(true);
    try {
      if (apiKeyInput.trim()) {
        await silanApi.storeSecret({
          name: expectedSecretName,
          value: apiKeyInput.trim(),
          spaceId: null,
        });
        setApiKeyInput("");
        const refreshedSecrets = await silanApi.listSecrets();
        setSecrets(refreshedSecrets.filter((s) => !s.revoked));
      }
      if (modelId.trim()) {
        const nextSettings: RuntimeModelSettings = {
          ...(settings ?? {
            defaultProvider: null,
            defaultModelId: null,
            defaultThinkingEffort: "medium",
            customGateways: [],
          }),
          defaultProvider: provider,
          defaultModelId: modelId.trim(),
        };
        await silanApi.saveModelSettings(nextSettings);
        setSettings(nextSettings);
      }
      onToast("模型与密钥配置已安全存入本机保险库");
    } catch (err) {
      onToast(`保存失败：${err instanceof Error ? err.message : "未知错误"}`);
    } finally {
      setSavingModel(false);
    }
  };

  const handleRevokeDevice = async (device: PrivacyDeviceView) => {
    try {
      await silanApi.revokePrivacyDevice(device);
      setDevices((prev) =>
        prev.map((d) =>
          d.entryKey === device.entryKey
            ? { ...d, authorizationStatus: "revoked", liveConnectionState: "not_connected" }
            : d,
        ),
      );
      onToast(`已吊销「${device.label}」的授权`);
    } catch (err) {
      onToast(`吊销失败：${err instanceof Error ? err.message : "未知错误"}`);
    }
  };

  const imeDevices = devices.filter((d) => d.role === "ime_session");
  const computeNodes = devices.filter((d) => d.role === "compute_node");

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="设置"
      subtitle="本机密钥仅存入加密保险库，前端不会读取或明文回显。"
      width="lg"
    >
      <div className="p-6 space-y-6">
        <SegmentedControl
          ariaLabel="设置分区"
          value={tab}
          onValueChange={setTab}
          options={[
            { value: "model", label: "模型与密钥" },
            { value: "privacy", label: "隐私与设备" },
            { value: "appearance", label: "外观与空间" },
          ]}
        />

        {tab === "model" ? (
          <form onSubmit={(e) => void handleSaveModelAndKey(e)} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-2">
                <span className="text-caption font-medium text-ink-secondary block">模型服务商</span>
                <SelectField
                  ariaLabel="模型服务商"
                  value={provider}
                  onValueChange={(nextP) => {
                    setProvider(nextP);
                    const first = catalog.find((c) => c.providerFamily.toLowerCase() === nextP);
                    if (first) setModelId(first.id);
                  }}
                  options={PROVIDER_OPTIONS.map((p) => ({ value: p.id, label: p.label }))}
                />
              </div>

              <label className="space-y-2 block">
                <span className="text-caption font-medium text-ink-secondary">默认模型</span>
                <input
                  list="silan-model-catalog-list"
                  value={modelId}
                  onChange={(e) => setModelId(e.target.value)}
                  placeholder="选择或输入模型名称"
                  className="w-full h-10 px-3 rounded-sm bg-recessed text-ui text-ink placeholder:text-ink-muted outline-none focus:ring-1 focus:ring-accent"
                />
                <datalist id="silan-model-catalog-list">
                  {matchingModels.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.displayName}
                    </option>
                  ))}
                </datalist>
              </label>
            </div>

            {/* Honest context window & pricing reference */}
            <div className="rounded-control bg-recessed px-4 py-3 text-micro text-ink-secondary flex flex-wrap items-center justify-between gap-2">
              <span>
                上下文窗口：
                {selectedCatalogModel?.contextWindow
                  ? `${Math.round(selectedCatalogModel.contextWindow / 1000)}K tokens`
                  : "以实际服务商为准"}
              </span>
              <span>
                参考费率：
                {selectedCatalogModel && selectedCatalogModel.pricePerMillionInputUsd !== null
                  ? `$${selectedCatalogModel.pricePerMillionInputUsd}/1M 输入`
                  : "费用未知"}
              </span>
            </div>

            <label className="space-y-2 block">
              <div className="flex items-center justify-between">
                <span className="text-caption font-medium text-ink-secondary">
                  服务商 API Key（将加密存入本机保险库）
                </span>
                <span className="text-micro text-ink-muted">
                  {hasStoredKey ? "已存入保险库" : "尚未配置"}
                </span>
              </div>
              <input
                type="password"
                value={apiKeyInput}
                onChange={(e) => setApiKeyInput(e.target.value)}
                placeholder={hasStoredKey ? "留空保持现有密钥，或输入新密钥覆盖" : "粘贴 API Key（仅加密写入本机）"}
                autoComplete="off"
                className="w-full h-10 px-3 rounded-control bg-recessed border border-hairline text-ui text-ink placeholder:text-ink-muted outline-none focus:border-accent"
              />
            </label>

            <div className="flex items-center justify-between pt-2">
              <span className="text-micro text-ink-muted">
                未配置密钥时，笔记、画布与文件浏览仍完全可用。
              </span>
              <Button type="submit" variant="primary" size="md" disabled={savingModel}>
                {savingModel ? "保存中…" : "保存配置"}
              </Button>
            </div>
          </form>
        ) : null}

        {tab === "privacy" ? (
          <div className="space-y-6">
            <p className="text-caption text-ink-muted">
              授权状态与实时连接状态分开展示。吊销任意设备授权后立即失效，不影响其他设备。
            </p>

            {loadingDevices ? (
              <div className="text-caption text-ink-muted py-4">正在读取已配对设备…</div>
            ) : (
              <>
                <section className="space-y-2">
                  <h3 className="text-caption font-semibold text-ink-secondary">
                    输入法设备（{imeDevices.length}）
                  </h3>
                  {imeDevices.length === 0 ? (
                    <div className="rounded-control bg-recessed px-4 py-3 text-caption text-ink-muted">
                      暂无已配对的输入法设备
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {imeDevices.map((d) => (
                        <div
                          key={d.entryKey}
                          className="rounded-control border border-hairline bg-surface px-4 py-3 flex items-center justify-between gap-3"
                        >
                          <div className="min-w-0">
                            <div className="text-caption font-medium text-ink truncate">{d.label}</div>
                            <div className="text-micro text-ink-muted mt-1 flex flex-wrap gap-2">
                              <span>{formatAuthStatus(d.authorizationStatus)}</span>
                              <span>·</span>
                              <span>{formatConnectionState(d.liveConnectionState)}</span>
                              {d.visibleSpaceNames.length > 0 ? (
                                <>
                                  <span>·</span>
                                  <span>可见空间：{d.visibleSpaceNames.join("、")}</span>
                                </>
                              ) : null}
                            </div>
                          </div>
                          {d.authorizationStatus === "active" ? (
                            <Button variant="danger" size="xs" onClick={() => void handleRevokeDevice(d)}>
                              吊销授权
                            </Button>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  )}
                </section>

                <section className="space-y-2">
                  <h3 className="text-caption font-semibold text-ink-secondary">
                    算力节点（{computeNodes.length}）
                  </h3>
                  {computeNodes.length === 0 ? (
                    <div className="rounded-control bg-recessed px-4 py-3 text-caption text-ink-muted">
                      暂无已配对的远端算力节点（所有计算默认仅在本机运行）
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {computeNodes.map((d) => (
                        <div
                          key={d.entryKey}
                          className="rounded-control border border-hairline bg-surface px-4 py-3 flex items-center justify-between gap-3"
                        >
                          <div className="min-w-0">
                            <div className="text-caption font-medium text-ink truncate">{d.label}</div>
                            <div className="text-micro text-ink-muted mt-1 flex flex-wrap gap-2">
                              <span>{formatAuthStatus(d.authorizationStatus)}</span>
                              <span>·</span>
                              <span>{formatConnectionState(d.liveConnectionState)}</span>
                              {d.activeLeaseCount !== null ? (
                                <>
                                  <span>·</span>
                                  <span>活跃租约 {d.activeLeaseCount}</span>
                                </>
                              ) : null}
                            </div>
                          </div>
                          {d.authorizationStatus === "active" ? (
                            <Button variant="danger" size="xs" onClick={() => void handleRevokeDevice(d)}>
                              吊销节点
                            </Button>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              </>
            )}

            {onLogout ? (
              <section className="pt-4 border-t border-hairline flex items-center justify-between gap-3">
                <div>
                  <div className="text-caption font-medium text-ink">当前浏览器会话</div>
                  <div className="text-micro text-ink-muted mt-1">
                    退出后将清除本浏览器的登录 Cookie，并返回欢迎页。
                  </div>
                </div>
                <Button variant="secondary" size="sm" onClick={() => void onLogout()}>
                  退出登录
                </Button>
              </section>
            ) : null}
          </div>
        ) : null}

        {tab === "appearance" ? (
          <div className="space-y-6">
            <div className="flex items-center justify-between gap-3">
              <div>
                <div className="text-ui font-medium text-ink">外观主题</div>
                <div className="text-micro text-ink-muted mt-1">默认采用清透中性白面与勿忘我蓝</div>
              </div>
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

            {activeSpace ? (
              <div className="pt-4 border-t border-hairline space-y-4">
                <div className="space-y-2">
                  <div className="text-ui font-medium text-ink">挂载本机目录到「{activeSpace.name}」</div>
                  <p className="text-micro text-ink-muted">
                    零拷贝只读挂载本机绝对路径，不上传、不复制原件。
                  </p>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={mountPath}
                      onChange={(e) => setMountPath(e.target.value)}
                      placeholder="例如 /Users/you/Documents/Project"
                      className="flex-1 min-w-0 h-10 px-3 rounded-control bg-recessed border border-hairline text-ui text-ink placeholder:text-ink-muted outline-none focus:border-accent"
                    />
                    <Button
                      variant="secondary"
                      size="md"
                      disabled={!mountPath.trim()}
                      onClick={() => {
                        const target = mountPath.trim();
                        if (!target) return;
                        void onMountFolder(activeSpace.id, target).then(() => setMountPath(""));
                      }}
                    >
                      挂载目录
                    </Button>
                  </div>
                </div>

                <div className="pt-4 border-t border-hairline flex items-center justify-between gap-3">
                  <div>
                    <div className="text-ui font-medium text-danger">彻底遗忘当前空间</div>
                    <div className="text-micro text-ink-muted mt-1">
                      销毁本空间加密密钥并清除所有关联记忆，操作不可恢复。
                    </div>
                  </div>
                  {!confirmForget ? (
                    <Button variant="danger" size="sm" onClick={() => setConfirmForget(true)}>
                      <Icon name="trash" size="sm" />
                      彻底遗忘
                    </Button>
                  ) : (
                    <div className="flex items-center gap-2">
                      <Button
                        variant="danger"
                        size="sm"
                        onClick={() => {
                          void onForgetSpace(activeSpace.id).then(() => {
                            setConfirmForget(false);
                            onOpenChange(false);
                          });
                        }}
                      >
                        确认彻底销毁
                      </Button>
                      <Button variant="ghost" size="sm" onClick={() => setConfirmForget(false)}>
                        取消
                      </Button>
                    </div>
                  )}
                </div>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}
