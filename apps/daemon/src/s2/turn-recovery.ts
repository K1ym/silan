import {
  computeCoEditManifestDigest, computePolicyHash, DEFAULT_S2_SOFT_HARNESS_POLICY,
  resolveScopedS2Policy, S2_COEDIT_PROGRAM_HASH,
} from "../../../../packages/cognition/src/index.ts";
import {
  BatchCoEditManifestSchema, EXPLICIT_TURN_SPEND_CAP_MAX_USD, hasExplicitTurnSpendCap, S2_HARD_KERNEL_CEILINGS,
  S2_PERSISTED_TRAJECTORY_MAX_TURNS, S2PersistedTurnTrajectorySchema, S2SuspendedFiberStateSchema,
  type S2PersistedTurnTrajectory, type S2TouchedNoteRef, type S2TouchedNoteSource, type Space,
} from "../../../../packages/contracts/src/index.ts";
import { NoteBoundaryError } from "../../../../packages/notes/src/index.ts";
import { assertArtifactsDirIntegrity } from "../../../../packages/ports/src/effects/index.ts";
import { redactOutboundWireText } from "../../../../packages/ports/src/executor/index.ts";
import { isSpaceCompartmentShredded } from "../runtime/basis.ts";
import { computeSpaceMandateFingerprint } from "../services/trust-cells.ts";
import type { DetachedAttemptRecord } from "../stores/attempts.ts";
import type {
  AuthSecurityDeps, CognitionRuntimeDeps, RouteMemoryWikiDeps, RouteNotesDeps, RouteStorageCoreDeps, S2Deps,
} from "../types.ts";
import { isPersonalInboxSpace, loadFiberContextSpaceId, resolveLivePersonalContextSpace } from "./context-space.ts";
import { isS2FiberShredded } from "./saga-backend.ts";
import {
  buildTraceArtifactId, isPersistedOriginExcluded, loadAndVerifyS2ResumePrivateMeta, loadS2ResumeSnapshot,
} from "./trajectory-store.ts";

export type RecoveryDeps = Pick<RouteStorageCoreDeps, "dataDir" | "kernel" | "store" | "envelopeStore"> &
  Partial<Pick<RouteMemoryWikiDeps, "memoryStore">> &
  Partial<Pick<S2Deps, "s2AssetRegistry">> &
  Partial<Pick<CognitionRuntimeDeps, "workspaceGrantStore">> &
  Partial<Pick<RouteNotesDeps, "noteStore">> &
  Partial<Pick<AuthSecurityDeps, "getRedactorForSpace" | "redactor">>;
type Turn = ReturnType<RecoveryDeps["store"]["listSpaceTurnsPaginated"]>[number];
type Exclusions = { excludedBotIds: Set<string>; excludedCompartmentIds: Set<string> };
type RecoveryHint = { batchId: string; suspendedFiberId: string };
export interface RecoveredToolCallSummary {
  readonly callId: string;
  readonly toolName: string;
  readonly effectClass: string;
  readonly status: string;
  readonly durationMs: number;
}

export interface TouchedNoteCandidate {
  readonly noteId: string;
  readonly revision?: number;
  readonly source: S2TouchedNoteSource;
}

const COMMITTED_TOUCHED_BATCH_STATUSES = new Set<string>([
  "committed",
  "undone",
  "undo_partial_conflict",
]);

function recordTouchedCandidate(
  candidates: Map<string, { noteId: string; revision?: number; source: S2TouchedNoteSource }>,
  noteId: string,
  revision: number | undefined,
  source: S2TouchedNoteSource,
): void {
  const prev = candidates.get(noteId);
  if (!prev) {
    candidates.set(noteId, { noteId, ...(revision !== undefined ? { revision } : {}), source });
    return;
  }
  if (revision !== undefined) {
    if (prev.revision === undefined || revision >= prev.revision) {
      prev.revision = revision;
      prev.source = source;
    }
  } else if (prev.revision === undefined) {
    prev.source = source;
  }
}

/**
 * Verifies touched-note candidates against live `noteStore` enforcing A4 security boundaries:
 * same space, same compartment, active (non-archived), non-excluded, and outbound wire redacted.
 */
export function verifyTouchedNoteCandidates(
  deps: Pick<RecoveryDeps, "noteStore" | "getRedactorForSpace" | "redactor"> &
    Partial<Pick<RecoveryDeps, "kernel" | "store" | "memoryStore">>,
  space: Space,
  candidates: Iterable<TouchedNoteCandidate>,
  excludedCompartmentIds?: ReadonlySet<string>,
): S2TouchedNoteRef[] {
  const noteStore = deps.noteStore;
  if (!noteStore) return [];
  const cmp = space.compartmentId;
  if (excludedCompartmentIds?.has(cmp)) return [];

  const deduped = new Map<string, { noteId: string; revision?: number; source: S2TouchedNoteSource }>();
  for (const c of candidates) {
    if (!c.noteId) continue;
    recordTouchedCandidate(deduped, c.noteId, c.revision, c.source);
  }
  if (deduped.size === 0) return [];

  const isInbox = isPersonalInboxSpace(space);
  const baseSpaceRedactor = deps.getRedactorForSpace?.(space.id);
  const redactWith = (raw: string, red?: typeof baseSpaceRedactor): string => {
    const trimmed = raw.trim();
    return trimmed.length > 0 && (red || deps.redactor)
      ? redactOutboundWireText(trimmed, red, deps.redactor).trim()
      : trimmed;
  };
  const verified: S2TouchedNoteRef[] = [];
  for (const candidate of deduped.values()) {
    let note;
    try {
      note = isInbox
        ? noteStore.getNote(candidate.noteId)
        : noteStore.getNote(candidate.noteId, { spaceId: space.id });
    } catch (err) {
      if (err instanceof NoteBoundaryError) continue;
      continue;
    }
    if (!note || note.id !== candidate.noteId || note.wikiStatus === "archived") continue;
    if (excludedCompartmentIds?.has(note.compartmentId)) continue;

    let owningSpace: Space = space;
    if (isInbox) {
      if (note.spaceId === space.id && note.compartmentId === cmp) {
        owningSpace = space;
      } else {
        const lookedUp = deps.store?.getSpace(note.spaceId);
        if (
          !lookedUp ||
          lookedUp.spaceKind !== "personal" ||
          lookedUp.status !== "active" ||
          lookedUp.lifecycleState !== "active" ||
          lookedUp.archivedAtMs !== null ||
          lookedUp.compartmentId !== note.compartmentId ||
          excludedCompartmentIds?.has(lookedUp.compartmentId) ||
          (deps.store && deps.memoryStore && isSpaceCompartmentShredded({ store: deps.store, memoryStore: deps.memoryStore }, lookedUp))
        ) {
          continue;
        }
        owningSpace = lookedUp;
      }
    } else if (note.spaceId !== space.id || note.compartmentId !== cmp) {
      continue;
    }

    const crossSpace = owningSpace.id !== space.id;
    const ownerRedactor = crossSpace ? deps.getRedactorForSpace?.(owningSpace.id) : baseSpaceRedactor;
    const safeTitle = redactWith(note.title, ownerRedactor);
    const safeSpaceName = crossSpace ? redactWith(owningSpace.name, ownerRedactor) : "";
    verified.push({
      noteId: note.id,
      ...(safeTitle ? { title: safeTitle } : {}),
      ...(crossSpace
        ? {
            spaceId: owningSpace.id,
            ...(safeSpaceName ? { spaceName: safeSpaceName } : {}),
          }
        : {}),
      ...(candidate.revision !== undefined ? { revision: candidate.revision } : {}),
      source: candidate.source,
    });
  }
  return verified;
}

/**
 * Aggregates and strictly verifies committed `touchedNotes` across all attempts of a detached run
 * (including off-page resume continuations) plus its persisted `s2_trace_<turnId>` trajectory.
 */
export function collectDetachedRunTouchedNotes(params: {
  readonly deps: RecoveryDeps;
  readonly space: Space;
  readonly attempts: readonly DetachedAttemptRecord[];
  readonly actorId?: string | null;
  readonly turnId?: string | null;
  readonly excludedBotIds?: ReadonlySet<string>;
  readonly excludedCompartmentIds?: ReadonlySet<string>;
}): S2TouchedNoteRef[] {
  const { deps, space, attempts, actorId, turnId, excludedBotIds, excludedCompartmentIds } = params;
  const cmp = space.compartmentId;
  if (
    !deps.noteStore ||
    attempts.length === 0 ||
    space.spaceKind !== "personal" ||
    space.status !== "active" ||
    space.lifecycleState !== "active" ||
    space.archivedAtMs !== null ||
    excludedCompartmentIds?.has(cmp) ||
    deps.kernel.isClockTrapped()
  ) {
    return [];
  }
  try {
    assertArtifactsDirIntegrity(deps.dataDir, cmp);
  } catch {
    return [];
  }

  const runId = attempts[attempts.length - 1]!.runId;
  const load = (id: string) => deps.envelopeStore.loadCompartmentArtifact<unknown>(cmp, "sessions", id);
  const sameOwner = (owner: { ownerSpaceId: string; ownerBotId: string | null; runId: string | null }) =>
    owner.ownerSpaceId === space.id && owner.ownerBotId === null && (owner.runId === null || owner.runId === runId);

  const candidates = new Map<string, { noteId: string; revision?: number; source: S2TouchedNoteSource }>();
  const seenBatchIds = new Set<string>();
  const uncommittedBatchNoteIds = new Set<string>();

  const collectBatchNotes = (batchId: string) => {
    if (!batchId || seenBatchIds.has(batchId)) return;
    seenBatchIds.add(batchId);
    let rawBatch: unknown;
    try {
      rawBatch = load("batch_" + batchId);
    } catch {
      return;
    }
    if (!rawBatch) return;
    const parsedBatch = BatchCoEditManifestSchema.safeParse(rawBatch);
    if (!parsedBatch.success) return;
    const batch = parsedBatch.data;
    if (
      batch.batchId !== batchId ||
      batch.spaceId !== space.id ||
      batch.compartmentId !== cmp ||
      batch.botId !== null ||
      batch.botCompartmentId !== null ||
      (actorId && batch.actorId !== actorId) ||
      batch.actorScope !== "silan:brain" ||
      !sameOwner(batch.ownership) ||
      (batch.fiberId !== null && isS2FiberShredded(deps.store, space.id, batch.fiberId)) ||
      computeCoEditManifestDigest(batch) !== batch.manifestDigestSha256
    ) {
      return;
    }
    const hasAmbiguousFile =
      batch.ambiguousEffectIds.length > 0 ||
      batch.files.some((f) => {
        if (f.commitState === "outcome_unknown") return true;
        try {
          const st = deps.kernel.getEffect(f.preassignedEffectId)?.state;
          return st === "OutcomeUnknown" || st === "Dispatched";
        } catch {
          return true;
        }
      });
    if (!COMMITTED_TOUCHED_BATCH_STATUSES.has(batch.status) || hasAmbiguousFile || batch.priorNoteSnapshots.length === 0) {
      for (const n of batch.notes) uncommittedBatchNoteIds.add(n.noteId);
      return;
    }
    const snapByNoteId = new Map(batch.priorNoteSnapshots.map((s) => [s.noteId, s]));
    const isRestoredUndo =
      batch.notesRestored && (batch.status === "undone" || batch.status === "undo_partial_conflict");
    for (const noteRec of batch.notes) {
      const snap = snapByNoteId.get(noteRec.noteId);
      if (!snap) continue;
      const writtenRevision = isRestoredUndo ? snap.newRevision + 1 : snap.newRevision;
      recordTouchedCandidate(candidates, noteRec.noteId, writtenRevision, "batch_coedit");
    }
  };

  let verifiedTrajTurnId: string | null = null;
  if (turnId) {
    try {
      const rawTraj = load(buildTraceArtifactId(turnId));
      const parsedTraj = rawTraj ? S2PersistedTurnTrajectorySchema.safeParse(rawTraj) : null;
      if (parsedTraj?.success) {
        const traj = parsedTraj.data;
        const originOk =
          !traj.messages.some((m) => isPersistedOriginExcluded(m, excludedBotIds, excludedCompartmentIds));
        if (
          originOk &&
          traj.trace.runId === runId &&
          traj.runId === runId &&
          traj.turnId === turnId &&
          traj.spaceId === space.id &&
          traj.compartmentId === cmp &&
          (!actorId || traj.actorId === actorId) &&
          !traj.botId &&
          !traj.botCompartmentId
        ) {
          verifiedTrajTurnId = traj.turnId;
          for (const call of traj.trace.toolCalls) {
            if ((call.toolName === "note_patch_blocks" || call.toolName === "note_create") && call.status === "ok" && call.noteId) {
              recordTouchedCandidate(
                candidates,
                call.noteId,
                call.noteRevision,
                call.toolName === "note_create" ? "note_create" : "note_patch_blocks",
              );
            } else if (
              call.toolName === "files_patch_batch" &&
              call.batchId &&
              (call.status === "ok" || call.status === "suspended")
            ) {
              collectBatchNotes(call.batchId);
            }
          }
          for (const batchId of traj.trace.batchIds) collectBatchNotes(batchId);
        }
      }
    } catch {
      // Ignore unreadable trajectory and continue verifying attempt records
    }
  }

  const confirmedDirectNoteIds = new Set<string>();
  const summaryFallbackNoteIds = new Set<string>();
  for (const att of attempts) {
    if (att.spaceId !== space.id || att.botId !== null) continue;
    for (const batchId of att.effectSummary?.batchIds ?? []) collectBatchNotes(batchId);
    for (const tool of att.effectSummary?.tools ?? []) {
      if (tool.batchId) collectBatchNotes(tool.batchId);
    }
    const coveredByTraj = verifiedTrajTurnId !== null && att.status === "completed" && att.turnId === verifiedTrajTurnId;
    const notePatchTools = (att.effectSummary?.tools ?? []).filter((t) => t.toolName === "note_patch_blocks");
    const allNotePatchesFailed =
      notePatchTools.length > 0 && !notePatchTools.some((t) => t.status === "ok" || t.status === "running");
    const attBatchNoteIds = new Set<string>();
    for (const ref of att.dispatchedEffectIds) {
      if (ref.startsWith("batch:")) {
        const id = ref.slice(6).trim();
        if (id) collectBatchNotes(id);
      } else if (ref.startsWith("note:")) {
        const id = ref.slice(5).trim();
        if (id && !coveredByTraj && !allNotePatchesFailed) confirmedDirectNoteIds.add(id);
      } else if (ref.startsWith("note_batch:")) {
        for (const raw of ref.slice(11).split(",")) {
          const id = raw.trim();
          if (id) attBatchNoteIds.add(id);
        }
      }
    }
    if (coveredByTraj) continue;
    for (const tool of notePatchTools) {
      if (tool.status === "ok") {
        for (const noteId of tool.noteIds ?? []) if (noteId) confirmedDirectNoteIds.add(noteId);
      }
    }
    if (!allNotePatchesFailed) {
      for (const noteId of att.effectSummary?.noteIds ?? []) {
        if (noteId && !attBatchNoteIds.has(noteId)) summaryFallbackNoteIds.add(noteId);
      }
    }
  }

  const addLiveDirectNote = (noteId: string) => {
    if (candidates.has(noteId)) return;
    try {
      const liveNote = isPersonalInboxSpace(space)
        ? deps.noteStore!.getNote(noteId)
        : deps.noteStore!.getNote(noteId, { spaceId: space.id });
      if (!liveNote || liveNote.wikiStatus === "archived") return;
      if (liveNote.spaceId === space.id && liveNote.compartmentId === cmp) {
        recordTouchedCandidate(candidates, noteId, liveNote.revision, "note_patch_blocks");
      } else if (isPersonalInboxSpace(space)) {
        const noteSpace = deps.store.getSpace(liveNote.spaceId);
        if (
          noteSpace &&
          noteSpace.spaceKind === "personal" &&
          noteSpace.status === "active" &&
          noteSpace.lifecycleState === "active" &&
          noteSpace.archivedAtMs === null &&
          noteSpace.compartmentId === liveNote.compartmentId &&
          !excludedCompartmentIds?.has(noteSpace.compartmentId)
        ) {
          recordTouchedCandidate(candidates, noteId, liveNote.revision, "note_patch_blocks");
        }
      }
    } catch {
      return;
    }
  };
  for (const noteId of confirmedDirectNoteIds) addLiveDirectNote(noteId);
  for (const noteId of summaryFallbackNoteIds) {
    if (!uncommittedBatchNoteIds.has(noteId)) addLiveDirectNote(noteId);
  }

  return verifyTouchedNoteCandidates(deps, space, candidates.values(), excludedCompartmentIds);
}

// Read only artifacts addressed by already-visible turns. Never enumerate sessions, mint a cap,
// claim a wake, or run the execution setup (which can read files and discover remote tools).
export function withTurnRecovery(
  deps: RecoveryDeps, space: Space, conversationId: string, actorId: string,
  turns: Turn[], exclusions: Exclusions,
  opts?: { readonly includeTrace?: boolean },
): (Turn & {
  recovery?: RecoveryHint;
  touchedNotes?: S2TouchedNoteRef[];
  thinking?: string;
  thinkingDurationMs?: number;
  toolCalls?: RecoveredToolCallSummary[];
})[] {
  const cmp = space.compartmentId;
  const includeTrace = opts?.includeTrace ?? isPersonalInboxSpace(space);
  if (space.spaceKind !== "personal" || space.status !== "active" || space.lifecycleState !== "active" ||
      space.archivedAtMs !== null || exclusions.excludedCompartmentIds.has(cmp) ||
      deps.kernel.isClockTrapped() || !turns.length) return turns;

  const load = (id: string) => deps.envelopeStore.loadCompartmentArtifact<unknown>(cmp, "sessions", id);
  const sameOwner = (owner: { ownerSpaceId: string; ownerBotId: string | null; runId: string | null }, runId: string) =>
    owner.ownerSpaceId === space.id && owner.ownerBotId === null && owner.runId === runId;
  const excluded = (src: Parameters<typeof isPersistedOriginExcluded>[0]) =>
    isPersistedOriginExcluded(src, exclusions.excludedBotIds, exclusions.excludedCompartmentIds);

  function loadVerifiedTrajectory(turn: Turn): S2PersistedTurnTrajectory | null {
    if (turn.conversationId !== conversationId || turn.speaker?.kind === "bot" || turn.speaker?.botId) return null;
    const raw = load(buildTraceArtifactId(turn.id));
    if (!raw) return null;
    const parsed = S2PersistedTurnTrajectorySchema.safeParse(raw);
    if (!parsed.success) return null;
    const trajectory = parsed.data;
    if (
      trajectory.trace.runId !== trajectory.runId ||
      trajectory.turnId !== turn.id ||
      trajectory.conversationId !== conversationId ||
      trajectory.spaceId !== space.id ||
      trajectory.compartmentId !== cmp ||
      trajectory.actorId !== actorId ||
      trajectory.botId ||
      trajectory.botCompartmentId ||
      trajectory.messages.some(excluded)
    ) {
      return null;
    }
    return trajectory;
  }

  function inspectRecovery(turn: Turn, trajectory: S2PersistedTurnTrajectory): RecoveryHint | undefined {
    const { trace, runId } = trajectory;
    const fiberId = trace.suspendedFiberId;
    if (!fiberId || trace.batchIds.length !== 1) return;
    const [batchId] = trace.batchIds;
    const pending = trace.toolCalls.filter(call => call.status === "suspended");
    const [call] = pending;
    if (pending.length !== 1 || call.fiberId !== fiberId || call.batchId !== batchId ||
        call.toolName !== "files_patch_batch") return;

    if (isS2FiberShredded(deps.store, space.id, fiberId)) return;
    const fiber = S2SuspendedFiberStateSchema.parse(load("s2_fiber_" + fiberId));
    if (fiber.status !== "suspended" || fiber.kind !== "batch_coedit" || !fiber.hasResumeSnapshot ||
        fiber.spaceId !== space.id || fiber.compartmentId !== cmp || fiber.fiberId !== fiberId ||
        fiber.turnId !== turn.id || fiber.conversationId !== conversationId || fiber.batchId !== batchId ||
        fiber.programHash !== S2_COEDIT_PROGRAM_HASH || !sameOwner(fiber.ownership, runId) ||
        fiber.pendingToolCallId !== call.callId || fiber.authorityEpoch !== deps.kernel.getAuthorityEpoch() ||
        fiber.mandateFingerprint !== computeSpaceMandateFingerprint(deps.store, space.id)) return;

    const batch = BatchCoEditManifestSchema.parse(load("batch_" + batchId));
    let effectiveMountedFolders = space.mountedFolders;
    if (effectiveMountedFolders.length === 0 && isPersonalInboxSpace(space) && deps.memoryStore) {
      const fiberCtxSpaceId = loadFiberContextSpaceId(deps.envelopeStore, cmp, space.id, fiberId);
      if (fiberCtxSpaceId) {
        const ctxCheck = resolveLivePersonalContextSpace(
          { kernel: deps.kernel, store: deps.store, memoryStore: deps.memoryStore },
          space,
          fiberCtxSpaceId,
        );
        if (!ctxCheck.ok || !ctxCheck.space) return;
        effectiveMountedFolders = ctxCheck.space.mountedFolders;
      }
    }
    if (batch.status !== "staged" || batch.batchId !== batchId || batch.fiberId !== fiberId ||
        batch.fiberGeneration !== fiber.generation || batch.programHash !== fiber.programHash ||
        batch.spaceId !== space.id || batch.compartmentId !== cmp || batch.botId || batch.botCompartmentId ||
        batch.actorId !== actorId || batch.actorScope !== "silan:brain" || !sameOwner(batch.ownership, runId) ||
        batch.authorityEpoch !== fiber.authorityEpoch || batch.mandateFingerprint !== fiber.mandateFingerprint ||
        batch.ambiguousEffectIds.length || batch.conflictPaths.length || batch.priorNoteSnapshots.length ||
        batch.files.length + batch.notes.length === 0 || (batch.files.length > 0 && effectiveMountedFolders.length === 0) ||
        batch.files.some(f => f.commitState !== "pending" || deps.kernel.getEffect(f.preassignedEffectId) !== undefined) ||
        computeCoEditManifestDigest(batch) !== batch.manifestDigestSha256) return;

    const boundGrantId = batch.grantId ?? fiber.grantId ?? null;
    if (boundGrantId) {
      const boundGrantVersion = batch.grantVersion ?? fiber.grantVersion ?? 1;
      const grantLive = deps.workspaceGrantStore?.verifyActiveGrantVersion({
        expectedRef: { grantId: boundGrantId, grantVersion: boundGrantVersion },
        expectedSpaceId: space.id,
        expectedCompartmentId: cmp,
        expectedOwnerActorId: actorId,
        currentAuthorityEpoch: fiber.authorityEpoch,
        currentMandateFingerprint: fiber.mandateFingerprint,
        clockTrapped: deps.kernel.isClockTrapped(),
      });
      if (!grantLive?.ok) return;
    }

    const snap = loadS2ResumeSnapshot({ dataDir: deps.dataDir, kernel: deps.kernel, compartmentId: cmp, fiberId });
    if (!snap || snap.spaceId !== space.id || snap.turnId !== turn.id || snap.conversationId !== conversationId ||
        snap.runId !== runId || snap.actorId !== actorId || snap.actorScope !== batch.actorScope ||
        snap.botId || snap.botCompartmentId || snap.pendingToolCallId !== call.callId ||
        snap.pendingToolName !== call.toolName || snap.authorityEpoch !== fiber.authorityEpoch ||
        snap.mandateFingerprint !== fiber.mandateFingerprint || snap.history.some(excluded) ||
        snap.vaultSnapshot.some(excluded)) return;
    if (isPersonalInboxSpace(space) && batch.files.length > 0 && space.mountedFolders.length === 0 && deps.memoryStore) {
      const verifiedMeta = loadAndVerifyS2ResumePrivateMeta({
        dataDir: deps.dataDir,
        kernel: deps.kernel,
        snapshot: snap,
        expectedSpaceId: space.id,
        expectedCompartmentId: cmp,
        expectedActorId: actorId,
        expectedBotId: null,
        expectedBotCompartmentId: null,
      });
      const metaCtxSpaceId = verifiedMeta?.contextSpaceId ?? loadFiberContextSpaceId(deps.envelopeStore, cmp, space.id, fiberId);
      const ctxCheck = resolveLivePersonalContextSpace(
        { kernel: deps.kernel, store: deps.store, memoryStore: deps.memoryStore },
        space,
        metaCtxSpaceId,
      );
      if (!ctxCheck.ok || !ctxCheck.space || ctxCheck.space.mountedFolders.length === 0) return;
    }
    const turnHistory = snap.history.slice(snap.turnHistoryStartIndex);
    const calls = turnHistory
      .flatMap(m => m.role === "assistant" ? m.toolCalls ?? [] : []).filter(c => c.id === call.callId);
    const results = turnHistory.filter(m => m.role === "toolResult" && m.toolCallId === call.callId);
    if (calls.length !== 1 || calls[0].name !== call.toolName || results.length !== 1) return;

    const policy = resolveScopedS2Policy(deps.s2AssetRegistry?.getSnapshot().policy ?? DEFAULT_S2_SOFT_HARNESS_POLICY,
      { spaceId: space.id, spaceOverride: space.capabilities?.harnessPolicyOverride });
    const snapCap = snap.maxSpendUsdPerTurn;
    const spend = hasExplicitTurnSpendCap(snapCap) ? snapCap : EXPLICIT_TURN_SPEND_CAP_MAX_USD;
    if (snap.policyHash !== computePolicyHash(policy) || snap.priorCostUsd >= spend ||
        snap.priorStepsExecuted >= Math.min(policy.loop.maxToolSteps, S2_HARD_KERNEL_CEILINGS.absoluteMaxToolSteps)) return;
    return { batchId, suspendedFiberId: fiberId };
  }

  function collectVerifiedTouchedNotes(trajectory: S2PersistedTurnTrajectory): S2TouchedNoteRef[] | undefined {
    const noteStore = deps.noteStore;
    if (!noteStore) return undefined;
    const { trace, runId } = trajectory;
    const candidates = new Map<string, { noteId: string; revision?: number; source: S2TouchedNoteSource }>();
    const seenBatchIds = new Set<string>();

    const recordCandidate = (noteId: string, revision: number | undefined, source: S2TouchedNoteSource) => {
      const prev = candidates.get(noteId);
      if (!prev) {
        candidates.set(noteId, { noteId, ...(revision !== undefined ? { revision } : {}), source });
        return;
      }
      if (revision !== undefined) {
        if (prev.revision === undefined || revision >= prev.revision) {
          prev.revision = revision;
          prev.source = source;
        }
      } else if (prev.revision === undefined) {
        prev.source = source;
      }
    };

    const collectCommittedBatchNotes = (batchId: string) => {
      if (!batchId || seenBatchIds.has(batchId)) return;
      seenBatchIds.add(batchId);
      let rawBatch: unknown;
      try {
        rawBatch = load("batch_" + batchId);
      } catch {
        return;
      }
      if (!rawBatch) return;
      const parsedBatch = BatchCoEditManifestSchema.safeParse(rawBatch);
      if (!parsedBatch.success) return;
      const batch = parsedBatch.data;
      if (
        !COMMITTED_TOUCHED_BATCH_STATUSES.has(batch.status) ||
        batch.batchId !== batchId ||
        batch.spaceId !== space.id ||
        batch.compartmentId !== cmp ||
        batch.botId !== null ||
        batch.botCompartmentId !== null ||
        batch.actorId !== actorId ||
        batch.actorScope !== "silan:brain" ||
        !sameOwner(batch.ownership, runId) ||
        (batch.fiberId !== null && isS2FiberShredded(deps.store, space.id, batch.fiberId)) ||
        batch.ambiguousEffectIds.length > 0 ||
        batch.notes.length === 0 ||
        batch.priorNoteSnapshots.length === 0 ||
        computeCoEditManifestDigest(batch) !== batch.manifestDigestSha256
      ) {
        return;
      }
      const hasAmbiguousFile = batch.files.some((f) => {
        if (f.commitState === "outcome_unknown") return true;
        try {
          const st = deps.kernel.getEffect(f.preassignedEffectId)?.state;
          return st === "OutcomeUnknown" || st === "Dispatched";
        } catch {
          return true;
        }
      });
      if (hasAmbiguousFile) return;

      const snapByNoteId = new Map(batch.priorNoteSnapshots.map((s) => [s.noteId, s]));
      const isRestoredUndo =
        batch.notesRestored && (batch.status === "undone" || batch.status === "undo_partial_conflict");
      for (const noteRec of batch.notes) {
        const snap = snapByNoteId.get(noteRec.noteId);
        if (!snap) continue;
        const writtenRevision = isRestoredUndo ? snap.newRevision + 1 : snap.newRevision;
        recordCandidate(noteRec.noteId, writtenRevision, "batch_coedit");
      }
    };

    for (const call of trace.toolCalls) {
      if ((call.toolName === "note_patch_blocks" || call.toolName === "note_create") && call.status === "ok" && call.noteId) {
        recordCandidate(
          call.noteId,
          call.noteRevision,
          call.toolName === "note_create" ? "note_create" : "note_patch_blocks",
        );
      } else if (
        call.toolName === "files_patch_batch" &&
        call.batchId &&
        (call.status === "ok" || call.status === "suspended")
      ) {
        collectCommittedBatchNotes(call.batchId);
      }
    }
    for (const batchId of trace.batchIds) {
      collectCommittedBatchNotes(batchId);
    }

    // Re-verify any partial Phase 2 writes recorded on a real settled `s2.fiber_resumed` failure event
    // without modifying historical `s2_trace_<turnId>` audit artifacts.
    if (trace.suspendedFiberId && !isS2FiberShredded(deps.store, space.id, trace.suspendedFiberId)) {
      try {
        const rawFiber = load("s2_fiber_" + trace.suspendedFiberId);
        const parsedFiber = rawFiber ? S2SuspendedFiberStateSchema.safeParse(rawFiber) : null;
        if (parsedFiber?.success && parsedFiber.data.status !== "suspended") {
          const ev = deps.store.getLatestEventForEntity?.(space.id, "s2.fiber_resumed", trace.suspendedFiberId);
          const p = ev && ev.spaceId === space.id && ev.payload && typeof ev.payload === "object"
            ? (ev.payload as Record<string, unknown>)
            : null;
          if (p && p.continuationCompleted === false && p.runId === runId && p.turnId === trajectory.turnId) {
            if (Array.isArray(p.verifiedBatchIds)) {
              for (const bid of p.verifiedBatchIds) {
                if (typeof bid === "string" && bid.trim()) collectCommittedBatchNotes(bid.trim());
              }
            }
            if (Array.isArray(p.verifiedNoteIds)) {
              const revMap =
                p.verifiedNoteRevisions && typeof p.verifiedNoteRevisions === "object"
                  ? (p.verifiedNoteRevisions as Record<string, unknown>)
                  : null;
              for (const rawNid of p.verifiedNoteIds) {
                if (typeof rawNid !== "string" || !rawNid.trim()) continue;
                const nid = rawNid.trim();
                const expectedRev =
                  revMap && typeof revMap[nid] === "number" && Number.isInteger(revMap[nid]) && (revMap[nid] as number) > 0
                    ? (revMap[nid] as number)
                    : undefined;
                try {
                  const liveNote = noteStore.getNote(nid, { spaceId: space.id });
                  if (
                    liveNote &&
                    liveNote.spaceId === space.id &&
                    liveNote.compartmentId === cmp &&
                    liveNote.wikiStatus !== "archived" &&
                    (expectedRev === undefined || liveNote.revision >= expectedRev)
                  ) {
                    recordCandidate(liveNote.id, expectedRev ?? liveNote.revision, "note_patch_blocks");
                  }
                } catch { /* unverified/invisible note omitted */ }
              }
            }
          }
        }
      } catch { /* best-effort live event verification */ }
    }

    if (candidates.size === 0) return undefined;
    const verified = verifyTouchedNoteCandidates(deps, space, candidates.values(), exclusions.excludedCompartmentIds);
    return verified.length > 0 ? verified : undefined;
  }

  function mergeDetachedAttemptTouchedNotes(
    turn: Turn,
    baseTouched: S2TouchedNoteRef[] | undefined,
  ): S2TouchedNoteRef[] | undefined {
    if (!deps.store.attempts?.isDetachedStorageEnabled?.() || !deps.noteStore) return baseTouched;
    const runId = `run_${turn.id}`;
    const rawAttempts = deps.store.attempts.listDetachedAttemptsForRun(space.id, runId);
    const scopedAttempts = rawAttempts.filter(
      (a) =>
        a.spaceId === space.id &&
        a.botId === null &&
        (a.ownerActorId === null || a.ownerActorId === actorId),
    );
    if (scopedAttempts.length === 0) return baseTouched;
    const detachedRefs = collectDetachedRunTouchedNotes({
      deps,
      space,
      attempts: scopedAttempts,
      actorId,
      turnId: turn.id,
      excludedBotIds: exclusions.excludedBotIds,
      excludedCompartmentIds: exclusions.excludedCompartmentIds,
    });
    if (detachedRefs.length === 0) return baseTouched;
    if (!baseTouched || baseTouched.length === 0) return detachedRefs;

    const merged = new Map<string, S2TouchedNoteRef>();
    for (const ref of baseTouched) merged.set(ref.noteId, ref);
    for (const ref of detachedRefs) {
      const existing = merged.get(ref.noteId);
      if (!existing) {
        merged.set(ref.noteId, ref);
      } else if (ref.revision !== undefined && (existing.revision === undefined || ref.revision > existing.revision)) {
        merged.set(ref.noteId, ref);
      }
    }
    return [...merged.values()];
  }

  const spaceRedactor = deps.getRedactorForSpace?.(space.id);
  const start = Math.max(0, turns.length - S2_PERSISTED_TRAJECTORY_MAX_TURNS);
  return turns.map((turn, i) => {
    try {
      assertArtifactsDirIntegrity(deps.dataDir, cmp);
      const trajectory = loadVerifiedTrajectory(turn);
      let recovery: RecoveryHint | undefined;
      let touchedNotes: S2TouchedNoteRef[] | undefined;
      let thinking: string | undefined;
      let thinkingDurationMs: number | undefined;
      let toolCalls: RecoveredToolCallSummary[] | undefined;
      if (trajectory) {
        if (i >= start) {
          try {
            recovery = inspectRecovery(turn, trajectory);
          } catch {
            recovery = undefined;
          }
        }
        try {
          touchedNotes = collectVerifiedTouchedNotes(trajectory);
        } catch {
          touchedNotes = undefined;
        }
        if (includeTrace) {
          const thinkingBlocks: string[] = [];
          for (const msg of trajectory.messages) {
            if (msg.role === "assistant" && msg.isCurrentTurn !== false && typeof msg.thinking === "string") {
              const rawBlock = msg.thinking.trim();
              if (!rawBlock) continue;
              const redactedBlock =
                spaceRedactor || deps.redactor
                  ? redactOutboundWireText(rawBlock, spaceRedactor, deps.redactor).trim()
                  : rawBlock;
              if (redactedBlock) thinkingBlocks.push(redactedBlock);
            }
          }
          if (thinkingBlocks.length > 0) {
            thinking = thinkingBlocks.join("\n\n");
          }
          if (typeof trajectory.trace.thinkingDurationMs === "number") {
            thinkingDurationMs = trajectory.trace.thinkingDurationMs;
          }
          if (trajectory.trace.toolCalls.length > 0) {
            toolCalls = trajectory.trace.toolCalls.map((tc) => ({
              callId: tc.callId,
              toolName: tc.toolName,
              effectClass: tc.effectClass,
              status: tc.status,
              durationMs: tc.durationMs,
            }));
          }
        }
      }
      try {
        touchedNotes = mergeDetachedAttemptTouchedNotes(turn, touchedNotes);
      } catch {
        // Best-effort detached attempt merge never weakens strict trajectory verification
      }
      if (!recovery && !touchedNotes && !thinking && thinkingDurationMs === undefined && !toolCalls) {
        return turn;
      }
      return {
        ...turn,
        ...(recovery ? { recovery } : {}),
        ...(touchedNotes ? { touchedNotes } : {}),
        ...(thinking ? { thinking } : {}),
        ...(thinkingDurationMs !== undefined ? { thinkingDurationMs } : {}),
        ...(toolCalls ? { toolCalls } : {}),
      };
    } catch {
      // Missing, invalid or unreadable evidence never activates an old approval or exposes note refs.
      return turn;
    }
  });
}
