import crypto from "node:crypto";
import { WebSocket } from "ws";
import type { E2eeEnvelopeV1 } from "../../../contracts/src/index.ts";
import {
  E2eeReplayGuard,
  openE2eeEnvelope,
  sealE2eeEnvelope,
  type NodeIdentityKeypair,
  type NodePublicIdentity,
} from "./e2ee-envelope.ts";
import { buildRelayAuthHeaders } from "../relay/relay-auth.ts";

export interface NodeTaskDispatchPayload {
  leaseId: string;
  spaceId: string;
  taskKind: string;
  effectClass: "pure_read" | "reversible";
  payload: Record<string, unknown>;
  leaseExpiresAtMs: number;
  maxRuntimeMs: number;
}

export interface NodeTaskExecutionContext {
  leaseId: string;
  fencingToken: number;
  authorityEpoch: number;
  signal: AbortSignal;
  emitChunk: (chunk: Record<string, unknown>) => void;
}

export type NodeTaskHandler = (
  task: NodeTaskDispatchPayload,
  ctx: NodeTaskExecutionContext,
) => Promise<Record<string, unknown>>;

export interface ExecutionNodeWorkerOptions {
  nodeId: string;
  identity: NodeIdentityKeypair;
  primaryIdentity: NodePublicIdentity;
  transportMode: "direct_private" | "standby_relay";
  directWsUrl?: string;
  relayWsUrl?: string;
  heartbeatIntervalMs?: number;
  taskHandler?: NodeTaskHandler;
  nowMs?: () => number;
}

interface ActiveWorkerLease {
  leaseId: string;
  fencingToken: number;
  authorityEpoch: number;
  controller: AbortController;
  nextCursorSeq: number;
  sentFrames: Array<{ cursorSeq: number; msgType: "TASK_CHUNK" | "TASK_RESULT"; payload: Record<string, unknown> }>;
}

const DEFAULT_TASK_HANDLER: NodeTaskHandler = async (task, ctx) => {
  if (ctx.signal.aborted) throw new Error("LeaseAborted");
  const digest = crypto.createHash("sha256").update(JSON.stringify(task.payload), "utf8").digest("hex");
  return { ok: true, taskKind: task.taskKind, effectClass: task.effectClass, inputSha256: digest };
};

/**
 * Stateless remote Execution Node worker (`silan node`, `F-06.06`).
 * Connects via direct private WS (`/ws/nodes`) OR blind encrypted standby relay (`/ws/relay`),
 * verifies primary's E2EE envelopes, executes bounded `pure_read`/`reversible` tasks, echoes
 * `(fencingToken, authorityEpoch, cursorSeq)`, supports `RESUME(leaseId, lastAckedCursorSeq)`,
 * and aborts immediately on signed `REVOKE_LEASE`.
 */
export class ExecutionNodeWorker {
  readonly nodeId: string;
  readonly identity: NodeIdentityKeypair;
  readonly primaryIdentity: NodePublicIdentity;
  private readonly transportMode: "direct_private" | "standby_relay";
  private readonly directWsUrl?: string;
  private readonly relayWsUrl?: string;
  private readonly heartbeatIntervalMs: number;
  private readonly taskHandler: NodeTaskHandler;
  private readonly nowMs: () => number;
  private readonly replayGuard = new E2eeReplayGuard();
  private readonly activeLeases = new Map<string, ActiveWorkerLease>();
  private readonly seqByLease = new Map<string, number>();
  private ws: WebSocket | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private closed = false;
  readonly revokedLeaseIds: string[] = [];

  constructor(opts: ExecutionNodeWorkerOptions) {
    this.nodeId = opts.nodeId;
    this.identity = opts.identity;
    this.primaryIdentity = opts.primaryIdentity;
    this.transportMode = opts.transportMode;
    this.directWsUrl = opts.directWsUrl;
    this.relayWsUrl = opts.relayWsUrl;
    this.heartbeatIntervalMs = opts.heartbeatIntervalMs ?? 15_000;
    this.taskHandler = opts.taskHandler ?? DEFAULT_TASK_HANDLER;
    this.nowMs = opts.nowMs ?? (() => Date.now());
  }

  private nextSeq(leaseId: string | null): number {
    const key = leaseId ?? "__ctrl__";
    const next = (this.seqByLease.get(key) ?? 0) + 1;
    this.seqByLease.set(key, next);
    return next;
  }

  private sendEnvelope(env: E2eeEnvelopeV1): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    if (this.transportMode === "standby_relay") {
      this.ws.send(
        JSON.stringify({
          type: "push",
          envelope: env,
          senderEd25519PubB64: this.identity.ed25519PubB64,
          senderX25519PubB64: this.identity.x25519PubB64,
        }),
      );
    } else {
      this.ws.send(JSON.stringify({ type: "envelope", envelope: env }));
    }
  }

  async connect(): Promise<void> {
    if (this.closed) throw new Error("NodeWorkerClosed");
    const targetUrl =
      this.transportMode === "standby_relay"
        ? `${this.relayWsUrl}?pubId=${encodeURIComponent(this.identity.pubId)}`
        : `${this.directWsUrl}?nodeId=${encodeURIComponent(this.nodeId)}&pubId=${encodeURIComponent(this.identity.pubId)}`;
    if (!targetUrl || targetUrl.startsWith("undefined")) {
      throw new Error(`MissingTransportUrl for mode '${this.transportMode}'`);
    }

    await new Promise<void>((resolve, reject) => {
      const wsOpts =
        this.transportMode === "standby_relay"
          ? { headers: buildRelayAuthHeaders(this.identity, "ws", this.identity.pubId, "/ws/relay", this.nowMs()) }
          : undefined;
      const ws = new WebSocket(targetUrl, wsOpts);
      this.ws = ws;
      const onOpen = () => {
        ws.off("error", onErr);
        resolve();
      };
      const onErr = (err: Error) => {
        ws.off("open", onOpen);
        reject(err);
      };
      ws.once("open", onOpen);
      ws.once("error", onErr);
      ws.on("message", (raw) => this.handleRawFrame(raw.toString("utf8")));
      ws.on("close", () => {
        if (this.ws === ws) this.ws = null;
      });
    });

    this.heartbeatTimer = setInterval(() => this.emitHeartbeats(), this.heartbeatIntervalMs);
    this.heartbeatTimer.unref?.();
  }

  private emitHeartbeats(): void {
    const now = this.nowMs();
    for (const lease of this.activeLeases.values()) {
      if (lease.controller.signal.aborted) continue;
      const env = sealE2eeEnvelope({
        sender: this.identity,
        recipient: this.primaryIdentity,
        msgType: "HEARTBEAT",
        leaseId: lease.leaseId,
        fencingToken: lease.fencingToken,
        authorityEpoch: lease.authorityEpoch,
        seqNo: this.nextSeq(lease.leaseId),
        expiresAtMs: now + 60_000,
        payload: { nodeId: this.nodeId, leaseId: lease.leaseId, cursorSeq: lease.nextCursorSeq, tsMs: now },
      });
      this.sendEnvelope(env);
    }
  }

  private handleRawFrame(raw: string): void {
    let msg: { type?: string; envelope?: unknown };
    try {
      msg = JSON.parse(raw) as { type?: string; envelope?: unknown };
    } catch {
      return;
    }
    if (msg.type !== "envelope" || !msg.envelope) return;

    let opened: { envelope: E2eeEnvelopeV1; payload: Record<string, unknown> };
    try {
      opened = openE2eeEnvelope<Record<string, unknown>>(msg.envelope, {
        recipient: this.identity,
        expectedSender: this.primaryIdentity,
        replayGuard: this.replayGuard,
        nowMs: this.nowMs(),
      });
    } catch {
      const rawEnvId = (msg.envelope as { envelopeId?: unknown }).envelopeId;
      if (typeof rawEnvId === "string" && rawEnvId.length > 0 && this.transportMode === "standby_relay" && this.ws?.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify({ type: "ack", envelopeId: rawEnvId }));
      }
      return;
    }

    if (this.transportMode === "standby_relay" && this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: "ack", envelopeId: opened.envelope.envelopeId }));
    }

    const { envelope, payload } = opened;
    if (envelope.msgType === "REVOKE_LEASE") {
      const targetLeaseId = envelope.leaseId ?? (typeof payload.leaseId === "string" ? payload.leaseId : null);
      if (targetLeaseId) {
        this.revokedLeaseIds.push(targetLeaseId);
        const active = this.activeLeases.get(targetLeaseId);
        if (active) {
          active.controller.abort(new Error("LeaseRevokedByPrimary"));
          this.activeLeases.delete(targetLeaseId);
        }
      }
      return;
    }

    if (envelope.msgType === "RESUME") {
      const targetLeaseId = envelope.leaseId;
      const lastAcked = typeof payload.lastAckedCursorSeq === "number" ? payload.lastAckedCursorSeq : 0;
      const active = targetLeaseId ? this.activeLeases.get(targetLeaseId) : undefined;
      if (active) {
        for (const f of active.sentFrames) {
          if (f.cursorSeq > lastAcked) {
            const resealed = sealE2eeEnvelope({
              sender: this.identity,
              recipient: this.primaryIdentity,
              msgType: f.msgType,
              leaseId: active.leaseId,
              fencingToken: active.fencingToken,
              authorityEpoch: active.authorityEpoch,
              seqNo: this.nextSeq(active.leaseId),
              expiresAtMs: this.nowMs() + 60_000,
              payload: f.payload,
            });
            this.sendEnvelope(resealed);
          }
        }
      }
      return;
    }

    if (envelope.msgType === "TASK_DISPATCH" && envelope.leaseId) {
      void this.executeDispatchedTask(envelope, payload as unknown as NodeTaskDispatchPayload);
    }
  }

  private async executeDispatchedTask(envelope: E2eeEnvelopeV1, task: NodeTaskDispatchPayload): Promise<void> {
    if (task.effectClass !== "pure_read" && task.effectClass !== "reversible") return;
    const leaseId = envelope.leaseId!;
    const controller = new AbortController();
    const timeoutMs = Math.max(1_000, Math.min(600_000, task.maxRuntimeMs || 60_000));
    const timer = setTimeout(() => controller.abort(new Error("NodeTaskTimeout")), timeoutMs);
    timer.unref?.();

    const state: ActiveWorkerLease = {
      leaseId,
      fencingToken: envelope.fencingToken,
      authorityEpoch: envelope.authorityEpoch,
      controller,
      nextCursorSeq: 0,
      sentFrames: [],
    };
    this.activeLeases.set(leaseId, state);

    const emitFrame = (msgType: "TASK_CHUNK" | "TASK_RESULT", body: Record<string, unknown>) => {
      if (controller.signal.aborted) return;
      state.nextCursorSeq += 1;
      const cursorSeq = state.nextCursorSeq;
      const framePayload: Record<string, unknown> = {
        nodeId: this.nodeId,
        leaseId,
        fencingToken: state.fencingToken,
        authorityEpoch: state.authorityEpoch,
        cursorSeq,
        ...body,
      };
      const outEnv = sealE2eeEnvelope({
        sender: this.identity,
        recipient: this.primaryIdentity,
        msgType,
        leaseId,
        fencingToken: state.fencingToken,
        authorityEpoch: state.authorityEpoch,
        seqNo: this.nextSeq(leaseId),
        expiresAtMs: this.nowMs() + 60_000,
        payload: framePayload,
      });
      state.sentFrames.push({ cursorSeq, msgType, payload: framePayload });
      if (state.sentFrames.length > 128) state.sentFrames.shift();
      this.sendEnvelope(outEnv);
    };

    try {
      const output = await this.taskHandler(task, {
        leaseId,
        fencingToken: state.fencingToken,
        authorityEpoch: state.authorityEpoch,
        signal: controller.signal,
        emitChunk: (chunk) => emitFrame("TASK_CHUNK", { chunk }),
      });
      if (!controller.signal.aborted) {
        emitFrame("TASK_RESULT", { ok: true, output });
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        emitFrame("TASK_RESULT", { ok: false, error: err instanceof Error ? err.message : "NodeTaskFailed" });
      }
    } finally {
      clearTimeout(timer);
      this.activeLeases.delete(leaseId);
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    for (const active of this.activeLeases.values()) active.controller.abort(new Error("NodeWorkerStopping"));
    this.activeLeases.clear();
    if (this.ws) {
      const ws = this.ws;
      this.ws = null;
      await new Promise<void>((resolve) => {
        if (ws.readyState === WebSocket.CLOSED) return resolve();
        ws.once("close", () => resolve());
        try { ws.close(1000, "NodeWorkerClosed"); } catch { ws.terminate(); resolve(); }
      });
    }
  }
}
