import { useCallback, useEffect, useMemo, useRef } from "react";
import {
  PromptBarView,
  parseTokenAtCaret,
  type AttachedChipItem,
  type PromptBarSubmitPayload,
  type PromptPersonaOption,
  type SaveVaultSecretPayload,
} from "@silan/ui/ai";
import { toAttachedChipItem } from "@/components/AttachedChipRow";
import { savePasteSecretToVault } from "@/components/PasteSecretCard";
import type { RealMentionItem } from "@/components/PromptMenus";
import { botRecordToPersona } from "@/hooks/storeDefaults";
import type { ResolvedThinkingCapability } from "@/lib/thinkingCatalog";
import type { ThinkingEffort } from "@/lib/v04Contracts";
import type { PromptSteeringProps } from "@/lib/v055Contracts";
import { draftScopeKey, EMPTY_DRAFT_ENTRY, useDraftStore } from "@/stores/useDraftStore";
import {
  MAIN_BRAIN_PERSONA,
  type AttachedChip,
  type BotRecord,
  type Persona,
  type SpaceItem,
  type SpaceNote,
  type VaultKeyRecord,
} from "@/types/domain";

export { parseTokenAtCaret };
export type { AttachedChip };

function toDomainChip(chip: AttachedChipItem): AttachedChip {
  return {
    id: chip.id,
    label: chip.label,
    ...(chip.secret !== undefined ? { secret: chip.secret } : {}),
    ...(chip.filePath !== undefined ? { filePath: chip.filePath } : {}),
    ...(chip.noteId !== undefined ? { noteId: chip.noteId } : {}),
  };
}

/** Thin Zustand-draft, vault-API, and domain adapter over pure `@silan/ui/ai` `PromptBarView`. */
export function PromptBar({
  mode,
  persona,
  spaces,
  activeSpaceId,
  activeSpaceNotes,
  bots,
  busy = false,
  activeRunId = null,
  steeringBusy = false,
  onSteerRun,
  focusTrigger,
  dismissOverlaySignal,
  draftRestore = null,
  onClearDraftRestore,
  thinkingCapability = null,
  thinkingEffort,
  onChangeThinkingEffort,
  onStopGeneration,
  vaultKeys,
  onRefreshVault,
  onSelectPersona,
  onSelectSpace,
  onOpenDocuments,
  onOverlayChange,
  onNotify,
  onSubmit,
}: PromptSteeringProps & {
  mode: "hero" | "docked";
  persona: Persona;
  spaces: SpaceItem[];
  activeSpaceId: string | null;
  activeSpaceNotes: SpaceNote[];
  bots: BotRecord[];
  busy?: boolean;
  focusTrigger?: number;
  dismissOverlaySignal?: number;
  draftRestore?: { text: string; chips: AttachedChip[]; nonce: number } | null;
  onClearDraftRestore?: () => void;
  thinkingCapability?: ResolvedThinkingCapability | null;
  thinkingEffort?: ThinkingEffort;
  onChangeThinkingEffort?: (effort: ThinkingEffort | undefined) => void;
  onStopGeneration?: () => void;
  vaultKeys?: VaultKeyRecord[];
  onRefreshVault?: () => Promise<boolean>;
  onSelectPersona: (persona: Persona) => void;
  onSelectSpace: (spaceId: string | null) => void;
  onOpenDocuments: () => void;
  onOverlayChange?: (open: boolean) => void;
  onNotify?: (message: string) => void;
  onSubmit: (payload: { text: string; chips: AttachedChip[]; thinkingEffort?: ThinkingEffort }) => Promise<boolean> | boolean | void;
}) {
  const scopeKey = draftScopeKey(activeSpaceId);
  const entry = useDraftStore((s) => s.drafts[scopeKey] ?? EMPTY_DRAFT_ENTRY);
  const restoredPendingEditRef = useRef(false);

  useEffect(() => {
    if (!draftRestore) return;
    const store = useDraftStore.getState();
    const cur = store.drafts[scopeKey] ?? EMPTY_DRAFT_ENTRY;
    if (draftRestore.nonce <= cur.pendingRestoreNonce) return;
    const applied = store.applyRestore(scopeKey, draftRestore);
    if (!applied) {
      onClearDraftRestore?.();
      return;
    }
    restoredPendingEditRef.current = true;
  }, [draftRestore, onClearDraftRestore, scopeKey]);

  useEffect(() => {
    if (!thinkingEffort || !onChangeThinkingEffort) return;
    if (!thinkingCapability?.supportsThinking || (thinkingEffort !== "off" && !thinkingCapability.availableEfforts.includes(thinkingEffort))) {
      onChangeThinkingEffort(undefined);
    }
  }, [onChangeThinkingEffort, thinkingCapability, thinkingEffort]);

  const consumeDraftRestore = useCallback(() => {
    if (!restoredPendingEditRef.current) return;
    restoredPendingEditRef.current = false;
    onClearDraftRestore?.();
  }, [onClearDraftRestore]);

  const handleDraftChange = useCallback(
    (next: string) => {
      consumeDraftRestore();
      useDraftStore.getState().setDraft(scopeKey, next);
    },
    [consumeDraftRestore, scopeKey],
  );

  const handleChipsChange = useCallback(
    (next: AttachedChipItem[]) => {
      consumeDraftRestore();
      useDraftStore.getState().setChips(scopeKey, next.map(toDomainChip));
    },
    [consumeDraftRestore, scopeKey],
  );

  const activePersonas = useMemo<Persona[]>(() => {
    const peerBots = bots.filter((b) => !b.isMainBrain && b.lifecycleState !== "archived").map(botRecordToPersona);
    return [MAIN_BRAIN_PERSONA, ...peerBots];
  }, [bots]);

  const mentionPool = useMemo<RealMentionItem[]>(() => {
    const botItems: RealMentionItem[] = bots
      .filter((b) => !b.isMainBrain && b.lifecycleState !== "archived")
      .map((b) => ({
        id: `bot-${b.id}`,
        label: b.handle,
        hint: `${b.name} · ${b.disclosureLabel}`,
        group: "协作者",
        insertText: `${b.handle} `,
        persona: botRecordToPersona(b),
      }));
    const noteItems: RealMentionItem[] = activeSpaceNotes.map((n) => ({
      id: `note-${n.id}`,
      label: n.title,
      hint: `v${n.revision} · ${n.wordCount}`,
      group: "动态笔记",
      noteId: n.id,
    }));
    return [...botItems, ...noteItems];
  }, [bots, activeSpaceNotes]);

  const chipItems = useMemo<AttachedChipItem[]>(() => entry.chips.map(toAttachedChipItem), [entry.chips]);

  const handleSelectPersona = useCallback(
    (picked: PromptPersonaOption) => {
      const match = activePersonas.find((p) => p.id === picked.id);
      if (match) onSelectPersona(match);
    },
    [activePersonas, onSelectPersona],
  );

  const handleSaveSecretToVault = useCallback(
    async ({ secretName, rawSecret }: SaveVaultSecretPayload) => {
      await savePasteSecretToVault({
        vaultKeys: vaultKeys ?? [],
        activeSpaceId,
        secretName,
        rawSecret,
        onRefreshVault,
      });
      onNotify?.(`已存入密钥库并替换为引用：{{secret:${secretName}}}`);
    },
    [activeSpaceId, onNotify, onRefreshVault, vaultKeys],
  );

  const handleSubmit = useCallback(
    async (payload: PromptBarSubmitPayload): Promise<boolean> => {
      const domainChips = payload.chips.map(toDomainChip);
      const store = useDraftStore.getState();
      const versionAtSubmit = (store.drafts[scopeKey] ?? EMPTY_DRAFT_ENTRY).version;
      store.markSubmitted(scopeKey, versionAtSubmit);
      try {
        const accepted = await onSubmit(
          payload.thinkingEffort
            ? { text: payload.text, chips: domainChips, thinkingEffort: payload.thinkingEffort }
            : { text: payload.text, chips: domainChips },
        );
        if (accepted === false) {
          useDraftStore.getState().restoreIfUnchanged(scopeKey, versionAtSubmit, payload.text, domainChips);
          return false;
        }
        useDraftStore.getState().clearIfUnchanged(scopeKey, versionAtSubmit);
        return true;
      } catch (err) {
        useDraftStore.getState().restoreIfUnchanged(scopeKey, versionAtSubmit, payload.text, domainChips);
        throw err;
      }
    },
    [onSubmit, scopeKey],
  );

  return (
    <PromptBarView
      mode={mode}
      value={entry.draft}
      onChange={handleDraftChange}
      chips={chipItems}
      onChipsChange={handleChipsChange}
      persona={persona}
      personas={activePersonas}
      defaultPersona={MAIN_BRAIN_PERSONA}
      onSelectPersona={handleSelectPersona}
      spaces={spaces}
      activeSpaceId={activeSpaceId}
      onSelectSpace={onSelectSpace}
      noteCount={activeSpaceNotes.length}
      onOpenDocuments={onOpenDocuments}
      mentions={mentionPool}
      thinkingCapability={thinkingCapability}
      thinkingEffort={thinkingEffort}
      onChangeThinkingEffort={onChangeThinkingEffort}
      busy={busy}
      activeRunId={activeRunId}
      steeringBusy={steeringBusy}
      onSteerRun={onSteerRun}
      onStopGeneration={onStopGeneration}
      vaultKeys={vaultKeys}
      onPasteDetectedSecret={consumeDraftRestore}
      onSaveSecretToVault={handleSaveSecretToVault}
      focusTrigger={focusTrigger}
      dismissOverlaySignal={dismissOverlaySignal}
      onOverlayChange={onOverlayChange}
      onNotify={onNotify}
      onSubmit={handleSubmit}
      clearOnSubmit={false}
    />
  );
}
