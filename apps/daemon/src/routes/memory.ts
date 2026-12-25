import type { Hono } from "hono";
import { z } from "zod";
import {
  CompartmentIdSchema,
  IdSchema,
  MemoryCallerModeSchema,
  MemoryLayerSchema,
  MemoryProvenanceLinkInputSchema,
  MemoryScopeSchema,
  NonNegativeEpochMsSchema,
  ProvenanceTierSchema,
  SpaceIdSchema,
  UpdateMemoryInputSchema,
  WorldScopeSchema,
  type MemoryLayer,
  type MemoryScope,
} from "../../../../packages/contracts/src/index.ts";
import {
  CompartmentShreddedError,
  computeMemoryBudgets,
  CrossSpaceCheckpointError,
  CrossSpaceMemoryAccessError,
  MemoryArchivedError,
  MemorySuppressedError,
  MemoryValidationError,
  type ProjectedMemoryEntry,
} from "../../../../packages/memory/src/index.ts";
import { getPatternOnlyLeakFirewall, stripZeroWidthAndNormalize } from "../../../../packages/secrets/src/index.ts";
import {
  isBotCompartmentShredded,
  isCompartmentShreddedAnywhere,
  isSpaceCompartmentShredded,
} from "../runtime/basis.ts";
import { collectLiveMemoryExclusions, resolveMemoryReadAccess } from "../runtime/bot-turn.ts";
import { getScannerForAuth } from "../runtime/tools.ts";
import {
  getSharedSpaceNonSpaceWriteError,
  getSharedSpaceStrictCompartment,
  listSharedSpaceCompartmentIds,
  markSharedSpaceResponse,
  PRE_REDACTED_SENTINEL_SPACE_ID,
  redactBySpaceScope,
} from "../security/shared-space-policy.ts";
import { searchMemoryWithLineageExpansion, upsertMemoryWithProvenance } from "../services/lineage.ts";
import { resolveCognitionQueries } from "../stores/cognition-queries.ts";
import type {
  AuthSecurityDeps,
  DaemonAuthContext,
  DaemonVariables,
  RouteMemoryWikiDeps,
  RouteStorageCoreDeps,
} from "../types.ts";

type MemoryRouteDeps = Pick<RouteStorageCoreDeps, "kernel" | "store" | "nowMs"> &
  Pick<
    AuthSecurityDeps,
    "kekManager" | "getRedactorForAuth" | "getRedactorForSpace" | "scanner" | "getScannerForSpace"
  > &
  Pick<RouteMemoryWikiDeps, "memoryStore" | "cognitionQueries">;
import {
  deriveActorId,
  isReservedCompartmentId,
  isUnrestrictedHuman,
  parseJsonBody,
  resolveAuthorizedSpaceId,
} from "./helpers.ts";

const MEMORY_NARROW_SK_RX =
  /(?<![A-Za-z0-9_-])sk-([A-Za-z0-9]{1,16})[-_]([A-Za-z0-9][A-Za-z0-9_-]{14,238}[A-Za-z0-9])(?![A-Za-z0-9_-])/g;
const DATE_SEG_RX =
  /(?:^|[-_])(?:19|20)\d{2}(?:[-_](?:0[1-9]|1[0-2])[-_](?:0[1-9]|[12]\d|3[01])|(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01]))(?=$|[-_])/g;

function isCredentialSegment(s: string): boolean {
  if (s.length < 10) return false;
  if (/[A-Za-z]/.test(s) && /[0-9]/.test(s)) {
    return (s.match(/[A-Za-z][0-9]|[0-9][A-Za-z]/g)?.length ?? 0) >= 2 || (s.match(/[0-9]/g)?.length ?? 0) >= 6;
  }
  return (
    s.length >= 16 &&
    (s.match(/[a-z][A-Z]|[A-Z][a-z]/g)?.length ?? 0) >= 6 &&
    !/^[A-Z]?[a-z]{2,}(?:[A-Z][a-z]{2,})+$/.test(s)
  );
}

function hasNarrowSkPrefixedSecret(sample: string): boolean {
  for (const m of stripZeroWidthAndNormalize(sample).matchAll(MEMORY_NARROW_SK_RX)) {
    const token = m[0];
    const tail = m[2] ?? "";
    if (token.length < 27 || /^sk-(?:ant|proj|svcacct|None)-/.test(token) || tail.replace(/[-_]/g, "").length < 16) continue;
    const segs = tail.split(/[-_]+/);
    if (segs.some(isCredentialSegment)) return true;
    const nonDate = tail.replace(DATE_SEG_RX, "");
    const nonDateDigits = nonDate.match(/[0-9]/g)?.length ?? 0;
    if (nonDateDigits < 8 || !/[A-Za-z]/.test(tail)) continue;
    const digitSegs = nonDate.split(/[-_]+/).filter((s) => /[0-9]/.test(s)).length;
    if (segs.every((s) => !/^[A-Z]?[a-z]+$/.test(s))) return true;
    if (digitSegs >= 2 && (/[A-Z]{2}/.test(tail) || nonDateDigits >= 12 || segs.some((s) => s.length >= 6 && /[A-Za-z]/.test(s) && /[0-9]/.test(s)))) return true;
  }
  return false;
}

type MemorySecretFinding = {
  kind: string;
  maskedPreview: string;
  start?: number;
  end?: number;
  secretName?: string;
  ruleId?: string;
  view?: string;
};

function scanMemoryWriteFields(
  scanner: ReturnType<typeof getScannerForAuth>,
  fields: { title?: string; content?: string; evidenceQuote?: string; sourceRef?: string | null; tags?: readonly string[] },
): { clean: true } | { clean: false; findings: MemorySecretFinding[] } {
  const sample = [fields.title, fields.content, fields.evidenceQuote, fields.sourceRef, ...(fields.tags ?? [])]
    .filter((v): v is string => Boolean(v))
    .join("\n");
  if (!sample) return { clean: true };

  const scanRes = scanner.scan(sample);
  const findings: MemorySecretFinding[] = scanRes.findings.map((f) => ({ ...f }));
  const seen = new Set(findings.map((f) => `${f.kind}\0${f.maskedPreview}`));

  for (const f of getPatternOnlyLeakFirewall().inspect(sample).findings) {
    if (f.confidence !== "high" || f.entropy !== undefined) continue;
    const dedupKey = `${f.kind}\0${f.maskedPreview}`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    findings.push({ kind: f.kind, maskedPreview: f.maskedPreview, ruleId: f.ruleId, view: f.view });
  }
  if (hasNarrowSkPrefixedSecret(sample) && !seen.has("sk_prefixed_secret\0sk-***")) {
    findings.push({ kind: "sk_prefixed_secret", maskedPreview: "sk-***", ruleId: "memory-narrow-sk-credential" });
  }

  return findings.length > 0 ? { clean: false, findings } : { clean: true };
}

function authorizeMemoryOwnership(
  deps: MemoryRouteDeps,
  auth: DaemonAuthContext,
  entry: ProjectedMemoryEntry,
  opts: { rejectArchived?: boolean; rejectNonHead?: boolean },
): { ok: true } | { ok: false; status: 404 | 409 | 410; error: string } {
  if (entry.spaceId) {
    const scopeCheck = resolveAuthorizedSpaceId(auth, entry.spaceId);
    if (!scopeCheck.ok) return { ok: false, status: 404, error: "MemoryNotFound" };
    const space = deps.store.getSpace(entry.spaceId);
    if (space && isSpaceCompartmentShredded(deps, space)) {
      return { ok: false, status: 410, error: `CompartmentShredded: space '${space.id}'` };
    }
    if (opts.rejectArchived && space && space.lifecycleState === "archived") {
      return { ok: false, status: 409, error: `SpaceArchived: wake space '${space.id}' first` };
    }
  } else if (!isUnrestrictedHuman(auth)) {
    return { ok: false, status: 404, error: "MemoryNotFound" };
  }

  if (entry.botId) {
    const bot = deps.store.bots.getBot(entry.botId);
    if (bot && isBotCompartmentShredded(deps, bot)) {
      return { ok: false, status: 410, error: `CompartmentShredded: bot '${bot.id}'` };
    }
    if (opts.rejectArchived && bot && bot.lifecycleState === "archived") {
      return { ok: false, status: 409, error: `BotArchived: wake bot '${bot.id}' first` };
    }
  }

  if (isCompartmentShreddedAnywhere(deps, entry.compartmentId)) {
    return { ok: false, status: 410, error: `CompartmentShredded: compartment '${entry.compartmentId}'` };
  }
  if (opts.rejectArchived && entry.lifecycleState === "archived") {
    return { ok: false, status: 409, error: `MemoryArchived: wake memory '${entry.id}' first` };
  }
  if (opts.rejectNonHead && !entry.isHead) {
    return { ok: false, status: 409, error: `MemoryNotHead: '${entry.id}' was superseded; edit current head revision` };
  }
  return { ok: true };
}

const UpsertMemoryBodySchema = z
  .object({
    id: IdSchema.optional(),
    lineageId: IdSchema.optional(),
    compartmentId: CompartmentIdSchema.optional(),
    scope: MemoryScopeSchema.default("space"),
    spaceId: SpaceIdSchema.nullable().optional(),
    conversationId: IdSchema.nullable().optional(),
    botId: IdSchema.nullable().optional(),
    layer: MemoryLayerSchema.default("L1"),
    title: z.string().trim().min(1).max(200),
    content: z.string().trim().min(1).max(16_000),
    validFromMs: NonNegativeEpochMsSchema.optional(),
    validToMs: NonNegativeEpochMsSchema.nullable().optional(),
    expiresAtMs: NonNegativeEpochMsSchema.nullable().optional(),
    provenance: ProvenanceTierSchema.optional(),
    worldScope: WorldScopeSchema.default("real"),
    evidenceQuote: z.string().trim().min(1).max(1500),
    sourceRef: z.string().trim().min(1).max(512).optional(),
    confidence: z.number().min(0).max(1).optional(),
    pinned: z.boolean().default(false),
    decayScore: z.number().min(0).max(1).default(1),
    tags: z.array(z.string().trim().min(1).max(64)).max(32).default([]),
    truthRecordId: IdSchema.optional(),
    bindTruthRecord: z.boolean().optional(),
    links: z.array(MemoryProvenanceLinkInputSchema).max(16).optional(),
  })
  .strict();

const AssembleWindowBodySchema = z
  .object({
    contextWindowTokens: z.number().int().min(1000).max(10_000_000).default(128_000),
    spaceId: SpaceIdSchema.nullable().optional(),
    conversationId: IdSchema.nullable().optional(),
    botId: IdSchema.nullable().optional(),
    callerMode: MemoryCallerModeSchema.optional(),
    allowCrossSpace: z.boolean().default(false),
    includeArchived: z.boolean().default(false),
    targetSpaceIds: z.array(SpaceIdSchema).max(32).optional(),
    disclosedMemoryIds: z.array(IdSchema).max(32).optional(),
    disclosedCompartmentIds: z.array(CompartmentIdSchema).max(16).optional(),
    validAtMs: NonNegativeEpochMsSchema.optional(),
    asOfRecordedMs: NonNegativeEpochMsSchema.optional(),
  })
  .strict();

const SearchMemoryBodySchema = z
  .object({
    query: z.string().trim().min(1).max(500),
    spaceId: SpaceIdSchema.nullable().optional(),
    conversationId: IdSchema.nullable().optional(),
    botId: IdSchema.nullable().optional(),
    callerMode: MemoryCallerModeSchema.optional(),
    allowCrossSpace: z.boolean().default(false),
    includeArchived: z.boolean().default(false),
    targetSpaceIds: z.array(SpaceIdSchema).max(32).optional(),
    disclosedMemoryIds: z.array(IdSchema).max(32).optional(),
    disclosedCompartmentIds: z.array(CompartmentIdSchema).max(16).optional(),
    limit: z.number().int().min(1).max(100).default(20),
    layers: z.array(MemoryLayerSchema).max(3).optional(),
    scopes: z.array(MemoryScopeSchema).max(5).optional(),
    includeHistory: z.boolean().default(false),
    validAtMs: NonNegativeEpochMsSchema.optional(),
    asOfRecordedMs: NonNegativeEpochMsSchema.optional(),
    expandLineage: z.boolean().default(false),
  })
  .strict();

const SuppressMemoryBodySchema = z
  .object({
    id: IdSchema.optional(),
    compartmentId: CompartmentIdSchema.optional(),
    scope: MemoryScopeSchema.default("space"),
    spaceId: SpaceIdSchema.nullable().optional(),
    conversationId: IdSchema.nullable().optional(),
    botId: IdSchema.nullable().optional(),
    topicPattern: z.string().trim().min(1).max(300),
    reason: z.string().trim().min(1).max(500),
    blockAllProvenance: z.boolean().default(false),
  })
  .strict();

const SaveCheckpointBodySchema = z
  .object({
    conversationId: IdSchema,
    spaceId: SpaceIdSchema.nullable().optional(),
    summaryText: z.string().trim().min(1).max(32_000),
    snapshot: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

export function registerMemoryRoutes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: MemoryRouteDeps,
): void {
  app.get("/api/memory", (c) => {
    const auth = c.get("auth");
    const rawCallerMode = c.req.query("callerMode") || undefined;
    const callerMode = rawCallerMode ? MemoryCallerModeSchema.safeParse(rawCallerMode) : null;
    if (callerMode && !callerMode.success) return c.json({ error: "InvalidCallerMode" }, 400);

    let layers: MemoryLayer[] | undefined;
    const rawLayer = c.req.query("layer");
    if (rawLayer && rawLayer.trim().length > 0) {
      layers = [];
      for (const token of rawLayer.split(",").map((s) => s.trim()).filter(Boolean)) {
        const p = MemoryLayerSchema.safeParse(token);
        if (!p.success) return c.json({ error: "InvalidLayer: expected L0, L1, or L2" }, 400);
        layers.push(p.data);
      }
    }

    let scopes: MemoryScope[] | undefined;
    const rawScope = c.req.query("scope");
    if (rawScope && rawScope.trim().length > 0) {
      scopes = [];
      for (const token of rawScope.split(",").map((s) => s.trim()).filter(Boolean)) {
        const p = MemoryScopeSchema.safeParse(token);
        if (!p.success) return c.json({ error: "InvalidScope" }, 400);
        scopes.push(p.data);
      }
    }

    const rawLimit = c.req.query("limit");
    let limit = 50;
    if (rawLimit !== undefined && rawLimit.length > 0) {
      if (!/^\d+$/.test(rawLimit)) return c.json({ error: "InvalidLimit: expected integer 1..200" }, 400);
      const n = Number(rawLimit);
      if (!Number.isSafeInteger(n) || n < 1 || n > 200) {
        return c.json({ error: "InvalidLimit: expected integer 1..200" }, 400);
      }
      limit = n;
    }

    const rawOffset = c.req.query("offset");
    let offset = 0;
    if (rawOffset !== undefined && rawOffset.length > 0) {
      if (!/^\d+$/.test(rawOffset)) return c.json({ error: "InvalidOffset: expected non-negative integer" }, 400);
      const n = Number(rawOffset);
      if (!Number.isSafeInteger(n) || n < 0) {
        return c.json({ error: "InvalidOffset: offset out of safe integer range" }, 400);
      }
      offset = n;
    }

    const includeArchived = c.req.query("includeArchived") === "true";
    const resolved = resolveMemoryReadAccess(deps, auth, {
      spaceId: c.req.query("spaceId") || undefined,
      conversationId: c.req.query("conversationId") || null,
      botId: c.req.query("botId") || null,
      callerMode: callerMode?.data,
      allowCrossSpace: c.req.query("allowCrossSpace") === "true",
      includeArchived,
    });
    if (!resolved.ok) return c.json({ error: resolved.error }, resolved.status);

    try {
      const page = resolveCognitionQueries(deps).listVisibleMemoriesPaginated(resolved.ctx, deps.nowMs(), {
        layers,
        scopes,
        includeArchived,
        limit,
        offset,
      });
      return c.json(page);
    } catch (err) {
      if (err instanceof CrossSpaceMemoryAccessError) return c.json({ error: err.message }, 403);
      if (err instanceof MemoryValidationError) return c.json({ error: err.message }, 400);
      return c.json({ error: err instanceof Error ? err.message : "ListMemoriesFailed" }, 400);
    }
  });

  // Static `suppressions/:id` registered BEFORE parameterized `DELETE /api/memory/:id`
  app.delete("/api/memory/suppressions/:id", (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: deleting suppression rules requires human authority" }, 403);
    }
    const id = c.req.param("id");
    if (!IdSchema.safeParse(id).success) return c.json({ error: "InvalidSuppressionId" }, 400);

    const cogQueries = resolveCognitionQueries(deps);
    const existing = cogQueries.getMemorySuppressionById(id);
    if (!existing) return c.json({ error: "SuppressionNotFound" }, 404);

    if (existing.spaceId !== null) {
      const scopeCheck = resolveAuthorizedSpaceId(auth, existing.spaceId);
      if (!scopeCheck.ok) return c.json({ error: scopeCheck.error }, scopeCheck.status);
      const space = deps.store.getSpace(existing.spaceId);
      if (space && isSpaceCompartmentShredded(deps, space)) {
        return c.json({ error: `CompartmentShredded: space '${space.id}'` }, 410);
      }
    } else if (!isUnrestrictedHuman(auth)) {
      return c.json(
        { error: "SovereignGateDenied: deleting global or bot suppression requires unrestricted human authority" },
        403,
      );
    }

    if (existing.botId) {
      const bot = deps.store.bots.getBot(existing.botId);
      if (bot && isBotCompartmentShredded(deps, bot)) {
        return c.json({ error: `CompartmentShredded: bot '${bot.id}'` }, 410);
      }
    }
    if (isCompartmentShreddedAnywhere(deps, existing.compartmentId)) {
      return c.json({ error: `CompartmentShredded: compartment '${existing.compartmentId}'` }, 410);
    }

    try {
      const deactivated = cogQueries.deactivateMemorySuppression(id);
      if (!deactivated) return c.json({ error: "SuppressionNotFound" }, 404);
      deps.store.emitEvent({
        type: "memory.suppression_deleted",
        spaceId: deactivated.spaceId,
        entityId: deactivated.id,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: {
          compartmentId: deactivated.compartmentId,
          scope: deactivated.scope,
          ...(deactivated.botId ? { botId: deactivated.botId } : {}),
        },
      });
      return c.json({ deleted: true, suppression: deactivated });
    } catch (err) {
      if (err instanceof CompartmentShreddedError) return c.json({ error: err.message }, 410);
      return c.json({ error: err instanceof Error ? err.message : "DeleteSuppressionFailed" }, 400);
    }
  });

  app.patch("/api/memory/:id", async (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: editing memory entries requires human authority" }, 403);
    }
    const id = c.req.param("id");
    if (!IdSchema.safeParse(id).success) return c.json({ error: "InvalidMemoryId" }, 400);

    const parsed = await parseJsonBody(c.req.raw, UpdateMemoryInputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const body = parsed.data;

    const cogQueries = resolveCognitionQueries(deps);
    const existing = cogQueries.getMemoryEntryRaw(id);
    if (!existing) return c.json({ error: "MemoryNotFound" }, 404);

    const ownerCheck = authorizeMemoryOwnership(deps, auth, existing, {
      rejectArchived: true,
      rejectNonHead: true,
    });
    if (!ownerCheck.ok) return c.json({ error: ownerCheck.error }, ownerCheck.status);
    markSharedSpaceResponse(c, deps, existing.spaceId);

    const scannerToUse =
      existing.spaceId && getSharedSpaceStrictCompartment(deps, existing.spaceId) !== null
        ? deps.getScannerForSpace(existing.spaceId)
        : getScannerForAuth(deps, auth);
    const scanRes = scanMemoryWriteFields(scannerToUse, body);
    if (!scanRes.clean) {
      deps.store.emitEvent({
        type: "secret.scan_blocked",
        spaceId: existing.spaceId ?? null,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: { source: "memory.update", findingCount: scanRes.findings.length, kinds: scanRes.findings.map((f) => f.kind) },
      });
      return c.json({ error: "SecretPasteBlocked", clean: false, findings: scanRes.findings }, 400);
    }

    try {
      const { entry, previousMemoryId } = cogQueries.updateMemoryEntryRevision(
        existing.id,
        body,
        deps.nowMs(),
        new Set(listSharedSpaceCompartmentIds(deps)),
      );
      deps.store.emitEvent({
        type: "memory.upserted",
        spaceId: entry.spaceId ?? null,
        entityId: entry.id,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: {
          compartmentId: entry.compartmentId,
          scope: entry.scope,
          layer: entry.layer,
          revision: entry.revision,
          previousMemoryId,
          ...(entry.botId ? { botId: entry.botId } : {}),
        },
      });
      return c.json({ entry, previousMemoryId });
    } catch (err) {
      if (err instanceof CompartmentShreddedError) return c.json({ error: err.message }, 410);
      if (err instanceof MemoryArchivedError) return c.json({ error: err.message }, 409);
      if (err instanceof MemorySuppressedError) return c.json({ error: "MemorySuppressed" }, 409);
      if (err instanceof MemoryValidationError) {
        if (err.message.includes("MemoryNotHead")) return c.json({ error: err.message }, 409);
        if (err.message.includes("MemoryNotFound")) return c.json({ error: "MemoryNotFound" }, 404);
        return c.json({ error: err.message }, 400);
      }
      return c.json({ error: err instanceof Error ? err.message : "UpdateMemoryFailed" }, 400);
    }
  });

  app.delete("/api/memory/:id", (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: deleting memory entries requires human authority" }, 403);
    }
    const id = c.req.param("id");
    if (!IdSchema.safeParse(id).success) return c.json({ error: "InvalidMemoryId" }, 400);

    const cogQueries = resolveCognitionQueries(deps);
    const existing = cogQueries.getMemoryEntryRaw(id);
    if (!existing) return c.json({ error: "MemoryNotFound" }, 404);

    const ownerCheck = authorizeMemoryOwnership(deps, auth, existing, {
      rejectArchived: false,
      rejectNonHead: false,
    });
    if (!ownerCheck.ok) return c.json({ error: ownerCheck.error }, ownerCheck.status);

    try {
      const deleted = cogQueries.deleteMemoryLineage(existing.id, deps.nowMs());
      if (!deleted) return c.json({ error: "MemoryNotFound" }, 404);
      deps.store.emitEvent({
        type: "memory.deleted",
        spaceId: deleted.spaceId,
        entityId: deleted.lineageId,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: {
          memoryId: existing.id,
          lineageId: deleted.lineageId,
          compartmentId: deleted.compartmentId,
          deletedRevisions: deleted.deletedRevisions,
          ...(existing.botId ? { botId: existing.botId } : {}),
        },
      });
      return c.json({
        deleted: true,
        lineageId: deleted.lineageId,
        deletedRevisions: deleted.deletedRevisions,
      });
    } catch (err) {
      if (err instanceof CompartmentShreddedError) return c.json({ error: err.message }, 410);
      return c.json({ error: err instanceof Error ? err.message : "DeleteMemoryFailed" }, 400);
    }
  });

  app.post("/api/memory", async (c) => {
    const auth = c.get("auth");
    const parsed = await parseJsonBody(c.req.raw, UpsertMemoryBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const body = parsed.data;
    if (body.compartmentId && isReservedCompartmentId(body.compartmentId)) {
      return c.json({ error: "ReservedCompartmentId" }, 403);
    }

    // Server-derived provenance enforcement: non-human principals cannot forge human 'stated' or 'verified' provenance.
    if (!auth.isHuman && (body.provenance === "stated" || body.provenance === "verified")) {
      return c.json(
        { error: "SovereignGateDenied: non-human principal cannot assert 'stated' or 'verified' provenance" },
        403,
      );
    }
    const provenance = body.provenance ?? (auth.isHuman ? "stated" : "inferred");
    const confidence = body.confidence ?? (auth.isHuman ? 1.0 : 0.75);

    const scopeCheck = resolveAuthorizedSpaceId(auth, body.spaceId);
    if (!scopeCheck.ok) return c.json({ error: scopeCheck.error }, scopeCheck.status);
    const effectiveSpaceId =
      (body.scope === "global" || body.scope === "bot") && body.spaceId === undefined ? null : scopeCheck.spaceId;

    if (effectiveSpaceId === null && !isUnrestrictedHuman(auth) && (body.scope === "global" || body.scope === "bot")) {
      return c.json({ error: `SovereignGateDenied: scope '${body.scope}' requires unrestricted human authority` }, 403);
    }
    const sharedWriteErr = getSharedSpaceNonSpaceWriteError(deps, effectiveSpaceId, body.scope);
    if (sharedWriteErr) return c.json({ error: sharedWriteErr }, 403);
    markSharedSpaceResponse(c, deps, effectiveSpaceId);

    let compartmentId: string;
    if (body.scope === "bot") {
      if (!body.botId) return c.json({ error: "BotIdRequired: scope 'bot' requires a registered botId" }, 400);
      if (effectiveSpaceId !== null) {
        return c.json({ error: "ScopeMismatch: scope 'bot' must not bind spaceId; use 'botInSpace'" }, 400);
      }
      const bot = deps.store.bots.getBot(body.botId);
      if (!bot) return c.json({ error: `BotNotFound: '${body.botId}'` }, 404);
      if (isBotCompartmentShredded(deps, bot)) {
        return c.json({ error: `CompartmentShredded: bot '${bot.id}' was crypto-shredded` }, 410);
      }
      if (bot.lifecycleState === "archived") return c.json({ error: `BotArchived: wake bot '${bot.id}' first` }, 409);
      if (body.compartmentId && body.compartmentId !== bot.compartmentId) {
        return c.json({ error: "CompartmentMismatch: compartmentId does not match bot" }, 403);
      }
      compartmentId = bot.compartmentId;
    } else if (body.scope === "botInSpace") {
      if (!body.botId) return c.json({ error: "BotIdRequired: scope 'botInSpace' requires a registered botId" }, 400);
      if (effectiveSpaceId === null) return c.json({ error: "SpaceIdRequired: scope 'botInSpace' requires spaceId" }, 400);
      const space = deps.store.getSpace(effectiveSpaceId);
      if (!space) return c.json({ error: "SpaceNotFound" }, 404);
      if (isSpaceCompartmentShredded(deps, space)) {
        return c.json({ error: `CompartmentShredded: compartment '${space.compartmentId}' was crypto-shredded` }, 410);
      }
      if (space.lifecycleState === "archived") return c.json({ error: `SpaceArchived: wake space '${space.id}' first` }, 409);
      if (!isUnrestrictedHuman(auth)) {
        const mounted = deps.store.bots
          .listSpaceBots(effectiveSpaceId)
          .some((sb) => sb.botId === body.botId && sb.status === "active");
        if (!mounted) {
          return c.json({ error: "BotNotMountedInSpace: bot must be actively mounted in this space" }, 403);
        }
      }
      const bot = deps.store.bots.getBot(body.botId);
      if (!bot) return c.json({ error: `BotNotFound: '${body.botId}'` }, 404);
      if (isBotCompartmentShredded(deps, bot)) {
        return c.json({ error: `CompartmentShredded: bot '${bot.id}' was crypto-shredded` }, 410);
      }
      if (bot.lifecycleState === "archived") return c.json({ error: `BotArchived: wake bot '${bot.id}' first` }, 409);
      if (body.compartmentId && body.compartmentId !== space.compartmentId) {
        return c.json({ error: "CompartmentMismatch: compartmentId does not match space" }, 403);
      }
      compartmentId = space.compartmentId;
    } else if (effectiveSpaceId !== null) {
      const space = deps.store.getSpace(effectiveSpaceId);
      if (!space) return c.json({ error: "SpaceNotFound" }, 404);
      if (isSpaceCompartmentShredded(deps, space)) return c.json({ error: `CompartmentShredded: compartment '${space.compartmentId}' was crypto-shredded` }, 410);
      if (space.lifecycleState === "archived") return c.json({ error: `SpaceArchived: wake space '${space.id}' first` }, 409);
      if (body.compartmentId && body.compartmentId !== space.compartmentId) return c.json({ error: "CompartmentMismatch: compartmentId does not match space" }, 403);
      compartmentId = space.compartmentId;
    } else {
      compartmentId = body.compartmentId ?? "cmp_global";
      if (isReservedCompartmentId(compartmentId)) {
        return c.json({ error: "ReservedCompartmentId" }, 403);
      }
      if (deps.store.getSpaceByCompartment(compartmentId) || deps.store.bots.getBotByCompartment(compartmentId)) {
        return c.json(
          { error: "CompartmentMismatch: unscoped global memory cannot target a Space- or Bot-owned compartment" },
          403,
        );
      }
    }

    if (
      deps.memoryStore.isCompartmentShredded(compartmentId) ||
      deps.store.isCompartmentShredded(compartmentId) ||
      deps.store.getPendingShredCompartment(compartmentId) !== null
    ) {
      return c.json({ error: `CompartmentShredded: compartment '${compartmentId}' was crypto-shredded` }, 410);
    }

    const scannerToUse = effectiveSpaceId && getSharedSpaceStrictCompartment(deps, effectiveSpaceId) ? deps.getScannerForSpace(effectiveSpaceId) : getScannerForAuth(deps, auth);
    const scanRes = scanMemoryWriteFields(scannerToUse, body);
    if (!scanRes.clean) {
      deps.store.emitEvent({
        type: "secret.scan_blocked",
        spaceId: effectiveSpaceId,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: { source: "memory.upsert", findingCount: scanRes.findings.length, kinds: scanRes.findings.map((f) => f.kind) },
      });
      return c.json({ error: "SecretPasteBlocked", clean: false, findings: scanRes.findings }, 400);
    }

    if (body.bindTruthRecord || (body.links && body.links.length > 0)) {
      const bound = upsertMemoryWithProvenance(deps, auth, body, { compartmentId, effectiveSpaceId, provenance, confidence });
      if (!bound.ok) return c.json({ error: bound.error }, bound.status);
      return c.json({ entry: bound.entry, ...(bound.edges.length > 0 ? { edges: bound.edges } : {}) }, 201);
    }
    try {
      const entry = deps.memoryStore.upsertEntry({
        id: body.id, lineageId: body.lineageId, compartmentId, scope: body.scope, spaceId: effectiveSpaceId,
        conversationId: body.conversationId ?? null, botId: body.botId ?? null, layer: body.layer,
        title: body.title, content: body.content, validFromMs: body.validFromMs, validToMs: body.validToMs,
        expiresAtMs: body.expiresAtMs, provenance, worldScope: body.worldScope, evidenceQuote: body.evidenceQuote,
        sourceRef: body.sourceRef, confidence, pinned: body.pinned, decayScore: body.decayScore,
        tags: body.tags, truthRecordId: body.truthRecordId, truthVerified: false,
      });
      deps.store.emitEvent({
        type: "memory.upserted", spaceId: entry.spaceId ?? null, entityId: entry.id,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: { compartmentId: entry.compartmentId, scope: entry.scope, layer: entry.layer, revision: entry.revision, ...(entry.botId ? { botId: entry.botId } : {}) },
      });
      return c.json({ entry }, 201);
    } catch (err) {
      if (err instanceof CompartmentShreddedError) return c.json({ error: err.message }, 410);
      if (err instanceof MemoryArchivedError) return c.json({ error: err.message }, 409);
      if (err instanceof MemorySuppressedError) return c.json({ error: "MemorySuppressed" }, 409);
      if (err instanceof MemoryValidationError) return c.json({ error: err.message }, 400);
      return c.json({ error: err instanceof Error ? err.message : "MemoryUpsertFailed" }, 400);
    }
  });

  const handleAssembleWindow = (
    auth: DaemonVariables["auth"],
    params: z.infer<typeof AssembleWindowBodySchema>,
  ) => {
    const resolved = resolveMemoryReadAccess(deps, auth, params);
    if (!resolved.ok) return resolved;
    try {
      const budgets = computeMemoryBudgets(params.contextWindowTokens);
      const l0 = deps.memoryStore.assembleL0(params.contextWindowTokens, resolved.ctx);
      const l1 = deps.memoryStore.assembleL1(params.contextWindowTokens, resolved.ctx);
      return { ok: true as const, data: { budgets, l0, l1 } };
    } catch (err) {
      if (err instanceof CrossSpaceMemoryAccessError) return { ok: false as const, status: 403 as const, error: err.message };
      if (err instanceof MemoryValidationError) return { ok: false as const, status: 400 as const, error: err.message };
      return { ok: false as const, status: 400 as const, error: err instanceof Error ? err.message : "AssembleWindowFailed" };
    }
  };

  app.get("/api/memory/window", (c) => {
    const rawW = c.req.query("contextWindowTokens");
    const parsedW = rawW ? Number(rawW) : 128_000;
    const rawValidAt = c.req.query("validAtMs");
    const rawAsOf = c.req.query("asOfRecordedMs");
    const parsed = AssembleWindowBodySchema.safeParse({
      contextWindowTokens: Number.isFinite(parsedW) ? Math.floor(parsedW) : 128_000,
      spaceId: c.req.query("spaceId") || undefined,
      conversationId: c.req.query("conversationId") || undefined,
      botId: c.req.query("botId") || undefined,
      callerMode: c.req.query("callerMode") || undefined,
      allowCrossSpace: c.req.query("allowCrossSpace") === "true",
      includeArchived: c.req.query("includeArchived") === "true",
      ...(rawValidAt ? { validAtMs: Number(rawValidAt) } : {}),
      ...(rawAsOf ? { asOfRecordedMs: Number(rawAsOf) } : {}),
    });
    if (!parsed.success) return c.json({ error: "InvalidWindowQuery" }, 400);
    const res = handleAssembleWindow(c.get("auth"), parsed.data);
    if (!res.ok) return c.json({ error: res.error }, res.status);
    return c.json(res.data);
  });

  app.post("/api/memory/window", async (c) => {
    const parsed = await parseJsonBody(c.req.raw, AssembleWindowBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    markSharedSpaceResponse(c, deps, parsed.data.spaceId ?? (parsed.data.targetSpaceIds?.length === 1 ? parsed.data.targetSpaceIds[0] : null));
    const res = handleAssembleWindow(c.get("auth"), parsed.data);
    if (!res.ok) return c.json({ error: res.error }, res.status);
    return c.json(res.data);
  });

  app.post("/api/memory/search", async (c) => {
    const auth = c.get("auth");
    const parsed = await parseJsonBody(c.req.raw, SearchMemoryBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const body = parsed.data;
    markSharedSpaceResponse(c, deps, body.spaceId ?? (body.targetSpaceIds?.length === 1 ? body.targetSpaceIds[0] : null));
    const resolved = resolveMemoryReadAccess(deps, auth, body);
    if (!resolved.ok) return c.json({ error: resolved.error }, resolved.status);

    try {
      if (body.expandLineage) {
        const exp = searchMemoryWithLineageExpansion(deps, resolved, body);
        if (!exp.ok) return c.json({ error: exp.error }, exp.status);
        return c.json({ hits: exp.hits });
      }
      const hits = deps.memoryStore.searchMemory(
        {
          query: body.query, limit: body.limit, layers: body.layers, scopes: body.scopes,
          includeHistory: body.includeHistory, includeArchived: body.includeArchived,
          validAtMs: body.validAtMs, asOfRecordedMs: body.asOfRecordedMs,
        },
        resolved.ctx,
      );
      return c.json({ hits });
    } catch (err) {
      if (err instanceof CrossSpaceMemoryAccessError) return c.json({ error: err.message }, 403);
      return c.json({ error: err instanceof Error ? err.message : "MemorySearchFailed" }, 400);
    }
  });

  app.post("/api/memory/suppress", async (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: memory suppression requires human authority" }, 403);
    }
    const parsed = await parseJsonBody(c.req.raw, SuppressMemoryBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const body = parsed.data;
    if (body.compartmentId && isReservedCompartmentId(body.compartmentId)) {
      return c.json({ error: "ReservedCompartmentId" }, 403);
    }

    const scopeCheck = resolveAuthorizedSpaceId(auth, body.spaceId);
    if (!scopeCheck.ok) return c.json({ error: scopeCheck.error }, scopeCheck.status);
    const effectiveSpaceId =
      (body.scope === "global" || body.scope === "bot") && body.spaceId === undefined ? null : scopeCheck.spaceId;
    const sharedSupErr = getSharedSpaceNonSpaceWriteError(deps, effectiveSpaceId, body.scope);
    if (sharedSupErr) return c.json({ error: sharedSupErr }, 403);
    markSharedSpaceResponse(c, deps, effectiveSpaceId);

    let compartmentId: string;
    if (body.scope === "bot") {
      if (!isUnrestrictedHuman(auth)) {
        return c.json({ error: "SovereignGateDenied: bot suppression requires unrestricted human authority" }, 403);
      }
      if (!body.botId) return c.json({ error: "BotIdRequired: scope 'bot' requires a registered botId" }, 400);
      if (effectiveSpaceId !== null) return c.json({ error: "ScopeMismatch: scope 'bot' must not bind spaceId" }, 400);
      const bot = deps.store.bots.getBot(body.botId);
      if (!bot) return c.json({ error: `BotNotFound: '${body.botId}'` }, 404);
      if (isBotCompartmentShredded(deps, bot)) return c.json({ error: `CompartmentShredded: bot '${bot.id}'` }, 410);
      if (body.compartmentId && body.compartmentId !== bot.compartmentId) {
        return c.json({ error: "CompartmentMismatch: compartmentId does not match bot" }, 403);
      }
      compartmentId = bot.compartmentId;
    } else if (body.scope === "botInSpace") {
      if (!body.botId) return c.json({ error: "BotIdRequired: scope 'botInSpace' requires a registered botId" }, 400);
      if (effectiveSpaceId === null) return c.json({ error: "SpaceIdRequired: scope 'botInSpace' requires spaceId" }, 400);
      const space = deps.store.getSpace(effectiveSpaceId);
      if (!space) return c.json({ error: "SpaceNotFound" }, 404);
      if (isSpaceCompartmentShredded(deps, space)) return c.json({ error: "CompartmentShredded" }, 410);
      if (!isUnrestrictedHuman(auth)) {
        const mounted = deps.store.bots.listSpaceBots(effectiveSpaceId).some((sb) => sb.botId === body.botId);
        if (!mounted) return c.json({ error: "BotNotMountedInSpace" }, 403);
      }
      const bot = deps.store.bots.getBot(body.botId);
      if (!bot) return c.json({ error: `BotNotFound: '${body.botId}'` }, 404);
      if (isBotCompartmentShredded(deps, bot)) return c.json({ error: "CompartmentShredded" }, 410);
      if (body.compartmentId && body.compartmentId !== space.compartmentId) {
        return c.json({ error: "CompartmentMismatch: compartmentId does not match space" }, 403);
      }
      compartmentId = space.compartmentId;
    } else if (effectiveSpaceId !== null) {
      const space = deps.store.getSpace(effectiveSpaceId);
      if (!space) return c.json({ error: "SpaceNotFound" }, 404);
      if (isSpaceCompartmentShredded(deps, space)) return c.json({ error: "CompartmentShredded" }, 410);
      if (body.compartmentId && body.compartmentId !== space.compartmentId) return c.json({ error: "CompartmentMismatch: compartmentId does not match space" }, 403);
      compartmentId = space.compartmentId;
    } else {
      if (!isUnrestrictedHuman(auth)) {
        return c.json({ error: "SovereignGateDenied: global suppression requires unrestricted human authority" }, 403);
      }
      compartmentId = body.compartmentId ?? "cmp_global";
      if (isReservedCompartmentId(compartmentId)) return c.json({ error: "ReservedCompartmentId" }, 403);
      if (deps.store.getSpaceByCompartment(compartmentId) || deps.store.bots.getBotByCompartment(compartmentId)) {
        return c.json(
          { error: "CompartmentMismatch: global suppression cannot target a Space- or Bot-owned compartment" },
          403,
        );
      }
    }

    if (
      deps.memoryStore.isCompartmentShredded(compartmentId) ||
      deps.store.isCompartmentShredded(compartmentId) ||
      deps.store.getPendingShredCompartment(compartmentId) !== null
    ) {
      return c.json({ error: `CompartmentShredded: compartment '${compartmentId}' was crypto-shredded` }, 410);
    }

    try {
      const suppression = deps.memoryStore.addSuppression({
        id: body.id,
        compartmentId,
        scope: body.scope,
        spaceId: effectiveSpaceId,
        conversationId: body.conversationId ?? null,
        botId: body.botId ?? null,
        topicPattern: body.topicPattern,
        reason: body.reason,
        createdBy: deriveActorId(auth),
        blockAllProvenance: body.blockAllProvenance,
      });
      deps.store.emitEvent({
        type: "memory.suppressed",
        spaceId: effectiveSpaceId,
        entityId: suppression.id,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: {
          compartmentId: suppression.compartmentId,
          scope: suppression.scope,
          blockAllProvenance: suppression.blockAllProvenance,
          ...(suppression.botId ? { botId: suppression.botId } : {}),
        },
      });
      return c.json({ suppression }, 201);
    } catch (err) {
      if (err instanceof CompartmentShreddedError) return c.json({ error: err.message }, 410);
      return c.json({ error: err instanceof Error ? err.message : "SuppressMemoryFailed" }, 400);
    }
  });

  app.get("/api/memory/suppressions", (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: reading suppression rules requires human authority" }, 403);
    }
    const excl = collectLiveMemoryExclusions(deps);
    const exclCmps = new Set(excl.excludedCompartmentIds ?? []);
    const exclBots = new Set(excl.excludedBotIds ?? []);
    const all = deps.memoryStore
      .listSuppressions({ includeInactive: c.req.query("includeInactive") === "true" })
      .filter((s) => !exclCmps.has(s.compartmentId) && !(s.botId && exclBots.has(s.botId)));
    if (isUnrestrictedHuman(auth)) {
      c.set("sharedSpaceId", PRE_REDACTED_SENTINEL_SPACE_ID);
      return c.json({ suppressions: all.map((s) => redactBySpaceScope(deps, auth, s, s.spaceId ?? deps.store.getSpaceByCompartment(s.compartmentId)?.id)) });
    }
    if (!auth.spaceId) return c.json({ suppressions: [] });
    return c.json({ suppressions: all.filter((s) => s.spaceId === auth.spaceId) });
  });

  app.get("/api/memory/access-log", (c) => {
    const auth = c.get("auth");
    const crossSpaceOnly = c.req.query("crossSpaceOnly") === "true";
    const rawLimit = Number(c.req.query("limit") ?? "100");
    const limit = Number.isFinite(rawLimit) ? Math.min(1000, Math.max(1, Math.floor(rawLimit))) : 100;
    const entries = deps.memoryStore.queryAccessLog({ crossSpaceOnly, limit });
    if (isUnrestrictedHuman(auth)) return c.json({ entries });
    if (!auth.spaceId) return c.json({ entries: [] });
    return c.json({
      entries: entries.filter((e) => e.callerSpaceId === auth.spaceId || e.targetSpaceId === auth.spaceId),
    });
  });

  app.post("/api/memory/checkpoints", async (c) => {
    const auth = c.get("auth");
    const parsed = await parseJsonBody(c.req.raw, SaveCheckpointBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const scopeCheck = resolveAuthorizedSpaceId(auth, parsed.data.spaceId);
    if (!scopeCheck.ok) return c.json({ error: scopeCheck.error }, scopeCheck.status);
    const touched: string[] = [];
    if (scopeCheck.spaceId) {
      const space = deps.store.getSpace(scopeCheck.spaceId);
      if (!space) return c.json({ error: "SpaceNotFound" }, 404);
      markSharedSpaceResponse(c, deps, space.id);
      if (isSpaceCompartmentShredded(deps, space)) {
        return c.json({ error: `CompartmentShredded: compartment '${space.compartmentId}' was crypto-shredded` }, 410);
      }
      touched.push(space.compartmentId);
    }
    try {
      const checkpoint = deps.memoryStore.saveCheckpoint({
        conversationId: parsed.data.conversationId,
        spaceId: scopeCheck.spaceId,
        summaryText: parsed.data.summaryText,
        snapshot: parsed.data.snapshot,
        touchedCompartments: touched,
      });
      return c.json({ checkpoint }, 201);
    } catch (err) {
      if (err instanceof CompartmentShreddedError) return c.json({ error: err.message }, 410);
      if (err instanceof CrossSpaceCheckpointError) return c.json({ error: err.message }, 403);
      return c.json({ error: err instanceof Error ? err.message : "SaveCheckpointFailed" }, 400);
    }
  });

  app.get("/api/memory/checkpoints/:conversationId", (c) => {
    const auth = c.get("auth");
    const cp = deps.memoryStore.getCheckpoint(c.req.param("conversationId"));
    if (!cp || (!isUnrestrictedHuman(auth) && cp.spaceId !== auth.spaceId)) {
      return c.json({ error: "CheckpointNotFound" }, 404);
    }
    return c.json({ checkpoint: cp });
  });

  app.get("/api/memory/:id", (c) => {
    const callerModeParam = c.req.query("callerMode") || undefined;
    const callerMode = callerModeParam ? MemoryCallerModeSchema.safeParse(callerModeParam) : null;
    if (callerMode && !callerMode.success) return c.json({ error: "InvalidCallerMode" }, 400);
    const includeArchived = c.req.query("includeArchived") === "true";
    const resolved = resolveMemoryReadAccess(deps, c.get("auth"), {
      spaceId: c.req.query("spaceId") || undefined,
      conversationId: c.req.query("conversationId") || null,
      botId: c.req.query("botId") || null,
      callerMode: callerMode?.data,
      allowCrossSpace: c.req.query("allowCrossSpace") === "true",
      includeArchived,
    });
    if (!resolved.ok) return c.json({ error: resolved.error }, resolved.status);

    try {
      const entry = deps.memoryStore.openMemory(c.req.param("id"), resolved.ctx, {
        includeExpired: c.req.query("includeExpired") === "true",
        includeHistory: c.req.query("includeHistory") === "true",
        includeArchived,
      });
      if (!entry) return c.json({ error: "MemoryNotFound" }, 404);
      return c.json({ entry });
    } catch (err) {
      if (err instanceof CrossSpaceMemoryAccessError) return c.json({ error: err.message }, 403);
      return c.json({ error: err instanceof Error ? err.message : "OpenMemoryFailed" }, 400);
    }
  });

  app.get("/api/memory/:id/evidence", (c) => {
    const callerModeParam = c.req.query("callerMode") || undefined;
    const callerMode = callerModeParam ? MemoryCallerModeSchema.safeParse(callerModeParam) : null;
    if (callerMode && !callerMode.success) return c.json({ error: "InvalidCallerMode" }, 400);
    const includeArchived = c.req.query("includeArchived") === "true";
    const resolved = resolveMemoryReadAccess(deps, c.get("auth"), {
      spaceId: c.req.query("spaceId") || undefined,
      conversationId: c.req.query("conversationId") || null,
      botId: c.req.query("botId") || null,
      callerMode: callerMode?.data,
      allowCrossSpace: c.req.query("allowCrossSpace") === "true",
      includeArchived,
    });
    if (!resolved.ok) return c.json({ error: resolved.error }, resolved.status);

    try {
      const evidence = deps.memoryStore.readMemoryEvidence(c.req.param("id"), resolved.ctx, {
        includeExpired: c.req.query("includeExpired") === "true",
        includeHistory: c.req.query("includeHistory") === "true",
        includeArchived,
      });
      if (!evidence) return c.json({ error: "MemoryNotFound" }, 404);
      return c.json({ evidence });
    } catch (err) {
      if (err instanceof CrossSpaceMemoryAccessError) return c.json({ error: err.message }, 403);
      return c.json({ error: err instanceof Error ? err.message : "ReadEvidenceFailed" }, 400);
    }
  });
}
