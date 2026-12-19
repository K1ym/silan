import crypto from "node:crypto";
import type { CollaborationEvidenceKind } from "../../contracts/src/index.ts";

export interface EvidenceDigestInput {
  kind: CollaborationEvidenceKind;
  sourceRef: string;
  verifiedContentHash: string;
}

/**
 * Normalizes an external evidence source reference so cosmetic path separators,
 * whitespace, or URL scheme/host casing cannot forge a "new" evidence digest.
 */
export function normalizeEvidenceSourceRef(kind: CollaborationEvidenceKind, rawRef: string): string {
  const trimmed = rawRef.trim();
  if (!trimmed) return "";

  if (kind === "browser_capture") {
    try {
      const u = new URL(trimmed);
      u.hash = "";
      return `${u.protocol.toLowerCase()}//${u.host.toLowerCase()}${u.pathname.replace(/\/{2,}/g, "/")}${u.search}`;
    } catch {
      return trimmed.replace(/\s+/g, " ");
    }
  }

  if (kind === "file_diff" || kind === "file_excerpt") {
    return trimmed
      .replace(/\\/g, "/")
      .replace(/\/{2,}/g, "/")
      .replace(/^\.\//, "");
  }

  return trimmed.replace(/\s+/g, " ");
}

/**
 * Canonical SHA-256 over (kind, normalizedSourceRef, verifiedContentHash).
 * Deliberately excludes agent prose summaries so paraphrasing never passes as new evidence.
 */
export function computeEvidenceDigest(item: EvidenceDigestInput): string {
  const normalizedRef = normalizeEvidenceSourceRef(item.kind, item.sourceRef);
  const canonicalHash = item.verifiedContentHash.trim().toLowerCase();
  const canonical = JSON.stringify([item.kind, normalizedRef, canonicalHash]);
  return crypto.createHash("sha256").update(canonical, "utf8").digest("hex");
}

/**
 * Computes a deterministic order-independent SHA-256 over a round's accepted evidence digests.
 */
export function computeBundleEvidenceDigest(digests: readonly string[]): string | null {
  const uniqueSorted = [...new Set(digests.map((d) => d.trim().toLowerCase()).filter(Boolean))].sort();
  if (uniqueSorted.length === 0) return null;
  return crypto.createHash("sha256").update(JSON.stringify(uniqueSorted), "utf8").digest("hex");
}
