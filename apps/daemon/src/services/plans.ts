import { resolveRing0EffectOwnerSpace } from "../stores/effects.ts";
import type { CognitionRuntimeDeps, RouteStorageCoreDeps } from "../types.ts";

/**
 * Cancels every Ring-0 effect in `'Prepared'` OR `'Authorized'` (`request_out === 0`) state (`D-NB2`),
 * strictly asserting `owningSpaceId === spaceId` before touching Ring-0 or emitting `effect.cancelled`.
 */
export function cancelPreDispatchEffects(
  deps: Pick<RouteStorageCoreDeps, "kernel" | "store" | "dataDir">,
  spaceId: string,
  effectIds: readonly string[],
): string[] {
  const cancelled: string[] = [];
  const epoch = deps.kernel.getAuthorityEpoch();
  for (const effId of new Set(effectIds)) {
    const owner = resolveRing0EffectOwnerSpace(deps, effId);
    if (!owner.exists || owner.owningSpaceId !== spaceId) continue;
    const eff = deps.kernel.getEffect(effId);
    if (!eff) continue;
    const isCancellable = eff.state === "Prepared" || (eff.state === "Authorized" && Number(eff.request_out) === 0);
    if (!isCancellable) continue;
    try {
      const res = deps.kernel.cancelEffect(effId);
      if (res.released) {
        cancelled.push(effId);
        deps.store.emitEvent({
          type: "effect.cancelled",
          spaceId,
          entityId: effId,
          authorityEpoch: epoch,
          payload: { released: res.released, state: res.state, reason: "plan_invalidated_or_epoch_flip" },
        });
      }
    } catch {
      // Ignore already-settled effects
    }
  }
  return cancelled;
}

export function pausePlansOnAuthorityFlip(
  deps: Pick<RouteStorageCoreDeps, "kernel" | "store" | "dataDir"> & Pick<CognitionRuntimeDeps, "planStore">,
  spaceId: string,
  newEpoch: number,
): { pausedRunIds: string[]; cancelledEffectIds: string[] } {
  const { pausedRunIds, cancellableEffectIds } = deps.planStore.pauseActiveRunsForSpace(spaceId);
  const cancelledEffectIds = cancelPreDispatchEffects(deps, spaceId, cancellableEffectIds);
  for (const runId of pausedRunIds) {
    deps.store.emitEvent({
      type: "plan.paused_epoch_flip",
      spaceId,
      entityId: runId,
      authorityEpoch: newEpoch,
      payload: { runId, authorityEpoch: newEpoch, cancelledEffectIds },
    });
  }
  return { pausedRunIds, cancelledEffectIds };
}
