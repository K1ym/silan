import assert from "node:assert/strict";
import test from "node:test";
import {
  THREAD_LEDGER_RULE_IDS,
  ThreadLedgerEventSchema,
  ThreadLedgerReconcileResultSchema,
  ThreadLedgerSnapshotSchema,
} from "@silan/contracts";
import {
  G1_C1_RECONCILE_FIXTURES,
  G1_C2_DETACHED_OUTBOX_FIXTURES,
  G1_C3_WORKSPACE_GRANTS_FIXTURES,
  G1_C4_NOTE_SURFACE_FIXTURES,
  G1_FIXTURE_T0,
} from "@silan/contracts/fixtures";
import {
  createThreadStateLedger,
  makeThreadId,
  reconcileThreadLedger,
} from "../src/state/index.ts";

const ALL_EVENT_KINDS = [
  "conflict_409",
  "explicit_stop",
  "fiber_decision_started",
  "http_snapshot",
  "observer_detached",
  "outbox_batch",
  "shredded_410",
  "stream_chunk",
  "ws_event",
] as const;

test("G1-GOLDEN-MATRIX: All 11 G1_C1_RECONCILE_FIXTURES golden cases pass byte-for-byte covering 9/9 rules and 9/9 event kinds", () => {
  const { goldenCases } = G1_C1_RECONCILE_FIXTURES;
  assert.ok(goldenCases.length >= 11, `Expected at least 11 golden cases, got ${goldenCases.length}`);

  const seenRules = new Set<string>();
  const seenKinds = new Set<string>();

  for (const golden of goldenCases) {
    // Validate input/expected fixture contracts first (fail-closed)
    ThreadLedgerSnapshotSchema.parse(golden.initialState);
    ThreadLedgerEventSchema.parse(golden.event);
    ThreadLedgerReconcileResultSchema.parse(golden.expectedResult);

    const actual = reconcileThreadLedger(golden.initialState, golden.event);
    ThreadLedgerReconcileResultSchema.parse(actual);

    assert.deepStrictEqual(
      actual,
      golden.expectedResult,
      `Golden case '${golden.id}' diverged from frozen G1 expectation`,
    );

    if (!golden.expectedResult.applied) {
      assert.equal(
        actual.nextState,
        golden.initialState,
        `Golden case '${golden.id}' rejected event must preserve referential identity of nextState`,
      );
    }

    seenKinds.add(golden.event.kind);
    for (const rule of actual.triggeredRules) seenRules.add(rule);
  }

  assert.deepStrictEqual([...seenKinds].sort(), [...ALL_EVENT_KINDS]);
  assert.deepStrictEqual([...seenRules].sort(), [...THREAD_LEDGER_RULE_IDS].sort());
});

test("G1-GOLDEN-STORE: All 11 golden cases also reconcile identically through createThreadStateLedger().dispatch()", () => {
  for (const golden of G1_C1_RECONCILE_FIXTURES.goldenCases) {
    const ledger = createThreadStateLedger();
    const threadId = makeThreadId(golden.initialState.spaceId, golden.initialState.conversationId);
    ledger.registerThread(golden.initialState.spaceId, golden.initialState.conversationId, {
      initialSnapshot: golden.initialState,
    });

    const actual = ledger.dispatch(threadId, golden.event);
    assert.deepStrictEqual(actual, golden.expectedResult, `Store dispatch mismatch on '${golden.id}'`);

    const threadSnap = ledger.getThreadSnapshot(threadId);
    assert.ok(threadSnap !== null);
    assert.deepStrictEqual(threadSnap.ledger, golden.expectedResult.nextState);
  }
});

test("G1-C2-FIXTURES: Completed run, complex PyramidSummary (no 450-char cap), coalesced/immediate/suppressed Outbox, resume with note, and interrupted restart reconcile strictly", () => {
  const f = G1_C2_DETACHED_OUTBOX_FIXTURES;
  const ledger = createThreadStateLedger();
  const threadId = makeThreadId("sp_winter_issue", "conv_editorial_01");

  // 1. Conversation turns snapshot containing both completed run and interrupted restart run
  const convRes = ledger.reconcileConversationTurns(f.conversationTurnsSnapshot, G1_FIXTURE_T0 + 150_000);
  assert.equal(convRes.applied, true);
  assert.ok(convRes.triggeredRules.includes("R9_NO_BLIND_REPLAY_ON_INTERRUPTED"));
  assert.ok(convRes.actions.includes("disable_replay_control"));

  const snap1 = ledger.getThreadSnapshot(threadId)!;
  assert.equal(snap1.turns.length, 1);
  assert.equal(snap1.ledger.localAppliedCursor, 70);

  const completedEntry = snap1.entries.find((e) => e.entry.runId === "run_turn_02")!;
  assert.equal(completedEntry.terminalOutcome, "completed");
  assert.equal(completedEntry.canReplay, true);
  assert.equal(completedEntry.replayLockedReason, null);
  assert.equal(completedEntry.twoLineReceipt?.actionLine, f.completedRunView.twoLineReceipt?.actionLine);
  assert.deepStrictEqual(completedEntry.pyramidSummary, f.complexPyramidSummary);
  assert.equal(completedEntry.touchedNotes[0]?.noteId, "note_winter_01");

  const interruptedEntry = snap1.entries.find((e) => e.entry.runId === "run_turn_05")!;
  assert.equal(interruptedEntry.entry.replayForbidden, true);
  assert.equal(interruptedEntry.canReplay, false);
  assert.equal(interruptedEntry.replayLockedReason, "outcome_unknown");
  assert.equal(interruptedEntry.terminalOutcome, "outcome_unknown");
  assert.notEqual(interruptedEntry.terminalOutcome, "completed");
  assert.equal(interruptedEntry.costState, "unsettled");
  assert.deepStrictEqual(interruptedEntry.unknownEffectIds, ["eff_file_write_05"]);

  const replayCheck = ledger.requestReplay(threadId, "run_turn_05");
  assert.equal(replayCheck.allowed, false);
  assert.equal(replayCheck.reason, "outcome_unknown");
  assert.deepStrictEqual(replayCheck.triggeredRules, ["R9_NO_BLIND_REPLAY_ON_INTERRUPTED"]);
  assert.deepStrictEqual(replayCheck.actions, ["disable_replay_control"]);

  // 2. Coalesced Outbox batch + idempotent replay
  const outbox1 = ledger.applyOutboxBatch(f.outboxCoalescedBatch);
  assert.equal(outbox1.applied, true);
  assert.deepStrictEqual(outbox1.triggeredRules, ["R8_IDEMPOTENT_OUTBOX_MERGE"]);
  assert.equal(ledger.getThreadSnapshot(threadId)!.outboxReceipts.length, 2);

  const outbox1Dup = ledger.applyOutboxBatch(f.outboxCoalescedBatch);
  assert.equal(outbox1Dup.applied, false);
  assert.equal(ledger.getThreadSnapshot(threadId)!.outboxReceipts.length, 2);

  // 3. Immediate approval Outbox batch bypasses 60s coalescing (0ms) and attaches 4-tier horizon
  const imm = ledger.applyOutboxBatch(f.outboxImmediateApprovalBatch);
  assert.equal(imm.applied, true);
  assert.ok(imm.actions.includes("surface_immediate_approval"));
  const approvalLock = ledger.getFiberLock("fiber_confirm_04");
  assert.ok(approvalLock !== null);
  assert.equal(approvalLock.state, "pending");
  assert.equal(approvalLock.cardMeta?.approvalHorizon.kind, "irreversible_immediate");

  // 4. Suppressed no-new-finding cursor silently advances watermark without adding noisy receipt cards
  const beforeCount = ledger.getThreadSnapshot(threadId)!.outboxReceipts.length;
  const sup = ledger.applyOutboxCursor(f.outboxSuppressedCursor);
  assert.equal(sup.applied, true);
  assert.deepStrictEqual(sup.actions, ["none"]);
  const afterSnap = ledger.getThreadSnapshot(threadId)!;
  assert.equal(afterSnap.outboxReceipts.length, beforeCount);
  assert.equal(afterSnap.ledger.deliveredOutboxThroughCursor, 68);

  // 5. Resume response with honest `approvalNoteApplied: true`
  const resumeRes = ledger.reconcileResumeResponse(
    "sp_winter_issue",
    "conv_editorial_01",
    completedEntry.entry.entryId,
    "fiber_batch_02",
    f.resumeResponseWithNote,
    G1_FIXTURE_T0 + 160_000,
  );
  assert.equal(resumeRes.applied, true);
  const resumedEntry = ledger
    .getThreadSnapshot(threadId)!
    .entries.find((e) => e.entry.entryId === completedEntry.entry.entryId)!;
  assert.equal(resumedEntry.approvalNoteApplied, true);
});

test("G1-C3-C4-FIXTURES: 4-tier confirmation cards, C3 revoke staling, note.updated, and baseRevision 409 diff preservation", () => {
  const c3 = G1_C3_WORKSPACE_GRANTS_FIXTURES;
  const c4 = G1_C4_NOTE_SURFACE_FIXTURES;
  const ledger = createThreadStateLedger();
  const threadId = makeThreadId("sp_winter_issue", "conv_editorial_01");
  ledger.registerThread("sp_winter_issue", "conv_editorial_01", { initialCursor: 60 });

  // Register all 4 confirmation card tiers (once_this_turn, finite, until_revoked, irreversible_immediate)
  for (const card of c3.confirmationCards) {
    const res = ledger.registerApprovalCard("sp_winter_issue", "conv_editorial_01", card, G1_FIXTURE_T0 + 1_000);
    assert.equal(res.applied, true);
    const lock = ledger.getFiberLock(card.fiberId);
    assert.equal(lock?.cardMeta?.approvalHorizon.kind, card.approvalHorizon.kind);
  }
  assert.equal(ledger.getThreadSnapshot(threadId)!.pendingApprovals.length, 4);

  // Register an old card that C3 grant revocation will stale
  ledger.registerApprovalCard(
    "sp_winter_issue",
    "conv_editorial_01",
    { ...c3.confirmationCards[0]!, fiberId: "fiber_old_card_01" },
    G1_FIXTURE_T0 + 1_100,
  );
  assert.equal(ledger.getFiberLock("fiber_old_card_01")?.state, "pending");

  // Reconcile C3 revoke resume response -> stales `fiber_old_card_01` across the store
  const revRes = ledger.reconcileResumeResponse(
    "sp_winter_issue",
    "conv_editorial_01",
    "entry_fiber_revoke_01",
    "fiber_revoke_01",
    c3.revokeResumeResponse,
    G1_FIXTURE_T0 + 82_000,
  );
  assert.equal(revRes.applied, true);
  assert.ok(revRes.actions.includes("invalidate_fiber_card"));
  assert.equal(ledger.getFiberLock("fiber_old_card_01")?.state, "stale");
  assert.equal(ledger.getFiberLock("fiber_old_card_01")?.invalidationReason, "GrantRevoked");

  // Live `note.updated` advances monotonic note revision
  const noteEvRes = ledger.applyWsHubFrame({ type: "event", event: c4.noteUpdatedEvent }, G1_FIXTURE_T0 + 19_000);
  // Note: thread cursor is already 82 from revokeResumeResponse (cursor 82 > 63), so old cursor 63 is fenced by Rule 1!
  assert.equal(noteEvRes.applied, false);
  assert.deepStrictEqual(noteEvRes.triggeredRules, ["R1_MONOTONIC_CURSOR_FENCE"]);

  // Newer note.updated at cursor 85 applies cleanly
  const freshNoteEv = { ...c4.noteUpdatedEvent, cursor: 85 };
  const freshNoteRes = ledger.applyWsHubFrame({ type: "event", event: freshNoteEv }, G1_FIXTURE_T0 + 85_000);
  assert.equal(freshNoteRes.applied, true);
  assert.equal(ledger.getThreadSnapshot(threadId)!.noteRevisions["note_winter_01"]?.revision, 4);

  // Rule 5 `revision_conflict` preserves full `NoteBlockConflictDiff[]` without discarding drafts
  ledger.setDraft("sp_winter_issue", "conv_editorial_01", "note_winter_01", "用户未保存草稿内容");
  const conflictRes = ledger.dispatch(threadId, {
    kind: "conflict_409",
    error: c4.baseRevisionConflict409,
    occurredAtMs: G1_FIXTURE_T0 + 86_000,
  });
  assert.equal(conflictRes.applied, true);
  assert.deepStrictEqual(conflictRes.triggeredRules, ["R5_CONFLICT_409_ROUTING"]);
  const snapAfter = ledger.getThreadSnapshot(threadId)!;
  assert.equal(snapAfter.drafts["note_winter_01"], "用户未保存草稿内容");
  assert.equal(snapAfter.conflicts.length, 1);
  assert.equal(snapAfter.conflicts[0]?.route, "preserve_revision_diff");
  assert.deepStrictEqual(snapAfter.conflicts[0]?.error.conflicts, c4.baseRevisionConflict409.conflicts);
});

test("BROWSER-ISOLATION: Full 9-rule golden suite and reactive ledger execute cleanly with globalThis.Buffer/DOM/storage globals masked", () => {
  const g = globalThis as Record<string, unknown>;
  const maskedKeys = ["Buffer", "window", "document", "localStorage", "sessionStorage"] as const;
  const savedDescriptors = new Map<string, PropertyDescriptor | undefined>();

  try {
    for (const key of maskedKeys) {
      savedDescriptors.set(key, Object.getOwnPropertyDescriptor(g, key));
      Object.defineProperty(g, key, {
        configurable: true,
        enumerable: false,
        get() {
          if (key === "Buffer") return undefined;
          throw new Error(`Forbidden runtime global access: ${key}`);
        },
      });
    }
    assert.equal(g.Buffer, undefined);

    for (const golden of G1_C1_RECONCILE_FIXTURES.goldenCases) {
      const actual = reconcileThreadLedger(golden.initialState, golden.event);
      assert.deepStrictEqual(actual, golden.expectedResult);
    }

    const ledger = createThreadStateLedger();
    ledger.registerThread("sp_winter_issue", "conv_editorial_01", {
      initialSnapshot: G1_C1_RECONCILE_FIXTURES.activeStreamSnapshot,
    });
    const outboxRes = ledger.applyOutboxBatch(G1_C2_DETACHED_OUTBOX_FIXTURES.outboxCoalescedBatch);
    assert.equal(outboxRes.applied, true);
    const shredRes = ledger.applyWsHubFrame({
      type: "event",
      event: G1_C1_RECONCILE_FIXTURES.shreddedPostEvent,
    });
    assert.equal(shredRes.applied, true);
    assert.equal(ledger.getThreadSnapshot(makeThreadId("sp_winter_issue", "conv_editorial_01"))?.tombstoned, true);
  } finally {
    for (const key of maskedKeys) {
      const desc = savedDescriptors.get(key);
      if (desc) {
        Object.defineProperty(g, key, desc);
      } else {
        delete g[key];
      }
    }
  }
});
