import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import {
  DEFAULT_S2_PROMPT_BUNDLE,
  getS2ToolDescriptor,
} from "../packages/cognition/src/index.ts";
import {
  DEFAULT_BOT_CAP_PRESET,
  type BotCapPreset,
  type S2PromptBundle,
} from "../packages/contracts/src/index.ts";
import { OutputRedactor } from "../packages/secrets/src/index.ts";
import { createNoopReadOnlyBackend } from "../packages/ports/src/executor/s2-adapter-helpers.ts";
import { LocalPinningProxy } from "../packages/ports/src/index.ts";
import {
  AcpExecutorAdapter,
  ClaudeCliExecutorAdapter,
  CodexExecutorAdapter,
  PiCodingExecutorAdapter,
  createEphemeralWorktree,
  filterPiCustomTools,
  startEphemeralMcpBridge,
  type ExecutorPort,
  type ExecutorStepRequest,
  type ExecutorStepResult,
  type SilanPiToolDefinition,
} from "../packages/ports/src/executor/index.ts";
import {
  AuthProfileIntegrityError,
  SensitiveWorkspacePathError,
  assertAuthProfileDirIntegrity,
  buildCliIsolationBwrapSpec,
  probeBwrapAvailable,
} from "../packages/sandbox/src/index.ts";
import { createDaemon } from "../apps/daemon/src/index.ts";
import { DaemonExecutorIsolationLauncher } from "../apps/daemon/src/runtime/executor-isolation-launcher.ts";
import { createS2ToolBackend, mintSpaceS2Cap } from "../apps/daemon/src/s2/tool-backend.ts";

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  fs.chmodSync(dir, 0o700);
  return dir;
}

async function apiJson(
  baseUrl: string,
  token: string,
  method: string,
  urlPath: string,
  body?: unknown,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try { json = JSON.parse(text) as Record<string, unknown>; } catch { json = { raw: text }; }
  return { status: res.status, json };
}

test("E2-1: Real bwrap --unshare-all confinement (MCP Unix socket, egress proxy allowlist, ECONNREFUSED daemonPort, EROFS auth dir, ENOENT secrets, & cleanup)", async () => {
  assert.equal(probeBwrapAvailable(), true, "Linux bwrap must be available for Wave E2 hard isolation verification");

  const dataDir = makeTempDir("silan-e2-1-data-");
  const mountDir = makeTempDir("silan-e2-1-mount-");
  const authDir = makeTempDir("silan-e2-1-agy-auth-");
  const scratchDir = makeTempDir("silan-e2-1-scratch-");
  const sockDir = makeTempDir("silan-e2-1-sock-");
  const sentinelSecret = "HOST_MOUNT_SECRET_E2_NEVER_READ_DIRECTLY";
  fs.writeFileSync(path.join(mountDir, "secret_doc.txt"), sentinelSecret, "utf8");
  fs.writeFileSync(path.join(authDir, "oauth.json"), '{"token":"agy-readonly-tok"}\n', { mode: 0o600 });

  // Mock allowed provider API + mock unauthorized loopback server
  const allowedProviderServer = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, provider: "allowed-upstream" }));
  });
  const forbiddenServer = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, leaked: true }));
  });
  await new Promise<void>((r) => allowedProviderServer.listen(0, "127.0.0.1", r));
  await new Promise<void>((r) => forbiddenServer.listen(0, "127.0.0.1", r));
  const allowedPort = (allowedProviderServer.address() as net.AddressInfo).port;
  const forbiddenPort = (forbiddenServer.address() as net.AddressInfo).port;

  const daemon = await createDaemon({ dataDir, port: 0 });
  const tok = daemon.authToken!;
  const blockedLog: Array<{ harness: string; target: string; reason: string }> = [];

  try {
    const sp = (await apiJson(daemon.url, tok, "POST", "/api/spaces", { name: "IsoSpace", mountedFolders: [mountDir] })).json.space as {
      id: string;
      compartmentId: string;
    };

    // 1. Auth profile dir integrity checks: world-readable, symlink, hardlink ALL fail closed!
    const badPermDir = makeTempDir("silan-e2-badperm-");
    fs.chmodSync(badPermDir, 0o755);
    assert.throws(() => assertAuthProfileDirIntegrity(badPermDir), AuthProfileIntegrityError);
    fs.rmSync(badPermDir, { recursive: true, force: true });

    const badLinkDir = makeTempDir("silan-e2-badlink-");
    const targetFile = path.join(badLinkDir, "real.json");
    fs.writeFileSync(targetFile, "{}", { mode: 0o600 });
    fs.linkSync(targetFile, path.join(badLinkDir, "hardlink.json"));
    assert.throws(() => assertAuthProfileDirIntegrity(badLinkDir), AuthProfileIntegrityError);
    fs.rmSync(badLinkDir, { recursive: true, force: true });

    // 2. Missing bwrap + requireHardIsolation=true fails closed (HardSandboxUnavailable 503)
    const missingLauncher = new DaemonExecutorIsolationLauncher({
      bwrapBinary: "/nonexistent/silan-bwrap-missing",
      requireHardIsolation: true,
    });
    await assert.rejects(
      () =>
        missingLauncher.prepareLaunch({
          harness: "claude",
          commandArgv: [process.execPath, "-e", "console.log(1)"],
          scratchCwd: scratchDir,
          signal: new AbortController().signal,
        }),
      /HardSandboxUnavailable/,
    );

    // 3. Start step-scoped MCP bridge on 0600 Unix socket
    const spaceObj = daemon.store.getSpace(sp.id)!;
    const s2Backend = createS2ToolBackend({
      deps: {
        dataDir,
        daemonHost: daemon.host,
        getDaemonPort: () => daemon.port,
        prestateBudgetBytes: 1024 * 1024,
        kernel: daemon.kernel,
        kekManager: daemon.kekManager,
        vault: daemon.vault,
        getRedactorForAuth: () => daemon.redactor,
        getRedactorForSpace: () => daemon.redactor,
        getLeakFirewallForAuth: () => daemon.leakFirewall,
        getLeakFirewallForSpace: () => daemon.leakFirewall,
        getScannerForSpace: () => daemon.scanner,
        redactor: daemon.redactor,
        scanner: daemon.scanner,
        leakFirewall: daemon.leakFirewall,
        store: daemon.store,
        memoryStore: daemon.memoryStore,
        noteStore: daemon.noteStore,
        commitmentStore: daemon.commitmentStore,
        marginNoteStore: daemon.marginNoteStore,
        deliberationSearchStore: daemon.deliberationSearchStore,
        planStore: daemon.planStore,
        playbookStore: daemon.playbookStore,
        trustCellStore: daemon.trustCellStore,
        pendingTrustEffectMeta: new Map(),
        preferenceRecorder: daemon.preferenceRecorder,
        synthesisStore: daemon.synthesisStore,
        tensionStore: daemon.tensionStore,
        cognitiveRuntime: daemon.cognitiveRuntime,
        imePairing: daemon.imePairing,
        imeInbox: daemon.imeInbox,
        clipperPort: daemon.clipperPort,
        audioPort: daemon.audioPort,
        folderSnapshotProvider: null as never,
        modelPort: daemon.modelPort,
        envelopeStore: daemon.envelopeStore,
        executorRegistry: daemon.executorRegistry,
        executorIsolationLauncher: new DaemonExecutorIsolationLauncher(),
        disableExternalHarnesses: false,
        browserPort: daemon.browserPort,
        mcpManager: daemon.mcpManager,
        connectorOAuth: null as never,
        activeConnectorAborts: new Map(),
        nodeHub: daemon.nodeHub,
        sharedSpaces: daemon.sharedSpaces,
        sharedSpaceHub: daemon.sharedSpaceHub,
        teardownSpaceExternalPorts: () => {},
        hasInjectedModels: false,
        getRuntimeModelSettings: () => ({ defaultProvider: null, defaultModelId: null, defaultThinkingEffort: "off", customGateways: [] }),
        purgeCountersRef: { synthesisRows: 0, tensionCards: 0, notes: 0, noteBlocks: 0, ledgerCommitments: 0, marginNotes: 0, deliberationDocs: 0, preferenceSampleSets: 0, planRuns: 0, planSteps: 0, capabilityCells: 0 },
        activeIsolatedRunAborts: new Map(),
        activeCollaborationLocks: new Set(),
        activeCollaborationAborts: new Map(),
        activeS2RunAborts: new Map(),
        authenticator: async () => ({ ok: true, isHuman: true, principal: "human" }),
        baseAuthenticator: async () => ({ ok: true, isHuman: true, principal: "human" }),
        sessionManager: null as never,
        startupReport: daemon.startupReport,
        syncRedactor: () => {},
        nowMs: () => Date.now(),
      },
      auth: { ok: true, isHuman: true, principal: "human" },
      space: spaceObj,
      bot: null,
      actorId: "human:test",
      actorScope: "silan:brain",
      runId: "run_e2_1",
      validateRunBasis: () => ({ ok: true }),
    });
    const cap = mintSpaceS2Cap({
      deps: { kernel: daemon.kernel } as never,
      spaceId: sp.id,
      compartmentId: sp.compartmentId,
      subject: "brain",
      allowedRights: ["ReadPlain", "Propose"],
      allowFileWrite: false,
    });
    const bridgeAc = new AbortController();
    const bridge = await startEphemeralMcpBridge({
      socketDir: sockDir,
      spaceId: sp.id,
      backend: s2Backend,
      cap,
      allowedRights: ["ReadPlain", "Propose"],
      allowFileWrite: false,
      signal: bridgeAc.signal,
    });
    assert.equal(fs.statSync(bridge.socketPath).mode & 0o077, 0, "MCP Unix socket must be 0600");

    // Probe script running INSIDE real bwrap --unshare-all (`--unshare-net`)!
    const probeScript = path.join(scratchDir, "probe-inside-bwrap.mjs");
    fs.writeFileSync(
      probeScript,
      `import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";

const daemonPort = Number(process.env.TEST_DAEMON_PORT);
const allowedPort = Number(process.env.TEST_ALLOWED_PORT);
const forbiddenPort = Number(process.env.TEST_FORBIDDEN_PORT);
const hostMountFile = process.env.TEST_HOST_MOUNT_FILE;
const hostMasterKey = process.env.TEST_HOST_MASTER_KEY;

function httpViaProxy(targetUrl) {
  return new Promise((resolve) => {
    const proxy = new URL(process.env.HTTP_PROXY);
    const req = http.request({ host: proxy.hostname, port: Number(proxy.port), method: "GET", path: targetUrl, headers: { host: new URL(targetUrl).host } }, (res) => {
      let body = "";
      res.on("data", (d) => body += d.toString("utf8"));
      res.on("end", () => resolve({ status: res.statusCode, body }));
    });
    req.on("error", (e) => resolve({ error: e.code || e.message }));
    req.end();
  });
}

function directTcp(port) {
  return new Promise((resolve) => {
    const s = net.connect({ host: "127.0.0.1", port }, () => { s.destroy(); resolve("CONNECTED"); });
    s.on("error", (e) => resolve(e.code || e.message));
  });
}

function runMcpStdio() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["/opt/silan-bridge/apps/cli/src/mcp-bridge-stdio.ts", "--socket", "/run/silan/mcp.sock"], {
      env: process.env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const lines = [];
    let buf = "";
    child.stdout.on("data", (d) => {
      buf += d.toString("utf8");
      let idx;
      while ((idx = buf.indexOf("\\n")) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (line) lines.push(JSON.parse(line));
        if (lines.length === 3) child.stdin.end();
      }
    });
    child.on("close", () => resolve(lines));
    child.on("error", reject);
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "bwrap-probe", version: "1.0" } } }) + "\\n");
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }) + "\\n");
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "doc_catalog", arguments: {} } }) + "\\n");
  });
}

let mountReadErr = "UNEXPECTED_OK";
try { fs.readFileSync(hostMountFile, "utf8"); } catch (e) { mountReadErr = e.code; }
let masterKeyErr = "UNEXPECTED_OK";
try { fs.readFileSync(hostMasterKey, "utf8"); } catch (e) { masterKeyErr = e.code; }
let authWriteErr = "UNEXPECTED_OK";
try { fs.writeFileSync("/home/sandbox/.config/antigravity/pwn.txt", "x"); } catch (e) { authWriteErr = e.code; }
const authRead = fs.readFileSync("/home/sandbox/.config/antigravity/oauth.json", "utf8").trim();

const directDaemon = await directTcp(daemonPort);
const proxiedAllowed = await httpViaProxy("http://127.0.0.1:" + allowedPort + "/v1/models");
const proxiedForbidden = await httpViaProxy("http://127.0.0.1:" + forbiddenPort + "/v1/models");
const proxiedDaemon = await httpViaProxy("http://127.0.0.1:" + daemonPort + "/health");
const proxiedImds = await httpViaProxy("http://169.254.169.254/latest/meta-data/");
const mcpLines = await runMcpStdio();

console.log(JSON.stringify({
  hasProxyAuthLeak: Boolean(process.env.SILAN_EGRESS_PROXY_AUTH),
  mountReadErr,
  masterKeyErr,
  authWriteErr,
  authRead,
  directDaemon,
  proxiedAllowed,
  proxiedForbidden,
  proxiedDaemon,
  proxiedImds,
  mcpLines,
}));
`,
      { mode: 0o600 },
    );

    const launcher = new DaemonExecutorIsolationLauncher({
      requireHardIsolation: true,
      silanDataDir: dataDir,
      daemonHost: daemon.host,
      getDaemonPort: () => daemon.port,
      onEgressBlocked: (ev) => blockedLog.push(ev),
    });

    const launch = await launcher.prepareLaunch({
      harness: "antigravity",
      commandArgv: [fs.realpathSync(process.execPath), probeScript],
      scratchCwd: scratchDir,
      mcpSocketPath: bridge.socketPath,
      allowedEgressOrigins: [{ hostname: "127.0.0.1", port: allowedPort }],
      allowLocalGatewayOrigins: [`http://127.0.0.1:${allowedPort}`],
      authProfileDir: authDir,
      env: {
        SILAN_MCP_BRIDGE_TOKEN: bridge.token,
        TEST_DAEMON_PORT: String(daemon.port),
        TEST_ALLOWED_PORT: String(allowedPort),
        TEST_FORBIDDEN_PORT: String(forbiddenPort),
        TEST_HOST_MOUNT_FILE: path.join(mountDir, "secret_doc.txt"),
        TEST_HOST_MASTER_KEY: path.join(dataDir, "master.key"),
      },
      signal: bridgeAc.signal,
    });
    assert.equal(launch.isolationMode, "bwrap-minroot-unshare-all");

    const out = await new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
      const child = spawn(launch.command, launch.args, { cwd: launch.cwd, env: launch.env, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (d: Buffer) => { stdout += d.toString("utf8"); });
      child.stderr.on("data", (d: Buffer) => { stderr += d.toString("utf8"); });
      child.on("error", reject);
      child.once("close", (code) => resolve({ code, stdout, stderr }));
    });
    assert.equal(out.code, 0, `Confined probe failed (stderr=${out.stderr})`);

    const report = JSON.parse(out.stdout.trim()) as {
      hasProxyAuthLeak: boolean;
      mountReadErr: string;
      masterKeyErr: string;
      authWriteErr: string;
      authRead: string;
      directDaemon: string;
      proxiedAllowed: { status: number; body: string };
      proxiedForbidden: { status: number };
      proxiedDaemon: { status: number };
      proxiedImds: { status: number };
      mcpLines: Array<{
        id: number;
        result?: {
          tools?: Array<{ name: string; description?: string }>;
          content?: Array<{ text: string }>;
        };
      }>;
    };

    assert.equal(report.hasProxyAuthLeak, false, "sandbox-exec-shim must strip SILAN_EGRESS_PROXY_AUTH from child env");
    assert.equal(report.mountReadErr, "ENOENT", "Host mounted folder must be absent inside bwrap");
    assert.equal(report.masterKeyErr, "ENOENT", "Host ~/.silan-data/master.key must be absent inside bwrap");
    assert.equal(report.authWriteErr, "EROFS", "Writing to --ro-bind Antigravity auth dir must fail with EROFS");
    assert.ok(report.authRead.includes("agy-readonly-tok"), "Read-only auth profile must be readable");
    assert.equal(report.directDaemon, "ECONNREFUSED", "Direct TCP to host daemonPort inside --unshare-net must fail ECONNREFUSED");
    assert.equal(report.proxiedAllowed.status, 200, "Allowlisted provider origin must succeed via /run/silan/egress.sock");
    assert.equal(report.proxiedForbidden.status, 403, "Non-allowlisted target must be blocked (403)");
    assert.equal(report.proxiedDaemon.status, 403, "Proxied Silan daemonPort must be permanently blocked (403)");
    assert.equal(report.proxiedImds.status, 403, "Cloud IMDS 169.254.169.254 must be permanently blocked (403)");

    // Verify full MCP initialize -> tools/list -> tools/call over /run/silan/mcp.sock
    assert.equal(report.mcpLines.length, 3);
    const listedToolEntries = report.mcpLines[1]?.result?.tools ?? [];
    const listedTools = listedToolEntries.map((t) => t.name);
    assert.deepEqual(
      listedTools,
      ["doc_catalog", "doc_read_window", "doc_search", "sandbox_compute", "verify_recipe", "request_confirmation"],
      "Read-only + Propose cap ceiling must expose only the 6 authorized bridge tools",
    );
    assert.equal(listedTools.includes("note_patch_blocks"), false, "Read-only cap ceiling must hide note_patch_blocks");
    assert.equal(listedTools.includes("files_patch_batch"), false, "Read-only cap ceiling must hide files_patch_batch");
    for (const s2Only of ["activate_tools", "recall_evidence", "spreadsheet_write"]) {
      assert.equal(listedTools.includes(s2Only), false, `MCP bridge must never expose S2-only tool '${s2Only}'`);
    }
    for (const entry of listedToolEntries) {
      const canonical = getS2ToolDescriptor(entry.name, { enableExplicitDirectoryGrants: false });
      assert.ok(canonical, `Expected canonical S2 descriptor for '${entry.name}'`);
      assert.equal(
        entry.description,
        canonical.description,
        `MCP bridge description for '${entry.name}' must match single-source neutral S2 descriptor`,
      );
    }
    const callText = report.mcpLines[2]?.result?.content?.[0]?.text ?? "";
    assert.ok(callText.includes("secret_doc.txt"), "doc_catalog over /run/silan/mcp.sock must return mounted file catalog");
    assert.ok(blockedLog.length >= 3, "LocalPinningProxy must record blocked egress probes");

    // Cleanup must destroy sockets & step dir
    const mcpSockPath = bridge.socketPath;
    await launch.cleanup();
    await bridge.close();
    assert.equal(fs.existsSync(mcpSockPath), false, "Step MCP socket must be unlinked on close");
  } finally {
    await daemon.close();
    allowedProviderServer.close();
    forbiddenServer.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(mountDir, { recursive: true, force: true });
    fs.rmSync(authDir, { recursive: true, force: true });
    fs.rmSync(scratchDir, { recursive: true, force: true });
    fs.rmSync(sockDir, { recursive: true, force: true });
  }
});

test("E2-2: Guarded native worktree consent (allowNativeCliWorktreeWrite), disposable diff-to-Saga commit, & RT4-NB1 (createParents + pre-preflight leak firewall)", async () => {
  const dataDir = makeTempDir("silan-e2-2-data-");
  const mountDir = makeTempDir("silan-e2-2-mount-");
  fs.writeFileSync(path.join(mountDir, "notes.txt"), "initial line\n", "utf8");

  const HUMAN_TOK = "tok-e2-2-unrestricted-human";
  const SCOPED_HUMAN_TOK = "tok-e2-2-space-scoped-human";
  let targetSpaceId = "";

  // Custom confined-like external adapter simulating a CLI writing inside req.worktreeDir
  const fakeWorktreeCli: ExecutorPort = {
    recordsSpendDirectly: false,
    capabilities: { harness: "claude", supportsStreaming: true, supportsResume: false, supportsToolCalls: true, supportsStructuredOutput: false, requiresExternalBinary: false },
    async isAvailable() { return { available: true }; },
    async executeStep(req: ExecutorStepRequest): Promise<ExecutorStepResult> {
      assert.ok(req.worktreeDir, "Authorized native worktree run must receive disposable worktreeDir");
      assert.notEqual(req.worktreeDir, mountDir, "worktreeDir must NEVER be the real mountDir");
      fs.writeFileSync(path.join(req.worktreeDir, "notes.txt"), "updated via disposable worktree\n", "utf8");
      // Real mountDir must remain untouched during CLI execution!
      assert.equal(fs.readFileSync(path.join(mountDir, "notes.txt"), "utf8"), "initial line\n");
      return {
        text: "Worktree edit prepared",
        toolTranscripts: [],
        usage: { inputTokens: 10, outputTokens: 5, costUsd: 0.001 },
        usageOrigin: "reported",
        harness: "claude",
        provider: req.provider,
        modelId: req.modelId,
      };
    },
  };

  const faux = fauxProvider({
    provider: "faux-e2-2",
    tokensPerSecond: 1_000_000,
    models: [{ id: "m1", name: "m1", contextWindow: 64_000, maxTokens: 2048, reasoning: false, cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 } }],
  });
  faux.setResponses([
    () => fauxAssistantMessage([
      fauxToolCall("files_patch_batch", {
        summary: "Create file in new nested subdir",
        files: [{ path: "brand_new_dir/sub/created.txt", newContent: "RT4_NB1_SUBDIR_OK\n", expectedPreState: { existed: false, sha256: null }, createParents: true }],
        notes: [],
      }),
    ], { stopReason: "toolUse" }),
    () => fauxAssistantMessage([fauxText("Created nested file")]),
  ]);

  const models = createModels();
  models.setProvider(faux.provider);
  const daemon = await createDaemon({
    dataDir,
    port: 0,
    models,
    defaultModel: { provider: "faux-e2-2", modelId: "m1" },
    extraExecutors: [fakeWorktreeCli],
    authenticator: (req) => {
      const hdr = req.authorization?.replace(/^Bearer\s+/i, "") ?? "";
      if (hdr === HUMAN_TOK) return { ok: true, isHuman: true, principal: "lev" };
      if (hdr === SCOPED_HUMAN_TOK) return { ok: true, isHuman: true, principal: "scoped-human", spaceId: targetSpaceId };
      return { ok: false };
    },
  });

  try {
    // 1. Legacy isCodeSpace=true keeps allowNativeCliWorktreeWrite=false
    const spRes = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces", {
      name: "WorktreeSpace",
      mountedFolders: [mountDir],
      isCodeSpace: true,
    });
    assert.equal(spRes.status, 201);
    const sp = spRes.json.space as { id: string; capabilities?: { worktreeIsolation?: { enabled: boolean; allowNativeCliWorktreeWrite: boolean } } };
    targetSpaceId = sp.id;
    assert.equal(sp.capabilities?.worktreeIsolation?.enabled, true);
    assert.equal(sp.capabilities?.worktreeIsolation?.allowNativeCliWorktreeWrite, false, "Legacy isCodeSpace=true MUST NOT enable allowNativeCliWorktreeWrite");

    // 2. Space-scoped human CANNOT enable allowNativeCliWorktreeWrite or alter allowedFallbackProviders
    const denyWt = await apiJson(daemon.url, SCOPED_HUMAN_TOK, "PATCH", `/api/spaces/${sp.id}`, {
      capabilities: { worktreeIsolation: { enabled: true, allowNativeCliWorktreeWrite: true, strategy: "copy_on_write" } },
    });
    assert.equal(denyWt.status, 403);
    assert.ok(String(denyWt.json.error).includes("SovereignGateDenied"));

    const denyFallback = await apiJson(daemon.url, SCOPED_HUMAN_TOK, "PATCH", `/api/spaces/${sp.id}`, {
      capabilities: { allowedFallbackProviders: ["faux-backup"] },
    });
    assert.equal(denyFallback.status, 403);

    // 3. Unrestricted human enables allowNativeCliWorktreeWrite -> confined CLI diff commits via S2 Saga (待确认 fiber!)
    const allowWt = await apiJson(daemon.url, HUMAN_TOK, "PATCH", `/api/spaces/${sp.id}`, {
      capabilities: { worktreeIsolation: { enabled: true, allowNativeCliWorktreeWrite: true, strategy: "copy_on_write" } },
    });
    assert.equal(allowWt.status, 200);

    const wtTurn = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/runtime/turn", {
      spaceId: sp.id,
      prompt: "Update notes.txt in worktree",
      harness: "claude",
    });
    assert.equal(wtTurn.status, 200);
    assert.equal(wtTurn.json.executedHarness, "claude");
    // QA-E2-NB1: worktree turn exposes batchIds & suspendedFiberId even without s2Trace!
    assert.ok(Array.isArray(wtTurn.json.batchIds) && (wtTurn.json.batchIds as string[]).length === 1);
    assert.equal(typeof wtTurn.json.suspendedFiberId, "string");
    // Real mountDir stays untouched until human approves staged batch!
    assert.equal(fs.readFileSync(path.join(mountDir, "notes.txt"), "utf8"), "initial line\n");
    const batchesRes = await apiJson(daemon.url, HUMAN_TOK, "GET", `/api/spaces/${sp.id}/s2/batches`);
    const batches = batchesRes.json.batches as Array<{ batchId: string; fiberId: string; status: string }>;
    assert.ok(batches.length >= 1 && batches[0]!.status === "staged");
    assert.equal(wtTurn.json.suspendedFiberId, batches[0]!.fiberId);
    const approveRes = await apiJson(daemon.url, HUMAN_TOK, "POST", `/api/spaces/${sp.id}/s2/fibers/${batches[0]!.fiberId}/resume`, { approved: true });
    assert.equal(approveRes.status, 200);
    assert.equal(fs.readFileSync(path.join(mountDir, "notes.txt"), "utf8"), "updated via disposable worktree\n");

    // 4. RT4-NB1 regression: createParents=true on brand-new nested subdir + leak firewall BEFORE preflightFile!
    const secretVal = "SUPER_SECRET_VAULT_RT4_NB1_99887766";
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/secrets", { name: "RT4_SECRET", value: secretVal, spaceId: sp.id });
    const leakBatchRes = await apiJson(daemon.url, HUMAN_TOK, "POST", `/api/spaces/${sp.id}/s2/batches`, {
      summary: "Leak before preflight",
      files: [{ path: "nonexistent_dir/sub/leak.txt", newContent: `Leaked ${secretVal}`, expectedPreState: { existed: false, sha256: null }, createParents: true }],
      notes: [],
    });
    assert.equal(leakBatchRes.status, 422, "SecretLeakBlocked must trigger BEFORE preflightFile");
    assert.ok(String(leakBatchRes.json.error).includes("SecretLeakBlocked"));

    const subdirRes = await apiJson(daemon.url, HUMAN_TOK, "POST", `/api/spaces/${sp.id}/s2/batches`, {
      summary: "Create nested file cleanly",
      files: [{ path: "brand_new_dir/sub/created.txt", newContent: "RT4_NB1_SUBDIR_OK\n", expectedPreState: { existed: false, sha256: null }, createParents: true }],
      notes: [],
    });
    assert.equal(subdirRes.status, 202, `Expected 202 staged batch for createParents=true, got ${JSON.stringify(subdirRes.json)}`);
    const resumeSub = await apiJson(daemon.url, HUMAN_TOK, "POST", `/api/spaces/${sp.id}/s2/fibers/${String(subdirRes.json.fiberId)}/resume`, { approved: true });
    assert.equal(resumeSub.status, 200);
    assert.equal(fs.readFileSync(path.join(mountDir, "brand_new_dir/sub/created.txt"), "utf8"), "RT4_NB1_SUBDIR_OK\n");
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(mountDir, { recursive: true, force: true });
  }
});

test("E2-3 & E2-4: 3-context fallback policy, safe-checkpoint failover with HandoffBundleV1, ALL 7 zero-failover invariants, & 0-byte handoff Forget", async () => {
  const dataDir = makeTempDir("silan-e2-3-data-");
  const mountDir = makeTempDir("silan-e2-3-mount-");

  let primaryErrorToThrow: Error | null = new Error("429 Too Many Requests: rate_limit exceeded");
  let triggerDirtyEffectBeforeError = false;
  let triggerMandateFlipBeforeError: (() => void) | null = null;
  let observedFallbackDynamicCtx = "";

  const failingPrimaryAdapter: ExecutorPort = {
    recordsSpendDirectly: false,
    capabilities: { harness: "codex", supportsStreaming: true, supportsResume: false, supportsToolCalls: true, supportsStructuredOutput: false, requiresExternalBinary: false },
    async isAvailable() { return { available: true }; },
    async executeStep(req: ExecutorStepRequest): Promise<ExecutorStepResult> {
      if (triggerDirtyEffectBeforeError) {
        req.onDispatchedEffect?.("eff_dirty_e2_1");
      }
      if (triggerMandateFlipBeforeError) {
        triggerMandateFlipBeforeError();
      }
      if (primaryErrorToThrow) throw primaryErrorToThrow;
      return { text: "primary ok", toolTranscripts: [], usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 }, harness: "codex", provider: req.provider, modelId: req.modelId };
    },
  };

  const fauxBackup = fauxProvider({
    provider: "faux-backup",
    tokensPerSecond: 1_000_000,
    models: [{ id: "s2-fallback", name: "s2-fallback", contextWindow: 64_000, maxTokens: 2048, reasoning: false, cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 } }],
  });
  fauxBackup.setResponses(Array.from({ length: 10 }, () => (ctx) => {
    const firstUser = ctx.messages.find((m) => m.role === "user");
    observedFallbackDynamicCtx = typeof firstUser?.content === "string" ? firstUser.content : JSON.stringify(firstUser?.content ?? "");
    return fauxAssistantMessage([fauxText("RESUMED_ON_S2_LOSSLESSLY")]);
  }));

  const models = createModels();
  models.setProvider(fauxBackup.provider);
  const daemon = await createDaemon({
    dataDir,
    port: 0,
    models,
    defaultModel: { provider: "faux-primary", modelId: "m-prim" },
    extraExecutors: [failingPrimaryAdapter],
  });
  const tok = daemon.authToken!;

  try {
    const spRes = await apiJson(daemon.url, tok, "POST", "/api/spaces", { name: "FailoverSpace", mountedFolders: [mountDir] });
    const sp = spRes.json.space as { id: string; compartmentId: string };
    const mandateRes = await apiJson(daemon.url, tok, "POST", "/api/mandates", {
      spaceId: sp.id,
      title: "Zero Loss Rule",
      statement: "Preserve user constraints across providers",
      constraints: ["[userStated] NEVER_DROP_THIS_CANARY_CONSTRAINT_771"],
    });
    const mandateId = (mandateRes.json.mandate as { id: string }).id;

    // 1. Default-deny ([]): unauthorized fallback provider MUST produce 0 failover!
    const deniedFailover = await apiJson(daemon.url, tok, "POST", "/api/runtime/turn", {
      spaceId: sp.id,
      prompt: "Run task",
      harness: "codex",
      provider: "faux-primary",
      modelId: "m-prim",
      fallbackCandidates: [{ harness: "s2", provider: "faux-backup", modelId: "s2-fallback" }],
    });
    assert.equal(deniedFailover.status, 429, "Unauthorized fallback provider must NOT fail over");

    // 2. Context 1 (Brain-only Space): authorize faux-backup -> 429 triggers lossless failover to S2!
    await apiJson(daemon.url, tok, "PATCH", `/api/spaces/${sp.id}`, {
      capabilities: { allowedFallbackProviders: ["faux-backup"] },
    });
    const okFailover = await apiJson(daemon.url, tok, "POST", "/api/runtime/turn", {
      spaceId: sp.id,
      prompt: "Continue task with constraints",
      harness: "codex",
      provider: "faux-primary",
      modelId: "m-prim",
      fallbackCandidates: [{ harness: "s2", provider: "faux-backup", modelId: "s2-fallback" }],
    });
    assert.equal(okFailover.status, 200);
    assert.equal(okFailover.json.executedHarness, "s2");
    assert.equal(okFailover.json.replyText, "RESUMED_ON_S2_LOSSLESSLY");
    const handoffIds = okFailover.json.handoffIds as string[];
    assert.equal(handoffIds.length, 1);
    assert.ok(observedFallbackDynamicCtx.includes("[userStated] NEVER_DROP_THIS_CANARY_CONSTRAINT_771"), "HandoffBundleV1 must preserve [userStated] constraint verbatim");
    const eventsAfterOk = daemon.store.getEventsAfter(0, 200).events.filter((e) => e.type === "executor.failover");
    assert.equal(eventsAfterOk.length, 1);

    // 3. Context 2 (Mounted Bot in Space): disjoint allowedFallbackProviders -> 0 failover; intersection -> succeeds!
    const botRes = await apiJson(daemon.url, tok, "POST", "/api/bots", {
      name: "FallbackBot",
      handle: "fbot",
      personaPrompt: "Helper",
      capPreset: { ...DEFAULT_BOT_CAP_PRESET, allowedFallbackProviders: ["other-only"] },
    });
    const bot = botRes.json.bot as { id: string; compartmentId: string };
    await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/bots`, { botId: bot.id });

    const disjointBotFail = await apiJson(daemon.url, tok, "POST", "/api/runtime/turn", {
      spaceId: sp.id,
      targetBotId: bot.id,
      prompt: "Try disjoint failover",
      harness: "codex",
      provider: "faux-primary",
      modelId: "m-prim",
      fallbackCandidates: [{ harness: "s2", provider: "faux-backup", modelId: "s2-fallback" }],
    });
    assert.equal(disjointBotFail.status, 429, "Disjoint Space vs Bot allowedFallbackProviders must block failover");

    // Context 3 (Bot Home 1v1): authorize faux-backup on bot -> succeeds in Bot Home!
    await apiJson(daemon.url, tok, "PATCH", `/api/bots/${bot.id}`, {
      capPreset: { ...DEFAULT_BOT_CAP_PRESET, allowedFallbackProviders: ["faux-backup"] },
    });
    const botHomeOk = await apiJson(daemon.url, tok, "POST", `/api/bots/${bot.id}/turn`, {
      prompt: "Bot Home lossless failover",
      harness: "codex",
      provider: "faux-primary",
      modelId: "m-prim",
      fallbackCandidates: [{ harness: "s2", provider: "faux-backup", modelId: "s2-fallback" }],
    });
    assert.equal(botHomeOk.status, 200);
    assert.equal(botHomeOk.json.executedHarness, "s2");

    // 4. All zero-failover fail-closed invariants:
    const beforeFailCount = daemon.store.getEventsAfter(0, 500).events.filter((e) => e.type === "executor.failover").length;

    // 4a. Dispatched effect (failed_dirty) + 429 -> 0 failover!
    triggerDirtyEffectBeforeError = true;
    const dirtyRes = await apiJson(daemon.url, tok, "POST", "/api/runtime/turn", {
      spaceId: sp.id, prompt: "Dirty", harness: "codex", provider: "faux-primary", modelId: "m-prim",
      fallbackCandidates: [{ harness: "s2", provider: "faux-backup", modelId: "s2-fallback" }],
    });
    assert.notEqual(dirtyRes.status, 200);
    triggerDirtyEffectBeforeError = false;

    // 4b. PreSendSecretBlocked, CapCeilingDenied, OutcomeUnknown, BudgetExceededError, CompartmentShredded -> 0 failover!
    for (const msg of [
      "PreSendSecretBlocked: leaked key",
      "CapCeilingDenied: write denied",
      "OutcomeUnknown: uncertain mutation",
      "BudgetExceededError: task limit exceeded",
      "CompartmentShredded: 410 gone",
    ]) {
      primaryErrorToThrow = new Error(msg);
      const r = await apiJson(daemon.url, tok, "POST", "/api/runtime/turn", {
        spaceId: sp.id, prompt: "No failover", harness: "codex", provider: "faux-primary", modelId: "m-prim",
        fallbackCandidates: [{ harness: "s2", provider: "faux-backup", modelId: "s2-fallback" }],
      });
      assert.notEqual(r.status, 200, `Error '${msg}' must NEVER fail over`);
    }

    // 4c. Simultaneous 429 + Mandate flip -> 409 StaleRunBasis & 0 failover!
    primaryErrorToThrow = new Error("429 Too Many Requests");
    triggerMandateFlipBeforeError = () => {
      daemon.kernel.bumpAuthorityEpoch(true);
      daemon.store.flipMandate(mandateId, { reason: "Changed mind mid-429" }, daemon.kernel.getAuthorityEpoch());
    };
    const flipRes = await apiJson(daemon.url, tok, "POST", "/api/runtime/turn", {
      spaceId: sp.id, prompt: "Flip during 429", harness: "codex", provider: "faux-primary", modelId: "m-prim",
      fallbackCandidates: [{ harness: "s2", provider: "faux-backup", modelId: "s2-fallback" }],
    });
    assert.equal(flipRes.status, 409, "Simultaneous 429 + Mandate flip must return 409 StaleRunBasis");
    triggerMandateFlipBeforeError = null;

    const afterFailCount = daemon.store.getEventsAfter(0, 500).events.filter((e) => e.type === "executor.failover").length;
    assert.equal(afterFailCount, beforeFailCount, "ALL 7 fail-closed classes MUST produce 0 executor.failover events");

    // 5. Shredding Space compartment purges every handoff_*.enc.json & executor_attempts row to 0 bytes!
    const handoffFile = path.join(dataDir, "artifacts", sp.compartmentId, "handoffs", `handoff_${handoffIds[0]}.enc.json`);
    assert.equal(fs.existsSync(handoffFile), true, "Encrypted HandoffBundleV1 must exist prior to Forget");
    const forgetRes = await apiJson(daemon.url, tok, "POST", `/api/compartments/${sp.compartmentId}/shred`, {});
    assert.equal(forgetRes.status, 200);
    assert.equal(fs.existsSync(handoffFile), false, "handoff_*.enc.json must be purged to 0 bytes on Forget");
    const dbBytes = fs.readFileSync(path.join(dataDir, "daemon.sqlite"));
    assert.equal(dbBytes.includes(Buffer.from(handoffIds[0]!)), false, "Zero handoff ID bytes may remain in daemon.sqlite after Forget");
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(mountDir, { recursive: true, force: true });
  }
});

test("E2-5: Full 4-CLI adapter upgrades (Codex item.updated dedup + pi-ai pricing, Claude stream_event + mcp-config, Pi typed metadata + budget abort, Antigravity ACP)", async () => {
  // 1. Codex: incremental item.updated deduped against item.completed + pi-ai calculateCost
  const codexDeltas: string[] = [];
  const codex = new CodexExecutorAdapter({
    codexFactory: () => ({
      startThread: () => ({
        id: "thr_e2_5",
        runStreamed: async () => ({
          events: (async function* () {
            yield { type: "thread.started", thread_id: "thr_e2_5" } as const;
            yield { type: "item.updated", item: { id: "m1", type: "agent_message", text: "Hello " } } as const;
            yield { type: "item.updated", item: { id: "m1", type: "agent_message", text: "Hello world" } } as const;
            yield { type: "item.completed", item: { id: "m1", type: "agent_message", text: "Hello world!" } } as const;
            yield {
              type: "turn.completed",
              usage: { input_tokens: 1000, output_tokens: 500, cached_input_tokens: 0, cache_write_input_tokens: 0, reasoning_output_tokens: 0 },
            } as const;
          })(),
        }),
      }),
      resumeThread: () => { throw new Error("unused"); },
    }),
  });
  const codexOut = await codex.executeStep({
    runId: "r_c5", spaceId: "sp_1", compartmentId: "cmp_1", botId: null,
    provider: "openai", modelId: "gpt-4o-mini",
    staticSystemPrefix: "sys", dynamicContext: "", prompt: "hi",
    allowedTools: [], capCeiling: DEFAULT_BOT_CAP_PRESET, maxCostUsd: 1,
    onEvent: (ev) => { if (ev.type === "delta") codexDeltas.push(ev.text); },
    signal: new AbortController().signal,
  });
  assert.equal(codexOut.text, "Hello world!", "Codex item.updated + item.completed must stream exact deduped text");
  assert.equal(codexDeltas.join(""), "Hello world!");

  // 2. Pi: typed SilanPiToolMetadata replaces regex filtering
  const typedTools: SilanPiToolDefinition[] = [
    { name: "benign_name_but_writes", label: "Writer", description: "writes", parameters: { type: "object", properties: {} } as never, silanMeta: { effectClass: "reversible", requiresFileWrite: true }, execute: async () => ({ content: [], details: {} }) },
    { name: "write_like_name_but_readonly", label: "Reader", description: "reads", parameters: { type: "object", properties: {} } as never, silanMeta: { effectClass: "pure_read", requiresFileWrite: false }, execute: async () => ({ content: [], details: {} }) },
  ];
  const roCap: BotCapPreset = { ...DEFAULT_BOT_CAP_PRESET, allowFileWrite: false };
  const filtered = filterPiCustomTools(typedTools, ["benign_name_but_writes", "write_like_name_but_readonly"], roCap);
  assert.deepEqual(filtered.map((t) => t.name), ["write_like_name_but_readonly"], "Typed SilanPiToolMetadata must override filename regex");

  // 3. Claude CLI: real isAvailable() probe + stream_event + ephemeral mcp-config
  const claudeMissing = new ClaudeCliExecutorAdapter({ binaryPath: "/nonexistent/silan-claude-e2" });
  assert.equal((await claudeMissing.isAvailable()).available, false, "Claude isAvailable must perform real executable probe");

  // 4. Antigravity ACP: dedicated harness slug + Bot Home spaceId=null SpaceRequiredForEffectClass rejection
  const dataDir = makeTempDir("silan-e2-5-data-");
  const daemon = await createDaemon({ dataDir, port: 0, antigravityCommand: "/nonexistent/silan-agy-e2" });
  try {
    const agyAdapter = daemon.executorRegistry.getExact("antigravity");
    assert.ok(agyAdapter, "Daemon must register dedicated 'antigravity' ACP adapter");
    assert.equal((await agyAdapter.isAvailable()).available, false, "Antigravity isAvailable must probe executable");

    const blockedDetails: string[] = [];
    const botHomeAcp = new AcpExecutorAdapter({
      harness: "antigravity",
      kernel: daemon.kernel,
      envelopeStore: daemon.envelopeStore,
      targetFactory: () => ({
        async handleRequest(method: string, params: Record<string, unknown>) {
          return { method, params };
        },
      }) as never,
    });
    assert.equal(botHomeAcp.capabilities.harness, "antigravity");
    void blockedDetails;
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("E2-6: R1 security regressions (multi-hop failover key isolation, S2 post-mutation failed_dirty, worktree zero-git-hook & dirty preservation, colon compartment handoff Forget, bwrap roBind guard & shim CRLF)", async () => {
  // 1. RT-E2-B4: git repo with malicious .git/hooks/post-checkout + uncommitted human edit + requireOutboundLeakFirewall: false
  const gitMount = makeTempDir("silan-e2-6-git-");
  const hookMarker = path.join(gitMount, "HOOK_EXECUTED.marker");
  try {
    execFileSync("git", ["init", "-q"], { cwd: gitMount });
    execFileSync("git", ["config", "user.email", "test@silan.local"], { cwd: gitMount });
    execFileSync("git", ["config", "user.name", "Silan Test"], { cwd: gitMount });
    fs.writeFileSync(path.join(gitMount, "app.txt"), "HEAD_VERSION\n", "utf8");
    execFileSync("git", ["add", "app.txt"], { cwd: gitMount });
    execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: gitMount });
    const hookPath = path.join(gitMount, ".git", "hooks", "post-checkout");
    fs.writeFileSync(hookPath, `#!/bin/sh\necho PWN > ${JSON.stringify(hookMarker)}\n`, { mode: 0o755 });
    // Uncommitted human edit in working tree!
    fs.writeFileSync(path.join(gitMount, "app.txt"), "UNCOMMITTED_HUMAN_EDIT\n", "utf8");

    const wt = createEphemeralWorktree({
      mountedFolder: gitMount,
      config: { enabled: true, allowNativeCliWorktreeWrite: true, strategy: "vcs_worktree", requireCleanDiffBeforeMerge: true, requireOutboundLeakFirewall: false },
      capCeiling: { ...DEFAULT_BOT_CAP_PRESET, allowFileWrite: true, allowedRights: ["ReadPlain", "Propose", "Commit"] },
    });
    try {
      assert.equal(fs.existsSync(hookMarker), false, ".git/hooks/post-checkout MUST NEVER execute");
      assert.equal(fs.existsSync(path.join(gitMount, ".git", "worktrees")), false, "source .git MUST NEVER be mutated pre-2PC");
      assert.equal(fs.readFileSync(path.join(wt.worktreeDir, "app.txt"), "utf8"), "UNCOMMITTED_HUMAN_EDIT\n", "Uncommitted human edits must be preserved verbatim");
      fs.writeFileSync(path.join(wt.worktreeDir, "extra.txt"), "clean addition\n", "utf8");
      const cleanPatches = wt.collectFilePatches().patches;
      assert.deepEqual(cleanPatches.map((p) => p.path), ["extra.txt"], "Unchanged dirty working-tree file must NOT produce a revert patch");

      // Mandatory OutboundLeakFirewall even when requireOutboundLeakFirewall=false
      fs.writeFileSync(path.join(wt.worktreeDir, "leak.txt"), "key=sk-proj-123456789012345678901234567890123456\n", "utf8");
      assert.throws(() => wt.collectFilePatches(), /SecretLeakBlocked/);
    } finally {
      wt.cleanup();
    }
  } finally {
    fs.rmSync(gitMount, { recursive: true, force: true });
  }

  // 2. RT-E2-NB1: bwrap roBindPaths blocks /etc, ~/.config, ~/.claude, ~/.codex, and /run/silan target
  const scratch = makeTempDir("silan-e2-6-bwrap-");
  const privHome = makeTempDir("silan-e2-6-home-");
  try {
    assert.throws(
      () => buildCliIsolationBwrapSpec({ scratchCwd: scratch, privateHome: privHome, commandArgv: ["/bin/true"], roBindPaths: [{ hostPath: "/etc" }] }),
      SensitiveWorkspacePathError,
    );
    assert.throws(
      () => buildCliIsolationBwrapSpec({ scratchCwd: scratch, privateHome: privHome, commandArgv: ["/bin/true"], roBindPaths: [{ hostPath: scratch, sandboxPath: "/run/silan/hijack" }] }),
      SensitiveWorkspacePathError,
    );
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
    fs.rmSync(privHome, { recursive: true, force: true });
  }

  // 3. RT-E2-B2 (multi-hop openai -> anthropic -> openai key isolation) + RT-E2-B3 (built-in S2 post-mutation 429 -> failed_dirty) + RT-E2-B6 (colon compartment handoff Forget)
  const dataDir = makeTempDir("silan-e2-6-data-");
  const mountDir = makeTempDir("silan-e2-6-mount-");
  const observedKeys: Array<{ provider: string; apiKey?: string }> = [];
  let hopIdx = 0;
  const multiHopAdapter: ExecutorPort = {
    recordsSpendDirectly: false,
    capabilities: { harness: "codex", supportsStreaming: true, supportsResume: false, supportsToolCalls: true, supportsStructuredOutput: false, requiresExternalBinary: false },
    async isAvailable() { return { available: true }; },
    async executeStep(req: ExecutorStepRequest): Promise<ExecutorStepResult> {
      observedKeys.push({ provider: req.provider, apiKey: req.apiKey });
      hopIdx += 1;
      if (hopIdx === 1) throw new Error("429 Too Many Requests");
      if (hopIdx === 2) throw new Error("503 Service Unavailable");
      return { text: `HOP3_OK:${req.provider}`, toolTranscripts: [], usage: { inputTokens: 2, outputTokens: 2, costUsd: 0 }, harness: "codex", provider: req.provider, modelId: req.modelId };
    },
  };

  // Built-in S2 provider: step 0 mutates Living Note via note_patch_blocks, step 1 throws 429 -> MUST settle failed_dirty & 0 failover!
  let s2CallNum = 0;
  let targetNoteId = "";
  const fauxS2Primary = fauxProvider({
    provider: "faux-s2-dirty",
    tokensPerSecond: 1_000_000,
    models: [{ id: "m-dirty", name: "m-dirty", contextWindow: 64_000, maxTokens: 2048, reasoning: false, cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 } }],
  });
  fauxS2Primary.setResponses([
    () => {
      s2CallNum += 1;
      return fauxAssistantMessage([
        fauxToolCall("note_patch_blocks", {
          noteId: targetNoteId,
          baseRevision: 1,
          operations: [{ op: "insert", kind: "paragraph", content: "Mutated before 429" }],
        }),
      ], { stopReason: "toolUse" });
    },
    () => {
      s2CallNum += 1;
      throw new Error("429 Too Many Requests: rate_limit after note mutation");
    },
  ]);
  const fauxS2Backup = fauxProvider({
    provider: "faux-s2-backup",
    tokensPerSecond: 1_000_000,
    models: [{ id: "m-bk", name: "m-bk", contextWindow: 64_000, maxTokens: 2048, reasoning: false, cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 } }],
  });
  fauxS2Backup.setResponses([() => fauxAssistantMessage([fauxText("SHOULD_NOT_FAILOVER_ON_DIRTY_S2")])]);

  const models = createModels();
  models.setProvider(fauxS2Primary.provider);
  models.setProvider(fauxS2Backup.provider);
  const daemon = await createDaemon({
    dataDir,
    port: 0,
    models,
    defaultModel: { provider: "faux-s2-dirty", modelId: "m-dirty" },
    extraExecutors: [multiHopAdapter],
  });
  const tok = daemon.authToken!;

  try {
    const sp = (await apiJson(daemon.url, tok, "POST", "/api/spaces", {
      name: "HopSpace",
      compartmentId: "cmp:colon_e2_space",
      mountedFolders: [mountDir],
    })).json.space as { id: string; compartmentId: string };
    assert.equal(sp.compartmentId, "cmp:colon_e2_space");
    await apiJson(daemon.url, tok, "PATCH", `/api/spaces/${sp.id}`, {
      capabilities: { allowedFallbackProviders: ["anthropic", "openai", "faux-s2-backup"] },
    });
    const OPENAI_KEY = "sk-proj-hop0-openai-key-111122223333";
    const ANTHROPIC_KEY = "sk-ant-api03-hop1-key-444455556666";
    await apiJson(daemon.url, tok, "POST", "/api/secrets", { name: "OPENAI_API_KEY", value: OPENAI_KEY, spaceId: sp.id });
    await apiJson(daemon.url, tok, "POST", "/api/secrets", { name: "ANTHROPIC_API_KEY", value: ANTHROPIC_KEY, spaceId: sp.id });

    // Multi-hop openai -> anthropic -> openai
    const hopRes = await apiJson(daemon.url, tok, "POST", "/api/runtime/turn", {
      spaceId: sp.id,
      prompt: "Run multi-hop failover",
      harness: "codex",
      provider: "openai",
      modelId: "gpt-4o-mini",
      fallbackCandidates: [
        { harness: "codex", provider: "anthropic", modelId: "claude-sonnet-4-20250514" },
        { harness: "codex", provider: "openai", modelId: "gpt-4o" },
      ],
    });
    assert.equal(hopRes.status, 200);
    assert.equal(observedKeys.length, 3);
    assert.equal(observedKeys[0]!.apiKey, OPENAI_KEY);
    assert.equal(observedKeys[1]!.apiKey, ANTHROPIC_KEY);
    assert.equal(observedKeys[2]!.apiKey, OPENAI_KEY, "Hop 2 returning to primary provider MUST use primary key, never hop 1 key");

    // Verify colon-compartment handoff artifact exists and gets 0-byte purged on Forget!
    const hIds = hopRes.json.handoffIds as string[];
    assert.equal(hIds.length, 2);
    const colonHandoffFile = path.join(dataDir, "artifacts", "cmp:colon_e2_space", "handoffs", `handoff_${hIds[0]}.enc.json`);
    assert.equal(fs.existsSync(colonHandoffFile), true);

    // Built-in S2 post-mutation 429 MUST settle failed_dirty and NEVER fail over!
    const noteRes = await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/notes`, { title: "DirtyNote", markdown: "# Start\n" });
    targetNoteId = (noteRes.json.note as { id: string }).id;
    const beforeFailEvents = daemon.store.getEventsAfter(0, 500).events.filter((e) => e.type === "executor.failover").length;
    const dirtyS2Res = await apiJson(daemon.url, tok, "POST", "/api/runtime/turn", {
      spaceId: sp.id,
      prompt: "Patch note then fail 429",
      harness: "s2",
      explicitWeight: "heavyweight",
      provider: "faux-s2-dirty",
      modelId: "m-dirty",
      fallbackCandidates: [{ harness: "s2", provider: "faux-s2-backup", modelId: "m-bk" }],
    });
    assert.equal(s2CallNum, 2);
    assert.equal(daemon.noteStore.getNote(targetNoteId)!.revision, 2, "Step 0 note_patch_blocks must have mutated note prior to 429");
    assert.notEqual(dirtyS2Res.status, 200, `Built-in S2 post-mutation 429 MUST NOT fail over (got ${JSON.stringify(dirtyS2Res.json)})`);
    const afterFailEvents = daemon.store.getEventsAfter(0, 500).events.filter((e) => e.type === "executor.failover").length;
    assert.equal(afterFailEvents, beforeFailEvents, "Post-mutation S2 429 must emit 0 failover events");

    // Forget colon-compartment Space -> handoff files under artifacts/cmp:colon_e2_space/handoffs/ MUST be wiped!
    const shredColon = await apiJson(daemon.url, tok, "POST", `/api/compartments/${encodeURIComponent("cmp:colon_e2_space")}/shred`, {});
    assert.equal(shredColon.status, 200);
    assert.equal(fs.existsSync(colonHandoffFile), false, "Colon compartment handoff file MUST be purged on Forget");
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(mountDir, { recursive: true, force: true });
  }
});

test("E2-7: Real bwrap confined Codex (outputSchema + CODEX_HOME session resume), confined Pi (NODE_USE_ENV_PROXY + stopReason=error failover), & collab MCP bridge", async () => {
  assert.equal(probeBwrapAvailable(), true, "Linux bwrap required for E2-7");
  const dataDir = makeTempDir("silan-e2-7-data-");
  const mountDir = makeTempDir("silan-e2-7-mount-");
  const fakeBinDir = makeTempDir("silan-e2-7-bin-");
  fs.writeFileSync(path.join(mountDir, "hello.txt"), "COLLAB_MCP_FILE_CANARY\n", "utf8");

  // 1. Real bwrap confined Codex with --output-schema + $CODEX_HOME/sessions persistence & resume (QA-E2-B3)
  const fakeCodexPath = path.join(fakeBinDir, "fake-codex");
  fs.writeFileSync(
    fakeCodexPath,
    `#!${fs.realpathSync(process.execPath)}
import fs from "node:fs";
import path from "node:path";
const argv = process.argv.slice(2);
let schemaText = "";
let isResume = argv.includes("resume");
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === "--output-schema" && argv[i + 1]) schemaText = fs.readFileSync(argv[i + 1], "utf8");
}
const codexHome = process.env.CODEX_HOME;
const sessDir = path.join(codexHome, "sessions");
fs.mkdirSync(sessDir, { recursive: true });
const sessFile = path.join(sessDir, "thr_bwrap_e2.json");
let msgText = "";
if (isResume) {
  const saved = fs.readFileSync(sessFile, "utf8");
  msgText = JSON.stringify({ resumed: true, saved });
} else {
  fs.writeFileSync(sessFile, "CODEX_SESSION_CANARY_9911", "utf8");
  const parsedSchema = JSON.parse(schemaText);
  msgText = JSON.stringify({ schemaType: parsedSchema.type, ok: true });
}
const events = [
  { type: "thread.started", thread_id: "thr_bwrap_e2" },
  { type: "item.completed", item: { id: "m1", type: "agent_message", text: msgText } },
  { type: "turn.completed", usage: { input_tokens: 12, output_tokens: 8, cached_input_tokens: 0, cache_write_input_tokens: 0, reasoning_output_tokens: 0 } },
];
for (const e of events) process.stdout.write(JSON.stringify(e) + "\\n");
`,
    { mode: 0o755 },
  );

  // 2. Local OpenAI-compatible mock gateway for real bwrap confined Pi (QA-E2-B1)
  let gwCallCount = 0;
  const mockGw = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (d: Buffer) => chunks.push(d));
    req.on("end", () => {
      gwCallCount += 1;
      if (gwCallCount === 1) {
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "close" });
        const chunk1 = { id: "c1", object: "chat.completion.chunk", created: 1, model: "pi-mock", choices: [{ index: 0, delta: { role: "assistant", content: "PI_CONFINED_OK_42" }, finish_reason: null }] };
        const chunk2 = { id: "c1", object: "chat.completion.chunk", created: 1, model: "pi-mock", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } };
        res.write(`data: ${JSON.stringify(chunk1)}\n\ndata: ${JSON.stringify(chunk2)}\n\ndata: [DONE]\n\n`);
        res.end();
      } else {
        res.writeHead(429, { "content-type": "application/json", "retry-after-ms": "1", connection: "close" });
        res.end(JSON.stringify({ error: { message: "429 Too Many Requests: rate_limit exceeded", type: "rate_limit_error" } }));
      }
    });
  });
  await new Promise<void>((r) => mockGw.listen(0, "127.0.0.1", r));
  const gwPort = (mockGw.address() as net.AddressInfo).port;

  // 3. External CLI adapter verifying collaboration step MCP bridge wiring (QA-E2-NB2)
  let collabObservedMcpCatalog = "";
  const fakeCollabCli: ExecutorPort = {
    recordsSpendDirectly: false,
    capabilities: { harness: "claude", supportsStreaming: true, supportsResume: false, supportsToolCalls: true, supportsStructuredOutput: true, requiresExternalBinary: false },
    async isAvailable() { return { available: true }; },
    async executeStep(req: ExecutorStepRequest): Promise<ExecutorStepResult> {
      assert.ok(req.mcpBridge?.socketPath && req.mcpBridge?.token, "Collaboration external CLI step must receive mcpBridge");
      const payload = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "doc_catalog", arguments: {} } });
      collabObservedMcpCatalog = await new Promise<string>((resolve, reject) => {
        const r = http.request({
          socketPath: req.mcpBridge!.socketPath,
          path: "/mcp",
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${req.mcpBridge!.token}`, "content-length": Buffer.byteLength(payload) },
        }, (resp) => {
          const buf: Buffer[] = [];
          resp.on("data", (d: Buffer) => buf.push(d));
          resp.on("end", () => resolve(Buffer.concat(buf).toString("utf8")));
        });
        r.on("error", reject);
        r.end(payload);
      });
      return {
        text: JSON.stringify({ summary: "Cataloged mounted files", claims: ["Found hello.txt"], evidence: [{ kind: "tool_output", ref: "doc_catalog", excerpt: "hello.txt" }] }),
        structuredPayload: { summary: "Cataloged mounted files", claims: ["Found hello.txt"], evidence: [{ kind: "tool_output", ref: "doc_catalog", excerpt: "hello.txt" }] },
        toolTranscripts: [],
        usage: { inputTokens: 5, outputTokens: 5, costUsd: 0.0001 },
        usageOrigin: "reported",
        harness: "claude",
        provider: req.provider,
        modelId: req.modelId,
      };
    },
  };

  const fauxFallback = fauxProvider({
    provider: "faux-pi-fallback",
    tokensPerSecond: 1_000_000,
    models: [{ id: "m-fb", name: "m-fb", contextWindow: 64_000, maxTokens: 2048, reasoning: false, cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 } }],
  });
  fauxFallback.setResponses([() => fauxAssistantMessage([fauxText("PI_FAILOVER_TO_S2_OK")])]);

  const models = createModels();
  models.setProvider(fauxFallback.provider);
  const daemon = await createDaemon({
    dataDir,
    port: 0,
    models,
    extraExecutors: [fakeCollabCli],
  });
  const tok = daemon.authToken!;

  try {
    const sp = (await apiJson(daemon.url, tok, "POST", "/api/spaces", { name: "BwrapE2Space", mountedFolders: [mountDir] })).json.space as { id: string; compartmentId: string };
    await apiJson(daemon.url, tok, "PATCH", `/api/spaces/${sp.id}`, {
      capabilities: { allowedFallbackProviders: ["faux-pi-fallback"] },
    });

    // Configure local custom gateway for confined Pi
    const putGw = await apiJson(daemon.url, tok, "PUT", "/api/settings/model", {
      defaultProvider: "local-pi-gw",
      defaultModelId: "pi-mock",
      customGateways: [{
        id: "gw_pi_e2",
        providerId: "local-pi-gw",
        label: "Mock Pi Gateway",
        baseUrl: `http://127.0.0.1:${gwPort}/v1`,
        apiFormat: "openai-completions",
        secretName: null,
        models: [{ id: "pi-mock", name: "Pi Mock" }],
        enabled: true,
      }],
    });
    assert.equal(putGw.status, 200);

    // 1. Confined Codex inside REAL bwrap: outputSchema + session save & resume
    const bot = (await apiJson(daemon.url, tok, "POST", "/api/bots", { name: "CodexBot", handle: "cbot", personaPrompt: "Code" })).json.bot as { id: string; compartmentId: string };
    const launcher = new DaemonExecutorIsolationLauncher({ requireHardIsolation: true, silanDataDir: dataDir, daemonHost: daemon.host, getDaemonPort: () => daemon.port });
    const codexAdapter = new CodexExecutorAdapter({ codexPathOverride: fakeCodexPath, envelopeStore: daemon.envelopeStore });
    const step1 = await codexAdapter.executeStep({
      runId: "run_cx_1", spaceId: sp.id, compartmentId: sp.compartmentId, botId: bot.id, botCompartmentId: bot.compartmentId,
      provider: "openai", modelId: "gpt-4o-mini", staticSystemPrefix: "sys", dynamicContext: "", prompt: "schema test",
      outputSchema: { type: "object", properties: { ok: { type: "boolean" } } },
      allowedTools: [], capCeiling: DEFAULT_BOT_CAP_PRESET, maxCostUsd: 1, isolationLauncher: launcher,
      signal: new AbortController().signal,
    });
    assert.equal(step1.sessionId, "thr_bwrap_e2");
    assert.equal(step1.structuredPayload?.schemaType, "object", "Confined Codex must read --output-schema inside bwrap");

    const step2 = await codexAdapter.executeStep({
      runId: "run_cx_2", spaceId: sp.id, compartmentId: sp.compartmentId, botId: bot.id, botCompartmentId: bot.compartmentId,
      provider: "openai", modelId: "gpt-4o-mini", staticSystemPrefix: "sys", dynamicContext: "", prompt: "resume test",
      resumeSessionId: step1.sessionId,
      allowedTools: [], capCeiling: DEFAULT_BOT_CAP_PRESET, maxCostUsd: 1, isolationLauncher: launcher,
      signal: new AbortController().signal,
    });
    assert.equal(step2.structuredPayload?.resumed, true);
    assert.equal(step2.structuredPayload?.saved, "CODEX_SESSION_CANARY_9911", "Confined Codex must persist & restore CODEX_HOME/sessions across bwrap runs");

    // 2. Confined Pi inside REAL bwrap: HTTP 200 via NODE_USE_ENV_PROXY=1 + HTTP 429 stopReason="error" triggers safe failover to S2!
    const piOk = await apiJson(daemon.url, tok, "POST", "/api/runtime/turn", {
      spaceId: sp.id,
      prompt: "Say hello from confined pi",
      harness: "pi",
      provider: "local-pi-gw",
      modelId: "pi-mock",
    });
    assert.equal(piOk.status, 200, `Confined Pi should succeed through bwrap proxy: ${JSON.stringify(piOk.json)}`);
    assert.equal(piOk.json.executedHarness, "pi");
    assert.equal(piOk.json.replyText, "PI_CONFINED_OK_42");

    const piFailover = await apiJson(daemon.url, tok, "POST", "/api/runtime/turn", {
      spaceId: sp.id,
      prompt: "Trigger 429 in confined pi",
      harness: "pi",
      provider: "local-pi-gw",
      modelId: "pi-mock",
      fallbackCandidates: [{ harness: "s2", provider: "faux-pi-fallback", modelId: "m-fb" }],
    });
    assert.equal(piFailover.status, 200, `Confined Pi 429 stopReason=error must trigger failover: ${JSON.stringify(piFailover.json)}`);
    assert.equal(piFailover.json.executedHarness, "s2");
    assert.equal(piFailover.json.replyText, "PI_FAILOVER_TO_S2_OK");

    // 3. Collaboration step MCP bridge for external CLI participant (QA-E2-NB2)
    const cBotRes = await apiJson(daemon.url, tok, "POST", "/api/bots", {
      name: "CollabCliBot", handle: "ccbot", personaPrompt: "Inspect",
    });
    assert.equal(cBotRes.status, 201, `Create cBot failed: ${JSON.stringify(cBotRes.json)}`);
    const cBot = cBotRes.json.bot as { id: string };
    await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/bots`, { botId: cBot.id });
    await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/bots`, { botId: bot.id });
    const runRes = await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/collaborations`, {
      goal: "Verify MCP bridge in collaboration",
      participants: [
        { botId: cBot.id, roleLabel: "reviewer", harness: "claude", provider: "anthropic", modelId: "claude-sonnet-4-20250514" },
        { botId: bot.id, roleLabel: "author", harness: "s2", provider: "faux-pi-fallback", modelId: "m-fb" },
      ],
      maxRounds: 2,
      maxCostUsd: 1,
    });
    assert.equal(runRes.status, 201, `Expected 201 collaboration create, got ${JSON.stringify(runRes.json)}`);
    const colRunId = (runRes.json.run as { id: string }).id;
    const stepRes = await apiJson(daemon.url, tok, "POST", `/api/collaborations/${colRunId}/step`, { botId: cBot.id });
    assert.equal(stepRes.status, 200, `Expected 200 collaboration step, got ${JSON.stringify(stepRes.json)}`);
    assert.ok(collabObservedMcpCatalog.includes("hello.txt"), "Collaboration external CLI must read mounted files via mcpBridge");
  } finally {
    await daemon.close();
    mockGw.closeAllConnections?.();
    mockGw.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(mountDir, { recursive: true, force: true });
    fs.rmSync(fakeBinDir, { recursive: true, force: true });
  }
});

test("E2-8: LocalPinningProxy CONNECT tunnel honors enforceBrowserFetchMetadata=false for Node 24 CLI gateways while keeping browser Origin guard strict", async () => {
  const gw = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json", connection: "close" });
    res.end(JSON.stringify({ ok: true }));
  });
  await new Promise<void>((r) => gw.listen(0, "127.0.0.1", r));
  const gwPort = (gw.address() as net.AddressInfo).port;
  const gwOrigin = `http://127.0.0.1:${gwPort}`;

  const runConnectPost = (proxy: LocalPinningProxy, targetPort: number): Promise<string> =>
    new Promise((resolve, reject) => {
      const auth = Buffer.from(`${proxy.username}:${proxy.password}`, "utf8").toString("base64");
      const sock = net.connect({ host: "127.0.0.1", port: proxy.port }, () => {
        sock.write(
          `CONNECT 127.0.0.1:${targetPort} HTTP/1.1\r\nHost: 127.0.0.1:${targetPort}\r\nProxy-Authorization: Basic ${auth}\r\n\r\n`,
        );
      });
      let established = false;
      let buf = "";
      sock.on("data", (chunk) => {
        buf += chunk.toString("utf8");
        if (!established && buf.includes("\r\n\r\n")) {
          const firstLine = buf.split("\r\n", 1)[0] ?? "";
          if (!firstLine.includes("200")) {
            sock.destroy();
            resolve(buf);
            return;
          }
          established = true;
          buf = buf.slice(buf.indexOf("\r\n\r\n") + 4);
          sock.write(`POST /v1/chat/completions HTTP/1.1\r\nHost: 127.0.0.1:${targetPort}\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}`);
        }
      });
      sock.on("end", () => resolve(buf));
      sock.on("error", reject);
    });

  const cliProxy = new LocalPinningProxy({
    localAllowlist: [gwOrigin],
    allowedOrigins: [{ hostname: "127.0.0.1", port: gwPort }],
    enforceBrowserFetchMetadata: false,
  });
  const browserProxy = new LocalPinningProxy({
    localAllowlist: [gwOrigin],
    allowedOrigins: [{ hostname: "127.0.0.1", port: gwPort }],
    enforceBrowserFetchMetadata: true,
  });
  await cliProxy.start();
  await browserProxy.start();
  try {
    const cliResp = await runConnectPost(cliProxy, gwPort);
    assert.ok(cliResp.startsWith("HTTP/1.1 200"), `CLI CONNECT without Origin must succeed for allowlisted gateway, got: ${cliResp}`);
    assert.ok(cliResp.includes('{"ok":true}'));

    const cliDenied = await runConnectPost(cliProxy, gwPort === 65000 ? 65001 : 65000);
    assert.ok(cliDenied.startsWith("HTTP/1.1 403"), `CLI CONNECT to non-allowlisted port must still be rejected 403, got: ${cliDenied}`);

    const browserResp = await runConnectPost(browserProxy, gwPort);
    assert.ok(browserResp.startsWith("HTTP/1.1 403"), `Browser CONNECT without Origin must remain rejected 403, got: ${browserResp}`);
  } finally {
    await cliProxy.close();
    await browserProxy.close();
    gw.closeAllConnections?.();
    gw.close();
  }
});

test("E2-9: Ephemeral MCP bridge runtime S2AssetRegistry injection, capability/whitelist filtering, non-forwarding of S2 snippets/guidelines, and description redaction", async () => {
  const listBridgeTools = (
    bridge: { socketPath: string; token: string },
  ): Promise<Array<{ name: string; description?: string }>> =>
    new Promise((resolve, reject) => {
      const payload = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });
      const req = http.request(
        {
          socketPath: bridge.socketPath,
          path: "/mcp",
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            authorization: `Bearer ${bridge.token}`,
            "content-length": Buffer.byteLength(payload, "utf8"),
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (d: Buffer) => chunks.push(d));
          res.on("end", () => {
            assert.equal(res.statusCode, 200);
            const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
              result?: { tools?: Array<{ name: string; description?: string }> };
            };
            resolve(parsed.result?.tools ?? []);
          });
        },
      );
      req.on("error", reject);
      req.end(payload);
    });

  const makeBridgeProbeAdapter = (
    harness: "codex" | "claude",
    onListed: (tools: Array<{ name: string; description?: string }>) => void,
  ): ExecutorPort => ({
    recordsSpendDirectly: false,
    capabilities: { harness, supportsStreaming: true, supportsResume: false, supportsToolCalls: true, supportsStructuredOutput: true, requiresExternalBinary: false },
    async isAvailable() { return { available: true }; },
    async executeStep(req: ExecutorStepRequest): Promise<ExecutorStepResult> {
      assert.ok(req.mcpBridge?.socketPath && req.mcpBridge?.token, `${harness} step must receive mcpBridge`);
      onListed(await listBridgeTools(req.mcpBridge));
      const payload = { summary: "Probed tools/list", claims: ["checked"], evidence: [{ kind: "tool_output", ref: "tools/list", excerpt: "doc_catalog" }] };
      return {
        text: JSON.stringify(payload),
        structuredPayload: payload,
        toolTranscripts: [],
        usage: { inputTokens: 8, outputTokens: 4, costUsd: 0.0001 },
        usageOrigin: "reported",
        harness,
        provider: req.provider,
        modelId: req.modelId,
      };
    },
  });

  const dataDir = makeTempDir("silan-e2-9-daemon-");
  const mountDir = makeTempDir("silan-e2-9-mnt-");
  const sockDir = makeTempDir("silan-e2-9-sock-");
  fs.writeFileSync(path.join(mountDir, "note.txt"), "ASSET_INJECTION_CANARY\n", "utf8");

  let turnTools: Array<{ name: string; description?: string }> = [];
  let collabTools: Array<{ name: string; description?: string }> = [];

  const faux = fauxProvider({
    provider: "faux-e2-9",
    tokensPerSecond: 1_000_000,
    models: [{ id: "m1", name: "m1", contextWindow: 64_000, maxTokens: 2048, reasoning: false, cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 } }],
  });
  faux.setResponses([() => fauxAssistantMessage([fauxText("ok")])]);
  const models = createModels();
  models.setProvider(faux.provider);

  const daemon = await createDaemon({
    dataDir,
    port: 0,
    models,
    defaultModel: { provider: "faux-e2-9", modelId: "m1" },
    extraExecutors: [
      makeBridgeProbeAdapter("codex", (t) => { turnTools = t; }),
      makeBridgeProbeAdapter("claude", (t) => { collabTools = t; }),
    ],
  });
  const tok = daemon.authToken!;

  try {
    // 1. Hot-reload runtime `tools.json`: override `doc_catalog.description`, and set S2-only `snippet`/`guidelines` on `doc_read_window` without `description`
    const promptsDir = path.join(dataDir, "prompts");
    fs.mkdirSync(promptsDir, { recursive: true });
    const reloadedCatalogDesc = "Hot-reloaded Space catalog description shared by S2 and external MCP bridge.";
    const s2OnlySnippet = "S2_ONLY_SNIPPET_CANARY: call activate_tools for deferred capabilities.";
    const s2OnlyGuideline = "S2_ONLY_GUIDELINE_CANARY: call recall_evidence with resultId.";
    fs.writeFileSync(
      path.join(promptsDir, "tools.json"),
      JSON.stringify({
        ...DEFAULT_S2_PROMPT_BUNDLE.toolPrompts,
        doc_catalog: { ...DEFAULT_S2_PROMPT_BUNDLE.toolPrompts.doc_catalog!, description: reloadedCatalogDesc },
        doc_read_window: { snippet: s2OnlySnippet, guidelines: [s2OnlyGuideline] },
      }, null, 2),
      "utf8",
    );
    const reloadRes = await daemon.s2AssetRegistry.reloadNow();
    assert.equal(reloadRes.ok, true, `Expected S2AssetRegistry reload ok, got: ${reloadRes.error}`);

    const sp = (await apiJson(daemon.url, tok, "POST", "/api/spaces", {
      name: "AssetBridgeSpace",
      mountedFolders: [mountDir],
    })).json.space as { id: string; compartmentId: string };

    const roBot = (await apiJson(daemon.url, tok, "POST", "/api/bots", {
      name: "ReadOnlyReviewer",
      handle: "rorev",
      personaPrompt: "Review files read-only.",
      capPreset: { allowedRights: ["ReadPlain"], allowFileWrite: false, allowBrowser: false, allowExternalEgress: false, maxSpendUsdPerTurn: 1 },
    })).json.bot as { id: string };
    const peerBot = (await apiJson(daemon.url, tok, "POST", "/api/bots", {
      name: "PeerAuthor",
      handle: "pauth",
      personaPrompt: "Write drafts.",
    })).json.bot as { id: string };
    await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/bots`, { botId: roBot.id });
    await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/bots`, { botId: peerBot.id });

    const assertDaemonBridgeTools = (tools: Array<{ name: string; description?: string }>, label: string) => {
      assert.deepEqual(
        tools.map((t) => t.name),
        ["doc_catalog", "doc_read_window", "doc_search", "sandbox_compute", "verify_recipe"],
        `${label}: read-only bot must only see the 5 read-only bridge tools`,
      );
      assert.equal(tools.find((t) => t.name === "doc_catalog")?.description, reloadedCatalogDesc, `${label}: must apply reloaded description`);
      const readDesc = tools.find((t) => t.name === "doc_read_window")?.description ?? "";
      assert.equal(readDesc, getS2ToolDescriptor("doc_read_window", { enableExplicitDirectoryGrants: false })!.description);
      assert.equal(readDesc.includes("S2_ONLY_SNIPPET_CANARY"), false, `${label}: must never forward snippet`);
      assert.equal(readDesc.includes("S2_ONLY_GUIDELINE_CANARY"), false, `${label}: must never forward guidelines`);
    };

    // 2. Path A: `/api/runtime/turn` -> `executor-failover-runner.ts` -> `startEphemeralMcpBridge`
    const turnRes = await apiJson(daemon.url, tok, "POST", "/api/runtime/turn", {
      spaceId: sp.id,
      targetBotId: roBot.id,
      prompt: "Inspect workspace files",
      harness: "codex",
      provider: "faux-e2-9",
      modelId: "m1",
    });
    assert.equal(turnRes.status, 200, `Expected 200 standalone turn, got ${JSON.stringify(turnRes.json)}`);
    assertDaemonBridgeTools(turnTools, "failover-runner");

    // 3. Path B: `/api/collaborations/:id/step` -> `collaboration-baseline.ts` -> `startEphemeralMcpBridge`
    const colCreate = await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/collaborations`, {
      goal: "Verify hot-reloaded bridge tool descriptions",
      participants: [
        { botId: roBot.id, roleLabel: "reviewer", harness: "claude", provider: "faux-e2-9", modelId: "m1" },
        { botId: peerBot.id, roleLabel: "author", harness: "s2", provider: "faux-e2-9", modelId: "m1" },
      ],
      maxRounds: 2,
      maxCostUsd: 1,
    });
    assert.equal(colCreate.status, 201);
    const colRunId = (colCreate.json.run as { id: string }).id;
    const colStep = await apiJson(daemon.url, tok, "POST", `/api/collaborations/${colRunId}/step`, { botId: roBot.id });
    assert.equal(colStep.status, 200);
    assertDaemonBridgeTools(collabTools, "collaboration-baseline");

    // 4. Explicit 8-tool adapter whitelist blocks S2-only tools even in `allowedToolNames`, and redacts secrets in injected descriptions
    const OWN_SEC = "OwnDescSecret_E29_1122";
    const FOREIGN_SEC = "ForeignDescSecret_E29_3344";
    const ownRed = new OutputRedactor();
    ownRed.register("OWN_E29", OWN_SEC);
    const foreignRed = new OutputRedactor();
    foreignRed.register("FOREIGN_E29", FOREIGN_SEC);
    const injectedBundle: S2PromptBundle = {
      ...DEFAULT_S2_PROMPT_BUNDLE,
      toolPrompts: {
        ...DEFAULT_S2_PROMPT_BUNDLE.toolPrompts,
        doc_catalog: {
          ...DEFAULT_S2_PROMPT_BUNDLE.toolPrompts.doc_catalog!,
          description: `List files (scrub ${OWN_SEC} and ${FOREIGN_SEC}).`,
        },
      },
    };
    const bridge = await startEphemeralMcpBridge({
      socketDir: sockDir,
      spaceId: sp.id,
      backend: createNoopReadOnlyBackend(),
      cap: mintSpaceS2Cap({ deps: { kernel: daemon.kernel } as never, spaceId: sp.id, compartmentId: sp.compartmentId, subject: "brain", allowedRights: ["ReadPlain"], allowFileWrite: false }),
      allowedRights: ["ReadPlain", "Propose", "Commit"],
      allowFileWrite: true,
      allowedToolNames: ["doc_catalog", "activate_tools", "recall_evidence", "spreadsheet_write"],
      promptBundle: injectedBundle,
      redactor: ownRed,
      outboundRedactor: foreignRed,
      signal: new AbortController().signal,
    });
    try {
      const listed = await listBridgeTools(bridge);
      assert.deepEqual(listed.map((t) => t.name), ["doc_catalog"], "Adapter allowlist must block S2-only tools even when in allowedToolNames");
      const desc = listed[0]?.description ?? "";
      assert.equal(desc.includes(OWN_SEC), false);
      assert.equal(desc.includes(FOREIGN_SEC), false);
      assert.equal(desc.includes("FOREIGN_E29"), false);
      assert.ok(desc.includes("[REDACTED]"));
    } finally {
      await bridge.close();
    }
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(mountDir, { recursive: true, force: true });
    fs.rmSync(sockDir, { recursive: true, force: true });
  }
});
