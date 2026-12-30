import fs from "node:fs";
import path from "node:path";
import type { Hono } from "hono";
import { z } from "zod";
import {
  E2eeEnvelopeV1Schema,
  IdSchema,
  NodeCapCeilingSchema,
  NodeDispatchTaskBodySchema,
  NodePairBodySchema,
  NodePairTokenBodySchema,
} from "../../../../packages/contracts/src/index.ts";
import {
  assertValidLocalAllowlist,
  decodeStrict32ByteKey,
  normalizeOriginTuple,
  resolveAndValidateHost,
  SsrfBlockedError,
  type NetDnsLookupFn,
} from "../../../../packages/ports/src/index.ts";
import { secureDeleteFile, type OutputRedactor } from "../../../../packages/secrets/src/index.ts";
import { registerExecutionNodePort } from "../connectors/node-hub.ts";
import { STANDBY_INBOX_PERSISTENCE } from "../connectors/node-standby-inbox.ts";
import {
  AdoptNodeLeaseBodySchema,
  adoptStagedNodeLeaseResult,
  deleteStagedAdoptionReceipt,
  executeGovernedSpaceNodeDispatch,
  loadStagedAdoptionReceipt,
} from "../services/node-staged-adoption.ts";
import {
  deleteStagedLeaseInputBinding,
  loadSpaceLocalOnlyPolicy,
  normalizeLocalOnlyPaths,
  saveSpaceLocalOnlyPolicy,
  UpdateSpaceLocalOnlyPolicyBodySchema,
} from "../services/node-staged-inputs.ts";
import { deriveActorId, isUnrestrictedHuman, parseJsonBody, resolveAuthorizedSpaceId } from "./helpers.ts";
import { isSpaceCompartmentShredded } from "../runtime/basis.ts";
import type {
  AuthSecurityDeps,
  RouteConnectorsDeps,
  DaemonVariables,
  RouteMemoryWikiDeps,
  RouteStorageCoreDeps,
} from "../types.ts";

type NodeRouteDeps = Pick<
  RouteStorageCoreDeps,
  "daemonHost" | "dataDir" | "envelopeStore" | "getDaemonPort" | "kernel" | "nowMs" | "store"
> &
  Pick<
    AuthSecurityDeps,
    "getLeakFirewallForAuth" | "getLeakFirewallForSpace" | "getRedactorForAuth" | "getRedactorForSpace" | "kekManager"
  > &
  Pick<RouteMemoryWikiDeps, "memoryStore"> &
  Pick<RouteConnectorsDeps, "nodeHub" | "netDnsLookup">;
import { PRE_REDACTED_SENTINEL_SPACE_ID, redactByAllowedSpaceIds } from "../security/shared-space-policy.ts";

const SubmitNodeEnvelopeBodySchema = z
  .object({
    envelope: E2eeEnvelopeV1Schema,
  })
  .strict();

const ReclaimRelayBodySchema = z
  .object({
    relayUrl: z.string().trim().min(1).max(1024),
    deviceLabel: z.string().trim().min(1).max(160).optional(),
    allowPrivateLan: z.boolean().optional(),
    localAllowlist: z.array(z.string().trim().min(1).max(512)).max(16).optional(),
  })
  .strict();

async function validateNodeUrlWithSsrf(
  rawUrl: string | null | undefined,
  policy: {
    daemonHost: string;
    daemonPort: number;
    allowPrivateLan: boolean;
    localAllowlist: readonly string[];
    dnsLookup?: NetDnsLookupFn;
  },
): Promise<{ ok: true } | { ok: false; status: 400 | 403; error: string }> {
  if (!rawUrl) return { ok: true };
  const norm = normalizeOriginTuple(rawUrl);
  if (!norm) return { ok: false, status: 400, error: "InvalidUrl: expected http(s):// or ws(s):// URL" };
  try {
    await resolveAndValidateHost({
      scheme: norm.scheme,
      hostname: norm.hostname,
      port: norm.port,
      daemonHost: policy.daemonHost,
      daemonPort: policy.daemonPort,
      allowPrivateLan: policy.allowPrivateLan,
      localAllowlist: policy.localAllowlist,
      dnsLookup: policy.dnsLookup,
    });
    return { ok: true };
  } catch (err) {
    if (err instanceof SsrfBlockedError) {
      return { ok: false, status: 403, error: err.message };
    }
    return { ok: false, status: 400, error: err instanceof Error ? err.message : "InvalidUrl" };
  }
}

function redactJsonValue(val: unknown, redactor: OutputRedactor, depth = 0): unknown {
  if (depth > 32) return val;
  if (typeof val === "string") return redactor.redactText(val);
  if (Array.isArray(val)) return val.map((item) => redactJsonValue(item, redactor, depth + 1));
  if (val && typeof val === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      out[k] = redactJsonValue(v, redactor, depth + 1);
    }
    return out;
  }
  return val;
}

/**
 * Registers Multi-Machine Execution Node & Blind E2EE Standby Relay routes (`F-06.06`, `F-04.06`).
 * - Pairing token issuance, revoke, and forget strictly require `isUnrestrictedHuman(auth)`.
 * - Remote Execution Nodes are capped strictly at `reversible` (§7 Decision 4 Option A).
 * - Dispatch runs `OutboundLeakFirewall` (`422`), allocates `kernel.nextFencingToken()`, and mints
 *   an attenuated `CapToken` via `attenuateCap()` bound to `kernel.getAuthorityEpoch()`.
 */
export function registerNodeRoutes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: NodeRouteDeps,
): void {
  app.post("/api/nodes/pair-token", async (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json({ error: "SovereignGateDenied: node pairing token requires unrestricted human authority" }, 403);
    }
    const parsed = await parseJsonBody(c.req.raw, NodePairTokenBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    for (const sid of parsed.data.allowedSpaceIds) {
      const sp = deps.store.getSpace(sid);
      if (!sp) return c.json({ error: `SpaceNotFound: '${sid}'` }, 404);
      if (isSpaceCompartmentShredded(deps, sp)) return c.json({ error: `CompartmentShredded: '${sid}'` }, 410);
    }
    try {
      assertValidLocalAllowlist(parsed.data.localAllowlist, {
        daemonHost: deps.daemonHost,
        daemonPort: deps.getDaemonPort(),
      });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "InvalidLocalAllowlist" }, err instanceof SsrfBlockedError ? 403 : 400);
    }
    const issued = deps.store.nodes.issuePairingToken({
      allowedSpaceIds: parsed.data.allowedSpaceIds,
      capCeiling: NodeCapCeilingSchema.parse(parsed.data.capCeiling ?? {}),
      ttlSeconds: parsed.data.ttlSeconds,
      allowPrivateLan: parsed.data.allowPrivateLan,
      localAllowlist: parsed.data.localAllowlist,
    });
    return c.json({ ...issued, primaryIdentity: deps.nodeHub.getPublicIdentity() }, 201);
  });

  app.post("/api/nodes/pair", async (c) => {
    const parsed = await parseJsonBody(c.req.raw, NodePairBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    if (!decodeStrict32ByteKey(parsed.data.ed25519PubB64) || !decodeStrict32ByteKey(parsed.data.x25519PubB64)) {
      return c.json({ error: "InvalidPublicKey: ed25519PubB64 and x25519PubB64 must decode to 32 bytes" }, 400);
    }

    try {
      const tokPolicy = deps.store.nodes.peekPairingTokenPolicy(parsed.data.pairToken);
      const urlPolicy = {
        daemonHost: deps.daemonHost,
        daemonPort: deps.getDaemonPort(),
        allowPrivateLan: tokPolicy.allowPrivateLan,
        localAllowlist: tokPolicy.localAllowlist,
        dnsLookup: deps.netDnsLookup,
      };
      const epCheck = await validateNodeUrlWithSsrf(parsed.data.endpointUrl, urlPolicy);
      if (!epCheck.ok) return c.json({ error: epCheck.error }, epCheck.status);
      const relayCheck = await validateNodeUrlWithSsrf(parsed.data.relayUrl, urlPolicy);
      if (!relayCheck.ok) return c.json({ error: relayCheck.error }, relayCheck.status);

      const epoch = deps.kernel.getAuthorityEpoch();
      const node = deps.store.nodes.consumePairingTokenAndRegisterNode({
        pairToken: parsed.data.pairToken,
        nodeId: parsed.data.nodeId,
        name: parsed.data.name,
        ed25519PubB64: parsed.data.ed25519PubB64,
        x25519PubB64: parsed.data.x25519PubB64,
        transportMode: parsed.data.transportMode,
        endpointUrl: parsed.data.endpointUrl ?? null,
        relayUrl: parsed.data.relayUrl ?? null,
        authorityEpoch: epoch,
      });
      registerExecutionNodePort(deps.kernel, node.id);
      if (node.relayUrl) {
        await deps.nodeHub
          .ensureRelaySubscription(node.relayUrl, { allowPrivateLan: node.allowPrivateLan, localAllowlist: node.localAllowlist })
          .catch(() => {});
      }
      deps.store.emitEvent({
        type: "node.paired",
        spaceId: null,
        entityId: node.id,
        authorityEpoch: epoch,
        payload: { name: node.name, transportMode: node.transportMode, allowedSpaceIds: node.allowedSpaceIds },
      });
      return c.json({ node, primaryIdentity: deps.nodeHub.getPublicIdentity() }, 201);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "NodePairFailed";
      if (msg.includes("AlreadyUsed") || msg.includes("UNIQUE")) return c.json({ error: msg }, 409);
      if (msg.includes("InvalidPairingToken") || msg.includes("Expired")) return c.json({ error: msg }, 403);
      return c.json({ error: msg }, 400);
    }
  });

  app.get("/api/nodes", (c) => {
    const auth = c.get("auth");
    const includeRevoked = c.req.query("includeRevoked") === "true";
    const rawSpaceId = c.req.query("spaceId");
    if (isUnrestrictedHuman(auth)) {
      c.set("sharedSpaceId", PRE_REDACTED_SENTINEL_SPACE_ID);
      return c.json({
        nodes: deps.store.nodes
          .listNodes({ spaceId: rawSpaceId || undefined, includeRevoked })
          .map((n) => redactByAllowedSpaceIds(deps, auth, n, n.allowedSpaceIds)),
        primaryIdentity: deps.nodeHub.getPublicIdentity(),
      });
    }
    const scope = resolveAuthorizedSpaceId(auth, rawSpaceId || undefined);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    if (!scope.spaceId) return c.json({ nodes: [] });
    return c.json({ nodes: deps.store.nodes.listNodes({ spaceId: scope.spaceId, includeRevoked }) });
  });

  app.post("/api/nodes/:nodeId/revoke", async (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json({ error: "SovereignGateDenied: node revocation requires unrestricted human authority" }, 403);
    }
    const nodeId = c.req.param("nodeId");
    if (!IdSchema.safeParse(nodeId).success) return c.json({ error: "InvalidNodeId" }, 400);
    const res = deps.store.nodes.revokeNode(nodeId);
    if (!res) return c.json({ error: "NodeNotFound" }, 404);
    const epoch = deps.kernel.getAuthorityEpoch();
    for (const lease of res.revokedLeases) {
      await deps.nodeHub.pushRevokeLease(res.node, lease, epoch, "NodeRevoked");
      deps.store.emitEvent({
        type: "node.lease_revoked",
        spaceId: lease.spaceId,
        entityId: lease.leaseId,
        authorityEpoch: epoch,
        payload: { nodeId: res.node.id, fencingToken: lease.fencingToken, reason: "NodeRevoked" },
      });
    }
    deps.nodeHub.disconnectNode(res.node.id, "NodeRevoked");
    deps.store.emitEvent({
      type: "node.revoked",
      spaceId: null,
      entityId: res.node.id,
      authorityEpoch: epoch,
      payload: { revokedLeaseCount: res.revokedLeases.length },
    });
    return c.json({ node: res.node, revokedLeaseIds: res.revokedLeases.map((l) => l.leaseId) });
  });

  app.delete("/api/nodes/:nodeId", async (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json({ error: "SovereignGateDenied: node forget requires unrestricted human authority" }, 403);
    }
    const nodeId = c.req.param("nodeId");
    if (!IdSchema.safeParse(nodeId).success) return c.json({ error: "InvalidNodeId" }, 400);
    const revoked = deps.store.nodes.revokeNode(nodeId);
    if (!revoked) return c.json({ error: "NodeNotFound" }, 404);
    const epoch = deps.kernel.getAuthorityEpoch();
    for (const lease of revoked.revokedLeases) {
      await deps.nodeHub.pushRevokeLease(revoked.node, lease, epoch, "NodeForgotten");
    }
    deps.nodeHub.disconnectNode(nodeId, "NodeForgotten");
    const deleted = deps.store.nodes.deleteNodeAndVacuum(nodeId);
    let purgedArtifacts = 0;
    for (const lease of deleted?.deletedLeases ?? []) {
      const artPath = path.join(deps.dataDir, "artifacts", lease.compartmentId, "nodes", `${lease.leaseId}.enc.json`);
      if (fs.existsSync(artPath)) {
        secureDeleteFile(artPath);
        purgedArtifacts += 1;
      }
      if (deleteStagedLeaseInputBinding(deps.dataDir, lease.compartmentId, lease.leaseId)) {
        purgedArtifacts += 1;
      }
      if (deleteStagedAdoptionReceipt(deps.dataDir, lease.compartmentId, lease.leaseId)) {
        purgedArtifacts += 1;
      }
    }
    return c.json({ forgotten: true, nodeId, purgedLeases: deleted?.deletedLeases.length ?? 0, purgedArtifacts });
  });

  app.get("/api/spaces/:id/nodes/local-only-policy", (c) => {
    const spaceId = c.req.param("id");
    const scope = resolveAuthorizedSpaceId(c.get("auth"), spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    if (isSpaceCompartmentShredded(deps, space)) return c.json({ error: "CompartmentShredded" }, 410);
    const policy = loadSpaceLocalOnlyPolicy(deps.envelopeStore, space);
    return c.json({ ok: true, spaceId: space.id, localOnlyPaths: policy.localOnlyPaths, updatedAtMs: policy.updatedAtMs });
  });

  app.put("/api/spaces/:id/nodes/local-only-policy", async (c) => {
    const auth = c.get("auth");
    if (!isUnrestrictedHuman(auth)) {
      return c.json(
        {
          error: "SovereignGateDenied",
          message: "SovereignGateDenied: updating Space localOnlyPaths requires unrestricted human authority",
        },
        403,
      );
    }
    const spaceId = c.req.param("id");
    const scope = resolveAuthorizedSpaceId(auth, spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    if (isSpaceCompartmentShredded(deps, space)) return c.json({ error: "CompartmentShredded" }, 410);
    if (space.lifecycleState === "archived") return c.json({ error: "SpaceArchived" }, 409);

    const parsed = await parseJsonBody(c.req.raw, UpdateSpaceLocalOnlyPolicyBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const normalized = normalizeLocalOnlyPaths(parsed.data.localOnlyPaths);
    if (!normalized.ok) {
      return c.json({ error: normalized.code, message: normalized.error }, normalized.status);
    }
    const saved = saveSpaceLocalOnlyPolicy(
      deps.envelopeStore,
      space,
      normalized.paths,
      deps.nowMs(),
      deriveActorId(auth),
    );
    deps.store.emitEvent({
      type: "space.updated",
      spaceId: space.id,
      entityId: space.id,
      authorityEpoch: deps.kernel.getAuthorityEpoch(),
      payload: { localOnlyPathsCount: saved.localOnlyPaths.length },
    });
    return c.json({ ok: true, spaceId: space.id, localOnlyPaths: saved.localOnlyPaths, updatedAtMs: saved.updatedAtMs });
  });

  app.post("/api/spaces/:id/nodes/dispatch", async (c) => {
    const auth = c.get("auth");
    const spaceId = c.req.param("id");
    const scope = resolveAuthorizedSpaceId(auth, spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    if (isSpaceCompartmentShredded(deps, space)) return c.json({ error: "CompartmentShredded" }, 410);
    if (space.lifecycleState === "archived") return c.json({ error: "SpaceArchived" }, 409);

    const parsed = await parseJsonBody(c.req.raw, NodeDispatchTaskBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);

    const outcome = await executeGovernedSpaceNodeDispatch({
      deps,
      auth,
      space,
      request: parsed.data,
    });
    return c.json(outcome.body, outcome.status);
  });

  app.post("/api/spaces/:id/nodes/leases/:leaseId/adopt", async (c) => {
    const auth = c.get("auth");
    if (!isUnrestrictedHuman(auth)) {
      return c.json(
        {
          error: "SovereignGateDenied",
          message: "SovereignGateDenied: adopting a remote compute result into Space storage requires unrestricted human authority",
        },
        403,
      );
    }
    const spaceId = c.req.param("id");
    const scope = resolveAuthorizedSpaceId(auth, spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const leaseId = c.req.param("leaseId");
    if (!IdSchema.safeParse(leaseId).success) return c.json({ error: "InvalidLeaseId" }, 400);

    const rawText = await c.req.raw.text();
    let parsedBody = AdoptNodeLeaseBodySchema.safeParse({});
    if (rawText.trim().length > 0) {
      try {
        parsedBody = AdoptNodeLeaseBodySchema.safeParse(JSON.parse(rawText));
      } catch {
        return c.json({ error: "InvalidJsonBody" }, 400);
      }
    }
    if (!parsedBody.success) {
      const issue = parsedBody.error.issues[0];
      return c.json({ error: `InvalidAdoptBody: ${issue?.path.join(".") || "body"} ${issue?.message ?? "invalid"}` }, 400);
    }

    const res = await adoptStagedNodeLeaseResult({
      deps,
      auth,
      spaceId,
      leaseId,
      body: parsedBody.data,
    });
    return c.json(res.body, res.status);
  });

  app.post("/api/spaces/:id/nodes/leases/:leaseId/submit", async (c) => {
    const spaceId = c.req.param("id");
    const scope = resolveAuthorizedSpaceId(c.get("auth"), spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    if (isSpaceCompartmentShredded(deps, space)) return c.json({ error: "CompartmentShredded" }, 410);

    const parsed = await parseJsonBody(c.req.raw, SubmitNodeEnvelopeBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const leaseId = c.req.param("leaseId");
    if (parsed.data.envelope.leaseId !== leaseId) {
      return c.json({ error: "LeaseIdMismatch" }, 400);
    }
    const lease = deps.store.nodes.getLease(leaseId);
    if (!lease || lease.spaceId !== space.id) {
      return c.json({ error: "LeaseNotFound" }, 404);
    }
    const res = deps.nodeHub.ingestEnvelope(parsed.data.envelope);
    if (!res.ok) return c.json({ error: res.code, message: res.error }, res.status);
    return c.json(res);
  });

  app.get("/api/spaces/:id/nodes/leases", (c) => {
    const spaceId = c.req.param("id");
    const scope = resolveAuthorizedSpaceId(c.get("auth"), spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    if (isSpaceCompartmentShredded(deps, space)) return c.json({ error: "CompartmentShredded" }, 410);
    const includeResults = c.req.query("includeResults") === "true";
    const leases = deps.store.nodes.listLeases({ spaceId: space.id }).map(({ attenuatedCap: _c, ...pub }) => {
      if (!includeResults) return pub;
      const result = pub.artifactRelPath
        ? deps.envelopeStore.loadCompartmentArtifact(space.compartmentId, "nodes", pub.leaseId)
        : undefined;
      const adopted = loadStagedAdoptionReceipt(deps.envelopeStore, space.compartmentId, pub.leaseId);
      const adoption = adopted.exists && adopted.ok ? adopted.receipt : undefined;
      return {
        ...pub,
        ...(result !== undefined ? { result } : {}),
        ...(adoption !== undefined ? { adoption } : {}),
      };
    });
    return c.json({ leases });
  });

  app.get("/api/relay/status", (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json({ error: "SovereignGateDenied: relay status requires unrestricted human authority" }, 403);
    }
    return c.json({ ok: true, ...deps.nodeHub.getRelayStatusSummary() });
  });

  app.get("/api/nodes/relay-status", (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json({ error: "SovereignGateDenied: relay status requires unrestricted human authority" }, 403);
    }
    return c.json({ ok: true, ...deps.nodeHub.getRelayStatusSummary() });
  });

  app.post("/api/nodes/relay/reclaim", async (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json({ error: "SovereignGateDenied: relay reclaim requires unrestricted human authority" }, 403);
    }
    const parsed = await parseJsonBody(c.req.raw, ReclaimRelayBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    if (parsed.data.localAllowlist) {
      try {
        assertValidLocalAllowlist(parsed.data.localAllowlist, {
          daemonHost: deps.daemonHost,
          daemonPort: deps.getDaemonPort(),
        });
      } catch (err) {
        return c.json(
          { error: err instanceof Error ? err.message : "InvalidLocalAllowlist" },
          err instanceof SsrfBlockedError ? 403 : 400,
        );
      }
    }
    const knownPolicy = deps.nodeHub.getKnownRelayPolicy(parsed.data.relayUrl);
    const effectivePolicy = {
      allowPrivateLan: parsed.data.allowPrivateLan ?? knownPolicy?.allowPrivateLan ?? false,
      localAllowlist: parsed.data.localAllowlist ?? knownPolicy?.localAllowlist ?? [],
    };
    const ssrfCheck = await validateNodeUrlWithSsrf(parsed.data.relayUrl, {
      daemonHost: deps.daemonHost,
      daemonPort: deps.getDaemonPort(),
      ...effectivePolicy,
      dnsLookup: deps.netDnsLookup,
    });
    if (!ssrfCheck.ok) return c.json({ error: ssrfCheck.error }, ssrfCheck.status);
    try {
      const session = await deps.nodeHub.reclaimPrimaryHostSession(parsed.data.relayUrl, {
        policy: effectivePolicy,
        deviceLabel: parsed.data.deviceLabel,
      });
      return c.json({ ok: true, session });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "RelayReclaimFailed" }, 502);
    }
  });

  app.get("/api/nodes/standby-inbox", (c) => {
    const auth = c.get("auth");
    if (!isUnrestrictedHuman(auth)) {
      return c.json({ error: "SovereignGateDenied: standby inbox requires unrestricted human authority" }, 403);
    }
    const rawSpaceId = c.req.query("spaceId") || undefined;
    const rawLimit = Number(c.req.query("limit") ?? "50");
    const limit = Number.isInteger(rawLimit) && rawLimit > 0 ? Math.min(256, rawLimit) : 50;
    c.set("sharedSpaceId", PRE_REDACTED_SENTINEL_SPACE_ID);
    const items = deps.nodeHub
      .listStandbyInbox({ spaceId: rawSpaceId, limit })
      .map((item) => redactJsonValue(item, deps.getRedactorForAuth(auth)));
    return c.json({ ok: true, persistence: STANDBY_INBOX_PERSISTENCE, items });
  });
}
