/**
 * Silan v0.4 Connectors, MCP, Multi-Machine Nodes & Wave E0 Model Fetch API Client (34 routes):
 * connectors (12), mcp (12), nodes & relay (9), fetchUpstreamModels (1 with 404/405 fallback).
 */

import { silanClient } from "./silanClient.ts";
import { SilanApiError } from "./silanTransport.ts";
import type { JsonRequester } from "./workspaceApi.ts";
import type {
  ConnectorAccount,
  ConnectorDraft,
  ConnectorItem,
  ConnectorOAuthCallbackBody,
  ConnectorOAuthStartBody,
  ConnectorSyncBody,
  CreateConnectorAccountBody,
  CreateMcpConnectorBody,
  DispatchConnectorDraftBody,
  ExecutionNode,
  FetchUpstreamModelsRequest,
  FetchUpstreamModelsResponse,
  McpCatalogEntry,
  McpConnectBody,
  McpConnectorConfig,
  McpDispatchBody,
  McpInvokeBody,
  McpOAuthCallbackBody,
  McpOAuthStartBody,
  McpToolDescriptor,
  NodeDispatchTaskBody,
  NodePairBody,
  NodePairTokenBody,
  NodePairTokenResponse,
  NodePublicIdentity,
  NodeTaskLease,
  RelayStatusResponse,
  StageConnectorDraftBody,
  SubmitNodeEnvelopeBody,
  UpdateMcpConnectorBody,
  UpstreamModelDescriptor,
} from "../lib/v04Contracts.ts";

const enc = encodeURIComponent;

// --- Email & Calendar Connectors (12) ---
export function createConnectorAccount(body: CreateConnectorAccountBody, requester: JsonRequester = silanClient): Promise<{ account: ConnectorAccount }> {
  return requester.request("POST", "/api/connectors/accounts", body);
}

export function listConnectorAccounts(opts?: { spaceId?: string | null }, requester: JsonRequester = silanClient): Promise<{ accounts: ConnectorAccount[] }> {
  const q = opts?.spaceId ? `?spaceId=${enc(opts.spaceId)}` : "";
  return requester.request("GET", `/api/connectors/accounts${q}`);
}

export function deleteConnectorAccount(
  accountId: string,
  requester: JsonRequester = silanClient,
): Promise<{ deleted: boolean; account: ConnectorAccount | null; cancelledEffects: number; purgedArtifacts: number }> {
  return requester.request("DELETE", `/api/connectors/accounts/${enc(accountId)}`);
}

export function startConnectorOAuth(accountId: string, body: ConnectorOAuthStartBody = {}, requester: JsonRequester = silanClient): Promise<Record<string, unknown>> {
  return requester.request("POST", `/api/connectors/accounts/${enc(accountId)}/oauth/start`, body);
}

export function completeConnectorOAuthCallback(accountId: string, body: ConnectorOAuthCallbackBody, requester: JsonRequester = silanClient): Promise<Record<string, unknown>> {
  return requester.request("POST", `/api/connectors/accounts/${enc(accountId)}/oauth/callback`, body);
}

export function syncConnectorAccount(
  spaceId: string,
  accountId: string,
  body: ConnectorSyncBody = {},
  requester: JsonRequester = silanClient,
): Promise<{ synced: boolean; syncState: Record<string, unknown>; items: ConnectorItem[]; [key: string]: unknown }> {
  return requester.request("POST", `/api/spaces/${enc(spaceId)}/connectors/${enc(accountId)}/sync`, body);
}

export function listConnectorItems(
  spaceId: string,
  accountId: string,
  opts?: { limit?: number },
  requester: JsonRequester = silanClient,
): Promise<{ items: ConnectorItem[] }> {
  const q = opts?.limit !== undefined ? `?limit=${Math.max(1, Math.floor(opts.limit))}` : "";
  return requester.request("GET", `/api/spaces/${enc(spaceId)}/connectors/${enc(accountId)}/items${q}`);
}

export function getConnectorItem(spaceId: string, accountId: string, itemId: string, requester: JsonRequester = silanClient): Promise<{ item: ConnectorItem; body: unknown }> {
  return requester.request("GET", `/api/spaces/${enc(spaceId)}/connectors/${enc(accountId)}/items/${enc(itemId)}`);
}

export function listConnectorDrafts(spaceId: string, accountId: string, requester: JsonRequester = silanClient): Promise<{ drafts: ConnectorDraft[] }> {
  return requester.request("GET", `/api/spaces/${enc(spaceId)}/connectors/${enc(accountId)}/drafts`);
}

export function saveConnectorDraft(spaceId: string, accountId: string, body: StageConnectorDraftBody, requester: JsonRequester = silanClient): Promise<{ draft: ConnectorDraft }> {
  return requester.request("POST", `/api/spaces/${enc(spaceId)}/connectors/${enc(accountId)}/drafts`, body);
}

export function stageConnectorDraft(
  spaceId: string,
  accountId: string,
  body: StageConnectorDraftBody,
  requester: JsonRequester = silanClient,
): Promise<{ staged: boolean; draft: ConnectorDraft; effectId: string; state: string; canonicalSha256: string; confirmationCard: Record<string, unknown> }> {
  return requester.request("POST", `/api/spaces/${enc(spaceId)}/connectors/${enc(accountId)}/stage`, body);
}

export function dispatchConnectorDraft(
  spaceId: string,
  accountId: string,
  body: DispatchConnectorDraftBody,
  requester: JsonRequester = silanClient,
): Promise<{ dispatched: boolean; draft: ConnectorDraft; effectId: string; state: string; statusCode: number }> {
  return requester.request("POST", `/api/spaces/${enc(spaceId)}/connectors/${enc(accountId)}/dispatch`, body);
}

// --- MCP Catalog, Connectors, OAuth & Tool Invocation (12) ---
export function searchMcpCatalog(opts?: { q?: string; category?: string; registryUrl?: string }, requester: JsonRequester = silanClient): Promise<{ entries: McpCatalogEntry[] }> {
  const params = new URLSearchParams();
  if (opts?.q) params.set("q", opts.q);
  if (opts?.category) params.set("category", opts.category);
  if (opts?.registryUrl) params.set("registryUrl", opts.registryUrl);
  const qs = params.toString();
  return requester.request("GET", `/api/mcp/catalog${qs ? `?${qs}` : ""}`);
}

export function listMcpConnectors(opts?: { spaceId?: string | null; includeArchived?: boolean }, requester: JsonRequester = silanClient): Promise<{ connectors: McpConnectorConfig[] }> {
  const params = new URLSearchParams();
  if (opts?.spaceId) params.set("spaceId", opts.spaceId);
  if (opts?.includeArchived) params.set("includeArchived", "true");
  const qs = params.toString();
  return requester.request("GET", `/api/mcp/connectors${qs ? `?${qs}` : ""}`);
}

export function createMcpConnector(body: CreateMcpConnectorBody, requester: JsonRequester = silanClient): Promise<{ connector: McpConnectorConfig }> {
  return requester.request("POST", "/api/mcp/connectors", body);
}

export function updateMcpConnector(connectorId: string, body: UpdateMcpConnectorBody, requester: JsonRequester = silanClient): Promise<{ connector: McpConnectorConfig }> {
  return requester.request("PATCH", `/api/mcp/connectors/${enc(connectorId)}`, body);
}

export function deleteMcpConnector(connectorId: string, requester: JsonRequester = silanClient): Promise<{ deleted: boolean; connector: McpConnectorConfig }> {
  return requester.request("DELETE", `/api/mcp/connectors/${enc(connectorId)}`);
}

export function connectMcpConnector(connectorId: string, body: McpConnectBody, requester: JsonRequester = silanClient): Promise<Record<string, unknown>> {
  return requester.request("POST", `/api/mcp/connectors/${enc(connectorId)}/connect`, body);
}

export function disconnectMcpConnector(
  connectorId: string,
  body: McpConnectBody,
  requester: JsonRequester = silanClient,
): Promise<{ disconnected: boolean; connectorId: string; spaceId: string }> {
  return requester.request("POST", `/api/mcp/connectors/${enc(connectorId)}/disconnect`, body);
}

export function startMcpOAuth(connectorId: string, body: McpOAuthStartBody, requester: JsonRequester = silanClient): Promise<Record<string, unknown>> {
  return requester.request("POST", `/api/mcp/connectors/${enc(connectorId)}/oauth/start`, body);
}

export function completeMcpOAuthCallback(connectorId: string, body: McpOAuthCallbackBody, requester: JsonRequester = silanClient): Promise<Record<string, unknown>> {
  return requester.request("POST", `/api/mcp/connectors/${enc(connectorId)}/oauth/callback`, body);
}

export function listMcpConnectorTools(
  connectorId: string,
  spaceId: string,
  requester: JsonRequester = silanClient,
): Promise<{ connectorId: string; spaceId: string; tools: McpToolDescriptor[] }> {
  return requester.request("GET", `/api/mcp/connectors/${enc(connectorId)}/tools?spaceId=${enc(spaceId)}`);
}

export function invokeMcpTool(spaceId: string, connectorId: string, body: McpInvokeBody, requester: JsonRequester = silanClient): Promise<Record<string, unknown>> {
  return requester.request("POST", `/api/spaces/${enc(spaceId)}/mcp/${enc(connectorId)}/invoke`, body);
}

export function dispatchMcpTool(spaceId: string, connectorId: string, body: McpDispatchBody, requester: JsonRequester = silanClient): Promise<Record<string, unknown>> {
  return requester.request("POST", `/api/spaces/${enc(spaceId)}/mcp/${enc(connectorId)}/dispatch`, body);
}

// --- Multi-Machine Execution Nodes & Standby Relay (9) ---
export function issueNodePairToken(body: NodePairTokenBody, requester: JsonRequester = silanClient): Promise<NodePairTokenResponse> {
  return requester.request("POST", "/api/nodes/pair-token", body);
}

export function pairExecutionNode(body: NodePairBody, requester: JsonRequester = silanClient): Promise<{ node: ExecutionNode; primaryIdentity: NodePublicIdentity }> {
  return requester.request("POST", "/api/nodes/pair", body);
}

export function listExecutionNodes(
  opts?: { spaceId?: string | null; includeRevoked?: boolean },
  requester: JsonRequester = silanClient,
): Promise<{ nodes: ExecutionNode[]; primaryIdentity?: NodePublicIdentity }> {
  const params = new URLSearchParams();
  if (opts?.spaceId) params.set("spaceId", opts.spaceId);
  if (opts?.includeRevoked) params.set("includeRevoked", "true");
  const qs = params.toString();
  return requester.request("GET", `/api/nodes${qs ? `?${qs}` : ""}`);
}

export function revokeExecutionNode(nodeId: string, requester: JsonRequester = silanClient): Promise<{ node: ExecutionNode; revokedLeaseIds: string[] }> {
  return requester.request("POST", `/api/nodes/${enc(nodeId)}/revoke`, {});
}

export function deleteExecutionNode(
  nodeId: string,
  requester: JsonRequester = silanClient,
): Promise<{ forgotten: boolean; nodeId: string; purgedLeases: number; purgedArtifacts: number }> {
  return requester.request("DELETE", `/api/nodes/${enc(nodeId)}`);
}

export function dispatchNodeTask(spaceId: string, body: NodeDispatchTaskBody, requester: JsonRequester = silanClient): Promise<{ lease: NodeTaskLease; delivery: string }> {
  return requester.request("POST", `/api/spaces/${enc(spaceId)}/nodes/dispatch`, body);
}

export function submitNodeLeaseEnvelope(
  spaceId: string,
  leaseId: string,
  body: SubmitNodeEnvelopeBody,
  requester: JsonRequester = silanClient,
): Promise<{ ok: boolean; leaseId: string | null; status: string; cursorSeq: number; resultDigestSha256?: string }> {
  return requester.request("POST", `/api/spaces/${enc(spaceId)}/nodes/leases/${enc(leaseId)}/submit`, { envelope: body.envelope });
}

export function listNodeLeases(spaceId: string, opts?: { includeResults?: boolean }, requester: JsonRequester = silanClient): Promise<{ leases: NodeTaskLease[] }> {
  const qs = opts?.includeResults ? "?includeResults=true" : "";
  return requester.request("GET", `/api/spaces/${enc(spaceId)}/nodes/leases${qs}`);
}

export function getRelayStatus(requester: JsonRequester = silanClient): Promise<RelayStatusResponse> {
  return requester.request("GET", "/api/relay/status");
}

// --- Wave E0 Upstream Model Discovery (1) ---
function legacyUnsupportedStatus(err: unknown): number | null {
  if (err instanceof SilanApiError && (err.status === 404 || err.status === 405)) return err.status;
  if (typeof err === "object" && err !== null && "status" in err) {
    const status = (err as { status?: unknown }).status;
    if (status === 404 || status === 405) return status;
  }
  return null;
}

export async function fetchUpstreamModels(body: FetchUpstreamModelsRequest, requester: JsonRequester = silanClient): Promise<FetchUpstreamModelsResponse> {
  const payload: FetchUpstreamModelsRequest = {
    baseUrl: body.baseUrl,
    ...(body.apiFormat ? { apiFormat: body.apiFormat } : {}),
    ...(body.apiKey ? { apiKey: body.apiKey } : {}),
    ...(body.secretName ? { secretName: body.secretName } : {}),
    ...(body.providerId ? { providerId: body.providerId } : {}),
  };
  try {
    const res = await requester.request<{
      supported?: boolean;
      models?: UpstreamModelDescriptor[];
      fetchedAtMs?: number;
      apiFormat?: FetchUpstreamModelsResponse["apiFormat"];
      reason?: string;
    }>("POST", "/api/settings/model/fetch-models", payload);
    return {
      supported: res.supported ?? true,
      models: Array.isArray(res.models) ? res.models : [],
      ...(typeof res.fetchedAtMs === "number" ? { fetchedAtMs: res.fetchedAtMs } : {}),
      ...(res.apiFormat ? { apiFormat: res.apiFormat } : {}),
      ...(res.reason ? { reason: res.reason } : {}),
    };
  } catch (err) {
    const status = legacyUnsupportedStatus(err);
    if (status !== null) {
      return { supported: false, models: [], reason: `legacy_daemon_http_${status}` };
    }
    throw err;
  }
}
