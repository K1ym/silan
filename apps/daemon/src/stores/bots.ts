import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  AttachSpaceBotInputSchema,
  attenuateBotCapPreset,
  attenuateBotDisclosurePolicy,
  BotCapPresetSchema,
  BotDisclosurePolicySchema,
  BotHandleSchema,
  BotSchema,
  CreateBotInputSchema,
  CreateWorkstreamBindingInputSchema,
  DEFAULT_BOT_CAP_PRESET,
  DEFAULT_BOT_DISCLOSURE_POLICY,
  PartialBotDisclosurePolicySchema,
  SpaceBotSchema,
  UpdateBotInputSchema,
  UpdateSpaceBotInputSchema,
  WorkstreamBindingSchema,
  type AttachSpaceBotInput,
  type Bot,
  type CreateBotInput,
  type CreateWorkstreamBindingInput,
  type Space,
  type SpaceBot,
  type SpeakerAttribution,
  type UpdateBotInput,
  type UpdateSpaceBotInput,
  type WorkstreamBinding,
} from "../../../../packages/contracts/src/index.ts";
import { CompartmentShreddedError } from "../../../../packages/memory/src/index.ts";
import { isReservedCompartmentId } from "../types.ts";
import { mapSpaceRow, safeParseJson, type ChatTurnCitation, type SpaceRow } from "./mappers.ts";
import {
  collectDaemonExcludedState,
  filterExcludedCitations,
  isDaemonCompartmentShreddedInDb,
  type StoreTxHelpers,
} from "./shred-purge.ts";

export interface BotRow {
  id: string;
  name: string;
  handle: string;
  handle_lower: string;
  description: string | null;
  discipline: string | null;
  persona_prompt: string;
  lifecycle_state: Bot["lifecycleState"];
  archived_at_ms: number | null;
  compartment_id: string;
  default_provider: string | null;
  default_model: string | null;
  default_harness: Bot["defaultHarness"];
  tool_whitelist_json: string;
  cap_preset_json: string;
  disclosure_policy_json: string;
  tags_json: string;
  created_at_ms: number;
  updated_at_ms: number;
}

export interface SpaceBotRow {
  space_id: string;
  bot_id: string;
  role_label: string | null;
  status: SpaceBot["status"];
  provider_override: string | null;
  model_override: string | null;
  harness_override: SpaceBot["harnessOverride"] | null;
  cap_ceiling_json: string;
  disclosure_override_json: string | null;
  auto_attached: number;
  mounted_at_ms: number;
  updated_at_ms: number;
}

export interface WorkstreamBindingRow {
  id: string;
  space_id: string;
  compartment_id: string;
  conversation_id: string;
  bot_id: string | null;
  label: string;
  executor_hint: string | null;
  watch_globs_json: string;
  contract_globs_json: string;
  generation: number;
  ack_cursor: number;
  lifecycle_state: WorkstreamBinding["lifecycleState"];
  created_at_ms: number;
  updated_at_ms: number;
}

export interface BotChatTurnRecord {
  id: string;
  botId: string;
  compartmentId: string;
  conversationId: string;
  turnWeight: "lightweight" | "heavyweight";
  userPrompt: string;
  assistantReply: string;
  provider: string | null;
  modelId: string | null;
  harness: Bot["defaultHarness"];
  speaker?: SpeakerAttribution | null;
  mode?: "model" | "local_context_only" | null;
  citations?: ChatTurnCitation[];
  createdAtMs: number;
}

export function deriveBotHandle(name: string, explicit?: string): string {
  if (explicit) return BotHandleSchema.parse(explicit);
  const compact = name
    .trim()
    .replace(/[\u0000-\u001f\u007f]+/g, "")
    .replace(/[\s@]+/g, "-")
    .slice(0, 64);
  return BotHandleSchema.parse(compact || `bot-${crypto.randomUUID().slice(0, 8)}`);
}

export function mapBotRow(r: BotRow): Bot {
  return BotSchema.parse({
    id: r.id,
    name: r.name,
    handle: r.handle,
    description: r.description ?? undefined,
    discipline: r.discipline ?? undefined,
    personaPrompt: r.persona_prompt,
    lifecycleState: r.lifecycle_state ?? "active",
    archivedAtMs: r.archived_at_ms ?? null,
    compartmentId: r.compartment_id,
    defaultProvider: r.default_provider ?? undefined,
    defaultModel: r.default_model ?? undefined,
    defaultHarness: r.default_harness ?? "model",
    toolWhitelist: JSON.parse(r.tool_whitelist_json) as string[],
    capPreset: BotCapPresetSchema.parse(JSON.parse(r.cap_preset_json)),
    disclosurePolicy: BotDisclosurePolicySchema.parse(JSON.parse(r.disclosure_policy_json)),
    tags: JSON.parse(r.tags_json) as string[],
    createdAtMs: r.created_at_ms,
    updatedAtMs: r.updated_at_ms,
  });
}

export function mapSpaceBotRow(r: SpaceBotRow): SpaceBot {
  return SpaceBotSchema.parse({
    spaceId: r.space_id,
    botId: r.bot_id,
    roleLabel: r.role_label ?? undefined,
    status: r.status,
    providerOverride: r.provider_override ?? undefined,
    modelOverride: r.model_override ?? undefined,
    harnessOverride: r.harness_override ?? undefined,
    capCeiling: BotCapPresetSchema.parse(JSON.parse(r.cap_ceiling_json)),
    disclosureOverride: r.disclosure_override_json
      ? PartialBotDisclosurePolicySchema.parse(JSON.parse(r.disclosure_override_json))
      : undefined,
    autoAttached: r.auto_attached === 1,
    mountedAtMs: r.mounted_at_ms,
    updatedAtMs: r.updated_at_ms,
  });
}

export function mapWorkstreamRow(r: WorkstreamBindingRow): WorkstreamBinding {
  return WorkstreamBindingSchema.parse({
    id: r.id,
    spaceId: r.space_id,
    compartmentId: r.compartment_id,
    conversationId: r.conversation_id,
    botId: r.bot_id ?? null,
    label: r.label,
    executorHint: r.executor_hint ?? undefined,
    watchGlobs: JSON.parse(r.watch_globs_json) as string[],
    contractGlobs: JSON.parse(r.contract_globs_json) as string[],
    generation: r.generation,
    ackCursor: r.ack_cursor,
    lifecycleState: r.lifecycle_state ?? "active",
    createdAtMs: r.created_at_ms,
    updatedAtMs: r.updated_at_ms,
  });
}

export function initBotStoreSchema(db: DatabaseSync): void {
  const spaceCols = new Set(
    (db.prepare(`PRAGMA table_info(spaces)`).all() as Array<{ name: string }>).map((c) => c.name),
  );
  if (!spaceCols.has("lifecycle_state")) {
    db.exec(`ALTER TABLE spaces ADD COLUMN lifecycle_state TEXT NOT NULL DEFAULT 'active'`);
  }
  if (!spaceCols.has("archived_at_ms")) {
    db.exec(`ALTER TABLE spaces ADD COLUMN archived_at_ms INTEGER`);
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS bots (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      handle TEXT NOT NULL,
      handle_lower TEXT NOT NULL UNIQUE,
      description TEXT,
      discipline TEXT,
      persona_prompt TEXT NOT NULL,
      lifecycle_state TEXT NOT NULL DEFAULT 'active',
      archived_at_ms INTEGER,
      compartment_id TEXT NOT NULL UNIQUE,
      default_provider TEXT,
      default_model TEXT,
      default_harness TEXT NOT NULL DEFAULT 'model',
      tool_whitelist_json TEXT NOT NULL DEFAULT '[]',
      cap_preset_json TEXT NOT NULL,
      disclosure_policy_json TEXT NOT NULL,
      tags_json TEXT NOT NULL DEFAULT '[]',
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_bots_lifecycle ON bots(lifecycle_state, updated_at_ms DESC);

    CREATE TABLE IF NOT EXISTS space_bots (
      space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
      bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
      role_label TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      provider_override TEXT,
      model_override TEXT,
      harness_override TEXT,
      cap_ceiling_json TEXT NOT NULL,
      disclosure_override_json TEXT,
      auto_attached INTEGER NOT NULL DEFAULT 0,
      mounted_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL,
      PRIMARY KEY (space_id, bot_id)
    );

    CREATE INDEX IF NOT EXISTS idx_space_bots_bot ON space_bots(bot_id);

    CREATE TABLE IF NOT EXISTS workstream_bindings (
      id TEXT PRIMARY KEY,
      space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
      compartment_id TEXT NOT NULL,
      conversation_id TEXT NOT NULL,
      bot_id TEXT REFERENCES bots(id) ON DELETE SET NULL,
      label TEXT NOT NULL,
      executor_hint TEXT,
      watch_globs_json TEXT NOT NULL DEFAULT '[]',
      contract_globs_json TEXT NOT NULL DEFAULT '[]',
      generation INTEGER NOT NULL DEFAULT 1,
      ack_cursor INTEGER NOT NULL DEFAULT 0,
      lifecycle_state TEXT NOT NULL DEFAULT 'active',
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_workstreams_space ON workstream_bindings(space_id, lifecycle_state);
    CREATE INDEX IF NOT EXISTS idx_workstreams_compartment ON workstream_bindings(compartment_id);

    CREATE TABLE IF NOT EXISTS bot_chat_turns (
      id TEXT PRIMARY KEY,
      bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
      compartment_id TEXT NOT NULL,
      conversation_id TEXT NOT NULL,
      turn_weight TEXT NOT NULL,
      user_prompt TEXT NOT NULL,
      assistant_reply TEXT NOT NULL,
      provider TEXT,
      model_id TEXT,
      harness TEXT NOT NULL DEFAULT 'model',
      speaker_json TEXT,
      mode TEXT,
      citations_json TEXT,
      created_at_ms INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_bot_chat_turns_conv ON bot_chat_turns(bot_id, conversation_id, created_at_ms);
    CREATE INDEX IF NOT EXISTS idx_bot_chat_turns_compartment ON bot_chat_turns(compartment_id);
  `);
}

export function createWorkstreamBindingInDb(
  h: StoreTxHelpers,
  spaceId: string,
  compartmentId: string,
  raw: CreateWorkstreamBindingInput,
  authorityEpoch: number,
): WorkstreamBinding {
  const input = CreateWorkstreamBindingInputSchema.parse(raw);
  const id = input.id ?? `ws_${crypto.randomUUID()}`;
  const conversationId = input.conversationId ?? `conv_${crypto.randomUUID()}`;
  const now = h.nowMs();
  return h.runInTx(() => {
    h.db
      .prepare(
        `INSERT INTO workstream_bindings(
           id, space_id, compartment_id, conversation_id, bot_id, label, executor_hint,
           watch_globs_json, contract_globs_json, generation, ack_cursor, lifecycle_state,
           created_at_ms, updated_at_ms
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, 'active', ?, ?)`,
      )
      .run(
        id,
        spaceId,
        compartmentId,
        conversationId,
        input.botId ?? null,
        input.label,
        input.executorHint ?? null,
        JSON.stringify(input.watchGlobs),
        JSON.stringify(input.contractGlobs),
        now,
        now,
      );
    const binding = mapWorkstreamRow(
      h.db.prepare(`SELECT * FROM workstream_bindings WHERE id = ?`).get(id) as unknown as WorkstreamBindingRow,
    );
    const ev = h.insertEventInTx({
      type: "workstream.bound",
      spaceId,
      entityId: binding.id,
      authorityEpoch,
      payload: { conversationId: binding.conversationId, botId: binding.botId, label: binding.label },
    });
    return { result: binding, events: [ev] };
  });
}

export function listWorkstreamBindingsInDb(
  db: DatabaseSync,
  spaceId: string,
  opts?: { includeArchived?: boolean },
): WorkstreamBinding[] {
  const rows = (
    opts?.includeArchived
      ? db.prepare(`SELECT * FROM workstream_bindings WHERE space_id = ? ORDER BY created_at_ms ASC`).all(spaceId)
      : db
          .prepare(
            `SELECT * FROM workstream_bindings WHERE space_id = ? AND lifecycle_state = 'active' ORDER BY created_at_ms ASC`,
          )
          .all(spaceId)
  ) as unknown as WorkstreamBindingRow[];
  return rows.map(mapWorkstreamRow);
}

export function archiveWorkstreamBindingInDb(
  h: StoreTxHelpers,
  spaceId: string,
  bindingId: string,
  authorityEpoch: number,
): WorkstreamBinding | undefined {
  return h.runInTx(() => {
    const existing = h.db
      .prepare(`SELECT * FROM workstream_bindings WHERE id = ? AND space_id = ?`)
      .get(bindingId, spaceId) as WorkstreamBindingRow | undefined;
    if (!existing) return { result: undefined, events: [] };
    const now = h.nowMs();
    h.db
      .prepare(`UPDATE workstream_bindings SET lifecycle_state = 'archived', updated_at_ms = ? WHERE id = ?`)
      .run(now, bindingId);
    const updated = mapWorkstreamRow(
      h.db.prepare(`SELECT * FROM workstream_bindings WHERE id = ?`).get(bindingId) as unknown as WorkstreamBindingRow,
    );
    const ev = h.insertEventInTx({
      type: "workstream.archived",
      spaceId,
      entityId: updated.id,
      authorityEpoch,
      payload: { conversationId: updated.conversationId },
    });
    return { result: updated, events: [ev] };
  });
}

export function recordBotChatTurnInDb(
  db: DatabaseSync,
  input: Omit<BotChatTurnRecord, "createdAtMs"> & { createdAtMs: number },
): BotChatTurnRecord {
  if (isDaemonCompartmentShreddedInDb(db, input.compartmentId)) {
    throw new CompartmentShreddedError(input.compartmentId, "bot_chat_turn_write");
  }
  db.prepare(
    `INSERT INTO bot_chat_turns(
       id, bot_id, compartment_id, conversation_id, turn_weight,
       user_prompt, assistant_reply, provider, model_id, harness, speaker_json, mode, citations_json, created_at_ms
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    input.id,
    input.botId,
    input.compartmentId,
    input.conversationId,
    input.turnWeight,
    input.userPrompt,
    input.assistantReply,
    input.provider,
    input.modelId,
    input.harness,
    input.speaker !== undefined && input.speaker !== null ? JSON.stringify(input.speaker) : null,
    input.mode ?? null,
    input.citations !== undefined ? JSON.stringify(input.citations) : null,
    input.createdAtMs,
  );
  return input;
}

export function listBotChatTurnsInDb(
  db: DatabaseSync,
  botId: string,
  conversationId: string,
  limit = 12,
): BotChatTurnRecord[] {
  const safeLimit = Math.min(100, Math.max(1, Math.floor(limit)));
  const excluded = collectDaemonExcludedState(db);
  const rows = db
    .prepare(
      `SELECT * FROM bot_chat_turns
       WHERE bot_id = ? AND conversation_id = ?
       ORDER BY created_at_ms DESC, rowid DESC
       LIMIT ?`,
    )
    .all(botId, conversationId, safeLimit) as unknown as Array<{
    id: string;
    bot_id: string;
    compartment_id: string;
    conversation_id: string;
    turn_weight: "lightweight" | "heavyweight";
    user_prompt: string;
    assistant_reply: string;
    provider: string | null;
    model_id: string | null;
    harness: Bot["defaultHarness"];
    speaker_json?: string | null;
    mode?: string | null;
    citations_json?: string | null;
    created_at_ms: number;
  }>;
  return rows.reverse().map((r) => ({
    id: r.id,
    botId: r.bot_id,
    compartmentId: r.compartment_id,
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

export class BotStore {
  private readonly h: StoreTxHelpers;

  constructor(helpers: StoreTxHelpers) {
    this.h = helpers;
    initBotStoreSchema(this.h.db);
  }

  createBot(raw: CreateBotInput, authorityEpoch: number): Bot {
    const input = CreateBotInputSchema.parse(raw);
    const id = input.id ?? `bot_${crypto.randomUUID()}`;
    const handle = deriveBotHandle(input.name, input.handle);
    const compartmentId = input.compartmentId ?? `cmp_bot_${id}`;
    if (compartmentId === "cmp_global" || isReservedCompartmentId(compartmentId)) {
      throw new Error(`ReservedCompartmentId: '${compartmentId}' cannot be assigned to a Bot`);
    }
    const capPreset = BotCapPresetSchema.parse(input.capPreset ?? DEFAULT_BOT_CAP_PRESET);
    const disclosurePolicy = BotDisclosurePolicySchema.parse(
      input.disclosurePolicy ?? DEFAULT_BOT_DISCLOSURE_POLICY,
    );
    const now = this.h.nowMs();
    return this.h.runInTx(() => {
      this.h.db
        .prepare(
          `INSERT INTO bots(
             id, name, handle, handle_lower, description, discipline, persona_prompt,
             lifecycle_state, archived_at_ms, compartment_id, default_provider, default_model,
             default_harness, tool_whitelist_json, cap_preset_json, disclosure_policy_json,
             tags_json, created_at_ms, updated_at_ms
           ) VALUES (?, ?, ?, ?, ?, ?, ?, 'active', NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          input.name,
          handle,
          handle.toLowerCase(),
          input.description ?? null,
          input.discipline ?? null,
          input.personaPrompt,
          compartmentId,
          input.defaultProvider ?? null,
          input.defaultModel ?? null,
          input.defaultHarness,
          JSON.stringify(input.toolWhitelist),
          JSON.stringify(capPreset),
          JSON.stringify(disclosurePolicy),
          JSON.stringify(input.tags),
          now,
          now,
        );
      const bot = mapBotRow(this.h.db.prepare(`SELECT * FROM bots WHERE id = ?`).get(id) as unknown as BotRow);
      const ev = this.h.insertEventInTx({
        type: "bot.created",
        spaceId: null,
        entityId: bot.id,
        authorityEpoch,
        payload: { name: bot.name, handle: bot.handle, compartmentId: bot.compartmentId, defaultHarness: bot.defaultHarness },
      });
      return { result: bot, events: [ev] };
    });
  }

  getBot(id: string): Bot | undefined {
    const row = this.h.db.prepare(`SELECT * FROM bots WHERE id = ?`).get(id) as BotRow | undefined;
    return row ? mapBotRow(row) : undefined;
  }

  getBotByHandle(handle: string): Bot | undefined {
    const row = this.h.db
      .prepare(`SELECT * FROM bots WHERE handle_lower = ?`)
      .get(handle.trim().toLowerCase()) as BotRow | undefined;
    return row ? mapBotRow(row) : undefined;
  }

  getBotByCompartment(compartmentId: string): Bot | undefined {
    const row = this.h.db
      .prepare(`SELECT * FROM bots WHERE compartment_id = ?`)
      .get(compartmentId) as BotRow | undefined;
    return row ? mapBotRow(row) : undefined;
  }

  listBots(opts?: { includeArchived?: boolean }): Bot[] {
    const sql = opts?.includeArchived
      ? `SELECT * FROM bots ORDER BY created_at_ms ASC`
      : `SELECT * FROM bots WHERE lifecycle_state = 'active' ORDER BY created_at_ms ASC`;
    return (this.h.db.prepare(sql).all() as unknown as BotRow[]).map(mapBotRow);
  }

  getExcludedBotCompartmentIds(): string[] {
    const rows = this.h.db
      .prepare(`SELECT compartment_id, disclosure_policy_json FROM bots`)
      .all() as unknown as Array<{ compartment_id: string; disclosure_policy_json: string }>;
    const excluded: string[] = [];
    for (const r of rows) {
      if (isDaemonCompartmentShreddedInDb(this.h.db, r.compartment_id)) {
        excluded.push(r.compartment_id);
        continue;
      }
      try {
        const policy = BotDisclosurePolicySchema.parse(JSON.parse(r.disclosure_policy_json));
        if (!policy.shareWithBrain) excluded.push(r.compartment_id);
      } catch {
        // Ignore malformed legacy policy
      }
    }
    return excluded;
  }

  updateBot(id: string, raw: UpdateBotInput, authorityEpoch: number): Bot | undefined {
    const input = UpdateBotInputSchema.parse(raw);
    return this.h.runInTx(() => {
      const existingRow = this.h.db.prepare(`SELECT * FROM bots WHERE id = ?`).get(id) as BotRow | undefined;
      if (!existingRow) return { result: undefined, events: [] };
      const existing = mapBotRow(existingRow);
      if (isDaemonCompartmentShreddedInDb(this.h.db, existing.compartmentId)) {
        throw new CompartmentShreddedError(existing.compartmentId, "bot_update");
      }
      const now = this.h.nowMs();
      const nextHandle = input.handle ?? existing.handle;
      const nextCap = input.capPreset ?? existing.capPreset;
      const nextDisclosure = input.disclosurePolicy
        ? BotDisclosurePolicySchema.parse({ ...existing.disclosurePolicy, ...input.disclosurePolicy })
        : existing.disclosurePolicy;

      this.h.db
        .prepare(
          `UPDATE bots
           SET name = ?, handle = ?, handle_lower = ?, description = ?, discipline = ?,
               persona_prompt = ?, default_provider = ?, default_model = ?, default_harness = ?,
               tool_whitelist_json = ?, cap_preset_json = ?, disclosure_policy_json = ?,
               tags_json = ?, updated_at_ms = ?
           WHERE id = ?`,
        )
        .run(
          input.name ?? existing.name,
          nextHandle,
          nextHandle.toLowerCase(),
          input.description === undefined ? (existing.description ?? null) : input.description,
          input.discipline === undefined ? (existing.discipline ?? null) : input.discipline,
          input.personaPrompt ?? existing.personaPrompt,
          input.defaultProvider === undefined ? (existing.defaultProvider ?? null) : input.defaultProvider,
          input.defaultModel === undefined ? (existing.defaultModel ?? null) : input.defaultModel,
          input.defaultHarness ?? existing.defaultHarness,
          JSON.stringify(input.toolWhitelist ?? existing.toolWhitelist),
          JSON.stringify(nextCap),
          JSON.stringify(nextDisclosure),
          JSON.stringify(input.tags ?? existing.tags),
          now,
          id,
        );

      if (input.capPreset || input.disclosurePolicy) {
        const mounts = this.h.db
          .prepare(`SELECT space_id, cap_ceiling_json, disclosure_override_json FROM space_bots WHERE bot_id = ?`)
          .all(id) as unknown as Array<{
          space_id: string;
          cap_ceiling_json: string;
          disclosure_override_json: string | null;
        }>;
        for (const m of mounts) {
          const prevCeil = BotCapPresetSchema.parse(JSON.parse(m.cap_ceiling_json));
          const attenuatedCap = attenuateBotCapPreset(nextCap, prevCeil);
          const prevDisc = m.disclosure_override_json
            ? PartialBotDisclosurePolicySchema.parse(JSON.parse(m.disclosure_override_json))
            : null;
          const attenuatedDisc = prevDisc ? attenuateBotDisclosurePolicy(nextDisclosure, prevDisc) : null;
          this.h.db
            .prepare(
              `UPDATE space_bots
               SET cap_ceiling_json = ?, disclosure_override_json = ?, updated_at_ms = ?
               WHERE space_id = ? AND bot_id = ?`,
            )
            .run(JSON.stringify(attenuatedCap), attenuatedDisc ? JSON.stringify(attenuatedDisc) : null, now, m.space_id, id);
        }
      }

      const updated = mapBotRow(this.h.db.prepare(`SELECT * FROM bots WHERE id = ?`).get(id) as unknown as BotRow);
      const ev = this.h.insertEventInTx({
        type: "bot.updated",
        spaceId: null,
        entityId: updated.id,
        authorityEpoch,
        payload: { name: updated.name, handle: updated.handle, defaultHarness: updated.defaultHarness },
      });
      return { result: updated, events: [ev] };
    });
  }

  archiveBot(id: string, authorityEpoch: number, reason?: string): Bot | undefined {
    return this.h.runInTx(() => {
      const existing = this.h.db.prepare(`SELECT compartment_id FROM bots WHERE id = ?`).get(id) as
        | { compartment_id: string }
        | undefined;
      if (!existing) return { result: undefined, events: [] };
      if (isDaemonCompartmentShreddedInDb(this.h.db, existing.compartment_id)) {
        throw new CompartmentShreddedError(existing.compartment_id, "bot_archive");
      }
      const now = this.h.nowMs();
      this.h.db
        .prepare(`UPDATE bots SET lifecycle_state = 'archived', archived_at_ms = COALESCE(archived_at_ms, ?), updated_at_ms = ? WHERE id = ?`)
        .run(now, now, id);
      const updated = mapBotRow(this.h.db.prepare(`SELECT * FROM bots WHERE id = ?`).get(id) as unknown as BotRow);
      const ev = this.h.insertEventInTx({
        type: "bot.archived",
        spaceId: null,
        entityId: updated.id,
        authorityEpoch,
        payload: { compartmentId: updated.compartmentId, ...(reason ? { reason } : {}) },
      });
      return { result: updated, events: [ev] };
    });
  }

  wakeBot(id: string, authorityEpoch: number, reason?: string): Bot | undefined {
    return this.h.runInTx(() => {
      const existing = this.h.db.prepare(`SELECT compartment_id FROM bots WHERE id = ?`).get(id) as
        | { compartment_id: string }
        | undefined;
      if (!existing) return { result: undefined, events: [] };
      if (isDaemonCompartmentShreddedInDb(this.h.db, existing.compartment_id)) {
        throw new CompartmentShreddedError(existing.compartment_id, "bot_wake");
      }
      const now = this.h.nowMs();
      this.h.db
        .prepare(`UPDATE bots SET lifecycle_state = 'active', archived_at_ms = NULL, updated_at_ms = ? WHERE id = ?`)
        .run(now, id);
      const updated = mapBotRow(this.h.db.prepare(`SELECT * FROM bots WHERE id = ?`).get(id) as unknown as BotRow);
      const ev = this.h.insertEventInTx({
        type: "bot.woken",
        spaceId: null,
        entityId: updated.id,
        authorityEpoch,
        payload: { compartmentId: updated.compartmentId, ...(reason ? { reason } : {}) },
      });
      return { result: updated, events: [ev] };
    });
  }

  archiveSpace(spaceId: string, authorityEpoch: number, reason?: string): Space | undefined {
    return this.h.runInTx(() => {
      const existing = this.h.db.prepare(`SELECT compartment_id FROM spaces WHERE id = ?`).get(spaceId) as
        | { compartment_id: string }
        | undefined;
      if (!existing) return { result: undefined, events: [] };
      if (isDaemonCompartmentShreddedInDb(this.h.db, existing.compartment_id)) {
        throw new CompartmentShreddedError(existing.compartment_id, "space_archive");
      }
      const now = this.h.nowMs();
      this.h.db
        .prepare(`UPDATE spaces SET lifecycle_state = 'archived', archived_at_ms = COALESCE(archived_at_ms, ?), updated_at_ms = ? WHERE id = ?`)
        .run(now, now, spaceId);
      const updated = mapSpaceRow(this.h.db.prepare(`SELECT * FROM spaces WHERE id = ?`).get(spaceId) as unknown as SpaceRow);
      const ev = this.h.insertEventInTx({
        type: "space.archived",
        spaceId: updated.id,
        entityId: updated.id,
        authorityEpoch,
        payload: { compartmentId: updated.compartmentId, ...(reason ? { reason } : {}) },
      });
      return { result: updated, events: [ev] };
    });
  }

  wakeSpace(spaceId: string, authorityEpoch: number, reason?: string): Space | undefined {
    return this.h.runInTx(() => {
      const existing = this.h.db.prepare(`SELECT compartment_id FROM spaces WHERE id = ?`).get(spaceId) as
        | { compartment_id: string }
        | undefined;
      if (!existing) return { result: undefined, events: [] };
      if (isDaemonCompartmentShreddedInDb(this.h.db, existing.compartment_id)) {
        throw new CompartmentShreddedError(existing.compartment_id, "space_wake");
      }
      const now = this.h.nowMs();
      this.h.db
        .prepare(`UPDATE spaces SET lifecycle_state = 'active', archived_at_ms = NULL, updated_at_ms = ? WHERE id = ?`)
        .run(now, spaceId);
      const updated = mapSpaceRow(this.h.db.prepare(`SELECT * FROM spaces WHERE id = ?`).get(spaceId) as unknown as SpaceRow);
      const ev = this.h.insertEventInTx({
        type: "space.woken",
        spaceId: updated.id,
        entityId: updated.id,
        authorityEpoch,
        payload: { compartmentId: updated.compartmentId, ...(reason ? { reason } : {}) },
      });
      return { result: updated, events: [ev] };
    });
  }

  attachBotToSpace(spaceId: string, raw: AttachSpaceBotInput, authorityEpoch: number): SpaceBot {
    const input = AttachSpaceBotInputSchema.parse(raw);
    const bot = this.getBot(input.botId);
    if (!bot) throw new Error(`BotNotFound: '${input.botId}'`);
    if (isDaemonCompartmentShreddedInDb(this.h.db, bot.compartmentId)) {
      throw new CompartmentShreddedError(bot.compartmentId, "attach_bot");
    }
    if (bot.lifecycleState === "archived") throw new Error(`BotArchived: wake bot '${bot.id}' before attaching`);
    const spaceRow = this.h.db.prepare(`SELECT compartment_id FROM spaces WHERE id = ?`).get(spaceId) as
      | { compartment_id: string }
      | undefined;
    if (spaceRow && isDaemonCompartmentShreddedInDb(this.h.db, spaceRow.compartment_id)) {
      throw new CompartmentShreddedError(spaceRow.compartment_id, "attach_bot");
    }
    const attenuatedCap = attenuateBotCapPreset(bot.capPreset, input.capCeiling);
    const attenuatedDisclosure = input.disclosureOverride
      ? attenuateBotDisclosurePolicy(bot.disclosurePolicy, input.disclosureOverride)
      : null;
    const now = this.h.nowMs();
    return this.h.runInTx(() => {
      this.h.db
        .prepare(
          `INSERT INTO space_bots(
             space_id, bot_id, role_label, status, provider_override, model_override,
             harness_override, cap_ceiling_json, disclosure_override_json, auto_attached,
             mounted_at_ms, updated_at_ms
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(space_id, bot_id) DO UPDATE SET
             role_label = excluded.role_label, status = excluded.status,
             provider_override = excluded.provider_override, model_override = excluded.model_override,
             harness_override = excluded.harness_override, cap_ceiling_json = excluded.cap_ceiling_json,
             disclosure_override_json = excluded.disclosure_override_json, updated_at_ms = excluded.updated_at_ms`,
        )
        .run(
          spaceId,
          input.botId,
          input.roleLabel ?? null,
          input.status,
          input.providerOverride ?? null,
          input.modelOverride ?? null,
          input.harnessOverride ?? null,
          JSON.stringify(attenuatedCap),
          attenuatedDisclosure ? JSON.stringify(attenuatedDisclosure) : null,
          input.autoAttached ? 1 : 0,
          now,
          now,
        );
      const sb = mapSpaceBotRow(
        this.h.db.prepare(`SELECT * FROM space_bots WHERE space_id = ? AND bot_id = ?`).get(spaceId, input.botId) as unknown as SpaceBotRow,
      );
      const ev = this.h.insertEventInTx({
        type: "space_bot.attached",
        spaceId,
        entityId: bot.id,
        authorityEpoch,
        payload: { botId: bot.id, handle: bot.handle, autoAttached: sb.autoAttached, status: sb.status },
      });
      return { result: sb, events: [ev] };
    });
  }

  updateSpaceBot(
    spaceId: string,
    botId: string,
    raw: UpdateSpaceBotInput,
    authorityEpoch: number,
    opts?: { tightenOnly?: boolean },
  ): SpaceBot | undefined {
    const input = UpdateSpaceBotInputSchema.parse(raw);
    const bot = this.getBot(botId);
    if (!bot) return undefined;
    return this.h.runInTx(() => {
      const existingRow = this.h.db
        .prepare(`SELECT * FROM space_bots WHERE space_id = ? AND bot_id = ?`)
        .get(spaceId, botId) as SpaceBotRow | undefined;
      if (!existingRow) return { result: undefined, events: [] };
      if (isDaemonCompartmentShreddedInDb(this.h.db, bot.compartmentId)) {
        throw new CompartmentShreddedError(bot.compartmentId, "update_space_bot");
      }
      const existing = mapSpaceBotRow(existingRow);
      if (opts?.tightenOnly && input.disclosureOverride === null) {
        throw new Error("SovereignGateDenied: space-bound human cannot clear disclosureOverride");
      }
      const capBase = opts?.tightenOnly ? existing.capCeiling : bot.capPreset;
      const nextCap = input.capCeiling ? attenuateBotCapPreset(capBase, input.capCeiling) : existing.capCeiling;
      const discBase = opts?.tightenOnly
        ? attenuateBotDisclosurePolicy(bot.disclosurePolicy, existing.disclosureOverride)
        : bot.disclosurePolicy;
      const nextDisclosure =
        input.disclosureOverride === undefined
          ? (existing.disclosureOverride ?? null)
          : input.disclosureOverride === null
            ? null
            : attenuateBotDisclosurePolicy(discBase, input.disclosureOverride);
      const now = this.h.nowMs();
      this.h.db
        .prepare(
          `UPDATE space_bots
           SET role_label = ?, status = ?, provider_override = ?, model_override = ?,
               harness_override = ?, cap_ceiling_json = ?, disclosure_override_json = ?, updated_at_ms = ?
           WHERE space_id = ? AND bot_id = ?`,
        )
        .run(
          input.roleLabel === undefined ? (existing.roleLabel ?? null) : input.roleLabel,
          input.status ?? existing.status,
          input.providerOverride === undefined ? (existing.providerOverride ?? null) : input.providerOverride,
          input.modelOverride === undefined ? (existing.modelOverride ?? null) : input.modelOverride,
          input.harnessOverride === undefined ? (existing.harnessOverride ?? null) : input.harnessOverride,
          JSON.stringify(nextCap),
          nextDisclosure ? JSON.stringify(nextDisclosure) : null,
          now,
          spaceId,
          botId,
        );
      const updated = mapSpaceBotRow(
        this.h.db.prepare(`SELECT * FROM space_bots WHERE space_id = ? AND bot_id = ?`).get(spaceId, botId) as unknown as SpaceBotRow,
      );
      const ev = this.h.insertEventInTx({
        type: "space_bot.updated",
        spaceId,
        entityId: botId,
        authorityEpoch,
        payload: { botId, status: updated.status },
      });
      return { result: updated, events: [ev] };
    });
  }

  detachBotFromSpace(spaceId: string, botId: string, authorityEpoch: number): boolean {
    return this.h.runInTx(() => {
      const res = this.h.db.prepare(`DELETE FROM space_bots WHERE space_id = ? AND bot_id = ?`).run(spaceId, botId);
      if (Number(res.changes) === 0) return { result: false, events: [] };
      const ev = this.h.insertEventInTx({
        type: "space_bot.detached",
        spaceId,
        entityId: botId,
        authorityEpoch,
        payload: { botId },
      });
      return { result: true, events: [ev] };
    });
  }

  listSpaceBots(spaceId: string): SpaceBot[] {
    return (
      this.h.db.prepare(`SELECT * FROM space_bots WHERE space_id = ? ORDER BY mounted_at_ms ASC`).all(spaceId) as unknown as SpaceBotRow[]
    ).map(mapSpaceBotRow);
  }

  listAllSpaceBotMounts(): Array<{ spaceId: string; botId: string }> {
    const rows = this.h.db
      .prepare(`SELECT space_id, bot_id FROM space_bots ORDER BY mounted_at_ms ASC`)
      .all() as Array<{ space_id: string; bot_id: string }>;
    return rows.map((r) => ({ spaceId: r.space_id, botId: r.bot_id }));
  }

  listBotSpaces(botId: string): SpaceBot[] {
    return (
      this.h.db.prepare(`SELECT * FROM space_bots WHERE bot_id = ? ORDER BY mounted_at_ms ASC`).all(botId) as unknown as SpaceBotRow[]
    ).map(mapSpaceBotRow);
  }

  createWorkstreamBinding(spaceId: string, compartmentId: string, raw: CreateWorkstreamBindingInput, authorityEpoch: number): WorkstreamBinding {
    return createWorkstreamBindingInDb(this.h, spaceId, compartmentId, raw, authorityEpoch);
  }

  listWorkstreamBindings(spaceId: string, opts?: { includeArchived?: boolean }): WorkstreamBinding[] {
    return listWorkstreamBindingsInDb(this.h.db, spaceId, opts);
  }

  archiveWorkstreamBinding(spaceId: string, bindingId: string, authorityEpoch: number): WorkstreamBinding | undefined {
    return archiveWorkstreamBindingInDb(this.h, spaceId, bindingId, authorityEpoch);
  }

  recordBotChatTurn(input: Omit<BotChatTurnRecord, "createdAtMs"> & { createdAtMs?: number }): BotChatTurnRecord {
    return recordBotChatTurnInDb(this.h.db, { ...input, createdAtMs: input.createdAtMs ?? this.h.nowMs() });
  }

  listBotChatTurns(botId: string, conversationId: string, limit = 12): BotChatTurnRecord[] {
    return listBotChatTurnsInDb(this.h.db, botId, conversationId, limit);
  }
}
