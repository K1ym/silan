import type { ExecutionNode, Space } from "../../../../packages/contracts/src/index.ts";
import type { CompartmentEnvelopeStore } from "../../../../packages/ports/src/index.ts";
import type { StoredNodeTaskLease } from "../stores/nodes.ts";
import {
  checkLiveSourceVersion,
  isPlainObject,
  loadStagedLeaseInputBinding,
  MAX_STAGED_FILE_BYTES,
  SHA256_HEX_RX,
  sha256Hex,
  toPublicSources,
  type ObservedSourceStatus,
  type PublicStagedSourceRef,
  type SourceDriftReason,
  type StagedLeaseSourceSpec,
} from "./node-staged-inputs.ts";

export type NodeResultVerification =
  | {
      status: "verified_current";
      inputMode: "staged_space_version";
      verifiedAtMs: number;
      sources: PublicStagedSourceRef[];
    }
  | {
      status: "verified_remote_source_pending_adopt";
      inputMode: "staged_space_version";
      verifiedAtMs: number;
      storageNodeId: string;
      sources: PublicStagedSourceRef[];
    }
  | {
      status: "worker_reported_failure";
      inputMode: "staged_space_version";
      checkedAtMs: number;
      basedOnSources: PublicStagedSourceRef[];
    }
  | {
      status: "rejected_stale_source";
      code: "StaleSourceVersion";
      driftReasons: SourceDriftReason[];
      checkedAtMs: number;
      basedOnSources: PublicStagedSourceRef[];
      observedSources: ObservedSourceStatus[];
    }
  | {
      status: "rejected_source_mismatch";
      code: "SourceVersionMismatch";
      checkedAtMs: number;
      basedOnSources: PublicStagedSourceRef[];
      reportedSources: unknown;
    }
  | {
      status: "rejected_artifact_verification";
      code: "ArtifactVerificationFailed" | "StagedBindingCorrupt";
      checkedAtMs: number;
      basedOnSources?: PublicStagedSourceRef[];
    };

export type VerifyNodeResultOutcome =
  | { ok: true; verification: NodeResultVerification | null }
  | {
      ok: false;
      status: 409;
      leaseStatus: "fenced_revoked" | "failed";
      code: "StaleSourceVersion" | "SourceVersionMismatch" | "ArtifactVerificationFailed" | "StagedBindingCorrupt";
      error: string;
      driftReasons?: SourceDriftReason[];
      verification: NodeResultVerification;
    };

function rejectArtifact(
  code: "ArtifactVerificationFailed" | "StagedBindingCorrupt",
  error: string,
  checkedAtMs: number,
  basedOnSources?: PublicStagedSourceRef[],
): VerifyNodeResultOutcome {
  return {
    ok: false,
    status: 409,
    leaseStatus: "failed",
    code,
    error,
    verification: {
      status: "rejected_artifact_verification",
      code,
      checkedAtMs,
      ...(basedOnSources ? { basedOnSources } : {}),
    },
  };
}

function rejectSourceMismatch(
  error: string,
  checkedAtMs: number,
  basedOnSources: PublicStagedSourceRef[],
  reportedSources: unknown,
): VerifyNodeResultOutcome {
  return {
    ok: false,
    status: 409,
    leaseStatus: "failed",
    code: "SourceVersionMismatch",
    error,
    verification: {
      status: "rejected_source_mismatch",
      code: "SourceVersionMismatch",
      checkedAtMs,
      basedOnSources,
      reportedSources,
    },
  };
}

export function verifyArtifactIntegrityFields(
  output: Record<string, unknown>,
  expectedNodeId: string,
): { ok: true } | { ok: false; error: string } {
  if (output.producedByNodeId !== expectedNodeId) {
    return {
      ok: false,
      error: `ArtifactVerificationFailed: producedByNodeId '${String(output.producedByNodeId)}' does not match lease node '${expectedNodeId}'`,
    };
  }
  if (!isPlainObject(output.artifact)) {
    return { ok: false, error: "ArtifactVerificationFailed: missing artifact object" };
  }
  if (typeof output.artifactSha256 !== "string" || !SHA256_HEX_RX.test(output.artifactSha256)) {
    return { ok: false, error: "ArtifactVerificationFailed: missing or malformed artifactSha256" };
  }
  const recomputed = sha256Hex(JSON.stringify(output.artifact));
  if (output.artifactSha256 !== recomputed) {
    return {
      ok: false,
      error: `ArtifactVerificationFailed: artifactSha256 '${output.artifactSha256}' does not match recomputed digest '${recomputed}'`,
    };
  }
  return { ok: true };
}

export function verifyTransformArtifactProposal(
  artifact: Record<string, unknown>,
  source: StagedLeaseSourceSpec,
): { ok: true; proposedContent: string; proposedSha256: string; proposedBytes: number } | { ok: false; error: string } {
  const proposed = typeof artifact.proposedContent === "string" ? artifact.proposedContent : null;
  if (proposed === null) {
    return { ok: false, error: "ArtifactVerificationFailed: transform_text_artifact missing string proposedContent" };
  }
  const proposedBuf = Buffer.from(proposed, "utf8");
  const proposedSha = sha256Hex(proposedBuf);
  if (
    artifact.relativePath !== source.relativePath ||
    artifact.baseSha256 !== source.sha256 ||
    artifact.baseBytes !== source.bytes ||
    proposedBuf.byteLength > MAX_STAGED_FILE_BYTES ||
    proposedBuf.includes(0) ||
    artifact.proposedBytes !== proposedBuf.byteLength ||
    typeof artifact.proposedSha256 !== "string" ||
    artifact.proposedSha256 !== proposedSha
  ) {
    return {
      ok: false,
      error: "ArtifactVerificationFailed: transform_text_artifact proposedContent/digest/baseSha256 failed verification",
    };
  }
  return { ok: true, proposedContent: proposed, proposedSha256: proposedSha, proposedBytes: proposedBuf.byteLength };
}

/**
 * Verifies a remote node's `TASK_RESULT` before acceptance on Primary:
 * - For any artifact-shaped output, checks `producedByNodeId` and recomputes `artifactSha256`.
 * - For staged Space-original leases, strictly checks binding identity, `taskKind`, `inputMode`,
 *   `sourceFiles` exact `(relativePath, bytes, sha256)` match, transform proposal integrity,
 *   and live Space storage-root / storage-node version continuity.
 */
export function verifyNodeTaskResult(params: {
  envelopeStore: CompartmentEnvelopeStore;
  secretsDir: string;
  kernelDir: string;
  node: ExecutionNode;
  lease: StoredNodeTaskLease;
  space: Space;
  currentEpoch: number;
  nowMs: number;
  payload: Record<string, unknown>;
  getNode?: (nodeId: string) => ExecutionNode | undefined;
}): VerifyNodeResultOutcome {
  const { envelopeStore, secretsDir, kernelDir, node, lease, space, currentEpoch, nowMs, payload, getNode } = params;
  const loaded = loadStagedLeaseInputBinding(envelopeStore, lease.compartmentId, lease.leaseId);
  const okFlag = payload.ok !== false;

  if (!loaded.exists) {
    if (okFlag && isPlainObject(payload.output)) {
      const out = payload.output;
      if (typeof out.producedByNodeId === "string" || typeof out.artifactSha256 === "string") {
        const integrity = verifyArtifactIntegrityFields(out, node.id);
        if (!integrity.ok) return rejectArtifact("ArtifactVerificationFailed", integrity.error, nowMs);
      }
    }
    return { ok: true, verification: null };
  }

  if (!loaded.ok) {
    return rejectArtifact("StagedBindingCorrupt", `StagedBindingCorrupt: ${loaded.error}`, nowMs);
  }

  const binding = loaded.binding;
  const basedOnSources = toPublicSources(binding.sources);

  if (
    binding.leaseId !== lease.leaseId ||
    binding.nodeId !== node.id ||
    binding.spaceId !== lease.spaceId ||
    binding.compartmentId !== lease.compartmentId ||
    binding.fencingToken !== lease.fencingToken ||
    binding.authorityEpoch !== currentEpoch
  ) {
    return rejectArtifact(
      "StagedBindingCorrupt",
      "StagedBindingCorrupt: persisted input binding does not match active lease authority",
      nowMs,
      basedOnSources,
    );
  }

  if (!okFlag) {
    return {
      ok: true,
      verification: {
        status: "worker_reported_failure",
        inputMode: "staged_space_version",
        checkedAtMs: nowMs,
        basedOnSources,
      },
    };
  }

  if (!isPlainObject(payload.output)) {
    return rejectArtifact(
      "ArtifactVerificationFailed",
      "ArtifactVerificationFailed: staged task completed without an artifact output object",
      nowMs,
      basedOnSources,
    );
  }

  const out = payload.output;
  if (out.taskKind !== binding.taskKind) {
    return rejectArtifact(
      "ArtifactVerificationFailed",
      `ArtifactVerificationFailed: taskKind '${String(out.taskKind)}' does not match bound taskKind '${binding.taskKind}'`,
      nowMs,
      basedOnSources,
    );
  }
  if (out.inputMode !== "staged_space_version") {
    return rejectArtifact(
      "ArtifactVerificationFailed",
      `ArtifactVerificationFailed: expected inputMode 'staged_space_version', got '${String(out.inputMode)}'`,
      nowMs,
      basedOnSources,
    );
  }

  const integrity = verifyArtifactIntegrityFields(out, node.id);
  if (!integrity.ok) {
    return rejectArtifact("ArtifactVerificationFailed", integrity.error, nowMs, basedOnSources);
  }

  const reportedSources = out.sourceFiles;
  if (!Array.isArray(reportedSources) || reportedSources.length !== binding.sources.length) {
    return rejectSourceMismatch(
      `SourceVersionMismatch: expected ${binding.sources.length} bound source file(s), got ${Array.isArray(reportedSources) ? reportedSources.length : "non-array"}`,
      nowMs,
      basedOnSources,
      reportedSources ?? null,
    );
  }

  for (let i = 0; i < binding.sources.length; i++) {
    const expected = binding.sources[i]!;
    const actual = reportedSources[i];
    if (
      !isPlainObject(actual) ||
      actual.relativePath !== expected.relativePath ||
      actual.bytes !== expected.bytes ||
      actual.sha256 !== expected.sha256
    ) {
      return rejectSourceMismatch(
        `SourceVersionMismatch: reported source[${i}] does not match staged original '${expected.relativePath}' (${expected.sha256})`,
        nowMs,
        basedOnSources,
        reportedSources,
      );
    }
  }

  if (binding.taskKind === "transform_text_artifact") {
    const proposal = verifyTransformArtifactProposal(out.artifact as Record<string, unknown>, binding.sources[0]!);
    if (!proposal.ok) return rejectArtifact("ArtifactVerificationFailed", proposal.error, nowMs, basedOnSources);
  }

  if (binding.sourceOrigin?.kind === "storage_node") {
    const primaryStorageNodeId = binding.sourceOrigin.storageNodeId;
    const referencedStorageNodeIds = [
      ...new Set([
        primaryStorageNodeId,
        ...binding.sources.map((s) => s.storageNodeId).filter((id): id is string => typeof id === "string" && id.length > 0),
      ]),
    ];
    for (const sid of referencedStorageNodeIds) {
      const storageNode = getNode?.(sid);
      if (!storageNode || storageNode.status !== "active" || !storageNode.allowedSpaceIds.includes(space.id)) {
        const observedSources: ObservedSourceStatus[] = binding.sources.map((s) => ({
          slot: s.slot,
          relativePath: s.relativePath,
          mountRef: s.mountRef,
          expectedBytes: s.bytes,
          expectedSha256: s.sha256,
          status: (s.storageNodeId ?? primaryStorageNodeId) === sid ? "storage_node_revoked" : "current",
        }));
        return {
          ok: false,
          status: 409,
          leaseStatus: "fenced_revoked",
          code: "StaleSourceVersion",
          error: `StaleSourceVersion: storage node '${sid}' is revoked or no longer authorized for space '${space.id}'`,
          driftReasons: ["storage_node_revoked"],
          verification: {
            status: "rejected_stale_source",
            code: "StaleSourceVersion",
            driftReasons: ["storage_node_revoked"],
            checkedAtMs: nowMs,
            basedOnSources,
            observedSources,
          },
        };
      }
    }
    return {
      ok: true,
      verification: {
        status: "verified_remote_source_pending_adopt",
        inputMode: "staged_space_version",
        verifiedAtMs: nowMs,
        storageNodeId: primaryStorageNodeId,
        sources: basedOnSources,
      },
    };
  }

  const observedSources = binding.sources.map((source) =>
    checkLiveSourceVersion({ space, source, secretsDir, kernelDir }),
  );
  const driftReasons = [
    ...new Set(observedSources.map((obs) => obs.status).filter((s): s is SourceDriftReason => s !== "current")),
  ];

  if (driftReasons.length > 0) {
    const detail = observedSources
      .filter((o) => o.status !== "current")
      .map((o) =>
        o.status === "source_modified"
          ? `${o.relativePath} modified (staged=${o.expectedSha256}, current=${o.currentSha256 ?? "changed"})`
          : `${o.relativePath} ${o.status}`,
      )
      .join("; ");
    return {
      ok: false,
      status: 409,
      leaseStatus: "fenced_revoked",
      code: "StaleSourceVersion",
      error: `StaleSourceVersion: intercepted late result for changed/unavailable Space original (${detail})`,
      driftReasons,
      verification: {
        status: "rejected_stale_source",
        code: "StaleSourceVersion",
        driftReasons,
        checkedAtMs: nowMs,
        basedOnSources,
        observedSources,
      },
    };
  }

  return {
    ok: true,
    verification: {
      status: "verified_current",
      inputMode: "staged_space_version",
      verifiedAtMs: nowMs,
      sources: basedOnSources,
    },
  };
}
