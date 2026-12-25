import {
  DaemonEventSchema,
  type DetachedRunStatusView,
  type ThreadLedgerEffectAction,
  type ThreadLedgerEntry,
  type ThreadLedgerEvent,
  type ThreadLedgerReconcileResult,
  type ThreadLedgerRuleId,
} from "@silan/contracts";
import {
  dedupeActions,
  dedupeAppend,
  dedupeRules,
  deepClonePlain,
  findEntryIndex,
  isNonNullString,
  makeThreadId,
  resolveHonestTerminalOutcome,
  routeConflict409,
  THREAD_ID_SEPARATOR,
} from "./helpers.ts";
import { createInitialThreadLedgerSnapshot, reconcileThreadLedger } from "./reconcile.ts";
import {
  commitStoreChanges,
  ensurePendingFiberLock,
  getOrCreateEntryAuxMeta,
  isBotShredded,
  isSpaceOrCompartmentShredded,
  purgeShreddedCompartmentAcrossStore,
  restoreObserversOnReconnect,
  syncFiberLocksFromEntries,
  type InternalStoreState,
  type InternalThreadState,
} from "./store-state.ts";
import type {
  LedgerMutationOutcome,
  RegisterThreadOptions,
  ThreadId,
  ThreadSelector,
  WsHubInboundFrame,
} from "./types.ts";

export function resolveThread(store: InternalStoreState, selector: ThreadSelector): InternalThreadState | null {
  if (typeof selector !== "string") {
    return store.threads.get(makeThreadId(selector.spaceId, selector.conversationId)) ?? null;
  }
  if (selector.includes(THREAD_ID_SEPARATOR)) {
    return store.threads.get(selector) ?? null;
  }
  const matches = store.conversationIdIndex.get(selector);
  if (!matches || matches.size !== 1) return null;
  const onlyId = matches.values().next().value;
  return onlyId ? (store.threads.get(onlyId) ?? null) : null;
}

function indexThread(store: InternalStoreState, thread: InternalThreadState): void {
  store.threads.set(thread.threadId, thread);
  let bucket = store.conversationIdIndex.get(thread.conversationId);
  if (!bucket) {
    bucket = new Set();
    store.conversationIdIndex.set(thread.conversationId, bucket);
  }
  bucket.add(thread.threadId);
}

export function getOrEnsureThread(
  store: InternalStoreState,
  spaceId: string,
  conversationId: string,
  options?: RegisterThreadOptions,
): { thread: InternalThreadState; created: boolean; updated: boolean; purgedThreads: Set<ThreadId> } {
  const threadId = makeThreadId(spaceId, conversationId);
  const existing = store.threads.get(threadId);
  if (existing) {
    let updated = false;
    let purgedThreads = new Set<ThreadId>();
    if (options?.compartmentId && !existing.compartmentId) {
      existing.compartmentId = options.compartmentId;
      updated = true;
      if (isSpaceOrCompartmentShredded(store, spaceId, options.compartmentId)) {
        purgedThreads = purgeShreddedCompartmentAcrossStore(store, {
          compartmentId: options.compartmentId,
          shreddedSpaceId: spaceId,
        });
      }
    }
    return { thread: existing, created: false, updated, purgedThreads };
  }

  const compartmentId = options?.compartmentId ?? null;
  const alreadyShredded = isSpaceOrCompartmentShredded(store, spaceId, compartmentId);
  const clonedInitial = options?.initialSnapshot ? deepClonePlain(options.initialSnapshot) : null;
  const baseLedger =
    clonedInitial && !alreadyShredded
      ? {
          ...clonedInitial,
          shreddedCompartmentIds: dedupeAppend(clonedInitial.shreddedCompartmentIds, [
            ...store.shreddedCompartmentIds,
          ]),
          shreddedSpaceIds: dedupeAppend(clonedInitial.shreddedSpaceIds, [...store.shreddedSpaceIds]),
        }
      : {
          ...createInitialThreadLedgerSnapshot(spaceId, conversationId, options?.initialCursor ?? 0),
          shreddedCompartmentIds: [...store.shreddedCompartmentIds],
          shreddedSpaceIds: [...store.shreddedSpaceIds],
          tombstoned: alreadyShredded,
          ...(alreadyShredded
            ? {
                localAppliedCursor: Math.max(options?.initialCursor ?? 0, store.highWaterCursor),
                deliveredOutboxThroughCursor: Math.max(options?.initialCursor ?? 0, store.highWaterCursor),
              }
            : {}),
        };

  const thread: InternalThreadState = {
    threadId,
    spaceId,
    conversationId,
    compartmentId,
    ledger: baseLedger,
    entryMeta: new Map(),
    turns: [],
    outboxReceipts: [],
    seenOutboxItemIds: new Set(),
    seenOutboxBatchIds: new Set(),
    conflicts: [],
    drafts: new Map(),
    noteRevisions: new Map(),
    stoppedRunIds: new Set(),
    stoppedTurnIds: new Set(),
    basisStale: false,
    lastSnapshotRequestedAtMs: 0,
    cachedSnapshot: null,
  };

  for (const entry of thread.ledger.entries) {
    for (const id of entry.appliedOutboxItemIds) thread.seenOutboxItemIds.add(id);
    if (entry.stopRequested && entry.runId) thread.stoppedRunIds.add(entry.runId);
    if (entry.stopRequested && entry.turnId) thread.stoppedTurnIds.add(entry.turnId);
  }

  store.highWaterCursor = Math.max(store.highWaterCursor, thread.ledger.localAppliedCursor);
  indexThread(store, thread);
  if (!thread.ledger.tombstoned) {
    syncFiberLocksFromEntries(store, thread);
  }
  return { thread, created: true, updated: false, purgedThreads: new Set() };
}

export function recordStopLatches(thread: InternalThreadState, runId?: string | null, turnId?: string | null): void {
  if (runId) thread.stoppedRunIds.add(runId);
  if (turnId) thread.stoppedTurnIds.add(turnId);
}

/** M1: Stop latch is strictly scoped to the stopped `runId` (a distinct newer `runId` is never blocked). */
export function isRunStopped(
  thread: InternalThreadState,
  entry: ThreadLedgerEntry | null,
  runId?: string | null,
  turnId?: string | null,
): boolean {
  if (runId && thread.stoppedRunIds.has(runId)) return true;
  if (entry) {
    const distinctNewRun = isNonNullString(runId) && entry.runId !== null && entry.runId !== runId;
    if (
      !distinctNewRun &&
      (entry.stopRequested ||
        entry.phase === "stopping" ||
        (entry.phase === "settled" && entry.stopReason === "user_stop"))
    ) {
      return true;
    }
  }
  if (!runId && turnId && thread.stoppedTurnIds.has(turnId)) return true;
  return false;
}

export function upsertEntryInThread(
  thread: InternalThreadState,
  entry: ThreadLedgerEntry,
  existingIdx: number,
): void {
  const nextEntries =
    existingIdx !== -1
      ? thread.ledger.entries.map((e, i) => (i === existingIdx ? entry : e))
      : [...thread.ledger.entries, entry];
  thread.ledger = {
    ...thread.ledger,
    entries: nextEntries,
  };
}

function updateFiberLocksFromConflict(
  store: InternalStoreState,
  thread: InternalThreadState,
  event: Extract<ThreadLedgerEvent, { kind: "conflict_409" }>,
  priorSuspendedByEntry: ReadonlyMap<string, string>,
): void {
  const err = event.error;
  const route = routeConflict409(err);
  store.conflictSeq += 1;
  thread.conflicts = [
    ...thread.conflicts,
    {
      id: `conflict_${store.conflictSeq}`,
      code: err.code,
      route,
      entryId: event.entryId ?? null,
      occurredAtMs: event.occurredAtMs,
      error: err,
    },
  ];

  if (err.code === "stale_run_basis" && err.compartmentShredded !== true) {
    thread.basisStale = true;
  }

  // M3: Synchronize both explicit `err.fiberId` AND any entry fiber cleared by reconciliation (e.g. stale_run_basis).
  const affectedFiberIds = new Set<string>();
  if (isNonNullString(err.fiberId)) affectedFiberIds.add(err.fiberId);
  for (const entry of thread.ledger.entries) {
    const priorFiber = priorSuspendedByEntry.get(entry.entryId);
    if (priorFiber && entry.suspendedFiberId === null) {
      affectedFiberIds.add(priorFiber);
    }
  }

  for (const targetFiberId of affectedFiberIds) {
    const existing = store.fiberLocks.get(targetFiberId);
    if (err.code === "already_settled") {
      store.fiberLocks.set(targetFiberId, {
        fiberId: targetFiberId,
        spaceId: thread.spaceId,
        conversationId: thread.conversationId,
        entryId: event.entryId ?? existing?.entryId ?? null,
        botId: existing?.botId ?? null,
        botCompartmentId: existing?.botCompartmentId ?? null,
        state: "settled",
        approved: existing?.approved ?? null,
        sourceSurface: existing?.sourceSurface ?? null,
        lockedAtMs: existing?.lockedAtMs ?? null,
        settledAtMs: event.occurredAtMs,
        invalidationReason: null,
        cardMeta: existing?.cardMeta ?? null,
      });
    } else if (err.code === "wake_rejected" || err.code === "stale_run_basis") {
      store.fiberLocks.set(targetFiberId, {
        fiberId: targetFiberId,
        spaceId: thread.spaceId,
        conversationId: thread.conversationId,
        entryId: event.entryId ?? existing?.entryId ?? null,
        botId: existing?.botId ?? null,
        botCompartmentId: existing?.botCompartmentId ?? null,
        state: "stale",
        approved: existing?.approved ?? null,
        sourceSurface: existing?.sourceSurface ?? null,
        lockedAtMs: existing?.lockedAtMs ?? null,
        settledAtMs: event.occurredAtMs,
        invalidationReason: err.reason ?? err.wakeState ?? err.code,
        cardMeta: existing?.cardMeta ?? null,
      });
    }
  }
}

export function dispatchThreadEventInternal(
  store: InternalStoreState,
  thread: InternalThreadState,
  event: ThreadLedgerEvent,
): { result: ThreadLedgerReconcileResult; dirtyThreads: Set<ThreadId> } {
  const dirtyThreads = new Set<ThreadId>();

  // B3: Ensure compartment-matched shreds & bot-only shreds stay 100% consistent between store and return value.
  if (event.kind === "shredded_410") {
    const isBotOnly = !isNonNullString(event.error.shreddedSpaceId) && isNonNullString(event.error.shreddedBotId);
    const baseResult = reconcileThreadLedger(thread.ledger, event);
    const purged = purgeShreddedCompartmentAcrossStore(store, {
      compartmentId: event.error.compartmentId ?? (isBotOnly ? null : thread.compartmentId),
      shreddedSpaceId: event.error.shreddedSpaceId ?? (isBotOnly ? null : thread.spaceId),
      shreddedBotId: event.error.shreddedBotId ?? null,
      isBotOnly,
      cursor: event.error.snapshotCursor,
    });
    for (const id of purged) dirtyThreads.add(id);
    return {
      result: {
        ...baseResult,
        nextState: thread.ledger,
        actions: thread.ledger.tombstoned || isBotOnly ? ["purge_local_cache"] : baseResult.actions,
      },
      dirtyThreads,
    };
  }

  if (event.kind === "ws_event" && event.event.type === "compartment.shredded") {
    const baseResult = reconcileThreadLedger(thread.ledger, event);
    const payload = event.event.payload;
    const compId = isNonNullString(payload.compartmentId) ? payload.compartmentId : event.event.entityId ?? null;
    const spaceId = isNonNullString(payload.shreddedSpaceId) ? payload.shreddedSpaceId : event.event.spaceId;
    const botId = isNonNullString(payload.shreddedBotId) ? payload.shreddedBotId : null;
    const isBotOnly = !isNonNullString(spaceId) && isNonNullString(botId);
    const purged = purgeShreddedCompartmentAcrossStore(store, {
      compartmentId: compId,
      shreddedSpaceId: spaceId,
      shreddedBotId: botId,
      isBotOnly,
      cursor: event.event.cursor,
    });
    for (const id of purged) dirtyThreads.add(id);
    return {
      result: {
        ...baseResult,
        nextState: thread.ledger,
        actions: thread.ledger.tombstoned || isBotOnly ? ["purge_local_cache"] : baseResult.actions,
      },
      dirtyThreads,
    };
  }

  // Capture prior suspended fibers before 409 or s2.fiber_resumed reconciliation (B2 / M3).
  const priorSuspendedByEntry = new Map<string, string>();
  const priorEntryByFiber = new Map<string, string>();
  if (event.kind === "conflict_409" || (event.kind === "ws_event" && event.event.type === "s2.fiber_resumed")) {
    for (const entry of thread.ledger.entries) {
      if (entry.suspendedFiberId !== null) {
        priorSuspendedByEntry.set(entry.entryId, entry.suspendedFiberId);
        priorEntryByFiber.set(entry.suspendedFiberId, entry.entryId);
      }
    }
  }

  const result = reconcileThreadLedger(thread.ledger, event);

  if (result.nextState !== thread.ledger) {
    thread.ledger = result.nextState;
    store.highWaterCursor = Math.max(store.highWaterCursor, thread.ledger.localAppliedCursor);
    dirtyThreads.add(thread.threadId);
  }

  let extraActions: ThreadLedgerEffectAction[] = [];

  if (result.applied) {
    if (event.kind === "explicit_stop") {
      recordStopLatches(thread, event.runId, null);
    } else if (event.kind === "http_snapshot") {
      thread.lastSnapshotRequestedAtMs = Math.max(thread.lastSnapshotRequestedAtMs, event.requestedAtMs);
    } else if (event.kind === "conflict_409") {
      if (event.error.code === "stale_run_basis" && event.error.compartmentShredded === true) {
        const purged = purgeShreddedCompartmentAcrossStore(store, {
          compartmentId: event.error.capturedBasis?.compartmentId ?? thread.compartmentId,
          shreddedSpaceId: event.error.capturedBasis?.spaceId ?? event.error.spaceId ?? thread.spaceId,
          cursor: event.error.snapshotCursor,
        });
        for (const id of purged) dirtyThreads.add(id);
      } else {
        updateFiberLocksFromConflict(store, thread, event, priorSuspendedByEntry);
        dirtyThreads.add(thread.threadId);
      }
    } else if (event.kind === "ws_event") {
      extraActions = applyWsSideEffects(store, thread, event.event, dirtyThreads, priorEntryByFiber);
    } else if (event.kind === "outbox_batch") {
      for (const id of event.itemIds) thread.seenOutboxItemIds.add(id);
      thread.seenOutboxBatchIds.add(event.batchId);
    }

    if (!thread.ledger.tombstoned) {
      syncFiberLocksFromEntries(store, thread);
    }
  }

  const finalResult =
    extraActions.length > 0
      ? { ...result, actions: dedupeActions([...result.actions, ...extraActions]) }
      : result;
  return { result: finalResult, dirtyThreads };
}

function normalizeEffectState(raw: string | null): DetachedRunStatusView["effectState"] | null {
  if (!raw) return null;
  if (raw === "OutcomeUnknown" || raw === "outcome_unknown") return "outcome_unknown";
  if (raw === "Dispatched" || raw === "dispatched") return "dispatched";
  if (raw === "Confirmed" || raw === "confirmed") return "confirmed";
  if (raw === "compensation_incomplete") return "compensation_incomplete";
  if (raw === "rolled_back") return "rolled_back";
  if (raw === "staged") return "staged";
  if (raw === "none") return "none";
  return null;
}

function applyWsSideEffects(
  store: InternalStoreState,
  thread: InternalThreadState,
  daemonEv: Extract<ThreadLedgerEvent, { kind: "ws_event" }>["event"],
  dirtyThreads: Set<ThreadId>,
  priorEntryByFiber: ReadonlyMap<string, string>,
): ThreadLedgerEffectAction[] {
  const payload = daemonEv.payload;
  const botId = isNonNullString(payload.botId) ? payload.botId : null;
  const botCompartmentId = isNonNullString(payload.botCompartmentId) ? payload.botCompartmentId : null;

  if (daemonEv.type === "note.updated") {
    const noteId = isNonNullString(payload.noteId) ? payload.noteId : daemonEv.entityId ?? null;
    const revision = typeof payload.revision === "number" ? payload.revision : null;
    if (noteId && revision !== null) {
      const prev = thread.noteRevisions.get(noteId);
      if (!prev || revision >= prev.revision) {
        thread.noteRevisions.set(noteId, {
          noteId,
          revision,
          updatedAtMs: daemonEv.timestampMs,
          source: isNonNullString(payload.source) ? payload.source : null,
        });
        dirtyThreads.add(thread.threadId);
      }
    }
    return [];
  }

  if (daemonEv.type === "outbox.batch_delivered") {
    // M5: Mirror WS-delivered outbox batch/items into dedup sets so subsequent HTTP fetch never duplicates.
    if (isNonNullString(payload.batchId)) thread.seenOutboxBatchIds.add(payload.batchId);
    if (Array.isArray(payload.itemIds)) {
      for (const id of payload.itemIds) {
        if (isNonNullString(id)) thread.seenOutboxItemIds.add(id);
      }
    }
    return [];
  }

  if (daemonEv.type === "s2.fiber_suspended") {
    const fId = isNonNullString(payload.fiberId)
      ? payload.fiberId
      : isNonNullString(payload.suspendedFiberId)
        ? payload.suspendedFiberId
        : daemonEv.entityId ?? null;
    if (fId) {
      const idx = findEntryIndex(thread.ledger.entries, { fiberId: fId });
      const entryId = idx !== -1 ? thread.ledger.entries[idx]!.entryId : null;
      if (entryId && (botId || botCompartmentId)) {
        const aux = getOrCreateEntryAuxMeta(thread, entryId);
        aux.botId = botId ?? aux.botId;
        aux.botCompartmentId = botCompartmentId ?? aux.botCompartmentId;
      }
      ensurePendingFiberLock(store, {
        fiberId: fId,
        spaceId: thread.spaceId,
        conversationId: thread.conversationId,
        entryId,
        botId,
        botCompartmentId,
      });
      dirtyThreads.add(thread.threadId);
    }
    return [];
  }

  if (daemonEv.type === "s2.run_settled") {
    const runId = isNonNullString(payload.runId) ? payload.runId : daemonEv.entityId ?? null;
    const turnId = isNonNullString(payload.turnId) ? payload.turnId : null;
    const idx = findEntryIndex(thread.ledger.entries, { runId, turnId });
    if (idx !== -1) {
      const entry = thread.ledger.entries[idx]!;
      const aux = getOrCreateEntryAuxMeta(thread, entry.entryId);
      const runStatus = isNonNullString(payload.runStatus)
        ? (payload.runStatus as DetachedRunStatusView["runStatus"])
        : null;
      const effectState = normalizeEffectState(isNonNullString(payload.effectState) ? payload.effectState : null);
      const unknownIds = Array.isArray(payload.unknownEffectIds)
        ? payload.unknownEffectIds.filter((id): id is string => isNonNullString(id))
        : [];
      aux.runStatus = runStatus ?? aux.runStatus;
      aux.effectState = effectState ?? aux.effectState;
      aux.unknownEffectIds = dedupeAppend(aux.unknownEffectIds, unknownIds);
      aux.botId = botId ?? aux.botId;
      aux.botCompartmentId = botCompartmentId ?? aux.botCompartmentId;
      aux.terminalOutcome = resolveHonestTerminalOutcome({
        runStatus: aux.runStatus,
        stopReason: entry.stopReason,
        effectState: aux.effectState,
        unknownEffectIds: aux.unknownEffectIds,
        replayForbidden: entry.replayForbidden,
      });
      if (entry.stopRequested || entry.stopReason === "user_stop") {
        recordStopLatches(thread, runId, turnId);
      }
    }
    return [];
  }

  // B2: Live `s2.fiber_resumed` settles old fiber (`approved === false` -> `"rejected"`), registers chained
  // new `suspendedFiberId` lock, and updates `aux` (`runStatus`, `effectState`, `terminalOutcome`, Rule 9).
  if (daemonEv.type === "s2.fiber_resumed") {
    const resolvedFiberId = isNonNullString(payload.fiberId) ? payload.fiberId : daemonEv.entityId ?? null;
    const chainedFiberId =
      isNonNullString(payload.suspendedFiberId) && payload.suspendedFiberId !== resolvedFiberId
        ? payload.suspendedFiberId
        : null;
    const approved = typeof payload.approved === "boolean" ? payload.approved : undefined;
    const runId = isNonNullString(payload.runId) ? payload.runId : null;
    const turnId = isNonNullString(payload.turnId) ? payload.turnId : null;

    if (resolvedFiberId) {
      const existing = store.fiberLocks.get(resolvedFiberId);
      store.fiberLocks.set(resolvedFiberId, {
        fiberId: resolvedFiberId,
        spaceId: thread.spaceId,
        conversationId: thread.conversationId,
        entryId: existing?.entryId ?? null,
        botId: botId ?? existing?.botId ?? null,
        botCompartmentId: botCompartmentId ?? existing?.botCompartmentId ?? null,
        state: approved === false ? "rejected" : "settled",
        approved: approved ?? existing?.approved ?? null,
        sourceSurface: existing?.sourceSurface ?? null,
        lockedAtMs: existing?.lockedAtMs ?? null,
        settledAtMs: daemonEv.timestampMs,
        invalidationReason: null,
        cardMeta: existing?.cardMeta ?? null,
      });
    }

    const priorEntryId =
      (resolvedFiberId ? priorEntryByFiber.get(resolvedFiberId) ?? store.fiberLocks.get(resolvedFiberId)?.entryId : null) ??
      null;
    const idx = findEntryIndex(thread.ledger.entries, {
      entryId: priorEntryId,
      fiberId: chainedFiberId ?? resolvedFiberId,
      runId,
      turnId,
    });
    const entry = idx !== -1 ? thread.ledger.entries[idx]! : null;
    if (chainedFiberId) {
      ensurePendingFiberLock(store, {
        fiberId: chainedFiberId,
        spaceId: thread.spaceId,
        conversationId: thread.conversationId,
        entryId: entry?.entryId ?? null,
        botId,
        botCompartmentId,
      });
    }

    if (entry) {
      const aux = getOrCreateEntryAuxMeta(thread, entry.entryId);
      const runStatus = isNonNullString(payload.runStatus)
        ? (payload.runStatus as DetachedRunStatusView["runStatus"])
        : null;
      const rawEffect = isNonNullString(payload.effectState) ? payload.effectState : null;
      const effectState = normalizeEffectState(rawEffect);
      const unknownIds = Array.isArray(payload.unknownEffectIds)
        ? payload.unknownEffectIds.filter((id): id is string => isNonNullString(id))
        : [];
      const continuationCompleted =
        typeof payload.continuationCompleted === "boolean" ? payload.continuationCompleted : undefined;

      aux.runStatus = runStatus ?? aux.runStatus;
      aux.effectState = effectState ?? aux.effectState;
      aux.unknownEffectIds = dedupeAppend(aux.unknownEffectIds, unknownIds);
      aux.botId = botId ?? aux.botId;
      aux.botCompartmentId = botCompartmentId ?? aux.botCompartmentId;
      aux.terminalOutcome =
        entry.phase === "settled"
          ? resolveHonestTerminalOutcome({
              runStatus: aux.runStatus,
              stopReason: entry.stopReason,
              effectState: rawEffect ?? aux.effectState,
              unknownEffectIds: aux.unknownEffectIds,
              replayForbidden: entry.replayForbidden,
              resumeStatus: approved === false ? "rejected" : null,
              continuationCompleted,
            })
          : null;
    }

    dirtyThreads.add(thread.threadId);
    return [];
  }

  // M2: Match `workspace_grant.revoked` by BOTH `staledFiberIds` AND `canonicalMountRoot`!
  if (daemonEv.type === "workspace_grant.revoked") {
    const staledSet = new Set(
      Array.isArray(payload.staledFiberIds)
        ? payload.staledFiberIds.filter((id): id is string => isNonNullString(id))
        : [],
    );
    const revokedRoot = isNonNullString(payload.canonicalMountRoot) ? payload.canonicalMountRoot : null;
    const newlyStaledFibers = new Set<string>();

    for (const [fId, lock] of store.fiberLocks) {
      if (lock.spaceId !== thread.spaceId || lock.conversationId !== thread.conversationId) continue;
      if (lock.state !== "pending" && lock.state !== "in_flight") continue;
      const matchesMount =
        revokedRoot !== null &&
        (lock.cardMeta?.targetMountRoot === revokedRoot ||
          lock.cardMeta?.grantProposal?.canonicalMountRoot === revokedRoot);
      if (staledSet.has(fId) || matchesMount) {
        store.fiberLocks.set(fId, {
          ...lock,
          state: "stale",
          settledAtMs: daemonEv.timestampMs,
          invalidationReason: "GrantRevoked",
        });
        newlyStaledFibers.add(fId);
      }
    }

    if (newlyStaledFibers.size > 0) {
      let entryMutated = false;
      const nextEntries = thread.ledger.entries.map((entry) => {
        if (entry.suspendedFiberId !== null && newlyStaledFibers.has(entry.suspendedFiberId)) {
          entryMutated = true;
          return {
            ...entry,
            fiberDecisionState: "stale" as const,
            suspendedFiberId: null,
            lastAppliedCursor: Math.max(entry.lastAppliedCursor, daemonEv.cursor),
            lastUpdatedAtMs: Math.max(entry.lastUpdatedAtMs, daemonEv.timestampMs),
          };
        }
        return entry;
      });
      if (entryMutated) {
        thread.ledger = { ...thread.ledger, entries: nextEntries };
      }
      dirtyThreads.add(thread.threadId);
      return ["invalidate_fiber_card"];
    }
    return [];
  }

  if (daemonEv.type === "space.deleted" || daemonEv.type === "shared_space.tombstoned") {
    const purged = purgeShreddedCompartmentAcrossStore(store, {
      compartmentId: isNonNullString(payload.compartmentId) ? payload.compartmentId : null,
      shreddedSpaceId: thread.spaceId,
      cursor: daemonEv.cursor,
    });
    for (const id of purged) dirtyThreads.add(id);
  }

  return [];
}

export function applyWsHubFrameToStore(
  store: InternalStoreState,
  frame: WsHubInboundFrame,
  receivedAtMs = 0,
): LedgerMutationOutcome {
  if (frame.type === "synced" || frame.type === "pong") {
    const nextCursor = Math.max(store.highWaterCursor, frame.cursor);
    const dirtyThreads = new Set<ThreadId>();
    const errorCleared = frame.type === "synced" && store.lastTransportError !== null;
    const changed =
      store.connectionState !== "connected" ||
      nextCursor !== store.highWaterCursor ||
      errorCleared ||
      (frame.type === "synced" && receivedAtMs > 0);
    store.connectionState = "connected";
    store.highWaterCursor = nextCursor;
    if (frame.type === "synced") {
      store.lastSyncedAtMs = receivedAtMs > 0 ? receivedAtMs : (store.lastSyncedAtMs ?? 0);
      store.lastTransportError = null;
      restoreObserversOnReconnect(store, dirtyThreads);
    }
    if (changed || dirtyThreads.size > 0) commitStoreChanges(store, dirtyThreads);
    return { applied: true, triggeredRules: ["R1_MONOTONIC_CURSOR_FENCE"], actions: ["none"] };
  }

  if (frame.type === "error") {
    store.lastTransportError = frame.message;
    commitStoreChanges(store, new Set());
    return {
      applied: false,
      triggeredRules: ["R6_DISCONNECT_DETACH_ONLY"],
      rejectedReason: frame.message,
      actions: ["none"],
    };
  }

  const daemonEv = DaemonEventSchema.parse(frame.event);
  const payload = daemonEv.payload;

  // B3: Handle ALL tombstone events BEFORE thread lookup so zero-thread spaces still get tombstoned.
  if (daemonEv.type === "compartment.shredded") {
    const compId = isNonNullString(payload.compartmentId) ? payload.compartmentId : daemonEv.entityId ?? null;
    const spaceId = isNonNullString(payload.shreddedSpaceId) ? payload.shreddedSpaceId : daemonEv.spaceId;
    const botId = isNonNullString(payload.shreddedBotId) ? payload.shreddedBotId : null;
    const isBotOnly = !isNonNullString(spaceId) && isNonNullString(botId);
    const purged = purgeShreddedCompartmentAcrossStore(store, {
      compartmentId: compId,
      shreddedSpaceId: spaceId,
      shreddedBotId: botId,
      isBotOnly,
      cursor: daemonEv.cursor,
    });
    commitStoreChanges(store, purged);
    return {
      applied: true,
      triggeredRules: ["R3_TOMBSTONE_PURGE_ON_410"],
      actions: ["purge_local_cache"],
    };
  }

  if (daemonEv.type === "space.deleted" || daemonEv.type === "shared_space.tombstoned") {
    const targetSpaceId =
      daemonEv.spaceId ?? daemonEv.entityId ?? (isNonNullString(payload.spaceId) ? payload.spaceId : null);
    const compId = isNonNullString(payload.compartmentId) ? payload.compartmentId : null;
    const purged = purgeShreddedCompartmentAcrossStore(store, {
      compartmentId: compId,
      shreddedSpaceId: targetSpaceId,
      cursor: daemonEv.cursor,
    });
    commitStoreChanges(store, purged);
    return {
      applied: true,
      triggeredRules: ["R3_TOMBSTONE_PURGE_ON_410"],
      actions: ["purge_local_cache"],
    };
  }

  // B3: Reject WS events belonging to shredded spaces OR shredded bots / bot compartments.
  if (daemonEv.spaceId !== null && isSpaceOrCompartmentShredded(store, daemonEv.spaceId)) {
    return {
      applied: false,
      triggeredRules: ["R3_TOMBSTONE_PURGE_ON_410"],
      rejectedReason: `Rejected WS event '${daemonEv.type}' for shredded space '${daemonEv.spaceId}'`,
      actions: ["none"],
    };
  }
  const evBotId = isNonNullString(payload.botId) ? payload.botId : null;
  const evBotCompId = isNonNullString(payload.botCompartmentId) ? payload.botCompartmentId : null;
  const evCompId = isNonNullString(payload.compartmentId) ? payload.compartmentId : null;
  if (isBotShredded(store, evBotId, evBotCompId) || (evCompId !== null && store.shreddedCompartmentIds.has(evCompId))) {
    return {
      applied: false,
      triggeredRules: ["R3_TOMBSTONE_PURGE_ON_410"],
      rejectedReason: `Rejected WS event '${daemonEv.type}' for shredded bot/compartment '${evBotId ?? evBotCompId ?? evCompId}'`,
      actions: ["none"],
    };
  }

  const payloadConvId = isNonNullString(payload.conversationId) ? payload.conversationId : null;
  const isRunOrFiberEvent =
    daemonEv.type === "s2.run_started" ||
    daemonEv.type === "s2.run_updated" ||
    daemonEv.type === "s2.run_settled" ||
    daemonEv.type === "s2.fiber_suspended" ||
    daemonEv.type === "s2.fiber_resumed";
  // B2 + M2: `entityId` is `runId` ONLY for `s2.run_*`; `s2.fiber_resumed` routes by OLD `payload.fiberId ?? entityId`.
  const evRunId = isNonNullString(payload.runId)
    ? payload.runId
    : daemonEv.type.startsWith("s2.run_")
      ? (daemonEv.entityId ?? null)
      : null;
  const evTurnId = isNonNullString(payload.turnId) ? payload.turnId : null;
  const evFiberId =
    daemonEv.type === "s2.fiber_resumed"
      ? isNonNullString(payload.fiberId)
        ? payload.fiberId
        : (daemonEv.entityId ?? null)
      : isNonNullString(payload.suspendedFiberId)
        ? payload.suspendedFiberId
        : isNonNullString(payload.fiberId)
          ? payload.fiberId
          : daemonEv.type === "s2.fiber_suspended"
            ? (daemonEv.entityId ?? null)
            : null;

  const spaceThreads: InternalThreadState[] = [];
  for (const thread of store.threads.values()) {
    if (daemonEv.spaceId !== null && thread.spaceId !== daemonEv.spaceId) continue;
    if (payloadConvId !== null && thread.conversationId !== payloadConvId) continue;
    spaceThreads.push(thread);
  }

  let targets = spaceThreads;
  if (payloadConvId === null && isRunOrFiberEvent && spaceThreads.length > 1) {
    const lockOwner = evFiberId ? store.fiberLocks.get(evFiberId) : null;
    targets = spaceThreads.filter(
      (t) =>
        findEntryIndex(t.ledger.entries, { runId: evRunId, turnId: evTurnId, fiberId: evFiberId }) !== -1 ||
        (lockOwner !== null && lockOwner !== undefined && lockOwner.conversationId === t.conversationId),
    );
  }

  if (targets.length === 0) {
    if (daemonEv.cursor <= store.highWaterCursor) {
      return {
        applied: false,
        triggeredRules: ["R1_MONOTONIC_CURSOR_FENCE"],
        rejectedReason: `WS event cursor (${daemonEv.cursor}) <= highWaterCursor (${store.highWaterCursor})`,
        actions: ["none"],
      };
    }
    store.highWaterCursor = daemonEv.cursor;
    commitStoreChanges(store, new Set());
    return { applied: true, triggeredRules: ["R1_MONOTONIC_CURSOR_FENCE"], actions: ["none"] };
  }

  const dirtyThreads = new Set<ThreadId>();
  const allRules: ThreadLedgerRuleId[] = [];
  const allActions: ThreadLedgerEffectAction[] = [];
  let anyApplied = false;
  let lastRejected: string | undefined;

  for (const thread of targets) {
    const { result, dirtyThreads: subDirty } = dispatchThreadEventInternal(store, thread, {
      kind: "ws_event",
      event: daemonEv,
    });
    for (const id of subDirty) dirtyThreads.add(id);
    allRules.push(...result.triggeredRules);
    allActions.push(...result.actions);
    if (result.applied) anyApplied = true;
    else if (result.rejectedReason) lastRejected = result.rejectedReason;
  }

  if (dirtyThreads.size > 0) {
    commitStoreChanges(store, dirtyThreads);
  }

  return {
    applied: anyApplied,
    triggeredRules: dedupeRules(allRules.length > 0 ? allRules : ["R1_MONOTONIC_CURSOR_FENCE"]),
    ...(anyApplied ? {} : lastRejected ? { rejectedReason: lastRejected } : {}),
    actions: dedupeActions(allActions),
  };
}
