import type { Context, Hono } from "hono";
import { z } from "zod";
import { PreferenceAuthError, PreferenceValidationError } from "../../../../packages/cognition/src/index.ts";
import { PreferenceDimensionSchema } from "../../../../packages/contracts/src/index.ts";
import { getRequestRemoteAddress } from "../http-bridge.ts";
import { isSpaceCompartmentShredded } from "../runtime/basis.ts";
import { getCallerSpaceScanner } from "../runtime/tools.ts";
import { inspectSensitiveWritePayload, resolveSensitiveWriteFirewall } from "../security/sensitive-write-guard.ts";
import type {
  AuthSecurityDeps,
  DaemonVariables,
  RouteMemoryWikiDeps,
  RouteStorageCoreDeps,
} from "../types.ts";
import { containsForbiddenClientAuthField, readRawJsonBody, resolveAuthorizedSpaceId } from "./helpers.ts";

export type CognitionPreferenceRouteDeps = Pick<RouteStorageCoreDeps, "kernel" | "store" | "nowMs"> &
  Partial<Pick<AuthSecurityDeps, "scanner" | "getScannerForSpace" | "leakFirewall" | "getLeakFirewallForSpace">> &
  Pick<RouteMemoryWikiDeps, "memoryStore" | "cognitionQueries" | "preferenceRecorder">;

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

export function hasForbiddenPrefField(raw: unknown): string | null {
  const baseHit = containsForbiddenClientAuthField(raw);
  if (baseHit) return baseHit;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  for (const key of Object.keys(raw as Record<string, unknown>)) {
    if (FORBIDDEN_PREF_FIELDS.has(key)) return key;
  }
  return null;
}

/** R1-M9: Fail-closed sensitive-write firewall + caller scanner check for preference write payloads. */
export function scanPreferenceWriteTexts(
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
 * Registers dual-speed preference trial promotion routes (`BE-W2-B`).
 * Zero raw SQL; enforces server-bound human auth and `inspectSensitiveWritePayload` fail-closed secret checks.
 */
export function registerCognitionPreferencePromotionRoutes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: CognitionPreferenceRouteDeps,
): void {
  const handlePromotePreference = async (c: Context<{ Variables: DaemonVariables }>) => {
    const auth = c.get("auth");
    const spaceId = c.req.param("spaceId") ?? "";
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
    const parsed = PromotePreferenceSampleBodySchema.safeParse(rawRead.raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return c.json({ error: `ValidationError: ${issue?.path.join(".") || "body"} ${issue?.message ?? "invalid"}` }, 400);
    }

    const secretCheck = scanPreferenceWriteTexts(deps, auth, space, [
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
        spaceId: space.id,
        compartmentId: space.compartmentId,
        caller: verifiedCaller,
        ...parsed.data,
      });
      deps.store.emitEvent({
        type: "preference.recorded",
        spaceId: space.id,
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
