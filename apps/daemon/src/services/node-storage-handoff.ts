import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ExecutionNode, NodeDispatchTaskBody, Space } from "../../../../packages/contracts/src/index.ts";
import { attenuateCap, type CapToken } from "../../../../packages/kernel/src/index.ts";
import {
  DEFAULT_VERSIONED_FETCH_CHUNK_BYTES,
  extractBinaryScannableText,
  RESERVED_INTERNAL_STORAGE_TASK_KINDS,
  STAGED_SPACE_INPUTS_PAYLOAD_KEY,
  type StagedSpaceInputFile,
} from "../../../../packages/ports/src/index.ts";
import { secureDeleteFile, zeroBuffer, type OutputRedactor } from "../../../../packages/secrets/src/index.ts";
import { isUnrestrictedHuman } from "../routes/helpers.ts";
import type {
  AuthSecurityDeps,
  DaemonAuthContext,
  RouteConnectorsDeps,
  RouteMemoryWikiDeps,
  RouteStorageCoreDeps,
} from "../types.ts";
import {
  buildStagedInputsWireEnvelope,
  checkLocalOnlyFence,
  deleteStagedLeaseInputBinding,
  failStage,
  hasRemoteStorageSourceInput,
  inspectStagedContentFirewalls,
  isPlainObject,
  loadSpaceLocalOnlyPolicy,
  MAX_STAGED_FILE_BYTES,
  MAX_STAGED_TOTAL_BYTES,
  prepareStagedSpaceTaskInput,
  resolveRequestedStagedTaskKind,
  saveStagedLeaseInputBinding,
  sha256Hex,
  SPACE_INPUT_PAYLOAD_KEY,
  SpaceInputDiffSchema,
  SpaceInputSingleSchema,
  toPublicSources,
  toPublicWriteBack,
  validateSafeTargetRelativePath,
  type PrepareStagedInputResult,
  type StagedLeaseSourceSpec,
  type StagedLeaseWriteBackSpec,
  type WriteBackRequest,
} from "./node-staged-inputs.ts";
import { verifyArtifactIntegrityFields } from "./node-staged-verification.ts";

export const DEFAULT_STORAGE_TIMEOUT_MS = 5_000;
const STORAGE_POLL_INTERVAL_MS = 15;
const DIRECT_DISCONNECT_GRACE_MS = 100;

export type StagedNodeAdoptionDeps = Pick<
  RouteStorageCoreDeps,
  "dataDir" | "envelopeStore" | "kernel" | "nowMs" | "store"
> &
  Pick<AuthSecurityDeps, "getLeakFirewallForAuth" | "getLeakFirewallForSpace" | "kekManager"> &
  Pick<RouteMemoryWikiDeps, "memoryStore"> &
  Pick<RouteConnectorsDeps, "nodeHub">;

export type GovernedNodeDispatchDeps = StagedNodeAdoptionDeps & Pick<AuthSecurityDeps, "getRedactorForAuth">;

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

function scrubFetchLeasePrimaryArtifact(
  deps: StagedNodeAdoptionDeps,
  compartmentId: string,
  leaseId: string,
  saved: unknown,
): void {
  const filePath = path.join(deps.envelopeStore.artifactsRoot, compartmentId, "nodes", `${leaseId}.enc.json`);
  if (fs.existsSync(filePath)) {
    secureDeleteFile(filePath);
  }
  const baseObj = isPlainObject(saved) ? saved : { ok: false };
  const rawOut = isPlainObject(baseObj.output) ? baseObj.output : null;
  const rawArt = rawOut && isPlainObject(rawOut.artifact) ? rawOut.artifact : null;
  let scrubbedOutput: Record<string, unknown> | undefined;
  if (rawOut) {
    if (rawArt) {
      const { content: _omitContent, ...restArt } = rawArt;
      const metadataArtifact: Record<string, unknown> = { ...restArt, contentOmittedOnPrimary: true };
      scrubbedOutput = {
        ...rawOut,
        artifact: metadataArtifact,
        artifactSha256: sha256Hex(JSON.stringify(metadataArtifact)),
        contentOmittedOnPrimary: true,
      };
    } else {
      scrubbedOutput = { ...rawOut, contentOmittedOnPrimary: true };
    }
  }
  deps.envelopeStore.saveCompartmentArtifact(
    compartmentId,
    "nodes",
    leaseId,
    {
      ...baseObj,
      contentOmittedOnPrimary: true,
      ...(scrubbedOutput ? { output: scrubbedOutput } : {}),
    },
    deps.nowMs(),
  );
}

export function decodeLosslessUtf8Checked(text: string): { ok: true; buf: Buffer; sha256: string } | { ok: false } {
  const buf = Buffer.from(text, "utf8");
  if (buf.includes(0) || buf.byteLength > MAX_STAGED_FILE_BYTES) return { ok: false };
  try {
    const roundTrip = new TextDecoder("utf-8", { fatal: true }).decode(buf);
    if (roundTrip !== text) return { ok: false };
  } catch {
    return { ok: false };
  }
  return { ok: true, buf, sha256: sha256Hex(buf) };
}

function decodeLosslessUtf8Buffer(buf: Buffer): { ok: true; text: string; sha256: string } | { ok: false } {
  if (buf.includes(0) || buf.byteLength > MAX_STAGED_FILE_BYTES) return { ok: false };
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    return { ok: false };
  }
  if (!Buffer.from(text, "utf8").equals(buf)) return { ok: false };
  return { ok: true, text, sha256: sha256Hex(buf) };
}

function mapStorageFetchError(errMsg: string): { status: 400 | 403 | 404 | 409 | 422; code: string } {
  if (errMsg.includes("SourceVersionMismatch")) return { status: 409, code: "SourceVersionMismatch" };
  if (errMsg.includes("ArtifactFileNotFound")) return { status: 404, code: "FileNotFound" };
  if (
    errMsg.includes("SensitivePathDenied") ||
    errMsg.includes("SymlinkEscapeDenied") ||
    errMsg.includes("PathTraversalDenied") ||
    errMsg.includes("PathOutsideAllowedRoots") ||
    errMsg.includes("HardlinkDenied") ||
    errMsg.includes("MountlessStorageOpDenied")
  ) {
    return { status: 403, code: errMsg.includes(":") ? errMsg.slice(0, errMsg.indexOf(":")).trim() : "StoragePathDenied" };
  }
  if (errMsg.includes("UnsupportedNonUtf8Source")) return { status: 422, code: "UnsupportedNonUtf8Source" };
  if (errMsg.includes("FileSizeLimitExceeded")) return { status: 400, code: "FileSizeLimitExceeded" };
  return { status: 400, code: "StorageNodeFetchFailed" };
}

export type InternalStorageCallResult =
  | { ok: true; leaseId: string; fencingToken: number; output: Record<string, unknown>; artifact: Record<string, unknown> }
  | { ok: false; kind: "offline" | "timeout_or_dropped" | "worker_error" | "fenced_or_expired"; leaseId?: string; error: string };

/**
 * Dispatches a Primary-internal fenced lease (`fetch_versioned_source` or `apply_versioned_writeback`)
 * to an authorized Storage Node over real E2EE transport (`/ws/nodes` or Blind Standby Relay `/ws/relay`)
 * and waits for a verified signed `TASK_RESULT`.
 */
export async function dispatchInternalStorageLeaseAndWait(params: {
  deps: StagedNodeAdoptionDeps;
  space: Space;
  storageNode: ExecutionNode;
  taskKind: "fetch_versioned_source" | "apply_versioned_writeback";
  effectClass: "pure_read" | "reversible";
  payload: Record<string, unknown>;
  timeoutMs: number;
}): Promise<InternalStorageCallResult> {
  const { deps, space, storageNode, taskKind, effectClass, payload, timeoutMs } = params;
  if (storageNode.transportMode === "direct_private" && !deps.nodeHub.isDirectNodeConnected(storageNode.id)) {
    return { ok: false, kind: "offline", error: `StorageNodeOffline: storage node '${storageNode.id}' is not connected` };
  }

  const epoch = deps.kernel.getAuthorityEpoch();
  const fencingToken = deps.kernel.nextFencingToken();
  const bootNow = deps.kernel.clock.bootNowMs();
  const leaseTtlMs = Math.min(Math.max(timeoutMs + 2_000, 3_000), storageNode.capCeiling.maxRuntimeMs);
  const parentCap: CapToken = {
    id: `cap_sp_st_${crypto.randomUUID().slice(0, 10)}`,
    issuer: "daemon-port",
    subject: `space:${space.id}`,
    compartment: space.compartmentId,
    allowedActions: [
      { right: "Commit", target: `space:${space.id}`, purpose: "node_task_lease", worldScope: "real" },
      { right: "ReadPlain", target: `space:${space.id}`, purpose: "node_task_lease", worldScope: "real" },
    ],
    issuedEpoch: epoch,
    execExpiresBootMs: bootNow + 300_000,
    kekExpiresBootMs: bootNow + 300_000,
    worldScope: "real",
    maxDisclosureBits: 32,
  };
  const attenuatedCap = attenuateCap(parentCap, {
    id: `cap_st_${crypto.randomUUID().slice(0, 10)}`,
    issuer: "daemon-port",
    subject: `node:${storageNode.id}`,
    compartment: space.compartmentId,
    allowedActions: [{ right: "Commit", target: `space:${space.id}`, purpose: "node_task_lease", worldScope: "real" }],
    issuedEpoch: epoch,
    execExpiresBootMs: bootNow + leaseTtlMs,
    kekExpiresBootMs: bootNow + leaseTtlMs,
    worldScope: "real",
    maxDisclosureBits: 16,
  });

  const leaseExpiresAtMs = deps.nowMs() + leaseTtlMs;
  const lease = deps.store.nodes.createLease({
    nodeId: storageNode.id,
    spaceId: space.id,
    compartmentId: space.compartmentId,
    fencingToken,
    authorityEpoch: epoch,
    attenuatedCap,
    leaseExpiresAtMs,
  });

  let delivered: Awaited<ReturnType<StagedNodeAdoptionDeps["nodeHub"]["dispatchTask"]>>;
  try {
    delivered = await deps.nodeHub.dispatchTask({
      node: storageNode,
      lease,
      taskPayload: {
        leaseId: lease.leaseId,
        spaceId: space.id,
        taskKind,
        effectClass,
        payload,
        leaseExpiresAtMs,
        maxRuntimeMs: leaseTtlMs,
      },
    });
  } catch (err) {
    deps.store.nodes.updateLeaseProgress(lease.leaseId, { status: "expired" });
    return {
      ok: false,
      kind: "offline",
      leaseId: lease.leaseId,
      error: `StorageNodeOffline: ${err instanceof Error ? err.message : "delivery failed"}`,
    };
  }

  if (delivered.delivery === "queued_offline") {
    deps.store.nodes.updateLeaseProgress(lease.leaseId, { status: "expired" });
    return {
      ok: false,
      kind: "offline",
      leaseId: lease.leaseId,
      error: `StorageNodeOffline: storage node '${storageNode.id}' is offline (no active WS or relay route)`,
    };
  }

  const deadline = Date.now() + timeoutMs;
  let disconnectedAt: number | null = null;
  while (Date.now() < deadline) {
    const cur = deps.store.nodes.getLease(lease.leaseId);
    if (!cur) return { ok: false, kind: "fenced_or_expired", leaseId: lease.leaseId, error: "StorageLeaseDisappeared" };

    if (cur.status === "completed") {
      if (!cur.artifactRelPath) {
        return { ok: false, kind: "worker_error", leaseId: lease.leaseId, error: "StorageNodeMissingArtifact" };
      }
      const saved = deps.envelopeStore.loadCompartmentArtifact<Record<string, unknown>>(space.compartmentId, "nodes", lease.leaseId);
      if (taskKind === "fetch_versioned_source") {
        // Blocker-3.3: immediately overwrite & scrub full original content from Primary disk; keep RAM copy only for handoff.
        scrubFetchLeasePrimaryArtifact(deps, space.compartmentId, lease.leaseId, saved);
      }
      if (!isPlainObject(saved) || saved.ok !== true || !isPlainObject(saved.output)) {
        return { ok: false, kind: "worker_error", leaseId: lease.leaseId, error: String(saved?.error ?? "StorageNodeResultInvalid") };
      }
      const out = saved.output;
      const integrity = verifyArtifactIntegrityFields(out, storageNode.id);
      if (!integrity.ok || out.taskKind !== taskKind || !isPlainObject(out.artifact)) {
        return {
          ok: false,
          kind: "worker_error",
          leaseId: lease.leaseId,
          error: !integrity.ok ? integrity.error : `StorageNodeTaskKindMismatch: expected '${taskKind}'`,
        };
      }
      return { ok: true, leaseId: lease.leaseId, fencingToken: lease.fencingToken, output: out, artifact: out.artifact };
    }

    if (cur.status === "failed") {
      let errMsg = "StorageNodeTaskFailed";
      if (cur.artifactRelPath) {
        try {
          const saved = deps.envelopeStore.loadCompartmentArtifact<Record<string, unknown>>(space.compartmentId, "nodes", lease.leaseId);
          if (typeof saved?.error === "string" && saved.error) errMsg = saved.error;
          if (taskKind === "fetch_versioned_source") {
            scrubFetchLeasePrimaryArtifact(deps, space.compartmentId, lease.leaseId, saved);
          }
        } catch {
          /* ignore */
        }
      }
      return { ok: false, kind: "worker_error", leaseId: lease.leaseId, error: errMsg };
    }

    if (cur.status === "fenced_revoked" || cur.status === "expired") {
      return { ok: false, kind: "fenced_or_expired", leaseId: lease.leaseId, error: `StorageNodeLease${cur.status}` };
    }

    if (storageNode.transportMode === "direct_private" && !deps.nodeHub.isDirectNodeConnected(storageNode.id)) {
      if (disconnectedAt === null) disconnectedAt = Date.now();
      else if (Date.now() - disconnectedAt >= DIRECT_DISCONNECT_GRACE_MS) {
        deps.store.nodes.updateLeaseProgress(lease.leaseId, { status: "expired" });
        return {
          ok: false,
          kind: "timeout_or_dropped",
          leaseId: lease.leaseId,
          error: `StorageNodeOffline: storage node '${storageNode.id}' disconnected before returning result`,
        };
      }
    }

    await sleepMs(STORAGE_POLL_INTERVAL_MS);
  }

  deps.store.nodes.updateLeaseProgress(lease.leaseId, { status: "expired" });
  await deps.nodeHub.pushRevokeLease(storageNode, lease, deps.kernel.getAuthorityEpoch(), "StorageLeaseTimeout").catch(() => {});
  return {
    ok: false,
    kind: "timeout_or_dropped",
    leaseId: lease.leaseId,
    error: `StorageNodeOffline: storage node '${storageNode.id}' timed out after ${timeoutMs}ms`,
  };
}

async function fetchRemoteVersionedFileInRam(params: {
  deps: StagedNodeAdoptionDeps;
  space: Space;
  storageNode: ExecutionNode;
  relativePath: string;
  expectedSha256: string;
  binaryMode: boolean;
  timeoutMs: number;
}): Promise<
  | { ok: true; buf: Buffer; bytes: number; sha256: string }
  | { ok: false; status: 400 | 403 | 404 | 409 | 422 | 503; code: string; error: string }
> {
  const { deps, space, storageNode, relativePath, expectedSha256, binaryMode, timeoutMs } = params;
  const chunks: Buffer[] = [];
  let offsetBytes = 0;
  let expectedTotalBytes: number | null = null;
  const maxChunks = Math.ceil(MAX_STAGED_FILE_BYTES / DEFAULT_VERSIONED_FETCH_CHUNK_BYTES) + 2;

  for (let step = 0; step < maxChunks; step++) {
    const fetched = await dispatchInternalStorageLeaseAndWait({
      deps,
      space,
      storageNode,
      taskKind: "fetch_versioned_source",
      effectClass: "pure_read",
      payload: {
        path: relativePath,
        expectedSha256,
        encoding: binaryMode ? "base64" : "utf8",
        requireUtf8: !binaryMode,
        offsetBytes,
        maxChunkBytes: DEFAULT_VERSIONED_FETCH_CHUNK_BYTES,
      },
      timeoutMs,
    });
    if (!fetched.ok) {
      for (const c of chunks) zeroBuffer(c);
      if (fetched.kind === "offline" || fetched.kind === "timeout_or_dropped") {
        return { ok: false, status: 503, code: "StorageNodeOffline", error: fetched.error };
      }
      const mapped = mapStorageFetchError(fetched.error);
      return { ok: false, status: mapped.status, code: mapped.code, error: fetched.error };
    }
    const art = fetched.artifact;
    if (
      art.relativePath !== relativePath ||
      typeof art.content !== "string" ||
      typeof art.bytes !== "number" ||
      !Number.isInteger(art.bytes) ||
      art.bytes < 0 ||
      typeof art.sha256 !== "string"
    ) {
      for (const c of chunks) zeroBuffer(c);
      return { ok: false, status: 409, code: "ArtifactVerificationFailed", error: "ArtifactVerificationFailed: storage node returned malformed versioned source payload" };
    }
    if (art.bytes > MAX_STAGED_FILE_BYTES) {
      for (const c of chunks) zeroBuffer(c);
      return { ok: false, status: 400, code: "FileSizeLimitExceeded", error: `FileSizeLimitExceeded: '${relativePath}' (${art.bytes}B) exceeds MAX_STAGED_FILE_BYTES (${MAX_STAGED_FILE_BYTES}B)` };
    }
    if (art.sha256 !== expectedSha256) {
      for (const c of chunks) zeroBuffer(c);
      return { ok: false, status: 409, code: "SourceVersionMismatch", error: `SourceVersionMismatch: storage node returned sha256=${art.sha256}, expected=${expectedSha256}` };
    }
    if (expectedTotalBytes === null) expectedTotalBytes = art.bytes;
    else if (art.bytes !== expectedTotalBytes) {
      for (const c of chunks) zeroBuffer(c);
      return { ok: false, status: 409, code: "SourceVersionMismatch", error: `SourceVersionMismatch: '${relativePath}' changed size mid-fetch` };
    }

    const sliceBuf = art.encoding === "base64" ? Buffer.from(art.content, "base64") : Buffer.from(art.content, "utf8");
    if (typeof art.chunkBytes === "number" && sliceBuf.byteLength !== art.chunkBytes) {
      for (const c of chunks) zeroBuffer(c);
      zeroBuffer(sliceBuf);
      return { ok: false, status: 409, code: "ArtifactVerificationFailed", error: "ArtifactVerificationFailed: fetched chunk byte length mismatch" };
    }
    chunks.push(sliceBuf);
    offsetBytes += sliceBuf.byteLength;
    if (art.hasMore !== true || offsetBytes >= expectedTotalBytes) break;
    if (sliceBuf.byteLength === 0) {
      for (const c of chunks) zeroBuffer(c);
      return { ok: false, status: 409, code: "ArtifactVerificationFailed", error: "ArtifactVerificationFailed: empty chunk returned before EOF" };
    }
  }

  const fullBuf = chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks, offsetBytes);
  if (expectedTotalBytes === null || fullBuf.byteLength !== expectedTotalBytes) {
    zeroBuffer(fullBuf);
    return { ok: false, status: 409, code: "ArtifactVerificationFailed", error: "ArtifactVerificationFailed: reassembled byte length mismatch" };
  }
  const actualSha = sha256Hex(fullBuf);
  if (actualSha !== expectedSha256) {
    zeroBuffer(fullBuf);
    return { ok: false, status: 409, code: "SourceVersionMismatch", error: `SourceVersionMismatch: reassembled sha256=${actualSha}, expected=${expectedSha256}` };
  }
  return { ok: true, buf: fullBuf, bytes: fullBuf.byteLength, sha256: actualSha };
}

/**
 * Fetches pinned file version(s) from independent authorized Storage Node(s) over real E2EE
 * transport (`/ws/nodes` or Blind Standby Relay `/ws/relay`), verifies `localOnlyPaths` BEFORE reading,
 * verifies digest + `OutboundLeakFirewall` strictly in Primary RAM, scrubs `fetchLease` content on Primary disk,
 * and prepares minimal staged inputs (including binary `<= 4 MiB` and remote `diff_files`) for a Compute Node.
 */
export async function prepareRemoteStorageStagedInput(params: {
  deps: StagedNodeAdoptionDeps;
  auth: DaemonAuthContext;
  space: Space;
  taskKind: string;
  effectClass: "pure_read" | "reversible";
  payload: Record<string, unknown>;
  targetNodeId?: string;
  localOnlyPaths?: readonly string[];
}): Promise<PrepareStagedInputResult> {
  const { deps, auth, space, taskKind, effectClass, payload } = params;

  if (STAGED_SPACE_INPUTS_PAYLOAD_KEY in payload) {
    return failStage(400, "ReservedPayloadField", `ReservedPayloadField: '${STAGED_SPACE_INPUTS_PAYLOAD_KEY}' is server-managed`);
  }
  if (!isUnrestrictedHuman(auth)) {
    return failStage(
      403,
      "SovereignGateDenied",
      "SovereignGateDenied: staging primary Space originals from a storage node requires unrestricted human authority",
    );
  }
  if (effectClass !== "pure_read") {
    return failStage(403, "StagedInputRequiresPureRead", "StagedInputRequiresPureRead: staged compute tasks require effectClass 'pure_read'");
  }
  const resolvedKind = resolveRequestedStagedTaskKind(taskKind, payload);
  if (!resolvedKind) {
    return failStage(400, "UnsupportedStagedTaskKind", `UnsupportedStagedTaskKind: taskKind '${taskKind}' does not support staged inputs`);
  }
  for (const conflictKey of ["path", "leftPath", "rightPath"] as const) {
    if (payload[conflictKey] !== undefined) {
      return failStage(400, "ConflictingTaskPath", `ConflictingTaskPath: omit top-level '${conflictKey}' when using '${SPACE_INPUT_PAYLOAD_KEY}'`);
    }
  }

  interface RequestedRemoteSlot {
    slot: "path" | "leftPath" | "rightPath";
    relativePath: string;
    expectedSha256: string;
    sourceNodeId: string;
  }
  const requestedSlots: RequestedRemoteSlot[] = [];
  let writeBack: WriteBackRequest | undefined;
  let storageTimeoutMs = DEFAULT_STORAGE_TIMEOUT_MS;

  if (resolvedKind === "diff_files") {
    const parsed = SpaceInputDiffSchema.safeParse(payload[SPACE_INPUT_PAYLOAD_KEY]);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return failStage(400, "InvalidSpaceInput", `InvalidSpaceInput: ${issue?.path.join(".") || "spaceInput"} ${issue?.message ?? "invalid"}`);
    }
    if (parsed.data.mountIndex !== undefined || parsed.data.leftMountIndex !== undefined || parsed.data.rightMountIndex !== undefined) {
      return failStage(400, "InvalidSpaceInput", "InvalidSpaceInput: cannot combine sourceNodeId with mountIndex on diff_files");
    }
    const leftNodeId = parsed.data.leftSourceNodeId ?? parsed.data.sourceNodeId;
    const rightNodeId = parsed.data.rightSourceNodeId ?? parsed.data.sourceNodeId;
    if (!leftNodeId || !rightNodeId) {
      return failStage(400, "InvalidSpaceInput", "InvalidSpaceInput: remote diff_files requires sourceNodeId (or both leftSourceNodeId and rightSourceNodeId)");
    }
    const leftRel = validateSafeTargetRelativePath(parsed.data.leftPath);
    if (!leftRel.ok) return failStage(leftRel.status, leftRel.code, leftRel.error);
    const rightRel = validateSafeTargetRelativePath(parsed.data.rightPath);
    if (!rightRel.ok) return failStage(rightRel.status, rightRel.code, rightRel.error);
    requestedSlots.push(
      { slot: "leftPath", relativePath: leftRel.relativePath, expectedSha256: parsed.data.expectedLeftSha256, sourceNodeId: leftNodeId },
      { slot: "rightPath", relativePath: rightRel.relativePath, expectedSha256: parsed.data.expectedRightSha256, sourceNodeId: rightNodeId },
    );
    writeBack = parsed.data.writeBack;
    storageTimeoutMs = parsed.data.storageTimeoutMs ?? DEFAULT_STORAGE_TIMEOUT_MS;
  } else {
    const parsed = SpaceInputSingleSchema.safeParse(payload[SPACE_INPUT_PAYLOAD_KEY]);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return failStage(400, "InvalidSpaceInput", `InvalidSpaceInput: ${issue?.path.join(".") || "spaceInput"} ${issue?.message ?? "invalid"}`);
    }
    if (!parsed.data.sourceNodeId) return failStage(400, "InvalidSpaceInput", "InvalidSpaceInput: missing sourceNodeId");
    if (parsed.data.mountIndex !== undefined) {
      return failStage(400, "InvalidSpaceInput", "InvalidSpaceInput: cannot combine sourceNodeId with mountIndex");
    }
    const sourceRel = validateSafeTargetRelativePath(parsed.data.path);
    if (!sourceRel.ok) return failStage(sourceRel.status, sourceRel.code, sourceRel.error);
    requestedSlots.push({
      slot: "path",
      relativePath: sourceRel.relativePath,
      expectedSha256: parsed.data.expectedSha256,
      sourceNodeId: parsed.data.sourceNodeId,
    });
    writeBack = parsed.data.writeBack;
    storageTimeoutMs = parsed.data.storageTimeoutMs ?? DEFAULT_STORAGE_TIMEOUT_MS;
  }

  if (writeBack?.mode === "replace_source" && resolvedKind !== "transform_text_artifact") {
    return failStage(400, "UnsupportedWriteBackMode", `UnsupportedWriteBackMode: 'replace_source' requires taskKind 'transform_text_artifact'`);
  }

  // Enforce localOnlyPaths BEFORE reading any bytes or dispatching fetch_versioned_source!
  for (const slotReq of requestedSlots) {
    const fence = checkLocalOnlyFence({
      relativePath: slotReq.relativePath,
      localOnlyPaths: params.localOnlyPaths,
      targetNodeId: params.targetNodeId,
      originStorageNodeId: slotReq.sourceNodeId,
    });
    if (!fence.allowed) return failStage(fence.status, fence.code, fence.error);
  }

  let derivedTargetRel: string | null = null;
  if (writeBack?.mode === "create_derived_artifact") {
    const tCheck = validateSafeTargetRelativePath(writeBack.targetRelativePath);
    if (!tCheck.ok) return failStage(tCheck.status, tCheck.code, tCheck.error);
    derivedTargetRel = tCheck.relativePath;
  }

  const resolvedStorageNodes = new Map<string, ExecutionNode>();
  for (const slotReq of requestedSlots) {
    if (resolvedStorageNodes.has(slotReq.sourceNodeId)) continue;
    const storageNode = deps.store.nodes.getNode(slotReq.sourceNodeId);
    if (!storageNode) return failStage(404, "StorageNodeNotFound", `StorageNodeNotFound: '${slotReq.sourceNodeId}'`);
    if (storageNode.status !== "active") {
      return failStage(409, "StorageNodeNotActive", `StorageNodeNotActive: storage node '${slotReq.sourceNodeId}' status is '${storageNode.status}'`);
    }
    if (!storageNode.allowedSpaceIds.includes(space.id)) {
      return failStage(403, "StorageNodeNotAuthorizedForSpace", `StorageNodeNotAuthorizedForSpace: '${slotReq.sourceNodeId}' is not authorized for space '${space.id}'`);
    }
    resolvedStorageNodes.set(slotReq.sourceNodeId, storageNode);
  }

  const primaryStorageNode = resolvedStorageNodes.get(requestedSlots[0]!.sourceNodeId)!;
  if (writeBack && primaryStorageNode.capCeiling.maxEffectClass !== "reversible") {
    return failStage(
      403,
      "StorageNodeWriteBackCeilingExceeded",
      `StorageNodeWriteBackCeilingExceeded: storage node '${primaryStorageNode.id}' capCeiling '${primaryStorageNode.capCeiling.maxEffectClass}' does not permit write-back`,
    );
  }

  const binaryMode = resolvedKind === "inspect_binary_artifact";
  const sources: StagedLeaseSourceSpec[] = [];
  const wireFiles: StagedSpaceInputFile[] = [];
  let totalBytes = 0;

  for (const slotReq of requestedSlots) {
    const storageNode = resolvedStorageNodes.get(slotReq.sourceNodeId)!;
    const fetched = await fetchRemoteVersionedFileInRam({
      deps,
      space,
      storageNode,
      relativePath: slotReq.relativePath,
      expectedSha256: slotReq.expectedSha256,
      binaryMode,
      timeoutMs: storageTimeoutMs,
    });
    if (!fetched.ok) {
      return failStage(fetched.status, fetched.code, fetched.error);
    }

    totalBytes += fetched.bytes;
    if (totalBytes > MAX_STAGED_TOTAL_BYTES) {
      zeroBuffer(fetched.buf);
      return failStage(400, "FileSizeLimitExceeded", `FileSizeLimitExceeded: combined staged inputs (${totalBytes}B) exceed MAX_STAGED_TOTAL_BYTES (${MAX_STAGED_TOTAL_BYTES}B)`);
    }

    let wireContent: string;
    let wireEncoding: "utf8" | "base64" | undefined;
    let firewallTexts: string[];
    if (binaryMode) {
      wireContent = fetched.buf.toString("base64");
      wireEncoding = "base64";
      firewallTexts = [slotReq.relativePath, extractBinaryScannableText(fetched.buf)];
      if (!fetched.buf.includes(0)) {
        try { firewallTexts.push(new TextDecoder("utf-8", { fatal: true }).decode(fetched.buf)); } catch { /* binary */ }
      }
      zeroBuffer(fetched.buf);
    } else {
      const checked = decodeLosslessUtf8Buffer(fetched.buf);
      zeroBuffer(fetched.buf);
      if (!checked.ok) {
        return failStage(422, "UnsupportedNonUtf8Source", "UnsupportedNonUtf8Source: fetched source failed UTF-8/size verification");
      }
      wireContent = checked.text;
      firewallTexts = [slotReq.relativePath, checked.text];
    }

    const fw = inspectStagedContentFirewalls({
      auth,
      spaceId: space.id,
      getLeakFirewallForAuth: deps.getLeakFirewallForAuth,
      getLeakFirewallForSpace: deps.getLeakFirewallForSpace,
      texts: firewallTexts,
    });
    if (!fw.clean) {
      return failStage(422, "SecretLeakBlocked", `SecretLeakBlocked: staged remote original '${slotReq.relativePath}' blocked by OutboundLeakFirewall`, fw.findings);
    }

    const mountRef = `node:${storageNode.id}`;
    sources.push({
      slot: slotReq.slot,
      relativePath: slotReq.relativePath,
      canonicalPath: `remote_node:${storageNode.id}:${slotReq.relativePath}`,
      mountCanonical: `remote_node:${storageNode.id}`,
      mountRef,
      storageNodeId: storageNode.id,
      bytes: fetched.bytes,
      sha256: fetched.sha256,
    });
    wireFiles.push({
      slot: slotReq.slot,
      relativePath: slotReq.relativePath,
      mountRef,
      bytes: fetched.bytes,
      sha256: fetched.sha256,
      content: wireContent,
      ...(wireEncoding ? { encoding: wireEncoding } : {}),
    });
  }

  let writeBackSpec: StagedLeaseWriteBackSpec | undefined;
  if (writeBack) {
    const anchor = sources[0]!;
    if (writeBack.mode === "replace_source") {
      writeBackSpec = {
        mode: "replace_source",
        targetRelativePath: anchor.relativePath,
        mountRef: anchor.mountRef,
        expectedTargetExisted: true,
        expectedTargetSha256: anchor.sha256,
        expectedTargetBytes: anchor.bytes,
      };
    } else {
      writeBackSpec = {
        mode: "create_derived_artifact",
        targetRelativePath: derivedTargetRel!,
        mountRef: anchor.mountRef,
        expectedTargetExisted: Boolean(writeBack.expectedTargetSha256),
        expectedTargetSha256: writeBack.expectedTargetSha256 ?? null,
        expectedTargetBytes: null,
      };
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
      sourceOrigin: { kind: "storage_node", storageNodeId: primaryStorageNode.id },
      sources,
      wireFiles,
      sanitizedUserPayload,
      publicSources: toPublicSources(sources),
      ...(writeBackSpec ? { writeBack: writeBackSpec, publicWriteBack: toPublicWriteBack(writeBackSpec) } : {}),
    },
  };
}

function redactPayloadValue(val: unknown, redactor: OutputRedactor, depth = 0): unknown {
  if (depth > 32) return val;
  if (typeof val === "string") return redactor.redactText(val);
  if (Array.isArray(val)) return val.map((item) => redactPayloadValue(item, redactor, depth + 1));
  if (val && typeof val === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) out[k] = redactPayloadValue(v, redactor, depth + 1);
    return out;
  }
  return val;
}

export type GovernedSpaceNodeDispatchOutcome =
  | { ok: true; status: 201; body: Record<string, unknown>; leaseId: string }
  | { ok: false; status: 400 | 403 | 404 | 409 | 422 | 503; body: Record<string, unknown> };

/**
 * Shared governed cross-node dispatch pipeline invoked by both `POST /api/spaces/:id/nodes/dispatch`
 * and S2 / MCP `node_dispatch` (including post-2PC human fiber resume).
 */
export async function executeGovernedSpaceNodeDispatch(params: {
  deps: GovernedNodeDispatchDeps;
  auth: DaemonAuthContext;
  space: Space;
  request: NodeDispatchTaskBody;
}): Promise<GovernedSpaceNodeDispatchOutcome> {
  const { deps, auth, space, request } = params;
  const rawOp = typeof request.payload.operation === "string" ? request.payload.operation : "";
  if (RESERVED_INTERNAL_STORAGE_TASK_KINDS.has(request.taskKind) || RESERVED_INTERNAL_STORAGE_TASK_KINDS.has(rawOp)) {
    return {
      ok: false,
      status: 403,
      body: {
        error: "ReservedInternalTaskKind",
        message: "ReservedInternalTaskKind: storage-node versioned fetch/write-back operations are strictly Primary-mediated via spaceInput and /adopt",
      },
    };
  }

  if (SPACE_INPUT_PAYLOAD_KEY in request.payload && request.payload[SPACE_INPUT_PAYLOAD_KEY] !== undefined && !isUnrestrictedHuman(auth)) {
    return {
      ok: false,
      status: 403,
      body: {
        error: "SovereignGateDenied",
        message: "SovereignGateDenied: staging primary Space originals to another device requires unrestricted human authority with an explicit version pin",
      },
    };
  }

  const node = deps.store.nodes.getNode(request.nodeId);
  if (!node) return { ok: false, status: 404, body: { error: "NodeNotFound" } };
  if (node.status !== "active") return { ok: false, status: 409, body: { error: "NodeNotActive", status: node.status } };
  if (!node.allowedSpaceIds.includes(space.id)) return { ok: false, status: 403, body: { error: "NodeNotAuthorizedForSpace" } };

  if (request.effectClass === "irreversible" || request.effectClass === "compensatable") {
    return {
      ok: false,
      status: 403,
      body: {
        error: "NodeEffectCeilingExceeded",
        message: "Remote Execution Nodes are capped at 'reversible'; irreversible actions must return to primary Ring-0 2PC",
      },
    };
  }
  if (node.capCeiling.maxEffectClass === "pure_read" && request.effectClass !== "pure_read") {
    return { ok: false, status: 403, body: { error: "NodeEffectCeilingExceeded", maxEffectClass: "pure_read" } };
  }

  const serializedInput = JSON.stringify(request.payload);
  const leakVerdict = deps.getLeakFirewallForAuth(auth).inspect(serializedInput);
  if (leakVerdict.action === "block") {
    return {
      ok: false,
      status: 422,
      body: { error: "SecretLeakBlocked", message: "Remote Node task input blocked by OutboundLeakFirewall", findings: leakVerdict.findings },
    };
  }

  const localOnlyPolicy =
    SPACE_INPUT_PAYLOAD_KEY in request.payload && request.payload[SPACE_INPUT_PAYLOAD_KEY] !== undefined
      ? loadSpaceLocalOnlyPolicy(deps.envelopeStore, space)
      : null;
  const localOnlyPaths = localOnlyPolicy?.localOnlyPaths ?? [];

  const stagedPrep = hasRemoteStorageSourceInput(request.payload)
    ? await prepareRemoteStorageStagedInput({
        deps,
        auth,
        space,
        taskKind: request.taskKind,
        effectClass: request.effectClass,
        payload: request.payload,
        targetNodeId: node.id,
        localOnlyPaths,
      })
    : prepareStagedSpaceTaskInput({
        auth,
        space,
        taskKind: request.taskKind,
        effectClass: request.effectClass,
        payload: request.payload,
        secretsDir: deps.kekManager.secretsDir,
        kernelDir: deps.kernel.dir,
        targetNodeId: node.id,
        localOnlyPaths,
        getLeakFirewallForAuth: deps.getLeakFirewallForAuth,
        getLeakFirewallForSpace: deps.getLeakFirewallForSpace,
      });
  if (!stagedPrep.ok) {
    return {
      ok: false,
      status: stagedPrep.status,
      body: { error: stagedPrep.code, message: stagedPrep.error, ...(stagedPrep.findings ? { findings: stagedPrep.findings } : {}) },
    };
  }
  const staged = stagedPrep.staged;

  const epoch = deps.kernel.getAuthorityEpoch();
  if (request.reassignLeaseId) {
    const prevLease = deps.store.nodes.getLease(request.reassignLeaseId);
    if (prevLease && prevLease.spaceId === space.id && (prevLease.status === "leased" || prevLease.status === "running")) {
      deps.store.nodes.updateLeaseProgress(prevLease.leaseId, { status: "fenced_revoked" });
      const prevNode = deps.store.nodes.getNode(prevLease.nodeId);
      if (prevNode) await deps.nodeHub.pushRevokeLease(prevNode, prevLease, epoch, "ReassignedToHigherFencingToken");
      deps.store.emitEvent({
        type: "node.lease_revoked",
        spaceId: space.id,
        entityId: prevLease.leaseId,
        authorityEpoch: epoch,
        payload: { nodeId: prevLease.nodeId, fencingToken: prevLease.fencingToken, reason: "Reassigned" },
      });
    }
  }

  const fencingToken = deps.kernel.nextFencingToken();
  const bootNow = deps.kernel.clock.bootNowMs();
  const leaseTtlMs = Math.min(request.leaseTtlMs, node.capCeiling.maxRuntimeMs);
  const parentCap: CapToken = {
    id: `cap_space_${crypto.randomUUID().slice(0, 10)}`,
    issuer: "daemon-port",
    subject: `space:${space.id}`,
    compartment: space.compartmentId,
    allowedActions: [
      { right: "Commit", target: `space:${space.id}`, purpose: "node_task_lease", worldScope: "real" },
      { right: "ReadPlain", target: `space:${space.id}`, purpose: "node_task_lease", worldScope: "real" },
    ],
    issuedEpoch: epoch,
    execExpiresBootMs: bootNow + 300_000,
    kekExpiresBootMs: bootNow + 300_000,
    worldScope: "real",
    maxDisclosureBits: 32,
  };
  const attenuatedCap = attenuateCap(parentCap, {
    id: `cap_node_${crypto.randomUUID().slice(0, 10)}`,
    issuer: "daemon-port",
    subject: `node:${node.id}`,
    compartment: space.compartmentId,
    allowedActions: [{ right: "Commit", target: `space:${space.id}`, purpose: "node_task_lease", worldScope: "real" }],
    issuedEpoch: epoch,
    execExpiresBootMs: bootNow + leaseTtlMs,
    kekExpiresBootMs: bootNow + leaseTtlMs,
    worldScope: "real",
    maxDisclosureBits: 16,
  });

  const leaseExpiresAtMs = deps.nowMs() + leaseTtlMs;
  const lease = deps.store.nodes.createLease({
    nodeId: node.id,
    spaceId: space.id,
    compartmentId: space.compartmentId,
    fencingToken,
    authorityEpoch: epoch,
    attenuatedCap,
    leaseExpiresAtMs,
  });

  const cleanPayload = redactPayloadValue(
    staged ? staged.sanitizedUserPayload : request.payload,
    deps.getRedactorForAuth(auth),
  ) as Record<string, unknown>;
  if (staged) {
    saveStagedLeaseInputBinding(deps.envelopeStore, {
      version: 1,
      leaseId: lease.leaseId,
      nodeId: node.id,
      spaceId: space.id,
      compartmentId: space.compartmentId,
      fencingToken,
      authorityEpoch: epoch,
      taskKind: staged.taskKind,
      inputMode: "staged_space_version",
      sourceOrigin: staged.sourceOrigin,
      sources: staged.sources,
      ...(staged.writeBack ? { writeBack: staged.writeBack } : {}),
      stagedAtMs: deps.nowMs(),
    });
    cleanPayload[STAGED_SPACE_INPUTS_PAYLOAD_KEY] = buildStagedInputsWireEnvelope({
      spaceId: space.id,
      leaseId: lease.leaseId,
      fencingToken,
      authorityEpoch: epoch,
      wireFiles: staged.wireFiles,
    });
  }

  let delivered: Awaited<ReturnType<typeof deps.nodeHub.dispatchTask>>;
  try {
    delivered = await deps.nodeHub.dispatchTask({
      node,
      lease,
      taskPayload: {
        leaseId: lease.leaseId,
        spaceId: space.id,
        taskKind: request.taskKind,
        effectClass: request.effectClass,
        payload: cleanPayload,
        leaseExpiresAtMs,
        maxRuntimeMs: leaseTtlMs,
      },
    });
  } catch (err) {
    if (staged) {
      deps.store.nodes.updateLeaseProgress(lease.leaseId, { status: "fenced_revoked" });
      deleteStagedLeaseInputBinding(deps.dataDir, lease.compartmentId, lease.leaseId);
    }
    throw err;
  }

  deps.store.emitEvent({
    type: "node.lease_dispatched",
    spaceId: space.id,
    entityId: lease.leaseId,
    authorityEpoch: epoch,
    payload: {
      nodeId: node.id,
      fencingToken,
      delivery: delivered.delivery,
      effectClass: request.effectClass,
      ...(staged ? { inputMode: "staged_space_version" } : {}),
    },
  });

  const { attenuatedCap: _omitCap, ...publicLease } = lease;
  return {
    ok: true,
    status: 201,
    leaseId: lease.leaseId,
    body: {
      lease: publicLease,
      delivery: delivered.delivery,
      ...(staged
        ? {
            stagedInput: {
              inputMode: "staged_space_version",
              ...(staged.sourceOrigin.kind === "storage_node" ? { sourceOrigin: staged.sourceOrigin } : {}),
              sources: staged.publicSources,
              ...(staged.publicWriteBack ? { writeBack: staged.publicWriteBack } : {}),
            },
          }
        : {}),
    },
  };
}

export async function waitForDispatchedNodeLeaseResult(params: {
  deps: Pick<StagedNodeAdoptionDeps, "envelopeStore" | "store">;
  space: Space;
  leaseId: string;
  waitMs: number;
}): Promise<{
  settled: boolean;
  status: string;
  result?: unknown;
}> {
  const deadline = Date.now() + Math.max(0, Math.min(30_000, params.waitMs));
  for (;;) {
    const cur = params.deps.store.nodes.getLease(params.leaseId);
    if (!cur) return { settled: true, status: "not_found" };
    if (cur.status === "completed" || cur.status === "failed" || cur.status === "fenced_revoked" || cur.status === "expired") {
      const result = cur.artifactRelPath
        ? params.deps.envelopeStore.loadCompartmentArtifact(params.space.compartmentId, "nodes", cur.leaseId)
        : undefined;
      return { settled: true, status: cur.status, ...(result !== undefined ? { result } : {}) };
    }
    if (Date.now() >= deadline) return { settled: false, status: cur.status };
    await sleepMs(STORAGE_POLL_INTERVAL_MS);
  }
}
