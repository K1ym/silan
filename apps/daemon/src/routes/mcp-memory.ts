import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type { Context, Hono, Next } from "hono";
import {
  CreateMcpMemoryClientInputSchema,
  ResolveExternalMemoryProposalInputSchema,
  UpdateMcpMemoryClientInputSchema,
} from "../../../../packages/contracts/src/index.ts";
import { CompartmentShreddedError } from "../../../../packages/memory/src/index.ts";
import { resolveCognitionQueries } from "../stores/cognition-queries.ts";
import {
  getRequestRemoteAddress,
  isMcpLoopbackAddress,
  validateMcpMemoryHeaders,
} from "../http-bridge.ts";
import {
  buildProtectedResourceMetadataPayload,
  createSdkOAuthHandlers,
  invokeExpressOAuthHandler,
  isResourceBoundToMcpMemory,
  normalizeLoopbackIssuerUrl,
} from "../connectors/mcp-memory-oauth.ts";
import { registerExternalMcpMemoryTools } from "../connectors/mcp-memory-tools.ts";
import { authenticateAdminApiRequest } from "./auth.ts";
import { isUnrestrictedHuman, parseJsonBody } from "./helpers.ts";
import { isSpaceCompartmentShredded } from "../runtime/basis.ts";
import {
  listSharedSpaceCompartmentIds,
  PRE_REDACTED_SENTINEL_SPACE_ID,
  redactByAllowedSpaceIds,
  redactBySpaceScope,
} from "../security/shared-space-policy.ts";
import {
  isIsolatedCompartmentId,
  type AuthSecurityDeps,
  type DaemonVariables,
  type RouteMemoryWikiDeps,
  type RouteNotesDeps,
  type RouteStorageCoreDeps,
} from "../types.ts";

type McpMemoryRouteDeps = Pick<RouteStorageCoreDeps, "kernel" | "store" | "nowMs"> &
  Pick<
    AuthSecurityDeps,
    | "allowedOrigins"
    | "authenticator"
    | "baseAuthenticator"
    | "sessionManager"
    | "getRedactorForAuth"
    | "getRedactorForSpace"
    | "getLeakFirewallForSpace"
  > &
  Pick<RouteMemoryWikiDeps, "memoryStore" | "cognitionQueries" | "commitmentStore" | "synthesisStore"> &
  Pick<RouteNotesDeps, "noteStore">;

function extractBearerToken(header: string | undefined): string | null {
  if (!header) return null;
  const trimmed = header.trim();
  if (!/^Bearer\s+/i.test(trimmed)) return null;
  const tok = trimmed.replace(/^Bearer\s+/i, "").trim();
  return tok.length > 0 ? tok : null;
}

/**
 * Registers public RFC 9728 / OAuth 2.1 PKCE endpoints and `ALL /mcp/memory` OUTSIDE `/api/*`
 * (protected at socket-loopback / DNS-rebinding / 256 KiB level in `http-bridge.ts`).
 */
export function registerPublicMcpMemoryRoutes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: McpMemoryRouteDeps,
): void {
  const getIssuerUrl = (rawReqUrl: string): URL => normalizeLoopbackIssuerUrl(rawReqUrl);

  const enforceMcpPerimeter = async (c: Context<{ Variables: DaemonVariables }>, next: Next) => {
    const remoteAddr = getRequestRemoteAddress(c.req.raw);
    if (remoteAddr !== undefined && !isMcpLoopbackAddress(remoteAddr)) {
      return c.json({ error: "NonLoopbackMcpDenied: external memory MCP is strictly loopback-only" }, 403);
    }
    const hostHeader = c.req.header("host") ?? new URL(c.req.url).host;
    const hdrCheck = validateMcpMemoryHeaders(hostHeader, c.req.header("origin"));
    if (!hdrCheck.ok) {
      return c.json({ error: hdrCheck.error }, hdrCheck.status as 403);
    }
    await next();
  };

  for (const pattern of [
    "/mcp/memory",
    "/mcp/memory/*",
    "/.well-known/oauth-protected-resource/*",
    "/.well-known/oauth-authorization-server",
    "/.well-known/oauth-authorization-server/*",
    "/oauth/mcp-memory/*",
  ]) {
    app.use(pattern, enforceMcpPerimeter);
  }

  app.get("/.well-known/oauth-protected-resource/mcp/memory", (c) => {
    const issuerUrl = getIssuerUrl(c.req.url);
    const { metadata } = buildProtectedResourceMetadataPayload(issuerUrl);
    return c.json(metadata, 200, { "cache-control": "no-store" });
  });

  app.get("/.well-known/oauth-authorization-server", async (c) => {
    const issuerUrl = getIssuerUrl(c.req.url);
    const { asMetadataRouter } = createSdkOAuthHandlers(deps.store.mcpMemory, issuerUrl);
    return invokeExpressOAuthHandler(asMetadataRouter, c.req.raw);
  });

  const handleAuthorize = async (c: { req: { url: string; method: string; raw: Request }; json: (b: unknown, s?: number) => Response }) => {
    const authRes = await authenticateAdminApiRequest(c as never, deps);
    if (!authRes.ok) return c.json({ error: authRes.error }, authRes.status);
    if (!isUnrestrictedHuman(authRes.auth)) {
      return c.json({ error: "SovereignGateDenied: OAuth consent requires unrestricted human authority" }, 403);
    }
    if (c.req.method === "GET" && authRes.auth.authMethod === "cookie") {
      return c.json({ error: "SovereignGateDenied: cookie-authenticated OAuth consent requires POST with verified same-origin header" }, 403);
    }
    const issuerUrl = getIssuerUrl(c.req.url);
    const { authorizeRouter } = createSdkOAuthHandlers(deps.store.mcpMemory, issuerUrl);
    return invokeExpressOAuthHandler(authorizeRouter, c.req.raw);
  };
  app.get("/oauth/mcp-memory/authorize", (c) => handleAuthorize(c as never));
  app.post("/oauth/mcp-memory/authorize", (c) => handleAuthorize(c as never));

  app.post("/oauth/mcp-memory/token", async (c) => {
    const issuerUrl = getIssuerUrl(c.req.url);
    const { tokenRouter } = createSdkOAuthHandlers(deps.store.mcpMemory, issuerUrl);
    return invokeExpressOAuthHandler(tokenRouter, c.req.raw);
  });

  app.all("/mcp/memory", async (c) => {
    const issuerUrl = getIssuerUrl(c.req.url);
    const { metadataUrl } = buildProtectedResourceMetadataPayload(issuerUrl);
    const challengeHeader = `Bearer resource_metadata="${metadataUrl}"`;

    const rawToken = extractBearerToken(c.req.header("authorization"));
    if (!rawToken) {
      return c.json({ error: "Unauthorized: Bearer slnmcp_* token required" }, 401, {
        "www-authenticate": challengeHeader,
        "cache-control": "no-store",
      });
    }
    const verified = deps.store.mcpMemory.verifyBearerToken(rawToken);
    if (!verified) {
      return c.json({ error: "Unauthorized: invalid, expired, or revoked MCP memory token" }, 401, {
        "www-authenticate": `${challengeHeader}, error="invalid_token"`,
        "cache-control": "no-store",
      });
    }
    if (!isResourceBoundToMcpMemory(verified.resource, issuerUrl)) {
      return c.json({ error: "Forbidden: token audience does not match /mcp/memory" }, 403);
    }

    const mcp = new McpServer({ name: "silan-memory-mcp", version: "0.5.0" });
    registerExternalMcpMemoryTools(mcp, deps, verified);
    const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
    await mcp.connect(transport);
    try {
      const res = await transport.handleRequest(c.req.raw);
      const headers = new Headers(res.headers);
      headers.set("cache-control", "no-store");
      return new Response(res.body, { status: res.status, headers });
    } finally {
      await transport.close().catch(() => {});
      await mcp.close().catch(() => {});
    }
  });
}

/** Registers human-only `/api/mcp-memory/*` administration routes (`isUnrestrictedHuman(auth)`). */
export function registerAdminMcpMemoryRoutes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: McpMemoryRouteDeps,
): void {
  app.get("/api/mcp-memory/clients", (c) => {
    const auth = c.get("auth");
    if (!isUnrestrictedHuman(auth)) return c.json({ error: "SovereignGateDenied" }, 403);
    c.set("sharedSpaceId", PRE_REDACTED_SENTINEL_SPACE_ID);
    return c.json({
      clients: deps.store.mcpMemory.listClients().map((cl) => redactByAllowedSpaceIds(deps, auth, cl, cl.allowedSpaceIds)),
    });
  });

  app.post("/api/mcp-memory/clients", async (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) return c.json({ error: "SovereignGateDenied" }, 403);
    const parsed = await parseJsonBody(c.req.raw, CreateMcpMemoryClientInputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);

    for (const spaceId of parsed.data.allowedSpaceIds) {
      const sp = deps.store.getSpace(spaceId);
      if (sp && isSpaceCompartmentShredded(deps, sp)) {
        return c.json({ error: `CompartmentShredded: space '${spaceId}' is forgotten` }, 410);
      }
      if (!sp || sp.status !== "active" || sp.lifecycleState !== "active" || isIsolatedCompartmentId(sp.compartmentId)) {
        return c.json({ error: `InvalidSpaceTarget: '${spaceId}' is missing, archived, or restricted` }, 400);
      }
    }
    const created = deps.store.mcpMemory.createClient(parsed.data);
    deps.store.emitEvent({
      type: "mcp_memory.client_created",
      spaceId: created.client.allowedSpaceIds[0] ?? null,
      entityId: created.client.id,
      authorityEpoch: deps.kernel.getAuthorityEpoch(),
      payload: {
        clientId: created.client.id,
        name: created.client.name,
        allowedSpaceIds: created.client.allowedSpaceIds,
        allowPropose: created.client.allowPropose,
      },
    });
    return c.json(created, 201);
  });

  app.patch("/api/mcp-memory/clients/:id", async (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) return c.json({ error: "SovereignGateDenied" }, 403);
    const parsed = await parseJsonBody(c.req.raw, UpdateMcpMemoryClientInputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    if (parsed.data.allowedSpaceIds) {
      for (const spaceId of parsed.data.allowedSpaceIds) {
        const sp = deps.store.getSpace(spaceId);
        if (sp && isSpaceCompartmentShredded(deps, sp)) {
          return c.json({ error: `CompartmentShredded: space '${spaceId}' is forgotten` }, 410);
        }
        if (!sp || sp.status !== "active" || sp.lifecycleState !== "active" || isIsolatedCompartmentId(sp.compartmentId)) {
          return c.json({ error: `InvalidSpaceTarget: '${spaceId}' is missing, archived, or restricted` }, 400);
        }
      }
    }
    const updated = deps.store.mcpMemory.updateClient(c.req.param("id"), parsed.data);
    if (!updated) return c.json({ error: "McpMemoryClientNotFound" }, 404);
    return c.json({ client: updated });
  });

  const handleRevoke = (c: { get: (k: "auth") => DaemonVariables["auth"]; req: { param: (k: string) => string }; json: (b: unknown, s?: number) => Response }) => {
    if (!isUnrestrictedHuman(c.get("auth"))) return c.json({ error: "SovereignGateDenied" }, 403);
    const revoked = deps.store.mcpMemory.revokeClient(c.req.param("id"));
    if (!revoked) return c.json({ error: "McpMemoryClientNotFound" }, 404);
    deps.store.emitEvent({
      type: "mcp_memory.client_revoked",
      spaceId: revoked.allowedSpaceIds[0] ?? null,
      entityId: revoked.id,
      authorityEpoch: deps.kernel.getAuthorityEpoch(),
      payload: { clientId: revoked.id },
    });
    return c.json({ client: revoked });
  };
  app.post("/api/mcp-memory/clients/:id/revoke", (c) => handleRevoke(c as never));
  app.delete("/api/mcp-memory/clients/:id", (c) => handleRevoke(c as never));

  app.get("/api/mcp-memory/proposals", (c) => {
    const auth = c.get("auth");
    if (!isUnrestrictedHuman(auth)) return c.json({ error: "SovereignGateDenied" }, 403);
    const spaceId = c.req.query("spaceId") || undefined;
    const rawStatus = c.req.query("status");
    const status = rawStatus === "pending" || rawStatus === "approved" || rawStatus === "rejected" ? rawStatus : undefined;
    const rawLimit = Number(c.req.query("limit") ?? "100");
    const limit = Number.isFinite(rawLimit) ? Math.min(500, Math.max(1, Math.floor(rawLimit))) : 100;
    const proposals = resolveCognitionQueries(deps).listExternalMemoryProposals({ spaceId, status, limit });
    if (!spaceId) {
      c.set("sharedSpaceId", PRE_REDACTED_SENTINEL_SPACE_ID);
      return c.json({ proposals: proposals.map((p) => redactBySpaceScope(deps, auth, p, p.spaceId)) });
    }
    return c.json({ proposals });
  });

  app.post("/api/mcp-memory/proposals/:id/resolve", async (c) => {
    const auth = c.get("auth");
    if (!isUnrestrictedHuman(auth)) return c.json({ error: "SovereignGateDenied" }, 403);
    const parsed = await parseJsonBody(c.req.raw, ResolveExternalMemoryProposalInputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const proposalId = c.req.param("id");
    const cogQueries = resolveCognitionQueries(deps);
    const existing = cogQueries.getExternalMemoryProposal(proposalId);
    if (!existing) return c.json({ error: "ExternalProposalNotFound" }, 404);
    try {
      const result = cogQueries.resolveExternalMemoryProposal({
        proposalId,
        decision: parsed.data.decision,
        resolvedBy: auth.principal ?? "human",
        nowMs: deps.nowMs(),
        strictCompartmentIds: new Set(listSharedSpaceCompartmentIds(deps)),
      });
      deps.store.emitEvent({
        type: "mcp_memory.proposal_resolved",
        spaceId: result.proposal.spaceId,
        entityId: result.proposal.id,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: {
          proposalId: result.proposal.id,
          decision: parsed.data.decision,
          approvedMemoryId: result.proposal.approvedMemoryId,
        },
      });
      return c.json(result);
    } catch (err) {
      if (err instanceof CompartmentShreddedError) return c.json({ error: err.message }, 410);
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes("AlreadyResolved")) return c.json({ error: msg }, 409);
      return c.json({ error: msg }, 400);
    }
  });
}
