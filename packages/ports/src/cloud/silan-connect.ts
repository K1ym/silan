import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  DEFAULT_CLOUD_CLERK_ISSUER,
  DEFAULT_CLOUD_RELAY_URL,
  type CloudConnectEnvironmentSummary,
  type CloudConnectManagedEndpoint,
  type CloudConnectProbeResponse,
  type CloudConnectProviderKind,
  type CloudConnectTunnelState,
} from "../../../contracts/src/index.ts";
import {
  atomicWriteSecretFile,
  secureDeleteFile,
  zeroBuffer,
} from "../../../secrets/src/index.ts";

export const RELAY_LINK_PROOF_TYP = "t3-env-link+jwt";
export const RELAY_HEALTH_REQUEST_TYP = "t3-cloud-health+jwt";
export const RELAY_HEALTH_RESPONSE_TYP = "t3-env-health+jwt";
export const RELAY_MINT_REQUEST_TYP = "t3-cloud-mint+jwt";
export const RELAY_MINT_RESPONSE_TYP = "t3-env-mint+jwt";
export const RELAY_MANAGED_TUNNEL_RECOVERY_TYP = "t3-env-managed-tunnel-recovery+jwt";

export type CloudConnectFetch = typeof globalThis.fetch;

export interface RelayEnvironmentDescriptor {
  readonly environmentId: string;
  readonly label: string;
  readonly platform: {
    readonly os: "darwin" | "linux" | "windows" | "unknown";
    readonly arch: "arm64" | "x64" | "other";
    readonly machine?: "server" | "cloud" | "linux" | "desktop" | "laptop" | "mac-mini" | "mac-studio";
  };
  readonly serverVersion: string;
  readonly orchestrationProtocolVersion: number;
  readonly capabilities: {
    readonly repositoryIdentity: boolean;
    readonly connectionProbe: boolean;
    readonly accessTokenRenewal: boolean;
    readonly attachmentUploads: boolean;
  };
}

export interface RelayManagedEndpointRuntime {
  readonly providerKind: CloudConnectProviderKind;
  readonly connectorToken: string;
  readonly tunnelId: string | null;
  readonly tunnelName: string | null;
}

export interface RelayLinkResult {
  readonly ok: boolean;
  readonly cloudUserId: string;
  readonly environmentId: string;
  readonly endpoint: CloudConnectManagedEndpoint;
  readonly endpointRuntime: RelayManagedEndpointRuntime | null;
  readonly relayIssuer: string;
  readonly environmentCredential: string;
  readonly cloudMintPublicKey: string;
}

export interface ClerkOidcDiscovery {
  readonly issuer: string;
  readonly authorizationEndpoint: string;
  readonly tokenEndpoint: string;
  readonly deviceAuthorizationEndpoint: string | null;
  readonly jwksUri: string;
}

export interface ClerkDeviceAuthStartResult {
  readonly deviceCode: string;
  readonly userCode: string;
  readonly verificationUri: string;
  readonly verificationUriComplete: string | null;
  readonly expiresIn: number;
  readonly interval: number;
}

export type ClerkDeviceAuthPollResult =
  | { readonly status: "pending" }
  | { readonly status: "slow_down" }
  | { readonly status: "expired"; readonly error: string }
  | { readonly status: "denied"; readonly error: string }
  | { readonly status: "authorized"; readonly accessToken: string; readonly idToken: string | null };

export class CloudConnectError extends Error {
  readonly code: string;
  readonly status?: number;
  constructor(code: string, message: string, status?: number) {
    super(message);
    this.name = "CloudConnectError";
    this.code = code;
    this.status = status;
  }
}

export function normalizeBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/u, "");
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new CloudConnectError("invalid_url", `Invalid URL: '${raw}'`);
  }
  const isLoopback =
    parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "::1";
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isLoopback)) {
    throw new CloudConnectError(
      "insecure_url",
      `Cloud Connect URL must use https:// (got '${parsed.protocol}//${parsed.host}')`,
    );
  }
  if (parsed.username || parsed.password) {
    throw new CloudConnectError("invalid_url", "Cloud Connect URL must not embed credentials");
  }
  return `${parsed.origin}${parsed.pathname === "/" ? "" : parsed.pathname.replace(/\/+$/u, "")}`;
}

export function normalizePem(value: string): string {
  return value.replace(/\\n/gu, "\n").trim();
}

export function generateEnvironmentEd25519KeyPair(): {
  readonly publicKeyPem: string;
  readonly privateKeyPem: string;
} {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  return {
    publicKeyPem: publicKey.export({ format: "pem", type: "spki" }).toString(),
    privateKeyPem: privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
  };
}

function b64uEncode(buf: Buffer | string): string {
  const raw = typeof buf === "string" ? Buffer.from(buf, "utf8") : buf;
  return raw.toString("base64url");
}

function b64uDecodeJson(segment: string): Record<string, unknown> {
  if (!/^[A-Za-z0-9_-]+$/u.test(segment)) {
    throw new CloudConnectError("invalid_jwt", "Malformed base64url segment");
  }
  const raw = Buffer.from(segment, "base64url").toString("utf8");
  const parsed = JSON.parse(raw) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new CloudConnectError("invalid_jwt", "JWT segment must decode to a JSON object");
  }
  return parsed as Record<string, unknown>;
}

/**
 * Signs an RFC 8037 EdDSA compact JWT compatible with live `relay.silan.io`.
 */
export function signRelayEdDsaJwt(params: {
  readonly privateKeyPem: string;
  readonly typ: string;
  readonly payload: Readonly<Record<string, unknown>>;
}): string {
  const key = crypto.createPrivateKey(normalizePem(params.privateKeyPem));
  if (key.asymmetricKeyType !== "ed25519") {
    throw new CloudConnectError("invalid_key", "Relay signing key must be Ed25519");
  }
  const headerB64 = b64uEncode(JSON.stringify({ alg: "EdDSA", typ: params.typ }));
  const payloadB64 = b64uEncode(JSON.stringify(params.payload));
  const signingInput = `${headerB64}.${payloadB64}`;
  const sig = crypto.sign(null, Buffer.from(signingInput, "utf8"), key);
  return `${signingInput}.${b64uEncode(sig)}`;
}

/**
 * Verifies an RFC 8037 EdDSA compact JWT against a pinned SPKI public key,
 * strict typ/iss/aud claims, bounded clock tolerance, and optional jti replay cache.
 */
export function verifyRelayEdDsaJwt(params: {
  readonly token: string;
  readonly publicKeyPem: string;
  readonly expectedTyp: string;
  readonly expectedIssuer: string;
  readonly expectedAudience: string;
  readonly nowMs?: number;
  readonly maxAgeSec?: number;
  readonly clockSkewSec?: number;
  readonly replayCache?: JtiReplayGuard;
}): Record<string, unknown> {
  const parts = params.token.trim().split(".");
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
    throw new CloudConnectError("invalid_jwt", "JWT must have 3 compact segments", 401);
  }
  const [headerB64, payloadB64, sigB64] = parts;
  let header: Record<string, unknown>;
  let payload: Record<string, unknown>;
  try {
    header = b64uDecodeJson(headerB64);
    payload = b64uDecodeJson(payloadB64);
  } catch (err) {
    throw new CloudConnectError(
      "invalid_jwt",
      err instanceof Error ? err.message : "Unable to parse JWT JSON",
      401,
    );
  }
  if (header.alg !== "EdDSA") {
    throw new CloudConnectError("invalid_jwt_alg", `Unsupported JWT alg '${String(header.alg)}'`, 401);
  }
  if (header.typ !== params.expectedTyp) {
    throw new CloudConnectError(
      "invalid_jwt_typ",
      `Unexpected JWT typ '${String(header.typ)}' (expected '${params.expectedTyp}')`,
      401,
    );
  }
  let publicKey: crypto.KeyObject;
  try {
    publicKey = crypto.createPublicKey(normalizePem(params.publicKeyPem));
  } catch {
    throw new CloudConnectError("invalid_public_key", "Unable to parse relay public key", 500);
  }
  if (publicKey.asymmetricKeyType !== "ed25519") {
    throw new CloudConnectError("invalid_public_key", "Relay verification key must be Ed25519", 500);
  }
  const sigBuf = Buffer.from(sigB64, "base64url");
  const verified = crypto.verify(
    null,
    Buffer.from(`${headerB64}.${payloadB64}`, "utf8"),
    publicKey,
    sigBuf,
  );
  if (!verified) {
    throw new CloudConnectError("invalid_signature", "Relay JWT signature verification failed", 401);
  }

  const nowSec = Math.floor((params.nowMs ?? Date.now()) / 1000);
  const skew = params.clockSkewSec ?? 60;
  const maxAge = params.maxAgeSec ?? 300;
  const iss = typeof payload.iss === "string" ? payload.iss.replace(/\/+$/u, "") : "";
  const aud = typeof payload.aud === "string" ? payload.aud : "";
  const jti = typeof payload.jti === "string" ? payload.jti.trim() : "";
  const iat = typeof payload.iat === "number" && Number.isInteger(payload.iat) ? payload.iat : NaN;
  const exp = typeof payload.exp === "number" && Number.isInteger(payload.exp) ? payload.exp : NaN;

  if (iss !== params.expectedIssuer.replace(/\/+$/u, "")) {
    throw new CloudConnectError("invalid_issuer", `JWT issuer mismatch: '${iss}'`, 401);
  }
  if (aud !== params.expectedAudience) {
    throw new CloudConnectError("invalid_audience", `JWT audience mismatch: '${aud}'`, 401);
  }
  if (!jti) {
    throw new CloudConnectError("missing_jti", "JWT missing jti claim", 401);
  }
  if (!Number.isFinite(iat) || !Number.isFinite(exp)) {
    throw new CloudConnectError("invalid_timestamps", "JWT missing integer iat/exp claims", 401);
  }
  if (nowSec >= exp + skew) {
    throw new CloudConnectError("token_expired", "Relay JWT expired", 401);
  }
  if (iat > nowSec + skew) {
    throw new CloudConnectError("token_not_yet_valid", "Relay JWT iat is in the future", 401);
  }
  if (nowSec - iat > maxAge + skew) {
    throw new CloudConnectError("token_too_old", "Relay JWT exceeded max token age", 401);
  }
  if (params.replayCache && !params.replayCache.consume(jti, (exp + skew) * 1000, params.nowMs)) {
    throw new CloudConnectError("replayed_jti", "Relay JWT jti was already consumed", 401);
  }
  return payload;
}

/** Bounded RAM replay guard for inbound relay JWT `jti` values. */
export class JtiReplayGuard {
  private readonly seen = new Map<string, number>();
  private readonly maxEntries: number;
  constructor(maxEntries = 1024) {
    this.maxEntries = maxEntries;
  }
  consume(jti: string, expiresAtMs: number, nowMs = Date.now()): boolean {
    for (const [k, exp] of this.seen) {
      if (nowMs >= exp) this.seen.delete(k);
    }
    if (this.seen.has(jti)) return false;
    while (this.seen.size >= this.maxEntries) {
      const oldest = this.seen.keys().next().value;
      if (oldest === undefined) break;
      this.seen.delete(oldest);
    }
    this.seen.set(jti, expiresAtMs);
    return true;
  }
  clear(): void {
    this.seen.clear();
  }
}

export function buildEnvironmentDescriptor(params: {
  readonly environmentId: string;
  readonly label: string;
  readonly serverVersion: string;
}): RelayEnvironmentDescriptor {
  const rawPlatform = process.platform;
  const osKind =
    rawPlatform === "darwin"
      ? "darwin"
      : rawPlatform === "linux"
        ? "linux"
        : rawPlatform === "win32"
          ? "windows"
          : "unknown";
  const archKind =
    process.arch === "arm64" ? "arm64" : process.arch === "x64" ? "x64" : "other";
  return {
    environmentId: params.environmentId,
    label: params.label,
    platform: {
      os: osKind,
      arch: archKind,
      machine: osKind === "linux" ? "linux" : osKind === "darwin" ? "laptop" : "desktop",
    },
    serverVersion: params.serverVersion,
    orchestrationProtocolVersion: 2,
    capabilities: {
      repositoryIdentity: false,
      connectionProbe: true,
      accessTokenRenewal: false,
      attachmentUploads: true,
    },
  };
}

function isExecutableFile(candidate: string): boolean {
  try {
    const st = fs.statSync(candidate);
    if (!st.isFile()) return false;
    fs.accessSync(candidate, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Safely discovers a local `cloudflared` executable without spawning a shell.
 */
export function resolveCloudflaredBinary(explicitPath?: string): string | null {
  const candidates: string[] = [];
  if (explicitPath && explicitPath.trim().length > 0) {
    candidates.push(explicitPath.trim());
  }
  const envBin = process.env.SILAN_CLOUDFLARED_BIN?.trim();
  if (envBin) candidates.push(envBin);

  candidates.push("/usr/local/bin/cloudflared", "/usr/bin/cloudflared", "/opt/homebrew/bin/cloudflared");

  const home = os.homedir();
  for (const toolsRoot of [
    path.join(home, ".silan", "tools", "cloudflared"),
    path.join(home, ".t3", "tools", "cloudflared"),
  ]) {
    try {
      if (fs.existsSync(toolsRoot) && fs.statSync(toolsRoot).isDirectory()) {
        const versions = fs.readdirSync(toolsRoot).sort().reverse();
        for (const ver of versions) {
          const archDir = `${process.platform}-${process.arch}`;
          candidates.push(path.join(toolsRoot, ver, archDir, "cloudflared"));
          candidates.push(path.join(toolsRoot, ver, "cloudflared"));
        }
      }
    } catch {
      // Ignore inaccessible directories
    }
  }

  const pathEnv = process.env.PATH ?? "";
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue;
    candidates.push(path.join(dir, process.platform === "win32" ? "cloudflared.exe" : "cloudflared"));
  }

  for (const c of candidates) {
    if (isExecutableFile(c)) return c;
  }
  return null;
}

async function fetchJsonWithTimeout<T>(
  fetchFn: CloudConnectFetch,
  url: string,
  init: RequestInit & { timeoutMs?: number } = {},
): Promise<{ readonly status: number; readonly ok: boolean; readonly data: T | null; readonly text: string }> {
  const timeoutMs = init.timeoutMs ?? 10_000;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetchFn(url, { ...init, signal: ac.signal });
    const text = await res.text();
    let data: T | null = null;
    if (text) {
      try {
        data = JSON.parse(text) as T;
      } catch {
        data = null;
      }
    }
    return { status: res.status, ok: res.ok, data, text };
  } finally {
    clearTimeout(timer);
  }
}

export async function discoverClerkOidc(
  clerkIssuer = DEFAULT_CLOUD_CLERK_ISSUER,
  fetchFn: CloudConnectFetch = globalThis.fetch,
): Promise<ClerkOidcDiscovery> {
  const base = normalizeBaseUrl(clerkIssuer);
  const res = await fetchJsonWithTimeout<Record<string, unknown>>(
    fetchFn,
    `${base}/.well-known/openid-configuration`,
    { method: "GET" },
  );
  if (!res.ok || !res.data) {
    throw new CloudConnectError(
      "clerk_discovery_failed",
      `Clerk OIDC discovery failed (${res.status})`,
      res.status,
    );
  }
  const issuer = typeof res.data.issuer === "string" ? res.data.issuer : base;
  const authorizationEndpoint =
    typeof res.data.authorization_endpoint === "string" ? res.data.authorization_endpoint : `${base}/oauth/authorize`;
  const tokenEndpoint =
    typeof res.data.token_endpoint === "string" ? res.data.token_endpoint : `${base}/oauth/token`;
  const deviceAuthorizationEndpoint =
    typeof res.data.device_authorization_endpoint === "string"
      ? res.data.device_authorization_endpoint
      : null;
  const jwksUri =
    typeof res.data.jwks_uri === "string" ? res.data.jwks_uri : `${base}/.well-known/jwks.json`;
  return { issuer, authorizationEndpoint, tokenEndpoint, deviceAuthorizationEndpoint, jwksUri };
}

export async function startClerkDeviceAuthorization(params: {
  readonly clerkIssuer?: string;
  readonly clientId: string;
  readonly scope?: string;
  readonly fetchFn?: CloudConnectFetch;
}): Promise<ClerkDeviceAuthStartResult> {
  const fetchFn = params.fetchFn ?? globalThis.fetch;
  const discovery = await discoverClerkOidc(params.clerkIssuer ?? DEFAULT_CLOUD_CLERK_ISSUER, fetchFn);
  const endpoint = discovery.deviceAuthorizationEndpoint;
  if (!endpoint) {
    throw new CloudConnectError(
      "device_flow_unsupported",
      "Clerk issuer does not advertise a device_authorization_endpoint",
      400,
    );
  }
  const form = new URLSearchParams({
    client_id: params.clientId.trim(),
    scope: (params.scope ?? "openid profile email offline_access").trim(),
  });
  const res = await fetchJsonWithTimeout<Record<string, unknown>>(fetchFn, endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: form.toString(),
  });
  if (!res.ok || !res.data) {
    const errMsg =
      (typeof res.data?.error_description === "string" && res.data.error_description) ||
      (typeof res.data?.error === "string" && res.data.error) ||
      `HTTP ${res.status}`;
    throw new CloudConnectError("device_auth_start_failed", `Clerk device authorization failed: ${errMsg}`, res.status);
  }
  const deviceCode = typeof res.data.device_code === "string" ? res.data.device_code : "";
  const userCode = typeof res.data.user_code === "string" ? res.data.user_code : "";
  const verificationUri = typeof res.data.verification_uri === "string" ? res.data.verification_uri : "";
  const verificationUriComplete =
    typeof res.data.verification_uri_complete === "string" ? res.data.verification_uri_complete : null;
  const expiresIn = typeof res.data.expires_in === "number" && res.data.expires_in > 0 ? Math.floor(res.data.expires_in) : 600;
  const interval = typeof res.data.interval === "number" && res.data.interval > 0 ? Math.floor(res.data.interval) : 5;
  if (!deviceCode || !userCode || !verificationUri) {
    throw new CloudConnectError("device_auth_invalid_response", "Clerk device authorization response missing required fields", 502);
  }
  return { deviceCode, userCode, verificationUri, verificationUriComplete, expiresIn, interval };
}

export async function pollClerkDeviceToken(params: {
  readonly clerkIssuer?: string;
  readonly clientId: string;
  readonly deviceCode: string;
  readonly fetchFn?: CloudConnectFetch;
}): Promise<ClerkDeviceAuthPollResult> {
  const fetchFn = params.fetchFn ?? globalThis.fetch;
  const discovery = await discoverClerkOidc(params.clerkIssuer ?? DEFAULT_CLOUD_CLERK_ISSUER, fetchFn);
  const form = new URLSearchParams({
    grant_type: "urn:ietf:params:oauth:grant-type:device_code",
    client_id: params.clientId.trim(),
    device_code: params.deviceCode.trim(),
  });
  const res = await fetchJsonWithTimeout<Record<string, unknown>>(fetchFn, discovery.tokenEndpoint, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: form.toString(),
  });
  if (res.ok && res.data) {
    const accessToken = typeof res.data.access_token === "string" ? res.data.access_token : "";
    const idToken = typeof res.data.id_token === "string" ? res.data.id_token : null;
    if (!accessToken) {
      throw new CloudConnectError("device_token_invalid", "Clerk token response missing access_token", 502);
    }
    return { status: "authorized", accessToken, idToken };
  }
  const code = typeof res.data?.error === "string" ? res.data.error : "";
  const desc = typeof res.data?.error_description === "string" ? res.data.error_description : code || `HTTP ${res.status}`;
  if (code === "authorization_pending") return { status: "pending" };
  if (code === "slow_down") return { status: "slow_down" };
  if (code === "expired_token") return { status: "expired", error: desc };
  if (code === "access_denied") return { status: "denied", error: desc };
  throw new CloudConnectError("device_token_poll_failed", `Clerk token poll failed: ${desc}`, res.status);
}

/**
 * Live reachability probe across Cloudflare Relay (`relay.silan.io`), Clerk (`clerk.silan.io`),
 * and local `cloudflared` tunnel binary. Zero mutations, zero secrets.
 */
export async function probeCloudConnectConnectivity(params: {
  readonly relayUrl?: string;
  readonly clerkIssuer?: string;
  readonly cloudflaredBin?: string;
  readonly fetchFn?: CloudConnectFetch;
  readonly nowMs?: () => number;
} = {}): Promise<CloudConnectProbeResponse> {
  const fetchFn = params.fetchFn ?? globalThis.fetch;
  const nowMs = params.nowMs ?? (() => Date.now());
  const startedAt = nowMs();
  const relayUrl = normalizeBaseUrl(params.relayUrl ?? DEFAULT_CLOUD_RELAY_URL);
  const clerkIssuer = normalizeBaseUrl(params.clerkIssuer ?? DEFAULT_CLOUD_CLERK_ISSUER);
  const errors: string[] = [];

  let relayHealthy = false;
  let relayOpenApiReachable = false;
  let clerkOidcReachable = false;
  let clerkJwksReachable = false;

  const [healthRes, openapiRes, oidcRes, jwksRes] = await Promise.allSettled([
    fetchJsonWithTimeout<Record<string, unknown>>(fetchFn, `${relayUrl}/health`, { method: "GET", timeoutMs: 8000 }),
    fetchJsonWithTimeout<Record<string, unknown>>(fetchFn, `${relayUrl}/openapi.json`, { method: "GET", timeoutMs: 8000 }),
    fetchJsonWithTimeout<Record<string, unknown>>(fetchFn, `${clerkIssuer}/.well-known/openid-configuration`, { method: "GET", timeoutMs: 8000 }),
    fetchJsonWithTimeout<Record<string, unknown>>(fetchFn, `${clerkIssuer}/.well-known/jwks.json`, { method: "GET", timeoutMs: 8000 }),
  ]);

  if (healthRes.status === "fulfilled" && healthRes.value.ok && healthRes.value.data?.ok === true) {
    relayHealthy = true;
  } else {
    errors.push(
      `Relay /health unavailable: ${healthRes.status === "rejected" ? String(healthRes.reason) : `HTTP ${healthRes.value.status}`}`,
    );
  }
  if (openapiRes.status === "fulfilled" && openapiRes.value.ok && openapiRes.value.data?.paths) {
    relayOpenApiReachable = true;
  } else {
    errors.push(
      `Relay /openapi.json unavailable: ${openapiRes.status === "rejected" ? String(openapiRes.reason) : `HTTP ${openapiRes.value.status}`}`,
    );
  }
  if (oidcRes.status === "fulfilled" && oidcRes.value.ok && typeof oidcRes.value.data?.issuer === "string") {
    clerkOidcReachable = true;
  } else {
    errors.push(
      `Clerk OIDC discovery unavailable: ${oidcRes.status === "rejected" ? String(oidcRes.reason) : `HTTP ${oidcRes.value.status}`}`,
    );
  }
  if (jwksRes.status === "fulfilled" && jwksRes.value.ok && Array.isArray(jwksRes.value.data?.keys)) {
    clerkJwksReachable = true;
  } else {
    errors.push(
      `Clerk JWKS unavailable: ${jwksRes.status === "rejected" ? String(jwksRes.reason) : `HTTP ${jwksRes.value.status}`}`,
    );
  }

  const tunnelBinaryPath = resolveCloudflaredBinary(params.cloudflaredBin);
  const checkedAtMs = nowMs();
  const latencyMs = Math.max(0, checkedAtMs - startedAt);
  return {
    ok: relayHealthy && clerkOidcReachable && clerkJwksReachable,
    relayUrl,
    relayHealthy,
    relayOpenApiReachable,
    clerkIssuer,
    clerkOidcReachable,
    clerkJwksReachable,
    tunnelBinaryFound: tunnelBinaryPath !== null,
    tunnelBinaryPath,
    latencyMs,
    checkedAtMs,
    errors,
  };
}

/**
 * Clean-room HTTP client for the live Cloudflare Workers control plane (`https://relay.silan.io`).
 */
export class RelayControlPlaneClient {
  readonly relayUrl: string;
  private readonly fetchFn: CloudConnectFetch;

  constructor(relayUrl = DEFAULT_CLOUD_RELAY_URL, fetchFn: CloudConnectFetch = globalThis.fetch) {
    this.relayUrl = normalizeBaseUrl(relayUrl);
    this.fetchFn = fetchFn;
  }

  async createLinkChallenge(
    clerkToken: string,
    opts: {
      readonly notificationsEnabled: boolean;
      readonly liveActivitiesEnabled: boolean;
      readonly managedTunnelsEnabled: boolean;
    },
  ): Promise<{ readonly challenge: string; readonly expiresAt: string }> {
    const res = await fetchJsonWithTimeout<Record<string, unknown>>(
      this.fetchFn,
      `${this.relayUrl}/v1/client/environment-link-challenges`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${clerkToken.trim()}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          notificationsEnabled: opts.notificationsEnabled,
          liveActivitiesEnabled: opts.liveActivitiesEnabled,
          managedTunnelsEnabled: opts.managedTunnelsEnabled,
        }),
      },
    );
    if (!res.ok || !res.data || typeof res.data.challenge !== "string" || typeof res.data.expiresAt !== "string") {
      throw new CloudConnectError(
        "relay_challenge_failed",
        `Relay link challenge failed (${res.status}): ${res.text.slice(0, 240)}`,
        res.status,
      );
    }
    return { challenge: res.data.challenge, expiresAt: res.data.expiresAt };
  }

  async linkEnvironment(
    clerkToken: string,
    body: {
      readonly proof: string;
      readonly notificationsEnabled: boolean;
      readonly liveActivitiesEnabled: boolean;
      readonly managedTunnelsEnabled: boolean;
      readonly deviceId?: string;
    },
  ): Promise<RelayLinkResult> {
    const payload: Record<string, unknown> = {
      proof: body.proof,
      notificationsEnabled: body.notificationsEnabled,
      liveActivitiesEnabled: body.liveActivitiesEnabled,
      managedTunnelsEnabled: body.managedTunnelsEnabled,
      ...(body.deviceId ? { deviceId: body.deviceId } : {}),
    };
    const res = await fetchJsonWithTimeout<Record<string, unknown>>(
      this.fetchFn,
      `${this.relayUrl}/v1/client/environment-links`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${clerkToken.trim()}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify(payload),
      },
    );
    if (!res.ok || !res.data) {
      throw new CloudConnectError(
        "relay_link_failed",
        `Relay environment link failed (${res.status}): ${res.text.slice(0, 240)}`,
        res.status,
      );
    }
    const ep = res.data.endpoint as Record<string, unknown> | undefined;
    const rt = res.data.endpointRuntime as Record<string, unknown> | null | undefined;
    if (
      res.data.ok !== true ||
      typeof res.data.cloudUserId !== "string" ||
      typeof res.data.environmentId !== "string" ||
      typeof res.data.relayIssuer !== "string" ||
      typeof res.data.environmentCredential !== "string" ||
      typeof res.data.cloudMintPublicKey !== "string" ||
      !ep ||
      typeof ep.httpBaseUrl !== "string" ||
      typeof ep.wsBaseUrl !== "string" ||
      typeof ep.providerKind !== "string"
    ) {
      throw new CloudConnectError("relay_link_invalid_response", "Relay link response missing required fields", 502);
    }
    return {
      ok: true,
      cloudUserId: res.data.cloudUserId,
      environmentId: res.data.environmentId,
      endpoint: {
        httpBaseUrl: ep.httpBaseUrl,
        wsBaseUrl: ep.wsBaseUrl,
        providerKind: ep.providerKind as CloudConnectProviderKind,
      },
      endpointRuntime:
        rt && typeof rt.connectorToken === "string" && typeof rt.providerKind === "string"
          ? {
              providerKind: rt.providerKind as CloudConnectProviderKind,
              connectorToken: rt.connectorToken,
              tunnelId: typeof rt.tunnelId === "string" ? rt.tunnelId : null,
              tunnelName: typeof rt.tunnelName === "string" ? rt.tunnelName : null,
            }
          : null,
      relayIssuer: res.data.relayIssuer,
      environmentCredential: res.data.environmentCredential,
      cloudMintPublicKey: res.data.cloudMintPublicKey,
    };
  }

  async listEnvironments(clerkToken: string): Promise<CloudConnectEnvironmentSummary[]> {
    const res = await fetchJsonWithTimeout<Record<string, unknown>>(
      this.fetchFn,
      `${this.relayUrl}/v1/environments`,
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${clerkToken.trim()}`,
          Accept: "application/json",
        },
      },
    );
    if (!res.ok || !res.data || !Array.isArray(res.data.environments)) {
      throw new CloudConnectError(
        "relay_list_failed",
        `Relay list environments failed (${res.status}): ${res.text.slice(0, 240)}`,
        res.status,
      );
    }
    return res.data.environments
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
      .map((item) => {
        const ep = (item.endpoint ?? {}) as Record<string, unknown>;
        return {
          environmentId: String(item.environmentId ?? ""),
          label: String(item.label ?? ""),
          endpoint: {
            httpBaseUrl: String(ep.httpBaseUrl ?? ""),
            wsBaseUrl: String(ep.wsBaseUrl ?? ""),
            providerKind: (String(ep.providerKind ?? "manual") as CloudConnectProviderKind),
          },
          linkedAt: String(item.linkedAt ?? ""),
        };
      })
      .filter((e) => e.environmentId.length > 0 && e.endpoint.httpBaseUrl.length > 0);
  }

  async unlinkEnvironment(clerkToken: string, environmentId: string): Promise<boolean> {
    const res = await fetchJsonWithTimeout<Record<string, unknown>>(
      this.fetchFn,
      `${this.relayUrl}/v1/client/environment-links/${encodeURIComponent(environmentId)}`,
      {
        method: "DELETE",
        headers: {
          Authorization: `Bearer ${clerkToken.trim()}`,
          Accept: "application/json",
        },
      },
    );
    if (!res.ok) {
      throw new CloudConnectError(
        "relay_unlink_failed",
        `Relay unlink failed (${res.status}): ${res.text.slice(0, 240)}`,
        res.status,
      );
    }
    return res.data?.ok === true;
  }

  async recoverManagedTunnel(params: {
    readonly environmentId: string;
    readonly environmentCredential: string;
    readonly cloudUserId: string;
    readonly origin: { readonly localHttpHost: string; readonly localHttpPort: number };
    readonly proof: string;
  }): Promise<{ readonly endpoint: CloudConnectManagedEndpoint; readonly endpointRuntime: RelayManagedEndpointRuntime }> {
    const res = await fetchJsonWithTimeout<Record<string, unknown>>(
      this.fetchFn,
      `${this.relayUrl}/v1/environments/${encodeURIComponent(params.environmentId)}/tunnel`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${params.environmentCredential.trim()}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          cloudUserId: params.cloudUserId,
          origin: params.origin,
          proof: params.proof,
        }),
      },
    );
    if (!res.ok || !res.data) {
      throw new CloudConnectError(
        "relay_tunnel_recover_failed",
        `Relay tunnel recovery failed (${res.status}): ${res.text.slice(0, 240)}`,
        res.status,
      );
    }
    const ep = res.data.endpoint as Record<string, unknown> | undefined;
    const rt = res.data.endpointRuntime as Record<string, unknown> | undefined;
    if (
      !ep ||
      !rt ||
      typeof ep.httpBaseUrl !== "string" ||
      typeof ep.wsBaseUrl !== "string" ||
      typeof ep.providerKind !== "string" ||
      typeof rt.connectorToken !== "string"
    ) {
      throw new CloudConnectError("relay_tunnel_recover_invalid", "Invalid tunnel recovery response", 502);
    }
    return {
      endpoint: {
        httpBaseUrl: ep.httpBaseUrl,
        wsBaseUrl: ep.wsBaseUrl,
        providerKind: ep.providerKind as CloudConnectProviderKind,
      },
      endpointRuntime: {
        providerKind: String(rt.providerKind ?? ep.providerKind) as CloudConnectProviderKind,
        connectorToken: rt.connectorToken,
        tunnelId: typeof rt.tunnelId === "string" ? rt.tunnelId : null,
        tunnelName: typeof rt.tunnelName === "string" ? rt.tunnelName : null,
      },
    };
  }
}

export type CloudflaredSpawnFn = (
  command: string,
  args: readonly string[],
) => ChildProcess;

/**
 * Supervises an optional `cloudflared` tunnel connector using a `0600` token-file
 * (never exposing the tunnel token on command-line arguments visible to `ps`).
 */
export class ManagedCloudflaredSupervisor {
  private child: ChildProcess | null = null;
  private state: CloudConnectTunnelState = "stopped";
  private lastError: string | null = null;
  private readonly tokenFilePath: string;
  private readonly explicitBinaryPath?: string;
  private readonly spawnFn: CloudflaredSpawnFn;

  constructor(opts: {
    readonly secretsDir: string;
    readonly binaryPath?: string;
    readonly spawnFn?: CloudflaredSpawnFn;
  }) {
    this.tokenFilePath = path.join(opts.secretsDir, "cloud-connect", "tunnel.token");
    this.explicitBinaryPath = opts.binaryPath;
    this.spawnFn =
      opts.spawnFn ??
      ((command, args) =>
        spawn(command, [...args], {
          stdio: ["ignore", "ignore", "pipe"],
          windowsHide: true,
        }));
  }

  getState(): { readonly status: CloudConnectTunnelState; readonly lastError: string | null; readonly pid: number | null } {
    return {
      status: this.state,
      lastError: this.lastError,
      pid: this.child?.pid ?? null,
    };
  }

  getBinaryPath(): string | null {
    return resolveCloudflaredBinary(this.explicitBinaryPath);
  }

  async start(connectorToken: string): Promise<{ readonly status: CloudConnectTunnelState; readonly pid: number | null }> {
    const cleanToken = connectorToken.trim();
    if (!cleanToken) {
      throw new CloudConnectError("missing_tunnel_token", "Cannot start cloudflared without connectorToken", 400);
    }
    const bin = this.getBinaryPath();
    if (!bin) {
      this.state = "error";
      this.lastError = "cloudflared binary not found on this host";
      throw new CloudConnectError("cloudflared_not_found", this.lastError, 503);
    }

    await this.stop();
    const buf = Buffer.from(`${cleanToken}\n`, "utf8");
    try {
      atomicWriteSecretFile(this.tokenFilePath, buf);
    } finally {
      zeroBuffer(buf);
    }

    this.state = "starting";
    this.lastError = null;
    const child = this.spawnFn(bin, [
      "tunnel",
      "--no-autoupdate",
      "--loglevel",
      "info",
      "run",
      "--token-file",
      this.tokenFilePath,
    ]);
    this.child = child;
    let stderrTail = "";
    child.stderr?.on("data", (chunk: Buffer | string) => {
      stderrTail = (stderrTail + chunk.toString("utf8")).slice(-600);
    });
    child.once("error", (err) => {
      if (this.child === child) {
        this.child = null;
        this.state = "error";
        this.lastError = err.message;
      }
    });
    child.once("exit", (code, signal) => {
      if (this.child === child) {
        this.child = null;
        if (this.state !== "stopped") {
          this.state = code === 0 ? "stopped" : "error";
          if (code !== 0) {
            this.lastError = `cloudflared exited (code=${String(code)}, signal=${String(signal)})${stderrTail ? `: ${stderrTail.trim().slice(-200)}` : ""}`;
          }
        }
      }
    });
    this.state = "running";
    return { status: this.state, pid: child.pid ?? null };
  }

  async stop(options: { readonly eraseTokenFile?: boolean } = {}): Promise<void> {
    const active = this.child;
    this.state = "stopped";
    this.child = null;
    if (active && active.exitCode === null && !active.killed) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          try {
            active.kill("SIGKILL");
          } catch {
            // ignore
          }
          resolve();
        }, 3000);
        active.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
        try {
          active.kill("SIGTERM");
        } catch {
          clearTimeout(timer);
          resolve();
        }
      });
    }
    if (options.eraseTokenFile && fs.existsSync(this.tokenFilePath)) {
      try {
        secureDeleteFile(this.tokenFilePath);
      } catch {
        fs.rmSync(this.tokenFilePath, { force: true });
      }
    }
  }
}
