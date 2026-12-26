import type { Hono } from "hono";
import {
  ProactiveTriggerEventSchema,
  UpdateProactiveTriggerConfigBodySchema,
  type Space,
} from "../../../../packages/contracts/src/index.ts";
import { isSpaceCompartmentShredded } from "../runtime/basis.ts";
import type { ProactiveTriggerService } from "../services/proactive-trigger-service.ts";
import type {
  DaemonVariables,
  RouteMemoryWikiDeps,
  RouteStorageCoreDeps,
} from "../types.ts";
import { isIsolatedCompartmentId, parseJsonBody, resolveAuthorizedSpaceId } from "./helpers.ts";

export type ProactiveTriggerRouteDeps = Pick<RouteStorageCoreDeps, "store" | "nowMs"> &
  Pick<RouteMemoryWikiDeps, "memoryStore" | "backgroundCognitionBudgetStore">;

export interface ProactiveTriggerRouteOptions {
  readonly proactiveTriggerService: ProactiveTriggerService;
}

/**
 * Registers `v0.7` Proactive Trigger Engine HTTP routes (`0` raw SQL, default OFF per Space):
 * - `GET /api/spaces/:spaceId/proactive-triggers`
 * - `PUT /api/spaces/:spaceId/proactive-triggers`
 * - `POST /api/spaces/:spaceId/proactive-triggers/events`
 * - `GET /api/spaces/:spaceId/proactive-triggers/runs`
 */
export function registerProactiveTriggerRoutes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: ProactiveTriggerRouteDeps,
  opts: ProactiveTriggerRouteOptions,
): void {
  const service = opts.proactiveTriggerService;

  const resolveActivePersonalSpace = (
    auth: DaemonVariables["auth"],
    spaceId: string,
  ): { ok: true; space: Space } | { ok: false; status: 403 | 404 | 409 | 410; error: string } => {
    const scope = resolveAuthorizedSpaceId(auth, spaceId);
    if (!scope.ok) return scope;
    const space = deps.store.getSpace(spaceId);
    if (!space) return { ok: false, status: 404, error: "SpaceNotFound" };
    if (isIsolatedCompartmentId(space.compartmentId)) return { ok: false, status: 403, error: "IsolatedCompartmentDenied" };
    if (space.spaceKind === "shared") return { ok: false, status: 403, error: "SharedSpaceProactiveDenied" };
    if (isSpaceCompartmentShredded(deps, space)) return { ok: false, status: 410, error: "CompartmentShredded" };
    if (space.lifecycleState === "archived" || space.status === "dropped") return { ok: false, status: 409, error: "SpaceArchived" };
    return { ok: true, space };
  };

  app.get("/api/spaces/:spaceId/proactive-triggers", (c) => {
    const resolved = resolveActivePersonalSpace(c.get("auth"), c.req.param("spaceId"));
    if (!resolved.ok) return c.json({ error: resolved.error }, resolved.status);
    const config = service.getSpaceConfig(resolved.space.id);
    const budgetStore = deps.backgroundCognitionBudgetStore;
    return c.json({
      spaceId: resolved.space.id,
      config,
      ...(budgetStore
        ? { budget: { policy: budgetStore.getPolicy(), spend: budgetStore.getSpendSnapshot(deps.nowMs()) } }
        : {}),
    });
  });

  app.put("/api/spaces/:spaceId/proactive-triggers", async (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: changing proactive trigger settings requires human authority" }, 403);
    }
    const resolved = resolveActivePersonalSpace(auth, c.req.param("spaceId"));
    if (!resolved.ok) return c.json({ error: resolved.error }, resolved.status);
    const parsed = await parseJsonBody(c.req.raw, UpdateProactiveTriggerConfigBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    try {
      const config = service.setSpaceConfig(resolved.space.id, parsed.data, {
        compartmentId: resolved.space.compartmentId,
      });
      return c.json({ spaceId: resolved.space.id, config });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "UpdateProactiveConfigFailed" }, 400);
    }
  });

  app.post("/api/spaces/:spaceId/proactive-triggers/events", async (c) => {
    const auth = c.get("auth");
    const resolved = resolveActivePersonalSpace(auth, c.req.param("spaceId"));
    if (!resolved.ok) return c.json({ error: resolved.error }, resolved.status);
    const parsed = await parseJsonBody(c.req.raw, ProactiveTriggerEventSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);

    const event = parsed.data;
    try {
      if (event.kind === "email_reply") {
        const result = await service.handleEmailReplyEvent(resolved.space.id, event, { auth });
        const status =
          result.run.status === "blocked_leak_firewall" ? 422 : result.stagedDraft ? 202 : 200;
        return c.json({ spaceId: resolved.space.id, result }, status);
      }
      if (event.kind === "calendar_change") {
        const result = await service.handleCalendarChangeEvent(resolved.space.id, event, { auth });
        const status =
          result.run.status === "blocked_leak_firewall" ? 422 : result.stagedDraft ? 202 : 200;
        return c.json({ spaceId: resolved.space.id, result }, status);
      }
      const tick = await service.runRoutineTick({
        spaceId: resolved.space.id,
        force: event.force ?? true,
        auth,
        ...(event.estimatedCostUsd !== undefined ? { estimatedCostUsd: event.estimatedCostUsd } : {}),
      });
      return c.json({ spaceId: resolved.space.id, tick }, 200);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "ProactiveTriggerEventFailed" }, 400);
    }
  });

  app.get("/api/spaces/:spaceId/proactive-triggers/runs", (c) => {
    const resolved = resolveActivePersonalSpace(c.get("auth"), c.req.param("spaceId"));
    if (!resolved.ok) return c.json({ error: resolved.error }, resolved.status);
    const rawLimit = Number(c.req.query("limit") ?? "50");
    const limit = Number.isFinite(rawLimit) ? Math.min(200, Math.max(1, Math.floor(rawLimit))) : 50;
    const runs = service.listRuns(resolved.space.id, limit);
    return c.json({ spaceId: resolved.space.id, runs });
  });
}
