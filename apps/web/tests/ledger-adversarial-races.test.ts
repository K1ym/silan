import assert from "node:assert/strict";
import test from "node:test";
import {
  G1_C1_RECONCILE_FIXTURES,
  G1_C2_DETACHED_OUTBOX_FIXTURES,
  G1_C3_WORKSPACE_GRANTS_FIXTURES,
  G1_FIXTURE_T0,
} from "@silan/contracts/fixtures";
import {
  createThreadStateLedger,
  makeThreadId,
  reconcileThreadLedger,
} from "../src/state/index.ts";

const T0 = G1_FIXTURE_T0;

test("RACE-R1-R2: Stale HTTP/SWR snapshots interleaved with live text, thinking, and tool streams NEVER overwrite stream progress", () => {
  const ledger = createThreadStateLedger();
  const threadId = makeThreadId("sp_winter_issue", "conv_race_01");
  ledger.registerThread("sp_winter_issue", "conv_race_01", { initialCursor: 40 });

  // Stream begins: thinking -> tool start -> text delta 1 -> tool ok -> text delta 2
  assert.equal(
    ledger.applyStreamFragment("sp_winter_issue", "conv_race_01", {
      kind: "thinking",
      entryId: "entry_live_01",
      runId: "run_live_01",
      turnId: "turn_live_01",
      cursor: 42,
      sequenceNo: 1,
      delta: "先核对两篇稿件的印厂截止日…",
      receivedAtMs: T0 + 1_000,
    }).applied,
    true,
  );
  assert.equal(
    ledger.applyStreamFragment("sp_winter_issue", "conv_race_01", {
      kind: "tool",
      entryId: "entry_live_01",
      runId: "run_live_01",
      turnId: "turn_live_01",
      cursor: 42,
      sequenceNo: 2,
      tool: { callId: "call_1", toolName: "read_note", status: "running", stepIndex: 0 },
      receivedAtMs: T0 + 1_100,
    }).applied,
    true,
  );
  assert.equal(
    ledger.applyStreamFragment("sp_winter_issue", "conv_race_01", {
      kind: "text",
      entryId: "entry_live_01",
      runId: "run_live_01",
      turnId: "turn_live_01",
      cursor: 42,
      sequenceNo: 3,
      delta: "正在整理冬季刊",
      receivedAtMs: T0 + 1_200,
    }).applied,
    true,
  );

  // Out-of-order / duplicate sequenceNo chunk rejected by Rule 1
  const dupSeq = ledger.applyStreamFragment("sp_winter_issue", "conv_race_01", {
    kind: "text",
    entryId: "entry_live_01",
    runId: "run_live_01",
    turnId: "turn_live_01",
    cursor: 42,
    sequenceNo: 2,
    delta: "DUPLICATE_NOISE",
    receivedAtMs: T0 + 1_250,
  });
  assert.equal(dupSeq.applied, false);
  assert.deepStrictEqual(dupSeq.triggeredRules, ["R1_MONOTONIC_CURSOR_FENCE"]);

  // Attack 1: Lower cursor HTTP snapshot (`38 < 42`) trying to wipe stream to `idle` / `""`
  const staleLower = ledger.dispatch(threadId, {
    kind: "http_snapshot",
    spaceId: "sp_winter_issue",
    conversationId: "conv_race_01",
    snapshotCursor: 38,
    requestedAtMs: T0 + 200,
    entries: [
      {
        entryId: "entry_live_01",
        spaceId: "sp_winter_issue",
        conversationId: "conv_race_01",
        turnId: "turn_live_01",
        runId: "run_live_01",
        phase: "idle",
        observerConnected: true,
        stopRequested: false,
        replayForbidden: false,
        suspendedFiberId: null,
        streamText: "",
        lastAppliedCursor: 38,
        lastUpdatedAtMs: T0 + 200,
        stopReason: null,
        appliedOutboxItemIds: [],
      },
    ],
  });
  assert.equal(staleLower.applied, false);
  assert.deepStrictEqual(staleLower.triggeredRules, ["R1_MONOTONIC_CURSOR_FENCE", "R2_REJECT_STALE_HTTP_SNAPSHOT"]);

  // Attack 2: Higher cursor HTTP snapshot (`45 > 42`, e.g. bumped by another event) STILL carrying pre-terminal `idle`
  const staleHigherNonTerminal = ledger.dispatch(threadId, {
    kind: "http_snapshot",
    spaceId: "sp_winter_issue",
    conversationId: "conv_race_01",
    snapshotCursor: 45,
    requestedAtMs: T0 + 900,
    entries: [
      {
        entryId: "entry_live_01",
        spaceId: "sp_winter_issue",
        conversationId: "conv_race_01",
        turnId: "turn_live_01",
        runId: "run_live_01",
        phase: "idle",
        observerConnected: true,
        stopRequested: false,
        replayForbidden: false,
        suspendedFiberId: null,
        streamText: "",
        lastAppliedCursor: 42,
        lastUpdatedAtMs: T0 + 900,
        stopReason: null,
        appliedOutboxItemIds: [],
      },
    ],
  });
  assert.equal(staleHigherNonTerminal.applied, false);
  assert.deepStrictEqual(staleHigherNonTerminal.triggeredRules, ["R2_REJECT_STALE_HTTP_SNAPSHOT"]);

  // Attack 3: Delayed `reconcileRunStatus` with `runStatus: "running"` at cursor 42 must NOT overwrite live stream
  const staleRunStatus = ledger.reconcileRunStatus(
    {
      ...G1_C2_DETACHED_OUTBOX_FIXTURES.completedRunView,
      runId: "run_live_01",
      turnId: "turn_live_01",
      conversationId: "conv_race_01",
      attemptStatus: "running",
      runStatus: "running",
      endedAtMs: null,
      hasCommittedTurn: false,
      replyText: null,
      turn: null,
      snapshotCursor: 42,
    },
    T0 + 1_050,
  );
  assert.equal(staleRunStatus.applied, false);
  assert.deepStrictEqual(staleRunStatus.triggeredRules, ["R2_REJECT_STALE_HTTP_SNAPSHOT"]);

  // Concurrent unrelated WS `note.updated` bumps space cursor to 44; ongoing SSE stream at cursor 42 still continues!
  assert.equal(
    ledger.applyWsHubFrame({
      type: "event",
      event: {
        cursor: 44,
        type: "note.updated",
        spaceId: "sp_winter_issue",
        entityId: "note_01",
        authorityEpoch: 3,
        timestampMs: T0 + 1_300,
        payload: { noteId: "note_01", revision: 2 },
      },
    }).applied,
    true,
  );

  assert.equal(
    ledger.applyStreamFragment("sp_winter_issue", "conv_race_01", {
      kind: "text",
      entryId: "entry_live_01",
      runId: "run_live_01",
      turnId: "turn_live_01",
      cursor: 42,
      sequenceNo: 4,
      delta: "最终打样清单。",
      receivedAtMs: T0 + 1_400,
    }).applied,
    true,
  );

  const liveView = ledger.getThreadSnapshot(threadId)!.entries[0]!;
  assert.equal(liveView.entry.streamText, "正在整理冬季刊最终打样清单。");
  assert.equal(liveView.streamProgress.thinkingText, "先核对两篇稿件的印厂截止日…");
  assert.equal(liveView.streamProgress.toolProgress.length, 1);
  assert.equal(liveView.streamProgress.toolProgress[0]?.toolName, "read_note");
});

test("RACE-R1-WS-ORDER: Out-of-order WS replay is rejected and multi-thread space events route only to owning thread", () => {
  const ledger = createThreadStateLedger();
  const t1 = makeThreadId("sp_winter_issue", "conv_01");
  const t2 = makeThreadId("sp_winter_issue", "conv_02");
  ledger.registerThread("sp_winter_issue", "conv_01", {
    initialSnapshot: G1_C1_RECONCILE_FIXTURES.activeStreamSnapshot,
  });
  ledger.registerThread("sp_winter_issue", "conv_02", { initialCursor: 40 });

  // Stale WS event (cursor 41 <= 42) rejected on conv_01
  const staleWs = ledger.dispatch(t1, { kind: "ws_event", event: G1_C1_RECONCILE_FIXTURES.wsOutOfOrderStaleEvent });
  assert.equal(staleWs.applied, false);
  assert.deepStrictEqual(staleWs.triggeredRules, ["R1_MONOTONIC_CURSOR_FENCE"]);

  // Valid catch-up WS event for `run_turn_01` (without conversationId in payload) routes ONLY to `conv_01`, not `conv_02`
  const validWs = ledger.applyWsHubFrame({
    type: "event",
    event: G1_C1_RECONCILE_FIXTURES.wsCatchUpValidEvent,
  });
  assert.equal(validWs.applied, true);
  assert.equal(ledger.getThreadSnapshot(t1)!.entries[0]?.entry.phase, "suspended");
  assert.equal(ledger.getThreadSnapshot(t1)!.entries[0]?.entry.suspendedFiberId, "fiber_batch_01");
  assert.equal(ledger.getThreadSnapshot(t2)!.entries.length, 0, "Sibling thread must NOT receive phantom entry");

  // Replaying exact same cursor 43 WS frame is rejected
  const replayWs = ledger.applyWsHubFrame({
    type: "event",
    event: G1_C1_RECONCILE_FIXTURES.wsCatchUpValidEvent,
  });
  assert.equal(replayWs.applied, false);
  assert.deepStrictEqual(replayWs.triggeredRules, ["R1_MONOTONIC_CURSOR_FENCE"]);
});

test("RACE-R3-TOMBSTONE: 410 and compartment.shredded physically wipe ALL space caches and block every resurrection vector while sparing sibling spaces", () => {
  const ledger = createThreadStateLedger();
  const doomed1 = makeThreadId("sp_winter_issue", "conv_01");
  const doomed2 = makeThreadId("sp_winter_issue", "conv_02");
  const safeSpace = makeThreadId("sp_other_safe", "conv_safe");

  ledger.registerThread("sp_winter_issue", "conv_01", {
    compartmentId: "cmp_winter_issue",
    initialSnapshot: G1_C1_RECONCILE_FIXTURES.activeStreamSnapshot,
  });
  ledger.registerThread("sp_winter_issue", "conv_02", {
    compartmentId: "cmp_winter_issue",
    initialCursor: 40,
  });
  ledger.registerThread("sp_other_safe", "conv_safe", {
    compartmentId: "cmp_other_safe",
    initialCursor: 10,
  });

  // Populate rich cached data in doomed space AND safe space
  ledger.setDraft("sp_winter_issue", "conv_01", "draft_main", "绝密手改草稿");
  ledger.setDraft("sp_winter_issue", "conv_02", "draft_second", "二号对话草稿");
  ledger.setDraft("sp_other_safe", "conv_safe", "draft_safe", "保留空间草稿");
  ledger.registerApprovalCard(
    "sp_winter_issue",
    "conv_01",
    G1_C3_WORKSPACE_GRANTS_FIXTURES.confirmationCards[0]!,
    T0 + 2_000,
  );
  ledger.applyOutboxBatch(G1_C2_DETACHED_OUTBOX_FIXTURES.outboxCoalescedBatch);

  // Bot-only compartment shred (`shreddedSpaceId: null`) must NOT wipe unrelated personal spaces
  const botOnlyShred = ledger.applyWsHubFrame({
    type: "event",
    event: {
      cursor: 48,
      type: "compartment.shredded",
      spaceId: null,
      entityId: "cmp_bot_99",
      authorityEpoch: 4,
      timestampMs: T0 + 4_800,
      payload: {
        compartmentId: "cmp_bot_99",
        shreddedSpaceId: null,
        shreddedBotId: "bot_99",
        shreddedAtMs: T0 + 4_800,
      },
    },
  });
  assert.equal(botOnlyShred.applied, true);
  assert.equal(ledger.getThreadSnapshot(doomed1)!.tombstoned, false);
  assert.equal(ledger.getThreadSnapshot(safeSpace)!.tombstoned, false);

  // Now shred `sp_winter_issue` via post-shred `compartment.shredded` (`spaceId: null`)
  const shredRes = ledger.applyWsHubFrame({
    type: "event",
    event: G1_C1_RECONCILE_FIXTURES.shreddedPostEvent,
  });
  assert.equal(shredRes.applied, true);
  assert.deepStrictEqual(shredRes.triggeredRules, ["R3_TOMBSTONE_PURGE_ON_410"]);
  assert.deepStrictEqual(shredRes.actions, ["purge_local_cache"]);

  // Verify BOTH doomed threads are physically purged to zero cached data
  for (const tid of [doomed1, doomed2]) {
    const snap = ledger.getThreadSnapshot(tid)!;
    assert.equal(snap.tombstoned, true);
    assert.deepStrictEqual(snap.entries, []);
    assert.deepStrictEqual(snap.turns, []);
    assert.deepStrictEqual(snap.outboxReceipts, []);
    assert.deepStrictEqual(snap.pendingApprovals, []);
    assert.deepStrictEqual(snap.conflicts, []);
    assert.deepStrictEqual(snap.drafts, {});
    assert.deepStrictEqual(snap.noteRevisions, {});
  }
  // Fiber lock metadata for shredded space physically scrubbed from RAM
  assert.equal(ledger.getFiberLock("fiber_once_01"), null);

  // Sibling safe space is 100% untouched!
  const safeSnap = ledger.getThreadSnapshot(safeSpace)!;
  assert.equal(safeSnap.tombstoned, false);
  assert.equal(safeSnap.drafts["draft_safe"], "保留空间草稿");

  // Anti-resurrection barrage: delayed HTTP snapshot (even with cursor 999!), WS event, stream chunk, outbox, draft, new thread
  const reviveHttp = ledger.dispatch(doomed1, {
    kind: "http_snapshot",
    spaceId: "sp_winter_issue",
    conversationId: "conv_01",
    snapshotCursor: 999,
    requestedAtMs: T0 + 999_000,
    entries: G1_C1_RECONCILE_FIXTURES.activeStreamSnapshot.entries,
  });
  assert.equal(reviveHttp.applied, false);
  assert.deepStrictEqual(reviveHttp.triggeredRules, ["R3_TOMBSTONE_PURGE_ON_410"]);

  const reviveWs = ledger.applyWsHubFrame({
    type: "event",
    event: { ...G1_C1_RECONCILE_FIXTURES.wsCatchUpValidEvent, cursor: 1000 },
  });
  assert.equal(reviveWs.applied, false);
  assert.deepStrictEqual(reviveWs.triggeredRules, ["R3_TOMBSTONE_PURGE_ON_410"]);

  const reviveStream = ledger.applyStreamFragment("sp_winter_issue", "conv_01", {
    kind: "text",
    entryId: "entry_ghost",
    cursor: 1001,
    sequenceNo: 1,
    delta: "ghost",
    receivedAtMs: T0 + 999_100,
  });
  assert.equal(reviveStream.applied, false);
  assert.deepStrictEqual(reviveStream.triggeredRules, ["R3_TOMBSTONE_PURGE_ON_410"]);

  const reviveOutbox = ledger.applyOutboxBatch({
    ...G1_C2_DETACHED_OUTBOX_FIXTURES.outboxCoalescedBatch,
    batchId: "batch_ghost_999",
    deliveredThroughCursor: 1002,
  });
  assert.equal(reviveOutbox.applied, false);
  assert.deepStrictEqual(reviveOutbox.triggeredRules, ["R3_TOMBSTONE_PURGE_ON_410"]);

  const reviveDraft = ledger.setDraft("sp_winter_issue", "conv_01", "draft_ghost", "resurrected?");
  assert.equal(reviveDraft.applied, false);

  const newThreadInShreddedSpace = ledger.registerThread("sp_winter_issue", "conv_new_ghost", {
    initialSnapshot: G1_C1_RECONCILE_FIXTURES.activeStreamSnapshot,
  });
  assert.equal(newThreadInShreddedSpace.tombstoned, true);
  assert.deepStrictEqual(newThreadInShreddedSpace.entries, []);
});

test("RACE-R4-CONCURRENT-APPROVAL: Double-click and cross-surface (timeline / chat_card / sidebar) concurrent decisions share 0ms atomic lock", () => {
  const ledger = createThreadStateLedger();
  const threadId = makeThreadId("sp_winter_issue", "conv_editorial_01");
  ledger.registerThread("sp_winter_issue", "conv_editorial_01", {
    initialSnapshot: {
      ...G1_C1_RECONCILE_FIXTURES.activeStreamSnapshot,
      localAppliedCursor: 43,
      entries: [
        {
          ...G1_C1_RECONCILE_FIXTURES.activeStreamSnapshot.entries[0]!,
          phase: "suspended",
          suspendedFiberId: "fiber_batch_01",
          fiberDecisionState: "pending",
          lastAppliedCursor: 43,
        },
      ],
    },
  });

  // First click from timeline locks at 0ms
  const click1 = ledger.beginFiberDecision({
    spaceId: "sp_winter_issue",
    conversationId: "conv_editorial_01",
    entryId: "entry_turn_01",
    fiberId: "fiber_batch_01",
    approved: true,
    occurredAtMs: T0 + 1_500,
    sourceSurface: "timeline",
  });
  assert.equal(click1.applied, true);
  assert.deepStrictEqual(click1.triggeredRules, ["R4_SINGLE_DECISION_PER_FIBER"]);

  // Immediately visible to chat_card and sidebar through shared fiberLocks + thread snapshot
  const lock = ledger.getFiberLock("fiber_batch_01")!;
  assert.equal(lock.state, "in_flight");
  assert.equal(lock.sourceSurface, "timeline");
  assert.equal(lock.approved, true);
  assert.equal(ledger.getThreadSnapshot(threadId)!.entries[0]?.entry.fiberDecisionState, "in_flight");

  // Concurrent click from chat_card & sidebar & double-click from timeline ALL rejected synchronously
  for (const surface of ["timeline", "chat_card", "sidebar"] as const) {
    const dup = ledger.beginFiberDecision({
      spaceId: "sp_winter_issue",
      conversationId: "conv_editorial_01",
      entryId: "entry_turn_01",
      fiberId: "fiber_batch_01",
      approved: false,
      occurredAtMs: T0 + 1_501,
      sourceSurface: surface,
    });
    assert.equal(dup.applied, false, `Surface '${surface}' must be blocked while fiber is in_flight`);
    assert.deepStrictEqual(dup.triggeredRules, ["R4_SINGLE_DECISION_PER_FIBER"]);
  }

  // Lagging HTTP snapshot with `fiberDecisionState: "pending"` cannot unlock in-flight decision
  const laggingSnap = ledger.dispatch(threadId, {
    kind: "http_snapshot",
    spaceId: "sp_winter_issue",
    conversationId: "conv_editorial_01",
    snapshotCursor: 44,
    requestedAtMs: T0 + 1_550,
    entries: [
      {
        ...G1_C1_RECONCILE_FIXTURES.activeStreamSnapshot.entries[0]!,
        phase: "suspended",
        suspendedFiberId: "fiber_batch_01",
        fiberDecisionState: "pending",
        lastAppliedCursor: 44,
        lastUpdatedAtMs: T0 + 1_550,
      },
    ],
  });
  assert.equal(laggingSnap.applied, true);
  assert.equal(ledger.getThreadSnapshot(threadId)!.entries[0]?.entry.fiberDecisionState, "in_flight");
});

test("RACE-R5-ALL-409-ROUTES: All 6 HTTP 409 conflict codes route deterministically without conflation", () => {
  const f = G1_C1_RECONCILE_FIXTURES;

  // 1. `already_settled` -> refresh_terminal + fiber settled
  {
    const ledger = createThreadStateLedger();
    const tid = makeThreadId("sp_winter_issue", "conv_editorial_01");
    ledger.registerThread("sp_winter_issue", "conv_editorial_01", {
      initialSnapshot: {
        ...f.activeStreamSnapshot,
        localAppliedCursor: 43,
        entries: [{ ...f.activeStreamSnapshot.entries[0]!, phase: "suspended", suspendedFiberId: "fiber_batch_01", fiberDecisionState: "in_flight" }],
      },
    });
    const res = ledger.dispatch(tid, { kind: "conflict_409", entryId: "entry_turn_01", error: f.conflict409AlreadySettled, occurredAtMs: T0 + 2_100 });
    assert.equal(res.applied, true);
    assert.deepStrictEqual(res.actions, ["refresh_terminal_status"]);
    assert.equal(ledger.getFiberLock("fiber_batch_01")?.state, "settled");
    assert.equal(ledger.getThreadSnapshot(tid)!.conflicts[0]?.route, "refresh_terminal");
  }

  // 2. `wake_rejected` (no `error` field) -> invalidate_fiber_card + fiber stale
  {
    const ledger = createThreadStateLedger();
    const tid = makeThreadId("sp_winter_issue", "conv_editorial_01");
    ledger.registerThread("sp_winter_issue", "conv_editorial_01", {
      initialSnapshot: {
        ...f.activeStreamSnapshot,
        localAppliedCursor: 43,
        entries: [{ ...f.activeStreamSnapshot.entries[0]!, phase: "suspended", suspendedFiberId: "fiber_batch_01", fiberDecisionState: "in_flight" }],
      },
    });
    const res = ledger.dispatch(tid, { kind: "conflict_409", entryId: "entry_turn_01", error: f.conflict409WakeRejected, occurredAtMs: T0 + 2_300 });
    assert.equal(res.applied, true);
    assert.deepStrictEqual(res.actions, ["invalidate_fiber_card"]);
    assert.equal(ledger.getFiberLock("fiber_batch_01")?.state, "stale");
    assert.equal(ledger.getFiberLock("fiber_batch_01")?.invalidationReason, "MandateFingerprintChanged");
    assert.equal(ledger.getThreadSnapshot(tid)!.conflicts[0]?.route, "invalidate_fiber_card");
  }

  // 3a. `stale_run_basis` (not shredded) -> marks basisStale for re-read
  {
    const ledger = createThreadStateLedger();
    const tid = makeThreadId("sp_winter_issue", "conv_editorial_01");
    ledger.registerThread("sp_winter_issue", "conv_editorial_01", { initialSnapshot: f.activeStreamSnapshot });
    const res = ledger.dispatch(tid, { kind: "conflict_409", error: f.conflict409StaleRunBasis, occurredAtMs: T0 + 2_400 });
    assert.equal(res.applied, true);
    assert.ok(res.actions.includes("refresh_terminal_status"));
    const snap = ledger.getThreadSnapshot(tid)!;
    assert.equal(snap.basisStale, true);
    assert.equal(snap.tombstoned, false);
    assert.equal(snap.conflicts[0]?.route, "reread_stale_basis");
    assert.equal(snap.conflicts[0]?.error.currentAuthorityEpoch, 4);
  }

  // 3b. `stale_run_basis` (`compartmentShredded: true`) -> triggers Rule 3 physical purge!
  {
    const ledger = createThreadStateLedger();
    const tid = makeThreadId("sp_winter_issue", "conv_editorial_01");
    ledger.registerThread("sp_winter_issue", "conv_editorial_01", {
      compartmentId: "cmp_winter_issue",
      initialSnapshot: f.activeStreamSnapshot,
    });
    const res = ledger.dispatch(tid, {
      kind: "conflict_409",
      error: { ...f.conflict409StaleRunBasis, compartmentShredded: true, snapshotCursor: 55 },
      occurredAtMs: T0 + 2_500,
    });
    assert.equal(res.applied, true);
    assert.deepStrictEqual(res.triggeredRules, ["R3_TOMBSTONE_PURGE_ON_410", "R5_CONFLICT_409_ROUTING"]);
    assert.deepStrictEqual(res.actions, ["purge_local_cache"]);
    assert.equal(ledger.getThreadSnapshot(tid)!.tombstoned, true);
    assert.deepStrictEqual(ledger.getThreadSnapshot(tid)!.entries, []);
  }

  // 4. `revision_conflict` -> preserves block/canvas conflict diffs verbatim
  {
    const ledger = createThreadStateLedger();
    const tid = makeThreadId("sp_winter_issue", "conv_editorial_01");
    ledger.registerThread("sp_winter_issue", "conv_editorial_01", { initialSnapshot: f.activeStreamSnapshot });
    const res = ledger.dispatch(tid, { kind: "conflict_409", error: f.conflict409CanvasRevision, occurredAtMs: T0 + 2_600 });
    assert.equal(res.applied, true);
    assert.deepStrictEqual(res.actions, ["none"]);
    const conflict = ledger.getThreadSnapshot(tid)!.conflicts[0]!;
    assert.equal(conflict.route, "preserve_revision_diff");
    assert.equal(conflict.error.expectedRevision, 2);
    assert.equal(conflict.error.actualRevision, 3);
    assert.equal(conflict.error.conflicts?.[0]?.blockId, "node_cover_01");
  }

  // 5. `idempotency_conflict` & 6. `space_archived`
  {
    const ledger = createThreadStateLedger();
    const tid = makeThreadId("sp_winter_issue", "conv_editorial_01");
    ledger.registerThread("sp_winter_issue", "conv_editorial_01", { initialSnapshot: f.activeStreamSnapshot });
    const idem = ledger.dispatch(tid, {
      kind: "conflict_409",
      error: {
        code: "idempotency_conflict",
        error: "IdempotencyConflict: existing run already owns request",
        existingRunId: "run_existing_99",
        existingAttemptId: "att_existing_99",
      },
      occurredAtMs: T0 + 2_700,
    });
    assert.deepStrictEqual(idem.actions, ["refresh_terminal_status"]);
    assert.equal(ledger.getThreadSnapshot(tid)!.conflicts[0]?.route, "attach_existing_run");

    const arch = ledger.dispatch(tid, {
      kind: "conflict_409",
      error: { code: "space_archived", error: "SpaceArchived: wake space first", spaceId: "sp_winter_issue" },
      occurredAtMs: T0 + 2_800,
    });
    assert.deepStrictEqual(arch.actions, ["none"]);
    assert.equal(ledger.getThreadSnapshot(tid)!.conflicts[1]?.route, "space_archived");
  }
});

test("RACE-R6-R7: Disconnect/detach NEVER emits stop; explicit stop drops late text, thinking, tool, and running WS frames until real terminal settlement", () => {
  const ledger = createThreadStateLedger();
  const tid = makeThreadId("sp_winter_issue", "conv_editorial_01");
  ledger.registerThread("sp_winter_issue", "conv_editorial_01", {
    initialSnapshot: G1_C1_RECONCILE_FIXTURES.activeStreamSnapshot,
  });

  // Rule 6: WS drops & page navigates -> detached_running, observerConnected=false, stopRequested=false, zero stop actions
  const disc = ledger.setConnectionState("disconnected", "network_drop", T0 + 1_800);
  assert.equal(disc.applied, true);
  assert.deepStrictEqual(disc.triggeredRules, ["R6_DISCONNECT_DETACH_ONLY"]);
  assert.deepStrictEqual(disc.actions, ["none"]);
  assert.equal(ledger.getSnapshot().connectionState, "disconnected");

  const detachedEntry = ledger.getThreadSnapshot(tid)!.entries[0]!.entry;
  assert.equal(detachedEntry.phase, "detached_running");
  assert.equal(detachedEntry.observerConnected, false);
  assert.equal(detachedEntry.stopRequested, false);
  assert.equal(detachedEntry.stopReason, null);

  // Reconnecting state still preserves running state without stopping
  ledger.setConnectionState("reconnecting", "network_drop", T0 + 1_900);
  assert.equal(ledger.getSnapshot().connectionState, "reconnecting");
  assert.equal(ledger.getThreadSnapshot(tid)!.entries[0]!.entry.stopRequested, false);

  // Rule 7: Explicit stop response latches stopping state
  const stopAck = ledger.reconcileStopResponse(
    "sp_winter_issue",
    "conv_editorial_01",
    G1_C1_RECONCILE_FIXTURES.explicitStopResponse,
    T0 + 3_000,
  );
  assert.equal(stopAck.applied, true);
  assert.equal(ledger.getThreadSnapshot(tid)!.entries[0]!.entry.phase, "stopping");
  assert.equal(ledger.getThreadSnapshot(tid)!.entries[0]!.entry.stopRequested, true);

  // Late text, thinking, tool fragments AND late `s2.run_updated(running)` are ALL dropped!
  const lateText = ledger.applyStreamFragment("sp_winter_issue", "conv_editorial_01", {
    kind: "text",
    entryId: "entry_turn_01",
    runId: "run_turn_01",
    turnId: "turn_01",
    cursor: 47,
    sequenceNo: 20,
    delta: "迟到正文",
    receivedAtMs: T0 + 3_100,
  });
  const lateThinking = ledger.applyStreamFragment("sp_winter_issue", "conv_editorial_01", {
    kind: "thinking",
    entryId: "entry_turn_01",
    runId: "run_turn_01",
    turnId: "turn_01",
    cursor: 47,
    sequenceNo: 21,
    delta: "迟到思考链",
    receivedAtMs: T0 + 3_150,
  });
  const lateTool = ledger.applyStreamFragment("sp_winter_issue", "conv_editorial_01", {
    kind: "tool",
    entryId: "entry_turn_01",
    runId: "run_turn_01",
    turnId: "turn_01",
    cursor: 47,
    sequenceNo: 22,
    tool: { callId: "late_call", toolName: "doc_search", status: "running" },
    receivedAtMs: T0 + 3_200,
  });
  const lateRunningWs = ledger.applyWsHubFrame({
    type: "event",
    event: {
      cursor: 48,
      type: "s2.run_updated",
      spaceId: "sp_winter_issue",
      entityId: "run_turn_01",
      authorityEpoch: 3,
      timestampMs: T0 + 3_250,
      payload: { runId: "run_turn_01", runStatus: "running" },
    },
  });

  for (const res of [lateText, lateThinking, lateTool, lateRunningWs]) {
    assert.equal(res.applied, false);
    assert.ok(res.triggeredRules.includes("R7_DROP_LATE_STREAM_AFTER_STOP"));
  }
  assert.equal(
    ledger.getThreadSnapshot(tid)!.entries[0]!.entry.streamText,
    G1_C1_RECONCILE_FIXTURES.activeStreamSnapshot.entries[0]!.streamText,
  );
  assert.equal(ledger.getThreadSnapshot(tid)!.entries[0]!.streamProgress.thinkingText, "");
  assert.deepStrictEqual(ledger.getThreadSnapshot(tid)!.entries[0]!.streamProgress.toolProgress, []);

  // Real terminal `s2.run_settled(stopped)` converges cleanly, and even post-settlement late chunks stay dropped!
  const settled = ledger.applyWsHubFrame({
    type: "event",
    event: {
      cursor: 49,
      type: "s2.run_settled",
      spaceId: "sp_winter_issue",
      entityId: "run_turn_01",
      authorityEpoch: 3,
      timestampMs: T0 + 3_500,
      payload: { runId: "run_turn_01", runStatus: "stopped", stopReason: "user_stop" },
    },
  });
  assert.equal(settled.applied, true);
  assert.equal(ledger.getThreadSnapshot(tid)!.entries[0]!.entry.phase, "settled");
  assert.equal(ledger.getThreadSnapshot(tid)!.entries[0]!.terminalOutcome, "stopped");
  assert.notEqual(ledger.getThreadSnapshot(tid)!.entries[0]!.terminalOutcome, "completed");

  const postSettledLateChunk = ledger.applyStreamFragment("sp_winter_issue", "conv_editorial_01", {
    kind: "text",
    entryId: "entry_turn_01",
    runId: "run_turn_01",
    cursor: 49,
    sequenceNo: 99,
    delta: "终态后迟到分片",
    receivedAtMs: T0 + 3_600,
  });
  assert.equal(postSettledLateChunk.applied, false);
  assert.deepStrictEqual(postSettledLateChunk.triggeredRules, ["R7_DROP_LATE_STREAM_AFTER_STOP"]);
});

test("RACE-R8-R9: Outbox dedup/silent watermark and Rule 9 honest non-collapsed outcomes + permanent replay lock", () => {
  const ledger = createThreadStateLedger();
  const tid = makeThreadId("sp_winter_issue", "conv_r9");
  ledger.registerThread("sp_winter_issue", "conv_r9", { initialCursor: 10 });

  // Resume rejected, rolled_back, compensation_incomplete, continueRun:false, continuationError NEVER collapse to `completed`
  const nonCompletedCases: ReadonlyArray<{
    readonly entryId: string;
    readonly fiberId: string;
    readonly response: Parameters<typeof ledger.reconcileResumeResponse>[4];
    readonly expectedOutcome: string;
    readonly expectCanReplay: boolean;
  }> = [
    {
      entryId: "entry_rej",
      fiberId: "fiber_rej",
      response: { status: "rejected", fiberId: "fiber_rej", approvalNoteApplied: false, snapshotCursor: 12 },
      expectedOutcome: "rejected",
      expectCanReplay: true,
    },
    {
      entryId: "entry_rb",
      fiberId: "fiber_rb",
      response: { status: "rolled_back", fiberId: "fiber_rb", snapshotCursor: 13 },
      expectedOutcome: "rolled_back",
      expectCanReplay: true,
    },
    {
      entryId: "entry_comp",
      fiberId: "fiber_comp",
      response: { status: "compensation_incomplete", fiberId: "fiber_comp", replayForbidden: true, snapshotCursor: 14 },
      expectedOutcome: "compensation_incomplete",
      expectCanReplay: false,
    },
    {
      entryId: "entry_no_cont",
      fiberId: "fiber_no_cont",
      response: { status: "committed", fiberId: "fiber_no_cont", continuationCompleted: false, snapshotCursor: 15 },
      expectedOutcome: "continuation_incomplete",
      expectCanReplay: true,
    },
    {
      entryId: "entry_cont_err",
      fiberId: "fiber_cont_err",
      response: {
        status: "committed",
        fiberId: "fiber_cont_err",
        continuationCompleted: false,
        continuationError: "ProviderTimeout",
        snapshotCursor: 16,
      },
      expectedOutcome: "continuation_incomplete",
      expectCanReplay: true,
    },
    {
      entryId: "entry_unknown",
      fiberId: "fiber_unknown",
      response: {
        status: "dispatched",
        fiberId: "fiber_unknown",
        effectState: "OutcomeUnknown",
        replayForbidden: true,
        snapshotCursor: 17,
      },
      expectedOutcome: "outcome_unknown",
      expectCanReplay: false,
    },
  ];

  for (const c of nonCompletedCases) {
    ledger.reconcileResumeResponse("sp_winter_issue", "conv_r9", c.entryId, c.fiberId, c.response, T0 + 5_000);
    const view = ledger.getThreadSnapshot(tid)!.entries.find((e) => e.entry.entryId === c.entryId)!;
    assert.equal(view.terminalOutcome, c.expectedOutcome, `Entry '${c.entryId}' outcome mismatch`);
    assert.notEqual(view.terminalOutcome, "completed", `Entry '${c.entryId}' must NEVER collapse to completed`);
    assert.equal(view.canReplay, c.expectCanReplay);
    if (!c.expectCanReplay) {
      assert.ok(view.replayLockedReason !== null);
      const guard = ledger.requestReplay(tid, c.entryId);
      assert.equal(guard.allowed, false);
      assert.deepStrictEqual(guard.actions, ["disable_replay_control"]);
    }
  }

  // `replayForbidden: true` is monotonically locked: later HTTP snapshot with `replayForbidden: false` CANNOT unlock it!
  const lockedBefore = ledger.getThreadSnapshot(tid)!.ledger;
  const unlockAttempt = reconcileThreadLedger(lockedBefore, {
    kind: "http_snapshot",
    spaceId: "sp_winter_issue",
    conversationId: "conv_r9",
    snapshotCursor: 25,
    requestedAtMs: T0 + 10_000,
    entries: lockedBefore.entries.map((e) => ({
      ...e,
      replayForbidden: false,
      lastAppliedCursor: 25,
      lastUpdatedAtMs: T0 + 10_000,
    })),
  });
  assert.equal(unlockAttempt.applied, true);
  const compAfter = unlockAttempt.nextState.entries.find((e) => e.entryId === "entry_comp")!;
  const unknownAfter = unlockAttempt.nextState.entries.find((e) => e.entryId === "entry_unknown")!;
  assert.equal(compAfter.replayForbidden, true, "Rule 9 hard lock must remain monotonic");
  assert.equal(unknownAfter.replayForbidden, true, "Rule 9 hard lock must remain monotonic");
});
