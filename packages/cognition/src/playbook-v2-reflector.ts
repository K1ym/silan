import crypto from "node:crypto";
import {
  PlaybookEvolutionProposalSchema,
  PlaybookTelemetryEventSchema,
  type PlaybookDefinitionV2,
  type PlaybookEvolutionProposal,
  type PlaybookPatchOp,
  type PlaybookRunV2,
  type PlaybookTelemetryEvent,
  type PlaybookTelemetryFrictionKind,
} from "../../contracts/src/index.ts";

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
    const kinds = new Set(evs.map((e) => e.frictionKind));
    const totalInterventions = evs.reduce((acc, e) => acc + e.interventionCount, 0);
    const hasRepeatedFriction = evs.length >= 2 || totalInterventions >= 2 || kinds.has("acceptance_failed") || kinds.has("step_failed");
    if (!hasRepeatedFriction) continue;

    for (const e of evs.slice(0, 8)) {
      if (!evidenceIds.includes(e.telemetryId) && evidenceIds.length < 64) {
        evidenceIds.push(e.telemetryId);
      }
    }

    if (
      step.executorBinding !== "deterministic" &&
      (step.actionKind === "compute" || step.actionKind === "verify" || step.actionKind === "inspect") &&
      (kinds.has("slow_step") || kinds.has("human_edit") || kinds.has("human_pause") || kinds.has("replan_triggered"))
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
