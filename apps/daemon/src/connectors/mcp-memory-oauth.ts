import { EventEmitter } from "node:events";
import type { IncomingMessage } from "node:http";
import { Readable } from "node:stream";
import {
  InvalidGrantError,
  InvalidRequestError,
  InvalidTokenError,
  UnsupportedGrantTypeError,
} from "@modelcontextprotocol/sdk/server/auth/errors.js";
import type { OAuthRegisteredClientsStore } from "@modelcontextprotocol/sdk/server/auth/clients.js";
import { authorizationHandler } from "@modelcontextprotocol/sdk/server/auth/handlers/authorize.js";
import { metadataHandler } from "@modelcontextprotocol/sdk/server/auth/handlers/metadata.js";
import { tokenHandler } from "@modelcontextprotocol/sdk/server/auth/handlers/token.js";
import type { AuthorizationParams, OAuthServerProvider } from "@modelcontextprotocol/sdk/server/auth/provider.js";
import { createOAuthMetadata, getOAuthProtectedResourceMetadataUrl } from "@modelcontextprotocol/sdk/server/auth/router.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import type { OAuthClientInformationFull, OAuthMetadata, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";
import { MCP_MEMORY_SCOPES, type McpMemoryScope } from "../../../../packages/contracts/src/index.ts";
import type { McpMemoryStore } from "../stores/mcp-memory.ts";

type ExpressResponse = Parameters<OAuthServerProvider["authorize"]>[2];
type RequestHandler = ReturnType<typeof authorizationHandler>;

export function normalizeLoopbackIssuerUrl(rawUrl: string): URL {
  const parsed = new URL(rawUrl);
  const host = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const safeHost = host === "localhost" ? "localhost" : "127.0.0.1";
  const portPart = parsed.port ? `:${parsed.port}` : "";
  return new URL(`http://${safeHost}${portPart}`);
}

export function isResourceBoundToMcpMemory(resource: string | URL | null | undefined, issuerUrl: URL): boolean {
  if (!resource) return true;
  try {
    const parsed = typeof resource === "string" ? new URL(resource) : resource;
    const normHost = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
    const isLoopback = normHost === "127.0.0.1" || normHost === "localhost" || normHost === "::1";
    const expectedPort = issuerUrl.port || "80";
    const actualPort = parsed.port || (parsed.protocol === "https:" ? "443" : "80");
    return isLoopback && actualPort === expectedPort && (parsed.pathname === "/mcp/memory" || parsed.pathname === "/mcp/memory/");
  } catch {
    return false;
  }
}

/**
 * Adopted `@modelcontextprotocol/sdk@1.32.3` `OAuthServerProvider` backed by SHA-256-only `McpMemoryStore`.
 * Pre-registered clients only (`registerClient = undefined`), exact loopback `redirect_uri`,
 * single-use 120s CAS codes, RFC 8707 `resource` binding, and zero plaintext tokens in SQLite.
 */
export class SilanMemoryOAuthProvider implements OAuthServerProvider {
  readonly clientsStore: OAuthRegisteredClientsStore;
  private readonly store: McpMemoryStore;
  private readonly issuerUrl: URL;

  constructor(store: McpMemoryStore, issuerUrl: URL) {
    this.store = store;
    this.issuerUrl = issuerUrl;
    this.clientsStore = {
      getClient: async (clientId: string): Promise<OAuthClientInformationFull | undefined> => {
        const client = this.store.getClient(clientId);
        if (!client || client.status !== "active") return undefined;
        return {
          client_id: client.id,
          client_name: client.name,
          redirect_uris: client.redirectUris,
          grant_types: ["authorization_code"],
          response_types: ["code"],
          token_endpoint_auth_method: "none",
          scope: client.scopes.join(" "),
        };
      },
      registerClient: undefined,
    };
  }

  async authorize(client: OAuthClientInformationFull, params: AuthorizationParams, res: ExpressResponse): Promise<void> {
    const record = this.store.getClient(client.client_id);
    if (!record || record.status !== "active") {
      throw new InvalidRequestError("Client is not active");
    }
    if (!record.redirectUris.includes(params.redirectUri)) {
      throw new InvalidRequestError("Exact registered loopback redirect_uri is required");
    }
    if (params.resource && !isResourceBoundToMcpMemory(params.resource, this.issuerUrl)) {
      throw new InvalidRequestError("OAuth resource must target /mcp/memory on loopback");
    }
    const requested = params.scopes && params.scopes.length > 0 ? params.scopes : record.scopes;
    const validScopes: McpMemoryScope[] = [];
    for (const s of requested) {
      if (!(MCP_MEMORY_SCOPES as readonly string[]).includes(s)) {
        throw new InvalidRequestError(`Unsupported scope '${s}'`);
      }
      if (!record.scopes.includes(s as McpMemoryScope)) {
        throw new InvalidRequestError(`Scope '${s}' is not authorized for client '${record.id}'`);
      }
      if (s === "memory:propose" && !record.allowPropose) {
        throw new InvalidRequestError("ProposalPermissionDisabled: memory:propose requires explicit client allowPropose");
      }
      validScopes.push(s as McpMemoryScope);
    }

    const { code } = this.store.issueOAuthCode({
      clientId: record.id,
      redirectUri: params.redirectUri,
      codeChallenge: params.codeChallenge,
      scopes: validScopes,
      allowedSpaceIds: record.allowedSpaceIds,
      resource: params.resource ? params.resource.toString() : `${this.issuerUrl.origin}/mcp/memory`,
    });

    const target = new URL(params.redirectUri);
    target.searchParams.set("code", code);
    if (params.state !== undefined) target.searchParams.set("state", params.state);
    res.redirect(target.toString());
  }

  async challengeForAuthorizationCode(client: OAuthClientInformationFull, authorizationCode: string): Promise<string> {
    const challenge = this.store.getOAuthCodeChallenge(client.client_id, authorizationCode);
    if (!challenge) throw new InvalidGrantError("Invalid, expired, or consumed authorization code");
    return challenge;
  }

  async exchangeAuthorizationCode(
    client: OAuthClientInformationFull,
    authorizationCode: string,
    _codeVerifier?: string,
    redirectUri?: string,
    resource?: URL,
  ): Promise<OAuthTokens> {
    if (resource && !isResourceBoundToMcpMemory(resource, this.issuerUrl)) {
      throw new InvalidGrantError("Invalid OAuth resource audience");
    }
    const exchanged = this.store.consumeOAuthCodeAtomic({
      clientId: client.client_id,
      code: authorizationCode,
      redirectUri,
      resource: resource?.toString(),
    });
    if (!exchanged) throw new InvalidGrantError("Authorization code invalid, expired, or already used");
    return {
      access_token: exchanged.accessToken,
      token_type: "bearer",
      expires_in: exchanged.expiresInSec,
      scope: exchanged.scopes.join(" "),
    };
  }

  async exchangeRefreshToken(): Promise<OAuthTokens> {
    throw new UnsupportedGrantTypeError("Refresh tokens are disabled for local memory MCP");
  }

  async verifyAccessToken(token: string): Promise<AuthInfo> {
    const verified = this.store.verifyBearerToken(token);
    if (!verified) throw new InvalidTokenError("Invalid or revoked MCP memory token");
    return {
      token,
      clientId: verified.client.id,
      scopes: verified.scopes,
      expiresAt: verified.expiresAtMs ? Math.floor(verified.expiresAtMs / 1000) : undefined,
      resource: verified.resource ? new URL(verified.resource) : undefined,
    };
  }
}

export function buildMcpMemoryOAuthMetadata(issuerUrl: URL, provider: SilanMemoryOAuthProvider): OAuthMetadata {
  const base = createOAuthMetadata({
    provider,
    issuerUrl,
    scopesSupported: [...MCP_MEMORY_SCOPES],
  });
  const rewritten: OAuthMetadata = {
    ...base,
    authorization_endpoint: new URL("/oauth/mcp-memory/authorize", issuerUrl).href,
    token_endpoint: new URL("/oauth/mcp-memory/token", issuerUrl).href,
  };
  delete rewritten.registration_endpoint;
  return rewritten;
}

export function buildProtectedResourceMetadataPayload(issuerUrl: URL): {
  metadataUrl: string;
  metadata: Record<string, unknown>;
} {
  const resourceUrl = new URL("/mcp/memory", issuerUrl);
  return {
    metadataUrl: getOAuthProtectedResourceMetadataUrl(resourceUrl),
    metadata: {
      resource: resourceUrl.href,
      authorization_servers: [issuerUrl.origin],
      scopes_supported: [...MCP_MEMORY_SCOPES],
      bearer_methods_supported: ["header"],
      resource_name: "Silan External Audited Memory MCP",
    },
  };
}

export function createSdkOAuthHandlers(store: McpMemoryStore, issuerUrl: URL): {
  provider: SilanMemoryOAuthProvider;
  oauthMetadata: OAuthMetadata;
  authorizeRouter: RequestHandler;
  tokenRouter: RequestHandler;
  asMetadataRouter: RequestHandler;
} {
  const provider = new SilanMemoryOAuthProvider(store, issuerUrl);
  const oauthMetadata = buildMcpMemoryOAuthMetadata(issuerUrl, provider);
  return {
    provider,
    oauthMetadata,
    authorizeRouter: authorizationHandler({ provider, rateLimit: false }),
    tokenRouter: tokenHandler({ provider, rateLimit: false }),
    asMetadataRouter: metadataHandler(oauthMetadata),
  };
}

/** Thin Web-Standard `Request` -> Express `RequestHandler` adapter (`<= 70 LOC`, strips wildcard CORS). */
export async function invokeExpressOAuthHandler(handler: RequestHandler, webReq: Request): Promise<Response> {
  const url = new URL(webReq.url);
  const rawBody = webReq.method !== "GET" && webReq.method !== "HEAD" ? Buffer.from(await webReq.arrayBuffer()) : Buffer.alloc(0);
  const reqHeaders: Record<string, string> = {};
  webReq.headers.forEach((v, k) => { reqHeaders[k.toLowerCase()] = v; });
  if (rawBody.byteLength > 0 && !reqHeaders["content-length"]) {
    reqHeaders["content-length"] = String(rawBody.byteLength);
  }

  const reqStream = Readable.from(rawBody.byteLength > 0 ? [rawBody] : []);
  const fakeReq = Object.assign(reqStream, {
    method: webReq.method,
    url: `/${url.search}`,
    originalUrl: `/${url.search}`,
    baseUrl: "",
    path: "/",
    headers: reqHeaders,
    query: Object.fromEntries(url.searchParams.entries()),
    socket: { remoteAddress: "127.0.0.1" },
    ip: "127.0.0.1",
    get(name: string) { return reqHeaders[name.toLowerCase()]; },
    header(name: string) { return reqHeaders[name.toLowerCase()]; },
    is(type: string) { return (reqHeaders["content-type"] ?? "").toLowerCase().includes(type.toLowerCase()); },
  }) as unknown as IncomingMessage;

  return new Promise<Response>((resolve, reject) => {
    let statusCode = 200;
    const resHeaders = new Headers();
    const chunks: Buffer[] = [];
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resHeaders.delete("access-control-allow-origin");
      resolve(new Response(chunks.length > 0 ? new Uint8Array(Buffer.concat(chunks)) : null, { status: statusCode, headers: resHeaders }));
    };

    const resObj = Object.assign(new EventEmitter(), {
      statusCode: 200,
      headersSent: false,
      locals: {},
      setHeader(k: string, v: string | string[]) {
        if (Array.isArray(v)) { resHeaders.delete(k); for (const item of v) resHeaders.append(k, item); }
        else resHeaders.set(k, String(v));
        return resObj;
      },
      getHeader(k: string) { return resHeaders.get(k) ?? undefined; },
      removeHeader(k: string) { resHeaders.delete(k); },
      set(k: string, v: string) { resHeaders.set(k, String(v)); return resObj; },
      header(k: string, v: string) { resHeaders.set(k, String(v)); return resObj; },
      type(ct: string) { resHeaders.set("content-type", ct); return resObj; },
      status(code: number) { statusCode = code; resObj.statusCode = code; return resObj; },
      writeHead(code: number, hdrs?: Record<string, string>) {
        statusCode = code;
        if (hdrs) for (const [k, v] of Object.entries(hdrs)) resHeaders.set(k, String(v));
        return resObj;
      },
      redirect(codeOrUrl: number | string, maybeUrl?: string) {
        statusCode = typeof codeOrUrl === "number" ? codeOrUrl : 302;
        resHeaders.set("location", typeof codeOrUrl === "number" ? String(maybeUrl ?? "") : codeOrUrl);
        finish();
      },
      json(body: unknown) {
        resHeaders.set("content-type", "application/json; charset=utf-8");
        chunks.push(Buffer.from(JSON.stringify(body), "utf8"));
        finish();
      },
      send(body?: unknown) {
        if (Buffer.isBuffer(body)) chunks.push(body);
        else if (typeof body === "string") chunks.push(Buffer.from(body, "utf8"));
        else if (body !== undefined) {
          resHeaders.set("content-type", "application/json; charset=utf-8");
          chunks.push(Buffer.from(JSON.stringify(body), "utf8"));
        }
        finish();
      },
      write(chunk: Buffer | string) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8"));
        return true;
      },
      end(chunk?: Buffer | string) {
        if (chunk !== undefined) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8"));
        finish();
      },
    }) as unknown as ExpressResponse;

    handler(fakeReq as never, resObj, (err?: unknown) => {
      if (err) reject(err);
      else if (!settled) { statusCode = 404; finish(); }
    });
  });
}
