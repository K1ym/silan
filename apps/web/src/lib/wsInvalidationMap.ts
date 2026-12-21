/**
 * Pure WS event -> v0.4 domain React Query key invalidation mapping (`<= 90 LOC`).
 * Keeps `wsQueryPatcher.ts` strictly `<= 100 LOC` while extending invalidations for
 * `plan.*`, `trust_cell.*`, `connector.*`, `node.*`, `isolated_run.*`, `playbook.executed`,
 * `contract.changed`, and `workstream.acked`.
 */

import type { DaemonEventFrame } from "../api/silanTypes.ts";
import { queryKeys } from "./queryKeys.ts";
import { getV05DomainInvalidationKeys } from "./v05WsInvalidationMap.ts";

export type QueryKeyTuple = readonly unknown[];

function strField(payload: Record<string, unknown> | undefined, key: string): string | null {
  const val = payload?.[key];
  return typeof val === "string" && val.length > 0 ? val : null;
}

export function getV04DomainInvalidationKeys(ev: DaemonEventFrame): readonly QueryKeyTuple[] {
  const t = ev.type;
  const sp = ev.spaceId;

  if (t.startsWith("plan.")) {
    const runId =
      strField(ev.payload, "runId") ??
      (t === "plan.created" || t === "plan.replanned" || t === "plan.paused_epoch_flip" || t === "plan.assumption_falsified"
        ? (ev.entityId ?? null)
        : null);
    return [
      sp ? queryKeys.spacePlans(sp) : queryKeys.spacePlans(),
      runId ? queryKeys.planRun(runId) : (["planRun"] as const),
    ];
  }

  if (t.startsWith("trust_cell.")) {
    const cellId = strField(ev.payload, "cellId") ?? ev.entityId ?? null;
    return [
      sp ? queryKeys.trustCells(sp) : (["trustCells"] as const),
      cellId ? queryKeys.trustCellEvents(cellId) : (["trustCellEvents"] as const),
    ];
  }

  if (t.startsWith("connector.")) {
    const accountId =
      strField(ev.payload, "accountId") ?? (t === "connector.synced" ? (ev.entityId ?? null) : null);
    const accountsKey = queryKeys.connectorAccounts();
    if (t === "connector.synced") {
      return [
        accountsKey,
        sp && accountId
          ? queryKeys.connectorItems(sp, accountId)
          : sp
            ? (["connectorItems", sp] as const)
            : (["connectorItems"] as const),
      ];
    }
    return [
      accountsKey,
      sp && accountId
        ? queryKeys.connectorDrafts(sp, accountId)
        : sp
          ? (["connectorDrafts", sp] as const)
          : (["connectorDrafts"] as const),
    ];
  }

  if (t.startsWith("node.")) {
    return [queryKeys.nodes(), sp ? queryKeys.nodeLeases(sp) : queryKeys.nodeLeases(), queryKeys.relayStatus];
  }
  if (t.startsWith("mcp.")) return [queryKeys.mcpConnectors(), queryKeys.mcpCatalog()];
  if (t.startsWith("isolated_run.")) {
    return sp ? [queryKeys.isolatedRuns(), queryKeys.isolatedRuns(sp)] : [queryKeys.isolatedRuns()];
  }
  if (t === "playbook.executed") return [queryKeys.playbooks];
  if (t === "contract.changed" || t === "workstream.acked") {
    return [sp ? queryKeys.workstreamDrift(sp) : queryKeys.workstreamDrift()];
  }

  return getV05DomainInvalidationKeys(ev);
}
