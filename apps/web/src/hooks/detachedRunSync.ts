/**
 * Non-visual A3-2b Web detached-run stream metadata, re-entry loader & read-only sync helper
 * (`apps/web/src/hooks/detachedRunSync.ts`) supporting `daemonTurnDispatch.ts` and `useThreadStream.ts`.
 * - Strictly honors double-gate (client dev opt-in && `bootstrap.health.detachedRunsEnabled === true`).
 * - Never fabricates empty `turns[]` rows and never auto-replays unknown/interrupted runs.
 * - Routes all observed run updates through `s2RunApi` per-QueryClient cache & event bus so downstream
 *   `useS2Decision` can transition `running_detached` on re-entry, focus, WS invalidation, and `stopRun`.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import type { QueryClient } from "@tanstack/react-query";
import {
  createDetachedClientRequestId,
  evaluatePersonalDetachedEligibility,
  isDetachedRunTerminal,
  isDetachedRunWsEvent,
  listTrackedDetachedRuns,
  mergeDetachedRunViews,
  publishConversationDetachedRuns,
  purgeShreddedRunCache,
  refreshS2RunStatusReadOnly,
  registerTrackedDetachedRun,
  subscribeS2RunStatusEvents,
  subscribeTrackedDetachedRuns,
  unregisterTrackedDetachedRun,
  type DetachedBotCandidate,
  type DetachedSessionCandidate,
  type DetachedSpaceCandidate,
  type S2RunSyncSource,
  type S2StopRunOutcome,
} from "@/api/s2RunApi";
import { silanClient, SilanApiError, type DaemonSseEvent } from "@/api/silanClient";
import type { DaemonEventFrame, DetachedRunStatusView } from "@/api/silanTypes";
import type { JsonRequester } from "@/api/workspaceApi";
import type { WorkspaceBootstrapResponse } from "@/api/workspaceTypes";
import { mapPersistedDetachedRuns, mapPersistedTurnsToConversation } from "@/hooks/daemonMappers";
import {
  attachDetachedRunReentryHints,
  buildDetachedInFlightProjection,
  extractContinuationRunFromDecision,
  formatDetachedReentryNotice,
  mergeSessionThreadsWithDetached,
  mergeSyncedThreadTurns,
  resolveActiveDetachedRun,
  resolveDefaultStopTarget,
  syncDetachedRunToStreamStore,
  upsertPendingDetachedThreadEntry,
  type ActiveDetachedRunProjection,
  type KnownFiberRunRef,
} from "@/hooks/detachedRunProjection";
import { isS2DecisionReconcilingInvalidation, reconcileTurnsWithS2Decisions } from "@/hooks/useS2Decision";
import { useStreamStore } from "@/stores/useStreamStore";
import type { BotRecord, ConversationTurn, Persona, SessionThreadSummary } from "@/types/domain";

export {
  attachDetachedRunReentryHints,
  buildDetachedInFlightProjection,
  formatDetachedReentryNotice,
  mergeSessionThreadsWithDetached,
  mergeSyncedThreadTurns,
  resolveActiveDetachedRun,
  resolveDefaultStopTarget,
  syncDetachedRunToStreamStore,
  upsertPendingDetachedThreadEntry,
  type ActiveDetachedRunProjection,
  type KnownFiberRunRef,
};

export type LiveTurnStreamMeta = {
  turnId: string | null;
  spaceId: string | null;
  conversationId: string | null;
  runId: string | null;
  attemptId: string | null;
  detached: boolean;
  deduplicated: boolean;
  runStatus: string | null;
};

export type PersistedThreadLoadResult = {
  turns: ConversationTurn[];
  runs: DetachedRunStatusView[];
  runStatusRequested: boolean;
};

export type PersistedThreadLoadOptions = {
  queryClient?: QueryClient;
  bootstrap?: WorkspaceBootstrapResponse | null;
  spaces?: readonly DetachedSpaceCandidate[];
  session?: DetachedSessionCandidate | null;
  clientEnabled?: boolean;
  serverEnabled?: boolean;
  source?: S2RunSyncSource;
  client?: Pick<typeof silanClient, "listSpaceTurns" | "listBotTurns">;
  onPublishRuns?: (publish: () => void) => void;
};

function readStr(val: unknown): string | null {
  return typeof val === "string" && val.trim().length > 0 ? val.trim() : null;
}

export function extractLiveTurnStreamMeta(
  ev: Extract<DaemonSseEvent, { type: "meta" }>,
  fallbackSpaceId: string | null,
  fallbackConversationId: string | undefined,
): LiveTurnStreamMeta {
  const d = ev.data;
  return {
    turnId: readStr(d.turnId),
    spaceId: readStr(d.spaceId) ?? fallbackSpaceId,
    conversationId: readStr(d.conversationId) ?? fallbackConversationId?.trim() ?? null,
    runId: readStr(ev.runId) ?? readStr(d.runId),
    attemptId: readStr(d.attemptId),
    detached: d.detached === true,
    deduplicated: d.deduplicated === true,
    runStatus: readStr(d.runStatus) ?? readStr(d.status),
  };
}

/** Resolves optional `{ detachOnDisconnect: true, clientRequestId }` ONLY when double-gate & personal-space rules pass. */
export function resolveDetachedTurnRequestOptions(params: {
  spaceId: string | null;
  prompt: string;
  speaker: Persona;
  botId?: string;
  bots?: readonly DetachedBotCandidate[];
  spaces?: readonly DetachedSpaceCandidate[];
  bootstrap?: WorkspaceBootstrapResponse | null;
  session?: DetachedSessionCandidate | null;
  clientEnabled?: boolean;
  serverEnabled?: boolean;
  clientRequestId?: string;
}): { enabled: false } | { enabled: true; detachOnDisconnect: true; clientRequestId: string } {
  const check = evaluatePersonalDetachedEligibility({
    bootstrap: params.bootstrap,
    clientEnabled: params.clientEnabled,
    serverEnabled: params.serverEnabled,
    session: params.session,
    spaceId: params.spaceId,
    spaces: params.spaces,
    speaker: params.speaker,
    targetBotId: params.botId,
    prompt: params.prompt,
    bots: params.bots,
  });
  if (!check.eligible) return { enabled: false };
  const explicitId = params.clientRequestId?.trim();
  return {
    enabled: true,
    detachOnDisconnect: true,
    clientRequestId: explicitId && explicitId.length <= 128 ? explicitId : createDetachedClientRequestId(),
  };
}

export async function loadPersistedThreadWithRuns(
  thread: SessionThreadSummary,
  bots: readonly BotRecord[],
  opts?: PersistedThreadLoadOptions,
): Promise<PersistedThreadLoadResult> {
  const conversationId = thread.conversationId?.trim();
  if (!conversationId) return { turns: [], runs: [], runStatusRequested: false };
  const client = opts?.client ?? silanClient;

  if (thread.scopeKind === "space" && thread.spaceId?.trim()) {
    const spaceId = thread.spaceId.trim();
    const runStatusRequested = evaluatePersonalDetachedEligibility({
      queryClient: opts?.queryClient,
      bootstrap: opts?.bootstrap,
      spaces: opts?.spaces,
      session: opts?.session,
      clientEnabled: opts?.clientEnabled,
      serverEnabled: opts?.serverEnabled,
      spaceId,
      speaker: thread.persona,
      targetBotId: thread.botId ?? null,
    }).eligible;

    const res = await client.listSpaceTurns(spaceId, {
      conversationId,
      limit: 100,
      includeRecovery: true,
      ...(runStatusRequested ? { includeRunStatus: true } : {}),
    });
    const rawTurns = Array.isArray(res.turns) ? res.turns : [];
    const scopeMatches =
      (!res.spaceId || res.spaceId === spaceId) &&
      (!res.conversationId || res.conversationId === conversationId);
    const baseTurns = mapPersistedTurnsToConversation(rawTurns, {
      spaceId,
      conversationId: scopeMatches ? conversationId : null,
      allowRecovery: scopeMatches,
    });
    const runs = mapPersistedDetachedRuns(res.runs, {
      spaceId,
      conversationId: scopeMatches ? conversationId : null,
      allowRuns: runStatusRequested && scopeMatches,
    });
    const turns = attachDetachedRunReentryHints(baseTurns, runs, {
      spaceId,
      conversationId: scopeMatches ? conversationId : null,
      allowRuns: runStatusRequested && scopeMatches,
      queryClient: opts?.queryClient,
    });
    if (opts?.queryClient && runStatusRequested && scopeMatches) {
      const publish = () => publishConversationDetachedRuns(opts.queryClient!, spaceId, conversationId, runs, opts.source ?? "reentry");
      if (opts.onPublishRuns) opts.onPublishRuns(publish);
      else publish();
    }
    return { turns, runs, runStatusRequested };
  }

  if (thread.scopeKind === "bot" && thread.botId?.trim()) {
    const botId = thread.botId.trim();
    const bot = bots.find((b) => b.id === botId) ?? null;
    const res = await client.listBotTurns(botId, { conversationId, limit: 100 });
    return {
      turns: mapPersistedTurnsToConversation(Array.isArray(res.turns) ? res.turns : [], { spaceId: null, bot }),
      runs: [],
      runStatusRequested: false,
    };
  }
  return { turns: [], runs: [], runStatusRequested: false };
}

export function isQueryKeyRelevantToDetachedSync(queryKey: readonly unknown[], spaceId: string | null): boolean {
  if (!spaceId || queryKey.length < 2) return false;
  const [k0, k1] = queryKey;
  if (k0 === "workspace" && k1 === "bootstrap") return true;
  if (k1 !== spaceId) return false;
  return (
    k0 === "spaceSnapshot" ||
    k0 === "s2Batches" ||
    k0 === "s2Batch" ||
    k0 === "s2Fiber" ||
    k0 === "workspaceGrants"
  );
}

const DEFAULT_POST_STOP_SETTLE_DELAYS_MS = [250, 750, 1500] as const;

export function schedulePostStopRunSync(
  qc: QueryClient,
  params: {
    outcome: Extract<S2StopRunOutcome, { supported: true }>;
    requester?: JsonRequester;
    gate?: Parameters<typeof refreshS2RunStatusReadOnly>[1]["gate"];
    settleDelaysMs?: readonly number[];
    onCommittedTurn?: (run: DetachedRunStatusView) => void;
    onSettled?: () => void;
  },
): () => void {
  let cancelled = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const delays = params.settleDelaysMs ?? DEFAULT_POST_STOP_SETTLE_DELAYS_MS;
  const finish = () => {
    if (!cancelled) params.onSettled?.();
  };

  const runAttempt = async (stepIndex: number): Promise<void> => {
    if (cancelled) return;
    const res = await refreshS2RunStatusReadOnly(qc, {
      spaceId: params.outcome.spaceId,
      runId: params.outcome.runId,
      source: "stop_run",
      requester: params.requester,
      gate: params.gate,
    });
    if (cancelled) return;
    if (res.ok && res.run.hasCommittedTurn) params.onCommittedTurn?.(res.run);
    if (res.ok && isDetachedRunTerminal(res.run.runStatus)) {
      finish();
      return;
    }
    if (!res.ok && ("skipped" in res || "unsupported" in res || "shredded" in res)) {
      finish();
      return;
    }
    if (params.outcome.state !== "stop_requested" || stepIndex >= delays.length) {
      finish();
      return;
    }
    const delay = Math.max(0, delays[stepIndex] ?? 0);
    timer = setTimeout(() => {
      timer = null;
      void runAttempt(stepIndex + 1);
    }, delay);
  };

  void runAttempt(0);
  return () => {
    cancelled = true;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };
}

export type DetachedThreadSyncContext = {
  spaceId: string | null;
  conversationId: string | undefined;
  persona: Persona;
  spaces: readonly DetachedSpaceCandidate[];
  bots: readonly BotRecord[];
  session: DetachedSessionCandidate | null;
  inFlight: boolean;
  turns: readonly ConversationTurn[];
  threadRuns: readonly DetachedRunStatusView[];
  sessionGen: number;
  historyLoadGen: number;
  clientEnabled?: boolean;
  serverEnabled?: boolean;
};

export type DetachedThreadSyncController = {
  recordStreamMeta: (streamKey: string, meta: LiveTurnStreamMeta) => void;
  isStreamDetached: (streamKey: string | null) => boolean;
  clearStreamMeta: (streamKey: string | null) => void;
  completeStreamRun: (info: {
    spaceId: string | null;
    runId?: string | null;
    conversationId?: string | null;
    suspendedFiberId?: string | null;
  }) => void;
  trackDetachedRun: (spaceId: string | null, runId?: string | null, conversationId?: string | null, attemptId?: string | null) => void;
  syncNow: (
    source: S2RunSyncSource,
    explicitRun?: { spaceId: string; runId: string; conversationId?: string | null },
  ) => Promise<void>;
  handleStopOutcome: (outcome: Extract<S2StopRunOutcome, { supported: true }>) => void;
  handleWsEvent: (ev: DaemonEventFrame) => void;
  handleQueryCacheInvalidation: (queryKey: readonly unknown[]) => void;
  handleFocusOrVisible: () => void;
  cancelPending: () => void;
};

export function createDetachedThreadSyncController(params: {
  queryClient: QueryClient;
  getContext: () => DetachedThreadSyncContext;
  applySyncedTurns: (turns: ConversationTurn[]) => void;
  setThreadRuns: (runs: DetachedRunStatusView[] | ((prev: DetachedRunStatusView[]) => DetachedRunStatusView[])) => void;
  onStopRequestedChange?: (runId: string, requested: boolean) => void;
  onRecordFiberRun?: (spaceId: string, fiberId: string, runId: string, conversationId: string | null) => void;
  client?: Pick<typeof silanClient, "listSpaceTurns" | "listBotTurns"> & JsonRequester;
  settleDelaysMs?: readonly number[];
}): DetachedThreadSyncController {
  const { queryClient, getContext, applySyncedTurns, setThreadRuns } = params;
  const requester = params.client ?? silanClient;
  const streamDetachedMap = new Map<string, boolean>();
  const postStopCancels = new Set<() => void>();
  type SyncRequest = {
    source: S2RunSyncSource;
    explicitRun?: { spaceId: string; runId: string; conversationId?: string | null };
    spaceId: string;
    conversationId: string | undefined;
    sessionGen: number;
    historyLoadGen: number;
  };
  let inFlightSync: Promise<void> | null = null;
  let activeSync: SyncRequest | null = null;
  let pendingTrailingSync: SyncRequest | null = null;
  let sameSyncTick = false;
  let queuedWsSync = false;
  let cancelEpoch = 0;
  let selfPublishDepth = 0;

  const withSelfPublishGuard = (fn: () => void) => {
    selfPublishDepth += 1;
    try { fn(); } finally { selfPublishDepth -= 1; }
  };

  const isSameScope = (a: SyncRequest, b: SyncRequest): boolean =>
    a.spaceId === b.spaceId &&
    a.conversationId === b.conversationId &&
    a.sessionGen === b.sessionGen &&
    a.historyLoadGen === b.historyLoadGen;

  const cancelPending = () => {
    cancelEpoch += 1;
    queuedWsSync = false;
    pendingTrailingSync = null;
    activeSync = null;
    inFlightSync = null;
    sameSyncTick = false;
    for (const cancel of postStopCancels) cancel();
    postStopCancels.clear();
  };

  const isEligible = (ctx: DetachedThreadSyncContext, spaceId: string) =>
    evaluatePersonalDetachedEligibility({
      queryClient, spaces: ctx.spaces, session: ctx.session,
      clientEnabled: ctx.clientEnabled, serverEnabled: ctx.serverEnabled, spaceId, speaker: ctx.persona,
    }).eligible;

  const isScopeActive = (req: SyncRequest, epoch: number): boolean => {
    if (epoch !== cancelEpoch) return false;
    const nowCtx = getContext();
    return (
      nowCtx.sessionGen === req.sessionGen &&
      nowCtx.historyLoadGen === req.historyLoadGen &&
      (nowCtx.spaceId?.trim() || null) === req.spaceId &&
      (nowCtx.conversationId?.trim() || undefined) === req.conversationId
    );
  };

  const runSinglePass = async (req: SyncRequest, epoch: number): Promise<void> => {
    const ctx = getContext();
    if (!isEligible(ctx, req.spaceId) || epoch !== cancelEpoch) return;

    const explicitRunId = req.explicitRun?.runId?.trim() || null;
    if (explicitRunId) {
      await refreshS2RunStatusReadOnly(queryClient, { spaceId: req.spaceId, runId: explicitRunId, source: req.source, requester });
      if (epoch !== cancelEpoch) return;
    }

    const seenRunIds = new Set<string>(explicitRunId ? [explicitRunId] : []);
    if (req.conversationId) {
      try {
        const loaded = await loadPersistedThreadWithRuns(
          {
            id: `space:${req.spaceId}:${req.conversationId}`, title: "", scopeKind: "space",
            spaceId: req.spaceId, conversationId: req.conversationId, persona: ctx.persona, persisted: true, turns: [], updatedAtMs: 0,
          },
          ctx.bots,
          {
            queryClient, spaces: ctx.spaces, session: ctx.session,
            clientEnabled: ctx.clientEnabled, serverEnabled: ctx.serverEnabled, source: req.source, client: requester,
            onPublishRuns: withSelfPublishGuard,
          },
        );
        for (const r of loaded.runs) seenRunIds.add(r.runId);
        if (isScopeActive(req, epoch)) {
          const nowCtx = getContext();
          withSelfPublishGuard(() => {
            setThreadRuns((prev) => mergeDetachedRunViews(prev, loaded.runs, { spaceId: req.spaceId, conversationId: req.conversationId }));
            const mergedTurns = mergeSyncedThreadTurns(nowCtx.turns, loaded.turns, loaded.runs, { queryClient, spaceId: req.spaceId });
            if (mergedTurns) applySyncedTurns(reconcileTurnsWithS2Decisions(queryClient, mergedTurns));
          });
        }
      } catch (err) {
        if (
          err instanceof SilanApiError &&
          (err.status === 410 || /CompartmentShredded/i.test(`${err.code} ${err.message}`) ||
            (err.status === 404 && /SpaceNotFound/i.test(`${err.code} ${err.message}`)))
        ) {
          purgeShreddedRunCache(queryClient, req.spaceId, req.source);
          if (epoch === cancelEpoch && (getContext().spaceId?.trim() || null) === req.spaceId) setThreadRuns([]);
          return;
        }
      }
    }

    if (epoch !== cancelEpoch) return;
    for (const ref of listTrackedDetachedRuns(queryClient, { spaceId: req.spaceId })) {
      if (epoch !== cancelEpoch) return;
      if (seenRunIds.has(ref.runId)) continue;
      await refreshS2RunStatusReadOnly(queryClient, { spaceId: ref.spaceId, runId: ref.runId, source: req.source, requester });
    }
  };

  const syncNow: DetachedThreadSyncController["syncNow"] = async (source, explicitRun) => {
    const ctx = getContext();
    const spaceId = explicitRun?.spaceId?.trim() || ctx.spaceId?.trim() || null;
    if (!spaceId || !isEligible(ctx, spaceId)) return;

    const req: SyncRequest = {
      source, explicitRun, spaceId,
      conversationId: explicitRun?.conversationId?.trim() || ctx.conversationId?.trim() || undefined,
      sessionGen: ctx.sessionGen, historyLoadGen: ctx.historyLoadGen,
    };

    if (inFlightSync) {
      const sameTarget = Boolean(
        activeSync &&
          isSameScope(activeSync, req) &&
          (activeSync.explicitRun?.runId?.trim() || null) === (req.explicitRun?.runId?.trim() || null),
      );
      if (sameTarget && (sameSyncTick || (req.source !== "ws" && req.source !== "stop_run"))) {
        await inFlightSync;
        return;
      }
      const inheritedExplicitRun =
        req.explicitRun ??
        (pendingTrailingSync?.explicitRun && isSameScope(pendingTrailingSync, req)
          ? pendingTrailingSync.explicitRun
          : undefined);
      pendingTrailingSync = { ...req, explicitRun: inheritedExplicitRun };
      await inFlightSync;
      return;
    }

    const myEpoch = cancelEpoch;
    activeSync = req;
    sameSyncTick = true;
    queueMicrotask(() => {
      if (myEpoch === cancelEpoch) sameSyncTick = false;
    });

    const runPromise = (async () => {
      let currentReq: SyncRequest | null = req;
      while (currentReq && myEpoch === cancelEpoch) {
        activeSync = currentReq;
        await runSinglePass(currentReq, myEpoch);
        if (myEpoch !== cancelEpoch) break;
        const nextReq = pendingTrailingSync;
        pendingTrailingSync = null;
        if (!nextReq || !isScopeActive(nextReq, myEpoch)) break;
        currentReq = nextReq;
      }
    })().finally(() => {
      if (inFlightSync === runPromise && myEpoch === cancelEpoch) {
        inFlightSync = null;
        activeSync = null;
        sameSyncTick = false;
      }
    });
    inFlightSync = runPromise;
    await runPromise;
  };

  const scheduleCoalescedWsSync = () => {
    if (queuedWsSync) return;
    queuedWsSync = true;
    queueMicrotask(() => {
      if (!queuedWsSync) return;
      queuedWsSync = false;
      void syncNow("ws");
    });
  };

  const hasActiveSyncInterest = (ctx: DetachedThreadSyncContext): boolean => {
    if (!ctx.spaceId) return false;
    if (listTrackedDetachedRuns(queryClient, { spaceId: ctx.spaceId }).length > 0) return true;
    if (ctx.threadRuns.some((r) => r.runStatus === "running" || r.runStatus === "suspended")) return true;
    return ctx.turns.some((t) => t.role === "agent" && Boolean(t.suspendedFiberId || t.reentryGrantFiberId));
  };

  return {
    recordStreamMeta(streamKey, meta) {
      streamDetachedMap.set(streamKey, meta.detached);
      if (meta.detached && meta.spaceId && meta.runId) {
        registerTrackedDetachedRun(queryClient, {
          spaceId: meta.spaceId,
          runId: meta.runId,
          conversationId: meta.conversationId,
          attemptId: meta.attemptId,
        });
      }
    },
    isStreamDetached(streamKey) {
      return Boolean(streamKey && streamDetachedMap.get(streamKey) === true);
    },
    clearStreamMeta(streamKey) {
      if (streamKey) streamDetachedMap.delete(streamKey);
    },
    completeStreamRun(info) {
      if (info.spaceId && info.runId) {
        unregisterTrackedDetachedRun(queryClient, info.spaceId, info.runId);
        if (info.suspendedFiberId) {
          params.onRecordFiberRun?.(info.spaceId, info.suspendedFiberId, info.runId, info.conversationId ?? null);
        }
      }
    },
    trackDetachedRun(spaceId, runId, conversationId, attemptId) {
      if (spaceId && runId) {
        registerTrackedDetachedRun(queryClient, { spaceId, runId, conversationId, attemptId });
      }
    },
    syncNow,
    handleStopOutcome(outcome) {
      const ctx = getContext();
      if (outcome.state === "stop_requested") {
        params.onStopRequestedChange?.(outcome.runId, true);
      } else {
        unregisterTrackedDetachedRun(queryClient, outcome.spaceId, outcome.runId);
        params.onStopRequestedChange?.(outcome.runId, false);
      }
      let cancel!: () => void;
      cancel = schedulePostStopRunSync(queryClient, {
        outcome,
        requester,
        gate: {
          spaces: ctx.spaces,
          session: ctx.session,
          clientEnabled: ctx.clientEnabled,
          serverEnabled: ctx.serverEnabled,
          speaker: ctx.persona,
        },
        settleDelaysMs: params.settleDelaysMs,
        onCommittedTurn: (run) => {
          if (run.conversationId && run.conversationId === getContext().conversationId) {
            void syncNow("stop_run", { spaceId: run.spaceId, runId: run.runId, conversationId: run.conversationId });
          }
        },
        onSettled: () => {
          postStopCancels.delete(cancel);
          params.onStopRequestedChange?.(outcome.runId, false);
        },
      });
      postStopCancels.add(cancel);
    },
    handleWsEvent(ev) {
      const ctx = getContext();
      if (!ctx.spaceId || !isDetachedRunWsEvent(ev, ctx.spaceId)) return;
      if (ev.type === "compartment.shredded" || ev.type === "space.deleted") {
        purgeShreddedRunCache(queryClient, ctx.spaceId, "ws");
        setThreadRuns([]);
        return;
      }
      if (!ctx.conversationId && !hasActiveSyncInterest(ctx)) return;
      scheduleCoalescedWsSync();
    },
    handleQueryCacheInvalidation(queryKey) {
      if (selfPublishDepth > 0 || isS2DecisionReconcilingInvalidation(queryClient)) return;
      const ctx = getContext();
      if (!ctx.spaceId || !isQueryKeyRelevantToDetachedSync(queryKey, ctx.spaceId)) return;
      if (!hasActiveSyncInterest(ctx)) return;
      scheduleCoalescedWsSync();
    },
    handleFocusOrVisible() {
      const ctx = getContext();
      if (!ctx.spaceId || ctx.inFlight) return;
      if (!ctx.conversationId && !hasActiveSyncInterest(ctx)) return;
      void syncNow("focus");
    },
    cancelPending,
  };
}

export function formatThreadSessionId(params: {
  spaceId: string | null;
  botId: string | null;
  conversationId?: string | null;
  prevSessionId: string | null;
  startedAtMs: number;
}): string {
  const { spaceId, botId, conversationId, prevSessionId, startedAtMs } = params;
  if (spaceId && conversationId) return `space:${spaceId}:${conversationId}`;
  if (botId && conversationId) return `bot:${botId}:${conversationId}`;
  return prevSessionId ?? `sess-${startedAtMs}`;
}

export function useDetachedThreadSync(params: {
  queryClient: QueryClient;
  getContext: () => Omit<DetachedThreadSyncContext, "threadRuns">;
  setTurns: Dispatch<SetStateAction<ConversationTurn[]>>;
  conversationIdRef: MutableRefObject<string | undefined>;
  spaceId: string | null;
  activeSessionId: string | null;
  activeStreamKey: string | null;
  liveInFlight: boolean;
  turns: readonly ConversationTurn[];
}) {
  const { queryClient, getContext, setTurns, conversationIdRef, spaceId, activeSessionId, activeStreamKey, liveInFlight, turns } = params;
  const [threadRuns, setThreadRuns] = useState<DetachedRunStatusView[]>([]);
  const [trackedTick, setTrackedTick] = useState(0);
  const [stopRequestedIds, setStopRequestedIds] = useState<Set<string>>(() => new Set());
  const threadRunsRef = useRef<DetachedRunStatusView[]>(threadRuns);
  threadRunsRef.current = threadRuns;
  const getContextRef = useRef(getContext);
  getContextRef.current = getContext;
  const knownFiberRunsRef = useRef<Map<string, KnownFiberRunRef>>(new Map());
  const projectedStreamKeyRef = useRef<string | null>(null);
  const activeStreamKeyRef = useRef<string | null>(activeStreamKey);
  activeStreamKeyRef.current = activeStreamKey;

  const controller = useMemo(
    () =>
      createDetachedThreadSyncController({
        queryClient,
        getContext: () => ({ ...getContextRef.current(), threadRuns: threadRunsRef.current }),
        applySyncedTurns: (nextTurns) => setTurns(nextTurns),
        setThreadRuns,
        onStopRequestedChange: (runId, requested) => {
          setStopRequestedIds((prev) => {
            if (requested === prev.has(runId)) return prev;
            const next = new Set(prev);
            if (requested) next.add(runId);
            else next.delete(runId);
            return next;
          });
        },
        onRecordFiberRun: (spId, fiberId, runId, convId) => {
          knownFiberRunsRef.current.set(`${spId}\0${fiberId}`, { spaceId: spId, runId, conversationId: convId });
        },
      }),
    [queryClient, setTurns],
  );

  useEffect(() => {
    const unsubRuns = subscribeS2RunStatusEvents(queryClient, (ev) => {
      const ctx = getContextRef.current();
      if (ev.type === "space_shredded") {
        if (ctx.spaceId && ev.spaceId === ctx.spaceId) setThreadRuns([]);
        return;
      }
      if (!ctx.spaceId || ev.spaceId !== ctx.spaceId) return;
      const convId = conversationIdRef.current?.trim() || null;
      if (convId && ev.conversationId && ev.conversationId !== convId) return;
      if (isDetachedRunTerminal(ev.run.runStatus)) {
        setStopRequestedIds((prev) => {
          if (!prev.has(ev.run.runId)) return prev;
          const next = new Set(prev);
          next.delete(ev.run.runId);
          return next;
        });
      }
      setThreadRuns((prev) => mergeDetachedRunViews(prev, [ev.run], { spaceId: ctx.spaceId, conversationId: convId }));
    });

    const unsubTracked = subscribeTrackedDetachedRuns(queryClient, () => {
      setTrackedTick((n) => n + 1);
    });

    const unsubCache = queryClient.getQueryCache().subscribe((event) => {
      const key = event.query.queryKey;
      if (event.type === "updated" || event.type === "added") {
        if (Array.isArray(key) && key.length === 3 && key[0] === "s2Decision" && typeof key[1] === "string") {
          const ctx = getContextRef.current();
          if (ctx.spaceId && key[1] === ctx.spaceId) {
            const raw = event.query.state.data as Record<string, unknown> | null | undefined;
            if (raw && typeof raw === "object") {
              const contRef = extractContinuationRunFromDecision(raw);
              if (contRef) {
                registerTrackedDetachedRun(queryClient, {
                  spaceId: key[1],
                  runId: contRef.runId,
                  conversationId: conversationIdRef.current?.trim() || null,
                  attemptId: contRef.attemptId,
                });
              }
              if (raw.requestedContinueRun === true && (raw.phase === "submitting" || raw.phase === "settled")) {
                setTrackedTick((n) => n + 1);
                if (raw.phase === "settled" && contRef && raw.detachedRunStatus == null) {
                  controller.handleQueryCacheInvalidation(["s2Fiber", key[1]]);
                }
              }
            }
          }
        }
      }
      if (event.type !== "updated") return;
      const actionType = (event as { action?: { type?: string } }).action?.type;
      if (actionType !== "invalidate") return;
      controller.handleQueryCacheInvalidation(key);
    });

    const onFocus = () => controller.handleFocusOrVisible();
    const onVis = () => {
      if (typeof document !== "undefined" && document.visibilityState === "visible") {
        controller.handleFocusOrVisible();
      }
    };
    if (typeof window !== "undefined") window.addEventListener("focus", onFocus);
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVis);

    return () => {
      controller.cancelPending();
      unsubRuns();
      unsubTracked();
      unsubCache();
      if (typeof window !== "undefined") window.removeEventListener("focus", onFocus);
      if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVis);
    };
  }, [queryClient, controller, conversationIdRef]);

  const activeDetachedRun = useMemo<ActiveDetachedRunProjection | null>(() => {
    void trackedTick;
    if (liveInFlight) return null;
    return resolveActiveDetachedRun({
      queryClient,
      spaceId,
      conversationId: conversationIdRef.current,
      threadRuns,
      turns,
      stopRequestedRunIds: stopRequestedIds,
      knownFiberRuns: knownFiberRunsRef.current,
    });
  }, [trackedTick, liveInFlight, queryClient, spaceId, activeSessionId, conversationIdRef, threadRuns, turns, stopRequestedIds]);

  const activeDetachedRunRef = useRef<ActiveDetachedRunProjection | null>(activeDetachedRun);
  activeDetachedRunRef.current = activeDetachedRun;

  const detachedStreamKey = useMemo<string | null>(() => {
    if (liveInFlight || activeStreamKey || !activeDetachedRun) return null;
    return activeSessionId ?? `detached:${activeDetachedRun.spaceId}:${activeDetachedRun.runId}`;
  }, [liveInFlight, activeStreamKey, activeDetachedRun, activeSessionId]);

  useEffect(() => {
    const prevKey = projectedStreamKeyRef.current;
    if (!detachedStreamKey || !activeDetachedRun || liveInFlight || activeStreamKey) {
      if (prevKey && prevKey !== activeStreamKeyRef.current) {
        useStreamStore.getState().clearStream(prevKey);
      }
      projectedStreamKeyRef.current = null;
      return;
    }
    if (prevKey && prevKey !== detachedStreamKey && prevKey !== activeStreamKeyRef.current) {
      useStreamStore.getState().clearStream(prevKey);
    }
    syncDetachedRunToStreamStore(detachedStreamKey, activeDetachedRun);
    projectedStreamKeyRef.current = detachedStreamKey;
  }, [detachedStreamKey, activeDetachedRun, liveInFlight, activeStreamKey]);

  useEffect(() => () => {
    const prevKey = projectedStreamKeyRef.current;
    if (prevKey && prevKey !== activeStreamKeyRef.current) {
      useStreamStore.getState().clearStream(prevKey);
    }
    projectedStreamKeyRef.current = null;
  }, []);

  const hasActiveDetachedRun = useCallback(() => activeDetachedRunRef.current !== null, []);
  const resolveStopTarget = useCallback(
    (live: boolean) => resolveDefaultStopTarget({ inFlight: live, activeDetachedRun: activeDetachedRunRef.current }),
    [],
  );
  const resetRuns = useCallback(
    (keep?: boolean) => {
      controller.cancelPending();
      if (!keep) {
        setThreadRuns([]);
        setStopRequestedIds(new Set());
      }
    },
    [controller],
  );

  return useMemo(
    () => ({
      threadRuns,
      setThreadRuns,
      activeDetachedRun,
      detachedStreamKey,
      hasActiveDetachedRun,
      resolveStopTarget,
      resetRuns,
      ...controller,
    }),
    [threadRuns, activeDetachedRun, detachedStreamKey, hasActiveDetachedRun, resolveStopTarget, resetRuns, controller],
  );
}
