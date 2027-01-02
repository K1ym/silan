import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import type { Space, WorkspaceConversationSummary } from "@silan/contracts";
import type { SilanDockReceipt, SilanDockTurn, SilanLiveStatus } from "@silan/ui";
import {
  cleanConversationPreviewTitle,
  fiberDetailToApproval,
  loadConversationTitleOverrides,
  mergeUnifiedConversationSummaries,
  persistedTurnsToDockTurns,
  resolvePersistedAnchorTurnId,
  saveConversationTitleOverrides,
  type SilanDockApprovalDetail,
} from "../lib/dock-context.ts";
import { silanApi } from "../transport/api.ts";

export interface UseSilanConversationStoreOptions {
  readonly primarySpaceKey: string | null;
  readonly authReady: boolean;
  readonly spaces: readonly Space[];
  readonly fallbackSpaceIdRef: MutableRefObject<string | null>;
  readonly contextSpaceIdRef: MutableRefObject<string | null>;
  readonly spaceNameByIdRef: MutableRefObject<ReadonlyMap<string, string>>;
  readonly resolveModelLabelRef: MutableRefObject<((raw?: string) => string | undefined) | undefined>;
  readonly abortRef: MutableRefObject<AbortController | null>;
  readonly activeRunIdRef: MutableRefObject<string | null>;
  readonly latestBatchIdRef: MutableRefObject<string | null>;
  readonly onToast: (msg: string) => void;
}

export function useSilanConversationStore({
  primarySpaceKey,
  authReady,
  spaces,
  fallbackSpaceIdRef,
  contextSpaceIdRef,
  spaceNameByIdRef,
  resolveModelLabelRef,
  abortRef,
  activeRunIdRef,
  latestBatchIdRef,
  onToast,
}: UseSilanConversationStoreOptions) {
  const [globalConversations, setGlobalConversations] = useState<WorkspaceConversationSummary[]>([]);
  const [spaceConversations, setSpaceConversations] = useState<WorkspaceConversationSummary[]>([]);
  const [titleOverrides, setTitleOverrides] = useState<Record<string, string>>(
    loadConversationTitleOverrides,
  );
  const [firstTurnTitles, setFirstTurnTitles] = useState<Record<string, string>>({});
  const [activeConversationId, setActiveConversationId] = useState<string | undefined>(undefined);
  const [turns, setTurns] = useState<SilanDockTurn[]>([]);
  const [activeApproval, setActiveApproval] = useState<SilanDockApprovalDetail | null>(null);
  const [latestReceipt, setLatestReceipt] = useState<SilanDockReceipt | null>(null);
  const [status, setStatus] = useState<SilanLiveStatus>("idle");
  const [statusSummary, setStatusSummary] = useState<string | undefined>(undefined);
  const [busyAction, setBusyAction] = useState(false);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const resolvedSpaceIdRef = useRef<string | null>(primarySpaceKey);
  const convSpaceMapRef = useRef<Map<string, string>>(new Map());
  const loadedUserSpaceConvsRef = useRef<Set<string>>(new Set());
  const inFlightSpaceConvsRef = useRef<Set<string>>(new Set());
  const unmountedRef = useRef(false);
  const loadSeqRef = useRef(0);

  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
    };
  }, []);

  const baseConversations = useMemo(
    () =>
      primarySpaceKey === "personal"
        ? mergeUnifiedConversationSummaries(globalConversations, spaceConversations)
        : mergeUnifiedConversationSummaries(spaceConversations, globalConversations),
    [globalConversations, primarySpaceKey, spaceConversations],
  );

  const conversations = useMemo(
    () =>
      baseConversations.map((c) => {
        const custom = titleOverrides[c.conversationId];
        if (custom) return { ...c, preview: custom };
        const initialTitle = firstTurnTitles[c.conversationId];
        const cleaned = cleanConversationPreviewTitle(initialTitle ?? c.preview);
        return cleaned && cleaned !== c.preview ? { ...c, preview: cleaned } : c;
      }),
    [baseConversations, firstTurnTitles, titleOverrides],
  );

  const conversationsRef = useRef<WorkspaceConversationSummary[]>(conversations);
  conversationsRef.current = conversations;

  const pinInitialTopicTitle = useCallback((convId: string, cleanTitle: string) => {
    const pinnedTitle = cleanTitle.slice(0, 60);
    if (!pinnedTitle) return;
    setFirstTurnTitles((prev) =>
      prev[convId] === pinnedTitle ? prev : { ...prev, [convId]: pinnedTitle },
    );
  }, []);

  const registerConvSpace = useCallback(
    (spaceId: string, list: readonly WorkspaceConversationSummary[], preservePersonal = false) => {
      for (const item of list) {
        if (preservePersonal && convSpaceMapRef.current.get(item.conversationId) === "personal") {
          continue;
        }
        convSpaceMapRef.current.set(item.conversationId, spaceId);
      }
      if (list.length > 0) {
        setFirstTurnTitles((prev) => {
          let changed = false;
          const next = { ...prev };
          for (const item of list) {
            if (!(item.conversationId in next)) {
              const cleaned = cleanConversationPreviewTitle(item.preview).slice(0, 60);
              if (cleaned) {
                next[item.conversationId] = cleaned;
                changed = true;
              }
            }
          }
          return changed ? next : prev;
        });
      }
    },
    [],
  );

  const loadHistory = useCallback(
    async (spaceId: string, convId: string, seq: number) => {
      const turnsRes = await silanApi.listTurns(spaceId, convId, {
        includeRecovery: true,
        includeRunStatus: true,
      });
      if (loadSeqRef.current !== seq || resolvedSpaceIdRef.current !== spaceId) return;

      const sortedTurns = [...(turnsRes.turns ?? [])].sort((a, b) => a.createdAtMs - b.createdAtMs);
      if (sortedTurns.length >= 2) {
        const firstClean = cleanConversationPreviewTitle(sortedTurns[0]!.userPrompt).slice(0, 60);
        const latestClean = cleanConversationPreviewTitle(
          sortedTurns[sortedTurns.length - 1]!.userPrompt,
        ).slice(0, 60);
        if (firstClean && firstClean !== latestClean) {
          setFirstTurnTitles((prev) =>
            !prev[convId] || prev[convId] === latestClean ? { ...prev, [convId]: firstClean } : prev,
          );
        }
      }

      let recoveryTurnId: string | undefined;
      let recoveryHint = turnsRes.recovery ?? null;
      for (let i = sortedTurns.length - 1; i >= 0; i -= 1) {
        if (sortedTurns[i]!.recovery?.suspendedFiberId) {
          recoveryHint = sortedTurns[i]!.recovery!;
          recoveryTurnId = sortedTurns[i]!.id;
          break;
        }
      }

      let recoveredApproval: SilanDockApprovalDetail | null = null;
      if (recoveryHint?.suspendedFiberId) {
        latestBatchIdRef.current = recoveryHint.batchId;
        try {
          const detail = await silanApi.getFiberDetail(spaceId, recoveryHint.suspendedFiberId);
          if (loadSeqRef.current !== seq || resolvedSpaceIdRef.current !== spaceId) return;
          if (detail.status === "suspended") recoveredApproval = fiberDetailToApproval(detail);
        } catch (err) {
          if (loadSeqRef.current !== seq || resolvedSpaceIdRef.current !== spaceId) return;
          setError(err instanceof Error ? err.message : "无法读取待确认操作详情");
        }
      }

      const fallbackReceiptSpaceId =
        spaceId !== "personal"
          ? spaceId
          : contextSpaceIdRef.current && contextSpaceIdRef.current !== "personal"
            ? contextSpaceIdRef.current
            : undefined;

      setActiveConversationId(convId);
      setTurns(
        persistedTurnsToDockTurns(
          sortedTurns,
          resolveModelLabelRef.current,
          recoveredApproval ? { turnId: recoveryTurnId, approval: recoveredApproval } : null,
          {
            runs: turnsRes.runs,
            fallbackSpaceId: fallbackReceiptSpaceId,
            spaceNameById: spaceNameByIdRef.current,
            responseTouchedNotes: turnsRes.touchedNotes,
          },
        ),
      );
      setActiveApproval(recoveredApproval);
      setLatestReceipt(null);
      setStatus(recoveredApproval ? "waiting" : "idle");
      setStatusSummary(recoveredApproval ? "有操作待确认" : undefined);
    },
    [contextSpaceIdRef, latestBatchIdRef, resolveModelLabelRef, spaceNameByIdRef],
  );

  const refreshConversations = useCallback(async () => {
    const spaceId = resolvedSpaceIdRef.current;
    if (!spaceId) return;
    try {
      const res = await silanApi.listConversations(spaceId);
      const list = res.conversations ?? [];
      registerConvSpace(spaceId, list);
      if (spaceId === "personal") setGlobalConversations(list);
      else setSpaceConversations((prev) => mergeUnifiedConversationSummaries(list, prev));
    } catch (err) {
      if (resolvedSpaceIdRef.current !== spaceId) return;
      setError(err instanceof Error ? err.message : "无法读取对话列表");
    }
  }, [registerConvSpace]);

  // Merge legacy user-space conversations into unified history dropdown without resetting active stream.
  useEffect(() => {
    if (!authReady) {
      loadedUserSpaceConvsRef.current.clear();
      inFlightSpaceConvsRef.current.clear();
      return;
    }
    const pendingSpaces = spaces.filter(
      (s) =>
        s.id !== "personal" &&
        !loadedUserSpaceConvsRef.current.has(s.id) &&
        !inFlightSpaceConvsRef.current.has(s.id),
    );
    if (pendingSpaces.length === 0) return;

    for (const sp of pendingSpaces) inFlightSpaceConvsRef.current.add(sp.id);

    void Promise.all(
      pendingSpaces.map(async (sp) => {
        try {
          const res = await silanApi.listConversations(sp.id);
          return { spaceId: sp.id, list: res.conversations ?? [] };
        } catch {
          return { spaceId: sp.id, list: [] as WorkspaceConversationSummary[] };
        }
      }),
    ).then((results) => {
      for (const r of results) {
        inFlightSpaceConvsRef.current.delete(r.spaceId);
        loadedUserSpaceConvsRef.current.add(r.spaceId);
      }
      if (unmountedRef.current) return;
      const incoming: WorkspaceConversationSummary[] = [];
      for (const r of results) {
        if (r.list.length > 0) {
          registerConvSpace(r.spaceId, r.list, true);
          incoming.push(...r.list);
        }
      }
      if (incoming.length > 0) {
        setSpaceConversations((prev) => mergeUnifiedConversationSummaries(prev, incoming));
      }
    });
  }, [authReady, registerConvSpace, spaces]);

  useEffect(() => {
    if (!authReady || primarySpaceKey === "personal") return;
    let active = true;
    void silanApi
      .listConversations("personal")
      .then((res) => {
        if (!active) return;
        const list = res.conversations ?? [];
        registerConvSpace("personal", list);
        if (list.length > 0) setGlobalConversations(list);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [authReady, primarySpaceKey, registerConvSpace]);

  useEffect(() => {
    const seq = ++loadSeqRef.current;
    abortRef.current?.abort();
    abortRef.current = null;
    activeRunIdRef.current = null;
    latestBatchIdRef.current = null;
    resolvedSpaceIdRef.current = primarySpaceKey;

    if (primarySpaceKey !== "personal") setSpaceConversations([]);
    setActiveConversationId(undefined);
    setTurns([]);
    setActiveApproval(null);
    setLatestReceipt(null);
    setStatus("idle");
    setStatusSummary(undefined);
    setError(null);

    if (!authReady || !primarySpaceKey) {
      setLoadingHistory(false);
      return;
    }

    setLoadingHistory(true);
    void (async () => {
      let targetSpace = primarySpaceKey;
      let usedPersonalFallback = false;
      try {
        let res: { spaceId: string; conversations: WorkspaceConversationSummary[] };
        try {
          res = await silanApi.listConversations(targetSpace);
        } catch (err) {
          const fallback = fallbackSpaceIdRef.current;
          if (targetSpace === "personal" && fallback && fallback !== "personal") {
            targetSpace = fallback;
            usedPersonalFallback = true;
            resolvedSpaceIdRef.current = fallback;
            res = await silanApi.listConversations(fallback);
          } else if (targetSpace === "personal") {
            res = { spaceId: "personal", conversations: [] };
          } else {
            throw err;
          }
        }
        if (loadSeqRef.current !== seq || resolvedSpaceIdRef.current !== targetSpace) return;
        const list = res.conversations ?? [];
        registerConvSpace(targetSpace, list);
        if (targetSpace === "personal") setGlobalConversations(list);
        else {
          setSpaceConversations((prev) => mergeUnifiedConversationSummaries(list, prev));
          if (usedPersonalFallback) setGlobalConversations(list);
        }
        if (list.length > 0) await loadHistory(targetSpace, list[0]!.conversationId, seq);
      } catch (err) {
        if (loadSeqRef.current !== seq) return;
        setError(err instanceof Error ? err.message : "加载对话记录失败");
      } finally {
        if (loadSeqRef.current === seq) setLoadingHistory(false);
      }
    })();
  }, [
    abortRef,
    activeRunIdRef,
    authReady,
    fallbackSpaceIdRef,
    latestBatchIdRef,
    loadHistory,
    primarySpaceKey,
    registerConvSpace,
  ]);

  const selectConversation = useCallback(
    async (convId: string) => {
      const owningSpace =
        convSpaceMapRef.current.get(convId) ??
        resolvedSpaceIdRef.current ??
        fallbackSpaceIdRef.current ??
        "personal";
      resolvedSpaceIdRef.current = owningSpace;
      abortRef.current?.abort();
      abortRef.current = null;
      activeRunIdRef.current = null;
      const seq = ++loadSeqRef.current;
      setLoadingHistory(true);
      setError(null);
      try {
        await loadHistory(owningSpace, convId, seq);
      } catch (err) {
        if (loadSeqRef.current === seq) {
          const msg = err instanceof Error ? err.message : "切换对话失败";
          setError(msg);
          onToast(`切换对话失败：${msg}`);
        }
      } finally {
        if (loadSeqRef.current === seq) setLoadingHistory(false);
      }
    },
    [abortRef, activeRunIdRef, fallbackSpaceIdRef, loadHistory, onToast],
  );

  const deleteConversation = useCallback(
    async (convId: string) => {
      const owningSpace =
        convSpaceMapRef.current.get(convId) ??
        resolvedSpaceIdRef.current ??
        fallbackSpaceIdRef.current ??
        "personal";
      setBusyAction(true);
      setError(null);
      try {
        await silanApi.deleteConversation(owningSpace, convId);
        convSpaceMapRef.current.delete(convId);
        setGlobalConversations((prev) => prev.filter((c) => c.conversationId !== convId));
        setSpaceConversations((prev) => prev.filter((c) => c.conversationId !== convId));
        setTitleOverrides((prev) => {
          if (!(convId in prev)) return prev;
          const next = { ...prev };
          delete next[convId];
          saveConversationTitleOverrides(next);
          return next;
        });
        setFirstTurnTitles((prev) => {
          if (!(convId in prev)) return prev;
          const next = { ...prev };
          delete next[convId];
          return next;
        });

        const nextActive = conversationsRef.current.filter((c) => c.conversationId !== convId)[0];
        if (activeConversationId === convId) {
          if (nextActive) {
            const nextSpace = convSpaceMapRef.current.get(nextActive.conversationId) ?? owningSpace;
            resolvedSpaceIdRef.current = nextSpace;
            await loadHistory(nextSpace, nextActive.conversationId, ++loadSeqRef.current);
          } else {
            resolvedSpaceIdRef.current = primarySpaceKey;
            setActiveConversationId(undefined);
            setTurns([]);
            setActiveApproval(null);
            setLatestReceipt(null);
            setStatus("idle");
            setStatusSummary(undefined);
          }
        }
        onToast("已删除该对话");
      } catch (err) {
        const msg = err instanceof Error ? err.message : "删除对话失败";
        setError(msg);
        onToast(`删除对话失败：${msg}`);
      } finally {
        setBusyAction(false);
      }
    },
    [activeConversationId, fallbackSpaceIdRef, loadHistory, onToast, primarySpaceKey],
  );

  const renameConversation = useCallback(async (convId: string, nextTitle: string) => {
    const trimmed = nextTitle.trim();
    if (!trimmed || !convId) return;
    setTitleOverrides((prev) => {
      const next = { ...prev, [convId]: trimmed };
      saveConversationTitleOverrides(next);
      return next;
    });
    setGlobalConversations((prev) =>
      prev.map((c) => (c.conversationId === convId ? { ...c, preview: trimmed } : c)),
    );
    setSpaceConversations((prev) =>
      prev.map((c) => (c.conversationId === convId ? { ...c, preview: trimmed } : c)),
    );
  }, []);

  const startNewConversation = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    loadSeqRef.current += 1;
    resolvedSpaceIdRef.current = primarySpaceKey;
    setActiveConversationId(undefined);
    setTurns([]);
    setActiveApproval(null);
    setLatestReceipt(null);
    setStatus("idle");
    setStatusSummary(undefined);
    setError(null);
    activeRunIdRef.current = null;
    latestBatchIdRef.current = null;
  }, [abortRef, activeRunIdRef, latestBatchIdRef, primarySpaceKey]);

  const truncatePersistedTail = useCallback(
    async (slice: readonly SilanDockTurn[]) => {
      const anchorTurnId = resolvePersistedAnchorTurnId(slice);
      if (!activeConversationId || !anchorTurnId) return;
      const targetSpace =
        convSpaceMapRef.current.get(activeConversationId) ??
        resolvedSpaceIdRef.current ??
        fallbackSpaceIdRef.current ??
        "personal";
      await silanApi
        .truncateConversationTurns(targetSpace, activeConversationId, anchorTurnId)
        .catch(() => undefined);
    },
    [activeConversationId, fallbackSpaceIdRef],
  );

  return {
    resolvedSpaceIdRef,
    convSpaceMapRef,
    conversations,
    activeConversationId,
    setActiveConversationId,
    turns,
    setTurns,
    activeApproval,
    setActiveApproval,
    latestReceipt,
    setLatestReceipt,
    status,
    setStatus,
    statusSummary,
    setStatusSummary,
    busyAction,
    setBusyAction,
    loadingHistory,
    error,
    setError,
    pinInitialTopicTitle,
    refreshConversations,
    selectConversation,
    deleteConversation,
    renameConversation,
    startNewConversation,
    truncatePersistedTail,
  };
}
