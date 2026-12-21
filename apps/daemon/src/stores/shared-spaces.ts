import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  SharedSpaceMemberSchema,
  SharedSpacePrivateDraftSchema,
  SharedSpaceSchema,
  SharedSpaceSyncRecordSchema,
  type SharedSpace,
  type SharedSpaceDraftStatus,
  type SharedSpaceMember,
  type SharedSpacePrivateDraft,
  type SharedSpaceSyncRecord,
} from "../../../../packages/contracts/src/index.ts";
import type { Microkernel } from "../../../../packages/kernel/src/index.ts";
import type { CompartmentEnvelopeStore } from "../../../../packages/ports/src/index.ts";
import { zeroBuffer } from "../../../../packages/secrets/src/index.ts";

export interface DisclosureLedgerRow {
  effectId: string;
  sourceCompartmentId: string;
  targetSharedSpaceId: string;
  units: number;
  status: "reserved" | "dispatched" | "committed" | "released";
  createdAtMs: number;
  updatedAtMs: number;
}

export function initSharedSpaceSchemas(daemonDb: DatabaseSync, cognitionDb: DatabaseSync): void {
  daemonDb.exec(`
    CREATE TABLE IF NOT EXISTS shared_spaces (
      space_id TEXT PRIMARY KEY REFERENCES spaces(id) ON DELETE CASCADE,
      compartment_id TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      description TEXT,
      host_pub_id TEXT NOT NULL,
      key_epoch INTEGER NOT NULL DEFAULT 1,
      space_seq INTEGER NOT NULL DEFAULT 0,
      max_members INTEGER NOT NULL DEFAULT 5,
      max_source_disclosure_units INTEGER NOT NULL DEFAULT 64,
      relay_url TEXT,
      allow_private_lan INTEGER NOT NULL DEFAULT 0,
      local_allowlist_json TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'tombstoned')),
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS shared_space_members (
      space_id TEXT NOT NULL REFERENCES shared_spaces(space_id) ON DELETE CASCADE,
      pub_id TEXT NOT NULL,
      display_name TEXT NOT NULL,
      ed25519_pub_b64 TEXT NOT NULL,
      x25519_pub_b64 TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('host', 'member')),
      status TEXT NOT NULL CHECK(status IN ('active', 'evicted', 'left')),
      key_epoch_ack INTEGER NOT NULL DEFAULT 0,
      last_acked_seq INTEGER NOT NULL DEFAULT 0,
      endpoint_url TEXT,
      joined_at_ms INTEGER NOT NULL,
      evicted_at_ms INTEGER,
      PRIMARY KEY (space_id, pub_id)
    );
    CREATE TABLE IF NOT EXISTS shared_space_sync_log (
      space_id TEXT NOT NULL,
      space_seq INTEGER NOT NULL,
      record_id TEXT NOT NULL,
      record_kind TEXT NOT NULL,
      key_epoch INTEGER NOT NULL,
      sender_pub_id TEXT NOT NULL,
      nonce_b64 TEXT NOT NULL,
      ciphertext_b64 TEXT NOT NULL,
      created_at_ms INTEGER NOT NULL,
      PRIMARY KEY (space_id, record_id)
    );
    CREATE INDEX IF NOT EXISTS idx_shared_sync_log_seq ON shared_space_sync_log(space_id, space_seq, created_at_ms);
    CREATE TABLE IF NOT EXISTS shared_space_invites (
      invite_id TEXT PRIMARY KEY,
      space_id TEXT NOT NULL,
      token_sha256 TEXT NOT NULL UNIQUE,
      created_by_pub_id TEXT NOT NULL,
      display_name_hint TEXT,
      expires_at_ms INTEGER NOT NULL,
      used_at_ms INTEGER,
      used_by_pub_id TEXT,
      created_at_ms INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS shared_space_replay_state (
      space_id TEXT NOT NULL,
      sender_pub_id TEXT NOT NULL,
      nonce_b64 TEXT NOT NULL,
      seq_no INTEGER NOT NULL,
      expires_at_ms INTEGER NOT NULL,
      PRIMARY KEY (space_id, sender_pub_id, nonce_b64)
    );
    CREATE TABLE IF NOT EXISTS shared_space_seq_cursor (
      space_id TEXT NOT NULL,
      peer_pub_id TEXT NOT NULL,
      direction TEXT NOT NULL CHECK(direction IN ('in', 'out')),
      last_seq INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (space_id, peer_pub_id, direction)
    );
    CREATE TABLE IF NOT EXISTS shared_space_records (
      record_id TEXT PRIMARY KEY,
      space_id TEXT NOT NULL,
      compartment_id TEXT NOT NULL,
      space_seq INTEGER NOT NULL,
      author_pub_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      sha256 TEXT NOT NULL,
      key_epoch INTEGER NOT NULL,
      created_at_ms INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS shared_space_private_drafts (
      id TEXT PRIMARY KEY,
      shared_space_id TEXT NOT NULL,
      personal_compartment_id TEXT NOT NULL,
      title TEXT NOT NULL,
      excerpt_text TEXT NOT NULL,
      source_compartments_json TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('private', 'staged', 'published', 'cancelled')),
      effect_id TEXT,
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS shared_space_tombstone_acks (
      space_id TEXT NOT NULL,
      record_id TEXT NOT NULL,
      peer_pub_id TEXT NOT NULL,
      acked_at_ms INTEGER NOT NULL,
      PRIMARY KEY (space_id, record_id, peer_pub_id)
    );
    CREATE INDEX IF NOT EXISTS idx_shared_records_space ON shared_space_records(space_id, space_seq);
    CREATE INDEX IF NOT EXISTS idx_shared_drafts_space ON shared_space_private_drafts(shared_space_id, status);
  `);

  cognitionDb.exec(`
    CREATE TABLE IF NOT EXISTS shared_space_disclosure_ledger (
      effect_id TEXT NOT NULL,
      source_compartment_id TEXT NOT NULL,
      target_shared_space_id TEXT NOT NULL,
      units INTEGER NOT NULL CHECK(units > 0),
      status TEXT NOT NULL CHECK(status IN ('reserved', 'dispatched', 'committed', 'released')),
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL,
      PRIMARY KEY (effect_id, source_compartment_id)
    );
    CREATE INDEX IF NOT EXISTS idx_shared_disc_src ON shared_space_disclosure_ledger(source_compartment_id, target_shared_space_id, status);
  `);
}

function runTx<T>(db: DatabaseSync, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const out = fn();
    db.exec("COMMIT");
    return out;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

export function getDisclosureRowsForEffectInDb(cogDb: DatabaseSync, effectId: string): DisclosureLedgerRow[] {
  const rows = cogDb
    .prepare(`SELECT * FROM shared_space_disclosure_ledger WHERE effect_id = ? ORDER BY source_compartment_id ASC`)
    .all(effectId) as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    effectId: String(r.effect_id),
    sourceCompartmentId: String(r.source_compartment_id),
    targetSharedSpaceId: String(r.target_shared_space_id),
    units: Number(r.units),
    status: String(r.status) as DisclosureLedgerRow["status"],
    createdAtMs: Number(r.created_at_ms),
    updatedAtMs: Number(r.updated_at_ms),
  }));
}

export function reserveDisclosureUnitsInDb(
  cogDb: DatabaseSync,
  nowMs: number,
  params: { effectId: string; sourceCompartments: readonly string[]; targetSharedSpaceId: string; units: number; maxUnits: number },
): void {
  const uniq = [...new Set(params.sourceCompartments)];
  runTx(cogDb, () => {
    for (const src of uniq) {
      const row = cogDb
        .prepare(
          `SELECT COALESCE(SUM(units), 0) AS used
           FROM shared_space_disclosure_ledger
           WHERE source_compartment_id = ? AND target_shared_space_id = ? AND status IN ('reserved', 'dispatched', 'committed')`,
        )
        .get(src, params.targetSharedSpaceId) as { used: number };
      const used = Number(row.used);
      if (used + params.units > params.maxUnits) {
        throw new Error(`SharedSpaceDisclosureBudgetExceeded: source=${src} (${used}+${params.units} > ${params.maxUnits})`);
      }
    }
    const ins = cogDb.prepare(
      `INSERT INTO shared_space_disclosure_ledger(
         effect_id, source_compartment_id, target_shared_space_id, units, status, created_at_ms, updated_at_ms
       ) VALUES (?, ?, ?, ?, 'reserved', ?, ?)`,
    );
    for (const src of uniq) ins.run(params.effectId, src, params.targetSharedSpaceId, params.units, nowMs, nowMs);
  });
}

export function markDisclosureDispatchedInDb(cogDb: DatabaseSync, nowMs: number, effectId: string): DisclosureLedgerRow[] {
  return runTx(cogDb, () => {
    cogDb
      .prepare(`UPDATE shared_space_disclosure_ledger SET status = 'dispatched', updated_at_ms = ? WHERE effect_id = ? AND status = 'reserved'`)
      .run(nowMs, effectId);
    return getDisclosureRowsForEffectInDb(cogDb, effectId);
  });
}

/**
 * Startup recovery (`§5.2` #3): reconciles `'reserved'` rows against Ring-0 `kernel.getEffect`
 * (`request_out === 1` -> conservative `'dispatched'`; `Cancelled`/`Reconciled` with `request_out === 0` -> `'released'`)
 * and replays all `'dispatched'` + `'committed'` totals into Ring-0 `kernel.chargeSourceDisclosure`.
 */
export function recoverDisclosureLedgerInDb(
  cogDb: DatabaseSync,
  nowMs: number,
  kernel: Microkernel,
): { promotedToDispatched: number; released: number; replayedSources: number } {
  let promotedToDispatched = 0;
  let released = 0;
  const reservedEffects = cogDb
    .prepare(`SELECT DISTINCT effect_id FROM shared_space_disclosure_ledger WHERE status = 'reserved'`)
    .all() as Array<{ effect_id: string }>;

  for (const { effect_id: eid } of reservedEffects) {
    const eff = kernel.getEffect(eid) as { state?: string; request_out?: number } | undefined;
    if (Number(eff?.request_out ?? 0) === 1) {
      cogDb
        .prepare(`UPDATE shared_space_disclosure_ledger SET status = 'dispatched', updated_at_ms = ? WHERE effect_id = ? AND status = 'reserved'`)
        .run(nowMs, eid);
      promotedToDispatched += 1;
    } else {
      if (eff && eff.state !== "Cancelled" && eff.state !== "Reconciled" && eff.state !== "Confirmed") {
        try { kernel.cancelEffect(eid); } catch { /* already terminal */ }
      }
      cogDb
        .prepare(`UPDATE shared_space_disclosure_ledger SET status = 'released', updated_at_ms = ? WHERE effect_id = ? AND status = 'reserved'`)
        .run(nowMs, eid);
      released += 1;
    }
  }

  const totals = cogDb
    .prepare(
      `SELECT source_compartment_id, target_shared_space_id, SUM(units) AS total
       FROM shared_space_disclosure_ledger
       WHERE status IN ('dispatched', 'committed')
       GROUP BY source_compartment_id, target_shared_space_id`,
    )
    .all() as Array<{ source_compartment_id: string; target_shared_space_id: string; total: number }>;

  for (const t of totals) {
    const key = `shared_disclosure:${t.source_compartment_id}:${t.target_shared_space_id}`;
    const existing = kernel.getSourceDisclosure(key);
    const delta = Number(t.total) - existing;
    if (delta > 0) kernel.chargeSourceDisclosure(key, delta, Number.MAX_SAFE_INTEGER);
  }
  return { promotedToDispatched, released, replayedSources: totals.length };
}

interface SharedSpaceRow {
  space_id: string; compartment_id: string; name: string; description: string | null;
  host_pub_id: string; key_epoch: number; space_seq: number; max_members: number;
  max_source_disclosure_units: number; relay_url: string | null; allow_private_lan: number;
  local_allowlist_json: string; status: "active" | "tombstoned"; created_at_ms: number; updated_at_ms: number;
}
interface MemberRow {
  space_id: string; pub_id: string; display_name: string; ed25519_pub_b64: string; x25519_pub_b64: string;
  role: "host" | "member"; status: "active" | "evicted" | "left"; key_epoch_ack: number;
  last_acked_seq: number; endpoint_url: string | null; joined_at_ms: number; evicted_at_ms: number | null;
}
interface DraftRow {
  id: string; shared_space_id: string; personal_compartment_id: string; title: string; excerpt_text: string;
  source_compartments_json: string; status: SharedSpaceDraftStatus; effect_id: string | null;
  created_at_ms: number; updated_at_ms: number;
}

export interface SharedSyncLogEntry {
  spaceId: string; spaceSeq: number; recordId: string; recordKind: string; keyEpoch: number;
  senderPubId: string; nonceB64: string; ciphertextB64: string; createdAtMs: number;
}

function mapMember(r: MemberRow): SharedSpaceMember {
  return SharedSpaceMemberSchema.parse({
    pubId: r.pub_id, displayName: r.display_name, ed25519PubB64: r.ed25519_pub_b64, x25519PubB64: r.x25519_pub_b64,
    role: r.role, status: r.status, keyEpochAck: r.key_epoch_ack, lastAckedSeq: r.last_acked_seq,
    ...(r.endpoint_url ? { endpointUrl: r.endpoint_url } : {}), joinedAtMs: r.joined_at_ms, evictedAtMs: r.evicted_at_ms,
  });
}

function mapDraft(r: DraftRow): SharedSpacePrivateDraft {
  return SharedSpacePrivateDraftSchema.parse({
    id: r.id, sharedSpaceId: r.shared_space_id, personalCompartmentId: r.personal_compartment_id,
    title: r.title, excerptText: r.excerpt_text, sourceCompartments: JSON.parse(r.source_compartments_json) as string[],
    status: r.status, effectId: r.effect_id, createdAtMs: r.created_at_ms, updatedAtMs: r.updated_at_ms,
  });
}

/**
 * Persistence layer for 3–5 person Shared Spaces (`daemon.sqlite`) & transport-aligned
 * Mode B two-phase disclosure ledger (`cognition.sqlite`).
 * Shared Space symmetric keys are stored strictly encrypted via `CompartmentEnvelopeStore`.
 */
export class SharedSpaceStore {
  private readonly db: DatabaseSync;
  private readonly cogDb: DatabaseSync;
  private readonly envelopeStore: CompartmentEnvelopeStore;
  private readonly nowMs: () => number;

  constructor(params: { db: DatabaseSync; cognitionDb: DatabaseSync; envelopeStore: CompartmentEnvelopeStore; nowMs: () => number }) {
    this.db = params.db;
    this.cogDb = params.cognitionDb;
    this.envelopeStore = params.envelopeStore;
    this.nowMs = params.nowMs;
    initSharedSpaceSchemas(this.db, this.cogDb);
  }

  private runInTx<T>(db: DatabaseSync, fn: () => T): T {
    return runTx(db, fn);
  }

  saveSpaceKey(compartmentId: string, keyEpoch: number, keyBytes: Uint8Array): void {
    const keyB64 = Buffer.from(keyBytes).toString("base64");
    this.envelopeStore.saveCompartmentArtifact(compartmentId, "nodes", `shared_key_e${keyEpoch}`, { keyEpoch, keyB64 }, this.nowMs());
  }

  loadSpaceKey(compartmentId: string, keyEpoch: number): Buffer | null {
    const loaded = this.envelopeStore.loadCompartmentArtifact<{ keyEpoch: number; keyB64: string }>(
      compartmentId, "nodes", `shared_key_e${keyEpoch}`,
    );
    if (!loaded || typeof loaded.keyB64 !== "string") return null;
    const buf = Buffer.from(loaded.keyB64, "base64");
    if (buf.byteLength !== 32) { zeroBuffer(buf); return null; }
    return buf;
  }

  createSharedSpaceMeta(params: {
    spaceId: string; compartmentId: string; name: string; description?: string; hostPubId: string;
    keyEpoch: number; maxMembers: number; maxSourceDisclosureUnits: number; relayUrl?: string | null;
    allowPrivateLan?: boolean; localAllowlist?: readonly string[]; members: readonly SharedSpaceMember[];
  }): SharedSpace {
    const now = this.nowMs();
    return this.runInTx(this.db, () => {
      this.db
        .prepare(
          `INSERT INTO shared_spaces(
             space_id, compartment_id, name, description, host_pub_id, key_epoch, space_seq,
             max_members, max_source_disclosure_units, relay_url, allow_private_lan, local_allowlist_json,
             status, created_at_ms, updated_at_ms
           ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, 'active', ?, ?)`,
        )
        .run(
          params.spaceId, params.compartmentId, params.name, params.description ?? null, params.hostPubId,
          params.keyEpoch, params.maxMembers, params.maxSourceDisclosureUnits, params.relayUrl ?? null,
          params.allowPrivateLan ? 1 : 0, JSON.stringify(params.localAllowlist ?? []), now, now,
        );
      for (const m of params.members) this.upsertMember(params.spaceId, m);
      return this.getSharedSpace(params.spaceId)!;
    });
  }

  getSharedSpace(spaceId: string): SharedSpace | undefined {
    const row = this.db.prepare(`SELECT * FROM shared_spaces WHERE space_id = ?`).get(spaceId) as SharedSpaceRow | undefined;
    if (!row) return undefined;
    const members = (
      this.db.prepare(`SELECT * FROM shared_space_members WHERE space_id = ? ORDER BY joined_at_ms ASC, pub_id ASC`).all(spaceId) as unknown as MemberRow[]
    ).map(mapMember);
    return SharedSpaceSchema.parse({
      spaceId: row.space_id, compartmentId: row.compartment_id, name: row.name, description: row.description ?? undefined,
      hostPubId: row.host_pub_id, keyEpoch: row.key_epoch, maxMembers: row.max_members,
      maxSourceDisclosureUnits: row.max_source_disclosure_units, relayUrl: row.relay_url,
      allowPrivateLan: row.allow_private_lan === 1, localAllowlist: JSON.parse(row.local_allowlist_json) as string[],
      status: row.status, members, createdAtMs: row.created_at_ms, updatedAtMs: row.updated_at_ms,
    });
  }

  listSharedSpaces(): SharedSpace[] {
    const rows = this.db.prepare(`SELECT space_id FROM shared_spaces ORDER BY created_at_ms ASC`).all() as Array<{ space_id: string }>;
    return rows.map((r) => this.getSharedSpace(r.space_id)).filter((s): s is SharedSpace => s !== undefined);
  }

  createInvite(spaceId: string, createdByPubId: string, ttlSeconds: number, displayNameHint?: string) {
    const now = this.nowMs();
    const inviteId = `shinv_${crypto.randomBytes(8).toString("hex")}`;
    const inviteToken = `slnsh_${crypto.randomBytes(24).toString("base64url")}`;
    const tokenSha = crypto.createHash("sha256").update(inviteToken, "utf8").digest("hex");
    const expiresAtMs = now + ttlSeconds * 1000;
    this.db
      .prepare(`INSERT INTO shared_space_invites(invite_id, space_id, token_sha256, created_by_pub_id, display_name_hint, expires_at_ms, created_at_ms) VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(inviteId, spaceId, tokenSha, createdByPubId, displayNameHint ?? null, expiresAtMs, now);
    return { inviteId, inviteToken, expiresAtMs };
  }

  consumeInvite(spaceId: string, inviteToken: string, peerPubId: string): { ok: true } | { ok: false; error: string } {
    const tokenSha = crypto.createHash("sha256").update(inviteToken, "utf8").digest("hex");
    const now = this.nowMs();
    return this.runInTx(this.db, () => {
      const row = this.db
        .prepare(`SELECT invite_id, expires_at_ms, used_at_ms FROM shared_space_invites WHERE space_id = ? AND token_sha256 = ?`)
        .get(spaceId, tokenSha) as { invite_id: string; expires_at_ms: number; used_at_ms: number | null } | undefined;
      if (!row) return { ok: false as const, error: "InvalidInviteToken" };
      if (row.used_at_ms !== null) return { ok: false as const, error: "InviteAlreadyConsumed" };
      if (now > row.expires_at_ms) return { ok: false as const, error: "InviteExpired" };
      this.db.prepare(`UPDATE shared_space_invites SET used_at_ms = ?, used_by_pub_id = ? WHERE invite_id = ?`).run(now, peerPubId, row.invite_id);
      return { ok: true as const };
    });
  }

  upsertMember(spaceId: string, m: SharedSpaceMember): void {
    this.db
      .prepare(
        `INSERT INTO shared_space_members(
           space_id, pub_id, display_name, ed25519_pub_b64, x25519_pub_b64, role, status,
           key_epoch_ack, last_acked_seq, endpoint_url, joined_at_ms, evicted_at_ms
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(space_id, pub_id) DO UPDATE SET
           display_name = excluded.display_name, ed25519_pub_b64 = excluded.ed25519_pub_b64,
           x25519_pub_b64 = excluded.x25519_pub_b64, role = excluded.role, status = excluded.status,
           key_epoch_ack = MAX(shared_space_members.key_epoch_ack, excluded.key_epoch_ack),
           last_acked_seq = MAX(shared_space_members.last_acked_seq, excluded.last_acked_seq),
           endpoint_url = COALESCE(excluded.endpoint_url, shared_space_members.endpoint_url),
           evicted_at_ms = excluded.evicted_at_ms`,
      )
      .run(
        spaceId, m.pubId, m.displayName, m.ed25519PubB64, m.x25519PubB64, m.role, m.status,
        m.keyEpochAck, m.lastAckedSeq, m.endpointUrl ?? null, m.joinedAtMs, m.evictedAtMs,
      );
  }

  replaceMembersAndRotateEpoch(spaceId: string, params: { keyEpoch: number; hostPubId?: string; members?: readonly SharedSpaceMember[] }): SharedSpace {
    const now = this.nowMs();
    return this.runInTx(this.db, () => {
      if (params.hostPubId) {
        this.db.prepare(`UPDATE shared_spaces SET key_epoch = ?, host_pub_id = ?, updated_at_ms = ? WHERE space_id = ?`).run(params.keyEpoch, params.hostPubId, now, spaceId);
      } else {
        this.db.prepare(`UPDATE shared_spaces SET key_epoch = ?, updated_at_ms = ? WHERE space_id = ?`).run(params.keyEpoch, now, spaceId);
      }
      if (params.members) for (const m of params.members) this.upsertMember(spaceId, m);
      return this.getSharedSpace(spaceId)!;
    });
  }

  markMemberAck(spaceId: string, peerPubId: string, ackedSeq: number, keyEpoch?: number): void {
    this.db
      .prepare(`UPDATE shared_space_members SET last_acked_seq = MAX(last_acked_seq, ?), key_epoch_ack = MAX(key_epoch_ack, ?) WHERE space_id = ? AND pub_id = ?`)
      .run(ackedSeq, keyEpoch ?? 0, spaceId, peerPubId);
  }

  allocateNextSpaceSeq(spaceId: string): number {
    return this.runInTx(this.db, () => {
      const row = this.db
        .prepare(
          `SELECT MAX(v) AS mx FROM (
             SELECT COALESCE(space_seq, 0) AS v FROM shared_spaces WHERE space_id = ?
             UNION ALL SELECT COALESCE(MAX(space_seq), 0) FROM shared_space_sync_log WHERE space_id = ?
             UNION ALL SELECT COALESCE(MAX(space_seq), 0) FROM shared_space_records WHERE space_id = ?
           )`,
        )
        .get(spaceId, spaceId, spaceId) as { mx: number | null };
      const next = Number(row?.mx ?? 0) + 1;
      this.db.prepare(`UPDATE shared_spaces SET space_seq = ?, updated_at_ms = ? WHERE space_id = ?`).run(next, this.nowMs(), spaceId);
      return next;
    });
  }

  allocateOutboundSeq(spaceId: string, peerPubId: string): number {
    return this.runInTx(this.db, () => {
      this.db
        .prepare(`INSERT INTO shared_space_seq_cursor(space_id, peer_pub_id, direction, last_seq) VALUES (?, ?, 'out', 1) ON CONFLICT(space_id, peer_pub_id, direction) DO UPDATE SET last_seq = last_seq + 1`)
        .run(spaceId, peerPubId);
      const row = this.db
        .prepare(`SELECT last_seq FROM shared_space_seq_cursor WHERE space_id = ? AND peer_pub_id = ? AND direction = 'out'`)
        .get(spaceId, peerPubId) as { last_seq: number };
      return Number(row.last_seq);
    });
  }

  /** Persisted replay protection surviving daemon restarts (`§5.2` #4). */
  assertAndRecordReplay(spaceId: string, senderPubId: string, nonceB64: string, seqNo: number, expiresAtMs: number): { ok: true } | { ok: false; code: string } {
    return this.runInTx(this.db, () => {
      const seen = this.db
        .prepare(`SELECT 1 FROM shared_space_replay_state WHERE space_id = ? AND sender_pub_id = ? AND nonce_b64 = ?`)
        .get(spaceId, senderPubId, nonceB64);
      if (seen !== undefined) return { ok: false as const, code: "ReplayNonceDetected" };
      const cur = this.db
        .prepare(`SELECT last_seq FROM shared_space_seq_cursor WHERE space_id = ? AND peer_pub_id = ? AND direction = 'in'`)
        .get(spaceId, senderPubId) as { last_seq: number } | undefined;
      if (seqNo <= Number(cur?.last_seq ?? 0)) return { ok: false as const, code: "ReorderedOrReplayedSeq" };
      this.db
        .prepare(`INSERT INTO shared_space_replay_state(space_id, sender_pub_id, nonce_b64, seq_no, expires_at_ms) VALUES (?, ?, ?, ?, ?)`)
        .run(spaceId, senderPubId, nonceB64, seqNo, expiresAtMs);
      this.db
        .prepare(`INSERT INTO shared_space_seq_cursor(space_id, peer_pub_id, direction, last_seq) VALUES (?, ?, 'in', ?) ON CONFLICT(space_id, peer_pub_id, direction) DO UPDATE SET last_seq = excluded.last_seq`)
        .run(spaceId, senderPubId, seqNo);
      return { ok: true as const };
    });
  }

  appendSyncLog(e: SharedSyncLogEntry): void {
    this.db
      .prepare(`INSERT OR REPLACE INTO shared_space_sync_log(space_id, space_seq, record_id, record_kind, key_epoch, sender_pub_id, nonce_b64, ciphertext_b64, created_at_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(e.spaceId, e.spaceSeq, e.recordId, e.recordKind, e.keyEpoch, e.senderPubId, e.nonceB64, e.ciphertextB64, e.createdAtMs);
    this.db.prepare(`UPDATE shared_spaces SET space_seq = MAX(space_seq, ?), updated_at_ms = ? WHERE space_id = ?`).run(e.spaceSeq, this.nowMs(), e.spaceId);
  }

  listSyncLogAfter(spaceId: string, afterSeq: number, limit = 200): SharedSyncLogEntry[] {
    const rows = this.db
      .prepare(`SELECT * FROM shared_space_sync_log WHERE space_id = ? AND space_seq > ? ORDER BY space_seq ASC, created_at_ms ASC LIMIT ?`)
      .all(spaceId, afterSeq, limit) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      spaceId: String(r.space_id), spaceSeq: Number(r.space_seq), recordId: String(r.record_id), recordKind: String(r.record_kind),
      keyEpoch: Number(r.key_epoch), senderPubId: String(r.sender_pub_id), nonceB64: String(r.nonce_b64),
      ciphertextB64: String(r.ciphertext_b64), createdAtMs: Number(r.created_at_ms),
    }));
  }

  upsertSyncRecord(rec: SharedSpaceSyncRecord): void {
    const v = SharedSpaceSyncRecordSchema.parse(rec);
    this.db
      .prepare(`INSERT OR REPLACE INTO shared_space_records(record_id, space_id, compartment_id, space_seq, author_pub_id, kind, title, body, sha256, key_epoch, created_at_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(v.recordId, v.spaceId, v.compartmentId, v.spaceSeq, v.authorPubId, v.kind, v.title, v.body, v.sha256, v.keyEpoch, v.createdAtMs);
    this.db.prepare(`UPDATE shared_spaces SET space_seq = MAX(space_seq, ?), updated_at_ms = ? WHERE space_id = ?`).run(v.spaceSeq, this.nowMs(), v.spaceId);
  }

  getSyncRecord(recordId: string): SharedSpaceSyncRecord | undefined {
    const r = this.db.prepare(`SELECT * FROM shared_space_records WHERE record_id = ?`).get(recordId) as Record<string, unknown> | undefined;
    if (!r) return undefined;
    return SharedSpaceSyncRecordSchema.parse({
      recordId: String(r.record_id), spaceId: String(r.space_id), compartmentId: String(r.compartment_id),
      spaceSeq: Number(r.space_seq), authorPubId: String(r.author_pub_id), kind: String(r.kind),
      title: String(r.title), body: String(r.body), sha256: String(r.sha256), keyEpoch: Number(r.key_epoch), createdAtMs: Number(r.created_at_ms),
    });
  }

  listSyncRecords(spaceId: string): SharedSpaceSyncRecord[] {
    const rows = this.db.prepare(`SELECT * FROM shared_space_records WHERE space_id = ? ORDER BY space_seq ASC`).all(spaceId) as Array<Record<string, unknown>>;
    return rows.map((r) =>
      SharedSpaceSyncRecordSchema.parse({
        recordId: String(r.record_id), spaceId: String(r.space_id), compartmentId: String(r.compartment_id),
        spaceSeq: Number(r.space_seq), authorPubId: String(r.author_pub_id), kind: String(r.kind),
        title: String(r.title), body: String(r.body), sha256: String(r.sha256), keyEpoch: Number(r.key_epoch), createdAtMs: Number(r.created_at_ms),
      }),
    );
  }

  listAllSyncRecordIds(): string[] {
    const rows = this.db
      .prepare(`SELECT record_id FROM shared_space_records UNION SELECT record_id FROM shared_space_sync_log`)
      .all() as Array<{ record_id: string }>;
    return rows.map((r) => r.record_id);
  }

  deleteSyncRecord(recordId: string): number {
    const c1 = Number(this.db.prepare(`DELETE FROM shared_space_records WHERE record_id = ?`).run(recordId).changes);
    const c2 = Number(this.db.prepare(`DELETE FROM shared_space_sync_log WHERE record_id = ?`).run(recordId).changes);
    return c1 + c2;
  }

  recordTombstoneAck(spaceId: string, recordId: string, peerPubId: string): void {
    this.db.prepare(`INSERT OR REPLACE INTO shared_space_tombstone_acks(space_id, record_id, peer_pub_id, acked_at_ms) VALUES (?, ?, ?, ?)`).run(spaceId, recordId, peerPubId, this.nowMs());
  }

  listTombstoneAckPeers(spaceId: string, recordId: string): string[] {
    const rows = this.db.prepare(`SELECT peer_pub_id FROM shared_space_tombstone_acks WHERE space_id = ? AND record_id = ? ORDER BY peer_pub_id ASC`).all(spaceId, recordId) as Array<{ peer_pub_id: string }>;
    return rows.map((r) => r.peer_pub_id);
  }

  createPrivateDraft(params: { sharedSpaceId: string; personalCompartmentId: string; title: string; excerptText: string; sourceCompartments: readonly string[] }): SharedSpacePrivateDraft {
    const now = this.nowMs();
    const id = `shdr_${crypto.randomBytes(10).toString("hex")}`;
    const uniqSources = [...new Set(params.sourceCompartments)];
    this.db
      .prepare(`INSERT INTO shared_space_private_drafts(id, shared_space_id, personal_compartment_id, title, excerpt_text, source_compartments_json, status, effect_id, created_at_ms, updated_at_ms) VALUES (?, ?, ?, ?, ?, ?, 'private', NULL, ?, ?)`)
      .run(id, params.sharedSpaceId, params.personalCompartmentId, params.title, params.excerptText, JSON.stringify(uniqSources), now, now);
    return this.getPrivateDraft(id)!;
  }

  getPrivateDraft(draftId: string): SharedSpacePrivateDraft | undefined {
    const row = this.db.prepare(`SELECT * FROM shared_space_private_drafts WHERE id = ?`).get(draftId) as DraftRow | undefined;
    return row ? mapDraft(row) : undefined;
  }

  listPrivateDrafts(sharedSpaceId: string): SharedSpacePrivateDraft[] {
    const rows = this.db.prepare(`SELECT * FROM shared_space_private_drafts WHERE shared_space_id = ? ORDER BY created_at_ms DESC`).all(sharedSpaceId) as unknown as DraftRow[];
    return rows.map(mapDraft);
  }

  updatePrivateDraftStatus(draftId: string, status: SharedSpaceDraftStatus, effectId?: string | null): void {
    this.db.prepare(`UPDATE shared_space_private_drafts SET status = ?, effect_id = COALESCE(?, effect_id), updated_at_ms = ? WHERE id = ?`).run(status, effectId ?? null, this.nowMs(), draftId);
  }

  reserveDisclosureUnits(params: { effectId: string; sourceCompartments: readonly string[]; targetSharedSpaceId: string; units: number; maxUnits: number }): void {
    reserveDisclosureUnitsInDb(this.cogDb, this.nowMs(), params);
  }

  markDisclosureDispatched(effectId: string): DisclosureLedgerRow[] {
    return markDisclosureDispatchedInDb(this.cogDb, this.nowMs(), effectId);
  }

  markDisclosureCommitted(effectId: string): void {
    this.cogDb.prepare(`UPDATE shared_space_disclosure_ledger SET status = 'committed', updated_at_ms = ? WHERE effect_id = ? AND status = 'dispatched'`).run(this.nowMs(), effectId);
  }

  markDisclosureReleased(effectId: string): void {
    this.cogDb.prepare(`UPDATE shared_space_disclosure_ledger SET status = 'released', updated_at_ms = ? WHERE effect_id = ? AND status = 'reserved'`).run(this.nowMs(), effectId);
  }

  getDisclosureRowsForEffect(effectId: string): DisclosureLedgerRow[] {
    return getDisclosureRowsForEffectInDb(this.cogDb, effectId);
  }

  recoverDisclosureLedgerOnBoot(kernel: Microkernel) {
    return recoverDisclosureLedgerInDb(this.cogDb, this.nowMs(), kernel);
  }

  markTombstoned(spaceId: string): void {
    this.db.prepare(`UPDATE shared_spaces SET status = 'tombstoned', updated_at_ms = ? WHERE space_id = ?`).run(this.nowMs(), spaceId);
  }

  purgeCognitionInTx(compartmentId: string, spaceId?: string): void {
    const sid = spaceId ?? (this.db.prepare(`SELECT space_id FROM shared_spaces WHERE compartment_id = ?`).get(compartmentId) as { space_id: string } | undefined)?.space_id;
    if (sid) {
      this.cogDb.prepare(`DELETE FROM shared_space_disclosure_ledger WHERE source_compartment_id = ? OR target_shared_space_id = ?`).run(compartmentId, sid);
    } else {
      this.cogDb.prepare(`DELETE FROM shared_space_disclosure_ledger WHERE source_compartment_id = ?`).run(compartmentId);
    }
  }

  purgeDaemonData(compartmentId: string, opts?: { spaceId?: string }): void {
    const spaceRow = this.db.prepare(`SELECT space_id FROM shared_spaces WHERE compartment_id = ?`).get(compartmentId) as { space_id: string } | undefined;
    const sid = opts?.spaceId ?? spaceRow?.space_id;
    this.runInTx(this.db, () => {
      this.db
        .prepare(
          `DELETE FROM shared_space_private_drafts
           WHERE personal_compartment_id = ?
              OR EXISTS (SELECT 1 FROM json_each(source_compartments_json) WHERE value = ?)`,
        )
        .run(compartmentId, compartmentId);
      if (sid) {
        this.db.prepare(`DELETE FROM shared_space_records WHERE space_id = ?`).run(sid);
        this.db.prepare(`DELETE FROM shared_space_sync_log WHERE space_id = ?`).run(sid);
        this.db.prepare(`DELETE FROM shared_space_invites WHERE space_id = ?`).run(sid);
        this.db.prepare(`DELETE FROM shared_space_replay_state WHERE space_id = ?`).run(sid);
        this.db.prepare(`DELETE FROM shared_space_seq_cursor WHERE space_id = ?`).run(sid);
        this.db.prepare(`DELETE FROM shared_space_tombstone_acks WHERE space_id = ?`).run(sid);
        this.db.prepare(`DELETE FROM shared_space_members WHERE space_id = ?`).run(sid);
        this.db.prepare(`DELETE FROM shared_space_private_drafts WHERE shared_space_id = ?`).run(sid);
        this.db
          .prepare(
            `UPDATE shared_spaces
             SET name = '[shredded]', description = NULL, host_pub_id = '[shredded]', relay_url = NULL,
                 local_allowlist_json = '[]', status = 'tombstoned', updated_at_ms = ?
             WHERE space_id = ?`,
          )
          .run(this.nowMs(), sid);
      }
    });
  }

  purgeCompartment(compartmentId: string, opts?: { spaceId?: string; inExistingCognitionTx?: boolean }): void {
    if (opts?.inExistingCognitionTx) this.purgeCognitionInTx(compartmentId, opts.spaceId);
    else this.runInTx(this.cogDb, () => this.purgeCognitionInTx(compartmentId, opts?.spaceId));
    this.purgeDaemonData(compartmentId, { spaceId: opts?.spaceId });
  }
}
