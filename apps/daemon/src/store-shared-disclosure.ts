import type { DatabaseSync } from "node:sqlite";
import type { Microkernel } from "../../../packages/kernel/src/index.ts";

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
