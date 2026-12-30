import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { ExecutionNode, Space } from "../../../../packages/contracts/src/index.ts";
import { capAllows, type ActionDescriptor, type CapToken } from "../../../../packages/kernel/src/index.ts";
import {
  canonicalizeBestEffort,
  PlainFolderPort,
  PreStateMismatchError,
  type CompartmentEnvelopeStore,
} from "../../../../packages/ports/src/index.ts";
import { secureDeleteFile } from "../../../../packages/secrets/src/index.ts";
import { nodePortId, registerExecutionNodePort } from "../connectors/node-hub.ts";
import { deriveActorId, isUnrestrictedHuman } from "../routes/helpers.ts";
import { isSpaceCompartmentShredded } from "../runtime/basis.ts";
import type { DaemonAuthContext } from "../types.ts";
import {
  checkLiveSourceVersion,
  inspectStagedContentFirewalls,
  isPlainObject,
  loadStagedLeaseInputBinding,
  SHA256_HEX_RX,
  Sha256PinSchema,
  type StagedLeaseInputBinding,
} from "./node-staged-inputs.ts";
import { verifyArtifactIntegrityFields, verifyTransformArtifactProposal } from "./node-staged-verification.ts";
import {
  decodeLosslessUtf8Checked,
  DEFAULT_STORAGE_TIMEOUT_MS,
  dispatchInternalStorageLeaseAndWait,
  type StagedNodeAdoptionDeps,
} from "./node-storage-handoff.ts";

export {
  executeGovernedSpaceNodeDispatch,
  prepareRemoteStorageStagedInput,
  waitForDispatchedNodeLeaseResult,
  type GovernedNodeDispatchDeps,
  type GovernedSpaceNodeDispatchOutcome,
  type StagedNodeAdoptionDeps,
} from "./node-storage-handoff.ts";

export const STAGED_ADOPTION_ARTIFACT_SUFFIX = ".adoption" as const;

export const AdoptNodeLeaseBodySchema = z
  .object({
    expectedResultDigestSha256: Sha256PinSchema.optional(),
    expectedSourceSha256: Sha256PinSchema.optional(),
    expectedProposedSha256: Sha256PinSchema.optional(),
    storageTimeoutMs: z.number().int().min(500).max(30_000).optional(),
  })
  .strict();

export type AdoptNodeLeaseBody = z.infer<typeof AdoptNodeLeaseBodySchema>;

const StagedAdoptionReceiptSchema = z
  .object({
    version: z.literal(1),
    status: z.enum(["adopted", "outcome_unknown"]),
    leaseId: z.string().min(1).max(128),
    nodeId: z.string().min(1).max(128),
    spaceId: z.string().min(1).max(128),
    compartmentId: z.string().min(1).max(128),
    storageKind: z.enum(["space_mount", "storage_node"]),
    storageNodeId: z.string().min(1).max(128).optional(),
    writeBackMode: z.enum(["replace_source", "create_derived_artifact"]),
    targetRelativePath: z.string().min(1).max(4096),
    mountRef: z.string().min(1).max(160),
    sourceSha256: z.string().regex(SHA256_HEX_RX),
    preExisted: z.boolean(),
    preHash: z.string().min(1).max(128).nullable(),
    postHash: z.string().regex(SHA256_HEX_RX),
    postBytes: z.number().int().nonnegative(),
    kernelEffectId: z.string().min(1).max(160),
    writeLeaseId: z.string().min(1).max(128).optional(),
    adoptedAtMs: z.number().int().nonnegative(),
    adoptedByPrincipal: z.string().min(1).max(160),
  })
  .strict();

export type StagedAdoptionReceipt = z.infer<typeof StagedAdoptionReceiptSchema>;

export type AdoptLeaseOutcome =
  | { ok: true; status: 200; body: Record<string, unknown> }
  | { ok: false; status: 400 | 403 | 404 | 409 | 410 | 422 | 502 | 503; body: Record<string, unknown> };

const adoptionsInFlight = new Set<string>();

export function getStagedAdoptionArtifactId(leaseId: string): string {
  return `${leaseId}${STAGED_ADOPTION_ARTIFACT_SUFFIX}`;
}

export function getStagedAdoptionFilePath(dataDir: string, compartmentId: string, leaseId: string): string {
  return path.join(path.resolve(dataDir), "artifacts", compartmentId, "nodes", `${getStagedAdoptionArtifactId(leaseId)}.enc.json`);
}

export function saveStagedAdoptionReceipt(
  envelopeStore: CompartmentEnvelopeStore,
  receipt: StagedAdoptionReceipt,
): string {
  const valid = StagedAdoptionReceiptSchema.parse(receipt);
  return envelopeStore.saveCompartmentArtifact(
    valid.compartmentId,
    "nodes",
    getStagedAdoptionArtifactId(valid.leaseId),
    valid,
    valid.adoptedAtMs,
  );
}

export function deleteStagedAdoptionReceipt(dataDir: string, compartmentId: string, leaseId: string): boolean {
  const filePath = getStagedAdoptionFilePath(dataDir, compartmentId, leaseId);
  if (!fs.existsSync(filePath)) return false;
  secureDeleteFile(filePath);
  return true;
}

export function loadStagedAdoptionReceipt(
  envelopeStore: CompartmentEnvelopeStore,
  compartmentId: string,
  leaseId: string,
): { exists: false } | { exists: true; ok: true; receipt: StagedAdoptionReceipt } | { exists: true; ok: false; error: string } {
  const artifactId = getStagedAdoptionArtifactId(leaseId);
  const filePath = path.join(envelopeStore.artifactsRoot, compartmentId, "nodes", `${artifactId}.enc.json`);
  if (!fs.existsSync(filePath)) return { exists: false };
  try {
    const raw = envelopeStore.loadCompartmentArtifact<unknown>(compartmentId, "nodes", artifactId);
    const parsed = StagedAdoptionReceiptSchema.safeParse(raw);
    if (!parsed.success) return { exists: true, ok: false, error: "StagedAdoptionReceipt failed schema validation" };
    return { exists: true, ok: true, receipt: parsed.data };
  } catch (err) {
    return { exists: true, ok: false, error: err instanceof Error ? err.message : "Failed to load adoption receipt" };
  }
}

function failAdopt(
  status: 400 | 403 | 404 | 409 | 410 | 422 | 502 | 503,
  error: string,
  message: string,
  extra?: Record<string, unknown>,
): AdoptLeaseOutcome {
  return { ok: false, status, body: { error, message, ...(extra ?? {}) } };
}

function resolveLiveLocalMount(space: Space, mountCanonical: string): { ok: true; rawMount: string } | { ok: false; offline: boolean } {
  let matchedOffline = false;
  for (const rawMount of space.mountedFolders) {
    const rawResolved = path.resolve(rawMount);
    try {
      if (fs.realpathSync(rawResolved) === mountCanonical) return { ok: true, rawMount };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        if (rawResolved === mountCanonical || canonicalizeBestEffort(rawMount) === mountCanonical) matchedOffline = true;
      }
    }
  }
  return { ok: false, offline: matchedOffline };
}

function buildCandidateWriteContent(
  binding: StagedLeaseInputBinding,
  output: Record<string, unknown>,
): { ok: true; content: string; sha256: string; bytes: number } | { ok: false; error: string } {
  if (binding.taskKind === "transform_text_artifact") {
    const proposal = verifyTransformArtifactProposal(output.artifact as Record<string, unknown>, binding.sources[0]!);
    if (!proposal.ok) return { ok: false, error: proposal.error };
    return { ok: true, content: proposal.proposedContent, sha256: proposal.proposedSha256, bytes: proposal.proposedBytes };
  }
  const content = `${JSON.stringify(output.artifact, null, 2)}\n`;
  const checked = decodeLosslessUtf8Checked(content);
  if (!checked.ok) return { ok: false, error: "ArtifactVerificationFailed: derived artifact content exceeds size limit or contains NUL bytes" };
  return { ok: true, content, sha256: checked.sha256, bytes: checked.buf.byteLength };
}

/**
 * Governed, minimal-authority write-back adoption for a verified staged compute result.
 * Re-verifies unrestricted human authority, lease status/TTL/epoch/capability, compute node,
 * storage mount/node, live source version, target pre-state, OutboundLeakFirewall, and idempotency
 * before writing via Ring-0 2PC (`PlainFolderPort` for local mounts; `prepareExternalEffect` +
 * `dispatchExternalEffect` on `node:<storageNodeId>` for independent Storage Nodes).
 */
export async function adoptStagedNodeLeaseResult(params: {
  deps: StagedNodeAdoptionDeps;
  auth: DaemonAuthContext;
  spaceId: string;
  leaseId: string;
  body: AdoptNodeLeaseBody;
}): Promise<AdoptLeaseOutcome> {
  const { deps, auth, spaceId, leaseId, body } = params;
  if (!isUnrestrictedHuman(auth)) {
    return failAdopt(
      403,
      "SovereignGateDenied",
      "SovereignGateDenied: adopting a remote compute result into Space storage requires unrestricted human authority",
    );
  }

  const inflightKey = `${path.resolve(deps.dataDir)}:${leaseId}`;
  if (adoptionsInFlight.has(inflightKey)) {
    return failAdopt(409, "AdoptionInProgress", `AdoptionInProgress: lease '${leaseId}' adoption is already in progress`);
  }
  adoptionsInFlight.add(inflightKey);
  try {
    const space = deps.store.getSpace(spaceId);
    if (!space) return failAdopt(404, "SpaceNotFound", `SpaceNotFound: '${spaceId}'`);
    if (isSpaceCompartmentShredded(deps, space)) return failAdopt(410, "CompartmentShredded", "CompartmentShredded");
    if (space.lifecycleState === "archived") return failAdopt(409, "SpaceArchived", "SpaceArchived");

    const lease = deps.store.nodes.getLease(leaseId);
    if (!lease || lease.spaceId !== space.id) return failAdopt(404, "LeaseNotFound", `LeaseNotFound: '${leaseId}'`);

    const priorAdoption = loadStagedAdoptionReceipt(deps.envelopeStore, lease.compartmentId, lease.leaseId);
    if (priorAdoption.exists) {
      if (!priorAdoption.ok) return failAdopt(409, "AdoptionReceiptCorrupt", `AdoptionReceiptCorrupt: ${priorAdoption.error}`);
      if (priorAdoption.receipt.status === "adopted") {
        return failAdopt(409, "LeaseAlreadyAdopted", `LeaseAlreadyAdopted: lease '${leaseId}' was already adopted`, {
          adoption: priorAdoption.receipt,
        });
      }
      return failAdopt(
        409,
        "AdoptionOutcomeUnknown",
        `AdoptionOutcomeUnknown: prior write-back for lease '${leaseId}' ended with OutcomeUnknown; refusing blind retry`,
        { adoption: priorAdoption.receipt },
      );
    }

    const nowMs = deps.nowMs();
    const currentEpoch = deps.kernel.getAuthorityEpoch();
    const bootNow = deps.kernel.clock.bootNowMs();

    if (lease.status !== "completed") {
      return failAdopt(409, "LeaseNotAdoptable", `LeaseNotAdoptable: lease '${leaseId}' status is '${lease.status}'`, {
        leaseStatus: lease.status,
      });
    }
    if (nowMs > lease.leaseExpiresAtMs) {
      return failAdopt(409, "LeaseExpired", `LeaseExpired: lease '${leaseId}' expired at ${lease.leaseExpiresAtMs}`);
    }
    if (lease.authorityEpoch !== currentEpoch) {
      return failAdopt(
        409,
        "StaleAuthorityEpoch",
        `StaleAuthorityEpoch: lease authorityEpoch=${lease.authorityEpoch} does not match current epoch=${currentEpoch}`,
      );
    }
    const reqAction: ActionDescriptor = { right: "Commit", target: `space:${space.id}`, purpose: "node_task_lease", worldScope: "real" };
    if (!capAllows(lease.attenuatedCap, reqAction, bootNow, currentEpoch)) {
      return failAdopt(409, "LeaseCapabilityInvalid", `LeaseCapabilityInvalid: lease '${leaseId}' attenuated capability is no longer valid`);
    }
    if (body.expectedResultDigestSha256 && lease.resultDigestSha256 !== body.expectedResultDigestSha256) {
      return failAdopt(409, "ResultDigestMismatch", "ResultDigestMismatch: lease resultDigestSha256 does not match expectedResultDigestSha256");
    }

    const computeNode = deps.store.nodes.getNode(lease.nodeId);
    if (!computeNode || computeNode.status !== "active" || !computeNode.allowedSpaceIds.includes(space.id)) {
      return failAdopt(
        409,
        "ComputeNodeRevokedOrUnauthorized",
        `ComputeNodeRevokedOrUnauthorized: compute node '${lease.nodeId}' is no longer active/authorized for space '${space.id}'`,
      );
    }

    const loadedBinding = loadStagedLeaseInputBinding(deps.envelopeStore, lease.compartmentId, lease.leaseId);
    if (!loadedBinding.exists) return failAdopt(409, "LeaseNotStaged", `LeaseNotStaged: lease '${leaseId}' has no staged Space input binding`);
    if (!loadedBinding.ok) return failAdopt(409, "StagedBindingCorrupt", `StagedBindingCorrupt: ${loadedBinding.error}`);

    const binding = loadedBinding.binding;
    if (
      binding.leaseId !== lease.leaseId ||
      binding.nodeId !== computeNode.id ||
      binding.spaceId !== space.id ||
      binding.compartmentId !== lease.compartmentId ||
      binding.fencingToken !== lease.fencingToken ||
      binding.authorityEpoch !== currentEpoch
    ) {
      return failAdopt(409, "StagedBindingCorrupt", "StagedBindingCorrupt: input binding no longer matches lease authority");
    }
    if (!binding.writeBack) {
      return failAdopt(
        403,
        "WriteBackNotAuthorized",
        `WriteBackNotAuthorized: lease '${leaseId}' was dispatched as read-only without explicit writeBack authorization`,
      );
    }
    if (body.expectedSourceSha256 && binding.sources[0]!.sha256 !== body.expectedSourceSha256) {
      return failAdopt(409, "SourceVersionMismatch", "SourceVersionMismatch: bound source sha256 does not match expectedSourceSha256");
    }

    if (!lease.artifactRelPath) {
      return failAdopt(409, "LeaseResultUnavailable", `LeaseResultUnavailable: lease '${leaseId}' has no stored result artifact`);
    }
    const storedResult = deps.envelopeStore.loadCompartmentArtifact<Record<string, unknown>>(space.compartmentId, "nodes", lease.leaseId);
    if (!isPlainObject(storedResult) || storedResult.ok !== true || !isPlainObject(storedResult.output)) {
      return failAdopt(409, "LeaseResultUnavailable", `LeaseResultUnavailable: lease '${leaseId}' did not complete with an adoptable output`);
    }
    const out = storedResult.output;
    if (out.taskKind !== binding.taskKind || out.inputMode !== "staged_space_version") {
      return failAdopt(409, "ArtifactVerificationFailed", "ArtifactVerificationFailed: stored output taskKind/inputMode mismatch");
    }
    const integrity = verifyArtifactIntegrityFields(out, computeNode.id);
    if (!integrity.ok) return failAdopt(409, "ArtifactVerificationFailed", integrity.error);

    const reportedSources = out.sourceFiles;
    if (!Array.isArray(reportedSources) || reportedSources.length !== binding.sources.length) {
      return failAdopt(409, "SourceVersionMismatch", "SourceVersionMismatch: stored output sourceFiles count mismatch");
    }
    for (let i = 0; i < binding.sources.length; i++) {
      const exp = binding.sources[i]!;
      const act = reportedSources[i];
      if (!isPlainObject(act) || act.relativePath !== exp.relativePath || act.bytes !== exp.bytes || act.sha256 !== exp.sha256) {
        return failAdopt(409, "SourceVersionMismatch", `SourceVersionMismatch: stored output sourceFiles[${i}] mismatch`);
      }
    }

    const candidate = buildCandidateWriteContent(binding, out);
    if (!candidate.ok) return failAdopt(409, "ArtifactVerificationFailed", candidate.error);
    if (body.expectedProposedSha256 && candidate.sha256 !== body.expectedProposedSha256) {
      return failAdopt(409, "ProposedContentMismatch", "ProposedContentMismatch: candidate content digest does not match expectedProposedSha256");
    }

    const fw = inspectStagedContentFirewalls({
      auth,
      spaceId: space.id,
      getLeakFirewallForAuth: deps.getLeakFirewallForAuth,
      getLeakFirewallForSpace: deps.getLeakFirewallForSpace,
      texts: [binding.writeBack.targetRelativePath, candidate.content],
    });
    if (!fw.clean) {
      return failAdopt(422, "SecretLeakBlocked", "SecretLeakBlocked: adoptable write-back payload blocked by OutboundLeakFirewall", {
        findings: fw.findings,
      });
    }

    const storageOrigin = binding.sourceOrigin ?? { kind: "space_mount" as const };
    if (storageOrigin.kind === "space_mount") {
      return adoptToLocalSpaceMount({ deps, auth, space, computeNode, binding, candidate, nowMs });
    }
    return await adoptToRemoteStorageNode({
      deps,
      auth,
      space,
      computeNode,
      storageNodeId: storageOrigin.storageNodeId,
      binding,
      candidate,
      currentEpoch,
      storageTimeoutMs: body.storageTimeoutMs ?? DEFAULT_STORAGE_TIMEOUT_MS,
    });
  } finally {
    adoptionsInFlight.delete(inflightKey);
  }
}

function adoptToLocalSpaceMount(params: {
  deps: StagedNodeAdoptionDeps;
  auth: DaemonAuthContext;
  space: Space;
  computeNode: ExecutionNode;
  binding: StagedLeaseInputBinding;
  candidate: { content: string; sha256: string; bytes: number };
  nowMs: number;
}): AdoptLeaseOutcome {
  const { deps, auth, space, computeNode, binding, candidate, nowMs } = params;
  const wb = binding.writeBack!;

  const observed = binding.sources.map((source) =>
    checkLiveSourceVersion({ space, source, secretsDir: deps.kekManager.secretsDir, kernelDir: deps.kernel.dir }),
  );
  if (observed.some((o) => o.status === "storage_root_offline")) {
    return failAdopt(503, "StorageRootOffline", "StorageRootOffline: mounted storage root is offline; refusing write-back", { observedSources: observed });
  }
  if (observed.some((o) => o.status !== "current")) {
    return failAdopt(
      409,
      "StaleSourceVersion",
      "StaleSourceVersion: Space original changed or became unavailable before adoption; manual edits preserved",
      { observedSources: observed },
    );
  }

  if (!wb.mountCanonical || !wb.targetCanonicalPath) {
    return failAdopt(409, "StagedBindingCorrupt", "StagedBindingCorrupt: local write-back binding missing canonical paths");
  }
  const liveMount = resolveLiveLocalMount(space, wb.mountCanonical);
  if (!liveMount.ok) {
    return liveMount.offline
      ? failAdopt(503, "StorageRootOffline", "StorageRootOffline: target Space mount is offline")
      : failAdopt(409, "SourceUnmounted", "SourceUnmounted: target Space mount is no longer mounted");
  }

  try {
    deps.kernel.getActiveKekBuffer(space.compartmentId);
  } catch (err) {
    return failAdopt(503, "KekUnavailable", err instanceof Error ? err.message : "KekUnavailable");
  }

  const port = new PlainFolderPort({
    kernel: deps.kernel,
    spaceId: space.id,
    compartmentId: space.compartmentId,
    mountedFolders: [liveMount.rawMount],
    secretsDir: deps.kekManager.secretsDir,
    nowMs: deps.nowMs,
  });

  let writeRes: ReturnType<PlainFolderPort["writeFile"]>;
  try {
    writeRes = port.writeFile(wb.targetCanonicalPath, candidate.content, {
      createParents: true,
      declaredClass: "reversible",
      authorizedByHuman: true,
      expectedPreState: { existed: wb.expectedTargetExisted, sha256: wb.expectedTargetSha256 },
    });
  } catch (err) {
    if (err instanceof PreStateMismatchError) {
      return failAdopt(409, "PreStateMismatch", `PreStateMismatch: target '${wb.targetRelativePath}' changed since staging; manual edits preserved`);
    }
    const msg = err instanceof Error ? err.message : "WriteBackFailed";
    if (msg.includes("SensitivePathDenied") || msg.includes("SymlinkEscapeDenied") || msg.includes("PathOutsideMount")) {
      return failAdopt(403, "WriteBackPathDenied", msg);
    }
    return failAdopt(409, "WriteBackFailed", msg);
  }

  if (writeRes.state === "OutcomeUnknown") {
    const receipt: StagedAdoptionReceipt = {
      version: 1,
      status: "outcome_unknown",
      leaseId: binding.leaseId,
      nodeId: computeNode.id,
      spaceId: space.id,
      compartmentId: space.compartmentId,
      storageKind: "space_mount",
      writeBackMode: wb.mode,
      targetRelativePath: wb.targetRelativePath,
      mountRef: wb.mountRef,
      sourceSha256: binding.sources[0]!.sha256,
      preExisted: wb.expectedTargetExisted,
      preHash: wb.expectedTargetSha256,
      postHash: candidate.sha256,
      postBytes: candidate.bytes,
      kernelEffectId: writeRes.effectId,
      adoptedAtMs: nowMs,
      adoptedByPrincipal: deriveActorId(auth),
    };
    saveStagedAdoptionReceipt(deps.envelopeStore, receipt);
    return failAdopt(502, "AdoptionOutcomeUnknown", "AdoptionOutcomeUnknown: Ring-0 file commit ended with OutcomeUnknown", {
      effectId: writeRes.effectId,
      effectState: writeRes.state,
      adoption: receipt,
    });
  }

  if (writeRes.state !== "Confirmed") {
    return failAdopt(
      409,
      "PreStateMismatch",
      `PreStateMismatch: Ring-0 file write did not confirm (state=${writeRes.state}, detail=${writeRes.outcomeDetail ?? "conflict"})`,
      { effectId: writeRes.effectId, effectState: writeRes.state },
    );
  }

  const receipt: StagedAdoptionReceipt = {
    version: 1,
    status: "adopted",
    leaseId: binding.leaseId,
    nodeId: computeNode.id,
    spaceId: space.id,
    compartmentId: space.compartmentId,
    storageKind: "space_mount",
    writeBackMode: wb.mode,
    targetRelativePath: wb.targetRelativePath,
    mountRef: wb.mountRef,
    sourceSha256: binding.sources[0]!.sha256,
    preExisted: writeRes.originalExisted,
    preHash: writeRes.originalExisted ? writeRes.preHash : null,
    postHash: writeRes.postHash,
    postBytes: candidate.bytes,
    kernelEffectId: writeRes.effectId,
    adoptedAtMs: nowMs,
    adoptedByPrincipal: deriveActorId(auth),
  };
  saveStagedAdoptionReceipt(deps.envelopeStore, receipt);

  deps.store.emitEvent({
    type: "effect.dispatched",
    spaceId: space.id,
    entityId: writeRes.effectId,
    authorityEpoch: deps.kernel.getAuthorityEpoch(),
    payload: {
      state: writeRes.state,
      targetPath: writeRes.targetPath,
      preHash: writeRes.preHash,
      postHash: writeRes.postHash,
      leaseId: binding.leaseId,
      adoptedFromNodeId: computeNode.id,
      storageKind: "space_mount",
      writeBackMode: wb.mode,
    },
  });

  return {
    ok: true,
    status: 200,
    body: {
      ok: true,
      adoption: receipt,
      effect: {
        effectId: writeRes.effectId,
        state: writeRes.state,
        effectiveClass: writeRes.effectiveClass,
        preHash: writeRes.preHash,
        postHash: writeRes.postHash,
        targetRelativePath: wb.targetRelativePath,
        undoable: true,
      },
    },
  };
}

async function adoptToRemoteStorageNode(params: {
  deps: StagedNodeAdoptionDeps;
  auth: DaemonAuthContext;
  space: Space;
  computeNode: ExecutionNode;
  storageNodeId: string;
  binding: StagedLeaseInputBinding;
  candidate: { content: string; sha256: string; bytes: number };
  currentEpoch: number;
  storageTimeoutMs: number;
}): Promise<AdoptLeaseOutcome> {
  const { deps, auth, space, computeNode, storageNodeId, binding, candidate, currentEpoch, storageTimeoutMs } = params;
  const wb = binding.writeBack!;
  const src = binding.sources[0]!;

  const storageNode = deps.store.nodes.getNode(storageNodeId);
  if (!storageNode || storageNode.status !== "active" || !storageNode.allowedSpaceIds.includes(space.id)) {
    return failAdopt(
      409,
      "StorageNodeRevokedOrUnauthorized",
      `StorageNodeRevokedOrUnauthorized: storage node '${storageNodeId}' is revoked or unauthorized for space '${space.id}'`,
    );
  }
  if (storageNode.capCeiling.maxEffectClass !== "reversible") {
    return failAdopt(
      403,
      "StorageNodeWriteBackCeilingExceeded",
      `StorageNodeWriteBackCeilingExceeded: storage node '${storageNodeId}' does not permit reversible write-back`,
    );
  }
  if (storageNode.transportMode === "direct_private" && !deps.nodeHub.isDirectNodeConnected(storageNode.id)) {
    return failAdopt(503, "StorageNodeOffline", `StorageNodeOffline: storage node '${storageNode.id}' is disconnected`);
  }

  for (const boundSource of binding.sources) {
    const sourceNodeId = boundSource.storageNodeId ?? storageNode.id;
    const sourceNode = sourceNodeId === storageNode.id ? storageNode : deps.store.nodes.getNode(sourceNodeId);
    if (!sourceNode || sourceNode.status !== "active" || !sourceNode.allowedSpaceIds.includes(space.id)) {
      return failAdopt(
        409,
        "StorageNodeRevokedOrUnauthorized",
        `StorageNodeRevokedOrUnauthorized: storage node '${sourceNodeId}' is revoked or unauthorized for space '${space.id}'`,
      );
    }
    if (sourceNode.transportMode === "direct_private" && !deps.nodeHub.isDirectNodeConnected(sourceNode.id)) {
      return failAdopt(503, "StorageNodeOffline", `StorageNodeOffline: storage node '${sourceNode.id}' is disconnected`);
    }
    const preCheckSource = await dispatchInternalStorageLeaseAndWait({
      deps,
      space,
      storageNode: sourceNode,
      taskKind: "fetch_versioned_source",
      effectClass: "pure_read",
      payload: { path: boundSource.relativePath, expectedSha256: boundSource.sha256, metadataOnly: true, requireUtf8: false },
      timeoutMs: storageTimeoutMs,
    });
    if (!preCheckSource.ok) {
      if (preCheckSource.kind === "offline" || preCheckSource.kind === "timeout_or_dropped") {
        return failAdopt(503, "StorageNodeOffline", preCheckSource.error);
      }
      return failAdopt(
        409,
        "StaleSourceVersion",
        `StaleSourceVersion: storage node original '${boundSource.relativePath}' changed or vanished before adoption (${preCheckSource.error}); manual edits preserved`,
      );
    }
    if (preCheckSource.artifact.sha256 !== boundSource.sha256 || preCheckSource.artifact.relativePath !== boundSource.relativePath) {
      return failAdopt(409, "StaleSourceVersion", "StaleSourceVersion: storage node pre-flight digest mismatch");
    }
  }

  if (wb.mode === "create_derived_artifact" && wb.targetRelativePath !== src.relativePath) {
    const preCheckTarget = await dispatchInternalStorageLeaseAndWait({
      deps,
      space,
      storageNode,
      taskKind: "fetch_versioned_source",
      effectClass: "pure_read",
      payload: {
        path: wb.targetRelativePath,
        metadataOnly: true,
        requireUtf8: false,
        ...(wb.expectedTargetExisted && wb.expectedTargetSha256 ? { expectedSha256: wb.expectedTargetSha256 } : {}),
      },
      timeoutMs: storageTimeoutMs,
    });
    if (!wb.expectedTargetExisted) {
      if (preCheckTarget.ok) {
        return failAdopt(
          409,
          "PreStateMismatch",
          `PreStateMismatch: derived target '${wb.targetRelativePath}' already exists on storage node '${storageNode.id}'; manual edits preserved`,
        );
      }
      if (preCheckTarget.kind === "offline" || preCheckTarget.kind === "timeout_or_dropped") {
        return failAdopt(503, "StorageNodeOffline", preCheckTarget.error);
      }
      if (!preCheckTarget.error.includes("ArtifactFileNotFound")) {
        return failAdopt(409, "PreStateMismatch", `PreStateMismatch: unable to verify absence of '${wb.targetRelativePath}': ${preCheckTarget.error}`);
      }
    } else {
      if (!preCheckTarget.ok) {
        if (preCheckTarget.kind === "offline" || preCheckTarget.kind === "timeout_or_dropped") {
          return failAdopt(503, "StorageNodeOffline", preCheckTarget.error);
        }
        return failAdopt(409, "PreStateMismatch", `PreStateMismatch: derived target '${wb.targetRelativePath}' drifted (${preCheckTarget.error})`);
      }
      if (preCheckTarget.artifact.sha256 !== wb.expectedTargetSha256) {
        return failAdopt(409, "PreStateMismatch", `PreStateMismatch: derived target '${wb.targetRelativePath}' sha256 mismatch`);
      }
    }
  }

  if (deps.kernel.getAuthorityEpoch() !== currentEpoch) {
    return failAdopt(409, "StaleAuthorityEpoch", "StaleAuthorityEpoch: authority epoch changed during adoption pre-flight");
  }
  const freshStorage = deps.store.nodes.getNode(storageNode.id);
  const freshCompute = deps.store.nodes.getNode(computeNode.id);
  if (!freshStorage || freshStorage.status !== "active" || !freshStorage.allowedSpaceIds.includes(space.id)) {
    return failAdopt(409, "StorageNodeRevokedOrUnauthorized", "StorageNodeRevokedOrUnauthorized: storage node revoked during pre-flight");
  }
  if (!freshCompute || freshCompute.status !== "active" || !freshCompute.allowedSpaceIds.includes(space.id)) {
    return failAdopt(409, "ComputeNodeRevokedOrUnauthorized", "ComputeNodeRevokedOrUnauthorized: compute node revoked during pre-flight");
  }

  const portId = nodePortId(storageNode.id);
  try {
    deps.kernel.getPort(portId);
  } catch {
    registerExecutionNodePort(deps.kernel, storageNode.id);
  }

  const sinkId = `node:${storageNode.id}:${space.id}`;
  const effectId = `eff_nodewb_${crypto.randomUUID().slice(0, 12)}`;
  const bootNow = deps.kernel.clock.bootNowMs();
  const cap: CapToken = {
    id: `cap_nodewb_${crypto.randomUUID().slice(0, 10)}`,
    issuer: "daemon-port",
    subject: `node:${storageNode.id}`,
    compartment: space.compartmentId,
    allowedActions: [{ right: "Export", target: sinkId, purpose: "external_effect", worldScope: "real" }],
    issuedEpoch: currentEpoch,
    execExpiresBootMs: bootNow + storageTimeoutMs + 10_000,
    kekExpiresBootMs: bootNow + storageTimeoutMs + 10_000,
    worldScope: "real",
    maxDisclosureBits: 16,
  };

  let prepared: ReturnType<StagedNodeAdoptionDeps["kernel"]["prepareExternalEffect"]>;
  try {
    prepared = deps.kernel.prepareExternalEffect({
      effectId,
      portId,
      declaredClass: "reversible",
      mutexTuple: `node_wb:${storageNode.id}:${wb.targetRelativePath}`,
      sinkId,
      idempotent: false,
      probeMode: "monotonic_cursor",
      preWatermark: wb.expectedTargetSha256 ?? "absent",
      payload: {
        leaseId: binding.leaseId,
        storageNodeId: storageNode.id,
        targetRelativePath: wb.targetRelativePath,
        postSha256: candidate.sha256,
        postBytes: candidate.bytes,
      },
      cap,
      cost: { disclosure: 1 },
      authorizedByHuman: true,
    });
  } catch (err) {
    return failAdopt(409, "ExternalEffectPrepareFailed", err instanceof Error ? err.message : "ExternalEffectPrepareFailed");
  }

  const wbState: {
    writeLeaseId?: string;
    workerRejection: string | null;
    appliedArtifact: { preExisted: boolean; preSha256: string | null; postSha256: string; postBytes: number } | null;
  } = { workerRejection: null, appliedArtifact: null };

  const dispatched = await deps.kernel.dispatchExternalEffect(effectId, async () => {
    const wbCall = await dispatchInternalStorageLeaseAndWait({
      deps,
      space,
      storageNode: freshStorage,
      taskKind: "apply_versioned_writeback",
      effectClass: "reversible",
      payload: {
        targetRelativePath: wb.targetRelativePath,
        proposedContent: candidate.content,
        expectedPostSha256: candidate.sha256,
        expectedPostBytes: candidate.bytes,
        expectedPreState: {
          existed: wb.expectedTargetExisted,
          sha256: wb.expectedTargetSha256,
          ...(wb.expectedTargetBytes !== null ? { bytes: wb.expectedTargetBytes } : {}),
        },
      },
      timeoutMs: storageTimeoutMs,
    });
    wbState.writeLeaseId = wbCall.leaseId;
    if (!wbCall.ok) {
      if (wbCall.kind === "worker_error") wbState.workerRejection = wbCall.error;
      return { ok: false };
    }
    const art = wbCall.artifact;
    if (
      art.relativePath !== wb.targetRelativePath ||
      art.postSha256 !== candidate.sha256 ||
      art.postBytes !== candidate.bytes ||
      typeof art.preExisted !== "boolean"
    ) {
      return { ok: false };
    }
    wbState.appliedArtifact = {
      preExisted: art.preExisted,
      preSha256: typeof art.preSha256 === "string" ? art.preSha256 : null,
      postSha256: art.postSha256,
      postBytes: art.postBytes,
    };
    return {
      ok: true,
      witness: {
        writeLeaseId: wbCall.leaseId,
        storageNodeId: storageNode.id,
        relativePath: wb.targetRelativePath,
        preExisted: wbState.appliedArtifact.preExisted,
        preSha256: wbState.appliedArtifact.preSha256,
        postSha256: wbState.appliedArtifact.postSha256,
        postBytes: wbState.appliedArtifact.postBytes,
      },
    };
  });

  if (dispatched.state === "Confirmed" && wbState.appliedArtifact) {
    const confirmed = wbState.appliedArtifact;
    const adoptedAtMs = deps.nowMs();
    const receipt: StagedAdoptionReceipt = {
      version: 1,
      status: "adopted",
      leaseId: binding.leaseId,
      nodeId: computeNode.id,
      spaceId: space.id,
      compartmentId: space.compartmentId,
      storageKind: "storage_node",
      storageNodeId: storageNode.id,
      writeBackMode: wb.mode,
      targetRelativePath: wb.targetRelativePath,
      mountRef: wb.mountRef,
      sourceSha256: src.sha256,
      preExisted: confirmed.preExisted,
      preHash: confirmed.preSha256,
      postHash: confirmed.postSha256,
      postBytes: confirmed.postBytes,
      kernelEffectId: effectId,
      ...(wbState.writeLeaseId ? { writeLeaseId: wbState.writeLeaseId } : {}),
      adoptedAtMs,
      adoptedByPrincipal: deriveActorId(auth),
    };
    saveStagedAdoptionReceipt(deps.envelopeStore, receipt);
    deps.store.emitEvent({
      type: "effect.dispatched",
      spaceId: space.id,
      entityId: effectId,
      authorityEpoch: deps.kernel.getAuthorityEpoch(),
      payload: {
        state: dispatched.state,
        storageKind: "storage_node",
        storageNodeId: storageNode.id,
        targetRelativePath: wb.targetRelativePath,
        preHash: confirmed.preSha256,
        postHash: confirmed.postSha256,
        leaseId: binding.leaseId,
        ...(wbState.writeLeaseId ? { writeLeaseId: wbState.writeLeaseId } : {}),
        adoptedFromNodeId: computeNode.id,
        writeBackMode: wb.mode,
      },
    });
    return {
      ok: true,
      status: 200,
      body: {
        ok: true,
        adoption: receipt,
        effect: {
          effectId,
          state: dispatched.state,
          effectiveClass: prepared.effectiveClass,
          sinkId,
          ...(wbState.writeLeaseId ? { writeLeaseId: wbState.writeLeaseId } : {}),
          preHash: confirmed.preSha256,
          postHash: confirmed.postSha256,
          targetRelativePath: wb.targetRelativePath,
        },
      },
    };
  }

  if (wbState.workerRejection) {
    const isPreMismatch = wbState.workerRejection.includes("PreStateMismatch");
    return failAdopt(
      isPreMismatch ? 409 : 403,
      isPreMismatch ? "PreStateMismatch" : "StorageNodeWriteBackRejected",
      wbState.workerRejection,
      { effectId, effectState: dispatched.state, ...(wbState.writeLeaseId ? { writeLeaseId: wbState.writeLeaseId } : {}) },
    );
  }

  const unknownReceipt: StagedAdoptionReceipt = {
    version: 1,
    status: "outcome_unknown",
    leaseId: binding.leaseId,
    nodeId: computeNode.id,
    spaceId: space.id,
    compartmentId: space.compartmentId,
    storageKind: "storage_node",
    storageNodeId: storageNode.id,
    writeBackMode: wb.mode,
    targetRelativePath: wb.targetRelativePath,
    mountRef: wb.mountRef,
    sourceSha256: src.sha256,
    preExisted: wb.expectedTargetExisted,
    preHash: wb.expectedTargetSha256,
    postHash: candidate.sha256,
    postBytes: candidate.bytes,
    kernelEffectId: effectId,
    ...(wbState.writeLeaseId ? { writeLeaseId: wbState.writeLeaseId } : {}),
    adoptedAtMs: deps.nowMs(),
    adoptedByPrincipal: deriveActorId(auth),
  };
  saveStagedAdoptionReceipt(deps.envelopeStore, unknownReceipt);
  return failAdopt(
    502,
    "AdoptionOutcomeUnknown",
    `AdoptionOutcomeUnknown: remote write-back on storage node '${storageNode.id}' did not confirm before disconnect/timeout; refusing automatic retry`,
    { effectId, effectState: dispatched.state, ...(wbState.writeLeaseId ? { writeLeaseId: wbState.writeLeaseId } : {}), adoption: unknownReceipt },
  );
}
