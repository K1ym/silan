import type { Hono } from "hono";
import {
  BrowserActionBodySchema,
  BrowserDispatchBodySchema,
  BrowserSessionCreateBodySchema,
} from "../../../../packages/contracts/src/index.ts";
import { assertValidLocalAllowlist, BrowserPortError, SsrfBlockedError } from "../../../../packages/ports/src/index.ts";
import { isUnrestrictedHuman, parseJsonBody, resolveAuthorizedSpaceId } from "./helpers.ts";
import { isSpaceCompartmentShredded } from "../runtime/basis.ts";
import type { RouteConnectorsDeps, DaemonVariables, RouteMemoryWikiDeps, RouteStorageCoreDeps } from "../types.ts";

type BrowserRouteDeps = Pick<RouteStorageCoreDeps, "daemonHost" | "getDaemonPort" | "store"> &
  Pick<RouteMemoryWikiDeps, "memoryStore"> &
  Pick<RouteConnectorsDeps, "browserPort">;
import { resolveVerifiedSpaceBotCapCeiling } from "../connectors/bootstrap.ts";

function mapBrowserError(err: unknown): { status: 400 | 403 | 404 | 409 | 500; body: { error: string; message?: string } } {
  if (err instanceof SsrfBlockedError) {
    return { status: 403, body: { error: "SsrfBlocked", message: err.message } };
  }
  if (err instanceof BrowserPortError) {
    const status = (err.status === 403 || err.status === 404 || err.status === 409 ? err.status : 400) as 400 | 403 | 404 | 409;
    return { status, body: { error: err.code, message: err.message } };
  }
  const msg = err instanceof Error ? err.message : "BrowserOperationFailed";
  return { status: 400, body: { error: msg } };
}

/**
 * Registers space-scoped Zero-IPC Managed Browser routes:
 * - `POST /api/spaces/:id/browser/session`
 * - `POST /api/spaces/:id/browser/action`
 * - `POST /api/spaces/:id/browser/dispatch`
 * - `DELETE /api/spaces/:id/browser/session/:sessionId`
 */
export function registerBrowserRoutes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: BrowserRouteDeps,
): void {
  app.post("/api/spaces/:id/browser/session", async (c) => {
    const auth = c.get("auth");
    const spaceId = c.req.param("id");
    const scope = resolveAuthorizedSpaceId(auth, spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    if (isSpaceCompartmentShredded(deps, space)) {
      return c.json({ error: `CompartmentShredded: space '${space.id}' was crypto-shredded` }, 410);
    }
    if (space.lifecycleState === "archived") {
      return c.json({ error: "SpaceArchived: cannot open browser session for archived space" }, 409);
    }

    const parsed = await parseJsonBody(c.req.raw, BrowserSessionCreateBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    if (parsed.data.localAllowlist.length > 0) {
      if (!isUnrestrictedHuman(auth)) {
        return c.json({ error: "SovereignGateDenied: local preview allowlist requires unrestricted human authority" }, 403);
      }
      try {
        assertValidLocalAllowlist(parsed.data.localAllowlist, {
          daemonHost: deps.daemonHost,
          daemonPort: deps.getDaemonPort(),
        });
      } catch (err) {
        const mapped = mapBrowserError(err);
        return c.json(mapped.body, mapped.status);
      }
    }
    const capRes = resolveVerifiedSpaceBotCapCeiling(deps, auth, spaceId, parsed.data.botId);
    if (!capRes.ok) return c.json({ error: capRes.error }, capRes.status);
    if (capRes.capCeiling && !capRes.capCeiling.allowBrowser) {
      return c.json({ error: "CapCeilingDenied: bot does not have allowBrowser permission" }, 403);
    }

    try {
      const session = await deps.browserPort.createSession({
        spaceId: space.id,
        compartmentId: space.compartmentId,
        localAllowlist: parsed.data.localAllowlist,
        viewport: parsed.data.viewport,
      });
      return c.json({ session }, 201);
    } catch (err) {
      const mapped = mapBrowserError(err);
      return c.json(mapped.body, mapped.status);
    }
  });

  app.post("/api/spaces/:id/browser/action", async (c) => {
    const auth = c.get("auth");
    const spaceId = c.req.param("id");
    const scope = resolveAuthorizedSpaceId(auth, spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    if (isSpaceCompartmentShredded(deps, space)) {
      return c.json({ error: `CompartmentShredded: space '${space.id}' was crypto-shredded` }, 410);
    }
    if (space.lifecycleState === "archived") {
      return c.json({ error: "SpaceArchived" }, 409);
    }

    const parsed = await parseJsonBody(c.req.raw, BrowserActionBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const capRes = resolveVerifiedSpaceBotCapCeiling(deps, auth, spaceId, parsed.data.botId, parsed.data.capCeiling);
    if (!capRes.ok) return c.json({ error: capRes.error }, capRes.status);
    try {
      const result = await deps.browserPort.executeAction({
        spaceId: space.id,
        compartmentId: space.compartmentId,
        body: parsed.data,
        capCeiling: capRes.capCeiling,
        mountedFolders: space.mountedFolders,
      });
      return c.json(result, result.staged ? 202 : 200);
    } catch (err) {
      const mapped = mapBrowserError(err);
      return c.json(mapped.body, mapped.status);
    }
  });

  app.post("/api/spaces/:id/browser/dispatch", async (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: browser external dispatch requires human authority" }, 403);
    }
    const spaceId = c.req.param("id");
    const scope = resolveAuthorizedSpaceId(auth, spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    if (isSpaceCompartmentShredded(deps, space)) {
      return c.json({ error: `CompartmentShredded: space '${space.id}' was crypto-shredded` }, 410);
    }
    if (space.lifecycleState === "archived") {
      return c.json({ error: "SpaceArchived" }, 409);
    }

    const parsed = await parseJsonBody(c.req.raw, BrowserDispatchBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    try {
      const result = await deps.browserPort.dispatchStagedAction({
        spaceId: space.id,
        compartmentId: space.compartmentId,
        effectId: parsed.data.effectId,
        sessionId: parsed.data.sessionId,
        mountedFolders: space.mountedFolders,
      });
      return c.json(result);
    } catch (err) {
      const mapped = mapBrowserError(err);
      return c.json(mapped.body, mapped.status);
    }
  });

  app.delete("/api/spaces/:id/browser/session/:sessionId", async (c) => {
    const auth = c.get("auth");
    const spaceId = c.req.param("id");
    const scope = resolveAuthorizedSpaceId(auth, spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    if (isSpaceCompartmentShredded(deps, space)) {
      return c.json({ error: `CompartmentShredded: space '${space.id}' was crypto-shredded` }, 410);
    }
    const sessionId = c.req.param("sessionId");
    const diag = deps.browserPort.getSessionDiagnostics(sessionId, spaceId);
    if (!diag) return c.json({ error: "BrowserSessionNotFound" }, 404);
    const closed = await deps.browserPort.closeSession(sessionId);
    return c.json({ closed, sessionId });
  });
}
