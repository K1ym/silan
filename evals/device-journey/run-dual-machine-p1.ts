import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { parseArgs } from "node:util";
import { parseSync } from "oxc-parser";
import { DaemonApiError, DaemonClient } from "../../apps/cli/src/client.ts";
import { createDaemon } from "../../apps/daemon/src/index.ts";
import {
  ExecutionNodeSchema,
  NodeTaskLeaseSchema,
  type E2eeEnvelopeV1,
  type ExecutionNode,
  type NodeTaskLease,
} from "../../packages/contracts/src/index.ts";
import type { ArtifactSourceFileRef, NodePublicIdentity } from "../../packages/ports/src/index.ts";

interface ArtifactOutput<T extends object = Record<string, unknown>> {
  taskKind: string;
  producedByNodeId: string;
  inputMode?: string;
  sourceFiles: ArtifactSourceFileRef[];
  artifact: T;
  artifactSha256: string;
  truncated: boolean;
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
    verification?: {
      status: string;
      code?: string;
      driftReasons?: string[];
      inputMode?: string;
      storageNodeId?: string;
    } | null;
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

interface CsvArtifact {
  rowCount: number;
  columnStats: { qty: { sum: number; mean: number }; amount: { sum: number; min: number; max: number; mean: number } };
  groups: Record<string, { rowCount: number; sums: { qty: number; amount: number } }>;
}

interface SnapshotEntry {
  relativePath: string;
  kind: "file" | "symlink";
  size: number;
  ino: number;
  mtimeMs: number;
  sha256?: string;
  linkTarget?: string;
}

interface StorageRootSnapshot {
  rootRealPath: string;
  rootIno: number;
  entries: SnapshotEntry[];
}

interface LedgerTruth {
  sha256: string;
  sizeBytes: number;
  ino: number;
  rowCount: number;
  qtySum: number;
  amountSum: number;
  northSum: number;
  southSum: number;
}

interface RemoteEnvInfo {
  hostname: string;
  platform: string;
  arch: string;
  release: string;
  nodeVersion: string;
  bootId: string;
  user: string;
  uid: number;
  pid: number;
  workDir: string;
  sshClientIp: string | null;
  sshServerIp: string | null;
  sshConnectionPresent: boolean;
}

interface CheckRecord {
  id: string;
  ok: boolean;
  detail: string;
}

const SSH_BASE_OPTS = ["-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes"] as const;
const SAFE_SSH_ALIAS_RX = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SAFE_REMOTE_TMP_RX = /^\/tmp\/silan-p1-worker-[A-Za-z0-9._-]+$/;

const USAGE = [
  "Usage:",
  "  node evals/device-journey/run-dual-machine-p1.ts --ssh-alias <alias> [--transport auto|ssh-reverse|easytier-relay] [--report-out <path>] [--json]",
  "",
  "Coverage:",
  "  - Stages A-C: device/transport proof, mountless cross-machine isolation, versioned compute & same-version handover, human edit drift, mid-flight revoke & late result rejection.",
  "  - Stage D: local Space mount + remote mountless compute governed write-back (replace_source + create_derived_artifact, pre-adopt edit conflict, Ring-0 2PC adopt, duplicate adopt 409, post-writeback ConflictPreservedUserEdit undo).",
  "  - Stage E: zero-mount local Primary + remote Storage Node A + remote mountless Compute Node B (B3 remote-exclusive artifact, J5 handoff, remote pre-adopt drift, StorageNodeOffline 503 + reconnect recovery, Ring-0 effects/egress_log, revocations, live blind-relay zero-plaintext audit).",
  "",
  "Security invariants:",
  "  - Requires explicit --ssh-alias (zero hardcoded hostnames, aliases, or IPs).",
  "  - Local daemon binds strictly to 127.0.0.1:0 in an isolated temp dir.",
  "  - Blind E2EE relay (when ssh -R is disabled) binds strictly to RFC1918 private mesh IP.",
  "  - Transfers ONLY minimal AST-traced worker .ts files + pure-JS node_modules (zero repo/user-data/secrets).",
  "  - Never modifies sshd_config, known_hosts, production data, or global packages; never uses sudo.",
  "  - Always stops remote workers/relay/tunnel and deletes both local and remote temp directories on exit.",
].join("\n");

const sha256Hex = (data: string | Uint8Array): string => crypto.createHash("sha256").update(data).digest("hex");

function readLocalBootId(): string {
  try {
    return fs.readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
  } catch {
    return "";
  }
}

function isPrivateRfc1918Ipv4(ip: string | null | undefined): ip is string {
  if (!ip) return false;
  const parts = ip.split(".").map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b] = parts as [number, number, number, number];
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

function snapshotStorageRoot(rootDir: string): StorageRootSnapshot {
  const rootRealPath = fs.realpathSync(rootDir);
  const entries: SnapshotEntry[] = [];
  const walk = (absDir: string) => {
    for (const entry of fs.readdirSync(absDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(absDir, entry.name);
      const st = fs.lstatSync(full);
      const relativePath = path.relative(rootRealPath, full).split(path.sep).join("/");
      if (st.isSymbolicLink()) {
        entries.push({ relativePath, kind: "symlink", size: st.size, ino: st.ino, mtimeMs: st.mtimeMs, linkTarget: fs.readlinkSync(full) });
      } else if (st.isDirectory()) {
        walk(full);
      } else if (st.isFile()) {
        entries.push({ relativePath, kind: "file", size: st.size, ino: st.ino, mtimeMs: st.mtimeMs, sha256: sha256Hex(fs.readFileSync(full)) });
      }
    }
  };
  walk(rootRealPath);
  return { rootRealPath, rootIno: fs.lstatSync(rootRealPath).ino, entries };
}

/** Computes exact minimal transitive .ts files + pure-JS node_modules packages for remote-worker-runner.ts. */
function computeMinimalWorkerBundle(repoRoot: string): {
  sourceFiles: string[];
  npmPackages: string[];
  bundlePaths: string[];
} {
  const entryAbs = path.join(repoRoot, "evals", "device-journey", "remote-worker-runner.ts");
  const visited = new Set<string>();
  const directPkgs = new Set<string>();
  const queue = [entryAbs];

  while (queue.length > 0) {
    const file = queue.shift()!;
    if (visited.has(file)) continue;
    visited.add(file);
    const rel = path.relative(repoRoot, file).split(path.sep).join("/");
    assert.ok(
      rel === "evals/device-journey/remote-worker-runner.ts" || rel.startsWith("packages/"),
      `Refused out-of-scope bundle source file: ${rel}`,
    );
    const src = fs.readFileSync(file, "utf8");
    const parsed = parseSync(file, src, { lang: "ts", astType: "ts", sourceType: "module" });
    assert.equal(parsed.errors.length, 0, `AST parse error in ${rel}`);
    const visit = (n: unknown): void => {
      if (!n || typeof n !== "object") return;
      if (Array.isArray(n)) { n.forEach(visit); return; }
      const obj = n as Record<string, unknown>;
      const t = obj.type;
      if (
        (t === "ImportDeclaration" || t === "ExportNamedDeclaration" || t === "ExportAllDeclaration") &&
        obj.source &&
        typeof obj.source === "object" &&
        typeof (obj.source as Record<string, unknown>).value === "string"
      ) {
        const spec = (obj.source as { value: string }).value;
        if (spec.startsWith(".")) {
          queue.push(path.resolve(path.dirname(file), spec));
        } else if (!spec.startsWith("node:")) {
          directPkgs.add(spec.startsWith("@") ? spec.split("/").slice(0, 2).join("/") : spec.split("/")[0]!);
        }
      }
      for (const v of Object.values(obj)) {
        if (v && typeof v === "object") visit(v);
      }
    };
    visit(parsed.program);
  }

  const resolvedPkgs = new Set<string>();
  const pkgQueue = [...directPkgs];
  while (pkgQueue.length > 0) {
    const pkg = pkgQueue.shift()!;
    if (resolvedPkgs.has(pkg)) continue;
    resolvedPkgs.add(pkg);
    const pkgDir = path.join(repoRoot, "node_modules", pkg);
    const pj = JSON.parse(fs.readFileSync(path.join(pkgDir, "package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
    };
    for (const dep of Object.keys(pj.dependencies ?? {})) pkgQueue.push(dep);
    const checkPureJs = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) checkPureJs(full);
        else if (e.isFile() && /\.(node|so|dylib)$/i.test(e.name)) {
          throw new Error(`NativeBinaryRefusedInRemoteBundle: ${path.relative(repoRoot, full)}`);
        }
      }
    };
    checkPureJs(pkgDir);
  }

  const sourceFiles = [...visited].map((f) => path.relative(repoRoot, f).split(path.sep).join("/")).sort();
  const npmPackages = [...resolvedPkgs].sort();
  return { sourceFiles, npmPackages, bundlePaths: [...sourceFiles, ...npmPackages.map((p) => `node_modules/${p}`)] };
}

async function streamBundleToRemote(
  repoRoot: string,
  sshAlias: string,
  remoteDir: string,
  bundlePaths: readonly string[],
): Promise<{ compressedBytes: number }> {
  assert.match(remoteDir, SAFE_REMOTE_TMP_RX);
  const tarProc = spawn("tar", ["-czf", "-", "-C", repoRoot, "-T", "-"], { stdio: ["pipe", "pipe", "pipe"] });
  const sshProc = spawn(
    "ssh",
    [...SSH_BASE_OPTS, sshAlias, `tar -xzf - -C '${remoteDir}' && printf '{"type":"module"}\n' > '${remoteDir}/package.json'`],
    { stdio: ["pipe", "pipe", "pipe"] },
  );

  let compressedBytes = 0;
  let tarErr = "";
  let sshErr = "";
  tarProc.stderr.on("data", (d: Buffer) => { tarErr += d.toString("utf8"); });
  sshProc.stderr.on("data", (d: Buffer) => { sshErr += d.toString("utf8"); });
  tarProc.stdout.on("data", (chunk: Buffer) => {
    compressedBytes += chunk.byteLength;
    if (!sshProc.stdin.write(chunk)) {
      tarProc.stdout.pause();
      sshProc.stdin.once("drain", () => tarProc.stdout.resume());
    }
  });
  tarProc.stdout.on("end", () => { sshProc.stdin.end(); });
  tarProc.stdin.end(`${bundlePaths.join("\n")}\n`);

  const [tarCode, sshCode] = await Promise.all([
    new Promise<number | null>((r) => tarProc.once("exit", (c) => r(c))),
    new Promise<number | null>((r) => sshProc.once("exit", (c) => r(c))),
  ]);
  if (tarCode !== 0 || sshCode !== 0) {
    throw new Error(`BundleTransferFailed: tar=${tarCode} (${tarErr.trim()}) ssh=${sshCode} (${sshErr.trim()})`);
  }
  return { compressedBytes };
}

class RemoteRunnerClient {
  private readonly proc: ChildProcess;
  private readonly pending = new Map<number, { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void }>();
  private nextId = 1;
  private stderrBuf = "";
  private closed = false;

  constructor(sshAlias: string, remoteDir: string) {
    assert.match(remoteDir, SAFE_REMOTE_TMP_RX);
    this.proc = spawn(
      "ssh",
      [
        ...SSH_BASE_OPTS,
        sshAlias,
        `node --experimental-strip-types --no-warnings '${remoteDir}/evals/device-journey/remote-worker-runner.ts' '${remoteDir}'`,
      ],
      { stdio: ["pipe", "pipe", "pipe"] },
    );
    this.proc.stderr?.on("data", (d: Buffer) => { this.stderrBuf += d.toString("utf8"); });
    const rl = readline.createInterface({ input: this.proc.stdout!, crlfDelay: Infinity });
    rl.on("line", (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      try {
        const msg = JSON.parse(trimmed) as { id: number; ok: boolean; result?: Record<string, unknown>; error?: string };
        const slot = this.pending.get(msg.id);
        if (!slot) return;
        this.pending.delete(msg.id);
        if (msg.ok) slot.resolve(msg.result ?? {});
        else slot.reject(new Error(`RemoteRunnerError: ${msg.error ?? "unknown"}`));
      } catch {
        // Ignore unexpected non-JSON line
      }
    });
    this.proc.once("exit", (code) => {
      this.closed = true;
      for (const slot of this.pending.values()) {
        slot.reject(new Error(`RemoteRunnerExited(${code}): ${this.stderrBuf.trim()}`));
      }
      this.pending.clear();
    });
  }

  call<T = Record<string, unknown>>(cmd: Record<string, unknown>, timeoutMs = 15_000): Promise<T> {
    if (this.closed || !this.proc.stdin?.writable) return Promise.reject(new Error("RemoteRunnerNotConnected"));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`RemoteRpcTimeout(${String(cmd.cmd)}): ${this.stderrBuf.trim()}`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v as T); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      this.proc.stdin!.write(`${JSON.stringify({ id, ...cmd })}\n`);
    });
  }

  async shutdown(): Promise<void> {
    if (this.closed) return;
    await this.call({ cmd: "shutdown" }, 4_000).catch(() => {});
    const exited = await Promise.race([
      new Promise<boolean>((r) => this.proc.once("exit", () => r(true))),
      new Promise<boolean>((r) => setTimeout(() => r(false), 3_000)),
    ]);
    if (!exited) {
      this.proc.kill("SIGTERM");
      await new Promise<void>((r) => this.proc.once("exit", () => r()));
    }
  }
}

async function tryStartSshReverseForward(
  sshAlias: string,
  localDaemonPort: number,
): Promise<{ ok: true; remotePort: number; tunnel: ChildProcess; ssBindings: string[] } | { ok: false; reason: string }> {
  const candidatePort = Number(
    execFileSync(
      "ssh",
      [
        ...SSH_BASE_OPTS,
        sshAlias,
        "node -e \"import('node:net').then(m=>{const s=m.createServer();s.listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close();});})\"",
      ],
      { encoding: "utf8", timeout: 10_000 },
    ).trim(),
  );
  if (!Number.isInteger(candidatePort) || candidatePort < 1024 || candidatePort > 65535) {
    return { ok: false, reason: `InvalidCandidatePort(${candidatePort})` };
  }

  const tunnel = spawn(
    "ssh",
    [
      ...SSH_BASE_OPTS,
      "-o", "ExitOnForwardFailure=yes",
      "-o", "ServerAliveInterval=15",
      "-o", "ServerAliveCountMax=3",
      "-N",
      "-R", `127.0.0.1:${candidatePort}:127.0.0.1:${localDaemonPort}`,
      sshAlias,
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  let stderr = "";
  tunnel.stderr.on("data", (d: Buffer) => { stderr += d.toString("utf8"); });

  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    if (tunnel.exitCode !== null) return { ok: false, reason: stderr.trim() || `ssh exited ${tunnel.exitCode}` };
    try {
      const ssOut = execFileSync(
        "ssh",
        [...SSH_BASE_OPTS, sshAlias, `ss -ltnH | grep ':${candidatePort} ' || true`],
        { encoding: "utf8", timeout: 5_000 },
      ).trim();
      if (ssOut.length > 0) {
        return {
          ok: true,
          remotePort: candidatePort,
          tunnel,
          ssBindings: ssOut.split("\n").map((s) => s.trim()).filter(Boolean),
        };
      }
    } catch {
      // Retry until deadline
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  tunnel.kill("SIGTERM");
  await new Promise<void>((r) => tunnel.once("exit", () => r()));
  return { ok: false, reason: stderr.trim() || "Timed out verifying remote loopback forward" };
}

async function expectApiError(fn: () => Promise<unknown>, status: number, pattern: RegExp): Promise<void> {
  await assert.rejects(
    fn,
    (err: unknown) => err instanceof DaemonApiError && err.status === status && pattern.test(err.bodyError),
  );
}

function assertStagedLedgerComputation(
  lease: LeaseWithResult<CsvArtifact>,
  nodeId: string,
  truth: LedgerTruth,
): ArtifactOutput<CsvArtifact> {
  assert.equal(lease.status, "completed");
  assert.equal(lease.nodeId, nodeId);
  assert.equal(lease.result?.nodeId, nodeId);
  assert.equal(lease.result?.verification?.status, "verified_current");
  assert.match(lease.resultDigestSha256 ?? "", /^[0-9a-f]{64}$/);
  const out = lease.result!.output!;
  assert.equal(out.producedByNodeId, nodeId);
  assert.equal(out.inputMode, "staged_space_version");
  assert.deepEqual(out.sourceFiles, [{ relativePath: "ledger.csv", bytes: truth.sizeBytes, sha256: truth.sha256 }]);
  assert.equal(out.artifact.rowCount, truth.rowCount);
  assert.equal(out.artifact.columnStats.qty.sum, truth.qtySum);
  assert.equal(out.artifact.columnStats.amount.sum, truth.amountSum);
  assert.equal(out.artifact.groups.north?.sums.amount, truth.northSum);
  assert.equal(out.artifact.groups.south?.sums.amount, truth.southSum);
  assert.equal(out.artifactSha256, sha256Hex(JSON.stringify(out.artifact)));
  return out;
}

async function main(): Promise<void> {
  const parsed = parseArgs({
    args: process.argv.slice(2),
    strict: true,
    options: {
      "ssh-alias": { type: "string" },
      transport: { type: "string", default: "auto" },
      "report-out": { type: "string" },
      json: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });

  if (parsed.values.help) {
    console.log(USAGE);
    return;
  }

  const sshAlias = parsed.values["ssh-alias"]?.trim() ?? "";
  if (!sshAlias || !SAFE_SSH_ALIAS_RX.test(sshAlias)) {
    console.error(`Missing or invalid --ssh-alias.\n\n${USAGE}`);
    process.exitCode = 2;
    return;
  }

  const transportPref = parsed.values.transport;
  if (transportPref !== "auto" && transportPref !== "ssh-reverse" && transportPref !== "easytier-relay") {
    console.error(`Invalid --transport '${transportPref}'. Expected auto|ssh-reverse|easytier-relay.`);
    process.exitCode = 2;
    return;
  }

  const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..", "..");
  const bundle = computeMinimalWorkerBundle(repoRoot);
  const localTempDir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-p1-local-"));
  const localDaemonDataDir = path.join(localTempDir, "daemon-data");
  const localStorageRoot = path.join(localTempDir, "space-alpha-storage");
  const localUnauthorizedRoot = path.join(localTempDir, "unauthorized-storage");

  // Ephemeral in-memory bearer tokens (never written to remote, never logged)
  const ownerToken = `silan_p1_owner_${crypto.randomBytes(18).toString("base64url")}`;
  const scopedToken = `silan_p1_scoped_${crypto.randomBytes(18).toString("base64url")}`;

  let remoteTempDir = "";
  let runner: RemoteRunnerClient | null = null;
  let tunnel: ChildProcess | null = null;
  let daemon: Awaited<ReturnType<typeof createDaemon>> | null = null;
  let relayPortForCleanupCheck: number | null = null;
  const checks: CheckRecord[] = [];
  const gaps: string[] = [];

  const recordCheck = (id: string, detail: string) => { checks.push({ id, ok: true, detail }); };

  const localInfo = {
    hostname: os.hostname(),
    platform: process.platform,
    arch: process.arch,
    release: os.release(),
    nodeVersion: process.version,
    bootId: readLocalBootId(),
    user: os.userInfo().username,
    localTempDir,
  };

  let remoteInfo: RemoteEnvInfo | null = null;
  let transferStats = {
    sourceFileCount: bundle.sourceFiles.length,
    npmPackageCount: bundle.npmPackages.length,
    npmPackages: bundle.npmPackages,
    compressedBytes: 0,
  };
  let activeTransport: {
    mode: "direct_private" | "standby_relay";
    channel: string;
    sshReverseAttempted: boolean;
    sshReverseError: string | null;
    localDaemonBind: string;
    remoteListenerBindings: string[];
  } | null = null;

  let cleanupEvidence: Record<string, unknown> = {};
  let runError: string | null = null;

  try {
    // 1. Prepare isolated local synthetic random storage root + sibling unauthorized root
    const runNonce = crypto.randomBytes(6).toString("hex");
    const unauthCanary = `LOCAL_UNAUTH_${crypto.randomBytes(6).toString("hex")}`;
    const q1 = crypto.randomInt(2, 9);
    const a1 = crypto.randomInt(110, 290);
    const q2 = crypto.randomInt(2, 9);
    const a2 = crypto.randomInt(60, 190);
    const q3 = crypto.randomInt(2, 9);
    const a3 = crypto.randomInt(80, 240);
    const item1 = `item_n1_${runNonce}`;
    const item2 = `item_s1_${runNonce}`;
    const item3 = `item_n2_${runNonce}`;

    fs.mkdirSync(path.join(localStorageRoot, "meta"), { recursive: true, mode: 0o700 });
    fs.mkdirSync(localUnauthorizedRoot, { recursive: true, mode: 0o700 });
    const v1Csv = [
      "region,item,qty,amount",
      `north,${item1},${q1},${a1}`,
      `south,${item2},${q2},${a2}`,
      `north,${item3},${q3},${a3}`,
      "",
    ].join("\n");
    const ledgerPath = path.join(localStorageRoot, "ledger.csv");
    fs.writeFileSync(ledgerPath, v1Csv, "utf8");
    fs.writeFileSync(path.join(localStorageRoot, "meta", "batch.txt"), `nonce=${runNonce}\nstage=v1\n`, "utf8");

    const unauthCsvPath = path.join(localUnauthorizedRoot, "beta-ledger.csv");
    fs.writeFileSync(unauthCsvPath, `region,item,qty,amount\nwest,${unauthCanary},7,9991\n`, "utf8");
    fs.symlinkSync(unauthCsvPath, path.join(localStorageRoot, "escape-link.csv"));

    // 75,000 short rows (~300 KiB < 512 KiB MAX_STAGED_FILE_BYTES, 375 E2EE chunks) for real in-flight edit & revoke tests
    const streamRows = 75_000;
    const buildStreamCsv = (tag: string): string => {
      const lines = new Array<string>(streamRows + 1);
      lines[0] = "r,v";
      lines[1] = `${tag},1`;
      for (let i = 2; i <= streamRows; i++) lines[i] = i % 2 === 0 ? "n,1" : "s,2";
      return `${lines.join("\n")}\n`;
    };
    const streamCsvPath = path.join(localStorageRoot, "stream-workload.csv");
    const streamV1Text = buildStreamCsv("a");
    fs.writeFileSync(streamCsvPath, streamV1Text, "utf8");
    const streamV1Sha = sha256Hex(Buffer.from(streamV1Text, "utf8"));

    const v1Truth: LedgerTruth = {
      sha256: sha256Hex(Buffer.from(v1Csv, "utf8")),
      sizeBytes: Buffer.byteLength(v1Csv, "utf8"),
      ino: fs.lstatSync(ledgerPath).ino,
      rowCount: 3,
      qtySum: q1 + q2 + q3,
      amountSum: a1 + a2 + a3,
      northSum: a1 + a3,
      southSum: a2,
    };
    const v1LocalSnapshot = snapshotStorageRoot(localStorageRoot);

    // 2. Create isolated 0700 remote temp directory & stream minimal worker bundle over SSH
    remoteTempDir = execFileSync(
      "ssh",
      [...SSH_BASE_OPTS, sshAlias, "d=$(mktemp -d /tmp/silan-p1-worker-XXXXXX) && chmod 700 \"$d\" && printf '%s' \"$d\""],
      { encoding: "utf8", timeout: 10_000 },
    ).trim();
    assert.match(remoteTempDir, SAFE_REMOTE_TMP_RX, `Unexpected remote temp dir: ${remoteTempDir}`);
    assert.equal(fs.existsSync(remoteTempDir), false, "Remote temp dir must not exist on local host");

    const transferred = await streamBundleToRemote(repoRoot, sshAlias, remoteTempDir, bundle.bundlePaths);
    transferStats = { ...transferStats, compressedBytes: transferred.compressedBytes };

    // 3. Start isolated local daemon strictly on 127.0.0.1:0 (zero models, zero notes, zero canvases)
    daemon = await createDaemon({
      dataDir: localDaemonDataDir,
      host: "127.0.0.1",
      port: 0,
      disableExternalHarnesses: true,
      watchS2Assets: false,
      authenticator: (req) => {
        const raw = req.authorization?.replace(/^Bearer\s+/i, "").trim() ?? req.tokenHeader ?? "";
        if (raw === ownerToken) return { ok: true, principal: "owner", isHuman: true };
        if (raw === scopedToken) return { ok: true, principal: "scoped", isHuman: true, spaceId: "sp_remote_alpha" };
        return { ok: false };
      },
    });
    const activeDaemon = daemon;
    const ownerClient = new DaemonClient({ baseUrl: activeDaemon.url, token: ownerToken });
    const scopedClient = new DaemonClient({ baseUrl: activeDaemon.url, token: scopedToken });

    // 4. Start remote mountless runner & prove distinct non-local machine
    runner = new RemoteRunnerClient(sshAlias, remoteTempDir);
    remoteInfo = await runner.call<RemoteEnvInfo>({ cmd: "env_info" });
    assert.notEqual(remoteInfo.hostname, localInfo.hostname, "Remote hostname must differ from local host");
    assert.ok(remoteInfo.bootId && localInfo.bootId && remoteInfo.bootId !== localInfo.bootId, "Kernel boot_id must differ");
    assert.equal(remoteInfo.sshConnectionPresent, true, "Remote session must run over SSH");
    assert.equal(fs.existsSync(remoteInfo.workDir), false, "Remote workDir must not exist on local filesystem");

    // 5. Establish sanctioned transport (prefer loopback SSH reverse forward; fall back to private EasyTier blind E2EE relay)
    let directWsUrl: string | undefined;
    let relayUrl: string | undefined;
    let relayWsUrl: string | undefined;
    let sshReverseAttempted = false;
    let sshReverseError: string | null = null;
    let remoteBindings: string[] = [];

    if (transportPref === "auto" || transportPref === "ssh-reverse") {
      sshReverseAttempted = true;
      const fwd = await tryStartSshReverseForward(sshAlias, activeDaemon.port);
      if (fwd.ok) {
        tunnel = fwd.tunnel;
        directWsUrl = `ws://127.0.0.1:${fwd.remotePort}/ws/nodes`;
        remoteBindings = fwd.ssBindings;
        assert.ok(
          remoteBindings.length > 0 &&
            remoteBindings.every((line) => line.split(/\s+/)[3] === `127.0.0.1:${fwd.remotePort}`),
          `SSH reverse forward must bind loopback only, got: ${remoteBindings.join("; ")}`,
        );
        activeTransport = {
          mode: "direct_private",
          channel: "ssh_reverse_loopback",
          sshReverseAttempted,
          sshReverseError: null,
          localDaemonBind: `127.0.0.1:${activeDaemon.port}`,
          remoteListenerBindings: remoteBindings,
        };
      } else {
        sshReverseError = fwd.reason;
        if (transportPref === "ssh-reverse") throw new Error(`SshReverseForwardFailed: ${fwd.reason}`);
      }
    }

    if (!activeTransport) {
      if (!isPrivateRfc1918Ipv4(remoteInfo.sshServerIp)) {
        throw new Error(`RefusedNonPrivateMeshFallback: SSH server IP '${remoteInfo.sshServerIp ?? "none"}' is not RFC1918 private`);
      }
      const startedRelay = await runner.call<{ host: string; port: number; url: string; wsUrl: string; ssBindings: string[] }>({
        cmd: "start_relay",
        bindHost: remoteInfo.sshServerIp,
      });
      relayUrl = startedRelay.url;
      relayWsUrl = startedRelay.wsUrl;
      relayPortForCleanupCheck = startedRelay.port;
      remoteBindings = startedRelay.ssBindings;
      assert.ok(
        remoteBindings.length > 0 &&
          remoteBindings.every((line) => line.split(/\s+/)[3] === `${startedRelay.host}:${startedRelay.port}`),
        `Relay must bind strictly to private mesh IP ${startedRelay.host}:${startedRelay.port}, got: ${remoteBindings.join("; ")}`,
      );
      const reclaim = await ownerClient.requestJson<{ ok: boolean; session: { state: string } }>(
        "POST",
        "/api/nodes/relay/reclaim",
        { relayUrl, allowPrivateLan: true, deviceLabel: "local-p1-verifier" },
      );
      assert.equal(reclaim.ok, true);
      assert.equal(reclaim.session.state, "active");
      activeTransport = {
        mode: "standby_relay",
        channel: "easytier_private_blind_e2ee_relay",
        sshReverseAttempted,
        sshReverseError,
        localDaemonBind: `127.0.0.1:${activeDaemon.port}`,
        remoteListenerBindings: remoteBindings,
      };
      gaps.push(
        `Remote sshd on '${sshAlias}' disabled TCP port forwarding (${sshReverseError ?? "disabled"}); verified via Silan's native zero-plaintext blind E2EE standby_relay strictly bound to private EasyTier interface ${startedRelay.host}:${startedRelay.port} while local daemon remained strictly on 127.0.0.1:${activeDaemon.port}.`,
      );
    }

    recordCheck(
      "device_and_transport_proof",
      `local=${localInfo.hostname}(${localInfo.arch}, ${localInfo.nodeVersion}) <-> remote=${remoteInfo.hostname}(${remoteInfo.arch}, ${remoteInfo.nodeVersion}, bootId differs); transport=${activeTransport.channel}`,
    );

    // 6. Create folder-like local Spaces (zero notes/canvases/models) & remote decoy file
    const { space: spaceAlpha } = await ownerClient.createSpace({
      id: "sp_remote_alpha",
      name: "Remote Alpha",
      mountedFolders: [localStorageRoot],
    });
    const { space: spaceBeta } = await ownerClient.createSpace({
      id: "sp_remote_beta",
      name: "Remote Beta",
      mountedFolders: [localUnauthorizedRoot],
    });
    assert.deepEqual((await ownerClient.requestJson<{ notes: unknown[] }>("GET", `/api/spaces/${spaceAlpha.id}/notes`)).notes, []);
    assert.deepEqual((await ownerClient.requestJson<{ canvases: unknown[] }>("GET", `/api/spaces/${spaceAlpha.id}/canvases`)).canvases, []);
    const decoy = await runner.call<{ decoyPath: string; decoyCanary: string }>({ cmd: "create_decoy" });

    const pairRemoteNode = async (
      spaceId: string,
      nodeId: string,
      opts?: { maxEffectClass?: "pure_read" | "reversible"; allowedRoots?: string[]; connect?: boolean },
    ) => {
      const maxEffectClass = opts?.maxEffectClass ?? "pure_read";
      const shouldConnect = opts?.connect ?? true;
      const tok = await ownerClient.requestJson<{ pairToken: string; primaryIdentity: NodePublicIdentity }>(
        "POST",
        "/api/nodes/pair-token",
        {
          allowedSpaceIds: [spaceId],
          capCeiling: { maxEffectClass, maxCostUsdPerTask: 1, maxRuntimeMs: 60_000 },
          allowPrivateLan: activeTransport!.mode === "standby_relay",
        },
      );
      const created = await runner!.call<{ nodeId: string; publicIdentity: NodePublicIdentity; stateFilePath: string }>({
        cmd: "create_node",
        nodeId,
      });
      const paired = await ownerClient.requestJson<{ node: ExecutionNode; primaryIdentity: NodePublicIdentity }>(
        "POST",
        "/api/nodes/pair",
        {
          pairToken: tok.pairToken,
          nodeId,
          name: nodeId,
          ed25519PubB64: created.publicIdentity.ed25519PubB64,
          x25519PubB64: created.publicIdentity.x25519PubB64,
          transportMode: activeTransport!.mode,
          ...(relayUrl ? { relayUrl } : {}),
        },
      );
      const node = ExecutionNodeSchema.parse(paired.node);
      assert.equal(node.capCeiling.maxEffectClass, maxEffectClass);
      if (shouldConnect) {
        const conn = await runner!.call<{ connected: boolean; mountless: boolean; allowedRootsCount: number }>({
          cmd: "connect_node",
          nodeId,
          primaryIdentity: paired.primaryIdentity,
          transportMode: activeTransport!.mode,
          directWsUrl,
          relayWsUrl,
          ...(opts?.allowedRoots ? { allowedRoots: opts.allowedRoots } : {}),
        });
        assert.equal(conn.mountless, !(opts?.allowedRoots && opts.allowedRoots.length > 0));
      }
      return { pairToken: tok.pairToken, publicIdentity: created.publicIdentity, primaryIdentity: paired.primaryIdentity };
    };

    const pairAndConnectMountlessNode = (spaceId: string, nodeId: string) =>
      pairRemoteNode(spaceId, nodeId, { maxEffectClass: "pure_read", connect: true });

    const dispatchStagedCsv = async (
      spaceId: string,
      nodeId: string,
      relPath: string,
      expectedSha256: string,
      clientToUse = ownerClient,
    ) => {
      const dispatched = await clientToUse.requestJson<{
        lease: unknown;
        delivery: string;
        stagedInput?: { inputMode: string; sources: Array<{ relativePath: string; sha256: string }> };
      }>("POST", `/api/spaces/${spaceId}/nodes/dispatch`, {
        nodeId,
        taskKind: "aggregate_csv_table",
        effectClass: "pure_read",
        payload: {
          spaceInput: { mode: "staged_version", path: relPath, expectedSha256 },
          groupByColumn: "region",
        },
      });
      const expectedDelivery = activeTransport!.mode === "direct_private" ? "direct_ws" : "standby_relay";
      assert.equal(dispatched.delivery, expectedDelivery);
      assert.equal(dispatched.stagedInput?.inputMode, "staged_space_version");
      assert.equal(dispatched.stagedInput?.sources[0]?.sha256, expectedSha256);
      return NodeTaskLeaseSchema.parse(dispatched.lease);
    };

    const waitLeaseSettled = async <T extends object = CsvArtifact>(
      spaceId: string,
      leaseId: string,
      timeoutMs = 12_000,
    ): Promise<LeaseWithResult<T>> => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const { leases } = await ownerClient.requestJson<{ leases: LeaseWithResult<T>[] }>(
          "GET",
          `/api/spaces/${spaceId}/nodes/leases?includeResults=true`,
        );
        const found = leases.find((l) => l.leaseId === leaseId);
        if (found && (found.status === "completed" || found.status === "failed" || found.status === "fenced_revoked")) {
          const { result: _r, adoption: _a, ...meta } = found;
          NodeTaskLeaseSchema.parse(meta);
          return found;
        }
        await new Promise((r) => setTimeout(r, 25));
      }
      throw new Error(`Timed out waiting for settled lease ${leaseId}`);
    };

    // 7. Cross-machine mount isolation (mountless remote worker + local staging guard + authority ceilings)
    const n1 = await pairAndConnectMountlessNode(spaceAlpha.id, "remote_node_1");

    // Mountless remote worker rejects direct remote filesystem reads without staged Space inputs
    for (const [label, directPath] of [
      ["remote_decoy", decoy.decoyPath],
      ["remote_etc_hosts", "/etc/hosts"],
    ] as const) {
      const directDisp = await ownerClient.requestJson<{ lease: unknown }>(
        "POST",
        `/api/spaces/${spaceAlpha.id}/nodes/dispatch`,
        { nodeId: "remote_node_1", taskKind: "aggregate_csv_table", effectClass: "pure_read", payload: { path: directPath } },
      );
      const directDone = await waitLeaseSettled(spaceAlpha.id, NodeTaskLeaseSchema.parse(directDisp.lease).leaseId);
      assert.equal(directDone.status, "failed", `${label} must fail on mountless remote worker`);
      assert.equal(directDone.result?.ok, false);
      assert.equal(directDone.result?.output, null);
      assert.match(directDone.result?.error ?? "", /MountlessNodeRequiresStagedInput/);
      assert.equal(JSON.stringify(directDone).includes(decoy.decoyCanary), false);
    }

    // Local daemon rejects out-of-mount staging, traversal, symlink escape, scoped principal, effect ceiling, cross-space
    await expectApiError(() => dispatchStagedCsv(spaceAlpha.id, "remote_node_1", unauthCsvPath, v1Truth.sha256), 403, /PathOutsideMount/);
    await expectApiError(() => dispatchStagedCsv(spaceAlpha.id, "remote_node_1", "../unauthorized-storage/beta-ledger.csv", v1Truth.sha256), 403, /PathTraversalDenied/);
    await expectApiError(() => dispatchStagedCsv(spaceAlpha.id, "remote_node_1", "escape-link.csv", v1Truth.sha256), 403, /SymlinkEscapeDenied/);
    await expectApiError(() => dispatchStagedCsv(spaceAlpha.id, "remote_node_1", "ledger.csv", v1Truth.sha256, scopedClient), 403, /SovereignGateDenied/);
    await expectApiError(
      () => ownerClient.requestJson("POST", `/api/spaces/${spaceAlpha.id}/nodes/dispatch`, {
        nodeId: "remote_node_1", taskKind: "aggregate_csv_table", effectClass: "reversible", payload: { path: "ledger.csv" },
      }),
      403,
      /NodeEffectCeilingExceeded/,
    );
    await expectApiError(
      () => ownerClient.requestJson("POST", `/api/spaces/${spaceBeta.id}/nodes/dispatch`, {
        nodeId: "remote_node_1", taskKind: "aggregate_csv_table", effectClass: "pure_read", payload: { path: "beta-ledger.csv" },
      }),
      403,
      /NodeNotAuthorizedForSpace/,
    );
    recordCheck(
      "cross_machine_mount_isolation",
      "Mountless remote worker rejected remote decoy & /etc/hosts (MountlessNodeRequiresStagedInput, 0 bytes leaked); local daemon blocked out-of-mount/traversal/symlink staging (403), scoped principal (403 SovereignGateDenied), pure_read ceiling (403), and cross-space dispatch (403)",
    );

    // 8. Authorized versioned computation + same-version compute handover control
    const n1V1Lease = await dispatchStagedCsv(spaceAlpha.id, "remote_node_1", "ledger.csv", v1Truth.sha256);
    const n1V1 = await waitLeaseSettled(spaceAlpha.id, n1V1Lease.leaseId);
    const n1V1Out = assertStagedLedgerComputation(n1V1, "remote_node_1", v1Truth);

    if (activeTransport.mode === "standby_relay") {
      const relayAudit = await runner.call<{ leakedCanaries: string[] }>({
        cmd: "inspect_relay",
        canaries: [runNonce, item1, item2, item3, unauthCanary, decoy.decoyCanary],
      });
      assert.deepEqual(relayAudit.leakedCanaries, [], "Blind E2EE relay must hold 0 plaintext bytes");
    }
    assert.deepEqual(snapshotStorageRoot(localStorageRoot), v1LocalSnapshot);

    // Node 1 exits & revoked -> independent mountless Node 2 computes UNCHANGED v1 (same-version control)
    await runner.call({ cmd: "close_node", nodeId: "remote_node_1" });
    const rev1 = await ownerClient.requestJson<{ node: ExecutionNode }>("POST", "/api/nodes/remote_node_1/revoke", {});
    assert.equal(ExecutionNodeSchema.parse(rev1.node).status, "revoked");

    const n2 = await pairAndConnectMountlessNode(spaceAlpha.id, "remote_node_2");
    assert.notEqual(n2.publicIdentity.pubId, n1.publicIdentity.pubId);

    const n2V1Lease = await dispatchStagedCsv(spaceAlpha.id, "remote_node_2", "ledger.csv", v1Truth.sha256);
    const n2V1 = await waitLeaseSettled(spaceAlpha.id, n2V1Lease.leaseId);
    const n2V1Out = assertStagedLedgerComputation(n2V1, "remote_node_2", v1Truth);
    assert.deepEqual(n2V1Out.sourceFiles, n1V1Out.sourceFiles);
    assert.deepEqual(n2V1Out.artifact, n1V1Out.artifact);
    assert.equal(n2V1Out.artifactSha256, n1V1Out.artifactSha256);
    assert.ok(n2V1.fencingToken > n1V1.fencingToken);
    assert.deepEqual(snapshotStorageRoot(localStorageRoot), v1LocalSnapshot);

    recordCheck(
      "authorized_versioned_compute_and_handover",
      `Mountless remote_node_1@v1 & remote_node_2@v1 independently verified identical source sha256 (${v1Truth.sha256.slice(0, 12)}…) & amountSum=${v1Truth.amountSum} (verified_current), distinct identities, fencingToken ${n1V1.fencingToken}->${n2V1.fencingToken}, 0 local side effects, 0 relay plaintext`,
    );

    // 9. Human edit & stale-version recognition (pre-dispatch pin mismatch + current v2 recompute + in-flight drift intercept)
    const deltaQ1 = crypto.randomInt(1, 5);
    const deltaA1 = crypto.randomInt(25, 95);
    const q4 = crypto.randomInt(2, 8);
    const a4 = crypto.randomInt(90, 260);
    const item4 = `item_s2_${runNonce}`;
    const v2Csv = [
      "region,item,qty,amount",
      `north,${item1},${q1 + deltaQ1},${a1 + deltaA1}`,
      `south,${item2},${q2},${a2}`,
      `north,${item3},${q3},${a3}`,
      `south,${item4},${q4},${a4}`,
      "",
    ].join("\n");
    fs.writeFileSync(ledgerPath, v2Csv, "utf8");
    const v2Truth: LedgerTruth = {
      sha256: sha256Hex(Buffer.from(v2Csv, "utf8")),
      sizeBytes: Buffer.byteLength(v2Csv, "utf8"),
      ino: fs.lstatSync(ledgerPath).ino,
      rowCount: 4,
      qtySum: q1 + deltaQ1 + q2 + q3 + q4,
      amountSum: a1 + deltaA1 + a2 + a3 + a4,
      northSum: a1 + deltaA1 + a3,
      southSum: a2 + a4,
    };
    assert.notEqual(v2Truth.sha256, v1Truth.sha256);
    assert.equal(v2Truth.ino, v1Truth.ino, "Local human edit must modify file in place");
    const v2LocalSnapshot = snapshotStorageRoot(localStorageRoot);

    // 9a. Stale v1 pin fails closed BEFORE dispatching to remote
    await expectApiError(
      () => dispatchStagedCsv(spaceAlpha.id, "remote_node_2", "ledger.csv", v1Truth.sha256),
      409,
      /SourceVersionMismatch/,
    );

    // 9b. Current v2 pin succeeds & updates results while preserving historical v1 records
    const n2V2Lease = await dispatchStagedCsv(spaceAlpha.id, "remote_node_2", "ledger.csv", v2Truth.sha256);
    const n2V2 = await waitLeaseSettled(spaceAlpha.id, n2V2Lease.leaseId);
    const n2V2Out = assertStagedLedgerComputation(n2V2, "remote_node_2", v2Truth);
    assert.notEqual(n2V2Out.artifactSha256, n2V1Out.artifactSha256);
    assert.notEqual(n2V2.resultDigestSha256, n2V1.resultDigestSha256);
    assert.deepEqual(snapshotStorageRoot(localStorageRoot), v2LocalSnapshot);

    const allLeases = (
      await ownerClient.requestJson<{ leases: LeaseWithResult<CsvArtifact>[] }>(
        "GET",
        `/api/spaces/${spaceAlpha.id}/nodes/leases?includeResults=true`,
      )
    ).leases;
    const byId = new Map(allLeases.map((l) => [l.leaseId, l]));
    assert.equal(byId.get(n1V1.leaseId)?.nodeId, "remote_node_1");
    assert.equal(byId.get(n1V1.leaseId)?.result?.output?.sourceFiles[0]?.sha256, v1Truth.sha256);
    assert.equal(byId.get(n2V1.leaseId)?.nodeId, "remote_node_2");
    assert.equal(byId.get(n2V1.leaseId)?.result?.output?.sourceFiles[0]?.sha256, v1Truth.sha256);
    assert.equal(byId.get(n2V2.leaseId)?.nodeId, "remote_node_2");
    assert.equal(byId.get(n2V2.leaseId)?.result?.output?.sourceFiles[0]?.sha256, v2Truth.sha256);
    assert.deepEqual((await ownerClient.requestJson<{ notes: unknown[] }>("GET", `/api/spaces/${spaceAlpha.id}/notes`)).notes, []);
    assert.deepEqual((await ownerClient.requestJson<{ canvases: unknown[] }>("GET", `/api/spaces/${spaceAlpha.id}/canvases`)).canvases, []);

    // 9c. In-flight human edit while remote computes -> primary intercepts stale result as StaleSourceVersion
    const driftLease = await dispatchStagedCsv(spaceAlpha.id, "remote_node_2", "stream-workload.csv", streamV1Sha);
    const driftStartDeadline = Date.now() + 8_000;
    let driftStarted = false;
    while (Date.now() < driftStartDeadline) {
      const live = activeDaemon.store.nodes.getLease(driftLease.leaseId);
      if (live && live.status === "running" && live.lastCursorSeq >= 1) {
        driftStarted = true;
        break;
      }
      if (live && (live.status === "completed" || live.status === "failed")) break;
      await new Promise((r) => setTimeout(r, 15));
    }
    assert.equal(driftStarted, true, "Expected stream-workload drift probe to enter running state");
    const streamV2Text = buildStreamCsv("b");
    fs.writeFileSync(streamCsvPath, streamV2Text, "utf8");
    const streamV2Sha = sha256Hex(Buffer.from(streamV2Text, "utf8"));
    assert.notEqual(streamV2Sha, streamV1Sha);

    const driftSettled = await waitLeaseSettled(spaceAlpha.id, driftLease.leaseId, 15_000);
    assert.equal(driftSettled.status, "fenced_revoked");
    assert.equal(driftSettled.result?.verification?.status, "rejected_stale_source");
    assert.equal(driftSettled.result?.verification?.code, "StaleSourceVersion");
    assert.ok(driftSettled.result?.verification?.driftReasons?.includes("source_modified"));

    // Audit remote state dir: zero workspace copies persisted on remote disk + 0700/0600 monotone state
    const remoteAudit = await runner.call<{
      nodeChecks: Record<string, {
        noWorkspaceCopies: { ok: boolean; violation: string | null };
        stateDirModeOctal: string | null;
        stateFileModeOctal: string | null;
        minAcceptedFencingToken: number | null;
      }>;
    }>({
      cmd: "audit_remote_state",
      primaryPubId: n2.primaryIdentity.pubId,
      forbiddenFilenames: ["ledger.csv", "batch.txt", "beta-ledger.csv", "stream-workload.csv"],
      forbiddenSha256s: [v1Truth.sha256, v2Truth.sha256, streamV1Sha, streamV2Sha],
      forbiddenMarkers: [item1, item2, item3, item4, unauthCanary],
    });
    assert.equal(remoteAudit.nodeChecks["remote_node_1"]?.noWorkspaceCopies.ok, true);
    assert.equal(remoteAudit.nodeChecks["remote_node_2"]?.noWorkspaceCopies.ok, true);
    assert.equal(remoteAudit.nodeChecks["remote_node_2"]?.stateDirModeOctal, "700");
    assert.equal(remoteAudit.nodeChecks["remote_node_2"]?.stateFileModeOctal, "600");
    assert.ok(
      (remoteAudit.nodeChecks["remote_node_2"]?.minAcceptedFencingToken ?? 0) >
        (remoteAudit.nodeChecks["remote_node_1"]?.minAcceptedFencingToken ?? 0),
    );

    recordCheck(
      "human_edit_and_stale_version_detection",
      `Pre-dispatch stale v1 pin blocked (409 SourceVersionMismatch); v2 recompute verified_current (amountSum ${v1Truth.amountSum}->${v2Truth.amountSum}, 3 independent leases intact); in-flight human edit intercepted on return as fenced_revoked / StaleSourceVersion (source_modified); 0 remote disk copies`,
    );

    // 10. Revocation stops in-flight remote computation & blocks subsequent access
    const revokeLease = await dispatchStagedCsv(spaceAlpha.id, "remote_node_2", "stream-workload.csv", streamV2Sha);
    let observedRunningCursor = 0;
    const revStartDeadline = Date.now() + 8_000;
    while (Date.now() < revStartDeadline) {
      const live = activeDaemon.store.nodes.getLease(revokeLease.leaseId);
      if (live && live.status === "running" && live.lastCursorSeq >= 1) {
        observedRunningCursor = live.lastCursorSeq;
        break;
      }
      if (live && (live.status === "completed" || live.status === "failed")) {
        throw new Error(`RevokeWorkloadFinishedBeforeRevoke: status=${live.status}, cursor=${live.lastCursorSeq}`);
      }
      await new Promise((r) => setTimeout(r, 15));
    }
    assert.ok(observedRunningCursor >= 1, "Expected revoke workload to enter running state before revoke");

    const tRevokeStart = Date.now();
    const rev2 = await ownerClient.requestJson<{ node: ExecutionNode; revokedLeaseIds: string[] }>(
      "POST",
      "/api/nodes/remote_node_2/revoke",
      {},
    );
    assert.equal(ExecutionNodeSchema.parse(rev2.node).status, "revoked");
    assert.ok(rev2.revokedLeaseIds.includes(revokeLease.leaseId));

    let remoteRevoked = false;
    const abortDeadline = Date.now() + 4_000;
    while (Date.now() < abortDeadline) {
      const st = await runner.call<{ revokedLeaseIds: string[] }>({ cmd: "get_node_status", nodeId: "remote_node_2" });
      if (st.revokedLeaseIds.includes(revokeLease.leaseId)) {
        remoteRevoked = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 30));
    }
    const revokeAckMs = Date.now() - tRevokeStart;
    assert.equal(remoteRevoked, true, "Remote ExecutionNodeWorker must receive signed REVOKE_LEASE and abort mid-stream");

    await new Promise((r) => setTimeout(r, 350));
    const fencedLease = activeDaemon.store.nodes.getLease(revokeLease.leaseId);
    assert.equal(fencedLease?.status, "fenced_revoked");
    assert.equal(fencedLease?.artifactRelPath, null);
    assert.ok((fencedLease?.lastCursorSeq ?? 0) < Math.floor(streamRows / 200), "In-flight CSV must abort before final chunk");

    await expectApiError(
      () => dispatchStagedCsv(spaceAlpha.id, "remote_node_2", "ledger.csv", v2Truth.sha256),
      409,
      /NodeNotActive/,
    );
    await expectApiError(
      () => ownerClient.requestJson("POST", "/api/nodes/pair", {
        pairToken: n2.pairToken,
        nodeId: "remote_node_2_replay",
        name: "replay",
        ed25519PubB64: n2.publicIdentity.ed25519PubB64,
        x25519PubB64: n2.publicIdentity.x25519PubB64,
        transportMode: activeTransport!.mode,
      }),
      409,
      /PairingTokenAlreadyUsed/,
    );
    if (activeTransport.mode === "direct_private" && directWsUrl) {
      const recon = await runner.call<{ rejected: boolean; error: string | null }>({
        cmd: "probe_direct_reconnect",
        nodeId: "remote_node_2",
        primaryIdentity: n2.primaryIdentity,
        directWsUrl,
      });
      assert.equal(recon.rejected, true);
      assert.match(recon.error ?? "", /403/);
    }

    recordCheck(
      "revoke_stops_in_flight_remote_task",
      `In-flight ${streamRows}-row staged CSV aborted mid-stream (observedCursor=${observedRunningCursor}, finalCursor=${fencedLease?.lastCursorSeq}, revokeAckMs=${revokeAckMs}); daemon status=fenced_revoked, new dispatch=409 NodeNotActive, token replay=409`,
    );

    // 11. Late remote-signed TASK_RESULT envelopes rejected (private key never leaves remote machine)
    for (const [label, targetLease] of [
      ["fenced_revoked_lease", revokeLease],
      ["completed_v2_lease", n2V2],
    ] as const) {
      const lateEnv = (
        await runner.call<{ envelope: E2eeEnvelopeV1 }>({
          cmd: "seal_late_result",
          nodeId: "remote_node_2",
          primaryIdentity: n2.primaryIdentity,
          leaseId: targetLease.leaseId,
          fencingToken: targetLease.fencingToken,
          authorityEpoch: targetLease.authorityEpoch,
          seqNo: 999,
        })
      ).envelope;
      await expectApiError(
        () => ownerClient.requestJson("POST", `/api/spaces/${spaceAlpha.id}/nodes/leases/${targetLease.leaseId}/submit`, {
          envelope: lateEnv,
        }),
        409,
        /StaleFencingToken/,
      );
      void label;
    }
    assert.equal(activeDaemon.store.nodes.getLease(revokeLease.leaseId)?.status, "fenced_revoked");
    assert.equal(activeDaemon.store.nodes.getLease(n2V2.leaseId)?.resultDigestSha256, n2V2.resultDigestSha256);
    recordCheck(
      "late_remote_signed_result_rejected",
      "Both remote-signed late TASK_RESULT envelopes (fenced_revoked lease & completed v2 lease) rejected with 409 StaleFencingToken; daemon lease state unchanged",
    );

    // ========================================================================
    // 12. Stage D — Local Space Mount + Remote Mountless Compute Governed Write-Back
    // ========================================================================
    const dNonce = crypto.randomBytes(5).toString("hex");
    const briefPath = path.join(localStorageRoot, "editorial-brief.md");
    const briefV1 = `# Editorial Brief\nStatus: DRAFT_V1_${dNonce}\nOwner: Lin\n`;
    const briefV2Human = `# Editorial Brief\nStatus: HUMAN_V2_${dNonce}\nOwner: Lin\n`;
    const briefV3Adopted = `# Editorial Brief\nStatus: ADOPTED_V3_${dNonce}\nOwner: Lin\n`;
    const briefV4Manual = `# Editorial Brief\nStatus: MANUAL_V4_${dNonce}\nOwner: Lin\n`;
    const briefV4Derived = `# Editorial Brief\nStatus: DERIVED_RELEASE_${dNonce}\nOwner: Lin\n`;
    fs.writeFileSync(briefPath, briefV1, "utf8");
    const briefV1Sha = sha256Hex(Buffer.from(briefV1, "utf8"));
    const briefV2Sha = sha256Hex(Buffer.from(briefV2Human, "utf8"));
    const briefV3Sha = sha256Hex(Buffer.from(briefV3Adopted, "utf8"));
    const briefV4Sha = sha256Hex(Buffer.from(briefV4Manual, "utf8"));
    const briefDerivedSha = sha256Hex(Buffer.from(briefV4Derived, "utf8"));

    const nWb = await pairRemoteNode(spaceAlpha.id, "remote_wb_compute", { maxEffectClass: "reversible", connect: true });

    // Even with capCeiling='reversible', irreversible remains 403 and internal storage ops remain 403
    await expectApiError(
      () => ownerClient.requestJson("POST", `/api/spaces/${spaceAlpha.id}/nodes/dispatch`, {
        nodeId: "remote_wb_compute", taskKind: "transform_text_artifact", effectClass: "irreversible", payload: { path: "editorial-brief.md" },
      }),
      403,
      /NodeEffectCeilingExceeded/,
    );
    await expectApiError(
      () => ownerClient.requestJson("POST", `/api/spaces/${spaceAlpha.id}/nodes/dispatch`, {
        nodeId: "remote_wb_compute", taskKind: "apply_versioned_writeback", effectClass: "reversible", payload: { targetRelativePath: "editorial-brief.md" },
      }),
      403,
      /ReservedInternalTaskKind/,
    );

    // D1. replace_source proposal -> zero mutation pre-adopt -> human edit before adopt -> 409 StaleSourceVersion
    const d1StaleDisp = await ownerClient.requestJson<{ lease: NodeTaskLease; stagedInput: { writeBack?: { mode: string } } }>(
      "POST",
      `/api/spaces/${spaceAlpha.id}/nodes/dispatch`,
      {
        nodeId: "remote_wb_compute",
        taskKind: "transform_text_artifact",
        effectClass: "pure_read",
        payload: {
          spaceInput: { mode: "staged_version", path: "editorial-brief.md", expectedSha256: briefV1Sha, writeBack: { mode: "replace_source" } },
          edits: [{ find: `DRAFT_V1_${dNonce}`, replace: `STALE_PROPOSAL_${dNonce}` }],
        },
      },
    );
    assert.equal(d1StaleDisp.stagedInput.writeBack?.mode, "replace_source");
    const d1StaleDone = await waitLeaseSettled(spaceAlpha.id, d1StaleDisp.lease.leaseId);
    assert.equal(d1StaleDone.status, "completed");
    assert.equal(d1StaleDone.result?.verification?.status, "verified_current");
    assert.equal(fs.readFileSync(briefPath, "utf8"), briefV1, "Remote transform completion must not mutate local original pre-adopt");

    // Restricted principal denied on /adopt
    await expectApiError(
      () => scopedClient.requestJson("POST", `/api/spaces/${spaceAlpha.id}/nodes/leases/${d1StaleDisp.lease.leaseId}/adopt`, {}),
      403,
      /SovereignGateDenied/,
    );

    // Human edits original in place BEFORE adopt -> adopt fails closed & preserves human edit
    fs.writeFileSync(briefPath, briefV2Human, "utf8");
    await expectApiError(
      () => ownerClient.requestJson("POST", `/api/spaces/${spaceAlpha.id}/nodes/leases/${d1StaleDisp.lease.leaseId}/adopt`, {}),
      409,
      /StaleSourceVersion|PreStateMismatch/,
    );
    assert.equal(fs.readFileSync(briefPath, "utf8"), briefV2Human, "Human edit before adoption must be preserved");

    // Re-dispatch on current v2 -> adopt succeeds -> duplicate adopt 409 LeaseAlreadyAdopted -> post-writeback edit + conflict-safe Undo
    const d1FreshDisp = await ownerClient.requestJson<{ lease: NodeTaskLease }>(
      "POST",
      `/api/spaces/${spaceAlpha.id}/nodes/dispatch`,
      {
        nodeId: "remote_wb_compute",
        taskKind: "transform_text_artifact",
        effectClass: "pure_read",
        payload: {
          spaceInput: { mode: "staged_version", path: "editorial-brief.md", expectedSha256: briefV2Sha, writeBack: { mode: "replace_source" } },
          edits: [{ find: `HUMAN_V2_${dNonce}`, replace: `ADOPTED_V3_${dNonce}` }],
        },
      },
    );
    const d1FreshDone = await waitLeaseSettled(spaceAlpha.id, d1FreshDisp.lease.leaseId);
    assert.equal(d1FreshDone.status, "completed");
    assert.equal(d1FreshDone.result?.verification?.status, "verified_current");
    assert.equal(fs.readFileSync(briefPath, "utf8"), briefV2Human);

    const d1Adopted = await ownerClient.requestJson<{
      ok: true;
      adoption: { status: string; storageKind: string; kernelEffectId: string; postHash: string };
      effect: { effectId: string; state: string; undoable: boolean; preHash: string; postHash: string };
    }>("POST", `/api/spaces/${spaceAlpha.id}/nodes/leases/${d1FreshDisp.lease.leaseId}/adopt`, {
      expectedSourceSha256: briefV2Sha,
      expectedProposedSha256: briefV3Sha,
    });
    assert.equal(d1Adopted.ok, true);
    assert.equal(d1Adopted.adoption.status, "adopted");
    assert.equal(d1Adopted.adoption.storageKind, "space_mount");
    assert.equal(d1Adopted.effect.state, "Confirmed");
    assert.equal(d1Adopted.effect.undoable, true);
    assert.equal(d1Adopted.effect.preHash, briefV2Sha);
    assert.equal(d1Adopted.effect.postHash, briefV3Sha);
    assert.equal(fs.readFileSync(briefPath, "utf8"), briefV3Adopted);

    await expectApiError(
      () => ownerClient.requestJson("POST", `/api/spaces/${spaceAlpha.id}/nodes/leases/${d1FreshDisp.lease.leaseId}/adopt`, {}),
      409,
      /LeaseAlreadyAdopted/,
    );

    // Human edits file after governed write-back -> local Undo preserves human edit via ConflictPreservedUserEdit
    fs.writeFileSync(briefPath, briefV4Manual, "utf8");
    const d1Undo = await ownerClient.requestJson<{ status: string; conflictPath?: string }>(
      "POST",
      `/api/spaces/${spaceAlpha.id}/files/undo`,
      { effectId: d1Adopted.effect.effectId, confirm: true },
    );
    assert.equal(d1Undo.status, "ConflictPreservedUserEdit");
    assert.ok(d1Undo.conflictPath && fs.existsSync(d1Undo.conflictPath));
    assert.equal(fs.readFileSync(briefPath, "utf8"), briefV4Manual);

    // D2. create_derived_artifact into a not-yet-created nested subdirectory -> zero dir/file created pre-adopt -> adopted cleanly -> original untouched -> duplicate & overwrite blocked
    const derivedRelPath = "derived/editorial-brief-release.md";
    const derivedPath = path.join(localStorageRoot, derivedRelPath);
    assert.equal(fs.existsSync(path.dirname(derivedPath)), false, "Nested derived parent dir must not exist before dispatch");
    const d2Disp = await ownerClient.requestJson<{ lease: NodeTaskLease }>(
      "POST",
      `/api/spaces/${spaceAlpha.id}/nodes/dispatch`,
      {
        nodeId: "remote_wb_compute",
        taskKind: "transform_text_artifact",
        effectClass: "pure_read",
        payload: {
          spaceInput: {
            mode: "staged_version",
            path: "editorial-brief.md",
            expectedSha256: briefV4Sha,
            writeBack: { mode: "create_derived_artifact", targetRelativePath: derivedRelPath },
          },
          edits: [{ find: `MANUAL_V4_${dNonce}`, replace: `DERIVED_RELEASE_${dNonce}` }],
        },
      },
    );
    const d2Done = await waitLeaseSettled(spaceAlpha.id, d2Disp.lease.leaseId);
    assert.equal(d2Done.status, "completed");
    assert.equal(fs.existsSync(path.dirname(derivedPath)), false, "Nested derived parent dir must not be created before explicit adopt");
    assert.equal(fs.existsSync(derivedPath), false, "Derived artifact must not exist on disk before explicit adopt");
    assert.equal(fs.readFileSync(briefPath, "utf8"), briefV4Manual);

    const d2Adopted = await ownerClient.requestJson<{
      ok: true;
      adoption: { status: string; writeBackMode: string; postHash: string };
      effect: { state: string; postHash: string };
    }>("POST", `/api/spaces/${spaceAlpha.id}/nodes/leases/${d2Disp.lease.leaseId}/adopt`, {
      expectedSourceSha256: briefV4Sha,
      expectedProposedSha256: briefDerivedSha,
    });
    assert.equal(d2Adopted.adoption.status, "adopted");
    assert.equal(d2Adopted.adoption.writeBackMode, "create_derived_artifact");
    assert.equal(d2Adopted.effect.state, "Confirmed");
    assert.equal(fs.readFileSync(derivedPath, "utf8"), briefV4Derived);
    assert.equal(fs.readFileSync(briefPath, "utf8"), briefV4Manual);

    await expectApiError(
      () => ownerClient.requestJson("POST", `/api/spaces/${spaceAlpha.id}/nodes/leases/${d2Disp.lease.leaseId}/adopt`, {}),
      409,
      /LeaseAlreadyAdopted/,
    );
    await expectApiError(
      () => ownerClient.requestJson("POST", `/api/spaces/${spaceAlpha.id}/nodes/dispatch`, {
        nodeId: "remote_wb_compute",
        taskKind: "transform_text_artifact",
        effectClass: "pure_read",
        payload: {
          spaceInput: {
            mode: "staged_version",
            path: "editorial-brief.md",
            expectedSha256: briefV4Sha,
            writeBack: { mode: "create_derived_artifact", targetRelativePath: derivedRelPath },
          },
          edits: [{ find: `MANUAL_V4_${dNonce}`, replace: `OVERWRITE_BLOCKED_${dNonce}` }],
        },
      }),
      409,
      /PreStateMismatch/,
    );

    const wbAudit = await runner.call<{
      nodeChecks: Record<string, { noWorkspaceCopies: { ok: boolean; violation: string | null } }>;
    }>({
      cmd: "audit_remote_state",
      primaryPubId: nWb.primaryIdentity.pubId,
      nodeIds: ["remote_wb_compute"],
      forbiddenFilenames: ["editorial-brief.md", path.basename(derivedRelPath)],
      forbiddenSha256s: [briefV1Sha, briefV2Sha, briefV3Sha, briefV4Sha, briefDerivedSha],
      forbiddenMarkers: [`DRAFT_V1_${dNonce}`, `HUMAN_V2_${dNonce}`, `ADOPTED_V3_${dNonce}`, `MANUAL_V4_${dNonce}`],
    });
    assert.equal(wbAudit.nodeChecks["remote_wb_compute"]?.noWorkspaceCopies.ok, true);
    await runner.call({ cmd: "close_node", nodeId: "remote_wb_compute" });

    recordCheck(
      "stage_d_local_mount_governed_writeback",
      "reversible mountless remote node (irreversible=403) ran replace_source & create_derived_artifact: 0 mutation pre-adopt, pre-adopt edit blocked (409 StaleSourceVersion), re-dispatch adopted via Ring-0 2PC, duplicate adopt 409 LeaseAlreadyAdopted, post-writeback manual edit protected by ConflictPreservedUserEdit undo, existing derived overwrite blocked (409 PreStateMismatch)",
    );

    // ========================================================================
    // 13. Stage E — Remote Storage Node A + Remote Mountless Compute Node B
    //     + Zero-Mount Local Primary (J5 Independent Storage + B3 Exclusive Data)
    // ========================================================================
    const { space: spaceJ5 } = await ownerClient.createSpace({
      id: "sp_remote_j5",
      name: "Remote Separated J5 Space",
      mountedFolders: [],
    });
    assert.deepEqual(spaceJ5.mountedFolders, []);
    assert.deepEqual((await ownerClient.requestJson<{ notes: unknown[] }>("GET", `/api/spaces/${spaceJ5.id}/notes`)).notes, []);
    assert.deepEqual((await ownerClient.requestJson<{ canvases: unknown[] }>("GET", `/api/spaces/${spaceJ5.id}/canvases`)).canvases, []);

    const j5 = await runner.call<{
      storageRoot: string;
      j5Nonce: string;
      stageV1Marker: string;
      exclusiveSalesPath: string;
      exclusiveSalesTruth: LedgerTruth;
      reportPath: string;
      reportV1: { content: string; sha256: string; sizeBytes: number; ino: number };
      canaries: string[];
    }>({ cmd: "prepare_j5_storage" });
    assert.equal(fs.existsSync(j5.storageRoot), false, "Remote J5 storage root must not exist on local host");
    assert.equal(fs.existsSync(j5.exclusiveSalesPath), false, "Remote-only CSV must not exist on local host");
    assert.equal(fs.existsSync(j5.reportPath), false, "Remote-only report must not exist on local host");

    const nStorageA = await pairRemoteNode(spaceJ5.id, "remote_storage_a", {
      maxEffectClass: "reversible",
      allowedRoots: [j5.storageRoot],
      connect: true,
    });
    const nComputeB = await pairRemoteNode(spaceJ5.id, "remote_compute_b", {
      maxEffectClass: "pure_read",
      connect: true,
    });
    assert.notEqual(nStorageA.publicIdentity.pubId, nComputeB.publicIdentity.pubId);

    // E1. B3 node-exclusive real artifact computation on remote-only exclusive-sales.csv
    const b3Payload = { path: "exclusive-sales.csv", groupByColumn: "region" };
    const b3InputOnlySha = sha256Hex(JSON.stringify(b3Payload));
    const b3Disp = await ownerClient.requestJson<{ lease: NodeTaskLease }>(
      "POST",
      `/api/spaces/${spaceJ5.id}/nodes/dispatch`,
      { nodeId: "remote_storage_a", taskKind: "aggregate_csv_table", effectClass: "pure_read", payload: b3Payload },
    );
    const b3Done = await waitLeaseSettled<CsvArtifact>(spaceJ5.id, b3Disp.lease.leaseId);
    assert.equal(b3Done.status, "completed");
    assert.equal(b3Done.nodeId, "remote_storage_a");
    const b3Out = b3Done.result!.output!;
    assert.equal(b3Out.producedByNodeId, "remote_storage_a");
    assert.deepEqual(b3Out.sourceFiles, [
      { relativePath: "exclusive-sales.csv", bytes: j5.exclusiveSalesTruth.sizeBytes, sha256: j5.exclusiveSalesTruth.sha256 },
    ]);
    assert.equal(b3Out.artifact.rowCount, j5.exclusiveSalesTruth.rowCount);
    assert.equal(b3Out.artifact.columnStats.qty.sum, j5.exclusiveSalesTruth.qtySum);
    assert.equal(b3Out.artifact.columnStats.amount.sum, j5.exclusiveSalesTruth.amountSum);
    assert.equal(b3Out.artifact.groups.north?.sums.amount, j5.exclusiveSalesTruth.northSum);
    assert.equal(b3Out.artifact.groups.south?.sums.amount, j5.exclusiveSalesTruth.southSum);
    assert.equal(b3Out.artifactSha256, sha256Hex(JSON.stringify(b3Out.artifact)));
    assert.notEqual(b3Out.artifactSha256, b3InputOnlySha, "Artifact digest must not be input JSON SHA-256 echo");

    recordCheck(
      "stage_e_b3_remote_exclusive_artifact",
      `Remote-only exclusive-sales.csv computed on remote_storage_a over EasyTier (rowCount=3, amountSum=${j5.exclusiveSalesTruth.amountSum}, sha256=${j5.exclusiveSalesTruth.sha256.slice(0, 12)}…, artifactSha256!=inputEcho, file absent on local host)`,
    );

    // E2. Cross-machine independent storage handoff (sourceNodeId=remote_storage_a -> mountless remote_compute_b)
    //     + pre-adopt remote manual edit conflict (409 StaleSourceVersion, remote edit preserved)
    const eStageV2Human = `J5_HUMAN_V2_${j5.j5Nonce}`;
    const eStageV3Adopted = `J5_ADOPTED_V3_${j5.j5Nonce}`;
    const eStageLate = `J5_LATE_AFTER_REVOKE_${j5.j5Nonce}`;
    const eDriftDisp = await ownerClient.requestJson<{
      lease: NodeTaskLease;
      stagedInput: { sourceOrigin?: { kind: string; storageNodeId?: string }; writeBack?: { mode: string; mountRef: string } };
    }>("POST", `/api/spaces/${spaceJ5.id}/nodes/dispatch`, {
      nodeId: "remote_compute_b",
      taskKind: "transform_text_artifact",
      effectClass: "pure_read",
      payload: {
        spaceInput: {
          mode: "staged_version",
          sourceNodeId: "remote_storage_a",
          path: "notes/field-report.md",
          expectedSha256: j5.reportV1.sha256,
          storageTimeoutMs: 8_000,
          writeBack: { mode: "replace_source" },
        },
        edits: [{ find: j5.stageV1Marker, replace: `STALE_E2_${j5.j5Nonce}` }],
      },
    });
    assert.deepEqual(eDriftDisp.stagedInput.sourceOrigin, { kind: "storage_node", storageNodeId: "remote_storage_a" });
    assert.equal(eDriftDisp.stagedInput.writeBack?.mountRef, "node:remote_storage_a");
    const eDriftDone = await waitLeaseSettled(spaceJ5.id, eDriftDisp.lease.leaseId);
    assert.equal(eDriftDone.status, "completed");
    assert.equal(eDriftDone.result?.verification?.status, "verified_remote_source_pending_adopt");
    assert.equal(eDriftDone.result?.verification?.storageNodeId, "remote_storage_a");

    const preAdoptRemoteRead = await runner.call<{ existed: boolean; content: string; sha256: string }>({
      cmd: "read_j5_file",
      relativePath: "notes/field-report.md",
    });
    assert.equal(preAdoptRemoteRead.content, j5.reportV1.content, "Remote Storage Node A must remain v1 pre-adopt");

    // Manual edit directly on remote Storage Node A before adoption
    const eV2HumanContent = j5.reportV1.content.replace(j5.stageV1Marker, eStageV2Human);
    const eV2Human = await runner.call<{ content: string; sha256: string; sizeBytes: number; ino: number }>({
      cmd: "edit_j5_report",
      newContent: eV2HumanContent,
    });
    assert.notEqual(eV2Human.sha256, j5.reportV1.sha256);

    await expectApiError(
      () => ownerClient.requestJson("POST", `/api/spaces/${spaceJ5.id}/nodes/leases/${eDriftDisp.lease.leaseId}/adopt`, {
        storageTimeoutMs: 8_000,
      }),
      409,
      /StaleSourceVersion/,
    );
    const afterDriftRemoteRead = await runner.call<{ content: string; sha256: string }>({
      cmd: "read_j5_file",
      relativePath: "notes/field-report.md",
    });
    assert.equal(afterDriftRemoteRead.content, eV2HumanContent, "Remote manual edit must be preserved on stale adopt");

    // E3. Storage Node A offline -> 503 StorageNodeOffline (no silent substitution) -> reconnect recovery -> Ring-0 effects/egress_log + duplicate 409
    const eV3AdoptedContent = eV2HumanContent.replace(eStageV2Human, eStageV3Adopted);
    const eV3AdoptedSha = sha256Hex(Buffer.from(eV3AdoptedContent, "utf8"));
    const eV3Disp = await ownerClient.requestJson<{ lease: NodeTaskLease }>(
      "POST",
      `/api/spaces/${spaceJ5.id}/nodes/dispatch`,
      {
        nodeId: "remote_compute_b",
        taskKind: "transform_text_artifact",
        effectClass: "pure_read",
        payload: {
          spaceInput: {
            mode: "staged_version",
            sourceNodeId: "remote_storage_a",
            path: "notes/field-report.md",
            expectedSha256: eV2Human.sha256,
            storageTimeoutMs: 8_000,
            writeBack: { mode: "replace_source" },
          },
          edits: [{ find: eStageV2Human, replace: eStageV3Adopted }],
        },
      },
    );
    const eV3Done = await waitLeaseSettled(spaceJ5.id, eV3Disp.lease.leaseId);
    assert.equal(eV3Done.status, "completed");
    assert.equal(eV3Done.result?.verification?.status, "verified_remote_source_pending_adopt");

    // Stop Storage Node A -> verify explicit 503 StorageNodeOffline on both dispatch and adopt
    await runner.call({ cmd: "close_node", nodeId: "remote_storage_a" });
    await new Promise((r) => setTimeout(r, 120));

    await expectApiError(
      () => ownerClient.requestJson("POST", `/api/spaces/${spaceJ5.id}/nodes/dispatch`, {
        nodeId: "remote_compute_b",
        taskKind: "inspect_file_artifact",
        effectClass: "pure_read",
        payload: {
          spaceInput: {
            mode: "staged_version",
            sourceNodeId: "remote_storage_a",
            path: "notes/field-report.md",
            expectedSha256: eV2Human.sha256,
            storageTimeoutMs: 1_200,
          },
        },
      }),
      503,
      /StorageNodeOffline/,
    );
    await expectApiError(
      () => ownerClient.requestJson("POST", `/api/spaces/${spaceJ5.id}/nodes/leases/${eV3Disp.lease.leaseId}/adopt`, {
        storageTimeoutMs: 1_200,
      }),
      503,
      /StorageNodeOffline/,
    );
    assert.equal(
      (await runner.call<{ content: string }>({ cmd: "read_j5_file", relativePath: "notes/field-report.md" })).content,
      eV2HumanContent,
    );

    // Reconnect Storage Node A with same identity & persisted monotone.json -> adoption recovers & commits atomically
    await runner.call({
      cmd: "connect_node",
      nodeId: "remote_storage_a",
      primaryIdentity: nStorageA.primaryIdentity,
      transportMode: activeTransport.mode,
      directWsUrl,
      relayWsUrl,
      allowedRoots: [j5.storageRoot],
    });
    await new Promise((r) => setTimeout(r, 200));

    const eV3Adopted = await ownerClient.requestJson<{
      ok: true;
      adoption: { status: string; storageKind: string; storageNodeId: string; kernelEffectId: string; writeLeaseId: string; postHash: string };
      effect: { effectId: string; state: string; sinkId: string; preHash: string; postHash: string };
    }>("POST", `/api/spaces/${spaceJ5.id}/nodes/leases/${eV3Disp.lease.leaseId}/adopt`, {
      expectedSourceSha256: eV2Human.sha256,
      expectedProposedSha256: eV3AdoptedSha,
      storageTimeoutMs: 8_000,
    });
    assert.equal(eV3Adopted.ok, true);
    assert.equal(eV3Adopted.adoption.status, "adopted");
    assert.equal(eV3Adopted.adoption.storageKind, "storage_node");
    assert.equal(eV3Adopted.adoption.storageNodeId, "remote_storage_a");
    assert.equal(eV3Adopted.effect.state, "Confirmed");
    assert.equal(eV3Adopted.effect.sinkId, `node:remote_storage_a:${spaceJ5.id}`);
    assert.equal(eV3Adopted.effect.preHash, eV2Human.sha256);
    assert.equal(eV3Adopted.effect.postHash, eV3AdoptedSha);

    const committedRemoteRead = await runner.call<{ content: string; sha256: string }>({
      cmd: "read_j5_file",
      relativePath: "notes/field-report.md",
    });
    assert.equal(committedRemoteRead.content, eV3AdoptedContent);
    assert.equal(committedRemoteRead.sha256, eV3AdoptedSha);

    // Verify Ring-0 effects + egress_log + duplicate adopt 409 LeaseAlreadyAdopted
    const j5KernelEff = activeDaemon.kernel.getEffect(eV3Adopted.effect.effectId);
    assert.equal(j5KernelEff?.state, "Confirmed");
    assert.equal(j5KernelEff?.sink_id, `node:remote_storage_a:${spaceJ5.id}`);
    assert.ok(
      activeDaemon.kernel.getEgressLog().some(
        (row) => row.effect_id === eV3Adopted.effect.effectId && row.sink_id === `node:remote_storage_a:${spaceJ5.id}`,
      ),
      "Ring-0 egress_log must record remote storage node write-back",
    );
    await expectApiError(
      () => ownerClient.requestJson("POST", `/api/spaces/${spaceJ5.id}/nodes/leases/${eV3Disp.lease.leaseId}/adopt`, {
        storageTimeoutMs: 8_000,
      }),
      409,
      /LeaseAlreadyAdopted/,
    );

    // E3b. Blocker-3 assertions: localOnlyPaths pre-read fence, remote sourceNodeId diff_files, and Primary zero full-original disk retention
    await ownerClient.requestJson("PUT", `/api/spaces/${spaceJ5.id}/nodes/local-only-policy`, {
      localOnlyPaths: ["exclusive-sales.csv"],
    });
    const leasesBeforePinBlock = (
      await ownerClient.requestJson<{ leases: LeaseWithResult[] }>("GET", `/api/spaces/${spaceJ5.id}/nodes/leases`)
    ).leases.length;
    await expectApiError(
      () =>
        ownerClient.requestJson("POST", `/api/spaces/${spaceJ5.id}/nodes/dispatch`, {
          nodeId: "remote_compute_b",
          taskKind: "aggregate_csv_table",
          effectClass: "pure_read",
          payload: {
            spaceInput: {
              mode: "staged_version",
              sourceNodeId: "remote_storage_a",
              path: "exclusive-sales.csv",
              expectedSha256: j5.exclusiveSalesTruth.sha256,
              storageTimeoutMs: 8_000,
            },
          },
        }),
      403,
      /SourcePinnedLocalOnly/,
    );
    const leasesAfterPinBlock = (
      await ownerClient.requestJson<{ leases: LeaseWithResult[] }>("GET", `/api/spaces/${spaceJ5.id}/nodes/leases`)
    ).leases.length;
    assert.equal(leasesAfterPinBlock, leasesBeforePinBlock, "localOnlyPaths fence must reject before allocating any storage fetch lease");
    const selfAllowedOnStorageA = await ownerClient.requestJson<{ lease: NodeTaskLease }>(
      "POST",
      `/api/spaces/${spaceJ5.id}/nodes/dispatch`,
      {
        nodeId: "remote_storage_a",
        taskKind: "inspect_file_artifact",
        effectClass: "pure_read",
        payload: { path: "exclusive-sales.csv" },
      },
    );
    assert.equal((await waitLeaseSettled(spaceJ5.id, selfAllowedOnStorageA.lease.leaseId)).status, "completed");
    await ownerClient.requestJson("PUT", `/api/spaces/${spaceJ5.id}/nodes/local-only-policy`, { localOnlyPaths: [] });

    const remoteDiffDisp = await ownerClient.requestJson<{ lease: NodeTaskLease }>(
      "POST",
      `/api/spaces/${spaceJ5.id}/nodes/dispatch`,
      {
        nodeId: "remote_compute_b",
        taskKind: "diff_files",
        effectClass: "pure_read",
        payload: {
          spaceInput: {
            mode: "staged_version",
            sourceNodeId: "remote_storage_a",
            leftPath: "exclusive-sales.csv",
            expectedLeftSha256: j5.exclusiveSalesTruth.sha256,
            rightPath: "notes/field-report.md",
            expectedRightSha256: eV3AdoptedSha,
            storageTimeoutMs: 8_000,
          },
        },
      },
    );
    const remoteDiffDone = await waitLeaseSettled<{ identical: boolean; addedLines: number; removedLines: number }>(
      spaceJ5.id,
      remoteDiffDisp.lease.leaseId,
    );
    assert.equal(remoteDiffDone.status, "completed");
    assert.equal(remoteDiffDone.result?.output?.artifact.identical, false);

    // Verify Primary zero full-original disk retention across all fetch_versioned_source envelopes in artifacts/<cmp>/nodes
    const j5PrimaryNodesDir = path.join(activeDaemon.envelopeStore.artifactsRoot, spaceJ5.compartmentId, "nodes");
    let verifiedOmittedFetchEnvelopes = 0;
    for (const fname of fs.readdirSync(j5PrimaryNodesDir).filter((f) => f.endsWith(".enc.json"))) {
      const artId = fname.replace(/\.enc\.json$/, "");
      const loadedEnv = activeDaemon.envelopeStore.loadCompartmentArtifact<Record<string, unknown>>(
        spaceJ5.compartmentId,
        "nodes",
        artId,
      );
      if (!loadedEnv) continue;
      const outObj = (loadedEnv.output ?? null) as { taskKind?: string; artifact?: Record<string, unknown> } | null;
      if (outObj?.taskKind === "fetch_versioned_source") {
        verifiedOmittedFetchEnvelopes += 1;
        assert.equal(loadedEnv.contentOmittedOnPrimary, true);
        assert.equal("content" in (outObj.artifact ?? {}), false);
        const dumped = JSON.stringify(loadedEnv);
        for (const canary of [...j5.canaries, eStageV2Human, eStageV3Adopted]) {
          assert.equal(dumped.includes(canary), false, `Primary fetch_versioned_source envelope retained original content canary`);
        }
      }
    }
    assert.ok(verifiedOmittedFetchEnvelopes >= 1, "Expected scrubbed fetch_versioned_source metadata envelopes on Primary");

    // E4. Revoke Storage Node A & Compute Node B: intercept in-flight & late results + live blind-relay zero-plaintext check
    const ePendingAdoptDisp = await ownerClient.requestJson<{ lease: NodeTaskLease }>(
      "POST",
      `/api/spaces/${spaceJ5.id}/nodes/dispatch`,
      {
        nodeId: "remote_compute_b",
        taskKind: "transform_text_artifact",
        effectClass: "pure_read",
        payload: {
          spaceInput: {
            mode: "staged_version",
            sourceNodeId: "remote_storage_a",
            path: "notes/field-report.md",
            expectedSha256: eV3AdoptedSha,
            storageTimeoutMs: 8_000,
            writeBack: { mode: "replace_source" },
          },
          edits: [{ find: eStageV3Adopted, replace: `AFTER_STORAGE_REVOKE_${j5.j5Nonce}` }],
        },
      },
    );
    await waitLeaseSettled(spaceJ5.id, ePendingAdoptDisp.lease.leaseId);

    // Pair unconnected mountless node so its staged TASK_DISPATCH sits live in the blind relay queue during revocation
    const nComputeLate = await pairRemoteNode(spaceJ5.id, "remote_compute_late", {
      maxEffectClass: "pure_read",
      connect: false,
    });
    const eInFlightDisp = await ownerClient.requestJson<{ lease: NodeTaskLease }>(
      "POST",
      `/api/spaces/${spaceJ5.id}/nodes/dispatch`,
      {
        nodeId: "remote_compute_late",
        taskKind: "transform_text_artifact",
        effectClass: "pure_read",
        payload: {
          spaceInput: {
            mode: "staged_version",
            sourceNodeId: "remote_storage_a",
            path: "notes/field-report.md",
            expectedSha256: eV3AdoptedSha,
            storageTimeoutMs: 8_000,
            writeBack: { mode: "replace_source" },
          },
          edits: [{ find: eStageV3Adopted, replace: eStageLate }],
        },
      },
    );

    const allStageCanaries = [
      runNonce,
      item1,
      item2,
      item3,
      item4,
      unauthCanary,
      decoy.decoyCanary,
      `DRAFT_V1_${dNonce}`,
      `HUMAN_V2_${dNonce}`,
      `ADOPTED_V3_${dNonce}`,
      `MANUAL_V4_${dNonce}`,
      `DERIVED_RELEASE_${dNonce}`,
      ...j5.canaries,
      eStageV2Human,
      eStageV3Adopted,
      eStageLate,
      "field-report.md",
      "exclusive-sales.csv",
      "editorial-brief.md",
    ];
    let liveQueuedObserved = 0;
    if (activeTransport.mode === "standby_relay") {
      const liveRelayAudit = await runner.call<{
        active: boolean;
        status: { queuedEnvelopeCount: number; queuedBytes: number };
        leakedCanaries: string[];
      }>({ cmd: "inspect_relay", canaries: allStageCanaries });
      liveQueuedObserved = liveRelayAudit.status.queuedEnvelopeCount;
      assert.ok(liveQueuedObserved >= 1, "Expected live sealed envelope queued in blind relay for remote_compute_late");
      assert.deepEqual(liveRelayAudit.leakedCanaries, [], "Live blind relay opaque queue must contain 0 plaintext canary bytes");
    }

    // Revoke Storage Node A -> pending adopt blocked (409 StorageNodeRevokedOrUnauthorized) & in-flight late result intercepted (409 StaleSourceVersion)
    await ownerClient.requestJson("POST", "/api/nodes/remote_storage_a/revoke", {});
    await expectApiError(
      () => ownerClient.requestJson("POST", `/api/spaces/${spaceJ5.id}/nodes/leases/${ePendingAdoptDisp.lease.leaseId}/adopt`, {
        storageTimeoutMs: 8_000,
      }),
      409,
      /StorageNodeRevokedOrUnauthorized/,
    );

    const lateJ5Proposed = eV3AdoptedContent.replace(eStageV3Adopted, eStageLate);
    const lateJ5Artifact = {
      relativePath: "notes/field-report.md",
      baseSha256: eV3AdoptedSha,
      baseBytes: Buffer.byteLength(eV3AdoptedContent, "utf8"),
      proposedContent: lateJ5Proposed,
      proposedSha256: sha256Hex(Buffer.from(lateJ5Proposed, "utf8")),
      proposedBytes: Buffer.byteLength(lateJ5Proposed, "utf8"),
      unifiedDiff: "",
      addedLines: 1,
      removedLines: 1,
      appliedEditCount: 1,
    };
    const lateJ5Output = {
      taskKind: "transform_text_artifact",
      producedByNodeId: "remote_compute_late",
      inputMode: "staged_space_version",
      sourceFiles: [{ relativePath: "notes/field-report.md", bytes: Buffer.byteLength(eV3AdoptedContent, "utf8"), sha256: eV3AdoptedSha }],
      artifact: lateJ5Artifact,
      artifactSha256: sha256Hex(JSON.stringify(lateJ5Artifact)),
      truncated: false,
    };
    const lateJ5Env = (
      await runner.call<{ envelope: E2eeEnvelopeV1 }>({
        cmd: "seal_late_result",
        nodeId: "remote_compute_late",
        primaryIdentity: nComputeLate.primaryIdentity,
        leaseId: eInFlightDisp.lease.leaseId,
        fencingToken: eInFlightDisp.lease.fencingToken,
        authorityEpoch: eInFlightDisp.lease.authorityEpoch,
        seqNo: 1,
        output: lateJ5Output,
      })
    ).envelope;
    await expectApiError(
      () => ownerClient.requestJson("POST", `/api/spaces/${spaceJ5.id}/nodes/leases/${eInFlightDisp.lease.leaseId}/submit`, {
        envelope: lateJ5Env,
      }),
      409,
      /StaleSourceVersion/,
    );
    const { leases: j5FinalLeases } = await ownerClient.requestJson<{ leases: LeaseWithResult[] }>(
      "GET",
      `/api/spaces/${spaceJ5.id}/nodes/leases?includeResults=true`,
    );
    const fencedInFlight = j5FinalLeases.find((l) => l.leaseId === eInFlightDisp.lease.leaseId);
    assert.equal(fencedInFlight?.status, "fenced_revoked");
    assert.deepEqual(fencedInFlight?.result?.verification?.driftReasons, ["storage_node_revoked"]);
    await expectApiError(
      () => ownerClient.requestJson("POST", `/api/spaces/${spaceJ5.id}/nodes/leases/${eInFlightDisp.lease.leaseId}/adopt`, {}),
      409,
      /LeaseNotAdoptable/,
    );

    // Revoke Compute Node B -> new dispatch 409 NodeNotActive & remote-signed late result 409 StaleFencingToken
    await ownerClient.requestJson("POST", "/api/nodes/remote_compute_b/revoke", {});
    await expectApiError(
      () => ownerClient.requestJson("POST", `/api/spaces/${spaceJ5.id}/nodes/dispatch`, {
        nodeId: "remote_compute_b", taskKind: "inspect_file_artifact", effectClass: "pure_read", payload: { path: "notes/field-report.md" },
      }),
      409,
      /NodeNotActive/,
    );
    const lateComputeBEnv = (
      await runner.call<{ envelope: E2eeEnvelopeV1 }>({
        cmd: "seal_late_result",
        nodeId: "remote_compute_b",
        primaryIdentity: nComputeB.primaryIdentity,
        leaseId: eV3Disp.lease.leaseId,
        fencingToken: eV3Disp.lease.fencingToken,
        authorityEpoch: eV3Disp.lease.authorityEpoch,
        seqNo: 999,
      })
    ).envelope;
    await expectApiError(
      () => ownerClient.requestJson("POST", `/api/spaces/${spaceJ5.id}/nodes/leases/${eV3Disp.lease.leaseId}/submit`, {
        envelope: lateComputeBEnv,
      }),
      409,
      /StaleFencingToken/,
    );

    // Confirm remote storage file unchanged post-revocations, Compute Node B has zero workspace copies, and final blind relay has zero plaintext
    assert.equal(
      (await runner.call<{ content: string }>({ cmd: "read_j5_file", relativePath: "notes/field-report.md" })).content,
      eV3AdoptedContent,
    );
    const j5ComputeAudit = await runner.call<{
      nodeChecks: Record<string, { noWorkspaceCopies: { ok: boolean; violation: string | null } }>;
    }>({
      cmd: "audit_remote_state",
      primaryPubId: nComputeB.primaryIdentity.pubId,
      nodeIds: ["remote_compute_b"],
      forbiddenFilenames: ["field-report.md", "exclusive-sales.csv"],
      forbiddenSha256s: [j5.reportV1.sha256, eV2Human.sha256, eV3AdoptedSha, j5.exclusiveSalesTruth.sha256],
      forbiddenMarkers: [...j5.canaries, eStageV2Human, eStageV3Adopted],
    });
    assert.equal(j5ComputeAudit.nodeChecks["remote_compute_b"]?.noWorkspaceCopies.ok, true);
    if (activeTransport.mode === "standby_relay") {
      const finalRelayAudit = await runner.call<{ leakedCanaries: string[] }>({
        cmd: "inspect_relay",
        canaries: allStageCanaries,
      });
      assert.deepEqual(finalRelayAudit.leakedCanaries, [], "Final blind relay audit must contain 0 plaintext canary bytes");
    }

    recordCheck(
      "stage_e_j5_remote_storage_handoff_writeback",
      `Zero-mount local Primary + remote Storage Node A + remote mountless Compute Node B over EasyTier: pre-adopt remote edit blocked (409 StaleSourceVersion), offline Storage Node A returned 503 StorageNodeOffline (no silent fallback) & recovered on reconnect, Ring-0 Confirmed + egress_log recorded (${eV3Adopted.effect.effectId}), duplicate adopt 409 LeaseAlreadyAdopted, revoking Storage Node A intercepted pending adopt (409) & in-flight late result (409 StaleSourceVersion / storage_node_revoked), revoking Compute Node B blocked dispatch (409) & late result (409 StaleFencingToken), blind relay queued=${liveQueuedObserved} with 0 plaintext leaks`,
    );
  } catch (err) {
    runError = err instanceof Error ? err.stack ?? err.message : String(err);
    process.exitCode = 1;
  } finally {
    if (runner) await runner.shutdown().catch(() => {});
    if (tunnel && tunnel.exitCode === null) {
      tunnel.kill("SIGTERM");
      await new Promise<void>((r) => tunnel!.once("exit", () => r()));
    }
    if (daemon) await daemon.close().catch(() => {});

    let remoteTempDirExists: boolean | null = null;
    let lingeringRunnerCount: number | null = null;
    let lingeringRelayBound: boolean | null = null;
    if (remoteTempDir && SAFE_REMOTE_TMP_RX.test(remoteTempDir)) {
      try {
        const portCheck = relayPortForCleanupCheck
          ? `ss -ltnH | grep ':${relayPortForCleanupCheck} ' | wc -l`
          : "echo 0";
        const safeProcPattern = `[/]${remoteTempDir.slice(1)}/evals/device-journey/remote-worker-runner.ts`;
        const out = execFileSync(
          "ssh",
          [
            ...SSH_BASE_OPTS,
            sshAlias,
            `rm -rf '${remoteTempDir}' && echo "EXISTS=$(test -e '${remoteTempDir}' && echo 1 || echo 0)" && echo "PROCS=$(pgrep -f '${safeProcPattern}' | wc -l)" && echo "PORT=$(${portCheck})"`,
          ],
          { encoding: "utf8", timeout: 10_000 },
        );
        remoteTempDirExists = /EXISTS=1/.test(out);
        lingeringRunnerCount = Number(/PROCS=(\d+)/.exec(out)?.[1] ?? -1);
        lingeringRelayBound = Number(/PORT=(\d+)/.exec(out)?.[1] ?? -1) > 0;
      } catch (cleanErr) {
        cleanupEvidence.remoteCleanupError = cleanErr instanceof Error ? cleanErr.message : String(cleanErr);
      }
    }

    fs.rmSync(localTempDir, { recursive: true, force: true });
    cleanupEvidence = {
      ...cleanupEvidence,
      localTempDir,
      localTempDirExists: fs.existsSync(localTempDir),
      remoteTempDir: remoteTempDir || null,
      remoteTempDirExists,
      lingeringRunnerCount,
      lingeringRelayBound,
    };
  }

  const report = {
    ok: runError === null,
    sshAlias,
    local: localInfo,
    remote: remoteInfo,
    transport: activeTransport,
    transfer: transferStats,
    checks,
    gaps,
    cleanupEvidence,
    ...(runError ? { error: runError } : {}),
  };

  const reportOutPath = parsed.values["report-out"]?.trim();
  if (reportOutPath) {
    const fp16 = (v: string | null | undefined) => (v ? `sha256_16:${sha256Hex(v).slice(0, 16)}` : null);
    const sanitizedReport = {
      schemaVersion: 1,
      generatedAtIso: new Date().toISOString(),
      ok: report.ok,
      sshAliasFingerprint: fp16(sshAlias),
      local: {
        platform: localInfo.platform,
        arch: localInfo.arch,
        release: localInfo.release,
        nodeVersion: localInfo.nodeVersion,
        bootIdPrefix: localInfo.bootId.slice(0, 8),
        hostnameFingerprint: fp16(localInfo.hostname),
      },
      remote: remoteInfo
        ? {
            platform: remoteInfo.platform,
            arch: remoteInfo.arch,
            release: remoteInfo.release,
            nodeVersion: remoteInfo.nodeVersion,
            bootIdPrefix: remoteInfo.bootId.slice(0, 8),
            hostnameFingerprint: fp16(remoteInfo.hostname),
            privateRfc1918MeshVerified:
              isPrivateRfc1918Ipv4(remoteInfo.sshClientIp) && isPrivateRfc1918Ipv4(remoteInfo.sshServerIp),
          }
        : null,
      transport: activeTransport
        ? {
            channel: activeTransport.channel,
            localLoopbackOnly: activeTransport.localDaemonBind.startsWith("127.0.0.1:"),
            remotePrivateMeshOnly: activeTransport.remoteListenerBindings.every((b) => !b.startsWith("0.0.0.0:")),
          }
        : null,
      transfer: transferStats,
      checks,
      gaps,
      cleanupVerified: {
        localTempDirExists: Boolean(cleanupEvidence.localTempDirExists),
        remoteTempDirExists: Boolean(cleanupEvidence.remoteTempDirExists),
        lingeringRunnerCount: cleanupEvidence.lingeringRunnerCount ?? null,
        lingeringRelayBound: Boolean(cleanupEvidence.lingeringRelayBound),
      },
      ...(runError ? { error: runError } : {}),
    };
    fs.mkdirSync(path.dirname(path.resolve(reportOutPath)), { recursive: true });
    fs.writeFileSync(path.resolve(reportOutPath), `${JSON.stringify(sanitizedReport, null, 2)}\n`, "utf8");
  }

  if (parsed.values.json) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  console.log(`\n=== Silan P1 Real Dual-Machine Storage-Compute Verification (${report.ok ? "PASS" : "FAIL"}) ===`);
  console.log(`Local : ${localInfo.user}@${localInfo.hostname} (${localInfo.platform}/${localInfo.arch}, ${localInfo.nodeVersion}, boot=${localInfo.bootId})`);
  if (remoteInfo) {
    console.log(`Remote: ${remoteInfo.user}@${remoteInfo.hostname} (${remoteInfo.platform}/${remoteInfo.arch}, ${remoteInfo.nodeVersion}, boot=${remoteInfo.bootId}, ssh=${remoteInfo.sshClientIp}->${remoteInfo.sshServerIp})`);
  }
  if (activeTransport) {
    console.log(`Transport: ${activeTransport.channel} | daemon=${activeTransport.localDaemonBind} | remoteBind=${activeTransport.remoteListenerBindings.join("; ")}`);
  }
  console.log(`Minimal Transfer: ${transferStats.sourceFileCount} .ts files + ${transferStats.npmPackageCount} pure-JS packages (${(transferStats.compressedBytes / 1024).toFixed(1)} KiB tar.gz)`);
  console.log("Checks:");
  for (const c of checks) console.log(`  [PASS] ${c.id}: ${c.detail}`);
  if (gaps.length > 0) {
    console.log("Honest Scope / Gaps:");
    for (const g of gaps) console.log(`  - ${g}`);
  }
  console.log(`Cleanup: ${JSON.stringify(cleanupEvidence)}`);
  if (runError) console.error(`\nERROR:\n${runError}`);
}

await main();
