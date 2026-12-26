import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { WebSocket } from "ws";
import { runCli } from "../apps/cli/src/index.ts";
import { createDaemon } from "../apps/daemon/src/index.ts";
import {
  E2eeMsgTypeSchema,
  RelaySessionControlSchema,
  StandbyE2eeMsgTypeSchema,
} from "../packages/contracts/src/index.ts";
import {
  buildRelayAuthHeaders,
  buildRelaySenderHeaders,
  createStandbyRelayServer,
  ExecutionNodeWorker,
  generateNodeIdentityKeypair,
  openE2eeEnvelope,
  sealE2eeEnvelope,
  type NodePublicIdentity,
} from "../packages/ports/src/index.ts";
import { NodeMonotoneStateStore } from "../packages/ports/src/nodes/node-monotone-state.ts";
import { createSandboxedArtifactTaskHandler } from "../packages/ports/src/nodes/sandboxed-artifact-handler.ts";

const makeTempDir = (prefix: string) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

async function apiJson(
  baseUrl: string,
  token: string,
  method: string,
  urlPath: string,
  body?: unknown,
): Promise<{ status: number; data: Record<string, unknown> }> {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  return { status: res.status, data: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
}

async function waitFor<T>(fn: () => Promise<T | null> | T | null, timeoutMs = 5_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await fn();
    if (val !== null) return val;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("Timed out waiting for condition");
}

const makeAuth = (adminToken: string, scopedToken: string, spaceId: string) => (req: { authorization?: string }) => {
  if (req.authorization === `Bearer ${adminToken}`) return { ok: true, principal: "owner", isHuman: true };
  if (req.authorization === `Bearer ${scopedToken}`) return { ok: true, principal: "scoped", isHuman: true, spaceId };
  return { ok: false };
};

test("W3A-1: Dual primary_host single-active takeover (replaced -> close 4001 -> autoReconnectStopped, zero reconnect storm, zero plaintext)", async () => {
  for (const t of ["STANDBY_MESSAGE", "STANDBY_STOP", "STANDBY_ACK"] as const) {
    assert.equal(E2eeMsgTypeSchema.parse(t), t);
    assert.equal(StandbyE2eeMsgTypeSchema.parse(t), t);
  }
  assert.equal(
    RelaySessionControlSchema.safeParse({
      role: "primary_host", state: "replaced", fencingToken: 2, authorityEpoch: 1,
      replacedByFencingToken: 3, autoReconnectStopped: false,
    }).success,
    false,
  );

  const dirA = makeTempDir("silan-w3a-hostA-");
  const dirB = makeTempDir("silan-w3a-hostB-");
  const relay = await createStandbyRelayServer({ host: "127.0.0.1", port: 0 });
  const adminToken = "silan-w3a-admin-0123456789abcdef";
  const scopedToken = "silan-w3a-scoped-0123456789abcdef";

  const daemonA = await createDaemon({ dataDir: dirA, port: 0, authenticator: makeAuth(adminToken, scopedToken, "sp_w3a") });
  // Copy Host A primary identity so Host B reuses the exact same primaryPubId
  const secretsB = path.join(dirB, "secrets");
  fs.mkdirSync(secretsB, { recursive: true, mode: 0o700 });
  fs.copyFileSync(path.join(dirA, "secrets", "node-primary.key.json"), path.join(secretsB, "node-primary.key.json"));
  fs.chmodSync(path.join(secretsB, "node-primary.key.json"), 0o600);
  const daemonB = await createDaemon({ dataDir: dirB, port: 0, authenticator: makeAuth(adminToken, scopedToken, "sp_w3a") });

  try {
    assert.equal(daemonA.nodeHub.primaryIdentity.pubId, daemonB.nodeHub.primaryIdentity.pubId);

    const sessA = await daemonA.nodeHub.reclaimPrimaryHostSession(relay.url, {
      policy: { allowPrivateLan: false, localAllowlist: [relay.url] },
      deviceLabel: "Office Desktop",
    });
    assert.equal(sessA.state, "active");
    assert.equal(sessA.fencingToken, 1);
    assert.equal(sessA.autoReconnectStopped, false);
    assert.equal(relay.getStatus().activePrimaryHosts, 1);
    assert.equal(relay.getStatus().replacedTakeoverCount, 0);

    // Scoped token cannot reclaim (403); unrestricted human on Host B takes over
    const denied = await apiJson(daemonB.url, scopedToken, "POST", "/api/nodes/relay/reclaim", {
      relayUrl: relay.url, localAllowlist: [relay.url],
    });
    assert.equal(denied.status, 403);

    const reclaimB = await apiJson(daemonB.url, adminToken, "POST", "/api/nodes/relay/reclaim", {
      relayUrl: relay.url, localAllowlist: [relay.url], deviceLabel: "Studio MacBook",
    });
    assert.equal(reclaimB.status, 200);
    const sessB = reclaimB.data.session as { state: string; fencingToken: number; autoReconnectStopped: boolean };
    assert.equal(sessB.state, "active");
    assert.ok(sessB.fencingToken > sessA.fencingToken);

    // Host A receives explicit `replaced`, socket closes, autoReconnectStopped locks true (zero reconnect storm)
    const replacedA = await waitFor(() => {
      const st = daemonA.nodeHub.getRelayTakeoverState(relay.url);
      return st && st.state === "replaced" ? st : null;
    });
    assert.equal(replacedA.fencingToken, sessA.fencingToken);
    assert.equal(replacedA.replacedByFencingToken, sessB.fencingToken);
    assert.ok((replacedA.replacedByFencingToken ?? 0) > replacedA.fencingToken);
    assert.equal(replacedA.replacedByDeviceLabel, "Studio MacBook");
    assert.equal(replacedA.autoReconnectStopped, true);

    await waitFor(() => (daemonA.nodeHub.getRelayStatusSummary().activeRelaySubscriptions.length === 0 ? true : null));
    for (let i = 0; i < 3; i++) {
      await daemonA.nodeHub.ensureRelaySubscription(relay.url, { allowPrivateLan: false, localAllowlist: [relay.url] });
    }
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(daemonA.nodeHub.getRelayStatusSummary().activeRelaySubscriptions.length, 0);
    assert.equal(relay.getStatus().activePrimaryHosts, 1);
    assert.equal(relay.getStatus().replacedTakeoverCount, 1);

    const statusA = await apiJson(daemonA.url, adminToken, "GET", "/api/nodes/relay-status");
    assert.equal(statusA.status, 200);
    assert.equal(statusA.data.anyAutoReconnectStopped, true);

    // Explicit reclaim on Host A takes over cleanly and replaces Host B
    const reclaimA = await apiJson(daemonA.url, adminToken, "POST", "/api/nodes/relay/reclaim", {
      relayUrl: relay.url, localAllowlist: [relay.url], deviceLabel: "Office Desktop",
    });
    assert.equal(reclaimA.status, 200);
    const sessA2 = reclaimA.data.session as { state: string; fencingToken: number };
    assert.equal(sessA2.state, "active");
    assert.ok(sessA2.fencingToken > sessB.fencingToken);

    const replacedB = await waitFor(() => {
      const st = daemonB.nodeHub.getRelayTakeoverState(relay.url);
      return st && st.state === "replaced" ? st : null;
    });
    assert.equal(replacedB.autoReconnectStopped, true);
    assert.equal(relay.getStatus().replacedTakeoverCount, 2);
    assert.equal(relay.getStatus().activePrimaryHosts, 1);
    assert.equal(JSON.stringify(relay.inspectOpaqueQueues()).includes("Studio MacBook"), false);
  } finally {
    await daemonA.close();
    await daemonB.close();
    await relay.close();
    fs.rmSync(dirA, { recursive: true, force: true });
    fs.rmSync(dirB, { recursive: true, force: true });
  }
});

test("W3A-2: Lid-closed blind standby mailbox (STANDBY_MESSAGE + STANDBY_STOP -> 0 plaintext in relay -> cursor pull + encrypted STANDBY_ACK)", async () => {
  const dataDir = makeTempDir("silan-w3a-standby-");
  const relay = await createStandbyRelayServer({ host: "127.0.0.1", port: 0 });
  const adminToken = "silan-w3a-sadmin-0123456789abcdef";
  const scopedToken = "silan-w3a-sscoped-0123456789abcdef";
  const daemon = await createDaemon({ dataDir, port: 0, authenticator: makeAuth(adminToken, scopedToken, "sp_standby") });

  try {
    const primaryPub = daemon.nodeHub.getPublicIdentity();
    const mobileKp = generateNodeIdentityKeypair();
    const strangerKp = generateNodeIdentityKeypair();
    daemon.nodeHub.registerStandbyClient(mobileKp, { label: "Lev iPhone" });

    const msgCanary = "OFFLINE_LID_CLOSED_NOTE_CANARY_993311";
    const stopCanary = "OFFLINE_STOP_DIRECTIVE_CANARY_772255";

    const msgEnv = sealE2eeEnvelope({
      sender: mobileKp, recipient: primaryPub, msgType: "STANDBY_MESSAGE",
      leaseId: null, fencingToken: 1, authorityEpoch: 1, seqNo: 1, expiresAtMs: Date.now() + 300_000,
      payload: { spaceId: "sp_standby", text: msgCanary, kind: "note_capture" },
    });
    const stopEnv = sealE2eeEnvelope({
      sender: mobileKp, recipient: primaryPub, msgType: "STANDBY_STOP",
      leaseId: null, fencingToken: 1, authorityEpoch: 1, seqNo: 2, expiresAtMs: Date.now() + 300_000,
      payload: { spaceId: "sp_standby", reason: stopCanary, targetRunId: "run_draft_01" },
    });
    const strangerEnv = sealE2eeEnvelope({
      sender: strangerKp, recipient: primaryPub, msgType: "STANDBY_MESSAGE",
      leaseId: null, fencingToken: 1, authorityEpoch: 1, seqNo: 1, expiresAtMs: Date.now() + 300_000,
      payload: { spaceId: "sp_standby", text: "UNTRUSTED_STRANGER_INJECTION" },
    });

    for (const [env, kp] of [[msgEnv, mobileKp], [stopEnv, mobileKp], [strangerEnv, strangerKp]] as const) {
      const post = await fetch(`${relay.url}/v1/envelopes`, {
        method: "POST",
        headers: { "content-type": "application/json", ...buildRelaySenderHeaders(kp) },
        body: JSON.stringify(env),
      });
      assert.equal(post.status, 202);
    }

    const preDump = JSON.stringify(relay.inspectOpaqueQueues());
    assert.equal(relay.inspectOpaqueQueues()[primaryPub.pubId]?.length, 3);
    assert.equal(preDump.includes(msgCanary), false, "Relay must hold 0 plaintext of STANDBY_MESSAGE");
    assert.equal(preDump.includes(stopCanary), false, "Relay must hold 0 plaintext of STANDBY_STOP");

    // Host wakes up, pulls by cursor, verifies signatures, cleans mailbox, pushes encrypted STANDBY_ACKs
    await daemon.nodeHub.reclaimPrimaryHostSession(relay.url, {
      policy: { allowPrivateLan: false, localAllowlist: [relay.url] },
      deviceLabel: "Awake Laptop",
    });
    await waitFor(() =>
      daemon.nodeHub.listStandbyInbox().length === 2 &&
      (relay.inspectOpaqueQueues()[primaryPub.pubId]?.length ?? 0) === 0 &&
      (relay.inspectOpaqueQueues()[mobileKp.pubId]?.length ?? 0) === 2
        ? true
        : null,
    );

    const scopedDenied = await apiJson(daemon.url, scopedToken, "GET", "/api/nodes/standby-inbox");
    assert.equal(scopedDenied.status, 403);
    const inboxRes = await apiJson(daemon.url, adminToken, "GET", "/api/nodes/standby-inbox?spaceId=sp_standby");
    assert.equal(inboxRes.status, 200);
    const items = inboxRes.data.items as Array<{
      id: string; msgType: string; status: string; ackEnvelopeId: string | null; payload: Record<string, unknown>;
    }>;
    assert.equal(items.length, 2);
    assert.equal(items[0]!.id, msgEnv.envelopeId);
    assert.equal(items[0]!.payload.text, msgCanary);
    assert.equal(items[0]!.status, "acked");
    assert.equal(items[1]!.id, stopEnv.envelopeId);
    assert.equal(items[1]!.payload.reason, stopCanary);
    assert.equal(items[1]!.status, "acked");

    assert.equal(JSON.stringify(relay.inspectOpaqueQueues()).includes(msgCanary), false);
    const mobilePull = await fetch(`${relay.url}/v1/mailbox/${encodeURIComponent(mobileKp.pubId)}`, {
      headers: buildRelayAuthHeaders(mobileKp, "get", mobileKp.pubId, mobileKp.pubId),
    });
    assert.equal(mobilePull.status, 200);
    const mobileBody = (await mobilePull.json()) as { envelopes: Array<{ envelope: unknown }> };
    assert.equal(mobileBody.envelopes.length, 2);
    const acks = mobileBody.envelopes.map((e) =>
      openE2eeEnvelope<{ ackedEnvelopeId: string; ackedMsgType: string }>(e.envelope, {
        recipient: mobileKp,
        expectedSender: primaryPub,
      }),
    );
    assert.deepEqual(
      acks.map((a) => [a.envelope.msgType, a.payload.ackedEnvelopeId, a.payload.ackedMsgType]),
      [["STANDBY_ACK", msgEnv.envelopeId, "STANDBY_MESSAGE"], ["STANDBY_ACK", stopEnv.envelopeId, "STANDBY_STOP"]],
    );

    // Non-4001 transient relay drop on PrimaryNodeHub auto-reconnects & delivers new standby message
    const hubSockets = (daemon.nodeHub as unknown as { relaySockets: Map<string, WebSocket> }).relaySockets;
    const prevHubWs = [...hubSockets.values()][0]!;
    prevHubWs.close(1011, "TransientPrimaryDrop");
    await waitFor(() => {
      const cur = [...hubSockets.values()][0];
      return cur && cur !== prevHubWs && cur.readyState === WebSocket.OPEN ? true : null;
    });
    const postDropEnv = sealE2eeEnvelope({
      sender: mobileKp, recipient: primaryPub, msgType: "STANDBY_MESSAGE",
      leaseId: null, fencingToken: 1, authorityEpoch: 1, seqNo: 3, expiresAtMs: Date.now() + 300_000,
      payload: { spaceId: "sp_standby", text: "POST_RECONNECT_STANDBY_OK" },
    });
    assert.equal((await fetch(`${relay.url}/v1/envelopes`, {
      method: "POST", headers: { "content-type": "application/json", ...buildRelaySenderHeaders(mobileKp) }, body: JSON.stringify(postDropEnv),
    })).status, 202);
    await waitFor(() => (daemon.nodeHub.listStandbyInbox().some((i) => i.id === postDropEnv.envelopeId) ? true : null));
  } finally {
    await daemon.close();
    await relay.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("W3A-3: Cross-restart persisted monotonic (minAcceptedFencingToken, minAuthorityEpoch) hard block & worker replaced lock", async () => {
  const dir = makeTempDir("silan-w3a-monotone-");
  const stateDir = path.join(dir, "state");
  const stateFilePath = path.join(stateDir, "node-monotone.json");
  const relay = await createStandbyRelayServer({ host: "127.0.0.1", port: 0 });
  const primaryKp = generateNodeIdentityKeypair();
  const workerKp = generateNodeIdentityKeypair();

  const executedLeaseIds: string[] = [];
  let worker1: ExecutionNodeWorker | null = null;
  let worker2: ExecutionNodeWorker | null = null;
  let takeoverWs: WebSocket | null = null;

  try {
    // Symlink state path fails closed
    const realTarget = path.join(dir, "real.json");
    const symState = path.join(dir, "sym-state.json");
    fs.writeFileSync(realTarget, "{}", "utf8");
    fs.symlinkSync(realTarget, symState);
    assert.throws(() => new NodeMonotoneStateStore({ filePath: symState }), /InsecureMonotoneStateFile/);

    worker1 = new ExecutionNodeWorker({
      nodeId: "node_mono_1", identity: workerKp, primaryIdentity: primaryKp,
      transportMode: "standby_relay", relayWsUrl: relay.wsUrl, stateFilePath, heartbeatIntervalMs: 60_000,
      taskHandler: async (task) => { executedLeaseIds.push(task.leaseId); return { accepted: task.leaseId }; },
    });
    await worker1.connect();

    const pushFromPrimary = async (leaseId: string, fencingToken: number, authorityEpoch: number, seqNo: number) => {
      const env = sealE2eeEnvelope({
        sender: primaryKp, recipient: workerKp, msgType: "TASK_DISPATCH",
        leaseId, fencingToken, authorityEpoch, seqNo, expiresAtMs: Date.now() + 60_000,
        payload: { leaseId, spaceId: "sp_mono", taskKind: "compute", effectClass: "pure_read", payload: {}, leaseExpiresAtMs: Date.now() + 60_000, maxRuntimeMs: 30_000 },
      });
      const res = await fetch(`${relay.url}/v1/envelopes`, {
        method: "POST",
        headers: { "content-type": "application/json", ...buildRelaySenderHeaders(primaryKp) },
        body: JSON.stringify(env),
      });
      assert.equal(res.status, 202);
    };

    // Worker 1 accepts (fencing=2, epoch=3) -> persists 0700 dir / 0600 file -> destroyed
    await pushFromPrimary("lease_high_2_3", 2, 3, 1);
    await waitFor(() => (executedLeaseIds.includes("lease_high_2_3") ? true : null));
    assert.equal(fs.statSync(stateDir).mode & 0o777, 0o700);
    assert.equal(fs.statSync(stateFilePath).mode & 0o777, 0o600);
    await worker1.close();
    worker1 = null;

    // Fresh Worker 2 loads disk watermarks (fresh in-memory E2eeReplayGuard!)
    worker2 = new ExecutionNodeWorker({
      nodeId: "node_mono_1", identity: workerKp, primaryIdentity: primaryKp,
      transportMode: "standby_relay", relayWsUrl: relay.wsUrl, relayRole: "primary_host", stateFilePath, heartbeatIntervalMs: 60_000,
      taskHandler: async (task) => { executedLeaseIds.push(task.leaseId); return { accepted: task.leaseId }; },
    });
    await worker2.connect();

    // Old primary late validly-signed frames: lower fencing on SAME lease OR lower epoch globally -> 100% rejected & never pre-acked!
    await pushFromPrimary("lease_high_2_3", 1, 3, 2);
    await pushFromPrimary("lease_stale_epoch_a", 2, 2, 1);
    await pushFromPrimary("lease_stale_epoch_b", 5, 2, 1);
    await waitFor(() => (worker2!.getMonotoneGuardStats().rejectedCount >= 3 ? true : null));
    assert.equal(executedLeaseIds.filter((id) => id === "lease_high_2_3").length, 1);
    assert.equal(executedLeaseIds.includes("lease_stale_epoch_a"), false);
    assert.equal(executedLeaseIds.includes("lease_stale_epoch_b"), false);
    assert.ok((relay.inspectOpaqueQueues()[workerKp.pubId]?.length ?? 0) >= 3, "Rejected frames must not be pre-acked");

    // Higher (fencing=3, epoch=3) accepted & persisted; concurrent Lease 2 (token=11) arriving before Lease 1 (token=10) still runs Lease 1!
    await pushFromPrimary("lease_valid_3_3", 3, 3, 1);
    await waitFor(() => (executedLeaseIds.includes("lease_valid_3_3") ? true : null));
    const reloaded = new NodeMonotoneStateStore({ filePath: stateFilePath });
    assert.equal(reloaded.getWatermarks(primaryKp.pubId)?.minAcceptedFencingToken, 3);
    assert.equal(reloaded.getWatermarks(primaryKp.pubId)?.minAuthorityEpoch, 3);

    await pushFromPrimary("lease_conc_2", 11, 3, 1);
    await pushFromPrimary("lease_conc_1", 10, 3, 1);
    await waitFor(() => (executedLeaseIds.includes("lease_conc_2") && executedLeaseIds.includes("lease_conc_1") ? true : null));

    // Non-4001 transient disconnect auto-reconnects with backoff and delivers subsequent frames
    const w2Sock = (worker2 as unknown as { ws: WebSocket | null }).ws!;
    w2Sock.close(1011, "TransientRelayDrop");
    await waitFor(() => {
      const nextWs = (worker2 as unknown as { ws: WebSocket | null }).ws;
      return nextWs && nextWs !== w2Sock && nextWs.readyState === WebSocket.OPEN ? true : null;
    });
    await pushFromPrimary("lease_after_reconnect", 12, 3, 1);
    await waitFor(() => (executedLeaseIds.includes("lease_after_reconnect") ? true : null));

    // Replaced control frame stops auto-reconnect and blocks plain connect() until reclaim:true
    takeoverWs = new WebSocket(`${relay.wsUrl}?pubId=${encodeURIComponent(workerKp.pubId)}&role=primary_host`, {
      headers: buildRelayAuthHeaders(workerKp, "ws", workerKp.pubId, "/ws/relay"),
    });
    await waitFor(() => (worker2!.isAutoReconnectStopped() ? true : null));
    assert.equal(worker2.getLastSessionControl()?.state, "replaced");
    await assert.rejects(() => worker2!.connect(), /AutoReconnectStopped/);
  } finally {
    if (takeoverWs) takeoverWs.close();
    if (worker1) await worker1.close();
    if (worker2) await worker2.close();
    await relay.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("W3A-4: Real remote artifact executor (relay + direct), escape/symlink/sensitive denial, RESUME replay, REVOKE_LEASE abort & CLI", async () => {
  const dataDir = makeTempDir("silan-w3a-art-daemon-");
  const remoteBase = makeTempDir("silan-w3a-art-remote-");
  const allowedRoot = path.join(remoteBase, "node-workspace");
  const outsideSecret = path.join(remoteBase, "outside-secret.txt");
  const stateDir = path.join(remoteBase, "node-state");
  fs.mkdirSync(path.join(allowedRoot, "reports"), { recursive: true });
  fs.mkdirSync(path.join(allowedRoot, "secrets"), { recursive: true });

  fs.writeFileSync(outsideSecret, "TOP_SECRET_OUTSIDE_ROOT_DO_NOT_READ", "utf8");
  fs.writeFileSync(path.join(allowedRoot, "secrets", "api.key"), "SECRET_KEY_INSIDE_FORBIDDEN_SUBDIR", "utf8");
  fs.symlinkSync(outsideSecret, path.join(allowedRoot, "escape-link.txt"));
  fs.writeFileSync(
    path.join(allowedRoot, "sales-q4.csv"),
    "region,item,qty,amount\nnorth,lantern,3,120.5\nsouth,tea,2,80\nnorth,ceramic,1,45.5\n",
    "utf8",
  );
  fs.writeFileSync(path.join(allowedRoot, "brief-v1.md"), "# Q4 Craft Plan\n\n## Budget\nTotal cap is 240 yuan.\n", "utf8");
  fs.writeFileSync(path.join(allowedRoot, "brief-v2.md"), "# Q4 Craft Plan\n\n## Budget\nTotal cap is 375 yuan.\nIncludes 15 yuan shipping.\n", "utf8");
  fs.writeFileSync(path.join(allowedRoot, "reports", "summary.txt"), "Quarterly craft summary.", "utf8");
  fs.writeFileSync(path.join(allowedRoot, "too-big.txt"), "B".repeat(8_000), "utf8");

  assert.throws(() => createSandboxedArtifactTaskHandler({ allowedRoots: ["/etc"] }), /SensitivePathDenied/);
  assert.throws(() => createSandboxedArtifactTaskHandler({ allowedRoots: [path.join(allowedRoot, "secrets")] }), /SensitivePathDenied/);

  const relay = await createStandbyRelayServer({ host: "127.0.0.1", port: 0 });
  const adminToken = "silan-w3a-art-admin-0123456789abcdef";
  const scopedToken = "silan-w3a-art-scoped-0123456789abcdef";
  const daemon = await createDaemon({ dataDir, port: 0, authenticator: makeAuth(adminToken, scopedToken, "sp_art") });

  let relayWorker: ExecutionNodeWorker | null = null;
  let directWorker: ExecutionNodeWorker | null = null;

  try {
    assert.equal((await apiJson(daemon.url, adminToken, "POST", "/api/spaces", { id: "sp_art", name: "Artifact Space" })).status, 201);

    const waitLeaseTerminal = (leaseId: string) =>
      waitFor(async () => {
        const r = await apiJson(daemon.url, adminToken, "GET", "/api/spaces/sp_art/nodes/leases?includeResults=true");
        const list = r.data.leases as Array<{
          leaseId: string; status: string; lastCursorSeq: number;
          result?: { ok: boolean; output?: Record<string, unknown>; error?: string };
        }>;
        const found = list.find((l) => l.leaseId === leaseId);
        return found && (found.status === "completed" || found.status === "failed") ? found : null;
      });

    // 1. Standby Relay channel: real CSV aggregation artifact (NOT input JSON SHA-256 echo)
    const tokRelay = await apiJson(daemon.url, adminToken, "POST", "/api/nodes/pair-token", {
      allowedSpaceIds: ["sp_art"], localAllowlist: [relay.url],
    });
    const relayNodeKp = generateNodeIdentityKeypair();
    const pairRelay = await apiJson(daemon.url, adminToken, "POST", "/api/nodes/pair", {
      pairToken: String(tokRelay.data.pairToken), nodeId: "node_art_relay", name: "Remote Relay Machine",
      ed25519PubB64: relayNodeKp.ed25519PubB64, x25519PubB64: relayNodeKp.x25519PubB64,
      transportMode: "standby_relay", relayUrl: relay.url,
    });
    const primaryIdentity = pairRelay.data.primaryIdentity as NodePublicIdentity;

    relayWorker = new ExecutionNodeWorker({
      nodeId: "node_art_relay", identity: relayNodeKp, primaryIdentity,
      transportMode: "standby_relay", relayWsUrl: relay.wsUrl,
      allowedRoots: [allowedRoot], artifactHandlerOptions: { maxFileBytes: 4_096 },
      stateFilePath: path.join(stateDir, "relay.monotone.json"), heartbeatIntervalMs: 60_000,
    });
    await relayWorker.connect();

    const csvPayload = { path: "sales-q4.csv", groupByColumn: "region" };
    const inputOnlySha = crypto.createHash("sha256").update(JSON.stringify(csvPayload), "utf8").digest("hex");
    const dispCsv = await apiJson(daemon.url, adminToken, "POST", "/api/spaces/sp_art/nodes/dispatch", {
      nodeId: "node_art_relay", taskKind: "aggregate_csv_table", effectClass: "pure_read", payload: csvPayload,
    });
    assert.equal(dispCsv.data.delivery, "standby_relay");
    const csvDone = await waitLeaseTerminal(String((dispCsv.data.lease as { leaseId: string }).leaseId));
    assert.equal(csvDone.status, "completed");
    const csvOut = csvDone.result!.output as {
      producedByNodeId: string; artifactSha256: string; sourceFiles: Array<{ relativePath: string }>;
      artifact: { rowCount: number; columnStats: { amount: { sum: number } }; groups: { north: { rowCount: number; sums: { amount: number } } } };
    };
    assert.equal(csvOut.producedByNodeId, "node_art_relay");
    assert.equal(csvOut.artifact.rowCount, 3);
    assert.equal(csvOut.artifact.columnStats.amount.sum, 246);
    assert.equal(csvOut.artifact.groups.north.sums.amount, 166);
    assert.notEqual(csvOut.artifactSha256, inputOnlySha);
    assert.equal(JSON.stringify(relay.inspectOpaqueQueues()).includes("lantern"), false);

    // 2. Direct WS channel: inspect_file_artifact, diff_files + exact-fencingToken RESUME, directory_inventory
    const tokDirect = await apiJson(daemon.url, adminToken, "POST", "/api/nodes/pair-token", { allowedSpaceIds: ["sp_art"] });
    const directNodeKp = generateNodeIdentityKeypair();
    await apiJson(daemon.url, adminToken, "POST", "/api/nodes/pair", {
      pairToken: String(tokDirect.data.pairToken), nodeId: "node_art_direct", name: "Remote Direct Machine",
      ed25519PubB64: directNodeKp.ed25519PubB64, x25519PubB64: directNodeKp.x25519PubB64, transportMode: "direct_private",
    });
    directWorker = new ExecutionNodeWorker({
      nodeId: "node_art_direct", identity: directNodeKp, primaryIdentity,
      transportMode: "direct_private", directWsUrl: `ws://127.0.0.1:${daemon.port}/ws/nodes`,
      allowedRoots: [allowedRoot], artifactHandlerOptions: { maxFileBytes: 4_096 },
      stateFilePath: path.join(stateDir, "direct.monotone.json"), heartbeatIntervalMs: 60_000,
    });
    await directWorker.connect();

    const dispInspect = await apiJson(daemon.url, adminToken, "POST", "/api/spaces/sp_art/nodes/dispatch", {
      nodeId: "node_art_direct", taskKind: "inspect_file_artifact", effectClass: "pure_read", payload: { path: "brief-v1.md" },
    });
    const inspectDone = await waitLeaseTerminal(String((dispInspect.data.lease as { leaseId: string }).leaseId));
    assert.equal(inspectDone.status, "completed");
    const inspectArt = (inspectDone.result!.output as { artifact: { headings: Array<{ text: string }>; contentPreview: string } }).artifact;
    assert.deepEqual(inspectArt.headings.map((h) => h.text), ["Q4 Craft Plan", "Budget"]);
    assert.ok(inspectArt.contentPreview.includes("240 yuan"));

    const dispDiff = await apiJson(daemon.url, adminToken, "POST", "/api/spaces/sp_art/nodes/dispatch", {
      nodeId: "node_art_direct", taskKind: "diff_files", effectClass: "pure_read",
      payload: { leftPath: "brief-v1.md", rightPath: "brief-v2.md" },
    });
    const diffLease = dispDiff.data.lease as { leaseId: string; fencingToken: number; authorityEpoch: number };
    const diffDone = await waitLeaseTerminal(diffLease.leaseId);
    assert.equal(diffDone.status, "completed");
    const diffArt = (diffDone.result!.output as { artifact: { addedLines: number; removedLines: number; unifiedDiff: string } }).artifact;
    assert.equal(diffArt.addedLines, 2);
    assert.equal(diffArt.removedLines, 1);
    assert.ok(diffArt.unifiedDiff.includes("375 yuan"));

    // RESUME(leaseId, lastAckedCursorSeq=2) replays ONLY frames with cursorSeq > 2 using exact lease fencingToken
    const directSock = (daemon.nodeHub as unknown as { directSockets: Map<string, WebSocket> }).directSockets.get("node_art_direct")!;
    const replayedSeqs: number[] = [];
    const onDirectMsg = (raw: Buffer) => {
      try {
        const frame = JSON.parse(raw.toString("utf8")) as { type?: string; envelope?: unknown };
        if (frame.type === "envelope" && frame.envelope) {
          const opened = openE2eeEnvelope<{ leaseId?: string; cursorSeq?: number }>(frame.envelope, {
            recipient: daemon.nodeHub.primaryIdentity, expectedSender: directNodeKp,
          });
          if (opened.payload.leaseId === diffLease.leaseId && typeof opened.payload.cursorSeq === "number") {
            replayedSeqs.push(opened.payload.cursorSeq);
          }
        }
      } catch { /* ignore */ }
    };
    directSock.on("message", onDirectMsg);
    directSock.send(JSON.stringify({
      type: "envelope",
      envelope: sealE2eeEnvelope({
        sender: daemon.nodeHub.primaryIdentity, recipient: directNodeKp, msgType: "RESUME",
        leaseId: diffLease.leaseId, fencingToken: diffLease.fencingToken, authorityEpoch: diffLease.authorityEpoch,
        seqNo: 99, expiresAtMs: Date.now() + 60_000, payload: { lastAckedCursorSeq: 2 },
      }),
    }));
    await waitFor(() => (replayedSeqs.length >= 2 ? true : null));
    directSock.off("message", onDirectMsg);
    assert.ok(replayedSeqs.every((c) => c > 2), `RESUME must replay only cursorSeq > 2, got ${replayedSeqs.join(",")}`);

    const dispInv = await apiJson(daemon.url, adminToken, "POST", "/api/spaces/sp_art/nodes/dispatch", {
      nodeId: "node_art_direct", taskKind: "directory_inventory", effectClass: "pure_read", payload: { maxDepth: 2 },
    });
    const invDone = await waitLeaseTerminal(String((dispInv.data.lease as { leaseId: string }).leaseId));
    assert.equal(invDone.status, "completed");
    const invArt = (invDone.result!.output as {
      artifact: { totalFiles: number; skippedSymlinksCount: number; skippedSensitiveCount: number; skippedOversizedCount: number };
    }).artifact;
    assert.ok(invArt.totalFiles >= 4);
    assert.ok(invArt.skippedSymlinksCount >= 1);
    assert.ok(invArt.skippedSensitiveCount >= 1);
    assert.ok(invArt.skippedOversizedCount >= 1);

    // 3. Adversarial escapes 100% rejected
    for (const [label, badPath, expectedRx] of [
      ["traversal", "../outside-secret.txt", /PathTraversalDenied/],
      ["symlink", "escape-link.txt", /SymlinkEscapeDenied/],
      ["etc", "/etc/hosts", /PathOutsideAllowedRoots|SensitivePathDenied/],
      ["secrets", "secrets/api.key", /SensitivePathDenied/],
      ["oversized", "too-big.txt", /FileSizeLimitExceeded/],
    ] as const) {
      const d = await apiJson(daemon.url, adminToken, "POST", "/api/spaces/sp_art/nodes/dispatch", {
        nodeId: "node_art_direct", taskKind: "inspect_file_artifact", effectClass: "pure_read", payload: { path: badPath },
      });
      const done = await waitLeaseTerminal(String((d.data.lease as { leaseId: string }).leaseId));
      assert.equal(done.status, "failed", `${label} must fail closed`);
      assert.match(String(done.result?.error ?? ""), expectedRx);
      assert.equal(JSON.stringify(done.result).includes("TOP_SECRET_OUTSIDE_ROOT"), false);
    }

    // 4. REVOKE_LEASE aborts running task immediately + sandboxed handler honors AbortSignal
    const revHandler = createSandboxedArtifactTaskHandler({ allowedRoots: [allowedRoot], nodeId: "node_art_rev" });
    const tokRev = await apiJson(daemon.url, adminToken, "POST", "/api/nodes/pair-token", { allowedSpaceIds: ["sp_art"] });
    const revNodeKp = generateNodeIdentityKeypair();
    await apiJson(daemon.url, adminToken, "POST", "/api/nodes/pair", {
      pairToken: String(tokRev.data.pairToken), nodeId: "node_art_rev", name: "Revocable Node",
      ed25519PubB64: revNodeKp.ed25519PubB64, x25519PubB64: revNodeKp.x25519PubB64, transportMode: "direct_private",
    });
    let startedResolve!: () => void;
    const started = new Promise<void>((r) => { startedResolve = r; });
    let abortErrCode = "";
    const revWorker = new ExecutionNodeWorker({
      nodeId: "node_art_rev", identity: revNodeKp, primaryIdentity,
      transportMode: "direct_private", directWsUrl: `ws://127.0.0.1:${daemon.port}/ws/nodes`, heartbeatIntervalMs: 60_000,
      taskHandler: async (task, ctx) => {
        startedResolve();
        await new Promise<void>((resolve) => {
          if (ctx.signal.aborted) { resolve(); return; }
          ctx.signal.addEventListener("abort", () => resolve(), { once: true });
        });
        try {
          return await revHandler(task, ctx);
        } catch (err) {
          abortErrCode = err instanceof Error ? err.message : String(err);
          throw err;
        }
      },
    });
    await revWorker.connect();
    try {
      const dispRev = await apiJson(daemon.url, adminToken, "POST", "/api/spaces/sp_art/nodes/dispatch", {
        nodeId: "node_art_rev", taskKind: "inspect_file_artifact", effectClass: "pure_read", payload: { path: "brief-v1.md" },
      });
      const revLeaseId = String((dispRev.data.lease as { leaseId: string }).leaseId);
      await started;
      assert.equal((await apiJson(daemon.url, adminToken, "POST", "/api/nodes/node_art_rev/revoke", {})).status, 200);
      await waitFor(() => (revWorker.revokedLeaseIds.includes(revLeaseId) && abortErrCode.includes("LeaseAborted") ? true : null));
      assert.equal(daemon.store.nodes.getLease(revLeaseId)?.status, "fenced_revoked");
    } finally {
      await revWorker.close();
    }

    // 5. CLI `silan node start --allowed-root ... --state-dir ... --once`
    const cliTok = await apiJson(daemon.url, adminToken, "POST", "/api/nodes/pair-token", { allowedSpaceIds: ["sp_art"] });
    const cliStart = await runCli(
      ["node", "start", "--name", "cli-art-node", "--pair-token", String(cliTok.data.pairToken), "--allowed-root", allowedRoot, "--state-dir", stateDir, "--once", "--json"],
      { baseUrl: daemon.url, authToken: adminToken },
    );
    assert.equal(cliStart.exitCode, 0, cliStart.stderr);
    const cliJson = JSON.parse(cliStart.stdout) as { allowedRoots: string[]; stateFilePath: string };
    assert.deepEqual(cliJson.allowedRoots, [allowedRoot]);
    assert.ok(cliJson.stateFilePath.startsWith(stateDir));
  } finally {
    if (relayWorker) await relayWorker.close();
    if (directWorker) await directWorker.close();
    await daemon.close();
    await relay.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(remoteBase, { recursive: true, force: true });
  }
});
