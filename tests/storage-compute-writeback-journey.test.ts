import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import zlib from "node:zlib";
import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { DaemonApiError, DaemonClient } from "../apps/cli/src/client.ts";
import { createDaemon } from "../apps/daemon/src/index.ts";
import { loadNodeProposalRecord } from "../apps/daemon/src/s2/node-tools-plugin.ts";
import { waitFor } from "./helpers/wait-for.ts";
import { deleteS2ResumeSnapshot, loadS2ResumeSnapshot, saveS2ResumeSnapshot } from "../apps/daemon/src/s2/trajectory-store.ts";
import {
  ExecutionNodeSchema,
  NodeTaskLeaseSchema,
  S2ResumeResponseSchema,
  type ExecutionNode,
  type NodeTaskLease,
} from "../packages/contracts/src/index.ts";
import {
  createStandbyRelayServer,
  generateNodeIdentityKeypair,
  readVersionedWritebackPreimage,
  sealE2eeEnvelope,
  writeXlsxWorkbook,
  type NodeIdentityKeypair,
  type NodePublicIdentity,
} from "../packages/ports/src/index.ts";

const PORTS_INDEX_URL = pathToFileURL(path.resolve("packages/ports/src/index.ts")).href;
const sha256Hex = (data: string | Uint8Array): string => crypto.createHash("sha256").update(data).digest("hex");

interface SpawnedWorkerHandle {
  readonly nodeId: string;
  readonly pid: number;
  readonly proc: ChildProcess;
  readonly stateDir: string;
  stopGraceful(): Promise<void>;
  killNow(): Promise<void>;
}

interface PairedNodeResult {
  node: ExecutionNode;
  nodeId: string;
  identity: NodeIdentityKeypair;
  primaryIdentity: NodePublicIdentity;
}

interface LeaseRecordWithExtras extends NodeTaskLease {
  result?: {
    ok: boolean;
    output: Record<string, unknown> | null;
    error: string | null;
    verification?: { status: string; code?: string; driftReasons?: string[]; storageNodeId?: string };
  };
  adoption?: {
    status: "adopted" | "outcome_unknown";
    leaseId: string;
    storageKind: "space_mount" | "storage_node";
    storageNodeId?: string;
    writeBackMode: "replace_source" | "create_derived_artifact";
    targetRelativePath: string;
    preHash: string | null;
    postHash: string;
    kernelEffectId: string;
    writeLeaseId?: string;
  };
}

async function expectApiError(fn: () => Promise<unknown>, status: number, pattern: RegExp): Promise<void> {
  await assert.rejects(
    fn,
    (err: unknown) => err instanceof DaemonApiError && err.status === status && pattern.test(`${err.bodyError} ${err.message}`),
  );
}

/**
 * Spawns a genuinely separate OS Node.js child process with isolated `cwd`, isolated `HOME`,
 * persisted `monotone.json`, and strictly configured `allowedRoots` (`[]` for mountless compute).
 */
async function spawnIsolatedWorkerProcess(cfg: {
  nodeId: string;
  stateDir: string;
  identity: NodeIdentityKeypair;
  primaryIdentity: NodePublicIdentity;
  transportMode: "direct_private" | "standby_relay";
  directWsUrl?: string;
  relayWsUrl?: string;
  allowedRoots: string[];
}): Promise<SpawnedWorkerHandle> {
  fs.mkdirSync(cfg.stateDir, { recursive: true, mode: 0o700 });
  const cfgPath = path.join(cfg.stateDir, "worker-config.json");
  const bootPath = path.join(cfg.stateDir, "worker-boot.mjs");
  fs.writeFileSync(
    cfgPath,
    JSON.stringify({
      portsUrl: PORTS_INDEX_URL,
      nodeId: cfg.nodeId,
      identity: cfg.identity,
      primaryIdentity: cfg.primaryIdentity,
      transportMode: cfg.transportMode,
      directWsUrl: cfg.directWsUrl,
      relayWsUrl: cfg.relayWsUrl,
      allowedRoots: cfg.allowedRoots,
      stateFilePath: path.join(cfg.stateDir, "monotone.json"),
    }),
    { mode: 0o600 },
  );
  fs.writeFileSync(
    bootPath,
    [
      `import fs from "node:fs";`,
      `const cfg = JSON.parse(fs.readFileSync(${JSON.stringify(cfgPath)}, "utf8"));`,
      `const { ExecutionNodeWorker } = await import(cfg.portsUrl);`,
      `const worker = new ExecutionNodeWorker({`,
      `  nodeId: cfg.nodeId,`,
      `  identity: cfg.identity,`,
      `  primaryIdentity: cfg.primaryIdentity,`,
      `  transportMode: cfg.transportMode,`,
      `  directWsUrl: cfg.directWsUrl,`,
      `  relayWsUrl: cfg.relayWsUrl,`,
      `  allowedRoots: cfg.allowedRoots,`,
      `  stateFilePath: cfg.stateFilePath,`,
      `  heartbeatIntervalMs: 60_000,`,
      `});`,
      `await worker.connect();`,
      `process.stdout.write(JSON.stringify({ ready: true, pid: process.pid, nodeId: cfg.nodeId }) + "\\n");`,
      `let closing = false;`,
      `const shutdown = async () => {`,
      `  if (closing) return; closing = true;`,
      `  try { await worker.close(); } finally { process.exit(0); }`,
      `};`,
      `process.on("SIGTERM", shutdown);`,
      `process.on("SIGINT", shutdown);`,
      `setInterval(() => {}, 60_000);`,
    ].join("\n"),
    { mode: 0o600 },
  );

  const proc = spawn(process.execPath, [bootPath], {
    cwd: cfg.stateDir,
    env: { PATH: process.env.PATH ?? "", HOME: cfg.stateDir, NODE_NO_WARNINGS: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let stdoutBuf = "";
  let stderrBuf = "";
  const pid = await new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Worker '${cfg.nodeId}' failed to start within 10s. stderr=${stderrBuf}`));
    }, 10_000);
    proc.stderr?.on("data", (chunk: Buffer) => { stderrBuf += chunk.toString("utf8"); });
    proc.stdout?.on("data", (chunk: Buffer) => {
      stdoutBuf += chunk.toString("utf8");
      for (const line of stdoutBuf.split("\n")) {
        const trimmed = line.trim();
        if (!trimmed.startsWith("{")) continue;
        try {
          const msg = JSON.parse(trimmed) as { ready?: boolean; pid?: number };
          if (msg.ready && typeof msg.pid === "number") {
            clearTimeout(timer);
            resolve(msg.pid);
            return;
          }
        } catch { /* wait for full line */ }
      }
    });
    proc.once("exit", (code, sig) => {
      clearTimeout(timer);
      reject(new Error(`Worker '${cfg.nodeId}' exited prematurely (code=${code}, sig=${sig}). stderr=${stderrBuf}`));
    });
  });

  const waitExit = (signal: NodeJS.Signals) =>
    new Promise<void>((resolve) => {
      if (proc.exitCode !== null || proc.signalCode !== null) return resolve();
      const hardTimer = setTimeout(() => { try { proc.kill("SIGKILL"); } catch { /* ignore */ } }, 2_000);
      hardTimer.unref?.();
      proc.once("exit", () => { clearTimeout(hardTimer); resolve(); });
      try { proc.kill(signal); } catch { clearTimeout(hardTimer); resolve(); }
    });

  return {
    nodeId: cfg.nodeId,
    pid,
    proc,
    stateDir: cfg.stateDir,
    stopGraceful: () => waitExit("SIGTERM"),
    killNow: () => waitExit("SIGKILL"),
  };
}

async function pairNode(
  owner: DaemonClient,
  opts: {
    spaceId: string;
    nodeId: string;
    name?: string;
    transportMode?: "direct_private" | "standby_relay";
    relayUrl?: string;
    maxEffectClass?: "pure_read" | "reversible";
    identity?: NodeIdentityKeypair;
  },
): Promise<PairedNodeResult> {
  const identity = opts.identity ?? generateNodeIdentityKeypair();
  const mode = opts.transportMode ?? "direct_private";
  const tok = await owner.requestJson<{ pairToken: string; primaryIdentity: NodePublicIdentity }>(
    "POST",
    "/api/nodes/pair-token",
    {
      allowedSpaceIds: [opts.spaceId],
      capCeiling: { maxEffectClass: opts.maxEffectClass ?? "reversible", maxRuntimeMs: 60_000 },
      ...(mode === "standby_relay" && opts.relayUrl ? { localAllowlist: [new URL(opts.relayUrl).origin] } : {}),
    },
  );
  const paired = await owner.requestJson<{ node: ExecutionNode; primaryIdentity: NodePublicIdentity }>(
    "POST",
    "/api/nodes/pair",
    {
      pairToken: tok.pairToken,
      nodeId: opts.nodeId,
      name: opts.name ?? opts.nodeId,
      ed25519PubB64: identity.ed25519PubB64,
      x25519PubB64: identity.x25519PubB64,
      transportMode: mode,
      ...(mode === "standby_relay" && opts.relayUrl ? { relayUrl: opts.relayUrl } : {}),
    },
  );
  ExecutionNodeSchema.parse(paired.node);
  return { node: paired.node, nodeId: paired.node.id, identity, primaryIdentity: paired.primaryIdentity };
}

async function waitForLeaseTerminal(
  owner: DaemonClient,
  spaceId: string,
  leaseId: string,
  timeoutMs = 8_000,
): Promise<LeaseRecordWithExtras> {
  return await waitFor(
    async () => {
      const { leases } = await owner.requestJson<{ leases: LeaseRecordWithExtras[] }>(
        "GET",
        `/api/spaces/${spaceId}/nodes/leases?includeResults=true`,
      );
      const found = leases.find((l) => l.leaseId === leaseId);
      if (
        found &&
        (found.status === "completed" ||
          found.status === "failed" ||
          found.status === "fenced_revoked" ||
          found.status === "expired")
      ) {
        const { result: _r, adoption: _a, ...baseLease } = found;
        NodeTaskLeaseSchema.parse(baseLease);
        return found;
      }
      return null;
    },
    { timeoutMs, intervalMs: 25, message: `Timed out waiting for terminal lease '${leaseId}'` },
  );
}

function assertNoWorkspaceLeakInStateDir(stateDir: string, forbiddenNeedles: readonly string[]): void {
  if (!fs.existsSync(stateDir)) return;
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && !entry.name.endsWith(".mjs") && !entry.name.endsWith("worker-config.json")) {
        const text = fs.readFileSync(full, "utf8");
        for (const needle of forbiddenNeedles) {
          assert.equal(text.includes(needle), false, `Forbidden workspace content '${needle}' found in ${full}`);
        }
      }
    }
  };
  walk(stateDir);
}

/** Transparent loopback TCP wire-tap for verifying zero plaintext bytes across Blind Standby Relay. */
async function startLoopbackTcpTap(targetPort: number): Promise<{
  port: number;
  getCapturedUtf8: () => string;
  getByteCount: () => number;
  close: () => Promise<void>;
}> {
  const chunks: Buffer[] = [];
  const sockets = new Set<net.Socket>();
  const server = net.createServer((clientSock) => {
    sockets.add(clientSock);
    const upstream = net.connect({ host: "127.0.0.1", port: targetPort });
    sockets.add(upstream);
    clientSock.on("data", (buf) => { chunks.push(Buffer.from(buf)); upstream.write(buf); });
    upstream.on("data", (buf) => { chunks.push(Buffer.from(buf)); clientSock.write(buf); });
    const cleanup = () => {
      sockets.delete(clientSock);
      sockets.delete(upstream);
      clientSock.destroy();
      upstream.destroy();
    };
    clientSock.on("error", cleanup);
    upstream.on("error", cleanup);
    clientSock.on("close", cleanup);
    upstream.on("close", cleanup);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as net.AddressInfo;
  return {
    port: addr.port,
    getCapturedUtf8: () => Buffer.concat(chunks).toString("utf8"),
    getByteCount: () => chunks.reduce((acc, b) => acc + b.byteLength, 0),
    close: async () => {
      for (const s of sockets) s.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

// ============================================================================
// TEST 1: Local Space Mount + Mountless Compute OS Process -> Governed Ring-0
// Write-Back, Authority/Revocation/Epoch/TTL Gates, Restart Idempotency & Undo
// ============================================================================
test("P1 Write-Back Journey 1: Local mount governed adoption, SovereignGate, drift/epoch/revocation/TTL gates, restart idempotency & conflict-safe undo", async (t) => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "silan-wb-local-"));
  const daemonDataDir = path.join(tmpRoot, "primary-data");
  const mountDir = path.join(tmpRoot, "space-mount");
  const computeStateDir = path.join(tmpRoot, "compute-b-state");
  const compute2StateDir = path.join(tmpRoot, "compute-b2-state");
  fs.mkdirSync(mountDir, { recursive: true });

  const briefPath = path.join(mountDir, "editorial-brief.md");
  const V1 = "# Editorial Brief\nStatus: DRAFT_V1\nReviewer: Lin\n";
  const V2 = "# Editorial Brief\nStatus: REVIEWED_V2\nReviewer: Lin\n";
  fs.writeFileSync(briefPath, V1, "utf8");

  const ownerToken = "silan-wb-owner-0123456789abcdef";
  const scopedHumanToken = "silan-wb-scoped-0123456789abcdef";
  const agentToken = "silan-wb-agent-0123456789abcdef";
  let clockOffsetMs = 0;
  const baseBootMs = Number(process.hrtime.bigint() / 1_000_000n);
  const testClock = {
    wallNowMs: () => Date.now() + clockOffsetMs,
    bootNowMs: () => Number(process.hrtime.bigint() / 1_000_000n) - baseBootMs + 10_000 + clockOffsetMs,
    monoNowMs: () => Number(process.hrtime.bigint() / 1_000_000n) - baseBootMs + 10_000 + clockOffsetMs,
    bootSessionId: () => "test-boot-session-wb",
  };

  const makeAuth = () => (req: { authorization?: string }) => {
    if (req.authorization === `Bearer ${ownerToken}`) return { ok: true, principal: "owner", isHuman: true };
    if (req.authorization === `Bearer ${scopedHumanToken}`) return { ok: true, principal: "scoped_human", isHuman: true, spaceId: "sp_wb_local" };
    if (req.authorization === `Bearer ${agentToken}`) return { ok: true, principal: "space_agent", isHuman: false, spaceId: "sp_wb_local" };
    return { ok: false };
  };

  let daemon = await createDaemon({
    dataDir: daemonDataDir,
    host: "127.0.0.1",
    port: 0,
    disableExternalHarnesses: true,
    watchS2Assets: false,
    clock: testClock,
    authenticator: makeAuth(),
  });
  const spawned: SpawnedWorkerHandle[] = [];
  t.after(async () => {
    for (const w of spawned) await w.stopGraceful().catch(() => {});
    await daemon.close().catch(() => {});
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  let owner = new DaemonClient({ baseUrl: daemon.url, token: ownerToken });
  let scopedHuman = new DaemonClient({ baseUrl: daemon.url, token: scopedHumanToken });
  let spaceAgent = new DaemonClient({ baseUrl: daemon.url, token: agentToken });

  const { space } = await owner.createSpace({ id: "sp_wb_local", name: "Editorial Space", mountedFolders: [mountDir] });

  const pairedB = await pairNode(owner, { spaceId: space.id, nodeId: "compute_local_b" });
  const workerB = await spawnIsolatedWorkerProcess({
    nodeId: pairedB.nodeId,
    stateDir: computeStateDir,
    identity: pairedB.identity,
    primaryIdentity: pairedB.primaryIdentity,
    transportMode: "direct_private",
    directWsUrl: `ws://127.0.0.1:${daemon.port}/ws/nodes`,
    allowedRoots: [],
  });
  spawned.push(workerB);
  assert.notEqual(workerB.pid, process.pid, "Compute worker must run in a distinct isolated OS process");

  // 1. Direct external dispatch of Primary-internal storage operations is hard-blocked (403 ReservedInternalTaskKind)
  for (const body of [
    { nodeId: pairedB.nodeId, taskKind: "fetch_versioned_source", effectClass: "pure_read", payload: { path: "editorial-brief.md" } },
    { nodeId: pairedB.nodeId, taskKind: "apply_versioned_writeback", effectClass: "reversible", payload: { targetRelativePath: "editorial-brief.md" } },
    { nodeId: pairedB.nodeId, taskKind: "artifact", effectClass: "reversible", payload: { operation: "apply_versioned_writeback" } },
  ]) {
    await expectApiError(
      () => owner.requestJson("POST", `/api/spaces/${space.id}/nodes/dispatch`, body),
      403,
      /ReservedInternalTaskKind/,
    );
  }

  // 2. Read-only staged transform (no writeBack) cannot be escalated to write-back via /adopt
  const v1Sha = sha256Hex(Buffer.from(V1, "utf8"));
  const roDispatch = await owner.requestJson<{ lease: NodeTaskLease }>("POST", `/api/spaces/${space.id}/nodes/dispatch`, {
    nodeId: pairedB.nodeId,
    taskKind: "transform_text_artifact",
    effectClass: "pure_read",
    payload: {
      spaceInput: { mode: "staged_version", path: "editorial-brief.md", expectedSha256: v1Sha },
      edits: [{ find: "DRAFT_V1", replace: "REVIEWED_V2" }],
    },
  });
  const roDone = await waitForLeaseTerminal(owner, space.id, roDispatch.lease.leaseId);
  assert.equal(roDone.status, "completed");
  await expectApiError(
    () => owner.requestJson("POST", `/api/spaces/${space.id}/nodes/leases/${roDispatch.lease.leaseId}/adopt`, {}),
    403,
    /WriteBackNotAuthorized/,
  );
  assert.equal(fs.readFileSync(briefPath, "utf8"), V1);

  // 3. Authorized transform with writeBack: replace_source + SovereignGate on /adopt
  const wbDispatch = await owner.requestJson<{ lease: NodeTaskLease; stagedInput: { writeBack?: { mode: string } } }>(
    "POST",
    `/api/spaces/${space.id}/nodes/dispatch`,
    {
      nodeId: pairedB.nodeId,
      taskKind: "transform_text_artifact",
      effectClass: "pure_read",
      payload: {
        spaceInput: {
          mode: "staged_version",
          path: "editorial-brief.md",
          expectedSha256: v1Sha,
          writeBack: { mode: "replace_source" },
        },
        edits: [{ find: "DRAFT_V1", replace: "REVIEWED_V2" }],
      },
    },
  );
  assert.equal(wbDispatch.stagedInput.writeBack?.mode, "replace_source");
  const wbDone = await waitForLeaseTerminal(owner, space.id, wbDispatch.lease.leaseId);
  assert.equal(wbDone.status, "completed");
  assert.equal(wbDone.result?.verification?.status, "verified_current");
  assert.equal(fs.readFileSync(briefPath, "utf8"), V1, "Compute completion must not mutate original before explicit adoption");

  // Restricted principals (agent & space-scoped human) denied on /adopt
  for (const restricted of [spaceAgent, scopedHuman]) {
    await expectApiError(
      () => restricted.requestJson("POST", `/api/spaces/${space.id}/nodes/leases/${wbDispatch.lease.leaseId}/adopt`, {}),
      403,
      /SovereignGateDenied/,
    );
  }
  assert.equal(fs.readFileSync(briefPath, "utf8"), V1);

  // Unrestricted human owner adopts -> Ring-0 2PC PlainFolderPort write succeeds
  const v2Sha = sha256Hex(Buffer.from(V2, "utf8"));
  const adopted = await owner.requestJson<{
    ok: true;
    adoption: { status: string; storageKind: string; kernelEffectId: string; postHash: string };
    effect: { effectId: string; state: string; undoable: boolean; preHash: string; postHash: string };
  }>("POST", `/api/spaces/${space.id}/nodes/leases/${wbDispatch.lease.leaseId}/adopt`, {
    expectedSourceSha256: v1Sha,
    expectedProposedSha256: v2Sha,
  });
  assert.equal(adopted.ok, true);
  assert.equal(adopted.adoption.status, "adopted");
  assert.equal(adopted.adoption.storageKind, "space_mount");
  assert.equal(adopted.effect.state, "Confirmed");
  assert.equal(adopted.effect.undoable, true);
  assert.equal(adopted.effect.preHash, v1Sha);
  assert.equal(adopted.effect.postHash, v2Sha);
  assert.equal(fs.readFileSync(briefPath, "utf8"), V2);

  // Immediate duplicate adopt blocked (409 LeaseAlreadyAdopted)
  await expectApiError(
    () => owner.requestJson("POST", `/api/spaces/${space.id}/nodes/leases/${wbDispatch.lease.leaseId}/adopt`, {}),
    409,
    /LeaseAlreadyAdopted/,
  );

  // Restart Primary daemon -> adoption receipt survives restart AND duplicate adopt stays blocked!
  await workerB.stopGraceful();
  await daemon.close();
  daemon = await createDaemon({
    dataDir: daemonDataDir,
    host: "127.0.0.1",
    port: 0,
    disableExternalHarnesses: true,
    watchS2Assets: false,
    clock: testClock,
    authenticator: makeAuth(),
  });
  owner = new DaemonClient({ baseUrl: daemon.url, token: ownerToken });
  scopedHuman = new DaemonClient({ baseUrl: daemon.url, token: scopedHumanToken });
  spaceAgent = new DaemonClient({ baseUrl: daemon.url, token: agentToken });

  await expectApiError(
    () => owner.requestJson("POST", `/api/spaces/${space.id}/nodes/leases/${wbDispatch.lease.leaseId}/adopt`, {}),
    409,
    /LeaseAlreadyAdopted/,
  );
  const { leases: afterRestartLeases } = await owner.requestJson<{ leases: LeaseRecordWithExtras[] }>(
    "GET",
    `/api/spaces/${space.id}/nodes/leases?includeResults=true`,
  );
  const persisted = afterRestartLeases.find((l) => l.leaseId === wbDispatch.lease.leaseId);
  assert.equal(persisted?.adoption?.status, "adopted");
  assert.equal(persisted?.adoption?.kernelEffectId, adopted.effect.effectId);

  // Conflict-safe Undo after human manual edit preserves manual edit!
  const V3_MANUAL = "# Editorial Brief\nStatus: HUMAN_OVERRIDE_V3\nReviewer: Lin\n";
  fs.writeFileSync(briefPath, V3_MANUAL, "utf8");
  const undoRes = await owner.requestJson<{ status: string; conflictPath?: string }>(
    "POST",
    `/api/spaces/${space.id}/files/undo`,
    { effectId: adopted.effect.effectId, confirm: true },
  );
  assert.equal(fs.readFileSync(briefPath, "utf8"), V3_MANUAL, "Conflict-safe undo must preserve user manual edit");
  assert.equal(undoRes.status, "ConflictPreservedUserEdit");
  assert.ok(undoRes.conflictPath && fs.existsSync(undoRes.conflictPath), "Expected conflict-safe undo draft file on disk");

  // Reconnect workerB to restarted daemon for drift/revocation/epoch/TTL tests
  const workerBReconn = await spawnIsolatedWorkerProcess({
    nodeId: pairedB.nodeId,
    stateDir: computeStateDir,
    identity: pairedB.identity,
    primaryIdentity: pairedB.primaryIdentity,
    transportMode: "direct_private",
    directWsUrl: `ws://127.0.0.1:${daemon.port}/ws/nodes`,
    allowedRoots: [],
  });
  spawned.push(workerBReconn);

  // 4a. User manual edit BEFORE adoption -> 409 StaleSourceVersion, manual edit preserved
  const v3Sha = sha256Hex(Buffer.from(V3_MANUAL, "utf8"));
  const driftDisp = await owner.requestJson<{ lease: NodeTaskLease }>("POST", `/api/spaces/${space.id}/nodes/dispatch`, {
    nodeId: pairedB.nodeId,
    taskKind: "transform_text_artifact",
    effectClass: "pure_read",
    payload: {
      spaceInput: { mode: "staged_version", path: "editorial-brief.md", expectedSha256: v3Sha, writeBack: { mode: "replace_source" } },
      edits: [{ find: "HUMAN_OVERRIDE_V3", replace: "STALE_PROPOSAL" }],
    },
  });
  await waitForLeaseTerminal(owner, space.id, driftDisp.lease.leaseId);
  const V4_MANUAL = "# Editorial Brief\nStatus: HUMAN_LATER_V4\nReviewer: Lin\n";
  fs.writeFileSync(briefPath, V4_MANUAL, "utf8");
  await expectApiError(
    () => owner.requestJson("POST", `/api/spaces/${space.id}/nodes/leases/${driftDisp.lease.leaseId}/adopt`, {}),
    409,
    /StaleSourceVersion/,
  );
  assert.equal(fs.readFileSync(briefPath, "utf8"), V4_MANUAL);

  // 4b. Compute node revoked BEFORE adoption -> 409 ComputeNodeRevokedOrUnauthorized
  const v4Sha = sha256Hex(Buffer.from(V4_MANUAL, "utf8"));
  const revDisp = await owner.requestJson<{ lease: NodeTaskLease }>("POST", `/api/spaces/${space.id}/nodes/dispatch`, {
    nodeId: pairedB.nodeId,
    taskKind: "transform_text_artifact",
    effectClass: "pure_read",
    payload: {
      spaceInput: { mode: "staged_version", path: "editorial-brief.md", expectedSha256: v4Sha, writeBack: { mode: "replace_source" } },
      edits: [{ find: "HUMAN_LATER_V4", replace: "AFTER_REVOKE_ATTEMPT" }],
    },
  });
  await waitForLeaseTerminal(owner, space.id, revDisp.lease.leaseId);
  await owner.requestJson("POST", `/api/nodes/${pairedB.nodeId}/revoke`, {});
  await expectApiError(
    () => owner.requestJson("POST", `/api/spaces/${space.id}/nodes/leases/${revDisp.lease.leaseId}/adopt`, {}),
    409,
    /ComputeNodeRevokedOrUnauthorized/,
  );
  assert.equal(fs.readFileSync(briefPath, "utf8"), V4_MANUAL);

  // Pair fresh mountless compute node B2 for epoch-flip & TTL-expiry gates
  const pairedB2 = await pairNode(owner, { spaceId: space.id, nodeId: "compute_local_b2" });
  const workerB2 = await spawnIsolatedWorkerProcess({
    nodeId: pairedB2.nodeId,
    stateDir: compute2StateDir,
    identity: pairedB2.identity,
    primaryIdentity: pairedB2.primaryIdentity,
    transportMode: "direct_private",
    directWsUrl: `ws://127.0.0.1:${daemon.port}/ws/nodes`,
    allowedRoots: [],
  });
  spawned.push(workerB2);

  // 4c. Authority epoch bump (Mandate flip) BEFORE adoption -> 409 StaleAuthorityEpoch
  const { mandate } = await owner.requestJson<{ mandate: { id: string } }>("POST", "/api/mandates", {
    spaceId: space.id,
    title: "Editorial Policy",
    statement: "Review before release",
  });
  const epochDisp = await owner.requestJson<{ lease: NodeTaskLease }>("POST", `/api/spaces/${space.id}/nodes/dispatch`, {
    nodeId: pairedB2.nodeId,
    taskKind: "transform_text_artifact",
    effectClass: "pure_read",
    payload: {
      spaceInput: { mode: "staged_version", path: "editorial-brief.md", expectedSha256: v4Sha, writeBack: { mode: "replace_source" } },
      edits: [{ find: "HUMAN_LATER_V4", replace: "OLD_EPOCH_PROPOSAL" }],
    },
  });
  await waitForLeaseTerminal(owner, space.id, epochDisp.lease.leaseId);
  await owner.requestJson("POST", `/api/mandates/${mandate.id}/flip`, {
    reason: "Bump authority epoch before adoption",
  });
  await expectApiError(
    () => owner.requestJson("POST", `/api/spaces/${space.id}/nodes/leases/${epochDisp.lease.leaseId}/adopt`, {}),
    409,
    /StaleAuthorityEpoch/,
  );
  assert.equal(fs.readFileSync(briefPath, "utf8"), V4_MANUAL);

  // 4d. Lease TTL expiry BEFORE adoption -> 409 LeaseExpired
  const ttlDisp = await owner.requestJson<{ lease: NodeTaskLease }>("POST", `/api/spaces/${space.id}/nodes/dispatch`, {
    nodeId: pairedB2.nodeId,
    taskKind: "transform_text_artifact",
    effectClass: "pure_read",
    leaseTtlMs: 2_000,
    payload: {
      spaceInput: { mode: "staged_version", path: "editorial-brief.md", expectedSha256: v4Sha, writeBack: { mode: "replace_source" } },
      edits: [{ find: "HUMAN_LATER_V4", replace: "EXPIRED_LEASE_PROPOSAL" }],
    },
  });
  await waitForLeaseTerminal(owner, space.id, ttlDisp.lease.leaseId);
  clockOffsetMs += 10_000;
  await expectApiError(
    () => owner.requestJson("POST", `/api/spaces/${space.id}/nodes/leases/${ttlDisp.lease.leaseId}/adopt`, {}),
    409,
    /LeaseExpired/,
  );
  assert.equal(fs.readFileSync(briefPath, "utf8"), V4_MANUAL);

  assertNoWorkspaceLeakInStateDir(computeStateDir, ["DRAFT_V1", "REVIEWED_V2", "HUMAN_LATER_V4"]);
  assertNoWorkspaceLeakInStateDir(compute2StateDir, ["DRAFT_V1", "REVIEWED_V2", "HUMAN_LATER_V4"]);
});

// ============================================================================
// TEST 2: Real 3-Process Isolated Storage-Compute Separation over Direct WS
// Primary (0 mounts) + Spawned Storage Node A + Spawned Mountless Compute Node B
// ============================================================================
test("P1 Write-Back Journey 2: 3-process isolated Storage Node A + mountless Compute Node B over /ws/nodes with Ring-0 2PC write-back, offline/respawn, drift, firewall & revocation", async (t) => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "silan-wb-3proc-"));
  const primaryDataDir = path.join(tmpRoot, "primary-data");
  const storageDirA = path.join(tmpRoot, "storage-node-a-root");
  const storageStateA = path.join(tmpRoot, "storage-node-a-state");
  const storageRoState = path.join(tmpRoot, "storage-node-ro-state");
  const computeStateB = path.join(tmpRoot, "compute-node-b-state");
  fs.mkdirSync(path.join(storageDirA, "notes"), { recursive: true });

  const reportPath = path.join(storageDirA, "notes", "field-report.md");
  const V1 = "# Field Report\nStage: INITIAL_V1\nFindings: 3 observations\n";
  const V2 = "# Field Report\nStage: REFINED_V2\nFindings: 3 observations\n";
  fs.writeFileSync(reportPath, V1, "utf8");

  const ownerToken = "silan-3p-owner-0123456789abcdef";
  const daemon = await createDaemon({
    dataDir: primaryDataDir,
    host: "127.0.0.1",
    port: 0,
    disableExternalHarnesses: true,
    watchS2Assets: false,
    authenticator: (req) =>
      req.authorization === `Bearer ${ownerToken}` ? { ok: true, principal: "owner", isHuman: true } : { ok: false },
  });
  const spawned: SpawnedWorkerHandle[] = [];
  t.after(async () => {
    for (const w of spawned) await w.stopGraceful().catch(() => {});
    await daemon.close().catch(() => {});
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  const owner = new DaemonClient({ baseUrl: daemon.url, token: ownerToken });
  // Primary Space has ZERO local mounted folders — proving true storage-compute separation!
  const { space } = await owner.createSpace({ id: "sp_3proc_sep", name: "Separated Field Space", mountedFolders: [] });
  assert.deepEqual(space.mountedFolders, []);

  // Spawn Process 2: Independent Storage Node A (owns storageDirA)
  const pairedA = await pairNode(owner, { spaceId: space.id, nodeId: "storage_node_a", maxEffectClass: "reversible" });
  let workerA = await spawnIsolatedWorkerProcess({
    nodeId: pairedA.nodeId,
    stateDir: storageStateA,
    identity: pairedA.identity,
    primaryIdentity: pairedA.primaryIdentity,
    transportMode: "direct_private",
    directWsUrl: `ws://127.0.0.1:${daemon.port}/ws/nodes`,
    allowedRoots: [storageDirA],
  });
  spawned.push(workerA);

  // Spawn Process 3: Mountless Compute Node B (allowedRoots: [])
  const pairedB = await pairNode(owner, { spaceId: space.id, nodeId: "compute_node_b", maxEffectClass: "pure_read" });
  const workerB = await spawnIsolatedWorkerProcess({
    nodeId: pairedB.nodeId,
    stateDir: computeStateB,
    identity: pairedB.identity,
    primaryIdentity: pairedB.primaryIdentity,
    transportMode: "direct_private",
    directWsUrl: `ws://127.0.0.1:${daemon.port}/ws/nodes`,
    allowedRoots: [],
  });
  spawned.push(workerB);

  assert.notEqual(workerA.pid, process.pid, "Storage Node A must be an independent OS process");
  assert.notEqual(workerB.pid, process.pid, "Compute Node B must be an independent OS process");
  assert.notEqual(workerA.pid, workerB.pid, "Storage Node A and Compute Node B must have distinct OS PIDs");

  // 1. End-to-end 3-process versioned handoff + Ring-0 governed remote write-back (replace_source)
  const v1Sha = sha256Hex(Buffer.from(V1, "utf8"));
  const v2Sha = sha256Hex(Buffer.from(V2, "utf8"));
  const disp1 = await owner.requestJson<{
    lease: NodeTaskLease;
    stagedInput: { sourceOrigin: { kind: string; storageNodeId?: string }; writeBack?: { mode: string; mountRef: string } };
  }>("POST", `/api/spaces/${space.id}/nodes/dispatch`, {
    nodeId: pairedB.nodeId,
    taskKind: "transform_text_artifact",
    effectClass: "pure_read",
    payload: {
      spaceInput: {
        mode: "staged_version",
        sourceNodeId: pairedA.nodeId,
        path: "notes/field-report.md",
        expectedSha256: v1Sha,
        writeBack: { mode: "replace_source" },
      },
      edits: [{ find: "INITIAL_V1", replace: "REFINED_V2" }],
    },
  });
  assert.equal(disp1.stagedInput.sourceOrigin.kind, "storage_node");
  assert.equal(disp1.stagedInput.sourceOrigin.storageNodeId, pairedA.nodeId);
  assert.equal(disp1.stagedInput.writeBack?.mountRef, `node:${pairedA.nodeId}`);

  const done1 = await waitForLeaseTerminal(owner, space.id, disp1.lease.leaseId);
  assert.equal(done1.status, "completed");
  assert.equal(done1.result?.verification?.status, "verified_remote_source_pending_adopt");
  assert.equal(fs.readFileSync(reportPath, "utf8"), V1, "Storage Node A must remain v1 until Primary human adopts");

  // 1a. Failed async adoption (e.g. Storage Node A temporarily stopped) MUST release adoptionsInFlight cleanly so retry is not stuck
  await workerA.stopGraceful();
  await expectApiError(
    () =>
      owner.requestJson("POST", `/api/spaces/${space.id}/nodes/leases/${disp1.lease.leaseId}/adopt`, {
        expectedSourceSha256: v1Sha,
        expectedProposedSha256: v2Sha,
        storageTimeoutMs: 600,
      }),
    503,
    /StorageNodeOffline/,
  );
  assert.equal(fs.readFileSync(reportPath, "utf8"), V1, "Failed remote pre-flight must leave Storage Node A untouched");

  // Respawn Storage Node A on same identity & stateDir
  workerA = await spawnIsolatedWorkerProcess({
    nodeId: pairedA.nodeId,
    stateDir: storageStateA,
    identity: pairedA.identity,
    primaryIdentity: pairedA.primaryIdentity,
    transportMode: "direct_private",
    directWsUrl: `ws://127.0.0.1:${daemon.port}/ws/nodes`,
    allowedRoots: [storageDirA],
  });
  spawned.push(workerA);

  // 1b. Concurrent identical POST /adopt calls on remote storage lease:
  //     one succeeds (200 adopted), in-flight duplicate gets 409 AdoptionInProgress (NEVER ExternalEffectPrepareFailed),
  //     and strictly ONE actual write-back is dispatched!
  const egressBeforeAdopt = daemon.kernel.getEgressLog().filter((r) => r.sink_id === `node:${pairedA.nodeId}:${space.id}`).length;
  const adoptPayload = { expectedSourceSha256: v1Sha, expectedProposedSha256: v2Sha };
  type AdoptSuccessPayload = {
    ok: true;
    adoption: { status: string; storageKind: string; storageNodeId: string; kernelEffectId: string; writeLeaseId: string; postHash: string };
    effect: { effectId: string; state: string; sinkId: string; preHash: string; postHash: string };
  };
  const concurrentOutcomes = await Promise.allSettled([
    owner.requestJson<AdoptSuccessPayload>("POST", `/api/spaces/${space.id}/nodes/leases/${disp1.lease.leaseId}/adopt`, adoptPayload),
    owner.requestJson<AdoptSuccessPayload>("POST", `/api/spaces/${space.id}/nodes/leases/${disp1.lease.leaseId}/adopt`, adoptPayload),
  ]);
  const fulfilledAdopts = concurrentOutcomes.filter(
    (r): r is PromiseFulfilledResult<AdoptSuccessPayload> => r.status === "fulfilled",
  );
  const rejectedAdopts = concurrentOutcomes.filter((r): r is PromiseRejectedResult => r.status === "rejected");
  assert.equal(fulfilledAdopts.length, 1, "Strictly one concurrent POST /adopt must succeed");
  assert.equal(rejectedAdopts.length, 1, "In-flight duplicate POST /adopt must be rejected");
  const dupErr = rejectedAdopts[0]!.reason;
  assert.ok(
    dupErr instanceof DaemonApiError && dupErr.status === 409 && /AdoptionInProgress/.test(`${dupErr.bodyError} ${dupErr.message}`),
    `Expected 409 AdoptionInProgress on concurrent duplicate adopt, got ${String(dupErr)}`,
  );

  const adopt1 = fulfilledAdopts[0]!.value;
  assert.equal(adopt1.ok, true);
  assert.equal(adopt1.adoption.status, "adopted");
  assert.equal(adopt1.adoption.storageKind, "storage_node");
  assert.equal(adopt1.adoption.storageNodeId, pairedA.nodeId);
  assert.equal(adopt1.effect.state, "Confirmed");
  assert.equal(adopt1.effect.sinkId, `node:${pairedA.nodeId}:${space.id}`);
  assert.equal(adopt1.effect.preHash, v1Sha);
  assert.equal(adopt1.effect.postHash, v2Sha);
  assert.equal(fs.readFileSync(reportPath, "utf8"), V2, "Storage Node A disk file must atomically advance to v2");

  // Verify strictly ONE Ring-0 egress write-back and ONE apply_versioned_writeback storage lease occurred
  const egressAfterAdopt = daemon.kernel.getEgressLog().filter((r) => r.sink_id === `node:${pairedA.nodeId}:${space.id}`).length;
  assert.equal(egressAfterAdopt - egressBeforeAdopt, 1, "Concurrent duplicate adopt must trigger strictly 1 Ring-0 write-back");
  const writebackLeasesForDisp1 = (
    await owner.requestJson<{ leases: LeaseRecordWithExtras[] }>("GET", `/api/spaces/${space.id}/nodes/leases?includeResults=true`)
  ).leases.filter((l) => l.nodeId === pairedA.nodeId && l.result?.output?.taskKind === "apply_versioned_writeback");
  assert.equal(writebackLeasesForDisp1.length, 1, "Storage Node A must receive strictly 1 apply_versioned_writeback lease");

  // Verify Ring-0 effects + egress_log recorded the remote write-back
  const kernelEff = daemon.kernel.getEffect(adopt1.effect.effectId);
  assert.equal(kernelEff?.state, "Confirmed");
  assert.equal(kernelEff?.sink_id, `node:${pairedA.nodeId}:${space.id}`);
  assert.ok(
    daemon.kernel.getEgressLog().some((row) => row.effect_id === adopt1.effect.effectId && row.sink_id === `node:${pairedA.nodeId}:${space.id}`),
    "Ring-0 egress_log must record governed remote storage write-back",
  );

  // Post-completion duplicate adopt blocked (409 LeaseAlreadyAdopted)
  await expectApiError(
    () => owner.requestJson("POST", `/api/spaces/${space.id}/nodes/leases/${disp1.lease.leaseId}/adopt`, {}),
    409,
    /LeaseAlreadyAdopted/,
  );

  // 2. Preserve human manual edit on Storage Node A between compute & adopt
  const dispDrift = await owner.requestJson<{ lease: NodeTaskLease }>("POST", `/api/spaces/${space.id}/nodes/dispatch`, {
    nodeId: pairedB.nodeId,
    taskKind: "transform_text_artifact",
    effectClass: "pure_read",
    payload: {
      spaceInput: {
        mode: "staged_version",
        sourceNodeId: pairedA.nodeId,
        path: "notes/field-report.md",
        expectedSha256: v2Sha,
        writeBack: { mode: "replace_source" },
      },
      edits: [{ find: "REFINED_V2", replace: "SHOULD_NOT_OVERWRITE" }],
    },
  });
  await waitForLeaseTerminal(owner, space.id, dispDrift.lease.leaseId);
  const V3_HUMAN = "# Field Report\nStage: HUMAN_EDITED_V3\nFindings: 3 observations\n";
  fs.writeFileSync(reportPath, V3_HUMAN, "utf8");
  await expectApiError(
    () => owner.requestJson("POST", `/api/spaces/${space.id}/nodes/leases/${dispDrift.lease.leaseId}/adopt`, {}),
    409,
    /StaleSourceVersion/,
  );
  assert.equal(fs.readFileSync(reportPath, "utf8"), V3_HUMAN, "User manual edit on Storage Node A must be preserved");

  // 3. create_derived_artifact succeeds when target absent, and refuses overwrite (409 PreStateMismatch) once target exists
  const v3Sha = sha256Hex(Buffer.from(V3_HUMAN, "utf8"));
  const derivedDisp1 = await owner.requestJson<{ lease: NodeTaskLease }>("POST", `/api/spaces/${space.id}/nodes/dispatch`, {
    nodeId: pairedB.nodeId,
    taskKind: "inspect_file_artifact",
    effectClass: "pure_read",
    payload: {
      spaceInput: {
        mode: "staged_version",
        sourceNodeId: pairedA.nodeId,
        path: "notes/field-report.md",
        expectedSha256: v3Sha,
        writeBack: { mode: "create_derived_artifact", targetRelativePath: "reports/summary.json" },
      },
    },
  });
  await waitForLeaseTerminal(owner, space.id, derivedDisp1.lease.leaseId);
  const derivedAdopt1 = await owner.requestJson<{ ok: true; effect: { state: string } }>(
    "POST",
    `/api/spaces/${space.id}/nodes/leases/${derivedDisp1.lease.leaseId}/adopt`,
    {},
  );
  assert.equal(derivedAdopt1.effect.state, "Confirmed");
  const summaryPath = path.join(storageDirA, "reports", "summary.json");
  assert.ok(fs.existsSync(summaryPath));
  const summaryJson = JSON.parse(fs.readFileSync(summaryPath, "utf8")) as { relativePath: string; fileSha256: string };
  assert.equal(summaryJson.relativePath, "notes/field-report.md");
  assert.equal(summaryJson.fileSha256, v3Sha);

  // Second derived write targeting the now-existing summary.json without expectedTargetSha256 must fail 409 PreStateMismatch
  const derivedDisp2 = await owner.requestJson<{ lease: NodeTaskLease }>("POST", `/api/spaces/${space.id}/nodes/dispatch`, {
    nodeId: pairedB.nodeId,
    taskKind: "inspect_file_artifact",
    effectClass: "pure_read",
    payload: {
      spaceInput: {
        mode: "staged_version",
        sourceNodeId: pairedA.nodeId,
        path: "notes/field-report.md",
        expectedSha256: v3Sha,
        writeBack: { mode: "create_derived_artifact", targetRelativePath: "reports/summary.json" },
      },
    },
  });
  await waitForLeaseTerminal(owner, space.id, derivedDisp2.lease.leaseId);
  const customSummary = `{"manual":"preserve_me"}\n`;
  fs.writeFileSync(summaryPath, customSummary, "utf8");
  await expectApiError(
    () => owner.requestJson("POST", `/api/spaces/${space.id}/nodes/leases/${derivedDisp2.lease.leaseId}/adopt`, {}),
    409,
    /PreStateMismatch/,
  );
  assert.equal(fs.readFileSync(summaryPath, "utf8"), customSummary, "Existing derived target must never be clobbered");

  // 4. OutboundLeakFirewall blocks secret-bearing file fetched from Storage Node A BEFORE compute dispatch
  const vaultSecret = "REMOTE_STORAGE_VAULT_SECRET_991144";
  await owner.requestJson("POST", "/api/secrets", { name: "remote_guard", spaceId: space.id, kind: "token", value: vaultSecret });
  const leakedText = `Notes containing ${vaultSecret}\n`;
  fs.writeFileSync(path.join(storageDirA, "notes", "leaked.md"), leakedText, "utf8");
  const computeCountBefore = (await owner.requestJson<{ leases: NodeTaskLease[] }>("GET", `/api/spaces/${space.id}/nodes/leases`))
    .leases.filter((l) => l.nodeId === pairedB.nodeId).length;
  await expectApiError(
    () =>
      owner.requestJson("POST", `/api/spaces/${space.id}/nodes/dispatch`, {
        nodeId: pairedB.nodeId,
        taskKind: "inspect_file_artifact",
        effectClass: "pure_read",
        payload: {
          spaceInput: {
            mode: "staged_version",
            sourceNodeId: pairedA.nodeId,
            path: "notes/leaked.md",
            expectedSha256: sha256Hex(Buffer.from(leakedText, "utf8")),
          },
        },
      }),
    422,
    /SecretLeakBlocked/,
  );
  const computeCountAfter = (await owner.requestJson<{ leases: NodeTaskLease[] }>("GET", `/api/spaces/${space.id}/nodes/leases`))
    .leases.filter((l) => l.nodeId === pairedB.nodeId).length;
  assert.equal(computeCountAfter, computeCountBefore, "Firewall block must prevent any compute lease dispatch");

  // 5. pure_read Storage Node rejects writeBack authorization (403 StorageNodeWriteBackCeilingExceeded)
  const pairedRo = await pairNode(owner, { spaceId: space.id, nodeId: "storage_node_ro", maxEffectClass: "pure_read" });
  const workerRo = await spawnIsolatedWorkerProcess({
    nodeId: pairedRo.nodeId,
    stateDir: storageRoState,
    identity: pairedRo.identity,
    primaryIdentity: pairedRo.primaryIdentity,
    transportMode: "direct_private",
    directWsUrl: `ws://127.0.0.1:${daemon.port}/ws/nodes`,
    allowedRoots: [storageDirA],
  });
  spawned.push(workerRo);
  await expectApiError(
    () =>
      owner.requestJson("POST", `/api/spaces/${space.id}/nodes/dispatch`, {
        nodeId: pairedB.nodeId,
        taskKind: "transform_text_artifact",
        effectClass: "pure_read",
        payload: {
          spaceInput: {
            mode: "staged_version",
            sourceNodeId: pairedRo.nodeId,
            path: "notes/field-report.md",
            expectedSha256: v3Sha,
            writeBack: { mode: "replace_source" },
          },
          edits: [{ find: "HUMAN_EDITED_V3", replace: "BLOCKED" }],
        },
      }),
    403,
    /StorageNodeWriteBackCeilingExceeded/,
  );

  // 6. Storage Node A goes offline (OS process killed!) -> explicit 503 StorageNodeOffline on dispatch & adopt, then recovers on respawn
  const V4 = "# Field Report\nStage: RECOVERED_V4\nFindings: 3 observations\n";
  const dispOffline = await owner.requestJson<{ lease: NodeTaskLease }>("POST", `/api/spaces/${space.id}/nodes/dispatch`, {
    nodeId: pairedB.nodeId,
    taskKind: "transform_text_artifact",
    effectClass: "pure_read",
    payload: {
      spaceInput: {
        mode: "staged_version",
        sourceNodeId: pairedA.nodeId,
        path: "notes/field-report.md",
        expectedSha256: v3Sha,
        writeBack: { mode: "replace_source" },
      },
      edits: [{ find: "HUMAN_EDITED_V3", replace: "RECOVERED_V4" }],
    },
  });
  await waitForLeaseTerminal(owner, space.id, dispOffline.lease.leaseId);

  // Kill Storage Node A OS process and wait for Primary WS close handler to observe disconnect
  await workerA.stopGraceful();
  await waitFor(() => !daemon.nodeHub.isDirectNodeConnected(pairedA.nodeId), {
    timeoutMs: 3_000,
    message: "Primary WS close handler must observe Storage Node A disconnect",
  });

  await expectApiError(
    () =>
      owner.requestJson("POST", `/api/spaces/${space.id}/nodes/dispatch`, {
        nodeId: pairedB.nodeId,
        taskKind: "inspect_file_artifact",
        effectClass: "pure_read",
        payload: {
          spaceInput: { mode: "staged_version", sourceNodeId: pairedA.nodeId, path: "notes/field-report.md", expectedSha256: v3Sha },
        },
      }),
    503,
    /StorageNodeOffline/,
  );
  await expectApiError(
    () => owner.requestJson("POST", `/api/spaces/${space.id}/nodes/leases/${dispOffline.lease.leaseId}/adopt`, {}),
    503,
    /StorageNodeOffline/,
  );
  assert.equal(fs.readFileSync(reportPath, "utf8"), V3_HUMAN);

  // Respawn Storage Node A with same identity & persisted monotone.json -> adoption recovers cleanly!
  workerA = await spawnIsolatedWorkerProcess({
    nodeId: pairedA.nodeId,
    stateDir: storageStateA,
    identity: pairedA.identity,
    primaryIdentity: pairedA.primaryIdentity,
    transportMode: "direct_private",
    directWsUrl: `ws://127.0.0.1:${daemon.port}/ws/nodes`,
    allowedRoots: [storageDirA],
  });
  spawned.push(workerA);
  const adoptAfterRespawn = await owner.requestJson<{ ok: true; effect: { state: string } }>(
    "POST",
    `/api/spaces/${space.id}/nodes/leases/${dispOffline.lease.leaseId}/adopt`,
    {},
  );
  assert.equal(adoptAfterRespawn.effect.state, "Confirmed");
  assert.equal(fs.readFileSync(reportPath, "utf8"), V4);

  // 7. Revoke Storage Node A ->
  // (a) pending completed lease cannot be adopted (409 StorageNodeRevokedOrUnauthorized)
  // (b) in-flight compute lease returning a late TASK_RESULT after storage node revocation is intercepted (409 StaleSourceVersion)
  const v4Sha = sha256Hex(Buffer.from(V4, "utf8"));
  const v4Bytes = Buffer.byteLength(V4, "utf8");
  const dispBeforeRevoke = await owner.requestJson<{ lease: NodeTaskLease }>("POST", `/api/spaces/${space.id}/nodes/dispatch`, {
    nodeId: pairedB.nodeId,
    taskKind: "transform_text_artifact",
    effectClass: "pure_read",
    payload: {
      spaceInput: {
        mode: "staged_version",
        sourceNodeId: pairedA.nodeId,
        path: "notes/field-report.md",
        expectedSha256: v4Sha,
        writeBack: { mode: "replace_source" },
      },
      edits: [{ find: "RECOVERED_V4", replace: "AFTER_STORAGE_REVOKE" }],
    },
  });
  await waitForLeaseTerminal(owner, space.id, dispBeforeRevoke.lease.leaseId);

  // Dispatch second lease to an offline compute node (queued) so we can deterministically deliver a late TASK_RESULT after storage revocation
  const pairedLate = await pairNode(owner, { spaceId: space.id, nodeId: "compute_late_c", maxEffectClass: "pure_read" });
  const lateDisp = await owner.requestJson<{ lease: NodeTaskLease }>("POST", `/api/spaces/${space.id}/nodes/dispatch`, {
    nodeId: pairedLate.nodeId,
    taskKind: "transform_text_artifact",
    effectClass: "pure_read",
    payload: {
      spaceInput: {
        mode: "staged_version",
        sourceNodeId: pairedA.nodeId,
        path: "notes/field-report.md",
        expectedSha256: v4Sha,
        writeBack: { mode: "replace_source" },
      },
      edits: [{ find: "RECOVERED_V4", replace: "LATE_AFTER_STORAGE_REVOKE" }],
    },
  });

  await owner.requestJson("POST", `/api/nodes/${pairedA.nodeId}/revoke`, {});

  await expectApiError(
    () => owner.requestJson("POST", `/api/spaces/${space.id}/nodes/leases/${dispBeforeRevoke.lease.leaseId}/adopt`, {}),
    409,
    /StorageNodeRevokedOrUnauthorized/,
  );

  // Submit late valid signed TASK_RESULT for lateDisp after Storage Node A was revoked -> intercepted 409 StaleSourceVersion
  const lateProposed = V4.replace("RECOVERED_V4", "LATE_AFTER_STORAGE_REVOKE");
  const lateArtifact = {
    relativePath: "notes/field-report.md",
    baseSha256: v4Sha,
    baseBytes: v4Bytes,
    proposedContent: lateProposed,
    proposedSha256: sha256Hex(Buffer.from(lateProposed, "utf8")),
    proposedBytes: Buffer.byteLength(lateProposed, "utf8"),
    unifiedDiff: "",
    addedLines: 1,
    removedLines: 1,
    appliedEditCount: 1,
  };
  const lateEnv = sealE2eeEnvelope({
    sender: pairedLate.identity,
    recipient: pairedLate.primaryIdentity,
    msgType: "TASK_RESULT",
    leaseId: lateDisp.lease.leaseId,
    fencingToken: lateDisp.lease.fencingToken,
    authorityEpoch: lateDisp.lease.authorityEpoch,
    seqNo: 1,
    expiresAtMs: Date.now() + 60_000,
    payload: {
      nodeId: pairedLate.nodeId,
      leaseId: lateDisp.lease.leaseId,
      fencingToken: lateDisp.lease.fencingToken,
      authorityEpoch: lateDisp.lease.authorityEpoch,
      cursorSeq: 1,
      ok: true,
      output: {
        taskKind: "transform_text_artifact",
        producedByNodeId: pairedLate.nodeId,
        inputMode: "staged_space_version",
        sourceFiles: [{ relativePath: "notes/field-report.md", bytes: v4Bytes, sha256: v4Sha }],
        artifact: lateArtifact,
        artifactSha256: sha256Hex(JSON.stringify(lateArtifact)),
        truncated: false,
      },
    },
  });
  await expectApiError(
    () => owner.requestJson("POST", `/api/spaces/${space.id}/nodes/leases/${lateDisp.lease.leaseId}/submit`, { envelope: lateEnv }),
    409,
    /StaleSourceVersion/,
  );
  // Duplicate re-submission of the same envelope is also rejected (409 StaleFencingToken / replay guard)
  await expectApiError(
    () => owner.requestJson("POST", `/api/spaces/${space.id}/nodes/leases/${lateDisp.lease.leaseId}/submit`, { envelope: lateEnv }),
    403,
    /Replay|Nonce|Seq/i,
  );
  const { leases: finalLeases } = await owner.requestJson<{ leases: LeaseRecordWithExtras[] }>(
    "GET",
    `/api/spaces/${space.id}/nodes/leases?includeResults=true`,
  );
  const fencedLate = finalLeases.find((l) => l.leaseId === lateDisp.lease.leaseId);
  assert.equal(fencedLate?.status, "fenced_revoked");
  assert.deepEqual(fencedLate?.result?.verification?.driftReasons, ["storage_node_revoked"]);
  await expectApiError(
    () => owner.requestJson("POST", `/api/spaces/${space.id}/nodes/leases/${lateDisp.lease.leaseId}/adopt`, {}),
    409,
    /LeaseNotAdoptable/,
  );
  assert.equal(fs.readFileSync(reportPath, "utf8"), V4);

  // Confirm Compute Node B state dir has ZERO workspace copies
  assertNoWorkspaceLeakInStateDir(computeStateB, ["INITIAL_V1", "REFINED_V2", "HUMAN_EDITED_V3", "RECOVERED_V4", vaultSecret]);
});

// ============================================================================
// TEST 3: Real 3-Process Isolated Storage-Compute Separation over Blind Standby
// Relay (/ws/relay) — End-to-End E2EE Fetch + Compute + Governed Write-Back
// ============================================================================
test("P1 Write-Back Journey 3: 3-process Storage Node A + mountless Compute Node B over Blind Standby Relay with zero plaintext exposure on wire or relay", async (t) => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "silan-wb-relay-"));
  const primaryDataDir = path.join(tmpRoot, "primary-data");
  const storageDirA = path.join(tmpRoot, "storage-relay-root");
  const storageStateA = path.join(tmpRoot, "storage-relay-state");
  const computeStateB = path.join(tmpRoot, "compute-relay-state");
  fs.mkdirSync(storageDirA, { recursive: true });

  const notePath = path.join(storageDirA, "relay-note.md");
  const V1 = "# Relay Memo\nMarker: RELAY_DRAFT_V1_MARKER_9918\nOwner: Mei\n";
  const V2 = "# Relay Memo\nMarker: RELAY_DRAFT_V2_MARKER_7731\nOwner: Mei\n";
  fs.writeFileSync(notePath, V1, "utf8");

  const relay = await createStandbyRelayServer({ host: "127.0.0.1", port: 0 });
  const wireTap = await startLoopbackTcpTap(relay.port);
  const tappedRelayHttp = `http://127.0.0.1:${wireTap.port}`;
  const tappedRelayWs = `ws://127.0.0.1:${wireTap.port}/ws/relay`;

  const ownerToken = "silan-relay-wb-owner-0123456789abcdef";
  const daemon = await createDaemon({
    dataDir: primaryDataDir,
    host: "127.0.0.1",
    port: 0,
    disableExternalHarnesses: true,
    watchS2Assets: false,
    authenticator: (req) =>
      req.authorization === `Bearer ${ownerToken}` ? { ok: true, principal: "owner", isHuman: true } : { ok: false },
  });
  const spawned: SpawnedWorkerHandle[] = [];
  t.after(async () => {
    for (const w of spawned) await w.stopGraceful().catch(() => {});
    await daemon.close().catch(() => {});
    await wireTap.close().catch(() => {});
    await relay.close().catch(() => {});
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  const owner = new DaemonClient({ baseUrl: daemon.url, token: ownerToken });
  const { space } = await owner.createSpace({ id: "sp_relay_wb", name: "Relay Separated Space", mountedFolders: [] });

  const pairedA = await pairNode(owner, {
    spaceId: space.id,
    nodeId: "relay_storage_a",
    transportMode: "standby_relay",
    relayUrl: tappedRelayHttp,
    maxEffectClass: "reversible",
  });
  const pairedB = await pairNode(owner, {
    spaceId: space.id,
    nodeId: "relay_compute_b",
    transportMode: "standby_relay",
    relayUrl: tappedRelayHttp,
    maxEffectClass: "pure_read",
  });

  const workerA = await spawnIsolatedWorkerProcess({
    nodeId: pairedA.nodeId,
    stateDir: storageStateA,
    identity: pairedA.identity,
    primaryIdentity: pairedA.primaryIdentity,
    transportMode: "standby_relay",
    relayWsUrl: tappedRelayWs,
    allowedRoots: [storageDirA],
  });
  spawned.push(workerA);

  const workerB = await spawnIsolatedWorkerProcess({
    nodeId: pairedB.nodeId,
    stateDir: computeStateB,
    identity: pairedB.identity,
    primaryIdentity: pairedB.primaryIdentity,
    transportMode: "standby_relay",
    relayWsUrl: tappedRelayWs,
    allowedRoots: [],
  });
  spawned.push(workerB);

  assert.notEqual(workerA.pid, process.pid);
  assert.notEqual(workerB.pid, process.pid);
  assert.notEqual(workerA.pid, workerB.pid);

  const v1Sha = sha256Hex(Buffer.from(V1, "utf8"));
  const v2Sha = sha256Hex(Buffer.from(V2, "utf8"));
  const disp = await owner.requestJson<{ lease: NodeTaskLease; delivery: string }>(
    "POST",
    `/api/spaces/${space.id}/nodes/dispatch`,
    {
      nodeId: pairedB.nodeId,
      taskKind: "transform_text_artifact",
      effectClass: "pure_read",
      payload: {
        spaceInput: {
          mode: "staged_version",
          sourceNodeId: pairedA.nodeId,
          path: "relay-note.md",
          expectedSha256: v1Sha,
          writeBack: { mode: "replace_source" },
        },
        edits: [{ find: "RELAY_DRAFT_V1_MARKER_9918", replace: "RELAY_DRAFT_V2_MARKER_7731" }],
      },
    },
  );
  assert.equal(disp.delivery, "standby_relay");
  const done = await waitForLeaseTerminal(owner, space.id, disp.lease.leaseId);
  assert.equal(done.status, "completed");
  assert.equal(done.result?.verification?.status, "verified_remote_source_pending_adopt");
  assert.equal(fs.readFileSync(notePath, "utf8"), V1);

  const adopted = await owner.requestJson<{
    ok: true;
    adoption: { status: string; storageKind: string; storageNodeId: string; postHash: string };
    effect: { state: string; effectId: string };
  }>("POST", `/api/spaces/${space.id}/nodes/leases/${disp.lease.leaseId}/adopt`, {
    expectedSourceSha256: v1Sha,
    expectedProposedSha256: v2Sha,
  });
  assert.equal(adopted.ok, true);
  assert.equal(adopted.adoption.status, "adopted");
  assert.equal(adopted.adoption.storageKind, "storage_node");
  assert.equal(adopted.adoption.storageNodeId, pairedA.nodeId);
  assert.equal(adopted.effect.state, "Confirmed");
  assert.equal(fs.readFileSync(notePath, "utf8"), V2, "Storage Node A updated atomically via Blind Standby Relay");

  // Duplicate adopt rejected
  await expectApiError(
    () => owner.requestJson("POST", `/api/spaces/${space.id}/nodes/leases/${disp.lease.leaseId}/adopt`, {}),
    409,
    /LeaseAlreadyAdopted/,
  );

  // Verify Blind Standby Relay wire + opaque queues saw ZERO plaintext bytes across fetch, compute, and write-back!
  assert.ok(wireTap.getByteCount() > 1000, "Expected real E2EE traffic across loopback TCP relay wire-tap");
  const capturedWire = wireTap.getCapturedUtf8();
  const opaqueQueuesJson = JSON.stringify(relay.inspectOpaqueQueues());
  for (const needle of ["RELAY_DRAFT_V1_MARKER_9918", "RELAY_DRAFT_V2_MARKER_7731", "relay-note.md", "Owner: Mei"]) {
    assert.equal(capturedWire.includes(needle), false, `Relay TCP wire leaked plaintext '${needle}'`);
    assert.equal(opaqueQueuesJson.includes(needle), false, `Relay opaque queues leaked plaintext '${needle}'`);
  }
  assertNoWorkspaceLeakInStateDir(computeStateB, ["RELAY_DRAFT_V1_MARKER_9918", "RELAY_DRAFT_V2_MARKER_7731", "relay-note.md"]);
});

function buildMinimalPng(width: number, height: number, extraPayloadBytes = 0): Buffer {
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf: Buffer): number => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.byteLength; i++) c = crcTable[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const makeChunk = (type: string, data: Buffer): Buffer => {
    const out = Buffer.alloc(12 + data.byteLength);
    out.writeUInt32BE(data.byteLength, 0);
    out.write(type, 4, 4, "ascii");
    data.copy(out, 8);
    out.writeUInt32BE(crc32(out.subarray(4, 8 + data.byteLength)), 8 + data.byteLength);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.writeUInt8(8, 8);
  ihdr.writeUInt8(6, 9);
  const idatRaw = zlib.deflateSync(Buffer.alloc(5, 0));
  const chunks = [Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), makeChunk("IHDR", ihdr)];
  if (extraPayloadBytes > 0) {
    chunks.push(makeChunk("caNB", crypto.randomBytes(extraPayloadBytes)));
  }
  chunks.push(makeChunk("IDAT", idatRaw), makeChunk("IEND", Buffer.alloc(0)));
  return Buffer.concat(chunks);
}

function buildMinimalPdfWithText(pageTexts: readonly string[]): Buffer {
  const objs: string[] = [];
  objs.push("1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj");
  const kids = pageTexts.map((_, i) => `${3 + i * 2} 0 R`).join(" ");
  objs.push(`2 0 obj << /Type /Pages /Count ${pageTexts.length} /Kids [ ${kids} ] >> endobj`);
  const streamChunks: Buffer[] = [Buffer.from(`%PDF-1.7\n%\xe2\xe3\xcf\xd3\n${objs.join("\n")}\n`, "latin1")];
  pageTexts.forEach((txt, idx) => {
    const pageObjId = 3 + idx * 2;
    const contentObjId = pageObjId + 1;
    const compressed = zlib.deflateSync(Buffer.from(`BT /F1 12 Tf 72 720 Td (${txt}) Tj ET`, "latin1"));
    streamChunks.push(
      Buffer.from(
        `${pageObjId} 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${contentObjId} 0 R >> endobj\n` +
          `${contentObjId} 0 obj << /Length ${compressed.byteLength} /Filter /FlateDecode >>\nstream\n`,
        "latin1",
      ),
      compressed,
      Buffer.from("\nendstream\nendobj\n", "latin1"),
    );
  });
  streamChunks.push(Buffer.from("%%EOF\n", "latin1"));
  return Buffer.concat(streamChunks);
}

test("P1 Blocker-3 Journey 4: localOnlyPaths pre-read fence, Primary zero full-original disk retention, Storage 0600 preimage backup, binary <=4MiB (PNG/PDF/.xlsx), and remote diff_files", async (t) => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "silan-b3-j4-"));
  const primaryDataDir = path.join(tmpRoot, "primary-data");
  const localMountDir = path.join(tmpRoot, "local-mount");
  const storageDirA = path.join(tmpRoot, "storage-a-root");
  const storageDirA2 = path.join(tmpRoot, "storage-a2-root");
  const storageStateA = path.join(tmpRoot, "storage-a-state");
  const storageStateA2 = path.join(tmpRoot, "storage-a2-state");
  const computeStateB = path.join(tmpRoot, "compute-b-state");
  fs.mkdirSync(path.join(localMountDir, "private-contracts"), { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.join(storageDirA, "private-contracts"), { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.join(storageDirA, "docs"), { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.join(storageDirA2, "docs"), { recursive: true, mode: 0o700 });

  // Populate Storage Node A & Local Mount originals (with unique markers to prove zero Primary disk retention!)
  const UNIQUE_REMOTE_MARKER = "REMOTE_STORAGE_EXCLUSIVE_MARKER_B3_88412";
  const v1Text = `# Design Spec\nMarker: ${UNIQUE_REMOTE_MARKER}\nLine: original-v1\n`;
  const v2Text = `# Design Spec\nMarker: ${UNIQUE_REMOTE_MARKER}\nLine: revised-v2\nExtra: added-on-a2\n`;
  fs.writeFileSync(path.join(storageDirA, "docs", "spec.md"), v1Text, "utf8");
  fs.writeFileSync(path.join(storageDirA2, "docs", "spec-v2.md"), v2Text, "utf8");

  // Local-only pinned files (including an unreadable 0000 mode canary on local mount to prove pre-read rejection!)
  const pinnedLocalPath = path.join(localMountDir, "private-contracts", "nda.md");
  fs.writeFileSync(pinnedLocalPath, "STRICT_LOCAL_NDA_CONTENT\n", { mode: 0o000 });
  const pinnedRemoteText = "REMOTE_DEVICE_A_ONLY_TAX_RECORD\n";
  fs.writeFileSync(path.join(storageDirA, "tax-2026.md"), pinnedRemoteText, "utf8");

  // Real binary artifacts on Storage Node A: 2.2 MiB PNG (> 2 MiB!), 2-page compressed PDF, and multi-sheet .xlsx
  const largePng = buildMinimalPng(1920, 1080, 2_250_000);
  assert.ok(largePng.byteLength > 2 * 1024 * 1024 && largePng.byteLength <= 4 * 1024 * 1024);
  fs.writeFileSync(path.join(storageDirA, "photo-hd.png"), largePng);

  const samplePdf = buildMinimalPdfWithText(["Quarterly Review Page One", "Appendix Metrics Page Two"]);
  fs.writeFileSync(path.join(storageDirA, "review.pdf"), samplePdf);

  const sampleXlsx = writeXlsxWorkbook({
    sheets: [
      { name: "Revenue", rows: [["Region", "Q1", "Q2"], ["North", 420, 510], ["South", 310, 390]] },
      { name: "Notes", rows: [["Key", "Value"], ["Status", "Verified"]] },
    ],
  });
  fs.writeFileSync(path.join(storageDirA, "finance.xlsx"), sampleXlsx);

  const secretInXlsx = "SILAN_XLSX_EMBEDDED_VAULT_SECRET_99112233";
  const secretXlsx = writeXlsxWorkbook({
    sheets: [
      { name: "Creds", rows: [["Key", "Secret"], ["prod", secretInXlsx]] },
    ],
  });
  fs.writeFileSync(path.join(storageDirA, "secret-sheet.xlsx"), secretXlsx);

  const ownerToken = "silan_b3_j4_owner_token_0123456789abcdef";
  const daemon = await createDaemon({ dataDir: primaryDataDir, port: 0, authToken: ownerToken, watchS2Assets: false });
  const spawned: SpawnedWorkerHandle[] = [];
  t.after(async () => {
    for (const w of spawned.reverse()) await w.stopGraceful().catch(() => {});
    await daemon.close();
    try { fs.chmodSync(pinnedLocalPath, 0o600); } catch { /* ignore */ }
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  const owner = new DaemonClient({ baseUrl: daemon.url, token: ownerToken });
  const { space } = await owner.createSpace({
    id: "sp_b3_j4",
    name: "Blocker-3 Storage-Compute Space",
    mountedFolders: [localMountDir],
  });
  await owner.requestJson("POST", "/api/secrets", {
    name: "xlsx_vault_secret",
    value: secretInXlsx,
    spaceId: space.id,
  });

  const directWsUrl = `${daemon.url.replace(/^http/, "ws")}/ws/nodes`;
  const pairedA = await pairNode(owner, { spaceId: space.id, nodeId: "b3_storage_a", maxEffectClass: "reversible" });
  const pairedA2 = await pairNode(owner, { spaceId: space.id, nodeId: "b3_storage_a2", maxEffectClass: "pure_read" });
  const pairedB = await pairNode(owner, { spaceId: space.id, nodeId: "b3_compute_b", maxEffectClass: "pure_read" });

  spawned.push(
    await spawnIsolatedWorkerProcess({
      nodeId: pairedA.nodeId,
      stateDir: storageStateA,
      identity: pairedA.identity,
      primaryIdentity: pairedA.primaryIdentity,
      transportMode: "direct_private",
      directWsUrl,
      allowedRoots: [storageDirA],
    }),
    await spawnIsolatedWorkerProcess({
      nodeId: pairedA2.nodeId,
      stateDir: storageStateA2,
      identity: pairedA2.identity,
      primaryIdentity: pairedA2.primaryIdentity,
      transportMode: "direct_private",
      directWsUrl,
      allowedRoots: [storageDirA2],
    }),
    await spawnIsolatedWorkerProcess({
      nodeId: pairedB.nodeId,
      stateDir: computeStateB,
      identity: pairedB.identity,
      primaryIdentity: pairedB.primaryIdentity,
      transportMode: "direct_private",
      directWsUrl,
      allowedRoots: [],
    }),
  );

  // --- 1. Configure & enforce localOnlyPaths BEFORE reading bytes, while allowing on origin storage node itself ---
  const putPolicy = await owner.requestJson<{ ok: boolean; localOnlyPaths: string[] }>(
    "PUT",
    `/api/spaces/${space.id}/nodes/local-only-policy`,
    { localOnlyPaths: ["private-contracts/", "tax-2026.md"] },
  );
  assert.equal(putPolicy.ok, true);
  assert.deepStrictEqual(putPolicy.localOnlyPaths, ["private-contracts/", "tax-2026.md"]);

  const getPolicy = await owner.requestJson<{ localOnlyPaths: string[] }>(
    "GET",
    `/api/spaces/${space.id}/nodes/local-only-policy`,
  );
  assert.deepStrictEqual(getPolicy.localOnlyPaths, ["private-contracts/", "tax-2026.md"]);

  // Local mount file (mode 0000!) blocked with 403 SourcePinnedLocalOnly BEFORE attempting open/read (which would EACCES)
  await expectApiError(
    () =>
      owner.requestJson("POST", `/api/spaces/${space.id}/nodes/dispatch`, {
        nodeId: pairedB.nodeId,
        taskKind: "inspect_file_artifact",
        effectClass: "pure_read",
        payload: {
          spaceInput: {
            mode: "staged_version",
            path: "private-contracts/nda.md",
            expectedSha256: "a".repeat(64),
          },
        },
      }),
    403,
    /SourcePinnedLocalOnly/,
  );

  // Remote Storage Node A file matching 'tax-2026.md' blocked from staging to Compute Node B with ZERO fetch leases created!
  const leasesBeforeBlocked = daemon.store.nodes.listLeases({ spaceId: space.id }).length;
  await expectApiError(
    () =>
      owner.requestJson("POST", `/api/spaces/${space.id}/nodes/dispatch`, {
        nodeId: pairedB.nodeId,
        taskKind: "inspect_file_artifact",
        effectClass: "pure_read",
        payload: {
          spaceInput: {
            mode: "staged_version",
            sourceNodeId: pairedA.nodeId,
            path: "tax-2026.md",
            expectedSha256: sha256Hex(pinnedRemoteText),
          },
        },
      }),
    403,
    /SourcePinnedLocalOnly/,
  );
  assert.equal(
    daemon.store.nodes.listLeases({ spaceId: space.id }).length,
    leasesBeforeBlocked,
    "Blocked localOnlyPaths dispatch MUST NOT allocate any fetch_versioned_source lease or read original bytes",
  );

  // Dispatching 'tax-2026.md' directly to its own origin Storage Node A IS allowed!
  const allowedSelfDisp = await owner.requestJson<{ lease: NodeTaskLease }>(
    "POST",
    `/api/spaces/${space.id}/nodes/dispatch`,
    {
      nodeId: pairedA.nodeId,
      taskKind: "inspect_file_artifact",
      effectClass: "pure_read",
      payload: { path: "tax-2026.md" },
    },
  );
  const allowedSelfDone = await waitForLeaseTerminal(owner, space.id, allowedSelfDisp.lease.leaseId);
  assert.equal(allowedSelfDone.status, "completed");

  // --- 2. Binary originals <= 4 MiB (2.2 MiB PNG, PDF, .xlsx) across Storage A -> mountless Compute B ---
  // Text task on binary PNG still fails closed with 422 UnsupportedNonUtf8Source!
  await expectApiError(
    () =>
      owner.requestJson("POST", `/api/spaces/${space.id}/nodes/dispatch`, {
        nodeId: pairedB.nodeId,
        taskKind: "inspect_file_artifact",
        effectClass: "pure_read",
        payload: {
          spaceInput: {
            mode: "staged_version",
            sourceNodeId: pairedA.nodeId,
            path: "photo-hd.png",
            expectedSha256: sha256Hex(largePng),
          },
        },
      }),
    422,
    /UnsupportedNonUtf8Source/,
  );

  // 2.2 MiB PNG succeeds via inspect_binary_artifact (chunked Storage A -> Primary RAM -> 8 MiB WS frame -> Compute B)
  const pngDisp = await owner.requestJson<{ lease: NodeTaskLease }>("POST", `/api/spaces/${space.id}/nodes/dispatch`, {
    nodeId: pairedB.nodeId,
    taskKind: "inspect_binary_artifact",
    effectClass: "pure_read",
    payload: {
      spaceInput: {
        mode: "staged_version",
        sourceNodeId: pairedA.nodeId,
        path: "photo-hd.png",
        expectedSha256: sha256Hex(largePng),
      },
    },
  });
  const pngDone = await waitForLeaseTerminal(owner, space.id, pngDisp.lease.leaseId);
  assert.equal(pngDone.status, "completed");
  const pngArt = (pngDone.result?.output?.artifact ?? {}) as Record<string, unknown>;
  assert.equal(pngArt.detectedKind, "png_image");
  assert.equal((pngArt.image as { width: number; height: number }).width, 1920);
  assert.equal((pngArt.image as { width: number; height: number }).height, 1080);
  assert.equal(pngArt.bytes, largePng.byteLength);

  // PDF inspection on mountless Compute B
  const pdfDisp = await owner.requestJson<{ lease: NodeTaskLease }>("POST", `/api/spaces/${space.id}/nodes/dispatch`, {
    nodeId: pairedB.nodeId,
    taskKind: "inspect_binary_artifact",
    effectClass: "pure_read",
    payload: {
      spaceInput: {
        mode: "staged_version",
        sourceNodeId: pairedA.nodeId,
        path: "review.pdf",
        expectedSha256: sha256Hex(samplePdf),
      },
    },
  });
  const pdfDone = await waitForLeaseTerminal(owner, space.id, pdfDisp.lease.leaseId);
  assert.equal(pdfDone.status, "completed");
  const pdfArt = (pdfDone.result?.output?.artifact ?? {}) as { detectedKind: string; pdf: { pageCount: number; textPreview: string } };
  assert.equal(pdfArt.detectedKind, "pdf_document");
  assert.equal(pdfArt.pdf.pageCount, 2);
  assert.equal(pdfArt.pdf.textPreview.includes("Quarterly Review"), true);

  // .xlsx multi-sheet workbook inspection on mountless Compute B
  const xlsxDisp = await owner.requestJson<{ lease: NodeTaskLease }>("POST", `/api/spaces/${space.id}/nodes/dispatch`, {
    nodeId: pairedB.nodeId,
    taskKind: "inspect_binary_artifact",
    effectClass: "pure_read",
    payload: {
      spaceInput: {
        mode: "staged_version",
        sourceNodeId: pairedA.nodeId,
        path: "finance.xlsx",
        expectedSha256: sha256Hex(sampleXlsx),
      },
    },
  });
  const xlsxDone = await waitForLeaseTerminal(owner, space.id, xlsxDisp.lease.leaseId);
  assert.equal(xlsxDone.status, "completed");
  const xlsxArt = (xlsxDone.result?.output?.artifact ?? {}) as {
    detectedKind: string;
    xlsx: { sheetCount: number; totalRows: number; sheets: Array<{ name: string; rowCount: number; headers: string[] }> };
  };
  assert.equal(xlsxArt.detectedKind, "xlsx_workbook");
  assert.equal(xlsxArt.xlsx.sheetCount, 2);
  assert.equal(xlsxArt.xlsx.totalRows, 5);
  assert.deepStrictEqual(xlsxArt.xlsx.sheets[0]?.headers, ["Region", "Q1", "Q2"]);

  // Vault secret inside compressed .xlsx cell is caught by OutboundLeakFirewall BEFORE leaving Primary!
  await expectApiError(
    () =>
      owner.requestJson("POST", `/api/spaces/${space.id}/nodes/dispatch`, {
        nodeId: pairedB.nodeId,
        taskKind: "inspect_binary_artifact",
        effectClass: "pure_read",
        payload: {
          spaceInput: {
            mode: "staged_version",
            sourceNodeId: pairedA.nodeId,
            path: "secret-sheet.xlsx",
            expectedSha256: sha256Hex(secretXlsx),
          },
        },
      }),
    422,
    /SecretLeakBlocked/,
  );

  // --- 3. Dual-remote-storage diff_files (Storage Node A vs Storage Node A2 -> mountless Compute Node B) ---
  const diffDisp = await owner.requestJson<{ lease: NodeTaskLease }>("POST", `/api/spaces/${space.id}/nodes/dispatch`, {
    nodeId: pairedB.nodeId,
    taskKind: "diff_files",
    effectClass: "pure_read",
    payload: {
      spaceInput: {
        mode: "staged_version",
        leftSourceNodeId: pairedA.nodeId,
        leftPath: "docs/spec.md",
        expectedLeftSha256: sha256Hex(v1Text),
        rightSourceNodeId: pairedA2.nodeId,
        rightPath: "docs/spec-v2.md",
        expectedRightSha256: sha256Hex(v2Text),
      },
    },
  });
  const diffDone = await waitForLeaseTerminal(owner, space.id, diffDisp.lease.leaseId);
  assert.equal(diffDone.status, "completed");
  const diffArt = (diffDone.result?.output?.artifact ?? {}) as { identical: boolean; addedLines: number; removedLines: number; unifiedDiff: string };
  assert.equal(diffArt.identical, false);
  assert.equal(diffArt.addedLines, 2);
  assert.equal(diffArt.removedLines, 1);
  assert.equal(diffArt.unifiedDiff.includes("+Line: revised-v2"), true);

  // --- 4. Verify Primary zero full-original disk retention (neither plaintext nor decrypted envelope retains full original) ---
  const primaryNodesArtDir = path.join(primaryDataDir, "artifacts", space.compartmentId, "nodes");
  const encFiles = fs.readdirSync(primaryNodesArtDir).filter((f) => f.endsWith(".enc.json"));
  let sawOmittedFlag = false;
  for (const encName of encFiles) {
    const rawDisk = fs.readFileSync(path.join(primaryNodesArtDir, encName), "utf8");
    assert.equal(rawDisk.includes(UNIQUE_REMOTE_MARKER), false, `Raw disk file ${encName} leaked plaintext marker`);
    const artifactId = encName.replace(/\.enc\.json$/, "");
    // Skip allowedSelfDisp (which returned inspect_file_artifact contentPreview, not a fetchLease)
    if (artifactId === allowedSelfDisp.lease.leaseId || artifactId === diffDisp.lease.leaseId) continue;
    const decrypted = daemon.envelopeStore.loadCompartmentArtifact<Record<string, unknown>>(space.compartmentId, "nodes", artifactId);
    assert.ok(decrypted, `Expected readable envelope for '${artifactId}'`);
    const serializedDecrypted = JSON.stringify(decrypted);
    assert.equal(
      serializedDecrypted.includes(UNIQUE_REMOTE_MARKER),
      false,
      `Decrypted Primary artifact '${artifactId}' MUST NOT retain full remote original content`,
    );
    if (decrypted.contentOmittedOnPrimary === true) {
      if (decrypted.ok === true) {
        sawOmittedFlag = true;
        const outObj = (decrypted.output ?? {}) as { artifact?: Record<string, unknown> };
        assert.equal("content" in (outObj.artifact ?? {}), false, "Scrubbed fetch_versioned_source artifact must omit content");
        assert.equal(outObj.artifact?.contentOmittedOnPrimary, true);
      } else {
        assert.equal("content" in decrypted, false);
      }
    }
  }
  assert.equal(sawOmittedFlag, true, "Expected at least one scrubbed fetch_versioned_source metadata envelope with contentOmittedOnPrimary: true");

  // --- 5. Verify Storage Node A local 0600 encrypted pre-writeback snapshot ---
  const wbDisp = await owner.requestJson<{ lease: NodeTaskLease }>("POST", `/api/spaces/${space.id}/nodes/dispatch`, {
    nodeId: pairedB.nodeId,
    taskKind: "transform_text_artifact",
    effectClass: "pure_read",
    payload: {
      spaceInput: {
        mode: "staged_version",
        sourceNodeId: pairedA.nodeId,
        path: "docs/spec.md",
        expectedSha256: sha256Hex(v1Text),
        writeBack: { mode: "replace_source" },
      },
      edits: [{ find: "Line: original-v1", replace: "Line: adopted-v3" }],
    },
  });
  const wbDone = await waitForLeaseTerminal(owner, space.id, wbDisp.lease.leaseId);
  assert.equal(wbDone.status, "completed");

  const adopted = await owner.requestJson<{
    ok: boolean;
    adoption: { writeLeaseId?: string; preHash: string; postHash: string };
  }>("POST", `/api/spaces/${space.id}/nodes/leases/${wbDisp.lease.leaseId}/adopt`, {});
  assert.equal(adopted.ok, true);
  assert.ok(adopted.adoption.writeLeaseId, "Remote storage adoption must record writeLeaseId");

  const preimagesDir = path.join(storageStateA, "writeback-preimages");
  const keyPath = path.join(storageStateA, "writeback-backup.key");
  const preimageFile = path.join(preimagesDir, `${adopted.adoption.writeLeaseId}.enc.json`);
  assert.equal(fs.existsSync(preimageFile), true, "Storage Node A must persist encrypted pre-writeback backup");
  assert.equal(fs.statSync(preimagesDir).mode & 0o777, 0o700);
  assert.equal(fs.statSync(keyPath).mode & 0o777, 0o600);
  assert.equal(fs.statSync(preimageFile).mode & 0o777, 0o600);
  assertNoWorkspaceLeakInStateDir(storageStateA, [UNIQUE_REMOTE_MARKER, "spec.md", "Line: original-v1"]);

  const decryptedPreimage = readVersionedWritebackPreimage(storageStateA, adopted.adoption.writeLeaseId!);
  assert.ok(decryptedPreimage);
  assert.equal(decryptedPreimage.relativePath, "docs/spec.md");
  assert.equal(decryptedPreimage.preExisted, true);
  assert.equal(decryptedPreimage.preSha256, sha256Hex(v1Text));
  assert.equal(Buffer.from(decryptedPreimage.preContentBase64!, "base64").toString("utf8"), v1Text);
});

test("P1 Blocker-3 Journey 5: S2 conversational cross-node tools (node_catalog -> node_dispatch 2PC confirmation fiber -> node_adopt_proposal diff confirmation fiber)", async (t) => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "silan-b3-j5-s2-"));
  const primaryDataDir = path.join(tmpRoot, "primary-data");
  const storageDirA = path.join(tmpRoot, "storage-a-root");
  const storageStateA = path.join(tmpRoot, "storage-a-state");
  const computeStateB = path.join(tmpRoot, "compute-b-state");
  fs.mkdirSync(storageDirA, { recursive: true, mode: 0o700 });

  const initialReport = "# Weekly Summary\nStatus: DRAFT_BEFORE_S2\n";
  const expectedFinalReport = "# Weekly Summary\nStatus: APPROVED_VIA_S2_TOOLS\n";
  const reportPath = path.join(storageDirA, "weekly.md");
  fs.writeFileSync(reportPath, initialReport, "utf8");
  const initialSha = sha256Hex(initialReport);

  let storageNodeId = "";
  let computeNodeId = "";
  let capturedLeaseId = "";
  const faux = fauxProvider({ api: "openai-responses", provider: "faux-b3-nodes" });
  const fauxModels = createModels();
  fauxModels.setProvider(faux.provider);

  const ownerToken = "silan_b3_j5_owner_token_0123456789abcdef";
  const scopedHumanToken = "silan_b3_j5_scoped_human_0123456789abcdef";
  const agentToken = "silan_b3_j5_agent_token_0123456789abcdef";
  const daemon = await createDaemon({
    dataDir: primaryDataDir,
    port: 0,
    authenticator: (req) => {
      if (req.authorization === `Bearer ${ownerToken}`) return { ok: true, principal: "owner", isHuman: true };
      if (req.authorization === `Bearer ${scopedHumanToken}`) return { ok: true, principal: "scoped_human", isHuman: true, spaceId: "sp_b3_j5_main" };
      if (req.authorization === `Bearer ${agentToken}`) return { ok: true, principal: "agent:helper", isHuman: false, spaceId: "sp_b3_j5_main" };
      return { ok: false };
    },
    models: fauxModels,
    defaultModel: { provider: faux.provider.id, modelId: faux.models[0]!.id },
    watchS2Assets: false,
  });
  const spawned: SpawnedWorkerHandle[] = [];
  t.after(async () => {
    for (const w of spawned.reverse()) await w.stopGraceful().catch(() => {});
    await daemon.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  const owner = new DaemonClient({ baseUrl: daemon.url, token: ownerToken });
  const { space } = await owner.createSpace({ id: "sp_b3_j5_main", name: "S2 Cross-Node Space", mountedFolders: [] });
  const { space: foreignSpace } = await owner.createSpace({ id: "sp_b3_j5_other", name: "Other Isolated Space", mountedFolders: [] });

  const directWsUrl = `${daemon.url.replace(/^http/, "ws")}/ws/nodes`;
  const pairedA = await pairNode(owner, { spaceId: space.id, nodeId: "s2_storage_a", maxEffectClass: "reversible" });
  const pairedB = await pairNode(owner, { spaceId: space.id, nodeId: "s2_compute_b", maxEffectClass: "pure_read" });
  await pairNode(owner, { spaceId: foreignSpace.id, nodeId: "foreign_secret_node", maxEffectClass: "reversible" });
  storageNodeId = pairedA.nodeId;
  computeNodeId = pairedB.nodeId;

  spawned.push(
    await spawnIsolatedWorkerProcess({
      nodeId: pairedA.nodeId,
      stateDir: storageStateA,
      identity: pairedA.identity,
      primaryIdentity: pairedA.primaryIdentity,
      transportMode: "direct_private",
      directWsUrl,
      allowedRoots: [storageDirA],
    }),
    await spawnIsolatedWorkerProcess({
      nodeId: pairedB.nodeId,
      stateDir: computeStateB,
      identity: pairedB.identity,
      primaryIdentity: pairedB.primaryIdentity,
      transportMode: "direct_private",
      directWsUrl,
      allowedRoots: [],
    }),
  );

  // Scripted S2 conversation:
  // Step 1: activate_tools(['node_catalog', 'node_dispatch', 'node_adopt_proposal'])
  // Step 2: node_catalog({}) + direct pure_read node_dispatch on Storage Node A's own local root (runs immediately, no suspension!)
  // Step 3: cross-device node_dispatch staging weekly.md from Storage A -> Compute B with writeBack -> SUSPENDS on confirmation card!
  // Step 4 (after human resumes dispatch fiber with continueRun: true): sees real completed leaseId -> calls node_adopt_proposal({ leaseId }) -> SUSPENDS on diff confirmation card!
  // Step 5 (after human resumes adopt fiber with continueRun: true): confirms write-back completed!
  let catalogResultText = "";
  let directDispatchResultText = "";
  faux.setResponses([
    () =>
      fauxAssistantMessage(
        [fauxToolCall("activate_tools", { toolNames: ["node_catalog", "node_dispatch", "node_adopt_proposal"] }, { id: "call_act_nodes" })],
        { stopReason: "toolUse" },
      ),
    () =>
      fauxAssistantMessage(
        [
          fauxToolCall("node_catalog", {}, { id: "call_node_cat" }),
          fauxToolCall(
            "node_dispatch",
            { nodeId: storageNodeId, taskKind: "directory_inventory", effectClass: "pure_read", payload: {} },
            { id: "call_node_direct_inv" },
          ),
        ],
        { stopReason: "toolUse" },
      ),
    (ctx) => {
      for (const m of ctx.messages) {
        if (m.role === "toolResult" && m.toolName === "node_catalog") {
          catalogResultText = m.content.map((c) => ("text" in c ? c.text : "")).join("");
        }
        if (m.role === "toolResult" && m.toolName === "node_dispatch") {
          directDispatchResultText = m.content.map((c) => ("text" in c ? c.text : "")).join("");
        }
      }
      return fauxAssistantMessage(
        [
          fauxToolCall(
            "node_dispatch",
            {
              nodeId: computeNodeId,
              taskKind: "transform_text_artifact",
              effectClass: "pure_read",
              spaceInput: {
                mode: "staged_version",
                sourceNodeId: storageNodeId,
                path: "weekly.md",
                expectedSha256: initialSha,
                writeBack: { mode: "replace_source" },
              },
              payload: {
                edits: [{ find: "DRAFT_BEFORE_S2", replace: "APPROVED_VIA_S2_TOOLS" }],
              },
              summary: "Stage weekly.md from Storage A to Compute B for status update",
            },
            { id: "call_node_cross_disp" },
          ),
        ],
        { stopReason: "toolUse" },
      );
    },
    (ctx) => {
      for (const m of ctx.messages) {
        if (m.role === "toolResult" && m.toolName === "node_dispatch") {
          const txt = m.content.map((c) => ("text" in c ? c.text : "")).join("");
          try {
            const parsed = JSON.parse(txt) as { proposalKind?: string; lease?: { leaseId?: string } };
            if (parsed.proposalKind === "node_dispatch" && parsed.lease?.leaseId) {
              capturedLeaseId = parsed.lease.leaseId;
            }
          } catch { /* ignore earlier result */ }
        }
      }
      return fauxAssistantMessage(
        [
          fauxToolCall(
            "node_adopt_proposal",
            { leaseId: capturedLeaseId, summary: "Write updated weekly.md back to Storage Node A" },
            { id: "call_node_adopt" },
          ),
        ],
        { stopReason: "toolUse" },
      );
    },
    () => fauxAssistantMessage([fauxText("Cross-node compute and governed write-back completed.")]),
  ]);

  const turnRes = await owner.requestJson<{
    suspendedFiberId: string | null;
    replyText: string;
  }>("POST", "/api/runtime/turn", {
    spaceId: space.id,
    prompt: "Check authorized devices, transform weekly.md on compute node, and ask me to confirm write-back.",
  });

  // Verify node_catalog isolated strictly to this Space (zero foreign_secret_node, zero key leakage) & direct pure_read ran without suspending
  assert.equal(catalogResultText.includes(storageNodeId), true);
  assert.equal(catalogResultText.includes(computeNodeId), true);
  assert.equal(catalogResultText.includes("foreign_secret_node"), false, "node_catalog MUST NOT leak other Spaces' nodes");
  assert.equal(catalogResultText.includes("ed25519PubB64"), false, "node_catalog MUST NOT expose raw public/key material");
  assert.equal(directDispatchResultText.includes("weekly.md"), true, "Direct node-local pure_read must complete inline");

  // Cross-device spaceInput paused on fiber 1 BEFORE touching or transferring weekly.md!
  assert.ok(turnRes.suspendedFiberId, "Cross-device spaceInput node_dispatch must suspend on confirmation fiber");
  const dispatchFiberId = turnRes.suspendedFiberId!;
  const dispatchFiberView = await owner.requestJson<{
    fiber: { status: string; toolName: string; nodeProposal?: { proposalKind: string; nodeId: string } };
  }>("GET", `/api/spaces/${space.id}/s2/fibers/${dispatchFiberId}`);
  assert.equal(dispatchFiberView.fiber.status, "suspended");
  assert.equal(dispatchFiberView.fiber.toolName, "node_dispatch");
  assert.equal(dispatchFiberView.fiber.nodeProposal?.proposalKind, "node_dispatch");
  assert.equal(fs.readFileSync(reportPath, "utf8"), initialReport);

  // Restricted non-human and space-scoped principals CANNOT approve cross-device original transfer fiber!
  const scopedHumanClient = new DaemonClient({ baseUrl: daemon.url, token: scopedHumanToken });
  const agentClient = new DaemonClient({ baseUrl: daemon.url, token: agentToken });
  await expectApiError(
    () => agentClient.requestJson("POST", `/api/spaces/${space.id}/s2/fibers/${dispatchFiberId}/resume`, { approved: true }),
    403,
    /SovereignGateDenied/,
  );
  await expectApiError(
    () => scopedHumanClient.requestJson("POST", `/api/spaces/${space.id}/s2/fibers/${dispatchFiberId}/resume`, { approved: true }),
    403,
    /SovereignGateDenied/,
  );

  // Owner approves dispatch fiber with continueRun: true -> runs cross-device compute -> chains into node_adopt_proposal fiber!
  const resume1 = await owner.requestJson<{
    status: string;
    continuationCompleted: boolean;
    suspendedFiberId: string | null;
    proposalKind: string;
    nodeOutcome: { ok: boolean; leaseStatus: string };
  }>("POST", `/api/spaces/${space.id}/s2/fibers/${dispatchFiberId}/resume`, {
    approved: true,
    continueRun: true,
  });
  assert.equal(resume1.status, "confirmed");
  assert.equal(resume1.proposalKind, "node_dispatch");
  assert.equal(resume1.nodeOutcome.ok, true);
  assert.equal(resume1.nodeOutcome.leaseStatus, "completed");
  assert.ok(capturedLeaseId, "Resumed S2 model step must receive real completed leaseId");
  assert.equal(resume1.continuationCompleted, true);
  assert.ok(resume1.suspendedFiberId, `S2 continuation must chain into node_adopt_proposal confirmation fiber: ${JSON.stringify(resume1)}`);
  assert.equal(fs.readFileSync(reportPath, "utf8"), initialReport, "Storage Node A file MUST remain unchanged until adopt fiber is approved");

  const adoptFiberId = resume1.suspendedFiberId!;
  const adoptFiberView = await owner.requestJson<{
    fiber: { status: string; toolName: string; unifiedDiffs: Array<{ target: string; diff: string }>; nodeProposal?: { proposalKind: string } };
  }>("GET", `/api/spaces/${space.id}/s2/fibers/${adoptFiberId}`);
  assert.equal(adoptFiberView.fiber.status, "suspended");
  assert.equal(adoptFiberView.fiber.toolName, "node_adopt_proposal");
  assert.equal(adoptFiberView.fiber.nodeProposal?.proposalKind, "node_adopt_proposal");
  assert.equal(adoptFiberView.fiber.unifiedDiffs[0]?.target, "weekly.md");
  assert.equal(adoptFiberView.fiber.unifiedDiffs[0]?.diff.includes("+Status: APPROVED_VIA_S2_TOOLS"), true);

  // Owner approves adopt fiber with continueRun: true -> commits governed Ring-0 2PC write-back on Storage Node A!
  const resume2 = await owner.requestJson<{
    status: string;
    continuationCompleted: boolean;
    replyText: string;
    proposalKind: string;
    nodeOutcome: { ok: boolean; adoption?: { status: string; storageKind: string } };
  }>("POST", `/api/spaces/${space.id}/s2/fibers/${adoptFiberId}/resume`, {
    approved: true,
    continueRun: true,
  });
  assert.equal(resume2.status, "confirmed");
  assert.equal(resume2.proposalKind, "node_adopt_proposal");
  assert.equal(resume2.nodeOutcome.ok, true);
  assert.equal(resume2.nodeOutcome.adoption?.status, "adopted");
  assert.equal(resume2.nodeOutcome.adoption?.storageKind, "storage_node");
  assert.equal(resume2.continuationCompleted, true);
  assert.equal(resume2.replyText, "Cross-node compute and governed write-back completed.");
  assert.equal(fs.readFileSync(reportPath, "utf8"), expectedFinalReport);
  S2ResumeResponseSchema.parse(resume1);
  S2ResumeResponseSchema.parse(resume2);
});

// ============================================================================
// TEST 6: fib_node_* /resume Truthful 3-Way Separation (Approval vs Execution vs Continuation)
// ============================================================================
test("P1 Journey 6: fib_node_* /resume separates approval, actual node execution, and continuation across paused manual edit (409), missing snapshot, rejection, and budget exhaustion", async (t) => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "silan-node-resume-truth-"));
  const primaryDataDir = path.join(tmpRoot, "primary-data");
  const mountDir = path.join(tmpRoot, "local-mount");
  const computeStateB = path.join(tmpRoot, "compute-b-state");
  fs.mkdirSync(mountDir, { recursive: true });

  const docPath = path.join(mountDir, "dispatch-plan.md");
  const v0 = "# Dispatch Plan\nVersion: V0_BASE\n";
  fs.writeFileSync(docPath, v0, "utf8");

  const faux = fauxProvider({
    api: "openai-responses",
    provider: "faux-node-truth",
    models: [
      {
        id: "m-node-truth",
        contextWindow: 64_000,
        maxTokens: 2048,
        cost: { input: 5, output: 15, cacheRead: 0.5, cacheWrite: 0.5 },
      },
    ],
  });
  const fauxModels = createModels();
  fauxModels.setProvider(faux.provider);

  const ownerToken = "silan_node_truth_owner_0123456789abcdef";
  const daemon = await createDaemon({
    dataDir: primaryDataDir,
    port: 0,
    authenticator: (req) =>
      req.authorization === `Bearer ${ownerToken}` ? { ok: true, principal: "owner", isHuman: true } : { ok: false },
    models: fauxModels,
    defaultModel: { provider: faux.provider.id, modelId: "m-node-truth" },
    watchS2Assets: false,
  });
  const spawned: SpawnedWorkerHandle[] = [];
  t.after(async () => {
    for (const w of spawned.reverse()) await w.stopGraceful().catch(() => {});
    await daemon.close().catch(() => {});
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  const owner = new DaemonClient({ baseUrl: daemon.url, token: ownerToken });
  const { space } = await owner.createSpace({ id: "sp_node_truth", name: "Node Resume Truth Space", mountedFolders: [mountDir] });
  const pairedB = await pairNode(owner, { spaceId: space.id, nodeId: "truth_compute_b", maxEffectClass: "pure_read" });
  spawned.push(
    await spawnIsolatedWorkerProcess({
      nodeId: pairedB.nodeId,
      stateDir: computeStateB,
      identity: pairedB.identity,
      primaryIdentity: pairedB.primaryIdentity,
      transportMode: "direct_private",
      directWsUrl: `${daemon.url.replace(/^http/, "ws")}/ws/nodes`,
      allowedRoots: [],
    }),
  );

  const suspendStagedDispatchTurn = async (expectedSha: string, convId: string): Promise<string> => {
    faux.setResponses([
      () =>
        fauxAssistantMessage(
          [fauxToolCall("activate_tools", { toolNames: ["node_dispatch"] }, { id: `act_${convId}` })],
          { stopReason: "toolUse" },
        ),
      () =>
        fauxAssistantMessage(
          [
            fauxToolCall(
              "node_dispatch",
              {
                nodeId: pairedB.nodeId,
                taskKind: "transform_text_artifact",
                effectClass: "pure_read",
                spaceInput: {
                  mode: "staged_version",
                  path: "dispatch-plan.md",
                  expectedSha256: expectedSha,
                  writeBack: { mode: "replace_source" },
                },
                payload: { edits: [{ find: "Version:", replace: "UpdatedVersion:" }] },
              },
              { id: `disp_${convId}` },
            ),
          ],
          { stopReason: "toolUse" },
        ),
    ]);
    const res = await owner.requestJson<{ suspendedFiberId: string | null }>("POST", "/api/runtime/turn", {
      spaceId: space.id,
      conversationId: convId,
      prompt: "Stage dispatch-plan.md to compute node.",
    });
    assert.ok(res.suspendedFiberId);
    return res.suspendedFiberId!;
  };

  // Case 1: Paused-period manual edit -> approved:true, continueRun:true -> 409 SourceVersionMismatch
  //         Top-level status MUST be "action_failed" (NEVER "confirmed"), twoLineReceipt MUST NOT say "无未完成步骤"!
  const fib1 = await suspendStagedDispatchTurn(sha256Hex(v0), "conv_j6_drift");
  const v1Manual = "# Dispatch Plan\nVersion: V1_MANUAL_EDIT_DURING_PAUSE\n";
  fs.writeFileSync(docPath, v1Manual, "utf8");
  let sawErrorToolResult = false;
  faux.setResponses([
    (ctx) => {
      for (const m of ctx.messages) {
        if (m.role === "toolResult" && m.toolName === "node_dispatch" && m.isError) {
          const txt = m.content.map((c) => ("text" in c ? c.text : "")).join("");
          if (txt.includes("SourceVersionMismatch")) sawErrorToolResult = true;
        }
      }
      return fauxAssistantMessage([fauxText("Detected manual edit conflict; did not dispatch stale version.")]);
    },
  ]);
  const resDriftRaw = await owner.requestJson<Record<string, unknown>>(
    "POST",
    `/api/spaces/${space.id}/s2/fibers/${fib1}/resume`,
    { approved: true, continueRun: true },
  );
  const resDrift = S2ResumeResponseSchema.parse(resDriftRaw);
  assert.equal(resDrift.status, "action_failed");
  assert.equal(resDrift.approvalStatus, "approved");
  assert.equal(resDrift.actionStatus, "failed");
  assert.equal(resDrift.actionExecuted, false);
  assert.equal((resDrift.nodeOutcome as { ok?: boolean; httpStatus?: number })?.ok, false);
  assert.equal((resDrift.nodeOutcome as { httpStatus?: number })?.httpStatus, 409);
  assert.equal(resDrift.continuationCompleted, true);
  assert.equal(sawErrorToolResult, true, "Phase 2 S2 model must receive isError=true toolResult with SourceVersionMismatch");
  assert.doesNotMatch(resDrift.twoLineReceipt!.remainingLine, /无未完成步骤/);
  assert.match(resDrift.twoLineReceipt!.actionLine, /未实际执行/);
  assert.match(resDrift.twoLineReceipt!.remainingLine, /^未完成：/);
  assert.equal(loadNodeProposalRecord(daemon.envelopeStore, space.compartmentId, fib1)?.status, "failed");
  assert.equal(fs.readFileSync(docPath, "utf8"), v1Manual);

  // Case 2: Missing snapshot on approved:true, continueRun:true -> Phase 1 still settles node proposal ("executed", NEVER left "pending")
  //         while continuationCompleted=false (ResumeSnapshotNotFound) and replayForbidden=true!
  const fib2 = await suspendStagedDispatchTurn(sha256Hex(v1Manual), "conv_j6_nosnap");
  const fib2BeforeDel = await owner.requestJson<{ fiber: { hasResumeSnapshot: boolean } }>(
    "GET",
    `/api/spaces/${space.id}/s2/fibers/${fib2}`,
  );
  assert.equal(fib2BeforeDel.fiber.hasResumeSnapshot, true);
  deleteS2ResumeSnapshot({ dataDir: primaryDataDir, compartmentId: space.compartmentId, fiberId: fib2 });
  const fib2AfterDel = await owner.requestJson<{ fiber: { hasResumeSnapshot: boolean } }>(
    "GET",
    `/api/spaces/${space.id}/s2/fibers/${fib2}`,
  );
  assert.equal(fib2AfterDel.fiber.hasResumeSnapshot, false, "GET fiber must report live hasResumeSnapshot=false once snapshot artifact is missing");
  const resNoSnapRaw = await owner.requestJson<Record<string, unknown>>(
    "POST",
    `/api/spaces/${space.id}/s2/fibers/${fib2}/resume`,
    { approved: true, continueRun: true },
  );
  const resNoSnap = S2ResumeResponseSchema.parse(resNoSnapRaw);
  assert.equal(resNoSnap.status, "confirmed");
  assert.equal(resNoSnap.approvalStatus, "approved");
  assert.equal(resNoSnap.actionStatus, "executed");
  assert.equal(resNoSnap.actionExecuted, true);
  assert.equal(resNoSnap.replayForbidden, true);
  assert.equal(resNoSnap.continuationCompleted, false);
  assert.match(String(resNoSnap.continuationError), /ResumeSnapshotNotFound/);
  assert.equal(loadNodeProposalRecord(daemon.envelopeStore, space.compartmentId, fib2)?.status, "executed");
  assert.doesNotMatch(resNoSnap.twoLineReceipt!.actionLine, /在写入前失败/);
  assert.match(resNoSnap.twoLineReceipt!.actionLine, /已批准并执行/);
  await expectApiError(
    () => owner.requestJson("POST", `/api/spaces/${space.id}/s2/fibers/${fib2}/resume`, { approved: true, continueRun: true }),
    409,
    /FiberAlreadySettled/,
  );

  // Case 3: Rejected continuation (approved:false, continueRun:true, even with missing snapshot) -> proposal status is "rejected" (NEVER "pending")
  const fib3 = await suspendStagedDispatchTurn(sha256Hex(v1Manual), "conv_j6_rej");
  deleteS2ResumeSnapshot({ dataDir: primaryDataDir, compartmentId: space.compartmentId, fiberId: fib3 });
  const resRejRaw = await owner.requestJson<Record<string, unknown>>(
    "POST",
    `/api/spaces/${space.id}/s2/fibers/${fib3}/resume`,
    { approved: false, continueRun: true, reason: "Keep local draft" },
  );
  const resRej = S2ResumeResponseSchema.parse(resRejRaw);
  assert.equal(resRej.status, "rejected");
  assert.equal(resRej.approvalStatus, "rejected");
  assert.equal(resRej.actionStatus, "not_executed");
  assert.equal(resRej.actionExecuted, false);
  assert.equal(resRej.continuationCompleted, false);
  assert.equal(loadNodeProposalRecord(daemon.envelopeStore, space.compartmentId, fib3)?.status, "rejected");

  // Case 4: Budget exhausted before Phase 2 continuation -> Phase 1 node dispatch HAS executed (actionExecuted=true, replayForbidden=true),
  //         twoLineReceipt honestly reports Phase 1 executed + Phase 2 BudgetExceededError (never falsely claims pre-write failure)
  const fib4 = await suspendStagedDispatchTurn(sha256Hex(v1Manual), "conv_j6_budget");
  const snap4 = loadS2ResumeSnapshot({
    dataDir: primaryDataDir,
    kernel: daemon.kernel,
    compartmentId: space.compartmentId,
    fiberId: fib4,
  })!;
  saveS2ResumeSnapshot({
    dataDir: primaryDataDir,
    kernel: daemon.kernel,
    snapshot: { ...snap4, maxSpendUsdPerTurn: 0.01, priorCostUsd: 0.02 },
  });
  const leasesBefore4 = (await owner.requestJson<{ leases: NodeTaskLease[] }>("GET", `/api/spaces/${space.id}/nodes/leases`)).leases.length;
  const resBudRaw = await owner.requestJson<Record<string, unknown>>(
    "POST",
    `/api/spaces/${space.id}/s2/fibers/${fib4}/resume`,
    { approved: true, continueRun: true },
  );
  const resBud = S2ResumeResponseSchema.parse(resBudRaw);
  const leasesAfter4 = (await owner.requestJson<{ leases: NodeTaskLease[] }>("GET", `/api/spaces/${space.id}/nodes/leases`)).leases.length;
  assert.equal(leasesAfter4 - leasesBefore4, 1, "Approved Phase 1 node dispatch executed before Phase 2 budget gate");
  assert.equal(resBud.status, "confirmed");
  assert.equal(resBud.actionStatus, "executed");
  assert.equal(resBud.actionExecuted, true);
  assert.equal(resBud.replayForbidden, true);
  assert.equal(resBud.continuationCompleted, false);
  assert.match(String(resBud.continuationError), /BudgetExceededError/);
  assert.match(resBud.twoLineReceipt!.actionLine, /已批准并执行/);
  assert.doesNotMatch(resBud.twoLineReceipt!.actionLine, /在写入前失败/);

  // Case 5 (F-01 peer counterexample + positive control):
  // Dispatched to real worker process (waitForResult:true, autoAdopt:false), valid expectedSha256,
  // but worker fails compute (edits[0].find = "ABSENT_KEY" -> leaseStatus="failed", result.ok=false, EditTargetNotFound).
  // Must distinguish dispatch succeeded (actionDispatched=true, replayForbidden=true) from compute failure (actionStatus="failed",
  // status="action_failed", nodeOutcome.ok=false, Phase 2 model sees isError=true, twoLineReceipt NEVER says "无未完成步骤").
  type ObservedToolMsg = { isError: boolean; text: string };
  type JsonArgs = Parameters<typeof fauxToolCall>[1];
  const suspendCustomDispatchTurn = async (opts: {
    convId: string;
    taskKind: "transform_text_artifact" | "aggregate_csv_table" | "inspect_file_artifact";
    spaceInput: JsonArgs;
    payload?: JsonArgs;
    waitForResult?: boolean;
    waitTimeoutMs?: number;
    autoAdopt?: boolean;
  }): Promise<string> => {
    faux.setResponses([
      () =>
        fauxAssistantMessage(
          [fauxToolCall("activate_tools", { toolNames: ["node_dispatch"] }, { id: `act_${opts.convId}` })],
          { stopReason: "toolUse" },
        ),
      () =>
        fauxAssistantMessage(
          [
            fauxToolCall(
              "node_dispatch",
              {
                nodeId: pairedB.nodeId,
                taskKind: opts.taskKind,
                effectClass: "pure_read",
                spaceInput: opts.spaceInput,
                ...(opts.payload ? { payload: opts.payload } : {}),
                ...(opts.waitForResult !== undefined ? { waitForResult: opts.waitForResult } : {}),
                ...(opts.waitTimeoutMs !== undefined ? { waitTimeoutMs: opts.waitTimeoutMs } : {}),
                ...(opts.autoAdopt !== undefined ? { autoAdopt: opts.autoAdopt } : {}),
              },
              { id: `disp_${opts.convId}` },
            ),
          ],
          { stopReason: "toolUse" },
        ),
    ]);
    const res = await owner.requestJson<{ suspendedFiberId: string | null }>("POST", "/api/runtime/turn", {
      spaceId: space.id,
      conversationId: opts.convId,
      prompt: `Run custom node dispatch (${opts.convId}).`,
    });
    assert.ok(res.suspendedFiberId);
    return res.suspendedFiberId!;
  };

  const leasesBefore5Fail = (await owner.requestJson<{ leases: NodeTaskLease[] }>("GET", `/api/spaces/${space.id}/nodes/leases`)).leases.length;
  const fib5Fail = await suspendCustomDispatchTurn({
    convId: "conv_j6_compute_fail",
    taskKind: "transform_text_artifact",
    spaceInput: {
      mode: "staged_version",
      path: "dispatch-plan.md",
      expectedSha256: sha256Hex(v1Manual),
      writeBack: { mode: "replace_source" },
    },
    payload: { edits: [{ find: "ABSENT_KEY", replace: "UpdatedVersion:" }] },
  });
  let modelObservedComputeFail = null as ObservedToolMsg | null;
  faux.setResponses([
    (ctx) => {
      for (const m of ctx.messages) {
        if (m.role === "toolResult" && m.toolName === "node_dispatch") {
          modelObservedComputeFail = {
            isError: Boolean(m.isError),
            text: m.content.map((c) => ("text" in c ? c.text : "")).join(""),
          };
        }
      }
      return fauxAssistantMessage([fauxText("Compute node failed because ABSENT_KEY was not found; cannot generate draft.")]);
    },
  ]);
  const res5FailRaw = await owner.requestJson<Record<string, unknown>>(
    "POST",
    `/api/spaces/${space.id}/s2/fibers/${fib5Fail}/resume`,
    { approved: true, continueRun: true },
  );
  const res5Fail = S2ResumeResponseSchema.parse(res5FailRaw);
  const leasesAfter5Fail = (await owner.requestJson<{ leases: NodeTaskLease[] }>("GET", `/api/spaces/${space.id}/nodes/leases`)).leases;
  assert.equal(leasesAfter5Fail.length - leasesBefore5Fail, 1, "Strictly one lease must be dispatched");
  assert.equal(res5Fail.status, "action_failed");
  assert.equal(res5Fail.approvalStatus, "approved");
  assert.equal(res5Fail.actionStatus, "failed");
  assert.equal(res5Fail.actionDispatched, true);
  assert.equal(res5Fail.actionExecuted, false);
  assert.equal(res5Fail.replayForbidden, true);
  assert.equal((res5Fail.nodeOutcome as { ok?: boolean; leaseStatus?: string })?.ok, false);
  assert.equal((res5Fail.nodeOutcome as { leaseStatus?: string })?.leaseStatus, "failed");
  assert.match(String(res5Fail.actionError), /EditTargetNotFound/);
  assert.equal(modelObservedComputeFail?.isError, true, "Phase 2 S2 model MUST receive isError=true on worker compute failure");
  assert.match(modelObservedComputeFail?.text ?? "", /EditTargetNotFound/);
  assert.match(modelObservedComputeFail?.text ?? "", /"doNotRedispatch":true/);
  assert.match(res5Fail.twoLineReceipt!.actionLine, /派发至计算节点，但节点操作未成功生效/);
  assert.match(res5Fail.twoLineReceipt!.remainingLine, /^未完成：/);
  assert.doesNotMatch(res5Fail.twoLineReceipt!.remainingLine, /无未完成步骤/);
  assert.equal(fs.readFileSync(docPath, "utf8"), v1Manual, "Disk file must remain untouched on failed compute");
  await expectApiError(
    () => owner.requestJson("POST", `/api/spaces/${space.id}/s2/fibers/${fib5Fail}/resume`, { approved: true, continueRun: true }),
    409,
    /FiberAlreadySettled/,
  );

  // Case 5b (Positive control): identical staged flow with matching edits[0].find = "Version:" succeeds
  const fib5Ok = await suspendStagedDispatchTurn(sha256Hex(v1Manual), "conv_j6_compute_ok");
  let modelObservedComputeOk = null as ObservedToolMsg | null;
  faux.setResponses([
    (ctx) => {
      for (const m of ctx.messages) {
        if (m.role === "toolResult" && m.toolName === "node_dispatch") {
          modelObservedComputeOk = {
            isError: Boolean(m.isError),
            text: m.content.map((c) => ("text" in c ? c.text : "")).join(""),
          };
        }
      }
      return fauxAssistantMessage([fauxText("Compute proposal ready for adoption.")]);
    },
  ]);
  const res5Ok = S2ResumeResponseSchema.parse(
    await owner.requestJson<Record<string, unknown>>(
      "POST",
      `/api/spaces/${space.id}/s2/fibers/${fib5Ok}/resume`,
      { approved: true, continueRun: true },
    ),
  );
  assert.equal(res5Ok.status, "confirmed");
  assert.equal(res5Ok.actionStatus, "executed");
  assert.equal(res5Ok.actionDispatched, true);
  assert.equal(res5Ok.actionExecuted, true);
  assert.equal(res5Ok.replayForbidden, true);
  assert.equal((res5Ok.nodeOutcome as { ok?: boolean; leaseStatus?: string })?.ok, true);
  assert.equal((res5Ok.nodeOutcome as { leaseStatus?: string })?.leaseStatus, "completed");
  assert.equal(modelObservedComputeOk?.isError, false);
  assert.equal(fs.readFileSync(docPath, "utf8"), v1Manual, "autoAdopt=false keeps local disk intact prior to explicit adopt");

  // Case 6: Async fire-and-forget (waitForResult:false -> status="dispatched", actionStatus="in_flight"),
  //         wait-timeout (waitForResult:true -> status="action_failed", actionStatus="timed_out"),
  //         and in-flight lease revocation (actionStatus="revoked").
  const fib6Async = await suspendCustomDispatchTurn({
    convId: "conv_j6_async_inflight",
    taskKind: "inspect_file_artifact",
    spaceInput: { mode: "staged_version", path: "dispatch-plan.md", expectedSha256: sha256Hex(v1Manual) },
    waitForResult: false,
  });
  faux.setResponses([() => fauxAssistantMessage([fauxText("Dispatched asynchronously; lease is in flight.")])]);
  const res6Async = S2ResumeResponseSchema.parse(
    await owner.requestJson<Record<string, unknown>>(
      "POST",
      `/api/spaces/${space.id}/s2/fibers/${fib6Async}/resume`,
      { approved: true, continueRun: true },
    ),
  );
  assert.equal(res6Async.status, "dispatched");
  assert.equal(res6Async.actionStatus, "in_flight");
  assert.equal(res6Async.actionDispatched, true);
  assert.equal(res6Async.actionExecuted, false);
  assert.equal(res6Async.replayForbidden, true);
  assert.match(res6Async.twoLineReceipt!.actionLine, /仍在途/);
  assert.match(res6Async.twoLineReceipt!.remainingLine, /^未完成：/);
  assert.doesNotMatch(res6Async.twoLineReceipt!.remainingLine, /无未完成步骤/);
  const asyncLeaseId = String(((res6Async.nodeOutcome as { lease?: { leaseId?: string } })?.lease)?.leaseId ?? "");
  assert.ok(asyncLeaseId);
  await waitForLeaseTerminal(owner, space.id, asyncLeaseId);

  // 6b & 6c: Timeout vs mid-flight revocation using a paired compute node whose queued lease has not yet returned TASK_RESULT
  const pairedSlow = await pairNode(owner, { spaceId: space.id, nodeId: "truth_slow_compute", maxEffectClass: "pure_read" });

  const suspendSlowNodeTurn = async (convId: string, waitTimeoutMs: number): Promise<string> => {
    faux.setResponses([
      () =>
        fauxAssistantMessage(
          [fauxToolCall("activate_tools", { toolNames: ["node_dispatch"] }, { id: `act_${convId}` })],
          { stopReason: "toolUse" },
        ),
      () =>
        fauxAssistantMessage(
          [
            fauxToolCall(
              "node_dispatch",
              {
                nodeId: pairedSlow.nodeId,
                taskKind: "inspect_file_artifact",
                effectClass: "pure_read",
                spaceInput: { mode: "staged_version", path: "dispatch-plan.md", expectedSha256: sha256Hex(v1Manual) },
                waitForResult: true,
                waitTimeoutMs,
              },
              { id: `disp_${convId}` },
            ),
          ],
          { stopReason: "toolUse" },
        ),
    ]);
    const r = await owner.requestJson<{ suspendedFiberId: string | null }>("POST", "/api/runtime/turn", {
      spaceId: space.id,
      conversationId: convId,
      prompt: `Dispatch to slow node (${convId}).`,
    });
    return r.suspendedFiberId!;
  };

  // 6b: Wait timeout (200ms) -> action_failed + actionStatus="timed_out" + replayForbidden=true + model sees isError=true
  const fib6Timeout = await suspendSlowNodeTurn("conv_j6_timeout", 200);
  let sawTimeoutError = false;
  faux.setResponses([
    (ctx) => {
      for (const m of ctx.messages) {
        if (m.role === "toolResult" && m.toolName === "node_dispatch" && m.isError) {
          const txt = m.content.map((c) => ("text" in c ? c.text : "")).join("");
          if (txt.includes("NodeWaitTimeout") && txt.includes('"doNotRedispatch":true')) sawTimeoutError = true;
        }
      }
      return fauxAssistantMessage([fauxText("Lease timed out while still in flight; will not re-dispatch.")]);
    },
  ]);
  const res6Timeout = S2ResumeResponseSchema.parse(
    await owner.requestJson<Record<string, unknown>>(
      "POST",
      `/api/spaces/${space.id}/s2/fibers/${fib6Timeout}/resume`,
      { approved: true, continueRun: true },
    ),
  );
  assert.equal(res6Timeout.status, "action_failed");
  assert.equal(res6Timeout.actionStatus, "timed_out");
  assert.equal(res6Timeout.actionDispatched, true);
  assert.equal(res6Timeout.actionExecuted, false);
  assert.equal(res6Timeout.replayForbidden, true);
  assert.equal(sawTimeoutError, true);
  assert.match(res6Timeout.twoLineReceipt!.actionLine, /等待节点结果超时/);
  assert.match(res6Timeout.twoLineReceipt!.remainingLine, /^未完成：.*勿重复派发/);
  assert.doesNotMatch(res6Timeout.twoLineReceipt!.remainingLine, /无未完成步骤/);

  // 6c: Lease revoked while /resume is awaiting result -> action_failed + actionStatus="revoked"
  const fib6Revoke = await suspendSlowNodeTurn("conv_j6_revoked", 5_000);
  const existingSlowLeases = new Set(
    daemon.store.nodes.listLeases({ spaceId: space.id }).filter((l) => l.nodeId === pairedSlow.nodeId).map((l) => l.leaseId),
  );
  let sawRevokedError = false;
  faux.setResponses([
    (ctx) => {
      for (const m of ctx.messages) {
        if (m.role === "toolResult" && m.toolName === "node_dispatch" && m.isError) {
          const txt = m.content.map((c) => ("text" in c ? c.text : "")).join("");
          if (txt.includes("fenced_revoked")) sawRevokedError = true;
        }
      }
      return fauxAssistantMessage([fauxText("Lease was revoked mid-flight.")]);
    },
  ]);
  const resumeRevokePromise = owner.requestJson<Record<string, unknown>>(
    "POST",
    `/api/spaces/${space.id}/s2/fibers/${fib6Revoke}/resume`,
    { approved: true, continueRun: true },
  );
  // Wait for the new lease on pairedSlow to be created, then revoke it via HTTP!
  const targetRevokeLeaseId = await waitFor(
    () => {
      const found = daemon.store.nodes
        .listLeases({ spaceId: space.id })
        .find((l) => l.nodeId === pairedSlow.nodeId && !existingSlowLeases.has(l.leaseId));
      return found ? found.leaseId : null;
    },
    { timeoutMs: 3_000, intervalMs: 15, message: "In-flight slow lease must be observable for revocation" },
  );
  await owner.requestJson("POST", `/api/nodes/${pairedSlow.nodeId}/revoke`, {});
  const res6Revoke = S2ResumeResponseSchema.parse(await resumeRevokePromise);
  assert.equal(res6Revoke.status, "action_failed");
  assert.equal(res6Revoke.actionStatus, "revoked");
  assert.equal(res6Revoke.actionDispatched, true);
  assert.equal(res6Revoke.actionExecuted, false);
  assert.equal(res6Revoke.replayForbidden, true);
  assert.equal(sawRevokedError, true);
  assert.match(res6Revoke.twoLineReceipt!.actionLine, /被撤销中止/);
  assert.doesNotMatch(res6Revoke.twoLineReceipt!.remainingLine, /无未完成步骤/);

  // Case 7: Direct node_dispatch path (node-owned mount pure_read, NO confirmation fiber)
  //         distinguishes worker failure (isError=true, computeSucceeded=false) and waitForResult=false (status="dispatched").
  const directRoState = path.join(tmpRoot, "direct-ro-state");
  const pairedDirectRo = await pairNode(owner, { spaceId: space.id, nodeId: "truth_direct_ro", maxEffectClass: "pure_read" });
  spawned.push(
    await spawnIsolatedWorkerProcess({
      nodeId: pairedDirectRo.nodeId,
      stateDir: directRoState,
      identity: pairedDirectRo.identity,
      primaryIdentity: pairedDirectRo.primaryIdentity,
      transportMode: "direct_private",
      directWsUrl: `${daemon.url.replace(/^http/, "ws")}/ws/nodes`,
      allowedRoots: [mountDir],
    }),
  );
  let directFailObs = null as ObservedToolMsg | null;
  faux.setResponses([
    () =>
      fauxAssistantMessage(
        [fauxToolCall("activate_tools", { toolNames: ["node_dispatch"] }, { id: "act_direct_fail" })],
        { stopReason: "toolUse" },
      ),
    () =>
      fauxAssistantMessage(
        [
          fauxToolCall(
            "node_dispatch",
            {
              nodeId: pairedDirectRo.nodeId,
              taskKind: "inspect_file_artifact",
              effectClass: "pure_read",
              payload: { path: "does-not-exist.md" },
              waitForResult: true,
            },
            { id: "direct_fail_call" },
          ),
        ],
        { stopReason: "toolUse" },
      ),
    (ctx) => {
      for (const m of ctx.messages) {
        if (m.role === "toolResult" && m.toolCallId === "direct_fail_call") {
          directFailObs = {
            isError: Boolean(m.isError),
            text: m.content.map((c) => ("text" in c ? c.text : "")).join(""),
          };
        }
      }
      return fauxAssistantMessage([fauxText("Direct fail check done.")]);
    },
  ]);
  const directFailTurn = await owner.requestJson<{ suspendedFiberId: string | null }>("POST", "/api/runtime/turn", {
    spaceId: space.id,
    conversationId: "conv_j6_direct_fail",
    prompt: "Run direct failing pure_read check on truth_direct_ro.",
  });
  assert.equal(directFailTurn.suspendedFiberId, null);
  assert.equal(directFailObs?.isError, true, "Direct node_dispatch worker failure MUST deliver isError=true to S2 model");
  const directFailOuter = JSON.parse(directFailObs!.text) as { ok: boolean; error: string };
  assert.equal(directFailOuter.ok, false);
  const directFailInner = JSON.parse(directFailOuter.error) as {
    dispatched: boolean;
    computeSucceeded: boolean;
    doNotRedispatch: boolean;
    leaseStatus: string;
  };
  assert.equal(directFailInner.dispatched, true);
  assert.equal(directFailInner.computeSucceeded, false);
  assert.equal(directFailInner.doNotRedispatch, true);
  assert.equal(directFailInner.leaseStatus, "failed");

  let directAsyncObs = null as ObservedToolMsg | null;
  faux.setResponses([
    () =>
      fauxAssistantMessage(
        [fauxToolCall("activate_tools", { toolNames: ["node_dispatch"] }, { id: "act_direct_async" })],
        { stopReason: "toolUse" },
      ),
    () =>
      fauxAssistantMessage(
        [
          fauxToolCall(
            "node_dispatch",
            {
              nodeId: pairedDirectRo.nodeId,
              taskKind: "inspect_file_artifact",
              effectClass: "pure_read",
              payload: { path: "dispatch-plan.md" },
              waitForResult: false,
            },
            { id: "direct_async_call" },
          ),
        ],
        { stopReason: "toolUse" },
      ),
    (ctx) => {
      for (const m of ctx.messages) {
        if (m.role === "toolResult" && m.toolCallId === "direct_async_call") {
          directAsyncObs = {
            isError: Boolean(m.isError),
            text: m.content.map((c) => ("text" in c ? c.text : "")).join(""),
          };
        }
      }
      return fauxAssistantMessage([fauxText("Direct async check done.")]);
    },
  ]);
  const directAsyncTurn = await owner.requestJson<{ suspendedFiberId: string | null }>("POST", "/api/runtime/turn", {
    spaceId: space.id,
    conversationId: "conv_j6_direct_async",
    prompt: "Run direct async pure_read check on truth_direct_ro.",
  });
  assert.equal(directAsyncTurn.suspendedFiberId, null);
  assert.equal(directAsyncObs?.isError, false);
  assert.match(directAsyncObs?.text ?? "", /"status":"dispatched"/);
  assert.match(directAsyncObs?.text ?? "", /"inFlight":true/);

  // Case 8: Nested autoAdopt:true hitting 502 AdoptionOutcomeUnknown when remote storage node drops mid-writeback
  //         -> top-level status="action_failed", actionStatus="outcome_unknown", effectState="OutcomeUnknown",
  //            replayForbidden=true, Phase 2 continuation halted (0 extra model calls), retry rejected!
  const dropStorageDir = path.join(tmpRoot, "drop-storage-root");
  const dropStorageState = path.join(tmpRoot, "drop-storage-state");
  fs.mkdirSync(dropStorageDir, { recursive: true });
  const dropFile = path.join(dropStorageDir, "remote-auto.md");
  const dropV1 = "# Auto Adopt\nState: V1_BEFORE_DROP\n";
  fs.writeFileSync(dropFile, dropV1, "utf8");

  // Loopback TCP proxy for Storage Node Drop-A so we can sever worker->primary replies right after Ring-0 prepares the write-back effect
  let severWorkerReplies = false;
  const activeProxySockets = new Set<net.Socket>();
  const dropProxy = net.createServer((clientSock) => {
    const upstreamSock = net.connect(daemon.port, "127.0.0.1");
    activeProxySockets.add(clientSock);
    activeProxySockets.add(upstreamSock);
    clientSock.on("data", (chunk) => {
      if (!severWorkerReplies && !upstreamSock.destroyed) upstreamSock.write(chunk);
    });
    upstreamSock.on("data", (chunk) => {
      if (!clientSock.destroyed) clientSock.write(chunk);
    });
    const cleanup = () => {
      clientSock.destroy();
      upstreamSock.destroy();
    };
    clientSock.on("error", cleanup);
    upstreamSock.on("error", cleanup);
    clientSock.on("close", cleanup);
    upstreamSock.on("close", cleanup);
  });
  await new Promise<void>((resolve) => dropProxy.listen(0, "127.0.0.1", () => resolve()));
  t.after(async () => {
    for (const s of activeProxySockets) s.destroy();
    await new Promise<void>((resolve) => dropProxy.close(() => resolve())).catch(() => {});
  });
  const dropProxyPort = (dropProxy.address() as net.AddressInfo).port;

  const pairedDropA = await pairNode(owner, { spaceId: space.id, nodeId: "truth_drop_storage_a", maxEffectClass: "reversible" });
  spawned.push(
    await spawnIsolatedWorkerProcess({
      nodeId: pairedDropA.nodeId,
      stateDir: dropStorageState,
      identity: pairedDropA.identity,
      primaryIdentity: pairedDropA.primaryIdentity,
      transportMode: "direct_private",
      directWsUrl: `ws://127.0.0.1:${dropProxyPort}/ws/nodes`,
      allowedRoots: [dropStorageDir],
    }),
  );

  // Trigger severWorkerReplies on the 3rd storage lease to pairedDropA:
  // (1 = fetch_versioned_source stage, 2 = fetch_versioned_source pre-flight, 3 = apply_versioned_writeback inside dispatchExternalEffect!)
  let dropStorageLeaseCount = 0;
  const origCreateLease = daemon.store.nodes.createLease.bind(daemon.store.nodes);
  daemon.store.nodes.createLease = ((input: Parameters<typeof daemon.store.nodes.createLease>[0]) => {
    const created = origCreateLease(input);
    if (input.nodeId === pairedDropA.nodeId) {
      dropStorageLeaseCount += 1;
      if (dropStorageLeaseCount === 3) {
        severWorkerReplies = true;
      }
    }
    return created;
  }) as typeof daemon.store.nodes.createLease;

  const fib8AutoUnknown = await suspendCustomDispatchTurn({
    convId: "conv_j6_autoadopt_unknown",
    taskKind: "transform_text_artifact",
    spaceInput: {
      mode: "staged_version",
      sourceNodeId: pairedDropA.nodeId,
      path: "remote-auto.md",
      expectedSha256: sha256Hex(dropV1),
      storageTimeoutMs: 500,
      writeBack: { mode: "replace_source" },
    },
    payload: { edits: [{ find: "V1_BEFORE_DROP", replace: "V2_AFTER_WRITE" }] },
    waitForResult: true,
    autoAdopt: true,
  });

  let phase2CalledOnOutcomeUnknown = false;
  faux.setResponses([
    () => {
      phase2CalledOnOutcomeUnknown = true;
      return fauxAssistantMessage([fauxText("SHOULD_NOT_RUN_WHEN_OUTCOME_UNKNOWN")]);
    },
  ]);

  const res8Unknown = S2ResumeResponseSchema.parse(
    await owner.requestJson<Record<string, unknown>>(
      "POST",
      `/api/spaces/${space.id}/s2/fibers/${fib8AutoUnknown}/resume`,
      { approved: true, continueRun: true },
    ),
  );
  daemon.store.nodes.createLease = origCreateLease;
  assert.equal(res8Unknown.status, "action_failed");
  assert.equal(res8Unknown.approvalStatus, "approved");
  assert.equal(res8Unknown.actionStatus, "outcome_unknown");
  assert.equal(res8Unknown.effectState, "OutcomeUnknown");
  assert.equal(res8Unknown.actionDispatched, true);
  assert.equal(res8Unknown.actionExecuted, false);
  assert.equal(res8Unknown.replayForbidden, true);
  assert.equal(res8Unknown.continuationCompleted, false, "Phase 2 continuation MUST halt when nested autoAdopt outcome is unknown");
  assert.equal(phase2CalledOnOutcomeUnknown, false, "Phase 2 S2 model MUST NOT run or auto-retry when write-back outcome is unknown");
  assert.match(String(res8Unknown.continuationError), /AdoptionOutcomeUnknown/);
  assert.match(res8Unknown.twoLineReceipt!.actionLine, /结果未知.*已停用自动重试/);
  assert.match(res8Unknown.twoLineReceipt!.remainingLine, /^未完成：/);
  assert.doesNotMatch(res8Unknown.twoLineReceipt!.remainingLine, /无未完成步骤/);
  assert.equal(loadNodeProposalRecord(daemon.envelopeStore, space.compartmentId, fib8AutoUnknown)?.status, "outcome_unknown");
  await expectApiError(
    () => owner.requestJson("POST", `/api/spaces/${space.id}/s2/fibers/${fib8AutoUnknown}/resume`, { approved: true, continueRun: true }),
    409,
    /FiberAlreadySettled/,
  );
});
