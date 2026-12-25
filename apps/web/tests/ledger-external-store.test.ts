import assert from "node:assert/strict";
import test from "node:test";
import {
  G1_C1_RECONCILE_FIXTURES,
  G1_C2_DETACHED_OUTBOX_FIXTURES,
  G1_FIXTURE_T0,
} from "@silan/contracts/fixtures";
import { createThreadStateLedger, makeThreadId } from "../src/state/index.ts";

const T0 = G1_FIXTURE_T0;

test("EXTERNAL-STORE: React 19 useSyncExternalStore referential stability, selective thread notifications, and idempotent unsubscribe", () => {
  const ledger = createThreadStateLedger({ initialConnectionState: "connected", initialCursor: 10 });
  const tidA = makeThreadId("sp_alpha", "conv_a");
  const tidB = makeThreadId("sp_alpha", "conv_b");

  ledger.registerThread("sp_alpha", "conv_a", { initialCursor: 10 });
  ledger.registerThread("sp_alpha", "conv_b", { initialCursor: 10 });

  // Repeated getSnapshot() without mutations MUST return exact same object reference
  const root1 = ledger.getSnapshot();
  const root2 = ledger.getSnapshot();
  assert.equal(Object.is(root1, root2), true);

  const snapA1 = ledger.getThreadSnapshot(tidA);
  const snapA2 = ledger.getThreadSnapshot("conv_a"); // unambiguous conversationId lookup
  const snapB1 = ledger.getThreadSnapshot(tidB);
  assert.ok(snapA1 !== null && snapB1 !== null);
  assert.equal(Object.is(snapA1, snapA2), true);

  let rootCalls = 0;
  let threadACalls = 0;
  let threadBCalls = 0;

  const unsubRoot = ledger.subscribe(() => {
    rootCalls += 1;
  });
  const unsubA = ledger.subscribeThread(tidA, () => {
    threadACalls += 1;
  });
  const unsubB = ledger.subscribeThread(tidB, () => {
    threadBCalls += 1;
  });

  // Mutating thread A notifies root + thread A, NEVER thread B, and preserves thread B snapshot identity!
  const chunkRes = ledger.applyStreamFragment("sp_alpha", "conv_a", {
    kind: "text",
    entryId: "entry_a_1",
    runId: "run_a_1",
    cursor: 12,
    sequenceNo: 1,
    delta: "你好",
    receivedAtMs: T0 + 100,
  });
  assert.equal(chunkRes.applied, true);
  assert.equal(rootCalls, 1);
  assert.equal(threadACalls, 1);
  assert.equal(threadBCalls, 0);

  const rootAfterA = ledger.getSnapshot();
  assert.equal(Object.is(root1, rootAfterA), false);
  assert.equal(Object.is(snapA1, ledger.getThreadSnapshot(tidA)), false);
  assert.equal(Object.is(snapB1, ledger.getThreadSnapshot(tidB)), true);

  // Rejected event (stale cursor) emits ZERO notifications and preserves exact snapshot references
  const rejected = ledger.dispatch(tidA, {
    kind: "ws_event",
    event: {
      cursor: 11,
      type: "s2.run_updated",
      spaceId: "sp_alpha",
      entityId: "run_a_1",
      authorityEpoch: 1,
      timestampMs: T0 + 50,
      payload: { runId: "run_a_1", runStatus: "running" },
    },
  });
  assert.equal(rejected.applied, false);
  assert.equal(rootCalls, 1);
  assert.equal(threadACalls, 1);
  assert.equal(Object.is(rootAfterA, ledger.getSnapshot()), true);

  // Unsubscribe is idempotent and stops further notifications
  unsubA();
  unsubA();
  unsubB();
  unsubRoot();

  ledger.setDraft("sp_alpha", "conv_a", "main", "draft");
  assert.equal(rootCalls, 1);
  assert.equal(threadACalls, 1);
  assert.equal(threadBCalls, 0);
});

test("WSHUB-ENVELOPES: synced, pong, error frames and monotonic costState lattice behave deterministically", () => {
  const ledger = createThreadStateLedger({ initialConnectionState: "reconnecting", initialCursor: 20 });
  const tid = makeThreadId("sp_winter_issue", "conv_editorial_01");
  ledger.registerThread("sp_winter_issue", "conv_editorial_01", { initialCursor: 20 });

  // WsHub `synced` transitions connection to `connected` and advances highWaterCursor monotonically
  const synced = ledger.applyWsHubFrame({ type: "synced", cursor: 30 }, T0 + 500);
  assert.equal(synced.applied, true);
  assert.equal(ledger.getSnapshot().connectionState, "connected");
  assert.equal(ledger.getSnapshot().highWaterCursor, 30);
  assert.equal(ledger.getSnapshot().lastSyncedAtMs, T0 + 500);

  // WsHub `pong` with older cursor never regresses highWaterCursor
  ledger.applyWsHubFrame({ type: "pong", cursor: 25 });
  assert.equal(ledger.getSnapshot().highWaterCursor, 30);

  // WsHub `pong` with newer cursor advances highWaterCursor
  ledger.applyWsHubFrame({ type: "pong", cursor: 34 });
  assert.equal(ledger.getSnapshot().highWaterCursor, 34);

  // WsHub `error` records transport error without stopping runs or regressing state
  const errFrame = ledger.applyWsHubFrame({ type: "error", message: "Invalid JSON message" });
  assert.equal(errFrame.applied, false);
  assert.equal(ledger.getSnapshot().lastTransportError, "Invalid JSON message");

  // Monotonic `costState` lattice (`unsettled > estimated > reported > none`)
  const baseView = G1_C2_DETACHED_OUTBOX_FIXTURES.completedRunView;
  ledger.reconcileRunStatus({ ...baseView, costState: "reported", snapshotCursor: 40 }, T0 + 1_000);
  assert.equal(ledger.getThreadSnapshot(tid)!.entries[0]!.costState, "reported");

  ledger.reconcileRunStatus({ ...baseView, costState: "unsettled", snapshotCursor: 45 }, T0 + 2_000);
  assert.equal(ledger.getThreadSnapshot(tid)!.entries[0]!.costState, "unsettled");

  // Later status with lower costState (`reported`) MUST NOT regress `unsettled`
  ledger.reconcileRunStatus({ ...baseView, costState: "reported", snapshotCursor: 50 }, T0 + 3_000);
  assert.equal(ledger.getThreadSnapshot(tid)!.entries[0]!.costState, "unsettled");

  // Terminal stop response with `interrupted` locks Rule 9 replay
  const stopInterrupted = ledger.reconcileStopResponse(
    "sp_winter_issue",
    "conv_editorial_01",
    {
      ...G1_C1_RECONCILE_FIXTURES.explicitStopResponse,
      runId: "run_interrupted_stop",
      state: "interrupted",
      stopRequested: false,
      alreadyTerminal: true,
      attemptStatus: "interrupted",
      stopReason: "daemon_restart",
      snapshotCursor: 55,
    },
    T0 + 4_000,
  );
  assert.equal(stopInterrupted.applied, true);
  assert.ok(stopInterrupted.triggeredRules.includes("R9_NO_BLIND_REPLAY_ON_INTERRUPTED"));
  assert.deepStrictEqual(stopInterrupted.actions, ["disable_replay_control"]);
  const intEntry = ledger.getThreadSnapshot(tid)!.entries.find((e) => e.entry.runId === "run_interrupted_stop")!;
  assert.equal(intEntry.canReplay, false);
  assert.equal(intEntry.replayLockedReason, "interrupted_daemon_restart");
  assert.equal(intEntry.terminalOutcome, "interrupted");
});
