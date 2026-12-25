import { z } from "zod";
import {
  E2eeEnvelopeV1Schema,
  SHARED_SPACE_MAX_MEMBERS,
  SharedSpaceMemberSchema,
  type E2eeEnvelopeV1,
  type SharedSpace,
  type SharedSpaceMember,
} from "../../../../packages/contracts/src/index.ts";
import type { Microkernel } from "../../../../packages/kernel/src/index.ts";
import {
  MemorySuppressedError,
  runStrictWalTruncateAndVacuum,
  type MemoryProjectionStore,
} from "../../../../packages/memory/src/index.ts";
import {
  decryptSharedSpacePayload,
  E2eeEnvelopeError,
  encryptSharedSpacePayload,
  isHostOnlySharedControlMsg,
  openE2eeEnvelope,
  parseSharedSpaceRecordId,
  sealE2eeEnvelope,
  SHARED_SPACE_SYNC_PORT_ID,
  type NodeIdentityKeypair,
  type NodePublicIdentity,
} from "../../../../packages/ports/src/index.ts";
import { zeroBuffer } from "../../../../packages/secrets/src/index.ts";
import { inspectRing0CompartmentRecords, inspectRing0RecordCompartment } from "../stores/ring0-inspect.ts";
import type { DaemonStore } from "../stores/daemon-store.ts";
import type { SharedSpaceStore } from "../stores/shared-spaces.ts";

const SharedKeyRotateWireSchema = z
  .object({
    spaceId: z.string().min(1),
    keyEpoch: z.number().int().min(1),
    spaceKeyB64: z.string().min(1),
    hostPubId: z.string().min(1),
    members: z.array(SharedSpaceMemberSchema).min(1).max(32),
    reason: z.string().max(256).optional(),
  })
  .strict();

const SharedMemberUpdateWireSchema = z
  .object({
    spaceId: z.string().min(1),
    members: z.array(SharedSpaceMemberSchema).min(1).max(32),
  })
  .strict();

const DEFAULT_ENVELOPE_TTL_MS = 10 * 60_000;

export type SharedIngestResult =
  | { ok: true; msgType: string; spaceId: string; status: string; recordId?: string; spaceSeq?: number }
  | { ok: false; status: 400 | 403 | 404 | 409; code: string; error: string };

export interface SharedDeltaWirePayload {
  spaceId: string;
  spaceSeq: number;
  recordId: string;
  recordKind: "excerpt" | "note_patch" | "memory" | "decision";
  keyEpoch: number;
  nonceB64: string;
  ciphertextB64: string;
  createdAtMs: number;
}

export interface SharedDeltaPlainPayload {
  kind: "excerpt" | "note_patch" | "memory" | "decision";
  title: string;
  body: string;
  sha256: string;
  authorPubId: string;
}

export interface SharedTombstoneWirePayload {
  spaceId: string;
  recordIds: string[];
  remoteEpoch: number;
  tombstoneWholeSpace?: boolean;
}

export interface SharedAckWirePayload {
  spaceId: string;
  ackedSpaceSeq: number;
  keyEpoch: number;
  ackedTombstoneRecordIds?: string[];
  resumeFromSeq?: number;
  needKeySync?: boolean;
}

function deleteProjectedMemoriesForTruthRecord(memoryStore: MemoryProjectionStore, recordId: string): number {
  const cogDb = memoryStore.getDatabase();
  const memIds = (
    cogDb.prepare(`SELECT id FROM memory_entries WHERE truth_record_id = ?`).all(recordId) as Array<{ id: string }>
  ).map((r) => r.id);
  if (memIds.length === 0) return 0;
  let purged = 0;
  cogDb.exec("BEGIN IMMEDIATE");
  try {
    for (const mid of memIds) {
      cogDb.prepare(`DELETE FROM memory_fts WHERE entry_id = ?`).run(mid);
      cogDb.prepare(`DELETE FROM entity_provenance_edges WHERE src_id = ? OR dst_id = ?`).run(mid, mid);
      purged += Number(cogDb.prepare(`DELETE FROM memory_entries WHERE id = ?`).run(mid).changes);
    }
    if (purged > 0) cogDb.exec(`INSERT INTO memory_fts(memory_fts) VALUES('optimize')`);
    cogDb.exec("COMMIT");
  } catch (err) {
    try { cogDb.exec("ROLLBACK"); } catch { /* ignore */ }
    throw err;
  }
  return purged;
}

/**
 * Purges projected `shared_space_records`, `shared_space_sync_log`, and `memory_entries`/`memory_fts`/
 * `entity_provenance_edges` for a tombstoned/shredded Ring-0 record, running WAL TRUNCATE + VACUUM
 * across all affected SQLite stores (`RT-E3-R2-B1`).
 */
export function purgeTombstonedSharedRecordProjections(params: {
  kernel: Microkernel;
  store: DaemonStore;
  memoryStore: MemoryProjectionStore;
  sharedSpaces: SharedSpaceStore;
  recordId: string;
  vacuumKernel?: boolean;
}): { purgedDaemonRows: number; purgedMemoryRows: number } {
  const purgedDaemonRows = params.sharedSpaces.deleteSyncRecord(params.recordId);
  const purgedMemoryRows = deleteProjectedMemoriesForTruthRecord(params.memoryStore, params.recordId);
  if (purgedMemoryRows > 0) {
    runStrictWalTruncateAndVacuum(params.memoryStore.getDatabase(), `shared_record_purge:${params.recordId}`);
  }
  if (purgedDaemonRows > 0) {
    runStrictWalTruncateAndVacuum(params.store.getDatabase(), `shared_record_purge:${params.recordId}`);
  }
  if (params.vacuumKernel) {
    try { params.kernel.shredRecord(params.recordId, { skipVacuum: false }); } catch { /* ignore */ }
  }
  return { purgedDaemonRows, purgedMemoryRows };
}

export function memberToPublicIdentity(m: Pick<SharedSpaceMember, "pubId" | "ed25519PubB64" | "x25519PubB64">): NodePublicIdentity {
  return { pubId: m.pubId, ed25519PubB64: m.ed25519PubB64, x25519PubB64: m.x25519PubB64 };
}

export interface SharedIngestDeps {
  selfIdentity: NodeIdentityKeypair;
  kernel: Microkernel;
  store: DaemonStore;
  memoryStore: MemoryProjectionStore;
  sharedSpaces: SharedSpaceStore;
  nowMs: () => number;
  deliverEnvelope: (space: SharedSpace, peer: SharedSpaceMember, envelope: E2eeEnvelopeV1) => Promise<string>;
  onResumeKeySync?: (space: SharedSpace, peer: SharedSpaceMember, peerKeyEpoch: number, needKeySync: boolean) => Promise<SharedSpace>;
  onWholeSpaceShred?: (compartmentId: string) => { status?: "Shredded" | "ShredPending" } | void;
}

/**
 * Core fail-closed Shared Space E2EE envelope ingress (`§5.2` #4):
 * enforces active membership, Host-only control signatures, Ed25519+AEAD verification, persisted replay guard,
 * literal prefix `shrec:<spaceId>:<uuid>`, and out-of-order Ring-0 `applyRemoteTombstone` / `syncFromPeer`.
 */
export function ingestSharedSpaceEnvelope(deps: SharedIngestDeps, rawEnvelope: unknown): SharedIngestResult {
  const parsed = E2eeEnvelopeV1Schema.safeParse(rawEnvelope);
  if (!parsed.success) return { ok: false, status: 400, code: "InvalidEnvelope", error: "Malformed E2eeEnvelopeV1" };
  const env = parsed.data;
  const spaceId = env.leaseId;
  if (!spaceId) return { ok: false, status: 400, code: "MissingSpaceId", error: "Envelope leaseId must carry spaceId" };
  const space = deps.sharedSpaces.getSharedSpace(spaceId);
  if (!space) return { ok: false, status: 404, code: "SharedSpaceNotFound", error: `Unknown shared space '${spaceId}'` };
  if (space.status === "tombstoned" && env.msgType !== "SPACE_TOMBSTONE") {
    return { ok: false, status: 403, code: "ShareWithdrawn", error: `Shared space '${spaceId}' share was withdrawn` };
  }

  const sender = space.members.find((m) => m.pubId === env.senderPubId);
  if (!sender || sender.status !== "active") {
    return { ok: false, status: 403, code: "MemberEvictedOrUnknown", error: "Sender is not an active member" };
  }
  if (isHostOnlySharedControlMsg(env.msgType) && env.senderPubId !== space.hostPubId) {
    return { ok: false, status: 403, code: "HostSignatureRequired", error: `${env.msgType} requires Host signature` };
  }

  let payload: unknown;
  try {
    payload = openE2eeEnvelope(env, {
      recipient: deps.selfIdentity,
      expectedSender: memberToPublicIdentity(sender),
      nowMs: deps.nowMs(),
      deferReplayCommit: true,
    }).payload;
  } catch (err) {
    const code = err instanceof E2eeEnvelopeError ? err.code : "EnvelopeOpenFailed";
    return { ok: false, status: 403, code, error: err instanceof Error ? err.message : code };
  }

  const replay = deps.sharedSpaces.assertAndRecordReplay(spaceId, env.senderPubId, env.nonceB64, env.seqNo, env.expiresAtMs);
  if (!replay.ok) return { ok: false, status: 409, code: replay.code, error: `Replay blocked (${replay.code})` };

  const buildAckEnv = (ack: SharedAckWirePayload) =>
    sealE2eeEnvelope({
      sender: deps.selfIdentity, recipient: memberToPublicIdentity(sender), msgType: "SPACE_SYNC_ACK",
      leaseId: spaceId, fencingToken: space.keyEpoch, authorityEpoch: deps.kernel.getAuthorityEpoch(),
      seqNo: deps.sharedSpaces.allocateOutboundSeq(spaceId, sender.pubId),
      expiresAtMs: deps.nowMs() + DEFAULT_ENVELOPE_TTL_MS, payload: ack,
    });
  const sendAck = (ack: SharedAckWirePayload) => {
    void deps.deliverEnvelope(space, sender, buildAckEnv(ack)).catch(() => {});
  };

  if (env.msgType === "SPACE_KEY_ROTATE") {
    const parsedRotate = SharedKeyRotateWireSchema.safeParse(payload);
    if (!parsedRotate.success) {
      return { ok: false, status: 400, code: "InvalidKeyRotatePayload", error: "Malformed SPACE_KEY_ROTATE payload" };
    }
    const p = parsedRotate.data;
    if (p.spaceId !== spaceId) {
      return { ok: false, status: 403, code: "SpaceIdMismatch", error: "SPACE_KEY_ROTATE spaceId does not match envelope leaseId" };
    }
    if (p.hostPubId !== space.hostPubId) {
      return { ok: false, status: 403, code: "HostMismatch", error: "SPACE_KEY_ROTATE hostPubId does not match active Host" };
    }
    if (p.keyEpoch <= space.keyEpoch) {
      return { ok: false, status: 409, code: "StaleKeyEpoch", error: `SPACE_KEY_ROTATE epoch ${p.keyEpoch} must exceed current epoch ${space.keyEpoch}` };
    }
    const activeMembers = p.members.filter((m) => m.status === "active");
    if (activeMembers.length > Math.min(space.maxMembers, SHARED_SPACE_MAX_MEMBERS)) {
      return { ok: false, status: 409, code: "SharedSpaceMemberLimitExceeded", error: "Roster exceeds maxMembers" };
    }
    if (!activeMembers.some((m) => m.pubId === space.hostPubId)) {
      return { ok: false, status: 400, code: "InvalidRoster", error: "Active Host must remain active in roster" };
    }
    const keyBuf = Buffer.from(p.spaceKeyB64, "base64");
    try {
      if (keyBuf.byteLength !== 32) return { ok: false, status: 400, code: "InvalidSpaceKey", error: "Key must be 32 bytes" };
      deps.sharedSpaces.saveSpaceKey(space.compartmentId, p.keyEpoch, keyBuf);
    } finally {
      zeroBuffer(keyBuf);
    }
    deps.sharedSpaces.replaceMembersAndRotateEpoch(spaceId, { keyEpoch: p.keyEpoch, members: p.members });
    deps.store.emitEvent({
      type: "shared_space.key_rotated", spaceId, authorityEpoch: deps.kernel.getAuthorityEpoch(),
      payload: { keyEpoch: p.keyEpoch, reason: p.reason ?? "host_rotation" },
    });
    sendAck({ spaceId, ackedSpaceSeq: 0, keyEpoch: p.keyEpoch });
    return { ok: true, msgType: env.msgType, spaceId, status: "key_rotated" };
  }

  if (env.msgType === "SPACE_MEMBER_UPDATE") {
    const parsedUpd = SharedMemberUpdateWireSchema.safeParse(payload);
    if (!parsedUpd.success || parsedUpd.data.spaceId !== spaceId) {
      return { ok: false, status: 400, code: "InvalidMemberUpdatePayload", error: "Malformed SPACE_MEMBER_UPDATE payload" };
    }
    const activeMembers = parsedUpd.data.members.filter((m) => m.status === "active");
    if (activeMembers.length > Math.min(space.maxMembers, SHARED_SPACE_MAX_MEMBERS)) {
      return { ok: false, status: 409, code: "SharedSpaceMemberLimitExceeded", error: "Roster exceeds maxMembers" };
    }
    if (!activeMembers.some((m) => m.pubId === space.hostPubId)) {
      return { ok: false, status: 400, code: "InvalidRoster", error: "Active Host must remain active in roster" };
    }
    deps.sharedSpaces.replaceMembersAndRotateEpoch(spaceId, { keyEpoch: space.keyEpoch, members: parsedUpd.data.members });
    deps.store.emitEvent({
      type: "shared_space.member_updated", spaceId, authorityEpoch: deps.kernel.getAuthorityEpoch(),
      payload: { memberCount: parsedUpd.data.members.length },
    });
    sendAck({ spaceId, ackedSpaceSeq: 0, keyEpoch: space.keyEpoch });
    return { ok: true, msgType: env.msgType, spaceId, status: "members_updated" };
  }

  if (env.msgType === "SPACE_TOMBSTONE") {
    const p = payload as SharedTombstoneWirePayload;
    const recordIds = Array.isArray(p?.recordIds) ? p.recordIds : [];
    const ackedIds: string[] = [];
    const heldIds: string[] = [];
    let purgedMemoryRows = 0;
    let purgedDaemonRows = 0;
    const cogDb = deps.memoryStore.getDatabase();
    for (const recId of recordIds) {
      if (!parseSharedSpaceRecordId(spaceId, recId)) {
        return { ok: false, status: 403, code: "InvalidSharedRecordPrefix", error: `Record '${recId}' fails literal prefix 'shrec:${spaceId}:'` };
      }
      const ring0OwnerCmp = inspectRing0RecordCompartment(deps.kernel.dbPath, recId);
      if (ring0OwnerCmp !== null && ring0OwnerCmp !== space.compartmentId) {
        return { ok: false, status: 403, code: "CrossCompartmentTombstoneDenied", error: "Tombstone target belongs to another compartment" };
      }
      deps.kernel.applyRemoteTombstone(recId, Number(p.remoteEpoch ?? deps.kernel.getAuthorityEpoch()));
      const postState = deps.kernel.getHoldShredState(recId);
      if (postState === "ShredPending") {
        // Active Legal Hold: preserve projected record/memory until Hold release!
        heldIds.push(recId);
        continue;
      }
      purgedDaemonRows += deps.sharedSpaces.deleteSyncRecord(recId);
      purgedMemoryRows += deleteProjectedMemoriesForTruthRecord(deps.memoryStore, recId);
      ackedIds.push(recId);
    }
    // Seal ACK BEFORE whole-space shred/purge so outbound seqNo stays monotonic, but transmit
    // AFTER local shred completes — NEVER send a whole-space purge ACK when entering ShredPending (`RT-E3-R4-B1`).
    const ackEnv = buildAckEnv({ spaceId, ackedSpaceSeq: 0, keyEpoch: space.keyEpoch, ackedTombstoneRecordIds: ackedIds });
    deps.store.emitEvent({
      type: "shared_space.tombstoned", spaceId, authorityEpoch: deps.kernel.getAuthorityEpoch(),
      payload: { count: ackedIds.length, wholeSpace: Boolean(p?.tombstoneWholeSpace) },
    });
    if (p?.tombstoneWholeSpace) {
      const remainingHeld = inspectRing0CompartmentRecords(deps.kernel.dbPath, space.compartmentId).filter(
        (r) => r.holdShredState !== "Shredded" && r.activeHolds > 0,
      );
      if (heldIds.length > 0 || remainingHeld.length > 0) {
        deps.sharedSpaces.markTombstoned(spaceId);
        const pendingIds = [...new Set([...heldIds, ...remainingHeld.map((r) => r.id)])];
        deps.store.markPendingShredCompartment(space.compartmentId, spaceId, pendingIds);
        if (purgedMemoryRows > 0) runStrictWalTruncateAndVacuum(cogDb, `shared_tombstone:${spaceId}`);
        if (purgedDaemonRows > 0) runStrictWalTruncateAndVacuum(deps.store.getDatabase(), `shared_tombstone:${spaceId}`);
        return { ok: true, msgType: env.msgType, spaceId, status: "tombstone_shred_pending" };
      }
      if (deps.onWholeSpaceShred) {
        const shredOutcome = deps.onWholeSpaceShred(space.compartmentId);
        if (shredOutcome && shredOutcome.status !== "Shredded") {
          deps.sharedSpaces.markTombstoned(spaceId);
          if (purgedMemoryRows > 0) runStrictWalTruncateAndVacuum(cogDb, `shared_tombstone:${spaceId}`);
          if (purgedDaemonRows > 0) runStrictWalTruncateAndVacuum(deps.store.getDatabase(), `shared_tombstone:${spaceId}`);
          return { ok: true, msgType: env.msgType, spaceId, status: "tombstone_shred_pending" };
        }
        void deps.deliverEnvelope(space, sender, ackEnv).catch(() => {});
        return { ok: true, msgType: env.msgType, spaceId, status: "tombstone_applied" };
      }
      deps.sharedSpaces.purgeDaemonData(space.compartmentId, { spaceId });
      purgedDaemonRows += 1;
    }
    if (purgedMemoryRows > 0) {
      runStrictWalTruncateAndVacuum(cogDb, `shared_tombstone:${spaceId}`);
    }
    if (purgedDaemonRows > 0) {
      runStrictWalTruncateAndVacuum(deps.store.getDatabase(), `shared_tombstone:${spaceId}`);
    }
    void deps.deliverEnvelope(space, sender, ackEnv).catch(() => {});
    return { ok: true, msgType: env.msgType, spaceId, status: "tombstone_applied" };
  }

  if (env.msgType === "SPACE_SYNC_DELTA") {
    const p = payload as SharedDeltaWirePayload;
    if (!p || p.spaceId !== spaceId || !parseSharedSpaceRecordId(spaceId, p.recordId)) {
      return { ok: false, status: 403, code: "InvalidSharedRecordPrefix", error: "Record ID fails literal prefix validation" };
    }
    if (p.keyEpoch < space.keyEpoch) {
      return { ok: false, status: 403, code: "StaleKeyEpoch", error: `Delta keyEpoch ${p.keyEpoch} is below active epoch ${space.keyEpoch}` };
    }
    if (p.keyEpoch > space.keyEpoch) {
      return { ok: false, status: 403, code: "KeyEpochUnavailable", error: `No key for future epoch ${p.keyEpoch}` };
    }
    if (deps.sharedSpaces.getSyncRecord(p.recordId)) {
      sendAck({ spaceId, ackedSpaceSeq: p.spaceSeq, keyEpoch: p.keyEpoch });
      return { ok: true, msgType: env.msgType, spaceId, status: "already_present", recordId: p.recordId, spaceSeq: p.spaceSeq };
    }
    const spaceKey = deps.sharedSpaces.loadSpaceKey(space.compartmentId, p.keyEpoch);
    if (!spaceKey) return { ok: false, status: 403, code: "KeyEpochUnavailable", error: `No key for epoch ${p.keyEpoch}` };
    let plain: SharedDeltaPlainPayload;
    try {
      plain = decryptSharedSpacePayload<SharedDeltaPlainPayload>({
        spaceKey, spaceId, keyEpoch: p.keyEpoch, spaceSeq: p.spaceSeq, recordId: p.recordId,
        nonceB64: p.nonceB64, ciphertextB64: p.ciphertextB64,
      });
    } catch (err) {
      return { ok: false, status: 403, code: "SharedPayloadDecryptFailed", error: err instanceof Error ? err.message : "DecryptFailed" };
    } finally {
      zeroBuffer(spaceKey);
    }

    const canonicalDigest = JSON.stringify({
      recordId: p.recordId, spaceId, spaceSeq: p.spaceSeq, kind: plain.kind, sha256: plain.sha256, authorPubId: plain.authorPubId,
    });
    const syncRes = deps.kernel.syncFromPeer({
      id: p.recordId, compartment: space.compartmentId, plaintext: canonicalDigest, portId: SHARED_SPACE_SYNC_PORT_ID,
    });
    if (!syncRes.accepted) {
      sendAck({ spaceId, ackedSpaceSeq: p.spaceSeq, keyEpoch: p.keyEpoch });
      return { ok: true, msgType: env.msgType, spaceId, status: "suppressed_by_tombstone", recordId: p.recordId, spaceSeq: p.spaceSeq };
    }
    deps.store.trackCompartmentRecord(space.compartmentId, p.recordId);
    deps.sharedSpaces.appendSyncLog({
      spaceId, spaceSeq: p.spaceSeq, recordId: p.recordId, recordKind: plain.kind, keyEpoch: p.keyEpoch,
      senderPubId: env.senderPubId, nonceB64: p.nonceB64, ciphertextB64: p.ciphertextB64, createdAtMs: p.createdAtMs,
    });
    deps.sharedSpaces.upsertSyncRecord({
      recordId: p.recordId, spaceId, compartmentId: space.compartmentId, spaceSeq: p.spaceSeq,
      authorPubId: plain.authorPubId, kind: plain.kind, title: plain.title, body: plain.body,
      sha256: plain.sha256, keyEpoch: p.keyEpoch, createdAtMs: p.createdAtMs,
    });
    try {
      deps.memoryStore.upsertEntry({
        compartmentId: space.compartmentId, scope: "space", spaceId, layer: "L1",
        title: plain.title, content: plain.body, provenance: "peer", worldScope: "real",
        evidenceQuote: plain.body.slice(0, 240), confidence: 0.75, truthRecordId: p.recordId, truthVerified: true,
      });
    } catch (err) {
      if (!(err instanceof MemorySuppressedError)) throw err;
    }
    deps.store.emitEvent({
      type: "shared_space.excerpt_published", spaceId, entityId: p.recordId, authorityEpoch: deps.kernel.getAuthorityEpoch(),
      payload: { spaceSeq: p.spaceSeq, keyEpoch: p.keyEpoch, authorPubId: plain.authorPubId, allowAuthorityEpochBump: false },
    });
    sendAck({ spaceId, ackedSpaceSeq: p.spaceSeq, keyEpoch: p.keyEpoch });
    return { ok: true, msgType: env.msgType, spaceId, status: "delta_applied", recordId: p.recordId, spaceSeq: p.spaceSeq };
  }

  if (env.msgType === "SPACE_SYNC_ACK") {
    const p = payload as SharedAckWirePayload;
    const peerEpoch = Number(p?.keyEpoch ?? 0);
    if (!p?.needKeySync) {
      deps.sharedSpaces.markMemberAck(spaceId, env.senderPubId, Number(p?.ackedSpaceSeq ?? 0), peerEpoch);
    }
    if (Array.isArray(p?.ackedTombstoneRecordIds)) {
      for (const recId of p.ackedTombstoneRecordIds) deps.sharedSpaces.recordTombstoneAck(spaceId, recId, env.senderPubId);
    }
    if (typeof p?.resumeFromSeq === "number" && space.hostPubId === deps.selfIdentity.pubId) {
      const resumeFrom = p.resumeFromSeq;
      const runResume = async () => {
        const curSpace = deps.onResumeKeySync
          ? await deps.onResumeKeySync(space, sender, peerEpoch, Boolean(p.needKeySync))
          : space;
        const missing = deps.sharedSpaces.listSyncLogAfter(spaceId, resumeFrom);
        const activeKey = deps.sharedSpaces.loadSpaceKey(curSpace.compartmentId, curSpace.keyEpoch);
        try {
          for (const row of missing) {
            let wireEpoch = row.keyEpoch;
            let nonceB64 = row.nonceB64;
            let ciphertextB64 = row.ciphertextB64;
            if (row.keyEpoch !== curSpace.keyEpoch && activeKey) {
              const rec = deps.sharedSpaces.getSyncRecord(row.recordId);
              if (!rec) continue;
              const reEnc = encryptSharedSpacePayload({
                spaceKey: activeKey, spaceId, keyEpoch: curSpace.keyEpoch, spaceSeq: row.spaceSeq, recordId: row.recordId,
                payload: { kind: rec.kind, title: rec.title, body: rec.body, sha256: rec.sha256, authorPubId: rec.authorPubId },
              });
              wireEpoch = curSpace.keyEpoch;
              nonceB64 = reEnc.nonceB64;
              ciphertextB64 = reEnc.ciphertextB64;
            }
            const replayEnv = sealE2eeEnvelope({
              sender: deps.selfIdentity, recipient: memberToPublicIdentity(sender), msgType: "SPACE_SYNC_DELTA",
              leaseId: spaceId, fencingToken: wireEpoch, authorityEpoch: deps.kernel.getAuthorityEpoch(),
              seqNo: deps.sharedSpaces.allocateOutboundSeq(spaceId, sender.pubId),
              expiresAtMs: deps.nowMs() + DEFAULT_ENVELOPE_TTL_MS,
              payload: {
                spaceId, spaceSeq: row.spaceSeq, recordId: row.recordId, recordKind: row.recordKind,
                keyEpoch: wireEpoch, nonceB64, ciphertextB64, createdAtMs: row.createdAtMs,
              },
            });
            await deps.deliverEnvelope(curSpace, sender, replayEnv).catch(() => {});
          }
        } finally {
          if (activeKey) zeroBuffer(activeKey);
        }
      };
      void runResume().catch(() => {});
    }
    return { ok: true, msgType: env.msgType, spaceId, status: "ack_recorded" };
  }

  return { ok: false, status: 400, code: "UnsupportedSharedMsgType", error: `Unsupported msgType '${env.msgType}'` };
}
