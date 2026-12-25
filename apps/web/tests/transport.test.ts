import assert from "node:assert/strict";
import test from "node:test";
import { createThreadStateLedger, makeThreadId } from "../src/state/index.ts";
import {
  DaemonApiError,
  DaemonWsClient,
  IncrementalSseParser,
  SilanDaemonClient,
  WorkspaceController,
  type WsClientSocket,
} from "../src/transport/index.ts";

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

    // Simulate sudden observer drop & unmount: Rule 6 guarantees zero `/stop` HTTP calls
    sockets[0]!.sock.dropNetwork();
    assert.equal(ledger.getSnapshot().connectionState, "reconnecting");
    assert.equal(
      requestedUrls.some((u) => u.includes("/stop")),
      false,
      "WS drop must never invoke /stop",
    );
  } finally {
    wsClient.disconnect("unmount");
  }
  assert.equal(ledger.getSnapshot().connectionState, "disconnected");
  assert.equal(
    requestedUrls.some((u) => u.includes("/stop")),
    false,
    "WS unmount disconnect must never invoke /stop",
  );
  assert.equal(ledger.getSnapshot().threads[threadId]?.entries.every((e) => e.entry.phase !== "stopping"), true);
});

test("WorkspaceController enforces #S1 default collapsed, #S2 MRU tab close fallback, and >=520px center conservation", () => {
  const controller = new WorkspaceController({ autoConnect: false });
  const initial = controller.getSnapshot();
  assert.equal(initial.rightWorkbenchOpen, false, "#S1 = A: right workbench starts collapsed");

  // Visit note -> files -> browser, then close browser -> MRU must return to files (not note)
  controller.openRightTab("tab_note_pricing");
  controller.openRightTab("tab_files_shop");
  controller.openRightTab("tab_browser_qinghe");
  assert.equal(controller.getSnapshot().activeRightTabId, "tab_browser_qinghe");

  controller.closeRightTab("tab_browser_qinghe");
  assert.equal(
    controller.getSnapshot().activeRightTabId,
    "tab_files_shop",
    "#S2 = A: closing active tab falls back to MRU tab",
  );

  // Dragging right pane wide at 1180px viewport (48 + 216 + 500 = 764 -> center 416 < 520) auto-collapses left list first
  controller.toggleLeftList(true);
  controller.resizeRightWorkbench(500, 1180);
  assert.equal(controller.getSnapshot().rightWorkbenchWidthPx, 500);
  assert.equal(
    controller.getSnapshot().leftListOpen,
    false,
    "Expanding right workbench must auto-collapse 216px list before squeezing center below 520px",
  );

  controller.dispose();
});
