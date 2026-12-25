import {
  ApprovalConfirmationCardMetaSchema,
  OutboxDeliveryBatchSchema,
  OutboxDeliveryCursorSchema,
  type ApprovalConfirmationCardMeta,
  type OutboxDeliveryBatch,
  type OutboxDeliveryCursor,
  type ThreadLedgerEffectAction,
  type ThreadLedgerEntry,
  type ThreadLedgerRuleId,
} from "@silan/contracts";
import {
  dedupeActions,
  dedupeAppend,
  dedupeRules,
  findEntryIndex,
  hasHardReplayLockSignal,
  mapPublicRunStatusToPhase,
  resolveHonestTerminalOutcome,
} from "./helpers.ts";
import { getOrEnsureThread, resolveThread, upsertEntryInThread } from "./store-dispatch.ts";
import {
  commitStoreChanges,
  ensurePendingFiberLock,
  getOrCreateEntryAuxMeta,
  isSpaceOrCompartmentShredded,
  mergeTouchedNotes,
  type InternalStoreState,
} from "./store-state.ts";
import type { LedgerMutationOutcome, OutboxReceiptRecord, ThreadId } from "./types.ts";

/**
 * Rule 8: Idempotent off-page Outbox batch merging with 0ms `immediate_approval` bypass,
 * `TwoLineReceipt`/`PyramidSummary` preservation, silent `suppressed_no_new_finding` watermark advancement,
 * and protection against resurrecting already-terminal (`settled`/`rejected`/`stale`) approval fibers.
 */
export function applyOutboxBatchToStore(
  store: InternalStoreState,
  rawBatch: OutboxDeliveryBatch,
): LedgerMutationOutcome {
  const batch = OutboxDeliveryBatchSchema.parse(rawBatch);
  if (isSpaceOrCompartmentShredded(store, batch.spaceId)) {
    return {
      applied: false,
      triggeredRules: ["R3_TOMBSTONE_PURGE_ON_410"],
      rejectedReason: `Rejected outbox batch '${batch.batchId}' for shredded space '${batch.spaceId}'`,
      actions: ["none"],
    };
  }

  // M4: Inspect existing thread BEFORE creating to avoid phantom threads on rejected duplicate/shredded batches.
  const existingThread = resolveThread(store, { spaceId: batch.spaceId, conversationId: batch.conversationId });
  if (existingThread?.ledger.tombstoned) {
    return {
      applied: false,
      triggeredRules: ["R3_TOMBSTONE_PURGE_ON_410"],
      rejectedReason: `Rejected outbox batch '${batch.batchId}' for tombstoned thread '${existingThread.threadId}'`,
      actions: ["none"],
    };
  }

  if (existingThread) {
    const preUnseen = batch.items.filter((item) => !existingThread.seenOutboxItemIds.has(item.itemId));
    const preCursorAdvances = batch.deliveredThroughCursor > existingThread.ledger.deliveredOutboxThroughCursor;
    const preCursorRegresses = batch.deliveredThroughCursor < existingThread.ledger.deliveredOutboxThroughCursor;
    if ((existingThread.seenOutboxBatchIds.has(batch.batchId) || preUnseen.length === 0) && !preCursorAdvances) {
      return {
        applied: false,
        triggeredRules: preCursorRegresses
          ? ["R1_MONOTONIC_CURSOR_FENCE", "R8_IDEMPOTENT_OUTBOX_MERGE"]
          : ["R8_IDEMPOTENT_OUTBOX_MERGE"],
        rejectedReason: `Duplicate outbox batch '${batch.batchId}' already merged`,
        actions: ["none"],
      };
    }
  }

  const { thread, created } = getOrEnsureThread(store, batch.spaceId, batch.conversationId);
  const unseenItems = batch.items.filter((item) => !thread.seenOutboxItemIds.has(item.itemId));

  const dirtyThreads = new Set<ThreadId>();
  if (created) dirtyThreads.add(thread.threadId);
  const rules: ThreadLedgerRuleId[] = ["R8_IDEMPOTENT_OUTBOX_MERGE"];
  const actions: ThreadLedgerEffectAction[] = [];

  const nextDelivered = Math.max(thread.ledger.deliveredOutboxThroughCursor, batch.deliveredThroughCursor);
  const nextCursor = Math.max(thread.ledger.localAppliedCursor, nextDelivered, batch.snapshotCursor ?? 0);

  if (batch.disposition === "suppressed_no_new_finding") {
    thread.seenOutboxBatchIds.add(batch.batchId);
    thread.ledger = {
      ...thread.ledger,
      localAppliedCursor: nextCursor,
      deliveredOutboxThroughCursor: nextDelivered,
    };
    store.highWaterCursor = Math.max(store.highWaterCursor, nextCursor);
    dirtyThreads.add(thread.threadId);
    commitStoreChanges(store, dirtyThreads);
    return { applied: true, triggeredRules: ["R8_IDEMPOTENT_OUTBOX_MERGE"], actions: ["none"] };
  }

  const newReceipts: OutboxReceiptRecord[] = [];
  let surfacedImmediateApproval = false;

  for (const item of unseenItems) {
    thread.seenOutboxItemIds.add(item.itemId);
    if (item.disposition === "suppressed_no_new_finding") continue;

    // M5: Never resurrect an already-terminal fiber (`settled`/`rejected`/`stale`) back to `suspended`.
    const existingLock = item.suspendedFiberId !== null ? store.fiberLocks.get(item.suspendedFiberId) : null;
    const fiberAlreadyTerminal =
      existingLock !== null &&
      existingLock !== undefined &&
      (existingLock.state === "settled" ||
        existingLock.state === "rejected" ||
        existingLock.state === "stale");

    if (item.disposition === "immediate_approval" && !fiberAlreadyTerminal) {
      surfacedImmediateApproval = true;
    }

    const lockReplay = hasHardReplayLockSignal({
      runStatus: item.runStatus,
      replayForbidden: item.replayForbidden,
    });
    if (lockReplay) {
      rules.push("R9_NO_BLIND_REPLAY_ON_INTERRUPTED");
      actions.push("disable_replay_control");
    }

    newReceipts.push({
      itemId: item.itemId,
      batchId: batch.batchId,
      runId: item.runId,
      turnId: item.turnId ?? null,
      runStatus: item.runStatus,
      disposition: item.disposition,
      eventCursor: item.eventCursor,
      enqueuedAtMs: item.enqueuedAtMs,
      deliveredAtMs: item.deliveredAtMs,
      suspendedFiberId: fiberAlreadyTerminal ? null : item.suspendedFiberId,
      replayForbidden: lockReplay,
      twoLineReceipt: item.twoLineReceipt ?? null,
      pyramidSummary: item.pyramidSummary ?? null,
      touchedNotes: [...item.touchedNotes],
    });

    const idx = findEntryIndex(thread.ledger.entries, {
      runId: item.runId,
      turnId: item.turnId ?? null,
      fiberId: item.suspendedFiberId,
    });
    const existing = idx !== -1 ? thread.ledger.entries[idx]! : null;
    const entryId = existing?.entryId ?? (item.turnId ? `entry_${item.turnId}` : `entry_${item.runId}`);

    const existingTerminal = existing !== null && (existing.phase === "settled" || existing.phase === "shredded");
    const wantsSuspended =
      item.suspendedFiberId !== null && item.runStatus === "suspended" && !fiberAlreadyTerminal && !existingTerminal;
    const mappedPhase = wantsSuspended
      ? "suspended"
      : fiberAlreadyTerminal || existingTerminal
        ? (existing?.phase ?? "settled")
        : mapPublicRunStatusToPhase(item.runStatus, existing?.observerConnected ?? true) ?? "settled";

    const updatedEntry: ThreadLedgerEntry = {
      entryId,
      spaceId: thread.spaceId,
      conversationId: thread.conversationId,
      turnId: item.turnId ?? existing?.turnId ?? null,
      runId: item.runId,
      phase: mappedPhase,
      observerConnected: existing?.observerConnected ?? store.connectionState === "connected",
      stopRequested: existing?.stopRequested ?? false,
      replayForbidden: (existing?.replayForbidden ?? false) || lockReplay,
      suspendedFiberId: wantsSuspended ? item.suspendedFiberId : existing?.suspendedFiberId ?? null,
      ...(wantsSuspended && item.suspendedFiberId
        ? { fiberDecisionState: existingLock?.state ?? existing?.fiberDecisionState ?? "pending" }
        : existing?.fiberDecisionState !== undefined
          ? { fiberDecisionState: existing.fiberDecisionState }
          : {}),
      streamText: existing?.streamText ?? "",
      lastAppliedCursor: Math.max(existing?.lastAppliedCursor ?? 0, item.eventCursor, nextCursor),
      lastUpdatedAtMs: Math.max(existing?.lastUpdatedAtMs ?? 0, item.deliveredAtMs ?? batch.lastBatchDeliveredAtMs),
      stopReason: existing?.stopReason ?? null,
      appliedOutboxItemIds: dedupeAppend(existing?.appliedOutboxItemIds ?? [], [item.itemId]),
    };
    upsertEntryInThread(thread, updatedEntry, idx);

    const aux = getOrCreateEntryAuxMeta(thread, entryId);
    const preserveTerminalMeta =
      (fiberAlreadyTerminal && item.runStatus === "suspended") ||
      (existingTerminal && (item.runStatus === "running" || item.runStatus === "suspended"));
    aux.runStatus = preserveTerminalMeta ? aux.runStatus : item.runStatus;
    aux.twoLineReceipt = item.twoLineReceipt ?? aux.twoLineReceipt;
    aux.pyramidSummary = item.pyramidSummary ?? aux.pyramidSummary;
    aux.touchedNotes = mergeTouchedNotes(aux.touchedNotes, item.touchedNotes);
    if (!preserveTerminalMeta || aux.terminalOutcome === null) {
      aux.terminalOutcome =
        mappedPhase === "settled"
          ? resolveHonestTerminalOutcome({
              runStatus: aux.runStatus ?? item.runStatus,
              replayForbidden: updatedEntry.replayForbidden,
            }) ?? aux.terminalOutcome
          : null;
    }

    if (wantsSuspended && item.suspendedFiberId !== null) {
      let cardMeta: ApprovalConfirmationCardMeta | null = null;
      const ps = item.twoLineReceipt?.pendingSuspension;
      if (ps && ps.fiberId === item.suspendedFiberId && ps.approvalHorizon) {
        const parsedCard = ApprovalConfirmationCardMetaSchema.safeParse({
          fiberId: ps.fiberId,
          kind: ps.kind,
          summary: ps.summary,
          approvalHorizon: ps.approvalHorizon,
          batchId: ps.batchId ?? null,
        });
        if (parsedCard.success) cardMeta = parsedCard.data;
      }
      ensurePendingFiberLock(store, {
        fiberId: item.suspendedFiberId,
        spaceId: thread.spaceId,
        conversationId: thread.conversationId,
        entryId,
        cardMeta,
      });
    }
  }

  thread.seenOutboxBatchIds.add(batch.batchId);
  if (newReceipts.length > 0) {
    thread.outboxReceipts = [...thread.outboxReceipts, ...newReceipts];
  }
  thread.ledger = {
    ...thread.ledger,
    localAppliedCursor: nextCursor,
    deliveredOutboxThroughCursor: nextDelivered,
  };
  store.highWaterCursor = Math.max(store.highWaterCursor, nextCursor);
  if (surfacedImmediateApproval) actions.push("surface_immediate_approval");

  dirtyThreads.add(thread.threadId);
  commitStoreChanges(store, dirtyThreads);

  return {
    applied: true,
    triggeredRules: dedupeRules(rules),
    actions: dedupeActions(actions),
  };
}

export function applyOutboxCursorToStore(
  store: InternalStoreState,
  rawCursor: OutboxDeliveryCursor,
): LedgerMutationOutcome {
  const cursorObj = OutboxDeliveryCursorSchema.parse(rawCursor);
  return applyOutboxBatchToStore(store, {
    batchId: `outbox_cursor_${cursorObj.deliveredThroughCursor}_${cursorObj.disposition}`,
    spaceId: cursorObj.spaceId,
    conversationId: cursorObj.conversationId,
    deliveredThroughCursor: cursorObj.deliveredThroughCursor,
    lastBatchDeliveredAtMs: cursorObj.lastBatchDeliveredAtMs ?? 0,
    coalesceWindowMs: cursorObj.coalesceWindowMs,
    disposition: cursorObj.disposition,
    items: cursorObj.items,
  });
}
