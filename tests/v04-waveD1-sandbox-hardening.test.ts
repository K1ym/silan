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

test("WAVE-D1-SANDBOX-2: Non-blocking async execution (<100ms /health during 1.5s script), AbortSignal cancel, SensitiveWorkspacePathDenied & HardSandboxUnavailable", async () => {
  const ws = makeTempDir("silan-d1-sbx-async-");
  const dataDir = makeTempDir("silan-d1-sbx-daemon-");
  const slowScript = path.join(ws, "slow.mjs");
  fs.writeFileSync(slowScript, "setTimeout(() => console.log('DONE'), 1500);\n");

  const daemon = await createDaemon({ dataDir, port: 0, authToken: "silan-d1-sbx-token-0123456789" });
  try {
    // 1. Concurrent /health stays < 100ms while 1.5s sandbox script runs
    const runPromise = runSandboxedScriptAsync({
      workspaceDir: ws,
      scriptPath: slowScript,
      silanDataDir: dataDir,
      timeoutMs: 5_000,
    });
    await new Promise((r) => setTimeout(r, 80));
    const t0 = performance.now();
    const healthRes = await fetch(`${daemon.url}/health`);
    const elapsedMs = performance.now() - t0;
    assert.equal(healthRes.status, 200);
    assert.ok(elapsedMs < 100, `Expected non-blocking /health < 100ms, got ${elapsedMs.toFixed(1)}ms`);
    const done = await runPromise;
    assert.equal(done.verdict, "accept");
    assert.equal(done.stdout.trim(), "DONE");

    // 2. AbortSignal cancels slow script promptly
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 120);
    const tAbort0 = performance.now();
    const aborted = await runSandboxedScriptAsync({
      workspaceDir: ws,
      scriptPath: slowScript,
      signal: ac.signal,
      timeoutMs: 5_000,
    });
    const abortElapsed = performance.now() - tAbort0;
    assert.equal(aborted.verdict, "reject");
    assert.equal(aborted.rejectReason, "SandboxAborted");
    assert.ok(abortElapsed < 1000, `Expected prompt abort, took ${abortElapsed.toFixed(1)}ms`);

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
