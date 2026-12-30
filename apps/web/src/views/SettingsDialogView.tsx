import { useCallback, useEffect, useMemo, useState } from "react";
import type {
  FetchedGatewayModelEntry,
  GatewayApiFormat,
  ModelProbeOverview,
  RuntimeModelSettings,
  Space,
} from "@silan/contracts";
import {
  Badge,
  Button,
  Combobox,
  Dialog,
  EmptyState,
  ErrorBanner,
  Icon,
  Input,
  SegmentedControl,
  SelectField,
  type BadgeTone,
  type ComboboxOption,
} from "@silan/ui/components";
import {
  silanApi,
  type ModelCatalogEntry,
  type PrivacyDeviceView,
  type ResolvedModelProfileView,
  type SpendSummaryResponse,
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
  readonly onSettingsSaved?: () => void;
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

const PROVIDER_GATEWAY_DEFAULTS: Readonly<
  Record<string, { readonly baseUrl: string; readonly apiFormat: GatewayApiFormat }>
> = {
  openai: { baseUrl: "https://api.openai.com/v1", apiFormat: "openai-completions" },
  anthropic: { baseUrl: "https://api.anthropic.com/v1", apiFormat: "anthropic-messages" },
  google: { baseUrl: "https://generativelanguage.googleapis.com/v1beta", apiFormat: "google-generative-ai" },
  deepseek: { baseUrl: "https://api.deepseek.com/v1", apiFormat: "openai-completions" },
  openrouter: { baseUrl: "https://openrouter.ai/api/v1", apiFormat: "openai-completions" },
};

const PROVIDER_OPTIONS = [
  { id: "openai", label: "OpenAI" },
  { id: "anthropic", label: "Anthropic" },
  { id: "google", label: "Google Gemini" },
  { id: "deepseek", label: "DeepSeek" },
  { id: "openrouter", label: "OpenRouter" },
] as const;

function getConnectionBadge(
  state: PrivacyDeviceView["liveConnectionState"],
): { readonly label: string; readonly tone: BadgeTone; readonly dot: boolean } {
  if (state === "direct_ws_connected") return { label: "直连在线", tone: "accent", dot: true };
  if (state === "not_connected") return { label: "未连接", tone: "neutral", dot: false };
  return { label: "无法观测实时连接", tone: "neutral", dot: false };
}

function getAuthBadge(
  status: PrivacyDeviceView["authorizationStatus"],
): { readonly label: string; readonly tone: BadgeTone; readonly dot: boolean } {
  if (status === "active") return { label: "授权有效", tone: "success", dot: true };
  if (status === "revoked") return { label: "已吊销", tone: "danger", dot: false };
  if (status === "expired") return { label: "已过期", tone: "confirm", dot: false };
  return { label: "未启用", tone: "neutral", dot: false };
}

function formatCredentialSource(source?: string): { readonly label: string; readonly tone: BadgeTone } {
  if (source === "env_and_vault") return { label: "环境变量 + 本机保险库", tone: "success" };
  if (source === "vault") return { label: "本机保险库已配置", tone: "success" };
  if (source === "env") return { label: "环境变量已配置", tone: "success" };
  if (source === "keyless") return { label: "免密钥本机服务", tone: "accent" };
  return { label: "尚未配置", tone: "neutral" };
}

function formatUsd(amount: number): string {
  if (!Number.isFinite(amount)) return "$0.00";
  if (amount > 0 && amount < 0.01) return `$${amount.toFixed(4)}`;
  return `$${amount.toFixed(2)}`;
}

export function SettingsDialogView({
  open,
  onOpenChange,
  activeSpace,
  theme,
  onThemeChange,
  onMountFolder,
  onForgetSpace,
  onSettingsSaved,
  onLogout,
  onToast,
}: SettingsDialogViewProps) {
  const [tab, setTab] = useState<SettingsTab>("model");

  // Model, Probe, Profile, Spend & Vault
  const [settings, setSettings] = useState<RuntimeModelSettings | null>(null);
  const [catalog, setCatalog] = useState<ModelCatalogEntry[]>([]);
  const [upstreamModels, setUpstreamModels] = useState<FetchedGatewayModelEntry[]>([]);
  const [fetchingUpstream, setFetchingUpstream] = useState(false);
  const [secrets, setSecrets] = useState<Array<{ id: string; name: string; revoked: boolean }>>([]);
  const [probe, setProbe] = useState<ModelProbeOverview | null>(null);
  const [modelProfile, setModelProfile] = useState<ResolvedModelProfileView | null>(null);
  const [spend, setSpend] = useState<SpendSummaryResponse | null>(null);
  const [modelError, setModelError] = useState<string | null>(null);

  const [provider, setProvider] = useState("openai");
  const [modelId, setModelId] = useState("");
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [savingModel, setSavingModel] = useState(false);

  // Privacy & Devices
  const [devices, setDevices] = useState<PrivacyDeviceView[]>([]);
  const [loadingDevices, setLoadingDevices] = useState(false);
  const [devicesError, setDevicesError] = useState<string | null>(null);

  // Mount & Forget
  const [mountPath, setMountPath] = useState("");
  const [confirmForget, setConfirmForget] = useState(false);

  const loadModelState = useCallback(async () => {
    setModelError(null);
    const results = await Promise.allSettled([
      silanApi.getModelSettings(),
      silanApi.getModelCatalog(),
      silanApi.listSecrets(),
      silanApi.getOnboardingProbe({ spaceId: activeSpace?.id }),
      silanApi.getSpend(activeSpace?.id),
    ]);

    const [msRes, catRes, secsRes, probeRes, spendRes] = results;
    const errors: string[] = [];

    if (msRes.status === "fulfilled" && msRes.value?.settings) {
      setSettings(msRes.value.settings);
      if (msRes.value.settings.defaultProvider) setProvider(msRes.value.settings.defaultProvider);
      if (msRes.value.settings.defaultModelId) setModelId(msRes.value.settings.defaultModelId);
    } else if (msRes.status === "rejected") {
      errors.push(msRes.reason instanceof Error ? msRes.reason.message : "读取模型设置失败");
    }

    if (catRes.status === "fulfilled") {
      setCatalog(catRes.value);
    }
    if (secsRes.status === "fulfilled") {
      setSecrets(secsRes.value.filter((s) => !s.revoked));
    }
    if (probeRes.status === "fulfilled") {
      setProbe(probeRes.value);
    }
    if (spendRes.status === "fulfilled") {
      setSpend(spendRes.value);
    }

    if (errors.length > 0) {
      setModelError(errors[0] ?? "读取配置失败");
    }
  }, [activeSpace?.id]);

  useEffect(() => {
    if (!open) return;
    setConfirmForget(false);
    setUpstreamModels([]);
    void loadModelState();
  }, [open, loadModelState]);

  // Fetch real resolved model profile (context window, working context, pricing) from daemon.
  useEffect(() => {
    if (!open || tab !== "model") return;
    const trimmedModel = modelId.trim();
    let cancelled = false;
    void silanApi
      .getModelProfile(provider || undefined, trimmedModel || undefined)
      .then((profile) => {
        if (!cancelled) setModelProfile(profile);
      })
      .catch(() => {
        if (!cancelled) setModelProfile(null);
      });
    return () => {
      cancelled = true;
    };
  }, [open, tab, provider, modelId]);

  const loadPrivacyDevices = useCallback(async () => {
    setLoadingDevices(true);
    setDevicesError(null);
    try {
      const list = await silanApi.getPrivacyDevices();
      setDevices(list);
    } catch (err) {
      setDevicesError(err instanceof Error ? err.message : "读取已配对设备失败");
    } finally {
      setLoadingDevices(false);
    }
  }, []);

  useEffect(() => {
    if (!open || tab !== "privacy") return;
    void loadPrivacyDevices();
  }, [open, tab, loadPrivacyDevices]);

  const matchingModels = useMemo(
    () => catalog.filter((m) => m.providerFamily.toLowerCase() === provider.toLowerCase()),
    [catalog, provider],
  );

  const modelComboboxOptions = useMemo<ComboboxOption[]>(() => {
    const map = new Map<string, ComboboxOption>();
    for (const m of upstreamModels) {
      const meta: string[] = [];
      if (m.contextWindow) meta.push(`${Math.round(m.contextWindow / 1000)}K`);
      if (m.name && m.name !== m.id) meta.push(m.id);
      map.set(m.id, {
        value: m.id,
        label: m.name ?? m.id,
        description: meta.length > 0 ? meta.join(" · ") : "上游实时列表",
      });
    }
    for (const m of matchingModels) {
      if (map.has(m.id)) continue;
      const meta: string[] = [];
      if (m.contextWindow) meta.push(`${Math.round(m.contextWindow / 1000)}K`);
      if (m.pricePerMillionInputUsd !== null) meta.push(`$${m.pricePerMillionInputUsd}/1M`);
      map.set(m.id, {
        value: m.id,
        label: m.displayName || m.id,
        description: meta.length > 0 ? meta.join(" · ") : m.id,
      });
    }
    return [...map.values()];
  }, [matchingModels, upstreamModels]);

  const expectedSecretName = PROVIDER_SECRET_NAMES[provider] ?? `${provider.toUpperCase()}_API_KEY`;
  const hasStoredKey = secrets.some((s) => s.name.toUpperCase() === expectedSecretName);
  const providerProbe = probe?.providers.find(
    (p) => p.provider.toLowerCase() === provider.toLowerCase(),
  );
  const credBadge = formatCredentialSource(
    providerProbe?.source ?? (hasStoredKey ? "vault" : "none"),
  );

  const handleFetchUpstreamModels = async () => {
    const customGw = settings?.customGateways?.find((g) => g.providerId === provider);
    const defaults = PROVIDER_GATEWAY_DEFAULTS[provider];
    const baseUrl = customGw?.baseUrl ?? defaults?.baseUrl;
    const apiFormat = customGw?.apiFormat ?? defaults?.apiFormat ?? "openai-completions";
    if (!baseUrl) {
      onToast("当前服务商未配置网关地址，请直接输入模型 ID");
      return;
    }
    setFetchingUpstream(true);
    setModelError(null);
    try {
      const res = await silanApi.fetchUpstreamModels({
        baseUrl,
        apiFormat,
        providerId: provider,
        ...(apiKeyInput.trim()
          ? { apiKey: apiKeyInput.trim() }
          : hasStoredKey
            ? { secretName: expectedSecretName }
            : {}),
      });
      setUpstreamModels(res.models ?? []);
      onToast(`已从上游拉取 ${res.models.length} 个可用模型`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "拉取上游模型失败";
      setModelError(msg);
      onToast(`拉取上游模型失败：${msg}`);
    } finally {
      setFetchingUpstream(false);
    }
  };

  const handleSaveModelAndKey = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingModel(true);
    setModelError(null);
    try {
      if (apiKeyInput.trim()) {
        await silanApi.storeSecret({
          name: expectedSecretName,
          value: apiKeyInput.trim(),
          spaceId: null,
        });
        setApiKeyInput("");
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
      await loadModelState();
      onSettingsSaved?.();
      onToast("模型与密钥配置已安全存入本机保险库");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "未知错误";
      setModelError(msg);
      onToast(`保存失败：${msg}`);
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
            {modelError ? (
              <ErrorBanner
                title="模型配置提示"
                message={modelError}
                onDismiss={() => setModelError(null)}
              />
            ) : null}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <span className="text-caption font-medium text-ink-secondary block">模型服务商</span>
                <SelectField
                  ariaLabel="模型服务商"
                  value={provider}
                  onValueChange={(nextP) => {
                    setProvider(nextP);
                    setUpstreamModels([]);
                    const first = catalog.find((c) => c.providerFamily.toLowerCase() === nextP);
                    if (first) setModelId(first.id);
                  }}
                  options={PROVIDER_OPTIONS.map((p) => ({ value: p.id, label: p.label }))}
                />
              </div>

              <Combobox
                label="默认模型"
                ariaLabel="默认模型"
                allowCustomValue
                clearable
                value={modelId}
                onValueChange={setModelId}
                options={modelComboboxOptions}
                placeholder="选择或输入模型 ID"
                emptyMessage="无匹配预设，可直接输入自定义模型 ID"
              />
            </div>

            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2 flex-wrap">
                <Badge tone={credBadge.tone} size="xs" dot={credBadge.tone === "success"}>
                  {credBadge.label}
                </Badge>
                {probe ? (
                  <Badge tone={probe.anyConfigured ? "accent" : "neutral"} size="xs">
                    已就绪服务商：{probe.configuredProviders.length}
                  </Badge>
                ) : null}
              </div>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                disabled={fetchingUpstream}
                onClick={() => void handleFetchUpstreamModels()}
              >
                <Icon name="refresh" size="sm" className={fetchingUpstream ? "animate-spin" : undefined} />
                {fetchingUpstream ? "拉取中…" : "拉取上游模型列表"}
              </Button>
            </div>

            {/* Real daemon model profile (context window, working context & pricing) */}
            <div className="rounded-control bg-recessed px-4 py-3 text-micro text-ink-secondary space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  上下文窗口：
                  {modelProfile?.contextWindowKnown
                    ? `${Math.round(modelProfile.contextWindow / 1000)}K tokens`
                    : "以实际服务商为准"}
                  {modelProfile?.workingContext?.tokens
                    ? `（工作窗口 ${Math.round(modelProfile.workingContext.tokens / 1000)}K）`
                    : ""}
                </span>
                <span>
                  参考费率：
                  {modelProfile?.pricing.isFree
                    ? "免费"
                    : modelProfile?.pricing.status === "known" &&
                        modelProfile.pricing.inputUsdPerMillion !== null
                      ? `$${modelProfile.pricing.inputUsdPerMillion} 输入 / $${modelProfile.pricing.outputUsdPerMillion ?? "?"} 输出 (每 1M)`
                      : "费用未知"}
                </span>
              </div>

              {spend ? (
                <div className="pt-1.5 border-t border-hairline flex flex-wrap items-center justify-between gap-2">
                  <span className="tabular-nums">
                    今日（{spend.utcDay}）消耗：{formatUsd(spend.dailySpentUsd)} · 累计 {formatUsd(spend.totalSpentUsd)}
                  </span>
                  <div className="flex items-center gap-1.5">
                    {spend.budget.enabled && spend.budget.dailyCapUsd ? (
                      <Badge tone="neutral" size="xs" className="tabular-nums">
                        日上限 {formatUsd(spend.budget.dailyCapUsd)}
                      </Badge>
                    ) : null}
                    {spend.hasUnpricedUsage ? (
                      <Badge tone="confirm" size="xs">
                        含未定价用量（{spend.unpricedRecordCount}）
                      </Badge>
                    ) : null}
                  </div>
                </div>
              ) : null}
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-caption font-medium text-ink-secondary">
                  服务商 API Key（{expectedSecretName}）
                </span>
                <Badge tone={hasStoredKey ? "success" : "neutral"} size="xs">
                  {hasStoredKey ? "已存入保险库" : "保险库未写入"}
                </Badge>
              </div>
              <Input
                aria-label="服务商 API Key"
                type="password"
                revealable
                value={apiKeyInput}
                onValueChange={setApiKeyInput}
                placeholder={
                  hasStoredKey
                    ? "留空保持现有密钥，或输入新密钥覆盖"
                    : "粘贴 API Key（仅加密写入本机保险库）"
                }
                autoComplete="off"
              />
            </div>

            <div className="flex items-center justify-between gap-3 pt-2">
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

            {devicesError ? (
              <ErrorBanner
                title="读取已配对设备失败"
                message={devicesError}
                onRetry={() => void loadPrivacyDevices()}
              />
            ) : null}

            {loadingDevices ? (
              <div className="text-caption text-ink-muted py-4">正在读取已配对设备…</div>
            ) : (
              <>
                <section className="space-y-2">
                  <h3 className="text-caption font-semibold text-ink-secondary">
                    输入法设备（{imeDevices.length}）
                  </h3>
                  {imeDevices.length === 0 ? (
                    <EmptyState
                      compact
                      icon="smartphone"
                      title="暂无已配对的输入法设备"
                    />
                  ) : (
                    <div className="space-y-2">
                      {imeDevices.map((d) => {
                        const authBadge = getAuthBadge(d.authorizationStatus);
                        const connBadge = getConnectionBadge(d.liveConnectionState);
                        return (
                          <div
                            key={d.entryKey}
                            className="rounded-control border border-hairline bg-surface px-4 py-3 flex items-center justify-between gap-3"
                          >
                            <div className="min-w-0 space-y-1.5">
                              <div className="text-caption font-medium text-ink truncate">{d.label}</div>
                              <div className="flex flex-wrap items-center gap-1.5">
                                <Badge tone={authBadge.tone} size="xs" dot={authBadge.dot}>
                                  {authBadge.label}
                                </Badge>
                                <Badge tone={connBadge.tone} size="xs" dot={connBadge.dot}>
                                  {connBadge.label}
                                </Badge>
                                {d.visibleSpaceNames.length > 0 ? (
                                  <span className="text-micro text-ink-muted">
                                    可见空间：{d.visibleSpaceNames.join("、")}
                                  </span>
                                ) : null}
                              </div>
                            </div>
                            {d.authorizationStatus === "active" ? (
                              <Button variant="danger" size="xs" onClick={() => void handleRevokeDevice(d)}>
                                吊销授权
                              </Button>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>

                <section className="space-y-2">
                  <h3 className="text-caption font-semibold text-ink-secondary">
                    算力节点（{computeNodes.length}）
                  </h3>
                  {computeNodes.length === 0 ? (
                    <EmptyState
                      compact
                      icon="cpu"
                      title="暂无已配对的远端算力节点"
                      description="所有计算默认仅在本机运行。"
                    />
                  ) : (
                    <div className="space-y-2">
                      {computeNodes.map((d) => {
                        const authBadge = getAuthBadge(d.authorizationStatus);
                        const connBadge = getConnectionBadge(d.liveConnectionState);
                        return (
                          <div
                            key={d.entryKey}
                            className="rounded-control border border-hairline bg-surface px-4 py-3 flex items-center justify-between gap-3"
                          >
                            <div className="min-w-0 space-y-1.5">
                              <div className="text-caption font-medium text-ink truncate">{d.label}</div>
                              <div className="flex flex-wrap items-center gap-1.5">
                                <Badge tone={authBadge.tone} size="xs" dot={authBadge.dot}>
                                  {authBadge.label}
                                </Badge>
                                <Badge tone={connBadge.tone} size="xs" dot={connBadge.dot}>
                                  {connBadge.label}
                                </Badge>
                                {d.activeLeaseCount !== null ? (
                                  <Badge tone="neutral" size="xs" className="tabular-nums">
                                    活跃租约 {d.activeLeaseCount}
                                  </Badge>
                                ) : null}
                              </div>
                            </div>
                            {d.authorizationStatus === "active" ? (
                              <Button variant="danger" size="xs" onClick={() => void handleRevokeDevice(d)}>
                                吊销节点
                              </Button>
                            ) : null}
                          </div>
                        );
                      })}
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
                    <div className="flex-1 min-w-0">
                      <Input
                        aria-label="本机目录绝对路径"
                        prefixIcon="folder"
                        value={mountPath}
                        onValueChange={setMountPath}
                        placeholder="例如 /Users/you/Documents/Project"
                      />
                    </div>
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
