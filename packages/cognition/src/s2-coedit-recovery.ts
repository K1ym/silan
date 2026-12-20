import type { CapToken, Microkernel } from "../../kernel/src/index.ts";
import type { TrustCellStore } from "./trust-cells-store.ts";
import { commitPreparedManifest } from "./s2-coedit-commit.ts";
import {
  computeCoEditManifestDigest,
  type CoEditStageOutcome,
  type S2BatchSagaBackend,
} from "./s2-coedit-types.ts";

export async function resumeSuspendedBatchCoEdit(params: {
  fiberId: string;
  approved: boolean;
  reason?: string;
  workerId?: string;
  backend: S2BatchSagaBackend;
  kernel: Microkernel;
  trustCellStore: TrustCellStore;
  cap: CapToken;
  signal?: AbortSignal;
}): Promise<
  | CoEditStageOutcome
  | { status: "rejected"; fiberId: string; batchId: string | null }
  | { status: "confirmed"; fiberId: string; batchId: null }
  | { status: "wake_rejected"; fiberId: string; wakeState: string; reason?: string }
> {
  const { fiberId, approved, backend, kernel, trustCellStore, cap, signal } = params;
  const now = backend.nowMs ?? (() => Date.now());

  return backend.withSpaceBatchMutex(async () => {
    const fiber = backend.loadSuspendedFiber(fiberId);
    if (!fiber || fiber.spaceId !== backend.spaceId) {
      if (backend.isFiberShredded?.(fiberId)) {
        throw new Error(`CompartmentShredded: originating compartment for fiber '${fiberId}' was crypto-shredded`);
      }
      throw new Error(`SuspendedFiberNotFound: '${fiberId}'`);
    }
    if (fiber.status !== "suspended") {
      throw new Error(`FiberAlreadySettled: '${fiberId}' is '${fiber.status}'`);
    }

    const manifest = fiber.batchId ? backend.loadBatchManifest(fiber.batchId) : undefined;
    if (fiber.kind === "batch_coedit") {
      if (!manifest || manifest.spaceId !== backend.spaceId) {
        throw new Error(`BatchManifestNotFound: '${fiber.batchId ?? "none"}'`);
      }
      if (manifest.status !== "staged") {
        throw new Error(`BatchManifestNotStaged: '${manifest.batchId}' is '${manifest.status}'`);
      }
      if (computeCoEditManifestDigest(manifest) !== manifest.manifestDigestSha256) {
        throw new Error("BatchManifestDigestMismatch");
      }
    }

    const origBotId = manifest?.botId ?? fiber.ownership.ownerBotId ?? null;
    const origBotCmp = manifest?.botCompartmentId ?? null;
    const actorCheck =
      (origBotId !== null || origBotCmp !== null) && backend.validateOriginatingActor
        ? backend.validateOriginatingActor({
            botId: origBotId,
            botCompartmentId: origBotCmp,
            filesCount: manifest?.files.length ?? 0,
            notesCount: manifest?.notes.length ?? 0,
          })
        : null;
    if (actorCheck && !actorCheck.ok && actorCheck.shredded) {
      throw new Error(`CompartmentShredded: ${actorCheck.reason}`);
    }

    if (!approved) {
      const ts = now();
      fiber.status = "rejected";
      fiber.updatedAtMs = ts;
      backend.saveSuspendedFiber(fiber);
      if (manifest) {
        manifest.status = "rejected";
        manifest.updatedAtMs = ts;
        backend.saveBatchManifest(manifest);
      }
      backend.emitDaemonEvent?.("s2.fiber_resumed", {
        spaceId: backend.spaceId,
        fiberId,
        batchId: fiber.batchId,
        approved: false,
        reason: params.reason ?? "rejected_by_human",
        ...((manifest?.botId ?? fiber.ownership.ownerBotId) ? { botId: manifest?.botId ?? fiber.ownership.ownerBotId } : {}),
        ...(manifest?.botCompartmentId ? { botCompartmentId: manifest.botCompartmentId } : {}),
      });
      return { status: "rejected", fiberId, batchId: fiber.batchId };
    }

    if (actorCheck && !actorCheck.ok) {
      const tsStale = now();
      fiber.status = "stale";
      fiber.updatedAtMs = tsStale;
      backend.saveSuspendedFiber(fiber);
      if (manifest) {
        manifest.status = "rejected";
        manifest.updatedAtMs = tsStale;
        backend.saveBatchManifest(manifest);
      }
      return { status: "wake_rejected", fiberId, wakeState: "NeedsReauthorization", reason: actorCheck.reason };
    }

    const wake = kernel.claimAndValidateWake({
      fiberId: fiber.fiberId,
      generation: fiber.generation,
      workerId: params.workerId ?? "daemon-human-resume",
      currentProgramHash: fiber.programHash,
      cap,
      kekId: backend.kekId,
    });
    if (!wake.ok) {
      fiber.status = "stale";
      fiber.updatedAtMs = now();
      backend.saveSuspendedFiber(fiber);
      return { status: "wake_rejected", fiberId, wakeState: wake.state, reason: wake.reason };
    }

    const basis = backend.validateRunBasis();
    if (!basis.ok) {
      fiber.status = "stale";
      fiber.updatedAtMs = now();
      backend.saveSuspendedFiber(fiber);
      return { status: "wake_rejected", fiberId, wakeState: "NeedsReauthorization", reason: basis.reason };
    }
    if (backend.mandateFingerprint() !== fiber.mandateFingerprint) {
      fiber.status = "stale";
      fiber.updatedAtMs = now();
      backend.saveSuspendedFiber(fiber);
      return { status: "wake_rejected", fiberId, wakeState: "NeedsReauthorization", reason: "MandateFingerprintChanged" };
    }

    const ts = now();
    fiber.status = "resumed";
    fiber.updatedAtMs = ts;
    backend.saveSuspendedFiber(fiber);
    backend.emitDaemonEvent?.("s2.fiber_resumed", {
      spaceId: backend.spaceId,
      fiberId,
      batchId: fiber.batchId,
      approved: true,
      ...((manifest?.botId ?? fiber.ownership.ownerBotId) ? { botId: manifest?.botId ?? fiber.ownership.ownerBotId } : {}),
      ...(manifest?.botCompartmentId ? { botCompartmentId: manifest.botCompartmentId } : {}),
    });

    if (!manifest) {
      return { status: "confirmed", fiberId, batchId: null };
    }

    for (const f of manifest.files) {
      await backend.preflightFile({
        path: f.path,
        newContent: f.newContent,
        expectedPreState: f.expectedPreState,
        createParents: f.createParents,
      });
    }
    for (const n of manifest.notes) {
      await backend.preflightNote(
        {
          noteId: n.noteId,
          baseRevision: n.baseRevision,
          operations: n.operations,
          title: n.title,
          tags: n.tags,
        },
        { noteAuthor: manifest.noteAuthor, actorId: manifest.actorId },
      );
    }

    manifest.status = "committing";
    manifest.updatedAtMs = now();
    backend.saveBatchManifest(manifest);

    return commitPreparedManifest({
      manifest,
      backend,
      kernel,
      trustCellStore,
      cap,
      authorizedByHuman: true,
      signal,
    });
  });
}

export async function undoBatchCoEdit(params: {
  batchId: string;
  backend: S2BatchSagaBackend;
  trustCellStore: TrustCellStore;
}): Promise<{
  status: "undone" | "undo_partial_conflict";
  alreadyUndone: boolean;
  batchId: string;
  conflictPaths: string[];
  revokedCellIds: string[];
}> {
  const { batchId, backend, trustCellStore } = params;
  const now = backend.nowMs ?? (() => Date.now());

  return backend.withSpaceBatchMutex(async () => {
    const basis = backend.validateRunBasis();
    if (!basis.ok) {
      if (basis.reason === "compartment_shredded") {
        throw new Error(`CompartmentShredded: space '${backend.spaceId}' was crypto-shredded`);
      }
      if (basis.reason === "space_archived") {
        throw new Error(`SpaceArchived: space '${backend.spaceId}' is archived`);
      }
      throw new Error(`StaleRunBasis: ${basis.reason}`);
    }
    const manifest = backend.loadBatchManifest(batchId);
    if (!manifest || manifest.spaceId !== backend.spaceId) {
      throw new Error(`BatchManifestNotFound: '${batchId}'`);
    }
    if (manifest.status === "undone" || manifest.status === "undo_partial_conflict") {
      return {
        status: manifest.status,
        alreadyUndone: true,
        batchId,
        conflictPaths: manifest.conflictPaths,
        revokedCellIds: [],
      };
    }
    if (manifest.status !== "committed") {
      throw new Error(`BatchNotUndoable: '${batchId}' is '${manifest.status}'`);
    }

    const conflicts = new Set<string>(manifest.conflictPaths);
    for (let i = manifest.files.length - 1; i >= 0; i--) {
      const f = manifest.files[i]!;
      if (f.commitState !== "confirmed") continue;
      const res = await backend.undoFileEffect(f.preassignedEffectId);
      if (res.status === "Undone") {
        f.commitState = "undone";
      } else {
        f.commitState = "conflict";
        conflicts.add(res.conflictPath ?? f.path);
      }
    }

    if (manifest.priorNoteSnapshots.length > 0 && !manifest.notesRestored) {
      const res = backend.restoreNoteBatch(
        manifest.priorNoteSnapshots.map((s) => ({
          noteId: s.noteId,
          expectedCurrentRevision: s.newRevision,
          title: s.title,
          tags: s.tags,
          blocks: s.blocks,
        })),
      );
      if (res.status === "Restored") {
        manifest.notesRestored = true;
      } else {
        for (const c of res.conflicts) conflicts.add(`note:${c.noteId}`);
      }
    }

    manifest.conflictPaths = [...conflicts];
    manifest.status = manifest.conflictPaths.length > 0 ? "undo_partial_conflict" : "undone";
    manifest.updatedAtMs = now();
    backend.saveBatchManifest(manifest);

    let revokedCellIds: string[] = [];
    if (manifest.trustCellEligible && manifest.trustCellId !== null) {
      const revoked = trustCellStore.recordOverturn({
        spaceId: manifest.spaceId,
        cellId: manifest.trustCellId,
        eventKind: "human_undo",
        authorityEpoch: backend.authorityEpoch(),
        reason: "S2 batch co-edit undone by human",
      });
      revokedCellIds = revoked.map((c) => c.id);
    }

    backend.emitDaemonEvent?.("batch_coedit.undone", {
      spaceId: manifest.spaceId,
      batchId: manifest.batchId,
      status: manifest.status,
      conflictPaths: manifest.conflictPaths,
      revokedCellIds,
      ...(manifest.botId ? { botId: manifest.botId } : {}),
      ...(manifest.botCompartmentId ? { botCompartmentId: manifest.botCompartmentId } : {}),
    });

    return {
      status: manifest.status,
      alreadyUndone: false,
      batchId: manifest.batchId,
      conflictPaths: manifest.conflictPaths,
      revokedCellIds,
    };
  });
}

/**
 * Quiescent daemon-startup Saga recovery ONLY (run immediately after `kernel.reconcileFileEffects()`).
 */
export async function recoverIncompleteBatchCoEdits(params: {
  backend: S2BatchSagaBackend;
  kernel: Microkernel;
}): Promise<Array<{ batchId: string; fromStatus: string; toStatus: string }>> {
  const { backend, kernel } = params;
  const now = backend.nowMs ?? (() => Date.now());
  const recovered: Array<{ batchId: string; fromStatus: string; toStatus: string }> = [];

  for (const manifest of backend.listBatchManifests()) {
    if (
      manifest.status !== "committing" &&
      manifest.status !== "rolling_back" &&
      manifest.status !== "compensation_incomplete"
    ) {
      continue;
    }
    const fromStatus = manifest.status;
    const ambiguous = new Set<string>();
    const conflicts = new Set<string>(manifest.conflictPaths);
    let allFilesClean = true;

    for (let i = manifest.files.length - 1; i >= 0; i--) {
      const f = manifest.files[i]!;
      if (f.commitState === "undone") continue;
      const st = backend.getKernelEffectState(f.preassignedEffectId);
      if (st === "Confirmed") {
        try {
          const res = await backend.undoFileEffect(f.preassignedEffectId);
          if (res.status === "Undone") {
            f.commitState = "undone";
          } else {
            f.commitState = "conflict";
            allFilesClean = false;
            if (res.conflictPath) conflicts.add(res.conflictPath);
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (msg.includes("EffectAlreadyUndone")) {
            f.commitState = "undone";
          } else {
            ambiguous.add(f.preassignedEffectId);
            allFilesClean = false;
          }
        }
      } else if (st === "Prepared" || st === "Authorized") {
        kernel.cancelEffect(f.preassignedEffectId);
        f.commitState = "undone";
      } else if (st === "OutcomeUnknown" || st === "Dispatched") {
        ambiguous.add(f.preassignedEffectId);
        f.commitState = "outcome_unknown";
        allFilesClean = false;
      }
    }

    let notesOk = true;
    if (manifest.priorNoteSnapshots.length > 0 && !manifest.notesRestored) {
      const res = backend.restoreNoteBatch(
        manifest.priorNoteSnapshots.map((s) => ({
          noteId: s.noteId,
          expectedCurrentRevision: s.newRevision,
          title: s.title,
          tags: s.tags,
          blocks: s.blocks,
        })),
      );
      if (res.status === "Restored") {
        manifest.notesRestored = true;
      } else {
        notesOk = false;
        for (const c of res.conflicts) conflicts.add(`note:${c.noteId}`);
      }
    }

    manifest.ambiguousEffectIds = [...ambiguous];
    manifest.conflictPaths = [...conflicts];
    manifest.status =
      allFilesClean && notesOk && manifest.ambiguousEffectIds.length === 0
        ? "rolled_back"
        : "compensation_incomplete";
    manifest.updatedAtMs = now();
    backend.saveBatchManifest(manifest);
    recovered.push({ batchId: manifest.batchId, fromStatus, toStatus: manifest.status });
  }

  return recovered;
}
