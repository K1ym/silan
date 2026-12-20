import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type {
  CreatePlanRunInput,
  PlanAssumption,
  PlanRun,
  PlanStep,
  PlanStepAssumption,
  PlanStepEdge,
  ReplanInput,
} from "../../contracts/src/index.ts";
import {
  PlanAssumptionSchema,
  PlanRunSchema,
  PlanStepAssumptionSchema,
  PlanStepEdgeSchema,
  PlanStepSchema,
} from "../../contracts/src/index.ts";
import { computeInvalidationClosure, validatePlanDag, type InvalidationClosureResult } from "./plan-dag.ts";

export interface PlanRunBundle {
  readonly run: PlanRun;
  readonly assumptions: PlanAssumption[];
  readonly steps: PlanStep[];
  readonly edges: PlanStepEdge[];
  readonly stepAssumptions: PlanStepAssumption[];
}

export class PlanStoreError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(`${code}: ${message}`);
    this.code = code;
    this.name = "PlanStoreError";
  }
}

interface PlanRunRow {
  id: string; space_id: string; compartment_id: string; goal: string; status: PlanRun["status"];
  authority_epoch: number; run_basis_json: string; mandate_ids_json: string; deliberation_ids_json: string;
  replan_count: number; max_replans: number; created_at_ms: number; updated_at_ms: number;
}
interface PlanAssumptionRow {
  id: string; plan_run_id: string; space_id: string; compartment_id: string; statement: string;
  provenance: PlanAssumption["provenance"]; linked_deliberation_id: string | null; linked_mandate_id: string | null;
  status: PlanAssumption["status"]; evidence_digest: string | null; falsified_reason: string | null;
  falsified_by_step_id: string | null; updated_at_ms: number;
}
interface PlanStepRow {
  id: string; plan_run_id: string; space_id: string; compartment_id: string; bot_id: string | null;
  bot_compartment_id: string | null; revision: number; reused_from_step_id: string | null; title: string;
  action_kind: PlanStep["actionKind"]; effect_class: PlanStep["effectClass"]; status: PlanStep["status"];
  execution_count: number; input_digest: string | null; output_digest: string | null; output_ref_json: string | null;
  undo_ref_json: string | null; kernel_effect_id: string | null; authority_epoch: number;
  created_at_ms: number; updated_at_ms: number;
}

function mapRun(r: PlanRunRow): PlanRun {
  return PlanRunSchema.parse({
    id: r.id, spaceId: r.space_id, compartmentId: r.compartment_id, goal: r.goal, status: r.status,
    authorityEpoch: r.authority_epoch, runBasisJson: r.run_basis_json,
    mandateIds: JSON.parse(r.mandate_ids_json) as string[],
    deliberationIds: JSON.parse(r.deliberation_ids_json) as string[],
    replanCount: r.replan_count, maxReplans: r.max_replans, createdAtMs: r.created_at_ms, updatedAtMs: r.updated_at_ms,
  });
}

function mapAssumption(r: PlanAssumptionRow): PlanAssumption {
  return PlanAssumptionSchema.parse({
    id: r.id, planRunId: r.plan_run_id, spaceId: r.space_id, compartmentId: r.compartment_id,
    statement: r.statement, provenance: r.provenance, linkedDeliberationId: r.linked_deliberation_id,
    linkedMandateId: r.linked_mandate_id, status: r.status, evidenceDigest: r.evidence_digest,
    falsifiedReason: r.falsified_reason, falsifiedByStepId: r.falsified_by_step_id, updatedAtMs: r.updated_at_ms,
  });
}

function mapStep(r: PlanStepRow): PlanStep {
  return PlanStepSchema.parse({
    id: r.id, planRunId: r.plan_run_id, spaceId: r.space_id, compartmentId: r.compartment_id,
    botId: r.bot_id, botCompartmentId: r.bot_compartment_id, revision: r.revision,
    reusedFromStepId: r.reused_from_step_id, title: r.title, actionKind: r.action_kind,
    effectClass: r.effect_class, status: r.status, executionCount: r.execution_count,
    inputDigest: r.input_digest, outputDigest: r.output_digest,
    outputRef: r.output_ref_json ? (JSON.parse(r.output_ref_json) as Record<string, unknown>) : null,
    undoRef: r.undo_ref_json ? (JSON.parse(r.undo_ref_json) as Record<string, unknown>) : null,
    kernelEffectId: r.kernel_effect_id, authorityEpoch: r.authority_epoch,
    createdAtMs: r.created_at_ms, updatedAtMs: r.updated_at_ms,
  });
}

export class PlanStore {
  private readonly db: DatabaseSync;
  private readonly nowMs: () => number;

  constructor(opts: { db: DatabaseSync; nowMs?: () => number }) {
    this.db = opts.db;
    this.nowMs = opts.nowMs ?? (() => Date.now());
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      PRAGMA foreign_keys = ON;

      CREATE TABLE IF NOT EXISTS plan_runs (
        id TEXT PRIMARY KEY,
        space_id TEXT NOT NULL,
        compartment_id TEXT NOT NULL,
        goal TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN (
          'draft', 'running', 'replanning', 'paused_epoch_flip', 'hysteresis_blocked', 'completed', 'abandoned'
        )),
        authority_epoch INTEGER NOT NULL,
        run_basis_json TEXT NOT NULL,
        mandate_ids_json TEXT NOT NULL DEFAULT '[]',
        deliberation_ids_json TEXT NOT NULL DEFAULT '[]',
        replan_count INTEGER NOT NULL DEFAULT 0,
        max_replans INTEGER NOT NULL DEFAULT 5 CHECK (max_replans >= 1 AND max_replans <= 12),
        created_at_ms INTEGER NOT NULL,
        updated_at_ms INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_plan_runs_space ON plan_runs(space_id, updated_at_ms DESC);
      CREATE INDEX IF NOT EXISTS idx_plan_runs_cmp ON plan_runs(compartment_id);

      CREATE TABLE IF NOT EXISTS plan_assumptions (
        id TEXT NOT NULL,
        plan_run_id TEXT NOT NULL REFERENCES plan_runs(id) ON DELETE CASCADE,
        space_id TEXT NOT NULL,
        compartment_id TEXT NOT NULL,
        statement TEXT NOT NULL,
        provenance TEXT NOT NULL CHECK (provenance IN ('declared', 'observed', 'inferred')),
        linked_deliberation_id TEXT,
        linked_mandate_id TEXT,
        status TEXT NOT NULL CHECK (status IN ('assumed', 'verified', 'falsified', 'superseded')),
        evidence_digest TEXT,
        falsified_reason TEXT,
        falsified_by_step_id TEXT,
        updated_at_ms INTEGER NOT NULL,
        PRIMARY KEY (plan_run_id, id)
      );
      CREATE INDEX IF NOT EXISTS idx_plan_assumptions_run ON plan_assumptions(plan_run_id, status);
      CREATE INDEX IF NOT EXISTS idx_plan_assumptions_cmp ON plan_assumptions(compartment_id);

      CREATE TABLE IF NOT EXISTS plan_steps (
        id TEXT NOT NULL,
        plan_run_id TEXT NOT NULL REFERENCES plan_runs(id) ON DELETE CASCADE,
        space_id TEXT NOT NULL,
        compartment_id TEXT NOT NULL,
        bot_id TEXT,
        bot_compartment_id TEXT,
        revision INTEGER NOT NULL DEFAULT 1,
        reused_from_step_id TEXT,
        title TEXT NOT NULL,
        action_kind TEXT NOT NULL CHECK (action_kind IN ('inspect', 'compute', 'draft', 'verify', 'external_effect')),
        effect_class TEXT NOT NULL CHECK (effect_class IN ('pure_read', 'reversible', 'compensatable', 'irreversible')),
        status TEXT NOT NULL CHECK (status IN (
          'pending', 'ready', 'running', 'verified', 'invalidated', 'superseded', 'failed', 'skipped'
        )),
        execution_count INTEGER NOT NULL DEFAULT 0,
        input_digest TEXT,
        output_digest TEXT,
        output_ref_json TEXT,
        undo_ref_json TEXT,
        kernel_effect_id TEXT,
        authority_epoch INTEGER NOT NULL,
        created_at_ms INTEGER NOT NULL,
        updated_at_ms INTEGER NOT NULL,
        PRIMARY KEY (plan_run_id, id)
      );
      CREATE INDEX IF NOT EXISTS idx_plan_steps_run ON plan_steps(plan_run_id, status);
      CREATE INDEX IF NOT EXISTS idx_plan_steps_cmp ON plan_steps(compartment_id);
      CREATE INDEX IF NOT EXISTS idx_plan_steps_bot_cmp ON plan_steps(bot_compartment_id);

      CREATE TABLE IF NOT EXISTS plan_step_edges (
        plan_run_id TEXT NOT NULL REFERENCES plan_runs(id) ON DELETE CASCADE,
        from_step_id TEXT NOT NULL,
        to_step_id TEXT NOT NULL,
        edge_kind TEXT NOT NULL CHECK (edge_kind IN ('causal', 'data')),
        PRIMARY KEY (plan_run_id, from_step_id, to_step_id, edge_kind),
        FOREIGN KEY (plan_run_id, from_step_id) REFERENCES plan_steps(plan_run_id, id) ON DELETE CASCADE,
        FOREIGN KEY (plan_run_id, to_step_id) REFERENCES plan_steps(plan_run_id, id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS plan_step_assumptions (
        plan_run_id TEXT NOT NULL REFERENCES plan_runs(id) ON DELETE CASCADE,
        step_id TEXT NOT NULL,
        assumption_id TEXT NOT NULL,
        PRIMARY KEY (plan_run_id, step_id, assumption_id),
        FOREIGN KEY (plan_run_id, step_id) REFERENCES plan_steps(plan_run_id, id) ON DELETE CASCADE,
        FOREIGN KEY (plan_run_id, assumption_id) REFERENCES plan_assumptions(plan_run_id, id) ON DELETE CASCADE
      );
    `);
  }

  private runInTx<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const out = fn();
      this.db.exec("COMMIT");
      return out;
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  createPlanRun(params: {
    spaceId: string;
    compartmentId: string;
    authorityEpoch: number;
    runBasisJson: string;
    input: CreatePlanRunInput;
    botCompartments?: ReadonlyMap<string, string>;
  }): PlanRunBundle {
    const { spaceId, compartmentId, authorityEpoch, runBasisJson, input } = params;
    const stepAssumptions = input.steps.flatMap((s) => s.assumptionIds.map((assumptionId) => ({ stepId: s.id, assumptionId })));
    const dagCheck = validatePlanDag({
      stepIds: input.steps.map((s) => s.id),
      edges: input.edges,
      assumptionIds: input.assumptions.map((a) => a.id),
      stepAssumptions,
    });
    if (!dagCheck.ok) throw new PlanStoreError(dagCheck.error, dagCheck.details.join(", "));

    const runId = input.id ?? `pln_${crypto.randomUUID()}`;
    const now = this.nowMs();
    const incomingSet = new Set(input.edges.map((e) => e.toStepId));

    return this.runInTx(() => {
      this.db
        .prepare(
          `INSERT INTO plan_runs(
             id, space_id, compartment_id, goal, status, authority_epoch, run_basis_json,
             mandate_ids_json, deliberation_ids_json, replan_count, max_replans, created_at_ms, updated_at_ms
           ) VALUES (?, ?, ?, ?, 'draft', ?, ?, ?, ?, 0, ?, ?, ?)`,
        )
        .run(
          runId, spaceId, compartmentId, input.goal, authorityEpoch, runBasisJson,
          JSON.stringify(input.mandateIds), JSON.stringify(input.deliberationIds), input.maxReplans, now, now,
        );

      const insAsm = this.db.prepare(
        `INSERT INTO plan_assumptions(
           id, plan_run_id, space_id, compartment_id, statement, provenance,
           linked_deliberation_id, linked_mandate_id, status, updated_at_ms
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'assumed', ?)`,
      );
      for (const a of input.assumptions) {
        insAsm.run(a.id, runId, spaceId, compartmentId, a.statement, a.provenance, a.linkedDeliberationId ?? null, a.linkedMandateId ?? null, now);
      }

      const insStep = this.db.prepare(
        `INSERT INTO plan_steps(
           id, plan_run_id, space_id, compartment_id, bot_id, bot_compartment_id, revision, title,
           action_kind, effect_class, status, execution_count, kernel_effect_id, authority_epoch, created_at_ms, updated_at_ms
         ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, 0, ?, ?, ?, ?)`,
      );
      for (const s of input.steps) {
        const initStatus = incomingSet.has(s.id) ? "pending" : "ready";
        const botCmp = s.botId ? (params.botCompartments?.get(s.botId) ?? null) : null;
        insStep.run(s.id, runId, spaceId, compartmentId, s.botId ?? null, botCmp, s.title, s.actionKind, s.effectClass, initStatus, s.kernelEffectId ?? null, authorityEpoch, now, now);
      }

      const insEdge = this.db.prepare(`INSERT INTO plan_step_edges(plan_run_id, from_step_id, to_step_id, edge_kind) VALUES (?, ?, ?, ?)`);
      for (const e of input.edges) insEdge.run(runId, e.fromStepId, e.toStepId, e.edgeKind);

      const insLink = this.db.prepare(`INSERT INTO plan_step_assumptions(plan_run_id, step_id, assumption_id) VALUES (?, ?, ?)`);
      for (const sa of stepAssumptions) insLink.run(runId, sa.stepId, sa.assumptionId);

      return this.getPlanRunBundle(runId)!;
    });
  }

  listPlanRuns(spaceId: string): PlanRun[] {
    const rows = this.db
      .prepare(`SELECT * FROM plan_runs WHERE space_id = ? ORDER BY updated_at_ms DESC`)
      .all(spaceId) as unknown as PlanRunRow[];
    return rows.map(mapRun);
  }

  getPlanRunBundle(runId: string): PlanRunBundle | undefined {
    const r = this.db.prepare(`SELECT * FROM plan_runs WHERE id = ?`).get(runId) as PlanRunRow | undefined;
    if (!r) return undefined;
    const assumptions = (this.db.prepare(`SELECT * FROM plan_assumptions WHERE plan_run_id = ?`).all(runId) as unknown as PlanAssumptionRow[]).map(mapAssumption);
    const steps = (this.db.prepare(`SELECT * FROM plan_steps WHERE plan_run_id = ? ORDER BY created_at_ms ASC, id ASC`).all(runId) as unknown as PlanStepRow[]).map(mapStep);
    const edges = (this.db.prepare(`SELECT * FROM plan_step_edges WHERE plan_run_id = ?`).all(runId) as Array<{ plan_run_id: string; from_step_id: string; to_step_id: string; edge_kind: PlanStepEdge["edgeKind"] }>).map((e) =>
      PlanStepEdgeSchema.parse({ planRunId: e.plan_run_id, fromStepId: e.from_step_id, toStepId: e.to_step_id, edgeKind: e.edge_kind }),
    );
    const stepAssumptions = (this.db.prepare(`SELECT * FROM plan_step_assumptions WHERE plan_run_id = ?`).all(runId) as Array<{ plan_run_id: string; step_id: string; assumption_id: string }>).map((sa) =>
      PlanStepAssumptionSchema.parse({ planRunId: sa.plan_run_id, stepId: sa.step_id, assumptionId: sa.assumption_id }),
    );
    return { run: mapRun(r), assumptions, steps, edges, stepAssumptions };
  }

  dispatchStepCas(runId: string, stepId: string, opts?: { kernelEffectId?: string; inputDigest?: string }): PlanStep {
    const now = this.nowMs();
    return this.runInTx(() => {
      const bundle = this.getPlanRunBundle(runId);
      if (!bundle) throw new PlanStoreError("PlanNotFound", runId);
      if (bundle.run.status === "paused_epoch_flip") throw new PlanStoreError("PlanPausedEpochFlip", "Re-grounding required after epoch flip");
      if (bundle.run.status === "hysteresis_blocked") throw new PlanStoreError("PlanHysteresisBlocked", "Human re-grounding required for irreversible step");
      if (bundle.run.status === "completed" || bundle.run.status === "abandoned") throw new PlanStoreError("PlanClosed", bundle.run.status);

      const step = bundle.steps.find((s) => s.id === stepId);
      if (!step) throw new PlanStoreError("PlanStepNotFound", stepId);
      if (step.status !== "ready" && step.status !== "pending") {
        throw new PlanStoreError("PlanStepNotDispatchable", `Step '${stepId}' is '${step.status}'`);
      }
      const stepById = new Map(bundle.steps.map((s) => [s.id, s]));
      const activeParents = bundle.edges
        .filter((e) => e.toStepId === stepId)
        .map((e) => stepById.get(e.fromStepId))
        .filter((p): p is PlanStep => Boolean(p) && p!.status !== "superseded" && p!.status !== "skipped");
      if (activeParents.some((p) => p.status !== "verified")) {
        throw new PlanStoreError("PlanDependenciesUnmet", `Step '${stepId}' has unverified parents`);
      }

      const upd = this.db
        .prepare(
          `UPDATE plan_steps
           SET status = 'running', execution_count = execution_count + 1,
               kernel_effect_id = COALESCE(?, kernel_effect_id),
               input_digest = COALESCE(?, input_digest), updated_at_ms = ?
           WHERE id = ? AND plan_run_id = ? AND status IN ('ready', 'pending')`,
        )
        .run(opts?.kernelEffectId ?? null, opts?.inputDigest ?? null, now, stepId, runId);
      if (Number(upd.changes) === 0) throw new PlanStoreError("PlanDispatchCasConflict", stepId);
      this.db.prepare(`UPDATE plan_runs SET status = 'running', updated_at_ms = ? WHERE id = ?`).run(now, runId);
      return mapStep(this.db.prepare(`SELECT * FROM plan_steps WHERE plan_run_id = ? AND id = ?`).get(runId, stepId) as unknown as PlanStepRow);
    });
  }

  verifyStep(runId: string, stepId: string, opts?: { outputDigest?: string; outputRef?: Record<string, unknown>; undoRef?: Record<string, unknown>; kernelEffectId?: string }): { step: PlanStep; promotedStepIds: string[]; runStatus: PlanRun["status"] } {
    const now = this.nowMs();
    return this.runInTx(() => {
      const bundle = this.getPlanRunBundle(runId);
      if (!bundle) throw new PlanStoreError("PlanNotFound", runId);
      const step = bundle.steps.find((s) => s.id === stepId);
      if (!step) throw new PlanStoreError("PlanStepNotFound", stepId);
      if (step.status !== "running") throw new PlanStoreError("PlanStepNotRunning", `Step '${stepId}' is '${step.status}'`);

      const outDigest = opts?.outputDigest ?? crypto.createHash("sha256").update(JSON.stringify(opts?.outputRef ?? { stepId, verifiedAtMs: now })).digest("hex");
      this.db
        .prepare(
          `UPDATE plan_steps
           SET status = 'verified', output_digest = ?, output_ref_json = ?, undo_ref_json = ?,
               kernel_effect_id = COALESCE(?, kernel_effect_id), updated_at_ms = ?
           WHERE id = ? AND plan_run_id = ?`,
        )
        .run(outDigest, opts?.outputRef ? JSON.stringify(opts.outputRef) : null, opts?.undoRef ? JSON.stringify(opts.undoRef) : null, opts?.kernelEffectId ?? null, now, stepId, runId);

      const refreshed = this.getPlanRunBundle(runId)!;
      const byId = new Map(refreshed.steps.map((s) => [s.id, s]));
      const promotedStepIds: string[] = [];
      for (const candidate of refreshed.steps) {
        if (candidate.status !== "pending") continue;
        const parents = refreshed.edges
          .filter((e) => e.toStepId === candidate.id)
          .map((e) => byId.get(e.fromStepId))
          .filter((p): p is PlanStep => Boolean(p) && p!.status !== "superseded" && p!.status !== "skipped");
        if (parents.every((p) => p.status === "verified")) {
          this.db.prepare(`UPDATE plan_steps SET status = 'ready', updated_at_ms = ? WHERE plan_run_id = ? AND id = ?`).run(now, runId, candidate.id);
          promotedStepIds.push(candidate.id);
        }
      }
      const activeSteps = refreshed.steps.filter((s) => s.status !== "superseded" && s.status !== "skipped");
      const allVerified = activeSteps.length > 0 && activeSteps.every((s) => s.status === "verified");
      const nextRunStatus: PlanRun["status"] = allVerified ? "completed" : "running";
      this.db.prepare(`UPDATE plan_runs SET status = ?, updated_at_ms = ? WHERE id = ?`).run(nextRunStatus, now, runId);

      return {
        step: mapStep(this.db.prepare(`SELECT * FROM plan_steps WHERE plan_run_id = ? AND id = ?`).get(runId, stepId) as unknown as PlanStepRow),
        promotedStepIds,
        runStatus: nextRunStatus,
      };
    });
  }

  falsifyAssumption(runId: string, assumptionId: string, opts: { reason: string; evidenceDigest?: string; falsifiedByStepId?: string }): {
    assumption: PlanAssumption;
    closure: InvalidationClosureResult;
    runStatus: PlanRun["status"];
  } {
    const now = this.nowMs();
    return this.runInTx(() => {
      const bundle = this.getPlanRunBundle(runId);
      if (!bundle) throw new PlanStoreError("PlanNotFound", runId);
      const asm = bundle.assumptions.find((a) => a.id === assumptionId);
      if (!asm) throw new PlanStoreError("PlanAssumptionNotFound", assumptionId);

      const closure = computeInvalidationClosure({
        steps: bundle.steps,
        edges: bundle.edges,
        stepAssumptions: bundle.stepAssumptions,
        falsifiedAssumptionId: assumptionId,
      });

      this.db
        .prepare(
          `UPDATE plan_assumptions
           SET status = 'falsified', falsified_reason = ?, evidence_digest = COALESCE(?, evidence_digest),
               falsified_by_step_id = COALESCE(?, falsified_by_step_id), updated_at_ms = ?
           WHERE id = ? AND plan_run_id = ?`,
        )
        .run(opts.reason, opts.evidenceDigest ?? null, opts.falsifiedByStepId ?? null, now, assumptionId, runId);

      const irreversibleSet = new Set(closure.committedIrreversibleIds);
      for (const sid of closure.affectedStepIds) {
        if (irreversibleSet.has(sid)) continue; // Refuse silent overwrite of committed irreversible step
        this.db.prepare(`UPDATE plan_steps SET status = 'invalidated', updated_at_ms = ? WHERE id = ? AND plan_run_id = ?`).run(now, sid, runId);
      }

      const nextStatus: PlanRun["status"] = closure.mode === "hysteresis_blocked" ? "hysteresis_blocked" : "replanning";
      this.db.prepare(`UPDATE plan_runs SET status = ?, updated_at_ms = ? WHERE id = ?`).run(nextStatus, now, runId);

      return {
        assumption: mapAssumption(this.db.prepare(`SELECT * FROM plan_assumptions WHERE plan_run_id = ? AND id = ?`).get(runId, assumptionId) as unknown as PlanAssumptionRow),
        closure,
        runStatus: nextStatus,
      };
    });
  }

  replan(runId: string, input: ReplanInput, authorityEpoch: number, botCompartments?: ReadonlyMap<string, string>): PlanRunBundle {
    const now = this.nowMs();
    return this.runInTx(() => {
      const bundle = this.getPlanRunBundle(runId);
      if (!bundle) throw new PlanStoreError("PlanNotFound", runId);
      if (bundle.run.status === "paused_epoch_flip") throw new PlanStoreError("PlanPausedEpochFlip", "Re-grounding required before replanning");
      if (bundle.run.status === "hysteresis_blocked") throw new PlanStoreError("PlanHysteresisBlocked", "Human re-grounding required");
      if (bundle.run.replanCount >= bundle.run.maxReplans) throw new PlanStoreError("MaxReplansExceeded", `Reached max_replans=${bundle.run.maxReplans}`);

      const existingStepById = new Map(bundle.steps.map((s) => [s.id, s]));
      const existingAssumptionIds = new Set(bundle.assumptions.map((a) => a.id));
      for (const a of input.newAssumptions) {
        if (existingAssumptionIds.has(a.id)) {
          throw new PlanStoreError("PlanReferenceError", `Assumption ID '${a.id}' already exists in run '${runId}'`);
        }
      }
      const replacedIds = new Set<string>();
      for (const s of bundle.steps) if (s.status === "invalidated") replacedIds.add(s.id);
      for (const rs of input.replacementSteps) {
        if (existingStepById.has(rs.id)) {
          throw new PlanStoreError("PlanReferenceError", `Replacement step ID '${rs.id}' collides with existing step in run '${runId}'`);
        }
        if (rs.replacesStepId) {
          const target = existingStepById.get(rs.replacesStepId);
          if (!target) {
            throw new PlanStoreError("PlanReferenceError", `replacesStepId '${rs.replacesStepId}' does not exist in run '${runId}'`);
          }
          if (target.status === "verified" && target.effectClass === "irreversible") {
            throw new PlanStoreError("PlanHysteresisBlocked", `Cannot replace committed irreversible step '${target.id}'`);
          }
          if (target.status !== "invalidated") {
            throw new PlanStoreError("PlanStepImmutable", `Cannot replace step '${target.id}' in status '${target.status}'`);
          }
          replacedIds.add(rs.replacesStepId);
        }
      }

      const survivingSteps = bundle.steps.filter((s) => s.status !== "superseded" && s.status !== "skipped" && !replacedIds.has(s.id));
      const survivingStepIds = new Set(survivingSteps.map((s) => s.id));
      const survivingEdges = bundle.edges.filter((e) => survivingStepIds.has(e.fromStepId) && survivingStepIds.has(e.toStepId));

      const mergedStepIds = [...survivingSteps.map((s) => s.id), ...input.replacementSteps.map((s) => s.id)];
      const mergedEdges = [...survivingEdges, ...input.edges];
      const mergedAssumptionIds = [...bundle.assumptions.map((a) => a.id), ...input.newAssumptions.map((a) => a.id)];
      const newStepAssumptions = input.replacementSteps.flatMap((s) => s.assumptionIds.map((assumptionId) => ({ stepId: s.id, assumptionId })));

      const dagCheck = validatePlanDag({
        stepIds: mergedStepIds,
        edges: mergedEdges,
        assumptionIds: mergedAssumptionIds,
        stepAssumptions: newStepAssumptions,
      });
      if (!dagCheck.ok) throw new PlanStoreError(dagCheck.error, dagCheck.details.join(", "));

      for (const oldId of replacedIds) {
        this.db.prepare(`UPDATE plan_steps SET status = 'superseded', updated_at_ms = ? WHERE id = ? AND plan_run_id = ?`).run(now, oldId, runId);
      }

      const insAsm = this.db.prepare(
        `INSERT INTO plan_assumptions(id, plan_run_id, space_id, compartment_id, statement, provenance, linked_deliberation_id, linked_mandate_id, status, updated_at_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'assumed', ?)`,
      );
      for (const a of input.newAssumptions) {
        insAsm.run(a.id, runId, bundle.run.spaceId, bundle.run.compartmentId, a.statement, a.provenance, a.linkedDeliberationId ?? null, a.linkedMandateId ?? null, now);
      }

      const maxRev = bundle.steps.reduce((acc, s) => Math.max(acc, s.revision), 1);
      const nextRev = maxRev + 1;
      const verifiedDigestById = new Map(survivingSteps.filter((s) => s.status === "verified").map((s) => [s.id, s.outputDigest ?? ""]));
      const insStep = this.db.prepare(
        `INSERT INTO plan_steps(
           id, plan_run_id, space_id, compartment_id, bot_id, bot_compartment_id, revision, reused_from_step_id,
           title, action_kind, effect_class, status, execution_count, input_digest, authority_epoch, created_at_ms, updated_at_ms
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`,
      );
      for (const s of input.replacementSteps) {
        const incoming = mergedEdges.filter((e) => e.toStepId === s.id).map((e) => e.fromStepId);
        const allParentsVerified = incoming.every((pid) => verifiedDigestById.has(pid));
        const inputDigest = crypto
          .createHash("sha256")
          .update(JSON.stringify({ parents: incoming.map((pid) => [pid, verifiedDigestById.get(pid) ?? null]), assumptions: s.assumptionIds }))
          .digest("hex");
        const botCmp = s.botId ? (botCompartments?.get(s.botId) ?? null) : null;
        insStep.run(
          s.id, runId, bundle.run.spaceId, bundle.run.compartmentId, s.botId ?? null, botCmp,
          nextRev, s.replacesStepId ?? null, s.title, s.actionKind, s.effectClass,
          allParentsVerified ? "ready" : "pending", inputDigest, authorityEpoch, now, now,
        );
      }

      const insEdge = this.db.prepare(`INSERT OR IGNORE INTO plan_step_edges(plan_run_id, from_step_id, to_step_id, edge_kind) VALUES (?, ?, ?, ?)`);
      for (const e of input.edges) insEdge.run(runId, e.fromStepId, e.toStepId, e.edgeKind);
      const insLink = this.db.prepare(`INSERT OR IGNORE INTO plan_step_assumptions(plan_run_id, step_id, assumption_id) VALUES (?, ?, ?)`);
      for (const sa of newStepAssumptions) insLink.run(runId, sa.stepId, sa.assumptionId);

      this.db.prepare(`UPDATE plan_runs SET status = 'running', replan_count = replan_count + 1, updated_at_ms = ? WHERE id = ?`).run(now, runId);
      return this.getPlanRunBundle(runId)!;
    });
  }

  pauseActiveRunsForSpace(spaceId: string): { pausedRunIds: string[]; cancellableEffectIds: string[] } {
    const now = this.nowMs();
    return this.runInTx(() => {
      const activeRuns = this.db
        .prepare(`SELECT id FROM plan_runs WHERE space_id = ? AND status IN ('draft', 'running', 'replanning')`)
        .all(spaceId) as Array<{ id: string }>;
      if (activeRuns.length === 0) return { pausedRunIds: [], cancellableEffectIds: [] };
      const pausedRunIds = activeRuns.map((r) => r.id);
      const ph = pausedRunIds.map(() => "?").join(", ");
      const effRows = this.db
        .prepare(`SELECT DISTINCT kernel_effect_id FROM plan_steps WHERE plan_run_id IN (${ph}) AND kernel_effect_id IS NOT NULL`)
        .all(...pausedRunIds) as Array<{ kernel_effect_id: string }>;
      this.db
        .prepare(`UPDATE plan_runs SET status = 'paused_epoch_flip', updated_at_ms = ? WHERE id IN (${ph})`)
        .run(now, ...pausedRunIds);
      return { pausedRunIds, cancellableEffectIds: effRows.map((r) => r.kernel_effect_id) };
    });
  }

  regroundRun(runId: string, newEpoch: number, newRunBasisJson: string): PlanRun {
    const now = this.nowMs();
    return this.runInTx(() => {
      const existing = this.db.prepare(`SELECT * FROM plan_runs WHERE id = ?`).get(runId) as PlanRunRow | undefined;
      if (!existing) throw new PlanStoreError("PlanNotFound", runId);
      this.db
        .prepare(`UPDATE plan_runs SET status = 'running', authority_epoch = ?, run_basis_json = ?, updated_at_ms = ? WHERE id = ?`)
        .run(newEpoch, newRunBasisJson, now, runId);
      this.db
        .prepare(`UPDATE plan_steps SET authority_epoch = ?, updated_at_ms = ? WHERE plan_run_id = ? AND status NOT IN ('verified', 'superseded', 'skipped')`)
        .run(newEpoch, now, runId);
      return mapRun(this.db.prepare(`SELECT * FROM plan_runs WHERE id = ?`).get(runId) as unknown as PlanRunRow);
    });
  }

  purgeCompartment(compartmentId: string, opts?: { botId?: string; inExistingTx?: boolean }): { deletedRuns: number; deletedSteps: number } {
    const exec = () => {
      const stepCountBefore = Number(
        (this.db.prepare(`SELECT COUNT(*) AS cnt FROM plan_steps WHERE compartment_id = ?`).get(compartmentId) as { cnt: number }).cnt,
      );
      const delRuns = Number(this.db.prepare(`DELETE FROM plan_runs WHERE compartment_id = ?`).run(compartmentId).changes);
      let deletedSteps = stepCountBefore;
      if (opts?.botId) {
        deletedSteps += Number(
          this.db.prepare(`DELETE FROM plan_steps WHERE bot_compartment_id = ? OR bot_id = ?`).run(compartmentId, opts.botId).changes,
        );
      } else {
        deletedSteps += Number(this.db.prepare(`DELETE FROM plan_steps WHERE bot_compartment_id = ?`).run(compartmentId).changes);
      }
      return { deletedRuns: delRuns, deletedSteps };
    };
    return opts?.inExistingTx ? exec() : this.runInTx(exec);
  }
}
