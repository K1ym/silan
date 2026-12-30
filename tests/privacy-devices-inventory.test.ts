import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createDaemon } from "../apps/daemon/src/index.ts";
import {
  IME_PAIRING_GRANT_TYPE,
  PrivacyDevicesResponseSchema,
  type PrivacyComputeNodeEntry,
  type PrivacyDevicesResponse,
  type PrivacyImeDeviceEntry,
} from "../packages/contracts/src/index.ts";
import { createDpopProof } from "../packages/ports/src/ime/index.ts";
import {
  createStandbyRelayServer,
  ExecutionNodeWorker,
  generateNodeIdentityKeypair,
  type NodePublicIdentity,
} from "../packages/ports/src/index.ts";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function apiReq(
  baseUrl: string,
  token: string | null,
  method: string,
  urlPath: string,
  body?: unknown,
  extraHeaders?: Record<string, string>,
): Promise<{ status: number; headers: Headers; rawText: string; data: Record<string, unknown> }> {
  const headers: Record<string, string> = { ...(extraHeaders ?? {}) };
  if (token !== null) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const rawText = await res.text();
  return {
    status: res.status,
    headers: res.headers,
    rawText,
    data: rawText ? (JSON.parse(rawText) as Record<string, unknown>) : {},
  };
}

async function waitFor<T>(fn: () => Promise<T | null>, timeoutMs = 5_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await fn();
    if (val !== null) return val;
    await new Promise((r) => setTimeout(r, 30));
  }
  throw new Error("Timed out waiting for condition");
}

async function pairImeDevice(params: {
  baseUrl: string;
  adminToken: string;
  deviceLabel: string;
  allowedSpaceIds?: string[];
  scopes?: string[];
  nowMs?: () => number;
}) {
  const grantRes = await apiReq(params.baseUrl, params.adminToken, "POST", "/api/auth/pairing-token", {
    deviceLabel: params.deviceLabel,
    allowedSpaceIds: params.allowedSpaceIds ?? [],
    ...(params.scopes ? { scopes: params.scopes } : {}),
  });
  assert.equal(grantRes.status, 201, `IME grant failed: ${grantRes.rawText}`);
  const pairUrl = String(grantRes.data.pairUrl);
  const oneTimeToken = pairUrl.split("#token=")[1] ?? "";
  assert.ok(oneTimeToken.length >= 16);

  const kp = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const nowSec = Math.floor((params.nowMs?.() ?? Date.now()) / 1000);
  const tokenUrl = `${params.baseUrl}/oauth/token`;
  const pairProof = createDpopProof({
    privateKey: kp.privateKey,
    publicKey: kp.publicKey,
    htm: "POST",
    htu: tokenUrl,
    iat: nowSec,
    jti: `jti-pair-${crypto.randomUUID()}`,
  });
  const exRes = await apiReq(
    params.baseUrl,
    null,
    "POST",
    "/oauth/token",
    {
      grant_type: IME_PAIRING_GRANT_TYPE,
      pairing_token: oneTimeToken,
      device_label: params.deviceLabel,
    },
    { dpop: pairProof },
  );
  assert.equal(exRes.status, 200, `IME token exchange failed: ${exRes.rawText}`);

  const accessToken = String(exRes.data.accessToken);
  const refreshToken = String(exRes.data.refreshToken);
  const deviceId = String(exRes.data.deviceId);
  const compartmentId = String(exRes.data.compartmentId);
  const jkt = String(exRes.data.jkt);

  const callWithDpop = (method: string, urlPath: string, body?: unknown) => {
    const iat = Math.floor((params.nowMs?.() ?? Date.now()) / 1000);
    const proof = createDpopProof({
      privateKey: kp.privateKey,
      publicKey: kp.publicKey,
      htm: method,
      htu: `${params.baseUrl}${urlPath}`,
      iat,
      jti: `jti-${crypto.randomUUID()}`,
      accessToken,
    });
    return apiReq(params.baseUrl, null, method, urlPath, body, {
      authorization: `DPoP ${accessToken}`,
      dpop: proof,
    });
  };

  return { deviceId, compartmentId, jkt, accessToken, refreshToken, oneTimeToken, kp, callWithDpop };
}

async function pairComputeNode(params: {
  baseUrl: string;
  adminToken: string;
  nodeId: string;
  name: string;
  allowedSpaceIds: string[];
  transportMode?: "direct_private" | "standby_relay";
  endpointUrl?: string | null;
  relayUrl?: string | null;
  localAllowlist?: string[];
  capCeiling?: { maxEffectClass?: "pure_read" | "reversible"; maxCostUsdPerTask?: number; maxRuntimeMs?: number };
}) {
  const tokRes = await apiReq(params.baseUrl, params.adminToken, "POST", "/api/nodes/pair-token", {
    allowedSpaceIds: params.allowedSpaceIds,
    ...(params.capCeiling ? { capCeiling: params.capCeiling } : {}),
    ...(params.localAllowlist ? { localAllowlist: params.localAllowlist } : {}),
  });
  assert.equal(tokRes.status, 201, `Node pair-token failed: ${tokRes.rawText}`);
  const pairToken = String(tokRes.data.pairToken);

  const keypair = generateNodeIdentityKeypair();
  const pairRes = await apiReq(params.baseUrl, params.adminToken, "POST", "/api/nodes/pair", {
    pairToken,
    nodeId: params.nodeId,
    name: params.name,
    ed25519PubB64: keypair.ed25519PubB64,
    x25519PubB64: keypair.x25519PubB64,
    transportMode: params.transportMode ?? "direct_private",
    ...(params.endpointUrl !== undefined ? { endpointUrl: params.endpointUrl } : {}),
    ...(params.relayUrl !== undefined ? { relayUrl: params.relayUrl } : {}),
  });
  assert.equal(pairRes.status, 201, `Node pair failed: ${pairRes.rawText}`);
  return {
    nodeId: params.nodeId,
    pairToken,
    keypair,
    primaryIdentity: pairRes.data.primaryIdentity as NodePublicIdentity,
  };
}

test("PRIVACY-DEVICES-1: Strictly owner-only authorization gate blocks restricted principals, agents, and IME tokens", async () => {
  const dataDir = makeTempDir("silan-priv-dev-auth-");
  const ownerToken = "silan-owner-token-0123456789abcdef";
  const scopedHumanToken = "silan-scoped-human-0123456789abcdef";
  const scopedAgentToken = "silan-scoped-agent-0123456789abcdef";
  const unscopedAgentToken = "silan-unscoped-agent-0123456789abcdef";

  const daemon = await createDaemon({
    dataDir,
    port: 0,
    authenticator: (req) => {
      if (req.authorization === `Bearer ${ownerToken}`) return { ok: true, principal: "owner", isHuman: true };
      if (req.authorization === `Bearer ${scopedHumanToken}`) {
        return { ok: true, principal: "space-human", isHuman: true, spaceId: "spc_gate" };
      }
      if (req.authorization === `Bearer ${scopedAgentToken}`) {
        return { ok: true, principal: "space-bot", isHuman: false, spaceId: "spc_gate" };
      }
      if (req.authorization === `Bearer ${unscopedAgentToken}`) {
        return { ok: true, principal: "unscoped-agent", isHuman: false };
      }
      return { ok: false };
    },
  });

  try {
    // Empty daemon starts with clean empty inventory
    const emptyRes = await apiReq(daemon.url, ownerToken, "GET", "/api/privacy/devices");
    assert.equal(emptyRes.status, 200);
    assert.equal(emptyRes.headers.get("cache-control"), "no-store");
    const emptyParsed = PrivacyDevicesResponseSchema.parse(emptyRes.data);
    assert.equal(emptyParsed.summary.totalCount, 0);
    assert.deepEqual(emptyParsed.devices, []);

    const spRes = await apiReq(daemon.url, ownerToken, "POST", "/api/spaces", { id: "spc_gate", name: "Gate Space" });
    assert.equal(spRes.status, 201);

    const ime = await pairImeDevice({
      baseUrl: daemon.url,
      adminToken: ownerToken,
      deviceLabel: "Pocket Phone",
      allowedSpaceIds: ["spc_gate"],
    });

    // Unauthenticated -> 401
    assert.equal((await apiReq(daemon.url, null, "GET", "/api/privacy/devices")).status, 401);

    // Space-scoped human -> 403
    assert.equal((await apiReq(daemon.url, scopedHumanToken, "GET", "/api/privacy/devices")).status, 403);

    // Non-human principals (scoped & unscoped) -> 403
    assert.equal((await apiReq(daemon.url, scopedAgentToken, "GET", "/api/privacy/devices")).status, 403);
    assert.equal((await apiReq(daemon.url, unscopedAgentToken, "GET", "/api/privacy/devices")).status, 403);

    // IME DPoP token & Bearer-smuggled IME token -> 401
    assert.equal((await ime.callWithDpop("GET", "/api/privacy/devices")).status, 401);
    assert.equal((await apiReq(daemon.url, ime.accessToken, "GET", "/api/privacy/devices")).status, 401);

    // Invalid includeRevoked query -> 400
    assert.equal((await apiReq(daemon.url, ownerToken, "GET", "/api/privacy/devices?includeRevoked=maybe")).status, 400);

    // Owner succeeds with no-store and strict schema compliance
    const okRes = await apiReq(daemon.url, ownerToken, "GET", "/api/privacy/devices");
    assert.equal(okRes.status, 200);
    assert.equal(okRes.headers.get("cache-control"), "no-store");
    const parsed = PrivacyDevicesResponseSchema.parse(okRes.data);
    assert.equal(parsed.summary.totalCount, 1);
    assert.equal(parsed.identityCorrelation, "separate_by_role_and_source_id");
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("PRIVACY-DEVICES-2: Same-name devices stay distinct across/within roles and individual revocation never interferes with another", async () => {
  const dataDir = makeTempDir("silan-priv-dev-same-name-");
  const ownerToken = "silan-owner-token-same-name-01234567";
  const relay = await createStandbyRelayServer({ host: "127.0.0.1", port: 0 });

  const daemon = await createDaemon({
    dataDir,
    port: 0,
    authenticator: (req) =>
      req.authorization === `Bearer ${ownerToken}` ? { ok: true, principal: "owner", isHuman: true } : { ok: false },
  });

  try {
    assert.equal(
      (await apiReq(daemon.url, ownerToken, "POST", "/api/spaces", { id: "spc_alpha", name: "Alpha Work" })).status,
      201,
    );
    assert.equal(
      (await apiReq(daemon.url, ownerToken, "POST", "/api/spaces", { id: "spc_beta", name: "Beta Research" })).status,
      201,
    );

    const sharedLabel = "Lev's Studio Machine";

    // Four distinct authorizations all sharing the exact same label!
    const ime1 = await pairImeDevice({
      baseUrl: daemon.url,
      adminToken: ownerToken,
      deviceLabel: sharedLabel,
      allowedSpaceIds: ["spc_alpha"],
      scopes: ["ime:assist", "ime:memory:write"],
    });
    const ime2 = await pairImeDevice({
      baseUrl: daemon.url,
      adminToken: ownerToken,
      deviceLabel: sharedLabel,
      allowedSpaceIds: [],
      scopes: ["ime:assist", "ime:voice:transcribe"],
    });
    const ime3 = await pairImeDevice({
      baseUrl: daemon.url,
      adminToken: ownerToken,
      deviceLabel: sharedLabel,
      allowedSpaceIds: [],
      scopes: ["ime:voice:transcribe"],
    });
    const node1 = await pairComputeNode({
      baseUrl: daemon.url,
      adminToken: ownerToken,
      nodeId: "node_studio_direct",
      name: sharedLabel,
      allowedSpaceIds: ["spc_alpha"],
      transportMode: "direct_private",
      capCeiling: { maxEffectClass: "reversible", maxCostUsdPerTask: 3, maxRuntimeMs: 90_000 },
    });
    const node2 = await pairComputeNode({
      baseUrl: daemon.url,
      adminToken: ownerToken,
      nodeId: "node_studio_relay",
      name: sharedLabel,
      allowedSpaceIds: ["spc_beta"],
      transportMode: "standby_relay",
      relayUrl: relay.url,
      localAllowlist: [relay.url],
      capCeiling: { maxEffectClass: "pure_read", maxCostUsdPerTask: 1, maxRuntimeMs: 30_000 },
    });

    const beforeRes = await apiReq(daemon.url, ownerToken, "GET", "/api/privacy/devices");
    assert.equal(beforeRes.status, 200);
    const before = PrivacyDevicesResponseSchema.parse(beforeRes.data);

    assert.equal(before.summary.totalCount, 5);
    assert.equal(before.summary.imeSessionCount, 3);
    assert.equal(before.summary.activeImeSessionCount, 3);
    assert.equal(before.summary.computeNodeCount, 2);
    assert.equal(before.summary.activeComputeNodeCount, 2);
    assert.equal(before.identityCorrelation, "separate_by_role_and_source_id");
    assert.equal(new Set(before.devices.map((d) => d.entryKey)).size, 5);
    assert.ok(before.devices.every((d) => d.label === sharedLabel));

    const findEntry = (resp: PrivacyDevicesResponse, role: "ime_session" | "compute_node", sourceId: string) =>
      resp.devices.find((d) => d.role === role && d.sourceId === sourceId);

    const bIme1 = findEntry(before, "ime_session", ime1.deviceId) as PrivacyImeDeviceEntry;
    const bIme3 = findEntry(before, "ime_session", ime3.deviceId) as PrivacyImeDeviceEntry;
    const bNode1 = findEntry(before, "compute_node", node1.nodeId) as PrivacyComputeNodeEntry;
    const bNode2 = findEntry(before, "compute_node", node2.nodeId) as PrivacyComputeNodeEntry;

    assert.deepEqual(
      bIme1.visibleScope.spaces.map((s) => s.spaceId),
      ["spc_alpha"],
    );
    assert.equal(bIme1.visibleScope.globalAssistMemory, true);
    assert.equal(bIme3.visibleScope.globalAssistMemory, false);
    assert.deepEqual(bIme3.visibleScope.spaces, []);
    assert.equal(bIme1.activeLeaseCount, null);
    assert.deepEqual(
      bNode1.visibleScope.spaces.map((s) => s.spaceId),
      ["spc_alpha"],
    );
    assert.equal(bNode1.visibleScope.maxEffectClass, "reversible");
    assert.deepEqual(
      bNode2.visibleScope.spaces.map((s) => s.spaceId),
      ["spc_beta"],
    );
    assert.equal(bNode2.visibleScope.maxEffectClass, "pure_read");

    // 1. Revoke ONLY ime1 via existing IME revocation route — must NOT affect ime2, ime3, node1, or node2!
    const revokeIme1 = await apiReq(
      daemon.url,
      ownerToken,
      "POST",
      `/api/privacy/devices/${encodeURIComponent(ime1.deviceId)}/revoke`,
      {},
    );
    assert.equal(revokeIme1.status, 200);

    // Verify real enforcement: ime1 DPoP blocked, ime2 DPoP still succeeds, node1 still accepts dispatch!
    assert.equal((await ime1.callWithDpop("GET", "/api/ime/health")).status, 401);
    assert.equal((await ime2.callWithDpop("GET", "/api/ime/health")).status, 200);
    const dispNode1 = await apiReq(daemon.url, ownerToken, "POST", "/api/spaces/spc_alpha/nodes/dispatch", {
      nodeId: node1.nodeId,
      effectClass: "pure_read",
      payload: { check: "node1-unaffected" },
    });
    assert.equal(dispNode1.status, 201);

    const afterImeRevoke = PrivacyDevicesResponseSchema.parse(
      (await apiReq(daemon.url, ownerToken, "GET", "/api/privacy/devices")).data,
    );
    const aIme1 = findEntry(afterImeRevoke, "ime_session", ime1.deviceId) as PrivacyImeDeviceEntry;
    const aIme2 = findEntry(afterImeRevoke, "ime_session", ime2.deviceId) as PrivacyImeDeviceEntry;
    const aNode1 = findEntry(afterImeRevoke, "compute_node", node1.nodeId) as PrivacyComputeNodeEntry;
    assert.equal(aIme1.authorizationStatus, "revoked");
    assert.notEqual(aIme1.revokedAtMs, null);
    assert.deepEqual(aIme1.visibleScope, { spaces: [], scopes: [], globalAssistMemory: false });
    assert.equal(aIme2.authorizationStatus, "active");
    assert.equal(aNode1.authorizationStatus, "active");
    assert.equal(aNode1.activeLeaseCount, 1);

    // 2. Revoke ONLY node1 via existing compute-node revocation route — must NOT affect node2 or ime2/ime3!
    const revokeNode1 = await apiReq(
      daemon.url,
      ownerToken,
      "POST",
      `/api/nodes/${encodeURIComponent(node1.nodeId)}/revoke`,
    );
    assert.equal(revokeNode1.status, 200);

    // Verify real enforcement: node1 dispatch blocked (409), node2 dispatch still succeeds, ime2 still succeeds!
    const blockedNode1 = await apiReq(daemon.url, ownerToken, "POST", "/api/spaces/spc_alpha/nodes/dispatch", {
      nodeId: node1.nodeId,
      effectClass: "pure_read",
      payload: { check: "blocked" },
    });
    assert.equal(blockedNode1.status, 409);
    assert.equal((await ime2.callWithDpop("GET", "/api/ime/health")).status, 200);

    const afterNodeRevoke = PrivacyDevicesResponseSchema.parse(
      (await apiReq(daemon.url, ownerToken, "GET", "/api/privacy/devices")).data,
    );
    const rNode1 = findEntry(afterNodeRevoke, "compute_node", node1.nodeId) as PrivacyComputeNodeEntry;
    const rNode2 = findEntry(afterNodeRevoke, "compute_node", node2.nodeId) as PrivacyComputeNodeEntry;
    assert.equal(rNode1.authorizationStatus, "revoked");
    assert.equal(rNode1.revokedAtMs, null, "execution_nodes has no persisted revoked_at_ms; must not infer it");
    assert.equal(rNode1.activeLeaseCount, 0);
    assert.deepEqual(rNode1.visibleScope, {
      spaces: [],
      maxEffectClass: null,
      maxRuntimeMs: null,
      maxCostUsdPerTask: null,
    });
    assert.equal(rNode2.authorizationStatus, "active");
    assert.deepEqual(
      rNode2.visibleScope.spaces.map((s) => s.spaceId),
      ["spc_beta"],
    );

    // 3. ?includeRevoked=false returns only the 3 active authorizations
    const activeOnly = PrivacyDevicesResponseSchema.parse(
      (await apiReq(daemon.url, ownerToken, "GET", "/api/privacy/devices?includeRevoked=false")).data,
    );
    assert.equal(activeOnly.includeRevoked, false);
    assert.equal(activeOnly.summary.totalCount, 3);
    assert.ok(activeOnly.devices.every((d) => d.authorizationStatus === "active"));
  } finally {
    await daemon.close();
    await relay.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("PRIVACY-DEVICES-3: Trustworthy connectivity & lease counts never conflate authorization active with online", async () => {
  const dataDir = makeTempDir("silan-priv-dev-status-");
  const ownerToken = "silan-owner-token-status-0123456789a";
  const relay = await createStandbyRelayServer({ host: "127.0.0.1", port: 0 });

  let wallNow = Date.now();
  let bootNow = 10_000;
  const advanceClock = (ms: number) => {
    wallNow += ms;
    bootNow += ms;
  };

  const daemon = await createDaemon({
    dataDir,
    port: 0,
    clock: { wallNowMs: () => wallNow, bootNowMs: () => bootNow, monoNowMs: () => bootNow },
    imeAccessTokenTtlMs: 20_000,
    imeRollingRenewalTtlMs: 50_000,
    authenticator: (req) =>
      req.authorization === `Bearer ${ownerToken}` ? { ok: true, principal: "owner", isHuman: true } : { ok: false },
  });

  let directWorker: ExecutionNodeWorker | null = null;
  let relayWorker: ExecutionNodeWorker | null = null;

  try {
    assert.equal(
      (await apiReq(daemon.url, ownerToken, "POST", "/api/spaces", { id: "spc_ops", name: "Ops Space" })).status,
      201,
    );

    const directNode = await pairComputeNode({
      baseUrl: daemon.url,
      adminToken: ownerToken,
      nodeId: "node_direct_ops",
      name: "Direct Workstation",
      allowedSpaceIds: ["spc_ops"],
      transportMode: "direct_private",
    });
    const relayNode = await pairComputeNode({
      baseUrl: daemon.url,
      adminToken: ownerToken,
      nodeId: "node_relay_ops",
      name: "Relay Workstation",
      allowedSpaceIds: ["spc_ops"],
      transportMode: "standby_relay",
      relayUrl: relay.url,
      localAllowlist: [relay.url],
    });
    const ime = await pairImeDevice({
      baseUrl: daemon.url,
      adminToken: ownerToken,
      deviceLabel: "Mobile IME",
      allowedSpaceIds: ["spc_ops"],
      nowMs: () => wallNow,
    });

    const getDevices = async () =>
      PrivacyDevicesResponseSchema.parse(
        (await apiReq(daemon.url, ownerToken, "GET", "/api/privacy/devices")).data,
      );

    // 1. Immediately after pairing: auth is active, yet NO device is falsely marked online!
    const snap1 = await getDevices();
    const dDirect1 = snap1.devices.find((d) => d.sourceId === directNode.nodeId) as PrivacyComputeNodeEntry;
    const dRelay1 = snap1.devices.find((d) => d.sourceId === relayNode.nodeId) as PrivacyComputeNodeEntry;
    const dIme1 = snap1.devices.find((d) => d.sourceId === ime.deviceId) as PrivacyImeDeviceEntry;

    assert.equal(dDirect1.authorizationStatus, "active");
    assert.equal(dDirect1.connectivity.liveConnectionState, "not_connected");
    assert.equal(dDirect1.activeLeaseCount, 0);

    assert.equal(dRelay1.authorizationStatus, "active");
    assert.equal(dRelay1.connectivity.liveConnectionState, "unobservable");

    assert.equal(dIme1.authorizationStatus, "active");
    assert.equal(dIme1.connectivity.liveConnectionState, "unobservable");
    assert.equal(snap1.summary.directConnectedComputeNodeCount, 0);

    // 2. Dispatch lease while directNode is NOT connected -> activeLeaseCount=1, liveConnectionState still not_connected!
    const offlineDisp = await apiReq(daemon.url, ownerToken, "POST", "/api/spaces/spc_ops/nodes/dispatch", {
      nodeId: directNode.nodeId,
      effectClass: "pure_read",
      payload: { job: "short-ttl" },
      leaseTtlMs: 5_000,
    });
    assert.equal(offlineDisp.status, 201);
    assert.equal(offlineDisp.data.delivery, "queued_offline");

    const snap2 = await getDevices();
    const dDirect2 = snap2.devices.find((d) => d.sourceId === directNode.nodeId) as PrivacyComputeNodeEntry;
    assert.equal(dDirect2.activeLeaseCount, 1);
    assert.equal(dDirect2.connectivity.liveConnectionState, "not_connected");

    // 3. Advance clock past leaseTtlMs (5s) -> stale uncollected lease MUST drop out of activeLeaseCount!
    advanceClock(6_000);
    const snapExpiredLease = await getDevices();
    const dDirectExp = snapExpiredLease.devices.find((d) => d.sourceId === directNode.nodeId) as PrivacyComputeNodeEntry;
    assert.equal(dDirectExp.activeLeaseCount, 0);

    // 4. IME authenticated call advances lastActivityAtMs, but liveConnectionState stays unobservable!
    assert.equal((await ime.callWithDpop("GET", "/api/ime/health")).status, 200);
    const snapImeSeen = await getDevices();
    const dImeSeen = snapImeSeen.devices.find((d) => d.sourceId === ime.deviceId) as PrivacyImeDeviceEntry;
    assert.equal(dImeSeen.connectivity.liveConnectionState, "unobservable");
    assert.equal(dImeSeen.connectivity.lastActivityAtMs, wallNow);
    assert.ok(dImeSeen.connectivity.lastActivityAtMs > dImeSeen.createdAtMs);

    // 5. Connect real direct WS worker -> liveConnectionState becomes direct_ws_connected & lastActivityAtMs advances!
    let resolveTaskStarted!: () => void;
    const taskStarted = new Promise<void>((resolve) => {
      resolveTaskStarted = resolve;
    });
    let releaseTask!: () => void;
    directWorker = new ExecutionNodeWorker({
      nodeId: directNode.nodeId,
      identity: directNode.keypair,
      primaryIdentity: directNode.primaryIdentity,
      transportMode: "direct_private",
      directWsUrl: `ws://127.0.0.1:${daemon.port}/ws/nodes`,
      heartbeatIntervalMs: 60_000,
      taskHandler: async () => {
        resolveTaskStarted();
        await new Promise<void>((done) => {
          releaseTask = done;
        });
        return { done: true };
      },
    });
    advanceClock(2_000);
    await directWorker.connect();

    const snapConnected = await getDevices();
    const dDirectConn = snapConnected.devices.find((d) => d.sourceId === directNode.nodeId) as PrivacyComputeNodeEntry;
    assert.equal(dDirectConn.connectivity.liveConnectionState, "direct_ws_connected");
    assert.equal(dDirectConn.connectivity.lastActivityAtMs, wallNow);
    assert.equal(snapConnected.summary.directConnectedComputeNodeCount, 1);

    // Dispatch live task -> activeLeaseCount = 1 while running, drops to 0 on completion
    const liveDisp = await apiReq(daemon.url, ownerToken, "POST", "/api/spaces/spc_ops/nodes/dispatch", {
      nodeId: directNode.nodeId,
      effectClass: "pure_read",
      payload: { job: "live-hold" },
      leaseTtlMs: 30_000,
    });
    assert.equal(liveDisp.status, 201);
    assert.equal(liveDisp.data.delivery, "direct_ws");
    await taskStarted;

    const snapRunning = await getDevices();
    const dDirectRun = snapRunning.devices.find((d) => d.sourceId === directNode.nodeId) as PrivacyComputeNodeEntry;
    assert.equal(dDirectRun.activeLeaseCount, 1);

    releaseTask();
    await waitFor(async () => {
      const s = await getDevices();
      const d = s.devices.find((x) => x.sourceId === directNode.nodeId) as PrivacyComputeNodeEntry;
      return d.activeLeaseCount === 0 ? true : null;
    });

    // Disconnect direct worker -> liveConnectionState returns to not_connected while auth remains active!
    await directWorker.close();
    directWorker = null;
    const snapDisconnected = await waitFor(async () => {
      const s = await getDevices();
      const d = s.devices.find((x) => x.sourceId === directNode.nodeId) as PrivacyComputeNodeEntry;
      return d.connectivity.liveConnectionState === "not_connected" ? s : null;
    });
    const dDirectDisc = snapDisconnected.devices.find((d) => d.sourceId === directNode.nodeId) as PrivacyComputeNodeEntry;
    assert.equal(dDirectDisc.authorizationStatus, "active");
    assert.equal(dDirectDisc.connectivity.liveConnectionState, "not_connected");

    // 6. Mandate flip fences an active lease via authorityEpoch -> activeLeaseCount drops to 0!
    const mandateRes = await apiReq(daemon.url, ownerToken, "POST", "/api/mandates", {
      spaceId: "spc_ops",
      title: "Ops Policy",
      statement: "Run read-only checks",
    });
    assert.equal(mandateRes.status, 201);
    const mandateId = String((mandateRes.data.mandate as { id: string }).id);
    const preFlipDisp = await apiReq(daemon.url, ownerToken, "POST", "/api/spaces/spc_ops/nodes/dispatch", {
      nodeId: directNode.nodeId,
      effectClass: "pure_read",
      payload: { job: "pre-flip" },
      leaseTtlMs: 30_000,
    });
    assert.equal(preFlipDisp.status, 201);
    assert.equal(
      ((await getDevices()).devices.find((d) => d.sourceId === directNode.nodeId) as PrivacyComputeNodeEntry)
        .activeLeaseCount,
      1,
    );
    assert.equal(
      (
        await apiReq(daemon.url, ownerToken, "POST", `/api/mandates/${mandateId}/flip`, {
          reason: "Changed scope",
          replacementStatement: "Updated policy",
        })
      ).status,
      200,
    );
    assert.equal(
      ((await getDevices()).devices.find((d) => d.sourceId === directNode.nodeId) as PrivacyComputeNodeEntry)
        .activeLeaseCount,
      0,
    );

    // 7. Connect standby_relay worker through blind relay -> liveConnectionState MUST remain unobservable!
    relayWorker = new ExecutionNodeWorker({
      nodeId: relayNode.nodeId,
      identity: relayNode.keypair,
      primaryIdentity: relayNode.primaryIdentity,
      transportMode: "standby_relay",
      relayWsUrl: relay.wsUrl,
      heartbeatIntervalMs: 60_000,
      taskHandler: async () => ({ ok: true }),
    });
    await relayWorker.connect();
    const relayQueuesBefore = JSON.stringify(relay.inspectOpaqueQueues());
    const snapRelay = await getDevices();
    const dRelayAfter = snapRelay.devices.find((d) => d.sourceId === relayNode.nodeId) as PrivacyComputeNodeEntry;
    assert.equal(dRelayAfter.authorizationStatus, "active");
    assert.equal(dRelayAfter.connectivity.liveConnectionState, "unobservable");
    assert.equal(JSON.stringify(relay.inspectOpaqueQueues()), relayQueuesBefore, "Read-only query must not touch relay");

    // 8. Advance clock past IME rolling renewal window (50s) -> IME transitions honestly to expired & empty visibleScope!
    advanceClock(60_000);
    const snapExpiredIme = await getDevices();
    const dImeExp = snapExpiredIme.devices.find((d) => d.sourceId === ime.deviceId) as PrivacyImeDeviceEntry;
    assert.equal(dImeExp.authorizationStatus, "expired");
    assert.equal(dImeExp.revokedAtMs, null);
    assert.deepEqual(dImeExp.visibleScope, { spaces: [], scopes: [], globalAssistMemory: false });
  } finally {
    await directWorker?.close();
    await relayWorker?.close();
    await daemon.close();
    await relay.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("PRIVACY-DEVICES-4: Zero keys, tokens, host paths, work inputs, artifacts, secrets, or forgotten/hold-shred space details leak", async () => {
  const workRoot = makeTempDir("silan-priv-dev-leak-");
  const dataDir = path.join(workRoot, "daemon-data");
  const mountedHostDir = path.join(workRoot, "canary-host-mount-dir-9911");
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(mountedHostDir, { recursive: true });

  const ownerToken = "silan-owner-token-leak-check-0123456";
  const relay = await createStandbyRelayServer({ host: "127.0.0.1", port: 0 });
  const daemon = await createDaemon({
    dataDir,
    port: 0,
    authenticator: (req) =>
      req.authorization === `Bearer ${ownerToken}` ? { ok: true, principal: "owner", isHuman: true } : { ok: false },
  });

  let directWorker: ExecutionNodeWorker | null = null;

  try {
    // Store a real Vault secret
    const vaultSecretValue = "sk-live-PRIVACY_DEVICES_VAULT_CANARY_887766";
    daemon.vault.storeSecret({
      name: "canary_provider_key",
      spaceId: null,
      kind: "api_key",
      value: vaultSecretValue,
    });
    daemon.redactor.register("canary_provider_key", vaultSecretValue);

    // Create live (with host mount path), archived, forgotten (full shred), and hold-gated (ShredPending) spaces
    const spLive = await apiReq(daemon.url, ownerToken, "POST", "/api/spaces", {
      id: "spc_live_clean",
      name: "Live Clean Space",
      mountedFolders: [mountedHostDir],
    });
    assert.equal(spLive.status, 201);

    const spArchived = await apiReq(daemon.url, ownerToken, "POST", "/api/spaces", {
      id: "spc_archived_ok",
      name: "Archived Recoverable Space",
    });
    assert.equal(spArchived.status, 201);

    const forgottenSpaceId = "spc_forgotten_canary_42";
    const forgottenSpaceName = "Top Secret Forgotten Project 42";
    const spForgotten = await apiReq(daemon.url, ownerToken, "POST", "/api/spaces", {
      id: forgottenSpaceId,
      name: forgottenSpaceName,
    });
    assert.equal(spForgotten.status, 201);
    const forgottenCmp = String((spForgotten.data.space as { compartmentId: string }).compartmentId);

    const holdSpaceId = "spc_hold_pending_canary_99";
    const holdSpaceName = "Legal Hold Pending Shred 99";
    const spHold = await apiReq(daemon.url, ownerToken, "POST", "/api/spaces", {
      id: holdSpaceId,
      name: holdSpaceName,
    });
    assert.equal(spHold.status, 201);
    const holdCmp = String((spHold.data.space as { compartmentId: string }).compartmentId);

    // Place a legal hold on a Ring-0 record in holdCmp so shredding it enters ShredPending
    daemon.kekManager.ensureCompartmentKek(daemon.kernel, holdCmp);
    const heldRecordId = "rec_legal_hold_canary_99";
    daemon.kernel.appendRecord({
      id: heldRecordId,
      compartment: holdCmp,
      worldScope: "real",
      modality: "Is",
      provenance: "stated",
      portId: "human-port",
      plaintext: "Legal hold protected record",
    });
    const holdRes = await apiReq(daemon.url, ownerToken, "POST", "/api/holds", {
      holdId: "hold_canary_99",
      recordId: heldRecordId,
      holder: "human-port",
    });
    assert.equal(holdRes.status, 201, `POST /api/holds failed: ${holdRes.rawText}`);

    const allFourSpaces = ["spc_live_clean", "spc_archived_ok", forgottenSpaceId, holdSpaceId];

    // Pair IME device allowed all 4 spaces & ingest work input
    const ime = await pairImeDevice({
      baseUrl: daemon.url,
      adminToken: ownerToken,
      deviceLabel: "Canary Phone",
      allowedSpaceIds: allFourSpaces,
      scopes: ["ime:assist", "ime:memory:write"],
    });
    const imeWorkInputCanary = "IME_WORK_INPUT_CANARY_TEXT_98765";
    const imeAppPackageCanary = "com.canary.privatewriter";
    const evRes = await ime.callWithDpop("POST", "/api/ime/events", {
      clientEventId: "evt_canary_1",
      type: "typing_capture",
      text: imeWorkInputCanary,
      appPackage: imeAppPackageCanary,
      capturedAtMs: Date.now(),
      spaceId: "spc_live_clean",
      isSensitiveField: false,
    });
    assert.equal(evRes.status, 201);

    // Pair compute node allowed all 4 spaces (with relayUrl + localAllowlist), run a task with input & artifact output
    const node = await pairComputeNode({
      baseUrl: daemon.url,
      adminToken: ownerToken,
      nodeId: "node_canary_exec",
      name: "Canary Compute Box",
      allowedSpaceIds: allFourSpaces,
      transportMode: "direct_private",
      relayUrl: relay.url,
      localAllowlist: [relay.url],
    });

    const nodeInputCanary = "NODE_TASK_WORK_INPUT_CANARY_54321";
    const nodeArtifactCanary = "NODE_ARTIFACT_OUTPUT_CANARY_112233";
    directWorker = new ExecutionNodeWorker({
      nodeId: node.nodeId,
      identity: node.keypair,
      primaryIdentity: node.primaryIdentity,
      transportMode: "direct_private",
      directWsUrl: `ws://127.0.0.1:${daemon.port}/ws/nodes`,
      heartbeatIntervalMs: 60_000,
      taskHandler: async () => ({ artifactBody: nodeArtifactCanary }),
    });
    await directWorker.connect();

    const dispRes = await apiReq(daemon.url, ownerToken, "POST", "/api/spaces/spc_live_clean/nodes/dispatch", {
      nodeId: node.nodeId,
      effectClass: "pure_read",
      payload: { prompt: nodeInputCanary },
    });
    assert.equal(dispRes.status, 201);
    const leaseId = String((dispRes.data.lease as { leaseId: string }).leaseId);
    await waitFor(async () => {
      const r = await apiReq(daemon.url, ownerToken, "GET", "/api/spaces/spc_live_clean/nodes/leases");
      const list = r.data.leases as Array<{ leaseId: string; status: string }>;
      return list.find((l) => l.leaseId === leaseId && l.status === "completed") ?? null;
    });
    await directWorker.close();
    directWorker = null;

    // Dispatch a still-active lease in holdSpaceId before putting holdSpaceId into ShredPending!
    const holdDisp = await apiReq(daemon.url, ownerToken, "POST", `/api/spaces/${holdSpaceId}/nodes/dispatch`, {
      nodeId: node.nodeId,
      effectClass: "pure_read",
      payload: { check: "hold-space-lease" },
    });
    assert.equal(holdDisp.status, 201);

    // Archive spc_archived_ok, fully shred spc_forgotten_canary_42, and trigger ShredPending on spc_hold_pending_canary_99
    assert.equal(
      (await apiReq(daemon.url, ownerToken, "POST", "/api/spaces/spc_archived_ok/archive")).status,
      200,
    );
    const shredForgotten = await apiReq(daemon.url, ownerToken, "POST", `/api/compartments/${forgottenCmp}/shred`);
    assert.equal(shredForgotten.status, 200);
    assert.equal(shredForgotten.data.status, "Shredded");

    const shredHold = await apiReq(daemon.url, ownerToken, "POST", `/api/compartments/${holdCmp}/shred`);
    assert.equal(shredHold.status, 200);
    assert.equal(shredHold.data.status, "ShredPending");

    // Verify pure read-only: daemon event cursor must not advance on GET /api/privacy/devices
    const cursorBefore = daemon.store.getLatestCursor();
    const res = await apiReq(daemon.url, ownerToken, "GET", "/api/privacy/devices");
    assert.equal(res.status, 200);
    const cursorAfter = daemon.store.getLatestCursor();
    assert.equal(cursorAfter, cursorBefore, "GET /api/privacy/devices must be strictly read-only with zero emitted events");
    assert.equal(daemon.store.getEventsAfter(cursorBefore).events.length, 0);

    const parsed = PrivacyDevicesResponseSchema.parse(res.data);

    // Neither IME session nor Compute Node may expose forgotten or ShredPending spaces, nor count ShredPending leases
    const imeEntry = parsed.devices.find((d) => d.role === "ime_session" && d.sourceId === ime.deviceId) as PrivacyImeDeviceEntry;
    const nodeEntry = parsed.devices.find((d) => d.role === "compute_node" && d.sourceId === node.nodeId) as PrivacyComputeNodeEntry;
    assert.deepEqual(imeEntry.visibleScope.spaces, [
      { spaceId: "spc_live_clean", spaceName: "Live Clean Space", lifecycleState: "active" },
      { spaceId: "spc_archived_ok", spaceName: "Archived Recoverable Space", lifecycleState: "archived" },
    ]);
    assert.deepEqual(nodeEntry.visibleScope.spaces, [
      { spaceId: "spc_live_clean", spaceName: "Live Clean Space", lifecycleState: "active" },
      { spaceId: "spc_archived_ok", spaceName: "Archived Recoverable Space", lifecycleState: "archived" },
    ]);
    assert.equal(nodeEntry.activeLeaseCount, 0, "Leases in ShredPending spaces must not be counted as active");

    // Strict raw wire payload leak sweep: ZERO keys, tokens, paths, work inputs, artifacts, secrets, or forgotten spaces!
    const forbiddenSubstrings = [
      vaultSecretValue,
      ime.accessToken,
      ime.refreshToken,
      ime.oneTimeToken,
      ime.jkt,
      ime.compartmentId,
      node.pairToken,
      node.keypair.ed25519PubB64,
      node.keypair.x25519PubB64,
      node.keypair.pubId,
      node.primaryIdentity.pubId,
      node.primaryIdentity.ed25519PubB64,
      relay.url,
      mountedHostDir,
      "canary-host-mount-dir-9911",
      dataDir,
      ".enc.json",
      imeWorkInputCanary,
      imeAppPackageCanary,
      nodeInputCanary,
      nodeArtifactCanary,
      forgottenSpaceId,
      forgottenSpaceName,
      holdSpaceId,
      holdSpaceName,
      forgottenCmp,
      holdCmp,
    ];
    for (const secret of forbiddenSubstrings) {
      assert.equal(
        res.rawText.includes(secret),
        false,
        `GET /api/privacy/devices leaked forbidden string: ${secret}`,
      );
    }
  } finally {
    await directWorker?.close();
    await daemon.close();
    await relay.close();
    fs.rmSync(workRoot, { recursive: true, force: true });
  }
});
