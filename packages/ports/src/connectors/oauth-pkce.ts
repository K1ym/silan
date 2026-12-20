import crypto from "node:crypto";
import * as oauth from "oauth4webapi";
import type { ConnectorAccount, ConnectorOAuthConfig } from "../../../contracts/src/index.ts";
import type { CredentialVault } from "../../../secrets/src/index.ts";
import { createSsrfSafeFetch, normalizeOriginTuple, SsrfBlockedError, type NetDnsLookupFn } from "../net/ssrf-dispatcher.ts";

const PENDING_STATE_TTL_MS = 10 * 60_000;

export class ConnectorPortError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "ConnectorPortError";
    this.status = status;
    this.code = code;
  }
}

export const connectorAccessTokenKey = (accountId: string): string => `conn_oauth_access.${accountId}`;
export const connectorRefreshTokenKey = (accountId: string): string => `conn_oauth_refresh.${accountId}`;
export const connectorClientSecretKey = (accountId: string): string => `conn_oauth_client_secret.${accountId}`;
export const connectorAppPasswordKey = (accountId: string): string => `conn_app_password.${accountId}`;

export function upsertSpaceVaultSecret(
  vault: CredentialVault,
  params: { spaceId: string; name: string; kind: "token" | "password" | "generic"; value: string },
): void {
  const existing = vault
    .listMetadata({ spaceId: params.spaceId, includeGlobal: false, includeRevoked: false })
    .find((s) => s.name === params.name);
  if (existing) {
    vault.rotateSecret(existing.id, { callerSpaceId: params.spaceId, value: params.value });
  } else {
    vault.storeSecret({ name: params.name, spaceId: params.spaceId, kind: params.kind, value: params.value });
  }
}

export function revokeSpaceVaultSecretIfPresent(vault: CredentialVault, spaceId: string, name: string): boolean {
  const existing = vault
    .listMetadata({ spaceId, includeGlobal: false, includeRevoked: false })
    .find((s) => s.name === name);
  if (!existing) return false;
  vault.revokeSecret(existing.id, spaceId);
  return true;
}

interface PendingPkceState {
  accountId: string;
  spaceId: string;
  codeVerifier: string;
  redirectUri: string;
  as: oauth.AuthorizationServer;
  clientId: string;
  tokenEndpointAuthMethod: ConnectorOAuthConfig["tokenEndpointAuthMethod"];
  allowInsecureLocal: boolean;
  expiresAtMs: number;
}

function isOriginInLocalAllowlist(urlStr: string, allowlist?: readonly string[]): boolean {
  const target = normalizeOriginTuple(urlStr);
  if (!target || target.scheme !== "http:") return false;
  for (const entry of allowlist ?? []) {
    const norm = normalizeOriginTuple(entry);
    if (norm && norm.origin === target.origin) return true;
  }
  return false;
}

function assertValidOAuthEndpointUrl(rawUrl: string, localAllowlist: readonly string[], field: string): URL {
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    throw new ConnectorPortError(400, "InvalidOAuthUrl", `Invalid OAuth URL for ${field}`);
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    throw new SsrfBlockedError("disallowed_scheme", `${field} uses disallowed scheme '${u.protocol}'`);
  }
  if (u.protocol === "http:" && !isOriginInLocalAllowlist(rawUrl, localAllowlist)) {
    throw new SsrfBlockedError("disallowed_scheme", `${field} requires https: unless origin is in localAllowlist`);
  }
  return u;
}

/**
 * OAuth 2.0/2.1 PKCE (`S256`) manager powered by `oauth4webapi@3.8.9`.
 * Routes all discovery/token/refresh calls through Wave C2 `createSsrfSafeFetch`
 * and stores tokens strictly as Space-scoped `CredentialVault` entries (`allowGlobal: false`).
 */
export class ConnectorOAuthManager {
  private readonly vault: CredentialVault;
  private readonly getDaemonHost: () => string;
  private readonly getDaemonPort: () => number;
  private readonly dnsLookup?: NetDnsLookupFn;
  private readonly onVaultChange?: () => void;
  private readonly nowMs: () => number;
  private readonly pending = new Map<string, PendingPkceState>();

  constructor(params: {
    vault: CredentialVault;
    getDaemonHost: () => string;
    getDaemonPort: () => number;
    dnsLookup?: NetDnsLookupFn;
    onVaultChange?: () => void;
    nowMs?: () => number;
  }) {
    this.vault = params.vault;
    this.getDaemonHost = params.getDaemonHost;
    this.getDaemonPort = params.getDaemonPort;
    this.dnsLookup = params.dnsLookup;
    this.onVaultChange = params.onVaultChange;
    this.nowMs = params.nowMs ?? (() => Date.now());
  }

  private buildFetch(account: ConnectorAccount, extraAllowlist?: readonly string[]) {
    const localAllowlist = [...new Set([...(account.config.localAllowlist ?? []), ...(extraAllowlist ?? [])])];
    return {
      localAllowlist,
      ssrfFetch: createSsrfSafeFetch({
        daemonHost: this.getDaemonHost(),
        daemonPort: this.getDaemonPort(),
        allowPrivateLan: account.allowPrivateLan,
        localAllowlist,
        dnsLookup: this.dnsLookup,
      }),
    };
  }

  private async resolveAuthorizationServer(
    cfg: ConnectorOAuthConfig,
    ssrfFetch: (input: string | URL, init?: RequestInit) => Promise<Response>,
    allowInsecureLocal: boolean,
    localAllowlist: readonly string[],
  ): Promise<oauth.AuthorizationServer> {
    const issuer = assertValidOAuthEndpointUrl(cfg.issuerUrl, localAllowlist, "issuerUrl");
    if (cfg.authorizationEndpoint && cfg.tokenEndpoint) {
      assertValidOAuthEndpointUrl(cfg.authorizationEndpoint, localAllowlist, "authorization_endpoint");
      assertValidOAuthEndpointUrl(cfg.tokenEndpoint, localAllowlist, "token_endpoint");
      return {
        issuer: cfg.issuerUrl,
        authorization_endpoint: cfg.authorizationEndpoint,
        token_endpoint: cfg.tokenEndpoint,
      };
    }
    const res = await oauth.discoveryRequest(issuer, {
      algorithm: "oauth2",
      [oauth.customFetch]: (url, opts) => ssrfFetch(url, opts as unknown as RequestInit),
      ...(allowInsecureLocal ? { [oauth.allowInsecureRequests]: true } : {}),
    });
    return await oauth.processDiscoveryResponse(issuer, res);
  }

  private async resolveClientAuth(
    accountId: string,
    spaceId: string,
    method: ConnectorOAuthConfig["tokenEndpointAuthMethod"],
  ): Promise<oauth.ClientAuth> {
    if (method === "none") return oauth.None();
    const resolved = await this.vault.resolveSecretValue({
      name: connectorClientSecretKey(accountId),
      callerSpaceId: spaceId,
      allowGlobal: false,
    });
    return method === "client_secret_basic"
      ? oauth.ClientSecretBasic(resolved.value)
      : oauth.ClientSecretPost(resolved.value);
  }

  private pruneExpired(): void {
    const now = this.nowMs();
    for (const [k, v] of this.pending.entries()) {
      if (v.expiresAtMs <= now) this.pending.delete(k);
    }
  }

  async startPkce(params: {
    account: ConnectorAccount;
    redirectUri?: string;
    scopes?: readonly string[];
    localAllowlist?: readonly string[];
  }): Promise<{ authorizationUrl: string; state: string; codeChallengeMethod: "S256"; expiresAtMs: number }> {
    this.pruneExpired();
    const cfg = params.account.config.oauth;
    if (!cfg) throw new ConnectorPortError(400, "MissingOAuthConfig", "Connector account has no OAuth configuration");
    const { ssrfFetch, localAllowlist } = this.buildFetch(params.account, params.localAllowlist);
    const allowInsecureLocal = isOriginInLocalAllowlist(cfg.issuerUrl, localAllowlist);
    const as = await this.resolveAuthorizationServer(cfg, ssrfFetch, allowInsecureLocal, localAllowlist);
    if (!as.authorization_endpoint || !as.token_endpoint) {
      throw new ConnectorPortError(400, "InvalidOAuthMetadata", "Authorization server metadata lacks required endpoints");
    }
    const authUrl = assertValidOAuthEndpointUrl(as.authorization_endpoint, localAllowlist, "authorization_endpoint");
    assertValidOAuthEndpointUrl(as.token_endpoint, localAllowlist, "token_endpoint");

    const codeVerifier = oauth.generateRandomCodeVerifier();
    const codeChallenge = await oauth.calculatePKCECodeChallenge(codeVerifier);
    const state = crypto.randomBytes(24).toString("base64url");
    const redirectUri = params.redirectUri ?? cfg.redirectUri ?? "http://127.0.0.1/silan/oauth/callback";
    const scopes = params.scopes && params.scopes.length > 0 ? params.scopes : cfg.scopes;

    authUrl.searchParams.set("client_id", cfg.clientId);
    authUrl.searchParams.set("redirect_uri", redirectUri);
    authUrl.searchParams.set("response_type", "code");
    authUrl.searchParams.set("code_challenge", codeChallenge);
    authUrl.searchParams.set("code_challenge_method", "S256");
    authUrl.searchParams.set("state", state);
    if (scopes.length > 0) authUrl.searchParams.set("scope", scopes.join(" "));

    const expiresAtMs = this.nowMs() + PENDING_STATE_TTL_MS;
    this.pending.set(state, {
      accountId: params.account.id,
      spaceId: params.account.spaceId,
      codeVerifier,
      redirectUri,
      as,
      clientId: cfg.clientId,
      tokenEndpointAuthMethod: cfg.tokenEndpointAuthMethod,
      allowInsecureLocal,
      expiresAtMs,
    });
    return { authorizationUrl: authUrl.toString(), state, codeChallengeMethod: "S256", expiresAtMs };
  }

  async completePkceCallback(params: {
    account: ConnectorAccount;
    code: string;
    state: string;
    localAllowlist?: readonly string[];
  }): Promise<{ connected: true; hasRefreshToken: boolean; expiresIn?: number; scope?: string }> {
    this.pruneExpired();
    const st = this.pending.get(params.state);
    if (!st || st.accountId !== params.account.id || st.spaceId !== params.account.spaceId) {
      throw new ConnectorPortError(400, "InvalidOAuthState", "OAuth state is missing, expired, or bound to another account");
    }
    this.pending.delete(params.state);

    const { ssrfFetch, localAllowlist } = this.buildFetch(params.account, params.localAllowlist);
    const allowInsecure = st.allowInsecureLocal || isOriginInLocalAllowlist(st.as.token_endpoint ?? "", localAllowlist);
    const client: oauth.Client = { client_id: st.clientId };
    const clientAuth = await this.resolveClientAuth(st.accountId, st.spaceId, st.tokenEndpointAuthMethod);
    const cbParams = oauth.validateAuthResponse(
      st.as,
      client,
      new URLSearchParams({ code: params.code, state: params.state }),
      params.state,
    );
    const tokenRes = await oauth.authorizationCodeGrantRequest(
      st.as,
      client,
      clientAuth,
      cbParams,
      st.redirectUri,
      st.codeVerifier,
      {
        [oauth.customFetch]: (url, opts) => ssrfFetch(url, opts as unknown as RequestInit),
        ...(allowInsecure ? { [oauth.allowInsecureRequests]: true } : {}),
      },
    );
    const tokens = await oauth.processAuthorizationCodeResponse(st.as, client, tokenRes);
    upsertSpaceVaultSecret(this.vault, {
      spaceId: st.spaceId,
      name: connectorAccessTokenKey(st.accountId),
      kind: "token",
      value: tokens.access_token,
    });
    if (tokens.refresh_token) {
      upsertSpaceVaultSecret(this.vault, {
        spaceId: st.spaceId,
        name: connectorRefreshTokenKey(st.accountId),
        kind: "token",
        value: tokens.refresh_token,
      });
    }
    this.onVaultChange?.();
    return {
      connected: true,
      hasRefreshToken: Boolean(tokens.refresh_token),
      ...(typeof tokens.expires_in === "number" ? { expiresIn: tokens.expires_in } : {}),
      ...(typeof tokens.scope === "string" ? { scope: tokens.scope } : {}),
    };
  }

  async refreshAccessToken(params: {
    account: ConnectorAccount;
    localAllowlist?: readonly string[];
  }): Promise<{ refreshed: true; hasRefreshToken: boolean; expiresIn?: number }> {
    const cfg = params.account.config.oauth;
    if (!cfg) throw new ConnectorPortError(400, "MissingOAuthConfig", "Connector account has no OAuth configuration");
    const { ssrfFetch, localAllowlist } = this.buildFetch(params.account, params.localAllowlist);
    const allowInsecure = isOriginInLocalAllowlist(cfg.issuerUrl, localAllowlist);
    const as = await this.resolveAuthorizationServer(cfg, ssrfFetch, allowInsecure, localAllowlist);
    if (as.token_endpoint) assertValidOAuthEndpointUrl(as.token_endpoint, localAllowlist, "token_endpoint");
    const refreshSecret = await this.vault.resolveSecretValue({
      name: connectorRefreshTokenKey(params.account.id),
      callerSpaceId: params.account.spaceId,
      allowGlobal: false,
    });
    const client: oauth.Client = { client_id: cfg.clientId };
    const clientAuth = await this.resolveClientAuth(params.account.id, params.account.spaceId, cfg.tokenEndpointAuthMethod);
    const res = await oauth.refreshTokenGrantRequest(as, client, clientAuth, refreshSecret.value, {
      [oauth.customFetch]: (url, opts) => ssrfFetch(url, opts as unknown as RequestInit),
      ...(allowInsecure ? { [oauth.allowInsecureRequests]: true } : {}),
    });
    const tokens = await oauth.processRefreshTokenResponse(as, client, res);
    upsertSpaceVaultSecret(this.vault, {
      spaceId: params.account.spaceId,
      name: connectorAccessTokenKey(params.account.id),
      kind: "token",
      value: tokens.access_token,
    });
    if (tokens.refresh_token) {
      upsertSpaceVaultSecret(this.vault, {
        spaceId: params.account.spaceId,
        name: connectorRefreshTokenKey(params.account.id),
        kind: "token",
        value: tokens.refresh_token,
      });
    }
    this.onVaultChange?.();
    return {
      refreshed: true,
      hasRefreshToken: Boolean(tokens.refresh_token),
      ...(typeof tokens.expires_in === "number" ? { expiresIn: tokens.expires_in } : {}),
    };
  }

  purgeAccountSecrets(accountId: string, spaceId: string): void {
    for (const [k, v] of this.pending.entries()) {
      if (v.accountId === accountId && v.spaceId === spaceId) this.pending.delete(k);
    }
    let changed = false;
    for (const name of [
      connectorAccessTokenKey(accountId),
      connectorRefreshTokenKey(accountId),
      connectorClientSecretKey(accountId),
      connectorAppPasswordKey(accountId),
    ]) {
      if (revokeSpaceVaultSecretIfPresent(this.vault, spaceId, name)) changed = true;
    }
    if (changed) this.onVaultChange?.();
  }

  abortForSpace(spaceId: string): void {
    for (const [k, v] of this.pending.entries()) {
      if (v.spaceId === spaceId) this.pending.delete(k);
    }
  }
}
