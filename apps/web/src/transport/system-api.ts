import type {
  BackupCreateResult,
  DaemonHealthCapabilities,
  ExecutionNode,
  ExecutionPolicyFieldSources,
  ExecutionPolicySettings,
  ExecutionPolicySource,
  ExecutionPolicyStateResponse,
  ExecutionPolicyTransitionReceipt,
  FetchGatewayModelsInput,
  FetchGatewayModelsResult,
  ImeDeviceSession,
  ImePairingGrantResponse,
  ImeScope,
  McpMemoryClient,
  NodeCapCeiling,
  OpenExportSummary,
  ParsedSpendBudgetConfig,
  PrivacyDevicesResponse,
  RuntimeModelSettings,
  S2AuthorizationMode,
  SecretKind,
  SecretMetadata,
  Space,
  SpendBudgetConfigInput,
  UpdateExecutionPolicyBody,
} from "@silan/contracts";
import {
  SilanApiError,
  buildQueryString,
  clampInt,
  fetchJson,
  requestRaw,
} from "./http.ts";
import type { SpendSummaryResponse } from "./types.ts";

// --- IME Pairing & Privacy Device Inventory ---

export interface CreateImePairingTokenInput {
  readonly origin?: string;
  readonly scopes?: readonly ImeScope[];
  readonly allowedSpaceIds?: readonly string[];
  readonly deviceLabel?: string;
  readonly ttlMs?: number;
}

export interface RevokeImeDeviceOptions {
  readonly shredCompartment?: boolean;
  readonly bumpGlobalKernelEpoch?: boolean;
}

export interface RevokeImeDeviceResponse {
  readonly deviceId?: string;
  readonly revokedEpoch: number;
  readonly compartmentId?: string;
  readonly shredded: boolean;
  readonly shredOutcome: unknown;
}

// --- Compute Nodes, Relay Takeover & Standby Inbox ---

export interface NodePublicIdentityView {
  readonly pubId: string;
  readonly ed25519PubB64: string;
  readonly x25519PubB64: string;
}

export interface ListNodesResponse {
  readonly nodes: ExecutionNode[];
  readonly primaryIdentity?: NodePublicIdentityView;
}

export interface CreateNodePairTokenInput {
  readonly allowedSpaceIds: readonly string[];
  readonly capCeiling?: Partial<NodeCapCeiling>;
  readonly ttlSeconds?: number;
  readonly allowPrivateLan?: boolean;
  readonly localAllowlist?: readonly string[];
}

export interface NodePairTokenResponse {
  readonly pairToken: string;
  readonly expiresAtMs: number;
  readonly allowedSpaceIds: string[];
  readonly allowPrivateLan: boolean;
  readonly localAllowlist: string[];
  readonly capCeiling: NodeCapCeiling;
  readonly primaryIdentity: NodePublicIdentityView;
}

export interface RevokeNodeResponse {
  readonly node: ExecutionNode;
  readonly revokedLeaseIds: string[];
}

export interface DeleteNodeResponse {
  readonly forgotten: boolean;
  readonly nodeId: string;
  readonly purgedLeases: number;
  readonly purgedArtifacts: number;
}

export interface RelayTakeoverStateView {
  readonly relayOrigin: string;
  readonly relayUrl: string;
  readonly role: "primary_host";
  readonly state: "active" | "replaced" | "disconnected";
  readonly fencingToken: number;
  readonly authorityEpoch: number;
  readonly replacedByFencingToken?: number;
  readonly replacedByDeviceLabel?: string;
  readonly sessionId?: string;
  readonly autoReconnectStopped: boolean;
  readonly lastCursorSeq: number;
  readonly updatedAtMs: number;
}

export interface NodeRelayStatusResponse {
  readonly ok: boolean;
  readonly activeRelaySubscriptions: string[];
  readonly connectedDirectNodes: string[];
  readonly primaryPubId: string;
  readonly relaySessions: RelayTakeoverStateView[];
  readonly standbyInboxCount: number;
  readonly anyAutoReconnectStopped: boolean;
}

export interface ReclaimNodeRelayInput {
  readonly relayUrl: string;
  readonly deviceLabel?: string;
  readonly allowPrivateLan?: boolean;
  readonly localAllowlist?: readonly string[];
}

export interface ReclaimNodeRelayResponse {
  readonly ok: boolean;
  readonly session: RelayTakeoverStateView;
}

export interface StandbyInboxItemView {
  readonly id: string;
  readonly msgType: "STANDBY_MESSAGE" | "STANDBY_STOP";
  readonly senderPubId: string;
  readonly senderLabel?: string;
  readonly spaceId: string | null;
  readonly leaseId: string | null;
  readonly fencingToken: number;
  readonly authorityEpoch: number;
  readonly seqNo: number;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly receivedAtMs: number;
  readonly ackedAtMs: number | null;
  readonly ackEnvelopeId: string | null;
  readonly status: "received" | "acked";
}

export interface StandbyInboxResponse {
  readonly ok: boolean;
  readonly persistence: "in_memory_ephemeral";
  readonly items: StandbyInboxItemView[];
}

// --- Privacy Control Center Audit ---

export interface PrivacyAuditMemoryAccessEntry {
  readonly id: number;
  readonly tsMs: number;
  readonly actorId: string;
  readonly operation: string;
  readonly layer: string;
  readonly callerSpaceId: string | null;
  readonly callerConversationId: string | null;
  readonly targetMemoryId: string | null;
  readonly targetSpaceId: string | null;
  readonly targetCompartmentId: string | null;
  readonly crossSpace: boolean;
  readonly allowed: boolean;
  readonly resultCount: number;
  readonly clientId?: string | null;
  readonly toolName?: string | null;
}

export interface PrivacyAuditFileEffect {
  readonly effectId: string;
  readonly state: string;
  readonly effectiveClass: string;
  readonly sinkId: string;
  readonly targetPath: string | null;
  readonly authorizeEpoch: number | null;
  readonly outcomeDetail: string | null;
}

export interface PrivacyAuditPendingShred {
  readonly compartmentId: string;
  readonly spaceId: string | null;
  readonly pendingRecordIds: readonly string[];
  readonly requestedAtMs: number;
  readonly updatedAtMs: number;
}

export interface PrivacyAuditSpaceCompartment {
  readonly spaceId: string;
  readonly spaceName: string;
  readonly spaceStatus: string;
  readonly lifecycleState: string;
  readonly compartmentId: string;
  readonly activeLegalHolds: number;
  readonly pendingShred: boolean;
}

export interface PrivacyAuditBotCompartment {
  readonly botId: string;
  readonly botName: string;
  readonly handle: string;
  readonly lifecycleState: string;
  readonly compartmentId: string;
  readonly activeLegalHolds: number;
  readonly pendingShred: boolean;
}

export interface PrivacyAuditResponse {
  readonly auditedAtMs: number;
  readonly ring0ChainValid: boolean;
  readonly authorityEpoch: number;
  readonly imeAuthorityEpoch: number;
  readonly imeDevices: ImeDeviceSession[];
  readonly mcpMemoryClients: McpMemoryClient[];
  readonly memoryAccessLog: PrivacyAuditMemoryAccessEntry[];
  readonly spend: SpendSummaryResponse;
  readonly fileEffects: PrivacyAuditFileEffect[];
  readonly pendingShredCompartments: PrivacyAuditPendingShred[];
  readonly compartments: PrivacyAuditSpaceCompartment[];
  readonly botCompartments: PrivacyAuditBotCompartment[];
}

// --- Secrets Vault & Leak Scanner ---

export interface StoreSecretRequest {
  readonly name: string;
  readonly value?: string;
  readonly externalRef?: string;
  readonly spaceId?: string | null;
  readonly kind?: SecretKind;
}

export interface RotateSecretRequest {
  readonly value?: string;
  readonly externalRef?: string;
  readonly callerSpaceId?: string | null;
}

export interface SecretScanFindingView {
  readonly kind: string;
  readonly start: number;
  readonly end: number;
  readonly maskedPreview: string;
  readonly secretName?: string;
}

export interface SecretScanResultView {
  readonly clean: boolean;
  readonly findings: SecretScanFindingView[];
}

// --- Backup, Open Export, Pre-Upgrade Snapshots & System Lock ---

export interface BackupExportRequest {
  readonly outputPath: string;
  readonly passphrase: string;
  readonly includeSecrets: boolean;
  readonly confirmIncludeSecrets: boolean;
  readonly scryptN?: number;
}

export interface BackupDownloadRequest {
  readonly passphrase: string;
  readonly includeSecrets: boolean;
  readonly confirmIncludeSecrets: boolean;
  readonly scryptN?: number;
}

export interface BackupDownloadResult {
  readonly blob: Blob;
  readonly filename: string;
  readonly sha256: string | null;
  readonly bytes: number;
}

export interface UpgradeSnapshotSummaryView {
  readonly snapshotId: string;
  readonly fromVersion: string;
  readonly toVersion: string;
  readonly createdAtMs: number;
  readonly entriesCount: number;
  readonly summary: {
    readonly sqliteCount: number;
    readonly secretCount: number;
    readonly artifactCount?: number;
    readonly totalBytes: number;
  };
  readonly prunedSnapshotIds?: readonly string[];
}

export interface UpgradeSnapshotRollbackResponse {
  readonly ok: boolean;
  readonly staged: boolean;
  readonly restartRequired: boolean;
  readonly snapshotId: string;
  readonly stagedAtMs: number;
  readonly rollback: {
    readonly snapshotId: string;
    readonly fromVersion: string;
    readonly toVersion: string;
    readonly restoredEntries: number;
    readonly verifiedChecksums: number;
    readonly sqliteIntegrityChecked: number;
  };
  readonly notice: string;
}

export interface SystemLockResponse {
  readonly ok: true;
  readonly locked: true;
  readonly lockEpoch: number;
  readonly lockedAtMs: number;
}

// --- Sovereign Execution Policy & Live Health Capabilities (v0.5.9) ---

export type ExecutionPolicyState = ExecutionPolicyStateResponse;
export type ExecutionPolicyUpdateInput = UpdateExecutionPolicyBody;
export type ApiHealthCapabilities = DaemonHealthCapabilities;
export type {
  ExecutionPolicyFieldSources,
  ExecutionPolicySettings,
  ExecutionPolicySource,
  ExecutionPolicyTransitionReceipt,
  S2AuthorizationMode,
};

export interface ApiHealthStatus {
  readonly ok: boolean;
  readonly status: string;
  readonly version: string;
  readonly chainValid: boolean;
  readonly startupPhases?: Readonly<Record<string, unknown>>;
  readonly reconciledCount: number;
  readonly authorizationMode: S2AuthorizationMode;
  readonly enableDetachedRuns: boolean;
  readonly executionPolicySource?: ExecutionPolicySource;
  readonly executionPolicySources?: ExecutionPolicyFieldSources;
  readonly capabilities?: ApiHealthCapabilities;
}

export interface ExecutionPolicyLockedConflictBody {
  readonly error?: string;
  readonly code?: string;
  readonly policy?: ExecutionPolicySettings;
  readonly source?: ExecutionPolicySource;
  readonly fieldSources?: ExecutionPolicyFieldSources;
  readonly lockedFields?: {
    readonly authorizationMode: boolean;
    readonly enableDetachedRuns: boolean;
  };
}

export const EXECUTION_POLICY_CHANGED_EVENT = "silan:execution-policy-changed" as const;

export function notifyExecutionPolicyChanged(state?: ExecutionPolicyState): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<ExecutionPolicyState | undefined>(EXECUTION_POLICY_CHANGED_EVENT, {
      detail: state,
    }),
  );
}

export function getExecutionPolicy(): Promise<ExecutionPolicyState> {
  return fetchJson<ExecutionPolicyState>("/api/settings/execution-policy");
}

export function updateExecutionPolicy(
  body: ExecutionPolicyUpdateInput,
): Promise<ExecutionPolicyState> {
  const payload: ExecutionPolicyUpdateInput = {};
  if (body.authorizationMode !== undefined) payload.authorizationMode = body.authorizationMode;
  if (body.enableDetachedRuns !== undefined) payload.enableDetachedRuns = body.enableDetachedRuns;
  return fetchJson<ExecutionPolicyState>("/api/settings/execution-policy", {
    method: "PUT",
    body: JSON.stringify(payload),
  });
}

export function getApiHealth(): Promise<ApiHealthStatus> {
  return fetchJson<ApiHealthStatus>("/api/health");
}

function parseFilenameFromDisposition(header: string | null): string {
  if (!header) return "silan-backup.slnbk";
  const match = /filename="([^"]+)"/i.exec(header);
  return match?.[1] || "silan-backup.slnbk";
}

export const systemApi = {
  // --- Spaces (for node pairing scope selection) ---
  async listSpaces(): Promise<Space[]> {
    const res = await fetchJson<{ spaces?: Space[] }>("/api/spaces");
    return res.spaces ?? [];
  },

  // --- IME Pairing & Privacy Devices ---
  createImePairingToken(input: CreateImePairingTokenInput): Promise<ImePairingGrantResponse> {
    const body: Record<string, unknown> = {};
    if (input.origin !== undefined) body.origin = input.origin;
    if (input.scopes !== undefined) body.scopes = [...input.scopes];
    if (input.allowedSpaceIds !== undefined) body.allowedSpaceIds = [...input.allowedSpaceIds];
    if (input.deviceLabel !== undefined) body.deviceLabel = input.deviceLabel;
    if (input.ttlMs !== undefined) body.ttlMs = input.ttlMs;
    return fetchJson<ImePairingGrantResponse>("/api/auth/pairing-token", {
      method: "POST",
      body: JSON.stringify(body),
    });
  },

  listPrivacyDevices(includeRevoked = false): Promise<PrivacyDevicesResponse> {
    const qs = buildQueryString({ includeRevoked });
    return fetchJson<PrivacyDevicesResponse>(`/api/privacy/devices${qs}`);
  },

  revokeImeDevice(
    deviceId: string,
    opts?: RevokeImeDeviceOptions,
  ): Promise<RevokeImeDeviceResponse> {
    return fetchJson<RevokeImeDeviceResponse>(
      `/api/privacy/devices/${encodeURIComponent(deviceId)}/revoke`,
      {
        method: "POST",
        body: JSON.stringify({
          shredCompartment: opts?.shredCompartment ?? false,
          bumpGlobalKernelEpoch: opts?.bumpGlobalKernelEpoch ?? false,
        }),
      },
    );
  },

  getPrivacyAudit(opts?: {
    limit?: number;
    order?: "asc" | "desc";
  }): Promise<PrivacyAuditResponse> {
    const qs = buildQueryString({
      limit: opts?.limit !== undefined ? clampInt(opts.limit, 1, 500) : undefined,
      order: opts?.order,
    });
    return fetchJson<PrivacyAuditResponse>(`/api/privacy/audit${qs}`);
  },

  // --- Compute Nodes, Relay & Standby Inbox ---
  listNodes(opts?: { spaceId?: string; includeRevoked?: boolean }): Promise<ListNodesResponse> {
    const qs = buildQueryString({
      spaceId: opts?.spaceId,
      includeRevoked: opts?.includeRevoked ? true : undefined,
    });
    return fetchJson<ListNodesResponse>(`/api/nodes${qs}`);
  },

  createNodePairToken(input: CreateNodePairTokenInput): Promise<NodePairTokenResponse> {
    const body: Record<string, unknown> = {
      allowedSpaceIds: [...input.allowedSpaceIds],
    };
    if (input.capCeiling !== undefined) body.capCeiling = input.capCeiling;
    if (input.ttlSeconds !== undefined) body.ttlSeconds = input.ttlSeconds;
    if (input.allowPrivateLan !== undefined) body.allowPrivateLan = input.allowPrivateLan;
    if (input.localAllowlist !== undefined) body.localAllowlist = [...input.localAllowlist];
    return fetchJson<NodePairTokenResponse>("/api/nodes/pair-token", {
      method: "POST",
      body: JSON.stringify(body),
    });
  },

  revokeNode(nodeId: string): Promise<RevokeNodeResponse> {
    return fetchJson<RevokeNodeResponse>(`/api/nodes/${encodeURIComponent(nodeId)}/revoke`, {
      method: "POST",
    });
  },

  deleteNode(nodeId: string): Promise<DeleteNodeResponse> {
    return fetchJson<DeleteNodeResponse>(`/api/nodes/${encodeURIComponent(nodeId)}`, {
      method: "DELETE",
    });
  },

  getNodeRelayStatus(): Promise<NodeRelayStatusResponse> {
    return fetchJson<NodeRelayStatusResponse>("/api/nodes/relay-status");
  },

  reclaimNodeRelay(input: ReclaimNodeRelayInput): Promise<ReclaimNodeRelayResponse> {
    const body: Record<string, unknown> = { relayUrl: input.relayUrl };
    if (input.deviceLabel !== undefined) body.deviceLabel = input.deviceLabel;
    if (input.allowPrivateLan !== undefined) body.allowPrivateLan = input.allowPrivateLan;
    if (input.localAllowlist !== undefined) body.localAllowlist = [...input.localAllowlist];
    return fetchJson<ReclaimNodeRelayResponse>("/api/nodes/relay/reclaim", {
      method: "POST",
      body: JSON.stringify(body),
    });
  },

  listStandbyInbox(opts?: { spaceId?: string; limit?: number }): Promise<StandbyInboxResponse> {
    const qs = buildQueryString({
      spaceId: opts?.spaceId,
      limit: opts?.limit !== undefined ? clampInt(opts.limit, 1, 256) : undefined,
    });
    return fetchJson<StandbyInboxResponse>(`/api/nodes/standby-inbox${qs}`);
  },

  // --- Runtime Model Settings, Custom Gateways, Spend & Budget ---
  getModelSettings(): Promise<{
    settings: RuntimeModelSettings;
    activeDefaultModel: { provider: string; modelId: string } | null;
  }> {
    return fetchJson("/api/settings/model");
  },

  saveModelSettings(settings: RuntimeModelSettings): Promise<{
    settings: RuntimeModelSettings;
    activeDefaultModel: { provider: string; modelId: string } | null;
  }> {
    return fetchJson("/api/settings/model", {
      method: "PUT",
      body: JSON.stringify(settings),
    });
  },

  fetchGatewayModels(input: FetchGatewayModelsInput): Promise<FetchGatewayModelsResult> {
    return fetchJson<FetchGatewayModelsResult>("/api/settings/model/fetch-models", {
      method: "POST",
      body: JSON.stringify(input),
    });
  },

  getSpend(opts?: { spaceId?: string; day?: string }): Promise<SpendSummaryResponse> {
    const qs = buildQueryString({ spaceId: opts?.spaceId, day: opts?.day });
    return fetchJson<SpendSummaryResponse>(`/api/spend${qs}`);
  },

  updateSpendBudget(config: SpendBudgetConfigInput): Promise<{ budget: ParsedSpendBudgetConfig }> {
    return fetchJson<{ budget: ParsedSpendBudgetConfig }>("/api/spend/budget", {
      method: "PUT",
      body: JSON.stringify(config),
    });
  },

  // --- Secrets Vault & Leak Scanner ---
  async listSecrets(opts?: {
    spaceId?: string | null;
    includeGlobal?: boolean;
    includeRevoked?: boolean;
  }): Promise<SecretMetadata[]> {
    const includeGlobal = opts?.includeGlobal ?? true;
    const qs = buildQueryString({
      spaceId: opts?.spaceId ?? undefined,
      includeGlobal: includeGlobal ? true : undefined,
      includeRevoked: opts?.includeRevoked ? true : undefined,
    });
    const res = await fetchJson<{ secrets?: SecretMetadata[] }>(`/api/secrets${qs}`);
    return res.secrets ?? [];
  },

  storeSecret(input: StoreSecretRequest): Promise<{ secret: SecretMetadata }> {
    const body: Record<string, unknown> = {
      name: input.name,
      spaceId: input.spaceId ?? null,
      kind: input.kind ?? "api_key",
    };
    if (input.value !== undefined) body.value = input.value;
    if (input.externalRef !== undefined) body.externalRef = input.externalRef;
    return fetchJson<{ secret: SecretMetadata }>("/api/secrets", {
      method: "POST",
      body: JSON.stringify(body),
    });
  },

  rotateSecret(secretId: string, input: RotateSecretRequest): Promise<{ secret: SecretMetadata }> {
    const body: Record<string, unknown> = {
      callerSpaceId: input.callerSpaceId ?? null,
    };
    if (input.value !== undefined) body.value = input.value;
    if (input.externalRef !== undefined) body.externalRef = input.externalRef;
    return fetchJson<{ secret: SecretMetadata }>(
      `/api/secrets/${encodeURIComponent(secretId)}/rotate`,
      {
        method: "POST",
        body: JSON.stringify(body),
      },
    );
  },

  revokeSecret(secretId: string, callerSpaceId?: string | null): Promise<{ secret: SecretMetadata }> {
    const qs = buildQueryString({ callerSpaceId: callerSpaceId || undefined });
    return fetchJson<{ secret: SecretMetadata }>(
      `/api/secrets/${encodeURIComponent(secretId)}${qs}`,
      { method: "DELETE" },
    );
  },

  scanTextForSecrets(input: {
    text: string;
    spaceId?: string | null;
  }): Promise<SecretScanResultView> {
    const body: Record<string, unknown> = { text: input.text };
    if (input.spaceId !== undefined) body.spaceId = input.spaceId;
    return fetchJson<SecretScanResultView>("/api/secrets/scan", {
      method: "POST",
      body: JSON.stringify(body),
    });
  },

  // --- Backup, Open Export & Pre-Upgrade Snapshots ---
  exportEncryptedBackup(input: BackupExportRequest): Promise<{ backup: BackupCreateResult }> {
    return fetchJson<{ backup: BackupCreateResult }>("/api/backup/export", {
      method: "POST",
      body: JSON.stringify(input),
    });
  },

  async downloadEncryptedBackup(input: BackupDownloadRequest): Promise<BackupDownloadResult> {
    const res = await requestRaw("/api/backup/download", {
      method: "POST",
      body: JSON.stringify(input),
    });
    if (!res.ok) {
      const text = await res.text();
      let parsed: unknown = null;
      if (text) {
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = text;
        }
      }
      const rec =
        parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
      const msg =
        (typeof rec?.message === "string" && rec.message) ||
        (typeof rec?.error === "string" && rec.error) ||
        `HTTP ${res.status}`;
      const code =
        typeof rec?.code === "string"
          ? rec.code
          : typeof rec?.error === "string"
            ? rec.error
            : undefined;
      throw new SilanApiError(msg, res.status, code, parsed);
    }
    const blob = await res.blob();
    return {
      blob,
      filename: parseFilenameFromDisposition(res.headers.get("content-disposition")),
      sha256: res.headers.get("x-silan-backup-sha256"),
      bytes: blob.size,
    };
  },

  exportOpenArchive(outputDir: string): Promise<{ export: OpenExportSummary }> {
    return fetchJson<{ export: OpenExportSummary }>("/api/backup/open-export", {
      method: "POST",
      body: JSON.stringify({ outputDir }),
    });
  },

  async listUpgradeSnapshots(): Promise<UpgradeSnapshotSummaryView[]> {
    const res = await fetchJson<{ snapshots?: UpgradeSnapshotSummaryView[] }>(
      "/api/system/upgrade-snapshots",
    );
    return res.snapshots ?? [];
  },

  createUpgradeSnapshot(input: {
    fromVersion?: string;
    toVersion: string;
    snapshotId?: string;
    maxSnapshots?: number;
  }): Promise<{ snapshot: UpgradeSnapshotSummaryView }> {
    const body: Record<string, unknown> = {
      fromVersion: input.fromVersion ?? "current",
      toVersion: input.toVersion,
    };
    if (input.snapshotId !== undefined) body.snapshotId = input.snapshotId;
    if (input.maxSnapshots !== undefined) body.maxSnapshots = input.maxSnapshots;
    return fetchJson<{ snapshot: UpgradeSnapshotSummaryView }>("/api/system/upgrade-snapshots", {
      method: "POST",
      body: JSON.stringify(body),
    });
  },

  rollbackUpgradeSnapshot(snapshotId: string): Promise<UpgradeSnapshotRollbackResponse> {
    return fetchJson<UpgradeSnapshotRollbackResponse>(
      `/api/system/upgrade-snapshots/${encodeURIComponent(snapshotId)}/rollback`,
      { method: "POST" },
    );
  },

  lockSystem(): Promise<SystemLockResponse> {
    return fetchJson<SystemLockResponse>("/api/system/lock", { method: "POST" });
  },

  // --- Sovereign Execution Policy & Live Health Capabilities ---
  getExecutionPolicy,
  updateExecutionPolicy,
  getApiHealth,
};
