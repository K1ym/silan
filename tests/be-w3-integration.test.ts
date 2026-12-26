import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import zlib from "node:zlib";
import { createDaemon } from "../apps/daemon/src/index.ts";
import { PAYMENT_APPROVAL_PORT_ID, setPaymentGatewayExecutor } from "../apps/daemon/src/connectors/payment-approval.ts";
import type { DaemonAuthContext, DaemonAuthRequest } from "../apps/daemon/src/types.ts";
import {
  E2eeMsgTypeSchema, PersonalSoftwareArtifactLayersSchema, RelaySessionControlSchema,
  SharedSpaceWithdrawalReceiptSchema, SurfaceSpecV1Schema,
} from "../packages/contracts/src/index.ts";
import { MemoryProjectionStore, SqliteBlobVectorIndex } from "../packages/memory/src/index.ts";
import { NoteStore } from "../packages/notes/src/index.ts";
import {
  buildRelayAuthHeaders, buildRelaySenderHeaders, createStandbyRelayServer, ExecutionNodeWorker,
  generateNodeIdentityKeypair, NodeMonotoneStateStore, openE2eeEnvelope, parsePdfAttachment,
  parseXlsxAttachment, sealE2eeEnvelope, writeXlsxWorkbook,
} from "../packages/ports/src/index.ts";
import {
  createPreUpgradeSnapshot, listPreUpgradeSnapshots, rollbackToPreUpgradeSnapshot, UPGRADE_SNAPSHOTS_DIR_NAME,
} from "../packages/ports/src/backup/index.ts";

const HUMAN_TOK = "silan-e2e-human-sovereign-0123456789";
const SCOPED_TOK = "silan-e2e-scoped-human-0123456789";
const AGENT_TOK = "silan-e2e-agent-nonhuman-0123456789";
const makeTempDir = (prefix: string) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

function makeAuth(getScopedSpaceId: () => string | null) {
  return (req: DaemonAuthRequest): DaemonAuthContext => {
    const raw = req.authorization?.replace(/^Bearer\s+/i, "") ?? req.tokenHeader ?? "";
    if (raw === HUMAN_TOK) return { ok: true, principal: "owner", isHuman: true };
    if (raw === SCOPED_TOK) {
      const sid = getScopedSpaceId();
      return { ok: true, principal: "scoped_human", isHuman: true, ...(sid ? { spaceId: sid } : {}) };
    }
    if (raw === AGENT_TOK) {
      const sid = getScopedSpaceId();
      return { ok: true, principal: "agent_bot", isHuman: false, ...(sid ? { spaceId: sid } : {}) };
    }
    return { ok: false };
  };
}

async function apiJson<T = Record<string, unknown>>(
  baseUrl: string, token: string, method: string, pathname: string, body?: unknown,
): Promise<{ status: number; data: T; rawText: string }> {
  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const rawText = await res.text();
  return { status: res.status, data: (rawText ? JSON.parse(rawText) : {}) as T, rawText };
}

async function waitFor<T>(fn: () => Promise<T | null> | T | null, timeoutMs = 5_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await fn();
    if (val !== null) return val;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("Timed out waiting for E2E condition");
}

function scanSqliteFamilyForBytes(dataDir: string, dbBase: string, canary: string): number {
  const needle = Buffer.from(canary, "utf8");
  let hits = 0;
  for (const suffix of ["", "-wal", "-shm"]) {
    const fp = path.join(dataDir, `${dbBase}${suffix}`);
    if (!fs.existsSync(fp)) continue;
    const buf = fs.readFileSync(fp);
    for (let idx = buf.indexOf(needle); idx !== -1; idx = buf.indexOf(needle, idx + 1)) hits += 1;
  }
  return hits;
}

function buildFlatePdf(ops: Buffer): Buffer {
  const deflated = zlib.deflateSync(ops);
  return Buffer.concat([
    Buffer.from(`%PDF-1.7\n1 0 obj << /Filter /FlateDecode /Length ${deflated.byteLength} >>\nstream\n`, "latin1"),
    deflated,
    Buffer.from("\nendstream\nendobj\n%%EOF", "latin1"),
  ]);
}

async function createSmtpStub() {
  const received: Array<{ from: string; to: string[]; data: string }> = [];
  const server = net.createServer((sock) => {
    sock.write("220 silan-e2e-smtp ESMTP\r\n");
    let buf = "", inData = false, dataBuf = "", curFrom = "", curTo: string[] = [];
    sock.on("data", (c) => {
      buf += c.toString("utf8");
      while (buf.includes("\r\n")) {
        const i = buf.indexOf("\r\n");
        const line = buf.slice(0, i);
        buf = buf.slice(i + 2);
        if (inData) {
          if (line === ".") {
            inData = false;
            received.push({ from: curFrom, to: [...curTo], data: dataBuf });
            dataBuf = ""; curFrom = ""; curTo = [];
            sock.write("250 OK\r\n");
          } else dataBuf += `${line}\r\n`;
          continue;
        }
        const up = line.toUpperCase();
        if (up.startsWith("EHLO") || up.startsWith("HELO")) sock.write("250-silan\r\n250 AUTH PLAIN\r\n");
        else if (up.startsWith("AUTH ")) sock.write("235 OK\r\n");
        else if (up.startsWith("MAIL FROM:")) { curFrom = line.slice(10).trim(); sock.write("250 OK\r\n"); }
        else if (up.startsWith("RCPT TO:")) { curTo.push(line.slice(8).trim()); sock.write("250 OK\r\n"); }
        else if (up === "DATA") { inData = true; sock.write("354 Data\r\n"); }
        else if (up === "QUIT") { sock.write("221 Bye\r\n"); sock.end(); }
        else sock.write("250 OK\r\n");
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { port: (server.address() as net.AddressInfo).port, received, close: () => new Promise<void>((r) => server.close(() => r())) };
}

// ============================================================================
// E2E-1: B3 Relay Single-Active Takeover + Blind Standby Mailbox +
//        Persisted Cross-Restart Monotone Guard + Real Remote Artifact & Revoke
// ============================================================================
test("BE-W3 E2E-1: Single-active relay takeover, blind mailbox, persisted monotone guard, real remote artifact & sub-second revoke", async (t) => {
  assert.equal(E2eeMsgTypeSchema.parse("STANDBY_MESSAGE"), "STANDBY_MESSAGE");
  assert.equal(
    RelaySessionControlSchema.safeParse({
      role: "primary_host", state: "replaced", fencingToken: 1, authorityEpoch: 1,
      replacedByFencingToken: 2, autoReconnectStopped: false,
    }).success,
    false,
  );

  const dirA = makeTempDir("silan-e2e1-a-"), dirB = makeTempDir("silan-e2e1-b-");
  const remoteDir = makeTempDir("silan-e2e1-rem-"), stateDir = makeTempDir("silan-e2e1-st-");
  const relay = await createStandbyRelayServer({ host: "127.0.0.1", port: 0 });
  const spaceId = "sp_e2e1";
  const auth = makeAuth(() => spaceId);
  const daemonA = await createDaemon({ dataDir: dirA, port: 0, authenticator: auth });
  fs.mkdirSync(path.join(dirB, "secrets"), { recursive: true, mode: 0o700 });
  fs.copyFileSync(path.join(dirA, "secrets", "node-primary.key.json"), path.join(dirB, "secrets", "node-primary.key.json"));
  fs.chmodSync(path.join(dirB, "secrets", "node-primary.key.json"), 0o600);
  const daemonB = await createDaemon({ dataDir: dirB, port: 0, authenticator: auth });
  let worker1: ExecutionNodeWorker | null = null;
  let worker2: ExecutionNodeWorker | null = null;

  t.after(async () => {
    await worker1?.close().catch(() => {});
    await worker2?.close().catch(() => {});
    await daemonA.close().catch(() => {});
    await daemonB.close().catch(() => {});
    await relay.close().catch(() => {});
    for (const d of [dirA, dirB, remoteDir, stateDir]) fs.rmSync(d, { recursive: true, force: true });
  });

  // 1. Strict isUnrestrictedHuman gate on relay-status, standby-inbox, and reclaim
  assert.equal((await apiJson(daemonA.url, SCOPED_TOK, "GET", "/api/nodes/relay-status")).status, 403);
  assert.equal((await apiJson(daemonA.url, AGENT_TOK, "GET", "/api/nodes/relay-status")).status, 403);
  assert.equal((await apiJson(daemonA.url, SCOPED_TOK, "GET", "/api/nodes/standby-inbox")).status, 403);
  assert.equal((await apiJson(daemonA.url, SCOPED_TOK, "POST", "/api/nodes/relay/reclaim", { relayUrl: relay.url, localAllowlist: [relay.url] })).status, 403);

  // 2. Host A active -> Host B takeover -> Host A replaced + autoReconnectStopped=true + 0 reconnect storm
  const recA = await apiJson<{ session: { state: string; fencingToken: number } }>(
    daemonA.url, HUMAN_TOK, "POST", "/api/nodes/relay/reclaim", { relayUrl: relay.url, localAllowlist: [relay.url], deviceLabel: "Host-A" },
  );
  assert.equal(recA.status, 200);
  assert.equal(recA.data.session.state, "active");

  const recB = await apiJson<{ session: { state: string; fencingToken: number } }>(
    daemonB.url, HUMAN_TOK, "POST", "/api/nodes/relay/reclaim", { relayUrl: relay.url, localAllowlist: [relay.url], deviceLabel: "Host-B" },
  );
  assert.equal(recB.status, 200);
  assert.ok(recB.data.session.fencingToken > recA.data.session.fencingToken);

  const stA = await waitFor(() => {
    const s = daemonA.nodeHub.getRelayTakeoverState(relay.url);
    return s && s.state === "replaced" ? s : null;
  });
  assert.equal(stA.autoReconnectStopped, true);
  await daemonA.nodeHub.ensureRelaySubscription(relay.url, { allowPrivateLan: false, localAllowlist: [relay.url] });
  assert.equal(daemonA.nodeHub.getRelayTakeoverState(relay.url)?.state, "replaced");
  assert.equal(relay.getStatus().activePrimaryHosts, 1);

  // 3. Blind offline mailbox: STANDBY_MESSAGE + STANDBY_STOP -> 0 plaintext in relay -> cursor pull + STANDBY_ACK
  const primaryPub = daemonB.nodeHub.getPublicIdentity();
  const mobileKp = generateNodeIdentityKeypair();
  daemonB.nodeHub.registerStandbyClient(mobileKp, { label: "Phone", allowedSpaceIds: [spaceId] });
  const msgCanary = "E2E1_BLIND_STANDBY_MSG_8812", stopCanary = "E2E1_BLIND_STANDBY_STOP_7744";

  for (const [seqNo, msgType, payload] of [
    [1, "STANDBY_MESSAGE" as const, { spaceId, text: msgCanary }],
    [2, "STANDBY_STOP" as const, { spaceId, reason: stopCanary }],
  ] as const) {
    const env = sealE2eeEnvelope({
      sender: mobileKp, recipient: primaryPub, msgType, leaseId: null,
      fencingToken: 1, authorityEpoch: 1, seqNo, expiresAtMs: Date.now() + 300_000, payload,
    });
    const post = await fetch(`${relay.url}/v1/envelopes`, {
      method: "POST", headers: { "content-type": "application/json", ...buildRelaySenderHeaders(mobileKp) }, body: JSON.stringify(env),
    });
    assert.equal(post.status, 202);
  }
  assert.equal(JSON.stringify(relay.inspectOpaqueQueues()).includes(msgCanary), false);
  assert.equal(JSON.stringify(relay.inspectOpaqueQueues()).includes(stopCanary), false);

  await waitFor(() => (daemonB.nodeHub.listStandbyInbox({ spaceId }).length === 2 ? true : null));
  const inboxRes = await apiJson<{ items: Array<{ status: string }> }>(daemonB.url, HUMAN_TOK, "GET", `/api/nodes/standby-inbox?spaceId=${spaceId}`);
  assert.equal(inboxRes.status, 200);
  assert.deepEqual(inboxRes.data.items.map((i) => i.status), ["acked", "acked"]);

  const mobilePull = await fetch(`${relay.url}/v1/mailbox/${encodeURIComponent(mobileKp.pubId)}`, {
    headers: buildRelayAuthHeaders(mobileKp, "get", mobileKp.pubId, mobileKp.pubId),
  });
  const pulled = (await mobilePull.json()) as { envelopes: Array<{ envelope: unknown }> };
  assert.equal(pulled.envelopes.length, 2);
  for (const item of pulled.envelopes) {
    assert.equal(openE2eeEnvelope(item.envelope, { recipient: mobileKp, expectedSender: primaryPub }).envelope.msgType, "STANDBY_ACK");
  }

  // 4. Remote ExecutionNodeWorker: exclusive local CSV -> real artifact -> cross-restart monotone guard -> <1s REVOKE_LEASE
  assert.equal((await apiJson(daemonB.url, HUMAN_TOK, "POST", "/api/spaces", { id: spaceId, name: "E2E1 Space" })).status, 201);
  fs.writeFileSync(path.join(remoteDir, "remote-only.csv"), "item,amount\nalpha,125\nbeta,275\n", "utf8");

  const tokRes = await apiJson<{ pairToken: string }>(daemonB.url, HUMAN_TOK, "POST", "/api/nodes/pair-token", { allowedSpaceIds: [spaceId], localAllowlist: [relay.url] });
  const nodeKp = generateNodeIdentityKeypair();
  assert.equal(
    (await apiJson(daemonB.url, HUMAN_TOK, "POST", "/api/nodes/pair", {
      pairToken: tokRes.data.pairToken, nodeId: "node_e2e1", name: "RemoteMac",
      ed25519PubB64: nodeKp.ed25519PubB64, x25519PubB64: nodeKp.x25519PubB64, transportMode: "standby_relay", relayUrl: relay.url,
    })).status,
    201,
  );

  const stateFilePath = path.join(stateDir, "monotone.json");
  worker1 = new ExecutionNodeWorker({
    nodeId: "node_e2e1", identity: nodeKp, primaryIdentity: primaryPub,
    transportMode: "standby_relay", relayWsUrl: relay.wsUrl, allowedRoots: [remoteDir], stateFilePath,
  });
  await worker1.connect();

  daemonB.kernel.bumpAuthorityEpoch(true);
  daemonB.kernel.nextFencingToken();
  const disp1 = await apiJson<{ lease: { leaseId: string; fencingToken: number } }>(
    daemonB.url, HUMAN_TOK, "POST", `/api/spaces/${spaceId}/nodes/dispatch`,
    { nodeId: "node_e2e1", taskKind: "aggregate_csv_table", effectClass: "pure_read", payload: { path: "remote-only.csv", numericColumns: ["amount"] } },
  );
  assert.equal(disp1.status, 201);
  const doneLease = await waitFor(async () => {
    const r = await apiJson<{ leases: Array<{ leaseId: string; status: string; result?: { output?: { taskKind?: string; artifact?: { columnStats?: Record<string, { sum: number }> } } } }> }>(
      daemonB.url, HUMAN_TOK, "GET", `/api/spaces/${spaceId}/nodes/leases?includeResults=true`,
    );
    return r.data.leases.find((l) => l.leaseId === disp1.data.lease.leaseId && l.status === "completed") ?? null;
  });
  assert.equal(doneLease.result?.output?.taskKind, "aggregate_csv_table");
  assert.equal(doneLease.result?.output?.artifact?.columnStats?.amount?.sum, 400);
  await worker1.close();
  worker1 = null;

  const persisted = new NodeMonotoneStateStore({ filePath: stateFilePath });
  const wm = persisted.getWatermarks(primaryPub.pubId);
  assert.ok(wm && wm.minAcceptedFencingToken >= disp1.data.lease.fencingToken && wm.minAuthorityEpoch >= 2);
  assert.equal(
    persisted.checkAndAdvance(primaryPub.pubId, wm.minAcceptedFencingToken - 1, wm.minAuthorityEpoch, {
      leaseId: disp1.data.lease.leaseId,
    }).accepted,
    false,
  );
  assert.equal(persisted.checkAndAdvance(primaryPub.pubId, wm.minAcceptedFencingToken, wm.minAuthorityEpoch - 1).accepted, false);

  worker2 = new ExecutionNodeWorker({
    nodeId: "node_e2e1", identity: nodeKp, primaryIdentity: primaryPub,
    transportMode: "standby_relay", relayWsUrl: relay.wsUrl, stateFilePath,
    taskHandler: async (_task, ctx) => {
      await new Promise<void>((res, rej) => {
        const tm = setTimeout(res, 10_000);
        ctx.signal.addEventListener("abort", () => { clearTimeout(tm); rej(new Error("Aborted")); }, { once: true });
      });
      return { ok: true };
    },
  });
  await worker2.connect();
  const staleEnv = sealE2eeEnvelope({
    sender: daemonB.nodeHub.primaryIdentity, recipient: nodeKp, msgType: "TASK_DISPATCH",
    leaseId: disp1.data.lease.leaseId, fencingToken: wm.minAcceptedFencingToken - 1, authorityEpoch: wm.minAuthorityEpoch,
    seqNo: 999, expiresAtMs: Date.now() + 60_000,
    payload: { leaseId: disp1.data.lease.leaseId, spaceId, taskKind: "inspect_file_artifact", effectClass: "pure_read", payload: {}, leaseExpiresAtMs: Date.now() + 60_000, maxRuntimeMs: 5000 },
  });
  await fetch(`${relay.url}/v1/envelopes`, {
    method: "POST", headers: { "content-type": "application/json", ...buildRelaySenderHeaders(daemonB.nodeHub.primaryIdentity) }, body: JSON.stringify(staleEnv),
  });
  await waitFor(() => (worker2!.getMonotoneGuardStats().rejectedCount >= 1 ? true : null));

  const dispSlow = await apiJson<{ lease: { leaseId: string } }>(
    daemonB.url, HUMAN_TOK, "POST", `/api/spaces/${spaceId}/nodes/dispatch`,
    { nodeId: "node_e2e1", taskKind: "slow_work", effectClass: "reversible", payload: { op: "wait" } },
  );
  const t0 = Date.now();
  assert.equal((await apiJson(daemonB.url, HUMAN_TOK, "POST", "/api/nodes/node_e2e1/revoke", {})).status, 200);
  await waitFor(() => (worker2!.revokedLeaseIds.includes(dispSlow.data.lease.leaseId) ? true : null), 1_000);
  assert.ok(Date.now() - t0 < 1_000);
});

// ============================================================================
// E2E-2: C1 Personal Software Quote Tool + Read-Only Binding + Today Pin +
//        Shared Space Withdraw-Share Persistent Block & Honest Boundary
// ============================================================================
test("BE-W3 E2E-2: C1 quote 240/360->375 evolution, read-only binding anti-JS, Today persistence & shared withdraw-share", async (t) => {
  const dataDir = makeTempDir("silan-e2e2-");
  let activeSpaceId: string | null = null;
  const auth = makeAuth(() => activeSpaceId);
  let daemon = await createDaemon({ dataDir, port: 0, authenticator: auth });
  t.after(async () => { await daemon.close().catch(() => {}); fs.rmSync(dataDir, { recursive: true, force: true }); });

  const sp = await apiJson<{ space: { id: string } }>(daemon.url, HUMAN_TOK, "POST", "/api/spaces", { name: "报价小店" });
  const spaceId = sp.data.space.id;
  activeSpaceId = spaceId;

  const specV1 = SurfaceSpecV1Schema.parse({
    version: 1, id: "surf_e2e2_quote", title: "报价单",
    primitive: {
      kind: "parameter_tuner",
      inputs: [{ id: "price", label: "单价", value: 10, min: 1, max: 500, unit: "元" }, { id: "qty", label: "数量", value: 24, min: 1, max: 5000, unit: "份" }],
      derived: [{ id: "total", label: "总价", formula: "price * qty", unit: "元" }],
    },
  });
  const cnv = await apiJson<{ canvas: { id: string } }>(daemon.url, HUMAN_TOK, "POST", `/api/spaces/${spaceId}/canvases`, {
    title: "报价画布", nodes: [{ id: "n_q", type: "text", x: 0, y: 0, width: 320, height: 220, text: "", silan: { surfaceSpec: specV1 } }], edges: [],
  });
  const canvasId = cnv.data.canvas.id;

  const r1 = await apiJson<{ record: { derivedOutputs: Record<string, number> } }>(
    daemon.url, HUMAN_TOK, "POST", `/api/spaces/${spaceId}/canvases/${canvasId}/nodes/n_q/records`, { label: "第一单", inputOverrides: { price: 10, qty: 24 } },
  );
  assert.equal(r1.data.record.derivedOutputs.total, 240);
  const r2 = await apiJson<{ record: { derivedOutputs: Record<string, number> } }>(
    daemon.url, HUMAN_TOK, "POST", `/api/spaces/${spaceId}/canvases/${canvasId}/nodes/n_q/records`,
    { label: "第二单", inputOverrides: { price: 12, qty: 30 }, lockManualOverrides: true },
  );
  assert.equal(r2.data.record.derivedOutputs.total, 360);

  const prop = {
    summary: "增加 15 元运费",
    addInputs: [{ id: "shipping", label: "运费", value: 15, min: 0, max: 200, unit: "元" }],
    updateDerived: [{ id: "total", label: "总价", formula: "price * qty + shipping", unit: "元" }],
  };
  assert.equal((await apiJson(daemon.url, AGENT_TOK, "POST", `/api/spaces/${spaceId}/canvases/${canvasId}/nodes/n_q/evolve-rules/resolve`, { decision: "adopt", proposal: prop })).status, 403);
  assert.equal((await apiJson(daemon.url, HUMAN_TOK, "POST", `/api/spaces/${spaceId}/canvases/${canvasId}/nodes/n_q/evolve-rules/resolve`, { decision: "adopt", proposal: { ...prop, requestsExternalEgress: true } })).status, 400);
  assert.equal((await apiJson(daemon.url, HUMAN_TOK, "POST", `/api/spaces/${spaceId}/canvases/${canvasId}/nodes/n_q/evolve-rules/resolve`, { decision: "adopt", proposal: { ...prop, summary: "sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" } })).status, 400);

  const rej = await apiJson<{ result: { applied: boolean; ruleVersion: number; activeOutputs: Record<string, number> } }>(
    daemon.url, HUMAN_TOK, "POST", `/api/spaces/${spaceId}/canvases/${canvasId}/nodes/n_q/evolve-rules/resolve`, { decision: "reject", proposal: prop, activeInputValues: { qty: 30 } },
  );
  assert.equal(rej.data.result.applied, false);
  assert.equal(rej.data.result.activeOutputs.total, 360);

  const adopt = await apiJson<{ result: { applied: boolean; ruleVersion: number; privilegeDelta: string; grantedNewCapabilities: unknown[]; preservedHumanOverrides: Record<string, number>; activeOutputs: Record<string, number> } }>(
    daemon.url, HUMAN_TOK, "POST", `/api/spaces/${spaceId}/canvases/${canvasId}/nodes/n_q/evolve-rules/resolve`,
    { decision: "adopt", proposal: prop, activeInputValues: { qty: 30 }, activeRecordLabel: "第二单含运费" },
  );
  assert.equal(adopt.data.result.ruleVersion, 2);
  assert.equal(adopt.data.result.privilegeDelta, "none");
  assert.deepEqual(adopt.data.result.grantedNewCapabilities, []);
  assert.equal(adopt.data.result.preservedHumanOverrides.price, 12);
  assert.equal(adopt.data.result.activeOutputs.total, 375);

  const layers = PersonalSoftwareArtifactLayersSchema.parse(
    (await apiJson<{ layers: unknown }>(daemon.url, HUMAN_TOK, "GET", `/api/spaces/${spaceId}/canvases/${canvasId}/nodes/n_q/records`)).data.layers,
  );
  assert.equal(layers.historicalRecordsLayer.records[0]!.derivedOutputs.total, 240);
  assert.equal(layers.humanOverrideLayer.manualOverrides.price, 12);

  // Read-only binding rejects arbitrary JS, allows safe local query
  assert.equal(
    (await apiJson(daemon.url, HUMAN_TOK, "POST", `/api/spaces/${spaceId}/surfaces/evaluate-binding`, {
      binding: { source: "space_notes", filters: [{ field: "title", op: "eq", value: "() => eval('1+1')" }] },
    })).status,
    400,
  );
  const okBind = await apiJson<{ evaluation: { readOnly: boolean; allowArbitraryJsExpression: boolean } }>(
    daemon.url, HUMAN_TOK, "POST", `/api/spaces/${spaceId}/surfaces/evaluate-binding`, { binding: { source: "space_notes" } },
  );
  assert.equal(okBind.status, 200);
  assert.equal(okBind.data.evaluation.readOnly, true);

  // Today pinned widget: secret rejected, clean pin persists across restart
  assert.equal((await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/today/widgets", { spaceId, title: "ghp_1234567890abcdefghijklmnopqrstuvwxyz1234", surfaceSpec: specV1 })).status, 400);
  const pin = await apiJson<{ widget: { id: string } }>(daemon.url, HUMAN_TOK, "POST", "/api/today/widgets", { spaceId, canvasId, nodeId: "n_q", title: "日常报价", surfaceSpec: specV1 });
  assert.equal(pin.status, 201);

  // Shared Space withdraw-share persists across restart
  const sh = await apiJson<{ sharedSpace: { spaceId: string } }>(daemon.url, HUMAN_TOK, "POST", "/api/shared-spaces", { name: "共享协作", displayName: "Host" });
  const sharedId = sh.data.sharedSpace.spaceId;
  const inv = await apiJson<{ inviteToken: string }>(daemon.url, HUMAN_TOK, "POST", `/api/shared-spaces/${sharedId}/invites`, {});
  const peerKp = generateNodeIdentityKeypair();
  assert.equal((await apiJson(daemon.url, HUMAN_TOK, "POST", `/api/shared-spaces/${sharedId}/join`, {
    inviteToken: inv.data.inviteToken, pubId: peerKp.pubId, displayName: "PeerA", ed25519PubB64: peerKp.ed25519PubB64, x25519PubB64: peerKp.x25519PubB64,
  })).status, 201);
  const wd = await apiJson<{ receipt: unknown }>(daemon.url, HUMAN_TOK, "POST", `/api/shared-spaces/${sharedId}/withdraw-share`, { withdrawWholeSpace: true });
  const receipt = SharedSpaceWithdrawalReceiptSchema.parse(wd.data.receipt);
  assert.equal(receipt.incrementalSyncBlocked, true);
  assert.equal(receipt.previouslyDisclosedCannotBeRecalled, true);

  await daemon.close();
  daemon = await createDaemon({ dataDir, port: 0, authenticator: auth });
  const listW = await apiJson<{ widgets: Array<{ id: string }> }>(daemon.url, HUMAN_TOK, "GET", "/api/today/widgets");
  assert.ok(listW.data.widgets.some((w) => w.id === pin.data.widget.id));
  assert.equal((await apiJson(daemon.url, HUMAN_TOK, "GET", `/api/shared-spaces/${sharedId}`)).status, 409);
  assert.equal((await apiJson(daemon.url, HUMAN_TOK, "POST", `/api/shared-spaces/${sharedId}/sync/pull`, {})).status, 409);
  assert.equal((await apiJson(daemon.url, HUMAN_TOK, "POST", `/api/shared-spaces/${sharedId}/sync/ingest`, { leaseId: sharedId })).status, 403);
  assert.equal((await apiJson(daemon.url, HUMAN_TOK, "POST", `/api/shared-spaces/${sharedId}/mode-b/drafts`, { title: "x", excerptText: "y" })).status, 409);
});

// ============================================================================
// E2E-3: Compressed/Scanned PDF + .xlsx + Email Preview/Cancel +
//        Payment Human Confirmation + Pre-Upgrade Atomic Snapshot Rollback
// ============================================================================
test("BE-W3 E2E-3: PDF/.xlsx guards, real email firewall/preview/cancel, human payment gate & pre-upgrade rollback", async (t) => {
  const pdf = await parsePdfAttachment({ data: buildFlatePdf(Buffer.from("BT (Quarterly Report 2026) Tj ET", "latin1")), filename: "r.pdf" });
  assert.equal(pdf.extracted, true);
  assert.ok(pdf.text.includes("Quarterly Report 2026"));
  const scanned = await parsePdfAttachment({
    data: Buffer.from("%PDF-1.7\n1 0 obj << /Subtype /Image /Width 10 /Height 10 >>\nstream\n1234\nendstream\nendobj\n%%EOF", "latin1"),
    ocrExtractor: async () => "OCR_RECEIPT_375",
  });
  assert.equal(scanned.isScannedImageOnly, true);
  assert.equal(scanned.extractedVia, "ocr");
  await assert.rejects(() => parsePdfAttachment({ data: buildFlatePdf(Buffer.alloc(200_000, 0x41)), maxStreamUncompressedBytes: 32_768 }), /PdfDecompressionLimitExceeded/);

  const xlsxBuf = writeXlsxWorkbook({ sheets: [{ name: "Quotes", rows: [["__proto__", "Price", "Formula"], ["ok", 375, "=CMD|' /C calc'!A0"]] }] });
  const parsedXlsx = parseXlsxAttachment({ data: xlsxBuf, filename: "quotes.xlsx" });
  assert.equal(parsedXlsx.sheets[0]!.rows[0]![2], "'=CMD|' /C calc'!A0");

  const dataDir = makeTempDir("silan-e2e3-");
  const smtp = await createSmtpStub();
  const spaceId = "sp_e2e3";
  const auth = makeAuth(() => spaceId);
  let daemon = await createDaemon({ dataDir, port: 0, authenticator: auth });
  t.after(async () => { await daemon.close().catch(() => {}); await smtp.close().catch(() => {}); fs.rmSync(dataDir, { recursive: true, force: true }); });

  assert.equal(daemon.kernel.getPort(PAYMENT_APPROVAL_PORT_ID).id, PAYMENT_APPROVAL_PORT_ID);
  assert.equal((await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces", { id: spaceId, name: "财务外发空间" })).status, 201);

  const acc = await apiJson<{ account: { id: string } }>(daemon.url, HUMAN_TOK, "POST", "/api/connectors/accounts", {
    spaceId, kind: "email_imap_smtp", label: "Mail", accountAddress: "owner@example.com",
    authMode: "app_password", appPassword: "smtp_password_e2e3",
    config: { smtpHost: "127.0.0.1", smtpPort: smtp.port, smtpSecure: false, localAllowlist: [`http://127.0.0.1:${smtp.port}`] },
  });
  const accId = acc.data.account.id;
  assert.equal((await apiJson(daemon.url, HUMAN_TOK, "POST", `/api/spaces/${spaceId}/connectors/${accId}/stage`, {
    draftKind: "email_send", email: { to: ["peer@example.com"], subject: "Key", text: "sk-proj-1234567890abcdefghijklmnopqrstuvwxyz123456" },
  })).status, 422);

  const okStage = await apiJson<{ draft: { id: string } }>(daemon.url, HUMAN_TOK, "POST", `/api/spaces/${spaceId}/connectors/${accId}/stage`, {
    draftKind: "email_send", email: { to: ["peer@example.com"], subject: "报价确认", text: "本次总额 375 元，请核对。" },
  });
  assert.equal(okStage.status, 202);
  const prev = await apiJson<{ preview: { leakFirewall: { safeToSend: boolean } } }>(daemon.url, HUMAN_TOK, "GET", `/api/connectors/drafts/${okStage.data.draft.id}/preview`);
  assert.equal(prev.data.preview.leakFirewall.safeToSend, true);
  assert.equal((await apiJson(daemon.url, HUMAN_TOK, "POST", `/api/connectors/drafts/${okStage.data.draft.id}/cancel`, {})).status, 200);
  assert.equal(smtp.received.length, 0);

  let chargedCount = 0;
  setPaymentGatewayExecutor(daemon, ({ request }) => { chargedCount += 1; return { ok: true, txId: `tx_e2e3_${chargedCount}`, settledAmountUsd: request.amountUsd }; });
  daemon.paymentApprovalStore.setBudgetLimits({ spaceId, dailyLimitUsd: 30, monthlyLimitUsd: 100 });

  const pRej = await apiJson<{ request: { id: string } }>(daemon.url, HUMAN_TOK, "POST", "/api/connectors/payments/propose", {
    spaceId, actionKind: "payment", recipientOrTarget: "Vendor-A", amountUsd: 12, amountDisplay: "$12", recurrence: "one_time",
  });
  assert.equal((await apiJson(daemon.url, HUMAN_TOK, "POST", `/api/connectors/payments/${pRej.data.request.id}/resolve`, { decision: "reject" })).status, 200);
  assert.equal(chargedCount, 0);
  assert.equal((await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/connectors/payments/propose", {
    spaceId, actionKind: "payment", recipientOrTarget: "Vendor-Big", amountUsd: 45, amountDisplay: "$45", recurrence: "one_time",
  })).status, 402);

  const pOk = await apiJson<{ request: { id: string } }>(daemon.url, AGENT_TOK, "POST", "/api/connectors/payments/propose", {
    spaceId, actionKind: "payment", recipientOrTarget: "Vendor-B", amountUsd: 18, amountDisplay: "$18", recurrence: "one_time",
  });
  assert.equal((await apiJson(daemon.url, AGENT_TOK, "POST", `/api/connectors/payments/${pOk.data.request.id}/resolve`, { decision: "approve" })).status, 403);
  assert.equal((await apiJson(daemon.url, HUMAN_TOK, "POST", `/api/connectors/payments/${pOk.data.request.id}/resolve`, { decision: "approve" })).status, 200);
  assert.equal((await apiJson(daemon.url, HUMAN_TOK, "POST", `/api/connectors/payments/${pOk.data.request.id}/resolve`, { decision: "approve" })).status, 409);
  assert.equal(chargedCount, 1);

  // Upgrade atomic snapshot + simulated corruption + rollback recovery
  const badRb = await apiJson(daemon.url, HUMAN_TOK, "POST", `/api/system/upgrade-snapshots/${encodeURIComponent("bad..id_SECRET_NO_ECHO")}/rollback`, {});
  assert.equal(badRb.status, 400);
  assert.equal(badRb.rawText.includes("SECRET_NO_ECHO"), false);

  const snapHttp = await apiJson<{ snapshot: { manifest: { entries: Array<{ relativePath: string }> } } }>(
    daemon.url, HUMAN_TOK, "POST", "/api/system/upgrade-snapshots", { fromVersion: "0.5.6", toVersion: "0.6.0", snapshotId: "e2e3_pre_upgrade" },
  );
  assert.equal(snapHttp.status, 201);
  assert.ok(snapHttp.data.snapshot.manifest.entries.every((e) => !e.relativePath.includes(UPGRADE_SNAPSHOTS_DIR_NAME)));
  assert.equal(listPreUpgradeSnapshots({ dataDir }).length, 1);

  const secretPath = path.join(dataDir, "secrets", "node-primary.key.json");
  const originalSecret = fs.readFileSync(secretPath, "utf8");
  await daemon.close();
  fs.writeFileSync(path.join(dataDir, "daemon.sqlite"), Buffer.from("CORRUPTED_UPGRADE_DB_HEADER_XXXX"));
  fs.writeFileSync(secretPath, "CORRUPTED_SECRET");

  assert.ok(rollbackToPreUpgradeSnapshot({ dataDir, snapshotId: "e2e3_pre_upgrade" }).restoredEntries >= 2);
  assert.equal(fs.readFileSync(secretPath, "utf8"), originalSecret);
  daemon = await createDaemon({ dataDir, port: 0, authenticator: auth });
  assert.equal(daemon.startupReport.chainValid, true);
  assert.equal(daemon.store.getSpace(spaceId)?.name, "财务外发空间");
  assert.ok(createPreUpgradeSnapshot({ dataDir, fromVersion: "0.5.6", toVersion: "0.6.1", snapshotId: "e2e3_post_check" }).entriesCount >= 2);
});

// ============================================================================
// E2E-4: Full BE-W3 0-Byte Physical Compartment Forget (Across Restart!)
// ============================================================================
test("BE-W3 E2E-4: DELETE /api/spaces/:id achieves 0-byte physical erasure across BE-W3 tables, cancels pending 2PC & clears standbyInbox/embeddings", async (t) => {
  const dataDir = makeTempDir("silan-e2e4-");
  const spaceId = "sp_e2e4_forget";
  const auth = makeAuth(() => spaceId);
  let daemon = await createDaemon({ dataDir, port: 0, authenticator: auth });
  t.after(async () => { await daemon.close().catch(() => {}); fs.rmSync(dataDir, { recursive: true, force: true }); });

  const sp = await apiJson<{ space: { id: string; compartmentId: string } }>(daemon.url, HUMAN_TOK, "POST", "/api/spaces", { id: spaceId, name: "E2E4_SPACE_CANARY_4411" });
  const cmpId = sp.data.space.compartmentId;
  const canaries = {
    surfaceRec: "CANARY_W3_SURFACE_RECORD_9911",
    widgetTitle: "CANARY_W3_TODAY_WIDGET_8822",
    payRecipient: "CANARY_W3_PAY_RECIPIENT_7733",
    payMemo: "CANARY_W3_PAY_MEMO_6644",
    standbyMsg: "CANARY_W3_STANDBY_INBOX_5555",
  };

  const spec = SurfaceSpecV1Schema.parse({
    version: 1, id: "surf_e2e4", title: "隐私报价器",
    primitive: { kind: "parameter_tuner", inputs: [{ id: "x", label: "X", value: 10, min: 1, max: 100 }], derived: [{ id: "y", label: "Y", formula: "x * 2" }] },
  });
  const cnv = await apiJson<{ canvas: { id: string } }>(daemon.url, HUMAN_TOK, "POST", `/api/spaces/${spaceId}/canvases`, {
    title: "遗忘画布", nodes: [{ id: "n_f", type: "text", x: 0, y: 0, width: 240, height: 180, text: "", silan: { surfaceSpec: spec } }], edges: [],
  });
  assert.equal((await apiJson(daemon.url, HUMAN_TOK, "POST", `/api/spaces/${spaceId}/canvases/${cnv.data.canvas.id}/nodes/n_f/records`, {
    label: canaries.surfaceRec, inputOverrides: { x: 25 }, lockManualOverrides: true, note: canaries.surfaceRec,
  })).status, 201);
  assert.equal((await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/today/widgets", {
    spaceId, canvasId: cnv.data.canvas.id, nodeId: "n_f", title: canaries.widgetTitle, surfaceSpec: spec,
  })).status, 201);

  const payRes = await apiJson<{ effectId: string }>(daemon.url, HUMAN_TOK, "POST", "/api/connectors/payments/propose", {
    spaceId, actionKind: "payment", recipientOrTarget: canaries.payRecipient, amountUsd: 9.5, amountDisplay: "$9.50", recurrence: "one_time", memo: canaries.payMemo,
  });
  assert.equal(payRes.status, 202);
  const pendingEffectId = payRes.data.effectId;
  assert.equal(daemon.kernel.getEffect(pendingEffectId)?.state, "Prepared");

  // Restart BEFORE Forget to prove eager startup wiring works without hitting payment routes again
  await daemon.close();
  daemon = await createDaemon({ dataDir, port: 0, authenticator: auth });

  const mobileKp = generateNodeIdentityKeypair();
  daemon.nodeHub.registerStandbyClient(mobileKp, { label: "PhoneE2E4" });
  const sbEnv = sealE2eeEnvelope({
    sender: mobileKp, recipient: daemon.nodeHub.getPublicIdentity(), msgType: "STANDBY_MESSAGE",
    leaseId: null, fencingToken: 1, authorityEpoch: daemon.kernel.getAuthorityEpoch(), seqNo: 1,
    expiresAtMs: Date.now() + 60_000, payload: { spaceId, text: canaries.standbyMsg },
  });
  assert.equal(daemon.nodeHub.ingestStandbyEnvelope(sbEnv).ok, true);
  assert.equal(daemon.nodeHub.listStandbyInbox({ spaceId }).length, 1);

  assert.equal((await apiJson(daemon.url, HUMAN_TOK, "DELETE", `/api/spaces/${spaceId}`)).status, 200);
  const postEff = daemon.kernel.getEffect(pendingEffectId);
  assert.ok(postEff && postEff.state !== "Prepared" && postEff.state !== "Authorized");
  assert.equal(daemon.nodeHub.listStandbyInbox({ spaceId }).length, 0);
  const widgetsAfter = await apiJson<{ widgets: Array<{ spaceId: string }> }>(daemon.url, HUMAN_TOK, "GET", "/api/today/widgets");
  assert.equal(widgetsAfter.data.widgets.filter((w) => w.spaceId === spaceId).length, 0);

  await daemon.close();
  for (const [label, canary] of Object.entries(canaries)) {
    assert.equal(scanSqliteFamilyForBytes(dataDir, "daemon.sqlite", canary), 0, `daemon.sqlite* leaked ${label}`);
    assert.equal(scanSqliteFamilyForBytes(dataDir, "cognition.sqlite", canary), 0, `cognition.sqlite* leaked ${label}`);
  }

  // Verify packages/notes/src/search.ts standalone embedding cleanup for `wiki_page` & `note_section`
  const noteDbDir = makeTempDir("silan-e2e4-vec-");
  t.after(() => fs.rmSync(noteDbDir, { recursive: true, force: true }));
  const memStore = new MemoryProjectionStore({ dbPath: path.join(noteDbDir, "cognition.sqlite") });
  const noteStore = new NoteStore({ db: memStore.getDatabase() });
  const vecIdx = new SqliteBlobVectorIndex(memStore.getDatabase());
  const wiki = noteStore.createNote({
    id: "wiki_e2e4", spaceId: "personal", compartmentId: "cmp_personal", title: "Auto Wiki",
    pageKind: "wiki", author: "silan", actorId: "agent:silan", blocks: [{ id: "blk_1", kind: "paragraph", content: "compiled from space" }],
  });
  noteStore.recordBlockSourceCompartments(wiki.id, "blk_1", [cmpId]);
  vecIdx.upsertVector({ entityKind: "wiki_page", entityId: wiki.id, compartmentId: "cmp_personal", spaceId: "personal", modelId: "m1", vector: [1, 0, 0, 0] });
  vecIdx.upsertVector({ entityKind: "note_section", entityId: `${wiki.id}:sec_0`, compartmentId: "cmp_personal", spaceId: "personal", modelId: "m1", vector: [0, 1, 0, 0] });
  noteStore.purgeCompartmentNotes(cmpId);
  assert.equal(noteStore.getNote(wiki.id), null);
  assert.equal(vecIdx.verifyZeroResidue("cmp_personal").remainingRows, 0);
  noteStore.close();
  memStore.close();
});
