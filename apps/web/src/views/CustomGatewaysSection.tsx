import { useMemo, useState } from "react";
import type {
  FetchedGatewayModelEntry,
  GatewayApiFormat,
  ModelGatewayConfig,
  RuntimeModelSettings,
  SecretKind,
  SecretMetadata,
} from "@silan/contracts";
import {
  Badge,
  Button,
  Combobox,
  EmptyState,
  ErrorBanner,
  Icon,
  Input,
  ProviderGlyph,
  SelectField,
  Switch,
  type ComboboxOption,
} from "@silan/ui/components";
import { systemApi } from "../transport/system-api.ts";

const GATEWAY_FORMAT_OPTIONS: ReadonlyArray<{ value: GatewayApiFormat; label: string }> = [
  { value: "openai-completions", label: "OpenAI 兼容接口" },
  { value: "openai-responses", label: "OpenAI Responses 接口" },
  { value: "anthropic-messages", label: "Anthropic 接口" },
  { value: "google-generative-ai", label: "Google Gemini 接口" },
];

const GATEWAY_FORMAT_LABEL: Readonly<Record<GatewayApiFormat, string>> = {
  "openai-completions": "OpenAI 兼容接口",
  "openai-responses": "OpenAI Responses 接口",
  "anthropic-messages": "Anthropic 接口",
  "google-generative-ai": "Google Gemini 接口",
};

const KNOWN_SECRET_LABELS: Readonly<Record<string, string>> = {
  OPENAI_API_KEY: "OpenAI 密钥",
  ANTHROPIC_API_KEY: "Anthropic 密钥",
  GEMINI_API_KEY: "Google Gemini 密钥",
  GOOGLE_API_KEY: "Google 密钥",
  DEEPSEEK_API_KEY: "DeepSeek 密钥",
  OPENROUTER_API_KEY: "OpenRouter 密钥",
  XAI_API_KEY: "xAI 密钥",
  GROQ_API_KEY: "Groq 密钥",
  MISTRAL_API_KEY: "Mistral 密钥",
};

export const SECRET_KIND_OPTIONS: ReadonlyArray<{ value: SecretKind; label: string }> = [
  { value: "api_key", label: "服务密钥" },
  { value: "token", label: "访问令牌" },
  { value: "password", label: "密码" },
  { value: "private_key", label: "私钥" },
  { value: "external_ref", label: "外部凭据引用" },
  { value: "generic", label: "通用凭据" },
];

export const SECRET_KIND_LABEL: Readonly<Record<SecretKind, string>> = {
  api_key: "服务密钥",
  token: "令牌",
  password: "密码",
  private_key: "私钥",
  external_ref: "外部引用",
  generic: "通用",
};

export function formatFriendlySecretName(rawName: string): {
  readonly label: string;
  readonly envKey: string | null;
} {
  const friendly = KNOWN_SECRET_LABELS[rawName.toUpperCase()];
  if (friendly) return { label: friendly, envKey: rawName };
  const gwMatch = /^GATEWAY_([A-Z0-9_]+)_API_KEY$/i.exec(rawName.trim());
  if (gwMatch?.[1]) {
    const prettySlug = gwMatch[1]
      .split("_")
      .filter(Boolean)
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
      .join(" ");
    return { label: `自定义接口密钥（${prettySlug || "Relay"}）`, envKey: rawName };
  }
  return { label: rawName, envKey: null };
}

export function buildGatewaySecretName(providerId: string): string {
  const slug =
    providerId
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 48) || "CUSTOM";
  return `GATEWAY_${slug}_API_KEY`;
}

export function deriveGatewayProviderSlug(
  rawProviderId: string,
  displayLabel: string,
  existingGateways: readonly ModelGatewayConfig[],
): string {
  const explicit = rawProviderId.trim().toLowerCase();
  if (explicit) return explicit;

  const asciiFromLabel = displayLabel
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);

  let hash = 0;
  const seed = displayLabel.trim() || "custom";
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  const base =
    asciiFromLabel && /^[a-z0-9]/.test(asciiFromLabel)
      ? asciiFromLabel
      : `custom-${hash.toString(36).slice(0, 6) || "gw"}`;

  const taken = new Set(existingGateways.map((g) => g.providerId.toLowerCase()));
  if (!taken.has(base)) return base;
  let suffix = 2;
  while (taken.has(`${base}-${suffix}`)) suffix += 1;
  return `${base}-${suffix}`;
}

function slugGatewayId(providerId: string): string {
  const clean = providerId.toLowerCase().replace(/[^a-z0-9._-]/g, "-").slice(0, 32) || "custom";
  return `gw_${clean}_${Date.now().toString(36)}`;
}

export interface CustomGatewaysPanelProps {
  readonly settings: RuntimeModelSettings | null;
  readonly secrets: readonly SecretMetadata[];
  readonly embedded?: boolean;
  readonly onSettingsUpdated: (next: RuntimeModelSettings) => void;
  readonly onSecretsChanged?: () => void;
  readonly onToast: (msg: string) => void;
}

export function CustomGatewaysPanel({
  settings,
  secrets,
  embedded = false,
  onSettingsUpdated,
  onSecretsChanged,
  onToast,
}: CustomGatewaysPanelProps) {
  const [showAddForm, setShowAddForm] = useState(false);
  const [label, setLabel] = useState("");
  const [providerId, setProviderId] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiFormat, setApiFormat] = useState<GatewayApiFormat>("openai-completions");
  const [apiKey, setApiKey] = useState("");
  const [secretName, setSecretName] = useState("");
  const [modelsText, setModelsText] = useState("");
  const [fetchedModelsMap, setFetchedModelsMap] = useState<
    ReadonlyMap<string, FetchedGatewayModelEntry>
  >(() => new Map());
  const [testingId, setTestingId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [editingKeyGwId, setEditingKeyGwId] = useState<string | null>(null);
  const [editingKeyValue, setEditingKeyValue] = useState("");
  const [updatingKeyId, setUpdatingKeyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const secretOptions = useMemo<ComboboxOption[]>(
    () =>
      secrets
        .filter((s) => !s.revoked)
        .map((s) => {
          const display = formatFriendlySecretName(s.name);
          const meta = [display.envKey, SECRET_KIND_LABEL[s.kind] ?? s.kind, `v${s.version}`]
            .filter(Boolean)
            .join(" · ");
          return { value: s.name, label: display.label, description: meta };
        }),
    [secrets],
  );

  const customGateways = settings?.customGateways ?? [];

  const upsertGatewaySecret = async (targetName: string, rawKeyValue: string): Promise<string> => {
    const cleanVal = rawKeyValue.trim();
    const existing = secrets.find(
      (s) => !s.revoked && s.spaceId === null && s.name.toUpperCase() === targetName.toUpperCase(),
    );
    if (existing) {
      await systemApi.rotateSecret(existing.id, { value: cleanVal, callerSpaceId: null });
      onSecretsChanged?.();
      return existing.name;
    }
    try {
      const created = await systemApi.storeSecret({
        name: targetName,
        value: cleanVal,
        spaceId: null,
        kind: "api_key",
      });
      onSecretsChanged?.();
      return created.secret.name;
    } catch (storeErr) {
      const freshSecrets = await systemApi.listSecrets({ includeGlobal: true, includeRevoked: false });
      const matched = freshSecrets.find(
        (s) => !s.revoked && s.spaceId === null && s.name.toUpperCase() === targetName.toUpperCase(),
      );
      if (!matched) throw storeErr;
      await systemApi.rotateSecret(matched.id, { value: cleanVal, callerSpaceId: null });
      onSecretsChanged?.();
      return matched.name;
    }
  };

  const persistGateways = async (nextGateways: ModelGatewayConfig[], successMsg: string) => {
    setSaving(true);
    setError(null);
    try {
      const base: RuntimeModelSettings = settings ?? {
        defaultProvider: null,
        defaultModelId: null,
        defaultThinkingEffort: "off",
        customGateways: [],
      };
      const saved = await systemApi.saveModelSettings({ ...base, customGateways: nextGateways });
      onSettingsUpdated(saved.settings);
      onToast(successMsg);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "保存自定义接口失败";
      setError(msg);
      onToast(`保存失败：${msg}`);
    } finally {
      setSaving(false);
    }
  };

  const handleTestDraft = async () => {
    if (!baseUrl.trim()) return setError("请先填写接口地址");
    setTestingId("__draft__");
    setError(null);
    try {
      const trimmedKey = apiKey.trim();
      const trimmedSecret = secretName.trim();
      const derivedProv = providerId.trim().toLowerCase();
      const res = await systemApi.fetchGatewayModels({
        baseUrl: baseUrl.trim(),
        apiFormat,
        ...(trimmedKey
          ? { apiKey: trimmedKey }
          : trimmedSecret
            ? { secretName: trimmedSecret }
            : {}),
        ...(derivedProv ? { providerId: derivedProv } : {}),
      });
      const nextMap = new Map<string, FetchedGatewayModelEntry>();
      for (const entry of res.models) {
        nextMap.set(entry.id, entry);
      }
      setFetchedModelsMap(nextMap);
      const fetchedIds = res.models.slice(0, 12).map((m) => m.id);
      if (fetchedIds.length > 0) setModelsText(fetchedIds.join(", "));
      onToast(`接口连通成功，获取到 ${res.models.length} 个可用模型`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "测试接口失败";
      setError(msg);
      onToast(`测试失败：${msg}`);
    } finally {
      setTestingId(null);
    }
  };

  const handleAddGateway = async () => {
    const cleanUrl = baseUrl.trim();
    const cleanProv = deriveGatewayProviderSlug(providerId, label || cleanUrl, customGateways);
    const cleanLabel = label.trim() || cleanProv;
    const parsedModels = modelsText.split(/[\n,]/).map((s) => s.trim()).filter(Boolean);
    if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(cleanProv)) {
      return setError("接口标识需以小写字母或数字开头，仅含字母、数字、点、下划线或短横线");
    }
    if (!cleanUrl) return setError("请填写接口地址（例如 http://127.0.0.1:11434/v1）");
    if (parsedModels.length === 0) {
      return setError("请至少填写一个模型名称，或点击「测试并拉取模型」自动填充");
    }

    setSaving(true);
    setError(null);
    try {
      let boundSecretName: string | null = secretName.trim() || null;
      if (apiKey.trim()) {
        const desiredName = boundSecretName ?? buildGatewaySecretName(cleanProv);
        boundSecretName = await upsertGatewaySecret(desiredName, apiKey.trim());
      }

      const nextModels: ModelGatewayConfig["models"] = parsedModels.slice(0, 64).map((id) => {
        const fetched = fetchedModelsMap.get(id);
        const fetchedExt = fetched as
          | (FetchedGatewayModelEntry & { readonly maxTokens?: number })
          | undefined;
        return {
          id,
          ...(fetched?.name ? { name: fetched.name } : {}),
          contextWindow:
            typeof fetched?.contextWindow === "number" && fetched.contextWindow > 0
              ? fetched.contextWindow
              : 128_000,
          ...(typeof fetchedExt?.maxTokens === "number" && fetchedExt.maxTokens > 0
            ? { maxTokens: fetchedExt.maxTokens }
            : {}),
          reasoning:
            typeof fetched?.reasoning === "boolean"
              ? fetched.reasoning
              : /reasoner|r1|thinking|qwq|o1|o3/i.test(id),
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          pricingMode: "unknown" as const,
        };
      });

      const nextGw: ModelGatewayConfig = {
        id: slugGatewayId(cleanProv),
        providerId: cleanProv,
        label: cleanLabel,
        baseUrl: cleanUrl,
        apiFormat,
        secretName: boundSecretName,
        models: nextModels,
        enabled: true,
      };

      const base: RuntimeModelSettings = settings ?? {
        defaultProvider: null,
        defaultModelId: null,
        defaultThinkingEffort: "off",
        customGateways: [],
      };
      const shouldAutoSetDefault = !base.defaultProvider || !base.defaultModelId;
      const saved = await systemApi.saveModelSettings({
        ...base,
        ...(shouldAutoSetDefault && nextModels[0]
          ? { defaultProvider: cleanProv, defaultModelId: nextModels[0].id }
          : {}),
        customGateways: [...customGateways, nextGw],
      });
      onSettingsUpdated(saved.settings);
      onToast(`已添加自定义接口「${cleanLabel}」`);
      setLabel("");
      setProviderId("");
      setBaseUrl("");
      setApiKey("");
      setSecretName("");
      setModelsText("");
      setFetchedModelsMap(new Map());
      setShowAddForm(false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "保存自定义接口失败";
      setError(msg);
      onToast(`保存失败：${msg}`);
    } finally {
      setSaving(false);
    }
  };

  const handleUpdateExistingKey = async (gw: ModelGatewayConfig) => {
    const cleanKey = editingKeyValue.trim();
    if (!cleanKey) return setError("请输入新的 API Key");
    setUpdatingKeyId(gw.id);
    setError(null);
    try {
      const targetSecretName = gw.secretName || buildGatewaySecretName(gw.providerId);
      const savedName = await upsertGatewaySecret(targetSecretName, cleanKey);
      const base: RuntimeModelSettings = settings ?? {
        defaultProvider: null,
        defaultModelId: null,
        defaultThinkingEffort: "off",
        customGateways: [],
      };
      if (gw.secretName !== savedName) {
        const updatedGateways = customGateways.map((item) =>
          item.id === gw.id ? { ...item, secretName: savedName } : item,
        );
        const saved = await systemApi.saveModelSettings({
          ...base,
          customGateways: updatedGateways,
        });
        onSettingsUpdated(saved.settings);
      } else {
        onSettingsUpdated(base);
      }
      setEditingKeyGwId(null);
      setEditingKeyValue("");
      onToast(`已更新接口「${gw.label}」的密钥`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "更新密钥失败";
      setError(msg);
      onToast(`更新失败：${msg}`);
    } finally {
      setUpdatingKeyId(null);
    }
  };

  const handleTestExisting = async (gw: ModelGatewayConfig) => {
    setTestingId(gw.id);
    setError(null);
    try {
      const res = await systemApi.fetchGatewayModels({
        baseUrl: gw.baseUrl,
        apiFormat: gw.apiFormat,
        providerId: gw.providerId,
        ...(gw.secretName ? { secretName: gw.secretName } : {}),
      });
      onToast(`接口「${gw.label}」连通正常，返回 ${res.models.length} 个模型`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "接口探测失败";
      setError(msg);
      onToast(`测试接口失败：${msg}`);
    } finally {
      setTestingId(null);
    }
  };

  return (
    <section
      className={embedded ? "space-y-4" : "pt-6 border-t border-hairline space-y-4"}
      aria-label="自定义模型接口"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        {!embedded ? <h3 className="text-ui font-semibold text-ink">自定义模型接口</h3> : <span />}
        <Button
          variant="secondary"
          size="xs"
          onClick={() => {
            setError(null);
            setShowAddForm((v) => !v);
          }}
        >
          <Icon name={showAddForm ? "x" : "plus"} size="sm" />
          {showAddForm ? "收起表单" : "添加自定义接口"}
        </Button>
      </div>

      {error ? (
        <ErrorBanner title="自定义接口提示" message={error} onDismiss={() => setError(null)} />
      ) : null}

      {showAddForm ? (
        <div className="rounded-card border border-hairline bg-inspector p-3.5 space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input
              label="显示名称"
              aria-label="接口显示名称"
              size="sm"
              variant="surface"
              value={label}
              onValueChange={setLabel}
              placeholder="例如：本机 Ollama"
            />
            <Input
              label="接口标识（选填，留空自动生成）"
              aria-label="自定义接口标识"
              size="sm"
              variant="surface"
              value={providerId}
              onValueChange={setProviderId}
              placeholder="留空按名称自动生成"
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input
              label="接口地址"
              aria-label="自定义接口地址"
              size="sm"
              variant="surface"
              type="url"
              value={baseUrl}
              onValueChange={setBaseUrl}
              placeholder="http://127.0.0.1:11434/v1"
            />
            <div className="space-y-1">
              <span className="text-caption font-medium text-ink-secondary block">接口协议</span>
              <SelectField
                ariaLabel="自定义接口协议"
                value={apiFormat}
                onValueChange={(v) => setApiFormat(v as GatewayApiFormat)}
                options={[...GATEWAY_FORMAT_OPTIONS]}
              />
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input
              label="API Key"
              aria-label="自定义接口 API Key"
              size="sm"
              variant="surface"
              type="password"
              revealable
              autoComplete="off"
              value={apiKey}
              onValueChange={setApiKey}
              placeholder="sk-...（本地免密接口可留空）"
            />
            <Combobox
              label="凭据别名（可选）"
              ariaLabel="接口关联凭据名称"
              size="sm"
              allowCustomValue
              clearable
              value={secretName}
              onValueChange={setSecretName}
              options={secretOptions}
              placeholder="例如：OPENAI_RELAY_KEY"
              emptyMessage="可直接输入或留空自动生成"
            />
          </div>
          <Input
            label="可用模型列表（逗号分隔）"
            aria-label="自定义接口模型列表"
            size="sm"
            variant="surface"
            value={modelsText}
            onValueChange={setModelsText}
            placeholder="例如：Qwen2.5:14b, Llama3.3"
          />
          <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
            <Button
              variant="secondary"
              size="xs"
              disabled={testingId === "__draft__" || !baseUrl.trim()}
              onClick={() => void handleTestDraft()}
            >
              <Icon
                name="refresh"
                size="sm"
                className={testingId === "__draft__" ? "animate-spin" : undefined}
              />
              {testingId === "__draft__" ? "测试中…" : "测试并拉取模型"}
            </Button>
            <Button
              variant="primary"
              size="xs"
              disabled={saving}
              onClick={() => void handleAddGateway()}
            >
              {saving ? "保存中…" : "保存接口"}
            </Button>
          </div>
        </div>
      ) : null}

      {customGateways.length === 0 ? (
        !showAddForm ? <EmptyState compact icon="globe" title="尚未接入自定义接口" /> : null
      ) : (
        <div className="rounded-card border border-hairline bg-surface divide-y divide-hairline">
          {customGateways.map((gw) => {
            const secretDisplay = gw.secretName
              ? formatFriendlySecretName(gw.secretName).label
              : "免密钥";
            const isEditingKey = editingKeyGwId === gw.id;
            const isUpdatingKey = updatingKeyId === gw.id;
            return (
              <div key={gw.id} className="px-3.5 py-2.5 space-y-2">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <ProviderGlyph provider={gw.providerId} size={15} className="text-ink" />
                      <span className="text-caption font-medium text-ink">{gw.label}</span>
                      <Badge tone="neutral" size="xs">{gw.providerId}</Badge>
                    </div>
                    <div className="font-mono text-micro text-ink-muted break-all">{gw.baseUrl}</div>
                    <div className="text-micro text-ink-muted">
                      {GATEWAY_FORMAT_LABEL[gw.apiFormat] ?? gw.apiFormat} · 模型 {gw.models.length} 个 · {secretDisplay}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Switch
                      checked={gw.enabled}
                      disabled={saving}
                      ariaLabel={`启用自定义接口 ${gw.label}`}
                      onCheckedChange={(nextEnabled) => {
                        const updated = customGateways.map((item) =>
                          item.id === gw.id ? { ...item, enabled: nextEnabled } : item,
                        );
                        void persistGateways(
                          updated,
                          nextEnabled ? `已启用接口「${gw.label}」` : `已暂停接口「${gw.label}」`,
                        );
                      }}
                    />
                    <Button
                      variant="secondary"
                      size="xs"
                      disabled={saving || isUpdatingKey}
                      onClick={() => {
                        setError(null);
                        setEditingKeyValue("");
                        setEditingKeyGwId(isEditingKey ? null : gw.id);
                      }}
                    >
                      {gw.secretName ? "更新密钥" : "配置密钥"}
                    </Button>
                    <Button
                      variant="ghost"
                      size="xs"
                      disabled={testingId === gw.id}
                      onClick={() => void handleTestExisting(gw)}
                    >
                      {testingId === gw.id ? "测试中…" : "测试"}
                    </Button>
                    <Button
                      variant="danger"
                      size="xs"
                      disabled={saving}
                      onClick={() =>
                        void persistGateways(
                          customGateways.filter((i) => i.id !== gw.id),
                          `已移除接口「${gw.label}」`,
                        )
                      }
                    >
                      移除
                    </Button>
                  </div>
                </div>
                {isEditingKey ? (
                  <div className="pt-1 flex flex-wrap items-center gap-2">
                    <div className="flex-1 min-w-0">
                      <Input
                        aria-label={`更新 ${gw.label} API Key`}
                        size="sm"
                        variant="surface"
                        type="password"
                        revealable
                        autoComplete="off"
                        value={editingKeyValue}
                        onValueChange={setEditingKeyValue}
                        placeholder="sk-...（粘贴新的 API Key）"
                      />
                    </div>
                    <Button
                      variant="primary"
                      size="xs"
                      disabled={isUpdatingKey || !editingKeyValue.trim()}
                      onClick={() => void handleUpdateExistingKey(gw)}
                    >
                      {isUpdatingKey ? "保存中…" : "保存密钥"}
                    </Button>
                    <Button
                      variant="ghost"
                      size="xs"
                      disabled={isUpdatingKey}
                      onClick={() => {
                        setEditingKeyGwId(null);
                        setEditingKeyValue("");
                      }}
                    >
                      取消
                    </Button>
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
