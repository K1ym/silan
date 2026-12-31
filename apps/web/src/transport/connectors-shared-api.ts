import type {
  ApprovalTimeHorizon,
  BotCapPreset,
  ConnectorAccount,
  ConnectorAccountConfig,
  ConnectorDraft,
  ConnectorDraftKind,
  ConnectorItem,
  ConnectorSyncState,
  CreateConnectorAccountBody,
  CreateMcpConnectorBody,
  CreateMcpMemoryClientInput,
  CreateSharedSpaceInput,
  CreateSharedSpaceInviteInput,
  CreateSharedSpaceModeBDraftInput,
  EmailDraftPayload,
  EvictSharedSpaceMemberInput,
  JoinSharedSpaceAsPeerInput,
  JoinSharedSpaceInput,
  McpCatalogEntry,
  McpConnectorConfig,
  McpMemoryClient,
  MemoryExternalProposal,
  OutboundLeakFinding,
  OutboundLeakVerdict,
  PromoteSharedSpaceHostInput,
  PublishSharedSpaceExcerptInput,
  SharedSpace,
  SharedSpaceConflictDraftCard,
  SharedSpaceForgetReceipt,
  SharedSpacePrivateDraft,
  SharedSpaceSyncRecord,
  SharedSpaceWithdrawalReceipt,
  Space,
  StageConnectorDraftBody,
  UpdateMcpConnectorBody,
  UpdateMcpMemoryClientInput,
  WithdrawSharedSpaceBody,
} from "@silan/contracts";
import { buildQueryString, clampInt, fetchJson } from "./http.ts";

// --- Connectors (Email IMAP/SMTP + CalDAV + Drafts + Simulated 2PC Payments) ---

export type PaymentActionKind = "payment" | "subscription" | "budget_increase";
export type PaymentRecurrence = "one_time" | "recurring" | "none";
export type PaymentApprovalStatus = "prepared" | "settling" | "settled" | "rejected" | "failed";

export interface PaymentApprovalRequestView {
  readonly id: string;
  readonly spaceId: string;
  readonly compartmentId: string;
  readonly actionKind: PaymentActionKind;
  readonly recipientOrTarget: string;
  readonly amountUsd: number;
  readonly currency: string;
  readonly amountDisplay: string;
  readonly recurrence: PaymentRecurrence;
  readonly memo: string;
  readonly budgetScope: "space" | "global";
  readonly targetDailyLimitUsd: number | null;
  readonly targetMonthlyLimitUsd: number | null;
  readonly approvalHorizon: ApprovalTimeHorizon;
  readonly tier: "irreversible_immediate";
  readonly status: PaymentApprovalStatus;
  readonly kernelEffectId: string;
  readonly authorityEpoch: number;
  readonly proposalSha256: string;
  readonly proposedBy: string;
  readonly resolvedBy: string | null;
  readonly resolutionNote: string | null;
  readonly settlementTxId: string | null;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
  readonly settledAtMs: number | null;
}

export interface PaymentBudgetSnapshotView {
  readonly utcDay: string;
  readonly utcMonth: string;
  readonly globalDailyLimitUsd: number;
  readonly globalMonthlyLimitUsd: number;
  readonly globalDailySpentUsd: number;
  readonly globalMonthlySpentUsd: number;
  readonly globalRemainingDailyUsd: number;
  readonly globalRemainingMonthlyUsd: number;
  readonly spaceDailyLimitUsd: number | null;
  readonly spaceMonthlyLimitUsd: number | null;
  readonly spaceDailySpentUsd: number;
  readonly spaceMonthlySpentUsd: number;
  readonly spaceRemainingDailyUsd: number | null;
  readonly spaceRemainingMonthlyUsd: number | null;
  readonly effectiveRemainingUsd: number;
}

export interface ProposePaymentApprovalInput {
  readonly id?: string;
  readonly spaceId: string;
  readonly actionKind: PaymentActionKind;
  readonly recipientOrTarget: string;
  readonly amountUsd: number;
  readonly currency?: string;
  readonly amountDisplay: string;
  readonly recurrence: PaymentRecurrence;
  readonly memo?: string;
  readonly budgetScope?: "space" | "global";
  readonly targetDailyLimitUsd?: number;
  readonly targetMonthlyLimitUsd?: number;
  readonly taintedByExternalInput?: boolean;
}

export interface ProposePaymentApprovalResponse {
  readonly staged: true;
  readonly request: PaymentApprovalRequestView;
  readonly effectId: string;
  readonly state: string;
  readonly approvalHorizon: ApprovalTimeHorizon;
  readonly tier: "irreversible_immediate";
  readonly budget: PaymentBudgetSnapshotView;
}

export interface ResolvePaymentApprovalResponse {
  readonly resolved: true;
  readonly decision: "approve" | "reject";
  readonly request: PaymentApprovalRequestView;
  readonly effectCancelled?: { readonly released: boolean; readonly state: string };
  readonly settlement?: { readonly txId: string; readonly settledAmountUsd: number; readonly ring0State: string };
  readonly budget?: PaymentBudgetSnapshotView;
}

export interface ConnectorDeleteResponse {
  readonly deleted: true;
  readonly account: ConnectorAccount;
  readonly cancelledEffects: number;
  readonly purgedArtifacts: number;
}

export interface ConnectorSyncRequest {
  readonly resourceKey?: string;
  readonly maxItems?: number;
  readonly windowPastDays?: number;
  readonly windowFutureDays?: number;
}

export interface ConnectorSyncResponse {
  readonly synced: true;
  readonly uidValidityReset?: boolean;
  readonly syncTokenReset?: boolean;
  readonly changedFlagUids?: readonly number[];
  readonly skippedOversizeUids?: readonly number[];
  readonly expandedInstanceCount?: number;
  readonly skippedAdversarialUids?: readonly string[];
  readonly partialTimeout?: boolean;
  readonly syncState: ConnectorSyncState;
  readonly items: ConnectorItem[];
}

export interface ConnectorDraftStageResponse {
  readonly staged: true;
  readonly draft: ConnectorDraft;
  readonly effectId: string;
  readonly state: string;
  readonly canonicalSha256: string;
  readonly confirmationCard: {
    readonly summary: string;
    readonly draftKind: ConnectorDraftKind;
    readonly targetEtag: string | null;
  };
}

export interface StagedEmailDraftPreviewView {
  readonly draftId: string;
  readonly accountId: string;
  readonly spaceId: string;
  readonly draftKind: "email_send";
  readonly status: string;
  readonly from: string;
  readonly to: string[];
  readonly cc: string[];
  readonly bcc: string[];
  readonly recipients: string[];
  readonly subject: string;
  readonly bodyPreview: string;
  readonly attachments: ReadonlyArray<{ readonly filename: string; readonly contentType: string; readonly byteLength: number }>;
  readonly mimeSha256: string;
  readonly payloadSha256: string;
  readonly leakFirewall: {
    readonly action: OutboundLeakVerdict["action"];
    readonly safeToSend: boolean;
    readonly findings: OutboundLeakFinding[];
  };
  readonly effectId: string | null;
  readonly effectState: string | null;
  readonly requestOut: boolean;
  readonly authorityEpoch: number;
  readonly epochMatches: boolean;
  readonly approvalHorizon: ApprovalTimeHorizon;
  readonly canDispatch: boolean;
}

export interface CancelConnectorDraftResponse {
  readonly cancelled: true;
  readonly alreadyCancelled?: boolean;
  readonly draft: ConnectorDraft;
  readonly effectId?: string | null;
  readonly effectReleased: boolean;
  readonly effectState?: string | null;
}

export interface DispatchConnectorDraftResponse {
  readonly dispatched: true;
  readonly draft: ConnectorDraft;
  readonly effectId: string;
  readonly state: string;
  readonly statusCode: number;
}

export type CreateConnectorAccountInput = Omit<CreateConnectorAccountBody, "allowPrivateLan" | "config"> & {
  readonly allowPrivateLan?: boolean;
  readonly config: Partial<ConnectorAccountConfig>;
};

export type StageConnectorDraftInput = Omit<StageConnectorDraftBody, "email"> & {
  readonly email?: Omit<EmailDraftPayload, "cc" | "bcc" | "text" | "attachments"> &
    Partial<Pick<EmailDraftPayload, "cc" | "bcc" | "text" | "attachments">>;
};

// --- One-Click MCP & Loopback Memory MCP ---

export interface McpToolDescriptor {
  readonly name: string;
  readonly title?: string;
  readonly description?: string;
  readonly inputSchema?: Readonly<Record<string, unknown>>;
  readonly annotations?: Readonly<Record<string, unknown>>;
}

export interface McpConnectResponse {
  readonly connected: true;
  readonly connectorId: string;
  readonly spaceId: string;
  readonly pid: number | null;
  readonly toolCount: number;
}

export interface McpDisconnectResponse {
  readonly disconnected: boolean;
  readonly connectorId: string;
  readonly spaceId: string;
}

export interface McpToolsResponse {
  readonly connectorId: string;
  readonly spaceId: string;
  readonly tools: McpToolDescriptor[];
}

export interface McpInvokeRequest {
  readonly toolName: string;
  readonly arguments?: Record<string, unknown>;
  readonly botId?: string;
  readonly capCeiling?: BotCapPreset;
}

export interface McpInvokeResponse {
  readonly executed?: boolean;
  readonly staged?: boolean;
  readonly effectId?: string;
  readonly state?: string;
  readonly effectClass?: string;
  readonly reason?: string;
  readonly result?: unknown;
  readonly resultSha256?: string;
  readonly witnessSha256?: string;
  readonly summary?: string;
  readonly taintLabels?: readonly string[];
}

export type CreateMcpConnectorInput = Omit<
  CreateMcpConnectorBody,
  "args" | "envSecretRefs" | "allowedSpaceIds" | "trustTier" | "toolPolicy" | "allowedTools"
> &
  Partial<Pick<CreateMcpConnectorBody, "args" | "envSecretRefs" | "allowedSpaceIds" | "trustTier" | "toolPolicy" | "allowedTools">>;

export interface CreateMcpMemoryClientResponse {
  readonly client: McpMemoryClient;
  readonly token: string;
}

export interface ResolveExternalMemoryProposalResponse {
  readonly proposal: MemoryExternalProposal;
  readonly createdMemory?: Readonly<Record<string, unknown>>;
}

export type CreateMcpMemoryClientRequest = Omit<CreateMcpMemoryClientInput, "scopes" | "allowPropose" | "redirectUris"> &
  Partial<Pick<CreateMcpMemoryClientInput, "scopes" | "allowPropose" | "redirectUris">>;

// --- 3–5 Person E2EE Shared Spaces & Mode-B Excerpt Publishing ---

export interface SharedSpacePublicIdentity {
  readonly pubId: string;
  readonly ed25519PubB64: string;
  readonly x25519PubB64: string;
}

export interface ListSharedSpacesResponse {
  readonly sharedSpaces: SharedSpace[];
  readonly selfIdentity: SharedSpacePublicIdentity;
}

export interface CreateSharedSpaceResponse {
  readonly space: Space;
  readonly sharedSpace: SharedSpace;
  readonly selfIdentity: SharedSpacePublicIdentity;
}

export interface SharedSpaceDetailResponse {
  readonly sharedSpace: SharedSpace;
  readonly records: SharedSpaceSyncRecord[];
  readonly drafts: SharedSpacePrivateDraft[];
  readonly selfIdentity: SharedSpacePublicIdentity;
}

export interface CreateSharedSpaceInviteResponse {
  readonly inviteId: string;
  readonly inviteToken: string;
  readonly expiresAtMs: number;
  readonly spaceId: string;
  readonly hostIdentity: SharedSpacePublicIdentity;
}

export interface JoinSharedSpaceResponse {
  readonly sharedSpace: SharedSpace;
  readonly keyEpoch: number;
  readonly joinerEnvelope: unknown | null;
  readonly deliveries: Readonly<Record<string, string>>;
}

export interface EvictSharedSpaceMemberResponse {
  readonly sharedSpace: SharedSpace;
  readonly keyEpoch: number;
  readonly deliveries: Readonly<Record<string, string>>;
  readonly evictedWithoutRemoteRecall: string[];
  readonly honestEvictionDisclosure: string;
}

export interface SharedSpacePullSyncResponse {
  readonly pulled: number;
  readonly ingested: number;
  readonly errors: string[];
  readonly resumeStatus: unknown;
  readonly localRecordCount: number;
}

export interface PublishSharedSpaceExcerptResponse {
  readonly ok?: boolean;
  readonly status?: string;
  readonly state?: string;
  readonly effectId: string;
  readonly draftId: string;
  readonly reservedUnits?: number;
  readonly disclosureChargedUnits?: number;
  readonly recordId?: string;
  readonly spaceSeq?: number;
  readonly deliveries?: Readonly<Record<string, string>>;
  readonly outcomeDetail?: string;
  readonly conflictCard?: SharedSpaceConflictDraftCard;
}

export type CreateSharedSpaceRequest = Omit<
  CreateSharedSpaceInput,
  "displayName" | "maxMembers" | "maxSourceDisclosureUnits" | "allowPrivateLan" | "localAllowlist"
> &
  Partial<Pick<CreateSharedSpaceInput, "displayName" | "maxMembers" | "maxSourceDisclosureUnits" | "allowPrivateLan" | "localAllowlist">>;

export type JoinSharedSpaceAsPeerRequest = Omit<JoinSharedSpaceAsPeerInput, "allowPrivateLan" | "localAllowlist"> &
  Partial<Pick<JoinSharedSpaceAsPeerInput, "allowPrivateLan" | "localAllowlist">>;

const postJson = <T>(path: string, body?: unknown): Promise<T> =>
  fetchJson<T>(path, body === undefined ? { method: "POST" } : { method: "POST", body: JSON.stringify(body) });

const enc = encodeURIComponent;

// --- Typed API Clients ---

export const connectorsApi = {
  async listAccounts(spaceId?: string): Promise<ConnectorAccount[]> {
    const res = await fetchJson<{ accounts?: ConnectorAccount[] }>(`/api/connectors/accounts${buildQueryString({ spaceId: spaceId || undefined })}`);
    return res.accounts ?? [];
  },
  createAccount: (input: CreateConnectorAccountInput) => postJson<{ account: ConnectorAccount }>("/api/connectors/accounts", input),
  deleteAccount: (accountId: string) => fetchJson<ConnectorDeleteResponse>(`/api/connectors/accounts/${enc(accountId)}`, { method: "DELETE" }),
  syncAccount: (spaceId: string, accountId: string, input: ConnectorSyncRequest = {}) =>
    postJson<ConnectorSyncResponse>(`/api/spaces/${enc(spaceId)}/connectors/${enc(accountId)}/sync`, input),
  async listItems(spaceId: string, accountId: string, limit = 100): Promise<ConnectorItem[]> {
    const res = await fetchJson<{ items?: ConnectorItem[] }>(`/api/spaces/${enc(spaceId)}/connectors/${enc(accountId)}/items${buildQueryString({ limit: clampInt(limit, 1, 200) })}`);
    return res.items ?? [];
  },
  async listDrafts(spaceId: string, accountId: string): Promise<ConnectorDraft[]> {
    const res = await fetchJson<{ drafts?: ConnectorDraft[] }>(`/api/spaces/${enc(spaceId)}/connectors/${enc(accountId)}/drafts`);
    return res.drafts ?? [];
  },
  createDraft: (spaceId: string, accountId: string, input: StageConnectorDraftInput) =>
    postJson<{ draft: ConnectorDraft }>(`/api/spaces/${enc(spaceId)}/connectors/${enc(accountId)}/drafts`, input),
  stageDraft: (spaceId: string, accountId: string, input: StageConnectorDraftInput) =>
    postJson<ConnectorDraftStageResponse>(`/api/spaces/${enc(spaceId)}/connectors/${enc(accountId)}/stage`, input),
  previewDraft: (draftId: string) =>
    fetchJson<{ preview: StagedEmailDraftPreviewView }>(`/api/connectors/drafts/${enc(draftId)}/preview`),
  cancelDraft: (draftId: string) => postJson<CancelConnectorDraftResponse>(`/api/connectors/drafts/${enc(draftId)}/cancel`),
  dispatchDraft: (spaceId: string, accountId: string, input: { readonly draftId: string; readonly effectId: string }) =>
    postJson<DispatchConnectorDraftResponse>(`/api/spaces/${enc(spaceId)}/connectors/${enc(accountId)}/dispatch`, input),
  listPayments(opts?: { readonly spaceId?: string; readonly status?: PaymentApprovalStatus; readonly limit?: number }) {
    const qs = buildQueryString({ spaceId: opts?.spaceId || undefined, status: opts?.status, limit: opts?.limit !== undefined ? clampInt(opts.limit, 1, 200) : undefined });
    return fetchJson<{ payments: PaymentApprovalRequestView[]; budget: PaymentBudgetSnapshotView | null }>(`/api/connectors/payments${qs}`);
  },
  proposePayment: (input: ProposePaymentApprovalInput) => postJson<ProposePaymentApprovalResponse>("/api/connectors/payments/propose", input),
  resolvePayment: (requestId: string, input: { readonly decision: "approve" | "reject"; readonly note?: string }) =>
    postJson<ResolvePaymentApprovalResponse>(`/api/connectors/payments/${enc(requestId)}/resolve`, {
      decision: input.decision,
      ...(input.note?.trim() ? { note: input.note.trim() } : {}),
    }),
};

export const mcpApi = {
  async listCatalog(opts?: { readonly q?: string; readonly category?: string; readonly registryUrl?: string }): Promise<McpCatalogEntry[]> {
    const qs = buildQueryString({ q: opts?.q?.trim() || undefined, category: opts?.category?.trim() || undefined, registryUrl: opts?.registryUrl?.trim() || undefined });
    const res = await fetchJson<{ entries?: McpCatalogEntry[] }>(`/api/mcp/catalog${qs}`);
    return res.entries ?? [];
  },
  async listConnectors(opts?: { readonly spaceId?: string; readonly includeArchived?: boolean }): Promise<McpConnectorConfig[]> {
    const qs = buildQueryString({ spaceId: opts?.spaceId || undefined, includeArchived: opts?.includeArchived ? true : undefined });
    const res = await fetchJson<{ connectors?: McpConnectorConfig[] }>(`/api/mcp/connectors${qs}`);
    return res.connectors ?? [];
  },
  createConnector: (input: CreateMcpConnectorInput) => postJson<{ connector: McpConnectorConfig }>("/api/mcp/connectors", input),
  updateConnector: (connectorId: string, input: UpdateMcpConnectorBody) =>
    fetchJson<{ connector: McpConnectorConfig }>(`/api/mcp/connectors/${enc(connectorId)}`, { method: "PATCH", body: JSON.stringify(input) }),
  deleteConnector: (connectorId: string) =>
    fetchJson<{ deleted: true; connector: McpConnectorConfig }>(`/api/mcp/connectors/${enc(connectorId)}`, { method: "DELETE" }),
  connectConnector: (connectorId: string, spaceId: string, localAllowlist?: readonly string[]) =>
    postJson<McpConnectResponse>(`/api/mcp/connectors/${enc(connectorId)}/connect`, {
      spaceId,
      ...(localAllowlist && localAllowlist.length > 0 ? { localAllowlist: [...localAllowlist] } : {}),
    }),
  disconnectConnector: (connectorId: string, spaceId: string) =>
    postJson<McpDisconnectResponse>(`/api/mcp/connectors/${enc(connectorId)}/disconnect`, { spaceId }),
  listTools: (connectorId: string, spaceId: string) =>
    fetchJson<McpToolsResponse>(`/api/mcp/connectors/${enc(connectorId)}/tools${buildQueryString({ spaceId })}`),
  invokeTool: (spaceId: string, connectorId: string, input: McpInvokeRequest) =>
    postJson<McpInvokeResponse>(`/api/spaces/${enc(spaceId)}/mcp/${enc(connectorId)}/invoke`, {
      toolName: input.toolName,
      arguments: input.arguments ?? {},
      ...(input.botId ? { botId: input.botId } : {}),
      ...(input.capCeiling ? { capCeiling: input.capCeiling } : {}),
    }),
};

export const mcpMemoryApi = {
  async listClients(): Promise<McpMemoryClient[]> {
    const res = await fetchJson<{ clients?: McpMemoryClient[] }>("/api/mcp-memory/clients");
    return res.clients ?? [];
  },
  createClient: (input: CreateMcpMemoryClientRequest) => postJson<CreateMcpMemoryClientResponse>("/api/mcp-memory/clients", input),
  updateClient: (clientId: string, input: UpdateMcpMemoryClientInput) =>
    fetchJson<{ client: McpMemoryClient }>(`/api/mcp-memory/clients/${enc(clientId)}`, { method: "PATCH", body: JSON.stringify(input) }),
  revokeClient: (clientId: string) => postJson<{ client: McpMemoryClient }>(`/api/mcp-memory/clients/${enc(clientId)}/revoke`),
  deleteClient: (clientId: string) => fetchJson<{ client: McpMemoryClient }>(`/api/mcp-memory/clients/${enc(clientId)}`, { method: "DELETE" }),
  async listProposals(opts?: { readonly spaceId?: string; readonly status?: "pending" | "approved" | "rejected"; readonly limit?: number }): Promise<MemoryExternalProposal[]> {
    const qs = buildQueryString({ spaceId: opts?.spaceId || undefined, status: opts?.status, limit: opts?.limit !== undefined ? clampInt(opts.limit, 1, 500) : undefined });
    const res = await fetchJson<{ proposals?: MemoryExternalProposal[] }>(`/api/mcp-memory/proposals${qs}`);
    return res.proposals ?? [];
  },
  resolveProposal: (proposalId: string, input: { readonly decision: "approve" | "reject"; readonly reason?: string }) =>
    postJson<ResolveExternalMemoryProposalResponse>(`/api/mcp-memory/proposals/${enc(proposalId)}/resolve`, {
      decision: input.decision,
      ...(input.reason?.trim() ? { reason: input.reason.trim() } : {}),
    }),
};

export const sharedSpacesApi = {
  listSpaces: () => fetchJson<ListSharedSpacesResponse>("/api/shared-spaces"),
  createSpace: (input: CreateSharedSpaceRequest) => postJson<CreateSharedSpaceResponse>("/api/shared-spaces", input),
  getSpace: (spaceId: string) => fetchJson<SharedSpaceDetailResponse>(`/api/shared-spaces/${enc(spaceId)}`),
  createInvite: (spaceId: string, input: Partial<CreateSharedSpaceInviteInput> = {}) =>
    postJson<CreateSharedSpaceInviteResponse>(`/api/shared-spaces/${enc(spaceId)}/invites`, input),
  joinSpace: (spaceId: string, input: JoinSharedSpaceInput) =>
    postJson<JoinSharedSpaceResponse>(`/api/shared-spaces/${enc(spaceId)}/join`, input),
  joinAsPeer: (input: JoinSharedSpaceAsPeerRequest) =>
    postJson<{ space: Space; sharedSpace: SharedSpace }>("/api/shared-spaces/join-peer", input),
  evictMember: (spaceId: string, input: EvictSharedSpaceMemberInput) =>
    postJson<EvictSharedSpaceMemberResponse>(`/api/shared-spaces/${enc(spaceId)}/evict`, input),
  promoteHost: (spaceId: string, input: PromoteSharedSpaceHostInput = {}) =>
    postJson<{ sharedSpace: SharedSpace; deliveries: Readonly<Record<string, string>> }>(`/api/shared-spaces/${enc(spaceId)}/promote-host`, input),
  pullSync: (spaceId: string) => postJson<SharedSpacePullSyncResponse>(`/api/shared-spaces/${enc(spaceId)}/sync/pull`),
  withdrawShare: (spaceId: string, input: WithdrawSharedSpaceBody = {}) =>
    postJson<{ receipt: SharedSpaceWithdrawalReceipt; sharedSpace: SharedSpace }>(`/api/shared-spaces/${enc(spaceId)}/withdraw-share`, input),
  forgetSpace: (spaceId: string) =>
    postJson<{ receipt: SharedSpaceForgetReceipt; shredOutcome: unknown }>(`/api/shared-spaces/${enc(spaceId)}/forget`),
  createModeBDraft: (spaceId: string, input: Omit<CreateSharedSpaceModeBDraftInput, "sourceMemoryIds"> & { readonly sourceMemoryIds?: string[] }) =>
    postJson<{ draft: SharedSpacePrivateDraft; modeBNonExportingVerified: boolean; pcTaint: string }>(`/api/shared-spaces/${enc(spaceId)}/mode-b/drafts`, input),
  publishExcerpt: (spaceId: string, input: Omit<PublishSharedSpaceExcerptInput, "humanApproved" | "cancelPreDispatch"> & { readonly humanApproved?: boolean; readonly cancelPreDispatch?: boolean }) =>
    postJson<PublishSharedSpaceExcerptResponse>(`/api/shared-spaces/${enc(spaceId)}/publish-excerpt`, input),
  dispatchStagedExcerpt: (spaceId: string, effectId: string, input: { readonly noteId?: string; readonly baseRevision?: number } = {}) =>
    postJson<PublishSharedSpaceExcerptResponse>(`/api/shared-spaces/${enc(spaceId)}/effects/${enc(effectId)}/dispatch`, input),
  cancelStagedExcerpt: (spaceId: string, effectId: string) =>
    postJson<{ status: string; effectId: string; draftId: string; disclosureChargedUnits: number }>(`/api/shared-spaces/${enc(spaceId)}/effects/${enc(effectId)}/cancel`),
};
