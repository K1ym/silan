import assert from "node:assert/strict";
import test from "node:test";
import { createThreadStateLedger, makeThreadId } from "../src/state/index.ts";
import {
  DaemonApiError,
  DaemonWsClient,
  SilanDaemonClient,
  type WsClientSocket,
} from "../src/transport/index.ts";

const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
const DAEMON_URL = env.SILAN_TEST_DAEMON_URL;
const DAEMON_TOKEN = env.SILAN_TEST_DAEMON_TOKEN;
const MOUNT_DIR = env.SILAN_TEST_MOUNT_DIR;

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

test("FE-W2a real isolated BE-W1 Daemon E2E: auth, bootstrap, files, notes 409 conflict, WS ticket live sync, Rule 6 & 410 shred", async () => {
  assert.ok(DAEMON_URL, "SILAN_TEST_DAEMON_URL must be provided by isolated test:daemon harness");
  assert.ok(DAEMON_TOKEN, "SILAN_TEST_DAEMON_TOKEN must be provided by isolated test:daemon harness");
  assert.ok(MOUNT_DIR, "SILAN_TEST_MOUNT_DIR must be provided by isolated test:daemon harness");
  assert.ok(!DAEMON_URL.includes(":4731"), "Isolated test daemon must never touch production port :4731");

  // 1. Health & Auth session contract
  const unauthClient = new SilanDaemonClient({ baseUrl: DAEMON_URL });
  const health = await unauthClient.getHealth();
  assert.equal(health.ok, true);
  assert.equal(health.chainValid, true);

  const preSession = await unauthClient.getAuthSession();
  assert.equal(preSession.authenticated, false);

  await assert.rejects(
    () => unauthClient.loginSession("wrong_token_invalid"),
    (err: unknown) => err instanceof DaemonApiError && err.status === 401,
  );

  const loginRes = await unauthClient.loginSession(DAEMON_TOKEN);
  assert.equal(loginRes.authenticated, true);

  // Authenticated client using real Bearer token
  const client = new SilanDaemonClient({
    baseUrl: DAEMON_URL,
    getAuthToken: () => DAEMON_TOKEN,
  });

  const authedSession = await client.getAuthSession();
  assert.equal(authedSession.authenticated, true);

  // 2. Create real isolated Space with mounted folder + verify bootstrap & files list/read
  const created = await client.createSpace({
    name: "花店经营测试空间",
    description: "隔离联调测试空间",
    mountedFolders: [MOUNT_DIR],
  });
  const spaceId = created.space.id;
  assert.ok(spaceId.length > 0);

  const boot = await client.getWorkspaceBootstrap({ includeFiles: true });
  assert.ok(boot.spaces.some((s) => s.id === spaceId));

  const filesList = await client.listFiles(spaceId);
  assert.ok(filesList.entries.some((e) => e.name === "pricing-list.txt"));

  const fileRead = await client.readFile(spaceId, `${MOUNT_DIR}/pricing-list.txt`);
  assert.match(fileRead.content, /青禾花艺/);
  assert.ok(fileRead.sha256.length === 64);

  // 3. Real grants, privacy audit, settings & shared-spaces read contracts
  const grantsRes = await client.listGrants(spaceId, { activeOnly: true });
  assert.equal(grantsRes.spaceId, spaceId);
  assert.equal(grantsRes.authorizationMode, "explicit_default_b");
  assert.ok(Array.isArray(grantsRes.grants));

  const audit = await client.getPrivacyAudit();
  assert.equal(audit.ring0ChainValid, true);

  const shared = await client.listSharedSpaces();
  assert.ok(Array.isArray(shared.sharedSpaces));

  // 4. Real WS ticket + WebSocket connection wired to ThreadStateLedger
  const ledger = createThreadStateLedger();
  const threadId = makeThreadId(spaceId, "conv_e2e_1");
  ledger.registerThread(spaceId, "conv_e2e_1", { initialCursor: boot.cursor });

  const receivedNoteEvents: string[] = [];
  const receivedShredEvents: string[] = [];

  const wsClient = new DaemonWsClient({
    ledger,
    client,
    baseUrl: DAEMON_URL,
    createWebSocket: (url) => {
      // Pass matching canonical Origin header on real Node global WebSocket (mirrors browser ticket handshake)
      const WebSocketCtor = globalThis.WebSocket as unknown as new (
        u: string,
        opts: { headers: Record<string, string> },
      ) => WsClientSocket;
      return new WebSocketCtor(url, { headers: { Origin: DAEMON_URL } });
    },
    onNoteEvent: (ev) => {
      receivedNoteEvents.push(`${ev.type}:${ev.entityId ?? ""}`);
    },
    onCompartmentShredded: (ev) => {
      receivedShredEvents.push(String(ev.payload.shreddedSpaceId ?? ""));
    },
  });

  await wsClient.connect();
  await waitForCondition(() => ledger.getSnapshot().connectionState === "connected");

  // 5. Create dynamic note -> edit (rev 1 -> rev 2) -> stale baseRevision 1 triggers real HTTP 409 revision_conflict
  const noteCreated = await client.createNote(spaceId, {
    title: "本周补货核价单",
    blocks: [
      { id: "blk_1", kind: "paragraph", content: "初始版本：白玫瑰待确认供货商。" },
    ],
  });
  const noteId = noteCreated.note.id;
  assert.equal(noteCreated.note.revision, 1);

  const editedRev2 = await client.editNote(spaceId, noteId, {
    baseRevision: 1,
    operations: [{ op: "update", blockId: "blk_1", content: "第二版：白玫瑰由青禾花艺供货。" }],
  });
  assert.equal(editedRev2.note.revision, 2);

  // Verify real WS delivered live note.updated event & advanced monotonic highWaterCursor
  await waitForCondition(() => receivedNoteEvents.includes(`note.updated:${noteId}`));
  assert.ok(ledger.getSnapshot().highWaterCursor >= boot.cursor);

  // Trigger real HTTP 409 revision_conflict with stale baseRevision=1
  let conflict409Caught: DaemonApiError | null = null;
  try {
    await client.editNote(spaceId, noteId, {
      baseRevision: 1,
      operations: [{ op: "update", blockId: "blk_1", content: "过期基线的并发修改" }],
    });
  } catch (err) {
    if (err instanceof DaemonApiError) {
      conflict409Caught = err;
    }
  }
  assert.ok(conflict409Caught !== null, "Stale baseRevision edit must reject with HTTP 409");
  assert.equal(conflict409Caught.status, 409);
  assert.equal(conflict409Caught.code, "revision_conflict");
  assert.equal(conflict409Caught.conflict409?.expectedRevision, 1);
  assert.equal(conflict409Caught.conflict409?.actualRevision, 2);
  assert.ok((conflict409Caught.conflict409?.conflicts?.length ?? 0) >= 1);

  // 6. Real Space deletion & crypto-shredding -> WS compartment.shredded + HTTP 410 + Ledger Rule 3 purge
  await client.deleteSpaceAndShred(spaceId);
  await waitForCondition(() => receivedShredEvents.includes(spaceId));

  let shredded410Caught: DaemonApiError | null = null;
  try {
    await client.getNote(spaceId, noteId);
  } catch (err) {
    if (err instanceof DaemonApiError) {
      shredded410Caught = err;
    }
  }
  assert.ok(shredded410Caught !== null);
  assert.ok(
    shredded410Caught.status === 410 || shredded410Caught.status === 404,
    `Expected 410 or 404 after space shred, got ${shredded410Caught.status}`,
  );
  if (shredded410Caught.shredded410) {
    ledger.reconcileShredded410(shredded410Caught.shredded410, { spaceId });
    assert.equal(ledger.getSnapshot().threads[threadId], undefined);
  }

  // 7. Clean observer detach (Rule 6: never calls /stop)
  wsClient.disconnect("unmount");
  assert.equal(ledger.getSnapshot().connectionState, "disconnected");
});
