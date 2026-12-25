import type {
  MonotonicCursor,
  ThreadLedgerEntry,
  ThreadLedgerEvent,
  ThreadLedgerReconcileResult,
  ThreadLedgerSnapshot,
} from "@silan/contracts";
import { findEntryIndex, isNonNullString } from "./helpers.ts";
import {
  applyTombstonePurge,
  reconcileConflict409,
  reconcileHttpSnapshot,
  reconcileOutboxBatchEvent,
  reconcileWsEvent,
} from "./reconcile-events.ts";

export function createInitialThreadLedgerSnapshot(
  spaceId: string,
  conversationId: string,
  initialCursor: MonotonicCursor = 0,
): ThreadLedgerSnapshot {
  return {
    spaceId,
    conversationId,
    localAppliedCursor: initialCursor,
    shreddedCompartmentIds: [],
    shreddedSpaceIds: [],
    entries: [],
    deliveredOutboxThroughCursor: 0,
    tombstoned: false,
  };
}

function rejectTombstoned(state: ThreadLedgerSnapshot, eventKind: ThreadLedgerEvent["kind"]): ThreadLedgerReconcileResult {
  return {
    nextState: state,
    applied: false,
    triggeredRules: ["R3_TOMBSTONE_PURGE_ON_410"],
    rejectedReason: `Rejected '${eventKind}': thread space '${state.spaceId}' is permanently tombstoned after compartment shred`,
    actions: ["none"],
  };
}

function reconcileStreamChunk(
  state: ThreadLedgerSnapshot,
  event: Extract<ThreadLedgerEvent, { kind: "stream_chunk" }>,
): ThreadLedgerReconcileResult {
  const idx = findEntryIndex(state.entries, {
    entryId: event.entryId,
    runId: event.runId ?? null,
    turnId: event.turnId ?? null,
  });
  const matched = idx !== -1 ? state.entries[idx]! : null;

  // M1: If chunk carries a distinct newer `runId` than a prior settled/stopped entry, treat as new run.
  const isDistinctNewRun =
    matched !== null &&
    isNonNullString(event.runId) &&
    matched.runId !== null &&
    matched.runId !== event.runId;
  const existing = isDistinctNewRun ? null : matched;

  // Rule 7: Drop any late stream chunk after explicit user stop for the same run.
  if (
    existing &&
    (existing.stopRequested ||
      existing.phase === "stopping" ||
      (existing.phase === "settled" && existing.stopReason === "user_stop"))
  ) {
    return {
      nextState: state,
      applied: false,
      triggeredRules: ["R7_DROP_LATE_STREAM_AFTER_STOP"],
      rejectedReason: "Dropped late stream chunk after explicit user stop",
      actions: ["none"],
    };
  }

  // m3: Drop late stream chunk arriving after any terminal settlement (`completed` / `interrupted` / `revoked` / `failed`).
  if (existing && (existing.phase === "settled" || existing.phase === "shredded")) {
    return {
      nextState: state,
      applied: false,
      triggeredRules: ["R1_MONOTONIC_CURSOR_FENCE"],
      rejectedReason: `Dropped late stream chunk after terminal settlement for entry '${existing.entryId}'`,
      actions: ["none"],
    };
  }

  // Rule 1: Monotonic cursor fence.
  // For an existing live entry, compare against that entry's own cursor so concurrent space events
  // (e.g. `note.updated`) never prematurely block in-flight SSE frames carrying the stream's base cursor.
  const floorCursor = existing ? existing.lastAppliedCursor : state.localAppliedCursor;
  if (event.cursor !== undefined && event.cursor < floorCursor) {
    return {
      nextState: state,
      applied: false,
      triggeredRules: ["R1_MONOTONIC_CURSOR_FENCE"],
      rejectedReason: `Stream chunk cursor (${event.cursor}) < applied cursor (${floorCursor})`,
      actions: ["none"],
    };
  }

  const nextCursor = Math.max(state.localAppliedCursor, event.cursor ?? state.localAppliedCursor);

  if (!existing) {
    const created: ThreadLedgerEntry = {
      entryId: isDistinctNewRun && isNonNullString(event.runId) ? `entry_${event.runId}` : event.entryId,
      spaceId: state.spaceId,
      conversationId: state.conversationId,
      turnId: event.turnId ?? null,
      runId: event.runId ?? null,
      phase: "streaming",
      observerConnected: true,
      stopRequested: false,
      replayForbidden: false,
      suspendedFiberId: null,
      streamText: event.delta,
      lastAppliedCursor: nextCursor,
      lastUpdatedAtMs: event.receivedAtMs,
      stopReason: null,
      appliedOutboxItemIds: [],
    };
    return {
      nextState: {
        ...state,
        localAppliedCursor: nextCursor,
        entries: [...state.entries, created],
      },
      applied: true,
      triggeredRules: ["R1_MONOTONIC_CURSOR_FENCE"],
      actions: ["none"],
    };
  }

  // M5: Receiving a live stream chunk on a non-stopped `detached_running` or `idle` entry restores live observation.
  const nextPhase = existing.phase === "idle" || existing.phase === "detached_running" ? "streaming" : existing.phase;
  const updated: ThreadLedgerEntry = {
    ...existing,
    turnId: event.turnId ?? existing.turnId,
    runId: event.runId ?? existing.runId,
    phase: nextPhase,
    observerConnected: true,
    streamText: `${existing.streamText}${event.delta}`,
    lastAppliedCursor: Math.max(existing.lastAppliedCursor, nextCursor),
    lastUpdatedAtMs: Math.max(existing.lastUpdatedAtMs, event.receivedAtMs),
  };

  return {
    nextState: {
      ...state,
      localAppliedCursor: nextCursor,
      entries: state.entries.map((entry, i) => (i === idx ? updated : entry)),
    },
    applied: true,
    triggeredRules: ["R1_MONOTONIC_CURSOR_FENCE"],
    actions: ["none"],
  };
}

function reconcileObserverDetached(
  state: ThreadLedgerSnapshot,
  event: Extract<ThreadLedgerEvent, { kind: "observer_detached" }>,
): ThreadLedgerReconcileResult {
  const idx = findEntryIndex(state.entries, { entryId: event.entryId });
  if (idx === -1) {
    return {
      nextState: state,
      applied: false,
      triggeredRules: ["R6_DISCONNECT_DETACH_ONLY"],
      rejectedReason: `No matching entry '${event.entryId}' to detach`,
      actions: ["none"],
    };
  }

  const existing = state.entries[idx]!;
  // Rule 6: Observation detach NEVER sets `stopRequested` or mutates remote run into stopped/settled.
  const nextPhase = existing.phase === "streaming" ? "detached_running" : existing.phase;
  const updated: ThreadLedgerEntry = {
    ...existing,
    phase: nextPhase,
    observerConnected: false,
    lastUpdatedAtMs: Math.max(existing.lastUpdatedAtMs, event.occurredAtMs),
  };

  return {
    nextState: {
      ...state,
      entries: state.entries.map((entry, i) => (i === idx ? updated : entry)),
    },
    applied: true,
    triggeredRules: ["R6_DISCONNECT_DETACH_ONLY"],
    actions: ["none"],
  };
}

function reconcileExplicitStop(
  state: ThreadLedgerSnapshot,
  event: Extract<ThreadLedgerEvent, { kind: "explicit_stop" }>,
): ThreadLedgerReconcileResult {
  const idx = findEntryIndex(state.entries, { entryId: event.entryId, runId: event.runId });
  if (idx === -1) {
    return {
      nextState: state,
      applied: false,
      triggeredRules: ["R7_DROP_LATE_STREAM_AFTER_STOP"],
      rejectedReason: `No matching entry '${event.entryId}' / run '${event.runId}' to stop`,
      actions: ["none"],
    };
  }

  const existing = state.entries[idx]!;
  const nextCursor = Math.max(state.localAppliedCursor, event.cursor ?? state.localAppliedCursor);
  const alreadySettled = existing.phase === "settled";
  const updated: ThreadLedgerEntry = {
    ...existing,
    runId: existing.runId ?? event.runId,
    phase: alreadySettled ? "settled" : "stopping",
    stopRequested: true,
    stopReason: existing.stopReason ?? "user_stop",
    lastAppliedCursor: Math.max(existing.lastAppliedCursor, nextCursor),
    lastUpdatedAtMs: Math.max(existing.lastUpdatedAtMs, event.occurredAtMs),
  };

  return {
    nextState: {
      ...state,
      localAppliedCursor: nextCursor,
      entries: state.entries.map((entry, i) => (i === idx ? updated : entry)),
    },
    applied: true,
    triggeredRules: ["R7_DROP_LATE_STREAM_AFTER_STOP"],
    actions: ["none"],
  };
}

function reconcileFiberDecisionStarted(
  state: ThreadLedgerSnapshot,
  event: Extract<ThreadLedgerEvent, { kind: "fiber_decision_started" }>,
): ThreadLedgerReconcileResult {
  // Rule 4: Enforce single decision per `suspendedFiberId` across all entries in the thread.
  const fiberIdx = state.entries.findIndex((e) => e.suspendedFiberId === event.fiberId);
  const entryIdx = state.entries.findIndex((e) => e.entryId === event.entryId);
  const targetIdx = fiberIdx !== -1 ? fiberIdx : entryIdx;

  if (targetIdx === -1) {
    return {
      nextState: state,
      applied: false,
      triggeredRules: ["R4_SINGLE_DECISION_PER_FIBER"],
      rejectedReason: `No active entry found for suspendedFiberId '${event.fiberId}'`,
      actions: ["none"],
    };
  }

  const target = state.entries[targetIdx]!;
  const currentState = target.fiberDecisionState;

  if (
    currentState === "in_flight" ||
    currentState === "settled" ||
    currentState === "stale" ||
    currentState === "rejected"
  ) {
    return {
      nextState: state,
      applied: false,
      triggeredRules: ["R4_SINGLE_DECISION_PER_FIBER"],
      rejectedReason: `Decision already ${currentState} for suspendedFiberId '${event.fiberId}'`,
      actions: ["none"],
    };
  }

  if (target.suspendedFiberId !== event.fiberId) {
    return {
      nextState: state,
      applied: false,
      triggeredRules: ["R4_SINGLE_DECISION_PER_FIBER"],
      rejectedReason: `Entry '${target.entryId}' does not hold pending suspendedFiberId '${event.fiberId}'`,
      actions: ["none"],
    };
  }

  const updated: ThreadLedgerEntry = {
    ...target,
    fiberDecisionState: "in_flight",
    lastUpdatedAtMs: Math.max(target.lastUpdatedAtMs, event.occurredAtMs),
  };

  return {
    nextState: {
      ...state,
      entries: state.entries.map((entry, i) => (i === targetIdx ? updated : entry)),
    },
    applied: true,
    triggeredRules: ["R4_SINGLE_DECISION_PER_FIBER"],
    actions: ["none"],
  };
}

function handleShredded410Event(
  state: ThreadLedgerSnapshot,
  event: Extract<ThreadLedgerEvent, { kind: "shredded_410" }>,
): ThreadLedgerReconcileResult {
  // B3 / R2-M1: Bot-only 410 (shreddedSpaceId omitted or null + shreddedBotId) MUST NOT tombstone the personal space.
  const isBotOnly = !isNonNullString(event.error.shreddedSpaceId) && isNonNullString(event.error.shreddedBotId);
  const affectsCurrent =
    !isBotOnly && (!isNonNullString(event.error.shreddedSpaceId) || event.error.shreddedSpaceId === state.spaceId);
  return applyTombstonePurge(state, {
    compartmentId: event.error.compartmentId ?? null,
    shreddedSpaceId: event.error.shreddedSpaceId ?? (affectsCurrent ? state.spaceId : null),
    shreddedBotId: event.error.shreddedBotId ?? null,
    affectsCurrentThread: affectsCurrent,
    cursor: event.error.snapshotCursor,
  });
}

/**
 * Pure, deterministic, zero-framework 9-rule `ThreadStateLedger` reducer (`FE-W1a`).
 * Directly consumes `@silan/contracts` `ThreadLedgerSnapshot` and `ThreadLedgerEvent` without DOM or Node I/O.
 */
export function reconcileThreadLedger(
  state: ThreadLedgerSnapshot,
  event: ThreadLedgerEvent,
): ThreadLedgerReconcileResult {
  // Rule 3: Tombstone dominance — once shredded, reject every non-shred resurrection attempt.
  const isTombstoned = state.tombstoned || state.shreddedSpaceIds.includes(state.spaceId);
  if (isTombstoned) {
    if (event.kind === "shredded_410") {
      return handleShredded410Event(state, event);
    }
    if (
      event.kind === "ws_event" &&
      (event.event.type === "compartment.shredded" ||
        event.event.type === "space.deleted" ||
        event.event.type === "shared_space.tombstoned")
    ) {
      return reconcileWsEvent(state, event);
    }
    return rejectTombstoned(state, event.kind);
  }

  switch (event.kind) {
    case "http_snapshot":
      return reconcileHttpSnapshot(state, event);
    case "ws_event":
      return reconcileWsEvent(state, event);
    case "stream_chunk":
      return reconcileStreamChunk(state, event);
    case "observer_detached":
      return reconcileObserverDetached(state, event);
    case "explicit_stop":
      return reconcileExplicitStop(state, event);
    case "fiber_decision_started":
      return reconcileFiberDecisionStarted(state, event);
    case "conflict_409":
      return reconcileConflict409(state, event);
    case "shredded_410":
      return handleShredded410Event(state, event);
    case "outbox_batch":
      return reconcileOutboxBatchEvent(state, event);
  }
}
