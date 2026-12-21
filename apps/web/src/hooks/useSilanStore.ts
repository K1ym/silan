import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  SilanApiError,
  silanClient,
  type BotDisclosurePolicy,
  type DaemonConnectionStatus,
  type DaemonNote,
  type DaemonSpaceBot,
  type DaemonWorkstream,
  type SpaceSnapshotResponse,
} from "@/api/silanClient";
import type { DaemonSectionErrors } from "@/hooks/daemonHydrate";
import { mapSlicesToQueryKeys, type RefreshSlice } from "@/hooks/daemonIncremental";
import {
  mapDaemonBot,
  mapDaemonCommitment,
  mapDaemonDeliberation,
  mapDaemonMemory,
  mapDaemonNote,
  mapDaemonSpace,
} from "@/hooks/daemonMappers";
import {
  buildDaemonSectionErrors,
  mapMemoryConflicts,
  mapPairedDevices,
  mapVaultKeys,
  mapWorkspaceThreads,
  mergeMapIfChanged,
  mergePinnedSpaces,
  mergeWorkspaceCommitments,
  mergeWorkspaceEffects,
  pruneMapByKeys,
  selectSpacesToWarm,
} from "@/hooks/daemonSlices";
import { mergeHydratedBots } from "@/hooks/storeDefaults";
import type { AutoRuleReceiptEvent } from "@/components/AutoRuleReceiptToast";
import { extractAutoRuleReceipt } from "@/hooks/threadStreamHelpers";
import { useSilanStoreActions } from "@/hooks/useSilanStoreActions";
import {
  refetchLoadedSpaceSnapshots,
  refreshWorkspaceBootstrap,
  SNAPSHOT_STALE_MS,
  useCommitmentsQuery,
  useEffectsQuery,
  useMemoriesQuery,
  useModelSettingsQuery,
  useOnboardingProbeQuery,
  usePrefetchSpaceSnapshot,
  usePrivacyAuditQuery,
  useSpaceSnapshot,
  useSpendQuery,
  useWorkspaceBootstrap,
} from "@/hooks/useWorkspaceQueries";
import { queryKeys } from "@/lib/queryKeys";
import { applyDaemonEventToQueryClient } from "@/lib/wsQueryPatcher";
import { useStreamStore } from "@/stores/useStreamStore";
import {
  MAIN_BRAIN_BOT,
  type ActiveAppView,
  type AuthSessionInfo,
  type BotRecord,
  type DaemonSyncState,
  type ExecutorFailoverEvent,
  type MemoryConflict,
  type SpaceDeliberation,
  type SpaceItem,
  type SpaceNote,
  type WhiteBoxMemory,
} from "@/types/domain";

export type UseSilanStoreOptions = {
  activeSpaceId?: string | null;
  activeView?: ActiveAppView;
  commandOpen?: boolean;
  uiWorkbenchOpen?: boolean;
  activeBotId?: string | null;
  loadMemories?: boolean;
  loadSettingsSlices?: boolean;
  onStaleSpaceCleared?: (staleSpaceId: string) => void;
};

export function useSilanStore(opts?: UseSilanStoreOptions) {
  const queryClient = useQueryClient();
  const [authLocked, setAuthLocked] = useState(false);
  const [daemonStatus, setDaemonStatus] = useState<DaemonConnectionStatus>("offline");
  const [fallbackVersion, setFallbackVersion] = useState<string | null>(null);
  const [pinnedSpaceIds, setPinnedSpaceIds] = useState<Record<string, boolean>>({});
  const [notesBySpace, setNotesBySpace] = useState<Record<string, SpaceNote[]>>({});
  const [delibsBySpace, setDelibsBySpace] = useState<Record<string, SpaceDeliberation[]>>({});
  const [spaceBotsBySpace, setSpaceBotsBySpace] = useState<Record<string, DaemonSpaceBot[]>>({});
  const [workstreamsBySpace, setWorkstreamsBySpace] = useState<Record<string, DaemonWorkstream[]>>({});
  const [autoRuleReceipt, setAutoRuleReceipt] = useState<AutoRuleReceiptEvent | null>(null);
  const [executorFailover, setExecutorFailover] = useState<ExecutorFailoverEvent | null>(null);
  const [botEpochTick, setBotEpochTick] = useState(0);

  const botPolicyLatestRef = useRef<Record<string, BotDisclosurePolicy>>({});
  const botPolicyChainRef = useRef<Record<string, Promise<unknown>>>({});
  const botWriteEpochRef = useRef<Record<string, { epoch: number; policy: BotDisclosurePolicy }>>({});
  const epochCounterRef = useRef(0);
  const committedBootstrapStartEpochRef = useRef(0);
  const loadedSpaceIdsRef = useRef<Set<string>>(new Set());
  const lastSnapshotUpdatedAtRef = useRef<Map<string, number>>(new Map());
  const validSpaceIdsRef = useRef<Set<string> | null>(null);
  const activeSpaceIdRef = useRef<string | null>(opts?.activeSpaceId ?? null);
  activeSpaceIdRef.current = opts?.activeSpaceId ?? null;
  const onStaleSpaceClearedRef = useRef(opts?.onStaleSpaceCleared);
  onStaleSpaceClearedRef.current = opts?.onStaleSpaceCleared;

  const onBootstrapFetchStart = useCallback(() => epochCounterRef.current, []);
  const onBootstrapFetchSuccess = useCallback((fetchStartEpoch: number) => {
    if (fetchStartEpoch > committedBootstrapStartEpochRef.current) {
      committedBootstrapStartEpochRef.current = fetchStartEpoch;
      setBotEpochTick((n) => n + 1);
    }
  }, []);

  const bootstrapQuery = useWorkspaceBootstrap({
    activeSpaceId: opts?.activeSpaceId ?? null,
    includeArchived: true,
    includeFiles: false,
    enabled: !authLocked && typeof window !== "undefined" && typeof fetch !== "undefined",
    onStaleSpaceCleared: opts?.onStaleSpaceCleared,
    onFetchStart: onBootstrapFetchStart,
    onFetchSuccess: onBootstrapFetchSuccess,
  });

  const isAuthErr =
    bootstrapQuery.isError &&
    bootstrapQuery.error instanceof SilanApiError &&
    (bootstrapQuery.error.status === 401 || bootstrapQuery.error.status === 403);

  const daemonState: DaemonSyncState = authLocked || isAuthErr
    ? "unauthenticated"
    : bootstrapQuery.data
      ? "ready"
      : bootstrapQuery.isError
        ? bootstrapQuery.error instanceof SilanApiError
          ? "error"
          : "offline"
        : "connecting";

  const daemonError: string | null =
    daemonState === "error" || daemonState === "offline"
      ? bootstrapQuery.error instanceof Error
        ? bootstrapQuery.error.message
        : "无法连接到本地 Silan 宿主"
      : null;

  const isReady = daemonState === "ready";
  const bootstrap = bootstrapQuery.data ?? null;
  const daemonVersion = bootstrap?.health.version ?? fallbackVersion;
  const authSession: AuthSessionInfo | null = bootstrap
    ? { principal: bootstrap.session.principal, isHuman: bootstrap.session.isHuman, spaceId: bootstrap.session.spaceId }
    : null;

  useEffect(() => {
    if (daemonState !== "unauthenticated" || fallbackVersion) return;
    void silanClient.health().then((h) => { if (h?.version) setFallbackVersion(h.version); }).catch(() => {});
  }, [daemonState, fallbackVersion]);

  const spaces = useMemo<SpaceItem[]>(() => (bootstrap ? bootstrap.spaces.map(mapDaemonSpace) : []), [bootstrap]);
  const activeSpaces = useMemo(() => spaces.filter((s) => s.lifecycleState !== "archived"), [spaces]);
  const spaceNames = useMemo<Record<string, string>>(() => Object.fromEntries(spaces.map((s) => [s.id, s.name])), [spaces]);

  useEffect(() => {
    if (spaces.length > 0) setPinnedSpaceIds(mergePinnedSpaces(spaces));
  }, [spaces]);

  const requestedSpaceId = opts?.activeSpaceId ?? null;
  const validRequestedSpaceId =
    requestedSpaceId && (!isReady || spaces.some((s) => s.id === requestedSpaceId))
      ? requestedSpaceId
      : null;
  const targetSpaceId = validRequestedSpaceId ?? activeSpaces[0]?.id ?? null;
  const targetSpaceIdRef = useRef<string | null>(targetSpaceId);
  targetSpaceIdRef.current = targetSpaceId;

  const activeSnapshotQuery = useSpaceSnapshot(targetSpaceId, {
    includeFiles: false,
    includeArchived: true,
    enabled: isReady && Boolean(targetSpaceId),
  });
  const rawPrefetchSpaceSnapshot = usePrefetchSpaceSnapshot();
  const prefetchSpaceSnapshot = useCallback(
    (spaceId: string) => rawPrefetchSpaceSnapshot(spaceId, { includeFiles: false }),
    [rawPrefetchSpaceSnapshot],
  );

  // Route-lazy slices: cold Home stays <= 3 HTTP requests; partial bootstrap arrays stay fallback-only
  const loadCommitments =
    isReady && (opts?.activeView === "now" || opts?.activeView === "space" || Boolean(opts?.commandOpen));
  const loadEffects = isReady && (opts?.activeView === "now" || Boolean(opts?.uiWorkbenchOpen));
  const effectsQuery = useEffectsQuery(loadEffects);
  const commitmentsQuery = useCommitmentsQuery(loadCommitments);
  const spendQuery = useSpendQuery(isReady);
  const modelSettingsQuery = useModelSettingsQuery(isReady);

  const memoriesQuery = useMemoriesQuery({ enabled: isReady && Boolean(opts?.loadMemories) });
  const privacyAuditQuery = usePrivacyAuditQuery({ enabled: isReady && Boolean(opts?.loadSettingsSlices) });
  const onboardingProbeQuery = useOnboardingProbeQuery({ enabled: isReady && Boolean(opts?.loadSettingsSlices) });

  const applySpaceSnapshot = useCallback((snap: SpaceSnapshotResponse) => {
    const sid = snap.space.id;
    if (validSpaceIdsRef.current && !validSpaceIdsRef.current.has(sid)) return;
    loadedSpaceIdsRef.current.add(sid);
    setNotesBySpace(mergeMapIfChanged({ [sid]: snap.notes.map(mapDaemonNote) }));
    setDelibsBySpace(mergeMapIfChanged({ [sid]: snap.deliberations.map(mapDaemonDeliberation) }));
    setSpaceBotsBySpace(mergeMapIfChanged({ [sid]: snap.spaceBots }));
    setWorkstreamsBySpace(mergeMapIfChanged({ [sid]: snap.workstreams }));
  }, []);

  const ensureSpaceLoaded = useCallback(async (spaceId: string): Promise<void> => {
    if (!spaceId) return;
    loadedSpaceIdsRef.current.add(spaceId);
    try {
      const snap = await queryClient.fetchQuery({
        queryKey: queryKeys.spaceSnapshot(spaceId),
        queryFn: () => silanClient.getSpaceSnapshot(spaceId, { includeFiles: false, includeArchived: true }),
        staleTime: SNAPSHOT_STALE_MS,
      });
      applySpaceSnapshot(snap);
    } catch { /* ignore unavailable space */ }
  }, [queryClient, applySpaceSnapshot]);

  useEffect(() => {
    if (!bootstrap) return;
    const validIds = new Set(bootstrap.spaces.map((s) => s.id));
    validSpaceIdsRef.current = validIds;
    setNotesBySpace(pruneMapByKeys(validIds));
    setDelibsBySpace(pruneMapByKeys(validIds));
    setSpaceBotsBySpace(pruneMapByKeys(validIds));
    setWorkstreamsBySpace(pruneMapByKeys(validIds));
    setPinnedSpaceIds(pruneMapByKeys(validIds));
    for (const sid of Array.from(loadedSpaceIdsRef.current)) {
      if (!validIds.has(sid)) {
        loadedSpaceIdsRef.current.delete(sid);
        lastSnapshotUpdatedAtRef.current.delete(sid);
        queryClient.removeQueries({ queryKey: queryKeys.spaceSnapshot(sid), exact: true });
      }
    }
    for (const q of queryClient.getQueryCache().findAll({ queryKey: queryKeys.allSpaceSnapshots })) {
      const sid = q.queryKey[1];
      if (typeof sid === "string" && sid !== "__none__" && !validIds.has(sid)) {
        queryClient.removeQueries({ queryKey: queryKeys.spaceSnapshot(sid), exact: true });
      }
    }
    if (bootstrap.activeSpaceSnapshot) applySpaceSnapshot(bootstrap.activeSpaceSnapshot);
  }, [bootstrap, queryClient, applySpaceSnapshot]);

  useEffect(() => { if (activeSnapshotQuery.data) applySpaceSnapshot(activeSnapshotQuery.data); }, [activeSnapshotQuery.data, applySpaceSnapshot]);

  useEffect(() => {
    if (!isReady || !bootstrap) return;
    const toWarm = selectSpacesToWarm({
      spaces: bootstrap.spaces,
      bots: bootstrap.bots,
      activeView: opts?.activeView,
      commandOpen: opts?.commandOpen,
      activeBotId: opts?.activeBotId,
      alreadyLoaded: loadedSpaceIdsRef.current,
    });
    for (const sid of toWarm) void ensureSpaceLoaded(sid);
  }, [isReady, bootstrap, opts?.activeView, opts?.commandOpen, opts?.activeBotId, ensureSpaceLoaded]);

  useEffect(() => {
    return queryClient.getQueryCache().subscribe((event) => {
      if (event.type !== "updated") return;
      const key = event.query.queryKey;
      if (key[0] === "spaceSnapshot" && typeof key[1] === "string" && key[1] !== "__none__") {
        const updatedAt = event.query.state.dataUpdatedAt;
        if (updatedAt <= 0 || lastSnapshotUpdatedAtRef.current.get(key[1]) === updatedAt) return;
        const data = event.query.state.data as SpaceSnapshotResponse | undefined;
        if (data) {
          lastSnapshotUpdatedAtRef.current.set(key[1], updatedAt);
          applySpaceSnapshot(data);
        }
      }
    });
  }, [queryClient, applySpaceSnapshot]);

  useEffect(() => {
    if (bootstrapQuery.dataUpdatedAt > 0) {
      setDaemonStatus((cur) => (cur === "offline" ? "connected" : cur));
    }
  }, [bootstrapQuery.dataUpdatedAt]);

  const clearAuthenticatedData = useCallback(() => {
    queryClient.clear();
    useStreamStore.getState().resetAll();
    silanClient.resetCursor();
    botWriteEpochRef.current = {};
    botPolicyLatestRef.current = {};
    botPolicyChainRef.current = {};
    epochCounterRef.current = 0;
    committedBootstrapStartEpochRef.current = 0;
    loadedSpaceIdsRef.current.clear();
    lastSnapshotUpdatedAtRef.current.clear();
    validSpaceIdsRef.current = null;
    setPinnedSpaceIds({});
    setNotesBySpace({});
    setDelibsBySpace({});
    setSpaceBotsBySpace({});
    setWorkstreamsBySpace({});
    setAutoRuleReceipt(null);
    setExecutorFailover(null);
  }, [queryClient]);

  useEffect(() => {
    silanClient.setOnUnauthorized(() => {
      clearAuthenticatedData();
      setAuthLocked(true);
      setDaemonStatus("offline");
    });
    return () => silanClient.setOnUnauthorized(undefined);
  }, [clearAuthenticatedData]);

  useEffect(() => {
    if (typeof window === "undefined" || typeof fetch === "undefined" || !isReady) return;
    let disposed = false;
    const unsubscribe = silanClient.subscribeEvents(
      (ev) => {
        if (disposed) return;
        const receipt = extractAutoRuleReceipt(ev);
        if (receipt) setAutoRuleReceipt(receipt);
        if (ev.type === "executor.failover") {
          const p = ev.payload ?? {};
          setExecutorFailover({
            id: `${ev.cursor}-${ev.timestampMs}`,
            spaceId: ev.spaceId ?? null,
            fromHarness: typeof p.fromHarness === "string" ? p.fromHarness : (typeof p.from === "string" ? p.from : "codex"),
            toHarness: typeof p.toHarness === "string" ? p.toHarness : (typeof p.to === "string" ? p.to : "claude"),
            reason: typeof p.reason === "string" && p.reason ? p.reason : "额度或限流触发自动接续",
            tsMs: ev.timestampMs || Date.now(),
          });
        }
        const invPlan = applyDaemonEventToQueryClient(queryClient, ev, { onFullReset: () => silanClient.resetCursor() });
        const spaceIdsToRefetch: string[] = [];
        if (invPlan.fullReset) {
          spaceIdsToRefetch.push(...loadedSpaceIdsRef.current);
        } else {
          for (const k of invPlan.keys) {
            if (k[0] !== queryKeys.allSpaceSnapshots[0]) continue;
            if (typeof k[1] === "string") {
              if (loadedSpaceIdsRef.current.has(k[1])) spaceIdsToRefetch.push(k[1]);
            } else {
              spaceIdsToRefetch.push(...loadedSpaceIdsRef.current);
            }
          }
        }
        if (spaceIdsToRefetch.length > 0) {
          void refetchLoadedSpaceSnapshots({
            queryClient,
            spaceIds: spaceIdsToRefetch,
            validSpaceIds: validSpaceIdsRef.current,
            skipSpaceId: targetSpaceIdRef.current,
            onSnapshot: applySpaceSnapshot,
          });
        }
      },
      {
        onStatus: (s) => { if (!disposed) setDaemonStatus(s); },
        onAuthExpired: () => {
          if (disposed) return;
          clearAuthenticatedData();
          setAuthLocked(true);
          setDaemonStatus("offline");
        },
        onCursorRollback: () => {
          if (disposed) return;
          void queryClient.invalidateQueries();
          void refetchLoadedSpaceSnapshots({
            queryClient,
            spaceIds: loadedSpaceIdsRef.current,
            validSpaceIds: validSpaceIdsRef.current,
            skipSpaceId: targetSpaceIdRef.current,
            onSnapshot: applySpaceSnapshot,
          });
        },
      },
    );
    return () => { disposed = true; unsubscribe(); };
  }, [isReady, queryClient, clearAuthenticatedData, applySpaceSnapshot]);

  const bots = useMemo<BotRecord[]>(() => {
    void botEpochTick;
    if (!bootstrap) return [MAIN_BRAIN_BOT];
    const mountedByBot: Record<string, string[]> = Object.fromEntries(
      bootstrap.bots.map((b) => [b.id, b.mountedSpaceIds ?? []]),
    );
    const mapped = bootstrap.bots.map((db) => mapDaemonBot(db, mountedByBot));
    const full = [{ ...MAIN_BRAIN_BOT, activeSpaceIds: activeSpaces.map((s) => s.id) }, ...mapped];
    return mergeHydratedBots(full, botWriteEpochRef.current, committedBootstrapStartEpochRef.current, botPolicyChainRef.current);
  }, [bootstrap, activeSpaces, botEpochTick]);

  const botsRef = useRef(bots);
  botsRef.current = bots;

  const botNames = useMemo<Record<string, string>>(() => Object.fromEntries(bots.map((b) => [b.id, b.name])), [bots]);
  const botsById = useMemo(() => new Map(bots.map((b) => [b.id, b])), [bots]);

  const { memories, conflicts } = useMemo(() => {
    const memMap = new Map<string, WhiteBoxMemory>();
    const rawEntries = memoriesQuery.data?.entries ?? activeSnapshotQuery.data?.memories.entries ?? [];
    for (const entry of rawEntries) memMap.set(entry.id, mapDaemonMemory(entry, spaceNames, botNames));
    const rawConflicts = memoriesQuery.data?.conflicts ?? bootstrap?.notifications.pendingConflicts ?? [];
    return {
      memories: [...memMap.values()],
      conflicts: mapMemoryConflicts(rawConflicts, memMap, spaceNames) as MemoryConflict[],
    };
  }, [memoriesQuery.data, activeSnapshotQuery.data, bootstrap, spaceNames, botNames]);

  const commitments = useMemo(
    () =>
      mergeWorkspaceCommitments(
        commitmentsQuery.data,
        bootstrap?.commitments.items,
        activeSnapshotQuery.data?.commitments ?? bootstrap?.activeSpaceSnapshot?.commitments,
        {
          fullUpdatedAt: commitmentsQuery.dataUpdatedAt,
          snapshotUpdatedAt: activeSnapshotQuery.dataUpdatedAt,
        },
      ).map(mapDaemonCommitment),
    [commitmentsQuery.data, commitmentsQuery.dataUpdatedAt, bootstrap, activeSnapshotQuery.data, activeSnapshotQuery.dataUpdatedAt],
  );
  const effects = useMemo(
    () =>
      mergeWorkspaceEffects(effectsQuery.data, bootstrap?.approvals.items, {
        fullUpdatedAt: effectsQuery.dataUpdatedAt,
        bootstrapUpdatedAt: bootstrapQuery.dataUpdatedAt,
        effectsEnabled: loadEffects,
      }),
    [effectsQuery.data, effectsQuery.dataUpdatedAt, bootstrap, bootstrapQuery.dataUpdatedAt, loadEffects],
  );
  const persistedThreads = useMemo(() => mapWorkspaceThreads(bootstrap?.recentThreads ?? [], botsById), [bootstrap, botsById]);
  const vaultKeys = useMemo(() => mapVaultKeys(bootstrap?.vaultSummary.activeSecrets ?? [], spaceNames), [bootstrap, spaceNames]);
  const privacyAudit = privacyAuditQuery.data ?? null;
  const pairedDevices = useMemo(() => mapPairedDevices(privacyAudit, spaceNames), [privacyAudit, spaceNames]);
  const spendSummary = spendQuery.data ?? bootstrap?.spend ?? privacyAudit?.spend ?? null;
  const providerOverview = onboardingProbeQuery.data ?? null;
  const modelSettings = modelSettingsQuery.data ?? bootstrap?.modelSettings ?? null;

  const sectionErrors = useMemo<DaemonSectionErrors>(
    () =>
      buildDaemonSectionErrors({
        memories: memoriesQuery.error,
        privacy: privacyAuditQuery.error,
        providers: onboardingProbeQuery.error,
        spend: spendQuery.error,
        commitments: commitmentsQuery.error,
        effects: effectsQuery.error,
        modelSettings: modelSettingsQuery.error,
      }),
    [memoriesQuery.error, privacyAuditQuery.error, onboardingProbeQuery.error, spendQuery.error, commitmentsQuery.error, effectsQuery.error, modelSettingsQuery.error],
  );

  const refreshFromDaemon = useCallback(async (): Promise<boolean> => {
    setAuthLocked(false);
    try {
      const data = await refreshWorkspaceBootstrap({
        queryClient,
        activeSpaceId: activeSpaceIdRef.current,
        includeArchived: true,
        includeFiles: false,
        onStaleSpaceCleared: (sid) => onStaleSpaceClearedRef.current?.(sid),
        onFetchStart: onBootstrapFetchStart,
        onFetchSuccess: onBootstrapFetchSuccess,
      });
      const validIds = new Set(data.spaces.map((s) => s.id));
      validSpaceIdsRef.current = validIds;
      const seededSpaceId = data.activeSpaceSnapshot?.space.id ?? null;
      await queryClient.invalidateQueries({
        predicate: (q) => {
          const [k0, k1] = q.queryKey;
          if (k0 === queryKeys.workspaceBootstrap[0] && k1 === queryKeys.workspaceBootstrap[1]) return false;
          if (k0 === queryKeys.spend[0] || k0 === queryKeys.modelSettings[0]) return false;
          if (seededSpaceId && k0 === queryKeys.allSpaceSnapshots[0] && k1 === seededSpaceId) return false;
          return true;
        },
      });
      await refetchLoadedSpaceSnapshots({
        queryClient,
        spaceIds: loadedSpaceIdsRef.current,
        validSpaceIds: validIds,
        skipSpaceId: seededSpaceId ?? targetSpaceIdRef.current,
        onSnapshot: applySpaceSnapshot,
      });
      return true;
    } catch { return false; }
  }, [queryClient, onBootstrapFetchStart, onBootstrapFetchSuccess, applySpaceSnapshot]);

  const refreshSlices = useCallback(async (slices: RefreshSlice[], spaceIds?: string[]): Promise<boolean> => {
    const keys = mapSlicesToQueryKeys(slices, spaceIds);
    await Promise.all(keys.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
    if (slices.some((s) => s === "notes" || s === "deliberations" || s === "workstreams")) {
      const targets = spaceIds && spaceIds.length > 0 ? spaceIds : Array.from(loadedSpaceIdsRef.current);
      await refetchLoadedSpaceSnapshots({
        queryClient,
        spaceIds: targets,
        validSpaceIds: validSpaceIdsRef.current,
        onSnapshot: applySpaceSnapshot,
      });
    }
    return true;
  }, [queryClient, applySpaceSnapshot]);

  const sidebarSpaces = useMemo(() => activeSpaces.filter((s) => pinnedSpaceIds[s.id] !== false), [activeSpaces, pinnedSpaceIds]);
  const activeCommitmentsCount = useMemo(() => commitments.filter((c) => !c.done).length, [commitments]);
  const pendingEffectsCount = useMemo(() => effects.filter((e) => e.state === "Proposed" || e.state === "Prepared").length, [effects]);
  const flippedDelibsCount = useMemo(
    () => Object.values(delibsBySpace).reduce((acc, list) => acc + list.filter((d) => d.status === "flipped").length, 0),
    [delibsBySpace],
  );
  const pendingNowCount = useMemo(
    () => activeCommitmentsCount + conflicts.length + pendingEffectsCount + flippedDelibsCount,
    [activeCommitmentsCount, conflicts.length, pendingEffectsCount, flippedDelibsCount],
  );

  const upsertDaemonNote = useCallback(
    (spaceId: string, note: DaemonNote) => {
      const mapped = mapDaemonNote(note);
      setNotesBySpace((cur) => ({
        ...cur,
        [spaceId]: [mapped, ...(cur[spaceId] ?? []).filter((n) => n.id !== mapped.id)],
      }));
    },
    [],
  );

  const togglePinSpace = useCallback((spaceId: string) => {
    setPinnedSpaceIds((cur) => ({ ...cur, [spaceId]: cur[spaceId] === false }));
  }, []);

  const dismissAutoRuleReceipt = useCallback(() => setAutoRuleReceipt(null), []);
  const dismissExecutorFailover = useCallback(() => setExecutorFailover(null), []);
  const bumpBotEpochTick = useCallback(() => setBotEpochTick((n) => n + 1), []);
  const setDaemonOffline = useCallback(() => setDaemonStatus("offline"), []);

  const actions = useSilanStoreActions({
    isReady, daemonError, notesBySpace, setNotesBySpace, commitments, botsRef,
    botPolicyLatestRef, botPolicyChainRef, botWriteEpochRef, epochCounterRef,
    bumpBotEpochTick, refreshFromDaemon, refreshSlices,
    clearAuthenticatedData, setAuthLocked, setDaemonOffline,
  });

  const isPersonaAllowedInSpace = useCallback((personaId: string, spaceId: string | null): boolean => {
    if (personaId === "silan" || personaId === "bot-silan") return true;
    const bot = bots.find((b) => b.id === personaId || b.personaId === personaId);
    if (!bot || bot.lifecycleState === "archived") return false;
    return bot.isMainBrain || !spaceId || bot.activeSpaceIds.includes(spaceId);
  }, [bots]);

  return {
    daemonState, daemonError, daemonStatus, daemonVersion, authSession,
    refreshFromDaemon, refreshSlices, ensureSpaceLoaded, prefetchSpaceSnapshot,
    spaces, activeSpaces, sidebarSpaces, pinnedSpaceIds,
    notesBySpace, delibsBySpace, spaceBotsBySpace, workstreamsBySpace,
    bots, memories, conflicts, commitments, effects, pendingEffectsCount,
    persistedThreads, activeCommitmentsCount, pendingNowCount,
    vaultKeys, pairedDevices, privacyAudit, spendSummary, providerOverview, modelSettings, sectionErrors,
    autoRuleReceipt, dismissAutoRuleReceipt,
    executorFailover, dismissExecutorFailover,
    togglePinSpace, upsertDaemonNote, isPersonaAllowedInSpace,
    ...actions,
  };
}
