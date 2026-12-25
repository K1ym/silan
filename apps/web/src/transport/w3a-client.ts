import type { SilanDaemonClient } from "./daemon-client.ts";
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
} from "./w3a-types.ts";

/**
 * Strongly typed FE-W3a feature transport client wired 1:1 to verified BE-W1 + BE-W2 Daemon routes:
 * - Today (`/api/today/*`, `/api/commitments*`)
 * - Personal Wiki & Margin Notes (`/api/wiki/*`, `/api/margin-notes*`)
 * - Memory 2.0 & Cognitive Growth (`/api/memory/*`, `/api/spaces/:id/preference-samples*`, `/api/tensions*`, `/api/reflection*`)
 * - Governance (`/api/memory/background-budget`, `/api/spaces/:id/playbooks/v2/*`, `/api/s2/policy/*`)
 * - Shared Spaces & Collaborations (`/api/shared-spaces*`, `/api/spaces/:id/collaborations`)
 */
export class SilanW3aClient {
  private readonly daemon: SilanDaemonClient;

  constructor(daemon: SilanDaemonClient) {
    this.daemon = daemon;
  }

  // ── 1. Today & Commitments ────────────────────────────────────────────────

  getTodayCalendar(
    month: DailyMonthKey,
    opts?: { includeArchived?: boolean; signal?: AbortSignal },
  ): Promise<DailyCalendarMonthSummary> {
    return this.daemon.sendJson<DailyCalendarMonthSummary>("GET", "/api/today/calendar", {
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
    return this.daemon.sendJson<DailySnapshot>("GET", `/api/today/note/${encodeURIComponent(date)}`, {
      query: { ensure: opts?.ensure ? "true" : undefined },
      signal: opts?.signal,
    });
  }

  upsertTodayNote(
    date: DailyDateKey,
    input: UpsertDailyNoteInput,
    signal?: AbortSignal,
  ): Promise<{ note: NoteDocument }> {
    return this.daemon.sendJson<{ note: NoteDocument }>(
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
    return this.daemon.sendJson("GET", "/api/commitments", {
      query: {
        spaceId: opts?.spaceId,
        direction: opts?.direction,
        status: opts?.status,
        openOnly: opts?.openOnly ? "true" : undefined,
      },
      signal: opts?.signal,
    });
  }

  getSurfacingCommitments(opts?: {
    spaceId?: string;
    dueSoonWindowMs?: number;
    markSurfaced?: boolean;
    signal?: AbortSignal;
  }): Promise<{ items: readonly SurfacingCommitmentItemView[] }> {
    return this.daemon.sendJson("GET", "/api/commitments/surfacing", {
      query: {
        spaceId: opts?.spaceId,
        dueSoonWindowMs: opts?.dueSoonWindowMs,
        markSurfaced: opts?.markSurfaced === false ? "false" : undefined,
      },
      signal: opts?.signal,
    });
  }

  createCommitment(
    input: CreateCommitmentRequestInput,
    signal?: AbortSignal,
  ): Promise<{ commitment: LedgerCommitment }> {
    return this.daemon.sendJson("POST", "/api/commitments", {
      body: input,
      signal,
    });
  }

  patchCommitment(
    commitmentId: string,
    input: PatchCommitmentRequestInput,
    signal?: AbortSignal,
  ): Promise<{ commitment: LedgerCommitment }> {
    return this.daemon.sendJson("PATCH", `/api/commitments/${encodeURIComponent(commitmentId)}`, {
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
    return this.daemon.sendJson("GET", "/api/wiki/pages", {
      query: {
        spaceId: opts?.spaceId,
        q: opts?.q,
        status: opts?.status,
      },
      signal: opts?.signal,
    });
  }

  getNoteById(noteId: string, signal?: AbortSignal): Promise<{ note: NoteDocument }> {
    return this.daemon.sendJson("GET", `/api/notes/${encodeURIComponent(noteId)}`, { signal });
  }

  getWikiBacklinks(noteId: string, signal?: AbortSignal): Promise<NoteBacklinkSummary> {
    return this.daemon.sendJson("GET", `/api/wiki/pages/${encodeURIComponent(noteId)}/backlinks`, { signal });
  }

  getWikiLint(spaceId?: string, signal?: AbortSignal): Promise<WikiLintReport> {
    return this.daemon.sendJson("GET", "/api/wiki/lint", {
      query: { spaceId },
      signal,
    });
  }

  compileWiki(
    input: { spaceId?: string; maxItems?: number; autoTriggered?: boolean; useUserBudgetPolicy?: boolean } = {},
    signal?: AbortSignal,
  ): Promise<WikiCompileResponseView> {
    return this.daemon.sendJson("POST", "/api/wiki/compile", {
      body: input,
      signal,
    });
  }

  undoWikiBatch(batchId: string, signal?: AbortSignal): Promise<WikiUndoResult> {
    return this.daemon.sendJson("POST", `/api/wiki/undo-batch/${encodeURIComponent(batchId)}`, {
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
    return this.daemon.sendJson("GET", "/api/margin-notes", {
      query: {
        spaceId: opts?.spaceId,
        noteId: opts?.noteId,
        includeClosed: opts?.includeClosed ? "true" : undefined,
      },
      signal: opts?.signal,
    });
  }

  actOnMarginNote(
    marginNoteId: string,
    action: "accept" | "dismiss" | "ignore",
    signal?: AbortSignal,
  ): Promise<{ marginNote: MarginNote }> {
    return this.daemon.sendJson("POST", `/api/margin-notes/${encodeURIComponent(marginNoteId)}/${action}`, {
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
    return this.daemon.sendJson("GET", "/api/memory/retrieval-availability", {
      query: {
        spaceId: opts?.spaceId,
        modelId: opts?.modelId,
      },
      signal: opts?.signal,
    });
  }

  getBestEmbedding(opts?: {
    provider?: string;
    gatewayId?: string;
    modelId?: string;
    signal?: AbortSignal;
  }): Promise<BestEmbeddingResolutionView> {
    return this.daemon.sendJson("GET", "/api/settings/model/best-embedding", {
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
    return this.daemon.sendJson("GET", "/api/memory", {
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
    });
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
    return this.daemon.sendJson("POST", "/api/memory/hybrid-search", {
      body: input,
      signal,
    });
  }

  deleteMemoryPermanently(memoryId: string, signal?: AbortSignal): Promise<DeleteMemoryResponseView> {
    return this.daemon.sendJson("DELETE", `/api/memory/${encodeURIComponent(memoryId)}`, { signal });
  }

  runIdleConsolidation(
    input: { spaceId?: string } = {},
    signal?: AbortSignal,
  ): Promise<IdleConsolidateResponseView> {
    return this.daemon.sendJson("POST", "/api/memory/consolidate", {
      body: input,
      signal,
    });
  }

  undoConsolidationBatch(batchId: string, signal?: AbortSignal): Promise<UndoConsolidationResponseView> {
    return this.daemon.sendJson("POST", `/api/memory/consolidate/${encodeURIComponent(batchId)}/undo`, {
      body: {},
      signal,
    });
  }

  createPreferenceSamples(
    spaceId: string,
    input: CreatePreferenceSamplesInput,
    signal?: AbortSignal,
  ): Promise<{ sampleSet: PreferenceSampleSet; detection: unknown }> {
    return this.daemon.sendJson("POST", `/api/spaces/${encodeURIComponent(spaceId)}/preference-samples`, {
      body: input,
      signal,
    });
  }

  choosePreferenceSample(
    spaceId: string,
    input: ChoosePreferenceSampleInput,
    signal?: AbortSignal,
  ): Promise<RecordPreferenceChoiceResponseView> {
    return this.daemon.sendJson("POST", `/api/spaces/${encodeURIComponent(spaceId)}/preference-samples/choose`, {
      body: input,
      signal,
    });
  }

  promotePreferenceSample(
    spaceId: string,
    input: PromotePreferenceSampleInput,
    signal?: AbortSignal,
  ): Promise<PromotePreferenceSampleResponseView> {
    return this.daemon.sendJson(
      "POST",
      `/api/spaces/${encodeURIComponent(spaceId)}/preferences/samples/promote`,
      { body: input, signal },
    );
  }

  listSpaceTensions(spaceId: string, signal?: AbortSignal): Promise<{ cards: readonly TensionCard[] }> {
    return this.daemon.sendJson("GET", `/api/spaces/${encodeURIComponent(spaceId)}/tensions`, { signal });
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
    return this.daemon.sendJson("POST", "/api/tensions/retrieve", {
      body: input,
      signal,
    });
  }

  getReflectionDigest(opts?: {
    spaceId?: string;
    windowKind?: ReflectionWindowKind;
    signal?: AbortSignal;
  }): Promise<{ digest: ReflectionDigest }> {
    return this.daemon.sendJson("GET", "/api/reflection", {
      query: {
        spaceId: opts?.spaceId,
        windowKind: opts?.windowKind ?? "weekly",
      },
      signal: opts?.signal,
    });
  }

  // ── 4. Governance: D3③ Budget, Playbook V2 & S2 Policy Rollback ───────────

  getBackgroundBudget(signal?: AbortSignal): Promise<BackgroundBudgetResponseView> {
    return this.daemon.sendJson("GET", "/api/memory/background-budget", { signal });
  }

  updateBackgroundBudget(
    input: UpdateBackgroundBudgetInput,
    opts?: { method?: "PATCH" | "PUT"; signal?: AbortSignal },
  ): Promise<BackgroundBudgetResponseView> {
    return this.daemon.sendJson(opts?.method ?? "PATCH", "/api/memory/background-budget", {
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
    return this.daemon.sendJson("GET", `/api/spaces/${encodeURIComponent(spaceId)}/playbooks/v2`, {
      query: {
        allVersions: opts?.allVersions ? "true" : undefined,
        includeUpcastV1: opts?.includeUpcastV1 ? "true" : undefined,
      },
      signal: opts?.signal,
    });
  }

  upcastBuiltinPlaybookV1(
    spaceId: string,
    signal?: AbortSignal,
  ): Promise<{ playbook: PlaybookDefinitionV2; alreadyUpcasted: boolean }> {
    return this.daemon.sendJson("POST", `/api/spaces/${encodeURIComponent(spaceId)}/playbooks/v2/upcast-v1`, {
      body: {},
      signal,
    });
  }

  listPlaybookVersions(
    spaceId: string,
    slug: string,
    signal?: AbortSignal,
  ): Promise<PlaybookVersionsResponseView> {
    return this.daemon.sendJson(
      "GET",
      `/api/spaces/${encodeURIComponent(spaceId)}/playbooks/v2/${encodeURIComponent(slug)}/versions`,
      { signal },
    );
  }

  rollbackPlaybookVersion(
    spaceId: string,
    slug: string,
    targetVersion?: number,
    signal?: AbortSignal,
  ): Promise<PlaybookRollbackResponseView> {
    return this.daemon.sendJson(
      "POST",
      `/api/spaces/${encodeURIComponent(spaceId)}/playbooks/v2/${encodeURIComponent(slug)}/rollback`,
      {
        body: targetVersion !== undefined ? { targetVersion } : {},
        signal,
      },
    );
  }

  listS2PolicySnapshots(signal?: AbortSignal): Promise<S2PolicySnapshotsResponseView> {
    return this.daemon.sendJson("GET", "/api/s2/policy/snapshots", { signal });
  }

  rollbackS2Policy(snapshotId?: string, signal?: AbortSignal): Promise<S2PolicyRollbackResponseView> {
    return this.daemon.sendJson("POST", "/api/s2/policy/rollback", {
      body: snapshotId ? { snapshotId } : {},
      signal,
    });
  }

  // ── 5. Spaces, Shared Spaces & Collaborations ─────────────────────────────

  listSpaces(includeArchived = false, signal?: AbortSignal): Promise<{ spaces: readonly Space[] }> {
    return this.daemon.listSpaces(includeArchived, signal);
  }

  createPersonalSpace(
    input: { name: string; description?: string; tags?: string[] },
    signal?: AbortSignal,
  ): Promise<{ space: Space }> {
    return this.daemon.createSpace(input, signal);
  }

  listSharedSpacesFull(signal?: AbortSignal): Promise<SharedSpacesFullListResponseView> {
    return this.daemon.sendJson("GET", "/api/shared-spaces", { signal });
  }

  createSharedSpace(
    input: CreateSharedSpaceRequestInput,
    signal?: AbortSignal,
  ): Promise<{ space: Space; sharedSpace: SharedSpace }> {
    return this.daemon.sendJson("POST", "/api/shared-spaces", { body: input, signal });
  }

  getSharedSpaceDetail(spaceId: string, signal?: AbortSignal): Promise<SharedSpaceDetailResponseView> {
    return this.daemon.sendJson("GET", `/api/shared-spaces/${encodeURIComponent(spaceId)}`, { signal });
  }

  createSharedSpaceInvite(
    spaceId: string,
    input: { displayNameHint?: string; ttlSeconds?: number } = {},
    signal?: AbortSignal,
  ): Promise<SharedSpaceInviteResponseView> {
    return this.daemon.sendJson("POST", `/api/shared-spaces/${encodeURIComponent(spaceId)}/invites`, {
      body: input,
      signal,
    });
  }

  evictSharedSpaceMember(
    spaceId: string,
    input: { pubId: string; reason?: string },
    signal?: AbortSignal,
  ): Promise<SharedSpaceEvictResponseView> {
    return this.daemon.sendJson("POST", `/api/shared-spaces/${encodeURIComponent(spaceId)}/evict`, {
      body: input,
      signal,
    });
  }

  forgetSharedSpace(spaceId: string, signal?: AbortSignal): Promise<SharedSpaceForgetResponseView> {
    return this.daemon.sendJson("POST", `/api/shared-spaces/${encodeURIComponent(spaceId)}/forget`, {
      body: {},
      signal,
    });
  }

  listSpaceCollaborations(
    spaceId: string,
    signal?: AbortSignal,
  ): Promise<{ collaborations: readonly SpaceCollaborationSummaryItemView[] }> {
    return this.daemon.sendJson("GET", `/api/spaces/${encodeURIComponent(spaceId)}/collaborations`, { signal });
  }
}

export function createW3aClient(daemon: SilanDaemonClient): SilanW3aClient {
  return new SilanW3aClient(daemon);
}
