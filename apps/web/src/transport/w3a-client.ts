import type { CompartmentShreddedError } from "@silan/contracts";
import type { SilanDaemonClient } from "./daemon-client.ts";
import { DaemonApiError } from "./types.ts";
import type {
  BackgroundBudgetResponseView,
  BestEmbeddingResolutionView,
  ChoosePreferenceSampleInput,
  CommitmentDirection,
  CommitmentStatus,
  CreateCommitmentRequestInput,
  CreatePreferenceSamplesInput,
  CreateSharedSpaceRequestInput,
  DailyCalendarMonthSummary,
  DailyDateKey,
  DailyMonthKey,
  DailySnapshot,
  DeleteMemoryResponseView,
  HybridMemorySearchResult,
  HybridRetrievalAvailabilityView,
  IdleConsolidateResponseView,
  LedgerCommitment,
  MarginNote,
  MemoryLayer,
  MemoryScope,
  NoteBacklinkSummary,
  NoteDocument,
  PaginatedMemoriesResponseView,
  PatchCommitmentRequestInput,
  PlaybookDefinitionV2,
  PlaybookRollbackResponseView,
  PlaybookVersionsResponseView,
  PreferenceSampleSet,
  PromotePreferenceSampleInput,
  PromotePreferenceSampleResponseView,
  RecordPreferenceChoiceResponseView,
  ReflectionDigest,
  ReflectionWindowKind,
  S2PolicyRollbackResponseView,
  S2PolicySnapshotsResponseView,
  SharedSpace,
  SharedSpaceDetailResponseView,
  SharedSpaceEvictResponseView,
  SharedSpaceForgetResponseView,
  SharedSpaceInviteResponseView,
  SharedSpacesFullListResponseView,
  Space,
  SpaceCollaborationSummaryItemView,
  SurfacingCommitmentItemView,
  TensionCard,
  TensionPredicate,
  TensionRetrieveResponseView,
  UndoConsolidationResponseView,
  UpdateBackgroundBudgetInput,
  UpsertDailyNoteInput,
  WikiCompileResponseView,
  WikiLintReport,
  WikiPageStatus,
  WikiUndoResult,
  WithdrawSharedSpaceBody,
  WithdrawSharedSpaceResponseView,
} from "./w3a-types.ts";

export type W3aShredded410Handler = (
  shredded: CompartmentShreddedError,
  hint?: { readonly spaceId?: string; readonly compartmentId?: string },
) => void;

export interface SilanW3aClientOptions {
  readonly onShredded410?: W3aShredded410Handler;
}

export function isShareWithdrawn409(err: unknown): boolean {
  if (!(err instanceof DaemonApiError) || err.status !== 409) return false;
  if (err.code === "share_withdrawn" || err.code === "share_already_withdrawn") return true;
  const body = err.body as { readonly code?: string; readonly shareWithdrawn?: boolean } | null;
  return (
    body?.shareWithdrawn === true ||
    body?.code === "share_withdrawn" ||
    body?.code === "share_already_withdrawn"
  );
}

/**
 * Strongly typed FE-W3a feature transport client wired 1:1 to verified BE-W1 + BE-W2 + BE-W3 Daemon routes.
 * Routes every HTTP 410 `compartment_shredded` error into `onShredded410` (ThreadStateLedger tombstoning)
 * before rethrowing so no workbench can bypass Rule 3 erasure closure.
 */
export class SilanW3aClient {
  private readonly daemon: SilanDaemonClient;
  private readonly onShredded410?: W3aShredded410Handler;

  constructor(daemon: SilanDaemonClient, options: SilanW3aClientOptions = {}) {
    this.daemon = daemon;
    this.onShredded410 = options.onShredded410;
  }

  /** Allows callers (e.g. SharedSpacePanel after `forget` returns `Shredded`) to trigger ledger tombstoning directly. */
  reportShredded410(
    shredded: CompartmentShreddedError,
    hint?: { readonly spaceId?: string; readonly compartmentId?: string },
  ): void {
    this.onShredded410?.(shredded, hint);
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

  // ── 1. Today & Commitments ────────────────────────────────────────────────

  getTodayCalendar(
    month: DailyMonthKey,
    opts?: { includeArchived?: boolean; signal?: AbortSignal },
  ): Promise<DailyCalendarMonthSummary> {
    return this.request<DailyCalendarMonthSummary>("GET", "/api/today/calendar", {
      query: {
        month,
        includeArchived: opts?.includeArchived ? "true" : undefined,
      },
      signal: opts?.signal,
    });
  }

  getTodayNote(
    date: DailyDateKey,
    opts?: { ensure?: boolean; signal?: AbortSignal },
  ): Promise<DailySnapshot> {
    return this.request<DailySnapshot>("GET", `/api/today/note/${encodeURIComponent(date)}`, {
      query: { ensure: opts?.ensure ? "true" : undefined },
      signal: opts?.signal,
    });
  }

  upsertTodayNote(
    date: DailyDateKey,
    input: UpsertDailyNoteInput,
    signal?: AbortSignal,
  ): Promise<{ note: NoteDocument }> {
    return this.request<{ note: NoteDocument }>(
      "PUT",
      `/api/today/note/${encodeURIComponent(date)}`,
      { body: input, signal },
    );
  }

  listCommitments(opts?: {
    spaceId?: string;
    direction?: CommitmentDirection;
    status?: CommitmentStatus;
    openOnly?: boolean;
    signal?: AbortSignal;
  }): Promise<{ commitments: readonly LedgerCommitment[] }> {
    return this.request(
      "GET",
      "/api/commitments",
      {
        query: {
          spaceId: opts?.spaceId,
          direction: opts?.direction,
          status: opts?.status,
          openOnly: opts?.openOnly ? "true" : undefined,
        },
        signal: opts?.signal,
      },
      opts?.spaceId ? { spaceId: opts.spaceId } : undefined,
    );
  }

  getSurfacingCommitments(opts?: {
    spaceId?: string;
    dueSoonWindowMs?: number;
    markSurfaced?: boolean;
    signal?: AbortSignal;
  }): Promise<{ items: readonly SurfacingCommitmentItemView[] }> {
    return this.request(
      "GET",
      "/api/commitments/surfacing",
      {
        query: {
          spaceId: opts?.spaceId,
          dueSoonWindowMs: opts?.dueSoonWindowMs,
          markSurfaced: opts?.markSurfaced === false ? "false" : undefined,
        },
        signal: opts?.signal,
      },
      opts?.spaceId ? { spaceId: opts.spaceId } : undefined,
    );
  }

  createCommitment(
    input: CreateCommitmentRequestInput,
    signal?: AbortSignal,
  ): Promise<{ commitment: LedgerCommitment }> {
    return this.request(
      "POST",
      "/api/commitments",
      { body: input, signal },
      { spaceId: input.spaceId },
    );
  }

  patchCommitment(
    commitmentId: string,
    input: PatchCommitmentRequestInput,
    signal?: AbortSignal,
  ): Promise<{ commitment: LedgerCommitment }> {
    return this.request("PATCH", `/api/commitments/${encodeURIComponent(commitmentId)}`, {
      body: input,
      signal,
    });
  }

  // ── 2. Personal Wiki & Quiet Margin Notes ─────────────────────────────────

  listWikiPages(opts?: {
    spaceId?: string;
    q?: string;
    status?: WikiPageStatus;
    signal?: AbortSignal;
  }): Promise<{ pages: readonly NoteDocument[] }> {
    return this.request(
      "GET",
      "/api/wiki/pages",
      {
        query: {
          spaceId: opts?.spaceId,
          q: opts?.q,
          status: opts?.status,
        },
        signal: opts?.signal,
      },
      opts?.spaceId ? { spaceId: opts.spaceId } : undefined,
    );
  }

  getNoteById(noteId: string, signal?: AbortSignal): Promise<{ note: NoteDocument }> {
    return this.request("GET", `/api/notes/${encodeURIComponent(noteId)}`, { signal });
  }

  getWikiBacklinks(noteId: string, signal?: AbortSignal): Promise<NoteBacklinkSummary> {
    return this.request("GET", `/api/wiki/pages/${encodeURIComponent(noteId)}/backlinks`, { signal });
  }

  getWikiLint(spaceId?: string, signal?: AbortSignal): Promise<WikiLintReport> {
    return this.request(
      "GET",
      "/api/wiki/lint",
      { query: { spaceId }, signal },
      spaceId ? { spaceId } : undefined,
    );
  }

  compileWiki(
    input: { spaceId?: string; maxItems?: number; autoTriggered?: boolean; useUserBudgetPolicy?: boolean } = {},
    signal?: AbortSignal,
  ): Promise<WikiCompileResponseView> {
    return this.request(
      "POST",
      "/api/wiki/compile",
      { body: input, signal },
      input.spaceId ? { spaceId: input.spaceId } : undefined,
    );
  }

  undoWikiBatch(batchId: string, signal?: AbortSignal): Promise<WikiUndoResult> {
    return this.request("POST", `/api/wiki/undo-batch/${encodeURIComponent(batchId)}`, {
      body: {},
      signal,
    });
  }

  listMarginNotes(opts?: {
    spaceId?: string;
    noteId?: string;
    includeClosed?: boolean;
    signal?: AbortSignal;
  }): Promise<{ marginNotes: readonly MarginNote[] }> {
    return this.request(
      "GET",
      "/api/margin-notes",
      {
        query: {
          spaceId: opts?.spaceId,
          noteId: opts?.noteId,
          includeClosed: opts?.includeClosed ? "true" : undefined,
        },
        signal: opts?.signal,
      },
      opts?.spaceId ? { spaceId: opts.spaceId } : undefined,
    );
  }

  actOnMarginNote(
    marginNoteId: string,
    action: "accept" | "dismiss" | "ignore",
    signal?: AbortSignal,
  ): Promise<{ marginNote: MarginNote }> {
    return this.request("POST", `/api/margin-notes/${encodeURIComponent(marginNoteId)}/${action}`, {
      body: {},
      signal,
    });
  }

  // ── 3. Memory 2.0, Retrieval Availability & Cognitive Growth ──────────────

  getRetrievalAvailability(opts?: {
    spaceId?: string;
    modelId?: string;
    signal?: AbortSignal;
  }): Promise<HybridRetrievalAvailabilityView> {
    return this.request(
      "GET",
      "/api/memory/retrieval-availability",
      {
        query: {
          spaceId: opts?.spaceId,
          modelId: opts?.modelId,
        },
        signal: opts?.signal,
      },
      opts?.spaceId ? { spaceId: opts.spaceId } : undefined,
    );
  }

  getBestEmbedding(opts?: {
    provider?: string;
    gatewayId?: string;
    modelId?: string;
    signal?: AbortSignal;
  }): Promise<BestEmbeddingResolutionView> {
    return this.request("GET", "/api/settings/model/best-embedding", {
      query: {
        provider: opts?.provider,
        gatewayId: opts?.gatewayId,
        modelId: opts?.modelId,
      },
      signal: opts?.signal,
    });
  }

  listMemories(opts?: {
    spaceId?: string;
    allowCrossSpace?: boolean;
    layer?: readonly MemoryLayer[];
    scope?: readonly MemoryScope[];
    includeArchived?: boolean;
    limit?: number;
    offset?: number;
    signal?: AbortSignal;
  }): Promise<PaginatedMemoriesResponseView> {
    return this.request(
      "GET",
      "/api/memory",
      {
        query: {
          spaceId: opts?.spaceId,
          allowCrossSpace: opts?.allowCrossSpace ? "true" : undefined,
          layer: opts?.layer && opts.layer.length > 0 ? opts.layer.join(",") : undefined,
          scope: opts?.scope && opts.scope.length > 0 ? opts.scope.join(",") : undefined,
          includeArchived: opts?.includeArchived ? "true" : undefined,
          limit: opts?.limit,
          offset: opts?.offset,
        },
        signal: opts?.signal,
      },
      opts?.spaceId ? { spaceId: opts.spaceId } : undefined,
    );
  }

  hybridSearchMemories(
    input: {
      query: string;
      spaceId?: string | null;
      allowCrossSpace?: boolean;
      includeArchived?: boolean;
      limit?: number;
      layers?: readonly MemoryLayer[];
    },
    signal?: AbortSignal,
  ): Promise<HybridMemorySearchResult> {
    return this.request(
      "POST",
      "/api/memory/hybrid-search",
      { body: input, signal },
      input.spaceId ? { spaceId: input.spaceId } : undefined,
    );
  }

  deleteMemoryPermanently(memoryId: string, signal?: AbortSignal): Promise<DeleteMemoryResponseView> {
    return this.request("DELETE", `/api/memory/${encodeURIComponent(memoryId)}`, { signal });
  }

  runIdleConsolidation(
    input: { spaceId?: string } = {},
    signal?: AbortSignal,
  ): Promise<IdleConsolidateResponseView> {
    return this.request(
      "POST",
      "/api/memory/consolidate",
      { body: input, signal },
      input.spaceId ? { spaceId: input.spaceId } : undefined,
    );
  }

  undoConsolidationBatch(batchId: string, signal?: AbortSignal): Promise<UndoConsolidationResponseView> {
    return this.request("POST", `/api/memory/consolidate/${encodeURIComponent(batchId)}/undo`, {
      body: {},
      signal,
    });
  }

  createPreferenceSamples(
    spaceId: string,
    input: CreatePreferenceSamplesInput,
    signal?: AbortSignal,
  ): Promise<{ sampleSet: PreferenceSampleSet; detection: unknown }> {
    return this.request(
      "POST",
      `/api/spaces/${encodeURIComponent(spaceId)}/preference-samples`,
      { body: input, signal },
      { spaceId },
    );
  }

  choosePreferenceSample(
    spaceId: string,
    input: ChoosePreferenceSampleInput,
    signal?: AbortSignal,
  ): Promise<RecordPreferenceChoiceResponseView> {
    return this.request(
      "POST",
      `/api/spaces/${encodeURIComponent(spaceId)}/preference-samples/choose`,
      { body: input, signal },
      { spaceId },
    );
  }

  promotePreferenceSample(
    spaceId: string,
    input: PromotePreferenceSampleInput,
    signal?: AbortSignal,
  ): Promise<PromotePreferenceSampleResponseView> {
    return this.request(
      "POST",
      `/api/spaces/${encodeURIComponent(spaceId)}/preferences/samples/promote`,
      { body: input, signal },
      { spaceId },
    );
  }

  listSpaceTensions(spaceId: string, signal?: AbortSignal): Promise<{ cards: readonly TensionCard[] }> {
    return this.request(
      "GET",
      `/api/spaces/${encodeURIComponent(spaceId)}/tensions`,
      { signal },
      { spaceId },
    );
  }

  retrieveTensions(
    input: {
      text?: string;
      predicate?: TensionPredicate;
      spaceId?: string;
      crossSpace?: boolean;
      discloseSourceAnchors?: boolean;
      limit?: number;
    },
    signal?: AbortSignal,
  ): Promise<TensionRetrieveResponseView> {
    return this.request(
      "POST",
      "/api/tensions/retrieve",
      { body: input, signal },
      input.spaceId ? { spaceId: input.spaceId } : undefined,
    );
  }

  getReflectionDigest(opts?: {
    spaceId?: string;
    windowKind?: ReflectionWindowKind;
    signal?: AbortSignal;
  }): Promise<{ digest: ReflectionDigest }> {
    return this.request(
      "GET",
      "/api/reflection",
      {
        query: {
          spaceId: opts?.spaceId,
          windowKind: opts?.windowKind ?? "weekly",
        },
        signal: opts?.signal,
      },
      opts?.spaceId ? { spaceId: opts.spaceId } : undefined,
    );
  }

  // ── 4. Governance: D3③ Budget, Playbook V2 & S2 Policy Rollback ───────────

  getBackgroundBudget(signal?: AbortSignal): Promise<BackgroundBudgetResponseView> {
    return this.request("GET", "/api/memory/background-budget", { signal });
  }

  updateBackgroundBudget(
    input: UpdateBackgroundBudgetInput,
    opts?: { method?: "PATCH" | "PUT"; signal?: AbortSignal },
  ): Promise<BackgroundBudgetResponseView> {
    return this.request(opts?.method ?? "PATCH", "/api/memory/background-budget", {
      body: input,
      signal: opts?.signal,
    });
  }

  listPlaybooksV2(
    spaceId: string,
    opts?: { allVersions?: boolean; includeUpcastV1?: boolean; signal?: AbortSignal },
  ): Promise<{
    playbooks: readonly PlaybookDefinitionV2[];
    upcastedBuiltin?: readonly PlaybookDefinitionV2[];
  }> {
    return this.request(
      "GET",
      `/api/spaces/${encodeURIComponent(spaceId)}/playbooks/v2`,
      {
        query: {
          allVersions: opts?.allVersions ? "true" : undefined,
          includeUpcastV1: opts?.includeUpcastV1 ? "true" : undefined,
        },
        signal: opts?.signal,
      },
      { spaceId },
    );
  }

  upcastBuiltinPlaybookV1(
    spaceId: string,
    signal?: AbortSignal,
  ): Promise<{ playbook: PlaybookDefinitionV2; alreadyUpcasted: boolean }> {
    return this.request(
      "POST",
      `/api/spaces/${encodeURIComponent(spaceId)}/playbooks/v2/upcast-v1`,
      { body: {}, signal },
      { spaceId },
    );
  }

  listPlaybookVersions(
    spaceId: string,
    slug: string,
    signal?: AbortSignal,
  ): Promise<PlaybookVersionsResponseView> {
    return this.request(
      "GET",
      `/api/spaces/${encodeURIComponent(spaceId)}/playbooks/v2/${encodeURIComponent(slug)}/versions`,
      { signal },
      { spaceId },
    );
  }

  rollbackPlaybookVersion(
    spaceId: string,
    slug: string,
    targetVersion?: number,
    signal?: AbortSignal,
  ): Promise<PlaybookRollbackResponseView> {
    return this.request(
      "POST",
      `/api/spaces/${encodeURIComponent(spaceId)}/playbooks/v2/${encodeURIComponent(slug)}/rollback`,
      {
        body: targetVersion !== undefined ? { targetVersion } : {},
        signal,
      },
      { spaceId },
    );
  }

  listS2PolicySnapshots(signal?: AbortSignal): Promise<S2PolicySnapshotsResponseView> {
    return this.request("GET", "/api/s2/policy/snapshots", { signal });
  }

  rollbackS2Policy(snapshotId?: string, signal?: AbortSignal): Promise<S2PolicyRollbackResponseView> {
    return this.request("POST", "/api/s2/policy/rollback", {
      body: snapshotId ? { snapshotId } : {},
      signal,
    });
  }

  // ── 5. Spaces, Shared Spaces & Collaborations ─────────────────────────────

  listSpaces(includeArchived = false, signal?: AbortSignal): Promise<{ spaces: readonly Space[] }> {
    return this.request("GET", "/api/spaces", {
      query: includeArchived ? { includeArchived: "true" } : undefined,
      signal,
    });
  }

  createPersonalSpace(
    input: { name: string; description?: string; tags?: string[] },
    signal?: AbortSignal,
  ): Promise<{ space: Space }> {
    return this.request("POST", "/api/spaces", { body: input, signal });
  }

  listSharedSpacesFull(signal?: AbortSignal): Promise<SharedSpacesFullListResponseView> {
    return this.request("GET", "/api/shared-spaces", { signal });
  }

  createSharedSpace(
    input: CreateSharedSpaceRequestInput,
    signal?: AbortSignal,
  ): Promise<{ space: Space; sharedSpace: SharedSpace }> {
    return this.request("POST", "/api/shared-spaces", { body: input, signal });
  }

  getSharedSpaceDetail(spaceId: string, signal?: AbortSignal): Promise<SharedSpaceDetailResponseView> {
    return this.request(
      "GET",
      `/api/shared-spaces/${encodeURIComponent(spaceId)}`,
      { signal },
      { spaceId },
    );
  }

  createSharedSpaceInvite(
    spaceId: string,
    input: { displayNameHint?: string; ttlSeconds?: number } = {},
    signal?: AbortSignal,
  ): Promise<SharedSpaceInviteResponseView> {
    return this.request(
      "POST",
      `/api/shared-spaces/${encodeURIComponent(spaceId)}/invites`,
      { body: input, signal },
      { spaceId },
    );
  }

  evictSharedSpaceMember(
    spaceId: string,
    input: { pubId: string; reason?: string },
    signal?: AbortSignal,
  ): Promise<SharedSpaceEvictResponseView> {
    return this.request(
      "POST",
      `/api/shared-spaces/${encodeURIComponent(spaceId)}/evict`,
      { body: input, signal },
      { spaceId },
    );
  }

  withdrawSharedSpace(
    spaceId: string,
    input: WithdrawSharedSpaceBody = {},
    signal?: AbortSignal,
  ): Promise<WithdrawSharedSpaceResponseView> {
    return this.request(
      "POST",
      `/api/shared-spaces/${encodeURIComponent(spaceId)}/withdraw-share`,
      { body: input, signal },
      { spaceId },
    );
  }

  forgetSharedSpace(spaceId: string, signal?: AbortSignal): Promise<SharedSpaceForgetResponseView> {
    return this.request(
      "POST",
      `/api/shared-spaces/${encodeURIComponent(spaceId)}/forget`,
      { body: {}, signal },
      { spaceId },
    );
  }

  listSpaceCollaborations(
    spaceId: string,
    signal?: AbortSignal,
  ): Promise<{ collaborations: readonly SpaceCollaborationSummaryItemView[] }> {
    return this.request(
      "GET",
      `/api/spaces/${encodeURIComponent(spaceId)}/collaborations`,
      { signal },
      { spaceId },
    );
  }
}

export function createW3aClient(
  daemon: SilanDaemonClient,
  options: SilanW3aClientOptions = {},
): SilanW3aClient {
  return new SilanW3aClient(daemon, options);
}
