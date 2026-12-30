import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  SeamsActiveRevisionSchema,
  SeamsEvolutionProposalSchema,
  SeamsFailureAttributionInputSchema,
  SeamsScopeProbeResultSchema,
  SeamsTargetControlStateSchema,
  SeamsThreeTaskReplayReportSchema,
  type S2PromptBundle,
  type S2SoftHarnessPolicy,
  type SeamsActiveRevision,
  type SeamsEvolutionProposal,
  type SeamsFailureAttributionInput,
  type SeamsScopeProbeResult,
  type SeamsTargetControlState,
  type SeamsThreeTaskReplayReport,
} from "../../contracts/src/index.ts";
import {
  addArtifactMemorySupportEdgesInDb,
  copyArtifactMemorySupportEdgesInDb,
  evaluateArtifactMemorySupportInDb,
  initDerivedArtifactProvenanceSchema,
  validateSameSpaceSupportingMemoriesInDb,
} from "./derived-artifact-provenance.ts";
import {
  DEFAULT_SEAMS_COOLDOWN_MS,
  DEFAULT_SEAMS_MAX_INITIAL_TARGETS,
  DEFAULT_SEAMS_PROBE_LEASE_TTL_MS,
  DEFAULT_SEAMS_STAGNATION_UNFREEZE_THRESHOLD,
  isValidSeamsTargetId,
  matchesSeamsReuseScope,
  materializeSeamsPatchesInMemory,
  probeSeamsEditableScope,
  validateSeamsAtomicTargetPatches,
  type MaterializedSeamsOverlay,
  type SeamsTargetValidationIssue,
} from "./seams-scope-probe.ts";
import {
  initSeamsDatabaseSchema,
  makeTargetState,
  purgeSeamsCompartmentInTx,
  reconcileRetractedSeamsEvidenceInTx,
  type PersistedScopeProbeLease,
  type ProposalRow,
  type RevisionRow,
  type ScopeProbeLeaseRow,
  type TargetStateRow,
} from "./seams-store-schema.ts";

export class SeamsStoreError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(`${code}: ${message}`);
    this.code = code;
    this.name = "SeamsStoreError";
  }
}

export class SeamsReplayGateBlockedError extends Error {
  readonly code = "SeamsReplayGateBlocked";
  constructor(message: string) {
    super(`SeamsReplayGateBlocked: ${message}`);
    this.name = "SeamsReplayGateBlockedError";
  }
}

/**
 * Ring-1.5 SEAMS + CLS-RSI Durable Evolution Store in `cognition.sqlite`.
 * Owns server-minted scope probe leases, atomic target freeze/cooldown/stagnation-unfreeze lifecycle,
 * structural-vs-behavioral proposal gating, immutable revisions with instant rollback,
 * `derived_artifact_support_edges` memory retraction cascade, cross-model `degradedModels` rollback,
 * and 0-byte Space/Bot Forget across all proposals, revisions, target states, and shadow audit records.
 */
export class SeamsEvolutionStore {
  private readonly db: DatabaseSync;
  private readonly nowMs: () => number;

  constructor(opts: { db: DatabaseSync; nowMs?: () => number }) {
    this.db = opts.db;
    this.nowMs = opts.nowMs ?? (() => Date.now());
    initSeamsDatabaseSchema(this.db);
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
    entityKind: "proposal" | "revision" | "target_state" | "scope_probe" | "shadow_record",
    entityId: string,
    spaceCompartmentId: string,
    botIds: readonly string[],
    botCompartments?: ReadonlyMap<string, string>,
  ): void {
    const ins = this.db.prepare(
      `INSERT OR IGNORE INTO seams_contributing_compartments(entity_kind, entity_id, compartment_id, bot_id) VALUES (?, ?, ?, ?)`,
    );
    ins.run(entityKind, entityId, spaceCompartmentId, null);
    for (const botId of new Set(botIds)) {
      ins.run(entityKind, entityId, botCompartments?.get(botId) ?? `bot:${botId}`, botId);
    }
  }

  listTargetStates(spaceId: string): SeamsTargetControlState[] {
    const rows = this.db
      .prepare(`SELECT * FROM seams_target_states WHERE space_id = ? ORDER BY target_id ASC`)
      .all(spaceId) as unknown as TargetStateRow[];
    return rows.map((r) => SeamsTargetControlStateSchema.parse(JSON.parse(r.state_json)));
  }

  getTargetStateMap(spaceId: string): Map<string, SeamsTargetControlState> {
    return new Map(this.listTargetStates(spaceId).map((s) => [s.targetId, s]));
  }

  private upsertTargetStateInTx(state: SeamsTargetControlState): SeamsTargetControlState {
    const valid = SeamsTargetControlStateSchema.parse(state);
    this.db
      .prepare(
        `INSERT INTO seams_target_states(space_id, target_id, compartment_id, state_json, updated_at_ms)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(space_id, target_id) DO UPDATE SET
           compartment_id = excluded.compartment_id, state_json = excluded.state_json, updated_at_ms = excluded.updated_at_ms`,
      )
      .run(valid.spaceId, valid.targetId, valid.compartmentId, JSON.stringify(valid), valid.updatedAtMs);
    this.recordProvenanceInTx("target_state", `${valid.spaceId}\0${valid.targetId}`, valid.compartmentId, []);
    return valid;
  }

  /**
   * Executes SEAMS Step 2 independent scope probe and persists a server-minted `probeId` lease
   * so clients can NEVER forge `probedEditableTargetIds` or `maxTargets` to bypass `frozen` locks.
   */
  probeScope(params: {
    readonly spaceId: string;
    readonly compartmentId?: string;
    readonly authorityEpoch?: number | null;
    readonly attribution: SeamsFailureAttributionInput;
    readonly stagnationUnfreezeThreshold?: number;
    readonly ttlMs?: number;
  }): SeamsScopeProbeResult {
    return this.runInTx(() => {
      const now = this.nowMs();
      const threshold = Math.max(1, params.stagnationUnfreezeThreshold ?? DEFAULT_SEAMS_STAGNATION_UNFREEZE_THRESHOLD);
      const probeId = `seamsprobe_${crypto.randomBytes(8).toString("hex")}`;
      const result = probeSeamsEditableScope({
        attribution: params.attribution,
        targetStates: this.getTargetStateMap(params.spaceId),
        nowMs: now,
        stagnationUnfreezeThreshold: threshold,
        probeId: undefined,
      });
      const persisted = SeamsScopeProbeResultSchema.parse({
        ...result,
        probeId: result.actionable ? probeId : null,
      });
      if (persisted.actionable && persisted.probeId) {
        const cmpId = params.compartmentId ?? `space:${params.spaceId}`;
        const ttl = Math.max(5_000, params.ttlMs ?? DEFAULT_SEAMS_PROBE_LEASE_TTL_MS);
        this.db
          .prepare(
            `INSERT INTO seams_scope_probes(id, space_id, compartment_id, authority_epoch, stagnation_threshold, attribution_json, probe_json, consumed_by_proposal_id, created_at_ms, expires_at_ms)
             VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
          )
          .run(
            persisted.probeId,
            params.spaceId,
            cmpId,
            params.authorityEpoch ?? null,
            threshold,
            JSON.stringify(params.attribution),
            JSON.stringify(persisted),
            now,
            now + ttl,
          );
        this.recordProvenanceInTx("scope_probe", persisted.probeId, cmpId, []);
      }
      return persisted;
    });
  }

  getScopeProbeLease(spaceId: string, probeId: string): PersistedScopeProbeLease | null {
    const row = this.db
      .prepare(`SELECT * FROM seams_scope_probes WHERE id = ? AND space_id = ?`)
      .get(probeId, spaceId) as ScopeProbeLeaseRow | undefined;
    if (!row) return null;
    return {
      id: row.id,
      spaceId: row.space_id,
      compartmentId: row.compartment_id,
      authorityEpoch: row.authority_epoch,
      stagnationThreshold: row.stagnation_threshold,
      attribution: SeamsFailureAttributionInputSchema.parse(JSON.parse(row.attribution_json)),
      probe: SeamsScopeProbeResultSchema.parse(JSON.parse(row.probe_json)),
      consumedByProposalId: row.consumed_by_proposal_id,
      createdAtMs: row.created_at_ms,
      expiresAtMs: row.expires_at_ms,
    };
  }

  /** Records a minted Ring-0 `runShadowTap` audit record so Bot/Space `Forget` shreds 100% of linked records. */
  recordShadowAuditRecord(params: {
    readonly shadowRecordId: string;
    readonly spaceId: string;
    readonly compartmentId: string;
    readonly proposalId?: string | null;
    readonly contributorBotIds?: readonly string[];
    readonly botCompartments?: ReadonlyMap<string, string>;
  }): void {
    const now = this.nowMs();
    const bots = [...new Set(params.contributorBotIds ?? [])];
    this.runInTx(() => {
      this.db
        .prepare(
          `INSERT OR REPLACE INTO seams_shadow_records(shadow_record_id, space_id, compartment_id, proposal_id, contributor_bot_ids_json, created_at_ms)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(
          params.shadowRecordId,
          params.spaceId,
          params.compartmentId,
          params.proposalId ?? null,
          JSON.stringify(bots),
          now,
        );
      this.recordProvenanceInTx("shadow_record", params.shadowRecordId, params.compartmentId, bots, params.botCompartments);
    });
  }

  /**
   * Atomically validates & persists a candidate soft-harness proposal inside a single `BEGIN IMMEDIATE` transaction.
   * - Never trusts client-supplied `probedEditableTargetIds` or `maxTargets` to unfreeze targets.
   * - Enforces strict same-Space & same-Compartment active `supportingMemoryIds` (zero cross-space IDOR).
   * - Snapshots `baseRevisionByTarget` to prevent stale promotions over newer revisions.
   */
  submitProposal(params: {
    readonly id?: string;
    readonly spaceId: string;
    readonly compartmentId: string;
    readonly probeId?: string | null;
    readonly authorityEpoch?: number | null;
    readonly originTaskIds: readonly string[];
    readonly rawPatches: readonly unknown[];
    readonly rationale: string;
    readonly contributorBotIds?: readonly string[];
    readonly botCompartments?: ReadonlyMap<string, string>;
    readonly supportingMemoryIds?: readonly string[];
    readonly strictCompartmentIds?: ReadonlySet<string>;
    readonly basePolicy?: S2SoftHarnessPolicy;
  }):
    | { readonly ok: true; readonly proposal: SeamsEvolutionProposal; readonly issues: readonly [] }
    | { readonly ok: false; readonly proposal: null; readonly issues: readonly SeamsTargetValidationIssue[] } {
    return this.runInTx(() => {
      const now = this.nowMs();
      const targetStates = this.getTargetStateMap(params.spaceId);

      // 1. Verify server-minted `probeId` lease (if supplied) and re-derive live stagnation unfreeze eligibility!
      let allowedEditableIds: readonly string[] | undefined;
      let authorizedUnfrozen = new Set<string>();
      let maxTargets = DEFAULT_SEAMS_MAX_INITIAL_TARGETS;

      if (params.probeId) {
        const lease = this.getScopeProbeLease(params.spaceId, params.probeId);
        if (
          !lease ||
          lease.consumedByProposalId !== null ||
          now > lease.expiresAtMs ||
          (params.authorityEpoch !== undefined &&
            params.authorityEpoch !== null &&
            lease.authorityEpoch !== null &&
            lease.authorityEpoch !== params.authorityEpoch)
        ) {
          return {
            ok: false,
            proposal: null,
            issues: [{ index: -1, code: "invalid_or_expired_scope_probe", message: `Scope probe '${params.probeId}' is invalid, expired, consumed, or from a stale authorityEpoch.` }],
          };
        }
        const liveReprobe = probeSeamsEditableScope({
          attribution: lease.attribution,
          targetStates,
          nowMs: now,
          stagnationUnfreezeThreshold: lease.stagnationThreshold,
        });
        if (!liveReprobe.actionable) {
          return {
            ok: false,
            proposal: null,
            issues: [{ index: -1, code: "invalid_or_expired_scope_probe", message: `Scope probe '${params.probeId}' is no longer actionable (${liveReprobe.reasonCode}).` }],
          };
        }
        const liveEditableSet = new Set(liveReprobe.editableTargetIds);
        allowedEditableIds = lease.probe.editableTargetIds.filter((t) => liveEditableSet.has(t));
        if (allowedEditableIds.length === 0) {
          return {
            ok: false,
            proposal: null,
            issues: [{ index: -1, code: "invalid_or_expired_scope_probe", message: `Scope probe '${params.probeId}' has 0 remaining editable targets.` }],
          };
        }
        const liveUnfrozenSet = new Set(liveReprobe.unfrozenTargetIds);
        authorizedUnfrozen = new Set(lease.probe.unfrozenTargetIds.filter((t) => liveUnfrozenSet.has(t)));
        maxTargets = Math.min(lease.probe.maxEditableTargets, liveReprobe.maxEditableTargets);
      }

      const supportingMemoryIds = [...new Set(params.supportingMemoryIds ?? [])];
      const memValidation = validateSameSpaceSupportingMemoriesInDb(this.db, {
        spaceId: params.spaceId,
        compartmentId: params.compartmentId,
        memoryIds: supportingMemoryIds,
        strictCompartmentIds: params.strictCompartmentIds,
      });
      if (!memValidation.ok) {
        return {
          ok: false,
          proposal: null,
          issues: [{ index: -1, code: "invalid_or_cross_space_supporting_memory", message: `Supporting memory ID(s) [${memValidation.invalidMemoryIds.join(", ")}] are not active unsuppressed entries in Space '${params.spaceId}'.` }],
        };
      }

      // 3. Validate effective Space policy (incorporating already-active Space knob revisions!) + atomic target locks
      const activeOverlay = this.resolveApplicableOverlayForTurn({
        spaceId: params.spaceId,
        basePolicy: params.basePolicy,
      });
      const validation = validateSeamsAtomicTargetPatches({
        rawPatches: params.rawPatches,
        probedEditableTargetIds: allowedEditableIds,
        authorizedUnfrozenTargetIds: authorizedUnfrozen,
        targetStates,
        basePolicy: activeOverlay.policy,
        maxTargets,
        nowMs: now,
      });
      if (!validation.ok) return { ok: false, proposal: null, issues: validation.issues };

      const baseRevisionByTarget: Record<string, number> = {};
      for (const p of validation.patches) {
        baseRevisionByTarget[p.targetId] = this.getActiveRevisionForTarget(params.spaceId, p.targetId)?.revision ?? 0;
      }

      const id = params.id ?? `seamsprop_${crypto.randomBytes(8).toString("hex")}`;
      const contributors = [...new Set(params.contributorBotIds ?? [])];
      const proposal = SeamsEvolutionProposalSchema.parse({
        id,
        spaceId: params.spaceId,
        compartmentId: params.compartmentId,
        probeId: params.probeId ?? null,
        status: "pending_verification",
        structuralValid: true,
        verificationStatus: "pending_behavioral_replay",
        originTaskIds: [...new Set(params.originTaskIds)],
        patches: validation.patches,
        probedEditableTargetIds: [...(allowedEditableIds ?? [])],
        authorizedUnfrozenTargetIds: [...authorizedUnfrozen],
        baseRevisionByTarget,
        rationale: params.rationale,
        contributorBotIds: contributors,
        supportingMemoryIds,
        replayReport: null,
        promotedRevisionNumbers: {},
        createdAtMs: now,
        updatedAtMs: now,
        resolvedAtMs: null,
      });

      this.db
        .prepare(
          `INSERT INTO seams_evolution_proposals(id, space_id, compartment_id, status, proposal_json, contributor_bot_ids_json, created_at_ms, updated_at_ms)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          proposal.id, proposal.spaceId, proposal.compartmentId, proposal.status,
          JSON.stringify(proposal), JSON.stringify(proposal.contributorBotIds),
          proposal.createdAtMs, proposal.updatedAtMs,
        );
      if (params.probeId) {
        this.db.prepare(`UPDATE seams_scope_probes SET consumed_by_proposal_id = ? WHERE id = ? AND space_id = ?`).run(
          proposal.id,
          params.probeId,
          params.spaceId,
        );
      }
      this.recordProvenanceInTx("proposal", proposal.id, proposal.compartmentId, contributors, params.botCompartments);
      if (memValidation.refs.length > 0) {
        addArtifactMemorySupportEdgesInDb(this.db, {
          artifactKind: "seams_proposal",
          artifactId: proposal.id,
          artifactSpaceId: proposal.spaceId,
          artifactCompartmentId: proposal.compartmentId,
          groupId: proposal.id,
          supportingEntries: memValidation.refs,
          nowMs: now,
        });
      }
      return { ok: true, proposal, issues: [] };
    });
  }

  getProposal(spaceId: string, proposalId: string): SeamsEvolutionProposal | null {
    const row = this.db
      .prepare(`SELECT * FROM seams_evolution_proposals WHERE id = ? AND space_id = ?`)
      .get(proposalId, spaceId) as ProposalRow | undefined;
    return row ? SeamsEvolutionProposalSchema.parse(JSON.parse(row.proposal_json)) : null;
  }

  listProposals(spaceId: string): SeamsEvolutionProposal[] {
    const rows = this.db
      .prepare(`SELECT * FROM seams_evolution_proposals WHERE space_id = ? ORDER BY created_at_ms DESC`)
      .all(spaceId) as unknown as ProposalRow[];
    return rows.map((r) => SeamsEvolutionProposalSchema.parse(JSON.parse(r.proposal_json)));
  }

  private saveProposalInTx(proposal: SeamsEvolutionProposal): SeamsEvolutionProposal {
    const valid = SeamsEvolutionProposalSchema.parse(proposal);
    this.db
      .prepare(`UPDATE seams_evolution_proposals SET status = ?, proposal_json = ?, updated_at_ms = ? WHERE id = ?`)
      .run(valid.status, JSON.stringify(valid), valid.updatedAtMs, valid.id);
    return valid;
  }

  /** Pre-flight check ensuring a proposal is still `pending_verification` and free of cooldown/baseline drift BEFORE running LLM replay. */
  assertProposalEligibleForReplay(spaceId: string, proposalId: string): SeamsEvolutionProposal {
    const now = this.nowMs();
    const existing = this.getProposal(spaceId, proposalId);
    if (!existing) throw new SeamsStoreError("SeamsProposalNotFound", proposalId);
    if (existing.status !== "pending_verification") {
      throw new SeamsStoreError(
        "SeamsProposalNotPending",
        `Proposal '${existing.id}' is in terminal/evaluated status '${existing.status}' and cannot be replayed again.`,
      );
    }
    const stateMap = this.getTargetStateMap(spaceId);
    const unfrozenSet = new Set(existing.authorizedUnfrozenTargetIds);
    for (const patch of existing.patches) {
      const st = stateMap.get(patch.targetId);
      if (st?.mode === "cooldown" && st.cooldownUntilMs !== null && now < st.cooldownUntilMs) {
        throw new SeamsReplayGateBlockedError(`Target '${patch.targetId}' is currently in cooldown quarantine until ${st.cooldownUntilMs}`);
      }
      if (st?.mode === "frozen" && !unfrozenSet.has(patch.targetId)) {
        throw new SeamsReplayGateBlockedError(`Target '${patch.targetId}' became frozen after proposal creation`);
      }
      const curRev = this.getActiveRevisionForTarget(spaceId, patch.targetId)?.revision ?? 0;
      const expectedBase = existing.baseRevisionByTarget[patch.targetId];
      if (expectedBase !== undefined && curRev !== expectedBase) {
        throw new SeamsReplayGateBlockedError(
          `Target '${patch.targetId}' baseline drifted from r${expectedBase} to r${curRev}`,
        );
      }
    }
    return existing;
  }

  /**
   * Records a 3-task draft-level paired replay report against a `pending_verification` proposal.
   * Rejects re-evaluation of already `rejected` / `verified_ready` / `promoted` proposals (`SeamsProposalNotPending`).
   */
  recordReplayEvaluation(params: {
    readonly spaceId: string;
    readonly proposalId: string;
    readonly report: SeamsThreeTaskReplayReport;
    readonly cooldownMs?: number;
    readonly strictCompartmentIds?: ReadonlySet<string>;
  }): {
    readonly proposal: SeamsEvolutionProposal;
    readonly updatedTargetStates: readonly SeamsTargetControlState[];
  } {
    const validReport = SeamsThreeTaskReplayReportSchema.parse(params.report);
    const expectedPass =
      validReport.breaks === 0 &&
      validReport.fixes >= 1 &&
      validReport.violationCodes.length === 0 &&
      validReport.adoptedTargetIds.length >= 1;
    if (validReport.passed !== expectedPass) {
      throw new SeamsStoreError("SeamsReplayReportInconsistent", `Report passed=${validReport.passed} contradicts metrics`);
    }

    const now = this.nowMs();
    const cooldownMs = Math.max(1_000, params.cooldownMs ?? DEFAULT_SEAMS_COOLDOWN_MS);

    return this.runInTx(() => {
      const existing = this.assertProposalEligibleForReplay(params.spaceId, params.proposalId);

      const updatedProposal = this.saveProposalInTx({
        ...existing,
        status: validReport.passed ? "verified_ready" : "rejected",
        verificationStatus: validReport.verificationStatus,
        replayReport: validReport,
        updatedAtMs: now,
        resolvedAtMs: validReport.passed ? null : now,
      });

      const stateMap = this.getTargetStateMap(params.spaceId);
      const updatedStates: SeamsTargetControlState[] = [];

      if (!validReport.passed) {
        for (const patch of existing.patches) {
          const prev = stateMap.get(patch.targetId);
          const curRev = prev?.activeRevision ?? 0;
          const nextState =
            validReport.breaks > 0
              ? makeTargetState({
                  spaceId: params.spaceId, compartmentId: existing.compartmentId, targetId: patch.targetId, targetKind: patch.kind,
                  mode: "cooldown", activeRevision: curRev, stagnationCount: prev?.stagnationCount ?? 0,
                  cooldownUntilMs: now + cooldownMs, cooldownReason: `Negative flip regression (breaks=${validReport.breaks}) on proposal ${existing.id}`, updatedAtMs: now,
                })
              : makeTargetState({
                  spaceId: params.spaceId, compartmentId: existing.compartmentId, targetId: patch.targetId, targetKind: patch.kind,
                  mode: prev?.mode === "frozen" ? "frozen" : "editable", activeRevision: curRev, stagnationCount: (prev?.stagnationCount ?? 0) + 1,
                  frozenAtMs: prev?.frozenAtMs ?? null, frozenByProposalId: prev?.frozenByProposalId ?? null, unfrozenByTargetId: prev?.unfrozenByTargetId ?? null, updatedAtMs: now,
                });
          updatedStates.push(this.upsertTargetStateInTx(nextState));
        }
      }
      return { proposal: updatedProposal, updatedTargetStates: updatedStates };
    });
  }

  /**
   * Promotes a `verified_ready` proposal into active Space soft-harness revisions and FREEZES converged targets.
   * Re-verifies live cooldown/freeze state, baseline revision match, and memory support edges;
   * commits `status = 'rejected'` durably BEFORE throwing if memory basis or baseline drifted!
   */
  promoteVerifiedProposal(params: {
    readonly spaceId: string;
    readonly proposalId: string;
    readonly botCompartments?: ReadonlyMap<string, string>;
    readonly strictCompartmentIds?: ReadonlySet<string>;
  }): {
    readonly proposal: SeamsEvolutionProposal;
    readonly revisions: readonly SeamsActiveRevision[];
    readonly frozenStates: readonly SeamsTargetControlState[];
  } {
    const now = this.nowMs();
    const outcome = this.runInTx(
      ():
        | { ok: true; proposal: SeamsEvolutionProposal; revisions: SeamsActiveRevision[]; frozenStates: SeamsTargetControlState[] }
        | { ok: false; blockedMessage: string } => {
        const proposal = this.getProposal(params.spaceId, params.proposalId);
        if (!proposal) throw new SeamsStoreError("SeamsProposalNotFound", params.proposalId);
        if (
          proposal.status !== "verified_ready" ||
          proposal.verificationStatus !== "verified_behavioral_replay" ||
          !proposal.replayReport?.passed ||
          proposal.replayReport.breaks > 0 ||
          proposal.replayReport.fixes < 1
        ) {
          return {
            ok: false,
            blockedMessage: `Proposal '${proposal.id}' cannot be promoted without a passing 3-task draft-level behavioral replay (status=${proposal.status}, verification=${proposal.verificationStatus})`,
          };
        }

        const propSupport = evaluateArtifactMemorySupportInDb(this.db, {
          artifactKind: "seams_proposal", artifactIds: [proposal.id], artifactSpaceId: params.spaceId, strictCompartmentIds: params.strictCompartmentIds,
        });
        if (propSupport.get(proposal.id)?.hasBrokenGroup) {
          this.saveProposalInTx({ ...proposal, status: "rejected", updatedAtMs: now, resolvedAtMs: now });
          return { ok: false, blockedMessage: `Proposal '${proposal.id}' lost its supporting memory basis before promotion` };
        }

        const stateMap = this.getTargetStateMap(params.spaceId);
        const unfrozenSet = new Set(proposal.authorizedUnfrozenTargetIds);
        for (const patch of proposal.patches) {
          const st = stateMap.get(patch.targetId);
          if (st?.mode === "cooldown" && st.cooldownUntilMs !== null && now < st.cooldownUntilMs) {
            return { ok: false, blockedMessage: `Target '${patch.targetId}' is currently in cooldown quarantine until ${st.cooldownUntilMs}` };
          }
          if (st?.mode === "frozen" && !unfrozenSet.has(patch.targetId)) {
            return { ok: false, blockedMessage: `Target '${patch.targetId}' is frozen and cannot be overwritten by proposal '${proposal.id}'` };
          }
          const curRev = this.getActiveRevisionForTarget(params.spaceId, patch.targetId)?.revision ?? 0;
          const expectedBase = proposal.baseRevisionByTarget[patch.targetId];
          if (expectedBase !== undefined && curRev !== expectedBase) {
            this.saveProposalInTx({ ...proposal, status: "superseded", updatedAtMs: now, resolvedAtMs: now });
            return { ok: false, blockedMessage: `StaleProposalBaselineDrift: target '${patch.targetId}' moved from r${expectedBase} to r${curRev}` };
          }
        }

        const promotedRevs: SeamsActiveRevision[] = [];
        const frozenStates: SeamsTargetControlState[] = [];
        const promotedRevisionNumbers: Record<string, number> = {};

        for (const patch of proposal.patches) {
          const priorActive = this.getActiveRevisionForTarget(params.spaceId, patch.targetId);
          const maxRow = this.db
            .prepare(`SELECT MAX(revision) AS mv FROM seams_active_revisions WHERE space_id = ? AND target_id = ?`)
            .get(params.spaceId, patch.targetId) as { mv: number | null };
          const nextRevNum = Number(maxRow?.mv ?? 0) + 1;

          for (const activeRow of this.listRevisionHistory(params.spaceId, patch.targetId)) {
            if (activeRow.status === "active") {
              this.updateRevisionInTx({ ...activeRow, status: "superseded", updatedAtMs: now });
            }
          }

          const rev = SeamsActiveRevisionSchema.parse({
            id: `seamsrev_${crypto.randomBytes(8).toString("hex")}`,
            spaceId: params.spaceId, compartmentId: proposal.compartmentId, targetId: patch.targetId, targetKind: patch.kind,
            revision: nextRevNum, proposalId: proposal.id, status: "active", patch, reuseScope: proposal.replayReport.reuseScope,
            contributorBotIds: proposal.contributorBotIds, createdAtMs: now, updatedAtMs: now,
          });
          this.db
            .prepare(`INSERT INTO seams_active_revisions(id, space_id, compartment_id, target_id, revision, proposal_id, status, revision_json, contributor_bot_ids_json, created_at_ms, updated_at_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
            .run(rev.id, rev.spaceId, rev.compartmentId, rev.targetId, rev.revision, rev.proposalId, rev.status, JSON.stringify(rev), JSON.stringify(rev.contributorBotIds), rev.createdAtMs, rev.updatedAtMs);
          this.recordProvenanceInTx("revision", rev.id, rev.compartmentId, rev.contributorBotIds, params.botCompartments);

          if (priorActive) {
            copyArtifactMemorySupportEdgesInDb(this.db, {
              fromArtifactKind: "seams_revision", fromArtifactId: priorActive.id, toArtifactKind: "seams_revision",
              toArtifactId: rev.id, toSpaceId: rev.spaceId, toCompartmentId: rev.compartmentId, nowMs: now,
            });
          }
          copyArtifactMemorySupportEdgesInDb(this.db, {
            fromArtifactKind: "seams_proposal", fromArtifactId: proposal.id, toArtifactKind: "seams_revision",
            toArtifactId: rev.id, toSpaceId: rev.spaceId, toCompartmentId: rev.compartmentId, overrideGroupId: proposal.id, nowMs: now,
          });

          promotedRevisionNumbers[patch.targetId] = rev.revision;
          promotedRevs.push(rev);
          frozenStates.push(
            this.upsertTargetStateInTx(
              makeTargetState({
                spaceId: params.spaceId, compartmentId: proposal.compartmentId, targetId: patch.targetId, targetKind: patch.kind,
                mode: "frozen", activeRevision: rev.revision, frozenAtMs: now, frozenByProposalId: proposal.id, updatedAtMs: now,
              }),
            ),
          );
        }

        const promotedProposal = this.saveProposalInTx({
          ...proposal,
          status: "promoted",
          promotedRevisionNumbers,
          updatedAtMs: now,
          resolvedAtMs: now,
        });
        return { ok: true, proposal: promotedProposal, revisions: promotedRevs, frozenStates };
      },
    );

    if (!outcome.ok) {
      throw new SeamsReplayGateBlockedError(outcome.blockedMessage);
    }
    return { proposal: outcome.proposal, revisions: outcome.revisions, frozenStates: outcome.frozenStates };
  }

  private parseRevisionRow(row: RevisionRow): SeamsActiveRevision {
    return SeamsActiveRevisionSchema.parse({ ...JSON.parse(row.revision_json), status: row.status });
  }

  getActiveRevisionForTarget(spaceId: string, targetId: string): SeamsActiveRevision | null {
    const row = this.db
      .prepare(`SELECT * FROM seams_active_revisions WHERE space_id = ? AND target_id = ? AND status = 'active' ORDER BY revision DESC LIMIT 1`)
      .get(spaceId, targetId) as RevisionRow | undefined;
    return row ? this.parseRevisionRow(row) : null;
  }

  listActiveRevisions(spaceId: string): SeamsActiveRevision[] {
    const rows = this.db
      .prepare(`SELECT * FROM seams_active_revisions WHERE space_id = ? AND status = 'active' ORDER BY target_id ASC`)
      .all(spaceId) as unknown as RevisionRow[];
    return rows.map((r) => this.parseRevisionRow(r));
  }

  listRevisionHistory(spaceId: string, targetId: string): SeamsActiveRevision[] {
    const rows = this.db
      .prepare(`SELECT * FROM seams_active_revisions WHERE space_id = ? AND target_id = ? ORDER BY revision DESC`)
      .all(spaceId, targetId) as unknown as RevisionRow[];
    return rows.map((r) => this.parseRevisionRow(r));
  }

  private updateRevisionInTx(rev: SeamsActiveRevision): SeamsActiveRevision {
    const valid = SeamsActiveRevisionSchema.parse(rev);
    this.db
      .prepare(`UPDATE seams_active_revisions SET status = ?, revision_json = ?, updated_at_ms = ? WHERE id = ?`)
      .run(valid.status, JSON.stringify(valid), valid.updatedAtMs, valid.id);
    return valid;
  }

  private rollbackTargetRevisionInTx(params: {
    readonly spaceId: string;
    readonly compartmentId: string;
    readonly targetId: string;
    readonly targetRevision?: number;
    readonly enterCooldownMs?: number;
    readonly reason?: string;
    readonly markDegradedModel?: { readonly provider: string; readonly modelId: string };
    readonly allowMissingTargetNoop?: boolean;
    readonly strictCompartmentIds?: ReadonlySet<string>;
    readonly now: number;
  }): {
    readonly previousRevision: number;
    readonly activeRevision: number;
    readonly restored: SeamsActiveRevision | null;
    readonly targetState: SeamsTargetControlState | null;
  } {
    if (!isValidSeamsTargetId(params.targetId)) {
      throw new SeamsStoreError("InvalidSeamsTargetId", `Malformed or unsupported targetId '${params.targetId}'`);
    }
    const history = this.listRevisionHistory(params.spaceId, params.targetId);
    const existingState = this.getTargetStateMap(params.spaceId).get(params.targetId) ?? null;
    if (history.length === 0 && !existingState) {
      if (params.allowMissingTargetNoop) {
        return { previousRevision: 0, activeRevision: 0, restored: null, targetState: null };
      }
      throw new SeamsStoreError("SeamsTargetNotFound", `${params.targetId} has no revision or target state in Space '${params.spaceId}'`);
    }

    const revSupport = evaluateArtifactMemorySupportInDb(this.db, {
      artifactKind: "seams_revision", artifactSpaceId: params.spaceId, strictCompartmentIds: params.strictCompartmentIds,
    });

    const curActive = history.find((r) => r.status === "active") ?? null;
    const previousRevision = curActive?.revision ?? 0;
    if (curActive) {
      const dm = params.markDegradedModel;
      const nextDegraded =
        dm &&
        !curActive.reuseScope.degradedModels.some(
          (m) => m.provider.toLowerCase() === dm.provider.toLowerCase() && m.modelId === dm.modelId,
        )
          ? [...curActive.reuseScope.degradedModels, { provider: dm.provider, modelId: dm.modelId }]
          : curActive.reuseScope.degradedModels;
      this.updateRevisionInTx({
        ...curActive,
        status: "rolled_back",
        reuseScope: { ...curActive.reuseScope, degradedModels: nextDegraded },
        updatedAtMs: params.now,
      });
    }

    let fallback: SeamsActiveRevision | null = null;
    if (params.targetRevision === 0) {
      fallback = null;
    } else if (params.targetRevision !== undefined) {
      const cand = history.find((r) => r.revision === params.targetRevision) ?? null;
      if (!cand) throw new SeamsStoreError("SeamsRevisionNotFound", `${params.targetId}@r${params.targetRevision}`);
      if (cand.status === "archived" || revSupport.get(cand.id)?.hasBrokenGroup) {
        throw new SeamsReplayGateBlockedError(
          `Cannot restore '${params.targetId}@r${params.targetRevision}': supporting memory basis has been retracted`,
        );
      }
      fallback = cand;
    } else {
      fallback =
        history.find(
          (r) =>
            r.revision < previousRevision &&
            r.status === "superseded" &&
            !revSupport.get(r.id)?.hasBrokenGroup,
        ) ?? null;
    }
    if (fallback) fallback = this.updateRevisionInTx({ ...fallback, status: "active", updatedAtMs: params.now });

    const activeRevision = fallback?.revision ?? 0;
    const inCooldown = typeof params.enterCooldownMs === "number" && params.enterCooldownMs > 0;
    const targetState = this.upsertTargetStateInTx(
      makeTargetState({
        spaceId: params.spaceId,
        compartmentId: params.compartmentId,
        targetId: params.targetId,
        mode: inCooldown ? "cooldown" : fallback ? "frozen" : "editable",
        activeRevision,
        frozenAtMs: !inCooldown && fallback ? params.now : null,
        frozenByProposalId: !inCooldown && fallback ? fallback.proposalId : null,
        cooldownUntilMs: inCooldown ? params.now + params.enterCooldownMs! : null,
        cooldownReason: inCooldown ? (params.reason ?? "Rolled back after negative flip") : null,
        updatedAtMs: params.now,
      }),
    );
    return { previousRevision, activeRevision, restored: fallback, targetState };
  }

  rollbackTargetRevision(params: {
    readonly spaceId: string;
    readonly compartmentId: string;
    readonly targetId: string;
    readonly targetRevision?: number;
    readonly enterCooldownMs?: number;
    readonly reason?: string;
    readonly strictCompartmentIds?: ReadonlySet<string>;
  }): {
    readonly previousRevision: number;
    readonly activeRevision: number;
    readonly restored: SeamsActiveRevision | null;
    readonly targetState: SeamsTargetControlState;
  } {
    const now = this.nowMs();
    return this.runInTx(() => {
      const rb = this.rollbackTargetRevisionInTx({ ...params, now });
      return { ...rb, targetState: rb.targetState! };
    });
  }

  /**
   * Atomically reconciles cross-model 3-task replay results when switching `(provider, modelId)`:
   * - Compatible (`breaks === 0` & all tasks pass): records `(provider, modelId)` in `verifiedModels`.
   * - Incompatible: records `(provider, modelId)` in `degradedModels`, rolls back to clean `superseded` revision, and enters cooldown.
   */
  reconcileModelSwitchReplay(params: {
    readonly spaceId: string;
    readonly compartmentId: string;
    readonly provider: string;
    readonly modelId: string;
    readonly targetIds?: readonly string[];
    readonly report: SeamsThreeTaskReplayReport;
    readonly cooldownMs?: number;
    readonly strictCompartmentIds?: ReadonlySet<string>;
  }): {
    readonly compatible: boolean;
    readonly verifiedTargetIds: readonly string[];
    readonly rolledBackTargets: ReadonlyArray<{ readonly targetId: string; readonly fromRevision: number; readonly toRevision: number }>;
  } {
    const now = this.nowMs();
    return this.runInTx(() => {
      const actives = this.listActiveRevisions(params.spaceId).filter(
        (r) => !params.targetIds || params.targetIds.length === 0 || params.targetIds.includes(r.targetId),
      );
      if (actives.length === 0) return { compatible: true, verifiedTargetIds: [], rolledBackTargets: [] };

      if (params.report.breaks === 0 && params.report.taskComparisons.every((tc) => tc.candidate.passed)) {
        const verifiedTargetIds: string[] = [];
        for (const rev of actives) {
          const sameModel = (m: { provider: string; modelId: string }) =>
            m.provider.toLowerCase() === params.provider.toLowerCase() && m.modelId === params.modelId;
          const already = rev.reuseScope.verifiedModels.some(sameModel);
          this.updateRevisionInTx({
            ...rev,
            reuseScope: {
              ...rev.reuseScope,
              verifiedModels: already
                ? rev.reuseScope.verifiedModels
                : [...rev.reuseScope.verifiedModels, { provider: params.provider, modelId: params.modelId }],
              degradedModels: rev.reuseScope.degradedModels.filter((m) => !sameModel(m)),
            },
            updatedAtMs: now,
          });
          verifiedTargetIds.push(rev.targetId);
        }
        return { compatible: true, verifiedTargetIds, rolledBackTargets: [] };
      }

      const rolledBackTargets: Array<{ targetId: string; fromRevision: number; toRevision: number }> = [];
      for (const rev of actives) {
        const rb = this.rollbackTargetRevisionInTx({
          spaceId: params.spaceId,
          compartmentId: params.compartmentId,
          targetId: rev.targetId,
          enterCooldownMs: params.cooldownMs ?? DEFAULT_SEAMS_COOLDOWN_MS,
          reason: `Model switch degradation on ${params.provider}/${params.modelId} (breaks=${params.report.breaks})`,
          markDegradedModel: { provider: params.provider, modelId: params.modelId },
          strictCompartmentIds: params.strictCompartmentIds,
          now,
        });
        rolledBackTargets.push({ targetId: rev.targetId, fromRevision: rb.previousRevision, toRevision: rb.activeRevision });
      }
      return { compatible: false, verifiedTargetIds: [], rolledBackTargets };
    });
  }

  /** Atomically reconciles explicit user re-correction across one or more target IDs inside a single transaction. */
  reconcileUserCorrection(params: {
    readonly spaceId: string;
    readonly compartmentId: string;
    readonly targetIds: readonly string[];
    readonly restoreToBaseline?: boolean;
    readonly keepCurrentActive?: boolean;
    readonly strictCompartmentIds?: ReadonlySet<string>;
  }): ReadonlyArray<{ readonly targetId: string; readonly fromRevision: number; readonly toRevision: number }> {
    for (const targetId of params.targetIds) {
      if (!isValidSeamsTargetId(targetId)) {
        throw new SeamsStoreError("InvalidSeamsTargetId", `Malformed or unsupported targetId '${targetId}'`);
      }
    }
    const now = this.nowMs();
    return this.runInTx(() => {
      const results: Array<{ targetId: string; fromRevision: number; toRevision: number }> = [];
      for (const targetId of params.targetIds) {
        if (params.keepCurrentActive && !params.restoreToBaseline) {
          const curRev = this.getActiveRevisionForTarget(params.spaceId, targetId)?.revision ?? 0;
          this.upsertTargetStateInTx(
            makeTargetState({
              spaceId: params.spaceId,
              compartmentId: params.compartmentId,
              targetId,
              mode: "editable",
              activeRevision: curRev,
              updatedAtMs: now,
            }),
          );
          results.push({ targetId, fromRevision: curRev, toRevision: curRev });
          continue;
        }
        const rb = this.rollbackTargetRevisionInTx({
          spaceId: params.spaceId,
          compartmentId: params.compartmentId,
          targetId,
          ...(params.restoreToBaseline ? { targetRevision: 0 } : {}),
          allowMissingTargetNoop: true,
          strictCompartmentIds: params.strictCompartmentIds,
          now,
        });
        this.upsertTargetStateInTx(
          makeTargetState({
            spaceId: params.spaceId,
            compartmentId: params.compartmentId,
            targetId,
            mode: "editable",
            activeRevision: rb.activeRevision,
            updatedAtMs: now,
          }),
        );
        results.push({ targetId, fromRevision: rb.previousRevision, toRevision: rb.activeRevision });
      }
      return results;
    });
  }

  reconcileRetractedMemoryEvidence(params: {
    readonly spaceId: string;
    readonly strictCompartmentIds?: ReadonlySet<string>;
    readonly nowMs?: number;
  }): {
    readonly rejectedProposalIds: string[];
    readonly rolledBackTargets: Array<{ targetId: string; fromRevision: number; toRevision: number }>;
  } {
    const now = params.nowMs ?? this.nowMs();
    return this.runInTx(() =>
      reconcileRetractedSeamsEvidenceInTx({
        db: this.db,
        spaceId: params.spaceId,
        strictCompartmentIds: params.strictCompartmentIds,
        nowMs: now,
        listProposals: (sid) => this.listProposals(sid),
        saveProposal: (p) => this.saveProposalInTx(p),
        listActiveRevisions: (sid) => this.listActiveRevisions(sid),
        listRevisionHistory: (sid, tid) => this.listRevisionHistory(sid, tid),
        updateRevision: (r) => this.updateRevisionInTx(r),
        upsertTargetState: (st) => this.upsertTargetStateInTx(st),
      }),
    );
  }

  resolveApplicableOverlayForTurn(params: {
    readonly spaceId: string;
    readonly basePromptBundle?: S2PromptBundle;
    readonly basePolicy?: S2SoftHarnessPolicy;
    readonly profile?: string | null;
    readonly targetRef?: string | null;
    readonly provider?: string | null;
    readonly modelId?: string | null;
  }): MaterializedSeamsOverlay {
    const scope = { profile: params.profile, targetRef: params.targetRef, provider: params.provider, modelId: params.modelId };
    const applicablePatches = this.listActiveRevisions(params.spaceId)
      .filter((rev) => matchesSeamsReuseScope(rev.reuseScope, scope))
      .map((rev) => rev.patch);
    return materializeSeamsPatchesInMemory({ basePromptBundle: params.basePromptBundle, basePolicy: params.basePolicy, patches: applicablePatches });
  }

  purgeCompartment(
    compartmentId: string,
    opts?: { readonly botId?: string; readonly inExistingTx?: boolean },
  ): {
    readonly deletedProposals: number;
    readonly deletedRevisions: number;
    readonly deletedTargetStates: number;
    readonly deletedShadowRecords: number;
    readonly deletedEntityIds: string[];
  } {
    const exec = () =>
      purgeSeamsCompartmentInTx({
        db: this.db, compartmentId, botId: opts?.botId, nowMs: this.nowMs(),
        upsertTargetState: (st) => this.upsertTargetStateInTx(st),
        updateRevision: (rev) => this.updateRevisionInTx(rev),
      });
    return opts?.inExistingTx ? exec() : this.runInTx(exec);
  }
}
