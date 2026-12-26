import type { Hono } from "hono";
import {
  DAEMON_EVENT_TYPES,
  type DaemonEvent,
  type DaemonEventType,
} from "../../../../packages/contracts/src/index.ts";
import { isSpaceCompartmentShredded } from "../runtime/basis.ts";
import { collectLiveMemoryExclusions } from "../runtime/bot-turn.ts";
import { listSharedSpaceCompartmentIds } from "../security/shared-space-policy.ts";
import { listVisibleRing0Effects } from "../stores/effects.ts";
import type {
  AuthSecurityDeps,
  CognitionRuntimeDeps,
  DaemonVariables,
  RouteMemoryWikiDeps,
  RouteStorageCoreDeps,
  S2Deps,
} from "../types.ts";
import { isUnrestrictedHuman } from "./helpers.ts";

export interface SystemLockedEventPayload { readonly locked: true; readonly lockEpoch: number; readonly lockedAtMs: number; }

export interface SystemLockedWsEvent {
  readonly cursor: number; readonly type: "system.locked"; readonly spaceId: null;
  readonly authorityEpoch: number; readonly timestampMs: number; readonly payload: SystemLockedEventPayload;
}

export interface SystemDesktopWsBroadcaster {
  broadcast(event: DaemonEvent): void;
  broadcastSystemEvent?(event: SystemLockedWsEvent): void;
  getLatestMonotonicCursor?(): number;
}

export type SystemDesktopRouteDeps = Pick<RouteStorageCoreDeps, "dataDir" | "kernel" | "store" | "nowMs"> &
  Partial<Pick<RouteStorageCoreDeps, "envelopeStore">> & Pick<AuthSecurityDeps, "kekManager"> &
  Pick<RouteMemoryWikiDeps, "memoryStore" | "commitmentStore"> &
  Partial<Pick<RouteMemoryWikiDeps, "backgroundCognitionBudgetStore">> &
  Partial<Pick<CognitionRuntimeDeps, "activeIsolatedRunAborts" | "activeCollaborationAborts">> &
  Pick<S2Deps, "activeS2RunAborts"> & Partial<Pick<S2Deps, "authorizationMode" | "enableDetachedRuns">> & {
    readonly wsHub?: SystemDesktopWsBroadcaster;
  };

export interface SystemDesktopRouteOptions { readonly wsHub?: SystemDesktopWsBroadcaster; }
export interface SystemLockResponse { readonly ok: true; readonly locked: true; readonly lockEpoch: number; readonly lockedAtMs: number; }
export interface SystemTraySummaryResponse {
  readonly ok: true; readonly status: "running"; readonly locked: boolean;
  readonly authorizationMode: string; readonly enableDetachedRuns: boolean;
  readonly pendingApprovalsCount: number; readonly activeBackgroundRunsCount: number;
  readonly todayPendingCount: number; readonly timestampMs: number;
}

const CAN_PERSIST_SYSTEM_LOCKED = (DAEMON_EVENT_TYPES as readonly string[]).includes("system.locked");

function collectExcludedTodayCompartments(deps: SystemDesktopRouteDeps, unrestricted: boolean): Set<string> {
  const live = collectLiveMemoryExclusions(deps, { callerMode: unrestricted ? "silan_brain" : undefined });
  const excluded = new Set<string>(live.excludedCompartmentIds ?? []);
  if (unrestricted) {
    for (const cmp of listSharedSpaceCompartmentIds(deps)) excluded.add(cmp);
    for (const sp of deps.store.listSpaces({ includeArchived: true })) {
      if (sp.status === "dropped" || sp.lifecycleState === "archived") excluded.add(sp.compartmentId);
    }
    for (const cmp of deps.store.isolated.listAllIsolatedCompartmentIds()) excluded.add(cmp);
  }
  return excluded;
}

function countSuspendedFibers(
  deps: SystemDesktopRouteDeps,
  spaces: ReadonlyArray<{ compartmentId: string }>,
  countedEffectIds: ReadonlySet<string>,
): number {
  if (!deps.envelopeStore) return 0;
  let count = 0;
  for (const sp of spaces) {
    let ids: string[];
    try { ids = deps.envelopeStore.listCompartmentArtifactIds(sp.compartmentId, "sessions", "s2_fiber_"); } catch { continue; }
    for (const id of ids) {
      try {
        const raw = deps.envelopeStore.loadCompartmentArtifact<{ status?: string; effectId?: string | null }>(sp.compartmentId, "sessions", id);
        if (raw?.status === "suspended" && (!raw.effectId || !countedEffectIds.has(raw.effectId))) count += 1;
      } catch { /* locked/expired KEK fails closed without breaking tray polling */ }
    }
  }
  return count;
}

/**
 * Registers `v0.6` Tauri v2 desktop thin-shell native lock & tray summary bridge routes (0 raw SQL):
 * - `POST /api/system/lock` (unrestricted human only; zeroes RAM KEKs, advances lockEpoch, broadcasts sanitized `system.locked`)
 * - `GET /api/system/tray-summary` (authenticated lightweight read-only aggregation for desktop tray polling)
 */
export function registerSystemDesktopRoutes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: SystemDesktopRouteDeps,
  opts?: SystemDesktopRouteOptions,
): void {
  const wsHub = opts?.wsHub ?? deps.wsHub;
  let lastEphemeralLockCursor = 0;

  app.post("/api/system/lock", (c) => {
    c.header("Cache-Control", "no-store");
    const auth = c.get("auth");
    if (!auth || !auth.ok) return c.json({ error: "Unauthorized" }, 401);
    if (!isUnrestrictedHuman(auth)) {
      return c.json({ error: "SovereignGateDenied: locking system KEKs requires unrestricted human authority" }, 403);
    }

    deps.kekManager.lock();
    const lockEpoch = deps.kekManager.getLockEpoch();
    const lockedAtMs = deps.nowMs();
    const authorityEpoch = deps.kernel.getAuthorityEpoch();
    const payload: SystemLockedEventPayload = { locked: true, lockEpoch, lockedAtMs };

    if (CAN_PERSIST_SYSTEM_LOCKED) {
      const persisted = deps.store.emitEvent({
        type: "system.locked" as DaemonEventType,
        spaceId: null,
        authorityEpoch,
        payload: { ...payload },
      });
      if (wsHub) {
        if (wsHub.broadcastSystemEvent) wsHub.broadcastSystemEvent(persisted as unknown as SystemLockedWsEvent);
        else wsHub.broadcast(persisted);
      }
    } else if (wsHub) {
      const baseCursor = Math.max(wsHub.getLatestMonotonicCursor?.() ?? 0, deps.store.getLatestCursor());
      lastEphemeralLockCursor = Math.max(lastEphemeralLockCursor, baseCursor) + 1;
      const ev: SystemLockedWsEvent = {
        cursor: lastEphemeralLockCursor,
        type: "system.locked",
        spaceId: null,
        authorityEpoch,
        timestampMs: lockedAtMs,
        payload,
      };
      if (wsHub.broadcastSystemEvent) wsHub.broadcastSystemEvent(ev);
      else wsHub.broadcast(ev as unknown as DaemonEvent);
    }

    const res: SystemLockResponse = { ok: true, locked: true, lockEpoch, lockedAtMs };
    return c.json(res, 200);
  });

  app.get("/api/system/tray-summary", (c) => {
    c.header("Cache-Control", "no-store");
    const auth = c.get("auth");
    if (!auth || !auth.ok) return c.json({ error: "Unauthorized" }, 401);
    const unrestricted = isUnrestrictedHuman(auth);
    if (!unrestricted && !auth.spaceId) {
      return c.json({ error: "SovereignGateDenied: principal lacks bound spaceId" }, 403);
    }

    const locked = deps.kekManager.isLocked();
    const visibleSpaces = unrestricted
      ? deps.store.listSpaces({ includeArchived: false }).filter((sp) => sp.status !== "dropped" && !isSpaceCompartmentShredded(deps, sp))
      : (() => {
          const sp = deps.store.getSpace(auth.spaceId!);
          return sp && sp.lifecycleState === "active" && sp.status !== "dropped" && !isSpaceCompartmentShredded(deps, sp) ? [sp] : [];
        })();

    const pendingEffects = auth.isHuman ? listVisibleRing0Effects(deps, auth, { limit: 100, state: "Prepared" }) : [];
    const countedEffectIds = new Set(pendingEffects.map((e) => e.effectId));
    const pendingApprovalsCount = pendingEffects.length + (locked ? 0 : countSuspendedFibers(deps, visibleSpaces, countedEffectIds));

    let activeBackgroundRunsCount = 0;
    for (const run of deps.activeS2RunAborts.values()) {
      if (!run.controller.signal.aborted && (unrestricted || run.spaceId === auth.spaceId)) activeBackgroundRunsCount += 1;
    }
    for (const collab of deps.activeCollaborationAborts?.values() ?? []) {
      if (!collab.controller.signal.aborted && (unrestricted || collab.spaceId === auth.spaceId)) activeBackgroundRunsCount += 1;
    }
    if (unrestricted) {
      for (const ctrl of deps.activeIsolatedRunAborts?.values() ?? []) {
        if (!ctrl.signal.aborted) activeBackgroundRunsCount += 1;
      }
      activeBackgroundRunsCount += deps.backgroundCognitionBudgetStore?.getActiveTaskCount() ?? 0;
    }

    const excludedCmps = collectExcludedTodayCompartments(deps, unrestricted);
    const openCommitments = deps.commitmentStore.listCommitments({ ...(unrestricted ? {} : { spaceId: auth.spaceId ?? undefined }), openOnly: true });
    const todayPendingCount = openCommitments.filter((cm) => !excludedCmps.has(cm.compartmentId)).length;

    const summary: SystemTraySummaryResponse = {
      ok: true,
      status: "running",
      locked,
      authorizationMode: deps.authorizationMode ?? "legacy_trust_cell",
      enableDetachedRuns: deps.enableDetachedRuns === true,
      pendingApprovalsCount,
      activeBackgroundRunsCount,
      todayPendingCount,
      timestampMs: deps.nowMs(),
    };
    return c.json(summary, 200);
  });
}
