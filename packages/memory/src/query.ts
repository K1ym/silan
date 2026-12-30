import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { buildBitemporalWhereClauses } from "./bitemporal.ts";
import { formatL0EntryBlock, formatL1SingleLine } from "./budget.ts";
import { buildDisclosureSqlClauses, normalizeDisclosureAccess } from "./disclosure.ts";
import type { NormalizedDisclosureAccess } from "./disclosure.ts";
import { escapeSqlLike, parseSearchQuery } from "./fts.ts";
import { mapAccessLogRow, mapMemoryEntryRow, mapSuppressionRow } from "./schema.ts";
import type { AccessLogRow, MemoryEntryRow, SuppressionRow } from "./schema.ts";
import {
  buildTargetRefVisibilitySql,
  extractMemoryTargetRefKeys,
  normalizeMemoryTargetRef,
  normalizeMemoryTargetRefKey,
} from "./target-ref.ts";
import { MemoryValidationError } from "./types.ts";
import type {
  MemoryAccessContext,
  MemoryAccessLogEntry,
  MemoryAccessOperation,
  MemoryLayer,
  MemorySuppression,
  ProjectedMemoryEntry,
} from "./types.ts";

export { escapeSqlLike };

export interface NormalizedAccessContext {
  actorId: string;
  spaceId: string | null;
  conversationId: string | null;
  botId: string | null;
  allowCrossSpace: boolean;
  targetSpaceIds: string[] | null;
  strictCompartmentId: string | null;
  validAtMs: number | null;
  asOfRecordedMs: number | null;
  targetRef: string | null;
  targetRefKey: string | null;
  disclosure: NormalizedDisclosureAccess;
}

export interface CompiledSuppression {
  suppression: MemorySuppression;
  normalizedPattern: string;
}

export interface SuppressionCandidate {
  compartmentId?: string | null;
  scope: ProjectedMemoryEntry["scope"];
  spaceId?: string | null;
  conversationId?: string | null;
  botId?: string | null;
  provenance: ProjectedMemoryEntry["provenance"];
  title: string;
  content: string;
  evidenceQuote: string;
  tags: readonly string[];
}

const ZERO_WIDTH_AND_FORMAT_RX =
  /[\u00AD\u034F\u061C\u115F\u1160\u180B-\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFE00-\uFE0F\uFEFF\uFFA0\u{E0000}-\u{E007F}]/gu;

export function normalizeForMatch(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/\p{Mn}/gu, "")
    .normalize("NFKC")
    .replace(ZERO_WIDTH_AND_FORMAT_RX, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

export function extractQueryTokens(rawQuery: string): string[] {
  return parseSearchQuery(rawQuery).allTokens;
}

export function assertValidContext(ctx: MemoryAccessContext): NormalizedAccessContext {
  const actorId = ctx.actorId?.trim();
  if (!actorId) {
    throw new MemoryValidationError("actorId is required for real-name memory access auditing");
  }
  const spaceId = ctx.spaceId ?? null;
  const conversationId = ctx.conversationId ?? null;
  const strictCompartmentId = ctx.strictCompartmentId?.trim() || null;
  const botId = strictCompartmentId ? null : (ctx.botId ?? null);
  const allowCrossSpace = strictCompartmentId ? false : ctx.allowCrossSpace === true;
  const targetSpaceIds =
    !strictCompartmentId && ctx.targetSpaceIds && ctx.targetSpaceIds.length > 0
      ? [...new Set(ctx.targetSpaceIds.map((s) => s.trim()).filter(Boolean))]
      : null;
  const disclosure = strictCompartmentId
    ? normalizeDisclosureAccess({
        includeArchived: ctx.includeArchived,
        includeAllBots: false,
        excludedCompartmentIds: ctx.excludedCompartmentIds,
        excludedBotIds: ctx.excludedBotIds,
      })
    : normalizeDisclosureAccess(ctx);
  const validAtMs = ctx.validAtMs ?? null;
  const asOfRecordedMs = ctx.asOfRecordedMs ?? null;
  let targetRef: string | null = null;
  let targetRefKey: string | null = null;
  if (ctx.targetRef !== undefined && ctx.targetRef !== null) {
    targetRef = normalizeMemoryTargetRef(ctx.targetRef);
    targetRefKey = normalizeMemoryTargetRefKey(ctx.targetRef);
    if (!targetRef || !targetRefKey) {
      throw new MemoryValidationError("Invalid targetRef in MemoryAccessContext");
    }
  }
  return {
    actorId,
    spaceId,
    conversationId,
    botId,
    allowCrossSpace,
    targetSpaceIds,
    strictCompartmentId,
    validAtMs,
    asOfRecordedMs,
    targetRef,
    targetRefKey,
    disclosure,
  };
}

export function isForeignSpaceEntry(entry: ProjectedMemoryEntry, callerSpaceId: string | null): boolean {
  if (!entry.spaceId) return false;
  return callerSpaceId === null || entry.spaceId !== callerSpaceId;
}

export function listActiveSuppressions(db: DatabaseSync): MemorySuppression[] {
  const rows = db
    .prepare(`SELECT * FROM memory_suppressions WHERE active = 1 ORDER BY created_at_ms ASC`)
    .all() as unknown as SuppressionRow[];
  return rows.map(mapSuppressionRow);
}

/**
 * Loads and precompiles all active suppression rules once per query, preserving full
 * NFKD -> Mn strip -> NFKC -> zero-width normalization without O(N*M) per-row DB reloads.
 */
export function loadCompiledSuppressions(db: DatabaseSync): CompiledSuppression[] {
  const active = listActiveSuppressions(db);
  const compiled: CompiledSuppression[] = [];
  for (const suppression of active) {
    const normalizedPattern = normalizeForMatch(suppression.topicPattern);
    if (normalizedPattern.length > 0) {
      compiled.push({ suppression, normalizedPattern });
    }
  }
  return compiled;
}

function suppressionAppliesTo(
  sup: MemorySuppression,
  candidate: { compartmentId?: string | null; spaceId?: string | null; conversationId?: string | null; botId?: string | null },
  strictCompartmentIds?: ReadonlySet<string>,
): boolean {
  const candCmp = candidate.compartmentId ?? null;
  const isStrict = (cmp: string | null) => cmp !== null && strictCompartmentIds !== undefined && strictCompartmentIds.has(cmp);
  if ((isStrict(candCmp) || isStrict(sup.compartmentId)) && candCmp !== sup.compartmentId) {
    return false;
  }
  const candSpace = candidate.spaceId ?? null;
  switch (sup.scope) {
    case "global":
      return sup.spaceId === null || sup.spaceId === candSpace;
    case "space":
      return sup.spaceId !== null && sup.spaceId === candSpace;
    case "conversation":
      return (
        sup.conversationId !== null &&
        sup.conversationId === (candidate.conversationId ?? null) &&
        (sup.spaceId === null || sup.spaceId === candSpace)
      );
    case "bot":
      return (
        sup.botId !== null &&
        sup.botId === (candidate.botId ?? null) &&
        (sup.spaceId === null || sup.spaceId === candSpace)
      );
    case "botInSpace":
      return (
        sup.botId !== null &&
        sup.spaceId !== null &&
        sup.botId === (candidate.botId ?? null) &&
        sup.spaceId === candSpace
      );
  }
}

export function matchesCompiledSuppression(
  compiled: readonly CompiledSuppression[],
  candidate: SuppressionCandidate,
  strictCompartmentIds?: ReadonlySet<string>,
): MemorySuppression | null {
  if (compiled.length === 0) return null;
  const isUnverifiedOrAgent =
    candidate.provenance === "inferred" ||
    candidate.provenance === "claimed" ||
    candidate.provenance === "peer";

  let applicable: CompiledSuppression[] | null = null;
  for (const item of compiled) {
    if (!isUnverifiedOrAgent && !item.suppression.blockAllProvenance) continue;
    if (!suppressionAppliesTo(item.suppression, candidate, strictCompartmentIds)) continue;
    if (!applicable) applicable = [];
    applicable.push(item);
  }
  if (!applicable) return null;

  const haystack = normalizeForMatch(
    `${candidate.title} ${candidate.content} ${candidate.evidenceQuote} ${candidate.tags.join(" ")}`,
  );
  for (const item of applicable) {
    if (haystack.includes(item.normalizedPattern)) {
      return item.suppression;
    }
  }
  return null;
}

export function findMatchingSuppression(
  db: DatabaseSync,
  candidate: SuppressionCandidate,
  strictCompartmentIds?: ReadonlySet<string>,
): MemorySuppression | null {
  return matchesCompiledSuppression(loadCompiledSuppressions(db), candidate, strictCompartmentIds);
}

export function buildScopeVisibilitySql(
  ctx: NormalizedAccessContext,
  tableAlias: string,
): { clause: string; params: Array<string | number> } {
  const p = (col: string) => `${tableAlias}.${col}`;
  if (ctx.strictCompartmentId !== null) {
    if (ctx.spaceId === null) return { clause: "1 = 0", params: [] };
    return {
      clause: `(${p("compartment_id")} = ? AND ${p("scope")} = 'space' AND ${p("space_id")} = ?)`,
      params: [ctx.strictCompartmentId, ctx.spaceId],
    };
  }
  const clauses: string[] = [];
  const params: Array<string | number> = [];

  const effectiveTargetSpaces =
    ctx.allowCrossSpace && ctx.targetSpaceIds
      ? [...new Set([...(ctx.spaceId ? [ctx.spaceId] : []), ...ctx.targetSpaceIds])]
      : null;

  if (ctx.allowCrossSpace) {
    if (effectiveTargetSpaces) {
      const ph = effectiveTargetSpaces.map(() => "?").join(", ");
      clauses.push(`(${p("scope")} = 'global' AND (${p("space_id")} IS NULL OR ${p("space_id")} IN (${ph})))`);
      params.push(...effectiveTargetSpaces);
    } else {
      clauses.push(`${p("scope")} = 'global'`);
    }
  } else if (ctx.spaceId !== null) {
    clauses.push(`(${p("scope")} = 'global' AND (${p("space_id")} IS NULL OR ${p("space_id")} = ?))`);
    params.push(ctx.spaceId);
  } else {
    clauses.push(`(${p("scope")} = 'global' AND ${p("space_id")} IS NULL)`);
  }

  if (ctx.allowCrossSpace) {
    if (effectiveTargetSpaces) {
      const ph = effectiveTargetSpaces.map(() => "?").join(", ");
      clauses.push(`(${p("scope")} = 'space' AND ${p("space_id")} IN (${ph}))`);
      params.push(...effectiveTargetSpaces);
    } else {
      clauses.push(`${p("scope")} = 'space'`);
    }
  } else if (ctx.spaceId !== null) {
    clauses.push(`(${p("scope")} = 'space' AND ${p("space_id")} = ?)`);
    params.push(ctx.spaceId);
  }

  if (ctx.conversationId !== null) {
    if (ctx.allowCrossSpace) {
      if (effectiveTargetSpaces) {
        const ph = effectiveTargetSpaces.map(() => "?").join(", ");
        clauses.push(
          `(${p("scope")} = 'conversation' AND ${p("conversation_id")} = ? AND (${p("space_id")} IS NULL OR ${p("space_id")} IN (${ph})))`,
        );
        params.push(ctx.conversationId, ...effectiveTargetSpaces);
      } else {
        clauses.push(`(${p("scope")} = 'conversation' AND ${p("conversation_id")} = ?)`);
        params.push(ctx.conversationId);
      }
    } else if (ctx.spaceId !== null) {
      clauses.push(
        `(${p("scope")} = 'conversation' AND ${p("conversation_id")} = ? AND (${p("space_id")} IS NULL OR ${p("space_id")} = ?))`,
      );
      params.push(ctx.conversationId, ctx.spaceId);
    } else {
      clauses.push(`(${p("scope")} = 'conversation' AND ${p("conversation_id")} = ? AND ${p("space_id")} IS NULL)`);
      params.push(ctx.conversationId);
    }
  }

  if (ctx.botId !== null) {
    if (ctx.allowCrossSpace) {
      if (effectiveTargetSpaces) {
        const ph = effectiveTargetSpaces.map(() => "?").join(", ");
        clauses.push(
          `(${p("scope")} = 'bot' AND ${p("bot_id")} = ? AND (${p("space_id")} IS NULL OR ${p("space_id")} IN (${ph})))`,
        );
        params.push(ctx.botId, ...effectiveTargetSpaces);
        clauses.push(`(${p("scope")} = 'botInSpace' AND ${p("bot_id")} = ? AND ${p("space_id")} IN (${ph}))`);
        params.push(ctx.botId, ...effectiveTargetSpaces);
      } else {
        clauses.push(`(${p("scope")} = 'bot' AND ${p("bot_id")} = ?)`);
        params.push(ctx.botId);
        clauses.push(`(${p("scope")} = 'botInSpace' AND ${p("bot_id")} = ?)`);
        params.push(ctx.botId);
      }
    } else if (ctx.spaceId !== null) {
      clauses.push(`(${p("scope")} = 'bot' AND ${p("bot_id")} = ? AND (${p("space_id")} IS NULL OR ${p("space_id")} = ?))`);
      params.push(ctx.botId, ctx.spaceId);
      clauses.push(`(${p("scope")} = 'botInSpace' AND ${p("bot_id")} = ? AND ${p("space_id")} = ?)`);
      params.push(ctx.botId, ctx.spaceId);
    } else {
      clauses.push(`(${p("scope")} = 'bot' AND ${p("bot_id")} = ? AND ${p("space_id")} IS NULL)`);
      params.push(ctx.botId);
    }
  }

  const extra = buildDisclosureSqlClauses(ctx, tableAlias);
  clauses.push(...extra.extraScopeOrClauses);
  params.push(...extra.extraScopeParams);

  return { clause: `(${clauses.join(" OR ")})`, params };
}

export function buildVisibilityWhere(
  ctx: NormalizedAccessContext,
  asOfMs: number,
  opts?: {
    layers?: readonly MemoryLayer[];
    scopes?: readonly ProjectedMemoryEntry["scope"][];
    includeHistory?: boolean;
    includeExpired?: boolean;
    includeArchived?: boolean;
    validAtMs?: number;
    asOfRecordedMs?: number;
    targetRef?: string | null;
  },
): { whereSql: string; params: Array<string | number> } {
  const effectiveCtx =
    opts?.includeArchived !== undefined && opts.includeArchived !== ctx.disclosure.includeArchived
      ? { ...ctx, disclosure: { ...ctx.disclosure, includeArchived: opts.includeArchived } }
      : ctx;
  const scopeSql = buildScopeVisibilitySql(effectiveCtx, "e");
  const disclosureSql = buildDisclosureSqlClauses(effectiveCtx, "e");
  const where: string[] = [scopeSql.clause, ...disclosureSql.extraAndClauses];
  const params: Array<string | number> = [...scopeSql.params, ...disclosureSql.extraAndParams];

  let effectiveTargetRefKey = ctx.targetRefKey;
  if (opts?.targetRef !== undefined) {
    if (opts.targetRef === null) {
      effectiveTargetRefKey = null;
    } else {
      const requestedKey = normalizeMemoryTargetRefKey(opts.targetRef);
      if (!requestedKey) {
        throw new MemoryValidationError("Invalid targetRef in memory query");
      }
      // Non-escalation: a context already pinned to target A cannot switch to target B.
      effectiveTargetRefKey = ctx.targetRefKey !== null && ctx.targetRefKey !== requestedKey ? null : requestedKey;
    }
  }
  const targetSql = buildTargetRefVisibilitySql("e", effectiveTargetRefKey);
  where.push(targetSql.clause);
  params.push(...targetSql.params);

  const temporal = buildBitemporalWhereClauses({
    alias: "e",
    asOfMs,
    validAtMs: opts?.validAtMs ?? ctx.validAtMs,
    asOfRecordedMs: opts?.asOfRecordedMs ?? ctx.asOfRecordedMs,
    includeHistory: opts?.includeHistory,
    includeExpired: opts?.includeExpired,
  });
  where.push(...temporal.clauses);
  params.push(...temporal.values);
  if (opts?.layers && opts.layers.length > 0) {
    where.push(`e.layer IN (${opts.layers.map(() => "?").join(", ")})`);
    params.push(...opts.layers);
  }
  if (opts?.scopes && opts.scopes.length > 0) {
    where.push(`e.scope IN (${opts.scopes.map(() => "?").join(", ")})`);
    params.push(...opts.scopes);
  }
  return { whereSql: where.join(" AND "), params };
}

export const RANK_ORDER_SQL = `e.pinned DESC, (e.confidence * e.decay_score) DESC, e.recorded_at DESC, e.id ASC`;

export function queryVisibleEntries(
  db: DatabaseSync,
  ctx: NormalizedAccessContext,
  asOfMs: number,
  opts?: { layers?: readonly MemoryLayer[]; scopes?: readonly ProjectedMemoryEntry["scope"][]; includeHistory?: boolean },
): ProjectedMemoryEntry[] {
  const { whereSql, params } = buildVisibilityWhere(ctx, asOfMs, opts);
  const compiledSuppressions = loadCompiledSuppressions(db);
  const strictCmps = ctx.strictCompartmentId ? new Set([ctx.strictCompartmentId]) : new Set<string>();
  const sql = `SELECT e.* FROM memory_entries e WHERE ${whereSql} ORDER BY ${RANK_ORDER_SQL}`;
  const rows = db.prepare(sql).all(...params) as unknown as MemoryEntryRow[];
  const out: ProjectedMemoryEntry[] = [];
  for (const row of rows) {
    const entry = mapMemoryEntryRow(row);
    if (matchesCompiledSuppression(compiledSuppressions, entry, strictCmps) === null) {
      out.push(entry);
    }
  }
  return out;
}

/**
 * Progressive index-ordered scan for L0/L1 budget assembly:
 * loads & precompiles active suppressions once, fetches rows in ranked batches using
 * `idx_memory_entries_layer_rank`, enforces full NFKC/zero-width suppression matching on
 * every inspected row, and halts as soon as the token budget overflows with a real entry.
 */
export function scanVisibleEntriesForBudget(
  db: DatabaseSync,
  ctx: NormalizedAccessContext,
  asOfMs: number,
  opts: {
    layer: "L0" | "L1";
    budgetTokens: number;
    tokenEstimator: (text: string) => number;
  },
): { entries: ProjectedMemoryEntry[]; totalVisibleCount: number } {
  const { whereSql, params } = buildVisibilityWhere(ctx, asOfMs, { layers: [opts.layer] });
  const compiledSuppressions = loadCompiledSuppressions(db);
  const strictCmps = ctx.strictCompartmentId ? new Set([ctx.strictCompartmentId]) : new Set<string>();
  const pageStmt = db.prepare(
    `SELECT e.* FROM memory_entries e WHERE ${whereSql} ORDER BY ${RANK_ORDER_SQL} LIMIT ? OFFSET ?`,
  );

  const accepted: ProjectedMemoryEntry[] = [];
  const renderedLines: string[] = [];
  let offset = 0;
  let batchSize = 128;
  let scannedSqlRows = 0;
  let budgetExceeded = false;

  while (!budgetExceeded) {
    const batch = pageStmt.all(...params, batchSize, offset) as unknown as MemoryEntryRow[];
    if (batch.length === 0) break;

    for (const row of batch) {
      scannedSqlRows += 1;
      const entry = mapMemoryEntryRow(row);
      if (matchesCompiledSuppression(compiledSuppressions, entry, strictCmps) !== null) {
        continue;
      }
      accepted.push(entry);
      const formatted = opts.layer === "L0" ? formatL0EntryBlock(entry) : formatL1SingleLine(entry);
      const trialText = renderedLines.length === 0 ? formatted : `${renderedLines.join("\n")}\n${formatted}`;
      if (opts.tokenEstimator(trialText) <= opts.budgetTokens) {
        renderedLines.push(formatted);
      } else {
        budgetExceeded = true;
        break;
      }
    }

    if (budgetExceeded || batch.length < batchSize) break;
    offset += batch.length;
    batchSize = Math.min(1024, batchSize * 2);
  }

  if (!budgetExceeded) {
    return { entries: accepted, totalVisibleCount: accepted.length };
  }

  const totalRow = db
    .prepare(`SELECT COUNT(*) AS cnt FROM memory_entries e WHERE ${whereSql}`)
    .get(...params) as { cnt: number };
  const remainingSqlRows = Math.max(0, Number(totalRow.cnt) - scannedSqlRows);

  if (remainingSqlRows === 0 || compiledSuppressions.length === 0) {
    return { entries: accepted, totalVisibleCount: accepted.length + remainingSqlRows };
  }

  // Exact remaining non-suppressed count on small/medium tails; O(1) safe upper bound on huge 10k+ tails.
  if (remainingSqlRows <= 500) {
    const tailRows = db
      .prepare(
        `SELECT e.compartment_id, e.scope, e.space_id, e.conversation_id, e.bot_id, e.provenance,
                e.title, e.content, e.evidence_quote, e.tags_json
         FROM memory_entries e WHERE ${whereSql} ORDER BY ${RANK_ORDER_SQL} LIMIT ? OFFSET ?`,
      )
      .all(...params, remainingSqlRows, scannedSqlRows) as unknown as Array<{
      compartment_id: string;
      scope: ProjectedMemoryEntry["scope"];
      space_id: string | null;
      conversation_id: string | null;
      bot_id: string | null;
      provenance: ProjectedMemoryEntry["provenance"];
      title: string;
      content: string;
      evidence_quote: string;
      tags_json: string;
    }>;
    let extraVisible = 0;
    for (const r of tailRows) {
      const candidate: SuppressionCandidate = {
        compartmentId: r.compartment_id,
        scope: r.scope,
        spaceId: r.space_id,
        conversationId: r.conversation_id,
        botId: r.bot_id,
        provenance: r.provenance,
        title: r.title,
        content: r.content,
        evidenceQuote: r.evidence_quote,
        tags: JSON.parse(r.tags_json) as string[],
      };
      if (matchesCompiledSuppression(compiledSuppressions, candidate, strictCmps) === null) {
        extraVisible += 1;
      }
    }
    return { entries: accepted, totalVisibleCount: accepted.length + extraVisible };
  }

  return { entries: accepted, totalVisibleCount: accepted.length + remainingSqlRows };
}

export function queryAccessLogRows(
  db: DatabaseSync,
  opts?: { crossSpaceOnly?: boolean; actorId?: string; clientId?: string; layer?: MemoryLayer; limit?: number; order?: "asc" | "desc" },
): MemoryAccessLogEntry[] {
  const where: string[] = [];
  const params: Array<string | number> = [];
  if (opts?.crossSpaceOnly) where.push(`cross_space = 1`);
  if (opts?.actorId) {
    where.push(`actor_id = ?`);
    params.push(opts.actorId);
  }
  if (opts?.clientId) {
    where.push(`client_id = ?`);
    params.push(opts.clientId);
  }
  if (opts?.layer) {
    where.push(`layer = ?`);
    params.push(opts.layer);
  }
  const whereClause = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
  const limit = Math.min(1000, Math.max(1, Math.floor(opts?.limit ?? 200)));
  const orderSql = opts?.order === "desc" ? "DESC" : "ASC";
  const rows = db
    .prepare(`SELECT * FROM memory_access_log ${whereClause} ORDER BY id ${orderSql} LIMIT ?`)
    .all(...params, limit) as unknown as AccessLogRow[];
  return rows.map(mapAccessLogRow);
}

export function recordAccessLogEntry(
  db: DatabaseSync,
  tsMs: number,
  params: {
    actorId: string;
    operation: MemoryAccessOperation;
    layer: MemoryLayer;
    callerSpaceId: string | null;
    callerConversationId: string | null;
    targetMemoryId?: string | null;
    targetSpaceId?: string | null;
    targetCompartmentId?: string | null;
    crossSpace: boolean;
    allowed: boolean;
    resultCount: number;
    clientId?: string | null;
    toolName?: string | null;
    queryDigestSha256?: string | null;
    returnedIds?: readonly string[] | null;
    responseBytes?: number | null;
    latencyMs?: number | null;
  },
  onAllowedRead?: (conversationId: string, compartmentId: string, tsMs: number) => void,
): void {
  db.prepare(
    `INSERT INTO memory_access_log(
       ts_ms, actor_id, operation, layer, caller_space_id, caller_conversation_id,
       target_memory_id, target_space_id, target_compartment_id, cross_space, allowed, result_count,
       client_id, tool_name, query_digest_sha256, returned_ids_json, response_bytes, latency_ms
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    tsMs,
    params.actorId,
    params.operation,
    params.layer,
    params.callerSpaceId,
    params.callerConversationId,
    params.targetMemoryId ?? null,
    params.targetSpaceId ?? null,
    params.targetCompartmentId ?? null,
    params.crossSpace ? 1 : 0,
    params.allowed ? 1 : 0,
    params.resultCount,
    params.clientId ?? null,
    params.toolName ?? null,
    params.queryDigestSha256 ?? null,
    params.returnedIds ? JSON.stringify(params.returnedIds) : null,
    params.responseBytes ?? null,
    params.latencyMs ?? null,
  );
  if (params.allowed && params.callerConversationId && params.targetCompartmentId) {
    onAllowedRead?.(params.callerConversationId, params.targetCompartmentId, tsMs);
  }
}

/**
 * Deterministic zero-audit-log SHA-256 fingerprint over all currently visible active L0/L1 memory
 * projections (incorporating bitemporal `validFromMs`/`expiresAtMs`, scope, Bot disclosure, shred
 * exclusions, and active suppressions) so cross-turn compaction checkpoints invalidate immediately
 * whenever visible memory state changes or expires.
 */
export function computeVisibleMemoryBasisFingerprintInDb(
  db: DatabaseSync,
  ctx: NormalizedAccessContext,
  asOfMs: number,
): string {
  const { whereSql, params } = buildVisibilityWhere(ctx, asOfMs, { layers: ["L0", "L1", "L2"] });
  const compiledSuppressions = loadCompiledSuppressions(db);
  const strictCmps = ctx.strictCompartmentId ? new Set([ctx.strictCompartmentId]) : new Set<string>();
  const rows = db
    .prepare(`SELECT e.* FROM memory_entries e WHERE ${whereSql} ORDER BY e.id ASC`)
    .all(...params) as unknown as MemoryEntryRow[];
  const hash = crypto.createHash("sha256");
  if (ctx.targetRefKey) {
    hash.update(`target_ref_scope:${ctx.targetRefKey}\n`);
  }
  for (const row of rows) {
    const entry = mapMemoryEntryRow(row);
    if (matchesCompiledSuppression(compiledSuppressions, entry, strictCmps) !== null) continue;
    hash.update(
      `${entry.id}\0${entry.lineageId}\0${entry.layer}\0${entry.recordedAtMs}\0${entry.validFromMs ?? ""}\0${entry.validToMs ?? ""}\0${entry.expiresAtMs ?? ""}\0${extractMemoryTargetRefKeys(entry.tags).join(",")}\0${entry.pinned ? 1 : 0}\0${entry.title}\0${entry.content}\n`,
    );
  }
  return hash.digest("hex");
}
