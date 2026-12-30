import type { DatabaseSync } from "node:sqlite";
import {
  SeamsActiveRevisionSchema,
  SeamsEvolutionProposalSchema,
  SeamsTargetControlStateSchema,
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
    status TEXT NOT NULL CHECK (status IN ('active','superseded','rolled_back','archived')),
    revision_json TEXT NOT NULL, contributor_bot_ids_json TEXT NOT NULL DEFAULT '[]',
    created_at_ms INTEGER NOT NULL, updated_at_ms INTEGER NOT NULL,
    UNIQUE (space_id, target_id, revision)
  );
  CREATE INDEX IF NOT EXISTS idx_seams_revs_active ON seams_active_revisions(space_id, target_id, status, revision DESC);
  CREATE INDEX IF NOT EXISTS idx_seams_revs_cmp ON seams_active_revisions(compartment_id);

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
  const needsContribUpgrade = Boolean(existingContrib?.sql && !existingContrib.sql.includes("'shadow_record'"));
  if (!needsContribUpgrade) {
    db.exec(SEAMS_SCHEMA_DDL);
    return;
  }
  db.exec("SAVEPOINT migrate_seams_contrib_v2");
  try {
    db.exec(`ALTER TABLE seams_contributing_compartments RENAME TO _seams_contributing_compartments_v1;`);
    db.exec(SEAMS_SCHEMA_DDL);
    db.exec(`
      INSERT OR IGNORE INTO seams_contributing_compartments
      SELECT * FROM _seams_contributing_compartments_v1;
      DROP TABLE _seams_contributing_compartments_v1;
    `);
    db.exec("RELEASE SAVEPOINT migrate_seams_contrib_v2");
  } catch (err) {
    try {
      db.exec("ROLLBACK TO SAVEPOINT migrate_seams_contrib_v2");
      db.exec("RELEASE SAVEPOINT migrate_seams_contrib_v2");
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
  const impactedTargets = new Map<string, { spaceId: string; targetId: string; compartmentId: string }>();
  const delProv = db.prepare(`DELETE FROM seams_contributing_compartments WHERE entity_kind = ? AND entity_id = ?`);

  for (const id of propIds) {
    const pmeta = db
      .prepare(`SELECT space_id, compartment_id, proposal_json FROM seams_evolution_proposals WHERE id = ?`)
      .get(id) as { space_id: string; compartment_id: string; proposal_json: string } | undefined;
    if (pmeta) {
      try {
        const parsedProp = JSON.parse(pmeta.proposal_json) as { patches?: Array<{ targetId?: string }> };
        for (const p of parsedProp.patches ?? []) {
          if (typeof p?.targetId === "string" && p.targetId.length > 0) {
            impactedTargets.set(`${pmeta.space_id}\0${p.targetId}`, {
              spaceId: pmeta.space_id,
              targetId: p.targetId,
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
      .prepare(`SELECT space_id, target_id, compartment_id FROM seams_active_revisions WHERE id = ?`)
      .get(id) as { space_id: string; target_id: string; compartment_id: string } | undefined;
    if (meta) {
      impactedTargets.set(`${meta.space_id}\0${meta.target_id}`, {
        spaceId: meta.space_id,
        targetId: meta.target_id,
        compartmentId: meta.compartment_id,
      });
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
  let deletedTargetStates = Number(db.prepare(`DELETE FROM seams_target_states WHERE compartment_id = ?`).run(compartmentId).changes);
  purgeDerivedArtifactSupportEdgesInTx(db, compartmentId);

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

    const revSupport = evaluateArtifactMemorySupportInDb(db, {
      artifactKind: "seams_revision",
      artifactSpaceId: spaceId,
    });
    const supersededRows = db
      .prepare(`SELECT id, revision, revision_json FROM seams_active_revisions WHERE space_id = ? AND target_id = ? AND status = 'superseded' ORDER BY revision DESC`)
      .all(spaceId, targetId) as Array<{ id: string; revision: number; revision_json: string }>;
    const survivor = supersededRows.find((r) => !revSupport.get(r.id)?.hasBrokenGroup);
    if (!survivor) {
      deletedTargetStates += Number(
        db.prepare(`DELETE FROM seams_target_states WHERE space_id = ? AND target_id = ?`).run(spaceId, targetId).changes,
      );
      delProv.run("target_state", `${spaceId}\0${targetId}`);
    } else {
      const parsed = SeamsActiveRevisionSchema.parse({ ...JSON.parse(survivor.revision_json), status: "active" });
      params.updateRevision({ ...parsed, status: "active", updatedAtMs: nowMs });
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

  return {
    deletedProposals,
    deletedRevisions,
    deletedTargetStates,
    deletedShadowRecords,
    deletedEntityIds: [...propIds, ...revIds, ...shadowIds],
  };
}

/**
 * Reconciles retracted memory support edges across pending/verified proposals and active revisions,
 * rejecting unsupported proposals and restoring the latest clean `superseded` revision (skipping `rolled_back`).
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

  for (const active of params.listActiveRevisions(spaceId)) {
    if (!revSupport.get(active.id)?.hasBrokenGroup) continue;
    params.updateRevision({ ...active, status: "archived", updatedAtMs: now });

    const history = params.listRevisionHistory(spaceId, active.targetId);
    let cleanFallback: SeamsActiveRevision | null = null;
    for (const cand of history) {
      if (cand.revision >= active.revision || cand.status !== "superseded") continue;
      if (revSupport.get(cand.id)?.hasBrokenGroup) {
        params.updateRevision({ ...cand, status: "archived", updatedAtMs: now });
        continue;
      }
      cleanFallback = params.updateRevision({ ...cand, status: "active", updatedAtMs: now });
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
