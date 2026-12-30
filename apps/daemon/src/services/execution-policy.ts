import {
  ExecutionPolicyStateResponseSchema,
  S2AuthorizationModeSchema,
  S2SuspendedFiberStateSchema,
  UpdateExecutionPolicyBodySchema,
  type ExecutionPolicyFieldSources,
  type ExecutionPolicySettings,
  type ExecutionPolicySource,
  type ExecutionPolicyStateResponse,
  type PersistedExecutionPolicySettings,
  type S2AuthorizationMode,
  type UpdateExecutionPolicyBody,
  type WorkspaceGrant,
} from "../../../../packages/contracts/src/index.ts";
import {
  initializeAndRecoverAsyncSubtaskQueue,
  pauseAsyncSubtaskQueueDrain,
  scheduleSubtaskQueueDrain,
} from "../runtime/collaboration-queue.ts";
import {
  startDetachedOutboxFlushScheduler,
  type OutboxFlushSchedulerHandle,
} from "../runtime/detached-runs.ts";
import { withSpaceBatchMutex } from "../s2/saga-backend.ts";
import { deleteS2ResumeSnapshot } from "../s2/trajectory-store.ts";
import { reconcileAuthorizationModeTransition } from "../stores/settings.ts";
import type { DaemonRouterDeps } from "../types.ts";

/**
 * Single source of truth for factory-default daemon execution policy.
 * Switching this single constant changes factory defaults across daemon & CLI when no
 * CLI/env override or persisted setting is present.
 */
export const DEFAULT_EXECUTION_POLICY: Readonly<ExecutionPolicySettings> = Object.freeze({
  authorizationMode: "legacy_trust_cell",
  enableDetachedRuns: false,
});

export interface ResolvedStartupExecutionPolicy {
  readonly policy: ExecutionPolicySettings;
  readonly source: ExecutionPolicySource;
  readonly fieldSources: ExecutionPolicyFieldSources;
  readonly lockedFields: {
    readonly authorizationMode: boolean;
    readonly enableDetachedRuns: boolean;
  };
}

export class ExecutionPolicyLockedError extends Error {
  readonly code = "policy_locked_by_cli_or_env" as const;
  readonly state: ExecutionPolicyStateResponse;

  constructor(message: string, state: ExecutionPolicyStateResponse) {
    super(message);
    this.name = "ExecutionPolicyLockedError";
    this.state = state;
  }
}

export function summarizeExecutionPolicySource(fieldSources: ExecutionPolicyFieldSources): ExecutionPolicySource {
  if (fieldSources.authorizationMode === "cli_or_env" || fieldSources.enableDetachedRuns === "cli_or_env") {
    return "cli_or_env";
  }
  if (
    fieldSources.authorizationMode === "persisted_setting" ||
    fieldSources.enableDetachedRuns === "persisted_setting"
  ) {
    return "persisted_setting";
  }
  return "default";
}

/**
 * Resolves effective startup policy with strict precedence:
 *   CLI/env (`config.* !== undefined`) > persisted `daemon_meta` setting > `DEFAULT_EXECUTION_POLICY`.
 */
export function resolveStartupExecutionPolicy(params: {
  readonly configAuthorizationMode?: S2AuthorizationMode;
  readonly configEnableDetachedRuns?: boolean;
  readonly persisted: PersistedExecutionPolicySettings | null;
}): ResolvedStartupExecutionPolicy {
  const authLocked = params.configAuthorizationMode !== undefined;
  const detachedLocked = params.configEnableDetachedRuns !== undefined;

  let authorizationMode: S2AuthorizationMode;
  let authSource: ExecutionPolicySource;
  if (authLocked) {
    authorizationMode = S2AuthorizationModeSchema.parse(params.configAuthorizationMode);
    authSource = "cli_or_env";
  } else if (params.persisted?.authorizationMode !== undefined) {
    authorizationMode = S2AuthorizationModeSchema.parse(params.persisted.authorizationMode);
    authSource = "persisted_setting";
  } else {
    authorizationMode = DEFAULT_EXECUTION_POLICY.authorizationMode;
    authSource = "default";
  }

  let enableDetachedRuns: boolean;
  let detachedSource: ExecutionPolicySource;
  if (detachedLocked) {
    enableDetachedRuns = params.configEnableDetachedRuns === true;
    detachedSource = "cli_or_env";
  } else if (params.persisted?.enableDetachedRuns !== undefined) {
    enableDetachedRuns = params.persisted.enableDetachedRuns === true;
    detachedSource = "persisted_setting";
  } else {
    enableDetachedRuns = DEFAULT_EXECUTION_POLICY.enableDetachedRuns;
    detachedSource = "default";
  }

  const fieldSources: ExecutionPolicyFieldSources = {
    authorizationMode: authSource,
    enableDetachedRuns: detachedSource,
  };
  return {
    policy: { authorizationMode, enableDetachedRuns },
    source: summarizeExecutionPolicySource(fieldSources),
    fieldSources,
    lockedFields: {
      authorizationMode: authLocked,
      enableDetachedRuns: detachedLocked,
    },
  };
}

/**
 * Manages live sovereign toggling, persistence, safe hot schema/scheduler activation,
 * and fail-closed rollback grant revocation for `authorizationMode` and `enableDetachedRuns`.
 */
export class ExecutionPolicyController {
  private readonly getDeps: () => DaemonRouterDeps;
  private readonly lockedFields: { readonly authorizationMode: boolean; readonly enableDetachedRuns: boolean };
  private fieldSources: ExecutionPolicyFieldSources;
  private outboxScheduler: OutboxFlushSchedulerHandle | null = null;
  private updateChain: Promise<unknown> = Promise.resolve();

  constructor(params: {
    readonly getDeps: () => DaemonRouterDeps;
    readonly resolvedStartup: ResolvedStartupExecutionPolicy;
  }) {
    this.getDeps = params.getDeps;
    this.lockedFields = params.resolvedStartup.lockedFields;
    this.fieldSources = { ...params.resolvedStartup.fieldSources };
  }

  startInitialOutboxSchedulerIfEnabled(): void {
    const deps = this.getDeps();
    if (deps.enableDetachedRuns === true && deps.outboxDeliveryStore?.isEnabled() && !this.outboxScheduler) {
      this.outboxScheduler = startDetachedOutboxFlushScheduler({
        deps,
        outbox: deps.outboxDeliveryStore,
      });
    }
  }

  stop(): void {
    this.outboxScheduler?.stop();
    this.outboxScheduler = null;
  }

  /** Zero-SQLite O(1) in-memory summary for hot-path `GET /api/health`. */
  getHealthSummary(): {
    readonly source: ExecutionPolicySource;
    readonly fieldSources: ExecutionPolicyFieldSources;
  } {
    const fieldSources: ExecutionPolicyFieldSources = { ...this.fieldSources };
    return { source: summarizeExecutionPolicySource(fieldSources), fieldSources };
  }

  getState(): ExecutionPolicyStateResponse {
    const deps = this.getDeps();
    const persisted = deps.store.readExecutionPolicySettings();
    const authorizationMode: S2AuthorizationMode = deps.authorizationMode ?? DEFAULT_EXECUTION_POLICY.authorizationMode;
    const enableDetachedRuns = deps.enableDetachedRuns === true;
    const fieldSources: ExecutionPolicyFieldSources = { ...this.fieldSources };

    return ExecutionPolicyStateResponseSchema.parse({
      policy: { authorizationMode, enableDetachedRuns },
      persisted,
      defaults: { ...DEFAULT_EXECUTION_POLICY },
      source: summarizeExecutionPolicySource(fieldSources),
      fieldSources,
      lockedFields: { ...this.lockedFields },
      runtime: {
        workspaceGrantsSchemaReady: Boolean(deps.workspaceGrantStore?.hasSchema()),
        detachedStorageEnabled: enableDetachedRuns && deps.store.attempts.isDetachedStorageEnabled(),
        outboxSchedulerRunning: this.outboxScheduler !== null,
      },
    });
  }

  updatePolicy(rawInput: UpdateExecutionPolicyBody): Promise<ExecutionPolicyStateResponse> {
    const next = this.updateChain.then(() => this.applyPolicyUpdate(rawInput));
    this.updateChain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private async applyPolicyUpdate(rawInput: UpdateExecutionPolicyBody): Promise<ExecutionPolicyStateResponse> {
    const input = UpdateExecutionPolicyBodySchema.parse(rawInput);
    const deps = this.getDeps();
    const currentAuthMode: S2AuthorizationMode = deps.authorizationMode ?? DEFAULT_EXECUTION_POLICY.authorizationMode;
    const currentDetached = deps.enableDetachedRuns === true;

    const targetAuthMode = input.authorizationMode ?? currentAuthMode;
    const targetDetached = input.enableDetachedRuns ?? currentDetached;

    if (this.lockedFields.authorizationMode && input.authorizationMode !== undefined && targetAuthMode !== currentAuthMode) {
      throw new ExecutionPolicyLockedError(
        `ExecutionPolicyLockedByCliOrEnv: authorizationMode is locked to '${currentAuthMode}' by CLI/env override`,
        this.getState(),
      );
    }
    if (this.lockedFields.enableDetachedRuns && input.enableDetachedRuns !== undefined && targetDetached !== currentDetached) {
      throw new ExecutionPolicyLockedError(
        `ExecutionPolicyLockedByCliOrEnv: enableDetachedRuns is locked to '${String(currentDetached)}' by CLI/env override`,
        this.getState(),
      );
    }

    const now = deps.nowMs();
    const authorizationModeChanged = targetAuthMode !== currentAuthMode;
    const detachedRunsChanged = targetDetached !== currentDetached;

    let rolledBackFromDefaultB = false;
    let revokedGrantCount = 0;
    let revokedGrantIds: string[] = [];
    let authorityEpochBumped = false;
    let authorityEpoch = deps.kernel.getAuthorityEpoch();
    let staledFiberCount = 0;
    let abortedRunCount = 0;

    // 1. Authorization mode hot transition (preserves all BE-W4 rollback/anti-revival invariants)
    if (authorizationModeChanged) {
      if (targetAuthMode === "explicit_default_b") {
        deps.workspaceGrantStore?.ensureSchema();
        reconcileAuthorizationModeTransition({
          settingsStore: deps.store,
          workspaceGrantStore: deps.workspaceGrantStore!,
          currentMode: "explicit_default_b",
          nowMs: now,
        });
        deps.authorizationMode = "explicit_default_b";
      } else {
        rolledBackFromDefaultB = currentAuthMode === "explicit_default_b";
        deps.authorizationMode = "legacy_trust_cell";

        const activeGrantsBefore: WorkspaceGrant[] = [];
        if (deps.workspaceGrantStore?.hasSchema()) {
          for (const sp of deps.store.listSpaces({ includeArchived: true })) {
            activeGrantsBefore.push(...deps.workspaceGrantStore.listGrants(sp.id, { status: "active" }));
          }
        }

        authorityEpoch = deps.kernel.bumpAuthorityEpoch(true);
        deps.vault.invalidateOnEpochBump(null, authorityEpoch);
        authorityEpochBumped = true;

        const reconciled = reconcileAuthorizationModeTransition({
          settingsStore: deps.store,
          workspaceGrantStore: deps.workspaceGrantStore!,
          currentMode: "legacy_trust_cell",
          nowMs: now,
        });
        revokedGrantCount = reconciled.revokedGrantCount;
        revokedGrantIds = [...reconciled.revokedGrantIds];

        const revokedSet = new Set(revokedGrantIds);
        const affectedSpaceIds = new Set<string>();
        const affectedMountRoots = new Set<string>();
        for (const grant of activeGrantsBefore) {
          if (!revokedSet.has(grant.id)) continue;
          affectedSpaceIds.add(grant.spaceId);
          affectedMountRoots.add(grant.canonicalMountRoot);
          deps.store.emitEvent({
            type: "workspace_grant.revoked",
            spaceId: grant.spaceId,
            entityId: grant.id,
            authorityEpoch,
            payload: {
              grantId: grant.id,
              spaceId: grant.spaceId,
              ownerActorId: grant.ownerActorId,
              actorScope: grant.actorScope,
              actionClass: grant.actionClass,
              canonicalMountRoot: grant.canonicalMountRoot,
              grantVersion: grant.grantVersion + 1,
              previousGrantVersion: grant.grantVersion,
              revokedAtMs: Math.max(now, grant.createdAtMs),
              reason: "authorization_mode_rollback",
            },
          });
        }

        // Abort active main-agent S2 runs holding revoked standing grants
        for (const entry of deps.activeS2RunAborts.values()) {
          if (!entry.spaceId || entry.botId !== null || entry.ownerActorId?.startsWith("agent:")) continue;
          const matchesExplicit =
            Boolean(entry.activeGrantIds && [...entry.activeGrantIds].some((gid) => revokedSet.has(gid))) ||
            Boolean(entry.activeMountRoots && [...entry.activeMountRoots].some((mr) => affectedMountRoots.has(mr)));
          const conservativeInAffectedSpace =
            affectedSpaceIds.has(entry.spaceId) &&
            (!entry.activeGrantIds || entry.activeGrantIds.size === 0) &&
            (!entry.activeMountRoots || entry.activeMountRoots.size === 0);
          if (!matchesExplicit && !conservativeInAffectedSpace) continue;
          entry.steerQueue?.close();
          if (!entry.controller.signal.aborted) {
            if (entry.abortReason === undefined) entry.abortReason = "authority_revoked";
            entry.controller.abort(new Error("GrantRevoked"));
            abortedRunCount += 1;
          }
        }

        // Stale suspended grant-lifecycle fibers across live spaces so no stale grant card can wake
        for (const sp of deps.store.listSpaces({ includeArchived: true })) {
          if (deps.store.isCompartmentShredded(sp.compartmentId) || deps.memoryStore.isCompartmentShredded(sp.compartmentId)) {
            continue;
          }
          await withSpaceBatchMutex(sp.id, async () => {
            const fiberArtifactIds = deps.envelopeStore.listCompartmentArtifactIds(
              sp.compartmentId,
              "sessions",
              "s2_fiber_",
            );
            for (const artId of fiberArtifactIds) {
              const raw = deps.envelopeStore.loadCompartmentArtifact<unknown>(sp.compartmentId, "sessions", artId);
              const parsedFiber = S2SuspendedFiberStateSchema.safeParse(raw);
              if (!parsedFiber.success) continue;
              const fiber = parsedFiber.data;
              if (fiber.status !== "suspended" || fiber.spaceId !== sp.id) continue;
              const isGrantLifecycle = Boolean(
                fiber.grantProposal !== undefined ||
                  fiber.grantRevokeProposal !== undefined ||
                  (typeof fiber.grantId === "string" && revokedSet.has(fiber.grantId)),
              );
              if (!isGrantLifecycle) continue;
              const updatedFiber = S2SuspendedFiberStateSchema.parse({
                ...fiber,
                status: "stale",
                staleReason: "AuthorizationModeChanged",
                updatedAtMs: now,
              });
              deps.envelopeStore.saveCompartmentArtifact(
                sp.compartmentId,
                "sessions",
                `s2_fiber_${fiber.fiberId}`,
                updatedFiber,
                now,
              );
              try {
                deleteS2ResumeSnapshot({
                  dataDir: deps.dataDir,
                  compartmentId: sp.compartmentId,
                  fiberId: fiber.fiberId,
                });
              } catch {
                // best-effort snapshot deletion
              }
              if (fiber.effectId) {
                const eff = deps.kernel.getEffect(fiber.effectId);
                if (eff && (eff.state === "Prepared" || eff.state === "Authorized")) {
                  try {
                    deps.kernel.cancelEffect(fiber.effectId);
                  } catch {
                    // best-effort cancel
                  }
                }
              }
              staledFiberCount += 1;
            }
          });
        }
      }
    }

    // 2. Detached runs hot enable / disable (safe lazy schema init + .unref() outbox scheduler)
    if (detachedRunsChanged) {
      if (targetDetached) {
        deps.store.setEnableDetachedRuns(true);
        deps.outboxDeliveryStore?.setEnabled(true);
        deps.enableDetachedRuns = true;
        if (deps.outboxDeliveryStore && !this.outboxScheduler) {
          this.outboxScheduler = startDetachedOutboxFlushScheduler({
            deps,
            outbox: deps.outboxDeliveryStore,
          });
        }
        try {
          initializeAndRecoverAsyncSubtaskQueue(deps);
          scheduleSubtaskQueueDrain(deps, 10);
        } catch {
          // best-effort subtask queue activation
        }
      } else {
        deps.enableDetachedRuns = false;
        deps.store.setEnableDetachedRuns(false);
        deps.outboxDeliveryStore?.setEnabled(false);
        this.outboxScheduler?.stop();
        this.outboxScheduler = null;
        pauseAsyncSubtaskQueueDrain(deps);
      }
    }

    // 3. Persist unlocked fields to `daemon_meta` so future restarts preserve user sovereignty
    const existingPersisted = deps.store.readExecutionPolicySettings();
    const nextPersisted: PersistedExecutionPolicySettings = {
      ...(existingPersisted ?? {}),
      ...(!this.lockedFields.authorizationMode && input.authorizationMode !== undefined
        ? { authorizationMode: targetAuthMode }
        : {}),
      ...(!this.lockedFields.enableDetachedRuns && input.enableDetachedRuns !== undefined
        ? { enableDetachedRuns: targetDetached }
        : {}),
      updatedAtMs: now,
    };
    deps.store.writeExecutionPolicySettings(nextPersisted);
    if (!this.lockedFields.authorizationMode && input.authorizationMode !== undefined) {
      this.fieldSources = { ...this.fieldSources, authorizationMode: "persisted_setting" };
    }
    if (!this.lockedFields.enableDetachedRuns && input.enableDetachedRuns !== undefined) {
      this.fieldSources = { ...this.fieldSources, enableDetachedRuns: "persisted_setting" };
    }

    return ExecutionPolicyStateResponseSchema.parse({
      ...this.getState(),
      transition: {
        authorizationModeChanged,
        detachedRunsChanged,
        rolledBackFromDefaultB,
        revokedGrantCount,
        revokedGrantIds,
        authorityEpochBumped,
        authorityEpoch,
        staledFiberCount,
        abortedRunCount,
        requiresRestart: false,
      },
    });
  }
}
