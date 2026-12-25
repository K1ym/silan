import crypto from "node:crypto";
import type http from "node:http";
import type stream from "node:stream";
import { WebSocket, WebSocketServer } from "ws";
import type {
  E2eeEnvelopeV1,
  SharedSpace,
  SharedSpaceMember,
  SharedSpaceSyncRecord,
} from "../../../../packages/contracts/src/index.ts";
import type { Microkernel } from "../../../../packages/kernel/src/index.ts";
import type { MemoryProjectionStore } from "../../../../packages/memory/src/index.ts";
import {
  buildRelayAuthHeaders,
  buildRelaySenderHeaders,
  createSsrfSafeFetch,
  encryptSharedSpacePayload,
  extractRelayAuthFromRequest,
  generateSharedSpaceKey,
  normalizeOriginTuple,
  resolveAndValidateHost,
  sealE2eeEnvelope,
  SharedSpaceCryptoError,
  verifyRelayAuthProof,
  wrapSharedSpaceKeyForPeers,
  type NetDnsLookupFn,
  type NodeIdentityKeypair,
  type NodePublicIdentity,
} from "../../../../packages/ports/src/index.ts";
import { zeroBuffer } from "../../../../packages/secrets/src/index.ts";
import {
  ingestSharedSpaceEnvelope,
  memberToPublicIdentity,
  type SharedAckWirePayload,
  type SharedDeltaPlainPayload,
  type SharedDeltaWirePayload,
  type SharedIngestResult,
  type SharedTombstoneWirePayload,
} from "./shared-space-ingest.ts";
import type { DaemonStore } from "../stores/daemon-store.ts";
import type { SharedSpaceStore } from "../stores/shared-spaces.ts";

export type { SharedIngestResult };

const MAX_SHARED_WS_PAYLOAD = 2 * 1024 * 1024;
const DEFAULT_ENVELOPE_TTL_MS = 10 * 60_000;

/**
 * Dedicated authenticated `/ws/shared` & Blind Standby Relay hub for 3–5 person Shared Spaces (`§5.2` #4).
 */
export class SharedSpaceHub {
  readonly selfIdentity: NodeIdentityKeypair;
  private readonly kernel: Microkernel;
  private readonly store: DaemonStore;
  private readonly memoryStore: MemoryProjectionStore;
  private readonly sharedSpaces: SharedSpaceStore;
  private readonly getDaemonHost: () => string;
  private readonly getDaemonPort: () => number;
  private readonly dnsLookup?: NetDnsLookupFn;
  private readonly onWholeSpaceShred?: (compartmentId: string) => { status?: "Shredded" | "ShredPending" } | void;
  private readonly nowMs: () => number;
  private readonly wss: WebSocketServer;
  private readonly peerSockets = new Map<string, WebSocket>();
  private readonly relaySockets = new Map<string, WebSocket>();
  private readonly relayInFlight = new Set<string>();
  private closed = false;

  constructor(params: {
    selfIdentity: NodeIdentityKeypair;
    kernel: Microkernel;
    store: DaemonStore;
    memoryStore: MemoryProjectionStore;
    sharedSpaces: SharedSpaceStore;
    getDaemonHost: () => string;
    getDaemonPort: () => number;
    dnsLookup?: NetDnsLookupFn;
    onWholeSpaceShred?: (compartmentId: string) => { status?: "Shredded" | "ShredPending" } | void;
    nowMs: () => number;
  }) {
    this.selfIdentity = params.selfIdentity;
    this.kernel = params.kernel;
    this.store = params.store;
    this.memoryStore = params.memoryStore;
    this.sharedSpaces = params.sharedSpaces;
    this.getDaemonHost = params.getDaemonHost;
    this.getDaemonPort = params.getDaemonPort;
    this.dnsLookup = params.dnsLookup;
    this.onWholeSpaceShred = params.onWholeSpaceShred;
    this.nowMs = params.nowMs;
    this.wss = new WebSocketServer({ noServer: true, maxPayload: MAX_SHARED_WS_PAYLOAD });
  }

  getPublicIdentity(): NodePublicIdentity {
    return {
      pubId: this.selfIdentity.pubId,
      ed25519PubB64: this.selfIdentity.ed25519PubB64,
      x25519PubB64: this.selfIdentity.x25519PubB64,
    };
  }

  private buildFetch(policy: { allowPrivateLan: boolean; localAllowlist: readonly string[] }) {
    return createSsrfSafeFetch({
      daemonHost: this.getDaemonHost(),
      daemonPort: this.getDaemonPort(),
      allowPrivateLan: policy.allowPrivateLan,
      localAllowlist: policy.localAllowlist,
      dnsLookup: this.dnsLookup,
    });
  }

  handleUpgrade(req: http.IncomingMessage, socket: stream.Duplex, head: Buffer): void {
    const url = new URL(req.url ?? "/ws/shared", `http://${req.headers.host ?? "127.0.0.1"}`);
    const spaceId = url.searchParams.get("spaceId") ?? "";
    const pubId = url.searchParams.get("pubId") ?? "";
    const reject = (status: number, msg: string) => {
      socket.write(`HTTP/1.1 ${status} ${msg}\r\nConnection: close\r\nContent-Type: text/plain\r\n\r\n${msg}`);
      socket.destroy();
    };
    const space = spaceId ? this.sharedSpaces.getSharedSpace(spaceId) : undefined;
    if (!space) return reject(404, "SharedSpaceNotFound");
    if (space.status === "tombstoned") return reject(403, "ShareWithdrawn");
    const member = space.members.find((m) => m.pubId === pubId && m.status === "active");
    if (!member) return reject(403, "SharedSpaceMemberRequired");

    const authProof = extractRelayAuthFromRequest(req.headers, url.searchParams);
    const verified = verifyRelayAuthProof(
      { ...authProof, ed25519PubB64: member.ed25519PubB64, x25519PubB64: member.x25519PubB64 },
      { action: "ws", pubId: member.pubId, resource: `/ws/shared:${space.spaceId}`, nowMs: this.nowMs() },
    );
    if (!verified.ok) return reject(verified.status, verified.error);

    this.wss.handleUpgrade(req, socket, head, (ws) => {
      const key = `${space.spaceId}:${member.pubId}`;
      const prev = this.peerSockets.get(key);
      if (prev && prev !== ws) {
        try { prev.close(1000, "Replaced"); } catch { prev.terminate(); }
      }
      this.peerSockets.set(key, ws);
      ws.on("message", (raw) => {
        try {
          const frame = JSON.parse(raw.toString("utf8")) as { type?: string; envelope?: unknown };
          if (frame.type === "envelope" && frame.envelope) {
            const res = this.ingestEnvelope(frame.envelope);
            if (!res.ok && ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: "error", status: res.status, code: res.code, error: res.error }));
            }
          }
        } catch {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: "error", status: 400, code: "InvalidFrame", error: "Malformed JSON" }));
          }
        }
      });
      const cleanup = () => { if (this.peerSockets.get(key) === ws) this.peerSockets.delete(key); };
      ws.on("close", cleanup);
      ws.on("error", cleanup);
    });
  }

  async ensureRelaySubscription(space: Pick<SharedSpace, "relayUrl" | "allowPrivateLan" | "localAllowlist">): Promise<void> {
    if (this.closed || !space.relayUrl) return;
    const normTuple = normalizeOriginTuple(space.relayUrl);
    if (!normTuple) return;
    const norm = normTuple.origin;
    const existing = this.relaySockets.get(norm);
    if (existing && (existing.readyState === WebSocket.OPEN || existing.readyState === WebSocket.CONNECTING)) return;
    if (this.relayInFlight.has(norm)) return;
    this.relayInFlight.add(norm);
    try {
      const resolved = await resolveAndValidateHost({
        scheme: normTuple.scheme, hostname: normTuple.hostname, port: normTuple.port,
        daemonHost: this.getDaemonHost(), daemonPort: this.getDaemonPort(),
        allowPrivateLan: space.allowPrivateLan, localAllowlist: space.localAllowlist, dnsLookup: this.dnsLookup,
      });
      if (this.closed) return;
      const u = new URL(space.relayUrl);
      u.protocol = u.protocol === "https:" ? "wss:" : "ws:";
      u.pathname = "/ws/relay";
      u.search = `?pubId=${encodeURIComponent(this.selfIdentity.pubId)}`;
      const ws = new WebSocket(u.toString(), {
        headers: buildRelayAuthHeaders(this.selfIdentity, "ws", this.selfIdentity.pubId, "/ws/relay", this.nowMs()),
        lookup: (_host, opts, cb) => {
          if (opts && typeof opts === "object" && (opts as { all?: boolean }).all) {
            (cb as (err: null, addrs: Array<{ address: string; family: number }>) => void)(null, [{ address: resolved.pinnedIp, family: resolved.family }]);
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
            this.ingestEnvelope(msg.envelope);
            const envId = (msg.envelope as { envelopeId?: string }).envelopeId;
            if (envId && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "ack", envelopeId: envId }));
          }
        } catch { /* ignore malformed push */ }
      });
      const drop = () => { if (this.relaySockets.get(norm) === ws) this.relaySockets.delete(norm); };
      ws.on("close", drop);
      ws.on("error", drop);
    } catch { /* retry on pull */ } finally {
      this.relayInFlight.delete(norm);
    }
  }

  async pullFromRelay(spaceId: string): Promise<{ pulled: number; ingested: number; errors: string[] }> {
    const space = this.sharedSpaces.getSharedSpace(spaceId);
    if (!space?.relayUrl || space.status === "tombstoned") return { pulled: 0, ingested: 0, errors: [] };
    await this.ensureRelaySubscription(space);
    const ssrfFetch = this.buildFetch({ allowPrivateLan: space.allowPrivateLan, localAllowlist: space.localAllowlist });
    const getUrl = new URL(`/v1/mailbox/${encodeURIComponent(this.selfIdentity.pubId)}`, space.relayUrl).toString();
    const res = await ssrfFetch(getUrl, {
      method: "GET",
      headers: buildRelayAuthHeaders(this.selfIdentity, "get", this.selfIdentity.pubId, this.selfIdentity.pubId, this.nowMs()),
    });
    if (!res.ok) return { pulled: 0, ingested: 0, errors: [`RelayHTTP_${res.status}`] };
    const body = (await res.json()) as { envelopes?: Array<{ envelope: E2eeEnvelopeV1 }> };
    const items = body.envelopes ?? [];
    let ingested = 0;
    const errors: string[] = [];
    for (const item of items) {
      if (item.envelope.leaseId !== spaceId) continue;
      const r = this.ingestEnvelope(item.envelope);
      if (r.ok) {
        ingested += 1;
        const delUrl = new URL(
          `/v1/mailbox/${encodeURIComponent(this.selfIdentity.pubId)}/${encodeURIComponent(item.envelope.envelopeId)}`,
          space.relayUrl,
        ).toString();
        await ssrfFetch(delUrl, {
          method: "DELETE",
          headers: buildRelayAuthHeaders(this.selfIdentity, "delete", this.selfIdentity.pubId, item.envelope.envelopeId, this.nowMs()),
        }).then((dr) => dr.body?.cancel().catch(() => {})).catch(() => {});
      } else {
        errors.push(`${r.code}:${r.error}`);
      }
    }
    return { pulled: items.length, ingested, errors };
  }

  private async connectDirectPeer(space: SharedSpace, peer: SharedSpaceMember): Promise<WebSocket | null> {
    if (!peer.endpointUrl || this.closed) return null;
    const key = `${space.spaceId}:${peer.pubId}`;
    const existing = this.peerSockets.get(key);
    if (existing && existing.readyState === WebSocket.OPEN) return existing;
    const normTuple = normalizeOriginTuple(peer.endpointUrl);
    if (!normTuple) return null;
    try {
      const resolved = await resolveAndValidateHost({
        scheme: normTuple.scheme, hostname: normTuple.hostname, port: normTuple.port,
        daemonHost: this.getDaemonHost(), daemonPort: this.getDaemonPort(),
        allowPrivateLan: space.allowPrivateLan, localAllowlist: space.localAllowlist, dnsLookup: this.dnsLookup,
      });
      const u = new URL(peer.endpointUrl);
      u.protocol = u.protocol === "https:" || u.protocol === "wss:" ? "wss:" : "ws:";
      u.pathname = "/ws/shared";
      u.search = `?spaceId=${encodeURIComponent(space.spaceId)}&pubId=${encodeURIComponent(this.selfIdentity.pubId)}`;
      const ws = new WebSocket(u.toString(), {
        headers: buildRelayAuthHeaders(this.selfIdentity, "ws", this.selfIdentity.pubId, `/ws/shared:${space.spaceId}`, this.nowMs()),
        lookup: (_host, opts, cb) => {
          if (opts && typeof opts === "object" && (opts as { all?: boolean }).all) {
            (cb as (err: null, addrs: Array<{ address: string; family: number }>) => void)(null, [{ address: resolved.pinnedIp, family: resolved.family }]);
          } else {
            cb(null, resolved.pinnedIp, resolved.family);
          }
        },
      });
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => { ws.terminate(); reject(new Error("ConnectTimeout")); }, 2000);
        ws.once("open", () => { clearTimeout(timer); resolve(); });
        ws.once("error", (err) => { clearTimeout(timer); reject(err); });
      });
      this.peerSockets.set(key, ws);
      ws.on("message", (raw) => {
        try {
          const frame = JSON.parse(raw.toString("utf8")) as { type?: string; envelope?: unknown };
          if (frame.type === "envelope" && frame.envelope) void this.ingestEnvelope(frame.envelope);
        } catch { /* ignore */ }
      });
      const drop = () => { if (this.peerSockets.get(key) === ws) this.peerSockets.delete(key); };
      ws.on("close", drop);
      ws.on("error", drop);
      return ws;
    } catch {
      return null;
    }
  }

  async deliverEnvelope(
    space: SharedSpace,
    peer: SharedSpaceMember,
    envelope: E2eeEnvelopeV1,
  ): Promise<"direct_ws" | "standby_relay" | "queued_offline"> {
    const key = `${space.spaceId}:${peer.pubId}`;
    let direct = this.peerSockets.get(key);
    if (!direct || direct.readyState !== WebSocket.OPEN) {
      direct = (await this.connectDirectPeer(space, peer)) ?? undefined;
    }
    if (direct && direct.readyState === WebSocket.OPEN) {
      direct.send(JSON.stringify({ type: "envelope", envelope }));
      return "direct_ws";
    }
    if (space.relayUrl) {
      await this.ensureRelaySubscription(space);
      try {
        const ssrfFetch = this.buildFetch({ allowPrivateLan: space.allowPrivateLan, localAllowlist: space.localAllowlist });
        const target = new URL("/v1/envelopes", space.relayUrl).toString();
        const res = await ssrfFetch(target, {
          method: "POST",
          headers: { "content-type": "application/json", ...buildRelaySenderHeaders(this.selfIdentity) },
          body: JSON.stringify(envelope),
        });
        await res.body?.cancel().catch(() => {});
        if (res.ok) return "standby_relay";
      } catch { /* fall through */ }
    }
    return "queued_offline";
  }

  async broadcastDelta(
    space: SharedSpace,
    params: { recordId: string; spaceSeq: number; kind: SharedDeltaPlainPayload["kind"]; title: string; body: string },
  ): Promise<{ record: SharedSpaceSyncRecord; deliveries: Record<string, string> }> {
    if (space.status === "tombstoned") {
      throw new SharedSpaceCryptoError("ShareWithdrawn", `Shared space '${space.spaceId}' share was withdrawn`);
    }
    const spaceKey = this.sharedSpaces.loadSpaceKey(space.compartmentId, space.keyEpoch);
    if (!spaceKey) throw new SharedSpaceCryptoError("KeyEpochUnavailable", `Missing SharedSpaceKey epoch ${space.keyEpoch}`);
    const createdAtMs = this.nowMs();
    const sha256 = crypto.createHash("sha256").update(`${params.title}\n${params.body}`, "utf8").digest("hex");
    let enc: { nonceB64: string; ciphertextB64: string };
    try {
      enc = encryptSharedSpacePayload({
        spaceKey, spaceId: space.spaceId, keyEpoch: space.keyEpoch, spaceSeq: params.spaceSeq, recordId: params.recordId,
        payload: { kind: params.kind, title: params.title, body: params.body, sha256, authorPubId: this.selfIdentity.pubId } satisfies SharedDeltaPlainPayload,
      });
    } finally {
      zeroBuffer(spaceKey);
    }

    this.sharedSpaces.appendSyncLog({
      spaceId: space.spaceId, spaceSeq: params.spaceSeq, recordId: params.recordId, recordKind: params.kind,
      keyEpoch: space.keyEpoch, senderPubId: this.selfIdentity.pubId, nonceB64: enc.nonceB64, ciphertextB64: enc.ciphertextB64, createdAtMs,
    });
    const record: SharedSpaceSyncRecord = {
      recordId: params.recordId, spaceId: space.spaceId, compartmentId: space.compartmentId, spaceSeq: params.spaceSeq,
      authorPubId: this.selfIdentity.pubId, kind: params.kind, title: params.title, body: params.body, sha256, keyEpoch: space.keyEpoch, createdAtMs,
    };
    this.sharedSpaces.upsertSyncRecord(record);

    const wirePayload: SharedDeltaWirePayload = {
      spaceId: space.spaceId, spaceSeq: params.spaceSeq, recordId: params.recordId, recordKind: params.kind,
      keyEpoch: space.keyEpoch, nonceB64: enc.nonceB64, ciphertextB64: enc.ciphertextB64, createdAtMs,
    };
    const deliveries: Record<string, string> = {};
    for (const peer of space.members.filter((m) => m.status === "active" && m.pubId !== this.selfIdentity.pubId)) {
      const env = sealE2eeEnvelope({
        sender: this.selfIdentity, recipient: memberToPublicIdentity(peer), msgType: "SPACE_SYNC_DELTA",
        leaseId: space.spaceId, fencingToken: space.keyEpoch, authorityEpoch: this.kernel.getAuthorityEpoch(),
        seqNo: this.sharedSpaces.allocateOutboundSeq(space.spaceId, peer.pubId),
        expiresAtMs: this.nowMs() + DEFAULT_ENVELOPE_TTL_MS, payload: wirePayload,
      });
      deliveries[peer.pubId] = await this.deliverEnvelope(space, peer, env);
    }
    return { record, deliveries };
  }

  async distributeRotatedKey(
    space: SharedSpace,
    spaceKey: Uint8Array,
    reason?: string,
  ): Promise<{ wrappedEnvelopes: Array<{ recipientPubId: string; envelope: E2eeEnvelopeV1 }>; deliveries: Record<string, string> }> {
    const activePeers = space.members.filter((m) => m.status === "active" && m.pubId !== this.selfIdentity.pubId);
    const wrappedEnvelopes = wrapSharedSpaceKeyForPeers({
      host: this.selfIdentity, peers: activePeers.map(memberToPublicIdentity),
      spaceId: space.spaceId, keyEpoch: space.keyEpoch, spaceKey, authorityEpoch: this.kernel.getAuthorityEpoch(),
      expiresAtMs: this.nowMs() + DEFAULT_ENVELOPE_TTL_MS,
      nextSeqForPeer: (pubId) => this.sharedSpaces.allocateOutboundSeq(space.spaceId, pubId),
      members: space.members, reason,
    });
    const deliveries: Record<string, string> = {};
    for (const item of wrappedEnvelopes) {
      const peer = activePeers.find((p) => p.pubId === item.recipientPubId);
      if (peer) deliveries[peer.pubId] = await this.deliverEnvelope(space, peer, item.envelope);
    }
    return { wrappedEnvelopes, deliveries };
  }

  async broadcastTombstone(
    space: SharedSpace,
    recordIds: readonly string[],
    opts?: { tombstoneWholeSpace?: boolean },
  ): Promise<{ deliveries: Record<string, string> }> {
    const payload: SharedTombstoneWirePayload = {
      spaceId: space.spaceId, recordIds: [...recordIds], remoteEpoch: this.kernel.getAuthorityEpoch(),
      ...(opts?.tombstoneWholeSpace ? { tombstoneWholeSpace: true } : {}),
    };
    const deliveries: Record<string, string> = {};
    for (const peer of space.members.filter((m) => m.status === "active" && m.pubId !== this.selfIdentity.pubId)) {
      const env = sealE2eeEnvelope({
        sender: this.selfIdentity, recipient: memberToPublicIdentity(peer), msgType: "SPACE_TOMBSTONE",
        leaseId: space.spaceId, fencingToken: space.keyEpoch, authorityEpoch: this.kernel.getAuthorityEpoch(),
        seqNo: this.sharedSpaces.allocateOutboundSeq(space.spaceId, peer.pubId),
        expiresAtMs: this.nowMs() + DEFAULT_ENVELOPE_TTL_MS, payload,
      });
      deliveries[peer.pubId] = await this.deliverEnvelope(space, peer, env);
    }
    return { deliveries };
  }

  async sendResumeRequest(spaceId: string, lastAckedSeq: number, opts?: { needKeySync?: boolean }): Promise<string> {
    const space = this.sharedSpaces.getSharedSpace(spaceId);
    if (!space) return "not_found";
    if (space.status === "tombstoned") return "share_withdrawn";
    const host = space.members.find((m) => m.pubId === space.hostPubId && m.status === "active");
    if (!host || host.pubId === this.selfIdentity.pubId) return "self_host";
    const env = sealE2eeEnvelope({
      sender: this.selfIdentity, recipient: memberToPublicIdentity(host), msgType: "SPACE_SYNC_ACK",
      leaseId: space.spaceId, fencingToken: space.keyEpoch, authorityEpoch: this.kernel.getAuthorityEpoch(),
      seqNo: this.sharedSpaces.allocateOutboundSeq(space.spaceId, host.pubId),
      expiresAtMs: this.nowMs() + DEFAULT_ENVELOPE_TTL_MS,
      payload: {
        spaceId, ackedSpaceSeq: lastAckedSeq, keyEpoch: space.keyEpoch, resumeFromSeq: lastAckedSeq,
        ...(opts?.needKeySync ? { needKeySync: true } : {}),
      } satisfies SharedAckWirePayload,
    });
    return this.deliverEnvelope(space, host, env);
  }

  private async handleResumeKeySync(
    space: SharedSpace,
    peer: SharedSpaceMember,
    peerKeyEpoch: number,
    needKeySync: boolean,
  ): Promise<SharedSpace> {
    const live = this.sharedSpaces.getSharedSpace(space.spaceId) ?? space;
    if (peerKeyEpoch < live.keyEpoch) {
      const curKey = this.sharedSpaces.loadSpaceKey(live.compartmentId, live.keyEpoch);
      if (curKey) {
        try {
          const wrapped = wrapSharedSpaceKeyForPeers({
            host: this.selfIdentity, peers: [memberToPublicIdentity(peer)],
            spaceId: live.spaceId, keyEpoch: live.keyEpoch, spaceKey: curKey,
            authorityEpoch: this.kernel.getAuthorityEpoch(), expiresAtMs: this.nowMs() + DEFAULT_ENVELOPE_TTL_MS,
            nextSeqForPeer: (pid) => this.sharedSpaces.allocateOutboundSeq(live.spaceId, pid),
            members: live.members, reason: "peer_resume_sync",
          });
          if (wrapped[0]) await this.deliverEnvelope(live, peer, wrapped[0].envelope).catch(() => {});
        } finally {
          zeroBuffer(curKey);
        }
      }
      return live;
    }
    if (needKeySync || (peerKeyEpoch >= live.keyEpoch && peer.keyEpochAck < live.keyEpoch)) {
      const nextEpoch = Math.max(live.keyEpoch, peerKeyEpoch) + 1;
      const freshKey = generateSharedSpaceKey();
      try {
        this.sharedSpaces.saveSpaceKey(live.compartmentId, nextEpoch, freshKey);
        const rotated = this.sharedSpaces.replaceMembersAndRotateEpoch(live.spaceId, { keyEpoch: nextEpoch });
        await this.distributeRotatedKey(rotated, freshKey, "split_brain_reconcile");
        return rotated;
      } finally {
        zeroBuffer(freshKey);
      }
    }
    return live;
  }

  ingestEnvelope(rawEnvelope: unknown): SharedIngestResult {
    return ingestSharedSpaceEnvelope(
      {
        selfIdentity: this.selfIdentity, kernel: this.kernel, store: this.store,
        memoryStore: this.memoryStore, sharedSpaces: this.sharedSpaces, nowMs: this.nowMs,
        deliverEnvelope: (sp, peer, env) => this.deliverEnvelope(sp, peer, env),
        onResumeKeySync: (sp, peer, peerEpoch, needKeySync) => this.handleResumeKeySync(sp, peer, peerEpoch, needKeySync),
        onWholeSpaceShred: this.onWholeSpaceShred,
      },
      rawEnvelope,
    );
  }

  disconnectPeer(spaceId: string, pubId: string, reason = "PeerRevoked"): boolean {
    const key = `${spaceId}:${pubId}`;
    const ws = this.peerSockets.get(key);
    if (!ws) return false;
    this.peerSockets.delete(key);
    try { ws.close(1000, reason); } catch { ws.terminate(); }
    return true;
  }

  disconnectSpace(spaceId: string): void {
    const prefix = `${spaceId}:`;
    for (const [key, ws] of this.peerSockets.entries()) {
      if (key.startsWith(prefix)) {
        this.peerSockets.delete(key);
        try { ws.close(1000, "ShareWithdrawn"); } catch { ws.terminate(); }
      }
    }
  }

  close(): void {
    this.closed = true;
    for (const ws of this.peerSockets.values()) { try { ws.close(); } catch { ws.terminate(); } }
    this.peerSockets.clear();
    for (const ws of this.relaySockets.values()) { try { ws.close(); } catch { ws.terminate(); } }
    this.relaySockets.clear();
    this.wss.close();
  }
}
