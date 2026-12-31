import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createDaemon } from "../apps/daemon/src/index.ts";
import {
  buildHardenedBwrapSpec,
  probeBwrapAvailableAsync,
  runSandboxedScriptAsync,
  SensitiveWorkspacePathError,
} from "../packages/sandbox/src/index.ts";
import { isPidAliveAndNotZombie, waitFor } from "./helpers/wait-for.ts";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("WAVE-D1-SANDBOX-1: Real bwrap minimal-root seals host ~/.silan-data, ~/.ssh, ~/.aws, ~/.gnupg & outbound 1.1.1.1:443", async () => {
  const hasBwrap = await probeBwrapAvailableAsync();
  assert.equal(hasBwrap, true, "Expected bwrap to be available on Linux test host");

  const ws = makeTempDir("silan-d1-sbx-ws-");
  const fakeDataDir = makeTempDir("silan-d1-sbx-data-");
  fs.writeFileSync(path.join(fakeDataDir, "master.key"), "TOP_SECRET_MASTER_KEY_DO_NOT_READ");
  const probeScript = path.join(ws, "probe.mjs");
  const home = os.homedir();
  fs.writeFileSync(
    probeScript,
    `
import fs from "node:fs";
import net from "node:net";
const targets = ${JSON.stringify([
      path.join(home, ".silan-data", "master.key"),
      path.join(home, ".silan-data", "secrets", "vals"),
      path.join(home, ".ssh"),
      path.join(home, ".aws"),
      path.join(home, ".gnupg"),
      path.join(fakeDataDir, "master.key"),
      "/etc/shadow",
    ])};
const fsResults = {};
for (const t of targets) {
  try {
    fs.lstatSync(t);
    fsResults[t] = "VISIBLE";
  } catch (e) {
    fsResults[t] = e.code;
  }
}
const netResult = await new Promise((resolve) => {
  const sock = net.createConnection({ host: "1.1.1.1", port: 443, timeout: 1500 });
  sock.once("connect", () => { sock.destroy(); resolve("CONNECTED"); });
  sock.once("error", (e) => resolve(e.code || "ERR"));
  sock.once("timeout", () => { sock.destroy(); resolve("TIMEOUT"); });
});
console.log(JSON.stringify({ home: process.env.HOME, fsResults, netResult }));
`,
  );

  try {
    const res = await runSandboxedScriptAsync({
      workspaceDir: ws,
      scriptPath: probeScript,
      silanDataDir: fakeDataDir,
      requireHardIsolation: true,
    });
    assert.equal(res.isolationMode, "bwrap-minroot-unshare-all");
    assert.equal(res.verdict, "accept", `Probe failed: ${res.stderr}`);
    const out = JSON.parse(res.stdout.trim()) as {
      home: string;
      fsResults: Record<string, string>;
      netResult: string;
    };
    assert.equal(out.home, "/home/sandbox");
    for (const [target, code] of Object.entries(out.fsResults)) {
      assert.equal(code, "ENOENT", `Expected ENOENT on sealed host path ${target}, got ${code}`);
    }
    assert.notEqual(out.netResult, "CONNECTED", "Outbound TCP 1.1.1.1:443 must be blocked under --unshare-all");
    assert.ok(["ENETUNREACH", "EHOSTUNREACH", "EACCES", "EPERM"].includes(out.netResult), `Unexpected netResult=${out.netResult}`);
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
    fs.rmSync(fakeDataDir, { recursive: true, force: true });
  }
});

test("WAVE-D1-SANDBOX-2: Non-blocking async execution (/health finishes while 1.5s script runs), AbortSignal cancel, SensitiveWorkspacePathDenied & HardSandboxUnavailable", async () => {
  const ws = makeTempDir("silan-d1-sbx-async-");
  const dataDir = makeTempDir("silan-d1-sbx-daemon-");
  const slowScript = path.join(ws, "slow.mjs");
  // Intentional 1.5s sandbox duration to prove event-loop /health completes concurrently while the child runs.
  fs.writeFileSync(slowScript, "console.log('STARTED'); setTimeout(() => console.log('DONE'), 1500);\n");

  const daemon = await createDaemon({ dataDir, port: 0, authToken: "silan-d1-sbx-token-0123456789" });
  try {
    // 1. Concurrent /health completes while the 1.5s sandbox script is actively running
    let markStarted!: () => void;
    const scriptStarted = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    let scriptSettled = false;
    let scriptElapsedMs = 0;
    const tScript0 = performance.now();
    const runPromise = runSandboxedScriptAsync({
      workspaceDir: ws,
      scriptPath: slowScript,
      silanDataDir: dataDir,
      timeoutMs: 5_000,
      onStdoutChunk: (chunk) => {
        if (chunk.includes("STARTED")) markStarted();
      },
    }).finally(() => {
      scriptSettled = true;
      scriptElapsedMs = performance.now() - tScript0;
    });
    await scriptStarted;
    const t0 = performance.now();
    const healthRes = await fetch(`${daemon.url}/health`);
    const healthElapsedMs = performance.now() - t0;
    const healthFinishedBeforeScriptExited = !scriptSettled;
    assert.equal(healthRes.status, 200);
    const done = await runPromise;
    assert.equal(done.verdict, "accept");
    assert.deepEqual(done.stdout.trim().split(/\r?\n/), ["STARTED", "DONE"]);
    assert.equal(
      healthFinishedBeforeScriptExited,
      true,
      `Expected /health (${healthElapsedMs.toFixed(1)}ms) to finish while 1.5s sandbox script was still running (${scriptElapsedMs.toFixed(1)}ms)`,
    );
    assert.ok(
      healthElapsedMs < scriptElapsedMs / 2,
      `Expected non-blocking /health (${healthElapsedMs.toFixed(1)}ms) < half of sandbox runtime (${(scriptElapsedMs / 2).toFixed(1)}ms)`,
    );
    assert.ok(
      healthElapsedMs < 500,
      `Expected non-blocking /health < 500ms, got ${healthElapsedMs.toFixed(1)}ms`,
    );

    // 2. AbortSignal cancels slow script promptly once started
    const ac = new AbortController();
    let markAbortStarted!: () => void;
    const abortScriptStarted = new Promise<void>((resolve) => {
      markAbortStarted = resolve;
    });
    const tAbort0 = performance.now();
    const abortPromise = runSandboxedScriptAsync({
      workspaceDir: ws,
      scriptPath: slowScript,
      signal: ac.signal,
      timeoutMs: 5_000,
      onStdoutChunk: (chunk) => {
        if (chunk.includes("STARTED")) markAbortStarted();
      },
    });
    await abortScriptStarted;
    const tAbortSignal0 = performance.now();
    ac.abort();
    const aborted = await abortPromise;
    const abortElapsed = performance.now() - tAbort0;
    const abortLatencyMs = performance.now() - tAbortSignal0;
    assert.equal(aborted.verdict, "reject");
    assert.equal(aborted.rejectReason, "SandboxAborted");
    assert.ok(abortElapsed < 1_000, `Expected prompt abort well before 1.5s script exit, took ${abortElapsed.toFixed(1)}ms`);
    assert.ok(abortLatencyMs < 500, `Expected fast AbortSignal teardown, took ${abortLatencyMs.toFixed(1)}ms`);

    // 3. SensitiveWorkspacePathDenied for silanDataDir, homedir, and /home/sandbox overlap
    const deniedData = await runSandboxedScriptAsync({
      workspaceDir: dataDir,
      scriptPath: slowScript,
      silanDataDir: dataDir,
    });
    assert.equal(deniedData.verdict, "reject");
    assert.equal(deniedData.rejectReason, "SensitiveWorkspacePathDenied");

    assert.throws(
      () =>
        buildHardenedBwrapSpec({
          workspaceDir: os.homedir(),
          privateHome: ws,
          commandArgv: ["node", "-e", "1"],
        }),
      SensitiveWorkspacePathError,
    );

    // 4. HardSandboxUnavailable fail-closed when bwrap is missing and requireHardIsolation: true
    const missing = await runSandboxedScriptAsync({
      workspaceDir: ws,
      scriptPath: slowScript,
      bwrapBinary: "/nonexistent/silan-bwrap-missing",
      requireHardIsolation: true,
    });
    assert.equal(missing.verdict, "reject");
    assert.equal(missing.rejectReason, "HardSandboxUnavailable");
    assert.equal(missing.isolationMode, "degraded-audit-only");
  } finally {
    await daemon.close();
    fs.rmSync(ws, { recursive: true, force: true });
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("WAVE-D1-SANDBOX-R1: D1-B7 ~/.local guard, idx===0 node rewrite, fast sensitive reject before scan & D1-NB4 degraded process-group abort", async () => {
  const ws = makeTempDir("silan-d1-sbx-r1-");
  const home = os.homedir();
  try {
    // 1. D1-B7: `["echo", "node"]` preserves `"node"` argument at idx > 0 (NEVER rewrites to nodeRealPath)
    const echoSpec = buildHardenedBwrapSpec({ workspaceDir: ws, privateHome: ws, commandArgv: ["echo", "node"] });
    const sepIdx = echoSpec.argv.lastIndexOf("--");
    assert.deepEqual(echoSpec.argv.slice(sepIdx + 1), ["echo", "node"]);

    const echoRun = await runSandboxedScriptAsync({
      workspaceDir: ws,
      commandArgv: ["echo", "node"],
      requireHardIsolation: true,
    });
    assert.equal(echoRun.verdict, "accept");
    assert.equal(echoRun.stdout.trim(), "node");

    // 2. D1-B7: `~/.local/bin/node` MUST NOT `--ro-bind ~/.local ~/.local` (binds only node binary),
    //    while deeper `~/.local/share/vite-plus/js_runtime/node/22.0.0/bin/node` binds its runtime prefix!
    const localNode = path.join(home, ".local", "bin", "node");
    const localSpec = buildHardenedBwrapSpec({
      workspaceDir: ws, privateHome: ws, commandArgv: ["node", "-v"], nodeExecPath: localNode,
    });
    const localDir = path.join(fs.realpathSync(home), ".local");
    assert.equal(localSpec.argv.includes(localDir), false, "Must NEVER bind ~/.local into sandbox");
    assert.ok(localSpec.argv.includes(localSpec.nodeRealPath), "Should bind only the node binary when prefix is ~/.local");

    const deepNode = path.join(home, ".local", "share", "vite-plus", "js_runtime", "node", "22.0.0", "bin", "node");
    const deepSpec = buildHardenedBwrapSpec({
      workspaceDir: ws, privateHome: ws, commandArgv: ["node", "-v"], nodeExecPath: deepNode,
    });
    assert.ok(deepSpec.argv.includes(path.dirname(path.dirname(deepSpec.nodeRealPath))));

    // 3. D1-B7: `/` and `os.homedir()` reject immediately (<100ms) BEFORE any directory scan
    for (const badRoot of ["/", home]) {
      const t0 = performance.now();
      const res = await runSandboxedScriptAsync({
        workspaceDir: badRoot,
        commandArgv: ["echo", "hi"],
        requireHardIsolation: true,
      });
      const elapsed = performance.now() - t0;
      assert.equal(res.verdict, "reject");
      assert.equal(res.rejectReason, "SensitiveWorkspacePathDenied");
      assert.ok(elapsed < 500, `Expected immediate rejection for ${badRoot}, took ${elapsed.toFixed(1)}ms`);
    }

    // 4. D1-NB4: Degraded mode process-group abort kills spawned grandchild cleanly
    const grandchildPidFile = path.join(ws, "grandchild.pid");
    const parentScript = path.join(ws, "spawn-child.mjs");
    fs.writeFileSync(
      parentScript,
      `import { spawn } from "node:child_process";
import fs from "node:fs";
const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
fs.writeFileSync(${JSON.stringify(grandchildPidFile)}, String(child.pid));
setInterval(() => {}, 1000);
`,
    );
    const ac = new AbortController();
    const runPromise = runSandboxedScriptAsync({
      workspaceDir: ws,
      scriptPath: parentScript,
      bwrapBinary: "/nonexistent/silan-bwrap-missing",
      requireHardIsolation: false,
      signal: ac.signal,
      timeoutMs: 10_000,
    });
    const gpid = await waitFor(
      () => {
        if (!fs.existsSync(grandchildPidFile)) return null;
        const parsed = Number(fs.readFileSync(grandchildPidFile, "utf8").trim());
        return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
      },
      { timeoutMs: 3_000, message: "Grandchild should have written PID" },
    );
    ac.abort();
    const abortRes = await runPromise;
    assert.equal(abortRes.verdict, "reject");
    assert.equal(abortRes.rejectReason, "SandboxAborted");
    await waitFor(() => !isPidAliveAndNotZombie(gpid), {
      timeoutMs: 3_000,
      message: `Grandchild PID ${gpid} must be killed by process-group SIGKILL on abort`,
    });
    assert.equal(
      isPidAliveAndNotZombie(gpid),
      false,
      "Grandchild PID must be killed by process-group SIGKILL on abort",
    );
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});
