import type {
  ConversationTurnsResponse,
  DailyCalendarMonthSummary,
  DailySnapshot,
  EvaluateSurfaceBindingResult,
  MarginNote,
  NoteBlockKind,
  NoteDocument,
  PersonalSoftwareArtifactLayers,
  PersonalSoftwareHistoricalRecord,
  PersonalSoftwareParamMap,
  PinTodayWidgetBody,
  PreviewSurfaceRuleEvolutionBody,
  RECOMMENDED_MAX_TODAY_WIDGETS,
  ResolveSurfaceRuleEvolutionBody,
  ResolveSurfaceRuleEvolutionResult,
  SavePersonalAppRecordBody,
  SurfaceDataBinding,
  SurfaceRuleEvolutionPreview,
  SurfaceSpecV1,
  TodayPinnedWidget,
  TodayWidgetListResponse,
  UpdateTodayWidgetBody,
  WorkspaceConversationSummary,
} from "@silan/contracts";
import { SilanApiError, buildQueryString, fetchJson } from "./http.ts";

// ============================================================================
// Typed Client for Space Conversations, Today Calendar/Widgets, Margin Notes
// & Personal Software SurfaceSpecV1 (100% Real Daemon Routes, Zero Mock Data)
// ============================================================================

const FORBIDDEN_AUTHORSHIP_KEYS = new Set([
  "author",
  "actorId",
  "attribution",
  "pinnedByActorId",
  "compartmentId",
  "sourceCompartmentId",
  "nodeRevision",
  "edgeRevision",
]);

function stripForbiddenKeys<T extends Record<string, unknown>>(obj: T): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (FORBIDDEN_AUTHORSHIP_KEYS.has(key)) continue;
    if (value !== undefined) clean[key] = value;
  }
  return clean;
}

export interface SpaceConversationsResponse {
  readonly spaceId: string;
  readonly conversations: WorkspaceConversationSummary[];
}

export interface ListSpaceTurnsOptions {
  readonly conversationId?: string;
  readonly includeRecovery?: boolean;
  readonly includeRunStatus?: boolean;
  readonly limit?: number;
  readonly beforeMs?: number;
}

export interface DeleteSpaceConversationResponse {
  readonly deleted: true;
  readonly spaceId: string;
  readonly conversationId: string;
  readonly deletedTurns: number;
}

export interface UpsertTodayNoteBlockDraft {
  readonly id?: string;
  readonly kind: NoteBlockKind;
  readonly headingLevel?: number | null;
  readonly content: string;
  readonly sourceRef?: string;
}

export interface UpsertTodayNoteInput {
  readonly baseRevision?: number;
  readonly title?: string;
  readonly markdown?: string;
  readonly blocks?: readonly UpsertTodayNoteBlockDraft[];
  readonly tags?: readonly string[];
}

export interface CreateTodayWidgetResponse {
  readonly widget: TodayPinnedWidget;
  readonly totalPinned: number;
  readonly recommendedMaxWidgets: typeof RECOMMENDED_MAX_TODAY_WIDGETS;
  readonly exceedsRecommendedCap: boolean;
  readonly softCapHint: string | null;
}

export interface UpdateTodayWidgetResponse {
  readonly widget: TodayPinnedWidget;
}

export interface DeleteTodayWidgetResponse {
  readonly deleted: true;
  readonly widgetId: string;
}

export interface ListMarginNotesOptions {
  readonly spaceId?: string;
  readonly noteId?: string;
  readonly sectionId?: string;
  readonly blockId?: string;
  readonly includeClosed?: boolean;
}

export interface SurfaceValidationIssue {
  readonly path: string;
  readonly code: string;
  readonly message: string;
}

export type ValidateSurfaceSpecResponse =
  | {
      readonly valid: true;
      readonly spec: SurfaceSpecV1;
      readonly markdown: string;
    }
  | {
      readonly valid: false;
      readonly error: string;
      readonly issues: readonly SurfaceValidationIssue[];
    };

export interface EvaluateSurfaceBindingResponse {
  readonly evaluation: EvaluateSurfaceBindingResult;
}

export interface CanvasNodeRecordsResponse {
  readonly layers: PersonalSoftwareArtifactLayers;
  readonly records: PersonalSoftwareHistoricalRecord[];
  readonly ruleVersion: number;
  readonly manualOverrides: PersonalSoftwareParamMap;
}

export interface AppendCanvasNodeRecordResponse {
  readonly record: PersonalSoftwareHistoricalRecord;
}

export interface PreviewNodeRuleEvolutionResponse {
  readonly preview: SurfaceRuleEvolutionPreview;
}

export interface ResolveNodeRuleEvolutionResponse {
  readonly result: ResolveSurfaceRuleEvolutionResult;
}

// --- Space Conversations ---

export function listSpaceConversations(spaceId: string): Promise<SpaceConversationsResponse> {
  return fetchJson<SpaceConversationsResponse>(
    `/api/spaces/${encodeURIComponent(spaceId)}/conversations`,
  );
}

export function listSpaceTurns(
  spaceId: string,
  opts?: ListSpaceTurnsOptions,
): Promise<ConversationTurnsResponse> {
  const qs = buildQueryString({
    conversationId: opts?.conversationId,
    includeRecovery: opts?.includeRecovery ? "1" : undefined,
    includeRunStatus: opts?.includeRunStatus ? "1" : undefined,
    limit: opts?.limit,
    beforeMs: opts?.beforeMs,
  });
  return fetchJson<ConversationTurnsResponse>(
    `/api/spaces/${encodeURIComponent(spaceId)}/turns${qs}`,
  );
}

export function deleteSpaceConversation(
  spaceId: string,
  convId: string,
): Promise<DeleteSpaceConversationResponse> {
  return fetchJson<DeleteSpaceConversationResponse>(
    `/api/spaces/${encodeURIComponent(spaceId)}/conversations/${encodeURIComponent(convId)}`,
    { method: "DELETE" },
  );
}

// --- Today Calendar & Daily Note ---

export function getTodayCalendar(
  month?: string,
  opts?: { readonly includeArchived?: boolean },
): Promise<DailyCalendarMonthSummary> {
  const qs = buildQueryString({
    month,
    includeArchived: opts?.includeArchived ? "true" : undefined,
  });
  return fetchJson<DailyCalendarMonthSummary>(`/api/today/calendar${qs}`);
}

export function getTodayNoteByDate(
  date: string,
  opts?: { readonly ensure?: boolean },
): Promise<DailySnapshot> {
  const qs = buildQueryString({
    ensure: opts?.ensure ? "true" : undefined,
  });
  return fetchJson<DailySnapshot>(`/api/today/note/${encodeURIComponent(date)}${qs}`);
}

export function upsertTodayNoteByDate(
  date: string,
  body: UpsertTodayNoteInput,
): Promise<{ readonly note: NoteDocument }> {
  const payload = stripForbiddenKeys({
    baseRevision: body.baseRevision,
    title: body.title,
    markdown: body.markdown,
    blocks: body.blocks?.map((b) =>
      stripForbiddenKeys({
        id: b.id,
        kind: b.kind,
        headingLevel: b.headingLevel,
        content: b.content,
        sourceRef: b.sourceRef,
      }),
    ),
    tags: body.tags,
  });
  return fetchJson<{ readonly note: NoteDocument }>(
    `/api/today/note/${encodeURIComponent(date)}`,
    {
      method: "PUT",
      body: JSON.stringify(payload),
    },
  );
}

// --- Today Persisted Widgets ---

export function listTodayWidgets(): Promise<TodayWidgetListResponse> {
  return fetchJson<TodayWidgetListResponse>("/api/today/widgets");
}

export function createTodayWidget(
  body: PinTodayWidgetBody,
): Promise<CreateTodayWidgetResponse> {
  const payload = stripForbiddenKeys(body as unknown as Record<string, unknown>);
  return fetchJson<CreateTodayWidgetResponse>("/api/today/widgets", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function updateTodayWidget(
  widgetId: string,
  body: UpdateTodayWidgetBody,
): Promise<UpdateTodayWidgetResponse> {
  const payload = stripForbiddenKeys(body as unknown as Record<string, unknown>);
  return fetchJson<UpdateTodayWidgetResponse>(
    `/api/today/widgets/${encodeURIComponent(widgetId)}`,
    {
      method: "PATCH",
      body: JSON.stringify(payload),
    },
  );
}

export function deleteTodayWidget(widgetId: string): Promise<DeleteTodayWidgetResponse> {
  return fetchJson<DeleteTodayWidgetResponse>(
    `/api/today/widgets/${encodeURIComponent(widgetId)}`,
    { method: "DELETE" },
  );
}

// --- Quiet Margin Notes ---

export function listMarginNotes(
  opts?: ListMarginNotesOptions,
): Promise<{ readonly marginNotes: MarginNote[] }> {
  const qs = buildQueryString({
    spaceId: opts?.spaceId,
    noteId: opts?.noteId,
    sectionId: opts?.sectionId,
    blockId: opts?.blockId,
    includeClosed: opts?.includeClosed ? "true" : undefined,
  });
  return fetchJson<{ readonly marginNotes: MarginNote[] }>(`/api/margin-notes${qs}`);
}

// --- Personal Software SurfaceSpecV1, Bindings, Records & Rule Evolution ---

export async function validateSurfaceSpec(spec: unknown): Promise<ValidateSurfaceSpecResponse> {
  try {
    return await fetchJson<{ readonly valid: true; readonly spec: SurfaceSpecV1; readonly markdown: string }>(
      "/api/surfaces/validate",
      {
        method: "POST",
        body: JSON.stringify(spec),
      },
    );
  } catch (err) {
    if (
      err instanceof SilanApiError &&
      err.status === 400 &&
      err.body &&
      typeof err.body === "object"
    ) {
      const rec = err.body as Record<string, unknown>;
      if (rec.valid === false) {
        return {
          valid: false,
          error: typeof rec.error === "string" ? rec.error : err.message,
          issues: Array.isArray(rec.issues) ? (rec.issues as SurfaceValidationIssue[]) : [],
        };
      }
    }
    throw err;
  }
}

export function evaluateSurfaceBinding(
  spaceId: string,
  binding: SurfaceDataBinding,
): Promise<EvaluateSurfaceBindingResponse> {
  return fetchJson<EvaluateSurfaceBindingResponse>(
    `/api/spaces/${encodeURIComponent(spaceId)}/surfaces/evaluate-binding`,
    {
      method: "POST",
      body: JSON.stringify({ binding }),
    },
  );
}

export function listCanvasNodeRecords(
  spaceId: string,
  canvasId: string,
  nodeId: string,
): Promise<CanvasNodeRecordsResponse> {
  return fetchJson<CanvasNodeRecordsResponse>(
    `/api/spaces/${encodeURIComponent(spaceId)}/canvases/${encodeURIComponent(canvasId)}/nodes/${encodeURIComponent(nodeId)}/records`,
  );
}

export function appendCanvasNodeRecord(
  spaceId: string,
  canvasId: string,
  nodeId: string,
  body: SavePersonalAppRecordBody,
): Promise<AppendCanvasNodeRecordResponse> {
  const payload = stripForbiddenKeys(body as unknown as Record<string, unknown>);
  return fetchJson<AppendCanvasNodeRecordResponse>(
    `/api/spaces/${encodeURIComponent(spaceId)}/canvases/${encodeURIComponent(canvasId)}/nodes/${encodeURIComponent(nodeId)}/records`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export function previewNodeRuleEvolution(
  spaceId: string,
  canvasId: string,
  nodeId: string,
  body: PreviewSurfaceRuleEvolutionBody,
): Promise<PreviewNodeRuleEvolutionResponse> {
  const payload = stripForbiddenKeys(body as unknown as Record<string, unknown>);
  return fetchJson<PreviewNodeRuleEvolutionResponse>(
    `/api/spaces/${encodeURIComponent(spaceId)}/canvases/${encodeURIComponent(canvasId)}/nodes/${encodeURIComponent(nodeId)}/evolve-rules/preview`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export function resolveNodeRuleEvolution(
  spaceId: string,
  canvasId: string,
  nodeId: string,
  body: ResolveSurfaceRuleEvolutionBody,
): Promise<ResolveNodeRuleEvolutionResponse> {
  const payload = stripForbiddenKeys(body as unknown as Record<string, unknown>);
  return fetchJson<ResolveNodeRuleEvolutionResponse>(
    `/api/spaces/${encodeURIComponent(spaceId)}/canvases/${encodeURIComponent(canvasId)}/nodes/${encodeURIComponent(nodeId)}/evolve-rules/resolve`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export const surfaceTodayApi = {
  listSpaceConversations,
  listSpaceTurns,
  deleteSpaceConversation,
  getTodayCalendar,
  getTodayNoteByDate,
  upsertTodayNoteByDate,
  listTodayWidgets,
  createTodayWidget,
  updateTodayWidget,
  deleteTodayWidget,
  listMarginNotes,
  validateSurfaceSpec,
  evaluateSurfaceBinding,
  listCanvasNodeRecords,
  appendCanvasNodeRecord,
  previewNodeRuleEvolution,
  resolveNodeRuleEvolution,
};
