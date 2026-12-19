import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  SilanApiError,
  silanClient,
  type BotDisclosurePolicy,
  type DaemonConnectionStatus,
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
  mapMemoryConflicts,
  mapPairedDevices,
  mapVaultKeys,
  mapWorkspaceThreads,
  mergeMapIfChanged,
  mergePinnedSpaces,
} from "@/hooks/daemonSlices";
import { mergeHydratedBots } from "@/hooks/storeDefaults";
import { useSilanStoreActions } from "@/hooks/useSilanStoreActions";
import {
  useCommitmentsQuery,
  useEffectsQuery,
  useMemoriesQuery,
  useModelSettingsQuery,
  useOnboardingProbeQuery,
  usePrefetchSpaceSnapshot,
  usePrivacyAuditQuery,
  useSecretsQuery,
  useSpaceSnapshot,
  useSpendQuery,
  useThreadsQuery,
  useWorkspaceBootstrap,
} from "@/hooks/useWorkspaceQueries";
import { queryKeys } from "@/lib/queryKeys";
import { applyDaemonEventToQueryClient } from "@/lib/wsQueryPatcher";
import { useStreamStore } from "@/stores/useStreamStore";
import {
  MAIN_BRAIN_BOT,
  type AuthSessionInfo,
  type BotRecord,
  type DaemonSyncState,
  type MemoryConflict,
  type SpaceDeliberation,
  type SpaceItem,
  type SpaceNote,
  type WhiteBoxMemory,
} from "@/types/domain";

export type UseSilanStoreOptions = {
  activeSpaceId?: string | null;
  loadMemories?: boolean;
  loadSettingsSlices?: boolean;
  onStaleSpaceCleared?: (staleSpaceId: string) => void;
};

function formatQueryError(err: unknown): string | undefined {
  if (!err) return undefined;
  if (err instanceof SilanApiError) return `HTTP ${err.status} (${err.code})`;
  return err instanceof Error ? err.message : "读取失败";
}

export function useSilanStore(opts?: UseSilanStoreOptions) {
  const queryClient = useQueryClient();
  const [authLocked, setAuthLocked] = useState(false);
  const [daemonStatus, setDaemonStatus] = useState<DaemonConnectionStatus>("offline");
  const [fallbackVersion, setFallbackVersion] = useState<string | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(null);
  const [pinnedSpaceIds, setPinnedSpaceIds] = useState<Record<string, boolean>>({});
  const [notesBySpace, setNotesBySpace] = useState<Record<string, SpaceNote[]>>({});
  const [delibsBySpace, setDelibsBySpace] = useState<Record<string, SpaceDeliberation[]>>({});
  const [spaceBotsBySpace, setSpaceBotsBySpace] = useState<Record<string, DaemonSpaceBot[]>>({});
  const [workstreamsBySpace, setWorkstreamsBySpace] = useState<Record<string, DaemonWorkstream[]>>({});
  const [botEpochTick, setBotEpochTick] = useState(0);

  const botPolicyLatestRef = useRef<Record<string, BotDisclosurePolicy>>({});
  const botPolicyChainRef = useRef<Record<string, Promise<unknown>>>({});
  const botWriteEpochRef = useRef<Record<string, { epoch: number; policy: BotDisclosurePolicy }>>({});
  const epochCounterRef = useRef(0);
  const bootstrapStartEpochRef = useRef(0);

  const bootstrapQuery = useWorkspaceBootstrap({
    activeSpaceId: opts?.activeSpaceId ?? null,
    includeArchived: true,
    includeFiles: false,
    enabled: !authLocked && typeof window !== "undefined" && typeof fetch !== "undefined",
    onStaleSpaceCleared: opts?.onStaleSpaceCleared,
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

  const targetSpaceId = opts?.activeSpaceId ?? activeSpaces[0]?.id ?? null;
  const activeSnapshotQuery = useSpaceSnapshot(targetSpaceId, { includeFiles: false, enabled: isReady && Boolean(targetSpaceId) });
  const prefetchSpaceSnapshot = usePrefetchSpaceSnapshot();

  const effectsQuery = useEffectsQuery(isReady);
  const commitmentsQuery = useCommitmentsQuery(isReady);
  const spendQuery = useSpendQuery(isReady);
  const modelSettingsQuery = useModelSettingsQuery(isReady);
  const secretsQuery = useSecretsQuery(isReady);
  const threadsQuery = useThreadsQuery(isReady);

  // Route-lazy slices: disabled on cold Home load so cold boot stays <= 3 HTTP requests
  const memoriesQuery = useMemoriesQuery({ enabled: isReady && Boolean(opts?.loadMemories) });
  const privacyAuditQuery = usePrivacyAuditQuery({ enabled: isReady && Boolean(opts?.loadSettingsSlices) });
  const onboardingProbeQuery = useOnboardingProbeQuery({ enabled: isReady && Boolean(opts?.loadSettingsSlices) });

  const applySpaceSnapshot = useCallback((snap: SpaceSnapshotResponse) => {
    const sid = snap.space.id;
    setNotesBySpace(mergeMapIfChanged({ [sid]: snap.notes.map(mapDaemonNote) }));
    setDelibsBySpace(mergeMapIfChanged({ [sid]: snap.deliberations.map(mapDaemonDeliberation) }));
    setSpaceBotsBySpace(mergeMapIfChanged({ [sid]: snap.spaceBots }));
    setWorkstreamsBySpace(mergeMapIfChanged({ [sid]: snap.workstreams }));
  }, []);

  useEffect(() => { if (bootstrap?.activeSpaceSnapshot) applySpaceSnapshot(bootstrap.activeSpaceSnapshot); }, [bootstrap?.activeSpaceSnapshot, applySpaceSnapshot]);
  useEffect(() => { if (activeSnapshotQuery.data) applySpaceSnapshot(activeSnapshotQuery.data); }, [activeSnapshotQuery.data, applySpaceSnapshot]);

  useEffect(() => {
    return queryClient.getQueryCache().subscribe((event) => {
      if (event.type !== "updated") return;
      const key = event.query.queryKey;
      if (key[0] === "spaceSnapshot" && typeof key[1] === "string" && key[1] !== "__none__") {
        const data = event.query.state.data as SpaceSnapshotResponse | undefined;
        if (data) applySpaceSnapshot(data);
      }
    });
  }, [queryClient, applySpaceSnapshot]);

  useEffect(() => {
    if (bootstrapQuery.dataUpdatedAt > 0) {
      setLastSyncedAt(bootstrapQuery.dataUpdatedAt);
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
    setPinnedSpaceIds({});
    setNotesBySpace({});
    setDelibsBySpace({});
    setSpaceBotsBySpace({});
    setWorkstreamsBySpace({});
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
        setLastSyncedAt(Date.now());
        applyDaemonEventToQueryClient(queryClient, ev, { onFullReset: () => silanClient.resetCursor() });
      },
      {
        onStatus: (s) => { if (!disposed) setDaemonStatus(s); },
        onAuthExpired: () => {
          if (disposed) return;
          clearAuthenticatedData();
          setAuthLocked(true);
          setDaemonStatus("offline");
        },
        onCursorRollback: () => { if (!disposed) void queryClient.invalidateQueries(); },
        onReconnect: () => { if (!disposed) void queryClient.invalidateQueries(); },
      },
    );
    return () => { disposed = true; unsubscribe(); };
  }, [isReady, queryClient, clearAuthenticatedData]);

  const bots = useMemo<BotRecord[]>(() => {
    void botEpochTick;
    if (!bootstrap) return [MAIN_BRAIN_BOT];
    const mountedByBot: Record<string, string[]> = Object.fromEntries(
      bootstrap.bots.map((b) => [b.id, b.mountedSpaceIds ?? []]),
    );
    const mapped = bootstrap.bots.map((db) => mapDaemonBot(db, mountedByBot));
    const full = [{ ...MAIN_BRAIN_BOT, activeSpaceIds: activeSpaces.map((s) => s.id) }, ...mapped];
    return mergeHydratedBots(full, botWriteEpochRef.current, bootstrapStartEpochRef.current, botPolicyChainRef.current);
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

  const commitments = useMemo(() => (commitmentsQuery.data ?? bootstrap?.commitments.items ?? []).map(mapDaemonCommitment), [commitmentsQuery.data, bootstrap]);
  const effects = useMemo(() => effectsQuery.data ?? bootstrap?.approvals.items ?? [], [effectsQuery.data, bootstrap]);
  const persistedThreads = useMemo(() => mapWorkspaceThreads(threadsQuery.data ?? bootstrap?.recentThreads ?? [], botsById), [threadsQuery.data, bootstrap, botsById]);
  const vaultKeys = useMemo(() => mapVaultKeys(secretsQuery.data ?? bootstrap?.vaultSummary.activeSecrets ?? [], spaceNames), [secretsQuery.data, bootstrap, spaceNames]);
  const privacyAudit = privacyAuditQuery.data ?? null;
  const pairedDevices = useMemo(() => mapPairedDevices(privacyAudit, spaceNames), [privacyAudit, spaceNames]);
  const spendSummary = spendQuery.data ?? bootstrap?.spend ?? privacyAudit?.spend ?? null;
  const providerOverview = onboardingProbeQuery.data ?? null;
  const modelSettings = modelSettingsQuery.data ?? bootstrap?.modelSettings ?? null;

  const sectionErrors = useMemo<DaemonSectionErrors>(() => {
    const errs: DaemonSectionErrors = {};
    const m = formatQueryError(memoriesQuery.error); if (m) errs.memories = m;
    const p = formatQueryError(privacyAuditQuery.error); if (p) errs.privacy = p;
    const pr = formatQueryError(onboardingProbeQuery.error); if (pr) errs.providers = pr;
    const sp = formatQueryError(spendQuery.error); if (sp) errs.spend = sp;
    const cm = formatQueryError(commitmentsQuery.error); if (cm) errs.commitments = cm;
    const ef = formatQueryError(effectsQuery.error); if (ef) errs.effects = ef;
    const ms = formatQueryError(modelSettingsQuery.error); if (ms) errs.modelSettings = ms;
    return errs;
  }, [memoriesQuery.error, privacyAuditQuery.error, onboardingProbeQuery.error, spendQuery.error, commitmentsQuery.error, effectsQuery.error, modelSettingsQuery.error]);

  const refreshFromDaemon = useCallback(async (): Promise<boolean> => {
    bootstrapStartEpochRef.current = epochCounterRef.current;
    setAuthLocked(false);
    await queryClient.invalidateQueries();
    try {
      await queryClient.refetchQueries({ queryKey: queryKeys.workspaceBootstrap, type: "active" });
      return queryClient.getQueryData(queryKeys.workspaceBootstrap) !== undefined;
    } catch { return false; }
  }, [queryClient]);

  const refreshSlices = useCallback(async (slices: RefreshSlice[], spaceIds?: string[]): Promise<boolean> => {
    const keys = mapSlicesToQueryKeys(slices, spaceIds);
    await Promise.all(keys.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
    if (spaceIds && spaceIds.length > 0 && slices.some((s) => s === "notes" || s === "deliberations" || s === "workstreams")) {
      await Promise.all(
        spaceIds.map((sid) =>
          queryClient
            .fetchQuery({ queryKey: queryKeys.spaceSnapshot(sid), queryFn: () => silanClient.getSpaceSnapshot(sid, { includeFiles: false }) })
            .then(applySpaceSnapshot)
            .catch(() => {}),
        ),
      );
    }
    return true;
  }, [queryClient, applySpaceSnapshot]);

  const ensureSpaceLoaded = useCallback(async (spaceId: string): Promise<void> => {
    if (!spaceId) return;
    try {
      const snap = await queryClient.fetchQuery({
        queryKey: queryKeys.spaceSnapshot(spaceId),
        queryFn: () => silanClient.getSpaceSnapshot(spaceId, { includeFiles: false, includeArchived: true }),
        staleTime: 30_000,
      });
      applySpaceSnapshot(snap);
    } catch { /* ignore unavailable space */ }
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

  const togglePinSpace = useCallback((spaceId: string) => {
    setPinnedSpaceIds((cur) => ({ ...cur, [spaceId]: cur[spaceId] === false }));
  }, []);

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
    daemonState, daemonError, daemonStatus, daemonVersion, authSession, lastSyncedAt,
    refreshFromDaemon, refreshSlices, ensureSpaceLoaded, prefetchSpaceSnapshot,
    spaces, activeSpaces, sidebarSpaces, pinnedSpaceIds,
    notesBySpace, delibsBySpace, spaceBotsBySpace, workstreamsBySpace,
    bots, memories, conflicts, commitments, effects, pendingEffectsCount,
    persistedThreads, activeCommitmentsCount, pendingNowCount,
    vaultKeys, pairedDevices, privacyAudit, spendSummary, providerOverview, modelSettings, sectionErrors,
    togglePinSpace, isPersonaAllowedInSpace,
    ...actions,
  };
}
