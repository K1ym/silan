import crypto from "node:crypto";
import { auth, type OAuthClientProvider, type OAuthDiscoveryState } from "@modelcontextprotocol/sdk/client/auth.js";
import type { OAuthClientInformationMixed, OAuthClientMetadata, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";
import type { McpOAuthMetadata } from "../../../contracts/src/index.ts";
import type { CredentialVault } from "../../../secrets/src/index.ts";
import { matchesExactLocalAllowlist, resolveAndValidateHost, SsrfBlockedError, type SsrfPolicyOptions } from "../net/index.ts";

export const mcpAccessSecretName = (connectorId: string): string => `mcp_oauth_access.${connectorId}`;
export const mcpRefreshSecretName = (connectorId: string): string => `mcp_oauth_refresh.${connectorId}`;
export const mcpClientSecretName = (connectorId: string): string => `mcp_oauth_client_secret.${connectorId}`;
export const mcpOAuthMetaSecretName = (connectorId: string): string => `mcp_oauth_meta.${connectorId}`;

interface PersistedMcpOAuthMeta {
  tokenMeta?: { token_type: string; expires_in?: number; scope?: string; issuer?: string };
  clientInfoMeta?: Omit<OAuthClientInformationMixed, "client_secret">;
}

async function readSpaceSecret(vault: CredentialVault, spaceId: string, name: string): Promise<string | undefined> {
  const existing = vault.listMetadata({ spaceId, includeGlobal: false, includeRevoked: false }).find((m) => m.name === name);
  if (!existing) return undefined;
  try {
    return (await vault.resolveSecretValue({ id: existing.id, callerSpaceId: spaceId, allowGlobal: false })).value;
  } catch (err) {
    if (err instanceof Error && (err.message.includes("CredentialNotFound") || err.message.includes("CredentialRevoked"))) return undefined;
    throw err;
  }
}

function upsertSpaceSecret(vault: CredentialVault, spaceId: string, name: string, value: string, kind: "token" | "api_key" | "generic", onVaultChange?: () => void): void {
  const existing = vault.listMetadata({ spaceId, includeGlobal: false, includeRevoked: false }).find((m) => m.name === name);
  if (existing) vault.rotateSecret(existing.id, { callerSpaceId: spaceId, value });
  else vault.storeSecret({ name, spaceId, kind, value });
  onVaultChange?.();
}

function revokeSpaceSecretIfExists(vault: CredentialVault, spaceId: string, name: string, onVaultChange?: () => void): void {
  const existing = vault.listMetadata({ spaceId, includeGlobal: false, includeRevoked: false }).find((m) => m.name === name);
  if (existing) { vault.revokeSecret(existing.id, spaceId); onVaultChange?.(); }
}

/** Revokes all persisted MCP OAuth Space Vault entries (`access`, `refresh`, `client_secret`, `meta`) for a `(connectorId, spaceId)`. */
export function revokeMcpOAuthSpaceSecrets(
  vault: CredentialVault,
  connectorId: string,
  spaceId: string,
  onVaultChange?: () => void,
): void {
  revokeSpaceSecretIfExists(vault, spaceId, mcpAccessSecretName(connectorId), onVaultChange);
  revokeSpaceSecretIfExists(vault, spaceId, mcpRefreshSecretName(connectorId), onVaultChange);
  revokeSpaceSecretIfExists(vault, spaceId, mcpClientSecretName(connectorId), onVaultChange);
  revokeSpaceSecretIfExists(vault, spaceId, mcpOAuthMetaSecretName(connectorId), onVaultChange);
}

/** Validates OAuth `authorization_endpoint` (`https:` for remote, blocks `javascript:`/`data:`/`file:`/loopback/LAN/IMDS). */
export async function validateAuthorizationEndpointUrl(url: URL, policy: SsrfPolicyOptions): Promise<void> {
  const port = url.port ? Number(url.port) : url.protocol === "https:" ? 443 : 80;
  const allowlistedLocal = matchesExactLocalAllowlist({ scheme: url.protocol, hostname: url.hostname, port, allowlist: policy.localAllowlist });
  if (url.protocol !== "https:" && !(allowlistedLocal && url.protocol === "http:")) {
    throw new SsrfBlockedError("disallowed_oauth_authorization_scheme", `authorization_endpoint must use https: (got ${url.protocol})`);
  }
  await resolveAndValidateHost({ scheme: url.protocol, hostname: url.hostname, port, ...policy });
}

export interface SpaceVaultOAuthProviderOptions {
  connectorId: string;
  spaceId: string;
  vault: CredentialVault;
  oauthConfig?: McpOAuthMetadata | null;
  redirectUri?: string;
  ssrfPolicy: SsrfPolicyOptions;
  onVaultChange?: () => void;
  nowMs?: () => number;
}

/**
 * `@modelcontextprotocol/sdk` `OAuthClientProvider` storing `access_token`, `refresh_token`, and `client_secret`
 * in separate atomic `SafeNameSchema`-compliant Space Vault entries (`allowGlobal: false`).
 * Never persists tokens in `mcp_connectors` or `daemon.sqlite`.
 */
export class SpaceVaultOAuthClientProvider implements OAuthClientProvider {
  readonly connectorId: string;
  readonly spaceId: string;
  private readonly vault: CredentialVault;
  private readonly oauthConfig: McpOAuthMetadata | null;
  private readonly redirectUriStr: string;
  private readonly ssrfPolicy: SsrfPolicyOptions;
  private readonly onVaultChange?: () => void;
  private readonly nowMs: () => number;

  private clientInfoMeta: Omit<OAuthClientInformationMixed, "client_secret"> | undefined;
  private tokenMeta: { token_type: string; expires_in?: number; scope?: string; issuer?: string } = { token_type: "Bearer" };
  private cachedCodeVerifier = "";
  private cachedDiscovery: OAuthDiscoveryState | undefined;
  private pendingAuthUrl: URL | null = null;
  private pendingState: { value: string; expiresAtMs: number } | null = null;

  constructor(opts: SpaceVaultOAuthProviderOptions) {
    this.connectorId = opts.connectorId;
    this.spaceId = opts.spaceId;
    this.vault = opts.vault;
    this.oauthConfig = opts.oauthConfig ?? null;
    this.redirectUriStr = opts.redirectUri ?? opts.oauthConfig?.redirectUri ?? "http://127.0.0.1/silan/oauth/callback";
    this.ssrfPolicy = opts.ssrfPolicy;
    this.onVaultChange = opts.onVaultChange;
    this.nowMs = opts.nowMs ?? (() => Date.now());
    if (this.oauthConfig?.clientId) {
      this.clientInfoMeta = { client_id: this.oauthConfig.clientId };
    }
  }

  get redirectUrl(): string {
    return this.redirectUriStr;
  }

  get clientMetadata(): OAuthClientMetadata {
    return {
      redirect_uris: [this.redirectUriStr],
      token_endpoint_auth_method: this.oauthConfig?.tokenEndpointAuthMethod ?? "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      client_name: `Silan MCP (${this.connectorId})`,
      ...(this.oauthConfig?.scopes?.length ? { scope: this.oauthConfig.scopes.join(" ") } : {}),
    };
  }

  getPendingAuthorizationUrl(): URL | null {
    return this.pendingAuthUrl;
  }

  issueState(ttlMs = 600_000): string {
    const value = crypto.randomBytes(24).toString("base64url");
    this.pendingState = { value, expiresAtMs: this.nowMs() + ttlMs };
    return value;
  }

  state(): string {
    if (this.pendingState && this.pendingState.expiresAtMs > this.nowMs()) {
      return this.pendingState.value;
    }
    return this.issueState();
  }

  consumeAndVerifyState(suppliedState: string): boolean {
    if (!this.pendingState) return false;
    const expected = this.pendingState;
    this.pendingState = null;
    if (expected.expiresAtMs <= this.nowMs()) return false;
    const a = crypto.createHash("sha256").update(expected.value, "utf8").digest();
    const b = crypto.createHash("sha256").update(suppliedState, "utf8").digest();
    return crypto.timingSafeEqual(a, b);
  }

  private async readPersistedMeta(): Promise<PersistedMcpOAuthMeta> {
    const raw = await readSpaceSecret(this.vault, this.spaceId, mcpOAuthMetaSecretName(this.connectorId));
    if (!raw) return {};
    try {
      const parsed = JSON.parse(raw) as PersistedMcpOAuthMeta;
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }

  async clientInformation(): Promise<OAuthClientInformationMixed | undefined> {
    const persisted = await this.readPersistedMeta();
    const meta = persisted.clientInfoMeta ?? this.clientInfoMeta;
    if (persisted.clientInfoMeta) this.clientInfoMeta = persisted.clientInfoMeta;
    if (persisted.tokenMeta) this.tokenMeta = persisted.tokenMeta;
    if (!meta) return undefined;
    const clientSecret = await readSpaceSecret(this.vault, this.spaceId, mcpClientSecretName(this.connectorId));
    return clientSecret ? { ...meta, client_secret: clientSecret } : { ...meta };
  }

  async saveClientInformation(info: OAuthClientInformationMixed): Promise<void> {
    const { client_secret, ...rest } = info as OAuthClientInformationMixed & { client_secret?: string };
    const persisted = await this.readPersistedMeta();
    this.clientInfoMeta = rest;
    const nextMeta: PersistedMcpOAuthMeta = { ...persisted, clientInfoMeta: rest };
    upsertSpaceSecret(this.vault, this.spaceId, mcpOAuthMetaSecretName(this.connectorId), JSON.stringify(nextMeta), "generic", this.onVaultChange);
    if (typeof client_secret === "string" && client_secret.length > 0) {
      upsertSpaceSecret(this.vault, this.spaceId, mcpClientSecretName(this.connectorId), client_secret, "api_key", this.onVaultChange);
    }
  }

  async tokens(): Promise<OAuthTokens | undefined> {
    const accessToken = await readSpaceSecret(this.vault, this.spaceId, mcpAccessSecretName(this.connectorId));
    if (!accessToken) return undefined;
    const persisted = await this.readPersistedMeta();
    if (persisted.tokenMeta) this.tokenMeta = persisted.tokenMeta;
    if (persisted.clientInfoMeta) this.clientInfoMeta = persisted.clientInfoMeta;
    const tokenMeta = persisted.tokenMeta ?? this.tokenMeta;
    const refreshToken = await readSpaceSecret(this.vault, this.spaceId, mcpRefreshSecretName(this.connectorId));
    return {
      access_token: accessToken,
      token_type: tokenMeta.token_type || "Bearer",
      ...(refreshToken ? { refresh_token: refreshToken } : {}),
      ...(tokenMeta.expires_in !== undefined ? { expires_in: tokenMeta.expires_in } : {}),
      ...(tokenMeta.scope ? { scope: tokenMeta.scope } : {}),
      ...(tokenMeta.issuer ? { issuer: tokenMeta.issuer } : {}),
    };
  }

  async saveTokens(tokens: OAuthTokens): Promise<void> {
    const persisted = await this.readPersistedMeta();
    this.tokenMeta = {
      token_type: tokens.token_type || "Bearer",
      expires_in: tokens.expires_in,
      scope: tokens.scope,
      issuer: tokens.issuer,
    };
    const nextMeta: PersistedMcpOAuthMeta = { ...persisted, tokenMeta: this.tokenMeta };
    upsertSpaceSecret(this.vault, this.spaceId, mcpOAuthMetaSecretName(this.connectorId), JSON.stringify(nextMeta), "generic", this.onVaultChange);
    upsertSpaceSecret(this.vault, this.spaceId, mcpAccessSecretName(this.connectorId), tokens.access_token, "token", this.onVaultChange);
    if (tokens.refresh_token) {
      upsertSpaceSecret(this.vault, this.spaceId, mcpRefreshSecretName(this.connectorId), tokens.refresh_token, "token", this.onVaultChange);
    }
  }

  async redirectToAuthorization(authorizationUrl: URL): Promise<void> {
    await validateAuthorizationEndpointUrl(authorizationUrl, this.ssrfPolicy);
    this.pendingAuthUrl = authorizationUrl;
  }

  saveCodeVerifier(codeVerifier: string): void {
    this.cachedCodeVerifier = codeVerifier;
  }

  codeVerifier(): string {
    return this.cachedCodeVerifier;
  }

  saveDiscoveryState(state: OAuthDiscoveryState): void {
    this.cachedDiscovery = state;
  }

  discoveryState(): OAuthDiscoveryState | undefined {
    return this.cachedDiscovery;
  }

  invalidateCredentials(scope: "all" | "client" | "tokens" | "verifier" | "discovery"): void {
    if (scope === "all") {
      this.tokenMeta = { token_type: "Bearer" };
      this.clientInfoMeta = undefined;
      revokeMcpOAuthSpaceSecrets(this.vault, this.connectorId, this.spaceId, this.onVaultChange);
    } else if (scope === "tokens") {
      this.tokenMeta = { token_type: "Bearer" };
      revokeSpaceSecretIfExists(this.vault, this.spaceId, mcpAccessSecretName(this.connectorId), this.onVaultChange);
      revokeSpaceSecretIfExists(this.vault, this.spaceId, mcpRefreshSecretName(this.connectorId), this.onVaultChange);
      if (this.clientInfoMeta) {
        upsertSpaceSecret(this.vault, this.spaceId, mcpOAuthMetaSecretName(this.connectorId), JSON.stringify({ clientInfoMeta: this.clientInfoMeta }), "generic", this.onVaultChange);
      } else {
        revokeSpaceSecretIfExists(this.vault, this.spaceId, mcpOAuthMetaSecretName(this.connectorId), this.onVaultChange);
      }
    } else if (scope === "client") {
      this.clientInfoMeta = undefined;
      revokeSpaceSecretIfExists(this.vault, this.spaceId, mcpClientSecretName(this.connectorId), this.onVaultChange);
      const hasTokenMeta = Boolean(this.tokenMeta.issuer || this.tokenMeta.scope || this.tokenMeta.expires_in !== undefined);
      if (hasTokenMeta) {
        upsertSpaceSecret(this.vault, this.spaceId, mcpOAuthMetaSecretName(this.connectorId), JSON.stringify({ tokenMeta: this.tokenMeta }), "generic", this.onVaultChange);
      } else {
        revokeSpaceSecretIfExists(this.vault, this.spaceId, mcpOAuthMetaSecretName(this.connectorId), this.onVaultChange);
      }
    }
    if (scope === "all" || scope === "verifier") this.cachedCodeVerifier = "";
    if (scope === "all" || scope === "discovery") this.cachedDiscovery = undefined;
  }
}

/** Runs `@modelcontextprotocol/sdk/client/auth.js` `auth()` strictly injecting `fetchFn: ssrfSafeFetch`. */
export async function runMcpOAuthStep(params: {
  provider: SpaceVaultOAuthClientProvider;
  serverUrl: string | URL;
  fetchFn: (input: string | URL, init?: RequestInit) => Promise<Response>;
  authorizationCode?: string;
  scope?: string;
}): Promise<{ result: "AUTHORIZED" | "REDIRECT"; authorizationUrl?: string; state?: string }> {
  const result = await auth(params.provider, {
    serverUrl: params.serverUrl,
    authorizationCode: params.authorizationCode,
    scope: params.scope,
    fetchFn: params.fetchFn,
  });
  if (result === "REDIRECT") {
    const authUrl = params.provider.getPendingAuthorizationUrl();
    if (!authUrl) throw new Error("OAuthRedirectMissingUrl");
    return { result, authorizationUrl: authUrl.toString(), state: params.provider.state() };
  }
  return { result };
}
