import type { Hono } from "hono";
import { z } from "zod";
import {
  CompartmentIdSchema,
  ConsolidationBudgetSchema,
  IdSchema,
  MemoryConflictCandidateStatusSchema,
  SpaceIdSchema,
} from "../../../../packages/contracts/src/index.ts";
import { ConsolidationBatchError } from "../../../../packages/memory/src/index.ts";
import { resolveCognitionQueries } from "../stores/cognition-queries.ts";
import {
  canAccessCompartment,
  isReservedCompartmentId,
  isUnrestrictedHuman,
  parseJsonBody,
  resolveAuthorizedSpaceId,
} from "./helpers.ts";
import { isBotCompartmentShredded, isCompartmentShreddedAnywhere, isSpaceCompartmentShredded } from "../runtime/basis.ts";
import { collectLiveMemoryExclusions } from "../runtime/bot-turn.ts";
import { markSharedSpaceResponse, PRE_REDACTED_SENTINEL_SPACE_ID, redactBySpaceScope } from "../security/shared-space-policy.ts";
import type { AuthSecurityDeps, DaemonVariables, RouteMemoryWikiDeps, RouteStorageCoreDeps } from "../types.ts";

type MemoryConsolidationRouteDeps = Pick<RouteStorageCoreDeps, "kernel" | "store" | "nowMs"> &
  Pick<AuthSecurityDeps, "getRedactorForAuth" | "getRedactorForSpace"> &
  Pick<RouteMemoryWikiDeps, "memoryStore" | "cognitionQueries">;

const ConsolidateBodySchema = z
  .object({
    spaceId: SpaceIdSchema.optional(),
    compartmentId: CompartmentIdSchema.optional(),
    budget: ConsolidationBudgetSchema.partial().optional(),
  })
  .strict();

const ResolveConflictBodySchema = z
  .object({
    status: z.enum(["resolved", "dismissed"]),
  })
  .strict();

/**
 * Registers v0.3 idle memory consolidation & conflict routes (`F-02.07`) BEFORE parameterized `/api/memory/:id`
 * so static paths (`/api/memory/conflicts`, `/api/memory/consolidate`) never shadow `:id`.
 */
export function registerMemoryConsolidationRoutes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: MemoryConsolidationRouteDeps,
): void {
  app.post("/api/memory/consolidate", async (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: memory consolidation requires human authority" }, 403);
    }
    const parsed = await parseJsonBody(c.req.raw, ConsolidateBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const body = parsed.data;
    if (body.compartmentId && isReservedCompartmentId(body.compartmentId)) {
      return c.json({ error: "ReservedCompartmentId" }, 403);
    }

    let effectiveSpaceId: string | undefined = body.spaceId;
    let effectiveCompartmentId: string | undefined = body.compartmentId;
    if (!isUnrestrictedHuman(auth)) {
      const scope = resolveAuthorizedSpaceId(auth, body.spaceId);
      if (!scope.ok) return c.json({ error: scope.error }, scope.status);
      if (!scope.spaceId) return c.json({ error: "SovereignGateDenied: scoped principal lacks bound spaceId" }, 403);
      const space = deps.store.getSpace(scope.spaceId);
      if (!space) return c.json({ error: "SpaceNotFound" }, 404);
      if (isSpaceCompartmentShredded(deps, space)) {
        return c.json({ error: `CompartmentShredded: space '${space.id}' was crypto-shredded` }, 410);
      }
      if (body.compartmentId && body.compartmentId !== space.compartmentId) {
        return c.json({ error: "CompartmentMismatch: compartmentId does not match authorized space" }, 403);
      }
      effectiveSpaceId = space.id;
      effectiveCompartmentId = space.compartmentId;
    } else if (body.spaceId) {
      const space = deps.store.getSpace(body.spaceId);
      if (!space) return c.json({ error: "SpaceNotFound" }, 404);
      if (isSpaceCompartmentShredded(deps, space)) {
        return c.json({ error: `CompartmentShredded: space '${space.id}' was crypto-shredded` }, 410);
      }
      effectiveCompartmentId = body.compartmentId ?? space.compartmentId;
    }
    if (!effectiveSpaceId && effectiveCompartmentId) {
      effectiveSpaceId = deps.store.getSpaceByCompartment(effectiveCompartmentId)?.id;
    }
    if (effectiveCompartmentId && isCompartmentShreddedAnywhere(deps, effectiveCompartmentId)) {
      return c.json({ error: `CompartmentShredded: compartment '${effectiveCompartmentId}' was crypto-shredded` }, 410);
    }
    markSharedSpaceResponse(c, deps, effectiveSpaceId);

    const dailyCapDefault = Math.min(
      100,
      Math.max(0.05, Number((deps.store.getSpendBudget().dailyLimitUsd * 0.05).toFixed(4))),
    );
    const budget = ConsolidationBudgetSchema.parse({
      maxCostUsd: body.budget?.maxCostUsd ?? Math.min(0.05, dailyCapDefault),
      dailyCostCapUsd: body.budget?.dailyCostCapUsd ?? dailyCapDefault,
      maxItemsPerRun: body.budget?.maxItemsPerRun ?? 50,
      ...(body.budget?.costPerItemUsd !== undefined ? { costPerItemUsd: body.budget.costPerItemUsd } : {}),
      ...(body.budget?.summaryMinLength !== undefined ? { summaryMinLength: body.budget.summaryMinLength } : {}),
      ...(body.budget?.nearDuplicateThreshold !== undefined
        ? { nearDuplicateThreshold: body.budget.nearDuplicateThreshold }
        : {}),
    });

    try {
      const excl = collectLiveMemoryExclusions(deps);
      const result = deps.memoryStore.runIdleConsolidation({
        spaceId: effectiveSpaceId,
        compartmentId: effectiveCompartmentId,
        excludedCompartmentIds: excl.excludedCompartmentIds,
        excludedBotIds: excl.excludedBotIds,
        budget,
      });
      deps.store.emitEvent({
        type: "memory.consolidated",
        spaceId: effectiveSpaceId ?? null,
        entityId: result.batch.batchId,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: {
          summarizedCount: result.batch.summarizedCount,
          mergedClusterCount: result.batch.mergedClusterCount,
          conflictCandidateCount: result.batch.conflictCandidateCount,
          stoppedReason: result.batch.stoppedReason,
        },
      });
      if (!effectiveSpaceId && isUnrestrictedHuman(auth)) {
        c.set("sharedSpaceId", PRE_REDACTED_SENTINEL_SPACE_ID);
        return c.json({
          ...result,
          conflictCandidates: result.conflictCandidates.map((cf) =>
            redactBySpaceScope(deps, auth, cf, cf.spaceId ?? deps.store.getSpaceByCompartment(cf.compartmentId)?.id),
          ),
        });
      }
      return c.json(result);
    } catch (err) {
      if (err instanceof ConsolidationBatchError) return c.json({ error: err.message }, 409);
      return c.json({ error: err instanceof Error ? err.message : "ConsolidationFailed" }, 400);
    }
  });

  app.post("/api/memory/consolidate/:batchId/undo", (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: undoing consolidation requires human authority" }, 403);
    }
    const batchId = c.req.param("batchId");
    if (!IdSchema.safeParse(batchId).success) {
      return c.json({ error: "InvalidBatchId" }, 400);
    }
    const batch = deps.memoryStore.listConsolidationBatches({ limit: 200 }).find((b) => b.batchId === batchId);
    if (!batch) {
      return c.json({ error: `ConsolidationBatchNotFound: '${batchId}'` }, 404);
    }
    if (!isUnrestrictedHuman(auth)) {
      if (!batch.compartmentId || !canAccessCompartment(auth, deps.store, batch.compartmentId)) {
        return c.json({ error: "CrossSpaceAccessDenied: principal cannot undo this consolidation batch" }, 403);
      }
    }
    if (batch.compartmentId && isCompartmentShreddedAnywhere(deps, batch.compartmentId)) {
      return c.json({ error: `CompartmentShredded: compartment '${batch.compartmentId}' was crypto-shredded` }, 410);
    }
    try {
      const excl = collectLiveMemoryExclusions(deps);
      const undone = deps.memoryStore.undoConsolidationBatch(batchId, {
        excludedCompartmentIds: excl.excludedCompartmentIds,
        excludedBotIds: excl.excludedBotIds,
      });
      deps.store.emitEvent({
        type: "memory.consolidation_undone",
        spaceId: batch.compartmentId ? (deps.store.getSpaceByCompartment(batch.compartmentId)?.id ?? null) : null,
        entityId: batchId,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: { restoredCount: undone.restoredEntryIds.length, removedCount: undone.removedEntryIds.length },
      });
      return c.json(undone);
    } catch (err) {
      if (err instanceof ConsolidationBatchError) {
        const status = err.message.includes("does not exist")
          ? 404
          : err.message.includes("shredded or pending shred")
            ? 410
            : 409;
        return c.json({ error: err.message }, status);
      }
      return c.json({ error: err instanceof Error ? err.message : "UndoConsolidationFailed" }, 400);
    }
  });

  app.get("/api/memory/conflicts", (c) => {
    const auth = c.get("auth");
    const rawSpaceId = c.req.query("spaceId");
    const rawStatus = c.req.query("status");
    const status = rawStatus ? MemoryConflictCandidateStatusSchema.safeParse(rawStatus) : null;
    if (status && !status.success) return c.json({ error: "InvalidConflictStatus" }, 400);

    let filterSpaceId: string | undefined;
    if (isUnrestrictedHuman(auth)) {
      filterSpaceId = rawSpaceId || undefined;
    } else {
      const scope = resolveAuthorizedSpaceId(auth, rawSpaceId || undefined);
      if (!scope.ok) return c.json({ error: scope.error }, scope.status);
      if (!scope.spaceId) return c.json({ conflicts: [] });
      filterSpaceId = scope.spaceId;
    }

    const excl = collectLiveMemoryExclusions(deps);
    const exclCmps = new Set(excl.excludedCompartmentIds ?? []);
    const exclBots = new Set(excl.excludedBotIds ?? []);
    const cogQueries = resolveCognitionQueries(deps);
    const conflicts = deps.memoryStore
      .listConflictCandidates({
        spaceId: filterSpaceId,
        status: status?.success ? status.data : undefined,
      })
      .filter((item) => {
        if (exclCmps.has(item.compartmentId)) return false;
        const a = cogQueries.getMemoryEntryRaw(item.entryAId);
        const b = cogQueries.getMemoryEntryRaw(item.entryBId);
        if (!a || !b) return false;
        if (exclBots.size === 0) return true;
        return !(a.botId && exclBots.has(a.botId)) && !(b.botId && exclBots.has(b.botId));
      });
    if (!filterSpaceId && isUnrestrictedHuman(auth)) {
      c.set("sharedSpaceId", PRE_REDACTED_SENTINEL_SPACE_ID);
      return c.json({
        conflicts: conflicts.map((cf) =>
          redactBySpaceScope(deps, auth, cf, cf.spaceId ?? deps.store.getSpaceByCompartment(cf.compartmentId)?.id),
        ),
      });
    }
    return c.json({ conflicts });
  });

  app.post("/api/memory/conflicts/:candidateId/resolve", async (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: resolving memory conflicts requires human authority" }, 403);
    }
    const candidateId = c.req.param("candidateId");
    if (!IdSchema.safeParse(candidateId).success) return c.json({ error: "InvalidConflictCandidateId" }, 400);
    const parsed = await parseJsonBody(c.req.raw, ResolveConflictBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);

    const existing = deps.memoryStore.listConflictCandidates().find((item) => item.id === candidateId);
    if (!existing) return c.json({ error: "ConflictCandidateNotFound" }, 404);
    if (!canAccessCompartment(auth, deps.store, existing.compartmentId)) {
      return c.json({ error: "CrossSpaceAccessDenied" }, 403);
    }
    if (isCompartmentShreddedAnywhere(deps, existing.compartmentId)) {
      return c.json({ error: `CompartmentShredded: compartment '${existing.compartmentId}' was crypto-shredded` }, 410);
    }
    const excl = collectLiveMemoryExclusions(deps);
    const exclCmps = new Set(excl.excludedCompartmentIds ?? []);
    const exclBots = new Set(excl.excludedBotIds ?? []);
    if (exclCmps.has(existing.compartmentId)) {
      return c.json({ error: `CompartmentShredded: compartment '${existing.compartmentId}' was crypto-shredded` }, 410);
    }
    const cogQueries = resolveCognitionQueries(deps);
    for (const entryId of [existing.entryAId, existing.entryBId]) {
      const entry = cogQueries.getMemoryEntryRaw(entryId);
      if (!entry) {
        if (isCompartmentShreddedAnywhere(deps, existing.compartmentId) || exclCmps.has(existing.compartmentId)) {
          return c.json({ error: `CompartmentShredded: compartment '${existing.compartmentId}' was crypto-shredded` }, 410);
        }
        return c.json({ error: "ConflictCandidateNotFound" }, 404);
      }
      if (isCompartmentShreddedAnywhere(deps, entry.compartmentId) || exclCmps.has(entry.compartmentId)) {
        return c.json({ error: `CompartmentShredded: compartment '${entry.compartmentId}' was crypto-shredded` }, 410);
      }
      if (entry.botId) {
        const bot = deps.store.bots.getBot(entry.botId);
        if (!bot || isBotCompartmentShredded(deps, bot) || exclBots.has(entry.botId)) {
          return c.json(
            { error: `CompartmentShredded: bot '${entry.botId}' was crypto-shredded or pending shred` },
            410,
          );
        }
      }
    }
    const resolved = deps.memoryStore.resolveConflictCandidate(candidateId, parsed.data.status);
    if (!resolved) return c.json({ error: "ConflictCandidateNotFound" }, 404);
    return c.json({ conflict: resolved });
  });
}
