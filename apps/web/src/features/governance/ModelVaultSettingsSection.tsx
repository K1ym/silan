import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  GatewayApiFormat,
  RuntimeModelSettings,
  SecretMetadata,
} from "@silan/contracts";
import {
  ModelKeySetupCard,
  type ModelProviderId,
  type ModelProviderPreset,
} from "@silan/ui/components";
import type { SilanDaemonClient } from "../../transport/daemon-client.ts";
import { describeDaemonError } from "../../transport/live-actions.ts";
import { DaemonApiError } from "../../transport/types.ts";
import type { ConnectionMode } from "../../workbench/types.ts";

type BuiltinUiProviderId = "anthropic" | "openai" | "gemini";

interface BuiltinProviderSpec {
  readonly uiId: BuiltinUiProviderId;
  readonly daemonProvider: "anthropic" | "openai" | "google";
  readonly label: string;
  readonly secretName: string;
  readonly secretAliases: readonly string[];
  readonly baseUrl: string;
  readonly apiFormat: GatewayApiFormat;
  readonly defaultModels: readonly { id: string; label: string }[];
  readonly unsavedPlaceholder: string;
}

const BUILTIN_PROVIDER_SPECS: readonly BuiltinProviderSpec[] = [
  {
    uiId: "anthropic",
    daemonProvider: "anthropic",
    label: "Anthropic",
    secretName: "ANTHROPIC_API_KEY",
    secretAliases: ["anthropic_api_key", "anthropic"],
    baseUrl: "https://api.anthropic.com",
    apiFormat: "anthropic-messages",
    defaultModels: [
      { id: "claude-sonnet-4-5", label: "Claude Sonnet 4.5" },
      { id: "claude-opus-4-5", label: "Claude Opus 4.5" },
      { id: "claude-sonnet-4", label: "Claude Sonnet 4" },
    ],
    unsavedPlaceholder: "粘贴 Anthropic 访问密钥（sk-ant-…）",
  },
  {
    uiId: "openai",
    daemonProvider: "openai",
    label: "OpenAI",
    secretName: "OPENAI_API_KEY",
    secretAliases: ["openai_api_key", "openai"],
    baseUrl: "https://api.openai.com/v1",
    apiFormat: "openai-completions",
    defaultModels: [
      { id: "gpt-5-2", label: "GPT-5.2" },
      { id: "gpt-5-mini", label: "GPT-5 mini" },
      { id: "gpt-4.1", label: "GPT-4.1" },
    ],
    unsavedPlaceholder: "粘贴 OpenAI 访问密钥（sk-proj-…）",
  },
  {
    uiId: "gemini",
    daemonProvider: "google",
    label: "Gemini",
    secretName: "GEMINI_API_KEY",
    secretAliases: ["gemini_api_key", "google_api_key", "google", "gemini"],
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    apiFormat: "google-generative-ai",
    defaultModels: [
      { id: "gemini-3-pro", label: "Gemini 3 Pro" },
      { id: "gemini-2.5-pro", label: "Gemini 2.5 Pro" },
      { id: "gemini-2.5-flash", label: "Gemini 2.5 Flash" },
    ],
    unsavedPlaceholder: "粘贴 Gemini 访问密钥（AIzaSy…）",
  },
];

function isBuiltinUiProvider(raw: string): raw is BuiltinUiProviderId {
  return raw === "anthropic" || raw === "openai" || raw === "gemini";
}

function toUiProviderId(daemonProvider: string | null | undefined): BuiltinUiProviderId {
  const clean = daemonProvider?.trim().toLowerCase();
  if (clean === "openai") return "openai";
  if (clean === "google" || clean === "gemini") return "gemini";
  return "anthropic";
}

function findMatchingVaultSecret(
  secrets: readonly SecretMetadata[],
  spec: BuiltinProviderSpec,
): SecretMetadata | null {
  const accepted = new Set([
    spec.secretName.toLowerCase(),
    ...spec.secretAliases.map((a) => a.toLowerCase()),
  ]);
  return (
    secrets.find(
      (s) => !s.revoked && s.spaceId === null && accepted.has(s.name.toLowerCase()),
    ) ?? null
  );
}

function parseRuntimeModelSettingsPayload(raw: unknown): RuntimeModelSettings | null {
  if (!raw || typeof raw !== "object") return null;
  const s = raw as Partial<RuntimeModelSettings>;
  if (!("defaultThinkingEffort" in s) && !("customGateways" in s) && !("defaultProvider" in s)) {
    return null;
  }
  return {
    defaultProvider: typeof s.defaultProvider === "string" ? s.defaultProvider : null,
    defaultModelId: typeof s.defaultModelId === "string" ? s.defaultModelId : null,
    defaultThinkingEffort: s.defaultThinkingEffort ?? "off",
    customGateways: Array.isArray(s.customGateways) ? s.customGateways : [],
  };
}

export interface ModelVaultSettingsSectionProps {
  readonly connectionMode: ConnectionMode;
  readonly daemonClient?: SilanDaemonClient;
  readonly onNotify: (message: string) => void;
}

/**
 * Route A First-Screen Model & Local Encrypted Vault Setup Section.
 * - Live mode: binds directly to `GET/PUT /api/settings/model`, `GET/POST /api/secrets`,
 *   `POST /api/secrets/:id/rotate`, and `POST /api/settings/model/fetch-models`.
 * - Zero plaintext key echo, zero stale-closure model corruption on provider switches,
 *   full `customGateways` & `defaultThinkingEffort` preservation even if initial hydration raced/failed,
 *   honest partial-save reporting, and unmount `AbortSignal` cleanup across all requests.
 */
export function ModelVaultSettingsSection({
  connectionMode,
  daemonClient,
  onNotify,
}: ModelVaultSettingsSectionProps) {
  const isLive = connectionMode === "live";

  const [providerId, setProviderId] = useState<BuiltinUiProviderId>("anthropic");
  const [selectedModelByProvider, setSelectedModelByProvider] = useState<
    Record<BuiltinUiProviderId, string>
  >({
    anthropic: "claude-sonnet-4-5",
    openai: "gpt-5-2",
    gemini: "gemini-3-pro",
  });
  const [fetchedModelsByProvider, setFetchedModelsByProvider] = useState<
    Partial<Record<BuiltinUiProviderId, readonly { id: string; label: string }[]>>
  >({});
  const [apiKeyDraft, setApiKeyDraft] = useState("");
  const [vaultSecrets, setVaultSecrets] = useState<readonly SecretMetadata[]>([]);
  const [demoSavedProviders, setDemoSavedProviders] = useState<
    Readonly<Record<BuiltinUiProviderId, boolean>>
  >({
    anthropic: false,
    openai: false,
    gemini: false,
  });
  const [runtimeSettings, setRuntimeSettings] = useState<RuntimeModelSettings | null>(null);
  const [isTesting, setIsTesting] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const userInteractedRef = useRef(false);
  const userEditedModelProvidersRef = useRef<Set<BuiltinUiProviderId>>(new Set());
  const unmountAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const ctrl = new AbortController();
    unmountAbortRef.current = ctrl;
    return () => {
      ctrl.abort();
      unmountAbortRef.current = null;
    };
  }, []);

  const activeSpec = useMemo(
    () => BUILTIN_PROVIDER_SPECS.find((s) => s.uiId === providerId) ?? BUILTIN_PROVIDER_SPECS[0]!,
    [providerId],
  );

  const hydrateLiveModelAndVault = useCallback(
    async (signal?: AbortSignal) => {
      if (!isLive || !daemonClient) return;
      try {
        const [modelRes, secretsRes] = await Promise.all([
          daemonClient.getModelSettings(signal),
          daemonClient.listSecrets({ includeGlobal: true }, signal),
        ]);
        if (signal?.aborted) return;

        if (Array.isArray(secretsRes?.secrets)) {
          setVaultSecrets(secretsRes.secrets);
        }

        const parsedSettings = parseRuntimeModelSettingsPayload(modelRes?.settings);
        if (parsedSettings) {
          setRuntimeSettings(parsedSettings);

          const effectiveProvider =
            parsedSettings.defaultProvider ?? modelRes?.activeDefaultModel?.provider ?? null;
          const effectiveModel =
            parsedSettings.defaultModelId ?? modelRes?.activeDefaultModel?.modelId ?? null;

          if (effectiveProvider) {
            const mappedUi = toUiProviderId(effectiveProvider);
            if (!userInteractedRef.current) {
              setProviderId(mappedUi);
            }
            if (effectiveModel && !userEditedModelProvidersRef.current.has(mappedUi)) {
              setSelectedModelByProvider((prev) => ({ ...prev, [mappedUi]: effectiveModel }));
            }
          }
        }
      } catch (err) {
        if (signal?.aborted) return;
        setStatusMessage(describeDaemonError(err, "读取本机模型与保险库状态失败"));
      }
    },
    [daemonClient, isLive],
  );

  useEffect(() => {
    userInteractedRef.current = false;
    userEditedModelProvidersRef.current.clear();
    if (!isLive || !daemonClient) {
      setRuntimeSettings(null);
      setStatusMessage(null);
      return;
    }
    const ctrl = new AbortController();
    void hydrateLiveModelAndVault(ctrl.signal);
    return () => ctrl.abort();
  }, [daemonClient, hydrateLiveModelAndVault, isLive]);

  const activeVaultSecret = useMemo(
    () => (isLive ? findMatchingVaultSecret(vaultSecrets, activeSpec) : null),
    [activeSpec, isLive, vaultSecrets],
  );

  const isSaved = isLive ? Boolean(activeVaultSecret) : demoSavedProviders[providerId];
  const statusTone: "saved" | "neutral" = isLive && isSaved ? "saved" : "neutral";

  const providerPresets = useMemo<readonly ModelProviderPreset[]>(() => {
    return BUILTIN_PROVIDER_SPECS.map((spec) => {
      const hasSecret = isLive
        ? Boolean(findMatchingVaultSecret(vaultSecrets, spec))
        : demoSavedProviders[spec.uiId];
      const dynamicList = fetchedModelsByProvider[spec.uiId] ?? [];
      const currentSelected = selectedModelByProvider[spec.uiId];
      const mergedMap = new Map<string, { id: string; label: string }>();
      for (const m of spec.defaultModels) mergedMap.set(m.id, m);
      for (const m of dynamicList) {
        if (!mergedMap.has(m.id)) mergedMap.set(m.id, m);
      }
      if (currentSelected && !mergedMap.has(currentSelected)) {
        mergedMap.set(currentSelected, { id: currentSelected, label: currentSelected });
      }
      return {
        id: spec.uiId,
        label: spec.label,
        models: Array.from(mergedMap.values()),
        keyPlaceholder: hasSecret
          ? "已加密存于本机保险库 · 输入新密钥可轮换"
          : spec.unsavedPlaceholder,
      };
    });
  }, [demoSavedProviders, fetchedModelsByProvider, isLive, selectedModelByProvider, vaultSecrets]);

  const defaultStatusNote = isLive
    ? isSaved
      ? `密钥已加密存于本机保险库（${activeVaultSecret?.name ?? activeSpec.secretName} · 零明文回显）`
      : "尚未保存密钥 · 保存后将加密写入本机保险库"
    : isSaved
      ? "预览模式已暂存选择 · 连接本机服务后可写入加密保险库"
      : "离线预览模式 · 连接本机服务后可将密钥加密存入本机保险库";

  const handleProviderChange = (next: ModelProviderId) => {
    const clean = String(next);
    if (isBuiltinUiProvider(clean)) {
      userInteractedRef.current = true;
      setProviderId(clean);
      setApiKeyDraft("");
      setStatusMessage(null);
    }
  };

  const handleModelChange = (nextModel: string, targetProvider?: ModelProviderId) => {
    const cleanTarget = targetProvider ? String(targetProvider) : providerId;
    const slot: BuiltinUiProviderId = isBuiltinUiProvider(cleanTarget) ? cleanTarget : providerId;
    userInteractedRef.current = true;
    userEditedModelProvidersRef.current.add(slot);
    setSelectedModelByProvider((prev) => ({ ...prev, [slot]: nextModel }));
    setStatusMessage(null);
  };

  const handleTestConnection = async ({
    provider,
    model,
    apiKey,
  }: {
    provider: ModelProviderId;
    model: string;
    apiKey: string;
  }) => {
    const cleanProv = String(provider);
    const spec =
      BUILTIN_PROVIDER_SPECS.find((s) => s.uiId === cleanProv) ?? activeSpec;
    const matchedSecret = isLive ? findMatchingVaultSecret(vaultSecrets, spec) : null;
    const trimmedKey = apiKey.trim();

    if (!isLive || !daemonClient) {
      setStatusMessage(`离线预览未发起外网请求（当前选择：${spec.label} · ${model}）`);
      return;
    }
    if (!trimmedKey && !matchedSecret) {
      setStatusMessage("请先输入访问密钥后再测试连接");
      return;
    }

    const signal = unmountAbortRef.current?.signal;
    setIsTesting(true);
    setStatusMessage("正在通过本机守护服务验证上游连通性…");
    try {
      const res = await daemonClient.fetchGatewayModels(
        {
          baseUrl: spec.baseUrl,
          apiFormat: spec.apiFormat,
          providerId: spec.daemonProvider,
          ...(trimmedKey
            ? { apiKey: trimmedKey }
            : matchedSecret
              ? { secretName: matchedSecret.name }
              : {}),
        },
        signal,
      );
      if (signal?.aborted) return;

      const discovered = Array.isArray(res?.models)
        ? res.models.slice(0, 24).map((m) => ({
            id: m.id,
            label: m.name ? `${m.name} (${m.id})` : m.id,
          }))
        : [];
      if (discovered.length > 0) {
        setFetchedModelsByProvider((prev) => ({ ...prev, [spec.uiId]: discovered }));
      }
      const okMsg =
        discovered.length > 0
          ? `连接正常 · ${spec.label} 响应就绪（已同步 ${discovered.length} 个可用模型）`
          : `连接正常 · ${spec.label} 响应就绪`;
      setStatusMessage(okMsg);
      onNotify(okMsg);
    } catch (err) {
      if (signal?.aborted) return;
      const errMsg = describeDaemonError(err, `测试 ${spec.label} 连接失败`);
      setStatusMessage(errMsg);
      onNotify(errMsg);
    } finally {
      if (!signal?.aborted) {
        setIsTesting(false);
      }
    }
  };

  const handleSaveKey = async ({
    provider,
    model,
    apiKey,
  }: {
    provider: ModelProviderId;
    model: string;
    apiKey: string;
  }) => {
    const cleanProv = String(provider);
    const spec =
      BUILTIN_PROVIDER_SPECS.find((s) => s.uiId === cleanProv) ?? activeSpec;
    const matchedSecret = isLive ? findMatchingVaultSecret(vaultSecrets, spec) : null;
    const trimmedKey = apiKey.trim();

    if (!isLive || !daemonClient) {
      if (!trimmedKey && !demoSavedProviders[spec.uiId]) {
        setStatusMessage("请先填写访问密钥");
        return;
      }
      setDemoSavedProviders((prev) => ({ ...prev, [spec.uiId]: true }));
      setApiKeyDraft("");
      const msg = `已在预览模式暂存 ${spec.label}（${model}）；连接本机服务后可写入加密保险库。`;
      setStatusMessage(msg);
      onNotify(msg);
      return;
    }

    if (!trimmedKey && !matchedSecret) {
      setStatusMessage("请填写有效的访问密钥");
      return;
    }

    const signal = unmountAbortRef.current?.signal;
    setIsSaving(true);
    setStatusMessage("正在加密写入本机保险库…");
    let vaultCommittedThisSave = false;

    try {
      // Step 1: Persist or rotate encrypted Vault secret (with 409 race fallback)
      if (trimmedKey) {
        if (matchedSecret) {
          await daemonClient.rotateSecret(
            matchedSecret.id,
            { callerSpaceId: null, value: trimmedKey },
            signal,
          );
        } else {
          try {
            await daemonClient.storeSecret(
              {
                name: spec.secretName,
                spaceId: null,
                kind: "api_key",
                value: trimmedKey,
              },
              signal,
            );
          } catch (storeErr) {
            if (storeErr instanceof DaemonApiError && storeErr.status === 409) {
              const latest = await daemonClient.listSecrets({ includeGlobal: true }, signal);
              const racedSecret = findMatchingVaultSecret(latest.secrets ?? [], spec);
              if (!racedSecret) throw storeErr;
              await daemonClient.rotateSecret(
                racedSecret.id,
                { callerSpaceId: null, value: trimmedKey },
                signal,
              );
            } else {
              throw storeErr;
            }
          }
        }
        vaultCommittedThisSave = true;
        if (!signal?.aborted) {
          setApiKeyDraft("");
          const refreshed = await daemonClient
            .listSecrets({ includeGlobal: true }, signal)
            .catch(() => null);
          if (!signal?.aborted && Array.isArray(refreshed?.secrets)) {
            setVaultSecrets(refreshed.secrets);
          }
        }
      }

      // Step 2: Ensure baseline RuntimeModelSettings is hydrated before PUT so customGateways/defaultThinkingEffort are never wiped
      let baseSettings = runtimeSettings;
      if (!baseSettings) {
        const freshRes = await daemonClient.getModelSettings(signal);
        baseSettings = parseRuntimeModelSettingsPayload(freshRes?.settings) ?? {
          defaultProvider: null,
          defaultModelId: null,
          defaultThinkingEffort: "off",
          customGateways: [],
        };
      }

      const updatedSettings = await daemonClient.updateModelSettings(
        {
          defaultProvider: spec.daemonProvider,
          defaultModelId: model,
          defaultThinkingEffort: baseSettings.defaultThinkingEffort ?? "off",
          customGateways: baseSettings.customGateways ?? [],
        },
        signal,
      );
      if (signal?.aborted) return;

      const parsedUpdated = parseRuntimeModelSettingsPayload(updatedSettings?.settings);
      if (parsedUpdated) {
        setRuntimeSettings(parsedUpdated);
      }

      const savedMsg = vaultCommittedThisSave
        ? `密钥已加密保存在本机保险库 · 默认模型设为 ${model}`
        : `默认模型已更新为 ${spec.label} · ${model}`;
      setStatusMessage(savedMsg);
      onNotify(savedMsg);
    } catch (err) {
      if (signal?.aborted) return;
      const reason = describeDaemonError(err, "更新默认模型配置失败");
      const errMsg = vaultCommittedThisSave
        ? `密钥已加密存入本机保险库，但默认模型配置未完成同步：${reason}`
        : describeDaemonError(err, "保存模型与密钥失败");
      setStatusMessage(errMsg);
      onNotify(errMsg);
    } finally {
      if (!signal?.aborted) {
        setIsSaving(false);
      }
    }
  };

  return (
    <div data-model-vault-settings="">
      <ModelKeySetupCard
        providers={providerPresets}
        provider={providerId}
        model={selectedModelByProvider[providerId]}
        apiKey={apiKeyDraft}
        isSaved={isSaved}
        statusTone={statusTone}
        isTesting={isTesting}
        isSaving={isSaving}
        statusText={statusMessage ?? defaultStatusNote}
        onProviderChange={handleProviderChange}
        onModelChange={handleModelChange}
        onApiKeyChange={(val) => {
          userInteractedRef.current = true;
          setApiKeyDraft(val);
          if (statusMessage) setStatusMessage(null);
        }}
        onTestConnection={(payload) => void handleTestConnection(payload)}
        onSaveKey={(payload) => void handleSaveKey(payload)}
      />
    </div>
  );
}
