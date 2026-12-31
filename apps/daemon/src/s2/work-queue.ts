import {
  S2SuspendedFiberStateSchema,
  WorkQueueResponseSchema,
  type Space,
  type WorkQueueActiveRunItem,
  type WorkQueueCompletedItem,
  type WorkQueuePendingConfirmationItem,
  type WorkQueueResponse,
} from "../../../../packages/contracts/src/index.ts";
import { scrubSecretPatterns } from "../../../../packages/secrets/src/index.ts";
import { isBotCompartmentShredded, isCompartmentShreddedAnywhere, isSpaceCompartmentShredded } from "../runtime/basis.ts";
import { ASYNC_SUBTASK_RECIPE_TAG } from "../runtime/collaboration-baseline.ts";
import { isIdentifiedHumanOwner } from "../runtime/detached-runs.ts";
import { isUnrestrictedHuman } from "../routes/helpers.ts";
import { redactBySpaceScope } from "../security/shared-space-policy.ts";
import { computeSpaceMandateFingerprint } from "../services/trust-cells.ts";
import type {
  AuthSecurityDeps,
  DaemonAuthContext,
  RouteMemoryWikiDeps,
  RouteStorageCoreDeps,
  S2Deps,
} from "../types.ts";
import { isS2FiberShredded } from "./saga-backend.ts";

export type WorkQueueBuilderDeps = Pick<RouteStorageCoreDeps, "kernel" | "store" | "envelopeStore" | "nowMs"> &
  Pick<AuthSecurityDeps, "getRedactorForAuth" | "getRedactorForSpace"> &
  Pick<RouteMemoryWikiDeps, "memoryStore"> &
  Pick<S2Deps, "activeS2RunAborts" | "enableDetachedRuns"> &
  Partial<Pick<S2Deps, "activeWorkStore">>;

/**
 * Muse-style cross-Space Work Queue aggregator ("思岚正在做什么").
 * Surfaces live S2 chat runs, running/queued async sub-agents & collaborations,
 * pending human confirmations, and the 10 most recent completed background tasks/subtasks
 * (strictly excluding raw chat turns from `recentCompleted`).
 */
export function buildCrossSpaceWorkQueueSnapshot(
  deps: WorkQueueBuilderDeps,
  auth: DaemonAuthContext,
): WorkQueueResponse {
  const unrestricted = isUnrestrictedHuman(auth);
  const candidateSpaces: Space[] = unrestricted
    ? deps.store.listSpaces({ includeArchived: false })
    : auth.spaceId
      ? (() => {
          const owned = deps.store.getSpace(auth.spaceId);
          return owned && owned.lifecycleState === "active" ? [owned] : [];
        })()
      : [];
  const activeSpaces = candidateSpaces.filter((s) => !isSpaceCompartmentShredded(deps, s));
  const spaceById = new Map<string, Space>(activeSpaces.map((s) => [s.id, s]));

  const redactForSpace = (spaceId: string, raw: string, maxLen: number): string => {
    const spaceRedactor = deps.getRedactorForSpace(spaceId);
    const scrubbed = scrubSecretPatterns(spaceRedactor.size() > 0 ? spaceRedactor.redactText(raw) : raw);
    const scoped = redactBySpaceScope(deps, auth, scrubbed, spaceId);
    return scoped.length <= maxLen ? scoped : `${scoped.slice(0, Math.max(0, maxLen - 1))}…`;
  };

  const currentEpoch = deps.kernel.getAuthorityEpoch();
  const actorId = `${auth.isHuman ? "human" : "agent"}:${(auth.principal ?? "unknown").trim() || "unknown"}`;
  const excluded = deps.store.collectExcludedState();
  const excludedBotIds = new Set<string>(excluded.botIds);
  const excludedCmpIds = new Set<string>(excluded.compartmentIds);
  for (const bot of deps.store.bots.listBots({ includeArchived: true })) {
    if (isBotCompartmentShredded(deps, bot)) {
      excludedBotIds.add(bot.id);
      excludedCmpIds.add(bot.compartmentId);
    }
  }

  const activeRuns: WorkQueueActiveRunItem[] = [];
  const seenActiveIds = new Set<string>();
  const pendingConfirmations: WorkQueuePendingConfirmationItem[] = [];
  const coveredPendingEffectIds = new Set<string>();
  const completedCandidates: WorkQueueCompletedItem[] = [];

  // 1. Pending S2 confirmation/batch/mcp fibers per active Space
  const suspendedRunIdToFiber = new Map<string, { fiberId: string; summary: string; createdAtMs: number }>();
  for (const sp of activeSpaces) {
    const mandateFp = computeSpaceMandateFingerprint(deps.store, sp.id);
    const spaceName = redactForSpace(sp.id, sp.name, 200);
    try {
      const fiberArtIds = deps.envelopeStore.listCompartmentArtifactIds(sp.compartmentId, "sessions", "s2_fiber_");
      for (const artId of fiberArtIds) {
        const raw = deps.envelopeStore.loadCompartmentArtifact<unknown>(sp.compartmentId, "sessions", artId);
        const parsed = S2SuspendedFiberStateSchema.safeParse(raw);
        if (!parsed.success) continue;
        const fiber = parsed.data;
        if (
          fiber.spaceId !== sp.id ||
          fiber.compartmentId !== sp.compartmentId ||
          fiber.status !== "suspended" ||
          fiber.authorityEpoch !== currentEpoch ||
          fiber.mandateFingerprint !== mandateFp ||
          isS2FiberShredded(deps.store, sp.id, fiber.fiberId) ||
          (fiber.ownership.ownerBotId && excludedBotIds.has(fiber.ownership.ownerBotId))
        ) {
          continue;
        }
        if (fiber.effectId) coveredPendingEffectIds.add(fiber.effectId);
        const safeSummary = redactForSpace(sp.id, fiber.summary, 500);
        pendingConfirmations.push({
          id: fiber.fiberId,
          label: safeSummary,
          spaceId: sp.id,
          spaceName,
          createdAtMs: fiber.createdAtMs,
        });
        if (fiber.ownership.runId) {
          suspendedRunIdToFiber.set(fiber.ownership.runId, {
            fiberId: fiber.fiberId,
            summary: safeSummary,
            createdAtMs: fiber.createdAtMs,
          });
        }
      }
    } catch {
      // skip unreadable compartment artifacts
    }
  }

  // Also include pending Ring-0 Prepared effects not already covered by an S2 fiber
  try {
    const effectSpaceMap = deps.store.listEffectSpaceMappings();
    for (const [effectId, spId] of effectSpaceMap.entries()) {
      if (coveredPendingEffectIds.has(effectId)) continue;
      const sp = spaceById.get(spId);
      if (!sp) continue;
      const eff = deps.kernel.getEffect(effectId);
      if (!eff || eff.state !== "Prepared") continue;
      const rawTarget =
        typeof eff.target_path === "string" && eff.target_path.trim() ? eff.target_path : `待确认操作 (${effectId})`;
      pendingConfirmations.push({
        id: effectId,
        label: redactForSpace(sp.id, rawTarget, 500),
        spaceId: sp.id,
        spaceName: redactForSpace(sp.id, sp.name, 200),
        createdAtMs: typeof eff.created_at_ms === "number" && eff.created_at_ms >= 0 ? eff.created_at_ms : deps.nowMs(),
      });
    }
  } catch {
    // non-fatal effect mapping scan
  }

  // 2. Live in-flight S2 runs (`deps.activeS2RunAborts`)
  for (const [runId, entry] of deps.activeS2RunAborts.entries()) {
    if (entry.controller.signal.aborted || !entry.spaceId) continue;
    const sp = spaceById.get(entry.spaceId);
    if (!sp) continue;
    if (entry.botId && excludedBotIds.has(entry.botId)) continue;
    const bot = entry.botId ? deps.store.bots.getBot(entry.botId) : null;
    const agentLabel = bot ? redactForSpace(sp.id, bot.name, 160) : "思岚";
    const susp = suspendedRunIdToFiber.get(runId);
    seenActiveIds.add(runId);
    activeRuns.push({
      id: runId,
      kind: "chat",
      title: susp ? susp.summary.slice(0, 400) : redactForSpace(sp.id, `${sp.name} 对话执行中`, 400),
      status: susp ? "waiting_confirmation" : "running",
      startedAtMs: susp?.createdAtMs ?? deps.nowMs(),
      spaceId: sp.id,
      spaceName: redactForSpace(sp.id, sp.name, 200),
      agentLabel,
      detail: susp ? "等待人工确认" : "正在思考与执行工具",
    });
  }

  // 3. Detached background S2 attempts (running/waiting -> activeRuns; terminal -> recentCompleted)
  if (
    unrestricted &&
    isIdentifiedHumanOwner(actorId) &&
    deps.enableDetachedRuns === true &&
    deps.store.attempts.isDetachedStorageEnabled()
  ) {
    for (const sp of activeSpaces) {
      if (sp.spaceKind !== "personal") continue;
      const attempts = deps.store.attempts.listDetachedRunsForOwner({
        spaceId: sp.id,
        ownerActorId: actorId,
        limit: 25,
      });
      const spaceName = redactForSpace(sp.id, sp.name, 200);
      for (const att of attempts) {
        const activeGoal = att.conversationId
          ? deps.activeWorkStore?.getActiveWork(sp.id, att.conversationId)?.currentGoal
          : undefined;
        const title = redactForSpace(sp.id, activeGoal || `${sp.name} 后台任务`, 400);
        if (att.status === "running") {
          if (!seenActiveIds.has(att.runId)) {
            seenActiveIds.add(att.runId);
            const susp = suspendedRunIdToFiber.get(att.runId);
            activeRuns.push({
              id: att.runId,
              kind: "chat",
              title,
              status: susp || att.suspendedFiberId ? "waiting_confirmation" : "running",
              startedAtMs: att.startedAtMs,
              spaceId: sp.id,
              spaceName,
              agentLabel: "思岚",
              detail: susp || att.suspendedFiberId ? "等待确认后继续" : "后台持续执行中",
            });
          }
        } else if (att.suspendedFiberId && suspendedRunIdToFiber.has(att.runId) && !seenActiveIds.has(att.runId)) {
          seenActiveIds.add(att.runId);
          activeRuns.push({
            id: att.runId,
            kind: "chat",
            title,
            status: "waiting_confirmation",
            startedAtMs: att.startedAtMs,
            spaceId: sp.id,
            spaceName,
            agentLabel: "思岚",
            detail: "已暂停等待确认",
          });
        } else {
          completedCandidates.push({
            id: att.runId,
            kind: "chat",
            title,
            status: att.status,
            completedAtMs: att.endedAtMs ?? att.startedAtMs,
            spaceId: sp.id,
            spaceName,
            agentLabel: "思岚",
            detail: att.stopReason ? redactForSpace(sp.id, att.stopReason, 500) : "后台任务已结束",
          });
        }
      }
    }
  }

  // 4. Collaborations & Async Sub-Agents across all visible active Spaces
  for (const sp of activeSpaces) {
    const spaceName = redactForSpace(sp.id, sp.name, 200);
    const bundles = deps.store.collaborations.listRunsBySpace(sp.id, {
      excludedBotIds,
      excludedCompartmentIds: excludedCmpIds,
    });
    for (const bundle of bundles) {
      if (isCompartmentShreddedAnywhere(deps, bundle.run.compartmentId)) continue;
      const isSubagent = bundle.run.recipeTag === ASYNC_SUBTASK_RECIPE_TAG;
      if (isSubagent && (!unrestricted || bundle.run.initiatorActor !== actorId)) continue;
      const kind = isSubagent ? ("subagent" as const) : ("collaboration" as const);
      const firstPart = bundle.participants[0];
      const rawAgentLabel = firstPart
        ? firstPart.roleLabel || firstPart.harness
        : isSubagent
          ? "子代理"
          : "多智能体协作";
      const agentLabel = redactForSpace(sp.id, rawAgentLabel, 160);
      const title = redactForSpace(sp.id, bundle.run.goal, 400);
      const st = bundle.run.status;

      if (st === "running" || st === "planned" || st === "paused_recoverable") {
        if (seenActiveIds.has(bundle.run.id)) continue;
        seenActiveIds.add(bundle.run.id);
        const mappedStatus =
          st === "planned"
            ? ("queued" as const)
            : st === "paused_recoverable"
              ? ("waiting_confirmation" as const)
              : ("running" as const);
        const detail =
          st === "planned"
            ? "队列等待调度中"
            : st === "paused_recoverable"
              ? "协作已暂停，等待确认恢复"
              : `第 ${Math.max(1, bundle.run.currentRound + 1)}/${bundle.run.maxRounds} 轮执行中`;
        activeRuns.push({
          id: bundle.run.id,
          kind,
          title,
          status: mappedStatus,
          startedAtMs: bundle.run.createdAtMs,
          spaceId: sp.id,
          spaceName,
          agentLabel,
          detail: redactForSpace(sp.id, detail, 500),
        });
      } else {
        const summaryDetail =
          bundle.run.consensusSummary || bundle.rounds[bundle.rounds.length - 1]?.summary || `已完成 (${st})`;
        completedCandidates.push({
          id: bundle.run.id,
          kind,
          title,
          status: st,
          completedAtMs: bundle.run.completedAtMs ?? bundle.run.updatedAtMs,
          spaceId: sp.id,
          spaceName,
          agentLabel,
          detail: redactForSpace(sp.id, summaryDetail, 500),
        });
      }
    }
  }

  activeRuns.sort((a, b) => b.startedAtMs - a.startedAtMs);
  pendingConfirmations.sort((a, b) => b.createdAtMs - a.createdAtMs);
  completedCandidates.sort((a, b) => b.completedAtMs - a.completedAtMs);

  return WorkQueueResponseSchema.parse({
    activeRuns,
    pendingConfirmations,
    recentCompleted: completedCandidates.slice(0, 10),
  });
}
