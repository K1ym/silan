import {
  computeCoEditManifestDigest, computePolicyHash, DEFAULT_S2_SOFT_HARNESS_POLICY,
  resolveScopedS2Policy, S2_COEDIT_PROGRAM_HASH,
} from "../../../../packages/cognition/src/index.ts";
import {
  BatchCoEditManifestSchema, DEFAULT_BOT_CAP_PRESET, S2_HARD_KERNEL_CEILINGS,
  S2_PERSISTED_TRAJECTORY_MAX_TURNS, S2PersistedTurnTrajectorySchema, S2SuspendedFiberStateSchema,
  type Space,
} from "../../../../packages/contracts/src/index.ts";
import { assertArtifactsDirIntegrity } from "../../../../packages/ports/src/effects/index.ts";
import { computeSpaceMandateFingerprint } from "../services/trust-cells.ts";
import type { CognitionRuntimeDeps, RouteStorageCoreDeps, S2Deps } from "../types.ts";
import { isS2FiberShredded } from "./saga-backend.ts";
import { buildTraceArtifactId, isPersistedOriginExcluded, loadS2ResumeSnapshot } from "./trajectory-store.ts";

export type RecoveryDeps = Pick<RouteStorageCoreDeps, "dataDir" | "kernel" | "store" | "envelopeStore"> &
  Pick<S2Deps, "s2AssetRegistry"> &
  Partial<Pick<CognitionRuntimeDeps, "workspaceGrantStore">>;
type Turn = ReturnType<RecoveryDeps["store"]["listSpaceTurnsPaginated"]>[number];
type Exclusions = { excludedBotIds: Set<string>; excludedCompartmentIds: Set<string> };
type RecoveryHint = { batchId: string; suspendedFiberId: string };

// Read only artifacts addressed by already-visible turns. Never enumerate sessions, mint a cap,
// claim a wake, or run the execution setup (which can read files and discover remote tools).
export function withTurnRecovery(
  deps: RecoveryDeps, space: Space, conversationId: string, actorId: string,
  turns: Turn[], exclusions: Exclusions,
): (Turn & { recovery?: RecoveryHint })[] {
  const cmp = space.compartmentId;
  if (space.spaceKind !== "personal" || space.status !== "active" || space.lifecycleState !== "active" ||
      space.archivedAtMs !== null || exclusions.excludedCompartmentIds.has(cmp) ||
      deps.kernel.isClockTrapped() || !turns.length) return turns;

  const load = (id: string) => deps.envelopeStore.loadCompartmentArtifact<unknown>(cmp, "sessions", id);
  const sameOwner = (owner: { ownerSpaceId: string; ownerBotId: string | null; runId: string | null }, runId: string) =>
    owner.ownerSpaceId === space.id && owner.ownerBotId === null && owner.runId === runId;
  const excluded = (src: Parameters<typeof isPersistedOriginExcluded>[0]) =>
    isPersistedOriginExcluded(src, exclusions.excludedBotIds, exclusions.excludedCompartmentIds);

  function inspect(turn: Turn): RecoveryHint | undefined {
    if (turn.conversationId !== conversationId || turn.speaker?.kind === "bot" || turn.speaker?.botId) return;
    const raw = load(buildTraceArtifactId(turn.id));
    if (!raw) return;
    const trajectory = S2PersistedTurnTrajectorySchema.parse(raw);
    const { trace, runId } = trajectory;
    const fiberId = trace.suspendedFiberId;
    if (!fiberId || trace.batchIds.length !== 1 || trace.runId !== runId ||
        trajectory.turnId !== turn.id || trajectory.conversationId !== conversationId ||
        trajectory.spaceId !== space.id || trajectory.compartmentId !== cmp ||
        trajectory.actorId !== actorId || trajectory.botId || trajectory.botCompartmentId ||
        trajectory.messages.some(excluded)) return;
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
    if (batch.status !== "staged" || batch.batchId !== batchId || batch.fiberId !== fiberId ||
        batch.fiberGeneration !== fiber.generation || batch.programHash !== fiber.programHash ||
        batch.spaceId !== space.id || batch.compartmentId !== cmp || batch.botId || batch.botCompartmentId ||
        batch.actorId !== actorId || batch.actorScope !== "silan:brain" || !sameOwner(batch.ownership, runId) ||
        batch.authorityEpoch !== fiber.authorityEpoch || batch.mandateFingerprint !== fiber.mandateFingerprint ||
        batch.ambiguousEffectIds.length || batch.conflictPaths.length || batch.priorNoteSnapshots.length ||
        batch.files.length + batch.notes.length === 0 || (batch.files.length > 0 && space.mountedFolders.length === 0) ||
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
    const turnHistory = snap.history.slice(snap.turnHistoryStartIndex);
    const calls = turnHistory
      .flatMap(m => m.role === "assistant" ? m.toolCalls ?? [] : []).filter(c => c.id === call.callId);
    const results = turnHistory.filter(m => m.role === "toolResult" && m.toolCallId === call.callId);
    if (calls.length !== 1 || calls[0].name !== call.toolName || results.length !== 1) return;

    const policy = resolveScopedS2Policy(deps.s2AssetRegistry?.getSnapshot().policy ?? DEFAULT_S2_SOFT_HARNESS_POLICY,
      { spaceId: space.id, spaceOverride: space.capabilities?.harnessPolicyOverride });
    const spend = Math.min(snap.maxSpendUsdPerTurn ?? Infinity, DEFAULT_BOT_CAP_PRESET.maxSpendUsdPerTurn);
    if (snap.policyHash !== computePolicyHash(policy) || snap.priorCostUsd >= spend ||
        snap.priorStepsExecuted >= Math.min(policy.loop.maxToolSteps, S2_HARD_KERNEL_CEILINGS.absoluteMaxToolSteps)) return;
    return { batchId, suspendedFiberId: fiberId };
  }

  // This is a hint, never an authorization. POST /resume revalidates the live kernel wake.
  const start = Math.max(0, turns.length - S2_PERSISTED_TRAJECTORY_MAX_TURNS);
  return turns.map((turn, i) => {
    if (i < start) return turn;
    try {
      assertArtifactsDirIntegrity(deps.dataDir, cmp);
      const recovery = inspect(turn);
      return recovery ? { ...turn, recovery } : turn;
    } catch {
      // Missing, invalid or unreadable evidence never activates an old approval.
      return turn;
    }
  });
}
