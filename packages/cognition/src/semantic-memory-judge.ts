import { z } from "zod";
import { CommitmentDirectionSchema } from "../../contracts/src/domain.ts";
import {
  MAX_MEMORY_TARGET_REF_CHARS,
  normalizeMemoryTargetRef,
  normalizeMemoryTargetRefKey,
} from "../../memory/src/index.ts";
import {
  B2TemporalScopeSchema,
  buildB2PostTurnCandidate,
  DEFAULT_DRAFT_STATUS_VALIDITY_MS,
  DEFAULT_EXCEPTION_VALIDITY_MS,
  finalizeB2PostTurnDistillPlan,
  type B2DistilledCandidate,
  type B2PostTurnDistillInput,
  type B2PostTurnDistillPlan,
  type B2TemporalScope,
} from "./b2-semantic-distill.ts";
import {
  getCalendarPartsAtInstant,
  normalizeIanaTimeZone,
  parseLocalCalendarDateParts,
  resolveCalendarDayStartMs,
  resolveNextLocalDayStartMs,
} from "./local-calendar.ts";
import {
  isQuoteOptedOutInUserPrompt,
  type DistilledCommitmentDraft,
} from "./memory-distiller.ts";
import { DEFAULT_S2_PROMPT_BUNDLE } from "./s2-policy.ts";

// ============================================================================
// Ring-1.5 Pure Semantic Memory Judge Prompt Assembler & Fail-Closed Validator
// Prompt rules live in decoupled S2 template assets (`memoryJudge`); Ring-1.5
// strictly enforces JSON schema, verbatim source grounding, role boundaries,
// local calendar validity windows, single-item target isolation, collision-safe
// material isolation, and length/count budgets.
// ============================================================================

export type PostTurnMemoryJudge = (
  input: {
    userPrompt: string;
    assistantReply?: string;
    nowMs: number;
    timeZone?: string;
    memoryJudgeTemplate?: string;
  },
  signal?: AbortSignal,
) => Promise<unknown>;

export interface SemanticMemoryPromptInput {
  readonly userPrompt: string;
  readonly assistantReply?: string;
  readonly nowMs?: number;
  readonly timeZone?: string;
  readonly memoryJudgeTemplate?: string;
}

export interface SemanticMemoryPromptSlots {
  readonly systemPrompt: string;
  readonly userPrompt: string;
}

export const SEMANTIC_MEMORY_SOURCE_ROLES = ["user_prompt", "assistant_reply"] as const;
export const SemanticMemorySourceRoleSchema = z.enum(SEMANTIC_MEMORY_SOURCE_ROLES);
export type SemanticMemorySourceRole = z.infer<typeof SemanticMemorySourceRoleSchema>;

export const SEMANTIC_MEMORY_UNTIL_MODES = ["next_local_day", "default"] as const;
export const SemanticMemoryUntilModeSchema = z.enum(SEMANTIC_MEMORY_UNTIL_MODES);
export type SemanticMemoryUntilMode = z.infer<typeof SemanticMemoryUntilModeSchema>;

export const MAX_CALENDAR_WINDOW_HORIZON_DAYS = 366;
export const MAX_CALENDAR_WINDOW_SPAN_DAYS = 90;

const LOCAL_CALENDAR_DATE_RX = /^(\d{4})-(\d{2})-(\d{2})$/;
const MAX_JUDGMENT_JSON_CHARS = 256_000;
const MAX_RAW_JUDGED_FACTS = 32;
const MAX_RAW_JUDGED_COMMITMENTS = 32;
const MAX_RAW_QUOTE_CHARS = 4_000;
const MAX_RATIONALE_CHARS = 500;
const HAS_LETTER_OR_DIGIT_RX = /[\p{L}\p{N}]/u;
const HAS_UNICODE_DIGIT_RX = /\p{N}/u;
const HAS_ASCII_CODE_HANDLE_RX = /^(?=.*[A-Za-z])(?=.*[-_./#])[A-Za-z0-9#_./-]+$/;
const PURE_CLOCK_TIME_RX = /^\d{1,2}:\d{2}(?::\d{2})?$/;
const PURE_BARE_DATE_RX = /^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}$/;

const SHORT_WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const FULL_WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;
const EXPLICIT_TARGET_WRAPPER_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ["《", "》"],
  ["「", "」"],
  ["『", "』"],
  ["“", "”"],
  ["\"", "\""],
  ["'", "'"],
  ["`", "`"],
  ["【", "】"],
];

export const LocalCalendarDateSchema = z
  .string()
  .regex(LOCAL_CALENDAR_DATE_RX, "Expected YYYY-MM-DD local calendar date")
  .refine((v) => parseLocalCalendarDateParts(v) !== null, "Invalid calendar date");
export type LocalCalendarDate = z.infer<typeof LocalCalendarDateSchema>;

export const SemanticMemoryCalendarWindowSchema = z
  .object({
    fromLocalDate: LocalCalendarDateSchema,
    throughLocalDate: LocalCalendarDateSchema,
  })
  .strict()
  .refine((w) => w.fromLocalDate <= w.throughLocalDate, "throughLocalDate must be >= fromLocalDate");
export type SemanticMemoryCalendarWindow = z.infer<typeof SemanticMemoryCalendarWindowSchema>;

export const JudgedMemoryFactSchema = z
  .object({
    sourceRole: SemanticMemorySourceRoleSchema,
    evidenceQuote: z.string().min(1).max(MAX_RAW_QUOTE_CHARS),
    temporalScope: B2TemporalScopeSchema,
    until: SemanticMemoryUntilModeSchema.optional(),
    calendarWindow: SemanticMemoryCalendarWindowSchema.optional(),
    targetRef: z.string().min(1).max(MAX_MEMORY_TARGET_REF_CHARS).optional(),
    rationale: z.string().max(MAX_RATIONALE_CHARS).optional(),
  })
  .strict();
export type JudgedMemoryFact = z.infer<typeof JudgedMemoryFactSchema>;

export const JudgedMemoryCommitmentSchema = z
  .object({
    evidenceQuote: z.string().min(1).max(MAX_RAW_QUOTE_CHARS),
    direction: CommitmentDirectionSchema,
    counterparty: z.string().trim().min(1).max(64).optional(),
  })
  .strict();
export type JudgedMemoryCommitment = z.infer<typeof JudgedMemoryCommitmentSchema>;

export const PostTurnMemoryJudgmentSchema = z
  .object({
    facts: z.array(JudgedMemoryFactSchema).max(MAX_RAW_JUDGED_FACTS),
    commitments: z.array(JudgedMemoryCommitmentSchema).max(MAX_RAW_JUDGED_COMMITMENTS).optional(),
  })
  .strict();
export type PostTurnMemoryJudgment = z.infer<typeof PostTurnMemoryJudgmentSchema>;

export interface JudgedPostTurnDistillInput extends B2PostTurnDistillInput {
  readonly judgment: unknown;
  /** When pinned, only these identifiers may be used. Evidence must still identify the item. */
  readonly trustedTargetRefs?: readonly string[];
}

function emptyB2PostTurnDistillPlan(): B2PostTurnDistillPlan {
  return {
    candidates: [],
    commitments: [],
    eligibleUserText: null,
    eligibleAssistantText: null,
    combinedEligibleText: null,
    hasExceptionSeparation: false,
    hasDraftStatus: false,
  };
}

function pickIsolatedBoundary(template: string, userPrompt: string, assistantReply: string): string {
  let token = "TURN_MATERIAL";
  let suffix = 1;
  while (template.includes(token) || userPrompt.includes(token) || assistantReply.includes(token)) {
    token = `TURN_MATERIAL_${suffix}`;
    suffix += 1;
  }
  return token;
}

function resolveMemoryJudgeTemplate(override?: string): string {
  const explicit = typeof override === "string" ? override.trim() : "";
  if (explicit.length > 0) return explicit;
  const bundled = DEFAULT_S2_PROMPT_BUNDLE.templates.memoryJudge?.trim() ?? "";
  if (bundled.length > 0) return bundled;
  throw new Error(
    "MissingMemoryJudgeTemplate: DEFAULT_S2_PROMPT_BUNDLE.templates.memoryJudge is unavailable",
  );
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function formatYmd(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, "0")}-${pad2(month)}-${pad2(day)}`;
}

function formatUtcOffsetMinutes(totalMinutes: number): string {
  const sign = totalMinutes >= 0 ? "+" : "-";
  const abs = Math.abs(totalMinutes);
  return `UTC${sign}${pad2(Math.floor(abs / 60))}:${pad2(abs % 60)}`;
}

function formatReferenceTurnCalendarBlock(nowMs: number, timeZone?: string | null): string {
  const safeTz = normalizeIanaTimeZone(timeZone);
  const cur = getCalendarPartsAtInstant(nowMs, safeTz);
  const upcoming: string[] = [];
  for (let offset = 0; offset <= 14; offset += 1) {
    const dayStartMs = resolveCalendarDayStartMs(cur.year, cur.month, cur.day + offset, safeTz);
    const p = getCalendarPartsAtInstant(dayStartMs, safeTz);
    const label = offset === 0 ? "today" : `+${offset}d`;
    upcoming.push(`${formatYmd(p.year, p.month, p.day)}=${SHORT_WEEKDAYS[p.weekday]!} (${label})`);
  }
  const tzLabel = safeTz ? `${safeTz}, ${formatUtcOffsetMinutes(cur.utcOffsetMinutes)}` : formatUtcOffsetMinutes(cur.utcOffsetMinutes);
  return [
    "Reference Turn Clock (Local Calendar):",
    `- Turn Local Time: ${formatYmd(cur.year, cur.month, cur.day)} ${pad2(cur.hour)}:${pad2(cur.minute)} (${FULL_WEEKDAYS[cur.weekday]!}, ${tzLabel})`,
    `- Upcoming Local Dates: ${upcoming.join(", ")}`,
  ].join("\n");
}

/**
 * Splits the semantic memory judgment prompt into a cache-safe static `systemPrompt`
 * (`memoryJudge` template) and the delimited `userPrompt` turn material + reference clock.
 */
export function buildSemanticMemoryPromptSlots(input: SemanticMemoryPromptInput): SemanticMemoryPromptSlots {
  const template = resolveMemoryJudgeTemplate(input.memoryJudgeTemplate);
  const userPrompt = typeof input.userPrompt === "string" ? input.userPrompt : "";
  const assistantReply = typeof input.assistantReply === "string" ? input.assistantReply : "";
  const hasAssistantReply = assistantReply.trim().length > 0;
  const boundary = pickIsolatedBoundary(template, userPrompt, assistantReply);

  const userBegin = `<<<BEGIN_${boundary}_USER_PROMPT>>>`;
  const userEnd = `<<<END_${boundary}_USER_PROMPT>>>`;
  const assistantBegin = `<<<BEGIN_${boundary}_ASSISTANT_REPLY>>>`;
  const assistantEnd = `<<<END_${boundary}_ASSISTANT_REPLY>>>`;

  const userSections: string[] = [
    "Turn Materials:",
    userBegin,
    userPrompt,
    userEnd,
  ];

  if (hasAssistantReply) {
    userSections.push("", assistantBegin, assistantReply, assistantEnd);
  } else {
    userSections.push("", "[No assistant_reply material provided for this turn; do not emit sourceRole \"assistant_reply\".]");
  }

  if (typeof input.nowMs === "number" && Number.isFinite(input.nowMs)) {
    userSections.push("", formatReferenceTurnCalendarBlock(input.nowMs, input.timeZone));
  }

  return {
    systemPrompt: template,
    userPrompt: userSections.join("\n"),
  };
}

/**
 * Assembles the semantic memory judgment prompt from the decoupled `memoryJudge`
 * template (snapshot override or bundled `DEFAULT_S2_PROMPT_BUNDLE.templates.memoryJudge`)
 * and unconditionally wraps untrusted turn materials in collision-free delimiters.
 * When `nowMs` is provided, appends a deterministic local calendar reference after the
 * delimited turn materials (keeping the static template prefix cache-safe).
 */
export function buildSemanticMemoryPrompt(input: SemanticMemoryPromptInput): string {
  const slots = buildSemanticMemoryPromptSlots(input);
  return `${slots.systemPrompt}\n\n${slots.userPrompt}`;
}

export function parseRawJudgment(raw: unknown): PostTurnMemoryJudgment | null {
  if (raw === null || raw === undefined) return null;
  try {
    let candidate: unknown = raw;
    if (typeof raw === "string") {
      const trimmed = raw.trim();
      if (!trimmed || trimmed.length > MAX_JUDGMENT_JSON_CHARS) return null;
      const fenced = /^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/i.exec(trimmed);
      const jsonText = fenced ? fenced[1]!.trim() : trimmed;
      if (!jsonText) return null;
      candidate = JSON.parse(jsonText);
    }
    if (typeof candidate !== "object" || candidate === null || Array.isArray(candidate) || candidate instanceof Error) {
      return null;
    }
    const parsed = PostTurnMemoryJudgmentSchema.safeParse(candidate);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function isAllowedScopeForRole(role: SemanticMemorySourceRole, scope: B2TemporalScope): boolean {
  if (role === "assistant_reply") {
    // Assistant replies may only contribute verifiable operational draft_status;
    // only the user's own words may establish or extend exceptions, preferences, or general facts.
    return scope === "draft_status";
  }
  return true;
}

export function resolveLocalCalendarWindowMs(
  window: SemanticMemoryCalendarWindow,
  nowMs: number,
  timeZone?: string | null,
): { readonly ok: true; readonly validFromMs: number; readonly validUntilMs: number } | { readonly ok: false } {
  if (timeZone !== undefined && timeZone !== null && normalizeIanaTimeZone(timeZone) === null) {
    return { ok: false };
  }
  const safeTz = normalizeIanaTimeZone(timeZone);
  const fromParts = parseLocalCalendarDateParts(window.fromLocalDate, safeTz);
  const throughParts = parseLocalCalendarDateParts(window.throughLocalDate, safeTz);
  if (!fromParts || !throughParts) return { ok: false };

  const cur = getCalendarPartsAtInstant(nowMs, safeTz);
  const startOffsetDays = fromParts.utcDayNumber - cur.utcDayNumber;
  const spanDays = throughParts.utcDayNumber - fromParts.utcDayNumber + 1;

  if (
    startOffsetDays < 0 ||
    startOffsetDays > MAX_CALENDAR_WINDOW_HORIZON_DAYS ||
    spanDays < 1 ||
    spanDays > MAX_CALENDAR_WINDOW_SPAN_DAYS
  ) {
    return { ok: false };
  }

  const validFromMs = startOffsetDays === 0 ? nowMs : fromParts.startMidnightMs;
  const validUntilMs = throughParts.nextMidnightMs;
  if (!(validUntilMs > validFromMs)) return { ok: false };
  return { ok: true, validFromMs, validUntilMs };
}

function resolveJudgedValidityWindow(params: {
  readonly temporalScope: B2TemporalScope;
  readonly until?: SemanticMemoryUntilMode;
  readonly calendarWindow?: SemanticMemoryCalendarWindow;
  readonly nowMs: number;
  readonly timeZone?: string;
  readonly exceptionValidityMs: number;
  readonly draftValidityMs: number;
}):
  | {
      readonly ok: true;
      readonly validFromMs: number;
      readonly validUntilMs: number | null;
      readonly isCalendarWindow: boolean;
    }
  | { readonly ok: false } {
  const { temporalScope, until, calendarWindow, nowMs, timeZone, exceptionValidityMs, draftValidityMs } = params;
  if (timeZone !== undefined && normalizeIanaTimeZone(timeZone) === null) {
    return { ok: false };
  }
  const safeTz = normalizeIanaTimeZone(timeZone);

  if (calendarWindow !== undefined) {
    if (temporalScope !== "current_period_exception" || until !== undefined) {
      return { ok: false };
    }
    const win = resolveLocalCalendarWindowMs(calendarWindow, nowMs, safeTz);
    return win.ok ? { ...win, isCalendarWindow: true } : { ok: false };
  }

  if (until === "next_local_day" && temporalScope !== "current_period_exception") {
    return { ok: false };
  }
  if (temporalScope === "current_period_exception") {
    const defaultEnd = nowMs + exceptionValidityMs;
    const isNextDay = until === "next_local_day";
    const validUntilMs = isNextDay
      ? Math.min(defaultEnd, resolveNextLocalDayStartMs(nowMs, safeTz))
      : defaultEnd;
    return { ok: true, validFromMs: nowMs, validUntilMs, isCalendarWindow: isNextDay };
  }
  if (temporalScope === "draft_status") {
    return { ok: true, validFromMs: nowMs, validUntilMs: nowMs + draftValidityMs, isCalendarWindow: false };
  }
  return { ok: true, validFromMs: nowMs, validUntilMs: null, isCalendarWindow: false };
}

function hasExplicitIdentifierStructureInSource(rawTrimmed: string, sourceText: string): boolean {
  if (PURE_CLOCK_TIME_RX.test(rawTrimmed) || PURE_BARE_DATE_RX.test(rawTrimmed)) {
    return false;
  }
  if (HAS_UNICODE_DIGIT_RX.test(rawTrimmed)) {
    return true;
  }
  if (HAS_ASCII_CODE_HANDLE_RX.test(rawTrimmed)) {
    return true;
  }
  if (rawTrimmed.startsWith("#") && rawTrimmed.length >= 3) {
    return true;
  }
  if (sourceText.includes(`#${rawTrimmed}`)) {
    return true;
  }
  for (const [open, close] of EXPLICIT_TARGET_WRAPPER_PAIRS) {
    if (sourceText.includes(`${open}${rawTrimmed}${close}`)) {
      return true;
    }
    if (rawTrimmed.startsWith(open) && rawTrimmed.endsWith(close)) {
      const inner = rawTrimmed.slice(open.length, rawTrimmed.length - close.length).trim();
      if (inner.length >= 2 && HAS_LETTER_OR_DIGIT_RX.test(inner)) return true;
    }
  }
  return false;
}

// Check the original source at the quote edges too. A cropped quote such as
// "SF1042放柜" cannot establish SF1042 when the prompt actually says XSF1042.
function containsWholeIdentifier(source: string, quote: string, ref: string): boolean {
  const offset = quote.indexOf(ref);
  if (offset < 0) return false;
  const left = /[\p{Script=Latin}\p{N}\p{M}_/-]$|[\p{Script=Latin}\p{N}]\.$/u;
  const right = /^[\p{Script=Latin}\p{N}\p{M}_/-]|^\.[\p{Script=Latin}\p{N}]/u;
  for (let at = source.indexOf(quote); at >= 0; at = source.indexOf(quote, at + 1)) {
    const start = at + offset;
    const end = start + ref.length;
    if (!left.test(source.slice(Math.max(0, start - 4), start).normalize("NFKC")) &&
        !right.test(source.slice(end, end + 4).normalize("NFKC"))) return true;
  }
  return false;
}

function resolveVerifiedJudgedTargetRef(
  fact: JudgedMemoryFact,
  quote: string,
  source: string,
  pinned: ReadonlySet<string> | null,
): { readonly ok: true; readonly targetRef: string | null } | { readonly ok: false } {
  const { targetRef, temporalScope } = fact;
  if (targetRef === undefined) {
    // Omitted scope is ambiguous. A cycle-wide exception requires an explicit
    // "default" declaration, never an implicit 14-day space-wide override.
    if (temporalScope === "current_period_exception" && !fact.until && !fact.calendarWindow) return { ok: false };
    return { ok: true, targetRef: null };
  }
  if (temporalScope !== "current_period_exception" && temporalScope !== "draft_status") return { ok: false };
  const normalized = normalizeMemoryTargetRef(targetRef);
  if (!normalized) return { ok: false };
  const key = normalized.toLowerCase();
  if (pinned && !pinned.has(key)) return { ok: false };
  const raw = targetRef.trim();
  if (key === normalizeMemoryTargetRefKey(quote) || !containsWholeIdentifier(source, quote, raw) ||
      !hasExplicitIdentifierStructureInSource(raw, quote)) return { ok: false };
  return { ok: true, targetRef: normalized };
}

/**
 * Validates an untrusted model memory judgment strictly (schema, verbatim source grounding,
 * role scope constraints, local calendar validity bounds, concrete target-ref grounding, and
 * length/count budgets) and converts verified entries into a `B2PostTurnDistillPlan` without
 * any keyword or regex re-judging.
 * Missing, empty, malformed, or invalid judgments fail closed with an empty plan.
 */
export function planJudgedPostTurnDistillation(input: JudgedPostTurnDistillInput): B2PostTurnDistillPlan {
  const parsed = parseRawJudgment(input.judgment);
  if (!parsed) return emptyB2PostTurnDistillPlan();

  const nowMs = typeof input.nowMs === "number" && Number.isFinite(input.nowMs) ? input.nowMs : Date.now();
  const maxSegments =
    input.maxSegments !== undefined && Number.isFinite(input.maxSegments)
      ? Math.max(0, Math.floor(input.maxSegments))
      : 6;
  const maxSegmentChars =
    input.maxSegmentChars !== undefined && Number.isFinite(input.maxSegmentChars)
      ? Math.max(0, Math.floor(input.maxSegmentChars))
      : 1_500;
  const maxTotalChars =
    input.maxTotalChars !== undefined && Number.isFinite(input.maxTotalChars)
      ? Math.max(0, Math.floor(input.maxTotalChars))
      : 4_000;
  const exceptionValidityMs = Math.max(
    60_000,
    input.exceptionValidityMs !== undefined && Number.isFinite(input.exceptionValidityMs)
      ? input.exceptionValidityMs
      : DEFAULT_EXCEPTION_VALIDITY_MS,
  );
  const draftValidityMs = Math.max(
    60_000,
    input.draftValidityMs !== undefined && Number.isFinite(input.draftValidityMs)
      ? input.draftValidityMs
      : DEFAULT_DRAFT_STATUS_VALIDITY_MS,
  );

  if (maxSegments === 0 || maxSegmentChars === 0 || maxTotalChars === 0) {
    return emptyB2PostTurnDistillPlan();
  }

  const rawUserPrompt = typeof input.userPrompt === "string" ? input.userPrompt : "";
  const rawAssistantReply = typeof input.assistantReply === "string" ? input.assistantReply : "";

  const pinned = input.trustedTargetRefs === undefined ? null :
    new Set(input.trustedTargetRefs.map(normalizeMemoryTargetRefKey).filter((key): key is string => key !== null));

  const candidates: B2DistilledCandidate[] = [];
  const commitments: DistilledCommitmentDraft[] = [];
  const userPicked: string[] = [];
  const assistantPicked: string[] = [];
  const seenFactNorm = new Set<string>();
  const seenCommitmentNorm = new Set<string>();
  let totalChars = 0;

  for (const fact of parsed.facts) {
    if (candidates.length >= maxSegments) break;
    if (!isAllowedScopeForRole(fact.sourceRole, fact.temporalScope)) continue;

    const validity = resolveJudgedValidityWindow({
      temporalScope: fact.temporalScope,
      until: fact.until,
      calendarWindow: fact.calendarWindow,
      nowMs,
      timeZone: input.timeZone,
      exceptionValidityMs,
      draftValidityMs,
    });
    if (!validity.ok) continue;

    const quote = fact.evidenceQuote.trim();
    if (!quote || !HAS_LETTER_OR_DIGIT_RX.test(quote)) continue;
    if (quote.length > maxSegmentChars) continue;

    const sourceText = fact.sourceRole === "assistant_reply" ? rawAssistantReply : rawUserPrompt;
    if (!sourceText || !sourceText.includes(quote)) continue;
    if (fact.sourceRole === "user_prompt" && isQuoteOptedOutInUserPrompt(rawUserPrompt, quote)) {
      continue;
    }

    const targetCheck = resolveVerifiedJudgedTargetRef(fact, quote, sourceText, pinned);
    if (!targetCheck.ok) continue;

    const normKey = `${fact.sourceRole}:${targetCheck.targetRef?.toLowerCase() ?? ""}:${quote.normalize("NFKC").toLowerCase()}`;
    if (seenFactNorm.has(normKey)) continue;

    const cost = quote.length + (totalChars > 0 ? 1 : 0);
    if (totalChars + cost > maxTotalChars) continue;

    seenFactNorm.add(normKey);
    totalChars += cost;

    const rationale = fact.rationale?.trim() ? fact.rationale.trim() : null;
    candidates.push(
      buildB2PostTurnCandidate({
        text: quote,
        sourceRole: fact.sourceRole,
        temporalScope: fact.temporalScope,
        nowMs,
        validFromMs: validity.validFromMs,
        validUntilMs: validity.validUntilMs,
        isCalendarWindow: validity.isCalendarWindow,
        targetRef: targetCheck.targetRef,
        revertCondition: null,
        rationale,
        extraTags: input.extraTags,
      }),
    );

    if (fact.sourceRole === "user_prompt") {
      userPicked.push(quote);
    } else {
      assistantPicked.push(quote);
    }
  }

  for (const item of parsed.commitments ?? []) {
    if (commitments.length >= maxSegments) break;
    const quote = item.evidenceQuote.trim();
    if (!quote || !HAS_LETTER_OR_DIGIT_RX.test(quote)) continue;
    if (quote.length > maxSegmentChars) continue;
    if (!rawUserPrompt || !rawUserPrompt.includes(quote)) continue;
    if (isQuoteOptedOutInUserPrompt(rawUserPrompt, quote)) continue;

    let verifiedCounterparty: string | undefined;
    if (item.counterparty !== undefined) {
      const cp = item.counterparty.trim();
      if (!cp || !HAS_LETTER_OR_DIGIT_RX.test(cp) || cp === quote || !rawUserPrompt.includes(cp)) {
        continue;
      }
      verifiedCounterparty = cp;
    }

    const title = quote.replace(/\s+/g, " ").trim().slice(0, 200);
    if (title.length < 3) continue;

    const normKey = `${item.direction}:${quote.normalize("NFKC").toLowerCase()}`;
    if (seenCommitmentNorm.has(normKey)) continue;

    const coveredByUserPicked = userPicked.some((u) => u.includes(quote));
    if (!coveredByUserPicked) {
      const cost = quote.length + (totalChars > 0 ? 1 : 0);
      if (totalChars + cost > maxTotalChars) continue;
      totalChars += cost;
      userPicked.push(quote);
    }

    seenCommitmentNorm.add(normKey);
    commitments.push({
      title,
      direction: item.direction,
      ...(verifiedCounterparty ? { counterparty: verifiedCounterparty } : {}),
      description: quote.slice(0, 600),
    });
  }

  if (candidates.length === 0 && commitments.length === 0) {
    return emptyB2PostTurnDistillPlan();
  }

  return finalizeB2PostTurnDistillPlan({
    candidates,
    commitments,
    userPicked,
    assistantPicked,
  });
}
