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
  SilanDaemonClient,
  WorkspaceController,
  type WsClientSocket,
} from "../src/transport/index.ts";
import { createInitialWorkbenchState } from "../src/workbench/demo-seed.ts";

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
  assert.equal(block.humanVersion.text.slice(hs, he), "洋桔梗改为本地冷库现货自提");
  assert.ok(block.agentProposal.highlightRange);
  const [as, ae] = block.agentProposal.highlightRange!;
  assert.equal(block.agentProposal.text.slice(as, ae), "洋桔梗改配森屿次日冷链（¥135.00 / 扎）");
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
        return new Response(JSON.stringify({ status: "committed", fiberId: "fiber_shop_grant_01" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("{}", { status: 404 });
    },
  });

  try {
    // 1) Transient 500 MUST release lock back to pending (NEVER fall through to settled!)
    const firstOk = await controller.decideApproval("fiber_shop_grant_01", true, { preset: "7d" });
    assert.equal(firstOk, false);
    assert.equal(controller.getSnapshot().fiberDecisions["fiber_shop_grant_01"], "pending");
    assert.equal(controller.ledger.getFiberLock("fiber_shop_grant_01")?.state, "pending");

    // 2) C3 revoke approval routes through resumeS2Fiber with { mode: "revoke", proposalDigestSha256 }
    shouldFail500 = false;
    const secondOk = await controller.decideApproval("fiber_shop_grant_01", true, {
      isRevoke: true,
      grantId: "grant_flower_dir_01",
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

  controller.openRightTab("tab_note_pricing");
  controller.openRightTab("tab_files_shop");
  controller.openRightTab("tab_browser_qinghe");
  assert.equal(controller.getSnapshot().activeRightTabId, "tab_browser_qinghe");

  controller.closeRightTab("tab_browser_qinghe");
  assert.equal(controller.getSnapshot().activeRightTabId, "tab_files_shop");

  controller.toggleLeftList(true);
  controller.resizeRightWorkbench(500, 1180);
  assert.equal(controller.getSnapshot().rightWorkbenchWidthPx, 500);
  assert.equal(controller.getSnapshot().leftListOpen, false);

  controller.dispose();
});
