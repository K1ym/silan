import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { resolveTurnSpeaker } from "../../../../packages/cognition/src/index.ts";
import {
  DetachedPublicRunStatusSchema,
  type DaemonEvent,
  type DetachedPublicRunStatus,
  type DetachedRunCostState,
  type DetachedRunEffectState,
  type ExecutorEvent,
  type OutboxDeliveryBatch,
  type OutboxDeliveryItem,
  type PyramidSummary,
  type S2TouchedNoteRef,
  type Space,
  type TwoLineReceipt,
} from "../../../../packages/contracts/src/index.ts";
import type { z } from "zod";
import { isUnrestrictedHuman } from "../routes/helpers.ts";
import { buildDetachedRunStatus, type RunStatusReadDeps } from "../s2/run-status.ts";
import {
  computeDetachedRequestDigest,
  DetachedAttemptCostStateSchema,
  type DetachedAttemptEffectSummary,
  type DetachedAttemptStopReason,
  type ReconciledOrphanedAttempt,
} from "../stores/attempts.ts";
import type {
  EnqueueOutboxItemInput,
  EnqueueOutboxItemResult,
  FlushOutboxOptions,
  OutboxDeliveryStore,
} from "../stores/outbox-delivery.ts";
import type { ActiveS2RunAbort, DaemonAuthContext, RouteSafeDaemonDeps } from "../types.ts";
import { isBotCompartmentShredded, type RuntimeTurnBodySchema } from "./basis.ts";

export type RuntimeTurnBody = z.infer<typeof RuntimeTurnBodySchema>;

const daemonDetachedPromises = new WeakMap<object, Set<Promise<unknown>>>();

export function isIdentifiedHumanOwner(actorId: string | undefined): actorId is string {
  return Boolean(actorId && actorId.startsWith("human:") && actorId !== "human:unknown" && actorId !== "human:anonymous");
}

export function isDetachedTurnRequested(body: Pick<RuntimeTurnBody, "detachOnDisconnect" | "clientRequestId">): boolean {
  return body.detachOnDisconnect === true || body.clientRequestId !== undefined;
}

export function resolveDetachedStopReason(
  activeRun: ActiveS2RunAbort | undefined,
  signal: AbortSignal | undefined,
  err?: unknown,
): DetachedAttemptStopReason {
  if (activeRun?.abortReason === "user_stop") return "user_stop";
  if (activeRun?.abortReason === "authority_revoked") return "authority_revoked";
  if (activeRun?.abortReason === "shutdown") return "daemon_shutdown";
  const reason = signal?.reason;
  const msg = reason instanceof Error ? reason.message : typeof reason === "string" ? reason : "";
  const errMsg = err instanceof Error ? err.message : typeof err === "string" ? err : "";
  const combined = `${msg}\n${errMsg}`;
  if (/\bDaemonShuttingDown\b/.test(combined)) return "daemon_shutdown";
  if (/\bStoppedByUser\b/.test(combined)) return "user_stop";
  if (/\bGrantRevoked\b|workspace_grant_invalid:|authority_epoch_advanced|mandate_changed/i.test(combined)) {
    return "authority_revoked";
  }
  return "signal_aborted";
}

/**
 * Computes deterministic canonical request digest over user-supplied fields ONLY
 * (never includes random `conversationId`/`turnId` or `stream` so `stream:true/false` retries dedup consistently).
 * Distinguishes omitted `contextWindowTokens` (`null`, `contextWindowTokensExplicit: false`) from explicit `128_000`
 * (`128000`, `contextWindowTokensExplicit: true`) while staying distinct from legacy pre-upgrade digests.
 */
export function buildDetachedRequestDigest(body: RuntimeTurnBody): string {
  return computeDetachedRequestDigest({
    spaceId: body.spaceId,
    conversationId: body.conversationId ?? null,
    prompt: body.prompt,
    explicitWeight: body.explicitWeight ?? null,
    provider: body.provider ?? null,
    modelId: body.modelId ?? null,
    harness: body.harness ?? "s2",
    thinkingEffort: body.thinkingEffort ?? null,
    maxTokens: body.maxTokens ?? null,
    contextWindowTokens: body.contextWindowTokens ?? null,
    contextWindowTokensExplicit: body.contextWindowTokens !== undefined,
    includeTensions: body.includeTensions ?? null,
    runReflect: body.runReflect,
    taskId: body.taskId ?? null,
    hasAttachments: body.hasAttachments,
    attachments: body.attachments ?? null,
    allowCrossSpace: body.allowCrossSpace,
    includeArchived: body.includeArchived,
    disclosedMemoryIds: body.disclosedMemoryIds ?? null,
    disclosedCompartmentIds: body.disclosedCompartmentIds ?? null,
    ...(body.validAtMs !== undefined ? { validAtMs: body.validAtMs } : {}),
    ...(body.targetRef !== undefined ? { targetRef: body.targetRef } : {}),
    locale: body.locale ?? null,
    detachOnDisconnect: body.detachOnDisconnect === true,
  });
}

/**
 * Legacy pre-upgrade digest format (where omitted `contextWindowTokens` defaulted to `128_000` and
 * `contextWindowTokensExplicit` did not exist). Used ONLY as a read-side dedup fallback so retries of
 * previously persisted detached attempts are never re-dispatched without changing storage schema/DDL.
 */
export function buildLegacyDetachedRequestDigest(body: RuntimeTurnBody): string {
  return computeDetachedRequestDigest({
    spaceId: body.spaceId,
    conversationId: body.conversationId ?? null,
    prompt: body.prompt,
    explicitWeight: body.explicitWeight ?? null,
    provider: body.provider ?? null,
    modelId: body.modelId ?? null,
    harness: body.harness ?? "s2",
    thinkingEffort: body.thinkingEffort ?? null,
    maxTokens: body.maxTokens ?? null,
    contextWindowTokens: body.contextWindowTokens ?? 128_000,
    includeTensions: body.includeTensions ?? null,
    runReflect: body.runReflect,
    taskId: body.taskId ?? null,
    hasAttachments: body.hasAttachments,
    attachments: body.attachments ?? null,
    allowCrossSpace: body.allowCrossSpace,
    includeArchived: body.includeArchived,
    disclosedMemoryIds: body.disclosedMemoryIds ?? null,
    disclosedCompartmentIds: body.disclosedCompartmentIds ?? null,
    ...(body.validAtMs !== undefined ? { validAtMs: body.validAtMs } : {}),
    ...(body.targetRef !== undefined ? { targetRef: body.targetRef } : {}),
    locale: body.locale ?? null,
    detachOnDisconnect: body.detachOnDisconnect === true,
  });
}

/**
 * Synchronous fail-closed admission gate executed BEFORE `acceptDetachedAttempt` INSERT and BEFORE `runReflectionBeat`.
 */
export function validateDetachedTurnAdmission(params: {
  deps: RouteSafeDaemonDeps;
  auth: DaemonAuthContext;
  actorId: string;
  space: Space;
  body: RuntimeTurnBody;
}): { ok: true; requestDigestSha256: string; legacyRequestDigestSha256: string } | { ok: false; status: 400 | 403 | 501; error: string } {
  const { deps, auth, actorId, space, body } = params;
  if (deps.enableDetachedRuns !== true || !deps.store.attempts.isDetachedStorageEnabled()) {
    return { ok: false, status: 501, error: "DetachedExecutionDisabled: enableDetachedRuns is disabled" };
  }
  if (!isUnrestrictedHuman(auth) || !isIdentifiedHumanOwner(actorId)) {
    return {
      ok: false,
      status: 403,
      error: "SovereignGateDenied: detached runs require an identified unrestricted human owner",
    };
  }
  if (space.spaceKind !== "personal") {
    return {
      ok: false,
      status: 403,
      error: "SpaceScopeUnsupported: detached runs are only supported in personal spaces",
    };
  }
  if (body.fallbackCandidates && body.fallbackCandidates.length > 0) {
    return {
      ok: false,
      status: 400,
      error: "UnsupportedDetachedOption: detached runs do not support fallbackCandidates",
    };
  }
  if (body.harness !== undefined && body.harness !== "s2") {
    return {
      ok: false,
      status: 400,
      error: "UnsupportedDetachedOption: detached runs require the built-in s2 harness",
    };
  }
  if (body.targetBotId !== undefined) {
    return {
      ok: false,
      status: 400,
      error: "UnsupportedDetachedOption: detached runs are limited to main agent silan:brain",
    };
  }
  const mountedSpaceBots = deps.store.bots.listSpaceBots(space.id);
  const candidateBots = deps.store.bots
    .listBots({ includeArchived: true })
    .filter((b) => !isBotCompartmentShredded(deps, b));
  const speakerProbe = resolveTurnSpeaker({
    message: body.prompt,
    allBots: candidateBots,
    mountedSpaceBots,
  });
  if (!speakerProbe.ok || speakerProbe.resolved.kind === "bot") {
    return {
      ok: false,
      status: 400,
      error: "UnsupportedDetachedOption: detached runs do not support @Bot turns",
    };
  }
  return {
    ok: true,
    requestDigestSha256: buildDetachedRequestDigest(body),
    legacyRequestDigestSha256: buildLegacyDetachedRequestDigest(body),
  };
}

/** Tracks an in-flight detached completion Promise per daemon instance (keyed by `deps.activeS2RunAborts`). */
export function trackDetachedRunPromise(trackerKey: object, promise: Promise<unknown>): void {
  let active = daemonDetachedPromises.get(trackerKey);
  if (!active) {
    active = new Set();
    daemonDetachedPromises.set(trackerKey, active);
  }
  const tracked = promise.then(
    () => undefined,
    () => undefined,
  );
  active.add(tracked);
  void tracked.finally(() => {
    active?.delete(tracked);
  });
}

/**
 * Bounded shutdown drain helper for `daemon.close()` (call AFTER `abortAllActiveDaemonRuns` and BEFORE `closeAllStores`).
 * Exported here so `apps/daemon/src/index.ts` can wire it in 1 line during serial merge.
 */
export async function drainDetachedDaemonRuns(
  trackerKey: object,
  timeoutMs = 3_000,
): Promise<{ drained: number; timedOut: boolean }> {
  const active = daemonDetachedPromises.get(trackerKey);
  if (!active || active.size === 0) return { drained: 0, timedOut: false };
  const snapshot = [...active];
  let timer: ReturnType<typeof setTimeout> | null = null;
  let timedOut = false;
  try {
    await Promise.race([
      Promise.allSettled(snapshot),
      new Promise<void>((resolve) => {
        timer = setTimeout(() => {
          timedOut = true;
          resolve();
        }, Math.max(1, timeoutMs));
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
  return { drained: snapshot.length, timedOut };
}

/**
 * Zero-DDL startup reconciliation for historical `status = 'running'` rows in `executor_attempts`
 * when `enableDetachedRuns === false` (e.g. after rolling back from `enableDetachedRuns = true`).
 * Never executes DDL (`CREATE TABLE` / `ALTER TABLE`), never creates indexes, and never starts timers.
 */
export function reconcileExistingRunningAttemptsWithoutDdl(
  db: DatabaseSync,
  nowMs: () => number = () => Date.now(),
): ReconciledOrphanedAttempt[] {
  const hasTable = db
    .prepare(`SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'executor_attempts'`)
    .get() as { ok?: number } | undefined;
  if (hasTable?.ok !== 1) return [];

  const cols = new Set(
    (db.prepare(`PRAGMA table_info(executor_attempts)`).all() as Array<{ name: string }>).map((c) => c.name),
  );
  const hasStopReason = cols.has("stop_reason");
  const selectCols = [
    "attempt_id",
    "run_id",
    "space_id",
    "dispatched_effect_ids_json",
    cols.has("turn_id") ? "turn_id" : "NULL AS turn_id",
    cols.has("conversation_id") ? "conversation_id" : "NULL AS conversation_id",
    cols.has("owner_actor_id") ? "owner_actor_id" : "NULL AS owner_actor_id",
    hasStopReason ? "stop_reason" : "NULL AS stop_reason",
    cols.has("cost_state") ? "cost_state" : "NULL AS cost_state",
  ].join(", ");

  const sp = `sp_reconcile_noddl_${crypto.randomBytes(4).toString("hex")}`;
  db.exec(`SAVEPOINT ${sp}`);
  try {
    const rows = db
      .prepare(`SELECT ${selectCols} FROM executor_attempts WHERE status = 'running'`)
      .all() as Array<{
      attempt_id: string;
      run_id: string;
      space_id: string | null;
      dispatched_effect_ids_json: string;
      turn_id: string | null;
      conversation_id: string | null;
      owner_actor_id: string | null;
      stop_reason: string | null;
      cost_state: string | null;
    }>;
    if (rows.length === 0) {
      db.exec(`RELEASE SAVEPOINT ${sp}`);
      return [];
    }
    const now = nowMs();
    if (hasStopReason) {
      db.prepare(
        `UPDATE executor_attempts
         SET status = 'interrupted', stop_reason = COALESCE(stop_reason, 'daemon_restart'), ended_at_ms = ?
         WHERE status = 'running'`,
      ).run(now);
    } else {
      db.prepare(
        `UPDATE executor_attempts
         SET status = 'interrupted', ended_at_ms = ?
         WHERE status = 'running'`,
      ).run(now);
    }
    db.exec(`RELEASE SAVEPOINT ${sp}`);
    return rows.map((row) => {
      let dispatchedEffectIds: string[] = [];
      try {
        const parsed = JSON.parse(row.dispatched_effect_ids_json);
        if (Array.isArray(parsed)) dispatchedEffectIds = parsed.map(String);
      } catch { /* ignore malformed legacy json */ }
      const costParsed =
        row.cost_state !== null ? DetachedAttemptCostStateSchema.safeParse(row.cost_state) : null;
      return {
        attemptId: row.attempt_id,
        runId: row.run_id,
        spaceId: row.space_id,
        turnId: row.turn_id,
        conversationId: row.conversation_id,
        ownerActorId: row.owner_actor_id,
        dispatchedEffectIds,
        costState: costParsed?.success ? costParsed.data : null,
        stopReason: row.stop_reason ?? "daemon_restart",
        endedAtMs: now,
      };
    });
  } catch (err) {
    try {
      db.exec(`ROLLBACK TO SAVEPOINT ${sp}; RELEASE SAVEPOINT ${sp}`);
    } catch { /* ignore */ }
    throw err;
  }
}

/**
 * Startup orphan reconciliation helper (called right after `recoverIncompleteS2BatchesOnStartup`).
 * When `enableDetachedRuns !== true`, performs ZERO DDL and starts ZERO timers, while still settling any
 * pre-existing historical `status = 'running'` rows in `executor_attempts` to `'interrupted'` (`ended_at_ms = now`).
 * When detached runs are enabled and `kernel` is available, also publishes settlement & outbox receipts.
 */
export function reconcileOrphanedS2AttemptsOnStartup(
  deps: Pick<RouteSafeDaemonDeps, "store" | "enableDetachedRuns"> & {
    readonly store: RouteSafeDaemonDeps["store"] & { getDatabase?: () => DatabaseSync };
  } & Partial<
      Pick<
        RouteSafeDaemonDeps,
        "kernel" | "memoryStore" | "outboxDeliveryStore" | "dataDir" | "envelopeStore" | "noteStore" | "getRedactorForSpace" | "redactor" | "nowMs"
      >
    >,
): ReconciledOrphanedAttempt[] {
  const detachedEnabled = deps.enableDetachedRuns === true && deps.store.attempts.isDetachedStorageEnabled();
  const reconciled = detachedEnabled
    ? deps.store.attempts.reconcileOrphanedRunningAttempts()
    : typeof deps.store.getDatabase === "function"
      ? reconcileExistingRunningAttemptsWithoutDdl(deps.store.getDatabase(), deps.nowMs)
      : [];
  if (reconciled.length === 0 || !deps.kernel) return reconciled;
  const emitterDeps: DetachedRunEventEmitterDeps = {
    store: deps.store,
    kernel: deps.kernel,
    memoryStore: deps.memoryStore,
  };
  for (const r of reconciled) {
    if (!r.spaceId) continue;
    const space = deps.store.getSpace(r.spaceId);
    if (!space) continue;
    if (detachedEnabled && deps.dataDir && deps.envelopeStore && deps.noteStore && deps.getRedactorForSpace && deps.redactor) {
      publishDetachedRunSettlement(
        {
          dataDir: deps.dataDir,
          kernel: deps.kernel,
          store: deps.store,
          memoryStore: deps.memoryStore,
          envelopeStore: deps.envelopeStore,
          noteStore: deps.noteStore,
          getRedactorForSpace: deps.getRedactorForSpace,
          redactor: deps.redactor,
          enableDetachedRuns: deps.enableDetachedRuns,
          outboxDeliveryStore: deps.outboxDeliveryStore,
        },
        { space, attemptId: r.attemptId },
      );
      continue;
    }
    const settledEv = emitS2RunSettledEvent(emitterDeps, {
      spaceId: space.id,
      runId: r.runId,
      attemptId: r.attemptId,
      conversationId: r.conversationId,
      turnId: r.turnId,
      runStatus: "interrupted",
      stopReason: r.stopReason,
      suspendedFiberId: null,
      replayForbidden: true,
    });
    if (detachedEnabled && deps.outboxDeliveryStore?.isEnabled() && r.conversationId) {
      try {
        enqueueAndDispatchDetachedRunToOutbox({
          deps: emitterDeps,
          outbox: deps.outboxDeliveryStore,
          item: {
            runId: r.runId,
            attemptId: r.attemptId,
            spaceId: space.id,
            compartmentId: space.compartmentId,
            conversationId: r.conversationId,
            turnId: r.turnId,
            runStatus: "interrupted",
            eventCursor: settledEv?.cursor ?? deps.store.getLatestCursor(),
            suspendedFiberId: null,
            replayForbidden: true,
          },
        });
      } catch {
        // Best-effort outbox enqueue during startup reconciliation
      }
    }
  }
  return reconciled;
}

/** Incremental non-prose tool/effect tracker for `executor_attempts.effect_summary_json` (zero prompt/reply plaintext). */
export class DetachedEffectSummaryCollector {
  private readonly tools = new Map<
    string,
    { callId?: string; toolName: string; status: "running" | "ok" | "error" | "blocked" | "suspended"; stepIndex?: number }
  >();
  private readonly batchIds = new Set<string>();
  private readonly noteIds = new Set<string>();
  private readonly unknownEffectIds = new Set<string>();
  private suspendedFiberId: string | null = null;

  observeExecutorEvent(ev: ExecutorEvent): void {
    if (ev.type === "tool_start") {
      this.tools.set(ev.callId, {
        callId: ev.callId,
        toolName: ev.toolName,
        status: "running",
        ...(ev.stepIndex !== undefined ? { stepIndex: ev.stepIndex } : {}),
      });
    } else if (ev.type === "tool_end") {
      const prev = this.tools.get(ev.callId);
      const status =
        ev.status === "blocked"
          ? "blocked"
          : ev.status === "error"
            ? "error"
            : ev.status === "suspended"
              ? "suspended"
              : "ok";
      this.tools.set(ev.callId, {
        callId: ev.callId,
        toolName: ev.toolName || prev?.toolName || "tool",
        status,
        ...(prev?.stepIndex !== undefined ? { stepIndex: prev.stepIndex } : {}),
      });
    }
  }

  observeDispatchedEffect(effectRef: string): void {
    if (effectRef.startsWith("batch:")) {
      const id = effectRef.slice(6).trim();
      if (id) this.batchIds.add(id);
    } else if (effectRef.startsWith("note:")) {
      const id = effectRef.slice(5).trim();
      if (id) this.noteIds.add(id);
    } else if (effectRef.startsWith("note_batch:")) {
      for (const raw of effectRef.slice(11).split(",")) {
        const id = raw.trim();
        if (id) this.noteIds.add(id);
      }
    } else if (effectRef.startsWith("fiber:")) {
      const id = effectRef.slice(6).trim();
      if (id) this.suspendedFiberId = id;
    }
  }

  recordFinalMeta(meta: { batchIds?: readonly string[]; suspendedFiberId?: string | null; unknownEffectIds?: readonly string[] }): void {
    for (const id of meta.batchIds ?? []) if (id) this.batchIds.add(id);
    if (meta.suspendedFiberId !== undefined) this.suspendedFiberId = meta.suspendedFiberId;
    for (const id of meta.unknownEffectIds ?? []) if (id) this.unknownEffectIds.add(id);
  }

  snapshot(opts?: { settleRunningAsError?: boolean }): DetachedAttemptEffectSummary {
    const tools = [...this.tools.values()].slice(0, 128).map((t) =>
      opts?.settleRunningAsError && t.status === "running" ? { ...t, status: "error" as const } : t,
    );
    return {
      tools,
      batchIds: [...this.batchIds].slice(0, 64),
      noteIds: [...this.noteIds].slice(0, 64),
      ...(this.suspendedFiberId !== null ? { suspendedFiberId: this.suspendedFiberId } : {}),
      unknownEffectIds: [...this.unknownEffectIds].slice(0, 128),
    };
  }
}

// ============================================================================
// C-1 / C-2 Detached Run Lifecycle & Outbox Watermark Event Emitters
// ============================================================================

export interface DetachedRunEventEmitterDeps {
  readonly store: Pick<
    RouteSafeDaemonDeps["store"],
    "emitEvent" | "getLatestCursor" | "getSpace" | "isCompartmentShredded"
  >;
  readonly kernel: Pick<RouteSafeDaemonDeps["kernel"], "getAuthorityEpoch">;
  readonly memoryStore?: Pick<RouteSafeDaemonDeps["memoryStore"], "isCompartmentShredded">;
}

function canEmitForLiveSpace(deps: DetachedRunEventEmitterDeps, spaceId: string): boolean {
  try {
    const liveSpace = deps.store.getSpace(spaceId);
    if (!liveSpace) return false;
    if (liveSpace.status === "dropped" && liveSpace.name === "[shredded]") return false;
    if (deps.store.isCompartmentShredded(liveSpace.compartmentId)) return false;
    if (deps.memoryStore?.isCompartmentShredded(liveSpace.compartmentId)) return false;
    return true;
  } catch {
    return false;
  }
}

export function emitS2RunStartedEvent(
  deps: DetachedRunEventEmitterDeps,
  params: {
    readonly spaceId: string;
    readonly runId: string;
    readonly attemptId: string;
    readonly conversationId?: string | null;
    readonly turnId?: string | null;
    readonly clientRequestId?: string | null;
    readonly resumedFromFiberId?: string | null;
  },
): DaemonEvent | null {
  if (!canEmitForLiveSpace(deps, params.spaceId)) return null;
  return deps.store.emitEvent({
    type: "s2.run_started",
    spaceId: params.spaceId,
    entityId: params.runId,
    authorityEpoch: deps.kernel.getAuthorityEpoch(),
    payload: {
      runId: params.runId,
      attemptId: params.attemptId,
      runStatus: "running",
      ...(params.conversationId ? { conversationId: params.conversationId } : {}),
      ...(params.turnId ? { turnId: params.turnId } : {}),
      ...(params.clientRequestId ? { clientRequestId: params.clientRequestId } : {}),
      ...(params.resumedFromFiberId ? { resumedFromFiberId: params.resumedFromFiberId } : {}),
    },
  });
}

export function emitS2RunUpdatedEvent(
  deps: DetachedRunEventEmitterDeps,
  params: {
    readonly spaceId: string;
    readonly runId: string;
    readonly attemptId?: string;
    readonly conversationId?: string | null;
    readonly turnId?: string | null;
    readonly runStatus: DetachedPublicRunStatus;
    readonly phase?: string;
    readonly suspendedFiberId?: string | null;
    readonly toolName?: string;
    readonly stepIndex?: number;
  },
): DaemonEvent | null {
  if (!canEmitForLiveSpace(deps, params.spaceId)) return null;
  const runStatus = DetachedPublicRunStatusSchema.parse(params.runStatus);
  return deps.store.emitEvent({
    type: "s2.run_updated",
    spaceId: params.spaceId,
    entityId: params.runId,
    authorityEpoch: deps.kernel.getAuthorityEpoch(),
    payload: {
      runId: params.runId,
      runStatus,
      ...(params.attemptId ? { attemptId: params.attemptId } : {}),
      ...(params.conversationId ? { conversationId: params.conversationId } : {}),
      ...(params.turnId ? { turnId: params.turnId } : {}),
      ...(params.phase ? { phase: params.phase } : {}),
      ...(params.suspendedFiberId !== undefined ? { suspendedFiberId: params.suspendedFiberId } : {}),
      ...(params.toolName ? { toolName: params.toolName } : {}),
      ...(params.stepIndex !== undefined ? { stepIndex: params.stepIndex } : {}),
    },
  });
}

export function emitS2RunSettledEvent(
  deps: DetachedRunEventEmitterDeps,
  params: {
    readonly spaceId: string;
    readonly runId: string;
    readonly attemptId?: string;
    readonly conversationId?: string | null;
    readonly turnId?: string | null;
    readonly runStatus: Exclude<DetachedPublicRunStatus, "running">;
    readonly stopReason?: string | null;
    readonly suspendedFiberId?: string | null;
    readonly replayForbidden?: boolean;
    readonly effectState?: DetachedRunEffectState;
    readonly costState?: DetachedRunCostState;
    readonly knownCostUsd?: number;
    readonly hasCommittedTurn?: boolean;
    readonly twoLineReceipt?: TwoLineReceipt;
    readonly pyramidSummary?: PyramidSummary;
    readonly touchedNotes?: readonly S2TouchedNoteRef[];
  },
): DaemonEvent | null {
  if (!canEmitForLiveSpace(deps, params.spaceId)) return null;
  const runStatus = DetachedPublicRunStatusSchema.parse(params.runStatus);
  return deps.store.emitEvent({
    type: "s2.run_settled",
    spaceId: params.spaceId,
    entityId: params.runId,
    authorityEpoch: deps.kernel.getAuthorityEpoch(),
    payload: {
      runId: params.runId,
      runStatus,
      ...(params.attemptId ? { attemptId: params.attemptId } : {}),
      ...(params.conversationId ? { conversationId: params.conversationId } : {}),
      ...(params.turnId ? { turnId: params.turnId } : {}),
      ...(params.stopReason !== undefined ? { stopReason: params.stopReason } : {}),
      ...(params.suspendedFiberId !== undefined ? { suspendedFiberId: params.suspendedFiberId } : {}),
      ...(params.replayForbidden !== undefined ? { replayForbidden: params.replayForbidden } : {}),
      ...(params.effectState !== undefined ? { effectState: params.effectState } : {}),
      ...(params.costState !== undefined ? { costState: params.costState } : {}),
      ...(params.knownCostUsd !== undefined ? { knownCostUsd: params.knownCostUsd } : {}),
      ...(params.hasCommittedTurn !== undefined ? { hasCommittedTurn: params.hasCommittedTurn } : {}),
      ...(params.twoLineReceipt !== undefined ? { twoLineReceipt: params.twoLineReceipt } : {}),
      ...(params.pyramidSummary !== undefined ? { pyramidSummary: params.pyramidSummary } : {}),
      ...(params.touchedNotes !== undefined ? { touchedNotes: params.touchedNotes } : {}),
    },
  });
}

export function emitOutboxItemEnqueuedEvent(
  deps: DetachedRunEventEmitterDeps,
  item: OutboxDeliveryItem,
): DaemonEvent | null {
  if (!canEmitForLiveSpace(deps, item.spaceId)) return null;
  return deps.store.emitEvent({
    type: "outbox.item_enqueued",
    spaceId: item.spaceId,
    entityId: item.itemId,
    authorityEpoch: deps.kernel.getAuthorityEpoch(),
    payload: {
      itemId: item.itemId,
      runId: item.runId,
      ...(item.attemptId ? { attemptId: item.attemptId } : {}),
      spaceId: item.spaceId,
      conversationId: item.conversationId,
      ...(item.turnId !== undefined ? { turnId: item.turnId } : {}),
      runStatus: item.runStatus,
      disposition: item.disposition,
      eventCursor: item.eventCursor,
      enqueuedAtMs: item.enqueuedAtMs,
      suspendedFiberId: item.suspendedFiberId,
      replayForbidden: item.replayForbidden,
    },
  });
}

export function emitOutboxBatchDeliveredEvent(
  deps: DetachedRunEventEmitterDeps,
  batch: OutboxDeliveryBatch,
): DaemonEvent | null {
  if (!canEmitForLiveSpace(deps, batch.spaceId)) return null;
  return deps.store.emitEvent({
    type: "outbox.batch_delivered",
    spaceId: batch.spaceId,
    entityId: batch.batchId,
    authorityEpoch: deps.kernel.getAuthorityEpoch(),
    payload: {
      batchId: batch.batchId,
      spaceId: batch.spaceId,
      conversationId: batch.conversationId,
      deliveredThroughCursor: batch.deliveredThroughCursor,
      lastBatchDeliveredAtMs: batch.lastBatchDeliveredAtMs,
      coalesceWindowMs: batch.coalesceWindowMs,
      disposition: batch.disposition,
      itemIds: batch.items.map((item) => item.itemId),
      hasPendingApproval:
        batch.disposition === "immediate_approval" || batch.items.some((item) => item.suspendedFiberId !== null),
      items: batch.items,
    },
  });
}

/**
 * Enqueues a detached run outcome into `OutboxDeliveryStore`, emits `outbox.item_enqueued`,
 * immediately flushes `immediate_approval` (0ms) or silent `suppressed_no_new_finding` audit watermarks,
 * and broadcasts `outbox.batch_delivered` for user-facing batches (suppressing noisy user pushes on `suppressed_no_new_finding`).
 */
export function enqueueAndDispatchDetachedRunToOutbox(params: {
  readonly deps: DetachedRunEventEmitterDeps;
  readonly outbox: OutboxDeliveryStore;
  readonly item: Omit<EnqueueOutboxItemInput, "eventCursor"> & { readonly eventCursor?: number };
  readonly flushOptions?: FlushOutboxOptions;
  /** Default `false`: silent `suppressed_no_new_finding` updates audit watermark without disturbing WS subscribers. */
  readonly emitSuppressedEvent?: boolean;
}): {
  readonly enqueueResult: EnqueueOutboxItemResult;
  readonly enqueuedEvent: DaemonEvent | null;
  readonly deliveredBatch: OutboxDeliveryBatch | null;
  readonly deliveredEvent: DaemonEvent | null;
} {
  const eventCursor = params.item.eventCursor ?? params.deps.store.getLatestCursor();
  const enqueueResult = params.outbox.enqueueItem({
    ...params.item,
    eventCursor,
  });
  let enqueuedEvent: DaemonEvent | null = null;
  if (enqueueResult.outcome === "enqueued" && enqueueResult.item.disposition !== "suppressed_no_new_finding") {
    enqueuedEvent = emitOutboxItemEnqueuedEvent(params.deps, enqueueResult.item);
  }
  const deliveredBatch = params.outbox.flushConversation(
    enqueueResult.item.spaceId,
    enqueueResult.item.conversationId,
    {
      ...params.flushOptions,
      snapshotCursor: params.flushOptions?.snapshotCursor ?? params.deps.store.getLatestCursor(),
    },
  );
  let deliveredEvent: DaemonEvent | null = null;
  if (
    deliveredBatch &&
    (deliveredBatch.disposition !== "suppressed_no_new_finding" || params.emitSuppressedEvent === true)
  ) {
    deliveredEvent = emitOutboxBatchDeliveredEvent(params.deps, deliveredBatch);
  }
  return { enqueueResult, enqueuedEvent, deliveredBatch, deliveredEvent };
}

/** Sweeps all due conversation outbox batches and emits `outbox.batch_delivered` for user-facing deliveries. */
export function flushDueOutboxBatchesAndBroadcast(params: {
  readonly deps: DetachedRunEventEmitterDeps;
  readonly outbox: OutboxDeliveryStore;
  readonly flushOptions?: FlushOutboxOptions;
  readonly emitSuppressedEvent?: boolean;
}): Array<{ readonly batch: OutboxDeliveryBatch; readonly event: DaemonEvent | null }> {
  const batches = params.outbox.flushDueBatches({
    ...params.flushOptions,
    snapshotCursor: params.flushOptions?.snapshotCursor ?? params.deps.store.getLatestCursor(),
  });
  return batches.map((batch) => ({
    batch,
    event:
      batch.disposition !== "suppressed_no_new_finding" || params.emitSuppressedEvent === true
        ? emitOutboxBatchDeliveredEvent(params.deps, batch)
        : null,
  }));
}

/** Flushes pending outbox items for a single conversation at a turn-completion boundary (`B-2`). */
export function flushConversationOutboxAtTurnBoundary(params: {
  readonly deps: DetachedRunEventEmitterDeps & Pick<RouteSafeDaemonDeps, "enableDetachedRuns">;
  readonly outbox?: OutboxDeliveryStore;
  readonly spaceId: string;
  readonly conversationId: string;
}): { readonly batch: OutboxDeliveryBatch; readonly event: DaemonEvent | null } | null {
  if (params.deps.enableDetachedRuns !== true || !params.outbox?.isEnabled()) return null;
  try {
    const batch = params.outbox.flushConversation(params.spaceId, params.conversationId, {
      atTurnBoundary: true,
      snapshotCursor: params.deps.store.getLatestCursor(),
    });
    if (!batch) return null;
    const event =
      batch.disposition !== "suppressed_no_new_finding"
        ? emitOutboxBatchDeliveredEvent(params.deps, batch)
        : null;
    return { batch, event };
  } catch {
    return null;
  }
}

export interface OutboxFlushSchedulerHandle {
  stop(): void;
}

/**
 * Starts a `.unref()` periodic outbox flush scheduler strictly when `enableDetachedRuns === true` (`B-2`).
 * Uses `outbox`'s injected `nowMs()` clock so `ManualClock` tests advance deterministically without calling
 * `flushDueOutboxBatches()` manually; always stopped in `daemon.close()` / `cleanupOnAbort()`.
 */
export function startDetachedOutboxFlushScheduler(params: {
  readonly deps: DetachedRunEventEmitterDeps;
  readonly outbox: OutboxDeliveryStore;
  readonly intervalMs?: number;
}): OutboxFlushSchedulerHandle {
  const intervalMs = Math.max(50, Math.floor(params.intervalMs ?? 250));
  let stopped = false;
  let running = false;
  const timer = setInterval(() => {
    if (stopped || running || !params.outbox.isEnabled()) return;
    running = true;
    try {
      flushDueOutboxBatchesAndBroadcast({ deps: params.deps, outbox: params.outbox });
    } catch {
      // Best-effort background sweep; closed DB or transient lock retries on next tick.
    } finally {
      running = false;
    }
  }, intervalMs);
  timer.unref?.();
  return {
    stop() {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
    },
  };
}

export type DetachedRunPublishDeps = RunStatusReadDeps &
  Pick<RouteSafeDaemonDeps, "enableDetachedRuns"> &
  Partial<Pick<RouteSafeDaemonDeps, "memoryStore" | "outboxDeliveryStore">>;

/** Thin lifecycle hook: emits `s2.run_started` strictly when `enableDetachedRuns === true` (0 writes when disabled). */
export function publishDetachedRunStarted(
  deps: DetachedRunEventEmitterDeps & Pick<RouteSafeDaemonDeps, "enableDetachedRuns">,
  params: Parameters<typeof emitS2RunStartedEvent>[1],
): DaemonEvent | null {
  if (deps.enableDetachedRuns !== true) return null;
  try {
    return emitS2RunStartedEvent(deps, params);
  } catch {
    return null;
  }
}

/** Thin lifecycle hook: emits `s2.run_updated` strictly when `enableDetachedRuns === true` (0 writes when disabled). */
export function publishDetachedRunUpdated(
  deps: DetachedRunEventEmitterDeps & Pick<RouteSafeDaemonDeps, "enableDetachedRuns">,
  params: Parameters<typeof emitS2RunUpdatedEvent>[1],
): DaemonEvent | null {
  if (deps.enableDetachedRuns !== true) return null;
  try {
    return emitS2RunUpdatedEvent(deps, params);
  } catch {
    return null;
  }
}

/**
 * Thin settlement hook called right after `settleDetachedAttempt(...)` transitions an attempt out of `running`.
 * Emits `s2.run_settled` and dispatches into `OutboxDeliveryStore` (0ms bypass for `immediate_approval`,
 * 60s coalescing window for normal completions). Strict no-op when `enableDetachedRuns !== true`.
 */
export function publishDetachedRunSettlement(
  deps: DetachedRunPublishDeps,
  params: {
    readonly space: Space | null;
    readonly attemptId: string;
    readonly flushOptions?: FlushOutboxOptions;
  },
): { readonly settledEvent: DaemonEvent | null; readonly deliveredBatch: OutboxDeliveryBatch | null } | null {
  if (deps.enableDetachedRuns !== true || !params.space || !deps.store.attempts.isDetachedStorageEnabled()) {
    return null;
  }
  try {
    const attempt = deps.store.attempts.getDetachedAttemptById(params.attemptId);
    if (!attempt || attempt.status === "running") return null;
    const view = buildDetachedRunStatus(deps, params.space, attempt);
    if (view.runStatus === "running") return null;
    const settledEvent = emitS2RunSettledEvent(deps, {
      spaceId: params.space.id,
      runId: view.runId,
      attemptId: view.attemptId,
      conversationId: view.conversationId,
      turnId: view.turnId,
      runStatus: view.runStatus,
      stopReason: view.stopReason,
      suspendedFiberId: view.suspendedFiberId,
      replayForbidden: view.replayForbidden,
      effectState: view.effectState,
      costState: view.costState,
      knownCostUsd: view.knownCostUsd,
      hasCommittedTurn: view.hasCommittedTurn,
      twoLineReceipt: view.twoLineReceipt,
      pyramidSummary: view.pyramidSummary,
      touchedNotes: view.touchedNotes,
    });
    let deliveredBatch: OutboxDeliveryBatch | null = null;
    if (deps.outboxDeliveryStore?.isEnabled() && view.conversationId) {
      const dispatch = enqueueAndDispatchDetachedRunToOutbox({
        deps,
        outbox: deps.outboxDeliveryStore,
        item: {
          runId: view.runId,
          attemptId: view.attemptId,
          spaceId: params.space.id,
          compartmentId: params.space.compartmentId,
          conversationId: view.conversationId,
          turnId: view.turnId,
          runStatus: view.runStatus,
          eventCursor: settledEvent?.cursor ?? deps.store.getLatestCursor(),
          suspendedFiberId: view.suspendedFiberId,
          replayForbidden: view.replayForbidden,
          twoLineReceipt: view.twoLineReceipt,
          pyramidSummary: view.pyramidSummary,
          touchedNotes: view.touchedNotes,
          requiresImmediateApproval: view.runStatus === "suspended" && view.suspendedFiberId !== null,
        },
        flushOptions: params.flushOptions,
      });
      deliveredBatch = dispatch.deliveredBatch;
    }
    return { settledEvent, deliveredBatch };
  } catch {
    return null;
  }
}
