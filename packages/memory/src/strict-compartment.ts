import type { DatabaseSync } from "node:sqlite";
import { linkExistingCheckpointCompartment } from "./checkpoints.ts";
import { isEntryExplicitlyGranted, isForeignBotEntry } from "./disclosure.ts";
import { isForeignSpaceEntry, recordAccessLogEntry, type NormalizedAccessContext } from "./query.ts";
import {
  CrossSpaceMemoryAccessError,
  type MemoryAccessContext,
  type MemoryAccessOperation,
  type MemoryLayer,
  type ProjectedMemoryEntry,
} from "./types.ts";

/**
 * Store-level fail-closed Mode A Shared Space isolation normalizer (`R4-01`).
 * Runs inside `MemoryProjectionStore` BEFORE any SQL query, L0/L1 assembly, or direct-ID read:
 * 1. If `strictCompartmentId` is explicit, or `spaceId` resolves to a Shared Space, or
 *    `spaceId === null && targetSpaceIds` targets a single Shared Space, forces hard Mode A
 *    (`strictCompartmentId`, `allowCrossSpace = false`, `includeAllBots = false`, zero grants/bots).
 * 2. Otherwise (personal single-space or ambient personal fan-out), excludes ALL Shared Space
 *    compartments and strips Shared Spaces from `targetSpaceIds` & `grantedCompartmentIds`.
 */
export function applyStoreStrictCompartmentPolicy(
  rawCtx: MemoryAccessContext,
  resolveStrict?: (spaceId: string) => string | null,
  listStrict?: () => readonly string[],
): MemoryAccessContext {
  const explicitStrict = rawCtx.strictCompartmentId?.trim() || null;
  const resolvedSpaceStrict =
    explicitStrict ?? (rawCtx.spaceId && resolveStrict ? (resolveStrict(rawCtx.spaceId)?.trim() || null) : null);

  if (resolvedSpaceStrict) {
    return {
      ...rawCtx,
      strictCompartmentId: resolvedSpaceStrict,
      allowCrossSpace: false,
      targetSpaceIds: undefined,
      callerMode: undefined,
      botId: null,
      includeAllBots: false,
      grantedMemoryIds: undefined,
      grantedCompartmentIds: undefined,
    };
  }

  if (!rawCtx.spaceId && rawCtx.targetSpaceIds && rawCtx.targetSpaceIds.length === 1 && resolveStrict) {
    const targetId = rawCtx.targetSpaceIds[0]?.trim();
    const targetStrict = targetId ? (resolveStrict(targetId)?.trim() || null) : null;
    if (targetStrict) {
      return {
        ...rawCtx,
        spaceId: targetId,
        strictCompartmentId: targetStrict,
        allowCrossSpace: false,
        targetSpaceIds: undefined,
        callerMode: undefined,
        botId: null,
        includeAllBots: false,
        grantedMemoryIds: undefined,
        grantedCompartmentIds: undefined,
      };
    }
  }

  const strictSet = new Set<string>((listStrict?.() ?? []).map((c) => c.trim()).filter(Boolean));
  let filteredTargetSpaceIds = rawCtx.targetSpaceIds;
  let allowCrossSpace = rawCtx.allowCrossSpace;

  if (rawCtx.targetSpaceIds && rawCtx.targetSpaceIds.length > 0 && resolveStrict) {
    const kept: string[] = [];
    for (const sid of rawCtx.targetSpaceIds) {
      const trimmed = sid.trim();
      if (!trimmed) continue;
      const sc = resolveStrict(trimmed)?.trim() || null;
      if (sc) {
        strictSet.add(sc);
      } else {
        kept.push(trimmed);
      }
    }
    if (kept.length !== rawCtx.targetSpaceIds.length) {
      if (kept.length === 0) {
        allowCrossSpace = false;
        filteredTargetSpaceIds = undefined;
      } else {
        filteredTargetSpaceIds = kept;
      }
    }
  }

  if (strictSet.size === 0) return rawCtx;

  const mergedExcluded = new Set<string>(rawCtx.excludedCompartmentIds ?? []);
  for (const sc of strictSet) mergedExcluded.add(sc);
  const filteredGrantedCmps = rawCtx.grantedCompartmentIds?.filter((c) => !strictSet.has(c.trim()));

  return {
    ...rawCtx,
    allowCrossSpace,
    targetSpaceIds: filteredTargetSpaceIds,
    excludedCompartmentIds: [...mergedExcluded],
    grantedCompartmentIds: filteredGrantedCmps && filteredGrantedCmps.length > 0 ? filteredGrantedCmps : undefined,
  };
}

/**
 * Defense-in-depth batch read auditor for `MemoryProjectionStore` (extracted to keep `store.ts <= 600 LOC`).
 */
export function auditBatchMemoryReadInDb(
  db: DatabaseSync,
  nowMs: number,
  ctx: NormalizedAccessContext,
  operation: MemoryAccessOperation,
  layer: MemoryLayer,
  entries: readonly ProjectedMemoryEntry[],
): void {
  const log = (params: {
    targetMemoryId?: string | null;
    targetSpaceId?: string | null;
    targetCompartmentId?: string | null;
    crossSpace: boolean;
    allowed: boolean;
    resultCount: number;
  }): void => {
    if (ctx.actorId.startsWith("mcp_client:") && operation !== "mcp_memory_read" && operation !== "mcp_memory_propose") return;
    recordAccessLogEntry(
      db,
      nowMs,
      { actorId: ctx.actorId, operation, layer, callerSpaceId: ctx.spaceId, callerConversationId: ctx.conversationId, ...params },
      (convId, cmpId, ts) => linkExistingCheckpointCompartment(db, convId, cmpId, "read", ts, ctx.spaceId),
    );
  };

  const foreignEntries = entries.filter(
    (e) =>
      isForeignSpaceEntry(e, ctx.spaceId) ||
      isForeignBotEntry(e, ctx) ||
      (ctx.strictCompartmentId !== null && (e.compartmentId !== ctx.strictCompartmentId || e.scope !== "space")),
  );
  const localEntries = entries.filter((e) => !foreignEntries.includes(e));

  const unauthorizedForeign = foreignEntries.filter((e) => {
    if (ctx.strictCompartmentId !== null) return true;
    if (isEntryExplicitlyGranted(e, ctx.disclosure)) return false;
    if (isForeignBotEntry(e, ctx)) return true;
    return !ctx.allowCrossSpace;
  });

  if (unauthorizedForeign.length > 0) {
    const offender = unauthorizedForeign[0]!;
    log({
      targetMemoryId: offender.id,
      targetSpaceId: offender.spaceId ?? null,
      targetCompartmentId: offender.compartmentId,
      crossSpace: true,
      allowed: false,
      resultCount: 0,
    });
    throw new CrossSpaceMemoryAccessError({
      memoryId: offender.id,
      callerSpaceId: ctx.spaceId,
      targetSpaceId: offender.spaceId ?? null,
    });
  }

  if (ctx.allowCrossSpace || foreignEntries.length > 0) {
    if (foreignEntries.length > 0) {
      for (const foreign of foreignEntries) {
        log({
          targetMemoryId: foreign.id,
          targetSpaceId: foreign.spaceId ?? null,
          targetCompartmentId: foreign.compartmentId,
          crossSpace: true,
          allowed: true,
          resultCount: 1,
        });
      }
    } else {
      log({ crossSpace: true, allowed: true, resultCount: 0 });
    }
  }

  const localCmps = [...new Set(localEntries.map((e) => e.compartmentId))];
  if (localCmps.length === 0 && !ctx.allowCrossSpace) {
    log({ crossSpace: false, allowed: true, resultCount: 0 });
    return;
  }

  for (const cmp of localCmps) {
    const group = localEntries.filter((e) => e.compartmentId === cmp);
    log({
      targetSpaceId: group[0]?.spaceId ?? null,
      targetCompartmentId: cmp,
      crossSpace: false,
      allowed: true,
      resultCount: group.length,
    });
  }
}
