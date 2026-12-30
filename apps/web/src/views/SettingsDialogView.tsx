import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import type {
  FetchedGatewayModelEntry,
  GatewayApiFormat,
  ModelProbeOverview,
  RuntimeModelSettings,
  SecretMetadata,
  Space,
} from "@silan/contracts";
import {
  Badge,
  Button,
  Combobox,
  Dialog,
  ErrorBanner,
  Icon,
  Input,
  SegmentedControl,
  SelectField,
  Tabs,
  type BadgeTone,
  type ComboboxOption,
  type TabItem,
} from "@silan/ui/components";
import { silanApi, type ModelCatalogEntry, type ResolvedModelProfileView } from "../transport/api.ts";
import { systemApi } from "../transport/system-api.ts";
import { BackupPrivacySettingsPanel } from "./BackupPrivacySettingsPanel.tsx";
import { ExecutionPolicySettingsCard } from "./ExecutionPolicySettingsCard.tsx";
import { ImeDevicesSettingsPanel } from "./ImeDevicesSettingsPanel.tsx";
import { CustomGatewaysPanel, VaultBudgetSettingsPanel } from "./VaultBudgetSettingsPanel.tsx";

const LazyConnectorsMcpPanel = lazy(() =>
  import("./ConnectorsMcpPanel.tsx").then((m) => ({ default: m.ConnectorsMcpPanel })),
);

const LazySharedSpacesPanel = lazy(() =>
  import("./SharedSpacesPanel.tsx").then((m) => ({ default: m.SharedSpacesPanel })),
);

export type SettingsTab =
  | "model"
  | "vault"
  | "connectors"
  | "shared"
  | "devices"
  | "privacy"
  | "appearance";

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
  readonly onToast: (msg: string) => void;
}

const SETTINGS_TABS: readonly TabItem[] = [
  { value: "model", label: "模型与网关", icon: "sparkles" },
  { value: "vault", label: "额度与保险库", icon: "key" },
  { value: "connectors", label: "连接与 MCP", icon: "wrench" },
  { value: "shared", label: "共享空间", icon: "users" },
  { value: "devices", label: "设备与节点", icon: "smartphone" },
  { value: "privacy", label: "隐私与备份", icon: "shield" },
  { value: "appearance", label: "外观与系统", icon: "sliders" },
];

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
  if (source === "env_and_vault") return { label: "环境变量 + 本机保险库", tone: "success" };
  if (source === "vault") return { label: "本机保险库已配置", tone: "success" };
  if (source === "env") return { label: "环境变量已配置", tone: "success" };
  if (source === "keyless") return { label: "免密钥本机服务", tone: "accent" };
  return { label: "尚未配置", tone: "neutral" };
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
  onSpacesChanged,
  onLogout,
  onToast,
}: SettingsDialogViewProps) {
  const [tab, setTab] = useState<SettingsTab>(initialTab ?? "model");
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
    if (open && initialTab) setTab(initialTab);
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

  useEffect(() => {
    if (!open || tab !== "model") return;
    let cancelled = false;
    void silanApi
      .getModelProfile(provider || undefined, modelId.trim() || undefined)
      .then((profile) => { if (!cancelled) setModelProfile(profile); })
      .catch(() => { if (!cancelled) setModelProfile(null); });
    return () => { cancelled = true; };
  }, [open, tab, provider, modelId]);

  const providerOptions = useMemo(() => {
    const items: Array<{ value: string; label: string }> = BUILTIN_PROVIDERS.map((p) => ({
      value: p.id,
      label: p.label,
    }));
    for (const gw of settings?.customGateways ?? []) {
      if (gw.enabled && !items.some((item) => item.value === gw.providerId)) {
        items.push({ value: gw.providerId, label: `${gw.label}（自定义网关）` });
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
      map.set(m.id, { value: m.id, label: m.name ?? m.id, description: meta.join(" · ") || "上游实时列表" });
    }
    for (const m of activeCustomGw?.models ?? []) {
      if (!map.has(m.id)) {
        map.set(m.id, { value: m.id, label: m.name ?? m.id, description: `${Math.round(m.contextWindow / 1000)}K · 自定义网关` });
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
  const hasStoredKey = secrets.some((s) => s.name.toUpperCase() === expectedSecretName.toUpperCase());
  const providerProbe = probe?.providers.find((p) => p.provider.toLowerCase() === provider.toLowerCase());
  const credBadge = formatCredentialSource(
    providerProbe?.source ?? (activeCustomGw && !activeCustomGw.secretName ? "keyless" : hasStoredKey ? "vault" : "none"),
  );

  const handleFetchUpstreamModels = async () => {
    const defaults = PROVIDER_GATEWAY_DEFAULTS[provider];
    const baseUrl = activeCustomGw?.baseUrl ?? defaults?.baseUrl;
    const apiFormat = activeCustomGw?.apiFormat ?? defaults?.apiFormat ?? "openai-completions";
    if (!baseUrl) return onToast("当前服务商未配置网关地址，请直接输入模型 ID");
    setFetchingUpstream(true);
    setModelError(null);
    try {
      const res = await systemApi.fetchGatewayModels({
        baseUrl,
        apiFormat,
        providerId: provider,
        ...(apiKeyInput.trim() ? { apiKey: apiKeyInput.trim() } : hasStoredKey ? { secretName: expectedSecretName } : {}),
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
        await systemApi.storeSecret({ name: expectedSecretName, value: apiKeyInput.trim(), spaceId: null, kind: "api_key" });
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
      onToast("模型与密钥配置已安全存入本机保险库");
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
      onToast(`已锁定内存加密密钥（锁定纪元 #${res.lockEpoch}）`);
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
      title="设置与系统主权"
      subtitle="所有密钥与数据均保存在本机加密保险库与隔舱中，界面绝不回显密钥明文。"
      width="lg"
    >
      <div className="p-6 space-y-6">
        <div className="overflow-x-auto">
          <Tabs
            ariaLabel="设置分区"
            variant="underline"
            size="sm"
            value={tab}
            onValueChange={(next) => setTab(next as SettingsTab)}
            items={SETTINGS_TABS}
            className="w-full"
          />
        </div>

        {tab === "model" ? (
          <div className="space-y-6">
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
                  <Badge tone={credBadge.tone} size="xs" dot={credBadge.tone === "success"}>{credBadge.label}</Badge>
                  {probe ? <Badge tone={probe.anyConfigured ? "accent" : "neutral"} size="xs">已就绪服务商：{probe.configuredProviders.length}</Badge> : null}
                </div>
                <Button type="button" variant="ghost" size="xs" disabled={fetchingUpstream} onClick={() => void handleFetchUpstreamModels()}>
                  <Icon name="refresh" size="sm" className={fetchingUpstream ? "animate-spin" : undefined} />
                  {fetchingUpstream ? "拉取中…" : "拉取上游模型列表"}
                </Button>
              </div>

              <div className="rounded-control bg-recessed px-4 py-3 text-micro text-ink-secondary flex flex-wrap items-center justify-between gap-2">
                <span>
                  上下文窗口：
                  {modelProfile?.contextWindowKnown ? `${Math.round(modelProfile.contextWindow / 1000)}K tokens` : "以实际服务商为准"}
                  {modelProfile?.workingContext?.tokens ? `（工作窗口 ${Math.round(modelProfile.workingContext.tokens / 1000)}K）` : ""}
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

              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-caption font-medium text-ink-secondary">服务商 API Key（{expectedSecretName}）</span>
                  <Badge tone={hasStoredKey ? "success" : "neutral"} size="xs">{hasStoredKey ? "已存入保险库" : "保险库未写入"}</Badge>
                </div>
                <Input
                  aria-label="服务商 API Key"
                  type="password"
                  revealable
                  value={apiKeyInput}
                  onValueChange={setApiKeyInput}
                  placeholder={hasStoredKey ? "留空保持现有密钥，或输入新密钥覆盖" : "粘贴 API Key（仅加密写入本机保险库）"}
                  autoComplete="off"
                />
              </div>

              <div className="flex items-center justify-between gap-3 pt-2">
                <span className="text-micro text-ink-muted">未配置密钥时，笔记、画布与文件浏览仍完全可用。</span>
                <Button type="submit" variant="primary" size="md" disabled={savingModel}>
                  {savingModel ? "保存中…" : "保存配置"}
                </Button>
              </div>
            </form>

            <CustomGatewaysPanel
              settings={settings}
              secrets={secrets}
              onSettingsUpdated={(next) => { setSettings(next); onSettingsSaved?.(); }}
              onToast={onToast}
            />
          </div>
        ) : null}

        {tab === "vault" ? (
          <VaultBudgetSettingsPanel open={open && tab === "vault"} activeSpace={activeSpace} onSecretsChanged={() => void loadModelState()} onToast={onToast} />
        ) : null}

        {tab === "connectors" ? (
          <Suspense fallback={<p className="text-caption text-ink-muted py-6">正在载入连接与 MCP 配置…</p>}>
            <LazyConnectorsMcpPanel
              spaces={resolvedSpaces}
              activeSpaceId={resolvedActiveSpaceId}
              open={open && tab === "connectors"}
              onToast={onToast}
            />
          </Suspense>
        ) : null}

        {tab === "shared" ? (
          <Suspense fallback={<p className="text-caption text-ink-muted py-6">正在载入端到端加密共享空间…</p>}>
            <LazySharedSpacesPanel
              personalSpaces={resolvedSpaces}
              activeSpaceId={resolvedActiveSpaceId}
              open={open && tab === "shared"}
              onSharedSpacesChanged={onSpacesChanged}
              onToast={onToast}
            />
          </Suspense>
        ) : null}

        {tab === "devices" ? (
          <ImeDevicesSettingsPanel open={open && tab === "devices"} activeSpace={activeSpace} onToast={onToast} />
        ) : null}

        {tab === "privacy" ? (
          <BackupPrivacySettingsPanel open={open && tab === "privacy"} onToast={onToast} />
        ) : null}

        {tab === "appearance" ? (
          <div className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-ui font-medium text-ink">外观主题</div>
                <div className="text-micro text-ink-muted mt-1">默认采用清透中性白面与丝绒勿忘我蓝</div>
              </div>
              <SegmentedControl
                ariaLabel="外观主题选择"
                value={theme}
                onValueChange={onThemeChange}
                options={[{ value: "light", label: "浅色" }, { value: "dark", label: "深色" }, { value: "system", label: "跟随系统" }]}
              />
            </div>

            <div className="pt-4 border-t border-hairline">
              <ExecutionPolicySettingsCard
                open={open && tab === "appearance"}
                onToast={onToast}
              />
            </div>

            <div className="pt-4 border-t border-hairline flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-ui font-medium text-ink">锁定本机内存密钥（KEK）</div>
                <div className="text-micro text-ink-muted mt-1">立即清零守护进程内存中的隔舱加密密钥并推进锁定纪元。</div>
              </div>
              {!confirmLock ? (
                <Button variant="secondary" size="sm" onClick={() => setConfirmLock(true)}>
                  <Icon name="lock" size="sm" />
                  立即锁定
                </Button>
              ) : (
                <div className="flex items-center gap-2">
                  <Button variant="danger" size="sm" disabled={lockingSystem} onClick={() => void handleLockSystem()}>
                    {lockingSystem ? "锁定中…" : "确认锁定"}
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => setConfirmLock(false)}>取消</Button>
                </div>
              )}
            </div>

            {activeSpace ? (
              <div className="pt-4 border-t border-hairline space-y-4">
                <div className="space-y-2">
                  <div className="text-ui font-medium text-ink">挂载本机目录到「{activeSpace.name}」</div>
                  <p className="text-micro text-ink-muted">零拷贝只读挂载本机绝对路径，不上传、不复制原件。</p>
                  <div className="flex items-center gap-2">
                    <div className="flex-1 min-w-0">
                      <Input aria-label="本机目录绝对路径" prefixIcon="folder" value={mountPath} onValueChange={setMountPath} placeholder="例如 /Users/you/Documents/Project" />
                    </div>
                    <Button
                      variant="secondary"
                      size="md"
                      disabled={!mountPath.trim()}
                      onClick={() => {
                        const target = mountPath.trim();
                        if (target) void onMountFolder(activeSpace.id, target).then(() => setMountPath(""));
                      }}
                    >
                      挂载目录
                    </Button>
                  </div>
                </div>

                <div className="pt-4 border-t border-hairline flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="text-ui font-medium text-danger">彻底遗忘当前空间</div>
                    <div className="text-micro text-ink-muted mt-1">销毁本空间加密密钥并清除所有关联记忆，操作不可恢复。</div>
                  </div>
                  {!confirmForget ? (
                    <Button variant="danger" size="sm" onClick={() => setConfirmForget(true)}>
                      <Icon name="trash" size="sm" />
                      彻底遗忘
                    </Button>
                  ) : (
                    <div className="flex items-center gap-2">
                      <Button variant="danger" size="sm" onClick={() => void onForgetSpace(activeSpace.id).then(() => { setConfirmForget(false); onOpenChange(false); })}>
                        确认彻底销毁
                      </Button>
                      <Button variant="ghost" size="sm" onClick={() => setConfirmForget(false)}>取消</Button>
                    </div>
                  )}
                </div>
              </div>
            ) : null}

            {onLogout ? (
              <div className="pt-4 border-t border-hairline flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-ui font-medium text-ink">当前浏览器会话</div>
                  <div className="text-micro text-ink-muted mt-1">退出后将清除本浏览器的登录 Cookie，并返回欢迎页。</div>
                </div>
                <Button variant="secondary" size="sm" onClick={() => void onLogout()}>退出登录</Button>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}
