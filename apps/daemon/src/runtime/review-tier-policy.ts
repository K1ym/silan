/**
 * Cost-of-Error Tiered Clean-Room Review Policy (`BE-W2-C`).
 *
 * Pure, domain-neutral policy engine deciding whether a deliverable only needs zero-cost
 * deterministic verification (`Tier 0`) or should escalate to existing `sealed_runs` /
 * `isolated_rubric_review` (`Tier 1` optional spot-check, `Tier 2` mandatory clean-room).
 *
 * Anti-pattern countermeasure: explicitly prevents "critique every turn" and blanket
 * 40% clean-room overhead on reversible everyday edits, read-only lookups, and normal Q&A.
 */
import type { S2TaintState } from "../../../../packages/contracts/src/index.ts";
import type { EffectClass } from "../../../../packages/kernel/src/index.ts";

export type CleanRoomReviewTier =
  | "deterministic_only"
  | "optional_spot_check"
  | "require_sealed_cleanroom";

export type CleanRoomReviewTriggerCode =
  | "irreversible_external_egress"
  | "public_publication"
  | "financial_or_quote_finalization"
  | "high_risk_decision_deliverable"
  | "batch_multi_target_edit"
  | "taint_superposition_high_impact"
  | "medium_reversible_rewrite"
  | "explicit_spot_check_requested"
  | "anomaly_signal_detected"
  | "low_cost_reversible_default";

export type DeliverableRiskKind =
  | "read_only_query"
  | "qa_reply"
  | "draft_tweak"
  | "structured_rewrite"
  | "batch_edit"
  | "external_send"
  | "public_publish"
  | "payment_or_budget"
  | "formal_quote_finalization"
  | "high_risk_decision";

export interface CleanRoomReviewTierInput {
  /** Domain-neutral deliverable / task classification. */
  readonly deliverableKind?: DeliverableRiskKind;
  /** Ring-0 effect class of the operation. */
  readonly effectClass?: EffectClass;
  /** Whether the operation sends data externally or publishes publicly. */
  readonly isExternalEgress?: boolean;
  readonly isPublicRelease?: boolean;
  /** Payment, budget commitment, or formal binding quote finalization. */
  readonly involvesFinancialOrQuoteCommitment?: boolean;
  /** High-consequence decision document / irreversible policy commitment. */
  readonly isHighRiskDecision?: boolean;
  /** Number of distinct files/notes/records modified in this operation. */
  readonly targetCount?: number;
  /** Whether the change is a structural multi-section rewrite (vs minor single-paragraph tweak). */
  readonly isStructuredRewrite?: boolean;
  /** Ring-1.5 2D orthogonal taint state (`space_private` x `external_untrusted`). */
  readonly taintState?: S2TaintState;
  /** Explicit human/caller spot-check request for Tier 1 reversible changes. */
  readonly explicitReviewRequested?: boolean;
  /** Deterministic anomaly signals (e.g. arithmetic mismatch, retry burst, low verification score). */
  readonly anomalySignals?: readonly string[];
}

export interface CleanRoomReviewTierDecision {
  readonly tierLevel: 0 | 1 | 2;
  readonly tier: CleanRoomReviewTier;
  /** True iff existing `sealed_runs` / `isolated_rubric_review` should execute. */
  readonly shouldTriggerSealedCleanRoom: boolean;
  /** Zero-cost deterministic checks always execute across all tiers. */
  readonly runDeterministicChecks: true;
  readonly reviewMechanism: "none" | "spot_check_if_requested" | "sealed_runs_or_isolated_rubric_review";
  readonly triggers: readonly CleanRoomReviewTriggerCode[];
  readonly rationale: string;
}

const READ_ONLY_KINDS = new Set<DeliverableRiskKind>(["read_only_query", "qa_reply"]);

/**
 * Evaluates the cost-of-error clean-room review tier:
 * - Tier 0 (`deterministic_only`): read-only queries, regular Q&A, single-paragraph reversible tweaks ->
 *   zero-cost deterministic checks only (`shouldTriggerSealedCleanRoom: false`).
 * - Tier 1 (`optional_spot_check`): moderate reversible changes (2 targets or structured rewrite) ->
 *   deterministic checks by default; triggers `sealed_runs` only when explicitly requested or on anomaly signals.
 * - Tier 2 (`require_sealed_cleanroom`): irreversible external send/public release, payment/budget/formal quote,
 *   batch edits (`>= 3` targets), high-risk decision deliverable, or high-impact output under superposed taint ->
 *   mandatory `sealed_runs` / `isolated_rubric_review` (`shouldTriggerSealedCleanRoom: true`).
 */
export function evaluateCleanRoomReviewTier(input: CleanRoomReviewTierInput): CleanRoomReviewTierDecision {
  const targetCount = Number.isFinite(input.targetCount) ? Math.max(0, Math.floor(input.targetCount!)) : 0;
  const kind = input.deliverableKind;
  const effectClass: EffectClass =
    input.effectClass ?? (kind && READ_ONLY_KINDS.has(kind) ? "pure_read" : "reversible");
  const isMutation =
    effectClass !== "pure_read" ||
    targetCount > 0 ||
    input.isStructuredRewrite === true ||
    (kind !== undefined && !READ_ONLY_KINDS.has(kind));

  const taintSuperposed = Boolean(
    input.taintState &&
      input.taintState.confidentiality === "space_private" &&
      input.taintState.integrity === "external_untrusted",
  );
  const anomalies = (input.anomalySignals ?? []).filter((s) => typeof s === "string" && s.trim().length > 0);
  const hasAnomalies = anomalies.length > 0;

  // === Tier 2: Mandatory clean-room (`require_sealed_cleanroom`) ===
  const tier2Triggers: CleanRoomReviewTriggerCode[] = [];
  if (effectClass === "irreversible" || input.isExternalEgress === true || kind === "external_send") {
    tier2Triggers.push("irreversible_external_egress");
  }
  if (input.isPublicRelease === true || kind === "public_publish") {
    tier2Triggers.push("public_publication");
  }
  if (
    input.involvesFinancialOrQuoteCommitment === true ||
    kind === "payment_or_budget" ||
    kind === "formal_quote_finalization"
  ) {
    tier2Triggers.push("financial_or_quote_finalization");
  }
  if (input.isHighRiskDecision === true || kind === "high_risk_decision") {
    tier2Triggers.push("high_risk_decision_deliverable");
  }
  if (targetCount >= 3) {
    tier2Triggers.push("batch_multi_target_edit");
  }
  if (taintSuperposed && isMutation) {
    tier2Triggers.push("taint_superposition_high_impact");
  }

  if (tier2Triggers.length > 0) {
    return {
      tierLevel: 2,
      tier: "require_sealed_cleanroom",
      shouldTriggerSealedCleanRoom: true,
      runDeterministicChecks: true,
      reviewMechanism: "sealed_runs_or_isolated_rubric_review",
      triggers: tier2Triggers,
      rationale: `High cost-of-error deliverable (${tier2Triggers.join(", ")}): requires sealed_runs / isolated_rubric_review.`,
    };
  }

  // === Tier 1: Moderate reversible impact (`optional_spot_check`) ===
  const isMediumReversible =
    targetCount === 2 ||
    input.isStructuredRewrite === true ||
    kind === "structured_rewrite" ||
    (kind === "batch_edit" && targetCount === 2);
  const hasExternalUntrustedMutation = input.taintState?.integrity === "external_untrusted" && isMutation;

  if (isMediumReversible || hasExternalUntrustedMutation || (hasAnomalies && isMutation)) {
    const tier1Triggers: CleanRoomReviewTriggerCode[] = [];
    if (isMediumReversible) tier1Triggers.push("medium_reversible_rewrite");
    if (input.explicitReviewRequested === true) tier1Triggers.push("explicit_spot_check_requested");
    if (hasAnomalies || hasExternalUntrustedMutation) tier1Triggers.push("anomaly_signal_detected");
    const shouldTrigger = input.explicitReviewRequested === true || hasAnomalies || hasExternalUntrustedMutation;
    return {
      tierLevel: 1,
      tier: "optional_spot_check",
      shouldTriggerSealedCleanRoom: shouldTrigger,
      runDeterministicChecks: true,
      reviewMechanism: shouldTrigger ? "sealed_runs_or_isolated_rubric_review" : "spot_check_if_requested",
      triggers: tier1Triggers,
      rationale: shouldTrigger
        ? `Moderate reversible change elevated for clean-room spot-check (${tier1Triggers.join(", ")}).`
        : "Moderate reversible change: deterministic checks active; clean-room spot-check skipped unless requested or anomalous.",
    };
  }

  // === Tier 0: Everyday low-cost reversible / read-only (`deterministic_only`) ===
  return {
    tierLevel: 0,
    tier: "deterministic_only",
    shouldTriggerSealedCleanRoom: false,
    runDeterministicChecks: true,
    reviewMechanism: "none",
    triggers: ["low_cost_reversible_default"],
    rationale: "Low-cost reversible or read-only operation: zero-cost deterministic checks only (no sealed clean-room overhead).",
  };
}

/** Convenience predicate for runtime / playbook integration windows. */
export function shouldRunIsolatedRubricReview(input: CleanRoomReviewTierInput): boolean {
  return evaluateCleanRoomReviewTier(input).shouldTriggerSealedCleanRoom;
}
