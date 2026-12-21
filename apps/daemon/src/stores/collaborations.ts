import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  BotCapPresetSchema,
  BotDisclosurePolicySchema,
  CollaborationDisagreementSchema,
  CollaborationEvidenceItemSchema,
  CollaborationParticipantSchema,
  CollaborationRoundSchema,
  CollaborationRunSchema,
  mapCollaborationDisplayStatus,
  SpeakerAttributionSchema,
  type BotCapPreset,
  type BotDisclosurePolicy,
  type CollaborationDisagreement,
  type CollaborationEvidenceItem,
  type CollaborationParticipant,
  type CollaborationPosition,
  type CollaborationRejectionReason,
  type CollaborationRound,
  type CollaborationRun,
  type CollaborationRunStatus,
  type DaemonEvent,
  type SpeakerAttribution,
} from "../../../../packages/contracts/src/index.ts";
import type { StoreTxHelpers } from "./shred-purge.ts";

export interface RunRow {
  id: string;
  space_id: string;
  compartment_id: string;
  goal: string;
  recipe_tag: string | null;
  status: CollaborationRunStatus;
  initiator_actor: string;
  authority_epoch_start: number;
  authority_epoch_latest: number;
  run_basis_json: string;
  require_heterogeneous: number;
  allow_homogeneous_override: number;
  max_rounds: number;
  max_cost_usd: number;
  spent_usd: number;
  current_round: number;
  consecutive_rejections: number;
  consensus_summary: string | null;
  disagreements_json: string;
  created_at_ms: number;
  updated_at_ms: number;
  completed_at_ms: number | null;
}

export interface ParticipantRow {
  run_id: string;
  bot_id: string;
  bot_compartment_id: string;
  role_label: string;
  harness: string;
  provider: string;
  model_id: string;
  adapter_session_id: string | null;
  cap_ceiling_json: string;
  disclosure_grant_json: string;
  joined_at_ms: number;
}

export interface RoundRow {
  id: string;
  run_id: string;
  round_index: number;
  idempotency_key: string;
  bot_id: string;
  bot_compartment_id: string;
  speaker_json: string;
  harness: string;
  provider: string;
  model_id: string;
  position: CollaborationPosition;
  summary: string;
  claims_json: string;
  evidence_bundle_json: string;
  evidence_digest_sha256: string | null;
  evidence_accepted: number;
  rejection_reason: CollaborationRejectionReason | null;
  cost_usd: number;
  authority_epoch: number;
  created_at_ms: number;
}

export function mapRunRow(row: RunRow): CollaborationRun {
  const disagreements = (JSON.parse(row.disagreements_json || "[]") as unknown[]).map((d) =>
    CollaborationDisagreementSchema.parse(d),
  );
  return CollaborationRunSchema.parse({
    id: row.id,
    spaceId: row.space_id,
    compartmentId: row.compartment_id,
    goal: row.goal,
    recipeTag: row.recipe_tag,
    status: row.status,
    displayStatus: mapCollaborationDisplayStatus(row.status),
    initiatorActor: row.initiator_actor,
    authorityEpochStart: Number(row.authority_epoch_start),
    authorityEpochLatest: Number(row.authority_epoch_latest),
    requireHeterogeneous: row.require_heterogeneous === 1,
    allowHomogeneousOverride: row.allow_homogeneous_override === 1,
    maxRounds: Number(row.max_rounds),
    maxCostUsd: Number(row.max_cost_usd),
    spentUsd: Number(row.spent_usd),
    currentRound: Number(row.current_round),
    consecutiveRejections: Number(row.consecutive_rejections),
    consensusSummary: row.consensus_summary,
    disagreements,
    createdAtMs: Number(row.created_at_ms),
    updatedAtMs: Number(row.updated_at_ms),
    completedAtMs: row.completed_at_ms !== null ? Number(row.completed_at_ms) : null,
  });
}

export function mapParticipantRow(row: ParticipantRow): CollaborationParticipant {
  return CollaborationParticipantSchema.parse({
    runId: row.run_id,
    botId: row.bot_id,
    botCompartmentId: row.bot_compartment_id,
    roleLabel: row.role_label,
    harness: row.harness,
    provider: row.provider,
    modelId: row.model_id,
    adapterSessionId: row.adapter_session_id,
    capCeiling: BotCapPresetSchema.parse(JSON.parse(row.cap_ceiling_json)),
    disclosureGrant: BotDisclosurePolicySchema.parse(JSON.parse(row.disclosure_grant_json)),
    joinedAtMs: Number(row.joined_at_ms),
  });
}

export function mapRoundRow(row: RoundRow): CollaborationRound {
  const claims = JSON.parse(row.claims_json || "[]") as string[];
  const evidenceBundle = (JSON.parse(row.evidence_bundle_json || "[]") as unknown[]).map((e) =>
    CollaborationEvidenceItemSchema.parse(e),
  );
  return CollaborationRoundSchema.parse({
    id: row.id,
    runId: row.run_id,
    roundIndex: Number(row.round_index),
    idempotencyKey: row.idempotency_key,
    botId: row.bot_id,
    botCompartmentId: row.bot_compartment_id,
    speaker: SpeakerAttributionSchema.parse(JSON.parse(row.speaker_json)),
    harness: row.harness,
    provider: row.provider,
    modelId: row.model_id,
    position: row.position,
    summary: row.summary,
    claims,
    evidenceBundle,
    evidenceDigestSha256: row.evidence_digest_sha256,
    evidenceAccepted: row.evidence_accepted === 1,
    rejectionReason: row.rejection_reason,
    costUsd: Number(row.cost_usd),
    authorityEpoch: Number(row.authority_epoch),
    createdAtMs: Number(row.created_at_ms),
  });
}

export function initCollaborationSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS collaboration_runs (
      id TEXT PRIMARY KEY,
      space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
      compartment_id TEXT NOT NULL,
      goal TEXT NOT NULL,
      recipe_tag TEXT,
      status TEXT NOT NULL CHECK(status IN (
        'planned', 'running', 'paused_recoverable', 'converged', 'stalled_no_new_evidence',
        'budget_exhausted', 'revoked_by_epoch', 'cancelled', 'failed'
      )),
      initiator_actor TEXT NOT NULL,
      authority_epoch_start INTEGER NOT NULL,
      authority_epoch_latest INTEGER NOT NULL,
      run_basis_json TEXT NOT NULL,
      require_heterogeneous INTEGER NOT NULL DEFAULT 1,
      allow_homogeneous_override INTEGER NOT NULL DEFAULT 0,
      max_rounds INTEGER NOT NULL CHECK(max_rounds >= 1 AND max_rounds <= 12),
      max_cost_usd REAL NOT NULL CHECK(max_cost_usd > 0),
      spent_usd REAL NOT NULL DEFAULT 0,
      attempt_seq INTEGER NOT NULL DEFAULT 0,
      current_round INTEGER NOT NULL DEFAULT 0,
      consecutive_rejections INTEGER NOT NULL DEFAULT 0,
      consensus_summary TEXT,
      disagreements_json TEXT NOT NULL DEFAULT '[]',
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL,
      completed_at_ms INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_collab_runs_space ON collaboration_runs(space_id, updated_at_ms DESC);
    CREATE INDEX IF NOT EXISTS idx_collab_runs_cmp ON collaboration_runs(compartment_id);
    CREATE INDEX IF NOT EXISTS idx_collab_runs_status ON collaboration_runs(status);

    CREATE TABLE IF NOT EXISTS collaboration_participants (
      run_id TEXT NOT NULL REFERENCES collaboration_runs(id) ON DELETE CASCADE,
      bot_id TEXT NOT NULL,
      bot_compartment_id TEXT NOT NULL,
      role_label TEXT NOT NULL,
      harness TEXT NOT NULL,
      provider TEXT NOT NULL,
      model_id TEXT NOT NULL,
      adapter_session_id TEXT,
      cap_ceiling_json TEXT NOT NULL,
      disclosure_grant_json TEXT NOT NULL,
      joined_at_ms INTEGER NOT NULL,
      PRIMARY KEY (run_id, bot_id)
    );
    CREATE INDEX IF NOT EXISTS idx_collab_part_bot ON collaboration_participants(bot_id);
    CREATE INDEX IF NOT EXISTS idx_collab_part_bot_cmp ON collaboration_participants(bot_compartment_id);

    CREATE TABLE IF NOT EXISTS collaboration_rounds (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL REFERENCES collaboration_runs(id) ON DELETE CASCADE,
      round_index INTEGER NOT NULL,
      idempotency_key TEXT NOT NULL UNIQUE,
      bot_id TEXT NOT NULL,
      bot_compartment_id TEXT NOT NULL,
      speaker_json TEXT NOT NULL,
      harness TEXT NOT NULL,
      provider TEXT NOT NULL,
      model_id TEXT NOT NULL,
      position TEXT NOT NULL CHECK(position IN ('propose', 'verify', 'challenge', 'refine', 'synthesize')),
      summary TEXT NOT NULL,
      claims_json TEXT NOT NULL DEFAULT '[]',
      evidence_bundle_json TEXT NOT NULL DEFAULT '[]',
      evidence_digest_sha256 TEXT,
      evidence_accepted INTEGER NOT NULL DEFAULT 0,
      rejection_reason TEXT,
      cost_usd REAL NOT NULL DEFAULT 0,
      authority_epoch INTEGER NOT NULL,
      created_at_ms INTEGER NOT NULL,
      UNIQUE(run_id, round_index)
    );
    CREATE INDEX IF NOT EXISTS idx_collab_rounds_run ON collaboration_rounds(run_id, round_index ASC);
    CREATE INDEX IF NOT EXISTS idx_collab_rounds_bot_cmp ON collaboration_rounds(bot_compartment_id);

    CREATE TABLE IF NOT EXISTS collaboration_evidence_digests (
      run_id TEXT NOT NULL REFERENCES collaboration_runs(id) ON DELETE CASCADE,
      evidence_sha256 TEXT NOT NULL,
      bot_id TEXT NOT NULL,
      bot_compartment_id TEXT NOT NULL,
      evidence_kind TEXT NOT NULL CHECK(evidence_kind IN (
        'file_diff', 'note_diff', 'file_excerpt', 'browser_capture', 'tool_output', 'falsifiable_counterexample'
      )),
      source_ref TEXT NOT NULL,
      round_index INTEGER NOT NULL,
      recorded_at_ms INTEGER NOT NULL,
      PRIMARY KEY (run_id, evidence_sha256)
    );
    CREATE INDEX IF NOT EXISTS idx_collab_ev_bot_cmp ON collaboration_evidence_digests(bot_compartment_id);

    CREATE TABLE IF NOT EXISTS collaboration_spend_attempts (
      attempt_id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL REFERENCES collaboration_runs(id) ON DELETE CASCADE,
      cost_usd REAL NOT NULL,
      usage_origin TEXT NOT NULL CHECK(usage_origin IN ('reported', 'estimated', 'unavailable')),
      recorded_at_ms INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_collab_spend_run ON collaboration_spend_attempts(run_id);
  `);
  const cols = db.prepare(`PRAGMA table_info(collaboration_runs)`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === "attempt_seq")) {
    db.exec(`ALTER TABLE collaboration_runs ADD COLUMN attempt_seq INTEGER NOT NULL DEFAULT 0`);
  }
}

function hasCollabTable(db: DatabaseSync): boolean {
  return Boolean(db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'collaboration_runs'`).get());
}

/** Explicit Space Forget purge inside `purgeDaemonCompartmentData` transaction. */
export function purgeSpaceCollaborationsInTx(
  db: DatabaseSync,
  compartmentId: string,
  spaceId: string,
): { deletedRunIds: string[]; deletedRoundIds: string[] } {
  if (!hasCollabTable(db)) return { deletedRunIds: [], deletedRoundIds: [] };
  const runs = db
    .prepare(`SELECT id FROM collaboration_runs WHERE compartment_id = ? OR space_id = ?`)
    .all(compartmentId, spaceId) as Array<{ id: string }>;
  const deletedRunIds = runs.map((r) => r.id);
  const deletedRoundIds: string[] = [];
  for (const rid of deletedRunIds) {
    const rds = db.prepare(`SELECT id FROM collaboration_rounds WHERE run_id = ?`).all(rid) as Array<{ id: string }>;
    for (const rd of rds) deletedRoundIds.push(rd.id);
  }
  db.prepare(`DELETE FROM collaboration_runs WHERE compartment_id = ? OR space_id = ?`).run(compartmentId, spaceId);
  return { deletedRunIds, deletedRoundIds };
}

/**
 * Explicit Bot tombstone Forget purge (`Plan-NB-3`, Carbon R2 Advisory):
 * Collects touchedRunIds & deletedRoundIds BEFORE deleting rows, purges evidence digests / rounds / participants,
 * scrubs consensus_summary & disagreements_json, prunes forgotten botId from run_basis_json, sets
 * compartmentGeneration = 0, and transitions non-terminal runs out of resumable state.
 */
export function purgeBotCollaborationsInTx(
  db: DatabaseSync,
  botCompartmentId: string,
  botId: string,
): { touchedRunIds: string[]; deletedRoundIds: string[] } {
  if (!hasCollabTable(db)) return { touchedRunIds: [], deletedRoundIds: [] };
  const partRuns = db
    .prepare(`SELECT DISTINCT run_id FROM collaboration_participants WHERE bot_compartment_id = ? OR bot_id = ?`)
    .all(botCompartmentId, botId) as Array<{ run_id: string }>;
  const roundRows = db
    .prepare(`SELECT id, run_id FROM collaboration_rounds WHERE bot_compartment_id = ? OR bot_id = ?`)
    .all(botCompartmentId, botId) as Array<{ id: string; run_id: string }>;

  const touchedSet = new Set<string>();
  for (const p of partRuns) touchedSet.add(p.run_id);
  const deletedRoundIdSet = new Set<string>();
  for (const rd of roundRows) {
    touchedSet.add(rd.run_id);
    deletedRoundIdSet.add(rd.id);
  }
  const touchedRunIds = [...touchedSet];

  for (const runId of touchedRunIds) {
    const allRunRounds = db
      .prepare(`SELECT id FROM collaboration_rounds WHERE run_id = ?`)
      .all(runId) as Array<{ id: string }>;
    for (const rd of allRunRounds) deletedRoundIdSet.add(rd.id);
    db.prepare(`DELETE FROM collaboration_evidence_digests WHERE run_id = ?`).run(runId);
    db.prepare(`DELETE FROM collaboration_rounds WHERE run_id = ?`).run(runId);
  }
  const deletedRoundIds = [...deletedRoundIdSet];

  db.prepare(`DELETE FROM collaboration_evidence_digests WHERE bot_compartment_id = ? OR bot_id = ?`).run(botCompartmentId, botId);
  db.prepare(`DELETE FROM collaboration_rounds WHERE bot_compartment_id = ? OR bot_id = ?`).run(botCompartmentId, botId);
  db.prepare(`DELETE FROM collaboration_participants WHERE bot_compartment_id = ? OR bot_id = ?`).run(botCompartmentId, botId);

  const now = Date.now();
  for (const runId of touchedRunIds) {
    const remaining = db.prepare(`SELECT COUNT(*) AS cnt FROM collaboration_participants WHERE run_id = ?`).get(runId) as { cnt: number };
    if (Number(remaining.cnt) === 0) {
      db.prepare(`DELETE FROM collaboration_runs WHERE id = ?`).run(runId);
      continue;
    }
    const runRow = db
      .prepare(`SELECT status, run_basis_json FROM collaboration_runs WHERE id = ?`)
      .get(runId) as { status: CollaborationRunStatus; run_basis_json: string } | undefined;
    if (!runRow) continue;

    let nextBasisJson = JSON.stringify({ compartmentGeneration: 0 });
    try {
      const parsed = JSON.parse(runRow.run_basis_json) as Record<string, unknown>;
      parsed.compartmentGeneration = 0;
      if (parsed.botId === botId) delete parsed.botId;
      if (parsed.botCompartmentId === botCompartmentId) delete parsed.botCompartmentId;
      if (Array.isArray(parsed.participantBots)) {
        parsed.participantBots = parsed.participantBots.filter((pb: unknown) => {
          const item = pb as { botId?: string; botCompartmentId?: string } | null;
          return item && item.botId !== botId && item.botCompartmentId !== botCompartmentId;
        });
      }
      if (Array.isArray(parsed.disclosedCompartmentIds)) {
        parsed.disclosedCompartmentIds = parsed.disclosedCompartmentIds.filter((c) => c !== botCompartmentId);
      }
      nextBasisJson = JSON.stringify(parsed);
    } catch {
      // Fallback already sets compartmentGeneration = 0
    }

    const nonTerminal = runRow.status === "planned" || runRow.status === "running" || runRow.status === "paused_recoverable";
    const nextStatus = nonTerminal ? "revoked_by_epoch" : runRow.status;
    db.prepare(
      `UPDATE collaboration_runs
       SET status = ?, goal = '[shredded]', consensus_summary = NULL, disagreements_json = '[]',
           run_basis_json = ?, updated_at_ms = ?, completed_at_ms = COALESCE(completed_at_ms, ?)
       WHERE id = ?`,
    ).run(nextStatus, nextBasisJson, now, nonTerminal ? now : null, runId);
  }
  return { touchedRunIds, deletedRoundIds };
}

export interface CollaborationRunBundle {
  run: CollaborationRun;
  runBasisJson: string;
  participants: CollaborationParticipant[];
  rounds: CollaborationRound[];
  seenDigests: Set<string>;
}

const TERMINAL_STATUSES = new Set<CollaborationRunStatus>([
  "converged",
  "stalled_no_new_evidence",
  "budget_exhausted",
  "revoked_by_epoch",
  "cancelled",
  "failed",
]);

export class CollaborationStore {
  private readonly h: StoreTxHelpers;

  constructor(helpers: StoreTxHelpers) {
    this.h = helpers;
    initCollaborationSchema(this.h.db);
  }

  createRun(params: {
    id?: string;
    spaceId: string;
    compartmentId: string;
    goal: string;
    recipeTag?: string | null;
    initiatorActor: string;
    authorityEpoch: number;
    runBasisJson: string;
    requireHeterogeneous: boolean;
    allowHomogeneousOverride: boolean;
    maxRounds: number;
    maxCostUsd: number;
    participants: Array<{
      botId: string;
      botCompartmentId: string;
      roleLabel: string;
      harness: string;
      provider: string;
      modelId: string;
      capCeiling: BotCapPreset;
      disclosureGrant: BotDisclosurePolicy;
    }>;
  }): CollaborationRunBundle {
    const id = params.id ?? `col_${crypto.randomUUID().slice(0, 12)}`;
    const now = this.h.nowMs();
    return this.h.runInTx(() => {
      this.h.db
        .prepare(
          `INSERT INTO collaboration_runs(
             id, space_id, compartment_id, goal, recipe_tag, status, initiator_actor,
             authority_epoch_start, authority_epoch_latest, run_basis_json,
             require_heterogeneous, allow_homogeneous_override, max_rounds, max_cost_usd,
             spent_usd, current_round, consecutive_rejections, consensus_summary,
             disagreements_json, created_at_ms, updated_at_ms, completed_at_ms
           ) VALUES (?, ?, ?, ?, ?, 'planned', ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, NULL, '[]', ?, ?, NULL)`,
        )
        .run(
          id, params.spaceId, params.compartmentId, params.goal, params.recipeTag ?? null,
          params.initiatorActor, params.authorityEpoch, params.authorityEpoch, params.runBasisJson,
          params.requireHeterogeneous ? 1 : 0, params.allowHomogeneousOverride ? 1 : 0,
          params.maxRounds, params.maxCostUsd, now, now,
        );
      const insertPart = this.h.db.prepare(
        `INSERT INTO collaboration_participants(
           run_id, bot_id, bot_compartment_id, role_label, harness, provider, model_id,
           adapter_session_id, cap_ceiling_json, disclosure_grant_json, joined_at_ms
         ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
      );
      for (const p of params.participants) {
        insertPart.run(
          id, p.botId, p.botCompartmentId, p.roleLabel, p.harness, p.provider, p.modelId,
          JSON.stringify(p.capCeiling), JSON.stringify(p.disclosureGrant), now,
        );
      }
      const ev = this.h.insertEventInTx({
        type: "collaboration.created",
        spaceId: params.spaceId,
        entityId: id,
        authorityEpoch: params.authorityEpoch,
        payload: {
          runId: id,
          recipeTag: params.recipeTag ?? null,
          participantCount: params.participants.length,
          allowHomogeneousOverride: params.allowHomogeneousOverride,
        },
      });
      return { result: this.getRun(id)!, events: [ev] };
    });
  }

  getRun(runId: string): CollaborationRunBundle | null {
    const row = this.h.db.prepare(`SELECT * FROM collaboration_runs WHERE id = ?`).get(runId) as RunRow | undefined;
    if (!row) return null;
    const partRows = this.h.db
      .prepare(`SELECT * FROM collaboration_participants WHERE run_id = ? ORDER BY rowid ASC`)
      .all(runId) as unknown as ParticipantRow[];
    const roundRows = this.h.db
      .prepare(`SELECT * FROM collaboration_rounds WHERE run_id = ? ORDER BY round_index ASC`)
      .all(runId) as unknown as RoundRow[];
    const digestRows = this.h.db
      .prepare(`SELECT evidence_sha256 FROM collaboration_evidence_digests WHERE run_id = ?`)
      .all(runId) as Array<{ evidence_sha256: string }>;
    return {
      run: mapRunRow(row),
      runBasisJson: row.run_basis_json,
      participants: partRows.map(mapParticipantRow),
      rounds: roundRows.map(mapRoundRow),
      seenDigests: new Set(digestRows.map((d) => d.evidence_sha256)),
    };
  }

  listRunsBySpace(
    spaceId: string,
    opts?: { excludedBotIds?: ReadonlySet<string>; excludedCompartmentIds?: ReadonlySet<string> },
  ): CollaborationRunBundle[] {
    const rows = this.h.db
      .prepare(`SELECT id FROM collaboration_runs WHERE space_id = ? ORDER BY updated_at_ms DESC, id ASC`)
      .all(spaceId) as Array<{ id: string }>;
    const out: CollaborationRunBundle[] = [];
    for (const r of rows) {
      const b = this.getRun(r.id);
      if (!b) continue;
      if (opts?.excludedCompartmentIds?.has(b.run.compartmentId)) continue;
      const hasExcludedBot = b.participants.some(
        (p) => opts?.excludedBotIds?.has(p.botId) || opts?.excludedCompartmentIds?.has(p.botCompartmentId),
      );
      if (hasExcludedBot) continue;
      out.push(b);
    }
    return out;
  }

  transitionStatus(params: {
    runId: string;
    expectedStatuses: readonly CollaborationRunStatus[];
    nextStatus: CollaborationRunStatus;
    authorityEpoch: number;
    eventType?: DaemonEvent["type"];
    eventPayload?: Record<string, unknown>;
    consensusSummary?: string | null;
    disagreements?: readonly CollaborationDisagreement[];
  }): CollaborationRun | null {
    const now = this.h.nowMs();
    const terminal = TERMINAL_STATUSES.has(params.nextStatus);
    return this.h.runInTx(() => {
      const row = this.h.db.prepare(`SELECT * FROM collaboration_runs WHERE id = ?`).get(params.runId) as RunRow | undefined;
      if (!row || !params.expectedStatuses.includes(row.status)) return { result: null, events: [] };
      const ph = params.expectedStatuses.map(() => "?").join(", ");
      const upd = this.h.db
        .prepare(
          `UPDATE collaboration_runs
           SET status = ?, authority_epoch_latest = ?,
               consensus_summary = COALESCE(?, consensus_summary),
               disagreements_json = COALESCE(?, disagreements_json),
               updated_at_ms = ?, completed_at_ms = CASE WHEN ? = 1 THEN COALESCE(completed_at_ms, ?) ELSE NULL END
           WHERE id = ? AND status IN (${ph})`,
        )
        .run(
          params.nextStatus,
          params.authorityEpoch,
          params.consensusSummary === undefined ? null : params.consensusSummary,
          params.disagreements ? JSON.stringify(params.disagreements) : null,
          now,
          terminal ? 1 : 0,
          now,
          params.runId,
          ...params.expectedStatuses,
        );
      if (Number(upd.changes) === 0) return { result: null, events: [] };
      const updated = mapRunRow(
        this.h.db.prepare(`SELECT * FROM collaboration_runs WHERE id = ?`).get(params.runId) as unknown as RunRow,
      );
      const events: DaemonEvent[] = [];
      if (params.eventType) {
        events.push(
          this.h.insertEventInTx({
            type: params.eventType,
            spaceId: updated.spaceId,
            entityId: updated.id,
            authorityEpoch: params.authorityEpoch,
            payload: { runId: updated.id, status: updated.status, ...(params.eventPayload ?? {}) },
          }),
        );
      }
      return { result: updated, events };
    });
  }

  /** Allocates a durable monotonic attempt sequence per run before executor dispatch (`C1-H6`). */
  allocateAttemptSeq(runId: string): number {
    return this.h.runInTx(() => {
      const upd = this.h.db
        .prepare(`UPDATE collaboration_runs SET attempt_seq = attempt_seq + 1 WHERE id = ?`)
        .run(runId);
      if (Number(upd.changes) === 0) {
        throw new Error(`CollaborationRunNotFound: ${runId}`);
      }
      const row = this.h.db
        .prepare(`SELECT attempt_seq FROM collaboration_runs WHERE id = ?`)
        .get(runId) as { attempt_seq: number };
      return { result: Number(row.attempt_seq), events: [] };
    });
  }

  /**
   * Sole idempotent writer of `collaboration_runs.spent_usd` (`C1-H6`).
   * Records `attemptId` via `INSERT OR IGNORE` and increments `spent_usd` strictly once when `changes === 1`.
   */
  settleCollaborationAttemptSpend(params: {
    attemptId: string;
    runId: string;
    costUsd: number;
    usageOrigin: "reported" | "estimated" | "unavailable";
  }): { settled: boolean; updatedSpentUsd: number; runStatus: CollaborationRunStatus | null } {
    const now = this.h.nowMs();
    const cleanCost = Number(Math.max(0, Number.isFinite(params.costUsd) ? params.costUsd : 0).toFixed(6));
    return this.h.runInTx<{ settled: boolean; updatedSpentUsd: number; runStatus: CollaborationRunStatus | null }>(() => {
      const row = this.h.db
        .prepare(`SELECT spent_usd, status FROM collaboration_runs WHERE id = ?`)
        .get(params.runId) as { spent_usd: number; status: CollaborationRunStatus } | undefined;
      if (!row) return { result: { settled: false, updatedSpentUsd: 0, runStatus: null }, events: [] };
      const ins = this.h.db
        .prepare(
          `INSERT OR IGNORE INTO collaboration_spend_attempts(
             attempt_id, run_id, cost_usd, usage_origin, recorded_at_ms
           ) VALUES (?, ?, ?, ?, ?)`,
        )
        .run(params.attemptId, params.runId, cleanCost, params.usageOrigin, now);
      if (Number(ins.changes) === 1) {
        const nextSpent = Number((Number(row.spent_usd) + cleanCost).toFixed(6));
        this.h.db
          .prepare(`UPDATE collaboration_runs SET spent_usd = ?, updated_at_ms = ? WHERE id = ?`)
          .run(nextSpent, now, params.runId);
        return { result: { settled: true, updatedSpentUsd: nextSpent, runStatus: row.status }, events: [] };
      }
      return { result: { settled: false, updatedSpentUsd: Number(row.spent_usd), runStatus: row.status }, events: [] };
    });
  }

  commitRoundCas(params: {
    runId: string;
    expectedCurrentRound: number;
    roundIndex: number;
    idempotencyKey: string;
    botId: string;
    botCompartmentId: string;
    speaker: SpeakerAttribution;
    harness: string;
    provider: string;
    modelId: string;
    adapterSessionId?: string;
    position: CollaborationPosition;
    summary: string;
    claims: readonly string[];
    evidenceBundle: readonly CollaborationEvidenceItem[];
    newDigests: ReadonlyArray<{ digest: string; item: CollaborationEvidenceItem }>;
    evidenceDigestSha256: string | null;
    evidenceAccepted: boolean;
    rejectionReason: CollaborationRejectionReason | null;
    costUsd: number;
    authorityEpoch: number;
    nextConsecutiveRejections: number;
    nextStatus: CollaborationRunStatus;
    consensusSummary?: string | null;
    disagreements?: readonly CollaborationDisagreement[];
    preCommitValidate?: () => { ok: true } | { ok: false; reason: string; compartmentShredded?: boolean };
  }): { ok: true; run: CollaborationRun; round: CollaborationRound } | { ok: false; code: string; reason: string; compartmentShredded?: boolean } {
    type CommitRes =
      | { ok: true; run: CollaborationRun; round: CollaborationRound }
      | { ok: false; code: string; reason: string; compartmentShredded?: boolean };
    const now = this.h.nowMs();
    const roundId = `crd_${crypto.randomUUID().slice(0, 12)}`;
    const terminal = TERMINAL_STATUSES.has(params.nextStatus);

    return this.h.runInTx<CommitRes>(() => {
      if (params.preCommitValidate) {
        const check = params.preCommitValidate();
        if (!check.ok) {
          return {
            result: { ok: false as const, code: "StaleRunBasis", reason: check.reason, compartmentShredded: check.compartmentShredded },
            events: [],
          };
        }
      }
      const existing = this.h.db.prepare(`SELECT * FROM collaboration_runs WHERE id = ?`).get(params.runId) as RunRow | undefined;
      if (!existing) {
        return { result: { ok: false as const, code: "RunNotFound", reason: "Collaboration run not found" }, events: [] };
      }
      if (existing.status !== "running" || Number(existing.current_round) !== params.expectedCurrentRound) {
        return { result: { ok: false as const, code: "CasConflict", reason: "Run state or round index changed concurrently" }, events: [] };
      }
      if (this.h.db.prepare(`SELECT id FROM collaboration_rounds WHERE idempotency_key = ?`).get(params.idempotencyKey)) {
        return { result: { ok: false as const, code: "DuplicateIdempotencyKey", reason: "Round idempotency key already committed" }, events: [] };
      }

      this.h.db
        .prepare(
          `INSERT INTO collaboration_rounds(
             id, run_id, round_index, idempotency_key, bot_id, bot_compartment_id, speaker_json,
             harness, provider, model_id, position, summary, claims_json, evidence_bundle_json,
             evidence_digest_sha256, evidence_accepted, rejection_reason, cost_usd, authority_epoch, created_at_ms
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          roundId, params.runId, params.roundIndex, params.idempotencyKey, params.botId, params.botCompartmentId,
          JSON.stringify(params.speaker), params.harness, params.provider, params.modelId, params.position,
          params.summary, JSON.stringify(params.claims), JSON.stringify(params.evidenceBundle),
          params.evidenceDigestSha256, params.evidenceAccepted ? 1 : 0, params.rejectionReason,
          params.costUsd, params.authorityEpoch, now,
        );

      const insEv = this.h.db.prepare(
        `INSERT OR IGNORE INTO collaboration_evidence_digests(
           run_id, evidence_sha256, bot_id, bot_compartment_id, evidence_kind, source_ref, round_index, recorded_at_ms
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const nd of params.newDigests) {
        insEv.run(params.runId, nd.digest, params.botId, params.botCompartmentId, nd.item.kind, nd.item.sourceRef, params.roundIndex, now);
      }
      if (params.adapterSessionId) {
        this.h.db
          .prepare(`UPDATE collaboration_participants SET adapter_session_id = ? WHERE run_id = ? AND bot_id = ?`)
          .run(params.adapterSessionId, params.runId, params.botId);
      }

      // `spent_usd` is updated exclusively by `settleCollaborationAttemptSpend` (`C1-H6`) — never incremented twice here.
      const upd = this.h.db
        .prepare(
          `UPDATE collaboration_runs
           SET current_round = ?, consecutive_rejections = ?, status = ?,
               authority_epoch_latest = ?,
               consensus_summary = COALESCE(?, consensus_summary),
               disagreements_json = COALESCE(?, disagreements_json),
               updated_at_ms = ?, completed_at_ms = CASE WHEN ? = 1 THEN COALESCE(completed_at_ms, ?) ELSE completed_at_ms END
           WHERE id = ? AND current_round = ? AND status = 'running'`,
        )
        .run(
          params.roundIndex, params.nextConsecutiveRejections, params.nextStatus, params.authorityEpoch,
          params.consensusSummary === undefined ? null : params.consensusSummary,
          params.disagreements ? JSON.stringify(params.disagreements) : null,
          now, terminal ? 1 : 0, now, params.runId, params.expectedCurrentRound,
        );
      if (Number(upd.changes) === 0) throw new Error("CollaborationCasConflict");

      const updatedRun = mapRunRow(
        this.h.db.prepare(`SELECT * FROM collaboration_runs WHERE id = ?`).get(params.runId) as unknown as RunRow,
      );
      const committedRound = mapRoundRow(
        this.h.db.prepare(`SELECT * FROM collaboration_rounds WHERE id = ?`).get(roundId) as unknown as RoundRow,
      );

      const events: DaemonEvent[] = [
        this.h.insertEventInTx({
          type: params.evidenceAccepted ? "collaboration.round_completed" : "collaboration.evidence_rejected",
          spaceId: updatedRun.spaceId,
          entityId: updatedRun.id,
          authorityEpoch: params.authorityEpoch,
          payload: {
            runId: updatedRun.id, roundId, roundIndex: params.roundIndex, botId: params.botId,
            evidenceAccepted: params.evidenceAccepted, rejectionReason: params.rejectionReason,
            evidenceDigestSha256: params.evidenceDigestSha256, costUsd: params.costUsd,
          },
        }),
      ];
      if (params.nextStatus === "stalled_no_new_evidence") {
        events.push(
          this.h.insertEventInTx({
            type: "collaboration.stalled",
            spaceId: updatedRun.spaceId,
            entityId: updatedRun.id,
            authorityEpoch: params.authorityEpoch,
            payload: { runId: updatedRun.id, roundIndex: params.roundIndex, reason: params.rejectionReason },
          }),
        );
      } else if (params.nextStatus === "converged") {
        events.push(
          this.h.insertEventInTx({
            type: "collaboration.completed",
            spaceId: updatedRun.spaceId,
            entityId: updatedRun.id,
            authorityEpoch: params.authorityEpoch,
            payload: { runId: updatedRun.id, rounds: params.roundIndex, spentUsd: updatedRun.spentUsd },
          }),
        );
      }
      return { result: { ok: true as const, run: updatedRun, round: committedRound }, events };
    });
  }

  /** Transitions any unclean `running` runs on daemon startup to `paused_recoverable` (never auto-replays!). */
  reconcileRunningOnStartup(authorityEpoch: number): string[] {
    const now = this.h.nowMs();
    return this.h.runInTx(() => {
      const rows = this.h.db
        .prepare(`SELECT id, space_id, current_round FROM collaboration_runs WHERE status = 'running'`)
        .all() as Array<{ id: string; space_id: string; current_round: number }>;
      const events: DaemonEvent[] = [];
      for (const r of rows) {
        this.h.db
          .prepare(`UPDATE collaboration_runs SET status = 'paused_recoverable', updated_at_ms = ? WHERE id = ? AND status = 'running'`)
          .run(now, r.id);
        events.push(
          this.h.insertEventInTx({
            type: "collaboration.paused_recoverable",
            spaceId: r.space_id,
            entityId: r.id,
            authorityEpoch,
            payload: { runId: r.id, currentRound: Number(r.current_round), reason: "startup_reconcile" },
          }),
        );
      }
      return { result: rows.map((r) => r.id), events };
    });
  }

  collectBotForgetEntityIds(botCompartmentId: string, botId: string): string[] {
    const partRuns = this.h.db
      .prepare(`SELECT DISTINCT run_id FROM collaboration_participants WHERE bot_compartment_id = ? OR bot_id = ?`)
      .all(botCompartmentId, botId) as Array<{ run_id: string }>;
    const roundRows = this.h.db
      .prepare(`SELECT id, run_id FROM collaboration_rounds WHERE bot_compartment_id = ? OR bot_id = ?`)
      .all(botCompartmentId, botId) as Array<{ id: string; run_id: string }>;
    const ids = new Set<string>();
    for (const p of partRuns) ids.add(p.run_id);
    for (const rd of roundRows) {
      ids.add(rd.id);
      ids.add(rd.run_id);
    }
    return [...ids];
  }
}
