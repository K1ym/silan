import type { Context, Hono } from "hono";
import {
  CreateFederationHandoffRequestSchema,
  IncomingClaimDecisionSchema,
  IncomingClaimStatusSchema,
  RegisterFederationPeerRequestSchema,
} from "../../../../packages/contracts/src/index.ts";
import { FederationError, type FederationService } from "../services/federation-service.ts";
import type { DaemonVariables, RouteStorageCoreDeps } from "../types.ts";
import { isUnrestrictedHuman, parseJsonBody, readRawJsonBody } from "./helpers.ts";

export type FederationRouteDeps = Pick<RouteStorageCoreDeps, "store" | "nowMs">;

export interface FederationRouteOptions {
  readonly federationService: FederationService;
}

/** Identifies the cryptographically authenticated federation inbox endpoint exempt from Cookie/Bearer admin middleware. */
export function isFederationInboxReceivePath(pathname: string): boolean {
  return pathname === "/api/federation/inbox/receive";
}

function isJsonContentType(raw: string | undefined): boolean {
  if (!raw) return false;
  const lower = raw.trim().toLowerCase();
  return lower === "application/json" || /^application\/json\s*;/.test(lower);
}

function mapFederationError(c: Context<{ Variables: DaemonVariables }>, err: unknown, fallbackCode: string) {
  if (err instanceof FederationError) {
    return c.json(
      {
        error: err.code,
        message: err.message,
        ...(err.findings ? { findings: err.findings } : {}),
        ...(err.detail ? { detail: err.detail } : {}),
      },
      err.status,
    );
  }
  return c.json({ error: fallbackCode, message: err instanceof Error ? err.message : fallbackCode }, 400);
}

/**
 * Registers `v1.0` pre-foundation Federation HTTP routes (`0` raw SQL):
 * - `GET /api/federation/identity`
 * - `GET /api/federation/peers`, `POST /api/federation/peers`, `DELETE /api/federation/peers/:peerId`
 * - `POST /api/federation/handoffs`
 * - `POST /api/federation/inbox/receive` (Ed25519 cryptographic auth, zero cookies, zero local side effects)
 * - `GET /api/federation/inbox`, `POST /api/federation/inbox/:claimId/decide`
 */
export function registerFederationRoutes(
  app: Hono<{ Variables: DaemonVariables }>,
  _deps: FederationRouteDeps,
  opts: FederationRouteOptions,
): void {
  const service = opts.federationService;

  app.get("/api/federation/identity", (c) => {
    c.header("Cache-Control", "no-store");
    return c.json({ identity: service.getIdentityCard() }, 200);
  });

  app.get("/api/federation/peers", (c) => {
    const auth = c.get("auth");
    if (!isUnrestrictedHuman(auth)) {
      return c.json({ error: "SovereignGateDenied", message: "Listing federation peers requires unrestricted human authority" }, 403);
    }
    const includeRevoked = c.req.query("includeRevoked") === "true";
    return c.json({ peers: service.listPeers({ includeRevoked }) }, 200);
  });

  app.post("/api/federation/peers", async (c) => {
    const auth = c.get("auth");
    if (!isUnrestrictedHuman(auth)) {
      return c.json({ error: "SovereignGateDenied", message: "Registering a federation peer requires unrestricted human authority" }, 403);
    }
    const parsed = await parseJsonBody(c.req.raw, RegisterFederationPeerRequestSchema);
    if (!parsed.ok) return c.json({ error: "ValidationError", message: parsed.error }, 400);
    try {
      const peer = service.registerPeer(auth, parsed.data);
      return c.json({ peer }, 201);
    } catch (err) {
      return mapFederationError(c, err, "RegisterFederationPeerFailed");
    }
  });

  app.delete("/api/federation/peers/:peerId", (c) => {
    const auth = c.get("auth");
    if (!isUnrestrictedHuman(auth)) {
      return c.json({ error: "SovereignGateDenied", message: "Revoking a federation peer requires unrestricted human authority" }, 403);
    }
    try {
      const peer = service.revokePeer(auth, c.req.param("peerId"));
      return c.json({ peer }, 200);
    } catch (err) {
      return mapFederationError(c, err, "RevokeFederationPeerFailed");
    }
  });

  app.post("/api/federation/handoffs", async (c) => {
    const auth = c.get("auth");
    if (!isUnrestrictedHuman(auth)) {
      return c.json({ error: "SovereignGateDenied", message: "Creating a federation handoff requires unrestricted human authority" }, 403);
    }
    const parsed = await parseJsonBody(c.req.raw, CreateFederationHandoffRequestSchema);
    if (!parsed.ok) return c.json({ error: "ValidationError", message: parsed.error }, 400);
    try {
      const result = await service.createAndSendHandoff(auth, parsed.data);
      if (result.handoff.deliveryStatus === "delivery_failed") {
        return c.json(
          {
            error: "FederationDeliveryFailed",
            message: result.remoteError ?? "Remote peer rejected federation handoff",
            remoteStatusCode: result.handoff.remoteStatusCode,
            handoff: result.handoff,
          },
          502,
        );
      }
      return c.json({ handoff: result.handoff, envelope: result.handoff.envelope }, 201);
    } catch (err) {
      return mapFederationError(c, err, "CreateFederationHandoffFailed");
    }
  });

  /** Cryptographically authenticated inbound receiver: NO cookies/bearer required; Ed25519 + allowlist + anti-replay fail-closed. */
  app.post("/api/federation/inbox/receive", async (c) => {
    c.header("Cache-Control", "no-store");
    if (!isJsonContentType(c.req.header("content-type"))) {
      return c.json({ error: "UnsupportedMediaType", message: "Content-Type must be application/json" }, 415);
    }
    const rawRead = await readRawJsonBody(c.req.raw);
    if (!rawRead.ok) return c.json({ error: "InvalidJsonBody", message: rawRead.error }, 400);
    try {
      const claim = service.receiveSignedEnvelope(rawRead.raw);
      return c.json({ claim }, 201);
    } catch (err) {
      return mapFederationError(c, err, "ReceiveFederationEnvelopeFailed");
    }
  });

  app.get("/api/federation/inbox", (c) => {
    const auth = c.get("auth");
    if (!isUnrestrictedHuman(auth)) {
      return c.json({ error: "SovereignGateDenied", message: "Listing federation inbox requires unrestricted human authority" }, 403);
    }
    const spaceId = c.req.query("spaceId") || undefined;
    const rawStatus = c.req.query("status");
    let status: ReturnType<typeof IncomingClaimStatusSchema.parse> | undefined;
    if (rawStatus !== undefined && rawStatus !== "") {
      const parsedStatus = IncomingClaimStatusSchema.safeParse(rawStatus);
      if (!parsedStatus.success) return c.json({ error: "ValidationError", message: `Invalid status '${rawStatus}'` }, 400);
      status = parsedStatus.data;
    }
    const rawLimit = Number(c.req.query("limit") ?? "50");
    const limit = Number.isFinite(rawLimit) ? Math.min(200, Math.max(1, Math.floor(rawLimit))) : 50;
    try {
      const claims = service.listIncomingClaims(auth, { spaceId, status, limit });
      return c.json({ claims }, 200);
    } catch (err) {
      return mapFederationError(c, err, "ListFederationInboxFailed");
    }
  });

  app.post("/api/federation/inbox/:claimId/decide", async (c) => {
    const auth = c.get("auth");
    if (!isUnrestrictedHuman(auth)) {
      return c.json({ error: "SovereignGateDenied", message: "Deciding a federation claim requires unrestricted human authority" }, 403);
    }
    const parsed = await parseJsonBody(c.req.raw, IncomingClaimDecisionSchema);
    if (!parsed.ok) return c.json({ error: "ValidationError", message: parsed.error }, 400);
    try {
      const result = service.decideIncomingClaim(auth, c.req.param("claimId"), parsed.data);
      return c.json(
        {
          claim: result.claim,
          ...(result.adoptedNote ? { adoptedNote: result.adoptedNote } : {}),
        },
        200,
      );
    } catch (err) {
      return mapFederationError(c, err, "DecideFederationClaimFailed");
    }
  });
}
