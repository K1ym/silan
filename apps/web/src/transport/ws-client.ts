import type { DaemonEvent } from "@silan/contracts";
import type { ThreadStateLedger, WsHubInboundFrame } from "../state/index.ts";
import type { SilanDaemonClient } from "./daemon-client.ts";

export interface WsClientSocket {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: "open" | "close" | "error" | "message", listener: (ev: unknown) => void): void;
  removeEventListener(type: "open" | "close" | "error" | "message", listener: (ev: unknown) => void): void;
}

export interface DaemonWsClientOptions {
  readonly ledger: ThreadStateLedger;
  readonly client: SilanDaemonClient;
  readonly baseUrl?: string;
  readonly reconnectBaseMs?: number;
  readonly reconnectMaxMs?: number;
  readonly pingIntervalMs?: number;
  readonly createWebSocket?: (url: string) => WsClientSocket;
  readonly onDaemonEvent?: (event: DaemonEvent) => void;
  readonly onNoteEvent?: (event: DaemonEvent) => void;
  readonly onCompartmentShredded?: (event: DaemonEvent) => void;
  readonly onGrantEvent?: (event: DaemonEvent) => void;
  readonly nowMs?: () => number;
}

function buildWsOrigin(baseUrl?: string): string {
  const raw = baseUrl && baseUrl.trim().length > 0
    ? baseUrl.trim()
    : typeof globalThis.location !== "undefined" && globalThis.location.origin
      ? globalThis.location.origin
      : "http://127.0.0.1:4176";
  if (raw.startsWith("https://")) return `wss://${raw.slice("https://".length).replace(/\/+$/, "")}`;
  if (raw.startsWith("http://")) return `ws://${raw.slice("http://".length).replace(/\/+$/, "")}`;
  if (raw.startsWith("ws://") || raw.startsWith("wss://")) return raw.replace(/\/+$/, "");
  return `ws://${raw.replace(/\/+$/, "")}`;
}

function isInboundFrame(value: unknown): value is WsHubInboundFrame {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const t = (value as { type?: unknown }).type;
  return t === "event" || t === "synced" || t === "pong" || t === "error";
}

/**
 * Real-time WebSocket event subscriber wired directly to the 9-rule `ThreadStateLedger`.
 * - Enforces monotonic `afterCursor` fencing across reconnects.
 * - Uses exponential backoff reconnect.
 * - STRICT RULE 6 INVARIANT: disconnect / hidden / unmount NEVER triggers `/stop`!
 */
export class DaemonWsClient {
  private readonly ledger: ThreadStateLedger;
  private readonly client: SilanDaemonClient;
  private readonly baseUrl?: string;
  private readonly reconnectBaseMs: number;
  private readonly reconnectMaxMs: number;
  private readonly pingIntervalMs: number;
  private readonly createWebSocket: (url: string) => WsClientSocket;
  private readonly onDaemonEvent?: (event: DaemonEvent) => void;
  private readonly onNoteEvent?: (event: DaemonEvent) => void;
  private readonly onCompartmentShredded?: (event: DaemonEvent) => void;
  private readonly onGrantEvent?: (event: DaemonEvent) => void;
  private readonly nowMs: () => number;

  private socket: WsClientSocket | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private attempt = 0;
  private disposed = false;
  private connecting = false;

  constructor(options: DaemonWsClientOptions) {
    this.ledger = options.ledger;
    this.client = options.client;
    this.baseUrl = options.baseUrl ?? options.client.getBaseUrl();
    this.reconnectBaseMs = options.reconnectBaseMs ?? 500;
    this.reconnectMaxMs = options.reconnectMaxMs ?? 15_000;
    this.pingIntervalMs = options.pingIntervalMs ?? 25_000;
    this.createWebSocket =
      options.createWebSocket ?? ((url) => new globalThis.WebSocket(url) as unknown as WsClientSocket);
    this.onDaemonEvent = options.onDaemonEvent;
    this.onNoteEvent = options.onNoteEvent;
    this.onCompartmentShredded = options.onCompartmentShredded;
    this.onGrantEvent = options.onGrantEvent;
    this.nowMs = options.nowMs ?? (() => Date.now());
  }

  async connect(): Promise<void> {
    if (this.disposed || this.connecting) return;
    if (this.socket && this.socket.readyState === 1) return;
    this.clearReconnectTimer();
    this.connecting = true;

    const afterCursor = this.ledger.getSnapshot().highWaterCursor;
    let ticketParam = "";
    try {
      const issued = await this.client.issueWsTicket();
      if (issued.ticket) {
        ticketParam = `&ticket=${encodeURIComponent(issued.ticket)}`;
      }
    } catch {
      // Fallback to session cookie or header auth if ticket endpoint is unavailable
    }

    if (this.disposed) {
      this.connecting = false;
      return;
    }

    const wsOrigin = buildWsOrigin(this.baseUrl);
    const wsUrl = `${wsOrigin}/ws?afterCursor=${afterCursor}${ticketParam}`;

    let ws: WsClientSocket;
    try {
      ws = this.createWebSocket(wsUrl);
    } catch {
      this.connecting = false;
      this.ledger.setConnectionState("reconnecting", "network_drop", this.nowMs());
      this.scheduleReconnect();
      return;
    }

    this.socket = ws;

    const onOpen = () => {
      if (this.socket !== ws) return;
      this.connecting = false;
      this.attempt = 0;
      this.ledger.setConnectionState("connected", undefined, this.nowMs());
      this.startPingLoop(ws);
    };

    const onMessage = (rawEv: unknown) => {
      if (this.socket !== ws) return;
      const data = typeof rawEv === "object" && rawEv !== null && "data" in rawEv
        ? (rawEv as { data: unknown }).data
        : rawEv;
      if (typeof data !== "string") return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(data);
      } catch {
        return;
      }
      if (!isInboundFrame(parsed)) return;
      this.ledger.applyWsHubFrame(parsed, this.nowMs());
      if (parsed.type === "event") {
        this.onDaemonEvent?.(parsed.event);
        if (
          parsed.event.type === "note.updated" ||
          parsed.event.type === "note.created" ||
          parsed.event.type === "note.deleted"
        ) {
          this.onNoteEvent?.(parsed.event);
        } else if (parsed.event.type === "compartment.shredded") {
          this.onCompartmentShredded?.(parsed.event);
        } else if (
          parsed.event.type === "workspace_grant.created" ||
          parsed.event.type === "workspace_grant.revoked"
        ) {
          this.onGrantEvent?.(parsed.event);
        }
      }
    };

    const onCloseOrError = () => {
      if (this.socket !== ws) return;
      this.connecting = false;
      this.stopPingLoop();
      ws.removeEventListener("open", onOpen);
      ws.removeEventListener("message", onMessage);
      ws.removeEventListener("close", onCloseOrError);
      ws.removeEventListener("error", onCloseOrError);
      this.socket = null;
      if (!this.disposed) {
        // Rule 6: NEVER call `/stop` on disconnect; only detach observer & reconnect.
        this.ledger.setConnectionState("reconnecting", "network_drop", this.nowMs());
        this.scheduleReconnect();
      }
    };

    ws.addEventListener("open", onOpen);
    ws.addEventListener("message", onMessage);
    ws.addEventListener("close", onCloseOrError);
    ws.addEventListener("error", onCloseOrError);
  }

  requestResync(afterCursor?: number): void {
    if (!this.socket || this.socket.readyState !== 1) return;
    const cursor = afterCursor ?? this.ledger.getSnapshot().highWaterCursor;
    this.socket.send(JSON.stringify({ type: "subscribe", afterCursor: cursor }));
  }

  retryNow(): void {
    if (this.disposed) return;
    this.attempt = 0;
    this.clearReconnectTimer();
    void this.connect();
  }

  /**
   * Detaches observer socket cleanly (e.g., component unmount).
   * Rule 6 invariant: NEVER sends `/stop` to any running background task.
   */
  disconnect(reason: "unmount" | "tab_hidden" | "navigation" = "unmount"): void {
    this.disposed = true;
    this.connecting = false;
    this.clearReconnectTimer();
    this.stopPingLoop();
    const ws = this.socket;
    this.socket = null;
    if (ws) {
      try {
        ws.close(1000, "ObserverDetached");
      } catch {
        // Ignore close errors on already-closed sockets
      }
    }
    this.ledger.setConnectionState("disconnected", reason, this.nowMs());
  }

  private startPingLoop(ws: WsClientSocket): void {
    this.stopPingLoop();
    this.pingTimer = setInterval(() => {
      if (this.socket === ws && ws.readyState === 1) {
        try {
          ws.send(JSON.stringify({ type: "ping" }));
        } catch {
          // Will be handled by close/error listener
        }
      }
    }, this.pingIntervalMs);
  }

  private stopPingLoop(): void {
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private scheduleReconnect(): void {
    if (this.disposed || this.reconnectTimer !== null) return;
    const exp = Math.min(this.reconnectMaxMs, this.reconnectBaseMs * 2 ** Math.min(this.attempt, 6));
    this.attempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect();
    }, exp);
  }
}
