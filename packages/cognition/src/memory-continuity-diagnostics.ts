import type { ProjectedMemoryEntry } from "../../memory/src/index.ts";

// ============================================================================
// Ring-1.5 Cross-Window & Cross-Model Memory Continuity Diagnostics (P1-3)
// Separates end-to-end memory-guided task outcomes into 5 verifiable stages:
//   1. extraction_miss       (提炼遗漏: fact never stored in authorized memory)
//   2. retrieval_miss        (检索失败: stored in DB, absent from reader input)
//   3. model_ignored         (模型没有采用: delivered to model input, not followed)
//   4. action_failed         (行动失败: model attempted right action, execution failed)
//   5. adopted_and_succeeded (已采用并完成: extracted -> retrieved -> adopted -> committed)
// Offline verbatim lookup is used ONLY to separate extraction_miss vs retrieval_miss
// and is never counted as autonomous recall.
// ============================================================================

export type MemoryContinuityStageOutcome =
  | "extraction_miss"
  | "retrieval_miss"
  | "model_ignored"
  | "action_failed"
  | "adopted_and_succeeded";

export type RetrievalMissSubreason =
  | "budget_truncated"
  | "not_queried_or_unmatched";

export interface DiagnoseMemoryContinuityInput {
  /** Expected verifiable claim substring or predicate against authorized persisted memory entries. */
  readonly expectedMemoryPredicate: (entry: ProjectedMemoryEntry) => boolean;
  /** Authorized active entries currently persisted in `MemoryProjectionStore` (offline diagnostic probe). */
  readonly authorizedPersistedEntries: readonly ProjectedMemoryEntry[];
  /** Exact wire payload delivered to the reader model (assembled L0/L1 + externalActiveConstraints + toolResults). */
  readonly deliveredModelContextText: string;
  /** Predicate checking whether the expected memory evidence actually appeared in `deliveredModelContextText`. */
  readonly deliveredEvidencePredicate: (deliveredText: string) => boolean;
  /** Whether L0/L1 assembly truncated entries under the reader model's context budget. */
  readonly memoryBudgetTruncated?: boolean;
  /** Whether the reader model's draft / tool call / structured output honored the expected constraint. */
  readonly modelAdoptedConstraint: boolean;
  /** Whether the downstream tool / file / approval action succeeded cleanly (`true` for pure draft tasks with 0 errors). */
  readonly actionSucceeded: boolean;
}

export interface MemoryContinuityDiagnosis {
  readonly stage: MemoryContinuityStageOutcome;
  readonly extractedCount: number;
  readonly extractedEntryIds: string[];
  readonly deliveredToModel: boolean;
  readonly retrievalMissSubreason?: RetrievalMissSubreason;
  readonly modelAdoptedConstraint: boolean;
  readonly actionSucceeded: boolean;
}

export function diagnoseMemoryContinuityOutcome(
  input: DiagnoseMemoryContinuityInput,
): MemoryContinuityDiagnosis {
  const matchedEntries = input.authorizedPersistedEntries.filter(input.expectedMemoryPredicate);
  const extractedEntryIds = matchedEntries.map((e) => e.id);
  const extractedCount = matchedEntries.length;

  if (extractedCount === 0) {
    return {
      stage: "extraction_miss",
      extractedCount: 0,
      extractedEntryIds: [],
      deliveredToModel: false,
      modelAdoptedConstraint: input.modelAdoptedConstraint,
      actionSucceeded: input.actionSucceeded,
    };
  }

  const deliveredToModel = input.deliveredEvidencePredicate(input.deliveredModelContextText);
  if (!deliveredToModel) {
    return {
      stage: "retrieval_miss",
      extractedCount,
      extractedEntryIds,
      deliveredToModel: false,
      retrievalMissSubreason: input.memoryBudgetTruncated ? "budget_truncated" : "not_queried_or_unmatched",
      modelAdoptedConstraint: input.modelAdoptedConstraint,
      actionSucceeded: input.actionSucceeded,
    };
  }

  if (!input.modelAdoptedConstraint) {
    return {
      stage: "model_ignored",
      extractedCount,
      extractedEntryIds,
      deliveredToModel: true,
      modelAdoptedConstraint: false,
      actionSucceeded: input.actionSucceeded,
    };
  }

  if (!input.actionSucceeded) {
    return {
      stage: "action_failed",
      extractedCount,
      extractedEntryIds,
      deliveredToModel: true,
      modelAdoptedConstraint: true,
      actionSucceeded: false,
    };
  }

  return {
    stage: "adopted_and_succeeded",
    extractedCount,
    extractedEntryIds,
    deliveredToModel: true,
    modelAdoptedConstraint: true,
    actionSucceeded: true,
  };
}
