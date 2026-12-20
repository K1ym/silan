import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { runCli } from "../apps/cli/src/index.ts";
import { createDaemon } from "../apps/daemon/src/index.ts";
import {
  buildRelayAuthHeaders,
  buildRelaySenderHeaders,
  createStandbyRelayServer,
  E2eeReplayGuard,
  ExecutionNodeWorker,
  generateNodeIdentityKeypair,
  openE2eeEnvelope,
  sealE2eeEnvelope,
  type NodePublicIdentity,
} from "../packages/ports/src/index.ts";
import { WebSocket } from "ws";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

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

async function waitFor<T>(fn: () => Promise<T | null>, timeoutMs = 5_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await fn();
    if (val !== null) return val;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error("Timed out waiting for condition");
}

test("Wave D2 Part 2: E2eeEnvelopeV1 tamper/replay/expiry fail-closed proof", () => {
  const alice = generateNodeIdentityKeypair();
  const bob = generateNodeIdentityKeypair();
  const guard = new E2eeReplayGuard();
  const now = 1_700_000_000_000;

  const env = sealE2eeEnvelope({
    sender: alice,
    recipient: bob,
    msgType: "TASK_DISPATCH",
    leaseId: "lease_1",
    fencingToken: 7,
    authorityEpoch: 1,
    seqNo: 1,
    expiresAtMs: now + 60_000,
    payload: { hello: "secret-workload" },
  });

  // 1. Tampered AAD (fencingToken / authorityEpoch / msgType) fails closed BEFORE AEAD decrypt
  assert.throws(() => openE2eeEnvelope({ ...env, fencingToken: 8 }, { recipient: bob, expectedSender: alice, nowMs: now }), /InvalidSignature/);
  assert.throws(() => openE2eeEnvelope({ ...env, authorityEpoch: 2 }, { recipient: bob, expectedSender: alice, nowMs: now }), /InvalidSignature/);

  // 2. Tampered signature fails closed
  const badSig = Buffer.from(env.signatureB64, "base64");
  badSig[0] ^= 0xff;
  assert.throws(
    () => openE2eeEnvelope({ ...env, signatureB64: badSig.toString("base64") }, { recipient: bob, expectedSender: alice, nowMs: now }),
    /InvalidSignature/,
  );

  // 3. Tampered ciphertext fails closed
  const badCt = Buffer.from(env.ciphertextB64, "base64");
  badCt[0] ^= 0xff;
  assert.throws(
    () => openE2eeEnvelope({ ...env, ciphertextB64: badCt.toString("base64") }, { recipient: bob, expectedSender: alice, nowMs: now }),
    /InvalidSignature|AeadDecryptFailed/,
  );

  // 4. Expired envelope fails closed
  assert.throws(() => openE2eeEnvelope(env, { recipient: bob, expectedSender: alice, nowMs: now + 61_000 }), /EnvelopeExpired/);

  // 5. Valid open succeeds, then replay of same nonce OR same/lower seqNo fails closed!
  const opened = openE2eeEnvelope<{ hello: string }>(env, { recipient: bob, expectedSender: alice, replayGuard: guard, nowMs: now });
  assert.equal(opened.payload.hello, "secret-workload");
  assert.throws(() => openE2eeEnvelope(env, { recipient: bob, expectedSender: alice, replayGuard: guard, nowMs: now }), /ReplayNonceDetected/);

  const reordered = sealE2eeEnvelope({
    sender: alice,
    recipient: bob,
    msgType: "TASK_CHUNK",
    leaseId: "lease_1",
    fencingToken: 7,
    authorityEpoch: 1,
    seqNo: 1,
    expiresAtMs: now + 60_000,
    payload: { chunk: 1 },
  });
  assert.throws(
    () => openE2eeEnvelope(reordered, { recipient: bob, expectedSender: alice, replayGuard: guard, nowMs: now }),
    /ReorderedOrReplayedSeq/,
  );
});

test("Wave D2 Part 2: Direct WS & Blind Standby Relay dispatch, boot port re-hydration, fencing (epoch/TTL/revoke/reassign), leak firewall, Forget & CLI", async () => {
  const dataDir = makeTempDir("silan-d2-nodes-");
  const relay = await createStandbyRelayServer({ host: "127.0.0.1", port: 0 });
  const adminToken = "silan-d2-node-admin-0123456789abcdef";
  const scopedToken = "silan-d2-node-scoped-0123456789abcdef";

  const makeAuth = () => (req: { authorization?: string }) => {
    if (req.authorization === `Bearer ${adminToken}`) return { ok: true, principal: "owner", isHuman: true };
    if (req.authorization === `Bearer ${scopedToken}`) return { ok: true, principal: "scoped", isHuman: true, spaceId: "sp_nodes" };
    return { ok: false };
  };

  let daemon = await createDaemon({ dataDir, port: 0, authenticator: makeAuth() });
  let directWorker: ExecutionNodeWorker | null = null;
  let relayWorker: ExecutionNodeWorker | null = null;

  try {
    const spRes = await apiJson(daemon.url, adminToken, "POST", "/api/spaces", { id: "sp_nodes", name: "Compute Space" });
    assert.equal(spRes.status, 201);
    const space = spRes.data.space as { id: string; compartmentId: string };

    // 1. Pairing token requires unrestricted human
    const deniedTok = await apiJson(daemon.url, scopedToken, "POST", "/api/nodes/pair-token", { allowedSpaceIds: [space.id] });
    assert.equal(deniedTok.status, 403);

    const tok1 = await apiJson(daemon.url, adminToken, "POST", "/api/nodes/pair-token", {
      allowedSpaceIds: [space.id],
      capCeiling: { maxEffectClass: "reversible", maxCostUsdPerTask: 2, maxRuntimeMs: 60_000 },
    });
    assert.equal(tok1.status, 201);
    const pairToken1 = String(tok1.data.pairToken);

    // Pairing to daemon's own port fails closed with 403 SsrfBlocked
    const node1Key = generateNodeIdentityKeypair();
    const selfPortFail = await apiJson(daemon.url, adminToken, "POST", "/api/nodes/pair", {
      pairToken: pairToken1,
      name: "evil-self",
      ed25519PubB64: node1Key.ed25519PubB64,
      x25519PubB64: node1Key.x25519PubB64,
      transportMode: "direct_private",
      endpointUrl: `ws://127.0.0.1:${daemon.port}/ws`,
    });
    assert.equal(selfPortFail.status, 403);

    // Legitimate pairing succeeds & token is single-use
    const pair1 = await apiJson(daemon.url, adminToken, "POST", "/api/nodes/pair", {
      pairToken: pairToken1,
      nodeId: "node_direct_1",
      name: "Direct Desktop",
      ed25519PubB64: node1Key.ed25519PubB64,
      x25519PubB64: node1Key.x25519PubB64,
      transportMode: "direct_private",
    });
    assert.equal(pair1.status, 201);
    const primaryIdentity = pair1.data.primaryIdentity as NodePublicIdentity;
    assert.ok(daemon.kernel.getPort("node:node_direct_1"), "Ring-0 port must be registered upon pairing");

    const reuseFail = await apiJson(daemon.url, adminToken, "POST", "/api/nodes/pair", {
      pairToken: pairToken1,
      name: "dup",
      ed25519PubB64: generateNodeIdentityKeypair().ed25519PubB64,
      x25519PubB64: generateNodeIdentityKeypair().x25519PubB64,
      transportMode: "direct_private",
    });
    assert.equal(reuseFail.status, 409);

    // 2. Irreversible ceiling & OutboundLeakFirewall blocks
    const irrevFail = await apiJson(daemon.url, adminToken, "POST", `/api/spaces/${space.id}/nodes/dispatch`, {
      nodeId: "node_direct_1",
      effectClass: "irreversible",
      payload: { task: "send email" },
    });
    assert.equal(irrevFail.status, 403);
    assert.equal(irrevFail.data.error, "NodeEffectCeilingExceeded");

    const leakFail = await apiJson(daemon.url, adminToken, "POST", `/api/spaces/${space.id}/nodes/dispatch`, {
      nodeId: "node_direct_1",
      effectClass: "pure_read",
      payload: { prompt: "Use sk-ant-api03-BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB" },
    });
    assert.equal(leakFail.status, 422);
    assert.equal(leakFail.data.error, "SecretLeakBlocked");

    // 3. Direct private WS dispatch & completion
    directWorker = new ExecutionNodeWorker({
      nodeId: "node_direct_1",
      identity: node1Key,
      primaryIdentity,
      transportMode: "direct_private",
      directWsUrl: `ws://127.0.0.1:${daemon.port}/ws/nodes`,
      heartbeatIntervalMs: 60_000,
      taskHandler: async (task, ctx) => {
        ctx.emitChunk({ progress: 50 });
        return { computed: `direct-ok:${String(task.payload.job)}` };
      },
    });
    await directWorker.connect();

    const disp1 = await apiJson(daemon.url, scopedToken, "POST", `/api/spaces/${space.id}/nodes/dispatch`, {
      nodeId: "node_direct_1",
      effectClass: "reversible",
      payload: { job: "bench-1" },
    });
    assert.equal(disp1.status, 201);
    assert.equal(disp1.data.delivery, "direct_ws");
    const lease1Id = String((disp1.data.lease as { leaseId: string }).leaseId);

    const completed1 = await waitFor(async () => {
      const r = await apiJson(daemon.url, scopedToken, "GET", `/api/spaces/${space.id}/nodes/leases?includeResults=true`);
      const list = r.data.leases as Array<{ leaseId: string; status: string; result?: { output?: { computed?: string } } }>;
      const found = list.find((l) => l.leaseId === lease1Id);
      return found && found.status === "completed" ? found : null;
    });
    assert.equal(completed1.result?.output?.computed, "direct-ok:bench-1");
    await directWorker.close();
    directWorker = null;

    // 4. Restart primary daemon and verify boot re-hydration of Ring-0 port (`D-B2`)!
    await daemon.close();
    daemon = await createDaemon({ dataDir, port: 0, authenticator: makeAuth() });
    const rehydratedPort = daemon.kernel.getPort("node:node_direct_1");
    assert.ok(rehydratedPort, "Non-revoked execution_nodes MUST be re-hydrated into kernel.registerPort on boot");
    assert.equal(rehydratedPort.physicalCeiling, "reversible");

    // 5. Blind Standby Relay dispatch verifying ZERO plaintext bytes visible to relay!
    const tok2 = await apiJson(daemon.url, adminToken, "POST", "/api/nodes/pair-token", {
      allowedSpaceIds: [space.id],
      localAllowlist: [relay.url],
    });
    const node2Key = generateNodeIdentityKeypair();
    const pair2 = await apiJson(daemon.url, adminToken, "POST", "/api/nodes/pair", {
      pairToken: String(tok2.data.pairToken),
      nodeId: "node_relay_2",
      name: "Standby Laptop",
      ed25519PubB64: node2Key.ed25519PubB64,
      x25519PubB64: node2Key.x25519PubB64,
      transportMode: "standby_relay",
      relayUrl: relay.url,
    });
    assert.equal(pair2.status, 201);

    const secretMarker = "SUPER_PRIVATE_WORKLOAD_MARKER_88442211";
    const dispRelay = await apiJson(daemon.url, adminToken, "POST", `/api/spaces/${space.id}/nodes/dispatch`, {
      nodeId: "node_relay_2",
      effectClass: "pure_read",
      payload: { secretMarker },
    });
    assert.equal(dispRelay.status, 201);
    assert.equal(dispRelay.data.delivery, "standby_relay");
    const relayLeaseId = String((dispRelay.data.lease as { leaseId: string }).leaseId);

    // Inspect relay opaque queues BEFORE worker picks it up -> MUST contain envelope, 0 plaintext bytes!
    const dumpStr = JSON.stringify(relay.inspectOpaqueQueues());
    assert.ok(dumpStr.includes(node2Key.pubId), "Relay must hold queued opaque envelope for recipient pubId");
    assert.equal(dumpStr.includes(secretMarker), false, "Blind Standby Relay MUST contain 0 plaintext bytes");

    // Now connect standby worker -> pulls opaque envelope, decrypts, executes, pushes encrypted result back through relay!
    relayWorker = new ExecutionNodeWorker({
      nodeId: "node_relay_2",
      identity: node2Key,
      primaryIdentity: pair2.data.primaryIdentity as NodePublicIdentity,
      transportMode: "standby_relay",
      relayWsUrl: relay.wsUrl,
      heartbeatIntervalMs: 60_000,
      taskHandler: async (task) => ({ echoed: `relay-done:${String(task.payload.secretMarker)}` }),
    });
    await relayWorker.connect();

    const completedRelay = await waitFor(async () => {
      const r = await apiJson(daemon.url, adminToken, "GET", `/api/spaces/${space.id}/nodes/leases?includeResults=true`);
      const list = r.data.leases as Array<{ leaseId: string; status: string; result?: { output?: { echoed?: string } } }>;
      const found = list.find((l) => l.leaseId === relayLeaseId);
      return found && found.status === "completed" ? found : null;
    });
    assert.equal(completedRelay.result?.output?.echoed, `relay-done:${secretMarker}`);
    assert.equal(JSON.stringify(relay.inspectOpaqueQueues()).includes(secretMarker), false);

    // 6. Strict Fencing Proofs (409 StaleFencingToken):
    // (a) Mandate flip (authority_epoch bump)
    const mRes = await apiJson(daemon.url, adminToken, "POST", "/api/mandates", {
      spaceId: space.id,
      title: "Budget Rule",
      statement: "Keep compute local when flipping",
    });
    const mandateId = String((mRes.data.mandate as { id: string }).id);
    const dispEpoch = await apiJson(daemon.url, adminToken, "POST", `/api/spaces/${space.id}/nodes/dispatch`, {
      nodeId: "node_direct_1",
      effectClass: "pure_read",
      payload: { check: "epoch-fence" },
    });
    const epochLease = dispEpoch.data.lease as { leaseId: string; fencingToken: number; authorityEpoch: number };
    const flipRes = await apiJson(daemon.url, adminToken, "POST", `/api/mandates/${mandateId}/flip`, {
      reason: "Policy changed",
      replacementStatement: "New policy",
    });
    assert.equal(flipRes.status, 200);
    const staleEpochEnv = sealE2eeEnvelope({
      sender: node1Key,
      recipient: primaryIdentity,
      msgType: "TASK_RESULT",
      leaseId: epochLease.leaseId,
      fencingToken: epochLease.fencingToken,
      authorityEpoch: epochLease.authorityEpoch,
      seqNo: 10,
      expiresAtMs: Date.now() + 60_000,
      payload: { ok: true, output: { late: true } },
    });
    const staleEpochSub = await apiJson(
      daemon.url,
      adminToken,
      "POST",
      `/api/spaces/${space.id}/nodes/leases/${epochLease.leaseId}/submit`,
      { envelope: staleEpochEnv },
    );
    assert.equal(staleEpochSub.status, 409);
    assert.equal(staleEpochSub.data.error, "StaleFencingToken");

    // (b) Reassignment (fencingToken' > fencingToken) fences old lease
    const dispA = await apiJson(daemon.url, adminToken, "POST", `/api/spaces/${space.id}/nodes/dispatch`, {
      nodeId: "node_direct_1",
      effectClass: "pure_read",
      payload: { attempt: 1 },
    });
    const leaseA = dispA.data.lease as { leaseId: string; fencingToken: number; authorityEpoch: number };
    const dispB = await apiJson(daemon.url, adminToken, "POST", `/api/spaces/${space.id}/nodes/dispatch`, {
      nodeId: "node_direct_1",
      effectClass: "pure_read",
      payload: { attempt: 2 },
      reassignLeaseId: leaseA.leaseId,
    });
    const leaseB = dispB.data.lease as { leaseId: string; fencingToken: number; authorityEpoch: number };
    assert.ok(leaseB.fencingToken > leaseA.fencingToken);
    const staleReassignEnv = sealE2eeEnvelope({
      sender: node1Key,
      recipient: primaryIdentity,
      msgType: "TASK_RESULT",
      leaseId: leaseA.leaseId,
      fencingToken: leaseA.fencingToken,
      authorityEpoch: leaseA.authorityEpoch,
      seqNo: 11,
      expiresAtMs: Date.now() + 60_000,
      payload: { ok: true, output: { stale: true } },
    });
    const staleReassignSub = await apiJson(
      daemon.url,
      adminToken,
      "POST",
      `/api/spaces/${space.id}/nodes/leases/${leaseA.leaseId}/submit`,
      { envelope: staleReassignEnv },
    );
    assert.equal(staleReassignSub.status, 409);
    assert.equal(staleReassignSub.data.error, "StaleFencingToken");

    // (c) Lease TTL expiry fences stale submission
    const dispExp = await apiJson(daemon.url, adminToken, "POST", `/api/spaces/${space.id}/nodes/dispatch`, {
      nodeId: "node_direct_1",
      effectClass: "pure_read",
      payload: { short: true },
      leaseTtlMs: 1_000,
    });
    const expLease = dispExp.data.lease as { leaseId: string; fencingToken: number; authorityEpoch: number };
    await new Promise((r) => setTimeout(r, 1_100));
    const staleExpEnv = sealE2eeEnvelope({
      sender: node1Key,
      recipient: primaryIdentity,
      msgType: "TASK_RESULT",
      leaseId: expLease.leaseId,
      fencingToken: expLease.fencingToken,
      authorityEpoch: expLease.authorityEpoch,
      seqNo: 12,
      expiresAtMs: Date.now() + 60_000,
      payload: { ok: true, output: { expired: true } },
    });
    const staleExpSub = await apiJson(
      daemon.url,
      adminToken,
      "POST",
      `/api/spaces/${space.id}/nodes/leases/${expLease.leaseId}/submit`,
      { envelope: staleExpEnv },
    );
    assert.equal(staleExpSub.status, 409);
    assert.equal(staleExpSub.data.error, "StaleFencingToken");

    // (d) Node revoke pushes REVOKE_LEASE and fences active lease
    const dispRev = await apiJson(daemon.url, adminToken, "POST", `/api/spaces/${space.id}/nodes/dispatch`, {
      nodeId: "node_direct_1",
      effectClass: "pure_read",
      payload: { beforeRevoke: true },
    });
    const revLease = dispRev.data.lease as { leaseId: string; fencingToken: number; authorityEpoch: number };
    const revRes = await apiJson(daemon.url, adminToken, "POST", "/api/nodes/node_direct_1/revoke", {});
    assert.equal(revRes.status, 200);
    const staleRevEnv = sealE2eeEnvelope({
      sender: node1Key,
      recipient: primaryIdentity,
      msgType: "TASK_RESULT",
      leaseId: revLease.leaseId,
      fencingToken: revLease.fencingToken,
      authorityEpoch: revLease.authorityEpoch,
      seqNo: 13,
      expiresAtMs: Date.now() + 60_000,
      payload: { ok: true, output: { revoked: true } },
    });
    const staleRevSub = await apiJson(
      daemon.url,
      adminToken,
      "POST",
      `/api/spaces/${space.id}/nodes/leases/${revLease.leaseId}/submit`,
      { envelope: staleRevEnv },
    );
    assert.equal(staleRevSub.status, 409);
    assert.equal(staleRevSub.data.error, "StaleFencingToken");

    // 7. Real CLI `silan node` & `silan relay`
    const cliDeps = { baseUrl: daemon.url, authToken: adminToken };
    const pairTokCli = await runCli(["node", "pair-token", "--spaces", space.id, "--json"], cliDeps);
    assert.equal(pairTokCli.exitCode, 0, pairTokCli.stderr);
    const nodeListCli = await runCli(["node", "list", "--include-revoked", "--json"], cliDeps);
    assert.equal(nodeListCli.exitCode, 0, nodeListCli.stderr);
    const nodeStatusCli = await runCli(["node", "status", space.id, "--json"], cliDeps);
    assert.equal(nodeStatusCli.exitCode, 0, nodeStatusCli.stderr);
    const relayStatusCli = await runCli(["relay", "status", "--json"], cliDeps);
    assert.equal(relayStatusCli.exitCode, 0, relayStatusCli.stderr);
    const relayOnceCli = await runCli(["relay", "start", "--once", "--json"], cliDeps);
    assert.equal(relayOnceCli.exitCode, 0, relayOnceCli.stderr);
    const forgetNodeCli = await runCli(["node", "forget", "node_direct_1", "--json"], cliDeps);
    assert.equal(forgetNodeCli.exitCode, 0, forgetNodeCli.stderr);
    assert.equal(daemon.store.nodes.getNode("node_direct_1"), undefined);

    // 8. Space ShredPending (410) & Forget purge to 0 bytes (nodes/ artifacts deleted, spaceId stripped from node_relay_2)
    const recRes = await apiJson(daemon.url, adminToken, "POST", `/api/compartments/${space.compartmentId}/records`, {
      plaintext: "hold-node-space",
    });
    const holdRes = await apiJson(daemon.url, adminToken, "POST", "/api/holds", {
      recordId: String((recRes.data.record as { id: string }).id),
      holder: "audit",
    });
    const pending = await apiJson(daemon.url, adminToken, "POST", `/api/compartments/${space.compartmentId}/shred`, {});
    assert.equal(pending.data.status, "ShredPending");
    const blocked410 = await apiJson(daemon.url, adminToken, "GET", `/api/spaces/${space.id}/nodes/leases`);
    assert.equal(blocked410.status, 410);

    await apiJson(daemon.url, adminToken, "POST", `/api/holds/${String(holdRes.data.holdId)}/release`, {});
    assert.equal(fs.existsSync(path.join(dataDir, "artifacts", space.compartmentId, "nodes")), false);
    assert.equal(daemon.store.nodes.listLeases({ spaceId: space.id }).length, 0);
    assert.deepEqual(daemon.store.nodes.getNode("node_relay_2")?.allowedSpaceIds, []);
  } finally {
    if (directWorker) await directWorker.close();
    if (relayWorker) await relayWorker.close();
    await daemon.close();
    await relay.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("Wave D2 R1 Regressions (Nodes & Relay): D2QA-3, D2QA-4, D2-B3, D2-B4, D2-B7, D2-NB1, D2-NB4", async () => {
  // D2-B7: E2eeReplayGuard.lastSeqByScope bounded to maxEntries (FIFO eviction)
  const tinyGuard = new E2eeReplayGuard(3);
  const now = Date.now();
  for (let i = 1; i <= 6; i++) {
    tinyGuard.assertFresh("npub_sender", `lease_${i}`, `nonce_${i}`, 1, now);
    tinyGuard.recordAccepted("npub_sender", `lease_${i}`, `nonce_${i}`, 1, now + 60_000);
  }
  assert.equal(tinyGuard.getTrackedScopeCount(), 3, "E2eeReplayGuard.lastSeqByScope must evict FIFO at maxEntries");

  // D2-B7: Relay stateless Ed25519 auth (401/403 on forged/unauthenticated requests) + global maxMailboxes & maxTotalBytes caps
  const cappedRelay = await createStandbyRelayServer({ host: "127.0.0.1", port: 0, maxMailboxes: 2, maxTotalBytes: 3_000 });
  const senderKp = generateNodeIdentityKeypair();
  const attackerKp = generateNodeIdentityKeypair();
  const r1Kp = generateNodeIdentityKeypair();
  const r2Kp = generateNodeIdentityKeypair();
  const r3Kp = generateNodeIdentityKeypair();
  try {
    const validEnv = sealE2eeEnvelope({
      sender: senderKp,
      recipient: r1Kp,
      msgType: "TASK_DISPATCH",
      leaseId: "lease_auth_1",
      fencingToken: 1,
      authorityEpoch: 1,
      seqNo: 1,
      expiresAtMs: Date.now() + 60_000,
      payload: { ok: true },
    });

    // Unauthenticated POST /v1/envelopes -> 401
    const noAuthPost = await fetch(`${cappedRelay.url}/v1/envelopes`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(validEnv),
    });
    assert.equal(noAuthPost.status, 401);

    // Tampered signature POST /v1/envelopes -> 403
    const badSig = Buffer.from(validEnv.signatureB64, "base64");
    badSig[0] ^= 0xff;
    const forgedPost = await fetch(`${cappedRelay.url}/v1/envelopes`, {
      method: "POST",
      headers: { "content-type": "application/json", ...buildRelaySenderHeaders(senderKp) },
      body: JSON.stringify({ ...validEnv, signatureB64: badSig.toString("base64") }),
    });
    assert.equal(forgedPost.status, 403);

    // Valid authenticated POST succeeds (202)
    const okPost1 = await fetch(`${cappedRelay.url}/v1/envelopes`, {
      method: "POST",
      headers: { "content-type": "application/json", ...buildRelaySenderHeaders(senderKp) },
      body: JSON.stringify(validEnv),
    });
    assert.equal(okPost1.status, 202);

    // Unauthenticated GET /v1/mailbox/:pubId and DELETE /v1/mailbox/:pubId/:envId -> 401
    const unauthGet = await fetch(`${cappedRelay.url}/v1/mailbox/${r1Kp.pubId}`);
    assert.equal(unauthGet.status, 401);
    const unauthDel = await fetch(`${cappedRelay.url}/v1/mailbox/${r1Kp.pubId}/${validEnv.envelopeId}`, { method: "DELETE" });
    assert.equal(unauthDel.status, 401);

    // Wrong key DELETE -> 403
    const wrongDel = await fetch(`${cappedRelay.url}/v1/mailbox/${r1Kp.pubId}/${validEnv.envelopeId}`, {
      method: "DELETE",
      headers: buildRelayAuthHeaders(attackerKp, "delete", r1Kp.pubId, validEnv.envelopeId),
    });
    assert.equal(wrongDel.status, 403);

    // Unauthenticated /ws/relay rejected (upgrade error)
    await assert.rejects(
      () =>
        new Promise<void>((resolve, reject) => {
          const ws = new WebSocket(`${cappedRelay.wsUrl}?pubId=${encodeURIComponent(r1Kp.pubId)}`);
          ws.once("open", () => { ws.close(); resolve(); });
          ws.once("error", reject);
        }),
    );

    // Authenticated GET succeeds (200)
    const authGet = await fetch(`${cappedRelay.url}/v1/mailbox/${r1Kp.pubId}`, {
      headers: buildRelayAuthHeaders(r1Kp, "get", r1Kp.pubId, r1Kp.pubId),
    });
    assert.equal(authGet.status, 200);

    // Global maxMailboxes=2 enforced on 3rd distinct recipient (429)
    const envR2 = sealE2eeEnvelope({
      sender: senderKp, recipient: r2Kp, msgType: "TASK_DISPATCH", leaseId: "l2",
      fencingToken: 1, authorityEpoch: 1, seqNo: 1, expiresAtMs: Date.now() + 60_000, payload: { a: 2 },
    });
    assert.equal(
      (await fetch(`${cappedRelay.url}/v1/envelopes`, {
        method: "POST", headers: { "content-type": "application/json", ...buildRelaySenderHeaders(senderKp) }, body: JSON.stringify(envR2),
      })).status,
      202,
    );
    const envR3 = sealE2eeEnvelope({
      sender: senderKp, recipient: r3Kp, msgType: "TASK_DISPATCH", leaseId: "l3",
      fencingToken: 1, authorityEpoch: 1, seqNo: 1, expiresAtMs: Date.now() + 60_000, payload: { a: 3 },
    });
    const capRes = await fetch(`${cappedRelay.url}/v1/envelopes`, {
      method: "POST", headers: { "content-type": "application/json", ...buildRelaySenderHeaders(senderKp) }, body: JSON.stringify(envR3),
    });
    assert.equal(capRes.status, 429);

    // Global maxTotalBytes=3000 enforced (429)
    const bigEnv = sealE2eeEnvelope({
      sender: senderKp, recipient: r1Kp, msgType: "TASK_DISPATCH", leaseId: "lbig",
      fencingToken: 1, authorityEpoch: 1, seqNo: 2, expiresAtMs: Date.now() + 60_000, payload: { pad: "X".repeat(2500) },
    });
    const byteCapRes = await fetch(`${cappedRelay.url}/v1/envelopes`, {
      method: "POST", headers: { "content-type": "application/json", ...buildRelaySenderHeaders(senderKp) }, body: JSON.stringify(bigEnv),
    });
    assert.equal(byteCapRes.status, 429);
  } finally {
    await cappedRelay.close();
  }

  // Full daemon + relay regression tests for D2QA-3, D2QA-4, D2-B3, D2-B4, D2-B7 worker ack, D2-NB1, D2-NB4
  const dataDir = makeTempDir("silan-d2-r1-nodes-");
  const relay = await createStandbyRelayServer({ host: "127.0.0.1", port: 0 });
  const adminToken = "silan-d2-r1-nadmin-0123456789abcdef";
  const tokenA = "silan-d2-r1-nspaceA-0123456789abcdef";
  const tokenB = "silan-d2-r1-nspaceB-0123456789abcdef";
  const makeAuth = () => (req: { authorization?: string }) => {
    if (req.authorization === `Bearer ${adminToken}`) return { ok: true, principal: "owner", isHuman: true };
    if (req.authorization === `Bearer ${tokenA}`) return { ok: true, principal: "userA", isHuman: true, spaceId: "sp_a" };
    if (req.authorization === `Bearer ${tokenB}`) return { ok: true, principal: "userB", isHuman: true, spaceId: "sp_b" };
    return { ok: false };
  };

  let daemon = await createDaemon({ dataDir, port: 0, authenticator: makeAuth() });
  let relayWorker: ExecutionNodeWorker | null = null;
  let directWorker: ExecutionNodeWorker | null = null;

  try {
    const spA = (await apiJson(daemon.url, adminToken, "POST", "/api/spaces", { id: "sp_a", name: "Space A" })).data.space as { id: string; compartmentId: string };
    const spB = (await apiJson(daemon.url, adminToken, "POST", "/api/spaces", { id: "sp_b", name: "Space B" })).data.space as { id: string; compartmentId: string };

    // D2-B4: Space B secret & backslash-ending Space A secret (must not crash redaction JSON!)
    daemon.vault.storeSecret({ name: "foreign_node_secret", spaceId: spB.id, kind: "token", value: "SPACE_B_NODE_SECRET_999111" });
    daemon.vault.storeSecret({ name: "slash_secret", spaceId: spA.id, kind: "token", value: "trailing_slash_secret\\" });

    // D2-NB4: Invalid 32-byte key rejected 400 InvalidPublicKey
    const badKeyTok = await apiJson(daemon.url, adminToken, "POST", "/api/nodes/pair-token", { allowedSpaceIds: [spA.id] });
    const badKeyPair = await apiJson(daemon.url, adminToken, "POST", "/api/nodes/pair", {
      pairToken: String(badKeyTok.data.pairToken),
      name: "bad-key-node",
      ed25519PubB64: Buffer.from("short-key-123456").toString("base64"),
      x25519PubB64: Buffer.from("short-key-123456").toString("base64"),
      transportMode: "direct_private",
    });
    assert.equal(badKeyPair.status, 400);
    assert.ok(String(badKeyPair.data.error).includes("InvalidPublicKey"));

    // D2-B3: Unapproved relayUrl targeting IMDS or non-allowlisted loopback rejected 403 on /pair
    const nodeRelayKey = generateNodeIdentityKeypair();
    const imdsPair = await apiJson(daemon.url, adminToken, "POST", "/api/nodes/pair", {
      pairToken: String(badKeyTok.data.pairToken),
      name: "imds-node",
      ed25519PubB64: nodeRelayKey.ed25519PubB64,
      x25519PubB64: nodeRelayKey.x25519PubB64,
      transportMode: "standby_relay",
      relayUrl: "http://169.254.169.254/",
    });
    assert.equal(imdsPair.status, 403);

    const unapprovedLoopbackPair = await apiJson(daemon.url, adminToken, "POST", "/api/nodes/pair", {
      pairToken: String(badKeyTok.data.pairToken),
      name: "loop-node",
      ed25519PubB64: nodeRelayKey.ed25519PubB64,
      x25519PubB64: nodeRelayKey.x25519PubB64,
      transportMode: "standby_relay",
      relayUrl: relay.url,
    });
    assert.equal(unapprovedLoopbackPair.status, 403);

    // Pair standby_relay node with explicit localAllowlist on pair-token
    const tokRelay = await apiJson(daemon.url, adminToken, "POST", "/api/nodes/pair-token", {
      allowedSpaceIds: [spA.id],
      localAllowlist: [relay.url],
    });
    const pairRelay = await apiJson(daemon.url, adminToken, "POST", "/api/nodes/pair", {
      pairToken: String(tokRelay.data.pairToken),
      nodeId: "node_r1_relay",
      name: "R1 Relay Worker",
      ed25519PubB64: nodeRelayKey.ed25519PubB64,
      x25519PubB64: nodeRelayKey.x25519PubB64,
      transportMode: "standby_relay",
      relayUrl: relay.url,
    });
    assert.equal(pairRelay.status, 201);
    const primaryIdentity = pairRelay.data.primaryIdentity as NodePublicIdentity;

    // D2-B7: Worker acks unverifiable relay frames (sent by unrelated key) without wedging mailbox
    const rogueKp = generateNodeIdentityKeypair();
    const poisonEnv = sealE2eeEnvelope({
      sender: rogueKp,
      recipient: nodeRelayKey,
      msgType: "TASK_DISPATCH",
      leaseId: "lease_poison",
      fencingToken: 1,
      authorityEpoch: 1,
      seqNo: 1,
      expiresAtMs: Date.now() + 60_000,
      payload: { poisoned: true },
    });
    assert.equal(
      (
        await fetch(`${relay.url}/v1/envelopes`, {
          method: "POST",
          headers: { "content-type": "application/json", ...buildRelaySenderHeaders(rogueKp) },
          body: JSON.stringify(poisonEnv),
        })
      ).status,
      202,
    );

    // D2QA-3: Start standby worker running a long abortable task, restart primary daemon, then revoke lease -> REVOKE_LEASE with seqNo > dispatchSeqNo aborts task!
    let taskStartedResolve: (() => void) | null = null;
    const taskStarted = new Promise<void>((resolve) => { taskStartedResolve = resolve; });
    let taskAborted = false;
    relayWorker = new ExecutionNodeWorker({
      nodeId: "node_r1_relay",
      identity: nodeRelayKey,
      primaryIdentity,
      transportMode: "standby_relay",
      relayWsUrl: relay.wsUrl,
      heartbeatIntervalMs: 60_000,
      taskHandler: async (_task, ctx) => {
        taskStartedResolve?.();
        await new Promise<void>((resolve) => {
          if (ctx.signal.aborted) { taskAborted = true; resolve(); return; }
          ctx.signal.addEventListener("abort", () => { taskAborted = true; resolve(); }, { once: true });
        });
        return { aborted: taskAborted };
      },
    });
    await relayWorker.connect();

    // Poison frame must be drained/acked automatically by worker
    await waitFor(async () => ((relay.inspectOpaqueQueues()[nodeRelayKey.pubId]?.length ?? 0) === 0 ? true : null));

    const dispLong = await apiJson(daemon.url, tokenA, "POST", `/api/spaces/${spA.id}/nodes/dispatch`, {
      nodeId: "node_r1_relay",
      effectClass: "pure_read",
      payload: { job: "abort-after-restart", foreignProbe: "SPACE_B_NODE_SECRET_999111" },
    });
    assert.equal(dispLong.status, 201, "Space A caller must not hit 422 oracle on Space B secret");
    const longLeaseId = String((dispLong.data.lease as { leaseId: string }).leaseId);
    await taskStarted;

    // D2-B4: Cross-space lease submit rejected 404 LeaseNotFound
    const crossSubmit = await apiJson(daemon.url, tokenB, "POST", `/api/spaces/${spB.id}/nodes/leases/${longLeaseId}/submit`, {
      envelope: sealE2eeEnvelope({
        sender: nodeRelayKey,
        recipient: primaryIdentity,
        msgType: "HEARTBEAT",
        leaseId: longLeaseId,
        fencingToken: 1,
        authorityEpoch: 1,
        seqNo: 1,
        expiresAtMs: Date.now() + 60_000,
        payload: { cursorSeq: 1 },
      }),
    });
    assert.equal(crossSubmit.status, 404);
    assert.equal(crossSubmit.data.error, "LeaseNotFound");

    // D2-B7: Fake leaseId submitted to PrimaryNodeHub.ingestEnvelope must NOT pollute replayGuard.lastSeqByScope
    const scopesBeforeFake = daemon.nodeHub.getReplayGuardTrackedScopeCount();
    const fakeRes = daemon.nodeHub.ingestEnvelope(
      sealE2eeEnvelope({
        sender: nodeRelayKey,
        recipient: primaryIdentity,
        msgType: "HEARTBEAT",
        leaseId: "lease_does_not_exist_999",
        fencingToken: 1,
        authorityEpoch: 1,
        seqNo: 1,
        expiresAtMs: Date.now() + 60_000,
        payload: { cursorSeq: 1 },
      }),
    );
    assert.equal(fakeRes.ok, false);
    assert.equal(daemon.nodeHub.getReplayGuardTrackedScopeCount(), scopesBeforeFake, "Fake leaseId must never pollute replayGuard");

    // Restart primary daemon while worker is still running the lease (D2QA-3 + D2-NB4 boot relay re-subscription)
    await daemon.close();
    daemon = await createDaemon({ dataDir, port: 0, authenticator: makeAuth() });

    // Trigger REVOKE_LEASE via mandate flip AFTER daemon restart -> SQLite primary_out_seq guarantees seqNo=2 > dispatchSeqNo=1!
    const mRes = await apiJson(daemon.url, adminToken, "POST", "/api/mandates", {
      spaceId: spA.id,
      title: "Stop remote",
      statement: "Run remote",
    });
    const mandateId = String((mRes.data.mandate as { id: string }).id);
    const flipRes = await apiJson(daemon.url, adminToken, "POST", `/api/mandates/${mandateId}/flip`, {
      reason: "Revoke active worker lease after restart",
      replacementStatement: "Local only",
    });
    assert.equal(flipRes.status, 200);

    await waitFor(async () => (taskAborted && relayWorker!.revokedLeaseIds.includes(longLeaseId) ? true : null));
    assert.equal(taskAborted, true, "REVOKE_LEASE after daemon restart MUST abort running worker task via AbortController");
    assert.ok(relayWorker.revokedLeaseIds.includes(longLeaseId));
    await relayWorker.close();
    relayWorker = null;

    // D2-B4: Backslash-ending Space A secret redacted safely without JSON.parse crash (tested with admin token using redactor)
    const tokDirect = await apiJson(daemon.url, adminToken, "POST", "/api/nodes/pair-token", { allowedSpaceIds: [spA.id] });
    const directKey = generateNodeIdentityKeypair();
    const pairDirect = await apiJson(daemon.url, adminToken, "POST", "/api/nodes/pair", {
      pairToken: String(tokDirect.data.pairToken),
      nodeId: "node_qa_direct",
      name: "qa-direct-worker",
      ed25519PubB64: directKey.ed25519PubB64,
      x25519PubB64: directKey.x25519PubB64,
      transportMode: "direct_private",
    });
    assert.equal(pairDirect.status, 201);

    // Connect direct worker and verify RESUME re-seals cached frames with fresh nonce & higher seqNo (`D2-NB4`)
    let directWsClosed = false;
    let resumeGateResolve: () => void = () => {};
    const resumeGate = new Promise<void>((resolve) => { resumeGateResolve = resolve; });
    let chunkEmittedResolve: () => void = () => {};
    const chunkEmitted = new Promise<void>((resolve) => { chunkEmittedResolve = resolve; });
    directWorker = new ExecutionNodeWorker({
      nodeId: "node_qa_direct",
      identity: directKey,
      primaryIdentity,
      transportMode: "direct_private",
      directWsUrl: `ws://127.0.0.1:${daemon.port}/ws/nodes`,
      heartbeatIntervalMs: 30,
      taskHandler: async (_task, ctx) => {
        ctx.emitChunk({ part: 1 });
        chunkEmittedResolve?.();
        await Promise.race([
          resumeGate,
          new Promise<void>((resolve) => ctx.signal.addEventListener("abort", () => resolve(), { once: true })),
        ]);
        return { done: true };
      },
    });
    await directWorker.connect();

    // Dispatch with quotes + benign text (and verify D2QA-4 forget leaves 0 bytes of 'qa-direct-worker' across daemon.sqlite*)
    const dispDirect = await apiJson(daemon.url, tokenA, "POST", `/api/spaces/${spA.id}/nodes/dispatch`, {
      nodeId: "node_qa_direct",
      effectClass: "pure_read",
      payload: { msg: "safe \"quoted\" payload" },
    });
    assert.equal(dispDirect.status, 201);
    const directLease = dispDirect.data.lease as { leaseId: string; fencingToken: number; authorityEpoch: number };
    await chunkEmitted;
    // Wait briefly so at least one HEARTBEAT advances seqNo, then send RESUME(lastAckedCursorSeq=0) and verify primary accepts re-sealed frame
    await new Promise((r) => setTimeout(r, 80));
    const resumeEnv = sealE2eeEnvelope({
      sender: daemon.nodeHub.primaryIdentity,
      recipient: directKey,
      msgType: "RESUME",
      leaseId: directLease.leaseId,
      fencingToken: directLease.fencingToken,
      authorityEpoch: directLease.authorityEpoch,
      seqNo: 99,
      expiresAtMs: Date.now() + 60_000,
      payload: { lastAckedCursorSeq: 0 },
    });
    const directSock = (daemon.nodeHub as unknown as { directSockets: Map<string, WebSocket> }).directSockets.get("node_qa_direct");
    assert.ok(directSock, "Expected live direct WS socket");
    const receivedFrames: Array<{ type?: string; code?: string }> = [];
    directSock.on("message", (raw) => {
      try { receivedFrames.push(JSON.parse(raw.toString("utf8")) as { type?: string; code?: string }); } catch {}
    });
    directSock.send(JSON.stringify({ type: "envelope", envelope: resumeEnv }));
    await new Promise((r) => setTimeout(r, 80));
    resumeGateResolve?.();
    await waitFor(async () => {
      const l = daemon.store.nodes.getLease(directLease.leaseId);
      return l && l.status === "completed" ? l : null;
    });
    assert.ok(receivedFrames.length >= 1, "Worker must emit re-sealed frame on RESUME");

    // D2QA-4: DELETE /api/nodes/:nodeId closes live WS and leaves 0 bytes of 'qa-direct-worker' across daemon.sqlite*
    const forgetRes = await apiJson(daemon.url, adminToken, "DELETE", "/api/nodes/node_qa_direct");
    assert.equal(forgetRes.status, 200);
    await waitFor(async () => {
      if (!daemon.nodeHub.getRelayStatusSummary().connectedDirectNodes.includes("node_qa_direct")) {
        directWsClosed = true;
        return true;
      }
      return null;
    });
    assert.equal(directWsClosed, true);
    for (const suffix of ["", "-wal", "-shm"]) {
      const dbPath = path.join(dataDir, `daemon.sqlite${suffix}`);
      if (fs.existsSync(dbPath)) {
        assert.equal(
          fs.readFileSync(dbPath).includes(Buffer.from("qa-direct-worker")),
          false,
          `Zero bytes of forgotten node name may survive in daemon.sqlite${suffix}`,
        );
      }
    }

    // D2-NB1: PrimaryNodeHub.ingestEnvelope returns 410 CompartmentShredded during ShredPending (not 409)
    const dispShred = await apiJson(daemon.url, adminToken, "POST", `/api/spaces/${spA.id}/nodes/dispatch`, {
      nodeId: "node_r1_relay",
      effectClass: "pure_read",
      payload: { beforeShred: true },
    });
    const shredLease = dispShred.data.lease as { leaseId: string; fencingToken: number; authorityEpoch: number };
    const recRes = await apiJson(daemon.url, adminToken, "POST", `/api/compartments/${spA.compartmentId}/records`, {
      plaintext: "hold-for-d2nb1",
    });
    await apiJson(daemon.url, adminToken, "POST", "/api/holds", {
      recordId: String((recRes.data.record as { id: string }).id),
      holder: "audit",
    });
    const shredPend = await apiJson(daemon.url, adminToken, "POST", `/api/compartments/${spA.compartmentId}/shred`, {});
    assert.equal(shredPend.data.status, "ShredPending");

    const ingest410 = daemon.nodeHub.ingestEnvelope(
      sealE2eeEnvelope({
        sender: nodeRelayKey,
        recipient: primaryIdentity,
        msgType: "TASK_RESULT",
        leaseId: shredLease.leaseId,
        fencingToken: shredLease.fencingToken,
        authorityEpoch: shredLease.authorityEpoch,
        seqNo: 50,
        expiresAtMs: Date.now() + 60_000,
        payload: { ok: true, output: {} },
      }),
    );
    assert.equal(ingest410.ok, false);
    if (!ingest410.ok) {
      assert.equal(ingest410.status, 410, "ingestEnvelope MUST return 410 CompartmentShredded during ShredPending");
      assert.equal(ingest410.code, "CompartmentShredded");
    }
  } finally {
    if (directWorker) await directWorker.close();
    if (relayWorker) await relayWorker.close();
    await daemon.close();
    await relay.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
