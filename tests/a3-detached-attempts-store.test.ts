import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createDaemon } from "../apps/daemon/src/index.ts";
import {
  computeDetachedRequestDigest,
  type DetachedAttemptEffectSummary,
} from "../apps/daemon/src/stores/attempts.ts";
import { DaemonStore } from "../apps/daemon/src/stores/daemon-store.ts";

const BASE_COLUMNS = [
  "attempt_id",
  "run_id",
  "space_id",
  "bot_id",
  "source_compartments_json",
  "handoff_artifact_id",
  "status",
  "dispatched_effect_ids_json",
  "started_at_ms",
  "ended_at_ms",
];

const DETACHED_COLUMNS = [
  "client_request_id",
  "request_digest_sha256",
  "conversation_id",
  "turn_id",
  "owner_actor_id",
  "stop_reason",
  "cost_state",
  "suspended_fiber_id",
  "effect_summary_json",
];

function makeTempDir(t: test.TestContext, prefix = "silan-a3-attempts-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function listAttemptColumns(store: DaemonStore): string[] {
  return (store.getDatabase().prepare(`PRAGMA table_info(executor_attempts)`).all() as Array<{ name: string }>).map(
    (c) => c.name,
  );
}

function listAttemptIndexes(store: DaemonStore): string[] {
  return (store.getDatabase().prepare(`PRAGMA index_list(executor_attempts)`).all() as Array<{ name: string }>)
    .map((i) => i.name)
    .filter((name) => !name.startsWith("sqlite_autoindex_"));
}

test("A3-2a-1 Storage-1: enableDetachedRuns defaults to false with zero ALTER TABLE, zero detached indexes, and fail-closed gates", async (t) => {
  const dir = makeTempDir(t);
  const store = new DaemonStore({ dataDir: dir });
  t.after(() => store.close());

  assert.equal(store.attempts.isDetachedStorageEnabled(), false);
  assert.deepEqual(listAttemptColumns(store), BASE_COLUMNS);
  assert.deepEqual(listAttemptIndexes(store).sort(), ["idx_executor_attempts_run", "idx_executor_attempts_space"]);

  const digest = computeDetachedRequestDigest({ prompt: "整理草稿", spaceId: "winter" });
  assert.throws(
    () =>
      store.attempts.acceptDetachedAttempt({
        runId: "run_1",
        turnId: "turn_1",
        conversationId: "conv_1",
        spaceId: "winter",
        ownerActorId: "human:editor",
        clientRequestId: "req_1",
        requestDigestSha256: digest,
        sourceCompartmentIds: ["cmp_winter"],
      }),
    /DetachedExecutionDisabled/,
  );
  assert.throws(() => store.attempts.reconcileOrphanedRunningAttempts(), /DetachedExecutionDisabled/);
  assert.throws(() => store.attempts.markAttemptCostDispatchStarted("att_x"), /DetachedExecutionDisabled/);
  assert.throws(
    () => store.attempts.getDetachedAttemptForOwner({ spaceId: "winter", runId: "run_1", ownerActorId: "human:editor" }),
    /DetachedExecutionDisabled/,
  );
  assert.deepEqual(store.attempts.purgeByConversation("winter", "conv_1"), { attemptIds: [], handoffArtifacts: [] });

  // Base legacy attempt methods stay completely functional.
  const baseAtt = store.attempts.createAttempt({
    runId: "run_legacy",
    spaceId: "winter",
    botId: null,
    sourceCompartmentIds: ["cmp_winter"],
  });
  store.attempts.recordDispatchedEffect(baseAtt.attemptId, "note:n1");
  assert.equal(store.attempts.settleAttempt(baseAtt.attemptId, "aborted"), true);
  assert.equal(store.attempts.settleAttempt(baseAtt.attemptId, "failed_dirty"), false);
  assert.equal(store.attempts.getLatestByRunId("winter", "run_legacy")?.status, "aborted");

  // Verify createDaemon default (false) vs explicit enableDetachedRuns: true on isolated temp dirs.
  const defaultDaemonDir = makeTempDir(t, "silan-a3-daemon-off-");
  const defaultDaemon = await createDaemon({
    dataDir: defaultDaemonDir,
    port: 0,
    disableExternalHarnesses: true,
    watchS2Assets: false,
  });
  t.after(async () => { await defaultDaemon.close(); });
  assert.equal(defaultDaemon.store.attempts.isDetachedStorageEnabled(), false);
  assert.deepEqual(listAttemptColumns(defaultDaemon.store), BASE_COLUMNS);

  const enabledDaemonDir = makeTempDir(t, "silan-a3-daemon-on-");
  const enabledDaemon = await createDaemon({
    dataDir: enabledDaemonDir,
    port: 0,
    disableExternalHarnesses: true,
    watchS2Assets: false,
    enableDetachedRuns: true,
  });
  t.after(async () => { await enabledDaemon.close(); });
  assert.equal(enabledDaemon.store.attempts.isDetachedStorageEnabled(), true);
  assert.deepEqual(listAttemptColumns(enabledDaemon.store), [...BASE_COLUMNS, ...DETACHED_COLUMNS]);
  assert.ok(listAttemptIndexes(enabledDaemon.store).includes("idx_executor_attempts_idempotency"));
});

test("A3-2a-1 Storage-2: idempotent acceptance distinguishes dedup replay vs digest conflict across restart with strict owner & space isolation", (t) => {
  const dir = makeTempDir(t);
  let now = 1_700_000_000_000;
  let store = new DaemonStore({ dataDir: dir, nowMs: () => now, enableDetachedRuns: true });
  t.after(() => store.close());

  const digestA1 = computeDetachedRequestDigest({ spaceId: "winter", prompt: "核对报价", opts: { b: 2, a: 1, skip: undefined } });
  const digestA2 = computeDetachedRequestDigest({ opts: { a: 1, b: 2 }, prompt: "核对报价", spaceId: "winter" });
  const digestDifferent = computeDetachedRequestDigest({ spaceId: "winter", prompt: "改成另一段要求" });
  assert.equal(digestA1, digestA2, "canonical digest must be key-order invariant");
  assert.notEqual(digestA1, digestDifferent);

  // Anonymous/unknown owner must fail closed.
  for (const badOwner of ["human:anonymous", "human:unknown", ""]) {
    assert.throws(
      () =>
        store.attempts.acceptDetachedAttempt({
          runId: "run_bad",
          turnId: "turn_bad",
          conversationId: "conv_1",
          spaceId: "winter",
          ownerActorId: badOwner,
          clientRequestId: "req_bad",
          requestDigestSha256: digestA1,
          sourceCompartmentIds: ["cmp_winter"],
        }),
      /InvalidAttemptField/,
    );
  }

  const first = store.attempts.acceptDetachedAttempt({
    runId: "run_turn_1",
    turnId: "turn_1",
    conversationId: "conv_1",
    spaceId: "winter",
    ownerActorId: "human:editor",
    clientRequestId: "req_same",
    requestDigestSha256: digestA1,
    sourceCompartmentIds: ["cmp_winter"],
  });
  assert.equal(first.outcome, "accepted");
  assert.equal(first.attempt.runId, "run_turn_1");
  assert.equal(first.attempt.turnId, "turn_1");
  assert.equal(first.attempt.ownerActorId, "human:editor");
  assert.equal(first.attempt.clientRequestId, "req_same");

  // Same key + same digest -> deduplicated (exact same attemptId/runId/turnId, zero extra rows).
  now += 100;
  const replay = store.attempts.acceptDetachedAttempt({
    runId: "run_turn_2_ignored",
    turnId: "turn_2_ignored",
    conversationId: "conv_1",
    spaceId: "winter",
    ownerActorId: "human:editor",
    clientRequestId: "req_same",
    requestDigestSha256: digestA2,
    sourceCompartmentIds: ["cmp_winter"],
  });
  assert.equal(replay.outcome, "deduplicated");
  assert.equal(replay.attempt.attemptId, first.attempt.attemptId);
  assert.equal(replay.attempt.runId, "run_turn_1");
  assert.equal(replay.attempt.turnId, "turn_1");

  // Same key + different digest -> conflict without mutating stored record.
  const conflict = store.attempts.acceptDetachedAttempt({
    runId: "run_turn_3_ignored",
    turnId: "turn_3_ignored",
    conversationId: "conv_1",
    spaceId: "winter",
    ownerActorId: "human:editor",
    clientRequestId: "req_same",
    requestDigestSha256: digestDifferent,
    sourceCompartmentIds: ["cmp_winter"],
  });
  assert.equal(conflict.outcome, "conflict");
  assert.equal(conflict.existingAttemptId, first.attempt.attemptId);
  assert.equal(conflict.existingRunId, "run_turn_1");
  assert.equal(conflict.expectedDigestSha256, digestA1);
  assert.equal(conflict.receivedDigestSha256, digestDifferent);

  // Different owner or different space with identical clientRequestId -> independently accepted.
  const otherOwner = store.attempts.acceptDetachedAttempt({
    runId: "run_other_owner",
    turnId: "turn_other_owner",
    conversationId: "conv_1",
    spaceId: "winter",
    ownerActorId: "human:other",
    clientRequestId: "req_same",
    requestDigestSha256: digestDifferent,
    sourceCompartmentIds: ["cmp_winter"],
  });
  assert.equal(otherOwner.outcome, "accepted");

  const otherSpace = store.attempts.acceptDetachedAttempt({
    runId: "run_other_space",
    turnId: "turn_other_space",
    conversationId: "conv_1",
    spaceId: "shop",
    ownerActorId: "human:editor",
    clientRequestId: "req_same",
    requestDigestSha256: digestDifferent,
    sourceCompartmentIds: ["cmp_shop"],
  });
  assert.equal(otherSpace.outcome, "accepted");

  // Multiple null clientRequestId detached rows do not collide on partial unique index.
  const noKey1 = store.attempts.acceptDetachedAttempt({
    runId: "run_nokey_1",
    turnId: "turn_nokey_1",
    conversationId: "conv_1",
    spaceId: "winter",
    ownerActorId: "human:editor",
    clientRequestId: null,
    requestDigestSha256: digestA1,
    sourceCompartmentIds: ["cmp_winter"],
  });
  const noKey2 = store.attempts.acceptDetachedAttempt({
    runId: "run_nokey_2",
    turnId: "turn_nokey_2",
    conversationId: "conv_1",
    spaceId: "winter",
    ownerActorId: "human:editor",
    clientRequestId: null,
    requestDigestSha256: digestA1,
    sourceCompartmentIds: ["cmp_winter"],
  });
  assert.equal(noKey1.outcome, "accepted");
  assert.equal(noKey2.outcome, "accepted");

  // Reopen store from disk -> idempotency and conflict persist in SQLite.
  store.close();
  store = new DaemonStore({ dataDir: dir, nowMs: () => now, enableDetachedRuns: true });
  const afterReopenReplay = store.attempts.acceptDetachedAttempt({
    runId: "run_new_after_reopen",
    turnId: "turn_new_after_reopen",
    conversationId: "conv_1",
    spaceId: "winter",
    ownerActorId: "human:editor",
    clientRequestId: "req_same",
    requestDigestSha256: digestA1,
    sourceCompartmentIds: ["cmp_winter"],
  });
  assert.equal(afterReopenReplay.outcome, "deduplicated");
  assert.equal(afterReopenReplay.attempt.attemptId, first.attempt.attemptId);

  const afterReopenConflict = store.attempts.acceptDetachedAttempt({
    runId: "run_new_after_reopen_2",
    turnId: "turn_new_after_reopen_2",
    conversationId: "conv_1",
    spaceId: "winter",
    ownerActorId: "human:editor",
    clientRequestId: "req_same",
    requestDigestSha256: digestDifferent,
    sourceCompartmentIds: ["cmp_winter"],
  });
  assert.equal(afterReopenConflict.outcome, "conflict");
});

test("A3-2a-1 Storage-3: owner-scoped readback, initialAttemptId reuse, failover attempt compatibility, durable terminal states & cost latches", (t) => {
  const dir = makeTempDir(t);
  let now = 1_700_000_100_000;
  const store = new DaemonStore({ dataDir: dir, nowMs: () => now, enableDetachedRuns: true });
  t.after(() => store.close());

  const digest = computeDetachedRequestDigest({ prompt: "整理调研日志" });
  const accepted = store.attempts.acceptDetachedAttempt({
    runId: "run_reuse",
    turnId: "turn_reuse",
    conversationId: "conv_research",
    spaceId: "research",
    ownerActorId: "human:lev",
    clientRequestId: "req_reuse",
    requestDigestSha256: digest,
    sourceCompartmentIds: ["cmp_research"],
  });
  assert.equal(accepted.outcome, "accepted");

  // Primary execution reuses initialAttemptId and merges disclosed compartments without inserting a 2nd row.
  const prepared = store.attempts.prepareAcceptedAttemptForExecution({
    attemptId: accepted.attempt.attemptId,
    runId: "run_reuse",
    spaceId: "research",
    botId: null,
    extraSourceCompartmentIds: ["cmp_shared_ref"],
  });
  assert.equal(prepared.attemptId, accepted.attempt.attemptId);
  assert.deepEqual(prepared.sourceCompartmentIds.sort(), ["cmp_research", "cmp_shared_ref"]);

  // Wrong scope on prepareAcceptedAttemptForExecution fails closed.
  assert.throws(
    () =>
      store.attempts.prepareAcceptedAttemptForExecution({
        attemptId: accepted.attempt.attemptId,
        runId: "run_wrong",
        spaceId: "research",
        botId: null,
      }),
    /AcceptedAttemptScopeMismatch/,
  );

  // Strict non-prose effect summary rejects unexpected plaintext keys.
  assert.throws(
    () =>
      store.attempts.recordDetachedEffectSummary(
        accepted.attempt.attemptId,
        { tools: [], batchIds: [], noteIds: [], unknownEffectIds: [], promptText: "secret" } as unknown as DetachedAttemptEffectSummary,
      ),
  );
  assert.equal(
    store.attempts.recordDetachedEffectSummary(accepted.attempt.attemptId, {
      tools: [{ callId: "c1", toolName: "note_patch_blocks", status: "ok", stepIndex: 0, noteIds: ["note_1"] }],
      batchIds: [],
      noteIds: ["note_1"],
      unknownEffectIds: [],
    }),
    true,
  );

  // Simulate failover: settle attempt #1 as failed_over, create failover attempt #2 with client_request_id = NULL.
  assert.equal(store.attempts.settleDetachedAttempt(accepted.attempt.attemptId, { status: "failed_over" }), true);
  assert.throws(
    () =>
      store.attempts.prepareAcceptedAttemptForExecution({
        attemptId: accepted.attempt.attemptId,
        runId: "run_reuse",
        spaceId: "research",
        botId: null,
      }),
    /AcceptedAttemptNotRunning/,
  );

  now += 50;
  const failoverAttempt = store.attempts.createFailoverAttempt({
    runId: "run_reuse",
    spaceId: "research",
    botId: null,
    sourceCompartmentIds: ["cmp_research", "cmp_shared_ref"],
    ownerActorId: "human:lev",
    conversationId: "conv_research",
    turnId: "turn_reuse",
    requestDigestSha256: digest,
  });
  assert.equal(failoverAttempt.clientRequestId, null);
  assert.equal(failoverAttempt.ownerActorId, "human:lev");

  // Cost latch hooks: reported -> estimated -> permanent unsettled latch.
  assert.equal(failoverAttempt.costState, null);
  assert.equal(store.attempts.markAttemptCostDispatchStarted(failoverAttempt.attemptId), true);
  assert.equal(store.attempts.getDetachedAttemptById(failoverAttempt.attemptId)?.costState, "unsettled");
  assert.equal(store.attempts.recordAttemptStepCostSettled(failoverAttempt.attemptId, "reported"), "reported");
  assert.equal(store.attempts.markAttemptCostDispatchStarted(failoverAttempt.attemptId), true);
  assert.equal(store.attempts.recordAttemptStepCostSettled(failoverAttempt.attemptId, "estimated"), "estimated");
  assert.equal(store.attempts.markAttemptCostDispatchStarted(failoverAttempt.attemptId), true);
  // Once estimated was seen, later reported step must NOT downgrade back to reported.
  assert.equal(store.attempts.recordAttemptStepCostSettled(failoverAttempt.attemptId, "reported"), "estimated");
  // Once unavailable / latched unsettled, later reported/estimated step must NEVER clear unsettled!
  assert.equal(store.attempts.recordAttemptStepCostSettled(failoverAttempt.attemptId, "unavailable"), "unsettled");
  assert.equal(store.attempts.markAttemptCostDispatchStarted(failoverAttempt.attemptId), true);
  assert.equal(store.attempts.recordAttemptStepCostSettled(failoverAttempt.attemptId, "reported"), "unsettled");
  assert.equal(store.attempts.getDetachedAttemptById(failoverAttempt.attemptId)?.costState, "unsettled");

  // Durable terminal settlement (suspendedFiberId preserved; overwrite blocked; completed rejects stopReason).
  assert.throws(
    () =>
      store.attempts.settleDetachedAttempt(failoverAttempt.attemptId, {
        status: "completed",
        stopReason: "user_stop",
      }),
    /InvalidTerminalState/,
  );
  now += 50;
  assert.equal(
    store.attempts.settleDetachedAttempt(failoverAttempt.attemptId, {
      status: "completed",
      suspendedFiberId: "fib_confirm_1",
    }),
    true,
  );
  assert.equal(
    store.attempts.settleDetachedAttempt(failoverAttempt.attemptId, {
      status: "aborted",
      stopReason: "user_stop",
    }),
    false,
  );

  // Owner-scoped readback: owner sees latest attempt per runId; other principal sees null / empty list.
  const ownerRead = store.attempts.getDetachedAttemptForOwner({
    spaceId: "research",
    runId: "run_reuse",
    ownerActorId: "human:lev",
  });
  assert.equal(ownerRead?.attemptId, failoverAttempt.attemptId);
  assert.equal(ownerRead?.status, "completed");
  assert.equal(ownerRead?.suspendedFiberId, "fib_confirm_1");
  assert.equal(ownerRead?.costState, "unsettled");
  assert.equal(
    store.attempts.getDetachedAttemptForOwner({
      spaceId: "research",
      runId: "run_reuse",
      ownerActorId: "human:other",
    }),
    null,
  );
  const inspected = store.attempts.inspectDetachedRunOwnership("research", "run_reuse");
  assert.equal(inspected.found, true);
  if (inspected.found) assert.equal(inspected.attempt.ownerActorId, "human:lev");

  const ownerRuns = store.attempts.listDetachedRunsForOwner({
    spaceId: "research",
    ownerActorId: "human:lev",
    conversationId: "conv_research",
  });
  assert.equal(ownerRuns.length, 1, "listDetachedRunsForOwner must deduplicate multiple attempts per runId");
  assert.equal(ownerRuns[0]!.attemptId, failoverAttempt.attemptId);
  assert.deepEqual(
    store.attempts.listDetachedRunsForOwner({ spaceId: "research", ownerActorId: "human:other" }),
    [],
  );
});

test("A3-2a-1 Storage-4: startup orphan reconciliation, conversation/compartment cleanup, and safe rollback to enableDetachedRuns=false", (t) => {
  const dir = makeTempDir(t);
  let now = 1_700_000_200_000;
  let store = new DaemonStore({ dataDir: dir, nowMs: () => now, enableDetachedRuns: true });
  t.after(() => store.close());

  const d1 = computeDetachedRequestDigest({ prompt: "未完成任务 1" });
  const d2 = computeDetachedRequestDigest({ prompt: "未完成任务 2" });
  const d3 = computeDetachedRequestDigest({ prompt: "已完成任务 3" });

  const r1 = store.attempts.acceptDetachedAttempt({
    runId: "run_orphan_1",
    turnId: "turn_orphan_1",
    conversationId: "conv_a",
    spaceId: "winter",
    ownerActorId: "human:editor",
    clientRequestId: "req_o1",
    requestDigestSha256: d1,
    sourceCompartmentIds: ["cmp_winter"],
  });
  assert.equal(r1.outcome, "accepted");
  store.attempts.recordDispatchedEffect(r1.attempt.attemptId, "note:n_winter");
  store.attempts.markAttemptCostDispatchStarted(r1.attempt.attemptId);

  const r2 = store.attempts.acceptDetachedAttempt({
    runId: "run_orphan_2",
    turnId: "turn_orphan_2",
    conversationId: "conv_b",
    spaceId: "winter",
    ownerActorId: "human:editor",
    clientRequestId: "req_o2",
    requestDigestSha256: d2,
    sourceCompartmentIds: ["cmp_winter", "cmp_extra_forget"],
  });
  assert.equal(r2.outcome, "accepted");

  const r3 = store.attempts.acceptDetachedAttempt({
    runId: "run_done_3",
    turnId: "turn_done_3",
    conversationId: "conv_b",
    spaceId: "winter",
    ownerActorId: "human:editor",
    clientRequestId: "req_o3",
    requestDigestSha256: d3,
    sourceCompartmentIds: ["cmp_winter"],
  });
  assert.equal(r3.outcome, "accepted");
  assert.equal(store.attempts.settleDetachedAttempt(r3.attempt.attemptId, { status: "completed" }), true);

  // Simulate crash & reopen -> reconcile orphaned running attempts atomically.
  store.close();
  now += 5_000;
  store = new DaemonStore({ dataDir: dir, nowMs: () => now, enableDetachedRuns: true });
  const reconciled = store.attempts.reconcileOrphanedRunningAttempts();
  assert.equal(reconciled.length, 2);
  const rec1 = reconciled.find((x) => x.runId === "run_orphan_1");
  assert.ok(rec1);
  assert.equal(rec1.stopReason, "daemon_restart");
  assert.deepEqual(rec1.dispatchedEffectIds, ["note:n_winter"]);
  assert.equal(rec1.costState, "unsettled");
  assert.equal(rec1.endedAtMs, now);

  // Reconciled attempt stays `interrupted` + `unsettled` and cannot be overwritten to `reported` or `completed`.
  assert.equal(store.attempts.getDetachedAttemptById(r1.attempt.attemptId)?.status, "interrupted");
  assert.equal(store.attempts.recordAttemptStepCostSettled(r1.attempt.attemptId, "reported"), "unsettled");
  assert.equal(store.attempts.settleDetachedAttempt(r1.attempt.attemptId, { status: "completed" }), false);
  assert.equal(store.attempts.getDetachedAttemptById(r3.attempt.attemptId)?.status, "completed");
  assert.deepEqual(store.attempts.reconcileOrphanedRunningAttempts(), [], "second reconcile pass must be idempotent");

  // Conversation deletion cleans only conv_a (leaves conv_b intact).
  store.attempts.linkHandoffArtifact(r1.attempt.attemptId, "ho_conv_a");
  const convPurged = store.attempts.purgeByConversation("winter", "conv_a");
  assert.deepEqual(convPurged.attemptIds, [r1.attempt.attemptId]);
  assert.equal(convPurged.handoffArtifacts[0]?.handoffArtifactId, "ho_conv_a");
  assert.equal(store.attempts.getDetachedAttemptById(r1.attempt.attemptId), null);
  assert.ok(store.attempts.getDetachedAttemptById(r2.attempt.attemptId));

  // Compartment Forget cleans attempts referencing merged sourceCompartmentIds.
  const cmpPurged = store.attempts.purgeByCompartment("cmp_extra_forget");
  assert.deepEqual(cmpPurged.attemptIds, [r2.attempt.attemptId]);
  assert.equal(store.attempts.getDetachedAttemptById(r2.attempt.attemptId), null);

  // Safe rollback: reopen same temp DB with enableDetachedRuns: false.
  store.close();
  store = new DaemonStore({ dataDir: dir, nowMs: () => now, enableDetachedRuns: false });
  assert.equal(store.attempts.isDetachedStorageEnabled(), false);
  assert.equal(store.attempts.getLatestByRunId("winter", "run_done_3")?.status, "completed");
  assert.throws(() => store.attempts.reconcileOrphanedRunningAttempts(), /DetachedExecutionDisabled/);
  const legacyPostRollback = store.attempts.createAttempt({
    runId: "run_after_rollback",
    spaceId: "winter",
    botId: null,
    sourceCompartmentIds: ["cmp_winter"],
  });
  assert.equal(store.attempts.settleAttempt(legacyPostRollback.attemptId, "completed"), true);
});
