import type {
  ThreadLedgerEffectAction,
  ThreadLedgerEntry,
  ThreadLedgerEvent,
  ThreadLedgerReconcileResult,
  ThreadLedgerRuleId,
  ThreadLedgerSnapshot,
} from "@silan/contracts";
import {
  dedupeActions,
  dedupeAppend,
  dedupeRules,
  findEntryIndex,
  hasHardReplayLockSignal,
  isActiveStreamingPhase,
  isLiveNonTerminalPhase,
  isNonNullString,
  isTerminalPhase,
  mapPublicRunStatusToPhase,
} from "./helpers.ts";

type HttpSnapshotEvent = Extract<ThreadLedgerEvent, { kind: "http_snapshot" }>;
type WsEvent = Extract<ThreadLedgerEvent, { kind: "ws_event" }>;
type Conflict409Event = Extract<ThreadLedgerEvent, { kind: "conflict_409" }>;
type OutboxBatchEvent = Extract<ThreadLedgerEvent, { kind: "outbox_batch" }>;

/**
 * Rule 3: Physically purge all cached thread entries and latch monotonic tombstone
 * so delayed HTTP snapshots or WS frames can never resurrect shredded compartments/spaces.
 * Bot-only shreds (`shreddedSpaceId: null` + `shreddedBotId`) NEVER tombstone the enclosing personal space.
 */
export function applyTombstonePurge(
  state: ThreadLedgerSnapshot,
  params: {
    readonly compartmentId?: string | null;
    readonly shreddedSpaceId?: string | null;
    readonly shreddedBotId?: string | null;
    readonly affectsCurrentThread?: boolean;
    readonly cursor?: number;
    readonly extraRules?: readonly ThreadLedgerRuleId[];
  },
): ThreadLedgerReconcileResult {
  const nextCursor = Math.max(state.localAppliedCursor, params.cursor ?? 0);
  const nextDeliveredOutbox = Math.max(state.deliveredOutboxThroughCursor, nextCursor);
  const shreddedCompartmentIds = isNonNullString(params.compartmentId)
    ? dedupeAppend(state.shreddedCompartmentIds, [params.compartmentId])
    : [...state.shreddedCompartmentIds];

  const isBotOnlyShred = !isNonNullString(params.shreddedSpaceId) && isNonNullString(params.shreddedBotId);
  const affectsThisSpace =
    params.affectsCurrentThread !== undefined
      ? params.affectsCurrentThread
      : !isBotOnlyShred && (!isNonNullString(params.shreddedSpaceId) || params.shreddedSpaceId === state.spaceId);

  const spaceIdToRecord = isNonNullString(params.shreddedSpaceId)
    ? params.shreddedSpaceId
    : affectsThisSpace
      ? state.spaceId
      : null;
  const shreddedSpaceIds = spaceIdToRecord
    ? dedupeAppend(state.shreddedSpaceIds, [spaceIdToRecord])
    : [...state.shreddedSpaceIds];

  const triggeredRules = dedupeRules(["R3_TOMBSTONE_PURGE_ON_410", ...(params.extraRules ?? [])]);

  if (!affectsThisSpace) {
    return {
      nextState: {
        ...state,
        localAppliedCursor: nextCursor,
        shreddedCompartmentIds,
        shreddedSpaceIds,
      },
      applied: true,
      triggeredRules,
      actions: ["none"],
    };
  }

  return {
    nextState: {
      spaceId: state.spaceId,
      conversationId: state.conversationId,
      localAppliedCursor: nextCursor,
      shreddedCompartmentIds,
      shreddedSpaceIds,
      entries: [],
      deliveredOutboxThroughCursor: nextDeliveredOutbox,
      tombstoned: true,
    },
    applied: true,
    triggeredRules,
    actions: ["purge_local_cache"],
  };
}

function mergeNonStreamingEntry(
  local: ThreadLedgerEntry,
  incoming: ThreadLedgerEntry,
  snapshotCursor: number,
): ThreadLedgerEntry {
  const replayForbidden =
    local.replayForbidden ||
    incoming.replayForbidden ||
    hasHardReplayLockSignal({
      stopReason: incoming.stopReason,
      replayForbidden: incoming.replayForbidden,
    });

  // Rule 4: Never regress an in_flight / settled / rejected / stale fiber lock back to pending.
  const preserveFiberLock =
    local.suspendedFiberId !== null &&
    incoming.suspendedFiberId === local.suspendedFiberId &&
    local.fiberDecisionState !== undefined &&
    local.fiberDecisionState !== "pending" &&
    (incoming.fiberDecisionState === undefined || incoming.fiberDecisionState === "pending");

  const nextFiberDecisionState = preserveFiberLock
    ? local.fiberDecisionState
    : incoming.fiberDecisionState ?? local.fiberDecisionState;

  // Rule 7: Never clear explicit user stop latch until authoritative terminal settlement.
  const stillStopping = local.stopRequested && incoming.phase !== "settled" && incoming.phase !== "shredded";

  return {
    ...incoming,
    phase: stillStopping ? "stopping" : incoming.phase,
    stopRequested: local.stopRequested || incoming.stopRequested,
    stopReason: stillStopping ? local.stopReason ?? incoming.stopReason : incoming.stopReason ?? local.stopReason,
    replayForbidden,
    ...(nextFiberDecisionState !== undefined ? { fiberDecisionState: nextFiberDecisionState } : {}),
    lastAppliedCursor: Math.max(local.lastAppliedCursor, incoming.lastAppliedCursor, snapshotCursor),
    lastUpdatedAtMs: Math.max(local.lastUpdatedAtMs, incoming.lastUpdatedAtMs),
    appliedOutboxItemIds: dedupeAppend(local.appliedOutboxItemIds, incoming.appliedOutboxItemIds),
  };
}

/**
 * Rules 1, 2, 7, 9: Reconcile HTTP/SWR snapshot while preventing stale, pre-terminal,
 * or regressive snapshots from overwriting live streaming or already-settled turns.
 */
export function reconcileHttpSnapshot(
  state: ThreadLedgerSnapshot,
  event: HttpSnapshotEvent,
): ThreadLedgerReconcileResult {
  if (event.spaceId !== state.spaceId || event.conversationId !== state.conversationId) {
    return {
      nextState: state,
      applied: false,
      triggeredRules: ["R1_MONOTONIC_CURSOR_FENCE"],
      rejectedReason: `HTTP snapshot scope mismatch (${event.spaceId}/${event.conversationId} !== ${state.spaceId}/${state.conversationId})`,
      actions: ["none"],
    };
  }

  const hasActiveStream = state.entries.some((e) => isActiveStreamingPhase(e.phase));

  if (event.snapshotCursor < state.localAppliedCursor) {
    const suffix = hasActiveStream ? " over active streaming turn" : "";
    return {
      nextState: state,
      applied: false,
      triggeredRules: ["R1_MONOTONIC_CURSOR_FENCE", "R2_REJECT_STALE_HTTP_SNAPSHOT"],
      rejectedReason: `snapshotCursor (${event.snapshotCursor}) < localAppliedCursor (${state.localAppliedCursor})${suffix}`,
      actions: ["none"],
    };
  }

  const localById = new Map(state.entries.map((e) => [e.entryId, e]));
  const mergedEntries: ThreadLedgerEntry[] = [];
  const handledLocalIds = new Set<string>();
  let protectedEntry = false;
  let lockedReplay = false;
  let mutatedAny = false;

  for (const incoming of event.entries) {
    const localIdx = findEntryIndex(state.entries, {
      entryId: incoming.entryId,
      runId: incoming.runId,
      turnId: incoming.turnId,
    });
    const local = localIdx !== -1 ? state.entries[localIdx]! : localById.get(incoming.entryId);

    if (!local) {
      const normalizedIncoming: ThreadLedgerEntry = {
        ...incoming,
        replayForbidden:
          incoming.replayForbidden ||
          hasHardReplayLockSignal({ stopReason: incoming.stopReason, replayForbidden: incoming.replayForbidden }),
      };
      if (normalizedIncoming.replayForbidden) lockedReplay = true;
      mergedEntries.push(normalizedIncoming);
      mutatedAny = true;
      continue;
    }

    handledLocalIds.add(local.entryId);

    // B5: Terminal monotonicity — a settled entry for the same runId NEVER regresses to non-terminal.
    const sameRun = local.runId === null || incoming.runId === null || local.runId === incoming.runId;
    if (isTerminalPhase(local.phase) && sameRun && !isTerminalPhase(incoming.phase)) {
      protectedEntry = true;
      mergedEntries.push(local);
      continue;
    }

    // B5 + Rule 2: Active streaming/stopping turn can ONLY be updated by an authoritative settled/suspended
    // snapshot. Monotonic server cursor (`snapshotCursor > local.lastAppliedCursor`) takes precedence over
    // client/server clock skew; equal cursor falls back to `requestedAtMs >= local.lastUpdatedAtMs`.
    if (isLiveNonTerminalPhase(local.phase)) {
      const incomingIsAuthoritativeTerminal = incoming.phase === "settled" || incoming.phase === "suspended";
      const cursorStrictlyNewer =
        event.snapshotCursor > local.lastAppliedCursor && incoming.lastAppliedCursor >= local.lastAppliedCursor;
      const sameCursorNewerClock =
        event.snapshotCursor === local.lastAppliedCursor &&
        incoming.lastAppliedCursor >= local.lastAppliedCursor &&
        event.requestedAtMs >= local.lastUpdatedAtMs &&
        incoming.lastUpdatedAtMs > local.lastUpdatedAtMs;

      if (!incomingIsAuthoritativeTerminal || (!cursorStrictlyNewer && !sameCursorNewerClock)) {
        protectedEntry = true;
        mergedEntries.push(local);
        continue;
      }
    }

    if (incoming.lastAppliedCursor < local.lastAppliedCursor) {
      protectedEntry = true;
      mergedEntries.push(local);
      continue;
    }

    const merged = mergeNonStreamingEntry(local, incoming, event.snapshotCursor);
    if (merged.replayForbidden) lockedReplay = true;
    mergedEntries.push(merged);
    mutatedAny = true;
  }

  // Never drop active local streaming/suspended entries omitted by an incomplete HTTP snapshot.
  for (const local of state.entries) {
    if (handledLocalIds.has(local.entryId)) continue;
    if (isLiveNonTerminalPhase(local.phase) || local.phase === "suspended") {
      protectedEntry = true;
      mergedEntries.push(local);
    } else if (local.lastAppliedCursor >= event.snapshotCursor) {
      mergedEntries.push(local);
    } else {
      mutatedAny = true;
    }
  }

  if (protectedEntry && !mutatedAny) {
    return {
      nextState: state,
      applied: false,
      triggeredRules: ["R2_REJECT_STALE_HTTP_SNAPSHOT"],
      rejectedReason: `HTTP snapshot (cursor ${event.snapshotCursor}) rejected to protect active or settled turn`,
      actions: ["none"],
    };
  }

  const rules: ThreadLedgerRuleId[] = ["R1_MONOTONIC_CURSOR_FENCE"];
  if (protectedEntry) rules.push("R2_REJECT_STALE_HTTP_SNAPSHOT");
  if (lockedReplay) rules.push("R9_NO_BLIND_REPLAY_ON_INTERRUPTED");

  const actions: ThreadLedgerEffectAction[] = lockedReplay ? ["disable_replay_control"] : ["none"];

  return {
    nextState: {
      ...state,
      localAppliedCursor: Math.max(state.localAppliedCursor, event.snapshotCursor),
      entries: mergedEntries,
    },
    applied: true,
    triggeredRules: dedupeRules(rules),
    actions: dedupeActions(actions),
  };
}

/**
 * Rules 1, 3, 4, 7, 8, 9: Reconcile monotonic `WsHub` `DaemonEvent` envelopes.
 */
export function reconcileWsEvent(state: ThreadLedgerSnapshot, ev: WsEvent): ThreadLedgerReconcileResult {
  const daemonEv = ev.event;

  // B3 / Rule 3: `compartment.shredded` (`spaceId: null` post-B1 OR top-level `spaceId` in live security.ts).
  if (daemonEv.type === "compartment.shredded") {
    const payload = daemonEv.payload;
    const compartmentId = isNonNullString(payload.compartmentId) ? payload.compartmentId : daemonEv.entityId ?? null;
    const shreddedSpaceId = isNonNullString(payload.shreddedSpaceId)
      ? payload.shreddedSpaceId
      : daemonEv.spaceId;
    const shreddedBotId = isNonNullString(payload.shreddedBotId) ? payload.shreddedBotId : null;
    return applyTombstonePurge(state, {
      compartmentId,
      shreddedSpaceId,
      shreddedBotId,
      affectsCurrentThread: shreddedSpaceId === state.spaceId,
      cursor: daemonEv.cursor,
    });
  }

  if (
    (daemonEv.type === "space.deleted" || daemonEv.type === "shared_space.tombstoned") &&
    (daemonEv.spaceId === state.spaceId || daemonEv.entityId === state.spaceId)
  ) {
    return applyTombstonePurge(state, {
      compartmentId: isNonNullString(daemonEv.payload.compartmentId) ? daemonEv.payload.compartmentId : null,
      shreddedSpaceId: state.spaceId,
      affectsCurrentThread: true,
      cursor: daemonEv.cursor,
    });
  }

  if (daemonEv.spaceId !== null && daemonEv.spaceId !== state.spaceId) {
    return {
      nextState: state,
      applied: false,
      triggeredRules: ["R1_MONOTONIC_CURSOR_FENCE"],
      rejectedReason: `WS event spaceId (${daemonEv.spaceId}) does not match thread spaceId (${state.spaceId})`,
      actions: ["none"],
    };
  }

  // Rule 1: Monotonic cursor fence (strict `>` for live/catch-up WS events).
  if (daemonEv.cursor <= state.localAppliedCursor) {
    return {
      nextState: state,
      applied: false,
      triggeredRules: ["R1_MONOTONIC_CURSOR_FENCE"],
      rejectedReason: `WS event cursor (${daemonEv.cursor}) <= localAppliedCursor (${state.localAppliedCursor})`,
      actions: ["none"],
    };
  }

  const payload = daemonEv.payload;

  if (daemonEv.type === "outbox.batch_delivered") {
    const batchId = isNonNullString(payload.batchId) ? payload.batchId : `ws_outbox_${daemonEv.cursor}`;
    const itemIds = Array.isArray(payload.itemIds)
      ? payload.itemIds.filter((id): id is string => isNonNullString(id))
      : [];
    const dispositionRaw = payload.disposition;
    const disposition =
      dispositionRaw === "delivered" ||
      dispositionRaw === "coalesced" ||
      dispositionRaw === "suppressed_no_new_finding" ||
      dispositionRaw === "immediate_approval"
        ? dispositionRaw
        : "delivered";
    const deliveredThrough =
      typeof payload.deliveredThroughCursor === "number" && Number.isSafeInteger(payload.deliveredThroughCursor)
        ? Math.max(payload.deliveredThroughCursor, daemonEv.cursor)
        : daemonEv.cursor;

    const merged = reconcileOutboxBatchEvent(state, {
      kind: "outbox_batch",
      batchId,
      deliveredThroughCursor: deliveredThrough,
      itemIds,
      disposition,
      hasPendingApproval: payload.hasPendingApproval === true || disposition === "immediate_approval",
      receivedAtMs: daemonEv.timestampMs,
    });
    return {
      ...merged,
      triggeredRules: dedupeRules(["R1_MONOTONIC_CURSOR_FENCE", ...merged.triggeredRules]),
    };
  }

  if (daemonEv.type === "workspace_grant.revoked") {
    const staledFiberIds = Array.isArray(payload.staledFiberIds)
      ? new Set(payload.staledFiberIds.filter((id): id is string => isNonNullString(id)))
      : new Set<string>();
    let invalidatedAny = false;
    const nextEntries = state.entries.map((entry) => {
      if (entry.suspendedFiberId !== null && staledFiberIds.has(entry.suspendedFiberId)) {
        invalidatedAny = true;
        return {
          ...entry,
          fiberDecisionState: "stale" as const,
          suspendedFiberId: null,
          lastAppliedCursor: daemonEv.cursor,
          lastUpdatedAtMs: Math.max(entry.lastUpdatedAtMs, daemonEv.timestampMs),
        };
      }
      return entry;
    });
    return {
      nextState: {
        ...state,
        localAppliedCursor: daemonEv.cursor,
        entries: nextEntries,
      },
      applied: true,
      triggeredRules: ["R1_MONOTONIC_CURSOR_FENCE"],
      actions: invalidatedAny ? ["invalidate_fiber_card"] : ["none"],
    };
  }

  if (
    daemonEv.type === "s2.run_started" ||
    daemonEv.type === "s2.run_updated" ||
    daemonEv.type === "s2.run_settled" ||
    daemonEv.type === "s2.fiber_suspended" ||
    daemonEv.type === "s2.fiber_resumed"
  ) {
    return reconcileS2LifecycleWsEvent(state, daemonEv);
  }

  // All other valid space events advance monotonic cursor without disturbing live streams.
  return {
    nextState: {
      ...state,
      localAppliedCursor: daemonEv.cursor,
    },
    applied: true,
    triggeredRules: ["R1_MONOTONIC_CURSOR_FENCE"],
    actions: ["none"],
  };
}

function reconcileS2LifecycleWsEvent(
  state: ThreadLedgerSnapshot,
  daemonEv: WsEvent["event"],
): ThreadLedgerReconcileResult {
  const payload = daemonEv.payload;
  // M2: Only `s2.run_*` events use `entityId` as `runId`; `s2.fiber_*` events set `entityId === fiberId`.
  const runId = isNonNullString(payload.runId)
    ? payload.runId
    : daemonEv.type.startsWith("s2.run_")
      ? (daemonEv.entityId ?? null)
      : null;
  const turnId = isNonNullString(payload.turnId) ? payload.turnId : null;
  const runStatus = isNonNullString(payload.runStatus) ? payload.runStatus : undefined;
  const stopReason = isNonNullString(payload.stopReason) ? payload.stopReason : null;
  const effectState = isNonNullString(payload.effectState) ? payload.effectState : null;
  const unknownEffectIds = Array.isArray(payload.unknownEffectIds)
    ? payload.unknownEffectIds.filter((id): id is string => isNonNullString(id))
    : [];
  const lockReplay = hasHardReplayLockSignal({
    runStatus,
    stopReason,
    replayForbidden: payload.replayForbidden === true,
    effectState,
    unknownEffectIds,
  });

  // B2: Live `s2.fiber_resumed` settles OLD `payload.fiberId` (`approved: false` -> `"rejected"`),
  // supports chained NEW `payload.suspendedFiberId`, `runStatus`, `stopReason`, `effectState`, and Rule 9 hard lock.
  if (daemonEv.type === "s2.fiber_resumed") {
    const resolvedFiberId = isNonNullString(payload.fiberId) ? payload.fiberId : daemonEv.entityId ?? null;
    const chainedFiberId =
      isNonNullString(payload.suspendedFiberId) && payload.suspendedFiberId !== resolvedFiberId
        ? payload.suspendedFiberId
        : null;
    const approved = typeof payload.approved === "boolean" ? payload.approved : undefined;
    const settledFiberState = approved === false ? ("rejected" as const) : ("settled" as const);

    const idx = findEntryIndex(state.entries, { fiberId: resolvedFiberId, runId, turnId });
    const existing = idx !== -1 ? state.entries[idx]! : null;

    const rules: ThreadLedgerRuleId[] = ["R1_MONOTONIC_CURSOR_FENCE", "R4_SINGLE_DECISION_PER_FIBER"];
    const actions: ThreadLedgerEffectAction[] = [];
    if (lockReplay) {
      rules.push("R9_NO_BLIND_REPLAY_ON_INTERRUPTED");
      actions.push("disable_replay_control");
    }
    if (chainedFiberId !== null) {
      actions.push("surface_immediate_approval");
    }

    if (!existing && !chainedFiberId && !runStatus && !lockReplay && !runId) {
      return {
        nextState: { ...state, localAppliedCursor: daemonEv.cursor },
        applied: true,
        triggeredRules: dedupeRules(rules),
        actions: dedupeActions(actions),
      };
    }

    const baseEntry: ThreadLedgerEntry = existing ?? {
      entryId: isNonNullString(payload.entryId)
        ? payload.entryId
        : turnId
          ? `entry_${turnId}`
          : runId
            ? `entry_${runId}`
            : `entry_${resolvedFiberId ?? daemonEv.cursor}`,
      spaceId: state.spaceId,
      conversationId: state.conversationId,
      turnId,
      runId,
      phase: "settled",
      observerConnected: true,
      stopRequested: false,
      replayForbidden: false,
      suspendedFiberId: null,
      streamText: "",
      lastAppliedCursor: daemonEv.cursor,
      lastUpdatedAtMs: daemonEv.timestampMs,
      stopReason: null,
      appliedOutboxItemIds: [],
    };

    const mappedRunPhase = runStatus ? mapPublicRunStatusToPhase(runStatus, baseEntry.observerConnected) : null;
    const nextPhase =
      chainedFiberId !== null
        ? "suspended"
        : mappedRunPhase ??
          (approved === false || lockReplay || payload.continuationCompleted !== undefined
            ? "settled"
            : baseEntry.phase === "suspended"
              ? "settled"
              : baseEntry.phase);

    const updated: ThreadLedgerEntry = {
      ...baseEntry,
      turnId: turnId ?? baseEntry.turnId,
      runId: runId ?? baseEntry.runId,
      phase: nextPhase,
      replayForbidden: baseEntry.replayForbidden || lockReplay,
      suspendedFiberId: chainedFiberId,
      fiberDecisionState: chainedFiberId !== null ? "pending" : settledFiberState,
      stopReason: stopReason ?? baseEntry.stopReason,
      lastAppliedCursor: daemonEv.cursor,
      lastUpdatedAtMs: Math.max(baseEntry.lastUpdatedAtMs, daemonEv.timestampMs),
    };

    const nextEntries =
      idx !== -1
        ? state.entries.map((entry, i) => (i === idx ? updated : entry))
        : [...state.entries, updated];

    return {
      nextState: { ...state, localAppliedCursor: daemonEv.cursor, entries: nextEntries },
      applied: true,
      triggeredRules: dedupeRules(rules),
      actions: dedupeActions(actions),
    };
  }

  // M1: For `s2.run_started`, match strictly by `runId` (or explicit `entryId`), so a brand-new `runId`
  // starts a fresh non-stopped entry instead of inheriting a prior stopped run's latch.
  const fiberId = isNonNullString(payload.suspendedFiberId)
    ? payload.suspendedFiberId
    : isNonNullString(payload.fiberId)
      ? payload.fiberId
      : daemonEv.type === "s2.fiber_suspended"
        ? (daemonEv.entityId ?? null)
        : null;

  const explicitEntryId = isNonNullString(payload.entryId) ? payload.entryId : null;
  const idx =
    daemonEv.type === "s2.run_started"
      ? findEntryIndex(state.entries, { entryId: explicitEntryId, runId })
      : findEntryIndex(state.entries, { entryId: explicitEntryId, runId, turnId, fiberId });
  const existing = idx !== -1 ? state.entries[idx]! : null;

  // M1 / Rule 7: For a stopped runId (whether `stopping` OR `settled(user_stop)`), drop late non-terminal
  // `s2.run_updated` and `s2.fiber_suspended` frames WITHOUT mutating `nextState` or firing subscribers.
  const existingStoppedForSameRun =
    existing !== null &&
    (existing.stopRequested ||
      existing.phase === "stopping" ||
      (existing.phase === "settled" && existing.stopReason === "user_stop")) &&
    (runId === null || existing.runId === null || existing.runId === runId);

  if (
    existingStoppedForSameRun &&
    ((daemonEv.type === "s2.run_updated" &&
      (runStatus === "running" || runStatus === "suspended" || runStatus === undefined)) ||
      daemonEv.type === "s2.fiber_suspended")
  ) {
    return {
      nextState: state,
      applied: false,
      triggeredRules: ["R7_DROP_LATE_STREAM_AFTER_STOP"],
      rejectedReason: `Dropped late '${daemonEv.type}' for explicitly stopped run`,
      actions: ["none"],
    };
  }

  // B5: Terminal monotonicity on WS too — an already-settled runId NEVER regresses to `running`/`suspended`.
  const existingSettledForSameRun =
    existing !== null &&
    isTerminalPhase(existing.phase) &&
    (runId === null || existing.runId === null || existing.runId === runId);
  if (
    existingSettledForSameRun &&
    ((daemonEv.type === "s2.run_updated" && (runStatus === "running" || runStatus === "suspended" || runStatus === undefined)) ||
      daemonEv.type === "s2.fiber_suspended")
  ) {
    return {
      nextState: state,
      applied: false,
      triggeredRules: ["R1_MONOTONIC_CURSOR_FENCE"],
      rejectedReason: `Dropped late non-terminal '${daemonEv.type}' over already-settled run`,
      actions: ["none"],
    };
  }

  const rules: ThreadLedgerRuleId[] = ["R1_MONOTONIC_CURSOR_FENCE"];
  const actions: ThreadLedgerEffectAction[] = [];

  // M1: If `s2.run_started` reuses an entryId with a NEW distinct `runId`, reset old stop/replay latches.
  const startingFreshRunOnReusedEntry =
    daemonEv.type === "s2.run_started" && existing !== null && runId !== null && existing.runId !== runId;

  const baseEntry: ThreadLedgerEntry =
    existing && !startingFreshRunOnReusedEntry
      ? existing
      : {
          entryId:
            explicitEntryId ??
            (existing && startingFreshRunOnReusedEntry
              ? existing.entryId
              : turnId
                ? `entry_${turnId}`
                : runId
                  ? `entry_${runId}`
                  : fiberId
                    ? `entry_${fiberId}`
                    : `entry_${daemonEv.cursor}`),
          spaceId: state.spaceId,
          conversationId: state.conversationId,
          turnId,
          runId,
          phase: "streaming",
          observerConnected: true,
          stopRequested: false,
          replayForbidden: false,
          suspendedFiberId: null,
          streamText: "",
          lastAppliedCursor: daemonEv.cursor,
          lastUpdatedAtMs: daemonEv.timestampMs,
          stopReason: null,
          appliedOutboxItemIds: [],
        };

  let nextPhase = baseEntry.phase;
  let nextSuspendedFiberId = baseEntry.suspendedFiberId;
  let nextFiberDecisionState = baseEntry.fiberDecisionState;

  if (daemonEv.type === "s2.run_started") {
    nextPhase = baseEntry.observerConnected ? "streaming" : "detached_running";
  } else if (daemonEv.type === "s2.fiber_suspended") {
    nextPhase = "suspended";
    nextSuspendedFiberId = fiberId ?? baseEntry.suspendedFiberId;
    if (nextSuspendedFiberId !== baseEntry.suspendedFiberId || nextFiberDecisionState === undefined) {
      nextFiberDecisionState = "pending";
    }
  } else if (daemonEv.type === "s2.run_updated") {
    const mapped = mapPublicRunStatusToPhase(runStatus, baseEntry.observerConnected);
    if (mapped) nextPhase = mapped;
    if (nextPhase === "suspended" && fiberId) {
      nextSuspendedFiberId = fiberId;
      if (fiberId !== baseEntry.suspendedFiberId || nextFiberDecisionState === undefined) {
        nextFiberDecisionState = "pending";
      }
    }
  } else if (daemonEv.type === "s2.run_settled") {
    nextPhase = runStatus === "suspended" && fiberId ? "suspended" : "settled";
    nextSuspendedFiberId = nextPhase === "suspended" ? fiberId : null;
    if (nextPhase === "settled" && baseEntry.suspendedFiberId !== null) {
      nextFiberDecisionState = "settled";
    }
  }

  const nextReplayForbidden = baseEntry.replayForbidden || lockReplay;
  if (lockReplay) {
    rules.push("R9_NO_BLIND_REPLAY_ON_INTERRUPTED");
    actions.push("disable_replay_control");
  }

  const updatedEntry: ThreadLedgerEntry = {
    ...baseEntry,
    turnId: turnId ?? baseEntry.turnId,
    runId: runId ?? baseEntry.runId,
    phase: nextPhase,
    replayForbidden: nextReplayForbidden,
    suspendedFiberId: nextSuspendedFiberId,
    ...(nextFiberDecisionState !== undefined ? { fiberDecisionState: nextFiberDecisionState } : {}),
    stopReason: stopReason ?? baseEntry.stopReason,
    lastAppliedCursor: daemonEv.cursor,
    lastUpdatedAtMs: Math.max(baseEntry.lastUpdatedAtMs, daemonEv.timestampMs),
  };

  const nextEntries =
    idx !== -1
      ? state.entries.map((entry, i) => (i === idx ? updatedEntry : entry))
      : [...state.entries, updatedEntry];

  return {
    nextState: {
      ...state,
      localAppliedCursor: daemonEv.cursor,
      entries: nextEntries,
    },
    applied: true,
    triggeredRules: dedupeRules(rules),
    actions: dedupeActions(actions),
  };
}

/**
 * Rule 5: Deterministic structured HTTP 409 Conflict routing across all 6 canonical codes.
 */
export function reconcileConflict409(
  state: ThreadLedgerSnapshot,
  event: Conflict409Event,
): ThreadLedgerReconcileResult {
  const err = event.error;

  if (err.code === "stale_run_basis" && err.compartmentShredded === true) {
    return applyTombstonePurge(state, {
      compartmentId: err.capturedBasis?.compartmentId ?? null,
      shreddedSpaceId: err.capturedBasis?.spaceId ?? err.spaceId ?? state.spaceId,
      affectsCurrentThread: true,
      cursor: err.snapshotCursor,
      extraRules: ["R5_CONFLICT_409_ROUTING"],
    });
  }

  const nextCursor = Math.max(state.localAppliedCursor, err.snapshotCursor ?? 0);
  const idx = findEntryIndex(state.entries, {
    entryId: event.entryId ?? null,
    fiberId: err.fiberId ?? null,
    runId: err.runId ?? null,
  });

  if (err.code === "already_settled") {
    const target = idx !== -1 ? state.entries[idx]! : null;
    // m1: Guard against `target === null` (`undefined !== null` would evaluate true).
    const fiberInvolved =
      isNonNullString(err.fiberId) ||
      (target !== null && (target.suspendedFiberId !== null || target.fiberDecisionState !== undefined));
    const nextEntries = target
      ? state.entries.map((entry, i) =>
          i === idx
            ? {
                ...entry,
                phase: "settled" as const,
                fiberDecisionState: "settled" as const,
                suspendedFiberId: null,
                lastAppliedCursor: Math.max(entry.lastAppliedCursor, nextCursor),
                lastUpdatedAtMs: Math.max(entry.lastUpdatedAtMs, event.occurredAtMs),
              }
            : entry,
        )
      : state.entries;

    return {
      nextState: {
        ...state,
        localAppliedCursor: nextCursor,
        entries: nextEntries,
      },
      applied: true,
      triggeredRules: fiberInvolved
        ? ["R4_SINGLE_DECISION_PER_FIBER", "R5_CONFLICT_409_ROUTING"]
        : ["R5_CONFLICT_409_ROUTING"],
      actions: ["refresh_terminal_status"],
    };
  }

  if (err.code === "wake_rejected") {
    const nextEntries =
      idx !== -1
        ? state.entries.map((entry, i) =>
            i === idx
              ? {
                  ...entry,
                  fiberDecisionState: "stale" as const,
                  suspendedFiberId: null,
                  lastAppliedCursor: Math.max(entry.lastAppliedCursor, nextCursor),
                  lastUpdatedAtMs: Math.max(entry.lastUpdatedAtMs, event.occurredAtMs),
                }
              : entry,
          )
        : state.entries;

    return {
      nextState: {
        ...state,
        localAppliedCursor: nextCursor,
        entries: nextEntries,
      },
      applied: true,
      triggeredRules: ["R5_CONFLICT_409_ROUTING"],
      actions: ["invalidate_fiber_card"],
    };
  }

  if (err.code === "stale_run_basis") {
    let invalidatedCard = false;
    const nextEntries = state.entries.map((entry, i) => {
      const matched = idx !== -1 ? i === idx : entry.suspendedFiberId !== null;
      if (!matched) return entry;
      if (entry.suspendedFiberId !== null) invalidatedCard = true;
      return {
        ...entry,
        ...(entry.suspendedFiberId !== null ? { fiberDecisionState: "stale" as const, suspendedFiberId: null } : {}),
        lastAppliedCursor: Math.max(entry.lastAppliedCursor, nextCursor),
        lastUpdatedAtMs: Math.max(entry.lastUpdatedAtMs, event.occurredAtMs),
      };
    });
    return {
      nextState: {
        ...state,
        localAppliedCursor: nextCursor,
        entries: nextEntries,
      },
      applied: true,
      triggeredRules: ["R5_CONFLICT_409_ROUTING"],
      actions: invalidatedCard ? ["invalidate_fiber_card", "refresh_terminal_status"] : ["refresh_terminal_status"],
    };
  }

  if (err.code === "idempotency_conflict") {
    return {
      nextState: {
        ...state,
        localAppliedCursor: nextCursor,
      },
      applied: true,
      triggeredRules: ["R5_CONFLICT_409_ROUTING"],
      actions: ["refresh_terminal_status"],
    };
  }

  // `revision_conflict` & `space_archived`: preserve local state & diffs without blind overwrite.
  return {
    nextState: {
      ...state,
      localAppliedCursor: nextCursor,
    },
    applied: true,
    triggeredRules: ["R5_CONFLICT_409_ROUTING"],
    actions: ["none"],
  };
}

/**
 * Rule 8: Idempotent off-page Outbox batch merging with 0ms immediate-approval bypass
 * and silent watermark advancement on `suppressed_no_new_finding`.
 */
export function reconcileOutboxBatchEvent(
  state: ThreadLedgerSnapshot,
  event: OutboxBatchEvent,
): ThreadLedgerReconcileResult {
  const existingItemIds = new Set<string>();
  for (const entry of state.entries) {
    for (const id of entry.appliedOutboxItemIds) existingItemIds.add(id);
  }
  const newItemIds = event.itemIds.filter((id) => !existingItemIds.has(id));
  const cursorAdvances = event.deliveredThroughCursor > state.deliveredOutboxThroughCursor;
  const cursorRegresses = event.deliveredThroughCursor < state.deliveredOutboxThroughCursor;

  if (event.disposition === "suppressed_no_new_finding") {
    if (!cursorAdvances && newItemIds.length === 0) {
      return {
        nextState: state,
        applied: false,
        triggeredRules: cursorRegresses
          ? ["R1_MONOTONIC_CURSOR_FENCE", "R8_IDEMPOTENT_OUTBOX_MERGE"]
          : ["R8_IDEMPOTENT_OUTBOX_MERGE"],
        rejectedReason: `Duplicate suppressed outbox watermark (${event.deliveredThroughCursor} <= ${state.deliveredOutboxThroughCursor})`,
        actions: ["none"],
      };
    }
    const nextDelivered = Math.max(state.deliveredOutboxThroughCursor, event.deliveredThroughCursor);
    return {
      nextState: {
        ...state,
        localAppliedCursor: Math.max(state.localAppliedCursor, nextDelivered),
        deliveredOutboxThroughCursor: nextDelivered,
      },
      applied: true,
      triggeredRules: ["R8_IDEMPOTENT_OUTBOX_MERGE"],
      actions: ["none"],
    };
  }

  // M5: On an empty thread (no entries yet to store `appliedOutboxItemIds`), deduplicate by watermark.
  const duplicateOnEmptyThread = state.entries.length === 0 && !cursorAdvances;
  if (duplicateOnEmptyThread || (newItemIds.length === 0 && !cursorAdvances)) {
    return {
      nextState: state,
      applied: false,
      triggeredRules: cursorRegresses
        ? ["R1_MONOTONIC_CURSOR_FENCE", "R8_IDEMPOTENT_OUTBOX_MERGE"]
        : ["R8_IDEMPOTENT_OUTBOX_MERGE"],
      rejectedReason: `Duplicate outbox batch '${event.batchId}' already applied`,
      actions: ["none"],
    };
  }

  const nextDelivered = Math.max(state.deliveredOutboxThroughCursor, event.deliveredThroughCursor);
  const nextCursor = Math.max(state.localAppliedCursor, nextDelivered);

  let nextEntries = state.entries;
  if (state.entries.length > 0 && (newItemIds.length > 0 || cursorAdvances)) {
    const targetIdx = state.entries.length - 1;
    nextEntries = state.entries.map((entry, idx) =>
      idx === targetIdx
        ? {
            ...entry,
            lastAppliedCursor: Math.max(entry.lastAppliedCursor, nextCursor),
            lastUpdatedAtMs: Math.max(entry.lastUpdatedAtMs, event.receivedAtMs),
            appliedOutboxItemIds: dedupeAppend(entry.appliedOutboxItemIds, newItemIds),
          }
        : entry,
    );
  }

  const needsImmediateApproval = event.disposition === "immediate_approval" || event.hasPendingApproval === true;

  return {
    nextState: {
      ...state,
      localAppliedCursor: nextCursor,
      deliveredOutboxThroughCursor: nextDelivered,
      entries: nextEntries,
    },
    applied: true,
    triggeredRules: ["R8_IDEMPOTENT_OUTBOX_MERGE"],
    actions: needsImmediateApproval ? ["surface_immediate_approval"] : ["none"],
  };
}
