import type { DatabaseSync } from "node:sqlite";
import {
  PlanAssumptionSchema,
  PlanRunSchema,
  PlanStepSchema,
  type PlanAssumption,
  type PlanRun,
  type PlanStep,
} from "../../contracts/src/index.ts";

export interface PlanRunRow {
  id: string; space_id: string; compartment_id: string; goal: string; status: PlanRun["status"];
  authority_epoch: number; run_basis_json: string; mandate_ids_json: string; deliberation_ids_json: string;
  replan_count: number; max_replans: number; created_at_ms: number; updated_at_ms: number;
}

export interface PlanAssumptionRow {
  id: string; plan_run_id: string; space_id: string; compartment_id: string; statement: string;
  provenance: PlanAssumption["provenance"]; linked_deliberation_id: string | null; linked_mandate_id: string | null;
  status: PlanAssumption["status"]; evidence_digest: string | null; falsified_reason: string | null;
  falsified_by_step_id: string | null; updated_at_ms: number;
}

export interface PlanStepRow {
  id: string; plan_run_id: string; space_id: string; compartment_id: string; bot_id: string | null;
  bot_compartment_id: string | null; revision: number; reused_from_step_id: string | null; title: string;
  action_kind: PlanStep["actionKind"]; effect_class: PlanStep["effectClass"]; executor_binding?: string | null;
  status: PlanStep["status"]; execution_count: number; input_digest: string | null; output_digest: string | null;
  output_ref_json: string | null; undo_ref_json: string | null; kernel_effect_id: string | null;
  authority_epoch: number; created_at_ms: number; updated_at_ms: number;
}

export function mapPlanRunRow(r: PlanRunRow): PlanRun {
  return PlanRunSchema.parse({
    id: r.id, spaceId: r.space_id, compartmentId: r.compartment_id, goal: r.goal, status: r.status,
    authorityEpoch: r.authority_epoch, runBasisJson: r.run_basis_json,
    mandateIds: JSON.parse(r.mandate_ids_json) as string[],
    deliberationIds: JSON.parse(r.deliberation_ids_json) as string[],
    replanCount: r.replan_count, maxReplans: r.max_replans, createdAtMs: r.created_at_ms, updatedAtMs: r.updated_at_ms,
  });
}

export function mapPlanAssumptionRow(r: PlanAssumptionRow): PlanAssumption {
  return PlanAssumptionSchema.parse({
    id: r.id, planRunId: r.plan_run_id, spaceId: r.space_id, compartmentId: r.compartment_id,
    statement: r.statement, provenance: r.provenance, linkedDeliberationId: r.linked_deliberation_id,
    linkedMandateId: r.linked_mandate_id, status: r.status, evidenceDigest: r.evidence_digest,
    falsifiedReason: r.falsified_reason, falsifiedByStepId: r.falsified_by_step_id, updatedAtMs: r.updated_at_ms,
  });
}

export function mapPlanStepRow(r: PlanStepRow): PlanStep {
  return PlanStepSchema.parse({
    id: r.id, planRunId: r.plan_run_id, spaceId: r.space_id, compartmentId: r.compartment_id,
    botId: r.bot_id, botCompartmentId: r.bot_compartment_id, revision: r.revision,
    reusedFromStepId: r.reused_from_step_id, title: r.title, actionKind: r.action_kind,
    effectClass: r.effect_class, executorBinding: r.executor_binding ?? "s2", status: r.status,
    executionCount: r.execution_count, inputDigest: r.input_digest, outputDigest: r.output_digest,
    outputRef: r.output_ref_json ? (JSON.parse(r.output_ref_json) as Record<string, unknown>) : null,
    undoRef: r.undo_ref_json ? (JSON.parse(r.undo_ref_json) as Record<string, unknown>) : null,
    kernelEffectId: r.kernel_effect_id, authorityEpoch: r.authority_epoch,
    createdAtMs: r.created_at_ms, updatedAtMs: r.updated_at_ms,
  });
}

export function initPlanStoreSchema(db: DatabaseSync): void {
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS plan_runs (
      id TEXT PRIMARY KEY, space_id TEXT NOT NULL, compartment_id TEXT NOT NULL, goal TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('draft','running','replanning','paused_epoch_flip','hysteresis_blocked','completed','abandoned')),
      authority_epoch INTEGER NOT NULL, run_basis_json TEXT NOT NULL,
      mandate_ids_json TEXT NOT NULL DEFAULT '[]', deliberation_ids_json TEXT NOT NULL DEFAULT '[]',
      replan_count INTEGER NOT NULL DEFAULT 0, max_replans INTEGER NOT NULL DEFAULT 5 CHECK (max_replans >= 1 AND max_replans <= 12),
      created_at_ms INTEGER NOT NULL, updated_at_ms INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_plan_runs_space ON plan_runs(space_id, updated_at_ms DESC);
    CREATE INDEX IF NOT EXISTS idx_plan_runs_cmp ON plan_runs(compartment_id);

    CREATE TABLE IF NOT EXISTS plan_assumptions (
      id TEXT NOT NULL, plan_run_id TEXT NOT NULL REFERENCES plan_runs(id) ON DELETE CASCADE,
      space_id TEXT NOT NULL, compartment_id TEXT NOT NULL, statement TEXT NOT NULL,
      provenance TEXT NOT NULL CHECK (provenance IN ('declared','observed','inferred')),
      linked_deliberation_id TEXT, linked_mandate_id TEXT,
      status TEXT NOT NULL CHECK (status IN ('assumed','verified','falsified','superseded')),
      evidence_digest TEXT, falsified_reason TEXT, falsified_by_step_id TEXT, updated_at_ms INTEGER NOT NULL,
      PRIMARY KEY (plan_run_id, id)
    );
    CREATE INDEX IF NOT EXISTS idx_plan_assumptions_run ON plan_assumptions(plan_run_id, status);
    CREATE INDEX IF NOT EXISTS idx_plan_assumptions_cmp ON plan_assumptions(compartment_id);

    CREATE TABLE IF NOT EXISTS plan_steps (
      id TEXT NOT NULL, plan_run_id TEXT NOT NULL REFERENCES plan_runs(id) ON DELETE CASCADE,
      space_id TEXT NOT NULL, compartment_id TEXT NOT NULL, bot_id TEXT, bot_compartment_id TEXT,
      revision INTEGER NOT NULL DEFAULT 1, reused_from_step_id TEXT, title TEXT NOT NULL,
      action_kind TEXT NOT NULL CHECK (action_kind IN ('inspect','compute','draft','verify','external_effect')),
      effect_class TEXT NOT NULL CHECK (effect_class IN ('pure_read','reversible','compensatable','irreversible')),
      executor_binding TEXT NOT NULL DEFAULT 's2',
      status TEXT NOT NULL CHECK (status IN ('pending','ready','running','verified','invalidated','superseded','failed','skipped')),
      execution_count INTEGER NOT NULL DEFAULT 0, input_digest TEXT, output_digest TEXT,
      output_ref_json TEXT, undo_ref_json TEXT, kernel_effect_id TEXT, authority_epoch INTEGER NOT NULL,
      created_at_ms INTEGER NOT NULL, updated_at_ms INTEGER NOT NULL,
      PRIMARY KEY (plan_run_id, id)
    );
    CREATE INDEX IF NOT EXISTS idx_plan_steps_run ON plan_steps(plan_run_id, status);
    CREATE INDEX IF NOT EXISTS idx_plan_steps_cmp ON plan_steps(compartment_id);
    CREATE INDEX IF NOT EXISTS idx_plan_steps_bot_cmp ON plan_steps(bot_compartment_id);

    CREATE TABLE IF NOT EXISTS plan_step_edges (
      plan_run_id TEXT NOT NULL REFERENCES plan_runs(id) ON DELETE CASCADE,
      from_step_id TEXT NOT NULL, to_step_id TEXT NOT NULL,
      edge_kind TEXT NOT NULL CHECK (edge_kind IN ('causal','data')),
      PRIMARY KEY (plan_run_id, from_step_id, to_step_id, edge_kind),
      FOREIGN KEY (plan_run_id, from_step_id) REFERENCES plan_steps(plan_run_id, id) ON DELETE CASCADE,
      FOREIGN KEY (plan_run_id, to_step_id) REFERENCES plan_steps(plan_run_id, id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS plan_step_assumptions (
      plan_run_id TEXT NOT NULL REFERENCES plan_runs(id) ON DELETE CASCADE,
      step_id TEXT NOT NULL, assumption_id TEXT NOT NULL,
      PRIMARY KEY (plan_run_id, step_id, assumption_id),
      FOREIGN KEY (plan_run_id, step_id) REFERENCES plan_steps(plan_run_id, id) ON DELETE CASCADE,
      FOREIGN KEY (plan_run_id, assumption_id) REFERENCES plan_assumptions(plan_run_id, id) ON DELETE CASCADE
    );
  `);
  const cols = db.prepare(`PRAGMA table_info(plan_steps)`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === "executor_binding")) {
    db.exec(`ALTER TABLE plan_steps ADD COLUMN executor_binding TEXT NOT NULL DEFAULT 's2'`);
  }
}
