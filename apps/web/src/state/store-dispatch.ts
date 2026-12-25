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
  getOrCreateEntryAuxMeta,
  isSpaceOrCompartmentShredded,
  mergeToolSummaryList,
  purgeShreddedCompartmentAcrossStore,
  syncFiberLocksFromEntries,
  type InternalStoreState,
  type InternalThreadState,
} from "./store-state.ts";
import type {
  LedgerMutationOutcome,
  RegisterThreadOptions,
  StreamFragmentInput,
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
): { thread: InternalThreadState; created: boolean } {
  const threadId = makeThreadId(spaceId, conversationId);
  const existing = store.threads.get(threadId);
  if (existing) {
    if (options?.compartmentId && !existing.compartmentId) {
      existing.compartmentId = options.compartmentId;
      if (isSpaceOrCompartmentShredded(store, spaceId, options.compartmentId)) {
        purgeShreddedCompartmentAcrossStore(store, {
          compartmentId: options.compartmentId,
          shreddedSpaceId: spaceId,
        });
      }
    }
    return { thread: existing, created: false };
  }

  const compartmentId = options?.compartmentId ?? null;
  const alreadyShredded = isSpaceOrCompartmentShredded(store, spaceId, compartmentId);
  const baseLedger =
    options?.initialSnapshot && !alreadyShredded
      ? {
          ...options.initialSnapshot,
          shreddedCompartmentIds: dedupeAppend(options.initialSnapshot.shreddedCompartmentIds, [
            ...store.shreddedCompartmentIds,
          ]),
          shreddedSpaceIds: dedupeAppend(options.initialSnapshot.shreddedSpaceIds, [...store.shreddedSpaceIds]),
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
  return { thread, created: true };
}

export function recordStopLatches(thread: InternalThreadState, runId?: string | null, turnId?: string | null): void {
  if (runId) thread.stoppedRunIds.add(runId);
  if (turnId) thread.stoppedTurnIds.add(turnId);
}

export function isRunStopped(
  thread: InternalThreadState,
  entry: ThreadLedgerEntry | null,
  runId?: string | null,
  turnId?: string | null,
): boolean {
  if (
    entry &&
    (entry.stopRequested ||
      entry.phase === "stopping" ||
      (entry.phase === "settled" && entry.stopReason === "user_stop"))
  ) {
    return true;
  }
  if (runId && thread.stoppedRunIds.has(runId)) return true;
  if (turnId && thread.stoppedTurnIds.has(turnId)) return true;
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

function updateFiberLockFromConflict(
  store: InternalStoreState,
  thread: InternalThreadState,
  event: Extract<ThreadLedgerEvent, { kind: "conflict_409" }>,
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

  const targetFiberId = err.fiberId ?? null;
  if (targetFiberId) {
    const existing = store.fiberLocks.get(targetFiberId);
    if (err.code === "already_settled") {
      store.fiberLocks.set(targetFiberId, {
        fiberId: targetFiberId,
        spaceId: thread.spaceId,
        conversationId: thread.conversationId,
        entryId: event.entryId ?? existing?.entryId ?? null,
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

  if (event.kind === "shredded_410") {
    const result = reconcileThreadLedger(thread.ledger, event);
    const purged = purgeShreddedCompartmentAcrossStore(store, {
      compartmentId: event.error.compartmentId ?? thread.compartmentId,
      shreddedSpaceId: event.error.shreddedSpaceId ?? thread.spaceId,
      cursor: event.error.snapshotCursor,
    });
    for (const id of purged) dirtyThreads.add(id);
    return { result, dirtyThreads };
  }

  if (event.kind === "ws_event" && event.event.type === "compartment.shredded") {
    const result = reconcileThreadLedger(thread.ledger, event);
    const payload = event.event.payload;
    const compId = isNonNullString(payload.compartmentId) ? payload.compartmentId : event.event.entityId ?? null;
    const spaceId = isNonNullString(payload.shreddedSpaceId) ? payload.shreddedSpaceId : null;
    const purged = purgeShreddedCompartmentAcrossStore(store, {
      compartmentId: compId,
      shreddedSpaceId: spaceId,
      cursor: event.event.cursor,
    });
    for (const id of purged) dirtyThreads.add(id);
    return { result, dirtyThreads };
  }

  const result = reconcileThreadLedger(thread.ledger, event);

  if (result.nextState !== thread.ledger) {
    thread.ledger = result.nextState;
    store.highWaterCursor = Math.max(store.highWaterCursor, thread.ledger.localAppliedCursor);
    dirtyThreads.add(thread.threadId);
  }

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
        updateFiberLockFromConflict(store, thread, event);
        dirtyThreads.add(thread.threadId);
      }
    } else if (event.kind === "ws_event") {
      applyWsSideEffects(store, thread, event.event, dirtyThreads);
    } else if (event.kind === "outbox_batch") {
      for (const id of event.itemIds) thread.seenOutboxItemIds.add(id);
      thread.seenOutboxBatchIds.add(event.batchId);
    }

    if (!thread.ledger.tombstoned) {
      syncFiberLocksFromEntries(store, thread);
    }
  }

  return { result, dirtyThreads };
}

function applyWsSideEffects(
  store: InternalStoreState,
  thread: InternalThreadState,
  daemonEv: Extract<ThreadLedgerEvent, { kind: "ws_event" }>["event"],
  dirtyThreads: Set<ThreadId>,
): void {
  if (daemonEv.type === "note.updated") {
    const noteId = isNonNullString(daemonEv.payload.noteId)
      ? daemonEv.payload.noteId
      : daemonEv.entityId ?? null;
    const revision = typeof daemonEv.payload.revision === "number" ? daemonEv.payload.revision : null;
    if (noteId && revision !== null) {
      const prev = thread.noteRevisions.get(noteId);
      if (!prev || revision >= prev.revision) {
        thread.noteRevisions.set(noteId, {
          noteId,
          revision,
          updatedAtMs: daemonEv.timestampMs,
          source: isNonNullString(daemonEv.payload.source) ? daemonEv.payload.source : null,
        });
        dirtyThreads.add(thread.threadId);
      }
    }
    return;
  }

  if (daemonEv.type === "s2.run_settled") {
    const runId = isNonNullString(daemonEv.payload.runId) ? daemonEv.payload.runId : daemonEv.entityId ?? null;
    const turnId = isNonNullString(daemonEv.payload.turnId) ? daemonEv.payload.turnId : null;
    const idx = findEntryIndex(thread.ledger.entries, { runId, turnId });
    if (idx !== -1) {
      const entry = thread.ledger.entries[idx]!;
      const aux = getOrCreateEntryAuxMeta(thread, entry.entryId);
      const runStatus = isNonNullString(daemonEv.payload.runStatus)
        ? (daemonEv.payload.runStatus as DetachedRunStatusView["runStatus"])
        : null;
      const effectState = isNonNullString(daemonEv.payload.effectState)
        ? (daemonEv.payload.effectState as NonNullable<DetachedRunStatusView["effectState"]>)
        : null;
      const unknownIds = Array.isArray(daemonEv.payload.unknownEffectIds)
        ? daemonEv.payload.unknownEffectIds.filter((id): id is string => isNonNullString(id))
        : [];
      aux.runStatus = runStatus ?? aux.runStatus;
      aux.effectState = effectState ?? aux.effectState;
      aux.unknownEffectIds = dedupeAppend(aux.unknownEffectIds, unknownIds);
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
    return;
  }

  if (daemonEv.type === "s2.fiber_resumed") {
    const fId = isNonNullString(daemonEv.payload.fiberId)
      ? daemonEv.payload.fiberId
      : isNonNullString(daemonEv.payload.suspendedFiberId)
        ? daemonEv.payload.suspendedFiberId
        : null;
    if (fId) {
      const existing = store.fiberLocks.get(fId);
      store.fiberLocks.set(fId, {
        fiberId: fId,
        spaceId: thread.spaceId,
        conversationId: thread.conversationId,
        entryId: existing?.entryId ?? null,
        state: "settled",
        approved: existing?.approved ?? null,
        sourceSurface: existing?.sourceSurface ?? null,
        lockedAtMs: existing?.lockedAtMs ?? null,
        settledAtMs: daemonEv.timestampMs,
        invalidationReason: null,
        cardMeta: existing?.cardMeta ?? null,
      });
    }
    return;
  }

  if (daemonEv.type === "workspace_grant.revoked") {
    const staled = Array.isArray(daemonEv.payload.staledFiberIds)
      ? daemonEv.payload.staledFiberIds.filter((id): id is string => isNonNullString(id))
      : [];
    for (const fId of staled) {
      const existing = store.fiberLocks.get(fId);
      if (existing) {
        store.fiberLocks.set(fId, {
          ...existing,
          state: "stale",
          settledAtMs: daemonEv.timestampMs,
          invalidationReason: "GrantRevoked",
        });
      }
    }
    return;
  }

  if (daemonEv.type === "space.deleted") {
    const purged = purgeShreddedCompartmentAcrossStore(store, {
      shreddedSpaceId: thread.spaceId,
      cursor: daemonEv.cursor,
    });
    for (const id of purged) dirtyThreads.add(id);
  }
}

export function applyWsHubFrameToStore(
  store: InternalStoreState,
  frame: WsHubInboundFrame,
  receivedAtMs = 0,
): LedgerMutationOutcome {
  if (frame.type === "synced" || frame.type === "pong") {
    const nextCursor = Math.max(store.highWaterCursor, frame.cursor);
    const changed =
      store.connectionState !== "connected" ||
      nextCursor !== store.highWaterCursor ||
      (frame.type === "synced" && receivedAtMs > 0);
    store.connectionState = "connected";
    store.highWaterCursor = nextCursor;
    if (frame.type === "synced") {
      store.lastSyncedAtMs = receivedAtMs > 0 ? receivedAtMs : (store.lastSyncedAtMs ?? 0);
      store.lastTransportError = null;
    }
    if (changed) commitStoreChanges(store, new Set());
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

  if (daemonEv.type === "compartment.shredded") {
    const payload = daemonEv.payload;
    const compId = isNonNullString(payload.compartmentId) ? payload.compartmentId : daemonEv.entityId ?? null;
    const spaceId = isNonNullString(payload.shreddedSpaceId) ? payload.shreddedSpaceId : null;
    const purged = purgeShreddedCompartmentAcrossStore(store, {
      compartmentId: compId,
      shreddedSpaceId: spaceId,
      cursor: daemonEv.cursor,
    });
    commitStoreChanges(store, purged);
    return {
      applied: true,
      triggeredRules: ["R3_TOMBSTONE_PURGE_ON_410"],
      actions: ["purge_local_cache"],
    };
  }

  if (daemonEv.spaceId !== null && isSpaceOrCompartmentShredded(store, daemonEv.spaceId)) {
    return {
      applied: false,
      triggeredRules: ["R3_TOMBSTONE_PURGE_ON_410"],
      rejectedReason: `Rejected WS event '${daemonEv.type}' for shredded space '${daemonEv.spaceId}'`,
      actions: ["none"],
    };
  }

  const payloadConvId = isNonNullString(daemonEv.payload.conversationId) ? daemonEv.payload.conversationId : null;
  const isRunOrFiberEvent =
    daemonEv.type === "s2.run_started" ||
    daemonEv.type === "s2.run_updated" ||
    daemonEv.type === "s2.run_settled" ||
    daemonEv.type === "s2.fiber_suspended" ||
    daemonEv.type === "s2.fiber_resumed";
  const evRunId = isNonNullString(daemonEv.payload.runId) ? daemonEv.payload.runId : daemonEv.entityId ?? null;
  const evTurnId = isNonNullString(daemonEv.payload.turnId) ? daemonEv.payload.turnId : null;
  const evFiberId = isNonNullString(daemonEv.payload.suspendedFiberId)
    ? daemonEv.payload.suspendedFiberId
    : isNonNullString(daemonEv.payload.fiberId)
      ? daemonEv.payload.fiberId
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

export function applyStreamFragmentToStore(
  store: InternalStoreState,
  spaceId: string,
  conversationId: string,
  fragment: StreamFragmentInput,
): LedgerMutationOutcome {
  if (isSpaceOrCompartmentShredded(store, spaceId)) {
    return {
      applied: false,
      triggeredRules: ["R3_TOMBSTONE_PURGE_ON_410"],
      rejectedReason: `Rejected stream fragment for shredded space '${spaceId}'`,
      actions: ["none"],
    };
  }

  const { thread, created } = getOrEnsureThread(store, spaceId, conversationId);
  if (thread.ledger.tombstoned) {
    return {
      applied: false,
      triggeredRules: ["R3_TOMBSTONE_PURGE_ON_410"],
      rejectedReason: `Rejected stream fragment for tombstoned thread '${thread.threadId}'`,
      actions: ["none"],
    };
  }

  const idx = findEntryIndex(thread.ledger.entries, {
    entryId: fragment.entryId,
    runId: fragment.runId ?? null,
    turnId: fragment.turnId ?? null,
  });
  const existing = idx !== -1 ? thread.ledger.entries[idx]! : null;

  if (isRunStopped(thread, existing, fragment.runId, fragment.turnId)) {
    return {
      applied: false,
      triggeredRules: ["R7_DROP_LATE_STREAM_AFTER_STOP"],
      rejectedReason: "Dropped late stream fragment after explicit user stop",
      actions: ["none"],
    };
  }

  const floorCursor = existing ? existing.lastAppliedCursor : thread.ledger.localAppliedCursor;
  if (fragment.cursor !== undefined && fragment.cursor < floorCursor) {
    return {
      applied: false,
      triggeredRules: ["R1_MONOTONIC_CURSOR_FENCE"],
      rejectedReason: `Stream fragment cursor (${fragment.cursor}) < applied cursor (${floorCursor})`,
      actions: ["none"],
    };
  }

  const targetEntryId = existing?.entryId ?? fragment.entryId;
  const existingAux = thread.entryMeta.get(targetEntryId);
  if (existingAux && fragment.sequenceNo <= existingAux.streamProgress.lastSequenceNo) {
    return {
      applied: false,
      triggeredRules: ["R1_MONOTONIC_CURSOR_FENCE"],
      rejectedReason: `Out-of-order/duplicate stream sequenceNo (${fragment.sequenceNo} <= ${existingAux.streamProgress.lastSequenceNo})`,
      actions: ["none"],
    };
  }

  const dirtyThreads = new Set<ThreadId>();
  if (created) dirtyThreads.add(thread.threadId);

  if (fragment.kind === "text") {
    const { result, dirtyThreads: sub } = dispatchThreadEventInternal(store, thread, {
      kind: "stream_chunk",
      entryId: targetEntryId,
      runId: fragment.runId,
      turnId: fragment.turnId,
      cursor: fragment.cursor,
      sequenceNo: fragment.sequenceNo,
      delta: fragment.delta,
      receivedAtMs: fragment.receivedAtMs,
    });
    if (!result.applied) {
      return {
        applied: false,
        triggeredRules: result.triggeredRules,
        ...(result.rejectedReason ? { rejectedReason: result.rejectedReason } : {}),
        actions: result.actions,
      };
    }
    const aux = getOrCreateEntryAuxMeta(thread, targetEntryId);
    aux.streamProgress = { ...aux.streamProgress, lastSequenceNo: fragment.sequenceNo };
    for (const id of sub) dirtyThreads.add(id);
    dirtyThreads.add(thread.threadId);
    commitStoreChanges(store, dirtyThreads);
    return { applied: true, triggeredRules: result.triggeredRules, actions: result.actions };
  }

  const nextCursor = Math.max(thread.ledger.localAppliedCursor, fragment.cursor ?? thread.ledger.localAppliedCursor);
  const nextEntry: ThreadLedgerEntry = existing
    ? {
        ...existing,
        phase: existing.phase === "idle" ? "streaming" : existing.phase,
        turnId: fragment.turnId ?? existing.turnId,
        runId: fragment.runId ?? existing.runId,
        lastAppliedCursor: Math.max(existing.lastAppliedCursor, nextCursor),
        lastUpdatedAtMs: Math.max(existing.lastUpdatedAtMs, fragment.receivedAtMs),
      }
    : {
        entryId: targetEntryId,
        spaceId,
        conversationId,
        turnId: fragment.turnId ?? null,
        runId: fragment.runId ?? null,
        phase: "streaming",
        observerConnected: store.connectionState === "connected",
        stopRequested: false,
        replayForbidden: false,
        suspendedFiberId: null,
        streamText: "",
        lastAppliedCursor: nextCursor,
        lastUpdatedAtMs: fragment.receivedAtMs,
        stopReason: null,
        appliedOutboxItemIds: [],
      };
  upsertEntryInThread(thread, nextEntry, idx);

  const aux = getOrCreateEntryAuxMeta(thread, targetEntryId);
  aux.streamProgress =
    fragment.kind === "thinking"
      ? {
          ...aux.streamProgress,
          thinkingText: `${aux.streamProgress.thinkingText}${fragment.delta}`,
          lastSequenceNo: fragment.sequenceNo,
        }
      : {
          ...aux.streamProgress,
          toolProgress: mergeToolSummaryList(aux.streamProgress.toolProgress, [fragment.tool]),
          lastSequenceNo: fragment.sequenceNo,
        };

  thread.ledger = { ...thread.ledger, localAppliedCursor: nextCursor };
  store.highWaterCursor = Math.max(store.highWaterCursor, nextCursor);
  dirtyThreads.add(thread.threadId);
  commitStoreChanges(store, dirtyThreads);
  return { applied: true, triggeredRules: ["R1_MONOTONIC_CURSOR_FENCE"], actions: ["none"] };
}
