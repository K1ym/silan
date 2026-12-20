import crypto from "node:crypto";
import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import type { E2eeEnvelopeV1, E2eeMsgType } from "../../../contracts/src/index.ts";
import { zeroBuffer } from "../../../secrets/src/index.ts";
import {
  sealE2eeEnvelope,
  type NodeIdentityKeypair,
  type NodePublicIdentity,
} from "./e2ee-envelope.ts";

export const SHARED_SPACE_SYNC_PORT_ID = "shared-space-sync-port";
const RECORD_SUFFIX_RX = /^[A-Za-z0-9_-]{8,64}$/;
const SAFE_CMP_SPACE_RX = /^[A-Za-z0-9._:+-]{1,100}$/;

export class SharedSpaceCryptoError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(`${code}: ${message}`);
    this.name = "SharedSpaceCryptoError";
    this.code = code;
  }
}

/** Derives a safe `cmp_shared_*` compartment ID without breaking regex-metacharacter spaceIds like `spc.team+1`. */
export function deriveSharedSpaceCompartmentId(spaceId: string): string {
  if (SAFE_CMP_SPACE_RX.test(spaceId) && !spaceId.includes("..") && spaceId !== ".") {
    return `cmp_shared_${spaceId}`;
  }
  const digest = crypto.createHash("sha256").update(spaceId, "utf8").digest("hex").slice(0, 24);
  return `cmp_shared_h_${digest}`;
}

/** Creates a strictly namespaced Shared Space record ID (`shrec:<spaceId>:<suffix>`). */
export function makeSharedSpaceRecordId(spaceId: string, suffix?: string): string {
  const s = suffix ?? crypto.randomBytes(12).toString("hex");
  if (!RECORD_SUFFIX_RX.test(s)) {
    throw new SharedSpaceCryptoError("InvalidRecordSuffix", "Shared Space record suffix must match [A-Za-z0-9_-]{8,64}");
  }
  return `shrec:${spaceId}:${s}`;
}

/**
 * Exact literal prefix parser for `shrec:<spaceId>:<uuid>` (`§5.2` #4).
 * NEVER interpolates `spaceId` into a `RegExp`, guaranteeing zero cross-space collision even for
 * regex metacharacters like `spc.team+1`.
 */
export function parseSharedSpaceRecordId(
  spaceId: string,
  recordId: string,
): { spaceId: string; suffix: string } | null {
  const expectedPrefix = `shrec:${spaceId}:`;
  if (!recordId.startsWith(expectedPrefix)) return null;
  const suffix = recordId.slice(expectedPrefix.length);
  if (!RECORD_SUFFIX_RX.test(suffix)) return null;
  return { spaceId, suffix };
}

/** Returns true iff `msgType` is a Host-only Shared Space control frame (`HostSignatureRequired`). */
export function isHostOnlySharedControlMsg(msgType: E2eeMsgType): boolean {
  return (
    msgType === "SPACE_KEY_ROTATE" ||
    msgType === "SPACE_MEMBER_UPDATE" ||
    msgType === "SPACE_TOMBSTONE"
  );
}

export function generateSharedSpaceKey(): Buffer {
  return crypto.randomBytes(32);
}

function buildSharedPayloadAad(spaceId: string, keyEpoch: number, spaceSeq: number, recordId: string): Buffer {
  return Buffer.from(JSON.stringify(["silan-shared-space-v1", spaceId, keyEpoch, spaceSeq, recordId]), "utf8");
}

/** Encrypts a Shared Space delta payload under `SharedSpaceKey_epoch_e` using `XChaCha20-Poly1305`. */
export function encryptSharedSpacePayload(params: {
  spaceKey: Uint8Array;
  spaceId: string;
  keyEpoch: number;
  spaceSeq: number;
  recordId: string;
  payload: unknown;
}): { nonceB64: string; ciphertextB64: string } {
  if (params.spaceKey.byteLength !== 32) {
    throw new SharedSpaceCryptoError("InvalidSpaceKey", "SharedSpaceKey must be exactly 32 bytes");
  }
  const nonce24 = crypto.randomBytes(24);
  const aad = buildSharedPayloadAad(params.spaceId, params.keyEpoch, params.spaceSeq, params.recordId);
  const pt = Buffer.from(JSON.stringify(params.payload), "utf8");
  try {
    const ct = xchacha20poly1305(params.spaceKey, nonce24, aad).encrypt(pt);
    return {
      nonceB64: nonce24.toString("base64"),
      ciphertextB64: Buffer.from(ct).toString("base64"),
    };
  } finally {
    zeroBuffer(pt);
  }
}

/** Decrypts and authenticates a Shared Space delta payload bound to `(spaceId, keyEpoch, spaceSeq, recordId)`. */
export function decryptSharedSpacePayload<T = unknown>(params: {
  spaceKey: Uint8Array;
  spaceId: string;
  keyEpoch: number;
  spaceSeq: number;
  recordId: string;
  nonceB64: string;
  ciphertextB64: string;
}): T {
  if (params.spaceKey.byteLength !== 32) {
    throw new SharedSpaceCryptoError("InvalidSpaceKey", "SharedSpaceKey must be exactly 32 bytes");
  }
  const nonce24 = Buffer.from(params.nonceB64, "base64");
  const ct = Buffer.from(params.ciphertextB64, "base64");
  if (nonce24.byteLength !== 24 || ct.byteLength < 16) {
    throw new SharedSpaceCryptoError("InvalidCiphertext", "Malformed XChaCha20-Poly1305 nonce or ciphertext");
  }
  const aad = buildSharedPayloadAad(params.spaceId, params.keyEpoch, params.spaceSeq, params.recordId);
  let pt: Uint8Array | null = null;
  try {
    pt = xchacha20poly1305(params.spaceKey, nonce24, aad).decrypt(ct);
    return JSON.parse(Buffer.from(pt).toString("utf8")) as T;
  } catch {
    throw new SharedSpaceCryptoError("SharedPayloadDecryptFailed", "Key epoch mismatch or tampered Shared Space payload");
  } finally {
    if (pt) zeroBuffer(pt);
  }
}

/**
 * Wraps `SharedSpaceKey_epoch_e` pairwise for up to 4 non-host peers reusing Wave D2 `sealE2eeEnvelope`.
 * Zero `ts-mls` complexity for 3–5 person spaces.
 */
export function wrapSharedSpaceKeyForPeers(params: {
  host: NodeIdentityKeypair;
  peers: readonly NodePublicIdentity[];
  spaceId: string;
  keyEpoch: number;
  spaceKey: Uint8Array;
  authorityEpoch: number;
  expiresAtMs: number;
  nextSeqForPeer: (peerPubId: string) => number;
  members: unknown;
  reason?: string;
}): Array<{ recipientPubId: string; envelope: E2eeEnvelopeV1 }> {
  if (params.peers.length > 4) {
    throw new SharedSpaceCryptoError("SharedSpaceMemberLimitExceeded", "Pairwise key wrap supports at most 4 non-host peers");
  }
  if (params.spaceKey.byteLength !== 32) {
    throw new SharedSpaceCryptoError("InvalidSpaceKey", "SharedSpaceKey must be exactly 32 bytes");
  }
  const spaceKeyB64 = Buffer.from(params.spaceKey).toString("base64");
  return params.peers.map((peer) => ({
    recipientPubId: peer.pubId,
    envelope: sealE2eeEnvelope({
      sender: params.host,
      recipient: peer,
      msgType: "SPACE_KEY_ROTATE",
      leaseId: params.spaceId,
      fencingToken: params.keyEpoch,
      authorityEpoch: params.authorityEpoch,
      seqNo: params.nextSeqForPeer(peer.pubId),
      expiresAtMs: params.expiresAtMs,
      payload: {
        spaceId: params.spaceId,
        keyEpoch: params.keyEpoch,
        spaceKeyB64,
        hostPubId: params.host.pubId,
        members: params.members,
        ...(params.reason ? { reason: params.reason } : {}),
      },
    }),
  }));
}
