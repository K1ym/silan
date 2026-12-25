import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { collectSensitiveMountMaskArgs, finalizeMountMaskArgs, type BwrapRoBindMount } from "./mount-mask.ts";

export class SensitiveWorkspacePathError extends Error {
  readonly code = "SensitiveWorkspacePathDenied";
  constructor(message: string) {
    super(message);
    this.name = "SensitiveWorkspacePathError";
  }
}

export class AuthProfileIntegrityError extends Error {
  readonly code = "AuthProfileIntegrityDenied";
  constructor(message: string) {
    super(message);
    this.name = "AuthProfileIntegrityError";
  }
}

const MERGED_USR = ["/bin", "/lib", "/lib64", "/sbin"] as const;
const ETC_ALLOW = [
  "/etc/alternatives",
  "/etc/ld.so.cache",
  "/etc/ld.so.conf",
  "/etc/ld.so.conf.d",
  "/etc/localtime",
  "/etc/nsswitch.conf",
] as const;
const CLI_TLS_ETC_ALLOW = ["/etc/ssl", "/etc/ca-certificates", "/etc/pki"] as const;

function canonicalizeIfExists(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  try { return fs.realpathSync(resolved); } catch { return resolved; }
}

export function pathsOverlap(a: string, b: string): boolean {
  const pa = path.resolve(a);
  const pb = path.resolve(b);
  if (pa === pb || pa === "/" || pb === "/") return true;
  const ap = pa.endsWith(path.sep) ? pa : `${pa}${path.sep}`;
  const bp = pb.endsWith(path.sep) ? pb : `${pb}${path.sep}`;
  return pb.startsWith(ap) || pa.startsWith(bp);
}

function collectSensitiveRoots(silanDataDir?: string): string[] {
  const home = os.homedir();
  const raw = [
    path.join(home, ".silan-data"), path.join(home, ".ssh"), path.join(home, ".aws"),
    path.join(home, ".gnupg"), "/home/sandbox", ...(silanDataDir ? [silanDataDir] : []),
  ];
  const out = new Set<string>();
  for (const p of raw) { out.add(path.resolve(p)); out.add(canonicalizeIfExists(p)); }
  return [...out];
}

export function assertWorkspaceNotSensitive(workspaceDir: string, silanDataDir?: string): string {
  const homeLex = path.resolve(os.homedir());
  const homeReal = canonicalizeIfExists(os.homedir());
  const workspaceReal = fs.realpathSync(workspaceDir);
  if (workspaceReal === "/" || workspaceReal === "/home" || workspaceReal === homeLex || workspaceReal === homeReal) {
    throw new SensitiveWorkspacePathError("SensitiveWorkspacePathDenied: workspace overlaps protected root");
  }
  for (const root of collectSensitiveRoots(silanDataDir)) {
    if (pathsOverlap(workspaceReal, root)) {
      throw new SensitiveWorkspacePathError("SensitiveWorkspacePathDenied: workspace overlaps protected root");
    }
  }
  return workspaceReal;
}

function appendSystemAllowlist(args: string[]): void {
  // 1. Empty root + 2. /usr & merged-/usr symlinks (skip missing e.g. /lib64 on aarch64)
  args.push("--tmpfs", "/", "--ro-bind", "/usr", "/usr");
  for (const entry of MERGED_USR) {
    let st: fs.Stats;
    try { st = fs.lstatSync(entry); } catch { continue; }
    if (st.isSymbolicLink()) args.push("--symlink", fs.readlinkSync(entry), entry);
    else if (st.isDirectory()) args.push("--ro-bind", entry, entry);
  }
  // 3. Minimal /etc allowlist (NEVER /etc/shadow, /etc/gshadow, /etc/sudoers, /etc/resolv.conf)
  for (const entry of ETC_ALLOW) {
    let st: fs.Stats;
    try { st = fs.lstatSync(entry); } catch { continue; }
    if (st.isSymbolicLink()) {
      const target = fs.readlinkSync(entry);
      const abs = path.resolve(path.dirname(entry), target);
      if (abs === "/usr" || abs.startsWith("/usr/")) args.push("--symlink", target, entry);
    } else if (st.isFile() || st.isDirectory()) {
      args.push("--ro-bind", entry, entry);
    }
  }
}

export function buildBwrapProbeArgs(): string[] {
  const args: string[] = [];
  appendSystemAllowlist(args);
  args.push("--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp");
  args.push("--unshare-all", "--new-session", "--die-with-parent", "--cap-drop", "ALL", "--", "/bin/true");
  return args;
}

export interface HardenedBwrapSpec {
  readonly argv: string[];
  readonly env: Record<string, string>;
  readonly workspaceReal: string;
  readonly nodeRealPath: string;
}

const MOUNT_TARGET_PREFIX = "/workspace/mounts/";

function normalizeAndValidateMountTarget(raw: string): string {
  if (
    typeof raw !== "string" ||
    raw.length === 0 ||
    /[\u0000-\u001f\u007f]/.test(raw) ||
    raw.includes("\\") ||
    raw.split("/").includes("..")
  ) {
    throw new SensitiveWorkspacePathError("SensitiveWorkspacePathDenied: invalid mount sandboxPath");
  }
  const normalized = path.posix.normalize(raw);
  const target = normalized.endsWith("/") && normalized.length > 1 ? normalized.slice(0, -1) : normalized;
  if (!target.startsWith(MOUNT_TARGET_PREFIX) || target.length <= MOUNT_TARGET_PREFIX.length) {
    throw new SensitiveWorkspacePathError(
      `SensitiveWorkspacePathDenied: mount sandboxPath must reside under ${MOUNT_TARGET_PREFIX}`,
    );
  }
  return target;
}

/**
 * Strict non-overmounting minimal-root `bwrap` spec (`ZERO --ro-bind / /`).
 * Order: `--tmpfs /` -> `/usr` + merged-`/usr` -> minimal `/etc` -> `--dev`/`--proc`/`--tmpfs /tmp`
 * -> `--tmpfs /home` + `/home/sandbox` -> THEN `<nodePrefixDir>`, `<workspaceReal>`, & masked `roBindMounts`.
 */
export function buildHardenedBwrapSpec(params: {
  workspaceDir: string;
  privateHome: string;
  silanDataDir?: string;
  writableWorktree?: boolean;
  commandArgv: readonly string[];
  nodeExecPath?: string;
  roBindMounts?: ReadonlyArray<BwrapRoBindMount>;
  mountMaskMaxDepth?: number;
  mountMaskMaxDirs?: number;
}): HardenedBwrapSpec {
  const sensitiveRoots = collectSensitiveRoots(params.silanDataDir);
  const workspaceReal = assertWorkspaceNotSensitive(params.workspaceDir, params.silanDataDir);

  const nodeRealPath = params.nodeExecPath ? canonicalizeIfExists(params.nodeExecPath) : fs.realpathSync(process.execPath);
  const nodeBinDir = path.dirname(nodeRealPath);
  const nodePrefixDir = path.dirname(nodeBinDir);
  const homeReal = canonicalizeIfExists(os.homedir());
  const localDir = path.join(homeReal, ".local");
  const localShareDir = path.join(localDir, "share");
  const configDir = path.join(homeReal, ".config");

  const validatedMounts: Array<{ realHost: string; target: string }> = [];
  const validatedTargets: string[] = [];
  for (const entry of params.roBindMounts ?? []) {
    const realHost = assertWorkspaceNotSensitive(entry.hostPath, params.silanDataDir);
    if (!fs.lstatSync(realHost).isDirectory()) {
      throw new SensitiveWorkspacePathError("SensitiveWorkspacePathDenied: mount hostPath must be a directory");
    }
    const target = normalizeAndValidateMountTarget(entry.sandboxPath);
    if (validatedTargets.some((prev) => pathsOverlap(prev, target))) {
      throw new SensitiveWorkspacePathError(
        `SensitiveWorkspacePathDenied: duplicate or overlapping mount sandboxPath ${target}`,
      );
    }
    assertSafeCliBindEntry(realHost, target, sensitiveRoots, homeReal);
    validatedTargets.push(target);
    validatedMounts.push({ realHost, target });
  }

  const args: string[] = [];
  appendSystemAllowlist(args);
  // 4. Virtual FS & namespace hardening
  args.push("--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp", "--unshare-all", "--new-session", "--die-with-parent", "--cap-drop", "ALL");
  // 5. Isolated private home
  args.push("--tmpfs", "/home", "--dir", "/home/sandbox", "--bind", params.privateHome, "/home/sandbox");
  // 6. Runtime & workspace binds STRICTLY AFTER `--tmpfs /tmp` and `--tmpfs /home`
  if (nodePrefixDir !== "/usr" && !nodePrefixDir.startsWith("/usr/")) {
    const unsafe =
      nodePrefixDir === "/" || nodePrefixDir === "/home" || nodePrefixDir === homeReal ||
      nodePrefixDir === localDir || nodePrefixDir === localShareDir ||
      pathsOverlap(nodePrefixDir, configDir) ||
      sensitiveRoots.some((r) => pathsOverlap(nodePrefixDir, r));
    args.push("--ro-bind", unsafe ? nodeRealPath : nodePrefixDir, unsafe ? nodeRealPath : nodePrefixDir);
  }
  args.push(params.writableWorktree ? "--bind" : "--ro-bind", workspaceReal, workspaceReal);
  if (validatedMounts.length > 0) {
    args.push("--dir", "/workspace", "--dir", "/workspace/mounts");
    for (const mount of validatedMounts) {
      args.push("--dir", mount.target, "--ro-bind", mount.realHost, mount.target);
    }
    const allMounts = validatedMounts.map((m) => ({ hostRootReal: m.realHost, sandboxRoot: m.target }));
    const combinedMasks: string[] = [];
    for (const mount of validatedMounts) {
      const maskArgs = collectSensitiveMountMaskArgs({
        hostRootReal: mount.realHost,
        sandboxRoot: mount.target,
        maxDepth: params.mountMaskMaxDepth,
        maxDirs: params.mountMaskMaxDirs,
        allMounts,
      });
      for (const tok of maskArgs) combinedMasks.push(tok);
    }
    for (const tok of finalizeMountMaskArgs(combinedMasks)) args.push(tok);
  }
  args.push("--chdir", workspaceReal, "--");
  params.commandArgv.forEach((tok, idx) => args.push(idx === 0 && tok === "node" ? nodeRealPath : tok));

  const env: Record<string, string> = {
    PATH: `${nodeBinDir}:/usr/local/bin:/usr/bin:/bin`,
    HOME: "/home/sandbox",
    TMPDIR: "/tmp",
    XDG_CONFIG_HOME: "/home/sandbox/.config",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
  };
  if (validatedTargets.length > 0) {
    env.SILAN_MOUNT_DIR = validatedTargets[0]!;
    env.SILAN_MOUNT_DIRS = validatedTargets.join(":");
  }
  return { argv: args, env, workspaceReal, nodeRealPath };
}

function isStrictlyInsideDir(child: string, parent: string): boolean {
  const c = path.resolve(child);
  const p = path.resolve(parent);
  if (c === p) return false;
  const prefix = p.endsWith(path.sep) ? p : `${p}${path.sep}`;
  return c.startsWith(prefix);
}

function assertAuthProfilePathBoundary(candidatePath: string, silanDataDir?: string): void {
  const p = path.resolve(candidatePath);
  const homeLex = path.resolve(os.homedir());
  const homeReal = canonicalizeIfExists(homeLex);
  const forbiddenSubdirs = [".claude", ".codex", ".ssh", ".aws", ".gnupg", ".config"];
  const forbiddenRoots = new Set<string>([
    "/etc",
    ...forbiddenSubdirs.map((d) => path.join(homeLex, d)),
    ...forbiddenSubdirs.map((d) => path.join(homeReal, d)),
  ]);
  if (
    p === "/" ||
    p === "/home" ||
    p === homeLex ||
    p === homeReal ||
    [...forbiddenRoots].some((r) => pathsOverlap(p, r))
  ) {
    throw new AuthProfileIntegrityError(
      "AuthProfileIntegrityDenied: auth profile directory overlaps forbidden host or home root",
    );
  }

  const dataRoots = new Set<string>([
    path.resolve(path.join(homeLex, ".silan-data")),
    canonicalizeIfExists(path.join(homeReal, ".silan-data")),
    ...(silanDataDir ? [path.resolve(silanDataDir), canonicalizeIfExists(silanDataDir)] : []),
  ]);
  for (const dataRoot of dataRoots) {
    const secretsRoot = path.join(dataRoot, "secrets");
    if (pathsOverlap(p, secretsRoot)) {
      throw new AuthProfileIntegrityError(
        "AuthProfileIntegrityDenied: auth profile directory must never overlap Silan secrets directory",
      );
    }
    if (pathsOverlap(p, dataRoot)) {
      const runtimeAuthRoot = path.join(dataRoot, "runtime-auth");
      const runtimeAuthReal = canonicalizeIfExists(runtimeAuthRoot);
      const insideRuntimeAuth = isStrictlyInsideDir(p, runtimeAuthRoot) || isStrictlyInsideDir(p, runtimeAuthReal);
      if (!insideRuntimeAuth) {
        throw new AuthProfileIntegrityError(
          "AuthProfileIntegrityDenied: auth profile inside silanDataDir must reside strictly under runtime-auth/<subdir>",
        );
      }
    }
  }
}

export function assertSafeAuthProfileMountTarget(mountTarget: string): string {
  if (
    typeof mountTarget !== "string" ||
    mountTarget.length === 0 ||
    /[\u0000-\u001f\u007f]/.test(mountTarget) ||
    mountTarget.includes("\\") ||
    !mountTarget.startsWith("/") ||
    mountTarget.split("/").includes("..")
  ) {
    throw new AuthProfileIntegrityError("AuthProfileIntegrityDenied: invalid authProfileMountTarget path");
  }
  const normalized = path.posix.resolve(mountTarget);
  if (
    !normalized.startsWith("/home/sandbox/") ||
    normalized === "/home/sandbox" ||
    pathsOverlap(normalized, "/run/silan") ||
    pathsOverlap(normalized, "/etc") ||
    pathsOverlap(normalized, "/proc") ||
    pathsOverlap(normalized, "/dev")
  ) {
    throw new AuthProfileIntegrityError(
      "AuthProfileIntegrityDenied: authProfileMountTarget must reside strictly inside /home/sandbox/",
    );
  }
  return normalized;
}

/**
 * Separate directory vs file integrity validation for read-only CLI auth profile directories
 * (e.g. `~/.silan-data/runtime-auth/antigravity`): directories must be non-symlink & `0700`-compatible
 * (`mode & 0o077 === 0`); every nested file must be regular, non-symlink, `nlink === 1`, `mode & 0o077 === 0`.
 * Rejects overlap with forbidden host roots (`~/.claude`, `~/.codex`, `~/.ssh`, `~/.aws`, `~/.gnupg`, `~/.config`,
 * `/etc`, `/`, `$HOME`) and Silan data/secrets roots outside `<silanDataDir>/runtime-auth/<subdir>`.
 */
export function assertAuthProfileDirIntegrity(
  authProfileDir: string,
  opts?: { readonly silanDataDir?: string },
): string {
  const abs = path.resolve(authProfileDir);
  assertAuthProfilePathBoundary(abs, opts?.silanDataDir);
  let rootSt: fs.Stats;
  try {
    rootSt = fs.lstatSync(abs);
  } catch {
    throw new AuthProfileIntegrityError(`AuthProfileIntegrityDenied: auth profile directory does not exist`);
  }
  if (rootSt.isSymbolicLink() || !rootSt.isDirectory()) {
    throw new AuthProfileIntegrityError("AuthProfileIntegrityDenied: auth profile root must be a real directory");
  }
  if (process.platform !== "win32" && (rootSt.mode & 0o077) !== 0) {
    throw new AuthProfileIntegrityError("AuthProfileIntegrityDenied: auth profile directory must be owner-only (0700)");
  }
  const realRoot = fs.realpathSync(abs);
  assertAuthProfilePathBoundary(realRoot, opts?.silanDataDir);
  let visited = 0;
  const walk = (dir: string, depth: number) => {
    if (depth > 8) throw new AuthProfileIntegrityError("AuthProfileIntegrityDenied: auth profile nesting too deep");
    for (const name of fs.readdirSync(dir)) {
      visited += 1;
      if (visited > 512) throw new AuthProfileIntegrityError("AuthProfileIntegrityDenied: auth profile too many entries");
      const full = path.join(dir, name);
      const st = fs.lstatSync(full);
      if (st.isSymbolicLink()) {
        throw new AuthProfileIntegrityError(`AuthProfileIntegrityDenied: symlink forbidden in auth profile (${name})`);
      }
      if (process.platform !== "win32" && (st.mode & 0o077) !== 0) {
        throw new AuthProfileIntegrityError(`AuthProfileIntegrityDenied: non-owner permissions on ${name}`);
      }
      if (st.isDirectory()) {
        walk(full, depth + 1);
      } else if (st.isFile()) {
        if (st.nlink !== 1) {
          throw new AuthProfileIntegrityError(`AuthProfileIntegrityDenied: hardlinked file forbidden (${name})`);
        }
      } else {
        throw new AuthProfileIntegrityError(`AuthProfileIntegrityDenied: non-regular entry forbidden (${name})`);
      }
    }
  };
  walk(realRoot, 0);
  return realRoot;
}

export interface CliIsolationBwrapParams {
  scratchCwd: string;
  privateHome: string;
  silanDataDir?: string;
  commandArgv: readonly string[];
  nodeExecPath?: string;
  roBindPaths?: ReadonlyArray<{ hostPath: string; sandboxPath?: string }>;
  rwBindPaths?: ReadonlyArray<{ hostPath: string; sandboxPath: string }>;
  mcpSocketPath?: string;
  egressSocketPath?: string;
  authProfileDir?: string;
  authProfileMountTarget?: string;
  extraEnv?: Record<string, string | undefined>;
}

export function assertSafeCliBindEntry(
  realHost: string,
  target: string,
  sensitiveRoots: readonly string[],
  homeReal: string,
): void {
  const extraSensitive = [
    "/etc",
    path.join(homeReal, ".config"),
    path.join(homeReal, ".claude"),
    path.join(homeReal, ".codex"),
  ];
  if (
    realHost === "/" ||
    realHost === "/home" ||
    realHost === homeReal ||
    sensitiveRoots.some((r) => pathsOverlap(realHost, r)) ||
    extraSensitive.some((r) => pathsOverlap(realHost, r))
  ) {
    throw new SensitiveWorkspacePathError("SensitiveWorkspacePathDenied: bind hostPath overlaps protected root");
  }
  if (
    target === "/" ||
    target === "/home" ||
    target === "/home/sandbox" ||
    pathsOverlap(target, "/run/silan") ||
    pathsOverlap(target, "/etc") ||
    pathsOverlap(target, "/proc") ||
    pathsOverlap(target, "/dev")
  ) {
    throw new SensitiveWorkspacePathError("SensitiveWorkspacePathDenied: bind sandboxPath overlaps reserved mount");
  }
}

/**
 * Full `--unshare-all` (INCLUDING `--unshare-net`) minimal-root `bwrap` spec for external CLI harnesses
 * (`codex`, `claude`, `pi` worker, `acp`/`antigravity`). Zero `--ro-bind / /`; mounts ONLY scratch/worktree
 * cwd, read-only CLI binaries & Silan bridge, and step-scoped `/run/silan/{mcp,egress}.sock` Unix sockets.
 */
export function buildCliIsolationBwrapSpec(params: CliIsolationBwrapParams): HardenedBwrapSpec {
  const sensitiveRoots = collectSensitiveRoots(params.silanDataDir);
  const workspaceReal = assertWorkspaceNotSensitive(params.scratchCwd, params.silanDataDir);
  const nodeRealPath = params.nodeExecPath ? canonicalizeIfExists(params.nodeExecPath) : fs.realpathSync(process.execPath);
  const nodeBinDir = path.dirname(nodeRealPath);
  const nodePrefixDir = path.dirname(nodeBinDir);
  const homeReal = canonicalizeIfExists(os.homedir());
  const localDir = path.join(homeReal, ".local");
  const localShareDir = path.join(localDir, "share");
  const configDir = path.join(homeReal, ".config");

  const args: string[] = [];
  appendSystemAllowlist(args);
  for (const tlsEtc of CLI_TLS_ETC_ALLOW) {
    try {
      const st = fs.lstatSync(tlsEtc);
      if (!st.isSymbolicLink() && (st.isDirectory() || st.isFile())) {
        args.push("--ro-bind", tlsEtc, tlsEtc);
      }
    } catch {
      // optional on distro
    }
  }
  args.push("--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp", "--unshare-all", "--new-session", "--die-with-parent", "--cap-drop", "ALL");
  args.push("--tmpfs", "/home", "--dir", "/home/sandbox", "--bind", params.privateHome, "/home/sandbox");
  args.push("--dir", "/run", "--dir", "/run/silan");

  if (nodePrefixDir !== "/usr" && !nodePrefixDir.startsWith("/usr/")) {
    const unsafe =
      nodePrefixDir === "/" || nodePrefixDir === "/home" || nodePrefixDir === homeReal ||
      nodePrefixDir === localDir || nodePrefixDir === localShareDir ||
      pathsOverlap(nodePrefixDir, configDir) ||
      sensitiveRoots.some((r) => pathsOverlap(nodePrefixDir, r));
    args.push("--ro-bind", unsafe ? nodeRealPath : nodePrefixDir, unsafe ? nodeRealPath : nodePrefixDir);
  }

  const extraPathDirs: string[] = [nodeBinDir];
  for (const entry of params.roBindPaths ?? []) {
    const realHost = fs.realpathSync(entry.hostPath);
    const target = entry.sandboxPath ? path.resolve(entry.sandboxPath) : realHost;
    assertSafeCliBindEntry(realHost, target, sensitiveRoots, homeReal);
    args.push("--ro-bind", realHost, target);
    const st = fs.statSync(realHost);
    const binCandidate = st.isDirectory() ? target : path.dirname(target);
    if (!extraPathDirs.includes(binCandidate)) extraPathDirs.push(binCandidate);
  }

  for (const entry of params.rwBindPaths ?? []) {
    const realHost = fs.realpathSync(entry.hostPath);
    const target = path.resolve(entry.sandboxPath);
    assertSafeCliBindEntry(realHost, target, sensitiveRoots, homeReal);
    const st = fs.statSync(realHost);
    if (st.isDirectory()) args.push("--dir", target);
    args.push("--bind", realHost, target);
  }

  if (params.authProfileDir) {
    const realAuth = assertAuthProfileDirIntegrity(params.authProfileDir, { silanDataDir: params.silanDataDir });
    const mountTarget = assertSafeAuthProfileMountTarget(
      params.authProfileMountTarget ?? "/home/sandbox/.config/antigravity",
    );
    args.push("--ro-bind", realAuth, mountTarget);
  }

  args.push("--bind", workspaceReal, workspaceReal);
  if (params.mcpSocketPath) args.push("--bind", params.mcpSocketPath, "/run/silan/mcp.sock");
  if (params.egressSocketPath) args.push("--bind", params.egressSocketPath, "/run/silan/egress.sock");

  args.push("--chdir", workspaceReal, "--");
  params.commandArgv.forEach((tok, idx) => args.push(idx === 0 && tok === "node" ? nodeRealPath : tok));

  const env: Record<string, string> = {
    PATH: `${extraPathDirs.join(":")}:/usr/local/bin:/usr/bin:/bin`,
    HOME: "/home/sandbox",
    TMPDIR: "/tmp",
    XDG_CONFIG_HOME: "/home/sandbox/.config",
    XDG_DATA_HOME: "/home/sandbox/.local/share",
    XDG_CACHE_HOME: "/home/sandbox/.cache",
    NO_PROXY: "",
    no_proxy: "",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
  };
  for (const [k, v] of Object.entries(params.extraEnv ?? {})) {
    if (typeof v === "string") env[k] = v;
  }
  return { argv: args, env, workspaceReal, nodeRealPath };
}
