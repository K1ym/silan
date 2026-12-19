import type {
  CollaborationEvidenceItem,
  CollaborationPosition,
  CollaborationRejectionReason,
  CollaborationRunStatus,
} from "../../contracts/src/index.ts";
import { computeBundleEvidenceDigest, computeEvidenceDigest } from "./collaboration-evidence-hash.ts";

export interface HeterogeneityParticipantSpec {
  harness: string;
  provider: string;
  modelId: string;
}

export interface HeterogeneityCheckResult {
  ok: boolean;
  isHeterogeneous: boolean;
  distinctModelPairs: number;
  distinctHarnesses: number;
  errorCode?: "HeterogeneousModelRequired";
}

/** Enforces >= 2 distinct (provider, modelId) pairs OR >= 2 distinct harnesses unless explicitly overridden. */
export function evaluateHeterogeneity(
  participants: readonly HeterogeneityParticipantSpec[],
  opts: { requireHeterogeneous: boolean; allowHomogeneousOverride: boolean },
): HeterogeneityCheckResult {
  const pairs = new Set(participants.map((p) => `${p.provider.trim().toLowerCase()}::${p.modelId.trim().toLowerCase()}`));
  const harnesses = new Set(participants.map((p) => p.harness.trim().toLowerCase()));
  const isHeterogeneous = pairs.size >= 2 || harnesses.size >= 2;
  if (opts.requireHeterogeneous && !opts.allowHomogeneousOverride && !isHeterogeneous) {
    return { ok: false, isHeterogeneous: false, distinctModelPairs: pairs.size, distinctHarnesses: harnesses.size, errorCode: "HeterogeneousModelRequired" };
  }
  return { ok: true, isHeterogeneous, distinctModelPairs: pairs.size, distinctHarnesses: harnesses.size };
}

export interface EvidenceGateInput {
  position: CollaborationPosition;
  items: readonly CollaborationEvidenceItem[];
  seenDigests: ReadonlySet<string>;
  priorAcceptedRounds: number;
  consecutiveRejections: number;
  unverifiableCount?: number;
}

export interface EvidenceGateResult {
  evidenceAccepted: boolean;
  rejectionReason: CollaborationRejectionReason | null;
  newDigests: Array<{ digest: string; item: CollaborationEvidenceItem }>;
  bundleDigest: string | null;
  nextConsecutiveRejections: number;
  shouldStall: boolean;
  suggestedStatus: CollaborationRunStatus | null;
}

/** Zero-LLM Evidence-Increment Gate preventing mutual-praise spinning and echo loops. */
export function evaluateEvidenceIncrementGate(input: EvidenceGateInput): EvidenceGateResult {
  const seenInRound = new Set<string>();
  const newDigests: Array<{ digest: string; item: CollaborationEvidenceItem }> = [];
  for (const item of input.items) {
    const digest = computeEvidenceDigest(item);
    if (!input.seenDigests.has(digest) && !seenInRound.has(digest)) {
      seenInRound.add(digest);
      newDigests.push({ digest, item });
    }
  }
  const bundleDigest = computeBundleEvidenceDigest(newDigests.map((d) => d.digest));

  if (input.position === "synthesize" && input.priorAcceptedRounds >= 1) {
    return { evidenceAccepted: true, rejectionReason: null, newDigests, bundleDigest, nextConsecutiveRejections: 0, shouldStall: false, suggestedStatus: "converged" };
  }

  const rejectionReason: CollaborationRejectionReason | null =
    input.items.length === 0
      ? ((input.unverifiableCount ?? 0) > 0 ? "unverifiable_ref" : "missing_external_evidence")
      : (newDigests.length === 0 ? "duplicate_evidence_hash" : null);

  if (rejectionReason) {
    const nextConsecutiveRejections = input.consecutiveRejections + 1;
    const shouldStall = nextConsecutiveRejections >= 2;
    return {
      evidenceAccepted: false,
      rejectionReason,
      newDigests: [],
      bundleDigest: null,
      nextConsecutiveRejections,
      shouldStall,
      suggestedStatus: shouldStall ? "stalled_no_new_evidence" : null,
    };
  }
  return { evidenceAccepted: true, rejectionReason: null, newDigests, bundleDigest, nextConsecutiveRejections: 0, shouldStall: false, suggestedStatus: null };
}
