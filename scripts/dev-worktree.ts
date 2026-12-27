#!/usr/bin/env node
/**
 * Per-worktree isolated live Silan Daemon + Vite HMR dev server.
 *
 * Guarantees:
 * - Zero contact with staging/production `:4731`, `~/.silan-data`, or `apps/web/dist`.
 * - Deterministic per-worktree port preference in `4200..4289` (falls forward if busy).
 * - Real Ring-0/Daemon instance (`explicit_default_b`, detached runs, Vault, SQLite) under
 *   `<worktree>/.silan/worktree-dev/data` paired with Vite HMR + SourceMaps (for Orca Design Mode).
 * - Explicit `allowedOrigins` across localhost and all host IPv4 interfaces (e.g. `10.144.144.1`)
 *   so remote foldable/mobile browsers pass Cookie CSRF and WebSocket ticket origin checks.
 *
 * Usage:
 *   node scripts/dev-worktree.ts            # Run in foreground (Ctrl-C stops both Vite & Daemon)
 *   node scripts/dev-worktree.ts --daemon   # Start detached in background & wait until /health is 200
 *   node scripts/dev-worktree.ts --status   # Print current worktree preview status
 *   node scripts/dev-worktree.ts --stop     # Gracefully stop background preview for this worktree
 */

import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = fs.realpathSync(path.resolve(__dirname, ".."));
const webDir = path.join(repoRoot, "apps", "web");
const worktreeDevRoot = path.join(repoRoot, ".silan", "worktree-dev");
const dataDir = path.join(worktreeDevRoot, "data");
const stateFile = path.join(worktreeDevRoot, "state.json");
const tokenFile = path.join(worktreeDevRoot, "auth-token");
const logFile = path.join(worktreeDevRoot, "dev.log");

const PORT_MIN = 4200;
const PORT_SPAN = 90; // 4200..4289 preferred, overflow up to 4299
const PORT_MAX = 4299;

interface WorktreeDevState {
  pid: number;
  vitePid: number | null;
  webPort: number;
  daemonPort: number;
  urls: string[];
  tokenPath: string;
  dataDir: string;
  startedAt: string;
}

function isProcessAlive(pid: number | null | undefined): boolean {
  if (!pid || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function readSavedState(): WorktreeDevState | null {
  if (!fs.existsSync(stateFile)) return null;
  try {
    return JSON.parse(fs.readFileSync(stateFile, "utf8")) as WorktreeDevState;
  } catch {
    return null;
  }
}

async function waitForExit(pid: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isProcessAlive(pid)) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return !isProcessAlive(pid);
}

async function stopExistingServer(quiet = false): Promise<void> {
  const state = readSavedState();
  if (!state) {
    if (!quiet) console.log("[dev-worktree] No active preview recorded for this worktree.");
    return;
  }

  for (const targetPid of [state.pid, state.vitePid]) {
    if (targetPid && targetPid !== process.pid && isProcessAlive(targetPid)) {
      try {
        process.kill(targetPid, "SIGTERM");
      } catch {
        // Ignore race if process already exited.
      }
      const exited = await waitForExit(targetPid, 5000);
      if (!exited && isProcessAlive(targetPid)) {
        try {
          process.kill(targetPid, "SIGKILL");
        } catch {
          // Ignore.
        }
      }
    }
  }

  try {
    fs.rmSync(stateFile, { force: true });
  } catch {
    // Ignore.
  }
  if (!quiet) {
    console.log(`[dev-worktree] Stopped isolated preview (port :${state.webPort}).`);
  }
}

function preferredPortForWorktree(rootPath: string): number {
  const digest = crypto.createHash("sha256").update(rootPath).digest();
  const offset = digest.readUInt16BE(0) % PORT_SPAN;
  return PORT_MIN + offset;
}

function isTcpPortFree(port: number, host = "0.0.0.0"): Promise<boolean> {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.unref();
    srv.once("error", () => resolve(false));
    srv.listen(port, host, () => {
      srv.close(() => resolve(true));
    });
  });
}

async function allocateWebPort(): Promise<number> {
  const explicit = process.env.SILAN_WORKTREE_PORT
    ? Number.parseInt(process.env.SILAN_WORKTREE_PORT, 10)
    : null;
  if (explicit && Number.isInteger(explicit) && explicit > 1024 && explicit !== 4731) {
    if (await isTcpPortFree(explicit)) return explicit;
    throw new Error(`Requested SILAN_WORKTREE_PORT=${explicit} is already in use.`);
  }

  const start = preferredPortForWorktree(repoRoot);
  for (let i = 0; i <= PORT_MAX - PORT_MIN; i += 1) {
    const candidate = PORT_MIN + ((start - PORT_MIN + i) % (PORT_MAX - PORT_MIN + 1));
    if (await isTcpPortFree(candidate)) return candidate;
  }
  throw new Error(`No free port available in range ${PORT_MIN}..${PORT_MAX}.`);
}

function collectHostIpv4Addresses(): string[] {
  const ips = new Set<string>();
  const nets = os.networkInterfaces();
  for (const entries of Object.values(nets)) {
    for (const info of entries ?? []) {
      const fam = typeof info.family === "string" ? info.family : String(info.family);
      if (fam === "IPv4" && !info.internal && info.address) {
        // Put 10.144.x.x / 100.x.x.x mesh addresses first for convenience
        ips.add(info.address);
      }
    }
  }
  return [...ips].sort((a, b) => {
    const rank = (ip: string) =>
      ip.startsWith("10.144.") || ip.startsWith("100.") ? 0 : ip.startsWith("10.") || ip.startsWith("192.168.") ? 1 : 2;
    return rank(a) - rank(b);
  });
}

function loadOrCreateWorktreeToken(): string {
  const envToken = process.env.SILAN_WORKTREE_TOKEN?.trim();
  if (envToken && envToken.length >= 16) return envToken;

  fs.mkdirSync(worktreeDevRoot, { recursive: true, mode: 0o700 });
  if (fs.existsSync(tokenFile)) {
    const saved = fs.readFileSync(tokenFile, "utf8").trim();
    if (saved.length >= 16) return saved;
  }
  const generated = `silan-dev-${crypto.randomBytes(8).toString("hex")}`;
  fs.writeFileSync(tokenFile, `${generated}\n`, { encoding: "utf8", mode: 0o600 });
  return generated;
}

async function probeHealth(port: number, timeoutMs = 2000): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/health`, { signal: controller.signal });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

async function printStatus(): Promise<void> {
  const state = readSavedState();
  if (!state || !isProcessAlive(state.pid)) {
    console.log(JSON.stringify({ running: false, worktree: repoRoot }, null, 2));
    return;
  }
  const healthy = await probeHealth(state.webPort);
  const token = fs.existsSync(tokenFile) ? fs.readFileSync(tokenFile, "utf8").trim() : null;
  console.log(
    JSON.stringify(
      {
        running: true,
        healthy,
        pid: state.pid,
        webPort: state.webPort,
        daemonPort: state.daemonPort,
        urls: state.urls,
        unlockToken: token,
        dataDir: state.dataDir,
        startedAt: state.startedAt,
      },
      null,
      2,
    ),
  );
}

async function launchDetachedAndWait(): Promise<void> {
  const existing = readSavedState();
  if (existing && isProcessAlive(existing.pid) && (await probeHealth(existing.webPort))) {
    await printStatus();
    return;
  }
  await stopExistingServer(true);

  fs.mkdirSync(worktreeDevRoot, { recursive: true, mode: 0o700 });
  const outFd = fs.openSync(logFile, "a");
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "--foreground"], {
    cwd: repoRoot,
    detached: true,
    stdio: ["ignore", outFd, outFd],
    env: process.env,
  });
  child.unref();
  fs.closeSync(outFd);

  const deadline = Date.now() + 25_000;
  while (Date.now() < deadline) {
    if (!isProcessAlive(child.pid)) {
      const tail = fs.existsSync(logFile) ? fs.readFileSync(logFile, "utf8").slice(-1500) : "";
      throw new Error(`Background dev-worktree exited prematurely:\n${tail}`);
    }
    const state = readSavedState();
    if (state && state.pid === child.pid && (await probeHealth(state.webPort, 1000))) {
      await printStatus();
      return;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for worktree dev preview to become healthy. Check ${logFile}`);
}

async function runForeground(): Promise<void> {
  await stopExistingServer(true);

  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const webPort = await allocateWebPort();
  const authToken = loadOrCreateWorktreeToken();
  const hostIps = collectHostIpv4Addresses();

  const allowedOrigins = [
    `http://127.0.0.1:${webPort}`,
    `http://localhost:${webPort}`,
    ...hostIps.map((ip) => `http://${ip}:${webPort}`),
  ];
  const urls = [
    ...hostIps.map((ip) => `http://${ip}:${webPort}`),
    `http://127.0.0.1:${webPort}`,
  ];

  const daemonEntryUrl = pathToFileURL(path.join(repoRoot, "apps", "daemon", "src", "index.ts")).href;
  const daemonMod = (await import(daemonEntryUrl)) as {
    createDaemon: (cfg: Record<string, unknown>) => Promise<{
      port: number;
      close: () => Promise<void>;
    }>;
  };

  const daemon = await daemonMod.createDaemon({
    host: "127.0.0.1",
    port: 0,
    dataDir,
    authToken,
    authorizationMode: "explicit_default_b",
    enableDetachedRuns: true,
    trustedProxies: true,
    allowedOrigins,
  });

  const viteBin = path.join(webDir, "node_modules", "vite", "bin", "vite.js");
  if (!fs.existsSync(viteBin)) {
    await daemon.close();
    throw new Error(`Missing Vite binary at ${viteBin}. Run setup ('npm --prefix apps/web ci') first.`);
  }

  let shuttingDown = false;
  let viteChild: ChildProcess | null = null;

  const shutdown = async (signal: string, exitCode = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\n[dev-worktree] Shutting down (${signal})...`);
    if (viteChild && viteChild.pid && isProcessAlive(viteChild.pid)) {
      try {
        viteChild.kill("SIGTERM");
      } catch {
        // Ignore.
      }
      await waitForExit(viteChild.pid, 4000);
    }
    try {
      await daemon.close();
    } catch (err) {
      console.error("[dev-worktree] Error closing daemon:", err);
    }
    try {
      const cur = readSavedState();
      if (cur?.pid === process.pid) {
        fs.rmSync(stateFile, { force: true });
      }
    } catch {
      // Ignore.
    }
    process.exit(exitCode);
  };

  process.on("SIGINT", () => void shutdown("SIGINT", 0));
  process.on("SIGTERM", () => void shutdown("SIGTERM", 0));

  viteChild = spawn(
    process.execPath,
    [viteBin, "--host", "0.0.0.0", "--port", String(webPort), "--strictPort"],
    {
      cwd: webDir,
      stdio: "inherit",
      env: {
        ...process.env,
        SILAN_DEV_DAEMON_URL: `http://127.0.0.1:${daemon.port}`,
      },
    },
  );

  const state: WorktreeDevState = {
    pid: process.pid,
    vitePid: viteChild.pid ?? null,
    webPort,
    daemonPort: daemon.port,
    urls,
    tokenPath: tokenFile,
    dataDir,
    startedAt: new Date().toISOString(),
  };
  fs.writeFileSync(stateFile, `${JSON.stringify(state, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });

  console.log("============================================================");
  console.log(" Silan Worktree Isolated Live Preview (Real Daemon + Vite HMR)");
  console.log(` Worktree : ${repoRoot}`);
  console.log(` Data Dir : ${dataDir}`);
  for (const u of urls) {
    console.log(` Live URL : ${u}`);
  }
  console.log(` Token    : ${authToken}`);
  console.log("============================================================");

  viteChild.on("exit", (code) => {
    if (!shuttingDown) {
      void shutdown("vite-exit", code ?? 1);
    }
  });
}

const args = new Set(process.argv.slice(2));
if (args.has("--stop")) {
  await stopExistingServer(false);
} else if (args.has("--status")) {
  await printStatus();
} else if (args.has("--daemon")) {
  await launchDetachedAndWait();
} else {
  await runForeground();
}
