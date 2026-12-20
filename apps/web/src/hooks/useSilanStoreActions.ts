import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import {
  silanClient,
  type BotDisclosurePolicy,
  type LifecycleState,
  type MemoryScope,
  type RuntimeModelSettings,
  type UpdateMemoryPayload,
} from "@/api/silanClient";
import {
  runAddDeliberation,
  runCreateBot,
  runCreateSpace,
  runCreateSpaceNote,
  runDeleteConversation,
  runDeleteMemoryEntry,
  runDeleteSpaceNote,
  runEffectDecision,
  runLoginSession,
  runRecordMemory,
  runResolveConflict,
  runSaveModelSettings,
  runSetMemoryStatus,
  runShredCompartment,
  runToggleBotSpaceMount,
  runToggleCommitment,
  runUpdateMemoryEntry,
  runUpdateNoteBlocks,
} from "@/hooks/daemonActions";
import { submitLiveBotLifecycle, submitLiveSpaceLifecycle } from "@/hooks/daemonHydrate";
import type { RefreshSlice } from "@/hooks/daemonIncremental";
import { applyPolicyToBot, buildFullDisclosurePolicy } from "@/hooks/storeDefaults";
import type {
  ActionOutcome,
  BotRecord,
  MemoryConflict,
  NoteBlock,
  SessionThreadSummary,
  SpaceCommitment,
  SpaceNote,
} from "@/types/domain";

export type StoreActionsDeps = {
  isReady: boolean;
  daemonError: string | null;
  notesBySpace: Record<string, SpaceNote[]>;
  setNotesBySpace: Dispatch<SetStateAction<Record<string, SpaceNote[]>>>;
  commitments: SpaceCommitment[];
  botsRef: MutableRefObject<BotRecord[]>;
  botPolicyLatestRef: MutableRefObject<Record<string, BotDisclosurePolicy>>;
  botPolicyChainRef: MutableRefObject<Record<string, Promise<unknown>>>;
  botWriteEpochRef: MutableRefObject<Record<string, { epoch: number; policy: BotDisclosurePolicy }>>;
  epochCounterRef: MutableRefObject<number>;
  bumpBotEpochTick: () => void;
  refreshFromDaemon: () => Promise<boolean>;
  refreshSlices: (slices: RefreshSlice[], spaceIds?: string[]) => Promise<boolean>;
  clearAuthenticatedData: () => void;
  setAuthLocked: (locked: boolean) => void;
  setDaemonOffline: () => void;
};

export function useSilanStoreActions(d: StoreActionsDeps) {
  const {
    isReady, daemonError, notesBySpace, setNotesBySpace, commitments, botsRef,
    botPolicyLatestRef, botPolicyChainRef, botWriteEpochRef, epochCounterRef,
    bumpBotEpochTick, refreshFromDaemon, refreshSlices,
    clearAuthenticatedData, setAuthLocked, setDaemonOffline,
  } = d;

  const requireReady = (): { ok: false; message: string } | null =>
    isReady ? null : { ok: false, message: daemonError ?? "本地宿主未就绪，操作已中止" };

  const loginSession = useCallback(
    (token: string) => runLoginSession(silanClient, token, refreshFromDaemon),
    [refreshFromDaemon],
  );

  const logoutSession = useCallback(async (): Promise<ActionOutcome> => {
    try { await silanClient.logoutSession(); } catch { /* wipe local state */ }
    clearAuthenticatedData();
    setAuthLocked(true);
    setDaemonOffline();
    return { ok: true, message: "已注销安全会话" };
  }, [clearAuthenticatedData, setAuthLocked, setDaemonOffline]);

  const updateNoteBlocks = useCallback(
    async (spaceId: string, noteId: string, blocks: NoteBlock[], expectedBaseRevision?: number) =>
      requireReady() ??
      runUpdateNoteBlocks(
        silanClient, spaceId, noteId,
        (notesBySpace[spaceId] ?? []).find((n) => n.id === noteId),
        blocks, expectedBaseRevision, () => refreshSlices(["notes"], [spaceId]),
      ),
    [isReady, daemonError, notesBySpace, refreshSlices],
  );

  const createSpaceNote = useCallback(
    async (
      spaceId: string,
      title = "未命名动态笔记",
      initialBody = "在此记录你的核心想法或结论。",
      sourceRef?: string,
    ) =>
      requireReady() ??
      runCreateSpaceNote(
        silanClient, spaceId, title, initialBody,
        (mapped) =>
          setNotesBySpace((cur) => ({
            ...cur,
            [spaceId]: [mapped, ...(cur[spaceId] ?? []).filter((n) => n.id !== mapped.id)],
          })),
        () => refreshSlices(["notes"], [spaceId]),
        sourceRef,
      ),
    [isReady, daemonError, setNotesBySpace, refreshSlices],
  );

  const deleteSpaceNote = useCallback(
    async (spaceId: string, noteId: string) =>
      requireReady() ?? runDeleteSpaceNote(silanClient, spaceId, noteId, () => refreshSlices(["notes"], [spaceId])),
    [isReady, daemonError, refreshSlices],
  );

  const addDeliberation = useCallback(
    async (spaceId: string, input: { chosen: string; rejected?: string; flipCondition: string }) =>
      requireReady() ?? runAddDeliberation(silanClient, spaceId, input, () => refreshSlices(["deliberations"], [spaceId])),
    [isReady, daemonError, refreshSlices],
  );

  const createSpaceRecord = useCallback(
    async (input: { name: string; description?: string; mountedFolder?: string }) =>
      requireReady() ?? runCreateSpace(silanClient, input, refreshFromDaemon),
    [isReady, daemonError, refreshFromDaemon],
  );

  const updateSpaceMountedFolders = useCallback(
    async (spaceId: string, mountedFolders: string[]): Promise<ActionOutcome> => {
      const blocked = requireReady();
      if (blocked) return blocked;
      try {
        await silanClient.updateSpace(spaceId, { mountedFolders });
        await refreshFromDaemon();
        return { ok: true, message: "已更新空间挂载目录" };
      } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : "更新挂载目录失败" };
      }
    },
    [isReady, daemonError, refreshFromDaemon],
  );

  const archiveOrWakeSpace = useCallback(
    async (spaceId: string, next: LifecycleState) =>
      requireReady() ?? submitLiveSpaceLifecycle(silanClient, spaceId, next, refreshFromDaemon),
    [isReady, daemonError, refreshFromDaemon],
  );

  const createBotRecord = useCallback(
    async (input: { name: string; specialty: string; personaPrompt?: string }) =>
      requireReady() ?? runCreateBot(silanClient, input, refreshFromDaemon),
    [isReady, daemonError, refreshFromDaemon],
  );

  const updateBotPolicy = useCallback(
    async (
      botId: string,
      patch: { shareWithBrain?: boolean; shareOwnPrivateInSpaces?: boolean; allowCrossSpaceRecall?: boolean },
    ): Promise<ActionOutcome> => {
      const blocked = requireReady();
      if (blocked) return blocked;
      const prev = botPolicyChainRef.current[botId] ?? Promise.resolve();
      const task = prev.catch(() => {}).then(async (): Promise<ActionOutcome> => {
        const current = botsRef.current.find((b) => b.id === botId);
        if (!current || current.isMainBrain) return { ok: false, message: "主脑策略不可修改" };
        const base = botPolicyLatestRef.current[botId] ?? buildFullDisclosurePolicy(current, {});
        const fullPolicy: BotDisclosurePolicy = {
          shareWithBrain: patch.shareWithBrain ?? base.shareWithBrain,
          shareOwnPrivateInSpaces: patch.shareOwnPrivateInSpaces ?? base.shareOwnPrivateInSpaces,
          allowCrossSpaceRecall: patch.allowCrossSpaceRecall ?? base.allowCrossSpaceRecall,
          maxDisclosureBits: base.maxDisclosureBits,
        };
        try {
          const res = await silanClient.updateBot(botId, { disclosurePolicy: fullPolicy });
          const confirmed = res.bot.disclosurePolicy;
          const nextEpoch = ++epochCounterRef.current;
          botPolicyLatestRef.current[botId] = confirmed;
          botWriteEpochRef.current[botId] = { epoch: nextEpoch, policy: confirmed };
          botsRef.current = botsRef.current.map((b) => (b.id === botId ? applyPolicyToBot(b, confirmed) : b));
          bumpBotEpochTick();
          await refreshFromDaemon();
          return { ok: true, message: "披露边界已更新" };
        } catch (err) {
          return { ok: false, message: err instanceof Error ? err.message : "披露边界更新失败" };
        }
      });
      botPolicyChainRef.current[botId] = task;
      const outcome = await task;
      if (botPolicyChainRef.current[botId] === task) {
        delete botPolicyChainRef.current[botId];
        delete botPolicyLatestRef.current[botId];
      }
      return outcome;
    },
    [isReady, daemonError, refreshFromDaemon, botsRef, botPolicyChainRef, botPolicyLatestRef, botWriteEpochRef, epochCounterRef, bumpBotEpochTick],
  );

  const toggleBotSpaceMount = useCallback(
    async (botId: string, spaceId: string, currentlyMounted: boolean) =>
      requireReady() ?? runToggleBotSpaceMount(silanClient, botId, spaceId, currentlyMounted, refreshFromDaemon),
    [isReady, daemonError, refreshFromDaemon],
  );

  const archiveOrWakeBot = useCallback(
    async (botId: string, next: LifecycleState) =>
      requireReady() ??
      (botId === "bot-silan"
        ? { ok: false, message: "主脑不可归档" }
        : submitLiveBotLifecycle(silanClient, botId, next, refreshFromDaemon)),
    [isReady, daemonError, refreshFromDaemon],
  );

  const setMemoryStatus = useCallback(
    async (id: string, next: "active" | "archived") =>
      requireReady() ?? runSetMemoryStatus(silanClient, id, next, () => refreshSlices(["memories"])),
    [isReady, daemonError, refreshSlices],
  );
  const updateMemoryEntry = useCallback(
    async (id: string, patch: UpdateMemoryPayload) =>
      requireReady() ?? runUpdateMemoryEntry(silanClient, id, patch, () => refreshSlices(["memories"])),
    [isReady, daemonError, refreshSlices],
  );
  const deleteMemoryEntry = useCallback(
    async (id: string) =>
      requireReady() ?? runDeleteMemoryEntry(silanClient, id, () => refreshSlices(["memories"])),
    [isReady, daemonError, refreshSlices],
  );
  const decideEffect = useCallback(
    async (effectId: string, action: "authorize" | "cancel") =>
      requireReady() ?? runEffectDecision(silanClient, effectId, action, () => refreshSlices(["effects"])),
    [isReady, daemonError, refreshSlices],
  );
  const saveModelSettings = useCallback(
    async (settings: RuntimeModelSettings) =>
      requireReady() ?? runSaveModelSettings(silanClient, settings, () => refreshSlices(["modelSettings", "providers"])),
    [isReady, daemonError, refreshSlices],
  );
  const deleteConversation = useCallback(
    async (thread: SessionThreadSummary) =>
      requireReady() ?? runDeleteConversation(silanClient, thread, () => refreshSlices(["threads"])),
    [isReady, daemonError, refreshSlices],
  );
  const shredCompartment = useCallback(
    async (compartmentId: string) =>
      requireReady() ?? runShredCompartment(silanClient, compartmentId, refreshFromDaemon),
    [isReady, daemonError, refreshFromDaemon],
  );
  const toggleCommitmentDone = useCallback(
    async (id: string) =>
      requireReady() ?? runToggleCommitment(silanClient, commitments.find((c) => c.id === id), () => refreshSlices(["commitments"])),
    [commitments, isReady, daemonError, refreshSlices],
  );
  const resolveConflict = useCallback(
    async (conflict: MemoryConflict, action: "adopt" | "ignore") =>
      requireReady() ?? runResolveConflict(silanClient, conflict, action, () => refreshSlices(["memories"])),
    [isReady, daemonError, refreshSlices],
  );
  const recordMemory = useCallback(
    async (params: { scope: MemoryScope; scopeLabel: string; quote: string; spaceId?: string | null; botId?: string | null }) =>
      requireReady() ?? runRecordMemory(silanClient, params, () => refreshSlices(["memories"])),
    [isReady, daemonError, refreshSlices],
  );

  return {
    loginSession, logoutSession, updateNoteBlocks, createSpaceNote, deleteSpaceNote,
    addDeliberation, createSpaceRecord, updateSpaceMountedFolders, archiveOrWakeSpace,
    createBotRecord, updateBotPolicy, toggleBotSpaceMount, archiveOrWakeBot,
    setMemoryStatus, updateMemoryEntry, deleteMemoryEntry, decideEffect,
    saveModelSettings, deleteConversation, shredCompartment, toggleCommitmentDone,
    resolveConflict, recordMemory,
  };
}
