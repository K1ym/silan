import { WebSocket } from "ws";
import type { E2eeEnvelopeV1, ExecutionNode } from "../../../../packages/contracts/src/index.ts";
import {
  E2eeEnvelopeError,
  openE2eeEnvelope,
  sealE2eeEnvelope,
  type E2eeReplayGuard,
  type NodeIdentityKeypair,
  type NodePublicIdentity,
} from "../../../../packages/ports/src/index.ts";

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

export interface StandbyClientRegistration {
  identity: NodePublicIdentity;
  label?: string;
  allowedSpaceIds?: string[];
}

export type StandbyIngestResult =
  | { ok: true; leaseId: string | null; status: string; cursorSeq: number }
  | { ok: false; status: 400 | 403 | 409 | 410; code: string; error: string };

const MAX_STANDBY_INBOX_ITEMS = 256;
export const STANDBY_INBOX_PERSISTENCE = "in_memory_ephemeral" as const;

const isIdWordChar = (ch: string | undefined): boolean => ch !== undefined && /[A-Za-z0-9_-]/.test(ch);

function containsBoundedId(text: string, id: string): boolean {
  if (!text || !id) return false;
  for (let pos = 0; (pos = text.indexOf(id, pos)) !== -1; pos += id.length) {
    if (!isIdWordChar(pos > 0 ? text[pos - 1] : undefined) && !isIdWordChar(text[pos + id.length])) return true;
  }
  return false;
}

/**
 * Bounded in-memory E2EE standby inbox & client registry owned by `PrimaryNodeHub`.
 * Enforces paired/registered sender verification, client `allowedSpaceIds`, shredded-space
 * fail-closed rejection, encrypted `STANDBY_ACK` emission, and 0-byte Forget eviction.
 */
export class StandbyInboxBuffer {
  private readonly primaryIdentity: NodeIdentityKeypair;
  private readonly replayGuard: E2eeReplayGuard;
  private readonly nowMs: () => number;
  private readonly getAuthorityEpoch: () => number;
  private readonly findPairedNodeByPubId: (pubId: string) => ExecutionNode | undefined;
  private readonly nodeToPublicIdentity: (node: Pick<ExecutionNode, "ed25519PubB64" | "x25519PubB64">) => NodePublicIdentity;
  private readonly isSpaceShredded: (spaceId: string) => boolean;
  private readonly standbyClients = new Map<string, StandbyClientRegistration>();
  private readonly items: StandbyInboxItem[] = [];
  private readonly itemIds = new Set<string>();
  private readonly ackSeqByPeer = new Map<string, number>();

  constructor(params: {
    primaryIdentity: NodeIdentityKeypair;
    replayGuard: E2eeReplayGuard;
    nowMs: () => number;
    getAuthorityEpoch: () => number;
    findPairedNodeByPubId: (pubId: string) => ExecutionNode | undefined;
    nodeToPublicIdentity: (node: Pick<ExecutionNode, "ed25519PubB64" | "x25519PubB64">) => NodePublicIdentity;
    isSpaceShredded: (spaceId: string) => boolean;
  }) {
    this.primaryIdentity = params.primaryIdentity;
    this.replayGuard = params.replayGuard;
    this.nowMs = params.nowMs;
    this.getAuthorityEpoch = params.getAuthorityEpoch;
    this.findPairedNodeByPubId = params.findPairedNodeByPubId;
    this.nodeToPublicIdentity = params.nodeToPublicIdentity;
    this.isSpaceShredded = params.isSpaceShredded;
  }

  registerClient(
    identity: NodePublicIdentity,
    opts?: { label?: string; allowedSpaceIds?: readonly string[] },
  ): void {
    this.standbyClients.set(identity.pubId, {
      identity: { ...identity },
      ...(opts?.label ? { label: opts.label } : {}),
      ...(opts?.allowedSpaceIds ? { allowedSpaceIds: [...opts.allowedSpaceIds] } : {}),
    });
  }

  unregisterClient(pubId: string): void {
    this.standbyClients.delete(pubId);
  }

  count(): number {
    return this.items.length;
  }

  list(opts?: { spaceId?: string; limit?: number }): StandbyInboxItem[] {
    const filtered = this.items.filter((item) => {
      if (item.spaceId && this.isSpaceShredded(item.spaceId)) return false;
      if (opts?.spaceId && item.spaceId !== opts.spaceId) return false;
      return true;
    });
    const limit = opts?.limit && opts.limit > 0 ? Math.min(MAX_STANDBY_INBOX_ITEMS, opts.limit) : filtered.length;
    return filtered.slice(-limit).map((item) => ({ ...item, payload: { ...item.payload } }));
  }

  /** Evicts all in-memory standby inbox entries belonging to or referencing a forgotten Space/compartment. */
  purgeSpace(
    spaceId: string | null,
    opts?: { compartmentId?: string; forgottenIds?: ReadonlySet<string> },
  ): number {
    if (!spaceId && !opts?.compartmentId && (!opts?.forgottenIds || opts.forgottenIds.size === 0)) return 0;
    const idSet = new Set<string>(opts?.forgottenIds ?? []);
    if (spaceId) idSet.add(spaceId);
    if (opts?.compartmentId) idSet.add(opts.compartmentId);

    let removed = 0;
    for (let i = this.items.length - 1; i >= 0; i -= 1) {
      const item = this.items[i]!;
      let match = Boolean(spaceId && item.spaceId === spaceId);
      if (!match && idSet.size > 0) {
        const serialized = JSON.stringify(item.payload);
        for (const id of idSet) {
          if (containsBoundedId(serialized, id)) {
            match = true;
            break;
          }
        }
      }
      if (match) {
        this.items.splice(i, 1);
        this.itemIds.delete(item.id);
        removed += 1;
      }
    }
    return removed;
  }

  private nextAckSeq(peerPubId: string): number {
    const next = (this.ackSeqByPeer.get(peerPubId) ?? 0) + 1;
    this.ackSeqByPeer.set(peerPubId, next);
    return next;
  }

  ingest(
    rawEnvelope: unknown,
    transport?: { relayWs?: WebSocket; relayFencingToken?: number },
  ): StandbyIngestResult {
    const envObj = rawEnvelope as Partial<E2eeEnvelopeV1> | null;
    if (!envObj || typeof envObj !== "object" || typeof envObj.senderPubId !== "string") {
      return { ok: false, status: 400, code: "InvalidEnvelope", error: "Malformed E2EE standby envelope" };
    }

    let senderIdentity: NodePublicIdentity | null = null;
    let senderLabel: string | undefined;
    let allowedSpaceIds: string[] | undefined;
    const registeredClient = this.standbyClients.get(envObj.senderPubId);
    if (registeredClient) {
      senderIdentity = registeredClient.identity;
      senderLabel = registeredClient.label;
      allowedSpaceIds = registeredClient.allowedSpaceIds;
    } else {
      const pairedNode = this.findPairedNodeByPubId(envObj.senderPubId);
      if (!pairedNode) {
        return { ok: false, status: 403, code: "UnknownStandbySender", error: "Standby sender identity not paired or registered" };
      }
      if (pairedNode.status !== "active") {
        return { ok: false, status: 409, code: "StaleFencingToken", error: "Standby sender node is revoked or inactive" };
      }
      senderIdentity = this.nodeToPublicIdentity(pairedNode);
      senderLabel = pairedNode.name;
      allowedSpaceIds = pairedNode.allowedSpaceIds;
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

    const spaceId = typeof payload.spaceId === "string" && payload.spaceId.trim() ? payload.spaceId.trim() : null;
    if (allowedSpaceIds !== undefined && (!spaceId || !allowedSpaceIds.includes(spaceId))) {
      return {
        ok: false,
        status: 403,
        code: "SpaceNotAuthorizedForStandbySender",
        error: spaceId
          ? `Standby sender is not authorized for space '${spaceId}'`
          : "Standby sender is space-restricted and must specify an authorized spaceId",
      };
    }
    if (spaceId && this.isSpaceShredded(spaceId)) {
      return { ok: false, status: 410, code: "CompartmentShredded", error: `Target space '${spaceId}' compartment was crypto-shredded` };
    }

    const now = this.nowMs();
    this.replayGuard.recordAccepted(
      envelope.senderPubId,
      envelope.leaseId,
      envelope.nonceB64,
      envelope.seqNo,
      envelope.expiresAtMs,
    );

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

    if (!this.itemIds.has(item.id)) {
      this.itemIds.add(item.id);
      this.items.push(item);
      while (this.items.length > MAX_STANDBY_INBOX_ITEMS) {
        const evicted = this.items.shift();
        if (evicted) this.itemIds.delete(evicted.id);
      }
    }

    const ackEnv = sealE2eeEnvelope({
      sender: this.primaryIdentity,
      recipient: senderIdentity,
      msgType: "STANDBY_ACK",
      leaseId: envelope.leaseId,
      fencingToken: Math.max(1, transport?.relayFencingToken ?? envelope.fencingToken),
      authorityEpoch: this.getAuthorityEpoch(),
      seqNo: this.nextAckSeq(senderIdentity.pubId),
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

    return {
      ok: true,
      leaseId: envelope.leaseId,
      status: item.status === "acked" ? "standby_acked" : "standby_received",
      cursorSeq: envelope.seqNo,
    };
  }
}
