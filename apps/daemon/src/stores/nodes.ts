import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  ExecutionNodeSchema,
  NodeCapCeilingSchema,
  NodeTaskLeaseSchema,
  type ExecutionNode,
  type ExecutionNodeStatus,
  type NodeCapCeiling,
  type NodeLeaseStatus,
  type NodeTaskLease,
  type NodeTransportMode,
} from "../../../../packages/contracts/src/index.ts";
import type { CapToken } from "../../../../packages/kernel/src/index.ts";
import { runStrictWalTruncateAndVacuum } from "../../../../packages/memory/src/index.ts";
import type { StoreTxHelpers } from "./shred-purge.ts";

interface ExecutionNodeRow {
  id: string;
  name: string;
  ed25519_pub_b64: string;
  x25519_pub_b64: string;
  transport_mode: NodeTransportMode;
  endpoint_url: string | null;
  relay_url: string | null;
  allowed_space_ids_json: string;
  allow_private_lan: number;
  local_allowlist_json: string;
  cap_ceiling_json: string;
  status: ExecutionNodeStatus;
  last_heartbeat_ms: number | null;
  last_seen_epoch: number;
  created_at_ms: number;
  updated_at_ms: number;
}

interface PairingTokenRow {
  token_sha256: string;
  allowed_space_ids_json: string;
  allow_private_lan: number;
  local_allowlist_json: string;
  cap_ceiling_json: string;
  expires_at_ms: number;
  used_at_ms: number | null;
  created_at_ms: number;
}

interface NodeTaskLeaseRow {
  lease_id: string;
  node_id: string;
  space_id: string;
  compartment_id: string;
  fencing_token: number;
  authority_epoch: number;
  attenuated_cap_json: string;
  status: NodeLeaseStatus;
  lease_expires_at_ms: number;
  last_cursor_seq: number;
  primary_out_seq: number;
  result_digest_sha256: string | null;
  artifact_rel_path: string | null;
  created_at_ms: number;
  updated_at_ms: number;
}

export interface StoredNodeTaskLease extends NodeTaskLease {
  attenuatedCap: CapToken;
}

function ensureColumn(db: DatabaseSync, table: string, col: string, ddl: string): void {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === col)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${ddl}`);
  }
}

export function ensureNodesSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS execution_nodes (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      ed25519_pub_b64 TEXT NOT NULL UNIQUE,
      x25519_pub_b64 TEXT NOT NULL UNIQUE,
      transport_mode TEXT NOT NULL CHECK (transport_mode IN ('direct_private', 'standby_relay')),
      endpoint_url TEXT,
      relay_url TEXT,
      allowed_space_ids_json TEXT NOT NULL DEFAULT '[]',
      allow_private_lan INTEGER NOT NULL DEFAULT 0,
      local_allowlist_json TEXT NOT NULL DEFAULT '[]',
      cap_ceiling_json TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('active', 'offline', 'revoked')),
      last_heartbeat_ms INTEGER,
      last_seen_epoch INTEGER NOT NULL,
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS node_pairing_tokens (
      token_sha256 TEXT PRIMARY KEY,
      allowed_space_ids_json TEXT NOT NULL,
      allow_private_lan INTEGER NOT NULL DEFAULT 0,
      local_allowlist_json TEXT NOT NULL DEFAULT '[]',
      cap_ceiling_json TEXT NOT NULL,
      expires_at_ms INTEGER NOT NULL,
      used_at_ms INTEGER,
      created_at_ms INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS node_task_leases (
      lease_id TEXT PRIMARY KEY,
      node_id TEXT NOT NULL REFERENCES execution_nodes(id) ON DELETE CASCADE,
      space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
      compartment_id TEXT NOT NULL,
      fencing_token INTEGER NOT NULL UNIQUE,
      authority_epoch INTEGER NOT NULL,
      attenuated_cap_json TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('leased', 'running', 'completed', 'fenced_revoked', 'expired', 'failed')),
      lease_expires_at_ms INTEGER NOT NULL,
      last_cursor_seq INTEGER NOT NULL DEFAULT 0,
      primary_out_seq INTEGER NOT NULL DEFAULT 0,
      result_digest_sha256 TEXT,
      artifact_rel_path TEXT,
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_node_leases_space ON node_task_leases(space_id, status);
    CREATE INDEX IF NOT EXISTS idx_node_leases_cmp ON node_task_leases(compartment_id);
    CREATE INDEX IF NOT EXISTS idx_node_leases_node ON node_task_leases(node_id, status);
  `);
  ensureColumn(db, "execution_nodes", "allow_private_lan", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "execution_nodes", "local_allowlist_json", "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn(db, "node_pairing_tokens", "allow_private_lan", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "node_pairing_tokens", "local_allowlist_json", "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn(db, "node_task_leases", "primary_out_seq", "INTEGER NOT NULL DEFAULT 0");
}

function mapNode(r: ExecutionNodeRow): ExecutionNode {
  return ExecutionNodeSchema.parse({
    id: r.id,
    name: r.name,
    ed25519PubB64: r.ed25519_pub_b64,
    x25519PubB64: r.x25519_pub_b64,
    transportMode: r.transport_mode,
    endpointUrl: r.endpoint_url,
    relayUrl: r.relay_url,
    allowedSpaceIds: JSON.parse(r.allowed_space_ids_json) as string[],
    allowPrivateLan: Number(r.allow_private_lan ?? 0) === 1,
    localAllowlist: JSON.parse(r.local_allowlist_json || "[]") as string[],
    capCeiling: NodeCapCeilingSchema.parse(JSON.parse(r.cap_ceiling_json)),
    status: r.status,
    lastHeartbeatMs: r.last_heartbeat_ms !== null ? Number(r.last_heartbeat_ms) : null,
    lastSeenEpoch: Number(r.last_seen_epoch),
    createdAtMs: Number(r.created_at_ms),
    updatedAtMs: Number(r.updated_at_ms),
  });
}

function mapLease(r: NodeTaskLeaseRow): StoredNodeTaskLease {
  const base = NodeTaskLeaseSchema.parse({
    leaseId: r.lease_id,
    nodeId: r.node_id,
    spaceId: r.space_id,
    compartmentId: r.compartment_id,
    fencingToken: Number(r.fencing_token),
    authorityEpoch: Number(r.authority_epoch),
    status: r.status,
    leaseExpiresAtMs: Number(r.lease_expires_at_ms),
    lastCursorSeq: Number(r.last_cursor_seq),
    resultDigestSha256: r.result_digest_sha256,
    artifactRelPath: r.artifact_rel_path,
    createdAtMs: Number(r.created_at_ms),
    updatedAtMs: Number(r.updated_at_ms),
  });
  return { ...base, attenuatedCap: JSON.parse(r.attenuated_cap_json) as CapToken };
}

/** Deletes `node_task_leases` and strips `spaceId` from `execution_nodes.allowed_space_ids_json` inside Forget tx. */
export function purgeSpaceNodesInTx(db: DatabaseSync, compartmentId: string, spaceId: string | null): void {
  const hasTbl = db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'node_task_leases'`).get();
  if (!hasTbl) return;
  if (spaceId) {
    db.prepare(`DELETE FROM node_task_leases WHERE compartment_id = ? OR space_id = ?`).run(compartmentId, spaceId);
    const rows = db.prepare(`SELECT id, allowed_space_ids_json FROM execution_nodes`).all() as Array<{
      id: string;
      allowed_space_ids_json: string;
    }>;
    const upd = db.prepare(`UPDATE execution_nodes SET allowed_space_ids_json = ?, updated_at_ms = ? WHERE id = ?`);
    const now = Date.now();
    for (const r of rows) {
      let list: string[];
      try { list = JSON.parse(r.allowed_space_ids_json) as string[]; } catch { continue; }
      if (!Array.isArray(list) || !list.includes(spaceId)) continue;
      upd.run(JSON.stringify(list.filter((sid) => sid !== spaceId)), now, r.id);
    }
  } else {
    db.prepare(`DELETE FROM node_task_leases WHERE compartment_id = ?`).run(compartmentId);
  }
}

export class NodeStore {
  private readonly h: StoreTxHelpers;

  constructor(helpers: StoreTxHelpers) {
    this.h = helpers;
    ensureNodesSchema(this.h.db);
  }

  issuePairingToken(params: {
    allowedSpaceIds: readonly string[];
    capCeiling: NodeCapCeiling;
    ttlSeconds: number;
    allowPrivateLan?: boolean;
    localAllowlist?: readonly string[];
  }): {
    pairToken: string;
    expiresAtMs: number;
    allowedSpaceIds: string[];
    allowPrivateLan: boolean;
    localAllowlist: string[];
    capCeiling: NodeCapCeiling;
  } {
    const rawToken = `snp_${crypto.randomBytes(24).toString("base64url")}`;
    const tokenSha = crypto.createHash("sha256").update(rawToken, "utf8").digest("hex");
    const now = this.h.nowMs();
    const expiresAtMs = now + params.ttlSeconds * 1_000;
    const spaces = [...new Set(params.allowedSpaceIds)];
    const allowPrivateLan = params.allowPrivateLan === true;
    const localAllowlist = [...new Set(params.localAllowlist ?? [])];
    const cap = NodeCapCeilingSchema.parse(params.capCeiling);
    this.h.runInTx(() => {
      this.h.db
        .prepare(
          `INSERT INTO node_pairing_tokens(
             token_sha256, allowed_space_ids_json, allow_private_lan, local_allowlist_json,
             cap_ceiling_json, expires_at_ms, used_at_ms, created_at_ms
           ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?)`,
        )
        .run(tokenSha, JSON.stringify(spaces), allowPrivateLan ? 1 : 0, JSON.stringify(localAllowlist), JSON.stringify(cap), expiresAtMs, now);
      return { result: undefined, events: [] };
    });
    return { pairToken: rawToken, expiresAtMs, allowedSpaceIds: spaces, allowPrivateLan, localAllowlist, capCeiling: cap };
  }

  peekPairingTokenPolicy(pairToken: string): { allowPrivateLan: boolean; localAllowlist: string[] } {
    const tokenSha = crypto.createHash("sha256").update(pairToken, "utf8").digest("hex");
    const now = this.h.nowMs();
    const tok = this.h.db
      .prepare(`SELECT * FROM node_pairing_tokens WHERE token_sha256 = ?`)
      .get(tokenSha) as PairingTokenRow | undefined;
    if (!tok) throw new Error("InvalidPairingToken: pairing token not found");
    if (tok.used_at_ms !== null) throw new Error("PairingTokenAlreadyUsed: one-time token was already redeemed");
    if (now > Number(tok.expires_at_ms)) throw new Error("PairingTokenExpired: pairing token expired");
    return {
      allowPrivateLan: Number(tok.allow_private_lan ?? 0) === 1,
      localAllowlist: JSON.parse(tok.local_allowlist_json || "[]") as string[],
    };
  }

  consumePairingTokenAndRegisterNode(params: {
    pairToken: string;
    nodeId?: string;
    name: string;
    ed25519PubB64: string;
    x25519PubB64: string;
    transportMode: NodeTransportMode;
    endpointUrl: string | null;
    relayUrl: string | null;
    authorityEpoch: number;
  }): ExecutionNode {
    const tokenSha = crypto.createHash("sha256").update(params.pairToken, "utf8").digest("hex");
    const now = this.h.nowMs();
    return this.h.runInTx(() => {
      const tok = this.h.db
        .prepare(`SELECT * FROM node_pairing_tokens WHERE token_sha256 = ?`)
        .get(tokenSha) as PairingTokenRow | undefined;
      if (!tok) throw new Error("InvalidPairingToken: pairing token not found");
      if (tok.used_at_ms !== null) throw new Error("PairingTokenAlreadyUsed: one-time token was already redeemed");
      if (now > Number(tok.expires_at_ms)) throw new Error("PairingTokenExpired: pairing token expired");

      this.h.db.prepare(`UPDATE node_pairing_tokens SET used_at_ms = ? WHERE token_sha256 = ?`).run(now, tokenSha);
      const id = params.nodeId ?? `node_${crypto.randomUUID().slice(0, 12)}`;
      this.h.db
        .prepare(
          `INSERT INTO execution_nodes(
             id, name, ed25519_pub_b64, x25519_pub_b64, transport_mode, endpoint_url, relay_url,
             allowed_space_ids_json, allow_private_lan, local_allowlist_json, cap_ceiling_json,
             status, last_heartbeat_ms, last_seen_epoch, created_at_ms, updated_at_ms
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)`,
        )
        .run(
          id,
          params.name,
          params.ed25519PubB64,
          params.x25519PubB64,
          params.transportMode,
          params.endpointUrl,
          params.relayUrl,
          tok.allowed_space_ids_json,
          Number(tok.allow_private_lan ?? 0),
          tok.local_allowlist_json || "[]",
          tok.cap_ceiling_json,
          now,
          params.authorityEpoch,
          now,
          now,
        );
      const row = this.h.db.prepare(`SELECT * FROM execution_nodes WHERE id = ?`).get(id) as unknown as ExecutionNodeRow;
      return { result: mapNode(row), events: [] };
    });
  }

  getNode(nodeId: string): ExecutionNode | undefined {
    const row = this.h.db.prepare(`SELECT * FROM execution_nodes WHERE id = ?`).get(nodeId) as ExecutionNodeRow | undefined;
    return row ? mapNode(row) : undefined;
  }

  listNodes(opts?: { spaceId?: string; includeRevoked?: boolean }): ExecutionNode[] {
    const sql = opts?.includeRevoked
      ? `SELECT * FROM execution_nodes ORDER BY created_at_ms ASC`
      : `SELECT * FROM execution_nodes WHERE status != 'revoked' ORDER BY created_at_ms ASC`;
    const all = (this.h.db.prepare(sql).all() as unknown as ExecutionNodeRow[]).map(mapNode);
    if (opts?.spaceId) return all.filter((n) => n.allowedSpaceIds.includes(opts.spaceId!));
    return all;
  }

  listNonRevokedNodesForBootHydration(): ExecutionNode[] {
    const rows = this.h.db
      .prepare(`SELECT * FROM execution_nodes WHERE status != 'revoked' ORDER BY created_at_ms ASC`)
      .all() as unknown as ExecutionNodeRow[];
    return rows.map(mapNode);
  }

  recordHeartbeat(nodeId: string, epoch: number): void {
    const now = this.h.nowMs();
    this.h.runInTx(() => {
      this.h.db
        .prepare(`UPDATE execution_nodes SET last_heartbeat_ms = ?, last_seen_epoch = ?, updated_at_ms = ? WHERE id = ? AND status != 'revoked'`)
        .run(now, epoch, now, nodeId);
      return { result: undefined, events: [] };
    });
  }

  revokeNode(nodeId: string): { node: ExecutionNode; revokedLeases: StoredNodeTaskLease[] } | undefined {
    const existing = this.getNode(nodeId);
    if (!existing) return undefined;
    const now = this.h.nowMs();
    return this.h.runInTx(() => {
      const activeLeases = (
        this.h.db
          .prepare(`SELECT * FROM node_task_leases WHERE node_id = ? AND status IN ('leased', 'running')`)
          .all(nodeId) as unknown as NodeTaskLeaseRow[]
      ).map(mapLease);
      this.h.db.prepare(`UPDATE execution_nodes SET status = 'revoked', updated_at_ms = ? WHERE id = ?`).run(now, nodeId);
      this.h.db
        .prepare(`UPDATE node_task_leases SET status = 'fenced_revoked', updated_at_ms = ? WHERE node_id = ? AND status IN ('leased', 'running')`)
        .run(now, nodeId);
      const row = this.h.db.prepare(`SELECT * FROM execution_nodes WHERE id = ?`).get(nodeId) as unknown as ExecutionNodeRow;
      return { result: { node: mapNode(row), revokedLeases: activeLeases }, events: [] };
    });
  }

  deleteNodeAndVacuum(nodeId: string): { node: ExecutionNode; deletedLeases: StoredNodeTaskLease[] } | undefined {
    const existing = this.getNode(nodeId);
    if (!existing) return undefined;
    const leases = (
      this.h.db.prepare(`SELECT * FROM node_task_leases WHERE node_id = ?`).all(nodeId) as unknown as NodeTaskLeaseRow[]
    ).map(mapLease);
    this.h.runInTx(() => {
      const hasEvents = this.h.db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'daemon_events'`).get();
      if (hasEvents) {
        this.h.db
          .prepare(`DELETE FROM daemon_events WHERE entity_id = ? OR json_extract(payload_json, '$.nodeId') = ?`)
          .run(nodeId, nodeId);
      }
      this.h.db.prepare(`DELETE FROM node_task_leases WHERE node_id = ?`).run(nodeId);
      this.h.db.prepare(`DELETE FROM execution_nodes WHERE id = ?`).run(nodeId);
      return { result: undefined, events: [] };
    });
    runStrictWalTruncateAndVacuum(this.h.db, `node_forget:${nodeId}`);
    return { node: existing, deletedLeases: leases };
  }

  /** Atomically increments and persists `primary_out_seq` on `node_task_leases` so primary->node seqNo is strictly monotonic across restarts. */
  allocatePrimaryOutSeq(leaseId: string): number {
    const now = this.h.nowMs();
    return this.h.runInTx(() => {
      const upd = this.h.db
        .prepare(`UPDATE node_task_leases SET primary_out_seq = primary_out_seq + 1, updated_at_ms = ? WHERE lease_id = ?`)
        .run(now, leaseId);
      if (Number(upd.changes) === 0) return { result: 0, events: [] };
      const row = this.h.db
        .prepare(`SELECT primary_out_seq FROM node_task_leases WHERE lease_id = ?`)
        .get(leaseId) as { primary_out_seq: number } | undefined;
      return { result: Number(row?.primary_out_seq ?? 0), events: [] };
    });
  }

  createLease(params: {
    leaseId?: string;
    nodeId: string;
    spaceId: string;
    compartmentId: string;
    fencingToken: number;
    authorityEpoch: number;
    attenuatedCap: CapToken;
    leaseExpiresAtMs: number;
  }): StoredNodeTaskLease {
    const leaseId = params.leaseId ?? `lease_${crypto.randomUUID().slice(0, 12)}`;
    const now = this.h.nowMs();
    return this.h.runInTx(() => {
      this.h.db
        .prepare(
          `INSERT INTO node_task_leases(
             lease_id, node_id, space_id, compartment_id, fencing_token, authority_epoch,
             attenuated_cap_json, status, lease_expires_at_ms, last_cursor_seq,
             result_digest_sha256, artifact_rel_path, created_at_ms, updated_at_ms
           ) VALUES (?, ?, ?, ?, ?, ?, ?, 'leased', ?, 0, NULL, NULL, ?, ?)`,
        )
        .run(
          leaseId,
          params.nodeId,
          params.spaceId,
          params.compartmentId,
          params.fencingToken,
          params.authorityEpoch,
          JSON.stringify(params.attenuatedCap),
          params.leaseExpiresAtMs,
          now,
          now,
        );
      const row = this.h.db.prepare(`SELECT * FROM node_task_leases WHERE lease_id = ?`).get(leaseId) as unknown as NodeTaskLeaseRow;
      return { result: mapLease(row), events: [] };
    });
  }

  getLease(leaseId: string): StoredNodeTaskLease | undefined {
    const row = this.h.db.prepare(`SELECT * FROM node_task_leases WHERE lease_id = ?`).get(leaseId) as NodeTaskLeaseRow | undefined;
    return row ? mapLease(row) : undefined;
  }

  listLeases(opts?: { spaceId?: string; nodeId?: string; activeOnly?: boolean }): StoredNodeTaskLease[] {
    let sql = `SELECT * FROM node_task_leases WHERE 1 = 1`;
    const params: string[] = [];
    if (opts?.spaceId) { sql += ` AND space_id = ?`; params.push(opts.spaceId); }
    if (opts?.nodeId) { sql += ` AND node_id = ?`; params.push(opts.nodeId); }
    if (opts?.activeOnly) sql += ` AND status IN ('leased', 'running')`;
    sql += ` ORDER BY created_at_ms DESC`;
    return (this.h.db.prepare(sql).all(...params) as unknown as NodeTaskLeaseRow[]).map(mapLease);
  }

  updateLeaseProgress(leaseId: string, params: {
    status: NodeLeaseStatus;
    lastCursorSeq?: number;
    resultDigestSha256?: string | null;
    artifactRelPath?: string | null;
  }): StoredNodeTaskLease | undefined {
    const now = this.h.nowMs();
    return this.h.runInTx(() => {
      const cur = this.h.db.prepare(`SELECT * FROM node_task_leases WHERE lease_id = ?`).get(leaseId) as NodeTaskLeaseRow | undefined;
      if (!cur) return { result: undefined, events: [] };
      const nextCursor = params.lastCursorSeq !== undefined ? Math.max(Number(cur.last_cursor_seq), params.lastCursorSeq) : Number(cur.last_cursor_seq);
      this.h.db
        .prepare(
          `UPDATE node_task_leases
           SET status = ?, last_cursor_seq = ?, result_digest_sha256 = COALESCE(?, result_digest_sha256),
               artifact_rel_path = COALESCE(?, artifact_rel_path), updated_at_ms = ?
           WHERE lease_id = ?`,
        )
        .run(params.status, nextCursor, params.resultDigestSha256 ?? null, params.artifactRelPath ?? null, now, leaseId);
      const row = this.h.db.prepare(`SELECT * FROM node_task_leases WHERE lease_id = ?`).get(leaseId) as unknown as NodeTaskLeaseRow;
      return { result: mapLease(row), events: [] };
    });
  }

  revokeActiveLeasesForSpace(spaceId: string): StoredNodeTaskLease[] {
    const now = this.h.nowMs();
    return this.h.runInTx(() => {
      const active = (
        this.h.db
          .prepare(`SELECT * FROM node_task_leases WHERE space_id = ? AND status IN ('leased', 'running')`)
          .all(spaceId) as unknown as NodeTaskLeaseRow[]
      ).map(mapLease);
      this.h.db
        .prepare(`UPDATE node_task_leases SET status = 'fenced_revoked', updated_at_ms = ? WHERE space_id = ? AND status IN ('leased', 'running')`)
        .run(now, spaceId);
      return { result: active, events: [] };
    });
  }
}
