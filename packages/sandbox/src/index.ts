import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  assertWorkspaceNotSensitive,
  buildBwrapProbeArgs,
  buildHardenedBwrapSpec,
  SensitiveWorkspacePathError,
} from "./bwrap-args.ts";
import { SandboxMountMaskOverflowError } from "./mount-mask.ts";
import {
  attachCappedStream,
  clampTimeout,
  computeHarnessClosureHash,
  fingerprintDirectory,
  MAX_PIPE_BYTES,
  resolveCommandArgv,
  type RunSandboxedScriptParams,
  type SandboxIsolationMode,
  type SandboxResult,
} from "./sandbox-common.ts";
import { runWindowsRestrictedScriptAsync } from "./windows-restricted.ts";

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
export {
  computeHarnessClosureHash,
  fingerprintDirectory,
  type RunSandboxedScriptParams,
  type SandboxIsolationMode,
  type SandboxResult,
} from "./sandbox-common.ts";
export {
  buildWindowsRestrictedCleanEnv,
  resolveSandboxPythonCommand,
  runWindowsRestrictedScriptAsync,
} from "./windows-restricted.ts";

const bwrapProbeCache = new Map<string, boolean>();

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

/**
 * Non-blocking minimal-root async sandbox runner (`D-B1`, §7 Decision 2 Option A).
 * Uses `child_process.spawn` + `AbortSignal`, `64 KiB` capped pipes, zero `--ro-bind / /`,
 * and fails closed (`HardSandboxUnavailable`) when `requireHardIsolation: true` and `bwrap` is missing.
 */
export async function runSandboxedScriptAsync(params: RunSandboxedScriptParams): Promise<SandboxResult> {
  const effectivePlatform = params.platformOverride ?? process.platform;
  if (effectivePlatform === "win32") {
    if (params.allowWindowsRestricted === true) {
      return await runWindowsRestrictedScriptAsync(params);
    }
    if ((params.requireHardIsolation ?? true) || Boolean(params.roBindMounts && params.roBindMounts.length > 0)) {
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
    return await runWindowsRestrictedScriptAsync(params);
  }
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
