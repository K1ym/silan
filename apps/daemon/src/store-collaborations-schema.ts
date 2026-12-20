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
  type CollaborationParticipant,
  type CollaborationPosition,
  type CollaborationRejectionReason,
  type CollaborationRound,
  type CollaborationRun,
  type CollaborationRunStatus,
} from "../../../packages/contracts/src/index.ts";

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
