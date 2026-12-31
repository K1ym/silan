/**
 * Cloudflare Workers entry for Silan Hosted Web (`app.silan.io` & `preview`).
 *
 * Responsibilities:
 * - Serve `/healthz` readiness probe (zero secrets, `no-store`)
 * - Serve `/runtime-config.json` with strictly allowlisted PUBLIC runtime settings
 *   (never exposes secret keys; refuses any non-`pk_live_`/`pk_test_` Clerk key)
 * - Delegate static assets & SPA fallback to Cloudflare Workers Static Assets (`env.ASSETS`)
 *   while reinforcing cache & security headers consistently
 */

export interface WorkerAssetsBinding {
  fetch(request: Request): Promise<Response>;
}

export interface HostedWebWorkerEnv {
  readonly ASSETS?: WorkerAssetsBinding;
  readonly SILAN_WEB_ENV?: string;
  readonly SILAN_RELAY_URL?: string;
  readonly CLERK_PUBLISHABLE_KEY?: string;
  readonly CLERK_ISSUER?: string;
  readonly CLERK_JWT_TEMPLATE?: string;
  readonly SILAN_APP_ORIGIN?: string;
}

export interface HostedWorkerRuntimeConfig {
  readonly hosted: true;
  readonly environment: "production" | "preview";
  readonly relayUrl: string;
  readonly clerkPublishableKey: string | null;
  readonly clerkIssuer: string;
  readonly clerkJwtTemplate: string;
  readonly appOrigin: string;
}

const DEFAULT_RELAY_URL = "https://relay.silan.io";
const DEFAULT_CLERK_ISSUER = "https://clerk.silan.io";
const DEFAULT_CLERK_JWT_TEMPLATE = "silan-relay";
const DEFAULT_APP_ORIGIN = "https://app.silan.io";

const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
};

function normalizePublicHttpsUrl(raw: string | undefined, fallback: string): string {
  const candidate = raw?.trim();
  if (!candidate) return fallback;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== "https:") return fallback;
    if (parsed.username || parsed.password) return fallback;
    return `${parsed.origin}${parsed.pathname === "/" ? "" : parsed.pathname.replace(/\/+$/u, "")}`;
  } catch {
    return fallback;
  }
}

/**
 * Strictly allowlists public Clerk publishable keys (`pk_live_*` or `pk_test_*`)
 * so a misconfigured secret (`sk_*`) can NEVER be reflected on `/runtime-config.json`.
 */
export function sanitizePublicClerkPublishableKey(raw: string | undefined): string | null {
  const candidate = raw?.trim();
  if (!candidate) return null;
  if (!/^pk_(?:live|test)_[A-Za-z0-9+/=_-]{8,256}$/u.test(candidate)) {
    return null;
  }
  return candidate;
}

/**
 * Decodes the Clerk Frontend API host encoded inside a publishable key (`pk_live_<b64>`).
 */
export function deriveClerkIssuerFromPublishableKey(publishableKey: string | null): string | null {
  if (!publishableKey) return null;
  const parts = publishableKey.split("_");
  if (parts.length < 3) return null;
  const encoded = parts.slice(2).join("_");
  try {
    const normalized = encoded.replace(/-/gu, "+").replace(/_/gu, "/");
    const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=");
    const decoded = atob(padded).replace(/\$$/u, "").trim();
    if (!/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/iu.test(decoded) || !decoded.includes(".")) {
      return null;
    }
    return `https://${decoded.toLowerCase()}`;
  } catch {
    return null;
  }
}

export function buildPublicRuntimeConfig(
  env: HostedWebWorkerEnv,
  requestUrl: URL,
): HostedWorkerRuntimeConfig {
  const environment: "production" | "preview" =
    env.SILAN_WEB_ENV?.trim().toLowerCase() === "preview" ? "preview" : "production";
  const clerkPublishableKey = sanitizePublicClerkPublishableKey(env.CLERK_PUBLISHABLE_KEY);
  const derivedIssuer = deriveClerkIssuerFromPublishableKey(clerkPublishableKey);
  const clerkIssuer = normalizePublicHttpsUrl(
    env.CLERK_ISSUER,
    derivedIssuer ?? DEFAULT_CLERK_ISSUER,
  );
  const relayUrl = normalizePublicHttpsUrl(env.SILAN_RELAY_URL, DEFAULT_RELAY_URL);
  const clerkJwtTemplate = env.CLERK_JWT_TEMPLATE?.trim() || DEFAULT_CLERK_JWT_TEMPLATE;
  const appOrigin = normalizePublicHttpsUrl(
    env.SILAN_APP_ORIGIN,
    requestUrl.protocol === "https:" ? requestUrl.origin : DEFAULT_APP_ORIGIN,
  );

  return {
    hosted: true,
    environment,
    relayUrl,
    clerkPublishableKey,
    clerkIssuer,
    clerkJwtTemplate,
    appOrigin,
  };
}

function withSecurityAndCacheHeaders(
  response: Response,
  pathname: string,
  cacheControlOverride?: string,
): Response {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(SECURITY_HEADERS)) {
    if (!headers.has(key)) headers.set(key, value);
  }
  if (cacheControlOverride) {
    headers.set("Cache-Control", cacheControlOverride);
  } else if (pathname.startsWith("/assets/")) {
    headers.set("Cache-Control", "public, max-age=31536000, immutable");
  } else if (!headers.has("Cache-Control")) {
    headers.set("Cache-Control", "no-cache");
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function jsonNoStore(body: unknown, status = 200, method = "GET"): Response {
  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...SECURITY_HEADERS,
  });
  return new Response(method === "HEAD" ? null : `${JSON.stringify(body)}\n`, { status, headers });
}

export async function handleHostedWebRequest(
  request: Request,
  env: HostedWebWorkerEnv,
): Promise<Response> {
  const url = new URL(request.url);
  const method = request.method.toUpperCase();

  if (url.pathname === "/healthz") {
    if (method !== "GET" && method !== "HEAD") {
      return jsonNoStore({ error: "MethodNotAllowed" }, 405, method);
    }
    const cfg = buildPublicRuntimeConfig(env, url);
    return jsonNoStore(
      {
        ok: true,
        service: "silan-hosted-web",
        hosted: true,
        environment: cfg.environment,
        relayUrl: cfg.relayUrl,
        clerkConfigured: cfg.clerkPublishableKey !== null,
      },
      200,
      method,
    );
  }

  if (url.pathname === "/runtime-config.json") {
    if (method !== "GET" && method !== "HEAD") {
      return jsonNoStore({ error: "MethodNotAllowed" }, 405, method);
    }
    return jsonNoStore(buildPublicRuntimeConfig(env, url), 200, method);
  }

  if (!env.ASSETS) {
    return jsonNoStore({ error: "AssetsBindingUnavailable" }, 503, method);
  }

  const assetRes = await env.ASSETS.fetch(request);
  return withSecurityAndCacheHeaders(assetRes, url.pathname);
}

export default {
  fetch(request: Request, env: HostedWebWorkerEnv): Promise<Response> {
    return handleHostedWebRequest(request, env);
  },
};
