import {
  createAuthApi,
  createHttpClient,
  defaultHttpClient,
  normalizeTargetEndpoint,
  DaemonApiError,
  SilanApiError,
  buildQueryString,
  clampInt,
  fetchJson,
  requestRaw,
  type QueryParamValue,
  type SilanEndpointTarget,
  type SilanHttpClient,
} from "./http.ts";
import {
  createCanvasApi,
  sanitizeCanvasEdgeInput,
  sanitizeCanvasNodeInput,
  sanitizeCanvasPatchOperation,
} from "./canvas-api.ts";
import {
  createRuntimeApi,
  type FeedbackBundleSubmissionInput,
  type FeedbackBundleSubmissionResult,
  type ModelsStatusProviderView,
  type ModelsStatusView,
  type ParseTurnAttachmentsResult,
  type ParsedAttachmentPreviewItem,
  type UpgradeSharedSpaceResult,
  type WorkQueueCompletedItem,
  type WorkQueueRunningItem,
  type WorkQueueSnapshot,
  type WorkQueueWaitingItem,
} from "./runtime-api.ts";
import {
  conversationsApi,
  createConversationsApi,
  type ListConversationTurnsOptions,
  type PersistedConversationTurnsResponse,
  type PersistedTouchedNoteRef,
  type PersistedTurnHistoryItem,
} from "./conversations-api.ts";
import {
  createNotesApi,
  moveNoteToSpace,
  notesApi,
  type MoveNoteToSpaceResponse,
} from "./notes-api.ts";
import {
  executeRuntimeTurnStream,
  streamRuntimeTurn,
  type ExtendedTurnStreamEvent,
  type RuntimeAllowedImageMime,
  type RuntimeSubAgentStreamUpdate,
  type RuntimeTurnAttachmentPayload,
  type RuntimeTurnInput,
} from "./runtime-stream.ts";
import { createWorkspaceApi } from "./workspace-api.ts";

export { automationApi } from "./automation-api.ts";
export { cloudConnectApi, createCloudConnectApi } from "./cloud-connect-api.ts";
export { cognitionApi } from "./cognition-api.ts";
export {
  connectorsApi,
  mcpApi,
  mcpMemoryApi,
  sharedSpacesApi,
} from "./connectors-shared-api.ts";
export {
  createNoteRevisionsApi,
  extractBlockRevisionConflict,
  extractHumanBlockProtectedError,
  extractNoteRevisionConflict,
  getNoteRevision,
  isHumanBlockProtectedError,
  listNoteBlockReferences,
  listNoteRevisions,
  noteRevisionsApi,
  patchNoteBlock,
  restoreNoteRevision,
  type BlockCanvasReference,
  type BlockRevisionConflictDetail,
  type GetNoteRevisionOptions,
  type GetNoteRevisionResponse,
  type HumanBlockProtectedDetail,
  type ListBlockCanvasReferencesResponse,
  type ListNoteRevisionsOptions,
  type ListNoteRevisionsResponse,
  type NoteRevisionActorKind,
  type NoteRevisionConflictDetail,
  type NoteRevisionDiff,
  type NoteRevisionSnapshot,
  type NoteRevisionSourceKind,
  type NoteRevisionSummary,
  type PatchNoteBlockBody,
  type PatchNoteBlockResponse,
  type RestoreNoteRevisionBody,
  type RestoreNoteRevisionResponse,
} from "./note-revisions-api.ts";
export { spaceGovernanceApi } from "./space-governance-api.ts";
export { surfaceTodayApi } from "./surface-today-api.ts";
export { systemApi } from "./system-api.ts";

export {
  DaemonApiError,
  SilanApiError,
  buildQueryString,
  clampInt,
  createHttpClient,
  defaultHttpClient,
  fetchJson,
  normalizeTargetEndpoint,
  requestRaw,
  sanitizeCanvasEdgeInput,
  sanitizeCanvasNodeInput,
  sanitizeCanvasPatchOperation,
  type QueryParamValue,
  type SilanEndpointTarget,
  type SilanHttpClient,
};
export {
  deriveSubAgentFromToolStep,
  isSubAgentToolName,
  stripRawToolJsonFromProse,
} from "./runtime-stream.ts";

export type {
  AuthSessionStatus,
  BotItem,
  CanvasRefNoteSummary,
  CommitmentItem,
  DaemonHealthStatus,
  GlobalSearchHit,
  GlobalSearchOptions,
  ListMemoriesParams,
  MemoryItemView,
  MemoryListPage,
  ModelCatalogEntry,
  PrivacyDeviceView,
  ReadFileView,
  ResolvedModelProfileView,
  ResumeFiberInput,
  S2FiberDetail,
  S2ResumeResult,
  SpaceActivityActiveRunView,
  SpaceActivityActor,
  SpaceActivityItem,
  SpaceActivityItemView,
  SpaceActivityTarget,
  SpaceActivityViewModel,
  SpaceContentsView,
  SpaceMountEntryView,
  SpaceMountRootView,
  SpendSummaryResponse,
  TodayWidgetItem,
  TurnCitationView,
  TurnExecutionResult,
  TurnStreamEvent,
  TurnToolCallView,
  TurnTouchedArtifactView,
  WikiPageItem,
  WsTicketResponse,
} from "./types.ts";

export {
  conversationsApi,
  createConversationsApi,
  createNotesApi,
  executeRuntimeTurnStream,
  moveNoteToSpace,
  notesApi,
  streamRuntimeTurn,
  type ListConversationTurnsOptions,
  type MoveNoteToSpaceResponse,
  type PersistedConversationTurnsResponse,
  type PersistedTouchedNoteRef,
  type PersistedTurnHistoryItem,
  type RuntimeTurnInput,
};

export type {
  ExtendedTurnStreamEvent,
  FeedbackBundleSubmissionInput,
  FeedbackBundleSubmissionResult,
  ModelsStatusProviderView,
  ModelsStatusView,
  ParseTurnAttachmentsResult,
  ParsedAttachmentPreviewItem,
  RuntimeAllowedImageMime,
  RuntimeSubAgentStreamUpdate,
  RuntimeTurnAttachmentPayload,
  UpgradeSharedSpaceResult,
  WorkQueueCompletedItem,
  WorkQueueRunningItem,
  WorkQueueSnapshot,
  WorkQueueWaitingItem,
};

export const silanApi = {
  ...createAuthApi(defaultHttpClient),
  ...createWorkspaceApi(defaultHttpClient),
  ...createNotesApi(defaultHttpClient),
  ...createCanvasApi(defaultHttpClient),
  ...createRuntimeApi(defaultHttpClient),
};

export type SilanApiClient = typeof silanApi;
