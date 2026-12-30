import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import {
  BackgroundCognitionBillingSourceSchema,
  BackgroundCognitionBudgetPolicySchema,
  BackgroundCognitionRouteModeSchema,
  BackgroundCognitionTaskKindSchema,
  type BackgroundCognitionBillingSource,
  type BackgroundCognitionBudgetPolicy,
  type BackgroundCognitionRouteMode,
  type BackgroundCognitionTaskKind,
} from "../../../../packages/contracts/src/index.ts";
import { toUtcDayKey } from "../../../../packages/memory/src/index.ts";

// ============================================================================
// BE-W2-B (D3③): Rank-8 User-Owned Background Cognition Budget Policy Store
// & Foreground-Active Immediate Abort Coordinator
// - Default fail-safe: enabled=false, promptState="awaiting_first_enable",
//   allowSilentOverThresholdSpend=false (0 silent spend!)
// - Subscription / local models exempt from static metered API ratio caps
// - Plaintext-free spend ledger (compartment shred never resets daily/monthly caps)
// ============================================================================

export const DEFAULT_BACKGROUND_COGNITION_BUDGET_POLICY: BackgroundCognitionBudgetPolicy =
  BackgroundCognitionBudgetPolicySchema.parse({});

export interface BackgroundCognitionSpendSnapshot {
  readonly dayKey: string;
  readonly monthKey: string;
  readonly dailySpentUsd: number;
  readonly monthlySpentUsd: number;
  readonly dailyMeteredSpentUsd: number;
  readonly monthlyMeteredSpentUsd: number;
}

export interface BackgroundCognitionBudgetGateDecision {
  readonly allowed: boolean;
  readonly status: "allowed" | "skipped_budget_inquiry" | "skipped_paused";
  readonly requiresInquiry: boolean;
  readonly inquiryKind?: "first_enable" | "threshold_reached";
  readonly exemptFromMeteredRatioCap: boolean;
  readonly reason: string;
  readonly policy: BackgroundCognitionBudgetPolicy;
  readonly spend: BackgroundCognitionSpendSnapshot;
}

export interface RecordBackgroundSpendInput {
  readonly taskKind: BackgroundCognitionTaskKind;
  readonly billingSource: BackgroundCognitionBillingSource;
  readonly costUsd: number;
  readonly requestId?: string;
  readonly spaceId?: string | null;
  readonly compartmentId?: string | null;
  readonly nowMs?: number;
}

export interface ConfirmEnableBudgetOptions {
  readonly runSchedule?: "idle_auto" | "on_demand_only";
  readonly routeMode?: BackgroundCognitionRouteMode;
  readonly billingSource?: BackgroundCognitionBillingSource;
  readonly dailyReminderLimitUsd?: number | null;
  readonly monthlyReminderLimitUsd?: number | null;
  readonly exemptMeteredRatioCapForSubscriptionOrLocal?: boolean;
}

export interface ThresholdDecisionOptions {
  readonly pause?: boolean;
  readonly dailyReminderLimitUsd?: number | null;
  readonly monthlyReminderLimitUsd?: number | null;
  readonly resumeActive?: boolean;
}

export interface ActiveBackgroundTaskLease {
  readonly taskId: string;
  readonly taskKind: BackgroundCognitionTaskKind;
  readonly signal: AbortSignal;
  readonly startedAtMs: number;
  finish(): void;
}

function toUtcMonthKey(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 7);
}

export function initBackgroundCognitionBudgetSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS background_cognition_budget_policy (
      policy_key TEXT PRIMARY KEY,
      policy_json TEXT NOT NULL,
      is_customized INTEGER NOT NULL DEFAULT 0 CHECK(is_customized IN (0, 1)),
      updated_at_ms INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS background_cognition_spend_ledger (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      day_key TEXT NOT NULL,
      month_key TEXT NOT NULL,
      task_kind TEXT NOT NULL,
      billing_source TEXT NOT NULL,
      cost_usd REAL NOT NULL CHECK(cost_usd >= 0),
      request_id TEXT,
      space_id TEXT,
      compartment_id TEXT,
      recorded_at_ms INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_bg_cog_spend_day ON background_cognition_spend_ledger(day_key);
    CREATE INDEX IF NOT EXISTS idx_bg_cog_spend_month ON background_cognition_spend_ledger(month_key);
  `);
  const cols = new Set(
    (db.prepare(`PRAGMA table_info(background_cognition_spend_ledger)`).all() as Array<{ name: string }>).map(
      (c) => c.name,
    ),
  );
  if (!cols.has("space_id")) db.exec(`ALTER TABLE background_cognition_spend_ledger ADD COLUMN space_id TEXT`);
  if (!cols.has("compartment_id")) {
    db.exec(`ALTER TABLE background_cognition_spend_ledger ADD COLUMN compartment_id TEXT`);
  }
  db.exec(`CREATE INDEX IF NOT EXISTS idx_bg_cog_spend_compartment ON background_cognition_spend_ledger(compartment_id)`);
}

export class BackgroundCognitionBudgetStore {
  private readonly db: DatabaseSync;
  private readonly ownsDb: boolean;
  private readonly nowMs: () => number;
  private readonly activeTasks = new Map<
    string,
    {
      taskKind: BackgroundCognitionTaskKind;
      controller: AbortController;
      startedAtMs: number;
      spaceId: string | null;
      compartmentId: string | null;
    }
  >();
  private closed = false;

  constructor(opts: { db?: DatabaseSync; dbPath?: string; nowMs?: () => number } = {}) {
    if (opts.db && opts.dbPath) {
      throw new Error("BackgroundCognitionBudgetStore: provide either 'db' or 'dbPath', not both");
    }
    this.ownsDb = !opts.db;
    this.db = opts.db ?? new DatabaseSync(opts.dbPath ?? ":memory:");
    this.nowMs = opts.nowMs ?? (() => Date.now());
    initBackgroundCognitionBudgetSchema(this.db);
  }

  getPolicy(): BackgroundCognitionBudgetPolicy {
    const row = this.db
      .prepare(`SELECT policy_json FROM background_cognition_budget_policy WHERE policy_key = 'default'`)
      .get() as { policy_json: string } | undefined;
    if (!row) return BackgroundCognitionBudgetPolicySchema.parse({});
    return BackgroundCognitionBudgetPolicySchema.parse(JSON.parse(row.policy_json));
  }

  hasCustomPolicy(): boolean {
    const row = this.db
      .prepare(`SELECT is_customized FROM background_cognition_budget_policy WHERE policy_key = 'default'`)
      .get() as { is_customized: number } | undefined;
    return row?.is_customized === 1;
  }

  private savePolicy(
    policy: BackgroundCognitionBudgetPolicy,
    nowMs: number,
    isCustomized = true,
  ): BackgroundCognitionBudgetPolicy {
    const validated = BackgroundCognitionBudgetPolicySchema.parse(policy);
    this.db
      .prepare(
        `INSERT INTO background_cognition_budget_policy(policy_key, policy_json, is_customized, updated_at_ms)
         VALUES ('default', ?, ?, ?)
         ON CONFLICT(policy_key) DO UPDATE SET
           policy_json = excluded.policy_json,
           is_customized = MAX(background_cognition_budget_policy.is_customized, excluded.is_customized),
           updated_at_ms = excluded.updated_at_ms`,
      )
      .run(JSON.stringify(validated), isCustomized ? 1 : 0, nowMs);
    return validated;
  }

  updatePolicy(
    patch: Partial<BackgroundCognitionBudgetPolicy>,
    nowMs = this.nowMs(),
  ): BackgroundCognitionBudgetPolicy {
    const current = this.getPolicy();
    const merged: Record<string, unknown> = { ...current, ...patch };
    if (merged.paused === true && merged.promptState === "confirmed_active") {
      merged.promptState = "paused_by_user";
    }
    return this.savePolicy(BackgroundCognitionBudgetPolicySchema.parse(merged), nowMs, true);
  }

  confirmEnable(
    opts: ConfirmEnableBudgetOptions = {},
    nowMs = this.nowMs(),
  ): BackgroundCognitionBudgetPolicy {
    const current = this.getPolicy();
    const billingSource = opts.billingSource
      ? BackgroundCognitionBillingSourceSchema.parse(opts.billingSource)
      : current.billingSource;
    const routeMode = opts.routeMode
      ? BackgroundCognitionRouteModeSchema.parse(opts.routeMode)
      : current.routeMode;
    return this.savePolicy(
      BackgroundCognitionBudgetPolicySchema.parse({
        ...current,
        enabled: true,
        paused: false,
        promptState: "confirmed_active",
        runSchedule: opts.runSchedule ?? current.runSchedule,
        routeMode,
        billingSource,
        dailyReminderLimitUsd:
          opts.dailyReminderLimitUsd !== undefined ? opts.dailyReminderLimitUsd : current.dailyReminderLimitUsd,
        monthlyReminderLimitUsd:
          opts.monthlyReminderLimitUsd !== undefined ? opts.monthlyReminderLimitUsd : current.monthlyReminderLimitUsd,
        exemptMeteredRatioCapForSubscriptionOrLocal:
          opts.exemptMeteredRatioCapForSubscriptionOrLocal ?? current.exemptMeteredRatioCapForSubscriptionOrLocal,
        allowSilentOverThresholdSpend: false,
      }),
      nowMs,
      true,
    );
  }

  pauseByUser(nowMs = this.nowMs()): BackgroundCognitionBudgetPolicy {
    this.abortAllForForegroundActivity("PausedByUser");
    const current = this.getPolicy();
    return this.savePolicy(
      BackgroundCognitionBudgetPolicySchema.parse({
        ...current,
        paused: true,
        promptState: "paused_by_user",
      }),
      nowMs,
      true,
    );
  }

  resumeByUser(nowMs = this.nowMs()): BackgroundCognitionBudgetPolicy {
    const current = this.getPolicy();
    return this.savePolicy(
      BackgroundCognitionBudgetPolicySchema.parse({
        ...current,
        enabled: true,
        paused: false,
        promptState: "confirmed_active",
      }),
      nowMs,
      true,
    );
  }

  acknowledgeThresholdDecision(
    opts: ThresholdDecisionOptions,
    nowMs = this.nowMs(),
  ): BackgroundCognitionBudgetPolicy {
    if (opts.pause) return this.pauseByUser(nowMs);
    const current = this.getPolicy();
    return this.savePolicy(
      BackgroundCognitionBudgetPolicySchema.parse({
        ...current,
        enabled: true,
        paused: false,
        dailyReminderLimitUsd:
          opts.dailyReminderLimitUsd !== undefined ? opts.dailyReminderLimitUsd : current.dailyReminderLimitUsd,
        monthlyReminderLimitUsd:
          opts.monthlyReminderLimitUsd !== undefined ? opts.monthlyReminderLimitUsd : current.monthlyReminderLimitUsd,
        promptState: opts.resumeActive === false ? current.promptState : "confirmed_active",
        lastThresholdInquiryAtMs: nowMs,
      }),
      nowMs,
      true,
    );
  }

  getSpendSnapshot(nowMs = this.nowMs()): BackgroundCognitionSpendSnapshot {
    const dayKey = toUtcDayKey(nowMs);
    const monthKey = toUtcMonthKey(nowMs);
    const dayRow = this.db
      .prepare(
        `SELECT COALESCE(SUM(cost_usd), 0) AS total,
                COALESCE(SUM(CASE WHEN billing_source = 'metered_api' THEN cost_usd ELSE 0 END), 0) AS metered
         FROM background_cognition_spend_ledger WHERE day_key = ?`,
      )
      .get(dayKey) as { total: number; metered: number } | undefined;
    const monthRow = this.db
      .prepare(
        `SELECT COALESCE(SUM(cost_usd), 0) AS total,
                COALESCE(SUM(CASE WHEN billing_source = 'metered_api' THEN cost_usd ELSE 0 END), 0) AS metered
         FROM background_cognition_spend_ledger WHERE month_key = ?`,
      )
      .get(monthKey) as { total: number; metered: number } | undefined;

    return {
      dayKey,
      monthKey,
      dailySpentUsd: Number(Number(dayRow?.total ?? 0).toFixed(6)),
      monthlySpentUsd: Number(Number(monthRow?.total ?? 0).toFixed(6)),
      dailyMeteredSpentUsd: Number(Number(dayRow?.metered ?? 0).toFixed(6)),
      monthlyMeteredSpentUsd: Number(Number(monthRow?.metered ?? 0).toFixed(6)),
    };
  }

  recordSpend(input: RecordBackgroundSpendInput): void {
    const taskKind = BackgroundCognitionTaskKindSchema.parse(input.taskKind);
    const billingSource = BackgroundCognitionBillingSourceSchema.parse(input.billingSource);
    const cost = Number.isFinite(input.costUsd) && input.costUsd >= 0 ? Number(input.costUsd.toFixed(6)) : 0;
    const now = input.nowMs ?? this.nowMs();
    this.db
      .prepare(
        `INSERT INTO background_cognition_spend_ledger(day_key, month_key, task_kind, billing_source, cost_usd, request_id, space_id, compartment_id, recorded_at_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        toUtcDayKey(now),
        toUtcMonthKey(now),
        taskKind,
        billingSource,
        cost,
        input.requestId ?? null,
        input.spaceId ?? null,
        input.compartmentId ?? null,
        now,
      );
  }

  /**
   * Evaluates user-sovereign budget policy BEFORE any background cognition task runs.
   * Never permits silent spend before first confirmation or beyond user reminder thresholds;
   * exempts subscription harness / local models from static metered API percentage caps.
   */
  evaluateBudgetGate(input: {
    readonly taskKind: BackgroundCognitionTaskKind;
    readonly estimatedCostUsd: number;
    readonly isManualOnDemand?: boolean;
    readonly nowMs?: number;
    readonly policyOverride?: BackgroundCognitionBudgetPolicy;
  }): BackgroundCognitionBudgetGateDecision {
    BackgroundCognitionTaskKindSchema.parse(input.taskKind);
    const now = input.nowMs ?? this.nowMs();
    const policy = input.policyOverride ?? this.getPolicy();
    const spend = this.getSpendSnapshot(now);
    const estCost = Math.max(0, Number.isFinite(input.estimatedCostUsd) ? input.estimatedCostUsd : 0);
    const exemptFromMeteredRatioCap =
      policy.exemptMeteredRatioCapForSubscriptionOrLocal === true &&
      (policy.billingSource === "subscription_harness" || policy.billingSource === "local_model");

    if (policy.paused || policy.promptState === "paused_by_user") {
      return {
        allowed: false,
        status: "skipped_paused",
        requiresInquiry: false,
        exemptFromMeteredRatioCap,
        reason: "后台认知整理已由用户暂停",
        policy,
        spend,
      };
    }

    if (
      !policy.enabled ||
      policy.promptState === "unprompted" ||
      policy.promptState === "awaiting_first_enable"
    ) {
      return {
        allowed: false,
        status: "skipped_budget_inquiry",
        requiresInquiry: true,
        inquiryKind: "first_enable",
        exemptFromMeteredRatioCap,
        reason: "后台整理尚未经用户确认启用，已暂停并等待轻量确认（0 静默扣费）",
        policy,
        spend,
      };
    }

    if (policy.promptState === "awaiting_threshold_decision") {
      return {
        allowed: false,
        status: "skipped_budget_inquiry",
        requiresInquiry: true,
        inquiryKind: "threshold_reached",
        exemptFromMeteredRatioCap,
        reason: "后台整理已触达用户预算提醒阈值，等待用户决定是否继续或调整上限（0 静默扣费）",
        policy,
        spend,
      };
    }

    if (policy.runSchedule === "on_demand_only" && input.isManualOnDemand !== true) {
      return {
        allowed: false,
        status: "skipped_paused",
        requiresInquiry: false,
        exemptFromMeteredRatioCap,
        reason: "当前策略为按需手动运行（on_demand_only），跳过自动空闲触发",
        policy,
        spend,
      };
    }

    // Metered reminder thresholds (subscription/local exempt from metered ratio caps; metered spend still respects user limits)
    const effectiveCostForLimit = exemptFromMeteredRatioCap ? 0 : estCost;
    const dailyBase = exemptFromMeteredRatioCap ? spend.dailyMeteredSpentUsd : spend.dailySpentUsd;
    const monthlyBase = exemptFromMeteredRatioCap ? spend.monthlyMeteredSpentUsd : spend.monthlySpentUsd;

    const hitsDailyLimit =
      !exemptFromMeteredRatioCap &&
      policy.dailyReminderLimitUsd !== null &&
      dailyBase + effectiveCostForLimit > policy.dailyReminderLimitUsd + 1e-12;
    const hitsMonthlyLimit =
      !exemptFromMeteredRatioCap &&
      policy.monthlyReminderLimitUsd !== null &&
      monthlyBase + effectiveCostForLimit > policy.monthlyReminderLimitUsd + 1e-12;

    if (hitsDailyLimit || hitsMonthlyLimit) {
      const updated = this.savePolicy(
        BackgroundCognitionBudgetPolicySchema.parse({
          ...policy,
          promptState: "awaiting_threshold_decision",
          lastThresholdInquiryAtMs: now,
        }),
        now,
        true,
      );
      return {
        allowed: false,
        status: "skipped_budget_inquiry",
        requiresInquiry: true,
        inquiryKind: "threshold_reached",
        exemptFromMeteredRatioCap,
        reason: hitsDailyLimit
          ? `已触达每日提醒上限 ($${policy.dailyReminderLimitUsd!.toFixed(4)})，已暂停等待用户确认（0 静默扣费）`
          : `已触达每月提醒上限 ($${policy.monthlyReminderLimitUsd!.toFixed(4)})，已暂停等待用户确认（0 静默扣费）`,
        policy: updated,
        spend,
      };
    }

    return {
      allowed: true,
      status: "allowed",
      requiresInquiry: false,
      exemptFromMeteredRatioCap,
      reason: exemptFromMeteredRatioCap
        ? `已放行（${policy.billingSource} 豁免按量 API 比例硬截断）`
        : "已放行（符合用户自定义预算策略）",
      policy,
      spend,
    };
  }

  /** Registers an active background cognition task so foreground user activity can immediately abort it. */
  beginBackgroundTask(
    taskKind: BackgroundCognitionTaskKind,
    taskId = `bg_${crypto.randomUUID().slice(0, 12)}`,
    scope?: { readonly spaceId?: string | null; readonly compartmentId?: string | null },
  ): ActiveBackgroundTaskLease {
    const controller = new AbortController();
    const startedAtMs = this.nowMs();
    this.activeTasks.set(taskId, {
      taskKind,
      controller,
      startedAtMs,
      spaceId: scope?.spaceId ?? null,
      compartmentId: scope?.compartmentId ?? null,
    });
    return {
      taskId,
      taskKind,
      signal: controller.signal,
      startedAtMs,
      finish: () => {
        this.activeTasks.delete(taskId);
      },
    };
  }

  /** Immediately aborts active background tasks bound to a compartment/space (or unscoped personal-wide tasks). */
  abortTasksForCompartment(
    compartmentId: string,
    spaceId?: string | null,
    reason = "CompartmentShredded",
  ): number {
    let aborted = 0;
    for (const [id, task] of [...this.activeTasks.entries()]) {
      const matches =
        task.compartmentId === compartmentId ||
        (spaceId != null && task.spaceId === spaceId) ||
        (task.compartmentId === null && task.spaceId === null);
      if (!matches) continue;
      if (!task.controller.signal.aborted) {
        task.controller.abort(new Error(`BackgroundYielded:${reason}`));
        aborted += 1;
      }
      this.activeTasks.delete(id);
    }
    return aborted;
  }

  /**
   * Aborts active tasks for `compartmentId` and strips all space/compartment/request identifiers
   * from `background_cognition_spend_ledger` (0-byte residue while preserving numeric spend totals).
   */
  purgeCompartment(
    compartmentId: string,
    opts?: { readonly spaceId?: string | null; readonly extraRequestIds?: Iterable<string> },
  ): { readonly abortedTasks: number; readonly scrubbedLedgerRows: number } {
    const abortedTasks = this.abortTasksForCompartment(compartmentId, opts?.spaceId ?? null, "CompartmentShredded");
    let scrubbedLedgerRows = 0;
    const extraIds = new Set<string>();
    if (opts?.extraRequestIds) {
      for (const id of opts.extraRequestIds) {
        if (id && id.trim()) extraIds.add(id.trim());
      }
    }
    this.db.exec("PRAGMA secure_delete = ON;");
    const res1 = opts?.spaceId
      ? this.db
          .prepare(
            `UPDATE background_cognition_spend_ledger
             SET compartment_id = NULL, space_id = NULL, request_id = NULL
             WHERE compartment_id = ? OR space_id = ?`,
          )
          .run(compartmentId, opts.spaceId)
      : this.db
          .prepare(
            `UPDATE background_cognition_spend_ledger
             SET compartment_id = NULL, space_id = NULL, request_id = NULL
             WHERE compartment_id = ?`,
          )
          .run(compartmentId);
    scrubbedLedgerRows += Number(res1.changes);

    const rows = this.db
      .prepare(`SELECT id, request_id FROM background_cognition_spend_ledger WHERE request_id IS NOT NULL`)
      .all() as Array<{ id: number; request_id: string }>;
    const scrubById = this.db.prepare(
      `UPDATE background_cognition_spend_ledger SET compartment_id = NULL, space_id = NULL, request_id = NULL WHERE id = ?`,
    );
    for (const r of rows) {
      const hit =
        r.request_id.includes(compartmentId) ||
        (opts?.spaceId ? r.request_id.includes(opts.spaceId) : false) ||
        extraIds.has(r.request_id);
      if (hit) {
        scrubbedLedgerRows += Number(scrubById.run(r.id).changes);
      }
    }
    return { abortedTasks, scrubbedLedgerRows };
  }

  /** Immediately yields all active background cognition tasks on foreground user activity via `AbortController`. */
  abortAllForForegroundActivity(reason = "ForegroundUserActivity"): number {
    let aborted = 0;
    for (const [id, task] of [...this.activeTasks.entries()]) {
      if (!task.controller.signal.aborted) {
        task.controller.abort(new Error(`BackgroundYielded:${reason}`));
        aborted += 1;
      }
      this.activeTasks.delete(id);
    }
    return aborted;
  }

  getActiveTaskCount(): number {
    return this.activeTasks.size;
  }

  close(): void {
    if (this.closed) return;
    this.abortAllForForegroundActivity("StoreClosed");
    if (this.ownsDb) this.db.close();
    this.closed = true;
  }
}

const fallbackBudgetStoreCache = new WeakMap<object, BackgroundCognitionBudgetStore>();

/**
 * Resolves the active `BackgroundCognitionBudgetStore` for route handlers without touching raw DB handles
 * inside `apps/daemon/src/routes/**` (`BOUNDARY-ROUTE-NO-SQL`).
 */
export function resolveBackgroundCognitionBudgetStore(deps: {
  backgroundCognitionBudgetStore?: BackgroundCognitionBudgetStore;
  memoryStore: object;
  nowMs?: () => number;
}): BackgroundCognitionBudgetStore {
  if (deps.backgroundCognitionBudgetStore) return deps.backgroundCognitionBudgetStore;
  let cached = fallbackBudgetStoreCache.get(deps.memoryStore);
  if (!cached) {
    const maybeDb = (deps.memoryStore as { getDatabase?: () => DatabaseSync }).getDatabase?.();
    cached = new BackgroundCognitionBudgetStore({
      ...(maybeDb ? { db: maybeDb } : {}),
      nowMs: deps.nowMs,
    });
    fallbackBudgetStoreCache.set(deps.memoryStore, cached);
  }
  return cached;
}
