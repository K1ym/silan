import crypto from "node:crypto";
import { createTwoFilesPatch } from "diff";
import type { CapToken, Microkernel } from "../../kernel/src/index.ts";
import {
  BatchCoEditManifestSchema,
  S2FilesPatchBatchInputSchema,
  S2SuspendedFiberStateSchema,
  S2_MAX_COEDIT_TARGETS,
  type BatchCoEditFileRecord,
  type BatchCoEditManifest,
  type BatchCoEditNoteRecord,
  type S2FilesPatchBatchInput,
} from "../../contracts/src/index.ts";
import { evaluateTrustCell } from "./trust-cells-eval.ts";
import type { TrustCellStore } from "./trust-cells-store.ts";
import { commitPreparedManifest } from "./s2-coedit-commit.ts";
import { resolveBatchFilePatch } from "./s2-file-patch.ts";
import {
  S2_COEDIT_ACTION_CLASS,
  S2_COEDIT_DEFAULT_PRESTATE_BUDGET_BYTES,
  S2_COEDIT_PROGRAM_HASH,
  buildManifestMetrics,
  buildUnifiedDiffList,
  computeCoEditManifestDigest,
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
    const trustCellEligible =
      !isCrossMount &&
      !hasOversize &&
      totalTargets <= S2_MAX_COEDIT_TARGETS &&
      !params.ineligibleReason;

    const targetScope = isCrossMount
      ? `multi_mount:${backend.spaceId}`
      : mountRoots.size === 1
        ? [...mountRoots][0]!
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
    if (trustCellEligible) {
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
        nowMs: now(),
      });
      if (evalRes.transition && existingCell) {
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
      };
    }

    return commitPreparedManifest({
      manifest,
      backend,
      kernel,
      trustCellStore,
      cap,
      authorizedByHuman: false,
      signal,
    });
  });
}
