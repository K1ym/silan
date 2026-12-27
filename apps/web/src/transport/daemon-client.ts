import {
  ApiConflictErrorSchema,
  CompartmentShreddedErrorSchema,
  DetachedRunStatusViewSchema,
  S2RunStopResponseSchema,
  type ApiConflictError,
  type BatchCoEditManifest,
  type CompartmentShreddedError,
  type ConversationTurnsResponse,
  type DaemonEvent,
  type DetachedRunStatusView,
  type FetchGatewayModelsInput,
  type FetchGatewayModelsResult,
  type NoteDocument,
  type RotateSecretInput,
  type RuntimeModelSettings,
  type S2ResumeResponse,
  type S2RunStopResponse,
  type SecretMetadata,
  type Space,
  type SpaceSnapshotResponse,
  type StoreSecretInput,
  type WorkspaceBootstrapResponse,
  type WorkspaceConversationSummary,
  type WorkspaceGrantListResponse,
} from "@silan/contracts";
import { consumeSseStream } from "./sse-parser.ts";
import {
  DaemonApiError,
  type AuthSessionResponse,
  type DaemonClientOptions,
  type DaemonHealthResponse,
  type FiberResumeRequestInput,
  type NoteEditOperationInput,
  type PrivacyAuditResponse,
  type RuntimeTurnJsonResult,
  type RuntimeTurnRequestInput,
  type SharedSpacesListResponse,
  type SpaceFileReadResponse,
  type SpaceFilesListResponse,
  type SseEventMessage,
  type StageS2BatchRequestInput,
  type SuspendedFiberDetail,
  type WsTicketResponse,
} from "./types.ts";

function normalizeBaseUrl(raw?: string): string {
  if (!raw) return "";
  return raw.replace(/\/+$/, "");
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function tryParseConflict409(body: unknown): ApiConflictError | null {
  if (!isRecord(body)) return null;
  const direct = ApiConflictErrorSchema.safeParse(body);
  if (direct.success) return direct.data;

  // Normalize partial 409 payloads emitted by notes/s2 routes when `code` is present.
  if (typeof body.code === "string") {
    const normalized = ApiConflictErrorSchema.safeParse({
      ...body,
      error: typeof body.error === "string" && body.error.trim() ? body.error : body.code,
    });
    if (normalized.success) return normalized.data;
  }
  return null;
}

function tryParseShredded410(body: unknown): CompartmentShreddedError | null {
  if (!isRecord(body)) return null;
  const direct = CompartmentShreddedErrorSchema.safeParse(body);
  if (direct.success) return direct.data;
  if (typeof body.error === "string" && body.error.includes("CompartmentShredded")) {
    const normalized = CompartmentShreddedErrorSchema.safeParse({
      code: "compartment_shredded",
      error: body.error,
      ...(typeof body.compartmentId === "string" ? { compartmentId: body.compartmentId } : {}),
      ...(typeof body.shreddedSpaceId === "string" ? { shreddedSpaceId: body.shreddedSpaceId } : {}),
      ...(typeof body.snapshotCursor === "number" ? { snapshotCursor: body.snapshotCursor } : {}),
    });
    if (normalized.success) return normalized.data;
  }
  return null;
}

/**
 * Strongly typed browser-pure HTTP client for the BE-W1 Silan Daemon API.
 * Supports same-origin HttpOnly cookie sessions (`credentials: "include"`) and explicit bearer tokens.
 */
export class SilanDaemonClient {
  private readonly baseUrl: string;
  private readonly getAuthToken?: () => string | null;
  private readonly fetchImpl: typeof fetch;

  constructor(options: DaemonClientOptions = {}) {
    this.baseUrl = normalizeBaseUrl(options.baseUrl);
    this.getAuthToken = options.getAuthToken;
    this.fetchImpl = options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
  }

  getBaseUrl(): string {
    return this.baseUrl;
  }

  private buildUrl(pathname: string, query?: Record<string, string | number | boolean | undefined | null>): string {
    const cleanPath = pathname.startsWith("/") ? pathname : `/${pathname}`;
    const qs = new URLSearchParams();
    if (query) {
      for (const [k, v] of Object.entries(query)) {
        if (v !== undefined && v !== null && v !== "") {
          qs.set(k, String(v));
        }
      }
    }
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return `${this.baseUrl}${cleanPath}${suffix}`;
  }

  private buildHeaders(hasJsonBody: boolean, acceptSse = false): Headers {
    const headers = new Headers();
    if (hasJsonBody) headers.set("Content-Type", "application/json");
    if (acceptSse) headers.set("Accept", "text/event-stream");
    const token = this.getAuthToken?.();
    if (token && token.trim().length > 0) {
      headers.set("Authorization", `Bearer ${token.trim()}`);
    }
    return headers;
  }

  private async requestJsonWithStatus<T>(
    method: string,
    pathname: string,
    opts?: {
      query?: Record<string, string | number | boolean | undefined | null>;
      body?: unknown;
      signal?: AbortSignal;
    },
  ): Promise<{ status: number; data: T }> {
    const hasBody = opts?.body !== undefined;
    const res = await this.fetchImpl(this.buildUrl(pathname, opts?.query), {
      method,
      headers: this.buildHeaders(hasBody, false),
      credentials: "include",
      body: hasBody ? JSON.stringify(opts.body) : undefined,
      signal: opts?.signal,
    });

    const text = await res.text();
    let parsed: unknown = null;
    if (text.trim().length > 0) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = { error: text };
      }
    }

    if (!res.ok) {
      const conflict409 = res.status === 409 ? tryParseConflict409(parsed) : null;
      const shredded410 = res.status === 410 ? tryParseShredded410(parsed) : null;
      const errMsg =
        (isRecord(parsed) && typeof parsed.error === "string" && parsed.error) ||
        (isRecord(parsed) && typeof parsed.message === "string" && parsed.message) ||
        `HTTP ${res.status}`;
      const code =
        conflict409?.code ??
        shredded410?.code ??
        (isRecord(parsed) && typeof parsed.code === "string" ? parsed.code : null);
      throw new DaemonApiError({
        message: errMsg,
        status: res.status,
        code,
        conflict409,
        shredded410,
        body: parsed,
      });
    }

    return { status: res.status, data: parsed as T };
  }

  private async requestJson<T>(
    method: string,
    pathname: string,
    opts?: {
      query?: Record<string, string | number | boolean | undefined | null>;
      body?: unknown;
      signal?: AbortSignal;
    },
  ): Promise<T> {
    const { data } = await this.requestJsonWithStatus<T>(method, pathname, opts);
    return data;
  }

  /** Public authenticated JSON transport helper shared by modular feature clients (FE-W3a+). */
  sendJson<T>(
    method: string,
    pathname: string,
    opts?: {
      query?: Record<string, string | number | boolean | undefined | null>;
      body?: unknown;
      signal?: AbortSignal;
    },
  ): Promise<T> {
    return this.requestJson<T>(method, pathname, opts);
  }

  // --- Health & Auth ---

  getHealth(signal?: AbortSignal): Promise<DaemonHealthResponse> {
    return this.requestJson<DaemonHealthResponse>("GET", "/health", { signal });
  }

  getAuthSession(signal?: AbortSignal): Promise<AuthSessionResponse> {
    return this.requestJson<AuthSessionResponse>("GET", "/api/auth/session", { signal });
  }

  loginSession(token: string, signal?: AbortSignal): Promise<AuthSessionResponse> {
    return this.requestJson<AuthSessionResponse>("POST", "/api/auth/session", {
      body: { token },
      signal,
    });
  }

  logoutSession(signal?: AbortSignal): Promise<{ authenticated: false }> {
    return this.requestJson<{ authenticated: false }>("DELETE", "/api/auth/session", { signal });
  }

  issueWsTicket(signal?: AbortSignal): Promise<WsTicketResponse> {
    return this.requestJson<WsTicketResponse>("POST", "/api/ws/ticket", { signal });
  }

  // --- Bootstrap, Spaces & Events ---

  getWorkspaceBootstrap(params?: {
    activeSpaceId?: string;
    includeArchived?: boolean;
    includeFiles?: boolean;
    signal?: AbortSignal;
  }): Promise<WorkspaceBootstrapResponse> {
    return this.requestJson<WorkspaceBootstrapResponse>("GET", "/api/workspace/bootstrap", {
      query: {
        activeSpaceId: params?.activeSpaceId,
        includeArchived: params?.includeArchived ? "true" : undefined,
        includeFiles: params?.includeFiles ? "true" : undefined,
      },
      signal: params?.signal,
    });
  }

  getSpaceSnapshot(
    spaceId: string,
    params?: { includeArchived?: boolean; includeFiles?: boolean; signal?: AbortSignal },
  ): Promise<SpaceSnapshotResponse> {
    return this.requestJson<SpaceSnapshotResponse>("GET", `/api/spaces/${encodeURIComponent(spaceId)}/snapshot`, {
      query: {
        includeArchived: params?.includeArchived ? "true" : undefined,
        includeFiles: params?.includeFiles === false ? "false" : "true",
      },
      signal: params?.signal,
    });
  }

  listSpaces(includeArchived = false, signal?: AbortSignal): Promise<{ spaces: Space[] }> {
    return this.requestJson<{ spaces: Space[] }>("GET", "/api/spaces", {
      query: { includeArchived: includeArchived ? "true" : undefined },
      signal,
    });
  }

  createSpace(
    input: { id?: string; name: string; description?: string; mountedFolders?: string[]; tags?: string[] },
    signal?: AbortSignal,
  ): Promise<{ space: Space }> {
    return this.requestJson<{ space: Space }>("POST", "/api/spaces", { body: input, signal });
  }

  archiveSpace(spaceId: string, signal?: AbortSignal): Promise<{ space: Space }> {
    return this.requestJson<{ space: Space }>("POST", `/api/spaces/${encodeURIComponent(spaceId)}/archive`, {
      body: {},
      signal,
    });
  }

  deleteSpaceAndShred(spaceId: string, signal?: AbortSignal): Promise<{ deleted: true; space: Space }> {
    return this.requestJson<{ deleted: true; space: Space }>("DELETE", `/api/spaces/${encodeURIComponent(spaceId)}`, {
      signal,
    });
  }

  getEventsAfter(
    afterCursor: number,
    limit = 100,
    signal?: AbortSignal,
  ): Promise<{ events: DaemonEvent[]; hasMore: boolean; latestCursor: number }> {
    return this.requestJson("GET", "/api/events", {
      query: { afterCursor, limit },
      signal,
    });
  }

  // --- Conversations & Turns ---

  listSpaceConversations(
    spaceId: string,
    signal?: AbortSignal,
  ): Promise<{ spaceId: string; conversations: WorkspaceConversationSummary[] }> {
    return this.requestJson("GET", `/api/spaces/${encodeURIComponent(spaceId)}/conversations`, { signal });
  }

  getSpaceTurns(
    spaceId: string,
    params?: {
      conversationId?: string;
      limit?: number;
      beforeMs?: number;
      includeRunStatus?: boolean;
      includeRecovery?: boolean;
      signal?: AbortSignal;
    },
  ): Promise<ConversationTurnsResponse> {
    return this.requestJson<ConversationTurnsResponse>("GET", `/api/spaces/${encodeURIComponent(spaceId)}/turns`, {
      query: {
        conversationId: params?.conversationId,
        limit: params?.limit,
        beforeMs: params?.beforeMs,
        includeRunStatus: params?.includeRunStatus !== false ? "1" : undefined,
        includeRecovery: params?.includeRecovery ? "1" : undefined,
      },
      signal: params?.signal,
    });
  }

  // --- Runtime Turn & S2 Runs / Resume / Stop / Undo ---

  async runTurnJson(input: RuntimeTurnRequestInput, signal?: AbortSignal): Promise<RuntimeTurnJsonResult> {
    const { status, data } = await this.requestJsonWithStatus<Record<string, unknown>>("POST", "/api/runtime/turn", {
      body: { ...input, stream: false },
      signal,
    });
    return { status, body: data };
  }

  async runTurnStream(
    input: RuntimeTurnRequestInput,
    onEvent: (msg: SseEventMessage) => void,
    signal?: AbortSignal,
  ): Promise<{ contentType: string; jsonFallback?: Record<string, unknown> }> {
    const res = await this.fetchImpl(this.buildUrl("/api/runtime/turn"), {
      method: "POST",
      headers: this.buildHeaders(true, true),
      credentials: "include",
      body: JSON.stringify({ ...input, stream: true }),
      signal,
    });

    const contentType = res.headers.get("content-type") ?? "";
    if (!res.ok) {
      const text = await res.text();
      let parsed: unknown = null;
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = { error: text };
      }
      throw new DaemonApiError({
        message: isRecord(parsed) && typeof parsed.error === "string" ? parsed.error : `HTTP ${res.status}`,
        status: res.status,
        conflict409: res.status === 409 ? tryParseConflict409(parsed) : null,
        shredded410: res.status === 410 ? tryParseShredded410(parsed) : null,
        body: parsed,
      });
    }

    if (contentType.includes("text/event-stream") && res.body) {
      await consumeSseStream(res.body, onEvent, signal);
      return { contentType };
    }
    const jsonFallback = (await res.json()) as Record<string, unknown>;
    return { contentType, jsonFallback };
  }

  async getS2RunStatus(spaceId: string, runId: string, signal?: AbortSignal): Promise<DetachedRunStatusView> {
    const raw = await this.requestJson<unknown>(
      "GET",
      `/api/spaces/${encodeURIComponent(spaceId)}/s2/runs/${encodeURIComponent(runId)}`,
      { signal },
    );
    return DetachedRunStatusViewSchema.parse(raw);
  }

  async stopS2Run(spaceId: string, runId: string, signal?: AbortSignal): Promise<S2RunStopResponse> {
    const raw = await this.requestJson<unknown>(
      "POST",
      `/api/spaces/${encodeURIComponent(spaceId)}/s2/runs/${encodeURIComponent(runId)}/stop`,
      { body: {}, signal },
    );
    return S2RunStopResponseSchema.parse(raw);
  }

  getS2Fiber(spaceId: string, fiberId: string, signal?: AbortSignal): Promise<{ fiber: SuspendedFiberDetail }> {
    return this.requestJson(
      "GET",
      `/api/spaces/${encodeURIComponent(spaceId)}/s2/fibers/${encodeURIComponent(fiberId)}`,
      { signal },
    );
  }

  resumeS2Fiber(
    spaceId: string,
    fiberId: string,
    input: FiberResumeRequestInput,
    signal?: AbortSignal,
  ): Promise<S2ResumeResponse> {
    return this.requestJson<S2ResumeResponse>(
      "POST",
      `/api/spaces/${encodeURIComponent(spaceId)}/s2/fibers/${encodeURIComponent(fiberId)}/resume`,
      { body: { ...input, stream: false }, signal },
    );
  }

  listS2Batches(spaceId: string, signal?: AbortSignal): Promise<{ batches: readonly BatchCoEditManifest[] }> {
    return this.requestJson("GET", `/api/spaces/${encodeURIComponent(spaceId)}/s2/batches`, { signal });
  }

  stageS2Batch(
    spaceId: string,
    input: StageS2BatchRequestInput,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    return this.requestJson("POST", `/api/spaces/${encodeURIComponent(spaceId)}/s2/batches`, {
      body: input,
      signal,
    });
  }

  undoS2Batch(spaceId: string, batchId: string, signal?: AbortSignal): Promise<Record<string, unknown>> {
    return this.requestJson(
      "POST",
      `/api/spaces/${encodeURIComponent(spaceId)}/s2/batches/${encodeURIComponent(batchId)}/undo`,
      { body: {}, signal },
    );
  }

  // --- Notes (Dynamic Notes + 409 revision_conflict) ---

  listNotes(spaceId: string, signal?: AbortSignal): Promise<{ notes: NoteDocument[] }> {
    return this.requestJson("GET", `/api/spaces/${encodeURIComponent(spaceId)}/notes`, { signal });
  }

  getNote(spaceId: string, noteId: string, signal?: AbortSignal): Promise<{ note: NoteDocument }> {
    return this.requestJson(
      "GET",
      `/api/spaces/${encodeURIComponent(spaceId)}/notes/${encodeURIComponent(noteId)}`,
      { signal },
    );
  }

  createNote(
    spaceId: string,
    input: {
      id?: string;
      title: string;
      markdown?: string;
      blocks?: ReadonlyArray<{
        id?: string;
        kind: NoteEditOperationInput["kind"];
        headingLevel?: number | null;
        content: string;
      }>;
      tags?: string[];
    },
    signal?: AbortSignal,
  ): Promise<{ note: NoteDocument }> {
    return this.requestJson("POST", `/api/spaces/${encodeURIComponent(spaceId)}/notes`, {
      body: input,
      signal,
    });
  }

  editNote(
    spaceId: string,
    noteId: string,
    input: {
      baseRevision: number;
      title?: string;
      tags?: string[];
      operations: readonly NoteEditOperationInput[];
    },
    signal?: AbortSignal,
  ): Promise<{ note: NoteDocument }> {
    return this.requestJson(
      "POST",
      `/api/spaces/${encodeURIComponent(spaceId)}/notes/${encodeURIComponent(noteId)}/edits`,
      { body: input, signal },
    );
  }

  // --- Workspace Grants ---

  listGrants(
    spaceId: string,
    params?: { status?: "active" | "revoked" | "expired"; activeOnly?: boolean; signal?: AbortSignal },
  ): Promise<WorkspaceGrantListResponse> {
    return this.requestJson<WorkspaceGrantListResponse>("GET", `/api/spaces/${encodeURIComponent(spaceId)}/grants`, {
      query: {
        status: params?.status,
        activeOnly: params?.activeOnly ? "1" : undefined,
      },
      signal: params?.signal,
    });
  }

  revokeGrant(
    spaceId: string,
    grantId: string,
    reason?: string,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    return this.requestJson(
      "POST",
      `/api/spaces/${encodeURIComponent(spaceId)}/grants/${encodeURIComponent(grantId)}/revoke`,
      { body: reason ? { reason } : {}, signal },
    );
  }

  // --- Files ---

  listFiles(spaceId: string, dirPath?: string, signal?: AbortSignal): Promise<SpaceFilesListResponse> {
    return this.requestJson<SpaceFilesListResponse>("GET", `/api/spaces/${encodeURIComponent(spaceId)}/files/list`, {
      query: { path: dirPath },
      signal,
    });
  }

  readFile(spaceId: string, filePath: string, signal?: AbortSignal): Promise<SpaceFileReadResponse> {
    return this.requestJson<SpaceFileReadResponse>("GET", `/api/spaces/${encodeURIComponent(spaceId)}/files/read`, {
      query: { path: filePath },
      signal,
    });
  }

  // --- Browser ---

  createBrowserSession(
    spaceId: string,
    viewport?: { width: number; height: number },
    signal?: AbortSignal,
  ): Promise<{ session: { sessionId: string; status?: string } }> {
    return this.requestJson("POST", `/api/spaces/${encodeURIComponent(spaceId)}/browser/session`, {
      body: { localAllowlist: [], ...(viewport ? { viewport } : {}) },
      signal,
    });
  }

  closeBrowserSession(spaceId: string, sessionId: string, signal?: AbortSignal): Promise<{ closed: boolean }> {
    return this.requestJson(
      "DELETE",
      `/api/spaces/${encodeURIComponent(spaceId)}/browser/session/${encodeURIComponent(sessionId)}`,
      { signal },
    );
  }

  // --- Shared Spaces ---

  listSharedSpaces(signal?: AbortSignal): Promise<SharedSpacesListResponse> {
    return this.requestJson<SharedSpacesListResponse>("GET", "/api/shared-spaces", { signal });
  }

  // --- Sovereignty, Privacy, Devices & Settings ---

  getPrivacyAudit(limit = 50, signal?: AbortSignal): Promise<PrivacyAuditResponse> {
    return this.requestJson<PrivacyAuditResponse>("GET", "/api/privacy/audit", {
      query: { limit },
      signal,
    });
  }

  revokeDevice(
    deviceId: string,
    opts?: { shredCompartment?: boolean; bumpGlobalKernelEpoch?: boolean },
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    return this.requestJson("POST", `/api/privacy/devices/${encodeURIComponent(deviceId)}/revoke`, {
      body: opts ?? {},
      signal,
    });
  }

  shredCompartment(compartmentId: string, signal?: AbortSignal): Promise<Record<string, unknown>> {
    return this.requestJson("POST", `/api/compartments/${encodeURIComponent(compartmentId)}/shred`, {
      body: {},
      signal,
    });
  }

  getModelSettings(
    signal?: AbortSignal,
  ): Promise<{ settings: RuntimeModelSettings; activeDefaultModel: { provider: string; modelId: string } | null }> {
    return this.requestJson("GET", "/api/settings/model", { signal });
  }

  updateModelSettings(
    settings: RuntimeModelSettings,
    signal?: AbortSignal,
  ): Promise<{ settings: RuntimeModelSettings; activeDefaultModel: { provider: string; modelId: string } | null }> {
    return this.requestJson("PUT", "/api/settings/model", { body: settings, signal });
  }

  fetchGatewayModels(
    input: FetchGatewayModelsInput,
    signal?: AbortSignal,
  ): Promise<FetchGatewayModelsResult> {
    return this.requestJson("POST", "/api/settings/model/fetch-models", { body: input, signal });
  }

  listSecrets(
    opts?: { spaceId?: string | null; includeGlobal?: boolean; includeRevoked?: boolean },
    signal?: AbortSignal,
  ): Promise<{ secrets: SecretMetadata[] }> {
    const query: Record<string, string | boolean | undefined> = {
      ...(opts?.spaceId !== undefined ? { spaceId: opts.spaceId ?? "" } : {}),
      ...(opts?.includeGlobal !== undefined ? { includeGlobal: opts.includeGlobal } : {}),
      ...(opts?.includeRevoked !== undefined ? { includeRevoked: opts.includeRevoked } : {}),
    };
    return this.requestJson("GET", "/api/secrets", { query, signal });
  }

  storeSecret(
    input: StoreSecretInput,
    signal?: AbortSignal,
  ): Promise<{ secret: SecretMetadata }> {
    return this.requestJson("POST", "/api/secrets", { body: input, signal });
  }

  rotateSecret(
    secretId: string,
    input: RotateSecretInput,
    signal?: AbortSignal,
  ): Promise<{ secret: SecretMetadata }> {
    return this.requestJson("POST", `/api/secrets/${encodeURIComponent(secretId)}/rotate`, {
      body: input,
      signal,
    });
  }
}
