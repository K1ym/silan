import crypto from "node:crypto";
import { ed25519 } from "@noble/curves/ed25519.js";
import type { E2eeEnvelopeV1 } from "../../../contracts/src/index.ts";
import { zeroBuffer } from "../../../secrets/src/index.ts";
import {
  buildCanonicalAad,
  computeFramedDigest,
  deriveNodePubId,
  type NodeIdentityKeypair,
} from "../nodes/e2ee-envelope.ts";

export type RelayAuthAction = "get" | "delete" | "ws";

export const RELAY_HDR_ED25519 = "x-silan-relay-ed25519";
export const RELAY_HDR_X25519 = "x-silan-relay-x25519";
export const RELAY_HDR_TS = "x-silan-relay-ts";
export const RELAY_HDR_SIG = "x-silan-relay-sig";
const DEFAULT_MAX_SKEW_MS = 120_000;

export function decodeStrict32ByteKey(raw: string | null | undefined): Buffer | null {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || !/^[A-Za-z0-9+/]+=*$/.test(trimmed)) return null;
  const buf = Buffer.from(trimmed, "base64");
  if (buf.byteLength !== 32 || buf.toString("base64") !== trimmed) return null;
  return buf;
}

function computeRelayAuthDigest(action: RelayAuthAction, pubId: string, resource: string, tsMs: number): Buffer {
  return crypto
    .createHash("sha256")
    .update(`silan-relay-auth-v1|${action}|${pubId}|${resource}|${tsMs}`, "utf8")
    .digest();
}

export function buildRelayAuthHeaders(
  identity: NodeIdentityKeypair,
  action: RelayAuthAction,
  pubId: string,
  resource: string,
  nowMs = Date.now(),
): Record<string, string> {
  const tsMs = Math.floor(nowMs);
  const priv = Buffer.from(identity.ed25519PrivB64, "base64");
  try {
    const sig = ed25519.sign(computeRelayAuthDigest(action, pubId, resource, tsMs), priv);
    return {
      [RELAY_HDR_ED25519]: identity.ed25519PubB64,
      [RELAY_HDR_X25519]: identity.x25519PubB64,
      [RELAY_HDR_TS]: String(tsMs),
      [RELAY_HDR_SIG]: Buffer.from(sig).toString("base64"),
    };
  } finally {
    zeroBuffer(priv);
  }
}

export function buildRelaySenderHeaders(identity: Pick<NodeIdentityKeypair, "ed25519PubB64" | "x25519PubB64">): Record<string, string> {
  return {
    [RELAY_HDR_ED25519]: identity.ed25519PubB64,
    [RELAY_HDR_X25519]: identity.x25519PubB64,
  };
}

export interface RelayAuthProofInput {
  ed25519PubB64?: string | null;
  x25519PubB64?: string | null;
  tsRaw?: string | null;
  sigB64?: string | null;
}

export function extractRelayAuthFromRequest(
  headers: { get?: (k: string) => string | null } | Record<string, string | string[] | undefined>,
  query?: URLSearchParams,
): RelayAuthProofInput {
  const getHdr = (name: string): string | null => {
    if (typeof (headers as { get?: unknown }).get === "function") {
      return (headers as { get: (k: string) => string | null }).get(name);
    }
    const raw = (headers as Record<string, string | string[] | undefined>)[name];
    return Array.isArray(raw) ? (raw[0] ?? null) : (raw ?? null);
  };
  return {
    ed25519PubB64: getHdr(RELAY_HDR_ED25519) ?? query?.get("ed25519") ?? null,
    x25519PubB64: getHdr(RELAY_HDR_X25519) ?? query?.get("x25519") ?? null,
    tsRaw: getHdr(RELAY_HDR_TS) ?? query?.get("ts") ?? null,
    sigB64: getHdr(RELAY_HDR_SIG) ?? query?.get("sig") ?? null,
  };
}

export function verifyRelayAuthProof(
  proof: RelayAuthProofInput,
  expected: { action: RelayAuthAction; pubId: string; resource: string; nowMs: number; maxSkewMs?: number },
): { ok: true; ed25519PubB64: string; x25519PubB64: string } | { ok: false; status: 401 | 403; error: string } {
  const edB64 = proof.ed25519PubB64?.trim() ?? "";
  const xB64 = proof.x25519PubB64?.trim() ?? "";
  const tsRaw = proof.tsRaw?.trim() ?? "";
  const sigB64 = proof.sigB64?.trim() ?? "";
  if (!edB64 || !xB64 || !tsRaw || !sigB64) {
    return { ok: false, status: 401, error: "RelayAuthRequired" };
  }
  const tsMs = Number(tsRaw);
  const skew = expected.maxSkewMs ?? DEFAULT_MAX_SKEW_MS;
  if (!Number.isFinite(tsMs) || Math.abs(expected.nowMs - tsMs) > skew) {
    return { ok: false, status: 401, error: "RelayAuthTimestampExpired" };
  }
  const edPub = decodeStrict32ByteKey(edB64);
  const xPub = decodeStrict32ByteKey(xB64);
  if (!edPub || !xPub) return { ok: false, status: 403, error: "InvalidRelayPublicKey" };
  if (deriveNodePubId(edB64, xB64) !== expected.pubId) {
    return { ok: false, status: 403, error: "RelayPubIdMismatch" };
  }
  const sig = Buffer.from(sigB64, "base64");
  if (sig.byteLength !== 64) return { ok: false, status: 403, error: "InvalidRelayAuthSignature" };
  const digest = computeRelayAuthDigest(expected.action, expected.pubId, expected.resource, Math.floor(tsMs));
  try {
    if (!ed25519.verify(sig, digest, edPub)) {
      return { ok: false, status: 403, error: "InvalidRelayAuthSignature" };
    }
  } catch {
    return { ok: false, status: 403, error: "InvalidRelayAuthSignature" };
  }
  return { ok: true, ed25519PubB64: edB64, x25519PubB64: xB64 };
}

export function verifyRelayEnvelopeSender(
  env: E2eeEnvelopeV1,
  senderEd25519PubB64?: string | null,
  senderX25519PubB64?: string | null,
): { ok: true } | { ok: false; status: 401 | 403; error: string } {
  const edB64 = senderEd25519PubB64?.trim() ?? "";
  const xB64 = senderX25519PubB64?.trim() ?? "";
  if (!edB64 || !xB64) return { ok: false, status: 401, error: "RelaySenderAuthRequired" };
  const edPub = decodeStrict32ByteKey(edB64);
  const xPub = decodeStrict32ByteKey(xB64);
  if (!edPub || !xPub) return { ok: false, status: 403, error: "InvalidSenderPublicKey" };
  if (deriveNodePubId(edB64, xB64) !== env.senderPubId) {
    return { ok: false, status: 403, error: "SenderPubIdMismatch" };
  }
  const ePub = Buffer.from(env.ephemeralPubB64, "base64");
  const nonce24 = Buffer.from(env.nonceB64, "base64");
  const ct = Buffer.from(env.ciphertextB64, "base64");
  const sig = Buffer.from(env.signatureB64, "base64");
  if (ePub.byteLength !== 32 || nonce24.byteLength !== 24 || sig.byteLength !== 64) {
    return { ok: false, status: 403, error: "InvalidEnvelopeCryptoLength" };
  }
  const aad = buildCanonicalAad(env);
  try {
    if (!ed25519.verify(sig, computeFramedDigest(aad, ePub, nonce24, ct), edPub)) {
      return { ok: false, status: 403, error: "InvalidSenderSignature" };
    }
  } catch {
    return { ok: false, status: 403, error: "InvalidSenderSignature" };
  }
  return { ok: true };
}
