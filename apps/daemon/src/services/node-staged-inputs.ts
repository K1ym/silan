import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { Space } from "../../../../packages/contracts/src/index.ts";
import {
  canonicalizeBestEffort,
  extractBinaryScannableText,
  isPathWithin,
  PathGuard,
  STAGED_SPACE_INPUTS_PAYLOAD_KEY,
  type CompartmentEnvelopeStore,
  type StagedArtifactTaskKind,
  type StagedSpaceInputFile,
  type StagedSpaceInputsEnvelope,
} from "../../../../packages/ports/src/index.ts";
import { secureDeleteFile, type OutboundLeakFirewall } from "../../../../packages/secrets/src/index.ts";
import { isUnrestrictedHuman } from "../routes/helpers.ts";
import type { DaemonAuthContext } from "../types.ts";

export const SPACE_INPUT_PAYLOAD_KEY = "spaceInput" as const;
export const STAGED_BINDING_ARTIFACT_SUFFIX = ".input-binding" as const;
export const SPACE_LOCAL_ONLY_POLICY_ARTIFACT_ID = "space_local_only_policy" as const;
export const MAX_STAGED_FILE_BYTES = 4 * 1024 * 1024;
export const MAX_STAGED_TOTAL_BYTES = 4 * 1024 * 1024;

const CONTROL_CHAR_RX = /[\u0000-\u001f\u007f]/;
export const SHA256_HEX_RX = /^[0-9a-f]{64}$/;
const SENSITIVE_SEGMENTS = new Set([
  ".ssh",
  ".gnupg",
  ".aws",
  ".kube",
  ".claude",
  ".codex",
  ".git",
  "secrets",
  ".secrets",
]);

export const Sha256PinSchema = z
  .string()
  .trim()
  .regex(/^[0-9a-f]{64}$/i, "must be a 64-character hex sha256 digest")
  .transform((s) => s.toLowerCase());

export const WriteBackCreateDerivedSchema = z
  .object({
    mode: z.literal("create_derived_artifact"),
    targetRelativePath: z.string().trim().min(1).max(4096),
    expectedTargetSha256: Sha256PinSchema.optional(),
  })
  .strict();

export const WriteBackRequestSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("replace_source") }).strict(),
  WriteBackCreateDerivedSchema,
]);

export const SpaceInputSingleSchema = z
  .object({
    mode: z.literal("staged_version"),
    path: z.string().trim().min(1).max(4096),
    expectedSha256: Sha256PinSchema,
    mountIndex: z.number().int().nonnegative().max(31).optional(),
    sourceNodeId: z.string().trim().min(1).max(128).optional(),
    storageTimeoutMs: z.number().int().min(500).max(30_000).optional(),
    writeBack: WriteBackRequestSchema.optional(),
  })
  .strict();

export const SpaceInputDiffSchema = z
  .object({
    mode: z.literal("staged_version"),
    leftPath: z.string().trim().min(1).max(4096),
    expectedLeftSha256: Sha256PinSchema,
    leftMountIndex: z.number().int().nonnegative().max(31).optional(),
    leftSourceNodeId: z.string().trim().min(1).max(128).optional(),
    rightPath: z.string().trim().min(1).max(4096),
    expectedRightSha256: Sha256PinSchema,
    rightMountIndex: z.number().int().nonnegative().max(31).optional(),
    rightSourceNodeId: z.string().trim().min(1).max(128).optional(),
    mountIndex: z.number().int().nonnegative().max(31).optional(),
    sourceNodeId: z.string().trim().min(1).max(128).optional(),
    storageTimeoutMs: z.number().int().min(500).max(30_000).optional(),
    writeBack: WriteBackCreateDerivedSchema.optional(),
  })
  .strict();

export const SpaceLocalOnlyPolicySchema = z
  .object({
    version: z.literal(1),
    spaceId: z.string().min(1).max(128),
    localOnlyPaths: z.array(z.string().min(1).max(1024)).max(128),
    updatedAtMs: z.number().int().nonnegative(),
    updatedByPrincipal: z.string().min(1).max(160).optional(),
  })
  .strict();

export const UpdateSpaceLocalOnlyPolicyBodySchema = z
  .object({
    localOnlyPaths: z.array(z.string().trim().min(1).max(1024)).max(128),
  })
  .strict();

export type SpaceLocalOnlyPolicy = z.infer<typeof SpaceLocalOnlyPolicySchema>;

const StagedLeaseSourceSpecSchema = z
  .object({
    slot: z.enum(["path", "leftPath", "rightPath"]),
    relativePath: z.string().min(1).max(4096),
    canonicalPath: z.string().min(1).max(4096),
    mountCanonical: z.string().min(1).max(4096),
    mountRef: z.string().min(1).max(160),
    storageNodeId: z.string().min(1).max(128).optional(),
    bytes: z.number().int().nonnegative().max(MAX_STAGED_FILE_BYTES),
    sha256: z.string().regex(SHA256_HEX_RX),
  })
  .strict();

const StagedLeaseSourceOriginSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("space_mount") }).strict(),
  z.object({ kind: z.literal("storage_node"), storageNodeId: z.string().min(1).max(128) }).strict(),
]);

const StagedLeaseWriteBackSpecSchema = z
  .object({
    mode: z.enum(["replace_source", "create_derived_artifact"]),
    targetRelativePath: z.string().min(1).max(4096),
    targetCanonicalPath: z.string().min(1).max(4096).optional(),
    mountCanonical: z.string().min(1).max(4096).optional(),
    mountRef: z.string().min(1).max(160),
    expectedTargetExisted: z.boolean(),
    expectedTargetSha256: z.string().regex(SHA256_HEX_RX).nullable(),
    expectedTargetBytes: z.number().int().nonnegative().max(MAX_STAGED_FILE_BYTES).nullable(),
  })
  .strict();

const StagedLeaseInputBindingSchema = z
  .object({
    version: z.literal(1),
    leaseId: z.string().min(1).max(128),
    nodeId: z.string().min(1).max(128),
    spaceId: z.string().min(1).max(128),
    compartmentId: z.string().min(1).max(128),
    fencingToken: z.number().int().min(1),
    authorityEpoch: z.number().int().min(1),
    taskKind: z.enum([
      "inspect_file_artifact",
      "inspect_binary_artifact",
      "aggregate_csv_table",
      "diff_files",
      "transform_text_artifact",
    ]),
    inputMode: z.literal("staged_space_version"),
    sourceOrigin: StagedLeaseSourceOriginSchema.optional(),
    sources: z.array(StagedLeaseSourceSpecSchema).min(1).max(2),
    writeBack: StagedLeaseWriteBackSpecSchema.optional(),
    stagedAtMs: z.number().int().nonnegative(),
  })
  .strict();

export type WriteBackRequest = z.infer<typeof WriteBackRequestSchema>;
export type StagedLeaseSourceSpec = z.infer<typeof StagedLeaseSourceSpecSchema>;
export type StagedLeaseSourceOrigin = z.infer<typeof StagedLeaseSourceOriginSchema>;
export type StagedLeaseWriteBackSpec = z.infer<typeof StagedLeaseWriteBackSpecSchema>;
export type StagedLeaseInputBinding = z.infer<typeof StagedLeaseInputBindingSchema>;

export interface PublicStagedSourceRef {
  slot: "path" | "leftPath" | "rightPath";
  relativePath: string;
  mountRef: string;
  bytes: number;
  sha256: string;
}

export interface PublicStagedWriteBackRef {
  mode: "replace_source" | "create_derived_artifact";
  targetRelativePath: string;
  mountRef: string;
  expectedTargetExisted: boolean;
  expectedTargetSha256: string | null;
}

export type SourceDriftReason =
  | "source_unmounted"
  | "storage_root_offline"
  | "storage_node_revoked"
  | "source_deleted"
  | "source_modified"
  | "source_inaccessible";

export interface ObservedSourceStatus {
  slot: "path" | "leftPath" | "rightPath";
  relativePath: string;
  mountRef: string;
  expectedBytes: number;
  expectedSha256: string;
  status: "current" | SourceDriftReason;
  currentBytes?: number;
  currentSha256?: string;
}

export interface PreparedStagedSpaceInput {
  taskKind: StagedArtifactTaskKind;
  sourceOrigin: StagedLeaseSourceOrigin;
  sources: StagedLeaseSourceSpec[];
  wireFiles: StagedSpaceInputFile[];
  sanitizedUserPayload: Record<string, unknown>;
  publicSources: PublicStagedSourceRef[];
  writeBack?: StagedLeaseWriteBackSpec;
  publicWriteBack?: PublicStagedWriteBackRef;
}

export type PrepareStagedInputResult =
  | { ok: true; staged: PreparedStagedSpaceInput | null }
  | { ok: false; status: 400 | 403 | 404 | 409 | 422 | 503; code: string; error: string; findings?: unknown[] };

export const sha256Hex = (data: string | Uint8Array): string => crypto.createHash("sha256").update(data).digest("hex");

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

export function failStage(
  status: 400 | 403 | 404 | 409 | 422 | 503,
  code: string,
  error: string,
  findings?: unknown[],
): PrepareStagedInputResult {
  return { ok: false, status, code, error, ...(findings ? { findings } : {}) };
}

export function hasRemoteStorageSourceInput(payload: Record<string, unknown>): boolean {
  const raw = payload[SPACE_INPUT_PAYLOAD_KEY];
  return (
    isPlainObject(raw) &&
    (raw.sourceNodeId !== undefined || raw.leftSourceNodeId !== undefined || raw.rightSourceNodeId !== undefined)
  );
}

export function normalizeLocalOnlyPaths(
  rawPaths: readonly string[],
): { ok: true; paths: string[] } | { ok: false; status: 400 | 403; code: string; error: string } {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of rawPaths) {
    const trimmed = raw.trim();
    if (!trimmed || CONTROL_CHAR_RX.test(trimmed)) {
      return { ok: false, status: 400, code: "InvalidLocalOnlyPath", error: "InvalidLocalOnlyPath: path rule must be non-empty without control characters" };
    }
    if (path.isAbsolute(trimmed) || trimmed.startsWith("/") || trimmed.startsWith("\\") || /^[A-Za-z]:/.test(trimmed)) {
      return { ok: false, status: 400, code: "InvalidLocalOnlyPath", error: `InvalidLocalOnlyPath: '${trimmed}' must be a relative path or directory prefix` };
    }
    const isDirPrefix = trimmed.endsWith("/") || trimmed.endsWith("\\");
    const cleaned = trimmed.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+/g, "/").replace(/\/+$/, "");
    const segs = cleaned.split("/").filter(Boolean);
    if (segs.length === 0) {
      return { ok: false, status: 400, code: "InvalidLocalOnlyPath", error: "InvalidLocalOnlyPath: path rule cannot be empty" };
    }
    for (const seg of segs) {
      if (seg === "." || seg === "..") {
        return { ok: false, status: 403, code: "PathTraversalDenied", error: "PathTraversalDenied: '..' segments are forbidden in localOnlyPaths" };
      }
    }
    const normalized = isDirPrefix ? `${segs.join("/")}/` : segs.join("/");
    if (!seen.has(normalized)) {
      seen.add(normalized);
      out.push(normalized);
    }
  }
  return { ok: true, paths: out };
}

export function loadSpaceLocalOnlyPolicy(
  envelopeStore: CompartmentEnvelopeStore,
  space: Pick<Space, "id" | "compartmentId">,
): SpaceLocalOnlyPolicy {
  const filePath = path.join(envelopeStore.artifactsRoot, space.compartmentId, "nodes", `${SPACE_LOCAL_ONLY_POLICY_ARTIFACT_ID}.enc.json`);
  if (!fs.existsSync(filePath)) {
    return { version: 1, spaceId: space.id, localOnlyPaths: [], updatedAtMs: 0 };
  }
  const raw = envelopeStore.loadCompartmentArtifact<unknown>(space.compartmentId, "nodes", SPACE_LOCAL_ONLY_POLICY_ARTIFACT_ID);
  const parsed = SpaceLocalOnlyPolicySchema.safeParse(raw);
  if (!parsed.success || parsed.data.spaceId !== space.id) {
    return { version: 1, spaceId: space.id, localOnlyPaths: [], updatedAtMs: 0 };
  }
  return parsed.data;
}

export function saveSpaceLocalOnlyPolicy(
  envelopeStore: CompartmentEnvelopeStore,
  space: Pick<Space, "id" | "compartmentId">,
  localOnlyPaths: readonly string[],
  nowMs: number,
  updatedByPrincipal?: string,
): SpaceLocalOnlyPolicy {
  const policy = SpaceLocalOnlyPolicySchema.parse({
    version: 1,
    spaceId: space.id,
    localOnlyPaths: [...localOnlyPaths],
    updatedAtMs: nowMs,
    ...(updatedByPrincipal ? { updatedByPrincipal } : {}),
  });
  envelopeStore.saveCompartmentArtifact(space.compartmentId, "nodes", SPACE_LOCAL_ONLY_POLICY_ARTIFACT_ID, policy, nowMs);
  return policy;
}

export function matchLocalOnlyPathRule(relativePath: string, localOnlyPaths: readonly string[]): string | null {
  if (localOnlyPaths.length === 0) return null;
  const normTarget = relativePath.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+/g, "/").replace(/^\/+|\/+$/g, "");
  if (!normTarget) return null;
  for (const rule of localOnlyPaths) {
    const cleanRule = rule.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+/g, "/").replace(/^\/+/, "");
    if (!cleanRule) continue;
    const prefix = cleanRule.replace(/\/+$/, "");
    if (normTarget === prefix || normTarget.startsWith(`${prefix}/`)) return rule;
  }
  return null;
}

export function checkLocalOnlyFence(params: {
  relativePath: string;
  localOnlyPaths?: readonly string[];
  targetNodeId?: string;
  originStorageNodeId?: string | null;
}): { allowed: true } | { allowed: false; status: 403; code: "SourcePinnedLocalOnly"; error: string; matchedRule: string } {
  const rules = params.localOnlyPaths;
  if (!rules || rules.length === 0) return { allowed: true };
  if (params.originStorageNodeId && params.targetNodeId && params.originStorageNodeId === params.targetNodeId) {
    return { allowed: true };
  }
  const matched = matchLocalOnlyPathRule(params.relativePath, rules);
  if (!matched) return { allowed: true };
  const originLabel = params.originStorageNodeId ? `storage node '${params.originStorageNodeId}'` : "local Space storage";
  return {
    allowed: false,
    status: 403,
    code: "SourcePinnedLocalOnly",
    matchedRule: matched,
    error: `SourcePinnedLocalOnly: '${params.relativePath}' matches Space localOnlyPaths rule '${matched}' and is pinned exclusively to ${originLabel}; cross-device dispatch to compute node '${params.targetNodeId ?? "remote"}' is forbidden`,
  };
}

export function toPublicSources(sources: readonly StagedLeaseSourceSpec[]): PublicStagedSourceRef[] {
  return sources.map(({ slot, relativePath, mountRef, bytes, sha256 }) => ({ slot, relativePath, mountRef, bytes, sha256 }));
}

export function toPublicWriteBack(wb?: StagedLeaseWriteBackSpec): PublicStagedWriteBackRef | undefined {
  if (!wb) return undefined;
  return {
    mode: wb.mode,
    targetRelativePath: wb.targetRelativePath,
    mountRef: wb.mountRef,
    expectedTargetExisted: wb.expectedTargetExisted,
    expectedTargetSha256: wb.expectedTargetSha256,
  };
}

export function resolveRequestedStagedTaskKind(taskKind: string, payload: Record<string, unknown>): StagedArtifactTaskKind | null {
  const raw =
    (taskKind === "artifact" || taskKind === "compute") && typeof payload.operation === "string"
      ? payload.operation
      : taskKind;
  if (
    raw === "inspect_file_artifact" ||
    raw === "inspect_binary_artifact" ||
    raw === "aggregate_csv_table" ||
    raw === "diff_files" ||
    raw === "transform_text_artifact"
  ) {
    return raw;
  }
  return null;
}

export function hasSensitiveSegment(targetPath: string): string | null {
  for (const seg of targetPath.split(/[\\/]+/).filter(Boolean)) {
    const lower = seg.toLowerCase();
    if (SENSITIVE_SEGMENTS.has(lower) || lower.startsWith(".silan-tmp-")) return seg;
  }
  return null;
}

export function validateSafeTargetRelativePath(
  rawPath: string,
): { ok: true; relativePath: string } | { ok: false; status: 400 | 403; code: string; error: string } {
  if (!rawPath || !rawPath.trim() || CONTROL_CHAR_RX.test(rawPath)) {
    return { ok: false, status: 400, code: "InvalidPath", error: "InvalidPath: targetRelativePath must be non-empty without control characters" };
  }
  if (path.isAbsolute(rawPath) || rawPath.startsWith("/") || rawPath.startsWith("\\") || /^[A-Za-z]:/.test(rawPath)) {
    return { ok: false, status: 400, code: "InvalidPath", error: "InvalidPath: targetRelativePath must be relative to the authorized storage root" };
  }
  const segs = rawPath.split(/[\\/]+/).filter(Boolean);
  if (segs.length === 0) return { ok: false, status: 400, code: "InvalidPath", error: "InvalidPath: targetRelativePath must refer to a file" };
  for (const seg of segs) {
    if (seg === "." || seg === "..") return { ok: false, status: 403, code: "PathTraversalDenied", error: "PathTraversalDenied: '..' segments are forbidden" };
    const sensitive = hasSensitiveSegment(seg);
    if (sensitive) return { ok: false, status: 403, code: "SensitivePathDenied", error: `SensitivePathDenied: sensitive segment '${sensitive}' is forbidden` };
  }
  return { ok: true, relativePath: segs.join("/") };
}

function mapPathGuardError(err: unknown): { status: 400 | 403 | 404 | 409 | 503; code: string; error: string } {
  const msg = err instanceof Error ? err.message : "MountAccessFailed";
  const code = msg.includes(":") ? msg.slice(0, msg.indexOf(":")).trim() : "MountAccessFailed";
  if (msg.includes("MountNotFound")) {
    return {
      status: 503,
      code: "StorageRootOffline",
      error: "StorageRootOffline: mounted storage root is unavailable on disk; waiting for authorized storage version instead of substituting another file",
    };
  }
  if (
    msg.includes("PathOutsideMount") ||
    msg.includes("PathTraversalDenied") ||
    msg.includes("SensitivePathDenied") ||
    msg.includes("SymlinkEscapeDenied") ||
    msg.includes("HardlinkDenied") ||
    msg.includes("InvalidMountPath")
  ) {
    return { status: 403, code, error: msg };
  }
  if (msg.includes("FileNotFound")) return { status: 404, code: "FileNotFound", error: msg };
  if (msg.includes("NoMountedFolders")) return { status: 409, code: "NoMountedFolders", error: msg };
  return { status: 400, code, error: msg };
}

function selectMountForStagedPath(params: {
  mountedFolders: readonly string[];
  inputPath: string;
  mountIndex?: number;
}):
  | { ok: true; mountIndex: number; rawMount: string }
  | { ok: false; status: 400 | 403 | 409 | 503; code: string; error: string } {
  const { mountedFolders, inputPath, mountIndex } = params;
  if (!inputPath || !inputPath.trim() || CONTROL_CHAR_RX.test(inputPath)) {
    return { ok: false, status: 400, code: "InvalidPath", error: "InvalidPath: target path must be a non-empty string without control characters" };
  }
  if (inputPath.split(/[\\/]+/).some((seg) => seg === "..")) {
    return { ok: false, status: 403, code: "PathTraversalDenied", error: "PathTraversalDenied: '..' segments are forbidden" };
  }
  if (mountedFolders.length === 0) {
    return {
      ok: false,
      status: 409,
      code: "NoMountedFolders",
      error: "NoMountedFolders: space has no mounted storage folders; refusing to substitute another source",
    };
  }

  let selectedIdx: number;
  if (mountIndex !== undefined) {
    if (!Number.isInteger(mountIndex) || mountIndex < 0 || mountIndex >= mountedFolders.length) {
      return { ok: false, status: 400, code: "InvalidMountIndex", error: `InvalidMountIndex: mountIndex ${mountIndex} out of bounds` };
    }
    selectedIdx = mountIndex;
  } else if (mountedFolders.length === 1) {
    selectedIdx = 0;
  } else {
    if (!path.isAbsolute(inputPath)) {
      return {
        ok: false,
        status: 400,
        code: "AmbiguousRelativePath",
        error: "AmbiguousRelativePath: specify mountIndex or an absolute path inside the target mount when multiple folders are mounted",
      };
    }
    const candidate = path.resolve(inputPath);
    let bestIdx = -1;
    let bestLen = -1;
    for (let i = 0; i < mountedFolders.length; i++) {
      const rawResolved = path.resolve(mountedFolders[i]!);
      let canonical: string | null = null;
      try { canonical = canonicalizeBestEffort(rawResolved); } catch { canonical = null; }
      const matchesRaw = isPathWithin(candidate, rawResolved);
      const matchesCanonical = canonical !== null && isPathWithin(candidate, canonical);
      if (matchesRaw || matchesCanonical) {
        const len = Math.max(matchesRaw ? rawResolved.length : 0, matchesCanonical && canonical ? canonical.length : 0);
        if (len > bestLen) {
          bestLen = len;
          bestIdx = i;
        }
      }
    }
    if (bestIdx < 0) {
      return { ok: false, status: 403, code: "PathOutsideMountDenied", error: "PathOutsideMountDenied: target path is outside mounted space folders" };
    }
    selectedIdx = bestIdx;
  }

  const rawMount = mountedFolders[selectedIdx]!;
  const rawResolved = path.resolve(rawMount);
  try {
    fs.lstatSync(rawResolved);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return {
        ok: false,
        status: 503,
        code: "StorageRootOffline",
        error: `StorageRootOffline: mounted storage root 'mnt_${selectedIdx}' is unavailable on disk; waiting for authorized storage version instead of substituting another file`,
      };
    }
    return { ok: false, status: 503, code: "StorageRootOffline", error: `StorageRootOffline: unable to access mounted storage root 'mnt_${selectedIdx}'` };
  }

  return { ok: true, mountIndex: selectedIdx, rawMount };
}

export function inspectStagedContentFirewalls(params: {
  auth: DaemonAuthContext;
  spaceId: string;
  getLeakFirewallForAuth: (auth: DaemonAuthContext) => OutboundLeakFirewall;
  getLeakFirewallForSpace: (spaceId: string) => OutboundLeakFirewall;
  texts: readonly string[];
}): { clean: true } | { clean: false; findings: unknown[] } {
  const authFw = params.getLeakFirewallForAuth(params.auth);
  const spaceFw = params.getLeakFirewallForSpace(params.spaceId);
  const firewalls: OutboundLeakFirewall[] = authFw === spaceFw ? [authFw] : [authFw, spaceFw];
  for (const text of params.texts) {
    if (!text) continue;
    for (const fw of firewalls) {
      const verdict = fw.inspect(text);
      if (verdict.action !== "allow") {
        return { clean: false, findings: verdict.findings };
      }
    }
  }
  return { clean: true };
}

/**
 * Resolves and stages minimal versioned Space original file(s) from the Space's mounted storage root(s)
 * under full PathGuard + version-pin + OutboundLeakFirewall enforcement, without exposing host absolute paths
 * or granting permanent directory mounts to the compute node.
 */
export function prepareStagedSpaceTaskInput(params: {
  auth: DaemonAuthContext;
  space: Space;
  taskKind: string;
  effectClass: "pure_read" | "reversible";
  payload: Record<string, unknown>;
  secretsDir: string;
  kernelDir: string;
  targetNodeId?: string;
  localOnlyPaths?: readonly string[];
  getLeakFirewallForAuth: (auth: DaemonAuthContext) => OutboundLeakFirewall;
  getLeakFirewallForSpace: (spaceId: string) => OutboundLeakFirewall;
}): PrepareStagedInputResult {
  const { auth, space, taskKind, effectClass, payload, secretsDir, kernelDir } = params;

  if (STAGED_SPACE_INPUTS_PAYLOAD_KEY in payload) {
    return failStage(
      400,
      "ReservedPayloadField",
      `ReservedPayloadField: '${STAGED_SPACE_INPUTS_PAYLOAD_KEY}' is server-managed and cannot be supplied by callers`,
    );
  }
  if (!(SPACE_INPUT_PAYLOAD_KEY in payload) || payload[SPACE_INPUT_PAYLOAD_KEY] === undefined) {
    return { ok: true, staged: null };
  }
  if (!isUnrestrictedHuman(auth)) {
    return failStage(
      403,
      "SovereignGateDenied",
      "SovereignGateDenied: staging primary Space originals to another device requires unrestricted human authority with an explicit version pin",
    );
  }
  if (effectClass !== "pure_read") {
    return failStage(
      403,
      "StagedInputRequiresPureRead",
      "StagedInputRequiresPureRead: staged Space original inputs require effectClass 'pure_read'",
    );
  }
  const resolvedKind = resolveRequestedStagedTaskKind(taskKind, payload);
  if (!resolvedKind) {
    return failStage(
      400,
      "UnsupportedStagedTaskKind",
      `UnsupportedStagedTaskKind: taskKind '${taskKind}' does not support staged single-version Space inputs`,
    );
  }
  for (const conflictKey of ["path", "leftPath", "rightPath"] as const) {
    if (payload[conflictKey] !== undefined) {
      return failStage(
        400,
        "ConflictingTaskPath",
        `ConflictingTaskPath: omit top-level '${conflictKey}' when using '${SPACE_INPUT_PAYLOAD_KEY}'`,
      );
    }
  }

  const rawSpaceInput = payload[SPACE_INPUT_PAYLOAD_KEY];
  const requestedSlots: Array<{
    slot: "path" | "leftPath" | "rightPath";
    inputPath: string;
    expectedSha256?: string;
    mountIndex?: number;
  }> = [];
  let requestedWriteBack: WriteBackRequest | undefined;

  if (resolvedKind === "diff_files") {
    const parsed = SpaceInputDiffSchema.safeParse(rawSpaceInput);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return failStage(400, "InvalidSpaceInput", `InvalidSpaceInput: ${issue?.path.join(".") || "spaceInput"} ${issue?.message ?? "invalid"}`);
    }
    if (parsed.data.sourceNodeId !== undefined || parsed.data.leftSourceNodeId !== undefined || parsed.data.rightSourceNodeId !== undefined) {
      return failStage(400, "RemoteStorageStagingRequired", "RemoteStorageStagingRequired: remote storage diff_files requires async remote storage staging");
    }
    requestedWriteBack = parsed.data.writeBack;
    requestedSlots.push(
      { slot: "leftPath", inputPath: parsed.data.leftPath, expectedSha256: parsed.data.expectedLeftSha256, mountIndex: parsed.data.leftMountIndex ?? parsed.data.mountIndex },
      { slot: "rightPath", inputPath: parsed.data.rightPath, expectedSha256: parsed.data.expectedRightSha256, mountIndex: parsed.data.rightMountIndex ?? parsed.data.mountIndex },
    );
  } else {
    const parsed = SpaceInputSingleSchema.safeParse(rawSpaceInput);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return failStage(400, "InvalidSpaceInput", `InvalidSpaceInput: ${issue?.path.join(".") || "spaceInput"} ${issue?.message ?? "invalid"}`);
    }
    if (parsed.data.sourceNodeId !== undefined) {
      return failStage(400, "RemoteStorageStagingRequired", "RemoteStorageStagingRequired: sourceNodeId requires async remote storage staging");
    }
    requestedWriteBack = parsed.data.writeBack;
    requestedSlots.push({ slot: "path", inputPath: parsed.data.path, expectedSha256: parsed.data.expectedSha256, mountIndex: parsed.data.mountIndex });
  }

  if (requestedWriteBack?.mode === "replace_source" && resolvedKind !== "transform_text_artifact") {
    return failStage(400, "UnsupportedWriteBackMode", `UnsupportedWriteBackMode: 'replace_source' requires taskKind 'transform_text_artifact', got '${resolvedKind}'`);
  }

  const preimageDir = path.join(kernelDir, "preimages");
  const sources: StagedLeaseSourceSpec[] = [];
  const wireFiles: StagedSpaceInputFile[] = [];
  const selectedRawMounts: string[] = [];
  let totalBytes = 0;

  for (const req of requestedSlots) {
    if (!path.isAbsolute(req.inputPath) && !req.inputPath.startsWith("\\") && !/^[A-Za-z]:/.test(req.inputPath)) {
      const preFence = checkLocalOnlyFence({
        relativePath: req.inputPath,
        localOnlyPaths: params.localOnlyPaths,
        targetNodeId: params.targetNodeId,
        originStorageNodeId: null,
      });
      if (!preFence.allowed) return failStage(preFence.status, preFence.code, preFence.error);
    }
    const mountSel = selectMountForStagedPath({ mountedFolders: space.mountedFolders, inputPath: req.inputPath, mountIndex: req.mountIndex });
    if (!mountSel.ok) return mountSel;
    selectedRawMounts.push(mountSel.rawMount);

    let resolved: ReturnType<PathGuard["resolveAndValidate"]>;
    let readRes: ReturnType<PathGuard["readRegularFileChecked"]>;
    try {
      const guard = new PathGuard({ mountedFolders: [mountSel.rawMount], secretsDir, preimageDir, kernelDir });
      resolved = guard.resolveAndValidate(req.inputPath);
      const rel = path.relative(resolved.mount.canonical, resolved.canonicalTarget).split(path.sep).join("/");
      const sensitiveSeg = hasSensitiveSegment(rel) ?? hasSensitiveSegment(resolved.canonicalTarget);
      if (sensitiveSeg) {
        return failStage(403, "SensitivePathDenied", `SensitivePathDenied: sensitive segment '${sensitiveSeg}' cannot be staged to remote compute`);
      }
      // Enforce localOnlyPaths BEFORE opening/reading any file bytes (`readRegularFileChecked`).
      const canonicalFence = checkLocalOnlyFence({
        relativePath: rel,
        localOnlyPaths: params.localOnlyPaths,
        targetNodeId: params.targetNodeId,
        originStorageNodeId: null,
      });
      if (!canonicalFence.allowed) return failStage(canonicalFence.status, canonicalFence.code, canonicalFence.error);
      readRes = guard.readRegularFileChecked(resolved, MAX_STAGED_FILE_BYTES);
    } catch (err) {
      const mapped = mapPathGuardError(err);
      return failStage(mapped.status, mapped.code, mapped.error);
    }

    if (!readRes.existed) {
      return failStage(404, "FileNotFound", `FileNotFound: staged source file not found in mounted root 'mnt_${mountSel.mountIndex}'`);
    }

    const relativePath = path.relative(resolved.mount.canonical, resolved.canonicalTarget).split(path.sep).join("/");
    const bytes = readRes.content.byteLength;
    totalBytes += bytes;
    if (totalBytes > MAX_STAGED_TOTAL_BYTES) {
      return failStage(400, "FileSizeLimitExceeded", `FileSizeLimitExceeded: combined staged inputs (${totalBytes}B) exceed MAX_STAGED_TOTAL_BYTES (${MAX_STAGED_TOTAL_BYTES}B)`);
    }

    let wireContent: string;
    let wireEncoding: "utf8" | "base64" | undefined;
    let firewallTexts: string[];
    if (resolvedKind === "inspect_binary_artifact") {
      wireContent = readRes.content.toString("base64");
      wireEncoding = "base64";
      firewallTexts = [relativePath, extractBinaryScannableText(readRes.content)];
      if (!readRes.content.includes(0)) {
        try { firewallTexts.push(new TextDecoder("utf-8", { fatal: true }).decode(readRes.content)); } catch { /* binary */ }
      }
    } else {
      if (readRes.content.includes(0)) {
        return failStage(422, "UnsupportedNonUtf8Source", `UnsupportedNonUtf8Source: '${relativePath}' contains NUL bytes and cannot be staged as UTF-8 text`);
      }
      let contentText: string;
      try {
        contentText = new TextDecoder("utf-8", { fatal: true }).decode(readRes.content);
      } catch {
        return failStage(422, "UnsupportedNonUtf8Source", `UnsupportedNonUtf8Source: '${relativePath}' is not valid UTF-8 text`);
      }
      if (!Buffer.from(contentText, "utf8").equals(readRes.content)) {
        return failStage(422, "UnsupportedNonUtf8Source", `UnsupportedNonUtf8Source: '${relativePath}' failed lossless UTF-8 round-trip check`);
      }
      wireContent = contentText;
      firewallTexts = [relativePath, contentText];
    }

    const fw = inspectStagedContentFirewalls({
      auth,
      spaceId: space.id,
      getLeakFirewallForAuth: params.getLeakFirewallForAuth,
      getLeakFirewallForSpace: params.getLeakFirewallForSpace,
      texts: firewallTexts,
    });
    if (!fw.clean) {
      return failStage(422, "SecretLeakBlocked", `SecretLeakBlocked: staged Space original '${relativePath}' blocked by OutboundLeakFirewall`, fw.findings);
    }

    const actualSha = sha256Hex(readRes.content);
    if (actualSha !== req.expectedSha256) {
      return failStage(409, "SourceVersionMismatch", `SourceVersionMismatch: '${relativePath}' expected sha256=${req.expectedSha256} but live storage version is ${actualSha}`);
    }

    const mountRef = `mnt_${mountSel.mountIndex}`;
    sources.push({ slot: req.slot, relativePath, canonicalPath: resolved.canonicalTarget, mountCanonical: resolved.mount.canonical, mountRef, bytes, sha256: actualSha });
    wireFiles.push({
      slot: req.slot,
      relativePath,
      mountRef,
      bytes,
      sha256: actualSha,
      content: wireContent,
      ...(wireEncoding ? { encoding: wireEncoding } : {}),
    });
  }

  let writeBackSpec: StagedLeaseWriteBackSpec | undefined;
  if (requestedWriteBack) {
    const anchor = sources[0]!;
    if (requestedWriteBack.mode === "replace_source") {
      writeBackSpec = {
        mode: "replace_source",
        targetRelativePath: anchor.relativePath,
        targetCanonicalPath: anchor.canonicalPath,
        mountCanonical: anchor.mountCanonical,
        mountRef: anchor.mountRef,
        expectedTargetExisted: true,
        expectedTargetSha256: anchor.sha256,
        expectedTargetBytes: anchor.bytes,
      };
    } else {
      const relCheck = validateSafeTargetRelativePath(requestedWriteBack.targetRelativePath);
      if (!relCheck.ok) return failStage(relCheck.status, relCheck.code, relCheck.error);
      try {
        const guard = new PathGuard({ mountedFolders: [selectedRawMounts[0]!], secretsDir, preimageDir, kernelDir });
        const targetResolved = guard.resolveAndValidate(path.join(anchor.mountCanonical, relCheck.relativePath));
        const resolvedRel = path.relative(targetResolved.mount.canonical, targetResolved.canonicalTarget).split(path.sep).join("/");
        const sens = hasSensitiveSegment(resolvedRel) ?? hasSensitiveSegment(targetResolved.canonicalTarget);
        if (sens) return failStage(403, "SensitivePathDenied", `SensitivePathDenied: sensitive segment '${sens}' cannot be a write-back target`);
        const preRead = fs.existsSync(targetResolved.canonicalParent)
          ? guard.readRegularFileChecked(targetResolved, MAX_STAGED_FILE_BYTES)
          : ({ existed: false } as const);
        if (requestedWriteBack.expectedTargetSha256) {
          if (!preRead.existed) return failStage(409, "PreStateMismatch", `PreStateMismatch: target '${resolvedRel}' does not exist for expectedTargetSha256`);
          const curSha = sha256Hex(preRead.content);
          if (curSha !== requestedWriteBack.expectedTargetSha256) {
            return failStage(409, "PreStateMismatch", `PreStateMismatch: target '${resolvedRel}' expected sha256=${requestedWriteBack.expectedTargetSha256}, observed=${curSha}`);
          }
          writeBackSpec = {
            mode: "create_derived_artifact",
            targetRelativePath: resolvedRel,
            targetCanonicalPath: targetResolved.canonicalTarget,
            mountCanonical: anchor.mountCanonical,
            mountRef: anchor.mountRef,
            expectedTargetExisted: true,
            expectedTargetSha256: curSha,
            expectedTargetBytes: preRead.content.byteLength,
          };
        } else {
          if (preRead.existed) return failStage(409, "PreStateMismatch", `PreStateMismatch: target '${resolvedRel}' already exists; refusing to overwrite without expectedTargetSha256`);
          writeBackSpec = {
            mode: "create_derived_artifact",
            targetRelativePath: resolvedRel,
            targetCanonicalPath: targetResolved.canonicalTarget,
            mountCanonical: anchor.mountCanonical,
            mountRef: anchor.mountRef,
            expectedTargetExisted: false,
            expectedTargetSha256: null,
            expectedTargetBytes: null,
          };
        }
      } catch (err) {
        const mapped = mapPathGuardError(err);
        return failStage(mapped.status, mapped.code, mapped.error);
      }
    }
  }

  const sanitizedUserPayload: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(payload)) {
    if (k === SPACE_INPUT_PAYLOAD_KEY || k === STAGED_SPACE_INPUTS_PAYLOAD_KEY) continue;
    sanitizedUserPayload[k] = v;
  }

  return {
    ok: true,
    staged: {
      taskKind: resolvedKind,
      sourceOrigin: { kind: "space_mount" },
      sources,
      wireFiles,
      sanitizedUserPayload,
      publicSources: toPublicSources(sources),
      ...(writeBackSpec ? { writeBack: writeBackSpec, publicWriteBack: toPublicWriteBack(writeBackSpec) } : {}),
    },
  };
}

export function buildStagedInputsWireEnvelope(params: {
  spaceId: string;
  leaseId: string;
  fencingToken: number;
  authorityEpoch: number;
  wireFiles: readonly StagedSpaceInputFile[];
}): StagedSpaceInputsEnvelope {
  return {
    version: 1,
    spaceId: params.spaceId,
    leaseId: params.leaseId,
    fencingToken: params.fencingToken,
    authorityEpoch: params.authorityEpoch,
    files: params.wireFiles.map((f) => ({ ...f })),
  };
}

export function getStagedBindingArtifactId(leaseId: string): string {
  return `${leaseId}${STAGED_BINDING_ARTIFACT_SUFFIX}`;
}

export function getStagedBindingFilePath(dataDir: string, compartmentId: string, leaseId: string): string {
  return path.join(path.resolve(dataDir), "artifacts", compartmentId, "nodes", `${getStagedBindingArtifactId(leaseId)}.enc.json`);
}

export function saveStagedLeaseInputBinding(
  envelopeStore: CompartmentEnvelopeStore,
  binding: StagedLeaseInputBinding,
): string {
  const valid = StagedLeaseInputBindingSchema.parse(binding);
  return envelopeStore.saveCompartmentArtifact(
    valid.compartmentId,
    "nodes",
    getStagedBindingArtifactId(valid.leaseId),
    valid,
    valid.stagedAtMs,
  );
}

export function deleteStagedLeaseInputBinding(dataDir: string, compartmentId: string, leaseId: string): boolean {
  const filePath = getStagedBindingFilePath(dataDir, compartmentId, leaseId);
  if (!fs.existsSync(filePath)) return false;
  secureDeleteFile(filePath);
  return true;
}

export function loadStagedLeaseInputBinding(
  envelopeStore: CompartmentEnvelopeStore,
  compartmentId: string,
  leaseId: string,
): { exists: false } | { exists: true; ok: true; binding: StagedLeaseInputBinding } | { exists: true; ok: false; error: string } {
  const artifactId = getStagedBindingArtifactId(leaseId);
  const filePath = path.join(envelopeStore.artifactsRoot, compartmentId, "nodes", `${artifactId}.enc.json`);
  if (!fs.existsSync(filePath)) return { exists: false };
  try {
    const raw = envelopeStore.loadCompartmentArtifact<unknown>(compartmentId, "nodes", artifactId);
    const parsed = StagedLeaseInputBindingSchema.safeParse(raw);
    if (!parsed.success) {
      return { exists: true, ok: false, error: "StagedLeaseInputBinding failed schema validation" };
    }
    return { exists: true, ok: true, binding: parsed.data };
  } catch (err) {
    return { exists: true, ok: false, error: err instanceof Error ? err.message : "Failed to load staged binding" };
  }
}

export function checkLiveSourceVersion(params: {
  space: Space;
  source: StagedLeaseSourceSpec;
  secretsDir: string;
  kernelDir: string;
}): ObservedSourceStatus {
  const { space, source, secretsDir, kernelDir } = params;
  const base = {
    slot: source.slot,
    relativePath: source.relativePath,
    mountRef: source.mountRef,
    expectedBytes: source.bytes,
    expectedSha256: source.sha256,
  };

  let matchedRawMount: string | null = null;
  let matchedOffline = false;
  for (const rawMount of space.mountedFolders) {
    const rawResolved = path.resolve(rawMount);
    try {
      const real = fs.realpathSync(rawResolved);
      if (real === source.mountCanonical) {
        matchedRawMount = rawMount;
        break;
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        if (rawResolved === source.mountCanonical || canonicalizeBestEffort(rawMount) === source.mountCanonical) {
          matchedOffline = true;
        }
      }
    }
  }

  if (!matchedRawMount) {
    return { ...base, status: matchedOffline ? "storage_root_offline" : "source_unmounted" };
  }

  try {
    const guard = new PathGuard({
      mountedFolders: [matchedRawMount],
      secretsDir,
      preimageDir: path.join(kernelDir, "preimages"),
      kernelDir,
    });
    const resolved = guard.resolveAndValidate(source.canonicalPath);
    const rel = path.relative(resolved.mount.canonical, resolved.canonicalTarget).split(path.sep).join("/");
    if (rel !== source.relativePath || hasSensitiveSegment(rel) || hasSensitiveSegment(resolved.canonicalTarget)) {
      return { ...base, status: "source_inaccessible" };
    }
    const readRes = guard.readRegularFileChecked(resolved, MAX_STAGED_FILE_BYTES);
    if (!readRes.existed) {
      return { ...base, status: "source_deleted" };
    }
    const currentBytes = readRes.content.byteLength;
    const currentSha256 = sha256Hex(readRes.content);
    if (currentBytes !== source.bytes || currentSha256 !== source.sha256) {
      return { ...base, status: "source_modified", currentBytes, currentSha256 };
    }
    return { ...base, status: "current", currentBytes, currentSha256 };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "";
    if (msg.includes("FileSizeLimitExceeded")) return { ...base, status: "source_modified" };
    if (msg.includes("MountNotFound")) return { ...base, status: "storage_root_offline" };
    if (msg.includes("FileNotFound")) return { ...base, status: "source_deleted" };
    return { ...base, status: "source_inaccessible" };
  }
}
