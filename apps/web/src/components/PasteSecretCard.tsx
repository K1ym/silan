import { useEffect, useState } from "react";
import { Lock, ShieldWarning } from "@/ui/icons";
import { SilanApiError, silanClient } from "@/api/silanClient";
import { findScopedVaultSecret } from "@/features/settings/PrivacyModals";
import { maskSecretSafely, redactAllSecrets } from "@/lib/promptHelpers";
import type { VaultKeyRecord } from "@/types/domain";

export type PendingSecretMeta = {
  maskedHint: string; redactedCount: number; cleanedText: string; start: number; end: number; prevDraft: string;
};

const SAFE_KEY_NAME_RX = /^[A-Z][A-Z0-9_]{1,63}$/;
const PEM_BLOCK_RX = /-----BEGIN [A-Z0-9 ]+-----[\s\S]*?-----END [A-Z0-9 ]+-----/;
const EMPTY_VAULT_KEYS: VaultKeyRecord[] = [];

export function extractSecretSegment(rawText: string, cleanedText: string): string {
  const pem = rawText.match(PEM_BLOCK_RX);
  if (pem) return pem[0].trim();
  const raw = rawText.trim();
  if (!cleanedText.trim()) return raw;
  let prefix = 0;
  const minLen = Math.min(rawText.length, cleanedText.length);
  while (prefix < minLen && rawText[prefix] === cleanedText[prefix]) prefix += 1;
  const token = rawText.slice(prefix).trimStart().split(/[\s"'`,;)\]}]+/)[0] ?? "";
  return token.length >= 8 ? token : raw;
}

export function buildMaskedSecretPreview(rawText: string, cleanedText: string): string {
  return maskSecretSafely(extractSecretSegment(rawText, cleanedText));
}

export function formatRedactedPasteInsertion(cleanedText: string): string {
  return cleanedText.trim().length > 0 ? cleanedText : "[已脱敏凭据]";
}

export function normalizeSecretKeyName(input: string): string {
  return input.trim().toUpperCase().replace(/[^A-Z0-9_]+/g, "_").replace(/^_+|_+$/g, "");
}

export function validateSecretKeyName(name: string): string | null {
  const normalized = normalizeSecretKeyName(name);
  if (!normalized || !SAFE_KEY_NAME_RX.test(normalized)) return "密钥名需以大写字母开头，仅含 A-Z、0-9 或下划线";
  if (redactAllSecrets(name).redactedCount > 0) return "密钥名不能包含明文凭据";
  return null;
}

export function nextDefaultSecretName(vaultKeys: readonly VaultKeyRecord[] = []): string {
  const taken = new Set(vaultKeys.map((k) => k.name));
  for (let i = 1; i <= 99; i += 1) { if (!taken.has(`PASTED_SECRET_${i}`)) return `PASTED_SECRET_${i}`; }
  return "PASTED_SECRET_1";
}

export function PasteSecretCard({
  intercept, activeSpaceId, vaultKeys = EMPTY_VAULT_KEYS, consumeRawSecret,
  onRefreshVault, onInsertVaultRef, onInsertRedacted, onCancel, onNotify,
}: {
  intercept: PendingSecretMeta | null;
  activeSpaceId: string | null;
  vaultKeys?: VaultKeyRecord[];
  consumeRawSecret: () => string;
  onRefreshVault?: () => Promise<boolean>;
  onInsertVaultRef: (secretName: string, meta: PendingSecretMeta) => void;
  onInsertRedacted: (meta: PendingSecretMeta) => void;
  onCancel: () => void;
  onNotify?: (message: string) => void;
}) {
  const [vaultMode, setVaultMode] = useState(false);
  const [keyName, setKeyName] = useState(() => nextDefaultSecretName(vaultKeys));
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    setVaultMode(false); setKeyName(nextDefaultSecretName(vaultKeys)); setSaving(false); setErrorMsg(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [intercept]);

  if (!intercept) return null;

  const handleSaveToVault = async () => {
    if (saving) return;
    const validationErr = validateSecretKeyName(keyName);
    if (validationErr) { setErrorMsg(validationErr); return; }
    const normalized = normalizeSecretKeyName(keyName);
    const rawValue = extractSecretSegment(consumeRawSecret(), intercept.cleanedText);
    if (!rawValue) { onCancel(); return; }
    setSaving(true); setErrorMsg(null);
    const targetSpaceId = activeSpaceId ?? null;
    try {
      const existing = findScopedVaultSecret(vaultKeys, normalized, targetSpaceId);
      if (existing) await silanClient.rotateSecret(existing.id, { value: rawValue, callerSpaceId: targetSpaceId });
      else {
        try { await silanClient.storeSecret({ name: normalized, value: rawValue, kind: "api_key", spaceId: targetSpaceId }); }
        catch (err) {
          if (err instanceof SilanApiError && err.status === 409) {
            const live = findScopedVaultSecret((await silanClient.listSecrets(targetSpaceId)).secrets, normalized, targetSpaceId);
            if (!live) throw err;
            await silanClient.rotateSecret(live.id, { value: rawValue, callerSpaceId: targetSpaceId });
          } else throw err;
        }
      }
      await onRefreshVault?.();
      onInsertVaultRef(normalized, intercept);
      onNotify?.(`已存入密钥库并替换为引用：{{secret:${normalized}}}`);
    } catch (err) { onNotify?.(`写入密钥库失败：${err instanceof Error ? err.message : "未知错误"}`); onCancel(); }
    finally { setSaving(false); }
  };

  return (
    <div role="alert" className="silan-tucked-tray anim-fade-up border border-line-danger bg-surface px-3.5 py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2 text-meta text-ink-2">
          <ShieldWarning size={14} weight="duotone" className="shrink-0 text-red" />
          <span className="truncate">
            已拦截 {intercept.redactedCount} 处疑似明文凭据（<span className="font-mono text-ink">{intercept.maskedHint}</span>），尚未进入输入框或发送至模型
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {!vaultMode && (
            <button type="button" onClick={() => { setVaultMode(true); setErrorMsg(null); }} className="inline-flex h-6.5 items-center gap-1 rounded-control bg-ink px-2.5 text-meta font-medium text-surface transition-opacity hover:opacity-90">
              <Lock size={12} /><span>存入密钥库并替换引用</span>
            </button>
          )}
          <button type="button" disabled={saving} onClick={() => { consumeRawSecret(); onInsertRedacted(intercept); }} className="inline-flex h-6.5 items-center rounded-control border border-line-strong bg-surface px-2.5 text-meta font-medium text-ink transition-colors hover:bg-hover disabled:opacity-50">仅脱敏发送</button>
          <button type="button" disabled={saving} onClick={() => { consumeRawSecret(); onCancel(); }} className="inline-flex h-6.5 items-center rounded-control px-2 text-meta text-ink-3 transition-colors hover:bg-hover hover:text-ink disabled:opacity-50">撤销粘贴</button>
        </div>
      </div>
      {vaultMode && (
        <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-line-soft pt-2">
          <label htmlFor="silan-paste-secret-name" className="text-meta text-ink-3">密钥名</label>
          <input
            id="silan-paste-secret-name" type="text" value={keyName} disabled={saving} placeholder="PASTED_SECRET_1"
            onChange={(e) => { setKeyName(e.target.value); setErrorMsg(null); }}
            onKeyDown={(e) => {
              if (e.key === "Enter") { e.preventDefault(); void handleSaveToVault(); }
              if (e.key === "Escape") { e.preventDefault(); setVaultMode(false); }
            }}
            className="h-7 min-w-0 flex-1 rounded-control border border-line-strong bg-field px-2.5 font-mono text-meta text-ink"
          />
          <button
            type="button" disabled={saving} onClick={() => void handleSaveToVault()}
            className="inline-flex h-7 items-center rounded-control bg-ink px-2.5 text-meta font-medium text-surface transition-opacity hover:opacity-90 disabled:opacity-50"
          >{saving ? "存入中…" : "确认存入"}</button>
          {errorMsg && <span className="w-full text-meta text-red">{errorMsg}</span>}
        </div>
      )}
    </div>
  );
}
