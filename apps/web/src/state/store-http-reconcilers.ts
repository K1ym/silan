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
  isTerminalPhase,
  mapPublicRunStatusToPhase,
  mergeMonotonicCostState,
  resolveHonestTerminalOutcome,
} from "./helpers.ts";
import {
  dispatchThreadEventInternal,
  getOrEnsureThread,
  recordStopLatches,
  resolveThread,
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
  explicitCursor: MonotonicCursor | undefined,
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
  const sameRun = local !== null && (local.runId === null || local.runId === view.runId);
  const existingAux = local ? thread.entryMeta.get(local.entryId) ?? null : null;
  const hasExplicitTerminalOutcome =
    local !== null &&
    (local.stopRequested ||
      local.stopReason !== null ||
      (existingAux !== null && existingAux.terminalOutcome !== null));

  // B5 / R2-M2: Terminal monotonicity — an already-settled run NEVER regresses back to `running`,
  // nor to `suspended` once an explicit terminal outcome exists (still permits Phase-1 chained pause when null).
  if (local && sameRun && isTerminalPhase(local.phase)) {
    if (view.runStatus === "running") {
      return {
        applied: false,
        rules: ["R1_MONOTONIC_CURSOR_FENCE", "R2_REJECT_STALE_HTTP_SNAPSHOT"],
        actions: ["none"],
        rejectedReason: `Rejected non-terminal run status '${view.runStatus}' over already-settled run '${view.runId}'`,
      };
    }
    if (view.runStatus === "suspended" && hasExplicitTerminalOutcome) {
      return {
        applied: false,
        rules: ["R1_MONOTONIC_CURSOR_FENCE", "R2_REJECT_STALE_HTTP_SNAPSHOT"],
        actions: ["none"],
        rejectedReason: `Rejected stale 'suspended' run status over terminally settled run '${view.runId}'`,
      };
    }
  }

  // B5: Without an explicit cursor, reject stale snapshots older than local entry timestamp.
  if (local && sameRun && explicitCursor === undefined && requestedAtMs <= local.lastUpdatedAtMs) {
    return {
      applied: false,
      rules: ["R1_MONOTONIC_CURSOR_FENCE", "R2_REJECT_STALE_HTTP_SNAPSHOT"],
      actions: ["none"],
      rejectedReason: `Rejected cursorless stale snapshot for '${view.runId}' (requestedAtMs ${requestedAtMs} <= ${local.lastUpdatedAtMs})`,
    };
  }

  // B5 + Rule 2: For live streaming/stopping turns, monotonic server cursor (`explicitCursor > local.lastAppliedCursor`)
  // takes precedence over client/server clock skew; equal or absent cursor falls back to `requestedAtMs`.
  if (local && isLiveNonTerminalPhase(local.phase)) {
    const cursorStrictlyNewer = explicitCursor !== undefined && explicitCursor > local.lastAppliedCursor;
    const sameCursorNewerClock =
      explicitCursor !== undefined &&
      explicitCursor === local.lastAppliedCursor &&
      requestedAtMs >= local.lastUpdatedAtMs;
    const cursorlessNewerClock = explicitCursor === undefined && requestedAtMs > local.lastUpdatedAtMs;

    if (!isTerminalOrSuspended || (!cursorStrictlyNewer && !sameCursorNewerClock && !cursorlessNewerClock)) {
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
  const fiberAlreadyTerminal =
    existingFiberLock !== null &&
    existingFiberLock !== undefined &&
    (existingFiberLock.state === "settled" ||
      existingFiberLock.state === "rejected" ||
      existingFiberLock.state === "stale");

  const effectiveSuspendedFiberId =
    nextPhase === "suspended" && view.suspendedFiberId !== null && !fiberAlreadyTerminal
      ? view.suspendedFiberId
      : null;
  const nextFiberDecisionState =
    effectiveSuspendedFiberId !== null
      ? existingFiberLock?.state ?? local?.fiberDecisionState ?? "pending"
      : local?.fiberDecisionState;

  const nextEntryCursor = Math.max(local?.lastAppliedCursor ?? 0, explicitCursor ?? 0);
  const nextEntry: ThreadLedgerEntry = {
    entryId,
    spaceId: thread.spaceId,
    conversationId: thread.conversationId,
    turnId: view.turnId ?? local?.turnId ?? null,
    runId: view.runId,
    phase: effectiveSuspendedFiberId === null && nextPhase === "suspended" ? "settled" : nextPhase,
    observerConnected,
    stopRequested:
      (local?.stopRequested ?? false) || view.stopReason === "user_stop" || view.runStatus === "stopped",
    replayForbidden: nextReplayForbidden,
    suspendedFiberId: effectiveSuspendedFiberId,
    ...(nextFiberDecisionState !== undefined ? { fiberDecisionState: nextFiberDecisionState } : {}),
    streamText:
      view.replyText !== null && nextPhase === "settled"
        ? view.replyText
        : local?.streamText ?? view.replyText ?? "",
    lastAppliedCursor: nextEntryCursor,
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
    nextEntry.phase === "settled"
      ? resolveHonestTerminalOutcome({
          runStatus: view.runStatus,
          stopReason: view.stopReason,
          effectState: aux.effectState,
          unknownEffectIds: aux.unknownEffectIds,
          replayForbidden: nextReplayForbidden,
        })
      : null;

  if (effectiveSuspendedFiberId !== null) {
    ensurePendingFiberLock(store, {
      fiberId: effectiveSuspendedFiberId,
      spaceId: thread.spaceId,
      conversationId: thread.conversationId,
      entryId,
    });
  }

  if (explicitCursor !== undefined) {
    thread.ledger = {
      ...thread.ledger,
      localAppliedCursor: Math.max(thread.ledger.localAppliedCursor, explicitCursor),
    };
    store.highWaterCursor = Math.max(store.highWaterCursor, thread.ledger.localAppliedCursor);
  }
  dirtyThreads.add(thread.threadId);
  return { applied: true, rules: dedupeRules(rules), actions: dedupeActions(actions) };
}

function ensureRecoverySuspendedEntry(
  store: InternalStoreState,
  thread: InternalThreadState,
  fiberId: string,
  turnId: string | null,
  explicitCursor: MonotonicCursor | undefined,
  requestedAtMs: number,
): boolean {
  const existingLock = store.fiberLocks.get(fiberId);
  if (
    existingLock &&
    (existingLock.state === "settled" || existingLock.state === "rejected" || existingLock.state === "stale")
  ) {
    return false;
  }

  const idx = findEntryIndex(thread.ledger.entries, { fiberId, turnId });
  const existing = idx !== -1 ? thread.ledger.entries[idx]! : null;
  if (existing && (isTerminalPhase(existing.phase) || existing.stopRequested)) {
    return false;
  }

  const entryId = existing?.entryId ?? (turnId ? `entry_${turnId}` : `entry_recovery_${fiberId}`);
  if (!existing || existing.suspendedFiberId !== fiberId) {
    const nextEntry: ThreadLedgerEntry = existing
      ? {
          ...existing,
          phase: "suspended",
          suspendedFiberId: fiberId,
          fiberDecisionState: existingLock?.state ?? existing.fiberDecisionState ?? "pending",
          lastAppliedCursor: Math.max(existing.lastAppliedCursor, explicitCursor ?? 0),
          lastUpdatedAtMs: Math.max(existing.lastUpdatedAtMs, requestedAtMs),
        }
      : {
          entryId,
          spaceId: thread.spaceId,
          conversationId: thread.conversationId,
          turnId,
          runId: null,
          phase: "suspended",
          observerConnected: store.connectionState === "connected",
          stopRequested: false,
          replayForbidden: false,
          suspendedFiberId: fiberId,
          fiberDecisionState: existingLock?.state ?? "pending",
          streamText: "",
          lastAppliedCursor: Math.max(thread.ledger.localAppliedCursor, explicitCursor ?? 0),
          lastUpdatedAtMs: requestedAtMs,
          stopReason: null,
          appliedOutboxItemIds: [],
        };
    upsertEntryInThread(thread, nextEntry, idx);
  }

  ensurePendingFiberLock(store, {
    fiberId,
    spaceId: thread.spaceId,
    conversationId: thread.conversationId,
    entryId,
  });
  return true;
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

  // M4: Inspect existing thread BEFORE creating to avoid leaving phantom empty threads on rejected calls.
  const existingThread = resolveThread(store, { spaceId: response.spaceId, conversationId });
  if (existingThread?.ledger.tombstoned) {
    return {
      applied: false,
      triggeredRules: ["R3_TOMBSTONE_PURGE_ON_410"],
      rejectedReason: `Rejected conversation turns snapshot for tombstoned thread '${existingThread.threadId}'`,
      actions: ["none"],
    };
  }

  const explicitCursor = extractSnapshotCursor(response);
  if (existingThread) {
    const hasActiveStream = existingThread.ledger.entries.some((e) => isLiveNonTerminalPhase(e.phase));
    if (explicitCursor !== undefined && explicitCursor < existingThread.ledger.localAppliedCursor) {
      return {
        applied: false,
        triggeredRules: ["R1_MONOTONIC_CURSOR_FENCE", "R2_REJECT_STALE_HTTP_SNAPSHOT"],
        rejectedReason: `snapshotCursor (${explicitCursor}) < localAppliedCursor (${existingThread.ledger.localAppliedCursor})${hasActiveStream ? " over active streaming turn" : ""}`,
        actions: ["none"],
      };
    }
    if (
      (explicitCursor === undefined || explicitCursor === existingThread.ledger.localAppliedCursor) &&
      requestedAtMs < existingThread.lastSnapshotRequestedAtMs
    ) {
      return {
        applied: false,
        triggeredRules: ["R1_MONOTONIC_CURSOR_FENCE", "R2_REJECT_STALE_HTTP_SNAPSHOT"],
        rejectedReason: `Stale HTTP snapshot requestedAtMs (${requestedAtMs}) < lastSnapshotRequestedAtMs (${existingThread.lastSnapshotRequestedAtMs})`,
        actions: ["none"],
      };
    }
  }

  const { thread, created } = getOrEnsureThread(store, response.spaceId, conversationId);
  const hasActiveStream = thread.ledger.entries.some((e) => isLiveNonTerminalPhase(e.phase));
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
    const runCursor = extractSnapshotCursor(run) ?? explicitCursor;
    const res = applySingleRunViewToThread(store, thread, run, runCursor, requestedAtMs, dirtyThreads);
    allRules.push(...res.rules);
    allActions.push(...res.actions);
    if (res.applied) anyRunApplied = true;
    else if (res.rules.includes("R2_REJECT_STALE_HTTP_SNAPSHOT")) anyRunRejectedForStream = true;
  }

  // M3: Hydrate actionable `suspended` entries for BOTH top-level `response.recovery` and per-turn `turn.recovery`.
  let anyRecoveryAdded = false;
  if (response.recovery) {
    if (ensureRecoverySuspendedEntry(store, thread, response.recovery.suspendedFiberId, null, explicitCursor, requestedAtMs)) {
      anyRecoveryAdded = true;
    }
  }
  for (const turn of response.turns) {
    if (turn.recovery) {
      if (
        ensureRecoverySuspendedEntry(
          store,
          thread,
          turn.recovery.suspendedFiberId,
          turn.id,
          explicitCursor,
          requestedAtMs,
        )
      ) {
        anyRecoveryAdded = true;
      }
    }
  }

  const cursorAdvanced = explicitCursor !== undefined && explicitCursor > thread.ledger.localAppliedCursor;
  if (
    hasActiveStream &&
    !turnsChanged &&
    !anyRunApplied &&
    !anyRecoveryAdded &&
    !cursorAdvanced &&
    (anyRunRejectedForStream || (response.runs?.length ?? 0) === 0)
  ) {
    return {
      applied: false,
      triggeredRules: ["R2_REJECT_STALE_HTTP_SNAPSHOT"],
      rejectedReason: `Conversation turns snapshot rejected to protect active streaming turn`,
      actions: ["none"],
    };
  }

  thread.lastSnapshotRequestedAtMs = Math.max(thread.lastSnapshotRequestedAtMs, requestedAtMs);
  thread.basisStale = false;

  if (explicitCursor !== undefined) {
    thread.ledger = {
      ...thread.ledger,
      localAppliedCursor: Math.max(thread.ledger.localAppliedCursor, explicitCursor),
    };
    store.highWaterCursor = Math.max(store.highWaterCursor, thread.ledger.localAppliedCursor);
  }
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

  // M4: Inspect existing thread BEFORE creating to avoid phantom threads on rejected calls.
  const existingThread = resolveThread(store, { spaceId: view.spaceId, conversationId });
  if (existingThread?.ledger.tombstoned) {
    return {
      applied: false,
      triggeredRules: ["R3_TOMBSTONE_PURGE_ON_410"],
      rejectedReason: `Rejected run status snapshot for tombstoned thread '${existingThread.threadId}'`,
      actions: ["none"],
    };
  }

  const explicitCursor = extractSnapshotCursor(view);
  if (existingThread) {
    const hasActiveStream = existingThread.ledger.entries.some((e) => isLiveNonTerminalPhase(e.phase));
    if (explicitCursor !== undefined && explicitCursor < existingThread.ledger.localAppliedCursor) {
      return {
        applied: false,
        triggeredRules: ["R1_MONOTONIC_CURSOR_FENCE", "R2_REJECT_STALE_HTTP_SNAPSHOT"],
        rejectedReason: `snapshotCursor (${explicitCursor}) < localAppliedCursor (${existingThread.ledger.localAppliedCursor})${hasActiveStream ? " over active streaming turn" : ""}`,
        actions: ["none"],
      };
    }
    if (explicitCursor === undefined && requestedAtMs < existingThread.lastSnapshotRequestedAtMs) {
      return {
        applied: false,
        triggeredRules: ["R1_MONOTONIC_CURSOR_FENCE", "R2_REJECT_STALE_HTTP_SNAPSHOT"],
        rejectedReason: `Stale cursorless run status snapshot (requestedAtMs ${requestedAtMs} < ${existingThread.lastSnapshotRequestedAtMs})`,
        actions: ["none"],
      };
    }
  }

  const { thread, created } = getOrEnsureThread(store, view.spaceId, conversationId);
  const dirtyThreads = new Set<ThreadId>();
  if (created) dirtyThreads.add(thread.threadId);
  const outcome = applySingleRunViewToThread(store, thread, view, explicitCursor, requestedAtMs, dirtyThreads);
  if (dirtyThreads.size > 0 && outcome.applied) {
    thread.lastSnapshotRequestedAtMs = Math.max(thread.lastSnapshotRequestedAtMs, requestedAtMs);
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

  const existingThread = resolveThread(store, { spaceId, conversationId });
  if (existingThread?.ledger.tombstoned) {
    return {
      applied: false,
      triggeredRules: ["R3_TOMBSTONE_PURGE_ON_410"],
      rejectedReason: `Rejected stop response for tombstoned thread '${existingThread.threadId}'`,
      actions: ["none"],
    };
  }

  const { thread, created } = getOrEnsureThread(store, spaceId, conversationId);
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

  const existingThread = resolveThread(store, { spaceId, conversationId });
  if (existingThread?.ledger.tombstoned) {
    return {
      applied: false,
      triggeredRules: ["R3_TOMBSTONE_PURGE_ON_410"],
      rejectedReason: `Rejected resume response for tombstoned thread '${existingThread.threadId}'`,
      actions: ["none"],
    };
  }

  const { thread, created } = getOrEnsureThread(store, spaceId, conversationId);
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
    botId: existingLock?.botId ?? null,
    botCompartmentId: existingLock?.botCompartmentId ?? null,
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

  const responseCursor = extractSnapshotCursor(response);
  const nextCursor = Math.max(thread.ledger.localAppliedCursor, responseCursor ?? 0);
  const idx = findEntryIndex(thread.ledger.entries, {
    entryId,
    fiberId,
    runId: response.continuationRunId ?? response.runId ?? null,
  });
  const existing = idx !== -1 ? thread.ledger.entries[idx]! : null;
  const resolvedEntryId = existing?.entryId ?? entryId;
  const existingAux = existing ? thread.entryMeta.get(existing.entryId) ?? null : null;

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

  // R2-M2: When an entry is already terminally settled (e.g. WS settled ahead of HTTP 202 /resume),
  // NEVER regress `phase` or overwrite `aux.terminalOutcome` on detached `running` or stale-cursor responses.
  const existingHasTerminal =
    existing !== null &&
    isTerminalPhase(existing.phase) &&
    (existing.stopRequested ||
      existing.stopReason !== null ||
      (existingAux !== null && existingAux.terminalOutcome !== null));
  const incomingIsNonTerminalDetached =
    !hasNewPause &&
    response.continuationDetached === true &&
    response.continuationCompleted !== true &&
    (response.continuationStatus === "running" || response.continuationStatus === undefined);
  const incomingCursorStale =
    existing !== null && responseCursor !== undefined && responseCursor < existing.lastAppliedCursor;
  const preserveSettledTerminal = existingHasTerminal && (incomingIsNonTerminalDetached || incomingCursorStale);

  const nextPhase = preserveSettledTerminal
    ? existing!.phase
    : hasNewPause
      ? "suspended"
      : response.continuationDetached && response.continuationCompleted !== true && response.continuationStatus === "running"
        ? "detached_running"
        : "settled";

  const effectiveNewPause = !preserveSettledTerminal && hasNewPause;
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
    suspendedFiberId: effectiveNewPause ? response.suspendedFiberId! : (preserveSettledTerminal ? existing!.suspendedFiberId : null),
    fiberDecisionState: effectiveNewPause
      ? "pending"
      : preserveSettledTerminal
        ? (existing!.fiberDecisionState ?? settledLockState)
        : settledLockState,
    streamText: preserveSettledTerminal
      ? (existing!.streamText || response.replyText || "")
      : (response.replyText ?? existing?.streamText ?? ""),
    lastAppliedCursor: Math.max(existing?.lastAppliedCursor ?? 0, nextCursor),
    lastUpdatedAtMs: Math.max(existing?.lastUpdatedAtMs ?? 0, occurredAtMs),
    stopReason: existing?.stopReason ?? null,
    appliedOutboxItemIds: existing ? [...existing.appliedOutboxItemIds] : [],
  };
  upsertEntryInThread(thread, nextEntry, idx);

  if (effectiveNewPause && response.suspendedFiberId) {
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
  aux.twoLineReceipt = preserveSettledTerminal
    ? (aux.twoLineReceipt ?? response.twoLineReceipt ?? null)
    : (response.twoLineReceipt ?? aux.twoLineReceipt);
  aux.touchedNotes = mergeTouchedNotes(aux.touchedNotes, response.touchedNotes ?? []);
  if (response.effectState === "OutcomeUnknown") aux.effectState = "outcome_unknown";
  else if (response.effectState === "Dispatched") aux.effectState = "dispatched";
  else if (response.status === "compensation_incomplete") aux.effectState = "compensation_incomplete";
  else if (!preserveSettledTerminal) {
    if (response.status === "rolled_back") aux.effectState = "rolled_back";
    else if (response.status === "committed" || response.status === "confirmed") aux.effectState = "confirmed";
  }

  if (!preserveSettledTerminal) {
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
  }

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
