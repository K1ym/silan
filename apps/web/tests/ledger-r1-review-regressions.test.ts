import assert from "node:assert/strict";
import test from "node:test";
import {
  G1_C1_RECONCILE_FIXTURES,
  G1_C2_DETACHED_OUTBOX_FIXTURES,
  G1_C3_WORKSPACE_GRANTS_FIXTURES,
  G1_FIXTURE_T0,
} from "@silan/contracts/fixtures";
import {
  createInitialThreadLedgerSnapshot,
  createThreadStateLedger,
  makeThreadId,
  reconcileThreadLedger,
} from "../src/state/index.ts";

const T0 = G1_FIXTURE_T0;

test("B1: releaseFiberDecision unlocks in_flight lock on transient 5xx/timeout and idempotently rejects terminal states", () => {
  const ledger = createThreadStateLedger();
  const tid = makeThreadId("sp_winter_issue", "conv_b1");
  ledger.registerApprovalCard(
    "sp_winter_issue",
    "conv_b1",
    G1_C3_WORKSPACE_GRANTS_FIXTURES.confirmationCards[0]!,
    T0 + 1_000,
  );
  const fiberId = G1_C3_WORKSPACE_GRANTS_FIXTURES.confirmationCards[0]!.fiberId;

  const lock1 = ledger.beginFiberDecision({
    spaceId: "sp_winter_issue",
    conversationId: "conv_b1",
    entryId: `entry_${fiberId}`,
    fiberId,
    approved: true,
    occurredAtMs: T0 + 1_100,
    sourceSurface: "chat_card",
  });
  assert.equal(lock1.applied, true);
  assert.equal(ledger.getFiberLock(fiberId)?.state, "in_flight");

  // Network timeout / 5xx -> release back to pending atomically across fiberLocks AND entry
  const released = ledger.releaseFiberDecision(fiberId, {
    reason: "http_503_timeout",
    occurredAtMs: T0 + 1_500,
  });
  assert.equal(released.applied, true);
  assert.deepStrictEqual(released.triggeredRules, ["R4_SINGLE_DECISION_PER_FIBER"]);
  assert.equal(ledger.getFiberLock(fiberId)?.state, "pending");
  assert.equal(ledger.getFiberLock(fiberId)?.invalidationReason, "http_503_timeout");
  assert.equal(ledger.getThreadSnapshot(tid)!.entries[0]?.entry.fiberDecisionState, "pending");

  // Releasing while already pending is idempotently rejected
  assert.equal(ledger.releaseFiberDecision(fiberId).applied, false);

  // User retry succeeds after release
  const retry = ledger.beginFiberDecision({
    spaceId: "sp_winter_issue",
    conversationId: "conv_b1",
    entryId: `entry_${fiberId}`,
    fiberId,
    approved: true,
    occurredAtMs: T0 + 2_000,
    sourceSurface: "timeline",
  });
  assert.equal(retry.applied, true);
  assert.equal(ledger.getFiberLock(fiberId)?.state, "in_flight");

  // Settle the fiber; subsequent release MUST be idempotently rejected (cannot reopen settled/rejected/stale)
  ledger.reconcileResumeResponse(
    "sp_winter_issue",
    "conv_b1",
    `entry_${fiberId}`,
    fiberId,
    { status: "committed", fiberId, continuationCompleted: true, snapshotCursor: 20 },
    T0 + 2_500,
  );
  assert.equal(ledger.getFiberLock(fiberId)?.state, "settled");
  assert.equal(ledger.releaseFiberDecision(fiberId).applied, false);
  assert.equal(ledger.getFiberLock(fiberId)?.state, "settled");
});

test("B2: Live daemon s2.fiber_resumed settles old fiber (approved:false -> rejected), chains new suspendedFiberId, and enforces Rule 9 OutcomeUnknown", () => {
  const ledger = createThreadStateLedger();
  const tid = makeThreadId("sp_winter_issue", "conv_b2");
  ledger.registerThread("sp_winter_issue", "conv_b2", { initialCursor: 10 });

  // 1. Live `s2.fiber_suspended` (mcp-plugin.ts:204 shape — entityId === fiberId, NO runId)
  const susp1 = ledger.applyWsHubFrame({
    type: "event",
    event: {
      cursor: 11,
      type: "s2.fiber_suspended",
      spaceId: "sp_winter_issue",
      entityId: "fiber_mcp_reject",
      authorityEpoch: 3,
      timestampMs: T0 + 1_000,
      payload: {
        spaceId: "sp_winter_issue",
        fiberId: "fiber_mcp_reject",
        kind: "mcp_effect",
        effectId: "eff_mcp_1",
        connectorId: "mail",
        toolName: "send_mail",
        summary: "Send email",
      },
    },
  });
  assert.equal(susp1.applied, true);
  // M2 check: s2.fiber_suspended MUST NOT set runId = entityId!
  assert.equal(ledger.getThreadSnapshot(tid)!.entries[0]?.entry.runId, null);

  // 2. Live `s2.fiber_resumed` reject shape (resume-runner.ts:323) -> `"rejected"` (NOT `"settled"`)
  const rejRes = ledger.applyWsHubFrame({
    type: "event",
    event: {
      cursor: 12,
      type: "s2.fiber_resumed",
      spaceId: "sp_winter_issue",
      entityId: "fiber_mcp_reject",
      authorityEpoch: 3,
      timestampMs: T0 + 1_200,
      payload: {
        spaceId: "sp_winter_issue",
        fiberId: "fiber_mcp_reject",
        kind: "mcp_effect",
        approved: false,
        effectId: "eff_mcp_1",
        reason: "rejected_by_human",
      },
    },
  });
  assert.equal(rejRes.applied, true);
  assert.equal(ledger.getFiberLock("fiber_mcp_reject")?.state, "rejected");
  const rejectedEntry = ledger.getThreadSnapshot(tid)!.entries[0]!;
  assert.equal(rejectedEntry.entry.phase, "settled");
  assert.equal(rejectedEntry.entry.fiberDecisionState, "rejected");
  assert.equal(rejectedEntry.terminalOutcome, "rejected");

  // 3. Live `s2.fiber_resumed` MCP OutcomeUnknown shape (resume-runner.ts:363-372) -> Rule 9 hard lock
  ledger.applyWsHubFrame({
    type: "event",
    event: {
      cursor: 13,
      type: "s2.fiber_suspended",
      spaceId: "sp_winter_issue",
      entityId: "fiber_mcp_unknown",
      authorityEpoch: 3,
      timestampMs: T0 + 2_000,
      payload: { spaceId: "sp_winter_issue", fiberId: "fiber_mcp_unknown", kind: "mcp_effect", summary: "Dispatch webhook" },
    },
  });
  const unkRes = ledger.applyWsHubFrame({
    type: "event",
    event: {
      cursor: 14,
      type: "s2.fiber_resumed",
      spaceId: "sp_winter_issue",
      entityId: "fiber_mcp_unknown",
      authorityEpoch: 3,
      timestampMs: T0 + 2_200,
      payload: {
        spaceId: "sp_winter_issue",
        fiberId: "fiber_mcp_unknown",
        kind: "mcp_effect",
        approved: true,
        effectId: "eff_mcp_2",
        effectState: "OutcomeUnknown",
        connectorId: "webhook",
      },
    },
  });
  assert.equal(unkRes.applied, true);
  assert.ok(unkRes.triggeredRules.includes("R9_NO_BLIND_REPLAY_ON_INTERRUPTED"));
  assert.ok(unkRes.actions.includes("disable_replay_control"));
  const unkEntry = ledger.getThreadSnapshot(tid)!.entries.find((e) => e.entry.entryId === "entry_fiber_mcp_unknown")!;
  assert.equal(unkEntry.entry.replayForbidden, true);
  assert.equal(unkEntry.canReplay, false);
  assert.equal(unkEntry.replayLockedReason, "outcome_unknown");
  assert.equal(unkEntry.terminalOutcome, "outcome_unknown");

  // 4. Live detached `s2.fiber_resumed` chained new `suspendedFiberId` (resume-runner.ts:709-726)
  ledger.applyWsHubFrame({
    type: "event",
    event: {
      cursor: 15,
      type: "s2.run_updated",
      spaceId: "sp_winter_issue",
      entityId: "run_chain_1",
      authorityEpoch: 3,
      timestampMs: T0 + 3_000,
      payload: { runId: "run_chain_1", runStatus: "suspended", suspendedFiberId: "fiber_step_1" },
    },
  });
  const chainRes = ledger.applyWsHubFrame({
    type: "event",
    event: {
      cursor: 16,
      type: "s2.fiber_resumed",
      spaceId: "sp_winter_issue",
      entityId: "fiber_step_1",
      authorityEpoch: 3,
      timestampMs: T0 + 3_500,
      payload: {
        spaceId: "sp_winter_issue",
        fiberId: "fiber_step_1",
        runId: "run_chain_1",
        attemptId: "att_chain_1",
        approved: true,
        continuationCompleted: true,
        runStatus: "suspended",
        suspendedFiberId: "fiber_step_2",
      },
    },
  });
  assert.equal(chainRes.applied, true);
  assert.ok(chainRes.actions.includes("surface_immediate_approval"));
  assert.equal(ledger.getFiberLock("fiber_step_1")?.state, "settled");
  assert.equal(ledger.getFiberLock("fiber_step_2")?.state, "pending");
  const chainEntry = ledger.getThreadSnapshot(tid)!.entries.find((e) => e.entry.runId === "run_chain_1")!;
  assert.equal(chainEntry.entry.phase, "suspended");
  assert.equal(chainEntry.entry.suspendedFiberId, "fiber_step_2");
  assert.equal(chainEntry.entry.fiberDecisionState, "pending");
});

test("B3: Live security.ts compartment.shredded, two-pass sibling closure, bot-only 410 isolation, zero-thread space.deleted / shared_space.tombstoned, and reconcileShredded410", () => {
  // Part A: Live security.ts:437 payload (top-level spaceId, no payload.shreddedSpaceId) + two-pass closure across sibling lacking compartmentId
  {
    const ledger = createThreadStateLedger();
    const tid1 = makeThreadId("sp_alpha", "conv_1");
    const tid2 = makeThreadId("sp_alpha", "conv_2");
    ledger.registerThread("sp_alpha", "conv_1", { compartmentId: "cmp_alpha", initialCursor: 10 });
    ledger.registerThread("sp_alpha", "conv_2", { initialCursor: 10 }); // no compartmentId set!
    ledger.setDraft("sp_alpha", "conv_1", "d1", "secret1");
    ledger.setDraft("sp_alpha", "conv_2", "d2", "secret2");

    // Dispatch compartment-only shred (spaceId: null, entityId: cmp_alpha) directly via dispatch(tid1, ...)
    const res = ledger.dispatch(tid1, {
      kind: "ws_event",
      event: {
        cursor: 20,
        type: "compartment.shredded",
        spaceId: null,
        entityId: "cmp_alpha",
        authorityEpoch: 4,
        timestampMs: T0 + 5_000,
        payload: { compartmentId: "cmp_alpha" },
      },
    });
    assert.equal(res.nextState.tombstoned, true, "dispatch() return nextState.tombstoned must match store");
    assert.deepStrictEqual(res.actions, ["purge_local_cache"]);
    assert.equal(ledger.getThreadSnapshot(tid1)!.tombstoned, true);
    assert.equal(ledger.getThreadSnapshot(tid2)!.tombstoned, true, "Sibling thread without compartmentId must be wiped via 2-pass closure");
    assert.deepStrictEqual(ledger.getThreadSnapshot(tid2)!.drafts, {});
  }

  // Part B: Bot-only 410 (`shreddedSpaceId: null, shreddedBotId: "bot_01"`) MUST NOT tombstone personal space!
  {
    const ledger = createThreadStateLedger();
    const tid = makeThreadId("sp_personal", "conv_p1");
    ledger.registerThread("sp_personal", "conv_p1", { compartmentId: "cmp_personal", initialCursor: 10 });
    ledger.setDraft("sp_personal", "conv_p1", "personal_note", "keep me safe");

    // Register a bot-originated suspended fiber inside personal space
    ledger.applyWsHubFrame({
      type: "event",
      event: {
        cursor: 12,
        type: "s2.fiber_suspended",
        spaceId: "sp_personal",
        entityId: "fiber_bot_01",
        authorityEpoch: 3,
        timestampMs: T0 + 1_000,
        payload: {
          spaceId: "sp_personal",
          fiberId: "fiber_bot_01",
          kind: "confirmation",
          summary: "Bot proposal",
          botId: "bot_01",
          botCompartmentId: "cmp_bot_01",
        },
      },
    });
    assert.ok(ledger.getFiberLock("fiber_bot_01") !== null);

    // Bot-only 410 arrives -> purges bot fiber/entry & records shreddedBotIds, SPARES personal space & drafts!
    const bot410 = ledger.reconcileShredded410({
      code: "compartment_shredded",
      error: "CompartmentShredded: bot 'bot_01' was crypto-shredded",
      compartmentId: "cmp_bot_01",
      shreddedSpaceId: null,
      shreddedBotId: "bot_01",
      snapshotCursor: 15,
    });
    assert.equal(bot410.applied, true);
    assert.deepStrictEqual(bot410.actions, ["purge_local_cache"]);
    assert.equal(ledger.getSnapshot().shreddedBotIds.includes("bot_01"), true);
    assert.equal(ledger.getSnapshot().shreddedSpaceIds.includes("sp_personal"), false);
    assert.equal(ledger.getThreadSnapshot(tid)!.tombstoned, false);
    assert.equal(ledger.getThreadSnapshot(tid)!.drafts["personal_note"], "keep me safe");
    assert.equal(ledger.getFiberLock("fiber_bot_01"), null, "Bot fiber lock must be scrubbed");
    assert.equal(ledger.getThreadSnapshot(tid)!.entries.length, 0, "Bot entry must be scrubbed");

    // Future WS event for shredded bot is permanently blocked
    const lateBotEv = ledger.applyWsHubFrame({
      type: "event",
      event: {
        cursor: 20,
        type: "s2.fiber_suspended",
        spaceId: "sp_personal",
        entityId: "fiber_bot_ghost",
        authorityEpoch: 3,
        timestampMs: T0 + 2_000,
        payload: { spaceId: "sp_personal", fiberId: "fiber_bot_ghost", botId: "bot_01", botCompartmentId: "cmp_bot_01" },
      },
    });
    assert.equal(lateBotEv.applied, false);
    assert.deepStrictEqual(lateBotEv.triggeredRules, ["R3_TOMBSTONE_PURGE_ON_410"]);

    // Pure reducer also spares personal space on bot-only 410
    const pureBot410 = reconcileThreadLedger(G1_C1_RECONCILE_FIXTURES.activeStreamSnapshot, {
      kind: "shredded_410",
      error: {
        code: "compartment_shredded",
        error: "Bot shredded",
        compartmentId: "cmp_bot_01",
        shreddedSpaceId: null,
        shreddedBotId: "bot_01",
        snapshotCursor: 55,
      },
      occurredAtMs: T0 + 3_000,
    });
    assert.equal(pureBot410.nextState.tombstoned, false);
    assert.equal(pureBot410.nextState.entries.length, 1);
  }

  // Part C: Zero-registered-threads `space.deleted`, `shared_space.tombstoned`, and top-level `reconcileShredded410`
  {
    const ledger = createThreadStateLedger();
    ledger.applyWsHubFrame({
      type: "event",
      event: {
        cursor: 5,
        type: "space.deleted",
        spaceId: "sp_deleted_unseen",
        entityId: "sp_deleted_unseen",
        authorityEpoch: 2,
        timestampMs: T0 + 500,
        payload: {},
      },
    });
    ledger.applyWsHubFrame({
      type: "event",
      event: {
        cursor: 6,
        type: "shared_space.tombstoned",
        spaceId: "sp_shared_gone",
        entityId: "sp_shared_gone",
        authorityEpoch: 2,
        timestampMs: T0 + 600,
        payload: { acknowledgedCount: 1, pendingOfflineCount: 0 },
      },
    });
    ledger.reconcileShredded410(
      { code: "compartment_shredded", error: "Shredded", compartmentId: "cmp_410_unseen", snapshotCursor: 7 },
      { spaceId: "sp_410_unseen" },
    );

    const root = ledger.getSnapshot();
    assert.ok(root.shreddedSpaceIds.includes("sp_deleted_unseen"));
    assert.ok(root.shreddedSpaceIds.includes("sp_shared_gone"));
    assert.ok(root.shreddedSpaceIds.includes("sp_410_unseen"));
    assert.equal(ledger.registerThread("sp_shared_gone", "conv_late").tombstoned, true);
  }
});

test("B4: Normal completed run with dispatched effects + replayForbidden:true keeps terminalOutcome==='completed' and canReplay===false", () => {
  const ledger = createThreadStateLedger();
  const tid = makeThreadId("sp_winter_issue", "conv_editorial_01");
  // Real daemon run-status.ts:414-421 sets replayForbidden:true whenever dispatchedEffectIds.length > 0!
  const completedWithEffects = {
    ...G1_C2_DETACHED_OUTBOX_FIXTURES.completedRunView,
    replayForbidden: true,
    dispatchedEffectIds: ["batch:batch_winter_02", "note:note_winter_01"],
    unknownEffectIds: [],
  };

  const res = ledger.reconcileRunStatus(completedWithEffects, T0 + 20_000);
  assert.equal(res.applied, true);
  assert.ok(res.actions.includes("disable_replay_control"));

  const view = ledger.getThreadSnapshot(tid)!.entries[0]!;
  assert.equal(view.terminalOutcome, "completed", "Normal completed run with effects MUST NOT be misclassified as outcome_unknown");
  assert.equal(view.canReplay, false);
  assert.equal(view.replayLockedReason, "replay_forbidden_by_server");
  assert.equal(ledger.requestReplay(tid, "run_turn_02").allowed, false);
});

test("B5: Terminal monotonicity blocks settled->running regression; monotonic cursor beats clock skew; cursorless stale snapshots are rejected", () => {
  const ledger = createThreadStateLedger();
  const tid = makeThreadId("sp_winter_issue", "conv_editorial_01");

  // 1. Live streaming turn with local clock slightly ahead (`T0 + 5_000`) at cursor 40
  ledger.applyStreamFragment("sp_winter_issue", "conv_editorial_01", {
    kind: "text",
    entryId: "entry_turn_02",
    runId: "run_turn_02",
    turnId: "turn_02",
    cursor: 40,
    sequenceNo: 1,
    delta: "流式输出中",
    receivedAtMs: T0 + 5_000,
  });

  // 2. Cursorless stale snapshot (no snapshotCursor, older requestedAtMs) MUST be rejected
  const { snapshotCursor: _sc, cursor: _c, streamCursor: _stc, ...noCursorView } =
    G1_C2_DETACHED_OUTBOX_FIXTURES.completedRunView;
  const staleNoCursor = ledger.reconcileRunStatus(noCursorView, T0 + 4_000);
  assert.equal(staleNoCursor.applied, false);
  assert.ok(staleNoCursor.triggeredRules.includes("R2_REJECT_STALE_HTTP_SNAPSHOT"));

  // 3. Authoritative terminal snapshot with strictly higher server cursor (62 > 40) succeeds EVEN IF local clock is ahead (`requestedAtMs < lastUpdatedAtMs`)!
  const skewedTerminal = ledger.reconcileRunStatus(
    { ...G1_C2_DETACHED_OUTBOX_FIXTURES.completedRunView, snapshotCursor: 62 },
    T0 + 4_500,
  );
  assert.equal(skewedTerminal.applied, true);
  assert.equal(ledger.getThreadSnapshot(tid)!.entries[0]!.entry.phase, "settled");

  // 4. Delayed non-terminal `running` snapshot for SAME settled `runId` (even at cursor 70!) MUST NOT regress settled -> streaming!
  const regressRun = ledger.reconcileRunStatus(
    {
      ...G1_C2_DETACHED_OUTBOX_FIXTURES.completedRunView,
      attemptStatus: "running",
      runStatus: "running",
      endedAtMs: null,
      snapshotCursor: 70,
    },
    T0 + 60_000,
  );
  assert.equal(regressRun.applied, false);
  assert.deepStrictEqual(regressRun.triggeredRules, ["R1_MONOTONIC_CURSOR_FENCE", "R2_REJECT_STALE_HTTP_SNAPSHOT"]);
  assert.equal(ledger.getThreadSnapshot(tid)!.entries[0]!.entry.phase, "settled");

  // Same terminal monotonicity check on pure `http_snapshot` reducer
  const settledSnap = ledger.getThreadSnapshot(tid)!.ledger;
  const pureRegress = reconcileThreadLedger(settledSnap, {
    kind: "http_snapshot",
    spaceId: "sp_winter_issue",
    conversationId: "conv_editorial_01",
    snapshotCursor: 80,
    requestedAtMs: T0 + 80_000,
    entries: [{ ...settledSnap.entries[0]!, phase: "streaming", lastAppliedCursor: 80, lastUpdatedAtMs: T0 + 80_000 }],
  });
  assert.equal(pureRegress.applied, false);
  assert.equal(pureRegress.nextState, settledSnap);
});

test("M1 & m3: Stopped run drops late WS frames with zero notifications, settled runs drop late chunks, and new runId starts clean", () => {
  const ledger = createThreadStateLedger();
  const tid = makeThreadId("sp_winter_issue", "conv_m1");
  ledger.registerThread("sp_winter_issue", "conv_m1", { initialCursor: 10 });

  ledger.applyStreamFragment("sp_winter_issue", "conv_m1", {
    kind: "text",
    entryId: "entry_run_1",
    runId: "run_1",
    cursor: 12,
    sequenceNo: 1,
    delta: "第一轮",
    receivedAtMs: T0 + 1_000,
  });
  ledger.dispatch(tid, { kind: "explicit_stop", entryId: "entry_run_1", runId: "run_1", cursor: 13, occurredAtMs: T0 + 1_100 });

  let notifyCount = 0;
  ledger.subscribe(() => {
    notifyCount += 1;
  });

  // Late `s2.run_updated(running)` and `s2.fiber_suspended` for stopped `run_1` MUST be rejected with ZERO notifications & exact same snapshot!
  const before = ledger.getSnapshot();
  const lateUpd = ledger.applyWsHubFrame({
    type: "event",
    event: {
      cursor: 14,
      type: "s2.run_updated",
      spaceId: "sp_winter_issue",
      entityId: "run_1",
      authorityEpoch: 3,
      timestampMs: T0 + 1_200,
      payload: { runId: "run_1", runStatus: "running" },
    },
  });
  const lateSusp = ledger.applyWsHubFrame({
    type: "event",
    event: {
      cursor: 15,
      type: "s2.fiber_suspended",
      spaceId: "sp_winter_issue",
      entityId: "fiber_late_1",
      authorityEpoch: 3,
      timestampMs: T0 + 1_300,
      payload: { runId: "run_1", fiberId: "fiber_late_1" },
    },
  });
  assert.equal(lateUpd.applied, false);
  assert.equal(lateSusp.applied, false);
  assert.equal(notifyCount, 0, "Rejected stopped-run WS frames must NOT trigger notifications");
  assert.equal(Object.is(before, ledger.getSnapshot()), true);

  // Starting a NEW `run_2` in the same thread via `s2.run_started` creates a fresh non-stopped run!
  const startNew = ledger.applyWsHubFrame({
    type: "event",
    event: {
      cursor: 16,
      type: "s2.run_started",
      spaceId: "sp_winter_issue",
      entityId: "run_2",
      authorityEpoch: 3,
      timestampMs: T0 + 2_000,
      payload: { runId: "run_2", conversationId: "conv_m1" },
    },
  });
  assert.equal(startNew.applied, true);

  const newRunChunk = ledger.applyStreamFragment("sp_winter_issue", "conv_m1", {
    kind: "text",
    entryId: "entry_run_2",
    runId: "run_2",
    cursor: 16,
    sequenceNo: 1,
    delta: "第二轮正常输出",
    receivedAtMs: T0 + 2_100,
  });
  assert.equal(newRunChunk.applied, true);
  const run2Entry = ledger.getThreadSnapshot(tid)!.entries.find((e) => e.entry.runId === "run_2")!;
  assert.equal(run2Entry.entry.stopRequested, false);
  assert.equal(run2Entry.entry.streamText, "第二轮正常输出");

  // m3: Once `run_2` settles (`completed`), late stream_chunk / thinking / tool fragments are dropped!
  ledger.applyWsHubFrame({
    type: "event",
    event: {
      cursor: 18,
      type: "s2.run_settled",
      spaceId: "sp_winter_issue",
      entityId: "run_2",
      authorityEpoch: 3,
      timestampMs: T0 + 2_500,
      payload: { runId: "run_2", runStatus: "completed" },
    },
  });
  const lateAfterComplete = ledger.applyStreamFragment("sp_winter_issue", "conv_m1", {
    kind: "text",
    entryId: "entry_run_2",
    runId: "run_2",
    cursor: 18,
    sequenceNo: 2,
    delta: "COMPLETED_LATE_NOISE",
    receivedAtMs: T0 + 2_600,
  });
  assert.equal(lateAfterComplete.applied, false);
  assert.equal(
    ledger.getThreadSnapshot(tid)!.entries.find((e) => e.entry.runId === "run_2")!.entry.streamText,
    "第二轮正常输出",
  );
});

test("M2 & M3 & m1: workspace_grant.revoked matches canonicalMountRoot across multi-thread spaces, 409 stale_run_basis syncs fiberLocks without err.fiberId, and A2 recovery is approvable", () => {
  const ledger = createThreadStateLedger();
  const tid1 = makeThreadId("sp_winter_issue", "conv_1");
  const tid2 = makeThreadId("sp_winter_issue", "conv_2");
  ledger.registerThread("sp_winter_issue", "conv_1", { initialCursor: 10 });
  ledger.registerThread("sp_winter_issue", "conv_2", { initialCursor: 10 });

  // Register approval card targeting `/workspace/winter-issue` on conv_2 (second thread!)
  const card = G1_C3_WORKSPACE_GRANTS_FIXTURES.confirmationCards[2]!;
  ledger.registerApprovalCard("sp_winter_issue", "conv_2", card, T0 + 1_000);
  assert.equal(ledger.getFiberLock(card.fiberId)?.state, "pending");

  // Live `workspace_grant.revoked` carries `canonicalMountRoot` (NO `staledFiberIds`!)
  const revEv = ledger.applyWsHubFrame({
    type: "event",
    event: {
      cursor: 15,
      type: "workspace_grant.revoked",
      spaceId: "sp_winter_issue",
      entityId: "grant_winter_dir_01",
      authorityEpoch: 3,
      timestampMs: T0 + 1_500,
      payload: {
        grantId: "grant_winter_dir_01",
        spaceId: "sp_winter_issue",
        canonicalMountRoot: "/workspace/winter-issue",
        grantVersion: 2,
        previousGrantVersion: 1,
        revokedAtMs: T0 + 1_500,
        reason: "user_revoked",
      },
    },
  });
  assert.equal(revEv.applied, true);
  assert.ok(revEv.actions.includes("invalidate_fiber_card"));
  assert.equal(ledger.getFiberLock(card.fiberId)?.state, "stale");
  assert.equal(ledger.getThreadSnapshot(tid2)!.entries[0]?.entry.suspendedFiberId, null);
  assert.equal(ledger.getThreadSnapshot(tid2)!.pendingApprovals.length, 0);

  // M3: `409 stale_run_basis` WITHOUT `err.fiberId` still synchronizes `store.fiberLocks` & `pendingApprovals`!
  const card1 = G1_C3_WORKSPACE_GRANTS_FIXTURES.confirmationCards[0]!;
  ledger.registerApprovalCard("sp_winter_issue", "conv_1", card1, T0 + 2_000);
  assert.equal(ledger.getThreadSnapshot(tid1)!.pendingApprovals.length, 1);

  ledger.dispatch(tid1, {
    kind: "conflict_409",
    error: G1_C1_RECONCILE_FIXTURES.conflict409StaleRunBasis, // omits fiberId!
    occurredAtMs: T0 + 2_500,
  });
  assert.equal(ledger.getFiberLock(card1.fiberId)?.state, "stale");
  assert.equal(ledger.getThreadSnapshot(tid1)!.pendingApprovals.length, 0);

  // M3: A2 `ConversationTurnsResponse` with `recovery` creates an actionable suspended entry!
  const a2Res = ledger.reconcileConversationTurns(
    {
      ...G1_C2_DETACHED_OUTBOX_FIXTURES.conversationTurnsSnapshot,
      conversationId: "conv_a2_recovery",
      turns: [
        {
          ...G1_C2_DETACHED_OUTBOX_FIXTURES.conversationTurnsSnapshot.turns[0]!,
          conversationId: "conv_a2_recovery",
          recovery: { batchId: "batch_a2_1", suspendedFiberId: "fiber_a2_rec_1" },
        },
      ],
      runs: [],
      recovery: { batchId: "batch_a2_1", suspendedFiberId: "fiber_a2_rec_1" },
      snapshotCursor: 75,
    },
    T0 + 3_000,
  );
  assert.equal(a2Res.applied, true);
  const approveA2 = ledger.beginFiberDecision({
    spaceId: "sp_winter_issue",
    conversationId: "conv_a2_recovery",
    entryId: "entry_turn_02",
    fiberId: "fiber_a2_rec_1",
    approved: true,
    occurredAtMs: T0 + 3_100,
    sourceSurface: "chat_card",
  });
  assert.equal(approveA2.applied, true);
  assert.equal(ledger.getFiberLock("fiber_a2_rec_1")?.state, "in_flight");

  // m1: `409 already_settled` on empty thread without fiberId must NOT trigger R4_SINGLE_DECISION_PER_FIBER
  const emptySnap = createInitialThreadLedgerSnapshot("sp_winter_issue", "conv_empty", 10);
  const noFiberSettled = reconcileThreadLedger(emptySnap, {
    kind: "conflict_409",
    error: { code: "already_settled", error: "AlreadySettled", snapshotCursor: 11 },
    occurredAtMs: T0 + 4_000,
  });
  assert.deepStrictEqual(noFiberSettled.triggeredRules, ["R5_CONFLICT_409_ROUTING"]);
});

test("M4: deepFreeze immutability, defensive initialSnapshot clone, pre-registration subscribeThread, zero phantom threads, and commit guarantees", () => {
  const ledger = createThreadStateLedger();

  // 1. Pre-registration `subscribeThread(conversationId)` fires on subsequent `registerThread` & updates
  let preRegHits = 0;
  const unsub = ledger.subscribeThread("conv_future", () => {
    preRegHits += 1;
  });

  const mutableInitial = structuredClone(G1_C1_RECONCILE_FIXTURES.activeStreamSnapshot);
  mutableInitial.conversationId = "conv_future";
  mutableInitial.entries[0]!.conversationId = "conv_future";

  const snap = ledger.registerThread("sp_winter_issue", "conv_future", { initialSnapshot: mutableInitial });
  assert.equal(preRegHits, 1);

  // Defensive clone: mutating caller's input after registration NEVER mutates store!
  mutableInitial.entries[0]!.streamText = "MUTATED_BY_CALLER";
  assert.notEqual(ledger.getThreadSnapshot("conv_future")!.entries[0]!.entry.streamText, "MUTATED_BY_CALLER");

  // deepFreeze: mutating returned snapshots throws TypeError in strict mode!
  assert.throws(() => {
    (snap.entries as unknown[]).push("hack");
  }, TypeError);
  assert.throws(() => {
    (ledger.getSnapshot().threads as Record<string, unknown>)["evil"] = null;
  }, TypeError);
  unsub();

  // 2. Rejected calls NEVER create phantom threads!
  const rejectedDecision = ledger.beginFiberDecision({
    spaceId: "sp_ghost",
    conversationId: "conv_phantom",
    entryId: "e_ghost",
    fiberId: "fiber_nonexistent",
    approved: true,
    occurredAtMs: T0 + 1_000,
  });
  assert.equal(rejectedDecision.applied, false);
  assert.equal(ledger.getThreadSnapshot({ spaceId: "sp_ghost", conversationId: "conv_phantom" }), null);
  assert.equal(Object.keys(ledger.getSnapshot().threads).includes(makeThreadId("sp_ghost", "conv_phantom")), false);

  // 3. `registerThread` attaching an already-shredded compartmentId fires commitStoreChanges
  ledger.reconcileShredded410({
    code: "compartment_shredded",
    error: "Shredded",
    compartmentId: "cmp_pre_shredded",
    shreddedSpaceId: null,
  });
  ledger.registerThread("sp_late_bind", "conv_late_bind", { initialCursor: 10 });
  let purgeNotified = 0;
  ledger.subscribeThread("conv_late_bind", () => {
    purgeNotified += 1;
  });
  const afterBind = ledger.registerThread("sp_late_bind", "conv_late_bind", { compartmentId: "cmp_pre_shredded" });
  assert.equal(afterBind.tombstoned, true);
  assert.equal(purgeNotified, 1);

  // 4. WsHub `synced` clearing `lastTransportError` notifies subscribers even when already connected & same cursor
  ledger.applyWsHubFrame({ type: "synced", cursor: 100 });
  ledger.applyWsHubFrame({ type: "error", message: "Transient parse error" });
  assert.equal(ledger.getSnapshot().lastTransportError, "Transient parse error");
  let clearNotified = 0;
  ledger.subscribe(() => {
    clearNotified += 1;
  });
  ledger.applyWsHubFrame({ type: "synced", cursor: 100 });
  assert.equal(ledger.getSnapshot().lastTransportError, null);
  assert.equal(clearNotified, 1);
});

test("M5: Rule 6 reconnect restores detached_running -> streaming; Rule 8 empty-thread dedup, WS outbox dedup, and no resurrection of settled approval fiber", () => {
  const ledger = createThreadStateLedger();
  const tid = makeThreadId("sp_winter_issue", "conv_editorial_01");
  ledger.registerThread("sp_winter_issue", "conv_editorial_01", {
    initialSnapshot: G1_C1_RECONCILE_FIXTURES.activeStreamSnapshot,
  });

  // 1. Disconnect detaches -> reconnect via `synced` restores `streaming` & `observerConnected: true`
  ledger.setConnectionState("disconnected", "network_drop", T0 + 1_500);
  assert.equal(ledger.getThreadSnapshot(tid)!.entries[0]!.entry.phase, "detached_running");
  assert.equal(ledger.getThreadSnapshot(tid)!.entries[0]!.entry.observerConnected, false);

  ledger.applyWsHubFrame({ type: "synced", cursor: 42 }, T0 + 2_000);
  assert.equal(ledger.getThreadSnapshot(tid)!.entries[0]!.entry.phase, "streaming");
  assert.equal(ledger.getThreadSnapshot(tid)!.entries[0]!.entry.observerConnected, true);

  // 2. Empty-thread pure reducer Outbox dedup by watermark
  const empty = createInitialThreadLedgerSnapshot("sp_winter_issue", "conv_empty", 50);
  const ob1 = reconcileThreadLedger(empty, {
    kind: "outbox_batch",
    batchId: "b_empty_1",
    deliveredThroughCursor: 60,
    itemIds: ["it_1"],
    disposition: "delivered",
    hasPendingApproval: false,
    receivedAtMs: T0 + 3_000,
  });
  assert.equal(ob1.applied, true);
  const ob1Dup = reconcileThreadLedger(ob1.nextState, {
    kind: "outbox_batch",
    batchId: "b_empty_1",
    deliveredThroughCursor: 60,
    itemIds: ["it_1"],
    disposition: "delivered",
    hasPendingApproval: false,
    receivedAtMs: T0 + 3_100,
  });
  assert.equal(ob1Dup.applied, false);

  // 3. WS `outbox.batch_delivered` syncs dedup sets so subsequent HTTP `applyOutboxBatch` produces ZERO duplicates
  ledger.applyWsHubFrame({
    type: "event",
    event: {
      cursor: 64,
      type: "outbox.batch_delivered",
      spaceId: "sp_winter_issue",
      entityId: "outbox_batch_coalesced_01",
      authorityEpoch: 3,
      timestampMs: T0 + 70_000,
      payload: {
        conversationId: "conv_editorial_01",
        batchId: "outbox_batch_coalesced_01",
        deliveredThroughCursor: 64,
        itemIds: ["ob_item_01", "ob_item_02"],
        disposition: "coalesced",
      },
    },
  });
  const dupHttpOutbox = ledger.applyOutboxBatch(G1_C2_DETACHED_OUTBOX_FIXTURES.outboxCoalescedBatch);
  assert.equal(dupHttpOutbox.applied, false);
  assert.equal(ledger.getThreadSnapshot(tid)!.outboxReceipts.length, 0);

  // 4. Already-settled approval fiber MUST NOT be resurrected back to `suspended` or emit `surface_immediate_approval` from delayed Outbox
  ledger.reconcileResumeResponse(
    "sp_winter_issue",
    "conv_editorial_01",
    "entry_turn_04",
    "fiber_confirm_04",
    { status: "confirmed", fiberId: "fiber_confirm_04", continuationCompleted: true, snapshotCursor: 65 },
    T0 + 71_000,
  );
  assert.equal(ledger.getFiberLock("fiber_confirm_04")?.state, "settled");

  const lateApprovalOutbox = ledger.applyOutboxBatch(G1_C2_DETACHED_OUTBOX_FIXTURES.outboxImmediateApprovalBatch);
  assert.equal(lateApprovalOutbox.applied, true);
  assert.equal(
    lateApprovalOutbox.actions.includes("surface_immediate_approval"),
    false,
    "Delayed Outbox MUST NOT resurface already-settled approval fiber",
  );
  const turn04 = ledger.getThreadSnapshot(tid)!.entries.find((e) => e.entry.entryId === "entry_turn_04")!;
  assert.equal(turn04.entry.phase, "settled");
  assert.equal(turn04.entry.suspendedFiberId, null);
  assert.equal(turn04.terminalOutcome, "completed");
});
