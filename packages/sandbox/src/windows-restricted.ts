import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { assertWorkspaceNotSensitive, SensitiveWorkspacePathError } from "./bwrap-args.ts";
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

const pythonProbeCache = new Map<string, { command: string; prefixArgs: string[] } | null>();

const WINDOWS_SENSITIVE_SNAPSHOT_NAME_RX =
  /(?:^\.env(?:\..+)?$|^\.git$|^\.ssh$|^\.aws$|^\.gnupg$|^\.npmrc$|^\.pypirc$|^\.netrc$|(?:^|[_.-])(?:secret|secrets|token|tokens|credential|credentials|apikey|api_key)(?:$|[_.-])|\.(?:pem|key|p12|pfx|kdbx)$)/i;
const WINDOWS_SNAPSHOT_MAX_FILES = 512;
const WINDOWS_SNAPSHOT_MAX_TOTAL_BYTES = 16 * 1024 * 1024;
const WINDOWS_PATH_SECRET_RX = /(?:sk-[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{16,}|Bearer\s+|token=|apikey=|password=)/i;

export function resolveSandboxPythonCommand(
  platform: NodeJS.Platform = process.platform,
): { command: string; prefixArgs: string[] } {
  const cached = pythonProbeCache.get(platform);
  if (cached) return { command: cached.command, prefixArgs: [...cached.prefixArgs] };

  const candidates: Array<{ command: string; prefixArgs: string[]; probeArgs: string[] }> =
    platform === "win32"
      ? [
          { command: "python", prefixArgs: [], probeArgs: ["--version"] },
          { command: "python3", prefixArgs: [], probeArgs: ["--version"] },
          { command: "py", prefixArgs: ["-3"], probeArgs: ["-3", "--version"] },
        ]
      : [
          { command: "python3", prefixArgs: [], probeArgs: ["--version"] },
          { command: "python", prefixArgs: [], probeArgs: ["--version"] },
        ];

  for (const cand of candidates) {
    try {
      const probe = spawnSync(cand.command, cand.probeArgs, {
        stdio: "ignore",
        timeout: 3_000,
        shell: false,
      });
      if (probe.status === 0) {
        const resolved = { command: cand.command, prefixArgs: cand.prefixArgs };
        pythonProbeCache.set(platform, resolved);
        return { command: resolved.command, prefixArgs: [...resolved.prefixArgs] };
      }
    } catch {
      // try next Python binary candidate
    }
  }
  return platform === "win32" ? { command: "python", prefixArgs: [] } : { command: "python3", prefixArgs: [] };
}

export function buildWindowsRestrictedCleanEnv(params: {
  readonly isolatedHome: string;
  readonly isolatedTemp: string;
  readonly nodeBinDir: string;
  readonly extraSafePathDirs?: readonly string[];
  readonly mountSnapshotDirs?: readonly string[];
  readonly silanDataDir?: string;
  readonly platform?: NodeJS.Platform;
  readonly noProxyValue?: string;
}): Record<string, string> {
  const targetPlatform = params.platform ?? process.platform;
  const pathSep = targetPlatform === "win32" ? ";" : path.delimiter;
  const sysRoot = process.env.SystemRoot || process.env.WINDIR || "C:\\Windows";
  const winDir = process.env.WINDIR || sysRoot;
  const homeDir = os.homedir();
  const forbiddenRoots = [
    path.join(homeDir, ".silan-data"),
    path.join(homeDir, ".ssh"),
    path.join(homeDir, ".aws"),
    path.join(homeDir, ".gnupg"),
    ...(params.silanDataDir ? [path.resolve(params.silanDataDir)] : []),
  ];

  const safePathEntries: string[] = [];
  const addSafeDir = (rawDir: string | undefined) => {
    if (!rawDir) return;
    const trimmed = rawDir.trim();
    if (!trimmed || WINDOWS_PATH_SECRET_RX.test(trimmed) || /[\u0000-\u001f\u007f]/.test(trimmed)) return;
    const resolved = path.resolve(trimmed);
    for (const root of forbiddenRoots) {
      if (resolved === root || resolved.startsWith(`${root}${path.sep}`)) return;
    }
    if (!safePathEntries.includes(trimmed)) safePathEntries.push(trimmed);
  };

  addSafeDir(params.nodeBinDir);
  for (const extra of params.extraSafePathDirs ?? []) addSafeDir(extra);
  if (targetPlatform === "win32") {
    addSafeDir(
      sysRoot.includes("\\") ? `${sysRoot.replace(/\\+$/, "")}\\System32` : path.join(sysRoot, "System32"),
    );
    addSafeDir(sysRoot);
  }

  const rawHostPath = process.env.PATH || process.env.Path || "";
  for (const entry of rawHostPath.split(path.delimiter)) {
    if (!entry) continue;
    if (
      targetPlatform !== "win32" ||
      /(?:\\Windows\\|\\System32|Python|\\nodejs\\|\/usr\/bin|\/bin)/i.test(entry)
    ) {
      addSafeDir(entry);
    }
  }

  const appDataRoaming = path.join(params.isolatedHome, "AppData", "Roaming");
  const appDataLocal = path.join(params.isolatedHome, "AppData", "Local");
  const noProxy = params.noProxyValue ?? "*";

  const env: Record<string, string> = {
    SystemRoot: sysRoot,
    WINDIR: winDir,
    TEMP: params.isolatedTemp,
    TMP: params.isolatedTemp,
    TMPDIR: params.isolatedTemp,
    USERPROFILE: params.isolatedHome,
    HOME: params.isolatedHome,
    APPDATA: appDataRoaming,
    LOCALAPPDATA: appDataLocal,
    XDG_CONFIG_HOME: path.join(params.isolatedHome, ".config"),
    PATHEXT: ".COM;.EXE;.BAT;.CMD;.MJS;.JS;.PY",
    PATH: safePathEntries.join(pathSep),
    NO_PROXY: noProxy,
    no_proxy: noProxy,
    PIP_NO_INDEX: "1",
    NPM_CONFIG_OFFLINE: "true",
    PYTHONDONTWRITEBYTECODE: "1",
    PYTHONNOUSERSITE: "1",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
  };
  if (params.mountSnapshotDirs && params.mountSnapshotDirs.length > 0) {
    env.SILAN_MOUNT_DIR = params.mountSnapshotDirs[0]!;
    env.SILAN_MOUNT_DIRS = params.mountSnapshotDirs.join(pathSep);
  }
  return env;
}

function copySafeReadOnlySnapshot(params: {
  sourcePath: string;
  destPath: string;
  silanDataDir?: string;
  budget: { files: number; bytes: number };
  readOnlyFiles: boolean;
}): void {
  const realSource = assertWorkspaceNotSensitive(params.sourcePath, params.silanDataDir);
  const rootStat = fs.lstatSync(realSource);
  if (rootStat.isSymbolicLink()) return;

  const copyEntry = (src: string, dst: string, depth: number) => {
    if (depth > 8) return;
    const base = path.basename(src);
    if (depth > 0 && (base === "node_modules" || WINDOWS_SENSITIVE_SNAPSHOT_NAME_RX.test(base))) {
      return;
    }
    let st: fs.Stats;
    try {
      st = fs.lstatSync(src);
    } catch {
      return;
    }
    if (st.isSymbolicLink()) return;
    if (st.isDirectory()) {
      fs.mkdirSync(dst, { recursive: true, mode: 0o700 });
      for (const child of fs.readdirSync(src).sort()) {
        copyEntry(path.join(src, child), path.join(dst, child), depth + 1);
      }
      return;
    }
    if (!st.isFile() || st.nlink > 1) return;
    if (params.budget.files + 1 > WINDOWS_SNAPSHOT_MAX_FILES) {
      throw new SandboxMountMaskOverflowError(
        `SandboxMountMaskOverflow: Windows snapshot exceeded ${WINDOWS_SNAPSHOT_MAX_FILES}-file cap`,
      );
    }
    if (params.budget.bytes + st.size > WINDOWS_SNAPSHOT_MAX_TOTAL_BYTES) {
      throw new SandboxMountMaskOverflowError(
        `SandboxMountMaskOverflow: Windows snapshot exceeded ${WINDOWS_SNAPSHOT_MAX_TOTAL_BYTES}-byte cap`,
      );
    }
    params.budget.files += 1;
    params.budget.bytes += st.size;
    fs.mkdirSync(path.dirname(dst), { recursive: true, mode: 0o700 });
    fs.copyFileSync(src, dst);
    if (params.readOnlyFiles) {
      try {
        fs.chmodSync(dst, 0o444);
      } catch {
        // best-effort read-only attribute
      }
    }
  };

  copyEntry(realSource, params.destPath, 0);
}

function makeWritableRecursiveForCleanup(targetDir: string): void {
  if (!fs.existsSync(targetDir)) return;
  try {
    const st = fs.lstatSync(targetDir);
    if (st.isSymbolicLink()) return;
    try {
      fs.chmodSync(targetDir, st.isDirectory() ? 0o700 : 0o600);
    } catch {
      // ignore chmod errors
    }
    if (st.isDirectory()) {
      for (const name of fs.readdirSync(targetDir)) {
        makeWritableRecursiveForCleanup(path.join(targetDir, name));
      }
    }
  } catch {
    // ignore cleanup race
  }
}

function terminateWindowsProcessTree(pid: number, effectivePlatform: NodeJS.Platform): void {
  if (effectivePlatform === "win32" && process.platform === "win32") {
    try {
      const killer = spawn("taskkill", ["/PID", String(pid), "/T", "/F"], {
        stdio: "ignore",
        shell: false,
        windowsHide: true,
      });
      killer.on("error", () => {});
      killer.unref?.();
    } catch {
      // fallback to SIGKILL below
    }
  } else {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      // process group may already have exited
    }
  }
}

/**
 * Lev-approved Plan A: Honest Windows Restricted Sandbox (`isolationMode: "windows-restricted"`).
 * Never pretends to be Linux `bwrap`: runs inside a fresh empty isolated temp directory (`silan-win-sbx-*`),
 * copies only explicit read-only input snapshots (never bind-mounting live user folders), strips ALL
 * inherited environment variables except minimal safe Windows system paths, resolves Python cleanly,
 * and enforces hard timeout + `taskkill /PID <pid> /T /F` process-tree termination.
 */
export async function runWindowsRestrictedScriptAsync(params: RunSandboxedScriptParams): Promise<SandboxResult> {
  const effectivePlatform = params.platformOverride ?? process.platform;
  const mode: SandboxIsolationMode = "windows-restricted";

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

  const isolatedRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "silan-win-sbx-")));
  if (process.platform !== "win32") fs.chmodSync(isolatedRoot, 0o700);
  const isolatedWork = path.join(isolatedRoot, "work");
  const isolatedHome = path.join(isolatedRoot, "home");
  const isolatedTemp = path.join(isolatedRoot, "tmp");
  fs.mkdirSync(isolatedWork, { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.join(isolatedHome, "AppData", "Roaming"), { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.join(isolatedHome, "AppData", "Local"), { recursive: true, mode: 0o700 });
  fs.mkdirSync(isolatedTemp, { recursive: true, mode: 0o700 });

  try {
    const budget = { files: 0, bytes: 0 };
    const mountSnapshotDirs: string[] = [];
    try {
      copySafeReadOnlySnapshot({
        sourcePath: workspaceReal,
        destPath: isolatedWork,
        silanDataDir: params.silanDataDir,
        budget,
        readOnlyFiles: false,
      });
      for (const [idx, mount] of (params.roBindMounts ?? []).entries()) {
        const snapDest = path.join(isolatedRoot, "mounts", String(idx));
        fs.mkdirSync(snapDest, { recursive: true, mode: 0o700 });
        copySafeReadOnlySnapshot({
          sourcePath: mount.hostPath,
          destPath: snapDest,
          silanDataDir: params.silanDataDir,
          budget,
          readOnlyFiles: true,
        });
        mountSnapshotDirs.push(snapDest);
      }
      for (const [idx, snap] of (params.readOnlyInputSnapshots ?? []).entries()) {
        const safeRel = snap.targetRelPath
          ? path.normalize(snap.targetRelPath).replace(/^([/\\]|\.\.[/\\])+/, "")
          : String(idx);
        const snapDest = path.resolve(isolatedRoot, "inputs", safeRel);
        if (!snapDest.startsWith(`${path.join(isolatedRoot, "inputs")}${path.sep}`)) {
          throw new SensitiveWorkspacePathError("SensitiveWorkspacePathDenied: invalid snapshot targetRelPath");
        }
        copySafeReadOnlySnapshot({
          sourcePath: snap.hostPath,
          destPath: snapDest,
          silanDataDir: params.silanDataDir,
          budget,
          readOnlyFiles: true,
        });
        mountSnapshotDirs.push(snapDest);
      }
    } catch (err) {
      if (err instanceof SensitiveWorkspacePathError || err instanceof SandboxMountMaskOverflowError) {
        return {
          isolationMode: mode,
          exitCode: null,
          stdout: "",
          stderr: "",
          nodeModulesIntact: true,
          verdict: "reject",
          rejectReason:
            err instanceof SensitiveWorkspacePathError ? "SensitiveWorkspacePathDenied" : err.message,
        };
      }
      throw err;
    }

    const rawArgv = resolveCommandArgv(params, workspaceReal);
    const nodeRealPath = fs.realpathSync(process.execPath);
    const remapArg = (arg: string): string => {
      try {
        const resolved = path.isAbsolute(arg) ? (fs.existsSync(arg) ? fs.realpathSync(arg) : path.resolve(arg)) : null;
        if (
          resolved &&
          (resolved === workspaceReal || resolved.startsWith(`${workspaceReal}${path.sep}`))
        ) {
          const rel = path.relative(workspaceReal, resolved);
          return rel ? path.join(isolatedWork, rel) : isolatedWork;
        }
      } catch {
        // keep literal arg
      }
      return arg;
    };

    let spawnCmd = rawArgv[0]!;
    let spawnArgs = rawArgv.slice(1).map(remapArg);
    if (spawnCmd === "node" || spawnCmd === process.execPath) {
      spawnCmd = nodeRealPath;
    } else if (spawnCmd === "python" || spawnCmd === "python3") {
      const py = resolveSandboxPythonCommand(effectivePlatform);
      spawnCmd = py.command;
      spawnArgs = [...py.prefixArgs, ...spawnArgs];
    } else {
      spawnCmd = remapArg(spawnCmd);
    }

    const cleanEnv = buildWindowsRestrictedCleanEnv({
      isolatedHome,
      isolatedTemp,
      nodeBinDir: path.dirname(nodeRealPath),
      mountSnapshotDirs,
      silanDataDir: params.silanDataDir,
      platform: effectivePlatform,
      noProxyValue: "*",
    });

    const timeoutSignal = AbortSignal.timeout(clampTimeout(params.timeoutMs));
    const combinedSignal = params.signal ? AbortSignal.any([params.signal, timeoutSignal]) : timeoutSignal;

    const outcome = await new Promise<{ code: number | null; stdout: string; stderr: string; aborted: boolean }>(
      (resolve) => {
        if (combinedSignal.aborted) {
          resolve({ code: null, stdout: "", stderr: "", aborted: true });
          return;
        }
        const child = spawn(spawnCmd, spawnArgs, {
          cwd: isolatedWork,
          env: cleanEnv,
          shell: false,
          windowsHide: true,
          detached: process.platform !== "win32",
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
          if (reaperTimer) {
            clearTimeout(reaperTimer);
            reaperTimer = null;
          }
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
          if (child.pid) {
            terminateWindowsProcessTree(child.pid, effectivePlatform);
          }
          try {
            child.kill("SIGKILL");
          } catch {
            // already exited
          }
          if (!child.pid) {
            finish(null, true);
            return;
          }
          reaperTimer = setTimeout(() => finish(null, true), 500);
          reaperTimer.unref?.();
        };
        combinedSignal.addEventListener("abort", onAbort, { once: true });
        child.once("error", (err) => {
          if (!child.pid) {
            settled = true;
            cleanup();
            resolve({
              code: null,
              stdout: outCap.read(),
              stderr: `${errCap.read()}${err instanceof Error ? err.message : String(err)}`.slice(0, MAX_PIPE_BYTES),
              aborted: wasAborted || combinedSignal.aborted,
            });
          }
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
    makeWritableRecursiveForCleanup(isolatedRoot);
    try {
      fs.rmSync(isolatedRoot, { recursive: true, force: true });
    } catch {
      // best-effort isolated temp dir cleanup
    }
  }
}
