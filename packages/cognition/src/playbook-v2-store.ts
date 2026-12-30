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
import {
  addArtifactMemorySupportEdgesInDb,
  copyArtifactMemorySupportEdgesInDb,
  deleteArtifactMemorySupportEdgesInDb,
  evaluateArtifactMemorySupportInDb,
  initDerivedArtifactProvenanceSchema,
  purgeDerivedArtifactSupportEdgesInTx,
} from "./derived-artifact-provenance.ts";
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

export class PlaybookShadowGateBlockedError extends Error {
  readonly code = "PlaybookShadowGateBlocked";
  constructor(message: string) {
    super(`PlaybookShadowGateBlocked: ${message}`);
    this.name = "PlaybookShadowGateBlockedError";
  }
}

export interface PlaybookVersionInfo {
  readonly id: string; readonly slug: string; readonly version: number;
  readonly status: PlaybookDefinitionV2["status"]; readonly name: string; readonly isActive: boolean;
  readonly createdAtMs: number; readonly updatedAtMs: number; readonly playbook: PlaybookDefinitionV2;
}

export interface PlaybookRollbackResult {
  readonly slug: string; readonly previousVersion: number; readonly activeVersion: number;
  readonly playbook: PlaybookDefinitionV2; readonly versions: readonly PlaybookVersionInfo[];
}

export interface PlaybookProposalShadowGateRecord {
  readonly proposalId: string; readonly playbookId: string; readonly spaceId: string; readonly compartmentId: string;
  readonly passed: boolean; readonly evidenceLine: string; readonly shadowRecordId: string | null;
  readonly report: Record<string, unknown>; readonly evaluatedAtMs: number;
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
interface ShadowGateRow {
  proposal_id: string; playbook_id: string; space_id: string; compartment_id: string;
  passed: number; evidence_line: string; shadow_record_id: string | null;
  report_json: string; evaluated_at_ms: number;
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
        id TEXT PRIMARY KEY, space_id TEXT NOT NULL, compartment_id TEXT NOT NULL,
        slug TEXT NOT NULL, version INTEGER NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('draft','published','archived')),
        name TEXT NOT NULL, description TEXT NOT NULL, definition_json TEXT NOT NULL,
        contributor_bot_ids_json TEXT NOT NULL DEFAULT '[]',
        created_at_ms INTEGER NOT NULL, updated_at_ms INTEGER NOT NULL,
        UNIQUE(space_id, slug, version)
      );
      CREATE INDEX IF NOT EXISTS idx_playbooks_space_slug ON playbooks(space_id, slug, version DESC);
      CREATE INDEX IF NOT EXISTS idx_playbooks_cmp ON playbooks(compartment_id);

      CREATE TABLE IF NOT EXISTS playbook_runs (
        id TEXT PRIMARY KEY, playbook_id TEXT NOT NULL, playbook_version INTEGER NOT NULL,
        space_id TEXT NOT NULL, compartment_id TEXT NOT NULL, plan_run_id TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('running','awaiting_signoff','completed','failed')),
        inputs_digest_sha256 TEXT NOT NULL, human_active_ms INTEGER NOT NULL DEFAULT 0,
        intervention_count INTEGER NOT NULL DEFAULT 0, telemetry_events_json TEXT NOT NULL DEFAULT '[]',
        acceptance_results_json TEXT NOT NULL DEFAULT '[]', deliverable_summary TEXT NOT NULL DEFAULT '',
        output_ref_json TEXT NOT NULL DEFAULT '{}', contributor_bot_ids_json TEXT NOT NULL DEFAULT '[]',
        created_at_ms INTEGER NOT NULL, completed_at_ms INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_playbook_runs_pb ON playbook_runs(playbook_id, created_at_ms DESC);
      CREATE INDEX IF NOT EXISTS idx_playbook_runs_cmp ON playbook_runs(compartment_id);

      CREATE TABLE IF NOT EXISTS playbook_evolution_proposals (
        id TEXT PRIMARY KEY, playbook_id TEXT NOT NULL, space_id TEXT NOT NULL, compartment_id TEXT NOT NULL,
        base_version INTEGER NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('pending','approved','rejected','superseded')),
        evidence_telemetry_ids_json TEXT NOT NULL, rationale TEXT NOT NULL, patch_ops_json TEXT NOT NULL,
        contributor_bot_ids_json TEXT NOT NULL DEFAULT '[]', published_version INTEGER,
        created_at_ms INTEGER NOT NULL, resolved_at_ms INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_playbook_props_pb ON playbook_evolution_proposals(playbook_id, status);

      CREATE TABLE IF NOT EXISTS playbook_contributing_compartments (
        entity_kind TEXT NOT NULL CHECK(entity_kind IN ('playbook','run','proposal')),
        entity_id TEXT NOT NULL, compartment_id TEXT NOT NULL, bot_id TEXT,
        PRIMARY KEY (entity_kind, entity_id, compartment_id)
      );
      CREATE INDEX IF NOT EXISTS idx_pb_contrib_cmp ON playbook_contributing_compartments(compartment_id);
      CREATE INDEX IF NOT EXISTS idx_pb_contrib_bot ON playbook_contributing_compartments(bot_id);

      CREATE TABLE IF NOT EXISTS playbook_active_versions (
        space_id TEXT NOT NULL, slug TEXT NOT NULL, active_version INTEGER NOT NULL,
        compartment_id TEXT NOT NULL, updated_at_ms INTEGER NOT NULL,
        PRIMARY KEY (space_id, slug)
      );
      CREATE INDEX IF NOT EXISTS idx_pb_active_ver_cmp ON playbook_active_versions(compartment_id);

      CREATE TABLE IF NOT EXISTS playbook_proposal_shadow_gates (
        proposal_id TEXT PRIMARY KEY, playbook_id TEXT NOT NULL, space_id TEXT NOT NULL, compartment_id TEXT NOT NULL,
        passed INTEGER NOT NULL CHECK (passed IN (0, 1)), evidence_line TEXT NOT NULL,
        shadow_record_id TEXT, report_json TEXT NOT NULL, evaluated_at_ms INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_pb_shadow_gate_cmp ON playbook_proposal_shadow_gates(compartment_id);
      CREATE INDEX IF NOT EXISTS idx_pb_shadow_gate_pb ON playbook_proposal_shadow_gates(playbook_id);
    `);
    initDerivedArtifactProvenanceSchema(this.db);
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

  private setActiveVersionInTx(spaceId: string, slug: string, version: number, compartmentId: string, updatedAtMs: number): void {
    this.db
      .prepare(
        `INSERT INTO playbook_active_versions(space_id, slug, active_version, compartment_id, updated_at_ms)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(space_id, slug) DO UPDATE SET
           active_version = excluded.active_version,
           compartment_id = excluded.compartment_id,
           updated_at_ms = excluded.updated_at_ms`,
      )
      .run(spaceId, slug, version, compartmentId, updatedAtMs);
  }

  private getActiveVersionPointer(spaceId: string, slug: string): number | null {
    const row = this.db
      .prepare(`SELECT active_version FROM playbook_active_versions WHERE space_id = ? AND slug = ?`)
      .get(spaceId, slug) as { active_version: number } | undefined;
    return row ? Number(row.active_version) : null;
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
    const hasPointer = this.getActiveVersionPointer(pb.spaceId, pb.slug) !== null;
    if (pb.status === "published" || !hasPointer) {
      this.setActiveVersionInTx(pb.spaceId, pb.slug, pb.version, pb.compartmentId, pb.updatedAtMs);
    }
    return pb;
  }

  createPlaybook(params: {
    spaceId: string;
    compartmentId: string;
    input: CreatePlaybookV2Input;
    botCompartments?: ReadonlyMap<string, string>;
    supportingMemoryIds?: readonly string[];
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
      const inserted = this.insertPlaybookInTx(pb, params.botCompartments);
      if (params.supportingMemoryIds && params.supportingMemoryIds.length > 0) {
        addArtifactMemorySupportEdgesInDb(this.db, {
          artifactKind: "playbook_version",
          artifactId: inserted.id,
          artifactSpaceId: inserted.spaceId,
          artifactCompartmentId: inserted.compartmentId,
          groupId: inserted.id,
          supportingMemoryIds: params.supportingMemoryIds,
          nowMs: now,
        });
      }
      return inserted;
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
    const activeBySlug = new Map<string, number>();
    for (const ptr of this.db
      .prepare(`SELECT slug, active_version FROM playbook_active_versions WHERE space_id = ?`)
      .all(spaceId) as Array<{ slug: string; active_version: number }>) {
      activeBySlug.set(ptr.slug, Number(ptr.active_version));
    }
    const selectedBySlug = new Map<string, PlaybookDefinitionV2>();
    for (const pb of all) {
      const targetVer = activeBySlug.get(pb.slug);
      if (targetVer !== undefined && pb.version === targetVer) {
        selectedBySlug.set(pb.slug, pb);
      } else if (!selectedBySlug.has(pb.slug)) {
        selectedBySlug.set(pb.slug, pb);
      }
    }
    return [...selectedBySlug.values()];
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

  /**
   * Returns the explicitly pinned active version for `(spaceId, slug)` when set,
   * seamlessly falling back to `getLatestPlaybookBySlug` for 100% backward compatibility.
   */
  getActivePlaybookBySlug(spaceId: string, slug: string): PlaybookDefinitionV2 | null {
    const activeVersion = this.getActiveVersionPointer(spaceId, slug);
    if (activeVersion !== null) {
      const row = this.db
        .prepare(`SELECT definition_json FROM playbooks WHERE space_id = ? AND slug = ? AND version = ?`)
        .get(spaceId, slug, activeVersion) as PlaybookRow | undefined;
      if (row) return PlaybookDefinitionV2Schema.parse(JSON.parse(row.definition_json));
    }
    return this.getLatestPlaybookBySlug(spaceId, slug);
  }

  /** Lists all immutable versions for `(spaceId, slug)` newest-first with active-pointer indicator. */
  listPlaybookVersions(spaceId: string, slug: string): PlaybookVersionInfo[] {
    const rows = this.db
      .prepare(`SELECT definition_json FROM playbooks WHERE space_id = ? AND slug = ? ORDER BY version DESC`)
      .all(spaceId, slug) as unknown as PlaybookRow[];
    if (rows.length === 0) return [];
    const all = rows.map((r) => PlaybookDefinitionV2Schema.parse(JSON.parse(r.definition_json)));
    const pointer = this.getActiveVersionPointer(spaceId, slug);
    const effectiveActive =
      pointer !== null && all.some((p) => p.version === pointer) ? pointer : all[0]!.version;
    return all.map((pb) => ({
      id: pb.id,
      slug: pb.slug,
      version: pb.version,
      status: pb.status,
      name: pb.name,
      isActive: pb.version === effectiveActive,
      createdAtMs: pb.createdAtMs,
      updatedAtMs: pb.updatedAtMs,
      playbook: pb,
    }));
  }

  /**
   * Atomically switches the active version pointer for `(spaceId, slug)` back to `targetVersion`
   * (or the immediately preceding historical version when omitted) without deleting any versions or edits.
   */
  rollbackPlaybookVersion(spaceId: string, slug: string, targetVersion?: number): PlaybookRollbackResult {
    const now = this.nowMs();
    return this.runInTx(() => {
      const versions = this.listPlaybookVersions(spaceId, slug);
      if (versions.length === 0) {
        throw new PlaybookStoreError("PlaybookNotFound", slug);
      }
      const currentActive = versions.find((v) => v.isActive) ?? versions[0]!;
      let resolvedTarget: PlaybookVersionInfo | undefined;
      if (targetVersion !== undefined) {
        resolvedTarget = versions.find((v) => v.version === targetVersion);
        if (!resolvedTarget) {
          throw new PlaybookStoreError("PlaybookVersionNotFound", `${slug}@v${targetVersion}`);
        }
      } else {
        resolvedTarget = versions.find((v) => v.version < currentActive.version);
        if (!resolvedTarget) {
          throw new PlaybookStoreError(
            "PlaybookRollbackUnavailable",
            `Playbook '${slug}' is already at its earliest version (v${currentActive.version})`,
          );
        }
      }
      this.setActiveVersionInTx(
        spaceId,
        slug,
        resolvedTarget.version,
        resolvedTarget.playbook.compartmentId,
        now,
      );
      return {
        slug,
        previousVersion: currentActive.version,
        activeVersion: resolvedTarget.version,
        playbook: resolvedTarget.playbook,
        versions: this.listPlaybookVersions(spaceId, slug),
      };
    });
  }

  recordProposalShadowGate(params: {
    proposalId: string;
    playbookId: string;
    spaceId: string;
    compartmentId: string;
    passed: boolean;
    evidenceLine: string;
    shadowRecordId: string | null;
    report: Record<string, unknown>;
    evaluatedAtMs?: number;
  }): PlaybookProposalShadowGateRecord {
    const evaluatedAtMs = params.evaluatedAtMs ?? this.nowMs();
    this.runInTx(() => {
      this.db
        .prepare(
          `INSERT INTO playbook_proposal_shadow_gates(
             proposal_id, playbook_id, space_id, compartment_id, passed, evidence_line,
             shadow_record_id, report_json, evaluated_at_ms
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(proposal_id) DO UPDATE SET
             passed = excluded.passed,
             evidence_line = excluded.evidence_line,
             shadow_record_id = excluded.shadow_record_id,
             report_json = excluded.report_json,
             evaluated_at_ms = excluded.evaluated_at_ms`,
        )
        .run(
          params.proposalId,
          params.playbookId,
          params.spaceId,
          params.compartmentId,
          params.passed ? 1 : 0,
          params.evidenceLine,
          params.shadowRecordId,
          JSON.stringify(params.report),
          evaluatedAtMs,
        );
    });
    return {
      proposalId: params.proposalId,
      playbookId: params.playbookId,
      spaceId: params.spaceId,
      compartmentId: params.compartmentId,
      passed: params.passed,
      evidenceLine: params.evidenceLine,
      shadowRecordId: params.shadowRecordId,
      report: params.report,
      evaluatedAtMs,
    };
  }

  private mapShadowGateRow(row: ShadowGateRow): PlaybookProposalShadowGateRecord {
    return {
      proposalId: row.proposal_id,
      playbookId: row.playbook_id,
      spaceId: row.space_id,
      compartmentId: row.compartment_id,
      passed: Number(row.passed) === 1,
      evidenceLine: row.evidence_line,
      shadowRecordId: row.shadow_record_id,
      report: JSON.parse(row.report_json) as Record<string, unknown>,
      evaluatedAtMs: row.evaluated_at_ms,
    };
  }

  getProposalShadowGate(proposalId: string, spaceId: string): PlaybookProposalShadowGateRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM playbook_proposal_shadow_gates WHERE proposal_id = ? AND space_id = ?`)
      .get(proposalId, spaceId) as ShadowGateRow | undefined;
    return row ? this.mapShadowGateRow(row) : null;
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
    const pb =
      this.getPlaybook(playbookIdOrSlug) ??
      this.getActivePlaybookBySlug(spaceId, playbookIdOrSlug) ??
      this.getLatestPlaybookBySlug(spaceId, playbookIdOrSlug);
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

  createProposal(
    proposal: PlaybookEvolutionProposal,
    botCompartments?: ReadonlyMap<string, string>,
    opts?: { readonly supportingMemoryIds?: readonly string[] },
  ): PlaybookEvolutionProposal {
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
      if (opts?.supportingMemoryIds && opts.supportingMemoryIds.length > 0) {
        addArtifactMemorySupportEdgesInDb(this.db, {
          artifactKind: "playbook_proposal",
          artifactId: valid.id,
          artifactSpaceId: valid.spaceId,
          artifactCompartmentId: valid.compartmentId,
          groupId: valid.id,
          supportingMemoryIds: opts.supportingMemoryIds,
          nowMs: valid.createdAtMs,
        });
      }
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
      const gateRow = this.db
        .prepare(`SELECT * FROM playbook_proposal_shadow_gates WHERE proposal_id = ? AND space_id = ?`)
        .get(proposal.id, params.spaceId) as ShadowGateRow | undefined;
      if (!gateRow || Number(gateRow.passed) !== 1) {
        throw new PlaybookShadowGateBlockedError(
          gateRow
            ? `Proposal '${proposal.id}' failed shadow regression gate: ${gateRow.evidence_line}`
            : `Proposal '${proposal.id}' lacks a passing shadow regression gate evaluation`,
        );
      }
      const active = this.getActivePlaybookBySlug(params.spaceId, targetPb.slug);
      const latest = this.getLatestPlaybookBySlug(params.spaceId, targetPb.slug);
      if (!active || !latest || active.version !== proposal.baseVersion) {
        throw new PlaybookVersionConflictError(
          `Expected baseVersion=${proposal.baseVersion}, current active version is ${active?.version ?? 0}`,
        );
      }

      const nextPb = applyPlaybookPatchOps({
        base: active,
        patchOps: proposal.patchOps,
        newId: `pbv2_${crypto.randomBytes(8).toString("hex")}`,
        nowMs: now,
        extraContributorBotIds: proposal.contributorBotIds,
        nextVersion: latest.version + 1,
      });
      this.insertPlaybookInTx(nextPb, params.botCompartments);
      copyArtifactMemorySupportEdgesInDb(this.db, {
        fromArtifactKind: "playbook_version",
        fromArtifactId: active.id,
        toArtifactKind: "playbook_version",
        toArtifactId: nextPb.id,
        toSpaceId: nextPb.spaceId,
        toCompartmentId: nextPb.compartmentId,
        nowMs: now,
      });
      copyArtifactMemorySupportEdgesInDb(this.db, {
        fromArtifactKind: "playbook_proposal",
        fromArtifactId: proposal.id,
        toArtifactKind: "playbook_version",
        toArtifactId: nextPb.id,
        toSpaceId: nextPb.spaceId,
        toCompartmentId: nextPb.compartmentId,
        overrideGroupId: proposal.id,
        nowMs: now,
      });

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
        deleteArtifactMemorySupportEdgesInDb(this.db, "playbook_proposal", id);
        this.db.prepare(`DELETE FROM playbook_proposal_shadow_gates WHERE proposal_id = ?`).run(id);
        deletedProposals += Number(this.db.prepare(`DELETE FROM playbook_evolution_proposals WHERE id = ?`).run(id).changes);
        deletedProvenanceRows += Number(delProv.run("proposal", id).changes);
      }
      const affectedSlugs = new Map<string, { spaceId: string; slug: string }>();
      for (const id of pbIds) {
        deleteArtifactMemorySupportEdgesInDb(this.db, "playbook_version", id);
        const meta = this.db
          .prepare(`SELECT space_id, slug FROM playbooks WHERE id = ?`)
          .get(id) as { space_id: string; slug: string } | undefined;
        if (meta) affectedSlugs.set(`${meta.space_id}\u0000${meta.slug}`, { spaceId: meta.space_id, slug: meta.slug });
        this.db.prepare(`DELETE FROM playbook_proposal_shadow_gates WHERE playbook_id = ?`).run(id);
        deletedPlaybooks += Number(this.db.prepare(`DELETE FROM playbooks WHERE id = ?`).run(id).changes);
        deletedProvenanceRows += Number(delProv.run("playbook", id).changes);
      }
      purgeDerivedArtifactSupportEdgesInTx(this.db, compartmentId);
      this.db.prepare(`DELETE FROM playbook_proposal_shadow_gates WHERE compartment_id = ?`).run(compartmentId);
      this.db.prepare(`DELETE FROM playbook_active_versions WHERE compartment_id = ?`).run(compartmentId);
      for (const { spaceId, slug } of affectedSlugs.values()) {
        const survivor = this.db
          .prepare(`SELECT version, compartment_id, updated_at_ms FROM playbooks WHERE space_id = ? AND slug = ? ORDER BY version DESC LIMIT 1`)
          .get(spaceId, slug) as { version: number; compartment_id: string; updated_at_ms: number } | undefined;
        if (!survivor) {
          this.db.prepare(`DELETE FROM playbook_active_versions WHERE space_id = ? AND slug = ?`).run(spaceId, slug);
        } else {
          const curPtr = this.getActiveVersionPointer(spaceId, slug);
          if (curPtr !== null) {
            const ptrExists = this.db
              .prepare(`SELECT 1 AS ok FROM playbooks WHERE space_id = ? AND slug = ? AND version = ?`)
              .get(spaceId, slug, curPtr);
            if (!ptrExists) {
              this.setActiveVersionInTx(spaceId, slug, Number(survivor.version), survivor.compartment_id, Number(survivor.updated_at_ms));
            }
          }
        }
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

  /**
   * Reconciles pending evolution proposals and active published Playbook versions strictly via
   * `derived_artifact_support_edges` (zero prose or rationale string matching), rolling back or
   * archiving only versions whose required memory support group lost all active unsuppressed sources.
   */
  reconcileRetractedMemoryEvidence(params: {
    readonly spaceId: string;
    readonly strictCompartmentIds?: ReadonlySet<string>;
    readonly nowMs?: number;
  }): {
    readonly rejectedProposalIds: string[];
    readonly rolledBackPlaybooks: Array<{ slug: string; fromVersion: number; toVersion: number | null }>;
  } {
    const now = params.nowMs ?? this.nowMs();
    return this.runInTx(() => {
      const propSupport = evaluateArtifactMemorySupportInDb(this.db, {
        artifactKind: "playbook_proposal",
        artifactSpaceId: params.spaceId,
        strictCompartmentIds: params.strictCompartmentIds,
      });
      const rejectedProposalIds: string[] = [];
      const pendingProps = this.db
        .prepare(`SELECT id FROM playbook_evolution_proposals WHERE space_id = ? AND status = 'pending'`)
        .all(params.spaceId) as Array<{ id: string }>;

      for (const prop of pendingProps) {
        if (!propSupport.get(prop.id)?.hasBrokenGroup) continue;
        this.db
          .prepare(`UPDATE playbook_evolution_proposals SET status = 'rejected', resolved_at_ms = ? WHERE id = ?`)
          .run(now, prop.id);
        rejectedProposalIds.push(prop.id);
      }

      const verSupport = evaluateArtifactMemorySupportInDb(this.db, {
        artifactKind: "playbook_version",
        artifactSpaceId: params.spaceId,
        strictCompartmentIds: params.strictCompartmentIds,
      });
      const rolledBackPlaybooks: Array<{ slug: string; fromVersion: number; toVersion: number | null }> = [];
      const activePtrs = this.db
        .prepare(`SELECT slug, active_version, compartment_id FROM playbook_active_versions WHERE space_id = ?`)
        .all(params.spaceId) as Array<{ slug: string; active_version: number; compartment_id: string }>;

      for (const ptr of activePtrs) {
        const activeRow = this.db
          .prepare(`SELECT id, status, definition_json FROM playbooks WHERE space_id = ? AND slug = ? AND version = ?`)
          .get(params.spaceId, ptr.slug, ptr.active_version) as
          | { id: string; status: string; definition_json: string }
          | undefined;
        if (!activeRow || activeRow.status === "archived" || !verSupport.get(activeRow.id)?.hasBrokenGroup) continue;

        const priorRows = this.db
          .prepare(
            `SELECT id, version, definition_json FROM playbooks
             WHERE space_id = ? AND slug = ? AND version < ? AND status = 'published'
             ORDER BY version DESC`,
          )
          .all(params.spaceId, ptr.slug, ptr.active_version) as Array<{ id: string; version: number; definition_json: string }>;

        let cleanFallback: { id: string; version: number } | undefined;
        for (const r of priorRows) {
          if (verSupport.get(r.id)?.hasBrokenGroup) {
            const parsedBroken = PlaybookDefinitionV2Schema.parse(JSON.parse(r.definition_json));
            this.db
              .prepare(`UPDATE playbooks SET status = 'archived', definition_json = ?, updated_at_ms = ? WHERE id = ?`)
              .run(JSON.stringify({ ...parsedBroken, status: "archived", updatedAtMs: now }), now, r.id);
            continue;
          }
          cleanFallback = r;
          break;
        }

        const parsedActive = PlaybookDefinitionV2Schema.parse(JSON.parse(activeRow.definition_json));
        this.db
          .prepare(`UPDATE playbooks SET status = 'archived', definition_json = ?, updated_at_ms = ? WHERE id = ?`)
          .run(JSON.stringify({ ...parsedActive, status: "archived", updatedAtMs: now }), now, activeRow.id);

        if (cleanFallback) {
          this.setActiveVersionInTx(params.spaceId, ptr.slug, Number(cleanFallback.version), ptr.compartment_id, now);
          rolledBackPlaybooks.push({ slug: ptr.slug, fromVersion: Number(ptr.active_version), toVersion: Number(cleanFallback.version) });
        } else {
          rolledBackPlaybooks.push({ slug: ptr.slug, fromVersion: Number(ptr.active_version), toVersion: null });
        }
      }

      return { rejectedProposalIds, rolledBackPlaybooks };
    });
  }
}
