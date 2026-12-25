import { z } from "zod";
import { CompartmentIdSchema, SpaceIdSchema } from "../../contracts/src/common.ts";
import type { CommitmentDirection } from "../../contracts/src/domain.ts";
import type { MemoryProjectionStore, ProjectedMemoryEntry } from "../../memory/src/index.ts";
import {
  findCommitmentSignalIndex,
  hasCommitmentSignal,
  isLowEntropyChitchat,
  splitMemCellSegments,
  type DistilledCommitmentDraft,
  type DistilledFactDraft,
} from "./memory-distiller.ts";

// ============================================================================
// BE-W2-B: B2 Cross-Wording / Cross-Model Semantic Distiller
// Covers natural CN/EN phrasing, assistantReply operational/draft facts,
// user undo/manual-override feedback, and temporal scope separation
// (long_term_preference vs current_period_exception vs draft_status vs general_fact).
// ============================================================================

export const B2_TEMPORAL_SCOPES = [
  "long_term_preference",
  "current_period_exception",
  "draft_status",
  "general_fact",
] as const;
export const B2TemporalScopeSchema = z.enum(B2_TEMPORAL_SCOPES);
export type B2TemporalScope = z.infer<typeof B2TemporalScopeSchema>;

export const B2_DISTILL_SOURCE_ROLES = ["user_prompt", "assistant_reply", "user_override"] as const;
export type B2DistillSourceRole = (typeof B2_DISTILL_SOURCE_ROLES)[number];

export const DEFAULT_EXCEPTION_VALIDITY_MS = 14 * 86_400_000;
export const DEFAULT_DRAFT_STATUS_VALIDITY_MS = 7 * 86_400_000;

export interface B2DistilledCandidate {
  readonly title: string;
  readonly content: string;
  readonly evidenceQuote: string;
  readonly sourceRole: B2DistillSourceRole;
  readonly temporalScope: B2TemporalScope;
  readonly layer: "L1" | "L2";
  readonly confidence: number;
  readonly tags: string[];
  readonly validFromMs: number;
  readonly validUntilMs: number | null;
  readonly revertCondition: string | null;
  readonly rationale: string | null;
}

export interface B2PostTurnDistillPlan {
  readonly candidates: B2DistilledCandidate[];
  readonly commitments: DistilledCommitmentDraft[];
  readonly eligibleUserText: string | null;
  readonly eligibleAssistantText: string | null;
  readonly combinedEligibleText: string | null;
  readonly hasExceptionSeparation: boolean;
  readonly hasDraftStatus: boolean;
}

export interface UserOverrideFeedbackInput {
  readonly spaceId: string;
  readonly compartmentId: string;
  readonly conversationId?: string | null;
  readonly feedbackKind: "undo_ai_edit" | "manual_override" | "reject_suggestion";
  readonly targetTitle: string;
  readonly previousContent: string;
  readonly overrideContent?: string;
  readonly userReason?: string;
  readonly sourceRef?: string;
  readonly validUntilMs?: number | null;
  readonly nowMs?: number;
}

export interface DistillUserOverrideResult {
  readonly candidate: B2DistilledCandidate;
  readonly isExceptionOverride: boolean;
  readonly temporalScope: B2TemporalScope;
}

// Natural bilingual phrasing (eliminating literal single-word bias like only matching "常用")
const LONG_TERM_PREFERENCE_RX =
  /(?:一般用|一般都|一般会|一般选|通常用|通常都|通常会|通常选|平常|平时|向来|习惯上|习惯用|默认选|默认用|长期|固定用|标准配置|原则上|一贯|总是用|以后都|以后统一|偏好|习惯|喜欢|常用|不要用|绝不用|严禁使用|\b(?:usually|normally|typically|generally|by\s+default|as\s+a\s+rule|always\s+use|standard\s+choice|habitually|prefer|preference|avoid\s+using)\b)/i;

const CURRENT_PERIOD_EXCEPTION_RX =
  /(?:这次先|这期例外|本期例外|这次例外|本次例外|本次改用|这期改用|本期改用|这次改用|临时改用|暂时改用|先临时|仅本次|仅这期|仅本期|特例|破例|下期恢复|下次恢复|下轮恢复|之后恢复|\b(?:exception\s+this\s+(?:round|issue|time|cycle)|this\s+(?:round|issue|time)\s+only|temporarily\s+(?:use|switch)|one[-\s]off\s+exception|revert\s+(?:next|after)|back\s+to\s+[^,.!?]{1,40}\s+next)\b)/i;

const DRAFT_STATUS_RX =
  /(?:仍是草稿|还是草稿|处于草稿|保存为草稿|暂存草稿|存为草稿|尚未发送|还没发出|还没有发|尚未发出|未发送|未发出|待发送|尚未提交|还没提交|未提交|未外发|未寄出|尚未寄出|\b(?:still\s+a\s+draft|remains?\s+a\s+draft|saved\s+as\s+(?:a\s+)?draft|not\s+sent\s+yet|has\s+not\s+been\s+sent|not\s+yet\s+(?:sent|submitted|published|dispatched)|unsent|pending\s+send)\b)/i;

const GENERAL_DURABLE_CUE_RX =
  /(?:记住|备忘|决定|确定|采用|锁定|禁止|绝不|严禁|取消|改为|切换为|报价|预算|售价|成本|单价|\b(?:decided|confirmed|agreed|locked|switched\s+to|never|forbidden|budget|price|cost|deadline|remember\s+that|note\s+that|keep\s+in\s+mind)\b)/i;

const METRIC_CUE_RX =
  /(?:[$€£¥]\s*\d|(?<!\d)\d{1,12}(?:\.\d{1,4})?\s*(?:%|℃|元|块|美元|人民币|度|小时|分钟|天|周|月|年|公斤|千克|克|升|毫升|箱|件|套|立方米)|(?<!\d)\d{1,12}(?:\.\d{1,4})?\s*(?:kg|mg|ml|km|ms|usd|rmb|cny|hours?|hrs?|days?|weeks?|months?)\b|\b\d{4}-\d{2}-\d{2}\b)/i;

const PURE_QUESTION_END_RX = /[?？]\s*$/;
const REVERT_EXTRACT_RX =
  /(下期恢复[^，。；,.!?！？]{0,40}|下次恢复[^，。；,.!?！？]{0,40}|下轮恢复[^，。；,.!?！？]{0,40}|之后恢复[^，。；,.!?！？]{0,40}|revert\s+(?:next|after)[^,.;!?]{0,50})/i;
const RATIONALE_EXTRACT_RX =
  /(因为[^。；!?！？]{2,80}|由于[^。；!?！？]{2,80}|\bbecause\s+[^.!?]{3,100})/i;
const RATIONALE_FOLLOWUP_RX =
  /(?:是因为|因为|由于|原因是|之所以|为了避免|免得|\b(?:because|due\s+to|the\s+reason\s+is|that'?s\s+why)\b)/i;

function mergeCrossSentenceRationales(segments: readonly string[], maxLen: number): string[] {
  const merged: string[] = [];
  for (const seg of segments) {
    const prev = merged.length > 0 ? merged[merged.length - 1]! : null;
    const isStandaloneNewDecision =
      CURRENT_PERIOD_EXCEPTION_RX.test(seg) ||
      DRAFT_STATUS_RX.test(seg) ||
      LONG_TERM_PREFERENCE_RX.test(seg) ||
      hasCommitmentSignal(seg);
    if (
      prev !== null &&
      !isStandaloneNewDecision &&
      !PURE_QUESTION_END_RX.test(seg) &&
      RATIONALE_FOLLOWUP_RX.test(seg) &&
      isB2EligibleSegment(prev, "user_prompt") &&
      prev.length + 1 + seg.length <= maxLen
    ) {
      merged[merged.length - 1] = `${prev} ${seg}`;
      continue;
    }
    merged.push(seg);
  }
  return merged;
}

const OWED_TO_ME_RX =
  /(?:对方跟进|等[^\s，。,.!?！？]{1,18}(?:回复|发|寄|确认|提供|反馈|报价|送)|让[^\s，。,.!?！？]{1,18}(?:寄|发|确认|提供|跟进|安排)|待[^\s，。,.!?！？]{1,14}(?:回复|确认|寄)|waiting\s+on\s+[^,.!?]{1,40}\s+to\b|waiting\s+for\s+[^,.!?]{1,40}\s+to\b|expecting\s+[^,.!?]{1,40}\s+from\b|owed[_\s]+to[_\s]+me)/i;
const OWED_BY_ME_RX =
  /(?:我来跟进|我会|我要|我需要|我得|记得(?:发|给|找|确认|联系|寄|回)|(?:周一|周二|周三|周四|周五|周六|周日|明天|后天|下周|月底)前(?:发|找|给|确认|提交|完成|联系|寄)|need\s+to\s+(?:send|follow\s+up|confirm|reply|deliver|share|check|prepare)|i\s+will\s+(?:send|follow\s+up|confirm|check|deliver|prepare|contact)|i'll\s+(?:send|follow\s+up|confirm|check)|follow\s+up\s+with|owed[_\s]+by[_\s]+me)/i;

/** Classifies a text segment into structured B2 temporal scope + revert condition + rationale. */
export function classifyB2TemporalScope(
  segment: string,
  role: B2DistillSourceRole = "user_prompt",
): {
  readonly temporalScope: B2TemporalScope;
  readonly revertCondition: string | null;
  readonly rationale: string | null;
} {
  const cleaned = segment.trim();
  const revertMatch = REVERT_EXTRACT_RX.exec(cleaned);
  const rationaleMatch = RATIONALE_EXTRACT_RX.exec(cleaned);
  const revertCondition = revertMatch?.[1]?.trim() ?? null;
  const rationale = rationaleMatch?.[1]?.trim() ?? null;

  if (DRAFT_STATUS_RX.test(cleaned)) {
    return { temporalScope: "draft_status", revertCondition, rationale };
  }
  if (CURRENT_PERIOD_EXCEPTION_RX.test(cleaned)) {
    return { temporalScope: "current_period_exception", revertCondition, rationale };
  }
  if (LONG_TERM_PREFERENCE_RX.test(cleaned)) {
    return { temporalScope: "long_term_preference", revertCondition, rationale };
  }
  if (role === "assistant_reply") {
    return { temporalScope: "general_fact", revertCondition, rationale };
  }
  return { temporalScope: "general_fact", revertCondition, rationale };
}

/**
 * Checks whether a segment carries durable B2 semantic signal.
 * For `assistant_reply`, strictly restricts to verifiable operational/draft/exception states
 * (never distilling generic conversational prose or assistant questions).
 */
export function isB2EligibleSegment(segment: string, role: B2DistillSourceRole = "user_prompt"): boolean {
  const cleaned = segment.trim();
  if (!cleaned || isLowEntropyChitchat(cleaned)) return false;
  if (PURE_QUESTION_END_RX.test(cleaned)) return false;

  if (role === "assistant_reply") {
    return DRAFT_STATUS_RX.test(cleaned) || CURRENT_PERIOD_EXCEPTION_RX.test(cleaned);
  }
  if (hasCommitmentSignal(cleaned)) return true;
  return (
    LONG_TERM_PREFERENCE_RX.test(cleaned) ||
    CURRENT_PERIOD_EXCEPTION_RX.test(cleaned) ||
    DRAFT_STATUS_RX.test(cleaned) ||
    GENERAL_DURABLE_CUE_RX.test(cleaned) ||
    METRIC_CUE_RX.test(cleaned)
  );
}

/** Returns earliest character index of a B2 semantic cue in `text`, or `-1`. */
export function findB2SignalIndex(text: string, role: B2DistillSourceRole = "user_prompt"): number {
  if (PURE_QUESTION_END_RX.test(text.trim())) return -1;
  const indices: number[] = [];
  if (role !== "assistant_reply") {
    const cIdx = findCommitmentSignalIndex(text);
    if (cIdx >= 0) indices.push(cIdx);
  }
  const regexes =
    role === "assistant_reply"
      ? [DRAFT_STATUS_RX, CURRENT_PERIOD_EXCEPTION_RX]
      : [LONG_TERM_PREFERENCE_RX, CURRENT_PERIOD_EXCEPTION_RX, DRAFT_STATUS_RX, GENERAL_DURABLE_CUE_RX, METRIC_CUE_RX];
  for (const rx of regexes) {
    const m = rx.exec(text);
    if (m) indices.push(m.index);
  }
  return indices.length > 0 ? Math.min(...indices) : -1;
}

function sliceAroundB2Signal(cand: string, maxLen: number, role: B2DistillSourceRole): string | null {
  if (isLowEntropyChitchat(cand)) return null;
  const sigIdx = findB2SignalIndex(cand, role);
  if (sigIdx < 0) return null;
  if (cand.length <= maxLen) return cand;
  const start = Math.max(0, Math.min(sigIdx - Math.floor(maxLen / 3), cand.length - maxLen));
  const win = cand.slice(start, start + maxLen).trim();
  return win && isB2EligibleSegment(win, role) ? win : null;
}

function deriveB2Title(segment: string, scope: B2TemporalScope, role: B2DistillSourceRole): string {
  const colonIdx = segment.search(/[:：]/);
  if (colonIdx > 1 && colonIdx <= 40) {
    const head = segment.slice(0, colonIdx).trim();
    if (head.length >= 2) return head.slice(0, 120);
  }
  const clean = segment.replace(/\s+/g, " ").trim();
  const base = Array.from(clean).slice(0, 42).join("").trim() || "Distilled memory";
  if (scope === "current_period_exception") return `[本期例外] ${base}`.slice(0, 120);
  if (scope === "draft_status") return `[草稿状态] ${base}`.slice(0, 120);
  if (scope === "long_term_preference") return `[长期偏好] ${base}`.slice(0, 120);
  if (role === "assistant_reply") return `[实况记录] ${base}`.slice(0, 120);
  return base;
}

function buildTemporalTags(params: {
  temporalScope: B2TemporalScope;
  sourceRole: B2DistillSourceRole;
  validUntilMs: number | null;
  revertCondition: string | null;
  extraTags?: readonly string[];
}): string[] {
  const tags: string[] = [...(params.extraTags ?? []), `temporal:${params.temporalScope}`];
  if (params.sourceRole === "assistant_reply") tags.push("src:assistant_reply");
  else if (params.sourceRole === "user_override") tags.push("feedback:user_override");

  if (params.temporalScope === "long_term_preference") tags.push("preference:baseline");
  else if (params.temporalScope === "current_period_exception") {
    tags.push("exception:current_period");
    if (params.revertCondition) tags.push("exception:has_revert");
  } else if (params.temporalScope === "draft_status") {
    tags.push("status:draft_unsent");
  }
  if (params.validUntilMs !== null) {
    tags.push(`valid_until:${Math.floor(params.validUntilMs)}`);
  }
  return [...new Set(tags.map((t) => t.trim().slice(0, 64)).filter(Boolean))].slice(0, 16);
}

function extractCommitments(segment: string): DistilledCommitmentDraft[] {
  const results: DistilledCommitmentDraft[] = [];
  const clauses = segment.split(/[；;。\n]+/).map((c) => c.trim()).filter((c) => c.length >= 4);
  for (const clause of clauses) {
    const subClauses = clause.split(/[，,]+/).map((s) => s.trim()).filter((s) => s.length >= 4);
    const units =
      subClauses.length > 1 && subClauses.some((s) => OWED_TO_ME_RX.test(s)) && subClauses.some((s) => OWED_BY_ME_RX.test(s))
        ? subClauses
        : [clause];
    for (const unit of units) {
      let direction: CommitmentDirection | null = null;
      if (/对方跟进/.test(unit)) direction = "owed_to_me";
      else if (/我来跟进/.test(unit)) direction = "owed_by_me";
      else if (OWED_TO_ME_RX.test(unit)) direction = "owed_to_me";
      else if (OWED_BY_ME_RX.test(unit)) direction = "owed_by_me";
      if (!direction) continue;
      const title = unit.replace(/[（(]\s*(?:我来跟进|对方跟进)\s*[）)]/g, "").replace(/\s+/g, " ").trim().slice(0, 200);
      if (title.length >= 3) results.push({ title, direction, description: segment.slice(0, 600) });
    }
  }
  return results;
}

/**
 * Splits a turn (`userPrompt` + optional `assistantReply`) into bounded, temporally classified
 * B2 memory candidates while preserving long-term preference vs current-period exception separation
 * and operational draft/unsent state from `assistantReply`.
 */
export function planB2PostTurnDistillation(input: {
  readonly userPrompt: string;
  readonly assistantReply?: string;
  readonly nowMs?: number;
  readonly maxSegments?: number;
  readonly maxSegmentChars?: number;
  readonly maxTotalChars?: number;
  readonly exceptionValidityMs?: number;
  readonly draftValidityMs?: number;
  readonly extraTags?: readonly string[];
}): B2PostTurnDistillPlan {
  const nowMs = input.nowMs ?? Date.now();
  const maxSegments = Math.max(1, Math.floor(input.maxSegments ?? 6));
  const maxSegmentChars = Math.max(120, Math.floor(input.maxSegmentChars ?? 1_500));
  const maxTotalChars = Math.max(maxSegmentChars, Math.floor(input.maxTotalChars ?? 4_000));
  const exceptionValidityMs = Math.max(60_000, input.exceptionValidityMs ?? DEFAULT_EXCEPTION_VALIDITY_MS);
  const draftValidityMs = Math.max(60_000, input.draftValidityMs ?? DEFAULT_DRAFT_STATUS_VALIDITY_MS);

  const candidates: B2DistilledCandidate[] = [];
  const commitments: DistilledCommitmentDraft[] = [];
  const userPicked: string[] = [];
  const assistantPicked: string[] = [];
  const seenNorm = new Set<string>();
  let totalChars = 0;

  const collectFromText = (rawText: string, role: B2DistillSourceRole, slotBudget: number) => {
    const trimmed = rawText.trim();
    if (!trimmed) return;
    const rawSegments = splitMemCellSegments(trimmed);
    const segments =
      role === "user_prompt" ? mergeCrossSentenceRationales(rawSegments, maxSegmentChars) : rawSegments;
    let addedForRole = 0;
    for (const rawSeg of segments) {
      if (candidates.length >= maxSegments || addedForRole >= slotBudget) break;
      const windows =
        rawSeg.length > 8_000 ? [rawSeg.slice(0, 4_000).trim(), rawSeg.slice(-4_000).trim()] : [rawSeg];
      for (const win of windows) {
        if (candidates.length >= maxSegments || addedForRole >= slotBudget) break;
        if (!win) continue;
        const remaining = maxTotalChars - totalChars - (totalChars > 0 ? 1 : 0);
        if (remaining < 8) break;
        const bounded = sliceAroundB2Signal(win, Math.min(maxSegmentChars, remaining), role);
        if (!bounded) continue;
        const normKey = `${role}:${bounded.normalize("NFKC").toLowerCase()}`;
        if (seenNorm.has(normKey)) continue;
        seenNorm.add(normKey);

        const { temporalScope, revertCondition, rationale } = classifyB2TemporalScope(bounded, role);
        const validUntilMs =
          temporalScope === "current_period_exception"
            ? nowMs + exceptionValidityMs
            : temporalScope === "draft_status"
              ? nowMs + draftValidityMs
              : null;

        // Surface long-term preferences, current-period exceptions, and draft states in L1
        // so fresh conversations recall them immediately without polluting L0.
        const layer: "L1" | "L2" =
          temporalScope === "long_term_preference" ||
          temporalScope === "current_period_exception" ||
          temporalScope === "draft_status"
            ? "L1"
            : "L2";

        const confidence =
          role === "assistant_reply"
            ? 0.74
            : temporalScope === "long_term_preference" || temporalScope === "current_period_exception"
              ? 0.82
              : 0.72;

        const tags = buildTemporalTags({
          temporalScope,
          sourceRole: role,
          validUntilMs,
          revertCondition,
          extraTags: input.extraTags,
        });

        candidates.push({
          title: deriveB2Title(bounded, temporalScope, role),
          content: bounded.slice(0, 4_000),
          evidenceQuote:
            role === "assistant_reply"
              ? `[assistant_reply] ${bounded}`.slice(0, 1_000)
              : bounded.slice(0, 1_000),
          sourceRole: role,
          temporalScope,
          layer,
          confidence,
          tags,
          validFromMs: nowMs,
          validUntilMs,
          revertCondition,
          rationale,
        });
        if (role === "user_prompt") {
          userPicked.push(bounded);
          commitments.push(...extractCommitments(bounded));
        } else {
          assistantPicked.push(bounded);
        }
        addedForRole += 1;
        totalChars += bounded.length + (totalChars > 0 ? 1 : 0);
      }
    }
  };

  // Reserve up to 2 slots for assistantReply draft/status facts when assistantReply has eligible cues
  const hasAssistantDraftCue =
    typeof input.assistantReply === "string" &&
    input.assistantReply.trim().length > 0 &&
    splitMemCellSegments(input.assistantReply).some((seg) => isB2EligibleSegment(seg, "assistant_reply"));
  const userSlotBudget = hasAssistantDraftCue ? Math.max(1, maxSegments - 2) : maxSegments;

  collectFromText(input.userPrompt, "user_prompt", userSlotBudget);
  if (hasAssistantDraftCue && input.assistantReply) {
    collectFromText(input.assistantReply, "assistant_reply", maxSegments - candidates.length);
  }

  const hasLongTerm = candidates.some((c) => c.temporalScope === "long_term_preference");
  const hasException = candidates.some((c) => c.temporalScope === "current_period_exception");
  const hasDraftStatus = candidates.some((c) => c.temporalScope === "draft_status");

  const eligibleUserText = userPicked.length > 0 ? userPicked.join("\n") : null;
  const eligibleAssistantText = assistantPicked.length > 0 ? assistantPicked.join("\n") : null;
  const combinedParts = [eligibleUserText, eligibleAssistantText].filter((s): s is string => Boolean(s));

  return {
    candidates,
    commitments,
    eligibleUserText,
    eligibleAssistantText,
    combinedEligibleText: combinedParts.length > 0 ? combinedParts.join("\n") : null,
    hasExceptionSeparation: hasLongTerm && hasException,
    hasDraftStatus,
  };
}

/** Converts a `B2PostTurnDistillPlan` into `MemCellExtractionOutput`-compatible fact drafts. */
export function toMemCellFactDrafts(plan: B2PostTurnDistillPlan, extraTags?: readonly string[]): DistilledFactDraft[] {
  return plan.candidates.map((cand) => ({
    title: cand.title,
    content: cand.content,
    evidenceQuote: cand.evidenceQuote,
    layer: cand.layer,
    confidence: cand.confidence,
    tags: [...new Set([...cand.tags, ...(extraTags ?? [])])].slice(0, 16),
    validFromMs: cand.validFromMs,
    validToMs: cand.validUntilMs,
  }));
}

/**
 * Distills user undo / manual-edit override / suggestion-rejection feedback into a structured,
 * trial-safe B2 memory candidate without polluting `L0 + pinned`.
 */
export function distillUserOverrideFeedback(input: UserOverrideFeedbackInput): DistillUserOverrideResult {
  SpaceIdSchema.parse(input.spaceId);
  CompartmentIdSchema.parse(input.compartmentId);
  const nowMs = input.nowMs ?? Date.now();
  const targetTitle = input.targetTitle.trim().slice(0, 120) || "Untitled item";
  const prevSummary = input.previousContent.replace(/\s+/g, " ").trim().slice(0, 320);
  const overrideSummary = (input.overrideContent ?? "").replace(/\s+/g, " ").trim().slice(0, 320);
  const reason = (input.userReason ?? "").replace(/\s+/g, " ").trim().slice(0, 320);

  const combinedText = `${reason} ${overrideSummary}`.trim();
  const classified = classifyB2TemporalScope(combinedText, "user_override");
  const isExceptionOverride = classified.temporalScope === "current_period_exception";
  const temporalScope: B2TemporalScope = isExceptionOverride
    ? "current_period_exception"
    : classified.temporalScope === "long_term_preference" || input.feedbackKind === "manual_override"
      ? "long_term_preference"
      : "general_fact";

  const validUntilMs =
    input.validUntilMs !== undefined
      ? input.validUntilMs
      : isExceptionOverride
        ? nowMs + DEFAULT_EXCEPTION_VALIDITY_MS
        : null;

  const actionLabel =
    input.feedbackKind === "undo_ai_edit"
      ? "用户撤回 AI 改动"
      : input.feedbackKind === "manual_override"
        ? "用户手改覆盖"
        : "用户拒绝建议";

  const contentParts = [
    `${actionLabel}（${targetTitle}）：`,
    overrideSummary ? `采用「${overrideSummary}」替代原稿「${prevSummary}」` : `回退原稿「${prevSummary}」`,
    reason ? `；说明：${reason}` : "",
    classified.revertCondition ? `；恢复前提：${classified.revertCondition}` : "",
  ];
  const content = contentParts.join("").slice(0, 4_000);
  const evidenceQuote = [
    `[${input.feedbackKind}] ${targetTitle}:`,
    `before="${prevSummary}"`,
    ...(overrideSummary ? [`after="${overrideSummary}"`] : []),
    ...(reason ? [`reason="${reason}"`] : []),
  ]
    .join(" ")
    .slice(0, 1_000);

  const tags = buildTemporalTags({
    temporalScope,
    sourceRole: "user_override",
    validUntilMs,
    revertCondition: classified.revertCondition,
    extraTags: [`override:${input.feedbackKind}`, "preference:trial"],
  });

  return {
    candidate: {
      title: `[覆盖反馈] ${targetTitle}`.slice(0, 120),
      content,
      evidenceQuote,
      sourceRole: "user_override",
      temporalScope,
      layer: "L1",
      confidence: isExceptionOverride ? 0.86 : 0.84,
      tags,
      validFromMs: nowMs,
      validUntilMs,
      revertCondition: classified.revertCondition,
      rationale: classified.rationale ?? (reason || null),
    },
    isExceptionOverride,
    temporalScope,
  };
}

/**
 * Persists user override / undo feedback directly into `MemoryProjectionStore` (with fail-closed secret scan
 * and native `validToMs` support for current-period exception overrides).
 */
export function recordUserOverrideFeedback(
  memoryStore: Pick<MemoryProjectionStore, "upsertEntry">,
  input: UserOverrideFeedbackInput,
  opts?: { readonly scanSecret?: (text: string) => { clean: boolean } },
): { readonly stored: boolean; readonly entry: ProjectedMemoryEntry | null; readonly distilled: DistillUserOverrideResult } {
  // R1-M9: Scan full untrimmed raw inputs BEFORE distillation truncation so secrets past 320 chars never bypass scanning.
  const rawScanPayload = [
    input.targetTitle,
    input.previousContent,
    input.overrideContent ?? "",
    input.userReason ?? "",
  ]
    .filter((s) => s.length > 0)
    .join("\n");
  if (opts?.scanSecret && rawScanPayload.length > 0 && !opts.scanSecret(rawScanPayload).clean) {
    const blockedDistilled = distillUserOverrideFeedback({
      ...input,
      targetTitle: "[redacted]",
      previousContent: "[redacted]",
      overrideContent: input.overrideContent ? "[redacted]" : undefined,
      userReason: input.userReason ? "[redacted]" : undefined,
    });
    return { stored: false, entry: null, distilled: blockedDistilled };
  }
  const distilled = distillUserOverrideFeedback(input);
  const cand = distilled.candidate;
  if (opts?.scanSecret) {
    const scanText = `${cand.title}\n${cand.content}\n${cand.evidenceQuote}`;
    if (!opts.scanSecret(scanText).clean) {
      return { stored: false, entry: null, distilled };
    }
  }
  const entry = memoryStore.upsertEntry({
    compartmentId: input.compartmentId,
    scope: "space",
    spaceId: input.spaceId,
    conversationId: input.conversationId ?? null,
    layer: cand.layer,
    title: cand.title,
    content: cand.content,
    validFromMs: cand.validFromMs,
    validToMs: cand.validUntilMs,
    recordedAtMs: cand.validFromMs,
    provenance: "stated",
    worldScope: "real",
    evidenceQuote: cand.evidenceQuote,
    sourceRef: input.sourceRef ?? `user_override:${input.feedbackKind}`,
    confidence: cand.confidence,
    pinned: false,
    tags: cand.tags,
  });
  return { stored: true, entry, distilled };
}
