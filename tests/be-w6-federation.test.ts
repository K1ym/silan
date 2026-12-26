import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Hono } from "hono";
import { createNodeHonoHandler } from "../apps/daemon/src/http-bridge.ts";
import { createDaemon } from "../apps/daemon/src/index.ts";
import { isFederationInboxReceivePath, registerFederationRoutes } from "../apps/daemon/src/routes/federation.ts";
import {
  attachFederationServiceForShred, buildEnvelopeSigningBytes, computePayloadDigestSha256,
  computePublicKeyFingerprintSha256, FederationService,
} from "../apps/daemon/src/services/federation-service.ts";
import type { DaemonAuthContext, DaemonHandle, DaemonVariables } from "../apps/daemon/src/types.ts";
import type {
  FederationClaimPayload, FederationIdentityCard, FederationPeer, IncomingClaim,
  OutboundHandoffRecord, SignedFederationEnvelope,
} from "../packages/contracts/src/index.ts";

interface DualNodeHarness {
  readonly dir: string; readonly daemon: DaemonHandle; readonly fedService: FederationService; readonly fedUrl: string;
  readonly daemonReq: <T>(method: string, urlPath: string, body?: unknown) => Promise<{ status: number; data: T }>;
  readonly fedReq: <T>(method: string, urlPath: string, body?: unknown, opts?: { auth?: boolean; role?: "human" | "agent" }) => Promise<{ status: number; data: T }>;
  close(): Promise<void>;
}

async function createRealFederationInstance(label: string): Promise<DualNodeHarness> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `silan-w6c-${label}-`));
  const daemon = await createDaemon({ dataDir: dir, port: 0, watchS2Assets: false });
  const tok = daemon.authToken!;
  const fedService = new FederationService(
    {
      db: daemon.store.getDatabase(), dataDir: dir, secretsDir: daemon.kekManager.secretsDir,
      kernel: daemon.kernel, store: daemon.store, memoryStore: daemon.memoryStore, noteStore: daemon.noteStore,
      leakFirewall: daemon.leakFirewall, scanner: daemon.scanner,
      daemonHost: daemon.host, getDaemonPort: () => daemon.port,
    },
    { displayName: `Instance ${label.toUpperCase()}`, allowLoopbackPeers: true },
  );
  const detachShred = attachFederationServiceForShred(daemon.store, fedService);

  const app = new Hono<{ Variables: DaemonVariables }>();
  app.use("/api/*", async (c, next) => {
    if (isFederationInboxReceivePath(c.req.path)) { await next(); return; }
    const role = c.req.header("x-test-role");
    if (role === "agent") {
      c.set("auth", { ok: true, principal: "agent:silan", isHuman: false, spaceId: "sp_collab" } as DaemonAuthContext);
      await next();
      return;
    }
    if (c.req.header("authorization") !== `Bearer ${tok}`) return c.json({ error: "Unauthorized" }, 401);
    c.set("auth", { ok: true, principal: `human:${label}`, isHuman: true, authMethod: "header" });
    await next();
  });
  registerFederationRoutes(app, { store: daemon.store, nowMs: () => Date.now() }, { federationService: fedService });

  const srv = http.createServer(createNodeHonoHandler({ app, bindHost: "127.0.0.1" }));
  await new Promise<void>((resolve, reject) => { srv.once("error", reject); srv.listen(0, "127.0.0.1", () => resolve()); });
  const fedUrl = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;

  const jsonFetch = async <T>(base: string, method: string, urlPath: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(`${base}${urlPath}`, { method, headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    return { status: res.status, data: (await res.json()) as T };
  };

  return {
    dir, daemon, fedService, fedUrl,
    daemonReq: <T>(method: string, urlPath: string, body?: unknown) => jsonFetch<T>(daemon.url, method, urlPath, body, { authorization: `Bearer ${tok}` }),
    fedReq: <T>(method: string, urlPath: string, body?: unknown, opts?: { auth?: boolean; role?: "human" | "agent" }) => {
      const headers: Record<string, string> = opts?.role === "agent" ? { "x-test-role": "agent" } : opts?.auth !== false ? { authorization: `Bearer ${tok}` } : {};
      return jsonFetch<T>(fedUrl, method, urlPath, body, headers);
    },
    async close() {
      detachShred();
      await new Promise<void>((resolve) => { srv.closeAllConnections?.(); srv.close(() => resolve()); });
      await daemon.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

function signCustomEnvelope(p: {
  senderInstanceId: string; publicKeySpkiPem: string; privateKey: crypto.KeyObject;
  recipientInstanceId: string; targetSpaceId: string; sequenceNumber: number;
  kind?: SignedFederationEnvelope["kind"]; nonce?: string; handoffId?: string;
  issuedAtMs?: number; expiresAtMs?: number; payload?: FederationClaimPayload;
}): SignedFederationEnvelope {
  const now = Date.now();
  const payload: FederationClaimPayload = p.payload ?? { subject: "Adversarial probe", summary: "Signed envelope test payload", referenceIds: [] };
  const unsigned: Omit<SignedFederationEnvelope, "signatureBase64"> = {
    protocolVersion: 1, handoffId: p.handoffId ?? `fh_probe_${crypto.randomBytes(8).toString("hex")}`, kind: p.kind ?? "proposal",
    senderInstanceId: p.senderInstanceId, senderPublicKeyFingerprint: computePublicKeyFingerprintSha256(p.publicKeySpkiPem),
    recipientInstanceId: p.recipientInstanceId, targetSpaceId: p.targetSpaceId, nonce: p.nonce ?? crypto.randomBytes(24).toString("base64url"),
    sequenceNumber: p.sequenceNumber, issuedAtMs: p.issuedAtMs ?? now, expiresAtMs: p.expiresAtMs ?? now + 60_000,
    payload, payloadDigestSha256: computePayloadDigestSha256(payload),
  };
  return { ...unsigned, signatureBase64: crypto.sign(null, buildEnvelopeSigningBytes(unsigned), p.privateKey).toString("base64") };
}

test("BE-W6-C: Dual independent daemons complete 3 real handoffs, isolate foreign claims, block tampering/replay/unauthorized spaces, enforce real OutboundLeakFirewall, and 0-byte Space Forget", async (t) => {
  const instA = await createRealFederationInstance("a");
  const instB = await createRealFederationInstance("b");
  t.after(async () => { await instA.close(); await instB.close(); });

  // 1. Verify persistent 0600 Ed25519 identity files & zero private-key leakage via identity endpoint
  const idFileA = path.join(instA.daemon.kekManager.secretsDir, "federation-identity.json");
  assert.equal(fs.statSync(idFileA).mode & 0o777, 0o600);
  const idARes = await instA.fedReq<{ identity: FederationIdentityCard }>("GET", "/api/federation/identity");
  const idBRes = await instB.fedReq<{ identity: FederationIdentityCard }>("GET", "/api/federation/identity");
  assert.equal(idARes.status, 200);
  assert.equal(idBRes.status, 200);
  assert.equal(JSON.stringify(idARes.data).includes("PRIVATE KEY"), false);
  const idA = idARes.data.identity;
  const idB = idBRes.data.identity;
  assert.notEqual(idA.instanceId, idB.instanceId);
  const reloadedA = new FederationService({ db: instA.daemon.store.getDatabase(), dataDir: instA.dir, secretsDir: instA.daemon.kekManager.secretsDir, kernel: instA.daemon.kernel, store: instA.daemon.store, memoryStore: instA.daemon.memoryStore, noteStore: instA.daemon.noteStore, leakFirewall: instA.daemon.leakFirewall });
  assert.equal(reloadedA.getIdentityCard().instanceId, idA.instanceId);
  assert.equal(reloadedA.getIdentityCard().keyFingerprintSha256, idA.keyFingerprintSha256);

  // Create isolated Spaces on A and B: sp_collab (authorized) & sp_*_private (unauthorized)
  const spACollab = (await instA.daemonReq<{ space: { id: string; compartmentId: string } }>("POST", "/api/spaces", { id: "sp_collab", name: "Collab A" })).data.space;
  const spAPrivate = (await instA.daemonReq<{ space: { id: string; compartmentId: string } }>("POST", "/api/spaces", { id: "sp_a_private", name: "Private A" })).data.space;
  const spBCollab = (await instB.daemonReq<{ space: { id: string; compartmentId: string } }>("POST", "/api/spaces", { id: "sp_collab", name: "Collab B" })).data.space;
  const spBPrivate = (await instB.daemonReq<{ space: { id: string; compartmentId: string } }>("POST", "/api/spaces", { id: "sp_b_private", name: "Private B" })).data.space;

  // Non-human agent denied; SSRF endpoints (cloud IMDS & self daemon port) rejected fail-closed
  assert.equal((await instA.fedReq("POST", "/api/federation/peers", { instanceId: idB.instanceId, displayName: "B", publicKeySpkiPem: idB.publicKeySpkiPem, allowedSpaceIds: [spACollab.id] }, { role: "agent" })).status, 403);
  assert.equal((await instA.fedReq("POST", "/api/federation/peers", { instanceId: idB.instanceId, displayName: "B", publicKeySpkiPem: idB.publicKeySpkiPem, endpointUrl: "http://169.254.169.254/latest", allowedSpaceIds: [spACollab.id] })).status, 403);
  assert.equal((await instA.fedReq("POST", "/api/federation/peers", { instanceId: idB.instanceId, displayName: "B", publicKeySpkiPem: idB.publicKeySpkiPem, endpointUrl: instA.daemon.url, allowedSpaceIds: [spACollab.id] })).status, 403);

  // Exchange public cards & register mutually trusted peers restricted to sp_collab
  const regBonA = await instA.fedReq<{ peer: FederationPeer }>("POST", "/api/federation/peers", {
    instanceId: idB.instanceId, displayName: idB.displayName, publicKeySpkiPem: idB.publicKeySpkiPem,
    keyFingerprintSha256: idB.keyFingerprintSha256, endpointUrl: instB.fedUrl, allowedSpaceIds: [spACollab.id],
  });
  const regAonB = await instB.fedReq<{ peer: FederationPeer }>("POST", "/api/federation/peers", {
    instanceId: idA.instanceId, displayName: idA.displayName, publicKeySpkiPem: idA.publicKeySpkiPem,
    keyFingerprintSha256: idA.keyFingerprintSha256, endpointUrl: instA.fedUrl, allowedSpaceIds: [spBCollab.id],
  });
  assert.equal(regBonA.status, 201);
  assert.equal(regAonB.status, 201);
  const peerB = regBonA.data.peer;
  const peerA = regAonB.data.peer;

  const snapshotSideEffects = (h: DualNodeHarness, spaceId: string) => ({
    notes: h.daemon.noteStore.listNotes({ spaceId }).length,
    memories: (h.daemon.memoryStore.getDatabase().prepare(`SELECT COUNT(*) AS n FROM memory_entries`).get() as { n: number }).n,
    commitments: h.daemon.commitmentStore.listCommitments({ spaceId }).length,
    margins: h.daemon.marginNoteStore.listMarginNotes({ spaceId }).length,
    chainCount: h.daemon.kernel.validateChain().count,
  });
  const baselineA = snapshotSideEffects(instA, spACollab.id);
  const baselineB = snapshotSideEffects(instB, spBCollab.id);

  // 2. Three real cross-instance HTTP handoffs: (1) A->B proposal, (2) B->A deliverable, (3) A->B receipt
  const canaryProposal = "FED_CANARY_PROPOSAL_7711";
  const canaryDeliverable = "FED_CANARY_DELIVERABLE_8822";
  const canaryReceipt = "FED_CANARY_RECEIPT_9933";

  const h1 = await instA.fedReq<{ handoff: OutboundHandoffRecord; envelope: SignedFederationEnvelope }>("POST", "/api/federation/handoffs", {
    peerId: peerB.peerId, targetSpaceId: spBCollab.id, kind: "proposal",
    payload: { subject: "Design milestone proposal", summary: `Agreed scope ${canaryProposal}`, deliverableText: "Deliver updated menu pricing sheet.", referenceIds: ["ref_m1"] },
  });
  assert.equal(h1.status, 201);
  assert.equal(h1.data.handoff.deliveryStatus, "delivered");
  assert.equal(h1.data.handoff.sequenceNumber, 1);

  const h2 = await instB.fedReq<{ handoff: OutboundHandoffRecord; envelope: SignedFederationEnvelope }>("POST", "/api/federation/handoffs", {
    peerId: peerA.peerId, targetSpaceId: spACollab.id, kind: "deliverable",
    payload: { subject: "Milestone deliverable package", summary: `Completed ${canaryDeliverable}`, deliverables: [{ label: "Pricing Table", content: "Latte: 28, Pour-over: 36" }], referenceIds: ["ref_m1"], inReplyToHandoffId: h1.data.handoff.handoffId },
  });
  assert.equal(h2.status, 201);
  assert.equal(h2.data.handoff.deliveryStatus, "delivered");
  assert.equal(h2.data.handoff.sequenceNumber, 1);

  const h3 = await instA.fedReq<{ handoff: OutboundHandoffRecord; envelope: SignedFederationEnvelope }>("POST", "/api/federation/handoffs", {
    peerId: peerB.peerId, targetSpaceId: spBCollab.id, kind: "receipt",
    payload: { subject: "Deliverable acceptance receipt", summary: `Confirmed receipt ${canaryReceipt}`, referenceIds: ["ref_m1"], inReplyToHandoffId: h2.data.handoff.handoffId },
  });
  assert.equal(h3.status, 201);
  assert.equal(h3.data.handoff.deliveryStatus, "delivered");
  assert.equal(h3.data.handoff.sequenceNumber, 2);

  // Foreign-claim isolation iron law: ZERO local notes/memories/commitments/margin notes/kernel effects triggered on A or B!
  assert.deepStrictEqual(snapshotSideEffects(instA, spACollab.id), baselineA);
  assert.deepStrictEqual(snapshotSideEffects(instB, spBCollab.id), baselineB);

  const inboxB = await instB.fedReq<{ claims: IncomingClaim[] }>("GET", `/api/federation/inbox?spaceId=${spBCollab.id}`);
  const inboxA = await instA.fedReq<{ claims: IncomingClaim[] }>("GET", `/api/federation/inbox?spaceId=${spACollab.id}`);
  assert.equal(inboxB.data.claims.length, 2);
  assert.equal(inboxA.data.claims.length, 1);
  assert.ok(inboxB.data.claims.every((c) => c.trustStatus === "peer_asserted" && c.status === "pending_review"));
  assert.equal(inboxA.data.claims[0]!.trustStatus, "peer_asserted");

  // Explicit human decision gate: agent denied; human adopt creates reviewed Note; terminal state immutable
  const claimB1 = inboxB.data.claims.find((c) => c.handoffId === h1.data.handoff.handoffId)!;
  const claimB3 = inboxB.data.claims.find((c) => c.handoffId === h3.data.handoff.handoffId)!;
  assert.equal((await instB.fedReq("POST", `/api/federation/inbox/${claimB1.claimId}/decide`, { decision: "adopt" }, { role: "agent" })).status, 403);
  const adopted = await instB.fedReq<{ claim: IncomingClaim; adoptedNote: { id: string; title: string } }>("POST", `/api/federation/inbox/${claimB1.claimId}/decide`, {
    decision: "adopt", reviewNote: "Approved by owner",
  });
  assert.equal(adopted.status, 200);
  assert.equal(adopted.data.claim.status, "adopted");
  assert.ok(adopted.data.claim.adoptedNoteId);
  assert.equal(instB.daemon.noteStore.listNotes({ spaceId: spBCollab.id }).length, baselineB.notes + 1);
  assert.equal((await instB.fedReq("POST", `/api/federation/inbox/${claimB1.claimId}/decide`, { decision: "reject" })).status, 409);

  const disputed = await instB.fedReq<{ claim: IncomingClaim }>("POST", `/api/federation/inbox/${claimB3.claimId}/decide`, { decision: "dispute", reviewNote: "Check receipt total" });
  assert.equal(disputed.status, 200);
  assert.equal(disputed.data.claim.status, "disputed");
  assert.equal(disputed.data.claim.adoptedNoteId, null);

  // 3. Cryptographic & authorization adversarial interception (zero cookies, real Ed25519)
  const tampered = structuredClone(h1.data.envelope);
  tampered.payload.summary = "TAMPERED_SUMMARY";
  assert.equal((await instB.fedReq("POST", "/api/federation/inbox/receive", tampered, { auth: false })).status, 403);

  const forgedSig = { ...h1.data.envelope, handoffId: "fh_forged_1", nonce: "forged_nonce_0123456789", sequenceNumber: 99, signatureBase64: crypto.randomBytes(64).toString("base64") };
  assert.equal((await instB.fedReq("POST", "/api/federation/inbox/receive", forgedSig, { auth: false })).status, 403);

  // Replay exact A->B envelope #1 -> 409
  assert.equal((await instB.fedReq("POST", "/api/federation/inbox/receive", h1.data.envelope, { auth: false })).status, 409);

  // Untrusted unregistered peer -> 403
  const rogue = crypto.generateKeyPairSync("ed25519");
  const roguePem = rogue.publicKey.export({ type: "spki", format: "pem" }).toString().trim();
  assert.equal((await instB.fedReq("POST", "/api/federation/inbox/receive", signCustomEnvelope({ senderInstanceId: "inst_rogue_1", publicKeySpkiPem: roguePem, privateKey: rogue.privateKey, recipientInstanceId: idB.instanceId, targetSpaceId: spBCollab.id, sequenceNumber: 1 }), { auth: false })).status, 403);

  // Register trusted Peer C on B to test valid-signature nonce replay, sequence rollback, unauthorized spaceId, expiry & revocation
  const peerCKeys = crypto.generateKeyPairSync("ed25519");
  const peerCPem = peerCKeys.publicKey.export({ type: "spki", format: "pem" }).toString().trim();
  const peerCReg = await instB.fedReq<{ peer: FederationPeer }>("POST", "/api/federation/peers", { instanceId: "inst_peer_c", displayName: "Peer C", publicKeySpkiPem: peerCPem, allowedSpaceIds: [spBCollab.id] });
  assert.equal(peerCReg.status, 201);
  const fixedNonce = "peer_c_fixed_nonce_123456";
  assert.equal((await instB.fedReq("POST", "/api/federation/inbox/receive", signCustomEnvelope({ senderInstanceId: "inst_peer_c", publicKeySpkiPem: peerCPem, privateKey: peerCKeys.privateKey, recipientInstanceId: idB.instanceId, targetSpaceId: spBCollab.id, sequenceNumber: 5, nonce: fixedNonce }), { auth: false })).status, 201);
  // Same nonce with higher seq -> 409 NonceReplayed
  assert.equal((await instB.fedReq("POST", "/api/federation/inbox/receive", signCustomEnvelope({ senderInstanceId: "inst_peer_c", publicKeySpkiPem: peerCPem, privateKey: peerCKeys.privateKey, recipientInstanceId: idB.instanceId, targetSpaceId: spBCollab.id, sequenceNumber: 6, nonce: fixedNonce }), { auth: false })).status, 409);
  // Sequence rollback (4 <= 5) with fresh nonce -> 409 SequenceRollback
  assert.equal((await instB.fedReq("POST", "/api/federation/inbox/receive", signCustomEnvelope({ senderInstanceId: "inst_peer_c", publicKeySpkiPem: peerCPem, privateKey: peerCKeys.privateKey, recipientInstanceId: idB.instanceId, targetSpaceId: spBCollab.id, sequenceNumber: 4 }), { auth: false })).status, 409);
  // Unauthorized targetSpaceId (sp_b_private) -> 403 SpaceNotAuthorizedForPeer
  assert.equal((await instB.fedReq("POST", "/api/federation/inbox/receive", signCustomEnvelope({ senderInstanceId: "inst_peer_c", publicKeySpkiPem: peerCPem, privateKey: peerCKeys.privateKey, recipientInstanceId: idB.instanceId, targetSpaceId: spBPrivate.id, sequenceNumber: 6 }), { auth: false })).status, 403);
  // Expired envelope -> 403 EnvelopeExpired
  assert.equal((await instB.fedReq("POST", "/api/federation/inbox/receive", signCustomEnvelope({ senderInstanceId: "inst_peer_c", publicKeySpkiPem: peerCPem, privateKey: peerCKeys.privateKey, recipientInstanceId: idB.instanceId, targetSpaceId: spBCollab.id, sequenceNumber: 6, issuedAtMs: Date.now() - 120_000, expiresAtMs: Date.now() - 10_000 }), { auth: false })).status, 403);
  // Revoke peer C -> immediately blocks subsequent valid envelope (403 PeerRevoked)
  assert.equal((await instB.fedReq("DELETE", `/api/federation/peers/${peerCReg.data.peer.peerId}`)).status, 200);
  assert.equal((await instB.fedReq("POST", "/api/federation/inbox/receive", signCustomEnvelope({ senderInstanceId: "inst_peer_c", publicKeySpkiPem: peerCPem, privateKey: peerCKeys.privateKey, recipientInstanceId: idB.instanceId, targetSpaceId: spBCollab.id, sequenceNumber: 6 }), { auth: false })).status, 403);
  // Outbound unauthorized space on A -> 403 SpaceNotAuthorizedForPeer
  assert.equal((await instA.fedReq("POST", "/api/federation/handoffs", { peerId: peerB.peerId, sourceSpaceId: spAPrivate.id, targetSpaceId: spBCollab.id, kind: "proposal", payload: { subject: "Unauthorized", summary: "Blocked space" } })).status, 403);

  // 4. Private content zero-leak (REAL OutboundLeakFirewall, zero mocks) & 0-byte Space Forget
  const vaultSecret = "VAULT-FED-TOP-SECRET-847291-XYZ";
  const storeSec = await instA.daemonReq("POST", "/api/secrets", { name: "FED_VAULT_CANARY", value: vaultSecret, kind: "api_key", spaceId: spACollab.id });
  assert.equal(storeSec.status, 201);
  const outCountBefore = instA.fedService.listOutboundHandoffs({ ok: true, isHuman: true }).length;
  const inBCountBefore = (await instB.fedReq<{ claims: IncomingClaim[] }>("GET", `/api/federation/inbox?spaceId=${spBCollab.id}`)).data.claims.length;

  const leakVault = await instA.fedReq<{ error: string; findings?: unknown[] }>("POST", "/api/federation/handoffs", {
    peerId: peerB.peerId, targetSpaceId: spBCollab.id, kind: "deliverable",
    payload: { subject: "Leaky payload", summary: `Do not send ${vaultSecret}` },
  });
  assert.equal(leakVault.status, 422);
  assert.equal(leakVault.data.error, "SecretLeakBlocked");
  assert.equal(JSON.stringify(leakVault.data).includes(vaultSecret), false, "Error must not echo plaintext Vault secret");

  const leakPattern = await instA.fedReq<{ error: string }>("POST", "/api/federation/handoffs", {
    peerId: peerB.peerId, targetSpaceId: spBCollab.id, kind: "deliverable",
    payload: { subject: "Credential pattern", summary: "Use key sk-proj-AbCdEfGhIjKlMnOpQrStUvWxYz123456" },
  });
  assert.equal(leakPattern.status, 422);
  assert.equal(leakPattern.data.error, "SecretLeakBlocked");

  const leakPath = await instA.fedReq<{ error: string }>("POST", "/api/federation/handoffs", {
    peerId: peerB.peerId, targetSpaceId: spBCollab.id, kind: "deliverable",
    payload: { subject: "Host path", summary: `File located at ${instA.dir}/daemon.sqlite` },
  });
  assert.equal(leakPath.status, 422);
  assert.equal(leakPath.data.error, "HostPathLeakBlocked");

  // 0 bytes signed, 0 outbound rows created, 0 inbound claims delivered on B
  assert.equal(instA.fedService.listOutboundHandoffs({ ok: true, isHuman: true }).length, outCountBefore);
  assert.equal((await instB.fedReq<{ claims: IncomingClaim[] }>("GET", `/api/federation/inbox?spaceId=${spBCollab.id}`)).data.claims.length, inBCountBefore);

  // Space Forget on BOTH instances -> 0 federation rows & 0-byte physical residue in daemon.sqlite / cognition.sqlite
  assert.equal((await instA.daemonReq("POST", `/api/compartments/${spACollab.compartmentId}/shred`, {})).status, 200);
  assert.equal((await instB.daemonReq("POST", `/api/compartments/${spBCollab.compartmentId}/shred`, {})).status, 200);
  for (const [inst, canaries] of [
    [instA, [canaryProposal, canaryDeliverable, canaryReceipt, h1.data.handoff.handoffId, h2.data.handoff.handoffId, h3.data.handoff.handoffId]],
    [instB, [canaryProposal, canaryDeliverable, canaryReceipt, claimB1.claimId, claimB3.claimId]],
  ] as const) {
    const db = inst.daemon.store.getDatabase();
    assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM federation_incoming_claims WHERE target_space_id = ?`).get("sp_collab") as { n: number }).n, 0);
    assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM federation_outbound_handoffs WHERE source_space_id = ? OR target_space_id = ?`).get("sp_collab", "sp_collab") as { n: number }).n, 0);
    const rawDaemonDb = fs.readFileSync(path.join(inst.dir, "daemon.sqlite"));
    for (const c of canaries) assert.equal(rawDaemonDb.includes(c), false, `0-byte daemon.sqlite residue failed for ${c}`);
    assert.equal(inst.fedService.listPeers().some((p) => p.allowedSpaceIds.includes("sp_collab")), false);
  }
  assert.equal(fs.readFileSync(path.join(instB.dir, "cognition.sqlite")).includes(canaryProposal), false);
});
