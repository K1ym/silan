/**
 * Silan v0.5 External Audited Memory MCP Admin API Client (7 routes) + Connection Snippet Builder.
 */

import { silanClient } from "./silanClient.ts";
import type { DaemonMemoryEntry } from "./silanTypes.ts";
import type { JsonRequester } from "./workspaceApi.ts";
import type {
  CreateMcpMemoryClientInput,
  ExternalProposalStatus,
  McpMemoryClient,
  MemoryExternalProposal,
  ResolveExternalMemoryProposalInput,
  UpdateMcpMemoryClientInput,
} from "../lib/v05Contracts.ts";

const enc = encodeURIComponent;

export function listMcpMemoryClients(
  requester: JsonRequester = silanClient,
): Promise<{ clients: McpMemoryClient[] }> {
  return requester.request("GET", "/api/mcp-memory/clients");
}

export function createMcpMemoryClient(
  body: CreateMcpMemoryClientInput,
  requester: JsonRequester = silanClient,
): Promise<{ client: McpMemoryClient; token: string }> {
  return requester.request("POST", "/api/mcp-memory/clients", body);
}

export function updateMcpMemoryClient(
  clientId: string,
  body: UpdateMcpMemoryClientInput,
  requester: JsonRequester = silanClient,
): Promise<{ client: McpMemoryClient }> {
  return requester.request("PATCH", `/api/mcp-memory/clients/${enc(clientId)}`, body);
}

export function revokeMcpMemoryClient(
  clientId: string,
  requester: JsonRequester = silanClient,
): Promise<{ client: McpMemoryClient }> {
  return requester.request("POST", `/api/mcp-memory/clients/${enc(clientId)}/revoke`, {});
}

export function deleteMcpMemoryClient(
  clientId: string,
  requester: JsonRequester = silanClient,
): Promise<{ client: McpMemoryClient }> {
  return requester.request("DELETE", `/api/mcp-memory/clients/${enc(clientId)}`);
}

export function listMcpMemoryProposals(
  opts?: { spaceId?: string | null; status?: ExternalProposalStatus; limit?: number },
  requester: JsonRequester = silanClient,
): Promise<{ proposals: MemoryExternalProposal[] }> {
  const params = new URLSearchParams();
  if (opts?.spaceId) params.set("spaceId", opts.spaceId);
  if (opts?.status) params.set("status", opts.status);
  if (opts?.limit !== undefined) params.set("limit", String(Math.max(1, Math.min(500, Math.floor(opts.limit)))));
  const q = params.toString();
  return requester.request("GET", `/api/mcp-memory/proposals${q ? `?${q}` : ""}`);
}

export function resolveMcpMemoryProposal(
  proposalId: string,
  body: ResolveExternalMemoryProposalInput,
  requester: JsonRequester = silanClient,
): Promise<{ proposal: MemoryExternalProposal; createdMemory?: DaemonMemoryEntry }> {
  return requester.request("POST", `/api/mcp-memory/proposals/${enc(proposalId)}/resolve`, body);
}

export interface McpMemoryConnectionSnippets {
  serverKey: string;
  isLoopbackOrigin: boolean;
  streamableHttpUrl: string;
  streamableHttpConfigJson: string;
  stdioCommand: string;
  stdioConfigJson: string;
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

function normalizeLoopbackOrigin(raw?: string): { origin: string; isLoopbackOrigin: boolean } {
  try {
    const u = new URL(raw?.trim() || "http://127.0.0.1:4731");
    if ((u.protocol === "http:" || u.protocol === "https:") && LOOPBACK_HOSTS.has(u.hostname.toLowerCase())) {
      return { origin: u.origin, isLoopbackOrigin: true };
    }
    return { origin: `http://127.0.0.1:${u.port || "4731"}`, isLoopbackOrigin: false };
  } catch {
    return { origin: "http://127.0.0.1:4731", isLoopbackOrigin: false };
  }
}

/** Generates loopback-safe Streamable HTTP & `silan mcp-memory serve` stdio snippets (tokens strictly in headers/env). */
export function buildMcpMemoryConnectionSnippets(opts: {
  origin?: string;
  token?: string;
  clientName?: string;
}): McpMemoryConnectionSnippets {
  const { origin: cleanOrigin, isLoopbackOrigin } = normalizeLoopbackOrigin(opts.origin);
  const slug = (opts.clientName ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32);
  const serverKey = slug ? `silan-memory-${slug}` : "silan-memory";
  const tokenVal = opts.token?.trim() || "<PASTE_SLNMCP_TOKEN>";
  const streamableHttpUrl = `${cleanOrigin}/mcp/memory`;
  const stdioCommand = `silan mcp-memory serve --url ${cleanOrigin}`;
  const streamableHttpConfigJson = JSON.stringify(
    { mcpServers: { [serverKey]: { url: streamableHttpUrl, headers: { Authorization: `Bearer ${tokenVal}` } } } },
    null,
    2,
  );
  const stdioConfigJson = JSON.stringify(
    { mcpServers: { [serverKey]: { command: "silan", args: ["mcp-memory", "serve", "--url", cleanOrigin], env: { SILAN_MCP_MEMORY_TOKEN: tokenVal } } } },
    null,
    2,
  );
  return { serverKey, isLoopbackOrigin, streamableHttpUrl, streamableHttpConfigJson, stdioCommand, stdioConfigJson };
}
