import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import {
  generateNodeIdentityKeypair,
  sealE2eeEnvelope,
  type NodeIdentityKeypair,
  type NodePublicIdentity,
} from "../../packages/ports/src/nodes/e2ee-envelope.ts";
import { NodeMonotoneStateStore } from "../../packages/ports/src/nodes/node-monotone-state.ts";
import { ExecutionNodeWorker } from "../../packages/ports/src/nodes/node-worker.ts";
import {
  createStandbyRelayServer,
  type StandbyRelayHandle,
} from "../../packages/ports/src/relay/standby-relay.ts";

interface ManagedNode {
  nodeId: string;
  identity: NodeIdentityKeypair;
  stateDir: string;
  stateFilePath: string;
  allowedRoots?: string[];
  worker: ExecutionNodeWorker | null;
}

type RunnerCommand =
  | { id: number; cmd: "env_info" }
  | { id: number; cmd: "start_relay"; bindHost: string }
  | { id: number; cmd: "inspect_relay"; canaries: string[] }
  | { id: number; cmd: "create_decoy" }
  | { id: number; cmd: "prepare_j5_storage" }
  | { id: number; cmd: "read_j5_file"; relativePath: string }
  | { id: number; cmd: "edit_j5_report"; newContent: string }
  | { id: number; cmd: "create_node"; nodeId: string }
  | {
      id: number;
      cmd: "connect_node";
      nodeId: string;
      primaryIdentity: NodePublicIdentity;
      transportMode: "direct_private" | "standby_relay";
      directWsUrl?: string;
      relayWsUrl?: string;
      allowedRoots?: string[];
    }
  | { id: number; cmd: "close_node"; nodeId: string }
  | { id: number; cmd: "get_node_status"; nodeId: string }
  | {
      id: number;
      cmd: "probe_direct_reconnect";
      nodeId: string;
      primaryIdentity: NodePublicIdentity;
      directWsUrl: string;
    }
  | {
      id: number;
      cmd: "audit_remote_state";
      primaryPubId: string;
      nodeIds?: string[];
      forbiddenFilenames: string[];
      forbiddenSha256s: string[];
      forbiddenMarkers: string[];
    }
  | {
      id: number;
      cmd: "seal_late_result";
      nodeId: string;
      primaryIdentity: NodePublicIdentity;
      leaseId: string;
      fencingToken: number;
      authorityEpoch: number;
      seqNo: number;
      output?: Record<string, unknown>;
    }
  | { id: number; cmd: "shutdown" };

const sha256Hex = (data: string | Uint8Array): string => crypto.createHash("sha256").update(data).digest("hex");

function isPrivateRfc1918Ipv4(ip: string): boolean {
  const parts = ip.split(".").map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b] = parts as [number, number, number, number];
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

function readBootId(): string {
  try {
    return fs.readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
  } catch {
    return "";
  }
}

function inspectPortBinding(port: number): string[] {
  try {
    const out = execFileSync("ss", ["-ltnH"], { encoding: "utf8" });
    return out
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.includes(`:${port} `) || line.endsWith(`:${port}`));
  } catch {
    return [];
  }
}

function checkNoWorkspaceCopies(
  dir: string,
  forbiddenFilenames: ReadonlySet<string>,
  forbiddenSha256s: ReadonlySet<string>,
  forbiddenMarkers: readonly string[],
): { ok: boolean; violation: string | null } {
  if (!fs.existsSync(dir)) return { ok: true, violation: null };
  const walk = (absDir: string): string | null => {
    for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
      const full = path.join(absDir, entry.name);
      if (entry.isDirectory()) {
        const sub = walk(full);
        if (sub) return sub;
      } else if (entry.isFile()) {
        const raw = fs.readFileSync(full);
        if (forbiddenFilenames.has(entry.name)) return `unexpected workspace filename '${entry.name}' in ${absDir}`;
        if (forbiddenSha256s.has(sha256Hex(raw))) return `unexpected workspace digest copy in ${full}`;
        for (const marker of forbiddenMarkers) {
          if (marker && raw.includes(Buffer.from(marker, "utf8"))) {
            return `unexpected workspace content marker in ${full}`;
          }
        }
      }
    }
    return null;
  };
  const violation = walk(dir);
  return { ok: violation === null, violation };
}

const workDir = path.resolve(process.argv[2] ?? process.cwd());
const j5StorageRoot = path.join(workDir, "remote-j5-storage");
const nodes = new Map<string, ManagedNode>();
let relay: StandbyRelayHandle | null = null;
let decoyPath = "";
let decoyCanary = "";

const watchdog = setTimeout(() => {
  void cleanupAndExit(124);
}, 5 * 60_000);
watchdog.unref?.();

async function cleanupAndExit(code: number): Promise<never> {
  clearTimeout(watchdog);
  for (const n of nodes.values()) {
    await n.worker?.close().catch(() => {});
    n.worker = null;
  }
  await relay?.close().catch(() => {});
  relay = null;
  process.exit(code);
}

process.on("SIGTERM", () => void cleanupAndExit(0));
process.on("SIGINT", () => void cleanupAndExit(0));

async function handleCommand(req: RunnerCommand): Promise<Record<string, unknown>> {
  switch (req.cmd) {
    case "env_info": {
      const sshConn = process.env.SSH_CONNECTION ?? "";
      const parts = sshConn.trim().split(/\s+/);
      return {
        hostname: os.hostname(),
        platform: process.platform,
        arch: process.arch,
        release: os.release(),
        nodeVersion: process.version,
        bootId: readBootId(),
        user: os.userInfo().username,
        uid: process.getuid?.() ?? -1,
        pid: process.pid,
        workDir,
        sshClientIp: parts[0] ?? null,
        sshServerIp: parts[2] ?? null,
        sshConnectionPresent: Boolean(sshConn.trim()),
      };
    }

    case "start_relay": {
      if (!isPrivateRfc1918Ipv4(req.bindHost)) {
        throw new Error(`RefusedNonPrivateBindHost: '${req.bindHost}' is not an RFC1918 private address`);
      }
      if (relay) await relay.close();
      relay = await createStandbyRelayServer({ host: req.bindHost, port: 0 });
      return {
        host: relay.host,
        port: relay.port,
        url: relay.url,
        wsUrl: relay.wsUrl,
        ssBindings: inspectPortBinding(relay.port),
      };
    }

    case "inspect_relay": {
      if (!relay) return { active: false };
      const dump = JSON.stringify(relay.inspectOpaqueQueues());
      const leaked = req.canaries.filter((c) => c.length > 0 && dump.includes(c));
      return {
        active: true,
        status: relay.getStatus(),
        leakedCanaries: leaked,
      };
    }

    case "create_decoy": {
      const decoyDir = path.join(workDir, "remote-decoy");
      fs.mkdirSync(decoyDir, { recursive: true, mode: 0o700 });
      decoyCanary = `REMOTE_DECOY_${crypto.randomBytes(6).toString("hex")}`;
      decoyPath = path.join(decoyDir, "decoy.csv");
      fs.writeFileSync(decoyPath, `region,item,qty,amount\nwest,${decoyCanary},9,8888\n`, "utf8");
      return { decoyPath, decoyCanary };
    }

    case "prepare_j5_storage": {
      const j5Nonce = crypto.randomBytes(6).toString("hex");
      const q1 = crypto.randomInt(2, 8);
      const a1 = crypto.randomInt(120, 310);
      const q2 = crypto.randomInt(2, 8);
      const a2 = crypto.randomInt(75, 220);
      const q3 = crypto.randomInt(2, 8);
      const a3 = crypto.randomInt(95, 260);
      const sku1 = `remote_sku_n1_${j5Nonce}`;
      const sku2 = `remote_sku_s1_${j5Nonce}`;
      const sku3 = `remote_sku_n2_${j5Nonce}`;
      const stageV1Marker = `J5_STAGE_V1_${j5Nonce}`;

      fs.mkdirSync(path.join(j5StorageRoot, "notes"), { recursive: true, mode: 0o700 });
      const salesCsv = [
        "region,item,qty,amount",
        `north,${sku1},${q1},${a1}`,
        `south,${sku2},${q2},${a2}`,
        `north,${sku3},${q3},${a3}`,
        "",
      ].join("\n");
      const salesPath = path.join(j5StorageRoot, "exclusive-sales.csv");
      fs.writeFileSync(salesPath, salesCsv, "utf8");

      const reportV1 = [
        "# Remote Field Report",
        `Stage: ${stageV1Marker}`,
        `RunNonce: ${j5Nonce}`,
        "Observations: 3 verified remote entries",
        "",
      ].join("\n");
      const reportPath = path.join(j5StorageRoot, "notes", "field-report.md");
      fs.writeFileSync(reportPath, reportV1, "utf8");

      return {
        storageRoot: j5StorageRoot,
        j5Nonce,
        stageV1Marker,
        exclusiveSalesPath: salesPath,
        exclusiveSalesTruth: {
          sha256: sha256Hex(Buffer.from(salesCsv, "utf8")),
          sizeBytes: Buffer.byteLength(salesCsv, "utf8"),
          ino: fs.lstatSync(salesPath).ino,
          rowCount: 3,
          qtySum: q1 + q2 + q3,
          amountSum: a1 + a2 + a3,
          northSum: a1 + a3,
          southSum: a2,
        },
        reportPath,
        reportV1: {
          content: reportV1,
          sha256: sha256Hex(Buffer.from(reportV1, "utf8")),
          sizeBytes: Buffer.byteLength(reportV1, "utf8"),
          ino: fs.lstatSync(reportPath).ino,
        },
        canaries: [j5Nonce, sku1, sku2, sku3, stageV1Marker],
      };
    }

    case "read_j5_file": {
      const target = path.resolve(j5StorageRoot, req.relativePath);
      if (!target.startsWith(`${path.resolve(j5StorageRoot)}${path.sep}`)) {
        throw new Error(`InvalidJ5RelativePath: ${req.relativePath}`);
      }
      if (!fs.existsSync(target)) return { existed: false, content: null, sha256: null, sizeBytes: 0 };
      const raw = fs.readFileSync(target);
      return {
        existed: true,
        content: raw.toString("utf8"),
        sha256: sha256Hex(raw),
        sizeBytes: raw.byteLength,
        ino: fs.lstatSync(target).ino,
      };
    }

    case "edit_j5_report": {
      const reportPath = path.join(j5StorageRoot, "notes", "field-report.md");
      fs.writeFileSync(reportPath, req.newContent, "utf8");
      const buf = Buffer.from(req.newContent, "utf8");
      return {
        content: req.newContent,
        sha256: sha256Hex(buf),
        sizeBytes: buf.byteLength,
        ino: fs.lstatSync(reportPath).ino,
      };
    }

    case "create_node": {
      const identity = generateNodeIdentityKeypair();
      const stateDir = path.join(workDir, `state-${req.nodeId}`);
      const stateFilePath = path.join(stateDir, "monotone.json");
      nodes.set(req.nodeId, { nodeId: req.nodeId, identity, stateDir, stateFilePath, worker: null });
      // Ephemeral private keys NEVER leave the remote host; return public identity only.
      return {
        nodeId: req.nodeId,
        publicIdentity: {
          pubId: identity.pubId,
          ed25519PubB64: identity.ed25519PubB64,
          x25519PubB64: identity.x25519PubB64,
        },
        stateFilePath,
      };
    }

    case "connect_node": {
      const managed = nodes.get(req.nodeId);
      if (!managed) throw new Error(`UnknownNode: ${req.nodeId}`);
      if (managed.worker) await managed.worker.close().catch(() => {});
      const effectiveRoots = req.allowedRoots ?? managed.allowedRoots;
      managed.allowedRoots = effectiveRoots;
      const hasRoots = Array.isArray(effectiveRoots) && effectiveRoots.length > 0;
      const worker = new ExecutionNodeWorker({
        nodeId: managed.nodeId,
        identity: managed.identity,
        primaryIdentity: req.primaryIdentity,
        transportMode: req.transportMode,
        directWsUrl: req.directWsUrl,
        relayWsUrl: req.relayWsUrl,
        ...(hasRoots ? { allowedRoots: effectiveRoots } : {}),
        stateFilePath: managed.stateFilePath,
        heartbeatIntervalMs: 60_000,
      });
      await worker.connect();
      managed.worker = worker;
      return { connected: true, nodeId: managed.nodeId, mountless: !hasRoots, allowedRootsCount: effectiveRoots?.length ?? 0 };
    }

    case "close_node": {
      const managed = nodes.get(req.nodeId);
      if (!managed) throw new Error(`UnknownNode: ${req.nodeId}`);
      const revokedLeaseIds = managed.worker ? [...managed.worker.revokedLeaseIds] : [];
      const monotoneStats = managed.worker ? managed.worker.getMonotoneGuardStats() : null;
      await managed.worker?.close();
      managed.worker = null;
      return { closed: true, revokedLeaseIds, monotoneStats };
    }

    case "get_node_status": {
      const managed = nodes.get(req.nodeId);
      if (!managed) throw new Error(`UnknownNode: ${req.nodeId}`);
      return {
        connected: managed.worker !== null,
        revokedLeaseIds: managed.worker ? [...managed.worker.revokedLeaseIds] : [],
        monotoneStats: managed.worker ? managed.worker.getMonotoneGuardStats() : null,
      };
    }

    case "probe_direct_reconnect": {
      const managed = nodes.get(req.nodeId);
      if (!managed) throw new Error(`UnknownNode: ${req.nodeId}`);
      const probe = new ExecutionNodeWorker({
        nodeId: managed.nodeId,
        identity: managed.identity,
        primaryIdentity: req.primaryIdentity,
        transportMode: "direct_private",
        directWsUrl: req.directWsUrl,
        stateFilePath: managed.stateFilePath,
        heartbeatIntervalMs: 60_000,
      });
      try {
        await probe.connect();
        await probe.close();
        return { rejected: false, error: null };
      } catch (err) {
        await probe.close().catch(() => {});
        return { rejected: true, error: err instanceof Error ? err.message : String(err) };
      }
    }

    case "audit_remote_state": {
      const forbiddenNames = new Set(req.forbiddenFilenames);
      const forbiddenHashes = new Set(req.forbiddenSha256s);
      const filterIds = req.nodeIds ? new Set(req.nodeIds) : null;
      const nodeChecks: Record<
        string,
        {
          noWorkspaceCopies: { ok: boolean; violation: string | null };
          stateDirModeOctal: string | null;
          stateFileModeOctal: string | null;
          minAcceptedFencingToken: number | null;
          minAuthorityEpoch: number | null;
        }
      > = {};
      for (const [id, managed] of nodes.entries()) {
        if (filterIds && !filterIds.has(id)) continue;
        const dirMode = fs.existsSync(managed.stateDir)
          ? (fs.statSync(managed.stateDir).mode & 0o777).toString(8)
          : null;
        const fileMode = fs.existsSync(managed.stateFilePath)
          ? (fs.statSync(managed.stateFilePath).mode & 0o777).toString(8)
          : null;
        const wm = fs.existsSync(managed.stateFilePath)
          ? new NodeMonotoneStateStore({ filePath: managed.stateFilePath }).getWatermarks(req.primaryPubId)
          : null;
        nodeChecks[id] = {
          noWorkspaceCopies: checkNoWorkspaceCopies(managed.stateDir, forbiddenNames, forbiddenHashes, req.forbiddenMarkers),
          stateDirModeOctal: dirMode,
          stateFileModeOctal: fileMode,
          minAcceptedFencingToken: wm?.minAcceptedFencingToken ?? null,
          minAuthorityEpoch: wm?.minAuthorityEpoch ?? null,
        };
      }
      return { nodeChecks, decoyPath, decoyCanaryPresent: Boolean(decoyCanary) };
    }

    case "seal_late_result": {
      const managed = nodes.get(req.nodeId);
      if (!managed) throw new Error(`UnknownNode: ${req.nodeId}`);
      const envelope = sealE2eeEnvelope({
        sender: managed.identity,
        recipient: req.primaryIdentity,
        msgType: "TASK_RESULT",
        leaseId: req.leaseId,
        fencingToken: req.fencingToken,
        authorityEpoch: req.authorityEpoch,
        seqNo: req.seqNo,
        expiresAtMs: Date.now() + 60_000,
        payload: {
          nodeId: managed.nodeId,
          leaseId: req.leaseId,
          fencingToken: req.fencingToken,
          authorityEpoch: req.authorityEpoch,
          cursorSeq: 1,
          ok: true,
          output: req.output ?? { lateFromRemote: true, nodeId: managed.nodeId },
        },
      });
      return { envelope };
    }

    case "shutdown": {
      setImmediate(() => void cleanupAndExit(0));
      return { shuttingDown: true };
    }
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  void (async () => {
    let id = -1;
    try {
      const req = JSON.parse(trimmed) as RunnerCommand;
      id = req.id;
      const result = await handleCommand(req);
      process.stdout.write(`${JSON.stringify({ id, ok: true, result })}\n`);
    } catch (err) {
      process.stdout.write(
        `${JSON.stringify({ id, ok: false, error: err instanceof Error ? err.message : String(err) })}\n`,
      );
    }
  })();
});
rl.on("close", () => {
  void cleanupAndExit(0);
});
