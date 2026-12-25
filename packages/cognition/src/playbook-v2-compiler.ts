import {
  CreatePlanRunInputSchema,
  PlaybookDefinitionV2Schema,
  PlaybookSourceBundleSchema,
  type CreatePlanRunInput,
  type PlaybookDefinition,
  type PlaybookDefinitionV2,
  type PlaybookInputSlot,
  type PlaybookPatchOp,
  type PlaybookStepV2,
} from "../../contracts/src/index.ts";

const CANONICAL_REPLAN_HINTS: Readonly<Record<string, string>> = {
  prefer_deterministic_precheck: "Prefer deterministic verification pre-check before drafting to minimize rework.",
  cache_intermediate_bundle: "Reuse verified intermediate extraction bundles when inputs remain unchanged.",
  split_heavy_verification: "Split heavy multi-source verification into isolated deterministic checks.",
  tighten_input_validation: "Validate required input slots before dispatching execution steps.",
  reuse_prior_verified_step: "Reuse prior verified step outputs across replanning boundaries.",
};

function mapV1StepKindToAction(kind: string): PlaybookStepV2["actionKind"] {
  switch (kind) {
    case "ingest":
    case "extract":
      return "inspect";
    case "verify":
      return "verify";
    case "flag":
      return "compute";
    case "draft":
    default:
      return "draft";
  }
}

/**
 * Faithfully upcasts a V1 `PlaybookDefinition` (including built-in `deep-read-recalc-v1`) into
 * `PlaybookDefinitionV2` with `source_bundle`, `table_rules`, `number`, 5 ordered steps, and
 * 4 verifiable `deterministic_assertion` acceptance predicates.
 */
export function upcastPlaybookV1ToV2(
  v1: PlaybookDefinition,
  params: { spaceId: string; compartmentId: string; nowMs?: number; id?: string },
): PlaybookDefinitionV2 {
  const now = params.nowMs ?? Date.now();
  const inputs: PlaybookInputSlot[] = v1.inputs.map((inp) => {
    const slotType: PlaybookInputSlot["slotType"] =
      inp.name === "sources"
        ? "source_bundle"
        : inp.name === "recalcRules"
          ? "table_rules"
          : inp.name === "toleranceAbs" || inp.name === "toleranceRel"
            ? "number"
            : "string";
    return {
      name: inp.name,
      slotType,
      description: inp.description,
      required: inp.required,
    };
  });

  const steps: PlaybookStepV2[] = v1.steps.map((s, idx) => ({
    id: s.id,
    title: s.title,
    description: s.description,
    actionKind: mapV1StepKindToAction(s.kind),
    effectClass: "pure_read",
    executorBinding: "deterministic",
    botId: null,
    requiredInputs: [...s.requiredInputs],
    dependsOn: idx > 0 ? [v1.steps[idx - 1]!.id] : [],
    ...(s.replanHint ? { replanHint: s.replanHint } : {}),
  }));

  const acceptancePredicates = v1.acceptanceChecklist.map((acc, idx) => ({
    id: acc.id,
    kind: "deterministic_assertion" as const,
    label: acc.label,
    required: acc.required,
    expression:
      idx === 0
        ? ("min_evidence_count" as const)
        : idx === 1
          ? ("non_empty_output" as const)
          : idx === 2
            ? ("numeric_tolerance_pass" as const)
            : ("all_steps_verified" as const),
    ...(idx === 0 ? { threshold: 1 } : {}),
  }));

  return PlaybookDefinitionV2Schema.parse({
    id: params.id ?? `pbv2_${v1.id}`,
    spaceId: params.spaceId,
    compartmentId: params.compartmentId,
    slug: v1.id.toLowerCase().replace(/[^a-z0-9._-]+/g, "-"),
    version: 1,
    status: "published",
    name: v1.name,
    description: v1.description,
    inputs,
    steps,
    acceptancePredicates,
    replanHints: [...v1.replanHints],
    contributorBotIds: [],
    createdAtMs: now,
    updatedAtMs: now,
  });
}

export function validatePlaybookV2Inputs(
  playbook: PlaybookDefinitionV2,
  inputs: Record<string, unknown>,
): { ok: true } | { ok: false; error: string } {
  for (const slot of playbook.inputs) {
    const val = inputs[slot.name];
    if (val === undefined || val === null) {
      if (slot.required && slot.defaultValue === undefined) {
        return { ok: false, error: `MissingPlaybookInput: required input '${slot.name}' (${slot.slotType}) is missing` };
      }
      continue;
    }
    if (slot.slotType === "source_bundle") {
      const parsed = PlaybookSourceBundleSchema.safeParse(val);
      if (!parsed.success) {
        return { ok: false, error: `InvalidSourceBundle: '${slot.name}' failed schema validation` };
      }
      const total = parsed.data.inlineSources.length + parsed.data.noteIds.length + parsed.data.filePaths.length;
      if (slot.required && total === 0) {
        return { ok: false, error: `EmptySourceBundle: '${slot.name}' must provide inlineSources, noteIds, or filePaths` };
      }
    } else if (slot.slotType === "number" && (typeof val !== "number" || !Number.isFinite(val))) {
      return { ok: false, error: `InvalidPlaybookInput: '${slot.name}' must be a finite number` };
    } else if (slot.slotType === "boolean" && typeof val !== "boolean") {
      return { ok: false, error: `InvalidPlaybookInput: '${slot.name}' must be a boolean` };
    } else if (slot.slotType === "enum" && slot.enumValues && (!String(val) || !slot.enumValues.includes(String(val)))) {
      return { ok: false, error: `InvalidPlaybookInput: '${slot.name}' must be one of [${slot.enumValues.join(", ")}]` };
    }
  }
  return { ok: true };
}

/**
 * Compiles a `PlaybookDefinitionV2` 1:1 into a `PlanStore` `CreatePlanRunInput` DAG,
 * propagating every step's `executorBinding`, `actionKind`, `effectClass`, `botId`, and causal edges.
 */
export function compilePlaybookV2ToPlanInput(
  playbook: PlaybookDefinitionV2,
  opts: { goalOverride?: string; mandateIds?: readonly string[]; deliberationIds?: readonly string[] } = {},
): CreatePlanRunInput {
  const stepIds = new Set(playbook.steps.map((s) => s.id));
  const assumptions = playbook.inputs.map((slot, idx) => ({
    id: `asm_slot_${idx + 1}`,
    statement: `Input slot '${slot.name}' (${slot.slotType}) satisfies Playbook '${playbook.slug}' v${playbook.version}.`,
    provenance: "declared" as const,
  }));
  const slotAssumptionByName = new Map(playbook.inputs.map((slot, idx) => [slot.name, `asm_slot_${idx + 1}`]));

  const steps = playbook.steps.map((s) => ({
    id: s.id,
    title: s.title,
    actionKind: s.actionKind,
    effectClass: s.effectClass,
    executorBinding: s.executorBinding,
    ...(s.botId ? { botId: s.botId } : {}),
    assumptionIds: s.requiredInputs
      .map((name) => slotAssumptionByName.get(name))
      .filter((id): id is string => Boolean(id)),
  }));

  const edges: Array<{ fromStepId: string; toStepId: string; edgeKind: "causal" }> = [];
  for (const s of playbook.steps) {
    for (const dep of s.dependsOn) {
      if (stepIds.has(dep) && dep !== s.id) {
        edges.push({ fromStepId: dep, toStepId: s.id, edgeKind: "causal" });
      }
    }
  }

  return CreatePlanRunInputSchema.parse({
    goal: opts.goalOverride ?? `Playbook ${playbook.slug} v${playbook.version}: ${playbook.name}`,
    maxReplans: 5,
    mandateIds: [...(opts.mandateIds ?? [])],
    deliberationIds: [...(opts.deliberationIds ?? [])],
    assumptions,
    steps,
    edges,
  });
}

/**
 * Deterministically applies typed structural `PlaybookPatchOp[]` to produce immutable version `vN+1`.
 * Strictly zero free-form untrusted strings are copied into instructions or replan hints.
 */
export function applyPlaybookPatchOps(params: {
  base: PlaybookDefinitionV2;
  patchOps: readonly PlaybookPatchOp[];
  newId: string;
  nowMs: number;
  extraContributorBotIds?: readonly string[];
  nextVersion?: number;
}): PlaybookDefinitionV2 {
  const steps = params.base.steps.map((s) => ({ ...s, requiredInputs: [...s.requiredInputs], dependsOn: [...s.dependsOn] }));
  const predicates = params.base.acceptancePredicates.map((p) => ({ ...p }));
  const replanHints = [...params.base.replanHints];

  for (const op of params.patchOps) {
    if (op.op === "add_replan_hint") {
      const hintText = CANONICAL_REPLAN_HINTS[op.hintCode];
      if (hintText && !replanHints.includes(hintText)) replanHints.push(hintText);
      const target = steps[op.stepIndex];
      if (target && hintText) target.replanHint = hintText;
    } else if (op.op === "tighten_executor_binding") {
      const target = steps[op.stepIndex];
      if (target) target.executorBinding = op.binding;
    } else if (op.op === "add_acceptance_predicate") {
      if (!predicates.some((p) => p.id === op.predicate.id)) {
        predicates.push(op.predicate);
      }
    }
  }

  const stepBotIds = steps.map((s) => s.botId).filter((b): b is string => Boolean(b));
  const contributors = [...new Set([...params.base.contributorBotIds, ...stepBotIds, ...(params.extraContributorBotIds ?? [])])];
  return PlaybookDefinitionV2Schema.parse({
    ...params.base,
    id: params.newId,
    version: params.nextVersion ?? params.base.version + 1,
    status: "published",
    steps,
    acceptancePredicates: predicates,
    replanHints: replanHints.slice(0, 24),
    contributorBotIds: contributors,
    createdAtMs: params.nowMs,
    updatedAtMs: params.nowMs,
  });
}
