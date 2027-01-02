import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type {
  CapabilityCell,
  CapabilityCellEvent,
  TrustCellEffectClass,
  TrustCellEnvelope,
  TrustCellEventKind,
  TrustCellObservedMetrics,
} from "../../contracts/src/index.ts";
import {
  CapabilityCellEventSchema,
  CapabilityCellSchema,
  TrustCellEnvelopeSchema,
  TrustCellObservedMetricsSchema,
} from "../../contracts/src/index.ts";
import {
  checkEnvelopeDrift,
  computeEscalatedThreshold,
  translateTrustReasonToPlainChinese,
  TRUST_CELL_DEFAULT_REQUIRED,
  TRUST_CELL_HARD_TTL_MS,
  TRUST_CELL_MAX_REQUIRED,
  TRUST_CELL_MIN_REQUIRED,
  TRUST_CELL_WINDOW_MS,
  type TrustCellTransition,
} from "./trust-cells-eval.ts";

interface CellRow {
  id: string; space_id: string; compartment_id: string; actor_scope: string;
  bot_id: string | null; bot_compartment_id: string | null; action_class: string; target_scope: string;
  effect_class: TrustCellEffectClass; state: CapabilityCell["state"];
  consecutive_confirmations: number; required_confirmations: number; total_overturns: number;
  envelope_json: string; ops_in_window: number; window_start_ms: number;
  authority_epoch: number; mandate_fingerprint: string; granted_at_ms: number | null;
  expires_at_ms: number | null; last_used_at_ms: number | null; revoked_reason: string | null;
  created_at_ms: number; updated_at_ms: number;
}

interface CellEventRow {
  id: string; cell_id: string; space_id: string; compartment_id: string;
  event_kind: TrustCellEventKind; observed_metrics_json: string; authority_epoch: number; created_at_ms: number;
}

function mapCell(r: CellRow): CapabilityCell {
  return CapabilityCellSchema.parse({
    id: r.id, spaceId: r.space_id, compartmentId: r.compartment_id, actorScope: r.actor_scope,
    botId: r.bot_id, botCompartmentId: r.bot_compartment_id, actionClass: r.action_class, targetScope: r.target_scope,
    effectClass: r.effect_class, state: r.state, consecutiveConfirmations: r.consecutive_confirmations,
    requiredConfirmations: r.required_confirmations, totalOverturns: r.total_overturns,
    envelope: JSON.parse(r.envelope_json) as TrustCellEnvelope, opsInWindow: r.ops_in_window,
    windowStartMs: r.window_start_ms, authorityEpoch: r.authority_epoch, mandateFingerprint: r.mandate_fingerprint,
    grantedAtMs: r.granted_at_ms, expiresAtMs: r.expires_at_ms, lastUsedAtMs: r.last_used_at_ms,
    revokedReason: r.revoked_reason, createdAtMs: r.created_at_ms, updatedAtMs: r.updated_at_ms,
  });
}

function mapEvent(r: CellEventRow): CapabilityCellEvent {
  return CapabilityCellEventSchema.parse({
    id: r.id, cellId: r.cell_id, spaceId: r.space_id, compartmentId: r.compartment_id,
    eventKind: r.event_kind, observedMetrics: JSON.parse(r.observed_metrics_json) as TrustCellObservedMetrics,
    authorityEpoch: r.authority_epoch, createdAtMs: r.created_at_ms,
  });
}

function assertValidTargetScope(effectClass: TrustCellEffectClass, targetScope: string): string {
  const clean = targetScope.trim();
  if (!clean) throw new Error("InvalidTargetScope: targetScope must be non-empty");
  if (effectClass === "reversible") {
    if (clean.includes("*")) {
      throw new Error("InvalidTargetScope: wildcard '*' is forbidden for reversible write cells");
    }
    if (/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(clean)) {
      throw new Error("InvalidTargetScope: traversal '..' is forbidden for reversible write cells");
    }
  }
  return clean;
}

export class TrustCellStore {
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

      CREATE TABLE IF NOT EXISTS capability_cells (
        id TEXT PRIMARY KEY,
        space_id TEXT NOT NULL,
        compartment_id TEXT NOT NULL,
        actor_scope TEXT NOT NULL,
        bot_id TEXT,
        bot_compartment_id TEXT,
        action_class TEXT NOT NULL,
        target_scope TEXT NOT NULL,
        effect_class TEXT NOT NULL CHECK (effect_class IN ('pure_read', 'reversible')),
        state TEXT NOT NULL CHECK (state IN ('learning', 'amortized', 'revoked', 'frozen_by_user')),
        consecutive_confirmations INTEGER NOT NULL DEFAULT 0,
        required_confirmations INTEGER NOT NULL DEFAULT 5 CHECK (required_confirmations >= 3 AND required_confirmations <= 20),
        total_overturns INTEGER NOT NULL DEFAULT 0,
        envelope_json TEXT NOT NULL,
        ops_in_window INTEGER NOT NULL DEFAULT 0,
        window_start_ms INTEGER NOT NULL,
        authority_epoch INTEGER NOT NULL,
        mandate_fingerprint TEXT NOT NULL,
        granted_at_ms INTEGER,
        expires_at_ms INTEGER,
        last_used_at_ms INTEGER,
        revoked_reason TEXT,
        created_at_ms INTEGER NOT NULL,
        updated_at_ms INTEGER NOT NULL,
        UNIQUE(space_id, actor_scope, action_class, target_scope)
      );
      CREATE INDEX IF NOT EXISTS idx_cap_cells_space ON capability_cells(space_id, state);
      CREATE INDEX IF NOT EXISTS idx_cap_cells_cmp ON capability_cells(compartment_id);
      CREATE INDEX IF NOT EXISTS idx_cap_cells_bot_cmp ON capability_cells(bot_compartment_id);

      CREATE TABLE IF NOT EXISTS capability_cell_events (
        id TEXT PRIMARY KEY,
        cell_id TEXT NOT NULL REFERENCES capability_cells(id) ON DELETE CASCADE,
        space_id TEXT NOT NULL,
        compartment_id TEXT NOT NULL,
        event_kind TEXT NOT NULL CHECK (event_kind IN (
          'human_confirm', 'human_reject', 'human_undo', 'auto_exec',
          'drift_revoked', 'epoch_revoked', 'mandate_flip_revoked', 'ttl_expired', 'user_freeze', 'user_unfreeze'
        )),
        observed_metrics_json TEXT NOT NULL,
        authority_epoch INTEGER NOT NULL,
        created_at_ms INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_cap_cell_events_cell ON capability_cell_events(cell_id, created_at_ms DESC);
      CREATE INDEX IF NOT EXISTS idx_cap_cell_events_cmp ON capability_cell_events(compartment_id);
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

  private insertEvent(cell: Pick<CapabilityCell, "id" | "spaceId" | "compartmentId">, eventKind: TrustCellEventKind, metrics: TrustCellObservedMetrics, authorityEpoch: number, now: number): void {
    this.db
      .prepare(
        `INSERT INTO capability_cell_events(id, cell_id, space_id, compartment_id, event_kind, observed_metrics_json, authority_epoch, created_at_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(`cev_${crypto.randomUUID()}`, cell.id, cell.spaceId, cell.compartmentId, eventKind, JSON.stringify(TrustCellObservedMetricsSchema.parse(metrics)), authorityEpoch, now);
  }

  getCell(cellId: string): CapabilityCell | undefined {
    const r = this.db.prepare(`SELECT * FROM capability_cells WHERE id = ?`).get(cellId) as CellRow | undefined;
    return r ? mapCell(r) : undefined;
  }

  findCell(params: { spaceId: string; actorScope: string; actionClass: string; targetScope: string }): CapabilityCell | undefined {
    const r = this.db
      .prepare(`SELECT * FROM capability_cells WHERE space_id = ? AND actor_scope = ? AND action_class = ? AND target_scope = ?`)
      .get(params.spaceId, params.actorScope, params.actionClass, params.targetScope) as CellRow | undefined;
    return r ? mapCell(r) : undefined;
  }

  listCells(spaceId: string): CapabilityCell[] {
    return (this.db.prepare(`SELECT * FROM capability_cells WHERE space_id = ? ORDER BY updated_at_ms DESC`).all(spaceId) as unknown as CellRow[]).map(mapCell);
  }

  listCellEvents(cellId: string, limit = 100): CapabilityCellEvent[] {
    const safeLimit = Math.min(200, Math.max(1, Math.floor(limit)));
    return (this.db.prepare(`SELECT * FROM capability_cell_events WHERE cell_id = ? ORDER BY created_at_ms DESC LIMIT ?`).all(cellId, safeLimit) as unknown as CellEventRow[]).map(mapEvent);
  }

  recordHumanConfirm(params: {
    spaceId: string;
    compartmentId: string;
    actorScope: string;
    botId?: string | null;
    botCompartmentId?: string | null;
    actionClass: string;
    targetScope: string;
    effectClass: TrustCellEffectClass;
    authorityEpoch: number;
    mandateFingerprint: string;
    metrics: TrustCellObservedMetrics;
    envelope?: Partial<TrustCellEnvelope>;
    requiredConfirmations?: number;
  }): CapabilityCell {
    const validScope = assertValidTargetScope(params.effectClass, params.targetScope);
    const now = this.nowMs();
    const env = TrustCellEnvelopeSchema.parse(params.envelope ?? {});
    const reqConf = Math.min(TRUST_CELL_MAX_REQUIRED, Math.max(TRUST_CELL_MIN_REQUIRED, Math.floor(params.requiredConfirmations ?? TRUST_CELL_DEFAULT_REQUIRED)));

    return this.runInTx(() => {
      const existing = this.findCell({ spaceId: params.spaceId, actorScope: params.actorScope, actionClass: params.actionClass, targetScope: validScope });
      if (!existing) {
        const driftNew = checkEnvelopeDrift({ envelope: env, opsInWindow: 0, windowStartMs: now }, params.metrics, now);
        const id = `cell_${crypto.randomUUID()}`;
        const initState: CapabilityCell["state"] = driftNew.ok ? "learning" : "revoked";
        const initConsec = driftNew.ok ? 1 : 0;
        const initReason = driftNew.ok ? null : driftNew.detail;
        this.db
          .prepare(
            `INSERT INTO capability_cells(
               id, space_id, compartment_id, actor_scope, bot_id, bot_compartment_id, action_class, target_scope,
               effect_class, state, consecutive_confirmations, required_confirmations, total_overturns,
               envelope_json, ops_in_window, window_start_ms, authority_epoch, mandate_fingerprint,
               granted_at_ms, expires_at_ms, last_used_at_ms, revoked_reason, created_at_ms, updated_at_ms
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 1, ?, ?, ?, NULL, NULL, ?, ?, ?, ?)`,
          )
          .run(id, params.spaceId, params.compartmentId, params.actorScope, params.botId ?? null, params.botCompartmentId ?? null, params.actionClass, validScope, params.effectClass, initState, initConsec, reqConf, JSON.stringify(env), now, params.authorityEpoch, params.mandateFingerprint, now, initReason, now, now);
        const created = this.getCell(id)!;
        this.insertEvent(created, driftNew.ok ? "human_confirm" : "drift_revoked", params.metrics, params.authorityEpoch, now);
        return created;
      }

      if (existing.state === "frozen_by_user") {
        this.insertEvent(existing, "human_confirm", params.metrics, params.authorityEpoch, now);
        return existing;
      }

      const drift = checkEnvelopeDrift(existing, params.metrics, now);
      if (!drift.ok) {
        this.db
          .prepare(
            `UPDATE capability_cells
             SET state = 'revoked', consecutive_confirmations = 0, revoked_reason = ?, updated_at_ms = ?
             WHERE id = ?`,
          )
          .run(drift.detail, now, existing.id);
        const revoked = this.getCell(existing.id)!;
        this.insertEvent(revoked, "drift_revoked", { ...params.metrics, opsInWindow: drift.rollingOps }, params.authorityEpoch, now);
        return revoked;
      }

      const epochOrMandateChanged = existing.authorityEpoch !== params.authorityEpoch || existing.mandateFingerprint !== params.mandateFingerprint;
      const baseConsec = epochOrMandateChanged || existing.state === "revoked" ? 0 : existing.consecutiveConfirmations;
      const nextConsec = baseConsec + 1;
      const promoted = nextConsec >= existing.requiredConfirmations;
      const nextState: CapabilityCell["state"] = promoted ? "amortized" : "learning";
      const nextGranted = promoted ? (existing.grantedAtMs ?? now) : null;
      const nextExpires = promoted ? now + TRUST_CELL_HARD_TTL_MS : null;
      const resetWindow = now - existing.windowStartMs >= TRUST_CELL_WINDOW_MS;
      const nextOps = (resetWindow ? 0 : existing.opsInWindow) + 1;
      const nextWinStart = resetWindow ? now : existing.windowStartMs;

      this.db
        .prepare(
          `UPDATE capability_cells
           SET state = ?, consecutive_confirmations = ?, ops_in_window = ?, window_start_ms = ?,
               authority_epoch = ?, mandate_fingerprint = ?, granted_at_ms = ?, expires_at_ms = ?,
               last_used_at_ms = ?, revoked_reason = NULL, updated_at_ms = ?
           WHERE id = ?`,
        )
        .run(nextState, nextConsec, nextOps, nextWinStart, params.authorityEpoch, params.mandateFingerprint, nextGranted, nextExpires, now, now, existing.id);

      const updated = this.getCell(existing.id)!;
      this.insertEvent(updated, "human_confirm", { ...params.metrics, opsInWindow: nextOps }, params.authorityEpoch, now);
      return updated;
    });
  }

  recordAutoExec(cellId: string, metrics: TrustCellObservedMetrics, authorityEpoch: number): CapabilityCell {
    const now = this.nowMs();
    return this.runInTx(() => {
      const cell = this.getCell(cellId);
      if (!cell) throw new Error(`TrustCellNotFound: ${cellId}`);
      const resetWindow = now - cell.windowStartMs >= TRUST_CELL_WINDOW_MS;
      const nextOps = (resetWindow ? 0 : cell.opsInWindow) + 1;
      const nextWinStart = resetWindow ? now : cell.windowStartMs;
      this.db
        .prepare(`UPDATE capability_cells SET ops_in_window = ?, window_start_ms = ?, last_used_at_ms = ?, updated_at_ms = ? WHERE id = ?`)
        .run(nextOps, nextWinStart, now, now, cellId);
      const updated = this.getCell(cellId)!;
      this.insertEvent(updated, "auto_exec", { ...metrics, opsInWindow: nextOps }, authorityEpoch, now);
      return updated;
    });
  }

  applyTransition(cellId: string, transition: TrustCellTransition, metrics: TrustCellObservedMetrics, authorityEpoch: number): CapabilityCell | undefined {
    const now = this.nowMs();
    return this.runInTx(() => {
      const cell = this.getCell(cellId);
      if (!cell) return undefined;
      const nextRequired = transition.escalateThreshold ? computeEscalatedThreshold(cell.requiredConfirmations) : cell.requiredConfirmations;
      const nextOverturns = transition.escalateThreshold ? cell.totalOverturns + 1 : cell.totalOverturns;
      this.db
        .prepare(
          `UPDATE capability_cells
           SET state = ?, consecutive_confirmations = 0, required_confirmations = ?, total_overturns = ?,
               revoked_reason = ?, updated_at_ms = ?
           WHERE id = ?`,
        )
        .run(transition.nextState, nextRequired, nextOverturns, transition.revokedReason ?? cell.revokedReason, now, cellId);
      const updated = this.getCell(cellId)!;
      this.insertEvent(updated, transition.eventKind, metrics, authorityEpoch, now);
      return updated;
    });
  }

  recordOverturn(params: {
    spaceId: string;
    targetPath?: string;
    cellId?: string;
    eventKind: "human_undo" | "human_reject";
    authorityEpoch: number;
    reason: string;
  }): CapabilityCell[] {
    const now = this.nowMs();
    return this.runInTx(() => {
      const candidates = params.cellId
        ? [this.getCell(params.cellId)].filter(
            (c): c is CapabilityCell =>
              Boolean(c) &&
              c!.spaceId === params.spaceId &&
              c!.state !== "frozen_by_user" &&
              !(params.eventKind === "human_undo" && c!.state === "revoked"),
          )
        : this.listCells(params.spaceId).filter((c) => {
            if (c.state === "frozen_by_user") return false;
            if (params.eventKind === "human_undo" && c.state === "revoked") return false;
            if (!params.targetPath) return true;
            const normTarget = params.targetPath.replace(/\/+$/, "");
            const normScope = c.targetScope.replace(/\/+$/, "");
            return normTarget === normScope || normTarget.startsWith(`${normScope}/`);
          });
      const revoked: CapabilityCell[] = [];
      for (const cell of candidates) {
        const nextReq = computeEscalatedThreshold(cell.requiredConfirmations);
        this.db
          .prepare(
            `UPDATE capability_cells
             SET state = 'revoked', consecutive_confirmations = 0, required_confirmations = ?,
                 total_overturns = total_overturns + 1, revoked_reason = ?, updated_at_ms = ?
             WHERE id = ?`,
          )
          .run(nextReq, params.reason, now, cell.id);
        const updated = this.getCell(cell.id)!;
        this.insertEvent(updated, params.eventKind, { bytesChanged: 0, filesCount: 0, costUsd: 0, opsInWindow: updated.opsInWindow }, params.authorityEpoch, now);
        revoked.push(updated);
      }
      return revoked;
    });
  }

  revokeSpaceCellsOnFlip(spaceId: string, authorityEpoch: number, eventKind: "mandate_flip_revoked" | "epoch_revoked", reason: string): CapabilityCell[] {
    const now = this.nowMs();
    return this.runInTx(() => {
      const active = this.listCells(spaceId).filter((c) => c.state === "learning" || c.state === "amortized");
      const revoked: CapabilityCell[] = [];
      for (const cell of active) {
        const nextReq = computeEscalatedThreshold(cell.requiredConfirmations);
        this.db
          .prepare(
            `UPDATE capability_cells
             SET state = 'revoked', consecutive_confirmations = 0, required_confirmations = ?,
                 total_overturns = total_overturns + 1, revoked_reason = ?, updated_at_ms = ?
             WHERE id = ?`,
          )
          .run(nextReq, reason, now, cell.id);
        const updated = this.getCell(cell.id)!;
        this.insertEvent(updated, eventKind, { bytesChanged: 0, filesCount: 0, costUsd: 0, opsInWindow: updated.opsInWindow }, authorityEpoch, now);
        revoked.push(updated);
      }
      return revoked;
    });
  }

  freezeCell(cellId: string, authorityEpoch: number, unfreeze = false): CapabilityCell | undefined {
    const now = this.nowMs();
    return this.runInTx(() => {
      const cell = this.getCell(cellId);
      if (!cell) return undefined;
      const nextState: CapabilityCell["state"] = unfreeze ? "learning" : "frozen_by_user";
      this.db
        .prepare(`UPDATE capability_cells SET state = ?, consecutive_confirmations = 0, revoked_reason = ?, updated_at_ms = ? WHERE id = ?`)
        .run(nextState, unfreeze ? null : "已由你手动冻结", now, cellId);
      const updated = this.getCell(cellId)!;
      this.insertEvent(updated, unfreeze ? "user_unfreeze" : "user_freeze", { bytesChanged: 0, filesCount: 0, costUsd: 0, opsInWindow: updated.opsInWindow }, authorityEpoch, now);
      return updated;
    });
  }

  revokeCell(cellId: string, authorityEpoch: number, reason = "已由你手动吊销"): CapabilityCell | undefined {
    const now = this.nowMs();
    const cleanReason = translateTrustReasonToPlainChinese(reason) ?? "已由你手动吊销";
    return this.runInTx(() => {
      const cell = this.getCell(cellId);
      if (!cell) return undefined;
      const nextReq = computeEscalatedThreshold(cell.requiredConfirmations);
      this.db
        .prepare(
          `UPDATE capability_cells
           SET state = 'revoked', consecutive_confirmations = 0, required_confirmations = ?,
               total_overturns = total_overturns + 1, revoked_reason = ?, updated_at_ms = ?
           WHERE id = ?`,
        )
        .run(nextReq, cleanReason, now, cellId);
      const updated = this.getCell(cellId)!;
      this.insertEvent(updated, "human_reject", { bytesChanged: 0, filesCount: 0, costUsd: 0, opsInWindow: updated.opsInWindow }, authorityEpoch, now);
      return updated;
    });
  }

  /**
   * Batch-revokes specific Trust Cells by ID with optional `inExistingTx: true` so callers sharing
   * `cognition.sqlite` (e.g. atomic WorkspaceGrant revocation) never nest `BEGIN IMMEDIATE`.
   */
  revokeCellsByIds(params: {
    spaceId: string;
    cellIds: readonly string[];
    authorityEpoch: number;
    reason?: string;
    inExistingTx?: boolean;
  }): CapabilityCell[] {
    const uniqueIds = [...new Set(params.cellIds.map((id) => id.trim()).filter(Boolean))];
    if (uniqueIds.length === 0) return [];
    const now = this.nowMs();
    const reason = (params.reason ?? "Revoked by user").trim() || "Revoked by user";
    const exec = (): CapabilityCell[] => {
      const revoked: CapabilityCell[] = [];
      for (const cellId of uniqueIds) {
        const cell = this.getCell(cellId);
        if (!cell || cell.spaceId !== params.spaceId || cell.state === "revoked") continue;
        const nextReq = computeEscalatedThreshold(cell.requiredConfirmations);
        this.db
          .prepare(
            `UPDATE capability_cells
             SET state = 'revoked', consecutive_confirmations = 0, required_confirmations = ?,
                 total_overturns = total_overturns + 1, revoked_reason = ?, updated_at_ms = ?
             WHERE id = ? AND space_id = ?`,
          )
          .run(nextReq, reason, now, cell.id, params.spaceId);
        const updated = this.getCell(cell.id)!;
        this.insertEvent(
          updated,
          "human_reject",
          { bytesChanged: 0, filesCount: 0, costUsd: 0, opsInWindow: updated.opsInWindow },
          params.authorityEpoch,
          now,
        );
        revoked.push(updated);
      }
      return revoked;
    };
    return params.inExistingTx ? exec() : this.runInTx(exec);
  }

  resetCell(cellId: string, authorityEpoch: number, mandateFingerprint: string): CapabilityCell | undefined {
    const now = this.nowMs();
    return this.runInTx(() => {
      const cell = this.getCell(cellId);
      if (!cell) return undefined;
      this.db
        .prepare(
          `UPDATE capability_cells
           SET state = 'learning', consecutive_confirmations = 0, required_confirmations = ?,
               ops_in_window = 0, window_start_ms = ?, authority_epoch = ?, mandate_fingerprint = ?,
               granted_at_ms = NULL, expires_at_ms = NULL, revoked_reason = NULL, updated_at_ms = ?
           WHERE id = ?`,
        )
        .run(TRUST_CELL_DEFAULT_REQUIRED, now, authorityEpoch, mandateFingerprint, now, cellId);
      return this.getCell(cellId)!;
    });
  }

  /** Updates a Trust Cell's bounded envelope; widening an amortized cell resets it to `learning` (`consecutiveConfirmations = 0`). */
  updateEnvelope(
    cellId: string,
    patch: Partial<TrustCellEnvelope>,
    opts?: { maxFilesCeiling?: number },
  ): { cell: CapabilityCell; widened: boolean } | undefined {
    const now = this.nowMs();
    return this.runInTx(() => {
      const cell = this.getCell(cellId);
      if (!cell) return undefined;
      const mergedRaw: TrustCellEnvelope = TrustCellEnvelopeSchema.parse({
        ...cell.envelope,
        ...patch,
      });
      const filesCeiling = opts?.maxFilesCeiling ?? (cell.actionClass === "s2.files_patch_batch" ? 10 : 100);
      const nextEnv: TrustCellEnvelope = {
        ...mergedRaw,
        maxFilesPerAction: Math.min(filesCeiling, Math.max(1, mergedRaw.maxFilesPerAction)),
      };
      const widened =
        nextEnv.maxBytesChanged > cell.envelope.maxBytesChanged ||
        nextEnv.maxFilesPerAction > cell.envelope.maxFilesPerAction ||
        nextEnv.maxCostUsdPerOp > cell.envelope.maxCostUsdPerOp ||
        nextEnv.maxOpsPerHour > cell.envelope.maxOpsPerHour;
      const resetLearning = widened && cell.state === "amortized";
      if (resetLearning) {
        this.db
          .prepare(
            `UPDATE capability_cells
             SET envelope_json = ?, state = 'learning', consecutive_confirmations = 0,
                 granted_at_ms = NULL, expires_at_ms = NULL, updated_at_ms = ?
             WHERE id = ?`,
          )
          .run(JSON.stringify(nextEnv), now, cellId);
      } else {
        this.db
          .prepare(`UPDATE capability_cells SET envelope_json = ?, updated_at_ms = ? WHERE id = ?`)
          .run(JSON.stringify(nextEnv), now, cellId);
      }
      return { cell: this.getCell(cellId)!, widened };
    });
  }

  purgeCompartment(compartmentId: string, opts?: { botId?: string; inExistingTx?: boolean }): number {
    const exec = () => {
      let deleted = Number(this.db.prepare(`DELETE FROM capability_cells WHERE compartment_id = ?`).run(compartmentId).changes);
      if (opts?.botId) {
        deleted += Number(
          this.db.prepare(`DELETE FROM capability_cells WHERE bot_compartment_id = ? OR bot_id = ?`).run(compartmentId, opts.botId).changes,
        );
      } else {
        deleted += Number(this.db.prepare(`DELETE FROM capability_cells WHERE bot_compartment_id = ?`).run(compartmentId).changes);
      }
      return deleted;
    };
    return opts?.inExistingTx ? exec() : this.runInTx(exec);
  }
}
