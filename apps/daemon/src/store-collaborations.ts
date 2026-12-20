import crypto from "node:crypto";
import type {
  BotCapPreset,
  BotDisclosurePolicy,
  CollaborationDisagreement,
  CollaborationEvidenceItem,
  CollaborationParticipant,
  CollaborationPosition,
  CollaborationRejectionReason,
  CollaborationRound,
  CollaborationRun,
  CollaborationRunStatus,
  DaemonEvent,
  SpeakerAttribution,
} from "../../../packages/contracts/src/index.ts";
import {
  initCollaborationSchema,
  mapParticipantRow,
  mapRoundRow,
  mapRunRow,
  purgeBotCollaborationsInTx,
  purgeSpaceCollaborationsInTx,
  type ParticipantRow,
  type RoundRow,
  type RunRow,
} from "./store-collaborations-schema.ts";
import type { StoreTxHelpers } from "./store-ext.ts";

export { purgeBotCollaborationsInTx, purgeSpaceCollaborationsInTx };

export interface CollaborationRunBundle {
  run: CollaborationRun;
  runBasisJson: string;
  participants: CollaborationParticipant[];
  rounds: CollaborationRound[];
  seenDigests: Set<string>;
}

const TERMINAL_STATUSES = new Set<CollaborationRunStatus>([
  "converged",
  "stalled_no_new_evidence",
  "budget_exhausted",
  "revoked_by_epoch",
  "cancelled",
  "failed",
]);

export class CollaborationStore {
  private readonly h: StoreTxHelpers;

  constructor(helpers: StoreTxHelpers) {
    this.h = helpers;
    initCollaborationSchema(this.h.db);
  }

  createRun(params: {
    id?: string;
    spaceId: string;
    compartmentId: string;
    goal: string;
    recipeTag?: string | null;
    initiatorActor: string;
    authorityEpoch: number;
    runBasisJson: string;
    requireHeterogeneous: boolean;
    allowHomogeneousOverride: boolean;
    maxRounds: number;
    maxCostUsd: number;
    participants: Array<{
      botId: string;
      botCompartmentId: string;
      roleLabel: string;
      harness: string;
      provider: string;
      modelId: string;
      capCeiling: BotCapPreset;
      disclosureGrant: BotDisclosurePolicy;
    }>;
  }): CollaborationRunBundle {
    const id = params.id ?? `col_${crypto.randomUUID().slice(0, 12)}`;
    const now = this.h.nowMs();
    return this.h.runInTx(() => {
      this.h.db
        .prepare(
          `INSERT INTO collaboration_runs(
             id, space_id, compartment_id, goal, recipe_tag, status, initiator_actor,
             authority_epoch_start, authority_epoch_latest, run_basis_json,
             require_heterogeneous, allow_homogeneous_override, max_rounds, max_cost_usd,
             spent_usd, current_round, consecutive_rejections, consensus_summary,
             disagreements_json, created_at_ms, updated_at_ms, completed_at_ms
           ) VALUES (?, ?, ?, ?, ?, 'planned', ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, NULL, '[]', ?, ?, NULL)`,
        )
        .run(
          id, params.spaceId, params.compartmentId, params.goal, params.recipeTag ?? null,
          params.initiatorActor, params.authorityEpoch, params.authorityEpoch, params.runBasisJson,
          params.requireHeterogeneous ? 1 : 0, params.allowHomogeneousOverride ? 1 : 0,
          params.maxRounds, params.maxCostUsd, now, now,
        );
      const insertPart = this.h.db.prepare(
        `INSERT INTO collaboration_participants(
           run_id, bot_id, bot_compartment_id, role_label, harness, provider, model_id,
           adapter_session_id, cap_ceiling_json, disclosure_grant_json, joined_at_ms
         ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
      );
      for (const p of params.participants) {
        insertPart.run(
          id, p.botId, p.botCompartmentId, p.roleLabel, p.harness, p.provider, p.modelId,
          JSON.stringify(p.capCeiling), JSON.stringify(p.disclosureGrant), now,
        );
      }
      const ev = this.h.insertEventInTx({
        type: "collaboration.created",
        spaceId: params.spaceId,
        entityId: id,
        authorityEpoch: params.authorityEpoch,
        payload: {
          runId: id,
          recipeTag: params.recipeTag ?? null,
          participantCount: params.participants.length,
          allowHomogeneousOverride: params.allowHomogeneousOverride,
        },
      });
      return { result: this.getRun(id)!, events: [ev] };
    });
  }

  getRun(runId: string): CollaborationRunBundle | null {
    const row = this.h.db.prepare(`SELECT * FROM collaboration_runs WHERE id = ?`).get(runId) as RunRow | undefined;
    if (!row) return null;
    const partRows = this.h.db
      .prepare(`SELECT * FROM collaboration_participants WHERE run_id = ? ORDER BY rowid ASC`)
      .all(runId) as unknown as ParticipantRow[];
    const roundRows = this.h.db
      .prepare(`SELECT * FROM collaboration_rounds WHERE run_id = ? ORDER BY round_index ASC`)
      .all(runId) as unknown as RoundRow[];
    const digestRows = this.h.db
      .prepare(`SELECT evidence_sha256 FROM collaboration_evidence_digests WHERE run_id = ?`)
      .all(runId) as Array<{ evidence_sha256: string }>;
    return {
      run: mapRunRow(row),
      runBasisJson: row.run_basis_json,
      participants: partRows.map(mapParticipantRow),
      rounds: roundRows.map(mapRoundRow),
      seenDigests: new Set(digestRows.map((d) => d.evidence_sha256)),
    };
  }

  listRunsBySpace(
    spaceId: string,
    opts?: { excludedBotIds?: ReadonlySet<string>; excludedCompartmentIds?: ReadonlySet<string> },
  ): CollaborationRunBundle[] {
    const rows = this.h.db
      .prepare(`SELECT id FROM collaboration_runs WHERE space_id = ? ORDER BY updated_at_ms DESC, id ASC`)
      .all(spaceId) as Array<{ id: string }>;
    const out: CollaborationRunBundle[] = [];
    for (const r of rows) {
      const b = this.getRun(r.id);
      if (!b) continue;
      if (opts?.excludedCompartmentIds?.has(b.run.compartmentId)) continue;
      const hasExcludedBot = b.participants.some(
        (p) => opts?.excludedBotIds?.has(p.botId) || opts?.excludedCompartmentIds?.has(p.botCompartmentId),
      );
      if (hasExcludedBot) continue;
      out.push(b);
    }
    return out;
  }

  transitionStatus(params: {
    runId: string;
    expectedStatuses: readonly CollaborationRunStatus[];
    nextStatus: CollaborationRunStatus;
    authorityEpoch: number;
    eventType?: DaemonEvent["type"];
    eventPayload?: Record<string, unknown>;
    consensusSummary?: string | null;
    disagreements?: readonly CollaborationDisagreement[];
  }): CollaborationRun | null {
    const now = this.h.nowMs();
    const terminal = TERMINAL_STATUSES.has(params.nextStatus);
    return this.h.runInTx(() => {
      const row = this.h.db.prepare(`SELECT * FROM collaboration_runs WHERE id = ?`).get(params.runId) as RunRow | undefined;
      if (!row || !params.expectedStatuses.includes(row.status)) return { result: null, events: [] };
      const ph = params.expectedStatuses.map(() => "?").join(", ");
      const upd = this.h.db
        .prepare(
          `UPDATE collaboration_runs
           SET status = ?, authority_epoch_latest = ?,
               consensus_summary = COALESCE(?, consensus_summary),
               disagreements_json = COALESCE(?, disagreements_json),
               updated_at_ms = ?, completed_at_ms = CASE WHEN ? = 1 THEN COALESCE(completed_at_ms, ?) ELSE NULL END
           WHERE id = ? AND status IN (${ph})`,
        )
        .run(
          params.nextStatus,
          params.authorityEpoch,
          params.consensusSummary === undefined ? null : params.consensusSummary,
          params.disagreements ? JSON.stringify(params.disagreements) : null,
          now,
          terminal ? 1 : 0,
          now,
          params.runId,
          ...params.expectedStatuses,
        );
      if (Number(upd.changes) === 0) return { result: null, events: [] };
      const updated = mapRunRow(
        this.h.db.prepare(`SELECT * FROM collaboration_runs WHERE id = ?`).get(params.runId) as unknown as RunRow,
      );
      const events: DaemonEvent[] = [];
      if (params.eventType) {
        events.push(
          this.h.insertEventInTx({
            type: params.eventType,
            spaceId: updated.spaceId,
            entityId: updated.id,
            authorityEpoch: params.authorityEpoch,
            payload: { runId: updated.id, status: updated.status, ...(params.eventPayload ?? {}) },
          }),
        );
      }
      return { result: updated, events };
    });
  }

  /** Allocates a durable monotonic attempt sequence per run before executor dispatch (`C1-H6`). */
  allocateAttemptSeq(runId: string): number {
    return this.h.runInTx(() => {
      const upd = this.h.db
        .prepare(`UPDATE collaboration_runs SET attempt_seq = attempt_seq + 1 WHERE id = ?`)
        .run(runId);
      if (Number(upd.changes) === 0) {
        throw new Error(`CollaborationRunNotFound: ${runId}`);
      }
      const row = this.h.db
        .prepare(`SELECT attempt_seq FROM collaboration_runs WHERE id = ?`)
        .get(runId) as { attempt_seq: number };
      return { result: Number(row.attempt_seq), events: [] };
    });
  }

  /**
   * Sole idempotent writer of `collaboration_runs.spent_usd` (`C1-H6`).
   * Records `attemptId` via `INSERT OR IGNORE` and increments `spent_usd` strictly once when `changes === 1`.
   */
  settleCollaborationAttemptSpend(params: {
    attemptId: string;
    runId: string;
    costUsd: number;
    usageOrigin: "reported" | "estimated" | "unavailable";
  }): { settled: boolean; updatedSpentUsd: number; runStatus: CollaborationRunStatus | null } {
    const now = this.h.nowMs();
    const cleanCost = Number(Math.max(0, Number.isFinite(params.costUsd) ? params.costUsd : 0).toFixed(6));
    return this.h.runInTx<{ settled: boolean; updatedSpentUsd: number; runStatus: CollaborationRunStatus | null }>(() => {
      const row = this.h.db
        .prepare(`SELECT spent_usd, status FROM collaboration_runs WHERE id = ?`)
        .get(params.runId) as { spent_usd: number; status: CollaborationRunStatus } | undefined;
      if (!row) return { result: { settled: false, updatedSpentUsd: 0, runStatus: null }, events: [] };
      const ins = this.h.db
        .prepare(
          `INSERT OR IGNORE INTO collaboration_spend_attempts(
             attempt_id, run_id, cost_usd, usage_origin, recorded_at_ms
           ) VALUES (?, ?, ?, ?, ?)`,
        )
        .run(params.attemptId, params.runId, cleanCost, params.usageOrigin, now);
      if (Number(ins.changes) === 1) {
        const nextSpent = Number((Number(row.spent_usd) + cleanCost).toFixed(6));
        this.h.db
          .prepare(`UPDATE collaboration_runs SET spent_usd = ?, updated_at_ms = ? WHERE id = ?`)
          .run(nextSpent, now, params.runId);
        return { result: { settled: true, updatedSpentUsd: nextSpent, runStatus: row.status }, events: [] };
      }
      return { result: { settled: false, updatedSpentUsd: Number(row.spent_usd), runStatus: row.status }, events: [] };
    });
  }

  commitRoundCas(params: {
    runId: string;
    expectedCurrentRound: number;
    roundIndex: number;
    idempotencyKey: string;
    botId: string;
    botCompartmentId: string;
    speaker: SpeakerAttribution;
    harness: string;
    provider: string;
    modelId: string;
    adapterSessionId?: string;
    position: CollaborationPosition;
    summary: string;
    claims: readonly string[];
    evidenceBundle: readonly CollaborationEvidenceItem[];
    newDigests: ReadonlyArray<{ digest: string; item: CollaborationEvidenceItem }>;
    evidenceDigestSha256: string | null;
    evidenceAccepted: boolean;
    rejectionReason: CollaborationRejectionReason | null;
    costUsd: number;
    authorityEpoch: number;
    nextConsecutiveRejections: number;
    nextStatus: CollaborationRunStatus;
    consensusSummary?: string | null;
    disagreements?: readonly CollaborationDisagreement[];
    preCommitValidate?: () => { ok: true } | { ok: false; reason: string; compartmentShredded?: boolean };
  }): { ok: true; run: CollaborationRun; round: CollaborationRound } | { ok: false; code: string; reason: string; compartmentShredded?: boolean } {
    type CommitRes =
      | { ok: true; run: CollaborationRun; round: CollaborationRound }
      | { ok: false; code: string; reason: string; compartmentShredded?: boolean };
    const now = this.h.nowMs();
    const roundId = `crd_${crypto.randomUUID().slice(0, 12)}`;
    const terminal = TERMINAL_STATUSES.has(params.nextStatus);

    return this.h.runInTx<CommitRes>(() => {
      if (params.preCommitValidate) {
        const check = params.preCommitValidate();
        if (!check.ok) {
          return {
            result: { ok: false as const, code: "StaleRunBasis", reason: check.reason, compartmentShredded: check.compartmentShredded },
            events: [],
          };
        }
      }
      const existing = this.h.db.prepare(`SELECT * FROM collaboration_runs WHERE id = ?`).get(params.runId) as RunRow | undefined;
      if (!existing) {
        return { result: { ok: false as const, code: "RunNotFound", reason: "Collaboration run not found" }, events: [] };
      }
      if (existing.status !== "running" || Number(existing.current_round) !== params.expectedCurrentRound) {
        return { result: { ok: false as const, code: "CasConflict", reason: "Run state or round index changed concurrently" }, events: [] };
      }
      if (this.h.db.prepare(`SELECT id FROM collaboration_rounds WHERE idempotency_key = ?`).get(params.idempotencyKey)) {
        return { result: { ok: false as const, code: "DuplicateIdempotencyKey", reason: "Round idempotency key already committed" }, events: [] };
      }

      this.h.db
        .prepare(
          `INSERT INTO collaboration_rounds(
             id, run_id, round_index, idempotency_key, bot_id, bot_compartment_id, speaker_json,
             harness, provider, model_id, position, summary, claims_json, evidence_bundle_json,
             evidence_digest_sha256, evidence_accepted, rejection_reason, cost_usd, authority_epoch, created_at_ms
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          roundId, params.runId, params.roundIndex, params.idempotencyKey, params.botId, params.botCompartmentId,
          JSON.stringify(params.speaker), params.harness, params.provider, params.modelId, params.position,
          params.summary, JSON.stringify(params.claims), JSON.stringify(params.evidenceBundle),
          params.evidenceDigestSha256, params.evidenceAccepted ? 1 : 0, params.rejectionReason,
          params.costUsd, params.authorityEpoch, now,
        );

      const insEv = this.h.db.prepare(
        `INSERT OR IGNORE INTO collaboration_evidence_digests(
           run_id, evidence_sha256, bot_id, bot_compartment_id, evidence_kind, source_ref, round_index, recorded_at_ms
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const nd of params.newDigests) {
        insEv.run(params.runId, nd.digest, params.botId, params.botCompartmentId, nd.item.kind, nd.item.sourceRef, params.roundIndex, now);
      }
      if (params.adapterSessionId) {
        this.h.db
          .prepare(`UPDATE collaboration_participants SET adapter_session_id = ? WHERE run_id = ? AND bot_id = ?`)
          .run(params.adapterSessionId, params.runId, params.botId);
      }

      // `spent_usd` is updated exclusively by `settleCollaborationAttemptSpend` (`C1-H6`) — never incremented twice here.
      const upd = this.h.db
        .prepare(
          `UPDATE collaboration_runs
           SET current_round = ?, consecutive_rejections = ?, status = ?,
               authority_epoch_latest = ?,
               consensus_summary = COALESCE(?, consensus_summary),
               disagreements_json = COALESCE(?, disagreements_json),
               updated_at_ms = ?, completed_at_ms = CASE WHEN ? = 1 THEN COALESCE(completed_at_ms, ?) ELSE completed_at_ms END
           WHERE id = ? AND current_round = ? AND status = 'running'`,
        )
        .run(
          params.roundIndex, params.nextConsecutiveRejections, params.nextStatus, params.authorityEpoch,
          params.consensusSummary === undefined ? null : params.consensusSummary,
          params.disagreements ? JSON.stringify(params.disagreements) : null,
          now, terminal ? 1 : 0, now, params.runId, params.expectedCurrentRound,
        );
      if (Number(upd.changes) === 0) throw new Error("CollaborationCasConflict");

      const updatedRun = mapRunRow(
        this.h.db.prepare(`SELECT * FROM collaboration_runs WHERE id = ?`).get(params.runId) as unknown as RunRow,
      );
      const committedRound = mapRoundRow(
        this.h.db.prepare(`SELECT * FROM collaboration_rounds WHERE id = ?`).get(roundId) as unknown as RoundRow,
      );

      const events: DaemonEvent[] = [
        this.h.insertEventInTx({
          type: params.evidenceAccepted ? "collaboration.round_completed" : "collaboration.evidence_rejected",
          spaceId: updatedRun.spaceId,
          entityId: updatedRun.id,
          authorityEpoch: params.authorityEpoch,
          payload: {
            runId: updatedRun.id, roundId, roundIndex: params.roundIndex, botId: params.botId,
            evidenceAccepted: params.evidenceAccepted, rejectionReason: params.rejectionReason,
            evidenceDigestSha256: params.evidenceDigestSha256, costUsd: params.costUsd,
          },
        }),
      ];
      if (params.nextStatus === "stalled_no_new_evidence") {
        events.push(
          this.h.insertEventInTx({
            type: "collaboration.stalled",
            spaceId: updatedRun.spaceId,
            entityId: updatedRun.id,
            authorityEpoch: params.authorityEpoch,
            payload: { runId: updatedRun.id, roundIndex: params.roundIndex, reason: params.rejectionReason },
          }),
        );
      } else if (params.nextStatus === "converged") {
        events.push(
          this.h.insertEventInTx({
            type: "collaboration.completed",
            spaceId: updatedRun.spaceId,
            entityId: updatedRun.id,
            authorityEpoch: params.authorityEpoch,
            payload: { runId: updatedRun.id, rounds: params.roundIndex, spentUsd: updatedRun.spentUsd },
          }),
        );
      }
      return { result: { ok: true as const, run: updatedRun, round: committedRound }, events };
    });
  }

  /** Transitions any unclean `running` runs on daemon startup to `paused_recoverable` (never auto-replays!). */
  reconcileRunningOnStartup(authorityEpoch: number): string[] {
    const now = this.h.nowMs();
    return this.h.runInTx(() => {
      const rows = this.h.db
        .prepare(`SELECT id, space_id, current_round FROM collaboration_runs WHERE status = 'running'`)
        .all() as Array<{ id: string; space_id: string; current_round: number }>;
      const events: DaemonEvent[] = [];
      for (const r of rows) {
        this.h.db
          .prepare(`UPDATE collaboration_runs SET status = 'paused_recoverable', updated_at_ms = ? WHERE id = ? AND status = 'running'`)
          .run(now, r.id);
        events.push(
          this.h.insertEventInTx({
            type: "collaboration.paused_recoverable",
            spaceId: r.space_id,
            entityId: r.id,
            authorityEpoch,
            payload: { runId: r.id, currentRound: Number(r.current_round), reason: "startup_reconcile" },
          }),
        );
      }
      return { result: rows.map((r) => r.id), events };
    });
  }

  collectBotForgetEntityIds(botCompartmentId: string, botId: string): string[] {
    const partRuns = this.h.db
      .prepare(`SELECT DISTINCT run_id FROM collaboration_participants WHERE bot_compartment_id = ? OR bot_id = ?`)
      .all(botCompartmentId, botId) as Array<{ run_id: string }>;
    const roundRows = this.h.db
      .prepare(`SELECT id, run_id FROM collaboration_rounds WHERE bot_compartment_id = ? OR bot_id = ?`)
      .all(botCompartmentId, botId) as Array<{ id: string; run_id: string }>;
    const ids = new Set<string>();
    for (const p of partRuns) ids.add(p.run_id);
    for (const rd of roundRows) {
      ids.add(rd.id);
      ids.add(rd.run_id);
    }
    return [...ids];
  }
}
