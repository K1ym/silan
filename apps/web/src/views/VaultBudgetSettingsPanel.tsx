import { useCallback, useEffect, useState } from "react";
import type { SecretKind, SecretMetadata, Space } from "@silan/contracts";
import {
  Badge,
  Button,
  EmptyState,
  ErrorBanner,
  Icon,
  Input,
  SelectField,
  Switch,
  Textarea,
} from "@silan/ui/components";
import { systemApi, type SecretScanResultView } from "../transport/system-api.ts";
import type { SpendSummaryResponse } from "../transport/types.ts";
import {
  CustomGatewaysPanel,
  SECRET_KIND_LABEL,
  SECRET_KIND_OPTIONS,
  buildGatewaySecretName,
  deriveGatewayProviderSlug,
  formatFriendlySecretName,
  type CustomGatewaysPanelProps,
} from "./CustomGatewaysSection.tsx";

export {
  CustomGatewaysPanel,
  buildGatewaySecretName,
  deriveGatewayProviderSlug,
  formatFriendlySecretName,
  type CustomGatewaysPanelProps,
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

export interface VaultBudgetSettingsPanelProps {
  readonly open: boolean;
  readonly activeSpace: Space | null;
  readonly labMode?: boolean;
  readonly onSecretsChanged?: () => void;
  readonly onToast: (msg: string) => void;
}

export function VaultBudgetSettingsPanel({
  open,
  activeSpace,
  labMode = false,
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
      setDailyCapInput(
        res.budget.dailyCapUsd != null
          ? String(res.budget.dailyCapUsd)
          : String(res.budget.dailyLimitUsd || 10),
      );
      setPerTaskCapInput(
        res.budget.perTaskCapUsd != null ? String(res.budget.perTaskCapUsd) : "",
      );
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
      setSecretsError(err instanceof Error ? err.message : "读取凭据保险库失败");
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
        if (!Number.isFinite(n) || n <= 0) {
          return setSpendError("单任务预算上限须为大于 0 的数字或留空");
        }
        perTaskCapUsd = n;
      }
      if (dailyCapUsd === null && perTaskCapUsd === null) {
        return setSpendError("启用预算上限时，请至少设置每日上限或单任务上限");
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
    if (!cleanName || !cleanVal) return setSecretsError("请填写凭据名称和内容");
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
      onToast(`已将「${formatFriendlySecretName(cleanName).label}」加密写入本机保险库`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "写入凭据失败";
      setSecretsError(msg);
      onToast(`写入失败：${msg}`);
    } finally {
      setStoringSecret(false);
    }
  };

  const handleRotateSecret = async (secret: SecretMetadata) => {
    const cleanVal = rotateValue.trim();
    if (!cleanVal) return setSecretsError("请输入新的凭据内容后再更新");
    setMutatingId(secret.id);
    setSecretsError(null);
    try {
      const res = await systemApi.rotateSecret(secret.id, {
        value: cleanVal,
        callerSpaceId: secret.spaceId,
      });
      setRotatingId(null);
      setRotateValue("");
      await loadSecrets(includeRevoked);
      onSecretsChanged?.();
      onToast(`已将「${formatFriendlySecretName(res.secret.name).label}」更新至 v${res.secret.version}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "更新凭据失败";
      setSecretsError(msg);
      onToast(`更新失败：${msg}`);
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
      onToast(`已停用凭据「${formatFriendlySecretName(secret.name).label}」`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "停用凭据失败";
      setSecretsError(msg);
      onToast(`停用失败：${msg}`);
    } finally {
      setMutatingId(null);
    }
  };

  const handleScan = async () => {
    if (!scanInput.trim()) return;
    setScanning(true);
    setScanError(null);
    try {
      setScanResult(
        await systemApi.scanTextForSecrets({ text: scanInput, spaceId: activeSpace?.id ?? null }),
      );
    } catch (err) {
      setScanError(err instanceof Error ? err.message : "扫描请求失败");
    } finally {
      setScanning(false);
    }
  };

  return (
    <div className="space-y-6">
      <section className="space-y-4" aria-label="模型费用与预算上限">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-ui font-semibold text-ink">用量账本与预算上限</h3>
          {spend ? (
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone="neutral" size="xs" className="tabular-nums">
                今日 {formatUsd(spend.dailySpentUsd)}
              </Badge>
              <Badge tone="neutral" size="xs" className="tabular-nums">
                累计 {formatUsd(spend.totalSpentUsd)}
              </Badge>
              {spend.hasUnpricedUsage ? (
                <Badge tone="confirm" size="xs" className="tabular-nums">
                  未计价 {spend.unpricedRecordCount} 条
                </Badge>
              ) : null}
            </div>
          ) : null}
        </div>

        {spendError ? (
          <ErrorBanner title="预算与用量提示" message={spendError} onRetry={() => void loadSpend()} />
        ) : null}

        <div className="rounded-card border border-hairline bg-surface divide-y divide-hairline">
          <div className="px-4 py-3 flex items-center justify-between gap-4">
            <div className="text-caption font-medium text-ink">启用费用预算硬性上限</div>
            <Switch
              checked={budgetEnabled}
              onCheckedChange={setBudgetEnabled}
              ariaLabel="启用费用预算上限"
            />
          </div>
          {budgetEnabled ? (
            <div className="px-4 py-3 grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Input
                label="每日上限（USD）"
                aria-label="每日预算上限"
                size="sm"
                variant="surface"
                type="number"
                min="0.01"
                step="0.5"
                value={dailyCapInput}
                onValueChange={setDailyCapInput}
                placeholder="例如 10"
              />
              <Input
                label="单任务上限（USD，可选）"
                aria-label="单任务预算上限"
                size="sm"
                variant="surface"
                type="number"
                min="0.01"
                step="0.1"
                value={perTaskCapInput}
                onValueChange={setPerTaskCapInput}
                placeholder="留空不限"
              />
            </div>
          ) : null}
          <div className="px-4 py-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Switch
                checked={allowUnpriced}
                onCheckedChange={setAllowUnpriced}
                ariaLabel="允许未定价模型继续调用"
              />
              <span className="text-micro text-ink-secondary">允许未定价模型继续调用</span>
            </div>
            <Button
              variant="primary"
              size="xs"
              disabled={savingBudget}
              onClick={() => void handleSaveBudget()}
            >
              {savingBudget ? "保存中…" : "保存预算设置"}
            </Button>
          </div>
        </div>

        {spend && spend.records.length > 0 ? (
          <div className="rounded-card border border-hairline bg-surface divide-y divide-hairline">
            {spend.records.slice(0, 6).map((rec) => (
              <div key={rec.id} className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <span className="text-caption font-medium text-ink">
                    {rec.provider} / {rec.model}
                  </span>
                  <div className="text-micro text-ink-muted tabular-nums">
                    输入 {rec.inputTokens.toLocaleString()} · 输出 {rec.outputTokens.toLocaleString()} ·{" "}
                    {formatTime(rec.recordedAtMs)}
                  </div>
                </div>
                <Badge
                  tone={rec.pricingStatus === "unknown" ? "confirm" : "neutral"}
                  size="xs"
                  className="tabular-nums"
                >
                  {rec.pricingStatus === "unknown" ? "费用未知" : formatUsd(rec.costUsd)}
                </Badge>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-micro text-ink-muted">当前暂无模型费用记录。</p>
        )}
      </section>

      <section className="pt-6 border-t border-hairline space-y-4" aria-label="凭据保险库">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h3 className="text-ui font-semibold text-ink">凭据保险库</h3>
            <Badge tone="neutral" size="xs" className="tabular-nums">
              有效 {secrets.filter((s) => !s.revoked).length} 项
            </Badge>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-micro text-ink-secondary">显示已停用</span>
            <Switch
              checked={includeRevoked}
              onCheckedChange={setIncludeRevoked}
              ariaLabel="显示已吊销密钥"
            />
          </div>
        </div>

        {secretsError ? (
          <ErrorBanner
            title="保险库操作失败"
            message={secretsError}
            onDismiss={() => setSecretsError(null)}
          />
        ) : null}

        <div className="rounded-card border border-hairline bg-surface p-4 space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <Input
              label="凭据名称"
              aria-label="新增密钥名称"
              size="sm"
              variant="surface"
              value={newName}
              onValueChange={setNewName}
              placeholder="例如：OPENAI_RELAY_KEY"
            />
            <div className="space-y-1">
              <span className="text-caption font-medium text-ink-secondary block">类型</span>
              <SelectField
                ariaLabel="新增密钥类型"
                value={newKind}
                onValueChange={(v) => setNewKind(v as SecretKind)}
                options={[...SECRET_KIND_OPTIONS]}
              />
            </div>
            <div className="space-y-1">
              <span className="text-caption font-medium text-ink-secondary block">生效范围</span>
              <SelectField
                ariaLabel="新增密钥作用域"
                value={newScope}
                onValueChange={(v) => setNewScope(v === "space" ? "space" : "global")}
                options={
                  activeSpace
                    ? [
                        { value: "global", label: "全部空间" },
                        { value: "space", label: `仅当前空间（${activeSpace.name}）` },
                      ]
                    : [{ value: "global", label: "全部空间" }]
                }
              />
            </div>
          </div>
          <div className="flex flex-col sm:flex-row items-stretch sm:items-end gap-3">
            <div className="flex-1 min-w-0">
              <Input
                label="凭据内容"
                aria-label="新增密钥内容"
                size="sm"
                variant="surface"
                type="password"
                revealable
                autoComplete="off"
                value={newValue}
                onValueChange={setNewValue}
                placeholder="粘贴密钥内容"
              />
            </div>
            <Button
              variant="primary"
              size="sm"
              disabled={storingSecret || !newName.trim() || !newValue.trim()}
              onClick={() => void handleStoreSecret()}
            >
              <Icon name="lock" size="sm" />
              {storingSecret ? "保存中…" : "存入保险库"}
            </Button>
          </div>
        </div>

        {loadingSecrets && secrets.length === 0 ? (
          <p className="text-caption text-ink-muted py-2">正在读取凭据列表…</p>
        ) : secrets.length === 0 ? (
          <EmptyState compact icon="key" title="保险库暂无凭据" />
        ) : (
          <div className="rounded-card border border-hairline bg-surface divide-y divide-hairline">
            {secrets.map((sec) => {
              const busy = mutatingId === sec.id;
              const display = formatFriendlySecretName(sec.name);
              return (
                <div key={sec.id} className="px-4 py-3 space-y-2">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-caption font-medium text-ink">{display.label}</span>
                        <Badge tone={sec.revoked ? "danger" : "success"} size="xs" dot={!sec.revoked}>
                          {sec.revoked ? "已停用" : `有效 · v${sec.version}`}
                        </Badge>
                        <Badge tone="neutral" size="xs">
                          {SECRET_KIND_LABEL[sec.kind] ?? sec.kind}
                        </Badge>
                        <Badge tone="neutral" size="xs">
                          {sec.spaceId ? `空间 ${sec.spaceId}` : "全局"}
                        </Badge>
                      </div>
                      <div className="text-micro text-ink-muted tabular-nums">
                        {display.envKey ? <span className="font-mono mr-2">{display.envKey}</span> : null}
                        更新于 {formatTime(sec.updatedAtMs)}
                        {sec.rotatedAtMs ? ` · 最近轮换 ${formatTime(sec.rotatedAtMs)}` : ""}
                      </div>
                    </div>
                    {!sec.revoked ? (
                      <div className="flex items-center gap-2">
                        <Button
                          variant="secondary"
                          size="xs"
                          disabled={busy}
                          onClick={() => {
                            setConfirmRevokeId(null);
                            setRotateValue("");
                            setRotatingId(rotatingId === sec.id ? null : sec.id);
                          }}
                        >
                          轮换密钥
                        </Button>
                        <Button
                          variant="danger"
                          size="xs"
                          disabled={busy}
                          onClick={() => {
                            setRotatingId(null);
                            setConfirmRevokeId(sec.id);
                          }}
                        >
                          吊销
                        </Button>
                      </div>
                    ) : null}
                  </div>
                  {rotatingId === sec.id ? (
                    <div className="rounded-sm bg-recessed p-3 flex flex-wrap items-center gap-2">
                      <div className="flex-1 min-w-0">
                        <Input
                          aria-label={`轮换 ${sec.name} 新密钥`}
                          size="sm"
                          type="password"
                          revealable
                          autoComplete="off"
                          value={rotateValue}
                          onValueChange={setRotateValue}
                          placeholder="输入新密钥以替换当前版本"
                        />
                      </div>
                      <Button
                        variant="primary"
                        size="xs"
                        disabled={busy || !rotateValue.trim()}
                        onClick={() => void handleRotateSecret(sec)}
                      >
                        确认轮换
                      </Button>
                      <Button
                        variant="ghost"
                        size="xs"
                        disabled={busy}
                        onClick={() => {
                          setRotatingId(null);
                          setRotateValue("");
                        }}
                      >
                        取消
                      </Button>
                    </div>
                  ) : null}
                  {confirmRevokeId === sec.id ? (
                    <div className="rounded-sm bg-danger-surface px-3 py-2 flex flex-wrap items-center justify-between gap-2">
                      <span className="text-micro text-danger">
                        吊销「{display.label}」后，依赖它的接口或连接将立即停止使用此凭据。
                      </span>
                      <div className="flex items-center gap-2">
                        <Button
                          variant="danger"
                          size="xs"
                          disabled={busy}
                          onClick={() => void handleRevokeSecret(sec)}
                        >
                          确认吊销
                        </Button>
                        <Button
                          variant="ghost"
                          size="xs"
                          disabled={busy}
                          onClick={() => setConfirmRevokeId(null)}
                        >
                          取消
                        </Button>
                      </div>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {labMode ? (
        <section className="pt-6 border-t border-hairline space-y-3" aria-label="敏感凭据泄露扫描">
          <h3 className="text-ui font-semibold text-ink">敏感凭据泄露自检</h3>
          <Textarea
            aria-label="待扫描文本"
            rows={3}
            value={scanInput}
            onValueChange={setScanInput}
            placeholder="粘贴需要检查的提示词、配置片段或日志…"
          />
          <div className="flex justify-end">
            <Button
              variant="secondary"
              size="sm"
              disabled={scanning || !scanInput.trim()}
              onClick={() => void handleScan()}
            >
              <Icon name="shield" size="sm" />
              {scanning ? "扫描中…" : "执行泄露扫描"}
            </Button>
          </div>
          {scanError ? (
            <ErrorBanner title="扫描失败" message={scanError} onDismiss={() => setScanError(null)} />
          ) : null}
          {scanResult ? (
            <div className="rounded-control bg-recessed p-4 space-y-2">
              <Badge tone={scanResult.clean ? "success" : "danger"} size="xs" dot>
                {scanResult.clean
                  ? "未发现敏感凭据"
                  : `发现 ${scanResult.findings.length} 处潜在敏感凭据`}
              </Badge>
              {!scanResult.clean ? (
                <div className="divide-y divide-hairline">
                  {scanResult.findings.map((finding, idx) => (
                    <div
                      key={`${finding.kind}-${finding.start}-${idx}`}
                      className="py-2 flex flex-wrap items-center justify-between gap-2"
                    >
                      <div className="flex items-center gap-2">
                        <Badge tone="danger" size="xs">{finding.kind}</Badge>
                        <span className="font-mono text-micro text-ink">{finding.maskedPreview}</span>
                        {finding.secretName ? (
                          <span className="text-micro text-ink-muted">
                            匹配保险库：{finding.secretName}
                          </span>
                        ) : null}
                      </div>
                      <span className="font-mono text-micro text-ink-muted tabular-nums">
                        位置 {finding.start}..{finding.end}
                      </span>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
