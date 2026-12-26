import type { Context, Hono } from "hono";
import { z } from "zod";
import { IdSchema, PreferenceDimensionSchema, TensionPredicateSchema } from "../../../../packages/contracts/src/index.ts";
import { getRequestRemoteAddress } from "../http-bridge.ts";
import {
  applyPreferenceCalibrationChoice,
  CognitionOnboardingError,
  generatePreferenceCalibration,
  queryCrossSpaceAnalogies,
  runFolderIcebreaker,
  runPeriodicReview,
  type CognitionOnboardingDeps,
} from "../services/cognition-onboarding.ts";
import type { DaemonVariables } from "../types.ts";
import { hasForbiddenPrefField } from "./cognition-preferences.ts";
import { readRawJsonBody } from "./helpers.ts";

const PeriodicReviewBodySchema = z.object({
  windowDays: z.number().int().min(1).max(365).optional(),
  createDraftNote: z.boolean().optional(),
  estimatedCostUsd: z.number().finite().min(0).max(100).optional(),
  isManualOnDemand: z.boolean().optional(),
  locale: z.enum(["zh", "en"]).optional(),
}).strict();

const FolderIcebreakerBodySchema = z.object({
  folderPath: z.string().trim().min(1).max(4096).optional(),
  maxDepth: z.number().int().min(1).max(6).optional(),
  maxFiles: z.number().int().min(1).max(256).optional(),
  maxTotalBytes: z.number().int().min(4096).max(262_144).optional(),
  tokenBudget: z.number().int().min(300).max(16_000).optional(),
  saveSynthesis: z.boolean().optional(),
  locale: z.enum(["zh", "en"]).optional(),
}).strict();

const PreferenceCalibrationBodySchema = z.object({
  dimension: PreferenceDimensionSchema.optional(),
  feedbackText: z.string().trim().min(1).max(2000).optional(),
  promptContext: z.string().trim().min(1).max(1000).optional(),
  topic: z.string().trim().min(1).max(160).optional(),
  corePoint: z.string().trim().min(1).max(400).optional(),
  locale: z.enum(["zh", "en"]).optional(),
}).strict();

const ChoosePreferenceCalibrationBodySchema = z.object({
  sampleSetId: IdSchema,
  chosenSampleId: IdSchema,
  userRemark: z.string().trim().max(500).optional(),
  applicableConditions: z.array(z.string().trim().min(1).max(160)).max(6).optional(),
  exclusionBoundaries: z.array(z.string().trim().min(1).max(160)).max(6).optional(),
  layer: z.enum(["L0", "L1"]).optional(),
}).strict();

async function parseOptionalJsonBody<T>(req: Request, schema: z.ZodType<T>): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  const text = await req.text();
  if (text.trim().length === 0) {
    const emptyParsed = schema.safeParse({});
    return emptyParsed.success ? { ok: true, data: emptyParsed.data } : { ok: false, error: "ValidationError: body required" };
  }
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return { ok: false, error: "InvalidJsonBody" }; }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { ok: false, error: `ValidationError: ${issue?.path.join(".") || "body"} ${issue?.message ?? "invalid"}` };
  }
  return { ok: true, data: parsed.data };
}

function mapError(c: Context<{ Variables: DaemonVariables }>, err: unknown, fallback: string) {
  if (err instanceof CognitionOnboardingError) return c.json({ error: err.code, message: err.message }, err.status);
  return c.json({ error: err instanceof Error ? err.message : fallback }, 400);
}

/**
 * Registers BE-W6 cognition & cold-start onboarding routes (0 raw SQL):
 * - `GET /api/spaces/:spaceId/analogies`
 * - `POST /api/spaces/:spaceId/periodic-review`
 * - `POST /api/spaces/:spaceId/folder-icebreaker`
 * - `POST /api/spaces/:spaceId/preference-calibration`
 * - `POST /api/spaces/:spaceId/preference-calibration/choose`
 */
export function registerCognitionOnboardingRoutes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: CognitionOnboardingDeps,
): void {
  app.get("/api/spaces/:spaceId/analogies", (c) => {
    const rawPred = c.req.query("predicate");
    if (rawPred && !TensionPredicateSchema.safeParse(rawPred).success) return c.json({ error: "InvalidPredicate" }, 400);
    const rawLimit = c.req.query("limit");
    const rawMinScore = c.req.query("minScore");
    const limit = rawLimit !== undefined && /^\d+$/.test(rawLimit) ? Number(rawLimit) : undefined;
    const minScore = rawMinScore !== undefined && Number.isFinite(Number(rawMinScore)) ? Number(rawMinScore) : undefined;
    try {
      return c.json(queryCrossSpaceAnalogies({
        deps, auth: c.get("auth"), spaceId: c.req.param("spaceId"),
        query: c.req.query("query") || undefined,
        predicate: rawPred ? TensionPredicateSchema.parse(rawPred) : undefined,
        limit, minScore,
      }), 200);
    } catch (err) {
      return mapError(c, err, "AnalogiesQueryFailed");
    }
  });

  app.post("/api/spaces/:spaceId/periodic-review", async (c) => {
    const parsed = await parseOptionalJsonBody(c.req.raw, PeriodicReviewBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    try {
      const result = runPeriodicReview({
        deps, auth: c.get("auth"), spaceId: c.req.param("spaceId"), ...parsed.data, signal: c.req.raw.signal,
      });
      return c.json(result, result.draftNoteId ? 201 : 200);
    } catch (err) {
      return mapError(c, err, "PeriodicReviewFailed");
    }
  });

  app.post("/api/spaces/:spaceId/folder-icebreaker", async (c) => {
    const parsed = await parseOptionalJsonBody(c.req.raw, FolderIcebreakerBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    try {
      return c.json(await runFolderIcebreaker({
        deps, auth: c.get("auth"), spaceId: c.req.param("spaceId"), ...parsed.data,
      }), 200);
    } catch (err) {
      return mapError(c, err, "FolderIcebreakerFailed");
    }
  });

  app.post("/api/spaces/:spaceId/preference-calibration", async (c) => {
    const parsed = await parseOptionalJsonBody(c.req.raw, PreferenceCalibrationBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    try {
      return c.json(generatePreferenceCalibration({
        deps, auth: c.get("auth"), spaceId: c.req.param("spaceId"), ...parsed.data,
      }), 201);
    } catch (err) {
      return mapError(c, err, "PreferenceCalibrationFailed");
    }
  });

  app.post("/api/spaces/:spaceId/preference-calibration/choose", async (c) => {
    const rawRead = await readRawJsonBody(c.req.raw);
    if (!rawRead.ok) return c.json({ error: rawRead.error }, 400);
    const forbidden = hasForbiddenPrefField(rawRead.raw);
    if (forbidden) return c.json({ error: `SovereignGateDenied: client-supplied '${forbidden}' is forbidden` }, 403);
    const parsed = ChoosePreferenceCalibrationBodySchema.safeParse(rawRead.raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return c.json({ error: `ValidationError: ${issue?.path.join(".") || "body"} ${issue?.message ?? "invalid"}` }, 400);
    }
    try {
      const recorded = await applyPreferenceCalibrationChoice({
        deps, auth: c.get("auth"), spaceId: c.req.param("spaceId"), rawBody: rawRead.raw, ...parsed.data,
        authRequest: {
          authorization: c.req.header("authorization"),
          tokenHeader: c.req.header("x-silan-token"),
          cookieHeader: c.req.header("cookie"),
          origin: c.req.header("origin"),
          remoteAddress: getRequestRemoteAddress(c.req.raw),
          url: new URL(c.req.url),
          method: c.req.method,
        },
      });
      return c.json(recorded, 201);
    } catch (err) {
      return mapError(c, err, "PreferenceChoiceFailed");
    }
  });
}
