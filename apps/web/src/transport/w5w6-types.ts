import type {
  FederationIdentityCard,
  FederationPeer,
  IncomingClaim,
  IncomingClaimDecision,
  IncomingClaimStatus,
  ProactiveTriggerConfig,
  RegisterFederationPeerRequestInput,
  Space,
  SpaceRecipePackage,
  TensionPredicate,
  UpdateProactiveTriggerConfigBody,
} from "@silan/contracts";
import type { PreferenceDimension, PreferenceSampleSet } from "./w3a-types.ts";

export type {
  FederationIdentityCard,
  FederationPeer,
  IncomingClaim,
  IncomingClaimDecision,
  IncomingClaimStatus,
  ProactiveTriggerConfig,
  RegisterFederationPeerRequestInput,
  SpaceRecipePackage,
  UpdateProactiveTriggerConfigBody,
};

// ── BE-W6: Periodic Review (F-02.09) ────────────────────────────────────────

export interface PeriodicReviewRequestInput {
  readonly windowDays?: number;
  readonly createDraftNote?: boolean;
  readonly isManualOnDemand?: boolean;
  readonly locale?: "zh" | "en";
}

export interface PeriodicReviewResponseView {
  readonly spaceId: string;
  readonly budgetStatus: "completed" | "skipped_budget_inquiry" | "skipped_paused" | "aborted";
  readonly budgetReason?: string;
  readonly spentCostUsd: number;
  readonly autoDispatched: false;
  readonly reviewWindow: {
    readonly windowDays: number;
    readonly startMs: number;
    readonly endMs: number;
    readonly generatedAtMs: number;
  };
  readonly summary: string;
  readonly completedCommitments: ReadonlyArray<{
    readonly id: string;
    readonly title: string;
    readonly direction: string;
    readonly counterparty?: string;
    readonly updatedAtMs: number;
  }>;
  readonly openCommitments: ReadonlyArray<{
    readonly id: string;
    readonly title: string;
    readonly status: string;
    readonly direction: string;
    readonly counterparty?: string;
    readonly dueAtMs?: number;
    readonly overdue: boolean;
  }>;
  readonly deliberationShifts: ReadonlyArray<{
    readonly id: string;
    readonly question: string;
    readonly chosenOption: string;
    readonly status: string;
    readonly assumptions: readonly string[];
    readonly triggeredFlipConditions: readonly string[];
    readonly updatedAtMs: number;
  }>;
  readonly preferenceTrialCandidates: ReadonlyArray<{
    readonly memoryId: string;
    readonly lineageId: string;
    readonly dimension: string;
    readonly level: string;
    readonly layer: "L0" | "L1" | "L2";
    readonly recurrenceCount: number;
    readonly title: string;
    readonly content: string;
    readonly recordedAtMs: number;
  }>;
  readonly touchedNotes: ReadonlyArray<{
    readonly noteId: string;
    readonly title: string;
    readonly pageKind: string;
    readonly revision: number;
    readonly updatedAtMs: number;
  }>;
  readonly draftNoteId: string | null;
}

// ── BE-W6: Folder Icebreaker (F-01.02) ──────────────────────────────────────

export interface FolderIcebreakerRequestInput {
  readonly folderPath?: string;
  readonly maxDepth?: number;
  readonly maxFiles?: number;
  readonly saveSynthesis?: boolean;
  readonly locale?: "zh" | "en";
}

export interface FolderIcebreakerSuggestionView {
  readonly id: string;
  readonly title: string;
  readonly delegationPrompt: string;
  readonly targetFiles: readonly string[];
  readonly reason: string;
  readonly category: "clarify_versions" | "verify_numbers" | "distill" | "organize" | "review_plan";
}

export interface FolderIcebreakerResponseView {
  readonly spaceId: string;
  readonly scannedRoots: readonly string[];
  readonly totalFiles: number;
  readonly totalBytes: number;
  readonly truncated: boolean;
  readonly ambiguities: readonly string[];
  readonly suggestions: readonly FolderIcebreakerSuggestionView[];
  readonly savedSynthesis: boolean;
}

// ── BE-W6: Cross-Space Structural Analogies (F-02.04) ───────────────────────

export interface CrossSpaceAnalogyItemView {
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

export interface CrossSpaceAnalogiesResponseView {
  readonly spaceId: string;
  readonly queryPredicates: readonly TensionPredicate[];
  readonly analogies: readonly CrossSpaceAnalogyItemView[];
  readonly silent: boolean;
  readonly scannedSpacesCount: number;
  readonly filteredSensitiveCount: number;
}

// ── BE-W6: 2-Option Preference Calibration (F-01.09) ────────────────────────

export interface PreferenceCalibrationRequestInput {
  readonly dimension?: PreferenceDimension;
  readonly feedbackText?: string;
  readonly promptContext?: string;
  readonly topic?: string;
  readonly corePoint?: string;
  readonly locale?: "zh" | "en";
}

export interface PreferenceCalibrationResponseView {
  readonly sampleSet: PreferenceSampleSet;
  readonly dimension: PreferenceDimension;
  readonly optionsCount: number;
  readonly fixedAxes: Record<string, string>;
}

export interface ChoosePreferenceCalibrationInput {
  readonly sampleSetId: string;
  readonly chosenSampleId: string;
  readonly userRemark?: string;
  readonly applicableConditions?: readonly string[];
  readonly exclusionBoundaries?: readonly string[];
  readonly layer?: "L0" | "L1";
}

// ── BE-W5: Portable Space Recipes ───────────────────────────────────────────

export interface ExportSpaceRecipeResponseView {
  readonly recipe: SpaceRecipePackage;
  readonly audit: {
    readonly scannedByOutboundLeakFirewall: true;
    readonly strippedHostPathsCount: number;
    readonly excludedPrivateData: true;
  };
}

export interface ImportSpaceRecipeResponseView {
  readonly space: Space;
  readonly importedSurfaceCount: number;
  readonly proactiveTriggers: ProactiveTriggerConfig;
  readonly safetyPosture: {
    readonly externalConnectorsEnabled: false;
    readonly proactiveTriggersEnabled: false;
    readonly mountedFoldersCount: 0;
    readonly importedCredentialsCount: 0;
    readonly importedMemoriesCount: 0;
  };
  readonly reviewChecklist: readonly string[];
}

// ── BE-W5: Proactive Triggers ───────────────────────────────────────────────

export interface ProactiveTriggerConfigResponseView {
  readonly spaceId: string;
  readonly config: ProactiveTriggerConfig;
}

// ── BE-W5: Audio Memo / ASR Transcription ───────────────────────────────────

export interface AudioMemoRequestInput {
  readonly audioBase64: string;
  readonly mimeType:
    | "audio/wav"
    | "audio/mpeg"
    | "audio/mp4"
    | "audio/webm"
    | "audio/ogg"
    | "audio/flac";
  readonly locale?: string;
  readonly title?: string;
  readonly tags?: readonly string[];
  readonly persistNote?: boolean;
  readonly createCommitments?: boolean;
  readonly skipHeaderMagicCheck?: boolean;
}

export interface AudioMemoResponseView {
  readonly memo: {
    readonly rawTranscript: string;
    readonly cleanedTranscript: string;
    readonly summaryBullets: readonly string[];
    readonly decisions: ReadonlyArray<{ readonly summary: string; readonly evidenceQuote: string }>;
    readonly commitments: ReadonlyArray<{
      readonly summary: string;
      readonly direction: "owed_by_me" | "owed_to_me";
      readonly dueHint?: string;
    }>;
  };
  readonly note?: { readonly id: string; readonly title: string } | null;
}

// ── BE-W6: System Lock & Tray Summary ───────────────────────────────────────

export interface SystemLockResponseView {
  readonly ok: true;
  readonly locked: true;
  readonly lockEpoch: number;
  readonly lockedAtMs: number;
}

export interface SystemTraySummaryView {
  readonly ok: true;
  readonly status: "running";
  readonly locked: boolean;
  readonly pendingApprovalsCount: number;
  readonly activeBackgroundRunsCount: number;
  readonly todayPendingCount: number;
  readonly timestampMs: number;
}
