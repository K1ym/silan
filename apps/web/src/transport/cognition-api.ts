import type {
  BackgroundCognitionBillingSource,
  BackgroundCognitionBudgetPolicy,
  BackgroundCognitionPromptState,
  BackgroundCognitionRouteMode,
  Bot,
  BotCapPreset,
  BotDisclosurePolicy,
  ConsolidationBatchSummary,
  ConsolidationBudget,
  HybridMemorySearchInput,
  HybridMemorySearchResult,
  MemoryConflictCandidate,
  MemoryConflictCandidateStatus,
  MemoryLayer,
  MemoryScope,
  NoteBacklinkSummary,
  NoteDocument,
  PartialBotDisclosurePolicy,
  Space,
  SpaceBot,
  SpaceBotStatus,
  SpeakerAttribution,
  UpdateBotInput,
  UpdateMemoryInput,
  UpdateSpaceBotInput,
  WikiCompileBatchSummary,
  WikiLintReport,
  WikiPageStatus,
  WikiUndoResult,
} from "@silan/contracts";
import { SilanApiError, buildQueryString, clampInt, fetchJson, requestRaw } from "./http.ts";
import type { ListMemoriesParams, MemoryItemView, MemoryListPage, TurnCitationView } from "./types.ts";

const enc = encodeURIComponent;

export interface MemoryEvidenceView {
  readonly memoryId: string;
  readonly lineageId: string;
  readonly revision: number;
  readonly compartmentId: string;
  readonly scope: MemoryScope;
  readonly spaceId: string | null;
  readonly provenance: MemoryItemView["provenance"];
  readonly worldScope: "real" | "hypothetical" | "counterfactual";
  readonly evidenceQuote: string;
  readonly sourceRef?: string;
  readonly validFromMs: number;
  readonly validToMs: number | null;
  readonly expiresAtMs: number | null;
  readonly recordedAtMs: number;
}

export interface CreateMemoryPayload {
  readonly scope: MemoryScope;
  readonly spaceId?: string | null;
  readonly conversationId?: string | null;
  readonly botId?: string | null;
  readonly layer?: MemoryLayer;
  readonly title: string;
  readonly content: string;
  readonly evidenceQuote: string;
  readonly sourceRef?: string;
  readonly provenance?: MemoryItemView["provenance"];
  readonly worldScope?: "real" | "hypothetical" | "counterfactual";
  readonly confidence?: number;
  readonly pinned?: boolean;
  readonly tags?: string[];
}

export interface MemorySuppressionView {
  readonly id: string;
  readonly compartmentId: string;
  readonly scope: MemoryScope;
  readonly spaceId: string | null;
  readonly conversationId: string | null;
  readonly botId: string | null;
  readonly topicPattern: string;
  readonly reason: string;
  readonly createdBy: string;
  readonly blockAllProvenance: boolean;
  readonly active: boolean;
  readonly createdAtMs: number;
}

export interface CreateSuppressionPayload {
  readonly scope: MemoryScope;
  readonly spaceId?: string | null;
  readonly conversationId?: string | null;
  readonly botId?: string | null;
  readonly topicPattern: string;
  readonly reason: string;
  readonly blockAllProvenance?: boolean;
}

export interface MemoryAccessLogEntryView {
  readonly id: number;
  readonly tsMs: number;
  readonly actorId: string;
  readonly operation: string;
  readonly layer: MemoryLayer;
  readonly callerSpaceId: string | null;
  readonly callerConversationId: string | null;
  readonly targetMemoryId: string | null;
  readonly targetSpaceId: string | null;
  readonly targetCompartmentId: string | null;
  readonly crossSpace: boolean;
  readonly allowed: boolean;
  readonly resultCount: number;
}

export interface BackgroundCognitionSpendSnapshotView {
  readonly dayKey: string;
  readonly monthKey: string;
  readonly dailySpentUsd: number;
  readonly monthlySpentUsd: number;
  readonly dailyMeteredSpentUsd: number;
  readonly monthlyMeteredSpentUsd: number;
}

export interface BackgroundBudgetResponse {
  readonly policy: BackgroundCognitionBudgetPolicy;
  readonly customized: boolean;
  readonly spend: BackgroundCognitionSpendSnapshotView;
  readonly activeBackgroundTasks?: number;
}

export interface UpdateBackgroundBudgetPayload {
  readonly enabled?: boolean;
  readonly paused?: boolean;
  readonly runSchedule?: "idle_auto" | "on_demand_only";
  readonly routeMode?: BackgroundCognitionRouteMode;
  readonly dailyReminderLimitUsd?: number | null;
  readonly monthlyReminderLimitUsd?: number | null;
  readonly exemptMeteredRatioCapForSubscriptionOrLocal?: boolean;
  readonly billingSource?: BackgroundCognitionBillingSource;
  readonly promptState?: BackgroundCognitionPromptState;
  readonly action?: "update" | "confirm_enable" | "pause" | "resume" | "acknowledge_threshold";
}

export type ConsolidateMemoryResponse =
  | {
      readonly skipped: true;
      readonly status: string;
      readonly requiresInquiry: boolean;
      readonly inquiryKind?: "first_enable" | "threshold_reached";
      readonly reason: string;
      readonly policy?: BackgroundCognitionBudgetPolicy;
      readonly spend?: BackgroundCognitionSpendSnapshotView;
    }
  | {
      readonly skipped?: false;
      readonly batch: ConsolidationBatchSummary;
      readonly summarizedEntryIds: string[];
      readonly mergedSurvivorIds: string[];
      readonly supersededDuplicateIds: string[];
      readonly demotedEntryIds?: string[];
      readonly archivedEntryIds?: string[];
      readonly conflictCandidates: MemoryConflictCandidate[];
      readonly dailySpendUsdAfterRun: number;
    };

export interface UndoConsolidationResponse {
  readonly batchId: string;
  readonly restoredEntryIds: string[];
  readonly removedEntryIds: string[];
  readonly removedConflictIds: string[];
  readonly skippedSuppressedIds: string[];
  readonly undoneAtMs: number;
}

export type WikiPageRecord = NoteDocument & { readonly summary?: string };

export interface WikiCompileResponse {
  readonly batch: WikiCompileBatchSummary;
  readonly lint: WikiLintReport;
  readonly budgetStatus: string;
  readonly exemptFromMeteredRatioCap: boolean;
  readonly reason?: string;
}

export type BotDetail = Bot;

export interface CreateBotPayload {
  readonly name: string;
  readonly handle?: string;
  readonly description?: string;
  readonly discipline?: string;
  readonly personaPrompt: string;
  readonly defaultProvider?: string;
  readonly defaultModel?: string;
  readonly defaultHarness?: string;
  readonly capPreset?: Partial<BotCapPreset>;
  readonly disclosurePolicy?: Partial<BotDisclosurePolicy>;
  readonly tags?: string[];
}

export interface AttachSpaceBotPayload {
  readonly botId: string;
  readonly roleLabel?: string;
  readonly status?: SpaceBotStatus;
  readonly providerOverride?: string;
  readonly modelOverride?: string;
  readonly harnessOverride?: string;
  readonly capCeiling?: Partial<BotCapPreset>;
  readonly disclosureOverride?: PartialBotDisclosurePolicy;
}

export interface BotDetailResponse {
  readonly bot: BotDetail;
  readonly spaces: SpaceBot[];
  readonly archivedMemoryCount?: number;
}

export interface SpaceBotMountEntry extends SpaceBot {
  readonly bot: BotDetail | null;
}

export interface BotConversationSummary {
  readonly conversationId: string;
  readonly turnCount: number;
  readonly firstTurnAtMs: number;
  readonly lastTurnAtMs: number;
  readonly lastSpeaker: SpeakerAttribution | null;
  readonly lastMode: string | null;
  readonly preview: string;
}

export interface BotDirectTurnRecord {
  readonly id: string;
  readonly conversationId: string;
  readonly turnWeight: "lightweight" | "heavyweight";
  readonly userPrompt: string;
  readonly assistantReply: string;
  readonly provider: string | null;
  readonly modelId: string | null;
  readonly harness: string;
  readonly speaker: SpeakerAttribution | null;
  readonly mode: "model" | "local_context_only" | null;
  readonly citations: readonly TurnCitationView[];
  readonly createdAtMs: number;
}

export interface RunBotDirectTurnInput {
  readonly conversationId?: string;
  readonly prompt: string;
  readonly explicitWeight?: "lightweight" | "heavyweight";
  readonly provider?: string;
  readonly modelId?: string;
  readonly harness?: string;
  readonly thinkingEffort?: "off" | "low" | "medium" | "high";
  readonly maxTokens?: number;
  readonly includeArchived?: boolean;
  readonly stream?: boolean;
  readonly locale?: "zh" | "en";
  readonly signal?: AbortSignal;
  readonly onTextDelta?: (delta: string) => void;
}

export interface RunBotDirectTurnResult {
  readonly turnId: string;
  readonly botId: string;
  readonly conversationId: string;
  readonly turnWeight: "lightweight" | "heavyweight";
  readonly mode: "model" | "local_context_only";
  readonly replyText: string;
  readonly executedHarness?: string;
  readonly speaker?: SpeakerAttribution;
  readonly citations: readonly TurnCitationView[];
}

function mapRawMemoryEntry(raw: Record<string, unknown>): MemoryItemView {
  const ts =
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
    updatedAtMs: ts,
    createdAtMs: ts,
    recordedAtMs: ts,
    lineageId: typeof raw.lineageId === "string" ? raw.lineageId : undefined,
    revision: typeof raw.revision === "number" ? raw.revision : undefined,
    tags: Array.isArray(raw.tags) ? raw.tags.filter((t): t is string => typeof t === "string") : undefined,
    confidence: typeof raw.confidence === "number" ? raw.confidence : undefined,
    sourceRef: typeof raw.sourceRef === "string" ? raw.sourceRef : undefined,
    botId: typeof raw.botId === "string" ? raw.botId : raw.botId === null ? null : undefined,
    conversationId: typeof raw.conversationId === "string" ? raw.conversationId : raw.conversationId === null ? null : undefined,
    truthVerified: typeof raw.truthVerified === "boolean" ? raw.truthVerified : undefined,
  };
}

function normalizeCitations(rawList: unknown): TurnCitationView[] {
  if (!Array.isArray(rawList)) return [];
  const out: TurnCitationView[] = [];
  rawList.forEach((entry, idx) => {
    if (!entry || typeof entry !== "object") return;
    const rec = entry as Record<string, unknown>;
    const title = typeof rec.title === "string" ? rec.title.trim() : "";
    if (!title) return;
    out.push({
      id: typeof rec.id === "string" ? rec.id : `cit_${idx}`,
      title,
      scope: typeof rec.scope === "string" ? rec.scope : undefined,
      evidenceQuote: typeof rec.evidenceQuote === "string" ? rec.evidenceQuote : undefined,
    });
  });
  return out;
}

function normalizeDirectTurnPayload(
  raw: Record<string, unknown>,
  botId: string,
  fallbackConvId?: string,
  streamedReply?: string,
): RunBotDirectTurnResult {
  const mr = raw.modelResult && typeof raw.modelResult === "object" ? (raw.modelResult as Record<string, unknown>) : null;
  const replyText =
    (typeof raw.replyText === "string" && raw.replyText) ||
    (typeof mr?.text === "string" && mr.text) ||
    streamedReply ||
    "";
  return {
    turnId: typeof raw.turnId === "string" ? raw.turnId : `bturn_${Date.now()}`,
    botId: typeof raw.botId === "string" ? raw.botId : botId,
    conversationId: typeof raw.conversationId === "string" ? raw.conversationId : (fallbackConvId ?? `bconv_${Date.now()}`),
    turnWeight: raw.turnWeight === "heavyweight" ? "heavyweight" : "lightweight",
    mode: raw.mode === "local_context_only" ? "local_context_only" : "model",
    replyText,
    executedHarness: typeof raw.executedHarness === "string" ? raw.executedHarness : undefined,
    speaker: raw.speaker && typeof raw.speaker === "object" ? (raw.speaker as SpeakerAttribution) : undefined,
    citations: normalizeCitations(raw.memoryCitations ?? raw.citations),
  };
}

async function readBotTurnSse(
  body: ReadableStream<Uint8Array>,
  botId: string,
  fallbackConvId: string | undefined,
  onTextDelta?: (delta: string) => void,
): Promise<RunBotDirectTurnResult> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  let streamedReply = "";
  let meta: Record<string, unknown> = {};
  let doneData: Record<string, unknown> | null = null;
  let streamErr: { message: string; status: number; code?: string; body?: unknown } | null = null;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
      let sep = buf.indexOf("\n\n");
      while (sep !== -1) {
        const frame = buf.slice(0, sep);
        buf = buf.slice(sep + 2);
        let ev = "message";
        const dataLines: string[] = [];
        for (const line of frame.split("\n")) {
          if (line.startsWith("event:")) ev = line.slice(6).trim();
          else if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
        }
        const rawData = dataLines.join("\n").trim();
        if (rawData) {
          try {
            const data = JSON.parse(rawData) as Record<string, unknown>;
            if (ev === "meta") meta = { ...meta, ...data };
            else if (ev === "text_delta" && typeof data.delta === "string") {
              streamedReply += data.delta;
              onTextDelta?.(data.delta);
            } else if (ev === "done") doneData = data;
            else if (ev === "error") {
              streamErr = {
                message: (typeof data.message === "string" && data.message) || (typeof data.error === "string" && data.error) || "流式传输中断",
                status: typeof data.status === "number" ? data.status : 500,
                code: typeof data.error === "string" ? data.error : undefined,
                body: data,
              };
            }
          } catch { /* skip malformed SSE JSON */ }
        }
        sep = buf.indexOf("\n\n");
      }
    }
  } finally {
    reader.releaseLock();
  }

  if (streamErr) throw new SilanApiError(streamErr.message, streamErr.status, streamErr.code, streamErr.body);
  return normalizeDirectTurnPayload({ ...meta, ...(doneData ?? {}) }, botId, fallbackConvId, streamedReply);
}

const jsonPost = <T>(path: string, body: unknown) =>
  fetchJson<T>(path, { method: "POST", body: JSON.stringify(body) });

export const cognitionApi = {
  // --- Memory Full-Lifecycle ---
  async listMemories(params?: ListMemoriesParams): Promise<MemoryListPage> {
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
    const res = await fetchJson<{ entries?: Record<string, unknown>[]; total?: number; limit?: number; offset?: number }>(`/api/memory${qs}`);
    const entries = (res.entries ?? []).map(mapRawMemoryEntry);
    return { entries, total: typeof res.total === "number" ? res.total : entries.length, limit: res.limit ?? (params?.limit ?? 50), offset: res.offset ?? (params?.offset ?? 0) };
  },

  async getMemory(id: string, opts?: { allowCrossSpace?: boolean; includeArchived?: boolean; includeHistory?: boolean }): Promise<MemoryItemView> {
    const qs = buildQueryString({
      allowCrossSpace: opts?.allowCrossSpace ? true : undefined,
      includeArchived: opts?.includeArchived ? true : undefined,
      includeHistory: opts?.includeHistory ? true : undefined,
    });
    const res = await fetchJson<{ entry: Record<string, unknown> }>(`/api/memory/${enc(id)}${qs}`);
    return mapRawMemoryEntry(res.entry);
  },

  async createMemory(input: CreateMemoryPayload): Promise<MemoryItemView> {
    const body: Record<string, unknown> = {
      scope: input.scope,
      layer: input.layer ?? "L1",
      title: input.title.trim(),
      content: input.content.trim(),
      evidenceQuote: input.evidenceQuote.trim(),
      worldScope: input.worldScope ?? "real",
      pinned: input.pinned ?? false,
      tags: input.tags ?? [],
    };
    if ((input.scope === "space" || input.scope === "botInSpace" || input.scope === "conversation") && input.spaceId) body.spaceId = input.spaceId;
    if (input.scope === "conversation" && input.conversationId) body.conversationId = input.conversationId.trim();
    if ((input.scope === "bot" || input.scope === "botInSpace") && input.botId) body.botId = input.botId;
    if (input.sourceRef?.trim()) body.sourceRef = input.sourceRef.trim();
    if (input.provenance) body.provenance = input.provenance;
    if (input.confidence !== undefined) body.confidence = input.confidence;
    const res = await jsonPost<{ entry: Record<string, unknown> }>("/api/memory", body);
    return mapRawMemoryEntry(res.entry);
  },

  async updateMemory(id: string, patch: UpdateMemoryInput): Promise<{ entry: MemoryItemView; previousMemoryId: string }> {
    const res = await fetchJson<{ entry: Record<string, unknown>; previousMemoryId: string }>(`/api/memory/${enc(id)}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    });
    return { entry: mapRawMemoryEntry(res.entry), previousMemoryId: res.previousMemoryId };
  },

  deleteMemory: (id: string) =>
    fetchJson<{ deleted: true; lineageId: string; deletedRevisions: number }>(`/api/memory/${enc(id)}`, { method: "DELETE" }),

  async archiveMemory(id: string, reason?: string): Promise<MemoryItemView> {
    const res = await jsonPost<{ entry: Record<string, unknown> }>(`/api/memory/${enc(id)}/archive`, reason?.trim() ? { reason: reason.trim() } : {});
    return mapRawMemoryEntry(res.entry);
  },

  async wakeMemory(id: string, reason?: string): Promise<MemoryItemView> {
    const res = await jsonPost<{ entry: Record<string, unknown> }>(`/api/memory/${enc(id)}/wake`, reason?.trim() ? { reason: reason.trim() } : {});
    return mapRawMemoryEntry(res.entry);
  },

  async getMemoryEvidence(id: string, opts?: { allowCrossSpace?: boolean; includeArchived?: boolean; includeHistory?: boolean }): Promise<MemoryEvidenceView> {
    const qs = buildQueryString({
      allowCrossSpace: opts?.allowCrossSpace ?? true,
      includeArchived: opts?.includeArchived ?? true,
      includeHistory: opts?.includeHistory ? true : undefined,
    });
    const res = await fetchJson<{ evidence: MemoryEvidenceView }>(`/api/memory/${enc(id)}/evidence${qs}`);
    return res.evidence;
  },

  hybridSearchMemory(input: Partial<HybridMemorySearchInput> & { readonly query: string }): Promise<HybridMemorySearchResult> {
    const body: Record<string, unknown> = {
      query: input.query.trim(),
      allowCrossSpace: input.allowCrossSpace ?? true,
      includeArchived: input.includeArchived ?? false,
      limit: clampInt(input.limit ?? 20, 1, 100),
      expandLinks: input.expandLinks ?? true,
    };
    if (input.spaceId) body.spaceId = input.spaceId;
    if (input.botId) body.botId = input.botId;
    if (input.conversationId) body.conversationId = input.conversationId;
    if (input.scopes?.length) body.scopes = input.scopes;
    if (input.layers?.length) body.layers = input.layers;
    return jsonPost<HybridMemorySearchResult>("/api/memory/hybrid-search", body);
  },

  // --- Suppressions & Access Log ---
  async listSuppressions(includeInactive = false): Promise<MemorySuppressionView[]> {
    const qs = buildQueryString({ includeInactive: includeInactive ? true : undefined });
    return (await fetchJson<{ suppressions?: MemorySuppressionView[] }>(`/api/memory/suppressions${qs}`)).suppressions ?? [];
  },

  async createSuppression(input: CreateSuppressionPayload): Promise<MemorySuppressionView> {
    const body: Record<string, unknown> = {
      scope: input.scope,
      topicPattern: input.topicPattern.trim(),
      reason: input.reason.trim(),
      blockAllProvenance: input.blockAllProvenance ?? false,
    };
    if ((input.scope === "space" || input.scope === "botInSpace" || input.scope === "conversation") && input.spaceId) body.spaceId = input.spaceId;
    if (input.scope === "conversation" && input.conversationId) body.conversationId = input.conversationId.trim();
    if ((input.scope === "bot" || input.scope === "botInSpace") && input.botId) body.botId = input.botId;
    return (await jsonPost<{ suppression: MemorySuppressionView }>("/api/memory/suppress", body)).suppression;
  },

  deleteSuppression: (id: string) =>
    fetchJson<{ deleted: true; suppression: MemorySuppressionView }>(`/api/memory/suppressions/${enc(id)}`, { method: "DELETE" }),

  async getAccessLog(opts?: { crossSpaceOnly?: boolean; limit?: number }): Promise<MemoryAccessLogEntryView[]> {
    const qs = buildQueryString({ crossSpaceOnly: opts?.crossSpaceOnly ? true : undefined, limit: opts?.limit !== undefined ? clampInt(opts.limit, 1, 500) : 40 });
    return (await fetchJson<{ entries?: MemoryAccessLogEntryView[] }>(`/api/memory/access-log${qs}`)).entries ?? [];
  },

  // --- Consolidation, Conflicts & Background Budget ---
  getBackgroundBudget: () => fetchJson<BackgroundBudgetResponse>("/api/memory/background-budget"),

  updateBackgroundBudget: (input: UpdateBackgroundBudgetPayload) =>
    fetchJson<BackgroundBudgetResponse>("/api/memory/background-budget", { method: "PUT", body: JSON.stringify(input) }),

  consolidateMemory(input?: { readonly spaceId?: string; readonly compartmentId?: string; readonly budget?: Partial<ConsolidationBudget> }) {
    const body: Record<string, unknown> = {};
    if (input?.spaceId) body.spaceId = input.spaceId;
    if (input?.compartmentId) body.compartmentId = input.compartmentId;
    if (input?.budget) body.budget = input.budget;
    return jsonPost<ConsolidateMemoryResponse>("/api/memory/consolidate", body);
  },

  undoConsolidation: (batchId: string) => jsonPost<UndoConsolidationResponse>(`/api/memory/consolidate/${enc(batchId)}/undo`, {}),

  async listConflicts(opts?: { readonly spaceId?: string; readonly status?: MemoryConflictCandidateStatus }): Promise<MemoryConflictCandidate[]> {
    const qs = buildQueryString({ spaceId: opts?.spaceId, status: opts?.status });
    return (await fetchJson<{ conflicts?: MemoryConflictCandidate[] }>(`/api/memory/conflicts${qs}`)).conflicts ?? [];
  },

  async resolveConflict(candidateId: string, status: "resolved" | "dismissed"): Promise<MemoryConflictCandidate> {
    return (await jsonPost<{ conflict: MemoryConflictCandidate }>(`/api/memory/conflicts/${enc(candidateId)}/resolve`, { status })).conflict;
  },

  // --- Personal Wiki ---
  async listWikiPages(opts?: { readonly spaceId?: string; readonly status?: WikiPageStatus; readonly q?: string }): Promise<WikiPageRecord[]> {
    const qs = buildQueryString({ spaceId: opts?.spaceId, status: opts?.status, q: opts?.q?.trim() || undefined });
    return (await fetchJson<{ pages?: WikiPageRecord[] }>(`/api/wiki/pages${qs}`)).pages ?? [];
  },

  getWikiBacklinks: (noteId: string) => fetchJson<NoteBacklinkSummary>(`/api/wiki/pages/${enc(noteId)}/backlinks`),

  getWikiLint: (spaceId?: string) => fetchJson<WikiLintReport>(`/api/wiki/lint${buildQueryString({ spaceId })}`),

  compileWiki(input?: { readonly spaceId?: string; readonly maxItems?: number; readonly autoTriggered?: boolean; readonly useUserBudgetPolicy?: boolean }) {
    const body: Record<string, unknown> = { autoTriggered: input?.autoTriggered ?? false };
    if (input?.spaceId) body.spaceId = input.spaceId;
    if (input?.maxItems !== undefined) body.maxItems = clampInt(input.maxItems, 1, 100);
    if (input?.useUserBudgetPolicy !== undefined) body.useUserBudgetPolicy = input.useUserBudgetPolicy;
    return jsonPost<WikiCompileResponse>("/api/wiki/compile", body);
  },

  undoWikiCompileBatch: (batchId: string) => jsonPost<WikiUndoResult>(`/api/wiki/undo-batch/${enc(batchId)}`, {}),

  // --- Bots Lifecycle, Mounts & 1v1 Direct Workbench ---
  async listSpaces(includeArchived = false): Promise<Space[]> {
    return (await fetchJson<{ spaces?: Space[] }>(`/api/spaces${buildQueryString({ includeArchived: includeArchived ? true : undefined })}`)).spaces ?? [];
  },

  async listBots(includeArchived = false): Promise<BotDetail[]> {
    return (await fetchJson<{ bots?: BotDetail[] }>(`/api/bots${buildQueryString({ includeArchived: includeArchived ? true : undefined })}`)).bots ?? [];
  },

  getBotDetail: (botId: string) => fetchJson<BotDetailResponse>(`/api/bots/${enc(botId)}`),

  async createBot(input: CreateBotPayload): Promise<BotDetail> {
    return (await jsonPost<{ bot: BotDetail }>("/api/bots", input)).bot;
  },

  async updateBot(botId: string, input: UpdateBotInput): Promise<BotDetail> {
    return (await fetchJson<{ bot: BotDetail }>(`/api/bots/${enc(botId)}`, { method: "PATCH", body: JSON.stringify(input) })).bot;
  },

  archiveBot: (botId: string, reason?: string) =>
    jsonPost<{ bot: BotDetail; archivedMemories: number; archivedBotInSpaceCount: number }>(`/api/bots/${enc(botId)}/archive`, reason?.trim() ? { reason: reason.trim() } : {}),

  wakeBot: (botId: string, reason?: string) =>
    jsonPost<{ bot: BotDetail; wokenMemories: number; wokenBotInSpaceCount: number }>(`/api/bots/${enc(botId)}/wake`, reason?.trim() ? { reason: reason.trim() } : {}),

  async listSpaceBots(spaceId: string): Promise<SpaceBotMountEntry[]> {
    return (await fetchJson<{ spaceBots?: SpaceBotMountEntry[] }>(`/api/spaces/${enc(spaceId)}/bots`)).spaceBots ?? [];
  },

  async attachBotToSpace(spaceId: string, input: AttachSpaceBotPayload): Promise<SpaceBot> {
    return (await jsonPost<{ spaceBot: SpaceBot }>(`/api/spaces/${enc(spaceId)}/bots`, input)).spaceBot;
  },

  async updateSpaceBot(spaceId: string, botId: string, input: UpdateSpaceBotInput): Promise<SpaceBot> {
    return (await fetchJson<{ spaceBot: SpaceBot }>(`/api/spaces/${enc(spaceId)}/bots/${enc(botId)}`, { method: "PATCH", body: JSON.stringify(input) })).spaceBot;
  },

  detachBotFromSpace: (spaceId: string, botId: string) =>
    fetchJson<{ detached: true }>(`/api/spaces/${enc(spaceId)}/bots/${enc(botId)}`, { method: "DELETE" }),

  async listBotConversations(botId: string): Promise<BotConversationSummary[]> {
    return (await fetchJson<{ conversations?: BotConversationSummary[] }>(`/api/bots/${enc(botId)}/conversations`)).conversations ?? [];
  },

  async listBotTurns(botId: string, opts?: { readonly conversationId?: string; readonly limit?: number; readonly beforeMs?: number }): Promise<BotDirectTurnRecord[]> {
    const qs = buildQueryString({
      conversationId: opts?.conversationId,
      limit: opts?.limit !== undefined ? clampInt(opts.limit, 1, 200) : undefined,
      beforeMs: opts?.beforeMs,
    });
    return (await fetchJson<{ turns?: BotDirectTurnRecord[] }>(`/api/bots/${enc(botId)}/turns${qs}`)).turns ?? [];
  },

  deleteBotConversation: (botId: string, conversationId: string) =>
    fetchJson<{ deleted: true; botId: string; conversationId: string; deletedTurns: number }>(`/api/bots/${enc(botId)}/conversations/${enc(conversationId)}`, { method: "DELETE" }),

  async runBotDirectTurn(botId: string, input: RunBotDirectTurnInput): Promise<RunBotDirectTurnResult> {
    const body: Record<string, unknown> = { prompt: input.prompt.trim(), stream: input.stream ?? true };
    if (input.conversationId) body.conversationId = input.conversationId;
    if (input.explicitWeight) body.explicitWeight = input.explicitWeight;
    if (input.provider) body.provider = input.provider;
    if (input.modelId) body.modelId = input.modelId;
    if (input.harness) body.harness = input.harness;
    if (input.thinkingEffort) body.thinkingEffort = input.thinkingEffort;
    if (input.maxTokens !== undefined) body.maxTokens = input.maxTokens;
    if (input.includeArchived !== undefined) body.includeArchived = input.includeArchived;
    if (input.locale) body.locale = input.locale;

    const res = await requestRaw(`/api/bots/${enc(botId)}/turn`, { method: "POST", signal: input.signal, body: JSON.stringify(body) });
    const ct = (res.headers.get("content-type") ?? "").toLowerCase();
    if (!res.ok) {
      const errText = await res.text();
      let parsed: Record<string, unknown> | null = null;
      try { parsed = JSON.parse(errText) as Record<string, unknown>; } catch { parsed = null; }
      const msg = (typeof parsed?.message === "string" && parsed.message) || (typeof parsed?.error === "string" && parsed.error) || `HTTP ${res.status}`;
      const code = (typeof parsed?.code === "string" && parsed.code) || (typeof parsed?.error === "string" && parsed.error) || undefined;
      throw new SilanApiError(msg, res.status, code, parsed);
    }
    if (!ct.includes("text/event-stream") || !res.body) {
      return normalizeDirectTurnPayload((await res.json()) as Record<string, unknown>, botId, input.conversationId);
    }
    return readBotTurnSse(res.body, botId, input.conversationId, input.onTextDelta);
  },
};
