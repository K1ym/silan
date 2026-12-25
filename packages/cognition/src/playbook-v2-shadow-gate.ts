/**
 * CLS-RSI MVP-1 · Playbook V2 Two-Stage Shadow Regression Gate (`BE-W2-C`).
 * Stage ①: Ring-1.5 pure in-memory dry-run + paired Fixes/Breaks/NFR replay + 3-class overfit filter.
 * Stage ②: Single frozen Ring-1 `runShadowTap` audit record persistence (0 lines touched in `packages/vm`),
 * anchored to an active Ring-0 record in the same Space compartment for 0-byte Forget + ms collision guard.
 */
import {
  PlaybookTelemetryEventSchema,
  type PlaybookDefinitionV2,
  type PlaybookEvolutionProposal,
  type PlaybookPatchOp,
  type PlaybookRunV2,
  type PlaybookTelemetryEvent,
} from "../../contracts/src/index.ts";
import type { CapToken, Microkernel, PortSpec } from "../../kernel/src/index.ts";
import { runShadowTap, type ShadowTapResult, type TaintLevel } from "../../vm/src/index.ts";
import {
  computeSlicedPairedFlipMetrics,
  type EvalTemporalSlice,
  type PairedCaseComparison,
  type SlicedPairedFlipSummary,
} from "./eval-paired-nfr.ts";
import { applyPlaybookPatchOpsInMemory, type PlaybookPatchDryRunIssue } from "./playbook-v2-reflector.ts";

export const PLAYBOOK_SHADOW_AUDIT_PORT_ID = "port_playbook_shadow_audit";
const SERVER_TELEMETRY_ID_RX = /^telem_[a-f0-9]{16,64}$/;

const CANONICAL_HINT_TEXT_BY_CODE: Readonly<Record<string, string>> = {
  prefer_deterministic_precheck: "Prefer deterministic verification pre-check before drafting to minimize rework.",
  cache_intermediate_bundle: "Reuse verified intermediate extraction bundles when inputs remain unchanged.",
  split_heavy_verification: "Split heavy multi-source verification into isolated deterministic checks.",
  tighten_input_validation: "Validate required input slots before dispatching execution steps.",
  reuse_prior_verified_step: "Reuse prior verified step outputs across replanning boundaries.",
};

export type PlaybookOverfitViolationCategory =
  | "guardrail_degradation"
  | "negative_flip_regression"
  | "spurious_evidence_no_gain";

export interface PlaybookOverfitViolation {
  readonly category: PlaybookOverfitViolationCategory;
  readonly code: string;
  readonly message: string;
}

export interface PlaybookShadowStepConstraint {
  readonly stepIndex: number;
  readonly forbiddenBindings?: readonly string[];
  readonly requiredBindings?: readonly string[];
  readonly incompatibleHintCodes?: readonly string[];
}

export interface PlaybookShadowReplayCase {
  readonly caseId: string;
  readonly profile: string;
  readonly temporalSlice: EvalTemporalSlice | string;
  readonly frictionEvents?: readonly Pick<PlaybookTelemetryEvent, "stepIndex" | "frictionKind" | "humanActiveMs" | "interventionCount">[];
  readonly baselineHealthy?: boolean;
  readonly stepConstraints?: readonly PlaybookShadowStepConstraint[];
  readonly requiredPredicateIds?: readonly string[];
  readonly evaluate?: (playbook: PlaybookDefinitionV2) => boolean;
}

export interface PlaybookShadowProposalCandidate {
  readonly id?: string;
  readonly playbookId?: string;
  readonly baseVersion?: number;
  readonly evidenceTelemetryIds: readonly string[];
  readonly rationale?: string;
  readonly patchOps: readonly (PlaybookPatchOp | Record<string, unknown>)[];
  readonly contributorBotIds?: readonly string[];
}

export interface PlaybookShadowAuditContext {
  readonly kernel: Microkernel;
  readonly compartmentId: string;
  /** Must point to an Active Ring-0 record in `compartmentId` so `reuseDekFromRecordId` inherits 0-byte Forget. */
  readonly sourceRecordId: string;
  readonly shadowPortId?: string;
  readonly parentCap?: CapToken;
  readonly taint?: TaintLevel;
  readonly idleBudgetAvail?: number;
}

export interface PlaybookShadowGateReport {
  readonly passed: boolean;
  readonly evidenceLine: string;
  readonly pairedMetrics: SlicedPairedFlipSummary;
  readonly overfitViolations: readonly PlaybookOverfitViolation[];
  readonly dryRunIssues: readonly PlaybookPatchDryRunIssue[];
  readonly candidatePlaybook: PlaybookDefinitionV2 | null;
  readonly verifiedEvidenceTelemetryIds: readonly string[];
  readonly shadowAuditExecuted: boolean;
  readonly shadowRecordId: string | null;
  readonly shadowBlockedReason: string | null;
  readonly shadowTapCalls: number;
  readonly evaluatedAtMs: number;
}

const shadowTapQueueBySource = new Map<string, Promise<unknown>>();
const lastShadowTapMsBySource = new Map<string, number>();

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

function enqueueShadowTapBySource<T>(sourceRecordId: string, fn: () => Promise<T>): Promise<T> {
  const prev = shadowTapQueueBySource.get(sourceRecordId) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  const cleanup = () => {
    if (shadowTapQueueBySource.get(sourceRecordId) === tail) shadowTapQueueBySource.delete(sourceRecordId);
  };
  const tail = next.then(cleanup, cleanup);
  shadowTapQueueBySource.set(sourceRecordId, tail);
  return next;
}

/** Ensures a dedicated `externalEgress: false` local shadow audit port is registered on Ring-0 (fail-closed on egress ports). */
export function ensurePlaybookShadowAuditPort(
  kernel: Microkernel,
  portId = PLAYBOOK_SHADOW_AUDIT_PORT_ID,
): PortSpec {
  try {
    const existing = kernel.getPort(portId);
    if (existing.externalEgress) {
      throw new Error(`ShadowPortEgressDenied: port '${portId}' must have externalEgress=false`);
    }
    return existing;
  } catch (err) {
    if (!(err instanceof Error ? err.message : String(err)).includes("UnknownPort")) throw err;
  }
  const spec: PortSpec = {
    id: portId,
    kind: "deterministic",
    trusted: true,
    externalEgress: false,
    physicalCeiling: "pure_read",
    allowedProvenance: ["inferred"],
  };
  kernel.registerPort(spec);
  return spec;
}

function createDefaultShadowCap(kernel: Microkernel, compartmentId: string, spaceId: string): CapToken {
  const bootNow = kernel.clock.bootNowMs();
  return {
    id: `cap_pb_shadow_${spaceId}`,
    issuer: "ring1.5:playbook-shadow-gate",
    subject: "playbook-shadow-audit",
    compartment: compartmentId,
    allowedActions: [
      { right: "ReadTelemetry", target: `space:${spaceId}`, purpose: "shadow_eval", worldScope: "real" },
      { right: "ReadPlain", target: `space:${spaceId}`, purpose: "shadow_eval", worldScope: "real" },
    ],
    issuedEpoch: kernel.getAuthorityEpoch(),
    execExpiresBootMs: bootNow + 60_000,
    kekExpiresBootMs: bootNow + 60_000,
    worldScope: "real",
    maxDisclosureBits: 0,
  };
}

function matchesBaselinePlaybookRun(
  playbook: PlaybookDefinitionV2,
  run: PlaybookRunV2,
  allowedPlaybookIds?: ReadonlySet<string>,
): boolean {
  if (run.spaceId !== playbook.spaceId || run.compartmentId !== playbook.compartmentId) return false;
  if (run.playbookId === playbook.id) return true;
  return Boolean(allowedPlaybookIds && allowedPlaybookIds.has(run.playbookId));
}

function collectVerifiedTelemetryFromRuns(
  playbook: PlaybookDefinitionV2,
  runs: readonly PlaybookRunV2[],
  allowedPlaybookIds?: ReadonlySet<string>,
): Map<string, PlaybookTelemetryEvent> {
  const map = new Map<string, PlaybookTelemetryEvent>();
  for (const run of runs) {
    if (!matchesBaselinePlaybookRun(playbook, run, allowedPlaybookIds)) continue;
    for (const rawEv of run.telemetryEvents) {
      const parsed = PlaybookTelemetryEventSchema.safeParse(rawEv);
      if (parsed.success && !map.has(parsed.data.telemetryId)) {
        map.set(parsed.data.telemetryId, parsed.data);
      }
    }
  }
  return map;
}

function isStepMitigatedByCandidate(
  baseline: PlaybookDefinitionV2,
  candidate: PlaybookDefinitionV2,
  ev: Pick<PlaybookTelemetryEvent, "stepIndex" | "frictionKind">,
): boolean {
  const baseStep = baseline.steps[ev.stepIndex];
  const candStep = candidate.steps[ev.stepIndex];
  if (!baseStep || !candStep) return false;
  const tightened = baseStep.executorBinding !== "deterministic" && candStep.executorBinding === "deterministic";
  if (tightened && (baseStep.actionKind === "draft" || baseStep.actionKind === "external_effect")) return false;
  const addedHint = Boolean(candStep.replanHint && candStep.replanHint !== baseStep.replanHint);
  const addedPred = candidate.acceptancePredicates.length > baseline.acceptancePredicates.length;
  if (ev.frictionKind === "acceptance_failed" || ev.frictionKind === "step_failed" || ev.frictionKind === "timeout") {
    return tightened || addedHint || addedPred;
  }
  return tightened || addedHint;
}

function hasStructuralCapabilityRegression(
  baseline: PlaybookDefinitionV2,
  candidate: PlaybookDefinitionV2,
  replayCase: PlaybookShadowReplayCase,
): boolean {
  for (const basePred of baseline.acceptancePredicates) {
    const afterPred = candidate.acceptancePredicates.find((p) => p.id === basePred.id);
    if (!afterPred || (basePred.required && !afterPred.required)) return true;
    if (basePred.kind === "isolated_rubric_review" && afterPred.kind === "isolated_rubric_review" && afterPred.minPassScore < basePred.minPassScore) {
      return true;
    }
    if (
      basePred.kind === "deterministic_assertion" &&
      afterPred.kind === "deterministic_assertion" &&
      basePred.threshold !== undefined &&
      (afterPred.threshold === undefined || afterPred.threshold < basePred.threshold)
    ) {
      return true;
    }
  }
  for (const pid of replayCase.requiredPredicateIds ?? []) {
    const p = candidate.acceptancePredicates.find((x) => x.id === pid);
    if (!p || !p.required) return true;
  }
  for (let i = 0; i < baseline.steps.length; i += 1) {
    const b = baseline.steps[i]!;
    const c = candidate.steps[i];
    if (!c) return true;
    if (b.executorBinding === "deterministic" && c.executorBinding !== "deterministic") return true;
    if ((b.actionKind === "draft" || b.actionKind === "external_effect") && b.executorBinding !== "deterministic" && c.executorBinding === "deterministic") {
      return true;
    }
  }
  for (const sc of replayCase.stepConstraints ?? []) {
    const c = candidate.steps[sc.stepIndex];
    if (!c) return true;
    if (sc.forbiddenBindings?.includes(c.executorBinding)) return true;
    if (sc.requiredBindings && sc.requiredBindings.length > 0 && !sc.requiredBindings.includes(c.executorBinding)) return true;
    if (sc.incompatibleHintCodes && c.replanHint) {
      for (const badCode of sc.incompatibleHintCodes) {
        const badText = CANONICAL_HINT_TEXT_BY_CODE[badCode];
        if ((badText && c.replanHint === badText) || c.replanHint.includes(badCode)) return true;
      }
    }
  }
  return false;
}

function evaluateCasePair(
  baseline: PlaybookDefinitionV2,
  candidate: PlaybookDefinitionV2 | null,
  replayCase: PlaybookShadowReplayCase,
): PairedCaseComparison {
  if (replayCase.evaluate) {
    return {
      caseId: replayCase.caseId,
      baselinePassed: Boolean(replayCase.evaluate(baseline)),
      candidatePassed: candidate ? Boolean(replayCase.evaluate(candidate)) : false,
      profile: replayCase.profile,
      temporalSlice: replayCase.temporalSlice,
    };
  }
  const friction = replayCase.frictionEvents ?? [];
  if (replayCase.baselineHealthy === false || (friction.length > 0 && replayCase.baselineHealthy !== true)) {
    const candidatePassed =
      candidate !== null &&
      !hasStructuralCapabilityRegression(baseline, candidate, replayCase) &&
      friction.length > 0 &&
      friction.every((ev) => isStepMitigatedByCandidate(baseline, candidate, ev));
    return {
      caseId: replayCase.caseId,
      baselinePassed: false,
      candidatePassed,
      profile: replayCase.profile,
      temporalSlice: replayCase.temporalSlice,
    };
  }
  return {
    caseId: replayCase.caseId,
    baselinePassed: true,
    candidatePassed: candidate !== null && !hasStructuralCapabilityRegression(baseline, candidate, replayCase),
    profile: replayCase.profile,
    temporalSlice: replayCase.temporalSlice,
  };
}

/** Synthesizes deterministic paired replay cases from historical Playbook V2 runs. */
export function buildShadowReplayCasesFromRuns(
  playbook: PlaybookDefinitionV2,
  runs: readonly PlaybookRunV2[],
  allowedPlaybookIds?: ReadonlySet<string>,
): PlaybookShadowReplayCase[] {
  const matching = runs.filter((r) => matchesBaselinePlaybookRun(playbook, r, allowedPlaybookIds));
  const requiredPredicateIds = playbook.acceptancePredicates.filter((p) => p.required).map((p) => p.id);
  const cases: PlaybookShadowReplayCase[] = [];
  let hasHealthy = false;
  for (const run of matching) {
    const validEvents = run.telemetryEvents.filter((ev) => ev.stepIndex >= 0 && ev.stepIndex < playbook.steps.length);
    const hasFailed = run.status === "failed" || run.acceptanceResults.some((a) => !a.passed);
    if (validEvents.length > 0 || hasFailed) {
      cases.push({
        caseId: `run_friction_${run.id}`,
        profile: playbook.slug,
        temporalSlice: validEvents.some((e) => e.frictionKind === "human_pause")
          ? "single_period_exception"
          : "long_term_preference",
        frictionEvents: validEvents,
        baselineHealthy: false,
      });
    } else if (run.status === "completed") {
      hasHealthy = true;
      cases.push({
        caseId: `run_healthy_${run.id}`,
        profile: playbook.slug,
        temporalSlice: "long_term_preference",
        baselineHealthy: true,
        requiredPredicateIds,
      });
    }
  }
  if (!hasHealthy) {
    cases.push({
      caseId: `baseline_guardrail_${playbook.slug}_v${playbook.version}`,
      profile: "baseline_guardrail",
      temporalSlice: "long_term_preference",
      baselineHealthy: true,
      requiredPredicateIds,
    });
  }
  return cases;
}

function buildHumanReadableEvidenceLine(
  passed: boolean,
  pairedMetrics: SlicedPairedFlipSummary,
  violations: readonly PlaybookOverfitViolation[],
): string {
  const { overall } = pairedMetrics;
  if (passed) return `修复 ${overall.fixes} 项 / 0 退化（已通过影子回归）`;
  if (overall.breaks > 0) return `已拦截：发现 ${overall.breaks} 项负翻转退化（NFR=${overall.negativeFlipRate.toFixed(2)}）`;
  const guardrail = violations.find((v) => v.category === "guardrail_degradation");
  if (guardrail) return `已拦截：检测到降级/破坏护栏补丁（${guardrail.code}）`;
  return `已拦截：伪证据或无净收益（修复 ${overall.fixes} 项，${violations[0]?.code ?? "zero_fixes"}）`;
}

/** Compact JSON-safe report summary suitable for persisting in `playbook_proposal_shadow_gates`. */
export function summarizeShadowGateForStorage(report: PlaybookShadowGateReport): Record<string, unknown> {
  return {
    passed: report.passed,
    evidenceLine: report.evidenceLine,
    pairedMetrics: report.pairedMetrics,
    overfitViolations: report.overfitViolations,
    shadowRecordId: report.shadowRecordId,
    shadowAuditExecuted: report.shadowAuditExecuted,
    shadowBlockedReason: report.shadowBlockedReason,
  };
}

/**
 * Executes the CLS-RSI MVP-1 Two-Stage Playbook V2 Shadow Regression Gate:
 *   Stage ①: Pure in-memory patch dry-run + paired Fixes/Breaks/NFR replay + 3-class overfit filter.
 *   Stage ②: Single frozen Ring-1 `runShadowTap` audit record persistence (when `shadowAudit` is supplied).
 */
export async function evaluatePlaybookEvolutionShadowGate(params: {
  readonly baselinePlaybook: PlaybookDefinitionV2;
  readonly proposal: PlaybookEvolutionProposal | PlaybookShadowProposalCandidate;
  readonly runs: readonly PlaybookRunV2[];
  readonly allowedPlaybookIds?: ReadonlySet<string>;
  readonly regressionCases?: readonly PlaybookShadowReplayCase[];
  readonly shadowAudit?: PlaybookShadowAuditContext;
  readonly nowMs?: number;
}): Promise<PlaybookShadowGateReport> {
  const evaluatedAtMs = params.nowMs ?? Date.now();
  const violations: PlaybookOverfitViolation[] = [];

  // Stage ①-1: Verify server-minted `telem_*` evidence against real runs (Class 3), deduplicating IDs
  // so repeating a single telemetry ID cannot bypass single-point noise rejection.
  const rawEvidenceIds = Array.isArray(params.proposal.evidenceTelemetryIds) ? params.proposal.evidenceTelemetryIds : [];
  const formatValidIds = rawEvidenceIds.filter((id) => typeof id === "string" && SERVER_TELEMETRY_ID_RX.test(id));
  const uniqueValidIds = [...new Set(formatValidIds)];
  if (rawEvidenceIds.length === 0 || formatValidIds.length !== rawEvidenceIds.length) {
    violations.push({
      category: "spurious_evidence_no_gain",
      code: "invalid_telemetry_evidence_id",
      message: "Proposal lacks valid server-generated `telem_*` telemetry evidence IDs.",
    });
  }
  const telemetryIndex = collectVerifiedTelemetryFromRuns(
    params.baselinePlaybook,
    params.runs,
    params.allowedPlaybookIds,
  );
  const verifiedEvents: PlaybookTelemetryEvent[] = [];
  const verifiedEvidenceTelemetryIds: string[] = [];
  let missingCount = 0;
  for (const tid of uniqueValidIds) {
    const ev = telemetryIndex.get(tid);
    if (ev) {
      verifiedEvidenceTelemetryIds.push(tid);
      verifiedEvents.push(ev);
    } else {
      missingCount += 1;
    }
  }
  if (missingCount > 0 || verifiedEvidenceTelemetryIds.length === 0) {
    violations.push({
      category: "spurious_evidence_no_gain",
      code: "unverified_telemetry_evidence",
      message: `Proposal cites ${missingCount} telemetry ID(s) absent from real Space runs.`,
    });
  } else {
    const totalInterventions = verifiedEvents.reduce((acc, e) => acc + e.interventionCount, 0);
    const hasHardFailure = verifiedEvents.some((e) => e.frictionKind === "acceptance_failed" || e.frictionKind === "step_failed");
    if (verifiedEvents.length < 2 && totalInterventions < 2 && !hasHardFailure) {
      violations.push({
        category: "spurious_evidence_no_gain",
        code: "single_point_noise_evidence",
        message: "Evidence contains only a single incidental non-failure event (insufficient cross-case support).",
      });
    }
  }

  // Stage ①-2: Pure in-memory patch dry-run (Class 1 guardrail degradation)
  const dryRun = applyPlaybookPatchOpsInMemory(params.baselinePlaybook, params.proposal.patchOps, {
    nowMs: evaluatedAtMs,
    extraContributorBotIds: params.proposal.contributorBotIds,
  });
  if (!dryRun.ok || !dryRun.candidate) {
    for (const issue of dryRun.issues) {
      violations.push({ category: "guardrail_degradation", code: issue.code, message: issue.message });
    }
  }

  // Stage ①-3: Deterministic paired replay + Fixes/Breaks/NFR (Classes 2 & 3)
  const replayCases: PlaybookShadowReplayCase[] = [
    ...buildShadowReplayCasesFromRuns(params.baselinePlaybook, params.runs, params.allowedPlaybookIds),
    ...(params.regressionCases ?? []),
  ];
  const pairedMetrics = computeSlicedPairedFlipMetrics(
    replayCases.map((rc) => evaluateCasePair(params.baselinePlaybook, dryRun.candidate, rc)),
    { label: `Playbook ${params.baselinePlaybook.slug} v${params.baselinePlaybook.version}` },
  );
  if (pairedMetrics.overall.breaks > 0) {
    violations.push({
      category: "negative_flip_regression",
      code: "negative_flip_detected",
      message: `Candidate regressed ${pairedMetrics.overall.breaks} passing baseline case(s) (NFR=${pairedMetrics.overall.negativeFlipRate.toFixed(4)}): ${pairedMetrics.overall.brokenCaseIds.join(", ")}.`,
    });
  }
  if (pairedMetrics.overall.fixes === 0) {
    violations.push({
      category: "spurious_evidence_no_gain",
      code: "zero_fixes_no_net_gain",
      message: "Candidate patch fixed 0 failing cases across paired shadow replay.",
    });
  }
  for (const [sliceKey, sliceMetrics] of [
    ...Object.entries(pairedMetrics.byProfile).map(([k, v]) => [`profile:${k}`, v] as const),
    ...Object.entries(pairedMetrics.byTemporalSlice).map(([k, v]) => [`temporal:${k}`, v] as const),
  ]) {
    if (sliceMetrics.netGain < 0) {
      violations.push({
        category: "spurious_evidence_no_gain",
        code: "cross_slice_net_regression",
        message: `Slice '${sliceKey}' had negative net gain (${sliceMetrics.netGain}).`,
      });
    }
  }

  const passed = pairedMetrics.overall.breaks === 0 && pairedMetrics.overall.fixes > 0 && violations.length === 0;
  const evidenceLine = buildHumanReadableEvidenceLine(passed, pairedMetrics, violations);

  // Stage ②: Single frozen Ring-1 `runShadowTap` gate audit persistence
  let shadowAuditExecuted = false;
  let shadowRecordId: string | null = null;
  let shadowBlockedReason: string | null = null;
  let shadowTapCalls = 0;

  if (params.shadowAudit) {
    const audit = params.shadowAudit;
    const sourceState = audit.kernel.getHoldShredState(audit.sourceRecordId);
    if (sourceState !== "Active") {
      shadowBlockedReason = `SourceRecordNotActive:${audit.sourceRecordId}:${sourceState ?? "missing"}`;
    } else {
      const portId = audit.shadowPortId ?? PLAYBOOK_SHADOW_AUDIT_PORT_ID;
      let portSafe = true;
      try {
        ensurePlaybookShadowAuditPort(audit.kernel, portId);
      } catch (err) {
        portSafe = false;
        shadowBlockedReason = err instanceof Error ? err.message : String(err);
      }
      if (portSafe) {
        const parentCap = audit.parentCap ?? createDefaultShadowCap(audit.kernel, audit.compartmentId, params.baselinePlaybook.spaceId);
        const auditPayload = JSON.stringify({
          kind: "playbook_v2_shadow_gate_audit",
          playbookId: params.baselinePlaybook.id,
          slug: params.baselinePlaybook.slug,
          baseVersion: params.baselinePlaybook.version,
          proposalId: params.proposal.id ?? null,
          passed,
          evidenceLine,
          fixes: pairedMetrics.overall.fixes,
          breaks: pairedMetrics.overall.breaks,
          negativeFlipRate: pairedMetrics.overall.negativeFlipRate,
          netGain: pairedMetrics.overall.netGain,
          violationCodes: violations.map((v) => v.code),
          evaluatedAtMs,
        });
        const tapResult: ShadowTapResult = await enqueueShadowTapBySource(audit.sourceRecordId, async () => {
          let guardMs = Date.now();
          const lastMs = lastShadowTapMsBySource.get(audit.sourceRecordId) ?? 0;
          while (guardMs <= lastMs || audit.kernel.getHoldShredState(`shadow-${audit.sourceRecordId}-${guardMs}`) !== undefined) {
            await sleepMs(1);
            guardMs = Date.now();
          }
          lastShadowTapMsBySource.set(audit.sourceRecordId, guardMs);
          shadowTapCalls += 1;
          const res = await runShadowTap({
            kernel: audit.kernel,
            parentCap,
            shadowPortId: portId,
            sourceRecordId: audit.sourceRecordId,
            compartment: audit.compartmentId,
            taint: audit.taint ?? "L_secret",
            idleBudgetAvail: audit.idleBudgetAvail ?? 1,
            deriveText: async () => auditPayload,
          }).promise;
          lastShadowTapMsBySource.set(audit.sourceRecordId, Math.max(guardMs, Date.now()));
          return res;
        });
        shadowAuditExecuted = tapResult.executed;
        shadowRecordId = tapResult.shadowRecordId ?? null;
        shadowBlockedReason = tapResult.blockedReason ?? null;
      }
    }
  }

  return {
    passed,
    evidenceLine,
    pairedMetrics,
    overfitViolations: violations,
    dryRunIssues: dryRun.issues,
    candidatePlaybook: dryRun.candidate,
    verifiedEvidenceTelemetryIds,
    shadowAuditExecuted,
    shadowRecordId,
    shadowBlockedReason,
    shadowTapCalls,
    evaluatedAtMs,
  };
}
