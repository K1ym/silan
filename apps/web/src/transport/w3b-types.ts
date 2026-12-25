import type {
  ApplyCanvasPatchHttpBody,
  ApprovalTimeHorizon,
  CanvasDocument,
  CanvasEdge,
  CanvasEdgeInput,
  CanvasKind,
  CanvasNode,
  CanvasNodeInput,
  CanvasPatchOp,
  CanvasSummary,
  ConnectorAccount,
  ConnectorDraft,
  CreateCanvasHttpBody,
  EvaluateSurfaceBindingResult,
  ExecutionNode,
  ImportJsonCanvasHttpBody,
  JsonCanvas10File,
  NodeTaskLease,
  PersonalSoftwareArtifactLayers,
  PersonalSoftwareDerivedOutputMap,
  PersonalSoftwareHistoricalRecord,
  PersonalSoftwareParamMap,
  PinTodayWidgetBody,
  PreviewSurfaceRuleEvolutionBody,
  RelaySessionControl,
  RelaySessionRole,
  RelaySessionState,
  ResolveSurfaceRuleEvolutionBody,
  ResolveSurfaceRuleEvolutionResult,
  SavePersonalAppRecordBody,
  StageConnectorDraftBody,
  StandbyE2eeMsgType,
  SurfaceDataBinding,
  SurfaceRuleEvolutionPreview,
  SurfaceRuleEvolutionProposal,
  SurfaceSpecV1,
  TodayPinnedWidget,
  TodayWidgetListResponse,
  UpdateTodayWidgetBody,
} from "@silan/contracts";

export type {
  ApplyCanvasPatchHttpBody,
  ApprovalTimeHorizon,
  CanvasDocument,
  CanvasEdge,
  CanvasEdgeInput,
  CanvasKind,
  CanvasNode,
  CanvasNodeInput,
  CanvasPatchOp,
  CanvasSummary,
  ConnectorAccount,
  ConnectorDraft,
  CreateCanvasHttpBody,
  EvaluateSurfaceBindingResult,
  ExecutionNode,
  ImportJsonCanvasHttpBody,
  JsonCanvas10File,
  NodeTaskLease,
  PersonalSoftwareArtifactLayers,
  PersonalSoftwareDerivedOutputMap,
  PersonalSoftwareHistoricalRecord,
  PersonalSoftwareParamMap,
  PinTodayWidgetBody,
  PreviewSurfaceRuleEvolutionBody,
  RelaySessionControl,
  RelaySessionRole,
  RelaySessionState,
  ResolveSurfaceRuleEvolutionBody,
  ResolveSurfaceRuleEvolutionResult,
  SavePersonalAppRecordBody,
  StageConnectorDraftBody,
  StandbyE2eeMsgType,
  SurfaceDataBinding,
  SurfaceRuleEvolutionPreview,
  SurfaceRuleEvolutionProposal,
  SurfaceSpecV1,
  TodayPinnedWidget,
  TodayWidgetListResponse,
  UpdateTodayWidgetBody,
};

// ── 1. Today Pinned Widgets (`apps/daemon/src/routes/today.ts`) ──────────────

export interface PinTodayWidgetResponseView {
  readonly widget: TodayPinnedWidget;
  readonly totalPinned: number;
  readonly recommendedMaxWidgets: 4;
  readonly exceedsRecommendedCap: boolean;
  readonly softCapHint: string | null;
}

export interface UnpinTodayWidgetResponseView {
  readonly deleted: true;
  readonly widgetId: string;
}

// ── 2. Infinite Canvas & C1 Personal Software (`apps/daemon/src/routes/canvases.ts`) ──

export interface ResolvedRefNoteSummaryView {
  readonly id: string;
  readonly spaceId: string;
  readonly title: string;
  readonly revision: number;
  readonly blockCount: number;
  readonly tags: readonly string[];
  readonly updatedAtMs: number;
}

export interface CanvasDetailResponseView {
  readonly canvas: CanvasDocument;
  readonly refNotes: Readonly<Record<string, ResolvedRefNoteSummaryView>>;
}

export interface CanvasPatchResponseView {
  readonly canvas: CanvasDocument;
  readonly rebased: boolean;
}

export interface CanvasDeleteResponseView {
  readonly deleted: boolean;
  readonly canvasId: string;
}

export interface PersonalAppRecordsResponseView {
  readonly layers: PersonalSoftwareArtifactLayers;
  readonly records: readonly PersonalSoftwareHistoricalRecord[];
  readonly ruleVersion: number;
  readonly manualOverrides: PersonalSoftwareParamMap;
}

export interface SurfaceValidateResponseView {
  readonly valid: boolean;
  readonly spec?: SurfaceSpecV1;
  readonly markdown?: string;
  readonly error?: string;
  readonly issues?: ReadonlyArray<{ readonly path: string; readonly code: string; readonly message: string }>;
}

// ── 3. B3 Cross-Device Standby Relay & Nodes (`apps/daemon/src/routes/nodes.ts`) ──

export interface NodePublicIdentityView {
  readonly pubId: string;
  readonly ed25519PubB64: string;
  readonly x25519PubB64: string;
}

export interface ListNodesResponseView {
  readonly nodes: readonly ExecutionNode[];
  readonly primaryIdentity?: NodePublicIdentityView;
}

export interface RevokeNodeResponseView {
  readonly node: ExecutionNode;
  readonly revokedLeaseIds: readonly string[];
}

export interface ForgetNodeResponseView {
  readonly forgotten: true;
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

export interface RelayStatusSummaryView {
  readonly ok: true;
  readonly activeRelaySubscriptions: readonly string[];
  readonly connectedDirectNodes: readonly string[];
  readonly primaryPubId: string;
  readonly relaySessions: readonly RelayTakeoverStateView[];
  readonly standbyInboxCount: number;
  readonly anyAutoReconnectStopped: boolean;
}

export interface ReclaimRelayInput {
  readonly relayUrl: string;
  readonly deviceLabel?: string;
  readonly allowPrivateLan?: boolean;
  readonly localAllowlist?: readonly string[];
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

export interface StandbyInboxResponseView {
  readonly ok: true;
  readonly persistence: "in_memory_ephemeral";
  readonly items: readonly StandbyInboxItemView[];
}

// ── 4. Multimodal Attachments (`apps/daemon/src/routes/sovereignty.ts`) ─────

export type AllowedAttachmentImageMime = "image/png" | "image/jpeg" | "image/webp" | "image/gif";

export type RuntimeAttachmentInputView =
  | {
      readonly kind: "image";
      readonly mimeType: AllowedAttachmentImageMime;
      readonly dataBase64: string;
      readonly filename?: string;
    }
  | {
      readonly kind: "table";
      readonly format?: "csv" | "tsv";
      readonly text: string;
      readonly filename?: string;
      readonly maxPreviewRows?: number;
    }
  | {
      readonly kind: "pdf";
      readonly dataBase64: string;
      readonly filename?: string;
      readonly maxChars?: number;
    }
  | {
      readonly kind: "text";
      readonly format?: "text" | "markdown";
      readonly text: string;
      readonly filename?: string;
      readonly maxChars?: number;
    };

export type ParsedAttachmentMetaView =
  | {
      readonly kind: "image";
      readonly filename?: string;
      readonly mimeType: AllowedAttachmentImageMime;
      readonly byteLength: number;
      readonly sha256: string;
      readonly width?: number;
      readonly height?: number;
    }
  | {
      readonly kind: "table";
      readonly format: "csv" | "tsv";
      readonly filename?: string;
      readonly headers: readonly string[];
      readonly rowCount: number;
      readonly columnCount: number;
      readonly columnTypes: Readonly<Record<string, "number" | "boolean" | "string" | "empty">>;
      readonly previewRows: ReadonlyArray<readonly string[]>;
      readonly truncatedRows: number;
      readonly markdownSummary: string;
    }
  | {
      readonly kind: "pdf";
      readonly filename?: string;
      readonly byteLength: number;
      readonly sha256: string;
      readonly extracted: boolean;
      readonly isScannedImageOnly: boolean;
      readonly requiresExternalExtractor: boolean;
      readonly text: string;
      readonly truncated: boolean;
      readonly omittedChars: number;
      readonly extractedVia?: "native" | "extractor" | "ocr" | "none";
    }
  | {
      readonly kind: "text";
      readonly format: "text" | "markdown";
      readonly filename?: string;
      readonly text: string;
      readonly originalChars: number;
      readonly truncated: boolean;
      readonly omittedChars: number;
    };

export interface ParseAttachmentsResponseView {
  readonly attachments: readonly ParsedAttachmentMetaView[];
  readonly imageCount: number;
  readonly dynamicContextBlock: string;
}

// ── 5. Email Draft Pre-Send & Payments 2PC (`apps/daemon/src/routes/connectors.ts`) ──

export interface StagedEmailDraftPreviewView {
  readonly draftId: string;
  readonly accountId: string;
  readonly spaceId: string;
  readonly draftKind: "email_send";
  readonly status: string;
  readonly from: string;
  readonly to: readonly string[];
  readonly cc: readonly string[];
  readonly bcc: readonly string[];
  readonly recipients: readonly string[];
  readonly subject: string;
  readonly bodyPreview: string;
  readonly attachments: ReadonlyArray<{
    readonly filename: string;
    readonly contentType: string;
    readonly byteLength: number;
  }>;
  readonly mimeSha256: string;
  readonly payloadSha256: string;
  readonly leakFirewall: {
    readonly action: "allow" | "redact" | "block";
    readonly safeToSend: boolean;
    readonly findings: ReadonlyArray<{ readonly kind?: string; readonly label?: string }>;
  };
  readonly effectId: string | null;
  readonly effectState: string | null;
  readonly requestOut: boolean;
  readonly authorityEpoch: number;
  readonly epochMatches: boolean;
  readonly approvalHorizon: ApprovalTimeHorizon;
  readonly canDispatch: boolean;
}

export interface CancelConnectorDraftResponseView {
  readonly cancelled: true;
  readonly alreadyCancelled?: boolean;
  readonly draft: ConnectorDraft;
  readonly effectId?: string | null;
  readonly effectReleased: boolean;
  readonly effectState?: string | null;
}

export type PaymentActionKind = "payment" | "subscription" | "budget_increase";
export type PaymentRecurrence = "one_time" | "recurring" | "none";
export type PaymentApprovalStatus = "prepared" | "settling" | "settled" | "rejected" | "failed";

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

export interface ListPaymentsResponseView {
  readonly payments: readonly PaymentApprovalRequestView[];
  readonly budget: PaymentBudgetSnapshotView | null;
}

export interface ProposePaymentResponseView {
  readonly staged: true;
  readonly request: PaymentApprovalRequestView;
  readonly effectId: string;
  readonly state: string;
  readonly approvalHorizon: ApprovalTimeHorizon;
  readonly tier: "irreversible_immediate";
  readonly budget: PaymentBudgetSnapshotView;
}

export interface ResolvePaymentResponseView {
  readonly resolved: true;
  readonly decision: "approve" | "reject";
  readonly request: PaymentApprovalRequestView;
  readonly effectCancelled?: { readonly released: boolean; readonly state: string };
  readonly settlement?: {
    readonly txId: string;
    readonly settledAmountUsd: number;
    readonly ring0State: string;
  };
  readonly budget?: PaymentBudgetSnapshotView;
}

// ── 6. Pre-Upgrade Atomic Snapshots & Rollback (`apps/daemon/src/routes/backup.ts`) ──

export interface UpgradeSnapshotSummaryView {
  readonly snapshotId: string;
  readonly fromVersion: string;
  readonly toVersion: string;
  readonly createdAtMs: number;
  readonly entriesCount: number;
  readonly summary: {
    readonly sqliteCount: number;
    readonly secretCount: number;
    readonly totalBytes: number;
  };
  readonly prunedSnapshotIds?: readonly string[];
}

export interface RollbackUpgradeSnapshotResponseView {
  readonly rollback: {
    readonly snapshotId: string;
    readonly fromVersion: string;
    readonly toVersion: string;
    readonly restoredEntries: number;
    readonly verifiedChecksums: number;
    readonly sqliteIntegrityChecked: number;
    readonly cleanedWalFiles: number;
    readonly removedExtraSecretFiles: number;
  };
  readonly restartRequired: true;
  readonly notice: string;
}
