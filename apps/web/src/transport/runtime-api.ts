import type {
  ApprovalTimeHorizon,
  ConversationTurnsResponse,
  DaemonEventBatch,
  DetachedRunStatusView,
  MemoryLayer,
  MemoryScope,
  S2ResumeResponse,
  S2RunStopResponse,
  WorkspaceConversationSummary,
  WorkspaceGrantProposal,
  WorkspaceGrantRevokeProposal,
} from "@silan/contracts";
import { SilanApiError, buildQueryString, clampInt, type SilanHttpClient } from "./http.ts";
import {
  executeRuntimeTurnStream,
  type ExtendedTurnStreamEvent,
  type RuntimeTurnAttachmentPayload,
} from "./runtime-stream.ts";
import type {
  ListMemoriesParams,
  MemoryItemView,
  MemoryListPage,
  ResumeFiberInput,
  S2FiberDetail,
  S2ResumeResult,
  TurnExecutionResult,
} from "./types.ts";
import type { DiagnosticLogEntry } from "../lib/diagnostics-collector.ts";

export interface WorkQueueRunningItem {
  readonly id: string;
  readonly title: string;
  readonly detail?: string;
  readonly actorLabel?: string;
  readonly spaceId?: string | null;
  readonly startedAtMs: number;
  readonly deviceLabel?: string;
}

export interface WorkQueueWaitingItem {
  readonly id: string;
  readonly fiberId?: string;
  readonly title: string;
  readonly scopeText?: string;
  readonly spaceId?: string | null;
  readonly updatedAtMs: number;
}

export interface WorkQueueCompletedItem {
  readonly id: string;
  readonly title: string;
  readonly outcomeLabel?: string;
  readonly spaceId?: string | null;
  readonly targetNoteId?: string;
  readonly targetCanvasId?: string;
  readonly completedAtMs: number;
}

export interface WorkQueueSnapshot {
  readonly generatedAtMs: number;
  readonly running: readonly WorkQueueRunningItem[];
  readonly waitingConfirmation: readonly WorkQueueWaitingItem[];
  readonly recentCompleted: readonly WorkQueueCompletedItem[];
}

export interface UpgradeSharedSpaceResult {
  readonly spaceId: string;
  readonly sharedSpaceId?: string;
  readonly inviteCode: string;
  readonly inviteLink?: string;
  readonly upgraded: boolean;
}

export interface FeedbackBundleSubmissionInput {
  readonly kind: "bug" | "suggestion";
  readonly title: string;
  readonly description: string;
  readonly routeTag: string;
  readonly includeDiagnostics: boolean;
  readonly diagnostics?: readonly DiagnosticLogEntry[];
  readonly screenshot?: {
    readonly filename: string;
    readonly mimeType: string;
    readonly dataBase64: string;
  } | null;
  readonly clientMeta?: {
    readonly userAgent?: string;
    readonly viewport?: string;
    readonly timestampIso: string;
  };
}

export interface FeedbackBundleSubmissionResult {
  readonly ok: boolean;
  readonly bundleId: string;
  readonly savedPath: string;
  readonly createdAtMs: number;
}

export interface ModelsStatusProviderView {
  readonly providerId: string;
  readonly label: string;
  readonly configured: boolean;
  readonly isCustomGateway?: boolean;
  readonly models: ReadonlyArray<{
    readonly id: string;
    readonly label: string;
    readonly reasoning?: boolean;
  }>;
}

export interface ModelsStatusView {
  readonly defaultProvider: string | null;
  readonly defaultModelId: string | null;
  readonly providers: readonly ModelsStatusProviderView[];
}

export interface ParsedAttachmentPreviewItem {
  readonly kind: "image" | "table" | "pdf" | "text";
  readonly filename?: string;
  readonly summary?: string;
}

export interface ParseTurnAttachmentsResult {
  readonly attachments: readonly ParsedAttachmentPreviewItem[];
  readonly imageCount: number;
  readonly dynamicContextBlock: string;
}

function deriveFiberScopeText(fiber: Record<string, unknown>): string {
  const grantProposal =
    fiber.grantProposal && typeof fiber.grantProposal === "object"
      ? (fiber.grantProposal as Record<string, unknown>)
      : null;
  if (typeof grantProposal?.mountRoot === "string" && grantProposal.mountRoot.trim()) {
    return `授权目录：${grantProposal.mountRoot.trim()}`;
  }
  const grantRevokeProposal =
    fiber.grantRevokeProposal && typeof fiber.grantRevokeProposal === "object"
      ? (fiber.grantRevokeProposal as Record<string, unknown>)
      : null;
  if (typeof grantRevokeProposal?.mountRoot === "string" && grantRevokeProposal.mountRoot.trim()) {
    return `撤销目录授权：${grantRevokeProposal.mountRoot.trim()}`;
  }
  const horizon =
    fiber.approvalHorizon && typeof fiber.approvalHorizon === "object"
      ? (fiber.approvalHorizon as Record<string, unknown>)
      : null;
  if (typeof horizon?.scopeLabel === "string" && horizon.scopeLabel.trim()) {
    return horizon.scopeLabel.trim();
  }
  if (typeof horizon?.recipientOrTarget === "string" && horizon.recipientOrTarget.trim()) {
    return `目标：${horizon.recipientOrTarget.trim()}`;
  }
  const candidate =
    fiber.entrustmentScopeCandidate && typeof fiber.entrustmentScopeCandidate === "object"
      ? (fiber.entrustmentScopeCandidate as Record<string, unknown>)
      : null;
  if (typeof candidate?.scopeLabel === "string" && candidate.scopeLabel.trim()) {
    return candidate.scopeLabel.trim();
  }
  if (typeof fiber.targetMountRoot === "string" && fiber.targetMountRoot.trim()) {
    return `目标目录：${fiber.targetMountRoot.trim()}`;
  }
  if (Array.isArray(fiber.unifiedDiffs) && fiber.unifiedDiffs.length > 0) {
    const targets = fiber.unifiedDiffs
      .map((d) =>
        d && typeof d === "object" && typeof (d as Record<string, unknown>).target === "string"
          ? ((d as Record<string, unknown>).target as string)
          : "",
      )
      .filter((t): t is string => Boolean(t));
    if (targets.length > 0) {
      return `涉及 ${targets.length} 处目标：${targets.slice(0, 3).join("、")}${targets.length > 3 ? " 等" : ""}`;
    }
  }
  if (typeof fiber.toolName === "string" && fiber.toolName.trim()) {
    return `工具：${fiber.toolName.trim()}`;
  }
  return "仅限本次明确授权的范围";
}

function mapProjectedMemoryEntry(raw: Record<string, unknown>): MemoryItemView {
  const recordedAtMs =
    typeof raw.recordedAtMs === "number"
      ? raw.recordedAtMs
      : typeof raw.updatedAtMs === "number"
        ? raw.updatedAtMs
        : typeof raw.createdAtMs === "number"
          ? raw.createdAtMs
          : 0;
  return {
    id: String(raw.id ?? ""),
    title: typeof raw.title === "string" ? raw.title : "",
    content: typeof raw.content === "string" ? raw.content : "",
    scope: (typeof raw.scope === "string" ? raw.scope : "space") as MemoryScope,
    layer: (typeof raw.layer === "string" ? raw.layer : "L1") as MemoryLayer,
    spaceId: typeof raw.spaceId === "string" ? raw.spaceId : null,
    evidenceQuote: typeof raw.evidenceQuote === "string" ? raw.evidenceQuote : "",
    provenance: (typeof raw.provenance === "string" ? raw.provenance : "stated") as MemoryItemView["provenance"],
    lifecycleState: raw.lifecycleState === "archived" ? "archived" : "active",
    pinned: raw.pinned === true,
    updatedAtMs: recordedAtMs,
    createdAtMs: recordedAtMs,
    recordedAtMs,
    lineageId: typeof raw.lineageId === "string" ? raw.lineageId : undefined,
    revision: typeof raw.revision === "number" ? raw.revision : undefined,
    tags: Array.isArray(raw.tags) ? raw.tags.filter((t): t is string => typeof t === "string") : undefined,
    confidence: typeof raw.confidence === "number" ? raw.confidence : undefined,
    sourceRef: typeof raw.sourceRef === "string" ? raw.sourceRef : undefined,
    botId: typeof raw.botId === "string" ? raw.botId : raw.botId === null ? null : undefined,
    conversationId:
      typeof raw.conversationId === "string"
        ? raw.conversationId
        : raw.conversationId === null
          ? null
          : undefined,
    truthVerified: typeof raw.truthVerified === "boolean" ? raw.truthVerified : undefined,
  };
}

export function createRuntimeApi(http: SilanHttpClient) {
  async function listMemoriesPage(params?: ListMemoriesParams): Promise<MemoryListPage> {
    const scopes = params?.scope ? (Array.isArray(params.scope) ? params.scope : [params.scope]) : [];
    const layers = params?.layer ? (Array.isArray(params.layer) ? params.layer : [params.layer]) : [];
    const qs = buildQueryString({
      spaceId: params?.spaceId,
      scope: scopes.length > 0 ? scopes.join(",") : undefined,
      layer: layers.length > 0 ? layers.join(",") : undefined,
      limit: params?.limit !== undefined ? clampInt(params.limit, 1, 200) : undefined,
      offset: params?.offset !== undefined ? Math.max(0, Math.floor(params.offset)) : undefined,
      includeArchived: params?.includeArchived ? true : undefined,
      allowCrossSpace: params?.allowCrossSpace ? true : undefined,
      botId: params?.botId,
      conversationId: params?.conversationId,
    });

    const res = await http.fetchJson<{
      entries?: Record<string, unknown>[];
      total?: number;
      limit?: number;
      offset?: number;
    }>(`/api/memory${qs}`);

    const entries = (res.entries ?? []).map(mapProjectedMemoryEntry);
    return {
      entries,
      total: typeof res.total === "number" ? res.total : entries.length,
      limit: typeof res.limit === "number" ? res.limit : (params?.limit ?? 50),
      offset: typeof res.offset === "number" ? res.offset : (params?.offset ?? 0),
    };
  }

  return {
    // --- Daemon Event Stream Catch-Up ---
    getEvents(afterCursor = 0, limit = 100): Promise<DaemonEventBatch> {
      const qs = buildQueryString({
        afterCursor: Math.max(0, Math.floor(afterCursor)),
        limit: clampInt(limit, 1, 500),
      });
      return http.fetchJson<DaemonEventBatch>(`/api/events${qs}`);
    },

    // --- Conversations & Persisted Turns ---
    listConversations(spaceId: string): Promise<{
      spaceId: string;
      conversations: WorkspaceConversationSummary[];
    }> {
      return http.fetchJson(`/api/spaces/${encodeURIComponent(spaceId)}/conversations`);
    },

    listTurns(
      spaceId: string,
      conversationId?: string,
      opts?: {
        includeRecovery?: boolean;
        includeRunStatus?: boolean;
        limit?: number;
        beforeMs?: number;
      },
    ): Promise<ConversationTurnsResponse> {
      const qs = buildQueryString({
        conversationId,
        includeRecovery: opts?.includeRecovery ? "1" : undefined,
        includeRunStatus: opts?.includeRunStatus ? "1" : undefined,
        limit: opts?.limit,
        beforeMs: opts?.beforeMs,
      });
      return http.fetchJson<ConversationTurnsResponse>(
        `/api/spaces/${encodeURIComponent(spaceId)}/turns${qs}`,
      );
    },

    deleteConversation(
      spaceId: string,
      conversationId: string,
    ): Promise<{ deleted: true; spaceId: string; conversationId: string; deletedTurns: number }> {
      return http.fetchJson(
        `/api/spaces/${encodeURIComponent(spaceId)}/conversations/${encodeURIComponent(conversationId)}`,
        { method: "DELETE" },
      );
    },

    truncateConversationTurns(
      spaceId: string,
      conversationId: string,
      fromTurnId: string,
    ): Promise<{
      truncated: true;
      spaceId: string;
      conversationId: string;
      fromTurnId: string;
      deletedTurns: number;
      remainingTurns: number;
    }> {
      const qs = buildQueryString({ fromTurnId: fromTurnId.replace(/:user$/, "").trim() });
      return http.fetchJson(
        `/api/spaces/${encodeURIComponent(spaceId)}/conversations/${encodeURIComponent(conversationId)}/turns${qs}`,
        { method: "DELETE" },
      );
    },

    // --- Runtime Turn & S2 Control ---
    runTurn(input: {
      spaceId: string;
      conversationId?: string;
      prompt: string;
      provider?: string;
      providerId?: string;
      modelId?: string;
      thinkingEffort?: "off" | "low" | "medium" | "high";
      attachments?: readonly RuntimeTurnAttachmentPayload[];
      detachOnDisconnect?: boolean;
      clientRequestId?: string;
      signal?: AbortSignal;
      onStreamEvent?: (ev: ExtendedTurnStreamEvent) => void;
    }): Promise<TurnExecutionResult> {
      return executeRuntimeTurnStream({
        ...input,
        url: http.resolveUrl("/api/runtime/turn"),
        credentials: http.credentialsMode(),
        headers: http.headers(true),
        createError: (message, status, code, body) => new SilanApiError(message, status, code, body),
      });
    },

    // --- Prompt Bar Multimodal Attachments ---
    async parseAttachments(
      attachments: readonly RuntimeTurnAttachmentPayload[],
    ): Promise<ParseTurnAttachmentsResult> {
      const raw = await http.fetchJson<Record<string, unknown>>("/api/attachments/parse", {
        method: "POST",
        body: JSON.stringify({ attachments: [...attachments] }),
      });
      const rawItems = Array.isArray(raw.attachments) ? raw.attachments : [];
      const items: ParsedAttachmentPreviewItem[] = rawItems.map((entry) => {
        const rec = entry && typeof entry === "object" ? (entry as Record<string, unknown>) : {};
        const kindRaw = rec.kind;
        const kind: ParsedAttachmentPreviewItem["kind"] =
          kindRaw === "image" || kindRaw === "table" || kindRaw === "pdf" ? kindRaw : "text";
        const summary =
          kind === "table" && typeof rec.rowCount === "number"
            ? `${rec.rowCount} 行表格`
            : kind === "pdf" && typeof rec.byteLength === "number"
              ? `${Math.max(1, Math.round(rec.byteLength / 1024))} KB PDF`
              : kind === "image" && typeof rec.byteLength === "number"
                ? `${Math.max(1, Math.round(rec.byteLength / 1024))} KB 图片`
                : typeof rec.originalChars === "number"
                  ? `${rec.originalChars} 字`
                  : undefined;
        return {
          kind,
          filename: typeof rec.filename === "string" ? rec.filename : undefined,
          summary,
        };
      });
      return {
        attachments: items,
        imageCount: typeof raw.imageCount === "number" ? raw.imageCount : 0,
        dynamicContextBlock:
          typeof raw.dynamicContextBlock === "string" ? raw.dynamicContextBlock : "",
      };
    },

    // --- Muse-Style Live Work Queue (`GET /api/work-queue`) ---
    async getWorkQueue(opts?: { spaceId?: string }): Promise<WorkQueueSnapshot> {
      const qs = buildQueryString({ spaceId: opts?.spaceId });
      const raw = await http.fetchJson<Record<string, unknown>>(`/api/work-queue${qs}`);
      const now = typeof raw.generatedAtMs === "number" ? raw.generatedAtMs : Date.now();
      const rawRunning = Array.isArray(raw.running)
        ? raw.running
        : Array.isArray(raw.activeRuns)
          ? raw.activeRuns
          : Array.isArray(raw.executing)
            ? raw.executing
            : [];
      const rawWaiting = Array.isArray(raw.waitingConfirmation)
        ? raw.waitingConfirmation
        : Array.isArray(raw.pendingConfirmations)
          ? raw.pendingConfirmations
          : Array.isArray(raw.pendingApprovals)
            ? raw.pendingApprovals
            : Array.isArray(raw.waiting)
              ? raw.waiting
              : [];
      const rawCompleted = Array.isArray(raw.recentCompleted)
        ? raw.recentCompleted
        : Array.isArray(raw.completed)
          ? raw.completed
          : [];

      return {
        generatedAtMs: now,
        running: rawRunning
          .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object"))
          .map((r, idx) => ({
            id: String(r.id ?? r.runId ?? `run_${idx}`),
            title: String(r.title ?? r.objective ?? r.summary ?? "正在执行任务"),
            detail: typeof r.detail === "string" ? r.detail : undefined,
            actorLabel:
              typeof r.actorLabel === "string"
                ? r.actorLabel
                : typeof r.agentLabel === "string"
                  ? r.agentLabel
                  : typeof r.botName === "string"
                    ? r.botName
                    : undefined,
            spaceId: typeof r.spaceId === "string" ? r.spaceId : null,
            startedAtMs: typeof r.startedAtMs === "number" ? r.startedAtMs : now,
            deviceLabel: typeof r.deviceLabel === "string" ? r.deviceLabel : "本机",
          })),
        waitingConfirmation: rawWaiting
          .filter((w): w is Record<string, unknown> => Boolean(w && typeof w === "object"))
          .map((w, idx) => ({
            id: String(w.id ?? w.fiberId ?? `wait_${idx}`),
            fiberId: typeof w.fiberId === "string" ? w.fiberId : typeof w.id === "string" ? w.id : undefined,
            title: String(w.title ?? w.label ?? w.summary ?? "待确认操作"),
            scopeText: typeof w.scopeText === "string" ? w.scopeText : undefined,
            spaceId: typeof w.spaceId === "string" ? w.spaceId : null,
            updatedAtMs:
              typeof w.updatedAtMs === "number"
                ? w.updatedAtMs
                : typeof w.createdAtMs === "number"
                  ? w.createdAtMs
                  : now,
          })),
        recentCompleted: rawCompleted
          .filter((c): c is Record<string, unknown> => Boolean(c && typeof c === "object"))
          .map((c, idx) => ({
            id: String(c.id ?? c.entryId ?? `done_${idx}`),
            title: String(c.title ?? c.headline ?? c.label ?? "后台协作已完成"),
            outcomeLabel:
              typeof c.outcomeLabel === "string"
                ? c.outcomeLabel
                : typeof c.summary === "string"
                  ? c.summary
                  : undefined,
            spaceId: typeof c.spaceId === "string" ? c.spaceId : null,
            targetNoteId: typeof c.targetNoteId === "string" ? c.targetNoteId : undefined,
            targetCanvasId: typeof c.targetCanvasId === "string" ? c.targetCanvasId : undefined,
            completedAtMs:
              typeof c.completedAtMs === "number"
                ? c.completedAtMs
                : typeof c.finishedAtMs === "number"
                  ? c.finishedAtMs
                  : typeof c.occurredAtMs === "number"
                    ? c.occurredAtMs
                    : now,
          })),
      };
    },

    // --- Personal Space Direct Invite -> Auto-Upgrade to Shared Space ---
    async upgradeSpaceToShared(
      spaceId: string,
      input?: { readonly role?: "editor" | "viewer"; readonly note?: string },
    ): Promise<UpgradeSharedSpaceResult> {
      const raw = await http.fetchJson<Record<string, unknown>>(
        `/api/spaces/${encodeURIComponent(spaceId)}/upgrade-shared`,
        {
          method: "POST",
          body: JSON.stringify(input ?? {}),
        },
      );
      const inviteObj =
        raw.invite && typeof raw.invite === "object" ? (raw.invite as Record<string, unknown>) : null;
      const inviteCode =
        (typeof inviteObj?.inviteToken === "string" && inviteObj.inviteToken.trim()) ||
        (typeof inviteObj?.token === "string" && inviteObj.token.trim()) ||
        (typeof inviteObj?.code === "string" && inviteObj.code.trim()) ||
        (typeof raw.inviteToken === "string" && raw.inviteToken.trim()) ||
        (typeof raw.inviteCode === "string" && raw.inviteCode.trim()) ||
        "";
      const inviteLink =
        (typeof raw.inviteLink === "string" && raw.inviteLink.trim()) ||
        (typeof raw.inviteUrl === "string" && raw.inviteUrl.trim()) ||
        (typeof inviteObj?.inviteLink === "string" && inviteObj.inviteLink.trim()) ||
        (typeof inviteObj?.url === "string" && inviteObj.url.trim()) ||
        (inviteCode ? `silan://join/${inviteCode}` : undefined);
      const sharedObj =
        raw.sharedSpace && typeof raw.sharedSpace === "object"
          ? (raw.sharedSpace as Record<string, unknown>)
          : null;
      const resolvedSharedSpaceId =
        (typeof raw.sharedSpaceId === "string" && raw.sharedSpaceId.trim()) ||
        (typeof sharedObj?.id === "string" && sharedObj.id.trim()) ||
        undefined;
      return {
        spaceId: typeof raw.spaceId === "string" ? raw.spaceId : spaceId,
        sharedSpaceId: resolvedSharedSpaceId,
        inviteCode,
        inviteLink,
        upgraded: raw.upgraded !== false,
      };
    },

    // --- Models Status Cascade (`GET /api/models/status`) ---
    async getModelsStatus(): Promise<ModelsStatusView | null> {
      const raw = await http.fetchJson<Record<string, unknown>>("/api/models/status");
      if (!raw || typeof raw !== "object" || !Array.isArray(raw.providers)) return null;
      const providers: ModelsStatusProviderView[] = raw.providers
        .filter((p): p is Record<string, unknown> => Boolean(p && typeof p === "object"))
        .map((p) => {
          const providerId = String(p.providerId ?? p.id ?? "");
          const modelsRaw = Array.isArray(p.models) ? p.models : [];
          return {
            providerId,
            label: String(p.label ?? p.displayName ?? providerId),
            configured: p.configured !== false,
            isCustomGateway: p.isCustomGateway === true,
            models: modelsRaw
              .map((m) => {
                if (typeof m === "string") return { id: m, label: m };
                if (m && typeof m === "object") {
                  const mr = m as Record<string, unknown>;
                  const id = String(mr.id ?? mr.modelId ?? "");
                  return {
                    id,
                    label: String(mr.label ?? mr.name ?? mr.displayName ?? id),
                    reasoning: mr.reasoning === true,
                  };
                }
                return { id: "", label: "" };
              })
              .filter((m) => m.id.length > 0),
          };
        })
        .filter((p) => p.providerId.length > 0);

      return {
        defaultProvider: typeof raw.defaultProvider === "string" ? raw.defaultProvider : null,
        defaultModelId: typeof raw.defaultModelId === "string" ? raw.defaultModelId : null,
        providers,
      };
    },

    // --- Beta Feedback & Diagnostic Bundle (`POST /api/system/feedback-bundle`) ---
    async submitFeedbackBundle(
      input: FeedbackBundleSubmissionInput,
    ): Promise<FeedbackBundleSubmissionResult> {
      const raw = await http.fetchJson<Record<string, unknown>>("/api/system/feedback-bundle", {
        method: "POST",
        body: JSON.stringify(input),
      });
      const savedPath =
        (typeof raw.savedPath === "string" && raw.savedPath) ||
        (typeof raw.bundleDir === "string" && raw.bundleDir) ||
        (typeof raw.directoryPath === "string" && raw.directoryPath) ||
        (typeof raw.path === "string" && raw.path) ||
        "";
      return {
        ok: raw.ok !== false,
        bundleId:
          (typeof raw.bundleId === "string" && raw.bundleId) ||
          (typeof raw.id === "string" && raw.id) ||
          `fb_${Date.now().toString(36)}`,
        savedPath,
        createdAtMs: typeof raw.createdAtMs === "number" ? raw.createdAtMs : Date.now(),
      };
    },

    steerRun(
      spaceId: string,
      runId: string,
      instruction: string,
      mode?: "all" | "one-at-a-time",
    ): Promise<{ queued: true; runId: string; messageId: string; queueDepth: number }> {
      return http.fetchJson(
        `/api/spaces/${encodeURIComponent(spaceId)}/s2/runs/${encodeURIComponent(runId)}/steer`,
        {
          method: "POST",
          body: JSON.stringify({
            message: instruction,
            ...(mode ? { mode } : {}),
          }),
        },
      );
    },

    followUpRun(
      spaceId: string,
      runId: string,
      message: string,
    ): Promise<{ queued: true; runId: string; messageId: string; queueDepth: number }> {
      return http.fetchJson(
        `/api/spaces/${encodeURIComponent(spaceId)}/s2/runs/${encodeURIComponent(runId)}/follow-up`,
        {
          method: "POST",
          body: JSON.stringify({ message }),
        },
      );
    },

    getRunStatus(spaceId: string, runId: string): Promise<DetachedRunStatusView> {
      return http.fetchJson<DetachedRunStatusView>(
        `/api/spaces/${encodeURIComponent(spaceId)}/s2/runs/${encodeURIComponent(runId)}`,
      );
    },

    stopRun(spaceId: string, runId: string): Promise<S2RunStopResponse> {
      return http.fetchJson<S2RunStopResponse>(
        `/api/spaces/${encodeURIComponent(spaceId)}/s2/runs/${encodeURIComponent(runId)}/stop`,
        {
          method: "POST",
          body: JSON.stringify({}),
        },
      );
    },

    async getFiberDetail(spaceId: string, fiberId: string): Promise<S2FiberDetail> {
      const res = await http.fetchJson<{ fiber: Record<string, unknown> }>(
        `/api/spaces/${encodeURIComponent(spaceId)}/s2/fibers/${encodeURIComponent(fiberId)}`,
      );
      const f = res.fiber ?? (res as unknown as Record<string, unknown>);
      const unifiedDiffs = Array.isArray(f.unifiedDiffs)
        ? f.unifiedDiffs.filter(
            (d): d is { target: string; diff: string } =>
              Boolean(
                d &&
                  typeof d === "object" &&
                  typeof (d as Record<string, unknown>).target === "string" &&
                  typeof (d as Record<string, unknown>).diff === "string",
              ),
          )
        : [];

      return {
        fiberId: String(f.fiberId ?? fiberId),
        spaceId: String(f.spaceId ?? spaceId),
        kind: f.kind === "confirmation" || f.kind === "mcp_effect" ? f.kind : "batch_coedit",
        status:
          f.status === "resumed" || f.status === "rejected" || f.status === "stale"
            ? f.status
            : "suspended",
        batchId: typeof f.batchId === "string" ? f.batchId : null,
        summary: typeof f.summary === "string" ? f.summary : "",
        scopeText: deriveFiberScopeText(f),
        unifiedDiffs,
        authorityEpoch: typeof f.authorityEpoch === "number" ? f.authorityEpoch : 1,
        mandateFingerprint: typeof f.mandateFingerprint === "string" ? f.mandateFingerprint : "",
        hasResumeSnapshot: f.hasResumeSnapshot === true,
        staleReason: typeof f.staleReason === "string" ? f.staleReason : null,
        explicitOnceEligible: typeof f.explicitOnceEligible === "boolean" ? f.explicitOnceEligible : undefined,
        approvalHorizon: (f.approvalHorizon as ApprovalTimeHorizon | null | undefined) ?? null,
        grantProposal: (f.grantProposal as WorkspaceGrantProposal | null | undefined) ?? null,
        grantRevokeProposal: (f.grantRevokeProposal as WorkspaceGrantRevokeProposal | null | undefined) ?? null,
        entrustmentScopeCandidate:
          (f.entrustmentScopeCandidate as Readonly<Record<string, unknown>> | null | undefined) ?? null,
        allowInPlaceTermOverride: f.allowInPlaceTermOverride === true,
        allowedTermOverridePresets: Array.isArray(f.allowedTermOverridePresets)
          ? f.allowedTermOverridePresets.filter((p): p is string => typeof p === "string")
          : undefined,
        targetMountRoot: typeof f.targetMountRoot === "string" ? f.targetMountRoot : null,
        conversationId: typeof f.conversationId === "string" ? f.conversationId : null,
        turnId: typeof f.turnId === "string" ? f.turnId : null,
        toolName: typeof f.toolName === "string" ? f.toolName : null,
        nodeProposal: (f.nodeProposal as Readonly<Record<string, unknown>> | null | undefined) ?? null,
        createdAtMs: typeof f.createdAtMs === "number" ? f.createdAtMs : 0,
        updatedAtMs: typeof f.updatedAtMs === "number" ? f.updatedAtMs : 0,
      };
    },

    async resumeFiber(
      spaceId: string,
      fiberId: string,
      input: ResumeFiberInput,
    ): Promise<S2ResumeResult> {
      const resolvedReason = (input.reason ?? input.note)?.trim();
      const body: Record<string, unknown> = {
        approved: input.approved,
      };
      if (resolvedReason && resolvedReason.length > 0) {
        body.reason = resolvedReason;
      }
      if (input.continueRun !== undefined) {
        body.continueRun = input.continueRun;
      }
      if (input.stream !== undefined) {
        body.stream = input.stream;
      }
      if (input.approved && input.grantDecision !== undefined) {
        body.grantDecision = input.grantDecision;
      }
      if (input.detachOnDisconnect !== undefined) {
        body.detachOnDisconnect = input.detachOnDisconnect;
      }

      const raw = await http.fetchJson<S2ResumeResponse & Record<string, unknown>>(
        `/api/spaces/${encodeURIComponent(spaceId)}/s2/fibers/${encodeURIComponent(fiberId)}/resume`,
        {
          method: "POST",
          body: JSON.stringify(body),
        },
      );

      const status = raw.status as S2ResumeResult["status"];
      const actionStatus = raw.actionStatus;
      const approvalStatus = raw.approvalStatus;
      const applied =
        status === "committed" ||
        status === "confirmed" ||
        status === "resumed" ||
        status === "completed" ||
        actionStatus === "executed" ||
        raw.actionExecuted === true ||
        (approvalStatus === "approved" &&
          actionStatus !== "failed" &&
          actionStatus !== "revoked" &&
          actionStatus !== "timed_out" &&
          actionStatus !== "outcome_unknown" &&
          actionStatus !== "in_flight" &&
          status !== "action_failed" &&
          status !== "rolled_back" &&
          status !== "compensation_incomplete" &&
          status !== "wake_rejected" &&
          status !== "dispatched");

      const resumedRunId =
        (typeof raw.continuationRunId === "string" && raw.continuationRunId) ||
        (typeof raw.resumedRunId === "string" && raw.resumedRunId) ||
        (typeof raw.runId === "string" && raw.runId) ||
        undefined;

      const message =
        (typeof raw.message === "string" && raw.message) ||
        raw.twoLineReceipt?.actionLine ||
        (typeof raw.reason === "string" && raw.reason) ||
        (typeof raw.error === "string" && raw.error) ||
        undefined;

      return {
        status,
        applied,
        actionStatus,
        approvalStatus,
        actionExecuted: raw.actionExecuted,
        actionDispatched: raw.actionDispatched,
        actionError: raw.actionError,
        fiberId: raw.fiberId,
        batchId: raw.batchId,
        batchIds: raw.batchIds,
        manifest: raw.manifest,
        grantOutcome: raw.grantOutcome,
        grantRevokeOutcome: raw.grantRevokeOutcome,
        resumedRunId,
        continuationRunId: raw.continuationRunId,
        continuationStatus: raw.continuationStatus,
        continuationCompleted: raw.continuationCompleted,
        continuationError: raw.continuationError,
        suspendedFiberId: raw.suspendedFiberId,
        touchedNotes: raw.touchedNotes,
        replyText: raw.replyText,
        twoLineReceipt: raw.twoLineReceipt,
        message,
        reason: raw.reason,
        error: raw.error,
        raw,
      };
    },

    undoBatch(spaceId: string, batchId: string): Promise<unknown> {
      return http.fetchJson(
        `/api/spaces/${encodeURIComponent(spaceId)}/s2/batches/${encodeURIComponent(batchId)}/undo`,
        {
          method: "POST",
          body: JSON.stringify({}),
        },
      );
    },

    // --- Projected Memory Ledger ---
    listMemoriesPage,

    async listMemories(spaceIdOrParams?: string | ListMemoriesParams): Promise<MemoryItemView[]> {
      const params: ListMemoriesParams | undefined =
        typeof spaceIdOrParams === "string"
          ? { spaceId: spaceIdOrParams }
          : spaceIdOrParams;
      const page = await listMemoriesPage(params);
      return page.entries;
    },

    deleteMemory(id: string): Promise<unknown> {
      return http.fetchJson(`/api/memory/${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
    },
  };
}
