import crypto from "node:crypto";
import type http from "node:http";
import path from "node:path";
import type stream from "node:stream";
import { WebSocket, WebSocketServer } from "ws";
import {
  RelaySessionControlSchema,
  type E2eeEnvelopeV1,
  type ExecutionNode,
  type RelaySessionControl,
} from "../../../../packages/contracts/src/index.ts";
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
  RELAY_CLOSE_CODE_REPLACED,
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

export interface RelayTakeoverState {
  relayOrigin: string;
  relayUrl: string;
  role: "primary_host";
  state: "active" | "replaced" | "disconnected";
  fencingToken: number;
  authorityEpoch: number;
  replacedByFencingToken?: number;
  replacedByDeviceLabel?: string;
  sessionId?: string;
  autoReconnectStopped: boolean;
  lastCursorSeq: number;
  updatedAtMs: number;
}

export interface StandbyInboxItem {
  id: string;
  msgType: "STANDBY_MESSAGE" | "STANDBY_STOP";
  senderPubId: string;
  senderLabel?: string;
  spaceId: string | null;
  leaseId: string | null;
  fencingToken: number;
  authorityEpoch: number;
  seqNo: number;
  payload: Record<string, unknown>;
  receivedAtMs: number;
  ackedAtMs: number | null;
  ackEnvelopeId: string | null;
  status: "received" | "acked";
}

export interface RelaySubscriptionOptions {
  forceReclaim?: boolean;
  deviceLabel?: string;
  requestedFencingToken?: number;
  waitForControlMs?: number;
}

const MAX_STANDBY_INBOX_ITEMS = 256;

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
  private readonly relayStates = new Map<string, RelayTakeoverState>();
  private readonly relayPolicies = new Map<string, { relayUrl: string; allowPrivateLan: boolean; localAllowlist: string[] }>();
  private readonly relayLastCursor = new Map<string, number>();
  private readonly relayControlWaiters = new Map<string, Array<(state: RelayTakeoverState) => void>>();
  private readonly standbyClients = new Map<string, { identity: NodePublicIdentity; label?: string; allowedSpaceIds?: string[] }>();
  private readonly standbyInbox: StandbyInboxItem[] = [];
  private readonly standbyInboxIds = new Set<string>();
  private readonly standbyAckSeqByPeer = new Map<string, number>();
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

  registerStandbyClient(
    identity: NodePublicIdentity,
    opts?: { label?: string; allowedSpaceIds?: readonly string[] },
  ): void {
    this.standbyClients.set(identity.pubId, {
      identity: { ...identity },
      ...(opts?.label ? { label: opts.label } : {}),
      ...(opts?.allowedSpaceIds ? { allowedSpaceIds: [...opts.allowedSpaceIds] } : {}),
    });
  }

  unregisterStandbyClient(pubId: string): void {
    this.standbyClients.delete(pubId);
  }

  getKnownRelayPolicy(relayUrl: string): { allowPrivateLan: boolean; localAllowlist: string[] } | null {
    const normTuple = normalizeOriginTuple(relayUrl);
    if (!normTuple) return null;
    const cached = this.relayPolicies.get(normTuple.origin);
    if (cached) return { allowPrivateLan: cached.allowPrivateLan, localAllowlist: [...cached.localAllowlist] };
    for (const node of this.store.nodes.listNodes({ includeRevoked: false })) {
      if (!node.relayUrl) continue;
      const nodeTuple = normalizeOriginTuple(node.relayUrl);
      if (nodeTuple?.origin === normTuple.origin) {
        return { allowPrivateLan: node.allowPrivateLan, localAllowlist: [...node.localAllowlist] };
      }
    }
    return null;
  }

  getRelayTakeoverState(relayUrl?: string): RelayTakeoverState | null {
    if (relayUrl) {
      const normTuple = normalizeOriginTuple(relayUrl);
      if (!normTuple) return null;
      const found = this.relayStates.get(normTuple.origin);
      return found ? { ...found } : null;
    }
    const all = this.listRelayTakeoverStates();
    return all.length > 0 ? all[0]! : null;
  }

  listRelayTakeoverStates(): RelayTakeoverState[] {
    return [...this.relayStates.values()].map((s) => ({ ...s }));
  }

  listStandbyInbox(opts?: { spaceId?: string; limit?: number }): StandbyInboxItem[] {
    const filtered = opts?.spaceId
      ? this.standbyInbox.filter((item) => item.spaceId === opts.spaceId)
      : this.standbyInbox;
    const limit = opts?.limit && opts.limit > 0 ? Math.min(MAX_STANDBY_INBOX_ITEMS, opts.limit) : filtered.length;
    return filtered.slice(-limit).map((item) => ({ ...item, payload: { ...item.payload } }));
  }

  private nextStandbyAckSeq(peerPubId: string): number {
    const next = (this.standbyAckSeqByPeer.get(peerPubId) ?? 0) + 1;
    this.standbyAckSeqByPeer.set(peerPubId, next);
    return next;
  }

  private resolveControlWaiters(origin: string, state: RelayTakeoverState): void {
    const waiters = this.relayControlWaiters.get(origin);
    if (!waiters || waiters.length === 0) return;
    this.relayControlWaiters.delete(origin);
    for (const resolve of waiters) resolve({ ...state });
  }

  private toRelayWsUrl(
    relayUrl: string,
    opts?: { afterCursor?: number; fencingToken?: number; deviceLabel?: string },
  ): string {
    const u = new URL(relayUrl);
    u.protocol = u.protocol === "https:" ? "wss:" : "ws:";
    u.pathname = "/ws/relay";
    const qs = new URLSearchParams({
      pubId: this.primaryIdentity.pubId,
      role: "primary_host",
      authorityEpoch: String(this.kernel.getAuthorityEpoch()),
    });
    if (opts?.afterCursor && opts.afterCursor > 0) qs.set("afterCursor", String(opts.afterCursor));
    if (opts?.fencingToken && opts.fencingToken >= 1) qs.set("fencingToken", String(opts.fencingToken));
    if (opts?.deviceLabel) qs.set("deviceLabel", opts.deviceLabel);
    u.search = `?${qs.toString()}`;
    return u.toString();
  }

  private applyRelaySessionControl(
    origin: string,
    relayUrl: string,
    ws: WebSocket,
    control: RelaySessionControl,
  ): void {
    const now = this.nowMs();
    const lastCursorSeq = this.relayLastCursor.get(origin) ?? 0;
    if (control.state === "replaced") {
      const nextState: RelayTakeoverState = {
        relayOrigin: origin,
        relayUrl,
        role: "primary_host",
        state: "replaced",
        fencingToken: control.fencingToken,
        authorityEpoch: control.authorityEpoch,
        replacedByFencingToken: control.replacedByFencingToken,
        ...(control.replacedByDeviceLabel ? { replacedByDeviceLabel: control.replacedByDeviceLabel } : {}),
        ...(control.sessionId ? { sessionId: control.sessionId } : {}),
        autoReconnectStopped: true,
        lastCursorSeq,
        updatedAtMs: now,
      };
      this.relayStates.set(origin, nextState);
      if (this.relaySockets.get(origin) === ws) this.relaySockets.delete(origin);
      try {
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
          ws.close(RELAY_CLOSE_CODE_REPLACED, "replaced");
        }
      } catch {
        ws.terminate();
      }
      this.resolveControlWaiters(origin, nextState);
      return;
    }

    const nextState: RelayTakeoverState = {
      relayOrigin: origin,
      relayUrl,
      role: "primary_host",
      state: "active",
      fencingToken: control.fencingToken,
      authorityEpoch: control.authorityEpoch,
      ...(control.sessionId ? { sessionId: control.sessionId } : {}),
      autoReconnectStopped: false,
      lastCursorSeq,
      updatedAtMs: now,
    };
    this.relayStates.set(origin, nextState);
    this.resolveControlWaiters(origin, nextState);
  }

  /** Ensures primary is subscribed to a standby relay's opaque mailbox via DNS-pinned, Ed25519-authenticated WS. */
  async ensureRelaySubscription(
    relayUrl: string,
    policy: { allowPrivateLan: boolean; localAllowlist: readonly string[] },
    opts?: RelaySubscriptionOptions,
  ): Promise<void> {
    if (this.closed) return;
    const normTuple = normalizeOriginTuple(relayUrl);
    if (!normTuple) return;
    const norm = normTuple.origin;

    // PM-266 anti-reconnect-storm lock: NEVER auto-reconnect while replaced unless explicitly reclaimed.
    const currentState = this.relayStates.get(norm);
    if (currentState?.state === "replaced" && currentState.autoReconnectStopped && !opts?.forceReclaim) {
      return;
    }

    this.relayPolicies.set(norm, {
      relayUrl,
      allowPrivateLan: policy.allowPrivateLan,
      localAllowlist: [...policy.localAllowlist],
    });

    const existing = this.relaySockets.get(norm);
    if (!opts?.forceReclaim && existing && (existing.readyState === WebSocket.OPEN || existing.readyState === WebSocket.CONNECTING)) {
      return;
    }
    if (this.relayConnectInFlight.has(norm) && !opts?.forceReclaim) return;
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

      if (opts?.forceReclaim && existing) {
        this.relaySockets.delete(norm);
        try { existing.close(1000, "ReclaimingSession"); } catch { existing.terminate(); }
      }

      const afterCursor = this.relayLastCursor.get(norm) ?? 0;
      const wsUrl = this.toRelayWsUrl(relayUrl, {
        afterCursor,
        fencingToken: opts?.requestedFencingToken,
        deviceLabel: opts?.deviceLabel,
      });

      const controlPromise = opts?.waitForControlMs
        ? new Promise<RelayTakeoverState>((resolve, reject) => {
            const timer = setTimeout(() => {
              const list = this.relayControlWaiters.get(norm);
              if (list) {
                const idx = list.indexOf(onState);
                if (idx >= 0) list.splice(idx, 1);
              }
              reject(new Error("RelayControlTimeout: timed out waiting for primary_host session_control"));
            }, opts.waitForControlMs);
            timer.unref?.();
            const onState = (st: RelayTakeoverState) => {
              clearTimeout(timer);
              resolve(st);
            };
            const list = this.relayControlWaiters.get(norm) ?? [];
            list.push(onState);
            this.relayControlWaiters.set(norm, list);
          })
        : null;

      const ws = new WebSocket(wsUrl, {
        headers: buildRelayAuthHeaders(this.primaryIdentity, "ws", this.primaryIdentity.pubId, "/ws/relay", this.nowMs()),
        lookup: (_host, lookupOpts, cb) => {
          if (lookupOpts && typeof lookupOpts === "object" && (lookupOpts as { all?: boolean }).all) {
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
          const msg = JSON.parse(raw.toString("utf8")) as {
            type?: string;
            control?: unknown;
            cursorSeq?: unknown;
            envelope?: unknown;
          };
          if (msg.type === "session_control" && msg.control) {
            const parsed = RelaySessionControlSchema.safeParse(msg.control);
            if (parsed.success) {
              this.applyRelaySessionControl(norm, relayUrl, ws, parsed.data);
            }
            return;
          }
          if (msg.type === "envelope" && msg.envelope) {
            if (typeof msg.cursorSeq === "number" && Number.isInteger(msg.cursorSeq)) {
              const prevCursor = this.relayLastCursor.get(norm) ?? 0;
              if (msg.cursorSeq > prevCursor) {
                this.relayLastCursor.set(norm, msg.cursorSeq);
                const st = this.relayStates.get(norm);
                if (st) st.lastCursorSeq = msg.cursorSeq;
              }
            }
            const msgType = (msg.envelope as { msgType?: unknown }).msgType;
            const res =
              msgType === "STANDBY_MESSAGE" || msgType === "STANDBY_STOP"
                ? this.ingestStandbyEnvelope(msg.envelope, { relayWs: ws, relayOrigin: norm })
                : this.ingestEnvelope(msg.envelope);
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
      const onClose = (code?: number) => {
        if (this.relaySockets.get(norm) === ws) this.relaySockets.delete(norm);
        const st = this.relayStates.get(norm);
        if (code === RELAY_CLOSE_CODE_REPLACED) {
          this.relayStates.set(norm, {
            relayOrigin: norm,
            relayUrl,
            role: "primary_host",
            state: "replaced",
            fencingToken: st?.fencingToken ?? 1,
            authorityEpoch: st?.authorityEpoch ?? this.kernel.getAuthorityEpoch(),
            ...(st?.replacedByFencingToken ? { replacedByFencingToken: st.replacedByFencingToken } : {}),
            ...(st?.replacedByDeviceLabel ? { replacedByDeviceLabel: st.replacedByDeviceLabel } : {}),
            ...(st?.sessionId ? { sessionId: st.sessionId } : {}),
            autoReconnectStopped: true,
            lastCursorSeq: this.relayLastCursor.get(norm) ?? st?.lastCursorSeq ?? 0,
            updatedAtMs: this.nowMs(),
          });
        } else if (st && st.state === "active") {
          this.relayStates.set(norm, {
            ...st,
            state: "disconnected",
            updatedAtMs: this.nowMs(),
          });
        }
      };
      ws.on("close", (code) => onClose(code));
      ws.on("error", () => onClose());

      if (controlPromise) {
        await controlPromise;
      }
    } finally {
      this.relayConnectInFlight.delete(norm);
    }
  }

  /** Explicitly reclaims single-active `primary_host` ownership on a standby relay after `replaced` or offline sleep. */
  async reclaimPrimaryHostSession(
    relayUrl: string,
    opts?: {
      policy?: { allowPrivateLan: boolean; localAllowlist: readonly string[] };
      deviceLabel?: string;
    },
  ): Promise<RelayTakeoverState> {
    if (this.closed) throw new Error("PrimaryNodeHubClosed");
    const normTuple = normalizeOriginTuple(relayUrl);
    if (!normTuple) throw new Error("InvalidRelayUrl");
    const norm = normTuple.origin;
    const prevState = this.relayStates.get(norm);
    const policy = opts?.policy ?? this.getKnownRelayPolicy(relayUrl) ?? { allowPrivateLan: false, localAllowlist: [] };
    const requestedFencingToken =
      Math.max(prevState?.replacedByFencingToken ?? 0, prevState?.fencingToken ?? 0) + 1;

    await this.ensureRelaySubscription(relayUrl, policy, {
      forceReclaim: true,
      deviceLabel: opts?.deviceLabel,
      requestedFencingToken,
      waitForControlMs: 3_000,
    });
    const updated = this.relayStates.get(norm);
    if (!updated) throw new Error("RelayReclaimFailed: session state unavailable");
    return { ...updated };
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
      const normTuple = normalizeOriginTuple(node.relayUrl);
      if (normTuple) {
        const st = this.relayStates.get(normTuple.origin);
        if (st?.state === "replaced" && st.autoReconnectStopped) {
          throw new Error("PrimaryHostSessionReplaced: relay session replaced by another host; explicit reclaim required");
        }
      }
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
   * Verifies and decrypts an offline `STANDBY_MESSAGE` or `STANDBY_STOP` E2EE envelope from a paired
   * node or registered standby client, records it in the standby inbox, and emits an encrypted `STANDBY_ACK`.
   */
  ingestStandbyEnvelope(
    rawEnvelope: unknown,
    transport?: { relayWs?: WebSocket; relayOrigin?: string },
  ): IngestEnvelopeResult {
    const envObj = rawEnvelope as Partial<E2eeEnvelopeV1> | null;
    if (!envObj || typeof envObj !== "object" || typeof envObj.senderPubId !== "string") {
      return { ok: false, status: 400, code: "InvalidEnvelope", error: "Malformed E2EE standby envelope" };
    }

    let senderIdentity: NodePublicIdentity | null = null;
    let senderLabel: string | undefined;
    const registeredClient = this.standbyClients.get(envObj.senderPubId);
    if (registeredClient) {
      senderIdentity = registeredClient.identity;
      senderLabel = registeredClient.label;
    } else {
      const pairedNode = this.store.nodes
        .listNodes({ includeRevoked: true })
        .find((n) => nodeToPublicIdentity(n).pubId === envObj.senderPubId);
      if (!pairedNode) {
        return { ok: false, status: 403, code: "UnknownStandbySender", error: "Standby sender identity not paired or registered" };
      }
      if (pairedNode.status !== "active") {
        return { ok: false, status: 409, code: "StaleFencingToken", error: "Standby sender node is revoked or inactive" };
      }
      senderIdentity = nodeToPublicIdentity(pairedNode);
      senderLabel = pairedNode.name;
    }

    let opened: { envelope: E2eeEnvelopeV1; payload: Record<string, unknown> };
    try {
      opened = openE2eeEnvelope<Record<string, unknown>>(rawEnvelope, {
        recipient: this.primaryIdentity,
        expectedSender: senderIdentity,
        replayGuard: this.replayGuard,
        nowMs: this.nowMs(),
        deferReplayCommit: true,
      });
    } catch (err) {
      const code = err instanceof E2eeEnvelopeError ? err.code : "EnvelopeVerificationFailed";
      return { ok: false, status: 403, code, error: err instanceof Error ? err.message : code };
    }

    const { envelope, payload } = opened;
    if (envelope.msgType !== "STANDBY_MESSAGE" && envelope.msgType !== "STANDBY_STOP") {
      return { ok: false, status: 400, code: "UnexpectedStandbyMsgType", error: `Unsupported standby message type '${envelope.msgType}'` };
    }

    const now = this.nowMs();
    this.replayGuard.recordAccepted(
      envelope.senderPubId,
      envelope.leaseId,
      envelope.nonceB64,
      envelope.seqNo,
      envelope.expiresAtMs,
    );

    const spaceId = typeof payload.spaceId === "string" && payload.spaceId.trim() ? payload.spaceId.trim() : null;
    const item: StandbyInboxItem = {
      id: envelope.envelopeId,
      msgType: envelope.msgType,
      senderPubId: envelope.senderPubId,
      ...(senderLabel ? { senderLabel } : {}),
      spaceId,
      leaseId: envelope.leaseId,
      fencingToken: envelope.fencingToken,
      authorityEpoch: envelope.authorityEpoch,
      seqNo: envelope.seqNo,
      payload,
      receivedAtMs: now,
      ackedAtMs: null,
      ackEnvelopeId: null,
      status: "received",
    };

    if (!this.standbyInboxIds.has(item.id)) {
      this.standbyInboxIds.add(item.id);
      this.standbyInbox.push(item);
      while (this.standbyInbox.length > MAX_STANDBY_INBOX_ITEMS) {
        const evicted = this.standbyInbox.shift();
        if (evicted) this.standbyInboxIds.delete(evicted.id);
      }
    }

    const relayState = transport?.relayOrigin ? this.relayStates.get(transport.relayOrigin) : undefined;
    const ackEnv = sealE2eeEnvelope({
      sender: this.primaryIdentity,
      recipient: senderIdentity,
      msgType: "STANDBY_ACK",
      leaseId: envelope.leaseId,
      fencingToken: Math.max(1, relayState?.fencingToken ?? envelope.fencingToken),
      authorityEpoch: this.kernel.getAuthorityEpoch(),
      seqNo: this.nextStandbyAckSeq(senderIdentity.pubId),
      expiresAtMs: now + 300_000,
      payload: {
        ackedEnvelopeId: envelope.envelopeId,
        ackedMsgType: envelope.msgType,
        spaceId,
        status: "accepted",
        receivedAtMs: now,
        primaryPubId: this.primaryIdentity.pubId,
      },
    });
    if (transport?.relayWs && transport.relayWs.readyState === WebSocket.OPEN) {
      transport.relayWs.send(
        JSON.stringify({
          type: "push",
          envelope: ackEnv,
          senderEd25519PubB64: this.primaryIdentity.ed25519PubB64,
          senderX25519PubB64: this.primaryIdentity.x25519PubB64,
        }),
      );
      item.ackedAtMs = now;
      item.ackEnvelopeId = ackEnv.envelopeId;
      item.status = "acked";
    }

    return { ok: true, leaseId: envelope.leaseId, status: item.status === "acked" ? "standby_acked" : "standby_received", cursorSeq: envelope.seqNo };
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
    if (envObj.msgType === "STANDBY_MESSAGE" || envObj.msgType === "STANDBY_STOP") {
      return this.ingestStandbyEnvelope(rawEnvelope);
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

  getRelayStatusSummary(): {
    activeRelaySubscriptions: string[];
    connectedDirectNodes: string[];
    primaryPubId: string;
    relaySessions: RelayTakeoverState[];
    standbyInboxCount: number;
    anyAutoReconnectStopped: boolean;
  } {
    const relaySessions = this.listRelayTakeoverStates();
    return {
      activeRelaySubscriptions: [...this.relaySockets.keys()],
      connectedDirectNodes: [...this.directSockets.keys()],
      primaryPubId: this.primaryIdentity.pubId,
      relaySessions,
      standbyInboxCount: this.standbyInbox.length,
      anyAutoReconnectStopped: relaySessions.some((s) => s.autoReconnectStopped),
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
    this.relayControlWaiters.clear();
    await new Promise<void>((resolve) => this.wss.close(() => resolve()));
  }
}
