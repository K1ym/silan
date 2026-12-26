import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { z } from "zod";
import {
  CreateFederationHandoffRequestSchema, FEDERATION_PROTOCOL_VERSION, FederationIdentityCardSchema,
  FederationPeerSchema, IncomingClaimDecisionSchema, IncomingClaimSchema, OutboundHandoffRecordSchema,
  RegisterFederationPeerRequestSchema, SignedFederationEnvelopeSchema,
  type CreateFederationHandoffRequestInput, type FederationClaimPayload, type FederationIdentityCard,
  type FederationPeer, type IncomingClaim, type IncomingClaimDecision, type IncomingClaimStatus,
  type OutboundHandoffRecord, type RegisterFederationPeerRequestInput, type SignedFederationEnvelope, type Space,
} from "../../../../packages/contracts/src/index.ts";
import type { Microkernel } from "../../../../packages/kernel/src/index.ts";
import { runStrictWalTruncateAndVacuum } from "../../../../packages/memory/src/index.ts";
import type { NoteBlockDraft, NoteDocument } from "../../../../packages/notes/src/index.ts";
import {
  BLOCKED_NON_WEB_PORTS, createSsrfSafeFetch, isAllowedDestinationIp, isBlockedCloudMetadataIp,
  isDaemonSelfTarget, isStrictLoopbackHost, resolveAndValidateHost, SsrfBlockedError, type NetDnsLookupFn,
} from "../../../../packages/ports/src/index.ts";
import { atomicWriteSecretFile, readSecretFileChecked, zeroBuffer, type OutboundLeakFirewall, type PreSendSecretScanner } from "../../../../packages/secrets/src/index.ts";
import { deriveActorId, isIsolatedCompartmentId, isUnrestrictedHuman } from "../routes/helpers.ts";
import { isCompartmentShreddedAnywhere, isSpaceCompartmentShredded } from "../runtime/basis.ts";
import { inspectSensitiveWritePayload, resolveSensitiveWriteFirewall, type SensitiveWriteFinding } from "../security/sensitive-write-guard.ts";
import type { DaemonStore } from "../stores/daemon-store.ts";
import type { DaemonAuthContext, RouteSafeDaemonStore, RouteSafeMemoryStore, RouteSafeNoteStore } from "../types.ts";
import { getDefaultShredParticipantRegistry, type ShredParticipant } from "./shred-participants.ts";

const IDENTITY_FILENAME = "federation-identity.json";
const SIGNING_DOMAIN = "silan-federation-envelope-v1\n";
const DEFAULT_DELIVERY_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_CLOCK_SKEW_MS = 5 * 60_000;
const ED25519_SIGNATURE_BYTES = 64;
const HOST_PATH_RX = /(?:(?<![A-Za-z0-9._-])\/(?:Users|home|root|etc|proc|var\/folders|private\/tmp|tmp)\/[^\s"'`,;)}\]]+|[A-Za-z]:\\(?:Users|Windows|ProgramData|Temp|Documents and Settings)\\[^\s"'`,;)}\]]+|file:\/\/[^\s"'`,;)}\]]+)/i;
const PRIVATE_KEY_MARKER_RX = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/i;

export type FederationErrorStatus = 400 | 403 | 404 | 409 | 410 | 422 | 502;
export class FederationError extends Error {
  readonly status: FederationErrorStatus;
  readonly code: string;
  readonly findings?: readonly SensitiveWriteFinding[];
  readonly detail?: Record<string, unknown>;
  constructor(status: FederationErrorStatus, code: string, message: string, opts?: { readonly findings?: readonly SensitiveWriteFinding[]; readonly detail?: Record<string, unknown> }) {
    super(`${code}: ${message}`);
    this.name = "FederationError"; this.status = status; this.code = code; this.findings = opts?.findings; this.detail = opts?.detail;
  }
}

export interface FederationServiceDeps {
  readonly db?: DatabaseSync; readonly dataDir: string; readonly secretsDir?: string;
  readonly kernel: Microkernel; readonly store: DaemonStore | RouteSafeDaemonStore;
  readonly memoryStore: RouteSafeMemoryStore; readonly noteStore: RouteSafeNoteStore; readonly leakFirewall: OutboundLeakFirewall;
  readonly getLeakFirewallForAuth?: (auth: DaemonAuthContext) => OutboundLeakFirewall;
  readonly getLeakFirewallForSpace?: (spaceId: string) => OutboundLeakFirewall;
  readonly scanner?: PreSendSecretScanner; readonly getScannerForSpace?: (spaceId: string) => PreSendSecretScanner;
  readonly daemonHost?: string; readonly getDaemonPort?: () => number; readonly netDnsLookup?: NetDnsLookupFn; readonly nowMs?: () => number;
}
export interface FederationServiceOptions {
  readonly displayName?: string; readonly allowLoopbackPeers?: boolean; readonly allowPrivateLanPeers?: boolean;
  readonly deliveryTimeoutMs?: number; readonly maxClockSkewMs?: number;
  readonly fetchImpl?: (input: string | URL, init?: RequestInit) => Promise<Response>;
}
export interface FederationHandoffResult { readonly handoff: OutboundHandoffRecord; readonly remoteError?: string; }
export interface FederationDecisionResult { readonly claim: IncomingClaim; readonly adoptedNote?: NoteDocument; }
export interface FederationSpacePurgeResult {
  readonly deletedIncomingClaims: number; readonly deletedOutboundHandoffs: number;
  readonly strippedPeerAllowlists: number; readonly deletedEntityIds: string[];
}

type PeerRow = { peer_id: string; instance_id: string; display_name: string; public_key_spki_pem: string; key_fingerprint_sha256: string; endpoint_url: string | null; allowed_space_ids_json: string; status: "active" | "revoked"; outbound_sequence: number; created_at_ms: number; updated_at_ms: number; revoked_at_ms: number | null };
type OutboundRow = { handoff_id: string; peer_id: string; peer_instance_id: string; source_space_id: string; target_space_id: string; kind: OutboundHandoffRecord["kind"]; sequence_number: number; delivery_status: OutboundHandoffRecord["deliveryStatus"]; remote_claim_id: string | null; remote_status_code: number | null; envelope_json: string; created_at_ms: number };
type IncomingClaimRow = { claim_id: string; handoff_id: string; peer_instance_id: string; target_space_id: string; trust_status: "peer_asserted"; status: IncomingClaimStatus; received_at_ms: number; reviewed_at_ms: number | null; review_note: string | null; adopted_note_id: string | null; envelope_json: string };
interface PersistedIdentityFile { version: 1; instanceId: string; displayName: string; publicKeySpkiPem: string; privateKeyPkcs8Pem: string; keyFingerprintSha256: string; createdAtMs: number; }

function parseOrThrow<T>(schema: z.ZodType<T>, raw: unknown, code: string, label: string): T {
  const res = schema.safeParse(raw);
  if (!res.success) {
    const issue = res.error.issues[0];
    throw new FederationError(400, code, `${issue?.path.join(".") || label} ${issue?.message ?? "invalid"}`);
  }
  return res.data;
}

/** Recursively canonicalizes JSON with sorted object keys for deterministic hashing and signing. */
export function canonicalJsonStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJsonStringify(item)).join(",")}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj).sort().filter((k) => obj[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonicalJsonStringify(obj[k])}`).join(",")}}`;
}

function parseEd25519PublicKey(publicKeySpkiPem: string) {
  let keyObject: crypto.KeyObject;
  try { keyObject = crypto.createPublicKey(publicKeySpkiPem); } catch { throw new FederationError(400, "InvalidPublicKey", "Invalid SPKI PEM public key"); }
  if (keyObject.type !== "public" || keyObject.asymmetricKeyType !== "ed25519") {
    throw new FederationError(400, "InvalidPublicKey", "Federation requires an Ed25519 SPKI public key");
  }
  const der = keyObject.export({ type: "spki", format: "der" });
  return { keyObject, canonicalPem: keyObject.export({ type: "spki", format: "pem" }).toString().trim(), fingerprintSha256: crypto.createHash("sha256").update(der).digest("hex") };
}

export const computePublicKeyFingerprintSha256 = (pem: string): string => parseEd25519PublicKey(pem).fingerprintSha256;
export const computePayloadDigestSha256 = (payload: FederationClaimPayload): string =>
  crypto.createHash("sha256").update(canonicalJsonStringify(payload), "utf8").digest("hex");

export function buildEnvelopeSigningBytes(env: Omit<SignedFederationEnvelope, "signatureBase64">): Buffer {
  return Buffer.from(`${SIGNING_DOMAIN}${canonicalJsonStringify({
    protocolVersion: env.protocolVersion, handoffId: env.handoffId, kind: env.kind,
    senderInstanceId: env.senderInstanceId, senderPublicKeyFingerprint: env.senderPublicKeyFingerprint,
    recipientInstanceId: env.recipientInstanceId, targetSpaceId: env.targetSpaceId, nonce: env.nonce,
    sequenceNumber: env.sequenceNumber, issuedAtMs: env.issuedAtMs, expiresAtMs: env.expiresAtMs, payloadDigestSha256: env.payloadDigestSha256,
  })}`, "utf8");
}

const timingSafeStringEquals = (a: string, b: string): boolean =>
  crypto.timingSafeEqual(crypto.createHash("sha256").update(a, "utf8").digest(), crypto.createHash("sha256").update(b, "utf8").digest());

export function initFederationSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS federation_peers (peer_id TEXT PRIMARY KEY, instance_id TEXT NOT NULL UNIQUE, display_name TEXT NOT NULL, public_key_spki_pem TEXT NOT NULL, key_fingerprint_sha256 TEXT NOT NULL, endpoint_url TEXT, allowed_space_ids_json TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('active', 'revoked')), outbound_sequence INTEGER NOT NULL DEFAULT 0, created_at_ms INTEGER NOT NULL, updated_at_ms INTEGER NOT NULL, revoked_at_ms INTEGER);
    CREATE INDEX IF NOT EXISTS idx_fed_peers_instance ON federation_peers(instance_id);
    CREATE TABLE IF NOT EXISTS federation_nonces (peer_instance_id TEXT NOT NULL, nonce TEXT NOT NULL, sequence_number INTEGER NOT NULL, last_sequence INTEGER NOT NULL, expires_at_ms INTEGER NOT NULL, seen_at_ms INTEGER NOT NULL, PRIMARY KEY (peer_instance_id, nonce));
    CREATE INDEX IF NOT EXISTS idx_fed_nonces_peer_seq ON federation_nonces(peer_instance_id, last_sequence DESC);
    CREATE TABLE IF NOT EXISTS federation_outbound_handoffs (handoff_id TEXT PRIMARY KEY, peer_id TEXT NOT NULL, peer_instance_id TEXT NOT NULL, source_space_id TEXT NOT NULL, target_space_id TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('proposal', 'deliverable', 'receipt', 'dispute')), sequence_number INTEGER NOT NULL, delivery_status TEXT NOT NULL CHECK (delivery_status IN ('signed_only', 'delivered', 'delivery_failed')), remote_claim_id TEXT, remote_status_code INTEGER, envelope_json TEXT NOT NULL, created_at_ms INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS idx_fed_out_space ON federation_outbound_handoffs(source_space_id, created_at_ms DESC);
    CREATE INDEX IF NOT EXISTS idx_fed_out_target ON federation_outbound_handoffs(target_space_id, created_at_ms DESC);
    CREATE TABLE IF NOT EXISTS federation_incoming_claims (claim_id TEXT PRIMARY KEY, handoff_id TEXT NOT NULL UNIQUE, peer_instance_id TEXT NOT NULL, target_space_id TEXT NOT NULL, trust_status TEXT NOT NULL CHECK (trust_status = 'peer_asserted'), status TEXT NOT NULL CHECK (status IN ('pending_review', 'adopted', 'rejected', 'disputed')), received_at_ms INTEGER NOT NULL, reviewed_at_ms INTEGER, review_note TEXT, adopted_note_id TEXT, envelope_json TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS idx_fed_in_space ON federation_incoming_claims(target_space_id, received_at_ms DESC);
    CREATE INDEX IF NOT EXISTS idx_fed_in_peer ON federation_incoming_claims(peer_instance_id, received_at_ms DESC);
  `);
}

const mapPeerRow = (r: PeerRow): FederationPeer => FederationPeerSchema.parse({
  peerId: r.peer_id, instanceId: r.instance_id, displayName: r.display_name, publicKeySpkiPem: r.public_key_spki_pem,
  keyFingerprintSha256: r.key_fingerprint_sha256, endpointUrl: r.endpoint_url, allowedSpaceIds: JSON.parse(r.allowed_space_ids_json) as string[],
  status: r.status, createdAtMs: Number(r.created_at_ms), updatedAtMs: Number(r.updated_at_ms), revokedAtMs: r.revoked_at_ms === null ? null : Number(r.revoked_at_ms),
});
const mapOutboundRow = (r: OutboundRow): OutboundHandoffRecord => OutboundHandoffRecordSchema.parse({
  handoffId: r.handoff_id, peerId: r.peer_id, peerInstanceId: r.peer_instance_id, sourceSpaceId: r.source_space_id,
  targetSpaceId: r.target_space_id, kind: r.kind, sequenceNumber: Number(r.sequence_number), deliveryStatus: r.delivery_status,
  remoteClaimId: r.remote_claim_id, remoteStatusCode: r.remote_status_code === null ? null : Number(r.remote_status_code),
  createdAtMs: Number(r.created_at_ms), envelope: JSON.parse(r.envelope_json) as SignedFederationEnvelope,
});
const mapIncomingClaimRow = (r: IncomingClaimRow): IncomingClaim => IncomingClaimSchema.parse({
  claimId: r.claim_id, handoffId: r.handoff_id, peerInstanceId: r.peer_instance_id, targetSpaceId: r.target_space_id,
  trustStatus: r.trust_status, status: r.status, receivedAtMs: Number(r.received_at_ms),
  reviewedAtMs: r.reviewed_at_ms === null ? null : Number(r.reviewed_at_ms), reviewNote: r.review_note,
  adoptedNoteId: r.adopted_note_id, envelope: JSON.parse(r.envelope_json) as SignedFederationEnvelope,
});

function loadOrCreateIdentity(secretsDir: string, displayName: string, nowMs: () => number) {
  const idPath = path.join(secretsDir, IDENTITY_FILENAME);
  if (fs.existsSync(idPath)) {
    const rawBuf = readSecretFileChecked(idPath);
    let p: PersistedIdentityFile;
    try { p = JSON.parse(rawBuf.toString("utf8")) as PersistedIdentityFile; } finally { zeroBuffer(rawBuf); }
    if (!p || p.version !== FEDERATION_PROTOCOL_VERSION || typeof p.privateKeyPkcs8Pem !== "string" || typeof p.publicKeySpkiPem !== "string") {
      throw new Error("CorruptFederationIdentity: invalid federation-identity.json");
    }
    const privateKey = crypto.createPrivateKey(p.privateKeyPkcs8Pem);
    if (privateKey.asymmetricKeyType !== "ed25519") throw new Error("CorruptFederationIdentity: private key is not Ed25519");
    const parsedPub = parseEd25519PublicKey(p.publicKeySpkiPem);
    const derivedDer = crypto.createPublicKey(privateKey).export({ type: "spki", format: "der" });
    if (!crypto.timingSafeEqual(derivedDer, parsedPub.keyObject.export({ type: "spki", format: "der" })) || p.keyFingerprintSha256 !== parsedPub.fingerprintSha256) {
      throw new Error("CorruptFederationIdentity: keypair mismatch");
    }
    return { card: FederationIdentityCardSchema.parse({ instanceId: p.instanceId, displayName: p.displayName, publicKeySpkiPem: parsedPub.canonicalPem, keyFingerprintSha256: parsedPub.fingerprintSha256, protocolVersion: FEDERATION_PROTOCOL_VERSION }), privateKey };
  }
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const publicKeySpkiPem = publicKey.export({ type: "spki", format: "pem" }).toString().trim();
  const keyFingerprintSha256 = crypto.createHash("sha256").update(publicKey.export({ type: "spki", format: "der" })).digest("hex");
  const persisted: PersistedIdentityFile = {
    version: FEDERATION_PROTOCOL_VERSION, instanceId: `inst_${crypto.randomBytes(12).toString("hex")}`,
    displayName: displayName.trim().slice(0, 160) || "Silan Instance", publicKeySpkiPem,
    privateKeyPkcs8Pem: privateKey.export({ type: "pkcs8", format: "pem" }).toString().trim(), keyFingerprintSha256, createdAtMs: nowMs(),
  };
  const buf = Buffer.from(JSON.stringify(persisted, null, 2), "utf8");
  try { atomicWriteSecretFile(idPath, buf); } finally { zeroBuffer(buf); }
  return { card: FederationIdentityCardSchema.parse({ instanceId: persisted.instanceId, displayName: persisted.displayName, publicKeySpkiPem, keyFingerprintSha256, protocolVersion: FEDERATION_PROTOCOL_VERSION }), privateKey };
}

/**
 * Cross-instance federation delegation security protocol service (`v1.0` pre-foundation, `F-07.04`–`F-07.06`):
 * persistent `0600` Ed25519 identity, trusted peer registry with instant revocation, minimal-disclosure outbound
 * handoffs gated by real `OutboundLeakFirewall`, fail-closed anti-replay inbox, and isolated `peer_asserted` claims.
 */
export class FederationService {
  private readonly db: DatabaseSync;
  private readonly deps: FederationServiceDeps;
  private readonly opts: FederationServiceOptions;
  private readonly secretsDir: string;
  private readonly nowMs: () => number;
  private readonly identityCard: FederationIdentityCard;
  private readonly privateKey: crypto.KeyObject;
  private readonly inFlightDecisions = new Set<string>();

  constructor(deps: FederationServiceDeps, opts: FederationServiceOptions = {}) {
    const db = deps.db ?? (deps.store as DaemonStore).getDatabase?.();
    if (!db) throw new Error("FederationService requires a daemon.sqlite DatabaseSync handle");
    this.db = db; this.deps = deps; this.opts = opts;
    this.secretsDir = deps.secretsDir ?? path.join(deps.dataDir, "secrets");
    this.nowMs = deps.nowMs ?? (() => Date.now());
    initFederationSchema(this.db);
    const loaded = loadOrCreateIdentity(this.secretsDir, opts.displayName ?? "Silan Instance", this.nowMs);
    this.identityCard = loaded.card; this.privateKey = loaded.privateKey;
  }

  getIdentityCard(): FederationIdentityCard { return { ...this.identityCard }; }
  ownsStore(store: unknown): boolean { return store === this.deps.store; }

  private withImmediateTx<T>(fn: () => T, secureDelete = false): T {
    this.db.exec(secureDelete ? "PRAGMA secure_delete = ON; BEGIN IMMEDIATE" : "BEGIN IMMEDIATE");
    try { const res = fn(); this.db.exec("COMMIT"); return res; } catch (err) { this.db.exec("ROLLBACK"); throw err; }
  }

  private assertHumanAuthority(auth: DaemonAuthContext, action: string): void {
    if (!isUnrestrictedHuman(auth)) throw new FederationError(403, "SovereignGateDenied", `${action} requires unrestricted human authority`);
  }

  private validatePeerEndpointUrl(rawUrl: string): string {
    let u: URL;
    try { u = new URL(rawUrl); } catch { throw new FederationError(400, "InvalidEndpointUrl", "Invalid endpointUrl"); }
    if ((u.protocol !== "http:" && u.protocol !== "https:") || u.username || u.password || !u.hostname) throw new FederationError(400, "InvalidEndpointUrl", "Peer endpointUrl must be http(s) without credentials");
    const port = u.port ? Number(u.port) : u.protocol === "https:" ? 443 : 80;
    if (BLOCKED_NON_WEB_PORTS.has(port)) throw new FederationError(403, "SsrfBlocked", `Endpoint port ${port} is blocked`);
    if (isDaemonSelfTarget(u.hostname, port, [], this.deps.daemonHost, this.deps.getDaemonPort?.())) throw new FederationError(403, "SsrfBlocked", "Peer endpointUrl cannot target local daemon port");
    const cleanHost = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
    if (isBlockedCloudMetadataIp(cleanHost)) throw new FederationError(403, "SsrfBlocked", "Cloud metadata IP blocked");
    const loopbackHost = isStrictLoopbackHost(cleanHost) || cleanHost.endsWith(".localhost");
    if (loopbackHost && !this.opts.allowLoopbackPeers) throw new FederationError(403, "SsrfBlocked", "Loopback peer endpoints require allowLoopbackPeers");
    if (!loopbackHost && net.isIP(cleanHost) !== 0 && !isAllowedDestinationIp(cleanHost, Boolean(this.opts.allowPrivateLanPeers), false)) throw new FederationError(403, "SsrfBlocked", "Non-unicast peer IP endpoint is blocked");
    return u.origin;
  }

  registerPeer(auth: DaemonAuthContext, rawInput: RegisterFederationPeerRequestInput): FederationPeer {
    this.assertHumanAuthority(auth, "Registering a federation peer");
    const input = parseOrThrow(RegisterFederationPeerRequestSchema, rawInput, "ValidationError", "peer");
    if (input.instanceId === this.identityCard.instanceId) throw new FederationError(400, "SelfPeerNotAllowed", "Cannot register self as peer");
    const keyInfo = parseEd25519PublicKey(input.publicKeySpkiPem);
    if (input.keyFingerprintSha256 && !timingSafeStringEquals(input.keyFingerprintSha256.toLowerCase(), keyInfo.fingerprintSha256)) {
      throw new FederationError(400, "PublicKeyFingerprintMismatch", "keyFingerprintSha256 does not match SPKI PEM");
    }
    const endpointUrl = input.endpointUrl ? this.validatePeerEndpointUrl(input.endpointUrl) : null;
    const peerId = input.peerId ?? `peer_${crypto.randomBytes(8).toString("hex")}`;
    const now = this.nowMs();
    try {
      this.db.prepare(
        `INSERT INTO federation_peers(peer_id, instance_id, display_name, public_key_spki_pem, key_fingerprint_sha256, endpoint_url, allowed_space_ids_json, status, outbound_sequence, created_at_ms, updated_at_ms, revoked_at_ms) VALUES (?, ?, ?, ?, ?, ?, ?, 'active', 0, ?, ?, NULL)`,
      ).run(peerId, input.instanceId, input.displayName, keyInfo.canonicalPem, keyInfo.fingerprintSha256, endpointUrl, JSON.stringify([...new Set(input.allowedSpaceIds)]), now, now);
    } catch (err) {
      if ((err instanceof Error ? err.message : String(err)).includes("UNIQUE")) throw new FederationError(409, "PeerAlreadyExists", `Peer '${input.instanceId}' or '${peerId}' already exists`);
      throw err;
    }
    return this.getPeer(peerId)!;
  }

  getPeer(peerId: string): FederationPeer | null {
    const row = this.db.prepare(`SELECT * FROM federation_peers WHERE peer_id = ?`).get(peerId) as PeerRow | undefined;
    return row ? mapPeerRow(row) : null;
  }
  listPeers(opts?: { readonly includeRevoked?: boolean }): FederationPeer[] {
    const sql = opts?.includeRevoked ? `SELECT * FROM federation_peers ORDER BY created_at_ms ASC, peer_id ASC` : `SELECT * FROM federation_peers WHERE status = 'active' ORDER BY created_at_ms ASC, peer_id ASC`;
    return (this.db.prepare(sql).all() as unknown as PeerRow[]).map(mapPeerRow);
  }
  revokePeer(auth: DaemonAuthContext, peerId: string): FederationPeer {
    this.assertHumanAuthority(auth, "Revoking a federation peer");
    if (!this.getPeer(peerId)) throw new FederationError(404, "PeerNotFound", `Peer '${peerId}' not found`);
    const now = this.nowMs();
    this.db.prepare(`UPDATE federation_peers SET status = 'revoked', revoked_at_ms = COALESCE(revoked_at_ms, ?), updated_at_ms = ? WHERE peer_id = ?`).run(now, now, peerId);
    return this.getPeer(peerId)!;
  }

  private resolveActiveLocalSpace(spaceId: string): Space {
    const space = this.deps.store.getSpace(spaceId);
    if (!space) throw new FederationError(404, "SpaceNotFound", `Space '${spaceId}' not found`);
    if (isIsolatedCompartmentId(space.compartmentId)) throw new FederationError(403, "IsolatedCompartmentDenied", "Isolated compartment denied");
    if (isSpaceCompartmentShredded(this.deps, space) || isCompartmentShreddedAnywhere(this.deps, space.compartmentId)) throw new FederationError(410, "CompartmentShredded", `Space '${space.id}' was crypto-shredded`);
    if (space.lifecycleState !== "active" || space.status !== "active") throw new FederationError(409, "SpaceUnavailable", `Space '${space.id}' is not active`);
    return space;
  }

  private assertNoLocalPathsInPayload(serializedPayload: string, space: Space): void {
    const prefixes = new Set<string>([this.deps.dataDir, this.secretsDir, ...space.mountedFolders]);
    const home = os.homedir();
    if (home && home.length > 1 && home !== "/") prefixes.add(home);
    for (const prefix of prefixes) {
      if (prefix && prefix.length > 1 && serializedPayload.includes(prefix)) throw new FederationError(422, "HostPathLeakBlocked", "Outbound payload must not contain local host paths");
    }
    if (HOST_PATH_RX.test(serializedPayload)) throw new FederationError(422, "HostPathLeakBlocked", "Outbound payload must not contain filesystem paths");
  }

  private inspectPayloadForSecrets(params: { readonly auth: DaemonAuthContext; readonly space: Space; readonly texts: readonly string[]; readonly sourceKind: "export" | "note"; readonly auditSource: string }): void {
    const sample = params.texts.filter(Boolean).join("\n");
    if (PRIVATE_KEY_MARKER_RX.test(sample)) {
      this.deps.store.emitEvent({ type: "secret.scan_blocked", spaceId: params.space.id, authorityEpoch: this.deps.kernel.getAuthorityEpoch(), payload: { source: params.auditSource, findingCount: 1, kinds: ["private_key_pem"] } });
      throw new FederationError(422, "SecretLeakBlocked", "Private key material is permanently blocked", { findings: [{ kind: "private_key_pem", maskedPreview: "-----BEGIN PRIVATE KEY-----", confidence: "high" }] });
    }
    const callerFw = resolveSensitiveWriteFirewall(this.deps, params.auth, params.space);
    const spaceFw = this.deps.getLeakFirewallForSpace?.(params.space.id) ?? this.deps.leakFirewall;
    const scanner = this.deps.getScannerForSpace?.(params.space.id) ?? this.deps.scanner ?? null;
    const sensitiveCheck = inspectSensitiveWritePayload({ firewall: callerFw, scanner, texts: params.texts, sourceKind: params.sourceKind, includeEntropyFindings: true });
    const spaceVerdict = spaceFw.inspect(sample);
    const globalVerdict = this.deps.leakFirewall.inspect(sample);
    if (!sensitiveCheck.clean || sensitiveCheck.action !== "allow" || spaceVerdict.action !== "allow" || globalVerdict.action !== "allow") {
      const toFinding = (f: (typeof spaceVerdict.findings)[number]): SensitiveWriteFinding => ({ kind: f.kind, maskedPreview: f.maskedPreview, ruleId: f.ruleId, view: f.view, confidence: f.confidence });
      const merged: SensitiveWriteFinding[] = [...sensitiveCheck.findings, ...spaceVerdict.findings.map(toFinding), ...globalVerdict.findings.map(toFinding)];
      this.deps.store.emitEvent({ type: "secret.scan_blocked", spaceId: params.space.id, authorityEpoch: this.deps.kernel.getAuthorityEpoch(), payload: { source: params.auditSource, findingCount: merged.length, kinds: [...new Set(merged.map((f) => f.kind))] } });
      throw new FederationError(422, "SecretLeakBlocked", "Payload blocked by OutboundLeakFirewall (0-byte leak invariant)", { findings: merged });
    }
  }

  private allocateOutboundSequence(peerId: string): number {
    return this.withImmediateTx(() => {
      const row = this.db.prepare(`SELECT status, outbound_sequence FROM federation_peers WHERE peer_id = ?`).get(peerId) as { status: string; outbound_sequence: number } | undefined;
      if (!row || row.status !== "active") throw new FederationError(403, "PeerRevoked", `Peer '${peerId}' is missing or revoked`);
      const next = Number(row.outbound_sequence) + 1;
      this.db.prepare(`UPDATE federation_peers SET outbound_sequence = ? WHERE peer_id = ?`).run(next, peerId);
      return next;
    });
  }

  private async deliverEnvelopeHttp(endpointUrl: string, envelope: SignedFederationEnvelope) {
    const targetUrl = new URL("/api/federation/inbox/receive", endpointUrl);
    const localAllowlist = this.opts.allowLoopbackPeers && isStrictLoopbackHost(targetUrl.hostname) ? [targetUrl.origin] : undefined;
    const policy = { daemonHost: this.deps.daemonHost, daemonPort: this.deps.getDaemonPort?.(), allowPrivateLan: Boolean(this.opts.allowPrivateLanPeers), ...(localAllowlist ? { localAllowlist } : {}), maxRedirects: 0, dnsLookup: this.deps.netDnsLookup };
    const signal = AbortSignal.timeout(Math.max(500, Math.min(60_000, this.opts.deliveryTimeoutMs ?? DEFAULT_DELIVERY_TIMEOUT_MS)));
    const bodyStr = JSON.stringify(envelope);
    try {
      let res: Response;
      if (this.opts.fetchImpl) {
        const port = targetUrl.port ? Number(targetUrl.port) : targetUrl.protocol === "https:" ? 443 : 80;
        await resolveAndValidateHost({ scheme: targetUrl.protocol, hostname: targetUrl.hostname, port, ...policy });
        res = await this.opts.fetchImpl(targetUrl, { method: "POST", headers: { "content-type": "application/json" }, body: bodyStr, redirect: "manual", signal });
      } else {
        res = await createSsrfSafeFetch(policy)(targetUrl, { method: "POST", headers: { "content-type": "application/json" }, body: bodyStr, signal });
      }
      let body: Record<string, unknown> | null = null;
      try { body = (await res.json()) as Record<string, unknown>; } catch { body = null; }
      if (res.ok) {
        const claim = body?.claim as { claimId?: unknown } | undefined;
        return { ok: true, statusCode: res.status, remoteClaimId: typeof claim?.claimId === "string" ? claim.claimId : null };
      }
      return { ok: false, statusCode: res.status, remoteClaimId: null, errorMessage: typeof body?.error === "string" ? body.error : typeof body?.message === "string" ? body.message : `HTTP ${res.status}` };
    } catch (err) {
      if (err instanceof SsrfBlockedError) throw new FederationError(403, "SsrfBlocked", err.message);
      return { ok: false, statusCode: null, remoteClaimId: null, errorMessage: err instanceof Error ? err.message : "FederationHttpDeliveryError" };
    }
  }

  /** Minimal-disclosure outbound handoff: real OutboundLeakFirewall + sensitive guard BEFORE signing (0 bytes signed/sent on hit). */
  async createAndSendHandoff(auth: DaemonAuthContext, rawInput: CreateFederationHandoffRequestInput): Promise<FederationHandoffResult> {
    this.assertHumanAuthority(auth, "Creating an outbound federation handoff");
    const input = parseOrThrow(CreateFederationHandoffRequestSchema, rawInput, "ValidationError", "handoff");
    const peer = this.getPeer(input.peerId);
    if (!peer) throw new FederationError(404, "PeerNotFound", `Peer '${input.peerId}' not found`);
    if (peer.status !== "active") throw new FederationError(403, "PeerRevoked", `Peer '${peer.peerId}' is revoked`);
    const sourceSpaceId = input.sourceSpaceId ?? input.spaceId ?? input.targetSpaceId!;
    const targetSpaceId = input.targetSpaceId ?? input.spaceId ?? input.sourceSpaceId!;
    const space = this.resolveActiveLocalSpace(sourceSpaceId);
    if (!peer.allowedSpaceIds.includes(sourceSpaceId)) throw new FederationError(403, "SpaceNotAuthorizedForPeer", `Space '${sourceSpaceId}' is not in peer allowlist`);

    const canonicalPayloadJson = canonicalJsonStringify(input.payload);
    this.assertNoLocalPathsInPayload(canonicalPayloadJson, space);
    this.inspectPayloadForSecrets({ auth, space, texts: [canonicalPayloadJson], sourceKind: "export", auditSource: "federation.outbound_handoff" });

    const sequenceNumber = this.allocateOutboundSequence(peer.peerId);
    const issuedAtMs = this.nowMs();
    const handoffId = `fh_${crypto.randomBytes(12).toString("hex")}`;
    const unsigned: Omit<SignedFederationEnvelope, "signatureBase64"> = {
      protocolVersion: FEDERATION_PROTOCOL_VERSION, handoffId, kind: input.kind,
      senderInstanceId: this.identityCard.instanceId, senderPublicKeyFingerprint: this.identityCard.keyFingerprintSha256,
      recipientInstanceId: peer.instanceId, targetSpaceId, nonce: crypto.randomBytes(24).toString("base64url"),
      sequenceNumber, issuedAtMs, expiresAtMs: issuedAtMs + input.ttlMs, payload: input.payload, payloadDigestSha256: computePayloadDigestSha256(input.payload),
    };
    const envelope = SignedFederationEnvelopeSchema.parse({ ...unsigned, signatureBase64: crypto.sign(null, buildEnvelopeSigningBytes(unsigned), this.privateKey).toString("base64") });

    let deliveryStatus: OutboundHandoffRecord["deliveryStatus"] = "signed_only";
    let remoteClaimId: string | null = null;
    let remoteStatusCode: number | null = null;
    let remoteError: string | undefined;
    if (input.deliver && peer.endpointUrl) {
      const delivery = await this.deliverEnvelopeHttp(peer.endpointUrl, envelope);
      remoteStatusCode = delivery.statusCode; remoteClaimId = delivery.remoteClaimId;
      deliveryStatus = delivery.ok ? "delivered" : "delivery_failed"; remoteError = delivery.errorMessage;
    }
    this.db.prepare(
      `INSERT INTO federation_outbound_handoffs(handoff_id, peer_id, peer_instance_id, source_space_id, target_space_id, kind, sequence_number, delivery_status, remote_claim_id, remote_status_code, envelope_json, created_at_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(handoffId, peer.peerId, peer.instanceId, sourceSpaceId, targetSpaceId, input.kind, sequenceNumber, deliveryStatus, remoteClaimId, remoteStatusCode, JSON.stringify(envelope), issuedAtMs);
    return { handoff: mapOutboundRow(this.db.prepare(`SELECT * FROM federation_outbound_handoffs WHERE handoff_id = ?`).get(handoffId) as unknown as OutboundRow), ...(remoteError ? { remoteError } : {}) };
  }

  listOutboundHandoffs(auth: DaemonAuthContext, opts?: { readonly spaceId?: string; readonly limit?: number }): OutboundHandoffRecord[] {
    this.assertHumanAuthority(auth, "Listing outbound federation handoffs");
    const limit = Math.max(1, Math.min(200, Math.floor(opts?.limit ?? 50)));
    const rows = opts?.spaceId
      ? (this.db.prepare(`SELECT * FROM federation_outbound_handoffs WHERE source_space_id = ? OR target_space_id = ? ORDER BY created_at_ms DESC, handoff_id ASC LIMIT ?`).all(opts.spaceId, opts.spaceId, limit) as unknown as OutboundRow[])
      : (this.db.prepare(`SELECT * FROM federation_outbound_handoffs ORDER BY created_at_ms DESC, handoff_id ASC LIMIT ?`).all(limit) as unknown as OutboundRow[]);
    return rows.map(mapOutboundRow);
  }

  /** Fail-closed cryptographic inbound receiver: verifies peer/space/Ed25519/digest/TTL/nonce/sequence; writes ONLY to `federation_incoming_claims` with zero local actions. */
  receiveSignedEnvelope(rawEnvelope: unknown): IncomingClaim {
    const envelope = parseOrThrow(SignedFederationEnvelopeSchema, rawEnvelope, "InvalidEnvelope", "envelope");
    if (envelope.recipientInstanceId !== this.identityCard.instanceId) throw new FederationError(403, "RecipientInstanceMismatch", "recipientInstanceId mismatch");
    const peerRow = this.db.prepare(`SELECT * FROM federation_peers WHERE instance_id = ?`).get(envelope.senderInstanceId) as PeerRow | undefined;
    if (!peerRow) throw new FederationError(403, "UntrustedPeer", `Sender '${envelope.senderInstanceId}' is not registered`);
    const peer = mapPeerRow(peerRow);
    if (peer.status !== "active") throw new FederationError(403, "PeerRevoked", `Sender peer '${peer.peerId}' is revoked`);
    if (!peer.allowedSpaceIds.includes(envelope.targetSpaceId)) throw new FederationError(403, "SpaceNotAuthorizedForPeer", `Target space '${envelope.targetSpaceId}' is not authorized`);
    const targetSpace = this.deps.store.getSpace(envelope.targetSpaceId);
    if (!targetSpace || isIsolatedCompartmentId(targetSpace.compartmentId) || targetSpace.lifecycleState !== "active" || targetSpace.status !== "active") throw new FederationError(403, "TargetSpaceUnavailable", `Target space '${envelope.targetSpaceId}' is unavailable`);
    if (isSpaceCompartmentShredded(this.deps, targetSpace) || isCompartmentShreddedAnywhere(this.deps, targetSpace.compartmentId)) throw new FederationError(410, "CompartmentShredded", `Target space '${envelope.targetSpaceId}' was crypto-shredded`);
    if (!timingSafeStringEquals(envelope.senderPublicKeyFingerprint.toLowerCase(), peer.keyFingerprintSha256.toLowerCase())) throw new FederationError(403, "PublicKeyFingerprintMismatch", "Sender key fingerprint mismatch");
    if (!timingSafeStringEquals(computePayloadDigestSha256(envelope.payload), envelope.payloadDigestSha256.toLowerCase())) throw new FederationError(403, "PayloadDigestMismatch", "Envelope payload SHA-256 digest mismatch");
    const sigBuf = Buffer.from(envelope.signatureBase64, "base64");
    if (sigBuf.byteLength !== ED25519_SIGNATURE_BYTES || !crypto.verify(null, buildEnvelopeSigningBytes(envelope), parseEd25519PublicKey(peer.publicKeySpkiPem).keyObject, sigBuf)) {
      throw new FederationError(403, "InvalidSignature", "Ed25519 signature verification failed");
    }
    const now = this.nowMs();
    if (now > envelope.expiresAtMs) throw new FederationError(403, "EnvelopeExpired", "Signed envelope has expired");
    if (envelope.issuedAtMs > now + (this.opts.maxClockSkewMs ?? DEFAULT_MAX_CLOCK_SKEW_MS)) throw new FederationError(403, "EnvelopeNotYetValid", "Envelope issuedAtMs exceeds allowed clock skew");

    const claimId = `fclm_${crypto.randomBytes(12).toString("hex")}`;
    this.withImmediateTx(() => {
      const livePeer = this.db.prepare(`SELECT status, allowed_space_ids_json FROM federation_peers WHERE instance_id = ?`).get(envelope.senderInstanceId) as { status: string; allowed_space_ids_json: string } | undefined;
      if (!livePeer || livePeer.status !== "active") throw new FederationError(403, "PeerRevoked", "Peer was revoked");
      if (!(JSON.parse(livePeer.allowed_space_ids_json) as string[]).includes(envelope.targetSpaceId)) throw new FederationError(403, "SpaceNotAuthorizedForPeer", "Target space authorization revoked");
      if (this.db.prepare(`SELECT 1 FROM federation_incoming_claims WHERE handoff_id = ?`).get(envelope.handoffId) !== undefined) throw new FederationError(409, "DuplicateHandoffId", `Handoff '${envelope.handoffId}' already received`);
      if (this.db.prepare(`SELECT 1 FROM federation_nonces WHERE peer_instance_id = ? AND nonce = ?`).get(envelope.senderInstanceId, envelope.nonce) !== undefined) throw new FederationError(409, "NonceReplayed", "Envelope nonce has already been used");
      const seqRow = this.db.prepare(`SELECT COALESCE(MAX(last_sequence), 0) AS max_seq FROM federation_nonces WHERE peer_instance_id = ?`).get(envelope.senderInstanceId) as { max_seq: number };
      if (envelope.sequenceNumber <= Number(seqRow.max_seq)) throw new FederationError(409, "SequenceRollback", `sequenceNumber ${envelope.sequenceNumber} <= last_sequence ${seqRow.max_seq}`);
      this.db.prepare(`INSERT INTO federation_nonces(peer_instance_id, nonce, sequence_number, last_sequence, expires_at_ms, seen_at_ms) VALUES (?, ?, ?, ?, ?, ?)`).run(envelope.senderInstanceId, envelope.nonce, envelope.sequenceNumber, envelope.sequenceNumber, envelope.expiresAtMs, now);
      this.db.prepare(`INSERT INTO federation_incoming_claims(claim_id, handoff_id, peer_instance_id, target_space_id, trust_status, status, received_at_ms, reviewed_at_ms, review_note, adopted_note_id, envelope_json) VALUES (?, ?, ?, ?, 'peer_asserted', 'pending_review', ?, NULL, NULL, NULL, ?)`).run(claimId, envelope.handoffId, envelope.senderInstanceId, envelope.targetSpaceId, now, JSON.stringify(envelope));
    });
    return mapIncomingClaimRow(this.db.prepare(`SELECT * FROM federation_incoming_claims WHERE claim_id = ?`).get(claimId) as unknown as IncomingClaimRow);
  }

  listIncomingClaims(auth: DaemonAuthContext, opts?: { readonly spaceId?: string; readonly status?: IncomingClaimStatus; readonly limit?: number }): IncomingClaim[] {
    this.assertHumanAuthority(auth, "Listing incoming federation claims");
    const limit = Math.max(1, Math.min(200, Math.floor(opts?.limit ?? 50)));
    const clauses: string[] = []; const args: Array<string | number> = [];
    if (opts?.spaceId) { clauses.push("target_space_id = ?"); args.push(opts.spaceId); }
    if (opts?.status) { clauses.push("status = ?"); args.push(opts.status); }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    return (this.db.prepare(`SELECT * FROM federation_incoming_claims ${where} ORDER BY received_at_ms DESC, claim_id ASC LIMIT ?`).all(...args, limit) as unknown as IncomingClaimRow[]).map(mapIncomingClaimRow);
  }

  getIncomingClaim(auth: DaemonAuthContext, claimId: string): IncomingClaim | null {
    this.assertHumanAuthority(auth, "Reading an incoming federation claim");
    const row = this.db.prepare(`SELECT * FROM federation_incoming_claims WHERE claim_id = ?`).get(claimId) as IncomingClaimRow | undefined;
    return row ? mapIncomingClaimRow(row) : null;
  }

  /** Explicit human review gate (`adopt` | `reject` | `dispute`). Terminal states are immutable; adoption scans via `inspectSensitiveWritePayload` before writing a Note. */
  decideIncomingClaim(auth: DaemonAuthContext, claimId: string, rawDecision: IncomingClaimDecision): FederationDecisionResult {
    this.assertHumanAuthority(auth, "Deciding an incoming federation claim");
    const input = parseOrThrow(IncomingClaimDecisionSchema, rawDecision, "ValidationError", "decision");
    if (this.inFlightDecisions.has(claimId)) throw new FederationError(409, "ClaimDecisionInFlight", `Claim '${claimId}' decision in progress`);
    this.inFlightDecisions.add(claimId);
    try {
      const row = this.db.prepare(`SELECT * FROM federation_incoming_claims WHERE claim_id = ?`).get(claimId) as IncomingClaimRow | undefined;
      if (!row) throw new FederationError(404, "ClaimNotFound", `Incoming claim '${claimId}' not found`);
      const claim = mapIncomingClaimRow(row);
      if (claim.status !== "pending_review") throw new FederationError(409, "ClaimAlreadyDecided", `Incoming claim '${claimId}' is already '${claim.status}'`);
      const now = this.nowMs();
      const reviewNote = input.reviewNote ?? null;
      if (input.decision === "reject" || input.decision === "dispute") {
        const nextStatus: IncomingClaimStatus = input.decision === "reject" ? "rejected" : "disputed";
        const res = this.db.prepare(`UPDATE federation_incoming_claims SET status = ?, reviewed_at_ms = ?, review_note = ? WHERE claim_id = ? AND status = 'pending_review'`).run(nextStatus, now, reviewNote, claimId);
        if (Number(res.changes) !== 1) throw new FederationError(409, "ClaimAlreadyDecided", `Incoming claim '${claimId}' already decided`);
        return { claim: this.getIncomingClaim(auth, claimId)! };
      }
      const space = this.resolveActiveLocalSpace(input.targetSpaceId ?? claim.targetSpaceId);
      const { payload, kind, handoffId } = claim.envelope;
      const noteTitle = (input.noteTitle ?? `[Federation ${kind}] ${payload.subject}`).trim().slice(0, 200);
      const blocks: NoteBlockDraft[] = [
        { kind: "quote", content: `Adopted from peer ${claim.peerInstanceId} (handoff ${handoffId}, trust: peer_asserted -> human_adopted).${reviewNote ? ` Review: ${reviewNote}` : ""}` },
        { kind: "paragraph", content: payload.summary },
        ...(payload.deliverableText ? [{ kind: "paragraph" as const, content: payload.deliverableText }] : []),
        ...(payload.deliverables ?? []).flatMap((item) => [{ kind: "heading" as const, headingLevel: 3 as const, content: item.label }, { kind: "paragraph" as const, content: item.content }]),
        ...(payload.referenceIds.length > 0 ? [{ kind: "paragraph" as const, content: `References: ${payload.referenceIds.join(", ")}` }] : []),
      ];
      this.inspectPayloadForSecrets({ auth, space, texts: [noteTitle, ...blocks.map((b) => b.content), ...(reviewNote ? [reviewNote] : [])], sourceKind: "note", auditSource: "federation.adopt_claim" });
      const adoptedNote = this.deps.noteStore.createNote({ spaceId: space.id, compartmentId: space.compartmentId, title: noteTitle, author: "user", actorId: deriveActorId(auth), tags: ["federation", `federation-${kind}`], blocks, nowMs: now });
      const upd = this.db.prepare(`UPDATE federation_incoming_claims SET status = 'adopted', reviewed_at_ms = ?, review_note = ?, adopted_note_id = ? WHERE claim_id = ? AND status = 'pending_review'`).run(now, reviewNote, adoptedNote.id, claimId);
      if (Number(upd.changes) !== 1) throw new FederationError(409, "ClaimAlreadyDecided", `Incoming claim '${claimId}' already decided`);
      this.deps.store.emitEvent({ type: "note.created", spaceId: space.id, entityId: adoptedNote.id, authorityEpoch: this.deps.kernel.getAuthorityEpoch(), payload: { source: "federation.adopt_claim", claimId, handoffId } });
      return { claim: this.getIncomingClaim(auth, claimId)!, adoptedNote };
    } finally { this.inFlightDecisions.delete(claimId); }
  }

  /** Space Forget physical erasure: deletes incoming/outbound federation rows, strips peer allowlists, and vacuums to 0-byte residue. */
  purgeBySpaceId(spaceId: string, opts?: { readonly skipVacuum?: boolean }): FederationSpacePurgeResult {
    const deletedEntityIds: string[] = [];
    const now = this.nowMs();
    const res = this.withImmediateTx(() => {
      for (const r of this.db.prepare(`SELECT claim_id, handoff_id FROM federation_incoming_claims WHERE target_space_id = ?`).all(spaceId) as Array<{ claim_id: string; handoff_id: string }>) deletedEntityIds.push(r.claim_id, r.handoff_id);
      for (const r of this.db.prepare(`SELECT handoff_id FROM federation_outbound_handoffs WHERE source_space_id = ? OR target_space_id = ?`).all(spaceId, spaceId) as Array<{ handoff_id: string }>) deletedEntityIds.push(r.handoff_id);
      const deletedIncomingClaims = Number(this.db.prepare(`DELETE FROM federation_incoming_claims WHERE target_space_id = ?`).run(spaceId).changes);
      const deletedOutboundHandoffs = Number(this.db.prepare(`DELETE FROM federation_outbound_handoffs WHERE source_space_id = ? OR target_space_id = ?`).run(spaceId, spaceId).changes);
      const updPeer = this.db.prepare(`UPDATE federation_peers SET allowed_space_ids_json = ?, updated_at_ms = ? WHERE peer_id = ?`);
      let strippedPeerAllowlists = 0;
      for (const p of this.db.prepare(`SELECT peer_id, allowed_space_ids_json FROM federation_peers`).all() as Array<{ peer_id: string; allowed_space_ids_json: string }>) {
        const spaces = JSON.parse(p.allowed_space_ids_json) as string[];
        if (!spaces.includes(spaceId)) continue;
        updPeer.run(JSON.stringify(spaces.filter((s) => s !== spaceId)), now, p.peer_id);
        strippedPeerAllowlists += 1;
      }
      return { deletedIncomingClaims, deletedOutboundHandoffs, strippedPeerAllowlists };
    }, true);
    if (!opts?.skipVacuum) runStrictWalTruncateAndVacuum(this.db, `federation:${spaceId}`);
    return { ...res, deletedEntityIds: [...new Set(deletedEntityIds)] };
  }
}

/** Creates a `ShredParticipant` adapter so Space Forget physically erases federation records with 0-byte residue. */
export function createFederationShredParticipant(service: FederationService): ShredParticipant {
  return {
    id: "builtin:federation", priority: 38, phase: "post_store_purge",
    purge(ctx) {
      if (!ctx.spaceId || (ctx.store && !service.ownsStore(ctx.store))) return { deletedRows: 0, scrubbedItems: 0 };
      const res = service.purgeBySpaceId(ctx.spaceId, { skipVacuum: true });
      return { deletedRows: res.deletedIncomingClaims + res.deletedOutboundHandoffs, scrubbedItems: res.strippedPeerAllowlists, extraEntityIds: res.deletedEntityIds, detail: { deletedIncomingClaims: res.deletedIncomingClaims, deletedOutboundHandoffs: res.deletedOutboundHandoffs, strippedPeerAllowlists: res.strippedPeerAllowlists } };
    },
  };
}
const federationServicesByDaemonStore = new WeakMap<DaemonStore, FederationService>();
/** Multi-daemon-safe helper attaching a `FederationService` to the default `ShredParticipantRegistry`. */
export function attachFederationServiceForShred(store: DaemonStore, service: FederationService): () => void {
  federationServicesByDaemonStore.set(store, service);
  const template = createFederationShredParticipant(service);
  getDefaultShredParticipantRegistry().register({ id: template.id, priority: template.priority, phase: template.phase, purge(ctx) { const a = federationServicesByDaemonStore.get(ctx.store); return a ? createFederationShredParticipant(a).purge(ctx) : undefined; } }, { replace: true });
  return () => { if (federationServicesByDaemonStore.get(store) === service) federationServicesByDaemonStore.delete(store); };
}
