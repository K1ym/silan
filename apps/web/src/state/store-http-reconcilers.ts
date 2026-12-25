import {
  ConversationTurnsResponseSchema,
  DetachedRunStatusViewSchema,
  S2ResumeResponseSchema,
  S2RunStopResponseSchema,
  type ConversationTurnsResponse,
  type DetachedRunStatusView,
  type MonotonicCursor,
  type S2ResumeResponse,
  type S2RunStopResponse,
  type ThreadLedgerEffectAction,
  type ThreadLedgerEntry,
  type ThreadLedgerRuleId,
} from "@silan/contracts";
import {
  dedupeActions,
  dedupeAppend,
  dedupeRules,
  extractSnapshotCursor,
  findEntryIndex,
  hasHardReplayLockSignal,
  isLiveNonTerminalPhase,
  isNonNullString,
  mapPublicRunStatusToPhase,
  mergeMonotonicCostState,
  resolveHonestTerminalOutcome,
} from "./helpers.ts";
import {
  dispatchThreadEventInternal,
  getOrEnsureThread,
  recordStopLatches,
  upsertEntryInThread,
} from "./store-dispatch.ts";
import {
  commitStoreChanges,
  ensurePendingFiberLock,
  getOrCreateEntryAuxMeta,
  isSpaceOrCompartmentShredded,
  mergeToolSummaryList,
  mergeTouchedNotes,
  type InternalStoreState,
  type InternalThreadState,
} from "./store-state.ts";
import type { LedgerMutationOutcome, ThreadId } from "./types.ts";

function applySingleRunViewToThread(
  store: InternalStoreState,
  thread: InternalThreadState,
  view: DetachedRunStatusView,
  snapshotCursor: MonotonicCursor,
  requestedAtMs: number,
  dirtyThreads: Set<ThreadId>,
): { applied: boolean; rules: ThreadLedgerRuleId[]; actions: ThreadLedgerEffectAction[]; rejectedReason?: string } {
  const idx = findEntryIndex(thread.ledger.entries, {
    runId: view.runId,
    turnId: view.turnId,
    fiberId: view.suspendedFiberId,
  });
  const local = idx !== -1 ? thread.ledger.entries[idx]! : null;
  const rules: ThreadLedgerRuleId[] = ["R1_MONOTONIC_CURSOR_FENCE"];
  const actions: ThreadLedgerEffectAction[] = [];

  const isTerminalOrSuspended = view.runStatus !== "running";
  if (local && isLiveNonTerminalPhase(local.phase)) {
    const canTransition =
      isTerminalOrSuspended &&
      snapshotCursor >= local.lastAppliedCursor &&
      requestedAtMs >= local.lastUpdatedAtMs &&
      (snapshotCursor > local.lastAppliedCursor || requestedAtMs > local.lastUpdatedAtMs);
    if (!canTransition) {
      return {
        applied: false,
        rules: ["R2_REJECT_STALE_HTTP_SNAPSHOT"],
        actions: ["none"],
        rejectedReason: `Run status snapshot for '${view.runId}' rejected to protect active streaming turn`,
      };
    }
  }

  const hasAmbiguousBatch = view.batches.some((b) => b.status === "ambiguous" || b.ambiguousEffectIds.length > 0);
  const hardReplayLock = hasHardReplayLockSignal({
    runStatus: view.runStatus,
    attemptStatus: view.attemptStatus,
    stopReason: view.stopReason,
    replayForbidden: view.replayForbidden,
    effectState: view.effectState ?? null,
    unknownEffectIds: view.unknownEffectIds,
    hasAmbiguousBatch,
  });
  const nextReplayForbidden = (local?.replayForbidden ?? false) || hardReplayLock;

  if (nextReplayForbidden) {
    rules.push("R9_NO_BLIND_REPLAY_ON_INTERRUPTED");
    actions.push("disable_replay_control");
  }

  const observerConnected = local?.observerConnected ?? store.connectionState === "connected";
  const mappedPhase = mapPublicRunStatusToPhase(view.runStatus, observerConnected) ?? "settled";
  const nextPhase = local?.stopRequested && mappedPhase !== "settled" ? "stopping" : mappedPhase;

  const entryId = local?.entryId ?? (view.turnId ? `entry_${view.turnId}` : `entry_${view.runId}`);
  const existingFiberLock = view.suspendedFiberId ? store.fiberLocks.get(view.suspendedFiberId) : null;
  const nextFiberDecisionState =
    nextPhase === "suspended" && view.suspendedFiberId !== null
      ? existingFiberLock?.state ?? local?.fiberDecisionState ?? "pending"
      : local?.fiberDecisionState;

  const nextEntry: ThreadLedgerEntry = {
    entryId,
    spaceId: thread.spaceId,
    conversationId: thread.conversationId,
    turnId: view.turnId ?? local?.turnId ?? null,
    runId: view.runId,
    phase: nextPhase,
    observerConnected,
    stopRequested:
      (local?.stopRequested ?? false) || view.stopReason === "user_stop" || view.runStatus === "stopped",
    replayForbidden: nextReplayForbidden,
    suspendedFiberId: nextPhase === "suspended" ? view.suspendedFiberId : null,
    ...(nextFiberDecisionState !== undefined ? { fiberDecisionState: nextFiberDecisionState } : {}),
    streamText:
      view.replyText !== null && nextPhase === "settled"
        ? view.replyText
        : local?.streamText ?? view.replyText ?? "",
    lastAppliedCursor: Math.max(local?.lastAppliedCursor ?? 0, snapshotCursor),
    lastUpdatedAtMs: Math.max(local?.lastUpdatedAtMs ?? 0, view.endedAtMs ?? view.startedAtMs, requestedAtMs),
    stopReason: view.stopReason ?? local?.stopReason ?? null,
    appliedOutboxItemIds: local ? [...local.appliedOutboxItemIds] : [],
  };

  upsertEntryInThread(thread, nextEntry, idx);
  if (nextEntry.stopRequested) {
    recordStopLatches(thread, view.runId, view.turnId);
  }

  const aux = getOrCreateEntryAuxMeta(thread, entryId);
  aux.runStatus = view.runStatus;
  aux.costState = mergeMonotonicCostState(aux.costState, view.costState);
  aux.effectState = view.effectState ?? aux.effectState;
  aux.unknownEffectIds = dedupeAppend(aux.unknownEffectIds, view.unknownEffectIds);
  aux.hasAmbiguousBatch = aux.hasAmbiguousBatch || hasAmbiguousBatch;
  aux.twoLineReceipt = view.twoLineReceipt ?? aux.twoLineReceipt;
  aux.pyramidSummary = view.pyramidSummary ?? aux.pyramidSummary;
  aux.touchedNotes = mergeTouchedNotes(aux.touchedNotes, view.touchedNotes ?? []);
  if (view.tools.length > 0) {
    aux.streamProgress = {
      ...aux.streamProgress,
      toolProgress: mergeToolSummaryList(aux.streamProgress.toolProgress, view.tools),
    };
  }
  aux.terminalOutcome =
    nextPhase === "settled"
      ? resolveHonestTerminalOutcome({
          runStatus: view.runStatus,
          stopReason: view.stopReason,
          effectState: aux.effectState,
          unknownEffectIds: aux.unknownEffectIds,
          replayForbidden: nextReplayForbidden,
        })
      : null;

  if (nextPhase === "suspended" && view.suspendedFiberId !== null) {
    ensurePendingFiberLock(store, {
      fiberId: view.suspendedFiberId,
      spaceId: thread.spaceId,
      conversationId: thread.conversationId,
      entryId,
    });
  }

  thread.ledger = {
    ...thread.ledger,
    localAppliedCursor: Math.max(thread.ledger.localAppliedCursor, snapshotCursor),
  };
  store.highWaterCursor = Math.max(store.highWaterCursor, thread.ledger.localAppliedCursor);
  dirtyThreads.add(thread.threadId);
  return { applied: true, rules: dedupeRules(rules), actions: dedupeActions(actions) };
}

export function reconcileConversationTurnsInStore(
  store: InternalStoreState,
  rawResponse: ConversationTurnsResponse,
  requestedAtMs: number,
): LedgerMutationOutcome {
  const response = ConversationTurnsResponseSchema.parse(rawResponse);
  const conversationId = response.conversationId ?? response.turns[0]?.conversationId ?? null;
  if (!conversationId) {
    return {
      applied: false,
      triggeredRules: ["R1_MONOTONIC_CURSOR_FENCE"],
      rejectedReason: "ConversationTurnsResponse missing conversationId",
      actions: ["none"],
    };
  }

  if (isSpaceOrCompartmentShredded(store, response.spaceId)) {
    return {
      applied: false,
      triggeredRules: ["R3_TOMBSTONE_PURGE_ON_410"],
      rejectedReason: `Rejected conversation turns snapshot for shredded space '${response.spaceId}'`,
      actions: ["none"],
    };
  }

  const { thread, created } = getOrEnsureThread(store, response.spaceId, conversationId);
  if (thread.ledger.tombstoned) {
    return {
      applied: false,
      triggeredRules: ["R3_TOMBSTONE_PURGE_ON_410"],
      rejectedReason: `Rejected conversation turns snapshot for tombstoned thread '${thread.threadId}'`,
      actions: ["none"],
    };
  }

  const snapshotCursor = extractSnapshotCursor(response) ?? thread.ledger.localAppliedCursor;
  const hasActiveStream = thread.ledger.entries.some((e) => isLiveNonTerminalPhase(e.phase));

  if (snapshotCursor < thread.ledger.localAppliedCursor) {
    return {
      applied: false,
      triggeredRules: ["R1_MONOTONIC_CURSOR_FENCE", "R2_REJECT_STALE_HTTP_SNAPSHOT"],
      rejectedReason: `snapshotCursor (${snapshotCursor}) < localAppliedCursor (${thread.ledger.localAppliedCursor})${hasActiveStream ? " over active streaming turn" : ""}`,
      actions: ["none"],
    };
  }
  if (snapshotCursor === thread.ledger.localAppliedCursor && requestedAtMs < thread.lastSnapshotRequestedAtMs) {
    return {
      applied: false,
      triggeredRules: ["R1_MONOTONIC_CURSOR_FENCE", "R2_REJECT_STALE_HTTP_SNAPSHOT"],
      rejectedReason: `Stale HTTP snapshot requestedAtMs (${requestedAtMs}) < lastSnapshotRequestedAtMs (${thread.lastSnapshotRequestedAtMs})`,
      actions: ["none"],
    };
  }

  const dirtyThreads = new Set<ThreadId>();
  if (created) dirtyThreads.add(thread.threadId);
  const allRules: ThreadLedgerRuleId[] = ["R1_MONOTONIC_CURSOR_FENCE"];
  const allActions: ThreadLedgerEffectAction[] = [];

  const prevTurnCount = thread.turns.length;
  const turnMap = new Map(thread.turns.map((t) => [t.id, t]));
  let turnsChanged = false;
  for (const turn of response.turns) {
    const prev = turnMap.get(turn.id);
    if (!prev || prev.assistantReply !== turn.assistantReply || prev.createdAtMs !== turn.createdAtMs) {
      turnsChanged = true;
    }
    turnMap.set(turn.id, turn);
  }
  if (turnMap.size !== prevTurnCount) turnsChanged = true;
  thread.turns = [...turnMap.values()].sort((a, b) => a.createdAtMs - b.createdAtMs);

  let anyRunApplied = false;
  let anyRunRejectedForStream = false;
  for (const run of response.runs ?? []) {
    const res = applySingleRunViewToThread(store, thread, run, snapshotCursor, requestedAtMs, dirtyThreads);
    allRules.push(...res.rules);
    allActions.push(...res.actions);
    if (res.applied) anyRunApplied = true;
    else if (res.rules.includes("R2_REJECT_STALE_HTTP_SNAPSHOT")) anyRunRejectedForStream = true;
  }

  const cursorAdvanced = snapshotCursor > thread.ledger.localAppliedCursor;
  if (
    hasActiveStream &&
    !turnsChanged &&
    !anyRunApplied &&
    !cursorAdvanced &&
    (anyRunRejectedForStream || (response.runs?.length ?? 0) === 0)
  ) {
    return {
      applied: false,
      triggeredRules: ["R2_REJECT_STALE_HTTP_SNAPSHOT"],
      rejectedReason: `Conversation turns snapshot (cursor ${snapshotCursor}) rejected to protect active streaming turn`,
      actions: ["none"],
    };
  }

  thread.lastSnapshotRequestedAtMs = Math.max(thread.lastSnapshotRequestedAtMs, requestedAtMs);
  thread.basisStale = false;

  if (response.recovery) {
    ensurePendingFiberLock(store, {
      fiberId: response.recovery.suspendedFiberId,
      spaceId: thread.spaceId,
      conversationId: thread.conversationId,
      entryId: null,
    });
  }

  thread.ledger = {
    ...thread.ledger,
    localAppliedCursor: Math.max(thread.ledger.localAppliedCursor, snapshotCursor),
  };
  store.highWaterCursor = Math.max(store.highWaterCursor, thread.ledger.localAppliedCursor);
  dirtyThreads.add(thread.threadId);
  commitStoreChanges(store, dirtyThreads);

  return {
    applied: true,
    triggeredRules: dedupeRules(allRules),
    actions: dedupeActions(allActions),
  };
}

export function reconcileRunStatusInStore(
  store: InternalStoreState,
  rawView: DetachedRunStatusView,
  requestedAtMs: number,
): LedgerMutationOutcome {
  const view = DetachedRunStatusViewSchema.parse(rawView);
  if (isSpaceOrCompartmentShredded(store, view.spaceId)) {
    return {
      applied: false,
      triggeredRules: ["R3_TOMBSTONE_PURGE_ON_410"],
      rejectedReason: `Rejected run status snapshot for shredded space '${view.spaceId}'`,
      actions: ["none"],
    };
  }

  const conversationId = view.conversationId ?? view.turn?.conversationId ?? null;
  if (!conversationId) {
    return {
      applied: false,
      triggeredRules: ["R1_MONOTONIC_CURSOR_FENCE"],
      rejectedReason: `DetachedRunStatusView '${view.runId}' missing conversationId`,
      actions: ["none"],
    };
  }

  const { thread, created } = getOrEnsureThread(store, view.spaceId, conversationId);
  if (thread.ledger.tombstoned) {
    return {
      applied: false,
      triggeredRules: ["R3_TOMBSTONE_PURGE_ON_410"],
      rejectedReason: `Rejected run status snapshot for tombstoned thread '${thread.threadId}'`,
      actions: ["none"],
    };
  }

  const snapshotCursor = extractSnapshotCursor(view) ?? thread.ledger.localAppliedCursor;
  const hasActiveStream = thread.ledger.entries.some((e) => isLiveNonTerminalPhase(e.phase));
  if (snapshotCursor < thread.ledger.localAppliedCursor) {
    return {
      applied: false,
      triggeredRules: ["R1_MONOTONIC_CURSOR_FENCE", "R2_REJECT_STALE_HTTP_SNAPSHOT"],
      rejectedReason: `snapshotCursor (${snapshotCursor}) < localAppliedCursor (${thread.ledger.localAppliedCursor})${hasActiveStream ? " over active streaming turn" : ""}`,
      actions: ["none"],
    };
  }

  const dirtyThreads = new Set<ThreadId>();
  if (created) dirtyThreads.add(thread.threadId);
  const outcome = applySingleRunViewToThread(store, thread, view, snapshotCursor, requestedAtMs, dirtyThreads);
  if (dirtyThreads.size > 0 && outcome.applied) {
    commitStoreChanges(store, dirtyThreads);
  }
  return {
    applied: outcome.applied,
    triggeredRules: outcome.rules,
    ...(outcome.rejectedReason ? { rejectedReason: outcome.rejectedReason } : {}),
    actions: outcome.actions,
  };
}

export function reconcileStopResponseInStore(
  store: InternalStoreState,
  spaceId: string,
  conversationId: string,
  rawResponse: S2RunStopResponse,
  occurredAtMs: number,
): LedgerMutationOutcome {
  const response = S2RunStopResponseSchema.parse(rawResponse);
  if (isSpaceOrCompartmentShredded(store, spaceId)) {
    return {
      applied: false,
      triggeredRules: ["R3_TOMBSTONE_PURGE_ON_410"],
      rejectedReason: `Rejected stop response for shredded space '${spaceId}'`,
      actions: ["none"],
    };
  }

  const { thread, created } = getOrEnsureThread(store, spaceId, conversationId);
  if (thread.ledger.tombstoned) {
    return {
      applied: false,
      triggeredRules: ["R3_TOMBSTONE_PURGE_ON_410"],
      rejectedReason: `Rejected stop response for tombstoned thread '${thread.threadId}'`,
      actions: ["none"],
    };
  }

  const cursor = extractSnapshotCursor(response) ?? thread.ledger.localAppliedCursor;
  const idx = findEntryIndex(thread.ledger.entries, { runId: response.runId });
  const entry = idx !== -1 ? thread.ledger.entries[idx]! : null;
  const dirtyThreads = new Set<ThreadId>();
  if (created) dirtyThreads.add(thread.threadId);

  if (response.state === "stop_requested") {
    recordStopLatches(thread, response.runId, entry?.turnId ?? null);
    if (entry) {
      const { result, dirtyThreads: sub } = dispatchThreadEventInternal(store, thread, {
        kind: "explicit_stop",
        entryId: entry.entryId,
        runId: response.runId,
        cursor,
        occurredAtMs,
      });
      for (const id of sub) dirtyThreads.add(id);
      commitStoreChanges(store, dirtyThreads);
      return {
        applied: result.applied,
        triggeredRules: result.triggeredRules,
        ...(result.rejectedReason ? { rejectedReason: result.rejectedReason } : {}),
        actions: result.actions,
      };
    }
    commitStoreChanges(store, dirtyThreads);
    return { applied: true, triggeredRules: ["R7_DROP_LATE_STREAM_AFTER_STOP"], actions: ["none"] };
  }

  const nextCursor = Math.max(thread.ledger.localAppliedCursor, cursor);
  const entryId = entry?.entryId ?? `entry_${response.runId}`;
  const stopReason = response.stopReason ?? response.abortReason ?? entry?.stopReason ?? null;
  const lockReplay = hasHardReplayLockSignal({
    runStatus: response.state === "interrupted" ? "interrupted" : response.attemptStatus,
    attemptStatus: response.attemptStatus,
    stopReason,
    replayForbidden: entry?.replayForbidden ?? false,
  });

  const nextEntry: ThreadLedgerEntry = {
    entryId,
    spaceId,
    conversationId,
    turnId: entry?.turnId ?? null,
    runId: response.runId,
    phase: "settled",
    observerConnected: entry?.observerConnected ?? store.connectionState === "connected",
    stopRequested: (entry?.stopRequested ?? false) || response.stopRequested || stopReason === "user_stop",
    replayForbidden: (entry?.replayForbidden ?? false) || lockReplay,
    suspendedFiberId: null,
    ...(entry?.fiberDecisionState !== undefined ? { fiberDecisionState: entry.fiberDecisionState } : {}),
    streamText: entry?.streamText ?? "",
    lastAppliedCursor: Math.max(entry?.lastAppliedCursor ?? 0, nextCursor),
    lastUpdatedAtMs: Math.max(entry?.lastUpdatedAtMs ?? 0, occurredAtMs),
    stopReason,
    appliedOutboxItemIds: entry ? [...entry.appliedOutboxItemIds] : [],
  };
  upsertEntryInThread(thread, nextEntry, idx);
  if (nextEntry.stopRequested) {
    recordStopLatches(thread, response.runId, nextEntry.turnId);
  }

  const aux = getOrCreateEntryAuxMeta(thread, entryId);
  const runStatusMap =
    response.state === "completed"
      ? "completed"
      : response.state === "interrupted"
        ? "interrupted"
        : response.state === "aborted"
          ? stopReason === "authority_revoked" || stopReason === "authority_flipped"
            ? "revoked"
            : "stopped"
          : response.attemptStatus === "failed_dirty"
            ? "failed_dirty"
            : "failed_clean";
  aux.runStatus = runStatusMap;
  aux.terminalOutcome = resolveHonestTerminalOutcome({
    runStatus: runStatusMap,
    stopReason,
    replayForbidden: nextEntry.replayForbidden,
  });

  thread.ledger = { ...thread.ledger, localAppliedCursor: nextCursor };
  store.highWaterCursor = Math.max(store.highWaterCursor, nextCursor);
  dirtyThreads.add(thread.threadId);
  commitStoreChanges(store, dirtyThreads);

  return {
    applied: true,
    triggeredRules: lockReplay
      ? ["R7_DROP_LATE_STREAM_AFTER_STOP", "R9_NO_BLIND_REPLAY_ON_INTERRUPTED"]
      : ["R7_DROP_LATE_STREAM_AFTER_STOP"],
    actions: lockReplay ? ["disable_replay_control"] : ["none"],
  };
}

export function reconcileResumeResponseInStore(
  store: InternalStoreState,
  spaceId: string,
  conversationId: string,
  entryId: string,
  fiberId: string,
  rawResponse: S2ResumeResponse,
  occurredAtMs: number,
): LedgerMutationOutcome {
  const response = S2ResumeResponseSchema.parse(rawResponse);
  if (isSpaceOrCompartmentShredded(store, spaceId)) {
    return {
      applied: false,
      triggeredRules: ["R3_TOMBSTONE_PURGE_ON_410"],
      rejectedReason: `Rejected resume response for shredded space '${spaceId}'`,
      actions: ["none"],
    };
  }

  const { thread, created } = getOrEnsureThread(store, spaceId, conversationId);
  if (thread.ledger.tombstoned) {
    return {
      applied: false,
      triggeredRules: ["R3_TOMBSTONE_PURGE_ON_410"],
      rejectedReason: `Rejected resume response for tombstoned thread '${thread.threadId}'`,
      actions: ["none"],
    };
  }

  const dirtyThreads = new Set<ThreadId>();
  if (created) dirtyThreads.add(thread.threadId);
  const rules: ThreadLedgerRuleId[] = ["R4_SINGLE_DECISION_PER_FIBER"];
  const actions: ThreadLedgerEffectAction[] = [];

  const existingLock = store.fiberLocks.get(fiberId);
  const settledLockState =
    response.status === "rejected"
      ? "rejected"
      : response.status === "wake_rejected"
        ? "stale"
        : "settled";
  store.fiberLocks.set(fiberId, {
    fiberId,
    spaceId,
    conversationId,
    entryId,
    state: settledLockState,
    approved: existingLock?.approved ?? response.status !== "rejected",
    sourceSurface: existingLock?.sourceSurface ?? null,
    lockedAtMs: existingLock?.lockedAtMs ?? null,
    settledAtMs: occurredAtMs,
    invalidationReason:
      response.status === "wake_rejected" ? (response.reason ?? response.wakeState ?? "wake_rejected") : null,
    cardMeta: existingLock?.cardMeta ?? null,
  });

  if (response.status === "wake_rejected") {
    actions.push("invalidate_fiber_card");
  }

  if (response.grantRevokeOutcome?.status === "revoked" && response.grantRevokeOutcome.staledFiberIds) {
    for (const staledId of response.grantRevokeOutcome.staledFiberIds) {
      const lock = store.fiberLocks.get(staledId);
      if (lock) {
        store.fiberLocks.set(staledId, {
          ...lock,
          state: "stale",
          settledAtMs: occurredAtMs,
          invalidationReason: "GrantRevoked",
        });
      }
      for (const otherThread of store.threads.values()) {
        const matchIdx = otherThread.ledger.entries.findIndex((e) => e.suspendedFiberId === staledId);
        if (matchIdx !== -1) {
          const target = otherThread.ledger.entries[matchIdx]!;
          upsertEntryInThread(
            otherThread,
            {
              ...target,
              fiberDecisionState: "stale",
              suspendedFiberId: null,
              lastUpdatedAtMs: Math.max(target.lastUpdatedAtMs, occurredAtMs),
            },
            matchIdx,
          );
          dirtyThreads.add(otherThread.threadId);
        }
      }
      actions.push("invalidate_fiber_card");
    }
  }

  const nextCursor = Math.max(thread.ledger.localAppliedCursor, extractSnapshotCursor(response) ?? 0);
  const idx = findEntryIndex(thread.ledger.entries, {
    entryId,
    fiberId,
    runId: response.continuationRunId ?? response.runId ?? null,
  });
  const existing = idx !== -1 ? thread.ledger.entries[idx]! : null;
  const resolvedEntryId = existing?.entryId ?? entryId;

  const hasNewPause = isNonNullString(response.suspendedFiberId) && response.suspendedFiberId !== fiberId;
  const lockReplay = hasHardReplayLockSignal({
    runStatus: response.continuationStatus ?? null,
    replayForbidden: response.replayForbidden === true,
    effectState:
      response.effectState ?? (response.status === "compensation_incomplete" ? "compensation_incomplete" : null),
  });
  if (lockReplay) {
    rules.push("R9_NO_BLIND_REPLAY_ON_INTERRUPTED");
    actions.push("disable_replay_control");
  }

  const nextPhase = hasNewPause
    ? "suspended"
    : response.continuationDetached && response.continuationCompleted !== true && response.continuationStatus === "running"
      ? "detached_running"
      : "settled";

  const nextEntry: ThreadLedgerEntry = {
    entryId: resolvedEntryId,
    spaceId,
    conversationId,
    turnId: response.turnId ?? existing?.turnId ?? null,
    runId: response.continuationRunId ?? response.runId ?? existing?.runId ?? null,
    phase: nextPhase,
    observerConnected: existing?.observerConnected ?? store.connectionState === "connected",
    stopRequested: existing?.stopRequested ?? false,
    replayForbidden: (existing?.replayForbidden ?? false) || lockReplay,
    suspendedFiberId: hasNewPause ? response.suspendedFiberId! : null,
    fiberDecisionState: hasNewPause ? "pending" : settledLockState,
    streamText: response.replyText ?? existing?.streamText ?? "",
    lastAppliedCursor: Math.max(existing?.lastAppliedCursor ?? 0, nextCursor),
    lastUpdatedAtMs: Math.max(existing?.lastUpdatedAtMs ?? 0, occurredAtMs),
    stopReason: existing?.stopReason ?? null,
    appliedOutboxItemIds: existing ? [...existing.appliedOutboxItemIds] : [],
  };
  upsertEntryInThread(thread, nextEntry, idx);

  if (hasNewPause && response.suspendedFiberId) {
    ensurePendingFiberLock(store, {
      fiberId: response.suspendedFiberId,
      spaceId,
      conversationId,
      entryId: resolvedEntryId,
    });
    actions.push("surface_immediate_approval");
  }

  const aux = getOrCreateEntryAuxMeta(thread, resolvedEntryId);
  aux.approvalNoteApplied = response.approvalNoteApplied ?? aux.approvalNoteApplied;
  aux.twoLineReceipt = response.twoLineReceipt ?? aux.twoLineReceipt;
  aux.touchedNotes = mergeTouchedNotes(aux.touchedNotes, response.touchedNotes ?? []);
  if (response.effectState === "OutcomeUnknown") aux.effectState = "outcome_unknown";
  else if (response.status === "compensation_incomplete") aux.effectState = "compensation_incomplete";
  else if (response.status === "rolled_back") aux.effectState = "rolled_back";
  else if (response.status === "committed" || response.status === "confirmed") aux.effectState = "confirmed";

  const inferredRunStatus =
    response.continuationStatus ??
    (response.continuationCompleted === true && (response.status === "committed" || response.status === "confirmed")
      ? "completed"
      : null);
  aux.runStatus = inferredRunStatus ?? aux.runStatus;
  aux.terminalOutcome =
    nextPhase === "settled"
      ? resolveHonestTerminalOutcome({
          runStatus: inferredRunStatus,
          effectState: aux.effectState,
          replayForbidden: nextEntry.replayForbidden,
          resumeStatus: response.status,
          continuationCompleted: response.continuationCompleted,
          continuationError: response.continuationError,
        })
      : null;

  thread.ledger = { ...thread.ledger, localAppliedCursor: nextCursor };
  store.highWaterCursor = Math.max(store.highWaterCursor, nextCursor);
  dirtyThreads.add(thread.threadId);
  commitStoreChanges(store, dirtyThreads);

  return {
    applied: true,
    triggeredRules: dedupeRules(rules),
    actions: dedupeActions(actions),
  };
}
