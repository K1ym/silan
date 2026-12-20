/**
 * Ring-2 Browser Transport Base (`apps/web/src/api/silanTransport.ts`):
 * - Uses `credentials: "include"` for zero-token `HttpOnly; SameSite=Strict` Cookie sessions.
 * - Uses `partysocket` (`ReconnectingWebSocket`) with an async dynamic URL factory calling
 *   `POST /api/ws/ticket` before EVERY connect & reconnect (single-use ticket safe).
 * - Delegates spec-compliant SSE turn framing to `eventsource-parser` (`sseStream.ts`).
 */

import ReconnectingWebSocket from "partysocket/ws";
import { consumeSseStream, type DaemonSseEvent } from "./sseStream.ts";
import type {
  AuthSessionResponse,
  DaemonConnectionStatus,
  DaemonEventFrame,
  DaemonWsEnvelope,
  WsTicketResponse,
} from "./silanTypes.ts";

export { consumeSseStream, type DaemonSseEvent };

export class SilanApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: Record<string, unknown>;
  constructor(status: number, code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export type SubscribeEventsOptions = {
  onSynced?: (cursor: number) => void;
  onStatus?: (s: DaemonConnectionStatus) => void;
  onAuthExpired?: () => void;
  onReconnect?: () => void;
  onCursorRollback?: (cursor: number) => void;
  WebSocket?: unknown;
  skipTicket?: boolean;
  minReconnectionDelay?: number;
  maxReconnectionDelay?: number;
  maxRetries?: number;
};

type SocketLike = { readyState: number; send(data: string): unknown };

export function parseDaemonWsMessage(raw: string): DaemonWsEnvelope | null {
  try {
    const p = JSON.parse(raw) as Record<string, unknown>;
    if (p.type === "event" && p.event && typeof p.event === "object" && typeof (p.event as Record<string, unknown>).cursor === "number") {
      return { type: "event", event: p.event as DaemonEventFrame };
    }
    if (p.type === "synced" && typeof p.cursor === "number") return { type: "synced", cursor: p.cursor };
    if (p.type === "pong" && typeof p.cursor === "number") return { type: "pong", cursor: p.cursor };
    return null;
  } catch { return null; }
}

export class SilanHttpBase {
  protected baseUrl: string;
  protected token: string | null;
  protected cursor = 0;
  private onUnauthorized?: () => void;
  private activeSockets = new Set<SocketLike>();

  constructor(opts?: { baseUrl?: string; token?: string | null }) {
    this.baseUrl = (opts?.baseUrl ?? "").replace(/\/$/, "");
    this.token = opts?.token ?? null;
  }

  setOnUnauthorized(cb?: () => void): void { this.onUnauthorized = cb; }
  getCursor(): number { return this.cursor; }
  resetCursor(): void { this.cursor = 0; }
  getAuthHeaders(): Record<string, string> { return this.token ? { Authorization: `Bearer ${this.token}` } : {}; }

  setCursor(nextCursor: number): void {
    if (!Number.isSafeInteger(nextCursor) || nextCursor < 0) return;
    const prev = this.cursor;
    this.cursor = nextCursor;
    if (nextCursor < prev) {
      const frame = JSON.stringify({ type: "subscribe", afterCursor: nextCursor });
      for (const ws of this.activeSockets) {
        if (ws.readyState === 1 && typeof ws.send === "function") {
          try { ws.send(frame); } catch { /* ignore closing socket */ }
        }
      }
    }
  }

  protected headers(withJsonContentType = true): Record<string, string> {
    return {
      ...(withJsonContentType ? { "Content-Type": "application/json" } : {}),
      "X-Silan-Client": "web-ui",
      ...this.getAuthHeaders(),
    };
  }

  private async throwResponseError(res: Response, path: string): Promise<never> {
    let code = `HTTP_${res.status}`;
    let msg = res.statusText;
    let data: { error?: string; message?: string; degraded?: boolean } | null = null;
    try {
      const parsed = (await res.json()) as unknown;
      if (parsed && typeof parsed === "object") {
        data = parsed as { error?: string; message?: string; degraded?: boolean };
        if (typeof data.error === "string" && data.error) code = data.error;
        if (typeof data.message === "string" && data.message) msg = data.message;
      }
    } catch { /* ignore non-JSON body */ }
    const normalizedPath = path.split("?")[0];
    if (res.status === 401 && normalizedPath !== "/api/auth/session" && data?.degraded !== true) {
      this.onUnauthorized?.();
    }
    throw new SilanApiError(res.status, code, msg, data ? (data as Record<string, unknown>) : undefined);
  }

  async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await fetch(`${this.baseUrl}${path}`, {
      method, credentials: "include", headers: this.headers(true),
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) await this.throwResponseError(res, path);
    const json = (await res.json()) as T;
    if (json === null || typeof json !== "object") {
      throw new SilanApiError(res.status, "InvalidResponseEnvelope", "Expected JSON object response");
    }
    return json;
  }

  async streamSse(path: string, body: unknown, onEvent: (ev: DaemonSseEvent) => void, signal?: AbortSignal): Promise<void> {
    const res = await fetch(`${this.baseUrl}${path}`, {
      method: "POST", credentials: "include",
      headers: { ...this.headers(true), Accept: "text/event-stream" },
      body: JSON.stringify(body), signal,
    });
    if (!res.ok) await this.throwResponseError(res, path);
    await consumeSseStream(res, onEvent, signal);
  }

  async requestBlob(method: string, path: string, body?: unknown): Promise<{ blob: Blob; filename: string; sha256: string | null }> {
    const res = await fetch(`${this.baseUrl}${path}`, {
      method, credentials: "include", headers: this.headers(true),
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) await this.throwResponseError(res, path);
    const blob = await res.blob();
    const fnMatch = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "");
    return { blob, filename: fnMatch?.[1] ?? "silan-backup.slnbk", sha256: res.headers.get("x-silan-backup-sha256") };
  }

  getAuthSession() { return this.request<AuthSessionResponse>("GET", "/api/auth/session"); }
  loginSession(token: string) { return this.request<AuthSessionResponse>("POST", "/api/auth/session", { token }); }
  logoutSession() { return this.request<{ authenticated: false }>("DELETE", "/api/auth/session"); }
  issueWsTicket() { return this.request<WsTicketResponse>("POST", "/api/ws/ticket", {}); }

  buildWsUrl(afterCursor = this.cursor, ticket?: string): string {
    const fallbackOrigin = typeof window !== "undefined" ? window.location.origin : "http://127.0.0.1:4731";
    const resolved = new URL(this.baseUrl || fallbackOrigin);
    resolved.protocol = resolved.protocol === "https:" ? "wss:" : "ws:";
    resolved.pathname = "/ws";
    resolved.search = "";
    resolved.searchParams.set("afterCursor", String(afterCursor));
    if (ticket) resolved.searchParams.set("ticket", ticket);
    return resolved.toString();
  }

  handleWsRawFrame(
    raw: string,
    handlers: { onEvent: (ev: DaemonEventFrame) => void; onSynced?: (cursor: number) => void; onCursorRollback?: (cursor: number) => void },
  ): boolean {
    const msg = parseDaemonWsMessage(raw);
    if (!msg) return false;
    if (msg.type === "event") {
      if (msg.event.cursor > this.cursor) { this.cursor = msg.event.cursor; handlers.onEvent(msg.event); }
      return true;
    }
    if (msg.type === "pong") {
      if (msg.cursor < this.cursor) { this.setCursor(msg.cursor); handlers.onCursorRollback?.(msg.cursor); }
      return true;
    }
    this.cursor = Math.max(this.cursor, msg.cursor);
    handlers.onSynced?.(this.cursor);
    return true;
  }

  subscribeEvents(onEvent: (ev: DaemonEventFrame) => void, opts?: SubscribeEventsOptions): () => void {
    if (typeof WebSocket === "undefined" && !opts?.WebSocket) return () => {};
    let closed = false;
    let hasConnectedOnce = false;
    let rws: ReconnectingWebSocket | null = null;

    const urlProvider = async (): Promise<string> => {
      if (closed) throw new Error("SocketClosed");
      let ticket: string | undefined;
      if (!opts?.skipTicket) {
        try {
          const issued = await this.issueWsTicket();
          if (closed) throw new Error("SocketClosed");
          ticket = issued.ticket;
        } catch (err) {
          if (closed) throw err;
          if (err instanceof SilanApiError && (err.status === 401 || err.status === 403)) {
            closed = true;
            rws?.close();
            opts?.onStatus?.("offline");
            opts?.onAuthExpired?.();
            throw err;
          }
          opts?.onStatus?.("degraded");
          throw err;
        }
      }
      return this.buildWsUrl(this.cursor, ticket);
    };

    rws = new ReconnectingWebSocket(urlProvider, undefined, {
      ...(opts?.WebSocket ? { WebSocket: opts.WebSocket } : {}),
      minReconnectionDelay: opts?.minReconnectionDelay ?? 1_000,
      maxReconnectionDelay: opts?.maxReconnectionDelay ?? 15_000,
      reconnectionDelayGrowFactor: 1.5,
      ...(opts?.maxRetries !== undefined ? { maxRetries: opts.maxRetries } : {}),
    });
    this.activeSockets.add(rws);

    rws.addEventListener("open", () => {
      if (closed || !rws) return;
      const isReconnect = hasConnectedOnce;
      hasConnectedOnce = true;
      opts?.onStatus?.("connected");
      try { rws.send(JSON.stringify({ type: "ping" })); } catch { /* ignore */ }
      if (isReconnect) opts?.onReconnect?.();
    });
    rws.addEventListener("error", () => { if (!closed) opts?.onStatus?.("degraded"); });
    rws.addEventListener("close", () => { if (!closed) opts?.onStatus?.("offline"); });
    rws.addEventListener("message", (evt) => {
      if (closed) return;
      this.handleWsRawFrame(String((evt as MessageEvent).data), {
        onEvent,
        onSynced: opts?.onSynced,
        onCursorRollback: (cursor) => {
          if (closed) return;
          if (opts?.onCursorRollback) opts.onCursorRollback(cursor);
          else opts?.onReconnect?.();
        },
      });
    });

    return () => {
      closed = true;
      if (rws) {
        this.activeSockets.delete(rws);
        try { rws.close(); } catch { /* ignore */ }
      }
    };
  }
}
