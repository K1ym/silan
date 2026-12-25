import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { WebSocket } from "ws";
import { createModels, fauxAssistantMessage, fauxProvider, fauxText } from "@earendil-works/pi-ai";
import { createDaemon, type DaemonAuthContext } from "../apps/daemon/src/index.ts";
import {
  emitOutboxItemEnqueuedEvent,
  emitS2RunSettledEvent,
  emitS2RunStartedEvent,
  emitS2RunUpdatedEvent,
  enqueueAndDispatchDetachedRunToOutbox,
  flushDueOutboxBatchesAndBroadcast,
} from "../apps/daemon/src/runtime/detached-runs.ts";
import {
  buildCompartmentShredded410Body,
  buildCompartmentShreddedEventDraft,
  buildSnapshotCursorMeta,
  buildStructured409Body,
  getLatestMonotonicDaemonCursor,
  validateCompartmentShreddedDaemonEvent,
} from "../apps/daemon/src/stores/cursor-monotonic.ts";
import { DaemonStore } from "../apps/daemon/src/stores/daemon-store.ts";
import { initDaemonSchema } from "../apps/daemon/src/stores/mappers.ts";
import {
  OUTBOX_DELIVERY_CURSORS_TABLE,
  OUTBOX_DELIVERY_ITEMS_TABLE,
  OutboxDeliveryStore,
  hasOutboxDeliveryTables,
} from "../apps/daemon/src/stores/outbox-delivery.ts";
import { purgeDaemonCompartmentData } from "../apps/daemon/src/stores/shred-purge.ts";
import {
  ApiConflictErrorSchema,
  CompartmentShreddedErrorSchema,
  CompartmentShreddedEventPayloadSchema,
  DetachedRunStatusViewSchema,
  OUTBOX_DEFAULT_COALESCE_WINDOW_MS,
  OutboxDeliveryBatchSchema,
  OutboxDeliveryCursorSchema,
  S2RunStopResponseSchema,
  SnapshotCursorMetaSchema,
  type DaemonEvent,
} from "../packages/contracts/src/index.ts";

function listOutboxTables(db: DatabaseSync): string[] {
  return (
    db
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (?, ?) ORDER BY name ASC`)
      .all(OUTBOX_DELIVERY_ITEMS_TABLE, OUTBOX_DELIVERY_CURSORS_TABLE) as Array<{ name: string }>
  ).map((r) => r.name);
}

function openTempDaemonDb(t: test.TestContext): { db: DatabaseSync; dbPath: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-a3-outbox-"));
  const dbPath = path.join(dir, "daemon.sqlite");
  const db = new DatabaseSync(dbPath);
  initDaemonSchema(db);
  t.after(() => { try { db.close(); } finally { fs.rmSync(dir, { recursive: true, force: true }); } });
  return { db, dbPath };
}

function openFullTempDaemonStore(t: test.TestContext): { store: DaemonStore; db: DatabaseSync } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-a3-monocursor-"));
  const store = new DaemonStore({ dataDir: dir });
  t.after(() => { try { store.close(); } finally { fs.rmSync(dir, { recursive: true, force: true }); } });
  return { store, db: store.getDatabase() };
}

test("A3-Outbox-1: enableDetachedRuns=false performs ZERO DDL (verified in sqlite_master) and degrades reads/purges safely", (t) => {
  const { db } = openTempDaemonDb(t);
  let now = 1_766_600_000_000;
  const outbox = new OutboxDeliveryStore(db, () => now, { enableDetachedRuns: false });

  assert.equal(outbox.isEnabled(), false);
  assert.equal(outbox.hasSchema(), false);
  assert.equal(hasOutboxDeliveryTables(db), false);
  assert.deepEqual(listOutboxTables(db), []);

  // Safe degradation on all read, flush, and purge paths (still zero tables created)
  assert.equal(outbox.getCursor("sp_shop", "conv_1"), null);
  assert.deepEqual(outbox.listPendingItems("sp_shop", "conv_1"), []);
  assert.deepEqual(outbox.listPendingConversations(), []);
  assert.equal(outbox.flushConversation("sp_shop", "conv_1", { forceFlush: true }), null);
  assert.deepEqual(outbox.flushDueBatches({ forceFlush: true }), []);
  assert.deepEqual(outbox.purgeByConversation("sp_shop", "conv_1"), { deletedItems: 0, deletedCursors: 0 });
  assert.deepEqual(outbox.purgeByCompartment("cmp_sp_shop", { spaceId: "sp_shop" }), { deletedItems: 0, deletedCursors: 0 });

  // Writes fail closed with DetachedExecutionDisabled and create ZERO tables
  assert.throws(
    () =>
      outbox.enqueueItem({
        runId: "run_1",
        spaceId: "sp_shop",
        compartmentId: "cmp_sp_shop",
        conversationId: "conv_1",
        runStatus: "completed",
        eventCursor: 10,
      }),
    /DetachedExecutionDisabled/,
  );
  assert.deepEqual(listOutboxTables(db), [], "sqlite_master must contain zero outbox tables when disabled");
});

test("A3-Outbox-2: 3 concurrent off-page runs coalesce into 1 batch within 60s window with exact-once watermark dedup", (t) => {
  const { db } = openTempDaemonDb(t);
  const T0 = 1_766_600_000_000;
  let now = T0;
  const outbox = new OutboxDeliveryStore(db, () => now, { enableDetachedRuns: true });

  assert.equal(outbox.isEnabled(), true);
  assert.equal(outbox.hasSchema(), true);
  assert.deepEqual(listOutboxTables(db), [OUTBOX_DELIVERY_CURSORS_TABLE, OUTBOX_DELIVERY_ITEMS_TABLE]);

  // 3 concurrent off-page tasks finish within 60s
  now = T0 + 5_000;
  const e1 = outbox.enqueueItem({
    itemId: "ob_task_1", runId: "run_1", attemptId: "att_1", spaceId: "sp_shop", compartmentId: "cmp_sp_shop",
    conversationId: "conv_daily", turnId: "turn_1", runStatus: "completed", eventCursor: 10,
    touchedNotes: [{ noteId: "note_1", title: "今日花材单", revision: 2, source: "note_patch_blocks" }],
  });
  assert.equal(e1.outcome, "enqueued");
  assert.equal(e1.immediateEligible, false);

  now = T0 + 20_000;
  assert.equal(outbox.enqueueItem({ itemId: "ob_task_2", runId: "run_2", spaceId: "sp_shop", compartmentId: "cmp_sp_shop", conversationId: "conv_daily", runStatus: "completed", eventCursor: 12 }).outcome, "enqueued");
  now = T0 + 45_000;
  assert.equal(outbox.enqueueItem({ itemId: "ob_task_3", runId: "run_3", spaceId: "sp_shop", compartmentId: "cmp_sp_shop", conversationId: "conv_daily", runStatus: "completed", eventCursor: 15 }).outcome, "enqueued");
  assert.equal(outbox.listPendingItems("sp_shop", "conv_daily").length, 3);

  // Inside 60s window from earliest pending item (T0 + 5s -> due at T0 + 65s): MUST hold back
  assert.deepEqual(outbox.flushDueBatches({ nowMs: T0 + 30_000 }), []);
  assert.deepEqual(outbox.flushDueBatches({ nowMs: T0 + 64_999 }), []);

  // At 60s boundary (T0 + 65s): all 3 tasks flush together as 1 single coalesced batch
  const flushed = outbox.flushDueBatches({ nowMs: T0 + 65_000, snapshotCursor: 15 });
  assert.equal(flushed.length, 1);
  const batch = OutboxDeliveryBatchSchema.parse(flushed[0]);
  assert.equal(batch.disposition, "coalesced");
  assert.equal(batch.coalesceWindowMs, OUTBOX_DEFAULT_COALESCE_WINDOW_MS);
  assert.equal(batch.deliveredThroughCursor, 15);
  assert.equal(batch.snapshotCursor, 15);
  assert.deepEqual(batch.items.map((i) => i.itemId), ["ob_task_1", "ob_task_2", "ob_task_3"]);
  assert.ok(batch.items.every((i) => i.disposition === "coalesced" && i.deliveredAtMs === T0 + 65_000));

  // Exact-once idempotency: repeated flushes and stale/duplicate enqueues produce zero extra deliveries
  assert.deepEqual(outbox.flushDueBatches({ nowMs: T0 + 66_000 }), []);
  assert.equal(outbox.flushConversation("sp_shop", "conv_daily", { nowMs: T0 + 130_000 }), null);
  assert.equal(outbox.enqueueItem({ itemId: "ob_task_2", runId: "run_2", spaceId: "sp_shop", compartmentId: "cmp_sp_shop", conversationId: "conv_daily", runStatus: "completed", eventCursor: 12 }).outcome, "deduplicated");
  const staleBelowWatermark = outbox.enqueueItem({ itemId: "ob_stale_replay", runId: "run_old", spaceId: "sp_shop", compartmentId: "cmp_sp_shop", conversationId: "conv_daily", runStatus: "completed", eventCursor: 15 });
  assert.equal(staleBelowWatermark.outcome, "already_delivered");
  assert.equal(staleBelowWatermark.deliveredThroughCursor, 15);
  assert.equal(outbox.listPendingItems("sp_shop", "conv_daily").length, 0);

  // Single task after 60s throttle window flushes with disposition "delivered"
  now = T0 + 70_000;
  assert.equal(outbox.enqueueItem({ itemId: "ob_task_4", runId: "run_4", spaceId: "sp_shop", compartmentId: "cmp_sp_shop", conversationId: "conv_daily", runStatus: "completed", eventCursor: 20 }).outcome, "enqueued");
  assert.equal(outbox.flushConversation("sp_shop", "conv_daily", { nowMs: T0 + 70_000, atTurnBoundary: true }), null);
  const singleBatch = outbox.flushConversation("sp_shop", "conv_daily", { nowMs: T0 + 125_000, atTurnBoundary: true });
  assert.equal(singleBatch?.disposition, "delivered");
  assert.equal(singleBatch?.items.length, 1);
  assert.equal(singleBatch?.deliveredThroughCursor, 20);
});

test("A3-Outbox-3: immediate_approval bypasses 60s window at 0ms, suppressed_no_new_finding settles silently, and purges work", (t) => {
  const { db } = openTempDaemonDb(t);
  const T0 = 1_766_600_000_000;
  const outbox = new OutboxDeliveryStore(db, () => T0, { enableDetachedRuns: true });

  // Establish a recent user-facing delivery at T0
  outbox.enqueueItem({
    itemId: "ob_init",
    runId: "run_init",
    spaceId: "sp_shop",
    compartmentId: "cmp_sp_shop",
    conversationId: "conv_1",
    runStatus: "completed",
    eventCursor: 5,
    enqueuedAtMs: T0,
  });
  const first = outbox.flushConversation("sp_shop", "conv_1", { nowMs: T0, atTurnBoundary: true });
  assert.equal(first?.disposition, "delivered");

  // Missing suspendedFiberId on immediate_approval MUST fail closed
  assert.throws(
    () =>
      outbox.enqueueItem({
        itemId: "ob_bad_approval",
        runId: "run_bad",
        spaceId: "sp_shop",
        compartmentId: "cmp_sp_shop",
        conversationId: "conv_1",
        runStatus: "suspended",
        eventCursor: 6,
        suspendedFiberId: null,
        requiresImmediateApproval: true,
      }),
    /OutboxValidationError/,
  );

  // Only 2s after previous batch (well inside 60s throttle!), human confirmation pause flushes at 0ms delay!
  const tApproval = T0 + 2_000;
  const apprEnqueue = outbox.enqueueItem({
    itemId: "ob_approval_1",
    runId: "run_approval",
    spaceId: "sp_shop",
    compartmentId: "cmp_sp_shop",
    conversationId: "conv_1",
    runStatus: "suspended",
    eventCursor: 8,
    enqueuedAtMs: tApproval,
    suspendedFiberId: "fiber_confirm_urgent",
    requiresImmediateApproval: true,
  });
  assert.equal(apprEnqueue.outcome, "enqueued");
  assert.equal(apprEnqueue.immediateEligible, true);

  const urgentBatches = outbox.flushDueBatches({ nowMs: tApproval });
  assert.equal(urgentBatches.length, 1);
  const urgent = OutboxDeliveryBatchSchema.parse(urgentBatches[0]);
  assert.equal(urgent.disposition, "immediate_approval");
  assert.equal(urgent.coalesceWindowMs, 0);
  assert.equal(urgent.deliveredThroughCursor, 8);
  assert.equal(urgent.items.length, 1);
  assert.equal(urgent.items[0]!.suspendedFiberId, "fiber_confirm_urgent");

  const cursorAfterApproval = OutboxDeliveryCursorSchema.parse(outbox.getCursor("sp_shop", "conv_1"));
  assert.equal(cursorAfterApproval.disposition, "immediate_approval");
  assert.equal(cursorAfterApproval.coalesceWindowMs, 0);

  // Subsequent normal item STILL obeys the 60s window (immediate_approval never destroys default coalesceWindowMs!)
  outbox.enqueueItem({
    itemId: "ob_normal_after_urgent",
    runId: "run_after",
    spaceId: "sp_shop",
    compartmentId: "cmp_sp_shop",
    conversationId: "conv_1",
    runStatus: "completed",
    eventCursor: 9,
    enqueuedAtMs: tApproval + 1_000,
  });
  assert.equal(outbox.flushConversation("sp_shop", "conv_1", { nowMs: tApproval + 10_000 }), null);
  const afterNormal = outbox.flushConversation("sp_shop", "conv_1", { nowMs: tApproval + 62_000 });
  assert.equal(afterNormal?.disposition, "delivered");
  assert.equal(afterNormal?.coalesceWindowMs, OUTBOX_DEFAULT_COALESCE_WINDOW_MS);

  // Protocol-level no new finding settles silently: advances audit watermark with items: []
  const tSilent = tApproval + 65_000;
  outbox.enqueueItem({
    itemId: "ob_silent_1",
    runId: "run_silent",
    spaceId: "sp_shop",
    compartmentId: "cmp_sp_shop",
    conversationId: "conv_1",
    runStatus: "completed",
    eventCursor: 14,
    enqueuedAtMs: tSilent,
    noNewFinding: true,
  });
  const silentBatch = outbox.flushConversation("sp_shop", "conv_1", { nowMs: tSilent });
  assert.ok(silentBatch);
  assert.equal(silentBatch.disposition, "suppressed_no_new_finding");
  assert.deepEqual(silentBatch.items, []);
  assert.equal(silentBatch.deliveredThroughCursor, 14);
  const silentCursor = OutboxDeliveryCursorSchema.parse(outbox.getCursor("sp_shop", "conv_1"));
  assert.equal(silentCursor.disposition, "suppressed_no_new_finding");
  assert.deepEqual(silentCursor.items, []);
  assert.equal(silentCursor.deliveredThroughCursor, 14);

  // Purge isolation: conversation & compartment purges delete only target rows
  outbox.enqueueItem({
    itemId: "ob_other_space",
    runId: "run_other",
    spaceId: "sp_other",
    compartmentId: "cmp_sp_other",
    conversationId: "conv_other",
    runStatus: "completed",
    eventCursor: 20,
    enqueuedAtMs: tSilent,
  });
  const convPurge = outbox.purgeByConversation("sp_shop", "conv_1");
  assert.ok(convPurge.deletedItems >= 4 && convPurge.deletedCursors === 1);
  assert.equal(outbox.getCursor("sp_shop", "conv_1"), null);
  assert.equal(outbox.listPendingItems("sp_other", "conv_other").length, 1);

  const cmpPurge = outbox.purgeByCompartment("cmp_sp_other", { spaceId: "sp_other" });
  assert.equal(cmpPurge.deletedItems, 1);
  assert.equal(outbox.listPendingItems("sp_other", "conv_other").length, 0);
});

test("A3-Outbox-4: monotonic cursor survives DELETE + VACUUM, post-shred compartment.shredded survives purge, and 409/410 builders are strict", (t) => {
  const { store, db } = openFullTempDaemonStore(t);
  const now = 1_766_600_050_000;

  store.createSpace({ id: "sp_a", name: "空间 A", status: "active", mountedFolders: [], tags: [] }, 1);
  store.createSpace({ id: "sp_b", name: "空间 B", status: "active", mountedFolders: [], tags: [] }, 1);
  for (let i = 1; i <= 3; i += 1) {
    store.emitEvent({ type: "runtime.turn", spaceId: "sp_a", entityId: `turn_${i}`, authorityEpoch: 1, payload: { compartmentId: "cmp_sp_a", step: i } });
  }
  const cursorBeforeShred = getLatestMonotonicDaemonCursor(db);
  assert.ok(cursorBeforeShred >= 5);

  // Shred sp_a (deletes daemon_events rows + runs strict WAL TRUNCATE & VACUUM)
  const purgeA = purgeDaemonCompartmentData(db, "cmp_sp_a", "sp_a");
  assert.ok(purgeA.deletedEvents >= 4);

  // CRITICAL: cursor MUST NOT regress backward after DELETE + VACUUM!
  assert.equal(getLatestMonotonicDaemonCursor(db), cursorBeforeShred);
  assert.deepEqual(
    SnapshotCursorMetaSchema.parse(buildSnapshotCursorMeta(cursorBeforeShred, { includeCursorAlias: true, includeStreamCursorAlias: true })),
    { snapshotCursor: cursorBeforeShred, cursor: cursorBeforeShred, streamCursor: cursorBeforeShred },
  );

  // Emit post-shred `compartment.shredded` tombstone strictly AFTER shred with spaceId: null
  const draft = buildCompartmentShreddedEventDraft({
    compartmentId: "cmp_sp_a",
    shreddedSpaceId: "sp_a",
    shreddedAtMs: now + 100,
    reason: "user_forget_space",
    authorityEpoch: 2,
  });
  assert.equal(draft.spaceId, null);
  assert.deepEqual(CompartmentShreddedEventPayloadSchema.parse(draft.payload), draft.payload);
  assert.equal("deletedEvents" in draft.payload, false, "must never spread raw purge outcome fields");

  const tombstoneEv = store.emitEvent({
    type: draft.type,
    spaceId: draft.spaceId,
    entityId: draft.entityId,
    authorityEpoch: 2,
    payload: draft.payload,
  });
  assert.equal(tombstoneEv.cursor, cursorBeforeShred + 1);
  const validatedEv = validateCompartmentShreddedDaemonEvent(tombstoneEv);
  assert.equal(validatedEv.spaceId, null);

  // Shredding ANOTHER space sp_b MUST NOT delete sp_a's `compartment.shredded` tombstone!
  purgeDaemonCompartmentData(db, "cmp_sp_b", "sp_b");
  const surviving = db
    .prepare(`SELECT cursor, type, space_id FROM daemon_events WHERE cursor = ?`)
    .get(tombstoneEv.cursor) as { cursor: number; type: string; space_id: string | null } | undefined;
  assert.ok(surviving);
  assert.equal(surviving.type, "compartment.shredded");
  assert.equal(surviving.space_id, null);
  assert.equal(getLatestMonotonicDaemonCursor(db), tombstoneEv.cursor);

  // Structured 410 & 409 builders (including wake_rejected omitting `error` invariant!)
  const body410 = buildCompartmentShredded410Body({
    compartmentId: "cmp_sp_a",
    shreddedSpaceId: "sp_a",
    shreddedAtMs: now + 100,
    snapshotCursor: 6,
  });
  assert.deepEqual(CompartmentShreddedErrorSchema.parse(body410), body410);
  assert.equal(body410.code, "compartment_shredded");

  const wake409 = buildStructured409Body({
    code: "wake_rejected",
    error: "must_be_omitted_for_wake_rejected",
    fiberId: "fib_1",
    wakeState: "NeedsReauthorization",
    reason: "MandateFingerprintChanged",
    snapshotCursor: 6,
  });
  assert.deepEqual(ApiConflictErrorSchema.parse(wake409), wake409);
  assert.equal("error" in wake409, false, "wake_rejected 409 MUST omit error field");

  const settled409 = buildStructured409Body({
    code: "already_settled",
    error: "FiberAlreadySettled: 'fib_1' is 'resumed'",
    status: "already_settled",
    fiberId: "fib_1",
    snapshotCursor: 6,
  });
  assert.deepEqual(ApiConflictErrorSchema.parse(settled409), settled409);
});

test("A3-Outbox-5: live Daemon + WsHub streams s2.run_* & outbox.* in cursor order and /s2/runs returns strict G1 schemas", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-a3-ws-outbox-"));
  const faux = fauxProvider({ api: "openai-responses", provider: "faux-a3-outbox" });
  const models = createModels();
  models.setProvider(faux.provider);

  const daemon = await createDaemon({
    dataDir: path.join(dir, "data"),
    port: 0,
    models,
    disableExternalHarnesses: true,
    watchS2Assets: false,
    enableDetachedRuns: true,
    defaultModel: { provider: faux.provider.id, modelId: faux.models[0]!.id },
    authenticator({ authorization }): DaemonAuthContext {
      if (authorization === "Bearer owner") return { ok: true, principal: "shopkeeper", isHuman: true };
      if (authorization === "Bearer bot") return { ok: true, principal: "bot:helper", isHuman: false, spaceId: "shop" };
      return { ok: false };
    },
  });
  t.after(async () => {
    try { await daemon.close(); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  const api = async (method: "GET" | "POST", route: string, body?: unknown) => {
    const res = await fetch(daemon.url + route, {
      method,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      headers: { authorization: "Bearer owner", "content-type": "application/json" },
    });
    return { status: res.status, json: (await res.json()) as Record<string, unknown> };
  };

  assert.equal((await api("POST", "/api/spaces", { id: "shop", name: "花店" })).status, 201);
  const outbox = new OutboxDeliveryStore(daemon.store.getDatabase(), () => Date.now(), { enableDetachedRuns: true });

  const openWs = (token: string) =>
    new Promise<{ ws: WebSocket; events: DaemonEvent[]; waitForCount: (n: number) => Promise<void> }>((resolve, reject) => {
      const ws = new WebSocket(`${daemon.wsUrl}?afterCursor=${daemon.store.getLatestCursor()}`, {
        headers: { authorization: `Bearer ${token}` },
      });
      const events: DaemonEvent[] = [];
      const waiters: Array<() => void> = [];
      ws.on("message", (raw) => {
        const msg = JSON.parse(raw.toString("utf8")) as { type: string; event?: DaemonEvent };
        if (msg.type === "event" && msg.event) {
          events.push(msg.event);
          for (const fn of waiters.splice(0)) fn();
        } else if (msg.type === "synced") {
          resolve({
            ws,
            events,
            waitForCount: async (n: number) => {
              const deadline = Date.now() + 3_000;
              while (events.length < n && Date.now() < deadline) {
                await new Promise<void>((r) => {
                  const timer = setTimeout(r, 50);
                  waiters.push(() => { clearTimeout(timer); r(); });
                });
              }
            },
          });
        }
      });
      ws.on("error", reject);
    });

  const humanWs = await openWs("owner");
  const botWs = await openWs("bot");
  t.after(() => { humanWs.ws.close(); botWs.ws.close(); });

  const emitDeps = { store: daemon.store, kernel: daemon.kernel, memoryStore: daemon.memoryStore };
  const evStart = emitS2RunStartedEvent(emitDeps, { spaceId: "shop", runId: "run_demo_1", attemptId: "att_demo_1", conversationId: "conv_ws" });
  const evUpd = emitS2RunUpdatedEvent(emitDeps, { spaceId: "shop", runId: "run_demo_1", attemptId: "att_demo_1", runStatus: "running", phase: "tool_write" });
  const evSettle = emitS2RunSettledEvent(emitDeps, {
    spaceId: "shop",
    runId: "run_demo_1",
    attemptId: "att_demo_1",
    conversationId: "conv_ws",
    runStatus: "suspended",
    suspendedFiberId: "fib_ws_1",
  });
  assert.ok(evStart && evUpd && evSettle);

  const dispatched = enqueueAndDispatchDetachedRunToOutbox({
    deps: emitDeps,
    outbox,
    item: {
      itemId: "ob_ws_urgent",
      runId: "run_demo_1",
      attemptId: "att_demo_1",
      spaceId: "shop",
      compartmentId: "cmp_shop",
      conversationId: "conv_ws",
      runStatus: "suspended",
      eventCursor: evSettle.cursor,
      suspendedFiberId: "fib_ws_1",
      requiresImmediateApproval: true,
    },
  });
  assert.equal(dispatched.deliveredBatch?.disposition, "immediate_approval");
  assert.equal(dispatched.deliveredBatch?.coalesceWindowMs, 0);
  assert.ok(dispatched.enqueuedEvent && dispatched.deliveredEvent);

  // Silent no-finding run records watermark without emitting noisy user outbox event
  const silentDispatch = enqueueAndDispatchDetachedRunToOutbox({
    deps: emitDeps,
    outbox,
    item: {
      itemId: "ob_ws_silent",
      runId: "run_demo_2",
      spaceId: "shop",
      compartmentId: "cmp_shop",
      conversationId: "conv_ws",
      runStatus: "completed",
      eventCursor: dispatched.deliveredEvent.cursor + 1,
      noNewFinding: true,
    },
  });
  assert.equal(silentDispatch.deliveredBatch?.disposition, "suppressed_no_new_finding");
  assert.equal(silentDispatch.enqueuedEvent, null);
  assert.equal(silentDispatch.deliveredEvent, null);

  // Verify unused helper export works cleanly when nothing is pending
  assert.deepEqual(flushDueOutboxBatchesAndBroadcast({ deps: emitDeps, outbox }), []);
  assert.ok(emitOutboxItemEnqueuedEvent);

  await humanWs.waitForCount(5);
  assert.deepEqual(
    humanWs.events.map((e) => e.type),
    ["s2.run_started", "s2.run_updated", "s2.run_settled", "outbox.item_enqueued", "outbox.batch_delivered"],
  );
  for (let i = 1; i < humanWs.events.length; i += 1) {
    assert.ok(humanWs.events[i]!.cursor > humanWs.events[i - 1]!.cursor, "WS cursors must be strictly increasing");
  }
  // Non-human client MUST NOT see personal s2.run_* or outbox.* events
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(botWs.events.length, 0);

  // Live HTTP GET /s2/runs/:runId & POST /s2/runs/:runId/stop strictly match frozen G1 contracts
  faux.setResponses([() => fauxAssistantMessage([fauxText("今日花材备货整理完成，已核对全部供应商报价。")])]);
  const accepted = await api("POST", "/api/runtime/turn", {
    spaceId: "shop",
    conversationId: "conv_http",
    prompt: "整理今日花材备货",
    detachOnDisconnect: true,
    clientRequestId: "creq_http_1",
    stream: false,
  });
  assert.equal(accepted.status, 202);
  const runId = String(accepted.json.runId);
  const deadline = Date.now() + 4_000;
  while (Date.now() < deadline) {
    const rec = daemon.store.attempts.getLatestByRunId("shop", runId);
    if (rec && rec.status !== "running") break;
    await new Promise((r) => setTimeout(r, 15));
  }

  const runViewRes = await api("GET", `/api/spaces/shop/s2/runs/${runId}`);
  assert.equal(runViewRes.status, 200);
  const parsedView = DetachedRunStatusViewSchema.parse(runViewRes.json);
  assert.equal(typeof parsedView.snapshotCursor, "number");
  assert.ok(parsedView.twoLineReceipt?.actionLine);
  assert.ok(parsedView.pyramidSummary?.headline);
  assert.ok(Array.isArray(parsedView.touchedNotes));

  const stopRes = await api("POST", `/api/spaces/shop/s2/runs/${runId}/stop`, {});
  assert.equal(stopRes.status, 200);
  const parsedStop = S2RunStopResponseSchema.parse(stopRes.json);
  assert.equal(parsedStop.alreadyTerminal, true);
  assert.equal(typeof parsedStop.snapshotCursor, "number");
});

test("A3-Outbox-6: R1 regressions — immediate_approval jumps >64 normal backlog at 0ms, purgeByConversation wipes DB/WAL 0 bytes, and turn-boundary flush delivers held batch", async (t) => {
  // [R1-m4] & [R2-m3] File-backed SQLite + WAL test
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-a3-r1-outbox-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const dbPath = path.join(dir, "outbox.sqlite");
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA journal_mode = WAL;");
  let now = 1_766_900_000_000;
  const outbox = new OutboxDeliveryStore(db, () => now, { enableDetachedRuns: true });

  const backlogSentinel = "OUTBOX_PURGE_SENTINEL_774411";
  for (let i = 1; i <= 70; i += 1) {
    outbox.enqueueItem({
      itemId: `ob_norm_${i}`,
      runId: `run_norm_${i}`,
      spaceId: "sp_q",
      compartmentId: "cmp_sp_q",
      conversationId: "conv_q",
      runStatus: "completed",
      eventCursor: i,
      enqueuedAtMs: now,
      pyramidSummary: { headline: `${backlogSentinel} item ${i}`, artifactRefs: [], evidenceBullets: [] },
    });
  }
  outbox.enqueueItem({
    itemId: "ob_urgent_71",
    runId: "run_urgent_71",
    spaceId: "sp_q",
    compartmentId: "cmp_sp_q",
    conversationId: "conv_q",
    runStatus: "suspended",
    suspendedFiberId: "fib_urgent_71",
    eventCursor: 71,
    enqueuedAtMs: now,
  });

  // At 0ms, urgent item #71 MUST bypass the 70-item (>64) normal pending backlog WITHOUT advancing deliveredThroughCursor past undelivered items (`R2-B1`)!
  const urgentBatch = outbox.flushConversation("sp_q", "conv_q", { nowMs: now });
  assert.ok(urgentBatch, "urgent item must deliver at 0ms even behind 70 normal items");
  assert.equal(urgentBatch.disposition, "immediate_approval");
  assert.deepEqual(urgentBatch.items.map((x) => x.itemId), ["ob_urgent_71"]);
  assert.equal(urgentBatch.deliveredThroughCursor, 0, "[R2-B1] urgent preempt MUST NOT leap deliveredThroughCursor past undelivered items 1..70");
  assert.equal(outbox.getCursor("sp_q", "conv_q")?.deliveredThroughCursor, 0);
  const remainingNormal = Number(
    (db.prepare(`SELECT COUNT(*) AS cnt FROM ${OUTBOX_DELIVERY_ITEMS_TABLE} WHERE space_id = ? AND conversation_id = ? AND delivered_at_ms IS NULL`).get("sp_q", "conv_q") as { cnt: number }).cnt,
  );
  assert.equal(remainingNormal, 70, "70 normal items remain held in 60s window");

  // After 60s, first 64 normal items (1..64) deliver -> contiguous watermark advances strictly to 64
  const batch64 = outbox.flushConversation("sp_q", "conv_q", { nowMs: now + 60_000 });
  assert.ok(batch64);
  assert.equal(batch64.disposition, "coalesced");
  assert.equal(batch64.items.length, 64);
  assert.equal(batch64.deliveredThroughCursor, 64, "[R2-B1] watermark must advance to contiguous delivered prefix 64");

  // After another 60s, remaining 6 normal items (65..70) deliver -> contiguous watermark advances cleanly to 71 (zero lost items)
  const batchTail = outbox.flushConversation("sp_q", "conv_q", { nowMs: now + 120_000 });
  assert.ok(batchTail);
  assert.equal(batchTail.disposition, "coalesced");
  assert.equal(batchTail.items.length, 6);
  assert.equal(batchTail.deliveredThroughCursor, 71, "[R2-B1] once all items 1..70 deliver, watermark advances strictly to 71");
  assert.equal(outbox.getCursor("sp_q", "conv_q")?.deliveredThroughCursor, 71);
  assert.equal(outbox.listPendingItems("sp_q", "conv_q").length, 0);

  // [R2-m3] purgeByConversation wipes DB + WAL to 0 residual sentinel bytes
  const purged = outbox.purgeByConversation("sp_q", "conv_q");
  assert.equal(purged.deletedItems, 71);
  assert.equal(purged.deletedCursors, 1);
  db.close();
  const rawBytes = Buffer.concat(
    [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]
      .filter((p) => fs.existsSync(p))
      .map((p) => fs.readFileSync(p)),
  );
  assert.equal(rawBytes.includes(Buffer.from(backlogSentinel, "utf8")), false, "purgeByConversation must leave 0 residual sentinel bytes in DB/WAL");

  // [B-2] Interactive turn-boundary flush delivers held outbox items immediately when user sends a new turn
  const daemonDir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-a3-boundary-"));
  let wallMs = 1_766_950_000_000;
  const clock = { wallNowMs: () => wallMs, bootNowMs: () => 10_000, monoNowMs: () => 10_000 };
  const faux = fauxProvider({ api: "openai-responses", provider: "faux-a3-boundary" });
  const models = createModels();
  models.setProvider(faux.provider);
  const daemon = await createDaemon({
    dataDir: daemonDir,
    port: 0,
    clock,
    models,
    disableExternalHarnesses: true,
    watchS2Assets: false,
    enableDetachedRuns: true,
    defaultModel: { provider: faux.provider.id, modelId: faux.models[0]!.id },
    authenticator({ authorization }): DaemonAuthContext {
      return authorization === "Bearer owner" ? { ok: true, principal: "owner", isHuman: true } : { ok: false };
    },
  });
  t.after(async () => {
    try { await daemon.close(); } finally { fs.rmSync(daemonDir, { recursive: true, force: true }); }
  });
  const api = async (method: "GET" | "POST", route: string, body?: unknown) => {
    const res = await fetch(daemon.url + route, {
      method,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      headers: { authorization: "Bearer owner", "content-type": "application/json" },
    });
    return { status: res.status, json: (await res.json()) as Record<string, unknown> };
  };

  assert.equal((await api("POST", "/api/spaces", { id: "sp_tb", name: "Turn Boundary" })).status, 201);
  faux.setResponses([
    () => fauxAssistantMessage([fauxText("Detached task settled before turn boundary.")]),
    () => fauxAssistantMessage([fauxText("Interactive turn completed.")]),
  ]);
  const det = await api("POST", "/api/runtime/turn", {
    spaceId: "sp_tb", conversationId: "conv_tb", prompt: "Off-page work",
    detachOnDisconnect: true, clientRequestId: "creq_tb_1", stream: false,
  });
  assert.equal(det.status, 202);
  const waitPendingEnd = Date.now() + 4_000;
  while (Date.now() < waitPendingEnd && daemon.outboxDeliveryStore.listPendingItems("sp_tb", "conv_tb").length === 0) {
    await new Promise((r) => setTimeout(r, 15));
  }
  assert.equal(daemon.outboxDeliveryStore.listPendingItems("sp_tb", "conv_tb").length, 1);
  assert.equal(daemon.outboxDeliveryStore.getCursor("sp_tb", "conv_tb"), null, "held before 60s window expires");

  // Send an interactive turn at t+5s (well inside 60s window!) -> turn-boundary flush delivers the held item!
  wallMs += 5_000;
  const interactive = await api("POST", "/api/runtime/turn", {
    spaceId: "sp_tb", conversationId: "conv_tb", prompt: "Interactive follow-up", stream: false,
  });
  assert.equal(interactive.status, 200);
  const deliveredCursor = daemon.outboxDeliveryStore.getCursor("sp_tb", "conv_tb");
  assert.ok(deliveredCursor, "interactive turn boundary must flush held outbox items");
  assert.equal(deliveredCursor.items.length, 1);
  assert.equal(daemon.outboxDeliveryStore.listPendingItems("sp_tb", "conv_tb").length, 0);
});
