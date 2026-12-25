import crypto from "node:crypto";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { ApprovalTimeHorizonSchema, IdSchema, SpaceIdSchema, type ApprovalTimeHorizon } from "../../../../packages/contracts/src/index.ts";
import { sha256Hex, type CapToken, type Microkernel } from "../../../../packages/kernel/src/index.ts";
import { runStrictWalTruncateAndVacuum } from "../../../../packages/memory/src/index.ts";
import { isSpaceCompartmentShredded } from "../runtime/basis.ts";
import { deriveActorId, isUnrestrictedHuman, resolveAuthorizedSpaceId } from "../routes/helpers.ts";
import { HUMAN_PORT_ID, type DaemonAuthContext, type RouteSafeDaemonDeps } from "../types.ts";
import type { ConnectorHandlerResult } from "./dispatch.ts";

export const PAYMENT_APPROVAL_PORT_ID = "payment-approval-port";
export const PAYMENT_APPROVAL_SINK_ID = "payment_approval_sink";
export const PAYMENT_ACTION_KINDS = ["payment", "subscription", "budget_increase"] as const;
export type PaymentActionKind = (typeof PAYMENT_ACTION_KINDS)[number];
export const PAYMENT_RECURRENCES = ["one_time", "recurring", "none"] as const;
export type PaymentRecurrence = (typeof PAYMENT_RECURRENCES)[number];
export const PAYMENT_APPROVAL_STATUSES = ["prepared", "settling", "settled", "rejected", "failed"] as const;
export type PaymentApprovalStatus = (typeof PAYMENT_APPROVAL_STATUSES)[number];

const PAYMENT_STAGE_TTL_MS = 30 * 60_000;
const DEFAULT_GLOBAL_DAILY_LIMIT_USD = 50;

export const ProposePaymentApprovalBodySchema = z
  .object({
    id: IdSchema.optional(),
    spaceId: SpaceIdSchema,
    actionKind: z.enum(PAYMENT_ACTION_KINDS),
    recipientOrTarget: z.string().trim().min(1).max(300),
    amountUsd: z.number().finite().positive().max(1_000_000),
    currency: z.string().trim().min(3).max(8).default("USD"),
    amountDisplay: z.string().trim().min(1).max(160),
    recurrence: z.enum(PAYMENT_RECURRENCES),
    memo: z.string().max(2000).default(""),
    budgetScope: z.enum(["space", "global"]).default("space"),
    targetDailyLimitUsd: z.number().finite().positive().max(1_000_000).optional(),
    targetMonthlyLimitUsd: z.number().finite().positive().max(10_000_000).optional(),
    taintedByExternalInput: z.boolean().optional(),
    approvalHorizon: ApprovalTimeHorizonSchema.optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.approvalHorizon !== undefined) {
      if (val.approvalHorizon.kind !== "irreversible_immediate") {
        ctx.addIssue({ code: "custom", path: ["approvalHorizon", "kind"], message: "Only irreversible_immediate horizon is allowed" });
      } else if (val.approvalHorizon.actionKind !== val.actionKind) {
        ctx.addIssue({ code: "custom", path: ["approvalHorizon", "actionKind"], message: "approvalHorizon.actionKind mismatch" });
      }
    }
    if (val.actionKind === "payment" && val.recurrence !== "one_time") {
      ctx.addIssue({ code: "custom", path: ["recurrence"], message: "payment requires recurrence='one_time'" });
    }
    if (val.actionKind === "subscription" && val.recurrence !== "recurring") {
      ctx.addIssue({ code: "custom", path: ["recurrence"], message: "subscription requires recurrence='recurring'" });
    }
  });
export type ProposePaymentApprovalBody = z.infer<typeof ProposePaymentApprovalBodySchema>;

export const ResolvePaymentApprovalBodySchema = z
  .object({ decision: z.enum(["approve", "reject"]), note: z.string().trim().max(500).optional() })
  .strict();
export type ResolvePaymentApprovalBody = z.infer<typeof ResolvePaymentApprovalBodySchema>;

export interface PaymentApprovalRequest {
  readonly id: string; readonly spaceId: string; readonly compartmentId: string; readonly actionKind: PaymentActionKind;
  readonly recipientOrTarget: string; readonly amountUsd: number; readonly currency: string; readonly amountDisplay: string;
  readonly recurrence: PaymentRecurrence; readonly memo: string; readonly budgetScope: "space" | "global";
  readonly targetDailyLimitUsd: number | null; readonly targetMonthlyLimitUsd: number | null;
  readonly approvalHorizon: ApprovalTimeHorizon; readonly tier: "irreversible_immediate";
  readonly status: PaymentApprovalStatus; readonly kernelEffectId: string; readonly authorityEpoch: number;
  readonly proposalSha256: string; readonly proposedBy: string; readonly resolvedBy: string | null;
  readonly resolutionNote: string | null; readonly settlementTxId: string | null;
  readonly createdAtMs: number; readonly updatedAtMs: number; readonly settledAtMs: number | null;
}
export interface PaymentBudgetSnapshot {
  readonly utcDay: string; readonly utcMonth: string;
  readonly globalDailyLimitUsd: number; readonly globalMonthlyLimitUsd: number;
  readonly globalDailySpentUsd: number; readonly globalMonthlySpentUsd: number;
  readonly globalRemainingDailyUsd: number; readonly globalRemainingMonthlyUsd: number;
  readonly spaceDailyLimitUsd: number | null; readonly spaceMonthlyLimitUsd: number | null;
  readonly spaceDailySpentUsd: number; readonly spaceMonthlySpentUsd: number;
  readonly spaceRemainingDailyUsd: number | null; readonly spaceRemainingMonthlyUsd: number | null;
  readonly effectiveRemainingUsd: number;
}
export interface PaymentExecutionReceipt {
  readonly ok: boolean; readonly txId?: string; readonly settledAmountUsd?: number; readonly payeeRef?: string; readonly error?: string;
}
export type PaymentGatewayExecutor = (params: {
  readonly request: PaymentApprovalRequest; readonly fencingToken: number; readonly approvedBy: string;
}) => Promise<PaymentExecutionReceipt> | PaymentExecutionReceipt;

interface PaymentRow {
  id: string; space_id: string; compartment_id: string; action_kind: PaymentActionKind;
  recipient_or_target: string; amount_usd: number; currency: string; amount_display: string;
  recurrence: PaymentRecurrence; memo: string; budget_scope: "space" | "global";
  target_daily_limit_usd: number | null; target_monthly_limit_usd: number | null;
  approval_horizon_json: string; status: PaymentApprovalStatus; kernel_effect_id: string;
  authority_epoch: number; proposal_sha256: string; proposed_by: string; resolved_by: string | null;
  resolution_note: string | null; settlement_tx_id: string | null;
  created_at_ms: number; updated_at_ms: number; settled_at_ms: number | null;
}

const toUtcDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
const toUtcMonth = (ms: number): string => new Date(ms).toISOString().slice(0, 7);
const hasSqliteTable = (db: DatabaseSync, name: string): boolean =>
  db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(name) !== undefined;

function mapPaymentRow(r: PaymentRow): PaymentApprovalRequest {
  return {
    id: r.id, spaceId: r.space_id, compartmentId: r.compartment_id, actionKind: r.action_kind,
    recipientOrTarget: r.recipient_or_target, amountUsd: Number(r.amount_usd), currency: r.currency,
    amountDisplay: r.amount_display, recurrence: r.recurrence, memo: r.memo, budgetScope: r.budget_scope,
    targetDailyLimitUsd: r.target_daily_limit_usd !== null ? Number(r.target_daily_limit_usd) : null,
    targetMonthlyLimitUsd: r.target_monthly_limit_usd !== null ? Number(r.target_monthly_limit_usd) : null,
    approvalHorizon: ApprovalTimeHorizonSchema.parse(JSON.parse(r.approval_horizon_json)),
    tier: "irreversible_immediate", status: r.status, kernelEffectId: r.kernel_effect_id,
    authorityEpoch: Number(r.authority_epoch), proposalSha256: r.proposal_sha256, proposedBy: r.proposed_by,
    resolvedBy: r.resolved_by, resolutionNote: r.resolution_note, settlementTxId: r.settlement_tx_id,
    createdAtMs: Number(r.created_at_ms), updatedAtMs: Number(r.updated_at_ms),
    settledAtMs: r.settled_at_ms !== null ? Number(r.settled_at_ms) : null,
  };
}

export function initPaymentApprovalSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS payment_approval_requests (
      id TEXT PRIMARY KEY, space_id TEXT NOT NULL, compartment_id TEXT NOT NULL,
      action_kind TEXT NOT NULL CHECK (action_kind IN ('payment', 'subscription', 'budget_increase')),
      recipient_or_target TEXT NOT NULL, amount_usd REAL NOT NULL CHECK (amount_usd > 0),
      currency TEXT NOT NULL DEFAULT 'USD', amount_display TEXT NOT NULL,
      recurrence TEXT NOT NULL CHECK (recurrence IN ('one_time', 'recurring', 'none')),
      memo TEXT NOT NULL DEFAULT '', budget_scope TEXT NOT NULL DEFAULT 'space' CHECK (budget_scope IN ('space', 'global')),
      target_daily_limit_usd REAL, target_monthly_limit_usd REAL, approval_horizon_json TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('prepared', 'settling', 'settled', 'rejected', 'failed')),
      kernel_effect_id TEXT NOT NULL, authority_epoch INTEGER NOT NULL, proposal_sha256 TEXT NOT NULL,
      proposed_by TEXT NOT NULL, resolved_by TEXT, resolution_note TEXT, settlement_tx_id TEXT,
      utc_day TEXT NOT NULL, utc_month TEXT NOT NULL, created_at_ms INTEGER NOT NULL, updated_at_ms INTEGER NOT NULL, settled_at_ms INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_pay_req_space ON payment_approval_requests(space_id, created_at_ms DESC);
    CREATE INDEX IF NOT EXISTS idx_pay_req_cmp ON payment_approval_requests(compartment_id);
    CREATE INDEX IF NOT EXISTS idx_pay_req_day ON payment_approval_requests(utc_day, status);
    CREATE INDEX IF NOT EXISTS idx_pay_req_month ON payment_approval_requests(utc_month, status);
    CREATE TABLE IF NOT EXISTS payment_budget_limits (
      scope_key TEXT PRIMARY KEY, daily_limit_usd REAL, monthly_limit_usd REAL, updated_at_ms INTEGER NOT NULL
    );
  `);
}

export function ensurePaymentApprovalPortRegistered(kernel: Microkernel): void {
  try { kernel.getPort(PAYMENT_APPROVAL_PORT_ID); } catch {
    kernel.registerPort({
      id: PAYMENT_APPROVAL_PORT_ID, kind: "deterministic", trusted: false, externalEgress: true,
      physicalCeiling: "irreversible", allowedProvenance: ["stated", "verified", "claimed", "inferred"],
    });
  }
}

function cancelUndispatchedKernelEffect(
  kernel: Microkernel,
  effectId: string,
): { released: boolean; state: string } | null {
  try {
    const eff = kernel.getEffect(effectId);
    if (eff && (eff.state === "Prepared" || eff.state === "Authorized") && Number(eff.request_out ?? 0) === 0) {
      return kernel.cancelEffect(effectId);
    }
  } catch { /* ignore */ }
  return null;
}

export function cancelPendingPaymentEffectsForCompartmentInDb(
  db: DatabaseSync,
  kernel: Microkernel,
  compartmentId: string,
  spaceId?: string | null,
): string[] {
  if (!hasSqliteTable(db, "payment_approval_requests")) return [];
  const rows = (spaceId
    ? db.prepare(`SELECT kernel_effect_id FROM payment_approval_requests WHERE compartment_id = ? OR space_id = ?`).all(compartmentId, spaceId)
    : db.prepare(`SELECT kernel_effect_id FROM payment_approval_requests WHERE compartment_id = ?`).all(compartmentId)) as Array<{ kernel_effect_id: string }>;
  const cancelledIds: string[] = [];
  for (const row of rows) {
    const eid = row.kernel_effect_id;
    try {
      const eff = kernel.getEffect(eid);
      if (eff && (eff.state === "Prepared" || eff.state === "Authorized") && Number(eff.request_out ?? 0) === 0) {
        kernel.cancelEffect(eid);
        cancelledIds.push(eid);
      }
    } catch { /* ignore */ }
  }
  return cancelledIds;
}

export function purgePaymentApprovalsByCompartmentInDb(
  db: DatabaseSync,
  compartmentId: string,
  opts?: { spaceId?: string | null; skipVacuum?: boolean },
): { deletedRows: number; deletedIds: string[]; effectIds: string[] } {
  if (!hasSqliteTable(db, "payment_approval_requests")) return { deletedRows: 0, deletedIds: [], effectIds: [] };
  const spaceId = opts?.spaceId ?? null;
  let deletedRows = 0;
  let deletedIds: string[] = [];
  let effectIds: string[] = [];
  db.exec("PRAGMA secure_delete = ON; BEGIN IMMEDIATE;");
  try {
    const rows = (spaceId
      ? db.prepare(`SELECT id, kernel_effect_id FROM payment_approval_requests WHERE compartment_id = ? OR space_id = ?`).all(compartmentId, spaceId)
      : db.prepare(`SELECT id, kernel_effect_id FROM payment_approval_requests WHERE compartment_id = ?`).all(compartmentId)) as Array<{ id: string; kernel_effect_id: string }>;
    deletedIds = rows.map((r) => r.id);
    effectIds = rows.map((r) => r.kernel_effect_id);
    deletedRows = Number((spaceId
      ? db.prepare(`DELETE FROM payment_approval_requests WHERE compartment_id = ? OR space_id = ?`).run(compartmentId, spaceId)
      : db.prepare(`DELETE FROM payment_approval_requests WHERE compartment_id = ?`).run(compartmentId)).changes);
    if (spaceId && hasSqliteTable(db, "payment_budget_limits")) {
      db.prepare(`DELETE FROM payment_budget_limits WHERE scope_key = ?`).run(`space:${spaceId}`);
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  if (!opts?.skipVacuum) runStrictWalTruncateAndVacuum(db, `payment_approval:${compartmentId}`);
  return { deletedRows, deletedIds, effectIds };
}

const defaultSimulatedPayeeExecutor: PaymentGatewayExecutor = ({ request }) => ({
  ok: true, txId: `sim_tx_${crypto.randomUUID().slice(0, 12)}`, settledAmountUsd: request.amountUsd, payeeRef: request.recipientOrTarget,
});

/** Durable SQLite store for human-confirmed payment/subscription/budget-increase flows (`F-01.08`). */
export class PaymentApprovalStore {
  private readonly db: DatabaseSync;
  private readonly ownsDb: boolean;
  private readonly nowMs: () => number;
  private executor: PaymentGatewayExecutor;

  constructor(opts: { db?: DatabaseSync; dbPath?: string; nowMs?: () => number; executor?: PaymentGatewayExecutor }) {
    this.ownsDb = !opts.db;
    this.db = opts.db ?? new DatabaseSync(opts.dbPath ?? ":memory:");
    if (this.ownsDb) this.db.exec("PRAGMA busy_timeout = 5000;");
    this.nowMs = opts.nowMs ?? (() => Date.now());
    this.executor = opts.executor ?? defaultSimulatedPayeeExecutor;
    initPaymentApprovalSchema(this.db);
  }

  setExecutor(executor: PaymentGatewayExecutor): void { this.executor = executor; }
  getExecutor(): PaymentGatewayExecutor { return this.executor; }

  setBudgetLimits(params: { spaceId?: string | null; dailyLimitUsd?: number | null; monthlyLimitUsd?: number | null }): void {
    const scopeKey = params.spaceId ? `space:${SpaceIdSchema.parse(params.spaceId)}` : "global";
    this.db
      .prepare(
        `INSERT INTO payment_budget_limits(scope_key, daily_limit_usd, monthly_limit_usd, updated_at_ms) VALUES (?, ?, ?, ?)
         ON CONFLICT(scope_key) DO UPDATE SET
           daily_limit_usd = COALESCE(excluded.daily_limit_usd, payment_budget_limits.daily_limit_usd),
           monthly_limit_usd = COALESCE(excluded.monthly_limit_usd, payment_budget_limits.monthly_limit_usd),
           updated_at_ms = excluded.updated_at_ms`,
      )
      .run(scopeKey, params.dailyLimitUsd ?? null, params.monthlyLimitUsd ?? null, this.nowMs());
  }

  getBudgetSnapshot(params: { spaceId?: string | null; nowMs?: number } = {}): PaymentBudgetSnapshot {
    const now = params.nowMs ?? this.nowMs();
    const utcDay = toUtcDay(now);
    const utcMonth = toUtcMonth(now);
    const globalRow = this.db.prepare(`SELECT daily_limit_usd, monthly_limit_usd FROM payment_budget_limits WHERE scope_key = 'global'`).get() as
      | { daily_limit_usd: number | null; monthly_limit_usd: number | null }
      | undefined;
    let daemonMetaDaily = DEFAULT_GLOBAL_DAILY_LIMIT_USD;
    if (hasSqliteTable(this.db, "daemon_meta")) {
      const meta = this.db.prepare(`SELECT value FROM daemon_meta WHERE key = 'daily_limit_usd'`).get() as { value: string } | undefined;
      const parsed = meta ? Number(meta.value) : NaN;
      if (Number.isFinite(parsed) && parsed > 0) daemonMetaDaily = parsed;
    }
    const globalDailyLimitUsd = globalRow?.daily_limit_usd ?? daemonMetaDaily;
    const globalMonthlyLimitUsd = globalRow?.monthly_limit_usd ?? Number((globalDailyLimitUsd * 30).toFixed(6));
    const spaceRow = params.spaceId
      ? (this.db.prepare(`SELECT daily_limit_usd, monthly_limit_usd FROM payment_budget_limits WHERE scope_key = ?`).get(`space:${params.spaceId}`) as
          | { daily_limit_usd: number | null; monthly_limit_usd: number | null }
          | undefined)
      : undefined;

    const sumPay = (where: string, ...args: Array<string | number>): number =>
      Number((this.db.prepare(`SELECT COALESCE(SUM(amount_usd), 0) AS s FROM payment_approval_requests WHERE action_kind IN ('payment', 'subscription') AND status IN ('settled', 'settling') AND ${where}`).get(...args) as { s: number }).s || 0);
    const sumSpend = (where: string, ...args: Array<string | number>): number =>
      hasSqliteTable(this.db, "spend_records")
        ? Number((this.db.prepare(`SELECT COALESCE(SUM(cost_usd), 0) AS s FROM spend_records WHERE ${where}`).get(...args) as { s: number }).s || 0)
        : 0;

    const globalDailySpentUsd = sumPay(`utc_day = ?`, utcDay) + sumSpend(`utc_day = ?`, utcDay);
    const globalMonthlySpentUsd = sumPay(`utc_month = ?`, utcMonth) + sumSpend(`substr(utc_day, 1, 7) = ?`, utcMonth);
    const spaceDailySpentUsd = params.spaceId ? sumPay(`space_id = ? AND utc_day = ?`, params.spaceId, utcDay) + sumSpend(`space_id = ? AND utc_day = ?`, params.spaceId, utcDay) : 0;
    const spaceMonthlySpentUsd = params.spaceId ? sumPay(`space_id = ? AND utc_month = ?`, params.spaceId, utcMonth) + sumSpend(`space_id = ? AND substr(utc_day, 1, 7) = ?`, params.spaceId, utcMonth) : 0;
    const globalRemainingDailyUsd = Math.max(0, Number((globalDailyLimitUsd - globalDailySpentUsd).toFixed(6)));
    const globalRemainingMonthlyUsd = Math.max(0, Number((globalMonthlyLimitUsd - globalMonthlySpentUsd).toFixed(6)));
    const spaceDailyLimitUsd = spaceRow?.daily_limit_usd ?? null;
    const spaceMonthlyLimitUsd = spaceRow?.monthly_limit_usd ?? null;
    const spaceRemainingDailyUsd = spaceDailyLimitUsd !== null ? Math.max(0, Number((spaceDailyLimitUsd - spaceDailySpentUsd).toFixed(6))) : null;
    const spaceRemainingMonthlyUsd = spaceMonthlyLimitUsd !== null ? Math.max(0, Number((spaceMonthlyLimitUsd - spaceMonthlySpentUsd).toFixed(6))) : null;
    const candidates = [globalRemainingDailyUsd, globalRemainingMonthlyUsd];
    if (spaceRemainingDailyUsd !== null) candidates.push(spaceRemainingDailyUsd);
    if (spaceRemainingMonthlyUsd !== null) candidates.push(spaceRemainingMonthlyUsd);

    return {
      utcDay, utcMonth, globalDailyLimitUsd, globalMonthlyLimitUsd, globalDailySpentUsd, globalMonthlySpentUsd,
      globalRemainingDailyUsd, globalRemainingMonthlyUsd, spaceDailyLimitUsd, spaceMonthlyLimitUsd,
      spaceDailySpentUsd, spaceMonthlySpentUsd, spaceRemainingDailyUsd, spaceRemainingMonthlyUsd,
      effectiveRemainingUsd: Math.min(...candidates),
    };
  }

  checkBudgetSufficient(spaceId: string, amountUsd: number, nowMs = this.nowMs()): { ok: boolean; budget: PaymentBudgetSnapshot; reason?: string } {
    const budget = this.getBudgetSnapshot({ spaceId, nowMs });
    const eps = 1e-9;
    if (budget.globalDailySpentUsd + amountUsd > budget.globalDailyLimitUsd + eps) return { ok: false, budget, reason: "Global daily budget limit exceeded" };
    if (budget.globalMonthlySpentUsd + amountUsd > budget.globalMonthlyLimitUsd + eps) return { ok: false, budget, reason: "Global monthly budget limit exceeded" };
    if (budget.spaceDailyLimitUsd !== null && budget.spaceDailySpentUsd + amountUsd > budget.spaceDailyLimitUsd + eps) return { ok: false, budget, reason: "Space daily budget limit exceeded" };
    if (budget.spaceMonthlyLimitUsd !== null && budget.spaceMonthlySpentUsd + amountUsd > budget.spaceMonthlyLimitUsd + eps) return { ok: false, budget, reason: "Space monthly budget limit exceeded" };
    return { ok: true, budget };
  }

  insertPrepared(params: {
    id: string; spaceId: string; compartmentId: string; input: ProposePaymentApprovalBody; approvalHorizon: ApprovalTimeHorizon;
    kernelEffectId: string; authorityEpoch: number; proposalSha256: string; proposedBy: string; nowMs?: number;
  }): { ok: true; request: PaymentApprovalRequest; budget: PaymentBudgetSnapshot } | { ok: false; code: "BudgetExhausted" | "DuplicateId"; budget?: PaymentBudgetSnapshot; reason?: string } {
    const now = params.nowMs ?? this.nowMs();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (this.db.prepare(`SELECT 1 FROM payment_approval_requests WHERE id = ?`).get(params.id)) {
        this.db.exec("ROLLBACK");
        return { ok: false, code: "DuplicateId" };
      }
      const check = params.input.actionKind === "budget_increase"
        ? { ok: true, budget: this.getBudgetSnapshot({ spaceId: params.spaceId, nowMs: now }) }
        : this.checkBudgetSufficient(params.spaceId, params.input.amountUsd, now);
      if (!check.ok) { this.db.exec("ROLLBACK"); return { ok: false, code: "BudgetExhausted", budget: check.budget, reason: check.reason }; }
      this.db
        .prepare(
          `INSERT INTO payment_approval_requests(id, space_id, compartment_id, action_kind, recipient_or_target, amount_usd, currency, amount_display, recurrence, memo, budget_scope, target_daily_limit_usd, target_monthly_limit_usd, approval_horizon_json, status, kernel_effect_id, authority_epoch, proposal_sha256, proposed_by, resolved_by, resolution_note, settlement_tx_id, utc_day, utc_month, created_at_ms, updated_at_ms, settled_at_ms)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'prepared', ?, ?, ?, ?, NULL, NULL, NULL, ?, ?, ?, ?, NULL)`,
        )
        .run(
          params.id, params.spaceId, params.compartmentId, params.input.actionKind, params.input.recipientOrTarget,
          params.input.amountUsd, params.input.currency, params.input.amountDisplay, params.input.recurrence,
          params.input.memo, params.input.budgetScope, params.input.targetDailyLimitUsd ?? null,
          params.input.targetMonthlyLimitUsd ?? null, JSON.stringify(params.approvalHorizon), params.kernelEffectId,
          params.authorityEpoch, params.proposalSha256, params.proposedBy, toUtcDay(now), toUtcMonth(now), now, now,
        );
      const row = this.db.prepare(`SELECT * FROM payment_approval_requests WHERE id = ?`).get(params.id) as unknown as PaymentRow;
      this.db.exec("COMMIT");
      return { ok: true, request: mapPaymentRow(row), budget: check.budget };
    } catch (err) { this.db.exec("ROLLBACK"); throw err; }
  }

  getRequest(id: string): PaymentApprovalRequest | undefined {
    const row = this.db.prepare(`SELECT * FROM payment_approval_requests WHERE id = ?`).get(id) as PaymentRow | undefined;
    return row ? mapPaymentRow(row) : undefined;
  }

  listRequests(opts?: { spaceId?: string; status?: PaymentApprovalStatus; limit?: number }): PaymentApprovalRequest[] {
    const limit = Math.max(1, Math.min(200, Math.floor(opts?.limit ?? 100)));
    let sql = `SELECT * FROM payment_approval_requests WHERE 1 = 1`;
    const args: Array<string | number> = [];
    if (opts?.spaceId) { sql += ` AND space_id = ?`; args.push(opts.spaceId); }
    if (opts?.status) { sql += ` AND status = ?`; args.push(opts.status); }
    sql += ` ORDER BY created_at_ms DESC LIMIT ?`;
    args.push(limit);
    return (this.db.prepare(sql).all(...args) as unknown as PaymentRow[]).map(mapPaymentRow);
  }

  /** Atomically transitions `prepared -> settling` under `BEGIN IMMEDIATE` after live TOCTOU budget re-check. */
  claimForSettlement(id: string, nowMs = this.nowMs()):
    | { ok: true; request: PaymentApprovalRequest }
    | { ok: false; code: "NotFound" | "AlreadySettled" | "AlreadyRejected" | "InvalidState" | "BudgetExhausted"; request?: PaymentApprovalRequest; budget?: PaymentBudgetSnapshot; reason?: string } {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const row = this.db.prepare(`SELECT * FROM payment_approval_requests WHERE id = ?`).get(id) as PaymentRow | undefined;
      if (!row) { this.db.exec("ROLLBACK"); return { ok: false, code: "NotFound" }; }
      const req = mapPaymentRow(row);
      if (req.status === "settled" || req.status === "settling") { this.db.exec("ROLLBACK"); return { ok: false, code: "AlreadySettled", request: req }; }
      if (req.status === "rejected") { this.db.exec("ROLLBACK"); return { ok: false, code: "AlreadyRejected", request: req }; }
      if (req.status !== "prepared") { this.db.exec("ROLLBACK"); return { ok: false, code: "InvalidState", request: req }; }
      if (req.actionKind !== "budget_increase") {
        const check = this.checkBudgetSufficient(req.spaceId, req.amountUsd, nowMs);
        if (!check.ok) { this.db.exec("ROLLBACK"); return { ok: false, code: "BudgetExhausted", request: req, budget: check.budget, reason: check.reason }; }
      }
      const upd = this.db
        .prepare(
          `UPDATE payment_approval_requests SET status = 'settling', utc_day = ?, utc_month = ?, updated_at_ms = ? WHERE id = ? AND status = 'prepared'`,
        )
        .run(toUtcDay(nowMs), toUtcMonth(nowMs), nowMs, id);
      if (Number(upd.changes) !== 1) { this.db.exec("ROLLBACK"); return { ok: false, code: "AlreadySettled", request: req }; }
      const claimed = this.db.prepare(`SELECT * FROM payment_approval_requests WHERE id = ?`).get(id) as unknown as PaymentRow;
      this.db.exec("COMMIT");
      return { ok: true, request: mapPaymentRow(claimed) };
    } catch (err) { this.db.exec("ROLLBACK"); throw err; }
  }

  finalizeSettled(params: { id: string; resolvedBy: string; resolutionNote?: string | null; settlementTxId: string; nowMs?: number }): PaymentApprovalRequest {
    const now = params.nowMs ?? this.nowMs();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db
        .prepare(`UPDATE payment_approval_requests SET status = 'settled', resolved_by = ?, resolution_note = ?, settlement_tx_id = ?, utc_day = ?, utc_month = ?, settled_at_ms = ?, updated_at_ms = ? WHERE id = ? AND status = 'settling'`)
        .run(params.resolvedBy, params.resolutionNote ?? null, params.settlementTxId, toUtcDay(now), toUtcMonth(now), now, now, params.id);
      const req = mapPaymentRow(this.db.prepare(`SELECT * FROM payment_approval_requests WHERE id = ?`).get(params.id) as unknown as PaymentRow);
      if (req.actionKind === "budget_increase") {
        const scopeSpace = req.budgetScope === "space" ? req.spaceId : null;
        const nextDaily = req.targetDailyLimitUsd ?? req.amountUsd;
        this.setBudgetLimits({ spaceId: scopeSpace, dailyLimitUsd: nextDaily, monthlyLimitUsd: req.targetMonthlyLimitUsd ?? null });
        if (scopeSpace === null && hasSqliteTable(this.db, "daemon_meta")) {
          this.db.prepare(`INSERT OR REPLACE INTO daemon_meta(key, value) VALUES ('daily_limit_usd', ?)`).run(String(nextDaily));
        }
      }
      this.db.exec("COMMIT");
      return req;
    } catch (err) { this.db.exec("ROLLBACK"); throw err; }
  }

  finalizeFailed(params: { id: string; resolvedBy: string; resolutionNote?: string | null; nowMs?: number }): PaymentApprovalRequest {
    this.db
      .prepare(`UPDATE payment_approval_requests SET status = 'failed', resolved_by = ?, resolution_note = ?, updated_at_ms = ? WHERE id = ? AND status = 'settling'`)
      .run(params.resolvedBy, params.resolutionNote ?? null, params.nowMs ?? this.nowMs(), params.id);
    return mapPaymentRow(this.db.prepare(`SELECT * FROM payment_approval_requests WHERE id = ?`).get(params.id) as unknown as PaymentRow);
  }

  markFailedFromPrepared(params: { id: string; resolvedBy: string; resolutionNote?: string | null; nowMs?: number }): PaymentApprovalRequest | undefined {
    this.db
      .prepare(`UPDATE payment_approval_requests SET status = 'failed', resolved_by = ?, resolution_note = ?, updated_at_ms = ? WHERE id = ? AND status = 'prepared'`)
      .run(params.resolvedBy, params.resolutionNote ?? null, params.nowMs ?? this.nowMs(), params.id);
    const row = this.db.prepare(`SELECT * FROM payment_approval_requests WHERE id = ?`).get(params.id) as PaymentRow | undefined;
    return row ? mapPaymentRow(row) : undefined;
  }

  markRejected(params: { id: string; resolvedBy: string; resolutionNote?: string | null; nowMs?: number }):
    | { ok: true; request: PaymentApprovalRequest }
    | { ok: false; code: "NotFound" | "AlreadySettled" | "AlreadyRejected"; request?: PaymentApprovalRequest } {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const row = this.db.prepare(`SELECT * FROM payment_approval_requests WHERE id = ?`).get(params.id) as PaymentRow | undefined;
      if (!row) { this.db.exec("ROLLBACK"); return { ok: false, code: "NotFound" }; }
      const req = mapPaymentRow(row);
      if (req.status === "settled" || req.status === "settling") { this.db.exec("ROLLBACK"); return { ok: false, code: "AlreadySettled", request: req }; }
      if (req.status === "rejected") { this.db.exec("ROLLBACK"); return { ok: false, code: "AlreadyRejected", request: req }; }
      this.db.prepare(`UPDATE payment_approval_requests SET status = 'rejected', resolved_by = ?, resolution_note = ?, updated_at_ms = ? WHERE id = ? AND status = 'prepared'`)
        .run(params.resolvedBy, params.resolutionNote ?? null, params.nowMs ?? this.nowMs(), params.id);
      const updated = this.db.prepare(`SELECT * FROM payment_approval_requests WHERE id = ?`).get(params.id) as unknown as PaymentRow;
      this.db.exec("COMMIT");
      return { ok: true, request: mapPaymentRow(updated) };
    } catch (err) { this.db.exec("ROLLBACK"); throw err; }
  }

  purgeByCompartment(compartmentId: string, opts?: { spaceId?: string | null; skipVacuum?: boolean }) {
    return purgePaymentApprovalsByCompartmentInDb(this.db, compartmentId, opts);
  }
  close(): void { if (this.ownsDb) this.db.close(); }
}

const storesByDaemonStore = new WeakMap<object, PaymentApprovalStore>();
const executorsByDaemonStore = new WeakMap<object, PaymentGatewayExecutor>();

/**
 * Payment approval erasure (compartment + Bot Forget + Ring-0 2PC cancellation) is registered
 * canonically via built-in `builtin:payment-approval-requests` in `shred-participants.ts`.
 */
export function ensurePaymentShredParticipantRegistered(): void {}

/** Explicitly constructs & attaches a shared `PaymentApprovalStore` during Daemon boot (eager shred wiring). */
export function createAttachedPaymentApprovalStore(params: {
  store: { getDatabase(): DatabaseSync };
  nowMs?: () => number;
}): { paymentApprovalStore: PaymentApprovalStore; detach(): void } {
  ensurePaymentShredParticipantRegistered();
  const key = params.store as object;
  const paymentApprovalStore = new PaymentApprovalStore({
    db: params.store.getDatabase(),
    nowMs: params.nowMs,
    executor: executorsByDaemonStore.get(key),
  });
  storesByDaemonStore.set(key, paymentApprovalStore);
  return {
    paymentApprovalStore,
    detach() {
      if (storesByDaemonStore.get(key) === paymentApprovalStore) {
        storesByDaemonStore.delete(key);
      }
    },
  };
}

/** Resolves the shared `PaymentApprovalStore` bound to a daemon's `daemon.sqlite` handle and ensures Forget wiring. */
export function resolvePaymentApprovalStore(deps: RouteSafeDaemonDeps): PaymentApprovalStore {
  ensurePaymentShredParticipantRegistered();
  const key = deps.store as object;
  if (deps.paymentApprovalStore) {
    const pendingExec = executorsByDaemonStore.get(key);
    if (pendingExec && deps.paymentApprovalStore.getExecutor() !== pendingExec) {
      deps.paymentApprovalStore.setExecutor(pendingExec);
    }
    return deps.paymentApprovalStore;
  }
  let existing = storesByDaemonStore.get(key);
  if (!existing) {
    const maybeDb = (deps.store as unknown as { getDatabase?: () => DatabaseSync }).getDatabase?.();
    existing = maybeDb
      ? new PaymentApprovalStore({ db: maybeDb, nowMs: deps.nowMs, executor: executorsByDaemonStore.get(key) })
      : new PaymentApprovalStore({ dbPath: path.join(deps.dataDir, "daemon.sqlite"), nowMs: deps.nowMs, executor: executorsByDaemonStore.get(key) });
    storesByDaemonStore.set(key, existing);
  }
  return existing;
}

/** Binds a simulated payee callback or controlled payment gateway executor to a daemon/store instance. */
export function setPaymentGatewayExecutor(
  target: (Pick<RouteSafeDaemonDeps, "store"> & { paymentApprovalStore?: PaymentApprovalStore }) | PaymentApprovalStore,
  executor: PaymentGatewayExecutor,
): void {
  if (target instanceof PaymentApprovalStore) { target.setExecutor(executor); return; }
  executorsByDaemonStore.set(target.store as object, executor);
  target.paymentApprovalStore?.setExecutor(executor);
  storesByDaemonStore.get(target.store as object)?.setExecutor(executor);
}

function buildPaymentExportCap(compartmentId: string, bootNow: number, epoch: number): CapToken {
  const exp = bootNow + PAYMENT_STAGE_TTL_MS;
  return {
    id: `cap_pay_${crypto.randomUUID().slice(0, 12)}`, issuer: "daemon-port", subject: "payment-approval", compartment: compartmentId,
    allowedActions: [{ right: "Export", target: PAYMENT_APPROVAL_SINK_ID, purpose: "external_effect", worldScope: "real" }],
    issuedEpoch: epoch, execExpiresBootMs: exp, kekExpiresBootMs: exp, worldScope: "real", maxDisclosureBits: 64,
  };
}

export function proposePaymentApproval(params: {
  deps: RouteSafeDaemonDeps; auth: DaemonAuthContext; space: { id: string; compartmentId: string }; input: ProposePaymentApprovalBody;
}): ConnectorHandlerResult {
  const { deps, auth, space, input } = params;
  if (input.actionKind === "budget_increase" && input.budgetScope === "global" && !isUnrestrictedHuman(auth)) {
    return {
      status: 403,
      body: { error: "SovereignGateDenied: proposing a global budget increase strictly requires unrestricted human authority" },
    };
  }
  const verdict = deps.getLeakFirewallForAuth(auth).inspect([input.recipientOrTarget, input.amountDisplay, input.memo].join("\n"));
  if (verdict.action === "block") {
    return { status: 422, body: { error: "SecretLeakBlocked", message: "Payment proposal blocked by OutboundLeakFirewall", findings: verdict.findings } };
  }
  const approvalHorizon = ApprovalTimeHorizonSchema.parse({
    kind: "irreversible_immediate", actionKind: input.actionKind, revocable: false,
    recipientOrTarget: input.recipientOrTarget, amountDisplay: input.amountDisplay, recurrence: input.recurrence,
    ...(input.taintedByExternalInput !== undefined ? { taintedByExternalInput: input.taintedByExternalInput } : {}),
  });
  const payStore = resolvePaymentApprovalStore(deps);
  if (input.actionKind !== "budget_increase") {
    const preBudget = payStore.checkBudgetSufficient(space.id, input.amountUsd, deps.nowMs());
    if (!preBudget.ok) return { status: 402, body: { error: "BudgetExhausted", message: preBudget.reason, budget: preBudget.budget } };
  }
  ensurePaymentApprovalPortRegistered(deps.kernel);
  const requestId = input.id ?? `pay_${crypto.randomUUID().slice(0, 12)}`;
  const effectId = `eff_pay_${crypto.randomUUID().slice(0, 14)}`;
  const proposalSha256 = sha256Hex(JSON.stringify({ spaceId: space.id, actionKind: input.actionKind, recipientOrTarget: input.recipientOrTarget, amountUsd: input.amountUsd, currency: input.currency, amountDisplay: input.amountDisplay, recurrence: input.recurrence, memo: input.memo, budgetScope: input.budgetScope }));
  const epoch = deps.kernel.getAuthorityEpoch();
  const prepared = deps.kernel.prepareExternalEffect({
    effectId, portId: PAYMENT_APPROVAL_PORT_ID, declaredClass: "irreversible",
    mutexTuple: sha256Hex(`${space.id}:payment:${requestId}`), sinkId: PAYMENT_APPROVAL_SINK_ID,
    idempotent: false, probeMode: "monotonic_cursor", preWatermark: `sha256:${proposalSha256}`,
    payload: { paymentHash: sha256Hex(requestId), proposalSha256 },
    cap: buildPaymentExportCap(space.compartmentId, deps.kernel.clock.bootNowMs(), epoch), cost: { disclosure: 1 },
  });
  const inserted = payStore.insertPrepared({
    id: requestId, spaceId: space.id, compartmentId: space.compartmentId, input, approvalHorizon,
    kernelEffectId: effectId, authorityEpoch: epoch, proposalSha256, proposedBy: deriveActorId(auth), nowMs: deps.nowMs(),
  });
  if (!inserted.ok) {
    try { deps.kernel.cancelEffect(effectId); } catch { /* ignore */ }
    if (inserted.code === "BudgetExhausted") return { status: 402, body: { error: "BudgetExhausted", message: inserted.reason, budget: inserted.budget } };
    return { status: 409, body: { error: "PaymentRequestAlreadyExists" } };
  }
  deps.store.emitEvent({ type: "effect.prepared", spaceId: space.id, entityId: effectId, authorityEpoch: epoch, payload: { portId: PAYMENT_APPROVAL_PORT_ID, sinkId: PAYMENT_APPROVAL_SINK_ID, witnessSha256: proposalSha256 } });
  return { status: 202, body: { staged: true, request: inserted.request, effectId, state: prepared.state, approvalHorizon, tier: "irreversible_immediate", budget: inserted.budget } };
}

export function listPaymentApprovals(params: { deps: RouteSafeDaemonDeps; spaceId?: string; status?: PaymentApprovalStatus; limit?: number }) {
  const payStore = resolvePaymentApprovalStore(params.deps);
  return {
    payments: payStore.listRequests({ spaceId: params.spaceId, status: params.status, limit: params.limit }),
    budget: payStore.getBudgetSnapshot({ spaceId: params.spaceId ?? null, nowMs: params.deps.nowMs() }),
  };
}

export async function resolvePaymentApproval(params: {
  deps: RouteSafeDaemonDeps; auth: DaemonAuthContext; requestId: string; input: ResolvePaymentApprovalBody;
}): Promise<ConnectorHandlerResult> {
  const { deps, auth, requestId, input } = params;
  if (!isUnrestrictedHuman(auth)) {
    return { status: 403, body: { error: "SovereignGateDenied: resolving payment or budget proposals strictly requires unrestricted human confirmation" } };
  }
  if (!IdSchema.safeParse(requestId).success) return { status: 400, body: { error: "InvalidPaymentRequestId" } };

  const payStore = resolvePaymentApprovalStore(deps);
  const existing = payStore.getRequest(requestId);
  if (!existing) return { status: 404, body: { error: "PaymentRequestNotFound" } };
  const scope = resolveAuthorizedSpaceId(auth, existing.spaceId);
  if (!scope.ok) return { status: scope.status, body: { error: scope.error } };
  const space = deps.store.getSpace(existing.spaceId);
  if (!space) return { status: 404, body: { error: "SpaceNotFound" } };
  if (isSpaceCompartmentShredded(deps, space)) return { status: 410, body: { error: "CompartmentShredded" } };

  const actorId = deriveActorId(auth);
  const currentEpoch = deps.kernel.getAuthorityEpoch();
  if (input.decision === "reject") {
    const marked = payStore.markRejected({ id: existing.id, resolvedBy: actorId, resolutionNote: input.note ?? null, nowMs: deps.nowMs() });
    if (!marked.ok) return { status: 409, body: { error: marked.code, request: marked.request } };
    let cancelled: { released: boolean; state: string } = { released: false, state: "Reconciled" };
    try { cancelled = deps.kernel.cancelEffect(existing.kernelEffectId); } catch { /* ignore */ }
    deps.store.emitEvent({ type: "effect.cancelled", spaceId: existing.spaceId, entityId: existing.kernelEffectId, authorityEpoch: currentEpoch, payload: { released: cancelled.released, state: cancelled.state, reason: "HumanRejectedPayment" } });
    return { status: 200, body: { resolved: true, decision: "reject", request: marked.request, effectCancelled: cancelled } };
  }
  if (existing.authorityEpoch !== currentEpoch) {
    return { status: 409, body: { error: "StaleAuthorityEpoch", expectedEpoch: currentEpoch, proposalEpoch: existing.authorityEpoch } };
  }
  const claimed = payStore.claimForSettlement(existing.id, deps.nowMs());
  if (!claimed.ok) {
    if (claimed.code === "BudgetExhausted") {
      const effectCancelled = cancelUndispatchedKernelEffect(deps.kernel, existing.kernelEffectId);
      const failed = payStore.markFailedFromPrepared({
        id: existing.id,
        resolvedBy: actorId,
        resolutionNote: claimed.reason ?? "BudgetExhausted",
        nowMs: deps.nowMs(),
      });
      if (effectCancelled?.released) {
        deps.store.emitEvent({
          type: "effect.cancelled",
          spaceId: existing.spaceId,
          entityId: existing.kernelEffectId,
          authorityEpoch: currentEpoch,
          payload: { released: effectCancelled.released, state: effectCancelled.state, reason: "BudgetExhausted" },
        });
      }
      return {
        status: 402,
        body: {
          error: "BudgetExhausted",
          message: claimed.reason,
          budget: claimed.budget,
          request: failed ?? claimed.request,
          effectCancelled,
        },
      };
    }
    if (claimed.code === "NotFound") return { status: 404, body: { error: "PaymentRequestNotFound" } };
    return { status: 409, body: { error: claimed.code, request: claimed.request } };
  }

  const req = claimed.request;
  let receipt: PaymentExecutionReceipt = { ok: false, error: "GatewayNotInvoked" };
  try {
    deps.kernel.authorizeEffect(req.kernelEffectId, HUMAN_PORT_ID);
    const dispatchRes = await deps.kernel.dispatchExternalEffect(req.kernelEffectId, async (fencingToken) => {
      try {
        receipt = await payStore.getExecutor()({ request: req, fencingToken, approvedBy: actorId });
        return { ok: receipt.ok === true, witness: { txIdSha256: sha256Hex(receipt.txId ?? req.id), actionKind: req.actionKind } };
      } catch (err) {
        receipt = { ok: false, error: err instanceof Error ? err.message : "PaymentGatewayError" };
        return { ok: false };
      }
    });
    if (dispatchRes.state !== "Confirmed" || !receipt.ok) {
      const failed = payStore.finalizeFailed({ id: req.id, resolvedBy: actorId, resolutionNote: receipt.error ?? dispatchRes.outcomeDetail ?? "PaymentDispatchFailed", nowMs: deps.nowMs() });
      return { status: 502, body: { error: "PaymentGatewayFailed", ring0State: dispatchRes.state, request: failed } };
    }
    const txId = receipt.txId ?? `sim_tx_${crypto.randomUUID().slice(0, 12)}`;
    const settled = payStore.finalizeSettled({ id: req.id, resolvedBy: actorId, resolutionNote: input.note ?? null, settlementTxId: txId, nowMs: deps.nowMs() });
    deps.store.emitEvent({ type: "effect.dispatched", spaceId: req.spaceId, entityId: req.kernelEffectId, authorityEpoch: currentEpoch, payload: { portId: PAYMENT_APPROVAL_PORT_ID, sinkId: PAYMENT_APPROVAL_SINK_ID, state: dispatchRes.state } });
    return {
      status: 200,
      body: {
        resolved: true, decision: "approve", request: settled,
        settlement: { txId, settledAmountUsd: receipt.settledAmountUsd ?? req.amountUsd, ring0State: dispatchRes.state },
        budget: payStore.getBudgetSnapshot({ spaceId: req.spaceId, nowMs: deps.nowMs() }),
      },
    };
  } catch (err) {
    const effectCancelled = cancelUndispatchedKernelEffect(deps.kernel, req.kernelEffectId);
    if (effectCancelled?.released) {
      deps.store.emitEvent({
        type: "effect.cancelled",
        spaceId: req.spaceId,
        entityId: req.kernelEffectId,
        authorityEpoch: currentEpoch,
        payload: { released: effectCancelled.released, state: effectCancelled.state, reason: "PaymentExecutionException" },
      });
    }
    const failed = payStore.finalizeFailed({
      id: req.id,
      resolvedBy: actorId,
      resolutionNote: err instanceof Error ? err.message : "PaymentExecutionException",
      nowMs: deps.nowMs(),
    });
    return { status: 502, body: { error: "PaymentExecutionFailed", request: failed, effectCancelled } };
  }
}
