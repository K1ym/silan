import type { ThreadLedgerEntry } from "@silan/contracts";
import { findEntryIndex, isNonNullString } from "./helpers.ts";
import {
  dispatchThreadEventInternal,
  getOrEnsureThread,
  isRunStopped,
  resolveThread,
  upsertEntryInThread,
} from "./store-dispatch.ts";
import {
  commitStoreChanges,
  getOrCreateEntryAuxMeta,
  isSpaceOrCompartmentShredded,
  mergeToolSummaryList,
  type InternalStoreState,
} from "./store-state.ts";
import type { LedgerMutationOutcome, StreamFragmentInput, ThreadId } from "./types.ts";

/**
 * Rules 1, 2, 3, 6, 7: Reconcile live streaming text, thinking, and tool progress fragments
 * with per-run stop latch isolation, terminal settlement protection, and zero phantom threads on rejection.
 */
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

  // M4: Check existing thread first so rejected fragments never leave a phantom empty thread.
  const existingThread = resolveThread(store, { spaceId, conversationId });
  if (existingThread?.ledger.tombstoned) {
    return {
      applied: false,
      triggeredRules: ["R3_TOMBSTONE_PURGE_ON_410"],
      rejectedReason: `Rejected stream fragment for tombstoned thread '${existingThread.threadId}'`,
      actions: ["none"],
    };
  }

  if (existingThread) {
    const preIdx = findEntryIndex(existingThread.ledger.entries, {
      entryId: fragment.entryId,
      runId: fragment.runId ?? null,
      turnId: fragment.turnId ?? null,
    });
    const preMatched = preIdx !== -1 ? existingThread.ledger.entries[preIdx]! : null;
    const distinctNewRun =
      preMatched !== null &&
      isNonNullString(fragment.runId) &&
      preMatched.runId !== null &&
      preMatched.runId !== fragment.runId;
    const preExisting = distinctNewRun ? null : preMatched;

    if (isRunStopped(existingThread, preExisting, fragment.runId, fragment.turnId)) {
      return {
        applied: false,
        triggeredRules: ["R7_DROP_LATE_STREAM_AFTER_STOP"],
        rejectedReason: "Dropped late stream fragment after explicit user stop",
        actions: ["none"],
      };
    }

    // m3: Drop late stream fragments (text, thinking, or tool) for already-settled entries.
    if (preExisting && (preExisting.phase === "settled" || preExisting.phase === "shredded")) {
      return {
        applied: false,
        triggeredRules: ["R1_MONOTONIC_CURSOR_FENCE"],
        rejectedReason: `Dropped late stream fragment after terminal settlement for '${preExisting.entryId}'`,
        actions: ["none"],
      };
    }

    const floorCursor = preExisting ? preExisting.lastAppliedCursor : existingThread.ledger.localAppliedCursor;
    if (fragment.cursor !== undefined && fragment.cursor < floorCursor) {
      return {
        applied: false,
        triggeredRules: ["R1_MONOTONIC_CURSOR_FENCE"],
        rejectedReason: `Stream fragment cursor (${fragment.cursor}) < applied cursor (${floorCursor})`,
        actions: ["none"],
      };
    }

    const checkEntryId =
      preExisting?.entryId ??
      (distinctNewRun && isNonNullString(fragment.runId) ? `entry_${fragment.runId}` : fragment.entryId);
    const existingAux = existingThread.entryMeta.get(checkEntryId);
    if (existingAux && fragment.sequenceNo <= existingAux.streamProgress.lastSequenceNo) {
      return {
        applied: false,
        triggeredRules: ["R1_MONOTONIC_CURSOR_FENCE"],
        rejectedReason: `Out-of-order/duplicate stream sequenceNo (${fragment.sequenceNo} <= ${existingAux.streamProgress.lastSequenceNo})`,
        actions: ["none"],
      };
    }
  }

  const { thread, created } = getOrEnsureThread(store, spaceId, conversationId);
  const idx = findEntryIndex(thread.ledger.entries, {
    entryId: fragment.entryId,
    runId: fragment.runId ?? null,
    turnId: fragment.turnId ?? null,
  });
  const matched = idx !== -1 ? thread.ledger.entries[idx]! : null;
  const distinctNewRun =
    matched !== null && isNonNullString(fragment.runId) && matched.runId !== null && matched.runId !== fragment.runId;
  const existing = distinctNewRun ? null : matched;
  const targetEntryId =
    existing?.entryId ??
    (distinctNewRun && isNonNullString(fragment.runId) ? `entry_${fragment.runId}` : fragment.entryId);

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
        phase: existing.phase === "idle" || existing.phase === "detached_running" ? "streaming" : existing.phase,
        observerConnected: true,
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
        observerConnected: true,
        stopRequested: false,
        replayForbidden: false,
        suspendedFiberId: null,
        streamText: "",
        lastAppliedCursor: nextCursor,
        lastUpdatedAtMs: fragment.receivedAtMs,
        stopReason: null,
        appliedOutboxItemIds: [],
      };
  upsertEntryInThread(thread, nextEntry, distinctNewRun ? -1 : idx);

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
