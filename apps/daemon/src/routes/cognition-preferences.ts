import type { Context, Hono } from "hono";
import { z } from "zod";
import {
  buildComparisonSamples,
  PreferenceAuthError,
  PreferenceValidationError,
  shouldOfferComparisonSamples,
} from "../../../../packages/cognition/src/index.ts";
import { IdSchema, PreferenceDimensionSchema } from "../../../../packages/contracts/src/index.ts";
import { getRequestRemoteAddress } from "../http-bridge.ts";
import { isSpaceCompartmentShredded } from "../runtime/basis.ts";
import { getCallerSpaceScanner } from "../runtime/tools.ts";
import { inspectSensitiveWritePayload, resolveSensitiveWriteFirewall } from "../security/sensitive-write-guard.ts";
import { resolveCognitionQueries } from "../stores/cognition-queries.ts";
import type {
  AuthSecurityDeps,
  DaemonVariables,
  RouteMemoryWikiDeps,
  RouteStorageCoreDeps,
} from "../types.ts";
import {
  containsForbiddenClientAuthField,
  parseJsonBody,
  readRawJsonBody,
  resolveAuthorizedSpaceId,
} from "./helpers.ts";

export type CognitionPreferenceRouteDeps = Pick<RouteStorageCoreDeps, "kernel" | "store" | "nowMs"> &
  Partial<Pick<AuthSecurityDeps, "scanner" | "getScannerForSpace" | "leakFirewall" | "getLeakFirewallForSpace">> &
  Pick<RouteMemoryWikiDeps, "memoryStore" | "cognitionQueries" | "preferenceRecorder">;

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

function scanPreferenceWriteTexts(
  deps: CognitionPreferenceRouteDeps,
  auth: DaemonVariables["auth"],
  space: NonNullable<ReturnType<CognitionPreferenceRouteDeps["store"]["getSpace"]>>,
  texts: readonly (string | undefined)[],
): { clean: true } | { clean: false; error: string } {
  const nonEmpty = texts.filter((t): t is string => typeof t === "string" && t.trim().length > 0);
  if (nonEmpty.length === 0) return { clean: true };
  const scanner = deps.scanner && deps.getScannerForSpace
    ? getCallerSpaceScanner(
        deps as Pick<AuthSecurityDeps, "scanner" | "getScannerForSpace">,
        auth,
        space,
      )
    : undefined;
  const firewall = resolveSensitiveWriteFirewall(deps, auth, space);
  const verdict = inspectSensitiveWritePayload({
    firewall,
    scanner,
    texts: nonEmpty,
    sourceKind: "memory",
  });
  if (!verdict.clean) {
    const kinds = [...new Set(verdict.findings.map((f) => f.kind))].join(",") || "secret";
    return {
      clean: false,
      error: `SecretLeakBlocked: preference payload contains sensitive credential (${kinds})`,
    };
  }
  return { clean: true };
}

/**
 * Registers Space preference comparison sample & dual-speed promotion routes (`F-01.09`, `BE-W2-B`).
 * Zero raw SQL; enforces server-bound human auth and `inspectSensitiveWritePayload` fail-closed secret checks.
 */
export function registerCognitionPreferenceRoutes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: CognitionPreferenceRouteDeps,
): void {
  const resolveSpace = (c: Context<{ Variables: DaemonVariables }>, spaceId: string) => {
    const auth = c.get("auth");
    const scope = resolveAuthorizedSpaceId(auth, spaceId);
    if (!scope.ok) return { ok: false as const, res: c.json({ error: scope.error }, scope.status) };
    const space = deps.store.getSpace(spaceId);
    if (!space) return { ok: false as const, res: c.json({ error: "SpaceNotFound" }, 404) };
    if (isSpaceCompartmentShredded(deps, space)) {
      return {
        ok: false as const,
        res: c.json({ error: `CompartmentShredded: space '${space.id}' was crypto-shredded` }, 410),
      };
    }
    return { ok: true as const, auth, space };
  };

  app.post("/api/spaces/:spaceId/preference-samples", async (c) => {
    const sp = resolveSpace(c, c.req.param("spaceId"));
    if (!sp.ok) return sp.res;

    const parsed = await parseJsonBody(c.req.raw, CreatePreferenceSamplesBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const body = parsed.data;

    const detection = body.feedbackText ? shouldOfferComparisonSamples(body.feedbackText) : null;
    const dimension = body.dimension ?? detection?.suggestedDimension ?? "density";

    try {
      const sampleSet = buildComparisonSamples({
        spaceId: sp.space.id,
        compartmentId: sp.space.compartmentId,
        dimension,
        promptContext: body.promptContext,
        topic: body.topic,
        corePoint: body.corePoint,
        feedbackText: body.feedbackText,
        spaceName: sp.space.name,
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
    const sp = resolveSpace(c, c.req.param("spaceId"));
    if (!sp.ok) return sp.res;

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

    // R1-M9: Fail-closed secret scan before persisting user preference remarks or boundary clauses.
    const secretCheck = scanPreferenceWriteTexts(deps, sp.auth, sp.space, [
      parsed.data.userRemark,
      ...(parsed.data.applicableConditions ?? []),
      ...(parsed.data.exclusionBoundaries ?? []),
    ]);
    if (!secretCheck.clean) return c.json({ error: secretCheck.error }, 400);

    const sampleSet = resolveCognitionQueries(deps).getPreferenceSampleSet(parsed.data.sampleSetId, sp.space.id);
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
        spaceId: sp.space.id,
        entityId: recorded.memoryEntry.id,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: {
          dimension: recorded.dimension,
          level: recorded.chosenSample.level,
          promotionStatus: recorded.promotionStatus,
        },
      });
      return c.json(recorded, 201);
    } catch (err) {
      if (err instanceof PreferenceAuthError) return c.json({ error: err.message }, 403);
      if (err instanceof PreferenceValidationError) return c.json({ error: err.message }, 400);
      return c.json({ error: err instanceof Error ? err.message : "RecordPreferenceFailed" }, 400);
    }
  });

  const handlePromotePreference = async (c: Context<{ Variables: DaemonVariables }>) => {
    const sp = resolveSpace(c, c.req.param("spaceId") ?? "");
    if (!sp.ok) return sp.res;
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
    const parsed = PromotePreferenceSampleBodySchema.safeParse(rawRead.raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return c.json({ error: `ValidationError: ${issue?.path.join(".") || "body"} ${issue?.message ?? "invalid"}` }, 400);
    }

    // R1-M9: Fail-closed secret scan before promoting preference into L0 + LivingSynthesis.
    const secretCheck = scanPreferenceWriteTexts(deps, sp.auth, sp.space, [
      parsed.data.level,
      parsed.data.userRemark,
      parsed.data.evidenceQuote,
      parsed.data.sourceRef,
      ...(parsed.data.applicableConditions ?? []),
      ...(parsed.data.exclusionBoundaries ?? []),
    ]);
    if (!secretCheck.clean) return c.json({ error: secretCheck.error }, 400);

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
        payload: {
          dimension: parsed.data.dimension,
          level: parsed.data.level,
          promoted: promoted.promoted,
          status: promoted.status,
        },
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
}
