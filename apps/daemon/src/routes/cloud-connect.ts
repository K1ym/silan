import type { Hono } from "hono";
import { z } from "zod";
import {
  CloudConnectDeviceAuthPollRequestSchema,
  CloudConnectDeviceAuthStartRequestSchema,
  CloudConnectLinkRequestSchema,
  CloudConnectProbeRequestSchema,
  CloudConnectUnlinkRequestSchema,
} from "../../../../packages/contracts/src/index.ts";
import { CloudConnectError } from "../../../../packages/ports/src/cloud/index.ts";
import type { AuthSecurityDeps, DaemonVariables } from "../types.ts";
import { isUnrestrictedHuman, parseJsonBody } from "./helpers.ts";

const RelayProofBodySchema = z
  .object({
    proof: z.string().min(1).max(16_384),
  })
  .strict();

const ListEnvironmentsBodySchema = z
  .object({
    clerkToken: z.string().min(1).max(8192).optional(),
    deviceAuthFlowId: z.string().min(1).max(128).optional(),
  })
  .strict();

export function isPublicCloudConnectCallbackPath(pathname: string): boolean {
  return pathname === "/api/t3-connect/health" || pathname === "/api/t3-connect/mint-credential";
}

function mapCloudConnectError(err: unknown): { status: 400 | 401 | 403 | 409 | 500 | 502 | 503; code: string; message: string } {
  if (err instanceof CloudConnectError) {
    const raw = err.status;
    const status: 400 | 401 | 403 | 409 | 500 | 502 | 503 =
      raw === 400 || raw === 401 || raw === 403 || raw === 409 || raw === 502 || raw === 503
        ? raw
        : 500;
    return { status, code: err.code, message: err.message };
  }
  return {
    status: 500,
    code: "cloud_connect_error",
    message: err instanceof Error ? err.message : "Cloud Connect operation failed",
  };
}

/**
 * Mounts cryptographically authenticated inbound Relay callbacks OUTSIDE `/api/*` admin middleware.
 */
export function registerPublicCloudConnectRoutes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: Pick<AuthSecurityDeps, "cloudConnectService">,
): void {
  app.post("/api/t3-connect/health", async (c) => {
    c.header("Cache-Control", "no-store");
    if (!deps.cloudConnectService) {
      return c.json({ error: "CloudConnectUnavailable" }, 503);
    }
    const parsed = await parseJsonBody(c.req.raw, RelayProofBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    try {
      const res = deps.cloudConnectService.handleRelayHealthCallback(parsed.data.proof);
      return c.json(res, 200);
    } catch (err) {
      const mapped = mapCloudConnectError(err);
      return c.json({ error: mapped.message, code: mapped.code }, mapped.status);
    }
  });

  app.post("/api/t3-connect/mint-credential", async (c) => {
    c.header("Cache-Control", "no-store");
    if (!deps.cloudConnectService) {
      return c.json({ error: "CloudConnectUnavailable" }, 503);
    }
    const parsed = await parseJsonBody(c.req.raw, RelayProofBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    try {
      const res = deps.cloudConnectService.handleRelayMintCallback(parsed.data.proof);
      return c.json(res, 200);
    } catch (err) {
      const mapped = mapCloudConnectError(err);
      return c.json({ error: mapped.message, code: mapped.code }, mapped.status);
    }
  });
}

/**
 * Mounts sovereign human-only `/api/cloud-connect/*` administration routes INSIDE `/api/*` middleware.
 */
export function registerAdminCloudConnectRoutes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: Pick<AuthSecurityDeps, "cloudConnectService">,
): void {
  app.get("/api/cloud-connect/status", (c) => {
    c.header("Cache-Control", "no-store");
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json({ error: "SovereignGateDenied: human owner required" }, 403);
    }
    if (!deps.cloudConnectService) {
      return c.json({ error: "CloudConnectUnavailable" }, 503);
    }
    return c.json(deps.cloudConnectService.getStatus(), 200);
  });

  app.post("/api/cloud-connect/probe", async (c) => {
    c.header("Cache-Control", "no-store");
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json({ error: "SovereignGateDenied: human owner required" }, 403);
    }
    if (!deps.cloudConnectService) {
      return c.json({ error: "CloudConnectUnavailable" }, 503);
    }
    const text = await c.req.text();
    let reqData: z.infer<typeof CloudConnectProbeRequestSchema> = {};
    if (text.trim().length > 0) {
      try {
        const parsed = CloudConnectProbeRequestSchema.safeParse(JSON.parse(text));
        if (!parsed.success) return c.json({ error: "InvalidProbeRequest" }, 400);
        reqData = parsed.data;
      } catch {
        return c.json({ error: "InvalidJsonBody" }, 400);
      }
    }
    try {
      const res = await deps.cloudConnectService.probe(reqData);
      return c.json(res, 200);
    } catch (err) {
      const mapped = mapCloudConnectError(err);
      return c.json({ error: mapped.message, code: mapped.code }, mapped.status);
    }
  });

  app.post("/api/cloud-connect/device-auth/start", async (c) => {
    c.header("Cache-Control", "no-store");
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json({ error: "SovereignGateDenied: human owner required" }, 403);
    }
    if (!deps.cloudConnectService) {
      return c.json({ error: "CloudConnectUnavailable" }, 503);
    }
    const text = await c.req.text();
    let reqData: z.infer<typeof CloudConnectDeviceAuthStartRequestSchema> = {};
    if (text.trim().length > 0) {
      try {
        const parsed = CloudConnectDeviceAuthStartRequestSchema.safeParse(JSON.parse(text));
        if (!parsed.success) return c.json({ error: "InvalidDeviceAuthRequest" }, 400);
        reqData = parsed.data;
      } catch {
        return c.json({ error: "InvalidJsonBody" }, 400);
      }
    }
    try {
      const res = await deps.cloudConnectService.startDeviceAuth(reqData);
      return c.json(res, 200);
    } catch (err) {
      const mapped = mapCloudConnectError(err);
      return c.json({ error: mapped.message, code: mapped.code }, mapped.status);
    }
  });

  app.post("/api/cloud-connect/device-auth/poll", async (c) => {
    c.header("Cache-Control", "no-store");
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json({ error: "SovereignGateDenied: human owner required" }, 403);
    }
    if (!deps.cloudConnectService) {
      return c.json({ error: "CloudConnectUnavailable" }, 503);
    }
    const parsed = await parseJsonBody(c.req.raw, CloudConnectDeviceAuthPollRequestSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    try {
      const res = await deps.cloudConnectService.pollDeviceAuth(parsed.data.flowId);
      return c.json(res, 200);
    } catch (err) {
      const mapped = mapCloudConnectError(err);
      return c.json({ error: mapped.message, code: mapped.code }, mapped.status);
    }
  });

  app.post("/api/cloud-connect/link", async (c) => {
    c.header("Cache-Control", "no-store");
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json({ error: "SovereignGateDenied: human owner required" }, 403);
    }
    if (!deps.cloudConnectService) {
      return c.json({ error: "CloudConnectUnavailable" }, 503);
    }
    const parsed = await parseJsonBody(c.req.raw, CloudConnectLinkRequestSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    try {
      const status = await deps.cloudConnectService.link(parsed.data);
      return c.json(status, 200);
    } catch (err) {
      const mapped = mapCloudConnectError(err);
      return c.json({ error: mapped.message, code: mapped.code }, mapped.status);
    }
  });

  app.post("/api/cloud-connect/environments", async (c) => {
    c.header("Cache-Control", "no-store");
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json({ error: "SovereignGateDenied: human owner required" }, 403);
    }
    if (!deps.cloudConnectService) {
      return c.json({ error: "CloudConnectUnavailable" }, 503);
    }
    const parsed = await parseJsonBody(c.req.raw, ListEnvironmentsBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    try {
      const res = await deps.cloudConnectService.listEnvironments(parsed.data);
      return c.json(res, 200);
    } catch (err) {
      const mapped = mapCloudConnectError(err);
      return c.json({ error: mapped.message, code: mapped.code }, mapped.status);
    }
  });

  app.post("/api/cloud-connect/tunnel/start", async (c) => {
    c.header("Cache-Control", "no-store");
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json({ error: "SovereignGateDenied: human owner required" }, 403);
    }
    if (!deps.cloudConnectService) {
      return c.json({ error: "CloudConnectUnavailable" }, 503);
    }
    try {
      const status = await deps.cloudConnectService.startTunnel();
      return c.json(status, 200);
    } catch (err) {
      const mapped = mapCloudConnectError(err);
      return c.json({ error: mapped.message, code: mapped.code }, mapped.status);
    }
  });

  app.post("/api/cloud-connect/tunnel/stop", async (c) => {
    c.header("Cache-Control", "no-store");
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json({ error: "SovereignGateDenied: human owner required" }, 403);
    }
    if (!deps.cloudConnectService) {
      return c.json({ error: "CloudConnectUnavailable" }, 503);
    }
    try {
      const status = await deps.cloudConnectService.stopTunnel();
      return c.json(status, 200);
    } catch (err) {
      const mapped = mapCloudConnectError(err);
      return c.json({ error: mapped.message, code: mapped.code }, mapped.status);
    }
  });

  app.delete("/api/cloud-connect/link", async (c) => {
    c.header("Cache-Control", "no-store");
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json({ error: "SovereignGateDenied: human owner required" }, 403);
    }
    if (!deps.cloudConnectService) {
      return c.json({ error: "CloudConnectUnavailable" }, 503);
    }
    const text = await c.req.text();
    let reqData: z.infer<typeof CloudConnectUnlinkRequestSchema> = {};
    if (text.trim().length > 0) {
      try {
        const parsed = CloudConnectUnlinkRequestSchema.safeParse(JSON.parse(text));
        if (!parsed.success) return c.json({ error: "InvalidUnlinkRequest" }, 400);
        reqData = parsed.data;
      } catch {
        return c.json({ error: "InvalidJsonBody" }, 400);
      }
    }
    try {
      const status = await deps.cloudConnectService.unlink(reqData);
      return c.json(status, 200);
    } catch (err) {
      const mapped = mapCloudConnectError(err);
      return c.json({ error: mapped.message, code: mapped.code }, mapped.status);
    }
  });
}
