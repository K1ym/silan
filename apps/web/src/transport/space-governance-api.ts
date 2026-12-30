import type {
  AudioMemoDecision, AudioMemoResult, CapabilityCell, CapabilityCellEvent,
  IcebreakerAnchor, IcebreakerFileCategory, IcebreakerProposal, LedgerCommitment,
  LivingSynthesis, MountRecommendation, NoteDocument, NoteOwnershipMode,
  NoteSpaceMount, PreferenceDimension, PreferenceSampleSet, ReflectionDigest,
  ReflectionWindowKind, ReplaceNoteMountsInput, SituationFrame, Space,
  SupportedAudioMimeType, TensionCard, TensionPredicate, UpdateTrustCellEnvelopeInput,
  WorkspaceGrant, WorkspaceGrantListResponse, WorkspaceGrantStatus,
} from "@silan/contracts";
import { buildQueryString, fetchJson, SilanApiError } from "./http.ts";
import type { DaemonHealthStatus } from "./types.ts";

const enc = encodeURIComponent;
const jsonPost = <T>(path: string, body?: unknown) =>
  fetchJson<T>(path, { method: "POST", ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
const jsonPut = <T>(path: string, body: unknown) =>
  fetchJson<T>(path, { method: "PUT", body: JSON.stringify(body) });
const jsonPatch = <T>(path: string, body: unknown) =>
  fetchJson<T>(path, { method: "PATCH", body: JSON.stringify(body) });

export type SynthesisSectionKey =
  | "goalAndJudgment" | "verifiedFacts" | "openTensions"
  | "rejectedOptions" | "blockersAndNextStep" | "knownGaps";

export interface SituationFrameDynamicSlotResponse {
  readonly frame: SituationFrame;
  readonly dynamicTurnContext: string;
  readonly jsonBytes: number;
  readonly buildDurationMs: number;
}

export interface HttpSynthesisLineDraft {
  readonly id?: string;
  readonly text: string;
  readonly evidenceQuote: string;
}

export interface CreateSynthesisInput {
  readonly id?: string;
  readonly sections?: Partial<Record<SynthesisSectionKey, readonly HttpSynthesisLineDraft[]>>;
}

export type HttpSynthesisOp =
  | { readonly op: "add"; readonly section: SynthesisSectionKey; readonly id?: string; readonly text: string; readonly evidenceQuote: string }
  | { readonly op: "update"; readonly section: SynthesisSectionKey; readonly lineId: string; readonly expectedLineHash: string; readonly text: string; readonly evidenceQuote?: string }
  | { readonly op: "retire"; readonly section: SynthesisSectionKey; readonly lineId: string; readonly expectedLineHash: string; readonly reason?: string };

export interface ReviseSynthesisInput {
  readonly expectedBaseRevision?: number;
  readonly operations: readonly HttpSynthesisOp[];
  readonly maxRetirementRatio?: number;
  readonly onProtectedConflict?: "reject" | "preserve";
}

export interface SynthesisRevisionStats {
  readonly previousRevision: number;
  readonly newRevision: number;
  readonly addedCount: number;
  readonly updatedCount: number;
  readonly retiredCount: number;
  readonly totalBefore: number;
  readonly totalAfter: number;
  readonly retirementRatio: number;
  readonly exemptedProtectedIds: readonly string[];
}

export interface GetSynthesisResponse {
  readonly synthesis: LivingSynthesis | null;
  readonly history?: readonly LivingSynthesis[];
}

export interface ReviseSynthesisResponse {
  readonly synthesis: LivingSynthesis;
  readonly stats: SynthesisRevisionStats;
}

export interface ExtractTensionsInput {
  readonly candidates?: ReadonlyArray<{
    readonly predicate: TensionPredicate; readonly deNounedSkeleton?: string; readonly anchor: string;
    readonly evidenceQuote: string; readonly confidence?: number; readonly silenceThreshold?: number;
  }>;
  readonly sessionNotes?: ReadonlyArray<{ readonly anchor: string; readonly text: string; readonly evidenceQuote?: string }>;
  readonly includeDeliberations?: boolean;
  readonly includeSynthesis?: boolean;
  readonly maxCards?: number;
}

export interface CrossSpaceAnalogyItem {
  readonly sourceKind: "tension_card" | "memory" | "wiki" | "note";
  readonly sourceSpaceId: string;
  readonly sourceSpaceName: string;
  readonly sourceRef: string;
  readonly memoryId?: string;
  readonly noteId?: string;
  readonly tensionCardId?: string;
  readonly predicate: TensionPredicate;
  readonly structuralPattern: string;
  readonly evidenceQuote: string;
  readonly relevanceReason: string;
  readonly score: number;
}

export interface QueryCrossSpaceAnalogiesResult {
  readonly spaceId: string;
  readonly queryPredicates: readonly TensionPredicate[];
  readonly analogies: readonly CrossSpaceAnalogyItem[];
  readonly silent: boolean;
  readonly scannedSpacesCount: number;
  readonly filteredSensitiveCount: number;
}

export interface PeriodicReviewInput {
  readonly windowDays?: number;
  readonly createDraftNote?: boolean;
  readonly estimatedCostUsd?: number;
  readonly isManualOnDemand?: boolean;
  readonly locale?: "zh" | "en";
}

export interface PeriodicReviewResult {
  readonly spaceId: string;
  readonly budgetStatus: "completed" | "skipped_budget_inquiry" | "skipped_paused" | "aborted";
  readonly budgetReason?: string;
  readonly spentCostUsd: number;
  readonly autoDispatched: false;
  readonly reviewWindow: { readonly windowDays: number; readonly startMs: number; readonly endMs: number; readonly generatedAtMs: number };
  readonly summary: string;
  readonly completedCommitments: ReadonlyArray<{ readonly id: string; readonly title: string; readonly direction: string; readonly counterparty?: string; readonly updatedAtMs: number }>;
  readonly openCommitments: ReadonlyArray<{ readonly id: string; readonly title: string; readonly status: string; readonly direction: string; readonly counterparty?: string; readonly dueAtMs?: number; readonly overdue: boolean }>;
  readonly deliberationShifts: ReadonlyArray<{ readonly id: string; readonly question: string; readonly chosenOption: string; readonly status: string; readonly assumptions: readonly string[]; readonly triggeredFlipConditions: readonly string[]; readonly updatedAtMs: number }>;
  readonly preferenceTrialCandidates: ReadonlyArray<{ readonly memoryId: string; readonly lineageId: string; readonly dimension: string; readonly level: string; readonly layer: "L0" | "L1" | "L2"; readonly recurrenceCount: number; readonly title: string; readonly content: string; readonly recordedAtMs: number }>;
  readonly touchedNotes: ReadonlyArray<{ readonly noteId: string; readonly title: string; readonly pageKind: string; readonly revision: number; readonly updatedAtMs: number }>;
  readonly draftNoteId: string | null;
}

export interface FolderIcebreakerInput {
  readonly folderPath?: string; readonly maxDepth?: number; readonly maxFiles?: number;
  readonly maxTotalBytes?: number; readonly tokenBudget?: number; readonly saveSynthesis?: boolean;
  readonly locale?: "zh" | "en";
}

export interface FolderIcebreakerSuggestion {
  readonly id: string; readonly title: string; readonly delegationPrompt: string;
  readonly targetFiles: readonly string[]; readonly reason: string;
  readonly category: "clarify_versions" | "verify_numbers" | "distill" | "organize" | "review_plan";
}

export interface FolderIcebreakerResult {
  readonly spaceId: string;
  readonly scannedRoots: readonly string[];
  readonly skeleton: {
    readonly directories: ReadonlyArray<{ readonly path: string; readonly fileCount: number; readonly subdirCount: number }>;
    readonly representativeFiles: ReadonlyArray<{ readonly path: string; readonly category: IcebreakerFileCategory; readonly sizeBytes: number; readonly excerpt: string | null }>;
  };
  readonly totalFiles: number;
  readonly totalBytes: number;
  readonly truncated: boolean;
  readonly categoryCounts: Readonly<Record<IcebreakerFileCategory, number>>;
  readonly keyAnchors: readonly IcebreakerAnchor[];
  readonly ambiguities: readonly string[];
  readonly suggestions: readonly FolderIcebreakerSuggestion[];
  readonly synthesisDraft: LivingSynthesis;
  readonly savedSynthesis: boolean;
}

export interface PreferenceCalibrationInput {
  readonly dimension?: PreferenceDimension; readonly feedbackText?: string;
  readonly promptContext?: string; readonly topic?: string; readonly corePoint?: string;
  readonly locale?: "zh" | "en";
}

export interface PreferenceCalibrationResult {
  readonly sampleSet: PreferenceSampleSet;
  readonly dimension: PreferenceDimension;
  readonly optionsCount: number;
  readonly fixedAxes: Readonly<Record<string, string>>;
  readonly detection: { readonly shouldOffer: boolean; readonly suggestedDimension: PreferenceDimension; readonly matchedCues: readonly string[] } | null;
}

export interface ChoosePreferenceCalibrationInput {
  readonly sampleSetId: string; readonly chosenSampleId: string; readonly userRemark?: string;
  readonly applicableConditions?: readonly string[]; readonly exclusionBoundaries?: readonly string[];
  readonly layer?: "L0" | "L1";
}

export interface PreferenceChoiceResult {
  readonly memoryEntry: { readonly id: string; readonly title: string; readonly content: string; readonly layer: "L0" | "L1" | "L2"; readonly pinned: boolean };
  readonly chosenSample: { readonly id: string; readonly label: string; readonly dimension: PreferenceDimension; readonly level: string; readonly text: string; readonly dimensionSummary: string };
  readonly dimension: PreferenceDimension;
  readonly recordedProvenance: "self_stated";
  readonly actorId: string;
  readonly promotionStatus: "trial" | "promoted";
  readonly recurrenceCount: number;
  readonly applicableConditions: readonly string[];
  readonly exclusionBoundaries: readonly string[];
}

export interface RevokeWorkspaceGrantResponse {
  readonly grant: WorkspaceGrant;
  readonly changed: boolean;
  readonly alreadyRevoked: boolean;
  readonly alreadyExpired: boolean;
  readonly previousGrantVersion: number;
  readonly revokedTrustCellIds: readonly string[];
  readonly abortedRunCount: number;
  readonly conservativeSpaceAbortCount: number;
  readonly staledFiberIds: readonly string[];
}

export interface SpaceLocalOnlyPolicyResponse {
  readonly ok: true;
  readonly spaceId: string;
  readonly localOnlyPaths: readonly string[];
  readonly updatedAtMs: number;
}

export interface ExportNoteMarkdownResponse {
  readonly noteId: string; readonly spaceId: string; readonly revision: number;
  readonly includeAnchors: boolean; readonly markdown: string;
}

export interface ImportNoteMarkdownInput {
  readonly baseRevision: number; readonly markdown: string;
  readonly title?: string; readonly tags?: readonly string[];
}

export interface NoteMountsResponse {
  readonly noteId: string; readonly ownershipMode: NoteOwnershipMode;
  readonly mounts: readonly NoteSpaceMount[];
}

export interface ReplaceNoteMountsResponse {
  readonly noteId?: string; readonly mounts?: readonly NoteSpaceMount[];
  readonly snapshotNote?: NoteDocument;
}

export interface RecommendNoteMountsResponse {
  readonly noteId: string; readonly recommendations: readonly MountRecommendation[];
}

export type AllowedImageMimeType = "image/png" | "image/jpeg" | "image/webp" | "image/gif";

export type RuntimeAttachmentInputPayload =
  | { readonly kind: "image"; readonly mimeType: AllowedImageMimeType; readonly dataBase64: string; readonly filename?: string }
  | { readonly kind: "table"; readonly format?: "csv" | "tsv"; readonly text: string; readonly filename?: string; readonly maxPreviewRows?: number }
  | { readonly kind: "pdf"; readonly dataBase64: string; readonly filename?: string; readonly maxChars?: number }
  | { readonly kind: "text"; readonly format?: "text" | "markdown"; readonly text: string; readonly filename?: string; readonly maxChars?: number };

export type ParsedRuntimeAttachmentView =
  | { readonly kind: "image"; readonly filename?: string; readonly mimeType: AllowedImageMimeType; readonly byteLength: number; readonly sha256: string; readonly width?: number; readonly height?: number }
  | { readonly kind: "table"; readonly format: "csv" | "tsv"; readonly filename?: string; readonly headers: readonly string[]; readonly rowCount: number; readonly columnCount: number; readonly previewRows: ReadonlyArray<readonly string[]>; readonly truncatedRows: number; readonly markdownSummary: string }
  | { readonly kind: "pdf"; readonly filename?: string; readonly byteLength: number; readonly sha256: string; readonly extracted: boolean; readonly isScannedImageOnly: boolean; readonly requiresExternalExtractor: boolean; readonly text: string; readonly truncated: boolean; readonly omittedChars: number }
  | { readonly kind: "text"; readonly format: "text" | "markdown"; readonly filename?: string; readonly text: string; readonly originalChars: number; readonly truncated: boolean; readonly omittedChars: number };

export interface ParseAttachmentsResponse {
  readonly attachments: readonly ParsedRuntimeAttachmentView[];
  readonly imageCount: number;
  readonly dynamicContextBlock: string;
}

export interface AudioMemoRequestPayload {
  readonly audioBase64: string; readonly mimeType: SupportedAudioMimeType; readonly locale?: string;
  readonly title?: string; readonly tags?: readonly string[]; readonly persistNote?: boolean;
  readonly createCommitments?: boolean; readonly maxBytes?: number; readonly skipHeaderMagicCheck?: boolean;
}

export interface AudioMemoResponse {
  readonly transcript: string; readonly cleanedText: string; readonly decisions: readonly AudioMemoDecision[];
  readonly noteId: string | null; readonly commitments: readonly LedgerCommitment[]; readonly memo: AudioMemoResult;
}

export const isAsrUnconfiguredError = (err: unknown): boolean =>
  err instanceof SilanApiError && (err.status === 503 || err.code === "asr_unconfigured");

export const getDaemonHealth = () => fetchJson<DaemonHealthStatus>("/api/health");

export const getSpaceSituation = (spaceId: string, opts?: { readonly sinceMs?: number }) =>
  fetchJson<SituationFrameDynamicSlotResponse>(`/api/spaces/${enc(spaceId)}/situation${buildQueryString({ sinceMs: opts?.sinceMs })}`);

export const postSpaceSituation = (spaceId: string, body?: { readonly sinceMs?: number; readonly activeBlockers?: readonly string[] }) =>
  jsonPost<SituationFrameDynamicSlotResponse>(`/api/spaces/${enc(spaceId)}/situation`, body ?? {});

export const getSpaceSynthesis = (spaceId: string, opts?: { readonly history?: boolean }) =>
  fetchJson<GetSynthesisResponse>(`/api/spaces/${enc(spaceId)}/synthesis${buildQueryString({ history: opts?.history ? "true" : undefined })}`);

export const createSpaceSynthesis = (spaceId: string, body?: CreateSynthesisInput) =>
  jsonPost<{ readonly synthesis: LivingSynthesis }>(`/api/spaces/${enc(spaceId)}/synthesis`, body ?? {});

export const reviseSpaceSynthesis = (spaceId: string, body: ReviseSynthesisInput) =>
  jsonPost<ReviseSynthesisResponse>(`/api/spaces/${enc(spaceId)}/synthesis/revise`, body);

export const overrideSpaceSynthesis = (spaceId: string, body: ReviseSynthesisInput) =>
  jsonPost<ReviseSynthesisResponse>(`/api/spaces/${enc(spaceId)}/synthesis/override`, body);

export const listSpaceTensions = (spaceId: string, opts?: { readonly predicate?: TensionPredicate }) =>
  fetchJson<{ readonly cards: readonly TensionCard[] }>(`/api/spaces/${enc(spaceId)}/tensions${buildQueryString({ predicate: opts?.predicate })}`);

export const extractSpaceTensions = (spaceId: string, body?: ExtractTensionsInput) =>
  jsonPost<{ readonly cards: readonly TensionCard[] }>(`/api/spaces/${enc(spaceId)}/tensions/extract`, body ?? {});

export const getSpaceAnalogies = (
  spaceId: string,
  opts?: { readonly query?: string; readonly predicate?: TensionPredicate; readonly limit?: number; readonly minScore?: number },
) =>
  fetchJson<QueryCrossSpaceAnalogiesResult>(
    `/api/spaces/${enc(spaceId)}/analogies${buildQueryString({ query: opts?.query?.trim() || undefined, predicate: opts?.predicate, limit: opts?.limit, minScore: opts?.minScore })}`,
  );

export const getSpaceReflection = (
  spaceId: string,
  opts?: { readonly windowKind?: ReflectionWindowKind; readonly windowStartMs?: number; readonly windowEndMs?: number },
) =>
  fetchJson<{ readonly digest: ReflectionDigest }>(
    `/api/spaces/${enc(spaceId)}/reflection${buildQueryString({ windowKind: opts?.windowKind, windowStartMs: opts?.windowStartMs, windowEndMs: opts?.windowEndMs })}`,
  );

export const runSpaceIcebreak = (
  spaceId: string,
  body?: { readonly tokenBudget?: number; readonly maxExcerptFiles?: number; readonly saveSynthesis?: boolean; readonly locale?: "zh" | "en" },
) => jsonPost<{ readonly proposal: IcebreakerProposal; readonly savedSynthesis: boolean }>(`/api/spaces/${enc(spaceId)}/icebreak`, body ?? {});

export const runSpacePeriodicReview = (spaceId: string, body?: PeriodicReviewInput) =>
  jsonPost<PeriodicReviewResult>(`/api/spaces/${enc(spaceId)}/periodic-review`, body ?? {});

export const runSpaceFolderIcebreaker = (spaceId: string, body?: FolderIcebreakerInput) =>
  jsonPost<FolderIcebreakerResult>(`/api/spaces/${enc(spaceId)}/folder-icebreaker`, body ?? {});

export const generateSpacePreferenceCalibration = (spaceId: string, body?: PreferenceCalibrationInput) =>
  jsonPost<PreferenceCalibrationResult>(`/api/spaces/${enc(spaceId)}/preference-calibration`, body ?? {});

export const chooseSpacePreferenceCalibration = (spaceId: string, body: ChoosePreferenceCalibrationInput) =>
  jsonPost<PreferenceChoiceResult>(`/api/spaces/${enc(spaceId)}/preference-calibration/choose`, body);

export const listSpaceTrustCells = (spaceId: string) =>
  fetchJson<{ readonly cells: readonly CapabilityCell[] }>(`/api/spaces/${enc(spaceId)}/trust-cells`);

export const listTrustCellEvents = (cellId: string, opts?: { readonly limit?: number }) =>
  fetchJson<{ readonly events: readonly CapabilityCellEvent[] }>(`/api/trust-cells/${enc(cellId)}/events${buildQueryString({ limit: opts?.limit })}`);

export const freezeTrustCell = (cellId: string, body?: { readonly unfreeze?: boolean }) =>
  jsonPost<{ readonly cell: CapabilityCell | null }>(`/api/trust-cells/${enc(cellId)}/freeze`, body ?? { unfreeze: false });

export const revokeTrustCell = (cellId: string, body?: { readonly reason?: string }) =>
  jsonPost<{ readonly cell: CapabilityCell | null }>(`/api/trust-cells/${enc(cellId)}/revoke`, body?.reason?.trim() ? { reason: body.reason.trim() } : {});

export const resetTrustCell = (cellId: string) =>
  jsonPost<{ readonly cell: CapabilityCell | null }>(`/api/trust-cells/${enc(cellId)}/reset`);

export const updateTrustCellEnvelope = (cellId: string, body: UpdateTrustCellEnvelopeInput) =>
  jsonPatch<{ readonly cell: CapabilityCell; readonly widened: boolean }>(`/api/trust-cells/${enc(cellId)}/envelope`, body);

export const listSpaceGrants = (spaceId: string, opts?: { readonly status?: WorkspaceGrantStatus; readonly activeOnly?: boolean }) =>
  fetchJson<WorkspaceGrantListResponse>(
    `/api/spaces/${enc(spaceId)}/grants${buildQueryString({ status: opts?.status, activeOnly: opts?.activeOnly ? "true" : undefined })}`,
  );

export const revokeSpaceGrant = (spaceId: string, grantId: string, body?: { readonly reason?: string }) =>
  jsonPost<RevokeWorkspaceGrantResponse>(
    `/api/spaces/${enc(spaceId)}/grants/${enc(grantId)}/revoke`,
    body?.reason?.trim() ? { reason: body.reason.trim() } : {},
  );

export const getSpaceLocalOnlyPolicy = (spaceId: string) =>
  fetchJson<SpaceLocalOnlyPolicyResponse>(`/api/spaces/${enc(spaceId)}/nodes/local-only-policy`);

export const updateSpaceLocalOnlyPolicy = (spaceId: string, localOnlyPaths: readonly string[]) =>
  jsonPut<SpaceLocalOnlyPolicyResponse>(`/api/spaces/${enc(spaceId)}/nodes/local-only-policy`, { localOnlyPaths: [...localOnlyPaths] });

export function archiveSpace(spaceId: string, body?: { readonly reason?: string; readonly archiveWeight?: number }) {
  const payload: Record<string, unknown> = {};
  if (body?.reason?.trim()) payload.reason = body.reason.trim();
  if (body?.archiveWeight !== undefined) payload.archiveWeight = body.archiveWeight;
  return jsonPost<{ readonly space: Space; readonly archivedMemories: number }>(`/api/spaces/${enc(spaceId)}/archive`, payload);
}

export function wakeSpace(spaceId: string, body?: { readonly reason?: string; readonly restoreWeight?: number }) {
  const payload: Record<string, unknown> = {};
  if (body?.reason?.trim()) payload.reason = body.reason.trim();
  if (body?.restoreWeight !== undefined) payload.restoreWeight = body.restoreWeight;
  return jsonPost<{ readonly space: Space; readonly wokenMemories: number }>(`/api/spaces/${enc(spaceId)}/wake`, payload);
}

export const exportNoteMarkdown = (spaceId: string, noteId: string, opts?: { readonly includeAnchors?: boolean }) =>
  fetchJson<ExportNoteMarkdownResponse>(
    `/api/spaces/${enc(spaceId)}/notes/${enc(noteId)}/markdown${buildQueryString({ includeAnchors: opts?.includeAnchors === false ? "false" : undefined })}`,
  );

export const importNoteMarkdown = (spaceId: string, noteId: string, body: ImportNoteMarkdownInput) =>
  jsonPost<{ readonly note: NoteDocument }>(`/api/spaces/${enc(spaceId)}/notes/${enc(noteId)}/import-markdown`, body);

export const getNoteMounts = (noteId: string) => fetchJson<NoteMountsResponse>(`/api/notes/${enc(noteId)}/mounts`);

export const replaceNoteMounts = (noteId: string, body: ReplaceNoteMountsInput) =>
  jsonPut<ReplaceNoteMountsResponse>(`/api/notes/${enc(noteId)}/mounts`, body);

export const recommendNoteMounts = (noteId: string, body?: { readonly limit?: number }) =>
  jsonPost<RecommendNoteMountsResponse>(`/api/notes/${enc(noteId)}/mounts/recommend`, body ?? {});

export const parseMultimodalAttachments = (attachments: readonly RuntimeAttachmentInputPayload[]) =>
  jsonPost<ParseAttachmentsResponse>("/api/attachments/parse", { attachments: [...attachments] });

export const createSpaceAudioMemo = (spaceId: string, body: AudioMemoRequestPayload) =>
  jsonPost<AudioMemoResponse>(`/api/spaces/${enc(spaceId)}/audio/memo`, body);

export const spaceGovernanceApi = {
  getDaemonHealth, getSpaceSituation, postSpaceSituation, getSpaceSynthesis, createSpaceSynthesis,
  reviseSpaceSynthesis, overrideSpaceSynthesis, listSpaceTensions, extractSpaceTensions,
  getSpaceAnalogies, getSpaceReflection, runSpaceIcebreak, runSpacePeriodicReview,
  runSpaceFolderIcebreaker, generateSpacePreferenceCalibration, chooseSpacePreferenceCalibration,
  listSpaceTrustCells, listTrustCellEvents, freezeTrustCell, revokeTrustCell, resetTrustCell,
  updateTrustCellEnvelope, listSpaceGrants, revokeSpaceGrant, getSpaceLocalOnlyPolicy,
  updateSpaceLocalOnlyPolicy, archiveSpace, wakeSpace, exportNoteMarkdown, importNoteMarkdown,
  getNoteMounts, replaceNoteMounts, recommendNoteMounts, parseMultimodalAttachments, createSpaceAudioMemo,
};
