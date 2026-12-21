import crypto from "node:crypto";
import type { CapToken } from "../../kernel/src/index.ts";
import type {
  BatchCoEditManifest,
  S2BatchFilePatch,
  S2BatchNotePatch,
  S2FileExpectedPreState,
  S2NoteEditOp,
  S2PriorNoteSnapshot,
  S2SuspendedFiberState,
  TrustCellObservedMetrics,
} from "../../contracts/src/index.ts";

export const S2_COEDIT_ACTION_CLASS = "s2.files_patch_batch";
export const S2_COEDIT_PROGRAM_HASH = crypto
  .createHash("sha256")
  .update("silan:s2:coedit-saga:v1")
  .digest("hex");
export const S2_COEDIT_DEFAULT_PRESTATE_BUDGET_BYTES = 1024 * 1024;

export interface S2PreflightFileResult {
  canonicalPath: string;
  mountRoot: string;
  currentExisted: boolean;
  currentContent: string;
  currentSha256: string | null;
  bytesChanged?: number;
}

export interface S2PreflightNoteResult {
  currentRevision: number;
  currentTitle: string;
  currentRendered: string;
  previewRendered: string;
  bytesChanged: number;
}

export interface S2BatchSagaBackend {
  readonly spaceId: string;
  readonly compartmentId: string;
  readonly kekId: string;
  readonly actorScope: string;
  readonly noteAuthor: "silan" | "persona";
  readonly actorId: string;
  readonly botId: string | null;
  readonly botCompartmentId: string | null;
  readonly runId: string | null;
  authorityEpoch(): number;
  mandateFingerprint(): string;
  prestateBudgetBytes(): number;
  validateRunBasis(): { ok: true } | { ok: false; reason: string };
  validateOriginatingActor?(params: {
    botId: string | null;
    botCompartmentId: string | null;
    filesCount: number;
    notesCount: number;
  }): { ok: true } | { ok: false; shredded: boolean; reason: string };
  redactDiffText?(diff: string): string;
  withSpaceBatchMutex<T>(fn: () => Promise<T>): Promise<T>;
  preflightFile(patch: S2BatchFilePatch): Promise<S2PreflightFileResult>;
  preflightNote(
    patch: S2BatchNotePatch,
    authorOverride?: { noteAuthor: "silan" | "persona"; actorId: string },
  ): Promise<S2PreflightNoteResult>;
  inspectOutboundLeak(content: string, targetLabel: string, baselineContent?: string): { allowed: boolean; reason?: string };
  saveBatchManifest(manifest: BatchCoEditManifest): void;
  loadBatchManifest(batchId: string): BatchCoEditManifest | undefined;
  listBatchManifests(): BatchCoEditManifest[];
  saveSuspendedFiber(state: S2SuspendedFiberState): void;
  loadSuspendedFiber(fiberId: string): S2SuspendedFiberState | undefined;
  isFiberShredded?(fiberId: string): boolean;
  applyNoteBatch(
    items: Array<{
      noteId: string;
      baseRevision: number;
      operations: S2NoteEditOp[];
      author: "silan" | "persona";
      actorId: string;
      title?: string;
      tags?: string[];
    }>,
  ): S2PriorNoteSnapshot[];
  restoreNoteBatch(
    items: Array<{
      noteId: string;
      expectedCurrentRevision: number;
      title: string;
      tags: string[];
      blocks: S2PriorNoteSnapshot["blocks"];
    }>,
  ):
    | { status: "Restored"; restoredCount: number }
    | {
        status: "ConflictPreservedUserEdit";
        conflicts: Array<{ noteId: string; expectedRevision: number; actualRevision: number | null }>;
      };
  writeFileWithEffect(params: {
    path: string;
    content: string;
    effectId: string;
    expectedPreState: S2FileExpectedPreState;
    createParents: boolean;
    cap: CapToken;
    authorizedByHuman: boolean;
  }): Promise<{ effectId: string; state: "Confirmed" | "OutcomeUnknown"; sha256: string }>;
  undoFileEffect(effectId: string): Promise<{ status: "Undone" | "ConflictPreservedUserEdit"; conflictPath?: string }>;
  getKernelEffectState(effectId: string): string | undefined;
  emitDaemonEvent?(type: string, payload: Record<string, unknown>): void;
  nowMs?: () => number;
}

export interface CoEditStageOutcome {
  readonly status: "committed" | "suspended" | "rolled_back" | "compensation_incomplete";
  readonly batchId: string;
  readonly fiberId: string | null;
  readonly manifest: BatchCoEditManifest;
  readonly unifiedDiffs: Array<{ target: string; diff: string }>;
  readonly error?: string;
}

export function computeCoEditManifestDigest(
  manifest: Pick<
    BatchCoEditManifest,
    | "batchId"
    | "spaceId"
    | "compartmentId"
    | "actorScope"
    | "noteAuthor"
    | "actorId"
    | "botId"
    | "botCompartmentId"
    | "targetScope"
    | "authorityEpoch"
    | "mandateFingerprint"
    | "trustCellEligible"
    | "files"
    | "notes"
  >,
): string {
  const canonical = {
    batchId: manifest.batchId,
    spaceId: manifest.spaceId,
    compartmentId: manifest.compartmentId,
    actorScope: manifest.actorScope,
    noteAuthor: manifest.noteAuthor,
    actorId: manifest.actorId,
    botId: manifest.botId ?? null,
    botCompartmentId: manifest.botCompartmentId ?? null,
    targetScope: manifest.targetScope,
    authorityEpoch: manifest.authorityEpoch,
    mandateFingerprint: manifest.mandateFingerprint,
    trustCellEligible: manifest.trustCellEligible,
    files: manifest.files.map((f) => ({
      canonicalPath: f.canonicalPath,
      preassignedEffectId: f.preassignedEffectId,
      expectedPreState: f.expectedPreState,
      newContent: f.newContent,
      createParents: f.createParents,
    })),
    notes: manifest.notes.map((n) => ({
      noteId: n.noteId,
      baseRevision: n.baseRevision,
      operations: n.operations,
      title: n.title ?? null,
      tags: n.tags ?? null,
    })),
  };
  return crypto.createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

export function buildManifestMetrics(
  manifest: Pick<BatchCoEditManifest, "files" | "notes">,
): TrustCellObservedMetrics {
  const bytesChanged =
    manifest.files.reduce((acc, f) => acc + f.bytesChanged, 0) +
    manifest.notes.reduce((acc, n) => acc + n.bytesChanged, 0);
  return {
    bytesChanged,
    filesCount: manifest.files.length + manifest.notes.length,
    costUsd: 0,
    opsInWindow: 1,
  };
}

export function buildUnifiedDiffList(
  manifest: Pick<BatchCoEditManifest, "files" | "notes">,
): Array<{ target: string; diff: string }> {
  return [
    ...manifest.files.map((f) => ({ target: f.path, diff: f.unifiedDiff })),
    ...manifest.notes.map((n) => ({ target: `note:${n.noteId}`, diff: n.unifiedDiff })),
  ];
}
