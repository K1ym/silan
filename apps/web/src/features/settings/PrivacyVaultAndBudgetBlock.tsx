import { useEffect, useState } from "react";
import { silanClient } from "@/api/silanClient";
import type { PrivacyAuditResponse, SpendSummaryResponse } from "@/api/silanTypes";
import { findScopedVaultSecret, type PrivacyNestedAction } from "@/features/settings/PrivacyModals";
import { redactAllSecrets } from "@/lib/promptHelpers";
import type { SpaceItem, VaultKeyRecord } from "@/types/domain";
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

/** Secret Vault (zero-plaintext echo) + Daily Spend Cap block (`<= 175 LOC`). */
export function PrivacyVaultAndBudgetBlock({
  daemonReady,
  activeSpaces,
  vaultKeys,
  audit,
  spendSummary,
  onOpenNested,
  onRefreshDaemon,
  onNotify,
}: {
  daemonReady: boolean;
  activeSpaces: SpaceItem[];
  vaultKeys: VaultKeyRecord[];
  audit: PrivacyAuditResponse | null;
  spendSummary: SpendSummaryResponse | null;
  onOpenNested: (action: PrivacyNestedAction) => void;
  onRefreshDaemon: () => Promise<boolean>;
  onNotify: (msg: string) => void;
}) {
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
    } finally { setSavingVault(false); }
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

  return (
    <>
      <div className="mt-2 flex items-center justify-between border-t border-line-soft pt-5 pb-1.5 text-meta font-medium text-ink-4">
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
          {nameHasSecret && <div className="text-meta text-red">名称栏疑似误贴密钥明文，请改为变量名并将密钥填入下方密钥值栏。</div>}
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
                <Button variant="ghost" size="sm" disabled={!daemonReady} onClick={() => onOpenNested({ kind: "replace-key", keyItem: k })}>替换</Button>
                <Button variant="ghost" size="sm" disabled={!daemonReady} onClick={() => onOpenNested({ kind: "remove-key", keyItem: k })} className="text-red">移除</Button>
              </div>
            </div>
          ))
        )}
      </div>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-3 border-t border-line-soft pt-3.5">
        <div className="min-w-0 flex-1">
          <div className="text-base text-ink">每日花费上限</div>
          <div className="mt-0.5 text-meta text-ink-3">今日已用 <span className="font-mono">${liveDailySpent.toFixed(2)}</span> · 达上限后暂停后台调用</div>
        </div>
        <div className="flex items-center gap-2.5">
          <input
            type="range" min={1} max={30} step={0.5} disabled={!daemonReady}
            value={Math.min(30, Math.max(1, budgetVal))}
            onChange={(e) => setBudgetVal(Number(e.target.value))}
            onPointerUp={(e) => void commitBudget(Number((e.currentTarget as HTMLInputElement).value))}
            onKeyUp={(e) => { if (SLIDER_COMMIT_KEYS.has(e.key)) void commitBudget(Number((e.currentTarget as HTMLInputElement).value)); }}
            aria-label="每日花费上限"
            className="silan-range w-28"
          />
          <span className="w-12 text-right font-mono text-ui text-ink tabular-nums">${budgetVal.toFixed(2)}</span>
        </div>
      </div>
    </>
  );
}
