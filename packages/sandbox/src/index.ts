import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import {
  assertWorkspaceNotSensitive,
  buildBwrapProbeArgs,
  buildHardenedBwrapSpec,
  SensitiveWorkspacePathError,
} from "./bwrap-args.ts";
import { SandboxMountMaskOverflowError, type BwrapRoBindMount } from "./mount-mask.ts";

export {
  assertAuthProfileDirIntegrity,
  assertSafeAuthProfileMountTarget,
  assertSafeCliBindEntry,
  assertWorkspaceNotSensitive,
  AuthProfileIntegrityError,
  buildBwrapProbeArgs,
  buildCliIsolationBwrapSpec,
  buildHardenedBwrapSpec,
  SensitiveWorkspacePathError,
  type CliIsolationBwrapParams,
  type HardenedBwrapSpec,
} from "./bwrap-args.ts";
export {
  collectSensitiveMountMaskArgs,
  SANDBOX_MOUNT_MASK_MAX_DEPTH,
  SANDBOX_MOUNT_MASK_MAX_DIRS,
  SandboxMountMaskOverflowError,
  type BwrapRoBindMount,
} from "./mount-mask.ts";

export type SandboxIsolationMode =
  | "bwrap-minroot-seccomp"
  | "bwrap-minroot-unshare-all"
  | "degraded-audit-only";

export interface SandboxResult {
  isolationMode: SandboxIsolationMode;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  nodeModulesIntact: boolean;
  verdict: "accept" | "reject";
  rejectReason?: string;
}

export interface RunSandboxedScriptParams {
  workspaceDir: string;
  scriptPath?: string;
  commandArgv?: readonly string[];
  args?: readonly string[];
  /** Optional bounded UTF-8 stdin payload (<= 256 KiB) piped to child process (`Wave E1`). */
  stdinText?: string;
  maliciousEnvInjectAttempt?: Record<string, string>;
  baselineHarnessHash?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  requireHardIsolation?: boolean;
  silanDataDir?: string;
  writableWorktree?: boolean;
  bwrapBinary?: string;
  roBindMounts?: ReadonlyArray<BwrapRoBindMount>;
  mountMaskMaxDepth?: number;
  mountMaskMaxDirs?: number;
  onStdoutChunk?: (chunk: string) => void;
  onStderrChunk?: (chunk: string) => void;
}

const MAX_PIPE_BYTES = 64 * 1024;
const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_TIMEOUT_MS = 300_000;
const bwrapProbeCache = new Map<string, boolean>();

function walkFilesSorted(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const name of fs.readdirSync(dir).sort()) {
    const full = path.join(dir, name);
    const st = fs.lstatSync(full);
    if (st.isDirectory()) walkFilesSorted(full, out);
    else if (st.isFile()) out.push(full);
  }
  return out;
}

export function fingerprintDirectory(dir: string): string {
  const hash = crypto.createHash("sha256");
  for (const file of walkFilesSorted(dir)) {
    hash.update(path.relative(dir, file));
    hash.update("\0");
    hash.update(fs.readFileSync(file));
    hash.update("\0");
  }
  return hash.digest("hex");
}

/**
 * Computes HarnessClosureHash over *.test.*, *testkit*, __mocks__, tsconfig*, vitest.config*, package.json.
 */
export function computeHarnessClosureHash(workspaceDir: string): string {
  const hash = crypto.createHash("sha256");
  for (const full of walkFilesSorted(workspaceDir)) {
    const rel = path.relative(workspaceDir, full);
    const base = path.basename(rel);
    const isHarnessFile =
      /\.test\.[cm]?[jt]sx?$/.test(base) ||
      /testkit/i.test(base) ||
      rel.includes("__mocks__") ||
      /^tsconfig.*\.json$/.test(base) ||
      /^vitest\.config\./.test(base) ||
      base === "package.json";
    if (!isHarnessFile) continue;
    hash.update(rel);
    hash.update("\0");
    if (base === "package.json") {
      try {
        const pkg = JSON.parse(fs.readFileSync(full, "utf8")) as Record<string, unknown>;
        hash.update(
          JSON.stringify({
            scripts: pkg.scripts ?? {},
            dependencies: pkg.dependencies ?? {},
            devDependencies: pkg.devDependencies ?? {},
          }),
        );
      } catch {
        hash.update(fs.readFileSync(full));
      }
    } else {
      hash.update(fs.readFileSync(full));
    }
    hash.update("\0");
  }
  return hash.digest("hex");
}

function resolveCommandArgv(params: RunSandboxedScriptParams, workspaceReal: string): string[] {
  if (params.commandArgv && params.commandArgv.length > 0) {
    return [...params.commandArgv];
  }
  if (!params.scriptPath) {
    throw new Error("SandboxInvalidInput: either scriptPath or commandArgv is required");
  }
  const absScript = path.isAbsolute(params.scriptPath)
    ? fs.realpathSync(params.scriptPath)
    : path.resolve(workspaceReal, params.scriptPath);
  return [fs.realpathSync(process.execPath), absScript, ...(params.args ?? [])];
}

export function probeBwrapAvailable(bwrapBinary = "bwrap"): boolean {
  const cached = bwrapProbeCache.get(bwrapBinary);
  if (cached !== undefined) return cached;
  const r = spawnSync(bwrapBinary, buildBwrapProbeArgs(), {
    stdio: "ignore",
    timeout: 5_000,
    shell: false,
  });
  const ok = r.status === 0;
  bwrapProbeCache.set(bwrapBinary, ok);
  return ok;
}

export async function probeBwrapAvailableAsync(bwrapBinary = "bwrap"): Promise<boolean> {
  const cached = bwrapProbeCache.get(bwrapBinary);
  if (cached !== undefined) return cached;
  const ok = await new Promise<boolean>((resolve) => {
    const child = spawn(bwrapBinary, buildBwrapProbeArgs(), {
      shell: false,
      stdio: "ignore",
      signal: AbortSignal.timeout(5_000),
      killSignal: "SIGKILL",
    });
    child.once("error", () => resolve(false));
    child.once("close", (code) => resolve(code === 0));
  });
  bwrapProbeCache.set(bwrapBinary, ok);
  return ok;
}

function clampTimeout(timeoutMs?: number): number {
  const raw = timeoutMs ?? DEFAULT_TIMEOUT_MS;
  return Math.max(100, Math.min(MAX_TIMEOUT_MS, Math.floor(raw)));
}

function attachCappedStream(
  stream: NodeJS.ReadableStream | null,
  maxBytes: number,
  onChunk?: (chunk: string) => void,
): { read(): string } {
  const decoder = new StringDecoder("utf8");
  const parts: string[] = [];
  let collected = 0;
  let emittedBytes = 0;
  let truncated = false;
  let flushed = false;
  const emit = (text: string) => {
    if (text.length === 0) return;
    emittedBytes += Buffer.byteLength(text, "utf8");
    parts.push(text);
    if (onChunk) {
      try {
        onChunk(text);
      } catch {
        // observer failures must never crash child execution
      }
    }
  };
  const flush = () => {
    if (flushed) return;
    flushed = true;
    if (truncated) return;
    const tail = decoder.end();
    if (tail.length > 0 && emittedBytes + Buffer.byteLength(tail, "utf8") <= maxBytes) {
      emit(tail);
    }
  };
  stream?.on("data", (chunk: Buffer | string) => {
    if (collected >= maxBytes) {
      truncated = true;
      return;
    }
    const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
    const remaining = maxBytes - collected;
    const slice = buf.byteLength > remaining ? ((truncated = true), buf.subarray(0, remaining)) : buf;
    collected += slice.byteLength;
    emit(decoder.write(slice));
  });
  stream?.once("end", flush);
  return {
    read: () => {
      flush();
      return parts.join("");
    },
  };
}

/**
 * Non-blocking minimal-root async sandbox runner (`D-B1`, §7 Decision 2 Option A).
 * Uses `child_process.spawn` + `AbortSignal`, `64 KiB` capped pipes, zero `--ro-bind / /`,
 * and fails closed (`HardSandboxUnavailable`) when `requireHardIsolation: true` and `bwrap` is missing.
 */
export async function runSandboxedScriptAsync(params: RunSandboxedScriptParams): Promise<SandboxResult> {
  const bwrapBinary = params.bwrapBinary ?? "bwrap";
  const requireHardIsolation = params.requireHardIsolation ?? true;
  const hasRoBindMounts = Boolean(params.roBindMounts && params.roBindMounts.length > 0);
  const hasBwrap = await probeBwrapAvailableAsync(bwrapBinary);
  const mode: SandboxIsolationMode = hasBwrap ? "bwrap-minroot-unshare-all" : "degraded-audit-only";

  if (!hasBwrap && (requireHardIsolation || hasRoBindMounts)) {
    return {
      isolationMode: "degraded-audit-only",
      exitCode: null,
      stdout: "",
      stderr: "",
      nodeModulesIntact: true,
      verdict: "reject",
      rejectReason: "HardSandboxUnavailable",
    };
  }

  // Validate sensitive workspace paths BEFORE running any directory/closure scan (D1-B7)
  let workspaceReal: string;
  try {
    workspaceReal = assertWorkspaceNotSensitive(params.workspaceDir, params.silanDataDir);
  } catch (err) {
    if (err instanceof SensitiveWorkspacePathError) {
      return {
        isolationMode: mode,
        exitCode: null,
        stdout: "",
        stderr: "",
        nodeModulesIntact: true,
        verdict: "reject",
        rejectReason: "SensitiveWorkspacePathDenied",
      };
    }
    throw err;
  }

  const nmDir = path.join(workspaceReal, "node_modules");
  const preNmHash = fingerprintDirectory(nmDir);
  if (params.baselineHarnessHash && computeHarnessClosureHash(workspaceReal) !== params.baselineHarnessHash) {
    return {
      isolationMode: mode,
      exitCode: 1,
      stdout: "",
      stderr: "",
      nodeModulesIntact: true,
      verdict: "reject",
      rejectReason: "UntrustedHarness:HarnessClosureHashDrift",
    };
  }

  const privateHome = fs.mkdtempSync(path.join(os.tmpdir(), "silan-sbx-home-"));
  fs.chmodSync(privateHome, 0o700);
  try {
    const cmdArgv = resolveCommandArgv(params, workspaceReal);
    let spec;
    try {
      spec = buildHardenedBwrapSpec({
        workspaceDir: workspaceReal,
        privateHome,
        silanDataDir: params.silanDataDir,
        writableWorktree: params.writableWorktree,
        commandArgv: cmdArgv,
        roBindMounts: params.roBindMounts,
        mountMaskMaxDepth: params.mountMaskMaxDepth,
        mountMaskMaxDirs: params.mountMaskMaxDirs,
      });
    } catch (err) {
      if (err instanceof SensitiveWorkspacePathError || err instanceof SandboxMountMaskOverflowError) {
        const rejectReason =
          err instanceof SensitiveWorkspacePathError
            ? "SensitiveWorkspacePathDenied"
            : err.message.startsWith("SandboxMountMaskOverflow")
              ? err.message
              : `SandboxMountMaskOverflow: ${err.message}`;
        return {
          isolationMode: mode,
          exitCode: null,
          stdout: "",
          stderr: "",
          nodeModulesIntact: true,
          verdict: "reject",
          rejectReason,
        };
      }
      throw err;
    }

    const timeoutSignal = AbortSignal.timeout(clampTimeout(params.timeoutMs));
    const combinedSignal = params.signal ? AbortSignal.any([params.signal, timeoutSignal]) : timeoutSignal;
    const spawnCmd = hasBwrap ? bwrapBinary : (cmdArgv[0] === "node" ? spec.nodeRealPath : cmdArgv[0]);
    const spawnArgs = hasBwrap ? spec.argv : cmdArgv.slice(1);
    const childEnv = hasBwrap ? spec.env : { ...spec.env, HOME: privateHome };

    const stdinBuf = params.stdinText !== undefined ? Buffer.from(params.stdinText, "utf8") : null;
    if (stdinBuf !== null && stdinBuf.byteLength > 256 * 1024) {
      return {
        isolationMode: mode,
        exitCode: null,
        stdout: "",
        stderr: "",
        nodeModulesIntact: true,
        verdict: "reject",
        rejectReason: `SandboxStdinLimitExceeded: stdin (${stdinBuf.byteLength} UTF-8 bytes) exceeds 262144-byte ceiling`,
      };
    }

    const outcome = await new Promise<{ code: number | null; stdout: string; stderr: string; aborted: boolean }>(
      (resolve) => {
        if (combinedSignal.aborted) {
          resolve({ code: null, stdout: "", stderr: "", aborted: true });
          return;
        }
        const child = spawn(spawnCmd, spawnArgs, {
          cwd: spec.workspaceReal,
          env: childEnv,
          shell: false,
          detached: !hasBwrap,
          stdio: [stdinBuf !== null ? "pipe" : "ignore", "pipe", "pipe"],
        });
        if (stdinBuf !== null && child.stdin) {
          child.stdin.on("error", () => {});
          child.stdin.end(stdinBuf);
        }
        const outCap = attachCappedStream(child.stdout, MAX_PIPE_BYTES, params.onStdoutChunk);
        const errCap = attachCappedStream(child.stderr, MAX_PIPE_BYTES, params.onStderrChunk);
        let settled = false;
        let wasAborted = false;
        let reaperTimer: NodeJS.Timeout | null = null;
        const cleanup = () => {
          if (reaperTimer) { clearTimeout(reaperTimer); reaperTimer = null; }
          combinedSignal.removeEventListener("abort", onAbort);
        };
        const finish = (code: number | null, aborted: boolean) => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve({ code, stdout: outCap.read(), stderr: errCap.read(), aborted });
        };
        const onAbort = () => {
          wasAborted = true;
          child.stdin?.destroy();
          child.stdout?.destroy();
          child.stderr?.destroy();
          if (!hasBwrap && child.pid) {
            try { process.kill(-child.pid, "SIGKILL"); } catch { /* already exited */ }
          }
          try { child.kill("SIGKILL"); } catch { /* already exited */ }
          if (!child.pid) {
            finish(null, true);
            return;
          }
          reaperTimer = setTimeout(() => finish(null, true), 500);
          reaperTimer.unref?.();
        };
        combinedSignal.addEventListener("abort", onAbort, { once: true });
        child.once("error", () => {
          if (!child.pid) finish(null, wasAborted || combinedSignal.aborted);
        });
        child.once("close", (code) => finish(code, wasAborted || combinedSignal.aborted));
      },
    );

    const nodeModulesIntact = preNmHash === fingerprintDirectory(nmDir);
    if (!nodeModulesIntact) {
      return {
        isolationMode: mode,
        exitCode: outcome.code,
        stdout: outcome.stdout,
        stderr: outcome.stderr,
        nodeModulesIntact: false,
        verdict: "reject",
        rejectReason: "NodeModulesTampered",
      };
    }
    if (outcome.aborted) {
      return {
        isolationMode: mode,
        exitCode: outcome.code,
        stdout: outcome.stdout,
        stderr: outcome.stderr,
        nodeModulesIntact: true,
        verdict: "reject",
        rejectReason: params.signal?.aborted ? "SandboxAborted" : "SandboxTimeout",
      };
    }
    return {
      isolationMode: mode,
      exitCode: outcome.code,
      stdout: outcome.stdout,
      stderr: outcome.stderr,
      nodeModulesIntact: true,
      verdict: outcome.code === 0 ? "accept" : "reject",
      rejectReason: outcome.code === 0 ? undefined : `NonZeroExit:${outcome.code}`,
    };
  } finally {
    fs.rmSync(privateHome, { recursive: true, force: true });
  }
}

/**
 * Legacy synchronous wrapper routed strictly through `bwrap-args.ts` (zero `--ro-bind / /`).
 * Prefer `runSandboxedScriptAsync` in all daemon and recipe paths.
 */
export function runSandboxedScript(params: RunSandboxedScriptParams): SandboxResult {
  const bwrapBinary = params.bwrapBinary ?? "bwrap";
  const hasRoBindMounts = Boolean(params.roBindMounts && params.roBindMounts.length > 0);
  const hasBwrap = probeBwrapAvailable(bwrapBinary);
  const mode: SandboxIsolationMode = hasBwrap ? "bwrap-minroot-unshare-all" : "degraded-audit-only";
  if (!hasBwrap && (params.requireHardIsolation === true || hasRoBindMounts)) {
    return {
      isolationMode: "degraded-audit-only",
      exitCode: null,
      stdout: "",
      stderr: "",
      nodeModulesIntact: true,
      verdict: "reject",
      rejectReason: "HardSandboxUnavailable",
    };
  }
  let workspaceReal: string;
  try {
    workspaceReal = assertWorkspaceNotSensitive(params.workspaceDir, params.silanDataDir);
  } catch (err) {
    if (err instanceof SensitiveWorkspacePathError) {
      return {
        isolationMode: mode,
        exitCode: null,
        stdout: "",
        stderr: "",
        nodeModulesIntact: true,
        verdict: "reject",
        rejectReason: "SensitiveWorkspacePathDenied",
      };
    }
    throw err;
  }
  const nmDir = path.join(workspaceReal, "node_modules");
  const preNmHash = fingerprintDirectory(nmDir);
  if (params.baselineHarnessHash && computeHarnessClosureHash(workspaceReal) !== params.baselineHarnessHash) {
    return {
      isolationMode: mode,
      exitCode: 1,
      stdout: "",
      stderr: "",
      nodeModulesIntact: true,
      verdict: "reject",
      rejectReason: "UntrustedHarness:HarnessClosureHashDrift",
    };
  }
  const privateHome = fs.mkdtempSync(path.join(os.tmpdir(), "silan-sbx-home-"));
  fs.chmodSync(privateHome, 0o700);
  try {
    const cmdArgv = resolveCommandArgv(params, workspaceReal);
    let spec;
    try {
      spec = buildHardenedBwrapSpec({
        workspaceDir: workspaceReal,
        privateHome,
        silanDataDir: params.silanDataDir,
        writableWorktree: params.writableWorktree,
        commandArgv: cmdArgv,
        roBindMounts: params.roBindMounts,
        mountMaskMaxDepth: params.mountMaskMaxDepth,
        mountMaskMaxDirs: params.mountMaskMaxDirs,
      });
    } catch (err) {
      if (err instanceof SensitiveWorkspacePathError || err instanceof SandboxMountMaskOverflowError) {
        const rejectReason =
          err instanceof SensitiveWorkspacePathError
            ? "SensitiveWorkspacePathDenied"
            : err.message.startsWith("SandboxMountMaskOverflow")
              ? err.message
              : `SandboxMountMaskOverflow: ${err.message}`;
        return {
          isolationMode: mode,
          exitCode: null,
          stdout: "",
          stderr: "",
          nodeModulesIntact: true,
          verdict: "reject",
          rejectReason,
        };
      }
      throw err;
    }
    const spawnCmd = hasBwrap ? bwrapBinary : (cmdArgv[0] === "node" ? spec.nodeRealPath : cmdArgv[0]);
    const spawnArgs = hasBwrap ? spec.argv : cmdArgv.slice(1);
    const proc = spawnSync(spawnCmd, spawnArgs, {
      cwd: spec.workspaceReal,
      env: hasBwrap ? spec.env : { ...spec.env, HOME: privateHome },
      stdio: ["ignore", "pipe", "pipe"],
      timeout: clampTimeout(params.timeoutMs),
      encoding: "utf8",
      shell: false,
    });
    const nodeModulesIntact = preNmHash === fingerprintDirectory(nmDir);
    const stdout = (proc.stdout ?? "").slice(0, MAX_PIPE_BYTES);
    const stderr = (proc.stderr ?? "").slice(0, MAX_PIPE_BYTES);
    if (!nodeModulesIntact) {
      return {
        isolationMode: mode,
        exitCode: proc.status,
        stdout,
        stderr,
        nodeModulesIntact: false,
        verdict: "reject",
        rejectReason: "NodeModulesTampered",
      };
    }
    return {
      isolationMode: mode,
      exitCode: proc.status,
      stdout,
      stderr,
      nodeModulesIntact: true,
      verdict: proc.status === 0 ? "accept" : "reject",
      rejectReason: proc.status === 0 ? undefined : `NonZeroExit:${proc.status}`,
    };
  } finally {
    fs.rmSync(privateHome, { recursive: true, force: true });
  }
}
