import { useEffect, useState } from "react";
import { DownloadSimple, Plus, ShieldWarning } from "@/ui/icons";
import { silanClient } from "@/api/silanClient";
import type { PrivacyAuditResponse, SpendSummaryResponse } from "@/api/silanTypes";
import { findScopedVaultSecret, PrivacyNestedModals, type PrivacyNestedAction } from "@/features/settings/PrivacyModals";
import { redactAllSecrets } from "@/lib/promptHelpers";
import type { ActionOutcome, PairedDeviceRecord, SpaceItem, VaultKeyRecord } from "@/types/domain";
import { Button } from "@/ui/Button";
import { Input } from "@/ui/Input";

const SLIDER_COMMIT_KEYS = new Set([
  "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown",
]);

function looksLikeSecretInName(name: string): boolean {
  const trimmed = name.trim();
  if (!trimmed) return false;
  if (redactAllSecrets(trimmed).redactedCount > 0) return true;
  if (/^(?:sk-|sk-ant-|AIza|ghp_|gho_|xoxb-|xoxp-|Bearer\s)/i.test(trimmed)) return true;
  return trimmed.length >= 28 && !/^[A-Z0-9_]+$/.test(trimmed);
}

/**
 * Floating Settings Tab 3 (`隐私与权限`):
 * Single-column 1px hairline rows with full Phase 1 security parity.
 */
export function PrivacyConsoleSection({
  daemonReady,
  spaces,
  pairedDevices,
  vaultKeys,
  audit,
  spendSummary,
  auditError,
  onRefreshDaemon,
  onLogout,
  onNotify,
}: {
  daemonReady: boolean;
  spaces: SpaceItem[];
  pairedDevices: PairedDeviceRecord[];
  vaultKeys: VaultKeyRecord[];
  audit: PrivacyAuditResponse | null;
  spendSummary: SpendSummaryResponse | null;
  auditError?: string;
  onRefreshDaemon: () => Promise<boolean>;
  onLogout?: () => Promise<ActionOutcome>;
  onNotify: (msg: string) => void;
}) {
  const [nested, setNested] = useState<PrivacyNestedAction>(null);
  const [vaultAddOpen, setVaultAddOpen] = useState(false);
  const [vaultName, setVaultName] = useState("");
  const [vaultScope, setVaultScope] = useState("");
  const [vaultValue, setVaultValue] = useState("");
  const [savingVault, setSavingVault] = useState(false);

  const activeSpend = spendSummary ?? audit?.spend ?? null;
  const liveDailyLimit = activeSpend?.budget?.dailyLimitUsd ?? 10;
  const liveDailySpent = activeSpend?.dailySpentUsd ?? 0;
  const [budgetVal, setBudgetVal] = useState(liveDailyLimit);

  useEffect(() => { setBudgetVal(liveDailyLimit); }, [liveDailyLimit]);
  useEffect(() => () => setVaultValue(""), []);

  const activeSpaces = spaces.filter((s) => s.lifecycleState !== "archived");
  const nameHasSecret = looksLikeSecretInName(vaultName);
  const canSaveVault = daemonReady && vaultName.trim().length > 0 && vaultValue.trim().length >= 8 && !nameHasSecret && !savingVault;

  const saveVaultKey = async () => {
    if (!canSaveVault) return;
    const normalized = vaultName.trim().toUpperCase().replace(/\s+/g, "_");
    const secretCopy = vaultValue.trim();
    const targetSpaceId = vaultScope || null;
    const existingScoped = findScopedVaultSecret(vaultKeys, normalized, targetSpaceId);
    setVaultValue("");
    setSavingVault(true);
    try {
      if (existingScoped) {
        await silanClient.rotateSecret(existingScoped.id, { value: secretCopy, callerSpaceId: targetSpaceId });
      } else {
        await silanClient.storeSecret({ name: normalized, value: secretCopy, kind: "api_key", spaceId: targetSpaceId });
      }
      setVaultName("");
      setVaultScope("");
      setVaultAddOpen(false);
      await onRefreshDaemon();
      onNotify(existingScoped ? `已加密轮换本机密钥：${normalized}` : `已加密存入本机密钥库：${normalized}`);
    } catch (err) {
      onNotify(`写入密钥库失败：${err instanceof Error ? err.message : "未知错误"}`);
    } finally {
      setSavingVault(false);
    }
  };

  const commitBudget = async (nextDaily: number) => {
    if (!daemonReady) return;
    try {
      const latest = await silanClient.getSpendSummary();
      const perTask = latest.budget?.perTaskLimitUsd;
      if (typeof perTask !== "number" || !Number.isFinite(perTask) || perTask <= 0) {
        onNotify("未获取到单任务花费上限，已取消更新");
        return;
      }
      await silanClient.setSpendBudget(nextDaily, perTask);
      await onRefreshDaemon();
      onNotify(`每日花费上限已更新为 $${nextDaily.toFixed(2)}`);
    } catch (err) {
      onNotify(`预算更新失败：${err instanceof Error ? err.message : "未知错误"}`);
    }
  };

  const exportAuditJson = () => {
    if (!daemonReady || !audit) {
      onNotify("本机宿主未就绪，暂无法导出访问审计");
      return;
    }
    const blob = new Blob([JSON.stringify(audit, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `silan-privacy-audit-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
    onNotify("已导出访问审计 JSON（0 明文密钥）");
  };

  return (
    <div>
      {auditError && (
        <div className="mb-3 flex items-center gap-2 rounded-row border border-line-danger bg-red-tint px-3 py-2 text-meta text-red">
          <ShieldWarning size={14} className="shrink-0" />
          <span>隐私审计读取失败（{auditError}）</span>
        </div>
      )}

      {/* 1. Paired Devices */}
      <div className="flex items-center justify-between pt-2 pb-1.5 text-meta font-medium text-ink-4">
        <span>已配对设备</span>
        <Button variant="secondary" size="sm" disabled={!daemonReady} onClick={() => setNested({ kind: "pair-ime" })}>
          <Plus size={12.5} />
          <span>配对 Silan 输入法</span>
        </Button>
      </div>
      <div className="divide-y divide-line-soft">
        {pairedDevices.length === 0 ? (
          <div className="py-3 text-meta text-ink-3">暂无外部配对设备，可点击右上角生成 60 秒一次性配对链接。</div>
        ) : (
          pairedDevices.map((dev) => (
            <div key={dev.id} className="flex items-center justify-between gap-3 py-3">
              <div className="min-w-0 flex-1">
                <div className="truncate text-base text-ink">{dev.name}</div>
                <div className="mt-0.5 text-meta text-ink-3">{dev.scope} · {dev.active}</div>
              </div>
              <Button variant="ghost" size="sm" disabled={!daemonReady} onClick={() => setNested({ kind: "revoke-device", device: dev })} className="text-red">
                停用
              </Button>
            </div>
          ))
        )}
      </div>

      {/* 2. Secret Vault */}
      <div className="flex items-center justify-between pt-5 pb-1.5 text-meta font-medium text-ink-4">
        <span>密钥库（零明文回显）</span>
        <Button variant="secondary" size="sm" disabled={!daemonReady} onClick={() => setVaultAddOpen((v) => !v)}>
          {vaultAddOpen ? "收起" : "+ 添加密钥"}
        </Button>
      </div>
      {vaultAddOpen && (
        <div className="mat-card-subtle anim-fade-in mb-3 flex flex-col gap-2.5 rounded-card p-3.5">
          <div className="grid gap-2.5 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-micro text-ink-3" htmlFor="silan-vault-name">密钥名称</label>
              <Input id="silan-vault-name" uiSize="sm" tone="surface" mono value={vaultName} onChange={(e) => setVaultName(e.target.value)} placeholder="NOTION_TOKEN" autoComplete="off" />
            </div>
            <div>
              <label className="mb-1 block text-micro text-ink-3" htmlFor="silan-vault-scope">访问范围</label>
              <select id="silan-vault-scope" value={vaultScope} onChange={(e) => setVaultScope(e.target.value)} className="h-8 w-full rounded-control border border-line bg-surface px-2 text-ui text-ink outline-none focus:border-accent">
                <option value="">全局可用</option>
                {activeSpaces.map((sp) => <option key={sp.id} value={sp.id}>仅限「{sp.name}」</option>)}
              </select>
            </div>
          </div>
          {nameHasSecret && (
            <div className="text-meta text-red">名称栏疑似误贴密钥明文，请改为变量名并将密钥填入下方密钥值栏。</div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Input type="password" uiSize="sm" tone="surface" mono value={vaultValue} onChange={(e) => setVaultValue(e.target.value)} placeholder="粘贴密钥值（仅加密落盘）" autoComplete="off" className="min-w-[180px] flex-1" />
            <Button variant="primary" size="sm" disabled={!canSaveVault} onClick={() => void saveVaultKey()}>加密存入</Button>
          </div>
        </div>
      )}
      <div className="divide-y divide-line-soft">
        {vaultKeys.length === 0 ? (
          <div className="py-3 text-meta text-ink-3">安全箱中暂无已登记密钥。</div>
        ) : (
          vaultKeys.map((k) => (
            <div key={k.id} className="flex items-center justify-between gap-3 py-3">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-ui text-ink">{k.name}</span>
                  <span className="font-mono text-meta text-ink-4">{k.masked}</span>
                </div>
                <div className="mt-0.5 text-meta text-ink-3">{k.scope} · {k.updatedAt}</div>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <Button variant="ghost" size="sm" disabled={!daemonReady} onClick={() => setNested({ kind: "replace-key", keyItem: k })}>替换</Button>
                <Button variant="ghost" size="sm" disabled={!daemonReady} onClick={() => setNested({ kind: "remove-key", keyItem: k })} className="text-red">移除</Button>
              </div>
            </div>
          ))
        )}
      </div>

      {/* 3. Daily Spend Cap, Audit Export & Current Session */}
      <div className="divide-y divide-line-soft border-t border-line-soft">
        <div className="flex flex-wrap items-center justify-between gap-3 py-3.5">
          <div className="min-w-0 flex-1">
            <div className="text-base text-ink">每日花费上限</div>
            <div className="mt-0.5 text-meta text-ink-3">
              今日已用 <span className="font-mono">${liveDailySpent.toFixed(2)}</span> · 达上限后暂停后台调用
            </div>
          </div>
          <div className="flex items-center gap-2.5">
            <input
              type="range"
              min={1}
              max={30}
              step={0.5}
              disabled={!daemonReady}
              value={Math.min(30, Math.max(1, budgetVal))}
              onChange={(e) => setBudgetVal(Number(e.target.value))}
              onPointerUp={(e) => void commitBudget(Number((e.currentTarget as HTMLInputElement).value))}
              onKeyUp={(e) => {
                if (SLIDER_COMMIT_KEYS.has(e.key)) {
                  void commitBudget(Number((e.currentTarget as HTMLInputElement).value));
                }
              }}
              aria-label="每日花费上限"
              className="silan-range w-28"
            />
            <span className="w-12 text-right font-mono text-ui text-ink tabular-nums">${budgetVal.toFixed(2)}</span>
          </div>
        </div>

        <div className="flex items-center justify-between gap-3 py-3.5">
          <div className="min-w-0 flex-1">
            <div className="text-base text-ink">访问审计日志</div>
            <div className="mt-0.5 text-meta text-ink-3">导出设备访问与记忆读取元数据（JSON，0 明文密钥）</div>
          </div>
          <Button variant="secondary" size="sm" disabled={!daemonReady || !audit} onClick={exportAuditJson}>
            <DownloadSimple size={13} />
            <span>导出 JSON</span>
          </Button>
        </div>

        {onLogout && (
          <div className="flex items-center justify-between gap-3 py-3.5">
            <div className="min-w-0 flex-1">
              <div className="text-base text-ink">当前会话</div>
              <div className="mt-0.5 text-meta text-ink-3">清除浏览器登录会话，本机服务与本地数据保持完整</div>
            </div>
            <Button variant="secondary" size="sm" disabled={!daemonReady} onClick={() => setNested({ kind: "sign-out" })}>
              退出登录
            </Button>
          </div>
        )}
      </div>

      <PrivacyNestedModals
        nested={nested}
        daemonReady={daemonReady}
        activeSpaces={activeSpaces}
        vaultKeys={vaultKeys}
        onClose={() => setNested(null)}
        onRefreshDaemon={onRefreshDaemon}
        onLogout={onLogout}
        onNotify={onNotify}
      />
    </div>
  );
}
