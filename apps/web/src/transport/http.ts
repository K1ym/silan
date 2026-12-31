import type { AuthMethodsResponse } from "@silan/contracts";
import type { AuthSessionStatus, DaemonHealthStatus, WsTicketResponse } from "./types.ts";

/**
 * Typed HTTP error returned by the Silan daemon API.
 * Strictly distinguishes auth failures (401/403), conflicts (409), archived state (409),
 * and crypto-shredded/forgotten compartments (410) without silent fallback swallowing.
 */
export class SilanApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly body?: unknown;
  readonly isAuthError: boolean;
  readonly isConflict: boolean;
  readonly isForgotten: boolean;
  readonly isArchived: boolean;

  constructor(message: string, status: number, code?: string, body?: unknown) {
    super(message);
    this.name = "SilanApiError";
    this.status = status;
    this.code = code;
    this.body = body;
    this.isAuthError = status === 401 || status === 403;
    this.isConflict = status === 409;
    this.isForgotten = status === 410;
    this.isArchived =
      status === 409 &&
      (code === "space_archived" ||
        /Archived/i.test(code ?? "") ||
        /Archived/i.test(message));
  }
}

/** Backward-compatible alias retained for views importing `DaemonApiError`. */
export { SilanApiError as DaemonApiError };

export type QueryParamValue = string | number | boolean | null | undefined;

export function buildQueryString(params: Record<string, QueryParamValue>): string {
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue;
    qs.set(key, String(value));
  }
  const encoded = qs.toString();
  return encoded ? `?${encoded}` : "";
}

export function clampInt(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.floor(value)));
}

export interface SilanEndpointTarget {
  readonly httpBaseUrl: string;
  readonly wsBaseUrl?: string;
}

export interface SilanHttpClient {
  setToken(token: string | null): void;
  setBaseUrl(target: SilanEndpointTarget | null): void;
  getHttpBaseUrl(): string;
  getWsBaseUrl(): string | null;
  resolveUrl(path: string): string;
  credentialsMode(): RequestCredentials;
  headers(hasJsonBody?: boolean): HeadersInit;
  requestRaw(path: string, init?: RequestInit): Promise<Response>;
  fetchJson<T>(path: string, init?: RequestInit): Promise<T>;
}

function isLoopbackHostname(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase();
  return lower === "127.0.0.1" || lower === "localhost" || lower === "::1" || lower === "[::1]";
}

export function normalizeTargetEndpoint(target: SilanEndpointTarget): {
  readonly httpBaseUrl: string;
  readonly wsBaseUrl: string;
} {
  const rawHttp = target.httpBaseUrl.trim().replace(/\/+$/u, "");
  let parsedHttp: URL;
  try {
    parsedHttp = new URL(rawHttp);
  } catch {
    throw new Error(`无效的服务地址：${target.httpBaseUrl}`);
  }
  if (
    parsedHttp.protocol !== "https:" &&
    !(parsedHttp.protocol === "http:" && isLoopbackHostname(parsedHttp.hostname))
  ) {
    throw new Error(`远程设备地址必须使用 HTTPS：${parsedHttp.origin}`);
  }
  if (parsedHttp.username || parsedHttp.password) {
    throw new Error("设备地址不得包含内嵌凭据");
  }
  const httpBaseUrl = `${parsedHttp.origin}${parsedHttp.pathname === "/" ? "" : parsedHttp.pathname.replace(/\/+$/u, "")}`;

  if (target.wsBaseUrl && target.wsBaseUrl.trim().length > 0) {
    const rawWs = target.wsBaseUrl.trim().replace(/\/+$/u, "");
    let parsedWs: URL;
    try {
      parsedWs = new URL(rawWs);
    } catch {
      throw new Error(`无效的实时流地址：${target.wsBaseUrl}`);
    }
    if (
      parsedWs.protocol !== "wss:" &&
      !(parsedWs.protocol === "ws:" && isLoopbackHostname(parsedWs.hostname))
    ) {
      throw new Error(`远程实时流地址必须使用 WSS：${parsedWs.origin}`);
    }
    if (parsedWs.username || parsedWs.password) {
      throw new Error("实时流地址不得包含内嵌凭据");
    }
    const wsBaseUrl = `${parsedWs.origin}${parsedWs.pathname === "/" ? "" : parsedWs.pathname.replace(/\/+$/u, "")}`;
    return { httpBaseUrl, wsBaseUrl };
  }

  const wsProto = parsedHttp.protocol === "https:" ? "wss:" : "ws:";
  const wsBaseUrl = `${wsProto}//${parsedHttp.host}${parsedHttp.pathname === "/" ? "" : parsedHttp.pathname.replace(/\/+$/u, "")}`;
  return { httpBaseUrl, wsBaseUrl };
}

export function createHttpClient(): SilanHttpClient {
  let bearerToken: string | null = null;
  let activeHttpBaseUrl = "";
  let activeWsBaseUrl: string | null = null;

  function setToken(token: string | null): void {
    bearerToken = token && token.trim().length > 0 ? token.trim() : null;
  }

  function setBaseUrl(target: SilanEndpointTarget | null): void {
    if (!target) {
      activeHttpBaseUrl = "";
      activeWsBaseUrl = null;
      return;
    }
    const normalized = normalizeTargetEndpoint(target);
    activeHttpBaseUrl = normalized.httpBaseUrl;
    activeWsBaseUrl = normalized.wsBaseUrl;
  }

  function getHttpBaseUrl(): string {
    return activeHttpBaseUrl;
  }

  function getWsBaseUrl(): string | null {
    return activeWsBaseUrl;
  }

  function resolveUrl(path: string): string {
    if (!activeHttpBaseUrl) return path;
    if (/^https?:\/\//i.test(path)) return path;
    return path.startsWith("/") ? `${activeHttpBaseUrl}${path}` : `${activeHttpBaseUrl}/${path}`;
  }

  function credentialsMode(): RequestCredentials {
    if (!activeHttpBaseUrl) return "same-origin";
    if (typeof window !== "undefined" && window.location?.origin) {
      try {
        if (new URL(activeHttpBaseUrl).origin === window.location.origin) {
          return "same-origin";
        }
      } catch {
        // Fall through to cross-origin credentialed mode
      }
    }
    return "include";
  }

  function headers(hasJsonBody = false): HeadersInit {
    const h: Record<string, string> = {};
    if (hasJsonBody) h["Content-Type"] = "application/json";
    if (bearerToken) h.Authorization = `Bearer ${bearerToken}`;
    return h;
  }

  function requestRaw(path: string, init?: RequestInit): Promise<Response> {
    const hasBody = init?.body !== undefined;
    return fetch(resolveUrl(path), {
      credentials: credentialsMode(),
      ...init,
      headers: {
        ...headers(hasBody),
        ...(init?.headers ?? {}),
      },
    });
  }

  async function fetchJson<T>(path: string, init?: RequestInit): Promise<T> {
    const res = await requestRaw(path, init);
    const text = await res.text();
    let parsed: unknown = null;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = text;
      }
    }
    if (!res.ok) {
      const rec = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
      const msg =
        (typeof rec?.message === "string" && rec.message) ||
        (typeof rec?.error === "string" && rec.error) ||
        `HTTP ${res.status}`;
      const code =
        typeof rec?.code === "string"
          ? rec.code
          : typeof rec?.error === "string"
            ? rec.error
            : undefined;
      throw new SilanApiError(msg, res.status, code, parsed);
    }
    return parsed as T;
  }

  return {
    setToken,
    setBaseUrl,
    getHttpBaseUrl,
    getWsBaseUrl,
    resolveUrl,
    credentialsMode,
    headers,
    requestRaw,
    fetchJson,
  };
}

export const defaultHttpClient = createHttpClient();

export function requestRaw(path: string, init?: RequestInit): Promise<Response> {
  return defaultHttpClient.requestRaw(path, init);
}

export function fetchJson<T>(path: string, init?: RequestInit): Promise<T> {
  return defaultHttpClient.fetchJson<T>(path, init);
}

export function createAuthApi(http: SilanHttpClient) {
  return {
    setToken(token: string | null): void {
      http.setToken(token);
    },

    getAuthMethods(): Promise<AuthMethodsResponse> {
      return http.fetchJson<AuthMethodsResponse>("/api/auth/methods");
    },

    getAuthSession(): Promise<AuthSessionStatus> {
      return http.fetchJson<AuthSessionStatus>("/api/auth/session");
    },

    loginSession(token: string): Promise<{ authenticated: boolean }> {
      return http.fetchJson("/api/auth/session", {
        method: "POST",
        body: JSON.stringify({ token }),
      });
    },

    logoutSession(): Promise<{ authenticated: boolean }> {
      http.setToken(null);
      return http.fetchJson("/api/auth/session", { method: "DELETE" });
    },

    getHealth(): Promise<DaemonHealthStatus> {
      return http.fetchJson<DaemonHealthStatus>("/api/health");
    },

    createWsTicket(): Promise<WsTicketResponse> {
      return http.fetchJson<WsTicketResponse>("/api/ws/ticket", { method: "POST" });
    },
  };
}
