import type { Context, Hono } from "hono";
import {
  CreateMemoryLineageInputSchema,
  IdSchema,
  MemoryCallerModeSchema,
  type MemoryProvenanceLinkInput,
} from "../../../../packages/contracts/src/index.ts";
import {
  CompartmentShreddedError,
  MemoryArchivedError,
  MemorySuppressedError,
  type MemoryAccessContext,
} from "../../../../packages/memory/src/index.ts";
import { collectLiveMemoryExclusions, resolveMemoryReadAccess } from "../runtime/bot-turn.ts";
import { markSharedSpaceResponse } from "../security/shared-space-policy.ts";
import { validateProvenanceLinks } from "../services/lineage-closure.ts";
import {
  authorizeMemoryWriteSource,
  commitNextVerifiedRevision,
  evaluateMemoryClosureForEntry,
  findLatestVerifiedTruthRecordId,
} from "../services/lineage.ts";
import { resolveCognitionQueries } from "../stores/cognition-queries.ts";
import type { AuthSecurityDeps, DaemonVariables, RouteMemoryWikiDeps, RouteStorageCoreDeps } from "../types.ts";
import { isUnrestrictedHuman, parseJsonBody } from "./helpers.ts";

type LineageRouteDeps = Pick<RouteStorageCoreDeps, "kernel" | "store" | "nowMs"> &
  Pick<AuthSecurityDeps, "kekManager"> &
  Pick<RouteMemoryWikiDeps, "memoryStore" | "cognitionQueries">;

function resolveReadQuery(deps: LineageRouteDeps, c: Context<{ Variables: DaemonVariables }>) {
  const callerModeParam = c.req.query("callerMode") || undefined;
  const callerMode = callerModeParam ? MemoryCallerModeSchema.safeParse(callerModeParam) : null;
  if (callerMode && !callerMode.success) return { ok: false as const, status: 400 as const, error: "InvalidCallerMode" };
  const includeArchived = c.req.query("includeArchived") === "true";
  const resolved = resolveMemoryReadAccess(deps, c.get("auth"), {
    spaceId: c.req.query("spaceId") || undefined,
    conversationId: c.req.query("conversationId") || null,
    botId: c.req.query("botId") || null,
    callerMode: callerMode?.data,
    allowCrossSpace: c.req.query("allowCrossSpace") === "true",
    includeArchived,
  });
  return resolved.ok ? { ok: true as const, ctx: resolved.ctx, includeArchived } : resolved;
}

export function registerLineageRoutes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: LineageRouteDeps,
): void {
  app.post("/api/lineage", async (c) => {
    const auth = c.get("auth");
    const parsed = await parseJsonBody(c.req.raw, CreateMemoryLineageInputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const body = parsed.data;

    const srcRes = authorizeMemoryWriteSource(deps, auth, body.sourceMemoryId, body.spaceId);
    if (!srcRes.ok) return c.json({ error: srcRes.error }, srcRes.status);
    const source = srcRes.source;
    markSharedSpaceResponse(c, deps, source.spaceId);

    const cogQueries = resolveCognitionQueries(deps);
    const combinedLinks: MemoryProvenanceLinkInput[] = [];
    if (body.inheritPriorLinks) {
      for (const prior of cogQueries.getOutgoingEdgesForMemory(source.id)) {
        if (cogQueries.getMemoryEntryRaw(prior.dstId)) {
          combinedLinks.push({ targetMemoryId: prior.dstId, relation: prior.relation, andGroup: prior.andGroup });
        }
      }
    }
    combinedLinks.push(...body.links);

    const validatedRes = validateProvenanceLinks(
      deps,
      auth,
      { id: source.id, lineageId: source.lineageId, spaceId: source.spaceId ?? null, botId: source.botId ?? null, conversationId: source.conversationId ?? null, worldScope: source.worldScope },
      combinedLinks,
      deps.nowMs(),
    );
    if (!validatedRes.ok) return c.json({ error: validatedRes.error }, validatedRes.status);

    const ring0Deps = [...validatedRes.ring0Deps];
    const priorVerifiedId = findLatestVerifiedTruthRecordId(deps, source.lineageId);
    if (priorVerifiedId) {
      ring0Deps.push({ targetId: priorVerifiedId, kind: "causal", andGroup: 0 });
    }

    try {
      const { entry, truthRecordId, edges } = commitNextVerifiedRevision(deps, auth, source, validatedRes.links, ring0Deps);
      deps.store.emitEvent({
        type: "provenance.linked",
        spaceId: entry.spaceId ?? null,
        entityId: entry.id,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: {
          sourceMemoryId: source.id, newMemoryId: entry.id, lineageId: entry.lineageId,
          revision: entry.revision, truthRecordId, edgeCount: edges.length, ...(entry.botId ? { botId: entry.botId } : {}), ...(body.note ? { note: body.note } : {}),
        },
      });
      return c.json({ entry, previousMemoryId: source.id, truthRecordId, edges }, 201);
    } catch (err) {
      if (err instanceof CompartmentShreddedError) return c.json({ error: err.message }, 410);
      if (err instanceof MemoryArchivedError) return c.json({ error: err.message }, 409);
      if (err instanceof MemorySuppressedError) return c.json({ error: "MemorySuppressed" }, 409);
      const msg = err instanceof Error ? err.message : "CreateLineageFailed";
      return c.json({ error: msg }, msg.includes("WorldScopeViolation") ? 409 : 400);
    }
  });

  app.post("/api/memory/:id/bind-truth", (c) => {
    const auth = c.get("auth");
    const memoryId = c.req.param("id");
    if (!IdSchema.safeParse(memoryId).success) return c.json({ error: "InvalidMemoryId" }, 400);
    const srcRes = authorizeMemoryWriteSource(deps, auth, memoryId);
    if (!srcRes.ok) return c.json({ error: srcRes.error }, srcRes.status);
    const source = srcRes.source;

    if (source.truthVerified && source.truthRecordId && deps.kernel.getHoldShredState(source.truthRecordId) === "Active") {
      return c.json({ entry: source, truthRecordId: source.truthRecordId, alreadyVerified: true }, 200);
    }

    const cogQueries = resolveCognitionQueries(deps);
    const priorLinks: MemoryProvenanceLinkInput[] = cogQueries
      .getOutgoingEdgesForMemory(source.id)
      .filter((e) => cogQueries.getMemoryEntryRaw(e.dstId) !== null)
      .map((e) => ({ targetMemoryId: e.dstId, relation: e.relation, andGroup: e.andGroup }));
    const validatedPrior = validateProvenanceLinks(
      deps,
      auth,
      { id: source.id, lineageId: source.lineageId, spaceId: source.spaceId ?? null, botId: source.botId ?? null, conversationId: source.conversationId ?? null, worldScope: source.worldScope },
      priorLinks,
      deps.nowMs(),
    );
    if (!validatedPrior.ok) return c.json({ error: validatedPrior.error }, validatedPrior.status);

    const bindDeps = [...validatedPrior.ring0Deps];
    const priorVerifiedId = findLatestVerifiedTruthRecordId(deps, source.lineageId);
    if (priorVerifiedId) {
      bindDeps.push({ targetId: priorVerifiedId, kind: "causal", andGroup: 0 });
    }
    const { entry, truthRecordId } = commitNextVerifiedRevision(deps, auth, source, validatedPrior.links, bindDeps);
    deps.store.emitEvent({
      type: "memory.upserted",
      spaceId: entry.spaceId ?? null,
      entityId: entry.id,
      authorityEpoch: deps.kernel.getAuthorityEpoch(),
      payload: { compartmentId: entry.compartmentId, revision: entry.revision, truthRecordId, truthVerified: true, ...(entry.botId ? { botId: entry.botId } : {}) },
    });
    return c.json({ entry, previousMemoryId: source.id, truthRecordId, alreadyVerified: false }, 201);
  });

  app.get("/api/lineage/:kind/:id", (c) => {
    if (c.req.param("kind") !== "memory") return c.json({ error: "UnsupportedLineageKind" }, 400);
    const memoryId = c.req.param("id");
    if (!IdSchema.safeParse(memoryId).success) return c.json({ error: "InvalidMemoryId" }, 400);
    const rq = resolveReadQuery(deps, c);
    if (!rq.ok) return c.json({ error: rq.error }, rq.status);

    const cogQueries = resolveCognitionQueries(deps);
    const now = deps.nowMs();
    const compiledSuppressions = cogQueries.loadCompiledSuppressions();
    const includeExpired = c.req.query("includeExpired") === "true";
    const readOpts = { asOfMs: now, includeHistory: true, includeExpired, includeArchived: rq.includeArchived, compiledSuppressions };
    const entry = cogQueries.getAuthorizedMemoryEntry(memoryId, rq.ctx, readOpts);
    if (!entry) return c.json({ error: "MemoryNotFound" }, 404);

    const rawEdges = cogQueries.listProvenanceEdgesForMemory(entry.id);
    const outgoing = rawEdges.outgoing.filter((e) => cogQueries.getAuthorizedMemoryEntry(e.dstId, rq.ctx, readOpts) !== null);
    const incoming = rawEdges.incoming.filter((e) => cogQueries.getAuthorizedMemoryEntry(e.srcId, rq.ctx, readOpts) !== null);
    return c.json({
      memoryId: entry.id, lineageId: entry.lineageId, revision: entry.revision,
      truthRecordId: entry.truthRecordId ?? null, truthVerified: entry.truthVerified,
      outgoing, incoming, outgoingCount: outgoing.length, incomingCount: incoming.length,
    });
  });

  app.get("/api/memory/:id/closure", (c) => {
    const auth = c.get("auth");
    const memoryId = c.req.param("id");
    if (!IdSchema.safeParse(memoryId).success) return c.json({ error: "InvalidMemoryId" }, 400);
    const rq = resolveReadQuery(deps, c);
    if (!rq.ok) return c.json({ error: rq.error }, rq.status);

    const cogQueries = resolveCognitionQueries(deps);
    const entry = cogQueries.getAuthorizedMemoryEntry(memoryId, rq.ctx, {
      asOfMs: deps.nowMs(), includeHistory: true, includeExpired: true, includeArchived: rq.includeArchived,
    });
    if (!entry) return c.json({ error: "MemoryNotFound" }, 404);

    const rawAllowCross = c.req.query("allowCrossSpace");
    const brainExcl =
      isUnrestrictedHuman(auth) && rq.ctx.callerMode !== "bot" && !rq.ctx.botId && rawAllowCross !== "false"
        ? collectLiveMemoryExclusions(deps, { callerMode: "silan_brain" })
        : null;
    const closureCtx: MemoryAccessContext = brainExcl
      ? {
          ...rq.ctx,
          callerMode: rq.ctx.callerMode ?? "silan_brain",
          allowCrossSpace: true,
          includeAllBots: true,
          excludedCompartmentIds: [
            ...new Set([...(rq.ctx.excludedCompartmentIds ?? []), ...(brainExcl.excludedCompartmentIds ?? [])]),
          ],
          excludedBotIds: [...new Set([...(rq.ctx.excludedBotIds ?? []), ...(brainExcl.excludedBotIds ?? [])])],
        }
      : rq.ctx;
    return c.json({ closure: evaluateMemoryClosureForEntry(deps, entry, closureCtx) });
  });
}
