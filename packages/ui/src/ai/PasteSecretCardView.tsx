import { useEffect, useState } from "react";
import { Lock, ShieldWarning } from "../icons";
import { cn } from "../lib/cn";

export interface PendingSecretMeta {
  maskedHint: string;
  redactedCount: number;
  cleanedText: string;
  start: number;
  end: number;
  prevDraft: string;
}

export interface VaultKeySummary {
  id?: string;
  name: string;
}

export interface SaveVaultSecretPayload {
  secretName: string;
  rawSecret: string;
  meta: PendingSecretMeta;
}

export interface DetectedPastedSecret {
  detected: boolean;
  cleanedText: string;
  redactedCount: number;
  maskedHint: string;
}

export interface PasteSecretCardLabels {
  saveToVault?: string;
  insertRedacted?: string;
  cancel?: string;
  confirmSave?: string;
  saving?: string;
  keyNameLabel?: string;
}

export interface PasteSecretCardViewProps {
  intercept: PendingSecretMeta | null;
  vaultKeys?: readonly (VaultKeySummary | string)[];
  /** One-shot ref consumer returning raw pasted text without placing plaintext into React state or DOM. */
  consumeRawSecret: () => string;
  /** Optional persistence handler receiving normalized key name + full extracted raw secret (including multiline PEM blocks). */
  onSaveToVault?: (payload: SaveVaultSecretPayload) => Promise<boolean | void> | boolean | void;
  onInsertVaultRef: (secretName: string, meta: PendingSecretMeta) => void;
  onInsertRedacted: (meta: PendingSecretMeta) => void;
  onCancel: () => void;
  onNotify?: (message: string) => void;
  saving?: boolean;
  errorMessage?: string | null;
  labels?: PasteSecretCardLabels;
  className?: string;
}

const SAFE_KEY_NAME_RX = /^[A-Z][A-Z0-9_]{1,63}$/;
const PEM_FULL_RX = /-----BEGIN [A-Z0-9 ]+-----[\s\S]*?-----END [A-Z0-9 ]+-----/;
const PEM_PARTIAL_RX = /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY-----(?:\r?\n[A-Za-z0-9+/=\s]{16,})*/;
const PEM_PATTERN_GLOBAL = new RegExp(
  [
    "-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY-----[\\s\\S]*?-----END (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY-----",
    "-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY-----(?:\\r?\\n[A-Za-z0-9+/=\\s]{16,})*",
  ].join("|"),
  "g",
);

const TOKEN_PATTERN_GLOBAL = new RegExp(
  [
    "(?<![A-Za-z0-9])github_pat_[A-Za-z0-9_]{20,255}(?![A-Za-z0-9])",
    "(?<![A-Za-z0-9])gh[pousr]_[A-Za-z0-9]{12,255}(?![A-Za-z0-9])",
    "(?<![A-Za-z0-9])sk-ant-(?:api\\d+-|admin\\d+-)?[A-Za-z0-9_-]{12,255}(?![A-Za-z0-9])",
    "(?<![A-Za-z0-9])sk-(?:proj|svcacct|None)-[A-Za-z0-9_-]{20,255}(?![A-Za-z0-9])",
    "(?<![A-Za-z0-9])sk-[A-Za-z0-9_-]{12,255}(?![A-Za-z0-9])",
    "(?<![A-Za-z0-9])(?:sk|rk)_live_[0-9A-Za-z]{20,255}(?![A-Za-z0-9])",
    "(?<![A-Z0-9])(?:AKIA|ASIA)[0-9A-Z]{16}(?![A-Z0-9])",
    "(?<![A-Za-z0-9])AIza[0-9A-Za-z_-]{35}(?![A-Za-z0-9])",
    "(?<![A-Za-z0-9])xox[baprs]-[0-9A-Za-z-]{10,255}(?![A-Za-z0-9])",
    "\\b(?:https?|ftp|postgres(?:ql)?|mysql|mongodb(?:\\+srv)?|redis|rediss|amqp|amqps|ssh):\\/\\/[^\\/\\s:@]{1,128}:[^\\/\\s@]{1,256}@[^\\s\\/]{1,256}",
  ].join("|"),
  "g",
);

const SAFE_MASK_PREFIXES = ["sk-", "ghp_", "gho_", "xoxb-", "xoxp-", "AIza", "tok_"] as const;
const EMPTY_VAULT_KEYS: readonly VaultKeySummary[] = [];

function mayContainSecret(input: string): boolean {
  if (input.length < 15) return false;
  return (
    input.includes("BEGIN ") ||
    input.includes("sk-") ||
    input.includes("_live_") ||
    input.includes("github_pat_") ||
    input.includes("ghp_") ||
    input.includes("gho_") ||
    input.includes("ghu_") ||
    input.includes("ghs_") ||
    input.includes("ghr_") ||
    input.includes("AKIA") ||
    input.includes("ASIA") ||
    input.includes("AIza") ||
    input.includes("xox") ||
    input.includes("://")
  );
}

/** Redacts all recognized credential families while preserving multiline structure and indentation. */
export function redactAllSecrets(input: string): { cleaned: string; redactedCount: number } {
  if (!mayContainSecret(input)) {
    return { cleaned: input, redactedCount: 0 };
  }
  const pemMatches = input.match(PEM_PATTERN_GLOBAL);
  const afterPem = pemMatches ? input.replace(PEM_PATTERN_GLOBAL, "") : input;
  const tokenMatches = afterPem.match(TOKEN_PATTERN_GLOBAL);
  const cleaned = tokenMatches ? afterPem.replace(TOKEN_PATTERN_GLOBAL, "") : afterPem;
  const redactedCount = (pemMatches?.length ?? 0) + (tokenMatches?.length ?? 0);
  return { cleaned, redactedCount };
}

/** Allowlist-safe secret masking that never exposes interior plaintext characters. */
export function maskSecretSafely(raw: string): string {
  const v = raw.trim();
  const matched = SAFE_MASK_PREFIXES.find((p) => v.startsWith(p));
  if (matched && v.length >= matched.length + 8) {
    return `${matched}••••${v.slice(-4)}`;
  }
  if (v.length >= 12) {
    return `••••${v.slice(-4)}`;
  }
  return "••••••••";
}

/** Extracts the raw secret segment, preserving full multiline PEM blocks intact. */
export function extractSecretSegment(rawText: string, cleanedText: string): string {
  const pem = rawText.match(PEM_FULL_RX) ?? rawText.match(PEM_PARTIAL_RX);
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

export const maskSecretPreview = buildMaskedSecretPreview;

export function detectPastedSecret(rawText: string): DetectedPastedSecret {
  const { cleaned, redactedCount } = redactAllSecrets(rawText);
  if (redactedCount <= 0) {
    return { detected: false, cleanedText: rawText, redactedCount: 0, maskedHint: "" };
  }
  return {
    detected: true,
    cleanedText: cleaned,
    redactedCount,
    maskedHint: buildMaskedSecretPreview(rawText, cleaned),
  };
}

export function formatRedactedPasteInsertion(cleanedText: string): string {
  return cleanedText.trim().length > 0 ? cleanedText : "[已脱敏凭据]";
}

export function normalizeSecretKeyName(input: string): string {
  return input
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

export function validateSecretKeyName(name: string): string | null {
  const normalized = normalizeSecretKeyName(name);
  if (!normalized || !SAFE_KEY_NAME_RX.test(normalized)) {
    return "密钥名需以大写字母开头，仅含 A-Z、0-9 或下划线";
  }
  if (redactAllSecrets(name).redactedCount > 0) {
    return "密钥名不能包含明文凭据";
  }
  return null;
}

export const validateVaultKeyName = validateSecretKeyName;

export function nextDefaultSecretName(vaultKeys: readonly (VaultKeySummary | string)[] = EMPTY_VAULT_KEYS): string {
  const taken = new Set(vaultKeys.map((k) => (typeof k === "string" ? k : k.name)));
  for (let i = 1; i <= 99; i += 1) {
    if (!taken.has(`PASTED_SECRET_${i}`)) return `PASTED_SECRET_${i}`;
  }
  return "PASTED_SECRET_1";
}

/**
 * Pure Props-Only Paste-Boundary Secret Interception Card.
 * Security invariant: raw plaintext credentials NEVER enter React state or DOM —
 * only `intercept.maskedHint` is displayed, while full multiline PEM blocks are forwarded
 * solely through `onSaveToVault` upon explicit user confirmation.
 */
export function PasteSecretCardView({
  intercept,
  vaultKeys = EMPTY_VAULT_KEYS,
  consumeRawSecret,
  onSaveToVault,
  onInsertVaultRef,
  onInsertRedacted,
  onCancel,
  onNotify,
  saving: externalSaving = false,
  errorMessage: externalError = null,
  labels,
  className,
}: PasteSecretCardViewProps) {
  const [vaultMode, setVaultMode] = useState(false);
  const [keyName, setKeyName] = useState(() => nextDefaultSecretName(vaultKeys));
  const [localSaving, setLocalSaving] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    setVaultMode(false);
    setKeyName(nextDefaultSecretName(vaultKeys));
    setLocalSaving(false);
    setLocalError(null);
    // Reset local confirmation state whenever a new paste interception arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [intercept]);

  if (!intercept) return null;

  const isSaving = externalSaving || localSaving;
  const activeError = localError ?? externalError;

  const saveLabel = labels?.saveToVault ?? "存入密钥库并替换引用";
  const redactedLabel = labels?.insertRedacted ?? "仅脱敏发送";
  const cancelLabel = labels?.cancel ?? "撤销粘贴";
  const confirmLabel = labels?.confirmSave ?? "确认存入";
  const savingLabel = labels?.saving ?? "存入中…";
  const keyNameLabel = labels?.keyNameLabel ?? "密钥名";

  const handleSaveToVault = async () => {
    if (isSaving) return;
    const validationErr = validateSecretKeyName(keyName);
    if (validationErr) {
      setLocalError(validationErr);
      return;
    }
    const normalized = normalizeSecretKeyName(keyName);
    const rawValue = extractSecretSegment(consumeRawSecret(), intercept.cleanedText);
    if (!rawValue) {
      onCancel();
      return;
    }

    if (!onSaveToVault) {
      onInsertVaultRef(normalized, intercept);
      return;
    }

    setLocalSaving(true);
    setLocalError(null);
    try {
      const outcome = await onSaveToVault({
        secretName: normalized,
        rawSecret: rawValue,
        meta: intercept,
      });
      if (outcome !== false) {
        onInsertVaultRef(normalized, intercept);
      }
    } catch (err) {
      onNotify?.(`写入密钥库失败：${err instanceof Error ? err.message : "未知错误"}`);
      onCancel();
    } finally {
      setLocalSaving(false);
    }
  };

  return (
    <div
      role="alert"
      className={cn(
        "silan-tucked-tray anim-fade-up border border-line-danger bg-surface px-3.5 py-2.5",
        className,
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2 text-meta text-ink-2">
          <ShieldWarning size={14} weight="duotone" className="shrink-0 text-red" />
          <span className="truncate">
            已拦截 {intercept.redactedCount} 处疑似明文凭据（
            <span className="font-mono text-ink">{intercept.maskedHint}</span>
            ），尚未进入输入框或发送至模型
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {!vaultMode && (
            <button
              type="button"
              disabled={isSaving}
              onClick={() => {
                setVaultMode(true);
                setLocalError(null);
              }}
              className="inline-flex h-6.5 items-center gap-1 rounded-control bg-ink px-2.5 text-meta font-medium text-surface transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              <Lock size={12} />
              <span>{saveLabel}</span>
            </button>
          )}
          <button
            type="button"
            disabled={isSaving}
            onClick={() => {
              consumeRawSecret();
              onInsertRedacted(intercept);
            }}
            className="inline-flex h-6.5 items-center rounded-control border border-line-strong bg-surface px-2.5 text-meta font-medium text-ink transition-colors hover:bg-hover disabled:opacity-50"
          >
            {redactedLabel}
          </button>
          <button
            type="button"
            disabled={isSaving}
            onClick={() => {
              consumeRawSecret();
              onCancel();
            }}
            className="inline-flex h-6.5 items-center rounded-control px-2 text-meta text-ink-3 transition-colors hover:bg-hover hover:text-ink disabled:opacity-50"
          >
            {cancelLabel}
          </button>
        </div>
      </div>

      {vaultMode && (
        <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-line-soft pt-2">
          <label htmlFor="silan-paste-secret-name" className="text-meta text-ink-3">
            {keyNameLabel}
          </label>
          <input
            id="silan-paste-secret-name"
            type="text"
            value={keyName}
            disabled={isSaving}
            placeholder="PASTED_SECRET_1"
            onChange={(e) => {
              setKeyName(e.target.value);
              setLocalError(null);
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
              if (e.key === "Enter") {
                e.preventDefault();
                void handleSaveToVault();
              }
              if (e.key === "Escape") {
                e.preventDefault();
                setVaultMode(false);
              }
            }}
            className="h-7 min-w-0 flex-1 rounded-control border border-line-strong bg-field px-2.5 font-mono text-meta text-ink"
          />
          <button
            type="button"
            disabled={isSaving}
            onClick={() => void handleSaveToVault()}
            className="inline-flex h-7 items-center rounded-control bg-ink px-2.5 text-meta font-medium text-surface transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            {isSaving ? savingLabel : confirmLabel}
          </button>
          {activeError && <span className="w-full text-meta text-red">{activeError}</span>}
        </div>
      )}
    </div>
  );
}
