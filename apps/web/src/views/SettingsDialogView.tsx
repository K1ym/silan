import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import type {
  FetchedGatewayModelEntry, GatewayApiFormat, ModelProbeOverview,
  RuntimeModelSettings, SecretMetadata, Space,
} from "@silan/contracts";
import {
  Badge, Button, CollapsibleSection, Combobox, Dialog, ErrorBanner, Icon, Input,
  SegmentedControl, SelectField, Switch, type BadgeTone, type ComboboxOption, type IconName,
} from "@silan/ui/components";
import { useLabMode } from "../lib/lab-mode.ts";
import { silanApi, type ModelCatalogEntry, type ResolvedModelProfileView } from "../transport/api.ts";
import { systemApi } from "../transport/system-api.ts";
import { AuthConnectionSettingsPanel } from "./AuthConnectionSettingsPanel.tsx";
import { BackupPrivacySettingsPanel } from "./BackupPrivacySettingsPanel.tsx";
import { ExecutionPolicySettingsCard } from "./ExecutionPolicySettingsCard.tsx";
import { ImeDevicesSettingsPanel } from "./ImeDevicesSettingsPanel.tsx";
import {
  CustomGatewaysPanel,
  formatFriendlySecretName,
  VaultBudgetSettingsPanel,
} from "./VaultBudgetSettingsPanel.tsx";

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
      role="status"
      aria-label={label}
      className="min-h-[420px] h-full flex flex-col justify-start space-y-4 py-1"
    >
      <div className="h-6 w-40 rounded-sm bg-recessed" />
      <div className="h-24 w-full rounded-control bg-recessed" />
      <div className="h-24 w-full rounded-control bg-recessed" />
    </div>
  );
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

const PROVIDER_GATEWAY_DEFAULTS: Readonly<Record<string, { baseUrl: string; apiFormat: GatewayApiFormat }>> = {
  openai: { baseUrl: "https://api.openai.com/v1", apiFormat: "openai-completions" },
  anthropic: { baseUrl: "https://api.anthropic.com/v1", apiFormat: "anthropic-messages" },
  google: { baseUrl: "https://generativelanguage.googleapis.com/v1beta", apiFormat: "google-generative-ai" },
  deepseek: { baseUrl: "https://api.deepseek.com/v1", apiFormat: "openai-completions" },
  openrouter: { baseUrl: "https://openrouter.ai/api/v1", apiFormat: "openai-completions" },
};

const BUILTIN_PROVIDERS = [
  { id: "openai", label: "OpenAI" },
  { id: "anthropic", label: "Anthropic" },
  { id: "google", label: "Google Gemini" },
  { id: "deepseek", label: "DeepSeek" },
  { id: "openrouter", label: "OpenRouter" },
] as const;

function formatCredentialSource(source?: string): { label: string; tone: BadgeTone } {
  if (source === "env_and_vault") return { label: "环境变量与本机凭据已就绪", tone: "success" };
  if (source === "vault") return { label: "本机密钥已配置", tone: "success" };
  if (source === "env") return { label: "环境变量已配置", tone: "success" };
  if (source === "keyless") return { label: "免密钥本机服务", tone: "accent" };
  return { label: "尚未配置密钥", tone: "neutral" };
}

export function SettingsDialogView({
  open, onOpenChange, activeSpace, spaces, activeSpaceId, initialTab,
  theme, onThemeChange, onMountFolder, onForgetSpace, onSettingsSaved, onLogout,
  connectedDeviceLabel, onSwitchDevice, onSignOutCloud, onToast,
}: SettingsDialogViewProps) {
  const [labMode, setLabMode] = useLabMode();
  const [category, setCategory] = useState<SettingsCategory>(() => normalizeSettingsTab(initialTab));
  const [settings, setSettings] = useState<RuntimeModelSettings | null>(null);
  const [catalog, setCatalog] = useState<ModelCatalogEntry[]>([]);
  const [upstreamModels, setUpstreamModels] = useState<FetchedGatewayModelEntry[]>([]);
  const [fetchingUpstream, setFetchingUpstream] = useState(false);
  const [secrets, setSecrets] = useState<SecretMetadata[]>([]);
  const [probe, setProbe] = useState<ModelProbeOverview | null>(null);
  const [modelProfile, setModelProfile] = useState<ResolvedModelProfileView | null>(null);
  const [modelError, setModelError] = useState<string | null>(null);

  const [provider, setProvider] = useState("openai");
  const [modelId, setModelId] = useState("");
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [savingModel, setSavingModel] = useState(false);
  const [gatewaysOpen, setGatewaysOpen] = useState(false);
  const [mountPath, setMountPath] = useState("");
  const [confirmForget, setConfirmForget] = useState(false);
  const [confirmLock, setConfirmLock] = useState(false);
  const [lockingSystem, setLockingSystem] = useState(false);

  const loadModelState = useCallback(async () => {
    setModelError(null);
    const [msRes, catRes, secsRes, probeRes] = await Promise.allSettled([
      systemApi.getModelSettings(),
      silanApi.getModelCatalog(),
      systemApi.listSecrets({ includeGlobal: true, includeRevoked: false }),
      silanApi.getOnboardingProbe({ spaceId: activeSpace?.id }),
    ]);
    if (msRes.status === "fulfilled" && msRes.value?.settings) {
      setSettings(msRes.value.settings);
      if (msRes.value.settings.defaultProvider) setProvider(msRes.value.settings.defaultProvider);
      if (msRes.value.settings.defaultModelId) setModelId(msRes.value.settings.defaultModelId);
    } else if (msRes.status === "rejected") {
      setModelError(msRes.reason instanceof Error ? msRes.reason.message : "读取模型设置失败");
    }
    if (catRes.status === "fulfilled") setCatalog(catRes.value);
    if (secsRes.status === "fulfilled") setSecrets(secsRes.value.filter((s) => !s.revoked));
    if (probeRes.status === "fulfilled") setProbe(probeRes.value);
  }, [activeSpace?.id]);

  useEffect(() => {
    if (open && initialTab) setCategory(normalizeSettingsTab(initialTab));
  }, [open, initialTab]);

  useEffect(() => {
    if (!open) return;
    setConfirmForget(false);
    setConfirmLock(false);
    setUpstreamModels([]);
    void loadModelState();
  }, [open, loadModelState]);

  const resolvedSpaces = useMemo(
    () => (spaces && spaces.length > 0 ? spaces : activeSpace ? [activeSpace] : []),
    [spaces, activeSpace],
  );
  const resolvedActiveSpaceId = activeSpaceId ?? activeSpace?.id ?? null;

  // Guard strictly against empty/whitespace modelId so /api/settings/model/profile never returns HTTP 400
  useEffect(() => {
    if (!open || category !== "models") return;
    const cleanProvider = provider.trim();
    const cleanModelId = modelId.trim();
    if (!cleanProvider || !cleanModelId) {
      setModelProfile(null);
      return;
    }
    let cancelled = false;
    void silanApi
      .getModelProfile(cleanProvider, cleanModelId)
      .then((profile) => { if (!cancelled) setModelProfile(profile); })
      .catch(() => { if (!cancelled) setModelProfile(null); });
    return () => { cancelled = true; };
  }, [open, category, provider, modelId]);

  const providerOptions = useMemo(() => {
    const items: Array<{ value: string; label: string }> = BUILTIN_PROVIDERS.map((p) => ({
      value: p.id, label: p.label,
    }));
    for (const gw of settings?.customGateways ?? []) {
      if (gw.enabled && !items.some((item) => item.value === gw.providerId)) {
        items.push({ value: gw.providerId, label: `${gw.label}（自定义接口）` });
      }
    }
    return items;
  }, [settings?.customGateways]);

  const activeCustomGw = useMemo(
    () => settings?.customGateways?.find((g) => g.providerId === provider) ?? null,
    [settings?.customGateways, provider],
  );

  const modelComboboxOptions = useMemo<ComboboxOption[]>(() => {
    const map = new Map<string, ComboboxOption>();
    for (const m of upstreamModels) {
      const meta = [m.contextWindow ? `${Math.round(m.contextWindow / 1000)}K` : "", m.name && m.name !== m.id ? m.id : ""].filter(Boolean);
      map.set(m.id, { value: m.id, label: m.name ?? m.id, description: meta.join(" · ") || "实时模型列表" });
    }
    for (const m of activeCustomGw?.models ?? []) {
      if (!map.has(m.id)) {
        map.set(m.id, { value: m.id, label: m.name ?? m.id, description: `${Math.round(m.contextWindow / 1000)}K · 自定义接口` });
      }
    }
    for (const m of catalog.filter((c) => c.providerFamily.toLowerCase() === provider.toLowerCase())) {
      if (map.has(m.id)) continue;
      const meta = [m.contextWindow ? `${Math.round(m.contextWindow / 1000)}K` : "", m.pricePerMillionInputUsd !== null ? `$${m.pricePerMillionInputUsd}/1M` : ""].filter(Boolean);
      map.set(m.id, { value: m.id, label: m.displayName || m.id, description: meta.join(" · ") || m.id });
    }
    return [...map.values()];
  }, [activeCustomGw, catalog, provider, upstreamModels]);

  const expectedSecretName =
    activeCustomGw?.secretName ??
    PROVIDER_SECRET_NAMES[provider] ??
    `${provider.toUpperCase().replace(/[^A-Z0-9_]/g, "_")}_API_KEY`;
  const secretDisplay = formatFriendlySecretName(expectedSecretName);
  const existingSecret = secrets.find((s) => s.name.toUpperCase() === expectedSecretName.toUpperCase());
  const hasStoredKey = Boolean(existingSecret);
  const providerProbe = probe?.providers.find((p) => p.provider.toLowerCase() === provider.toLowerCase());
  const credBadge = formatCredentialSource(
    providerProbe?.source ?? (activeCustomGw && !activeCustomGw.secretName ? "keyless" : hasStoredKey ? "vault" : "none"),
  );
  const customGatewayCount = settings?.customGateways?.length ?? 0;
  const activeNavItem = SETTINGS_NAV_ITEMS.find((item) => item.value === category) ?? SETTINGS_NAV_ITEMS[0]!;

  const globalDefaultOptions = useMemo(() => {
    const out: Array<{ value: string; label: string }> = [];
    const seen = new Set<string>();
    const addOption = (provId: string, provLabel: string, modId: string, modLabel?: string) => {
      const key = `${provId}::${modId}`;
      if (seen.has(key)) return;
      seen.add(key);
      out.push({
        value: key,
        label: `${provLabel} · ${modLabel && modLabel !== modId ? modLabel : modId}`,
      });
    };

    for (const builtin of BUILTIN_PROVIDERS) {
      const secretKey = PROVIDER_SECRET_NAMES[builtin.id];
      const hasVault = Boolean(
        secretKey && secrets.some((s) => !s.revoked && s.name.toUpperCase() === secretKey),
      );
      const probed = probe?.providers.find(
        (p) => p.provider.toLowerCase() === builtin.id.toLowerCase() && p.configured,
      );
      if (!hasVault && !probed && settings?.defaultProvider !== builtin.id) continue;
      const catModels = catalog.filter(
        (c) => c.modelType === "chat" && c.providerFamily.toLowerCase() === builtin.id,
      );
      for (const m of catModels) {
        addOption(builtin.id, builtin.label, m.id, m.displayName);
      }
      if (settings?.defaultProvider === builtin.id && settings.defaultModelId) {
        addOption(builtin.id, builtin.label, settings.defaultModelId);
      }
    }

    for (const gw of settings?.customGateways ?? []) {
      if (!gw.enabled) continue;
      for (const gm of gw.models) {
        addOption(gw.providerId, gw.label || gw.providerId, gm.id, gm.name);
      }
    }

    if (settings?.defaultProvider && settings?.defaultModelId) {
      const provLabel =
        providerOptions.find((p) => p.value === settings.defaultProvider)?.label ??
        settings.defaultProvider;
      addOption(settings.defaultProvider, provLabel, settings.defaultModelId);
    }

    return out;
  }, [catalog, probe?.providers, providerOptions, secrets, settings]);

  const activeGlobalDefaultKey =
    settings?.defaultProvider && settings?.defaultModelId
      ? `${settings.defaultProvider}::${settings.defaultModelId}`
      : "";

  const handleQuickSwitchGlobalDefault = async (compositeKey: string) => {
    const sepIdx = compositeKey.indexOf("::");
    if (sepIdx <= 0) return;
    const nextProv = compositeKey.slice(0, sepIdx);
    const nextMod = compositeKey.slice(sepIdx + 2);
    if (!nextProv || !nextMod) return;
    setSavingModel(true);
    setModelError(null);
    try {
      const base: RuntimeModelSettings = settings ?? {
        defaultProvider: null,
        defaultModelId: null,
        defaultThinkingEffort: "medium",
        customGateways: [],
      };
      const saved = await systemApi.saveModelSettings({
        ...base,
        defaultProvider: nextProv,
        defaultModelId: nextMod,
      });
      setSettings(saved.settings);
      setProvider(nextProv);
      setModelId(nextMod);
      await loadModelState();
      onSettingsSaved?.();
      onToast("已切换全局默认模型");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "切换默认模型失败";
      setModelError(msg);
      onToast(`切换失败：${msg}`);
    } finally {
      setSavingModel(false);
    }
  };

  const handleFetchUpstreamModels = async () => {
    const defaults = PROVIDER_GATEWAY_DEFAULTS[provider];
    const baseUrl = activeCustomGw?.baseUrl ?? defaults?.baseUrl;
    const apiFormat = activeCustomGw?.apiFormat ?? defaults?.apiFormat ?? "openai-completions";
    if (!baseUrl) return onToast("当前服务商未配置接口地址，请直接输入模型名称");
    setFetchingUpstream(true);
    setModelError(null);
    try {
      const res = await systemApi.fetchGatewayModels({
        baseUrl, apiFormat, providerId: provider,
        ...(apiKeyInput.trim() ? { apiKey: apiKeyInput.trim() } : hasStoredKey ? { secretName: expectedSecretName } : {}),
      });
      setUpstreamModels(res.models ?? []);
      onToast(`已获取 ${res.models.length} 个可用模型`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "获取模型列表失败";
      setModelError(msg);
      onToast(`获取模型列表失败：${msg}`);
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
        if (existingSecret) {
          await systemApi.rotateSecret(existingSecret.id, {
            value: apiKeyInput.trim(),
            callerSpaceId: existingSecret.spaceId,
          });
        } else {
          await systemApi.storeSecret({
            name: expectedSecretName,
            value: apiKeyInput.trim(),
            spaceId: null,
            kind: "api_key",
          });
        }
        setApiKeyInput("");
      }
      if (modelId.trim()) {
        const saved = await systemApi.saveModelSettings({
          ...(settings ?? { defaultProvider: null, defaultModelId: null, defaultThinkingEffort: "medium", customGateways: [] }),
          defaultProvider: provider,
          defaultModelId: modelId.trim(),
        });
        setSettings(saved.settings);
      }
      await loadModelState();
      onSettingsSaved?.();
      onToast("模型与密钥配置已安全加密保存");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "未知错误";
      setModelError(msg);
      onToast(`保存失败：${msg}`);
    } finally {
      setSavingModel(false);
    }
  };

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

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="设置"
      size="settings"
      fixedSize
    >
      <div className="flex-1 min-h-0 h-full flex flex-col sm:flex-row overflow-hidden">
        {/* Mobile Category Selector (< sm) — Zero Horizontal Overflow at 390px */}
        <div className="sm:hidden px-4 py-3 border-b border-hairline bg-recessed/40 shrink-0">
          <SelectField
            ariaLabel="选择设置分类"
            value={category}
            onValueChange={(next) => setCategory(next as SettingsCategory)}
            options={SETTINGS_NAV_ITEMS.map((item) => ({ value: item.value, label: item.label }))}
            leading={<Icon name={activeNavItem.icon} size="sm" className="text-ink-secondary" />}
          />
        </div>

        {/* Desktop & Tablet Fixed Left Vertical Navigation Rail (192px) */}
        <nav
          aria-label="设置分类"
          className="hidden sm:flex sm:flex-col sm:w-[192px] sm:shrink-0 border-r border-hairline bg-recessed/40 p-3 space-y-1 overflow-y-auto"
        >
          {SETTINGS_NAV_ITEMS.map((item) => {
            const active = category === item.value;
            return (
              <button
                key={item.value}
                type="button"
                aria-current={active ? "page" : undefined}
                onClick={() => setCategory(item.value)}
                className={
                  active
                    ? "w-full flex items-center gap-2 px-3 py-2 rounded-sm text-caption font-medium bg-accent-soft text-accent-text whitespace-nowrap transition-colors cursor-pointer"
                    : "w-full flex items-center gap-2 px-3 py-2 rounded-sm text-caption text-ink-secondary hover:text-ink hover:bg-surface-hover whitespace-nowrap transition-colors cursor-pointer"
                }
              >
                <Icon name={item.icon} size="sm" className="shrink-0" />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>

        {/* Right Independent Scrollable Content Pane (Stable Scrollbar Gutter, Zero Height Jumping) */}
        <div
          data-testid="settings-content-pane"
          className="flex-1 min-w-0 min-h-0 overflow-y-auto [scrollbar-gutter:stable] py-5 px-4 sm:px-6 space-y-6"
        >
          {category === "models" ? (
            <div className="space-y-6">
              <section
                aria-label="全局默认模型"
                className="rounded-control bg-recessed p-4 space-y-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="space-y-0.5">
                    <div className="text-ui font-semibold text-ink">全局默认模型</div>
                    <p className="text-micro text-ink-muted">
                      汇总已配置密钥的服务商与自定义接口，新对话默认使用该模型。
                    </p>
                  </div>
                  <Badge
                    tone={activeGlobalDefaultKey ? "success" : "neutral"}
                    size="xs"
                    dot={Boolean(activeGlobalDefaultKey)}
                  >
                    {settings?.defaultModelId ? settings.defaultModelId : "未设置默认模型"}
                  </Badge>
                </div>
                {globalDefaultOptions.length > 0 ? (
                  <SelectField
                    ariaLabel="切换全局默认模型"
                    value={activeGlobalDefaultKey || globalDefaultOptions[0]!.value}
                    onValueChange={(val) => void handleQuickSwitchGlobalDefault(val)}
                    options={globalDefaultOptions}
                  />
                ) : (
                  <p className="text-micro text-ink-secondary">
                    在下方配置任一服务商密钥或添加自定义接口后，即可在此一键切换全局默认模型。
                  </p>
                )}
              </section>

              <form onSubmit={(e) => void handleSaveModelAndKey(e)} className="space-y-4">
                {modelError ? <ErrorBanner title="模型配置提示" message={modelError} onDismiss={() => setModelError(null)} /> : null}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <span className="text-caption font-medium text-ink-secondary block">模型服务商</span>
                    <SelectField
                      ariaLabel="模型服务商"
                      value={provider}
                      onValueChange={(nextP) => {
                        setProvider(nextP);
                        setUpstreamModels([]);
                        const gw = settings?.customGateways?.find((g) => g.providerId === nextP);
                        if (gw?.models[0]) return setModelId(gw.models[0].id);
                        const first = catalog.find((c) => c.providerFamily.toLowerCase() === nextP);
                        if (first) setModelId(first.id);
                      }}
                      options={providerOptions}
                    />
                  </div>
                  <Combobox
                    label="默认模型" ariaLabel="默认模型" allowCustomValue clearable
                    value={modelId} onValueChange={setModelId} options={modelComboboxOptions}
                    placeholder="选择或输入模型名称" emptyMessage="可直接输入模型名称"
                  />
                </div>

                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <Badge tone={credBadge.tone} size="xs" dot={credBadge.tone === "success"}>{credBadge.label}</Badge>
                  <Button type="button" variant="ghost" size="xs" disabled={fetchingUpstream} onClick={() => void handleFetchUpstreamModels()}>
                    <Icon name="refresh" size="sm" className={fetchingUpstream ? "animate-spin" : undefined} />
                    {fetchingUpstream ? "拉取中…" : "拉取可用模型列表"}
                  </Button>
                </div>

                {modelId.trim() ? (
                  <div className="rounded-control bg-recessed px-4 py-3 text-micro text-ink-secondary flex flex-wrap items-center justify-between gap-2">
                    <span>
                      上下文容量：
                      {modelProfile?.contextWindowKnown ? `${Math.round(modelProfile.contextWindow / 1000)}K tokens` : "以实际服务商为准"}
                      {modelProfile?.workingContext?.tokens ? `（常用窗口 ${Math.round(modelProfile.workingContext.tokens / 1000)}K）` : ""}
                    </span>
                    <span>
                      参考费率：
                      {modelProfile?.pricing.isFree
                        ? "免费"
                        : modelProfile?.pricing.status === "known" && modelProfile.pricing.inputUsdPerMillion !== null
                          ? `$${modelProfile.pricing.inputUsdPerMillion} 输入 / $${modelProfile.pricing.outputUsdPerMillion ?? "?"} 输出 (每 1M)`
                          : "费用未知"}
                    </span>
                  </div>
                ) : null}

                <div className="space-y-1">
                  <span className="text-caption font-medium text-ink-secondary block">
                    {secretDisplay.label}
                    {secretDisplay.envKey ? <span className="font-mono text-micro text-ink-muted ml-2">{secretDisplay.envKey}</span> : null}
                  </span>
                  <Input
                    aria-label="服务商密钥" type="password" revealable autoComplete="off"
                    value={apiKeyInput} onValueChange={setApiKeyInput}
                    placeholder={hasStoredKey ? "留空保持现有密钥" : "粘贴服务密钥"}
                  />
                </div>

                <div className="flex items-center justify-end gap-3 pt-2">
                  <Button type="submit" variant="primary" size="md" disabled={savingModel}>
                    {savingModel ? "保存中…" : "保存配置"}
                  </Button>
                </div>
              </form>

              <CollapsibleSection
                open={gatewaysOpen} onOpenChange={setGatewaysOpen}
                className="pt-6 border-t border-hairline"
                triggerClassName="w-full py-2 flex items-center justify-between gap-3 text-left"
                panelClassName="pt-3"
                trigger={
                  <>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-ui font-semibold text-ink">接入本机或自定义接口</span>
                      {customGatewayCount > 0 ? <Badge tone="neutral" size="xs" className="tabular-nums">已配置 {customGatewayCount} 个</Badge> : null}
                    </div>
                    <Icon name={gatewaysOpen ? "chevronUp" : "chevronDown"} size="sm" className="text-ink-muted shrink-0" />
                  </>
                }
              >
                <CustomGatewaysPanel
                  embedded
                  settings={settings}
                  secrets={secrets}
                  onSettingsUpdated={(next) => {
                    setSettings(next);
                    if (next.defaultProvider) setProvider(next.defaultProvider);
                    if (next.defaultModelId) setModelId(next.defaultModelId);
                    void loadModelState();
                    onSettingsSaved?.();
                  }}
                  onSecretsChanged={() => {
                    void loadModelState();
                    onSettingsSaved?.();
                  }}
                  onToast={onToast}
                />
              </CollapsibleSection>
            </div>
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
              open={open && category === "vault"} activeSpace={activeSpace} labMode={labMode}
              onSecretsChanged={() => {
                void loadModelState();
                onSettingsSaved?.();
              }}
              onToast={onToast}
            />
          ) : null}

          {category === "connectors" ? (
            <Suspense fallback={<SettingsTabSkeleton label="正在载入连接与扩展" />}>
              <LazyConnectorsMcpPanel
                spaces={resolvedSpaces} activeSpaceId={resolvedActiveSpaceId}
                open={open && category === "connectors"} labMode={labMode} onToast={onToast}
              />
            </Suspense>
          ) : null}

          {category === "devices" ? (
            <ImeDevicesSettingsPanel open={open && category === "devices"} activeSpace={activeSpace} onToast={onToast} />
          ) : null}

          {category === "privacy" ? (
            <div className="space-y-6">
              <ExecutionPolicySettingsCard open={open && category === "privacy"} onToast={onToast} />

              <section aria-label="立即锁定工作区" className="pt-6 border-t border-hairline flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-ui font-medium text-ink">立即锁定工作区</div>
                  <div className="text-micro text-ink-muted mt-1">清除内存中的解密密钥，锁定后需重新解锁。</div>
                </div>
                {!confirmLock ? (
                  <Button variant="secondary" size="sm" onClick={() => setConfirmLock(true)}>
                    <Icon name="lock" size="sm" />立即锁定
                  </Button>
                ) : (
                  <div className="flex items-center gap-2">
                    <Button variant="danger" size="sm" disabled={lockingSystem} onClick={() => void handleLockSystem()}>
                      {lockingSystem ? "锁定中…" : "确认锁定"}
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => setConfirmLock(false)}>取消</Button>
                  </div>
                )}
              </section>

              <div className="pt-6 border-t border-hairline">
                <BackupPrivacySettingsPanel open={open && category === "privacy"} labMode={labMode} onToast={onToast} />
              </div>

              {activeSpace ? (
                <section aria-label="彻底遗忘当前空间" className="pt-6 border-t border-hairline flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="text-ui font-medium text-danger">彻底遗忘当前空间</div>
                    <div className="text-micro text-ink-muted mt-1">销毁「{activeSpace.name}」的加密密钥并彻底清除关联记忆，操作不可恢复。</div>
                  </div>
                  {!confirmForget ? (
                    <Button variant="danger" size="sm" onClick={() => setConfirmForget(true)}>
                      <Icon name="trash" size="sm" />彻底遗忘
                    </Button>
                  ) : (
                    <div className="flex items-center gap-2">
                      <Button variant="danger" size="sm" onClick={() => void onForgetSpace(activeSpace.id).then(() => { setConfirmForget(false); onOpenChange(false); })}>
                        确认彻底销毁
                      </Button>
                      <Button variant="ghost" size="sm" onClick={() => setConfirmForget(false)}>取消</Button>
                    </div>
                  )}
                </section>
              ) : null}
            </div>
          ) : null}

          {category === "general" ? (
            <div className="space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="text-ui font-medium text-ink">外观主题</div>
                <SegmentedControl
                  ariaLabel="外观主题选择" value={theme} onValueChange={onThemeChange}
                  options={[{ value: "light", label: "浅色" }, { value: "dark", label: "深色" }, { value: "system", label: "跟随系统" }]}
                />
              </div>

              <div className="pt-6 border-t border-hairline flex items-center justify-between gap-4">
                <div className="min-w-0 space-y-1">
                  <div className="text-ui font-medium text-ink">实验室与高级功能</div>
                  <p className="text-micro text-ink-muted">演化、联邦与实验开关</p>
                </div>
                <Switch
                  ariaLabel="实验室与高级功能" checked={labMode}
                  onCheckedChange={(next) => {
                    setLabMode(next);
                    onToast(next ? "已开启实验室与高级功能" : "已关闭实验室与高级功能");
                  }}
                />
              </div>

              {activeSpace ? (
                <div className="pt-6 border-t border-hairline space-y-2">
                  <div className="text-ui font-medium text-ink">关联本地文件夹到「{activeSpace.name}」</div>
                  <div className="flex items-center gap-2">
                    <div className="flex-1 min-w-0">
                      <Input aria-label="本地文件夹绝对路径" prefixIcon="folder" value={mountPath} onValueChange={setMountPath} placeholder="例如 /Users/you/Documents/Project" />
                    </div>
                    <Button
                      variant="secondary" size="md" disabled={!mountPath.trim()}
                      onClick={() => { const t = mountPath.trim(); if (t) void onMountFolder(activeSpace.id, t).then(() => setMountPath("")); }}
                    >
                      关联文件夹
                    </Button>
                  </div>
                </div>
              ) : null}

              {connectedDeviceLabel && onSwitchDevice ? (
                <div className="pt-6 border-t border-hairline flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-ui font-medium text-ink">当前连接设备</div>
                    <p className="text-micro text-ink-muted mt-1 truncate">{connectedDeviceLabel}</p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <Button
                      variant="secondary"
                      size="sm"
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
                        size="sm"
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
                <div className="pt-6 border-t border-hairline flex flex-wrap items-center justify-between gap-3">
                  <div className="text-ui font-medium text-ink">当前浏览器会话</div>
                  <Button variant="secondary" size="sm" onClick={() => void onLogout()}>退出登录</Button>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </Dialog>
  );
}
