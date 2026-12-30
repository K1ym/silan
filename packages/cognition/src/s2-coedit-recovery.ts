import type { CapToken, Microkernel } from "../../kernel/src/index.ts";
import {
  WORKSPACE_GRANT_EFFECT_CLASS,
  WORKSPACE_GRANT_FILES_PATCH_BATCH_ACTION_CLASS,
  WORKSPACE_GRANT_MAIN_AGENT_ACTOR_SCOPE,
  WORKSPACE_GRANT_MAX_FINITE_EXPIRES_AT_MS,
  WorkspaceGrantDecisionSchema,
  WorkspaceGrantProposalSchema,
  WorkspaceGrantRevokeProposalSchema,
  WorkspaceGrantTermSchema,
  type WorkspaceGrantDecision,
  type WorkspaceGrantOutcome,
  type WorkspaceGrantProposal,
  type WorkspaceGrantRevokeOutcome,
  type WorkspaceGrantRevokeProposal,
  type WorkspaceGrantTerm,
} from "../../contracts/src/index.ts";
import type { TrustCellStore } from "./trust-cells-store.ts";
import { commitPreparedManifest } from "./s2-coedit-commit.ts";
import {
  computeCoEditManifestDigest,
  normalizeStaleReason,
  type CoEditStageOutcome,
  type S2BatchSagaBackend,
} from "./s2-coedit-types.ts";
import {
  computeWorkspaceGrantProposalDigest,
  computeWorkspaceGrantRevokeProposalDigest,
  validateWorkspaceGrantTerm,
} from "./workspace-grant-eval.ts";

export async function resumeSuspendedBatchCoEdit(params: {
  fiberId: string;
  approved: boolean;
  reason?: string;
  grantDecision?: WorkspaceGrantDecision;
  workerId?: string;
  backend: S2BatchSagaBackend;
  kernel: Microkernel;
  trustCellStore: TrustCellStore;
  cap: CapToken;
  signal?: AbortSignal;
}): Promise<
  | CoEditStageOutcome
  | { status: "rejected"; fiberId: string; batchId: string | null }
  | {
      status: "confirmed";
      fiberId: string;
      batchId: null;
      grantOutcome?: WorkspaceGrantOutcome;
      grantRevokeOutcome?: WorkspaceGrantRevokeOutcome;
      /** Internal post-mutex handoff so lockless 3-step revocation runs strictly outside `withSpaceBatchMutex`. */
      pendingRevokeProposal?: WorkspaceGrantRevokeProposal;
    }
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
    if (fiber.status === "stale") {
      return {
        status: "wake_rejected",
        fiberId,
        wakeState: "NeedsReauthorization",
        reason: normalizeStaleReason(fiber.staleReason) ?? "FiberStale",
      };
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
      if (params.grantDecision !== undefined) {
        throw new Error("ValidationError: grantDecision cannot be provided when approved is false");
      }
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
      fiber.staleReason = normalizeStaleReason(actorCheck.reason);
      fiber.updatedAtMs = tsStale;
      backend.saveSuspendedFiber(fiber);
      if (manifest) {
        manifest.status = "rejected";
        manifest.updatedAtMs = tsStale;
        backend.saveBatchManifest(manifest);
      }
      return { status: "wake_rejected", fiberId, wakeState: "NeedsReauthorization", reason: actorCheck.reason };
    }

    const preBasis = backend.validateRunBasis();
    if (!preBasis.ok) {
      fiber.status = "stale";
      fiber.staleReason = normalizeStaleReason(preBasis.reason);
      fiber.updatedAtMs = now();
      backend.saveSuspendedFiber(fiber);
      return { status: "wake_rejected", fiberId, wakeState: "NeedsReauthorization", reason: preBasis.reason };
    }

    const epochMatches = backend.authorityEpoch() === fiber.authorityEpoch;
    if (epochMatches && backend.mandateFingerprint() !== fiber.mandateFingerprint) {
      fiber.status = "stale";
      fiber.staleReason = "MandateFingerprintChanged";
      fiber.updatedAtMs = now();
      backend.saveSuspendedFiber(fiber);
      return { status: "wake_rejected", fiberId, wakeState: "NeedsReauthorization", reason: "MandateFingerprintChanged" };
    }

    // S3 pre-wake validation of explicit standing grant entrustment/revocation decisions (zero writes before CAS).
    let validatedProposal: WorkspaceGrantProposal | null = null;
    let validatedRevokeProposal: WorkspaceGrantRevokeProposal | null = null;
    let alreadyRevokedOutcome: WorkspaceGrantRevokeOutcome | null = null;
    const hasRevokeProposal = fiber.grantRevokeProposal != null;
    if (hasRevokeProposal) {
      if (params.grantDecision === undefined) {
        throw new Error("GrantRevokeDecisionRequired: confirming a directory grant revocation requires grantDecision with mode 'revoke'");
      }
      const parsedRevokeDecision = WorkspaceGrantDecisionSchema.safeParse(params.grantDecision);
      if (!parsedRevokeDecision.success) {
        throw new Error(
          `ValidationError: invalid grantDecision (${parsedRevokeDecision.error.issues[0]?.message ?? "invalid"})`,
        );
      }
      if (parsedRevokeDecision.data.mode !== "revoke") {
        throw new Error("GrantDecisionModeMismatch: directory grant revocation confirmation requires grantDecision.mode 'revoke'");
      }
      if (fiber.kind !== "confirmation" || fiber.batchId !== null || manifest !== undefined) {
        throw new Error("GrantRevokeProposalInvalid: directory grant revocation proposal is only valid on confirmation fibers");
      }
      if (backend.authorizationMode !== "explicit_default_b") {
        throw new Error("SovereignGateDenied: standing workspace grants are disabled");
      }
      if (backend.ownerGrantEligible !== true || backend.isExplicitDefaultBEligible?.() !== true) {
        throw new Error("SovereignGateDenied: revoking a directory grant requires verified owner human authority in an active personal space");
      }
      const parsedRevoke = WorkspaceGrantRevokeProposalSchema.safeParse(fiber.grantRevokeProposal);
      if (!parsedRevoke.success) {
        throw new Error("GrantProposalInvalid: stored workspace grant revocation proposal failed schema validation");
      }
      const proposal = parsedRevoke.data;
      const expectedDigest = computeWorkspaceGrantRevokeProposalDigest({
        spaceId: proposal.spaceId,
        ownerActorId: proposal.ownerActorId,
        actorScope: proposal.actorScope,
        actionClass: proposal.actionClass,
        effectClass: proposal.effectClass,
        grantId: proposal.grantId,
        expectedGrantVersion: proposal.expectedGrantVersion,
        canonicalMountRoot: proposal.canonicalMountRoot,
        term: proposal.term,
        authorityEpoch: proposal.authorityEpoch,
        mandateFingerprint: proposal.mandateFingerprint,
      });
      if (
        expectedDigest !== proposal.proposalDigestSha256 ||
        params.grantDecision.proposalDigestSha256 !== proposal.proposalDigestSha256
      ) {
        throw new Error("GrantProposalDigestMismatch: grantDecision digest does not match server revoke proposal");
      }
      if (
        proposal.spaceId !== backend.spaceId ||
        proposal.ownerActorId !== backend.actorId ||
        proposal.actorScope !== WORKSPACE_GRANT_MAIN_AGENT_ACTOR_SCOPE ||
        proposal.actionClass !== WORKSPACE_GRANT_FILES_PATCH_BATCH_ACTION_CLASS ||
        proposal.effectClass !== WORKSPACE_GRANT_EFFECT_CLASS ||
        proposal.authorityEpoch !== fiber.authorityEpoch ||
        proposal.mandateFingerprint !== fiber.mandateFingerprint
      ) {
        throw new Error("GrantProposalScopeMismatch: revoke proposal scope or authority basis diverged from active space/fiber");
      }
      if (!backend.getWorkspaceGrantById || !backend.findActiveWorkspaceGrant) {
        throw new Error("WorkspaceGrantStoreDisabled: standing grant lookup is unavailable");
      }
      const checkNow = now();
      const targetGrant = backend.getWorkspaceGrantById(proposal.grantId);
      const liveActiveOnRoot = backend.findActiveWorkspaceGrant(proposal.canonicalMountRoot);
      const targetMatchesExpectedActive = Boolean(
        targetGrant &&
          targetGrant.spaceId === backend.spaceId &&
          targetGrant.canonicalMountRoot === proposal.canonicalMountRoot &&
          targetGrant.status === "active" &&
          targetGrant.grantVersion === proposal.expectedGrantVersion,
      );
      if (targetMatchesExpectedActive) {
        validatedRevokeProposal = proposal;
      } else if (
        liveActiveOnRoot &&
        (liveActiveOnRoot.id !== proposal.grantId || liveActiveOnRoot.grantVersion !== proposal.expectedGrantVersion)
      ) {
        fiber.status = "stale";
        fiber.staleReason = "GrantSupersededByReentrust";
        fiber.updatedAtMs = checkNow;
        backend.saveSuspendedFiber(fiber);
        return {
          status: "wake_rejected",
          fiberId,
          wakeState: "NeedsReauthorization",
          reason: "GrantSupersededByReentrust",
        };
      } else if (
        targetGrant &&
        targetGrant.spaceId === backend.spaceId &&
        targetGrant.canonicalMountRoot === proposal.canonicalMountRoot &&
        (targetGrant.status === "revoked" || targetGrant.status === "expired")
      ) {
        alreadyRevokedOutcome = {
          status: "already_revoked",
          grantId: targetGrant.id,
          grantVersion: targetGrant.grantVersion,
          canonicalMountRoot: targetGrant.canonicalMountRoot,
        };
      } else {
        fiber.status = "stale";
        fiber.staleReason = "WorkspaceGrantNotFound";
        fiber.updatedAtMs = checkNow;
        backend.saveSuspendedFiber(fiber);
        return {
          status: "wake_rejected",
          fiberId,
          wakeState: "NeedsReauthorization",
          reason: "WorkspaceGrantNotFound",
        };
      }
    } else if (params.grantDecision !== undefined) {
      const parsedDecision = WorkspaceGrantDecisionSchema.safeParse(params.grantDecision);
      if (!parsedDecision.success) {
        throw new Error(
          `ValidationError: invalid grantDecision (${parsedDecision.error.issues[0]?.message ?? "invalid"})`,
        );
      }
      const decision = parsedDecision.data;
      if (decision.mode === "revoke") {
        throw new Error("GrantRevokeProposalMissing: suspended confirmation has no server-derived directory grant revocation proposal");
      }
      if (fiber.approvalHorizon?.kind === "irreversible_immediate") {
        throw new Error(
          "GrantIrreversibleOverrideForbidden: irreversible_immediate confirmations forbid standing grant decisions or term overrides",
        );
      }
      if (backend.authorizationMode !== "explicit_default_b") {
        throw new Error("SovereignGateDenied: standing workspace grants are disabled");
      }
      if (backend.ownerGrantEligible !== true || backend.isExplicitDefaultBEligible?.() !== true) {
        throw new Error("SovereignGateDenied: entrusting a directory grant requires verified owner human authority in an active personal space");
      }
      const rawProposal =
        fiber.kind === "batch_coedit"
          ? (manifest?.grantProposal ?? fiber.grantProposal ?? null)
          : (fiber.grantProposal ?? null);
      if (!rawProposal) {
        throw new Error("GrantProposalMissing: suspended confirmation has no server-derived workspace grant proposal");
      }
      if (
        manifest?.grantProposal &&
        fiber.grantProposal &&
        manifest.grantProposal.proposalDigestSha256 !== fiber.grantProposal.proposalDigestSha256
      ) {
        throw new Error("GrantProposalDigestMismatch: fiber and batch manifest grant proposals diverged");
      }
      const parsedProposal = WorkspaceGrantProposalSchema.safeParse(rawProposal);
      if (!parsedProposal.success) {
        throw new Error("GrantProposalInvalid: stored workspace grant proposal failed schema validation");
      }
      const proposal = parsedProposal.data;
      const expectedDigest = computeWorkspaceGrantProposalDigest({
        spaceId: proposal.spaceId,
        ownerActorId: proposal.ownerActorId,
        actorScope: proposal.actorScope,
        actionClass: proposal.actionClass,
        effectClass: proposal.effectClass,
        canonicalMountRoot: proposal.canonicalMountRoot,
        authorityEpoch: proposal.authorityEpoch,
        mandateFingerprint: proposal.mandateFingerprint,
        term: proposal.term,
      });
      if (
        expectedDigest !== proposal.proposalDigestSha256 ||
        decision.proposalDigestSha256 !== proposal.proposalDigestSha256
      ) {
        throw new Error("GrantProposalDigestMismatch: grantDecision digest does not match server proposal");
      }
      if (
        proposal.spaceId !== backend.spaceId ||
        proposal.ownerActorId !== backend.actorId ||
        proposal.actorScope !== WORKSPACE_GRANT_MAIN_AGENT_ACTOR_SCOPE ||
        proposal.actionClass !== WORKSPACE_GRANT_FILES_PATCH_BATCH_ACTION_CLASS ||
        proposal.effectClass !== WORKSPACE_GRANT_EFFECT_CLASS
      ) {
        throw new Error("GrantProposalScopeMismatch: proposal scope does not match active space or owner");
      }
      if (
        proposal.authorityEpoch !== fiber.authorityEpoch ||
        proposal.mandateFingerprint !== fiber.mandateFingerprint
      ) {
        throw new Error("GrantProposalScopeMismatch: proposal authority basis diverged from suspended fiber");
      }
      if (decision.mode === "once") {
        // Explicit C-3 in-place downgrade to single-turn execution: commit batch ONLY, zero standing grant created.
        validatedProposal = null;
      } else {
        const checkNow = now();
        let effectiveTerm: WorkspaceGrantTerm = proposal.term;
        if (decision.overrideTerm !== undefined) {
          const parsedOverride = WorkspaceGrantTermSchema.safeParse(decision.overrideTerm);
          if (!parsedOverride.success) {
            throw new Error("ValidationError: overrideTerm failed WorkspaceGrantTermSchema validation");
          }
          if (
            parsedOverride.data.kind === "finite" &&
            parsedOverride.data.expiresAtMs > WORKSPACE_GRANT_MAX_FINITE_EXPIRES_AT_MS
          ) {
            throw new Error("ValidationError: overrideTerm expiresAtMs exceeds WORKSPACE_GRANT_MAX_FINITE_EXPIRES_AT_MS");
          }
          if (parsedOverride.data.kind === "finite" && parsedOverride.data.expiresAtMs <= checkNow) {
            throw new Error("GrantProposalExpired: workspace grant overrideTerm is already expired relative to server clock");
          }
          const overrideValid = validateWorkspaceGrantTerm(
            { term: parsedOverride.data, grantedAtMs: Math.min(fiber.createdAtMs, checkNow) },
            checkNow,
          );
          if (!overrideValid.ok) {
            throw new Error(`GrantProposalExpired: workspace grant overrideTerm is invalid (${overrideValid.reason})`);
          }
          effectiveTerm = parsedOverride.data;
        } else {
          const termValid = validateWorkspaceGrantTerm(
            { term: proposal.term, grantedAtMs: Math.min(fiber.createdAtMs, checkNow) },
            checkNow,
          );
          if (!termValid.ok) {
            throw new Error(`GrantProposalExpired: workspace grant proposal term is invalid (${termValid.reason})`);
          }
        }
        if (!backend.isActiveCanonicalMountRoot?.(proposal.canonicalMountRoot)) {
          throw new Error(`GrantMountRootNotMounted: '${proposal.canonicalMountRoot}' is not an active mounted folder`);
        }
        if (manifest) {
          if (
            manifest.explicitOnceEligible !== true ||
            manifest.notes.length > 0 ||
            manifest.files.length < 1 ||
            manifest.targetScope !== proposal.canonicalMountRoot
          ) {
            throw new Error("GrantProposalScopeMismatch: batch manifest is not eligible for single-directory grant");
          }
        }
        if (!backend.createWorkspaceGrantFromProposal) {
          throw new Error("WorkspaceGrantStoreDisabled: standing grant persistence is unavailable");
        }
        if (decision.overrideTerm !== undefined) {
          const { approvalHorizon: _dropHorizon, ...proposalWithoutHorizon } = proposal;
          validatedProposal = WorkspaceGrantProposalSchema.parse({
            ...proposalWithoutHorizon,
            term: effectiveTerm,
          });
        } else {
          validatedProposal = proposal;
        }
      }
    }

    if (signal?.aborted) {
      throw new Error("S2CoEditAborted: execution cancelled before commit");
    }

    // Preflight files & notes BEFORE consuming Ring-0 wake so version conflicts do not burn the wake
    // or mutate fiber/manifest state, preserving the rejection path and preventing stale-baseline execution.
    if (manifest && epochMatches) {
      for (const f of manifest.files) {
        const pre = await backend.preflightFile({
          path: f.path,
          newContent: f.newContent,
          expectedPreState: f.expectedPreState,
          createParents: f.createParents,
        });
        if (pre.canonicalPath !== f.canonicalPath) {
          throw new Error(`PreStateMismatch: canonical path drifted for '${f.path}'`);
        }
        const existingEffState = backend.getKernelEffectState(f.preassignedEffectId);
        if (existingEffState === "OutcomeUnknown" || existingEffState === "Dispatched") {
          throw new Error(
            `PreStateMismatch: preassigned effect '${f.preassignedEffectId}' is already in state ${existingEffState}`,
          );
        }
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
    }

    if (signal?.aborted) {
      throw new Error("S2CoEditAborted: execution cancelled before commit");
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
      fiber.staleReason = normalizeStaleReason(wake.reason ?? wake.state);
      fiber.updatedAtMs = now();
      backend.saveSuspendedFiber(fiber);
      return { status: "wake_rejected", fiberId, wakeState: wake.state, reason: wake.reason };
    }

    const basis = backend.validateRunBasis();
    if (!basis.ok) {
      fiber.status = "stale";
      fiber.staleReason = normalizeStaleReason(basis.reason);
      fiber.updatedAtMs = now();
      backend.saveSuspendedFiber(fiber);
      return { status: "wake_rejected", fiberId, wakeState: "NeedsReauthorization", reason: basis.reason };
    }
    if (backend.mandateFingerprint() !== fiber.mandateFingerprint) {
      fiber.status = "stale";
      fiber.staleReason = "MandateFingerprintChanged";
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
      if (alreadyRevokedOutcome) {
        return { status: "confirmed", fiberId, batchId: null, grantRevokeOutcome: alreadyRevokedOutcome };
      }
      if (validatedRevokeProposal) {
        return { status: "confirmed", fiberId, batchId: null, pendingRevokeProposal: validatedRevokeProposal };
      }
      if (validatedProposal && backend.createWorkspaceGrantFromProposal) {
        let grantOutcome: WorkspaceGrantOutcome;
        try {
          grantOutcome = backend.createWorkspaceGrantFromProposal({
            proposal: validatedProposal,
            sourceFiberId: fiberId,
            sourceBatchId: null,
          });
        } catch (err) {
          grantOutcome = {
            status: "failed",
            reason: (err instanceof Error ? err.message : String(err)).slice(0, 500) || "grant_persist_failed",
          };
        }
        return { status: "confirmed", fiberId, batchId: null, grantOutcome };
      }
      return { status: "confirmed", fiberId, batchId: null };
    }

    manifest.status = "committing";
    manifest.updatedAtMs = now();
    backend.saveBatchManifest(manifest);

    const commitOutcome = await commitPreparedManifest({
      manifest,
      backend,
      kernel,
      trustCellStore,
      cap,
      authorizedByHuman: true,
      signal,
    });
    if (commitOutcome.status === "committed" && validatedProposal && backend.createWorkspaceGrantFromProposal) {
      let grantOutcome: WorkspaceGrantOutcome;
      try {
        grantOutcome = backend.createWorkspaceGrantFromProposal({
          proposal: validatedProposal,
          sourceFiberId: fiberId,
          sourceBatchId: manifest.batchId,
        });
      } catch (err) {
        grantOutcome = {
          status: "failed",
          reason: (err instanceof Error ? err.message : String(err)).slice(0, 500) || "grant_persist_failed",
        };
      }
      return { ...commitOutcome, grantOutcome };
    }
    return commitOutcome;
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
      const undoAuthor = backend.actorId.startsWith("human:") ? "user" : manifest.noteAuthor;
      const res = backend.restoreNoteBatch(
        manifest.priorNoteSnapshots.map((s) => ({
          noteId: s.noteId,
          batchId: manifest.batchId,
          author: undoAuthor,
          actorId: backend.actorId,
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
          batchId: manifest.batchId,
          author: manifest.noteAuthor,
          actorId: "daemon:s2_rollback",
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
