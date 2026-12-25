import {
  ApprovalConfirmationCardMetaSchema,
  type ApprovalConfirmationCardMeta,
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
  makeThreadId,
  THREAD_ID_SEPARATOR,
} from "./helpers.ts";
import {
  applyStreamFragmentToStore,
  applyWsHubFrameToStore,
  dispatchThreadEventInternal,
  getOrEnsureThread,
  resolveThread,
  upsertEntryInThread,
} from "./store-dispatch.ts";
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
  ReplayGuardResult,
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
 * Exposes immutable referentially-stable snapshots and `subscribe()` directly compatible with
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
    fiberLocks: new Map(),
    cachedRootSnapshot: null,
    rootListeners: new Set(),
    threadListeners: new Map(),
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

    subscribeThread(selector: ThreadSelector, listener: () => void): () => void {
      const threadId =
        typeof selector === "string"
          ? selector.includes(THREAD_ID_SEPARATOR)
            ? selector
            : (resolveThread(store, selector)?.threadId ?? selector)
          : makeThreadId(selector.spaceId, selector.conversationId);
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
      const { thread, created } = getOrEnsureThread(store, spaceId, conversationId, opts);
      if (created) {
        commitStoreChanges(store, new Set([thread.threadId]));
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
      const { thread } = getOrEnsureThread(store, input.spaceId, input.conversationId);
      if (thread.ledger.tombstoned || isSpaceOrCompartmentShredded(store, input.spaceId, thread.compartmentId)) {
        return {
          nextState: thread.ledger,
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
          nextState: thread.ledger,
          applied: false,
          triggeredRules: ["R4_SINGLE_DECISION_PER_FIBER"],
          rejectedReason: `Decision already ${existingLock.state} for suspendedFiberId '${input.fiberId}'`,
          actions: ["none"],
        };
      }

      const { result, dirtyThreads } = dispatchThreadEventInternal(store, thread, {
        kind: "fiber_decision_started",
        entryId: input.entryId,
        fiberId: input.fiberId,
        approved: input.approved,
        occurredAtMs: input.occurredAtMs,
      });

      if (result.applied) {
        store.fiberLocks.set(input.fiberId, {
          fiberId: input.fiberId,
          spaceId: input.spaceId,
          conversationId: input.conversationId,
          entryId: input.entryId,
          state: "in_flight",
          approved: input.approved,
          sourceSurface: input.sourceSurface ?? "unknown",
          lockedAtMs: input.occurredAtMs,
          settledAtMs: null,
          invalidationReason: null,
          cardMeta: existingLock?.cardMeta ?? null,
        });
        dirtyThreads.add(thread.threadId);
        commitStoreChanges(store, dirtyThreads);
      }

      return result;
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

      const { thread } = getOrEnsureThread(store, spaceId, conversationId);
      if (thread.ledger.tombstoned) {
        return {
          applied: false,
          triggeredRules: ["R3_TOMBSTONE_PURGE_ON_410"],
          rejectedReason: `Rejected approval card '${card.fiberId}' for tombstoned thread '${thread.threadId}'`,
          actions: ["none"],
        };
      }

      const idx = findEntryIndex(thread.ledger.entries, { fiberId: card.fiberId });
      const entryId = idx !== -1 ? thread.ledger.entries[idx]!.entryId : `entry_${card.fiberId}`;
      const existingLock = store.fiberLocks.get(card.fiberId);
      if (existingLock && existingLock.state !== "pending" && existingLock.state !== "in_flight") {
        return {
          applied: false,
          triggeredRules: ["R4_SINGLE_DECISION_PER_FIBER"],
          rejectedReason: `Approval card '${card.fiberId}' is already '${existingLock.state}'`,
          actions: ["none"],
        };
      }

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
      const { thread } = getOrEnsureThread(store, spaceId, conversationId);
      if (thread.ledger.tombstoned) {
        return {
          applied: false,
          triggeredRules: ["R3_TOMBSTONE_PURGE_ON_410"],
          rejectedReason: `Rejected draft write for tombstoned thread '${thread.threadId}'`,
          actions: ["none"],
        };
      }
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
      return store.fiberLocks.get(fiberId) ?? null;
    },
  };
}
