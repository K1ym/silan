import {
  PrivacyDevicesResponseSchema,
  type PrivacyComputeNodeEntry,
  type PrivacyDeviceEntry,
  type PrivacyDeviceLiveConnectionState,
  type PrivacyDevicesResponse,
  type PrivacyDeviceVisibleSpace,
  type PrivacyImeDeviceEntry,
  type Space,
} from "../../../../packages/contracts/src/index.ts";
import { capAllows, type ActionDescriptor } from "../../../../packages/kernel/src/index.ts";
import { isSpaceCompartmentShredded } from "../runtime/basis.ts";
import type {
  RouteConnectorsDeps,
  RouteMemoryWikiDeps,
  RouteStorageCoreDeps,
} from "../types.ts";

export type PrivacyDevicesQueryDeps = Pick<RouteStorageCoreDeps, "kernel" | "store" | "nowMs"> &
  Pick<RouteMemoryWikiDeps, "memoryStore"> &
  Pick<RouteConnectorsDeps, "imePairing" | "nodeHub">;

export interface ListPrivacyDevicesOptions {
  /** Include revoked authorizations in the inventory (defaults to `true`). */
  includeRevoked?: boolean;
}

/**
 * Builds an owner-only, read-only authorization inventory across IME device sessions and
 * remote execution compute nodes using batched store queries and in-memory live socket state.
 *
 * Security & honesty invariants:
 * - Never correlates or merges distinct entries by label/name (`separate_by_role_and_source_id`).
 * - Never treats `authorizationStatus === "active"` as online; exposes only observable live connection evidence.
 * - Never returns keys, tokens, host paths, work inputs, artifacts, or forgotten/shred-pending space details.
 * - Triggers zero external network requests or state mutations, and never loads encrypted artifact bodies.
 */
export function listPrivacyDevicesInventory(
  deps: PrivacyDevicesQueryDeps,
  opts?: ListPrivacyDevicesOptions,
): PrivacyDevicesResponse {
  const includeRevoked = opts?.includeRevoked ?? true;
  const nowMs = deps.nowMs();
  const bootNowMs = deps.kernel.clock.bootNowMs();
  const currentKernelEpoch = deps.kernel.getAuthorityEpoch();
  const currentImeEpoch = deps.imePairing.getImeAuthorityEpoch();

  // Single batched reads — zero per-device DB scans and zero encrypted artifact reads.
  const imeSessions = deps.imePairing.listDeviceSessions({ includeRevoked });
  const computeNodes = deps.store.nodes.listNodes({ includeRevoked });
  const activeLeases = deps.store.nodes.listLeases({ activeOnly: true });
  const connectedDirectNodeIds = new Set(deps.nodeHub.getRelayStatusSummary().connectedDirectNodes);

  const allSpaces = deps.store.listSpaces({ includeArchived: true });
  const rawSpacesById = new Map<string, Space>(allSpaces.map((sp) => [sp.id, sp]));
  const excludedState = deps.store.collectExcludedState();
  const excludedCompartmentIds = new Set<string>(excludedState.compartmentIds);
  for (const pending of deps.store.listPendingShredCompartments()) {
    excludedCompartmentIds.add(pending.compartmentId);
  }

  const liveSpaceCache = new Map<string, PrivacyDeviceVisibleSpace | null>();
  const resolveLiveSpace = (spaceId: string): PrivacyDeviceVisibleSpace | null => {
    const cached = liveSpaceCache.get(spaceId);
    if (cached !== undefined) return cached;
    const sp = rawSpacesById.get(spaceId);
    if (!sp || excludedCompartmentIds.has(sp.compartmentId) || isSpaceCompartmentShredded(deps, sp)) {
      if (sp) excludedCompartmentIds.add(sp.compartmentId);
      liveSpaceCache.set(spaceId, null);
      return null;
    }
    const resolved: PrivacyDeviceVisibleSpace = {
      spaceId: sp.id,
      spaceName: sp.name,
      lifecycleState: sp.lifecycleState,
    };
    liveSpaceCache.set(spaceId, resolved);
    return resolved;
  };

  const resolveVisibleSpaces = (allowedSpaceIds: readonly string[]): PrivacyDeviceVisibleSpace[] => {
    const seen = new Set<string>();
    const out: PrivacyDeviceVisibleSpace[] = [];
    for (const sid of allowedSpaceIds) {
      if (seen.has(sid)) continue;
      seen.add(sid);
      const live = resolveLiveSpace(sid);
      if (live) out.push(live);
    }
    return out;
  };

  // Single pass over active leases, counting only genuinely live, unexpired, unfenced, non-shredded leases.
  const activeLeaseCountByNodeId = new Map<string, number>();
  for (const lease of activeLeases) {
    if (nowMs > lease.leaseExpiresAtMs) continue;
    if (lease.authorityEpoch !== currentKernelEpoch) continue;
    if (excludedCompartmentIds.has(lease.compartmentId)) continue;
    if (!resolveLiveSpace(lease.spaceId)) continue;
    const reqAction: ActionDescriptor = {
      right: "Commit",
      target: `space:${lease.spaceId}`,
      purpose: "node_task_lease",
      worldScope: "real",
    };
    if (!capAllows(lease.attenuatedCap, reqAction, bootNowMs, currentKernelEpoch)) continue;
    activeLeaseCountByNodeId.set(lease.nodeId, (activeLeaseCountByNodeId.get(lease.nodeId) ?? 0) + 1);
  }

  const devices: PrivacyDeviceEntry[] = [];

  for (const session of imeSessions) {
    const authorizationStatus: PrivacyImeDeviceEntry["authorizationStatus"] =
      session.revoked || session.authorityEpoch < currentImeEpoch
        ? "revoked"
        : nowMs > session.renewalExpiresAtMs && nowMs > session.accessExpiresAtMs
          ? "expired"
          : "active";
    if (!includeRevoked && authorizationStatus === "revoked") continue;

    const isActive = authorizationStatus === "active";
    devices.push({
      entryKey: `ime_session:${session.deviceId}`,
      role: "ime_session",
      sourceId: session.deviceId,
      label: session.deviceLabel,
      authorizationStatus,
      visibleScope: isActive
        ? {
            spaces: resolveVisibleSpaces(session.allowedSpaceIds),
            scopes: [...session.scopes],
            globalAssistMemory: session.scopes.includes("ime:assist"),
          }
        : {
            spaces: [],
            scopes: [],
            globalAssistMemory: false,
          },
      connectivity: {
        liveConnectionState: "unobservable",
        lastActivityAtMs: session.lastSeenAtMs,
        lastActivitySource: "ime_session_last_seen",
      },
      activeLeaseCount: null,
      createdAtMs: session.createdAtMs,
      revokedAtMs: session.revokedAtMs,
    });
  }

  for (const node of computeNodes) {
    const authorizationStatus: PrivacyComputeNodeEntry["authorizationStatus"] =
      node.status === "revoked"
        ? "revoked"
        : node.status === "offline"
          ? "inactive"
          : "active";
    if (!includeRevoked && authorizationStatus === "revoked") continue;

    const isActive = authorizationStatus === "active";
    const liveConnectionState: PrivacyDeviceLiveConnectionState =
      isActive && connectedDirectNodeIds.has(node.id)
        ? "direct_ws_connected"
        : node.transportMode === "direct_private"
          ? "not_connected"
          : "unobservable";

    devices.push({
      entryKey: `compute_node:${node.id}`,
      role: "compute_node",
      sourceId: node.id,
      label: node.name,
      authorizationStatus,
      visibleScope: isActive
        ? {
            spaces: resolveVisibleSpaces(node.allowedSpaceIds),
            maxEffectClass: node.capCeiling.maxEffectClass,
            maxRuntimeMs: node.capCeiling.maxRuntimeMs,
            maxCostUsdPerTask: node.capCeiling.maxCostUsdPerTask,
          }
        : {
            spaces: [],
            maxEffectClass: null,
            maxRuntimeMs: null,
            maxCostUsdPerTask: null,
          },
      connectivity: {
        transportMode: node.transportMode,
        liveConnectionState,
        lastActivityAtMs: node.lastHeartbeatMs,
        lastActivitySource: node.lastHeartbeatMs !== null ? "node_last_heartbeat" : null,
      },
      activeLeaseCount: isActive ? (activeLeaseCountByNodeId.get(node.id) ?? 0) : 0,
      createdAtMs: node.createdAtMs,
      revokedAtMs: null,
    });
  }

  devices.sort(
    (a, b) =>
      a.createdAtMs - b.createdAtMs ||
      a.role.localeCompare(b.role) ||
      a.sourceId.localeCompare(b.sourceId),
  );

  let imeSessionCount = 0;
  let activeImeSessionCount = 0;
  let computeNodeCount = 0;
  let activeComputeNodeCount = 0;
  let directConnectedComputeNodeCount = 0;
  let activeLeaseCount = 0;

  for (const entry of devices) {
    if (entry.role === "ime_session") {
      imeSessionCount += 1;
      if (entry.authorizationStatus === "active") activeImeSessionCount += 1;
    } else {
      computeNodeCount += 1;
      if (entry.authorizationStatus === "active") activeComputeNodeCount += 1;
      if (entry.connectivity.liveConnectionState === "direct_ws_connected") directConnectedComputeNodeCount += 1;
      activeLeaseCount += entry.activeLeaseCount;
    }
  }

  return PrivacyDevicesResponseSchema.parse({
    observedAtMs: nowMs,
    includeRevoked,
    identityCorrelation: "separate_by_role_and_source_id",
    summary: {
      totalCount: devices.length,
      imeSessionCount,
      activeImeSessionCount,
      computeNodeCount,
      activeComputeNodeCount,
      directConnectedComputeNodeCount,
      activeLeaseCount,
    },
    devices,
  });
}
