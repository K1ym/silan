import type {
  CollaborationDisagreement,
  CollaborationEvidenceItem,
  CollaborationPosition,
} from "../../contracts/src/index.ts";
import { computeEvidenceDigest, normalizeEvidenceSourceRef } from "./collaboration-evidence-hash.ts";

const MAX_SUMMARY = 400;

export interface AcceptedRoundManifestInput {
  roundIndex: number;
  roleLabel: string;
  position: CollaborationPosition;
  claims: readonly string[];
  evidenceBundle: readonly CollaborationEvidenceItem[];
}

export interface CollaborationPromptContextInput {
  goal: string;
  recipeTag?: string | null;
  nextRoundIndex: number;
  maxRounds: number;
  roleLabel: string;
  acceptedRounds: readonly AcceptedRoundManifestInput[];
  openDisagreements: readonly CollaborationDisagreement[];
  redactText?: (text: string) => string;
}

export interface EvidenceReferenceManifestEntry {
  roundIndex: number;
  roleLabel: string;
  position: CollaborationPosition;
  claims: string[];
  evidenceRefs: Array<{
    evidenceId: string;
    kind: CollaborationEvidenceItem["kind"];
    sourceRef: string;
    evidenceSha256: string;
    summary: string;
  }>;
}

function clampText(raw: string, maxLen: number, redact?: (s: string) => string): string {
  const safe = (redact ? redact(raw) : raw).replace(/\s+/g, " ").trim();
  return safe.length <= maxLen ? safe : `${safe.slice(0, Math.max(0, maxLen - 3))}...`;
}

/**
 * Anti-context-poisoning Evidence Reference Manifest builder:
 * NEVER concatenates raw multi-round transcripts, raw HTML, or full file dumps.
 * Every evidence summary is redacted and clamped to <= 400 chars.
 */
export function buildCollaborationPromptContext(input: CollaborationPromptContextInput): {
  manifest: EvidenceReferenceManifestEntry[];
  dynamicContext: string;
} {
  const r = input.redactText;
  const manifest: EvidenceReferenceManifestEntry[] = input.acceptedRounds.slice(-12).map((rd) => ({
    roundIndex: rd.roundIndex,
    roleLabel: clampText(rd.roleLabel, 80, r),
    position: rd.position,
    claims: rd.claims.slice(0, 6).map((c) => clampText(c, 240, r)),
    evidenceRefs: rd.evidenceBundle.slice(0, 8).map((e) => ({
      evidenceId: e.id,
      kind: e.kind,
      sourceRef: clampText(normalizeEvidenceSourceRef(e.kind, e.sourceRef), 240, r),
      evidenceSha256: computeEvidenceDigest(e),
      summary: clampText(e.summary, MAX_SUMMARY, r),
    })),
  }));
  const openDisagreements = input.openDisagreements.slice(0, 8).map((d) => ({
    topic: clampText(d.topic, 160, r),
    positions: d.positions.slice(0, 4).map((p) => clampText(p, 200, r)),
    evidenceRefs: d.evidenceRefs.slice(0, 8),
  }));
  const payload = {
    goal: clampText(input.goal, 400, r),
    ...(input.recipeTag ? { recipeTag: input.recipeTag } : {}),
    round: `${input.nextRoundIndex}/${input.maxRounds}`,
    assignedRole: clampText(input.roleLabel, 80, r),
    evidenceReferenceManifest: manifest,
    openDisagreements,
  };
  return { manifest, dynamicContext: JSON.stringify(payload) };
}
