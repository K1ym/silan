import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  isSafeMountDisplayName,
  isSafeMountRelativePath,
  isSafeSpaceApiPath,
  PERSONAL_KNOWLEDGE_SPACE_ID,
  SpaceContentsResponseSchema,
  SpaceMountBrowseResponseSchema,
  SpaceMountSnapshotRefSchema,
  type Space,
  type SpaceCanvasRefSummary,
  type SpaceContentsMountsMeta,
  type SpaceContentsResponse,
  type SpaceMountBrowseResponse,
  type SpaceMountRootEntry,
  type SpaceNoteRefSummary,
} from "../../../../packages/contracts/src/index.ts";
import { PathGuard, scanDirBoundedChecked } from "../../../../packages/ports/src/fs/index.ts";
import { isReservedCompartmentId } from "../routes/helpers.ts";
import { isCompartmentShreddedAnywhere } from "../runtime/basis.ts";
import { collectLiveMemoryExclusions } from "../runtime/bot-turn.ts";
import { getSharedSpaceStrictCompartment } from "../security/shared-space-policy.ts";
import type {
  AuthSecurityDeps,
  RouteMemoryWikiDeps,
  RouteNotesDeps,
  RouteStorageCoreDeps,
  SpaceConversationDeps,
} from "../types.ts";

const MOUNT_BROWSE_MAX_DURATION_MS = 250;

/**
 * Process-ephemeral RAM-only random salt per daemon store instance (never persisted to disk,
 * never a Vault/KEK secret, never a long-term ref->path map, automatically GC'd when the daemon closes).
 * Prevents both cross-restart reuse and offline host-path dictionary guessing while staying completely stateless.
 */
const ephemeralMountSaltByStore = new WeakMap<object, Buffer>();

function getEphemeralMountSalt(store: object): Buffer {
  let salt = ephemeralMountSaltByStore.get(store);
  if (!salt) {
    salt = crypto.randomBytes(32);
    ephemeralMountSaltByStore.set(store, salt);
  }
  return salt;
}

export type SpaceContentsDeps = Pick<RouteStorageCoreDeps, "kernel" | "store" | "nowMs"> &
  Pick<AuthSecurityDeps, "kekManager"> &
  Pick<SpaceConversationDeps, "sharedSpaces"> &
  Pick<RouteMemoryWikiDeps, "memoryStore"> &
  Pick<RouteNotesDeps, "noteStore">;

interface InspectedMountRoot {
  readonly entry: SpaceMountRootEntry;
  readonly canonicalMount: string;
  readonly dev: number;
  readonly ino: number;
  readonly guard: PathGuard;
}

function extractSafeMountDisplayName(canonicalMount: string): string {
  const base = path.basename(canonicalMount).trim();
  if (isSafeMountDisplayName(base)) return base;
  const cleaned = base
    .replace(/[\u0000-\u001f\u007f/\\]+/g, "_")
    .replace(/^[A-Za-z]:/, "")
    .trim()
    .slice(0, 255);
  return isSafeMountDisplayName(cleaned) ? cleaned : "root";
}

function computeSnapshotMountRef(params: {
  salt: Buffer;
  space: Space;
  mountListDigest: string;
  rawIndex: number;
  canonicalMount: string;
  dev: number;
  ino: number;
}): string {
  const digest = crypto
    .createHash("sha256")
    .update(params.salt)
    .update("\0")
    .update(params.space.id)
    .update("\0")
    .update(params.space.compartmentId)
    .update("\0")
    .update(String(params.space.updatedAtMs))
    .update("\0")
    .update(params.mountListDigest)
    .update("\0")
    .update(String(params.rawIndex))
    .update("\0")
    .update(params.canonicalMount)
    .update("\0")
    .update(`${params.dev}:${params.ino}`)
    .digest("hex")
    .slice(0, 32);
  return `sref_${digest}`;
}

function timingSafeRefEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.byteLength !== bufB.byteLength) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Validates each configured mount root independently via `PathGuard` (matching `workspace-snapshot.ts`):
 * - Single-mount fault isolation: an offline/missing/blocked mount is omitted without hiding healthy mounts.
 * - Zero `preimages/` directory creation, zero directory-tree scanning, zero host-path leakage.
 * - Ephemeral snapshot refs bind `(processSalt, spaceId, compartmentId, updatedAtMs, mountListOrder, rawIndex, canonicalMount, dev:ino)`
 *   so reorder, unmount, replacement, in-place directory swap, or daemon restart invalidates stale links.
 */
function inspectSpaceMountRoots(
  deps: SpaceContentsDeps,
  space: Space,
): { items: InspectedMountRoot[]; mountsMeta: SpaceContentsMountsMeta } {
  const baseMeta = {
    idStability: "ephemeral_snapshot_only" as const,
    usableForAuthorization: false as const,
  };
  if (space.mountedFolders.length === 0) {
    return {
      items: [],
      mountsMeta: {
        ...baseMeta,
        browseAvailable: false,
        unavailableCount: 0,
        hasUnavailableMounts: false,
      },
    };
  }

  const encodedSpaceId = encodeURIComponent(space.id);
  const preimageDir = path.join(deps.kernel.dir, "preimages");
  const salt = getEphemeralMountSalt(deps.store);
  const mountListDigest = crypto.createHash("sha256").update(space.mountedFolders.join("\0"), "utf8").digest("hex");

  const seenCanonical = new Set<string>();
  const rawValid: Array<{
    rawIndex: number;
    canonicalMount: string;
    name: string;
    snapshotRef: string;
    browseEndpoint: string;
    dev: number;
    ino: number;
    guard: PathGuard;
  }> = [];
  let unavailableCount = 0;

  for (let rawIndex = 0; rawIndex < space.mountedFolders.length; rawIndex++) {
    const rawMountPath = space.mountedFolders[rawIndex]!;
    try {
      const guard = new PathGuard({
        mountedFolders: [rawMountPath],
        secretsDir: deps.kekManager.secretsDir,
        preimageDir,
        kernelDir: deps.kernel.dir,
      });
      const canonicalMount = guard.getCanonicalMounts()[0];
      if (!canonicalMount) {
        unavailableCount += 1;
        continue;
      }
      if (seenCanonical.has(canonicalMount)) continue;
      seenCanonical.add(canonicalMount);

      const st = fs.lstatSync(canonicalMount);
      if (st.isSymbolicLink() || !st.isDirectory()) {
        unavailableCount += 1;
        continue;
      }

      const snapshotRef = computeSnapshotMountRef({
        salt,
        space,
        mountListDigest,
        rawIndex,
        canonicalMount,
        dev: st.dev,
        ino: st.ino,
      });
      const browseEndpoint = `/api/spaces/${encodedSpaceId}/contents/mounts/${snapshotRef}`;
      if (!isSafeSpaceApiPath(browseEndpoint)) {
        unavailableCount += 1;
        continue;
      }
      rawValid.push({
        rawIndex,
        canonicalMount,
        name: extractSafeMountDisplayName(canonicalMount),
        snapshotRef,
        browseEndpoint,
        dev: st.dev,
        ino: st.ino,
        guard,
      });
    } catch {
      unavailableCount += 1;
    }
  }

  const nameTotals = new Map<string, number>();
  for (const item of rawValid) {
    nameTotals.set(item.name, (nameTotals.get(item.name) ?? 0) + 1);
  }
  const seenNameCounts = new Map<string, number>();
  const items: InspectedMountRoot[] = rawValid.map((item) => {
    const total = nameTotals.get(item.name) ?? 1;
    const nextOrdinal = (seenNameCounts.get(item.name) ?? 0) + 1;
    seenNameCounts.set(item.name, nextOrdinal);
    return {
      canonicalMount: item.canonicalMount,
      dev: item.dev,
      ino: item.ino,
      guard: item.guard,
      entry: {
        kind: "mounted_folder",
        snapshotIndex: item.rawIndex,
        snapshotRef: item.snapshotRef,
        idStability: "ephemeral_snapshot_only",
        usableForAuthorization: false,
        name: item.name,
        duplicateNameOrdinal: total > 1 ? nextOrdinal : null,
        browseEndpoint: item.browseEndpoint,
      },
    };
  });

  return {
    items,
    mountsMeta: {
      ...baseMeta,
      browseAvailable: items.length > 0,
      unavailableCount,
      hasUnavailableMounts: unavailableCount > 0,
    },
  };
}

export type BrowseSpaceMountResult =
  | { readonly ok: true; readonly data: SpaceMountBrowseResponse }
  | { readonly ok: false; readonly status: 400 | 403 | 404 | 409; readonly error: string; readonly code?: string };

/**
 * On-demand read-only bounded 1-level directory listing for a single snapshot mount root (and optional
 * safe relative `subpath`). Reuses `PathGuard` + `scanDirBoundedChecked`, never creates `preimages/`,
 * never reads file contents, never returns host paths, and rejects stale/reordered/unmounted refs.
 */
export function browseSpaceMountRoot(
  deps: SpaceContentsDeps,
  space: Space,
  opts: {
    mountRef: string;
    subpath?: string;
    maxEntries: number;
  },
): BrowseSpaceMountResult {
  if (!SpaceMountSnapshotRefSchema.safeParse(opts.mountRef).success) {
    return { ok: false, status: 400, error: "InvalidMountRef: expected ephemeral snapshot mount ref" };
  }

  const trimmedSubpath = opts.subpath?.trim() ?? "";
  const subpath = trimmedSubpath.length > 0 ? trimmedSubpath : null;
  if (subpath !== null && !isSafeMountRelativePath(subpath)) {
    return {
      ok: false,
      status: 400,
      error: "InvalidSubpath: subpath must be a safe relative path within the mounted folder",
    };
  }

  const { items } = inspectSpaceMountRoots(deps, space);
  const matched = items.find((item) => timingSafeRefEquals(item.entry.snapshotRef, opts.mountRef));
  if (!matched) {
    return {
      ok: false,
      status: 409,
      code: "stale_mount_ref",
      error: "StaleMountSnapshotRef: mount snapshot changed or target mount is unavailable; refresh GET /api/spaces/:id/contents",
    };
  }

  const targetDir = subpath
    ? path.join(matched.canonicalMount, ...subpath.split("/"))
    : matched.canonicalMount;

  if (subpath !== null) {
    let resolvedSubdir: ReturnType<PathGuard["resolveAndValidate"]>;
    try {
      resolvedSubdir = matched.guard.resolveAndValidate(targetDir, { allowMountRoot: false });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg.includes("Denied")) {
        return { ok: false, status: 403, error: "MountPathDenied" };
      }
      return { ok: false, status: 400, error: "InvalidSubpath" };
    }
    if (!resolvedSubdir.exists) {
      return { ok: false, status: 404, error: "DirectoryNotFound" };
    }
    if (!resolvedSubdir.existingStat?.isDirectory()) {
      return { ok: false, status: 400, error: "NotADirectory" };
    }
  }

  try {
    // Narrow TOCTOU check: confirm canonical mount identity still matches the matched snapshot root.
    const liveRootStat = fs.lstatSync(matched.canonicalMount);
    if (
      liveRootStat.isSymbolicLink() ||
      !liveRootStat.isDirectory() ||
      liveRootStat.dev !== matched.dev ||
      liveRootStat.ino !== matched.ino
    ) {
      return {
        ok: false,
        status: 409,
        code: "stale_mount_ref",
        error: "StaleMountSnapshotRef: mounted root identity changed; refresh GET /api/spaces/:id/contents",
      };
    }

    const scanned = scanDirBoundedChecked(matched.guard, targetDir, {
      maxEntries: opts.maxEntries,
      startedAtMs: deps.nowMs(),
      maxDurationMs: MOUNT_BROWSE_MAX_DURATION_MS,
      nowMs: deps.nowMs,
    });

    const entries = scanned.entries.flatMap((entry) => {
      if (!isSafeMountDisplayName(entry.name)) return [];
      const relativePath = subpath ? `${subpath}/${entry.name}` : entry.name;
      if (!isSafeMountRelativePath(relativePath)) return [];
      return [
        {
          name: entry.name,
          relativePath,
          kind: entry.kind,
          sizeBytes: entry.sizeBytes,
        },
      ];
    });

    return {
      ok: true,
      data: SpaceMountBrowseResponseSchema.parse({
        cursor: deps.store.getLatestCursor(),
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        spaceId: space.id,
        mount: matched.entry,
        subpath,
        entries,
        visitedCount: scanned.visitedCount,
        skippedCount: scanned.skippedCount,
        maxEntries: opts.maxEntries,
        truncated: scanned.truncated,
        truncatedReason: scanned.truncatedReason,
      }),
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "";
    if (msg.includes("Denied")) {
      return { ok: false, status: 403, error: "MountPathDenied" };
    }
    return { ok: false, status: 409, error: "MountUnavailable" };
  }
}

/**
 * Builds a read-only, storage-metadata-only directory of a space's openable contents:
 * mounted folder roots (lazy — no child scan, per-mount fault isolation, ephemeral snapshot refs),
 * note metadata refs (no block bodies/sections), and canvas metadata refs (no nodes/edges).
 * Deduplicates compartment shred & ownerSpace lookups strictly within a single request (zero cross-request cache).
 */
export function buildSpaceContents(
  deps: SpaceContentsDeps,
  space: Space,
  opts: { includeArchived: boolean },
): SpaceContentsResponse {
  const strictCompartmentId = getSharedSpaceStrictCompartment(deps, space.id);
  const excludedCompartmentIds = collectLiveMemoryExclusions(deps).excludedCompartmentIds;
  const encodedSpaceId = encodeURIComponent(space.id);

  // Strictly single-request deduplication maps (fresh per call; NEVER cached across requests).
  const shreddedByCompartment = new Map<string, boolean>();
  const isCompartmentShreddedOnce = (compartmentId: string): boolean => {
    const hit = shreddedByCompartment.get(compartmentId);
    if (hit !== undefined) return hit;
    const shredded = isCompartmentShreddedAnywhere(deps, compartmentId);
    shreddedByCompartment.set(compartmentId, shredded);
    return shredded;
  };

  const ownerSpaceEligibleById = new Map<string, boolean>();
  const isMountedOwnerSpaceEligibleOnce = (ownerSpaceId: string): boolean => {
    const hit = ownerSpaceEligibleById.get(ownerSpaceId);
    if (hit !== undefined) return hit;
    const ownerSpace = deps.store.getSpace(ownerSpaceId);
    const eligible =
      ownerSpace !== null &&
      ownerSpace !== undefined &&
      ownerSpace.spaceKind !== "shared" &&
      ownerSpace.lifecycleState !== "archived" &&
      ownerSpace.status !== "dropped" &&
      !isReservedCompartmentId(ownerSpace.compartmentId) &&
      !isCompartmentShreddedOnce(ownerSpace.compartmentId);
    ownerSpaceEligibleById.set(ownerSpaceId, eligible);
    return eligible;
  };

  const { items: inspectedMounts, mountsMeta } = inspectSpaceMountRoots(deps, space);
  const mounts = inspectedMounts.map((item) => item.entry);

  const rawNotes = deps.noteStore.listNoteSummaries({
    spaceId: space.id,
    ...(strictCompartmentId !== null ? { compartmentId: strictCompartmentId } : {}),
    includeMounted: strictCompartmentId === null,
    excludeArchivedWikiStatus: !opts.includeArchived,
    excludedCompartmentIds,
  });

  const notes: SpaceNoteRefSummary[] = [];
  for (const note of rawNotes) {
    if (isReservedCompartmentId(note.compartmentId)) continue;
    if (isCompartmentShreddedOnce(note.compartmentId)) continue;
    if (strictCompartmentId !== null) {
      if (note.spaceId !== space.id || note.compartmentId !== strictCompartmentId) continue;
    } else if (note.spaceId !== space.id && note.spaceId !== PERSONAL_KNOWLEDGE_SPACE_ID) {
      if (!isMountedOwnerSpaceEligibleOnce(note.spaceId)) continue;
    }
    const openEndpoint = `/api/spaces/${encodedSpaceId}/notes/${encodeURIComponent(note.id)}`;
    if (!isSafeSpaceApiPath(openEndpoint)) continue;
    notes.push({
      kind: "note",
      id: note.id,
      ownerSpaceId: note.spaceId,
      isMounted: note.spaceId !== space.id,
      title: note.title,
      revision: note.revision,
      tags: note.tags,
      ownershipMode: note.ownershipMode,
      pageKind: note.pageKind,
      dailyDate: note.dailyDate,
      canonicalSlug: note.canonicalSlug,
      wikiStatus: note.wikiStatus,
      blockCount: note.blockCount,
      sectionCount: note.sectionCount,
      createdAtMs: note.createdAtMs,
      updatedAtMs: note.updatedAtMs,
      openEndpoint,
    });
  }

  const rawCanvases = deps.noteStore.listCanvases({
    spaceId: space.id,
    compartmentId: strictCompartmentId ?? space.compartmentId,
    excludedCompartmentIds,
  });

  const canvases: SpaceCanvasRefSummary[] = [];
  for (const canvas of rawCanvases) {
    if (isReservedCompartmentId(canvas.compartmentId)) continue;
    if (isCompartmentShreddedOnce(canvas.compartmentId)) continue;
    const openEndpoint = `/api/spaces/${encodedSpaceId}/canvases/${encodeURIComponent(canvas.id)}`;
    if (!isSafeSpaceApiPath(openEndpoint)) continue;
    canvases.push({
      kind: "canvas",
      id: canvas.id,
      spaceId: canvas.spaceId,
      title: canvas.title,
      canvasKind: canvas.kind,
      revision: canvas.revision,
      tags: canvas.tags,
      nodeCount: canvas.nodeCount,
      edgeCount: canvas.edgeCount,
      createdAtMs: canvas.createdAtMs,
      updatedAtMs: canvas.updatedAtMs,
      openEndpoint,
    });
  }

  return SpaceContentsResponseSchema.parse({
    cursor: deps.store.getLatestCursor(),
    authorityEpoch: deps.kernel.getAuthorityEpoch(),
    includeArchived: opts.includeArchived,
    space: {
      id: space.id,
      name: space.name,
      status: space.status,
      spaceKind: space.spaceKind,
      lifecycleState: space.lifecycleState,
      createdAtMs: space.createdAtMs,
      updatedAtMs: space.updatedAtMs,
    },
    mounts,
    mountsMeta,
    notes,
    canvases,
    counts: {
      mounts: mounts.length,
      notes: notes.length,
      canvases: canvases.length,
      total: mounts.length + notes.length + canvases.length,
    },
  });
}
