import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DaemonApiError, DaemonClient } from "../apps/cli/src/client.ts";
import { createDaemon } from "../apps/daemon/src/index.ts";
import {
  ExecutionNodeSchema,
  NodeTaskLeaseSchema,
  type ExecutionNode,
  type NodeTaskLease,
} from "../packages/contracts/src/index.ts";
import {
  createSandboxedArtifactTaskHandler,
  createStandbyRelayServer,
  ExecutionNodeWorker,
  generateNodeIdentityKeypair,
  NodeMonotoneStateStore,
  sealE2eeEnvelope,
  STAGED_SPACE_INPUTS_PAYLOAD_KEY,
  type ArtifactInputMode,
  type ArtifactSourceFileRef,
  type NodePublicIdentity,
  type NodeTaskDispatchPayload,
} from "../packages/ports/src/index.ts";

interface ArtifactOutput<T extends object = Record<string, unknown>> {
  taskKind: string;
  producedByNodeId: string;
  inputMode?: ArtifactInputMode;
  sourceFiles: ArtifactSourceFileRef[];
  artifact: T;
  artifactSha256: string;
  truncated: boolean;
}

interface LeaseVerification {
  status: string;
  code?: string;
  inputMode?: string;
  driftReasons?: string[];
  sources?: Array<{ slot: string; relativePath: string; mountRef: string; bytes: number; sha256: string }>;
  basedOnSources?: Array<{ slot: string; relativePath: string; mountRef: string; bytes: number; sha256: string }>;
  observedSources?: Array<{
    slot: string;
    relativePath: string;
    mountRef: string;
    expectedBytes: number;
    expectedSha256: string;
    status: string;
    currentBytes?: number;
    currentSha256?: string;
  }>;
}

interface LeaseWithResult<T extends object = Record<string, unknown>> extends NodeTaskLease {
  result?: {
    leaseId: string;
    nodeId: string;
    spaceId: string;
    fencingToken: number;
    authorityEpoch: number;
    ok: boolean;
    output: ArtifactOutput<T> | null;
    error: string | null;
    verification?: LeaseVerification;
  };
}

interface CsvArtifact {
  rowCount: number;
  columnStats: { qty: { sum: number; mean: number }; amount: { sum: number; min: number; max: number; mean: number } };
  groups: Record<string, { rowCount: number; sums: { qty: number; amount: number } }>;
}

interface StorageRootSnapshot {
  rootRealPath: string;
  rootIno: number;
  files: Array<{ relativePath: string; size: number; ino: number; mtimeMs: number; sha256: string }>;
}

const sha256Hex = (data: string | Uint8Array): string => crypto.createHash("sha256").update(data).digest("hex");

function snapshotStorageRoot(rootDir: string): StorageRootSnapshot {
  const rootRealPath = fs.realpathSync(rootDir);
  const files: StorageRootSnapshot["files"] = [];
  const walk = (absDir: string) => {
    for (const entry of fs.readdirSync(absDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(absDir, entry.name);
      const st = fs.lstatSync(full);
      if (st.isDirectory()) walk(full);
      else if (st.isFile()) {
        files.push({
          relativePath: path.relative(rootRealPath, full).split(path.sep).join("/"),
          size: st.size,
          ino: st.ino,
          mtimeMs: st.mtimeMs,
          sha256: sha256Hex(fs.readFileSync(full)),
        });
      }
    }
  };
  walk(rootRealPath);
  return { rootRealPath, rootIno: fs.lstatSync(rootRealPath).ino, files };
}

/** Verifies a node state directory contains no copied workspace files without hardcoding state-file inventory. */
function assertNoWorkspaceCopies(stateDir: string, storageSnapshot: StorageRootSnapshot): void {
  if (!fs.existsSync(stateDir)) return;
  const workspaceNames = new Set(storageSnapshot.files.map((f) => path.basename(f.relativePath)));
  const workspaceHashes = new Set(storageSnapshot.files.map((f) => f.sha256));
  const walk = (absDir: string) => {
    for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
      const full = path.join(absDir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        const raw = fs.readFileSync(full);
        assert.equal(workspaceNames.has(entry.name), false, `Unexpected workspace filename '${entry.name}' in ${stateDir}`);
        assert.equal(workspaceHashes.has(sha256Hex(raw)), false, `Unexpected workspace file digest copy in ${full}`);
        assert.equal(raw.includes(Buffer.from("ceramic_bowl", "utf8")), false, `Unexpected raw ledger bytes in ${full}`);
      }
    }
  };
  walk(stateDir);
}

async function expectApiError(fn: () => Promise<unknown>, status: number, errorPattern: RegExp): Promise<void> {
  await assert.rejects(
    fn,
    (err: unknown) => err instanceof DaemonApiError && err.status === status && errorPattern.test(err.bodyError),
  );
}

function assertLedgerComputation(
  lease: LeaseWithResult<CsvArtifact>,
  expected: {
    nodeId: string;
    sourceSha256: string;
    sourceBytes: number;
    rowCount: number;
    qtySum: number;
    amountSum: number;
    northSum: number;
    southSum: number;
  },
): ArtifactOutput<CsvArtifact> {
  assert.equal(lease.status, "completed");
  assert.equal(lease.nodeId, expected.nodeId);
  assert.equal(lease.result?.nodeId, expected.nodeId);
  assert.match(lease.resultDigestSha256 ?? "", /^[0-9a-f]{64}$/);
  const out = lease.result!.output!;
  assert.equal(out.producedByNodeId, expected.nodeId);
  assert.deepEqual(out.sourceFiles, [
    { relativePath: "ledger.csv", bytes: expected.sourceBytes, sha256: expected.sourceSha256 },
  ]);
  assert.equal(out.artifact.rowCount, expected.rowCount);
  assert.equal(out.artifact.columnStats.qty.sum, expected.qtySum);
  assert.equal(out.artifact.columnStats.amount.sum, expected.amountSum);
  assert.equal(out.artifact.groups.north?.sums.amount, expected.northSum);
  assert.equal(out.artifact.groups.south?.sums.amount, expected.southSum);
  assert.equal(out.artifactSha256, sha256Hex(JSON.stringify(out.artifact)));
  return out;
}

const LEDGER_V1 = "region,item,qty,amount\nnorth,ceramic_bowl,4,160\nsouth,linen_cloth,2,90\nnorth,wood_tray,3,135\n";
const LEDGER_V2 = "region,item,qty,amount\nnorth,ceramic_bowl,5,210\nsouth,linen_cloth,2,90\nnorth,wood_tray,3,135\nsouth,clay_pitcher,2,115\n";
const SIBLING_FILE = "quarter=autumn\nstatus=baseline\n";

/**
 * Storage-compute separation backend journey (local shared-directory simulation, NOT physical
 * distributed storage; worker `allowedRoots` are manually configured, NOT auto-scheduled).
 *
 * Uses the real daemon, E2EE node protocol, and real read-only sandboxed artifact executor with
 * zero LLM models, zero notes, and zero canvases across a controlled 3-stage sequence:
 * 1. Compute Node 1 reads v1 from an independent folder-like storage root.
 * 2. Compute Node 1 exits & is revoked; Compute Node 2 takes over under independent authorization
 *    on the UNCHANGED v1 root (same-version compute-swap control) -> identical source digest &
 *    reproducible computation, distinct node attribution & higher fencing token.
 * 3. Human edits `ledger.csv` in place to v2 -> Compute Node 2 recomputes updated digest & math
 *    while Node 1 (v1) and Node 2 (v1) historical lease records stay independent and originals
 *    remain untouched.
 * 4. Provable contract boundaries block retired Node 1 and an unauthorized sibling root.
 */
test("Storage-compute journey: folder-like Space, same-version compute handover control, human edit propagation & provable boundaries", async (t) => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "silan-storage-compute-"));
  const daemonDataDir = path.join(tmpRoot, "daemon-data");
  const storageRoot = path.join(tmpRoot, "storage-root");
  const unauthorizedRoot = path.join(tmpRoot, "unauthorized-root");
  const node1StateDir = path.join(tmpRoot, "compute-node-1-state");
  const node2StateDir = path.join(tmpRoot, "compute-node-2-state");

  fs.mkdirSync(path.join(storageRoot, "meta"), { recursive: true });
  fs.mkdirSync(unauthorizedRoot, { recursive: true });
  fs.writeFileSync(path.join(storageRoot, "ledger.csv"), LEDGER_V1, "utf8");
  fs.writeFileSync(path.join(storageRoot, "meta", "batch.txt"), SIBLING_FILE, "utf8");
  fs.writeFileSync(path.join(unauthorizedRoot, "beta-ledger.csv"), "region,item,qty,amount\nwest,cobalt_vase,7,9991\n", "utf8");

  const daemon = await createDaemon({
    dataDir: daemonDataDir,
    host: "127.0.0.1",
    port: 0,
    disableExternalHarnesses: true,
    watchS2Assets: false,
  });
  const workers: ExecutionNodeWorker[] = [];
  t.after(async () => {
    for (const w of workers) await w.close().catch(() => {});
    await daemon.close().catch(() => {});
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  const client = new DaemonClient({ baseUrl: daemon.url, token: daemon.authToken });

  const pairReadOnlyNode = async (spaceId: string, nodeId: string, stateDir: string) => {
    const tok = await client.requestJson<{ pairToken: string; primaryIdentity: NodePublicIdentity }>(
      "POST",
      "/api/nodes/pair-token",
      { allowedSpaceIds: [spaceId], capCeiling: { maxEffectClass: "pure_read", maxCostUsdPerTask: 1, maxRuntimeMs: 60_000 } },
    );
    const identity = generateNodeIdentityKeypair();
    const paired = await client.requestJson<{ node: ExecutionNode; primaryIdentity: NodePublicIdentity }>(
      "POST",
      "/api/nodes/pair",
      {
        pairToken: tok.pairToken,
        nodeId,
        name: nodeId,
        ed25519PubB64: identity.ed25519PubB64,
        x25519PubB64: identity.x25519PubB64,
        transportMode: "direct_private",
      },
    );
    const node = ExecutionNodeSchema.parse(paired.node);
    assert.equal(node.capCeiling.maxEffectClass, "pure_read");
    const stateFilePath = path.join(stateDir, "monotone.json");
    const worker = new ExecutionNodeWorker({
      nodeId,
      identity,
      primaryIdentity: paired.primaryIdentity,
      transportMode: "direct_private",
      directWsUrl: `ws://127.0.0.1:${daemon.port}/ws/nodes`,
      allowedRoots: [storageRoot],
      stateFilePath,
      heartbeatIntervalMs: 60_000,
    });
    workers.push(worker);
    await worker.connect();
    return { pairToken: tok.pairToken, identity, primaryIdentity: paired.primaryIdentity, stateFilePath, worker };
  };

  const dispatchCsvAndWait = async (
    spaceId: string,
    nodeId: string,
    csvPath: string,
  ): Promise<LeaseWithResult<CsvArtifact>> => {
    const dispatched = await client.requestJson<{ lease: unknown; delivery: string }>(
      "POST",
      `/api/spaces/${spaceId}/nodes/dispatch`,
      {
        nodeId,
        taskKind: "aggregate_csv_table",
        effectClass: "pure_read",
        payload: { path: csvPath, groupByColumn: "region" },
      },
    );
    assert.equal(dispatched.delivery, "direct_ws");
    const lease = NodeTaskLeaseSchema.parse(dispatched.lease);

    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
      const { leases } = await client.requestJson<{ leases: LeaseWithResult<CsvArtifact>[] }>(
        "GET",
        `/api/spaces/${spaceId}/nodes/leases?includeResults=true`,
      );
      const found = leases.find((l) => l.leaseId === lease.leaseId);
      if (found && (found.status === "completed" || found.status === "failed")) {
        const { result: _res, ...meta } = found;
        NodeTaskLeaseSchema.parse(meta);
        return found;
      }
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error(`Timed out waiting for lease ${lease.leaseId}`);
  };

  // 1. Folder-like Space with zero models, zero notes, zero canvases
  const { space: spaceAlpha } = await client.createSpace({ id: "sp_storage_alpha", name: "Storage Alpha", mountedFolders: [storageRoot] });
  const { space: spaceBeta } = await client.createSpace({ id: "sp_storage_beta", name: "Storage Beta", mountedFolders: [unauthorizedRoot] });
  assert.deepEqual((await client.requestJson<{ notes: unknown[] }>("GET", `/api/spaces/${spaceAlpha.id}/notes`)).notes, []);
  assert.deepEqual((await client.requestJson<{ canvases: unknown[] }>("GET", `/api/spaces/${spaceAlpha.id}/canvases`)).canvases, []);

  const v1DiskCsvSha = sha256Hex(Buffer.from(LEDGER_V1, "utf8"));
  const v1SpaceCsv = await client.requestJson<{ sha256: string; sizeBytes: number }>("GET", `/api/spaces/${spaceAlpha.id}/files/read?path=ledger.csv`);
  assert.equal(v1SpaceCsv.sha256, v1DiskCsvSha);
  const v1Snapshot = snapshotStorageRoot(storageRoot);

  // 2. Stage A — Compute Node 1 reads v1 under pure_read ceiling
  const n1 = await pairReadOnlyNode(spaceAlpha.id, "compute_node_1", node1StateDir);
  await expectApiError(
    () => client.requestJson("POST", `/api/spaces/${spaceAlpha.id}/nodes/dispatch`, {
      nodeId: "compute_node_1", taskKind: "aggregate_csv_table", effectClass: "reversible", payload: { path: "ledger.csv" },
    }),
    403,
    /NodeEffectCeilingExceeded/,
  );

  const n1V1Lease = await dispatchCsvAndWait(spaceAlpha.id, "compute_node_1", "ledger.csv");
  const n1V1Out = assertLedgerComputation(n1V1Lease, {
    nodeId: "compute_node_1",
    sourceSha256: v1DiskCsvSha,
    sourceBytes: v1SpaceCsv.sizeBytes,
    rowCount: 3,
    qtySum: 9,
    amountSum: 385,
    northSum: 295,
    southSum: 90,
  });
  assert.deepEqual(snapshotStorageRoot(storageRoot), v1Snapshot);
  assertNoWorkspaceCopies(node1StateDir, v1Snapshot);

  // 3. Compute Node 1 exits and is revoked BEFORE Node 2 takes over
  await n1.worker.close();
  const rev1 = await client.requestJson<{ node: ExecutionNode }>("POST", "/api/nodes/compute_node_1/revoke", {});
  assert.equal(ExecutionNodeSchema.parse(rev1.node).status, "revoked");

  // 4. Stage B — Same-version handover control: Compute Node 2 independently reads UNCHANGED v1
  const n2 = await pairReadOnlyNode(spaceAlpha.id, "compute_node_2", node2StateDir);
  assert.notEqual(n2.identity.pubId, n1.identity.pubId);

  const n2V1Lease = await dispatchCsvAndWait(spaceAlpha.id, "compute_node_2", "ledger.csv");
  const n2V1Out = assertLedgerComputation(n2V1Lease, {
    nodeId: "compute_node_2",
    sourceSha256: v1DiskCsvSha,
    sourceBytes: v1SpaceCsv.sizeBytes,
    rowCount: 3,
    qtySum: 9,
    amountSum: 385,
    northSum: 295,
    southSum: 90,
  });
  assert.deepEqual(n2V1Out.sourceFiles, n1V1Out.sourceFiles);
  assert.deepEqual(n2V1Out.artifact, n1V1Out.artifact);
  assert.equal(n2V1Out.artifactSha256, n1V1Out.artifactSha256);
  assert.ok(n2V1Lease.fencingToken > n1V1Lease.fencingToken);
  assert.deepEqual(snapshotStorageRoot(storageRoot), v1Snapshot);
  assertNoWorkspaceCopies(node2StateDir, v1Snapshot);

  // 5. Stage C — Human edits ledger.csv in place to v2; Compute Node 2 recomputes updated result
  fs.writeFileSync(path.join(storageRoot, "ledger.csv"), LEDGER_V2, "utf8");
  const v2DiskCsvSha = sha256Hex(Buffer.from(LEDGER_V2, "utf8"));
  assert.notEqual(v2DiskCsvSha, v1DiskCsvSha);
  const v2SpaceCsv = await client.requestJson<{ sha256: string; sizeBytes: number }>("GET", `/api/spaces/${spaceAlpha.id}/files/read?path=ledger.csv`);
  assert.equal(v2SpaceCsv.sha256, v2DiskCsvSha);

  const v2Snapshot = snapshotStorageRoot(storageRoot);
  assert.equal(v2Snapshot.rootIno, v1Snapshot.rootIno);
  assert.equal(
    v2Snapshot.files.find((f) => f.relativePath === "ledger.csv")?.ino,
    v1Snapshot.files.find((f) => f.relativePath === "ledger.csv")?.ino,
  );

  const n2V2Lease = await dispatchCsvAndWait(spaceAlpha.id, "compute_node_2", "ledger.csv");
  const n2V2Out = assertLedgerComputation(n2V2Lease, {
    nodeId: "compute_node_2",
    sourceSha256: v2DiskCsvSha,
    sourceBytes: v2SpaceCsv.sizeBytes,
    rowCount: 4,
    qtySum: 12,
    amountSum: 550,
    northSum: 345,
    southSum: 205,
  });
  assert.equal(n2V2Out.artifact.columnStats.amount.mean, 137.5);
  assert.notEqual(n2V2Out.artifactSha256, n2V1Out.artifactSha256);
  assert.notEqual(n2V2Lease.resultDigestSha256, n2V1Lease.resultDigestSha256);
  assert.ok(n2V2Lease.fencingToken > n2V1Lease.fencingToken);
  assert.deepEqual(snapshotStorageRoot(storageRoot), v2Snapshot);
  assertNoWorkspaceCopies(node2StateDir, v2Snapshot);

  // Independent monotone watermarks, active roster, preserved 3-record version/node history, still 0 notes/canvases
  const wm1 = new NodeMonotoneStateStore({ filePath: n1.stateFilePath }).getWatermarks(n1.primaryIdentity.pubId);
  const wm2 = new NodeMonotoneStateStore({ filePath: n2.stateFilePath }).getWatermarks(n2.primaryIdentity.pubId);
  assert.ok(wm1 && wm2 && wm2.minAcceptedFencingToken > wm1.minAcceptedFencingToken);

  const activeNodes = (await client.requestJson<{ nodes: ExecutionNode[] }>("GET", `/api/nodes?spaceId=${spaceAlpha.id}`)).nodes;
  assert.deepEqual(activeNodes.map((n) => n.id), ["compute_node_2"]);

  const allLeases = (await client.requestJson<{ leases: LeaseWithResult<CsvArtifact>[] }>("GET", `/api/spaces/${spaceAlpha.id}/nodes/leases?includeResults=true`)).leases;
  const byId = new Map(allLeases.map((l) => [l.leaseId, l]));
  assert.equal(byId.get(n1V1Lease.leaseId)?.nodeId, "compute_node_1");
  assert.equal(byId.get(n1V1Lease.leaseId)?.result?.output?.sourceFiles[0]?.sha256, v1DiskCsvSha);
  assert.equal(byId.get(n1V1Lease.leaseId)?.result?.output?.artifact.columnStats.amount.sum, 385);
  assert.equal(byId.get(n2V1Lease.leaseId)?.nodeId, "compute_node_2");
  assert.equal(byId.get(n2V1Lease.leaseId)?.result?.output?.sourceFiles[0]?.sha256, v1DiskCsvSha);
  assert.equal(byId.get(n2V1Lease.leaseId)?.result?.output?.artifact.columnStats.amount.sum, 385);
  assert.equal(byId.get(n2V2Lease.leaseId)?.nodeId, "compute_node_2");
  assert.equal(byId.get(n2V2Lease.leaseId)?.result?.output?.sourceFiles[0]?.sha256, v2DiskCsvSha);
  assert.equal(byId.get(n2V2Lease.leaseId)?.result?.output?.artifact.columnStats.amount.sum, 550);

  assert.deepEqual((await client.requestJson<{ notes: unknown[] }>("GET", `/api/spaces/${spaceAlpha.id}/notes`)).notes, []);
  assert.deepEqual((await client.requestJson<{ canvases: unknown[] }>("GET", `/api/spaces/${spaceAlpha.id}/canvases`)).canvases, []);

  // 6. Retired Node 1 boundaries: cannot dispatch, reconnect, re-pair, or submit results
  await expectApiError(
    () => client.requestJson("POST", `/api/spaces/${spaceAlpha.id}/nodes/dispatch`, {
      nodeId: "compute_node_1", taskKind: "aggregate_csv_table", effectClass: "pure_read", payload: { path: "ledger.csv" },
    }),
    409,
    /NodeNotActive/,
  );

  const staleWorker1 = new ExecutionNodeWorker({
    nodeId: "compute_node_1",
    identity: n1.identity,
    primaryIdentity: n1.primaryIdentity,
    transportMode: "direct_private",
    directWsUrl: `ws://127.0.0.1:${daemon.port}/ws/nodes`,
    allowedRoots: [storageRoot],
    stateFilePath: n1.stateFilePath,
    heartbeatIntervalMs: 60_000,
  });
  workers.push(staleWorker1);
  await assert.rejects(() => staleWorker1.connect(), /403/);
  await staleWorker1.close();

  await expectApiError(
    () => client.requestJson("POST", "/api/nodes/pair", {
      pairToken: n1.pairToken,
      nodeId: "compute_node_1_replay",
      name: "Replayed Token Node",
      ed25519PubB64: generateNodeIdentityKeypair().ed25519PubB64,
      x25519PubB64: generateNodeIdentityKeypair().x25519PubB64,
      transportMode: "direct_private",
    }),
    409,
    /PairingTokenAlreadyUsed/,
  );

  const lateNode1Env = sealE2eeEnvelope({
    sender: n1.identity,
    recipient: n1.primaryIdentity,
    msgType: "TASK_RESULT",
    leaseId: n1V1Lease.leaseId,
    fencingToken: n1V1Lease.fencingToken,
    authorityEpoch: n1V1Lease.authorityEpoch,
    seqNo: 99,
    expiresAtMs: Date.now() + 60_000,
    payload: { ok: true, output: { forged: true } },
  });
  await expectApiError(
    () => client.requestJson("POST", `/api/spaces/${spaceAlpha.id}/nodes/leases/${n1V1Lease.leaseId}/submit`, { envelope: lateNode1Env }),
    409,
    /StaleFencingToken/,
  );

  // 7. Unauthorized storage root & unauthorized Space boundaries fail closed
  const outsideAbs = await dispatchCsvAndWait(spaceAlpha.id, "compute_node_2", path.join(unauthorizedRoot, "beta-ledger.csv"));
  assert.equal(outsideAbs.status, "failed");
  assert.equal(outsideAbs.result?.ok, false);
  assert.equal(outsideAbs.result?.output, null);
  assert.match(outsideAbs.result?.error ?? "", /PathOutsideAllowedRoots/);
  assert.equal(JSON.stringify(outsideAbs).includes("cobalt_vase"), false);
  assert.equal(JSON.stringify(outsideAbs).includes("9991"), false);

  const outsideTrav = await dispatchCsvAndWait(spaceAlpha.id, "compute_node_2", "../unauthorized-root/beta-ledger.csv");
  assert.equal(outsideTrav.status, "failed");
  assert.equal(outsideTrav.result?.ok, false);
  assert.equal(outsideTrav.result?.output, null);
  assert.match(outsideTrav.result?.error ?? "", /PathTraversalDenied/);
  assert.equal(JSON.stringify(outsideTrav).includes("cobalt_vase"), false);
  assert.equal(JSON.stringify(outsideTrav).includes("9991"), false);

  await expectApiError(
    () => client.requestJson("POST", `/api/spaces/${spaceBeta.id}/nodes/dispatch`, {
      nodeId: "compute_node_2", taskKind: "aggregate_csv_table", effectClass: "pure_read", payload: { path: "beta-ledger.csv" },
    }),
    403,
    /NodeNotAuthorizedForSpace/,
  );
  await expectApiError(
    () => client.requestJson("GET", `/api/spaces/${spaceAlpha.id}/files/read?path=${encodeURIComponent(path.join(unauthorizedRoot, "beta-ledger.csv"))}`),
    403,
    /PathOutsideMount/,
  );

  // Unmounting storageRoot from Space Alpha closes Space folder reads immediately (remote node
  // `allowedRoots` is worker-local today and is revoked via `/api/nodes/:id/revoke`, not `mountedFolders`).
  await client.updateSpace(spaceAlpha.id, { mountedFolders: [] });
  await expectApiError(
    () => client.requestJson("GET", `/api/spaces/${spaceAlpha.id}/files/read?path=ledger.csv`),
    400,
    /NoMountedFolders/,
  );
});

const DECOY_LEDGER = "region,item,qty,amount\nwest,decoy_gold,99,99999\n";
const SECONDARY_LEDGER = "region,item,qty,amount\neast,stone_jar,4,260\n";
const NODE_EXCLUSIVE_CSV = "region,item,qty,amount\neast,kiln_tile,6,420\n";
const DRAFT_V1 = "# Winter Issue\n\nPaper: matte\nProof: Friday\n";
const DRAFT_V2 = "# Winter Issue\n\nPaper: matte\nProof: Monday\nNotes: keep cover bleed\n";
const LEDGER_V3 = "region,item,qty,amount\nnorth,ceramic_bowl,6,260\nsouth,linen_cloth,2,90\n";

interface PairedNodeHandle {
  nodeId: string;
  identity: ReturnType<typeof generateNodeIdentityKeypair>;
  primaryIdentity: NodePublicIdentity;
}

async function pairTestNode(
  client: DaemonClient,
  opts: {
    spaceId: string;
    nodeId: string;
    transportMode?: "direct_private" | "standby_relay";
    relayUrl?: string;
    maxEffectClass?: "pure_read" | "reversible";
  },
): Promise<PairedNodeHandle> {
  const mode = opts.transportMode ?? "direct_private";
  const tok = await client.requestJson<{ pairToken: string; primaryIdentity: NodePublicIdentity }>(
    "POST",
    "/api/nodes/pair-token",
    {
      allowedSpaceIds: [opts.spaceId],
      ...(opts.relayUrl ? { localAllowlist: [opts.relayUrl] } : {}),
      capCeiling: { maxEffectClass: opts.maxEffectClass ?? "pure_read", maxCostUsdPerTask: 1, maxRuntimeMs: 60_000 },
    },
  );
  const identity = generateNodeIdentityKeypair();
  await client.requestJson("POST", "/api/nodes/pair", {
    pairToken: tok.pairToken,
    nodeId: opts.nodeId,
    name: opts.nodeId,
    ed25519PubB64: identity.ed25519PubB64,
    x25519PubB64: identity.x25519PubB64,
    transportMode: mode,
    ...(opts.relayUrl ? { relayUrl: opts.relayUrl } : {}),
  });
  return { nodeId: opts.nodeId, identity, primaryIdentity: tok.primaryIdentity };
}

async function dispatchNodeTask(
  client: DaemonClient,
  spaceId: string,
  body: Record<string, unknown>,
): Promise<{
  lease: NodeTaskLease;
  delivery: string;
  stagedInput?: { inputMode: string; sources: Array<{ slot: string; relativePath: string; mountRef: string; bytes: number; sha256: string }> };
}> {
  return client.requestJson("POST", `/api/spaces/${spaceId}/nodes/dispatch`, body);
}

async function waitForLeaseStatus<T extends object = Record<string, unknown>>(
  client: DaemonClient,
  spaceId: string,
  leaseId: string,
  terminalStatuses: ReadonlySet<string> = new Set(["completed", "failed", "fenced_revoked", "expired"]),
): Promise<LeaseWithResult<T>> {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const { leases } = await client.requestJson<{ leases: LeaseWithResult<T>[] }>(
      "GET",
      `/api/spaces/${spaceId}/nodes/leases?includeResults=true`,
    );
    const found = leases.find((l) => l.leaseId === leaseId);
    if (found && terminalStatuses.has(found.status)) {
      const { result: _res, ...meta } = found;
      NodeTaskLeaseSchema.parse(meta);
      return found;
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`Timed out waiting for lease ${leaseId}`);
}

function makeHonestCsvOutput(nodeId: string, relativePath: string, bytes: number, sha256: string, artifact: Record<string, unknown> = { rowCount: 1 }) {
  return {
    taskKind: "aggregate_csv_table",
    producedByNodeId: nodeId,
    producedAtMs: Date.now(),
    inputMode: "staged_space_version",
    sourceFiles: [{ relativePath, bytes, sha256 }],
    artifact,
    artifactSha256: sha256Hex(JSON.stringify(artifact)),
    truncated: false,
  };
}

function submitSealedResult(
  client: DaemonClient,
  spaceId: string,
  lease: Pick<NodeTaskLease, "leaseId" | "fencingToken" | "authorityEpoch">,
  node: PairedNodeHandle,
  payload: Record<string, unknown>,
  seqNo = 1,
) {
  const envelope = sealE2eeEnvelope({
    sender: node.identity,
    recipient: node.primaryIdentity,
    msgType: "TASK_RESULT",
    leaseId: lease.leaseId,
    fencingToken: lease.fencingToken,
    authorityEpoch: lease.authorityEpoch,
    seqNo,
    expiresAtMs: Date.now() + 60_000,
    payload,
  });
  return client.requestJson("POST", `/api/spaces/${spaceId}/nodes/leases/${lease.leaseId}/submit`, { envelope });
}

/**
 * Storage-compute separation (single-host / loopback simulation — NOT physical cross-network):
 * - Mountless compute nodes (`allowedRoots` omitted / `[]`) compute purely in memory on primary-staged versions.
 * - Cross-device disclosure (`spaceInput`) requires unrestricted human authority + explicit version pin
 *   BEFORE any source file read or lease creation, while legacy non-staged tasks keep space-scoped/agent compatibility.
 * - Verifies minimal input scope, blind relay 0-plaintext, decoy local-root control vs B3 preservation,
 *   egress firewall / sensitivity blocks, and Node Forget purge of encrypted input-binding metadata.
 */
test("Storage-compute separation: mountless staged inputs, cross-device disclosure authority & independent-root controls", async (t) => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "silan-mountless-sc-"));
  const daemonDataDir = path.join(tmpRoot, "daemon-data");
  const storageRootA = path.join(tmpRoot, "storage-root-a");
  const decoyComputeRootB = path.join(tmpRoot, "decoy-compute-root-b");
  const unauthorizedRoot = path.join(tmpRoot, "unauthorized-root");
  const nodeB1StateDir = path.join(tmpRoot, "mountless-b1-state");
  const nodeB2StateDir = path.join(tmpRoot, "mountless-b2-state");
  const nodeCStateDir = path.join(tmpRoot, "control-c-state");

  fs.mkdirSync(path.join(storageRootA, "meta"), { recursive: true });
  fs.mkdirSync(path.join(storageRootA, "secrets"), { recursive: true });
  fs.mkdirSync(decoyComputeRootB, { recursive: true });
  fs.mkdirSync(unauthorizedRoot, { recursive: true });
  fs.writeFileSync(path.join(storageRootA, "ledger.csv"), LEDGER_V1, "utf8");
  fs.writeFileSync(path.join(storageRootA, "meta", "batch.txt"), SIBLING_FILE, "utf8");
  fs.writeFileSync(path.join(storageRootA, "draft-v1.md"), DRAFT_V1, "utf8");
  fs.writeFileSync(path.join(storageRootA, "draft-v2.md"), DRAFT_V2, "utf8");
  fs.writeFileSync(path.join(storageRootA, "secrets", "local.key"), "LOCAL_ONLY_KEY_DO_NOT_STAGE", "utf8");
  fs.writeFileSync(path.join(storageRootA, "binary-sample.bin"), Buffer.from([0x00, 0xff, 0xfe, 0x41]));
  fs.writeFileSync(path.join(unauthorizedRoot, "beta-ledger.csv"), "region,item,qty,amount\nwest,cobalt_vase,7,9991\n", "utf8");
  fs.symlinkSync(path.join(unauthorizedRoot, "beta-ledger.csv"), path.join(storageRootA, "escape-link.csv"));
  fs.writeFileSync(path.join(decoyComputeRootB, "ledger.csv"), DECOY_LEDGER, "utf8");
  fs.writeFileSync(path.join(decoyComputeRootB, "node-c-exclusive.csv"), NODE_EXCLUSIVE_CSV, "utf8");

  const ownerToken = "silan-sc-owner-0123456789abcdef";
  const scopedHumanToken = "silan-sc-scoped-0123456789abcdef";
  const agentToken = "silan-sc-agent-0123456789abcdef";
  const relay = await createStandbyRelayServer({ host: "127.0.0.1", port: 0 });
  const daemon = await createDaemon({
    dataDir: daemonDataDir,
    host: "127.0.0.1",
    port: 0,
    disableExternalHarnesses: true,
    watchS2Assets: false,
    authenticator: (req) => {
      if (req.authorization === `Bearer ${ownerToken}`) return { ok: true, principal: "owner", isHuman: true };
      if (req.authorization === `Bearer ${scopedHumanToken}`) return { ok: true, principal: "scoped_human", isHuman: true, spaceId: "sp_mountless_a" };
      if (req.authorization === `Bearer ${agentToken}`) return { ok: true, principal: "space_agent", isHuman: false, spaceId: "sp_mountless_a" };
      return { ok: false };
    },
  });
  const workers: ExecutionNodeWorker[] = [];
  t.after(async () => {
    for (const w of workers) await w.close().catch(() => {});
    await daemon.close().catch(() => {});
    await relay.close().catch(() => {});
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  const owner = new DaemonClient({ baseUrl: daemon.url, token: ownerToken });
  const scopedHuman = new DaemonClient({ baseUrl: daemon.url, token: scopedHumanToken });
  const spaceAgent = new DaemonClient({ baseUrl: daemon.url, token: agentToken });

  const { space: spaceAlpha } = await owner.createSpace({ id: "sp_mountless_a", name: "Storage Alpha", mountedFolders: [storageRootA] });
  const { space: spaceBeta } = await owner.createSpace({ id: "sp_mountless_b", name: "Storage Beta", mountedFolders: [unauthorizedRoot] });

  const spaceVaultSecret = "SPACE_ALPHA_VAULT_SECRET_77441122";
  await owner.requestJson("POST", "/api/secrets", { name: "alpha_export_guard", spaceId: spaceAlpha.id, kind: "token", value: spaceVaultSecret });
  const secretCsv = `region,item,qty,amount\nnorth,${spaceVaultSecret},1,50\n`;
  fs.writeFileSync(path.join(storageRootA, "secret-ledger.csv"), secretCsv, "utf8");

  const v1Sha = sha256Hex(Buffer.from(LEDGER_V1, "utf8"));
  const v1Bytes = Buffer.byteLength(LEDGER_V1, "utf8");
  const secretCsvSha = sha256Hex(Buffer.from(secretCsv, "utf8"));
  const v1Snapshot = snapshotStorageRoot(storageRootA);

  // Pair Mountless B1 (direct_ws, zero allowedRoots)
  const b1 = await pairTestNode(owner, { spaceId: spaceAlpha.id, nodeId: "mountless_b1" });
  const observedPayloads: NodeTaskDispatchPayload[] = [];
  const b1Handler = createSandboxedArtifactTaskHandler({ allowedRoots: [], allowMountlessStagedInputs: true, nodeId: b1.nodeId });
  const workerB1 = new ExecutionNodeWorker({
    nodeId: b1.nodeId,
    identity: b1.identity,
    primaryIdentity: b1.primaryIdentity,
    transportMode: "direct_private",
    directWsUrl: `ws://127.0.0.1:${daemon.port}/ws/nodes`,
    stateFilePath: path.join(nodeB1StateDir, "monotone.json"),
    heartbeatIntervalMs: 60_000,
    taskHandler: async (task, ctx) => { observedPayloads.push(task); return b1Handler(task, ctx); },
  });
  workers.push(workerB1);
  await workerB1.connect();

  // 1. Disclosure authority gate: agent & space-scoped human CANNOT stage Space originals (rejected BEFORE file read / lease creation)
  const countLeases = async () => (await owner.requestJson<{ leases: unknown[] }>("GET", `/api/spaces/${spaceAlpha.id}/nodes/leases`)).leases.length;
  for (const [label, restrictedClient] of [["agent", spaceAgent], ["scoped_human", scopedHuman]] as const) {
    // Valid file + valid version pin still denied 403 SovereignGateDenied
    await expectApiError(
      () => dispatchNodeTask(restrictedClient, spaceAlpha.id, {
        nodeId: b1.nodeId, taskKind: "aggregate_csv_table", effectClass: "pure_read",
        payload: { groupByColumn: "region", spaceInput: { mode: "staged_version", path: "ledger.csv", expectedSha256: v1Sha } },
      }),
      403,
      /SovereignGateDenied/,
    );
    // Missing/nonexistent file & missing version pin ALSO fail with 403 SovereignGateDenied (proves gate runs before disk/schema probes)
    await expectApiError(
      () => dispatchNodeTask(restrictedClient, spaceAlpha.id, {
        nodeId: "nonexistent_node", taskKind: "aggregate_csv_table", effectClass: "pure_read",
        payload: { spaceInput: { mode: "staged_version", path: "does-not-exist.csv" } },
      }),
      403,
      /SovereignGateDenied/,
    );
    assert.equal(await countLeases(), 0, `${label} spaceInput denial must allocate 0 leases`);
  }
  // Even unrestricted human MUST explicitly pin expectedSha256 (missing pin fails before file read or lease creation)
  await expectApiError(
    () => dispatchNodeTask(owner, spaceAlpha.id, {
      nodeId: b1.nodeId, taskKind: "aggregate_csv_table", effectClass: "pure_read",
      payload: { spaceInput: { mode: "staged_version", path: "ledger.csv" } },
    }),
    400,
    /InvalidSpaceInput/,
  );
  assert.equal(await countLeases(), 0);

  // 2. Mountless node fails closed on un-staged file path; succeeds on owner-staged versioned input (minimal wire scope)
  const rawLocal = await dispatchNodeTask(owner, spaceAlpha.id, {
    nodeId: b1.nodeId, taskKind: "aggregate_csv_table", effectClass: "pure_read", payload: { path: "ledger.csv" },
  });
  const rawLocalDone = await waitForLeaseStatus(owner, spaceAlpha.id, rawLocal.lease.leaseId);
  assert.equal(rawLocalDone.status, "failed");
  assert.match(rawLocalDone.result?.error ?? "", /MountlessNodeRequiresStagedInput/);

  const dispB1 = await dispatchNodeTask(owner, spaceAlpha.id, {
    nodeId: b1.nodeId, taskKind: "aggregate_csv_table", effectClass: "pure_read",
    payload: { groupByColumn: "region", spaceInput: { mode: "staged_version", path: "ledger.csv", expectedSha256: v1Sha } },
  });
  assert.equal(dispB1.delivery, "direct_ws");
  assert.deepEqual(dispB1.stagedInput, {
    inputMode: "staged_space_version",
    sources: [{ slot: "path", relativePath: "ledger.csv", mountRef: "mnt_0", bytes: v1Bytes, sha256: v1Sha }],
  });
  assert.equal(JSON.stringify(dispB1).includes(storageRootA), false);

  const doneB1 = await waitForLeaseStatus<CsvArtifact>(owner, spaceAlpha.id, dispB1.lease.leaseId);
  const outB1 = assertLedgerComputation(doneB1, {
    nodeId: b1.nodeId, sourceSha256: v1Sha, sourceBytes: v1Bytes, rowCount: 3, qtySum: 9, amountSum: 385, northSum: 295, southSum: 90,
  });
  assert.equal(outB1.inputMode, "staged_space_version");
  assert.equal(doneB1.result?.verification?.status, "verified_current");

  const wireStr = JSON.stringify(observedPayloads[observedPayloads.length - 1]);
  assert.equal(wireStr.includes(storageRootA), false, "Wire payload must never expose host absolute path");
  assert.equal(wireStr.includes("quarter=autumn"), false, "Sibling meta/batch.txt must never leave Primary");
  assert.equal(wireStr.includes("LOCAL_ONLY_KEY"), false);
  assert.equal(wireStr.includes(spaceVaultSecret), false);
  assert.deepEqual(snapshotStorageRoot(storageRootA), v1Snapshot);
  assertNoWorkspaceCopies(nodeB1StateDir, v1Snapshot);

  // 3. Two-file staged diff_files on mountless node
  const dispDiff = await dispatchNodeTask(owner, spaceAlpha.id, {
    nodeId: b1.nodeId, taskKind: "diff_files", effectClass: "pure_read",
    payload: {
      spaceInput: {
        mode: "staged_version",
        leftPath: "draft-v1.md", expectedLeftSha256: sha256Hex(Buffer.from(DRAFT_V1, "utf8")),
        rightPath: "draft-v2.md", expectedRightSha256: sha256Hex(Buffer.from(DRAFT_V2, "utf8")),
      },
    },
  });
  const doneDiff = await waitForLeaseStatus<{ addedLines: number; removedLines: number; unifiedDiff: string }>(owner, spaceAlpha.id, dispDiff.lease.leaseId);
  assert.equal(doneDiff.status, "completed");
  assert.equal(doneDiff.result?.verification?.status, "verified_current");
  assert.equal(doneDiff.result?.output?.artifact.addedLines, 2);
  assert.ok(doneDiff.result?.output?.artifact.unifiedDiff.includes("Monday"));

  // 4. Revoke B1 -> handover to default mountless B2 over blind standby relay (0 plaintext in relay)
  await workerB1.close();
  await owner.requestJson("POST", `/api/nodes/${b1.nodeId}/revoke`, {});

  const b2 = await pairTestNode(owner, { spaceId: spaceAlpha.id, nodeId: "mountless_b2", transportMode: "standby_relay", relayUrl: relay.url });
  const dispB2 = await dispatchNodeTask(owner, spaceAlpha.id, {
    nodeId: b2.nodeId, taskKind: "aggregate_csv_table", effectClass: "pure_read",
    payload: { groupByColumn: "region", spaceInput: { mode: "staged_version", path: "ledger.csv", expectedSha256: v1Sha } },
  });
  assert.equal(dispB2.delivery, "standby_relay");
  assert.equal(JSON.stringify(relay.inspectOpaqueQueues()).includes("ceramic_bowl"), false);

  const workerB2 = new ExecutionNodeWorker({
    nodeId: b2.nodeId, identity: b2.identity, primaryIdentity: b2.primaryIdentity,
    transportMode: "standby_relay", relayWsUrl: relay.wsUrl, allowedRoots: [],
    stateFilePath: path.join(nodeB2StateDir, "monotone.json"), heartbeatIntervalMs: 60_000,
  });
  workers.push(workerB2);
  await workerB2.connect();

  const doneB2 = await waitForLeaseStatus<CsvArtifact>(owner, spaceAlpha.id, dispB2.lease.leaseId);
  const outB2 = assertLedgerComputation(doneB2, {
    nodeId: b2.nodeId, sourceSha256: v1Sha, sourceBytes: v1Bytes, rowCount: 3, qtySum: 9, amountSum: 385, northSum: 295, southSum: 90,
  });
  assert.equal(outB2.artifactSha256, outB1.artifactSha256);
  assert.ok(doneB2.fencingToken > doneB1.fencingToken);
  assert.equal(JSON.stringify(relay.inspectOpaqueQueues()).includes("ceramic_bowl"), false);
  assertNoWorkspaceCopies(nodeB2StateDir, v1Snapshot);

  // 5. Independent local-root control (Node C has decoy ledger.csv=99999 + B3 exclusive file) + non-staged compatibility
  const cNode = await pairTestNode(owner, { spaceId: spaceAlpha.id, nodeId: "control_node_c" });
  const workerC = new ExecutionNodeWorker({
    nodeId: cNode.nodeId, identity: cNode.identity, primaryIdentity: cNode.primaryIdentity,
    transportMode: "direct_private", directWsUrl: `ws://127.0.0.1:${daemon.port}/ws/nodes`,
    allowedRoots: [decoyComputeRootB], stateFilePath: path.join(nodeCStateDir, "monotone.json"), heartbeatIntervalMs: 60_000,
  });
  workers.push(workerC);
  await workerC.connect();

  const dispCStaged = await dispatchNodeTask(owner, spaceAlpha.id, {
    nodeId: cNode.nodeId, taskKind: "aggregate_csv_table", effectClass: "pure_read",
    payload: { groupByColumn: "region", spaceInput: { mode: "staged_version", path: "ledger.csv", expectedSha256: v1Sha } },
  });
  const doneCStaged = await waitForLeaseStatus<CsvArtifact>(owner, spaceAlpha.id, dispCStaged.lease.leaseId);
  assertLedgerComputation(doneCStaged, {
    nodeId: cNode.nodeId, sourceSha256: v1Sha, sourceBytes: v1Bytes, rowCount: 3, qtySum: 9, amountSum: 385, northSum: 295, southSum: 90,
  });
  assert.equal(JSON.stringify(doneCStaged).includes("decoy_gold"), false);

  // Legacy non-staged tasks (without spaceInput) remain compatible for space-scoped human & agent principals
  for (const caller of [scopedHuman, spaceAgent] as const) {
    const dispB3 = await dispatchNodeTask(caller, spaceAlpha.id, {
      nodeId: cNode.nodeId, taskKind: "aggregate_csv_table", effectClass: "pure_read",
      payload: { path: "node-c-exclusive.csv", groupByColumn: "region" },
    });
    const doneB3 = await waitForLeaseStatus<CsvArtifact>(owner, spaceAlpha.id, dispB3.lease.leaseId);
    assert.equal(doneB3.status, "completed");
    assert.equal(doneB3.result?.output?.inputMode, "local_allowed_root");
    assert.equal(doneB3.result?.output?.artifact.columnStats.amount.sum, 420);
  }

  // 6. Fail-closed dispatch boundaries (zero dangling leases) + Node Forget binding cleanup
  const leaseCountBeforeNeg = await countLeases();
  const pin = "0".repeat(64);
  const rejectCases: ReadonlyArray<[string, Record<string, unknown>, number, RegExp]> = [
    [spaceAlpha.id, { nodeId: b2.nodeId, taskKind: "aggregate_csv_table", effectClass: "pure_read", payload: { spaceInput: { mode: "staged_version", path: "ledger.csv", expectedSha256: pin } } }, 409, /SourceVersionMismatch/],
    [spaceAlpha.id, { nodeId: b2.nodeId, taskKind: "aggregate_csv_table", effectClass: "pure_read", payload: { spaceInput: { mode: "staged_version", path: "secret-ledger.csv", expectedSha256: secretCsvSha } } }, 422, /SecretLeakBlocked/],
    [spaceAlpha.id, { nodeId: b2.nodeId, taskKind: "inspect_file_artifact", effectClass: "pure_read", payload: { spaceInput: { mode: "staged_version", path: "secrets/local.key", expectedSha256: pin } } }, 403, /SensitivePathDenied/],
    [spaceAlpha.id, { nodeId: b2.nodeId, taskKind: "aggregate_csv_table", effectClass: "pure_read", payload: { spaceInput: { mode: "staged_version", path: "escape-link.csv", expectedSha256: pin } } }, 403, /SymlinkEscapeDenied/],
    [spaceAlpha.id, { nodeId: b2.nodeId, taskKind: "aggregate_csv_table", effectClass: "pure_read", payload: { spaceInput: { mode: "staged_version", path: "../unauthorized-root/beta-ledger.csv", expectedSha256: pin } } }, 403, /PathTraversalDenied/],
    [spaceAlpha.id, { nodeId: b2.nodeId, taskKind: "aggregate_csv_table", effectClass: "pure_read", payload: { spaceInput: { mode: "staged_version", path: path.join(unauthorizedRoot, "beta-ledger.csv"), expectedSha256: pin } } }, 403, /PathOutsideMountDenied/],
    [spaceAlpha.id, { nodeId: b2.nodeId, taskKind: "inspect_file_artifact", effectClass: "pure_read", payload: { spaceInput: { mode: "staged_version", path: "binary-sample.bin", expectedSha256: pin } } }, 422, /UnsupportedNonUtf8Source/],
    [spaceAlpha.id, { nodeId: b2.nodeId, taskKind: "directory_inventory", effectClass: "pure_read", payload: { spaceInput: { mode: "staged_version", path: "ledger.csv", expectedSha256: v1Sha } } }, 400, /UnsupportedStagedTaskKind/],
    [spaceAlpha.id, { nodeId: b2.nodeId, taskKind: "aggregate_csv_table", effectClass: "pure_read", payload: { [STAGED_SPACE_INPUTS_PAYLOAD_KEY]: { version: 1, files: [] } } }, 400, /ReservedPayloadField/],
    [spaceAlpha.id, { nodeId: b2.nodeId, taskKind: "aggregate_csv_table", effectClass: "pure_read", payload: { path: "ledger.csv", spaceInput: { mode: "staged_version", path: "ledger.csv", expectedSha256: v1Sha } } }, 400, /ConflictingTaskPath/],
    [spaceBeta.id, { nodeId: b2.nodeId, taskKind: "aggregate_csv_table", effectClass: "pure_read", payload: { spaceInput: { mode: "staged_version", path: "beta-ledger.csv", expectedSha256: pin } } }, 403, /NodeNotAuthorizedForSpace/],
  ];
  for (const [sid, body, status, rx] of rejectCases) {
    await expectApiError(() => dispatchNodeTask(owner, sid, body), status, rx);
  }
  assert.equal(await countLeases(), leaseCountBeforeNeg);

  const b1BindingPath = path.join(daemonDataDir, "artifacts", spaceAlpha.compartmentId, "nodes", `${dispB1.lease.leaseId}.input-binding.enc.json`);
  assert.equal(fs.existsSync(b1BindingPath), true);
  await owner.requestJson("DELETE", `/api/nodes/${b1.nodeId}`);
  assert.equal(fs.existsSync(b1BindingPath), false);
  assert.equal(fs.existsSync(path.join(daemonDataDir, "artifacts", spaceAlpha.compartmentId, "nodes", `${dispB1.lease.leaseId}.enc.json`)), false);
});

/**
 * Source-version & lease verification hardening under mid-flight mutation, daemon restart,
 * unmount, deletion, multi-mount offline non-substitution, forgery, revocation, reassignment & duplicates.
 */
test("Storage-compute verification: mid-flight drift, restart persistence, offline non-substitution, forgery & revocation interception", async (t) => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "silan-sc-verify-"));
  const daemonDataDir = path.join(tmpRoot, "daemon-data");
  const storageRootA = path.join(tmpRoot, "storage-root-a");
  const storageRootAOfflineBackup = path.join(tmpRoot, "storage-root-a-offline");
  const storageRootSecondary = path.join(tmpRoot, "storage-root-secondary");

  fs.mkdirSync(storageRootA, { recursive: true });
  fs.mkdirSync(storageRootSecondary, { recursive: true });
  fs.writeFileSync(path.join(storageRootA, "ledger.csv"), LEDGER_V1, "utf8");
  fs.writeFileSync(path.join(storageRootSecondary, "ledger.csv"), SECONDARY_LEDGER, "utf8");

  const fixedToken = "silan-sc-verify-admin-0123456789abcdef";
  let daemon = await createDaemon({ dataDir: daemonDataDir, host: "127.0.0.1", port: 0, authToken: fixedToken, disableExternalHarnesses: true, watchS2Assets: false });
  let client = new DaemonClient({ baseUrl: daemon.url, token: fixedToken });
  const workers: ExecutionNodeWorker[] = [];
  t.after(async () => {
    for (const w of workers) await w.close().catch(() => {});
    await daemon.close().catch(() => {});
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  const { space } = await client.createSpace({ id: "sp_verify_sc", name: "Verify SC", mountedFolders: [storageRootA] });
  const v1Sha = sha256Hex(Buffer.from(LEDGER_V1, "utf8"));
  const nRevCap = await pairTestNode(client, { spaceId: space.id, nodeId: "node_rev_cap", maxEffectClass: "reversible" });

  await expectApiError(
    () => dispatchNodeTask(client, space.id, {
      nodeId: nRevCap.nodeId, taskKind: "aggregate_csv_table", effectClass: "reversible",
      payload: { spaceInput: { mode: "staged_version", path: "ledger.csv", expectedSha256: v1Sha } },
    }),
    403,
    /StagedInputRequiresPureRead/,
  );

  // 1. Mid-flight edit (v1 -> v2) while mountless worker computes v1 -> intercepted (409 StaleSourceVersion)
  const nSlow = await pairTestNode(client, { spaceId: space.id, nodeId: "node_slow_drift" });
  const realHandler = createSandboxedArtifactTaskHandler({ allowedRoots: [], allowMountlessStagedInputs: true, nodeId: nSlow.nodeId });
  let releaseGate!: () => void;
  let computedGate!: () => void;
  let holdNext = true;
  const computedPromise = new Promise<void>((r) => { computedGate = r; });
  const releasePromise = new Promise<void>((r) => { releaseGate = r; });
  const slowWorker = new ExecutionNodeWorker({
    nodeId: nSlow.nodeId, identity: nSlow.identity, primaryIdentity: nSlow.primaryIdentity,
    transportMode: "direct_private", directWsUrl: `ws://127.0.0.1:${daemon.port}/ws/nodes`, heartbeatIntervalMs: 60_000,
    taskHandler: async (task, ctx) => {
      const out = await realHandler(task, ctx);
      if (holdNext) {
        holdNext = false;
        computedGate();
        await Promise.race([releasePromise, new Promise<void>((r) => ctx.signal.addEventListener("abort", () => r(), { once: true }))]);
      }
      return out;
    },
  });
  workers.push(slowWorker);
  await slowWorker.connect();

  const dispV1 = await dispatchNodeTask(client, space.id, {
    nodeId: nSlow.nodeId, taskKind: "aggregate_csv_table", effectClass: "pure_read",
    payload: { groupByColumn: "region", spaceInput: { mode: "staged_version", path: "ledger.csv", expectedSha256: v1Sha } },
  });
  await computedPromise;
  fs.writeFileSync(path.join(storageRootA, "ledger.csv"), LEDGER_V2, "utf8");
  const v2Sha = sha256Hex(Buffer.from(LEDGER_V2, "utf8"));
  const v2Bytes = Buffer.byteLength(LEDGER_V2, "utf8");
  const v2Snap = snapshotStorageRoot(storageRootA);

  releaseGate();
  const interceptedV1 = await waitForLeaseStatus<CsvArtifact>(client, space.id, dispV1.lease.leaseId);
  assert.equal(interceptedV1.status, "fenced_revoked");
  assert.equal(interceptedV1.resultDigestSha256, null);
  assert.equal(interceptedV1.result?.output, null);
  assert.match(interceptedV1.result?.error ?? "", /StaleSourceVersion/);
  assert.deepEqual(interceptedV1.result?.verification?.driftReasons, ["source_modified"]);
  assert.equal(interceptedV1.result?.verification?.observedSources?.[0]?.currentSha256, v2Sha);
  assert.deepEqual(snapshotStorageRoot(storageRootA), v2Snap);

  const eventsRes = await client.requestJson<{ events: Array<{ type: string; entityId: string; payload: Record<string, unknown> }> }>("GET", "/api/events?afterCursor=0&limit=200");
  assert.ok(eventsRes.events.some((e) => e.type === "node.lease_revoked" && e.entityId === dispV1.lease.leaseId && e.payload.reason === "StaleSourceVersion"));

  // Fresh v2 dispatch succeeds; duplicate delivery rejected (409 StaleFencingToken)
  const dispV2 = await dispatchNodeTask(client, space.id, {
    nodeId: nSlow.nodeId, taskKind: "aggregate_csv_table", effectClass: "pure_read",
    payload: { groupByColumn: "region", spaceInput: { mode: "staged_version", path: "ledger.csv", expectedSha256: v2Sha } },
  });
  const completedV2 = await waitForLeaseStatus<CsvArtifact>(client, space.id, dispV2.lease.leaseId);
  assertLedgerComputation(completedV2, {
    nodeId: nSlow.nodeId, sourceSha256: v2Sha, sourceBytes: v2Bytes, rowCount: 4, qtySum: 12, amountSum: 550, northSum: 345, southSum: 205,
  });
  await expectApiError(() => submitSealedResult(client, space.id, dispV2.lease, nSlow, { ok: true, output: completedV2.result!.output }, 99), 409, /StaleFencingToken/);

  // 2. Forged / tampered artifacts intercepted on Primary (never adopted)
  const submitMutatedOffline = async (
    mutate: (honest: Record<string, unknown>) => Record<string, unknown>,
    expectedRx: RegExp,
    expectedStatus: "failed" | "fenced_revoked",
    beforeSubmit?: () => Promise<void> | void,
  ): Promise<LeaseWithResult> => {
    const liveBuf = fs.readFileSync(path.join(storageRootA, "ledger.csv"));
    const liveSha = sha256Hex(liveBuf);
    const d = await dispatchNodeTask(client, space.id, {
      nodeId: nRevCap.nodeId, taskKind: "aggregate_csv_table", effectClass: "pure_read",
      payload: { spaceInput: { mode: "staged_version", path: "ledger.csv", expectedSha256: liveSha } },
    });
    assert.equal(d.delivery, "queued_offline");
    const honest = makeHonestCsvOutput(nRevCap.nodeId, "ledger.csv", liveBuf.byteLength, liveSha);
    if (beforeSubmit) await beforeSubmit();
    await expectApiError(() => submitSealedResult(client, space.id, d.lease, nRevCap, { ok: true, output: mutate(honest) }), 409, expectedRx);
    const checked = await waitForLeaseStatus(client, space.id, d.lease.leaseId);
    assert.equal(checked.status, expectedStatus);
    assert.equal(checked.resultDigestSha256, null);
    assert.equal(checked.result?.output, null);
    return checked;
  };

  for (const [mutate, rx] of [
    [(h: Record<string, unknown>) => ({ ...h, artifactSha256: "f".repeat(64) }), /ArtifactVerificationFailed/],
    [(h: Record<string, unknown>) => ({ ...h, producedByNodeId: nSlow.nodeId }), /ArtifactVerificationFailed/],
    [(h: Record<string, unknown>) => ({ ...h, inputMode: "local_allowed_root" }), /ArtifactVerificationFailed/],
    [(h: Record<string, unknown>) => ({ ...h, sourceFiles: [{ relativePath: "ledger.csv", bytes: 10, sha256: sha256Hex(DECOY_LEDGER) }] }), /SourceVersionMismatch/],
  ] as const) {
    await submitMutatedOffline(mutate, rx, "failed");
  }

  // 3. Reassignment (`reassignLeaseId`) fences displaced lease
  const dispOld = await dispatchNodeTask(client, space.id, {
    nodeId: nRevCap.nodeId, taskKind: "aggregate_csv_table", effectClass: "pure_read",
    payload: { spaceInput: { mode: "staged_version", path: "ledger.csv", expectedSha256: v2Sha } },
  });
  const dispReassigned = await dispatchNodeTask(client, space.id, {
    nodeId: nSlow.nodeId, taskKind: "aggregate_csv_table", effectClass: "pure_read", reassignLeaseId: dispOld.lease.leaseId,
    payload: { groupByColumn: "region", spaceInput: { mode: "staged_version", path: "ledger.csv", expectedSha256: v2Sha } },
  });
  assert.ok(dispReassigned.lease.fencingToken > dispOld.lease.fencingToken);
  assert.equal((await waitForLeaseStatus(client, space.id, dispReassigned.lease.leaseId)).status, "completed");
  await expectApiError(
    () => submitSealedResult(client, space.id, dispOld.lease, nRevCap, { ok: true, output: makeHonestCsvOutput(nRevCap.nodeId, "ledger.csv", v2Bytes, v2Sha) }),
    409,
    /StaleFencingToken/,
  );

  // 4. Encrypted StagedLeaseInputBinding survives DAEMON RESTART and still intercepts mid-flight v2 -> v3 edit
  const dispRestart = await dispatchNodeTask(client, space.id, {
    nodeId: nRevCap.nodeId, taskKind: "aggregate_csv_table", effectClass: "pure_read",
    payload: { spaceInput: { mode: "staged_version", path: "ledger.csv", expectedSha256: v2Sha } },
  });
  await slowWorker.close();
  await daemon.close();

  fs.writeFileSync(path.join(storageRootA, "ledger.csv"), LEDGER_V3, "utf8");
  const v3Sha = sha256Hex(Buffer.from(LEDGER_V3, "utf8"));
  const v3Bytes = Buffer.byteLength(LEDGER_V3, "utf8");

  daemon = await createDaemon({ dataDir: daemonDataDir, host: "127.0.0.1", port: 0, authToken: fixedToken, disableExternalHarnesses: true, watchS2Assets: false });
  client = new DaemonClient({ baseUrl: daemon.url, token: fixedToken });
  await expectApiError(
    () => submitSealedResult(client, space.id, dispRestart.lease, nRevCap, { ok: true, output: makeHonestCsvOutput(nRevCap.nodeId, "ledger.csv", v2Bytes, v2Sha) }),
    409,
    /StaleSourceVersion/,
  );
  assert.equal((await waitForLeaseStatus(client, space.id, dispRestart.lease.leaseId)).result?.verification?.observedSources?.[0]?.currentSha256, v3Sha);

  // 5. Multi-mount offline storage root non-substitution proof (J5 #4)
  await client.updateSpace(space.id, { mountedFolders: [storageRootA, storageRootSecondary] });
  await expectApiError(
    () => dispatchNodeTask(client, space.id, {
      nodeId: nRevCap.nodeId, taskKind: "aggregate_csv_table", effectClass: "pure_read",
      payload: { spaceInput: { mode: "staged_version", path: "ledger.csv", expectedSha256: v3Sha } },
    }),
    400,
    /AmbiguousRelativePath/,
  );

  const dispBeforeOffline = await dispatchNodeTask(client, space.id, {
    nodeId: nRevCap.nodeId, taskKind: "aggregate_csv_table", effectClass: "pure_read",
    payload: { spaceInput: { mode: "staged_version", path: "ledger.csv", mountIndex: 0, expectedSha256: v3Sha } },
  });
  fs.renameSync(storageRootA, storageRootAOfflineBackup);
  try {
    for (const spaceInput of [
      { mode: "staged_version", path: "ledger.csv", mountIndex: 0, expectedSha256: v3Sha },
      { mode: "staged_version", path: path.join(storageRootA, "ledger.csv"), expectedSha256: v3Sha },
    ]) {
      await expectApiError(
        () => dispatchNodeTask(client, space.id, { nodeId: nRevCap.nodeId, taskKind: "aggregate_csv_table", effectClass: "pure_read", payload: { spaceInput } }),
        503,
        /StorageRootOffline/,
      );
    }
    const secSha = sha256Hex(Buffer.from(SECONDARY_LEDGER, "utf8"));
    const dispOnlineSec = await dispatchNodeTask(client, space.id, {
      nodeId: nRevCap.nodeId, taskKind: "aggregate_csv_table", effectClass: "pure_read",
      payload: { spaceInput: { mode: "staged_version", path: "ledger.csv", mountIndex: 1, expectedSha256: secSha } },
    });
    assert.equal(dispOnlineSec.stagedInput?.sources[0]?.mountRef, "mnt_1");

    await expectApiError(
      () => submitSealedResult(client, space.id, dispBeforeOffline.lease, nRevCap, { ok: true, output: makeHonestCsvOutput(nRevCap.nodeId, "ledger.csv", v3Bytes, v3Sha) }),
      409,
      /StaleSourceVersion/,
    );
    assert.deepEqual((await waitForLeaseStatus(client, space.id, dispBeforeOffline.lease.leaseId)).result?.verification?.driftReasons, ["storage_root_offline"]);
  } finally {
    fs.renameSync(storageRootAOfflineBackup, storageRootA);
  }

  // 6. Mid-flight unmount + deletion interception & post-unmount dispatch block
  await client.updateSpace(space.id, { mountedFolders: [storageRootA] });
  const unmountChecked = await submitMutatedOffline((h) => h, /StaleSourceVersion/, "fenced_revoked", () => client.updateSpace(space.id, { mountedFolders: [] }).then(() => {}));
  assert.deepEqual(unmountChecked.result?.verification?.driftReasons, ["source_unmounted"]);
  await expectApiError(
    () => dispatchNodeTask(client, space.id, { nodeId: nRevCap.nodeId, taskKind: "aggregate_csv_table", effectClass: "pure_read", payload: { spaceInput: { mode: "staged_version", path: "ledger.csv", expectedSha256: v3Sha } } }),
    409,
    /NoMountedFolders/,
  );

  await client.updateSpace(space.id, { mountedFolders: [storageRootA] });
  fs.writeFileSync(path.join(storageRootA, "ephemeral.csv"), LEDGER_V1, "utf8");
  const dispDel = await dispatchNodeTask(client, space.id, {
    nodeId: nRevCap.nodeId, taskKind: "aggregate_csv_table", effectClass: "pure_read",
    payload: { spaceInput: { mode: "staged_version", path: "ephemeral.csv", expectedSha256: v1Sha } },
  });
  fs.unlinkSync(path.join(storageRootA, "ephemeral.csv"));
  await expectApiError(
    () => submitSealedResult(client, space.id, dispDel.lease, nRevCap, { ok: true, output: makeHonestCsvOutput(nRevCap.nodeId, "ephemeral.csv", Buffer.byteLength(LEDGER_V1, "utf8"), v1Sha) }),
    409,
    /StaleSourceVersion/,
  );
  assert.deepEqual((await waitForLeaseStatus(client, space.id, dispDel.lease.leaseId)).result?.verification?.driftReasons, ["source_deleted"]);

  // 7. Worker-side staged envelope tamper checks + EmptyAllowedRoots preservation + Node revoke interception
  assert.throws(() => createSandboxedArtifactTaskHandler({ allowedRoots: [] }), /EmptyAllowedRoots/);
  const mountlessOnly = createSandboxedArtifactTaskHandler({ allowedRoots: [], allowMountlessStagedInputs: true, nodeId: "n_unit" });
  const baseCtx = { nodeId: "n_unit", leaseId: "l_unit", fencingToken: 7, authorityEpoch: 2, signal: new AbortController().signal, emitChunk: () => {} };
  for (const [taskKind, fencingToken, file, rx] of [
    ["aggregate_csv_table", 7, { slot: "path" as const, relativePath: "ledger.csv", bytes: 5, sha256: "a".repeat(64), content: "a,b\n1" }, /StagedInputDigestMismatch/],
    ["aggregate_csv_table", 6, { slot: "path" as const, relativePath: "ledger.csv", bytes: Buffer.byteLength(LEDGER_V1, "utf8"), sha256: v1Sha, content: LEDGER_V1 }, /StagedInputBindingMismatch/],
    ["directory_inventory", 7, { slot: "path" as const, relativePath: "ledger.csv", bytes: Buffer.byteLength(LEDGER_V1, "utf8"), sha256: v1Sha, content: LEDGER_V1 }, /UnsupportedStagedTaskKind/],
  ] as const) {
    await assert.rejects(
      () => mountlessOnly({
        leaseId: "l_unit", spaceId: space.id, taskKind, effectClass: "pure_read", leaseExpiresAtMs: Date.now() + 60_000, maxRuntimeMs: 60_000,
        payload: { [STAGED_SPACE_INPUTS_PAYLOAD_KEY]: { version: 1, spaceId: space.id, leaseId: "l_unit", fencingToken, authorityEpoch: 2, files: [file] } },
      }, baseCtx),
      rx,
    );
  }

  const dispRev = await dispatchNodeTask(client, space.id, {
    nodeId: nRevCap.nodeId, taskKind: "aggregate_csv_table", effectClass: "pure_read",
    payload: { spaceInput: { mode: "staged_version", path: "ledger.csv", expectedSha256: v3Sha } },
  });
  await client.requestJson("POST", `/api/nodes/${nRevCap.nodeId}/revoke`, {});
  await expectApiError(
    () => submitSealedResult(client, space.id, dispRev.lease, nRevCap, { ok: true, output: makeHonestCsvOutput(nRevCap.nodeId, "ledger.csv", v3Bytes, v3Sha) }),
    409,
    /StaleFencingToken/,
  );
});
