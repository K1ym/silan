import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  CreatePlaybookV2InputSchema,
  PlaybookDefinitionV2Schema,
  PlaybookEvolutionProposalSchema,
  PlaybookRunV2Schema,
  type CreatePlaybookV2Input,
  type PlaybookDefinitionV2,
  type PlaybookEvolutionProposal,
  type PlaybookRunV2,
} from "../../contracts/src/index.ts";
import { applyPlaybookPatchOps } from "./playbook-v2-compiler.ts";

export class PlaybookVersionConflictError extends Error {
  readonly code = "PlaybookVersionConflict";
  constructor(message: string) {
    super(`PlaybookVersionConflict: ${message}`);
    this.name = "PlaybookVersionConflictError";
  }
}

export class PlaybookStoreError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(`${code}: ${message}`);
    this.code = code;
    this.name = "PlaybookStoreError";
  }
}

interface PlaybookRow { definition_json: string; }
interface PlaybookRunRow {
  id: string; playbook_id: string; playbook_version: number; space_id: string; compartment_id: string;
  plan_run_id: string; status: PlaybookRunV2["status"]; inputs_digest_sha256: string;
  human_active_ms: number; intervention_count: number; telemetry_events_json: string;
  acceptance_results_json: string; deliverable_summary: string; output_ref_json: string;
  contributor_bot_ids_json: string; created_at_ms: number; completed_at_ms: number | null;
}
interface ProposalRow {
  id: string; playbook_id: string; space_id: string; compartment_id: string; base_version: number;
  status: PlaybookEvolutionProposal["status"]; evidence_telemetry_ids_json: string; rationale: string;
  patch_ops_json: string; contributor_bot_ids_json: string; published_version: number | null;
  created_at_ms: number; resolved_at_ms: number | null;
}

function mapRunRow(r: PlaybookRunRow): PlaybookRunV2 {
  return PlaybookRunV2Schema.parse({
    id: r.id, playbookId: r.playbook_id, playbookVersion: r.playbook_version, spaceId: r.space_id,
    compartmentId: r.compartment_id, planRunId: r.plan_run_id, status: r.status,
    inputsDigestSha256: r.inputs_digest_sha256, humanActiveMs: r.human_active_ms,
    interventionCount: r.intervention_count,
    telemetryEvents: JSON.parse(r.telemetry_events_json),
    acceptanceResults: JSON.parse(r.acceptance_results_json),
    deliverableSummary: r.deliverable_summary,
    outputRef: JSON.parse(r.output_ref_json),
    contributorBotIds: JSON.parse(r.contributor_bot_ids_json),
    createdAtMs: r.created_at_ms, completedAtMs: r.completed_at_ms,
  });
}

function mapProposalRow(r: ProposalRow): PlaybookEvolutionProposal {
  return PlaybookEvolutionProposalSchema.parse({
    id: r.id, playbookId: r.playbook_id, spaceId: r.space_id, compartmentId: r.compartment_id,
    baseVersion: r.base_version, status: r.status,
    evidenceTelemetryIds: JSON.parse(r.evidence_telemetry_ids_json),
    rationale: r.rationale, patchOps: JSON.parse(r.patch_ops_json),
    contributorBotIds: JSON.parse(r.contributor_bot_ids_json),
    publishedVersion: r.published_version, createdAtMs: r.created_at_ms, resolvedAtMs: r.resolved_at_ms,
  });
}

/**
 * Ring-1.5 Playbook V2 durable store in `cognition.sqlite` (`<= 320 LOC`).
 * Maintains immutable version rows, CAS proposal approval (`409 PlaybookVersionConflict`), and
 * `playbook_contributing_compartments` for 0-byte Space + multi-contributor Bot Forget without orphan rows.
 */
export class PlaybookV2Store {
  private readonly db: DatabaseSync;
  private readonly nowMs: () => number;

  constructor(opts: { db: DatabaseSync; nowMs?: () => number }) {
    this.db = opts.db;
    this.nowMs = opts.nowMs ?? (() => Date.now());
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS playbooks (
        id TEXT PRIMARY KEY,
        space_id TEXT NOT NULL,
        compartment_id TEXT NOT NULL,
        slug TEXT NOT NULL,
        version INTEGER NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('draft','published','archived')),
        name TEXT NOT NULL,
        description TEXT NOT NULL,
        definition_json TEXT NOT NULL,
        contributor_bot_ids_json TEXT NOT NULL DEFAULT '[]',
        created_at_ms INTEGER NOT NULL,
        updated_at_ms INTEGER NOT NULL,
        UNIQUE(space_id, slug, version)
      );
      CREATE INDEX IF NOT EXISTS idx_playbooks_space_slug ON playbooks(space_id, slug, version DESC);
      CREATE INDEX IF NOT EXISTS idx_playbooks_cmp ON playbooks(compartment_id);

      CREATE TABLE IF NOT EXISTS playbook_runs (
        id TEXT PRIMARY KEY,
        playbook_id TEXT NOT NULL,
        playbook_version INTEGER NOT NULL,
        space_id TEXT NOT NULL,
        compartment_id TEXT NOT NULL,
        plan_run_id TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('running','awaiting_signoff','completed','failed')),
        inputs_digest_sha256 TEXT NOT NULL,
        human_active_ms INTEGER NOT NULL DEFAULT 0,
        intervention_count INTEGER NOT NULL DEFAULT 0,
        telemetry_events_json TEXT NOT NULL DEFAULT '[]',
        acceptance_results_json TEXT NOT NULL DEFAULT '[]',
        deliverable_summary TEXT NOT NULL DEFAULT '',
        output_ref_json TEXT NOT NULL DEFAULT '{}',
        contributor_bot_ids_json TEXT NOT NULL DEFAULT '[]',
        created_at_ms INTEGER NOT NULL,
        completed_at_ms INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_playbook_runs_pb ON playbook_runs(playbook_id, created_at_ms DESC);
      CREATE INDEX IF NOT EXISTS idx_playbook_runs_cmp ON playbook_runs(compartment_id);

      CREATE TABLE IF NOT EXISTS playbook_evolution_proposals (
        id TEXT PRIMARY KEY,
        playbook_id TEXT NOT NULL,
        space_id TEXT NOT NULL,
        compartment_id TEXT NOT NULL,
        base_version INTEGER NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('pending','approved','rejected','superseded')),
        evidence_telemetry_ids_json TEXT NOT NULL,
        rationale TEXT NOT NULL,
        patch_ops_json TEXT NOT NULL,
        contributor_bot_ids_json TEXT NOT NULL DEFAULT '[]',
        published_version INTEGER,
        created_at_ms INTEGER NOT NULL,
        resolved_at_ms INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_playbook_props_pb ON playbook_evolution_proposals(playbook_id, status);

      CREATE TABLE IF NOT EXISTS playbook_contributing_compartments (
        entity_kind TEXT NOT NULL CHECK(entity_kind IN ('playbook','run','proposal')),
        entity_id TEXT NOT NULL,
        compartment_id TEXT NOT NULL,
        bot_id TEXT,
        PRIMARY KEY (entity_kind, entity_id, compartment_id)
      );
      CREATE INDEX IF NOT EXISTS idx_pb_contrib_cmp ON playbook_contributing_compartments(compartment_id);
      CREATE INDEX IF NOT EXISTS idx_pb_contrib_bot ON playbook_contributing_compartments(bot_id);
    `);
  }

  private runInTx<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const out = fn();
      this.db.exec("COMMIT");
      return out;
    } catch (err) {
      try { this.db.exec("ROLLBACK"); } catch { /* ignore */ }
      throw err;
    }
  }

  private recordProvenanceInTx(
    entityKind: "playbook" | "run" | "proposal",
    entityId: string,
    spaceCompartmentId: string,
    botIds: readonly string[],
    botCompartments?: ReadonlyMap<string, string>,
  ): void {
    const ins = this.db.prepare(
      `INSERT OR IGNORE INTO playbook_contributing_compartments(entity_kind, entity_id, compartment_id, bot_id)
       VALUES (?, ?, ?, ?)`,
    );
    ins.run(entityKind, entityId, spaceCompartmentId, null);
    for (const botId of new Set(botIds)) {
      const botCmp = botCompartments?.get(botId) ?? `bot:${botId}`;
      ins.run(entityKind, entityId, botCmp, botId);
    }
  }

  private insertPlaybookInTx(pb: PlaybookDefinitionV2, botCompartments?: ReadonlyMap<string, string>): PlaybookDefinitionV2 {
    this.db
      .prepare(
        `INSERT INTO playbooks(
           id, space_id, compartment_id, slug, version, status, name, description,
           definition_json, contributor_bot_ids_json, created_at_ms, updated_at_ms
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        pb.id, pb.spaceId, pb.compartmentId, pb.slug, pb.version, pb.status, pb.name, pb.description,
        JSON.stringify(pb), JSON.stringify(pb.contributorBotIds), pb.createdAtMs, pb.updatedAtMs,
      );
    this.recordProvenanceInTx("playbook", pb.id, pb.compartmentId, pb.contributorBotIds, botCompartments);
    return pb;
  }

  createPlaybook(params: {
    spaceId: string;
    compartmentId: string;
    input: CreatePlaybookV2Input;
    botCompartments?: ReadonlyMap<string, string>;
  }): PlaybookDefinitionV2 {
    const parsed = CreatePlaybookV2InputSchema.parse(params.input);
    const now = this.nowMs();
    const id = parsed.id ?? `pbv2_${crypto.randomBytes(8).toString("hex")}`;
    return this.runInTx(() => {
      const maxRow = this.db
        .prepare(`SELECT MAX(version) AS mv FROM playbooks WHERE space_id = ? AND slug = ?`)
        .get(params.spaceId, parsed.slug) as { mv: number | null };
      const version = Number(maxRow?.mv ?? 0) + 1;
      const contributors =
        parsed.status === "draft"
          ? [...new Set(parsed.contributorBotIds)]
          : [
              ...new Set([
                ...parsed.contributorBotIds,
                ...parsed.steps.map((s) => s.botId).filter((b): b is string => Boolean(b)),
              ]),
            ];
      const pb = PlaybookDefinitionV2Schema.parse({
        id,
        spaceId: params.spaceId,
        compartmentId: params.compartmentId,
        slug: parsed.slug,
        version,
        status: parsed.status,
        name: parsed.name,
        description: parsed.description,
        inputs: parsed.inputs,
        steps: parsed.steps,
        acceptancePredicates: parsed.acceptancePredicates,
        replanHints: parsed.replanHints,
        contributorBotIds: contributors,
        createdAtMs: now,
        updatedAtMs: now,
      });
      return this.insertPlaybookInTx(pb, params.botCompartments);
    });
  }

  savePlaybookSnapshot(pb: PlaybookDefinitionV2, botCompartments?: ReadonlyMap<string, string>): PlaybookDefinitionV2 {
    const valid = PlaybookDefinitionV2Schema.parse(pb);
    return this.runInTx(() => this.insertPlaybookInTx(valid, botCompartments));
  }

  listPlaybooks(spaceId: string, opts?: { allVersions?: boolean }): PlaybookDefinitionV2[] {
    const rows = this.db
      .prepare(`SELECT definition_json FROM playbooks WHERE space_id = ? ORDER BY slug ASC, version DESC`)
      .all(spaceId) as unknown as PlaybookRow[];
    const all = rows.map((r) => PlaybookDefinitionV2Schema.parse(JSON.parse(r.definition_json)));
    if (opts?.allVersions) return all;
    const latestBySlug = new Map<string, PlaybookDefinitionV2>();
    for (const pb of all) {
      if (!latestBySlug.has(pb.slug)) latestBySlug.set(pb.slug, pb);
    }
    return [...latestBySlug.values()];
  }

  getPlaybook(id: string): PlaybookDefinitionV2 | null {
    const row = this.db.prepare(`SELECT definition_json FROM playbooks WHERE id = ?`).get(id) as PlaybookRow | undefined;
    return row ? PlaybookDefinitionV2Schema.parse(JSON.parse(row.definition_json)) : null;
  }

  getLatestPlaybookBySlug(spaceId: string, slug: string): PlaybookDefinitionV2 | null {
    const row = this.db
      .prepare(`SELECT definition_json FROM playbooks WHERE space_id = ? AND slug = ? ORDER BY version DESC LIMIT 1`)
      .get(spaceId, slug) as PlaybookRow | undefined;
    return row ? PlaybookDefinitionV2Schema.parse(JSON.parse(row.definition_json)) : null;
  }

  recordRun(run: PlaybookRunV2, botCompartments?: ReadonlyMap<string, string>): PlaybookRunV2 {
    const valid = PlaybookRunV2Schema.parse(run);
    return this.runInTx(() => {
      this.db
        .prepare(
          `INSERT INTO playbook_runs(
             id, playbook_id, playbook_version, space_id, compartment_id, plan_run_id, status,
             inputs_digest_sha256, human_active_ms, intervention_count, telemetry_events_json,
             acceptance_results_json, deliverable_summary, output_ref_json, contributor_bot_ids_json,
             created_at_ms, completed_at_ms
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          valid.id, valid.playbookId, valid.playbookVersion, valid.spaceId, valid.compartmentId,
          valid.planRunId, valid.status, valid.inputsDigestSha256, valid.humanActiveMs, valid.interventionCount,
          JSON.stringify(valid.telemetryEvents), JSON.stringify(valid.acceptanceResults),
          valid.deliverableSummary, JSON.stringify(valid.outputRef), JSON.stringify(valid.contributorBotIds),
          valid.createdAtMs, valid.completedAtMs,
        );
      this.recordProvenanceInTx("run", valid.id, valid.compartmentId, valid.contributorBotIds, botCompartments);
      return valid;
    });
  }

  listRuns(playbookIdOrSlug: string, spaceId: string, limit = 30): PlaybookRunV2[] {
    const pb = this.getPlaybook(playbookIdOrSlug) ?? this.getLatestPlaybookBySlug(spaceId, playbookIdOrSlug);
    if (!pb || pb.spaceId !== spaceId) return [];
    const rows = this.db
      .prepare(
        `SELECT r.* FROM playbook_runs r
         JOIN playbooks p ON p.id = r.playbook_id
         WHERE p.space_id = ? AND p.slug = ?
         ORDER BY r.created_at_ms DESC LIMIT ?`,
      )
      .all(spaceId, pb.slug, Math.max(1, Math.min(200, limit))) as unknown as PlaybookRunRow[];
    return rows.map(mapRunRow);
  }

  createProposal(proposal: PlaybookEvolutionProposal, botCompartments?: ReadonlyMap<string, string>): PlaybookEvolutionProposal {
    const valid = PlaybookEvolutionProposalSchema.parse(proposal);
    return this.runInTx(() => {
      this.db
        .prepare(
          `INSERT INTO playbook_evolution_proposals(
             id, playbook_id, space_id, compartment_id, base_version, status, evidence_telemetry_ids_json,
             rationale, patch_ops_json, contributor_bot_ids_json, published_version, created_at_ms, resolved_at_ms
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          valid.id, valid.playbookId, valid.spaceId, valid.compartmentId, valid.baseVersion, valid.status,
          JSON.stringify(valid.evidenceTelemetryIds), valid.rationale, JSON.stringify(valid.patchOps),
          JSON.stringify(valid.contributorBotIds), valid.publishedVersion, valid.createdAtMs, valid.resolvedAtMs,
        );
      this.recordProvenanceInTx("proposal", valid.id, valid.compartmentId, valid.contributorBotIds, botCompartments);
      return valid;
    });
  }

  listProposals(spaceId: string, playbookId?: string): PlaybookEvolutionProposal[] {
    const rows = playbookId
      ? (this.db
          .prepare(`SELECT * FROM playbook_evolution_proposals WHERE space_id = ? AND playbook_id = ? ORDER BY created_at_ms DESC`)
          .all(spaceId, playbookId) as unknown as ProposalRow[])
      : (this.db
          .prepare(`SELECT * FROM playbook_evolution_proposals WHERE space_id = ? ORDER BY created_at_ms DESC`)
          .all(spaceId) as unknown as ProposalRow[]);
    return rows.map(mapProposalRow);
  }

  resolveProposalCas(params: {
    spaceId: string;
    proposalId: string;
    decision: "approve" | "reject";
    botCompartments?: ReadonlyMap<string, string>;
  }): { proposal: PlaybookEvolutionProposal; publishedPlaybook?: PlaybookDefinitionV2 } {
    const now = this.nowMs();
    return this.runInTx(() => {
      const row = this.db
        .prepare(`SELECT * FROM playbook_evolution_proposals WHERE id = ? AND space_id = ?`)
        .get(params.proposalId, params.spaceId) as ProposalRow | undefined;
      if (!row) throw new PlaybookStoreError("PlaybookProposalNotFound", params.proposalId);
      const proposal = mapProposalRow(row);
      if (proposal.status !== "pending") {
        throw new PlaybookVersionConflictError(`Proposal '${proposal.id}' is already '${proposal.status}'`);
      }

      if (params.decision === "reject") {
        this.db
          .prepare(`UPDATE playbook_evolution_proposals SET status = 'rejected', resolved_at_ms = ? WHERE id = ?`)
          .run(now, proposal.id);
        return { proposal: mapProposalRow(this.db.prepare(`SELECT * FROM playbook_evolution_proposals WHERE id = ?`).get(proposal.id) as unknown as ProposalRow) };
      }

      const targetPb = this.getPlaybook(proposal.playbookId);
      if (!targetPb || targetPb.spaceId !== params.spaceId) {
        throw new PlaybookStoreError("PlaybookNotFound", proposal.playbookId);
      }
      const latest = this.getLatestPlaybookBySlug(params.spaceId, targetPb.slug);
      if (!latest || latest.version !== proposal.baseVersion) {
        throw new PlaybookVersionConflictError(
          `Expected baseVersion=${proposal.baseVersion}, current latest version is ${latest?.version ?? 0}`,
        );
      }

      const nextPb = applyPlaybookPatchOps({
        base: latest,
        patchOps: proposal.patchOps,
        newId: `pbv2_${crypto.randomBytes(8).toString("hex")}`,
        nowMs: now,
        extraContributorBotIds: proposal.contributorBotIds,
      });
      this.insertPlaybookInTx(nextPb, params.botCompartments);

      this.db
        .prepare(`UPDATE playbook_evolution_proposals SET status = 'approved', published_version = ?, resolved_at_ms = ? WHERE id = ?`)
        .run(nextPb.version, now, proposal.id);
      this.db
        .prepare(
          `UPDATE playbook_evolution_proposals
           SET status = 'superseded', resolved_at_ms = ?
           WHERE space_id = ? AND status = 'pending' AND id != ?
             AND playbook_id IN (SELECT id FROM playbooks WHERE space_id = ? AND slug = ?)`,
        )
        .run(now, params.spaceId, proposal.id, params.spaceId, latest.slug);

      const updatedProp = mapProposalRow(
        this.db.prepare(`SELECT * FROM playbook_evolution_proposals WHERE id = ?`).get(proposal.id) as unknown as ProposalRow,
      );
      return { proposal: updatedProp, publishedPlaybook: nextPb };
    });
  }

  getRun(runId: string, spaceId: string): PlaybookRunV2 | null {
    const row = this.db
      .prepare(`SELECT * FROM playbook_runs WHERE id = ? AND space_id = ?`)
      .get(runId, spaceId) as PlaybookRunRow | undefined;
    return row ? mapRunRow(row) : null;
  }

  recordRunSignoff(params: {
    runId: string;
    spaceId: string;
    approvedPredicateIds: readonly string[];
  }): PlaybookRunV2 {
    const now = this.nowMs();
    return this.runInTx(() => {
      const row = this.db
        .prepare(`SELECT * FROM playbook_runs WHERE id = ? AND space_id = ?`)
        .get(params.runId, params.spaceId) as PlaybookRunRow | undefined;
      if (!row) throw new PlaybookStoreError("PlaybookRunNotFound", params.runId);
      const run = mapRunRow(row);
      if (run.status !== "awaiting_signoff") {
        throw new PlaybookVersionConflictError(`Run '${run.id}' is '${run.status}', not 'awaiting_signoff'`);
      }
      const pb = this.getPlaybook(run.playbookId);
      const requiredById = new Map((pb?.acceptancePredicates ?? []).map((p) => [p.id, p.required]));
      const approvedSet = new Set(params.approvedPredicateIds);
      const nextResults = run.acceptanceResults.map((ar) =>
        ar.kind === "human_signoff" && approvedSet.has(ar.predicateId)
          ? { ...ar, passed: true, score: 1, detail: "Human signoff recorded", evaluatedAtMs: now }
          : ar,
      );
      const stillAwaiting = nextResults.some(
        (ar) => ar.kind === "human_signoff" && !ar.passed && (requiredById.get(ar.predicateId) ?? true),
      );
      const requiredFailed = nextResults.some(
        (ar) => ar.kind !== "human_signoff" && !ar.passed && (requiredById.get(ar.predicateId) ?? true),
      );
      const nextStatus: PlaybookRunV2["status"] = stillAwaiting ? "awaiting_signoff" : requiredFailed ? "failed" : "completed";
      const completedAtMs = nextStatus === "awaiting_signoff" ? null : now;
      this.db
        .prepare(`UPDATE playbook_runs SET status = ?, acceptance_results_json = ?, completed_at_ms = ? WHERE id = ?`)
        .run(nextStatus, JSON.stringify(nextResults), completedAtMs, run.id);
      return mapRunRow(this.db.prepare(`SELECT * FROM playbook_runs WHERE id = ?`).get(run.id) as unknown as PlaybookRunRow);
    });
  }

  private collectImpactedIds(compartmentId: string, botId?: string): { pbIds: Set<string>; runIds: Set<string>; propIds: Set<string> } {
    const linked = (
      botId
        ? this.db
            .prepare(`SELECT DISTINCT entity_kind, entity_id FROM playbook_contributing_compartments WHERE compartment_id = ? OR bot_id = ?`)
            .all(compartmentId, botId)
        : this.db
            .prepare(`SELECT DISTINCT entity_kind, entity_id FROM playbook_contributing_compartments WHERE compartment_id = ?`)
            .all(compartmentId)
    ) as Array<{ entity_kind: "playbook" | "run" | "proposal"; entity_id: string }>;

    const pbIds = new Set<string>(
      (this.db.prepare(`SELECT id FROM playbooks WHERE compartment_id = ?`).all(compartmentId) as Array<{ id: string }>).map((r) => r.id),
    );
    const runIds = new Set<string>(
      (this.db.prepare(`SELECT id FROM playbook_runs WHERE compartment_id = ?`).all(compartmentId) as Array<{ id: string }>).map((r) => r.id),
    );
    const propIds = new Set<string>(
      (this.db.prepare(`SELECT id FROM playbook_evolution_proposals WHERE compartment_id = ?`).all(compartmentId) as Array<{ id: string }>).map((r) => r.id),
    );
    if (botId) {
      for (const r of this.db
        .prepare(`SELECT id FROM playbooks WHERE EXISTS (SELECT 1 FROM json_each(contributor_bot_ids_json) WHERE value = ?) OR (status != 'draft' AND EXISTS (SELECT 1 FROM json_each(json_extract(definition_json, '$.steps')) WHERE json_extract(value, '$.botId') = ?))`)
        .all(botId, botId) as Array<{ id: string }>) pbIds.add(r.id);
      for (const r of this.db
        .prepare(`SELECT id FROM playbook_runs WHERE EXISTS (SELECT 1 FROM json_each(contributor_bot_ids_json) WHERE value = ?)`)
        .all(botId) as Array<{ id: string }>) runIds.add(r.id);
      for (const r of this.db
        .prepare(`SELECT id FROM playbook_evolution_proposals WHERE EXISTS (SELECT 1 FROM json_each(contributor_bot_ids_json) WHERE value = ?)`)
        .all(botId) as Array<{ id: string }>) propIds.add(r.id);
    }
    for (const row of linked) {
      if (row.entity_kind === "playbook") pbIds.add(row.entity_id);
      else if (row.entity_kind === "run") runIds.add(row.entity_id);
      else if (row.entity_kind === "proposal") propIds.add(row.entity_id);
    }
    for (const pbId of pbIds) {
      for (const r of this.db.prepare(`SELECT id FROM playbook_runs WHERE playbook_id = ?`).all(pbId) as Array<{ id: string }>) runIds.add(r.id);
      for (const p of this.db.prepare(`SELECT id FROM playbook_evolution_proposals WHERE playbook_id = ?`).all(pbId) as Array<{ id: string }>) propIds.add(p.id);
    }
    return { pbIds, runIds, propIds };
  }

  listImpactedIsolatedRunIds(compartmentId: string, opts?: { botId?: string }): string[] {
    const { runIds } = this.collectImpactedIds(compartmentId, opts?.botId);
    const isoIds = new Set<string>();
    for (const id of runIds) {
      const row = this.db.prepare(`SELECT acceptance_results_json FROM playbook_runs WHERE id = ?`).get(id) as
        | { acceptance_results_json: string }
        | undefined;
      if (!row) continue;
      for (const ar of JSON.parse(row.acceptance_results_json) as Array<{ isolatedRunId?: string | null }>) {
        if (ar.isolatedRunId) isoIds.add(ar.isolatedRunId);
      }
    }
    return [...isoIds];
  }

  /**
   * Atomic 0-byte Forget for Space OR Bot compartments (`Plan §5.1`, closes R3-09).
   * Deletes all impacted playbooks/runs/proposals AND ALL provenance rows for every deleted entity
   * (including surviving co-contributors' rows -> 0 orphan provenance rows), and strips forgotten botId
   * bindings from untouched Space-only drafts.
   */
  purgeCompartment(
    compartmentId: string,
    opts?: { botId?: string; inExistingTx?: boolean },
  ): { deletedPlaybooks: number; deletedRuns: number; deletedProposals: number; deletedProvenanceRows: number; deletedEntityIds: string[]; deletedIsolatedRunIds: string[] } {
    const exec = () => {
      const { pbIds, runIds, propIds } = this.collectImpactedIds(compartmentId, opts?.botId);
      const deletedIsolatedRunIds = this.listImpactedIsolatedRunIds(compartmentId, opts);

      let deletedPlaybooks = 0;
      let deletedRuns = 0;
      let deletedProposals = 0;
      let deletedProvenanceRows = 0;
      const linkedPlanRunIds = new Set<string>();

      const delProv = this.db.prepare(`DELETE FROM playbook_contributing_compartments WHERE entity_kind = ? AND entity_id = ?`);
      for (const id of runIds) {
        const pr = this.db.prepare(`SELECT plan_run_id FROM playbook_runs WHERE id = ?`).get(id) as { plan_run_id: string | null } | undefined;
        if (pr?.plan_run_id) linkedPlanRunIds.add(pr.plan_run_id);
        deletedRuns += Number(this.db.prepare(`DELETE FROM playbook_runs WHERE id = ?`).run(id).changes);
        deletedProvenanceRows += Number(delProv.run("run", id).changes);
      }
      for (const planRunId of linkedPlanRunIds) {
        try {
          this.db.prepare(`DELETE FROM plan_runs WHERE id = ?`).run(planRunId);
        } catch {
          // plan_runs table may not exist in isolated unit-test DBs without PlanStore
        }
      }
      for (const id of propIds) {
        deletedProposals += Number(this.db.prepare(`DELETE FROM playbook_evolution_proposals WHERE id = ?`).run(id).changes);
        deletedProvenanceRows += Number(delProv.run("proposal", id).changes);
      }
      for (const id of pbIds) {
        deletedPlaybooks += Number(this.db.prepare(`DELETE FROM playbooks WHERE id = ?`).run(id).changes);
        deletedProvenanceRows += Number(delProv.run("playbook", id).changes);
      }
      // Clean any remaining dangling provenance rows referencing compartmentId or botId directly
      deletedProvenanceRows += Number(
        (opts?.botId
          ? this.db.prepare(`DELETE FROM playbook_contributing_compartments WHERE compartment_id = ? OR bot_id = ?`).run(compartmentId, opts.botId)
          : this.db.prepare(`DELETE FROM playbook_contributing_compartments WHERE compartment_id = ?`).run(compartmentId)
        ).changes,
      );

      // Strip forgotten botId bindings from untouched Space-only playbook drafts
      if (opts?.botId) {
        const drafts = this.db.prepare(`SELECT id, definition_json FROM playbooks WHERE status = 'draft'`).all() as Array<{ id: string; definition_json: string }>;
        for (const d of drafts) {
          const parsed = PlaybookDefinitionV2Schema.parse(JSON.parse(d.definition_json));
          const hadBot = parsed.contributorBotIds.includes(opts.botId) || parsed.steps.some((s) => s.botId === opts.botId);
          if (!hadBot) continue;
          const cleaned: PlaybookDefinitionV2 = {
            ...parsed,
            contributorBotIds: parsed.contributorBotIds.filter((b) => b !== opts.botId),
            steps: parsed.steps.map((s) => (s.botId === opts.botId ? { ...s, botId: null } : s)),
          };
          this.db
            .prepare(`UPDATE playbooks SET definition_json = ?, contributor_bot_ids_json = ? WHERE id = ?`)
            .run(JSON.stringify(cleaned), JSON.stringify(cleaned.contributorBotIds), d.id);
        }
      }
      return {
        deletedPlaybooks,
        deletedRuns,
        deletedProposals,
        deletedProvenanceRows,
        deletedEntityIds: [...pbIds, ...runIds, ...propIds, ...linkedPlanRunIds],
        deletedIsolatedRunIds,
      };
    };
    return opts?.inExistingTx ? exec() : this.runInTx(exec);
  }
}
