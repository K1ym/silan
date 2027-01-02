import crypto from "node:crypto";
import { createTwoFilesPatch } from "diff";
import type { CapToken, Microkernel } from "../../kernel/src/index.ts";
import {
  BatchCoEditManifestSchema,
  S2FilesPatchBatchInputSchema,
  S2SuspendedFiberStateSchema,
  S2_MAX_COEDIT_TARGETS,
  WORKSPACE_GRANT_EFFECT_CLASS,
  WORKSPACE_GRANT_FILES_PATCH_BATCH_ACTION_CLASS,
  WORKSPACE_GRANT_MAIN_AGENT_ACTOR_SCOPE,
  WorkspaceGrantProposalSchema,
  type BatchCoEditFileRecord,
  type BatchCoEditManifest,
  type BatchCoEditNoteRecord,
  type S2FilesPatchBatchInput,
  type WorkspaceGrant,
  type WorkspaceGrantProposal,
} from "../../contracts/src/index.ts";
import { evaluateTrustCell } from "./trust-cells-eval.ts";
import type { TrustCellStore } from "./trust-cells-store.ts";
import {
  computeWorkspaceGrantProposalDigest,
  evaluateWorkspaceGrant,
  resolveWorkspaceGrantTerm,
} from "./workspace-grant-eval.ts";
import { commitPreparedManifest } from "./s2-coedit-commit.ts";
import { resolveBatchFilePatch } from "./s2-file-patch.ts";
import {
  S2_COEDIT_ACTION_CLASS,
  S2_COEDIT_DEFAULT_PRESTATE_BUDGET_BYTES,
  S2_COEDIT_PROGRAM_HASH,
  buildManifestMetrics,
  buildUnifiedDiffList,
  computeCoEditManifestDigest,
  isExplicitSingleFolderFileBatchEligible,
  type CoEditStageOutcome,
  type S2BatchSagaBackend,
} from "./s2-coedit-types.ts";

export * from "./s2-coedit-types.ts";
export * from "./s2-coedit-recovery.ts";

export async function stageOrExecuteCoEditBatch(params: {
  input: S2FilesPatchBatchInput;
  backend: S2BatchSagaBackend;
  kernel: Microkernel;
  trustCellStore: TrustCellStore;
  cap: CapToken;
  forceAsk?: boolean;
  ineligibleReason?: string;
  signal?: AbortSignal;
}): Promise<CoEditStageOutcome> {
  const parsed = S2FilesPatchBatchInputSchema.parse(params.input);
  const { backend, kernel, trustCellStore, cap, signal } = params;
  const now = backend.nowMs ?? (() => Date.now());

  return backend.withSpaceBatchMutex(async () => {
    if (signal?.aborted) throw new Error("S2CoEditAborted");
    const basis = backend.validateRunBasis();
    if (!basis.ok) throw new Error(`StaleRunBasis: ${basis.reason}`);

    const batchId = `bco_${crypto.randomBytes(8).toString("hex")}`;
    const rawBudget = backend.prestateBudgetBytes();
    const budgetBytes =
      typeof rawBudget === "number" && Number.isFinite(rawBudget) && rawBudget >= 0
        ? rawBudget
        : S2_COEDIT_DEFAULT_PRESTATE_BUDGET_BYTES;
    const seenPaths = new Set<string>();
    const seenNotes = new Set<string>();
    const mountRoots = new Set<string>();
    const fileRecords: BatchCoEditFileRecord[] = [];
    const noteRecords: BatchCoEditNoteRecord[] = [];
    let hasOversize = false;

    const summaryLeak = backend.inspectOutboundLeak(parsed.summary, "batch:summary");
    if (!summaryLeak.allowed) {
      throw new Error(`SecretLeakBlocked: ${summaryLeak.reason ?? "secret detected in batch summary"}`);
    }

    for (let i = 0; i < parsed.files.length; i++) {
      const patch = parsed.files[i]!;
      const pathLeak = backend.inspectOutboundLeak(patch.path, patch.path);
      if (!pathLeak.allowed) {
        throw new Error(`SecretLeakBlocked: ${pathLeak.reason ?? "secret detected in batch file path"}`);
      }
      const pre = await backend.preflightFile(patch);
      if (seenPaths.has(pre.canonicalPath)) {
        throw new Error(`DuplicateBatchTarget: file '${patch.path}' appears multiple times in one batch`);
      }
      seenPaths.add(pre.canonicalPath);
      mountRoots.add(pre.mountRoot);
      const resolved = resolveBatchFilePatch({
        path: patch.path,
        currentExisted: pre.currentExisted,
        currentContent: pre.currentContent,
        patch,
      });
      if (resolved.mode === "full") {
        const contentLeak = backend.inspectOutboundLeak(`${patch.path}\n${resolved.newContent}`, patch.path);
        if (!contentLeak.allowed) {
          throw new Error(`SecretLeakBlocked: ${contentLeak.reason ?? "secret detected in batch file patch"}`);
        }
      } else {
        if (resolved.insertedText) {
          const insLeak = backend.inspectOutboundLeak(resolved.insertedText, patch.path);
          if (!insLeak.allowed) {
            throw new Error(`SecretLeakBlocked: ${insLeak.reason ?? "secret detected in batch file patch"}`);
          }
        }
        const spliceLeak = backend.inspectOutboundLeak(resolved.newContent, patch.path, resolved.untouchedBaseline);
        if (!spliceLeak.allowed) {
          throw new Error(`SecretLeakBlocked: ${spliceLeak.reason ?? "secret detected in batch file patch"}`);
        }
      }
      const preBytes = Buffer.byteLength(pre.currentContent, "utf8");
      const newBytes = Buffer.byteLength(resolved.newContent, "utf8");
      if (preBytes > budgetBytes || newBytes > budgetBytes || resolved.bytesChanged > budgetBytes) {
        hasOversize = true;
      }
      const rawDiff = createTwoFilesPatch(
        `a/${patch.path}`,
        `b/${patch.path}`,
        pre.currentContent,
        resolved.newContent,
        undefined,
        undefined,
        { context: 3 },
      ).slice(0, 512 * 1024);
      const unifiedDiff = backend.redactDiffText ? backend.redactDiffText(rawDiff) : rawDiff;
      fileRecords.push({
        path: patch.path,
        canonicalPath: pre.canonicalPath,
        preassignedEffectId: `eff_s2b_${batchId}_f${i}`,
        expectedPreState: patch.expectedPreState,
        newContent: resolved.newContent,
        createParents: patch.createParents,
        unifiedDiff,
        bytesChanged: resolved.bytesChanged,
        commitState: "pending",
      });
    }

    for (const patch of parsed.notes) {
      if (seenNotes.has(patch.noteId)) {
        throw new Error(`DuplicateBatchTarget: note '${patch.noteId}' appears multiple times in one batch`);
      }
      seenNotes.add(patch.noteId);
      const pre = await backend.preflightNote(patch);
      const noteLeakSample = [
        pre.previewRendered,
        patch.title ?? "",
        ...(patch.tags ?? []),
        ...patch.operations.flatMap((op) => [
          "id" in op && typeof op.id === "string" ? op.id : "",
          "content" in op && typeof op.content === "string" ? op.content : "",
          "sourceRef" in op && typeof op.sourceRef === "string" ? op.sourceRef : "",
        ]),
      ]
        .filter((s) => s.length > 0)
        .join("\n");
      const leak = backend.inspectOutboundLeak(noteLeakSample, `note:${patch.noteId}`);
      if (!leak.allowed) {
        throw new Error(`SecretLeakBlocked: ${leak.reason ?? "secret detected in batch note patch"}`);
      }
      if (pre.bytesChanged > budgetBytes) {
        hasOversize = true;
      }
      const rawDiff = createTwoFilesPatch(
        `a/note/${patch.noteId}`,
        `b/note/${patch.noteId}`,
        pre.currentRendered,
        pre.previewRendered,
        undefined,
        undefined,
        { context: 3 },
      ).slice(0, 512 * 1024);
      const unifiedDiff = backend.redactDiffText ? backend.redactDiffText(rawDiff) : rawDiff;
      noteRecords.push({
        noteId: patch.noteId,
        baseRevision: patch.baseRevision,
        operations: patch.operations,
        title: patch.title,
        tags: patch.tags,
        unifiedDiff,
        bytesChanged: pre.bytesChanged,
      });
    }

    const totalTargets = fileRecords.length + noteRecords.length;
    const isCrossMount = mountRoots.size > 1;
    const isExplicitDefaultB = backend.authorizationMode === "explicit_default_b";
    // Evaluated independently of legacy `trustCellEligible` for S1/S2/S3 single-folder pure-file scope.
    const explicitOnceEligible = isExplicitSingleFolderFileBatchEligible({
      backend,
      filesCount: fileRecords.length,
      notesCount: noteRecords.length,
      mountRootCount: mountRoots.size,
      hasOversize,
      ineligibleReason: params.ineligibleReason,
      forceAsk: params.forceAsk,
      maxTargets: S2_MAX_COEDIT_TARGETS,
    });
    const trustCellEligible =
      !isExplicitDefaultB &&
      !isCrossMount &&
      !hasOversize &&
      totalTargets <= S2_MAX_COEDIT_TARGETS &&
      !params.ineligibleReason;

    const singleMountRoot = mountRoots.size === 1 ? [...mountRoots][0]! : null;
    const targetScope = isCrossMount
      ? `multi_mount:${backend.spaceId}`
      : singleMountRoot !== null
        ? singleMountRoot
        : `notes:${backend.spaceId}`;

    const authorityEpoch = backend.authorityEpoch();
    const mandateFingerprint = backend.mandateFingerprint();
    const metrics = buildManifestMetrics({ files: fileRecords, notes: noteRecords });
    const existingCell = trustCellEligible
      ? (trustCellStore.findCell({
          spaceId: backend.spaceId,
          actorScope: backend.actorScope,
          actionClass: S2_COEDIT_ACTION_CLASS,
          targetScope,
        }) ?? null)
      : null;

    let decision: "AUTO_EXECUTE" | "ASK" = "ASK";
    let activeGrant: WorkspaceGrant | null = null;
    let effectiveCommitCap: CapToken = cap;
    let grantProposal: WorkspaceGrantProposal | null = null;
    const evalNow = now();

    if (singleMountRoot) {
      backend.noteActiveRunGrantScope?.({ canonicalMountRoot: singleMountRoot });
    }
    if (isExplicitDefaultB) {
      const evalCtx = backend.getWorkspaceGrantEvalContext?.();
      const candidateGrant =
        singleMountRoot && backend.findActiveWorkspaceGrant
          ? (backend.findActiveWorkspaceGrant(singleMountRoot) ?? null)
          : null;
      if (evalCtx) {
        const grantEval = evaluateWorkspaceGrant({
          authorizationMode: "explicit_default_b",
          isUnrestrictedHuman: evalCtx.isUnrestrictedHuman,
          callerActorId: evalCtx.callerActorId,
          batchActorId: backend.actorId,
          actorScope: backend.actorScope,
          botId: backend.botId,
          botCompartmentId: backend.botCompartmentId,
          spaceId: backend.spaceId,
          compartmentId: backend.compartmentId,
          spaceKind: evalCtx.spaceKind,
          spaceStatus: evalCtx.spaceStatus,
          spaceLifecycleState: evalCtx.spaceLifecycleState,
          spaceArchivedAtMs: evalCtx.spaceArchivedAtMs,
          compartmentShredded: evalCtx.compartmentShredded,
          clockTrapped: evalCtx.clockTrapped,
          actionClass: S2_COEDIT_ACTION_CLASS,
          effectClass: "reversible",
          filesCount: fileRecords.length,
          notesCount: noteRecords.length,
          mountRootCount: mountRoots.size,
          canonicalMountRoot: singleMountRoot,
          maxTargets: S2_MAX_COEDIT_TARGETS,
          hasOversize,
          forceAsk: params.forceAsk,
          ineligibleReason: params.ineligibleReason,
          budgetExhausted: evalCtx.budgetExhausted,
          currentAuthorityEpoch: authorityEpoch,
          currentMandateFingerprint: mandateFingerprint,
          nowMs: evalNow,
          grant: candidateGrant,
        });
        if (grantEval.decision === "AUTO_EXECUTE" && candidateGrant && backend.attenuateBatchCapForGrant) {
          const att = backend.attenuateBatchCapForGrant({
            baseCap: cap,
            grant: candidateGrant,
            nowMs: evalNow,
          });
          if (att.ok) {
            decision = "AUTO_EXECUTE";
            activeGrant = candidateGrant;
            effectiveCommitCap = att.cap;
            backend.noteActiveRunGrantScope?.({
              grantId: candidateGrant.id,
              canonicalMountRoot: singleMountRoot,
            });
          }
        }
      }

      // S3 C1: derive read-only standing grant proposal ONLY when explicitly requested with a valid explicit term.
      // Missing/invalid `requestedTerm` fails closed to ordinary once-only ASK (never coerces to `until_revoked`).
      if (
        decision === "ASK" &&
        parsed.proposeDirectoryGrant === true &&
        explicitOnceEligible &&
        evalCtx &&
        !evalCtx.compartmentShredded &&
        !evalCtx.clockTrapped &&
        !evalCtx.budgetExhausted &&
        singleMountRoot !== null
      ) {
        const termRes = resolveWorkspaceGrantTerm({
          requestedTerm: parsed.requestedTerm,
          nowMs: evalNow,
        });
        if (termRes.ok) {
          const proposalBase = {
            spaceId: backend.spaceId,
            ownerActorId: evalCtx.callerActorId,
            actorScope: WORKSPACE_GRANT_MAIN_AGENT_ACTOR_SCOPE,
            actionClass: WORKSPACE_GRANT_FILES_PATCH_BATCH_ACTION_CLASS,
            effectClass: WORKSPACE_GRANT_EFFECT_CLASS,
            canonicalMountRoot: singleMountRoot,
            authorityEpoch,
            mandateFingerprint,
            term: termRes.term,
          };
          grantProposal = WorkspaceGrantProposalSchema.parse({
            ...proposalBase,
            proposalDigestSha256: computeWorkspaceGrantProposalDigest(proposalBase),
          });
        }
      }
    } else if (trustCellEligible) {
      const clampedCell = existingCell
        ? {
            ...existingCell,
            envelope: {
              ...existingCell.envelope,
              maxFilesPerAction: Math.min(S2_MAX_COEDIT_TARGETS, existingCell.envelope.maxFilesPerAction),
            },
          }
        : null;
      const evalRes = evaluateTrustCell({
        effectClass: "reversible",
        cell: clampedCell,
        currentAuthorityEpoch: authorityEpoch,
        currentMandateFingerprint: mandateFingerprint,
        metrics,
        nowMs: evalNow,
      });
      // Out-of-envelope S2 co-edit batches (e.g. 2 files while trial/standing cell limit is 1 file)
      // simply fall back to one-time human confirmation (ASK) without revoking an active standing privilege.
      if (evalRes.transition && existingCell && evalRes.transition.eventKind !== "drift_revoked") {
        trustCellStore.applyTransition(existingCell.id, evalRes.transition, metrics, authorityEpoch);
      }
      if (!params.forceAsk && evalRes.decision === "AUTO_EXECUTE" && existingCell) {
        decision = "AUTO_EXECUTE";
      }
    }

    const ts = now();
    const fiberId = decision === "ASK" ? `fib_s2_${crypto.randomBytes(8).toString("hex")}` : null;
    const manifestCore = {
      manifestVersion: 1 as const,
      batchId,
      spaceId: backend.spaceId,
      compartmentId: backend.compartmentId,
      summary: parsed.summary,
      fiberId,
      fiberGeneration: 1,
      programHash: S2_COEDIT_PROGRAM_HASH,
      actorScope: backend.actorScope,
      noteAuthor: backend.noteAuthor,
      actorId: backend.actorId,
      botId: backend.botId,
      botCompartmentId: backend.botCompartmentId,
      targetScope,
      authorityEpoch,
      mandateFingerprint,
      trustCellEligible,
      trustCellId: trustCellEligible ? (existingCell?.id ?? null) : null,
      ...(isExplicitDefaultB
        ? {
            authorizationMode: "explicit_default_b" as const,
            explicitOnceEligible,
            ...(activeGrant ? { grantId: activeGrant.id, grantVersion: activeGrant.grantVersion } : {}),
            ...(grantProposal ? { grantProposal } : {}),
          }
        : {}),
      status: (decision === "ASK" ? "staged" : "committing") as BatchCoEditManifest["status"],
      files: fileRecords,
      notes: noteRecords,
      priorNoteSnapshots: [],
      notesRestored: false,
      ambiguousEffectIds: [],
      conflictPaths: [],
      ownership: {
        ownerSpaceId: backend.spaceId,
        ownerBotId: backend.botId,
        runId: backend.runId,
      },
      createdAtMs: ts,
      updatedAtMs: ts,
    };
    const manifest = BatchCoEditManifestSchema.parse({
      ...manifestCore,
      manifestDigestSha256: computeCoEditManifestDigest(manifestCore),
    });

    // Mandatory pre-mutation recovery manifest persisted on BOTH ASK and AUTO_EXECUTE!
    backend.saveBatchManifest(manifest);

    if (decision === "ASK" && fiberId) {
      kernel.suspendFiber(fiberId, 1, S2_COEDIT_PROGRAM_HASH);
      const fiberState = S2SuspendedFiberStateSchema.parse({
        version: 1,
        fiberId,
        generation: 1,
        programHash: S2_COEDIT_PROGRAM_HASH,
        spaceId: backend.spaceId,
        compartmentId: backend.compartmentId,
        kind: "batch_coedit",
        batchId,
        summary: parsed.summary,
        unifiedDiffs: buildUnifiedDiffList(manifest),
        authorityEpoch,
        mandateFingerprint,
        status: "suspended",
        ...(isExplicitDefaultB
          ? {
              explicitOnceEligible,
              ...(singleMountRoot ? { targetMountRoot: singleMountRoot } : {}),
              ...(grantProposal ? { grantProposal } : {}),
            }
          : {}),
        ownership: manifest.ownership,
        createdAtMs: ts,
        updatedAtMs: ts,
      });
      backend.saveSuspendedFiber(fiberState);
      backend.emitDaemonEvent?.("s2.fiber_suspended", {
        spaceId: backend.spaceId,
        fiberId,
        batchId,
        kind: "batch_coedit",
        summary: parsed.summary,
        ...(manifest.botId ? { botId: manifest.botId } : {}),
        ...(manifest.botCompartmentId ? { botCompartmentId: manifest.botCompartmentId } : {}),
      });
      return {
        status: "suspended",
        batchId,
        fiberId,
        manifest,
        unifiedDiffs: buildUnifiedDiffList(manifest),
        ...(isExplicitDefaultB ? { explicitOnceEligible } : {}),
        ...(grantProposal ? { grantProposal } : {}),
      };
    }

    return commitPreparedManifest({
      manifest,
      backend,
      kernel,
      trustCellStore,
      cap: effectiveCommitCap,
      authorizedByHuman: false,
      signal,
    });
  });
}
