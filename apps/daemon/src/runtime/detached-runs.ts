import { resolveTurnSpeaker } from "../../../../packages/cognition/src/index.ts";
import type { ExecutorEvent, Space } from "../../../../packages/contracts/src/index.ts";
import type { z } from "zod";
import { isUnrestrictedHuman } from "../routes/helpers.ts";
import {
  computeDetachedRequestDigest,
  type DetachedAttemptEffectSummary,
  type DetachedAttemptStopReason,
  type ReconciledOrphanedAttempt,
} from "../stores/attempts.ts";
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
    contextWindowTokens: body.contextWindowTokens,
    includeTensions: body.includeTensions ?? null,
    runReflect: body.runReflect,
    taskId: body.taskId ?? null,
    hasAttachments: body.hasAttachments,
    attachments: body.attachments ?? null,
    allowCrossSpace: body.allowCrossSpace,
    includeArchived: body.includeArchived,
    disclosedMemoryIds: body.disclosedMemoryIds ?? null,
    disclosedCompartmentIds: body.disclosedCompartmentIds ?? null,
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
}): { ok: true; requestDigestSha256: string } | { ok: false; status: 400 | 403 | 501; error: string } {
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
  return { ok: true, requestDigestSha256: buildDetachedRequestDigest(body) };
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
 * Startup orphan reconciliation helper (call right after `recoverIncompleteS2BatchesOnStartup` when `enableDetachedRuns === true`).
 * No-op with ZERO SQL when `enableDetachedRuns !== true`.
 */
export function reconcileOrphanedS2AttemptsOnStartup(
  deps: Pick<RouteSafeDaemonDeps, "store" | "enableDetachedRuns">,
): ReconciledOrphanedAttempt[] {
  if (deps.enableDetachedRuns !== true || !deps.store.attempts.isDetachedStorageEnabled()) {
    return [];
  }
  return deps.store.attempts.reconcileOrphanedRunningAttempts();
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
