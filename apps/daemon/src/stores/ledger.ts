import type { DatabaseSync } from "node:sqlite";
import type {
  DaemonEvent,
  DaemonEventType,
  SpendBudgetConfig,
  SpendBudgetConfigInput,
  SpendRecord,
  UsageOrigin,
} from "../../../../packages/contracts/src/index.ts";
import {
  DEFAULT_REFERENCE_DAILY_BUDGET_USD,
  IdSchema,
  SpaceIdSchema,
  SpendBudgetConfigSchema,
  SpendRecordSchema,
  UNBOUNDED_SPEND_BUDGET_USD,
} from "../../../../packages/contracts/src/index.ts";
import { isSpendRecordUnpriced, resolveModelProfile } from "../../../../packages/ports/src/model/index.ts";
import type { SpendRow } from "./mappers.ts";
import { ensureDetachedSpendSchema, ensureSpendRecordMetaSchema, mapSpendRow, toUtcDay } from "./mappers.ts";

export { ensureDetachedSpendSchema, ensureSpendRecordMetaSchema };

export interface DetachedSpendOptions {
  /** Gated A3-2a-1 detached spend flag; defaults to `false` (zero new-column SQL or schema changes). */
  enableDetachedRuns?: boolean;
  /** Optional record-time pricing resolver used ONLY when caller omitted `rec.pricingStatus`. */
  resolvePricingStatus?: (provider: string, modelId: string) => "known" | "unknown";
}

export interface RunSpendSummary {
  readonly spaceId: string | null;
  readonly runId: string;
  readonly knownCostUsd: number;
  readonly usageOrigin: UsageOrigin | null;
  readonly recordCount: number;
  readonly reportedCount: number;
  readonly estimatedCount: number;
  readonly unavailableCount: number;
  readonly hasUnavailableOrigin: boolean;
  readonly hasEstimatedOrigin: boolean;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
}

export interface LedgerHelpers {
  db: DatabaseSync;
  nowMs: () => number;
  runInTx: <T>(fn: () => { result: T; events: DaemonEvent[] }) => T;
  insertEventInTx: (params: {
    type: DaemonEventType;
    spaceId?: string | null;
    entityId?: string;
    authorityEpoch: number;
    payload?: Record<string, unknown>;
    timestampMs?: number;
  }) => DaemonEvent;
}

export function readSpendBudget(db: DatabaseSync): SpendBudgetConfig {
  const rows = db
    .prepare(
      `SELECT key, value FROM daemon_meta
        WHERE key IN ('spend_budget_enabled', 'daily_limit_usd', 'per_task_limit_usd', 'daily_cap_usd', 'per_task_cap_usd', 'allow_unpriced_usage')`,
    )
    .all() as Array<{ key: string; value: string }>;
  const meta = new Map(rows.map((r) => [r.key, r.value]));
  const enabledRaw = meta.get("spend_budget_enabled");
  const enabled = enabledRaw === undefined ? true : enabledRaw === "true";
  const dailyRaw = Number(meta.get("daily_limit_usd"));
  const dailyLimitUsd = Number.isFinite(dailyRaw) && dailyRaw > 0 ? dailyRaw : DEFAULT_REFERENCE_DAILY_BUDGET_USD;
  const perTaskRaw = Number(meta.get("per_task_limit_usd"));
  const perTaskLimitUsd = Number.isFinite(perTaskRaw) && perTaskRaw >= 0 ? perTaskRaw : 0;
  const dailyCapRaw = meta.get("daily_cap_usd");
  const dailyCapUsd = !enabled
    ? null
    : dailyCapRaw === undefined
      ? (dailyLimitUsd > 0 ? dailyLimitUsd : null)
      : dailyCapRaw === "null"
        ? null
        : Number(dailyCapRaw);
  const perTaskCapRaw = meta.get("per_task_cap_usd");
  const perTaskCapUsd = !enabled
    ? null
    : perTaskCapRaw === undefined
      ? (perTaskLimitUsd > 0 ? perTaskLimitUsd : null)
      : perTaskCapRaw === "null"
        ? null
        : Number(perTaskCapRaw);
  const allowUnpricedUsage = meta.get("allow_unpriced_usage") === "true";
  return {
    enabled,
    dailyLimitUsd,
    perTaskLimitUsd,
    allowUnpricedUsage,
    dailyCapUsd: dailyCapUsd !== null && Number.isFinite(dailyCapUsd) && dailyCapUsd > 0 ? dailyCapUsd : null,
    perTaskCapUsd: perTaskCapUsd !== null && Number.isFinite(perTaskCapUsd) && perTaskCapUsd > 0 ? perTaskCapUsd : null,
  };
}

export function writeSpendBudget(db: DatabaseSync, raw: SpendBudgetConfigInput): SpendBudgetConfig {
  const parsed = SpendBudgetConfigSchema.parse(raw);
  const upsert = db.prepare(`INSERT OR REPLACE INTO daemon_meta(key, value) VALUES (?, ?)`);
  upsert.run("spend_budget_enabled", parsed.enabled ? "true" : "false");
  upsert.run("daily_limit_usd", String(parsed.dailyLimitUsd));
  upsert.run("per_task_limit_usd", String(parsed.perTaskLimitUsd));
  upsert.run("daily_cap_usd", parsed.dailyCapUsd === null ? "null" : String(parsed.dailyCapUsd));
  upsert.run("per_task_cap_usd", parsed.perTaskCapUsd === null ? "null" : String(parsed.perTaskCapUsd));
  upsert.run("allow_unpriced_usage", parsed.allowUnpricedUsage ? "true" : "false");
  return parsed;
}

export function insertSpendRecord(
  helpers: LedgerHelpers,
  raw: SpendRecord,
  authorityEpoch: number,
  opts?: {
    enforceBudget?: boolean;
    suppressEvent?: boolean;
    idempotent?: boolean;
    enableDetachedRuns?: boolean;
    resolvePricingStatus?: (provider: string, modelId: string) => "known" | "unknown";
  },
  options?: DetachedSpendOptions,
): SpendRecord {
  const parsed = SpendRecordSchema.parse(raw);
  const pricingResolver = options?.resolvePricingStatus ?? opts?.resolvePricingStatus;
  const recordTimePricingStatus: SpendRecord["pricingStatus"] =
    parsed.pricingStatus !== undefined
      ? parsed.pricingStatus
      : parsed.usageOrigin === "unavailable"
        ? undefined
        : parsed.costUsd > 0
          ? "known"
          : pricingResolver
            ? pricingResolver(parsed.provider, parsed.model)
            : resolveModelProfile({ provider: parsed.provider, modelId: parsed.model }).pricing.status;
  const rec: SpendRecord =
    recordTimePricingStatus !== undefined && parsed.pricingStatus === undefined
      ? { ...parsed, pricingStatus: recordTimePricingStatus }
      : parsed;
  const utcDay = toUtcDay(rec.recordedAtMs);
  const enableDetachedRuns = (options?.enableDetachedRuns ?? opts?.enableDetachedRuns) === true;
  ensureSpendRecordMetaSchema(helpers.db);

  return helpers.runInTx(() => {
    if (opts?.enforceBudget !== false) {
      const budget = readSpendBudget(helpers.db);
      const enabled = budget.enabled !== false;
      const activeDailyCap = enabled
        ? (budget.dailyCapUsd !== undefined ? budget.dailyCapUsd : budget.dailyLimitUsd)
        : null;
      const activeTaskCap = enabled
        ? (budget.perTaskCapUsd !== undefined
            ? budget.perTaskCapUsd
            : (budget.perTaskLimitUsd > 0 ? budget.perTaskLimitUsd : null))
        : null;
      if (activeDailyCap !== null) {
        const dailyRow = helpers.db
          .prepare(`SELECT COALESCE(SUM(cost_usd), 0) AS s FROM spend_records WHERE utc_day = ?`)
          .get(utcDay) as { s: number };
        if (dailyRow.s + rec.costUsd > activeDailyCap) {
          throw new Error(
            `DailySpendCapExceeded: spent=${dailyRow.s.toFixed(6)} add=${rec.costUsd.toFixed(6)} limit=${activeDailyCap.toFixed(6)}`,
          );
        }
      }
      if (rec.taskId && activeTaskCap !== null) {
        const taskRow = helpers.db
          .prepare(`SELECT COALESCE(SUM(cost_usd), 0) AS s FROM spend_records WHERE task_id = ?`)
          .get(rec.taskId) as { s: number };
        if (taskRow.s + rec.costUsd > activeTaskCap) {
          throw new Error(
            `TaskSpendCapExceeded: spent=${taskRow.s.toFixed(6)} add=${rec.costUsd.toFixed(6)} limit=${activeTaskCap.toFixed(6)}`,
          );
        }
      }
    }

    const runRes = enableDetachedRuns
      ? helpers.db
          .prepare(
            opts?.idempotent
              ? `INSERT OR IGNORE INTO spend_records(
                   id, space_id, task_id, run_id, turn_id, usage_origin, provider, model, input_tokens, output_tokens,
                   cache_read_tokens, cache_write_tokens, cost_usd, cached_ratio, turn_weight, utc_day, recorded_at_ms
                 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
              : `INSERT INTO spend_records(
                   id, space_id, task_id, run_id, turn_id, usage_origin, provider, model, input_tokens, output_tokens,
                   cache_read_tokens, cache_write_tokens, cost_usd, cached_ratio, turn_weight, utc_day, recorded_at_ms
                 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            rec.id,
            rec.spaceId,
            rec.taskId ?? null,
            rec.runId ?? null,
            rec.turnId ?? null,
            rec.usageOrigin ?? null,
            rec.provider,
            rec.model,
            rec.inputTokens,
            rec.outputTokens,
            rec.cacheReadTokens,
            rec.cacheWriteTokens,
            rec.costUsd,
            rec.cachedRatio,
            rec.turnWeight,
            utcDay,
            rec.recordedAtMs,
          )
      : helpers.db
          .prepare(
            opts?.idempotent
              ? `INSERT OR IGNORE INTO spend_records(
                   id, space_id, task_id, provider, model, input_tokens, output_tokens,
                   cache_read_tokens, cache_write_tokens, cost_usd, cached_ratio, turn_weight, utc_day, recorded_at_ms
                 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
              : `INSERT INTO spend_records(
                   id, space_id, task_id, provider, model, input_tokens, output_tokens,
                   cache_read_tokens, cache_write_tokens, cost_usd, cached_ratio, turn_weight, utc_day, recorded_at_ms
                 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            rec.id,
            rec.spaceId,
            rec.taskId ?? null,
            rec.provider,
            rec.model,
            rec.inputTokens,
            rec.outputTokens,
            rec.cacheReadTokens,
            rec.cacheWriteTokens,
            rec.costUsd,
            rec.cachedRatio,
            rec.turnWeight,
            utcDay,
            rec.recordedAtMs,
          );
    const ignoredDuplicate = Boolean(opts?.idempotent && Number(runRes.changes) === 0);
    if (!ignoredDuplicate && (rec.usageOrigin !== undefined || rec.pricingStatus !== undefined)) {
      helpers.db
        .prepare(
          opts?.idempotent
            ? `INSERT OR IGNORE INTO spend_record_meta(spend_id, usage_origin, pricing_status) VALUES (?, ?, ?)`
            : `INSERT OR REPLACE INTO spend_record_meta(spend_id, usage_origin, pricing_status) VALUES (?, ?, ?)`,
        )
        .run(rec.id, rec.usageOrigin ?? null, rec.pricingStatus ?? null);
    }
    if (opts?.suppressEvent || ignoredDuplicate) {
      return { result: rec, events: [] };
    }
    const ev = helpers.insertEventInTx({
      type: "spend.recorded",
      spaceId: rec.spaceId,
      entityId: rec.id,
      authorityEpoch,
      payload: {
        provider: rec.provider,
        model: rec.model,
        costUsd: rec.costUsd,
        cachedRatio: rec.cachedRatio,
        ...(enableDetachedRuns && rec.usageOrigin ? { usageOrigin: rec.usageOrigin } : {}),
        ...(rec.pricingStatus ? { pricingStatus: rec.pricingStatus } : {}),
      },
    });
    return { result: rec, events: [ev] };
  });
}

export function queryDailySpendUsd(
  db: DatabaseSync,
  utcDay: string,
  opts?: { spaceId?: string | null; excludeIsolatedRuns?: boolean },
): number {
  const isoClause = opts?.excludeIsolatedRuns ? ` AND (task_id IS NULL OR task_id NOT LIKE 'isolated_run:%')` : "";
  let row: { s: number };
  if (opts?.spaceId === undefined) {
    row = db
      .prepare(`SELECT COALESCE(SUM(cost_usd), 0) AS s FROM spend_records WHERE utc_day = ?${isoClause}`)
      .get(utcDay) as { s: number };
  } else if (opts.spaceId === null) {
    row = db
      .prepare(`SELECT COALESCE(SUM(cost_usd), 0) AS s FROM spend_records WHERE utc_day = ? AND space_id IS NULL${isoClause}`)
      .get(utcDay) as { s: number };
  } else {
    row = db
      .prepare(`SELECT COALESCE(SUM(cost_usd), 0) AS s FROM spend_records WHERE utc_day = ? AND space_id = ?${isoClause}`)
      .get(utcDay, opts.spaceId) as { s: number };
  }
  return row.s;
}

export function queryTaskSpendUsd(db: DatabaseSync, taskId: string): number {
  const row = db
    .prepare(`SELECT COALESCE(SUM(cost_usd), 0) AS s FROM spend_records WHERE task_id = ?`)
    .get(taskId) as { s: number };
  return row.s;
}

/**
 * Returns verifiable known spend total and aggregated `usageOrigin` scoped strictly to `(spaceId, runId)`
 * (and optional `turnId`). Fail-closed when `options?.enableDetachedRuns !== true` (zero detached-column SQL).
 * Any row with `usage_origin = 'unavailable'` or `NULL` forces aggregated `usageOrigin = "unavailable"` and is
 * excluded from verifiable totals so unknown spend is never misreported as verified `$0`.
 */
export function queryRunSpendSummary(
  db: DatabaseSync,
  spaceId: string | null,
  runId: string,
  options?: DetachedSpendOptions & { turnId?: string | null },
): RunSpendSummary {
  if (options?.enableDetachedRuns !== true) {
    throw new Error("DetachedExecutionDisabled: enableDetachedRuns must be true to query run spend summary");
  }
  const cleanSpaceId = spaceId !== null ? SpaceIdSchema.parse(spaceId) : null;
  const cleanRunId = IdSchema.parse(runId);
  const cleanTurnId =
    options.turnId !== undefined && options.turnId !== null ? IdSchema.parse(options.turnId) : null;

  ensureSpendRecordMetaSchema(db);
  type RunSpendRow = {
    cost_usd: number;
    usage_origin: string | null;
    pricing_status: string | null;
    input_tokens: number;
    output_tokens: number;
    cache_read_tokens: number;
    cache_write_tokens: number;
  };

  let rows: RunSpendRow[];
  if (cleanSpaceId === null) {
    rows = (
      cleanTurnId !== null
        ? db
            .prepare(
              `SELECT sr.cost_usd, COALESCE(sr.usage_origin, m.usage_origin) AS usage_origin, m.pricing_status AS pricing_status,
                      sr.input_tokens, sr.output_tokens, sr.cache_read_tokens, sr.cache_write_tokens
                 FROM spend_records sr
                 LEFT JOIN spend_record_meta m ON m.spend_id = sr.id
                WHERE sr.space_id IS NULL AND (sr.run_id = ? OR sr.turn_id = ?)`,
            )
            .all(cleanRunId, cleanTurnId)
        : db
            .prepare(
              `SELECT sr.cost_usd, COALESCE(sr.usage_origin, m.usage_origin) AS usage_origin, m.pricing_status AS pricing_status,
                      sr.input_tokens, sr.output_tokens, sr.cache_read_tokens, sr.cache_write_tokens
                 FROM spend_records sr
                 LEFT JOIN spend_record_meta m ON m.spend_id = sr.id
                WHERE sr.space_id IS NULL AND sr.run_id = ?`,
            )
            .all(cleanRunId)
    ) as unknown as RunSpendRow[];
  } else {
    rows = (
      cleanTurnId !== null
        ? db
            .prepare(
              `SELECT sr.cost_usd, COALESCE(sr.usage_origin, m.usage_origin) AS usage_origin, m.pricing_status AS pricing_status,
                      sr.input_tokens, sr.output_tokens, sr.cache_read_tokens, sr.cache_write_tokens
                 FROM spend_records sr
                 LEFT JOIN spend_record_meta m ON m.spend_id = sr.id
                WHERE sr.space_id = ? AND (sr.run_id = ? OR sr.turn_id = ?)`,
            )
            .all(cleanSpaceId, cleanRunId, cleanTurnId)
        : db
            .prepare(
              `SELECT sr.cost_usd, COALESCE(sr.usage_origin, m.usage_origin) AS usage_origin, m.pricing_status AS pricing_status,
                      sr.input_tokens, sr.output_tokens, sr.cache_read_tokens, sr.cache_write_tokens
                 FROM spend_records sr
                 LEFT JOIN spend_record_meta m ON m.spend_id = sr.id
                WHERE sr.space_id = ? AND sr.run_id = ?`,
            )
            .all(cleanSpaceId, cleanRunId)
    ) as unknown as RunSpendRow[];
  }

  let knownCostUsd = 0;
  let reportedCount = 0;
  let estimatedCount = 0;
  let unavailableCount = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;

  for (const row of rows) {
    if (row.usage_origin === "reported" || row.usage_origin === "estimated") {
      if (row.usage_origin === "reported") reportedCount += 1;
      else estimatedCount += 1;
      knownCostUsd += Number(row.cost_usd || 0);
      inputTokens += Number(row.input_tokens || 0);
      outputTokens += Number(row.output_tokens || 0);
      cacheReadTokens += Number(row.cache_read_tokens || 0);
      cacheWriteTokens += Number(row.cache_write_tokens || 0);
    } else {
      unavailableCount += 1;
    }
  }

  const recordCount = rows.length;
  const usageOrigin: UsageOrigin | null =
    recordCount === 0
      ? null
      : unavailableCount > 0
        ? "unavailable"
        : estimatedCount > 0
          ? "estimated"
          : "reported";

  return {
    spaceId: cleanSpaceId,
    runId: cleanRunId,
    knownCostUsd: Number(knownCostUsd.toFixed(8)),
    usageOrigin,
    recordCount,
    reportedCount,
    estimatedCount,
    unavailableCount,
    hasUnavailableOrigin: unavailableCount > 0,
    hasEstimatedOrigin: estimatedCount > 0,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
  };
}

export function querySpendSummary(
  db: DatabaseSync,
  nowMs: () => number,
  opts?: {
    spaceId?: string | null;
    utcDay?: string;
    scopedDaily?: boolean;
    excludeIsolatedRuns?: boolean;
    resolvePricingStatus?: (provider: string, modelId: string) => "known" | "unknown";
  },
): {
  utcDay: string;
  budget: SpendBudgetConfig;
  dailySpentUsd: number;
  remainingDailyUsd: number;
  totalSpentUsd: number;
  unpricedRecordCount: number;
  hasUnpricedUsage: boolean;
  costKnown: boolean;
  records: SpendRecord[];
} {
  ensureSpendRecordMetaSchema(db);
  const utcDay = opts?.utcDay ?? toUtcDay(nowMs());
  const budget = readSpendBudget(db);
  const excludeIsolatedRuns = opts?.excludeIsolatedRuns === true;
  const isoClause = excludeIsolatedRuns ? ` AND (sr.task_id IS NULL OR sr.task_id NOT LIKE 'isolated_run:%')` : "";
  const dailySpentUsd = opts?.scopedDaily
    ? queryDailySpendUsd(db, utcDay, { spaceId: opts.spaceId, excludeIsolatedRuns })
    : queryDailySpendUsd(db, utcDay, { excludeIsolatedRuns });

  let totalRow: { s: number };
  let rows: SpendRow[];
  const baseSelect = `SELECT sr.*, m.usage_origin AS meta_usage_origin, m.pricing_status AS meta_pricing_status
                        FROM spend_records sr
                        LEFT JOIN spend_record_meta m ON m.spend_id = sr.id`;
  if (opts?.spaceId === undefined) {
    const where = excludeIsolatedRuns ? `WHERE (sr.task_id IS NULL OR sr.task_id NOT LIKE 'isolated_run:%')` : "";
    totalRow = db.prepare(`SELECT COALESCE(SUM(sr.cost_usd), 0) AS s FROM spend_records sr ${where}`).get() as { s: number };
    rows = db.prepare(`${baseSelect} ${where} ORDER BY sr.recorded_at_ms ASC`).all() as unknown as SpendRow[];
  } else if (opts.spaceId === null) {
    totalRow = db
      .prepare(`SELECT COALESCE(SUM(sr.cost_usd), 0) AS s FROM spend_records sr WHERE sr.space_id IS NULL${isoClause}`)
      .get() as { s: number };
    rows = db
      .prepare(`${baseSelect} WHERE sr.space_id IS NULL${isoClause} ORDER BY sr.recorded_at_ms ASC`)
      .all() as unknown as SpendRow[];
  } else {
    totalRow = db
      .prepare(`SELECT COALESCE(SUM(sr.cost_usd), 0) AS s FROM spend_records sr WHERE sr.space_id = ?${isoClause}`)
      .get(opts.spaceId) as { s: number };
    rows = db
      .prepare(`${baseSelect} WHERE sr.space_id = ?${isoClause} ORDER BY sr.recorded_at_ms ASC`)
      .all(opts.spaceId) as unknown as SpendRow[];
  }

  const activeDailyCap =
    budget.enabled !== false
      ? (budget.dailyCapUsd !== undefined ? budget.dailyCapUsd : budget.dailyLimitUsd)
      : null;
  const remainingDailyUsd =
    activeDailyCap !== null ? Math.max(0, activeDailyCap - dailySpentUsd) : UNBOUNDED_SPEND_BUDGET_USD;
  const records = rows.map(mapSpendRow);
  const pricingResolver =
    opts?.resolvePricingStatus ??
    ((provider: string, modelId: string) => resolveModelProfile({ provider, modelId }).pricing.status);
  let unpricedRecordCount = 0;
  for (const rec of records) {
    if (isSpendRecordUnpriced(rec, pricingResolver)) {
      unpricedRecordCount += 1;
    }
  }
  const hasUnpricedUsage = unpricedRecordCount > 0;

  return {
    utcDay,
    budget,
    dailySpentUsd,
    remainingDailyUsd,
    totalSpentUsd: totalRow.s,
    unpricedRecordCount,
    hasUnpricedUsage,
    costKnown: !hasUnpricedUsage,
    records,
  };
}
