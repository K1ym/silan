import type { Hono } from "hono";
import { EffectStateSchema, SpaceIdSchema } from "../../../../packages/contracts/src/index.ts";
import { PRE_REDACTED_SENTINEL_SPACE_ID, redactBySpaceScope } from "../security/shared-space-policy.ts";
import { listVisibleRing0Effects } from "../stores/effects.ts";
import type { AuthSecurityDeps, DaemonVariables, RouteMemoryWikiDeps, RouteStorageCoreDeps } from "../types.ts";
import { isUnrestrictedHuman } from "./helpers.ts";

type EffectsRouteDeps = Pick<RouteStorageCoreDeps, "dataDir" | "kernel" | "store"> &
  Pick<AuthSecurityDeps, "getRedactorForAuth" | "getRedactorForSpace"> &
  Pick<RouteMemoryWikiDeps, "memoryStore">;

/**
 * Registers human-gated read-only Ring-0 effects listing (`GET /api/effects`).
 * NEVER returns `tmp_path` and strictly isolates space-scoped callers & shredded paths.
 */
export function registerEffectsRoutes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: EffectsRouteDeps,
): void {
  app.get("/api/effects", (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: listing Ring-0 effects requires human authority" }, 403);
    }

    const rawLimit = c.req.query("limit");
    let limit = 50;
    if (rawLimit !== undefined && rawLimit.length > 0) {
      if (!/^\d+$/.test(rawLimit)) {
        return c.json({ error: "InvalidLimit: limit must be an integer between 1 and 100" }, 400);
      }
      const n = Number(rawLimit);
      if (!Number.isSafeInteger(n) || n < 1 || n > 100) {
        return c.json({ error: "InvalidLimit: limit must be an integer between 1 and 100" }, 400);
      }
      limit = n;
    }

    const rawState = c.req.query("state");
    let stateFilter: string | undefined;
    if (rawState !== undefined && rawState.length > 0) {
      const parsedState = EffectStateSchema.safeParse(rawState);
      if (!parsedState.success) return c.json({ error: "InvalidEffectState" }, 400);
      stateFilter = parsedState.data;
    }

    const rawSpaceId = c.req.query("spaceId");
    let requestedSpaceId: string | undefined;
    if (rawSpaceId !== undefined && rawSpaceId.length > 0) {
      const parsedSpace = SpaceIdSchema.safeParse(rawSpaceId);
      if (!parsedSpace.success) return c.json({ error: "InvalidSpaceId" }, 400);
      requestedSpaceId = parsedSpace.data;
    }

    const unrestricted = isUnrestrictedHuman(auth);
    if (!unrestricted) {
      if (!auth.spaceId) {
        return c.json({ error: "SovereignGateDenied: scoped human principal lacks bound spaceId" }, 403);
      }
      if (requestedSpaceId && requestedSpaceId !== auth.spaceId) {
        return c.json({ error: "CrossSpaceAccessDenied: principal cannot list effects for another space" }, 403);
      }
    }

    const effects = listVisibleRing0Effects(deps, auth, { limit, state: stateFilter, spaceId: requestedSpaceId });
    if (unrestricted && !requestedSpaceId) {
      c.set("sharedSpaceId", PRE_REDACTED_SENTINEL_SPACE_ID);
      return c.json({ effects: effects.map((ef) => redactBySpaceScope(deps, auth, ef, ef.spaceId)) });
    }
    return c.json({ effects });
  });
}
