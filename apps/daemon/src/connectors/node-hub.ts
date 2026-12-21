import crypto from "node:crypto";
import type http from "node:http";
import path from "node:path";
import type stream from "node:stream";
import { WebSocket, WebSocketServer } from "ws";
import type { E2eeEnvelopeV1, ExecutionNode } from "../../../../packages/contracts/src/index.ts";
import { capAllows, type ActionDescriptor, type Microkernel } from "../../../../packages/kernel/src/index.ts";
import {
  buildRelayAuthHeaders,
  buildRelaySenderHeaders,
  createSsrfSafeFetch,
  deriveNodePubId,
  E2eeEnvelopeError,
  E2eeReplayGuard,
  loadOrCreateNodeKeypair,
  normalizeOriginTuple,
  openE2eeEnvelope,
  resolveAndValidateHost,
  sealE2eeEnvelope,
  type CompartmentEnvelopeStore,
  type NetDnsLookupFn,
  type NodeIdentityKeypair,
  type NodePublicIdentity,
  type NodeTaskDispatchPayload,
} from "../../../../packages/ports/src/index.ts";
import type { DaemonStore } from "../stores/daemon-store.ts";
import type { StoredNodeTaskLease } from "../stores/nodes.ts";

export function nodePortId(nodeId: string): string {
  return `node:${nodeId}`;
}

/** Registers a single Execution Node as an untrusted Ring-0 port capped strictly at `reversible` (§7 Decision 4 Option A). */
export function registerExecutionNodePort(kernel: Microkernel, nodeId: string): void {
  kernel.registerPort({
    id: nodePortId(nodeId),
    kind: "deterministic",
    trusted: false,
    externalEgress: true,
    physicalCeiling: "reversible",
    allowedProvenance: ["claimed", "inferred"],
  });
}

/** Boot re-hydration (`D-B2`): re-registers all non-revoked `execution_nodes` into Ring-0 `EvidenceStore.ports`. */
export function rehydrateExecutionNodePorts(kernel: Microkernel, store: DaemonStore): number {
  const activeNodes = store.nodes.listNonRevokedNodesForBootHydration();
  for (const node of activeNodes) {
    registerExecutionNodePort(kernel, node.id);
  }
  return activeNodes.length;
}

export function nodeToPublicIdentity(node: Pick<ExecutionNode, "ed25519PubB64" | "x25519PubB64">): NodePublicIdentity {
  return {
    pubId: deriveNodePubId(node.ed25519PubB64, node.x25519PubB64),
    ed25519PubB64: node.ed25519PubB64,
    x25519PubB64: node.x25519PubB64,
  };
}

export type IngestEnvelopeResult =
  | { ok: true; leaseId: string | null; status: string; cursorSeq: number; resultDigestSha256?: string }
  | { ok: false; status: 400 | 403 | 404 | 409 | 410; code: string; error: string };

const MAX_NODE_WS_PAYLOAD = 2 * 1024 * 1024;

/**
 * Single-authoritative Primary Node Hub managing `/ws/nodes` direct connections,
 * Blind Standby Relay E2EE queues, signed `REVOKE_LEASE` push, and strict 6-condition
 * monotonic `fencingToken` + `authority_epoch` + `capAllows` verification (`D-B6`).
 */
export class PrimaryNodeHub {
  readonly primaryIdentity: NodeIdentityKeypair;
  private readonly kernel: Microkernel;
  private readonly store: DaemonStore;
  private readonly envelopeStore: CompartmentEnvelopeStore;
  private readonly getDaemonHost: () => string;
  private readonly getDaemonPort: () => number;
  private readonly dnsLookup?: NetDnsLookupFn;
  private readonly nowMs: () => number;
  private readonly wss: WebSocketServer;
  private readonly directSockets = new Map<string, WebSocket>();
  private readonly relaySockets = new Map<string, WebSocket>();
  private readonly relayConnectInFlight = new Set<string>();
  private readonly replayGuard = new E2eeReplayGuard();
  private readonly outSeqByScope = new Map<string, number>();
  private closed = false;

  constructor(params: {
    secretsDir: string;
    kernel: Microkernel;
    store: DaemonStore;
    envelopeStore: CompartmentEnvelopeStore;
    getDaemonHost: () => string;
    getDaemonPort: () => number;
    dnsLookup?: NetDnsLookupFn;
    nowMs: () => number;
  }) {
    this.primaryIdentity = loadOrCreateNodeKeypair(path.join(params.secretsDir, "node-primary.key.json"));
    this.kernel = params.kernel;
    this.store = params.store;
    this.envelopeStore = params.envelopeStore;
    this.getDaemonHost = params.getDaemonHost;
    this.getDaemonPort = params.getDaemonPort;
    this.dnsLookup = params.dnsLookup;
    this.nowMs = params.nowMs;
    this.wss = new WebSocketServer({ noServer: true, maxPayload: MAX_NODE_WS_PAYLOAD });
  }

  getPublicIdentity(): NodePublicIdentity {
    return {
      pubId: this.primaryIdentity.pubId,
      ed25519PubB64: this.primaryIdentity.ed25519PubB64,
      x25519PubB64: this.primaryIdentity.x25519PubB64,
    };
  }

  private nextLeaseSeq(nodeId: string, leaseId: string): number {
    const scope = `${nodeId}:${leaseId}`;
    const persisted = this.store.nodes.allocatePrimaryOutSeq(leaseId);
    const prevMem = this.outSeqByScope.get(scope) ?? 0;
    const next = persisted > prevMem ? persisted : prevMem + 1;
    this.outSeqByScope.set(scope, next);
    return next;
  }

  private buildRelayFetch(policy: { allowPrivateLan: boolean; localAllowlist: readonly string[] }) {
    return createSsrfSafeFetch({
      daemonHost: this.getDaemonHost(),
      daemonPort: this.getDaemonPort(),
      allowPrivateLan: policy.allowPrivateLan,
      localAllowlist: policy.localAllowlist,
      dnsLookup: this.dnsLookup,
    });
  }

  private toRelayWsUrl(relayUrl: string): string {
    const u = new URL(relayUrl);
    u.protocol = u.protocol === "https:" ? "wss:" : "ws:";
    u.pathname = "/ws/relay";
    u.search = `?pubId=${encodeURIComponent(this.primaryIdentity.pubId)}`;
    return u.toString();
  }

  /** Ensures primary is subscribed to a standby relay's opaque mailbox via DNS-pinned, Ed25519-authenticated WS. */
  async ensureRelaySubscription(
    relayUrl: string,
    policy: { allowPrivateLan: boolean; localAllowlist: readonly string[] },
  ): Promise<void> {
    if (this.closed) return;
    const normTuple = normalizeOriginTuple(relayUrl);
    if (!normTuple) return;
    const norm = normTuple.origin;
    const existing = this.relaySockets.get(norm);
    if (existing && (existing.readyState === WebSocket.OPEN || existing.readyState === WebSocket.CONNECTING)) return;
    if (this.relayConnectInFlight.has(norm)) return;
    this.relayConnectInFlight.add(norm);
    try {
      const resolved = await resolveAndValidateHost({
        scheme: normTuple.scheme,
        hostname: normTuple.hostname,
        port: normTuple.port,
        daemonHost: this.getDaemonHost(),
        daemonPort: this.getDaemonPort(),
        allowPrivateLan: policy.allowPrivateLan,
        localAllowlist: policy.localAllowlist,
        dnsLookup: this.dnsLookup,
      });
      if (this.closed) return;
      const ws = new WebSocket(this.toRelayWsUrl(relayUrl), {
        headers: buildRelayAuthHeaders(this.primaryIdentity, "ws", this.primaryIdentity.pubId, "/ws/relay", this.nowMs()),
        lookup: (_host, opts, cb) => {
          if (opts && typeof opts === "object" && (opts as { all?: boolean }).all) {
            (cb as (err: null, addrs: Array<{ address: string; family: number }>) => void)(null, [
              { address: resolved.pinnedIp, family: resolved.family },
            ]);
          } else {
            cb(null, resolved.pinnedIp, resolved.family);
          }
        },
      });
      this.relaySockets.set(norm, ws);
      ws.on("message", (raw) => {
        try {
          const msg = JSON.parse(raw.toString("utf8")) as { type?: string; envelope?: unknown };
          if (msg.type === "envelope" && msg.envelope) {
            const res = this.ingestEnvelope(msg.envelope);
            const envId = (msg.envelope as { envelopeId?: string }).envelopeId;
            if (envId && ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: "ack", envelopeId: envId }));
            }
            void res;
          }
        } catch {
          // Ignore malformed relay frames
        }
      });
      const drop = () => {
        if (this.relaySockets.get(norm) === ws) this.relaySockets.delete(norm);
      };
      ws.on("close", drop);
      ws.on("error", drop);
    } finally {
      this.relayConnectInFlight.delete(norm);
    }
  }

  /** Re-subscribes to standby relays for all non-revoked standby_relay nodes on daemon boot. */
  rehydrateRelaySubscriptions(): void {
    const activeNodes = this.store.nodes.listNonRevokedNodesForBootHydration();
    for (const node of activeNodes) {
      if (node.transportMode === "standby_relay" && node.relayUrl) {
        void this.ensureRelaySubscription(node.relayUrl, {
          allowPrivateLan: node.allowPrivateLan,
          localAllowlist: node.localAllowlist,
        }).catch(() => {});
      }
    }
  }

  /** Closes and removes any live direct WS socket for a revoked or forgotten Execution Node. */
  disconnectNode(nodeId: string, reason = "NodeRevoked"): void {
    const ws = this.directSockets.get(nodeId);
    if (!ws) return;
    this.directSockets.delete(nodeId);
    try { ws.close(1000, reason); } catch { ws.terminate(); }
  }

  /** Handles direct private WS upgrades strictly on `/ws/nodes`. */
  handleUpgrade(req: http.IncomingMessage, socket: stream.Duplex, head: Buffer): void {
    if (this.closed) {
      socket.write("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname !== "/ws/nodes") {
      socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    const nodeId = url.searchParams.get("nodeId")?.trim() ?? "";
    const pubId = url.searchParams.get("pubId")?.trim() ?? "";
    const node = this.store.nodes.getNode(nodeId);
    if (!node || node.status !== "active" || nodeToPublicIdentity(node).pubId !== pubId) {
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    this.wss.handleUpgrade(req, socket, head, (ws) => {
      const prev = this.directSockets.get(node.id);
      if (prev && prev !== ws) {
        try { prev.close(1000, "ReplacedByNewConnection"); } catch { prev.terminate(); }
      }
      this.directSockets.set(node.id, ws);
      this.store.nodes.recordHeartbeat(node.id, this.kernel.getAuthorityEpoch());

      ws.on("message", (raw) => {
        try {
          const parsed = JSON.parse(raw.toString("utf8")) as { type?: string; envelope?: unknown };
          if (parsed.type === "envelope" && parsed.envelope) {
            const res = this.ingestEnvelope(parsed.envelope, node.id);
            if (!res.ok && ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: "error", status: res.status, code: res.code, error: res.error }));
            }
          }
        } catch {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: "error", status: 400, code: "InvalidFrame", error: "Invalid JSON frame" }));
          }
        }
      });
      const cleanup = () => {
        if (this.directSockets.get(node.id) === ws) this.directSockets.delete(node.id);
      };
      ws.on("close", cleanup);
      ws.on("error", cleanup);
    });
  }

  private async deliverEnvelope(node: ExecutionNode, envelope: E2eeEnvelopeV1): Promise<"direct_ws" | "standby_relay" | "queued_offline"> {
    const direct = this.directSockets.get(node.id);
    if (direct && direct.readyState === WebSocket.OPEN) {
      direct.send(JSON.stringify({ type: "envelope", envelope }));
      return "direct_ws";
    }
    if (node.relayUrl) {
      const relayPolicy = { allowPrivateLan: node.allowPrivateLan, localAllowlist: node.localAllowlist };
      await this.ensureRelaySubscription(node.relayUrl, relayPolicy);
      const ssrfFetch = this.buildRelayFetch(relayPolicy);
      const target = new URL("/v1/envelopes", node.relayUrl).toString();
      const res = await ssrfFetch(target, {
        method: "POST",
        headers: { "content-type": "application/json", ...buildRelaySenderHeaders(this.primaryIdentity) },
        body: JSON.stringify(envelope),
      });
      await res.body?.cancel().catch(() => {});
      if (!res.ok) throw new Error(`StandbyRelayDeliveryFailed: HTTP ${res.status}`);
      return "standby_relay";
    }
    return "queued_offline";
  }

  async dispatchTask(params: {
    node: ExecutionNode;
    lease: StoredNodeTaskLease;
    taskPayload: NodeTaskDispatchPayload;
  }): Promise<{ delivery: "direct_ws" | "standby_relay" | "queued_offline"; envelope: E2eeEnvelopeV1 }> {
    const recipient = nodeToPublicIdentity(params.node);
    const envelope = sealE2eeEnvelope({
      sender: this.primaryIdentity,
      recipient,
      msgType: "TASK_DISPATCH",
      leaseId: params.lease.leaseId,
      fencingToken: params.lease.fencingToken,
      authorityEpoch: params.lease.authorityEpoch,
      seqNo: this.nextLeaseSeq(params.node.id, params.lease.leaseId),
      expiresAtMs: params.lease.leaseExpiresAtMs,
      payload: params.taskPayload,
    });
    const delivery = await this.deliverEnvelope(params.node, envelope);
    return { delivery, envelope };
  }

  async pushRevokeLease(node: ExecutionNode, lease: StoredNodeTaskLease, newEpoch: number, reason: string): Promise<void> {
    const recipient = nodeToPublicIdentity(node);
    const envelope = sealE2eeEnvelope({
      sender: this.primaryIdentity,
      recipient,
      msgType: "REVOKE_LEASE",
      leaseId: lease.leaseId,
      fencingToken: lease.fencingToken,
      authorityEpoch: newEpoch,
      seqNo: this.nextLeaseSeq(node.id, lease.leaseId),
      expiresAtMs: this.nowMs() + 60_000,
      payload: { leaseId: lease.leaseId, fencingToken: lease.fencingToken, newEpoch, reason },
    });
    await this.deliverEnvelope(node, envelope).catch(() => {});
  }

  /** Pushes signed `REVOKE_LEASE` for every active lease in a Space (on Mandate/Deliberation flip or Forget). */
  fenceSpaceLeases(spaceId: string, newEpoch: number, reason: string): number {
    const revoked = this.store.nodes.revokeActiveLeasesForSpace(spaceId);
    for (const lease of revoked) {
      const node = this.store.nodes.getNode(lease.nodeId);
      if (node) void this.pushRevokeLease(node, lease, newEpoch, reason);
      this.store.emitEvent({
        type: "node.lease_revoked",
        spaceId: lease.spaceId,
        entityId: lease.leaseId,
        authorityEpoch: newEpoch,
        payload: { nodeId: lease.nodeId, fencingToken: lease.fencingToken, reason },
      });
    }
    return revoked.length;
  }

  /**
   * Verifies an inbound E2EE envelope from an Execution Node and enforces ALL 6 monotonic fencing
   * invariants (`D-B6`), rejecting any stale/revoked/expired/epoch-drifted submission with `409 StaleFencingToken`.
   */
  ingestEnvelope(rawEnvelope: unknown, expectedNodeId?: string): IngestEnvelopeResult {
    const envObj = rawEnvelope as Partial<E2eeEnvelopeV1> | null;
    if (!envObj || typeof envObj !== "object" || typeof envObj.senderPubId !== "string") {
      return { ok: false, status: 400, code: "InvalidEnvelope", error: "Malformed E2EE envelope" };
    }
    const candidates = expectedNodeId
      ? [this.store.nodes.getNode(expectedNodeId)].filter((n): n is ExecutionNode => Boolean(n))
      : this.store.nodes.listNodes({ includeRevoked: true });
    const node = candidates.find((n) => nodeToPublicIdentity(n).pubId === envObj.senderPubId);
    if (!node) return { ok: false, status: 403, code: "UnknownExecutionNode", error: "Sender public identity not paired" };

    let opened: { envelope: E2eeEnvelopeV1; payload: Record<string, unknown> };
    try {
      opened = openE2eeEnvelope<Record<string, unknown>>(rawEnvelope, {
        recipient: this.primaryIdentity,
        expectedSender: nodeToPublicIdentity(node),
        replayGuard: this.replayGuard,
        nowMs: this.nowMs(),
        deferReplayCommit: true,
      });
    } catch (err) {
      const code = err instanceof E2eeEnvelopeError ? err.code : "EnvelopeVerificationFailed";
      return { ok: false, status: 403, code, error: err instanceof Error ? err.message : code };
    }

    const { envelope, payload } = opened;
    if (!envelope.leaseId) {
      if (node.status !== "active") {
        return { ok: false, status: 409, code: "StaleFencingToken", error: "Node is revoked or inactive" };
      }
      this.replayGuard.recordAccepted(envelope.senderPubId, envelope.leaseId, envelope.nonceB64, envelope.seqNo, envelope.expiresAtMs);
      this.store.nodes.recordHeartbeat(node.id, this.kernel.getAuthorityEpoch());
      return { ok: true, leaseId: null, status: "heartbeat_ok", cursorSeq: 0 };
    }

    const activeLease = this.store.nodes.getLease(envelope.leaseId);
    if (!activeLease || activeLease.nodeId !== node.id) {
      return { ok: false, status: 409, code: "StaleFencingToken", error: "Lease not found or bound to another node" };
    }

    // Fail closed with 410 if Space compartment is shredded / ShredPending BEFORE fencing status check (`D2-NB1`)
    if (this.store.isCompartmentShredded(activeLease.compartmentId) || this.store.getPendingShredCompartment(activeLease.compartmentId)) {
      return { ok: false, status: 410, code: "CompartmentShredded", error: "Owning space compartment was shredded" };
    }

    const nowMs = this.nowMs();
    const currentEpoch = this.kernel.getAuthorityEpoch();
    const reqAction: ActionDescriptor = {
      right: "Commit",
      target: `space:${activeLease.spaceId}`,
      purpose: "node_task_lease",
      worldScope: "real",
    };

    // Strict 6-condition monotonic fencing check (`D-B6`):
    const fencingValid =
      node.status === "active" &&
      (activeLease.status === "leased" || activeLease.status === "running") &&
      nowMs <= activeLease.leaseExpiresAtMs &&
      capAllows(activeLease.attenuatedCap, reqAction, this.kernel.clock.bootNowMs(), currentEpoch) &&
      envelope.fencingToken === activeLease.fencingToken &&
      envelope.authorityEpoch === currentEpoch;

    if (!fencingValid) {
      if (nowMs > activeLease.leaseExpiresAtMs && (activeLease.status === "leased" || activeLease.status === "running")) {
        this.store.nodes.updateLeaseProgress(activeLease.leaseId, { status: "expired" });
      }
      return {
        ok: false,
        status: 409,
        code: "StaleFencingToken",
        error: `StaleFencingToken: rejected frame for lease '${activeLease.leaseId}' (nodeStatus=${node.status}, leaseStatus=${activeLease.status}, msgFencing=${envelope.fencingToken}, expectedFencing=${activeLease.fencingToken}, msgEpoch=${envelope.authorityEpoch}, currentEpoch=${currentEpoch})`,
      };
    }

    this.replayGuard.recordAccepted(envelope.senderPubId, envelope.leaseId, envelope.nonceB64, envelope.seqNo, envelope.expiresAtMs);

    const cursorSeq = typeof payload.cursorSeq === "number" && Number.isInteger(payload.cursorSeq) && payload.cursorSeq >= 0
      ? payload.cursorSeq
      : activeLease.lastCursorSeq + 1;
    this.store.nodes.recordHeartbeat(node.id, currentEpoch);

    if (envelope.msgType === "HEARTBEAT") {
      this.store.nodes.updateLeaseProgress(activeLease.leaseId, { status: "running", lastCursorSeq: cursorSeq });
      return { ok: true, leaseId: activeLease.leaseId, status: "running", cursorSeq };
    }
    if (envelope.msgType === "TASK_CHUNK") {
      this.store.nodes.updateLeaseProgress(activeLease.leaseId, { status: "running", lastCursorSeq: cursorSeq });
      return { ok: true, leaseId: activeLease.leaseId, status: "running", cursorSeq };
    }
    if (envelope.msgType === "TASK_RESULT") {
      const okFlag = payload.ok !== false;
      const serialized = JSON.stringify(payload);
      const digest = crypto.createHash("sha256").update(serialized, "utf8").digest("hex");
      this.envelopeStore.saveCompartmentArtifact(activeLease.compartmentId, "nodes", activeLease.leaseId, {
        leaseId: activeLease.leaseId,
        nodeId: node.id,
        spaceId: activeLease.spaceId,
        fencingToken: activeLease.fencingToken,
        authorityEpoch: currentEpoch,
        cursorSeq,
        ok: okFlag,
        output: payload.output ?? null,
        error: payload.error ?? null,
        recordedAtMs: nowMs,
      }, nowMs);
      const relPath = `artifacts/${activeLease.compartmentId}/nodes/${activeLease.leaseId}.enc.json`;
      this.store.nodes.updateLeaseProgress(activeLease.leaseId, {
        status: okFlag ? "completed" : "failed",
        lastCursorSeq: cursorSeq,
        resultDigestSha256: digest,
        artifactRelPath: relPath,
      });
      return {
        ok: true,
        leaseId: activeLease.leaseId,
        status: okFlag ? "completed" : "failed",
        cursorSeq,
        resultDigestSha256: digest,
      };
    }
    return { ok: true, leaseId: activeLease.leaseId, status: activeLease.status, cursorSeq };
  }

  getRelayStatusSummary(): { activeRelaySubscriptions: string[]; connectedDirectNodes: string[]; primaryPubId: string } {
    return {
      activeRelaySubscriptions: [...this.relaySockets.keys()],
      connectedDirectNodes: [...this.directSockets.keys()],
      primaryPubId: this.primaryIdentity.pubId,
    };
  }

  getReplayGuardTrackedScopeCount(): number {
    return this.replayGuard.getTrackedScopeCount();
  }

  async closeAll(): Promise<void> {
    this.closed = true;
    for (const ws of this.directSockets.values()) {
      try { ws.close(1001, "DaemonShuttingDown"); } catch { ws.terminate(); }
    }
    this.directSockets.clear();
    for (const ws of this.relaySockets.values()) {
      try { ws.close(1001, "DaemonShuttingDown"); } catch { ws.terminate(); }
    }
    this.relaySockets.clear();
    await new Promise<void>((resolve) => this.wss.close(() => resolve()));
  }
}
