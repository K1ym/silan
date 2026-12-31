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

export interface SilanHttpClient {
  setToken(token: string | null): void;
  headers(hasJsonBody?: boolean): HeadersInit;
  requestRaw(path: string, init?: RequestInit): Promise<Response>;
  fetchJson<T>(path: string, init?: RequestInit): Promise<T>;
}

export function createHttpClient(): SilanHttpClient {
  let bearerToken: string | null = null;

  function setToken(token: string | null): void {
    bearerToken = token && token.trim().length > 0 ? token.trim() : null;
  }

  function headers(hasJsonBody = false): HeadersInit {
    const h: Record<string, string> = {};
    if (hasJsonBody) h["Content-Type"] = "application/json";
    if (bearerToken) h.Authorization = `Bearer ${bearerToken}`;
    return h;
  }

  function requestRaw(path: string, init?: RequestInit): Promise<Response> {
    const hasBody = init?.body !== undefined;
    return fetch(path, {
      credentials: "same-origin",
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

  return { setToken, headers, requestRaw, fetchJson };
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
