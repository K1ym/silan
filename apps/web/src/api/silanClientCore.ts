/**
 * Core Space, Bot, Conversation History & Runtime Turn API methods (`SilanCoreClient`).
 * Split cleanly from `silanClient.ts` to keep every client module well below 600 LOC.
 */

import type { SpaceCapabilities } from "../lib/v04Contracts.ts";
import type { FailoverCandidate } from "../lib/v05Contracts.ts";
import { SilanApiError, SilanHttpBase, type DaemonSseEvent } from "./silanTransport.ts";
import {
  fetchSpaceSnapshot,
  fetchWorkspaceBootstrap,
  type SpaceSnapshotOptions,
  type SpaceSnapshotResponse,
  type WorkspaceBootstrapOptions,
  type WorkspaceBootstrapResult,
} from "./workspaceApi.ts";
import type {
  BotCapPreset,
  BotDirectTurnResponse,
  BotDisclosurePolicy,
  BotHarness,
  BulkLifecycleResult,
  ConversationSummary,
  DaemonBot,
  DaemonEventFrame,
  DaemonHealth,
  DaemonSpace,
  DaemonSpaceBot,
  DaemonWorkstream,
  DetachedRunStatusView,
  PersistedBotTurn,
  PersistedSpaceTurn,
  QuickSummonResponse,
  RuntimeTextAttachmentInput,
  RuntimeTurnResponse,
  SpaceFileReadResponse,
  SpaceFilesListResponse,
} from "./silanTypes.ts";

const STRICT_UNRECOGNIZED_STREAM_KEY_RE =
  /(?:unrecognized_keys?|unrecognized key(?:\(s\))?|unknown[_ ]?key|additional[_ ]?propert(?:y|ies)|unexpected[_ ]?key|invalid[_ ]?key)[^\n.;]{0,40}['"`]?stream['"`]?(?![A-Za-z0-9_])|['"`]stream['"`][^\n.;]{0,30}\b(?:is\s+)?(?:unrecognized|unknown|not allowed|unexpected)\b/i;

function hasStructuredUnrecognizedStreamKey(details: Record<string, unknown> | undefined): boolean {
  if (!details) return false;
  const directKeys = details.keys;
  if (Array.isArray(directKeys) && directKeys.includes("stream")) {
    const code = typeof details.code === "string" ? details.code : "";
    if (!code || /unrecognized|unknown|additional|unexpected/i.test(code)) return true;
  }
  const issues = Array.isArray(details.issues)
    ? details.issues
    : Array.isArray(details.errors)
      ? details.errors
      : null;
  if (!issues) return false;
  for (const item of issues) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const code = typeof rec.code === "string" ? rec.code : "";
    if (/unrecognized_keys?|unknown_key|additional_properties/i.test(code) && Array.isArray(rec.keys) && rec.keys.includes("stream")) {
      return true;
    }
    if (typeof rec.message === "string" && STRICT_UNRECOGNIZED_STREAM_KEY_RE.test(rec.message)) {
      return true;
    }
  }
  return false;
}

export function isUnsupportedQuickSummonStreamError(err: SilanApiError): boolean {
  if (err.status !== 400) return false;
  if (hasStructuredUnrecognizedStreamKey(err.details)) return true;
  const rawDetailError = typeof err.details?.error === "string" ? err.details.error : "";
  return (
    STRICT_UNRECOGNIZED_STREAM_KEY_RE.test(err.code) ||
    STRICT_UNRECOGNIZED_STREAM_KEY_RE.test(err.message) ||
    STRICT_UNRECOGNIZED_STREAM_KEY_RE.test(rawDetailError)
  );
}

export class SilanCoreClient extends SilanHttpBase {
  private quickSummonStreamSupported: boolean | null = null;

  health() {
    return this.request<DaemonHealth>("GET", "/health");
  }

  getWorkspaceBootstrap(opts?: WorkspaceBootstrapOptions): Promise<WorkspaceBootstrapResult> {
    return fetchWorkspaceBootstrap(this, opts);
  }

  getSpaceSnapshot(spaceId: string, opts?: SpaceSnapshotOptions): Promise<SpaceSnapshotResponse> {
    return fetchSpaceSnapshot(this, spaceId, opts);
  }

  listEvents(afterCursor = 0, limit = 500) {
    return this.request<{ cursor: number; events: DaemonEventFrame[]; hasMore: boolean }>(
      "GET",
      `/api/events?afterCursor=${Math.max(0, Math.floor(afterCursor))}&limit=${Math.min(500, Math.max(1, Math.floor(limit)))}`,
    );
  }

  /**
   * Reads the daemon's true current latest event cursor in O(log N) minimal probes:
   * - Fast path (1 request, limit=1) when `this.cursor > 0` and no rollback/burst happened.
   * - Exponential doubling + binary search strictly using `batch.cursor` & `batch.hasMore`
   *   (immune to >10,000 events, `backup.restored` cursor rollbacks, and space-scoped empty `events`).
   */
  async getLatestEventCursor(): Promise<number | null> {
    let lo = 0;
    let hi: number | null = null;

    if (this.cursor > 0) {
      const probe = this.cursor - 1;
      const b = await this.listEvents(probe, 1);
      if (b.cursor >= this.cursor && !b.hasMore) return b.cursor;
      if (b.cursor === probe) {
        // Cursor rolled back (e.g. after backup.restored): trueLatest <= probe
        lo = 0;
        hi = probe;
      } else {
        lo = b.cursor;
      }
    }

    if (hi === null) {
      if (lo === 0) {
        const b0 = await this.listEvents(0, 1);
        if (b0.cursor === 0) return 0;
        if (!b0.hasMore) return b0.cursor;
        lo = b0.cursor;
      }
      let step = 1000;
      for (let i = 0; i < 32; i += 1) {
        const probe = lo + step;
        const b = await this.listEvents(probe, 1);
        if (b.cursor === probe) {
          hi = probe;
          break;
        }
        if (!b.hasMore) return b.cursor;
        lo = b.cursor;
        step *= 2;
      }
      if (hi === null) return null;
    }

    while (hi - lo > 500) {
      const mid = Math.floor((lo + hi) / 2);
      const b = await this.listEvents(mid, 1);
      if (b.cursor === mid) {
        hi = mid;
      } else if (!b.hasMore) {
        return b.cursor;
      } else {
        lo = b.cursor;
      }
    }

    let finalCursor = lo;
    for (let i = 0; i < 4; i += 1) {
      const finalBatch = await this.listEvents(finalCursor, 500);
      if (!finalBatch.hasMore || finalBatch.cursor <= finalCursor) {
        return finalBatch.cursor;
      }
      finalCursor = finalBatch.cursor;
    }
    return finalCursor;
  }

  // --- Spaces & Formalized Forgetting ---
  listSpaces(includeArchived = false) {
    return this.request<{ spaces: DaemonSpace[] }>(
      "GET",
      `/api/spaces${includeArchived ? "?includeArchived=true" : ""}`,
    );
  }

  createSpace(payload: {
    id?: string;
    name: string;
    description?: string;
    mountedFolders?: string[];
    isCodeSpace?: boolean;
    tags?: string[];
  }) {
    return this.request<{ space: DaemonSpace }>("POST", "/api/spaces", payload);
  }

  updateSpace(
    spaceId: string,
    payload: {
      name?: string;
      description?: string;
      mountedFolders?: string[];
      isCodeSpace?: boolean;
      capabilities?: SpaceCapabilities | null;
      tags?: string[];
    },
  ) {
    return this.request<{ space: DaemonSpace }>(
      "PATCH",
      `/api/spaces/${encodeURIComponent(spaceId)}`,
      payload,
    );
  }

  listSpaceFiles(spaceId: string, dirPath?: string) {
    const q = dirPath ? `?path=${encodeURIComponent(dirPath)}` : "";
    return this.request<SpaceFilesListResponse>(
      "GET",
      `/api/spaces/${encodeURIComponent(spaceId)}/files/list${q}`,
    );
  }

  readSpaceFile(spaceId: string, filePath: string) {
    return this.request<SpaceFileReadResponse>(
      "GET",
      `/api/spaces/${encodeURIComponent(spaceId)}/files/read?path=${encodeURIComponent(filePath)}`,
    );
  }

  quickSummon(payload: {
    mode: "rewrite" | "ask" | "clip_to_space";
    text: string;
    spaceId?: string;
    title?: string;
    locale?: "zh" | "en";
    thinkingEffort?: string;
  }) {
    return this.request<QuickSummonResponse>("POST", "/api/quick-summon", payload);
  }

  /**
   * Streams `/api/quick-summon` with `stream: true` when supported by daemon Wave E0-S2.
   * On legacy daemons whose `.strict()` schema rejects `stream` with HTTP 400, caches
   * `quickSummonStreamSupported = false` for this client session and retries plain JSON transparently.
   */
  async quickSummonStream(
    payload: {
      mode: "rewrite" | "ask" | "clip_to_space";
      text: string;
      spaceId?: string;
      title?: string;
      locale?: "zh" | "en";
      thinkingEffort?: string;
    },
    onEvent: (ev: DaemonSseEvent) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    if (signal?.aborted) return;
    if (this.quickSummonStreamSupported === false) {
      const json = await this.quickSummon(payload);
      if (!signal?.aborted) onEvent({ type: "done", data: json as unknown as Record<string, unknown> });
      return;
    }
    try {
      await this.streamSse("/api/quick-summon", { ...payload, stream: true }, onEvent, signal);
      this.quickSummonStreamSupported = true;
    } catch (err) {
      if (signal?.aborted) return;
      if (err instanceof SilanApiError && isUnsupportedQuickSummonStreamError(err)) {
        this.quickSummonStreamSupported = false;
        const json = await this.quickSummon(payload);
        if (!signal?.aborted) onEvent({ type: "done", data: json as unknown as Record<string, unknown> });
        return;
      }
      throw err;
    }
  }

  archiveSpace(spaceId: string, reason?: string) {
    return this.request<{ space: DaemonSpace; archivedMemories: BulkLifecycleResult }>(
      "POST",
      `/api/spaces/${encodeURIComponent(spaceId)}/archive`,
      reason ? { reason } : {},
    );
  }

  wakeSpace(spaceId: string, reason?: string) {
    return this.request<{ space: DaemonSpace; wokenMemories: BulkLifecycleResult }>(
      "POST",
      `/api/spaces/${encodeURIComponent(spaceId)}/wake`,
      reason ? { reason } : {},
    );
  }

  // --- First-Class Bots & Bot Home 1v1 Direct Chat ---
  listBots(includeArchived = false) {
    return this.request<{ bots: DaemonBot[] }>(
      "GET",
      `/api/bots${includeArchived ? "?includeArchived=true" : ""}`,
    );
  }

  getBot(botId: string) {
    return this.request<{ bot: DaemonBot; spaces: DaemonSpaceBot[]; archivedMemoryCount?: number }>(
      "GET",
      `/api/bots/${encodeURIComponent(botId)}`,
    );
  }

  createBot(payload: {
    id?: string;
    name: string;
    handle?: string;
    description?: string;
    discipline?: string;
    personaPrompt: string;
    defaultHarness?: BotHarness;
    toolWhitelist?: string[];
    capPreset?: BotCapPreset;
    disclosurePolicy?: BotDisclosurePolicy;
    tags?: string[];
  }) {
    return this.request<{ bot: DaemonBot }>("POST", "/api/bots", payload);
  }

  updateBot(
    botId: string,
    payload: {
      name?: string;
      description?: string | null;
      discipline?: string | null;
      personaPrompt?: string;
      defaultHarness?: BotHarness;
      capPreset?: BotCapPreset;
      disclosurePolicy?: Partial<BotDisclosurePolicy>;
    },
  ) {
    return this.request<{ bot: DaemonBot }>(
      "PATCH",
      `/api/bots/${encodeURIComponent(botId)}`,
      payload,
    );
  }

  archiveBot(botId: string, reason?: string) {
    return this.request<{
      bot: DaemonBot;
      archivedMemories: BulkLifecycleResult;
      archivedBotInSpaceCount: number;
    }>("POST", `/api/bots/${encodeURIComponent(botId)}/archive`, reason ? { reason } : {});
  }

  wakeBot(botId: string, reason?: string) {
    return this.request<{
      bot: DaemonBot;
      wokenMemories: BulkLifecycleResult;
      wokenBotInSpaceCount: number;
    }>("POST", `/api/bots/${encodeURIComponent(botId)}/wake`, reason ? { reason } : {});
  }

  botDirectTurn(
    botId: string,
    payload: {
      prompt: string;
      conversationId?: string;
      includeArchived?: boolean;
      locale?: "zh" | "en";
      thinkingEffort?: string;
      harness?: BotHarness;
      fallbackCandidates?: FailoverCandidate[];
    },
  ) {
    return this.request<BotDirectTurnResponse>(
      "POST",
      `/api/bots/${encodeURIComponent(botId)}/turn`,
      { ...payload, stream: false },
    );
  }

  streamBotDirectTurn(
    botId: string,
    payload: {
      prompt: string;
      conversationId?: string;
      includeArchived?: boolean;
      locale?: "zh" | "en";
      thinkingEffort?: string;
      harness?: BotHarness;
      fallbackCandidates?: FailoverCandidate[];
      detachOnDisconnect?: boolean; clientRequestId?: string;
    },
    onEvent: (ev: DaemonSseEvent) => void,
    signal?: AbortSignal,
  ) {
    return this.streamSse(
      `/api/bots/${encodeURIComponent(botId)}/turn`,
      { ...payload, stream: true },
      onEvent,
      signal,
    );
  }

  // --- Persisted Conversations & Turns (Space & Bot 1v1) ---
  listSpaceConversations(spaceId: string) {
    return this.request<{ spaceId: string; conversations: ConversationSummary[] }>(
      "GET",
      `/api/spaces/${encodeURIComponent(spaceId)}/conversations`,
    );
  }

  listSpaceTurns(
    spaceId: string,
    opts?: { conversationId?: string; limit?: number; beforeMs?: number; includeRecovery?: boolean; includeRunStatus?: boolean },
  ) {
    const params = new URLSearchParams();
    const conversationId = opts?.conversationId?.trim();
    if (opts?.includeRecovery && conversationId) params.set("includeRecovery", "1");
    if (opts?.includeRunStatus && conversationId) params.set("includeRunStatus", "1");
    if (conversationId) params.set("conversationId", conversationId);
    if (opts?.limit !== undefined) params.set("limit", String(opts.limit));
    if (opts?.beforeMs !== undefined) params.set("beforeMs", String(opts.beforeMs));
    const q = params.toString();
    return this.request<{ spaceId: string; conversationId: string | null; turns: PersistedSpaceTurn[]; runs?: DetachedRunStatusView[] }>(
      "GET",
      `/api/spaces/${encodeURIComponent(spaceId)}/turns${q ? `?${q}` : ""}`,
    );
  }

  deleteSpaceConversation(spaceId: string, conversationId: string) {
    return this.request<{
      deleted: boolean;
      spaceId: string;
      conversationId: string;
      deletedTurns: number;
    }>(
      "DELETE",
      `/api/spaces/${encodeURIComponent(spaceId)}/conversations/${encodeURIComponent(conversationId)}`,
    );
  }

  listBotConversations(botId: string) {
    return this.request<{ botId: string; conversations: ConversationSummary[] }>(
      "GET",
      `/api/bots/${encodeURIComponent(botId)}/conversations`,
    );
  }

  listBotTurns(
    botId: string,
    opts?: { conversationId?: string; limit?: number; beforeMs?: number },
  ) {
    const params = new URLSearchParams();
    if (opts?.conversationId) params.set("conversationId", opts.conversationId);
    if (opts?.limit !== undefined) params.set("limit", String(opts.limit));
    if (opts?.beforeMs !== undefined) params.set("beforeMs", String(opts.beforeMs));
    const q = params.toString();
    return this.request<{ botId: string; conversationId: string | null; turns: PersistedBotTurn[] }>(
      "GET",
      `/api/bots/${encodeURIComponent(botId)}/turns${q ? `?${q}` : ""}`,
    );
  }

  deleteBotConversation(botId: string, conversationId: string) {
    return this.request<{
      deleted: boolean;
      botId: string;
      conversationId: string;
      deletedTurns: number;
    }>(
      "DELETE",
      `/api/bots/${encodeURIComponent(botId)}/conversations/${encodeURIComponent(conversationId)}`,
    );
  }

  // --- Space <-> Bot Mounting, Workstreams & Unified Runtime Turn ---
  listSpaceBots(spaceId: string) {
    return this.request<{ spaceBots: DaemonSpaceBot[] }>(
      "GET",
      `/api/spaces/${encodeURIComponent(spaceId)}/bots`,
    );
  }

  attachSpaceBot(
    spaceId: string,
    payload: {
      botId: string;
      roleLabel?: string;
      status?: "active" | "muted";
      providerOverride?: string;
      modelOverride?: string;
      harnessOverride?: BotHarness;
      capCeiling?: BotCapPreset;
      disclosureOverride?: Partial<BotDisclosurePolicy>;
      autoAttached?: boolean;
    },
  ) {
    return this.request<{ spaceBot: DaemonSpaceBot }>(
      "POST",
      `/api/spaces/${encodeURIComponent(spaceId)}/bots`,
      payload,
    );
  }

  updateSpaceBot(
    spaceId: string,
    botId: string,
    payload: {
      roleLabel?: string | null;
      status?: "active" | "muted";
      providerOverride?: string | null;
      modelOverride?: string | null;
      harnessOverride?: BotHarness | null;
      capCeiling?: BotCapPreset;
      disclosureOverride?: Partial<BotDisclosurePolicy> | null;
    },
  ) {
    return this.request<{ spaceBot: DaemonSpaceBot }>(
      "PATCH",
      `/api/spaces/${encodeURIComponent(spaceId)}/bots/${encodeURIComponent(botId)}`,
      payload,
    );
  }

  detachSpaceBot(spaceId: string, botId: string) {
    return this.request<{ detached: boolean }>(
      "DELETE",
      `/api/spaces/${encodeURIComponent(spaceId)}/bots/${encodeURIComponent(botId)}`,
    );
  }

  listWorkstreams(spaceId: string, includeArchived = false) {
    return this.request<{ workstreams: DaemonWorkstream[] }>(
      "GET",
      `/api/spaces/${encodeURIComponent(spaceId)}/workstreams${includeArchived ? "?includeArchived=true" : ""}`,
    );
  }

  createWorkstream(
    spaceId: string,
    payload: { label: string; botId?: string | null; watchGlobs?: string[]; contractGlobs?: string[] },
  ) {
    return this.request<{ workstream: DaemonWorkstream }>(
      "POST",
      `/api/spaces/${encodeURIComponent(spaceId)}/workstreams`,
      payload,
    );
  }

  archiveWorkstream(spaceId: string, bindingId: string) {
    return this.request<{ workstream: DaemonWorkstream }>(
      "DELETE",
      `/api/spaces/${encodeURIComponent(spaceId)}/workstreams/${encodeURIComponent(bindingId)}`,
    );
  }

  runtimeTurn(payload: {
    spaceId: string;
    prompt: string;
    conversationId?: string;
    targetBotId?: string;
    allowCrossSpace?: boolean;
    includeArchived?: boolean;
    hasAttachments?: boolean;
    attachments?: RuntimeTextAttachmentInput[];
    disclosedMemoryIds?: string[];
    disclosedCompartmentIds?: string[];
    locale?: "zh" | "en";
    thinkingEffort?: string;
    harness?: BotHarness;
    fallbackCandidates?: FailoverCandidate[];
    detachOnDisconnect?: boolean; clientRequestId?: string;
  }) {
    return this.request<RuntimeTurnResponse>("POST", "/api/runtime/turn", {
      ...payload,
      stream: false,
    });
  }

  streamRuntimeTurn(
    payload: {
      spaceId: string;
      prompt: string;
      conversationId?: string;
      targetBotId?: string;
      allowCrossSpace?: boolean;
      includeArchived?: boolean;
      hasAttachments?: boolean;
      attachments?: RuntimeTextAttachmentInput[];
      disclosedMemoryIds?: string[];
      disclosedCompartmentIds?: string[];
      locale?: "zh" | "en";
      thinkingEffort?: string;
      harness?: BotHarness;
      fallbackCandidates?: FailoverCandidate[];
      detachOnDisconnect?: boolean; clientRequestId?: string;
    },
    onEvent: (ev: DaemonSseEvent) => void,
    signal?: AbortSignal,
  ) {
    return this.streamSse("/api/runtime/turn", { ...payload, stream: true }, onEvent, signal);
  }
}
