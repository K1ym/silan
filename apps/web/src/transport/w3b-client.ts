import type { CompartmentShreddedError } from "@silan/contracts";
import type { SilanDaemonClient } from "./daemon-client.ts";
import { DaemonApiError } from "./types.ts";
import type {
  ApplyCanvasPatchHttpBody,
  CancelConnectorDraftResponseView,
  CanvasDeleteResponseView,
  CanvasDetailResponseView,
  CanvasDocument,
  CanvasPatchResponseView,
  CanvasSummary,
  ConnectorAccount,
  ConnectorDraft,
  CreateCanvasHttpBody,
  EvaluateSurfaceBindingResult,
  ForgetNodeResponseView,
  ImportJsonCanvasHttpBody,
  JsonCanvas10File,
  ListNodesResponseView,
  ListPaymentsResponseView,
  NodeTaskLease,
  ParseAttachmentsResponseView,
  PaymentApprovalStatus,
  PersonalAppRecordsResponseView,
  PersonalSoftwareHistoricalRecord,
  PinTodayWidgetBody,
  PinTodayWidgetResponseView,
  PreviewSurfaceRuleEvolutionBody,
  ProposePaymentApprovalInput,
  ProposePaymentResponseView,
  ReclaimRelayInput,
  RelayStatusSummaryView,
  RelayTakeoverStateView,
  ResolvePaymentResponseView,
  ResolveSurfaceRuleEvolutionBody,
  ResolveSurfaceRuleEvolutionResult,
  RevokeNodeResponseView,
  RollbackUpgradeSnapshotResponseView,
  RuntimeAttachmentInputView,
  SavePersonalAppRecordBody,
  StageConnectorDraftBody,
  StagedEmailDraftPreviewView,
  StandbyInboxResponseView,
  SurfaceDataBinding,
  SurfaceRuleEvolutionPreview,
  SurfaceValidateResponseView,
  TodayPinnedWidget,
  TodayWidgetListResponse,
  UnpinTodayWidgetResponseView,
  UpdateTodayWidgetBody,
  UpgradeSnapshotSummaryView,
} from "./w3b-types.ts";

export interface W3bShredded410Hint {
  readonly spaceId?: string;
  readonly compartmentId?: string;
}

export type W3bShredded410Handler = (
  shredded: CompartmentShreddedError,
  hint?: W3bShredded410Hint,
) => void;

export interface SilanW3bClientOptions {
  readonly onShredded410?: W3bShredded410Handler;
}

/**
 * Strongly typed FE-W3b feature transport client wired 1:1 to verified BE-W3 Daemon routes:
 * - Today Pinned Widgets (`/api/today/widgets`)
 * - Infinite Canvas & C1 Personal Software Rule Evolution (`/api/spaces/:spaceId/canvases*`, `/api/surfaces/validate`)
 * - B3 Cross-Device Standby Relay & Execution Nodes (`/api/nodes/*`)
 * - Multimodal Attachment Parsing (`/api/attachments/parse`)
 * - Email Draft Pre-Send Verification / Cancel & Payment 2PC (`/api/connectors/*`)
 * - Atomic Pre-Upgrade Snapshots & Rollback (`/api/system/upgrade-snapshots*`)
 *
 * Every HTTP 410 `compartment_shredded` error routes through `onShredded410` (ThreadStateLedger tombstoning)
 * before rethrowing, preserving strict Rule 3 erasure closure with zero silent degradation.
 */
export class SilanW3bClient {
  private readonly daemon: SilanDaemonClient;
  private readonly onShredded410?: W3bShredded410Handler;

  constructor(daemon: SilanDaemonClient, options: SilanW3bClientOptions = {}) {
    this.daemon = daemon;
    this.onShredded410 = options.onShredded410;
  }

  private async request<T>(
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
    path: string,
    opts?: {
      query?: Record<string, string | number | boolean | undefined>;
      body?: unknown;
      signal?: AbortSignal;
    },
    hint?: { readonly spaceId?: string; readonly compartmentId?: string },
  ): Promise<T> {
    try {
      return await this.daemon.sendJson<T>(method, path, opts);
    } catch (err) {
      if (err instanceof DaemonApiError && err.shredded410) {
        this.onShredded410?.(err.shredded410, hint);
      }
      throw err;
    }
  }

  // ── 1. Today Persistent Pinned Widgets ────────────────────────────────────

  listTodayWidgets(signal?: AbortSignal): Promise<TodayWidgetListResponse> {
    return this.request<TodayWidgetListResponse>("GET", "/api/today/widgets", { signal });
  }

  pinTodayWidget(input: PinTodayWidgetBody, signal?: AbortSignal): Promise<PinTodayWidgetResponseView> {
    return this.request<PinTodayWidgetResponseView>(
      "POST",
      "/api/today/widgets",
      { body: input, signal },
      { spaceId: input.spaceId },
    );
  }

  updateTodayWidget(
    widgetId: string,
    input: UpdateTodayWidgetBody,
    signal?: AbortSignal,
    hint?: W3bShredded410Hint,
  ): Promise<{ widget: TodayPinnedWidget }> {
    return this.request<{ widget: TodayPinnedWidget }>(
      "PATCH",
      `/api/today/widgets/${encodeURIComponent(widgetId)}`,
      { body: input, signal },
      hint,
    );
  }

  unpinTodayWidget(
    widgetId: string,
    signal?: AbortSignal,
    hint?: W3bShredded410Hint,
  ): Promise<UnpinTodayWidgetResponseView> {
    return this.request<UnpinTodayWidgetResponseView>(
      "DELETE",
      `/api/today/widgets/${encodeURIComponent(widgetId)}`,
      { signal },
      hint,
    );
  }

  // ── 2. Infinite Canvas & C1 Personal Software Evolution ───────────────────

  listCanvases(
    spaceId: string,
    opts?: { q?: string; limit?: number; signal?: AbortSignal },
  ): Promise<{ canvases: readonly CanvasSummary[] }> {
    return this.request(
      "GET",
      `/api/spaces/${encodeURIComponent(spaceId)}/canvases`,
      { query: { q: opts?.q, limit: opts?.limit }, signal: opts?.signal },
      { spaceId },
    );
  }

  createCanvas(
    spaceId: string,
    input: CreateCanvasHttpBody,
    signal?: AbortSignal,
  ): Promise<{ canvas: CanvasDocument }> {
    return this.request(
      "POST",
      `/api/spaces/${encodeURIComponent(spaceId)}/canvases`,
      { body: input, signal },
      { spaceId },
    );
  }

  getCanvas(spaceId: string, canvasId: string, signal?: AbortSignal): Promise<CanvasDetailResponseView> {
    return this.request(
      "GET",
      `/api/spaces/${encodeURIComponent(spaceId)}/canvases/${encodeURIComponent(canvasId)}`,
      { signal },
      { spaceId },
    );
  }

  patchCanvas(
    spaceId: string,
    canvasId: string,
    input: ApplyCanvasPatchHttpBody,
    signal?: AbortSignal,
  ): Promise<CanvasPatchResponseView> {
    return this.request(
      "PATCH",
      `/api/spaces/${encodeURIComponent(spaceId)}/canvases/${encodeURIComponent(canvasId)}`,
      { body: input, signal },
      { spaceId },
    );
  }

  deleteCanvas(
    spaceId: string,
    canvasId: string,
    signal?: AbortSignal,
  ): Promise<CanvasDeleteResponseView> {
    return this.request(
      "DELETE",
      `/api/spaces/${encodeURIComponent(spaceId)}/canvases/${encodeURIComponent(canvasId)}`,
      { signal },
      { spaceId },
    );
  }

  importJsonCanvas(
    spaceId: string,
    input: ImportJsonCanvasHttpBody | JsonCanvas10File,
    signal?: AbortSignal,
  ): Promise<{ canvas: CanvasDocument }> {
    return this.request(
      "POST",
      `/api/spaces/${encodeURIComponent(spaceId)}/canvases/import`,
      { body: input, signal },
      { spaceId },
    );
  }

  exportJsonCanvas(spaceId: string, canvasId: string, signal?: AbortSignal): Promise<JsonCanvas10File> {
    return this.request<JsonCanvas10File>(
      "GET",
      `/api/spaces/${encodeURIComponent(spaceId)}/canvases/${encodeURIComponent(canvasId)}/export.canvas`,
      { signal },
      { spaceId },
    );
  }

  getPersonalAppRecords(
    spaceId: string,
    canvasId: string,
    nodeId: string,
    signal?: AbortSignal,
  ): Promise<PersonalAppRecordsResponseView> {
    return this.request<PersonalAppRecordsResponseView>(
      "GET",
      `/api/spaces/${encodeURIComponent(spaceId)}/canvases/${encodeURIComponent(canvasId)}/nodes/${encodeURIComponent(nodeId)}/records`,
      { signal },
      { spaceId },
    );
  }

  savePersonalAppRecord(
    spaceId: string,
    canvasId: string,
    nodeId: string,
    input: SavePersonalAppRecordBody,
    signal?: AbortSignal,
  ): Promise<{ record: PersonalSoftwareHistoricalRecord }> {
    return this.request(
      "POST",
      `/api/spaces/${encodeURIComponent(spaceId)}/canvases/${encodeURIComponent(canvasId)}/nodes/${encodeURIComponent(nodeId)}/records`,
      { body: input, signal },
      { spaceId },
    );
  }

  previewSurfaceRuleEvolution(
    spaceId: string,
    canvasId: string,
    nodeId: string,
    input: PreviewSurfaceRuleEvolutionBody,
    signal?: AbortSignal,
  ): Promise<{ preview: SurfaceRuleEvolutionPreview }> {
    return this.request(
      "POST",
      `/api/spaces/${encodeURIComponent(spaceId)}/canvases/${encodeURIComponent(canvasId)}/nodes/${encodeURIComponent(nodeId)}/evolve-rules/preview`,
      { body: input, signal },
      { spaceId },
    );
  }

  resolveSurfaceRuleEvolution(
    spaceId: string,
    canvasId: string,
    nodeId: string,
    input: ResolveSurfaceRuleEvolutionBody,
    signal?: AbortSignal,
  ): Promise<{ result: ResolveSurfaceRuleEvolutionResult }> {
    return this.request(
      "POST",
      `/api/spaces/${encodeURIComponent(spaceId)}/canvases/${encodeURIComponent(canvasId)}/nodes/${encodeURIComponent(nodeId)}/evolve-rules/resolve`,
      { body: input, signal },
      { spaceId },
    );
  }

  evaluateSurfaceBinding(
    spaceId: string,
    binding: SurfaceDataBinding,
    signal?: AbortSignal,
  ): Promise<{ evaluation: EvaluateSurfaceBindingResult }> {
    return this.request(
      "POST",
      `/api/spaces/${encodeURIComponent(spaceId)}/surfaces/evaluate-binding`,
      { body: { binding }, signal },
      { spaceId },
    );
  }

  validateSurfaceSpec(spec: unknown, signal?: AbortSignal): Promise<SurfaceValidateResponseView> {
    return this.request<SurfaceValidateResponseView>("POST", "/api/surfaces/validate", {
      body: spec,
      signal,
    });
  }

  // ── 3. B3 Cross-Device Standby Relay & Execution Nodes ────────────────────

  listNodes(opts?: {
    spaceId?: string;
    includeRevoked?: boolean;
    signal?: AbortSignal;
  }): Promise<ListNodesResponseView> {
    return this.request<ListNodesResponseView>(
      "GET",
      "/api/nodes",
      {
        query: {
          spaceId: opts?.spaceId,
          includeRevoked: opts?.includeRevoked ? "true" : undefined,
        },
        signal: opts?.signal,
      },
      opts?.spaceId ? { spaceId: opts.spaceId } : undefined,
    );
  }

  revokeNode(nodeId: string, signal?: AbortSignal): Promise<RevokeNodeResponseView> {
    return this.request<RevokeNodeResponseView>(
      "POST",
      `/api/nodes/${encodeURIComponent(nodeId)}/revoke`,
      { body: {}, signal },
    );
  }

  forgetNode(nodeId: string, signal?: AbortSignal): Promise<ForgetNodeResponseView> {
    return this.request<ForgetNodeResponseView>(
      "DELETE",
      `/api/nodes/${encodeURIComponent(nodeId)}`,
      { signal },
    );
  }

  listSpaceNodeLeases(
    spaceId: string,
    opts?: { includeResults?: boolean; signal?: AbortSignal },
  ): Promise<{ leases: readonly NodeTaskLease[] }> {
    return this.request(
      "GET",
      `/api/spaces/${encodeURIComponent(spaceId)}/nodes/leases`,
      {
        query: { includeResults: opts?.includeResults ? "true" : undefined },
        signal: opts?.signal,
      },
      { spaceId },
    );
  }

  getRelayStatus(signal?: AbortSignal): Promise<RelayStatusSummaryView> {
    return this.request<RelayStatusSummaryView>("GET", "/api/nodes/relay-status", { signal });
  }

  reclaimRelaySession(
    input: ReclaimRelayInput,
    signal?: AbortSignal,
  ): Promise<{ ok: true; session: RelayTakeoverStateView }> {
    return this.request("POST", "/api/nodes/relay/reclaim", { body: input, signal });
  }

  listStandbyInbox(opts?: {
    spaceId?: string;
    limit?: number;
    signal?: AbortSignal;
  }): Promise<StandbyInboxResponseView> {
    return this.request<StandbyInboxResponseView>(
      "GET",
      "/api/nodes/standby-inbox",
      { query: { spaceId: opts?.spaceId, limit: opts?.limit }, signal: opts?.signal },
      opts?.spaceId ? { spaceId: opts.spaceId } : undefined,
    );
  }

  // ── 4. Multimodal Attachments ─────────────────────────────────────────────

  parseAttachments(
    attachments: readonly RuntimeAttachmentInputView[],
    signal?: AbortSignal,
  ): Promise<ParseAttachmentsResponseView> {
    return this.request<ParseAttachmentsResponseView>("POST", "/api/attachments/parse", {
      body: { attachments },
      signal,
    });
  }

  // ── 5. Email Draft Pre-Send & Payments 2PC ────────────────────────────────

  listConnectorAccounts(
    spaceId?: string,
    signal?: AbortSignal,
  ): Promise<{ accounts: readonly ConnectorAccount[] }> {
    return this.request(
      "GET",
      "/api/connectors/accounts",
      { query: { spaceId }, signal },
      spaceId ? { spaceId } : undefined,
    );
  }

  listConnectorDrafts(
    spaceId: string,
    accountId: string,
    signal?: AbortSignal,
  ): Promise<{ drafts: readonly ConnectorDraft[] }> {
    return this.request(
      "GET",
      `/api/spaces/${encodeURIComponent(spaceId)}/connectors/${encodeURIComponent(accountId)}/drafts`,
      { signal },
      { spaceId },
    );
  }

  stageConnectorDraft(
    spaceId: string,
    accountId: string,
    input: StageConnectorDraftBody,
    signal?: AbortSignal,
  ): Promise<{
    staged: true;
    draft: ConnectorDraft;
    effectId: string;
    state: string;
    canonicalSha256: string;
    confirmationCard: { summary: string; draftKind: string; targetEtag: string | null };
  }> {
    return this.request(
      "POST",
      `/api/spaces/${encodeURIComponent(spaceId)}/connectors/${encodeURIComponent(accountId)}/stage`,
      { body: input, signal },
      { spaceId },
    );
  }

  previewEmailDraft(
    draftId: string,
    signal?: AbortSignal,
    hint?: W3bShredded410Hint,
  ): Promise<{ preview: StagedEmailDraftPreviewView }> {
    return this.request(
      "GET",
      `/api/connectors/drafts/${encodeURIComponent(draftId)}/preview`,
      { signal },
      hint,
    );
  }

  cancelConnectorDraft(
    draftId: string,
    signal?: AbortSignal,
    hint?: W3bShredded410Hint,
  ): Promise<CancelConnectorDraftResponseView> {
    return this.request<CancelConnectorDraftResponseView>(
      "POST",
      `/api/connectors/drafts/${encodeURIComponent(draftId)}/cancel`,
      { body: {}, signal },
      hint,
    );
  }

  listPayments(opts?: {
    spaceId?: string;
    status?: PaymentApprovalStatus;
    limit?: number;
    signal?: AbortSignal;
  }): Promise<ListPaymentsResponseView> {
    return this.request<ListPaymentsResponseView>(
      "GET",
      "/api/connectors/payments",
      {
        query: { spaceId: opts?.spaceId, status: opts?.status, limit: opts?.limit },
        signal: opts?.signal,
      },
      opts?.spaceId ? { spaceId: opts.spaceId } : undefined,
    );
  }

  proposePayment(
    input: ProposePaymentApprovalInput,
    signal?: AbortSignal,
  ): Promise<ProposePaymentResponseView> {
    return this.request<ProposePaymentResponseView>(
      "POST",
      "/api/connectors/payments/propose",
      { body: input, signal },
      { spaceId: input.spaceId },
    );
  }

  resolvePayment(
    requestId: string,
    input: { readonly decision: "approve" | "reject"; readonly note?: string },
    signal?: AbortSignal,
    hint?: W3bShredded410Hint,
  ): Promise<ResolvePaymentResponseView> {
    return this.request<ResolvePaymentResponseView>(
      "POST",
      `/api/connectors/payments/${encodeURIComponent(requestId)}/resolve`,
      { body: input, signal },
      hint,
    );
  }

  // ── 6. Atomic Pre-Upgrade Snapshots & Rollback ────────────────────────────

  listUpgradeSnapshots(signal?: AbortSignal): Promise<{ snapshots: readonly UpgradeSnapshotSummaryView[] }> {
    return this.request("GET", "/api/system/upgrade-snapshots", { signal });
  }

  createUpgradeSnapshot(
    input: {
      readonly fromVersion?: string;
      readonly toVersion: string;
      readonly snapshotId?: string;
      readonly maxSnapshots?: number;
    },
    signal?: AbortSignal,
  ): Promise<{ snapshot: UpgradeSnapshotSummaryView }> {
    return this.request("POST", "/api/system/upgrade-snapshots", { body: input, signal });
  }

  rollbackUpgradeSnapshot(
    snapshotId: string,
    signal?: AbortSignal,
  ): Promise<RollbackUpgradeSnapshotResponseView> {
    return this.request<RollbackUpgradeSnapshotResponseView>(
      "POST",
      `/api/system/upgrade-snapshots/${encodeURIComponent(snapshotId)}/rollback`,
      { body: {}, signal },
    );
  }
}

export function createW3bClient(
  daemon: SilanDaemonClient,
  options: SilanW3bClientOptions = {},
): SilanW3bClient {
  return new SilanW3bClient(daemon, options);
}
