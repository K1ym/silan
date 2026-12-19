import type { DaemonEventFrame } from "@/api/silanTypes";

export type SpaceScopedSlice = "notes" | "deliberations" | "workstreams";

export type RefreshSlice =
  | "memories"
  | SpaceScopedSlice
  | "commitments"
  | "effects"
  | "threads"
  | "secrets"
  | "privacy"
  | "spend"
  | "providers"
  | "modelSettings"
  | "full";

export type SpaceSliceScope = { spaceIds: Set<string>; allActive: boolean; explicit: boolean };

export type IncrementalRefreshBatch = {
  slices: Set<RefreshSlice>;
  spaceScopes: Record<SpaceScopedSlice, SpaceSliceScope>;
};

const SPACE_SCOPED_SET = new Set<RefreshSlice>(["notes", "deliberations", "workstreams"]);

export function createEmptyBatch(): IncrementalRefreshBatch {
  return {
    slices: new Set(),
    spaceScopes: {
      notes: { spaceIds: new Set(), allActive: false, explicit: false },
      deliberations: { spaceIds: new Set(), allActive: false, explicit: false },
      workstreams: { spaceIds: new Set(), allActive: false, explicit: false },
    },
  };
}

/**
 * Exhaustive Silan WS event-to-slice router aligned with `DAEMON_EVENT_TYPES`.
 * Keeps high-frequency events (`spend.recorded`, `memory.*`, `runtime.turn`, etc.) off `"full"`.
 */
export function classifyDaemonEvent(ev: DaemonEventFrame): RefreshSlice[] {
  const t = ev.type;
  if (
    t === "daemon.started" ||
    t === "secret.scan_blocked" ||
    t === "backup.exported" ||
    t === "backup.open_exported" ||
    t === "clip.created"
  ) {
    return [];
  }
  if (t === "spend.recorded" || t.startsWith("isolated_run.")) return ["spend"];
  if (t === "collaboration.round_completed" || t === "collaboration.evidence_rejected" || t === "collaboration.completed") return ["spend"];
  if (t.startsWith("collaboration.")) return [];
  if (t.startsWith("memory.") || t === "provenance.linked" || t === "preference.recorded") return ["memories"];
  if (t.startsWith("note.") || t.startsWith("margin_note.")) return ["notes"];
  if (t.startsWith("deliberation.") || t.startsWith("mandate.") || t.startsWith("synthesis.") || t.startsWith("tension.")) {
    return ["deliberations"];
  }
  if (t.startsWith("workstream.") || t === "contract.changed") return ["workstreams"];
  if (t.startsWith("commitment.")) return ["commitments"];
  if (t.startsWith("effect.")) return ["effects"];
  if (t === "runtime.turn") return ev.payload?.autoAttachedBot ? ["full"] : ["threads", "spend", "memories"];
  if (t === "runtime.reflected") return ["deliberations", "commitments", "memories"];
  if (t === "playbook.executed") return ["threads", "spend", "memories"];
  if (t === "conversation.deleted") return ["threads"];
  if (t === "settings.model_updated") return ["modelSettings", "providers"];
  if (t.startsWith("secret.")) return ["secrets", "providers"];
  if (t === "ime.device_revoked") return ev.payload?.shredded ? ["full"] : ["privacy"];
  if (t === "ime.event_ingested") return ["privacy", "memories", "commitments"];
  if (t === "ime.paired") return ["privacy"];
  return ["full"];
}

export function addSlicesToBatch(
  batch: IncrementalRefreshBatch,
  slices: readonly RefreshSlice[],
  spaceIds?: readonly string[] | null,
  explicit = false,
): void {
  for (const s of slices) {
    batch.slices.add(s);
    if (SPACE_SCOPED_SET.has(s)) {
      const scope = batch.spaceScopes[s as SpaceScopedSlice];
      if (spaceIds && spaceIds.length > 0) {
        for (const id of spaceIds) scope.spaceIds.add(id);
        if (explicit) scope.explicit = true;
      } else {
        scope.allActive = true;
      }
    }
  }
}

export function accumulateDaemonEvent(batch: IncrementalRefreshBatch, ev: DaemonEventFrame): void {
  addSlicesToBatch(batch, classifyDaemonEvent(ev), ev.spaceId ? [ev.spaceId] : null);
}
