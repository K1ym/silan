import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  ExecutorAttemptRecordSchema,
  type ExecutorAttemptRecord,
  type ExecutorAttemptStatus,
} from "../../../../packages/contracts/src/index.ts";

interface AttemptRow {
  attempt_id: string;
  run_id: string;
  space_id: string | null;
  bot_id: string | null;
  source_compartments_json: string;
  handoff_artifact_id: string | null;
  status: ExecutorAttemptStatus;
  dispatched_effect_ids_json: string;
  started_at_ms: number;
  ended_at_ms: number | null;
}

function mapAttemptRow(row: AttemptRow): ExecutorAttemptRecord {
  return ExecutorAttemptRecordSchema.parse({
    attemptId: row.attempt_id,
    runId: row.run_id,
    spaceId: row.space_id,
    botId: row.bot_id,
    sourceCompartmentIds: JSON.parse(row.source_compartments_json) as string[],
    handoffArtifactId: row.handoff_artifact_id,
    status: row.status,
    dispatchedEffectIds: JSON.parse(row.dispatched_effect_ids_json) as string[],
    startedAtMs: row.started_at_ms,
    endedAtMs: row.ended_at_ms,
  });
}

/**
 * Durable attempt-to-effect & handoff-bundle source-compartment index (`daemon.sqlite`, `<= 120 LOC`).
 * Records every Ring-0 effect BEFORE dispatch so failover classifier enforces 0-dispatched-effect safety,
 * and indexes `sourceCompartmentIds` so 彻底遗忘 purges all referencing `handoff_*.enc.json` bundles to 0 bytes.
 */
export class ExecutorAttemptStore {
  private readonly db: DatabaseSync;
  private readonly nowMs: () => number;

  constructor(db: DatabaseSync, nowMs: () => number = () => Date.now()) {
    this.db = db;
    this.nowMs = nowMs;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS executor_attempts (
        attempt_id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        space_id TEXT,
        bot_id TEXT,
        source_compartments_json TEXT NOT NULL DEFAULT '[]',
        handoff_artifact_id TEXT,
        status TEXT NOT NULL,
        dispatched_effect_ids_json TEXT NOT NULL DEFAULT '[]',
        started_at_ms INTEGER NOT NULL,
        ended_at_ms INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_executor_attempts_run ON executor_attempts(run_id, started_at_ms DESC);
      CREATE INDEX IF NOT EXISTS idx_executor_attempts_space ON executor_attempts(space_id, started_at_ms DESC);
    `);
  }

  createAttempt(params: {
    attemptId?: string;
    runId: string;
    spaceId: string | null;
    botId: string | null;
    sourceCompartmentIds: readonly string[];
    handoffArtifactId?: string | null;
  }): ExecutorAttemptRecord {
    const attemptId = params.attemptId ?? `att_${crypto.randomBytes(8).toString("hex")}`;
    const startedAtMs = this.nowMs();
    const sources = [...new Set(params.sourceCompartmentIds.filter(Boolean))];
    this.db
      .prepare(
        `INSERT INTO executor_attempts(
           attempt_id, run_id, space_id, bot_id, source_compartments_json,
           handoff_artifact_id, status, dispatched_effect_ids_json, started_at_ms, ended_at_ms
         ) VALUES (?, ?, ?, ?, ?, ?, 'running', '[]', ?, NULL)`,
      )
      .run(attemptId, params.runId, params.spaceId, params.botId, JSON.stringify(sources), params.handoffArtifactId ?? null, startedAtMs);
    return this.getAttempt(attemptId)!;
  }

  recordDispatchedEffect(attemptId: string, effectId: string): void {
    const row = this.db
      .prepare(`SELECT dispatched_effect_ids_json FROM executor_attempts WHERE attempt_id = ?`)
      .get(attemptId) as { dispatched_effect_ids_json: string } | undefined;
    if (!row) return;
    const ids = new Set<string>(JSON.parse(row.dispatched_effect_ids_json) as string[]);
    ids.add(effectId);
    this.db
      .prepare(`UPDATE executor_attempts SET dispatched_effect_ids_json = ? WHERE attempt_id = ?`)
      .run(JSON.stringify([...ids]), attemptId);
  }

  linkHandoffArtifact(attemptId: string, handoffArtifactId: string, extraSourceCompartments: readonly string[] = []): void {
    const row = this.db
      .prepare(`SELECT source_compartments_json FROM executor_attempts WHERE attempt_id = ?`)
      .get(attemptId) as { source_compartments_json: string } | undefined;
    if (!row) return;
    const sources = new Set<string>([...(JSON.parse(row.source_compartments_json) as string[]), ...extraSourceCompartments]);
    this.db
      .prepare(`UPDATE executor_attempts SET handoff_artifact_id = ?, source_compartments_json = ? WHERE attempt_id = ?`)
      .run(handoffArtifactId, JSON.stringify([...sources]), attemptId);
  }

  settleAttempt(attemptId: string, status: ExecutorAttemptStatus): void {
    this.db
      .prepare(`UPDATE executor_attempts SET status = ?, ended_at_ms = ? WHERE attempt_id = ?`)
      .run(status, this.nowMs(), attemptId);
  }

  getAttempt(attemptId: string): ExecutorAttemptRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM executor_attempts WHERE attempt_id = ?`)
      .get(attemptId) as unknown as AttemptRow | undefined;
    return row ? mapAttemptRow(row) : null;
  }

  hasDispatchedEffects(attemptId: string): boolean {
    const rec = this.getAttempt(attemptId);
    return rec ? rec.dispatchedEffectIds.length > 0 : true;
  }

  /** Finds and deletes all attempts referencing `compartmentId`, returning attemptIds and referenced handoff bundles for 0-byte deletion. */
  purgeByCompartment(
    compartmentId: string,
    spaceId?: string | null,
    botId?: string | null,
  ): {
    attemptIds: string[];
    handoffArtifacts: Array<{ handoffArtifactId: string; spaceId: string | null; sourceCompartmentIds: string[] }>;
  } {
    const rows = this.db.prepare(`SELECT * FROM executor_attempts`).all() as unknown as AttemptRow[];
    const matchedIds: string[] = [];
    const artifacts: Array<{ handoffArtifactId: string; spaceId: string | null; sourceCompartmentIds: string[] }> = [];
    for (const r of rows) {
      const sources = JSON.parse(r.source_compartments_json) as string[];
      if (sources.includes(compartmentId) || (spaceId && r.space_id === spaceId) || (botId && r.bot_id === botId)) {
        matchedIds.push(r.attempt_id);
        if (r.handoff_artifact_id) {
          artifacts.push({ handoffArtifactId: r.handoff_artifact_id, spaceId: r.space_id, sourceCompartmentIds: sources });
        }
      }
    }
    if (matchedIds.length > 0) {
      const ph = matchedIds.map(() => "?").join(", ");
      this.db.prepare(`DELETE FROM executor_attempts WHERE attempt_id IN (${ph})`).run(...matchedIds);
    }
    return { attemptIds: matchedIds, handoffArtifacts: artifacts };
  }
}
