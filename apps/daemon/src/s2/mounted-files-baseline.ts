import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { PathGuard } from "../../../../packages/ports/src/fs/index.ts";

export const S2MountedFileFingerprintSchema = z
  .object({
    path: z.string().min(1).max(2048),
    sha256: z.string().regex(/^[0-9a-f]{64}$/).nullable(),
    sizeBytes: z.number().int().nonnegative(),
    mtimeMs: z.number().int().nonnegative(),
  })
  .strict();
export type S2MountedFileFingerprint = z.infer<typeof S2MountedFileFingerprintSchema>;

export const S2MountedFilesBaselineSchema = z
  .object({
    mountedRoots: z.array(z.string().min(1).max(2048)).max(32),
    files: z.array(S2MountedFileFingerprintSchema).max(256),
    truncated: z.boolean().default(false),
  })
  .strict();
export type S2MountedFilesBaseline = z.infer<typeof S2MountedFilesBaselineSchema>;

const BASELINE_SKIP_DIRS = new Set([".git", "node_modules", ".silan-tmp"]);
const BASELINE_SENSITIVE_FILES = new Set([".ds_store", ".env", ".npmrc", ".pypirc", ".netrc"]);
const MAX_BASELINE_SCAN_DEPTH = 4;
const MAX_BASELINE_SCAN_FILES = 256;
const MAX_BASELINE_VISITED = 1024;
const MAX_BASELINE_HASH_FILE_BYTES = 512 * 1024;
const MAX_BASELINE_TOTAL_HASH_BYTES = 4 * 1024 * 1024;

/** Bounded, PathGuard-enforced mounted-folder file fingerprint scan skipping hidden/sensitive dirs, symlinks, and hardlinks. */
export function scanSpaceMountedFilesBaseline(params: {
  readonly dataDir: string;
  readonly mountedFolders: readonly string[];
  readonly secretsDir?: string;
}): S2MountedFilesBaseline | undefined {
  if (params.mountedFolders.length === 0) return undefined;
  const secretsDir = params.secretsDir ?? path.join(params.dataDir, "secrets");
  const preimageDir = path.join(params.dataDir, "preimages");
  const mountedRoots: string[] = [];
  const seenRoots = new Set<string>();
  const byPath = new Map<string, S2MountedFileFingerprint>();
  let visited = 0;
  let hashedBytes = 0;
  let truncated = false;

  for (const rawMount of params.mountedFolders) {
    let guard: PathGuard;
    try {
      guard = new PathGuard({ mountedFolders: [rawMount], secretsDir, preimageDir, kernelDir: params.dataDir });
    } catch {
      continue;
    }
    const root = guard.getCanonicalMounts()[0];
    if (!root || seenRoots.has(root)) continue;
    seenRoots.add(root);
    mountedRoots.push(root);

    const walk = (dir: string, depth: number): void => {
      if (depth > MAX_BASELINE_SCAN_DEPTH) {
        truncated = true;
        return;
      }
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
      } catch {
        return;
      }
      for (const entry of entries) {
        if (visited >= MAX_BASELINE_VISITED || byPath.size >= MAX_BASELINE_SCAN_FILES) {
          truncated = true;
          return;
        }
        visited += 1;
        if (entry.isSymbolicLink()) continue;
        const lower = entry.name.toLowerCase();
        if (entry.isDirectory()) {
          if (entry.name.startsWith(".") || BASELINE_SKIP_DIRS.has(lower)) continue;
          const childDir = path.join(dir, entry.name);
          try { guard.resolveAndValidate(childDir); } catch { continue; }
          walk(childDir, depth + 1);
          continue;
        }
        if (!entry.isFile()) continue;
        if (BASELINE_SENSITIVE_FILES.has(lower) || lower.startsWith(".env.") || lower.startsWith(".silan-tmp-")) continue;
        const childFull = path.join(dir, entry.name);
        try {
          const resolved = guard.resolveAndValidate(childFull);
          const st = resolved.existingStat;
          if (!resolved.exists || !st || st.isSymbolicLink() || !st.isFile() || st.nlink > 1) continue;
          const sizeBytes = Math.max(0, st.size);
          const mtimeMs = Math.max(0, Math.floor(st.mtimeMs));
          let fileSha256: string | null = null;
          if (sizeBytes <= MAX_BASELINE_HASH_FILE_BYTES && hashedBytes + sizeBytes <= MAX_BASELINE_TOTAL_HASH_BYTES) {
            const read = guard.readRegularFileChecked(resolved, MAX_BASELINE_HASH_FILE_BYTES);
            if (!read.existed) continue;
            fileSha256 = crypto.createHash("sha256").update(read.content).digest("hex");
            hashedBytes += read.content.byteLength;
          }
          byPath.set(resolved.canonicalTarget, { path: resolved.canonicalTarget, sha256: fileSha256, sizeBytes, mtimeMs });
        } catch { /* skip unreadable, symlinked, or guarded entry */ }
      }
    };
    walk(root, 0);
  }

  if (mountedRoots.length === 0) return undefined;
  const files = [...byPath.values()].sort((a, b) => a.path.localeCompare(b.path));
  return { mountedRoots: mountedRoots.slice(0, 32), files, truncated };
}

export interface PreparedMountedFileBaselineEntry {
  readonly path: string;
  readonly label: string;
  readonly preSuspendExisted: boolean;
  readonly preSuspendSha256: string | null;
}

export function encodeMountedFileFingerprintVersion(f: { sha256: string | null; sizeBytes: number; mtimeMs: number }): string {
  return f.sha256 ?? `size:${f.sizeBytes}:mtime:${f.mtimeMs}`;
}

export function prepareMountedFileComparisonFromBaseline(params: {
  readonly preSuspendBaseline: S2MountedFilesBaseline | null;
  readonly liveScan: S2MountedFilesBaseline | undefined;
  readonly phase1CommittedShaByPath: ReadonlyMap<string, string>;
  readonly rejectedManifestFiles?: ReadonlyArray<{
    readonly path: string;
    readonly canonicalPath?: string;
    readonly expectedPreState: { readonly existed: boolean; readonly sha256: string | null };
  }>;
  readonly snapshotCreatedAtMs: number;
}): {
  readonly fileBaselines: PreparedMountedFileBaselineEntry[];
  readonly liveByPath: ReadonlyMap<string, S2MountedFileFingerprint>;
} {
  const { preSuspendBaseline, liveScan, phase1CommittedShaByPath, rejectedManifestFiles, snapshotCreatedAtMs } = params;
  const liveByPath = new Map((liveScan?.files ?? []).map((f) => [f.path, f]));
  const knownRoots = [...new Set([...(liveScan?.mountedRoots ?? []), ...(preSuspendBaseline?.mountedRoots ?? [])])];
  const formatRelLabel = (targetPath: string): string => {
    for (const root of knownRoots) {
      const prefix = root.endsWith(path.sep) ? root : `${root}${path.sep}`;
      if (targetPath.startsWith(prefix)) return path.relative(root, targetPath).split(path.sep).join("/");
    }
    return path.basename(targetPath) || targetPath;
  };
  const fileBaselines: PreparedMountedFileBaselineEntry[] = [];
  const seen = new Set<string>();
  const pushBase = (p: string, preSuspendExisted: boolean, preSuspendSha256: string | null) => {
    if (!p || seen.has(p)) return;
    seen.add(p);
    fileBaselines.push({ path: p, label: formatRelLabel(p), preSuspendExisted, preSuspendSha256 });
  };
  if (preSuspendBaseline) {
    for (const b of preSuspendBaseline.files) {
      pushBase(b.path, true, phase1CommittedShaByPath.get(b.path) ?? encodeMountedFileFingerprintVersion(b));
    }
    for (const f of rejectedManifestFiles ?? []) {
      pushBase(f.canonicalPath || f.path, f.expectedPreState.existed, f.expectedPreState.sha256);
    }
    for (const cur of liveScan?.files ?? []) {
      if (seen.has(cur.path)) continue;
      const committedSha = phase1CommittedShaByPath.get(cur.path);
      if (committedSha !== undefined) {
        pushBase(cur.path, true, committedSha);
      } else if (!preSuspendBaseline.truncated || cur.mtimeMs > snapshotCreatedAtMs) {
        pushBase(cur.path, false, null);
      }
    }
  } else {
    for (const f of rejectedManifestFiles ?? []) {
      pushBase(f.canonicalPath || f.path, f.expectedPreState.existed, f.expectedPreState.sha256);
    }
    for (const cur of liveScan?.files ?? []) {
      if (seen.has(cur.path)) continue;
      const committedSha = phase1CommittedShaByPath.get(cur.path);
      if (committedSha !== undefined && cur.sha256 === committedSha) continue;
      if (cur.mtimeMs > snapshotCreatedAtMs) pushBase(cur.path, true, "pre_pause");
    }
  }
  return { fileBaselines, liveByPath };
}
