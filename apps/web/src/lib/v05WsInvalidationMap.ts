/**
 * Pure WS event -> v0.5 domain React Query key invalidation mapping (`<= 75 LOC`).
 * Covers all 20 v0.5 `DAEMON_EVENT_TYPES` plus cross-domain side effects on shred/delete/co-edit.
 */

import type { DaemonEventFrame } from "../api/silanTypes.ts";
import { queryKeys } from "./queryKeys.ts";

export type V05QueryKeyTuple = readonly unknown[];

function strField(payload: Record<string, unknown> | undefined, key: string): string | null {
  const val = payload?.[key];
  return typeof val === "string" && val.length > 0 ? val : null;
}

export function getV05DomainInvalidationKeys(ev: DaemonEventFrame): readonly V05QueryKeyTuple[] {
  const t = ev.type;
  const sp = ev.spaceId;
  if (t.startsWith("s2.") || t.startsWith("batch_coedit.")) {
    const batchId = strField(ev.payload, "batchId") ?? (t.startsWith("batch_coedit.") ? (ev.entityId ?? null) : null);
    const keys: V05QueryKeyTuple[] = sp
      ? [queryKeys.s2Batches(sp), ...(batchId ? [queryKeys.s2Batch(sp, batchId)] : []), ["s2Fiber", sp] as const]
      : [["s2Batches"] as const, ...(batchId ? [["s2Batch"] as const] : []), ["s2Fiber"] as const];
    if (t === "batch_coedit.committed" || t === "batch_coedit.undone") {
      const cellId = strField(ev.payload, "trustCellId");
      keys.push(sp ? queryKeys.trustCells(sp) : (["trustCells"] as const));
      keys.push(cellId && t === "batch_coedit.committed" ? queryKeys.trustCellEvents(cellId) : (["trustCellEvents"] as const));
    }
    return keys;
  }
  if (t === "executor.failover") return [];
  if (t.startsWith("workspace_grant.")) {
    return sp ? [queryKeys.trustCells(sp), queryKeys.s2Batches(sp), ["s2Batch", sp], ["s2Fiber", sp], ["workspaceGrants", sp]] : [["trustCells"], ["s2Batches"], ["s2Batch"], ["s2Fiber"], ["workspaceGrants"]];
  }
  if (t === "mcp_memory.client_created" || t === "mcp_memory.client_revoked") return [queryKeys.mcpMemoryClients];
  if (t === "mcp_memory.proposal_created" || t === "mcp_memory.proposal_resolved") {
    return sp ? [queryKeys.mcpMemoryProposals(), queryKeys.mcpMemoryProposals(sp)] : [queryKeys.mcpMemoryProposals()];
  }

  if (
    t === "playbook.v2_created" || t === "playbook.v2_run_completed" ||
    t === "playbook.proposal_created" || t === "playbook.version_published"
  ) {
    const listKey: V05QueryKeyTuple = sp ? queryKeys.playbooksV2(sp) : (["playbooksV2"] as const);
    const detailPrefix: V05QueryKeyTuple = sp ? (["playbookV2Detail", sp] as const) : (["playbookV2Detail"] as const);
    const runsPrefix: V05QueryKeyTuple = sp ? (["playbookV2Runs", sp] as const) : (["playbookV2Runs"] as const);
    return t === "playbook.v2_run_completed" || t === "playbook.version_published"
      ? [queryKeys.playbooks, listKey, detailPrefix, runsPrefix]
      : [queryKeys.playbooks, listKey, detailPrefix];
  }

  if (t.startsWith("shared_space.")) {
    const keys: V05QueryKeyTuple[] = [queryKeys.sharedSpaces, sp ? queryKeys.sharedSpaceDetail(sp) : (["sharedSpaceDetail"] as const)];
    if (t === "shared_space.tombstoned") keys.push(queryKeys.mcpMemoryClients, queryKeys.mcpMemoryProposals());
    return keys;
  }

  if (t === "contract.changed" || t.startsWith("mandate.") || t === "space.archived") return [sp ? (["s2Fiber", sp] as const) : (["s2Fiber"] as const)];
  if (t === "compartment.shredded" || t === "space.deleted") {
    return [
      queryKeys.mcpMemoryClients, queryKeys.mcpMemoryProposals(), queryKeys.sharedSpaces,
      sp ? queryKeys.sharedSpaceDetail(sp) : (["sharedSpaceDetail"] as const),
      sp ? queryKeys.s2Batches(sp) : (["s2Batches"] as const),
      sp ? (["s2Batch", sp] as const) : (["s2Batch"] as const), sp ? (["s2Fiber", sp] as const) : (["s2Fiber"] as const),
      sp ? (["workspaceGrants", sp] as const) : (["workspaceGrants"] as const),
      sp ? queryKeys.playbooksV2(sp) : (["playbooksV2"] as const),
      sp ? (["playbookV2Detail", sp] as const) : (["playbookV2Detail"] as const),
      sp ? (["playbookV2Runs", sp] as const) : (["playbookV2Runs"] as const),
    ];
  }

  return [];
}
