import { extractMemoryStructuredSignals } from "../../../../packages/memory/src/index.ts";
import type { MemoryAccessContext, ProjectedMemoryEntry } from "../../../../packages/memory/src/index.ts";
import type { Space } from "../../../../packages/contracts/src/index.ts";
import { resolveValidAtIsoMs } from "../../../../packages/cognition/src/index.ts";
import { resolveCognitionQueries } from "../stores/cognition-queries.ts";
import type { RouteSafeDaemonDeps } from "../types.ts";

function extractSourceTurnId(entry: Pick<ProjectedMemoryEntry, "sourceRef" | "tags">): string | null {
  for (const tag of entry.tags) {
    const trimmed = tag.trim();
    if (trimmed.startsWith("src:turn:") && trimmed.length > 9) {
      return trimmed.slice(9);
    }
  }
  if (entry.sourceRef) {
    const m = /(?:^|:)((?:turn|trn)_[A-Za-z0-9_-]+)/.exec(entry.sourceRef.trim());
    if (m?.[1]) return m[1];
  }
  return null;
}

function extractActorTag(tags: readonly string[]): string | null {
  for (const tag of tags) {
    const trimmed = tag.trim();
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

export function collectRecentRetractedMemoryIds(params: {
  readonly deps: Pick<RouteSafeDaemonDeps, "store">;
  readonly space: Space;
  readonly memoryCtx: MemoryAccessContext;
  readonly maxEntries?: number;
}): Array<{
  memoryId: string;
  lineageId?: string;
  state: "deleted" | "suppressed";
  atMs: number;
}> {
  const { deps, space, memoryCtx } = params;
  const cap = Math.max(1, Math.min(32, Math.floor(params.maxEntries ?? 8)));
  const out: Array<{
    memoryId: string;
    lineageId?: string;
    state: "deleted" | "suppressed";
    atMs: number;
  }> = [];
  try {
    const allowedCmps = new Set([space.compartmentId, ...(memoryCtx.grantedCompartmentIds ?? [])]);
    const strictCmp = memoryCtx.strictCompartmentId ?? null;
    const excludedCmps = new Set(memoryCtx.excludedCompartmentIds ?? []);
    const excludedBots = new Set(memoryCtx.excludedBotIds ?? []);
    const recentPage = deps.store.getSpaceActivityEventsBefore(
      space.id,
      deps.store.getLatestCursor() + 1,
      64,
    );
    const seen = new Set<string>();
    for (const ev of recentPage.events) {
      if (out.length >= cap) break;
      if (ev.type !== "memory.deleted" && ev.type !== "memory.suppressed") continue;
      const payload =
        ev.payload && typeof ev.payload === "object" && !Array.isArray(ev.payload)
          ? (ev.payload as Record<string, unknown>)
          : {};
      const cmpId = typeof payload.compartmentId === "string" ? payload.compartmentId : space.compartmentId;
      if (strictCmp && cmpId !== strictCmp) continue;
      if (!allowedCmps.has(cmpId) || excludedCmps.has(cmpId)) continue;
      const evBotId = typeof payload.botId === "string" ? payload.botId : null;
      if (evBotId && excludedBots.has(evBotId)) continue;
      if (memoryCtx.botId && evBotId && evBotId !== memoryCtx.botId) continue;
      const memId =
        (typeof payload.memoryId === "string" && payload.memoryId.trim()) ||
        (typeof ev.entityId === "string" && ev.entityId.trim()) ||
        null;
      if (!memId || seen.has(memId)) continue;
      seen.add(memId);
      const linId =
        typeof payload.lineageId === "string" && payload.lineageId.trim() && payload.lineageId.trim() !== memId
          ? payload.lineageId.trim()
          : undefined;
      out.push({
        memoryId: memId,
        ...(linId ? { lineageId: linId } : {}),
        state: ev.type === "memory.deleted" ? "deleted" : "suppressed",
        atMs: ev.timestampMs,
      });
    }
  } catch {
    // Best-effort zero-plaintext metadata
  }
  return out;
}

export function buildS2MemoryCatalogIndex(params: {
  readonly deps: Pick<RouteSafeDaemonDeps, "memoryStore" | "noteStore" | "store">;
  readonly space: Space;
  readonly memoryCtx: MemoryAccessContext;
  readonly maxEntries: number;
  readonly memoryTargetRef?: string;
  readonly memoryValidAtIso?: string;
  readonly redactText: (s: string) => string;
}): Record<string, unknown> {
  const { deps, space, memoryCtx, redactText } = params;
  let filterValidAtMs: number | undefined;
  if (params.memoryValidAtIso !== undefined) {
    const resolved = resolveValidAtIsoMs(params.memoryValidAtIso, memoryCtx.timeZone);
    if (resolved === null) throw new Error("InvalidValidAtIso: expected a real calendar date");
    filterValidAtMs = resolved;
  }
  const index = deps.memoryStore.assembleProgressiveIndex(memoryCtx, {
    timeZone: memoryCtx.timeZone ?? "UTC",
    includeCatalogItems: true,
    maxItems: Math.max(1, Math.min(200, params.maxEntries)),
    ...(params.memoryTargetRef !== undefined ? { filterTargetRef: params.memoryTargetRef } : {}),
    ...(filterValidAtMs !== undefined ? { filterValidAtMs } : {}),
  });
  const wikiTopics = deps.noteStore
    .listNotes({ spaceId: space.id })
    .filter((n) => n.tags.some((t) => t.startsWith("wiki:")))
    .slice(0, 32)
    .map((n) => ({ noteId: n.id, title: redactText(n.title), revision: n.revision }));
  const retractedMemoryIds = collectRecentRetractedMemoryIds({ deps, space, memoryCtx });

  return {
    asOfMs: index.asOfMs,
    timeZone: index.timeZone,
    standingCount: index.standingCount,
    calendarOverrides: index.calendarOverrides,
    calendarOverridesComplete: index.calendarOverridesComplete,
    targetOverrides: index.targetOverrides,
    targetOverridesComplete: index.targetOverridesComplete,
    actorFacets: index.actorFacets,
    openConflictCount: index.openConflictCount,
    ...(wikiTopics.length > 0 ? { wikiTopics } : {}),
    ...(retractedMemoryIds.length > 0 ? { retractedMemoryIds } : {}),
    items: index.items.map((it) => ({
      ...it,
      title: redactText(it.title),
    })),
    itemsTruncated: index.itemsTruncated,
  };
}

export function readS2MemoryEntryWindow(params: {
  readonly deps: Pick<RouteSafeDaemonDeps, "memoryStore" | "cognitionQueries" | "store" | "nowMs">;
  readonly space: Space | null;
  readonly memoryCtx?: MemoryAccessContext;
  readonly memoryId: string;
  readonly redactText: (s: string) => string;
}): Record<string, unknown> {
  const { deps, space, memoryCtx, memoryId, redactText } = params;
  if (!memoryCtx) {
    throw new Error("MemoryContextUnavailable: Space memory access requires an authorized Space turn");
  }
  const entry = deps.memoryStore.openMemory(memoryId, memoryCtx, {
    includeExpired: true,
    includeHistory: true,
    allowUnpinnedTargetScoped: true,
  });
  if (!entry) {
    const retracted =
      space !== null
        ? collectRecentRetractedMemoryIds({ deps, space, memoryCtx, maxEntries: 16 }).find(
            (r) => r.memoryId === memoryId,
          )
        : undefined;
    return {
      targetKind: "memory",
      memoryId,
      found: false,
      ...(retracted ? { retractedState: retracted.state, retractedAtMs: retracted.atMs } : {}),
    };
  }

  const nowMs = memoryCtx.validAtMs ?? memoryCtx.asOfMs ?? deps.nowMs();
  const validUntilMs = resolveEffectiveValidUntilMs(entry);
  const signals = extractMemoryStructuredSignals(entry);
  const temporalStatus: "active_now" | "scheduled_future" | "expired" | "superseded" | "archived" =
    entry.lifecycleState === "archived"
      ? "archived"
      : !entry.isHead || entry.supersededAtMs !== null
        ? "superseded"
        : validUntilMs !== null && nowMs >= validUntilMs
          ? "expired"
          : entry.validFromMs > nowMs
            ? "scheduled_future"
            : "active_now";

  // Inspect revision lineage within the same compartment (`supersedes` / `supersededBy`)
  let lineageRevisions: Array<{
    memoryId: string;
    revision: number;
    isHead: boolean;
    recordedAtMs: number;
    supersededAtMs: number | null;
    validFromMs: number;
    validUntilMs: number | null;
    preview: string;
  }> = [];
  if (deps.cognitionQueries) {
    try {
      const revs = resolveCognitionQueries({
        memoryStore: deps.memoryStore,
        cognitionQueries: deps.cognitionQueries,
      }).listLineageRevisionsRaw(entry.lineageId);
      lineageRevisions = revs
        .filter((r) => r.compartmentId === entry.compartmentId)
        .map((r) => ({
          memoryId: r.id,
          revision: r.revision,
          isHead: r.isHead,
          recordedAtMs: r.recordedAtMs,
          supersededAtMs: r.supersededAtMs,
          validFromMs: r.validFromMs,
          validUntilMs: resolveEffectiveValidUntilMs(r),
          preview: redactText(r.content.slice(0, 160)),
        }));
    } catch {
      lineageRevisions = [];
    }
  }

  const sourceTurnId = extractSourceTurnId(entry);
  let linkedSourceTurn:
    | {
        turnId: string;
        conversationId: string;
        createdAtMs: number;
        userPromptPreview: string;
      }
    | undefined;
  if (sourceTurnId && space) {
    try {
      const turn = deps.store.getChatTurnById(space.id, sourceTurnId);
      if (turn && turn.spaceId === space.id) {
        linkedSourceTurn = {
          turnId: turn.id,
          conversationId: turn.conversationId,
          createdAtMs: turn.createdAtMs,
          userPromptPreview: redactText(turn.userPrompt.slice(0, 400)),
        };
      }
    } catch {
      // Optional source preview
    }
  }

  return {
    targetKind: "memory",
    memoryId: entry.id,
    found: true,
    lineageId: entry.lineageId,
    revision: entry.revision,
    isHead: entry.isHead,
    lifecycleState: entry.lifecycleState,
    layer: entry.layer,
    scope: entry.scope,
    temporalScope: signals.temporalScope,
    temporalStatus,
    pinned: entry.pinned,
    provenance: entry.provenance,
    confidence: entry.confidence,
    title: redactText(entry.title),
    content: redactText(entry.content),
    evidenceQuote: redactText(entry.evidenceQuote),
    validFromMs: entry.validFromMs,
    validUntilMs,
    recordedAtMs: entry.recordedAtMs,
    ...(signals.targetRef ? { targetRef: signals.targetRef } : {}),
    ...(extractActorTag(entry.tags) ? { actorTag: extractActorTag(entry.tags) } : {}),
    ...(entry.sourceRef ? { sourceRef: redactText(entry.sourceRef) } : {}),
    ...(sourceTurnId ? { sourceTurnId } : {}),
    ...(linkedSourceTurn ? { linkedSourceTurn } : {}),
    ...(lineageRevisions.length > 1 ? { lineageRevisions } : {}),
  };
}

export function formatStructuredMemorySearchHit(
  entry: ProjectedMemoryEntry,
  redactText: (s: string) => string,
): Record<string, unknown> {
  const signals = extractMemoryStructuredSignals(entry);
  const validUntilMs = resolveEffectiveValidUntilMs(entry);
  const sourceTurnId = extractSourceTurnId(entry);
  const actorTag = extractActorTag(entry.tags);
  return {
    memoryId: entry.id,
    revision: entry.revision,
    layer: entry.layer,
    ...(signals.temporalScope ? { temporalScope: signals.temporalScope } : {}),
    title: redactText(entry.title),
    snippet: redactText(entry.content.slice(0, 320)),
    evidenceQuote: redactText(entry.evidenceQuote.slice(0, 320)),
    validFromMs: entry.validFromMs,
    validUntilMs,
    ...(signals.targetRef ? { targetRef: signals.targetRef } : {}),
    ...(actorTag ? { actorTag } : {}),
    ...(sourceTurnId ? { sourceTurnId } : {}),
  };
}
