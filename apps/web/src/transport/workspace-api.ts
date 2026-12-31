import type {
  CanvasDocument,
  ClippedSourceRecord,
  FetchGatewayModelsInput,
  FetchGatewayModelsResult,
  GlobalSearchEntityKind,
  ModelProbeOverview,
  NoteDocument,
  ParsedSpendBudgetConfig,
  PrivacyDevicesResponse,
  RuntimeModelSettings,
  SecretMetadata,
  Space,
  SpaceContentsResponse,
  SpaceMountBrowseResponse,
  SpaceSnapshotResponse,
  SpendBudgetConfigInput,
  WorkspaceBootstrapResponse,
} from "@silan/contracts";
import type { HttpNoteEditOp } from "../lib/note-ops.ts";
import { SilanApiError, buildQueryString, clampInt, type SilanHttpClient } from "./http.ts";
import type {
  BotItem,
  CommitmentItem,
  GlobalSearchHit,
  GlobalSearchOptions,
  ModelCatalogEntry,
  PrivacyDeviceView,
  ReadFileView,
  ResolvedModelProfileView,
  SpaceActivityActiveRunView,
  SpaceActivityItem,
  SpaceActivityItemView,
  SpaceActivityViewModel,
  SpaceContentsView,
  SpaceMountEntryView,
  SpaceMountRootView,
  SpendSummaryResponse,
  TodayWidgetItem,
  WikiPageItem,
} from "./types.ts";

function mapActivityOutcomeToUi(
  outcome: string,
): SpaceActivityItemView["outcome"] {
  if (outcome === "pending_approval") return "pending_approval";
  if (outcome === "approved_unverified") return "approved_unverified";
  if (outcome === "outcome_unknown") return "outcome_unknown";
  if (
    outcome === "rejected" ||
    outcome === "cancelled" ||
    outcome === "failed" ||
    outcome === "stopped" ||
    outcome === "revoked" ||
    outcome === "stale_or_revoked" ||
    outcome === "interrupted"
  ) {
    return "rejected";
  }
  return "applied";
}

export function createWorkspaceApi(http: SilanHttpClient) {
  async function browseMountFolderRaw(
    spaceId: string,
    mount: SpaceMountRootView | string,
    opts?: { subpath?: string; limit?: number },
  ): Promise<SpaceMountBrowseResponse> {
    const baseEndpoint =
      typeof mount === "string"
        ? `/api/spaces/${encodeURIComponent(spaceId)}/contents/mounts/${encodeURIComponent(mount)}`
        : mount.browseEndpoint ??
          `/api/spaces/${encodeURIComponent(spaceId)}/contents/mounts/${encodeURIComponent(mount.snapshotRef)}`;
    const trimmedSubpath = opts?.subpath?.trim();
    const qs = buildQueryString({
      subpath: trimmedSubpath && trimmedSubpath.length > 0 ? trimmedSubpath : undefined,
      limit: opts?.limit !== undefined ? clampInt(opts.limit, 1, 200) : undefined,
    });
    return http.fetchJson<SpaceMountBrowseResponse>(`${baseEndpoint}${qs}`);
  }

  function getNote(spaceId: string, noteId: string): Promise<{ note: NoteDocument }> {
    return http.fetchJson(
      `/api/spaces/${encodeURIComponent(spaceId)}/notes/${encodeURIComponent(noteId)}`,
    );
  }

  return {
    // --- Workspace & Spaces ---
    getBootstrap(activeSpaceId?: string): Promise<WorkspaceBootstrapResponse> {
      const qs = buildQueryString({ activeSpaceId });
      return http.fetchJson<WorkspaceBootstrapResponse>(`/api/workspace/bootstrap${qs}`);
    },

    getSpaceSnapshot(spaceId: string): Promise<SpaceSnapshotResponse> {
      return http.fetchJson<SpaceSnapshotResponse>(
        `/api/spaces/${encodeURIComponent(spaceId)}/snapshot`,
      );
    },

    createSpace(input: { name: string; description?: string; mountedFolders?: string[] }): Promise<{ space: Space }> {
      return http.fetchJson("/api/spaces", {
        method: "POST",
        body: JSON.stringify(input),
      });
    },

    patchSpace(
      spaceId: string,
      input: { name?: string; description?: string; mountedFolders?: string[] },
    ): Promise<{ space: Space }> {
      return http.fetchJson(`/api/spaces/${encodeURIComponent(spaceId)}`, {
        method: "PATCH",
        body: JSON.stringify(input),
      });
    },

    deleteSpace(spaceId: string): Promise<unknown> {
      return http.fetchJson(`/api/spaces/${encodeURIComponent(spaceId)}`, { method: "DELETE" });
    },

    // --- Space Contents Directory (`GET /api/spaces/:id/contents` — zero synthetic fallbacks) ---
    async getSpaceContents(
      spaceOrId: Space | string,
      notes: readonly NoteDocument[] = [],
      canvases: readonly CanvasDocument[] = [],
      opts?: { includeArchived?: boolean },
    ): Promise<SpaceContentsView> {
      const spaceId = typeof spaceOrId === "string" ? spaceOrId : spaceOrId.id;
      const qs = buildQueryString({ includeArchived: opts?.includeArchived ? true : undefined });
      const res = await http.fetchJson<SpaceContentsResponse>(
        `/api/spaces/${encodeURIComponent(spaceId)}/contents${qs}`,
      );

      return {
        source: "contents_api",
        cursor: res.cursor ?? 0,
        authorityEpoch: res.authorityEpoch ?? 1,
        mounts: (res.mounts ?? []).map((m) => ({
          snapshotRef: m.snapshotRef,
          snapshotIndex: m.snapshotIndex,
          name: m.name,
          duplicateNameOrdinal: m.duplicateNameOrdinal ?? null,
          browseEndpoint: m.browseEndpoint,
          idStability: m.idStability,
          usableForAuthorization: m.usableForAuthorization,
        })),
        browseAvailable: res.mountsMeta?.browseAvailable ?? (res.mounts?.length ?? 0) > 0,
        unavailableMountCount: res.mountsMeta?.unavailableCount ?? 0,
        hasUnavailableMounts: res.mountsMeta?.hasUnavailableMounts ?? false,
        noteRefs: res.notes ?? [],
        canvasRefs: res.canvases ?? [],
        notes,
        canvases,
        counts: res.counts ?? {
          mounts: res.mounts?.length ?? 0,
          notes: res.notes?.length ?? 0,
          canvases: res.canvases?.length ?? 0,
          total: (res.mounts?.length ?? 0) + (res.notes?.length ?? 0) + (res.canvases?.length ?? 0),
        },
      };
    },

    browseMountFolderRaw,

    async browseMountFolder(
      spaceId: string,
      mount: SpaceMountRootView,
      subpath?: string,
    ): Promise<SpaceMountEntryView[]> {
      const res = await browseMountFolderRaw(spaceId, mount, { subpath });
      return res.entries ?? [];
    },

    readSpaceFile(spaceId: string, targetPath: string): Promise<ReadFileView> {
      const qs = buildQueryString({ path: targetPath });
      return http.fetchJson<ReadFileView>(
        `/api/spaces/${encodeURIComponent(spaceId)}/files/read${qs}`,
      );
    },

    // --- Space Activity (`GET /api/spaces/:id/activity` — real `items` projection, zero synthetic text) ---
    async getSpaceActivity(
      spaceId: string,
      _notes?: readonly NoteDocument[],
      opts?: {
        afterCursor?: number;
        window?: "forward" | "latest";
        limit?: number;
        includeAnnotations?: boolean;
        includeArchived?: boolean;
      },
    ): Promise<SpaceActivityViewModel> {
      const qs = buildQueryString({
        afterCursor: opts?.afterCursor,
        window: opts?.window,
        limit: opts?.limit,
        includeAnnotations: opts?.includeAnnotations,
        includeArchived: opts?.includeArchived,
      });

      const res = await http.fetchJson<{
        spaceId?: string;
        authorityEpoch?: number;
        generatedAtMs?: number;
        cursor?: SpaceActivityViewModel["cursor"];
        items?: SpaceActivityItem[];
        currentProgress?: {
          pendingApprovals?: Array<{
            kind?: "s2_fiber" | "ring0_effect";
            id: string;
            actionKind?: string;
            label: string | null;
            outcome?: "pending_approval" | "approved_unverified";
            actorKind?: "human" | "assistant" | "system" | "unknown";
            updatedAtMs: number;
          }>;
          unverifiedEffects?: Array<{
            effectId: string;
            ring0State?: string;
            sinkId?: string;
            targetLabel: string | null;
            outcome?: "approved_unverified" | "outcome_unknown";
          }>;
          activeRuns?: SpaceActivityActiveRunView[];
        };
      }>(`/api/spaces/${encodeURIComponent(spaceId)}/activity${qs}`);

      const generatedAtMs = typeof res.generatedAtMs === "number" ? res.generatedAtMs : Date.now();
      const items: SpaceActivityItem[] = (res.items ?? []).map((entry) => ({
        entryId: entry.entryId,
        cursor: entry.cursor ?? null,
        category: entry.category,
        action: entry.action,
        outcome: entry.outcome,
        actor: {
          kind: entry.actor?.kind ?? "unknown",
          actorId: entry.actor?.actorId ?? null,
          botId: entry.actor?.botId ?? null,
          initiatedByActorId: entry.actor?.initiatedByActorId ?? null,
          certainty: entry.actor?.certainty ?? "unknown",
        },
        target: {
          kind: entry.target?.kind ?? "unknown",
          id: entry.target?.id ?? "",
          label: entry.target?.label ?? null,
          observedVersion: entry.target?.observedVersion ?? null,
          currentVersion: entry.target?.currentVersion ?? null,
          currentState: entry.target?.currentState ?? null,
          superseded: entry.target?.superseded === true,
          openEndpoint: entry.target?.openEndpoint ?? null,
        },
        ...(entry.runRef ? { runRef: entry.runRef } : {}),
        occurredAtMs: entry.occurredAtMs,
        authorityEpoch: entry.authorityEpoch ?? res.authorityEpoch ?? 1,
      }));

      return {
        source: "activity_api",
        spaceId: res.spaceId ?? spaceId,
        authorityEpoch: res.authorityEpoch ?? 1,
        generatedAtMs,
        cursor: res.cursor ?? {
          requestedAfterCursor: null,
          nextCursor: 0,
          latestCursor: 0,
          hasMore: false,
          truncatedOlder: false,
          status: "ok",
          reconcileRequired: false,
        },
        items,
        pendingApprovals: (res.currentProgress?.pendingApprovals ?? []).map((p) => ({
          id: p.id,
          actorKind: p.actorKind ?? "unknown",
          label: p.label ?? p.actionKind ?? p.id,
          outcome: p.outcome === "approved_unverified" ? "approved_unverified" : "pending_approval",
          updatedAtMs: p.updatedAtMs,
          fiberId: p.kind === "s2_fiber" ? p.id : undefined,
        })),
        unverifiedEffects: (res.currentProgress?.unverifiedEffects ?? []).map((u) => ({
          id: u.effectId,
          actorKind: "system",
          label: u.targetLabel ?? u.sinkId ?? u.effectId,
          outcome: u.outcome === "approved_unverified" ? "approved_unverified" : "outcome_unknown",
          updatedAtMs: generatedAtMs,
        })),
        activeRuns: res.currentProgress?.activeRuns ?? [],
        recentEntries: items.map((e) => ({
          id: e.entryId,
          actorKind: e.actor.kind,
          label: e.target.label ?? `${e.category}.${e.action}`,
          detail: `${e.category} · ${e.action} (${e.outcome})`,
          outcome: mapActivityOutcomeToUi(e.outcome),
          updatedAtMs: e.occurredAtMs,
          targetNoteId: e.target.kind === "note" ? e.target.id : undefined,
          targetCanvasId: e.target.kind === "canvas" ? e.target.id : undefined,
          fiberId: e.runRef?.fiberId ?? undefined,
        })),
      };
    },

    // --- Notes (Lossless & Strict Schema Compliant) ---
    listNotes(spaceId: string): Promise<{ notes: NoteDocument[] }> {
      return http.fetchJson(`/api/spaces/${encodeURIComponent(spaceId)}/notes`);
    },

    getNote,

    createNote(
      spaceId: string,
      input: {
        id?: string;
        title: string;
        /** Accepted for Wave B caller ergonomics; mapped to `tags` and NEVER sent as unrecognized `pageKind` key. */
        pageKind?: "standard" | "daily" | "wiki";
        blocks?: Array<{ id?: string; kind: string; headingLevel?: number | null; content: string; sourceRef?: string }>;
        markdown?: string;
        tags?: string[];
      },
    ): Promise<{ note: NoteDocument }> {
      const mergedTags = [
        ...(input.tags ?? []),
        ...(input.pageKind === "wiki" ? ["wiki"] : input.pageKind === "daily" ? ["daily"] : []),
      ]
        .map((t) => t.trim())
        .filter((t) => t.length > 0);
      const dedupedTags = mergedTags.length > 0 ? [...new Set(mergedTags)].slice(0, 32) : undefined;

      const cleanBlocks = input.blocks?.map((b) => ({
        ...(b.id ? { id: b.id } : {}),
        kind: b.kind,
        ...(b.kind === "heading"
          ? { headingLevel: b.headingLevel ?? 2 }
          : b.headingLevel === null
            ? { headingLevel: null }
            : {}),
        content: b.content,
        ...(b.sourceRef ? { sourceRef: b.sourceRef } : {}),
      }));

      const payload: Record<string, unknown> = {
        ...(input.id ? { id: input.id } : {}),
        title: input.title,
        ...(cleanBlocks !== undefined ? { blocks: cleanBlocks } : {}),
        ...(input.markdown !== undefined ? { markdown: input.markdown } : {}),
        ...(dedupedTags !== undefined ? { tags: dedupedTags } : {}),
      };

      return http.fetchJson(`/api/spaces/${encodeURIComponent(spaceId)}/notes`, {
        method: "POST",
        body: JSON.stringify(payload),
      });
    },

    async editNote(
      spaceId: string,
      noteId: string,
      input: {
        baseRevision: number;
        title?: string;
        tags?: string[];
        operations: readonly HttpNoteEditOp[];
        /** Optional ID of the first block in the note (`null` if 0 blocks) to execute title/tags-only updates losslessly. */
        anchorBlockId?: string | null;
      },
    ): Promise<{ note: NoteDocument }> {
      if (input.operations.length > 0) {
        const cleanOps = input.operations.map((op) => {
          const rec = op as unknown as Record<string, unknown>;
          const out: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(rec)) {
            if (k === "author" || k === "actorId" || k === "attribution") continue;
            out[k] = v;
          }
          return out;
        });
        const payload: Record<string, unknown> = {
          baseRevision: input.baseRevision,
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(input.tags !== undefined ? { tags: input.tags } : {}),
          operations: cleanOps,
        };
        return http.fetchJson(
          `/api/spaces/${encodeURIComponent(spaceId)}/notes/${encodeURIComponent(noteId)}/edits`,
          {
            method: "POST",
            body: JSON.stringify(payload),
          },
        );
      }

      // `EditNoteBodySchema` enforces `operations.min(1)`.
      // For title/tags-only updates, perform a lossless identity `move` of the first block to index 0
      // (preserves every block's content, kind, and server-side `silan`/`user` authorship), or
      // `import-markdown` with `markdown: ""` when the note has zero blocks.
      let anchorId = input.anchorBlockId;
      if (anchorId === undefined) {
        const current = await getNote(spaceId, noteId);
        const first = [...current.note.blocks].sort((a, b) => a.position - b.position)[0];
        anchorId = first?.id ?? null;
      }

      if (anchorId !== null) {
        const payload: Record<string, unknown> = {
          baseRevision: input.baseRevision,
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(input.tags !== undefined ? { tags: input.tags } : {}),
          operations: [{ op: "move", blockId: anchorId, afterBlockId: null }],
        };
        return http.fetchJson(
          `/api/spaces/${encodeURIComponent(spaceId)}/notes/${encodeURIComponent(noteId)}/edits`,
          {
            method: "POST",
            body: JSON.stringify(payload),
          },
        );
      }

      const importPayload: Record<string, unknown> = {
        baseRevision: input.baseRevision,
        markdown: "",
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.tags !== undefined ? { tags: input.tags } : {}),
      };
      return http.fetchJson(
        `/api/spaces/${encodeURIComponent(spaceId)}/notes/${encodeURIComponent(noteId)}/import-markdown`,
        {
          method: "POST",
          body: JSON.stringify(importPayload),
        },
      );
    },

    deleteNote(spaceId: string, noteId: string): Promise<unknown> {
      return http.fetchJson(
        `/api/spaces/${encodeURIComponent(spaceId)}/notes/${encodeURIComponent(noteId)}`,
        { method: "DELETE" },
      );
    },

    // --- Today & Commitments ---
    getTodayNote(date: string, ensure = false): Promise<{ note: NoteDocument | null; date: string }> {
      const qs = buildQueryString({ ensure: ensure ? true : undefined });
      return http.fetchJson(`/api/today/note/${encodeURIComponent(date)}${qs}`);
    },

    saveTodayNote(
      date: string,
      input: {
        baseRevision?: number;
        title?: string;
        blocks?: Array<{ kind: string; content: string; headingLevel?: number | null }>;
      },
    ): Promise<{ note: NoteDocument }> {
      return http.fetchJson(`/api/today/note/${encodeURIComponent(date)}`, {
        method: "PUT",
        body: JSON.stringify(input),
      });
    },

    async listTodayWidgets(): Promise<TodayWidgetItem[]> {
      const res = await http.fetchJson<{ widgets?: TodayWidgetItem[] }>("/api/today/widgets");
      return (res.widgets ?? []).slice(0, 4);
    },

    listCommitments(): Promise<{ commitments: CommitmentItem[] }> {
      return http.fetchJson("/api/commitments");
    },

    createCommitment(input: {
      spaceId: string;
      title: string;
      direction: "owed_by_me" | "owed_to_me";
    }): Promise<{ commitment: CommitmentItem }> {
      return http.fetchJson(`/api/spaces/${encodeURIComponent(input.spaceId)}/commitments`, {
        method: "POST",
        body: JSON.stringify({ title: input.title, direction: input.direction }),
      });
    },

    patchCommitment(
      id: string,
      input: { status: "accepted" | "fulfilled" | "cancelled" },
    ): Promise<{ commitment: CommitmentItem }> {
      return http.fetchJson(`/api/commitments/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: JSON.stringify(input),
      });
    },

    // --- Search (`GET /api/search` -> real `hits` contract) ---
    async globalSearch(query: string, opts?: GlobalSearchOptions): Promise<GlobalSearchHit[]> {
      const q = query.trim();
      if (!q) return [];
      const qs = buildQueryString({
        q,
        spaceId: opts?.spaceId,
        kinds: opts?.kinds && opts.kinds.length > 0 ? opts.kinds.join(",") : undefined,
        limit: opts?.limit !== undefined ? clampInt(opts.limit, 1, 100) : undefined,
        allowCrossSpace: opts?.allowCrossSpace ? true : undefined,
        discloseCrossSpace: opts?.discloseCrossSpace ? true : undefined,
        includeArchived: opts?.includeArchived ? true : undefined,
      });

      const res = await http.fetchJson<{
        hits?: Array<{
          entityId: string;
          entityKind: GlobalSearchEntityKind;
          spaceId: string | null;
          isGlobalScope?: boolean;
          compartmentId?: string;
          title: string;
          snippet: string;
          score: number;
          updatedAtMs?: number;
          crossSpace?: boolean;
          redacted?: boolean;
          metadata?: Record<string, unknown>;
        }>;
      }>(`/api/search${qs}`);

      return (res.hits ?? []).map((h) => ({
        entityId: h.entityId,
        entityKind: h.entityKind,
        id: h.entityId,
        kind: h.entityKind,
        spaceId: h.spaceId ?? null,
        isGlobalScope: h.isGlobalScope,
        compartmentId: h.compartmentId,
        title: h.title,
        snippet: h.snippet ?? "",
        score: typeof h.score === "number" ? h.score : 0,
        updatedAtMs: h.updatedAtMs,
        crossSpace: h.crossSpace,
        redacted: h.redacted,
        metadata: h.metadata,
      }));
    },

    // --- Settings, Models, Onboarding Probe, Spend, Vault & Privacy Devices ---
    getOnboardingProbe(opts?: {
      spaceId?: string;
      checkReachability?: boolean;
      provider?: string;
      modelId?: string;
    }): Promise<ModelProbeOverview> {
      const qs = buildQueryString({
        spaceId: opts?.spaceId,
        checkReachability: opts?.checkReachability ? true : undefined,
        provider: opts?.provider,
        modelId: opts?.modelId,
      });
      return http.fetchJson<ModelProbeOverview>(`/api/onboarding/probe${qs}`);
    },

    getModelSettings(): Promise<{
      settings: RuntimeModelSettings;
      activeDefaultModel: { provider: string; modelId: string } | null;
    }> {
      return http.fetchJson("/api/settings/model");
    },

    saveModelSettings(settings: RuntimeModelSettings): Promise<{
      settings: RuntimeModelSettings;
      activeDefaultModel: { provider: string; modelId: string } | null;
    }> {
      return http.fetchJson("/api/settings/model", {
        method: "PUT",
        body: JSON.stringify(settings),
      });
    },

    async getModelProfile(provider?: string, modelId?: string): Promise<ResolvedModelProfileView> {
      const qs = provider && modelId ? buildQueryString({ provider, modelId }) : "";
      const res = await http.fetchJson<{ profile: ResolvedModelProfileView }>(
        `/api/settings/model/profile${qs}`,
      );
      return res.profile;
    },

    fetchUpstreamModels(payload: FetchGatewayModelsInput): Promise<FetchGatewayModelsResult> {
      return http.fetchJson<FetchGatewayModelsResult>("/api/settings/model/fetch-models", {
        method: "POST",
        body: JSON.stringify(payload),
      });
    },

    async getModelCatalog(): Promise<ModelCatalogEntry[]> {
      const res = await http.fetchJson<{
        catalog?: {
          entries?: Array<{
            id: string;
            providerFamily: string;
            modelType: "chat" | "embedding" | "rerank" | "asr";
            displayName: string;
            contextWindow?: number;
            pricePerMillionInputUsd?: number;
            pricePerMillionOutputUsd?: number;
            qualityTier?: string;
            localOnly?: boolean;
          }>;
        };
      }>("/api/settings/model/catalog?type=chat");
      return (res.catalog?.entries ?? []).map((e) => ({
        id: e.id,
        providerFamily: e.providerFamily,
        modelType: e.modelType,
        displayName: e.displayName,
        contextWindow: typeof e.contextWindow === "number" ? e.contextWindow : null,
        pricePerMillionInputUsd:
          typeof e.pricePerMillionInputUsd === "number" ? e.pricePerMillionInputUsd : null,
        pricePerMillionOutputUsd:
          typeof e.pricePerMillionOutputUsd === "number" ? e.pricePerMillionOutputUsd : null,
        qualityTier: e.qualityTier,
        localOnly: e.localOnly,
      }));
    },

    getSpend(spaceId?: string, day?: string): Promise<SpendSummaryResponse> {
      const qs = buildQueryString({ spaceId, day });
      return http.fetchJson<SpendSummaryResponse>(`/api/spend${qs}`);
    },

    updateSpendBudget(config: SpendBudgetConfigInput): Promise<{ budget: ParsedSpendBudgetConfig }> {
      return http.fetchJson<{ budget: ParsedSpendBudgetConfig }>("/api/spend/budget", {
        method: "PUT",
        body: JSON.stringify(config),
      });
    },

    storeSecret(input: {
      name: string;
      value: string;
      spaceId?: string | null;
      kind?: SecretMetadata["kind"];
    }): Promise<{ secret: SecretMetadata }> {
      return http.fetchJson("/api/secrets", {
        method: "POST",
        body: JSON.stringify({
          name: input.name,
          kind: input.kind ?? "api_key",
          value: input.value,
          spaceId: input.spaceId ?? null,
        }),
      });
    },

    async listSecrets(opts?: {
      spaceId?: string | null;
      includeGlobal?: boolean;
      includeRevoked?: boolean;
    }): Promise<SecretMetadata[]> {
      const includeGlobal = opts?.includeGlobal ?? true;
      const qs = buildQueryString({
        includeGlobal: includeGlobal ? true : undefined,
        includeRevoked: opts?.includeRevoked ? true : undefined,
        spaceId: opts?.spaceId ?? undefined,
      });
      const res = await http.fetchJson<{ secrets?: SecretMetadata[] }>(`/api/secrets${qs}`);
      return res.secrets ?? [];
    },

    rotateSecret(
      secretId: string,
      input: { value: string; callerSpaceId?: string | null },
    ): Promise<{ secret: SecretMetadata }> {
      return http.fetchJson(`/api/secrets/${encodeURIComponent(secretId)}/rotate`, {
        method: "POST",
        body: JSON.stringify({
          value: input.value,
          callerSpaceId: input.callerSpaceId ?? null,
        }),
      });
    },

    revokeSecret(secretId: string, callerSpaceId?: string | null): Promise<{ secret: SecretMetadata }> {
      const qs = buildQueryString({ callerSpaceId: callerSpaceId || undefined });
      return http.fetchJson(`/api/secrets/${encodeURIComponent(secretId)}${qs}`, {
        method: "DELETE",
      });
    },

    async getPrivacyDevices(opts?: { includeRevoked?: boolean }): Promise<PrivacyDeviceView[]> {
      const qs = buildQueryString({ includeRevoked: opts?.includeRevoked });
      const res = await http.fetchJson<PrivacyDevicesResponse>(`/api/privacy/devices${qs}`);

      return (res.devices ?? []).map((d) => ({
        entryKey: d.entryKey,
        sourceId: d.sourceId,
        role: d.role,
        label: d.label,
        authorizationStatus: d.authorizationStatus,
        liveConnectionState: d.connectivity?.liveConnectionState ?? "unobservable",
        visibleSpaceNames: (d.visibleScope?.spaces ?? []).map((s) => s.spaceName),
        activeLeaseCount: d.activeLeaseCount ?? null,
        lastActivityAtMs: d.connectivity?.lastActivityAtMs ?? null,
        createdAtMs: d.createdAtMs,
        revokedAtMs: d.revokedAtMs,
      }));
    },

    revokePrivacyDevice(device: PrivacyDeviceView): Promise<unknown> {
      if (device.role === "compute_node") {
        return http.fetchJson(`/api/nodes/${encodeURIComponent(device.sourceId)}/revoke`, {
          method: "POST",
          body: JSON.stringify({}),
        });
      }
      return http.fetchJson(`/api/privacy/devices/${encodeURIComponent(device.sourceId)}/revoke`, {
        method: "POST",
        body: JSON.stringify({}),
      });
    },

    // --- Bots (First-Class Collaborators) ---
    async listBots(opts?: { includeArchived?: boolean }): Promise<BotItem[]> {
      const qs = buildQueryString({ includeArchived: opts?.includeArchived ? true : undefined });
      const res = await http.fetchJson<{ bots?: BotItem[] }>(`/api/bots${qs}`);
      return opts?.includeArchived
        ? (res.bots ?? [])
        : (res.bots ?? []).filter((b) => b.lifecycleState !== "archived");
    },

    createBot(input: {
      name: string;
      handle?: string;
      description?: string;
      personaPrompt: string;
      defaultHarness?: string;
    }): Promise<{ bot: BotItem }> {
      return http.fetchJson("/api/bots", {
        method: "POST",
        body: JSON.stringify(input),
      });
    },

    // --- Knowledge Base (Personal Wiki & Web Clipper) ---
    async listWikiPages(spaceId?: string): Promise<WikiPageItem[]> {
      const qs = buildQueryString({ spaceId });
      const res = await http.fetchJson<{ pages?: WikiPageItem[] }>(`/api/wiki/pages${qs}`);
      return res.pages ?? [];
    },

    clipUrl(input: {
      url: string;
      spaceId: string;
      maxBytes?: number;
      timeoutMs?: number;
      maxRedirects?: number;
    }): Promise<{ clip: ClippedSourceRecord }> {
      const spaceId = input.spaceId?.trim();
      if (!spaceId || spaceId === "personal") {
        return Promise.reject(
          new SilanApiError(
            "请先选择一个有效空间再执行网页剪藏（personal 虚拟空间不支持直接剪藏）",
            400,
            "InvalidClipSpaceId",
          ),
        );
      }
      const url = input.url?.trim();
      if (!url) {
        return Promise.reject(new SilanApiError("请输入有效的网页链接", 400, "InvalidClipUrl"));
      }

      const body: Record<string, unknown> = { url };
      if (input.maxBytes !== undefined) body.maxBytes = input.maxBytes;
      if (input.timeoutMs !== undefined) body.timeoutMs = input.timeoutMs;
      if (input.maxRedirects !== undefined) body.maxRedirects = input.maxRedirects;

      return http.fetchJson<{ clip: ClippedSourceRecord }>(
        `/api/spaces/${encodeURIComponent(spaceId)}/clip`,
        {
          method: "POST",
          body: JSON.stringify(body),
        },
      );
    },

    listClips(spaceId: string): Promise<{ clips: ClippedSourceRecord[] }> {
      const cleanSpaceId = spaceId?.trim();
      if (!cleanSpaceId || cleanSpaceId === "personal") {
        return Promise.reject(
          new SilanApiError("请提供有效的空间 ID 以读取剪藏列表", 400, "InvalidClipSpaceId"),
        );
      }
      return http.fetchJson<{ clips: ClippedSourceRecord[] }>(
        `/api/spaces/${encodeURIComponent(cleanSpaceId)}/clips`,
      );
    },
  };
}
