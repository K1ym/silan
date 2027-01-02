import type { CapToken, Microkernel } from "../../kernel/src/index.ts";
import { S2_MAX_COEDIT_TARGETS, TrustCellEnvelopeSchema, type BatchCoEditManifest } from "../../contracts/src/index.ts";
import { checkEnvelopeDrift } from "./trust-cells-eval.ts";
import type { TrustCellStore } from "./trust-cells-store.ts";
import {
  S2_COEDIT_ACTION_CLASS,
  buildManifestMetrics,
  buildUnifiedDiffList,
  type CoEditStageOutcome,
  type S2BatchSagaBackend,
} from "./s2-coedit-types.ts";

export async function rollbackManifestLive(params: {
  manifest: BatchCoEditManifest;
  failedFileIndex: number;
  errorMessage: string;
  backend: S2BatchSagaBackend;
  kernel: Microkernel;
  now: () => number;
}): Promise<CoEditStageOutcome> {
  const { manifest, failedFileIndex, errorMessage, backend, kernel, now } = params;
  manifest.status = "rolling_back";
  manifest.updatedAtMs = now();
  backend.saveBatchManifest(manifest);

  const ambiguous = new Set<string>(manifest.ambiguousEffectIds);
  const conflicts = new Set<string>(manifest.conflictPaths);
  const toUndoIndices: number[] = [];

  for (let i = 0; i < failedFileIndex; i++) {
    const f = manifest.files[i]!;
    const st = backend.getKernelEffectState(f.preassignedEffectId);
    if (f.commitState === "confirmed" || st === "Confirmed") {
      toUndoIndices.push(i);
    } else if (st === "OutcomeUnknown" || st === "Dispatched") {
      ambiguous.add(f.preassignedEffectId);
      f.commitState = "outcome_unknown";
    } else if (st === "Prepared" || st === "Authorized") {
      kernel.cancelEffect(f.preassignedEffectId);
    }
  }

  if (failedFileIndex >= 0 && failedFileIndex < manifest.files.length) {
    const fk = manifest.files[failedFileIndex]!;
    // Read-only single-effect inspection: NEVER call global kernel.reconcileFileEffects() live!
    const stK = backend.getKernelEffectState(fk.preassignedEffectId);
    if (stK === "Confirmed") {
      toUndoIndices.push(failedFileIndex);
    } else if (stK === "OutcomeUnknown" || stK === "Dispatched" || fk.commitState === "outcome_unknown") {
      ambiguous.add(fk.preassignedEffectId);
      fk.commitState = "outcome_unknown";
    } else if (stK === "Prepared" || stK === "Authorized") {
      kernel.cancelEffect(fk.preassignedEffectId);
    }
  }

  let allFilesUndone = true;
  for (let j = toUndoIndices.length - 1; j >= 0; j--) {
    const idx = toUndoIndices[j]!;
    const f = manifest.files[idx]!;
    try {
      const res = await backend.undoFileEffect(f.preassignedEffectId);
      if (res.status === "Undone") {
        f.commitState = "undone";
      } else {
        f.commitState = "conflict";
        allFilesUndone = false;
        if (res.conflictPath) conflicts.add(res.conflictPath);
      }
    } catch {
      ambiguous.add(f.preassignedEffectId);
      allFilesUndone = false;
    }
  }

  let notesOk = true;
  if (manifest.priorNoteSnapshots.length > 0 && !manifest.notesRestored) {
    const restored = backend.restoreNoteBatch(
      manifest.priorNoteSnapshots.map((s) => ({
        noteId: s.noteId,
        batchId: manifest.batchId,
        author: manifest.noteAuthor,
        actorId: "daemon:s2_rollback",
        expectedCurrentRevision: s.newRevision,
        title: s.title,
        tags: s.tags,
        blocks: s.blocks,
      })),
    );
    if (restored.status === "Restored") {
      manifest.notesRestored = true;
    } else {
      notesOk = false;
      for (const c of restored.conflicts) conflicts.add(`note:${c.noteId}`);
    }
  }

  manifest.ambiguousEffectIds = [...ambiguous];
  manifest.conflictPaths = [...conflicts];
  manifest.status =
    allFilesUndone && notesOk && manifest.ambiguousEffectIds.length === 0
      ? "rolled_back"
      : "compensation_incomplete";
  manifest.updatedAtMs = now();
  backend.saveBatchManifest(manifest);
  backend.emitDaemonEvent?.("batch_coedit.rolled_back", {
    spaceId: manifest.spaceId,
    batchId: manifest.batchId,
    status: manifest.status,
    ambiguousEffectIds: manifest.ambiguousEffectIds,
    ...(manifest.botId ? { botId: manifest.botId } : {}),
    ...(manifest.botCompartmentId ? { botCompartmentId: manifest.botCompartmentId } : {}),
  });

  return {
    status: manifest.status,
    batchId: manifest.batchId,
    fiberId: manifest.fiberId,
    manifest,
    unifiedDiffs: buildUnifiedDiffList(manifest),
    error: errorMessage,
  };
}

export async function commitPreparedManifest(params: {
  manifest: BatchCoEditManifest;
  backend: S2BatchSagaBackend;
  kernel: Microkernel;
  trustCellStore: TrustCellStore;
  cap: CapToken;
  authorizedByHuman: boolean;
  signal?: AbortSignal;
}): Promise<CoEditStageOutcome> {
  const { manifest, backend, kernel, trustCellStore, cap, authorizedByHuman, signal } = params;
  const now = backend.nowMs ?? (() => Date.now());

  if (signal?.aborted) {
    throw new Error("S2CoEditAborted: execution cancelled before commit");
  }
  const basis = backend.validateRunBasis();
  if (!basis.ok) {
    throw new Error(`StaleRunBasis: ${basis.reason}`);
  }
  const verifyBoundGrantLive = (): { ok: true } | { ok: false; reason: string } => {
    if (!manifest.grantId || !manifest.grantVersion || authorizedByHuman) return { ok: true };
    if (!backend.verifyActiveWorkspaceGrant) {
      return { ok: false, reason: "workspace_grant_verifier_unavailable" };
    }
    return backend.verifyActiveWorkspaceGrant({
      grantId: manifest.grantId,
      grantVersion: manifest.grantVersion,
      canonicalMountRoot: manifest.targetScope,
      authorityEpoch: manifest.authorityEpoch,
      mandateFingerprint: manifest.mandateFingerprint,
      nowMs: now(),
    });
  };
  const preGrantCheck = verifyBoundGrantLive();
  if (!preGrantCheck.ok) {
    return rollbackManifestLive({
      manifest,
      failedFileIndex: -1,
      errorMessage: `StaleRunBasis: workspace grant invalidated (${preGrantCheck.reason})`,
      backend,
      kernel,
      now,
    });
  }

  if (manifest.notes.length > 0) {
    try {
      const priorSnapshots = backend.applyNoteBatch(
        manifest.notes.map((n) => ({
          noteId: n.noteId,
          batchId: manifest.batchId,
          baseRevision: n.baseRevision,
          operations: n.operations,
          author: manifest.noteAuthor,
          actorId: manifest.actorId,
          title: n.title,
          tags: n.tags,
        })),
      );
      manifest.priorNoteSnapshots = priorSnapshots;
      manifest.notesRestored = false;
      manifest.updatedAtMs = now();
      backend.saveBatchManifest(manifest);
    } catch (err) {
      manifest.status = "rolled_back";
      manifest.updatedAtMs = now();
      backend.saveBatchManifest(manifest);
      backend.emitDaemonEvent?.("batch_coedit.rolled_back", {
        spaceId: manifest.spaceId,
        batchId: manifest.batchId,
        status: "rolled_back",
        ambiguousEffectIds: [],
        ...(manifest.botId ? { botId: manifest.botId } : {}),
        ...(manifest.botCompartmentId ? { botCompartmentId: manifest.botCompartmentId } : {}),
      });
      return {
        status: "rolled_back",
        batchId: manifest.batchId,
        fiberId: manifest.fiberId,
        manifest,
        unifiedDiffs: buildUnifiedDiffList(manifest),
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  for (let i = 0; i < manifest.files.length; i++) {
    const f = manifest.files[i]!;
    if (signal?.aborted) {
      return rollbackManifestLive({
        manifest,
        failedFileIndex: i,
        errorMessage: "S2CoEditAborted during batch file commit",
        backend,
        kernel,
        now,
      });
    }
    const stepBasis = backend.validateRunBasis();
    if (!stepBasis.ok) {
      return rollbackManifestLive({
        manifest,
        failedFileIndex: i,
        errorMessage: `StaleRunBasis: ${stepBasis.reason}`,
        backend,
        kernel,
        now,
      });
    }
    const stepGrantCheck = verifyBoundGrantLive();
    if (!stepGrantCheck.ok) {
      return rollbackManifestLive({
        manifest,
        failedFileIndex: i,
        errorMessage: `StaleRunBasis: workspace grant invalidated (${stepGrantCheck.reason})`,
        backend,
        kernel,
        now,
      });
    }

    try {
      const res = await backend.writeFileWithEffect({
        path: f.canonicalPath,
        content: f.newContent,
        effectId: f.preassignedEffectId,
        expectedPreState: f.expectedPreState,
        createParents: f.createParents,
        cap,
        authorizedByHuman,
      });
      if (res.state === "OutcomeUnknown") {
        f.commitState = "outcome_unknown";
        manifest.updatedAtMs = now();
        backend.saveBatchManifest(manifest);
        return rollbackManifestLive({
          manifest,
          failedFileIndex: i,
          errorMessage: `File effect ${f.preassignedEffectId} returned OutcomeUnknown`,
          backend,
          kernel,
          now,
        });
      }
      f.commitState = "confirmed";
      manifest.updatedAtMs = now();
      backend.saveBatchManifest(manifest);
    } catch (err) {
      f.commitState = "failed";
      manifest.updatedAtMs = now();
      backend.saveBatchManifest(manifest);
      return rollbackManifestLive({
        manifest,
        failedFileIndex: i,
        errorMessage: err instanceof Error ? err.message : String(err),
        backend,
        kernel,
        now,
      });
    }
  }

  const metrics = buildManifestMetrics(manifest);
  const currentEpoch = backend.authorityEpoch();
  const skipTrustCell =
    backend.authorizationMode === "explicit_default_b" ||
    manifest.authorizationMode === "explicit_default_b";
  if (!skipTrustCell && manifest.trustCellEligible) {
    if (authorizedByHuman) {
      const evalNow = now();
      const existingCell =
        trustCellStore.findCell({
          spaceId: manifest.spaceId,
          actorScope: manifest.actorScope,
          actionClass: S2_COEDIT_ACTION_CLASS,
          targetScope: manifest.targetScope,
        }) ?? null;
      const effectiveCellForCheck = existingCell
        ? {
            ...existingCell,
            envelope: {
              ...existingCell.envelope,
              maxFilesPerAction: Math.min(S2_MAX_COEDIT_TARGETS, existingCell.envelope.maxFilesPerAction),
            },
          }
        : {
            envelope: TrustCellEnvelopeSchema.parse({}),
            opsInWindow: 0,
            windowStartMs: evalNow,
          };
      const driftCheck = checkEnvelopeDrift(effectiveCellForCheck, metrics, evalNow);
      if (driftCheck.ok) {
        const confirmedCell = trustCellStore.recordHumanConfirm({
          spaceId: manifest.spaceId,
          compartmentId: manifest.compartmentId,
          actorScope: manifest.actorScope,
          botId: manifest.botId,
          botCompartmentId: manifest.botCompartmentId,
          actionClass: S2_COEDIT_ACTION_CLASS,
          targetScope: manifest.targetScope,
          effectClass: "reversible",
          authorityEpoch: currentEpoch,
          mandateFingerprint: manifest.mandateFingerprint,
          metrics,
        });
        manifest.trustCellId = confirmedCell.id;
      } else {
        // Human one-time approval of an out-of-envelope batch (e.g. 2-file batch while trial/standing limit is 1 file)
        // never creates a scary "revoked" cell or destroys an active standing privilege.
        manifest.trustCellId = existingCell?.id ?? null;
      }
    } else if (manifest.trustCellId) {
      trustCellStore.recordAutoExec(manifest.trustCellId, metrics, currentEpoch);
    }
  }

  manifest.status = "committed";
  manifest.updatedAtMs = now();
  backend.saveBatchManifest(manifest);
  backend.emitDaemonEvent?.("batch_coedit.committed", {
    spaceId: manifest.spaceId,
    batchId: manifest.batchId,
    filesCount: manifest.files.length,
    notesCount: manifest.notes.length,
    trustCellId: manifest.trustCellId,
    ...(manifest.botId ? { botId: manifest.botId } : {}),
    ...(manifest.botCompartmentId ? { botCompartmentId: manifest.botCompartmentId } : {}),
  });

  return {
    status: "committed",
    batchId: manifest.batchId,
    fiberId: manifest.fiberId,
    manifest,
    unifiedDiffs: buildUnifiedDiffList(manifest),
  };
}
