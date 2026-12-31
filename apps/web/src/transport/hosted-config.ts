import {
  DEFAULT_CLOUD_APP_ORIGIN,
  DEFAULT_CLOUD_CLERK_ISSUER,
  DEFAULT_CLOUD_RELAY_URL,
} from "@silan/contracts";

export interface HostedRuntimeConfig {
  readonly hosted: boolean;
  readonly environment: "production" | "preview" | "local";
  readonly relayUrl: string;
  readonly clerkPublishableKey: string | null;
  readonly clerkIssuer: string;
  readonly clerkJwtTemplate: string;
  readonly appOrigin: string;
}

export interface HostedRuntimeWindowMarker {
  readonly hosted?: boolean;
  readonly environment?: string;
  readonly relayUrl?: string;
  readonly clerkPublishableKey?: string | null;
  readonly clerkIssuer?: string;
  readonly clerkJwtTemplate?: string;
  readonly appOrigin?: string;
}

declare global {
  interface Window {
    __SILAN_RUNTIME_CONFIG__?: HostedRuntimeWindowMarker;
  }
}

export interface HostedDetectLocationLike {
  readonly hostname: string;
  readonly origin?: string;
  readonly protocol?: string;
}

export interface HostedEnvLike {
  readonly VITE_SILAN_HOSTED?: string;
  readonly VITE_CLERK_PUBLISHABLE_KEY?: string;
  readonly VITE_CLERK_ISSUER?: string;
  readonly VITE_CLERK_JWT_TEMPLATE?: string;
  readonly VITE_SILAN_RELAY_URL?: string;
  readonly VITE_SILAN_APP_ORIGIN?: string;
}

const DEFAULT_CLERK_JWT_TEMPLATE = "silan-relay";
const HOSTED_PREVIEW_HOST_RX = /^silan-app(?:-preview)?(?:\.[a-z0-9-]+)?\.workers\.dev$/i;

function readMetaEnv(): HostedEnvLike {
  try {
    return (import.meta.env ?? {}) as HostedEnvLike;
  } catch {
    return {};
  }
}

function readWindowLocation(): HostedDetectLocationLike | null {
  if (typeof window === "undefined" || !window.location) return null;
  return {
    hostname: window.location.hostname,
    origin: window.location.origin,
    protocol: window.location.protocol,
  };
}

function readWindowMarker(): HostedRuntimeWindowMarker | null {
  if (typeof window === "undefined") return null;
  const marker = window.__SILAN_RUNTIME_CONFIG__;
  return marker && typeof marker === "object" ? marker : null;
}

function isLocalOrLanHostname(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase();
  if (!lower) return true;
  if (lower === "127.0.0.1" || lower === "localhost" || lower === "::1" || lower === "[::1]") {
    return true;
  }
  if (lower.endsWith(".local") || lower.endsWith(".ts.net")) return true;
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(lower)) return true;
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(lower)) return true;
  if (/^172\.(?:1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}$/.test(lower)) return true;
  if (/^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}$/.test(lower)) return true;
  return false;
}

export function sanitizePublicClerkPublishableKey(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  if (!/^pk_(?:live|test)_[A-Za-z0-9+/=_-]{8,256}$/u.test(trimmed)) {
    return null;
  }
  return trimmed;
}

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

function normalizePublicHttpsUrl(raw: string | undefined, fallback: string): string {
  const candidate = raw?.trim();
  if (!candidate) return fallback;
  try {
    const parsed = new URL(candidate);
    const isLoopback =
      parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "::1";
    if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isLoopback)) {
      return fallback;
    }
    if (parsed.username || parsed.password) return fallback;
    return `${parsed.origin}${parsed.pathname === "/" ? "" : parsed.pathname.replace(/\/+$/u, "")}`;
  } catch {
    return fallback;
  }
}

function parseExplicitHostedFlag(raw: string | undefined): boolean | null {
  const normalized = raw?.trim().toLowerCase();
  if (normalized === "1" || normalized === "true") return true;
  if (normalized === "0" || normalized === "false") return false;
  return null;
}

export function isHostedHostname(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase();
  if (!lower || isLocalOrLanHostname(lower)) return false;
  const defaultHostedHost = new URL(DEFAULT_CLOUD_APP_ORIGIN).hostname.toLowerCase();
  return lower === defaultHostedHost || HOSTED_PREVIEW_HOST_RX.test(lower);
}

/**
 * Synchronous, zero-I/O hosted-mode detector.
 * Guarantees local daemon (`127.0.0.1`, `localhost`, LAN, and single-device tunnel origins)
 * NEVER accidentally activate hosted Clerk/Relay mode.
 */
export function isHostedModeSync(options: {
  readonly location?: HostedDetectLocationLike | null;
  readonly env?: HostedEnvLike;
  readonly runtimeMarker?: HostedRuntimeWindowMarker | null;
} = {}): boolean {
  const env = options.env ?? readMetaEnv();
  const explicit = parseExplicitHostedFlag(env.VITE_SILAN_HOSTED);
  if (explicit !== null) return explicit;

  const marker = options.runtimeMarker !== undefined ? options.runtimeMarker : readWindowMarker();
  if (typeof marker?.hosted === "boolean") return marker.hosted;

  const loc = options.location !== undefined ? options.location : readWindowLocation();
  if (!loc) return false;
  return isHostedHostname(loc.hostname);
}

export function resolveHostedRuntimeConfigSync(options: {
  readonly location?: HostedDetectLocationLike | null;
  readonly env?: HostedEnvLike;
  readonly runtimeMarker?: HostedRuntimeWindowMarker | null;
} = {}): HostedRuntimeConfig {
  const env = options.env ?? readMetaEnv();
  const marker = options.runtimeMarker !== undefined ? options.runtimeMarker : readWindowMarker();
  const loc = options.location !== undefined ? options.location : readWindowLocation();
  const hosted = isHostedModeSync({ location: loc, env, runtimeMarker: marker });

  const clerkPublishableKey = sanitizePublicClerkPublishableKey(
    marker?.clerkPublishableKey ?? env.VITE_CLERK_PUBLISHABLE_KEY,
  );
  const derivedIssuer = deriveClerkIssuerFromPublishableKey(clerkPublishableKey);
  const clerkIssuer = normalizePublicHttpsUrl(
    marker?.clerkIssuer ?? env.VITE_CLERK_ISSUER,
    derivedIssuer ?? DEFAULT_CLOUD_CLERK_ISSUER,
  );
  const relayUrl = normalizePublicHttpsUrl(
    marker?.relayUrl ?? env.VITE_SILAN_RELAY_URL,
    DEFAULT_CLOUD_RELAY_URL,
  );
  const clerkJwtTemplate =
    marker?.clerkJwtTemplate?.trim() ||
    env.VITE_CLERK_JWT_TEMPLATE?.trim() ||
    DEFAULT_CLERK_JWT_TEMPLATE;
  const appOrigin = normalizePublicHttpsUrl(
    marker?.appOrigin ?? env.VITE_SILAN_APP_ORIGIN ?? loc?.origin,
    DEFAULT_CLOUD_APP_ORIGIN,
  );

  let environment: HostedRuntimeConfig["environment"] = "local";
  if (hosted) {
    if (marker?.environment === "preview" || (loc?.hostname && HOSTED_PREVIEW_HOST_RX.test(loc.hostname))) {
      environment = "preview";
    } else {
      environment = "production";
    }
  }

  return {
    hosted,
    environment,
    relayUrl,
    clerkPublishableKey,
    clerkIssuer,
    clerkJwtTemplate,
    appOrigin,
  };
}

/**
 * Resolves hosted runtime config, querying same-origin `/runtime-config.json` ONLY when
 * already in hosted mode. In local-first mode this performs ZERO network requests.
 */
export async function loadHostedRuntimeConfig(options: {
  readonly location?: HostedDetectLocationLike | null;
  readonly env?: HostedEnvLike;
  readonly runtimeMarker?: HostedRuntimeWindowMarker | null;
  readonly fetchFn?: typeof globalThis.fetch;
} = {}): Promise<HostedRuntimeConfig> {
  const base = resolveHostedRuntimeConfigSync(options);
  if (!base.hosted) return base;

  const fetchFn = options.fetchFn ?? (typeof globalThis.fetch === "function" ? globalThis.fetch : null);
  if (!fetchFn) return base;

  try {
    const res = await fetchFn("/runtime-config.json", {
      method: "GET",
      credentials: "same-origin",
      headers: { Accept: "application/json" },
    });
    if (!res.ok) return base;
    const contentType = (res.headers.get("content-type") ?? "").toLowerCase();
    if (!contentType.includes("application/json")) return base;
    const parsed = (await res.json()) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") return base;

    const remotePk = sanitizePublicClerkPublishableKey(
      typeof parsed.clerkPublishableKey === "string" ? parsed.clerkPublishableKey : null,
    );
    const clerkPublishableKey = remotePk ?? base.clerkPublishableKey;
    const derivedIssuer = deriveClerkIssuerFromPublishableKey(clerkPublishableKey);

    return {
      hosted: true,
      environment: parsed.environment === "preview" ? "preview" : base.environment,
      relayUrl: normalizePublicHttpsUrl(
        typeof parsed.relayUrl === "string" ? parsed.relayUrl : undefined,
        base.relayUrl,
      ),
      clerkPublishableKey,
      clerkIssuer: normalizePublicHttpsUrl(
        typeof parsed.clerkIssuer === "string" ? parsed.clerkIssuer : undefined,
        derivedIssuer ?? base.clerkIssuer,
      ),
      clerkJwtTemplate:
        typeof parsed.clerkJwtTemplate === "string" && parsed.clerkJwtTemplate.trim().length > 0
          ? parsed.clerkJwtTemplate.trim()
          : base.clerkJwtTemplate,
      appOrigin: normalizePublicHttpsUrl(
        typeof parsed.appOrigin === "string" ? parsed.appOrigin : undefined,
        base.appOrigin,
      ),
    };
  } catch {
    return base;
  }
}
