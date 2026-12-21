import { useCallback } from "react";
import {
  PasteSecretCardView,
  buildMaskedSecretPreview,
  extractSecretSegment,
  formatRedactedPasteInsertion,
  nextDefaultSecretName,
  normalizeSecretKeyName,
  validateSecretKeyName,
  type PendingSecretMeta,
  type SaveVaultSecretPayload,
} from "@silan/ui/ai";
import { SilanApiError, silanClient } from "@/api/silanClient";
import { findScopedVaultSecret } from "@/features/settings/PrivacyModals";
import type { VaultKeyRecord } from "@/types/domain";

export {
  buildMaskedSecretPreview,
  extractSecretSegment,
  formatRedactedPasteInsertion,
  nextDefaultSecretName,
  normalizeSecretKeyName,
  validateSecretKeyName,
  type PendingSecretMeta,
};

const EMPTY_VAULT_KEYS: VaultKeyRecord[] = [];

/** Persists a paste-intercepted credential into the daemon vault with 409 conflict-to-rotate fallback. */
export async function savePasteSecretToVault({
  vaultKeys,
  activeSpaceId,
  secretName,
  rawSecret,
  onRefreshVault,
}: {
  vaultKeys: readonly VaultKeyRecord[];
  activeSpaceId: string | null;
  secretName: string;
  rawSecret: string;
  onRefreshVault?: () => Promise<boolean>;
}): Promise<void> {
  const targetSpaceId = activeSpaceId ?? null;
  const existing = findScopedVaultSecret(vaultKeys, secretName, targetSpaceId);
  if (existing) {
    await silanClient.rotateSecret(existing.id, { value: rawSecret, callerSpaceId: targetSpaceId });
  } else {
    try {
      await silanClient.storeSecret({ name: secretName, value: rawSecret, kind: "api_key", spaceId: targetSpaceId });
    } catch (err) {
      if (err instanceof SilanApiError && err.status === 409) {
        const live = findScopedVaultSecret((await silanClient.listSecrets(targetSpaceId)).secrets, secretName, targetSpaceId);
        if (!live) throw err;
        await silanClient.rotateSecret(live.id, { value: rawSecret, callerSpaceId: targetSpaceId });
      } else {
        throw err;
      }
    }
  }
  await onRefreshVault?.();
}

/** Thin vault-API wrapper around pure `@silan/ui/ai` `PasteSecretCardView`. */
export function PasteSecretCard({
  intercept,
  activeSpaceId,
  vaultKeys = EMPTY_VAULT_KEYS,
  consumeRawSecret,
  onRefreshVault,
  onInsertVaultRef,
  onInsertRedacted,
  onCancel,
  onNotify,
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
  const handleSaveToVault = useCallback(
    async ({ secretName, rawSecret }: SaveVaultSecretPayload) => {
      await savePasteSecretToVault({ vaultKeys, activeSpaceId, secretName, rawSecret, onRefreshVault });
    },
    [activeSpaceId, onRefreshVault, vaultKeys],
  );

  const handleInsertVaultRef = useCallback(
    (secretName: string, meta: PendingSecretMeta) => {
      onInsertVaultRef(secretName, meta);
      onNotify?.(`已存入密钥库并替换为引用：{{secret:${secretName}}}`);
    },
    [onInsertVaultRef, onNotify],
  );

  return (
    <PasteSecretCardView
      intercept={intercept}
      vaultKeys={vaultKeys}
      consumeRawSecret={consumeRawSecret}
      onSaveToVault={handleSaveToVault}
      onInsertVaultRef={handleInsertVaultRef}
      onInsertRedacted={onInsertRedacted}
      onCancel={onCancel}
      onNotify={onNotify}
    />
  );
}
