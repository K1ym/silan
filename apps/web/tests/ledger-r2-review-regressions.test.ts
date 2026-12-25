import assert from "node:assert/strict";
import test from "node:test";
import type { DetachedRunStatusView } from "@silan/contracts";
import {
  createInitialThreadLedgerSnapshot,
  createThreadStateLedger,
  makeThreadId,
  reconcileThreadLedger,
} from "../src/state/index.ts";

const T0 = 1_760_000_000_000;

function makeRunStatusView(overrides: Partial<DetachedRunStatusView>): DetachedRunStatusView {
  return {
    runId: "run_r2_01",
    attemptId: "att_r2_01",
    attemptCount: 1,
    spaceId: "sp_r2",
    conversationId: "conv_r2",
    turnId: "turn_r2_01",
    clientRequestId: "req_r2_01",
    attemptStatus: "completed",
    runStatus: "completed",
    stopReason: null,
    suspendedFiberId: null,
    replayForbidden: false,
    startedAtMs: T0,
    endedAtMs: T0 + 1_000,
    knownCostUsd: 0.01,
    costState: "reported",
    dispatchedEffectIds: [],
    unknownEffectIds: [],
    batches: [],
    notes: [],
    tools: [],
    hasCommittedTurn: true,
    replyText: "Final reply.",
    turn: null,
    ...overrides,
  };
}

// ============================================================================
// R2-M1: Bot-only 410 omitting optional `shreddedSpaceId` (`undefined`)
//        MUST NOT tombstone the enclosing personal space
// ============================================================================

test("R2-M1: Bot-only 410 omitting shreddedSpaceId (undefined) spares personal space across reducer, dispatch, and reconcileShredded410", () => {
  // 1. Pure reducer (`reconcileThreadLedger`) with `shreddedSpaceId` omitted
  const initial = createInitialThreadLedgerSnapshot("sp_personal_r2", "conv_personal_r2", 10);
  const pureRes = reconcileThreadLedger(initial, {
    kind: "shredded_410",
    error: {
      code: "compartment_shredded",
      error: "CompartmentShredded: bot 'bot_undef_01' was crypto-shredded",
      compartmentId: "cmp_bot_undef_01",
      shreddedBotId: "bot_undef_01",
      snapshotCursor: 15,
    },
    occurredAtMs: T0 + 150,
  });
  assert.equal(pureRes.applied, true);
  assert.equal(pureRes.nextState.tombstoned, false, "Pure reducer MUST NOT tombstone personal space on omitted shreddedSpaceId");
  assert.equal(pureRes.nextState.shreddedSpaceIds.includes("sp_personal_r2"), false);
  assert.equal(pureRes.nextState.shreddedCompartmentIds.includes("cmp_bot_undef_01"), true);

  // 2. Store `dispatch()` path with `shreddedSpaceId` omitted
  const ledger = createThreadStateLedger();
  const tid = makeThreadId("sp_personal_r2", "conv_personal_r2");
  ledger.registerThread("sp_personal_r2", "conv_personal_r2", {
    compartmentId: "cmp_personal_r2",
    initialCursor: 10,
  });
  ledger.applyStreamFragment("sp_personal_r2", "conv_personal_r2", {
    kind: "text",
    entryId: "entry_human_note",
    runId: "run_human_r2",
    cursor: 12,
    sequenceNo: 1,
    delta: "Personal space notes stay intact",
    receivedAtMs: T0 + 100,
  });
  ledger.applyWsHubFrame({
    type: "event",
    event: {
      cursor: 14,
      type: "s2.fiber_suspended",
      spaceId: "sp_personal_r2",
      entityId: "fiber_bot_undef_01",
      authorityEpoch: 1,
      timestampMs: T0 + 200,
      payload: {
        conversationId: "conv_personal_r2",
        fiberId: "fiber_bot_undef_01",
        botId: "bot_undef_01",
        botCompartmentId: "cmp_bot_undef_01",
      },
    },
  });
  assert.ok(ledger.getFiberLock("fiber_bot_undef_01"));

  const dispatchRes = ledger.dispatch(tid, {
    kind: "shredded_410",
    error: {
      code: "compartment_shredded",
      error: "CompartmentShredded: bot 'bot_undef_01' was crypto-shredded",
      compartmentId: "cmp_bot_undef_01",
      shreddedBotId: "bot_undef_01",
      snapshotCursor: 16,
    },
    occurredAtMs: T0 + 250,
  });
  assert.equal(dispatchRes.nextState.tombstoned, false);
  assert.equal(ledger.getThreadSnapshot(tid)!.tombstoned, false);
  assert.equal(ledger.getFiberLock("fiber_bot_undef_01"), null, "Bot fiber lock must be purged");
  assert.equal(
    ledger.getThreadSnapshot(tid)!.entries.some((e) => e.entry.entryId === "entry_human_note"),
    true,
    "Personal space entry MUST survive bot-only 410",
  );
  assert.equal(ledger.getSnapshot().shreddedBotIds.includes("bot_undef_01"), true);
  assert.equal(ledger.getSnapshot().shreddedSpaceIds.includes("sp_personal_r2"), false);

  // 3. Top-level `reconcileShredded410()` with `shreddedSpaceId` omitted AND caller `context.spaceId` passed
  ledger.applyWsHubFrame({
    type: "event",
    event: {
      cursor: 18,
      type: "s2.fiber_suspended",
      spaceId: "sp_personal_r2",
      entityId: "fiber_bot_undef_02",
      authorityEpoch: 1,
      timestampMs: T0 + 300,
      payload: {
        conversationId: "conv_personal_r2",
        fiberId: "fiber_bot_undef_02",
        botId: "bot_undef_02",
        botCompartmentId: "cmp_bot_undef_02",
      },
    },
  });
  const topRes = ledger.reconcileShredded410(
    {
      code: "compartment_shredded",
      error: "CompartmentShredded: bot 'bot_undef_02' was crypto-shredded",
      compartmentId: "cmp_bot_undef_02",
      shreddedBotId: "bot_undef_02",
      snapshotCursor: 20,
    },
    { spaceId: "sp_personal_r2" },
  );
  assert.equal(topRes.applied, true);
  assert.equal(ledger.getThreadSnapshot(tid)!.tombstoned, false, "context.spaceId MUST NOT tombstone personal space on bot-only 410");
  assert.equal(ledger.getFiberLock("fiber_bot_undef_02"), null);
  assert.equal(ledger.getSnapshot().shreddedBotIds.includes("bot_undef_02"), true);
  assert.equal(ledger.getSnapshot().shreddedSpaceIds.includes("sp_personal_r2"), false);

  // Subsequent WS event for shredded bot is blocked while personal space stays usable
  const blockedBotWs = ledger.applyWsHubFrame({
    type: "event",
    event: {
      cursor: 22,
      type: "s2.fiber_suspended",
      spaceId: "sp_personal_r2",
      entityId: "fiber_bot_undef_02_late",
      authorityEpoch: 1,
      timestampMs: T0 + 400,
      payload: {
        conversationId: "conv_personal_r2",
        fiberId: "fiber_bot_undef_02_late",
        botId: "bot_undef_02",
        botCompartmentId: "cmp_bot_undef_02",
      },
    },
  });
  assert.equal(blockedBotWs.applied, false);
  assert.equal(blockedBotWs.triggeredRules.includes("R3_TOMBSTONE_PURGE_ON_410"), true);
});

// ============================================================================
// R2-M2: HTTP reconcilers (`reconcileRunStatus` & `reconcileResumeResponse`)
//        protect already-settled runs from regressing to `suspended`/`detached_running`
// ============================================================================

test("R2-M2: reconcileRunStatus rejects stale suspended over settled terminal runs while still allowing Phase-1 chained pause", () => {
  const ledger = createThreadStateLedger();
  const tid = makeThreadId("sp_r2", "conv_r2");
  ledger.registerThread("sp_r2", "conv_r2", { initialCursor: 10 });

  // 1. Settle run_done_01 as `completed`
  const settled = ledger.reconcileRunStatus(
    makeRunStatusView({
      runId: "run_done_01",
      turnId: "turn_done_01",
      runStatus: "completed",
      attemptStatus: "completed",
      snapshotCursor: 20,
    }),
    T0 + 1_000,
  );
  assert.equal(settled.applied, true);
  assert.equal(ledger.getThreadSnapshot(tid)!.entries[0]!.terminalOutcome, "completed");

  // Late `reconcileRunStatus(suspended)` for the same settled run MUST be rejected without creating a zombie fiber lock
  const zombieSuspended = ledger.reconcileRunStatus(
    makeRunStatusView({
      runId: "run_done_01",
      turnId: "turn_done_01",
      runStatus: "suspended",
      attemptStatus: "completed",
      suspendedFiberId: "fiber_zombie_01",
      snapshotCursor: 25,
    }),
    T0 + 2_000,
  );
  assert.equal(zombieSuspended.applied, false);
  assert.equal(zombieSuspended.triggeredRules.includes("R2_REJECT_STALE_HTTP_SNAPSHOT"), true);
  assert.equal(ledger.getThreadSnapshot(tid)!.entries[0]!.entry.phase, "settled");
  assert.equal(ledger.getThreadSnapshot(tid)!.entries[0]!.terminalOutcome, "completed");
  assert.equal(ledger.getFiberLock("fiber_zombie_01"), null, "Zombie approval lock MUST NOT be created");

  // 2. Also verify a `stopped` settled run rejects late `suspended` (never regresses `settled -> stopping`)
  ledger.reconcileStopResponse(
    "sp_r2",
    "conv_r2",
    {
      ok: true,
      spaceId: "sp_r2",
      runId: "run_stopped_02",
      state: "aborted",
      stopRequested: true,
      alreadyTerminal: true,
      attemptStatus: "aborted",
      stopReason: "user_stop",
      snapshotCursor: 30,
    },
    T0 + 3_000,
  );
  const zombieOverStopped = ledger.reconcileRunStatus(
    makeRunStatusView({
      runId: "run_stopped_02",
      turnId: "turn_stopped_02",
      runStatus: "suspended",
      attemptStatus: "completed",
      suspendedFiberId: "fiber_zombie_02",
      snapshotCursor: 35,
    }),
    T0 + 4_000,
  );
  assert.equal(zombieOverStopped.applied, false);
  const stoppedEntry = ledger.getThreadSnapshot(tid)!.entries.find((e) => e.entry.runId === "run_stopped_02")!;
  assert.equal(stoppedEntry.entry.phase, "settled");
  assert.equal(stoppedEntry.terminalOutcome, "stopped");
  assert.equal(ledger.getFiberLock("fiber_zombie_02"), null);

  // 3. Positive check: Phase-1 MCP dispatch completed (`phase: "settled"`, `terminalOutcome === null`)
  //    followed by legitimate chained `suspended` pause MUST STILL be accepted!
  ledger.applyWsHubFrame({
    type: "event",
    event: {
      cursor: 40,
      type: "s2.fiber_suspended",
      spaceId: "sp_r2",
      entityId: "fiber_phase1_01",
      authorityEpoch: 1,
      timestampMs: T0 + 5_000,
      payload: {
        conversationId: "conv_r2",
        runId: "run_chain_03",
        turnId: "turn_chain_03",
        fiberId: "fiber_phase1_01",
      },
    },
  });
  ledger.applyWsHubFrame({
    type: "event",
    event: {
      cursor: 41,
      type: "s2.fiber_resumed",
      spaceId: "sp_r2",
      entityId: "fiber_phase1_01",
      authorityEpoch: 1,
      timestampMs: T0 + 5_100,
      payload: {
        conversationId: "conv_r2",
        runId: "run_chain_03",
        turnId: "turn_chain_03",
        fiberId: "fiber_phase1_01",
        approved: true,
        effectState: "Confirmed",
      },
    },
  });
  const phase1View = ledger.getThreadSnapshot(tid)!.entries.find((e) => e.entry.runId === "run_chain_03")!;
  assert.equal(phase1View.entry.phase, "settled");
  assert.equal(phase1View.terminalOutcome, null);

  const chainedPause = ledger.reconcileRunStatus(
    makeRunStatusView({
      runId: "run_chain_03",
      turnId: "turn_chain_03",
      runStatus: "suspended",
      attemptStatus: "completed",
      suspendedFiberId: "fiber_phase2_chained",
      snapshotCursor: 45,
    }),
    T0 + 5_200,
  );
  assert.equal(chainedPause.applied, true);
  const chainedView = ledger.getThreadSnapshot(tid)!.entries.find((e) => e.entry.runId === "run_chain_03")!;
  assert.equal(chainedView.entry.phase, "suspended");
  assert.equal(chainedView.entry.suspendedFiberId, "fiber_phase2_chained");
  assert.equal(ledger.getFiberLock("fiber_phase2_chained")?.state, "pending");
});

test("R2-M2: reconcileResumeResponse preserves WS-settled terminal outcome against delayed HTTP 202 detached running & stale-cursor pauses", () => {
  const ledger = createThreadStateLedger();
  const tid = makeThreadId("sp_r2", "conv_resume_race");
  ledger.registerThread("sp_r2", "conv_resume_race", { initialCursor: 100 });

  // 1. Fiber suspends on run_resume_01
  ledger.applyWsHubFrame({
    type: "event",
    event: {
      cursor: 105,
      type: "s2.fiber_suspended",
      spaceId: "sp_r2",
      entityId: "fiber_res_01",
      authorityEpoch: 1,
      timestampMs: T0 + 100,
      payload: {
        conversationId: "conv_resume_race",
        runId: "run_resume_01",
        turnId: "turn_resume_01",
        fiberId: "fiber_res_01",
      },
    },
  });
  const entryId = ledger.getThreadSnapshot(tid)!.entries[0]!.entry.entryId;
  ledger.beginFiberDecision({
    spaceId: "sp_r2",
    conversationId: "conv_resume_race",
    entryId,
    fiberId: "fiber_res_01",
    approved: true,
    occurredAtMs: T0 + 200,
  });

  // 2. Fast WS `s2.run_settled` settles `run_resume_01` as `completed` at cursor 120 BEFORE HTTP 202 returns
  ledger.applyWsHubFrame({
    type: "event",
    event: {
      cursor: 120,
      type: "s2.run_settled",
      spaceId: "sp_r2",
      entityId: "run_resume_01",
      authorityEpoch: 1,
      timestampMs: T0 + 500,
      payload: {
        conversationId: "conv_resume_race",
        runId: "run_resume_01",
        turnId: "turn_resume_01",
        runStatus: "completed",
      },
    },
  });
  assert.equal(ledger.getThreadSnapshot(tid)!.entries[0]!.entry.phase, "settled");
  assert.equal(ledger.getThreadSnapshot(tid)!.entries[0]!.terminalOutcome, "completed");

  // 3. Delayed HTTP 202 `POST /resume` arrives with `continuationDetached: true, continuationStatus: "running"` at cursor 115
  const http202 = ledger.reconcileResumeResponse(
    "sp_r2",
    "conv_resume_race",
    entryId,
    "fiber_res_01",
    {
      status: "confirmed",
      fiberId: "fiber_res_01",
      runId: "run_resume_01",
      continuationRunId: "run_resume_01",
      continuationDetached: true,
      continuationCompleted: false,
      continuationStatus: "running",
      approvalNoteApplied: true,
      twoLineReceipt: {
        actionLine: "Confirmed draft update.",
        remainingLine: "Continuation running.",
      },
      replayForbidden: true,
      snapshotCursor: 115,
    },
    T0 + 600,
  );
  assert.equal(http202.applied, true);
  assert.equal(ledger.getFiberLock("fiber_res_01")?.state, "settled");

  const after202 = ledger.getThreadSnapshot(tid)!.entries[0]!;
  assert.equal(after202.entry.phase, "settled", "HTTP 202 detached running MUST NOT regress settled phase");
  assert.equal(after202.terminalOutcome, "completed", "HTTP 202 MUST NOT overwrite terminalOutcome");
  assert.equal(after202.runStatus, "completed", "HTTP 202 MUST NOT downgrade runStatus to running");
  assert.equal(after202.approvalNoteApplied, true, "approvalNoteApplied merges monotonically");
  assert.equal(after202.twoLineReceipt?.actionLine, "Confirmed draft update.", "twoLineReceipt merges when absent");
  assert.equal(after202.entry.replayForbidden, true, "replayForbidden merges monotonically");
  assert.equal(after202.canReplay, false);

  // 4. Stale-cursor HTTP resume response carrying an old `suspendedFiberId` MUST NOT resurrect `suspended`
  const stalePause = ledger.reconcileResumeResponse(
    "sp_r2",
    "conv_resume_race",
    entryId,
    "fiber_res_01",
    {
      status: "confirmed",
      fiberId: "fiber_res_01",
      runId: "run_resume_01",
      suspendedFiberId: "fiber_stale_pause_99",
      snapshotCursor: 110,
    },
    T0 + 700,
  );
  assert.equal(stalePause.actions.includes("surface_immediate_approval"), false);
  assert.equal(ledger.getFiberLock("fiber_stale_pause_99"), null);
  assert.equal(ledger.getThreadSnapshot(tid)!.entries[0]!.entry.phase, "settled");
  assert.equal(ledger.getThreadSnapshot(tid)!.entries[0]!.terminalOutcome, "completed");
});

// ============================================================================
// R2-m1: Stopping run drops late `s2.run_updated({ runStatus: "suspended" })`
// ============================================================================

test("R2-m1: Explicitly stopping run drops late s2.run_updated(suspended) with zero subscriber notifications", () => {
  const ledger = createThreadStateLedger();
  const tid = makeThreadId("sp_r2", "conv_stop_m1");
  ledger.registerThread("sp_r2", "conv_stop_m1", { initialCursor: 10 });
  ledger.applyWsHubFrame({
    type: "event",
    event: {
      cursor: 12,
      type: "s2.run_started",
      spaceId: "sp_r2",
      entityId: "run_stop_m1",
      authorityEpoch: 1,
      timestampMs: T0 + 100,
      payload: { conversationId: "conv_stop_m1", runId: "run_stop_m1" },
    },
  });
  const entryId = ledger.getThreadSnapshot(tid)!.entries[0]!.entry.entryId;
  ledger.dispatch(tid, {
    kind: "explicit_stop",
    entryId,
    runId: "run_stop_m1",
    cursor: 14,
    occurredAtMs: T0 + 200,
  });
  assert.equal(ledger.getThreadSnapshot(tid)!.entries[0]!.entry.phase, "stopping");

  let notified = 0;
  const unsub = ledger.subscribeThread(tid, () => {
    notified += 1;
  });

  const lateSuspendedUpdate = ledger.applyWsHubFrame({
    type: "event",
    event: {
      cursor: 15,
      type: "s2.run_updated",
      spaceId: "sp_r2",
      entityId: "run_stop_m1",
      authorityEpoch: 1,
      timestampMs: T0 + 250,
      payload: {
        conversationId: "conv_stop_m1",
        runId: "run_stop_m1",
        runStatus: "suspended",
        suspendedFiberId: "fiber_late_after_stop",
      },
    },
  });
  unsub();

  assert.equal(lateSuspendedUpdate.applied, false);
  assert.equal(lateSuspendedUpdate.triggeredRules.includes("R7_DROP_LATE_STREAM_AFTER_STOP"), true);
  assert.equal(notified, 0, "Dropped late s2.run_updated(suspended) MUST NOT notify subscribers");
  assert.equal(ledger.getThreadSnapshot(tid)!.entries[0]!.entry.phase, "stopping");
  assert.equal(ledger.getThreadSnapshot(tid)!.entries[0]!.entry.suspendedFiberId, null);
  assert.equal(ledger.getFiberLock("fiber_late_after_stop"), null);
});

// ============================================================================
// R2-m2: `registerThread` attaching non-shredded `compartmentId` invalidates
//        cachedSnapshot and notifies subscribers cleanly
// ============================================================================

test("R2-m2: registerThread attaching non-shredded compartmentId refreshes cachedSnapshot and notifies once", () => {
  const ledger = createThreadStateLedger();
  const tid = makeThreadId("sp_r2_comp", "conv_r2_comp");

  const snapBefore = ledger.registerThread("sp_r2_comp", "conv_r2_comp", { initialCursor: 5 });
  assert.equal(snapBefore.compartmentId, null);
  assert.equal(ledger.getThreadSnapshot(tid), snapBefore);

  let rootNotified = 0;
  let threadNotified = 0;
  let convNotified = 0;
  const unsubRoot = ledger.subscribe(() => {
    rootNotified += 1;
  });
  const unsubThread = ledger.subscribeThread(tid, () => {
    threadNotified += 1;
  });
  const unsubConv = ledger.subscribeThread("conv_r2_comp", () => {
    convNotified += 1;
  });

  const snapAfter = ledger.registerThread("sp_r2_comp", "conv_r2_comp", { compartmentId: "cmp_live_r2" });
  assert.notEqual(snapAfter, snapBefore, "cachedSnapshot MUST be invalidated when compartmentId attaches");
  assert.equal(snapAfter.compartmentId, "cmp_live_r2");
  assert.equal(ledger.getThreadSnapshot(tid)!.compartmentId, "cmp_live_r2");
  assert.equal(ledger.getSnapshot().threads[tid]!.compartmentId, "cmp_live_r2");
  assert.equal(rootNotified, 1);
  assert.equal(threadNotified, 1);
  assert.equal(convNotified, 1);

  // Idempotent re-registration with same compartmentId MUST NOT notify or allocate a new snapshot
  const snapIdempotent = ledger.registerThread("sp_r2_comp", "conv_r2_comp", { compartmentId: "cmp_live_r2" });
  assert.equal(snapIdempotent, snapAfter);
  assert.equal(rootNotified, 1);
  assert.equal(threadNotified, 1);
  assert.equal(convNotified, 1);

  unsubRoot();
  unsubThread();
  unsubConv();
});
