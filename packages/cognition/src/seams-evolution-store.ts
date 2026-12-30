import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  DEFAULT_SEAMS_MAX_ACTIVE_SOFT_CHARS,
  SeamsActiveRevisionSchema,
  SeamsEvolutionProposalSchema,
  SeamsFailureAttributionInputSchema,
  SeamsModelCompatibilityReportSchema,
  SeamsRevisionTelemetrySchema,
  SeamsScopeProbeResultSchema,
  SeamsTargetControlStateSchema,
  SeamsThreeTaskReplayReportSchema,
  type S2PromptBundle,
  type S2SoftHarnessPolicy,
  type SeamsActiveRevision,
  type SeamsAgingPolicy,
  type SeamsConflictReport,
  type SeamsEvolutionProposal,
  type SeamsFailureAttributionInput,
  type SeamsModelCompatibilityReport,
  type SeamsRevisionHealthVerdict,
  type SeamsRevisionTelemetry,
  type SeamsScopeProbeResult,
  type SeamsTargetControlState,
  type SeamsThreeTaskReplayReport,
} from "../../contracts/src/index.ts";
import {
  addArtifactMemorySupportEdgesInDb,
  copyArtifactMemorySupportEdgesInDb,
  evaluateArtifactMemorySupportInDb,
  initDerivedArtifactProvenanceSchema,
} from "./derived-artifact-provenance.ts";
import {
  analyzeActiveSeamsConflictMatrix,
  analyzeSeamsCandidateConflicts,
  evaluateSeamsAgingCandidates,
  measureSeamsPatchInjectedChars,
} from "./seams-governance.ts";
import {
  DEFAULT_SEAMS_COOLDOWN_MS,
  DEFAULT_SEAMS_PROBE_LEASE_TTL_MS,
  DEFAULT_SEAMS_STAGNATION_UNFREEZE_THRESHOLD,
  isSameSeamsModelRef,
  isSeamsDegradedForModel,
  isSeamsVerifiedForModel,
  isValidSeamsTargetId,
  matchesSeamsNonModelScope,
  materializeSeamsPatchesInMemory,
  probeSeamsEditableScope,
  validateSeamsAtomicTargetPatches,
  type MaterializedSeamsOverlay,
  type SeamsTargetValidationIssue,
} from "./seams-scope-probe.ts";
import {
  initSeamsDatabaseSchema,
  isSupersededByStillActiveProposalInDb,
  makeTargetState,
  purgeSeamsCompartmentInTx,
  reconcileRetractedSeamsEvidenceInTx,
  restoreCrossTargetSupersededRevisionsInTx,
  verifySeamsProbeAndSupportingMemoriesInDb,
  type PersistedScopeProbeLease,
  type ProposalRow,
  type RevisionRow,
  type RevisionTelemetryRow,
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

export class SeamsComponentConflictError extends Error {
  readonly code = "SeamsComponentConflict";
  readonly conflictReport: SeamsConflictReport;
  constructor(message: string, conflictReport: SeamsConflictReport) {
    super(`SeamsComponentConflict: ${message}`);
    this.name = "SeamsComponentConflictError";
    this.conflictReport = conflictReport;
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
   * Read-only preflight verification for autonomous `SEAMS Proposer` before dispatching any LLM call:
   * verifies `probeId` lease + live target actionable scope + same-Space active `supportingMemoryIds`.
   */
  preflightProposalDraft(params: {
    readonly spaceId: string;
    readonly compartmentId: string;
    readonly probeId: string;
    readonly authorityEpoch?: number | null;
    readonly supportingMemoryIds?: readonly string[];
    readonly strictCompartmentIds?: ReadonlySet<string>;
  }):
    | {
        readonly ok: true;
        readonly lease: PersistedScopeProbeLease;
        readonly editableTargetIds: readonly string[];
        readonly authorizedUnfrozen: ReadonlySet<string>;
        readonly maxTargets: number;
        readonly targetStates: Map<string, SeamsTargetControlState>;
      }
    | { readonly ok: false; readonly issues: readonly SeamsTargetValidationIssue[] } {
    const now = this.nowMs();
    const targetStates = this.getTargetStateMap(params.spaceId);
    const verified = verifySeamsProbeAndSupportingMemoriesInDb({
      db: this.db,
      spaceId: params.spaceId,
      compartmentId: params.compartmentId,
      probeId: params.probeId,
      requireProbeId: true,
      authorityEpoch: params.authorityEpoch,
      supportingMemoryIds: params.supportingMemoryIds ?? [],
      strictCompartmentIds: params.strictCompartmentIds,
      targetStates,
      getScopeProbeLease: (sid, pid) => this.getScopeProbeLease(sid, pid),
      nowMs: now,
    });
    if (!verified.ok || !verified.lease || !verified.editableTargetIds) {
      return { ok: false, issues: verified.ok ? [] : verified.issues };
    }
    return {
      ok: true,
      lease: verified.lease,
      editableTargetIds: verified.editableTargetIds,
      authorizedUnfrozen: verified.authorizedUnfrozen,
      maxTargets: verified.maxTargets,
      targetStates,
    };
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
    readonly rawSupersedesTargetIds?: readonly unknown[];
    readonly rationale: string;
    readonly contributorBotIds?: readonly string[];
    readonly botCompartments?: ReadonlyMap<string, string>;
    readonly supportingMemoryIds?: readonly string[];
    readonly strictCompartmentIds?: ReadonlySet<string>;
    readonly basePolicy?: S2SoftHarnessPolicy;
    readonly maxActiveCharsCeiling?: number;
  }):
    | {
        readonly ok: true;
        readonly proposal: SeamsEvolutionProposal;
        readonly conflictReport: SeamsConflictReport;
        readonly issues: readonly [];
      }
    | { readonly ok: false; readonly proposal: null; readonly issues: readonly SeamsTargetValidationIssue[] } {
    return this.runInTx(() => {
      const now = this.nowMs();
      const targetStates = this.getTargetStateMap(params.spaceId);
      const precheck = verifySeamsProbeAndSupportingMemoriesInDb({
        db: this.db,
        spaceId: params.spaceId,
        compartmentId: params.compartmentId,
        probeId: params.probeId,
        authorityEpoch: params.authorityEpoch,
        supportingMemoryIds: params.supportingMemoryIds ?? [],
        strictCompartmentIds: params.strictCompartmentIds,
        targetStates,
        getScopeProbeLease: (sid, pid) => this.getScopeProbeLease(sid, pid),
        nowMs: now,
      });
      if (!precheck.ok) {
        return { ok: false, proposal: null, issues: precheck.issues };
      }
      const supportingMemoryIds = [...precheck.dedupedSupportingMemoryIds];

      // 3. Validate `supersedesTargetIds` FIRST (B1 pinned anchors, M7 >16 cap & cooldown, M6 knob base policy)
      const cleanSupersedesTargetIds: string[] = [];
      const seenSup = new Set<string>();
      const supIssues: SeamsTargetValidationIssue[] = [];
      const rawSupList = params.rawSupersedesTargetIds ?? [];

      for (let i = 0; i < rawSupList.length; i += 1) {
        const rawTid = rawSupList[i];
        const tid = typeof rawTid === "string" ? rawTid.trim() : "";
        if (!tid || !isValidSeamsTargetId(tid)) {
          supIssues.push({
            index: i,
            code: "invalid_supersedes_target",
            targetId: tid || undefined,
            message: `supersedesTargetIds[${i}] ('${String(rawTid)}') is not a valid evolvable SEAMS targetId.`,
          });
          continue;
        }
        if (seenSup.has(tid)) continue;
        const supSt = targetStates.get(tid);
        if (supSt?.mode === "cooldown" && supSt.cooldownUntilMs !== null && now < supSt.cooldownUntilMs) {
          supIssues.push({
            index: i,
            code: "invalid_supersedes_target",
            targetId: tid,
            message: `supersedesTargetIds[${i}] ('${tid}') is currently in cooldown quarantine until ${supSt.cooldownUntilMs}.`,
          });
          continue;
        }
        const activePeer = this.getActiveRevisionForTarget(params.spaceId, tid);
        if (!activePeer) {
          supIssues.push({
            index: i,
            code: "invalid_supersedes_target",
            targetId: tid,
            message: `supersedesTargetIds[${i}] ('${tid}') is not a currently active revision in Space '${params.spaceId}'.`,
          });
          continue;
        }
        if (this.isRevisionPinnedInTx(params.spaceId, tid, activePeer.revision)) {
          supIssues.push({
            index: i,
            code: "invalid_supersedes_target",
            targetId: tid,
            message: `supersedesTargetIds[${i}] ('${tid}') is pinned by human as a protected anchor and cannot be superseded without explicit unpin.`,
          });
          continue;
        }
        seenSup.add(tid);
        cleanSupersedesTargetIds.push(tid);
      }
      if (cleanSupersedesTargetIds.length > 16) {
        supIssues.push({
          index: 16,
          code: "invalid_supersedes_target",
          message: `supersedesTargetIds exceeds maximum of 16 targets (${cleanSupersedesTargetIds.length} > 16).`,
        });
      }
      if (supIssues.length > 0) {
        return { ok: false, proposal: null, issues: supIssues };
      }

      // 4. Materialize effective Space policy AFTER excluding superseded targets (M6) + validate atomic target locks
      const remainingActives = this.listActiveRevisions(params.spaceId).filter((r) => !seenSup.has(r.targetId));
      const baseOverlayWithoutSuperseded = materializeSeamsPatchesInMemory({
        basePolicy: params.basePolicy,
        patches: remainingActives.map((r) => r.patch),
      });
      const validation = validateSeamsAtomicTargetPatches({
        rawPatches: params.rawPatches,
        probedEditableTargetIds: precheck.editableTargetIds,
        authorizedUnfrozenTargetIds: precheck.authorizedUnfrozen,
        targetStates,
        basePolicy: baseOverlayWithoutSuperseded.policy,
        maxTargets: precheck.maxTargets,
        nowMs: now,
      });
      if (!validation.ok) return { ok: false, proposal: null, issues: validation.issues };

      const patchTargetSet = new Set(validation.patches.map((p) => p.targetId));
      for (let i = 0; i < cleanSupersedesTargetIds.length; i += 1) {
        const tid = cleanSupersedesTargetIds[i]!;
        if (patchTargetSet.has(tid)) {
          supIssues.push({
            index: i,
            code: "invalid_supersedes_target",
            targetId: tid,
            message: `supersedesTargetIds[${i}] ('${tid}') cannot reference a target already modified in patches.`,
          });
        }
      }
      if (supIssues.length > 0) {
        return { ok: false, proposal: null, issues: supIssues };
      }

      const baseRevisionByTarget: Record<string, number> = {};
      for (const p of validation.patches) {
        baseRevisionByTarget[p.targetId] = this.getActiveRevisionForTarget(params.spaceId, p.targetId)?.revision ?? 0;
      }
      for (const supTid of cleanSupersedesTargetIds) {
        baseRevisionByTarget[supTid] = this.getActiveRevisionForTarget(params.spaceId, supTid)?.revision ?? 0;
      }

      const conflictReport = analyzeSeamsCandidateConflicts({
        candidatePatches: validation.patches,
        activeRevisions: this.listActiveRevisions(params.spaceId),
        supersedesTargetIds: cleanSupersedesTargetIds,
        maxActiveCharsCeiling: params.maxActiveCharsCeiling,
        basePolicy: params.basePolicy,
      });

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
        supersedesTargetIds: cleanSupersedesTargetIds,
        probedEditableTargetIds: [...(precheck.editableTargetIds ?? [])],
        authorizedUnfrozenTargetIds: [...precheck.authorizedUnfrozen],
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
      if (precheck.supportingMemoryRefs.length > 0) {
        addArtifactMemorySupportEdgesInDb(this.db, {
          artifactKind: "seams_proposal",
          artifactId: proposal.id,
          artifactSpaceId: proposal.spaceId,
          artifactCompartmentId: proposal.compartmentId,
          groupId: proposal.id,
          supportingEntries: precheck.supportingMemoryRefs,
          nowMs: now,
        });
      }
      return { ok: true, proposal, conflictReport, issues: [] };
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
    for (const supTid of existing.supersedesTargetIds) {
      const supSt = stateMap.get(supTid);
      if (supSt?.mode === "cooldown" && supSt.cooldownUntilMs !== null && now < supSt.cooldownUntilMs) {
        throw new SeamsReplayGateBlockedError(
          `Superseded target '${supTid}' is currently in cooldown quarantine until ${supSt.cooldownUntilMs}`,
        );
      }
      const curSupRev = this.getActiveRevisionForTarget(spaceId, supTid)?.revision ?? 0;
      if (curSupRev === 0) {
        throw new SeamsReplayGateBlockedError(`Superseded target '${supTid}' is no longer active in Space '${spaceId}'`);
      }
      if (this.isRevisionPinnedInTx(spaceId, supTid, curSupRev)) {
        throw new SeamsReplayGateBlockedError(
          `Superseded target '${supTid}' is pinned by human as a protected anchor and cannot be superseded`,
        );
      }
      const expectedSupBase = existing.baseRevisionByTarget[supTid];
      if (expectedSupBase !== undefined && curSupRev !== expectedSupBase) {
        throw new SeamsReplayGateBlockedError(
          `Superseded target '${supTid}' baseline drifted from r${expectedSupBase} to r${curSupRev}`,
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
    readonly maxActiveCharsCeiling?: number;
    readonly basePolicy?: S2SoftHarnessPolicy;
  }): {
    readonly proposal: SeamsEvolutionProposal;
    readonly revisions: readonly SeamsActiveRevision[];
    readonly frozenStates: readonly SeamsTargetControlState[];
    readonly supersededRevisions: readonly SeamsActiveRevision[];
    readonly unlockedStates: readonly SeamsTargetControlState[];
    readonly conflictReport: SeamsConflictReport;
  } {
    const now = this.nowMs();
    const outcome = this.runInTx(
      ():
        | {
            ok: true;
            proposal: SeamsEvolutionProposal;
            revisions: SeamsActiveRevision[];
            frozenStates: SeamsTargetControlState[];
            supersededRevisions: SeamsActiveRevision[];
            unlockedStates: SeamsTargetControlState[];
            conflictReport: SeamsConflictReport;
          }
        | { ok: false; kind: "gate_blocked"; blockedMessage: string }
        | { ok: false; kind: "component_conflict"; blockedMessage: string; conflictReport: SeamsConflictReport } => {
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
            kind: "gate_blocked",
            blockedMessage: `Proposal '${proposal.id}' cannot be promoted without a passing 3-task draft-level behavioral replay (status=${proposal.status}, verification=${proposal.verificationStatus})`,
          };
        }

        const propSupport = evaluateArtifactMemorySupportInDb(this.db, {
          artifactKind: "seams_proposal", artifactIds: [proposal.id], artifactSpaceId: params.spaceId, strictCompartmentIds: params.strictCompartmentIds,
        });
        if (propSupport.get(proposal.id)?.hasBrokenGroup) {
          this.saveProposalInTx({ ...proposal, status: "rejected", updatedAtMs: now, resolvedAtMs: now });
          return { ok: false, kind: "gate_blocked", blockedMessage: `Proposal '${proposal.id}' lost its supporting memory basis before promotion` };
        }

        const stateMap = this.getTargetStateMap(params.spaceId);
        const unfrozenSet = new Set(proposal.authorizedUnfrozenTargetIds);
        for (const patch of proposal.patches) {
          const st = stateMap.get(patch.targetId);
          if (st?.mode === "cooldown" && st.cooldownUntilMs !== null && now < st.cooldownUntilMs) {
            return { ok: false, kind: "gate_blocked", blockedMessage: `Target '${patch.targetId}' is currently in cooldown quarantine until ${st.cooldownUntilMs}` };
          }
          if (st?.mode === "frozen" && !unfrozenSet.has(patch.targetId)) {
            return { ok: false, kind: "gate_blocked", blockedMessage: `Target '${patch.targetId}' is frozen and cannot be overwritten by proposal '${proposal.id}'` };
          }
          const curRev = this.getActiveRevisionForTarget(params.spaceId, patch.targetId)?.revision ?? 0;
          const expectedBase = proposal.baseRevisionByTarget[patch.targetId];
          if (expectedBase !== undefined && curRev !== expectedBase) {
            this.saveProposalInTx({ ...proposal, status: "superseded", updatedAtMs: now, resolvedAtMs: now });
            return { ok: false, kind: "gate_blocked", blockedMessage: `StaleProposalBaselineDrift: target '${patch.targetId}' moved from r${expectedBase} to r${curRev}` };
          }
        }

        const peersToSupersede: SeamsActiveRevision[] = [];
        for (const supTid of proposal.supersedesTargetIds) {
          const supSt = stateMap.get(supTid);
          if (supSt?.mode === "cooldown" && supSt.cooldownUntilMs !== null && now < supSt.cooldownUntilMs) {
            return {
              ok: false,
              kind: "gate_blocked",
              blockedMessage: `Superseded target '${supTid}' is currently in cooldown quarantine until ${supSt.cooldownUntilMs}`,
            };
          }
          const curSupActive = this.getActiveRevisionForTarget(params.spaceId, supTid);
          if (!curSupActive) {
            return {
              ok: false,
              kind: "gate_blocked",
              blockedMessage: `Superseded target '${supTid}' is no longer active in Space '${params.spaceId}'`,
            };
          }
          if (this.isRevisionPinnedInTx(params.spaceId, supTid, curSupActive.revision)) {
            return {
              ok: false,
              kind: "gate_blocked",
              blockedMessage: `Superseded target '${supTid}' is pinned by human as a protected anchor and cannot be superseded`,
            };
          }
          const expectedSupBase = proposal.baseRevisionByTarget[supTid];
          if (expectedSupBase !== undefined && curSupActive.revision !== expectedSupBase) {
            this.saveProposalInTx({ ...proposal, status: "superseded", updatedAtMs: now, resolvedAtMs: now });
            return {
              ok: false,
              kind: "gate_blocked",
              blockedMessage: `StaleProposalBaselineDrift: superseded target '${supTid}' moved from r${expectedSupBase} to r${curSupActive.revision}`,
            };
          }
          peersToSupersede.push(curSupActive);
        }

        // L5 + P3-A: Re-validate atomic patch invariants (volatile timestamps, template placeholders, hard ceilings)
        // against post-supersession effective basePolicy so legacy pre-upgrade proposals cannot bypass P4 gates!
        const liveActives = this.listActiveRevisions(params.spaceId);
        const supSetForVal = new Set(proposal.supersedesTargetIds);
        const candSetForVal = new Set(proposal.patches.map((p) => p.targetId));
        const effectiveBasePolicyForVal = materializeSeamsPatchesInMemory({
          basePolicy: params.basePolicy,
          patches: liveActives
            .filter((r) => !supSetForVal.has(r.targetId) && !candSetForVal.has(r.targetId))
            .map((r) => r.patch),
        }).policy;
        const patchRecheck = validateSeamsAtomicTargetPatches({
          rawPatches: proposal.patches,
          probedEditableTargetIds:
            proposal.probedEditableTargetIds.length > 0 ? proposal.probedEditableTargetIds : undefined,
          authorizedUnfrozenTargetIds: unfrozenSet,
          targetStates: stateMap,
          basePolicy: effectiveBasePolicyForVal,
          maxTargets: Math.max(1, proposal.patches.length),
          nowMs: now,
        });
        if (!patchRecheck.ok) {
          return {
            ok: false,
            kind: "gate_blocked",
            blockedMessage: `Proposal '${proposal.id}' failed promotion patch re-validation: ${patchRecheck.issues.map((i) => `${i.code}(${i.message})`).join("; ")}`,
          };
        }

        const conflictReport = analyzeSeamsCandidateConflicts({
          candidatePatches: proposal.patches,
          candidateReuseScope: proposal.replayReport.reuseScope,
          activeRevisions: liveActives,
          supersedesTargetIds: proposal.supersedesTargetIds,
          maxActiveCharsCeiling: params.maxActiveCharsCeiling,
          basePolicy: params.basePolicy,
        });
        if (conflictReport.blocking) {
          const reasons = conflictReport.conflicts
            .filter((c) => c.severity === "hard_conflict" || c.severity === "budget_bloat")
            .map((c) => `${c.severity}(${c.conflictingTargetId ?? c.candidateTargetId}): ${c.reason}`)
            .join("; ");
          return {
            ok: false,
            kind: "component_conflict",
            conflictReport,
            blockedMessage: reasons || "Unresolved component conflict or soft-injection budget bloat",
          };
        }

        // 1. Atomically supersede declared peer revisions & unlock their target states back to `editable`
        const supersededRevisions: SeamsActiveRevision[] = [];
        const unlockedStates: SeamsTargetControlState[] = [];
        for (const peerRev of peersToSupersede) {
          const updatedPeer = this.updateRevisionInTx({
            ...peerRev,
            status: "superseded",
            supersededByProposalId: proposal.id,
            updatedAtMs: now,
          });
          supersededRevisions.push(updatedPeer);
          unlockedStates.push(
            this.upsertTargetStateInTx(
              makeTargetState({
                spaceId: params.spaceId,
                compartmentId: peerRev.compartmentId,
                targetId: peerRev.targetId,
                targetKind: peerRev.targetKind,
                mode: "editable",
                activeRevision: 0,
                stagnationCount: 0,
                updatedAtMs: now,
              }),
            ),
          );
        }

        // 2. Initialize baseline token averages from 3-task paired replay report
        const comps = proposal.replayReport.taskComparisons;
        const baselineInputAvg =
          comps.length > 0
            ? Number((comps.reduce((s, tc) => s + tc.baseline.inputTokens, 0) / comps.length).toFixed(2))
            : 0;
        const baselineOutputAvg =
          comps.length > 0
            ? Number((comps.reduce((s, tc) => s + tc.baseline.outputTokens, 0) / comps.length).toFixed(2))
            : 0;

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
              this.updateRevisionInTx({ ...activeRow, status: "superseded", supersededByProposalId: null, updatedAtMs: now });
            }
          }

          const stampedReuseScope = {
            ...proposal.replayReport.reuseScope,
            verifiedModels: (proposal.replayReport.reuseScope.verifiedModels.length > 0
              ? proposal.replayReport.reuseScope.verifiedModels
              : [{ provider: proposal.replayReport.provider, modelId: proposal.replayReport.modelId }]
            )
              .map((m) => ({
                provider: m.provider,
                modelId: m.modelId,
                verifiedAtMs: m.verifiedAtMs ?? proposal.replayReport!.evaluatedAtMs ?? now,
              }))
              .slice(-16),
            degradedModels: proposal.replayReport.reuseScope.degradedModels.slice(-16),
          };
          const rev = SeamsActiveRevisionSchema.parse({
            id: `seamsrev_${crypto.randomBytes(8).toString("hex")}`,
            spaceId: params.spaceId, compartmentId: proposal.compartmentId, targetId: patch.targetId, targetKind: patch.kind,
            revision: nextRevNum, proposalId: proposal.id, status: "active", patch, reuseScope: stampedReuseScope,
            contributorBotIds: proposal.contributorBotIds, supersededByProposalId: null, retirementReason: null, retiredAtMs: null,
            createdAtMs: now, updatedAtMs: now,
          });
          this.db
            .prepare(`INSERT INTO seams_active_revisions(id, space_id, compartment_id, target_id, revision, proposal_id, status, revision_json, contributor_bot_ids_json, created_at_ms, updated_at_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
            .run(rev.id, rev.spaceId, rev.compartmentId, rev.targetId, rev.revision, rev.proposalId, rev.status, JSON.stringify(rev), JSON.stringify(rev.contributorBotIds), rev.createdAtMs, rev.updatedAtMs);
          this.recordProvenanceInTx("revision", rev.id, rev.compartmentId, rev.contributorBotIds, params.botCompartments);
          this.ensureTelemetryRowInTx({
            spaceId: rev.spaceId,
            compartmentId: rev.compartmentId,
            targetId: rev.targetId,
            revision: rev.revision,
            baselineInputTokensAvg: baselineInputAvg,
            baselineOutputTokensAvg: baselineOutputAvg,
            nowMs: now,
          });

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
        return {
          ok: true,
          proposal: promotedProposal,
          revisions: promotedRevs,
          frozenStates,
          supersededRevisions,
          unlockedStates,
          conflictReport,
        };
      },
    );

    if (!outcome.ok) {
      if (outcome.kind === "component_conflict") {
        throw new SeamsComponentConflictError(outcome.blockedMessage, outcome.conflictReport);
      }
      throw new SeamsReplayGateBlockedError(outcome.blockedMessage);
    }
    return {
      proposal: outcome.proposal,
      revisions: outcome.revisions,
      frozenStates: outcome.frozenStates,
      supersededRevisions: outcome.supersededRevisions,
      unlockedStates: outcome.unlockedStates,
      conflictReport: outcome.conflictReport,
    };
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

  listRetiredRevisions(spaceId: string): SeamsActiveRevision[] {
    const rows = this.db
      .prepare(`SELECT * FROM seams_active_revisions WHERE space_id = ? AND status = 'retired' ORDER BY target_id ASC, revision DESC`)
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
    readonly skipCrossTargetRestore?: boolean;
    readonly maxActiveCharsCeiling?: number;
    readonly basePolicy?: S2SoftHarnessPolicy;
    readonly strictCompartmentIds?: ReadonlySet<string>;
    readonly now: number;
  }): {
    readonly previousRevision: number;
    readonly activeRevision: number;
    readonly restored: SeamsActiveRevision | null;
    readonly targetState: SeamsTargetControlState | null;
    readonly restoredSupersededTargets: ReadonlyArray<{ readonly targetId: string; readonly fromRevision: number; readonly toRevision: number }>;
  } {
    if (!isValidSeamsTargetId(params.targetId)) {
      throw new SeamsStoreError("InvalidSeamsTargetId", `Malformed or unsupported targetId '${params.targetId}'`);
    }
    const history = this.listRevisionHistory(params.spaceId, params.targetId);
    const existingState = this.getTargetStateMap(params.spaceId).get(params.targetId) ?? null;
    if (history.length === 0 && !existingState) {
      if (params.allowMissingTargetNoop) {
        return { previousRevision: 0, activeRevision: 0, restored: null, targetState: null, restoredSupersededTargets: [] };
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
        dm && !curActive.reuseScope.degradedModels.some((m) => isSameSeamsModelRef(m, dm))
          ? [...curActive.reuseScope.degradedModels, { provider: dm.provider, modelId: dm.modelId }].slice(-16)
          : curActive.reuseScope.degradedModels;
      const nextVerified = dm
        ? curActive.reuseScope.verifiedModels.filter((m) => !isSameSeamsModelRef(m, dm))
        : curActive.reuseScope.verifiedModels;
      this.updateRevisionInTx({
        ...curActive,
        status: "rolled_back",
        supersededByProposalId: null,
        reuseScope: {
          ...curActive.reuseScope,
          verifiedModels: nextVerified,
          degradedModels: nextDegraded,
        },
        updatedAtMs: params.now,
      });
    }

    let fallback: SeamsActiveRevision | null = null;
    if (params.targetRevision === 0) {
      fallback = null;
    } else if (params.targetRevision !== undefined) {
      const cand = history.find((r) => r.revision === params.targetRevision) ?? null;
      if (!cand) throw new SeamsStoreError("SeamsRevisionNotFound", `${params.targetId}@r${params.targetRevision}`);
      if (cand.status === "retired") {
        throw new SeamsStoreError(
          "SeamsRevisionRetired",
          `Cannot rollback directly to retired '${params.targetId}@r${params.targetRevision}'; use POST /revisions/:targetId/restore-retired`,
        );
      }
      if (cand.status === "archived" || revSupport.get(cand.id)?.hasBrokenGroup) {
        throw new SeamsReplayGateBlockedError(
          `Cannot restore '${params.targetId}@r${params.targetRevision}': supporting memory basis has been retracted`,
        );
      }
      if (isSupersededByStillActiveProposalInDb(this.db, params.spaceId, cand)) {
        throw new SeamsReplayGateBlockedError(
          `Cannot restore '${params.targetId}@r${params.targetRevision}': still superseded by active proposal '${cand.supersededByProposalId}'`,
        );
      }
      const conflictReport = analyzeSeamsCandidateConflicts({
        candidatePatches: [cand.patch],
        candidateReuseScope: cand.reuseScope,
        activeRevisions: this.listActiveRevisions(params.spaceId),
        maxActiveCharsCeiling: params.maxActiveCharsCeiling,
        basePolicy: params.basePolicy,
      });
      if (conflictReport.blocking) {
        const reasons = conflictReport.conflicts
          .filter((c) => c.severity === "hard_conflict" || c.severity === "budget_bloat")
          .map((c) => `${c.severity}(${c.conflictingTargetId ?? c.candidateTargetId}): ${c.reason}`)
          .join("; ");
        throw new SeamsComponentConflictError(
          reasons || `Restoring '${params.targetId}@r${cand.revision}' causes a component conflict or soft-injection budget bloat`,
          conflictReport,
        );
      }
      fallback = cand;
    } else {
      const remainingActives = this.listActiveRevisions(params.spaceId);
      fallback =
        history.find(
          (r) =>
            r.revision < previousRevision &&
            r.status === "superseded" &&
            !revSupport.get(r.id)?.hasBrokenGroup &&
            !isSupersededByStillActiveProposalInDb(this.db, params.spaceId, r) &&
            !analyzeSeamsCandidateConflicts({
              candidatePatches: [r.patch],
              candidateReuseScope: r.reuseScope,
              activeRevisions: remainingActives,
              maxActiveCharsCeiling: params.maxActiveCharsCeiling,
              basePolicy: params.basePolicy,
            }).blocking,
        ) ?? null;
    }
    if (fallback) {
      fallback = this.updateRevisionInTx({
        ...fallback,
        status: "active",
        supersededByProposalId: null,
        retirementReason: null,
        retiredAtMs: null,
        updatedAtMs: params.now,
      });
    }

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

    const restoredSupersededTargets =
      curActive && !params.skipCrossTargetRestore
        ? restoreCrossTargetSupersededRevisionsInTx({
            db: this.db,
            spaceId: params.spaceId,
            deactivatedProposalIds: [curActive.proposalId],
            strictCompartmentIds: params.strictCompartmentIds,
            maxActiveCharsCeiling: params.maxActiveCharsCeiling,
            basePolicy: params.basePolicy,
            nowMs: params.now,
            listActiveRevisions: (sid) => this.listActiveRevisions(sid),
            getTargetStateMap: (sid) => this.getTargetStateMap(sid),
            updateRevision: (r) => this.updateRevisionInTx(r),
            upsertTargetState: (st) => this.upsertTargetStateInTx(st),
          })
        : [];

    return { previousRevision, activeRevision, restored: fallback, targetState, restoredSupersededTargets };
  }

  rollbackTargetRevision(params: {
    readonly spaceId: string;
    readonly compartmentId: string;
    readonly targetId: string;
    readonly targetRevision?: number;
    readonly enterCooldownMs?: number;
    readonly reason?: string;
    readonly maxActiveCharsCeiling?: number;
    readonly basePolicy?: S2SoftHarnessPolicy;
    readonly strictCompartmentIds?: ReadonlySet<string>;
  }): {
    readonly previousRevision: number;
    readonly activeRevision: number;
    readonly restored: SeamsActiveRevision | null;
    readonly targetState: SeamsTargetControlState;
    readonly restoredSupersededTargets: ReadonlyArray<{ readonly targetId: string; readonly fromRevision: number; readonly toRevision: number }>;
  } {
    const now = this.nowMs();
    return this.runInTx(() => {
      const rb = this.rollbackTargetRevisionInTx({ ...params, now });
      return { ...rb, targetState: rb.targetState! };
    });
  }

  /**
   * Atomically reconciles cross-model 3-task replay results when switching `(provider, modelId)`:
   * - Compatible (`breaks === 0` & all tasks pass): records `(provider, modelId, verifiedAtMs)` in `verifiedModels`
   *   and removes any stale degradation flag for that model.
   * - Incompatible:
   *   - `onIncompatible === "isolate_model"` (default when `cooldownMs` is omitted): records `(provider, modelId)` in
   *     `degradedModels` while keeping the revision `active` for healthy verified models (non-destructive runtime isolation).
   *   - `onIncompatible === "rollback"` (or when `cooldownMs` is supplied without `onIncompatible`): marks `degradedModels`,
   *     rolls back to clean `superseded` revision, and enters cooldown.
   */
  reconcileModelSwitchReplay(params: {
    readonly spaceId: string;
    readonly compartmentId: string;
    readonly provider: string;
    readonly modelId: string;
    readonly targetIds?: readonly string[];
    readonly expectedRevisions?: ReadonlyMap<string, number> | Readonly<Record<string, number>>;
    readonly report: SeamsThreeTaskReplayReport;
    readonly onIncompatible?: "isolate_model" | "rollback";
    readonly cooldownMs?: number;
    readonly strictCompartmentIds?: ReadonlySet<string>;
  }): {
    readonly compatible: boolean;
    readonly mode: "verified" | "isolate_model" | "rollback";
    readonly verifiedTargetIds: readonly string[];
    readonly degradedIsolatedTargetIds: readonly string[];
    readonly rolledBackTargets: ReadonlyArray<{ readonly targetId: string; readonly fromRevision: number; readonly toRevision: number }>;
    readonly staleSkippedTargetIds: readonly string[];
  } {
    const now = this.nowMs();
    const targetRef = { provider: params.provider, modelId: params.modelId };
    const readExpectedRev = (tid: string): number | undefined => {
      if (!params.expectedRevisions) return undefined;
      if (params.expectedRevisions instanceof Map) {
        return params.expectedRevisions.get(tid);
      }
      return (params.expectedRevisions as Readonly<Record<string, number>>)[tid];
    };
    const expectedKeys: string[] = params.expectedRevisions
      ? params.expectedRevisions instanceof Map
        ? [...params.expectedRevisions.keys()]
        : Object.keys(params.expectedRevisions)
      : [];

    return this.runInTx(() => {
      const liveFiltered = this.listActiveRevisions(params.spaceId).filter(
        (r) => !params.targetIds || params.targetIds.length === 0 || params.targetIds.includes(r.targetId),
      );
      const staleSkippedSet = new Set<string>();
      const actives: SeamsActiveRevision[] = [];
      for (const rev of liveFiltered) {
        if (params.expectedRevisions !== undefined) {
          const exp = readExpectedRev(rev.targetId);
          if (exp === undefined || rev.revision !== exp) {
            staleSkippedSet.add(rev.targetId);
            continue;
          }
        }
        actives.push(rev);
      }
      const liveActiveTidSet = new Set(liveFiltered.map((r) => r.targetId));
      for (const expTid of expectedKeys) {
        if (!liveActiveTidSet.has(expTid)) staleSkippedSet.add(expTid);
      }
      const staleSkippedTargetIds = [...staleSkippedSet];

      if (actives.length === 0) {
        const passedReport =
          params.report.breaks === 0 && params.report.taskComparisons.every((tc) => tc.candidate.passed);
        const emptyMode = passedReport
          ? ("verified" as const)
          : (params.onIncompatible ?? (params.cooldownMs !== undefined ? ("rollback" as const) : ("isolate_model" as const)));
        return {
          compatible: passedReport,
          mode: emptyMode,
          verifiedTargetIds: [],
          degradedIsolatedTargetIds: [],
          rolledBackTargets: [],
          staleSkippedTargetIds,
        };
      }

      if (params.report.breaks === 0 && params.report.taskComparisons.every((tc) => tc.candidate.passed)) {
        const verifiedTargetIds: string[] = [];
        for (const rev of actives) {
          const filteredVerified = rev.reuseScope.verifiedModels.filter((m) => !isSameSeamsModelRef(m, targetRef));
          this.updateRevisionInTx({
            ...rev,
            reuseScope: {
              ...rev.reuseScope,
              verifiedModels: [
                ...filteredVerified,
                { provider: params.provider, modelId: params.modelId, verifiedAtMs: now },
              ].slice(-16),
              degradedModels: rev.reuseScope.degradedModels.filter((m) => !isSameSeamsModelRef(m, targetRef)),
            },
            updatedAtMs: now,
          });
          verifiedTargetIds.push(rev.targetId);
        }
        return {
          compatible: true,
          mode: "verified" as const,
          verifiedTargetIds,
          degradedIsolatedTargetIds: [],
          rolledBackTargets: [],
          staleSkippedTargetIds,
        };
      }

      const effectiveMode =
        params.onIncompatible ?? (params.cooldownMs !== undefined ? "rollback" : "isolate_model");
      if (effectiveMode === "isolate_model") {
        const degradedIsolatedTargetIds: string[] = [];
        for (const rev of actives) {
          const filteredDegraded = rev.reuseScope.degradedModels.filter((m) => !isSameSeamsModelRef(m, targetRef));
          const nextDegraded = [...filteredDegraded, { provider: params.provider, modelId: params.modelId }].slice(-16);
          this.updateRevisionInTx({
            ...rev,
            reuseScope: {
              ...rev.reuseScope,
              verifiedModels: rev.reuseScope.verifiedModels.filter((m) => !isSameSeamsModelRef(m, targetRef)),
              degradedModels: nextDegraded,
            },
            updatedAtMs: now,
          });
          degradedIsolatedTargetIds.push(rev.targetId);
        }
        return {
          compatible: false,
          mode: "isolate_model" as const,
          verifiedTargetIds: [],
          degradedIsolatedTargetIds,
          rolledBackTargets: [],
          staleSkippedTargetIds,
        };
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
        rolledBackTargets.push(...rb.restoredSupersededTargets);
      }
      return {
        compatible: false,
        mode: "rollback" as const,
        verifiedTargetIds: [],
        degradedIsolatedTargetIds: [],
        rolledBackTargets,
        staleSkippedTargetIds,
      };
    });
  }

  /**
   * Sovereign human override clearing a `(provider, modelId)` degradation quarantine marker strictly from the
   * currently `active` revision of `targetId` (consistent with `setRevisionPinned`).
   */
  clearDegradedModel(params: {
    readonly spaceId: string;
    readonly targetId: string;
    readonly provider: string;
    readonly modelId: string;
    readonly revision?: number;
  }): { readonly revision: SeamsActiveRevision; readonly cleared: boolean } {
    if (!isValidSeamsTargetId(params.targetId)) {
      throw new SeamsStoreError("InvalidSeamsTargetId", `Malformed or unsupported targetId '${params.targetId}'`);
    }
    const now = this.nowMs();
    const targetModelRef = { provider: params.provider, modelId: params.modelId };
    return this.runInTx(() => {
      const active = this.getActiveRevisionForTarget(params.spaceId, params.targetId);
      if (!active || (params.revision !== undefined && active.revision !== params.revision)) {
        throw new SeamsStoreError(
          "SeamsRevisionNotFound",
          `Active revision '${params.targetId}${params.revision !== undefined ? `@r${params.revision}` : ""}' not found in Space '${params.spaceId}'`,
        );
      }
      const nextDegraded = active.reuseScope.degradedModels.filter((m) => !isSameSeamsModelRef(m, targetModelRef));
      const cleared = nextDegraded.length !== active.reuseScope.degradedModels.length;
      const updated = cleared
        ? this.updateRevisionInTx({
            ...active,
            reuseScope: {
              ...active.reuseScope,
              degradedModels: nextDegraded,
            },
            updatedAtMs: now,
          })
        : active;
      return { revision: updated, cleared };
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
      this.recordUserOverrideInTx({
        spaceId: params.spaceId,
        targetIds: params.targetIds,
        now,
      });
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
          ...(params.restoreToBaseline ? { targetRevision: 0, skipCrossTargetRestore: true } : {}),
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
        results.push(...rb.restoredSupersededTargets);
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
        getTargetStateMap: (sid) => this.getTargetStateMap(sid),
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
  }): MaterializedSeamsOverlay & {
    readonly appliedRevisions: ReadonlyArray<{ readonly targetId: string; readonly revision: number }>;
    readonly excludedDegradedTargetIds: readonly string[];
  } {
    const nonModelScope = { profile: params.profile, targetRef: params.targetRef };
    const matchingRevs: SeamsActiveRevision[] = [];
    const excludedDegradedTargetIds: string[] = [];

    for (const rev of this.listActiveRevisions(params.spaceId)) {
      if (!matchesSeamsNonModelScope(rev.reuseScope, nonModelScope)) continue;
      if (isSeamsDegradedForModel(rev.reuseScope, params.provider, params.modelId)) {
        excludedDegradedTargetIds.push(rev.targetId);
        continue;
      }
      matchingRevs.push(rev);
    }

    const overlay = materializeSeamsPatchesInMemory({
      basePromptBundle: params.basePromptBundle,
      basePolicy: params.basePolicy,
      patches: matchingRevs.map((rev) => rev.patch),
    });
    const appliedSet = new Set(overlay.appliedTargetIds);
    const appliedRevisions = matchingRevs
      .filter((rev) => appliedSet.has(rev.targetId))
      .map((rev) => ({ targetId: rev.targetId, revision: rev.revision }));
    return { ...overlay, appliedRevisions, excludedDegradedTargetIds };
  }

  /** Alias of `resolveApplicableOverlayForTurn` resolving the per-turn model-isolated SEAMS overlay. */
  resolveEffectiveOverlay(params: {
    readonly spaceId: string;
    readonly basePromptBundle?: S2PromptBundle;
    readonly basePolicy?: S2SoftHarnessPolicy;
    readonly profile?: string | null;
    readonly targetRef?: string | null;
    readonly provider?: string | null;
    readonly modelId?: string | null;
  }): ReturnType<SeamsEvolutionStore["resolveApplicableOverlayForTurn"]> {
    return this.resolveApplicableOverlayForTurn(params);
  }

  // ==========================================================================
  // P3-B: Privacy-Safe Online Utility Telemetry, Anchor Pinning & Aging Governance
  // ==========================================================================

  private parseTelemetryRow(row: RevisionTelemetryRow): SeamsRevisionTelemetry {
    return SeamsRevisionTelemetrySchema.parse({
      spaceId: row.space_id,
      compartmentId: row.compartment_id,
      targetId: row.target_id,
      revision: row.revision,
      appliedTurns: row.applied_turns,
      consecutiveUnappliedTurns: row.consecutive_unapplied_turns,
      lastAppliedAtMs: row.last_applied_at_ms,
      totalInputTokens: row.total_input_tokens,
      totalOutputTokens: row.total_output_tokens,
      baselineInputTokensAvg: row.baseline_input_tokens_avg,
      baselineOutputTokensAvg: row.baseline_output_tokens_avg,
      userOverrideCount: row.user_override_count,
      consecutiveOverrideCount: row.consecutive_override_count,
      positiveOutcomeCount: row.positive_outcome_count,
      pinnedByHuman: row.pinned_by_human !== 0,
      updatedAtMs: row.updated_at_ms,
    });
  }

  private ensureTelemetryRowInTx(params: {
    readonly spaceId: string;
    readonly compartmentId: string;
    readonly targetId: string;
    readonly revision: number;
    readonly baselineInputTokensAvg?: number;
    readonly baselineOutputTokensAvg?: number;
    readonly nowMs: number;
  }): void {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO seams_revision_telemetry(
           space_id, target_id, revision, compartment_id,
           baseline_input_tokens_avg, baseline_output_tokens_avg, updated_at_ms
         ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        params.spaceId,
        params.targetId,
        params.revision,
        params.compartmentId,
        params.baselineInputTokensAvg ?? 0,
        params.baselineOutputTokensAvg ?? 0,
        params.nowMs,
      );
  }

  private isRevisionPinnedInTx(spaceId: string, targetId: string, revision: number): boolean {
    const row = this.db
      .prepare(`SELECT pinned_by_human FROM seams_revision_telemetry WHERE space_id = ? AND target_id = ? AND revision = ?`)
      .get(spaceId, targetId, revision) as { pinned_by_human: number } | undefined;
    return Boolean(row && row.pinned_by_human !== 0);
  }

  /** Returns the set of currently `active` targetIds in `spaceId` whose active revision is pinned by human (`pinned_by_human = 1`). */
  listPinnedActiveTargetIds(spaceId: string): Set<string> {
    const out = new Set<string>();
    for (const rev of this.listActiveRevisions(spaceId)) {
      if (this.isRevisionPinnedInTx(spaceId, rev.targetId, rev.revision)) {
        out.add(rev.targetId);
      }
    }
    return out;
  }

  getRevisionTelemetry(spaceId: string, targetId: string, revision: number): SeamsRevisionTelemetry | null {
    const row = this.db
      .prepare(`SELECT * FROM seams_revision_telemetry WHERE space_id = ? AND target_id = ? AND revision = ?`)
      .get(spaceId, targetId, revision) as RevisionTelemetryRow | undefined;
    return row ? this.parseTelemetryRow(row) : null;
  }

  listRevisionTelemetry(spaceId: string): SeamsRevisionTelemetry[] {
    const rows = this.db
      .prepare(`SELECT * FROM seams_revision_telemetry WHERE space_id = ? ORDER BY target_id ASC, revision DESC`)
      .all(spaceId) as unknown as RevisionTelemetryRow[];
    return rows.map((r) => this.parseTelemetryRow(r));
  }

  private getTelemetryMapForSpace(spaceId: string): Map<string, SeamsRevisionTelemetry> {
    return new Map(this.listRevisionTelemetry(spaceId).map((t) => [`${t.targetId}\0${t.revision}`, t]));
  }

  /**
   * Atomically records numerical turn adoption & token observations (ZERO plaintext!) across active Space revisions.
   */
  recordTurnTelemetry(params: {
    readonly spaceId: string;
    readonly compartmentId: string;
    readonly appliedRevisions: ReadonlyArray<{ readonly targetId: string; readonly revision: number }>;
    readonly excludedDegradedTargetIds?: readonly string[];
    readonly inputTokens: number;
    readonly outputTokens: number;
  }): void {
    const actives = this.listActiveRevisions(params.spaceId);
    if (actives.length === 0) return;

    const now = this.nowMs();
    const safeIn = Math.max(0, Math.floor(Number.isFinite(params.inputTokens) ? params.inputTokens : 0));
    const safeOut = Math.max(0, Math.floor(Number.isFinite(params.outputTokens) ? params.outputTokens : 0));
    const appliedKeys = new Set(params.appliedRevisions.map((r) => `${r.targetId}\0${r.revision}`));
    const degradedSkipSet = new Set(params.excludedDegradedTargetIds ?? []);

    this.runInTx(() => {
      for (const rev of actives) {
        this.ensureTelemetryRowInTx({
          spaceId: rev.spaceId,
          compartmentId: rev.compartmentId || params.compartmentId,
          targetId: rev.targetId,
          revision: rev.revision,
          nowMs: now,
        });
        const key = `${rev.targetId}\0${rev.revision}`;
        if (appliedKeys.has(key)) {
          const existing = this.db
            .prepare(`SELECT * FROM seams_revision_telemetry WHERE space_id = ? AND target_id = ? AND revision = ?`)
            .get(rev.spaceId, rev.targetId, rev.revision) as RevisionTelemetryRow | undefined;
          const prevTurnAcceptedCleanly = Boolean(existing && existing.applied_turns > 0 && existing.last_turn_overridden === 0);
          const nextConsecutiveOverrides = prevTurnAcceptedCleanly ? 0 : (existing?.consecutive_override_count ?? 0);
          this.db
            .prepare(
              `UPDATE seams_revision_telemetry
               SET applied_turns = applied_turns + 1,
                   consecutive_unapplied_turns = 0,
                   last_applied_at_ms = ?,
                   total_input_tokens = total_input_tokens + ?,
                   total_output_tokens = total_output_tokens + ?,
                   positive_outcome_count = positive_outcome_count + 1,
                   consecutive_override_count = ?,
                   last_turn_overridden = 0,
                   updated_at_ms = ?
               WHERE space_id = ? AND target_id = ? AND revision = ?`,
            )
            .run(now, safeIn, safeOut, nextConsecutiveOverrides, now, rev.spaceId, rev.targetId, rev.revision);
        } else if (!degradedSkipSet.has(rev.targetId)) {
          this.db
            .prepare(
              `UPDATE seams_revision_telemetry
               SET consecutive_unapplied_turns = consecutive_unapplied_turns + 1,
                   updated_at_ms = ?
               WHERE space_id = ? AND target_id = ? AND revision = ?`,
            )
            .run(now, rev.spaceId, rev.targetId, rev.revision);
        }
      }
    });
  }

  private recordUserOverrideInTx(params: {
    readonly spaceId: string;
    readonly targetIds?: readonly string[];
    readonly now: number;
  }): number {
    const filterSet = params.targetIds && params.targetIds.length > 0 ? new Set(params.targetIds) : null;
    const actives = this.listActiveRevisions(params.spaceId).filter((r) => !filterSet || filterSet.has(r.targetId));
    let updated = 0;
    for (const rev of actives) {
      this.ensureTelemetryRowInTx({
        spaceId: rev.spaceId,
        compartmentId: rev.compartmentId,
        targetId: rev.targetId,
        revision: rev.revision,
        nowMs: params.now,
      });
      const existing = this.db
        .prepare(`SELECT * FROM seams_revision_telemetry WHERE space_id = ? AND target_id = ? AND revision = ?`)
        .get(rev.spaceId, rev.targetId, rev.revision) as RevisionTelemetryRow | undefined;
      if (
        !filterSet &&
        (!existing ||
          existing.applied_turns === 0 ||
          existing.consecutive_unapplied_turns > 0 ||
          existing.last_turn_overridden !== 0)
      ) {
        // H3: Implicit Space-wide passive feedback ONLY charges revisions actually injected on the latest turn once per turn
        continue;
      }
      const nextPositive =
        existing && existing.last_turn_overridden === 0 && existing.positive_outcome_count > 0
          ? existing.positive_outcome_count - 1
          : (existing?.positive_outcome_count ?? 0);
      this.db
        .prepare(
          `UPDATE seams_revision_telemetry
           SET user_override_count = user_override_count + 1,
               consecutive_override_count = consecutive_override_count + 1,
               positive_outcome_count = ?,
               last_turn_overridden = 1,
               updated_at_ms = ?
           WHERE space_id = ? AND target_id = ? AND revision = ?`,
        )
        .run(nextPositive, params.now, rev.spaceId, rev.targetId, rev.revision);
      updated += 1;
    }
    return updated;
  }

  /** Atomically increments user-override counters on active revisions (or specific `targetIds`) in `spaceId`. */
  recordUserOverride(params: {
    readonly spaceId: string;
    readonly targetIds?: readonly string[];
  }): number {
    const now = this.nowMs();
    return this.runInTx(() => this.recordUserOverrideInTx({ ...params, now }));
  }

  /** Pins or unpins a currently active revision as a human-protected anchor (`protected_anchor`). */
  setRevisionPinned(params: {
    readonly spaceId: string;
    readonly targetId: string;
    readonly pinned: boolean;
    readonly revision?: number;
  }): SeamsRevisionTelemetry {
    if (!isValidSeamsTargetId(params.targetId)) {
      throw new SeamsStoreError("InvalidSeamsTargetId", `Malformed or unsupported targetId '${params.targetId}'`);
    }
    const now = this.nowMs();
    return this.runInTx(() => {
      const active = this.getActiveRevisionForTarget(params.spaceId, params.targetId);
      if (!active || (params.revision !== undefined && active.revision !== params.revision)) {
        throw new SeamsStoreError(
          "SeamsRevisionNotFound",
          `Active revision '${params.targetId}${params.revision !== undefined ? `@r${params.revision}` : ""}' not found in Space '${params.spaceId}'`,
        );
      }
      this.ensureTelemetryRowInTx({
        spaceId: active.spaceId,
        compartmentId: active.compartmentId,
        targetId: active.targetId,
        revision: active.revision,
        nowMs: now,
      });
      this.db
        .prepare(
          `UPDATE seams_revision_telemetry
           SET pinned_by_human = ?, updated_at_ms = ?
           WHERE space_id = ? AND target_id = ? AND revision = ?`,
        )
        .run(params.pinned ? 1 : 0, now, active.spaceId, active.targetId, active.revision);
      return this.getRevisionTelemetry(active.spaceId, active.targetId, active.revision)!;
    });
  }

  /**
   * Evaluates and (when `dryRun !== true`) atomically retires stale, user-overridden, or low-Token-ROI
   * non-pinned revisions (`status -> 'retired'`), unlocking their target states back to `editable`.
   */
  reconcileAging(params: {
    readonly spaceId: string;
    readonly dryRun?: boolean;
    readonly policy?: Partial<SeamsAgingPolicy>;
    readonly nowMs?: number;
  }): {
    readonly dryRun: boolean;
    readonly evaluatedAtMs: number;
    readonly verdicts: readonly SeamsRevisionHealthVerdict[];
    readonly retiredRevisions: readonly SeamsActiveRevision[];
    readonly unlockedStates: readonly SeamsTargetControlState[];
  } {
    const dryRun = params.dryRun === true;
    const now = params.nowMs ?? this.nowMs();
    return this.runInTx(() => {
      const actives = this.listActiveRevisions(params.spaceId);
      const telemetryMap = this.getTelemetryMapForSpace(params.spaceId);
      const verdicts = evaluateSeamsAgingCandidates({
        activeRevisions: actives,
        telemetryByTargetRevision: telemetryMap,
        policy: params.policy,
        nowMs: now,
      });
      if (dryRun) {
        return {
          dryRun: true,
          evaluatedAtMs: now,
          verdicts,
          retiredRevisions: [],
          unlockedStates: [],
        };
      }

      const activeByKey = new Map(actives.map((r) => [`${r.targetId}\0${r.revision}`, r]));
      const retiredRevisions: SeamsActiveRevision[] = [];
      const unlockedStates: SeamsTargetControlState[] = [];

      for (const verdict of verdicts) {
        if (!verdict.shouldRetire || verdict.pinnedByHuman) continue;
        const rev = activeByKey.get(`${verdict.targetId}\0${verdict.revision}`);
        if (!rev) continue;
        const retired = this.updateRevisionInTx({
          ...rev,
          status: "retired",
          supersededByProposalId: null,
          retirementReason: `${verdict.status}: ${verdict.reason}`.slice(0, 400),
          retiredAtMs: now,
          updatedAtMs: now,
        });
        retiredRevisions.push(retired);
        unlockedStates.push(
          this.upsertTargetStateInTx(
            makeTargetState({
              spaceId: params.spaceId,
              compartmentId: rev.compartmentId,
              targetId: rev.targetId,
              targetKind: rev.targetKind,
              mode: "editable",
              activeRevision: 0,
              stagnationCount: 0,
              updatedAtMs: now,
            }),
          ),
        );
      }

      return {
        dryRun: false,
        evaluatedAtMs: now,
        verdicts,
        retiredRevisions,
        unlockedStates,
      };
    });
  }

  /**
   * Restores a `retired` revision back to `active` (`frozen`) after re-verifying:
   * 1. Target is not already `active` or in active `cooldown`;
   * 2. Supporting memory edges remain intact (archives & blocks if retracted);
   * 3. Zero blocking `hard_conflict` or `budget_bloat` against currently `active` revisions (`409 SeamsComponentConflict`).
   */
  restoreRetiredRevision(params: {
    readonly spaceId: string;
    readonly targetId: string;
    readonly revision?: number;
    readonly resetOverrideCounters?: boolean;
    readonly maxActiveCharsCeiling?: number;
    readonly basePolicy?: S2SoftHarnessPolicy;
    readonly strictCompartmentIds?: ReadonlySet<string>;
  }): {
    readonly revision: SeamsActiveRevision;
    readonly targetState: SeamsTargetControlState;
    readonly telemetry: SeamsRevisionTelemetry;
    readonly conflictReport: SeamsConflictReport;
  } {
    if (!isValidSeamsTargetId(params.targetId)) {
      throw new SeamsStoreError("InvalidSeamsTargetId", `Malformed or unsupported targetId '${params.targetId}'`);
    }
    const now = this.nowMs();
    const outcome = this.runInTx(
      ():
        | {
            ok: true;
            revision: SeamsActiveRevision;
            targetState: SeamsTargetControlState;
            telemetry: SeamsRevisionTelemetry;
            conflictReport: SeamsConflictReport;
          }
        | { ok: false; kind: "gate_blocked"; message: string }
        | { ok: false; kind: "component_conflict"; message: string; conflictReport: SeamsConflictReport } => {
        const history = this.listRevisionHistory(params.spaceId, params.targetId);
        const cand =
          params.revision !== undefined
            ? (history.find((r) => r.revision === params.revision) ?? null)
            : (history.find((r) => r.status === "retired") ??
               history.find((r) => r.status === "archived" && r.retiredAtMs !== null) ??
               null);
        if (!cand) {
          throw new SeamsStoreError(
            "SeamsRevisionNotFound",
            `Retired revision '${params.targetId}${params.revision !== undefined ? `@r${params.revision}` : ""}' not found in Space '${params.spaceId}'`,
          );
        }
        if (cand.status === "archived") {
          return {
            ok: false,
            kind: "gate_blocked",
            message: `Cannot restore retired '${params.targetId}@r${cand.revision}': supporting memory basis has been retracted`,
          };
        }
        if (cand.status !== "retired") {
          throw new SeamsStoreError(
            "SeamsRevisionNotRetired",
            `Revision '${params.targetId}@r${cand.revision}' has status '${cand.status}' (expected 'retired')`,
          );
        }

        const st = this.getTargetStateMap(params.spaceId).get(params.targetId);
        if (st?.mode === "cooldown" && st.cooldownUntilMs !== null && now < st.cooldownUntilMs) {
          return {
            ok: false,
            kind: "gate_blocked",
            message: `Target '${params.targetId}' is currently in cooldown quarantine until ${st.cooldownUntilMs}`,
          };
        }
        if (this.getActiveRevisionForTarget(params.spaceId, params.targetId) !== null) {
          throw new SeamsStoreError(
            "SeamsTargetAlreadyActive",
            `Target '${params.targetId}' already has an active revision in Space '${params.spaceId}'`,
          );
        }

        const revSupport = evaluateArtifactMemorySupportInDb(this.db, {
          artifactKind: "seams_revision",
          artifactIds: [cand.id],
          artifactSpaceId: params.spaceId,
          strictCompartmentIds: params.strictCompartmentIds,
        });
        if (revSupport.get(cand.id)?.hasBrokenGroup) {
          this.updateRevisionInTx({
            ...cand,
            status: "archived",
            updatedAtMs: now,
          });
          return {
            ok: false,
            kind: "gate_blocked",
            message: `Cannot restore retired '${params.targetId}@r${cand.revision}': supporting memory basis has been retracted`,
          };
        }

        const liveActives = this.listActiveRevisions(params.spaceId);
        const conflictReport = analyzeSeamsCandidateConflicts({
          candidatePatches: [cand.patch],
          candidateReuseScope: cand.reuseScope,
          activeRevisions: liveActives,
          maxActiveCharsCeiling: params.maxActiveCharsCeiling,
          basePolicy: params.basePolicy,
        });
        if (conflictReport.blocking) {
          const reasons = conflictReport.conflicts
            .filter((c) => c.severity === "hard_conflict" || c.severity === "budget_bloat")
            .map((c) => `${c.severity}(${c.conflictingTargetId ?? c.candidateTargetId}): ${c.reason}`)
            .join("; ");
          return {
            ok: false,
            kind: "component_conflict",
            conflictReport,
            message: reasons || "Restoring retired revision causes a component conflict or soft-injection budget bloat",
          };
        }

        const restoredRev = this.updateRevisionInTx({
          ...cand,
          status: "active",
          supersededByProposalId: null,
          retirementReason: null,
          retiredAtMs: null,
          updatedAtMs: now,
        });
        const targetState = this.upsertTargetStateInTx(
          makeTargetState({
            spaceId: params.spaceId,
            compartmentId: restoredRev.compartmentId,
            targetId: restoredRev.targetId,
            targetKind: restoredRev.targetKind,
            mode: "frozen",
            activeRevision: restoredRev.revision,
            frozenAtMs: now,
            frozenByProposalId: restoredRev.proposalId,
            updatedAtMs: now,
          }),
        );
        this.ensureTelemetryRowInTx({
          spaceId: restoredRev.spaceId,
          compartmentId: restoredRev.compartmentId,
          targetId: restoredRev.targetId,
          revision: restoredRev.revision,
          nowMs: now,
        });
        if (params.resetOverrideCounters !== false) {
          // M9: Grant human-restored revisions a fresh aging/ROI observation window while preserving baseline averages & pin state
          this.db
            .prepare(
              `UPDATE seams_revision_telemetry
               SET applied_turns = 0,
                   consecutive_unapplied_turns = 0,
                   last_applied_at_ms = ?,
                   total_input_tokens = 0,
                   total_output_tokens = 0,
                   user_override_count = 0,
                   consecutive_override_count = 0,
                   positive_outcome_count = 0,
                   last_turn_overridden = 0,
                   updated_at_ms = ?
               WHERE space_id = ? AND target_id = ? AND revision = ?`,
            )
            .run(now, now, restoredRev.spaceId, restoredRev.targetId, restoredRev.revision);
        }
        const telemetry = this.getRevisionTelemetry(restoredRev.spaceId, restoredRev.targetId, restoredRev.revision)!;
        return { ok: true, revision: restoredRev, targetState, telemetry, conflictReport };
      },
    );

    if (!outcome.ok) {
      if (outcome.kind === "component_conflict") {
        throw new SeamsComponentConflictError(outcome.message, outcome.conflictReport);
      }
      throw new SeamsReplayGateBlockedError(outcome.message);
    }
    return {
      revision: outcome.revision,
      targetState: outcome.targetState,
      telemetry: outcome.telemetry,
      conflictReport: outcome.conflictReport,
    };
  }

  /** Computes Space-wide active soft-harness budget occupancy, conflict matrix, model compatibility, telemetry, and aging verdicts. */
  getSpaceGovernanceReport(params: {
    readonly spaceId: string;
    readonly agingPolicy?: Partial<SeamsAgingPolicy>;
    readonly maxActiveCharsCeiling?: number;
    readonly basePolicy?: S2SoftHarnessPolicy;
    readonly targetModel?: { readonly provider?: string | null; readonly modelId?: string | null };
    readonly nowMs?: number;
  }): {
    readonly spaceId: string;
    readonly evaluatedAtMs: number;
    readonly budget: {
      readonly totalActiveChars: number;
      readonly estimatedActiveTokens: number;
      readonly maxActiveCharsCeiling: number;
      readonly utilizationRatio: number;
    };
    readonly modelCompatibility: SeamsModelCompatibilityReport;
    readonly conflictMatrix: SeamsConflictReport;
    readonly activeRevisions: readonly SeamsActiveRevision[];
    readonly retiredRevisions: readonly SeamsActiveRevision[];
    readonly telemetry: readonly SeamsRevisionTelemetry[];
    readonly healthVerdicts: readonly SeamsRevisionHealthVerdict[];
  } {
    const now = params.nowMs ?? this.nowMs();
    const ceiling = Math.max(64, Math.floor(params.maxActiveCharsCeiling ?? DEFAULT_SEAMS_MAX_ACTIVE_SOFT_CHARS));
    const activeRevisions = this.listActiveRevisions(params.spaceId);
    const retiredRevisions = this.listRetiredRevisions(params.spaceId);
    const telemetry = this.listRevisionTelemetry(params.spaceId);
    const telemetryMap = new Map(telemetry.map((t) => [`${t.targetId}\0${t.revision}`, t]));
    const totalActiveChars = activeRevisions.reduce((s, r) => s + measureSeamsPatchInjectedChars(r.patch), 0);
    const estimatedActiveTokens = Math.ceil(totalActiveChars / 3);
    const conflictMatrix = analyzeActiveSeamsConflictMatrix({
      activeRevisions,
      maxActiveCharsCeiling: ceiling,
      basePolicy: params.basePolicy,
    });
    const healthVerdicts = evaluateSeamsAgingCandidates({
      activeRevisions,
      telemetryByTargetRevision: telemetryMap,
      policy: params.agingPolicy,
      nowMs: now,
    });

    const targetProvider = params.targetModel?.provider?.trim() || null;
    const targetModelId = params.targetModel?.modelId?.trim() || null;
    const verifiedTargetIds: string[] = [];
    const unverifiedTargetIds: string[] = [];
    const degradedExcludedTargetIds: string[] = [];
    for (const rev of activeRevisions) {
      if (!targetProvider || !targetModelId) {
        unverifiedTargetIds.push(rev.targetId);
        continue;
      }
      if (isSeamsDegradedForModel(rev.reuseScope, targetProvider, targetModelId)) {
        degradedExcludedTargetIds.push(rev.targetId);
      } else if (isSeamsVerifiedForModel(rev.reuseScope, targetProvider, targetModelId)) {
        verifiedTargetIds.push(rev.targetId);
      } else {
        unverifiedTargetIds.push(rev.targetId);
      }
    }
    const modelCompatibility = SeamsModelCompatibilityReportSchema.parse({
      provider: targetProvider && targetModelId ? targetProvider : null,
      modelId: targetProvider && targetModelId ? targetModelId : null,
      verifiedTargetIds: verifiedTargetIds.slice(0, 256),
      unverifiedTargetIds: unverifiedTargetIds.slice(0, 256),
      degradedExcludedTargetIds: degradedExcludedTargetIds.slice(0, 256),
      needsVerification: Boolean(targetProvider && targetModelId && unverifiedTargetIds.length > 0),
    });

    return {
      spaceId: params.spaceId,
      evaluatedAtMs: now,
      budget: {
        totalActiveChars,
        estimatedActiveTokens,
        maxActiveCharsCeiling: ceiling,
        utilizationRatio: Number((totalActiveChars / ceiling).toFixed(4)),
      },
      modelCompatibility,
      conflictMatrix,
      activeRevisions,
      retiredRevisions,
      telemetry,
      healthVerdicts,
    };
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
