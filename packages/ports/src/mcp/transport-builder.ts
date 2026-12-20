import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { McpConnectorConfig } from "../../../contracts/src/index.ts";
import type { CapToken, Microkernel } from "../../../kernel/src/index.ts";
import { zeroBuffer, type CredentialVault } from "../../../secrets/src/index.ts";
import { createSsrfSafeFetch, resolveAndValidateHost, type NetDnsLookupFn } from "../net/index.ts";
import type { SpaceVaultOAuthClientProvider } from "./oauth-provider.ts";

export const MCP_CONNECTOR_PORT_ID = "mcp-connector-port";
export const MCP_EXTERNAL_SINK_ID = "mcp_external_tool";

export const sha256Hex = (text: string): string => crypto.createHash("sha256").update(text, "utf8").digest("hex");

export class McpPortError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, message: string, status = 400) {
    super(message);
    this.name = "McpPortError";
    this.code = code;
    this.status = status;
  }
}

export function computeConnectorTargetDigest(connector: McpConnectorConfig): string {
  const sortedEnvRefs: Record<string, string> = {};
  for (const k of Object.keys(connector.envSecretRefs).sort()) {
    sortedEnvRefs[k] = connector.envSecretRefs[k];
  }
  return sha256Hex(
    JSON.stringify({
      transport: connector.transport,
      command: connector.command,
      args: connector.args,
      endpointUrl: connector.endpointUrl,
      envSecretRefs: sortedEnvRefs,
      oauthConfig: connector.oauthConfig,
    }),
  );
}

export function mintMcpEffectCap(kernel: Microkernel, spaceId: string, compartmentId: string, ttlMs = 300_000): CapToken {
  const bootNow = kernel.clock.bootNowMs();
  return {
    id: `cap_mcp_${crypto.randomUUID().slice(0, 12)}`,
    issuer: MCP_CONNECTOR_PORT_ID,
    subject: spaceId,
    compartment: compartmentId,
    allowedActions: [{ right: "Export", target: MCP_EXTERNAL_SINK_ID, purpose: "external_effect", worldScope: "real" }],
    issuedEpoch: kernel.getAuthorityEpoch(),
    execExpiresBootMs: bootNow + ttlMs,
    kekExpiresBootMs: bootNow + ttlMs,
    worldScope: "real",
    maxDisclosureBits: 0,
  };
}

export async function buildScopedMcpTransport(params: {
  connector: McpConnectorConfig;
  spaceId: string;
  vault: CredentialVault;
  daemonHost: string;
  daemonPort: number;
  localAllowlist?: readonly string[];
  dnsLookup?: NetDnsLookupFn;
  authProvider?: SpaceVaultOAuthClientProvider;
}): Promise<{ transport: StdioClientTransport | StreamableHTTPClientTransport; tempCwd: string | null }> {
  const { connector, spaceId, vault, daemonHost, daemonPort, localAllowlist, dnsLookup, authProvider } = params;

  if (connector.transport === "stdio") {
    if (!connector.command) throw new McpPortError("MissingCommand", "stdio connector missing command", 400);
    const tempCwd = fs.mkdtempSync(path.join(os.tmpdir(), "silan-mcp-stdio-"));
    fs.chmodSync(tempCwd, 0o700);
    const env: Record<string, string> = {
      PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
      HOME: tempCwd,
      TMPDIR: tempCwd,
      LANG: process.env.LANG ?? "C.UTF-8",
    };
    const secretBufs: Buffer[] = [];
    try {
      for (const [envVar, secretName] of Object.entries(connector.envSecretRefs)) {
        const resolved = await vault.resolveSecretValue({ name: secretName, callerSpaceId: spaceId, allowGlobal: false });
        const buf = Buffer.from(resolved.value, "utf8");
        secretBufs.push(buf);
        env[envVar] = buf.toString("utf8");
      }
      const transport = new StdioClientTransport({
        command: connector.command,
        args: [...connector.args],
        env,
        cwd: tempCwd,
        stderr: "pipe",
      });
      return { transport, tempCwd };
    } catch (err) {
      fs.rmSync(tempCwd, { recursive: true, force: true });
      throw err;
    } finally {
      for (const b of secretBufs) zeroBuffer(b);
    }
  }

  if (!connector.endpointUrl) throw new McpPortError("MissingEndpointUrl", "streamable_http connector missing endpointUrl", 400);
  const u = new URL(connector.endpointUrl);
  const port = u.port ? Number(u.port) : u.protocol === "https:" ? 443 : 80;
  await resolveAndValidateHost({ scheme: u.protocol, hostname: u.hostname, port, daemonHost, daemonPort, localAllowlist, dnsLookup });
  const ssrfFetch = createSsrfSafeFetch({ daemonHost, daemonPort, localAllowlist, dnsLookup });
  const transport = new StreamableHTTPClientTransport(u, {
    fetch: ssrfFetch,
    authProvider,
    redirectPolicy: "follow",
    reconnectionOptions: {
      maxReconnectionDelay: 10_000,
      initialReconnectionDelay: 500,
      reconnectionDelayGrowFactor: 1.5,
      maxRetries: 2,
    },
  });
  return { transport, tempCwd: null };
}
