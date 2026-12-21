import type { Hono } from "hono";
import {
  CreateMcpConnectorBodySchema,
  McpConnectBodySchema,
  McpConnectorIdSchema,
  McpDispatchBodySchema,
  McpInvokeBodySchema,
  McpOAuthCallbackBodySchema,
  McpOAuthStartBodySchema,
  UpdateMcpConnectorBodySchema,
} from "../../../../packages/contracts/src/index.ts";
import {
  assertValidLocalAllowlist,
  createSsrfSafeFetch,
  McpPortError,
  searchMcpCatalog,
  SsrfBlockedError,
} from "../../../../packages/ports/src/index.ts";
import { isUnrestrictedHuman, parseJsonBody, resolveAuthorizedSpaceId } from "./helpers.ts";
import { isSpaceCompartmentShredded } from "../runtime/basis.ts";
import type {
  AuthSecurityDeps,
  RouteConnectorsDeps,
  DaemonVariables,
  RouteMemoryWikiDeps,
  RouteStorageCoreDeps,
} from "../types.ts";

type McpRouteDeps = Pick<RouteStorageCoreDeps, "daemonHost" | "getDaemonPort" | "store"> &
  Pick<AuthSecurityDeps, "getRedactorForAuth" | "getRedactorForSpace"> &
  Pick<RouteMemoryWikiDeps, "memoryStore"> &
  Pick<RouteConnectorsDeps, "mcpManager" | "netDnsLookup">;
import {
  PRE_REDACTED_SENTINEL_SPACE_ID,
  redactByAllowedSpaceIds,
} from "../security/shared-space-policy.ts";
import { resolveVerifiedSpaceBotCapCeiling } from "../connectors/bootstrap.ts";

function mapMcpError(err: unknown): { status: 400 | 403 | 404 | 409 | 500; body: { error: string; message?: string } } {
  if (err instanceof SsrfBlockedError) return { status: 403, body: { error: "SsrfBlocked", message: err.message } };
  if (err instanceof McpPortError) {
    const status = (err.status === 403 || err.status === 404 || err.status === 409 ? err.status : 400) as 400 | 403 | 404 | 409;
    return { status, body: { error: err.code, message: err.message } };
  }
  const msg = err instanceof Error ? err.message : "McpOperationFailed";
  if (msg.includes("CrossSpace")) return { status: 403, body: { error: "CrossSpaceCredentialAccessDenied", message: msg } };
  if (msg.includes("UNIQUE")) return { status: 409, body: { error: "ConnectorAlreadyExists", message: msg } };
  return { status: 400, body: { error: msg } };
}

/**
 * Registers Production 1-Click MCP Connector routes:
 * - Management (`POST/PATCH/DELETE /api/mcp/connectors`, `connect/disconnect`, `oauth/start|callback`) strictly requires `isUnrestrictedHuman(auth)` (`403 SovereignGateDenied`).
 * - Runtime inspection/invocation/dispatch strictly enforces `(connectorId, spaceId)` isolation & Space Forget guards.
 */
export function registerMcpRoutes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: McpRouteDeps,
): void {
  app.get("/api/mcp/catalog", async (c) => {
    const auth = c.get("auth");
    const query = c.req.query("q") ?? undefined;
    const category = c.req.query("category") ?? undefined;
    const registryUrl = c.req.query("registryUrl") ?? undefined;
    if (registryUrl && !isUnrestrictedHuman(auth)) {
      return c.json({ error: "SovereignGateDenied: remote registry fetch requires unrestricted human authority" }, 403);
    }
    try {
      const ssrfFetch = registryUrl
        ? createSsrfSafeFetch({ daemonHost: deps.daemonHost, daemonPort: deps.getDaemonPort(), dnsLookup: deps.netDnsLookup })
        : undefined;
      const entries = await searchMcpCatalog({ query, category, registryUrl, ssrfFetch });
      return c.json({ entries });
    } catch (err) {
      const mapped = mapMcpError(err);
      return c.json(mapped.body, mapped.status);
    }
  });

  app.get("/api/mcp/connectors", (c) => {
    const auth = c.get("auth");
    const includeArchived = c.req.query("includeArchived") === "true";
    const rawSpaceId = c.req.query("spaceId");
    if (isUnrestrictedHuman(auth)) {
      const connectors = deps.store.mcp.listConnectors({ spaceId: rawSpaceId || undefined, includeArchived });
      c.set("sharedSpaceId", PRE_REDACTED_SENTINEL_SPACE_ID);
      return c.json({
        connectors: connectors.map((cn) => redactByAllowedSpaceIds(deps, auth, cn, cn.allowedSpaceIds)),
      });
    }
    const scope = resolveAuthorizedSpaceId(auth, rawSpaceId || undefined);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    if (!scope.spaceId) return c.json({ connectors: [] });
    return c.json({ connectors: deps.store.mcp.listConnectors({ spaceId: scope.spaceId, includeArchived }) });
  });

  app.post("/api/mcp/connectors", async (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json({ error: "SovereignGateDenied: creating MCP connectors requires unrestricted human authority" }, 403);
    }
    const parsed = await parseJsonBody(c.req.raw, CreateMcpConnectorBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    try {
      const connector = deps.store.mcp.createConnector(parsed.data);
      return c.json({ connector }, 201);
    } catch (err) {
      const mapped = mapMcpError(err);
      return c.json(mapped.body, mapped.status);
    }
  });

  app.patch("/api/mcp/connectors/:id", async (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json({ error: "SovereignGateDenied: updating MCP connectors requires unrestricted human authority" }, 403);
    }
    const id = c.req.param("id");
    if (!McpConnectorIdSchema.safeParse(id).success) return c.json({ error: "InvalidConnectorId" }, 400);
    const parsed = await parseJsonBody(c.req.raw, UpdateMcpConnectorBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const prev = deps.store.mcp.getConnector(id);
    if (!prev) return c.json({ error: "ConnectorNotFound" }, 404);
    let updated;
    try {
      updated = deps.store.mcp.updateConnector(id, parsed.data);
    } catch (err) {
      const mapped = mapMcpError(err);
      return c.json(mapped.body, mapped.status);
    }
    if (!updated) return c.json({ error: "ConnectorNotFound" }, 404);

    const endpointChanged = prev.endpointUrl !== updated.endpointUrl;
    const oauthChanged = JSON.stringify(prev.oauthConfig) !== JSON.stringify(updated.oauthConfig);
    const configChanged =
      prev.command !== updated.command ||
      JSON.stringify(prev.args) !== JSON.stringify(updated.args) ||
      endpointChanged ||
      JSON.stringify(prev.envSecretRefs) !== JSON.stringify(updated.envSecretRefs) ||
      oauthChanged;
    const removedSpaceIds = prev.allowedSpaceIds.filter((sid) => !updated.allowedSpaceIds.includes(sid));

    if (endpointChanged || oauthChanged) {
      deps.mcpManager.invalidateCredentialsForConnector(id, [...new Set([...prev.allowedSpaceIds, ...updated.allowedSpaceIds])]);
    } else if (removedSpaceIds.length > 0) {
      for (const sid of removedSpaceIds) {
        deps.mcpManager.invalidateCredentialsForSpace(id, sid);
      }
    }
    if (updated.lifecycleState !== "active" || configChanged) {
      await deps.mcpManager.disconnectAllForConnector(id);
    } else {
      for (const sid of removedSpaceIds) {
        await deps.mcpManager.disconnect(id, sid);
      }
    }
    return c.json({ connector: updated });
  });

  app.delete("/api/mcp/connectors/:id", async (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json({ error: "SovereignGateDenied: deleting MCP connectors requires unrestricted human authority" }, 403);
    }
    const id = c.req.param("id");
    const existing = deps.store.mcp.getConnector(id);
    if (!existing) return c.json({ error: "ConnectorNotFound" }, 404);
    deps.mcpManager.invalidateCredentialsForConnector(id, existing.allowedSpaceIds);
    await deps.mcpManager.disconnectAllForConnector(id);
    const deleted = deps.store.mcp.deleteConnector(id);
    if (!deleted) return c.json({ error: "ConnectorNotFound" }, 404);
    return c.json({ deleted: true, connector: deleted });
  });

  app.post("/api/mcp/connectors/:id/connect", async (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json({ error: "SovereignGateDenied: connecting MCP connectors requires unrestricted human authority" }, 403);
    }
    const connector = deps.store.mcp.getConnector(c.req.param("id"));
    if (!connector) return c.json({ error: "ConnectorNotFound" }, 404);
    const parsed = await parseJsonBody(c.req.raw, McpConnectBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const space = deps.store.getSpace(parsed.data.spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    if (isSpaceCompartmentShredded(deps, space)) return c.json({ error: "CompartmentShredded" }, 410);
    if (space.lifecycleState === "archived") return c.json({ error: "SpaceArchived" }, 409);
    try {
      assertValidLocalAllowlist(parsed.data.localAllowlist, { daemonHost: deps.daemonHost, daemonPort: deps.getDaemonPort() });
      const res = await deps.mcpManager.connect(connector, space.id, { localAllowlist: parsed.data.localAllowlist });
      return c.json(res);
    } catch (err) {
      const mapped = mapMcpError(err);
      return c.json(mapped.body, mapped.status);
    }
  });

  app.post("/api/mcp/connectors/:id/disconnect", async (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json({ error: "SovereignGateDenied: disconnecting MCP connectors requires unrestricted human authority" }, 403);
    }
    const id = c.req.param("id");
    const parsed = await parseJsonBody(c.req.raw, McpConnectBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const disconnected = await deps.mcpManager.disconnect(id, parsed.data.spaceId);
    return c.json({ disconnected, connectorId: id, spaceId: parsed.data.spaceId });
  });

  app.post("/api/mcp/connectors/:id/oauth/start", async (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json({ error: "SovereignGateDenied: MCP OAuth start requires unrestricted human authority" }, 403);
    }
    const connector = deps.store.mcp.getConnector(c.req.param("id"));
    if (!connector) return c.json({ error: "ConnectorNotFound" }, 404);
    const parsed = await parseJsonBody(c.req.raw, McpOAuthStartBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const space = deps.store.getSpace(parsed.data.spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    if (isSpaceCompartmentShredded(deps, space)) return c.json({ error: "CompartmentShredded" }, 410);
    if (space.lifecycleState === "archived") return c.json({ error: "SpaceArchived" }, 409);
    if (connector.lifecycleState !== "active") {
      return c.json({ error: `ConnectorInactive: '${connector.id}' is '${connector.lifecycleState}'` }, 409);
    }
    if (!connector.allowedSpaceIds.includes(space.id)) {
      return c.json({ error: "ConnectorNotAttachedToSpace" }, 403);
    }
    try {
      assertValidLocalAllowlist(parsed.data.localAllowlist, { daemonHost: deps.daemonHost, daemonPort: deps.getDaemonPort() });
      const res = await deps.mcpManager.startOAuth({
        connector,
        spaceId: space.id,
        redirectUri: parsed.data.redirectUri,
        scope: parsed.data.scope,
        localAllowlist: parsed.data.localAllowlist,
      });
      return c.json(res);
    } catch (err) {
      const mapped = mapMcpError(err);
      return c.json(mapped.body, mapped.status);
    }
  });

  app.post("/api/mcp/connectors/:id/oauth/callback", async (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json({ error: "SovereignGateDenied: MCP OAuth callback requires unrestricted human authority" }, 403);
    }
    const connector = deps.store.mcp.getConnector(c.req.param("id"));
    if (!connector) return c.json({ error: "ConnectorNotFound" }, 404);
    const parsed = await parseJsonBody(c.req.raw, McpOAuthCallbackBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const space = deps.store.getSpace(parsed.data.spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    if (isSpaceCompartmentShredded(deps, space)) return c.json({ error: "CompartmentShredded" }, 410);
    if (space.lifecycleState === "archived") return c.json({ error: "SpaceArchived" }, 409);
    if (connector.lifecycleState !== "active") {
      return c.json({ error: `ConnectorInactive: '${connector.id}' is '${connector.lifecycleState}'` }, 409);
    }
    if (!connector.allowedSpaceIds.includes(space.id)) {
      return c.json({ error: "ConnectorNotAttachedToSpace" }, 403);
    }
    try {
      assertValidLocalAllowlist(parsed.data.localAllowlist, { daemonHost: deps.daemonHost, daemonPort: deps.getDaemonPort() });
      const res = await deps.mcpManager.completeOAuthCallback({
        connector,
        spaceId: space.id,
        code: parsed.data.code,
        state: parsed.data.state,
        localAllowlist: parsed.data.localAllowlist,
      });
      return c.json(res);
    } catch (err) {
      const mapped = mapMcpError(err);
      return c.json(mapped.body, mapped.status);
    }
  });

  app.get("/api/mcp/connectors/:id/tools", async (c) => {
    const auth = c.get("auth");
    const connector = deps.store.mcp.getConnector(c.req.param("id"));
    if (!connector) return c.json({ error: "ConnectorNotFound" }, 404);
    const rawSpaceId = c.req.query("spaceId");
    const scope = resolveAuthorizedSpaceId(auth, rawSpaceId || undefined);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    if (!scope.spaceId) return c.json({ error: "MissingSpaceId: query parameter spaceId is required" }, 400);
    const space = deps.store.getSpace(scope.spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    if (isSpaceCompartmentShredded(deps, space)) return c.json({ error: "CompartmentShredded" }, 410);
    if (!connector.allowedSpaceIds.includes(space.id)) {
      return c.json({ error: "ConnectorNotAttachedToSpace" }, 403);
    }
    try {
      const tools = await deps.mcpManager.listTools(connector.id, space.id);
      return c.json({ connectorId: connector.id, spaceId: space.id, tools });
    } catch (err) {
      const mapped = mapMcpError(err);
      return c.json(mapped.body, mapped.status);
    }
  });

  app.post("/api/spaces/:id/mcp/:connectorId/invoke", async (c) => {
    const auth = c.get("auth");
    const spaceId = c.req.param("id");
    const scope = resolveAuthorizedSpaceId(auth, spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    if (isSpaceCompartmentShredded(deps, space)) return c.json({ error: "CompartmentShredded" }, 410);
    if (space.lifecycleState === "archived") return c.json({ error: "SpaceArchived" }, 409);
    const connector = deps.store.mcp.getConnector(c.req.param("connectorId"));
    if (!connector) return c.json({ error: "ConnectorNotFound" }, 404);

    const parsed = await parseJsonBody(c.req.raw, McpInvokeBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const capRes = resolveVerifiedSpaceBotCapCeiling(deps, auth, spaceId, parsed.data.botId, parsed.data.capCeiling);
    if (!capRes.ok) return c.json({ error: capRes.error }, capRes.status);
    try {
      const res = await deps.mcpManager.invokeTool({
        connector, spaceId: space.id, compartmentId: space.compartmentId,
        toolName: parsed.data.toolName, args: parsed.data.arguments, capCeiling: capRes.capCeiling,
      });
      return c.json(res, res.staged ? 202 : 200);
    } catch (err) {
      const mapped = mapMcpError(err);
      return c.json(mapped.body, mapped.status);
    }
  });

  app.post("/api/spaces/:id/mcp/:connectorId/dispatch", async (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: MCP external dispatch requires human authority" }, 403);
    }
    const spaceId = c.req.param("id");
    const scope = resolveAuthorizedSpaceId(auth, spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    if (isSpaceCompartmentShredded(deps, space)) return c.json({ error: "CompartmentShredded" }, 410);
    if (space.lifecycleState === "archived") return c.json({ error: "SpaceArchived" }, 409);
    const connector = deps.store.mcp.getConnector(c.req.param("connectorId"));
    if (!connector) return c.json({ error: "ConnectorNotFound" }, 404);

    const parsed = await parseJsonBody(c.req.raw, McpDispatchBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    try {
      const res = await deps.mcpManager.dispatchStagedTool({
        connector, spaceId: space.id, compartmentId: space.compartmentId,
        effectId: parsed.data.effectId, overrideArgs: parsed.data.arguments,
      });
      return c.json(res);
    } catch (err) {
      const mapped = mapMcpError(err);
      return c.json(mapped.body, mapped.status);
    }
  });
}
