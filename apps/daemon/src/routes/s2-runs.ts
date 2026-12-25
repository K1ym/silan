import type { Hono } from "hono";
import { z } from "zod";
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
import { isSpaceCompartmentShredded } from "../runtime/basis.ts";
import { buildDetachedRunStatus } from "../s2/run-status.ts";
import { buildTraceArtifactId } from "../s2/trajectory-store.ts";
import { markSharedSpaceResponse } from "../security/shared-space-policy.ts";
import type { AttemptRunRuntimeMeta, DetachedAttemptRecord, ObservedAttemptAbortReason } from "../stores/attempts.ts";
import { buildCompartmentShredded410Body, buildStructured409Body } from "../stores/cursor-monotonic.ts";
import type { ActiveS2RunAbort, DaemonVariables, RouteSafeDaemonDeps } from "../types.ts";
import {
  containsForbiddenClientAuthField,
  deriveActorId,
  isUnrestrictedHuman,
  resolveAuthorizedSpaceId,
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
    const scope = resolveAuthorizedSpaceId(auth, spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);

    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    markSharedSpaceResponse(c, deps, space.id);
    if (isSpaceCompartmentShredded(deps, space)) {
      return c.json(
        buildCompartmentShredded410Body({
          compartmentId: space.compartmentId,
          shreddedSpaceId: space.id,
          snapshotCursor: readSnapshotCursor(deps),
        }),
        410,
      );
    }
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
    const scope = resolveAuthorizedSpaceId(auth, spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);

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

    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    markSharedSpaceResponse(c, deps, space.id);
    if (isSpaceCompartmentShredded(deps, space)) {
      return c.json(
        buildCompartmentShredded410Body({
          compartmentId: space.compartmentId,
          shreddedSpaceId: space.id,
          snapshotCursor: readSnapshotCursor(deps),
        }),
        410,
      );
    }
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
