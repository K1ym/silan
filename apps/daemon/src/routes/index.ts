import { readFileSync } from "node:fs";
import { Hono } from "hono";
import { detectSharedSpaceIdFromRequest, PRE_REDACTED_SENTINEL_SPACE_ID } from "../security/shared-space-policy.ts";
import {
  DaemonDiagnosticsBuffer,
  DesktopBootstrapTokenStore,
} from "../services/diagnostics-buffer.ts";
import {
  createDaemonHybridMemoryPort,
  createDaemonModelCatalogPort,
  createDaemonNoteMountPort,
  createDaemonTodayNotePort,
  createDaemonWikiStoragePort,
} from "../services/memory-wiki.ts";
import type { DaemonDeps, DaemonRouterDeps, DaemonVariables } from "../types.ts";
import { isOriginAllowed, parseStrictOrigin } from "../http-bridge.ts";
import {
  authenticateAdminApiRequest,
  effectiveAllowedOrigins,
  isPublicSessionAuthPath,
  registerPublicAuthRoutes,
  registerWsTicketRoute,
} from "./auth.ts";
import { registerPrivacyAndBackupRoutes } from "./backup.ts";
import { registerBotDirectTurnRoutes } from "./bot-turn.ts";
import { registerBotRoutes } from "./bots.ts";
import { registerBrowserRoutes } from "./browser.ts";
import { registerCanvasRoutes } from "./canvases.ts";
import { registerCognitionOnboardingRoutes } from "./cognition-onboarding.ts";
import {
  isPublicCloudConnectCallbackPath,
  registerAdminCloudConnectRoutes,
  registerPublicCloudConnectRoutes,
} from "./cloud-connect.ts";
import { registerCognitionRoutes } from "./cognition.ts";
import { registerCollaborationRoutes } from "./collaborations.ts";
import { registerConnectorRoutes } from "./connectors.ts";
import { registerConversationRoutes } from "./conversations.ts";
import { registerCoreRoutes } from "./core.ts";
import { registerDailyRoutes } from "./daily.ts";
import { registerEffectsRoutes } from "./effects.ts";
import { isFederationInboxReceivePath, registerFederationRoutes } from "./federation.ts";
import { registerFileRoutes } from "./files.ts";
import { registerWorkspaceGrantRoutes } from "./grants.ts";
import { isUnrestrictedHuman } from "./helpers.ts";
import { isImeApiPath, registerImeOAuthRoutes, registerImeRoutes } from "./ime.ts";
import { registerIsolatedRunRoutes } from "./isolated.ts";
import { registerLineageRoutes } from "./lineage.ts";
import { registerAdminMcpMemoryRoutes, registerPublicMcpMemoryRoutes } from "./mcp-memory.ts";
import { registerMcpRoutes } from "./mcp.ts";
import { registerMemoryConsolidationRoutes } from "./memory-consolidation.ts";
import { registerMemoryRoutes } from "./memory.ts";
import { registerModelCatalogRoutes } from "./model-catalog.ts";
import { registerNodeRoutes } from "./nodes.ts";
import { registerNoteRevisionRoutes } from "./note-revisions.ts";
import { registerNoteRoutes } from "./notes.ts";
import { registerPlanRoutes } from "./plans.ts";
import { registerPlaybookV2Routes } from "./playbooks.ts";
import { registerSeamsRoutes } from "./seams.ts";
import { registerProactiveTriggerRoutes } from "./proactive-triggers.ts";
import { registerSpaceRecipeRoutes } from "./recipes.ts";
import { registerRuntimeRoutes } from "./runtime.ts";
import { registerS2Routes } from "./s2.ts";
import { registerS2RunRoutes } from "./s2-runs.ts";
import { registerSecurityRoutes } from "./security.ts";
import { registerSettingsRoutes } from "./settings.ts";
import { registerSharedSpaceModeBRoutes } from "./shared-space-mode-b.ts";
import { registerSharedSpaceRoutes } from "./shared-spaces.ts";
import { registerSovereigntyRoutes } from "./sovereignty.ts";
import { registerPortableSpaceRecipeRoutes } from "./space-recipes.ts";
import { registerStaticWebRoutes } from "./static-web.ts";
import { registerSystemDesktopRoutes } from "./system-desktop.ts";
import { registerTodayAndMountRoutes } from "./today.ts";
import { registerTrustCellRoutes } from "./trust-cells.ts";
import { registerWikiRoutes, registerMemoryV2Routes } from "./wiki.ts";
import { registerWorkspaceBootstrapRoutes } from "./workspace-bootstrap.ts";
import { registerWorkstreamDriftRoutes } from "./workstreams-drift.ts";

export type { DaemonDeps, DaemonRouterDeps, DaemonVariables };

const NON_CANONICAL_PATH_RX = /(?:\/\/|\\|%2e|%2f|%5c|%00|\/\.\.?(?:\/|$))/i;

export const DAEMON_VERSION: string = (() => {
  try {
    const raw = JSON.parse(readFileSync(new URL("../../../../package.json", import.meta.url), "utf8")) as {
      version?: unknown;
    };
    return typeof raw.version === "string" && raw.version.length > 0 ? raw.version : "2.0.0-alpha.5";
  } catch {
    return "2.0.0-alpha.5";
  }
})();

export function createDaemonRouter(deps: DaemonDeps): Hono<{ Variables: DaemonVariables }> {
  const app = new Hono<{ Variables: DaemonVariables }>();
  const desktopBootstrapStore = new DesktopBootstrapTokenStore({ nowMs: deps.nowMs });
  const diagnosticsBuffer = new DaemonDiagnosticsBuffer({
    nowMs: deps.nowMs,
    getRedactor: () => deps.redactor,
    getScanner: () => deps.scanner,
  });
  const unhandledErrorRequests = new WeakSet<Request>();

  app.onError((err, c) => {
    unhandledErrorRequests.add(c.req.raw);
    const reqPathname = (() => {
      try {
        return new URL(c.req.url).pathname;
      } catch {
        return c.req.path;
      }
    })();
    diagnosticsBuffer.recordUnhandledError({
      method: c.req.method,
      path: reqPathname,
      status: 500,
      error: err,
    });
    return c.json({ error: "InternalServerError" }, 500);
  });
  app.notFound((c) => c.json({ error: "NotFound" }, 404));

  // Record non-streaming 5xx HTTP responses into the sanitized in-memory diagnostics ring buffer.
  app.use("*", async (c, next) => {
    await next();
    if (!c.res || c.res.status < 500 || unhandledErrorRequests.has(c.req.raw)) {
      return;
    }
    const contentType = c.res.headers.get("content-type") ?? "";
    let summary = `HTTP ${c.res.status}`;
    if (contentType.includes("application/json")) {
      try {
        const cloned = (await c.res.clone().json()) as { error?: unknown; message?: unknown };
        if (typeof cloned?.error === "string" && cloned.error.trim()) {
          summary = cloned.error.trim();
        } else if (typeof cloned?.message === "string" && cloned.message.trim()) {
          summary = cloned.message.trim();
        }
      } catch {
        // preserve default status summary
      }
    } else if (contentType.startsWith("text/") && !contentType.includes("text/event-stream")) {
      try {
        const rawText = (await c.res.clone().text()).trim();
        if (rawText) summary = rawText.slice(0, 500);
      } catch {
        // preserve default status summary
      }
    }
    const reqPathname = (() => {
      try {
        return new URL(c.req.url).pathname;
      } catch {
        return c.req.path;
      }
    })();
    diagnosticsBuffer.recordHttp5xx({
      method: c.req.method,
      path: reqPathname,
      status: c.res.status,
      summary,
    });
  });

  // Fail closed on any non-canonical / traversal pathname before routing or auth dispatch.
  app.use("*", async (c, next) => {
    const rawPathname = new URL(c.req.url).pathname;
    if (NON_CANONICAL_PATH_RX.test(rawPathname)) {
      return c.json({ error: "BadRequest: non-canonical path rejected" }, 400);
    }
    await next();
  });

  // Strict allowlisted CORS for explicitly trusted cross-origins (e.g. `https://app.silan.io` when Silan Connect is linked).
  app.use("*", async (c, next) => {
    const originHeader = c.req.header("origin");
    if (!originHeader) {
      await next();
      return;
    }
    const reqUrl = new URL(c.req.url);
    const parsedOrigin = parseStrictOrigin(originHeader);
    if (parsedOrigin === reqUrl.origin) {
      await next();
      return;
    }
    const allowed =
      parsedOrigin !== null &&
      isOriginAllowed(originHeader, reqUrl.origin, effectiveAllowedOrigins(deps));
    if (c.req.method === "OPTIONS") {
      if (!allowed) {
        return c.json({ error: "CrossOriginDenied" }, 403);
      }
      return new Response(null, {
        status: 204,
        headers: {
          "Access-Control-Allow-Origin": parsedOrigin,
          "Access-Control-Allow-Credentials": "true",
          "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Silan-Token, Last-Event-ID",
          "Access-Control-Max-Age": "600",
          Vary: "Origin, Access-Control-Request-Method, Access-Control-Request-Headers",
        },
      });
    }
    await next();
    if (allowed && c.res) {
      const headers = new Headers(c.res.headers);
      headers.set("Access-Control-Allow-Origin", parsedOrigin);
      headers.set("Access-Control-Allow-Credentials", "true");
      const existingVary = headers.get("Vary");
      if (!existingVary) {
        headers.set("Vary", "Origin");
      } else if (!existingVary.toLowerCase().split(",").map((s) => s.trim()).includes("origin")) {
        headers.set("Vary", `${existingVary}, Origin`);
      }
      c.res = new Response(c.res.body, {
        status: c.res.status,
        statusText: c.res.statusText,
        headers,
      });
    }
  });

  app.get("/health", (c) => {
    return c.json({
      ok: true,
      status: "ready",
      version: DAEMON_VERSION,
      chainValid: deps.startupReport.chainValid,
      startupPhases: deps.startupReport.phases,
      reconciledCount: deps.startupReport.reconciledEffects.length,
    });
  });

  // Public RFC 9449 DPoP OAuth, RFC 9728/OAuth 2.1 Memory MCP & browser session endpoints (OUTSIDE `/api/*`).
  registerImeOAuthRoutes(app, deps);
  registerPublicMcpMemoryRoutes(app, deps);
  registerPublicAuthRoutes(app, deps, { desktopBootstrapStore });
  registerPublicCloudConnectRoutes(app, deps);

  app.use("/api/*", async (c, next) => {
    // Strictly isolate `/api/ime/*` (ES256 DPoP), `/api/auth/session` (public browser login/probe/logout),
    // `/api/t3-connect/*` (Ed25519 Relay callbacks), and `/api/federation/inbox/receive` (Ed25519 envelope auth).
    if (
      isImeApiPath(c.req.path) ||
      isPublicSessionAuthPath(c.req.path) ||
      isPublicCloudConnectCallbackPath(c.req.path) ||
      isFederationInboxReceivePath(c.req.path)
    ) {
      await next();
      return;
    }

    const authRes = await authenticateAdminApiRequest(c, deps);
    if (!authRes.ok) return c.json({ error: authRes.error }, authRes.status);
    const auth = authRes.auth;
    c.set("auth", auth);
    const preSharedScopeId = detectSharedSpaceIdFromRequest(deps, c.req.method, c.req.path, c.req.query("spaceId"));
    await next();

    // Scope-isolated response redaction: never run another space's or global vault secrets
    // as a redaction oracle against non-human or space-bound callers' echoed inputs.
    const isIsoPath = c.req.path === "/api/isolated-runs" || c.req.path.startsWith("/api/isolated-runs/");
    const sharedScopeId = c.get("sharedSpaceId") ?? preSharedScopeId;
    const scopedRedactor = sharedScopeId === PRE_REDACTED_SENTINEL_SPACE_ID ? null
      : sharedScopeId ? deps.getRedactorForSpace(sharedScopeId)
      : deps.getRedactorForAuth(isIsoPath && isUnrestrictedHuman(auth) ? { ...auth, spaceId: null } : auth);
    if (scopedRedactor && scopedRedactor.size() > 0 && c.res && c.res.body) {
      const contentType = c.res.headers.get("content-type") ?? "";
      if (contentType.includes("text/event-stream")) {
        const dec = new TextDecoder();
        const enc = new TextEncoder();
        let carry = "";
        const redactedStream = c.res.body.pipeThrough(
          new TransformStream<Uint8Array, Uint8Array>({
            transform(chunk, controller) {
              carry += dec.decode(chunk, { stream: true });
              const res = scopedRedactor.redactSafeStreamingPrefix(carry);
              carry = res.remainder;
              if (res.emitted) controller.enqueue(enc.encode(res.emitted));
            },
            flush(controller) {
              carry += dec.decode();
              if (carry) controller.enqueue(enc.encode(scopedRedactor.redactText(carry)));
            },
          }),
        );
        const headers = new Headers(c.res.headers);
        headers.delete("content-length");
        c.res = new Response(redactedStream, { status: c.res.status, headers });
      } else if (contentType.includes("json") || contentType.startsWith("text/")) {
        const rawText = await c.res.text();
        const safeText = scopedRedactor.redactText(rawText);
        const headers = new Headers(c.res.headers);
        headers.delete("content-length");
        c.res = new Response(safeText, { status: c.res.status, headers });
      }
    }
  });

  registerCoreRoutes(app, deps);
  registerWsTicketRoute(app, deps);
  registerSettingsRoutes(app, deps);
  registerModelCatalogRoutes(app, deps, { catalogPort: createDaemonModelCatalogPort(deps) });
  registerConversationRoutes(app, deps);
  registerFileRoutes(app, deps);
  // Register static memory consolidation & v2 routes BEFORE parameterized `/api/memory/:id`
  registerMemoryConsolidationRoutes(app, deps);
  registerMemoryV2Routes(app, deps, { hybridPort: createDaemonHybridMemoryPort(deps) });
  registerBotRoutes(app, deps);
  registerBotDirectTurnRoutes(app, deps);
  registerCollaborationRoutes(app, deps);
  registerBrowserRoutes(app, deps);
  registerMcpRoutes(app, deps);
  registerAdminMcpMemoryRoutes(app, deps);
  registerConnectorRoutes(app, deps);
  registerNodeRoutes(app, deps);
  registerWorkstreamDriftRoutes(app, deps);
  registerLineageRoutes(app, deps);
  registerIsolatedRunRoutes(app, deps);
  registerMemoryRoutes(app, deps);
  registerNoteRoutes(app, deps);
  registerNoteRevisionRoutes(app, deps);
  registerCanvasRoutes(app, deps);
  registerTodayAndMountRoutes(app, deps, {
    todayPort: createDaemonTodayNotePort(deps),
    mountPort: createDaemonNoteMountPort(deps),
  });
  registerWikiRoutes(app, deps, { wikiStorage: createDaemonWikiStoragePort(deps) });
  registerDailyRoutes(app, deps);
  registerCognitionRoutes(app, deps);
  registerCognitionOnboardingRoutes(app, deps);
  registerRuntimeRoutes(app, deps);
  registerS2Routes(app, deps);
  registerS2RunRoutes(app, deps);
  registerPlanRoutes(app, deps);
  registerPlaybookV2Routes(app, deps);
  registerSeamsRoutes(app, deps);
  registerSharedSpaceRoutes(app, deps);
  registerSharedSpaceModeBRoutes(app, deps);
  registerSpaceRecipeRoutes(app, deps);
  registerPortableSpaceRecipeRoutes(app, deps, {
    proactiveTriggerService: deps.proactiveTriggerService,
  });
  if (deps.proactiveTriggerService) {
    registerProactiveTriggerRoutes(app, deps, {
      proactiveTriggerService: deps.proactiveTriggerService,
    });
  }
  registerTrustCellRoutes(app, deps);
  registerWorkspaceGrantRoutes(app, deps);
  registerEffectsRoutes(app, deps);
  registerSecurityRoutes(app, deps);
  registerSystemDesktopRoutes(app, deps, {
    wsHub: deps.wsHub,
    desktopBootstrapStore,
    diagnosticsBuffer,
    daemonVersion: DAEMON_VERSION,
  });
  registerAdminCloudConnectRoutes(app, deps);
  if (deps.federationService) {
    registerFederationRoutes(app, deps, { federationService: deps.federationService });
  }
  registerImeRoutes(app, deps);
  registerSovereigntyRoutes(app, deps);
  registerPrivacyAndBackupRoutes(app, deps);
  registerWorkspaceBootstrapRoutes(app, deps);
  if (deps.webDistDir) registerStaticWebRoutes(app, { webDistDir: deps.webDistDir });
  return app;
}
