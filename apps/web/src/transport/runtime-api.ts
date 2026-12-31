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
import { executeRuntimeTurnStream } from "./runtime-stream.ts";
import type {
  ListMemoriesParams,
  MemoryItemView,
  MemoryListPage,
  ResumeFiberInput,
  S2FiberDetail,
  S2ResumeResult,
  TurnExecutionResult,
  TurnStreamEvent,
} from "./types.ts";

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

    // --- Runtime Turn & S2 Control ---
    runTurn(input: {
      spaceId: string;
      conversationId?: string;
      prompt: string;
      thinkingEffort?: "off" | "low" | "medium" | "high";
      detachOnDisconnect?: boolean;
      clientRequestId?: string;
      signal?: AbortSignal;
      onStreamEvent?: (ev: TurnStreamEvent) => void;
    }): Promise<TurnExecutionResult> {
      return executeRuntimeTurnStream({
        ...input,
        url: http.resolveUrl("/api/runtime/turn"),
        credentials: http.credentialsMode(),
        headers: http.headers(true),
        createError: (message, status, code, body) => new SilanApiError(message, status, code, body),
      });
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
