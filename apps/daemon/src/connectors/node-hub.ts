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
import { verifyNodeTaskResult } from "../services/node-staged-verification.ts";
import { StandbyInboxBuffer, type StandbyInboxItem } from "./node-standby-inbox.ts";

export type { StandbyInboxItem };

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

export interface RelaySubscriptionOptions {
  forceReclaim?: boolean;
  deviceLabel?: string;
  requestedFencingToken?: number;
  waitForControlMs?: number;
}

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
  private readonly secretsDir: string;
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
  private readonly relayReconnectTimers = new Map<string, NodeJS.Timeout>();
  private readonly relayReconnectAttempts = new Map<string, number>();
  private readonly replayGuard = new E2eeReplayGuard();
  private readonly standbyInboxBuffer: StandbyInboxBuffer;
  private readonly outSeqByScope = new Map<string, number>();
  private closed = false;
  private static readonly RELAY_RECONNECT_BASE_MS = 200;
  private static readonly RELAY_RECONNECT_MAX_MS = 5_000;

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
    this.secretsDir = params.secretsDir;
    this.primaryIdentity = loadOrCreateNodeKeypair(path.join(params.secretsDir, "node-primary.key.json"));
    this.kernel = params.kernel;
    this.store = params.store;
    this.envelopeStore = params.envelopeStore;
    this.getDaemonHost = params.getDaemonHost;
    this.getDaemonPort = params.getDaemonPort;
    this.dnsLookup = params.dnsLookup;
    this.nowMs = params.nowMs;
    this.wss = new WebSocketServer({ noServer: true, maxPayload: MAX_NODE_WS_PAYLOAD });
    this.standbyInboxBuffer = new StandbyInboxBuffer({
      primaryIdentity: this.primaryIdentity,
      replayGuard: this.replayGuard,
      nowMs: this.nowMs,
      getAuthorityEpoch: () => this.kernel.getAuthorityEpoch(),
      findPairedNodeByPubId: (pubId) =>
        this.store.nodes.listNodes({ includeRevoked: true }).find((n) => nodeToPublicIdentity(n).pubId === pubId),
      nodeToPublicIdentity,
      isSpaceShredded: (spaceId) => {
        const sp = this.store.getSpace(spaceId);
        return Boolean(
          sp && (this.store.isCompartmentShredded(sp.compartmentId) || this.store.getPendingShredCompartment(sp.compartmentId)),
        );
      },
    });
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
    this.standbyInboxBuffer.registerClient(identity, opts);
  }

  unregisterStandbyClient(pubId: string): void {
    this.standbyInboxBuffer.unregisterClient(pubId);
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
    return this.standbyInboxBuffer.list(opts);
  }

  purgeStandbyInboxForSpace(
    spaceId: string | null,
    opts?: { compartmentId?: string; forgottenIds?: ReadonlySet<string> },
  ): number {
    return this.standbyInboxBuffer.purgeSpace(spaceId, opts);
  }

  private resolveControlWaiters(origin: string, state: RelayTakeoverState): void {
    const waiters = this.relayControlWaiters.get(origin);
    if (!waiters || waiters.length === 0) return;
    this.relayControlWaiters.delete(origin);
    for (const resolve of waiters) resolve({ ...state });
  }

  private clearRelayReconnectTimer(origin: string): void {
    const timer = this.relayReconnectTimers.get(origin);
    if (timer) {
      clearTimeout(timer);
      this.relayReconnectTimers.delete(origin);
    }
  }

  private scheduleRelayReconnect(origin: string): void {
    if (this.closed || this.relayReconnectTimers.has(origin)) return;
    const st = this.relayStates.get(origin);
    if (st?.state === "replaced" || st?.autoReconnectStopped) return;
    const policy = this.relayPolicies.get(origin);
    if (!policy) return;

    const attempt = this.relayReconnectAttempts.get(origin) ?? 0;
    const delay = Math.min(
      PrimaryNodeHub.RELAY_RECONNECT_MAX_MS,
      PrimaryNodeHub.RELAY_RECONNECT_BASE_MS * 2 ** attempt,
    );
    this.relayReconnectAttempts.set(origin, attempt + 1);
    const timer = setTimeout(() => {
      this.relayReconnectTimers.delete(origin);
      if (this.closed) return;
      const latest = this.relayStates.get(origin);
      if (latest?.state === "replaced" || latest?.autoReconnectStopped) return;
      void this.ensureRelaySubscription(policy.relayUrl, {
        allowPrivateLan: policy.allowPrivateLan,
        localAllowlist: policy.localAllowlist,
      }).catch(() => {
        if (!this.closed) {
          const after = this.relayStates.get(origin);
          if (after?.state !== "replaced" && !after?.autoReconnectStopped) {
            this.scheduleRelayReconnect(origin);
          }
        }
      });
    }, delay);
    timer.unref?.();
    this.relayReconnectTimers.set(origin, timer);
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
      this.clearRelayReconnectTimer(origin);
      this.relayReconnectAttempts.delete(origin);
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

    this.clearRelayReconnectTimer(origin);
    this.relayReconnectAttempts.delete(origin);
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

    const existing = this.relaySockets.get(norm);
    if (!opts?.forceReclaim && existing && (existing.readyState === WebSocket.OPEN || existing.readyState === WebSocket.CONNECTING)) {
      return;
    }
    if (this.relayConnectInFlight.has(norm) && !opts?.forceReclaim) return;
    this.clearRelayReconnectTimer(norm);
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

      this.relayPolicies.set(norm, {
        relayUrl,
        allowPrivateLan: policy.allowPrivateLan,
        localAllowlist: [...policy.localAllowlist],
      });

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
      ws.on("open", () => {
        this.relayReconnectAttempts.delete(norm);
      });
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
        const wasCurrent = this.relaySockets.get(norm) === ws;
        if (wasCurrent) this.relaySockets.delete(norm);
        const st = this.relayStates.get(norm);
        if (code === RELAY_CLOSE_CODE_REPLACED) {
          this.clearRelayReconnectTimer(norm);
          this.relayReconnectAttempts.delete(norm);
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
          return;
        }
        if (st && st.state === "active") {
          this.relayStates.set(norm, {
            ...st,
            state: "disconnected",
            updatedAtMs: this.nowMs(),
          });
        }
        const latest = this.relayStates.get(norm);
        if (wasCurrent && !this.closed && latest?.state !== "replaced" && !latest?.autoReconnectStopped) {
          this.scheduleRelayReconnect(norm);
        }
      };
      ws.on("close", (code) => onClose(code));
      ws.on("error", () => { /* close handler manages disconnect state & backoff reconnect */ });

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

  /** Returns true when a paired node holds an open direct `/ws/nodes` WebSocket connection. */
  isDirectNodeConnected(nodeId: string): boolean {
    const ws = this.directSockets.get(nodeId);
    return Boolean(ws && ws.readyState === WebSocket.OPEN);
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
    const revokeFencingToken = this.kernel.nextFencingToken();
    const envelope = sealE2eeEnvelope({
      sender: this.primaryIdentity,
      recipient,
      msgType: "REVOKE_LEASE",
      leaseId: lease.leaseId,
      fencingToken: revokeFencingToken,
      authorityEpoch: newEpoch,
      seqNo: this.nextLeaseSeq(node.id, lease.leaseId),
      expiresAtMs: this.nowMs() + 60_000,
      payload: {
        leaseId: lease.leaseId,
        fencingToken: lease.fencingToken,
        revokedLeaseFencingToken: lease.fencingToken,
        newEpoch,
        reason,
      },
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
    const relayState = transport?.relayOrigin ? this.relayStates.get(transport.relayOrigin) : undefined;
    return this.standbyInboxBuffer.ingest(rawEnvelope, {
      relayWs: transport?.relayWs,
      relayFencingToken: relayState?.fencingToken,
    });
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
    const space = this.store.getSpace(activeLease.spaceId);
    const reqAction: ActionDescriptor = {
      right: "Commit",
      target: `space:${activeLease.spaceId}`,
      purpose: "node_task_lease",
      worldScope: "real",
    };

    // Strict monotonic fencing + live Space/node authorization check (`D-B6`):
    const fencingValid =
      node.status === "active" &&
      node.allowedSpaceIds.includes(activeLease.spaceId) &&
      Boolean(space && space.lifecycleState !== "archived") &&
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
      const verified = verifyNodeTaskResult({
        envelopeStore: this.envelopeStore,
        secretsDir: this.secretsDir,
        kernelDir: this.kernel.dir,
        node,
        lease: activeLease,
        space: space!,
        currentEpoch,
        nowMs,
        payload,
        getNode: (id) => this.store.nodes.getNode(id),
      });
      const relPath = `artifacts/${activeLease.compartmentId}/nodes/${activeLease.leaseId}.enc.json`;
      if (!verified.ok) {
        this.envelopeStore.saveCompartmentArtifact(activeLease.compartmentId, "nodes", activeLease.leaseId, {
          leaseId: activeLease.leaseId,
          nodeId: node.id,
          spaceId: activeLease.spaceId,
          fencingToken: activeLease.fencingToken,
          authorityEpoch: currentEpoch,
          cursorSeq,
          ok: false,
          output: null,
          error: verified.error,
          verification: verified.verification,
          recordedAtMs: nowMs,
        }, nowMs);
        this.store.nodes.updateLeaseProgress(activeLease.leaseId, {
          status: verified.leaseStatus,
          lastCursorSeq: cursorSeq,
          resultDigestSha256: null,
          artifactRelPath: relPath,
        });
        if (verified.leaseStatus === "fenced_revoked") {
          this.store.emitEvent({
            type: "node.lease_revoked",
            spaceId: activeLease.spaceId,
            entityId: activeLease.leaseId,
            authorityEpoch: currentEpoch,
            payload: {
              nodeId: node.id,
              fencingToken: activeLease.fencingToken,
              reason: verified.code,
              ...(verified.driftReasons ? { driftReasons: verified.driftReasons } : {}),
            },
          });
        }
        return { ok: false, status: verified.status, code: verified.code, error: verified.error };
      }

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
        ...(verified.verification ? { verification: verified.verification } : {}),
        recordedAtMs: nowMs,
      }, nowMs);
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
      standbyInboxCount: this.standbyInboxBuffer.count(),
      anyAutoReconnectStopped: relaySessions.some((s) => s.autoReconnectStopped),
    };
  }

  getReplayGuardTrackedScopeCount(): number {
    return this.replayGuard.getTrackedScopeCount();
  }

  async closeAll(): Promise<void> {
    this.closed = true;
    for (const timer of this.relayReconnectTimers.values()) {
      clearTimeout(timer);
    }
    this.relayReconnectTimers.clear();
    this.relayReconnectAttempts.clear();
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
