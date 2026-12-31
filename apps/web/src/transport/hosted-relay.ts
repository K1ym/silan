import {
  CloudConnectEnvironmentSummarySchema,
  DEFAULT_CLOUD_RELAY_URL,
  type CloudConnectEnvironmentSummary,
  type CloudConnectManagedEndpoint,
  type CloudConnectProviderKind,
} from "@silan/contracts";

const RELAY_DPOP_WEB_CLIENT_ID = "t3-web";
const RELAY_TOKEN_EXCHANGE_GRANT_TYPE = "urn:ietf:params:oauth:grant-type:token-exchange";
const RELAY_JWT_SUBJECT_TOKEN_TYPE = "urn:ietf:params:oauth:token-type:jwt";
const RELAY_ACCESS_TOKEN_TYPE = "urn:ietf:params:oauth:token-type:access_token";
const RELAY_DPOP_SCOPES = ["environment:status", "environment:connect"] as const;

const DPOP_DB_NAME = "silan:cloud-auth";
const DPOP_STORE_NAME = "keys";
const DPOP_KEY_ID = "relay-dpop-p256";
const DEFAULT_REQUEST_TIMEOUT_MS = 10_000;

export interface BrowserDpopPublicJwk {
  readonly kty: "EC";
  readonly crv: "P-256";
  readonly x: string;
  readonly y: string;
}

export interface BrowserDpopSigner {
  readonly getThumbprint: () => Promise<string>;
  readonly createProof: (input: {
    readonly method: string;
    readonly url: string;
    readonly accessToken?: string;
  }) => Promise<string>;
}

export interface HostedDeviceStatusResult {
  readonly environmentId: string;
  readonly status: "online" | "offline";
  readonly checkedAt: string;
  readonly serverVersion: string | null;
  readonly platformOs: string | null;
  readonly offlineReason: string | null;
  readonly endpointFailure: string | null;
  readonly error: string | null;
}

export interface HostedDeviceConnectResult {
  readonly environmentId: string;
  readonly endpoint: CloudConnectManagedEndpoint;
  readonly credential: string;
  readonly expiresAt: string;
}

export class HostedRelayError extends Error {
  readonly code: string;
  readonly status?: number;
  readonly endpointFailure?: string;
  readonly offlineReason?: string;

  constructor(
    code: string,
    message: string,
    opts: { readonly status?: number; readonly endpointFailure?: string; readonly offlineReason?: string } = {},
  ) {
    super(message);
    this.name = "HostedRelayError";
    this.code = code;
    this.status = opts.status;
    this.endpointFailure = opts.endpointFailure;
    this.offlineReason = opts.offlineReason;
  }
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/gu, "-").replace(/\//gu, "_").replace(/=+$/u, "");
}

function encodeJsonBase64Url(value: unknown): string {
  return bytesToBase64Url(new TextEncoder().encode(JSON.stringify(value)));
}

async function sha256Base64Url(text: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return bytesToBase64Url(new Uint8Array(digest));
}

function normalizeDpopHtu(rawUrl: string): string {
  const parsed = new URL(rawUrl);
  parsed.hash = "";
  parsed.search = "";
  return parsed.toString();
}

function randomJti(): string {
  if (typeof globalThis.crypto.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  const buf = new Uint8Array(16);
  globalThis.crypto.getRandomValues(buf);
  return bytesToBase64Url(buf);
}

interface StoredBrowserDpopKey {
  readonly privateKey: CryptoKey;
  readonly publicJwk: BrowserDpopPublicJwk;
  readonly thumbprint: string;
}

function openDpopDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DPOP_DB_NAME, 1);
      req.onerror = () => resolve(null);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(DPOP_STORE_NAME)) {
          req.result.createObjectStore(DPOP_STORE_NAME);
        }
      };
      req.onsuccess = () => resolve(req.result);
    } catch {
      resolve(null);
    }
  });
}

async function readStoredDpopKey(): Promise<StoredBrowserDpopKey | null> {
  const db = await openDpopDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(DPOP_STORE_NAME, "readonly");
      const req = tx.objectStore(DPOP_STORE_NAME).get(DPOP_KEY_ID);
      req.onerror = () => {
        db.close();
        resolve(null);
      };
      req.onsuccess = () => {
        db.close();
        const val = req.result as StoredBrowserDpopKey | undefined;
        if (val?.privateKey && val.publicJwk?.x && val.publicJwk?.y && typeof val.thumbprint === "string") {
          resolve(val);
        } else {
          resolve(null);
        }
      };
    } catch {
      db.close();
      resolve(null);
    }
  });
}

async function writeStoredDpopKey(entry: StoredBrowserDpopKey): Promise<void> {
  const db = await openDpopDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(DPOP_STORE_NAME, "readwrite");
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
      tx.objectStore(DPOP_STORE_NAME).put(entry, DPOP_KEY_ID);
    } catch {
      db.close();
      resolve();
    }
  });
}

async function generateBrowserDpopKey(): Promise<StoredBrowserDpopKey> {
  const subtle = globalThis.crypto.subtle;
  const generated = (await subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;

  const rawPrivateJwk = await subtle.exportKey("jwk", generated.privateKey);
  const rawPublicJwk = await subtle.exportKey("jwk", generated.publicKey);
  if (
    rawPublicJwk.kty !== "EC" ||
    rawPublicJwk.crv !== "P-256" ||
    typeof rawPublicJwk.x !== "string" ||
    typeof rawPublicJwk.y !== "string"
  ) {
    throw new HostedRelayError("dpop_key_invalid", "无法生成有效的浏览器 DPoP 密钥");
  }

  const publicJwk: BrowserDpopPublicJwk = {
    kty: "EC",
    crv: "P-256",
    x: rawPublicJwk.x,
    y: rawPublicJwk.y,
  };
  // Re-import private key as non-extractable so it can never be read back from IndexedDB
  const privateKey = await subtle.importKey(
    "jwk",
    rawPrivateJwk,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  // RFC 7638 canonical JWK thumbprint (lexicographic required EC members)
  const thumbprint = await sha256Base64Url(
    JSON.stringify({ crv: publicJwk.crv, kty: publicJwk.kty, x: publicJwk.x, y: publicJwk.y }),
  );
  return { privateKey, publicJwk, thumbprint };
}

/**
 * Creates a browser RFC 9449 ES256 DPoP signer backed by WebCrypto P-256.
 * Persists the non-extractable key in IndexedDB when available and falls back cleanly to RAM.
 */
export function createBrowserDpopSigner(options: { readonly persistInIndexedDb?: boolean } = {}): BrowserDpopSigner {
  const persist = options.persistInIndexedDb !== false;
  let cachedPromise: Promise<StoredBrowserDpopKey> | null = null;

  const loadOrCreate = (): Promise<StoredBrowserDpopKey> => {
    if (!cachedPromise) {
      cachedPromise = (async () => {
        const stored = persist ? await readStoredDpopKey() : null;
        if (stored) return stored;
        const fresh = await generateBrowserDpopKey();
        if (persist) await writeStoredDpopKey(fresh);
        return fresh;
      })().catch((err) => {
        cachedPromise = null;
        throw err;
      });
    }
    return cachedPromise;
  };

  return {
    async getThumbprint(): Promise<string> {
      const key = await loadOrCreate();
      return key.thumbprint;
    },

    async createProof(input): Promise<string> {
      const key = await loadOrCreate();
      const header = encodeJsonBase64Url({
        typ: "dpop+jwt",
        alg: "ES256",
        jwk: key.publicJwk,
      });
      const ath = input.accessToken ? await sha256Base64Url(input.accessToken) : undefined;
      const payload = encodeJsonBase64Url({
        htm: input.method.toUpperCase(),
        htu: normalizeDpopHtu(input.url),
        jti: randomJti(),
        iat: Math.floor(Date.now() / 1000),
        ...(ath ? { ath } : {}),
      });
      const signingInput = `${header}.${payload}`;
      const sigBuf = await globalThis.crypto.subtle.sign(
        { name: "ECDSA", hash: "SHA-256" },
        key.privateKey,
        new TextEncoder().encode(signingInput),
      );
      return `${signingInput}.${bytesToBase64Url(new Uint8Array(sigBuf))}`;
    },
  };
}

function normalizeRelayUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/u, "");
  const parsed = new URL(trimmed);
  const isLoopback =
    parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "::1";
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isLoopback)) {
    throw new HostedRelayError("invalid_relay_url", "中继服务地址必须使用 HTTPS");
  }
  return `${parsed.origin}${parsed.pathname === "/" ? "" : parsed.pathname.replace(/\/+$/u, "")}`;
}

function describeRelayFailure(status: number, body: Record<string, unknown> | null): {
  readonly code: string;
  readonly message: string;
  readonly endpointFailure?: string;
  readonly offlineReason?: string;
} {
  const code = typeof body?.code === "string" ? body.code : `http_${status}`;
  const endpointFailure = typeof body?.endpointFailure === "string" ? body.endpointFailure : undefined;
  const offlineReason = typeof body?.offlineReason === "string" ? body.offlineReason : undefined;

  if (status === 401) {
    return { code: "auth_invalid", message: "账号登录状态已过期，请重新登录 Silan 账号。" };
  }
  if (offlineReason === "tunnel_released" || endpointFailure === "tunnel_down") {
    return {
      code: "device_tunnel_offline",
      message: "该设备的远程隧道当前未开启，请确认电脑在线并已启动 Silan。",
      endpointFailure,
      offlineReason,
    };
  }
  if (endpointFailure === "origin_unreachable" || endpointFailure === "refused") {
    return {
      code: "device_daemon_unreachable",
      message: "已到达设备通道，但本机 Silan 服务未响应，请检查本机是否正在运行。",
      endpointFailure,
      offlineReason,
    };
  }
  if (status === 504 || code === "environment_endpoint_timed_out" || endpointFailure === "timeout") {
    return {
      code: "device_timeout",
      message: "连接该设备超时，设备可能正在休眠或网络不稳定。",
      endpointFailure,
      offlineReason,
    };
  }
  if (status === 403 || code === "environment_connect_not_authorized") {
    return {
      code: "environment_connect_not_authorized",
      message: "该设备当前未启用远程隧道连接，请在设备端「设置 → 设备与配对」重新开启。",
    };
  }
  if (status === 502 || code === "environment_endpoint_unavailable") {
    return {
      code: "environment_endpoint_unavailable",
      message: "设备当前离线或暂时无法访问，请确认电脑已开机并运行 Silan。",
      endpointFailure,
      offlineReason,
    };
  }
  return {
    code,
    message:
      (typeof body?.message === "string" && body.message) ||
      `无法完成云端连接请求（HTTP ${status}）`,
    endpointFailure,
    offlineReason,
  };
}

interface CachedDpopToken {
  readonly clerkToken: string;
  readonly accessToken: string;
  readonly expiresAtMs: number;
}

export interface HostedRelayClientOptions {
  readonly relayUrl?: string;
  readonly fetchFn?: typeof globalThis.fetch;
  readonly dpopSigner?: BrowserDpopSigner;
  readonly timeoutMs?: number;
  readonly nowMs?: () => number;
}

/**
 * Browser client for live `relay.silan.io`:
 * - Lists user's bound local Silan daemons (`GET /v1/environments`)
 * - Exchanges Clerk JWT for RFC 9449 DPoP-bound Relay access token (`POST /v1/client/dpop-token`)
 * - Probes each bound device's live status (`POST /v1/environments/:id/status`)
 * - Mints a single-use `slnc_*` bootstrap credential (`POST /v1/environments/:id/connect`)
 */
export class HostedRelayClient {
  readonly relayUrl: string;
  private readonly fetchFn: typeof globalThis.fetch;
  private readonly dpopSigner: BrowserDpopSigner;
  private readonly timeoutMs: number;
  private readonly nowMs: () => number;
  private cachedDpopToken: CachedDpopToken | null = null;

  constructor(options: HostedRelayClientOptions = {}) {
    this.relayUrl = normalizeRelayUrl(options.relayUrl ?? DEFAULT_CLOUD_RELAY_URL);
    this.fetchFn = options.fetchFn ?? globalThis.fetch;
    this.dpopSigner = options.dpopSigner ?? createBrowserDpopSigner();
    this.timeoutMs = options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.nowMs = options.nowMs ?? (() => Date.now());
  }

  clearTokenCache(): void {
    this.cachedDpopToken = null;
  }

  private async requestJson<T>(
    url: string,
    init: RequestInit,
  ): Promise<{ readonly status: number; readonly ok: boolean; readonly data: T | null; readonly raw: Record<string, unknown> | null }> {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), this.timeoutMs);
    try {
      const res = await this.fetchFn(url, { ...init, signal: ac.signal });
      const text = await res.text();
      let parsed: unknown = null;
      if (text) {
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = null;
        }
      }
      const raw =
        parsed && typeof parsed === "object" && !Array.isArray(parsed)
          ? (parsed as Record<string, unknown>)
          : null;
      return { status: res.status, ok: res.ok, data: parsed as T | null, raw };
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") {
        throw new HostedRelayError("request_timeout", "连接云端中继超时，请检查网络后重试。");
      }
      throw new HostedRelayError("network_error", "无法连接 Silan 云端中继，请检查网络连接。");
    } finally {
      clearTimeout(timer);
    }
  }

  async listEnvironments(clerkToken: string): Promise<CloudConnectEnvironmentSummary[]> {
    const cleanToken = clerkToken.trim();
    if (!cleanToken) {
      throw new HostedRelayError("missing_clerk_token", "请先登录 Silan 账号。", { status: 401 });
    }
    const res = await this.requestJson<Record<string, unknown>>(`${this.relayUrl}/v1/environments`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${cleanToken}`,
        Accept: "application/json",
      },
    });
    if (!res.ok || !res.raw || !Array.isArray(res.raw.environments)) {
      const desc = describeRelayFailure(res.status, res.raw);
      throw new HostedRelayError(desc.code, desc.message, {
        status: res.status,
        endpointFailure: desc.endpointFailure,
        offlineReason: desc.offlineReason,
      });
    }
    const parsedList: CloudConnectEnvironmentSummary[] = [];
    for (const item of res.raw.environments) {
      const checked = CloudConnectEnvironmentSummarySchema.safeParse(item);
      if (checked.success) {
        parsedList.push(checked.data);
      }
    }
    return parsedList;
  }

  private async getOrExchangeDpopAccessToken(clerkToken: string): Promise<string> {
    const cleanToken = clerkToken.trim();
    const now = this.nowMs();
    if (
      this.cachedDpopToken &&
      this.cachedDpopToken.clerkToken === cleanToken &&
      this.cachedDpopToken.expiresAtMs > now + 5_000
    ) {
      return this.cachedDpopToken.accessToken;
    }

    const tokenUrl = `${this.relayUrl}/v1/client/dpop-token`;
    const proof = await this.dpopSigner.createProof({ method: "POST", url: tokenUrl });
    const form = new URLSearchParams({
      grant_type: RELAY_TOKEN_EXCHANGE_GRANT_TYPE,
      subject_token: cleanToken,
      subject_token_type: RELAY_JWT_SUBJECT_TOKEN_TYPE,
      requested_token_type: RELAY_ACCESS_TOKEN_TYPE,
      resource: this.relayUrl,
      scope: RELAY_DPOP_SCOPES.join(" "),
      client_id: RELAY_DPOP_WEB_CLIENT_ID,
    });

    const res = await this.requestJson<Record<string, unknown>>(tokenUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
        DPoP: proof,
      },
      body: form.toString(),
    });
    if (!res.ok || !res.raw || typeof res.raw.access_token !== "string") {
      const desc = describeRelayFailure(res.status, res.raw);
      throw new HostedRelayError(desc.code, desc.message, { status: res.status });
    }
    const expiresInSec =
      typeof res.raw.expires_in === "number" && res.raw.expires_in > 0 ? res.raw.expires_in : 120;
    this.cachedDpopToken = {
      clerkToken: cleanToken,
      accessToken: res.raw.access_token,
      expiresAtMs: this.nowMs() + expiresInSec * 1000,
    };
    return res.raw.access_token;
  }

  private async runDpopJsonRequest(
    clerkToken: string,
    method: "POST",
    url: string,
    buildBody?: (thumbprint: string) => Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const attempt = async (): Promise<{
      readonly ok: boolean;
      readonly status: number;
      readonly raw: Record<string, unknown> | null;
    }> => {
      const accessToken = await this.getOrExchangeDpopAccessToken(clerkToken);
      const thumbprint = await this.dpopSigner.getThumbprint();
      const proof = await this.dpopSigner.createProof({ method, url, accessToken });
      const bodyObj = buildBody ? buildBody(thumbprint) : undefined;
      return this.requestJson<Record<string, unknown>>(url, {
        method,
        headers: {
          Authorization: `DPoP ${accessToken}`,
          DPoP: proof,
          Accept: "application/json",
          ...(bodyObj ? { "Content-Type": "application/json" } : {}),
        },
        ...(bodyObj ? { body: JSON.stringify(bodyObj) } : {}),
      });
    };

    let res = await attempt();
    if (res.status === 401 && this.cachedDpopToken) {
      this.clearTokenCache();
      res = await attempt();
    }
    if (!res.ok || !res.raw) {
      const desc = describeRelayFailure(res.status, res.raw);
      throw new HostedRelayError(desc.code, desc.message, {
        status: res.status,
        endpointFailure: desc.endpointFailure,
        offlineReason: desc.offlineReason,
      });
    }
    return res.raw;
  }

  async getEnvironmentStatus(
    clerkToken: string,
    environmentId: string,
  ): Promise<HostedDeviceStatusResult> {
    const url = `${this.relayUrl}/v1/environments/${encodeURIComponent(environmentId)}/status`;
    const raw = await this.runDpopJsonRequest(clerkToken, "POST", url);
    const descriptor =
      raw.descriptor && typeof raw.descriptor === "object"
        ? (raw.descriptor as Record<string, unknown>)
        : null;
    const platform =
      descriptor?.platform && typeof descriptor.platform === "object"
        ? (descriptor.platform as Record<string, unknown>)
        : null;

    return {
      environmentId: typeof raw.environmentId === "string" ? raw.environmentId : environmentId,
      status: raw.status === "online" ? "online" : "offline",
      checkedAt: typeof raw.checkedAt === "string" ? raw.checkedAt : new Date(this.nowMs()).toISOString(),
      serverVersion: typeof descriptor?.serverVersion === "string" ? descriptor.serverVersion : null,
      platformOs: typeof platform?.os === "string" ? platform.os : null,
      offlineReason: typeof raw.offlineReason === "string" ? raw.offlineReason : null,
      endpointFailure: typeof raw.endpointFailure === "string" ? raw.endpointFailure : null,
      error: typeof raw.error === "string" ? raw.error : null,
    };
  }

  async connectEnvironment(
    clerkToken: string,
    environmentId: string,
  ): Promise<HostedDeviceConnectResult> {
    const url = `${this.relayUrl}/v1/environments/${encodeURIComponent(environmentId)}/connect`;
    const raw = await this.runDpopJsonRequest(clerkToken, "POST", url, (thumbprint) => ({
      clientProofKeyThumbprint: thumbprint,
      clientKeyThumbprint: thumbprint,
    }));
    const ep = raw.endpoint && typeof raw.endpoint === "object" ? (raw.endpoint as Record<string, unknown>) : null;
    if (
      !ep ||
      typeof ep.httpBaseUrl !== "string" ||
      typeof ep.wsBaseUrl !== "string" ||
      typeof raw.credential !== "string" ||
      raw.credential.trim().length === 0
    ) {
      throw new HostedRelayError("invalid_connect_response", "云端中继返回的设备连接信息不完整。", {
        status: 502,
      });
    }
    const providerKind: CloudConnectProviderKind =
      ep.providerKind === "cloudflare_tunnel" || ep.providerKind === "t3_relay"
        ? ep.providerKind
        : "manual";

    return {
      environmentId: typeof raw.environmentId === "string" ? raw.environmentId : environmentId,
      endpoint: {
        httpBaseUrl: ep.httpBaseUrl,
        wsBaseUrl: ep.wsBaseUrl,
        providerKind,
      },
      credential: raw.credential,
      expiresAt: typeof raw.expiresAt === "string" ? raw.expiresAt : "",
    };
  }
}
