import type { DaemonEvent, DaemonEventBatch, DaemonEventType } from "@silan/contracts";
import { silanApi, type WsTicketResponse } from "./api.ts";

export type RealtimeConnectionState =
  | "disconnected"
  | "connecting"
  | "syncing"
  | "connected"
  | "reconnecting";

export type RealtimeEventHandler = (event: DaemonEvent) => void;
export type RealtimeStateHandler = (state: RealtimeConnectionState) => void;
export type RealtimeErrorHandler = (error: Error) => void;

export interface RealtimeWebSocketLike {
  readonly readyState: number;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: { code?: number; reason?: string }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export interface SilanRealtimeClientOptions {
  readonly initialCursor?: number;
  /** Optional explicit ws(s) origin (e.g. `ws://127.0.0.1:4177`); defaults to current `window.location`. */
  readonly wsOrigin?: string;
  /** Optional dynamic ws(s) origin resolver (e.g. active hosted tunnel endpoint). */
  readonly wsOriginProvider?: () => string | null | undefined;
  readonly baseDelayMs?: number;
  readonly maxDelayMs?: number;
  readonly heartbeatMs?: number;
  readonly maxCatchUpPages?: number;
  readonly ticketProvider?: () => Promise<WsTicketResponse>;
  readonly eventsFetcher?: (afterCursor: number, limit: number) => Promise<DaemonEventBatch>;
  readonly webSocketFactory?: (url: string) => RealtimeWebSocketLike;
}

const WS_OPEN = 1;

function resolveDefaultWsOrigin(): string {
  if (typeof window === "undefined" || !window.location) {
    return "ws://127.0.0.1:4177";
  }
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${window.location.host}`;
}

/**
 * Ticket-authenticated WebSocket realtime event client for the Silan daemon:
 * - Mints single-use tickets via `POST /api/ws/ticket` and upgrades `WS /ws?ticket=...&afterCursor=...`
 * - Enforces strictly monotonic cursor delivery (never duplicates or regresses)
 * - Performs lossless catch-up via `GET /api/events?afterCursor=...` on reconnect
 * - Reconnects automatically with bounded exponential backoff
 */
export class SilanRealtimeClient {
  private cursor: number;
  private state: RealtimeConnectionState = "disconnected";
  private ws: RealtimeWebSocketLike | null = null;
  private desiredConnected = false;
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private connectEpoch = 0;

  private readonly wsOrigin?: string;
  private readonly wsOriginProvider?: () => string | null | undefined;
  private readonly baseDelayMs: number;
  private readonly maxDelayMs: number;
  private readonly heartbeatMs: number;
  private readonly maxCatchUpPages: number;
  private readonly ticketProvider: () => Promise<WsTicketResponse>;
  private readonly eventsFetcher: (afterCursor: number, limit: number) => Promise<DaemonEventBatch>;
  private readonly webSocketFactory: (url: string) => RealtimeWebSocketLike;

  private readonly typedListeners = new Map<DaemonEventType, Set<RealtimeEventHandler>>();
  private readonly wildcardListeners = new Set<RealtimeEventHandler>();
  private readonly stateListeners = new Set<RealtimeStateHandler>();
  private readonly errorListeners = new Set<RealtimeErrorHandler>();

  constructor(opts: SilanRealtimeClientOptions = {}) {
    this.cursor = Math.max(0, Math.floor(opts.initialCursor ?? 0));
    this.wsOrigin = opts.wsOrigin;
    this.wsOriginProvider = opts.wsOriginProvider;
    this.baseDelayMs = opts.baseDelayMs ?? 500;
    this.maxDelayMs = opts.maxDelayMs ?? 30_000;
    this.heartbeatMs = opts.heartbeatMs ?? 25_000;
    this.maxCatchUpPages = opts.maxCatchUpPages ?? 25;
    this.ticketProvider = opts.ticketProvider ?? (() => silanApi.createWsTicket());
    this.eventsFetcher = opts.eventsFetcher ?? ((after, limit) => silanApi.getEvents(after, limit));
    this.webSocketFactory =
      opts.webSocketFactory ?? ((url) => new WebSocket(url) as unknown as RealtimeWebSocketLike);
  }

  getCursor(): number {
    return this.cursor;
  }

  setCursor(nextCursor: number): void {
    if (Number.isSafeInteger(nextCursor) && nextCursor > this.cursor) {
      this.cursor = nextCursor;
    }
  }

  getState(): RealtimeConnectionState {
    return this.state;
  }

  subscribe(eventType: DaemonEventType, handler: RealtimeEventHandler): () => void {
    let set = this.typedListeners.get(eventType);
    if (!set) {
      set = new Set();
      this.typedListeners.set(eventType, set);
    }
    set.add(handler);
    return () => {
      set?.delete(handler);
      if (set && set.size === 0) this.typedListeners.delete(eventType);
    };
  }

  onEvent(handler: RealtimeEventHandler): () => void {
    this.wildcardListeners.add(handler);
    return () => {
      this.wildcardListeners.delete(handler);
    };
  }

  onStateChange(handler: RealtimeStateHandler): () => void {
    this.stateListeners.add(handler);
    return () => {
      this.stateListeners.delete(handler);
    };
  }

  onError(handler: RealtimeErrorHandler): () => void {
    this.errorListeners.add(handler);
    return () => {
      this.errorListeners.delete(handler);
    };
  }

  private setState(next: RealtimeConnectionState): void {
    if (this.state === next) return;
    this.state = next;
    for (const listener of this.stateListeners) {
      try {
        listener(next);
      } catch {
        // Isolate subscriber exceptions
      }
    }
  }

  private emitError(err: Error): void {
    for (const listener of this.errorListeners) {
      try {
        listener(err);
      } catch {
        // Isolate subscriber exceptions
      }
    }
  }

  private deliverEvent(ev: DaemonEvent): void {
    if (!Number.isSafeInteger(ev.cursor) || ev.cursor <= this.cursor) return;
    this.cursor = ev.cursor;

    const specific = this.typedListeners.get(ev.type);
    if (specific) {
      for (const listener of specific) {
        try {
          listener(ev);
        } catch {
          // Isolate subscriber exceptions
        }
      }
    }
    for (const listener of this.wildcardListeners) {
      try {
        listener(ev);
      } catch {
        // Isolate subscriber exceptions
      }
    }
  }

  /**
   * Catches up missed events monotonically via `GET /api/events?afterCursor=...`.
   * Returns the total number of newly delivered events.
   */
  async catchUp(limitPerPage = 200): Promise<number> {
    let delivered = 0;
    for (let page = 0; page < this.maxCatchUpPages; page += 1) {
      const batch = await this.eventsFetcher(this.cursor, limitPerPage);
      let advanced = false;
      for (const ev of batch.events) {
        if (ev.cursor > this.cursor) {
          this.deliverEvent(ev);
          delivered += 1;
          advanced = true;
        }
      }
      if (typeof batch.cursor === "number" && batch.cursor > this.cursor) {
        this.cursor = batch.cursor;
      }
      if (!batch.hasMore || batch.events.length === 0 || !advanced) break;
    }
    return delivered;
  }

  async connect(): Promise<void> {
    this.desiredConnected = true;
    this.clearTimers();
    const myEpoch = ++this.connectEpoch;
    this.setState(this.reconnectAttempt > 0 ? "reconnecting" : "connecting");

    try {
      // On reconnect, perform HTTP catch-up first so even transient WS failures never lose state.
      if (this.reconnectAttempt > 0) {
        await this.catchUp().catch((err) => {
          this.emitError(err instanceof Error ? err : new Error(String(err)));
        });
        if (!this.desiredConnected || myEpoch !== this.connectEpoch) return;
      }

      const { ticket } = await this.ticketProvider();
      if (!this.desiredConnected || myEpoch !== this.connectEpoch) return;

      const dynamicOrigin = this.wsOriginProvider?.()?.trim();
      const origin = (this.wsOrigin ?? (dynamicOrigin || resolveDefaultWsOrigin())).replace(/\/+$/, "");
      const url = `${origin}/ws?ticket=${encodeURIComponent(ticket)}&afterCursor=${encodeURIComponent(String(this.cursor))}`;
      const socket = this.webSocketFactory(url);
      this.ws = socket;

      socket.onopen = () => {
        if (!this.desiredConnected || myEpoch !== this.connectEpoch) {
          socket.close(1000, "Superseded");
          return;
        }
        this.setState("syncing");
        this.startHeartbeat(socket);
      };

      socket.onmessage = (ev) => {
        if (myEpoch !== this.connectEpoch) return;
        this.handleRawMessage(ev.data);
      };

      socket.onerror = () => {
        if (myEpoch !== this.connectEpoch) return;
        this.emitError(new Error("WebSocket transport error"));
      };

      socket.onclose = () => {
        if (myEpoch !== this.connectEpoch) return;
        this.stopHeartbeat();
        this.ws = null;
        if (!this.desiredConnected) {
          this.setState("disconnected");
          return;
        }
        this.scheduleReconnect();
      };
    } catch (err) {
      if (!this.desiredConnected || myEpoch !== this.connectEpoch) return;
      this.emitError(err instanceof Error ? err : new Error(String(err)));
      this.scheduleReconnect();
    }
  }

  disconnect(): void {
    this.desiredConnected = false;
    this.connectEpoch += 1;
    this.reconnectAttempt = 0;
    this.clearTimers();
    if (this.ws) {
      const socket = this.ws;
      this.ws = null;
      socket.onopen = null;
      socket.onmessage = null;
      socket.onclose = null;
      socket.onerror = null;
      try {
        socket.close(1000, "ClientDisconnect");
      } catch {
        // Ignore close errors
      }
    }
    this.setState("disconnected");
  }

  private handleRawMessage(rawData: unknown): void {
    if (typeof rawData !== "string") return;
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(rawData) as Record<string, unknown>;
    } catch {
      return;
    }

    if (msg.type === "event" && msg.event && typeof msg.event === "object") {
      this.deliverEvent(msg.event as DaemonEvent);
    } else if (msg.type === "synced") {
      if (typeof msg.cursor === "number" && msg.cursor > this.cursor) {
        this.cursor = msg.cursor;
      }
      this.reconnectAttempt = 0;
      this.setState("connected");
    } else if (msg.type === "pong") {
      if (typeof msg.cursor === "number" && msg.cursor > this.cursor) {
        this.cursor = msg.cursor;
      }
    } else if (msg.type === "error" && typeof msg.message === "string") {
      this.emitError(new Error(msg.message));
    }
  }

  private startHeartbeat(socket: RealtimeWebSocketLike): void {
    this.stopHeartbeat();
    if (this.heartbeatMs <= 0) return;
    this.heartbeatTimer = setInterval(() => {
      if (socket.readyState === WS_OPEN) {
        try {
          socket.send(JSON.stringify({ type: "ping" }));
        } catch {
          // Close handler will trigger reconnect
        }
      }
    }, this.heartbeatMs);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private clearTimers(): void {
    this.stopHeartbeat();
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private scheduleReconnect(): void {
    this.clearTimers();
    this.reconnectAttempt += 1;
    const expDelay = Math.min(this.maxDelayMs, this.baseDelayMs * 2 ** (this.reconnectAttempt - 1));
    this.setState("reconnecting");
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.desiredConnected) {
        void this.connect();
      }
    }, expDelay);
  }
}
