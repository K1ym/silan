/**
 * Surgical WS Event -> React Query Cache Invalidation Router (`<= 100 LOC` glue).
 * Covers 100% of `DAEMON_EVENT_TYPES` + `collaboration.*` without full hydration storms.
 */

import type { QueryClient } from "@tanstack/react-query";
import type { DaemonEventFrame } from "@/api/silanTypes";
import { queryKeys } from "@/lib/queryKeys";
import { getV04DomainInvalidationKeys } from "@/lib/wsInvalidationMap";

export type QueryInvalidationPlan = { fullReset: boolean; keys: readonly (readonly unknown[])[] };

const NOOP = new Set(["daemon.started", "secret.scan_blocked", "backup.exported", "backup.open_exported", "clip.created"]);
const SPACE_PREFIXES = ["note.", "margin_note.", "deliberation.", "mandate.", "synthesis.", "tension.", "workstream.", "plan.", "trust_cell.", "workspace_grant.", "connector.", "batch_coedit."];

const plan = (keys: readonly (readonly unknown[])[], fullReset = false): QueryInvalidationPlan => ({ fullReset, keys });
const spaceOnly = (spaceId: string | null) => [spaceId ? queryKeys.spaceSnapshot(spaceId) : queryKeys.allSpaceSnapshots];

export function planDaemonEventInvalidation(ev: DaemonEventFrame): QueryInvalidationPlan {
  const t = ev.type;
  if (NOOP.has(t)) return plan([]);
  if (t === "backup.restored") return plan([], true);
  if (t === "spend.recorded" || t.startsWith("isolated_run.")) return plan([queryKeys.spend]);
  if (t.startsWith("memory.") || t === "provenance.linked" || t === "preference.recorded") return plan([queryKeys.memories]);
  if (t === "contract.changed" || SPACE_PREFIXES.some((p) => t.startsWith(p))) return plan(spaceOnly(ev.spaceId));
  if (t.startsWith("commitment.")) {
    return plan(ev.spaceId ? [queryKeys.commitments, queryKeys.spaceSnapshot(ev.spaceId)] : [queryKeys.commitments]);
  }
  if (t.startsWith("effect.")) return plan([queryKeys.effects, queryKeys.workspaceBootstrap]);
  if (t.startsWith("s2.")) return plan([queryKeys.effects, queryKeys.workspaceBootstrap, ...spaceOnly(ev.spaceId)]);
  if (t === "runtime.turn") {
    if (ev.payload?.autoAttachedBot) {
      return plan(ev.spaceId ? [queryKeys.workspaceBootstrap, queryKeys.spaceSnapshot(ev.spaceId)] : [queryKeys.workspaceBootstrap]);
    }
    return plan(
      ev.spaceId
        ? [queryKeys.workspaceBootstrap, queryKeys.spend, queryKeys.memories, queryKeys.spaceSnapshot(ev.spaceId)]
        : [queryKeys.workspaceBootstrap, queryKeys.spend, queryKeys.memories],
    );
  }
  if (t === "runtime.reflected") return plan([queryKeys.commitments, queryKeys.memories, ...spaceOnly(ev.spaceId)]);
  if (t === "playbook.executed" || t === "playbook.v2_run_completed") {
    return plan(
      ev.spaceId
        ? [queryKeys.workspaceBootstrap, queryKeys.spend, queryKeys.memories, queryKeys.spaceSnapshot(ev.spaceId)]
        : [queryKeys.workspaceBootstrap, queryKeys.spend, queryKeys.memories],
    );
  }
  if (t.startsWith("playbook.")) return plan(spaceOnly(ev.spaceId));
  if (t === "conversation.deleted") {
    return plan(ev.spaceId ? [queryKeys.workspaceBootstrap, queryKeys.spaceSnapshot(ev.spaceId)] : [queryKeys.workspaceBootstrap]);
  }
  if (t === "settings.model_updated") return plan([queryKeys.modelSettings, queryKeys.onboardingProbe]);
  if (t.startsWith("secret.")) return plan([queryKeys.workspaceBootstrap, queryKeys.onboardingProbe]);
  if (t === "ime.paired") return plan([queryKeys.privacyAudit]);
  if (t === "ime.device_revoked") {
    return plan(ev.payload?.shredded ? [queryKeys.workspaceBootstrap, queryKeys.privacyAudit] : [queryKeys.privacyAudit]);
  }
  if (t === "ime.event_ingested") return plan([queryKeys.privacyAudit, queryKeys.memories, queryKeys.commitments]);
  if (t === "executor.failover") return plan(ev.spaceId ? [queryKeys.spend, queryKeys.spaceSnapshot(ev.spaceId)] : [queryKeys.spend]);
  if (t.startsWith("mcp_memory.")) return plan(t.includes("proposal") ? [queryKeys.privacyAudit, queryKeys.memories] : [queryKeys.privacyAudit]);
  if (t.startsWith("collaboration.")) return plan([queryKeys.collaboration(ev.spaceId), queryKeys.spend]);
  if (t === "compartment.shredded" || t.startsWith("hold.") || t === "shared_space.tombstoned" || t === "shared_space.excerpt_published") {
    return plan(
      ev.spaceId
        ? [queryKeys.workspaceBootstrap, queryKeys.privacyAudit, queryKeys.spaceSnapshot(ev.spaceId)]
        : [queryKeys.workspaceBootstrap, queryKeys.privacyAudit],
    );
  }
  if (t.startsWith("node.")) {
    return plan(ev.spaceId ? [queryKeys.workspaceBootstrap, queryKeys.spaceSnapshot(ev.spaceId)] : [queryKeys.workspaceBootstrap]);
  }
  if (ev.spaceId && (t.startsWith("space.") || t.startsWith("space_bot.") || t.startsWith("shared_space."))) {
    return plan([queryKeys.workspaceBootstrap, queryKeys.spaceSnapshot(ev.spaceId)]);
  }
  return plan([queryKeys.workspaceBootstrap]);
}

export function planFullDaemonEventInvalidation(ev: DaemonEventFrame): QueryInvalidationPlan {
  const base = planDaemonEventInvalidation(ev);
  if (base.fullReset) return base;
  const domainKeys = getV04DomainInvalidationKeys(ev);
  return domainKeys.length > 0 ? plan([...base.keys, ...domainKeys]) : base;
}

export function applyDaemonEventToQueryClient(
  queryClient: Pick<QueryClient, "invalidateQueries">,
  ev: DaemonEventFrame,
  opts?: { onFullReset?: () => void },
): QueryInvalidationPlan {
  const res = planFullDaemonEventInvalidation(ev);
  if (res.fullReset) {
    opts?.onFullReset?.();
    void queryClient.invalidateQueries();
    return res;
  }
  for (const queryKey of res.keys) void queryClient.invalidateQueries({ queryKey });
  return res;
}
