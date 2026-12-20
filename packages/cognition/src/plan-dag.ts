export interface PlanDagEdge { readonly fromStepId: string; readonly toStepId: string }
export interface PlanDagStepNode { readonly id: string; readonly status: string; readonly effectClass: string; readonly kernelEffectId: string | null }
export interface PlanDagAssumptionLink { readonly stepId: string; readonly assumptionId: string }

export type ValidatePlanDagResult =
  | { readonly ok: true; readonly topoOrder: string[] }
  | { readonly ok: false; readonly error: "PlanCycleDetected" | "PlanReferenceError"; readonly details: string[] };

/** Pure `O(V+E)` Kahn topological validator: verifies references and rejects cycles. */
export function validatePlanDag(params: {
  stepIds: readonly string[];
  edges: readonly PlanDagEdge[];
  assumptionIds?: readonly string[];
  stepAssumptions?: readonly PlanDagAssumptionLink[];
}): ValidatePlanDagResult {
  const stepSet = new Set(params.stepIds);
  if (stepSet.size !== params.stepIds.length) {
    return { ok: false, error: "PlanReferenceError", details: ["Duplicate step IDs"] };
  }
  const inDegree = new Map<string, number>();
  const adj = new Map<string, string[]>();
  for (const id of stepSet) { inDegree.set(id, 0); adj.set(id, []); }
  for (const e of params.edges) {
    if (!stepSet.has(e.fromStepId) || !stepSet.has(e.toStepId)) {
      return { ok: false, error: "PlanReferenceError", details: [`Unknown step in edge ${e.fromStepId}->${e.toStepId}`] };
    }
    if (e.fromStepId === e.toStepId) return { ok: false, error: "PlanCycleDetected", details: [e.fromStepId] };
    adj.get(e.fromStepId)!.push(e.toStepId);
    inDegree.set(e.toStepId, (inDegree.get(e.toStepId) ?? 0) + 1);
  }
  if (params.stepAssumptions && params.assumptionIds) {
    const aSet = new Set(params.assumptionIds);
    for (const sa of params.stepAssumptions) {
      if (!stepSet.has(sa.stepId) || !aSet.has(sa.assumptionId)) {
        return { ok: false, error: "PlanReferenceError", details: [`Invalid link ${sa.stepId}:${sa.assumptionId}`] };
      }
    }
  }
  const queue = [...inDegree.entries()].filter(([, d]) => d === 0).map(([id]) => id);
  const topoOrder: string[] = [];
  for (let head = 0; head < queue.length; head++) {
    const cur = queue[head];
    topoOrder.push(cur);
    for (const nxt of adj.get(cur) ?? []) {
      const d = (inDegree.get(nxt) ?? 1) - 1;
      inDegree.set(nxt, d);
      if (d === 0) queue.push(nxt);
    }
  }
  if (topoOrder.length !== stepSet.size) {
    return { ok: false, error: "PlanCycleDetected", details: [...inDegree.entries()].filter(([, d]) => d > 0).map(([id]) => id) };
  }
  return { ok: true, topoOrder };
}

export interface InvalidationClosureResult {
  readonly mode: "selective_repair" | "broad_replan" | "hysteresis_blocked";
  readonly affectedStepIds: string[];
  readonly committedIrreversibleIds: string[];
  readonly cancellableEffectIds: string[];
}

/** Pure `O(V+E)` BFS transitive invalidation closure + commitment hysteresis classifier. */
export function computeInvalidationClosure(params: {
  steps: readonly PlanDagStepNode[];
  edges: readonly PlanDagEdge[];
  stepAssumptions: readonly PlanDagAssumptionLink[];
  falsifiedAssumptionId: string;
}): InvalidationClosureResult {
  const active = new Map<string, PlanDagStepNode>();
  for (const s of params.steps) if (s.status !== "superseded" && s.status !== "skipped") active.set(s.id, s);
  const adj = new Map<string, string[]>();
  for (const e of params.edges) {
    if (!active.has(e.fromStepId) || !active.has(e.toStepId)) continue;
    const list = adj.get(e.fromStepId) ?? [];
    list.push(e.toStepId);
    adj.set(e.fromStepId, list);
  }
  const visited = new Set<string>();
  const queue: string[] = [];
  for (const sa of params.stepAssumptions) {
    if (sa.assumptionId === params.falsifiedAssumptionId && active.has(sa.stepId) && !visited.has(sa.stepId)) {
      visited.add(sa.stepId);
      queue.push(sa.stepId);
    }
  }
  for (let head = 0; head < queue.length; head++) {
    for (const nxt of adj.get(queue[head]) ?? []) if (!visited.has(nxt)) { visited.add(nxt); queue.push(nxt); }
  }
  const affectedStepIds = [...visited];
  const committedIrreversibleIds = affectedStepIds.filter((id) => {
    const s = active.get(id)!;
    return s.status === "verified" && s.effectClass === "irreversible";
  });
  const cancellableEffectIds = affectedStepIds.map((id) => active.get(id)!.kernelEffectId).filter((x): x is string => Boolean(x));
  const mode: InvalidationClosureResult["mode"] =
    committedIrreversibleIds.length > 0 ? "hysteresis_blocked" : active.size > 0 && affectedStepIds.length / active.size <= 0.4 ? "selective_repair" : "broad_replan";
  return { mode, affectedStepIds, committedIrreversibleIds, cancellableEffectIds };
}
