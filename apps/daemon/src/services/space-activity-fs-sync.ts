import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import {
  NonNegativeEpochMsSchema,
  SpaceIdSchema,
  isSafeMountRelativePath,
  type Space,
} from "../../../../packages/contracts/src/index.ts";
import { sha256Hex } from "../../../../packages/kernel/src/index.ts";
import { assertArtifactsDirIntegrity } from "../../../../packages/ports/src/effects/index.ts";
import { PathGuard } from "../../../../packages/ports/src/fs/index.ts";
import { getPatternOnlyLeakFirewall, zeroBuffer } from "../../../../packages/secrets/src/index.ts";
import { isReservedCompartmentId } from "../routes/helpers.ts";
import { isSpaceCompartmentShredded } from "../runtime/basis.ts";
import {
  inspectSensitiveWritePayload,
  resolveSensitiveWriteFirewall,
  type SensitiveWriteFirewallDeps,
} from "../security/sensitive-write-guard.ts";
import { resolveRing0EffectOwnerSpace } from "../stores/effects.ts";
import { listRing0EffectRows, type KernelEffectListRow } from "../stores/ring0-inspect.ts";
import type {
  AuthSecurityDeps,
  DaemonAuthContext,
  RouteMemoryWikiDeps,
  RouteStorageCoreDeps,
  SpaceConversationDeps,
} from "../types.ts";
import { safeBasename } from "./space-activity-access.ts";
import { deriveMountId } from "./workstream-contracts.ts";

export const MOUNTED_FS_SNAPSHOT_ARTIFACT_ID = "space_mounted_fs_snapshot_v1";
export const EXTERNAL_FS_SYNC_EVENT_SOURCE = "external_fs_sync";

const EMPTY_SHA256 = sha256Hex(Buffer.alloc(0));
const SMALL_ALWAYS_HASH_BYTES = 64 * 1024;
const MAX_HASHED_FILE_BYTES = 4 * 1024 * 1024;
const MAX_SCANNED_FILES = 1024;
const MAX_SCANNED_DIRS = 256;
const MAX_SCAN_DURATION_MS = 250;
const MAX_EMITTED_EVENTS_PER_PASS = 64;

const EXCLUDED_DIR_NAMES = new Set([
  ".git",
  "node_modules",
  "dist",
  ".silan-data",
  ".venv",
  "__pycache__",
  ".next",
  ".turbo",
  "target",
  "coverage",
]);

const SENSITIVE_SECRET_EXTENSIONS = new Set([
  ".pem",
  ".key",
  ".p12",
  ".pfx",
  ".kdbx",
  ".jks",
  ".keystore",
  ".der",
  ".csr",
]);

const SENSITIVE_SECRET_BASENAMES = new Set([
  "id_rsa",
  "id_dsa",
  "id_ecdsa",
  "id_ed25519",
  "credentials.json",
  "service-account.json",
  "secrets.json",
  "secrets.yaml",
  "secrets.yml",
]);

const MountedFsEntrySchema = z
  .object({
    mountId: z.string().min(1).max(64),
    relPath: z.string().min(1).max(512),
    displayPath: z.string().min(1).max(512),
    sha256: z.string().min(1).max(128),
    size: z.number().int().nonnegative(),
    mtimeMs: z.number().nonnegative(),
    lastConfirmedEffectId: z.string().max(160).nullable(),
  })
  .strict();

export type MountedFsEntry = z.infer<typeof MountedFsEntrySchema>;

const MountedFsSnapshotStateSchema = z
  .object({
    version: z.literal(1),
    spaceId: SpaceIdSchema,
    compartmentId: z.string().min(1).max(160),
    updatedAtMs: NonNegativeEpochMsSchema,
    files: z.record(z.string().min(1).max(600), MountedFsEntrySchema),
  })
  .strict();

export type MountedFsSnapshotState = z.infer<typeof MountedFsSnapshotStateSchema>;

export type MountedFsSyncDeps = Pick<RouteStorageCoreDeps, "kernel" | "store"> &
  Pick<RouteMemoryWikiDeps, "memoryStore"> &
  Partial<Pick<RouteStorageCoreDeps, "dataDir" | "envelopeStore" | "nowMs">> &
  Partial<Pick<AuthSecurityDeps, "kekManager" | "getScannerForSpace">> &
  SensitiveWriteFirewallDeps &
  Partial<Pick<SpaceConversationDeps, "sharedSpaces">>;

interface ValidatedMountContext {
  readonly mountId: string;
  readonly mountName: string;
  readonly canonicalRoot: string;
  readonly guard: PathGuard;
}

interface ScannedDiskFile {
  readonly key: string;
  readonly mountId: string;
  readonly relPath: string;
  readonly displayPath: string;
  readonly canonicalPath: string;
  readonly sha256: string;
  readonly size: number;
  readonly mtimeMs: number;
}

interface PendingExternalChange {
  readonly changeKind: "created" | "modified" | "deleted";
  readonly mountId: string;
  readonly relPath: string;
  readonly displayPath: string;
  readonly previousSha256: string | null;
  readonly sha256: string | null;
  readonly sizeBytes: number | null;
}

function isSensitiveFilename(name: string): boolean {
  if (!name || name.startsWith(".")) return true;
  const lower = name.toLowerCase();
  if (SENSITIVE_SECRET_BASENAMES.has(lower)) return true;
  const ext = path.extname(lower);
  return ext.length > 0 && SENSITIVE_SECRET_EXTENSIONS.has(ext);
}

function isSyncEligible(deps: MountedFsSyncDeps, space: Space | null | undefined): space is Space {
  if (!space || space.mountedFolders.length === 0) return false;
  if (!deps.dataDir || !deps.envelopeStore || !deps.kekManager) return false;
  if (isReservedCompartmentId(space.compartmentId)) return false;
  if (isSpaceCompartmentShredded(deps, space)) return false;
  if (space.lifecycleState === "archived" || space.status === "dropped") return false;
  if (space.spaceKind === "shared" && deps.sharedSpaces?.getSharedSpace(space.id)?.status === "tombstoned") {
    return false;
  }
  try {
    deps.kernel.getActiveKekBuffer(space.compartmentId);
    assertArtifactsDirIntegrity(deps.dataDir, space.compartmentId);
    return true;
  } catch {
    return false;
  }
}

function loadSnapshotState(deps: MountedFsSyncDeps, space: Space): MountedFsSnapshotState | null {
  try {
    const raw = deps.envelopeStore!.loadCompartmentArtifact<unknown>(
      space.compartmentId,
      "sessions",
      MOUNTED_FS_SNAPSHOT_ARTIFACT_ID,
    );
    if (!raw) return null;
    const parsed = MountedFsSnapshotStateSchema.safeParse(raw);
    if (!parsed.success) return null;
    if (parsed.data.spaceId !== space.id || parsed.data.compartmentId !== space.compartmentId) {
      return null;
    }
    return parsed.data;
  } catch {
    return null;
  }
}

function saveSnapshotState(deps: MountedFsSyncDeps, space: Space, files: Record<string, MountedFsEntry>): void {
  const liveSpace = deps.store.getSpace(space.id);
  if (!liveSpace || liveSpace.compartmentId !== space.compartmentId || !isSyncEligible(deps, liveSpace)) return;
  try {
    const now = typeof deps.nowMs === "function" ? deps.nowMs() : Date.now();
    const state = MountedFsSnapshotStateSchema.parse({
      version: 1,
      spaceId: liveSpace.id,
      compartmentId: liveSpace.compartmentId,
      updatedAtMs: now,
      files,
    });
    deps.envelopeStore!.saveCompartmentArtifact(
      liveSpace.compartmentId,
      "sessions",
      MOUNTED_FS_SNAPSHOT_ARTIFACT_ID,
      state,
      now,
    );
  } catch {
    /* fail-closed on shred/lock/integrity errors */
  }
}

function buildMountContexts(deps: MountedFsSyncDeps, space: Space): ValidatedMountContext[] {
  const preimageDir = path.join(deps.kernel.dir, "preimages");
  const seenRoots = new Set<string>();
  const out: ValidatedMountContext[] = [];
  for (const rawMount of space.mountedFolders) {
    try {
      const guard = new PathGuard({
        mountedFolders: [rawMount],
        secretsDir: deps.kekManager!.secretsDir,
        preimageDir,
        kernelDir: deps.kernel.dir,
      });
      const canonicalRoot = guard.getCanonicalMounts()[0];
      if (!canonicalRoot || seenRoots.has(canonicalRoot)) continue;
      seenRoots.add(canonicalRoot);
      out.push({
        mountId: deriveMountId(canonicalRoot),
        mountName: safeBasename(canonicalRoot) ?? "root",
        canonicalRoot,
        guard,
      });
    } catch {
      /* skip unavailable or blocked mount */
    }
  }
  return out;
}

function scanMountedRegularFiles(params: {
  deps: MountedFsSyncDeps;
  auth?: DaemonAuthContext;
  space: Space;
  mounts: readonly ValidatedMountContext[];
  prevFiles: Readonly<Record<string, MountedFsEntry>> | null;
}): { scanned: Map<string, ScannedDiskFile>; truncated: boolean } {
  const { deps, auth, space, mounts, prevFiles } = params;
  const multiMount = mounts.length >= 2;
  const effectiveAuth: DaemonAuthContext = auth ?? { ok: true, principal: "system:fs_sync", isHuman: false, spaceId: space.id };
  const firewall =
    auth !== undefined
      ? resolveSensitiveWriteFirewall(deps, effectiveAuth, space)
      : (deps.getLeakFirewallForSpace?.(space.id) ?? deps.leakFirewall ?? getPatternOnlyLeakFirewall());
  const scanner = deps.getScannerForSpace?.(space.id) ?? null;

  const scanned = new Map<string, ScannedDiskFile>();
  let filesVisited = 0;
  let dirsVisited = 0;
  let truncated = false;
  const deadlineMs = Date.now() + MAX_SCAN_DURATION_MS;

  for (const mount of mounts) {
    const queue: Array<{ absDir: string; relDir: string }> = [{ absDir: mount.canonicalRoot, relDir: "" }];
    while (queue.length > 0) {
      if (Date.now() >= deadlineMs || dirsVisited >= MAX_SCANNED_DIRS || filesVisited >= MAX_SCANNED_FILES) {
        truncated = true;
        break;
      }
      const cur = queue.shift()!;
      dirsVisited += 1;

      let dir: fs.Dir | null = null;
      try {
        mount.guard.resolveAndValidate(cur.absDir, { allowMountRoot: true });
        if (fs.realpathSync(cur.absDir) !== cur.absDir) continue;
        dir = fs.opendirSync(cur.absDir);
        const childDirs: Array<{ absDir: string; relDir: string }> = [];
        const childFiles: Array<{ name: string; absFile: string; relFile: string }> = [];

        while (true) {
          if (Date.now() >= deadlineMs) {
            truncated = true;
            break;
          }
          const dirent = dir.readSync();
          if (dirent === null) break;
          if (dirent.isSymbolicLink()) continue;
          const name = dirent.name;
          if (!name || name.startsWith(".")) continue;
          const relChild = cur.relDir ? `${cur.relDir}/${name}` : name;
          const absChild = path.join(cur.absDir, name);

          if (dirent.isDirectory()) {
            if (EXCLUDED_DIR_NAMES.has(name) || EXCLUDED_DIR_NAMES.has(name.toLowerCase())) continue;
            childDirs.push({ absDir: absChild, relDir: relChild });
          } else if (dirent.isFile()) {
            if (isSensitiveFilename(name)) continue;
            childFiles.push({ name, absFile: absChild, relFile: relChild });
          }
        }

        childDirs.sort((a, b) => a.relDir.localeCompare(b.relDir));
        childFiles.sort((a, b) => a.relFile.localeCompare(b.relFile));
        for (const d of childDirs) queue.push(d);

        for (const f of childFiles) {
          if (filesVisited >= MAX_SCANNED_FILES || Date.now() >= deadlineMs) {
            truncated = true;
            break;
          }
          const displayPath = multiMount ? `${mount.mountName}/${f.relFile}` : f.relFile;
          if (!isSafeMountRelativePath(displayPath)) continue;
          const pathCheck = inspectSensitiveWritePayload({
            firewall,
            scanner,
            texts: [displayPath],
            sourceKind: "export",
            includeEntropyFindings: true,
          });
          if (!pathCheck.clean) continue;

          let resolved: ReturnType<PathGuard["resolveAndValidate"]>;
          try {
            resolved = mount.guard.resolveAndValidate(f.absFile);
          } catch {
            continue;
          }
          let st = resolved.existingStat;
          if (!st) {
            try {
              st = fs.lstatSync(resolved.canonicalTarget);
            } catch {
              continue;
            }
          }
          if (st.isSymbolicLink() || !st.isFile() || st.nlink > 1) continue;

          const key = `${mount.mountId}:${f.relFile}`;
          const prev = prevFiles ? prevFiles[key] : undefined;
          let fileSha256: string;

          if (st.size > MAX_HASHED_FILE_BYTES) {
            fileSha256 = `oversize:${st.size}:${Math.round(st.mtimeMs)}`;
          } else if (st.size > SMALL_ALWAYS_HASH_BYTES && prev && prev.size === st.size && prev.mtimeMs === st.mtimeMs) {
            fileSha256 = prev.sha256;
          } else {
            try {
              const readRes = mount.guard.readRegularFileChecked(resolved, MAX_HASHED_FILE_BYTES);
              if (!readRes.existed) continue;
              try {
                fileSha256 = sha256Hex(readRes.content);
              } finally {
                zeroBuffer(readRes.content);
              }
            } catch {
              continue;
            }
          }

          filesVisited += 1;
          scanned.set(key, {
            key,
            mountId: mount.mountId,
            relPath: f.relFile,
            displayPath,
            canonicalPath: resolved.canonicalTarget,
            sha256: fileSha256,
            size: st.size,
            mtimeMs: st.mtimeMs,
          });
        }
      } catch {
        /* skip unreadable directory */
      } finally {
        if (dir) {
          try {
            dir.closeSync();
          } catch {
            /* ignore */
          }
        }
      }
      if (truncated) break;
    }
    if (truncated) break;
  }

  return { scanned, truncated };
}

function collectLatestConfirmedFsEffects(deps: MountedFsSyncDeps): Map<string, KernelEffectListRow> {
  const map = new Map<string, KernelEffectListRow>();
  try {
    const rows = listRing0EffectRows(deps.kernel.dbPath, {
      states: ["Confirmed", "Reconciled"],
      limit: 512,
    });
    for (const row of rows) {
      if (row.sink_id !== "local_fs" || !row.target_path) continue;
      if (row.state === "Reconciled" && row.outcome_detail === "ConflictDraft") continue;
      if (!map.has(row.target_path)) {
        map.set(row.target_path, row);
      }
    }
  } catch {
    /* fail-closed if kernel DB unavailable */
  }
  return map;
}

function emitExternalDiskChangeEvents(
  deps: MountedFsSyncDeps,
  space: Space,
  changes: readonly PendingExternalChange[],
): number {
  if (changes.length === 0) return 0;
  const sorted = [...changes].sort((a, b) => a.displayPath.localeCompare(b.displayPath));
  const authorityEpoch = deps.kernel.getAuthorityEpoch();
  let emitted = 0;

  for (const ch of sorted.slice(0, MAX_EMITTED_EVENTS_PER_PASS)) {
    const entityHash = crypto
      .createHash("sha256")
      .update(`${space.id}\0${ch.mountId}\0${ch.relPath}`, "utf8")
      .digest("hex")
      .slice(0, 20);
    deps.store.emitEvent({
      type: "effect.reconciled",
      spaceId: space.id,
      entityId: `extfs_${entityHash}`,
      authorityEpoch,
      payload: {
        source: EXTERNAL_FS_SYNC_EVENT_SOURCE,
        externalDiskChange: true,
        changeKind: ch.changeKind,
        relPath: ch.displayPath,
        previousSha256: ch.previousSha256,
        sha256: ch.sha256,
        sizeBytes: ch.sizeBytes,
        actorKind: "unknown",
        actorId: null,
        actorCertainty: "unknown",
      },
    });
    emitted += 1;
  }
  return emitted;
}

/**
 * Seeds the space-isolated encrypted mounted-directory fingerprint baseline if none exists yet.
 * Quietly captures pre-existing mounted files without fabricating events, so any subsequent
 * external editor creation, modification, or deletion is accurately caught on diff.
 */
export function ensureMountedFsBaselineSnapshot(
  deps: MountedFsSyncDeps,
  space: Space | null | undefined,
  auth?: DaemonAuthContext,
): void {
  if (!isSyncEligible(deps, space)) return;
  if (loadSnapshotState(deps, space) !== null) return;
  const mounts = buildMountContexts(deps, space);
  if (mounts.length === 0) return;

  const { scanned } = scanMountedRegularFiles({ deps, auth, space, mounts, prevFiles: null });
  const latestEffects = collectLatestConfirmedFsEffects(deps);
  const nextFiles: Record<string, MountedFsEntry> = {};

  for (const [key, item] of scanned.entries()) {
    const latestEff = latestEffects.get(item.canonicalPath);
    nextFiles[key] = {
      mountId: item.mountId,
      relPath: item.relPath,
      displayPath: item.displayPath,
      sha256: item.sha256,
      size: item.size,
      mtimeMs: item.mtimeMs,
      lastConfirmedEffectId: latestEff?.effect_id ?? null,
    };
  }
  saveSnapshotState(deps, space, nextFiles);
}

/**
 * Reconciles mounted directory regular files against the Space's encrypted fingerprint snapshot,
 * deduplicating Silan's own Ring-0 `PlainFolderPort` / `files_patch_batch` / `undo` writes and
 * appending space-scoped `daemon_events` (`actor: unknown`) for genuine external disk edits.
 */
export function reconcileExternalMountedFileChanges(params: {
  readonly deps: MountedFsSyncDeps;
  readonly space: Space;
  readonly auth?: DaemonAuthContext;
}): { readonly initialized: boolean; readonly emittedCount: number } {
  const { deps, space, auth } = params;
  if (!isSyncEligible(deps, space)) return { initialized: false, emittedCount: 0 };

  const mounts = buildMountContexts(deps, space);
  if (mounts.length === 0) return { initialized: false, emittedCount: 0 };
  const mountById = new Map(mounts.map((m) => [m.mountId, m]));

  const prevSnapshot = loadSnapshotState(deps, space);
  const { scanned, truncated } = scanMountedRegularFiles({
    deps,
    auth,
    space,
    mounts,
    prevFiles: prevSnapshot?.files ?? null,
  });

  if (prevSnapshot === null) {
    const latestEffects = collectLatestConfirmedFsEffects(deps);
    const nextFiles: Record<string, MountedFsEntry> = {};
    const changes: PendingExternalChange[] = [];

    for (const [key, item] of scanned.entries()) {
      const latestEff = latestEffects.get(item.canonicalPath);
      if (
        latestEff &&
        latestEff.post_hash &&
        latestEff.post_hash !== EMPTY_SHA256 &&
        latestEff.post_hash !== item.sha256
      ) {
        const owner = resolveRing0EffectOwnerSpace(
          { dataDir: deps.dataDir!, kernel: deps.kernel, store: deps.store },
          latestEff.effect_id,
        );
        if (owner.exists && owner.owningSpaceId === space.id) {
          changes.push({
            changeKind: "modified",
            mountId: item.mountId,
            relPath: item.relPath,
            displayPath: item.displayPath,
            previousSha256: latestEff.post_hash,
            sha256: item.sha256,
            sizeBytes: item.size,
          });
        }
      }
      nextFiles[key] = {
        mountId: item.mountId,
        relPath: item.relPath,
        displayPath: item.displayPath,
        sha256: item.sha256,
        size: item.size,
        mtimeMs: item.mtimeMs,
        lastConfirmedEffectId: latestEff?.effect_id ?? null,
      };
    }

    const emittedCount = emitExternalDiskChangeEvents(deps, space, changes);
    saveSnapshotState(deps, space, nextFiles);
    return { initialized: true, emittedCount };
  }

  let hasAnyDiff = false;
  for (const [key, item] of scanned.entries()) {
    const prev = prevSnapshot.files[key];
    if (!prev || prev.sha256 !== item.sha256) {
      hasAnyDiff = true;
      break;
    }
  }
  if (!hasAnyDiff) {
    for (const key of Object.keys(prevSnapshot.files)) {
      if (!scanned.has(key)) {
        hasAnyDiff = true;
        break;
      }
    }
  }
  if (!hasAnyDiff) {
    return { initialized: true, emittedCount: 0 };
  }

  const latestEffects = collectLatestConfirmedFsEffects(deps);
  const nextFiles: Record<string, MountedFsEntry> = {};
  const changes: PendingExternalChange[] = [];

  for (const [key, item] of scanned.entries()) {
    const prev = prevSnapshot.files[key];
    const latestEff = latestEffects.get(item.canonicalPath);

    if (!prev) {
      const isInternalCreate = latestEff !== undefined && latestEff.post_hash === item.sha256;
      if (!isInternalCreate) {
        changes.push({
          changeKind: "created",
          mountId: item.mountId,
          relPath: item.relPath,
          displayPath: item.displayPath,
          previousSha256: null,
          sha256: item.sha256,
          sizeBytes: item.size,
        });
      }
    } else if (prev.sha256 !== item.sha256) {
      const isInternalModify =
        latestEff !== undefined &&
        latestEff.effect_id !== prev.lastConfirmedEffectId &&
        latestEff.post_hash === item.sha256;
      if (!isInternalModify) {
        changes.push({
          changeKind: "modified",
          mountId: item.mountId,
          relPath: item.relPath,
          displayPath: item.displayPath,
          previousSha256: prev.sha256,
          sha256: item.sha256,
          sizeBytes: item.size,
        });
      }
    }

    nextFiles[key] = {
      mountId: item.mountId,
      relPath: item.relPath,
      displayPath: item.displayPath,
      sha256: item.sha256,
      size: item.size,
      mtimeMs: item.mtimeMs,
      lastConfirmedEffectId: latestEff?.effect_id ?? prev?.lastConfirmedEffectId ?? null,
    };
  }

  for (const [key, prev] of Object.entries(prevSnapshot.files)) {
    if (scanned.has(key)) continue;
    const mount = mountById.get(prev.mountId);
    if (!mount) continue;
    const candidateAbs = path.join(mount.canonicalRoot, ...prev.relPath.split("/"));
    let stillExists = false;
    let canonicalTarget = candidateAbs;
    try {
      const resolved = mount.guard.resolveAndValidate(candidateAbs);
      canonicalTarget = resolved.canonicalTarget;
      stillExists = resolved.exists;
    } catch {
      stillExists = false;
    }
    if (stillExists || (truncated && fs.existsSync(candidateAbs))) {
      nextFiles[key] = prev;
      continue;
    }
    const latestEff = latestEffects.get(canonicalTarget);
    const isInternalUndoDelete =
      latestEff !== undefined &&
      latestEff.effect_id !== prev.lastConfirmedEffectId &&
      latestEff.post_hash === EMPTY_SHA256;
    if (!isInternalUndoDelete) {
      changes.push({
        changeKind: "deleted",
        mountId: prev.mountId,
        relPath: prev.relPath,
        displayPath: prev.displayPath,
        previousSha256: prev.sha256,
        sha256: null,
        sizeBytes: null,
      });
    }
  }

  const emittedCount = emitExternalDiskChangeEvents(deps, space, changes);
  saveSnapshotState(deps, space, nextFiles);
  return { initialized: true, emittedCount };
}

/** Reads the latest known SHA-256 by displayPath from the Space's encrypted mounted-FS snapshot. */
export function loadMountedFsHashByDisplayPath(
  deps: MountedFsSyncDeps,
  space: Space,
): ReadonlyMap<string, string> {
  const out = new Map<string, string>();
  if (!isSyncEligible(deps, space)) return out;
  const state = loadSnapshotState(deps, space);
  if (!state) return out;
  for (const entry of Object.values(state.files)) {
    out.set(entry.displayPath, entry.sha256);
  }
  return out;
}
