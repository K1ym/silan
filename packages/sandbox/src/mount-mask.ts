import fs from "node:fs";
import path from "node:path";

export class SandboxMountMaskOverflowError extends Error {
  readonly code = "SandboxMountMaskOverflow";
  constructor(message: string) {
    super(message);
    this.name = "SandboxMountMaskOverflowError";
  }
}

export type BwrapRoBindMount = {
  readonly hostPath: string;
  readonly sandboxPath: string;
};

export const SANDBOX_MOUNT_MASK_MAX_DEPTH = 12;
export const SANDBOX_MOUNT_MASK_MAX_DIRS = 4_000;

const MAX_SYMLINK_HOPS = 40;
const HEAVY_DEP_DIRS = new Set(["node_modules", ".venv", "__pycache__"]);
const SAFE_ENV_TEMPLATES = new Set([".env.example", ".env.sample", ".env.template"]);

const isPrunedDirName = (lower: string): boolean =>
  HEAVY_DEP_DIRS.has(lower) || lower === ".git" || lower.startsWith(".silan-");

const isSensitiveName = (lower: string): boolean =>
  lower === ".git" ||
  lower.startsWith(".silan-") ||
  ((lower === ".env" || lower.startsWith(".env.")) && !SAFE_ENV_TEMPLATES.has(lower));

function clampMaskLimit(value: number | undefined, hardMax: number): number {
  if (value === undefined || Number.isNaN(value)) return hardMax;
  return Math.max(1, Math.min(hardMax, Math.floor(value)));
}

interface MountEntry {
  readonly hostRootReal: string;
  readonly sandboxRoot: string;
}

/**
 * Resolves a symlink hop-by-hop strictly inside the virtual sandbox mount namespace
 * (`allMounts`), mirroring Linux kernel path resolution inside `bwrap` AFTER all
 * `--tmpfs`-pruned directories (`node_modules`, `.venv`, `__pycache__`, `.git`,
 * `.silan-*`) are overlaid with empty tmpfs. Returns `"dir"` or `"file"` only when
 * the target resolves to a live non-root in-sandbox mount target, else `null`.
 */
function resolveVirtualSandboxSymlinkTarget(
  initialHostPath: string,
  initialSandboxPath: string,
  allMounts: readonly MountEntry[],
): { readonly kind: "dir" | "file"; readonly targetSandboxPath: string } | null {
  const lookupMount = (virtPath: string): MountEntry | undefined =>
    allMounts.find((m) => virtPath === m.sandboxRoot || virtPath.startsWith(`${m.sandboxRoot}/`));

  const hostPathFor = (owner: MountEntry, virtPath: string): string =>
    virtPath === owner.sandboxRoot
      ? owner.hostRootReal
      : path.join(owner.hostRootReal, ...virtPath.slice(owner.sandboxRoot.length + 1).split("/"));

  let virtDir = path.posix.dirname(initialSandboxPath);
  let queue: string[] = [path.posix.basename(initialSandboxPath)];
  let requireDir = false;
  let hops = 0;

  // Component-by-component walk mirroring Linux fs/namei.c:
  // - Never collapses `symlink/..` lexically before resolving `symlink`.
  // - Follows up to Linux MAXSYMLINKS (40) symlink hops (`>= 41` => kernel ELOOP).
  // - Empty `--tmpfs` pruned dirs allow immediate `..` escape, never child lookups.
  while (queue.length > 0) {
    const seg = queue.shift()!;
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      virtDir = path.posix.dirname(virtDir);
      continue;
    }

    const virtNext = path.posix.join(virtDir, seg);
    const hasMore = queue.some((s) => s !== "" && s !== ".");

    if (virtNext === "/workspace" || virtNext === "/workspace/mounts") {
      if (!hasMore) return null;
      virtDir = virtNext;
      continue;
    }

    const owner = lookupMount(virtNext);
    if (!owner) return null;
    if (virtNext === owner.sandboxRoot) {
      if (!hasMore) return null; // Never mount --tmpfs over a mount root itself
      virtDir = virtNext;
      continue;
    }

    const hostNext = virtNext === initialSandboxPath ? initialHostPath : hostPathFor(owner, virtNext);
    let st: fs.Stats;
    try {
      st = fs.lstatSync(hostNext);
    } catch {
      return null;
    }

    if (st.isSymbolicLink()) {
      hops += 1;
      if (hops > MAX_SYMLINK_HOPS) return null;
      let rawLink: string;
      try {
        rawLink = fs.readlinkSync(hostNext);
      } catch {
        return null;
      }
      if (!rawLink) return null;
      if (rawLink.startsWith("/")) virtDir = "/";
      if (!hasMore) requireDir = rawLink.endsWith("/");
      queue = [...rawLink.split("/"), ...queue];
      continue;
    }

    if (hasMore) {
      if (!st.isDirectory()) return null;
      if (isPrunedDirName(seg.toLowerCase())) {
        const nextReal = queue.find((s) => s !== "" && s !== ".");
        if (nextReal !== "..") return null; // Empty --tmpfs inside bwrap => ENOENT for child entries
      }
      virtDir = virtNext;
      continue;
    }

    if (requireDir && !st.isDirectory()) return null;
    return { kind: st.isDirectory() ? "dir" : "file", targetSandboxPath: virtNext };
  }

  return null;
}

export function finalizeMountMaskArgs(rawArgs: readonly string[]): string[] {
  const tmpfs = new Set<string>();
  const files = new Set<string>();
  for (let i = 0; i < rawArgs.length; ) {
    if (rawArgs[i] === "--tmpfs" && i + 1 < rawArgs.length) { tmpfs.add(rawArgs[i + 1]!); i += 2; }
    else if (rawArgs[i] === "--ro-bind" && i + 2 < rawArgs.length) { files.add(rawArgs[i + 2]!); i += 3; }
    else { i += 1; }
  }
  const keptTmpfs: string[] = [];
  for (const t of [...tmpfs].sort((a, b) => a.length - b.length || (a < b ? -1 : 1))) {
    if (!keptTmpfs.some((anc) => t.startsWith(`${anc}/`))) keptTmpfs.push(t);
  }
  const out: string[] = [];
  for (const t of keptTmpfs) out.push("--tmpfs", t);
  for (const f of [...files].sort()) {
    if (!keptTmpfs.some((anc) => f === anc || f.startsWith(`${anc}/`))) out.push("--ro-bind", "/dev/null", f);
  }
  return out;
}

/**
 * Fail-closed recursive walk over a real read-only host mount root (`fs.lstatSync` only,
 * NEVER follows host symlinks out of the virtual sandbox tree) that generates `bwrap`
 * overlay mask arguments (`--tmpfs` for sensitive/heavy directories emitted FIRST, then
 * `--ro-bind /dev/null` for sensitive files, multi-hardlinked files `st.nlink > 1`, and
 * live in-sandbox sensitive symlinks). Throws `SandboxMountMaskOverflowError` on overflow.
 */
export function collectSensitiveMountMaskArgs(params: {
  hostRootReal: string;
  sandboxRoot: string;
  maxDepth?: number;
  maxDirs?: number;
  allMounts?: ReadonlyArray<MountEntry>;
}): string[] {
  const maxDepth = clampMaskLimit(params.maxDepth, SANDBOX_MOUNT_MASK_MAX_DEPTH);
  const maxDirs = clampMaskLimit(params.maxDirs, SANDBOX_MOUNT_MASK_MAX_DIRS);
  const sandboxRoot = path.posix.normalize(params.sandboxRoot);
  const allMounts: readonly MountEntry[] =
    params.allMounts && params.allMounts.length > 0
      ? params.allMounts.map((m) => ({
          hostRootReal: m.hostRootReal,
          sandboxRoot: path.posix.normalize(m.sandboxRoot),
        }))
      : [{ hostRootReal: params.hostRootReal, sandboxRoot }];

  const rawArgs: string[] = [];
  let dirsVisited = 0;

  const walk = (hostDir: string, relParts: readonly string[], depth: number): void => {
    dirsVisited += 1;
    if (dirsVisited > maxDirs) {
      throw new SandboxMountMaskOverflowError(
        `SandboxMountMaskOverflow: directory count exceeded limit (${maxDirs}) while scanning ${sandboxRoot}`,
      );
    }
    if (depth > maxDepth) {
      throw new SandboxMountMaskOverflowError(
        `SandboxMountMaskOverflow: directory depth (${depth}) exceeded limit (${maxDepth}) while scanning ${sandboxRoot}`,
      );
    }

    const entries = fs.readdirSync(hostDir).sort();
    for (const name of entries) {
      const hostEntry = path.join(hostDir, name);
      const st = fs.lstatSync(hostEntry);
      const lower = name.toLowerCase();
      const sandboxEntry = path.posix.join(sandboxRoot, ...relParts, name);
      const isHeavy = HEAVY_DEP_DIRS.has(lower);
      const isSensitive = isSensitiveName(lower);

      if (isHeavy || isSensitive) {
        if (st.isDirectory()) {
          rawArgs.push("--tmpfs", sandboxEntry);
        } else if (st.isSymbolicLink()) {
          const target = resolveVirtualSandboxSymlinkTarget(hostEntry, sandboxEntry, allMounts);
          if (target?.kind === "dir") rawArgs.push("--tmpfs", target.targetSandboxPath);
          else if (target?.kind === "file") rawArgs.push("--ro-bind", "/dev/null", target.targetSandboxPath);
        } else if (isSensitive || st.nlink > 1) {
          rawArgs.push("--ro-bind", "/dev/null", sandboxEntry);
        }
        continue;
      }

      if (st.isDirectory()) {
        if (depth + 1 > maxDepth) {
          throw new SandboxMountMaskOverflowError(
            `SandboxMountMaskOverflow: directory depth (${depth + 1}) exceeded limit (${maxDepth}) at ${sandboxEntry}`,
          );
        }
        walk(hostEntry, [...relParts, name], depth + 1);
      } else if (!st.isSymbolicLink() && st.nlink > 1) {
        rawArgs.push("--ro-bind", "/dev/null", sandboxEntry);
      }
    }
  };

  walk(params.hostRootReal, [], 0);
  return finalizeMountMaskArgs(rawArgs);
}
