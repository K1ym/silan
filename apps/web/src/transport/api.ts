import type {
  CanvasDocument,
  CanvasEdge,
  CanvasNode,
  NoteDocument,
  RuntimeModelSettings,
  Space,
  SpaceSnapshotResponse,
  WorkspaceBootstrapResponse,
} from "@silan/contracts";
import type { HttpNoteEditOp } from "../lib/note-ops.ts";
import { executeRuntimeTurnStream } from "./runtime-stream.ts";

export class DaemonApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly body?: unknown;

  constructor(message: string, status: number, code?: string, body?: unknown) {
    super(message);
    this.name = "DaemonApiError";
    this.status = status;
    this.code = code;
    this.body = body;
  }
}

export interface AuthSessionStatus {
  readonly authenticated: boolean;
  readonly principal?: string;
  readonly isHuman?: boolean;
  readonly spaceId?: string | null;
}

export interface SpaceMountRootView {
  readonly snapshotRef: string;
  readonly name: string;
  readonly duplicateNameOrdinal: number | null;
  readonly browseEndpoint: string | null;
  readonly fallbackPath?: string;
}

export interface SpaceMountEntryView {
  readonly name: string;
  readonly relativePath: string;
  readonly kind: "file" | "directory" | "other";
  readonly sizeBytes: number | null;
}

export interface SpaceContentsView {
  readonly source: "contents_api" | "snapshot_fallback";
  readonly mounts: readonly SpaceMountRootView[];
  readonly unavailableMountCount: number;
  readonly notes: readonly NoteDocument[];
  readonly canvases: readonly CanvasDocument[];
}

export interface SpaceActivityItemView {
  readonly id: string;
  readonly actorKind: "human" | "assistant" | "collaborator" | "system" | "unknown";
  readonly label: string;
  readonly detail?: string;
  readonly outcome: "applied" | "pending_approval" | "approved_unverified" | "outcome_unknown" | "rejected";
  readonly updatedAtMs: number;
  readonly targetNoteId?: string;
  readonly targetCanvasId?: string;
  readonly fiberId?: string;
}

export interface SpaceActivityViewModel {
  readonly source: "activity_api" | "snapshot_fallback";
  readonly pendingApprovals: readonly SpaceActivityItemView[];
  readonly unverifiedEffects: readonly SpaceActivityItemView[];
  readonly recentEntries: readonly SpaceActivityItemView[];
}

export interface CommitmentItem {
  readonly id: string;
  readonly spaceId: string;
  readonly title: string;
  readonly direction: "owed_by_me" | "owed_to_me";
  readonly status:
    | "proposed"
    | "acknowledged"
    | "accepted"
    | "in_progress"
    | "fulfilled"
    | "released"
    | "disputed"
    | "cancelled";
  readonly dueAtMs?: number | null;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
}

export interface TodayWidgetItem {
  readonly id: string;
  readonly title: string;
  readonly spaceId: string;
  readonly noteId?: string;
  readonly canvasId?: string;
  readonly summary?: string;
}

export interface PrivacyDeviceView {
  readonly entryKey: string;
  readonly sourceId: string;
  readonly role: "ime_session" | "compute_node";
  readonly label: string;
  readonly authorizationStatus: "active" | "revoked" | "expired" | "inactive";
  readonly liveConnectionState: "direct_ws_connected" | "not_connected" | "unobservable";
  readonly visibleSpaceNames: readonly string[];
  readonly activeLeaseCount: number | null;
  readonly lastActivityAtMs: number | null;
}

export interface ModelCatalogEntry {
  readonly id: string;
  readonly providerFamily: string;
  readonly modelType: "chat" | "embedding" | "rerank" | "asr";
  readonly displayName: string;
  readonly contextWindow: number | null;
  readonly pricePerMillionInputUsd: number | null;
  readonly pricePerMillionOutputUsd: number | null;
  readonly qualityTier?: string;
  readonly localOnly?: boolean;
}

export interface TurnCitationView {
  readonly id: string;
  readonly title: string;
  readonly scope?: string;
  readonly evidenceQuote?: string;
}

export interface TurnToolCallView {
  readonly callId: string;
  readonly toolName: string;
  readonly status: "running" | "ok" | "error" | "blocked" | "suspended";
  readonly effectClass?: "pure_read" | "reversible" | "irreversible";
  readonly durationMs?: number;
  readonly arguments?: Record<string, unknown>;
  readonly outputPreview?: string;
  readonly errorText?: string;
}

export type TurnStreamEvent =
  | { readonly type: "meta"; readonly conversationId?: string; readonly runId?: string; readonly citations?: readonly TurnCitationView[] }
  | { readonly type: "thinking_delta"; readonly delta: string }
  | { readonly type: "text_delta"; readonly delta: string }
  | { readonly type: "tool_start"; readonly callId: string; readonly toolName: string }
  | { readonly type: "tool_call"; readonly callId: string; readonly toolName: string; readonly arguments?: Record<string, unknown> }
  | { readonly type: "tool_update"; readonly callId: string; readonly toolName: string; readonly delta: string }
  | { readonly type: "tool_end"; readonly callId: string; readonly toolName: string; readonly status: TurnToolCallView["status"]; readonly durationMs?: number }
  | { readonly type: "s2_status"; readonly detail: string };

export interface TurnExecutionResult {
  readonly turnId?: string;
  readonly runId?: string;
  readonly conversationId: string;
  readonly reply: string;
  readonly thinking?: string;
  readonly thinkingDurationMs?: number;
  readonly toolCalls: readonly TurnToolCallView[];
  readonly modelLabel?: string;
  readonly isLocalFallback: boolean;
  readonly costLabel: string;
  readonly citations: readonly TurnCitationView[];
  readonly suspendedFiber?: {
    readonly fiberId: string;
    readonly summary: string;
    readonly scopeText: string;
  } | null;
  readonly modifiedNoteIds: readonly string[];
  readonly batchId?: string;
  readonly status: "done" | "waiting" | "interrupted" | "unknown";
}

export interface ReadFileView {
  readonly path: string;
  readonly sha256: string;
  readonly sizeBytes: number;
  readonly content: string;
}

export interface GlobalSearchHit {
  readonly id: string;
  readonly kind: "note" | "memory" | "commitment" | "deliberation";
  readonly title: string;
  readonly snippet?: string;
  readonly spaceId?: string;
}

export interface BotItem {
  readonly id: string;
  readonly name: string;
  readonly handle: string;
  readonly description?: string;
  readonly discipline?: string;
  readonly defaultProvider?: string;
  readonly defaultModel?: string;
  readonly defaultHarness?: string;
  readonly lifecycleState?: "active" | "archived";
  readonly tags?: readonly string[];
  readonly capPreset?: {
    readonly allowedRights?: readonly string[];
    readonly allowFileWrite?: boolean;
    readonly allowBrowser?: boolean;
    readonly allowExternalEgress?: boolean;
  };
}

export interface WikiPageItem {
  readonly id: string;
  readonly title: string;
  readonly spaceId: string;
  readonly status?: string;
  readonly summary?: string;
  readonly updatedAtMs?: number;
}

export interface MemoryItemView {
  readonly id: string;
  readonly content: string;
  readonly scope?: string;
  readonly spaceId?: string | null;
  readonly createdAtMs?: number;
}

class SilanDaemonClient {
  private bearerToken: string | null = null;

  setToken(token: string | null): void {
    this.bearerToken = token && token.trim().length > 0 ? token.trim() : null;
  }

  private headers(hasJsonBody = false): HeadersInit {
    const h: Record<string, string> = {};
    if (hasJsonBody) h["Content-Type"] = "application/json";
    if (this.bearerToken) h.Authorization = `Bearer ${this.bearerToken}`;
    return h;
  }

  private async request<T>(path: string, init?: RequestInit): Promise<T> {
    const hasBody = init?.body !== undefined;
    const res = await fetch(path, {
      credentials: "same-origin",
      ...init,
      headers: {
        ...this.headers(hasBody),
        ...(init?.headers ?? {}),
      },
    });
    const text = await res.text();
    let parsed: unknown = null;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = text;
      }
    }
    if (!res.ok) {
      const rec = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
      const msg =
        (typeof rec?.message === "string" && rec.message) ||
        (typeof rec?.error === "string" && rec.error) ||
        `HTTP ${res.status}`;
      const code = typeof rec?.code === "string" ? rec.code : typeof rec?.error === "string" ? rec.error : undefined;
      throw new DaemonApiError(msg, res.status, code, parsed);
    }
    return parsed as T;
  }

  // --- Auth ---
  getAuthSession(): Promise<AuthSessionStatus> {
    return this.request<AuthSessionStatus>("/api/auth/session");
  }

  loginSession(token: string): Promise<{ authenticated: boolean }> {
    return this.request("/api/auth/session", {
      method: "POST",
      body: JSON.stringify({ token }),
    });
  }

  logoutSession(): Promise<{ ok: boolean }> {
    this.bearerToken = null;
    return this.request("/api/auth/session", { method: "DELETE" });
  }

  // --- Workspace & Spaces ---
  getBootstrap(activeSpaceId?: string): Promise<WorkspaceBootstrapResponse> {
    const q = activeSpaceId ? `?activeSpaceId=${encodeURIComponent(activeSpaceId)}` : "";
    return this.request<WorkspaceBootstrapResponse>(`/api/workspace/bootstrap${q}`);
  }

  getSpaceSnapshot(spaceId: string): Promise<SpaceSnapshotResponse> {
    return this.request<SpaceSnapshotResponse>(`/api/spaces/${encodeURIComponent(spaceId)}/snapshot`);
  }

  createSpace(input: { name: string; description?: string; mountedFolders?: string[] }): Promise<{ space: Space }> {
    return this.request("/api/spaces", {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  patchSpace(spaceId: string, input: { name?: string; description?: string; mountedFolders?: string[] }): Promise<{ space: Space }> {
    return this.request(`/api/spaces/${encodeURIComponent(spaceId)}`, {
      method: "PATCH",
      body: JSON.stringify(input),
    });
  }

  deleteSpace(spaceId: string): Promise<unknown> {
    return this.request(`/api/spaces/${encodeURIComponent(spaceId)}`, { method: "DELETE" });
  }

  // --- Space Dynamic Folder Contents (new `/contents` endpoint with automatic fallback to `1259d90`) ---
  async getSpaceContents(space: Space, notes: readonly NoteDocument[], canvases: readonly CanvasDocument[]): Promise<SpaceContentsView> {
    try {
      const res = await this.request<{
        mounts?: Array<{
          snapshotRef: string;
          name: string;
          duplicateNameOrdinal?: number | null;
          browseEndpoint: string;
        }>;
        mountsMeta?: { unavailableCount?: number };
      }>(`/api/spaces/${encodeURIComponent(space.id)}/contents`);

      return {
        source: "contents_api",
        mounts: (res.mounts ?? []).map((m) => ({
          snapshotRef: m.snapshotRef,
          name: m.name,
          duplicateNameOrdinal: m.duplicateNameOrdinal ?? null,
          browseEndpoint: m.browseEndpoint,
        })),
        unavailableMountCount: res.mountsMeta?.unavailableCount ?? 0,
        notes,
        canvases,
      };
    } catch (err) {
      if (!(err instanceof DaemonApiError && err.status === 404)) {
        // Non-404 errors (like no mounted folders) still fall back safely without blocking space browsing
      }
      const fallbackMounts: SpaceMountRootView[] = (space.mountedFolders ?? []).map((folderPath, idx) => {
        const clean = folderPath.replace(/\/+$/, "");
        const base = clean.split("/").pop() || `目录 ${idx + 1}`;
        return {
          snapshotRef: `local_${idx}`,
          name: base,
          duplicateNameOrdinal: null,
          browseEndpoint: null,
          fallbackPath: folderPath,
        };
      });
      return {
        source: "snapshot_fallback",
        mounts: fallbackMounts,
        unavailableMountCount: 0,
        notes,
        canvases,
      };
    }
  }

  async browseMountFolder(spaceId: string, mount: SpaceMountRootView, subpath?: string): Promise<SpaceMountEntryView[]> {
    if (mount.browseEndpoint) {
      const q = subpath ? `?path=${encodeURIComponent(subpath)}` : "";
      const res = await this.request<{ entries?: SpaceMountEntryView[] }>(`${mount.browseEndpoint}${q}`);
      return res.entries ?? [];
    }
    const targetPath = subpath ?? mount.fallbackPath;
    const q = targetPath ? `?path=${encodeURIComponent(targetPath)}` : "";
    const res = await this.request<{
      entries?: Array<{ name: string; path?: string; relativePath?: string; kind?: string; isDirectory?: boolean; sizeBytes?: number | null; size?: number }>;
    }>(`/api/spaces/${encodeURIComponent(spaceId)}/files/list${q}`);
    return (res.entries ?? []).map((e) => ({
      name: e.name,
      relativePath: e.relativePath ?? e.path ?? e.name,
      kind: e.kind === "directory" || e.isDirectory ? "directory" : "file",
      sizeBytes: e.sizeBytes ?? e.size ?? null,
    }));
  }

  readSpaceFile(spaceId: string, targetPath: string): Promise<ReadFileView> {
    return this.request<ReadFileView>(
      `/api/spaces/${encodeURIComponent(spaceId)}/files/read?path=${encodeURIComponent(targetPath)}`,
    );
  }

  // --- Space Activity (`GET /api/spaces/:id/activity` with graceful fallback) ---
  async getSpaceActivity(spaceId: string, notes: readonly NoteDocument[]): Promise<SpaceActivityViewModel> {
    try {
      const res = await this.request<{
        currentProgress?: {
          pendingApprovals?: Array<{ id: string; label: string; outcome?: string; actorKind?: string; updatedAtMs: number }>;
          unverifiedEffects?: Array<{ effectId: string; targetLabel: string; outcome?: string; updatedAtMs?: number }>;
        };
        recentEntries?: Array<{ id: string; summary?: string; label?: string; actorKind?: string; outcome?: string; occurredAtMs?: number; updatedAtMs?: number }>;
      }>(`/api/spaces/${encodeURIComponent(spaceId)}/activity`);

      return {
        source: "activity_api",
        pendingApprovals: (res.currentProgress?.pendingApprovals ?? []).map((p) => ({
          id: p.id,
          actorKind: p.actorKind === "assistant" ? "assistant" : "unknown",
          label: p.label,
          outcome: p.outcome === "approved_unverified" ? "approved_unverified" : "pending_approval",
          updatedAtMs: p.updatedAtMs,
          fiberId: p.id,
        })),
        unverifiedEffects: (res.currentProgress?.unverifiedEffects ?? []).map((u) => ({
          id: u.effectId,
          actorKind: "system",
          label: u.targetLabel,
          outcome: u.outcome === "approved_unverified" ? "approved_unverified" : "outcome_unknown",
          updatedAtMs: u.updatedAtMs ?? Date.now(),
        })),
        recentEntries: (res.recentEntries ?? []).map((e) => ({
          id: e.id,
          actorKind: e.actorKind === "human" || e.actorKind === "assistant" ? e.actorKind : "system",
          label: e.label ?? e.summary ?? "空间记录",
          outcome: "applied",
          updatedAtMs: e.occurredAtMs ?? e.updatedAtMs ?? Date.now(),
        })),
      };
    } catch {
      const recentEntries: SpaceActivityItemView[] = [...notes]
        .sort((a, b) => b.updatedAtMs - a.updatedAtMs)
        .slice(0, 6)
        .map((n) => {
          const lastBlock = n.blocks[n.blocks.length - 1];
          const isSilan = lastBlock?.author === "silan";
          return {
            id: `note_${n.id}_${n.revision}`,
            actorKind: isSilan ? "assistant" : "human",
            label: `${n.title}（第 ${n.revision} 版）`,
            detail: isSilan ? "最近一处由 Silan 补充，已保留你的手改" : "由你更新并保存于本机",
            outcome: "applied",
            updatedAtMs: n.updatedAtMs,
            targetNoteId: n.id,
          };
        });
      return {
        source: "snapshot_fallback",
        pendingApprovals: [],
        unverifiedEffects: [],
        recentEntries,
      };
    }
  }

  // --- Notes (Lossless!) ---
  listNotes(spaceId: string): Promise<{ notes: NoteDocument[] }> {
    return this.request(`/api/spaces/${encodeURIComponent(spaceId)}/notes`);
  }

  getNote(spaceId: string, noteId: string): Promise<{ note: NoteDocument }> {
    return this.request(`/api/spaces/${encodeURIComponent(spaceId)}/notes/${encodeURIComponent(noteId)}`);
  }

  createNote(
    spaceId: string,
    input: {
      title: string;
      pageKind?: "standard" | "daily" | "wiki";
      blocks?: Array<{ kind: string; headingLevel?: number | null; content: string }>;
      tags?: string[];
    },
  ): Promise<{ note: NoteDocument }> {
    return this.request(`/api/spaces/${encodeURIComponent(spaceId)}/notes`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  editNote(
    spaceId: string,
    noteId: string,
    input: {
      baseRevision: number;
      title?: string;
      tags?: string[];
      operations: readonly HttpNoteEditOp[];
    },
  ): Promise<{ note: NoteDocument }> {
    return this.request(`/api/spaces/${encodeURIComponent(spaceId)}/notes/${encodeURIComponent(noteId)}/edits`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  deleteNote(spaceId: string, noteId: string): Promise<unknown> {
    return this.request(`/api/spaces/${encodeURIComponent(spaceId)}/notes/${encodeURIComponent(noteId)}`, {
      method: "DELETE",
    });
  }

  // --- Canvases ---
  async listCanvases(spaceId: string): Promise<{ canvases: CanvasDocument[] }> {
    const res = await this.request<{
      canvases?: Array<
        Partial<CanvasDocument> & {
          readonly id: string;
          readonly spaceId: string;
          readonly title: string;
          readonly nodeCount?: number;
          readonly edgeCount?: number;
        }
      >;
    }>(`/api/spaces/${encodeURIComponent(spaceId)}/canvases`);
    return {
      canvases: (res.canvases ?? []).map((c) => ({
        ...c,
        nodes: Array.isArray(c.nodes) ? c.nodes : [],
        edges: Array.isArray(c.edges) ? c.edges : [],
      })) as CanvasDocument[],
    };
  }

  getCanvas(spaceId: string, canvasId: string): Promise<{ canvas: CanvasDocument }> {
    return this.request(`/api/spaces/${encodeURIComponent(spaceId)}/canvases/${encodeURIComponent(canvasId)}`);
  }

  createCanvas(
    spaceId: string,
    input: {
      title: string;
      kind?: "freeform" | "mindmap" | "evidence_board" | "comparison";
      nodes?: CanvasNode[];
      edges?: CanvasEdge[];
    },
  ): Promise<{ canvas: CanvasDocument }> {
    return this.request(`/api/spaces/${encodeURIComponent(spaceId)}/canvases`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  patchCanvas(
    spaceId: string,
    canvasId: string,
    input: {
      baseRevision: number;
      operations: readonly Record<string, unknown>[];
    },
  ): Promise<{ canvas: CanvasDocument; rebased?: boolean }> {
    return this.request(`/api/spaces/${encodeURIComponent(spaceId)}/canvases/${encodeURIComponent(canvasId)}`, {
      method: "PATCH",
      body: JSON.stringify(input),
    });
  }

  // --- Today & Commitments ---
  getTodayNote(date: string, ensure = false): Promise<{ note: NoteDocument | null; date: string }> {
    return this.request(`/api/today/note/${encodeURIComponent(date)}${ensure ? "?ensure=true" : ""}`);
  }

  saveTodayNote(
    date: string,
    input: {
      baseRevision?: number;
      title?: string;
      blocks?: Array<{ kind: string; content: string; headingLevel?: number | null }>;
    },
  ): Promise<{ note: NoteDocument }> {
    return this.request(`/api/today/note/${encodeURIComponent(date)}`, {
      method: "PUT",
      body: JSON.stringify(input),
    });
  }

  async listTodayWidgets(): Promise<TodayWidgetItem[]> {
    try {
      const res = await this.request<{ widgets?: TodayWidgetItem[] }>("/api/today/widgets");
      return (res.widgets ?? []).slice(0, 4);
    } catch {
      return [];
    }
  }

  listCommitments(): Promise<{ commitments: CommitmentItem[] }> {
    return this.request("/api/commitments");
  }

  createCommitment(input: {
    spaceId: string;
    title: string;
    direction: "owed_by_me" | "owed_to_me";
  }): Promise<{ commitment: CommitmentItem }> {
    return this.request(`/api/spaces/${encodeURIComponent(input.spaceId)}/commitments`, {
      method: "POST",
      body: JSON.stringify({ title: input.title, direction: input.direction }),
    });
  }

  patchCommitment(
    id: string,
    input: { status: "accepted" | "fulfilled" | "cancelled" },
  ): Promise<{ commitment: CommitmentItem }> {
    return this.request(`/api/commitments/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(input),
    });
  }

  // --- Runtime Turn (Real SSE `stream: true` + JSON fallback, canonical `prompt`, NEVER `userMessage`!) ---
  runTurn(input: {
    spaceId: string;
    conversationId?: string;
    prompt: string;
    thinkingEffort?: "off" | "low" | "medium" | "high";
    signal?: AbortSignal;
    onStreamEvent?: (ev: TurnStreamEvent) => void;
  }): Promise<TurnExecutionResult> {
    return executeRuntimeTurnStream({
      ...input,
      headers: this.headers(true),
      createError: (message, status, code, body) => new DaemonApiError(message, status, code, body),
    });
  }

  steerRun(spaceId: string, runId: string, message: string): Promise<unknown> {
    return this.request(`/api/spaces/${encodeURIComponent(spaceId)}/s2/runs/${encodeURIComponent(runId)}/steer`, {
      method: "POST",
      body: JSON.stringify({ message }),
    });
  }

  stopRun(spaceId: string, runId: string): Promise<unknown> {
    return this.request(`/api/spaces/${encodeURIComponent(spaceId)}/s2/runs/${encodeURIComponent(runId)}/stop`, {
      method: "POST",
      body: JSON.stringify({}),
    });
  }

  resumeFiber(spaceId: string, fiberId: string, input: { approved: boolean; note?: string }): Promise<Record<string, unknown>> {
    return this.request(`/api/spaces/${encodeURIComponent(spaceId)}/s2/fibers/${encodeURIComponent(fiberId)}/resume`, {
      method: "POST",
      body: JSON.stringify({
        decision: input.approved ? "approve" : "reject",
        ...(input.note ? { note: input.note } : {}),
      }),
    });
  }

  undoBatch(spaceId: string, batchId: string): Promise<unknown> {
    return this.request(`/api/spaces/${encodeURIComponent(spaceId)}/s2/batches/${encodeURIComponent(batchId)}/undo`, {
      method: "POST",
      body: JSON.stringify({}),
    });
  }

  // --- Search ---
  async globalSearch(query: string): Promise<GlobalSearchHit[]> {
    const q = query.trim();
    if (!q) return [];
    const res = await this.request<{ results?: GlobalSearchHit[]; items?: GlobalSearchHit[] }>(
      `/api/search?q=${encodeURIComponent(q)}`,
    );
    return res.results ?? res.items ?? [];
  }

  // --- Settings, Models, Vault & Privacy Devices ---
  getModelSettings(): Promise<{
    settings: RuntimeModelSettings;
    activeDefaultModel: { provider: string; modelId: string } | null;
  }> {
    return this.request("/api/settings/model");
  }

  saveModelSettings(settings: RuntimeModelSettings): Promise<unknown> {
    return this.request("/api/settings/model", {
      method: "PUT",
      body: JSON.stringify(settings),
    });
  }

  async getModelCatalog(): Promise<ModelCatalogEntry[]> {
    try {
      const res = await this.request<{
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
    } catch {
      return [];
    }
  }

  storeSecret(input: {
    name: string;
    value: string;
    spaceId?: string | null;
  }): Promise<unknown> {
    return this.request("/api/secrets", {
      method: "POST",
      body: JSON.stringify({
        name: input.name,
        kind: "api_key",
        value: input.value,
        spaceId: input.spaceId ?? null,
      }),
    });
  }

  async listSecrets(): Promise<Array<{ id: string; name: string; kind: string; revoked: boolean }>> {
    try {
      const res = await this.request<{
        secrets?: Array<{ id: string; name: string; kind: string; revoked: boolean }>;
      }>("/api/secrets?includeGlobal=true");
      return res.secrets ?? [];
    } catch {
      return [];
    }
  }

  async getPrivacyDevices(): Promise<PrivacyDeviceView[]> {
    try {
      const res = await this.request<{
        devices?: Array<{
          entryKey: string;
          sourceId: string;
          role: "ime_session" | "compute_node";
          label: string;
          authorizationStatus: "active" | "revoked" | "expired" | "inactive";
          connectivity?: { liveConnectionState?: "direct_ws_connected" | "not_connected" | "unobservable"; lastActivityAtMs?: number | null };
          visibleScope?: { spaces?: Array<{ spaceName: string }> };
          activeLeaseCount?: number | null;
        }>;
      }>("/api/privacy/devices");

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
      }));
    } catch {
      try {
        const res = await this.request<{
          nodes?: Array<{
            id: string;
            label?: string;
            name?: string;
            status?: string;
            connected?: boolean;
            lastHeartbeatAtMs?: number | null;
          }>;
        }>("/api/nodes");
        return (res.nodes ?? []).map((n) => ({
          entryKey: `compute_node:${n.id}`,
          sourceId: n.id,
          role: "compute_node",
          label: n.label ?? n.name ?? n.id,
          authorizationStatus: n.status === "revoked" ? "revoked" : n.status === "active" ? "active" : "inactive",
          liveConnectionState: n.connected === true ? "direct_ws_connected" : "not_connected",
          visibleSpaceNames: [],
          activeLeaseCount: 0,
          lastActivityAtMs: n.lastHeartbeatAtMs ?? null,
        }));
      } catch {
        return [];
      }
    }
  }

  revokePrivacyDevice(device: PrivacyDeviceView): Promise<unknown> {
    if (device.role === "compute_node") {
      return this.request(`/api/nodes/${encodeURIComponent(device.sourceId)}/revoke`, {
        method: "POST",
        body: JSON.stringify({}),
      });
    }
    return this.request(`/api/privacy/devices/${encodeURIComponent(device.sourceId)}/revoke`, {
      method: "POST",
      body: JSON.stringify({}),
    });
  }

  // --- Bots (First-Class Collaborators) ---
  async listBots(): Promise<BotItem[]> {
    try {
      const res = await this.request<{ bots?: BotItem[] }>("/api/bots");
      return (res.bots ?? []).filter((b) => b.lifecycleState !== "archived");
    } catch {
      return [];
    }
  }

  createBot(input: {
    name: string;
    handle?: string;
    description?: string;
    personaPrompt: string;
    defaultHarness?: string;
  }): Promise<{ bot: BotItem }> {
    return this.request("/api/bots", {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  // --- Knowledge Base (Personal Wiki, Clipper, Memory) ---
  async listWikiPages(spaceId?: string): Promise<WikiPageItem[]> {
    try {
      const q = spaceId ? `?spaceId=${encodeURIComponent(spaceId)}` : "";
      const res = await this.request<{ pages?: WikiPageItem[] }>(`/api/wiki/pages${q}`);
      return res.pages ?? [];
    } catch {
      return [];
    }
  }

  async listMemories(spaceId?: string): Promise<MemoryItemView[]> {
    try {
      const q = spaceId ? `?spaceId=${encodeURIComponent(spaceId)}` : "";
      const res = await this.request<{
        memories?: Array<{
          id: string;
          content?: string;
          text?: string;
          summary?: string;
          scope?: string;
          spaceId?: string | null;
          createdAtMs?: number;
        }>;
      }>(`/api/memory${q}`);
      return (res.memories ?? []).map((m) => ({
        id: m.id,
        content: m.content ?? m.text ?? m.summary ?? "",
        scope: m.scope,
        spaceId: m.spaceId ?? null,
        createdAtMs: m.createdAtMs,
      }));
    } catch {
      return [];
    }
  }

  deleteMemory(id: string): Promise<unknown> {
    return this.request(`/api/memory/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
  }

  clipUrl(input: { url: string; spaceId: string; title?: string }): Promise<unknown> {
    return this.request("/api/clipper", {
      method: "POST",
      body: JSON.stringify(input),
    });
  }
}

export const silanApi = new SilanDaemonClient();
