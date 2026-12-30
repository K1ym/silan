import { useCallback, useEffect, useMemo, useState } from "react";
import type {
  GatewayApiFormat,
  ModelGatewayConfig,
  RuntimeModelSettings,
  SecretKind,
  SecretMetadata,
  Space,
} from "@silan/contracts";
import {
  Badge,
  Button,
  Combobox,
  EmptyState,
  ErrorBanner,
  Icon,
  Input,
  SelectField,
  Switch,
  Textarea,
  type ComboboxOption,
} from "@silan/ui/components";
import { systemApi, type SecretScanResultView } from "../transport/system-api.ts";
import type { SpendSummaryResponse } from "../transport/types.ts";

const GATEWAY_FORMAT_OPTIONS: ReadonlyArray<{ value: GatewayApiFormat; label: string }> = [
  { value: "openai-completions", label: "OpenAI Completions" },
  { value: "openai-responses", label: "OpenAI Responses" },
  { value: "anthropic-messages", label: "Anthropic Messages" },
  { value: "google-generative-ai", label: "Google Gemini" },
];

const SECRET_KIND_OPTIONS: ReadonlyArray<{ value: SecretKind; label: string }> = [
  { value: "api_key", label: "API Key" },
  { value: "token", label: "访问令牌" },
  { value: "password", label: "密码" },
  { value: "private_key", label: "私钥" },
  { value: "external_ref", label: "外部凭据引用" },
  { value: "generic", label: "通用密钥" },
];

const SECRET_KIND_LABEL: Readonly<Record<SecretKind, string>> = {
  api_key: "API Key",
  token: "令牌",
  password: "密码",
  private_key: "私钥",
  external_ref: "外部引用",
  generic: "通用",
};

function formatUsd(amount: number): string {
  if (!Number.isFinite(amount)) return "$0.00";
  return amount > 0 && amount < 0.01 ? `$${amount.toFixed(4)}` : `$${amount.toFixed(2)}`;
}

function formatTime(epochMs: number | null | undefined): string {
  if (!epochMs || epochMs <= 0) return "暂无";
  try {
    return new Date(epochMs).toLocaleString("zh-CN", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "近期";
  }
}

function slugGatewayId(providerId: string): string {
  const clean = providerId.toLowerCase().replace(/[^a-z0-9._-]/g, "-").slice(0, 32) || "custom";
  return `gw_${clean}_${Date.now().toString(36)}`;
}

export interface CustomGatewaysPanelProps {
  readonly settings: RuntimeModelSettings | null;
  readonly secrets: readonly SecretMetadata[];
  readonly onSettingsUpdated: (next: RuntimeModelSettings) => void;
  readonly onToast: (msg: string) => void;
}

export function CustomGatewaysPanel({
  settings,
  secrets,
  onSettingsUpdated,
  onToast,
}: CustomGatewaysPanelProps) {
  const [showAddForm, setShowAddForm] = useState(false);
  const [label, setLabel] = useState("");
  const [providerId, setProviderId] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiFormat, setApiFormat] = useState<GatewayApiFormat>("openai-completions");
  const [secretName, setSecretName] = useState("");
  const [modelsText, setModelsText] = useState("");
  const [testingId, setTestingId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const secretOptions = useMemo<ComboboxOption[]>(
    () =>
      secrets
        .filter((s) => !s.revoked)
        .map((s) => ({
          value: s.name,
          label: s.name,
          description: `${SECRET_KIND_LABEL[s.kind] ?? s.kind} · v${s.version}`,
        })),
    [secrets],
  );

  const customGateways = settings?.customGateways ?? [];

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
      const msg = err instanceof Error ? err.message : "保存自定义网关失败";
      setError(msg);
      onToast(`保存失败：${msg}`);
    } finally {
      setSaving(false);
    }
  };

  const handleTestDraft = async () => {
    if (!baseUrl.trim()) return setError("请先填写网关 Base URL");
    setTestingId("__draft__");
    setError(null);
    try {
      const res = await systemApi.fetchGatewayModels({
        baseUrl: baseUrl.trim(),
        apiFormat,
        ...(secretName.trim() ? { secretName: secretName.trim() } : {}),
        ...(providerId.trim() ? { providerId: providerId.trim().toLowerCase() } : {}),
      });
      const fetchedIds = res.models.slice(0, 12).map((m) => m.id);
      if (fetchedIds.length > 0) setModelsText(fetchedIds.join(", "));
      onToast(`网关连通成功，拉取到 ${res.models.length} 个上游模型`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "测试网关失败";
      setError(msg);
      onToast(`测试失败：${msg}`);
    } finally {
      setTestingId(null);
    }
  };

  const handleAddGateway = async () => {
    const cleanProv = providerId.trim().toLowerCase();
    const cleanLabel = label.trim() || cleanProv;
    const cleanUrl = baseUrl.trim();
    const parsedModels = modelsText.split(/[\n,]/).map((s) => s.trim()).filter(Boolean);
    if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(cleanProv)) {
      return setError("服务商标识需使用小写字母或数字开头，仅含 a-z、0-9、.、_、-");
    }
    if (!cleanUrl) return setError("请填写网关地址（例如 http://127.0.0.1:11434/v1）");
    if (parsedModels.length === 0) return setError("请至少填写一个模型 ID，或点击「测试并拉取模型」自动填充");

    const nextGw: ModelGatewayConfig = {
      id: slugGatewayId(cleanProv),
      providerId: cleanProv,
      label: cleanLabel,
      baseUrl: cleanUrl,
      apiFormat,
      secretName: secretName.trim() || null,
      models: parsedModels.slice(0, 64).map((id) => ({
        id,
        contextWindow: 128_000,
        reasoning: false,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        pricingMode: "unknown",
      })),
      enabled: true,
    };

    await persistGateways([...customGateways, nextGw], `已添加自定义网关「${cleanLabel}」`);
    setLabel("");
    setProviderId("");
    setBaseUrl("");
    setSecretName("");
    setModelsText("");
    setShowAddForm(false);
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
      onToast(`网关「${gw.label}」连通正常，上游返回 ${res.models.length} 个模型`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "上游探测失败";
      setError(msg);
      onToast(`测试网关失败：${msg}`);
    } finally {
      setTestingId(null);
    }
  };

  return (
    <section className="pt-6 border-t border-hairline space-y-4" aria-label="自定义模型网关">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-1">
          <h3 className="text-ui font-semibold text-ink">自定义模型网关</h3>
          <p className="text-micro text-ink-muted">接入本机 Ollama、vLLM 或私有兼容接口，凭据仅通过保险库密钥名引用。</p>
        </div>
        <Button variant="secondary" size="xs" onClick={() => { setError(null); setShowAddForm((v) => !v); }}>
          <Icon name={showAddForm ? "x" : "plus"} size="sm" />
          {showAddForm ? "收起表单" : "添加自定义网关"}
        </Button>
      </div>

      {error ? <ErrorBanner title="自定义网关提示" message={error} onDismiss={() => setError(null)} /> : null}

      {showAddForm ? (
        <div className="rounded-control bg-recessed p-4 space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input label="网关名称" aria-label="网关名称" size="sm" value={label} onValueChange={setLabel} placeholder="例如：本机 Ollama" />
            <Input label="服务商标识（providerId）" aria-label="自定义网关服务商标识" size="sm" value={providerId} onValueChange={setProviderId} placeholder="例如：local-ollama" />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input label="接口地址（Base URL）" aria-label="自定义网关地址" size="sm" type="url" value={baseUrl} onValueChange={setBaseUrl} placeholder="http://127.0.0.1:11434/v1" />
            <div className="space-y-1">
              <span className="text-caption font-medium text-ink-secondary block">协议格式</span>
              <SelectField ariaLabel="自定义网关协议格式" value={apiFormat} onValueChange={(v) => setApiFormat(v as GatewayApiFormat)} options={[...GATEWAY_FORMAT_OPTIONS]} />
            </div>
          </div>
          <Combobox
            label="引用保险库密钥名（本机免密钥可留空）"
            ariaLabel="网关关联保险库密钥名"
            size="sm"
            allowCustomValue
            clearable
            value={secretName}
            onValueChange={setSecretName}
            options={secretOptions}
            placeholder="选择已有密钥名或留空"
            emptyMessage="保险库暂无匹配密钥，可先在「额度与保险库」写入"
          />
          <Input label="模型 ID 列表（逗号分隔）" aria-label="自定义网关模型列表" size="sm" value={modelsText} onValueChange={setModelsText} placeholder="例如：qwen2.5:14b, llama3.3" />
          <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
            <Button variant="secondary" size="xs" disabled={testingId === "__draft__" || !baseUrl.trim()} onClick={() => void handleTestDraft()}>
              <Icon name="refresh" size="sm" className={testingId === "__draft__" ? "animate-spin" : undefined} />
              {testingId === "__draft__" ? "探测中…" : "测试并拉取模型"}
            </Button>
            <Button variant="primary" size="xs" disabled={saving} onClick={() => void handleAddGateway()}>
              {saving ? "保存中…" : "保存网关"}
            </Button>
          </div>
        </div>
      ) : null}

      {customGateways.length === 0 ? (
        <EmptyState compact icon="globe" title="尚未添加自定义网关" description="可接入兼容 OpenAI / Anthropic / Gemini 协议的私有或本地推理服务。" />
      ) : (
        <div className="divide-y divide-hairline">
          {customGateways.map((gw) => (
            <div key={gw.id} className="py-3 flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-caption font-medium text-ink">{gw.label}</span>
                  <Badge tone={gw.enabled ? "success" : "neutral"} size="xs" dot={gw.enabled}>{gw.enabled ? "已启用" : "已暂停"}</Badge>
                  <Badge tone="neutral" size="xs">{gw.providerId}</Badge>
                </div>
                <div className="font-mono text-micro text-ink-muted break-all">{gw.baseUrl}</div>
                <div className="text-micro text-ink-muted">协议：{gw.apiFormat} · 模型 {gw.models.length} 个 · 密钥：{gw.secretName ?? "免密钥"}</div>
              </div>
              <div className="flex items-center gap-2">
                <Switch
                  checked={gw.enabled}
                  disabled={saving}
                  ariaLabel={`启用自定义网关 ${gw.label}`}
                  onCheckedChange={(nextEnabled) => {
                    const updated = customGateways.map((item) => (item.id === gw.id ? { ...item, enabled: nextEnabled } : item));
                    void persistGateways(updated, nextEnabled ? `已启用网关「${gw.label}」` : `已暂停网关「${gw.label}」`);
                  }}
                />
                <Button variant="ghost" size="xs" disabled={testingId === gw.id} onClick={() => void handleTestExisting(gw)}>
                  {testingId === gw.id ? "探测中…" : "测试"}
                </Button>
                <Button variant="danger" size="xs" disabled={saving} onClick={() => void persistGateways(customGateways.filter((i) => i.id !== gw.id), `已移除网关「${gw.label}」`)}>
                  移除
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

export interface VaultBudgetSettingsPanelProps {
  readonly open: boolean;
  readonly activeSpace: Space | null;
  readonly onSecretsChanged?: () => void;
  readonly onToast: (msg: string) => void;
}

export function VaultBudgetSettingsPanel({
  open,
  activeSpace,
  onSecretsChanged,
  onToast,
}: VaultBudgetSettingsPanelProps) {
  const [spend, setSpend] = useState<SpendSummaryResponse | null>(null);
  const [budgetEnabled, setBudgetEnabled] = useState(false);
  const [dailyCapInput, setDailyCapInput] = useState("10");
  const [perTaskCapInput, setPerTaskCapInput] = useState("");
  const [allowUnpriced, setAllowUnpriced] = useState(true);
  const [savingBudget, setSavingBudget] = useState(false);
  const [spendError, setSpendError] = useState<string | null>(null);

  const [secrets, setSecrets] = useState<SecretMetadata[]>([]);
  const [includeRevoked, setIncludeRevoked] = useState(false);
  const [loadingSecrets, setLoadingSecrets] = useState(false);
  const [secretsError, setSecretsError] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const [newKind, setNewKind] = useState<SecretKind>("api_key");
  const [newScope, setNewScope] = useState<"global" | "space">("global");
  const [newValue, setNewValue] = useState("");
  const [storingSecret, setStoringSecret] = useState(false);
  const [rotatingId, setRotatingId] = useState<string | null>(null);
  const [rotateValue, setRotateValue] = useState("");
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);
  const [mutatingId, setMutatingId] = useState<string | null>(null);

  const [scanInput, setScanInput] = useState("");
  const [scanning, setScanning] = useState(false);
  const [scanResult, setScanResult] = useState<SecretScanResultView | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);

  const loadSpend = useCallback(async () => {
    setSpendError(null);
    try {
      const res = await systemApi.getSpend();
      setSpend(res);
      setBudgetEnabled(Boolean(res.budget.enabled));
      setDailyCapInput(res.budget.dailyCapUsd != null ? String(res.budget.dailyCapUsd) : String(res.budget.dailyLimitUsd || 10));
      setPerTaskCapInput(res.budget.perTaskCapUsd != null ? String(res.budget.perTaskCapUsd) : "");
      setAllowUnpriced(Boolean(res.budget.allowUnpricedUsage));
    } catch (err) {
      setSpendError(err instanceof Error ? err.message : "读取费用账本失败");
    }
  }, []);

  const loadSecrets = useCallback(async (withRevoked: boolean) => {
    setLoadingSecrets(true);
    setSecretsError(null);
    try {
      setSecrets(await systemApi.listSecrets({ includeGlobal: true, includeRevoked: withRevoked }));
    } catch (err) {
      setSecretsError(err instanceof Error ? err.message : "读取保险库列表失败");
    } finally {
      setLoadingSecrets(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setRotatingId(null);
    setRotateValue("");
    setConfirmRevokeId(null);
    void loadSpend();
    void loadSecrets(includeRevoked);
  }, [open, includeRevoked, loadSpend, loadSecrets]);

  const handleSaveBudget = async () => {
    setSpendError(null);
    let dailyCapUsd: number | null = null;
    let perTaskCapUsd: number | null = null;
    if (budgetEnabled) {
      if (dailyCapInput.trim()) {
        const n = Number(dailyCapInput.trim());
        if (!Number.isFinite(n) || n <= 0) return setSpendError("每日预算上限须为大于 0 的数字");
        dailyCapUsd = n;
      }
      if (perTaskCapInput.trim()) {
        const n = Number(perTaskCapInput.trim());
        if (!Number.isFinite(n) || n <= 0) return setSpendError("单任务预算上限须为大于 0 的数字或留空");
        perTaskCapUsd = n;
      }
      if (dailyCapUsd === null && perTaskCapUsd === null) {
        return setSpendError("启用预算拦截时，请至少设置每日上限或单任务上限");
      }
    }
    setSavingBudget(true);
    try {
      await systemApi.updateSpendBudget({
        enabled: budgetEnabled,
        dailyCapUsd: budgetEnabled ? dailyCapUsd : null,
        perTaskCapUsd: budgetEnabled ? perTaskCapUsd : null,
        allowUnpricedUsage: allowUnpriced,
      });
      await loadSpend();
      onToast(budgetEnabled ? "已保存并启用费用预算上限" : "已关闭硬性费用拦截");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "保存预算配置失败";
      setSpendError(msg);
      onToast(`保存预算失败：${msg}`);
    } finally {
      setSavingBudget(false);
    }
  };

  const handleStoreSecret = async () => {
    const cleanName = newName.trim();
    const cleanVal = newValue.trim();
    if (!cleanName || !cleanVal) return setSecretsError("请填写密钥名称和密钥内容");
    setStoringSecret(true);
    setSecretsError(null);
    try {
      await systemApi.storeSecret({
        name: cleanName,
        kind: newKind,
        value: cleanVal,
        spaceId: newScope === "space" && activeSpace ? activeSpace.id : null,
      });
      setNewName("");
      setNewValue("");
      await loadSecrets(includeRevoked);
      onSecretsChanged?.();
      onToast(`已将「${cleanName}」加密写入本机保险库`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "写入密钥失败";
      setSecretsError(msg);
      onToast(`写入失败：${msg}`);
    } finally {
      setStoringSecret(false);
    }
  };

  const handleRotateSecret = async (secret: SecretMetadata) => {
    const cleanVal = rotateValue.trim();
    if (!cleanVal) return setSecretsError("请输入新的密钥值后再轮换");
    setMutatingId(secret.id);
    setSecretsError(null);
    try {
      const res = await systemApi.rotateSecret(secret.id, { value: cleanVal, callerSpaceId: secret.spaceId });
      setRotatingId(null);
      setRotateValue("");
      await loadSecrets(includeRevoked);
      onSecretsChanged?.();
      onToast(`已将「${res.secret.name}」轮换至 v${res.secret.version}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "轮换密钥失败";
      setSecretsError(msg);
      onToast(`轮换失败：${msg}`);
    } finally {
      setMutatingId(null);
    }
  };

  const handleRevokeSecret = async (secret: SecretMetadata) => {
    setMutatingId(secret.id);
    setSecretsError(null);
    try {
      await systemApi.revokeSecret(secret.id, secret.spaceId);
      setConfirmRevokeId(null);
      await loadSecrets(includeRevoked);
      onSecretsChanged?.();
      onToast(`已吊销密钥「${secret.name}」`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "吊销密钥失败";
      setSecretsError(msg);
      onToast(`吊销失败：${msg}`);
    } finally {
      setMutatingId(null);
    }
  };

  const handleScan = async () => {
    if (!scanInput.trim()) return;
    setScanning(true);
    setScanError(null);
    try {
      setScanResult(await systemApi.scanTextForSecrets({ text: scanInput, spaceId: activeSpace?.id ?? null }));
    } catch (err) {
      setScanError(err instanceof Error ? err.message : "扫描请求失败");
    } finally {
      setScanning(false);
    }
  };

  return (
    <div className="space-y-6">
      <section className="space-y-4" aria-label="费用账本与预算上限">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-ui font-semibold text-ink">模型用量账本与预算上限</h3>
          {spend ? (
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone="neutral" size="xs" className="tabular-nums">今日（{spend.utcDay}）{formatUsd(spend.dailySpentUsd)}</Badge>
              <Badge tone="neutral" size="xs" className="tabular-nums">累计 {formatUsd(spend.totalSpentUsd)}</Badge>
              {spend.hasUnpricedUsage ? (
                <Badge tone="confirm" size="xs" className="tabular-nums">未定价记录 {spend.unpricedRecordCount} 条</Badge>
              ) : null}
            </div>
          ) : null}
        </div>

        {spendError ? <ErrorBanner title="预算与用量提示" message={spendError} onRetry={() => void loadSpend()} /> : null}

        <div className="rounded-control bg-recessed p-4 space-y-4">
          <div className="flex items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="text-caption font-medium text-ink">启用费用预算硬性上限</div>
              <div className="text-micro text-ink-muted">默认仅记录账本不拦截；开启后达到设定上限时自动阻断新模型调用。</div>
            </div>
            <Switch checked={budgetEnabled} onCheckedChange={setBudgetEnabled} ariaLabel="启用费用预算上限" />
          </div>
          {budgetEnabled ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Input label="每日上限（USD）" aria-label="每日预算上限" size="sm" type="number" min="0.01" step="0.5" value={dailyCapInput} onValueChange={setDailyCapInput} placeholder="例如 10" />
              <Input label="单任务上限（USD，可选）" aria-label="单任务预算上限" size="sm" type="number" min="0.01" step="0.1" value={perTaskCapInput} onValueChange={setPerTaskCapInput} placeholder="留空表示不限制单任务" />
            </div>
          ) : null}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-hairline">
            <div className="flex items-center gap-2">
              <Switch checked={allowUnpriced} onCheckedChange={setAllowUnpriced} ariaLabel="允许未定价模型继续调用" />
              <span className="text-micro text-ink-secondary">允许无参考价的本地或自定义模型继续调用</span>
            </div>
            <Button variant="primary" size="xs" disabled={savingBudget} onClick={() => void handleSaveBudget()}>
              {savingBudget ? "保存中…" : "保存预算设置"}
            </Button>
          </div>
        </div>

        {spend && spend.records.length > 0 ? (
          <div className="divide-y divide-hairline">
            {spend.records.slice(0, 6).map((rec) => (
              <div key={rec.id} className="py-2 flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <span className="text-caption font-medium text-ink">{rec.provider} / {rec.model}</span>
                  <div className="text-micro text-ink-muted tabular-nums">
                    输入 {rec.inputTokens.toLocaleString()} · 输出 {rec.outputTokens.toLocaleString()} · {formatTime(rec.recordedAtMs)}
                  </div>
                </div>
                <Badge tone={rec.pricingStatus === "unknown" ? "confirm" : "neutral"} size="xs" className="tabular-nums">
                  {rec.pricingStatus === "unknown" ? "费用未知" : formatUsd(rec.costUsd)}
                </Badge>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-micro text-ink-muted">当前暂无模型消费记录。</p>
        )}
      </section>

      <section className="pt-6 border-t border-hairline space-y-4" aria-label="加密密钥保险库">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h3 className="text-ui font-semibold text-ink">加密密钥保险库</h3>
            <Badge tone="neutral" size="xs" className="tabular-nums">有效 {secrets.filter((s) => !s.revoked).length} 项</Badge>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-micro text-ink-secondary">显示已吊销</span>
            <Switch checked={includeRevoked} onCheckedChange={setIncludeRevoked} ariaLabel="显示已吊销密钥" />
          </div>
        </div>
        <p className="text-micro text-ink-muted">密钥写入后仅以加密形式保存于本机保险库，接口与界面绝不回显明文。</p>

        {secretsError ? <ErrorBanner title="保险库操作失败" message={secretsError} onDismiss={() => setSecretsError(null)} /> : null}

        <div className="rounded-control bg-recessed p-4 space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <Input label="密钥名称" aria-label="新增密钥名称" size="sm" value={newName} onValueChange={setNewName} placeholder="例如 CUSTOM_GATEWAY_KEY" />
            <div className="space-y-1">
              <span className="text-caption font-medium text-ink-secondary block">类型</span>
              <SelectField ariaLabel="新增密钥类型" value={newKind} onValueChange={(v) => setNewKind(v as SecretKind)} options={[...SECRET_KIND_OPTIONS]} />
            </div>
            <div className="space-y-1">
              <span className="text-caption font-medium text-ink-secondary block">作用域</span>
              <SelectField
                ariaLabel="新增密钥作用域"
                value={newScope}
                onValueChange={(v) => setNewScope(v === "space" ? "space" : "global")}
                options={activeSpace ? [{ value: "global", label: "全局（所有空间）" }, { value: "space", label: `仅当前空间（${activeSpace.name}）` }] : [{ value: "global", label: "全局（所有空间）" }]}
              />
            </div>
          </div>
          <div className="flex flex-col sm:flex-row items-stretch sm:items-end gap-3">
            <div className="flex-1 min-w-0">
              <Input label="密钥内容" aria-label="新增密钥内容" size="sm" type="password" revealable autoComplete="off" value={newValue} onValueChange={setNewValue} placeholder="粘贴密钥明文（提交后立即清空）" />
            </div>
            <Button variant="primary" size="sm" disabled={storingSecret || !newName.trim() || !newValue.trim()} onClick={() => void handleStoreSecret()}>
              <Icon name="lock" size="sm" />
              {storingSecret ? "写入中…" : "存入保险库"}
            </Button>
          </div>
        </div>

        {loadingSecrets && secrets.length === 0 ? (
          <p className="text-caption text-ink-muted py-2">正在读取保险库元数据…</p>
        ) : secrets.length === 0 ? (
          <EmptyState compact icon="key" title="保险库暂无密钥" description="可在上方添加服务商 API Key 或外部连接器凭据。" />
        ) : (
          <div className="divide-y divide-hairline">
            {secrets.map((sec) => {
              const busy = mutatingId === sec.id;
              return (
                <div key={sec.id} className="py-3 space-y-2">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-caption font-medium text-ink">{sec.name}</span>
                        <Badge tone={sec.revoked ? "danger" : "success"} size="xs" dot={!sec.revoked}>{sec.revoked ? "已吊销" : `有效 · v${sec.version}`}</Badge>
                        <Badge tone="neutral" size="xs">{SECRET_KIND_LABEL[sec.kind] ?? sec.kind}</Badge>
                        <Badge tone="neutral" size="xs">{sec.spaceId ? `空间 ${sec.spaceId}` : "全局"}</Badge>
                      </div>
                      <div className="text-micro text-ink-muted tabular-nums">
                        更新于 {formatTime(sec.updatedAtMs)}
                        {sec.rotatedAtMs ? ` · 最近轮换 ${formatTime(sec.rotatedAtMs)}` : ""}
                      </div>
                    </div>
                    {!sec.revoked ? (
                      <div className="flex items-center gap-2">
                        <Button variant="secondary" size="xs" disabled={busy} onClick={() => { setConfirmRevokeId(null); setRotateValue(""); setRotatingId(rotatingId === sec.id ? null : sec.id); }}>
                          轮换密钥
                        </Button>
                        <Button variant="danger" size="xs" disabled={busy} onClick={() => { setRotatingId(null); setConfirmRevokeId(sec.id); }}>
                          吊销
                        </Button>
                      </div>
                    ) : null}
                  </div>
                  {rotatingId === sec.id ? (
                    <div className="rounded-sm bg-recessed p-3 flex flex-wrap items-center gap-2">
                      <div className="flex-1 min-w-0">
                        <Input aria-label={`轮换 ${sec.name} 新密钥`} size="sm" type="password" revealable autoComplete="off" value={rotateValue} onValueChange={setRotateValue} placeholder="输入新密钥值以覆盖当前版本" />
                      </div>
                      <Button variant="primary" size="xs" disabled={busy || !rotateValue.trim()} onClick={() => void handleRotateSecret(sec)}>确认轮换</Button>
                      <Button variant="ghost" size="xs" disabled={busy} onClick={() => { setRotatingId(null); setRotateValue(""); }}>取消</Button>
                    </div>
                  ) : null}
                  {confirmRevokeId === sec.id ? (
                    <div className="rounded-sm bg-danger-surface px-3 py-2 flex flex-wrap items-center justify-between gap-2">
                      <span className="text-micro text-danger">吊销「{sec.name}」后，依赖它的网关或连接器将立即停止使用此凭据。</span>
                      <div className="flex items-center gap-2">
                        <Button variant="danger" size="xs" disabled={busy} onClick={() => void handleRevokeSecret(sec)}>确认吊销</Button>
                        <Button variant="ghost" size="xs" disabled={busy} onClick={() => setConfirmRevokeId(null)}>取消</Button>
                      </div>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section className="pt-6 border-t border-hairline space-y-3" aria-label="敏感凭据泄露扫描">
        <div className="space-y-1">
          <h3 className="text-ui font-semibold text-ink">敏感凭据泄露自检</h3>
          <p className="text-micro text-ink-muted">发送前在本机扫描文本是否包含 API Key、私钥、带密码链接或保险库内已有凭据。</p>
        </div>
        <Textarea aria-label="待扫描文本" rows={3} value={scanInput} onValueChange={setScanInput} placeholder="粘贴需要检查的提示词、配置片段或日志…" />
        <div className="flex items-center justify-between gap-2">
          <span className="text-micro text-ink-muted">仅本机守护进程扫描，结果仅显示脱敏前缀。</span>
          <Button variant="secondary" size="sm" disabled={scanning || !scanInput.trim()} onClick={() => void handleScan()}>
            <Icon name="shield" size="sm" />
            {scanning ? "扫描中…" : "执行泄露扫描"}
          </Button>
        </div>
        {scanError ? <ErrorBanner title="扫描失败" message={scanError} onDismiss={() => setScanError(null)} /> : null}
        {scanResult ? (
          <div className="rounded-control bg-recessed p-4 space-y-2">
            <Badge tone={scanResult.clean ? "success" : "danger"} size="xs" dot>
              {scanResult.clean ? "未发现敏感凭据" : `发现 ${scanResult.findings.length} 处潜在敏感凭据`}
            </Badge>
            {!scanResult.clean ? (
              <div className="divide-y divide-hairline">
                {scanResult.findings.map((finding, idx) => (
                  <div key={`${finding.kind}-${finding.start}-${idx}`} className="py-2 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Badge tone="danger" size="xs">{finding.kind}</Badge>
                      <span className="font-mono text-micro text-ink">{finding.maskedPreview}</span>
                      {finding.secretName ? <span className="text-micro text-ink-muted">匹配保险库：{finding.secretName}</span> : null}
                    </div>
                    <span className="font-mono text-micro text-ink-muted tabular-nums">位置 {finding.start}..{finding.end}</span>
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
      </section>
    </div>
  );
}
