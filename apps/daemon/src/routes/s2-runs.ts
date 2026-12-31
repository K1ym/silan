import type { Hono } from "hono";
import { z } from "zod";
import type { S2DeliveredQueuedMessage } from "../../../../packages/cognition/src/index.ts";
import {
  DetachedRunStatusViewSchema,
  IdSchema,
  S2PersistedTurnTrajectorySchema,
  S2RunStopResponseSchema,
  type ExecutorAttemptRecord,
  type S2RunStopResponse,
  type Space,
} from "../../../../packages/contracts/src/index.ts";
import { assertArtifactsDirIntegrity } from "../../../../packages/ports/src/effects/index.ts";
import type { ModelTurnRequest, ModelTurnResult } from "../../../../packages/ports/src/model/index.ts";
import { type captureRunBasis, validateRunBasis } from "../runtime/basis.ts";
import { createGuardedTurnSseResponse } from "../runtime/bot-turn.ts";
import {
  type DetachedEffectSummaryCollector,
  publishDetachedRunSettlement,
  publishDetachedRunUpdated,
  resolveDetachedStopReason,
} from "../runtime/detached-runs.ts";
import type { startStandaloneExecutorTurn } from "../runtime/executor-turn-bridge.ts";
import { ensureNonEmptySingleTurnResult } from "../runtime/single-turn-fallback.ts";
import { type buildTurnRedactor, resolveProviderApiKey } from "../runtime/tools.ts";
import { buildDetachedRunStatus } from "../s2/run-status.ts";
import type { RuntimeS2RunConfig } from "../s2/space-instructions.ts";
import { buildTraceArtifactId } from "../s2/trajectory-store.ts";
import { markSharedSpaceResponse } from "../security/shared-space-policy.ts";
import type { AttemptRunRuntimeMeta, DetachedAttemptRecord, ObservedAttemptAbortReason } from "../stores/attempts.ts";
import { buildStructured409Body } from "../stores/cursor-monotonic.ts";
import type { ActiveS2RunAbort, DaemonAuthContext, DaemonVariables, RouteSafeDaemonDeps } from "../types.ts";
import { resolvePersonalOrAuthorizedSpace } from "./conversations.ts";
import {
  containsForbiddenClientAuthField,
  deriveActorId,
  isUnrestrictedHuman,
} from "./helpers.ts";

const StopS2RunBodySchema = z.object({}).strict();

function readSnapshotCursor(deps: RouteSafeDaemonDeps): number | undefined {
  return typeof deps.store.getLatestCursor === "function" ? deps.store.getLatestCursor() : undefined;
}

function isIdentifiedHumanActor(actorId: string | undefined): actorId is string {
  return Boolean(actorId && actorId !== "human:unknown" && actorId !== "human:anonymous" && actorId.startsWith("human:"));
}

function resolveActiveAbortReason(entry: ActiveS2RunAbort): ObservedAttemptAbortReason {
  if (entry.abortReason) return entry.abortReason;
  const reason = entry.controller.signal.reason;
  const msg = reason instanceof Error ? reason.message : typeof reason === "string" ? reason : "";
  if (/^DaemonShuttingDown\b/.test(msg)) return "shutdown";
  return "signal_aborted";
}

function verifyPersistedRunOwnership(
  deps: RouteSafeDaemonDeps,
  space: Space,
  runId: string,
): { verified: true; ownerActorId: string; botId: string | null } | { verified: false } {
  if (!runId.startsWith("run_") || runId.length <= 4) return { verified: false };
  const turnId = runId.slice(4);
  if (turnId.trim() !== turnId || !IdSchema.safeParse(turnId).success) return { verified: false };
  try {
    assertArtifactsDirIntegrity(deps.dataDir, space.compartmentId);
    const raw = deps.envelopeStore.loadCompartmentArtifact<unknown>(
      space.compartmentId,
      "sessions",
      buildTraceArtifactId(turnId),
    );
    if (!raw) return { verified: false };
    const parsed = S2PersistedTurnTrajectorySchema.safeParse(raw);
    if (!parsed.success) return { verified: false };
    const traj = parsed.data;
    if (
      traj.runId !== runId ||
      traj.turnId !== turnId ||
      traj.spaceId !== space.id ||
      traj.compartmentId !== space.compartmentId ||
      !traj.actorId
    ) {
      return { verified: false };
    }
    return { verified: true, ownerActorId: traj.actorId, botId: traj.botId };
  } catch {
    return { verified: false };
  }
}

function mapStopReasonToAbortReason(stopReason: string | null | undefined): ObservedAttemptAbortReason | undefined {
  if (stopReason === "user_stop") return "user_stop";
  if (stopReason === "authority_revoked" || stopReason === "authority_flipped") return "authority_revoked";
  if (stopReason === "daemon_shutdown" || stopReason === "daemon_restart") return "shutdown";
  if (stopReason === "signal_aborted") return "signal_aborted";
  return undefined;
}

function buildTerminalStopPayload(params: {
  spaceId: string;
  runId: string;
  attempt: ExecutorAttemptRecord | DetachedAttemptRecord;
  activeEntry?: ActiveS2RunAbort;
  runtimeMeta?: AttemptRunRuntimeMeta | null;
  snapshotCursor?: number;
}): S2RunStopResponse {
  const { spaceId, runId, attempt, activeEntry, runtimeMeta, snapshotCursor } = params;
  const rawStopReason = "stopReason" in attempt ? attempt.stopReason : undefined;
  const persistedStopReason =
    typeof rawStopReason === "string" && rawStopReason.trim().length > 0 ? rawStopReason.trim().slice(0, 64) : undefined;
  const cursorField = snapshotCursor !== undefined ? { snapshotCursor } : {};
  if (attempt.status === "completed") {
    return S2RunStopResponseSchema.parse({
      ok: true,
      runId,
      spaceId,
      state: "completed",
      stopRequested: false,
      alreadyTerminal: true,
      attemptStatus: attempt.status,
      ...cursorField,
    });
  }
  if (attempt.status === "interrupted") {
    return S2RunStopResponseSchema.parse({
      ok: true,
      runId,
      spaceId,
      state: "interrupted",
      stopRequested: false,
      alreadyTerminal: true,
      attemptStatus: attempt.status,
      ...(persistedStopReason ? { stopReason: persistedStopReason } : {}),
      ...cursorField,
    });
  }
  if (attempt.status === "aborted") {
    const abortReason =
      mapStopReasonToAbortReason(persistedStopReason) ??
      runtimeMeta?.abortReason ??
      (activeEntry?.controller.signal.aborted ? resolveActiveAbortReason(activeEntry) : activeEntry?.abortReason);
    return S2RunStopResponseSchema.parse({
      ok: true,
      runId,
      spaceId,
      state: "aborted",
      stopRequested: false,
      alreadyTerminal: true,
      attemptStatus: attempt.status,
      ...(abortReason ? { abortReason } : {}),
      ...(persistedStopReason ? { stopReason: persistedStopReason } : {}),
      ...cursorField,
    });
  }
  return S2RunStopResponseSchema.parse({
    ok: true,
    runId,
    spaceId,
    state: "failed",
    stopRequested: false,
    alreadyTerminal: true,
    attemptStatus: attempt.status,
    ...cursorField,
  });
}

/**
 * Registers S2 run observation and explicit stop control routes:
 * - `GET /api/spaces/:id/s2/runs/:runId` (gated by `enableDetachedRuns === true`, pure read-only truth projection)
 * - `POST /api/spaces/:id/s2/runs/:runId/stop` (identified unrestricted human owner, active personal space, main-agent turn only).
 */
export function registerS2RunRoutes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: RouteSafeDaemonDeps,
): void {
  app.get("/api/spaces/:id/s2/runs", (c) => {
    const auth = c.get("auth");
    const spaceId = c.req.param("id");
    if (spaceId.trim() !== spaceId || !IdSchema.safeParse(spaceId).success) {
      return c.json({ error: "InvalidSpaceId" }, 400);
    }
    const resolvedSpace = resolvePersonalOrAuthorizedSpace(c, deps, spaceId);
    if (!resolvedSpace.ok) return resolvedSpace.res;
    const { space } = resolvedSpace;
    markSharedSpaceResponse(c, deps, space.id);

    const actorId = deriveActorId(auth);
    const runs: Array<{
      runId: string;
      spaceId: string;
      state: "running";
      botId: string | null;
      abortRequested: boolean;
    }> = [];
    if (isIdentifiedHumanActor(actorId)) {
      for (const [runId, entry] of deps.activeS2RunAborts.entries()) {
        if (entry.spaceId === space.id && entry.ownerActorId === actorId) {
          runs.push({
            runId,
            spaceId: space.id,
            state: "running",
            botId: entry.botId,
            abortRequested: entry.controller.signal.aborted,
          });
        }
      }
    }
    return c.json(
      {
        ok: true,
        spaceId: space.id,
        runs,
        ...(readSnapshotCursor(deps) !== undefined ? { snapshotCursor: readSnapshotCursor(deps) } : {}),
      },
      200,
    );
  });

  app.get("/api/spaces/:id/s2/runs/:runId", (c) => {
    if (deps.enableDetachedRuns !== true || !deps.store.attempts.isDetachedStorageEnabled()) {
      return c.json({ error: "DetachedExecutionDisabled: enableDetachedRuns is disabled" }, 501);
    }
    const auth = c.get("auth");
    if (!isUnrestrictedHuman(auth)) {
      return c.json(
        { error: "SovereignGateDenied: inspecting S2 run status requires unrestricted human authority" },
        403,
      );
    }
    const actorId = deriveActorId(auth);
    if (!isIdentifiedHumanActor(actorId)) {
      return c.json(
        { error: "SovereignGateDenied: inspecting S2 run status requires an identified human owner" },
        403,
      );
    }
    const spaceId = c.req.param("id");
    const runId = c.req.param("runId");
    if (spaceId.trim() !== spaceId || !IdSchema.safeParse(spaceId).success) {
      return c.json({ error: "InvalidSpaceId" }, 400);
    }
    if (runId.trim() !== runId || !IdSchema.safeParse(runId).success) {
      return c.json({ error: "InvalidRunId" }, 400);
    }
    const resolvedSpace = resolvePersonalOrAuthorizedSpace(c, deps, spaceId);
    if (!resolvedSpace.ok) return resolvedSpace.res;
    const { space } = resolvedSpace;
    markSharedSpaceResponse(c, deps, space.id);
    if (space.spaceKind !== "personal") {
      return c.json(
        { error: "SpaceScopeUnsupported: detached run observation is only supported in personal spaces" },
        403,
      );
    }
    if (space.status !== "active" || space.lifecycleState !== "active" || space.archivedAtMs !== null) {
      return c.json(
        buildStructured409Body({
          code: "space_archived",
          error: `SpaceArchived: wake space '${space.id}' before inspecting S2 runs`,
          spaceId: space.id,
          runId,
          snapshotCursor: readSnapshotCursor(deps),
        }),
        409,
      );
    }

    const inspected = deps.store.attempts.inspectDetachedRunOwnership(space.id, runId);
    if (!inspected.found) return c.json({ error: "RunNotFound" }, 404);
    const attempt = inspected.attempt;
    if (attempt.botId !== null) {
      return c.json(
        { error: "RunScopeUnsupported: inspecting bot runs is outside personal main-agent scope" },
        403,
      );
    }
    if (!isIdentifiedHumanActor(attempt.ownerActorId ?? undefined)) {
      return c.json(
        { error: "RunOwnershipUnverifiable: run lacks verifiable human ownership" },
        403,
      );
    }
    if (attempt.ownerActorId !== actorId) {
      return c.json(
        { error: "RunOwnershipMismatch: cannot inspect another principal's S2 run" },
        403,
      );
    }
    const statusView = DetachedRunStatusViewSchema.parse(
      buildDetachedRunStatus(deps, space, attempt, { snapshotCursor: readSnapshotCursor(deps) }),
    );
    return c.json(statusView, 200);
  });
  app.post("/api/spaces/:id/s2/runs/:runId/stop", async (c) => {
    const auth = c.get("auth");
    if (!isUnrestrictedHuman(auth)) {
      return c.json(
        { error: "SovereignGateDenied: stopping an S2 run requires unrestricted human authority" },
        403,
      );
    }
    const actorId = deriveActorId(auth);
    if (!isIdentifiedHumanActor(actorId)) {
      return c.json(
        { error: "SovereignGateDenied: stopping an S2 run requires an identified human owner" },
        403,
      );
    }

    const spaceId = c.req.param("id");
    const runId = c.req.param("runId");
    if (spaceId.trim() !== spaceId || !IdSchema.safeParse(spaceId).success) {
      return c.json({ error: "InvalidSpaceId" }, 400);
    }
    if (runId.trim() !== runId || !IdSchema.safeParse(runId).success) {
      return c.json({ error: "InvalidRunId" }, 400);
    }

    let rawBody = "";
    try {
      rawBody = await c.req.raw.text();
    } catch {
      return c.json({ error: "InvalidJsonBody" }, 400);
    }
    if (rawBody.trim().length > 0) {
      let parsedRaw: unknown;
      try {
        parsedRaw = JSON.parse(rawBody);
      } catch {
        return c.json({ error: "InvalidJsonBody" }, 400);
      }
      const forbiddenField = containsForbiddenClientAuthField(parsedRaw);
      if (forbiddenField) {
        return c.json(
          { error: `SovereignGateDenied: forbidden client authority field '${forbiddenField}'` },
          403,
        );
      }
      const parsedBody = StopS2RunBodySchema.safeParse(parsedRaw);
      if (!parsedBody.success) {
        const issue = parsedBody.error.issues[0];
        return c.json(
          { error: `ValidationError: ${issue?.path.join(".") || "body"} ${issue?.message ?? "invalid"}` },
          400,
        );
      }
    }

    const resolvedSpace = resolvePersonalOrAuthorizedSpace(c, deps, spaceId);
    if (!resolvedSpace.ok) return resolvedSpace.res;
    const { space } = resolvedSpace;
    markSharedSpaceResponse(c, deps, space.id);
    if (space.spaceKind !== "personal") {
      return c.json(
        { error: "SpaceScopeUnsupported: explicit stop is only supported in personal spaces" },
        403,
      );
    }
    if (space.status !== "active" || space.lifecycleState !== "active" || space.archivedAtMs !== null) {
      return c.json(
        buildStructured409Body({
          code: "space_archived",
          error: `SpaceArchived: wake space '${space.id}' before controlling S2 runs`,
          spaceId: space.id,
          runId,
          snapshotCursor: readSnapshotCursor(deps),
        }),
        409,
      );
    }

    const activeEntry = deps.activeS2RunAborts.get(runId);
    if (activeEntry) {
      if (activeEntry.spaceId !== space.id) {
        return c.json({ error: "RunNotFound" }, 404);
      }
      if (activeEntry.botId !== null) {
        return c.json(
          { error: "RunScopeUnsupported: stopping bot runs is outside personal main-agent stop scope" },
          403,
        );
      }
      if (!isIdentifiedHumanActor(activeEntry.ownerActorId)) {
        return c.json(
          { error: "RunOwnershipUnknown: active run lacks verifiable human ownership" },
          403,
        );
      }
      if (activeEntry.ownerActorId !== actorId) {
        return c.json(
          { error: "RunOwnershipMismatch: cannot stop another principal's active S2 run" },
          403,
        );
      }

      // Guard terminal-state race: if this exact signal's attempt already settled before `.finally()` cleaned up
      // `activeS2RunAborts`, return the true settled state without overwriting or fabricating an abort.
      const boundAttemptId = deps.store.attempts.getAttemptIdForSignal(activeEntry.controller.signal);
      const boundAttempt = boundAttemptId
        ? deps.enableDetachedRuns === true && deps.store.attempts.isDetachedStorageEnabled()
          ? deps.store.attempts.getDetachedAttemptById(boundAttemptId)
          : deps.store.attempts.getAttempt(boundAttemptId)
        : null;
      if (boundAttempt && boundAttempt.status !== "running") {
        const runtimeMeta = deps.store.attempts.getRunRuntimeMeta(space.id, runId);
        return c.json(
          buildTerminalStopPayload({
            spaceId: space.id,
            runId,
            attempt: boundAttempt,
            activeEntry,
            runtimeMeta,
            snapshotCursor: readSnapshotCursor(deps),
          }),
          200,
        );
      }

      activeEntry.steerQueue?.close();
      if (!activeEntry.controller.signal.aborted) {
        if (activeEntry.abortReason === undefined) {
          activeEntry.abortReason = "user_stop";
        }
        const activeReason = activeEntry.abortReason;
        deps.store.attempts.recordRunRuntimeMeta({
          spaceId: space.id,
          runId,
          botId: null,
          ownerActorId: activeEntry.ownerActorId,
          abortReason: activeReason,
        });
        activeEntry.controller.abort(new Error("StoppedByUser"));
        const snapshotCursor = readSnapshotCursor(deps);
        return c.json(
          S2RunStopResponseSchema.parse({
            ok: true,
            runId,
            spaceId: space.id,
            state: "stop_requested",
            stopRequested: activeReason === "user_stop",
            alreadyTerminal: false,
            attemptStatus: boundAttempt?.status ?? "running",
            abortReason: activeReason,
            ...(snapshotCursor !== undefined ? { snapshotCursor } : {}),
          }),
          202,
        );
      }

      const observedReason = resolveActiveAbortReason(activeEntry);
      deps.store.attempts.recordRunRuntimeMeta({
        spaceId: space.id,
        runId,
        botId: null,
        ownerActorId: activeEntry.ownerActorId,
        abortReason: observedReason,
      });
      const snapshotCursor = readSnapshotCursor(deps);
      return c.json(
        S2RunStopResponseSchema.parse({
          ok: true,
          runId,
          spaceId: space.id,
          state: "stop_requested",
          stopRequested: observedReason === "user_stop",
          alreadyTerminal: false,
          attemptStatus: boundAttempt?.status ?? "running",
          abortReason: observedReason,
          ...(snapshotCursor !== undefined ? { snapshotCursor } : {}),
        }),
        202,
      );
    }

    const detachedEnabled = deps.enableDetachedRuns === true && deps.store.attempts.isDetachedStorageEnabled();
    const detachedInspect = detachedEnabled ? deps.store.attempts.inspectDetachedRunOwnership(space.id, runId) : null;
    const latestAttempt: ExecutorAttemptRecord | DetachedAttemptRecord | null = detachedInspect
      ? (detachedInspect.found ? detachedInspect.attempt : null)
      : deps.store.attempts.getLatestByRunId(space.id, runId);
    if (!latestAttempt || latestAttempt.spaceId !== space.id) {
      return c.json({ error: "RunNotFound" }, 404);
    }
    if (latestAttempt.botId !== null) {
      return c.json(
        { error: "RunScopeUnsupported: stopping bot runs is outside personal main-agent stop scope" },
        403,
      );
    }

    const detachedOwner = "ownerActorId" in latestAttempt ? latestAttempt.ownerActorId : null;
    const persisted = detachedOwner ? { verified: false as const } : verifyPersistedRunOwnership(deps, space, runId);
    const runtimeMeta = deps.store.attempts.getRunRuntimeMeta(space.id, runId);
    if (detachedOwner) {
      if (!isIdentifiedHumanActor(detachedOwner)) {
        return c.json(
          { error: "RunOwnershipUnverifiable: settled run lacks verifiable human ownership" },
          403,
        );
      }
      if (detachedOwner !== actorId) {
        return c.json(
          { error: "RunOwnershipMismatch: cannot stop another principal's S2 run" },
          403,
        );
      }
    } else if (persisted.verified) {
      if (persisted.botId !== null) {
        return c.json(
          { error: "RunScopeUnsupported: stopping bot runs is outside personal main-agent stop scope" },
          403,
        );
      }
      if (!isIdentifiedHumanActor(persisted.ownerActorId)) {
        return c.json(
          { error: "RunOwnershipUnverifiable: settled run lacks verifiable human ownership" },
          403,
        );
      }
      if (persisted.ownerActorId !== actorId) {
        return c.json(
          { error: "RunOwnershipMismatch: cannot stop another principal's S2 run" },
          403,
        );
      }
    } else if (runtimeMeta && runtimeMeta.spaceId === space.id && runtimeMeta.runId === runId) {
      if (runtimeMeta.botId !== null) {
        return c.json(
          { error: "RunScopeUnsupported: stopping bot runs is outside personal main-agent stop scope" },
          403,
        );
      }
      if (!isIdentifiedHumanActor(runtimeMeta.ownerActorId)) {
        return c.json(
          { error: "RunOwnershipUnverifiable: settled run lacks verifiable human ownership" },
          403,
        );
      }
      if (runtimeMeta.ownerActorId !== actorId) {
        return c.json(
          { error: "RunOwnershipMismatch: cannot stop another principal's S2 run" },
          403,
        );
      }
    } else {
      return c.json(
        { error: "RunOwnershipUnverifiable: cannot verify run ownership after settlement" },
        403,
      );
    }

    if (latestAttempt.status === "running") {
      return c.json(
        { error: "RunNotActive: run attempt is not actively attached to this daemon" },
        409,
      );
    }

    return c.json(
      buildTerminalStopPayload({
        spaceId: space.id,
        runId,
        attempt: latestAttempt,
        runtimeMeta,
        snapshotCursor: readSnapshotCursor(deps),
      }),
      200,
    );
  });
}

export async function resolveExplicitTurnProviderOrGateway(params: {
  deps: RouteSafeDaemonDeps;
  auth: DaemonAuthContext;
  rawObj: Record<string, unknown>;
  rawProviderId: unknown;
  rawGatewayId: unknown;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const { deps, auth, rawObj, rawProviderId, rawGatewayId } = params;
  if (rawProviderId !== undefined && (typeof rawProviderId !== "string" || rawProviderId.trim().length === 0 || rawProviderId.trim().length > 64)) {
    return { ok: false, error: "ValidationError: providerId must be a 1..64 char string" };
  }
  if (rawGatewayId !== undefined && (typeof rawGatewayId !== "string" || rawGatewayId.trim().length === 0 || rawGatewayId.trim().length > 64)) {
    return { ok: false, error: "ValidationError: gatewayId must be a 1..64 char string" };
  }
  const explicitProviderId = typeof rawProviderId === "string" ? rawProviderId.trim() : undefined;
  const explicitGatewayId = typeof rawGatewayId === "string" ? rawGatewayId.trim() : undefined;
  if (explicitGatewayId === undefined && explicitProviderId === undefined) return { ok: true };

  const settings = deps.getRuntimeModelSettings();
  const requestedModelOnRaw = typeof rawObj.modelId === "string" ? rawObj.modelId.trim() : undefined;
  if (explicitGatewayId !== undefined) {
    const gw = settings.customGateways.find(
      (g) => g.enabled !== false && (g.id === explicitGatewayId || g.providerId === explicitGatewayId),
    );
    if (!gw) {
      return { ok: false, error: `GatewayNotConfigured: gateway '${explicitGatewayId}' is not configured or is disabled` };
    }
    if (
      (explicitProviderId !== undefined && explicitProviderId !== gw.providerId && explicitProviderId !== gw.id) ||
      (typeof rawObj.provider === "string" && rawObj.provider.trim() !== gw.providerId)
    ) {
      return { ok: false, error: `ProviderGatewayMismatch: gateway '${explicitGatewayId}' belongs to provider '${gw.providerId}'` };
    }
    if (requestedModelOnRaw && !gw.models.some((m) => m.id === requestedModelOnRaw)) {
      return { ok: false, error: `ModelNotConfiguredOnGateway: model '${requestedModelOnRaw}' is not configured on gateway '${explicitGatewayId}'` };
    }
    rawObj.provider = gw.providerId;
    if (!requestedModelOnRaw && gw.models[0]?.id) rawObj.modelId = gw.models[0].id;
    return { ok: true };
  }

  if (typeof rawObj.provider === "string" && rawObj.provider.trim() !== explicitProviderId) {
    return { ok: false, error: "ValidationError: conflicting 'provider' and 'providerId' supplied" };
  }
  const matchingGw = settings.customGateways.find(
    (g) => g.enabled !== false && (g.providerId === explicitProviderId || g.id === explicitProviderId),
  );
  const resolvedProv = matchingGw ? matchingGw.providerId : explicitProviderId!;
  const targetSpId = typeof rawObj.spaceId === "string" ? rawObj.spaceId : null;
  const hasVaultKey = Boolean(await resolveProviderApiKey(deps, resolvedProv, targetSpId, auth));
  const isConfiguredProvider =
    Boolean(matchingGw) ||
    deps.modelPort.hasRegisteredProvider(resolvedProv) ||
    hasVaultKey ||
    settings.defaultProvider === resolvedProv ||
    deps.defaultModel?.provider === resolvedProv;
  if (!isConfiguredProvider) {
    return { ok: false, error: `ProviderNotConfigured: provider '${explicitProviderId}' is not configured` };
  }
  if (matchingGw && requestedModelOnRaw && !matchingGw.models.some((m) => m.id === requestedModelOnRaw)) {
    return { ok: false, error: `ModelNotConfiguredOnGateway: model '${requestedModelOnRaw}' is not configured on gateway '${matchingGw.id}'` };
  }
  rawObj.provider = resolvedProv;
  if (matchingGw && !requestedModelOnRaw && matchingGw.models[0]?.id) {
    rawObj.modelId = matchingGw.models[0].id;
  }
  return { ok: true };
}

type BridgedTurnHandle = ReturnType<typeof startStandaloneExecutorTurn>;
type TurnRedactorBundle = ReturnType<typeof buildTurnRedactor>;

export function buildDetachedRuntimeTurnHooks(params: {
  deps: RouteSafeDaemonDeps;
  auth: DaemonAuthContext;
  space: Space;
  runBasis: ReturnType<typeof captureRunBasis>;
  acceptedAttemptId: string;
  candidateRunId: string;
  conversationId: string;
  turnId: string;
  turnAbort: { controller: AbortController };
  effectCollector: DetachedEffectSummaryCollector;
  turnRedactor: TurnRedactorBundle;
  allowedToolNames: ReadonlySet<string>;
  turnReq: ModelTurnRequest;
  effectiveLocale: "zh" | "en";
  checkSpaceBasis: () => { ok: true } | { ok: false; status: 409; payload: Record<string, unknown> };
  getBridged: () => BridgedTurnHandle;
  onCleanupRequested: () => void;
  commitTurnIfBasisValid: (
    mode: "model" | "local_context_only",
    replyText: string,
    deliveredQueuedMessages?: readonly S2DeliveredQueuedMessage[],
    suspendedFiberId?: string | null,
    turnUsage?: { readonly inputTokens?: number; readonly outputTokens?: number } | null,
    effectiveTurnConfig?: RuntimeS2RunConfig,
    settledModel?: { readonly provider?: string | null; readonly modelId?: string | null },
  ) => { ok: true; safeReply: string } | { ok: false; stalePayload: Record<string, unknown> };
}): Pick<
  Parameters<typeof startStandaloneExecutorTurn>[0],
  | "initialAttemptId"
  | "deferCompletedSettlement"
  | "onExecutorEvent"
  | "onBeforeDispatchedEffect"
  | "getEffectSummary"
  | "onDetachedCleanup"
  | "onDetachedFinalize"
> {
  const {
    deps, auth, space, runBasis, acceptedAttemptId, candidateRunId, conversationId, turnId,
    turnAbort, effectCollector, turnRedactor, allowedToolNames, turnReq, effectiveLocale,
    checkSpaceBasis, getBridged, onCleanupRequested, commitTurnIfBasisValid,
  } = params;

  const settleStaleOrAbortedBeforeCommit = (attemptId: string, basisReason: string) => {
    const isRevoked = basisReason === "authority_epoch_advanced";
    const isDirty = deps.store.attempts.hasDispatchedEffects(attemptId);
    const settled = deps.store.attempts.settleDetachedAttempt(attemptId, {
      status: isRevoked ? "aborted" : isDirty ? "failed_dirty" : "failed_clean",
      stopReason: isRevoked ? "authority_flipped" : null,
      effectSummary: effectCollector.snapshot(),
    });
    if (settled) publishDetachedRunSettlement(deps, { space, attemptId });
  };

  return {
    initialAttemptId: acceptedAttemptId,
    deferCompletedSettlement: true,
    onExecutorEvent: (ev) => {
      effectCollector.observeExecutorEvent(ev);
      if (ev.type === "tool_start" || ev.type === "tool_end") {
        publishDetachedRunUpdated(deps, {
          spaceId: space.id,
          runId: candidateRunId,
          attemptId: acceptedAttemptId,
          conversationId,
          turnId,
          runStatus: "running",
          phase: ev.type,
          toolName: ev.toolName,
          ...(ev.type === "tool_start" && ev.stepIndex !== undefined ? { stepIndex: ev.stepIndex } : {}),
        });
      }
    },
    onBeforeDispatchedEffect: (ref) => effectCollector.observeDispatchedEffect(ref),
    getEffectSummary: () => effectCollector.snapshot(),
    onDetachedCleanup: onCleanupRequested,
    onDetachedFinalize: async ({ stepResult, modelTurnResult, attemptId, persistDefaultOutcome }) => {
      if (turnAbort.controller.signal.aborted) {
        const settledAborted = deps.store.attempts.settleDetachedAttempt(attemptId, {
          status: "aborted",
          stopReason: resolveDetachedStopReason(deps.activeS2RunAborts.get(candidateRunId), turnAbort.controller.signal),
          effectSummary: effectCollector.snapshot(),
        });
        if (settledAborted) publishDetachedRunSettlement(deps, { space, attemptId });
        throw new Error("S2Aborted: run aborted before commit");
      }
      const preBasis = validateRunBasis(deps, runBasis);
      if (!preBasis.ok) {
        settleStaleOrAbortedBeforeCommit(attemptId, preBasis.reason);
        throw new Error(`StaleRunBasis: ${preBasis.reason}`);
      }
      persistDefaultOutcome();
      const rawSafeResult = turnRedactor.redactUnknown(modelTurnResult);
      const filteredResult = {
        ...rawSafeResult,
        toolCalls: rawSafeResult.toolCalls.filter((tc) => allowedToolNames.has(tc.name)),
      };
      let contDispatched = false;
      let contSettled = false;
      const liveDetachedCfg = getBridged().getEffectiveS2RunConfig();
      const detachedContApiKey =
        filteredResult.text.trim().length === 0 &&
        Boolean(stepResult.provider) &&
        stepResult.provider.toLowerCase() !== (turnReq.provider ?? "").toLowerCase()
          ? await resolveProviderApiKey(deps, stepResult.provider, space.id, auth)
          : turnReq.apiKey;
      const contBaseReq: ModelTurnRequest = {
        ...turnReq,
        provider: stepResult.provider || turnReq.provider,
        modelId: stepResult.modelId || turnReq.modelId,
        staticSystemPrefix: liveDetachedCfg.promptBundle.systemPreamble || turnReq.staticSystemPrefix,
        apiKey: detachedContApiKey,
        runId: candidateRunId,
        turnId,
        onBeforeProviderDispatch: () => {
          contDispatched = true;
          try { deps.store.attempts.markAttemptCostDispatchStarted(attemptId); } catch { /* ignore */ }
        },
        onSpendSettled: (rec: { usageOrigin?: "reported" | "estimated" | "unavailable" }) => {
          contSettled = true;
          try { deps.store.attempts.recordAttemptStepCostSettled(attemptId, rec.usageOrigin ?? "reported"); } catch { /* ignore */ }
        },
      };
      const ensured = await ensureNonEmptySingleTurnResult({
        primaryResult: filteredResult,
        modelPort: deps.modelPort,
        baseReq: contBaseReq,
        turnRedactor,
        outboundRedactor: deps.redactor,
        locale: effectiveLocale,
        noToolContinuationTemplate: liveDetachedCfg.promptBundle.templates.noToolContinuation,
        checkBasis: checkSpaceBasis,
        signal: turnAbort.controller.signal,
      });
      if (contDispatched && !contSettled) {
        try { deps.store.attempts.latchAttemptCostUnsettled(attemptId); } catch { /* ignore */ }
      }
      if (!ensured.ok) {
        const basisNow = validateRunBasis(deps, runBasis);
        settleStaleOrAbortedBeforeCommit(attemptId, !basisNow.ok ? basisNow.reason : "basis_invalid");
        throw new Error(`StaleRunBasis: ${!basisNow.ok ? basisNow.reason : "basis_invalid"}`);
      }
      if (turnAbort.controller.signal.aborted) {
        const settledAborted2 = deps.store.attempts.settleDetachedAttempt(attemptId, {
          status: "aborted",
          stopReason: resolveDetachedStopReason(deps.activeS2RunAborts.get(candidateRunId), turnAbort.controller.signal),
          effectSummary: effectCollector.snapshot(),
        });
        if (settledAborted2) publishDetachedRunSettlement(deps, { space, attemptId });
        throw new Error("S2Aborted: run aborted before commit");
      }
      const committed = commitTurnIfBasisValid(
        "model",
        ensured.result.text,
        stepResult.s2DeliveredQueuedMessages,
        stepResult.suspendedFiberId,
        ensured.result.usage,
        liveDetachedCfg,
        { provider: stepResult.provider, modelId: stepResult.modelId },
      );
      if (!committed.ok) {
        const basisNow = validateRunBasis(deps, runBasis);
        settleStaleOrAbortedBeforeCommit(attemptId, !basisNow.ok ? basisNow.reason : "basis_invalid");
        throw new Error(`StaleRunBasis: ${!basisNow.ok ? basisNow.reason : "basis_invalid"}`);
      }
      effectCollector.recordFinalMeta({
        batchIds: stepResult.batchIds,
        suspendedFiberId: stepResult.suspendedFiberId ?? null,
      });
      const settledCompleted = deps.store.attempts.settleDetachedAttempt(attemptId, {
        status: "completed",
        suspendedFiberId: stepResult.suspendedFiberId ?? null,
        effectSummary: effectCollector.snapshot(),
      });
      if (settledCompleted) publishDetachedRunSettlement(deps, { space, attemptId });
      return {
        finalResult:
          committed.safeReply === ensured.result.text
            ? ensured.result
            : { ...ensured.result, text: committed.safeReply },
      };
    },
  };
}

export function buildRuntimeTurnSseResponse(params: {
  deps: RouteSafeDaemonDeps;
  auth: DaemonAuthContext;
  space: Space;
  bridged: BridgedTurnHandle;
  safeMeta: Record<string, unknown>;
  turnRedactor: TurnRedactorBundle;
  allowedToolNames: Set<string>;
  turnReq: ModelTurnRequest;
  effectiveLocale: "zh" | "en";
  turnAbort: { controller: AbortController; cleanup: () => void };
  detachOnDisconnect: boolean;
  acceptedAttemptId: string | null;
  checkSpaceBasis: () => { ok: true } | { ok: false; status: 409; payload: Record<string, unknown> };
  formatTurnError: (err: unknown, rawMsg: string) => Record<string, unknown>;
  attachS2Meta: () => Record<string, unknown>;
  onFinallyCleanup: () => void;
  commitTurnIfBasisValid: (
    mode: "model" | "local_context_only",
    replyText: string,
    deliveredQueuedMessages?: readonly S2DeliveredQueuedMessage[],
    suspendedFiberId?: string | null,
    turnUsage?: { readonly inputTokens?: number; readonly outputTokens?: number } | null,
    effectiveTurnConfig?: RuntimeS2RunConfig,
    settledModel?: { readonly provider?: string | null; readonly modelId?: string | null },
  ) => { ok: true; safeReply: string } | { ok: false; stalePayload: Record<string, unknown> };
}): Response {
  const {
    deps, auth, space, bridged, safeMeta, turnRedactor, allowedToolNames, turnReq, effectiveLocale,
    turnAbort, detachOnDisconnect, acceptedAttemptId, checkSpaceBasis, formatTurnError,
    attachS2Meta, onFinallyCleanup, commitTurnIfBasisValid,
  } = params;

  return createGuardedTurnSseResponse({
    handle: bridged.handle,
    safeMeta,
    turnRedactor,
    allowedToolNames,
    subscribeExecutorEvents: bridged.subscribeExecutorEvents,
    checkBasis: checkSpaceBasis,
    commit: (replyText, sseSafeResult) => {
      const sr = bridged.getStepResult();
      const liveSseCfg = bridged.getEffectiveS2RunConfig();
      const committed = commitTurnIfBasisValid(
        "model",
        replyText,
        sr?.s2DeliveredQueuedMessages,
        sr?.suspendedFiberId,
        sseSafeResult?.usage ?? sr?.usage,
        liveSseCfg,
        { provider: sr?.provider, modelId: sr?.modelId },
      );
      return committed.ok ? { ok: true } : { ok: false, status: 409, payload: committed.stalePayload };
    },
    onInvalidate: () => turnAbort.controller.abort(),
    onFinally: onFinallyCleanup,
    detachedMode: detachOnDisconnect,
    onObserverDetach: detachOnDisconnect ? () => bridged.detachObserver() : undefined,
    skipCommitInSse: acceptedAttemptId !== null,
    formatError: formatTurnError,
    onEmptyResult: async (sr: ModelTurnResult, emit) => {
      const liveSseCfg = bridged.getEffectiveS2RunConfig();
      const sseStep = bridged.getStepResult();
      const contProv = sseStep?.provider || turnReq.provider;
      const contMod = sseStep?.modelId || turnReq.modelId;
      const contApiKey =
        Boolean(contProv) && contProv.toLowerCase() !== (turnReq.provider ?? "").toLowerCase()
          ? await resolveProviderApiKey(deps, contProv, space.id, auth)
          : turnReq.apiKey;
      return await ensureNonEmptySingleTurnResult({
        primaryResult: sr,
        modelPort: deps.modelPort,
        baseReq: {
          ...turnReq,
          provider: contProv,
          modelId: contMod,
          staticSystemPrefix: liveSseCfg.promptBundle.systemPreamble || turnReq.staticSystemPrefix,
          apiKey: contApiKey,
        },
        turnRedactor,
        outboundRedactor: deps.redactor,
        locale: effectiveLocale,
        noToolContinuationTemplate: liveSseCfg.promptBundle.templates.noToolContinuation,
        checkBasis: checkSpaceBasis,
        signal: turnAbort.controller.signal,
        emitTextDelta: emit.textDelta,
        emitThinkingDelta: emit.thinkingDelta,
      });
    },
    buildDonePayload: (safeResult) => {
      const liveDoneCfg = bridged.getEffectiveS2RunConfig();
      return {
        ...safeMeta,
        promptBundleHash: liveDoneCfg.promptBundleHash,
        policyHash: liveDoneCfg.policyHash,
        ...attachS2Meta(),
        mode: "model",
        modelResult: safeResult,
        replyText: safeResult.text,
      };
    },
  });
}
