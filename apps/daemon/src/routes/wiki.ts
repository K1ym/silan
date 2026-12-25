import type { Context, Hono } from "hono";
import { z } from "zod";
import {
  BackgroundCognitionHarnessSecuritySpecSchema,
  HybridMemorySearchInputSchema,
  IdSchema,
  MemCellDistillInputSchema,
  PERSONAL_KNOWLEDGE_COMPARTMENT_ID,
  PERSONAL_KNOWLEDGE_SPACE_ID,
  WikiCompileInputSchema,
  WikiPageStatusSchema,
  type HybridMemoryRoutePort,
  type WikiNoteStoragePort,
} from "../../../../packages/contracts/src/index.ts";
import { NoteNotFoundError } from "../../../../packages/notes/src/index.ts";
import { isCompartmentShreddedAnywhere, isSpaceCompartmentShredded } from "../runtime/basis.ts";
import { resolveMemoryReadAccess } from "../runtime/bot-turn.ts";
import { getScannerForAuth } from "../runtime/tools.ts";
import {
  enforceSharedSpacePolicy,
  getSharedSpaceStrictCompartment,
  listSharedSpaceCompartmentIds,
  markSharedSpaceResponse,
} from "../security/shared-space-policy.ts";
import { collectWikiExclusions, filterVisibleMarginNotes } from "../services/memory-wiki.ts";
import { resolveBackgroundCognitionBudgetStore } from "../stores/background-cognition-budget.ts";
import { resolveCognitionQueries } from "../stores/cognition-queries.ts";
import type {
  AuthSecurityDeps,
  DaemonVariables,
  RouteMemoryWikiDeps,
  RouteNotesDeps,
  RouteStorageCoreDeps,
} from "../types.ts";

type WikiRouteDeps = Pick<RouteStorageCoreDeps, "kernel" | "store" | "nowMs"> &
  Pick<AuthSecurityDeps, "scanner" | "getScannerForSpace"> &
  Pick<
    RouteMemoryWikiDeps,
    | "memoryStore"
    | "cognitionQueries"
    | "commitmentStore"
    | "marginNoteStore"
    | "backgroundCognitionBudgetStore"
    | "backgroundCognitionPort"
  > &
  Pick<RouteNotesDeps, "noteStore">;

const WikiCompileRequestBodySchema = WikiCompileInputSchema.extend({
  useUserBudgetPolicy: z.boolean().optional(),
  harnessSecurity: BackgroundCognitionHarnessSecuritySpecSchema.optional(),
}).strict();
import {
  canAccessCompartment,
  deriveActorId,
  isReservedCompartmentId,
  isUnrestrictedHuman,
  parseJsonBody,
  resolveAuthorizedSpaceId,
} from "./helpers.ts";

function resolveWikiSpaceQuery(c: Context<{ Variables: DaemonVariables }>, deps: WikiRouteDeps, rawSpaceId?: string) {
  const auth = c.get("auth");
  let effectiveSpaceId: string | undefined = rawSpaceId;
  let effectiveCompartmentId: string | undefined;

  if (!isUnrestrictedHuman(auth)) {
    const scope = resolveAuthorizedSpaceId(auth, rawSpaceId);
    if (!scope.ok) return { ok: false as const, res: c.json({ error: scope.error }, scope.status) };
    if (!scope.spaceId) return { ok: true as const, empty: true as const };
    effectiveSpaceId = scope.spaceId;
  }
  if (effectiveSpaceId === PERSONAL_KNOWLEDGE_SPACE_ID) {
    if (isCompartmentShreddedAnywhere(deps, PERSONAL_KNOWLEDGE_COMPARTMENT_ID)) {
      return { ok: false as const, res: c.json({ error: `CompartmentShredded: compartment '${PERSONAL_KNOWLEDGE_COMPARTMENT_ID}' was crypto-shredded` }, 410) };
    }
    effectiveCompartmentId = PERSONAL_KNOWLEDGE_COMPARTMENT_ID;
  } else if (effectiveSpaceId) {
    const sp = deps.store.getSpace(effectiveSpaceId);
    if (!sp) return { ok: false as const, res: c.json({ error: "SpaceNotFound" }, 404) };
    if (isSpaceCompartmentShredded(deps, sp)) {
      return { ok: false as const, res: c.json({ error: `CompartmentShredded: space '${sp.id}' was crypto-shredded` }, 410) };
    }
    effectiveCompartmentId = sp.compartmentId;
    markSharedSpaceResponse(c, deps, sp.id);
  }
  return { ok: true as const, empty: false as const, effectiveSpaceId, effectiveCompartmentId };
}

/** Registers Personal Wiki routes (`/api/wiki/pages`, `backlinks`, `lint`, `compile`, `undo-batch/:batchId`). */
export function registerWikiRoutes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: WikiRouteDeps,
  ports: { wikiStorage: WikiNoteStoragePort },
): void {
  app.get("/api/wiki/pages", (c) => {
    const rawQuery = c.req.query("q")?.trim() || undefined;
    if (rawQuery && rawQuery.length > 200) return c.json({ error: "QueryTooLong: max 200 chars" }, 400);
    const rawStatus = c.req.query("status") || undefined;
    const statusParsed = rawStatus ? WikiPageStatusSchema.safeParse(rawStatus) : null;
    if (statusParsed && !statusParsed.success) return c.json({ error: "InvalidWikiPageStatus" }, 400);

    const resolved = resolveWikiSpaceQuery(c, deps, c.req.query("spaceId") || undefined);
    if (!resolved.ok) return resolved.res;
    if (resolved.empty) return c.json({ pages: [] });

    const { excludedCompartmentIds } = collectWikiExclusions(deps, { allowSharedSpaceId: resolved.effectiveSpaceId ?? null });
    const pages = ports.wikiStorage.listWikiPages({
      compartmentId: resolved.effectiveCompartmentId,
      spaceId: resolved.effectiveSpaceId,
      status: statusParsed?.success ? statusParsed.data : undefined,
      query: rawQuery,
      excludedCompartmentIds,
    });
    return c.json({ pages });
  });

  app.get("/api/margin-notes", (c) => {
    const auth = c.get("auth");
    const rawSpaceId = c.req.query("spaceId") || undefined;
    const filter = {
      noteId: c.req.query("noteId") || undefined,
      sectionId: c.req.query("sectionId") || undefined,
      blockId: c.req.query("blockId") || undefined,
      includeClosed: c.req.query("includeClosed") === "true",
    };

    if (rawSpaceId === PERSONAL_KNOWLEDGE_SPACE_ID) {
      if (!isUnrestrictedHuman(auth)) return c.json({ error: "SovereignGateDenied: personal margin notes require unrestricted human authority" }, 403);
      if (isCompartmentShreddedAnywhere(deps, PERSONAL_KNOWLEDGE_COMPARTMENT_ID)) {
        return c.json({ error: `CompartmentShredded: compartment '${PERSONAL_KNOWLEDGE_COMPARTMENT_ID}' was crypto-shredded` }, 410);
      }
      return c.json({
        marginNotes: filterVisibleMarginNotes(deps, deps.marginNoteStore.listMarginNotes({ ...filter, spaceId: PERSONAL_KNOWLEDGE_SPACE_ID })),
      });
    }

    if (rawSpaceId) {
      const scope = resolveAuthorizedSpaceId(auth, rawSpaceId);
      if (!scope.ok) return c.json({ error: scope.error }, scope.status);
      const sp = deps.store.getSpace(rawSpaceId);
      if (!sp) return c.json({ error: "SpaceNotFound" }, 404);
      if (isSpaceCompartmentShredded(deps, sp)) return c.json({ error: `CompartmentShredded: space '${sp.id}' was crypto-shredded` }, 410);
      markSharedSpaceResponse(c, deps, sp.id);
      return c.json({
        marginNotes: filterVisibleMarginNotes(deps, deps.marginNoteStore.listMarginNotes({ ...filter, spaceId: sp.id }), { allowSpaceId: sp.id }),
      });
    }

    if (!isUnrestrictedHuman(auth)) {
      const scope = resolveAuthorizedSpaceId(auth, undefined);
      if (!scope.ok) return c.json({ error: scope.error }, scope.status);
      if (!scope.spaceId) return c.json({ marginNotes: [] });
      const sp = deps.store.getSpace(scope.spaceId);
      if (!sp) return c.json({ error: "SpaceNotFound" }, 404);
      if (isSpaceCompartmentShredded(deps, sp)) return c.json({ error: `CompartmentShredded: space '${sp.id}' was crypto-shredded` }, 410);
      markSharedSpaceResponse(c, deps, sp.id);
      return c.json({
        marginNotes: filterVisibleMarginNotes(deps, deps.marginNoteStore.listMarginNotes({ ...filter, spaceId: sp.id }), { allowSpaceId: sp.id }),
      });
    }

    return c.json({ marginNotes: filterVisibleMarginNotes(deps, deps.marginNoteStore.listMarginNotes(filter)) });
  });

  app.get("/api/wiki/pages/:id/backlinks", (c) => {
    const auth = c.get("auth");
    const idParsed = IdSchema.safeParse(c.req.param("id"));
    if (!idParsed.success) return c.json({ error: "InvalidNoteId" }, 400);
    const note = deps.noteStore.getNote(idParsed.data);
    if (!note) return c.json({ error: "NoteNotFound" }, 404);

    if (note.spaceId === PERSONAL_KNOWLEDGE_SPACE_ID) {
      if (!isUnrestrictedHuman(auth)) return c.json({ error: "SovereignGateDenied: personal wiki backlinks require unrestricted human authority" }, 403);
    } else {
      const scope = resolveAuthorizedSpaceId(auth, note.spaceId);
      if (!scope.ok) return c.json({ error: scope.error }, scope.status);
      const sp = deps.store.getSpace(note.spaceId);
      if (sp && isSpaceCompartmentShredded(deps, sp)) {
        return c.json({ error: `CompartmentShredded: compartment '${sp.compartmentId}' was crypto-shredded` }, 410);
      }
      markSharedSpaceResponse(c, deps, note.spaceId);
    }
    if (isCompartmentShreddedAnywhere(deps, note.compartmentId)) {
      return c.json({ error: `CompartmentShredded: compartment '${note.compartmentId}' was crypto-shredded` }, 410);
    }

    const isSharedTarget = getSharedSpaceStrictCompartment(deps, note.spaceId) !== null;
    const { excludedCompartmentIds } = collectWikiExclusions(deps, { allowSharedSpaceId: isSharedTarget ? note.spaceId : null });
    const raw = ports.wikiStorage.listBacklinks(idParsed.data, { excludedCompartmentIds });
    if (isSharedTarget || !isUnrestrictedHuman(auth)) {
      const cmp = note.compartmentId;
      return c.json({
        noteId: raw.noteId,
        incoming: raw.incoming.filter((l) => l.srcCompartmentId === cmp),
        outgoing: raw.outgoing.filter((l) => l.dstCompartmentId === null || l.dstCompartmentId === cmp),
        unresolvedTargets: raw.unresolvedTargets,
      });
    }
    return c.json(raw);
  });

  app.get("/api/wiki/lint", (c) => {
    const resolved = resolveWikiSpaceQuery(c, deps, c.req.query("spaceId") || undefined);
    if (!resolved.ok) return resolved.res;
    if (resolved.empty) {
      return c.json({ scannedPages: 0, totalLinks: 0, unresolvedCount: 0, orphanCount: 0, brokenSourceRefCount: 0, issues: [] });
    }
    const { excludedCompartmentIds } = collectWikiExclusions(deps, { allowSharedSpaceId: resolved.effectiveSpaceId ?? null });
    return c.json(
      resolveCognitionQueries(deps).lintPersonalWiki(ports.wikiStorage, {
        compartmentId: resolved.effectiveCompartmentId,
        spaceId: resolved.effectiveSpaceId,
        excludedCompartmentIds,
      }),
    );
  });

  app.post("/api/wiki/compile", async (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) return c.json({ error: "SovereignGateDenied: wiki compilation requires human authority" }, 403);

    let rawBody: unknown = {};
    const rawText = await c.req.raw.text();
    if (rawText.trim().length > 0) {
      try { rawBody = JSON.parse(rawText); } catch { return c.json({ error: "InvalidJsonBody" }, 400); }
    }
    const parsed = WikiCompileRequestBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return c.json({ error: `ValidationError: ${issue?.path.join(".") || "body"} ${issue?.message ?? "invalid"}` }, 400);
    }
    const { useUserBudgetPolicy: requestedUserBudget, ...body } = parsed.data;
    if (body.compartmentId && isReservedCompartmentId(body.compartmentId)) return c.json({ error: "ReservedCompartmentId" }, 403);

    let effectiveSpaceId: string | undefined = body.spaceId;
    let effectiveCompartmentId: string | undefined = body.compartmentId;
    if (!isUnrestrictedHuman(auth)) {
      const scope = resolveAuthorizedSpaceId(auth, body.spaceId);
      if (!scope.ok) return c.json({ error: scope.error }, scope.status);
      if (!scope.spaceId) return c.json({ error: "SovereignGateDenied: scoped principal lacks bound spaceId" }, 403);
      const sp = deps.store.getSpace(scope.spaceId);
      if (!sp) return c.json({ error: "SpaceNotFound" }, 404);
      if (isSpaceCompartmentShredded(deps, sp)) return c.json({ error: `CompartmentShredded: space '${sp.id}' was crypto-shredded` }, 410);
      if (sp.lifecycleState === "archived" || sp.status === "dropped") return c.json({ error: `SpaceArchived: wake space '${sp.id}' first` }, 409);
      if (body.compartmentId && body.compartmentId !== sp.compartmentId) {
        return c.json({ error: "CompartmentMismatch: compartmentId does not match authorized space" }, 403);
      }
      effectiveSpaceId = sp.id;
      effectiveCompartmentId = sp.compartmentId;
    } else if (body.spaceId === PERSONAL_KNOWLEDGE_SPACE_ID) {
      if (body.compartmentId && body.compartmentId !== PERSONAL_KNOWLEDGE_COMPARTMENT_ID) {
        return c.json({ error: "CompartmentMismatch: personal wiki space requires cmp_personal compartment" }, 403);
      }
      effectiveCompartmentId = PERSONAL_KNOWLEDGE_COMPARTMENT_ID;
    } else if (body.spaceId) {
      const sp = deps.store.getSpace(body.spaceId);
      if (!sp) return c.json({ error: "SpaceNotFound" }, 404);
      if (isSpaceCompartmentShredded(deps, sp)) return c.json({ error: `CompartmentShredded: space '${sp.id}' was crypto-shredded` }, 410);
      if (sp.lifecycleState === "archived" || sp.status === "dropped") return c.json({ error: `SpaceArchived: wake space '${sp.id}' first` }, 409);
      if (body.compartmentId && body.compartmentId !== sp.compartmentId) {
        return c.json({ error: "CompartmentMismatch: compartmentId does not match target space" }, 403);
      }
      effectiveCompartmentId = sp.compartmentId;
    } else if (effectiveCompartmentId) {
      const ownerSp = deps.store.getSpaceByCompartment(effectiveCompartmentId);
      if (ownerSp) {
        if (isSpaceCompartmentShredded(deps, ownerSp)) return c.json({ error: `CompartmentShredded: space '${ownerSp.id}' was crypto-shredded` }, 410);
        if (ownerSp.lifecycleState === "archived" || ownerSp.status === "dropped") return c.json({ error: `SpaceArchived: wake space '${ownerSp.id}' first` }, 409);
        effectiveSpaceId = ownerSp.id;
      }
    }
    const shredCheckCmp = effectiveCompartmentId ?? PERSONAL_KNOWLEDGE_COMPARTMENT_ID;
    if (isCompartmentShreddedAnywhere(deps, shredCheckCmp)) {
      return c.json({ error: `CompartmentShredded: compartment '${shredCheckCmp}' was crypto-shredded` }, 410);
    }
    markSharedSpaceResponse(c, deps, effectiveSpaceId);
    const exclusions = collectWikiExclusions(deps, { allowSharedSpaceId: effectiveSpaceId ?? null });

    try {
      const budgetStore = resolveBackgroundCognitionBudgetStore(deps);
      const useUserBudgetPolicy =
        budgetStore.hasCustomPolicy() ||
        requestedUserBudget === true ||
        c.req.query("useUserBudgetPolicy") === "true";

      if (useUserBudgetPolicy) {
        const policy = budgetStore.getPolicy();
        const spend = budgetStore.getSpendSnapshot(deps.nowMs());
        const lease = budgetStore.beginBackgroundTask("wiki_compile", undefined, {
          spaceId: effectiveSpaceId ?? null,
          compartmentId: shredCheckCmp,
        });
        const signal = AbortSignal.any([lease.signal, c.req.raw.signal]);
        const requestedHarnessSecurity = parsed.data.harnessSecurity;
        let compiled;
        try {
          compiled = await resolveCognitionQueries(deps).compilePersonalWikiWithBudget(
            {
              noteStore: deps.noteStore,
              marginNoteStore: deps.marginNoteStore,
              wikiStorage: ports.wikiStorage,
              defaultDailyBudgetUsd: deps.store.getSpendBudget().dailyLimitUsd,
              excludedCompartmentIds: exclusions.excludedCompartmentIds,
              excludedBotIds: exclusions.excludedBotIds,
              strictCompartmentIds: listSharedSpaceCompartmentIds(deps),
              budgetPolicy: policy,
              dailySpendUsd: spend.dailySpentUsd,
              monthlySpendUsd: spend.monthlySpentUsd,
              isManualOnDemand: true,
              evaluateBudgetGate: (gateReq) => budgetStore.evaluateBudgetGate(gateReq),
              inferencePort: deps.backgroundCognitionPort,
              ...(requestedHarnessSecurity ? { harnessSecurity: requestedHarnessSecurity } : {}),
              signal,
              nowMs: deps.nowMs,
            },
            { ...body, spaceId: effectiveSpaceId, compartmentId: effectiveCompartmentId },
          );
        } finally {
          lease.finish();
        }
        const { result } = compiled;
        // R1-M4: Avoid double-counting inference spend already recorded by ControlledBackgroundCognitionPort.
        const inferenceSpend =
          compiled.inferenceResult?.status === "completed"
            ? (compiled.inferenceResult.usage?.estimatedCostUsd ?? 0)
            : 0;
        const incrementalSpend = Number(Math.max(0, result.batch.estimatedCostUsd - inferenceSpend).toFixed(6));
        if (incrementalSpend > 0) {
          budgetStore.recordSpend({
            taskKind: "wiki_compile",
            billingSource: policy.billingSource,
            costUsd: incrementalSpend,
            requestId: result.batch.batchId,
            spaceId: effectiveSpaceId ?? null,
            compartmentId: shredCheckCmp,
            nowMs: deps.nowMs(),
          });
        }
        deps.store.emitEvent({
          type: "memory.consolidated", spaceId: effectiveSpaceId ?? null, entityId: result.batch.batchId,
          authorityEpoch: deps.kernel.getAuthorityEpoch(),
          payload: {
            kind: "personal_wiki_compile", createdNoteCount: result.batch.createdNoteIds.length,
            updatedNoteCount: result.batch.updatedNoteIds.length, marginNoteCount: result.batch.createdMarginNoteIds.length,
            stoppedReason: result.batch.stoppedReason, budgetStatus: compiled.budgetStatus,
          },
        });
        return c.json({
          batch: result.batch,
          lint: result.lint,
          budgetStatus: compiled.budgetStatus,
          exemptFromMeteredRatioCap: compiled.exemptFromMeteredRatioCap,
          reason: compiled.reason,
          ...(compiled.inferenceResult ? { inferenceResult: compiled.inferenceResult } : {}),
        });
      }

      const result = await resolveCognitionQueries(deps).compilePersonalWiki(
        {
          noteStore: deps.noteStore,
          marginNoteStore: deps.marginNoteStore,
          wikiStorage: ports.wikiStorage,
          defaultDailyBudgetUsd: deps.store.getSpendBudget().dailyLimitUsd,
          excludedCompartmentIds: exclusions.excludedCompartmentIds,
          excludedBotIds: exclusions.excludedBotIds,
          strictCompartmentIds: listSharedSpaceCompartmentIds(deps),
          nowMs: deps.nowMs,
        },
        { ...body, spaceId: effectiveSpaceId, compartmentId: effectiveCompartmentId },
      );
      deps.store.emitEvent({
        type: "memory.consolidated", spaceId: effectiveSpaceId ?? null, entityId: result.batch.batchId,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: {
          kind: "personal_wiki_compile", createdNoteCount: result.batch.createdNoteIds.length,
          updatedNoteCount: result.batch.updatedNoteIds.length, marginNoteCount: result.batch.createdMarginNoteIds.length,
          stoppedReason: result.batch.stoppedReason,
        },
      });
      return c.json({ batch: result.batch, lint: result.lint });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "WikiCompileFailed" }, 400);
    }
  });

  app.post("/api/wiki/undo-batch/:batchId", (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) return c.json({ error: "SovereignGateDenied: undoing wiki compile batch requires human authority" }, 403);
    const batchIdParsed = IdSchema.safeParse(c.req.param("batchId"));
    if (!batchIdParsed.success) return c.json({ error: "InvalidBatchId" }, 400);
    const batchId = batchIdParsed.data;

    const cogQueries = resolveCognitionQueries(deps);
    const existing = cogQueries.getWikiCompileBatch(batchId);
    if (!existing) return c.json({ error: `WikiCompileBatchNotFound: '${batchId}'` }, 404);
    const batchSpaceId = deps.store.getSpaceByCompartment(existing.compartmentId)?.id ?? null;
    markSharedSpaceResponse(c, deps, batchSpaceId);
    if (!isUnrestrictedHuman(auth) && !canAccessCompartment(auth, deps.store, existing.compartmentId)) {
      return c.json({ error: "CrossSpaceAccessDenied: principal cannot undo this wiki batch" }, 403);
    }
    if (isCompartmentShreddedAnywhere(deps, existing.compartmentId)) {
      return c.json({ error: `CompartmentShredded: compartment '${existing.compartmentId}' was crypto-shredded` }, 410);
    }

    let undone: ReturnType<typeof cogQueries.undoWikiCompileBatch>;
    try {
      undone = cogQueries.undoWikiCompileBatch(
        { noteStore: deps.noteStore, marginNoteStore: deps.marginNoteStore, wikiStorage: ports.wikiStorage, nowMs: deps.nowMs },
        batchId,
      );
    } catch (err) {
      if (err instanceof NoteNotFoundError) return c.json({ error: err.message, code: "note_not_found" }, 404);
      return c.json({ error: err instanceof Error ? err.message : "WikiUndoFailed" }, 400);
    }
    if (!undone) return c.json({ error: `WikiCompileBatchNotFound: '${batchId}'` }, 404);
    if (undone.status === "ConflictPreservedUserEdit") return c.json(undone, 409);
    if (undone.status === "Restored") {
      const invalidateIds = [...undone.restoredNoteIds, ...undone.deletedSeedNoteIds];
      if (invalidateIds.length > 0) {
        try { deps.memoryStore.deleteNoteEmbeddingsInTx(invalidateIds); } catch { /* ignore */ }
      }
      deps.store.emitEvent({
        type: "memory.consolidation_undone",
        spaceId: batchSpaceId,
        entityId: batchId, authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: { kind: "personal_wiki_undo", restoredCount: undone.restoredNoteIds.length, deletedSeedCount: undone.deletedSeedNoteIds.length, dismissedMarginNoteCount: undone.dismissedMarginNoteIds.length },
      });
    }
    return c.json(undone);
  });
}

/** Registers static Memory 2.0 routes (`POST /api/memory/distill`, `POST /api/memory/hybrid-search`) before `/api/memory/:id`. */
export function registerMemoryV2Routes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: WikiRouteDeps,
  ports: { hybridPort: HybridMemoryRoutePort },
): void {
  app.post("/api/memory/distill", async (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) return c.json({ error: "SovereignGateDenied: memory distillation requires human authority" }, 403);
    const parsed = await parseJsonBody(c.req.raw, MemCellDistillInputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const body = parsed.data;
    if (body.compartmentId && isReservedCompartmentId(body.compartmentId)) return c.json({ error: "ReservedCompartmentId" }, 403);

    let sharedSpaceId: string | null = null;
    let hasPersonalItem = false;
    if (body.spaceId && body.spaceId !== PERSONAL_KNOWLEDGE_SPACE_ID) {
      const scope = resolveAuthorizedSpaceId(auth, body.spaceId);
      if (!scope.ok) return c.json({ error: scope.error }, scope.status);
      const sp = deps.store.getSpace(body.spaceId);
      if (!sp) return c.json({ error: "SpaceNotFound" }, 404);
      if (isSpaceCompartmentShredded(deps, sp)) return c.json({ error: `CompartmentShredded: space '${sp.id}' was crypto-shredded` }, 410);
      if (sp.lifecycleState === "archived" || sp.status === "dropped") return c.json({ error: `SpaceArchived: wake space '${sp.id}' first` }, 409);
      if (getSharedSpaceStrictCompartment(deps, sp.id) !== null) {
        if (body.compartmentId && body.compartmentId !== sp.compartmentId) {
          return c.json({ error: "CompartmentMismatch: Mode A Shared Space requires matching compartmentId" }, 403);
        }
        sharedSpaceId = sp.id;
      }
    }
    if (body.compartmentId) {
      if (isCompartmentShreddedAnywhere(deps, body.compartmentId)) {
        return c.json({ error: `CompartmentShredded: compartment '${body.compartmentId}' was crypto-shredded` }, 410);
      }
      const bodyCmpSpace = deps.store.getSpaceByCompartment(body.compartmentId);
      if (bodyCmpSpace) {
        if (isSpaceCompartmentShredded(deps, bodyCmpSpace)) return c.json({ error: `CompartmentShredded: space '${bodyCmpSpace.id}' was crypto-shredded` }, 410);
        if (bodyCmpSpace.lifecycleState === "archived" || bodyCmpSpace.status === "dropped") return c.json({ error: `SpaceArchived: wake space '${bodyCmpSpace.id}' first` }, 409);
        if (getSharedSpaceStrictCompartment(deps, bodyCmpSpace.id) !== null) {
          if (body.spaceId !== bodyCmpSpace.id) {
            return c.json({ error: "SharedSpaceGlobalWriteBlocked: Mode A Shared Space compartment requires matching spaceId" }, 403);
          }
          sharedSpaceId = bodyCmpSpace.id;
        }
      }
    }

    for (const item of body.items) {
      if (isReservedCompartmentId(item.compartmentId)) return c.json({ error: "ReservedCompartmentId" }, 403);
      if (isCompartmentShreddedAnywhere(deps, item.compartmentId)) {
        return c.json({ error: `CompartmentShredded: compartment '${item.compartmentId}' was crypto-shredded` }, 410);
      }
      const itemSpaceId = item.spaceId ?? body.spaceId ?? null;
      if (!isUnrestrictedHuman(auth)) {
        const scope = resolveAuthorizedSpaceId(auth, itemSpaceId);
        if (!scope.ok) return c.json({ error: scope.error }, scope.status);
        if (!canAccessCompartment(auth, deps.store, item.compartmentId)) {
          return c.json({ error: "CompartmentMismatch: item compartment is not authorized" }, 403);
        }
      }
      const cmpOwnerSpace = deps.store.getSpaceByCompartment(item.compartmentId);
      if (cmpOwnerSpace) {
        if (isSpaceCompartmentShredded(deps, cmpOwnerSpace)) return c.json({ error: `CompartmentShredded: space '${cmpOwnerSpace.id}' was crypto-shredded` }, 410);
        if (cmpOwnerSpace.lifecycleState === "archived" || cmpOwnerSpace.status === "dropped") return c.json({ error: `SpaceArchived: wake space '${cmpOwnerSpace.id}' first` }, 409);
        if (getSharedSpaceStrictCompartment(deps, cmpOwnerSpace.id) !== null) {
          if (itemSpaceId !== cmpOwnerSpace.id) {
            return c.json({ error: "SharedSpaceGlobalWriteBlocked: Mode A Shared Space compartment requires matching spaceId" }, 403);
          }
          if (sharedSpaceId && sharedSpaceId !== cmpOwnerSpace.id) {
            return c.json({ error: "CrossSpaceDistillMixedSharedBlocked: cannot mix multiple Mode A Shared Spaces in one distill batch" }, 403);
          }
          sharedSpaceId = cmpOwnerSpace.id;
        }
      }
      if (itemSpaceId && itemSpaceId !== PERSONAL_KNOWLEDGE_SPACE_ID) {
        const sp = deps.store.getSpace(itemSpaceId);
        if (!sp) return c.json({ error: `SpaceNotFound: '${itemSpaceId}'` }, 404);
        if (isSpaceCompartmentShredded(deps, sp)) return c.json({ error: `CompartmentShredded: space '${sp.id}' was crypto-shredded` }, 410);
        if (sp.lifecycleState === "archived" || sp.status === "dropped") return c.json({ error: `SpaceArchived: wake space '${sp.id}' first` }, 409);
        if (getSharedSpaceStrictCompartment(deps, sp.id) !== null) {
          if (item.compartmentId !== sp.compartmentId) return c.json({ error: "CompartmentMismatch: Mode A Shared Space requires matching compartmentId" }, 403);
          if (sharedSpaceId && sharedSpaceId !== sp.id) {
            return c.json({ error: "CrossSpaceDistillMixedSharedBlocked: cannot mix multiple Mode A Shared Spaces in one distill batch" }, 403);
          }
          sharedSpaceId = sp.id;
        } else {
          hasPersonalItem = true;
        }
      } else {
        hasPersonalItem = true;
      }
    }
    if (sharedSpaceId && hasPersonalItem) {
      return c.json({ error: "CrossSpaceDistillMixedSharedBlocked: cannot mix Mode A Shared Space and personal items in one distill batch" }, 403);
    }

    const policyCtx = enforceSharedSpacePolicy(deps, {
      actorId: deriveActorId(auth),
      spaceId: sharedSpaceId ?? (body.spaceId && body.spaceId !== PERSONAL_KNOWLEDGE_SPACE_ID ? body.spaceId : null),
      strictCompartmentId: sharedSpaceId ? getSharedSpaceStrictCompartment(deps, sharedSpaceId) : null,
    });
    if (policyCtx.strictCompartmentId) {
      if (body.items.some((it) => it.compartmentId !== policyCtx.strictCompartmentId)) {
        return c.json({ error: "CompartmentMismatch: Mode A Shared Space policy requires uniform strict compartment" }, 403);
      }
      markSharedSpaceResponse(c, deps, sharedSpaceId);
    }
    const scanner = sharedSpaceId ? deps.getScannerForSpace(sharedSpaceId) : getScannerForAuth(deps, auth);
    let abortStatus: 404 | 409 | 410 | null = null;
    let abortError: string | null = null;
    const isManualBatchStillLive = (): boolean => {
      for (const item of body.items) {
        if (isCompartmentShreddedAnywhere(deps, item.compartmentId)) {
          abortStatus = 410;
          abortError = `CompartmentShredded: compartment '${item.compartmentId}' was crypto-shredded`;
          return false;
        }
        const owner = deps.store.getSpaceByCompartment(item.compartmentId);
        if (owner) {
          if (isSpaceCompartmentShredded(deps, owner)) {
            abortStatus = 410;
            abortError = `CompartmentShredded: space '${owner.id}' was crypto-shredded`;
            return false;
          }
          if (owner.lifecycleState === "archived" || owner.status === "dropped") {
            abortStatus = 409;
            abortError = `SpaceArchived: wake space '${owner.id}' first`;
            return false;
          }
        }
        const itemSpaceId = item.spaceId ?? body.spaceId ?? null;
        if (itemSpaceId && itemSpaceId !== PERSONAL_KNOWLEDGE_SPACE_ID) {
          const sp = deps.store.getSpace(itemSpaceId);
          if (!sp) { abortStatus = 404; abortError = `SpaceNotFound: '${itemSpaceId}'`; return false; }
          if (isSpaceCompartmentShredded(deps, sp)) { abortStatus = 410; abortError = `CompartmentShredded: space '${sp.id}' was crypto-shredded`; return false; }
          if (sp.lifecycleState === "archived" || sp.status === "dropped") { abortStatus = 409; abortError = `SpaceArchived: wake space '${sp.id}' first`; return false; }
        }
      }
      return true;
    };
    try {
      const result = await resolveCognitionQueries(deps).distillMemCells(
        {
          commitmentStore: deps.commitmentStore,
          scanSecret: (t) => scanner.scan(t),
          strictCompartmentIds: listSharedSpaceCompartmentIds(deps),
          shouldContinue: isManualBatchStillLive,
          nowMs: deps.nowMs,
        },
        body,
      );
      if (abortStatus !== null) return c.json({ error: abortError ?? "MemoryDistillAborted" }, abortStatus);
      return c.json({ result });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "MemoryDistillFailed" }, 400);
    }
  });

  app.post("/api/memory/hybrid-search", async (c) => {
    const auth = c.get("auth");
    const parsed = await parseJsonBody(c.req.raw, HybridMemorySearchInputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const body = parsed.data;

    const access = resolveMemoryReadAccess(deps, auth, {
      spaceId: body.spaceId, conversationId: body.conversationId, botId: body.botId,
      callerMode: body.callerMode, allowCrossSpace: body.allowCrossSpace, includeArchived: body.includeArchived,
      targetSpaceIds: body.targetSpaceIds, validAtMs: body.validAtMs,
    });
    if (!access.ok) return c.json({ error: access.error }, access.status);
    markSharedSpaceResponse(c, deps, access.ctx.spaceId);

    try {
      return c.json(
        ports.hybridPort.searchHybrid({
          ...body,
          spaceId: access.ctx.spaceId, conversationId: access.ctx.conversationId, botId: access.ctx.botId,
          callerMode: access.ctx.callerMode, allowCrossSpace: Boolean(access.ctx.allowCrossSpace),
          includeArchived: Boolean(access.ctx.includeArchived),
          targetSpaceIds: access.ctx.targetSpaceIds ? [...access.ctx.targetSpaceIds] : undefined,
          actorId: access.ctx.actorId, strictCompartmentId: access.ctx.strictCompartmentId,
          excludedCompartmentIds: access.ctx.excludedCompartmentIds, excludedBotIds: access.ctx.excludedBotIds,
          includeAllBots: access.ctx.includeAllBots, shareOwnPrivateInSpaces: access.ctx.shareOwnPrivateInSpaces,
          grantedMemoryIds: access.ctx.grantedMemoryIds, grantedCompartmentIds: access.ctx.grantedCompartmentIds,
        }),
      );
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "HybridSearchFailed" }, 400);
    }
  });
}
