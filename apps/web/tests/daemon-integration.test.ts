import assert from "node:assert/strict";
import test from "node:test";
import { createThreadStateLedger, makeThreadId } from "../src/state/index.ts";
import {
  DaemonApiError,
  DaemonWsClient,
  SilanDaemonClient,
  WorkspaceController,
  type WsClientSocket,
} from "../src/transport/index.ts";
import {
  buildInitialDraftMap,
  buildNoteEditOperations,
  partitionNoteBlocks,
} from "../src/workbench/note-markdown-codec.ts";

const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
const DAEMON_URL = env.SILAN_TEST_DAEMON_URL;
const DAEMON_TOKEN = env.SILAN_TEST_DAEMON_TOKEN;
const MOUNT_DIR = env.SILAN_TEST_MOUNT_DIR;
const SEEDED_GRANT_SPACE_ID = env.SILAN_TEST_GRANT_SPACE_ID;
const SEEDED_GRANT_ID = env.SILAN_TEST_GRANT_ID;
const SEEDED_HELD_SPACE_ID = env.SILAN_TEST_HELD_SPACE_ID;

function waitForCondition(check: () => boolean, timeoutMs = 5000): Promise<void> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const timer = setInterval(() => {
      if (check()) {
        clearInterval(timer);
        resolve();
        return;
      }
      if (Date.now() - start > timeoutMs) {
        clearInterval(timer);
        reject(new Error(`Timed out after ${timeoutMs}ms waiting for real daemon event`));
      }
    }, 25);
  });
}

test("[B-1/B-2/B-3/B-4] WorkspaceController live hydration with real non-empty WorkspaceGrant, zero demo remnants, real file read, real 409 Legal Hold refusal & real 409 note conflict writeback", async () => {
  assert.ok(DAEMON_URL && DAEMON_TOKEN && MOUNT_DIR, "Isolated daemon env vars required");
  assert.ok(SEEDED_GRANT_SPACE_ID && SEEDED_GRANT_ID && SEEDED_HELD_SPACE_ID, "Seeded grant & held space IDs required");
  assert.ok(!DAEMON_URL.includes(":4731"), "Isolated test daemon must never touch production port :4731");

  const controller = new WorkspaceController({
    baseUrl: DAEMON_URL,
    autoConnect: false,
    createWebSocket: (url) => {
      const WebSocketCtor = globalThis.WebSocket as unknown as new (
        u: string,
        opts: { headers: Record<string, string> },
      ) => WsClientSocket;
      return new WebSocketCtor(url, { headers: { Origin: DAEMON_URL } });
    },
  });

  try {
    // 1. [B-1] & [B-3] Full WorkspaceController.connectToDaemon with real non-empty WorkspaceGrant
    const connected = await controller.connectToDaemon(DAEMON_TOKEN);
    assert.equal(connected, true, "connectToDaemon must succeed cleanly with real non-empty WorkspaceGrant");

    const snap = controller.getSnapshot();
    assert.equal(snap.connectionMode, "live");
    assert.equal(snap.connectionError, null);
    assert.equal(snap.detachedRunsEnabled, true);

    // [B-3] ZERO demo-seed remnants in live mode!
    assert.equal(snap.spaces.some((s) => s.id === "sp_flower_shop"), false, "Demo space must not leak into live mode");
    assert.equal(Boolean(snap.notes["note_pricing_01"]), false, "Demo note must not leak into live mode");

    // Ensure activeSpace is SEEDED_GRANT_SPACE_ID regardless of bootstrap space sort order
    if (controller.getSnapshot().activeSpaceId !== SEEDED_GRANT_SPACE_ID) {
      controller.selectSpace(SEEDED_GRANT_SPACE_ID);
      await waitForCondition(() =>
        controller.getSnapshot().grants.some((g) => g.grantId === SEEDED_GRANT_ID),
      );
    }

    const activeSnap = controller.getSnapshot();
    // [B-1] Real WorkspaceGrant (id + canonicalMountRoot) hydrated accurately
    const targetGrant = activeSnap.grants.find((g) => g.grantId === SEEDED_GRANT_ID);
    assert.ok(targetGrant, "Seeded real WorkspaceGrant must hydrate cleanly via g.id");
    assert.equal(targetGrant.mountRoot, MOUNT_DIR);
    assert.ok(targetGrant.scopeName.length > 0);
    assert.equal(targetGrant.status, "active");

    // [B-3] Real mounted file read via controller.selectFile
    const pricingFile = activeSnap.files.find((f) => f.name === "pricing-list.txt");
    assert.ok(pricingFile, "Mounted file must hydrate from daemon");
    await controller.selectFile(pricingFile.id);
    const updatedFile = controller.getSnapshot().files.find((f) => f.id === pricingFile.id);
    assert.match(updatedFile?.previewText ?? "", /青禾花艺/);

    // [B-3] Real note creation via controller.addRightTab("note")
    await controller.addRightTab("note");
    const createdNoteId = Object.keys(controller.getSnapshot().notes)[0];
    assert.ok(createdNoteId, "addRightTab('note') must create real persisted note on daemon");

    // [B-2] Real 409 note conflict detection + real server writeback via controller.resolveNoteConflict
    const noteBefore = controller.getSnapshot().notes[createdNoteId]!;
    const blockId = noteBefore.blocks[0]!.id;
    // Simulate concurrent edit on server so controller's revision becomes stale
    await controller.client.editNote(noteBefore.spaceId, createdNoteId, {
      baseRevision: noteBefore.revision,
      operations: [{ op: "update", blockId, content: "服务端并发写入的第 2 版内容" }],
    });
    // Controller still holds revision 1 -> saveNoteParagraph triggers REAL HTTP 409 revision_conflict
    const saveOk = await controller.saveNoteParagraph(createdNoteId, blockId, "用户本地手改内容");
    assert.equal(saveOk, false);
    const conflictedNote = controller.getSnapshot().notes[createdNoteId]!;
    assert.ok(conflictedNote.conflict409, "Real 409 conflict must open ThreeWayConflictPanel state");
    assert.equal(conflictedNote.conflict409.currentRevision, 2);

    // Resolve conflict -> MUST write back to real daemon with baseRevision=2 -> server advances to rev 3!
    const resolvedOk = await controller.resolveNoteConflict(createdNoteId, blockId, "kept_human");
    assert.equal(resolvedOk, true);
    const verifiedServerNote = await controller.client.getNote(noteBefore.spaceId, createdNoteId);
    assert.equal(verifiedServerNote.note.revision, 3);
    assert.equal(verifiedServerNote.note.blocks[0]?.content, "用户本地手改内容");

    // [R2-B1] Real live submitPrompt E2E: user_turn MUST persist on every streaming frame & settle to EXACTLY 2 messages
    const activeThreadId = controller.getSnapshot().activeThreadId;
    const promptText = "请汇总当前本机空间状态";
    const frameAudit: Array<{ hasUser: boolean; count: number }> = [];
    const unsubPrompt = controller.subscribe(() => {
      const th = controller.getSnapshot().threads.find((t) => t.id === activeThreadId);
      if (!th || th.messages.length === 0) return;
      frameAudit.push({
        hasUser: th.messages.some((m) => m.kind === "user_turn" && m.text === promptText),
        count: th.messages.length,
      });
    });
    try {
      await controller.submitPrompt(promptText);
    } finally {
      unsubPrompt();
    }
    assert.ok(frameAudit.length >= 1, "submitPrompt must emit reactive state updates");
    for (const frame of frameAudit) {
      assert.equal(frame.hasUser, true, `user_turn vanished during live streaming frame: ${JSON.stringify(frame)}`);
    }
    const settledThread = controller.getSnapshot().threads.find((t) => t.id === activeThreadId)!;
    assert.equal(
      settledThread.messages.length,
      2,
      `Settled live thread must contain EXACTLY 2 messages (1 user_turn + 1 assistant_deep), got ${settledThread.messages.length}`,
    );
    assert.equal(settledThread.messages[0]?.kind, "user_turn");
    assert.equal(settledThread.messages[0]?.text, promptText);
    assert.equal(settledThread.messages[1]?.kind, "assistant_deep");
    assert.ok((settledThread.messages[1]?.text ?? "").length > 0);

    // [R2-M1] Real committed note batch + controller.undoLastBatch() via GET /s2/batches (BatchCoEditManifest.status)
    const batchNoteRes = await controller.client.createNote(SEEDED_GRANT_SPACE_ID, {
      title: "批处理撤销测试笔记",
      blocks: [{ id: "blk_undo_1", kind: "paragraph", content: "批处理前的原始段落" }],
    });
    const batchNoteId = batchNoteRes.note.id;
    const stagedBatch = await controller.client.stageS2Batch(SEEDED_GRANT_SPACE_ID, {
      summary: "批量追加测试笔记段落",
      notes: [
        {
          noteId: batchNoteId,
          baseRevision: 1,
          operations: [{ op: "insert", afterBlockId: "blk_undo_1", kind: "paragraph", content: "批处理提交后新增的段落" }],
        },
      ],
    });
    if (stagedBatch.status === "suspended" && typeof stagedBatch.fiberId === "string") {
      const resumed = await controller.client.resumeS2Fiber(SEEDED_GRANT_SPACE_ID, stagedBatch.fiberId, {
        approved: true,
        continueRun: false,
      });
      assert.equal(resumed.status, "committed");
    } else {
      assert.equal(stagedBatch.status, "committed");
    }
    const afterBatchNote = await controller.client.getNote(SEEDED_GRANT_SPACE_ID, batchNoteId);
    assert.equal(afterBatchNote.note.blocks.length, 2);
    assert.equal(afterBatchNote.note.blocks[1]?.content, "批处理提交后新增的段落");

    // Ensure lastBatchId is unset so undoLastBatch MUST discover the committed BatchCoEditManifest via listS2Batches
    assert.equal(controller.getSnapshot().lastBatchId, null);
    const undoneOk = await controller.undoLastBatch();
    assert.equal(undoneOk, true, "undoLastBatch must discover real committed BatchCoEditManifest and undo cleanly");
    const restoredNote = await controller.client.getNote(SEEDED_GRANT_SPACE_ID, batchNoteId);
    assert.equal(restoredNote.note.blocks.length, 1);
    assert.equal(restoredNote.note.blocks[0]?.content, "批处理前的原始段落");

    // [B1 / M3] Multi-block insert preserves exact forward order & H1/H2/H3 headingLevel on real Daemon!
    const multiInsertNote = await controller.client.createNote(SEEDED_GRANT_SPACE_ID, {
      title: "多块正序插入回归笔记",
      blocks: [{ id: "blk_ord_1", kind: "paragraph", content: "初始段落" }],
    });
    const multiId = multiInsertNote.note.id;
    const multiHydrated = {
      id: multiId,
      spaceId: SEEDED_GRANT_SPACE_ID,
      title: multiInsertNote.note.title,
      revision: multiInsertNote.note.revision,
      updatedAtLabel: "刚刚",
      activeTab: "body" as const,
      syncState: { kind: "synced" as const, updatedLabel: "刚刚" },
      blocks: [{ id: "blk_ord_1", kind: "paragraph" as const, content: "初始段落" }],
      conflict409: null,
      history: [],
    };
    const multiSegs = partitionNoteBlocks(multiHydrated.blocks);
    const multiBase = buildInitialDraftMap(multiSegs);
    const multiDraft = {
      ...multiBase,
      [multiSegs[0]!.key]: "初始段落\n\n# 一级标题\n\n## 二级标题\n\n### 三级标题\n\n最后一段正文",
    };
    const multiOps = buildNoteEditOperations(multiSegs, multiDraft, multiBase);
    await controller.client.editNote(SEEDED_GRANT_SPACE_ID, multiId, {
      baseRevision: 1,
      operations: multiOps,
    });
    const multiReloaded = await controller.client.getNote(SEEDED_GRANT_SPACE_ID, multiId);
    assert.deepEqual(
      multiReloaded.note.blocks.map((b) => ({ kind: b.kind, headingLevel: b.headingLevel, content: b.content })),
      [
        { kind: "paragraph", headingLevel: null, content: "初始段落" },
        { kind: "heading", headingLevel: 1, content: "一级标题" },
        { kind: "heading", headingLevel: 2, content: "二级标题" },
        { kind: "heading", headingLevel: 3, content: "三级标题" },
        { kind: "paragraph", headingLevel: null, content: "最后一段正文" },
      ],
      "[B1/M3] Real Daemon GET after multi-block insert must preserve exact forward order & H1/H2/H3 headingLevel",
    );

    // [B1] Leading prose inserted before a leading surface block lands at head in exact forward order!
    const leadSurfaceNote = await controller.client.createNote(SEEDED_GRANT_SPACE_ID, {
      title: "前导模块前插回归笔记",
      blocks: [
        {
          id: "blk_lead_surf",
          kind: "surface",
          content: JSON.stringify({ title: "测算器", unitPrice: 200, quantity: 5, lossRate: 0.05 }),
        },
      ],
    });
    const leadId = leadSurfaceNote.note.id;
    const leadSegs = partitionNoteBlocks([
      {
        id: "blk_lead_surf",
        kind: "surface",
        content: JSON.stringify({ title: "测算器", unitPrice: 200, quantity: 5, lossRate: 0.05 }),
      },
    ]);
    const leadBase = buildInitialDraftMap(leadSegs);
    const leadDraft = { ...leadBase, prose_empty: "## 前导标题\n\n前导正文" };
    const leadOps = buildNoteEditOperations(leadSegs, leadDraft, leadBase);
    await controller.client.editNote(SEEDED_GRANT_SPACE_ID, leadId, {
      baseRevision: 1,
      operations: leadOps,
    });
    const leadReloaded = await controller.client.getNote(SEEDED_GRANT_SPACE_ID, leadId);
    assert.deepEqual(
      leadReloaded.note.blocks.map((b) => ({ kind: b.kind, content: b.kind === "surface" ? "SURFACE" : b.content })),
      [
        { kind: "heading", content: "前导标题" },
        { kind: "paragraph", content: "前导正文" },
        { kind: "surface", content: "SURFACE" },
      ],
      "[B1] Leading prose inserted before leading surface block must unshift at head in forward order",
    );

    // [B-2] Real 409 SpaceHasActiveLegalHold refusal MUST preserve space & never fake shred!
    const heldForgot = await controller.confirmForgetSpace(SEEDED_HELD_SPACE_ID);
    assert.equal(heldForgot, false);
    assert.ok(
      controller.getSnapshot().spaces.some((s) => s.id === SEEDED_HELD_SPACE_ID),
      "Space with active Ring-0 Legal Hold MUST remain in UI on 409 refusal",
    );
    assert.match(controller.getSnapshot().toastMessage ?? "", /法定保留/);
  } finally {
    controller.dispose();
  }
});

test("FE-W2a real isolated BE-W1 Daemon low-level protocol E2E: auth, WS ticket live sync, Rule 6 & 410 shred", async () => {
  assert.ok(DAEMON_URL && DAEMON_TOKEN && MOUNT_DIR);

  const unauthClient = new SilanDaemonClient({ baseUrl: DAEMON_URL });
  const health = await unauthClient.getHealth();
  assert.equal(health.ok, true);
  assert.equal(health.chainValid, true);
  assert.equal((await unauthClient.getAuthSession()).authenticated, false);

  await assert.rejects(
    () => unauthClient.loginSession("wrong_token_invalid"),
    (err: unknown) => err instanceof DaemonApiError && err.status === 401,
  );
  assert.equal((await unauthClient.loginSession(DAEMON_TOKEN)).authenticated, true);

  const client = new SilanDaemonClient({
    baseUrl: DAEMON_URL,
    getAuthToken: () => DAEMON_TOKEN,
  });

  const created = await client.createSpace({
    name: "可粉碎联调空间",
    description: "验证真实 WS 与 410 物理清理",
    mountedFolders: [MOUNT_DIR],
  });
  const spaceId = created.space.id;
  const boot = await client.getWorkspaceBootstrap({ includeFiles: true });

  const ledger = createThreadStateLedger();
  const threadId = makeThreadId(spaceId, "conv_e2e_1");
  ledger.registerThread(spaceId, "conv_e2e_1", {
    compartmentId: created.space.compartmentId,
    initialCursor: boot.cursor,
  });

  const receivedNoteEvents: string[] = [];
  const receivedShredEvents: string[] = [];

  const wsClient = new DaemonWsClient({
    ledger,
    client,
    baseUrl: DAEMON_URL,
    createWebSocket: (url) => {
      const WebSocketCtor = globalThis.WebSocket as unknown as new (
        u: string,
        opts: { headers: Record<string, string> },
      ) => WsClientSocket;
      return new WebSocketCtor(url, { headers: { Origin: DAEMON_URL } });
    },
    onNoteEvent: (ev) => receivedNoteEvents.push(`${ev.type}:${ev.entityId ?? ""}`),
    onCompartmentShredded: (ev) => receivedShredEvents.push(String(ev.payload.shreddedSpaceId ?? "")),
  });

  try {
    await wsClient.connect();
    await waitForCondition(() => ledger.getSnapshot().connectionState === "connected");

    const noteCreated = await client.createNote(spaceId, {
      title: "实时同步核对单",
      blocks: [{ id: "blk_1", kind: "paragraph", content: "初始版本" }],
    });
    const noteId = noteCreated.note.id;
    await client.editNote(spaceId, noteId, {
      baseRevision: 1,
      operations: [{ op: "update", blockId: "blk_1", content: "第二版" }],
    });

    await waitForCondition(() => receivedNoteEvents.includes(`note.updated:${noteId}`));
    assert.ok(ledger.getSnapshot().highWaterCursor >= boot.cursor);

    await client.deleteSpaceAndShred(spaceId);
    await waitForCondition(() => receivedShredEvents.includes(spaceId));
    assert.ok(ledger.getSnapshot().shreddedSpaceIds.includes(spaceId));
    const tombstonedThread = ledger.getSnapshot().threads[threadId];
    assert.equal(tombstonedThread?.tombstoned, true);
    assert.equal(tombstonedThread?.entries.length, 0);
    assert.equal(tombstonedThread?.turns.length, 0);
    // Rule 3 anti-resurrection: writing a draft to shredded space must be rejected
    assert.equal(ledger.setDraft(spaceId, "conv_e2e_1", "k", "resurrect").applied, false);
  } finally {
    wsClient.disconnect("unmount");
  }
  assert.equal(ledger.getSnapshot().connectionState, "disconnected");
});
