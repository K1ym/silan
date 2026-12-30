import type { DatabaseSync } from "node:sqlite";
import { extractMemoryStructuredSignals } from "./budget.ts";
import { buildDisclosureSqlClauses } from "./disclosure.ts";
import {
  buildScopeVisibilitySql,
  loadCompiledSuppressions,
  matchesCompiledSuppression,
  RANK_ORDER_SQL,
  type NormalizedAccessContext,
} from "./query.ts";
import { mapMemoryEntryRow, type MemoryEntryRow } from "./schema.ts";
import { extractMemoryTargetRefs, normalizeMemoryTargetRefKey } from "./target-ref.ts";
import type { MemoryLayer, MemoryScope, MemoryTemporalScope, ProjectedMemoryEntry } from "./types.ts";

export interface MemoryCalendarOverridePointer {
  readonly memoryId: string;
  readonly revision: number;
  readonly scope: MemoryScope;
  readonly validFromMs: number;
  readonly validUntilMs: number;
  readonly windowLabel: string;
  readonly status: "active_now" | "scheduled_future";
}

export interface MemoryTargetOverridePointer {
  readonly targetRef: string;
  readonly memoryId: string;
  readonly revision: number;
  readonly scope: MemoryScope;
  readonly validFromMs: number;
  readonly validUntilMs: number | null;
  readonly temporalScope: MemoryTemporalScope | null;
}

export interface MemoryActorFacetSummary {
  readonly actorTag: string;
  readonly count: number;
}

export interface MemoryCatalogIndexItem {
  readonly memoryId: string;
  readonly lineageId: string;
  readonly revision: number;
  readonly layer: MemoryLayer;
  readonly scope: MemoryScope;
  readonly temporalScope: MemoryTemporalScope | null;
  readonly temporalStatus: "active_now" | "scheduled_future" | "expired" | "archived";
  readonly title: string;
  readonly validFromMs: number;
  readonly validUntilMs: number | null;
  readonly targetRef: string | null;
  readonly actorTag: string | null;
  readonly sourceRef: string | null;
  readonly pinned: boolean;
}

export interface ProgressiveMemoryIndex {
  readonly asOfMs: number;
  readonly timeZone: string;
  readonly standingCount: number;
  readonly calendarOverrides: readonly MemoryCalendarOverridePointer[];
  readonly calendarOverridesComplete: boolean;
  readonly targetOverrides: readonly MemoryTargetOverridePointer[];
  readonly targetOverridesComplete: boolean;
  readonly actorFacets: readonly MemoryActorFacetSummary[];
  readonly openConflictCount: number;
  readonly items: readonly MemoryCatalogIndexItem[];
  readonly itemsTruncated: boolean;
  readonly promptMapText: string;
}

export interface AssembleProgressiveIndexOptions {
  readonly timeZone?: string | null;
  readonly maxCalendarPointers?: number;
  readonly maxTargetPointers?: number;
  readonly maxItems?: number;
  readonly filterTargetRef?: string | null;
  readonly filterValidAtMs?: number | null;
  readonly includeCatalogItems?: boolean;
}

function resolveValidIndexTimeZone(raw?: string | null): string {
  const candidate = raw?.trim();
  if (candidate) {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: candidate }).format(0);
      return candidate;
    } catch {
      // Fall back to UTC
    }
  }
  return "UTC";
}

function formatLocalDay(epochMs: number, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(epochMs));
  const get = (t: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

function formatWindowLabel(validFromMs: number, validUntilMs: number, timeZone: string): string {
  const startDay = formatLocalDay(validFromMs, timeZone);
  // End timestamp is exclusive `[validFromMs, validUntilMs)`, so subtract 1ms for inclusive calendar day display.
  const inclusiveEndMs = Math.max(validFromMs, validUntilMs - 1);
  const endDay = formatLocalDay(inclusiveEndMs, timeZone);
  return startDay === endDay ? startDay : `${startDay}..${endDay}`;
}

function extractActorTagFromTags(tags: readonly string[]): string | null {
  for (const raw of tags) {
    const trimmed = raw.trim();
    if (trimmed.toLowerCase().startsWith("actor:") && trimmed.length > 6) {
      return trimmed;
    }
  }
  return null;
}

function resolveEffectiveValidUntilMs(entry: ProjectedMemoryEntry): number | null {
  if (entry.validToMs !== null && entry.expiresAtMs !== null) {
    return Math.min(entry.validToMs, entry.expiresAtMs);
  }
  return entry.validToMs ?? entry.expiresAtMs ?? null;
}

/**
 * Builds a zero-body-leakage Progressive Disclosure Memory Map and multi-axis index over SQLite.
 *
 * Security & Isolation Invariants:
 * 1. Enforces identical compartment, 5-scope, disclosure, strictCompartmentId, excludedBotIds,
 *    and NFKC suppression rules as `assembleL0`/`assembleL1`.
 * 2. Ambient `promptMapText` renders ONLY structural date/target pointers (`2026-05-30 -> [mem_id]`,
 *    `WO-7741 -> [mem_id]`) with ZERO rule body text, so future calendar exceptions never bleed into
 *    today's ambient prompt and target A's rule body never bleeds into target B's ambient prompt.
 * 3. When `ctx.targetRefKey !== null` (a turn explicitly pinned to target X), cross-target pointers
 *    for target Y !== X are strictly omitted (non-escalation).
 * 4. Explicit `complete=true|false` flags let the agent deduce absence of overrides in O(1) with 0 RAG calls.
 */
export function buildProgressiveMemoryIndexInDb(
  db: DatabaseSync,
  ctx: NormalizedAccessContext,
  asOfMs: number,
  opts?: AssembleProgressiveIndexOptions,
): ProgressiveMemoryIndex {
  const timeZone = resolveValidIndexTimeZone(opts?.timeZone);
  const effectiveNow = opts?.filterValidAtMs ?? ctx.validAtMs ?? asOfMs;
  const maxCalendarPointers = Math.max(1, Math.min(64, Math.floor(opts?.maxCalendarPointers ?? 16)));
  const maxTargetPointers = Math.max(1, Math.min(64, Math.floor(opts?.maxTargetPointers ?? 24)));
  const maxItems = Math.max(1, Math.min(200, Math.floor(opts?.maxItems ?? 50)));
  const includeCatalogItems = opts?.includeCatalogItems === true;

  const filterTargetKey =
    opts?.filterTargetRef !== undefined && opts.filterTargetRef !== null
      ? normalizeMemoryTargetRefKey(opts.filterTargetRef)
      : null;

  const scopeSql = buildScopeVisibilitySql(ctx, "e");
  const disclosureSql = buildDisclosureSqlClauses(ctx, "e");
  const where: string[] = [
    scopeSql.clause,
    ...disclosureSql.extraAndClauses,
    "e.is_head = 1",
    "e.superseded_at IS NULL",
    "e.lifecycle_state = 'active'",
    "(e.valid_until IS NULL OR ? < e.valid_until)",
    "(e.expires_at IS NULL OR ? < e.expires_at)",
  ];
  const sqlParams: Array<string | number> = [
    ...scopeSql.params,
    ...disclosureSql.extraAndParams,
    effectiveNow,
    effectiveNow,
  ];

  const rows = db
    .prepare(`SELECT e.* FROM memory_entries e WHERE ${where.join(" AND ")} ORDER BY ${RANK_ORDER_SQL} LIMIT 512`)
    .all(...sqlParams) as unknown as MemoryEntryRow[];

  const compiledSuppressions = loadCompiledSuppressions(db);
  const strictCmps = ctx.strictCompartmentId ? new Set([ctx.strictCompartmentId]) : new Set<string>();

  let standingCount = 0;
  const allCalendarOverrides: MemoryCalendarOverridePointer[] = [];
  const allTargetOverrides: MemoryTargetOverridePointer[] = [];
  const actorCounts = new Map<string, number>();
  const allCatalogItems: MemoryCatalogIndexItem[] = [];

  for (const row of rows) {
    const entry = mapMemoryEntryRow(row);
    if (matchesCompiledSuppression(compiledSuppressions, entry, strictCmps) !== null) {
      continue;
    }

    const targetRefs = extractMemoryTargetRefs(entry.tags);
    const targetKeys = targetRefs
      .map((t) => normalizeMemoryTargetRefKey(t))
      .filter((k): k is string => Boolean(k));

    // Enforce pinned-turn target non-escalation (`ctx.targetRefKey !== null` hides all other target-bound entries).
    if (targetKeys.length > 0 && ctx.targetRefKey !== null && !targetKeys.includes(ctx.targetRefKey)) {
      continue;
    }
    if (filterTargetKey !== null && targetKeys.length > 0 && !targetKeys.includes(filterTargetKey)) {
      continue;
    }
    if (opts?.filterValidAtMs !== undefined && opts.filterValidAtMs !== null) {
      const endMs = resolveEffectiveValidUntilMs(entry);
      if (entry.validFromMs > opts.filterValidAtMs || (endMs !== null && opts.filterValidAtMs >= endMs)) {
        continue;
      }
    }

    const signals = extractMemoryStructuredSignals(entry);
    const actorTag = extractActorTagFromTags(entry.tags);
    if (actorTag) {
      actorCounts.set(actorTag, (actorCounts.get(actorTag) ?? 0) + 1);
    }

    const validUntilMs = resolveEffectiveValidUntilMs(entry);
    const temporalStatus: MemoryCatalogIndexItem["temporalStatus"] =
      entry.lifecycleState === "archived"
        ? "archived"
        : validUntilMs !== null && effectiveNow >= validUntilMs
          ? "expired"
          : entry.validFromMs > effectiveNow
            ? "scheduled_future"
            : "active_now";

    if (targetRefs.length > 0) {
      for (const ref of targetRefs) {
        const refKey = normalizeMemoryTargetRefKey(ref);
        if (ctx.targetRefKey !== null && refKey !== ctx.targetRefKey) continue;
        if (filterTargetKey !== null && refKey !== filterTargetKey) continue;
        allTargetOverrides.push({
          targetRef: ref,
          memoryId: entry.id,
          revision: entry.revision,
          scope: entry.scope,
          validFromMs: entry.validFromMs,
          validUntilMs,
          temporalScope: signals.temporalScope,
        });
      }
    } else if (
      validUntilMs !== null &&
      (entry.validFromMs > effectiveNow ||
        signals.temporalScope === "current_period_exception" ||
        signals.temporalScope === "draft_status" ||
        signals.hasExceptionTag)
    ) {
      allCalendarOverrides.push({
        memoryId: entry.id,
        revision: entry.revision,
        scope: entry.scope,
        validFromMs: entry.validFromMs,
        validUntilMs,
        windowLabel: formatWindowLabel(entry.validFromMs, validUntilMs, timeZone),
        status: entry.validFromMs > effectiveNow ? "scheduled_future" : "active_now",
      });
    } else {
      standingCount += 1;
    }

    if (includeCatalogItems) {
      allCatalogItems.push({
        memoryId: entry.id,
        lineageId: entry.lineageId,
        revision: entry.revision,
        layer: entry.layer,
        scope: entry.scope,
        temporalScope: signals.temporalScope,
        temporalStatus,
        title: entry.title,
        validFromMs: entry.validFromMs,
        validUntilMs,
        targetRef: targetRefs[0] ?? null,
        actorTag,
        sourceRef: entry.sourceRef ?? null,
        pinned: entry.pinned,
      });
    }
  }

  allCalendarOverrides.sort((a, b) => a.validFromMs - b.validFromMs || a.memoryId.localeCompare(b.memoryId));
  allTargetOverrides.sort((a, b) => a.targetRef.localeCompare(b.targetRef) || a.memoryId.localeCompare(b.memoryId));

  let openConflictCount = 0;
  if (ctx.spaceId !== null) {
    try {
      const cRow =
        ctx.strictCompartmentId !== null
          ? (db
              .prepare(
                `SELECT COUNT(*) AS c FROM memory_conflict_candidates WHERE status = 'open' AND space_id = ? AND compartment_id = ?`,
              )
              .get(ctx.spaceId, ctx.strictCompartmentId) as { c: number } | undefined)
          : (db
              .prepare(`SELECT COUNT(*) AS c FROM memory_conflict_candidates WHERE status = 'open' AND space_id = ?`)
              .get(ctx.spaceId) as { c: number } | undefined);
      openConflictCount = Number(cRow?.c ?? 0);
    } catch {
      openConflictCount = 0;
    }
  }

  const calendarOverrides = allCalendarOverrides.slice(0, maxCalendarPointers);
  const calendarOverridesComplete = allCalendarOverrides.length <= maxCalendarPointers && rows.length < 512;
  const targetOverrides = allTargetOverrides.slice(0, maxTargetPointers);
  const targetOverridesComplete = allTargetOverrides.length <= maxTargetPointers && rows.length < 512;
  const actorFacets: MemoryActorFacetSummary[] = [...actorCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 12)
    .map(([actorTag, count]) => ({ actorTag, count }));
  const items = includeCatalogItems ? allCatalogItems.slice(0, maxItems) : [];
  const itemsTruncated = includeCatalogItems && (allCatalogItems.length > maxItems || rows.length >= 512);

  const hasProgressiveFacets =
    calendarOverrides.length > 0 ||
    targetOverrides.length > 0 ||
    actorFacets.length > 1 ||
    openConflictCount > 0;

  const mapLines: string[] = [];
  if (hasProgressiveFacets) {
    mapLines.push("# Memory Index Map (Progressive Disclosure)");
    if (calendarOverrides.length > 0) {
      const calDesc = calendarOverrides
        .map((c) => `${c.windowLabel} [${c.status}] -> [${c.memoryId}]`)
        .join("; ");
      mapLines.push(
        `CalendarOverrides (complete=${calendarOverridesComplete}, count=${allCalendarOverrides.length}): ${calDesc} (unfold via doc_read_window(targetKind="memory", memoryId))`,
      );
    } else {
      mapLines.push(`CalendarOverrides (complete=${calendarOverridesComplete}, count=0): none`);
    }
    if (ctx.targetRefKey === null) {
      if (targetOverrides.length > 0) {
        const tgtDesc = targetOverrides.map((t) => `${t.targetRef} -> [${t.memoryId}]`).join("; ");
        mapLines.push(
          `TargetScopedOverrides (complete=${targetOverridesComplete}, count=${allTargetOverrides.length}): ${tgtDesc} (unlisted targets have no target-scoped override; unfold via doc_read_window(targetKind="memory", memoryId))`,
        );
      } else {
        mapLines.push(`TargetScopedOverrides (complete=${targetOverridesComplete}, count=0): none`);
      }
    }
    if (actorFacets.length > 1) {
      mapLines.push(`ActorFacets: ${actorFacets.map((a) => `${a.actorTag}(${a.count})`).join(", ")}`);
    }
    if (openConflictCount > 0) {
      mapLines.push(`OpenConflicts: ${openConflictCount} (inspect via doc_catalog(includeMemoryIndex=true))`);
    }
  }

  return {
    asOfMs,
    timeZone,
    standingCount,
    calendarOverrides,
    calendarOverridesComplete,
    targetOverrides,
    targetOverridesComplete,
    actorFacets,
    openConflictCount,
    items,
    itemsTruncated,
    promptMapText: mapLines.join("\n"),
  };
}
