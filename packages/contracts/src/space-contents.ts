import { z } from "zod";
import { IdSchema, NonNegativeEpochMsSchema, SpaceIdSchema } from "./common.ts";
import { SpaceKindSchema, SpaceStatusSchema } from "./domain.ts";
import { LifecycleStateSchema } from "./v04-bots.ts";
import { CanvasKindSchema } from "./v055-canvas.ts";
import {
  DailyDateKeySchema,
  NoteOwnershipModeSchema,
  NotePageKindSchema,
  WikiPageStatusSchema,
} from "./v055-memory-wiki.ts";

// ============================================================================
// Read-Only Lightweight Space Contents Directory Contracts (Browser-Safe)
// ============================================================================

const CONTROL_CHAR_RX = /[\u0000-\u001f\u007f]/;
const WINDOWS_DRIVE_RX = /^[A-Za-z]:/;
const URL_SCHEME_RX = /^[A-Za-z][A-Za-z0-9+.-]*:/;
const ENCODED_TRAVERSAL_RX = /(?:%25(?:2e|2f|5c|00)|%2e|%2f|%5c|%00)/i;
const NON_CANONICAL_API_PATH_RX = /(?:\/\/|\\|%2e|%2f|%5c|%00|\/\.\.?(?:\/|$))/i;

/**
 * Validates a mount root display name: basename only, strictly rejecting host absolute paths,
 * path separators, dot traversal segments, Windows drive prefixes, and control characters.
 */
export function isSafeMountDisplayName(raw: string): boolean {
  if (raw.length === 0 || raw.length > 255) return false;
  if (CONTROL_CHAR_RX.test(raw)) return false;
  if (raw.includes("/") || raw.includes("\\")) return false;
  if (raw === "." || raw === "..") return false;
  if (WINDOWS_DRIVE_RX.test(raw)) return false;
  return true;
}

/**
 * Validates a safe relative path beneath a mounted folder root (strictly rejects leading `/` or `~`,
 * backslashes, `..` or `.` segments, empty segments, drive prefixes, URL schemes, encoded traversal, and control chars).
 */
export function isSafeMountRelativePath(raw: string): boolean {
  if (raw.length === 0 || raw.length > 1024) return false;
  if (CONTROL_CHAR_RX.test(raw)) return false;
  if (raw.includes("\\")) return false;
  if (raw.startsWith("/") || raw.startsWith("~")) return false;
  if (WINDOWS_DRIVE_RX.test(raw)) return false;
  if (URL_SCHEME_RX.test(raw)) return false;
  if (ENCODED_TRAVERSAL_RX.test(raw)) return false;
  const segments = raw.split("/");
  for (const seg of segments) {
    if (seg.length === 0 || seg === "." || seg === "..") return false;
  }
  return true;
}

/** Validates a canonical relative space API path (never a host path or external URL). */
export function isSafeSpaceApiPath(raw: string): boolean {
  if (raw.length === 0 || raw.length > 512) return false;
  if (CONTROL_CHAR_RX.test(raw)) return false;
  if (!raw.startsWith("/api/spaces/")) return false;
  if (raw.includes("://")) return false;
  if (NON_CANONICAL_API_PATH_RX.test(raw)) return false;
  return true;
}

export const SafeMountDisplayNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .refine(
    isSafeMountDisplayName,
    "Invalid mount display name: must be a safe basename without path separators, drive prefixes, or control characters",
  );

export const SafeMountRelativePathSchema = z
  .string()
  .trim()
  .min(1)
  .max(1024)
  .refine(
    isSafeMountRelativePath,
    "Invalid relative mount path: must be a safe relative path without leading '/', '..', '\\', or control characters",
  );

export const SafeSpaceApiPathSchema = z
  .string()
  .trim()
  .min(1)
  .max(512)
  .refine(isSafeSpaceApiPath, "Invalid space API path: must be a canonical relative '/api/spaces/...' path");

/**
 * Ephemeral snapshot-bound mount reference (`sref_<32-hex>`).
 * Valid strictly for the current mount list snapshot and daemon process — invalidated on reorder,
 * unmount, path swap, or restart; NEVER a persistent mount ID and NEVER valid for authorization.
 */
export const SpaceMountSnapshotRefSchema = z
  .string()
  .regex(/^sref_[a-f0-9]{32}$/, "Expected ephemeral snapshot mount ref 'sref_<32-hex>'");
export type SpaceMountSnapshotRef = z.infer<typeof SpaceMountSnapshotRefSchema>;

/**
 * Explicitly marks mount entries as ephemeral snapshot references only.
 * Current space storage persists mounted folders as an ordered path array without durable mount IDs,
 * so snapshot refs and indices MUST NEVER be treated as persistent IDs or used for authorization.
 */
export const SpaceMountIdStabilitySchema = z.literal("ephemeral_snapshot_only");
export type SpaceMountIdStability = z.infer<typeof SpaceMountIdStabilitySchema>;

export const SpaceMountRootEntrySchema = z
  .object({
    kind: z.literal("mounted_folder"),
    /** 0-based positional slot in the current space.mountedFolders configuration snapshot. */
    snapshotIndex: z.number().int().nonnegative(),
    /** Ephemeral snapshot-bound selector for this specific mount root (never persistent). */
    snapshotRef: SpaceMountSnapshotRefSchema,
    idStability: SpaceMountIdStabilitySchema,
    /** Snapshot refs and indices are never valid authorization tokens. */
    usableForAuthorization: z.literal(false),
    /** Basename only — never a host absolute path. */
    name: SafeMountDisplayNameSchema,
    /** 1-based ordinal when multiple available mounted roots share the same base name; null when unique. */
    duplicateNameOrdinal: z.number().int().min(1).nullable(),
    /** Per-root read-only bounded 1-level browse endpoint under /api/spaces/:id/contents/mounts/:snapshotRef. */
    browseEndpoint: SafeSpaceApiPathSchema,
  })
  .strict();
export type SpaceMountRootEntry = z.infer<typeof SpaceMountRootEntrySchema>;

export const SpaceContentsMountsMetaSchema = z
  .object({
    /** True iff at least one mounted root passed per-mount PathGuard validation and is browsable. */
    browseAvailable: z.boolean(),
    /** Count of configured mounts that failed per-mount validation (omitted without leaking host paths). */
    unavailableCount: z.number().int().nonnegative(),
    /** True iff unavailableCount > 0. */
    hasUnavailableMounts: z.boolean(),
    idStability: SpaceMountIdStabilitySchema,
    usableForAuthorization: z.literal(false),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.hasUnavailableMounts !== (val.unavailableCount > 0)) {
      ctx.addIssue({
        code: "custom",
        path: ["hasUnavailableMounts"],
        message: "hasUnavailableMounts must be true iff unavailableCount > 0",
      });
    }
  });
export type SpaceContentsMountsMeta = z.infer<typeof SpaceContentsMountsMetaSchema>;

export const SpaceMountBrowseEntrySchema = z
  .object({
    name: SafeMountDisplayNameSchema,
    relativePath: SafeMountRelativePathSchema,
    kind: z.enum(["file", "directory", "other"]),
    sizeBytes: z.number().int().nonnegative().nullable(),
  })
  .strict();
export type SpaceMountBrowseEntry = z.infer<typeof SpaceMountBrowseEntrySchema>;

export const SpaceMountBrowseResponseSchema = z
  .object({
    cursor: z.number().int().nonnegative(),
    authorityEpoch: z.number().int().nonnegative(),
    spaceId: SpaceIdSchema,
    mount: SpaceMountRootEntrySchema,
    subpath: SafeMountRelativePathSchema.nullable(),
    entries: z.array(SpaceMountBrowseEntrySchema),
    visitedCount: z.number().int().nonnegative(),
    skippedCount: z.number().int().nonnegative(),
    maxEntries: z.number().int().positive(),
    truncated: z.boolean(),
    truncatedReason: z.enum(["max_entries_reached", "max_duration_reached"]).nullable(),
  })
  .strict();
export type SpaceMountBrowseResponse = z.infer<typeof SpaceMountBrowseResponseSchema>;

export const SpaceNoteRefSummarySchema = z
  .object({
    kind: z.literal("note"),
    id: IdSchema,
    /** Owning space ID (may be "personal" when mounted into a personal space via personal_mountable). */
    ownerSpaceId: SpaceIdSchema,
    /** True iff this note is zero-copy mounted from outside the space rather than owned directly by it. */
    isMounted: z.boolean(),
    title: z.string().trim().min(1).max(300),
    revision: z.number().int().min(1),
    tags: z.array(z.string().trim().min(1).max(64)).max(32).default([]),
    ownershipMode: NoteOwnershipModeSchema,
    pageKind: NotePageKindSchema,
    dailyDate: DailyDateKeySchema.nullable(),
    canonicalSlug: z.string().trim().min(1).max(160).nullable(),
    wikiStatus: WikiPageStatusSchema,
    blockCount: z.number().int().nonnegative(),
    sectionCount: z.number().int().nonnegative(),
    createdAtMs: NonNegativeEpochMsSchema,
    updatedAtMs: NonNegativeEpochMsSchema,
    /** Space-scoped read endpoint for on-demand note body loading. */
    openEndpoint: SafeSpaceApiPathSchema,
  })
  .strict();
export type SpaceNoteRefSummary = z.infer<typeof SpaceNoteRefSummarySchema>;

export const SpaceCanvasRefSummarySchema = z
  .object({
    kind: z.literal("canvas"),
    id: IdSchema,
    spaceId: SpaceIdSchema,
    title: z.string().trim().min(1).max(300),
    canvasKind: CanvasKindSchema,
    revision: z.number().int().min(1),
    tags: z.array(z.string().trim().min(1).max(64)).max(32).default([]),
    nodeCount: z.number().int().nonnegative(),
    edgeCount: z.number().int().nonnegative(),
    createdAtMs: NonNegativeEpochMsSchema,
    updatedAtMs: NonNegativeEpochMsSchema,
    /** Space-scoped read endpoint for on-demand canvas node/edge loading. */
    openEndpoint: SafeSpaceApiPathSchema,
  })
  .strict();
export type SpaceCanvasRefSummary = z.infer<typeof SpaceCanvasRefSummarySchema>;

export const SpaceContentsSpaceSummarySchema = z
  .object({
    id: SpaceIdSchema,
    name: z.string().trim().min(1).max(160),
    status: SpaceStatusSchema,
    spaceKind: SpaceKindSchema,
    lifecycleState: LifecycleStateSchema,
    createdAtMs: NonNegativeEpochMsSchema,
    updatedAtMs: NonNegativeEpochMsSchema,
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.updatedAtMs < val.createdAtMs) {
      ctx.addIssue({
        code: "custom",
        path: ["updatedAtMs"],
        message: "updatedAtMs must be >= createdAtMs",
      });
    }
  });
export type SpaceContentsSpaceSummary = z.infer<typeof SpaceContentsSpaceSummarySchema>;

export const SpaceContentsCountsSchema = z
  .object({
    mounts: z.number().int().nonnegative(),
    notes: z.number().int().nonnegative(),
    canvases: z.number().int().nonnegative(),
    total: z.number().int().nonnegative(),
  })
  .strict();
export type SpaceContentsCounts = z.infer<typeof SpaceContentsCountsSchema>;

export const SpaceContentsResponseSchema = z
  .object({
    cursor: z.number().int().nonnegative(),
    authorityEpoch: z.number().int().nonnegative(),
    includeArchived: z.boolean(),
    space: SpaceContentsSpaceSummarySchema,
    mounts: z.array(SpaceMountRootEntrySchema),
    mountsMeta: SpaceContentsMountsMetaSchema,
    notes: z.array(SpaceNoteRefSummarySchema),
    canvases: z.array(SpaceCanvasRefSummarySchema),
    counts: SpaceContentsCountsSchema,
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.counts.mounts !== val.mounts.length) {
      ctx.addIssue({ code: "custom", path: ["counts", "mounts"], message: "counts.mounts must match mounts.length" });
    }
    if (val.counts.notes !== val.notes.length) {
      ctx.addIssue({ code: "custom", path: ["counts", "notes"], message: "counts.notes must match notes.length" });
    }
    if (val.counts.canvases !== val.canvases.length) {
      ctx.addIssue({
        code: "custom",
        path: ["counts", "canvases"],
        message: "counts.canvases must match canvases.length",
      });
    }
    const expectedTotal = val.mounts.length + val.notes.length + val.canvases.length;
    if (val.counts.total !== expectedTotal) {
      ctx.addIssue({ code: "custom", path: ["counts", "total"], message: "counts.total must equal sum of item counts" });
    }
    if (val.mountsMeta.browseAvailable !== (val.mounts.length > 0)) {
      ctx.addIssue({
        code: "custom",
        path: ["mountsMeta", "browseAvailable"],
        message: "mountsMeta.browseAvailable must be true iff mounts is non-empty",
      });
    }
    let prevSnapshotIndex = -1;
    const seenRefs = new Set<string>();
    val.mounts.forEach((mount, idx) => {
      if (mount.snapshotIndex <= prevSnapshotIndex) {
        ctx.addIssue({
          code: "custom",
          path: ["mounts", idx, "snapshotIndex"],
          message: "mounts[].snapshotIndex must be strictly increasing",
        });
      }
      prevSnapshotIndex = mount.snapshotIndex;
      if (seenRefs.has(mount.snapshotRef)) {
        ctx.addIssue({
          code: "custom",
          path: ["mounts", idx, "snapshotRef"],
          message: `Duplicate snapshotRef '${mount.snapshotRef}'`,
        });
      }
      seenRefs.add(mount.snapshotRef);
    });
  });
export type SpaceContentsResponse = z.infer<typeof SpaceContentsResponseSchema>;
