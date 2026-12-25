import {
  ApprovalConfirmationCardMetaSchema,
  CompartmentShreddedErrorSchema,
  type ApprovalConfirmationCardMeta,
  type CompartmentShreddedError,
  type ConversationTurnsResponse,
  type DetachedRunStatusView,
  type MonotonicCursor,
  type OutboxDeliveryBatch,
  type OutboxDeliveryCursor,
  type S2ResumeResponse,
  type S2RunStopResponse,
  type ThreadLedgerEvent,
  type ThreadLedgerReconcileResult,
} from "@silan/contracts";
import {
  asReplayLockedReason,
  findEntryIndex,
  isNonNullString,
  makeThreadId,
  THREAD_ID_SEPARATOR,
} from "./helpers.ts";
import {
  applyWsHubFrameToStore,
  dispatchThreadEventInternal,
  getOrEnsureThread,
  resolveThread,
  upsertEntryInThread,
} from "./store-dispatch.ts";
import { applyStreamFragmentToStore } from "./store-stream.ts";
import {
  reconcileConversationTurnsInStore,
  reconcileResumeResponseInStore,
  reconcileRunStatusInStore,
  reconcileStopResponseInStore,
} from "./store-http-reconcilers.ts";
import { applyOutboxBatchToStore, applyOutboxCursorToStore } from "./store-outbox.ts";
import {
  buildRootSnapshot,
  buildThreadViewSnapshot,
  commitStoreChanges,
  ensurePendingFiberLock,
  isSpaceOrCompartmentShredded,
  purgeShreddedCompartmentAcrossStore,
  restoreObserversOnReconnect,
  type InternalStoreState,
} from "./store-state.ts";
import type {
  BeginFiberDecisionInput,
  ConnectionState,
  FiberLockRecord,
  LedgerMutationOutcome,
  LedgerStoreSnapshot,
  ObserverDetachReason,
  RegisterThreadOptions,
  ReleaseFiberDecisionOptions,
  ReplayGuardResult,
  Shredded410Context,
  StreamFragmentInput,
  ThreadId,
  ThreadSelector,
  ThreadStateLedger,
  ThreadViewSnapshot,
  WsHubInboundFrame,
} from "./types.ts";

export interface CreateThreadStateLedgerOptions {
  readonly initialConnectionState?: ConnectionState;
  readonly initialCursor?: MonotonicCursor;
}

/**
 * Zero-framework, pure TypeScript, browser-safe reactive `ThreadStateLedger` store (`FE-W1a`).
 * Exposes deep-frozen referentially-stable snapshots and `subscribe()` directly compatible with
 * React 19 `useSyncExternalStore` without any DOM, `window`, `localStorage`, or Node dependencies.
 */
export function createThreadStateLedger(options: CreateThreadStateLedgerOptions = {}): ThreadStateLedger {
  const store: InternalStoreState = {
    connectionState: options.initialConnectionState ?? "connected",
    highWaterCursor: options.initialCursor ?? 0,
    lastSyncedAtMs: null,
    lastTransportError: null,
    conflictSeq: 0,
    threads: new Map(),
    conversationIdIndex: new Map(),
    shreddedCompartmentIds: new Set(),
    shreddedSpaceIds: new Set(),
    shreddedBotIds: new Set(),
    fiberLocks: new Map(),
    cachedRootSnapshot: null,
    rootListeners: new Set(),
    threadListeners: new Map(),
    convListeners: new Map(),
  };

  return {
    getSnapshot(): LedgerStoreSnapshot {
      return buildRootSnapshot(store);
    },

    getThreadSnapshot(selector: ThreadSelector): ThreadViewSnapshot | null {
      const thread = resolveThread(store, selector);
      return thread ? buildThreadViewSnapshot(store, thread) : null;
    },

    subscribe(listener: () => void): () => void {
      store.rootListeners.add(listener);
      return () => {
        store.rootListeners.delete(listener);
      };
    },

    // M4: Supports subscribing by plain `conversationId` BEFORE `registerThread(spaceId, conversationId)` is called.
    subscribeThread(selector: ThreadSelector, listener: () => void): () => void {
      if (typeof selector === "string" && !selector.includes(THREAD_ID_SEPARATOR)) {
        let convSet = store.convListeners.get(selector);
        if (!convSet) {
          convSet = new Set();
          store.convListeners.set(selector, convSet);
        }
        convSet.add(listener);
        return () => {
          convSet?.delete(listener);
          if (convSet && convSet.size === 0) {
            store.convListeners.delete(selector);
          }
        };
      }

      const threadId =
        typeof selector === "string" ? selector : makeThreadId(selector.spaceId, selector.conversationId);
      let set = store.threadListeners.get(threadId);
      if (!set) {
        set = new Set();
        store.threadListeners.set(threadId, set);
      }
      set.add(listener);
      return () => {
        set?.delete(listener);
        if (set && set.size === 0) {
          store.threadListeners.delete(threadId);
        }
      };
    },

    registerThread(spaceId: string, conversationId: string, opts?: RegisterThreadOptions): ThreadViewSnapshot {
      const { thread, created, updated, purgedThreads } = getOrEnsureThread(store, spaceId, conversationId, opts);
      // M4 / R2-m2: Commit whenever thread is created, compartmentId is newly attached, or shred purge triggers.
      if (created || updated || purgedThreads.size > 0) {
        const dirty = new Set<ThreadId>(purgedThreads);
        if (created || updated) dirty.add(thread.threadId);
        commitStoreChanges(store, dirty);
      }
      return buildThreadViewSnapshot(store, thread);
    },

    dispatch(selector: ThreadSelector, event: ThreadLedgerEvent): ThreadLedgerReconcileResult {
      const thread = resolveThread(store, selector);
      if (!thread) {
        throw new Error(
          `ThreadStateLedger: unknown thread selector '${typeof selector === "string" ? selector : `${selector.spaceId}::${selector.conversationId}`}'`,
        );
      }
      const { result, dirtyThreads } = dispatchThreadEventInternal(store, thread, event);
      if (dirtyThreads.size > 0) {
        commitStoreChanges(store, dirtyThreads);
      }
      return result;
    },

    applyWsHubFrame(frame: WsHubInboundFrame, receivedAtMs = 0): LedgerMutationOutcome {
      return applyWsHubFrameToStore(store, frame, receivedAtMs);
    },

    reconcileConversationTurns(response: ConversationTurnsResponse, requestedAtMs: number): LedgerMutationOutcome {
      return reconcileConversationTurnsInStore(store, response, requestedAtMs);
    },

    reconcileRunStatus(view: DetachedRunStatusView, requestedAtMs: number): LedgerMutationOutcome {
      return reconcileRunStatusInStore(store, view, requestedAtMs);
    },

    reconcileStopResponse(
      spaceId: string,
      conversationId: string,
      response: S2RunStopResponse,
      occurredAtMs: number,
    ): LedgerMutationOutcome {
      return reconcileStopResponseInStore(store, spaceId, conversationId, response, occurredAtMs);
    },

    reconcileResumeResponse(
      spaceId: string,
      conversationId: string,
      entryId: string,
      fiberId: string,
      response: S2ResumeResponse,
      occurredAtMs: number,
    ): LedgerMutationOutcome {
      return reconcileResumeResponseInStore(store, spaceId, conversationId, entryId, fiberId, response, occurredAtMs);
    },

    applyOutboxBatch(batch: OutboxDeliveryBatch): LedgerMutationOutcome {
      return applyOutboxBatchToStore(store, batch);
    },

    applyOutboxCursor(cursor: OutboxDeliveryCursor): LedgerMutationOutcome {
      return applyOutboxCursorToStore(store, cursor);
    },

    applyStreamFragment(
      spaceId: string,
      conversationId: string,
      fragment: StreamFragmentInput,
    ): LedgerMutationOutcome {
      return applyStreamFragmentToStore(store, spaceId, conversationId, fragment);
    },

    beginFiberDecision(input: BeginFiberDecisionInput): ThreadLedgerReconcileResult {
      // M4: Reject tombstoned space or already-locked fiber BEFORE creating any phantom thread.
      const existingThread = resolveThread(store, { spaceId: input.spaceId, conversationId: input.conversationId });
      if (
        existingThread?.ledger.tombstoned ||
        isSpaceOrCompartmentShredded(store, input.spaceId, existingThread?.compartmentId ?? null)
      ) {
        return {
          nextState: existingThread?.ledger ?? {
            spaceId: input.spaceId,
            conversationId: input.conversationId,
            localAppliedCursor: store.highWaterCursor,
            shreddedCompartmentIds: [...store.shreddedCompartmentIds],
            shreddedSpaceIds: [...store.shreddedSpaceIds],
            entries: [],
            deliveredOutboxThroughCursor: store.highWaterCursor,
            tombstoned: true,
          },
          applied: false,
          triggeredRules: ["R3_TOMBSTONE_PURGE_ON_410"],
          rejectedReason: `Rejected fiber decision '${input.fiberId}': space '${input.spaceId}' is tombstoned`,
          actions: ["none"],
        };
      }

      const existingLock = store.fiberLocks.get(input.fiberId);
      if (
        existingLock &&
        (existingLock.state === "in_flight" ||
          existingLock.state === "settled" ||
          existingLock.state === "stale" ||
          existingLock.state === "rejected")
      ) {
        return {
          nextState: existingThread?.ledger ?? {
            spaceId: input.spaceId,
            conversationId: input.conversationId,
            localAppliedCursor: store.highWaterCursor,
            shreddedCompartmentIds: [...store.shreddedCompartmentIds],
            shreddedSpaceIds: [...store.shreddedSpaceIds],
            entries: [],
            deliveredOutboxThroughCursor: 0,
            tombstoned: false,
          },
          applied: false,
          triggeredRules: ["R4_SINGLE_DECISION_PER_FIBER"],
          rejectedReason: `Decision already ${existingLock.state} for suspendedFiberId '${input.fiberId}'`,
          actions: ["none"],
        };
      }

      if (
        existingLock &&
        (existingLock.spaceId !== input.spaceId || existingLock.conversationId !== input.conversationId)
      ) {
        return {
          nextState: existingThread?.ledger ?? {
            spaceId: input.spaceId,
            conversationId: input.conversationId,
            localAppliedCursor: store.highWaterCursor,
            shreddedCompartmentIds: [...store.shreddedCompartmentIds],
            shreddedSpaceIds: [...store.shreddedSpaceIds],
            entries: [],
            deliveredOutboxThroughCursor: 0,
            tombstoned: false,
          },
          applied: false,
          triggeredRules: ["R4_SINGLE_DECISION_PER_FIBER"],
          rejectedReason: `suspendedFiberId '${input.fiberId}' belongs to '${existingLock.spaceId}::${existingLock.conversationId}', not '${input.spaceId}::${input.conversationId}'`,
          actions: ["none"],
        };
      }

      if (!existingThread && !existingLock) {
        return {
          nextState: {
            spaceId: input.spaceId,
            conversationId: input.conversationId,
            localAppliedCursor: store.highWaterCursor,
            shreddedCompartmentIds: [...store.shreddedCompartmentIds],
            shreddedSpaceIds: [...store.shreddedSpaceIds],
            entries: [],
            deliveredOutboxThroughCursor: 0,
            tombstoned: false,
          },
          applied: false,
          triggeredRules: ["R4_SINGLE_DECISION_PER_FIBER"],
          rejectedReason: `No active entry found for suspendedFiberId '${input.fiberId}'`,
          actions: ["none"],
        };
      }

      const { thread, created } = getOrEnsureThread(store, input.spaceId, input.conversationId);
      // M3: If pending lock exists from recovery but no entry holds it yet, materialize entry so approval succeeds.
      if (
        existingLock &&
        existingLock.state === "pending" &&
        findEntryIndex(thread.ledger.entries, { fiberId: input.fiberId }) === -1
      ) {
        const entryId = existingLock.entryId ?? input.entryId;
        upsertEntryInThread(
          thread,
          {
            entryId,
            spaceId: input.spaceId,
            conversationId: input.conversationId,
            turnId: null,
            runId: null,
            phase: "suspended",
            observerConnected: store.connectionState === "connected",
            stopRequested: false,
            replayForbidden: false,
            suspendedFiberId: input.fiberId,
            fiberDecisionState: "pending",
            streamText: "",
            lastAppliedCursor: thread.ledger.localAppliedCursor,
            lastUpdatedAtMs: input.occurredAtMs,
            stopReason: null,
            appliedOutboxItemIds: [],
          },
          -1,
        );
      }

      const resolvedEntryId =
        findEntryIndex(thread.ledger.entries, { fiberId: input.fiberId }) !== -1
          ? thread.ledger.entries[findEntryIndex(thread.ledger.entries, { fiberId: input.fiberId })]!.entryId
          : input.entryId;

      const { result, dirtyThreads } = dispatchThreadEventInternal(store, thread, {
        kind: "fiber_decision_started",
        entryId: resolvedEntryId,
        fiberId: input.fiberId,
        approved: input.approved,
        occurredAtMs: input.occurredAtMs,
      });

      if (result.applied) {
        store.fiberLocks.set(input.fiberId, {
          fiberId: input.fiberId,
          spaceId: input.spaceId,
          conversationId: input.conversationId,
          entryId: resolvedEntryId,
          botId: existingLock?.botId ?? null,
          botCompartmentId: existingLock?.botCompartmentId ?? null,
          state: "in_flight",
          approved: input.approved,
          sourceSurface: input.sourceSurface ?? "unknown",
          lockedAtMs: input.occurredAtMs,
          settledAtMs: null,
          invalidationReason: null,
          cardMeta: existingLock?.cardMeta ?? null,
        });
        if (created) dirtyThreads.add(thread.threadId);
        dirtyThreads.add(thread.threadId);
        commitStoreChanges(store, dirtyThreads);
      }

      return result;
    },

    // B1: Transient failure unlock (`in_flight -> pending`) preventing permanent deadlock on network timeout/5xx.
    releaseFiberDecision(fiberId: string, opts?: ReleaseFiberDecisionOptions): LedgerMutationOutcome {
      const lock = store.fiberLocks.get(fiberId);
      if (!lock) {
        return {
          applied: false,
          triggeredRules: ["R4_SINGLE_DECISION_PER_FIBER"],
          rejectedReason: `Unknown suspendedFiberId '${fiberId}'`,
          actions: ["none"],
        };
      }
      if (isSpaceOrCompartmentShredded(store, lock.spaceId)) {
        return {
          applied: false,
          triggeredRules: ["R3_TOMBSTONE_PURGE_ON_410"],
          rejectedReason: `Cannot release fiber '${fiberId}': space '${lock.spaceId}' is tombstoned`,
          actions: ["none"],
        };
      }
      if (lock.state !== "in_flight") {
        return {
          applied: false,
          triggeredRules: ["R4_SINGLE_DECISION_PER_FIBER"],
          rejectedReason: `Cannot release suspendedFiberId '${fiberId}' in state '${lock.state}' (only 'in_flight' may be released)`,
          actions: ["none"],
        };
      }

      store.fiberLocks.set(fiberId, {
        ...lock,
        state: "pending",
        approved: null,
        sourceSurface: null,
        lockedAtMs: null,
        invalidationReason: opts?.reason ?? null,
      });

      const dirtyThreads = new Set<ThreadId>();
      const ts = opts?.occurredAtMs ?? 0;
      for (const thread of store.threads.values()) {
        if (thread.spaceId !== lock.spaceId) continue;
        let mutated = false;
        const nextEntries = thread.ledger.entries.map((entry) => {
          if (entry.suspendedFiberId === fiberId && entry.fiberDecisionState === "in_flight") {
            mutated = true;
            return {
              ...entry,
              fiberDecisionState: "pending" as const,
              lastUpdatedAtMs: Math.max(entry.lastUpdatedAtMs, ts),
            };
          }
          return entry;
        });
        if (mutated) {
          thread.ledger = { ...thread.ledger, entries: nextEntries };
          dirtyThreads.add(thread.threadId);
        }
      }

      const ownerThread = resolveThread(store, { spaceId: lock.spaceId, conversationId: lock.conversationId });
      if (ownerThread) dirtyThreads.add(ownerThread.threadId);
      commitStoreChanges(store, dirtyThreads);
      return { applied: true, triggeredRules: ["R4_SINGLE_DECISION_PER_FIBER"], actions: ["none"] };
    },

    // B3: Top-level HTTP 410 CompartmentShredded handler (works even with zero registered threads or bot-only 410).
    reconcileShredded410(rawError: CompartmentShreddedError, context?: Shredded410Context): LedgerMutationOutcome {
      const error = CompartmentShreddedErrorSchema.parse(rawError);
      const isBotOnly = !isNonNullString(error.shreddedSpaceId) && isNonNullString(error.shreddedBotId);
      const targetSpaceId = isBotOnly
        ? null
        : (error.shreddedSpaceId ?? context?.spaceId ?? null);
      const targetCompartmentId = error.compartmentId ?? context?.compartmentId ?? null;

      const purged = purgeShreddedCompartmentAcrossStore(store, {
        compartmentId: targetCompartmentId,
        shreddedSpaceId: targetSpaceId,
        shreddedBotId: error.shreddedBotId ?? null,
        isBotOnly,
        cursor: error.snapshotCursor,
      });
      commitStoreChanges(store, purged);
      return {
        applied: true,
        triggeredRules: ["R3_TOMBSTONE_PURGE_ON_410"],
        actions: ["purge_local_cache"],
      };
    },

    registerApprovalCard(
      spaceId: string,
      conversationId: string,
      rawCard: ApprovalConfirmationCardMeta,
      occurredAtMs = 0,
    ): LedgerMutationOutcome {
      const card = ApprovalConfirmationCardMetaSchema.parse(rawCard);
      if (isSpaceOrCompartmentShredded(store, spaceId)) {
        return {
          applied: false,
          triggeredRules: ["R3_TOMBSTONE_PURGE_ON_410"],
          rejectedReason: `Rejected approval card '${card.fiberId}' for shredded space '${spaceId}'`,
          actions: ["none"],
        };
      }

      // M4: Check tombstoned thread or terminal fiber lock BEFORE creating any phantom thread.
      const existingThread = resolveThread(store, { spaceId, conversationId });
      if (existingThread?.ledger.tombstoned) {
        return {
          applied: false,
          triggeredRules: ["R3_TOMBSTONE_PURGE_ON_410"],
          rejectedReason: `Rejected approval card '${card.fiberId}' for tombstoned thread '${existingThread.threadId}'`,
          actions: ["none"],
        };
      }

      const existingLock = store.fiberLocks.get(card.fiberId);
      if (existingLock && existingLock.state !== "pending" && existingLock.state !== "in_flight") {
        return {
          applied: false,
          triggeredRules: ["R4_SINGLE_DECISION_PER_FIBER"],
          rejectedReason: `Approval card '${card.fiberId}' is already '${existingLock.state}'`,
          actions: ["none"],
        };
      }

      const { thread } = getOrEnsureThread(store, spaceId, conversationId);
      const idx = findEntryIndex(thread.ledger.entries, { fiberId: card.fiberId });
      const entryId = idx !== -1 ? thread.ledger.entries[idx]!.entryId : `entry_${card.fiberId}`;

      if (idx === -1) {
        upsertEntryInThread(
          thread,
          {
            entryId,
            spaceId,
            conversationId,
            turnId: null,
            runId: null,
            phase: "suspended",
            observerConnected: store.connectionState === "connected",
            stopRequested: false,
            replayForbidden: false,
            suspendedFiberId: card.fiberId,
            fiberDecisionState: existingLock?.state ?? "pending",
            streamText: "",
            lastAppliedCursor: thread.ledger.localAppliedCursor,
            lastUpdatedAtMs: occurredAtMs,
            stopReason: null,
            appliedOutboxItemIds: [],
          },
          -1,
        );
      }

      ensurePendingFiberLock(store, {
        fiberId: card.fiberId,
        spaceId,
        conversationId,
        entryId,
        cardMeta: card,
      });
      commitStoreChanges(store, new Set([thread.threadId]));
      return { applied: true, triggeredRules: ["R4_SINGLE_DECISION_PER_FIBER"], actions: ["none"] };
    },

    setDraft(spaceId: string, conversationId: string, draftKey: string, content: string): LedgerMutationOutcome {
      if (isSpaceOrCompartmentShredded(store, spaceId)) {
        return {
          applied: false,
          triggeredRules: ["R3_TOMBSTONE_PURGE_ON_410"],
          rejectedReason: `Rejected draft write for shredded space '${spaceId}'`,
          actions: ["none"],
        };
      }
      const existingThread = resolveThread(store, { spaceId, conversationId });
      if (existingThread?.ledger.tombstoned) {
        return {
          applied: false,
          triggeredRules: ["R3_TOMBSTONE_PURGE_ON_410"],
          rejectedReason: `Rejected draft write for tombstoned thread '${existingThread.threadId}'`,
          actions: ["none"],
        };
      }
      const { thread } = getOrEnsureThread(store, spaceId, conversationId);
      thread.drafts.set(draftKey, content);
      commitStoreChanges(store, new Set([thread.threadId]));
      return { applied: true, triggeredRules: ["R1_MONOTONIC_CURSOR_FENCE"], actions: ["none"] };
    },

    setConnectionState(
      nextState: ConnectionState,
      reason: ObserverDetachReason = "network_drop",
      occurredAtMs = 0,
    ): LedgerMutationOutcome {
      const prev = store.connectionState;
      store.connectionState = nextState;
      const dirtyThreads = new Set<ThreadId>();

      if (nextState === "disconnected" || nextState === "reconnecting") {
        for (const thread of store.threads.values()) {
          if (thread.ledger.tombstoned) continue;
          for (const entry of thread.ledger.entries) {
            if (entry.phase === "streaming" || entry.observerConnected) {
              const { dirtyThreads: sub } = dispatchThreadEventInternal(store, thread, {
                kind: "observer_detached",
                entryId: entry.entryId,
                reason,
                occurredAtMs: Math.max(occurredAtMs, entry.lastUpdatedAtMs),
              });
              for (const id of sub) dirtyThreads.add(id);
            }
          }
        }
      } else if (nextState === "connected") {
        // M5: Reconnect restores live observation (`detached_running -> streaming`) without touching stopped runs.
        restoreObserversOnReconnect(store, dirtyThreads);
      }

      if (prev !== nextState || dirtyThreads.size > 0) {
        commitStoreChanges(store, dirtyThreads);
      }
      return { applied: true, triggeredRules: ["R6_DISCONNECT_DETACH_ONLY"], actions: ["none"] };
    },

    requestReplay(selector: ThreadSelector, entryOrRunId: string): ReplayGuardResult {
      const thread = resolveThread(store, selector);
      if (!thread) {
        return {
          allowed: false,
          triggeredRules: ["R9_NO_BLIND_REPLAY_ON_INTERRUPTED"],
          reason: "replay_forbidden_by_server",
          actions: ["disable_replay_control"],
        };
      }
      if (thread.ledger.tombstoned || isSpaceOrCompartmentShredded(store, thread.spaceId, thread.compartmentId)) {
        return {
          allowed: false,
          triggeredRules: ["R3_TOMBSTONE_PURGE_ON_410", "R9_NO_BLIND_REPLAY_ON_INTERRUPTED"],
          reason: "compartment_shredded",
          actions: ["disable_replay_control"],
        };
      }

      const view = buildThreadViewSnapshot(store, thread);
      const entryView = view.entries.find(
        (e) => e.entry.entryId === entryOrRunId || e.entry.runId === entryOrRunId || e.entry.turnId === entryOrRunId,
      );
      if (!entryView) {
        return {
          allowed: false,
          triggeredRules: ["R9_NO_BLIND_REPLAY_ON_INTERRUPTED"],
          reason: "replay_forbidden_by_server",
          actions: ["disable_replay_control"],
        };
      }

      if (!entryView.canReplay || entryView.entry.replayForbidden) {
        return {
          allowed: false,
          triggeredRules: ["R9_NO_BLIND_REPLAY_ON_INTERRUPTED"],
          reason: asReplayLockedReason(entryView.replayLockedReason),
          actions: ["disable_replay_control"],
        };
      }

      return {
        allowed: true,
        triggeredRules: ["R9_NO_BLIND_REPLAY_ON_INTERRUPTED"],
        actions: ["none"],
      };
    },

    getFiberLock(fiberId: string): FiberLockRecord | null {
      const lock = store.fiberLocks.get(fiberId);
      return lock ? buildRootSnapshot(store).fiberLocks[fiberId] ?? null : null;
    },
  };
}
