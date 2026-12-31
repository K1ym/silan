import { useCallback, useEffect, useMemo, useState } from "react";
import type {
  ModelProbeOverview,
  RuntimeModelSettings,
  SecretMetadata,
  Space,
} from "@silan/contracts";
import {
  Badge,
  Button,
  CollapsibleSection,
  ErrorBanner,
  Icon,
  Input,
  ProviderGlyph,
  SegmentedControl,
  SelectField,
} from "@silan/ui/components";
import { silanApi, type ModelCatalogEntry } from "../transport/api.ts";
import { systemApi } from "../transport/system-api.ts";
import { CustomGatewaysPanel } from "./VaultBudgetSettingsPanel.tsx";

interface BuiltinProviderDescriptor {
  readonly id: string;
  readonly label: string;
  readonly secretName: string | null;
  readonly defaultBaseUrl: string;
  readonly fallbackModels: ReadonlyArray<{ readonly id: string; readonly label: string }>;
  readonly keylessLocal?: boolean;
}

const BUILTIN_PROVIDERS: readonly BuiltinProviderDescriptor[] = [
  {
    id: "openai",
    label: "OpenAI",
    secretName: "OPENAI_API_KEY",
    defaultBaseUrl: "https://api.openai.com/v1",
    fallbackModels: [
      { id: "gpt-4.1", label: "GPT-4.1" },
      { id: "o3-mini", label: "o3-mini" },
    ],
  },
  {
    id: "anthropic",
    label: "Anthropic",
    secretName: "ANTHROPIC_API_KEY",
    defaultBaseUrl: "https://api.anthropic.com/v1",
    fallbackModels: [
      { id: "claude-sonnet-4-5", label: "Claude Sonnet 4.5" },
      { id: "claude-haiku-3-5", label: "Claude Haiku 3.5" },
    ],
  },
  {
    id: "google",
    label: "Google Gemini",
    secretName: "GEMINI_API_KEY",
    defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta",
    fallbackModels: [
      { id: "gemini-2.5-pro", label: "Gemini 2.5 Pro" },
      { id: "gemini-2.5-flash", label: "Gemini 2.5 Flash" },
    ],
  },
  {
    id: "deepseek",
    label: "DeepSeek",
    secretName: "DEEPSEEK_API_KEY",
    defaultBaseUrl: "https://api.deepseek.com/v1",
    fallbackModels: [
      { id: "deepseek-chat", label: "DeepSeek Chat" },
      { id: "deepseek-reasoner", label: "DeepSeek Reasoner" },
    ],
  },
  {
    id: "qwen",
    label: "通义千问 Qwen",
    secretName: "DASHSCOPE_API_KEY",
    defaultBaseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    fallbackModels: [
      { id: "qwen-max", label: "Qwen Max" },
      { id: "qwen-plus", label: "Qwen Plus" },
    ],
  },
  {
    id: "ollama",
    label: "Ollama 本地",
    secretName: null,
    defaultBaseUrl: "http://127.0.0.1:11434/v1",
    fallbackModels: [{ id: "qwen2.5:14b", label: "Qwen 2.5 14B" }],
    keylessLocal: true,
  },
];

export interface ModelsRoutingSettingsPanelProps {
  readonly open: boolean;
  readonly activeSpace: Space | null;
  readonly refreshTick?: number;
  readonly onSettingsSaved?: () => void;
  readonly onToast: (msg: string) => void;
}

export function ModelsRoutingSettingsPanel({
  open,
  activeSpace,
  refreshTick = 0,
  onSettingsSaved,
  onToast,
}: ModelsRoutingSettingsPanelProps) {
  const [settings, setSettings] = useState<RuntimeModelSettings | null>(null);
  const [catalog, setCatalog] = useState<ModelCatalogEntry[]>([]);
  const [secrets, setSecrets] = useState<SecretMetadata[]>([]);
  const [probe, setProbe] = useState<ModelProbeOverview | null>(null);
  const [modelError, setModelError] = useState<string | null>(null);

  const [expandedProviderId, setExpandedProviderId] = useState<string | null>(null);
  const [providerInputDraft, setProviderInputDraft] = useState("");
  const [savingProviderId, setSavingProviderId] = useState<string | null>(null);
  const [savingDefaultRoute, setSavingDefaultRoute] = useState(false);
  const [gatewaysOpen, setGatewaysOpen] = useState(false);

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
    } else if (msRes.status === "rejected") {
      setModelError(msRes.reason instanceof Error ? msRes.reason.message : "读取模型设置失败");
    }
    if (catRes.status === "fulfilled") setCatalog(catRes.value);
    if (secsRes.status === "fulfilled") setSecrets(secsRes.value.filter((s) => !s.revoked));
    if (probeRes.status === "fulfilled") setProbe(probeRes.value);
  }, [activeSpace?.id]);

  useEffect(() => {
    if (!open) return;
    setExpandedProviderId(null);
    setProviderInputDraft("");
    void loadModelState();
  }, [open, refreshTick, loadModelState]);

  // Guard strictly against empty/whitespace modelId so /api/settings/model/profile never returns HTTP 400
  useEffect(() => {
    if (!open) return;
    const cleanProvider = (settings?.defaultProvider ?? "").trim();
    const cleanModelId = (settings?.defaultModelId ?? "").trim();
    if (!cleanProvider || !cleanModelId) return;
    void silanApi.getModelProfile(cleanProvider, cleanModelId).catch(() => undefined);
  }, [open, settings?.defaultModelId, settings?.defaultProvider]);

  const isBuiltinProviderConfigured = useCallback(
    (prov: BuiltinProviderDescriptor): boolean => {
      if (prov.secretName) {
        const hasVault = secrets.some(
          (s) => !s.revoked && s.name.toUpperCase() === prov.secretName!.toUpperCase(),
        );
        if (hasVault) return true;
      }
      const probed =
        probe?.providers?.some(
          (p) => p.provider.toLowerCase() === prov.id.toLowerCase() && p.configured,
        ) ||
        probe?.configuredProviders?.some((cp) => cp.toLowerCase() === prov.id.toLowerCase());
      if (probed) return true;
      if (prov.keylessLocal) {
        return Boolean(
          settings?.customGateways?.some(
            (g) => g.enabled && g.providerId.toLowerCase() === prov.id.toLowerCase(),
          ),
        );
      }
      return false;
    },
    [probe?.configuredProviders, probe?.providers, secrets, settings?.customGateways],
  );

  const resolveModelsForBuiltin = useCallback(
    (
      prov: BuiltinProviderDescriptor,
    ): ReadonlyArray<{ readonly id: string; readonly label: string }> => {
      const catModels = catalog
        .filter((c) => c.modelType === "chat" && c.providerFamily.toLowerCase() === prov.id)
        .map((c) => ({ id: c.id, label: c.displayName || c.id }));
      if (catModels.length > 0) return catModels;
      if (prov.keylessLocal) {
        const gw = settings?.customGateways?.find(
          (g) => g.providerId.toLowerCase() === prov.id.toLowerCase(),
        );
        if (gw && gw.models.length > 0) {
          return gw.models.map((m) => ({ id: m.id, label: m.name || m.id }));
        }
      }
      return prov.fallbackModels;
    },
    [catalog, settings?.customGateways],
  );

  const sortedBuiltinProviders = useMemo(() => {
    const withStatus = BUILTIN_PROVIDERS.map((prov, index) => ({
      ...prov,
      configured: isBuiltinProviderConfigured(prov),
      index,
    }));
    return withStatus.sort((a, b) => {
      if (a.configured !== b.configured) return a.configured ? -1 : 1;
      return a.index - b.index;
    });
  }, [isBuiltinProviderConfigured]);

  const readyModelOptions = useMemo(() => {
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

    for (const builtin of sortedBuiltinProviders) {
      if (!builtin.configured) continue;
      for (const m of resolveModelsForBuiltin(builtin)) {
        addOption(builtin.id, builtin.label, m.id, m.label);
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

    if (
      settings?.defaultProvider &&
      settings?.defaultModelId &&
      (probe?.anyConfigured === true || out.length > 0)
    ) {
      const provLabel =
        BUILTIN_PROVIDERS.find((b) => b.id === settings.defaultProvider)?.label ??
        settings.customGateways?.find((g) => g.providerId === settings.defaultProvider)?.label ??
        settings.defaultProvider;
      addOption(settings.defaultProvider, provLabel, settings.defaultModelId);
    }

    return out;
  }, [probe?.anyConfigured, resolveModelsForBuiltin, settings, sortedBuiltinProviders]);

  const activeGlobalDefaultKey =
    settings?.defaultProvider && settings?.defaultModelId
      ? `${settings.defaultProvider}::${settings.defaultModelId}`
      : "";

  const activeDefaultProviderId =
    settings?.defaultProvider ||
    (readyModelOptions[0] ? readyModelOptions[0].value.split("::")[0] : "auto");

  const effectiveThinkingEffort: "low" | "medium" | "high" =
    settings?.defaultThinkingEffort === "high"
      ? "high"
      : settings?.defaultThinkingEffort === "low"
        ? "low"
        : "medium";

  const handleQuickSwitchGlobalDefault = async (compositeKey: string) => {
    const sepIdx = compositeKey.indexOf("::");
    if (sepIdx <= 0) return;
    const nextProv = compositeKey.slice(0, sepIdx);
    const nextMod = compositeKey.slice(sepIdx + 2);
    if (!nextProv || !nextMod) return;
    setSavingDefaultRoute(true);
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
      await loadModelState();
      onSettingsSaved?.();
      onToast("已切换全局默认模型");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "切换默认模型失败";
      setModelError(msg);
      onToast(`切换失败：${msg}`);
    } finally {
      setSavingDefaultRoute(false);
    }
  };

  const handleSaveThinkingEffort = async (nextEffort: "low" | "medium" | "high") => {
    setSavingDefaultRoute(true);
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
        defaultThinkingEffort: nextEffort,
      });
      setSettings(saved.settings);
      onSettingsSaved?.();
    } catch (err) {
      setModelError(err instanceof Error ? err.message : "更新思考深度失败");
    } finally {
      setSavingDefaultRoute(false);
    }
  };

  const handleSetProviderAsDefault = async (prov: BuiltinProviderDescriptor) => {
    const firstModel = resolveModelsForBuiltin(prov)[0]?.id;
    if (!firstModel) return;
    await handleQuickSwitchGlobalDefault(`${prov.id}::${firstModel}`);
  };

  const handleVerifyAndSaveProvider = async (prov: BuiltinProviderDescriptor) => {
    const trimmed = providerInputDraft.trim();
    if (!prov.keylessLocal && !trimmed) {
      setModelError(`请粘贴 ${prov.label} 的 API Key`);
      return;
    }

    setSavingProviderId(prov.id);
    setModelError(null);
    try {
      const currentSettings: RuntimeModelSettings = settings ?? {
        defaultProvider: null,
        defaultModelId: null,
        defaultThinkingEffort: "medium",
        customGateways: [],
      };
      const hasExistingGlobalDefault = Boolean(
        currentSettings.defaultProvider && currentSettings.defaultModelId,
      );

      let firstModelId = resolveModelsForBuiltin(prov)[0]?.id ?? prov.fallbackModels[0]!.id;

      if (prov.keylessLocal) {
        const targetUrl = trimmed || prov.defaultBaseUrl;
        let fetchedIds: string[] = [];
        try {
          const fetched = await systemApi.fetchGatewayModels({
            baseUrl: targetUrl,
            apiFormat: "openai-completions",
            providerId: prov.id,
          });
          fetchedIds = fetched.models.map((m) => m.id).filter(Boolean);
        } catch {
          // Allow saving local endpoint even while Ollama process is temporarily asleep
        }
        const modelIds = fetchedIds.length > 0 ? fetchedIds.slice(0, 24) : [firstModelId];
        firstModelId = modelIds[0]!;
        const existingOther = (currentSettings.customGateways ?? []).filter(
          (g) => g.providerId.toLowerCase() !== prov.id.toLowerCase(),
        );
        const saved = await systemApi.saveModelSettings({
          ...currentSettings,
          ...(!hasExistingGlobalDefault
            ? { defaultProvider: prov.id, defaultModelId: firstModelId }
            : {}),
          customGateways: [
            ...existingOther,
            {
              id: `gw_ollama_${Date.now().toString(36)}`,
              providerId: "ollama",
              label: prov.label,
              baseUrl: targetUrl,
              apiFormat: "openai-completions",
              secretName: null,
              models: modelIds.map((id) => ({
                id,
                contextWindow: 128_000,
                reasoning: /r1|reasoner|qwq|thinking/i.test(id),
                cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
                pricingMode: "unknown" as const,
              })),
              enabled: true,
            },
          ],
        });
        setSettings(saved.settings);
      } else if (prov.secretName) {
        const existingSecret = secrets.find(
          (s) => !s.revoked && s.name.toUpperCase() === prov.secretName!.toUpperCase(),
        );
        if (existingSecret) {
          await systemApi.rotateSecret(existingSecret.id, {
            value: trimmed,
            callerSpaceId: existingSecret.spaceId,
          });
        } else {
          await systemApi.storeSecret({
            name: prov.secretName,
            value: trimmed,
            spaceId: null,
            kind: "api_key",
          });
        }

        // CRITICAL ORTHOGONAL RULE:
        // Auto-activate global default ONLY when no global default was configured yet;
        // NEVER overwrite an already-chosen global default when saving a 2nd/3rd provider key!
        if (!hasExistingGlobalDefault) {
          const saved = await systemApi.saveModelSettings({
            ...currentSettings,
            defaultProvider: prov.id,
            defaultModelId: firstModelId,
            defaultThinkingEffort:
              currentSettings.defaultThinkingEffort === "off"
                ? "medium"
                : currentSettings.defaultThinkingEffort,
          });
          setSettings(saved.settings);
        }
      }

      setExpandedProviderId(null);
      setProviderInputDraft("");
      await loadModelState();
      onSettingsSaved?.();
      onToast(
        hasExistingGlobalDefault
          ? `已保存 ${prov.label} 密钥（全局默认模型保持不变）`
          : `已激活 ${prov.label} 并设为全局默认`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : "保存服务商密钥失败";
      setModelError(msg);
      onToast(`保存失败：${msg}`);
    } finally {
      setSavingProviderId(null);
    }
  };

  const customGatewayCount = settings?.customGateways?.length ?? 0;

  return (
    <div className="space-y-6">
      {modelError ? (
        <ErrorBanner
          title="模型配置提示"
          message={modelError}
          onDismiss={() => setModelError(null)}
        />
      ) : null}

      {/* Layer 1: 默认对话路由 (Orthogonal Global Routing Table) */}
      <section aria-label="全局默认模型" className="space-y-2">
        <div className="text-micro font-medium text-ink-muted">默认对话路由</div>
        <div className="rounded-card border border-hairline bg-surface divide-y divide-hairline">
          <div className="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <span className="text-caption font-medium text-ink shrink-0">全局默认模型</span>
            {readyModelOptions.length > 0 ? (
              <div className="w-full sm:w-[296px]">
                <SelectField
                  ariaLabel="切换全局默认模型"
                  disabled={savingDefaultRoute}
                  value={activeGlobalDefaultKey || readyModelOptions[0]!.value}
                  onValueChange={(val) => void handleQuickSwitchGlobalDefault(val)}
                  options={readyModelOptions}
                  leading={
                    <ProviderGlyph
                      provider={activeDefaultProviderId}
                      size={14}
                      className="text-ink-secondary"
                    />
                  }
                />
              </div>
            ) : (
              <span className="text-micro text-ink-muted">
                配置下方任一服务商密钥后自动激活
              </span>
            )}
          </div>

          <div className="px-4 py-3 flex flex-wrap items-center justify-between gap-3">
            <span className="text-caption font-medium text-ink">默认思考深度</span>
            <SegmentedControl
              ariaLabel="默认思考深度"
              value={effectiveThinkingEffort}
              onValueChange={(val) => void handleSaveThinkingEffort(val)}
              options={[
                { value: "low", label: "轻量" },
                { value: "medium", label: "均衡" },
                { value: "high", label: "深度" },
              ]}
            />
          </div>
        </div>
      </section>

      {/* Layer 2: 模型服务商 (Unified Provider Accordion List) */}
      <section aria-label="模型服务商" className="space-y-2">
        <div className="text-micro font-medium text-ink-muted">模型服务商</div>
        <div className="rounded-card border border-hairline bg-surface divide-y divide-hairline">
          {sortedBuiltinProviders.map((prov) => {
            const isExpanded = expandedProviderId === prov.id;
            const isDefault =
              settings?.defaultProvider?.toLowerCase() === prov.id.toLowerCase();
            const isSavingThis = savingProviderId === prov.id;

            return (
              <div key={prov.id} className="px-4 py-2.5 space-y-2.5">
                <div className="min-h-[28px] flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <ProviderGlyph
                      provider={prov.id}
                      size={16}
                      className={prov.configured ? "text-ink" : "text-ink-muted"}
                    />
                    <span
                      className={`text-caption truncate ${
                        prov.configured ? "font-medium text-ink" : "text-ink-secondary"
                      }`}
                    >
                      {prov.label}
                    </span>
                    {prov.configured ? (
                      <span className="inline-flex items-center gap-1 text-micro text-success shrink-0">
                        <span
                          className="size-1.5 rounded-pill bg-success-dot"
                          aria-hidden="true"
                        />
                        <span>已就绪</span>
                      </span>
                    ) : null}
                    {isDefault && prov.configured ? (
                      <Badge tone="accent" size="xs">
                        默认
                      </Badge>
                    ) : null}
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {prov.configured && !isDefault ? (
                      <Button
                        variant="ghost"
                        size="xs"
                        disabled={savingDefaultRoute}
                        onClick={() => void handleSetProviderAsDefault(prov)}
                      >
                        设为默认
                      </Button>
                    ) : null}
                    <Button
                      variant="secondary"
                      size="xs"
                      aria-label={`${isExpanded ? "收起" : prov.configured ? "更新密钥" : "配置密钥"} ${prov.label}`}
                      onClick={() => {
                        setModelError(null);
                        setProviderInputDraft("");
                        setExpandedProviderId(isExpanded ? null : prov.id);
                      }}
                    >
                      {isExpanded ? "收起" : prov.configured ? "更新密钥" : "配置密钥"}
                    </Button>
                  </div>
                </div>

                {isExpanded ? (
                  <div className="pt-1 pb-0.5 flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                    <div className="flex-1 min-w-0">
                      <Input
                        size="sm"
                        variant="surface"
                        type={prov.keylessLocal ? "url" : "password"}
                        revealable={!prov.keylessLocal}
                        autoComplete="off"
                        aria-label={`${prov.label} API Key`}
                        value={providerInputDraft}
                        onValueChange={setProviderInputDraft}
                        placeholder={
                          prov.keylessLocal
                            ? `接口地址（留空使用 ${prov.defaultBaseUrl}）`
                            : prov.configured
                              ? "粘贴新的 API Key 轮换保存…"
                              : "粘贴 API Key（加密存入本机保险库）"
                        }
                        autoFocus
                      />
                    </div>
                    <Button
                      variant="primary"
                      size="xs"
                      disabled={
                        isSavingThis || (!prov.keylessLocal && !providerInputDraft.trim())
                      }
                      onClick={() => void handleVerifyAndSaveProvider(prov)}
                    >
                      {isSavingThis ? "保存中…" : "验证并保存"}
                    </Button>
                  </div>
                ) : null}
              </div>
            );
          })}

          <div className="px-4 py-2.5">
            <CollapsibleSection
              open={gatewaysOpen || customGatewayCount > 0}
              onOpenChange={setGatewaysOpen}
              triggerClassName="w-full min-h-[28px] flex items-center justify-between gap-3 text-left cursor-pointer"
              panelClassName="pt-3"
              trigger={
                <>
                  <div className="flex flex-wrap items-center gap-2">
                    <ProviderGlyph provider="relay" size={16} className="text-ink-muted" />
                    <span className="text-caption font-medium text-ink">
                      接入本机或自定义接口
                    </span>
                    {customGatewayCount > 0 ? (
                      <Badge tone="neutral" size="xs" className="tabular-nums">
                        已配置 {customGatewayCount} 个
                      </Badge>
                    ) : null}
                  </div>
                  <Icon
                    name={gatewaysOpen || customGatewayCount > 0 ? "chevronUp" : "chevronDown"}
                    size="sm"
                    className="text-ink-muted shrink-0"
                  />
                </>
              }
            >
              <CustomGatewaysPanel
                embedded
                settings={settings}
                secrets={secrets}
                onSettingsUpdated={(next) => {
                  setSettings(next);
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
        </div>
      </section>
    </div>
  );
}
