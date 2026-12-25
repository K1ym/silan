import type {
  ApiConflictError,
  ApprovalTimeHorizon,
  BatchCoEditManifest,
  CompartmentShreddedError,
  ConversationTurnsResponse,
  DaemonEvent,
  DetachedRunStatusView,
  NoteDocument,
  RuntimeModelSettings,
  S2BatchFilePatch,
  S2BatchNotePatch,
  S2ResumeResponse,
  S2RunStopResponse,
  Space,
  SpaceSnapshotResponse,
  TurnWeight,
  WorkspaceBootstrapResponse,
  WorkspaceConversationSummary,
  WorkspaceGrant,
  WorkspaceGrantDecision,
  WorkspaceGrantListResponse,
  WorkspaceGrantProposal,
  WorkspaceGrantRevokeProposal,
  WorkspaceGrantScopeCandidate,
  WorkspaceGrantTermOverridePreset,
} from "@silan/contracts";

export interface AuthSessionResponse {
  readonly authenticated: boolean;
  readonly principal?: string;
  readonly isHuman?: boolean;
  readonly spaceId?: string | null;
}

export interface DaemonHealthResponse {
  readonly ok: boolean;
  readonly status: string;
  readonly version: string;
  readonly chainValid: boolean;
  readonly startupPhases?: readonly string[];
  readonly reconciledCount?: number;
}

export interface WsTicketResponse {
  readonly ticket: string;
  readonly expiresAtMs: number;
}

export interface SpaceFileEntry {
  readonly name: string;
  readonly path: string;
  readonly kind: "file" | "directory" | "other";
  readonly sizeBytes: number | null;
}

export interface SpaceFilesListResponse {
  readonly spaceId: string;
  readonly dirPath: string | null;
  readonly entries: readonly SpaceFileEntry[];
  readonly multiMount?: boolean;
  readonly mounts?: ReadonlyArray<{
    readonly mountId: string;
    readonly name: string;
    readonly path: string;
    readonly entries: readonly SpaceFileEntry[];
    readonly truncated: boolean;
  }>;
}

export interface SpaceFileReadResponse {
  readonly spaceId: string;
  readonly path: string;
  readonly sha256: string;
  readonly sizeBytes: number;
  readonly content: string;
}

export interface PrivacyAuditDevice {
  readonly deviceId: string;
  readonly deviceName?: string;
  readonly platform?: string;
  readonly compartmentId?: string;
  readonly revokedAtMs?: number | null;
  readonly lastSeenAtMs?: number | null;
  readonly createdAtMs?: number;
}

export interface PrivacyAuditResponse {
  readonly auditedAtMs: number;
  readonly ring0ChainValid: boolean;
  readonly authorityEpoch: number;
  readonly imeAuthorityEpoch: number;
  readonly imeDevices: readonly PrivacyAuditDevice[];
  readonly compartments: ReadonlyArray<{
    readonly spaceId: string;
    readonly spaceName: string;
    readonly spaceStatus: string;
    readonly lifecycleState: string;
    readonly compartmentId: string;
    readonly activeLegalHolds: number;
    readonly pendingShred: boolean;
  }>;
}

export interface SharedSpaceMemberView {
  readonly pubId: string;
  readonly displayName: string;
  readonly role: "host" | "member";
  readonly status: string;
  readonly joinedAtMs?: number;
}

export interface SharedSpaceSummaryView {
  readonly spaceId: string;
  readonly compartmentId: string;
  readonly name: string;
  readonly description?: string;
  readonly hostPubId: string;
  readonly keyEpoch: number;
  readonly members: readonly SharedSpaceMemberView[];
}

export interface SharedSpacesListResponse {
  readonly sharedSpaces: readonly SharedSpaceSummaryView[];
  readonly selfIdentity?: {
    readonly pubId: string;
    readonly ed25519PubB64?: string;
  };
}

export interface NoteEditOperationInput {
  readonly op: "insert" | "update" | "delete" | "move";
  readonly id?: string;
  readonly blockId?: string;
  readonly afterBlockId?: string | null;
  readonly kind?: "heading" | "paragraph" | "list" | "code" | "quote" | "table" | "divider" | "surface";
  readonly headingLevel?: number | null;
  readonly content?: string;
  readonly sourceRef?: string;
}

export interface RuntimeTurnRequestInput {
  readonly spaceId: string;
  readonly conversationId?: string;
  readonly prompt: string;
  readonly stream?: boolean;
  readonly detachOnDisconnect?: boolean;
  readonly clientRequestId?: string;
  readonly explicitWeight?: TurnWeight;
  readonly runReflect?: boolean;
}

export interface RuntimeTurnJsonResult {
  readonly status: number;
  readonly body: Record<string, unknown>;
}

export interface FiberResumeRequestInput {
  readonly approved: boolean;
  readonly reason?: string;
  readonly continueRun?: boolean;
  readonly stream?: boolean;
  readonly grantDecision?: WorkspaceGrantDecision;
  readonly detachOnDisconnect?: boolean;
}

export interface SseEventMessage {
  readonly event: string;
  readonly data: string;
}

export class DaemonApiError extends Error {
  readonly status: number;
  readonly code: string | null;
  readonly conflict409: ApiConflictError | null;
  readonly shredded410: CompartmentShreddedError | null;
  readonly body: unknown;

  constructor(params: {
    message: string;
    status: number;
    code?: string | null;
    conflict409?: ApiConflictError | null;
    shredded410?: CompartmentShreddedError | null;
    body?: unknown;
  }) {
    super(params.message);
    this.name = "DaemonApiError";
    this.status = params.status;
    this.code = params.code ?? null;
    this.conflict409 = params.conflict409 ?? null;
    this.shredded410 = params.shredded410 ?? null;
    this.body = params.body;
  }
}

export interface DaemonClientOptions {
  readonly baseUrl?: string;
  readonly getAuthToken?: () => string | null;
  readonly fetchImpl?: typeof fetch;
}

export interface SuspendedFiberDetail {
  readonly fiberId: string;
  readonly spaceId: string;
  readonly kind: "batch_coedit" | "confirmation" | "mcp_effect";
  readonly status: "suspended" | "resumed" | "rejected" | "stale";
  readonly batchId: string | null;
  readonly summary: string;
  readonly approvalHorizon?: ApprovalTimeHorizon | null;
  readonly grantProposal?: WorkspaceGrantProposal | null;
  readonly grantRevokeProposal?: WorkspaceGrantRevokeProposal | null;
  readonly entrustmentScopeCandidate?: WorkspaceGrantScopeCandidate | null;
  readonly allowInPlaceTermOverride?: boolean;
  readonly allowedTermOverridePresets?: readonly WorkspaceGrantTermOverridePreset[];
  readonly targetMountRoot?: string | null;
  readonly conversationId?: string | null;
  readonly turnId?: string | null;
  readonly toolName?: string | null;
  readonly hasResumeSnapshot?: boolean;
}

export interface StageS2BatchRequestInput {
  readonly summary: string;
  readonly files?: readonly S2BatchFilePatch[];
  readonly notes?: readonly S2BatchNotePatch[];
  readonly forceAsk?: boolean;
}

export type {
  ApiConflictError,
  ApprovalTimeHorizon,
  BatchCoEditManifest,
  CompartmentShreddedError,
  ConversationTurnsResponse,
  DaemonEvent,
  DetachedRunStatusView,
  NoteDocument,
  RuntimeModelSettings,
  S2BatchFilePatch,
  S2BatchNotePatch,
  S2ResumeResponse,
  S2RunStopResponse,
  Space,
  SpaceSnapshotResponse,
  TurnWeight,
  WorkspaceBootstrapResponse,
  WorkspaceConversationSummary,
  WorkspaceGrant,
  WorkspaceGrantDecision,
  WorkspaceGrantListResponse,
  WorkspaceGrantProposal,
  WorkspaceGrantRevokeProposal,
  WorkspaceGrantScopeCandidate,
  WorkspaceGrantTermOverridePreset,
};
