import type { Context, Hono } from "hono";
import { z } from "zod";
import {
  BackgroundCognitionBillingSourceSchema,
  BackgroundCognitionPromptStateSchema,
  BackgroundCognitionRouteModeSchema,
  CompartmentIdSchema,
  ConsolidationBudgetSchema,
  IdSchema,
  MemoryConflictCandidateStatusSchema,
  NonNegativeEpochMsSchema,
  SpaceIdSchema,
} from "../../../../packages/contracts/src/index.ts";
import { ConsolidationBatchError } from "../../../../packages/memory/src/index.ts";
import {
  resolveBackgroundCognitionBudgetStore,
  type BackgroundCognitionBudgetStore,
} from "../stores/background-cognition-budget.ts";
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
  Pick<RouteMemoryWikiDeps, "memoryStore" | "cognitionQueries"> & {
    backgroundCognitionBudgetStore?: BackgroundCognitionBudgetStore;
  };

const UpdateBackgroundBudgetBodySchema = z
  .object({
    enabled: z.boolean().optional(),
    paused: z.boolean().optional(),
    runSchedule: z.enum(["idle_auto", "on_demand_only"]).optional(),
    routeMode: BackgroundCognitionRouteModeSchema.optional(),
    dailyReminderLimitUsd: z.number().finite().positive().max(10_000).nullable().optional(),
    monthlyReminderLimitUsd: z.number().finite().positive().max(100_000).nullable().optional(),
    exemptMeteredRatioCapForSubscriptionOrLocal: z.boolean().optional(),
    billingSource: BackgroundCognitionBillingSourceSchema.optional(),
    promptState: BackgroundCognitionPromptStateSchema.optional(),
    lastThresholdInquiryAtMs: NonNegativeEpochMsSchema.nullable().optional(),
    allowSilentOverThresholdSpend: z.literal(false).optional(),
    action: z.enum(["update", "confirm_enable", "pause", "resume", "acknowledge_threshold"]).optional(),
  })
  .strict();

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
  const getBudgetStore = () => resolveBackgroundCognitionBudgetStore(deps);

  app.get("/api/memory/background-budget", (c) => {
    const auth = c.get("auth");
    if (!isUnrestrictedHuman(auth)) {
      return c.json({ error: "SovereignGateDenied: reading background budget policy requires unrestricted human authority" }, 403);
    }
    const budgetStore = getBudgetStore();
    return c.json({
      policy: budgetStore.getPolicy(),
      customized: budgetStore.hasCustomPolicy(),
      spend: budgetStore.getSpendSnapshot(deps.nowMs()),
      activeBackgroundTasks: budgetStore.getActiveTaskCount(),
    });
  });

  const handleUpdateBackgroundBudget = async (c: Context<{ Variables: DaemonVariables }>) => {
    const auth = c.get("auth");
    if (!isUnrestrictedHuman(auth)) {
      return c.json({ error: "SovereignGateDenied: updating background budget policy requires unrestricted human authority" }, 403);
    }
    const parsed = await parseJsonBody(c.req.raw, UpdateBackgroundBudgetBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const { action, ...patch } = parsed.data;
    const budgetStore = getBudgetStore();
    const now = deps.nowMs();
    try {
      let policy;
      if (action === "confirm_enable") {
        policy = budgetStore.confirmEnable(
          {
            runSchedule: patch.runSchedule,
            routeMode: patch.routeMode,
            billingSource: patch.billingSource,
            dailyReminderLimitUsd: patch.dailyReminderLimitUsd,
            monthlyReminderLimitUsd: patch.monthlyReminderLimitUsd,
            exemptMeteredRatioCapForSubscriptionOrLocal: patch.exemptMeteredRatioCapForSubscriptionOrLocal,
          },
          now,
        );
      } else if (action === "pause") {
        policy = budgetStore.pauseByUser(now);
      } else if (action === "resume") {
        policy = budgetStore.resumeByUser(now);
      } else if (action === "acknowledge_threshold") {
        policy = budgetStore.acknowledgeThresholdDecision(
          {
            pause: patch.paused === true,
            dailyReminderLimitUsd: patch.dailyReminderLimitUsd,
            monthlyReminderLimitUsd: patch.monthlyReminderLimitUsd,
          },
          now,
        );
      } else {
        policy = budgetStore.updatePolicy(patch, now);
      }
      return c.json({
        policy,
        customized: budgetStore.hasCustomPolicy(),
        spend: budgetStore.getSpendSnapshot(now),
      });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "InvalidBackgroundBudgetPolicy" }, 400);
    }
  };

  app.put("/api/memory/background-budget", handleUpdateBackgroundBudget);
  app.patch("/api/memory/background-budget", handleUpdateBackgroundBudget);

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

    const budgetStore = getBudgetStore();
    const hasCustomBudgetPolicy = budgetStore.hasCustomPolicy();
    let activeUserPolicy = hasCustomBudgetPolicy ? budgetStore.getPolicy() : null;
    let exemptFromMeteredRatioCap = Boolean(
      activeUserPolicy &&
        activeUserPolicy.exemptMeteredRatioCapForSubscriptionOrLocal === true &&
        (activeUserPolicy.billingSource === "subscription_harness" || activeUserPolicy.billingSource === "local_model"),
    );

    const legacyDailyCap = Math.min(
      100,
      Math.max(0.05, Number((deps.store.getSpendBudget().dailyLimitUsd * 0.05).toFixed(4))),
    );
    const resolveDailyCapDefault = (policy: typeof activeUserPolicy, exempt: boolean): number =>
      policy
        ? exempt
          ? Math.min(100, policy.dailyReminderLimitUsd ?? 100)
          : Math.min(100, Math.max(0.001, policy.dailyReminderLimitUsd ?? legacyDailyCap))
        : legacyDailyCap;

    let dailyCapDefault = resolveDailyCapDefault(activeUserPolicy, exemptFromMeteredRatioCap);
    const requestedMaxItems = body.budget?.maxItemsPerRun ?? 50;
    const hasExplicitBudgetCost =
      body.budget?.maxCostUsd !== undefined || body.budget?.costPerItemUsd !== undefined;
    const requestedCostPerItem = body.budget?.costPerItemUsd ?? 0;
    const requestedMaxCost =
      body.budget?.maxCostUsd ??
      (exemptFromMeteredRatioCap ? dailyCapDefault : Math.min(0.05, dailyCapDefault));

    if (activeUserPolicy) {
      // Local idle consolidation is strictly 0-LLM deterministic clustering; only evaluate non-zero
      // cost estimates when a caller explicitly specifies a budget cost override.
      const estimatedRunUsd = hasExplicitBudgetCost
        ? Number(Math.min(requestedMaxItems * (body.budget?.costPerItemUsd ?? 0.0005), requestedMaxCost).toFixed(6))
        : 0;
      const gate = budgetStore.evaluateBudgetGate({
        taskKind: "idle_consolidation",
        estimatedCostUsd: estimatedRunUsd,
        isManualOnDemand: true,
        nowMs: deps.nowMs(),
      });
      if (!gate.allowed) {
        return c.json({
          skipped: true,
          status: gate.status,
          requiresInquiry: gate.requiresInquiry,
          ...(gate.inquiryKind ? { inquiryKind: gate.inquiryKind } : {}),
          reason: gate.reason,
          policy: gate.policy,
          spend: gate.spend,
        });
      }
      activeUserPolicy = gate.policy;
      exemptFromMeteredRatioCap = gate.exemptFromMeteredRatioCap;
      dailyCapDefault = resolveDailyCapDefault(activeUserPolicy, exemptFromMeteredRatioCap);
    }

    const clampedDailyCap =
      body.budget?.dailyCostCapUsd !== undefined
        ? Math.min(body.budget.dailyCostCapUsd, dailyCapDefault)
        : dailyCapDefault;
    const effectiveMaxCost = Math.min(
      body.budget?.maxCostUsd ??
        (exemptFromMeteredRatioCap ? dailyCapDefault : Math.min(0.05, dailyCapDefault)),
      clampedDailyCap,
    );
    const budget = ConsolidationBudgetSchema.parse({
      maxCostUsd: effectiveMaxCost,
      dailyCostCapUsd: clampedDailyCap,
      maxItemsPerRun: requestedMaxItems,
      costPerItemUsd: requestedCostPerItem,
      ...(body.budget?.summaryMinLength !== undefined ? { summaryMinLength: body.budget.summaryMinLength } : {}),
      ...(body.budget?.nearDuplicateThreshold !== undefined
        ? { nearDuplicateThreshold: body.budget.nearDuplicateThreshold }
        : {}),
    });

    const lease = budgetStore.beginBackgroundTask("idle_consolidation", undefined, {
      spaceId: effectiveSpaceId ?? null,
      compartmentId: effectiveCompartmentId ?? null,
    });
    try {
      if (lease.signal.aborted) {
        return c.json({
          skipped: true,
          status: "aborted",
          requiresInquiry: false,
          reason: "Foreground activity preempted idle consolidation",
        });
      }
      const excl = collectLiveMemoryExclusions(deps);
      const result = deps.memoryStore.runIdleConsolidation({
        spaceId: effectiveSpaceId,
        compartmentId: effectiveCompartmentId,
        excludedCompartmentIds: excl.excludedCompartmentIds,
        excludedBotIds: excl.excludedBotIds,
        budget,
      });
      // DEF-06: Local deterministic consolidation is 0-LLM; ALWAYS record costUsd = 0 so synthetic
      // item weights never consume the user's paid budget or trigger false threshold pauses.
      budgetStore.recordSpend({
        taskKind: "idle_consolidation",
        billingSource: activeUserPolicy ? activeUserPolicy.billingSource : "none",
        costUsd: 0,
        requestId: result.batch.batchId,
        spaceId: effectiveSpaceId ?? null,
        compartmentId: effectiveCompartmentId ?? null,
        nowMs: deps.nowMs(),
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
    } finally {
      lease.finish();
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
