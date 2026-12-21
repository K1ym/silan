import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  CreateMcpMemoryClientInputSchema,
  McpMemoryClientSchema,
  UpdateMcpMemoryClientInputSchema,
  type CreateMcpMemoryClientInput,
  type McpMemoryClient,
  type McpMemoryScope,
  type UpdateMcpMemoryClientInput,
} from "../../../../packages/contracts/src/index.ts";

interface ClientRow {
  id: string;
  name: string;
  allowed_space_ids_json: string;
  scopes_json: string;
  allow_propose: number;
  redirect_uris_json: string;
  token_prefix: string;
  token_hash_sha256: string;
  status: "active" | "revoked";
  created_at_ms: number;
  revoked_at_ms: number | null;
  last_used_at_ms: number | null;
}

interface TokenRow {
  token_hash_sha256: string;
  client_id: string;
  token_prefix: string;
  scopes_json: string;
  resource: string | null;
  created_at_ms: number;
  expires_at_ms: number | null;
  revoked_at_ms: number | null;
}

interface OAuthCodeRow {
  code_hash_sha256: string;
  client_id: string;
  redirect_uri: string;
  code_challenge: string;
  scopes_json: string;
  allowed_space_ids_json: string;
  resource: string | null;
  expires_at_ms: number;
  consumed_at_ms: number | null;
  created_at_ms: number;
}

const sha256Hex = (s: string): string => crypto.createHash("sha256").update(s, "utf8").digest("hex");

function constantTimeHexEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ab.byteLength !== bb.byteLength) return false;
  return crypto.timingSafeEqual(ab, bb);
}

function mapClientRow(row: ClientRow): McpMemoryClient {
  return McpMemoryClientSchema.parse({
    id: row.id,
    name: row.name,
    allowedSpaceIds: JSON.parse(row.allowed_space_ids_json) as string[],
    scopes: JSON.parse(row.scopes_json) as McpMemoryScope[],
    allowPropose: row.allow_propose === 1,
    redirectUris: JSON.parse(row.redirect_uris_json) as string[],
    tokenPrefix: row.token_prefix,
    status: row.status,
    createdAtMs: row.created_at_ms,
    revokedAtMs: row.revoked_at_ms,
    lastUsedAtMs: row.last_used_at_ms,
  });
}

export interface VerifiedMcpMemoryToken {
  client: McpMemoryClient;
  scopes: McpMemoryScope[];
  resource: string | null;
  expiresAtMs: number | null;
}

/**
 * SHA-256-only External Memory MCP client, opaque `slnmcp_*` token, and single-use CAS OAuth 2.1 PKCE store (`<= 220 LOC`).
 * Zero plaintext bearer tokens or OAuth authorization codes are ever persisted to SQLite.
 */
export class McpMemoryStore {
  private readonly db: DatabaseSync;
  private readonly nowMs: () => number;

  constructor(db: DatabaseSync, nowMs: () => number = () => Date.now()) {
    this.db = db;
    this.nowMs = nowMs;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS mcp_memory_clients (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        allowed_space_ids_json TEXT NOT NULL,
        scopes_json TEXT NOT NULL,
        allow_propose INTEGER NOT NULL DEFAULT 0 CHECK(allow_propose IN (0, 1)),
        redirect_uris_json TEXT NOT NULL DEFAULT '[]',
        token_prefix TEXT NOT NULL,
        token_hash_sha256 TEXT NOT NULL UNIQUE,
        status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'revoked')),
        created_at_ms INTEGER NOT NULL,
        revoked_at_ms INTEGER,
        last_used_at_ms INTEGER
      );
      CREATE TABLE IF NOT EXISTS mcp_memory_tokens (
        token_hash_sha256 TEXT PRIMARY KEY,
        client_id TEXT NOT NULL,
        token_prefix TEXT NOT NULL,
        scopes_json TEXT NOT NULL,
        resource TEXT,
        created_at_ms INTEGER NOT NULL,
        expires_at_ms INTEGER,
        revoked_at_ms INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_mcp_memory_tokens_client ON mcp_memory_tokens(client_id);
      CREATE TABLE IF NOT EXISTS mcp_memory_oauth_codes (
        code_hash_sha256 TEXT PRIMARY KEY,
        client_id TEXT NOT NULL,
        redirect_uri TEXT NOT NULL,
        code_challenge TEXT NOT NULL,
        scopes_json TEXT NOT NULL,
        allowed_space_ids_json TEXT NOT NULL,
        resource TEXT,
        expires_at_ms INTEGER NOT NULL,
        consumed_at_ms INTEGER,
        created_at_ms INTEGER NOT NULL
      );
    `);
  }

  createClient(raw: CreateMcpMemoryClientInput): { client: McpMemoryClient; token: string } {
    const parsed = CreateMcpMemoryClientInputSchema.parse(raw);
    const id = parsed.id ?? `mcpmem_${crypto.randomBytes(6).toString("hex")}`;
    const token = `slnmcp_${crypto.randomBytes(24).toString("hex")}`;
    const tokenPrefix = token.slice(0, 14);
    const tokenHash = sha256Hex(token);
    const now = this.nowMs();
    const scopes = [...new Set(parsed.scopes)];
    const spaces = [...new Set(parsed.allowedSpaceIds)];
    const redirectUris = [...new Set(parsed.redirectUris)];

    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db
        .prepare(
          `INSERT INTO mcp_memory_clients(
             id, name, allowed_space_ids_json, scopes_json, allow_propose, redirect_uris_json,
             token_prefix, token_hash_sha256, status, created_at_ms
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)`,
        )
        .run(id, parsed.name, JSON.stringify(spaces), JSON.stringify(scopes), parsed.allowPropose ? 1 : 0, JSON.stringify(redirectUris), tokenPrefix, tokenHash, now);
      this.db
        .prepare(
          `INSERT INTO mcp_memory_tokens(
             token_hash_sha256, client_id, token_prefix, scopes_json, resource, created_at_ms, expires_at_ms
           ) VALUES (?, ?, ?, ?, NULL, ?, NULL)`,
        )
        .run(tokenHash, id, tokenPrefix, JSON.stringify(scopes), now);
      this.db.exec("COMMIT");
    } catch (err) {
      try { this.db.exec("ROLLBACK"); } catch { /* ignore */ }
      throw err;
    }
    return { client: this.getClient(id)!, token };
  }

  listClients(): McpMemoryClient[] {
    const rows = this.db
      .prepare(`SELECT * FROM mcp_memory_clients ORDER BY created_at_ms DESC`)
      .all() as unknown as ClientRow[];
    return rows.map(mapClientRow);
  }

  getClient(id: string): McpMemoryClient | null {
    const row = this.db
      .prepare(`SELECT * FROM mcp_memory_clients WHERE id = ?`)
      .get(id) as unknown as ClientRow | undefined;
    return row ? mapClientRow(row) : null;
  }

  updateClient(id: string, raw: UpdateMcpMemoryClientInput): McpMemoryClient | null {
    const parsed = UpdateMcpMemoryClientInputSchema.parse(raw);
    const existingRow = this.db
      .prepare(`SELECT * FROM mcp_memory_clients WHERE id = ?`)
      .get(id) as unknown as ClientRow | undefined;
    if (!existingRow) return null;
    const existing = mapClientRow(existingRow);
    const nextSpaces = parsed.allowedSpaceIds !== undefined ? [...new Set(parsed.allowedSpaceIds)] : existing.allowedSpaceIds;
    const nextScopes = parsed.scopes !== undefined ? [...new Set(parsed.scopes)] : existing.scopes;
    const nextAllowPropose = parsed.allowPropose ?? existing.allowPropose;
    const nextRedirects = parsed.redirectUris !== undefined ? [...new Set(parsed.redirectUris)] : existing.redirectUris;
    const nextName = parsed.name ?? existing.name;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db
        .prepare(
          `UPDATE mcp_memory_clients
           SET name = ?, allowed_space_ids_json = ?, scopes_json = ?, allow_propose = ?, redirect_uris_json = ?
           WHERE id = ?`,
        )
        .run(nextName, JSON.stringify(nextSpaces), JSON.stringify(nextScopes), nextAllowPropose ? 1 : 0, JSON.stringify(nextRedirects), id);
      if (parsed.scopes !== undefined) {
        this.db
          .prepare(`UPDATE mcp_memory_tokens SET scopes_json = ? WHERE token_hash_sha256 = ?`)
          .run(JSON.stringify(nextScopes), existingRow.token_hash_sha256);
      }
      this.db.exec("COMMIT");
    } catch (err) {
      try { this.db.exec("ROLLBACK"); } catch { /* ignore */ }
      throw err;
    }
    return this.getClient(id);
  }

  revokeClient(id: string): McpMemoryClient | null {
    const existing = this.getClient(id);
    if (!existing) return null;
    const now = this.nowMs();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db
        .prepare(`UPDATE mcp_memory_clients SET status = 'revoked', revoked_at_ms = COALESCE(revoked_at_ms, ?) WHERE id = ?`)
        .run(now, id);
      this.db.prepare(`UPDATE mcp_memory_tokens SET revoked_at_ms = COALESCE(revoked_at_ms, ?) WHERE client_id = ?`).run(now, id);
      this.db.prepare(`DELETE FROM mcp_memory_oauth_codes WHERE client_id = ?`).run(id);
      this.db.exec("COMMIT");
    } catch (err) {
      try { this.db.exec("ROLLBACK"); } catch { /* ignore */ }
      throw err;
    }
    return this.getClient(id);
  }

  verifyBearerToken(rawToken: string): VerifiedMcpMemoryToken | null {
    if (!rawToken || !rawToken.startsWith("slnmcp_") || rawToken.length < 24 || rawToken.length > 256) return null;
    const hash = sha256Hex(rawToken);
    const tokRow = this.db
      .prepare(`SELECT * FROM mcp_memory_tokens WHERE token_hash_sha256 = ?`)
      .get(hash) as unknown as TokenRow | undefined;
    if (!tokRow || !constantTimeHexEqual(tokRow.token_hash_sha256, hash)) return null;
    if (tokRow.revoked_at_ms !== null) return null;
    const now = this.nowMs();
    if (tokRow.expires_at_ms !== null && now > tokRow.expires_at_ms) return null;
    const client = this.getClient(tokRow.client_id);
    if (!client || client.status !== "active") return null;
    this.db.prepare(`UPDATE mcp_memory_clients SET last_used_at_ms = ? WHERE id = ?`).run(now, client.id);
    const tokenScopes = JSON.parse(tokRow.scopes_json) as McpMemoryScope[];
    const effectiveScopes = tokenScopes.filter((s) => client.scopes.includes(s));
    return { client, scopes: effectiveScopes, resource: tokRow.resource, expiresAtMs: tokRow.expires_at_ms };
  }

  isClientAuthorizedForSpace(clientId: string, spaceId: string): boolean {
    const client = this.getClient(clientId);
    return Boolean(client && client.status === "active" && client.allowedSpaceIds.includes(spaceId));
  }

  issueOAuthCode(params: {
    clientId: string;
    redirectUri: string;
    codeChallenge: string;
    scopes: readonly McpMemoryScope[];
    allowedSpaceIds: readonly string[];
    resource?: string | null;
    ttlMs?: number;
  }): { code: string; expiresAtMs: number } {
    const code = `slncode_${crypto.randomBytes(24).toString("hex")}`;
    const now = this.nowMs();
    const expiresAtMs = now + Math.max(10_000, Math.min(300_000, params.ttlMs ?? 120_000));
    this.db
      .prepare(
        `INSERT INTO mcp_memory_oauth_codes(
           code_hash_sha256, client_id, redirect_uri, code_challenge, scopes_json,
           allowed_space_ids_json, resource, expires_at_ms, consumed_at_ms, created_at_ms
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
      )
      .run(
        sha256Hex(code),
        params.clientId,
        params.redirectUri,
        params.codeChallenge,
        JSON.stringify([...new Set(params.scopes)]),
        JSON.stringify([...new Set(params.allowedSpaceIds)]),
        params.resource ?? null,
        expiresAtMs,
        now,
      );
    return { code, expiresAtMs };
  }

  getOAuthCodeChallenge(clientId: string, code: string): string | null {
    const hash = sha256Hex(code);
    const row = this.db
      .prepare(`SELECT * FROM mcp_memory_oauth_codes WHERE code_hash_sha256 = ? AND client_id = ?`)
      .get(hash, clientId) as unknown as OAuthCodeRow | undefined;
    if (!row || !constantTimeHexEqual(row.code_hash_sha256, hash)) return null;
    if (row.consumed_at_ms !== null || this.nowMs() > row.expires_at_ms) return null;
    return row.code_challenge;
  }

  consumeOAuthCodeAtomic(params: {
    clientId: string;
    code: string;
    redirectUri?: string;
    resource?: string;
    tokenTtlMs?: number;
  }): { accessToken: string; scopes: McpMemoryScope[]; expiresInSec: number } | null {
    const hash = sha256Hex(params.code);
    const now = this.nowMs();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const row = this.db
        .prepare(`SELECT * FROM mcp_memory_oauth_codes WHERE code_hash_sha256 = ? AND client_id = ?`)
        .get(hash, params.clientId) as unknown as OAuthCodeRow | undefined;
      if (!row || !constantTimeHexEqual(row.code_hash_sha256, hash)) {
        this.db.exec("ROLLBACK");
        return null;
      }
      if (row.consumed_at_ms !== null || now > row.expires_at_ms) {
        this.db.exec("ROLLBACK");
        return null;
      }
      if (!params.redirectUri || params.redirectUri !== row.redirect_uri) {
        this.db.exec("ROLLBACK");
        return null;
      }
      if (row.resource && params.resource && row.resource !== params.resource) {
        this.db.exec("ROLLBACK");
        return null;
      }
      const client = this.getClient(params.clientId);
      if (!client || client.status !== "active") {
        this.db.exec("ROLLBACK");
        return null;
      }
      const cas = this.db
        .prepare(`UPDATE mcp_memory_oauth_codes SET consumed_at_ms = ? WHERE code_hash_sha256 = ? AND consumed_at_ms IS NULL`)
        .run(now, hash);
      if (Number(cas.changes) !== 1) {
        this.db.exec("ROLLBACK");
        return null;
      }
      const accessToken = `slnmcp_${crypto.randomBytes(24).toString("hex")}`;
      const tokenHash = sha256Hex(accessToken);
      const tokenTtlMs = Math.max(60_000, params.tokenTtlMs ?? 3600_000);
      const scopes = (JSON.parse(row.scopes_json) as McpMemoryScope[]).filter((s) => client.scopes.includes(s));
      this.db
        .prepare(
          `INSERT INTO mcp_memory_tokens(
             token_hash_sha256, client_id, token_prefix, scopes_json, resource, created_at_ms, expires_at_ms
           ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(tokenHash, client.id, accessToken.slice(0, 14), JSON.stringify(scopes), row.resource ?? params.resource ?? null, now, now + tokenTtlMs);
      this.db.exec("COMMIT");
      return { accessToken, scopes, expiresInSec: Math.floor(tokenTtlMs / 1000) };
    } catch (err) {
      try { this.db.exec("ROLLBACK"); } catch { /* ignore */ }
      throw err;
    }
  }

  /** Strips a forgotten Space from all clients (auto-revoking empty clients) and purges pending OAuth codes targeting it. */
  stripSpaceOnForget(spaceId: string): { updatedClients: number; autoRevokedClients: number; deletedCodes: number } {
    const now = this.nowMs();
    let updatedClients = 0;
    let autoRevokedClients = 0;
    let deletedCodes = 0;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const rows = this.db.prepare(`SELECT * FROM mcp_memory_clients`).all() as unknown as ClientRow[];
      for (const r of rows) {
        const spaces = JSON.parse(r.allowed_space_ids_json) as string[];
        if (!spaces.includes(spaceId)) continue;
        const remaining = spaces.filter((s) => s !== spaceId);
        if (remaining.length === 0) {
          this.db
            .prepare(`UPDATE mcp_memory_clients SET allowed_space_ids_json = '[]', status = 'revoked', revoked_at_ms = COALESCE(revoked_at_ms, ?) WHERE id = ?`)
            .run(now, r.id);
          this.db.prepare(`UPDATE mcp_memory_tokens SET revoked_at_ms = COALESCE(revoked_at_ms, ?) WHERE client_id = ?`).run(now, r.id);
          autoRevokedClients += 1;
        } else {
          this.db
            .prepare(`UPDATE mcp_memory_clients SET allowed_space_ids_json = ? WHERE id = ?`)
            .run(JSON.stringify(remaining), r.id);
          updatedClients += 1;
        }
      }
      const codes = this.db.prepare(`SELECT code_hash_sha256, allowed_space_ids_json FROM mcp_memory_oauth_codes`).all() as Array<{
        code_hash_sha256: string;
        allowed_space_ids_json: string;
      }>;
      for (const c of codes) {
        const spaces = JSON.parse(c.allowed_space_ids_json) as string[];
        if (spaces.includes(spaceId)) {
          this.db.prepare(`DELETE FROM mcp_memory_oauth_codes WHERE code_hash_sha256 = ?`).run(c.code_hash_sha256);
          deletedCodes += 1;
        }
      }
      this.db.exec("COMMIT");
    } catch (err) {
      try { this.db.exec("ROLLBACK"); } catch { /* ignore */ }
      throw err;
    }
    return { updatedClients, autoRevokedClients, deletedCodes };
  }
}

/** Strips a forgotten Space ID from multi-space `mcp_memory.*` rows in `daemon_events` inside an open Forget TX. */
export function scrubSpaceFromMcpMemoryEventsInTx(db: DatabaseSync, spaceId: string): number {
  const rows = db
    .prepare(`SELECT cursor, space_id, payload_json FROM daemon_events WHERE type LIKE 'mcp_memory.%'`)
    .all() as Array<{ cursor: number; space_id: string | null; payload_json: string }>;
  let deleted = 0;
  for (const r of rows) {
    let payload: Record<string, unknown> | null = null;
    try {
      payload = JSON.parse(r.payload_json) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (!payload) continue;
    if (payload.spaceId === spaceId) {
      deleted += Number(db.prepare(`DELETE FROM daemon_events WHERE cursor = ?`).run(r.cursor).changes);
      continue;
    }
    if (!Array.isArray(payload.allowedSpaceIds)) continue;
    const list = payload.allowedSpaceIds.filter((s): s is string => typeof s === "string");
    if (!list.includes(spaceId)) continue;
    const remaining = list.filter((s) => s !== spaceId);
    if (remaining.length === 0) {
      deleted += Number(db.prepare(`DELETE FROM daemon_events WHERE cursor = ?`).run(r.cursor).changes);
    } else {
      const nextPayload = { ...payload, allowedSpaceIds: remaining };
      const nextSpaceId = r.space_id === spaceId ? remaining[0] : r.space_id;
      db.prepare(`UPDATE daemon_events SET space_id = ?, payload_json = ? WHERE cursor = ?`).run(
        nextSpaceId,
        JSON.stringify(nextPayload),
        r.cursor,
      );
    }
  }
  return deleted;
}
