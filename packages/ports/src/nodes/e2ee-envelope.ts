import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import { ed25519, x25519 } from "@noble/curves/ed25519.js";
import { E2eeEnvelopeV1Schema, type E2eeEnvelopeV1, type E2eeMsgType } from "../../../contracts/src/index.ts";
import { atomicWriteSecretFile, ensureSecureDir, readSecretFileChecked, zeroBuffer } from "../../../secrets/src/index.ts";

export class E2eeEnvelopeError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(`${code}: ${message}`);
    this.name = "E2eeEnvelopeError";
    this.code = code;
  }
}

export interface NodePublicIdentity {
  pubId: string;
  ed25519PubB64: string;
  x25519PubB64: string;
}

export interface NodeIdentityKeypair extends NodePublicIdentity {
  ed25519PrivB64: string;
  x25519PrivB64: string;
}

export function deriveNodePubId(ed25519PubB64: string, x25519PubB64: string): string {
  const h = crypto.createHash("sha256").update(Buffer.from(ed25519PubB64, "base64")).update(Buffer.from(x25519PubB64, "base64")).digest("hex");
  return `npub_${h.slice(0, 32)}`;
}

export function generateNodeIdentityKeypair(): NodeIdentityKeypair {
  const ed = ed25519.keygen();
  const x = x25519.keygen();
  const ed25519PubB64 = Buffer.from(ed.publicKey).toString("base64");
  const x25519PubB64 = Buffer.from(x.publicKey).toString("base64");
  const kp: NodeIdentityKeypair = {
    pubId: deriveNodePubId(ed25519PubB64, x25519PubB64),
    ed25519PubB64,
    ed25519PrivB64: Buffer.from(ed.secretKey).toString("base64"),
    x25519PubB64,
    x25519PrivB64: Buffer.from(x.secretKey).toString("base64"),
  };
  zeroBuffer(ed.secretKey);
  zeroBuffer(x.secretKey);
  return kp;
}

export function loadOrCreateNodeKeypair(filePath: string): NodeIdentityKeypair {
  if (fs.existsSync(filePath)) {
    const raw = readSecretFileChecked(filePath);
    try {
      const p = JSON.parse(raw.toString("utf8")) as NodeIdentityKeypair;
      if (!p.ed25519PubB64 || !p.ed25519PrivB64 || !p.x25519PubB64 || !p.x25519PrivB64 || p.pubId !== deriveNodePubId(p.ed25519PubB64, p.x25519PubB64)) {
        throw new E2eeEnvelopeError("CorruptNodeKeypair", "Stored node keypair failed identity binding check");
      }
      return p;
    } finally { zeroBuffer(raw); }
  }
  const created = generateNodeIdentityKeypair();
  const serialized = Buffer.from(JSON.stringify(created, null, 2), "utf8");
  try {
    ensureSecureDir(path.dirname(filePath));
    atomicWriteSecretFile(filePath, serialized);
  } finally { zeroBuffer(serialized); }
  return created;
}

type AadFields = Pick<E2eeEnvelopeV1, "senderPubId" | "recipientPubId" | "msgType" | "leaseId" | "fencingToken" | "authorityEpoch" | "seqNo" | "expiresAtMs">;

export function buildCanonicalAad(e: AadFields): Buffer {
  return Buffer.from(
    JSON.stringify(["silan-e2ee-v1", e.senderPubId, e.recipientPubId, e.msgType, e.leaseId ?? null, e.fencingToken, e.authorityEpoch, e.seqNo, e.expiresAtMs]),
    "utf8",
  );
}

export function computeFramedDigest(aad: Buffer, ePub: Uint8Array, nonce24: Uint8Array, ct: Uint8Array): Uint8Array {
  const lenPrefix = Buffer.alloc(4);
  lenPrefix.writeUInt32BE(aad.byteLength, 0);
  return crypto.createHash("sha256").update(lenPrefix).update(aad).update(ePub).update(nonce24).update(ct).digest();
}

function deriveAeadKey(ss: Uint8Array, ePub: Uint8Array, recipientXPub: Uint8Array, senderPubId: string, recipientPubId: string): Buffer {
  return Buffer.from(crypto.hkdfSync("sha256", ss, Buffer.concat([ePub, recipientXPub]), `silan-node-v1|${senderPubId}|${recipientPubId}`, 32));
}

export class E2eeReplayGuard {
  private readonly seenNonces = new Map<string, number>();
  private readonly lastSeqByScope = new Map<string, number>();
  private readonly maxEntries: number;
  constructor(maxEntries = 10_000) { this.maxEntries = maxEntries; }

  private scopeKey(senderPubId: string, leaseId: string | null): string { return `${senderPubId}:${leaseId ?? "__ctrl__"}`; }

  assertFresh(senderPubId: string, leaseId: string | null, nonceB64: string, seqNo: number, nowMs: number): void {
    if (this.seenNonces.has(`${senderPubId}:${nonceB64}`)) throw new E2eeEnvelopeError("ReplayNonceDetected", "Envelope nonce already seen");
    const lastSeq = this.lastSeqByScope.get(this.scopeKey(senderPubId, leaseId)) ?? 0;
    if (seqNo <= lastSeq) throw new E2eeEnvelopeError("ReorderedOrReplayedSeq", `Expected seqNo > ${lastSeq}, got ${seqNo}`);
    if (this.seenNonces.size >= this.maxEntries) {
      for (const [k, exp] of this.seenNonces.entries()) {
        if (exp <= nowMs || this.seenNonces.size >= this.maxEntries) this.seenNonces.delete(k);
        if (this.seenNonces.size < this.maxEntries * 0.8) break;
      }
    }
  }

  recordAccepted(senderPubId: string, leaseId: string | null, nonceB64: string, seqNo: number, expiresAtMs: number): void {
    this.seenNonces.set(`${senderPubId}:${nonceB64}`, expiresAtMs);
    const sk = this.scopeKey(senderPubId, leaseId);
    if (!this.lastSeqByScope.has(sk) && this.lastSeqByScope.size >= this.maxEntries) {
      const oldest = this.lastSeqByScope.keys().next().value;
      if (oldest !== undefined) this.lastSeqByScope.delete(oldest);
    }
    this.lastSeqByScope.set(sk, seqNo);
  }
  getTrackedScopeCount(): number { return this.lastSeqByScope.size; }
}

export function sealE2eeEnvelope(params: {
  sender: NodeIdentityKeypair;
  recipient: NodePublicIdentity;
  msgType: E2eeMsgType;
  leaseId: string | null;
  fencingToken: number;
  authorityEpoch: number;
  seqNo: number;
  expiresAtMs: number;
  payload: unknown;
  envelopeId?: string;
}): E2eeEnvelopeV1 {
  const eph = x25519.keygen();
  const recipientXPub = Buffer.from(params.recipient.x25519PubB64, "base64");
  const senderEdPriv = Buffer.from(params.sender.ed25519PrivB64, "base64");
  const nonce24 = crypto.randomBytes(24);
  const plaintext = Buffer.from(JSON.stringify(params.payload), "utf8");
  let ss: Uint8Array | null = null;
  let key: Buffer | null = null;
  try {
    ss = x25519.getSharedSecret(eph.secretKey, recipientXPub);
    key = deriveAeadKey(ss, eph.publicKey, recipientXPub, params.sender.pubId, params.recipient.pubId);
    const hdr: AadFields = {
      senderPubId: params.sender.pubId, recipientPubId: params.recipient.pubId, msgType: params.msgType,
      leaseId: params.leaseId, fencingToken: params.fencingToken, authorityEpoch: params.authorityEpoch,
      seqNo: params.seqNo, expiresAtMs: params.expiresAtMs,
    };
    const aad = buildCanonicalAad(hdr);
    const ct = xchacha20poly1305(key, nonce24, aad).encrypt(plaintext);
    const sig = ed25519.sign(computeFramedDigest(aad, eph.publicKey, nonce24, ct), senderEdPriv);
    return E2eeEnvelopeV1Schema.parse({
      version: 1, envelopeId: params.envelopeId ?? `env_${crypto.randomUUID().slice(0, 16)}`, ...hdr,
      ephemeralPubB64: Buffer.from(eph.publicKey).toString("base64"),
      nonceB64: nonce24.toString("base64"),
      ciphertextB64: Buffer.from(ct).toString("base64"),
      signatureB64: Buffer.from(sig).toString("base64"),
    });
  } finally {
    zeroBuffer(eph.secretKey); zeroBuffer(senderEdPriv); zeroBuffer(plaintext);
    if (ss) zeroBuffer(ss); if (key) zeroBuffer(key);
  }
}

export function openE2eeEnvelope<T = unknown>(
  rawEnvelope: unknown,
  params: { recipient: NodeIdentityKeypair; expectedSender: NodePublicIdentity; replayGuard?: E2eeReplayGuard; nowMs?: number; deferReplayCommit?: boolean },
): { envelope: E2eeEnvelopeV1; payload: T } {
  const env = E2eeEnvelopeV1Schema.parse(rawEnvelope);
  const nowMs = params.nowMs ?? Date.now();
  if (env.senderPubId !== params.expectedSender.pubId || env.recipientPubId !== params.recipient.pubId) {
    throw new E2eeEnvelopeError("IdentityMismatch", "Envelope sender or recipient pubId mismatch");
  }
  if (nowMs > env.expiresAtMs) throw new E2eeEnvelopeError("EnvelopeExpired", "Envelope TTL expired");
  const ePub = Buffer.from(env.ephemeralPubB64, "base64");
  const nonce24 = Buffer.from(env.nonceB64, "base64");
  const ct = Buffer.from(env.ciphertextB64, "base64");
  const sig = Buffer.from(env.signatureB64, "base64");
  if (ePub.byteLength !== 32 || nonce24.byteLength !== 24 || sig.byteLength !== 64) {
    throw new E2eeEnvelopeError("InvalidCryptoLength", "Malformed key, nonce, or signature byte length");
  }
  const aad = buildCanonicalAad(env);
  const senderEdPub = Buffer.from(params.expectedSender.ed25519PubB64, "base64");
  if (!ed25519.verify(sig, computeFramedDigest(aad, ePub, nonce24, ct), senderEdPub)) {
    throw new E2eeEnvelopeError("InvalidSignature", "Ed25519 signature verification failed before AEAD decrypt");
  }
  params.replayGuard?.assertFresh(env.senderPubId, env.leaseId, env.nonceB64, env.seqNo, nowMs);

  const recipientXPriv = Buffer.from(params.recipient.x25519PrivB64, "base64");
  const recipientXPub = Buffer.from(params.recipient.x25519PubB64, "base64");
  let ss: Uint8Array | null = null;
  let key: Buffer | null = null;
  let pt: Uint8Array | null = null;
  try {
    ss = x25519.getSharedSecret(recipientXPriv, ePub);
    key = deriveAeadKey(ss, ePub, recipientXPub, env.senderPubId, env.recipientPubId);
    pt = xchacha20poly1305(key, nonce24, aad).decrypt(ct);
    const payload = JSON.parse(Buffer.from(pt).toString("utf8")) as T;
    if (!params.deferReplayCommit) {
      params.replayGuard?.recordAccepted(env.senderPubId, env.leaseId, env.nonceB64, env.seqNo, env.expiresAtMs);
    }
    return { envelope: env, payload };
  } catch (err) {
    if (err instanceof E2eeEnvelopeError) throw err;
    throw new E2eeEnvelopeError("AeadDecryptFailed", "XChaCha20-Poly1305 authentication or JSON parse failed");
  } finally {
    zeroBuffer(recipientXPriv); if (ss) zeroBuffer(ss); if (key) zeroBuffer(key); if (pt) zeroBuffer(pt);
  }
}
