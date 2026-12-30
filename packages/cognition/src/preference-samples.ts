import crypto from "node:crypto";
import { CompartmentIdSchema, IdSchema, SpaceIdSchema } from "../../contracts/src/common.ts";
import {
  PREFERENCE_DIMENSION_LEVELS,
  PREFERENCE_DIMENSIONS,
  PreferenceDimensionSchema,
  PreferenceSampleSetSchema,
} from "../../contracts/src/v03-cognition.ts";
import type {
  ComparisonSample,
  PreferenceDimension,
  PreferenceSampleSet,
} from "../../contracts/src/v03-cognition.ts";
import type { MemoryProjectionStore, ProjectedMemoryEntry } from "../../memory/src/index.ts";
import { detectPreferredLocale } from "./bilingual-tokens.ts";
import { DEFAULT_CORE_POINT, DIMENSION_SPECS_BY_LOCALE } from "./preference-sample-specs.ts";
import { createLivingSynthesis, reviseSynthesis, type LivingSynthesisStore } from "./synthesis.ts";

export type { ComparisonSample, PreferenceDimension, PreferenceSampleSet };

const FORBIDDEN_UNTRUSTED_AUTH_FIELDS = new Set([
  "isHuman",
  "humanStated",
  "userStated",
  "selfStated",
  "bypassAuth",
  "authenticated",
  "provenance",
]);

export class PreferenceValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PreferenceValidationError";
  }
}

export class PreferenceAuthError extends Error {
  constructor(message: string) {
    super(`PreferenceAuthError: ${message}`);
    this.name = "PreferenceAuthError";
  }
}

export interface CallerAuthVerificationResult {
  ok: boolean;
  actorId?: string;
  principal?: string;
  isHuman?: boolean;
  allowedSpaceIds?: readonly string[] | null;
}

export type PreferenceCallerAuthenticator<TCredentials = unknown> = (
  credentials: TCredentials,
) => Promise<CallerAuthVerificationResult> | CallerAuthVerificationResult;

export interface VerifiedPreferenceCaller {
  readonly actorId: string;
  readonly principal: string;
  readonly isHuman: true;
  readonly allowedSpaceIds: readonly string[] | null;
}

function assertNoForgedClientFlags(obj: unknown, label: string): void {
  if (!obj || typeof obj !== "object") return;
  for (const key of Object.keys(obj as Record<string, unknown>)) {
    if (FORBIDDEN_UNTRUSTED_AUTH_FIELDS.has(key)) {
      throw new PreferenceAuthError(
        `Untrusted client auth/provenance field '${key}' is forbidden in ${label}; derive identity strictly from bound server authenticator`,
      );
    }
  }
}

const AMBIGUOUS_FEEDBACK_PATTERNS: ReadonlyArray<{ rx: RegExp; dimension: PreferenceDimension; cue: string }> = [
  { rx: /(?:too\s+long|too\s+short|wordy|verbose|brief|concise|太长|太啰嗦|太简略|信息密度)/i, dimension: "density", cue: "density" },
  { rx: /(?:too\s+soft|too\s+blunt|beat\s+around|direct|委婉|太冲|直白|绕弯子|直接说)/i, dimension: "directness", cue: "directness" },
  { rx: /(?:tone|stiff|formal|casual|robotic|语气|太生硬|太官方|太客气|口吻)/i, dimension: "tone", cue: "tone" },
  { rx: /(?:layout|format|structure|bullets?|table|散乱|结构|排版|条理|分点)/i, dimension: "structure", cue: "structure" },
  { rx: /(?:doesn't\s+feel\s+right|not\s+quite|something\s+off|哪里不对|怪怪的|不对味|说不清|总觉得差)/i, dimension: "directness", cue: "ambiguous_feedback" },
];

export function shouldOfferComparisonSamples(feedbackText: string): {
  shouldOffer: boolean;
  suggestedDimension: PreferenceDimension;
  matchedCues: string[];
} {
  const cleaned = feedbackText.trim();
  if (!cleaned) {
    return { shouldOffer: false, suggestedDimension: "density", matchedCues: [] };
  }
  const matchedCues: string[] = [];
  let suggestedDimension: PreferenceDimension = "density";
  for (const p of AMBIGUOUS_FEEDBACK_PATTERNS) {
    if (p.rx.test(cleaned)) {
      if (matchedCues.length === 0) suggestedDimension = p.dimension;
      matchedCues.push(p.cue);
    }
  }
  return { shouldOffer: matchedCues.length > 0, suggestedDimension, matchedCues };
}

export interface BuildComparisonSamplesInput {
  id?: string;
  spaceId: string;
  compartmentId: string;
  dimension: PreferenceDimension;
  promptContext: string;
  topic?: string;
  corePoint?: string;
  feedbackText?: string;
  spaceName?: string;
  locale?: "zh" | "en";
  sampleCount?: 2 | 3;
  nowMs?: number;
}

/**
 * Preference Calibration Single-Dimension Contrast Sample Builder (`F-01.09`):
 * Produces 2-3 comparison samples varying STRICTLY ONE dimension while holding the other 3 axes fixed.
 */
export function buildComparisonSamples(input: BuildComparisonSamplesInput): PreferenceSampleSet {
  const spaceId = SpaceIdSchema.parse(input.spaceId);
  const compartmentId = CompartmentIdSchema.parse(input.compartmentId);
  const dimension = PreferenceDimensionSchema.parse(input.dimension);
  const count = input.sampleCount ?? 3;
  if (count !== 2 && count !== 3) {
    throw new PreferenceValidationError(`sampleCount must be 2 or 3, got ${String(count)}`);
  }

  const promptContext = input.promptContext.trim();
  if (!promptContext) throw new PreferenceValidationError("promptContext must be non-empty");
  const locale = detectPreferredLocale(
    [input.spaceName ?? "", input.feedbackText ?? "", input.topic ?? "", input.corePoint ?? "", promptContext].join("\n"),
    input.locale,
  );
  const specs = DIMENSION_SPECS_BY_LOCALE[locale];
  const topic = (input.topic?.trim() || promptContext).slice(0, 120);
  const corePoint = (input.corePoint?.trim() || DEFAULT_CORE_POINT[locale]).slice(0, 280);

  const fixedAxes: Record<string, string> = {};
  for (const dim of PREFERENCE_DIMENSIONS) {
    if (dim !== dimension) fixedAxes[dim] = specs[dim].defaultFixedValue;
  }

  const spec = specs[dimension];
  const selectedVariants = count === 2 ? [spec.variants[0], spec.variants[2]] : spec.variants;
  const setId = input.id ? IdSchema.parse(input.id) : `pset_${crypto.randomUUID().slice(0, 12)}`;
  const samples: ComparisonSample[] = selectedVariants.map((v, idx) => ({
    id: `smp_${setId.slice(-8)}_${idx + 1}`,
    label: v.label,
    dimension,
    level: v.level,
    text: v.render(topic, corePoint),
    dimensionSummary: v.summary,
  }));

  return PreferenceSampleSetSchema.parse({
    id: setId,
    spaceId,
    compartmentId,
    dimension,
    fixedAxes,
    promptContext,
    samples,
    createdAtMs: input.nowMs ?? Date.now(),
  });
}

export type PreferencePromotionMode = "trial" | "immediate";
export type PreferencePromotionStatus = "trial" | "promoted";

export const PREFERENCE_TRIAL_RECURRENCE_THRESHOLD = 2;

export interface RecordSampleChoicePayload {
  chosenSampleId: string;
  userRemark?: string;
  /** Dual-speed anti-overfitting mode: defaults to `"trial"` (`L1`, `pinned: false`) rather than polluting `L0 + pinned`. */
  promotionMode?: PreferencePromotionMode;
  /** Explicit contexts where this preference applies (stored on trial & promoted rules). */
  applicableConditions?: readonly string[];
  /** Explicit exclusion boundaries where this preference should NOT apply. */
  exclusionBoundaries?: readonly string[];
  /** Explicit user confirmation ("apply permanently from now on") allowing immediate `L0 + pinned` promotion. */
  explicitPermanentConfirm?: boolean;
}

export interface RecordSampleChoiceResult {
  memoryEntry: ProjectedMemoryEntry;
  chosenSample: ComparisonSample;
  dimension: PreferenceDimension;
  recordedProvenance: "self_stated";
  actorId: string;
  promotionStatus: PreferencePromotionStatus;
  recurrenceCount: number;
  applicableConditions: string[];
  exclusionBoundaries: string[];
}

export interface PromoteTrialPreferenceInput {
  readonly spaceId: string;
  readonly compartmentId: string;
  readonly dimension: PreferenceDimension;
  readonly level: string;
  readonly recurrenceCount?: number;
  readonly explicitPermanentConfirm?: boolean;
  readonly applicableConditions?: readonly string[];
  readonly exclusionBoundaries?: readonly string[];
  readonly userRemark?: string;
  readonly evidenceQuote?: string;
  readonly sourceRef?: string;
  readonly actorId?: string;
  readonly nowMs?: number;
}

export interface PromoteTrialPreferenceResult {
  readonly promoted: boolean;
  readonly status: PreferencePromotionStatus;
  readonly recurrenceCount: number;
  readonly memoryEntry: ProjectedMemoryEntry;
  readonly synthesisRevision?: number;
  readonly reason: string;
}

export interface PreferenceRecorderOptions<TCredentials = unknown> {
  /** Trusted server-side authenticator bound ONCE at daemon/runtime startup. */
  authenticator: PreferenceCallerAuthenticator<TCredentials>;
  memoryStore: Pick<MemoryProjectionStore, "upsertEntry"> &
    Partial<Pick<MemoryProjectionStore, "getLineageHistory">>;
  synthesisStore?: LivingSynthesisStore;
  nowMs?: () => number;
}

export interface PreferenceRecorder<TCredentials = unknown> {
  authorizeCaller(credentials: TCredentials): Promise<VerifiedPreferenceCaller>;
  recordSampleChoice(input: {
    sampleSet: PreferenceSampleSet;
    choice: RecordSampleChoicePayload;
    caller: VerifiedPreferenceCaller;
    layer?: "L0" | "L1";
    nowMs?: number;
  }): RecordSampleChoiceResult;
  promoteTrialPreference(input: {
    spaceId: string;
    compartmentId: string;
    dimension: PreferenceDimension;
    level: string;
    caller: VerifiedPreferenceCaller;
    recurrenceCount?: number;
    explicitPermanentConfirm?: boolean;
    applicableConditions?: readonly string[];
    exclusionBoundaries?: readonly string[];
    userRemark?: string;
    evidenceQuote?: string;
    sourceRef?: string;
    nowMs?: number;
  }): PromoteTrialPreferenceResult;
  /** Evicts in-memory trial counters for a shredded space (0-byte Forget hygiene). */
  purgeSpace(spaceId: string): number;
  /** Resets in-memory trial counters for one dimension (or all dimensions) when a trial/promoted memory is retracted. */
  resetDimension?(spaceId: string, dimension?: string): number;
}

function sanitizeBoundaryList(values: readonly string[] | undefined): string[] {
  if (!values || values.length === 0) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of values) {
    const cleaned = raw.replace(/\s+/g, " ").trim().slice(0, 160);
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    out.push(cleaned);
    if (out.length >= 6) break;
  }
  return out;
}

function parseTrialCountFromEntry(entry: ProjectedMemoryEntry | undefined, level: string): number {
  if (!entry || entry.lifecycleState === "archived") return 0;
  const levelTag = `level:${level}`;
  if (!entry.tags.includes(levelTag)) return 0;
  for (const tag of entry.tags) {
    const m = /^trial:count:(\d+)$/.exec(tag);
    if (m?.[1]) return Math.max(1, Number(m[1]));
  }
  return 1;
}

function formatScopeClauses(applicable: readonly string[], exclusions: readonly string[]): string {
  const parts: string[] = [];
  if (applicable.length > 0) parts.push(`Applicable when: ${applicable.join("; ")}.`);
  if (exclusions.length > 0) parts.push(`Exclude when: ${exclusions.join("; ")}.`);
  return parts.join(" ");
}

export function extractPreferenceDimensionFromTags(tags?: readonly string[]): PreferenceDimension | null {
  for (const raw of tags ?? []) {
    const t = raw.trim();
    if (!t.startsWith("dimension:")) continue;
    const parsed = PreferenceDimensionSchema.safeParse(t.slice("dimension:".length));
    if (parsed.success) return parsed.data;
  }
  return null;
}

function syncPromotedPreferenceToSynthesis(
  synthesisStore: LivingSynthesisStore,
  params: {
    spaceId: string;
    compartmentId: string;
    dimension: PreferenceDimension;
    level: string;
    content: string;
    evidenceQuote: string;
    supportingMemoryId: string;
    nowMs: number;
  },
): number {
  const latest = synthesisStore.getLatest(params.spaceId);
  const lineId = `ln_pref_${crypto.randomUUID().slice(0, 12)}`;
  const lineText = `Style preference (${params.dimension}=${params.level}): ${params.content}`.slice(0, 500);
  if (!latest) {
    const created = createLivingSynthesis({
      spaceId: params.spaceId,
      compartmentId: params.compartmentId,
      nowMs: params.nowMs,
      sections: {
        goalAndJudgment: [
          {
            id: lineId,
            text: lineText,
            evidenceQuote: params.evidenceQuote.slice(0, 500),
            humanStated: true,
          },
        ],
      },
    });
    return synthesisStore.save(created, {
      supportingMemoryIdsByLineId: { [lineId]: [params.supportingMemoryId] },
    }).revision;
  }
  const revised = reviseSynthesis(latest, {
    expectedBaseRevision: latest.revision,
    nowMs: params.nowMs,
    operations: [
      {
        op: "add",
        section: "goalAndJudgment",
        id: lineId,
        text: lineText,
        evidenceQuote: params.evidenceQuote.slice(0, 500),
        humanStated: true,
      },
    ],
  });
  return synthesisStore.save(revised.synthesis, {
    supportingMemoryIdsByLineId: { [lineId]: [params.supportingMemoryId] },
  }).revision;
}

/**
 * Promotes a trial-mode preference sample (`L1`, `pinned: false`) to durable `L0 + pinned`
 * (and optionally syncs to `LivingSynthesis`) ONLY once cross-turn recurrence reaches `>= 2`
 * or the human explicitly confirms permanent adoption (`explicitPermanentConfirm: true`).
 */
export function promoteTrialPreference(
  deps: {
    memoryStore: Pick<MemoryProjectionStore, "upsertEntry"> &
      Partial<Pick<MemoryProjectionStore, "getLineageHistory">>;
    synthesisStore?: LivingSynthesisStore;
    nowMs?: () => number;
  },
  input: PromoteTrialPreferenceInput,
): PromoteTrialPreferenceResult {
  const spaceId = SpaceIdSchema.parse(input.spaceId);
  const compartmentId = CompartmentIdSchema.parse(input.compartmentId);
  const dimension = PreferenceDimensionSchema.parse(input.dimension);
  const level = input.level.trim();
  if (!PREFERENCE_DIMENSION_LEVELS[dimension].includes(level)) {
    throw new PreferenceValidationError(`Invalid level '${level}' for dimension '${dimension}'`);
  }

  const lineageId = `pref_${spaceId}_${dimension}`;
  const history = deps.memoryStore.getLineageHistory?.(lineageId) ?? [];
  const head = history.length > 0 ? history[history.length - 1] : undefined;
  const priorCount = parseTrialCountFromEntry(head, level);
  const recurrenceCount = Math.max(
    1,
    Math.floor(input.recurrenceCount ?? (priorCount > 0 ? priorCount + 1 : 1)),
  );
  const shouldPromote =
    input.explicitPermanentConfirm === true || recurrenceCount >= PREFERENCE_TRIAL_RECURRENCE_THRESHOLD;
  const applicable = sanitizeBoundaryList(input.applicableConditions);
  const exclusions = sanitizeBoundaryList(input.exclusionBoundaries);
  const scopeText = formatScopeClauses(applicable, exclusions);
  const nowMs = input.nowMs ?? deps.nowMs?.() ?? Date.now();
  const actorId = input.actorId?.trim() || "human:owner";
  const remark = input.userRemark?.trim();

  const content = [
    `Prefer '${level}' for ${dimension}.`,
    ...(scopeText ? [scopeText] : []),
    ...(remark ? [`Note: ${remark.slice(0, 300)}`] : []),
  ].join(" ");
  const evidenceQuote = (
    input.evidenceQuote?.trim() ||
    [
      `Preference ${shouldPromote ? "promoted" : "trial"} by ${actorId} on ${dimension}=${level} (count=${recurrenceCount}${input.explicitPermanentConfirm ? ", explicitPermanentConfirm=true" : ""})`,
      ...(scopeText ? [scopeText] : []),
      ...(remark ? [`User remark: "${remark.slice(0, 300)}"`] : []),
    ].join(" ")
  ).slice(0, 1500);

  const entry = deps.memoryStore.upsertEntry({
    lineageId,
    compartmentId,
    scope: "space",
    spaceId,
    layer: shouldPromote ? "L0" : "L1",
    title: `Space style preference: ${dimension} = ${level}`,
    content,
    provenance: "stated",
    worldScope: "real",
    evidenceQuote,
    sourceRef: input.sourceRef ?? `pref_promotion:${dimension}:${level}`,
    confidence: shouldPromote ? 0.96 : 0.88,
    pinned: shouldPromote,
    tags: [
      "preference",
      "preference_sample",
      "provenance:self_stated",
      shouldPromote ? "preference:promoted" : "preference:trial",
      `trial:count:${recurrenceCount}`,
      `dimension:${dimension}`,
      `level:${level}`,
      ...(applicable.length > 0 ? ["preference:scoped_conditions"] : []),
      ...(exclusions.length > 0 ? ["preference:has_exclusions"] : []),
    ],
    recordedAtMs: nowMs,
  });

  let synthesisRevision: number | undefined;
  if (shouldPromote && deps.synthesisStore) {
    synthesisRevision = syncPromotedPreferenceToSynthesis(deps.synthesisStore, {
      spaceId,
      compartmentId,
      dimension,
      level,
      content,
      evidenceQuote,
      supportingMemoryId: entry.id,
      nowMs,
    });
  }

  return {
    promoted: shouldPromote,
    status: shouldPromote ? "promoted" : "trial",
    recurrenceCount,
    memoryEntry: entry,
    ...(synthesisRevision !== undefined ? { synthesisRevision } : {}),
    reason: shouldPromote
      ? input.explicitPermanentConfirm
        ? "Promoted to L0 + pinned via explicit user confirmation"
        : `Promoted to L0 + pinned after cross-turn recurrence (${recurrenceCount} >= ${PREFERENCE_TRIAL_RECURRENCE_THRESHOLD})`
      : `Remained in L1 trial scope (recurrenceCount=${recurrenceCount} < ${PREFERENCE_TRIAL_RECURRENCE_THRESHOLD}); confirm permanently or repeat across turns to promote`,
  };
}

/**
 * Binds a trusted server authenticator once at startup and tracks verified human caller tokens
 * in a closure-private WeakSet (immune to Symbol copying, shallow cloning, or inline authenticator forging).
 */
export function createPreferenceRecorder<TCredentials = unknown>(
  opts: PreferenceRecorderOptions<TCredentials>,
): PreferenceRecorder<TCredentials> {
  if (typeof opts.authenticator !== "function") {
    throw new PreferenceValidationError("authenticator function is required");
  }
  const mintedCallers = new WeakSet<VerifiedPreferenceCaller>();
  const trialCounts = new Map<string, number>();
  const nowClock = opts.nowMs ?? (() => Date.now());

  return {
    async authorizeCaller(credentials: TCredentials): Promise<VerifiedPreferenceCaller> {
      const result = await opts.authenticator(credentials);
      if (!result || result.ok !== true) {
        throw new PreferenceAuthError("Caller authentication failed");
      }
      if (result.isHuman !== true) {
        throw new PreferenceAuthError("Only authenticated human callers may record self-stated space preferences");
      }
      const actorId = result.actorId?.trim() || (result.principal ? `human:${result.principal.trim()}` : "");
      if (!actorId) {
        throw new PreferenceAuthError("Authenticated caller identity is missing actorId/principal");
      }
      const allowedSpaceIds =
        result.allowedSpaceIds === undefined || result.allowedSpaceIds === null
          ? null
          : Object.freeze([...new Set(result.allowedSpaceIds.map((s) => SpaceIdSchema.parse(s)))]);

      const token: VerifiedPreferenceCaller = Object.freeze({
        actorId: IdSchema.parse(actorId),
        principal: (result.principal ?? actorId).trim(),
        isHuman: true as const,
        allowedSpaceIds,
      });
      mintedCallers.add(token);
      return token;
    },

    recordSampleChoice(input): RecordSampleChoiceResult {
      assertNoForgedClientFlags(input.choice, "choice");
      assertNoForgedClientFlags(input, "recordSampleChoice input");

      if (!input.caller || typeof input.caller !== "object" || !mintedCallers.has(input.caller)) {
        throw new PreferenceAuthError(
          "Invalid, cloned, or unverified caller token; obtain token from this recorder's bound authorizeCaller",
        );
      }
      const sampleSet = PreferenceSampleSetSchema.parse(input.sampleSet);
      const caller = input.caller;
      if (caller.allowedSpaceIds !== null && !caller.allowedSpaceIds.includes(sampleSet.spaceId)) {
        throw new PreferenceAuthError(
          `Caller '${caller.actorId}' is not authorized to write preferences to space '${sampleSet.spaceId}'`,
        );
      }

      const chosen = sampleSet.samples.find((s) => s.id === input.choice.chosenSampleId);
      if (!chosen) {
        throw new PreferenceValidationError(
          `Chosen sample '${input.choice.chosenSampleId}' does not belong to sample set '${sampleSet.id}'`,
        );
      }

      const remark = input.choice.userRemark?.trim();
      const applicableConditions = sanitizeBoundaryList(input.choice.applicableConditions);
      const exclusionBoundaries = sanitizeBoundaryList(input.choice.exclusionBoundaries);
      const scopeText = formatScopeClauses(applicableConditions, exclusionBoundaries);
      const lineageId = `pref_${sampleSet.spaceId}_${sampleSet.dimension}`;
      const trialKey = `${lineageId}:${chosen.level}`;
      const hasStoreHistory = typeof opts.memoryStore.getLineageHistory === "function";
      const history = hasStoreHistory ? opts.memoryStore.getLineageHistory!(lineageId) : [];
      const priorFromStore = parseTrialCountFromEntry(history[history.length - 1], chosen.level);
      const priorCount = hasStoreHistory ? priorFromStore : Math.max(priorFromStore, trialCounts.get(trialKey) ?? 0);
      const recurrenceCount = priorCount + 1;
      trialCounts.set(trialKey, recurrenceCount);

      const requestedMode: PreferencePromotionMode =
        input.choice.explicitPermanentConfirm === true
          ? "immediate"
          : (input.choice.promotionMode ?? "trial");
      const promoted =
        requestedMode === "immediate" || recurrenceCount >= PREFERENCE_TRIAL_RECURRENCE_THRESHOLD;
      // R1-M5: Unpromoted trial choices stay strictly locked in L1 regardless of caller-supplied layer hint.
      const targetLayer: "L0" | "L1" = promoted ? (input.layer ?? "L0") : "L1";
      const pinned = promoted;

      const excerpt = chosen.text.replace(/\s+/g, " ").trim().slice(0, 420);
      const evidenceQuote = [
        `Preference sample choice by ${caller.actorId} on ${sampleSet.dimension}=${chosen.level} (${chosen.label}):`,
        `"${excerpt}"`,
        ...(scopeText ? [scopeText] : []),
        ...(remark ? [`User remark: "${remark.slice(0, 300)}"`] : []),
      ].join(" ");

      const baseContent = `Prefer '${chosen.level}' for ${sampleSet.dimension} (${chosen.dimensionSummary}) while keeping ${Object.entries(sampleSet.fixedAxes).map(([k, v]) => `${k}=${v}`).join(", ")}.`;
      const content = scopeText ? `${baseContent} ${scopeText}` : baseContent;
      const recordedAtMs = input.nowMs ?? nowClock();

      const entry = opts.memoryStore.upsertEntry({
        lineageId,
        compartmentId: sampleSet.compartmentId,
        scope: "space",
        spaceId: sampleSet.spaceId,
        layer: targetLayer,
        title: `Space style preference: ${sampleSet.dimension} = ${chosen.level}`,
        content,
        provenance: "stated",
        worldScope: "real",
        evidenceQuote: evidenceQuote.slice(0, 1500),
        sourceRef: `pref_sample_set:${sampleSet.id}:${chosen.id}`,
        confidence: promoted ? 0.96 : 0.88,
        pinned,
        tags: [
          "preference",
          "preference_sample",
          "provenance:self_stated",
          promoted ? "preference:promoted" : "preference:trial",
          `trial:count:${recurrenceCount}`,
          `dimension:${sampleSet.dimension}`,
          `level:${chosen.level}`,
          ...(applicableConditions.length > 0 ? ["preference:scoped_conditions"] : []),
          ...(exclusionBoundaries.length > 0 ? ["preference:has_exclusions"] : []),
        ],
        recordedAtMs,
      });

      if (promoted && opts.synthesisStore) {
        syncPromotedPreferenceToSynthesis(opts.synthesisStore, {
          spaceId: sampleSet.spaceId,
          compartmentId: sampleSet.compartmentId,
          dimension: sampleSet.dimension,
          level: chosen.level,
          content,
          evidenceQuote,
          supportingMemoryId: entry.id,
          nowMs: recordedAtMs,
        });
      }

      return {
        memoryEntry: entry,
        chosenSample: chosen,
        dimension: sampleSet.dimension,
        recordedProvenance: "self_stated",
        actorId: caller.actorId,
        promotionStatus: promoted ? "promoted" : "trial",
        recurrenceCount,
        applicableConditions,
        exclusionBoundaries,
      };
    },

    promoteTrialPreference(input): PromoteTrialPreferenceResult {
      assertNoForgedClientFlags(input, "promoteTrialPreference input");
      if (!input.caller || typeof input.caller !== "object" || !mintedCallers.has(input.caller)) {
        throw new PreferenceAuthError(
          "Invalid, cloned, or unverified caller token; obtain token from this recorder's bound authorizeCaller",
        );
      }
      const spaceId = SpaceIdSchema.parse(input.spaceId);
      if (input.caller.allowedSpaceIds !== null && !input.caller.allowedSpaceIds.includes(spaceId)) {
        throw new PreferenceAuthError(
          `Caller '${input.caller.actorId}' is not authorized to promote preferences in space '${spaceId}'`,
        );
      }
      const res = promoteTrialPreference(
        { memoryStore: opts.memoryStore, synthesisStore: opts.synthesisStore, nowMs: nowClock },
        {
          spaceId,
          compartmentId: input.compartmentId,
          dimension: input.dimension,
          level: input.level,
          recurrenceCount: input.recurrenceCount,
          explicitPermanentConfirm: input.explicitPermanentConfirm,
          applicableConditions: input.applicableConditions,
          exclusionBoundaries: input.exclusionBoundaries,
          userRemark: input.userRemark,
          evidenceQuote: input.evidenceQuote,
          sourceRef: input.sourceRef,
          actorId: input.caller.actorId,
          nowMs: input.nowMs,
        },
      );
      trialCounts.set(`pref_${spaceId}_${input.dimension}:${input.level.trim()}`, res.recurrenceCount);
      return res;
    },

    purgeSpace(spaceId: string): number {
      const prefix = `pref_${spaceId}_`;
      let removed = 0;
      for (const key of [...trialCounts.keys()]) {
        if (key.startsWith(prefix)) {
          trialCounts.delete(key);
          removed += 1;
        }
      }
      return removed;
    },

    resetDimension(spaceId: string, dimension?: string): number {
      const prefix = dimension ? `pref_${spaceId}_${dimension.trim()}:` : `pref_${spaceId}_`;
      let removed = 0;
      for (const key of [...trialCounts.keys()]) {
        if (key.startsWith(prefix)) {
          trialCounts.delete(key);
          removed += 1;
        }
      }
      return removed;
    },
  };
}
