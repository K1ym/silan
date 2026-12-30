import type { DatabaseSync } from "node:sqlite";
import {
  SeamsActiveRevisionSchema,
  SeamsEvolutionProposalSchema,
  SeamsTargetControlStateSchema,
  type S2SoftHarnessPolicy,
  type SeamsActiveRevision,
  type SeamsAtomicTargetKind,
  type SeamsEvolutionProposal,
  type SeamsFailureAttributionInput,
  type SeamsScopeProbeResult,
  type SeamsTargetControlState,
} from "../../contracts/src/index.ts";
import {
  deleteArtifactMemorySupportEdgesInDb,
  evaluateArtifactMemorySupportInDb,
  purgeDerivedArtifactSupportEdgesInTx,
  validateSameSpaceSupportingMemoriesInDb,
  type DerivedMemorySupportRef,
} from "./derived-artifact-provenance.ts";
import { analyzeSeamsCandidateConflicts } from "./seams-governance.ts";
import {
  DEFAULT_SEAMS_MAX_INITIAL_TARGETS,
  extractTargetKindFromId,
  probeSeamsEditableScope,
  type SeamsTargetValidationIssue,
} from "./seams-scope-probe.ts";

export interface ProposalRow {
  id: string;
  space_id: string;
  compartment_id: string;
  proposal_json: string;
  created_at_ms: number;
}

export interface RevisionRow {
  id: string;
  space_id: string;
  compartment_id: string;
  target_id: string;
  revision: number;
  status: string;
  revision_json: string;
}

export interface TargetStateRow {
  space_id: string;
  compartment_id: string;
  target_id: string;
  state_json: string;
}

export interface RevisionTelemetryRow {
  space_id: string;
  target_id: string;
  revision: number;
  compartment_id: string;
  applied_turns: number;
  consecutive_unapplied_turns: number;
  last_applied_at_ms: number | null;
  total_input_tokens: number;
  total_output_tokens: number;
  baseline_input_tokens_avg: number;
  baseline_output_tokens_avg: number;
  user_override_count: number;
  consecutive_override_count: number;
  positive_outcome_count: number;
  last_turn_overridden: number;
  pinned_by_human: number;
  updated_at_ms: number;
}

export interface ScopeProbeLeaseRow {
  id: string;
  space_id: string;
  compartment_id: string;
  authority_epoch: number | null;
  stagnation_threshold: number;
  attribution_json: string;
  probe_json: string;
  consumed_by_proposal_id: string | null;
  created_at_ms: number;
  expires_at_ms: number;
}

export interface PersistedScopeProbeLease {
  readonly id: string;
  readonly spaceId: string;
  readonly compartmentId: string;
  readonly authorityEpoch: number | null;
  readonly stagnationThreshold: number;
  readonly attribution: SeamsFailureAttributionInput;
  readonly probe: SeamsScopeProbeResult;
  readonly consumedByProposalId: string | null;
  readonly createdAtMs: number;
  readonly expiresAtMs: number;
}

export const SEAMS_SCHEMA_DDL = `
  CREATE TABLE IF NOT EXISTS seams_target_states (
    space_id TEXT NOT NULL, target_id TEXT NOT NULL, compartment_id TEXT NOT NULL,
    state_json TEXT NOT NULL, updated_at_ms INTEGER NOT NULL,
    PRIMARY KEY (space_id, target_id)
  );
  CREATE INDEX IF NOT EXISTS idx_seams_target_cmp ON seams_target_states(compartment_id);

  CREATE TABLE IF NOT EXISTS seams_scope_probes (
    id TEXT PRIMARY KEY,
    space_id TEXT NOT NULL,
    compartment_id TEXT NOT NULL,
    authority_epoch INTEGER,
    stagnation_threshold INTEGER NOT NULL DEFAULT 2,
    attribution_json TEXT NOT NULL,
    probe_json TEXT NOT NULL,
    consumed_by_proposal_id TEXT,
    created_at_ms INTEGER NOT NULL,
    expires_at_ms INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_seams_probes_space ON seams_scope_probes(space_id, created_at_ms DESC);
  CREATE INDEX IF NOT EXISTS idx_seams_probes_cmp ON seams_scope_probes(compartment_id);

  CREATE TABLE IF NOT EXISTS seams_evolution_proposals (
    id TEXT PRIMARY KEY, space_id TEXT NOT NULL, compartment_id TEXT NOT NULL,
    status TEXT NOT NULL, proposal_json TEXT NOT NULL,
    contributor_bot_ids_json TEXT NOT NULL DEFAULT '[]',
    created_at_ms INTEGER NOT NULL, updated_at_ms INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_seams_props_space ON seams_evolution_proposals(space_id, created_at_ms DESC);
  CREATE INDEX IF NOT EXISTS idx_seams_props_cmp ON seams_evolution_proposals(compartment_id);

  CREATE TABLE IF NOT EXISTS seams_active_revisions (
    id TEXT PRIMARY KEY, space_id TEXT NOT NULL, compartment_id TEXT NOT NULL,
    target_id TEXT NOT NULL, revision INTEGER NOT NULL, proposal_id TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('active','superseded','rolled_back','archived','retired')),
    revision_json TEXT NOT NULL, contributor_bot_ids_json TEXT NOT NULL DEFAULT '[]',
    created_at_ms INTEGER NOT NULL, updated_at_ms INTEGER NOT NULL,
    UNIQUE (space_id, target_id, revision)
  );
  CREATE INDEX IF NOT EXISTS idx_seams_revs_active ON seams_active_revisions(space_id, target_id, status, revision DESC);
  CREATE INDEX IF NOT EXISTS idx_seams_revs_cmp ON seams_active_revisions(compartment_id);

  CREATE TABLE IF NOT EXISTS seams_revision_telemetry (
    space_id TEXT NOT NULL,
    target_id TEXT NOT NULL,
    revision INTEGER NOT NULL,
    compartment_id TEXT NOT NULL,
    applied_turns INTEGER NOT NULL DEFAULT 0,
    consecutive_unapplied_turns INTEGER NOT NULL DEFAULT 0,
    last_applied_at_ms INTEGER,
    total_input_tokens INTEGER NOT NULL DEFAULT 0,
    total_output_tokens INTEGER NOT NULL DEFAULT 0,
    baseline_input_tokens_avg REAL NOT NULL DEFAULT 0,
    baseline_output_tokens_avg REAL NOT NULL DEFAULT 0,
    user_override_count INTEGER NOT NULL DEFAULT 0,
    consecutive_override_count INTEGER NOT NULL DEFAULT 0,
    positive_outcome_count INTEGER NOT NULL DEFAULT 0,
    last_turn_overridden INTEGER NOT NULL DEFAULT 0,
    pinned_by_human INTEGER NOT NULL DEFAULT 0,
    updated_at_ms INTEGER NOT NULL,
    PRIMARY KEY (space_id, target_id, revision)
  );
  CREATE INDEX IF NOT EXISTS idx_seams_rev_telemetry_cmp ON seams_revision_telemetry(compartment_id);

  CREATE TABLE IF NOT EXISTS seams_shadow_records (
    shadow_record_id TEXT PRIMARY KEY,
    space_id TEXT NOT NULL,
    compartment_id TEXT NOT NULL,
    proposal_id TEXT,
    contributor_bot_ids_json TEXT NOT NULL DEFAULT '[]',
    created_at_ms INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_seams_shadow_cmp ON seams_shadow_records(compartment_id);
  CREATE INDEX IF NOT EXISTS idx_seams_shadow_prop ON seams_shadow_records(proposal_id);

  CREATE TABLE IF NOT EXISTS seams_contributing_compartments (
    entity_kind TEXT NOT NULL CHECK (entity_kind IN ('proposal','revision','target_state','scope_probe','shadow_record')),
    entity_id TEXT NOT NULL, compartment_id TEXT NOT NULL, bot_id TEXT,
    PRIMARY KEY (entity_kind, entity_id, compartment_id)
  );
  CREATE INDEX IF NOT EXISTS idx_seams_contrib_cmp ON seams_contributing_compartments(compartment_id);
  CREATE INDEX IF NOT EXISTS idx_seams_contrib_bot ON seams_contributing_compartments(bot_id);
`;

export function initSeamsDatabaseSchema(db: DatabaseSync): void {
  const existingContrib = db
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'seams_contributing_compartments'`)
    .get() as { sql?: string } | undefined;
  const existingRevs = db
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'seams_active_revisions'`)
    .get() as { sql?: string } | undefined;
  const needsContribUpgrade = Boolean(existingContrib?.sql && !existingContrib.sql.includes("'shadow_record'"));
  const needsRevsUpgrade = Boolean(existingRevs?.sql && !existingRevs.sql.includes("'retired'"));
  if (!needsContribUpgrade && !needsRevsUpgrade) {
    db.exec(SEAMS_SCHEMA_DDL);
    return;
  }
  db.exec("SAVEPOINT migrate_seams_schema_v3");
  try {
    if (needsContribUpgrade) {
      db.exec(`DROP INDEX IF EXISTS idx_seams_contrib_cmp; DROP INDEX IF EXISTS idx_seams_contrib_bot;`);
      db.exec(`ALTER TABLE seams_contributing_compartments RENAME TO _seams_contributing_compartments_v1;`);
    }
    if (needsRevsUpgrade) {
      db.exec(`DROP INDEX IF EXISTS idx_seams_revs_active; DROP INDEX IF EXISTS idx_seams_revs_cmp;`);
      db.exec(`ALTER TABLE seams_active_revisions RENAME TO _seams_active_revisions_v2;`);
    }
    db.exec(SEAMS_SCHEMA_DDL);
    if (needsContribUpgrade) {
      db.exec(`
        INSERT OR IGNORE INTO seams_contributing_compartments
        SELECT * FROM _seams_contributing_compartments_v1;
        DROP TABLE _seams_contributing_compartments_v1;
      `);
    }
    if (needsRevsUpgrade) {
      db.exec(`
        INSERT OR IGNORE INTO seams_active_revisions
        SELECT * FROM _seams_active_revisions_v2;
        DROP TABLE _seams_active_revisions_v2;
      `);
    }
    db.exec("RELEASE SAVEPOINT migrate_seams_schema_v3");
  } catch (err) {
    try {
      db.exec("ROLLBACK TO SAVEPOINT migrate_seams_schema_v3");
      db.exec("RELEASE SAVEPOINT migrate_seams_schema_v3");
    } catch { /* ignore */ }
    throw err;
  }
}

export function makeTargetState(params: {
  spaceId: string;
  compartmentId: string;
  targetId: string;
  targetKind?: SeamsAtomicTargetKind;
  mode: SeamsTargetControlState["mode"];
  activeRevision: number;
  stagnationCount?: number;
  frozenAtMs?: number | null;
  frozenByProposalId?: string | null;
  cooldownUntilMs?: number | null;
  cooldownReason?: string | null;
  unfrozenByTargetId?: string | null;
  updatedAtMs: number;
}): SeamsTargetControlState {
  return {
    spaceId: params.spaceId,
    compartmentId: params.compartmentId,
    targetId: params.targetId,
    targetKind: params.targetKind ?? extractTargetKindFromId(params.targetId),
    mode: params.mode,
    activeRevision: params.activeRevision,
    stagnationCount: params.stagnationCount ?? 0,
    frozenAtMs: params.frozenAtMs ?? null,
    frozenByProposalId: params.frozenByProposalId ?? null,
    cooldownUntilMs: params.cooldownUntilMs ?? null,
    cooldownReason: params.cooldownReason ?? null,
    unfrozenByTargetId: params.unfrozenByTargetId ?? null,
    updatedAtMs: params.updatedAtMs,
  };
}

/**
 * Atomic 0-byte Forget helper for Space OR contributor Bot compartments.
 * Preserves surviving Space-owned `active` revisions when a contributor Bot only authored older
 * `superseded`/`rolled_back` revisions, scrubs Bot proposal/cooldown references from `seams_target_states`,
 * and purges all linked `seams_shadow_records` + `seams_scope_probes` + support edges.
 */
export function purgeSeamsCompartmentInTx(params: {
  readonly db: DatabaseSync;
  readonly compartmentId: string;
  readonly botId?: string;
  readonly nowMs: number;
  readonly upsertTargetState: (state: SeamsTargetControlState) => SeamsTargetControlState;
  readonly updateRevision: (rev: SeamsActiveRevision) => SeamsActiveRevision;
}): {
  readonly deletedProposals: number;
  readonly deletedRevisions: number;
  readonly deletedTargetStates: number;
  readonly deletedShadowRecords: number;
  readonly deletedEntityIds: string[];
} {
  const { db, compartmentId, botId, nowMs } = params;
  const linked = (
    botId
      ? db
          .prepare(`SELECT DISTINCT entity_kind, entity_id FROM seams_contributing_compartments WHERE compartment_id = ? OR bot_id = ?`)
          .all(compartmentId, botId)
      : db
          .prepare(`SELECT DISTINCT entity_kind, entity_id FROM seams_contributing_compartments WHERE compartment_id = ?`)
          .all(compartmentId)
  ) as Array<{ entity_kind: string; entity_id: string }>;

  const propIds = new Set<string>(
    (db.prepare(`SELECT id FROM seams_evolution_proposals WHERE compartment_id = ?`).all(compartmentId) as Array<{ id: string }>).map((r) => r.id),
  );
  const revIds = new Set<string>(
    (db.prepare(`SELECT id FROM seams_active_revisions WHERE compartment_id = ?`).all(compartmentId) as Array<{ id: string }>).map((r) => r.id),
  );
  const shadowIds = new Set<string>(
    (db.prepare(`SELECT shadow_record_id FROM seams_shadow_records WHERE compartment_id = ?`).all(compartmentId) as Array<{ shadow_record_id: string }>).map(
      (r) => r.shadow_record_id,
    ),
  );

  if (botId) {
    for (const r of db
      .prepare(`SELECT id FROM seams_evolution_proposals WHERE EXISTS (SELECT 1 FROM json_each(contributor_bot_ids_json) WHERE value = ?)`)
      .all(botId) as Array<{ id: string }>) propIds.add(r.id);
    for (const r of db
      .prepare(`SELECT id FROM seams_active_revisions WHERE EXISTS (SELECT 1 FROM json_each(contributor_bot_ids_json) WHERE value = ?)`)
      .all(botId) as Array<{ id: string }>) revIds.add(r.id);
    for (const r of db
      .prepare(`SELECT shadow_record_id FROM seams_shadow_records WHERE EXISTS (SELECT 1 FROM json_each(contributor_bot_ids_json) WHERE value = ?)`)
      .all(botId) as Array<{ shadow_record_id: string }>) shadowIds.add(r.shadow_record_id);
  }
  for (const row of linked) {
    if (row.entity_kind === "proposal") propIds.add(row.entity_id);
    else if (row.entity_kind === "revision") revIds.add(row.entity_id);
    else if (row.entity_kind === "shadow_record") shadowIds.add(row.entity_id);
  }
  if (propIds.size > 0) {
    for (const pid of propIds) {
      for (const sr of db.prepare(`SELECT shadow_record_id FROM seams_shadow_records WHERE proposal_id = ?`).all(pid) as Array<{ shadow_record_id: string }>) {
        shadowIds.add(sr.shadow_record_id);
      }
    }
  }

  let deletedProposals = 0;
  let deletedRevisions = 0;
  let deletedShadowRecords = 0;
  let deletedTelemetry = 0;
  const impactedTargets = new Map<string, { spaceId: string; targetId: string; compartmentId: string }>();
  const deletedActiveRevByTarget = new Map<string, number>();
  const deletedActiveProposalIds = new Set<string>();
  const supersededByDeletedPropRevIds = new Set<string>();
  const delProv = db.prepare(`DELETE FROM seams_contributing_compartments WHERE entity_kind = ? AND entity_id = ?`);
  const delRevTelemetry = db.prepare(
    `DELETE FROM seams_revision_telemetry WHERE space_id = ? AND target_id = ? AND revision = ?`,
  );

  for (const id of propIds) {
    const pmeta = db
      .prepare(`SELECT space_id, compartment_id, proposal_json FROM seams_evolution_proposals WHERE id = ?`)
      .get(id) as { space_id: string; compartment_id: string; proposal_json: string } | undefined;
    if (pmeta) {
      try {
        const parsedProp = JSON.parse(pmeta.proposal_json) as {
          patches?: Array<{ targetId?: string }>;
          supersedesTargetIds?: string[];
        };
        for (const p of parsedProp.patches ?? []) {
          if (typeof p?.targetId === "string" && p.targetId.length > 0) {
            impactedTargets.set(`${pmeta.space_id}\0${p.targetId}`, {
              spaceId: pmeta.space_id,
              targetId: p.targetId,
              compartmentId: pmeta.compartment_id,
            });
          }
        }
        for (const supTid of parsedProp.supersedesTargetIds ?? []) {
          if (typeof supTid === "string" && supTid.length > 0) {
            impactedTargets.set(`${pmeta.space_id}\0${supTid}`, {
              spaceId: pmeta.space_id,
              targetId: supTid,
              compartmentId: pmeta.compartment_id,
            });
          }
        }
      } catch { /* ignore malformed legacy json */ }
    }
    deleteArtifactMemorySupportEdgesInDb(db, "seams_proposal", id);
    deletedProposals += Number(db.prepare(`DELETE FROM seams_evolution_proposals WHERE id = ?`).run(id).changes);
    db.prepare(`DELETE FROM seams_scope_probes WHERE consumed_by_proposal_id = ?`).run(id);
    delProv.run("proposal", id);
  }
  for (const id of revIds) {
    const meta = db
      .prepare(`SELECT space_id, target_id, revision, status, compartment_id, proposal_id FROM seams_active_revisions WHERE id = ?`)
      .get(id) as
      | { space_id: string; target_id: string; revision: number; status: string; compartment_id: string; proposal_id: string }
      | undefined;
    if (meta) {
      const targetKey = `${meta.space_id}\0${meta.target_id}`;
      impactedTargets.set(targetKey, {
        spaceId: meta.space_id,
        targetId: meta.target_id,
        compartmentId: meta.compartment_id,
      });
      if (meta.status === "active") {
        deletedActiveRevByTarget.set(targetKey, Math.max(deletedActiveRevByTarget.get(targetKey) ?? 0, meta.revision));
        if (meta.proposal_id) deletedActiveProposalIds.add(meta.proposal_id);
      }
      deletedTelemetry += Number(delRevTelemetry.run(meta.space_id, meta.target_id, meta.revision).changes);
    }
    deleteArtifactMemorySupportEdgesInDb(db, "seams_revision", id);
    deletedRevisions += Number(db.prepare(`DELETE FROM seams_active_revisions WHERE id = ?`).run(id).changes);
    delProv.run("revision", id);
  }
  for (const sid of shadowIds) {
    deletedShadowRecords += Number(db.prepare(`DELETE FROM seams_shadow_records WHERE shadow_record_id = ?`).run(sid).changes);
    delProv.run("shadow_record", sid);
  }

  db.prepare(`DELETE FROM seams_scope_probes WHERE compartment_id = ?`).run(compartmentId);
  deletedTelemetry += Number(db.prepare(`DELETE FROM seams_revision_telemetry WHERE compartment_id = ?`).run(compartmentId).changes);
  let deletedTargetStates = Number(db.prepare(`DELETE FROM seams_target_states WHERE compartment_id = ?`).run(compartmentId).changes);
  purgeDerivedArtifactSupportEdgesInTx(db, compartmentId);

  // Scrub any surviving `seams_active_revisions` row referencing a deleted Bot `supersededByProposalId`!
  // Always null the reference for 0-byte Forget, but only treat it as causal active displacement if the deleted proposal actually had an active revision.
  if (propIds.size > 0) {
    const remainingRevs = db.prepare(`SELECT * FROM seams_active_revisions`).all() as unknown as RevisionRow[];
    for (const row of remainingRevs) {
      const parsedRev = SeamsActiveRevisionSchema.parse({ ...JSON.parse(row.revision_json), status: row.status });
      if (parsedRev.supersededByProposalId && propIds.has(parsedRev.supersededByProposalId)) {
        const wasActiveDisplacer = deletedActiveProposalIds.has(parsedRev.supersededByProposalId);
        params.updateRevision({
          ...parsedRev,
          supersededByProposalId: null,
          updatedAtMs: nowMs,
        });
        if (wasActiveDisplacer) {
          supersededByDeletedPropRevIds.add(parsedRev.id);
          impactedTargets.set(`${parsedRev.spaceId}\0${parsedRev.targetId}`, {
            spaceId: parsedRev.spaceId,
            targetId: parsedRev.targetId,
            compartmentId: parsedRev.compartmentId,
          });
        }
      }
    }
  }

  // Scrub any surviving `seams_target_states` row referencing a deleted Bot proposal (e.g. cooldownReason / frozenByProposalId)!
  if (propIds.size > 0) {
    const remainingStates = db.prepare(`SELECT * FROM seams_target_states`).all() as unknown as TargetStateRow[];
    for (const row of remainingStates) {
      const st = SeamsTargetControlStateSchema.parse(JSON.parse(row.state_json));
      const mentionsDeletedProp =
        (st.frozenByProposalId !== null && propIds.has(st.frozenByProposalId)) ||
        (st.cooldownReason !== null && [...propIds].some((pid) => st.cooldownReason!.includes(pid)));
      if (!mentionsDeletedProp) continue;
      impactedTargets.set(`${st.spaceId}\0${st.targetId}`, {
        spaceId: st.spaceId,
        targetId: st.targetId,
        compartmentId: st.compartmentId,
      });
    }
  }

  // Reconcile impacted surviving Space targets WITHOUT clobbering an already-active Space-owned revision!
  for (const { spaceId, targetId, compartmentId: spCmp } of impactedTargets.values()) {
    if (spCmp === compartmentId) continue;
    const stillActiveRow = db
      .prepare(`SELECT id, status, revision_json FROM seams_active_revisions WHERE space_id = ? AND target_id = ? AND status = 'active' ORDER BY revision DESC LIMIT 1`)
      .get(spaceId, targetId) as { id: string; status: string; revision_json: string } | undefined;
    if (stillActiveRow) {
      const parsedActive = SeamsActiveRevisionSchema.parse({ ...JSON.parse(stillActiveRow.revision_json), status: "active" });
      params.upsertTargetState(
        makeTargetState({
          spaceId,
          compartmentId: spCmp,
          targetId,
          targetKind: parsedActive.targetKind,
          mode: "frozen",
          activeRevision: parsedActive.revision,
          frozenAtMs: nowMs,
          frozenByProposalId: propIds.has(parsedActive.proposalId) ? null : parsedActive.proposalId,
          updatedAtMs: nowMs,
        }),
      );
      continue;
    }

    const targetKey = `${spaceId}\0${targetId}`;
    const deletedActiveRev = deletedActiveRevByTarget.get(targetKey);
    const maxSurvivingRow = db
      .prepare(`SELECT MAX(revision) AS mv FROM seams_active_revisions WHERE space_id = ? AND target_id = ?`)
      .get(spaceId, targetId) as { mv: number | null };
    const maxSurvivingRevision = Number(maxSurvivingRow?.mv ?? 0);
    const existingStateRow = db
      .prepare(`SELECT state_json FROM seams_target_states WHERE space_id = ? AND target_id = ?`)
      .get(spaceId, targetId) as { state_json: string } | undefined;
    const existingSt = existingStateRow ? SeamsTargetControlStateSchema.parse(JSON.parse(existingStateRow.state_json)) : null;
    const mentionsDeletedBotProp = Boolean(
      existingSt &&
        ((existingSt.frozenByProposalId !== null && propIds.has(existingSt.frozenByProposalId)) ||
          (existingSt.cooldownReason !== null && [...propIds].some((pid) => existingSt.cooldownReason!.includes(pid)))),
    );
    const inSurvivingSpaceCooldown = Boolean(
      existingSt &&
        !mentionsDeletedBotProp &&
        existingSt.mode === "cooldown" &&
        existingSt.cooldownUntilMs !== null &&
        nowMs < existingSt.cooldownUntilMs,
    );

    const revSupport = evaluateArtifactMemorySupportInDb(db, {
      artifactKind: "seams_revision",
      artifactSpaceId: spaceId,
    });
    const supersededRows = db
      .prepare(`SELECT id, revision, revision_json FROM seams_active_revisions WHERE space_id = ? AND target_id = ? AND status = 'superseded' ORDER BY revision DESC`)
      .all(spaceId, targetId) as Array<{ id: string; revision: number; revision_json: string }>;
    const currentSpaceActives = (
      db
        .prepare(`SELECT * FROM seams_active_revisions WHERE space_id = ? AND status = 'active'`)
        .all(spaceId) as unknown as RevisionRow[]
    ).map((r) => SeamsActiveRevisionSchema.parse({ ...JSON.parse(r.revision_json), status: r.status }));

    // H4: Only restore a `superseded` revision when it was genuinely displaced by a deleted Bot active revision
    // or a deleted Bot `supersededByProposalId`, has NO newer surviving revision, is not in cooldown, and is conflict-free!
    const survivor = supersededRows.find((r) => {
      const displacedByDeletedBot =
        supersededByDeletedPropRevIds.has(r.id) || (deletedActiveRev !== undefined && r.revision < deletedActiveRev);
      if (!displacedByDeletedBot) return false;
      if (maxSurvivingRevision > r.revision) return false;
      if (inSurvivingSpaceCooldown) return false;
      if (revSupport.get(r.id)?.hasBrokenGroup) return false;
      const candRev = SeamsActiveRevisionSchema.parse({ ...JSON.parse(r.revision_json), status: "superseded" });
      if (isSupersededByStillActiveProposalInDb(db, spaceId, candRev)) return false;
      return !analyzeSeamsCandidateConflicts({
        candidatePatches: [candRev.patch],
        candidateReuseScope: candRev.reuseScope,
        activeRevisions: currentSpaceActives,
      }).blocking;
    });
    if (!survivor) {
      if (maxSurvivingRevision === 0) {
        deletedTargetStates += Number(
          db.prepare(`DELETE FROM seams_target_states WHERE space_id = ? AND target_id = ?`).run(spaceId, targetId).changes,
        );
        delProv.run("target_state", targetKey);
      } else if (existingSt && (mentionsDeletedBotProp || deletedActiveRev !== undefined)) {
        params.upsertTargetState(
          makeTargetState({
            spaceId,
            compartmentId: spCmp,
            targetId,
            targetKind: existingSt.targetKind,
            mode: "editable",
            activeRevision: 0,
            stagnationCount: 0,
            updatedAtMs: nowMs,
          }),
        );
      }
    } else {
      const parsed = SeamsActiveRevisionSchema.parse({
        ...JSON.parse(survivor.revision_json),
        status: "active",
        supersededByProposalId: null,
      });
      params.updateRevision({ ...parsed, status: "active", supersededByProposalId: null, updatedAtMs: nowMs });
      params.upsertTargetState(
        makeTargetState({
          spaceId,
          compartmentId: spCmp,
          targetId,
          targetKind: parsed.targetKind,
          mode: "frozen",
          activeRevision: parsed.revision,
          frozenAtMs: nowMs,
          frozenByProposalId: propIds.has(parsed.proposalId) ? null : parsed.proposalId,
          updatedAtMs: nowMs,
        }),
      );
    }
  }

  if (botId) {
    db.prepare(`DELETE FROM seams_contributing_compartments WHERE compartment_id = ? OR bot_id = ?`).run(compartmentId, botId);
  } else {
    db.prepare(`DELETE FROM seams_contributing_compartments WHERE compartment_id = ?`).run(compartmentId);
  }

  void deletedTelemetry;
  return {
    deletedProposals,
    deletedRevisions,
    deletedTargetStates,
    deletedShadowRecords,
    deletedEntityIds: [...propIds, ...revIds, ...shadowIds],
  };
}

/** Returns true when `rev.supersededByProposalId` still owns at least one `active` revision in `spaceId`. */
export function isSupersededByStillActiveProposalInDb(
  db: DatabaseSync,
  spaceId: string,
  rev: SeamsActiveRevision,
): boolean {
  if (!rev.supersededByProposalId) return false;
  return Boolean(
    db
      .prepare(
        `SELECT 1 FROM seams_active_revisions WHERE space_id = ? AND proposal_id = ? AND status = 'active' LIMIT 1`,
      )
      .get(spaceId, rev.supersededByProposalId),
  );
}

/**
 * Restores cross-target peer revisions (`supersededByProposalId === pid`) when a superseding proposal `pid`
 * no longer has ANY active revision (due to rollback or supporting-memory retraction), provided the peer
 * revision is still the latest revision of its target, its `supportingMemoryIds` remain valid, and restoring it causes zero blocking conflicts.
 */
export function restoreCrossTargetSupersededRevisionsInTx(params: {
  readonly db: DatabaseSync;
  readonly spaceId: string;
  readonly deactivatedProposalIds: readonly string[];
  readonly strictCompartmentIds?: ReadonlySet<string>;
  readonly maxActiveCharsCeiling?: number;
  readonly basePolicy?: S2SoftHarnessPolicy;
  readonly nowMs: number;
  readonly listActiveRevisions: (spaceId: string) => SeamsActiveRevision[];
  readonly getTargetStateMap: (spaceId: string) => Map<string, SeamsTargetControlState>;
  readonly updateRevision: (rev: SeamsActiveRevision) => SeamsActiveRevision;
  readonly upsertTargetState: (state: SeamsTargetControlState) => SeamsTargetControlState;
}): Array<{ targetId: string; fromRevision: number; toRevision: number }> {
  const uniqueProposalIds = [...new Set(params.deactivatedProposalIds.filter((id) => id.length > 0))];
  if (uniqueProposalIds.length === 0) return [];

  const revSupport = evaluateArtifactMemorySupportInDb(params.db, {
    artifactKind: "seams_revision",
    artifactSpaceId: params.spaceId,
    strictCompartmentIds: params.strictCompartmentIds,
  });

  const restored: Array<{ targetId: string; fromRevision: number; toRevision: number }> = [];
  for (const pid of uniqueProposalIds) {
    const stillActiveForProposal = params.db
      .prepare(`SELECT 1 FROM seams_active_revisions WHERE space_id = ? AND proposal_id = ? AND status = 'active' LIMIT 1`)
      .get(params.spaceId, pid);
    if (stillActiveForProposal) continue;

    const supersededRows = params.db
      .prepare(`SELECT * FROM seams_active_revisions WHERE space_id = ? AND status = 'superseded' ORDER BY revision DESC`)
      .all(params.spaceId) as unknown as RevisionRow[];

    for (const row of supersededRows) {
      const peerRev = SeamsActiveRevisionSchema.parse({ ...JSON.parse(row.revision_json), status: row.status });
      if (peerRev.supersededByProposalId !== pid) continue;

      if (revSupport.get(peerRev.id)?.hasBrokenGroup) {
        params.updateRevision({
          ...peerRev,
          status: "archived",
          supersededByProposalId: null,
          updatedAtMs: params.nowMs,
        });
        continue;
      }

      // H2: Never resurrect an older `r1` if a newer revision (`r2`) was ever created on `peerRev.targetId`
      const maxPeerRow = params.db
        .prepare(`SELECT MAX(revision) AS mv FROM seams_active_revisions WHERE space_id = ? AND target_id = ?`)
        .get(params.spaceId, peerRev.targetId) as { mv: number | null };
      if (Number(maxPeerRow?.mv ?? 0) > peerRev.revision) {
        params.updateRevision({ ...peerRev, supersededByProposalId: null, updatedAtMs: params.nowMs });
        continue;
      }

      const liveActives = params.listActiveRevisions(params.spaceId);
      if (liveActives.some((r) => r.targetId === peerRev.targetId)) {
        params.updateRevision({ ...peerRev, supersededByProposalId: null, updatedAtMs: params.nowMs });
        continue;
      }

      const st = params.getTargetStateMap(params.spaceId).get(peerRev.targetId);
      if (st?.mode === "cooldown" && st.cooldownUntilMs !== null && params.nowMs < st.cooldownUntilMs) {
        params.updateRevision({ ...peerRev, supersededByProposalId: null, updatedAtMs: params.nowMs });
        continue;
      }

      const conflictCheck = analyzeSeamsCandidateConflicts({
        candidatePatches: [peerRev.patch],
        candidateReuseScope: peerRev.reuseScope,
        activeRevisions: liveActives,
        maxActiveCharsCeiling: params.maxActiveCharsCeiling,
        basePolicy: params.basePolicy,
      });
      if (conflictCheck.blocking) {
        params.updateRevision({ ...peerRev, supersededByProposalId: null, updatedAtMs: params.nowMs });
        continue;
      }

      params.updateRevision({
        ...peerRev,
        status: "active",
        supersededByProposalId: null,
        updatedAtMs: params.nowMs,
      });
      params.upsertTargetState(
        makeTargetState({
          spaceId: params.spaceId,
          compartmentId: peerRev.compartmentId,
          targetId: peerRev.targetId,
          targetKind: peerRev.targetKind,
          mode: "frozen",
          activeRevision: peerRev.revision,
          frozenAtMs: params.nowMs,
          frozenByProposalId: peerRev.proposalId,
          updatedAtMs: params.nowMs,
        }),
      );
      restored.push({ targetId: peerRev.targetId, fromRevision: 0, toRevision: peerRev.revision });
    }
  }
  return restored;
}

/**
 * Reconciles retracted memory support edges across pending/verified proposals and active revisions,
 * rejecting unsupported proposals, restoring the latest clean same-target `superseded` revision,
 * and atomically restoring cross-target `supersededByProposalId` peer revisions whose memory support remains valid.
 */
export function reconcileRetractedSeamsEvidenceInTx(params: {
  readonly db: DatabaseSync;
  readonly spaceId: string;
  readonly strictCompartmentIds?: ReadonlySet<string>;
  readonly nowMs: number;
  readonly listProposals: (spaceId: string) => SeamsEvolutionProposal[];
  readonly saveProposal: (proposal: SeamsEvolutionProposal) => SeamsEvolutionProposal;
  readonly listActiveRevisions: (spaceId: string) => SeamsActiveRevision[];
  readonly listRevisionHistory: (spaceId: string, targetId: string) => SeamsActiveRevision[];
  readonly getTargetStateMap: (spaceId: string) => Map<string, SeamsTargetControlState>;
  readonly updateRevision: (rev: SeamsActiveRevision) => SeamsActiveRevision;
  readonly upsertTargetState: (state: SeamsTargetControlState) => SeamsTargetControlState;
}): {
  readonly rejectedProposalIds: string[];
  readonly rolledBackTargets: Array<{ targetId: string; fromRevision: number; toRevision: number }>;
} {
  const { db, spaceId, strictCompartmentIds, nowMs: now } = params;
  const propSupport = evaluateArtifactMemorySupportInDb(db, {
    artifactKind: "seams_proposal",
    artifactSpaceId: spaceId,
    strictCompartmentIds,
  });
  const rejectedProposalIds: string[] = [];
  for (const prop of params.listProposals(spaceId)) {
    if (prop.status !== "pending_verification" && prop.status !== "verified_ready") continue;
    if (!propSupport.get(prop.id)?.hasBrokenGroup) continue;
    params.saveProposal({ ...prop, status: "rejected", updatedAtMs: now, resolvedAtMs: now });
    rejectedProposalIds.push(prop.id);
  }

  const revSupport = evaluateArtifactMemorySupportInDb(db, {
    artifactKind: "seams_revision",
    artifactSpaceId: spaceId,
    strictCompartmentIds,
  });
  const rolledBackTargets: Array<{ targetId: string; fromRevision: number; toRevision: number }> = [];
  const deactivatedProposalIds: string[] = [];

  for (const active of params.listActiveRevisions(spaceId)) {
    if (!revSupport.get(active.id)?.hasBrokenGroup) continue;
    params.updateRevision({ ...active, status: "archived", supersededByProposalId: null, updatedAtMs: now });
    deactivatedProposalIds.push(active.proposalId);

    const history = params.listRevisionHistory(spaceId, active.targetId);
    const liveRemainingActives = params.listActiveRevisions(spaceId);
    let cleanFallback: SeamsActiveRevision | null = null;
    for (const cand of history) {
      if (cand.revision >= active.revision || cand.status !== "superseded") continue;
      if (revSupport.get(cand.id)?.hasBrokenGroup) {
        params.updateRevision({ ...cand, status: "archived", supersededByProposalId: null, updatedAtMs: now });
        continue;
      }
      if (isSupersededByStillActiveProposalInDb(db, spaceId, cand)) continue;
      if (
        analyzeSeamsCandidateConflicts({
          candidatePatches: [cand.patch],
          candidateReuseScope: cand.reuseScope,
          activeRevisions: liveRemainingActives,
        }).blocking
      ) {
        continue;
      }
      cleanFallback = params.updateRevision({
        ...cand,
        status: "active",
        supersededByProposalId: null,
        updatedAtMs: now,
      });
      break;
    }

    const nextRev = cleanFallback?.revision ?? 0;
    params.upsertTargetState(
      makeTargetState({
        spaceId,
        compartmentId: active.compartmentId,
        targetId: active.targetId,
        targetKind: active.targetKind,
        mode: cleanFallback ? "frozen" : "editable",
        activeRevision: nextRev,
        frozenAtMs: cleanFallback ? now : null,
        frozenByProposalId: cleanFallback ? cleanFallback.proposalId : null,
        updatedAtMs: now,
      }),
    );
    rolledBackTargets.push({ targetId: active.targetId, fromRevision: active.revision, toRevision: nextRev });
  }

  const restoredPeers = restoreCrossTargetSupersededRevisionsInTx({
    db,
    spaceId,
    deactivatedProposalIds,
    strictCompartmentIds,
    nowMs: now,
    listActiveRevisions: params.listActiveRevisions,
    getTargetStateMap: params.getTargetStateMap,
    updateRevision: params.updateRevision,
    upsertTargetState: params.upsertTargetState,
  });
  rolledBackTargets.push(...restoredPeers);

  // Also archive any non-active (`superseded`, `retired`, `rolled_back`) revisions whose supporting memory group broke
  // BEFORE `pruneDeletedMemorySupportEdgesInDb` prunes deleted memory edge rows, so retracted knowledge can never resurrect!
  const nonActiveRows = db
    .prepare(
      `SELECT * FROM seams_active_revisions
       WHERE space_id = ? AND status IN ('superseded', 'retired', 'rolled_back')`,
    )
    .all(spaceId) as unknown as RevisionRow[];
  for (const row of nonActiveRows) {
    if (!revSupport.get(row.id)?.hasBrokenGroup) continue;
    const parsed = SeamsActiveRevisionSchema.parse({ ...JSON.parse(row.revision_json), status: row.status });
    params.updateRevision({
      ...parsed,
      status: "archived",
      supersededByProposalId: null,
      updatedAtMs: now,
    });
  }

  return { rejectedProposalIds, rolledBackTargets };
}

export function verifySeamsProbeAndSupportingMemoriesInDb(params: {
  readonly db: DatabaseSync;
  readonly spaceId: string;
  readonly compartmentId: string;
  readonly probeId: string | null | undefined;
  readonly requireProbeId?: boolean;
  readonly authorityEpoch?: number | null;
  readonly supportingMemoryIds: readonly string[];
  readonly strictCompartmentIds?: ReadonlySet<string>;
  readonly targetStates: ReadonlyMap<string, SeamsTargetControlState>;
  readonly getScopeProbeLease: (spaceId: string, probeId: string) => PersistedScopeProbeLease | null;
  readonly nowMs: number;
}):
  | {
      readonly ok: true;
      readonly lease: PersistedScopeProbeLease | null;
      readonly editableTargetIds: readonly string[] | undefined;
      readonly authorizedUnfrozen: ReadonlySet<string>;
      readonly maxTargets: number;
      readonly dedupedSupportingMemoryIds: readonly string[];
      readonly supportingMemoryRefs: readonly DerivedMemorySupportRef[];
    }
  | {
      readonly ok: false;
      readonly issues: readonly SeamsTargetValidationIssue[];
    } {
  let lease: PersistedScopeProbeLease | null = null;
  let editableTargetIds: readonly string[] | undefined;
  let authorizedUnfrozen = new Set<string>();
  let maxTargets = DEFAULT_SEAMS_MAX_INITIAL_TARGETS;

  if (params.requireProbeId && !params.probeId) {
    return {
      ok: false,
      issues: [
        {
          index: -1,
          code: "invalid_or_expired_scope_probe",
          message: "Autonomous SEAMS drafting requires a server-minted 'probeId' from POST /seams/probe.",
        },
      ],
    };
  }

  if (params.probeId) {
    lease = params.getScopeProbeLease(params.spaceId, params.probeId);
    if (
      !lease ||
      lease.consumedByProposalId !== null ||
      params.nowMs > lease.expiresAtMs ||
      (params.authorityEpoch !== undefined &&
        params.authorityEpoch !== null &&
        lease.authorityEpoch !== null &&
        lease.authorityEpoch !== params.authorityEpoch)
    ) {
      return {
        ok: false,
        issues: [
          {
            index: -1,
            code: "invalid_or_expired_scope_probe",
            message: `Scope probe '${params.probeId}' is invalid, expired, consumed, or from a stale authorityEpoch.`,
          },
        ],
      };
    }
    const liveReprobe = probeSeamsEditableScope({
      attribution: lease.attribution,
      targetStates: params.targetStates,
      nowMs: params.nowMs,
      stagnationUnfreezeThreshold: lease.stagnationThreshold,
    });
    if (!liveReprobe.actionable) {
      return {
        ok: false,
        issues: [
          {
            index: -1,
            code: "invalid_or_expired_scope_probe",
            message: `Scope probe '${params.probeId}' is no longer actionable (${liveReprobe.reasonCode}).`,
          },
        ],
      };
    }
    const liveEditableSet = new Set(liveReprobe.editableTargetIds);
    editableTargetIds = lease.probe.editableTargetIds.filter((t) => liveEditableSet.has(t));
    if (editableTargetIds.length === 0) {
      return {
        ok: false,
        issues: [
          {
            index: -1,
            code: "invalid_or_expired_scope_probe",
            message: `Scope probe '${params.probeId}' has 0 remaining editable targets.`,
          },
        ],
      };
    }
    const liveUnfrozenSet = new Set(liveReprobe.unfrozenTargetIds);
    authorizedUnfrozen = new Set(lease.probe.unfrozenTargetIds.filter((t) => liveUnfrozenSet.has(t)));
    maxTargets = Math.min(lease.probe.maxEditableTargets, liveReprobe.maxEditableTargets);
  }

  const dedupedSupportingMemoryIds = [...new Set(params.supportingMemoryIds)];
  const memValidation = validateSameSpaceSupportingMemoriesInDb(params.db, {
    spaceId: params.spaceId,
    compartmentId: params.compartmentId,
    memoryIds: dedupedSupportingMemoryIds,
    strictCompartmentIds: params.strictCompartmentIds,
  });
  if (!memValidation.ok) {
    return {
      ok: false,
      issues: [
        {
          index: -1,
          code: "invalid_or_cross_space_supporting_memory",
          message: `Supporting memory ID(s) [${memValidation.invalidMemoryIds.join(", ")}] are not active unsuppressed entries in Space '${params.spaceId}'.`,
        },
      ],
    };
  }

  return {
    ok: true,
    lease,
    editableTargetIds,
    authorizedUnfrozen,
    maxTargets,
    dedupedSupportingMemoryIds,
    supportingMemoryRefs: memValidation.refs,
  };
}
