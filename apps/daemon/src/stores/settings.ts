import type { DatabaseSync } from "node:sqlite";
import type { WorkspaceGrantStore } from "../../../../packages/cognition/src/index.ts";
import {
  PersistedExecutionPolicySettingsSchema,
  RuntimeModelSettingsSchema,
  S2AuthorizationModeSchema,
  type ModelGatewayConfig,
  type PersistedExecutionPolicySettings,
  type RuntimeModelSettings,
  type S2AuthorizationMode,
  type SpeakerAttribution,
} from "../../../../packages/contracts/src/index.ts";
import { runStrictWalTruncateAndVacuum } from "../../../../packages/memory/src/index.ts";
import {
  DEFAULT_OPENAI_COMPATIBLE_PROVIDER,
  DEFAULT_PROVIDER_PROBE_DESCRIPTORS,
  GatewayUrlBlockedError,
  validateGatewayBaseUrl,
  type ModelPort,
} from "../../../../packages/ports/src/model/index.ts";
import type { BotChatTurnRecord } from "./bots.ts";
import { collectDaemonExcludedState, filterExcludedCitations } from "./shred-purge.ts";
import { optimizeTurnsFtsIfExists } from "./turn-history-fts.ts";
import type { ChatTurnCitation, ChatTurnRow } from "./mappers.ts";
import { mapChatTurnRow, safeParseJson } from "./mappers.ts";
import type { DaemonDefaultModelConfig } from "../types.ts";

export const RUNTIME_MODEL_SETTINGS_META_KEY = "runtime_model_settings_json";
export const LAST_AUTHORIZATION_MODE_META_KEY = "last_authorization_mode";
export const EXECUTION_POLICY_SETTINGS_META_KEY = "execution_policy_settings_json";

export function readPersistedExecutionPolicySettings(db: DatabaseSync): PersistedExecutionPolicySettings | null {
  const row = db
    .prepare(`SELECT value FROM daemon_meta WHERE key = ?`)
    .get(EXECUTION_POLICY_SETTINGS_META_KEY) as { value?: string } | undefined;
  if (!row?.value) return null;
  try {
    const parsed = PersistedExecutionPolicySettingsSchema.safeParse(JSON.parse(row.value));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function writePersistedExecutionPolicySettings(
  db: DatabaseSync,
  raw: PersistedExecutionPolicySettings,
): PersistedExecutionPolicySettings {
  const parsed = PersistedExecutionPolicySettingsSchema.parse(raw);
  db.prepare(`INSERT OR REPLACE INTO daemon_meta(key, value) VALUES (?, ?)`).run(
    EXECUTION_POLICY_SETTINGS_META_KEY,
    JSON.stringify(parsed),
  );
  return parsed;
}

export interface AuthorizationModeSettingsStore {
  getLastAuthorizationMode(): S2AuthorizationMode | null;
  setLastAuthorizationMode(mode: S2AuthorizationMode): S2AuthorizationMode | void;
}

export type AuthorizationModeSettingsSource =
  | AuthorizationModeSettingsStore
  | DatabaseSync
  | { getDatabase(): DatabaseSync };

export interface ReconcileAuthorizationModeTransitionParams {
  readonly settingsStore: AuthorizationModeSettingsSource;
  readonly workspaceGrantStore: Pick<WorkspaceGrantStore, "revokeAllActiveGrantsOnModeRollback">;
  readonly currentMode: S2AuthorizationMode;
  readonly nowMs?: number;
}

export interface ReconcileAuthorizationModeTransitionResult {
  readonly previousMode: S2AuthorizationMode | null;
  readonly currentMode: S2AuthorizationMode;
  readonly transitioned: boolean;
  readonly rolledBackFromDefaultB: boolean;
  readonly revokedGrantCount: number;
  readonly revokedGrantIds: string[];
}

export function getLastAuthorizationMode(db: DatabaseSync): S2AuthorizationMode | null {
  const row = db
    .prepare(`SELECT value FROM daemon_meta WHERE key = ?`)
    .get(LAST_AUTHORIZATION_MODE_META_KEY) as { value?: string } | undefined;
  if (!row?.value) return null;
  const parsed = S2AuthorizationModeSchema.safeParse(row.value);
  return parsed.success ? parsed.data : null;
}

export function setLastAuthorizationMode(db: DatabaseSync, mode: S2AuthorizationMode): S2AuthorizationMode {
  const parsed = S2AuthorizationModeSchema.parse(mode);
  db.prepare(`INSERT OR REPLACE INTO daemon_meta(key, value) VALUES (?, ?)`).run(
    LAST_AUTHORIZATION_MODE_META_KEY,
    parsed,
  );
  return parsed;
}

export function createAuthorizationModeSettingsStore(db: DatabaseSync): AuthorizationModeSettingsStore {
  return {
    getLastAuthorizationMode: () => getLastAuthorizationMode(db),
    setLastAuthorizationMode: (mode) => setLastAuthorizationMode(db, mode),
  };
}

function resolveAuthorizationModeSettingsStore(
  source: AuthorizationModeSettingsSource,
): AuthorizationModeSettingsStore {
  if ("getLastAuthorizationMode" in source) return source;
  const db = "getDatabase" in source ? source.getDatabase() : source;
  return createAuthorizationModeSettingsStore(db);
}

/**
 * Startup authorization-mode transition guard (reuses `daemon_meta.last_authorization_mode`, zero new tables).
 * When rolling back `explicit_default_b -> legacy_trust_cell`, revokes all active `workspace_grants`
 * before updating `last_authorization_mode` so rollback is fail-closed and grants never revive on re-enable.
 */
export function reconcileAuthorizationModeTransition(
  params: ReconcileAuthorizationModeTransitionParams,
): ReconcileAuthorizationModeTransitionResult {
  const currentMode = S2AuthorizationModeSchema.parse(params.currentMode);
  const store = resolveAuthorizationModeSettingsStore(params.settingsStore);
  const previousMode = store.getLastAuthorizationMode();
  const transitioned = previousMode !== null && previousMode !== currentMode;
  const rolledBackFromDefaultB =
    previousMode === "explicit_default_b" && currentMode === "legacy_trust_cell";

  let revokedGrantCount = 0;
  let revokedGrantIds: string[] = [];
  if (rolledBackFromDefaultB) {
    const res = params.workspaceGrantStore.revokeAllActiveGrantsOnModeRollback(
      "authorization_mode_rollback",
      params.nowMs,
    );
    revokedGrantCount = res.revokedCount;
    revokedGrantIds = res.revokedGrantIds;
  }

  store.setLastAuthorizationMode(currentMode);
  return {
    previousMode,
    currentMode,
    transitioned,
    rolledBackFromDefaultB,
    revokedGrantCount,
    revokedGrantIds,
  };
}

export interface ConversationSummary {
  conversationId: string;
  turnCount: number;
  firstTurnAtMs: number;
  lastTurnAtMs: number;
  lastSpeaker: SpeakerAttribution | null;
  lastMode: string | null;
  preview: string;
}

export interface PersistedSpaceTurn {
  id: string;
  conversationId: string;
  turnWeight: "lightweight" | "heavyweight";
  userPrompt: string;
  assistantReply: string;
  provider: string | null;
  modelId: string | null;
  speaker: SpeakerAttribution | null;
  mode: "model" | "local_context_only" | null;
  citations: ChatTurnCitation[];
  createdAtMs: number;
}

export interface PersistedBotTurn extends PersistedSpaceTurn {
  harness: BotChatTurnRecord["harness"];
}

export function readRuntimeModelSettings(db: DatabaseSync): RuntimeModelSettings {
  const row = db
    .prepare(`SELECT value FROM daemon_meta WHERE key = ?`)
    .get(RUNTIME_MODEL_SETTINGS_META_KEY) as { value: string } | undefined;
  if (!row?.value) {
    return RuntimeModelSettingsSchema.parse({});
  }
  try {
    return RuntimeModelSettingsSchema.parse(JSON.parse(row.value));
  } catch {
    return RuntimeModelSettingsSchema.parse({});
  }
}

export function writeRuntimeModelSettings(
  db: DatabaseSync,
  raw: RuntimeModelSettings,
): RuntimeModelSettings {
  const parsed = RuntimeModelSettingsSchema.parse(raw);
  db.prepare(`INSERT OR REPLACE INTO daemon_meta(key, value) VALUES (?, ?)`).run(
    RUNTIME_MODEL_SETTINGS_META_KEY,
    JSON.stringify(parsed),
  );
  return parsed;
}

export interface SkippedPersistedGateway {
  id: string;
  providerId: string;
  code: string;
  reason: string;
}

export interface SpaceHistoryFilterOptions {
  excludedBotIds?: ReadonlySet<string>;
  excludedCompartmentIds?: ReadonlySet<string>;
}

/** Collects all built-in provider IDs (lowercased) that custom gateways must never collide with or hijack. */
export function collectBuiltinProviderIds(modelPort: ModelPort): Set<string> {
  return new Set<string>([
    DEFAULT_OPENAI_COMPATIBLE_PROVIDER.toLowerCase(),
    ...DEFAULT_PROVIDER_PROBE_DESCRIPTORS.map((d) => d.provider.toLowerCase()),
    ...modelPort.listBuiltinProviders().map((p) => p.toLowerCase()),
  ]);
}

function validatePersistedGateways(
  gateways: readonly ModelGatewayConfig[],
  modelPort: ModelPort,
  opts?: { daemonHost?: string; daemonPort?: number },
): { effectiveGateways: ModelGatewayConfig[]; skippedGateways: SkippedPersistedGateway[] } {
  const builtinProviders = collectBuiltinProviderIds(modelPort);
  const effectiveGateways: ModelGatewayConfig[] = [];
  const skippedGateways: SkippedPersistedGateway[] = [];
  for (const gw of gateways) {
    const lower = gw.providerId.toLowerCase();
    if (builtinProviders.has(lower)) {
      skippedGateways.push({
        id: gw.id,
        providerId: gw.providerId,
        code: "BuiltinProviderCollision",
        reason: `Skipped persisted gateway '${gw.id}': providerId '${gw.providerId}' collides with a built-in provider`,
      });
      continue;
    }
    if (!gw.enabled) {
      effectiveGateways.push(gw);
      continue;
    }
    try {
      const normalizedUrl = validateGatewayBaseUrl(gw.baseUrl, {
        daemonHost: opts?.daemonHost,
        daemonPort: opts?.daemonPort,
        apiFormat: gw.apiFormat,
      });
      effectiveGateways.push({ ...gw, baseUrl: normalizedUrl });
    } catch (err) {
      skippedGateways.push({
        id: gw.id,
        providerId: gw.providerId,
        code: err instanceof GatewayUrlBlockedError ? err.code : "invalid_gateway_url",
        reason: err instanceof Error ? err.message : "Blocked persisted gateway baseUrl",
      });
      effectiveGateways.push({ ...gw, enabled: false });
    }
  }
  return { effectiveGateways, skippedGateways };
}

export function readEffectiveRuntimeModelSettings(
  db: DatabaseSync,
  modelPort: ModelPort,
  opts?: { daemonHost?: string; daemonPort?: number },
): RuntimeModelSettings {
  const persisted = readRuntimeModelSettings(db);
  if (persisted.customGateways.length === 0) return persisted;
  const { effectiveGateways } = validatePersistedGateways(persisted.customGateways, modelPort, opts);
  return { ...persisted, customGateways: effectiveGateways };
}

export function hydrateRuntimeModelSettings(
  db: DatabaseSync,
  modelPort: ModelPort,
  cliDefaultModel?: DaemonDefaultModelConfig,
  opts?: { daemonHost?: string; daemonPort?: number },
): {
  settings: RuntimeModelSettings;
  activeDefaultModel?: DaemonDefaultModelConfig;
  skippedGateways: SkippedPersistedGateway[];
} {
  const persisted = readRuntimeModelSettings(db);
  const { effectiveGateways, skippedGateways } = validatePersistedGateways(persisted.customGateways, modelPort, opts);
  modelPort.syncOpenAiCompatibleGateways(effectiveGateways);
  modelPort.syncModelMetadataOverrides(persisted.modelOverrides);
  const settings: RuntimeModelSettings = { ...persisted, customGateways: effectiveGateways };
  const activeDefaultModel: DaemonDefaultModelConfig | undefined =
    settings.defaultProvider && settings.defaultModelId
      ? { provider: settings.defaultProvider, modelId: settings.defaultModelId }
      : cliDefaultModel;
  return { settings, activeDefaultModel, skippedGateways };
}

function ensureTurnMetadataColumns(db: DatabaseSync, tableName: "chat_turns" | "bot_chat_turns"): void {
  const cols = new Set(
    (db.prepare(`PRAGMA table_info(${tableName})`).all() as Array<{ name: string }>).map((c) => c.name),
  );
  if (!cols.has("speaker_json")) {
    db.exec(`ALTER TABLE ${tableName} ADD COLUMN speaker_json TEXT`);
  }
  if (!cols.has("mode")) {
    db.exec(`ALTER TABLE ${tableName} ADD COLUMN mode TEXT`);
  }
  if (!cols.has("citations_json")) {
    db.exec(`ALTER TABLE ${tableName} ADD COLUMN citations_json TEXT`);
  }
}

export function ensureChatHistorySchema(db: DatabaseSync): void {
  ensureTurnMetadataColumns(db, "chat_turns");
  ensureTurnMetadataColumns(db, "bot_chat_turns");
}

function stripPreviewFraming(raw: string): string {
  if (!raw) return "";
  const cleaned = raw
    .replace(/^\s*<SituationFrame\b[^>]*>[\s\S]*?<\/SituationFrame>\s*/gi, "")
    .replace(/^\s*\[SituationFrame\][\s\S]*?\[\/SituationFrame\]\s*/gi, "")
    .replace(/^(?:\s*\[(?:SituationFrame|CurrentViewContext|ViewContext|SystemContext)\b[^\]]*\]\s*)+/gi, "")
    .replace(/^(?:\s*\[当前正在(?:查看|只读浏览)[^\]]+\]\s*)+/g, "")
    .replace(/^(?:\s*\[引用(?:笔记|画布|文件|协作者)「[^」]+」(?:\s*\(id:\s*[^)]+\))?\]\s*)+/g, "")
    .trim();
  return cleaned.length > 0 ? cleaned : raw.trim();
}

function buildPreview(prompt: string): string {
  const compact = stripPreviewFraming(prompt).replace(/\s+/g, " ").trim();
  if (compact.length <= 140) return compact;
  return `${compact.slice(0, 137)}...`;
}

export function listSpaceConversationsInDb(
  db: DatabaseSync,
  spaceId: string,
  filter?: SpaceHistoryFilterOptions,
): ConversationSummary[] {
  const excluded = collectDaemonExcludedState(db, filter);
  const excludedBotArr = [...excluded.botIds];
  const botClause =
    excludedBotArr.length > 0
      ? ` AND (speaker_json IS NULL OR COALESCE(json_extract(speaker_json, '$.botId'), '') NOT IN (${excludedBotArr.map(() => "?").join(", ")}))`
      : "";

  const groups = db
    .prepare(
      `SELECT conversation_id,
              COUNT(*) AS turn_count,
              MIN(created_at_ms) AS first_turn_at_ms,
              MAX(created_at_ms) AS last_turn_at_ms
       FROM chat_turns
       WHERE space_id = ?${botClause}
       GROUP BY conversation_id
       ORDER BY last_turn_at_ms DESC, conversation_id ASC`,
    )
    .all(spaceId, ...excludedBotArr) as Array<{
    conversation_id: string;
    turn_count: number;
    first_turn_at_ms: number;
    last_turn_at_ms: number;
  }>;

  const latestStmt = db.prepare(
    `SELECT user_prompt, speaker_json, mode
     FROM chat_turns
     WHERE space_id = ? AND conversation_id = ?${botClause}
     ORDER BY created_at_ms DESC, rowid DESC
     LIMIT 1`,
  );

  return groups.map((g) => {
    const latest = latestStmt.get(spaceId, g.conversation_id, ...excludedBotArr) as
      | { user_prompt: string; speaker_json?: string | null; mode?: string | null }
      | undefined;
    return {
      conversationId: g.conversation_id,
      turnCount: Number(g.turn_count),
      firstTurnAtMs: Number(g.first_turn_at_ms),
      lastTurnAtMs: Number(g.last_turn_at_ms),
      lastSpeaker: safeParseJson<SpeakerAttribution | null>(latest?.speaker_json, null),
      lastMode: latest?.mode ?? null,
      preview: buildPreview(latest?.user_prompt ?? ""),
    };
  });
}

export function listSpaceTurnsPaginatedInDb(
  db: DatabaseSync,
  spaceId: string,
  opts: {
    conversationId?: string;
    limit?: number;
    beforeMs?: number;
    excludedBotIds?: ReadonlySet<string>;
    excludedCompartmentIds?: ReadonlySet<string>;
  } = {},
): PersistedSpaceTurn[] {
  const limit = Math.min(200, Math.max(1, Math.floor(opts.limit ?? 50)));
  const excluded = collectDaemonExcludedState(db, opts);
  const where: string[] = [`space_id = ?`];
  const params: Array<string | number> = [spaceId];
  if (opts.conversationId) {
    where.push(`conversation_id = ?`);
    params.push(opts.conversationId);
  }
  if (opts.beforeMs !== undefined) {
    where.push(`created_at_ms < ?`);
    params.push(opts.beforeMs);
  }
  if (excluded.botIds.size > 0) {
    const excludedBotArr = [...excluded.botIds];
    where.push(
      `(speaker_json IS NULL OR COALESCE(json_extract(speaker_json, '$.botId'), '') NOT IN (${excludedBotArr.map(() => "?").join(", ")}))`,
    );
    params.push(...excludedBotArr);
  }
  const rows = db
    .prepare(
      `SELECT * FROM chat_turns
       WHERE ${where.join(" AND ")}
       ORDER BY created_at_ms DESC, rowid DESC
       LIMIT ?`,
    )
    .all(...params, limit) as unknown as ChatTurnRow[];
  rows.reverse();
  return rows.map((r) => {
    const mapped = mapChatTurnRow(r);
    return {
      id: mapped.id,
      conversationId: mapped.conversationId,
      turnWeight: mapped.turnWeight,
      userPrompt: mapped.userPrompt,
      assistantReply: mapped.assistantReply,
      provider: mapped.provider,
      modelId: mapped.modelId,
      speaker: mapped.speaker ?? null,
      mode: mapped.mode ?? null,
      citations: filterExcludedCitations(mapped.citations ?? [], excluded),
      createdAtMs: mapped.createdAtMs,
    };
  });
}

export function deleteSpaceConversationWithTurnIdsInDb(
  db: DatabaseSync,
  spaceId: string,
  conversationId: string,
): { deletedTurns: number; deletedTurnIds: string[] } {
  const inOuterTx = db.isTransaction;
  if (!inOuterTx) db.exec("PRAGMA secure_delete = ON;");
  let deletedTurns = 0;
  let deletedTurnIds: string[] = [];
  const runBody = () => {
    const rows = db
      .prepare(`SELECT id FROM chat_turns WHERE space_id = ? AND conversation_id = ?`)
      .all(spaceId, conversationId) as Array<{ id: string }>;
    deletedTurnIds = rows.map((r) => r.id);
    const res = db
      .prepare(`DELETE FROM chat_turns WHERE space_id = ? AND conversation_id = ?`)
      .run(spaceId, conversationId);
    deletedTurns = Number(res.changes);
    if (deletedTurns > 0) optimizeTurnsFtsIfExists(db);
  };
  if (inOuterTx) {
    db.exec("SAVEPOINT silan_delete_space_conv");
    try {
      runBody();
      db.exec("RELEASE SAVEPOINT silan_delete_space_conv");
    } catch (err) {
      try {
        db.exec("ROLLBACK TO SAVEPOINT silan_delete_space_conv");
        db.exec("RELEASE SAVEPOINT silan_delete_space_conv");
      } catch { /* keep original error */ }
      throw err;
    }
  } else {
    db.exec("BEGIN IMMEDIATE");
    try {
      runBody();
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
    if (deletedTurns > 0) {
      runStrictWalTruncateAndVacuum(db, `daemon:delete_space_conv:${spaceId}:${conversationId}`);
    }
  }
  return { deletedTurns, deletedTurnIds };
}

export function deleteSpaceConversationInDb(
  db: DatabaseSync,
  spaceId: string,
  conversationId: string,
): number {
  return deleteSpaceConversationWithTurnIdsInDb(db, spaceId, conversationId).deletedTurns;
}

export function truncateSpaceConversationFromTurnInDb(
  db: DatabaseSync,
  spaceId: string,
  conversationId: string,
  fromTurnId: string,
): { deletedTurns: number; deletedTurnIds: string[]; remainingTurns: number } {
  const cleanFromTurnId = fromTurnId.replace(/:user$/, "").trim();
  if (!cleanFromTurnId) {
    return { deletedTurns: 0, deletedTurnIds: [], remainingTurns: 0 };
  }
  const inOuterTx = db.isTransaction;
  if (!inOuterTx) db.exec("PRAGMA secure_delete = ON;");
  let deletedTurns = 0;
  let deletedTurnIds: string[] = [];
  let remainingTurns = 0;

  const runBody = () => {
    const anchor = db
      .prepare(
        `SELECT id, created_at_ms, rowid AS row_id
         FROM chat_turns
         WHERE space_id = ? AND conversation_id = ? AND id = ?
         LIMIT 1`,
      )
      .get(spaceId, conversationId, cleanFromTurnId) as
      | { id: string; created_at_ms: number; row_id: number }
      | undefined;

    if (anchor) {
      const targetRows = db
        .prepare(
          `SELECT id
           FROM chat_turns
           WHERE space_id = ? AND conversation_id = ?
             AND (created_at_ms > ? OR (created_at_ms = ? AND rowid >= ?))`,
        )
        .all(
          spaceId,
          conversationId,
          anchor.created_at_ms,
          anchor.created_at_ms,
          anchor.row_id,
        ) as Array<{ id: string }>;
      deletedTurnIds = targetRows.map((r) => r.id);
      if (deletedTurnIds.length > 0) {
        const res = db
          .prepare(
            `DELETE FROM chat_turns
             WHERE space_id = ? AND conversation_id = ?
               AND (created_at_ms > ? OR (created_at_ms = ? AND rowid >= ?))`,
          )
          .run(
            spaceId,
            conversationId,
            anchor.created_at_ms,
            anchor.created_at_ms,
            anchor.row_id,
          );
        deletedTurns = Number(res.changes);
        if (deletedTurns > 0) optimizeTurnsFtsIfExists(db);
      }
    }

    const remRow = db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM chat_turns WHERE space_id = ? AND conversation_id = ?`,
      )
      .get(spaceId, conversationId) as { cnt: number } | undefined;
    remainingTurns = Number(remRow?.cnt ?? 0);
  };

  if (inOuterTx) {
    db.exec("SAVEPOINT silan_truncate_space_conv");
    try {
      runBody();
      db.exec("RELEASE SAVEPOINT silan_truncate_space_conv");
    } catch (err) {
      try {
        db.exec("ROLLBACK TO SAVEPOINT silan_truncate_space_conv");
        db.exec("RELEASE SAVEPOINT silan_truncate_space_conv");
      } catch {
        /* keep original error */
      }
      throw err;
    }
  } else {
    db.exec("BEGIN IMMEDIATE");
    try {
      runBody();
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
    if (deletedTurns > 0) {
      runStrictWalTruncateAndVacuum(
        db,
        `daemon:truncate_space_conv:${spaceId}:${conversationId}`,
      );
    }
  }
  return { deletedTurns, deletedTurnIds, remainingTurns };
}

export function listBotConversationsInDb(db: DatabaseSync, botId: string): ConversationSummary[] {
  const groups = db
    .prepare(
      `SELECT conversation_id,
              COUNT(*) AS turn_count,
              MIN(created_at_ms) AS first_turn_at_ms,
              MAX(created_at_ms) AS last_turn_at_ms
       FROM bot_chat_turns
       WHERE bot_id = ?
       GROUP BY conversation_id
       ORDER BY last_turn_at_ms DESC, conversation_id ASC`,
    )
    .all(botId) as Array<{
    conversation_id: string;
    turn_count: number;
    first_turn_at_ms: number;
    last_turn_at_ms: number;
  }>;

  const latestStmt = db.prepare(
    `SELECT user_prompt, speaker_json, mode
     FROM bot_chat_turns
     WHERE bot_id = ? AND conversation_id = ?
     ORDER BY created_at_ms DESC, rowid DESC
     LIMIT 1`,
  );

  return groups.map((g) => {
    const latest = latestStmt.get(botId, g.conversation_id) as
      | { user_prompt: string; speaker_json?: string | null; mode?: string | null }
      | undefined;
    return {
      conversationId: g.conversation_id,
      turnCount: Number(g.turn_count),
      firstTurnAtMs: Number(g.first_turn_at_ms),
      lastTurnAtMs: Number(g.last_turn_at_ms),
      lastSpeaker: safeParseJson<SpeakerAttribution | null>(latest?.speaker_json, null),
      lastMode: latest?.mode ?? null,
      preview: buildPreview(latest?.user_prompt ?? ""),
    };
  });
}

export function listBotTurnsPaginatedInDb(
  db: DatabaseSync,
  botId: string,
  opts: {
    conversationId?: string;
    limit?: number;
    beforeMs?: number;
    excludedBotIds?: Iterable<string>;
    excludedCompartmentIds?: Iterable<string>;
  } = {},
): PersistedBotTurn[] {
  const limit = Math.min(200, Math.max(1, Math.floor(opts.limit ?? 50)));
  const excluded = collectDaemonExcludedState(db, opts);
  const where: string[] = [`bot_id = ?`];
  const params: Array<string | number> = [botId];
  if (opts.conversationId) {
    where.push(`conversation_id = ?`);
    params.push(opts.conversationId);
  }
  if (opts.beforeMs !== undefined) {
    where.push(`created_at_ms < ?`);
    params.push(opts.beforeMs);
  }
  const rows = db
    .prepare(
      `SELECT * FROM bot_chat_turns
       WHERE ${where.join(" AND ")}
       ORDER BY created_at_ms DESC, rowid DESC
       LIMIT ?`,
    )
    .all(...params, limit) as unknown as Array<{
    id: string;
    conversation_id: string;
    turn_weight: "lightweight" | "heavyweight";
    user_prompt: string;
    assistant_reply: string;
    provider: string | null;
    model_id: string | null;
    harness: BotChatTurnRecord["harness"];
    speaker_json?: string | null;
    mode?: string | null;
    citations_json?: string | null;
    created_at_ms: number;
  }>;
  rows.reverse();
  return rows.map((r) => ({
    id: r.id,
    conversationId: r.conversation_id,
    turnWeight: r.turn_weight,
    userPrompt: r.user_prompt,
    assistantReply: r.assistant_reply,
    provider: r.provider,
    modelId: r.model_id,
    harness: r.harness,
    speaker: safeParseJson<SpeakerAttribution | null>(r.speaker_json, null),
    mode: r.mode === "model" || r.mode === "local_context_only" ? r.mode : null,
    citations: filterExcludedCitations(safeParseJson<ChatTurnCitation[]>(r.citations_json, []), excluded),
    createdAtMs: r.created_at_ms,
  }));
}

export function deleteBotConversationWithTurnIdsInDb(
  db: DatabaseSync,
  botId: string,
  conversationId: string,
): { deletedTurns: number; deletedTurnIds: string[] } {
  const inOuterTx = db.isTransaction;
  if (!inOuterTx) db.exec("PRAGMA secure_delete = ON;");
  let deletedTurns = 0;
  let deletedTurnIds: string[] = [];
  const runBody = () => {
    const rows = db
      .prepare(`SELECT id FROM bot_chat_turns WHERE bot_id = ? AND conversation_id = ?`)
      .all(botId, conversationId) as Array<{ id: string }>;
    deletedTurnIds = rows.map((r) => r.id);
    const res = db
      .prepare(`DELETE FROM bot_chat_turns WHERE bot_id = ? AND conversation_id = ?`)
      .run(botId, conversationId);
    deletedTurns = Number(res.changes);
    if (deletedTurns > 0) optimizeTurnsFtsIfExists(db);
  };
  if (inOuterTx) {
    db.exec("SAVEPOINT silan_delete_bot_conv");
    try {
      runBody();
      db.exec("RELEASE SAVEPOINT silan_delete_bot_conv");
    } catch (err) {
      try {
        db.exec("ROLLBACK TO SAVEPOINT silan_delete_bot_conv");
        db.exec("RELEASE SAVEPOINT silan_delete_bot_conv");
      } catch { /* keep original error */ }
      throw err;
    }
  } else {
    db.exec("BEGIN IMMEDIATE");
    try {
      runBody();
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
    if (deletedTurns > 0) {
      runStrictWalTruncateAndVacuum(db, `daemon:delete_bot_conv:${botId}:${conversationId}`);
    }
  }
  return { deletedTurns, deletedTurnIds };
}

export function deleteBotConversationInDb(
  db: DatabaseSync,
  botId: string,
  conversationId: string,
): number {
  return deleteBotConversationWithTurnIdsInDb(db, botId, conversationId).deletedTurns;
}

function querySpaceCounts(rows: Array<{ space_id: string | null; cnt: number }>): Map<string, number> {
  const map = new Map<string, number>();
  for (const r of rows) if (r.space_id) map.set(r.space_id, Number(r.cnt));
  return map;
}

export function countPerSpaceDaemonAggregatesInDb(
  db: DatabaseSync,
  opts: { includeArchived: boolean; excludedBotIds: ReadonlySet<string> },
): {
  delibCounts: Map<string, number>;
  mandateCounts: Map<string, number>;
  wsCounts: Map<string, number>;
  convCounts: Map<string, number>;
} {
  const excludedBotArr = [...opts.excludedBotIds];
  const convBotFilter =
    excludedBotArr.length > 0
      ? ` WHERE (speaker_json IS NULL OR COALESCE(json_extract(speaker_json, '$.botId'), '') NOT IN (${excludedBotArr.map(() => "?").join(", ")}))`
      : "";
  const wsWhereParts: string[] = [];
  if (!opts.includeArchived) wsWhereParts.push(`lifecycle_state = 'active'`);
  if (excludedBotArr.length > 0) {
    wsWhereParts.push(`(bot_id IS NULL OR bot_id NOT IN (${excludedBotArr.map(() => "?").join(", ")}))`);
  }
  const wsWhereSql = wsWhereParts.length > 0 ? ` WHERE ${wsWhereParts.join(" AND ")}` : "";
  return {
    delibCounts: querySpaceCounts(
      db.prepare(`SELECT space_id, COUNT(*) AS cnt FROM deliberations GROUP BY space_id`).all() as Array<{ space_id: string | null; cnt: number }>,
    ),
    mandateCounts: querySpaceCounts(
      db.prepare(`SELECT space_id, COUNT(*) AS cnt FROM mandates GROUP BY space_id`).all() as Array<{ space_id: string | null; cnt: number }>,
    ),
    wsCounts: querySpaceCounts(
      db
        .prepare(`SELECT space_id, COUNT(*) AS cnt FROM workstream_bindings${wsWhereSql} GROUP BY space_id`)
        .all(...excludedBotArr) as Array<{ space_id: string | null; cnt: number }>,
    ),
    convCounts: querySpaceCounts(
      db
        .prepare(`SELECT space_id, COUNT(DISTINCT conversation_id) AS cnt FROM chat_turns${convBotFilter} GROUP BY space_id`)
        .all(...excludedBotArr) as Array<{ space_id: string | null; cnt: number }>,
    ),
  };
}
