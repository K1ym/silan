import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export class SensitiveWorkspacePathError extends Error {
  readonly code = "SensitiveWorkspacePathDenied";
  constructor(message: string) {
    super(message);
    this.name = "SensitiveWorkspacePathError";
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

/**
 * Strict non-overmounting minimal-root `bwrap` spec (`ZERO --ro-bind / /`).
 * Order: `--tmpfs /` -> `/usr` + merged-`/usr` -> minimal `/etc` -> `--dev`/`--proc`/`--tmpfs /tmp`
 * -> `--tmpfs /home` + `/home/sandbox` -> THEN `<nodePrefixDir>` & `<workspaceReal>`.
 */
export function buildHardenedBwrapSpec(params: {
  workspaceDir: string;
  privateHome: string;
  silanDataDir?: string;
  writableWorktree?: boolean;
  commandArgv: readonly string[];
  nodeExecPath?: string;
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
  return { argv: args, env, workspaceReal, nodeRealPath };
}
