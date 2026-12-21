import type { DatabaseSync } from "node:sqlite";
import {
  CreateMcpConnectorBodySchema,
  McpConnectorConfigSchema,
  UpdateMcpConnectorBodySchema,
  type CreateMcpConnectorBody,
  type McpConnectorConfig,
  type McpOAuthMetadata,
  type UpdateMcpConnectorBody,
} from "../../../../packages/contracts/src/index.ts";
import type { StoreTxHelpers } from "./shred-purge.ts";

interface McpConnectorRow {
  id: string;
  registry_server_name: string | null;
  label: string;
  description: string | null;
  transport: "stdio" | "streamable_http";
  command: string | null;
  args_json: string;
  endpoint_url: string | null;
  oauth_config_json: string | null;
  env_secret_refs_json: string;
  allowed_space_ids_json: string;
  trust_tier: "builtin_verified" | "third_party";
  tool_policy: "read_only" | "confirm_writes" | "allowlist";
  allowed_tools_json: string;
  lifecycle_state: "active" | "paused" | "archived";
  created_at_ms: number;
  updated_at_ms: number;
}

export function ensureMcpConnectorsSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS mcp_connectors (
      id TEXT PRIMARY KEY,
      registry_server_name TEXT,
      label TEXT NOT NULL,
      description TEXT,
      transport TEXT NOT NULL CHECK(transport IN ('stdio', 'streamable_http')),
      command TEXT,
      args_json TEXT NOT NULL DEFAULT '[]',
      endpoint_url TEXT,
      oauth_config_json TEXT,
      env_secret_refs_json TEXT NOT NULL DEFAULT '{}',
      allowed_space_ids_json TEXT NOT NULL DEFAULT '[]',
      trust_tier TEXT NOT NULL DEFAULT 'third_party' CHECK(trust_tier IN ('builtin_verified', 'third_party')),
      tool_policy TEXT NOT NULL DEFAULT 'confirm_writes' CHECK(tool_policy IN ('read_only', 'confirm_writes', 'allowlist')),
      allowed_tools_json TEXT NOT NULL DEFAULT '[]',
      lifecycle_state TEXT NOT NULL DEFAULT 'active' CHECK(lifecycle_state IN ('active', 'paused', 'archived')),
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_mcp_connectors_lifecycle ON mcp_connectors(lifecycle_state, updated_at_ms DESC);
  `);
}

function mapRow(r: McpConnectorRow): McpConnectorConfig {
  return McpConnectorConfigSchema.parse({
    id: r.id,
    registryServerName: r.registry_server_name,
    label: r.label,
    description: r.description,
    transport: r.transport,
    command: r.command,
    args: JSON.parse(r.args_json) as string[],
    endpointUrl: r.endpoint_url,
    oauthConfig: r.oauth_config_json ? (JSON.parse(r.oauth_config_json) as McpOAuthMetadata) : null,
    envSecretRefs: JSON.parse(r.env_secret_refs_json) as Record<string, string>,
    allowedSpaceIds: JSON.parse(r.allowed_space_ids_json) as string[],
    trustTier: r.trust_tier,
    toolPolicy: r.tool_policy,
    allowedTools: JSON.parse(r.allowed_tools_json) as string[],
    lifecycleState: r.lifecycle_state,
    createdAtMs: Number(r.created_at_ms),
    updatedAtMs: Number(r.updated_at_ms),
  });
}

/** Removes a forgotten Space ID from every `mcp_connectors.allowed_space_ids_json` inside an active Forget tx. */
export function purgeSpaceMcpAttachmentsInTx(db: DatabaseSync, spaceId: string): number {
  const hasTable = db
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'mcp_connectors'`)
    .get() as { name: string } | undefined;
  if (!hasTable) return 0;
  const rows = db
    .prepare(`SELECT id, allowed_space_ids_json FROM mcp_connectors`)
    .all() as Array<{ id: string; allowed_space_ids_json: string }>;
  let updated = 0;
  const upd = db.prepare(`UPDATE mcp_connectors SET allowed_space_ids_json = ?, updated_at_ms = ? WHERE id = ?`);
  const now = Date.now();
  for (const r of rows) {
    let list: string[];
    try { list = JSON.parse(r.allowed_space_ids_json) as string[]; } catch { continue; }
    if (!Array.isArray(list) || !list.includes(spaceId)) continue;
    upd.run(JSON.stringify(list.filter((id) => id !== spaceId)), now, r.id);
    updated += 1;
  }
  return updated;
}

export class McpConnectorStore {
  private readonly h: StoreTxHelpers;

  constructor(helpers: StoreTxHelpers) {
    this.h = helpers;
    ensureMcpConnectorsSchema(this.h.db);
  }

  createConnector(raw: CreateMcpConnectorBody): McpConnectorConfig {
    const input = CreateMcpConnectorBodySchema.parse(raw);
    const now = this.h.nowMs();
    return this.h.runInTx(() => {
      this.h.db
        .prepare(
          `INSERT INTO mcp_connectors(
             id, registry_server_name, label, description, transport, command, args_json, endpoint_url,
             oauth_config_json, env_secret_refs_json, allowed_space_ids_json, trust_tier, tool_policy,
             allowed_tools_json, lifecycle_state, created_at_ms, updated_at_ms
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
        )
        .run(
          input.id,
          input.registryServerName ?? null,
          input.label,
          input.description ?? null,
          input.transport,
          input.command ?? null,
          JSON.stringify(input.args),
          input.endpointUrl ?? null,
          input.oauthConfig ? JSON.stringify(input.oauthConfig) : null,
          JSON.stringify(input.envSecretRefs),
          JSON.stringify([...new Set(input.allowedSpaceIds)]),
          input.trustTier,
          input.toolPolicy,
          JSON.stringify(input.allowedTools),
          now,
          now,
        );
      const row = this.h.db.prepare(`SELECT * FROM mcp_connectors WHERE id = ?`).get(input.id) as unknown as McpConnectorRow;
      return { result: mapRow(row), events: [] };
    });
  }

  getConnector(id: string): McpConnectorConfig | undefined {
    const row = this.h.db.prepare(`SELECT * FROM mcp_connectors WHERE id = ?`).get(id) as McpConnectorRow | undefined;
    return row ? mapRow(row) : undefined;
  }

  listConnectors(opts?: { spaceId?: string; includeArchived?: boolean }): McpConnectorConfig[] {
    const sql = opts?.includeArchived
      ? `SELECT * FROM mcp_connectors ORDER BY created_at_ms ASC`
      : `SELECT * FROM mcp_connectors WHERE lifecycle_state != 'archived' ORDER BY created_at_ms ASC`;
    const all = (this.h.db.prepare(sql).all() as unknown as McpConnectorRow[]).map(mapRow);
    if (opts?.spaceId) return all.filter((c) => c.allowedSpaceIds.includes(opts.spaceId!));
    return all;
  }

  updateConnector(id: string, raw: UpdateMcpConnectorBody): McpConnectorConfig | undefined {
    const input = UpdateMcpConnectorBodySchema.parse(raw);
    return this.h.runInTx(() => {
      const existing = this.h.db.prepare(`SELECT * FROM mcp_connectors WHERE id = ?`).get(id) as McpConnectorRow | undefined;
      if (!existing) return { result: undefined, events: [] };
      const nextCommand = input.command === undefined ? existing.command : input.command;
      const nextEndpointUrl = input.endpointUrl === undefined ? existing.endpoint_url : input.endpointUrl;
      if (existing.transport === "stdio" && !nextCommand) {
        throw new Error("ValidationError: stdio transport requires non-null command");
      }
      if (existing.transport === "streamable_http" && !nextEndpointUrl) {
        throw new Error("ValidationError: streamable_http transport requires non-null endpointUrl");
      }
      const now = this.h.nowMs();
      this.h.db
        .prepare(
          `UPDATE mcp_connectors
           SET label = ?, description = ?, command = ?, args_json = ?, endpoint_url = ?, oauth_config_json = ?,
               env_secret_refs_json = ?, allowed_space_ids_json = ?, trust_tier = ?, tool_policy = ?,
               allowed_tools_json = ?, lifecycle_state = ?, updated_at_ms = ?
           WHERE id = ?`,
        )
        .run(
          input.label ?? existing.label,
          input.description === undefined ? existing.description : input.description,
          nextCommand,
          input.args ? JSON.stringify(input.args) : existing.args_json,
          nextEndpointUrl,
          input.oauthConfig === undefined ? existing.oauth_config_json : input.oauthConfig ? JSON.stringify(input.oauthConfig) : null,
          input.envSecretRefs ? JSON.stringify(input.envSecretRefs) : existing.env_secret_refs_json,
          input.allowedSpaceIds ? JSON.stringify([...new Set(input.allowedSpaceIds)]) : existing.allowed_space_ids_json,
          input.trustTier ?? existing.trust_tier,
          input.toolPolicy ?? existing.tool_policy,
          input.allowedTools ? JSON.stringify(input.allowedTools) : existing.allowed_tools_json,
          input.lifecycleState ?? existing.lifecycle_state,
          now,
          id,
        );
      const row = this.h.db.prepare(`SELECT * FROM mcp_connectors WHERE id = ?`).get(id) as unknown as McpConnectorRow;
      return { result: mapRow(row), events: [] };
    });
  }

  deleteConnector(id: string): McpConnectorConfig | undefined {
    return this.h.runInTx(() => {
      const existing = this.h.db.prepare(`SELECT * FROM mcp_connectors WHERE id = ?`).get(id) as McpConnectorRow | undefined;
      if (!existing) return { result: undefined, events: [] };
      this.h.db.prepare(`DELETE FROM mcp_connectors WHERE id = ?`).run(id);
      return { result: mapRow(existing), events: [] };
    });
  }
}
