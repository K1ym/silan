import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  ConnectorAccountConfigSchema,
  ConnectorAccountIdSchema,
  ConnectorAccountSchema,
  ConnectorDraftSchema,
  ConnectorItemSchema,
  ConnectorSyncStateSchema,
  type ConnectorAccount,
  type ConnectorAccountConfig,
  type ConnectorAccountStatus,
  type ConnectorAuthMode,
  type ConnectorDraft,
  type ConnectorDraftKind,
  type ConnectorDraftStatus,
  type ConnectorItem,
  type ConnectorItemKind,
  type ConnectorKind,
  type ConnectorSyncState,
} from "../../../../packages/contracts/src/index.ts";
import type { StoreTxHelpers } from "./shred-purge.ts";

interface ConnectorAccountRow {
  id: string;
  space_id: string;
  compartment_id: string;
  kind: ConnectorKind;
  label: string;
  account_address: string;
  config_json: string;
  auth_mode: ConnectorAuthMode;
  allow_private_lan: number;
  status: ConnectorAccountStatus;
  created_at_ms: number;
  updated_at_ms: number;
}

interface ConnectorSyncStateRow {
  account_id: string;
  space_id: string;
  compartment_id: string;
  resource_key: string;
  uid_validity: string | null;
  last_uid: number | null;
  highest_modseq: string | null;
  sync_token: string | null;
  ctag: string | null;
  last_synced_at_ms: number;
}

interface ConnectorItemRow {
  id: string;
  account_id: string;
  space_id: string;
  compartment_id: string;
  item_kind: ConnectorItemKind;
  remote_uid: string;
  remote_etag: string | null;
  summary_text: string;
  body_artifact_rel: string | null;
  occurred_at_ms: number;
  updated_at_ms: number;
}

interface ConnectorDraftRow {
  id: string;
  account_id: string;
  space_id: string;
  compartment_id: string;
  draft_kind: ConnectorDraftKind;
  status: ConnectorDraftStatus;
  target_etag: string | null;
  payload_sha256: string;
  envelope_rel_path: string;
  kernel_effect_id: string | null;
  authority_epoch: number;
  created_at_ms: number;
  updated_at_ms: number;
}

export function ensureConnectorsSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS connector_accounts (
      id TEXT PRIMARY KEY,
      space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
      compartment_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('email_imap_smtp', 'calendar_caldav')),
      label TEXT NOT NULL,
      account_address TEXT NOT NULL,
      config_json TEXT NOT NULL,
      auth_mode TEXT NOT NULL CHECK (auth_mode IN ('oauth_pkce', 'app_password')),
      allow_private_lan INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'reauth_required', 'revoked')),
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_conn_acc_space ON connector_accounts(space_id, kind);
    CREATE INDEX IF NOT EXISTS idx_conn_acc_cmp ON connector_accounts(compartment_id);

    CREATE TABLE IF NOT EXISTS connector_sync_state (
      account_id TEXT NOT NULL REFERENCES connector_accounts(id) ON DELETE CASCADE,
      space_id TEXT NOT NULL,
      compartment_id TEXT NOT NULL,
      resource_key TEXT NOT NULL,
      uid_validity TEXT,
      last_uid INTEGER,
      highest_modseq TEXT,
      sync_token TEXT,
      ctag TEXT,
      last_synced_at_ms INTEGER NOT NULL,
      PRIMARY KEY (account_id, resource_key)
    );

    CREATE TABLE IF NOT EXISTS connector_items (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL REFERENCES connector_accounts(id) ON DELETE CASCADE,
      space_id TEXT NOT NULL,
      compartment_id TEXT NOT NULL,
      item_kind TEXT NOT NULL CHECK (item_kind IN ('email_message', 'calendar_event')),
      remote_uid TEXT NOT NULL,
      remote_etag TEXT,
      summary_text TEXT NOT NULL,
      body_artifact_rel TEXT,
      occurred_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL,
      UNIQUE(account_id, item_kind, remote_uid)
    );
    CREATE INDEX IF NOT EXISTS idx_conn_items_space ON connector_items(space_id, occurred_at_ms DESC);
    CREATE INDEX IF NOT EXISTS idx_conn_items_cmp ON connector_items(compartment_id);

    CREATE TABLE IF NOT EXISTS connector_drafts (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL REFERENCES connector_accounts(id) ON DELETE CASCADE,
      space_id TEXT NOT NULL,
      compartment_id TEXT NOT NULL,
      draft_kind TEXT NOT NULL CHECK (draft_kind IN ('email_send', 'calendar_create', 'calendar_update', 'calendar_delete')),
      status TEXT NOT NULL CHECK (status IN ('draft', 'prepared', 'dispatched', 'cancelled', 'failed')),
      target_etag TEXT,
      payload_sha256 TEXT NOT NULL,
      envelope_rel_path TEXT NOT NULL,
      kernel_effect_id TEXT,
      authority_epoch INTEGER NOT NULL,
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_conn_drafts_cmp ON connector_drafts(compartment_id);
  `);
}

function mapAccount(r: ConnectorAccountRow): ConnectorAccount {
  return ConnectorAccountSchema.parse({
    id: r.id,
    spaceId: r.space_id,
    compartmentId: r.compartment_id,
    kind: r.kind,
    label: r.label,
    accountAddress: r.account_address,
    config: ConnectorAccountConfigSchema.parse(JSON.parse(r.config_json)),
    authMode: r.auth_mode,
    allowPrivateLan: r.allow_private_lan === 1,
    status: r.status,
    createdAtMs: Number(r.created_at_ms),
    updatedAtMs: Number(r.updated_at_ms),
  });
}

function mapSyncState(r: ConnectorSyncStateRow): ConnectorSyncState {
  return ConnectorSyncStateSchema.parse({
    accountId: r.account_id,
    spaceId: r.space_id,
    compartmentId: r.compartment_id,
    resourceKey: r.resource_key,
    uidValidity: r.uid_validity,
    lastUid: r.last_uid !== null ? Number(r.last_uid) : null,
    highestModseq: r.highest_modseq,
    syncToken: r.sync_token,
    ctag: r.ctag,
    lastSyncedAtMs: Number(r.last_synced_at_ms),
  });
}

function mapItem(r: ConnectorItemRow): ConnectorItem {
  return ConnectorItemSchema.parse({
    id: r.id,
    accountId: r.account_id,
    spaceId: r.space_id,
    compartmentId: r.compartment_id,
    itemKind: r.item_kind,
    remoteUid: r.remote_uid,
    remoteEtag: r.remote_etag,
    summaryText: r.summary_text,
    bodyArtifactRel: r.body_artifact_rel,
    occurredAtMs: Number(r.occurred_at_ms),
    updatedAtMs: Number(r.updated_at_ms),
  });
}

function mapDraft(r: ConnectorDraftRow): ConnectorDraft {
  return ConnectorDraftSchema.parse({
    id: r.id,
    accountId: r.account_id,
    spaceId: r.space_id,
    compartmentId: r.compartment_id,
    draftKind: r.draft_kind,
    status: r.status,
    targetEtag: r.target_etag,
    payloadSha256: r.payload_sha256,
    envelopeRelPath: r.envelope_rel_path,
    kernelEffectId: r.kernel_effect_id,
    authorityEpoch: Number(r.authority_epoch),
    createdAtMs: Number(r.created_at_ms),
    updatedAtMs: Number(r.updated_at_ms),
  });
}

/** Purges all `connector_*` tables for a forgotten Space/Compartment inside an active Forget transaction. */
export function purgeSpaceConnectorsInTx(db: DatabaseSync, compartmentId: string, spaceId: string | null): void {
  const hasTbl = db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'connector_accounts'`).get();
  if (!hasTbl) return;
  if (spaceId) {
    db.prepare(`DELETE FROM connector_drafts WHERE compartment_id = ? OR space_id = ?`).run(compartmentId, spaceId);
    db.prepare(`DELETE FROM connector_items WHERE compartment_id = ? OR space_id = ?`).run(compartmentId, spaceId);
    db.prepare(`DELETE FROM connector_sync_state WHERE compartment_id = ? OR space_id = ?`).run(compartmentId, spaceId);
    db.prepare(`DELETE FROM connector_accounts WHERE compartment_id = ? OR space_id = ?`).run(compartmentId, spaceId);
  } else {
    db.prepare(`DELETE FROM connector_drafts WHERE compartment_id = ?`).run(compartmentId);
    db.prepare(`DELETE FROM connector_items WHERE compartment_id = ?`).run(compartmentId);
    db.prepare(`DELETE FROM connector_sync_state WHERE compartment_id = ?`).run(compartmentId);
    db.prepare(`DELETE FROM connector_accounts WHERE compartment_id = ?`).run(compartmentId);
  }
}

export class ConnectorStore {
  private readonly h: StoreTxHelpers;

  constructor(helpers: StoreTxHelpers) {
    this.h = helpers;
    ensureConnectorsSchema(this.h.db);
  }

  createAccount(input: {
    id?: string;
    spaceId: string;
    compartmentId: string;
    kind: ConnectorKind;
    label: string;
    accountAddress: string;
    config: ConnectorAccountConfig;
    authMode: ConnectorAuthMode;
    allowPrivateLan: boolean;
  }): ConnectorAccount {
    const id = ConnectorAccountIdSchema.parse(input.id ?? `conn_${crypto.randomUUID().slice(0, 12)}`);
    const config = ConnectorAccountConfigSchema.parse(input.config);
    const now = this.h.nowMs();
    return this.h.runInTx(() => {
      this.h.db
        .prepare(
          `INSERT INTO connector_accounts(
             id, space_id, compartment_id, kind, label, account_address, config_json,
             auth_mode, allow_private_lan, status, created_at_ms, updated_at_ms
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
        )
        .run(
          id,
          input.spaceId,
          input.compartmentId,
          input.kind,
          input.label,
          input.accountAddress,
          JSON.stringify(config),
          input.authMode,
          input.allowPrivateLan ? 1 : 0,
          now,
          now,
        );
      const row = this.h.db.prepare(`SELECT * FROM connector_accounts WHERE id = ?`).get(id) as unknown as ConnectorAccountRow;
      return { result: mapAccount(row), events: [] };
    });
  }

  getAccount(id: string): ConnectorAccount | undefined {
    const row = this.h.db.prepare(`SELECT * FROM connector_accounts WHERE id = ?`).get(id) as ConnectorAccountRow | undefined;
    return row ? mapAccount(row) : undefined;
  }

  listAccounts(opts?: { spaceId?: string; kind?: ConnectorKind }): ConnectorAccount[] {
    let sql = `SELECT * FROM connector_accounts WHERE 1 = 1`;
    const params: string[] = [];
    if (opts?.spaceId) { sql += ` AND space_id = ?`; params.push(opts.spaceId); }
    if (opts?.kind) { sql += ` AND kind = ?`; params.push(opts.kind); }
    sql += ` ORDER BY created_at_ms ASC`;
    return (this.h.db.prepare(sql).all(...params) as unknown as ConnectorAccountRow[]).map(mapAccount);
  }

  deleteAccount(id: string): ConnectorAccount | undefined {
    const existing = this.getAccount(id);
    if (!existing) return undefined;
    return this.h.runInTx(() => {
      this.h.db.prepare(`DELETE FROM connector_drafts WHERE account_id = ?`).run(id);
      this.h.db.prepare(`DELETE FROM connector_items WHERE account_id = ?`).run(id);
      this.h.db.prepare(`DELETE FROM connector_sync_state WHERE account_id = ?`).run(id);
      this.h.db.prepare(`DELETE FROM connector_accounts WHERE id = ?`).run(id);
      return { result: existing, events: [] };
    });
  }

  getSyncState(accountId: string, resourceKey: string): ConnectorSyncState | undefined {
    const row = this.h.db
      .prepare(`SELECT * FROM connector_sync_state WHERE account_id = ? AND resource_key = ?`)
      .get(accountId, resourceKey) as ConnectorSyncStateRow | undefined;
    return row ? mapSyncState(row) : undefined;
  }

  upsertSyncState(input: {
    accountId: string;
    spaceId: string;
    compartmentId: string;
    resourceKey: string;
    uidValidity?: string | null;
    lastUid?: number | null;
    highestModseq?: string | null;
    syncToken?: string | null;
    ctag?: string | null;
  }): ConnectorSyncState {
    const now = this.h.nowMs();
    return this.h.runInTx(() => {
      this.h.db
        .prepare(
          `INSERT INTO connector_sync_state(
             account_id, space_id, compartment_id, resource_key, uid_validity,
             last_uid, highest_modseq, sync_token, ctag, last_synced_at_ms
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(account_id, resource_key) DO UPDATE SET
             uid_validity = excluded.uid_validity,
             last_uid = excluded.last_uid,
             highest_modseq = excluded.highest_modseq,
             sync_token = excluded.sync_token,
             ctag = excluded.ctag,
             last_synced_at_ms = excluded.last_synced_at_ms`,
        )
        .run(
          input.accountId,
          input.spaceId,
          input.compartmentId,
          input.resourceKey,
          input.uidValidity ?? null,
          input.lastUid ?? null,
          input.highestModseq ?? null,
          input.syncToken ?? null,
          input.ctag ?? null,
          now,
        );
      const row = this.h.db
        .prepare(`SELECT * FROM connector_sync_state WHERE account_id = ? AND resource_key = ?`)
        .get(input.accountId, input.resourceKey) as unknown as ConnectorSyncStateRow;
      return { result: mapSyncState(row), events: [] };
    });
  }

  upsertItem(input: {
    id?: string;
    accountId: string;
    spaceId: string;
    compartmentId: string;
    itemKind: ConnectorItemKind;
    remoteUid: string;
    remoteEtag?: string | null;
    summaryText: string;
    bodyArtifactRel?: string | null;
    occurredAtMs: number;
  }): ConnectorItem {
    const id = input.id ?? `citem_${crypto.randomUUID().slice(0, 12)}`;
    const now = this.h.nowMs();
    return this.h.runInTx(() => {
      this.h.db
        .prepare(
          `INSERT INTO connector_items(
             id, account_id, space_id, compartment_id, item_kind, remote_uid,
             remote_etag, summary_text, body_artifact_rel, occurred_at_ms, updated_at_ms
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(account_id, item_kind, remote_uid) DO UPDATE SET
             remote_etag = excluded.remote_etag,
             summary_text = excluded.summary_text,
             body_artifact_rel = COALESCE(excluded.body_artifact_rel, connector_items.body_artifact_rel),
             occurred_at_ms = excluded.occurred_at_ms,
             updated_at_ms = excluded.updated_at_ms`,
        )
        .run(
          id,
          input.accountId,
          input.spaceId,
          input.compartmentId,
          input.itemKind,
          input.remoteUid,
          input.remoteEtag ?? null,
          input.summaryText,
          input.bodyArtifactRel ?? null,
          input.occurredAtMs,
          now,
        );
      const row = this.h.db
        .prepare(`SELECT * FROM connector_items WHERE account_id = ? AND item_kind = ? AND remote_uid = ?`)
        .get(input.accountId, input.itemKind, input.remoteUid) as unknown as ConnectorItemRow;
      return { result: mapItem(row), events: [] };
    });
  }

  listItems(accountId: string, limit = 100): ConnectorItem[] {
    const rows = this.h.db
      .prepare(`SELECT * FROM connector_items WHERE account_id = ? ORDER BY occurred_at_ms DESC LIMIT ?`)
      .all(accountId, Math.max(1, Math.min(500, limit))) as unknown as ConnectorItemRow[];
    return rows.map(mapItem);
  }

  listAllItemArtifactRels(accountId: string): string[] {
    const rows = this.h.db
      .prepare(`SELECT body_artifact_rel FROM connector_items WHERE account_id = ? AND body_artifact_rel IS NOT NULL`)
      .all(accountId) as Array<{ body_artifact_rel: string }>;
    return rows.map((r) => r.body_artifact_rel);
  }

  getItem(itemId: string): ConnectorItem | undefined {
    const row = this.h.db.prepare(`SELECT * FROM connector_items WHERE id = ?`).get(itemId) as ConnectorItemRow | undefined;
    return row ? mapItem(row) : undefined;
  }

  clearItemsForAccount(accountId: string): void {
    this.h.runInTx(() => {
      this.h.db.prepare(`DELETE FROM connector_items WHERE account_id = ?`).run(accountId);
      return { result: undefined, events: [] };
    });
  }

  upsertDraft(input: {
    id: string;
    accountId: string;
    spaceId: string;
    compartmentId: string;
    draftKind: ConnectorDraftKind;
    status: ConnectorDraftStatus;
    targetEtag: string | null;
    payloadSha256: string;
    envelopeRelPath: string;
    kernelEffectId: string | null;
    authorityEpoch: number;
  }): ConnectorDraft {
    const now = this.h.nowMs();
    return this.h.runInTx(() => {
      const existing = this.h.db
        .prepare(`SELECT * FROM connector_drafts WHERE id = ?`)
        .get(input.id) as ConnectorDraftRow | undefined;
      if (existing) {
        if (existing.space_id !== input.spaceId || existing.account_id !== input.accountId) {
          throw new Error("DraftIdConflict: draftId belongs to another space or connector account");
        }
        if (existing.status === "dispatched") {
          throw new Error("DraftAlreadyDispatched: cannot overwrite an already dispatched draft");
        }
      }
      this.h.db
        .prepare(
          `INSERT INTO connector_drafts(
             id, account_id, space_id, compartment_id, draft_kind, status,
             target_etag, payload_sha256, envelope_rel_path, kernel_effect_id,
             authority_epoch, created_at_ms, updated_at_ms
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             draft_kind = excluded.draft_kind,
             status = excluded.status,
             target_etag = excluded.target_etag,
             payload_sha256 = excluded.payload_sha256,
             envelope_rel_path = excluded.envelope_rel_path,
             kernel_effect_id = excluded.kernel_effect_id,
             authority_epoch = excluded.authority_epoch,
             updated_at_ms = excluded.updated_at_ms`,
        )
        .run(
          input.id,
          input.accountId,
          input.spaceId,
          input.compartmentId,
          input.draftKind,
          input.status,
          input.targetEtag,
          input.payloadSha256,
          input.envelopeRelPath,
          input.kernelEffectId,
          input.authorityEpoch,
          now,
          now,
        );
      const row = this.h.db.prepare(`SELECT * FROM connector_drafts WHERE id = ?`).get(input.id) as unknown as ConnectorDraftRow;
      return { result: mapDraft(row), events: [] };
    });
  }

  getDraft(draftId: string): ConnectorDraft | undefined {
    const row = this.h.db.prepare(`SELECT * FROM connector_drafts WHERE id = ?`).get(draftId) as ConnectorDraftRow | undefined;
    return row ? mapDraft(row) : undefined;
  }

  listDrafts(accountId: string): ConnectorDraft[] {
    const rows = this.h.db
      .prepare(`SELECT * FROM connector_drafts WHERE account_id = ? ORDER BY updated_at_ms DESC`)
      .all(accountId) as unknown as ConnectorDraftRow[];
    return rows.map(mapDraft);
  }

  updateDraftStatus(draftId: string, status: ConnectorDraftStatus): ConnectorDraft | undefined {
    const now = this.h.nowMs();
    return this.h.runInTx(() => {
      const res = this.h.db
        .prepare(`UPDATE connector_drafts SET status = ?, updated_at_ms = ? WHERE id = ?`)
        .run(status, now, draftId);
      if (Number(res.changes) === 0) return { result: undefined, events: [] };
      const row = this.h.db.prepare(`SELECT * FROM connector_drafts WHERE id = ?`).get(draftId) as unknown as ConnectorDraftRow;
      return { result: mapDraft(row), events: [] };
    });
  }
}
