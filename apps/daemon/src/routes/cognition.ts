import type { Context, Hono } from "hono";
import { z } from "zod";
import {
  buildComparisonSamples,
  buildFolderIcebreakerProposal,
  buildReflectionDigest,
  buildResumeContext,
  buildSituationFrame,
  createLivingSynthesis,
  PREDICATE_ONTOLOGY,
  PreferenceAuthError,
  PreferenceValidationError,
  renderSituationFrameDynamicSlot,
  reviseSynthesis,
  shouldOfferComparisonSamples,
  SynthesisLineHashMismatchError,
  SynthesisProtectedLineError,
  SynthesisRetirementLimitError,
  SynthesisRevisionConflictError,
  type SynthesisRevisionOp,
  type SynthesisSectionKey,
  type TensionCardHit,
} from "../../../../packages/cognition/src/index.ts";
import {
  IdSchema,
  LIVING_SYNTHESIS_SECTIONS,
  NonNegativeEpochMsSchema,
  PreferenceDimensionSchema,
  ReflectionWindowKindSchema,
  ShortHashSchema,
  SpaceIdSchema,
  TensionPredicateSchema,
} from "../../../../packages/contracts/src/index.ts";
import { PlainFolderPort } from "../../../../packages/ports/src/fs/index.ts";
import { getRequestRemoteAddress } from "../http-bridge.ts";
import { isSpaceCompartmentShredded } from "../runtime/basis.ts";
import { collectExcludedTensionCompartmentIds, resolveMemoryReadAccess } from "../runtime/bot-turn.ts";
import { listSharedSpaceIds, markSharedSpaceResponse } from "../security/shared-space-policy.ts";
import { scanMountedFoldersReadOnly } from "../services/folder-snapshot.ts";
import { resolveCognitionQueries } from "../stores/cognition-queries.ts";
import type {
  AuthSecurityDeps,
  DaemonVariables,
  RouteMemoryWikiDeps,
  RouteNotesDeps,
  RouteStorageCoreDeps,
} from "../types.ts";

type CognitionRouteDeps = Pick<RouteStorageCoreDeps, "kernel" | "store" | "nowMs"> &
  Pick<AuthSecurityDeps, "kekManager"> &
  Pick<
    RouteMemoryWikiDeps,
    | "memoryStore"
    | "cognitionQueries"
    | "commitmentStore"
    | "preferenceRecorder"
    | "synthesisStore"
    | "tensionStore"
  > &
  Pick<RouteNotesDeps, "folderSnapshotProvider">;
import {
  containsForbiddenClientAuthField,
  deriveActorId,
  isUnrestrictedHuman,
  parseJsonBody,
  readRawJsonBody,
  resolveAuthorizedSpaceId,
} from "./helpers.ts";

const CreatePreferenceSamplesBodySchema = z
  .object({
    dimension: PreferenceDimensionSchema.optional(),
    feedbackText: z.string().trim().min(1).max(2000).optional(),
    promptContext: z.string().trim().min(1).max(1000),
    topic: z.string().trim().min(1).max(160).optional(),
    corePoint: z.string().trim().min(1).max(400).optional(),
    sampleCount: z.union([z.literal(2), z.literal(3)]).optional(),
    locale: z.enum(["zh", "en"]).optional(),
  })
  .strict();

const ChoosePreferenceSampleBodySchema = z
  .object({
    sampleSetId: IdSchema,
    chosenSampleId: IdSchema,
    userRemark: z.string().trim().max(500).optional(),
    applicableConditions: z.array(z.string().trim().min(1).max(160)).max(6).optional(),
    exclusionBoundaries: z.array(z.string().trim().min(1).max(160)).max(6).optional(),
    explicitPermanentConfirm: z.boolean().optional(),
    promotionMode: z.enum(["trial", "immediate"]).optional(),
    layer: z.enum(["L0", "L1"]).optional(),
  })
  .strict();

const PromotePreferenceSampleBodySchema = z
  .object({
    dimension: PreferenceDimensionSchema,
    level: z.string().trim().min(1).max(64),
    recurrenceCount: z.number().int().min(1).max(100).optional(),
    explicitPermanentConfirm: z.boolean().optional(),
    applicableConditions: z.array(z.string().trim().min(1).max(160)).max(6).optional(),
    exclusionBoundaries: z.array(z.string().trim().min(1).max(160)).max(6).optional(),
    userRemark: z.string().trim().max(500).optional(),
    evidenceQuote: z.string().trim().min(1).max(1500).optional(),
    sourceRef: z.string().trim().min(1).max(256).optional(),
  })
  .strict();

const IcebreakBodySchema = z
  .object({
    tokenBudget: z.number().int().min(300).max(16_000).optional(),
    maxExcerptFiles: z.number().int().min(1).max(12).optional(),
    saveSynthesis: z.boolean().default(false),
    locale: z.enum(["zh", "en"]).optional(),
  })
  .strict();

const FORBIDDEN_PREF_FIELDS = new Set(["isHuman", "selfStated", "bypassAuth", "authenticated", "provenance"]);

function hasForbiddenPrefField(raw: unknown): string | null {
  const baseHit = containsForbiddenClientAuthField(raw);
  if (baseHit) return baseHit;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  for (const key of Object.keys(raw as Record<string, unknown>)) {
    if (FORBIDDEN_PREF_FIELDS.has(key)) return key;
  }
  return null;
}

const SectionKeySchema = z.enum(LIVING_SYNTHESIS_SECTIONS);

const SituationBodySchema = z
  .object({
    sinceMs: NonNegativeEpochMsSchema.optional(),
    activeBlockers: z.array(z.string().trim().min(1).max(160)).max(6).optional(),
  })
  .strict();

/** Strictly omits humanStated/userStated — always derived server-side from DaemonAuthContext. */
const HttpSynthesisLineDraftSchema = z
  .object({
    id: IdSchema.optional(),
    text: z.string().trim().min(1).max(1000),
    evidenceQuote: z.string().trim().min(1).max(1000),
  })
  .strict();

const CreateSynthesisBodySchema = z
  .object({
    id: IdSchema.optional(),
    sections: z
      .object({
        goalAndJudgment: z.array(HttpSynthesisLineDraftSchema).max(64).optional(),
        verifiedFacts: z.array(HttpSynthesisLineDraftSchema).max(128).optional(),
        openTensions: z.array(HttpSynthesisLineDraftSchema).max(64).optional(),
        rejectedOptions: z.array(HttpSynthesisLineDraftSchema).max(64).optional(),
        blockersAndNextStep: z.array(HttpSynthesisLineDraftSchema).max(64).optional(),
        knownGaps: z.array(HttpSynthesisLineDraftSchema).max(64).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

/** Strictly omits humanStated/userStated/explicitHumanOverride — derived server-side from DaemonAuthContext. */
const HttpSynthesisOpSchema = z.discriminatedUnion("op", [
  z
    .object({
      op: z.literal("add"),
      section: SectionKeySchema,
      id: IdSchema.optional(),
      text: z.string().trim().min(1).max(1000),
      evidenceQuote: z.string().trim().min(1).max(1000),
    })
    .strict(),
  z
    .object({
      op: z.literal("update"),
      section: SectionKeySchema,
      lineId: IdSchema,
      expectedLineHash: ShortHashSchema,
      text: z.string().trim().min(1).max(1000),
      evidenceQuote: z.string().trim().min(1).max(1000).optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal("retire"),
      section: SectionKeySchema,
      lineId: IdSchema,
      expectedLineHash: ShortHashSchema,
      reason: z.string().trim().min(1).max(500).optional(),
    })
    .strict(),
]);

const ReviseSynthesisBodySchema = z
  .object({
    expectedBaseRevision: z.number().int().min(1).optional(),
    operations: z.array(HttpSynthesisOpSchema).min(1).max(64),
    maxRetirementRatio: z.number().min(0).max(1).optional(),
    onProtectedConflict: z.enum(["reject", "preserve"]).default("reject"),
  })
  .strict();

const TensionExtractBodySchema = z
  .object({
    candidates: z
      .array(
        z
          .object({
            predicate: TensionPredicateSchema,
            deNounedSkeleton: z.string().trim().min(8).max(512).optional(),
            anchor: z.string().trim().min(1).max(240),
            evidenceQuote: z.string().trim().min(1).max(1000),
            confidence: z.number().min(0).max(1).optional(),
            silenceThreshold: z.number().min(0).max(1).optional(),
          })
          .strict(),
      )
      .max(8)
      .optional(),
    sessionNotes: z
      .array(
        z
          .object({
            anchor: z.string().trim().min(1).max(240),
            text: z.string().trim().min(1).max(4000),
            evidenceQuote: z.string().trim().min(1).max(1000).optional(),
          })
          .strict(),
      )
      .max(16)
      .optional(),
    includeDeliberations: z.boolean().default(true),
    includeSynthesis: z.boolean().default(true),
    maxCards: z.number().int().min(1).max(3).default(3),
  })
  .strict();

const RetrieveTensionsBodySchema = z
  .object({
    text: z.string().trim().min(1).max(4000).optional(),
    predicate: TensionPredicateSchema.optional(),
    spaceId: SpaceIdSchema.optional(),
    excludeSpaceId: SpaceIdSchema.optional(),
    crossSpace: z.boolean().default(false),
    discloseSourceAnchors: z.boolean().default(false),
    minScore: z.number().min(0).max(1).optional(),
    limit: z.number().int().min(1).max(20).default(5),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (!v.text && !v.predicate) {
      ctx.addIssue({ code: "custom", message: "Either 'text' or 'predicate' is required" });
    }
  });

export function redactCrossSpaceTensionHits(params: {
  hits: readonly TensionCardHit[];
  callerSpaceId: string | null;
  discloseSourceAnchors: boolean;
}) {
  return params.hits.map((hit) => {
    const isCrossSpace = params.callerSpaceId === null || hit.card.spaceId !== params.callerSpaceId;
    if (!isCrossSpace || params.discloseSourceAnchors) {
      return {
        ...hit,
        crossSpace: isCrossSpace,
        sourceDisclosed: true,
      };
    }
    return {
      ...hit,
      sharedKeywords: [],
      crossSpace: true,
      sourceDisclosed: false,
      card: {
        ...hit.card,
        id: "[REDACTED_CROSS_SPACE_ID]",
        spaceId: "[REDACTED_CROSS_SPACE]",
        compartmentId: "[REDACTED]",
        deNounedSkeleton: PREDICATE_ONTOLOGY[hit.card.predicate].canonicalSkeleton,
        anchor: "[REDACTED_SOURCE_ANCHOR]",
        evidenceQuote: "[REDACTED_CROSS_SPACE_EVIDENCE]",
        createdAtMs: 0,
      },
    };
  });
}

export function registerCognitionRoutes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: CognitionRouteDeps,
): void {
  const buildSpaceSituation = (
    spaceId: string,
    opts?: { sinceMs?: number; activeBlockers?: string[] },
  ) => {
    const space = deps.store.getSpace(spaceId);
    if (!space) return null;
    const t0 = performance.now();
    const frame = buildSituationFrame({
      spaceId: space.id,
      nowMs: deps.nowMs(),
      mountedFolders: space.mountedFolders,
      folderProvider: deps.folderSnapshotProvider,
      sinceMs: opts?.sinceMs,
      mandates: deps.store.listMandates(space.id),
      commitments: deps.commitmentStore.listCommitments({ spaceId: space.id }),
      deliberations: deps.store.listDeliberations(space.id),
      activeBlockers: opts?.activeBlockers,
    });
    const elapsedMs = Number((performance.now() - t0).toFixed(2));
    return renderSituationFrameDynamicSlot(frame, elapsedMs);
  };

  app.get("/api/spaces/:id/situation", (c) => {
    const spaceId = c.req.param("id");
    const scope = resolveAuthorizedSpaceId(c.get("auth"), spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const rawSince = c.req.query("sinceMs");
    const sinceMs = rawSince && /^\d+$/.test(rawSince) ? Number(rawSince) : undefined;
    const slot = buildSpaceSituation(spaceId, { sinceMs });
    if (!slot) return c.json({ error: "SpaceNotFound" }, 404);
    return c.json(slot);
  });

  app.post("/api/spaces/:id/situation", async (c) => {
    const spaceId = c.req.param("id");
    const scope = resolveAuthorizedSpaceId(c.get("auth"), spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const parsed = await parseJsonBody(c.req.raw, SituationBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const slot = buildSpaceSituation(spaceId, parsed.data);
    if (!slot) return c.json({ error: "SpaceNotFound" }, 404);
    return c.json(slot);
  });

  const resolveActiveSpace = (c: Context<{ Variables: DaemonVariables }>, spaceId: string | undefined) => {
    if (!spaceId) return { ok: false as const, res: c.json({ error: "SpaceNotFound" }, 404) };
    const scope = resolveAuthorizedSpaceId(c.get("auth"), spaceId);
    if (!scope.ok) return { ok: false as const, res: c.json({ error: scope.error }, scope.status) };
    const space = deps.store.getSpace(spaceId);
    if (!space) return { ok: false as const, res: c.json({ error: "SpaceNotFound" }, 404) };
    if (isSpaceCompartmentShredded(deps, space)) {
      return { ok: false as const, res: c.json({ error: `CompartmentShredded: space '${space.id}' was crypto-shredded` }, 410) };
    }
    return { ok: true as const, space };
  };

  // --- Living Synthesis (server-derived humanStated & explicitHumanOverride) ---
  app.get("/api/spaces/:id/synthesis", (c) => {
    const sp = resolveActiveSpace(c, c.req.param("id"));
    if (!sp.ok) return sp.res;
    const latest = deps.synthesisStore.getLatest(sp.space.id);
    if (c.req.query("history") === "true") {
      return c.json({ synthesis: latest, history: deps.synthesisStore.getHistory(sp.space.id) });
    }
    return c.json({ synthesis: latest });
  });

  app.get("/api/spaces/:id/synthesis/resume", (c) => {
    const auth = c.get("auth");
    const sp = resolveActiveSpace(c, c.req.param("id"));
    if (!sp.ok) return sp.res;
    const spaceId = sp.space.id;

    const latest = deps.synthesisStore.getLatest(spaceId);
    if (!latest) return c.json({ error: "SynthesisNotFound" }, 404);

    const rawW = Number(c.req.query("contextWindowTokens") ?? "128000");
    const contextWindowTokens = Number.isFinite(rawW) && rawW >= 1000 ? Math.floor(rawW) : 128_000;
    const access = resolveMemoryReadAccess(deps, auth, { spaceId, allowCrossSpace: false });
    if (!access.ok) return c.json({ error: access.error }, access.status);
    const l0 = deps.memoryStore.assembleL0(contextWindowTokens, access.ctx);
    const includeSituation = c.req.query("includeSituation") !== "false";
    const sit = includeSituation ? buildSpaceSituation(spaceId) : null;
    const resume = buildResumeContext({
      synthesis: latest,
      l0Text: l0.text,
      l0Entries: l0.entries,
      situationFrame: sit?.frame,
    });
    return c.json({ resume, l0, situationFrame: sit?.frame ?? null });
  });

  app.post("/api/spaces/:id/synthesis", async (c) => {
    const auth = c.get("auth");
    const sp = resolveActiveSpace(c, c.req.param("id"));
    if (!sp.ok) return sp.res;
    const space = sp.space;

    const rawRead = await readRawJsonBody(c.req.raw);
    if (!rawRead.ok) return c.json({ error: rawRead.error }, 400);
    const forbiddenField = containsForbiddenClientAuthField(rawRead.raw);
    if (forbiddenField) {
      return c.json(
        {
          error: `SovereignGateDenied: client-supplied '${forbiddenField}' is forbidden; authority flags are derived strictly from server auth context`,
        },
        403,
      );
    }

    const parsed = CreateSynthesisBodySchema.safeParse(rawRead.raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return c.json({ error: `ValidationError: ${issue?.path.join(".") || "body"} ${issue?.message ?? "invalid"}` }, 400);
    }

    const derivedHumanStated = auth.isHuman === true;
    const sections: Partial<Record<SynthesisSectionKey, Array<{ id?: string; text: string; evidenceQuote: string; humanStated: boolean }>>> = {};
    if (parsed.data.sections) {
      for (const sec of LIVING_SYNTHESIS_SECTIONS) {
        const drafts = parsed.data.sections[sec];
        if (drafts) {
          sections[sec] = drafts.map((d) => ({
            id: d.id,
            text: d.text,
            evidenceQuote: d.evidenceQuote,
            humanStated: derivedHumanStated,
          }));
        }
      }
    }

    try {
      const created = createLivingSynthesis({
        id: parsed.data.id,
        spaceId: space.id,
        compartmentId: space.compartmentId,
        nowMs: deps.nowMs(),
        sections,
      });
      const saved = deps.synthesisStore.save(created);
      deps.store.emitEvent({
        type: "synthesis.created",
        spaceId: space.id,
        entityId: saved.id,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: { revision: saved.revision },
      });
      return c.json({ synthesis: saved }, 201);
    } catch (err) {
      if (err instanceof SynthesisRevisionConflictError) return c.json({ error: err.message }, 409);
      return c.json({ error: err instanceof Error ? err.message : "CreateSynthesisFailed" }, 400);
    }
  });

  const handleSynthesisRevision = async (
    c: Context<{ Variables: DaemonVariables }>,
    allowHumanOverrideRoute: boolean,
  ) => {
    const auth = c.get("auth");
    if (allowHumanOverrideRoute && !auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: synthesis override requires human authority" }, 403);
    }
    const sp = resolveActiveSpace(c, c.req.param("id"));
    if (!sp.ok) return sp.res;
    const space = sp.space;

    const rawRead = await readRawJsonBody(c.req.raw);
    if (!rawRead.ok) return c.json({ error: rawRead.error }, 400);
    const forbiddenField = containsForbiddenClientAuthField(rawRead.raw);
    if (forbiddenField) {
      return c.json(
        {
          error: `SovereignGateDenied: client-supplied '${forbiddenField}' is forbidden; authority flags are derived strictly from server auth context`,
        },
        403,
      );
    }

    const parsed = ReviseSynthesisBodySchema.safeParse(rawRead.raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return c.json({ error: `ValidationError: ${issue?.path.join(".") || "body"} ${issue?.message ?? "invalid"}` }, 400);
    }

    const current = deps.synthesisStore.getLatest(space.id);
    if (!current) return c.json({ error: "SynthesisNotFound" }, 404);

    // Server-derived authority flags: ZERO trust in client booleans!
    const derivedHumanStated = auth.isHuman === true;
    const derivedExplicitOverride = allowHumanOverrideRoute && auth.isHuman === true;
    const ops: SynthesisRevisionOp[] = parsed.data.operations.map((op) => {
      if (op.op === "add") {
        return {
          op: "add",
          section: op.section,
          id: op.id,
          text: op.text,
          evidenceQuote: op.evidenceQuote,
          humanStated: derivedHumanStated,
        };
      }
      if (op.op === "update") {
        return {
          op: "update",
          section: op.section,
          lineId: op.lineId,
          expectedLineHash: op.expectedLineHash,
          text: op.text,
          evidenceQuote: op.evidenceQuote,
          explicitHumanOverride: derivedExplicitOverride,
        };
      }
      return {
        op: "retire",
        section: op.section,
        lineId: op.lineId,
        expectedLineHash: op.expectedLineHash,
        reason: op.reason,
        explicitHumanOverride: derivedExplicitOverride,
      };
    });

    try {
      const revised = reviseSynthesis(current, {
        expectedBaseRevision: parsed.data.expectedBaseRevision,
        operations: ops,
        nowMs: deps.nowMs(),
        maxRetirementRatio: parsed.data.maxRetirementRatio,
        onProtectedConflict: parsed.data.onProtectedConflict,
      });
      const saved = deps.synthesisStore.save(revised.synthesis);
      deps.store.emitEvent({
        type: "synthesis.revised",
        spaceId: space.id,
        entityId: saved.id,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: { revision: saved.revision, stats: revised.stats },
      });
      return c.json({ synthesis: saved, stats: revised.stats });
    } catch (err) {
      if (err instanceof SynthesisProtectedLineError) return c.json({ error: err.message }, 403);
      if (err instanceof SynthesisRevisionConflictError || err instanceof SynthesisLineHashMismatchError) {
        return c.json({ error: err.message }, 409);
      }
      if (err instanceof SynthesisRetirementLimitError) return c.json({ error: err.message }, 422);
      return c.json({ error: err instanceof Error ? err.message : "ReviseSynthesisFailed" }, 400);
    }
  };

  app.post("/api/spaces/:id/synthesis/revise", (c) => handleSynthesisRevision(c, false));
  app.post("/api/spaces/:id/synthesis/override", (c) => handleSynthesisRevision(c, true));

  // --- TensionCards (extract + cross-space redacted retrieval) ---
  app.get("/api/spaces/:id/tensions", (c) => {
    const sp = resolveActiveSpace(c, c.req.param("id"));
    if (!sp.ok) return sp.res;

    const rawPred = c.req.query("predicate");
    if (rawPred && !TensionPredicateSchema.safeParse(rawPred).success) {
      return c.json({ error: "InvalidPredicate" }, 400);
    }
    const cards = deps.tensionStore.listCards({
      spaceId: sp.space.id,
      predicate: rawPred ? TensionPredicateSchema.parse(rawPred) : undefined,
    });
    return c.json({ cards });
  });

  app.post("/api/spaces/:id/tensions/extract", async (c) => {
    const sp = resolveActiveSpace(c, c.req.param("id"));
    if (!sp.ok) return sp.res;
    const space = sp.space;

    const parsed = await parseJsonBody(c.req.raw, TensionExtractBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const body = parsed.data;

    const auth = c.get("auth");
    const allowCustomSkeleton = isUnrestrictedHuman(auth);
    try {
      const cards = deps.tensionStore.extractAndSaveWrapUp({
        spaceId: space.id,
        compartmentId: space.compartmentId,
        nowMs: deps.nowMs(),
        candidates: body.candidates?.map((cand) => ({
          ...cand,
          id: undefined,
          deNounedSkeleton: allowCustomSkeleton
            ? cand.deNounedSkeleton
            : PREDICATE_ONTOLOGY[cand.predicate].canonicalSkeleton,
          spaceId: space.id,
          compartmentId: space.compartmentId,
        })),
        sessionNotes: body.sessionNotes,
        deliberations: body.includeDeliberations ? deps.store.listDeliberations(space.id) : undefined,
        synthesis: body.includeSynthesis ? (deps.synthesisStore.getLatest(space.id) ?? undefined) : undefined,
        maxCards: body.maxCards,
      });
      deps.store.emitEvent({
        type: "tension.extracted",
        spaceId: space.id,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: { count: cards.length, predicates: cards.map((card) => card.predicate) },
      });
      return c.json({ cards }, 201);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "ExtractTensionsFailed" }, 400);
    }
  });

  const handleRetrieveTensions = async (
    c: Context<{ Variables: DaemonVariables }>,
    routeSpaceId?: string,
  ) => {
    const auth = c.get("auth");
    const parsed = await parseJsonBody(c.req.raw, RetrieveTensionsBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const body = parsed.data;

    if (body.discloseSourceAnchors && !isUnrestrictedHuman(auth)) {
      return c.json(
        { error: "SovereignGateDenied: cross-space source anchor disclosure requires unrestricted human authority" },
        403,
      );
    }

    const callerSpaceId = routeSpaceId ?? (isUnrestrictedHuman(auth) ? (body.spaceId ?? null) : (auth.spaceId ?? null));
    if (routeSpaceId) {
      const check = resolveAuthorizedSpaceId(auth, routeSpaceId);
      if (!check.ok) return c.json({ error: check.error }, check.status);
    } else if (!isUnrestrictedHuman(auth)) {
      if (!auth.spaceId) {
        return c.json({ error: "SovereignGateDenied: principal lacks bound spaceId" }, 403);
      }
      if (body.spaceId && body.spaceId !== auth.spaceId) {
        return c.json({ error: "CrossSpaceAccessDenied: cannot filter directly to a foreign spaceId" }, 403);
      }
    }

    const checkedSpaceId = routeSpaceId ?? body.spaceId ?? callerSpaceId;
    const checkedSpace = checkedSpaceId ? deps.store.getSpace(checkedSpaceId) : undefined;
    markSharedSpaceResponse(c, deps, checkedSpace?.id);
    if (checkedSpace && isSpaceCompartmentShredded(deps, checkedSpace)) {
      return c.json({ error: `CompartmentShredded: space '${checkedSpace.id}' was crypto-shredded` }, 410);
    }

    const isSharedTarget = checkedSpace?.spaceKind === "shared";
    const crossSpace = isSharedTarget ? false : body.crossSpace === true;
    const querySpaceId = crossSpace ? undefined : (callerSpaceId ?? undefined);
    const excludeSpaceId = crossSpace
      ? (body.excludeSpaceId ?? callerSpaceId ?? undefined)
      : body.excludeSpaceId;

    const discloseSourceAnchors = !isSharedTarget && body.discloseSourceAnchors === true && isUnrestrictedHuman(auth);
    const excludedCompartmentIds = collectExcludedTensionCompartmentIds(deps, {
      includeArchived: !crossSpace && querySpaceId !== undefined,
      includeSharedSpaceId: isSharedTarget ? checkedSpace!.id : null,
    });
    const rawResult = deps.tensionStore.retrieve({
      text: body.text,
      predicate: body.predicate,
      spaceId: querySpaceId,
      excludeSpaceId,
      callerSpaceId,
      canonicalizeCrossSpaceScoring: !discloseSourceAnchors,
      excludedCompartmentIds,
      minScore: body.minScore,
      limit: body.limit,
    });

    const hits = redactCrossSpaceTensionHits({
      hits: rawResult.hits,
      callerSpaceId,
      discloseSourceAnchors,
    });

    return c.json({
      hits,
      silent: hits.length === 0,
      minScoreApplied: rawResult.minScoreApplied,
      inferredPredicates: rawResult.inferredPredicates,
    });
  };

  app.post("/api/tensions/retrieve", (c) => handleRetrieveTensions(c));
  app.post("/api/spaces/:id/tensions/retrieve", (c) => handleRetrieveTensions(c, c.req.param("id")));

  // --- Preference Calibration Comparison Samples (F-01.09) ---
  app.post("/api/spaces/:spaceId/preference-samples", async (c) => {
    const spaceId = c.req.param("spaceId");
    const scope = resolveAuthorizedSpaceId(c.get("auth"), spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    if (isSpaceCompartmentShredded(deps, space)) {
      return c.json({ error: `CompartmentShredded: space '${space.id}' was crypto-shredded` }, 410);
    }

    const parsed = await parseJsonBody(c.req.raw, CreatePreferenceSamplesBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const body = parsed.data;

    const detection = body.feedbackText ? shouldOfferComparisonSamples(body.feedbackText) : null;
    const dimension = body.dimension ?? detection?.suggestedDimension ?? "density";

    try {
      const sampleSet = buildComparisonSamples({
        spaceId: space.id,
        compartmentId: space.compartmentId,
        dimension,
        promptContext: body.promptContext,
        topic: body.topic,
        corePoint: body.corePoint,
        feedbackText: body.feedbackText,
        spaceName: space.name,
        locale: body.locale,
        sampleCount: body.sampleCount,
        nowMs: deps.nowMs(),
      });
      resolveCognitionQueries(deps).insertPreferenceSampleSet(sampleSet);
      return c.json({ sampleSet, detection }, 201);
    } catch (err) {
      if (err instanceof PreferenceValidationError) return c.json({ error: err.message }, 400);
      return c.json({ error: err instanceof Error ? err.message : "BuildSamplesFailed" }, 400);
    }
  });

  app.post("/api/spaces/:spaceId/preference-samples/choose", async (c) => {
    const auth = c.get("auth");
    const spaceId = c.req.param("spaceId");
    const scope = resolveAuthorizedSpaceId(auth, spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    if (isSpaceCompartmentShredded(deps, space)) {
      return c.json({ error: `CompartmentShredded: space '${space.id}' was crypto-shredded` }, 410);
    }

    const rawRead = await readRawJsonBody(c.req.raw);
    if (!rawRead.ok) return c.json({ error: rawRead.error }, 400);
    const forbidden = hasForbiddenPrefField(rawRead.raw);
    if (forbidden) {
      return c.json(
        {
          error: `SovereignGateDenied: client-supplied '${forbidden}' is forbidden; preference authority derives strictly from startup-bound authenticator`,
        },
        403,
      );
    }

    const parsed = ChoosePreferenceSampleBodySchema.safeParse(rawRead.raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return c.json({ error: `ValidationError: ${issue?.path.join(".") || "body"} ${issue?.message ?? "invalid"}` }, 400);
    }

    const sampleSet = resolveCognitionQueries(deps).getPreferenceSampleSet(parsed.data.sampleSetId, space.id);
    if (!sampleSet) return c.json({ error: "PreferenceSampleSetNotFound" }, 404);

    try {
      const verifiedCaller = await deps.preferenceRecorder.authorizeCaller({
        authorization: c.req.header("authorization"),
        tokenHeader: c.req.header("x-silan-token"),
        cookieHeader: c.req.header("cookie"),
        origin: c.req.header("origin"),
        remoteAddress: getRequestRemoteAddress(c.req.raw),
        url: new URL(c.req.url),
        method: c.req.method,
      });
      const recorded = deps.preferenceRecorder.recordSampleChoice({
        sampleSet,
        choice: {
          chosenSampleId: parsed.data.chosenSampleId,
          userRemark: parsed.data.userRemark,
          applicableConditions: parsed.data.applicableConditions,
          exclusionBoundaries: parsed.data.exclusionBoundaries,
          explicitPermanentConfirm: parsed.data.explicitPermanentConfirm,
          promotionMode: parsed.data.promotionMode,
        },
        caller: verifiedCaller,
        layer: parsed.data.layer,
      });
      deps.store.emitEvent({
        type: "preference.recorded",
        spaceId: space.id,
        entityId: recorded.memoryEntry.id,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: { dimension: recorded.dimension, level: recorded.chosenSample.level, promotionStatus: recorded.promotionStatus },
      });
      return c.json(recorded, 201);
    } catch (err) {
      if (err instanceof PreferenceAuthError) return c.json({ error: err.message }, 403);
      if (err instanceof PreferenceValidationError) return c.json({ error: err.message }, 400);
      return c.json({ error: err instanceof Error ? err.message : "RecordPreferenceFailed" }, 400);
    }
  });

  const handlePromotePreference = async (c: Context<{ Variables: DaemonVariables }>) => {
    const sp = resolveActiveSpace(c, c.req.param("spaceId"));
    if (!sp.ok) return sp.res;
    const rawRead = await readRawJsonBody(c.req.raw);
    if (!rawRead.ok) return c.json({ error: rawRead.error }, 400);
    const forbidden = hasForbiddenPrefField(rawRead.raw);
    if (forbidden) {
      return c.json(
        { error: `SovereignGateDenied: client-supplied '${forbidden}' is forbidden; preference authority derives strictly from startup-bound authenticator` },
        403,
      );
    }
    const parsed = PromotePreferenceSampleBodySchema.safeParse(rawRead.raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return c.json({ error: `ValidationError: ${issue?.path.join(".") || "body"} ${issue?.message ?? "invalid"}` }, 400);
    }
    try {
      const verifiedCaller = await deps.preferenceRecorder.authorizeCaller({
        authorization: c.req.header("authorization"),
        tokenHeader: c.req.header("x-silan-token"),
        cookieHeader: c.req.header("cookie"),
        origin: c.req.header("origin"),
        remoteAddress: getRequestRemoteAddress(c.req.raw),
        url: new URL(c.req.url),
        method: c.req.method,
      });
      const promoted = deps.preferenceRecorder.promoteTrialPreference({
        spaceId: sp.space.id,
        compartmentId: sp.space.compartmentId,
        caller: verifiedCaller,
        ...parsed.data,
      });
      deps.store.emitEvent({
        type: "preference.recorded",
        spaceId: sp.space.id,
        entityId: promoted.memoryEntry.id,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: { dimension: parsed.data.dimension, level: parsed.data.level, promoted: promoted.promoted, status: promoted.status },
      });
      return c.json(promoted, 200);
    } catch (err) {
      if (err instanceof PreferenceAuthError) return c.json({ error: err.message }, 403);
      if (err instanceof PreferenceValidationError) return c.json({ error: err.message }, 400);
      return c.json({ error: err instanceof Error ? err.message : "PromotePreferenceFailed" }, 400);
    }
  };
  app.post("/api/spaces/:spaceId/preferences/samples/promote", handlePromotePreference);
  app.post("/api/spaces/:spaceId/preference-samples/promote", handlePromotePreference);

  // --- Periodic Reflection Digest (F-02.09) ---
  const handleReflectionDigest = (c: Context<{ Variables: DaemonVariables }>, routeSpaceId?: string) => {
    const auth = c.get("auth");
    let effectiveSpaceId: string | null = null;
    if (routeSpaceId) {
      const scope = resolveAuthorizedSpaceId(auth, routeSpaceId);
      if (!scope.ok) return c.json({ error: scope.error }, scope.status);
      if (!deps.store.getSpace(routeSpaceId)) return c.json({ error: "SpaceNotFound" }, 404);
      effectiveSpaceId = routeSpaceId;
    } else if (isUnrestrictedHuman(auth)) {
      effectiveSpaceId = c.req.query("spaceId") || null;
      if (effectiveSpaceId && !deps.store.getSpace(effectiveSpaceId)) {
        return c.json({ error: "SpaceNotFound" }, 404);
      }
    } else {
      const requested = c.req.query("spaceId") || undefined;
      const scope = resolveAuthorizedSpaceId(auth, requested);
      if (!scope.ok) return c.json({ error: scope.error }, scope.status);
      if (!scope.spaceId) return c.json({ error: "SovereignGateDenied: principal lacks bound spaceId" }, 403);
      effectiveSpaceId = scope.spaceId;
    }

    const rawKind = c.req.query("windowKind") ?? c.req.query("window") ?? "weekly";
    const kindParsed = ReflectionWindowKindSchema.safeParse(rawKind);
    if (!kindParsed.success) {
      return c.json({ error: "InvalidWindowKind: expected weekly, project, or custom" }, 400);
    }
    const rawStart = c.req.query("windowStartMs");
    const rawEnd = c.req.query("windowEndMs");
    const windowStartMs = rawStart && /^\d+$/.test(rawStart) ? Number(rawStart) : undefined;
    const windowEndMs = rawEnd && /^\d+$/.test(rawEnd) ? Number(rawEnd) : undefined;

    try {
      const sharedIds = effectiveSpaceId ? null : listSharedSpaceIds(deps);
      const deliberations = deps.store
        .listDeliberations(effectiveSpaceId ?? undefined)
        .filter((d) => !sharedIds || !sharedIds.has(d.spaceId));
      const commitments = deps.commitmentStore
        .listCommitments(effectiveSpaceId ? { spaceId: effectiveSpaceId } : undefined)
        .filter((cm) => !sharedIds || !sharedIds.has(cm.spaceId));
      const tensionCards = deps.tensionStore
        .listCards(effectiveSpaceId ? { spaceId: effectiveSpaceId } : undefined)
        .filter((t) => !sharedIds || !sharedIds.has(t.spaceId));
      const digest = buildReflectionDigest({
        spaceId: effectiveSpaceId,
        windowKind: kindParsed.data,
        windowStartMs,
        windowEndMs,
        nowMs: deps.nowMs(),
        deliberations,
        commitments,
        tensionCards,
      });
      return c.json({ digest });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "ReflectionDigestFailed" }, 400);
    }
  };

  app.get("/api/spaces/:spaceId/reflection", (c) => handleReflectionDigest(c, c.req.param("spaceId")));
  app.get("/api/reflection", (c) => handleReflectionDigest(c));

  // --- Minute-1 Messy Folder Icebreaker (F-01.02) ---
  app.post("/api/spaces/:spaceId/icebreak", async (c) => {
    const spaceId = c.req.param("spaceId");
    const scope = resolveAuthorizedSpaceId(c.get("auth"), spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    if (space.mountedFolders.length === 0) {
      return c.json({ error: "NoMountedFolders: mount at least one folder before running icebreak" }, 400);
    }

    let body: z.infer<typeof IcebreakBodySchema> = { saveSynthesis: false };
    const text = await c.req.text();
    if (text.trim().length > 0) {
      let raw: unknown;
      try {
        raw = JSON.parse(text);
      } catch {
        return c.json({ error: "InvalidJsonBody" }, 400);
      }
      const parsed = IcebreakBodySchema.safeParse(raw);
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        return c.json({ error: `ValidationError: ${issue?.path.join(".") || "body"} ${issue?.message ?? "invalid"}` }, 400);
      }
      body = parsed.data;
    }

    try {
      const port = new PlainFolderPort({
        kernel: deps.kernel,
        spaceId: space.id,
        compartmentId: space.compartmentId,
        mountedFolders: space.mountedFolders,
        secretsDir: deps.kekManager.secretsDir,
        nowMs: deps.nowMs,
      });
      const { files, relToAbs } = scanMountedFoldersReadOnly(port);
      const proposal = await buildFolderIcebreakerProposal({
        spaceId: space.id,
        compartmentId: space.compartmentId,
        spaceName: space.name,
        locale: body.locale,
        files,
        readExcerpt: (rel, maxChars) => {
          const abs = relToAbs.get(rel);
          if (!abs) return null;
          try {
            const read = port.readFile(abs);
            return read.text.slice(0, maxChars);
          } catch {
            return null;
          }
        },
        tokenBudget: body.tokenBudget,
        maxExcerptFiles: body.maxExcerptFiles,
        nowMs: deps.nowMs(),
      });

      let savedSynthesis = false;
      if (body.saveSynthesis && !deps.synthesisStore.getLatest(space.id)) {
        deps.synthesisStore.save(proposal.synthesisDraft);
        savedSynthesis = true;
      }
      return c.json({ proposal, savedSynthesis });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "IcebreakFailed" }, 400);
    }
  });
}
