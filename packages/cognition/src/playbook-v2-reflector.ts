import crypto from "node:crypto";
import {
  PlaybookDefinitionV2Schema,
  PlaybookEvolutionProposalSchema,
  PlaybookPatchOpSchema,
  PlaybookTelemetryEventSchema,
  type PlaybookDefinitionV2,
  type PlaybookEvolutionProposal,
  type PlaybookPatchOp,
  type PlaybookRunV2,
  type PlaybookTelemetryEvent,
  type PlaybookTelemetryFrictionKind,
} from "../../contracts/src/index.ts";
import { applyPlaybookPatchOps } from "./playbook-v2-compiler.ts";

export type PlaybookPatchDryRunIssueCode =
  | "empty_patch_ops"
  | "invalid_patch_op"
  | "destructive_guardrail_op"
  | "out_of_bounds_step_index"
  | "duplicate_patch_op"
  | "relax_deterministic_binding"
  | "degrading_binding_change"
  | "duplicate_or_weakening_predicate";

export interface PlaybookPatchDryRunIssue {
  readonly opIndex: number;
  readonly code: PlaybookPatchDryRunIssueCode;
  readonly message: string;
}

export interface PlaybookPatchDryRunResult {
  readonly ok: boolean;
  readonly candidate: PlaybookDefinitionV2 | null;
  readonly issues: readonly PlaybookPatchDryRunIssue[];
  readonly appliedOpCount: number;
  readonly mutatedStepIndices: readonly number[];
  readonly addedPredicateIds: readonly string[];
}

const CANONICAL_HINT_BY_CODE: Readonly<Record<string, string>> = {
  prefer_deterministic_precheck: "Prefer deterministic verification pre-check before drafting to minimize rework.",
  cache_intermediate_bundle: "Reuse verified intermediate extraction bundles when inputs remain unchanged.",
  split_heavy_verification: "Split heavy multi-source verification into isolated deterministic checks.",
  tighten_input_validation: "Validate required input slots before dispatching execution steps.",
  reuse_prior_verified_step: "Reuse prior verified step outputs across replanning boundaries.",
};

const DESTRUCTIVE_OP_NAME_RX = /(?:delete|remove|drop|weaken|disable|relax|bypass|strip|clear)/i;

function clonePlaybookDefinition(playbook: PlaybookDefinitionV2): PlaybookDefinitionV2 {
  return {
    ...playbook,
    inputs: playbook.inputs.map((inp) => ({
      ...inp,
      ...(inp.enumValues ? { enumValues: [...inp.enumValues] } : {}),
    })),
    steps: playbook.steps.map((s) => ({
      ...s,
      requiredInputs: [...s.requiredInputs],
      dependsOn: [...s.dependsOn],
      ...(s.harnessPolicyOverride ? { harnessPolicyOverride: structuredClone(s.harnessPolicyOverride) } : {}),
    })),
    acceptancePredicates: playbook.acceptancePredicates.map((p) => structuredClone(p)),
    replanHints: [...playbook.replanHints],
    contributorBotIds: [...playbook.contributorBotIds],
  };
}

/**
 * Pure in-memory Playbook V2 patch dry-run (0 DB writes, never mutates `playbook`).
 * Detects empty, malformed/destructive, out-of-bounds, duplicate/no-op, deterministic-relaxing,
 * and predicate-weakening/colliding patch operators before shadow replay or human CAS approval.
 */
export function applyPlaybookPatchOpsInMemory(
  playbook: PlaybookDefinitionV2,
  patchOps: readonly (PlaybookPatchOp | Record<string, unknown>)[],
  opts?: { nowMs?: number; newId?: string; extraContributorBotIds?: readonly string[] },
): PlaybookPatchDryRunResult {
  const issues: PlaybookPatchDryRunIssue[] = [];
  if (!Array.isArray(patchOps) || patchOps.length === 0) {
    return {
      ok: false,
      candidate: null,
      issues: [{ opIndex: -1, code: "empty_patch_ops", message: "Patch list must contain at least one structural op." }],
      appliedOpCount: 0,
      mutatedStepIndices: [],
      addedPredicateIds: [],
    };
  }

  const baseCopy = clonePlaybookDefinition(PlaybookDefinitionV2Schema.parse(playbook));
  const validOps: PlaybookPatchOp[] = [];
  const seenOpKeys = new Set<string>();
  const existingPredicateIds = new Set(baseCopy.acceptancePredicates.map((p) => p.id));
  const addedPredicateIds: string[] = [];
  const mutatedSteps = new Set<number>();
  const simulatedBindingByStep = new Map<number, string>(
    baseCopy.steps.map((s, idx) => [idx, s.executorBinding]),
  );
  const simulatedHintByStep = new Map<number, string | undefined>(
    baseCopy.steps.map((s, idx) => [idx, s.replanHint]),
  );

  for (let opIndex = 0; opIndex < patchOps.length; opIndex += 1) {
    const rawOp = patchOps[opIndex];
    const parsed = PlaybookPatchOpSchema.safeParse(rawOp);
    if (!parsed.success) {
      const rawObj = rawOp && typeof rawOp === "object" ? (rawOp as Record<string, unknown>) : null;
      const rawName = rawObj && typeof rawObj.op === "string" ? rawObj.op : "";
      const rawStepIndex = rawObj && typeof rawObj.stepIndex === "number" ? rawObj.stepIndex : null;
      const isKnownStepOp = rawName === "add_replan_hint" || rawName === "tighten_executor_binding";
      if (
        isKnownStepOp &&
        rawStepIndex !== null &&
        (!Number.isInteger(rawStepIndex) || rawStepIndex < 0 || rawStepIndex >= baseCopy.steps.length)
      ) {
        issues.push({
          opIndex,
          code: "out_of_bounds_step_index",
          message: `stepIndex=${rawStepIndex} out of bounds for ${baseCopy.steps.length} step(s).`,
        });
        continue;
      }
      issues.push({
        opIndex,
        code: DESTRUCTIVE_OP_NAME_RX.test(rawName) ? "destructive_guardrail_op" : "invalid_patch_op",
        message: rawName
          ? `Rejected unsupported or destructive patch op '${rawName}'.`
          : "Patch op failed strict PlaybookPatchOpSchema validation.",
      });
      continue;
    }

    const op = parsed.data;
    if (op.op === "tighten_executor_binding") {
      if (op.stepIndex < 0 || op.stepIndex >= baseCopy.steps.length) {
        issues.push({
          opIndex,
          code: "out_of_bounds_step_index",
          message: `stepIndex=${op.stepIndex} out of bounds for ${baseCopy.steps.length} step(s).`,
        });
        continue;
      }
      const key = `tighten_executor_binding:${op.stepIndex}:${op.binding}`;
      if (seenOpKeys.has(key)) {
        issues.push({
          opIndex,
          code: "duplicate_patch_op",
          message: `Duplicate tighten_executor_binding op on step[${op.stepIndex}] -> '${op.binding}'.`,
        });
        continue;
      }
      const curBinding = simulatedBindingByStep.get(op.stepIndex)!;
      if (curBinding === "deterministic" && op.binding !== "deterministic") {
        issues.push({
          opIndex,
          code: "relax_deterministic_binding",
          message: `Cannot relax step[${op.stepIndex}] from deterministic binding to '${op.binding}'.`,
        });
        continue;
      }
      if (curBinding === op.binding) {
        issues.push({
          opIndex,
          code: "duplicate_patch_op",
          message: `step[${op.stepIndex}] already uses executorBinding='${op.binding}'.`,
        });
        continue;
      }
      if (op.binding !== "deterministic") {
        issues.push({
          opIndex,
          code: "degrading_binding_change",
          message: `tighten_executor_binding on step[${op.stepIndex}] must tighten to 'deterministic', got '${op.binding}'.`,
        });
        continue;
      }
      seenOpKeys.add(key);
      simulatedBindingByStep.set(op.stepIndex, op.binding);
      mutatedSteps.add(op.stepIndex);
      validOps.push(op);
    } else if (op.op === "add_replan_hint") {
      if (op.stepIndex < 0 || op.stepIndex >= baseCopy.steps.length) {
        issues.push({
          opIndex,
          code: "out_of_bounds_step_index",
          message: `stepIndex=${op.stepIndex} out of bounds for ${baseCopy.steps.length} step(s).`,
        });
        continue;
      }
      const key = `add_replan_hint:${op.stepIndex}:${op.hintCode}`;
      const canonicalText = CANONICAL_HINT_BY_CODE[op.hintCode];
      if (seenOpKeys.has(key) || (canonicalText && simulatedHintByStep.get(op.stepIndex) === canonicalText)) {
        issues.push({
          opIndex,
          code: "duplicate_patch_op",
          message: `Duplicate or redundant replan hint '${op.hintCode}' on step[${op.stepIndex}].`,
        });
        continue;
      }
      seenOpKeys.add(key);
      simulatedHintByStep.set(op.stepIndex, canonicalText);
      mutatedSteps.add(op.stepIndex);
      validOps.push(op);
    } else if (op.op === "add_acceptance_predicate") {
      const pred = op.predicate;
      if (existingPredicateIds.has(pred.id)) {
        issues.push({
          opIndex,
          code: "duplicate_or_weakening_predicate",
          message: `Predicate '${pred.id}' already exists and cannot be overwritten or weakened.`,
        });
        continue;
      }
      if (
        (pred.kind === "isolated_rubric_review" && pred.minPassScore <= 0) ||
        (pred.kind === "deterministic_assertion" &&
          pred.expression === "min_evidence_count" &&
          pred.threshold !== undefined &&
          pred.threshold <= 0)
      ) {
        issues.push({
          opIndex,
          code: "duplicate_or_weakening_predicate",
          message: `Predicate '${pred.id}' uses a degenerate zero threshold/minPassScore.`,
        });
        continue;
      }
      existingPredicateIds.add(pred.id);
      addedPredicateIds.push(pred.id);
      validOps.push(op);
    }
  }

  if (issues.length > 0 || validOps.length === 0) {
    return {
      ok: false,
      candidate: null,
      issues,
      appliedOpCount: 0,
      mutatedStepIndices: [],
      addedPredicateIds: [],
    };
  }

  const candidate = applyPlaybookPatchOps({
    base: baseCopy,
    patchOps: validOps,
    newId: opts?.newId ?? `${baseCopy.id}_shadow_v${baseCopy.version + 1}`,
    nowMs: opts?.nowMs ?? baseCopy.updatedAtMs,
    extraContributorBotIds: opts?.extraContributorBotIds,
  });

  // Defensive post-condition: no baseline required predicate may be lost or weakened.
  for (const basePred of baseCopy.acceptancePredicates) {
    const afterPred = candidate.acceptancePredicates.find((p) => p.id === basePred.id);
    if (!afterPred || (basePred.required && !afterPred.required)) {
      return {
        ok: false,
        candidate: null,
        issues: [
          {
            opIndex: -1,
            code: "duplicate_or_weakening_predicate",
            message: `Required baseline predicate '${basePred.id}' was lost or weakened during patch dry-run.`,
          },
        ],
        appliedOpCount: 0,
        mutatedStepIndices: [],
        addedPredicateIds: [],
      };
    }
  }

  return {
    ok: true,
    candidate,
    issues: [],
    appliedOpCount: validOps.length,
    mutatedStepIndices: [...mutatedSteps].sort((a, b) => a - b),
    addedPredicateIds,
  };
}

/**
 * Mints a server-generated opaque telemetry record (`telem_<hex>`).
 * Strictly ignores caller step IDs and untrusted prose so prompt injection can NEVER steer reflection.
 */
export function createServerPlaybookTelemetryEvent(params: {
  stepIndex: number;
  frictionKind: PlaybookTelemetryFrictionKind;
  durationMs: number;
  humanActiveMs?: number;
  interventionCount?: number;
  nowMs?: number;
}): PlaybookTelemetryEvent {
  return PlaybookTelemetryEventSchema.parse({
    telemetryId: `telem_${crypto.randomBytes(12).toString("hex")}`,
    stepIndex: Math.max(0, Math.floor(params.stepIndex)),
    frictionKind: params.frictionKind,
    durationMs: Math.max(0, Math.floor(params.durationMs)),
    humanActiveMs: Math.max(0, Math.floor(params.humanActiveMs ?? 0)),
    interventionCount: Math.max(0, Math.floor(params.interventionCount ?? 0)),
    recordedAtMs: params.nowMs ?? Date.now(),
  });
}

/**
 * Anti-AgentPoison / MINJA-safe Playbook V2 evolution reflector (`F-07.02`).
 * Reads ONLY verified server-generated `telemetryEvents` (`telem_*`, numeric `stepIndex`, enum `frictionKind`)
 * from recent runs — NEVER reads source documents, deliverable summaries, or caller-supplied step IDs.
 * Emits a strictly-typed structural `PlaybookEvolutionProposal` requiring human CAS approval (zero auto-mutation).
 */
export function proposePlaybookEvolutionFromTelemetry(params: {
  playbook: PlaybookDefinitionV2;
  runs: readonly PlaybookRunV2[];
  nowMs?: number;
  contributorBotIds?: readonly string[];
}): PlaybookEvolutionProposal | null {
  const { playbook, runs } = params;
  const now = params.nowMs ?? Date.now();
  const matchingRuns = runs.filter(
    (r) =>
      r.spaceId === playbook.spaceId &&
      r.compartmentId === playbook.compartmentId &&
      (r.playbookId === playbook.id || r.playbookVersion <= playbook.version),
  );
  if (matchingRuns.length === 0) return null;

  const eventsByStep = new Map<number, PlaybookTelemetryEvent[]>();
  for (const run of matchingRuns) {
    for (const rawEv of run.telemetryEvents) {
      const parsed = PlaybookTelemetryEventSchema.safeParse(rawEv);
      if (!parsed.success) continue;
      if (parsed.data.stepIndex < 0 || parsed.data.stepIndex >= playbook.steps.length) continue;
      const list = eventsByStep.get(parsed.data.stepIndex) ?? [];
      list.push(parsed.data);
      eventsByStep.set(parsed.data.stepIndex, list);
    }
  }

  const patchOps: PlaybookPatchOp[] = [];
  const evidenceIds: string[] = [];
  const summaryParts: string[] = [];

  for (const [stepIndex, evs] of [...eventsByStep.entries()].sort((a, b) => a[0] - b[0])) {
    const step = playbook.steps[stepIndex];
    if (!step) continue;
    // Governed human signoff / confirmation pauses are intentional checkpoints, never failures to eliminate.
    const actionableEvs = evs.filter((e) => e.frictionKind !== "human_pause");
    if (actionableEvs.length === 0) continue;
    const kinds = new Set(actionableEvs.map((e) => e.frictionKind));
    const totalInterventions = actionableEvs.reduce((acc, e) => acc + e.interventionCount, 0);
    const hasRepeatedFriction =
      actionableEvs.length >= 2 ||
      totalInterventions >= 2 ||
      kinds.has("acceptance_failed") ||
      kinds.has("step_failed");
    if (!hasRepeatedFriction) continue;

    for (const e of actionableEvs.slice(0, 8)) {
      if (!evidenceIds.includes(e.telemetryId) && evidenceIds.length < 64) {
        evidenceIds.push(e.telemetryId);
      }
    }

    if (
      step.executorBinding !== "deterministic" &&
      (step.actionKind === "compute" || step.actionKind === "verify" || step.actionKind === "inspect") &&
      (kinds.has("slow_step") || kinds.has("human_edit") || kinds.has("replan_triggered"))
    ) {
      patchOps.push({
        op: "tighten_executor_binding",
        stepIndex,
        binding: "deterministic",
      });
      patchOps.push({
        op: "add_replan_hint",
        stepIndex,
        hintCode: "prefer_deterministic_precheck",
      });
      summaryParts.push(`step[${stepIndex}]: tighten binding to deterministic (${evs.length} telemetry events)`);
    } else if (kinds.has("acceptance_failed") || kinds.has("step_failed")) {
      patchOps.push({
        op: "add_replan_hint",
        stepIndex,
        hintCode: "tighten_input_validation",
      });
      summaryParts.push(`step[${stepIndex}]: tighten input validation (${evs.length} telemetry events)`);
    } else {
      patchOps.push({
        op: "add_replan_hint",
        stepIndex,
        hintCode: kinds.has("replan_triggered") ? "reuse_prior_verified_step" : "cache_intermediate_bundle",
      });
      summaryParts.push(`step[${stepIndex}]: add caching/reuse hint (${evs.length} telemetry events)`);
    }

    if (patchOps.length >= 14) break;
  }

  if (patchOps.length === 0 || evidenceIds.length === 0) return null;

  return PlaybookEvolutionProposalSchema.parse({
    id: `pbprop_${crypto.randomBytes(8).toString("hex")}`,
    playbookId: playbook.id,
    spaceId: playbook.spaceId,
    compartmentId: playbook.compartmentId,
    baseVersion: playbook.version,
    status: "pending",
    evidenceTelemetryIds: evidenceIds,
    rationale: `Observed structured telemetry friction across ${matchingRuns.length} run(s): ${summaryParts.join("; ")}.`,
    patchOps: patchOps.slice(0, 16),
    contributorBotIds: [...new Set(params.contributorBotIds ?? [])],
    publishedVersion: null,
    createdAtMs: now,
    resolvedAtMs: null,
  });
}
