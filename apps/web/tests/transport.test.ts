import assert from "node:assert/strict";
import test from "node:test";
import type { WorkspaceGrant } from "@silan/contracts";
import { createThreadStateLedger, makeThreadId } from "../src/state/index.ts";
import {
  buildSample409ConflictBlock,
  DaemonApiError,
  DaemonWsClient,
  IncrementalSseParser,
  mapDaemonGrants,
  presetToGrantDecision,
  projectLedgerIntoWorkbenchState,
  SilanDaemonClient,
  WorkspaceController,
  type WsClientSocket,
} from "../src/transport/index.ts";
import { mapDaemonNote } from "../src/transport/daemon-hydration.ts";
import {
  reduceSaveNoteOperationsLocally,
  reduceUpdateSurfaceQty,
} from "../src/transport/workbench-reducers.ts";
import {
  buildInitialDraftMap,
  buildNoteEditOperations,
  partitionNoteBlocks,
  serializeProseBlocks,
} from "../src/workbench/note-markdown-codec.ts";
import {
  createInitialWorkbenchState,
  DEMO_FIBER_GRANT,
  DEMO_NOTE_KYOTO,
  DEMO_SPACE_LIFE,
} from "../src/workbench/demo-seed.ts";

class FakeSocket implements WsClientSocket {
  readyState = 0;
  readonly sent: string[] = [];
  closed = false;
  private readonly listeners = new Map<string, Set<(ev: unknown) => void>>();

  addEventListener(type: "open" | "close" | "error" | "message", listener: (ev: unknown) => void): void {
    const set = this.listeners.get(type) ?? new Set();
    set.add(listener);
    this.listeners.set(type, set);
  }

  removeEventListener(type: "open" | "close" | "error" | "message", listener: (ev: unknown) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.closed = true;
    this.readyState = 3;
    this.emit("close", {});
  }

  open(): void {
    this.readyState = 1;
    this.emit("open", {});
  }

  receiveJson(payload: unknown): void {
    this.emit("message", { data: JSON.stringify(payload) });
  }

  dropNetwork(): void {
    this.readyState = 3;
    this.emit("close", {});
  }

  private emit(type: string, ev: unknown): void {
    for (const fn of this.listeners.get(type) ?? []) {
      fn(ev);
    }
  }
}

test("IncrementalSseParser parses multi-chunk UTF-8 SSE frames accurately", () => {
  const parser = new IncrementalSseParser();
  const part1 = parser.feed("event: token\ndata: {\"delta\":\"你好");
  assert.equal(part1.length, 0);

  const part2 = parser.feed(" Silan\"}\n\nevent: done\ndata: {\"ok\":true}\n\n");
  assert.equal(part2.length, 2);
  assert.equal(part2[0]?.event, "token");
  assert.equal(part2[0]?.data, '{"delta":"你好 Silan"}');
  assert.equal(part2[1]?.event, "done");
  assert.equal(part2[1]?.data, '{"ok":true}');
});

test("[B-1] mapDaemonGrants maps real @silan/contracts WorkspaceGrant (id + canonicalMountRoot) cleanly", () => {
  const wireGrant: WorkspaceGrant = {
    id: "grant_real_01",
    compartmentId: "cmp_sp_1",
    spaceId: "sp_1",
    ownerActorId: "human:owner",
    actorScope: "silan:brain",
    actionClass: "s2.files_patch_batch",
    effectClass: "reversible",
    canonicalMountRoot: "/Users/owner/ShopOrders",
    authorityEpoch: 1,
    mandateFingerprint: "a".repeat(64),
    status: "active",
    term: { kind: "until_revoked" },
    grantVersion: 1,
    sourceFiberId: null,
    sourceBatchId: null,
    proposalDigestSha256: null,
    grantedAtMs: 1_700_000_000_000,
    revokedAtMs: null,
    revokedReason: null,
    createdAtMs: 1_700_000_000_000,
    updatedAtMs: 1_700_000_000_000,
  };
  const mapped = mapDaemonGrants([wireGrant]);
  assert.equal(mapped.length, 1);
  assert.equal(mapped[0]?.grantId, "grant_real_01");
  assert.equal(mapped[0]?.mountRoot, "/Users/owner/ShopOrders");
  assert.equal(mapped[0]?.scopeName, "ShopOrders");
  assert.equal(mapped[0]?.status, "active");
});

test("[M-1] & [m-1] presetToGrantDecision('today') targets local 23:59:59.999 and 409 highlightRange aligns cleanly", () => {
  const morning = new Date(2026, 11, 25, 9, 15, 0, 0).getTime();
  const digest = "b".repeat(64);
  const decision = presetToGrantDecision("today", digest, undefined, morning);
  assert.equal(decision.mode, "entrust");
  if (decision.mode === "entrust" && decision.overrideTerm?.kind === "finite") {
    const exp = new Date(decision.overrideTerm.expiresAtMs);
    assert.equal(exp.getFullYear(), 2026);
    assert.equal(exp.getMonth(), 11);
    assert.equal(exp.getDate(), 25);
    assert.equal(exp.getHours(), 23);
    assert.equal(exp.getMinutes(), 59);
    assert.equal(exp.getSeconds(), 59);
    assert.equal(exp.getMilliseconds(), 999);
  } else {
    assert.fail("Expected finite overrideTerm for today preset");
  }

  const block = buildSample409ConflictBlock(5);
  assert.ok(block.humanVersion.highlightRange);
  const [hs, he] = block.humanVersion.highlightRange!;
  assert.equal(block.humanVersion.text.slice(hs, he), "宇治抹茶体验加奈良半日散步");
  assert.ok(block.agentProposal.highlightRange);
  const [as, ae] = block.agentProposal.highlightRange!;
  assert.equal(block.agentProposal.text.slice(as, ae), "宇治平等院半日慢逛并留出午后茶室休息");
});

test("SilanDaemonClient parses 409 revision_conflict and 410 compartment_shredded into structured DaemonApiError", async () => {
  const client409 = new SilanDaemonClient({
    baseUrl: "http://127.0.0.1:4799",
    getAuthToken: () => "tok_test",
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          error: "Revision mismatch",
          code: "revision_conflict",
          noteId: "note_1",
          expectedRevision: 3,
          actualRevision: 4,
          conflicts: [
            {
              blockId: "blk_1",
              kind: "modified",
              currentContent: "最新正文",
              reason: "Base revision 3 is stale behind current revision 4",
            },
          ],
        }),
        { status: 409, headers: { "Content-Type": "application/json" } },
      ),
  });

  await assert.rejects(
    () =>
      client409.editNote("sp_1", "note_1", {
        baseRevision: 3,
        operations: [{ op: "update", blockId: "blk_1", content: "我的修改" }],
      }),
    (err: unknown) => {
      assert.ok(err instanceof DaemonApiError);
      assert.equal(err.status, 409);
      assert.equal(err.code, "revision_conflict");
      assert.equal(err.conflict409?.expectedRevision, 3);
      assert.equal(err.conflict409?.actualRevision, 4);
      assert.equal(err.conflict409?.conflicts?.length, 1);
      return true;
    },
  );

  const client410 = new SilanDaemonClient({
    baseUrl: "http://127.0.0.1:4799",
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          error: "Compartment shredded",
          code: "compartment_shredded",
          compartmentId: "cmp_gone",
          shreddedSpaceId: "sp_gone",
        }),
        { status: 410, headers: { "Content-Type": "application/json" } },
      ),
  });

  await assert.rejects(
    () => client410.getNote("sp_gone", "note_1"),
    (err: unknown) => {
      assert.ok(err instanceof DaemonApiError);
      assert.equal(err.status, 410);
      assert.equal(err.shredded410?.code, "compartment_shredded");
      assert.equal(err.shredded410?.compartmentId, "cmp_gone");
      return true;
    },
  );
});

test("[B-2] & [M-1] live decideApproval unlocks via releaseFiberDecision on transient 500 and C3 revoke uses resumeS2Fiber(mode=revoke)", async () => {
  const digest = "c".repeat(64);
  const resumeBodies: Array<Record<string, unknown>> = [];
  let shouldFail500 = true;

  const baseState = createInitialWorkbenchState("http://127.0.0.1:4799");
  const liveInitial = {
    ...baseState,
    connectionMode: "live" as const,
    threads: baseState.threads.map((t) => ({
      ...t,
      messages: t.messages.map((m) =>
        m.approval
          ? { ...m, approval: { ...m.approval, proposalDigestSha256: digest } }
          : m,
      ),
    })),
  };

  const controller = new WorkspaceController({
    baseUrl: "http://127.0.0.1:4799",
    initialState: liveInitial,
    autoConnect: false,
    fetchImpl: async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/resume")) {
        resumeBodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
        if (shouldFail500) {
          return new Response(JSON.stringify({ error: "TransientUpstream500" }), {
            status: 500,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response(JSON.stringify({ status: "committed", fiberId: DEMO_FIBER_GRANT }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("{}", { status: 404 });
    },
  });

  try {
    // 1) Transient 500 MUST release lock back to pending (NEVER fall through to settled!)
    const firstOk = await controller.decideApproval(DEMO_FIBER_GRANT, true, { preset: "7d" });
    assert.equal(firstOk, false);
    assert.equal(controller.getSnapshot().fiberDecisions[DEMO_FIBER_GRANT], "pending");
    assert.equal(controller.ledger.getFiberLock(DEMO_FIBER_GRANT)?.state, "pending");

    // 2) C3 revoke approval routes through resumeS2Fiber with { mode: "revoke", proposalDigestSha256 }
    shouldFail500 = false;
    const secondOk = await controller.decideApproval(DEMO_FIBER_GRANT, true, {
      isRevoke: true,
      grantId: "grant_travel_dir_01",
    });
    assert.equal(secondOk, true);
    assert.equal(resumeBodies.length, 2);
    assert.deepEqual(resumeBodies[1]?.grantDecision, { mode: "revoke", proposalDigestSha256: digest });
  } finally {
    controller.dispose();
  }
});

test("[B-2] live confirmForgetSpace retains space on 409 SpaceHasActiveLegalHold and live saveNoteParagraph refuses fake revision bump on 500", async () => {
  const baseState = createInitialWorkbenchState("http://127.0.0.1:4799");
  const liveInitial = { ...baseState, connectionMode: "live" as const };
  const targetSpaceId = liveInitial.spaces[0]!.id;
  const targetNoteId = Object.keys(liveInitial.notes)[0]!;
  const initialRev = liveInitial.notes[targetNoteId]!.revision;

  const controller = new WorkspaceController({
    baseUrl: "http://127.0.0.1:4799",
    initialState: liveInitial,
    autoConnect: false,
    fetchImpl: async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes(`/api/spaces/${targetSpaceId}`) && !url.includes("/notes")) {
        return new Response(JSON.stringify({ error: "SpaceHasActiveLegalHold", heldRecordIds: ["rec_1"] }), {
          status: 409,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ error: "DiskWriteError" }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      });
    },
  });

  try {
    const forgot = await controller.confirmForgetSpace(targetSpaceId);
    assert.equal(forgot, false);
    assert.ok(
      controller.getSnapshot().spaces.some((s) => s.id === targetSpaceId),
      "409 SpaceHasActiveLegalHold must NOT remove space from UI",
    );
    assert.match(controller.getSnapshot().toastMessage ?? "", /法定保留/);

    const saved = await controller.saveNoteParagraph(targetNoteId, "blk_p1", "新修改正文");
    assert.equal(saved, false);
    assert.equal(
      controller.getSnapshot().notes[targetNoteId]?.revision,
      initialRev,
      "Live 500 save error must NOT bump local note revision",
    );
  } finally {
    controller.dispose();
  }
});

test("DaemonWsClient enforces monotonic cursor fence, dispatches note/shred callbacks, and NEVER invokes /stop on disconnect (Rule 6)", async () => {
  const ledger = createThreadStateLedger();
  const threadId = makeThreadId("sp_1", "conv_1");
  ledger.registerThread("sp_1", "conv_1", { initialCursor: 10 });

  const requestedUrls: string[] = [];
  const client = new SilanDaemonClient({
    baseUrl: "http://127.0.0.1:4799",
    fetchImpl: async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      requestedUrls.push(url);
      if (url.endsWith("/api/ws/ticket")) {
        return new Response(JSON.stringify({ ticket: "tkt_once_1", expiresAtMs: Date.now() + 30_000 }), {
          status: 201,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("{}", { status: 200 });
    },
  });

  const sockets: Array<{ url: string; sock: FakeSocket }> = [];
  const noteEvents: string[] = [];
  const shreddedEvents: string[] = [];

  const wsClient = new DaemonWsClient({
    ledger,
    client,
    reconnectBaseMs: 50,
    createWebSocket: (url) => {
      const sock = new FakeSocket();
      sockets.push({ url, sock });
      return sock;
    },
    onNoteEvent: (ev) => noteEvents.push(ev.entityId ?? ""),
    onCompartmentShredded: (ev) => shreddedEvents.push(String(ev.payload.shreddedSpaceId ?? "")),
  });

  try {
    await wsClient.connect();
    assert.equal(sockets.length, 1);
    assert.match(sockets[0]!.url, /\/ws\?afterCursor=10&ticket=tkt_once_1$/);

    sockets[0]!.sock.open();
    assert.equal(ledger.getSnapshot().connectionState, "connected");

    sockets[0]!.sock.receiveJson({
      type: "event",
      event: {
        cursor: 15,
        type: "note.updated",
        spaceId: "sp_1",
        entityId: "note_9",
        authorityEpoch: 1,
        payload: { revision: 2 },
        timestampMs: Date.now(),
      },
    });
    assert.equal(ledger.getSnapshot().highWaterCursor, 15);
    assert.deepEqual(noteEvents, ["note_9"]);

    sockets[0]!.sock.receiveJson({
      type: "event",
      event: {
        cursor: 16,
        type: "compartment.shredded",
        spaceId: null,
        entityId: "cmp_sp_1",
        authorityEpoch: 1,
        payload: { compartmentId: "cmp_sp_1", shreddedSpaceId: "sp_1" },
        timestampMs: Date.now(),
      },
    });
    assert.deepEqual(shreddedEvents, ["sp_1"]);

    sockets[0]!.sock.dropNetwork();
    assert.equal(ledger.getSnapshot().connectionState, "reconnecting");
    assert.equal(requestedUrls.some((u) => u.includes("/stop")), false);
  } finally {
    wsClient.disconnect("unmount");
  }
  assert.equal(ledger.getSnapshot().connectionState, "disconnected");
  assert.equal(requestedUrls.some((u) => u.includes("/stop")), false);
  assert.equal(ledger.getSnapshot().threads[threadId]?.entries.every((e) => e.entry.phase !== "stopping"), true);
});

test("WorkspaceController enforces #S1 default collapsed, #S2 MRU tab close fallback, and >=520px center conservation", () => {
  const controller = new WorkspaceController({ autoConnect: false });
  const initial = controller.getSnapshot();
  assert.equal(initial.rightWorkbenchOpen, false, "#S1 = A: right workbench starts collapsed");

  controller.openRightTab("tab_note_kyoto");
  controller.openRightTab("tab_files_travel");
  controller.openRightTab("tab_art_matrix");
  assert.equal(controller.getSnapshot().activeRightTabId, "tab_art_matrix");

  controller.closeRightTab("tab_art_matrix");
  assert.equal(controller.getSnapshot().activeRightTabId, "tab_files_travel");

  controller.toggleLeftList(true);
  controller.resizeRightWorkbench(500, 1180);
  assert.equal(controller.getSnapshot().rightWorkbenchWidthPx, 500);
  assert.equal(controller.getSnapshot().leftListOpen, false);

  controller.dispose();
});

test("[R2-B1] & [R2-M2] Live SSE real Daemon events (tool_start/tool_update/tool_end/tool_call/s2_status) keep user_turn on every frame and settle to exact 2 messages without duplicate", async () => {
  const spaceId = "sp_sse_1";
  const convId = "conv_sse_1";
  const threadId = makeThreadId(spaceId, convId);
  const turnId = "turn_sse_real_1";
  const runId = "run_turn_sse_real_1";

  const baseState = createInitialWorkbenchState("http://127.0.0.1:4799");
  const liveState = {
    ...baseState,
    connectionMode: "live" as const,
    detachedRunsEnabled: false,
    activeSpaceId: spaceId,
    activeThreadId: threadId,
    spaces: [
      {
        ...baseState.spaces[0]!,
        id: spaceId,
        compartmentId: "cmp_sp_sse_1",
        kind: "personal" as const,
      },
    ],
    threads: [
      {
        ...baseState.threads[0]!,
        id: threadId,
        spaceId,
        conversationId: convId,
        messages: [],
      },
    ],
  };

  const enc = new TextEncoder();
  const sseChunks = [
    `event: meta\ndata: ${JSON.stringify({ turnId, runId, spaceId, conversationId: convId })}\n\n`,
    `event: s2_status\ndata: ${JSON.stringify({ kind: "planning", detail: "正在扫描目录资料", attempt: 1, maxAttempts: 3 })}\n\n`,
    `event: tool_start\ndata: ${JSON.stringify({ callId: "call_1", toolName: "doc_search", stepIndex: 0 })}\n\n`,
    `event: tool_update\ndata: ${JSON.stringify({ callId: "call_1", toolName: "doc_search", stream: "stdout", delta: "命中 3 份文档" })}\n\n`,
    `event: tool_end\ndata: ${JSON.stringify({ callId: "call_1", toolName: "doc_search", status: "ok", durationMs: 42 })}\n\n`,
    `event: tool_call\ndata: ${JSON.stringify({ toolCall: { id: "call_2", name: "note_patch_blocks" } })}\n\n`,
    `event: thinking_delta\ndata: ${JSON.stringify({ delta: "先比对已有记录再汇总。" })}\n\n`,
    `event: text_delta\ndata: ${JSON.stringify({ delta: "已为你完成本轮整理。" })}\n\n`,
    `event: done\ndata: ${JSON.stringify({ turnId, runId, replyText: "已为你完成本轮整理。" })}\n\n`,
  ];

  const controller = new WorkspaceController({
    baseUrl: "http://127.0.0.1:4799",
    initialState: liveState,
    autoConnect: false,
    fetchImpl: async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/api/runtime/turn")) {
        const stream = new ReadableStream<Uint8Array>({
          async start(c) {
            for (const chunk of sseChunks) {
              c.enqueue(enc.encode(chunk));
              await new Promise((r) => setTimeout(r, 2));
            }
            c.close();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "Content-Type": "text/event-stream; charset=utf-8" },
        });
      }
      if (url.includes(`/api/spaces/${spaceId}/turns`)) {
        return new Response(
          JSON.stringify({
            spaceId,
            conversationId: convId,
            turns: [
              {
                id: turnId,
                conversationId: convId,
                turnWeight: "lightweight",
                userPrompt: "帮我整理今天进展",
                assistantReply: "已为你完成本轮整理。",
                provider: null,
                modelId: null,
                speaker: null,
                mode: "local_context_only",
                citations: [],
                createdAtMs: Date.now(),
              },
            ],
            snapshotCursor: 5,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("{}", { status: 404 });
    },
  });

  const observedFrames: Array<{ count: number; hasUser: boolean; kinds: string[] }> = [];
  const unsub = controller.subscribe(() => {
    const th = controller.getSnapshot().threads.find((t) => t.id === threadId);
    if (!th || th.messages.length === 0) return;
    observedFrames.push({
      count: th.messages.length,
      hasUser: th.messages.some((m) => m.kind === "user_turn" && m.text === "帮我整理今天进展"),
      kinds: th.messages.map((m) => m.kind),
    });
  });

  try {
    await controller.submitPrompt("帮我整理今天进展");
    unsub();

    assert.ok(observedFrames.length >= 2, "Should observe streaming frames");
    for (const f of observedFrames) {
      assert.equal(f.hasUser, true, `user_turn must never vanish during streaming: ${JSON.stringify(f)}`);
    }

    const snap = controller.getSnapshot();
    const th = snap.threads.find((t) => t.id === threadId)!;
    assert.equal(th.messages.length, 2, "Settled thread must have EXACTLY 2 messages (zero duplicate assistant bubble)");
    assert.equal(th.messages[0]?.kind, "user_turn");
    assert.equal(th.messages[1]?.kind, "assistant_deep");
    assert.equal(th.messages[1]?.text, "已为你完成本轮整理。");
    assert.ok(
      th.messages[1]?.thinkingSteps?.some((s) => s.title === "doc_search" && s.status === "complete"),
      "tool_start + tool_end must reconcile into complete tool step",
    );
    assert.ok(
      th.messages[1]?.thinkingSteps?.some((s) => s.title === "note_patch_blocks"),
      "tool_call must reconcile into tool step",
    );
    assert.ok(
      snap.liveActivity.terminalLines.some((line) => line.includes("[doc_search] 命中 3 份文档")),
      "tool_update must append terminal line",
    );
    assert.match(snap.liveActivity.stepLabel, /正在扫描目录资料/);
  } finally {
    unsub();
    controller.dispose();
  }
});

test("[R2-M3] offline_demo decideApproval settles through ThreadStateLedger lock and survives later ledger events", async () => {
  const controller = new WorkspaceController({ autoConnect: false });
  try {
    const ok = await controller.decideApproval(DEMO_FIBER_GRANT, true);
    assert.equal(ok, true);
    assert.equal(controller.getSnapshot().fiberDecisions[DEMO_FIBER_GRANT], "settled");
    assert.equal(controller.ledger.getFiberLock(DEMO_FIBER_GRANT)?.state, "settled");

    // Trigger an unrelated ledger mutation (confirmForgetSpace on another space)
    await controller.confirmForgetSpace(DEMO_SPACE_LIFE);
    assert.equal(
      controller.getSnapshot().fiberDecisions[DEMO_FIBER_GRANT],
      "settled",
      "Settled demo approval MUST NOT revert to pending after later ledger notifications",
    );
  } finally {
    controller.dispose();
  }
});

test("[R2-M4] ledger projection uses PyramidReportEvidenceBullet.lead and projects real C3 revoke proposal cards", () => {
  const ledger = createThreadStateLedger();
  const spaceId = "sp_proj_1";
  const convId = "conv_proj_1";
  const threadId = makeThreadId(spaceId, convId);
  const digest = "d".repeat(64);

  ledger.registerThread(spaceId, convId, { compartmentId: "cmp_sp_proj_1", initialCursor: 1 });
  ledger.reconcileRunStatus(
    {
      runId: "run_c3_1",
      attemptId: "att_c3_1",
      attemptCount: 1,
      spaceId,
      conversationId: convId,
      turnId: null,
      clientRequestId: null,
      attemptStatus: "running",
      runStatus: "suspended",
      stopReason: null,
      suspendedFiberId: "fiber_revoke_real_1",
      replayForbidden: false,
      startedAtMs: 1000,
      endedAtMs: null,
      knownCostUsd: 0,
      costState: "none",
      effectState: "none",
      dispatchedEffectIds: [],
      unknownEffectIds: [],
      batches: [],
      notes: [],
      touchedNotes: [],
      tools: [],
      hasCommittedTurn: false,
      replyText: null,
      turn: null,
      pyramidSummary: {
        headline: "离页分析已完成",
        artifactRefs: [],
        evidenceBullets: ["已完成第一份资料核对"],
        pendingDecision: null,
      },
      snapshotCursor: 2,
    },
    2000,
  );
  ledger.registerApprovalCard(
    spaceId,
    convId,
    {
      fiberId: "fiber_revoke_real_1",
      kind: "confirmation",
      summary: "确认立即收回「进货单目录」的持续权限？",
      approvalHorizon: { kind: "once_this_turn", promotesToStandingGrant: false },
      targetMountRoot: "/tmp/workspace/进货单目录",
    },
    2100,
  );

  const base = createInitialWorkbenchState("http://127.0.0.1:4799");
  const liveState = {
    ...base,
    connectionMode: "live" as const,
    activeSpaceId: spaceId,
    activeThreadId: threadId,
    spaces: [{ ...base.spaces[0]!, id: spaceId, compartmentId: "cmp_sp_proj_1" }],
    threads: [{ ...base.threads[0]!, id: threadId, spaceId, conversationId: convId, messages: [] }],
    fiberRevokeProposals: {
      fiber_revoke_real_1: {
        grantId: "grant_real_c3_99",
        canonicalMountRoot: "/tmp/workspace/进货单目录",
        term: { kind: "until_revoked" as const },
        proposalDigestSha256: digest,
      },
    },
  };

  const projected = projectLedgerIntoWorkbenchState(liveState, ledger.getSnapshot());
  const th = projected.threads.find((t) => t.id === threadId)!;
  const msg = th.messages.find((m) => m.approval?.fiberId === "fiber_revoke_real_1");
  assert.ok(msg, "Projected message with suspended C3 revoke fiber must exist");
  assert.equal(msg.awayReport?.evidenceBullets[0]?.lead, "依据 1");
  assert.equal(msg.approval?.kind, "c3_revoke");
  assert.equal(msg.approval?.grantId, "grant_real_c3_99");
  assert.equal(msg.approval?.folderDisplayName, "进货单目录");
  assert.equal(msg.approval?.proposalDigestSha256, digest);
  assert.equal(msg.approval?.allowInPlaceTermOverride, false);
});

test("[R2-m1] cross-space workspace_grant WS event does not overwrite active space grants", async () => {
  const activeSpaceId = "sp_active_A";
  const otherSpaceId = "sp_other_B";
  const base = createInitialWorkbenchState("http://127.0.0.1:4799");
  const liveState = {
    ...base,
    connectionMode: "live" as const,
    activeSpaceId,
    grants: [
      {
        grantId: "grant_A_1",
        spaceId: activeSpaceId,
        scopeName: "目录A",
        mountRoot: "/tmp/dirA",
        termLabel: "持续有效 · 直到你撤销",
        exclusionNote: "仅整理此目录，不含外发或付款",
        status: "active" as const,
      },
    ],
  };

  let fetchedOtherSpaceGrants = false;
  const controller = new WorkspaceController({
    baseUrl: "http://127.0.0.1:4799",
    initialState: liveState,
    autoConnect: false,
    fetchImpl: async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes(`/api/spaces/${otherSpaceId}/grants`)) {
        fetchedOtherSpaceGrants = true;
        return new Response(
          JSON.stringify({ spaceId: otherSpaceId, authorizationMode: "explicit_default_b", grants: [] }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("{}", { status: 404 });
    },
  });

  try {
    // Directly invoke refreshGrantsFromDaemon via simulated cross-space WS event path
    const { refreshGrantsFromDaemon } = await import("../src/transport/live-bootstrap.ts");
    await refreshGrantsFromDaemon(
      {
        client: controller.client,
        ledger: controller.ledger,
        getState: () => controller.getSnapshot(),
        replaceState: () => {},
        patch: () => {},
      },
      otherSpaceId,
    );
    assert.equal(fetchedOtherSpaceGrants, false, "Cross-space grant event must not fetch/overwrite active space grants");
    assert.equal(controller.getSnapshot().grants.length, 1);
    assert.equal(controller.getSnapshot().grants[0]?.grantId, "grant_A_1");
  } finally {
    controller.dispose();
  }
});

test("[FE-W2b] mapDaemonNote hydrates surfaceMeta cleanly and preserves conflict409 / manual_edit_unread on WS refresh", async () => {
  const { mapDaemonNote, computeDiffHighlightRange } = await import("../src/transport/daemon-hydration.ts");
  const now = Date.now();
  const mapped = mapDaemonNote({
    id: "note_live_s1",
    spaceId: "sp_1",
    compartmentId: "cmp_sp_1",
    title: "验收笔记",
    revision: 1,
    sections: [],
    tags: [],
    createdAtMs: now,
    updatedAtMs: now,
    blocks: [
      {
        id: "b1",
        noteId: "note_live_s1",
        sectionId: null,
        position: 0,
        kind: "paragraph",
        headingLevel: null,
        content: "初始内容",
        contentHash: "h1",
        author: "user",
        attribution: { author: "user", actorId: "human:local-session", createdAtMs: now, updatedAtMs: now, revision: 1 },
      },
      {
        id: "b_surf",
        noteId: "note_live_s1",
        sectionId: null,
        position: 1,
        kind: "surface",
        headingLevel: null,
        content: JSON.stringify({
          title: "测算模块",
          formula: "单价 × 数量",
          unitPrice: 120,
          quantity: 5,
          unitLabel: "件",
          lossRate: 0.05,
        }),
        contentHash: "h2",
        author: "persona",
        attribution: { author: "persona", actorId: "silan:brain", createdAtMs: now, updatedAtMs: now, revision: 1 },
      },
    ],
  });
  assert.equal(mapped.blocks[1]?.surfaceMeta?.title, "测算模块");
  assert.equal(mapped.blocks[1]?.surfaceMeta?.formulaSummary, "单价 × 数量");
  assert.equal(mapped.blocks[1]?.surfaceMeta?.unitPrice, 120);
  assert.equal(mapped.blocks[1]?.surfaceMeta?.quantity, 5);
  assert.equal(mapped.blocks[1]?.surfaceMeta?.totalLabel, "¥630.00", "Explicit lossRate multiplies by 1 + lossRate");

  // [Minor-2]: Without explicit lossRate, domain-neutral surface total uses multiplier 1 (zero hardcoded 1.03)
  const neutralSurface = mapDaemonNote({
    id: "note_neutral_surf",
    spaceId: "sp_1",
    compartmentId: "cmp_sp_1",
    title: "通用预算单",
    revision: 1,
    sections: [],
    tags: [],
    createdAtMs: now,
    updatedAtMs: now,
    blocks: [
      {
        id: "b_neutral",
        noteId: "note_neutral_surf",
        sectionId: null,
        position: 0,
        kind: "surface",
        headingLevel: null,
        content: JSON.stringify({ title: "通用测算", formula: "单价 × 份数", unitPrice: 100, quantity: 4 }),
        contentHash: "h_n",
        author: "persona",
        attribution: { author: "persona", actorId: "silan:brain", createdAtMs: now, updatedAtMs: now, revision: 1 },
      },
    ],
  });
  assert.equal(neutralSurface.blocks[0]?.surfaceMeta?.formulaSummary, "单价 × 份数");
  assert.equal(neutralSurface.blocks[0]?.surfaceMeta?.totalLabel, "¥400.00");

  // Preserve manual_edit_unread on same-revision self-echo and preserve active conflict409
  const withConflict = {
    ...mapped,
    syncState: { kind: "conflict_pending" as const, conflictCount: 1 },
    conflict409: {
      baseRevision: 1,
      currentRevision: 2,
      preservedCleanBlockCount: 1,
      blocks: [buildSample409ConflictBlock(1)],
    },
  };
  const afterWs = mapDaemonNote(
    {
      id: "note_live_s1",
      spaceId: "sp_1",
      compartmentId: "cmp_sp_1",
      title: "验收笔记",
      revision: 2,
      sections: [],
      tags: [],
      createdAtMs: now,
      updatedAtMs: now + 1000,
      blocks: [
        {
          id: "b1",
          noteId: "note_live_s1",
          sectionId: null,
          position: 0,
          kind: "paragraph",
          headingLevel: null,
          content: "服务端更新",
          contentHash: "h3",
          author: "persona",
          attribution: { author: "persona", actorId: "silan:brain", createdAtMs: now, updatedAtMs: now + 1000, revision: 2 },
        },
      ],
    },
    withConflict,
  );
  assert.equal(afterWs.syncState.kind, "conflict_pending");
  assert.ok(afterWs.conflict409, "Unresolved 409 conflict panel must not be wiped by WS note.updated");
  assert.deepEqual(computeDiffHighlightRange("白玫瑰人工修订", "白玫瑰服务端修订"), [3, 5]);
});

test("[FE-W2b] projectLedgerIntoWorkbenchState ignores stale demo threads in liveActivity and localizes non-trivial receipts", () => {
  const ledger = createThreadStateLedger();
  // Register a ghost offline_demo thread with a suspended fiber
  ledger.registerThread("space_flower", "conv_main", { compartmentId: "cmp_demo", initialCursor: 0 });
  ledger.registerApprovalCard(
    "space_flower",
    "conv_main",
    {
      fiberId: "fiber_demo_ghost",
      kind: "confirmation",
      summary: "花店示范审批",
      approvalHorizon: { kind: "once_this_turn", promotesToStandingGrant: false },
    },
    1000,
  );

  // Register real live space/thread with a clean completed run AND a stopped run
  const spaceId = "sp_live_real";
  const convId = "conv_live_1";
  const threadId = makeThreadId(spaceId, convId);
  ledger.registerThread(spaceId, convId, { compartmentId: "cmp_live_real", initialCursor: 1 });
  ledger.reconcileRunStatus(
    {
      runId: "run_clean_1",
      attemptId: "att_clean_1",
      attemptCount: 1,
      spaceId,
      conversationId: convId,
      turnId: "turn_clean_1",
      clientRequestId: null,
      attemptStatus: "completed",
      runStatus: "completed",
      stopReason: null,
      suspendedFiberId: null,
      replayForbidden: false,
      startedAtMs: 1800,
      endedAtMs: 2000,
      knownCostUsd: 0,
      costState: "none",
      effectState: "none",
      dispatchedEffectIds: [],
      unknownEffectIds: [],
      batches: [],
      notes: [],
      touchedNotes: [],
      tools: [],
      hasCommittedTurn: true,
      replyText: "已为你整理好当前空间摘要，所有本地笔记均可直接编辑。",
      turn: {
        id: "turn_clean_1",
        conversationId: convId,
        assistantReply: "已为你整理好当前空间摘要，所有本地笔记均可直接编辑。",
        mode: null,
        createdAtMs: 2000,
      },
      twoLineReceipt: { actionLine: "已完成整理。", remainingLine: "无剩余任务。" },
      pyramidSummary: {
        headline: "已为你整理好当前空间摘要，所有本地笔记均可直接编辑。",
        artifactRefs: [],
        evidenceBullets: ["已完成整理"],
        pendingDecision: null,
      },
      snapshotCursor: 2,
    },
    2100,
  );
  ledger.reconcileRunStatus(
    {
      runId: "run_stopped_2",
      attemptId: "att_stopped_2",
      attemptCount: 1,
      spaceId,
      conversationId: convId,
      turnId: "turn_stopped_2",
      clientRequestId: null,
      attemptStatus: "interrupted",
      runStatus: "interrupted",
      stopReason: "user_stop",
      suspendedFiberId: null,
      replayForbidden: false,
      startedAtMs: 2800,
      endedAtMs: 3000,
      knownCostUsd: 0,
      costState: "none",
      effectState: "none",
      dispatchedEffectIds: [],
      unknownEffectIds: [],
      batches: [],
      notes: [],
      touchedNotes: [],
      tools: [],
      hasCommittedTurn: true,
      replyText: "已中途停止。",
      turn: {
        id: "turn_stopped_2",
        conversationId: convId,
        assistantReply: "已中途停止。",
        mode: null,
        createdAtMs: 3000,
      },
      twoLineReceipt: { actionLine: "已停止任务。", remainingLine: "剩余 1 项未写入。" },
      snapshotCursor: 3,
    },
    3100,
  );

  const base = createInitialWorkbenchState("http://127.0.0.1:4799");
  const liveState = {
    ...base,
    connectionMode: "live" as const,
    activeSpaceId: spaceId,
    activeThreadId: threadId,
    liveActivity: { ...base.liveActivity, visible: false, runId: null, stepLabel: "" },
    spaces: [{ ...base.spaces[0]!, id: spaceId, compartmentId: "cmp_live_real" }],
    threads: [{ ...base.threads[0]!, id: threadId, spaceId, conversationId: convId, messages: [] }],
  };

  const projected = projectLedgerIntoWorkbenchState(liveState, ledger.getSnapshot());
  assert.equal(projected.liveActivity.visible, false, "Ghost demo thread in ledger must NEVER trigger liveActivity bar");
  const msgs = projected.threads[0]!.messages;
  const cleanAssistant = msgs.find((m) => m.runId === "run_clean_1" && m.kind !== "user_turn");
  const stoppedAssistant = msgs.find((m) => m.runId === "run_stopped_2" && m.kind !== "user_turn");
  assert.ok(cleanAssistant, "Clean completed run message must project");
  assert.ok(stoppedAssistant, "Stopped run message must project");
  assert.equal(cleanAssistant.receipt, undefined, "Clean completed turn must not render noisy TwoLineReceipt");
  assert.equal(cleanAssistant.awayReport, undefined, "Redundant pyramidSummary identical to reply must be suppressed");
  assert.equal(stoppedAssistant.receipt?.statusTag, "已中断", "Non-trivial receipt statusTag must be localized Chinese");
  // [Minor-4a]: ReplayLockedReason must be localized Chinese with zero raw English snake_case enum leak
  assert.ok(stoppedAssistant.receipt?.replayForbiddenReason, "Interrupted run must surface localized replay lock reason");
  assert.doesNotMatch(stoppedAssistant.receipt.replayForbiddenReason, /^[a-z0-9_]+$/);
  assert.match(stoppedAssistant.receipt.replayForbiddenReason, /禁止自动重放/);
});

test("[FE-W2b] undoLastBatch always discovers newest undoable batch in activeSpaceId over stale lastBatchId", async () => {
  const spaceId = "sp_undo_live";
  const base = createInitialWorkbenchState("http://127.0.0.1:4799");
  const liveState = {
    ...base,
    connectionMode: "live" as const,
    activeSpaceId: spaceId,
    lastBatchId: "batch_old_file",
    spaces: [{ ...base.spaces[0]!, id: spaceId, compartmentId: "cmp_undo" }],
    threads: [{ ...base.threads[0]!, id: makeThreadId(spaceId, "conv_1"), spaceId, conversationId: "conv_1" }],
    notes: {},
  };

  const undoneIds: string[] = [];
  let notesRefreshed = false;
  const controller = new WorkspaceController({
    baseUrl: "http://127.0.0.1:4799",
    initialState: liveState,
    autoConnect: false,
    fetchImpl: async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith(`/api/spaces/${spaceId}/s2/batches`) && (init?.method ?? "GET") === "GET") {
        return new Response(
          JSON.stringify({
            batches: [
              { batchId: "batch_old_file", status: "committed", createdAtMs: 1000, updatedAtMs: 1000 },
              { batchId: "batch_newest_note", status: "committed", createdAtMs: 2000, updatedAtMs: 2500 },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      const undoMatch = url.match(/\/s2\/batches\/([^/]+)\/undo$/);
      if (undoMatch) {
        undoneIds.push(undoMatch[1]!);
        return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (url.endsWith(`/api/spaces/${spaceId}/notes`)) {
        notesRefreshed = true;
        return new Response(JSON.stringify({ notes: [] }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response("{}", { status: 404 });
    },
  });

  try {
    const ok = await controller.undoLastBatch();
    assert.equal(ok, true);
    assert.deepEqual(undoneIds, ["batch_newest_note"], "Must undo newest space batch, NOT stale lastBatchId");
    assert.equal(notesRefreshed, true, "Must refresh space notes after undoS2Batch");
  } finally {
    controller.dispose();
  }
});

test("[FE-W2b] deriveFiberApprovalHorizon derives valid horizon from grantProposal.term when daemon omits approvalHorizon", async () => {
  const { deriveFiberApprovalHorizon } = await import("../src/transport/live-actions.ts");
  const untilRevoked = deriveFiberApprovalHorizon({
    fiberId: "fib_1",
    spaceId: "sp_1",
    kind: "batch_coedit",
    status: "suspended",
    batchId: "b_1",
    summary: "目录持续托付",
    grantProposal: {
      spaceId: "sp_1",
      ownerActorId: "human:local-session",
      actorScope: "silan:brain",
      actionClass: "s2.files_patch_batch",
      effectClass: "reversible",
      canonicalMountRoot: "/tmp/dir",
      authorityEpoch: 1,
      mandateFingerprint: "a".repeat(64),
      term: { kind: "until_revoked" },
      proposalDigestSha256: "a".repeat(64),
    },
  });
  assert.equal(untilRevoked.kind, "until_revoked");

  const finite = deriveFiberApprovalHorizon({
    fiberId: "fib_2",
    spaceId: "sp_1",
    kind: "batch_coedit",
    status: "suspended",
    batchId: "b_2",
    summary: "7 天托付",
    grantProposal: {
      spaceId: "sp_1",
      ownerActorId: "human:local-session",
      actorScope: "silan:brain",
      actionClass: "s2.files_patch_batch",
      effectClass: "reversible",
      canonicalMountRoot: "/tmp/dir",
      authorityEpoch: 1,
      mandateFingerprint: "b".repeat(64),
      term: { kind: "finite", expiresAtMs: Date.now() + 86_400_000 },
      proposalDigestSha256: "b".repeat(64),
    },
  });
  assert.equal(finite.kind, "finite");
});

test("[Minor-3] undoLastBatch surfaces differentiated honest Chinese toast on undo_partial_conflict", async () => {
  const spaceId = "sp_partial_undo";
  const base = createInitialWorkbenchState("http://127.0.0.1:4799");
  const liveState = {
    ...base,
    connectionMode: "live" as const,
    activeSpaceId: spaceId,
    spaces: [{ ...base.spaces[0]!, id: spaceId, compartmentId: "cmp_partial" }],
    threads: [{ ...base.threads[0]!, id: makeThreadId(spaceId, "conv_1"), spaceId, conversationId: "conv_1" }],
    notes: {},
  };

  const controller = new WorkspaceController({
    baseUrl: "http://127.0.0.1:4799",
    initialState: liveState,
    autoConnect: false,
    fetchImpl: async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith(`/api/spaces/${spaceId}/s2/batches`)) {
        return new Response(
          JSON.stringify({
            batches: [{ batchId: "batch_partial_1", status: "committed", createdAtMs: 1000, updatedAtMs: 1500 }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.endsWith("/undo")) {
        return new Response(
          JSON.stringify({
            status: "undo_partial_conflict",
            alreadyUndone: false,
            batchId: "batch_partial_1",
            conflictPaths: ["pricing.txt", "notes/plan"],
            revokedCellIds: [],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.endsWith(`/api/spaces/${spaceId}/notes`)) {
        return new Response(JSON.stringify({ notes: [] }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response("{}", { status: 404 });
    },
  });

  try {
    const ok = await controller.undoLastBatch();
    assert.equal(ok, true);
    assert.match(
      controller.getSnapshot().toastMessage ?? "",
      /已保留 2 项含人工改动的条目/,
      "Partial conflict undo must honestly report preserved human-edited conflicts",
    );
  } finally {
    controller.dispose();
  }
});

test("[Minor-4] s2.fiber_suspended prefers payload.conversationId and never cross-attaches to another space", async () => {
  const spaceA = "sp_ws_A";
  const spaceB = "sp_ws_B";
  const convA = "conv_A_main";
  const convA2 = "conv_A_side";
  const base = createInitialWorkbenchState("http://127.0.0.1:4799");
  const liveState = {
    ...base,
    connectionMode: "live" as const,
    activeSpaceId: spaceA,
    activeThreadId: makeThreadId(spaceA, convA),
    spaces: [{ ...base.spaces[0]!, id: spaceA, compartmentId: "cmp_ws_A" }],
    threads: [
      { ...base.threads[0]!, id: makeThreadId(spaceA, convA), spaceId: spaceA, conversationId: convA, messages: [] },
      { ...base.threads[0]!, id: makeThreadId(spaceA, convA2), spaceId: spaceA, conversationId: convA2, messages: [] },
    ],
  };

  const fetchedFiberIds: string[] = [];
  const sockets: FakeSocket[] = [];
  const controller = new WorkspaceController({
    baseUrl: "http://127.0.0.1:4799",
    initialState: liveState,
    autoConnect: false,
    createWebSocket: () => {
      const sock = new FakeSocket();
      sockets.push(sock);
      return sock;
    },
    fetchImpl: async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("/api/ws/ticket")) {
        return new Response(JSON.stringify({ ticket: "tk_minor4" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      const fibMatch = url.match(/\/api\/spaces\/([^/]+)\/s2\/fibers\/([^/?]+)$/);
      if (fibMatch) {
        fetchedFiberIds.push(`${fibMatch[1]}:${fibMatch[2]}`);
        return new Response(
          JSON.stringify({
            fiber: {
              fiberId: fibMatch[2],
              spaceId: fibMatch[1],
              kind: "confirmation",
              status: "suspended",
              batchId: null,
              summary: "同空间侧支线挂起确认",
              approvalHorizon: { kind: "once_this_turn", promotesToStandingGrant: false },
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("{}", { status: 404 });
    },
  });

  try {
    (controller as unknown as { startWsLoop: () => void }).startWsLoop();
    await new Promise((r) => setTimeout(r, 20));
    const sock = sockets[0];
    assert.ok(sock, "WS socket should connect");
    sock.open();

    // 1. Cross-space s2.fiber_suspended without payload.conversationId and without any thread in spaceB -> MUST be ignored!
    sock.receiveJson({
      type: "event",
      event: {
        cursor: 10,
        type: "s2.fiber_suspended",
        spaceId: spaceB,
        entityId: "fib_cross_space",
        authorityEpoch: 1,
        payload: { fiberId: "fib_cross_space" },
        timestampMs: 1000,
      },
    });

    // 2. Same-space s2.fiber_suspended WITH payload.conversationId=convA2 -> MUST hydrate onto convA2, NOT active convA!
    sock.receiveJson({
      type: "event",
      event: {
        cursor: 11,
        type: "s2.fiber_suspended",
        spaceId: spaceA,
        entityId: "fib_side_A2",
        authorityEpoch: 1,
        payload: { fiberId: "fib_side_A2", conversationId: convA2 },
        timestampMs: 1001,
      },
    });
    await new Promise((r) => setTimeout(r, 30));

    assert.deepEqual(fetchedFiberIds, [`${spaceA}:fib_side_A2`], "Must ignore cross-space event without matching space thread");
    const sideThreadSnap = controller.ledger.getThreadSnapshot(makeThreadId(spaceA, convA2));
    const mainThreadSnap = controller.ledger.getThreadSnapshot(makeThreadId(spaceA, convA));
    assert.equal(sideThreadSnap?.pendingApprovals.some((a) => a.fiberId === "fib_side_A2"), true);
    assert.equal(mainThreadSnap?.pendingApprovals.some((a) => a.fiberId === "fib_side_A2"), false);
  } finally {
    controller.dispose();
  }
});

test("[B2] surface stepper preserves exact lossRate (demo 7.5%, daemon 5%, default 0%) with lossless +1/-1 round-trip", () => {
  // 1. Demo surface block (unitPrice=1600, qty=5, lossRate=0.075 -> ¥8,600.00)
  const demoState = createInitialWorkbenchState();
  const initialTotal = demoState.notes[DEMO_NOTE_KYOTO]!.blocks.find((b) => b.id === "blk_surface_01")!.surfaceMeta!
    .totalLabel;
  assert.equal(initialTotal, "¥8,600.00");

  const plusOne = reduceUpdateSurfaceQty(demoState, DEMO_NOTE_KYOTO, "blk_surface_01", 1)!;
  const statePlus = { ...demoState, ...plusOne };
  assert.equal(
    statePlus.notes[DEMO_NOTE_KYOTO]!.blocks.find((b) => b.id === "blk_surface_01")!.surfaceMeta!.totalLabel,
    "¥10,320.00",
  );
  const backMinus = reduceUpdateSurfaceQty(statePlus, DEMO_NOTE_KYOTO, "blk_surface_01", -1)!;
  assert.equal(
    backMinus.notes![DEMO_NOTE_KYOTO]!.blocks.find((b) => b.id === "blk_surface_01")!.surfaceMeta!.totalLabel,
    initialTotal,
    "Pressing + then - must return to exact initial amount without hardcoded * 1.03 drift",
  );

  // 2. Real daemon-hydrated surface with 5% lossRate and 0% (omitted) lossRate
  const now = Date.now();
  const daemonMapped = mapDaemonNote({
    id: "note_live_surf",
    spaceId: "sp_1",
    compartmentId: "cmp_1",
    title: "实时测算",
    revision: 1,
    tags: [],
    createdAtMs: now,
    updatedAtMs: now,
    sections: [],
    blocks: [
      {
        id: "blk_5pct",
        noteId: "note_live_surf",
        sectionId: null,
        position: 0,
        kind: "surface",
        headingLevel: null,
        content: JSON.stringify({ title: "5% 余量测算", unitPrice: 200, quantity: 10, lossRate: 0.05 }),
        contentHash: "h1",
        author: "user",
        attribution: { author: "user", actorId: "human:local", createdAtMs: now, updatedAtMs: now, revision: 1 },
      },
      {
        id: "blk_0pct",
        noteId: "note_live_surf",
        sectionId: null,
        position: 1,
        kind: "surface",
        headingLevel: null,
        content: JSON.stringify({ title: "零损耗测算", unitPrice: 100, quantity: 4 }),
        contentHash: "h2",
        author: "user",
        attribution: { author: "user", actorId: "human:local", createdAtMs: now, updatedAtMs: now, revision: 1 },
      },
    ],
  });
  assert.equal(daemonMapped.blocks[0]!.surfaceMeta?.lossRate, 0.05);
  assert.equal(daemonMapped.blocks[0]!.surfaceMeta?.totalLabel, "¥2,100.00");
  assert.equal(daemonMapped.blocks[1]!.surfaceMeta?.lossRate, 0);
  assert.equal(daemonMapped.blocks[1]!.surfaceMeta?.totalLabel, "¥400.00");

  const withDaemonNote = { ...demoState, notes: { ...demoState.notes, note_live_surf: daemonMapped } };
  const inc5 = reduceUpdateSurfaceQty(withDaemonNote, "note_live_surf", "blk_5pct", 1)!;
  assert.equal(inc5.notes!.note_live_surf!.blocks[0]!.surfaceMeta!.totalLabel, "¥2,310.00");
  const back5 = reduceUpdateSurfaceQty({ ...withDaemonNote, ...inc5 }, "note_live_surf", "blk_5pct", -1)!;
  assert.equal(back5.notes!.note_live_surf!.blocks[0]!.surfaceMeta!.totalLabel, "¥2,100.00");

  const inc0 = reduceUpdateSurfaceQty(withDaemonNote, "note_live_surf", "blk_0pct", 1)!;
  assert.equal(inc0.notes!.note_live_surf!.blocks[1]!.surfaceMeta!.totalLabel, "¥500.00");
});

test("[B1 / M3] note-markdown-codec & local reducer preserve forward multi-block insert order, leading surface unshift, kind updates, and H1/H2/H3 round-trip", () => {
  const baseState = createInitialWorkbenchState();
  const seeded = {
    ...baseState,
    notes: {
      ...baseState.notes,
      note_order: {
        id: "note_order",
        spaceId: "sp_1",
        title: "顺序与层级测试",
        revision: 1,
        updatedAtLabel: "刚刚",
        activeTab: "body" as const,
        syncState: { kind: "synced" as const, updatedLabel: "刚刚" },
        blocks: [
          { id: "blk_1", kind: "paragraph" as const, content: "第一段" },
          { id: "blk_s", kind: "surface" as const, content: "模块" },
        ],
        conflict409: null,
        history: [],
      },
    },
  };

  const segs = partitionNoteBlocks(seeded.notes.note_order.blocks);
  const baseDrafts = buildInitialDraftMap(segs);
  const editedDrafts = {
    ...baseDrafts,
    prose_0: "# 一级主标题\n\n## 二级小节\n\n### 三级细目\n\n补充段落",
  };
  const ops = buildNoteEditOperations(segs, editedDrafts, baseDrafts);
  const reduced = reduceSaveNoteOperationsLocally(seeded, "note_order", ops)!;
  const resultBlocks = reduced.patch.notes!.note_order!.blocks;

  assert.deepEqual(
    resultBlocks.map((b) => ({ kind: b.kind, headingLevel: b.headingLevel ?? null, content: b.content })),
    [
      { kind: "heading", headingLevel: 1, content: "一级主标题" },
      { kind: "heading", headingLevel: 2, content: "二级小节" },
      { kind: "heading", headingLevel: 3, content: "三级细目" },
      { kind: "paragraph", headingLevel: null, content: "补充段落" },
      { kind: "surface", headingLevel: null, content: "模块" },
    ],
  );

  // Round-trip serialization preserves exact #, ##, ### prefixes
  const proseOnly = resultBlocks.filter((b) => b.kind !== "surface");
  assert.equal(
    serializeProseBlocks(proseOnly),
    "# 一级主标题\n\n## 二级小节\n\n### 三级细目\n\n补充段落",
  );
});
