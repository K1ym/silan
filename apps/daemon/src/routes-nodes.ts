import crypto from "node:crypto";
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
} from "../../../packages/contracts/src/index.ts";
import { attenuateCap, type CapToken } from "../../../packages/kernel/src/index.ts";
import { isDaemonSelfTarget, normalizeOriginTuple } from "../../../packages/ports/src/index.ts";
import { secureDeleteFile } from "../../../packages/secrets/src/index.ts";
import { registerExecutionNodePort } from "./node-hub.ts";
import { isUnrestrictedHuman, parseJsonBody, resolveAuthorizedSpaceId } from "./route-helpers.ts";
import type { DaemonRouterDeps, DaemonVariables } from "./routes.ts";
import { isSpaceCompartmentShredded } from "./runtime-basis.ts";

const SubmitNodeEnvelopeBodySchema = z
  .object({
    envelope: E2eeEnvelopeV1Schema,
  })
  .strict();

function assertUrlNotDaemonSelf(rawUrl: string | null | undefined, daemonHost: string, daemonPort: number): string | null {
  if (!rawUrl) return null;
  const norm = normalizeOriginTuple(rawUrl);
  if (!norm) return "InvalidUrl: expected http(s):// or ws(s):// URL";
  if (isDaemonSelfTarget(norm.hostname, norm.port, [], daemonHost, daemonPort)) {
    return "SsrfBlocked: node endpoint/relay URL cannot target Silan daemon port";
  }
  return null;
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
  deps: DaemonRouterDeps,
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
    const issued = deps.store.nodes.issuePairingToken({
      allowedSpaceIds: parsed.data.allowedSpaceIds,
      capCeiling: NodeCapCeilingSchema.parse(parsed.data.capCeiling ?? {}),
      ttlSeconds: parsed.data.ttlSeconds,
    });
    return c.json({ ...issued, primaryIdentity: deps.nodeHub.getPublicIdentity() }, 201);
  });

  app.post("/api/nodes/pair", async (c) => {
    const parsed = await parseJsonBody(c.req.raw, NodePairBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const epErr = assertUrlNotDaemonSelf(parsed.data.endpointUrl, deps.daemonHost, deps.getDaemonPort());
    if (epErr) return c.json({ error: epErr }, epErr.startsWith("SsrfBlocked") ? 403 : 400);
    const relayErr = assertUrlNotDaemonSelf(parsed.data.relayUrl, deps.daemonHost, deps.getDaemonPort());
    if (relayErr) return c.json({ error: relayErr }, relayErr.startsWith("SsrfBlocked") ? 403 : 400);

    try {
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
      if (node.relayUrl) deps.nodeHub.ensureRelaySubscription(node.relayUrl);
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
      return c.json({
        nodes: deps.store.nodes.listNodes({ spaceId: rawSpaceId || undefined, includeRevoked }),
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
    const deleted = deps.store.nodes.deleteNodeAndVacuum(nodeId);
    let purgedArtifacts = 0;
    for (const lease of deleted?.deletedLeases ?? []) {
      const artPath = path.join(deps.dataDir, "artifacts", lease.compartmentId, "nodes", `${lease.leaseId}.enc.json`);
      if (fs.existsSync(artPath)) {
        secureDeleteFile(artPath);
        purgedArtifacts += 1;
      }
    }
    deps.store.emitEvent({
      type: "node.revoked",
      spaceId: null,
      entityId: nodeId,
      authorityEpoch: epoch,
      payload: { forgotten: true, purgedArtifacts },
    });
    return c.json({ forgotten: true, nodeId, purgedLeases: deleted?.deletedLeases.length ?? 0, purgedArtifacts });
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
    const node = deps.store.nodes.getNode(parsed.data.nodeId);
    if (!node) return c.json({ error: "NodeNotFound" }, 404);
    if (node.status !== "active") return c.json({ error: "NodeNotActive", status: node.status }, 409);
    if (!node.allowedSpaceIds.includes(space.id)) {
      return c.json({ error: "NodeNotAuthorizedForSpace" }, 403);
    }

    // Decision 4 Option A: remote Execution Nodes strictly capped at `reversible` (and node's capCeiling).
    if (parsed.data.effectClass === "irreversible" || parsed.data.effectClass === "compensatable") {
      return c.json(
        {
          error: "NodeEffectCeilingExceeded",
          message: "Remote Execution Nodes are capped at 'reversible'; irreversible actions must return to primary Ring-0 2PC",
        },
        403,
      );
    }
    if (node.capCeiling.maxEffectClass === "pure_read" && parsed.data.effectClass !== "pure_read") {
      return c.json({ error: "NodeEffectCeilingExceeded", maxEffectClass: "pure_read" }, 403);
    }

    // Outbound Leak Firewall + OutputRedactor scan on task inputs BEFORE dispatch!
    const serializedInput = JSON.stringify(parsed.data.payload);
    const leakVerdict = deps.leakFirewall.inspect(serializedInput);
    if (leakVerdict.action === "block") {
      return c.json(
        {
          error: "SecretLeakBlocked",
          message: "Remote Node task input blocked by OutboundLeakFirewall",
          findings: leakVerdict.findings,
        },
        422,
      );
    }

    const epoch = deps.kernel.getAuthorityEpoch();
    if (parsed.data.reassignLeaseId) {
      const prevLease = deps.store.nodes.getLease(parsed.data.reassignLeaseId);
      if (prevLease && prevLease.spaceId === space.id && (prevLease.status === "leased" || prevLease.status === "running")) {
        deps.store.nodes.updateLeaseProgress(prevLease.leaseId, { status: "fenced_revoked" });
        const prevNode = deps.store.nodes.getNode(prevLease.nodeId);
        if (prevNode) await deps.nodeHub.pushRevokeLease(prevNode, prevLease, epoch, "ReassignedToHigherFencingToken");
        deps.store.emitEvent({
          type: "node.lease_revoked",
          spaceId: space.id,
          entityId: prevLease.leaseId,
          authorityEpoch: epoch,
          payload: { nodeId: prevLease.nodeId, fencingToken: prevLease.fencingToken, reason: "Reassigned" },
        });
      }
    }

    const fencingToken = deps.kernel.nextFencingToken();
    const bootNow = deps.kernel.clock.bootNowMs();
    const leaseTtlMs = Math.min(parsed.data.leaseTtlMs, node.capCeiling.maxRuntimeMs);
    const parentCap: CapToken = {
      id: `cap_space_${crypto.randomUUID().slice(0, 10)}`,
      issuer: "daemon-port",
      subject: `space:${space.id}`,
      compartment: space.compartmentId,
      allowedActions: [
        { right: "Commit", target: `space:${space.id}`, purpose: "node_task_lease", worldScope: "real" },
        { right: "ReadPlain", target: `space:${space.id}`, purpose: "node_task_lease", worldScope: "real" },
      ],
      issuedEpoch: epoch,
      execExpiresBootMs: bootNow + 300_000,
      kekExpiresBootMs: bootNow + 300_000,
      worldScope: "real",
      maxDisclosureBits: 32,
    };
    const attenuatedCap = attenuateCap(parentCap, {
      id: `cap_node_${crypto.randomUUID().slice(0, 10)}`,
      issuer: "daemon-port",
      subject: `node:${node.id}`,
      compartment: space.compartmentId,
      allowedActions: [{ right: "Commit", target: `space:${space.id}`, purpose: "node_task_lease", worldScope: "real" }],
      issuedEpoch: epoch,
      execExpiresBootMs: bootNow + leaseTtlMs,
      kekExpiresBootMs: bootNow + leaseTtlMs,
      worldScope: "real",
      maxDisclosureBits: 16,
    });

    const leaseExpiresAtMs = deps.nowMs() + leaseTtlMs;
    const lease = deps.store.nodes.createLease({
      nodeId: node.id,
      spaceId: space.id,
      compartmentId: space.compartmentId,
      fencingToken,
      authorityEpoch: epoch,
      attenuatedCap,
      leaseExpiresAtMs,
    });

    const cleanPayload = JSON.parse(deps.redactor.redactText(serializedInput)) as Record<string, unknown>;
    const delivered = await deps.nodeHub.dispatchTask({
      node,
      lease,
      taskPayload: {
        leaseId: lease.leaseId,
        spaceId: space.id,
        taskKind: parsed.data.taskKind,
        effectClass: parsed.data.effectClass,
        payload: cleanPayload,
        leaseExpiresAtMs,
        maxRuntimeMs: leaseTtlMs,
      },
    });

    deps.store.emitEvent({
      type: "node.lease_dispatched",
      spaceId: space.id,
      entityId: lease.leaseId,
      authorityEpoch: epoch,
      payload: { nodeId: node.id, fencingToken, delivery: delivered.delivery, effectClass: parsed.data.effectClass },
    });

    const { attenuatedCap: _omitCap, ...publicLease } = lease;
    return c.json({ lease: publicLease, delivery: delivered.delivery }, 201);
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
    if (parsed.data.envelope.leaseId !== c.req.param("leaseId")) {
      return c.json({ error: "LeaseIdMismatch" }, 400);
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
      if (!includeResults || !pub.artifactRelPath) return pub;
      const result = deps.envelopeStore.loadCompartmentArtifact(space.compartmentId, "nodes", pub.leaseId);
      return { ...pub, result };
    });
    return c.json({ leases });
  });

  app.get("/api/relay/status", (c) => {
    if (!c.get("auth").isHuman) {
      return c.json({ error: "SovereignGateDenied: relay status requires human authority" }, 403);
    }
    return c.json({ ok: true, ...deps.nodeHub.getRelayStatusSummary() });
  });
}
