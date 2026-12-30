import crypto from "node:crypto";
import path from "node:path";
import { WebSocket } from "ws";
import {
  RelaySessionControlSchema,
  type E2eeEnvelopeV1,
  type RelaySessionControl,
  type RelaySessionRole,
} from "../../../contracts/src/index.ts";
import {
  E2eeReplayGuard,
  openE2eeEnvelope,
  sealE2eeEnvelope,
  type NodeIdentityKeypair,
  type NodePublicIdentity,
} from "./e2ee-envelope.ts";
import {
  NodeMonotoneStateStore,
  type MonotoneRejectionRecord,
  type PrimaryMonotoneWatermarks,
} from "./node-monotone-state.ts";
import {
  createSandboxedArtifactTaskHandler,
  isSandboxedArtifactTaskKind,
  STAGED_SPACE_INPUTS_PAYLOAD_KEY,
  type SandboxedArtifactHandlerOptions,
} from "./sandboxed-artifact-handler.ts";
import { buildRelayAuthHeaders } from "../relay/relay-auth.ts";
import { RELAY_CLOSE_CODE_REPLACED } from "../relay/standby-relay.ts";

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
  nodeId?: string;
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
  relayRole?: RelaySessionRole;
  heartbeatIntervalMs?: number;
  reconnectBaseDelayMs?: number;
  reconnectMaxDelayMs?: number;
  taskHandler?: NodeTaskHandler;
  /** When provided (and no custom `taskHandler` is given), activates the real sandboxed artifact executor. */
  allowedRoots?: readonly string[];
  artifactHandlerOptions?: Omit<SandboxedArtifactHandlerOptions, "allowedRoots" | "nodeId" | "nowMs">;
  /** Optional `0600` file path for persistent per-`primaryPubId` `(minAcceptedFencingToken, minAuthorityEpoch)` bounds. */
  stateFilePath?: string;
  onSessionControl?: (control: RelaySessionControl) => void;
  nowMs?: () => number;
}

export interface ExecutionNodeConnectOptions {
  reclaim?: boolean;
  afterCursor?: number;
  fencingToken?: number;
  authorityEpoch?: number;
  deviceLabel?: string;
}

interface CachedLeaseFrame {
  cursorSeq: number;
  msgType: "TASK_CHUNK" | "TASK_RESULT";
  payload: Record<string, unknown>;
}

interface ActiveWorkerLease {
  leaseId: string;
  fencingToken: number;
  authorityEpoch: number;
  controller: AbortController;
  nextCursorSeq: number;
  sentFrames: CachedLeaseFrame[];
}

interface CompletedLeaseFrameCache {
  leaseId: string;
  fencingToken: number;
  authorityEpoch: number;
  sentFrames: CachedLeaseFrame[];
}

const MAX_COMPLETED_LEASE_CACHE = 64;
export const MAX_NODE_WORKER_WS_PAYLOAD_BYTES = 8 * 1024 * 1024;

const DEFAULT_TASK_HANDLER: NodeTaskHandler = async (task, ctx) => {
  if (ctx.signal.aborted) throw new Error("LeaseAborted");
  const digest = crypto.createHash("sha256").update(JSON.stringify(task.payload), "utf8").digest("hex");
  return { ok: true, taskKind: task.taskKind, effectClass: task.effectClass, inputSha256: digest };
};

/**
 * Remote Execution Node worker (`silan node`, `F-06.06`, `C-5`).
 * Connects via direct private WS (`/ws/nodes`) OR blind encrypted standby relay (`/ws/relay`),
 * verifies primary's E2EE envelopes, enforces persisted per-`primaryPubId` monotonic
 * `(minAcceptedFencingToken, minAuthorityEpoch)` bounds across restarts, stops auto-reconnect and
 * heartbeats on `session_control` `replaced`, executes bounded real-artifact tasks inside `allowedRoots`,
 * echoes `(fencingToken, authorityEpoch, cursorSeq)`, supports `RESUME(leaseId, lastAckedCursorSeq)`,
 * and aborts immediately on signed `REVOKE_LEASE`.
 */
export class ExecutionNodeWorker {
  readonly nodeId: string;
  readonly identity: NodeIdentityKeypair;
  readonly primaryIdentity: NodePublicIdentity;
  private readonly transportMode: "direct_private" | "standby_relay";
  private readonly directWsUrl?: string;
  private readonly relayWsUrl?: string;
  private readonly relayRole: RelaySessionRole;
  private readonly heartbeatIntervalMs: number;
  private readonly reconnectBaseDelayMs: number;
  private readonly reconnectMaxDelayMs: number;
  private readonly taskHandler: NodeTaskHandler;
  private readonly nowMs: () => number;
  private readonly onSessionControl?: (control: RelaySessionControl) => void;
  private readonly replayGuard = new E2eeReplayGuard();
  private readonly monotoneState: NodeMonotoneStateStore;
  private readonly activeLeases = new Map<string, ActiveWorkerLease>();
  private readonly completedLeaseFrames = new Map<string, CompletedLeaseFrameCache>();
  private readonly seqByLease = new Map<string, number>();
  private ws: WebSocket | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private reconnectAttempt = 0;
  private lastConnectOpts: ExecutionNodeConnectOptions = {};
  private closed = false;
  private autoReconnectStopped = false;
  private lastSessionControl: RelaySessionControl | null = null;
  readonly revokedLeaseIds: string[] = [];

  constructor(opts: ExecutionNodeWorkerOptions) {
    this.nodeId = opts.nodeId;
    this.identity = opts.identity;
    this.primaryIdentity = opts.primaryIdentity;
    this.transportMode = opts.transportMode;
    this.directWsUrl = opts.directWsUrl;
    this.relayWsUrl = opts.relayWsUrl;
    this.relayRole = opts.relayRole ?? "node_worker";
    this.heartbeatIntervalMs = opts.heartbeatIntervalMs ?? 15_000;
    this.reconnectBaseDelayMs = Math.max(20, opts.reconnectBaseDelayMs ?? 200);
    this.reconnectMaxDelayMs = Math.max(this.reconnectBaseDelayMs, opts.reconnectMaxDelayMs ?? 5_000);
    this.nowMs = opts.nowMs ?? (() => Date.now());
    this.onSessionControl = opts.onSessionControl;
    this.monotoneState = new NodeMonotoneStateStore({
      filePath: opts.stateFilePath,
      nowMs: this.nowMs,
    });
    const defaultStateDir = opts.stateFilePath ? path.dirname(path.resolve(opts.stateFilePath)) : undefined;
    if (opts.taskHandler) {
      this.taskHandler = opts.taskHandler;
    } else if (opts.allowedRoots && opts.allowedRoots.length > 0) {
      this.taskHandler = createSandboxedArtifactTaskHandler({
        stateDir: defaultStateDir,
        ...opts.artifactHandlerOptions,
        allowedRoots: opts.allowedRoots,
        allowMountlessStagedInputs: true,
        nodeId: opts.nodeId,
        nowMs: this.nowMs,
      });
    } else {
      const mountlessHandler = createSandboxedArtifactTaskHandler({
        stateDir: defaultStateDir,
        ...opts.artifactHandlerOptions,
        allowedRoots: [],
        allowMountlessStagedInputs: true,
        nodeId: opts.nodeId,
        nowMs: this.nowMs,
      });
      this.taskHandler = async (task, ctx) => {
        if (STAGED_SPACE_INPUTS_PAYLOAD_KEY in task.payload || isSandboxedArtifactTaskKind(task)) {
          return mountlessHandler(task, ctx);
        }
        return DEFAULT_TASK_HANDLER(task, ctx);
      };
    }
  }

  isAutoReconnectStopped(): boolean {
    return this.autoReconnectStopped;
  }

  getLastSessionControl(): RelaySessionControl | null {
    return this.lastSessionControl ? { ...this.lastSessionControl } : null;
  }

  getMonotoneGuardStats(): {
    rejectedCount: number;
    recentRejections: MonotoneRejectionRecord[];
    watermarks: PrimaryMonotoneWatermarks | null;
  } {
    return {
      rejectedCount: this.monotoneState.getRejectionCount(),
      recentRejections: this.monotoneState.getRecentRejections(),
      watermarks: this.monotoneState.getWatermarks(this.primaryIdentity.pubId),
    };
  }

  private stopHeartbeatTimer(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private scheduleReconnect(): void {
    if (this.closed || this.autoReconnectStopped || this.reconnectTimer) return;
    const delay = Math.min(this.reconnectMaxDelayMs, this.reconnectBaseDelayMs * 2 ** this.reconnectAttempt);
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.closed || this.autoReconnectStopped) return;
      void this.connect({ ...this.lastConnectOpts, reclaim: false }).catch(() => {
        if (!this.closed && !this.autoReconnectStopped) {
          this.scheduleReconnect();
        }
      });
    }, delay);
    this.reconnectTimer.unref?.();
  }

  private ackRelayEnvelope(envelopeId: string): void {
    if (this.transportMode === "standby_relay" && this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: "ack", envelopeId }));
    }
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

  async connect(connectOpts: ExecutionNodeConnectOptions = {}): Promise<void> {
    if (this.closed) throw new Error("NodeWorkerClosed");
    if (this.autoReconnectStopped && !connectOpts.reclaim) {
      throw new Error("AutoReconnectStopped: session was replaced; explicit reclaim required");
    }
    if (connectOpts.reclaim) {
      this.autoReconnectStopped = false;
    }
    this.clearReconnectTimer();
    this.lastConnectOpts = { ...connectOpts, reclaim: undefined };

    let targetUrl: string;
    if (this.transportMode === "standby_relay") {
      if (!this.relayWsUrl) {
        throw new Error(`MissingTransportUrl for mode '${this.transportMode}'`);
      }
      const qs = new URLSearchParams({
        pubId: this.identity.pubId,
        role: this.relayRole,
      });
      if (connectOpts.afterCursor && connectOpts.afterCursor > 0) {
        qs.set("afterCursor", String(connectOpts.afterCursor));
      }
      if (connectOpts.fencingToken && connectOpts.fencingToken >= 1) {
        qs.set("fencingToken", String(connectOpts.fencingToken));
      }
      if (connectOpts.authorityEpoch && connectOpts.authorityEpoch >= 1) {
        qs.set("authorityEpoch", String(connectOpts.authorityEpoch));
      }
      if (connectOpts.deviceLabel) {
        qs.set("deviceLabel", connectOpts.deviceLabel);
      }
      targetUrl = `${this.relayWsUrl}?${qs.toString()}`;
    } else {
      if (!this.directWsUrl) {
        throw new Error(`MissingTransportUrl for mode '${this.transportMode}'`);
      }
      targetUrl = `${this.directWsUrl}?nodeId=${encodeURIComponent(this.nodeId)}&pubId=${encodeURIComponent(this.identity.pubId)}`;
    }

    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      const prev = this.ws;
      this.ws = null;
      try { prev.close(1000, "Reconnecting"); } catch { prev.terminate(); }
    }

    await new Promise<void>((resolve, reject) => {
      const wsOpts =
        this.transportMode === "standby_relay"
          ? {
              headers: buildRelayAuthHeaders(this.identity, "ws", this.identity.pubId, "/ws/relay", this.nowMs()),
              maxPayload: MAX_NODE_WORKER_WS_PAYLOAD_BYTES,
            }
          : { maxPayload: MAX_NODE_WORKER_WS_PAYLOAD_BYTES };
      const ws = new WebSocket(targetUrl, wsOpts);
      this.ws = ws;
      const onOpen = () => {
        ws.off("error", onErr);
        ws.on("error", () => { /* handled via close */ });
        this.reconnectAttempt = 0;
        resolve();
      };
      const onErr = (err: Error) => {
        ws.off("open", onOpen);
        if (this.ws === ws) this.ws = null;
        reject(err);
      };
      ws.once("open", onOpen);
      ws.once("error", onErr);
      ws.on("message", (raw) => this.handleRawFrame(raw.toString("utf8")));
      ws.on("close", (code) => {
        const isCurrent = this.ws === ws;
        if (isCurrent) {
          this.ws = null;
          this.stopHeartbeatTimer();
        }
        if (code === RELAY_CLOSE_CODE_REPLACED) {
          this.autoReconnectStopped = true;
          this.stopHeartbeatTimer();
          this.clearReconnectTimer();
          return;
        }
        if (isCurrent && !this.closed && !this.autoReconnectStopped) {
          this.scheduleReconnect();
        }
      });
    });

    this.stopHeartbeatTimer();
    if (!this.autoReconnectStopped) {
      this.heartbeatTimer = setInterval(() => this.emitHeartbeats(), this.heartbeatIntervalMs);
      this.heartbeatTimer.unref?.();
    }
  }

  private emitHeartbeats(): void {
    if (this.autoReconnectStopped || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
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
    let msg: { type?: string; envelope?: unknown; control?: unknown };
    try {
      msg = JSON.parse(raw) as { type?: string; envelope?: unknown; control?: unknown };
    } catch {
      return;
    }

    if (msg.type === "session_control" && msg.control) {
      const parsed = RelaySessionControlSchema.safeParse(msg.control);
      if (!parsed.success) return;
      this.lastSessionControl = parsed.data;
      if (parsed.data.state === "replaced") {
        this.autoReconnectStopped = true;
        this.stopHeartbeatTimer();
        this.clearReconnectTimer();
        const sock = this.ws;
        if (sock && (sock.readyState === WebSocket.OPEN || sock.readyState === WebSocket.CONNECTING)) {
          this.ws = null;
          try { sock.close(RELAY_CLOSE_CODE_REPLACED, "replaced"); } catch { sock.terminate(); }
        }
      }
      this.onSessionControl?.(parsed.data);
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
        deferReplayCommit: true,
      });
    } catch {
      // D2-B7: Drain unverifiable poison frames (e.g. rogue sender) so they cannot wedge the relay mailbox.
      const rawEnvId = (msg.envelope as { envelopeId?: unknown }).envelopeId;
      if (typeof rawEnvId === "string" && rawEnvId.length > 0) {
        this.ackRelayEnvelope(rawEnvId);
      }
      return;
    }

    const { envelope, payload } = opened;
    // Strict persistent monotonic lower-bound check BEFORE executing any control or task (`C-5`).
    // Never ack StandbyRelay before monotone check & dispatch branch succeed (`DEF-04`).
    const mono = this.monotoneState.checkAndAdvance(
      envelope.senderPubId,
      envelope.fencingToken,
      envelope.authorityEpoch,
      { msgType: envelope.msgType, leaseId: envelope.leaseId },
    );
    if (!mono.accepted) {
      return;
    }

    this.replayGuard.recordAccepted(
      envelope.senderPubId,
      envelope.leaseId,
      envelope.nonceB64,
      envelope.seqNo,
      envelope.expiresAtMs,
    );

    if (envelope.msgType === "REVOKE_LEASE") {
      const targetLeaseId = envelope.leaseId ?? (typeof payload.leaseId === "string" ? payload.leaseId : null);
      if (targetLeaseId) {
        if (!this.revokedLeaseIds.includes(targetLeaseId)) this.revokedLeaseIds.push(targetLeaseId);
        this.completedLeaseFrames.delete(targetLeaseId);
        const active = this.activeLeases.get(targetLeaseId);
        if (active) {
          active.controller.abort(new Error("LeaseRevokedByPrimary"));
          this.activeLeases.delete(targetLeaseId);
        }
      }
      this.ackRelayEnvelope(envelope.envelopeId);
      return;
    }

    if (envelope.msgType === "RESUME") {
      const targetLeaseId = envelope.leaseId;
      const lastAcked = typeof payload.lastAckedCursorSeq === "number" ? payload.lastAckedCursorSeq : 0;
      const source = targetLeaseId
        ? (this.activeLeases.get(targetLeaseId) ?? this.completedLeaseFrames.get(targetLeaseId))
        : undefined;
      if (source) {
        for (const f of source.sentFrames) {
          if (f.cursorSeq > lastAcked) {
            const resealed = sealE2eeEnvelope({
              sender: this.identity,
              recipient: this.primaryIdentity,
              msgType: f.msgType,
              leaseId: source.leaseId,
              fencingToken: source.fencingToken,
              authorityEpoch: source.authorityEpoch,
              seqNo: this.nextSeq(source.leaseId),
              expiresAtMs: this.nowMs() + 60_000,
              payload: f.payload,
            });
            this.sendEnvelope(resealed);
          }
        }
      }
      this.ackRelayEnvelope(envelope.envelopeId);
      return;
    }

    if (envelope.msgType === "TASK_DISPATCH" && envelope.leaseId) {
      const taskPayload = payload as unknown as NodeTaskDispatchPayload;
      if (taskPayload.effectClass !== "pure_read" && taskPayload.effectClass !== "reversible") return;
      if (this.revokedLeaseIds.includes(envelope.leaseId)) return;
      void this.executeDispatchedTask(envelope, taskPayload);
      this.ackRelayEnvelope(envelope.envelopeId);
    }
  }

  private recordCompletedLeaseCache(state: ActiveWorkerLease): void {
    if (state.sentFrames.length === 0) return;
    if (this.completedLeaseFrames.has(state.leaseId)) {
      this.completedLeaseFrames.delete(state.leaseId);
    }
    this.completedLeaseFrames.set(state.leaseId, {
      leaseId: state.leaseId,
      fencingToken: state.fencingToken,
      authorityEpoch: state.authorityEpoch,
      sentFrames: [...state.sentFrames],
    });
    while (this.completedLeaseFrames.size > MAX_COMPLETED_LEASE_CACHE) {
      const oldest = this.completedLeaseFrames.keys().next().value;
      if (oldest === undefined) break;
      this.completedLeaseFrames.delete(oldest);
    }
  }

  private async executeDispatchedTask(envelope: E2eeEnvelopeV1, task: NodeTaskDispatchPayload): Promise<void> {
    if (task.effectClass !== "pure_read" && task.effectClass !== "reversible") return;
    const leaseId = envelope.leaseId!;
    if (this.revokedLeaseIds.includes(leaseId)) return;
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
        nodeId: this.nodeId,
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
      if (!controller.signal.aborted && !this.revokedLeaseIds.includes(leaseId)) {
        this.recordCompletedLeaseCache(state);
      }
      this.activeLeases.delete(leaseId);
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    this.stopHeartbeatTimer();
    this.clearReconnectTimer();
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
