import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { silanClient } from "@/api/silanClient";
import type {
  BotDisclosurePolicy,
  DaemonConnectionStatus,
  DaemonEffectSummary,
  DaemonSpaceBot,
  DaemonWorkstream,
  LifecycleState,
  MemoryScope,
  PrivacyAuditResponse,
  ProviderProbeOverview,
  RuntimeModelSettings,
  RuntimeModelSettingsResponse,
  SpendSummaryResponse,
  UpdateMemoryPayload,
} from "@/api/silanTypes";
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
import {
  hydrateFromDaemon,
  submitLiveBotLifecycle,
  submitLiveSpaceLifecycle,
  type DaemonSectionErrors,
} from "@/hooks/daemonHydrate";
import {
  accumulateDaemonEvent,
  addSlicesToBatch,
  createEmptyBatch,
  type IncrementalRefreshBatch,
  type RefreshSlice,
} from "@/hooks/daemonIncremental";
import { mapDaemonDeliberation, mapDaemonNote } from "@/hooks/daemonMappers";
import {
  clearSectionErrorKeys,
  fetchIncrementalSlices,
  keepIfSame,
  mergeMapIfChanged,
  mergePinnedSpaces,
} from "@/hooks/daemonSlices";
import { applyPolicyToBot, buildFullDisclosurePolicy, mergeHydratedBots } from "@/hooks/storeDefaults";
import {
  MAIN_BRAIN_BOT,
  type ActionOutcome,
  type AuthSessionInfo,
  type BotRecord,
  type DaemonSyncState,
  type MemoryConflict,
  type NoteBlock,
  type PairedDeviceRecord,
  type SessionThreadSummary,
  type SpaceCommitment,
  type SpaceDeliberation,
  type SpaceItem,
  type SpaceNote,
  type VaultKeyRecord,
  type WhiteBoxMemory,
} from "@/types/domain";

export function useSilanStore() {
  const [daemonState, setDaemonState] = useState<DaemonSyncState>("connecting");
  const [daemonError, setDaemonError] = useState<string | null>(null);
  const [daemonStatus, setDaemonStatus] = useState<DaemonConnectionStatus>("offline");
  const [daemonVersion, setDaemonVersion] = useState<string | null>(null);
  const [authSession, setAuthSession] = useState<AuthSessionInfo | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(null);

  const [spaces, setSpaces] = useState<SpaceItem[]>([]);
  const [pinnedSpaceIds, setPinnedSpaceIds] = useState<Record<string, boolean>>({});
  const [notesBySpace, setNotesBySpace] = useState<Record<string, SpaceNote[]>>({});
  const [delibsBySpace, setDelibsBySpace] = useState<Record<string, SpaceDeliberation[]>>({});
  const [spaceBotsBySpace, setSpaceBotsBySpace] = useState<Record<string, DaemonSpaceBot[]>>({});
  const [workstreamsBySpace, setWorkstreamsBySpace] = useState<Record<string, DaemonWorkstream[]>>({});
  const [bots, setBots] = useState<BotRecord[]>([MAIN_BRAIN_BOT]);
  const [memories, setMemories] = useState<WhiteBoxMemory[]>([]);
  const [conflicts, setConflicts] = useState<MemoryConflict[]>([]);
  const [commitments, setCommitments] = useState<SpaceCommitment[]>([]);
  const [effects, setEffects] = useState<DaemonEffectSummary[]>([]);
  const [persistedThreads, setPersistedThreads] = useState<SessionThreadSummary[]>([]);
  const [vaultKeys, setVaultKeys] = useState<VaultKeyRecord[]>([]);
  const [pairedDevices, setPairedDevices] = useState<PairedDeviceRecord[]>([]);
  const [privacyAudit, setPrivacyAudit] = useState<PrivacyAuditResponse | null>(null);
  const [spendSummary, setSpendSummary] = useState<SpendSummaryResponse | null>(null);
  const [providerOverview, setProviderOverview] = useState<ProviderProbeOverview | null>(null);
  const [modelSettings, setModelSettings] = useState<RuntimeModelSettingsResponse | null>(null);
  const [sectionErrors, setSectionErrors] = useState<DaemonSectionErrors>({});

  const spacesRef = useRef(spaces); spacesRef.current = spaces;
  const botsRef = useRef(bots); botsRef.current = bots;
  const privacyAuditRef = useRef(privacyAudit); privacyAuditRef.current = privacyAudit;
  const loadedArchivedSpacesRef = useRef<Set<string>>(new Set());
  const inflightArchivedRef = useRef<Map<string, Promise<void>>>(new Map());
  const botPolicyLatestRef = useRef<Record<string, BotDisclosurePolicy>>({});
  const botPolicyChainRef = useRef<Record<string, Promise<unknown>>>({});
  const botWriteEpochRef = useRef<Record<string, { epoch: number; policy: BotDisclosurePolicy }>>({});
  const epochCounterRef = useRef(0); const refreshSeqRef = useRef(0); const refreshInFlightRef = useRef(0);

  const clearAuthenticatedData = useCallback(() => {
    setAuthSession(null); setSpaces([]); setPinnedSpaceIds({});
    setNotesBySpace({}); setDelibsBySpace({}); setSpaceBotsBySpace({}); setWorkstreamsBySpace({});
    loadedArchivedSpacesRef.current.clear(); inflightArchivedRef.current.clear();
    botWriteEpochRef.current = {}; botPolicyLatestRef.current = {}; botPolicyChainRef.current = {};
    botsRef.current = [MAIN_BRAIN_BOT]; setBots([MAIN_BRAIN_BOT]);
    setMemories([]); setConflicts([]); setCommitments([]); setEffects([]); setPersistedThreads([]);
    setVaultKeys([]); setPairedDevices([]); setPrivacyAudit(null); setSpendSummary(null);
    setProviderOverview(null); setModelSettings(null); setSectionErrors({});
    silanClient.resetCursor();
  }, []);

  const refreshFromDaemon = useCallback(async (): Promise<boolean> => {
    if (typeof window === "undefined" || typeof fetch === "undefined") return false;
    const mySeq = ++refreshSeqRef.current;
    const startEpoch = epochCounterRef.current;
    refreshInFlightRef.current += 1;
    try {
      const outcome = await hydrateFromDaemon(silanClient, MAIN_BRAIN_BOT, {
        loadedArchivedSpaceIds: loadedArchivedSpacesRef.current,
      });
      if (mySeq < refreshSeqRef.current) return outcome.state === "ready";
      if (outcome.state === "unauthenticated") {
        clearAuthenticatedData();
        setDaemonVersion(outcome.version);
        setDaemonState("unauthenticated");
        setDaemonError(null);
        setDaemonStatus("offline");
        return false;
      }
      if (outcome.state !== "ready") {
        setDaemonState(outcome.state);
        setDaemonError(outcome.error);
        setDaemonStatus(outcome.state === "offline" ? "offline" : "degraded");
        return false;
      }
      const snap = outcome.snapshot;
      const mergedBots = mergeHydratedBots(
        snap.bots,
        botWriteEpochRef.current,
        startEpoch,
        botPolicyChainRef.current,
      );
      botsRef.current = mergedBots;
      setDaemonState("ready");
      setDaemonError(null);
      setDaemonStatus((cur) => (cur === "offline" ? "connected" : cur));
      setDaemonVersion(snap.version);
      setAuthSession(snap.authSession);
      setLastSyncedAt(Date.now());
      // R2-B3: Retain already-loaded archived spaces still archived; prune deleted/woken ones.
      const stillArchived = new Set(
        snap.spaces.filter((s) => s.lifecycleState === "archived").map((s) => s.id),
      );
      for (const id of [...loadedArchivedSpacesRef.current]) {
        if (!stillArchived.has(id)) loadedArchivedSpacesRef.current.delete(id);
      }
      setSpaces(keepIfSame(snap.spaces)); setNotesBySpace(keepIfSame(snap.notesBySpace));
      setDelibsBySpace(keepIfSame(snap.delibsBySpace)); setSpaceBotsBySpace(keepIfSame(snap.spaceBotsBySpace));
      setWorkstreamsBySpace(keepIfSame(snap.workstreamsBySpace)); setBots(keepIfSame(mergedBots));
      setMemories(keepIfSame(snap.memories)); setConflicts(keepIfSame(snap.conflicts));
      setCommitments(keepIfSame(snap.commitments)); setEffects(keepIfSame(snap.effects));
      setPersistedThreads(keepIfSame(snap.persistedThreads)); setVaultKeys(keepIfSame(snap.vaultKeys));
      setPairedDevices(keepIfSame(snap.pairedDevices)); setPrivacyAudit(keepIfSame(snap.audit));
      setSpendSummary(keepIfSame(snap.spendSummary)); setProviderOverview(keepIfSame(snap.providerOverview));
      setModelSettings(keepIfSame(snap.modelSettings)); setSectionErrors(keepIfSame(snap.sectionErrors));
      setPinnedSpaceIds(mergePinnedSpaces(snap.spaces));
      return true;
    } finally {
      refreshInFlightRef.current = Math.max(0, refreshInFlightRef.current - 1);
    }
  }, [clearAuthenticatedData]);

  const refreshIncremental = useCallback(async (batch: IncrementalRefreshBatch): Promise<boolean> => {
    if (typeof window === "undefined" || typeof fetch === "undefined") return false;
    if (batch.slices.size === 0) return true;
    if (batch.slices.has("full")) return refreshFromDaemon();
    const mySeq = refreshSeqRef.current;
    try {
      const patch = await fetchIncrementalSlices(silanClient, batch, {
        spaces: spacesRef.current,
        bots: botsRef.current,
        privacyAudit: privacyAuditRef.current,
        loadedArchivedSpaceIds: loadedArchivedSpacesRef.current,
      });
      if (mySeq < refreshSeqRef.current) return true;
      setLastSyncedAt(Date.now());
      if (patch.memories) setMemories(keepIfSame(patch.memories));
      if (patch.conflicts) setConflicts(keepIfSame(patch.conflicts));
      if (patch.notesPatch) setNotesBySpace(mergeMapIfChanged(patch.notesPatch));
      if (patch.delibsPatch) setDelibsBySpace(mergeMapIfChanged(patch.delibsPatch));
      if (patch.workstreamsPatch) setWorkstreamsBySpace(mergeMapIfChanged(patch.workstreamsPatch));
      if (patch.commitments) setCommitments(keepIfSame(patch.commitments));
      if (patch.effects) setEffects(keepIfSame(patch.effects));
      if (patch.persistedThreads) setPersistedThreads(keepIfSame(patch.persistedThreads));
      if (patch.vaultKeys) setVaultKeys(keepIfSame(patch.vaultKeys));
      if (patch.pairedDevices) setPairedDevices(keepIfSame(patch.pairedDevices));
      if (patch.privacyAudit !== undefined) setPrivacyAudit(keepIfSame(patch.privacyAudit));
      if (patch.spendSummary !== undefined) setSpendSummary(keepIfSame(patch.spendSummary));
      if (patch.providerOverview !== undefined) setProviderOverview(keepIfSame(patch.providerOverview));
      if (patch.modelSettings !== undefined) setModelSettings(keepIfSame(patch.modelSettings));
      if (patch.clearedErrors.length > 0) setSectionErrors(clearSectionErrorKeys(patch.clearedErrors));
      return true;
    } catch {
      return false;
    }
  }, [refreshFromDaemon]);

  const refreshSlices = useCallback(
    (slices: RefreshSlice[], spaceIds?: string[]): Promise<boolean> => {
      const batch = createEmptyBatch();
      addSlicesToBatch(batch, slices, spaceIds, Boolean(spaceIds && spaceIds.length > 0));
      return refreshIncremental(batch);
    },
    [refreshIncremental],
  );

  /** B-4 / R2-B3: Generation-checked on-demand lazy load of notes & deliberations for an archived space. */
  const ensureSpaceLoaded = useCallback(async (spaceId: string): Promise<void> => {
    const sp = spacesRef.current.find((s) => s.id === spaceId);
    if (!sp || sp.lifecycleState !== "archived") return;
    if (loadedArchivedSpacesRef.current.has(spaceId)) return;
    const existing = inflightArchivedRef.current.get(spaceId);
    if (existing) return existing;
    const mySeq = refreshSeqRef.current;
    const task = (async () => {
      const [notesR, delibsR] = await Promise.all([
        silanClient.listNotes(spaceId).catch(() => null),
        silanClient.listDeliberations(spaceId).catch(() => null),
      ]);
      if (mySeq !== refreshSeqRef.current) return;
      const latest = spacesRef.current.find((s) => s.id === spaceId);
      if (!latest || latest.lifecycleState !== "archived") return;
      if (notesR) setNotesBySpace(mergeMapIfChanged({ [spaceId]: notesR.notes.map(mapDaemonNote) }));
      if (delibsR) setDelibsBySpace(mergeMapIfChanged({ [spaceId]: delibsR.deliberations.map(mapDaemonDeliberation) }));
      if (notesR && delibsR) loadedArchivedSpacesRef.current.add(spaceId);
    })().finally(() => {
      inflightArchivedRef.current.delete(spaceId);
    });
    inflightArchivedRef.current.set(spaceId, task);
    return task;
  }, []);

  useEffect(() => {
    void refreshFromDaemon();
  }, [refreshFromDaemon]);

  useEffect(() => {
    silanClient.setOnUnauthorized(() => {
      if (refreshInFlightRef.current > 0) return;
      void refreshFromDaemon();
    });
    return () => {
      silanClient.setOnUnauthorized(undefined);
    };
  }, [refreshFromDaemon]);

  useEffect(() => {
    if (typeof window === "undefined" || typeof fetch === "undefined") return;
    if (daemonState !== "ready") return;
    let disposed = false;
    let refreshTimer: number | null = null;
    let pendingBatch = createEmptyBatch();

    const unsubscribe = silanClient.subscribeEvents(
      (ev) => {
        accumulateDaemonEvent(pendingBatch, ev);
        if (pendingBatch.slices.size === 0) return;
        if (refreshTimer) window.clearTimeout(refreshTimer);
        refreshTimer = window.setTimeout(() => {
          if (disposed) return;
          const flush = pendingBatch;
          pendingBatch = createEmptyBatch();
          void refreshIncremental(flush);
        }, 260);
      },
      {
        onStatus: (s) => {
          if (!disposed) setDaemonStatus(s);
        },
        onAuthExpired: () => {
          if (!disposed && refreshInFlightRef.current === 0) void refreshFromDaemon();
        },
        onReconnect: () => {
          if (!disposed && refreshInFlightRef.current === 0) void refreshFromDaemon();
        },
      },
    );

    return () => {
      disposed = true;
      if (refreshTimer) window.clearTimeout(refreshTimer);
      unsubscribe();
    };
  }, [daemonState, refreshFromDaemon, refreshIncremental]);

  const activeSpaces = useMemo(() => spaces.filter((s) => s.lifecycleState !== "archived"), [spaces]);
  const sidebarSpaces = useMemo(
    () => activeSpaces.filter((s) => pinnedSpaceIds[s.id] !== false),
    [activeSpaces, pinnedSpaceIds],
  );
  const activeCommitmentsCount = useMemo(() => commitments.filter((c) => !c.done).length, [commitments]);
  const pendingEffectsCount = useMemo(
    () => effects.filter((e) => e.state === "Proposed" || e.state === "Prepared").length,
    [effects],
  );
  const flippedDelibsCount = useMemo(
    () => Object.values(delibsBySpace).reduce((acc, list) => acc + list.filter((d) => d.status === "flipped").length, 0),
    [delibsBySpace],
  );
  const pendingNowCount = useMemo(
    () => activeCommitmentsCount + conflicts.length + pendingEffectsCount + flippedDelibsCount,
    [activeCommitmentsCount, conflicts.length, pendingEffectsCount, flippedDelibsCount],
  );

  const requireReady = (): { ok: false; message: string } | null =>
    daemonState === "ready" ? null : { ok: false, message: daemonError ?? "本地宿主未就绪，操作已中止" };

  const loginSession = useCallback(
    (token: string) => runLoginSession(silanClient, token, refreshFromDaemon),
    [refreshFromDaemon],
  );

  const logoutSession = useCallback(async (): Promise<ActionOutcome> => {
    try {
      await silanClient.logoutSession();
    } catch {
      /* always wipe local state */
    }
    refreshSeqRef.current += 1;
    clearAuthenticatedData();
    setDaemonState("unauthenticated");
    setDaemonStatus("offline");
    return { ok: true, message: "已注销安全会话" };
  }, [clearAuthenticatedData]);

  const updateNoteBlocks = useCallback(
    async (
      spaceId: string,
      noteId: string,
      blocks: NoteBlock[],
      expectedBaseRevision?: number,
    ): Promise<ActionOutcome<{ revision: number }>> =>
      requireReady() ??
      runUpdateNoteBlocks(
        silanClient,
        spaceId,
        noteId,
        (notesBySpace[spaceId] ?? []).find((n) => n.id === noteId),
        blocks,
        expectedBaseRevision,
        () => refreshSlices(["notes"], [spaceId]),
      ),
    [daemonState, daemonError, notesBySpace, refreshSlices],
  );

  const createSpaceNote = useCallback(
    async (
      spaceId: string,
      title = "未命名动态笔记",
      initialBody = "在此记录你的核心想法或结论。",
    ): Promise<ActionOutcome<SpaceNote>> =>
      requireReady() ??
      runCreateSpaceNote(
        silanClient,
        spaceId,
        title,
        initialBody,
        (mapped) =>
          setNotesBySpace((cur) => ({
            ...cur,
            [spaceId]: [mapped, ...(cur[spaceId] ?? []).filter((n) => n.id !== mapped.id)],
          })),
        () => refreshSlices(["notes"], [spaceId]),
      ),
    [daemonState, daemonError, refreshSlices],
  );

  const deleteSpaceNote = useCallback(
    async (spaceId: string, noteId: string) =>
      requireReady() ??
      runDeleteSpaceNote(silanClient, spaceId, noteId, () => refreshSlices(["notes"], [spaceId])),
    [daemonState, daemonError, refreshSlices],
  );

  const addDeliberation = useCallback(
    async (spaceId: string, input: { chosen: string; rejected?: string; flipCondition: string }) =>
      requireReady() ??
      runAddDeliberation(silanClient, spaceId, input, () => refreshSlices(["deliberations"], [spaceId])),
    [daemonState, daemonError, refreshSlices],
  );

  const createSpaceRecord = useCallback(
    async (input: { name: string; description?: string; mountedFolder?: string }) =>
      requireReady() ?? runCreateSpace(silanClient, input, refreshFromDaemon),
    [daemonState, daemonError, refreshFromDaemon],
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
    [daemonState, daemonError, refreshFromDaemon],
  );

  const archiveOrWakeSpace = useCallback(
    async (spaceId: string, next: LifecycleState) =>
      requireReady() ?? submitLiveSpaceLifecycle(silanClient, spaceId, next, refreshFromDaemon),
    [daemonState, daemonError, refreshFromDaemon],
  );

  const createBotRecord = useCallback(
    async (input: { name: string; specialty: string; personaPrompt?: string }) =>
      requireReady() ?? runCreateBot(silanClient, input, refreshFromDaemon),
    [daemonState, daemonError, refreshFromDaemon],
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
          const updatedBots = botsRef.current.map((b) =>
            b.id === botId ? applyPolicyToBot(b, confirmed) : b,
          );
          botsRef.current = updatedBots;
          setBots(updatedBots);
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
    [daemonState, daemonError, refreshFromDaemon],
  );

  const toggleBotSpaceMount = useCallback(
    async (botId: string, spaceId: string, currentlyMounted: boolean) =>
      requireReady() ?? runToggleBotSpaceMount(silanClient, botId, spaceId, currentlyMounted, refreshFromDaemon),
    [daemonState, daemonError, refreshFromDaemon],
  );

  const archiveOrWakeBot = useCallback(
    async (botId: string, next: LifecycleState) =>
      requireReady() ??
      (botId === "bot-silan"
        ? { ok: false, message: "主脑不可归档" }
        : submitLiveBotLifecycle(silanClient, botId, next, refreshFromDaemon)),
    [daemonState, daemonError, refreshFromDaemon],
  );

  const togglePinSpace = useCallback((spaceId: string) => {
    setPinnedSpaceIds((cur) => ({ ...cur, [spaceId]: cur[spaceId] === false }));
  }, []);

  const setMemoryStatus = useCallback(
    async (id: string, next: "active" | "archived") =>
      requireReady() ?? runSetMemoryStatus(silanClient, id, next, () => refreshSlices(["memories"])),
    [daemonState, daemonError, refreshSlices],
  );
  const updateMemoryEntry = useCallback(
    async (id: string, patch: UpdateMemoryPayload) =>
      requireReady() ?? runUpdateMemoryEntry(silanClient, id, patch, () => refreshSlices(["memories"])),
    [daemonState, daemonError, refreshSlices],
  );
  const deleteMemoryEntry = useCallback(
    async (id: string) =>
      requireReady() ?? runDeleteMemoryEntry(silanClient, id, () => refreshSlices(["memories"])),
    [daemonState, daemonError, refreshSlices],
  );
  const decideEffect = useCallback(
    async (effectId: string, action: "authorize" | "cancel") =>
      requireReady() ?? runEffectDecision(silanClient, effectId, action, () => refreshSlices(["effects"])),
    [daemonState, daemonError, refreshSlices],
  );
  const saveModelSettings = useCallback(
    async (settings: RuntimeModelSettings) =>
      requireReady() ??
      runSaveModelSettings(silanClient, settings, () => refreshSlices(["modelSettings", "providers"])),
    [daemonState, daemonError, refreshSlices],
  );
  const deleteConversation = useCallback(
    async (thread: SessionThreadSummary) =>
      requireReady() ?? runDeleteConversation(silanClient, thread, () => refreshSlices(["threads"])),
    [daemonState, daemonError, refreshSlices],
  );
  const shredCompartment = useCallback(
    async (compartmentId: string) =>
      requireReady() ?? runShredCompartment(silanClient, compartmentId, refreshFromDaemon),
    [daemonState, daemonError, refreshFromDaemon],
  );
  const toggleCommitmentDone = useCallback(
    async (id: string) =>
      requireReady() ??
      runToggleCommitment(
        silanClient,
        commitments.find((c) => c.id === id),
        () => refreshSlices(["commitments"]),
      ),
    [commitments, daemonState, daemonError, refreshSlices],
  );
  const resolveConflict = useCallback(
    async (conflict: MemoryConflict, action: "adopt" | "ignore") =>
      requireReady() ?? runResolveConflict(silanClient, conflict, action, () => refreshSlices(["memories"])),
    [daemonState, daemonError, refreshSlices],
  );
  const recordMemory = useCallback(
    async (params: {
      scope: MemoryScope;
      scopeLabel: string;
      quote: string;
      spaceId?: string | null;
      botId?: string | null;
    }) => requireReady() ?? runRecordMemory(silanClient, params, () => refreshSlices(["memories"])),
    [daemonState, daemonError, refreshSlices],
  );

  const isPersonaAllowedInSpace = useCallback(
    (personaId: string, spaceId: string | null): boolean => {
      if (personaId === "silan" || personaId === "bot-silan") return true;
      const bot = bots.find((b) => b.id === personaId || b.personaId === personaId);
      if (!bot || bot.lifecycleState === "archived") return false;
      return bot.isMainBrain || !spaceId || bot.activeSpaceIds.includes(spaceId);
    },
    [bots],
  );

  return {
    daemonState, daemonError, daemonStatus, daemonVersion, authSession, lastSyncedAt,
    refreshFromDaemon, refreshSlices, ensureSpaceLoaded, loginSession, logoutSession,
    spaces, activeSpaces, sidebarSpaces, pinnedSpaceIds,
    notesBySpace, delibsBySpace, spaceBotsBySpace, workstreamsBySpace,
    bots, memories, conflicts, commitments, effects, pendingEffectsCount,
    persistedThreads, activeCommitmentsCount, pendingNowCount,
    vaultKeys, pairedDevices, privacyAudit, spendSummary, providerOverview, modelSettings, sectionErrors,
    updateNoteBlocks, createSpaceNote, deleteSpaceNote, addDeliberation,
    createSpaceRecord, updateSpaceMountedFolders, archiveOrWakeSpace, togglePinSpace,
    createBotRecord, updateBotPolicy, toggleBotSpaceMount, archiveOrWakeBot,
    setMemoryStatus, updateMemoryEntry, deleteMemoryEntry, decideEffect,
    saveModelSettings, deleteConversation, shredCompartment, toggleCommitmentDone,
    resolveConflict, recordMemory, isPersonaAllowedInSpace,
  };
}
