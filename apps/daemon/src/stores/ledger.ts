import type { DatabaseSync } from "node:sqlite";
import type {
  DaemonEvent,
  DaemonEventType,
  SpendBudgetConfig,
  SpendRecord,
  UsageOrigin,
} from "../../../../packages/contracts/src/index.ts";
import { IdSchema, SpaceIdSchema, SpendBudgetConfigSchema, SpendRecordSchema } from "../../../../packages/contracts/src/index.ts";
import type { SpendRow } from "./mappers.ts";
import { ensureDetachedSpendSchema, mapSpendRow, toUtcDay } from "./mappers.ts";

export { ensureDetachedSpendSchema };

export interface DetachedSpendOptions {
  /** Gated A3-2a-1 detached spend flag; defaults to `false` (zero new-column SQL or schema changes). */
  enableDetachedRuns?: boolean;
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
  const daily = Number(
    (db.prepare(`SELECT value FROM daemon_meta WHERE key = 'daily_limit_usd'`).get() as { value: string }).value,
  );
  const perTask = Number(
    (db.prepare(`SELECT value FROM daemon_meta WHERE key = 'per_task_limit_usd'`).get() as { value: string }).value,
  );
  return { dailyLimitUsd: daily, perTaskLimitUsd: perTask };
}

export function writeSpendBudget(db: DatabaseSync, raw: SpendBudgetConfig): SpendBudgetConfig {
  const parsed = SpendBudgetConfigSchema.parse(raw);
  db.prepare(`INSERT OR REPLACE INTO daemon_meta(key, value) VALUES ('daily_limit_usd', ?)`).run(
    String(parsed.dailyLimitUsd),
  );
  db.prepare(`INSERT OR REPLACE INTO daemon_meta(key, value) VALUES ('per_task_limit_usd', ?)`).run(
    String(parsed.perTaskLimitUsd),
  );
  return parsed;
}

export function insertSpendRecord(
  helpers: LedgerHelpers,
  raw: SpendRecord,
  authorityEpoch: number,
  opts?: { enforceBudget?: boolean; suppressEvent?: boolean; idempotent?: boolean; enableDetachedRuns?: boolean },
  options?: DetachedSpendOptions,
): SpendRecord {
  const rec = SpendRecordSchema.parse(raw);
  const utcDay = toUtcDay(rec.recordedAtMs);
  const enableDetachedRuns = (options?.enableDetachedRuns ?? opts?.enableDetachedRuns) === true;

  return helpers.runInTx(() => {
    if (opts?.enforceBudget !== false) {
      const budget = readSpendBudget(helpers.db);
      const dailyRow = helpers.db
        .prepare(`SELECT COALESCE(SUM(cost_usd), 0) AS s FROM spend_records WHERE utc_day = ?`)
        .get(utcDay) as { s: number };
      if (dailyRow.s + rec.costUsd > budget.dailyLimitUsd) {
        throw new Error(
          `DailySpendCapExceeded: spent=${dailyRow.s.toFixed(6)} add=${rec.costUsd.toFixed(6)} limit=${budget.dailyLimitUsd.toFixed(6)}`,
        );
      }
      if (rec.taskId) {
        const taskRow = helpers.db
          .prepare(`SELECT COALESCE(SUM(cost_usd), 0) AS s FROM spend_records WHERE task_id = ?`)
          .get(rec.taskId) as { s: number };
        if (taskRow.s + rec.costUsd > budget.perTaskLimitUsd) {
          throw new Error(
            `TaskSpendCapExceeded: spent=${taskRow.s.toFixed(6)} add=${rec.costUsd.toFixed(6)} limit=${budget.perTaskLimitUsd.toFixed(6)}`,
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
    if (opts?.suppressEvent || (opts?.idempotent && Number(runRes.changes) === 0)) {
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

  type RunSpendRow = {
    cost_usd: number;
    usage_origin: string | null;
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
              `SELECT cost_usd, usage_origin, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens
                 FROM spend_records
                WHERE space_id IS NULL AND (run_id = ? OR turn_id = ?)`,
            )
            .all(cleanRunId, cleanTurnId)
        : db
            .prepare(
              `SELECT cost_usd, usage_origin, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens
                 FROM spend_records
                WHERE space_id IS NULL AND run_id = ?`,
            )
            .all(cleanRunId)
    ) as unknown as RunSpendRow[];
  } else {
    rows = (
      cleanTurnId !== null
        ? db
            .prepare(
              `SELECT cost_usd, usage_origin, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens
                 FROM spend_records
                WHERE space_id = ? AND (run_id = ? OR turn_id = ?)`,
            )
            .all(cleanSpaceId, cleanRunId, cleanTurnId)
        : db
            .prepare(
              `SELECT cost_usd, usage_origin, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens
                 FROM spend_records
                WHERE space_id = ? AND run_id = ?`,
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
  opts?: { spaceId?: string | null; utcDay?: string; scopedDaily?: boolean; excludeIsolatedRuns?: boolean },
): {
  utcDay: string;
  budget: SpendBudgetConfig;
  dailySpentUsd: number;
  remainingDailyUsd: number;
  totalSpentUsd: number;
  records: SpendRecord[];
} {
  const utcDay = opts?.utcDay ?? toUtcDay(nowMs());
  const budget = readSpendBudget(db);
  const excludeIsolatedRuns = opts?.excludeIsolatedRuns === true;
  const isoClause = excludeIsolatedRuns ? ` AND (task_id IS NULL OR task_id NOT LIKE 'isolated_run:%')` : "";
  const dailySpentUsd = opts?.scopedDaily
    ? queryDailySpendUsd(db, utcDay, { spaceId: opts.spaceId, excludeIsolatedRuns })
    : queryDailySpendUsd(db, utcDay, { excludeIsolatedRuns });

  let totalRow: { s: number };
  let rows: SpendRow[];
  if (opts?.spaceId === undefined) {
    const where = excludeIsolatedRuns ? `WHERE (task_id IS NULL OR task_id NOT LIKE 'isolated_run:%')` : "";
    totalRow = db.prepare(`SELECT COALESCE(SUM(cost_usd), 0) AS s FROM spend_records ${where}`).get() as { s: number };
    rows = db.prepare(`SELECT * FROM spend_records ${where} ORDER BY recorded_at_ms ASC`).all() as unknown as SpendRow[];
  } else if (opts.spaceId === null) {
    totalRow = db
      .prepare(`SELECT COALESCE(SUM(cost_usd), 0) AS s FROM spend_records WHERE space_id IS NULL${isoClause}`)
      .get() as { s: number };
    rows = db
      .prepare(`SELECT * FROM spend_records WHERE space_id IS NULL${isoClause} ORDER BY recorded_at_ms ASC`)
      .all() as unknown as SpendRow[];
  } else {
    totalRow = db
      .prepare(`SELECT COALESCE(SUM(cost_usd), 0) AS s FROM spend_records WHERE space_id = ?${isoClause}`)
      .get(opts.spaceId) as { s: number };
    rows = db
      .prepare(`SELECT * FROM spend_records WHERE space_id = ?${isoClause} ORDER BY recorded_at_ms ASC`)
      .all(opts.spaceId) as unknown as SpendRow[];
  }

  return {
    utcDay,
    budget,
    dailySpentUsd,
    remainingDailyUsd: Math.max(0, budget.dailyLimitUsd - dailySpentUsd),
    totalSpentUsd: totalRow.s,
    records: rows.map(mapSpendRow),
  };
}
