import type { Hono } from "hono";
import {
  S2FollowUpRequestBodySchema,
  S2SteerRequestBodySchema,
} from "../../../packages/contracts/src/index.ts";
import { deriveActorId, isUnrestrictedHuman, parseJsonBody, resolveAuthorizedSpaceId } from "./route-helpers.ts";
import { isBotCompartmentShredded, isSpaceCompartmentShredded } from "./runtime-basis.ts";
import { getCallerSpaceScanner } from "./runtime-tools.ts";
import { markSharedSpaceResponse } from "./shared-space-policy.ts";
import type { DaemonRouterDeps, DaemonVariables } from "./types.ts";

/**
 * Registers Wave S2-W2 Target #3 live Steering & Follow-Up control routes
 * (delegated from `registerS2Routes` in `routes-s2.ts`, keeping `routes.ts` untouched at 0 diff):
 * - `POST /api/spaces/:id/s2/runs/:runId/steer`
 * - `POST /api/spaces/:id/s2/runs/:runId/follow-up`
 * - `POST /api/bots/:id/s2/runs/:runId/steer`
 * - `POST /api/bots/:id/s2/runs/:runId/follow-up`
 */
export function registerS2ControlRoutes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: DaemonRouterDeps,
): void {
  const handleSpaceControl = (kind: "steer" | "follow_up") => async (c: {
    req: { param: (name: string) => string; raw: Request };
    get: (name: "auth") => DaemonVariables["auth"];
    set: (name: "sharedSpaceId", v: string) => void;
    json: (body: unknown, status?: number) => Response;
  }) => {
    const spaceId = c.req.param("id");
    const runId = c.req.param("runId");
    const auth = c.get("auth");
    const scope = resolveAuthorizedSpaceId(auth, spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);

    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    markSharedSpaceResponse(c, deps, space.id);
    if (isSpaceCompartmentShredded(deps, space)) {
      return c.json({ error: `CompartmentShredded: space '${space.id}' was crypto-shredded` }, 410);
    }
    if (space.lifecycleState === "archived") {
      return c.json({ error: `SpaceArchived: wake space '${space.id}' before controlling S2 runs` }, 409);
    }

    const parsed =
      kind === "steer"
        ? await parseJsonBody(c.req.raw, S2SteerRequestBodySchema)
        : await parseJsonBody(c.req.raw, S2FollowUpRequestBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);

    // RT-W2-B3 (3a): Validate active run & principal ownership BEFORE secret scanning to eliminate
    // unauthenticated / non-owner Vault probing and `secret.scan_blocked` event spam.
    const entry = deps.activeS2RunAborts.get(runId);
    if (
      !entry ||
      entry.spaceId !== space.id ||
      !entry.steerQueue ||
      entry.controller.signal.aborted ||
      entry.steerQueue.isClosed()
    ) {
      return c.json({ error: "RunNotActive" }, 404);
    }

    const actorId = deriveActorId(auth);
    if (!entry.ownerActorId || entry.ownerActorId !== actorId) {
      return c.json(
        { error: "RunOwnershipMismatch: cannot inject messages into another principal's active S2 run" },
        403,
      );
    }

    // Zero-echo caller-authorized pre-send secret scan (non-human callers ALWAYS use pattern-only scanner;
    // silent full-Vault wire scrubbing runs inside S2ExecutorAdapter so 0 plaintext bytes ever leave the host).
    const callerScanner = getCallerSpaceScanner(deps, auth, space);
    const callerScan = callerScanner.scan(parsed.data.message);
    if (!callerScan.clean) {
      deps.store.emitEvent({
        type: "secret.scan_blocked",
        spaceId: space.id,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: { source: `s2.${kind}`, findingCount: callerScan.findings.length },
      });
      return c.json({ error: "SecretPasteBlocked", clean: false, findings: callerScan.findings }, 400);
    }

    const enq =
      kind === "steer"
        ? entry.steerQueue.enqueueSteer(parsed.data.message, actorId, {
            mode: "mode" in parsed.data ? (parsed.data.mode as "all" | "one-at-a-time" | undefined) : undefined,
          })
        : entry.steerQueue.enqueueFollowUp(parsed.data.message, actorId);
    if (!enq.ok) {
      if (enq.code === "QueueClosed") return c.json({ error: "RunNotActive" }, 404);
      if (enq.code === "QueueFull") return c.json({ error: "QueueFull", queueDepth: enq.queueDepth }, 429);
      return c.json({ error: enq.code }, 400);
    }
    return c.json({ queued: true, runId, messageId: enq.id, queueDepth: enq.queueDepth }, 202);
  };

  const handleBotControl = (kind: "steer" | "follow_up") => async (c: {
    req: { param: (name: string) => string; raw: Request };
    get: (name: "auth") => DaemonVariables["auth"];
    json: (body: unknown, status?: number) => Response;
  }) => {
    const botId = c.req.param("id");
    const runId = c.req.param("runId");
    const auth = c.get("auth");
    if (!isUnrestrictedHuman(auth)) {
      return c.json(
        { error: "SovereignGateDenied: controlling direct Bot S2 runs requires unrestricted human authority" },
        403,
      );
    }

    const bot = deps.store.bots.getBot(botId);
    if (!bot) return c.json({ error: "BotNotFound" }, 404);
    if (isBotCompartmentShredded(deps, bot)) {
      return c.json({ error: `CompartmentShredded: bot '${bot.id}' was crypto-shredded` }, 410);
    }
    if (bot.lifecycleState === "archived") {
      return c.json({ error: `BotArchived: wake bot '${bot.id}' before controlling S2 runs` }, 409);
    }

    const parsed =
      kind === "steer"
        ? await parseJsonBody(c.req.raw, S2SteerRequestBodySchema)
        : await parseJsonBody(c.req.raw, S2FollowUpRequestBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);

    const entry = deps.activeS2RunAborts.get(runId);
    if (
      !entry ||
      entry.spaceId !== null ||
      entry.botId !== bot.id ||
      !entry.steerQueue ||
      entry.controller.signal.aborted ||
      entry.steerQueue.isClosed()
    ) {
      return c.json({ error: "RunNotActive" }, 404);
    }

    const actorId = deriveActorId(auth);
    if (!entry.ownerActorId || entry.ownerActorId !== actorId) {
      return c.json(
        { error: "RunOwnershipMismatch: cannot inject messages into another principal's active S2 run" },
        403,
      );
    }

    const scanRes = deps.scanner.scan(parsed.data.message);
    if (!scanRes.clean) {
      deps.store.emitEvent({
        type: "secret.scan_blocked",
        spaceId: null,
        entityId: bot.id,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: { source: `bot.s2.${kind}`, findingCount: scanRes.findings.length },
      });
      return c.json({ error: "SecretPasteBlocked", clean: false, findings: scanRes.findings }, 400);
    }

    const enq =
      kind === "steer"
        ? entry.steerQueue.enqueueSteer(parsed.data.message, actorId, {
            mode: "mode" in parsed.data ? (parsed.data.mode as "all" | "one-at-a-time" | undefined) : undefined,
          })
        : entry.steerQueue.enqueueFollowUp(parsed.data.message, actorId);
    if (!enq.ok) {
      if (enq.code === "QueueClosed") return c.json({ error: "RunNotActive" }, 404);
      if (enq.code === "QueueFull") return c.json({ error: "QueueFull", queueDepth: enq.queueDepth }, 429);
      return c.json({ error: enq.code }, 400);
    }
    return c.json({ queued: true, runId, messageId: enq.id, queueDepth: enq.queueDepth }, 202);
  };

  app.post("/api/spaces/:id/s2/runs/:runId/steer", (c) => handleSpaceControl("steer")(c));
  app.post("/api/spaces/:id/s2/runs/:runId/follow-up", (c) => handleSpaceControl("follow_up")(c));
  app.post("/api/bots/:id/s2/runs/:runId/steer", (c) => handleBotControl("steer")(c));
  app.post("/api/bots/:id/s2/runs/:runId/follow-up", (c) => handleBotControl("follow_up")(c));
}
