import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  buildComparisonSamples, buildFolderIcebreakerProposal, buildReflectionDigest,
  computeDimensionOverlap, DEFAULT_TENSION_SILENCE_THRESHOLD, detectPreferredLocale,
  getNeighborWeight, inferStructuralProfile, PREDICATE_ONTOLOGY, PreferenceAuthError,
  PreferenceValidationError, shouldOfferComparisonSamples,
  type IcebreakerAnchor, type IcebreakerFileCategory, type RecordSampleChoiceResult,
} from "../../../../packages/cognition/src/index.ts";
import type { FolderManifestEntry, LivingSynthesis, PreferenceDimension, PreferenceSampleSet, Space, TensionPredicate } from "../../../../packages/contracts/src/index.ts";
import type { NoteBlockDraft } from "../../../../packages/notes/src/index.ts";
import { PlainFolderPort } from "../../../../packages/ports/src/fs/index.ts";
import { getPatternOnlyLeakFirewall, type OutboundLeakFirewall } from "../../../../packages/secrets/src/index.ts";
import { hasForbiddenPrefField } from "../routes/cognition-preferences.ts";
import { deriveActorId, isIsolatedCompartmentId, isUnrestrictedHuman, resolveAuthorizedSpaceId } from "../routes/helpers.ts";
import { isSpaceCompartmentShredded } from "../runtime/basis.ts";
import { collectExcludedTensionCompartmentIds, collectLiveMemoryExclusions } from "../runtime/bot-turn.ts";
import { getCallerSpaceScanner } from "../runtime/tools.ts";
import { inspectSensitiveWritePayload, resolveSensitiveWriteFirewall } from "../security/sensitive-write-guard.ts";
import { resolveBackgroundCognitionBudgetStore } from "../stores/background-cognition-budget.ts";
import { resolveCognitionQueries } from "../stores/cognition-queries.ts";
import type { AuthSecurityDeps, DaemonAuthContext, DaemonAuthRequest, RouteMemoryWikiDeps, RouteNotesDeps, RouteStorageCoreDeps } from "../types.ts";

export type CognitionOnboardingDeps = Pick<RouteStorageCoreDeps, "kernel" | "store" | "nowMs"> &
  Pick<AuthSecurityDeps, "kekManager"> &
  Partial<Pick<AuthSecurityDeps, "leakFirewall" | "getLeakFirewallForAuth" | "getLeakFirewallForSpace" | "scanner" | "getScannerForSpace">> &
  Pick<RouteMemoryWikiDeps, "memoryStore" | "cognitionQueries" | "commitmentStore" | "preferenceRecorder" | "synthesisStore" | "tensionStore" | "backgroundCognitionBudgetStore"> &
  Pick<RouteNotesDeps, "noteStore">;

export class CognitionOnboardingError extends Error {
  readonly status: 400 | 403 | 404 | 409 | 410 | 422;
  readonly code: string;
  constructor(status: 400 | 403 | 404 | 409 | 410 | 422, code: string, message: string) {
    super(`${code}: ${message}`);
    this.name = "CognitionOnboardingError"; this.status = status; this.code = code;
  }
}

export interface CrossSpaceAnalogyItem {
  readonly sourceKind: "tension_card" | "memory" | "wiki" | "note";
  readonly sourceSpaceId: string; readonly sourceSpaceName: string; readonly sourceRef: string;
  readonly memoryId?: string; readonly noteId?: string; readonly tensionCardId?: string;
  readonly predicate: TensionPredicate; readonly structuralPattern: string;
  readonly evidenceQuote: string; readonly relevanceReason: string; readonly score: number;
}
export interface QueryCrossSpaceAnalogiesResult {
  readonly spaceId: string; readonly queryPredicates: readonly TensionPredicate[];
  readonly analogies: readonly CrossSpaceAnalogyItem[]; readonly silent: boolean;
  readonly scannedSpacesCount: number; readonly filteredSensitiveCount: number;
}
export interface PeriodicReviewResult {
  readonly spaceId: string; readonly budgetStatus: "completed" | "skipped_budget_inquiry" | "skipped_paused" | "aborted";
  readonly budgetReason?: string; readonly spentCostUsd: 0; readonly autoDispatched: false;
  readonly reviewWindow: { readonly windowDays: number; readonly startMs: number; readonly endMs: number; readonly generatedAtMs: number };
  readonly summary: string;
  readonly completedCommitments: ReadonlyArray<{ readonly id: string; readonly title: string; readonly direction: string; readonly counterparty?: string; readonly updatedAtMs: number }>;
  readonly openCommitments: ReadonlyArray<{ readonly id: string; readonly title: string; readonly status: string; readonly direction: string; readonly counterparty?: string; readonly dueAtMs?: number; readonly overdue: boolean }>;
  readonly deliberationShifts: ReadonlyArray<{ readonly id: string; readonly question: string; readonly chosenOption: string; readonly status: string; readonly assumptions: readonly string[]; readonly triggeredFlipConditions: readonly string[]; readonly updatedAtMs: number }>;
  readonly preferenceTrialCandidates: ReadonlyArray<{ readonly memoryId: string; readonly lineageId: string; readonly dimension: string; readonly level: string; readonly layer: "L0" | "L1" | "L2"; readonly recurrenceCount: number; readonly title: string; readonly content: string; readonly recordedAtMs: number }>;
  readonly touchedNotes: ReadonlyArray<{ readonly noteId: string; readonly title: string; readonly pageKind: string; readonly revision: number; readonly updatedAtMs: number }>;
  readonly draftNoteId: string | null;
}
export interface FolderIcebreakerSuggestion {
  readonly id: string; readonly title: string; readonly delegationPrompt: string;
  readonly targetFiles: readonly string[]; readonly reason: string;
  readonly category: "clarify_versions" | "verify_numbers" | "distill" | "organize" | "review_plan";
}
export interface FolderIcebreakerResult {
  readonly spaceId: string; readonly scannedRoots: readonly string[];
  readonly skeleton: {
    readonly directories: ReadonlyArray<{ readonly path: string; readonly fileCount: number; readonly subdirCount: number }>;
    readonly representativeFiles: ReadonlyArray<{ readonly path: string; readonly category: IcebreakerFileCategory; readonly sizeBytes: number; readonly excerpt: string | null }>;
  };
  readonly totalFiles: number; readonly totalBytes: number; readonly truncated: boolean;
  readonly categoryCounts: Record<IcebreakerFileCategory, number>;
  readonly keyAnchors: readonly IcebreakerAnchor[]; readonly ambiguities: readonly string[];
  readonly suggestions: readonly FolderIcebreakerSuggestion[];
  readonly synthesisDraft: LivingSynthesis; readonly savedSynthesis: boolean;
}
export interface PreferenceCalibrationResult {
  readonly sampleSet: PreferenceSampleSet; readonly dimension: PreferenceDimension;
  readonly optionsCount: number; readonly fixedAxes: Record<string, string>;
  readonly detection: ReturnType<typeof shouldOfferComparisonSamples> | null;
}

const PRIVATE_TAG_RX = /^(?:space_private|private|confidential|secret|sensitive|pii|restricted|no_cross_space|taint:space_private|confidentiality:space_private)$/i;
const CLOSED_COMMITMENTS = new Set(["fulfilled", "released", "cancelled"]);
const SKIP_SCAN_DIRS = new Set([".git", "node_modules", ".silan-tmp"]);
const PATH_DENIED_RX = /^(PathTraversalDenied|PathOutsideMountDenied|SensitivePathDenied|SymlinkEscapeDenied)/;
const DEFAULT_CALIBRATION_CONTEXT: Readonly<Record<"zh" | "en", string>> = {
  zh: "同步本周重点事项进展与下一步安排",
  en: "Weekly check-in on upcoming plans and next priorities",
};
const parseTagVal = (tags: readonly string[], prefix: string): string | null =>
  tags.find((t) => t.startsWith(prefix))?.slice(prefix.length) ?? null;

function throwPathError(err: unknown, fallbackCode: string): never {
  const msg = err instanceof Error ? err.message : fallbackCode;
  const denied = PATH_DENIED_RX.exec(msg);
  throw new CognitionOnboardingError(denied ? 403 : 400, denied ? denied[1]! : fallbackCode, msg);
}

function resolveActiveSpaceOrThrow(deps: CognitionOnboardingDeps, auth: DaemonAuthContext, spaceId: string): Space {
  const scope = resolveAuthorizedSpaceId(auth, spaceId);
  if (!scope.ok) throw new CognitionOnboardingError(scope.status, "SpaceAccessDenied", scope.error);
  const space = deps.store.getSpace(spaceId);
  if (!space) throw new CognitionOnboardingError(404, "SpaceNotFound", `space '${spaceId}' not found`);
  if (isIsolatedCompartmentId(space.compartmentId)) throw new CognitionOnboardingError(403, "IsolatedCompartmentDenied", "isolated compartment denied");
  if (isSpaceCompartmentShredded(deps, space)) throw new CognitionOnboardingError(410, "CompartmentShredded", `space '${space.id}' was crypto-shredded`);
  if (space.lifecycleState === "archived" || space.status === "dropped") throw new CognitionOnboardingError(409, "SpaceArchived", `space '${space.id}' is archived or dropped`);
  return space;
}

function isPrivateOrSensitive(tags: readonly string[], extraTexts: readonly (string | undefined)[] = []): boolean {
  return tags.some((tag) => { const c = tag.trim().toLowerCase(); return PRIVATE_TAG_RX.test(c) || c.includes("space_private"); }) ||
    extraTexts.some((t) => Boolean(t && /\bspace_private\b/i.test(t)));
}

function passesRealLeakFirewalls(
  deps: CognitionOnboardingDeps, auth: DaemonAuthContext, targetSpace: Space,
  texts: readonly (string | null | undefined)[], sourceKind: "export" | "note" | "memory" = "export",
): { clean: boolean; kinds: string[] } {
  const firewalls = new Set<OutboundLeakFirewall>([resolveSensitiveWriteFirewall(deps, auth, targetSpace)]);
  const spaceFw = deps.getLeakFirewallForSpace?.(targetSpace.id);
  if (spaceFw) firewalls.add(spaceFw);
  if (deps.leakFirewall && targetSpace.spaceKind !== "shared") firewalls.add(deps.leakFirewall);
  if (firewalls.size === 0) firewalls.add(getPatternOnlyLeakFirewall());
  const scanner = deps.scanner && deps.getScannerForSpace
    ? getCallerSpaceScanner(deps as Pick<AuthSecurityDeps, "scanner" | "getScannerForSpace">, auth, targetSpace)
    : deps.scanner;
  const kinds = new Set<string>();
  for (const firewall of firewalls) {
    const verdict = inspectSensitiveWritePayload({ firewall, scanner, texts, sourceKind, includeEntropyFindings: sourceKind !== "memory" });
    if (!verdict.clean) {
      for (const f of verdict.findings) kinds.add(f.kind);
      if (kinds.size === 0) kinds.add("secret");
    }
  }
  return { clean: kinds.size === 0, kinds: [...kinds] };
}

function scoreStructuralMatch(queryPreds: ReadonlyMap<TensionPredicate, number>, profile: ReturnType<typeof inferStructuralProfile>) {
  let best: { predicate: TensionPredicate; matchedQueryPredicate: TensionPredicate; score: number; matchType: "exact" | "neighbor" } | null = null;
  for (const cand of profile) {
    if (cand.score < 0.6) continue;
    for (const [qPred, qWeight] of queryPreds.entries()) {
      const edge = getNeighborWeight(qPred, cand.predicate);
      if (edge <= 0 || qWeight * edge < 0.6) continue;
      const score = Number(Math.min(1, qWeight * edge * (0.72 + 0.28 * (0.65 * cand.score + 0.35 * computeDimensionOverlap(qPred, cand.predicate)))).toFixed(4));
      if (!best || score > best.score) best = { predicate: cand.predicate, matchedQueryPredicate: qPred, score, matchType: qPred === cand.predicate ? "exact" : "neighbor" };
    }
  }
  return best;
}

/** F-02.04: Cross-space structural analogy discovery across other active personal spaces (real OutboundLeakFirewall gated). */
export function queryCrossSpaceAnalogies(params: {
  deps: CognitionOnboardingDeps; auth: DaemonAuthContext; spaceId: string;
  query?: string; predicate?: TensionPredicate; limit?: number; minScore?: number;
}): QueryCrossSpaceAnalogiesResult {
  const { deps, auth } = params;
  const space = resolveActiveSpaceOrThrow(deps, auth, params.spaceId);
  if (!isUnrestrictedHuman(auth)) throw new CognitionOnboardingError(403, "CrossSpaceAccessDenied", "cross-space analogies require unrestricted human authority");
  const empty = (qPreds: TensionPredicate[] = [], scanned = 0): QueryCrossSpaceAnalogiesResult => ({
    spaceId: space.id, queryPredicates: qPreds, analogies: [], silent: true, scannedSpacesCount: scanned, filteredSensitiveCount: 0,
  });
  if (space.spaceKind === "shared") return empty();

  const limit = Math.min(10, Math.max(1, Math.floor(params.limit ?? 5)));
  const minScore = params.minScore ?? DEFAULT_TENSION_SILENCE_THRESHOLD;
  const queries = resolveCognitionQueries(deps);
  const now = deps.nowMs();
  const actorId = deriveActorId(auth);
  const liveExcl = collectLiveMemoryExclusions(deps);
  const queryPreds = new Map<TensionPredicate, number>();
  const addPred = (p: TensionPredicate, w: number) => { if (w > (queryPreds.get(p) ?? 0)) queryPreds.set(p, w); };

  if (params.predicate) addPred(params.predicate, 1);
  if (params.query?.trim()) {
    for (const inf of inferStructuralProfile(params.query)) if (inf.score >= 0.6) addPred(inf.predicate, inf.score);
  } else if (!params.predicate) {
    for (const c of deps.tensionStore.listCards({ spaceId: space.id })) addPred(c.predicate, Math.max(0.8, c.confidence));
    const localMems = queries.listVisibleMemoriesPaginated({ actorId, spaceId: space.id, allowCrossSpace: false, includeArchived: false, ...liveExcl }, now, { limit: 20 }).entries;
    const seeds = [
      ...deps.store.listDeliberations(space.id).map((d) => `${d.question} ${d.rationale}`),
      ...(deps.synthesisStore.getLatest(space.id)?.openTensions.map((l) => l.text) ?? []),
      ...localMems.filter((m) => m.compartmentId === space.compartmentId).map((m) => `${m.title}\n${m.content}`),
    ];
    for (const text of seeds) for (const inf of inferStructuralProfile(text)) if (inf.score >= 0.65) addPred(inf.predicate, inf.score);
  }
  if (queryPreds.size === 0) return empty();

  const excludedCmps = collectExcludedTensionCompartmentIds(deps, { includeArchived: false, includeSharedSpaceId: null });
  const excludedCmpSet = new Set(excludedCmps);
  const eligibleSpaces = deps.store.listSpaces({ includeArchived: false }).filter(
    (sp) => sp.id !== space.id && sp.spaceKind !== "shared" && sp.lifecycleState === "active" && sp.status === "active" &&
      !isIsolatedCompartmentId(sp.compartmentId) && !isSpaceCompartmentShredded(deps, sp) && !excludedCmpSet.has(sp.compartmentId),
  );
  if (eligibleSpaces.length === 0) return empty([...queryPreds.keys()]);

  const spaceById = new Map(eligibleSpaces.map((sp) => [sp.id, sp]));
  const dedup = new Map<string, CrossSpaceAnalogyItem>();
  let filteredSensitiveCount = 0;
  const tryAccept = (other: Space, cand: CrossSpaceAnalogyItem, rawTexts: readonly string[]): void => {
    if (cand.score < minScore) return;
    if (!passesRealLeakFirewalls(deps, auth, other, [...rawTexts, cand.structuralPattern, cand.evidenceQuote, cand.sourceRef, cand.relevanceReason]).clean) { filteredSensitiveCount += 1; return; }
    const key = `${cand.sourceSpaceId}\0${cand.predicate}\0${cand.sourceRef}`;
    if ((dedup.get(key)?.score ?? -1) < cand.score) dedup.set(key, cand);
  };

  for (const [qPred] of queryPreds.entries()) {
    for (const hit of deps.tensionStore.retrieve({ text: params.query, predicate: qPred, excludeSpaceId: space.id, callerSpaceId: space.id, excludedCompartmentIds: excludedCmps, minScore, limit: limit * 4 }).hits) {
      const other = spaceById.get(hit.card.spaceId);
      if (!other || hit.card.compartmentId !== other.compartmentId) continue;
      if (isPrivateOrSensitive([], [hit.card.anchor, hit.card.deNounedSkeleton, hit.card.evidenceQuote])) { filteredSensitiveCount += 1; continue; }
      tryAccept(other, {
        sourceKind: "tension_card", sourceSpaceId: other.id, sourceSpaceName: other.name, sourceRef: hit.card.anchor, tensionCardId: hit.card.id,
        predicate: hit.card.predicate, structuralPattern: hit.card.deNounedSkeleton || PREDICATE_ONTOLOGY[hit.card.predicate].canonicalSkeleton, evidenceQuote: hit.card.evidenceQuote, score: hit.score,
        relevanceReason: hit.matchType === "exact_predicate" ? `Exact structural isomorphism on '${hit.card.predicate}' from space '${other.name}'.` : `Neighbor structural analogy ('${hit.card.predicate}' ~ '${hit.matchedQueryPredicate}') from space '${other.name}'.`,
      }, [hit.card.anchor, hit.card.deNounedSkeleton, hit.card.evidenceQuote]);
    }
  }

  const allExcludedCmps = [...new Set([...excludedCmps, ...(liveExcl.excludedCompartmentIds ?? [])])];
  for (const other of eligibleSpaces) {
    for (const entry of queries.listVisibleMemoriesPaginated({ actorId, spaceId: other.id, allowCrossSpace: false, includeArchived: false, excludedCompartmentIds: allExcludedCmps, excludedBotIds: liveExcl.excludedBotIds }, now, { limit: 60 }).entries) {
      if (entry.compartmentId !== other.compartmentId || entry.scope !== "space" || entry.lifecycleState !== "active" || entry.supersededAtMs !== null) continue;
      if (isPrivateOrSensitive(entry.tags, [entry.sourceRef, entry.title])) { filteredSensitiveCount += 1; continue; }
      const rawText = `${entry.title}\n${entry.content}\n${entry.evidenceQuote}`;
      const match = scoreStructuralMatch(queryPreds, inferStructuralProfile(rawText));
      if (!match) continue;
      tryAccept(other, {
        sourceKind: "memory", sourceSpaceId: other.id, sourceSpaceName: other.name, sourceRef: entry.sourceRef ?? `memory:${entry.id}`, memoryId: entry.id,
        predicate: match.predicate, structuralPattern: PREDICATE_ONTOLOGY[match.predicate].canonicalSkeleton, evidenceQuote: entry.evidenceQuote.slice(0, 320), score: match.score,
        relevanceReason: `Memory '${entry.title}' in space '${other.name}' ${match.matchType === "exact" ? "shares" : "aligns via"} structural pattern '${match.predicate}'.`,
      }, [rawText]);
    }
    for (const note of deps.noteStore.listNotes({ spaceId: other.id, excludedCompartmentIds: excludedCmps })) {
      if (note.compartmentId !== other.compartmentId || note.wikiStatus === "archived") continue;
      if (isPrivateOrSensitive(note.tags, [note.title, note.canonicalSlug ?? undefined])) { filteredSensitiveCount += 1; continue; }
      const blocks = note.blocks.filter((b) => b.kind !== "surface" && b.kind !== "divider" && b.content.trim().length > 0);
      const rawText = `${note.title}\n${blocks.map((b) => b.content).join("\n")}`;
      const match = scoreStructuralMatch(queryPreds, inferStructuralProfile(rawText));
      if (!match) continue;
      const qb = blocks.find((b) => inferStructuralProfile(b.content).some((p) => p.score >= 0.6)) ?? blocks[0];
      tryAccept(other, {
        sourceKind: note.pageKind === "wiki" ? "wiki" : "note", sourceSpaceId: other.id, sourceSpaceName: other.name,
        sourceRef: `note:${note.id}${qb ? `:${qb.id}` : ""}`, noteId: note.id, predicate: match.predicate,
        structuralPattern: PREDICATE_ONTOLOGY[match.predicate].canonicalSkeleton, evidenceQuote: (qb?.content ?? note.title).replace(/\s+/g, " ").trim().slice(0, 320), score: match.score,
        relevanceReason: `${note.pageKind === "wiki" ? "Wiki page" : "Note"} '${note.title}' in space '${other.name}' ${match.matchType === "exact" ? "shares" : "aligns via"} pattern '${match.predicate}'.`,
      }, [rawText]);
    }
  }

  const analogies = [...dedup.values()].sort((a, b) => b.score - a.score || a.sourceSpaceId.localeCompare(b.sourceSpaceId) || a.sourceRef.localeCompare(b.sourceRef)).slice(0, limit);
  return { spaceId: space.id, queryPredicates: [...queryPreds.keys()], analogies, silent: analogies.length === 0, scannedSpacesCount: eligibleSpaces.length, filteredSensitiveCount };
}

/** F-02.09: Periodic review engine unified under BackgroundCognitionBudgetStore (0 USD local summary, never auto-sends). */
export function runPeriodicReview(params: {
  deps: CognitionOnboardingDeps; auth: DaemonAuthContext; spaceId: string;
  windowDays?: number; createDraftNote?: boolean; estimatedCostUsd?: number;
  isManualOnDemand?: boolean; locale?: "zh" | "en"; signal?: AbortSignal;
}): PeriodicReviewResult {
  const { deps, auth } = params;
  const space = resolveActiveSpaceOrThrow(deps, auth, params.spaceId);
  const now = deps.nowMs();
  const windowDays = Math.min(365, Math.max(1, Math.floor(params.windowDays ?? 7)));
  const startMs = Math.max(0, now - windowDays * 86_400_000);
  const reviewWindow = { windowDays, startMs, endMs: now, generatedAtMs: now };
  const budgetStore = resolveBackgroundCognitionBudgetStore(deps);
  const estCost = Math.max(0, Number.isFinite(params.estimatedCostUsd ?? 0) ? (params.estimatedCostUsd ?? 0) : 0);
  const skipped = (budgetStatus: "skipped_budget_inquiry" | "skipped_paused" | "aborted", budgetReason: string): PeriodicReviewResult => ({
    spaceId: space.id, budgetStatus, budgetReason, spentCostUsd: 0, autoDispatched: false, reviewWindow, summary: budgetReason,
    completedCommitments: [], openCommitments: [], deliberationShifts: [], preferenceTrialCandidates: [], touchedNotes: [], draftNoteId: null,
  });

  if (budgetStore.hasCustomPolicy()) {
    const gate = budgetStore.evaluateBudgetGate({ taskKind: "idle_consolidation", estimatedCostUsd: estCost, isManualOnDemand: params.isManualOnDemand ?? true, nowMs: now });
    if (!gate.allowed) return skipped(gate.status === "skipped_paused" ? "skipped_paused" : "skipped_budget_inquiry", gate.reason);
  } else {
    const cap = Number((deps.store.getSpendBudget().dailyLimitUsd * 0.05).toFixed(6));
    if (budgetStore.getSpendSnapshot(now).dailySpentUsd + estCost > cap + 1e-12) return skipped("skipped_budget_inquiry", `Daily background cognition cap ($${cap.toFixed(4)}) reached`);
  }

  const lease = budgetStore.beginBackgroundTask("idle_consolidation", undefined, { spaceId: space.id, compartmentId: space.compartmentId });
  const effectiveSignal = params.signal ? AbortSignal.any([lease.signal, params.signal]) : lease.signal;
  try {
    if (effectiveSignal.aborted) return skipped("aborted", "Periodic review yielded to active foreground activity");

    const rawCmts = deps.commitmentStore.listCommitments({ spaceId: space.id }).filter((c) => c.compartmentId === space.compartmentId);
    const completedCommitments = rawCmts.filter((c) => c.status === "fulfilled" && c.updatedAtMs >= startMs && c.updatedAtMs <= now)
      .map((c) => ({ id: c.id, title: c.title, direction: c.direction, ...(c.counterparty ? { counterparty: c.counterparty } : {}), updatedAtMs: c.updatedAtMs }));
    const openCommitments = rawCmts.filter((c) => !CLOSED_COMMITMENTS.has(c.status)).map((c) => ({
      id: c.id, title: c.title, status: c.status, direction: c.direction,
      ...(c.counterparty ? { counterparty: c.counterparty } : {}), ...(c.dueAtMs !== undefined ? { dueAtMs: c.dueAtMs } : {}),
      overdue: c.dueAtMs !== undefined && c.dueAtMs <= now,
    }));

    const deliberations = deps.store.listDeliberations(space.id);
    const deliberationShifts = deliberations
      .filter((d) => d.updatedAtMs >= startMs || d.createdAtMs >= startMs || d.flipConditions.some((fc) => fc.triggered && (fc.triggeredAtMs ?? 0) >= startMs))
      .map((d) => ({ id: d.id, question: d.question, chosenOption: d.chosenOption, status: d.status, assumptions: [...d.assumptions], triggeredFlipConditions: d.flipConditions.filter((fc) => fc.triggered).map((fc) => fc.condition), updatedAtMs: d.updatedAtMs }));

    const preferenceTrialCandidates = resolveCognitionQueries(deps)
      .listVisibleMemoriesPaginated({ actorId: deriveActorId(auth), spaceId: space.id, allowCrossSpace: false, includeArchived: false, ...collectLiveMemoryExclusions(deps) }, now, { limit: 200 })
      .entries.filter((e) => e.compartmentId === space.compartmentId && e.tags.includes("preference:trial"))
      .map((e) => ({
        memoryId: e.id, lineageId: e.lineageId, dimension: parseTagVal(e.tags, "dimension:") ?? "unknown", level: parseTagVal(e.tags, "level:") ?? "unknown",
        layer: e.layer, recurrenceCount: Math.max(1, Number(parseTagVal(e.tags, "trial:count:") ?? "1") || 1), title: e.title, content: e.content, recordedAtMs: e.recordedAtMs,
      }));

    const touchedNotes = deps.noteStore.listNotes({ spaceId: space.id })
      .filter((n) => n.compartmentId === space.compartmentId && n.wikiStatus !== "archived" && (n.updatedAtMs >= startMs || n.createdAtMs >= startMs))
      .sort((a, b) => b.updatedAtMs - a.updatedAtMs || a.id.localeCompare(b.id)).slice(0, 30)
      .map((n) => ({ noteId: n.id, title: n.title, pageKind: n.pageKind ?? "standard", revision: n.revision, updatedAtMs: n.updatedAtMs }));

    const digest = buildReflectionDigest({ spaceId: space.id, windowKind: "custom", windowStartMs: startMs, windowEndMs: now, nowMs: now, deliberations, commitments: rawCmts, tensionCards: deps.tensionStore.listCards({ spaceId: space.id }) });
    const locale = detectPreferredLocale([space.name, ...completedCommitments.map((c) => c.title), ...openCommitments.map((c) => c.title), ...touchedNotes.map((n) => n.title)].join("\n"), params.locale);
    const summary = locale === "zh"
      ? `近 ${windowDays} 天复盘：完成 ${completedCommitments.length} 项承诺、待跟进 ${openCommitments.length} 项，记录 ${deliberationShifts.length} 项判断与前提动态，${preferenceTrialCandidates.length} 项偏好处于试跑观察，触达 ${touchedNotes.length} 篇笔记。`
      : `${windowDays}-day review: ${completedCommitments.length} completed and ${openCommitments.length} open commitment(s), ${deliberationShifts.length} deliberation update(s), ${preferenceTrialCandidates.length} trial preference candidate(s), and ${touchedNotes.length} touched note(s). ${digest.summaryLines[0] ?? ""}`.trim();

    if (effectiveSignal.aborted) return skipped("aborted", "Periodic review yielded before persisting draft note");
    budgetStore.recordSpend({ taskKind: "idle_consolidation", billingSource: "none", costUsd: 0, requestId: `rev_${crypto.randomUUID().slice(0, 12)}`, spaceId: space.id, compartmentId: space.compartmentId, nowMs: now });

    let draftNoteId: string | null = null;
    if (params.createDraftNote !== false) {
      const dateLabel = new Date(now).toISOString().slice(0, 10);
      const draftTitle = locale === "zh" ? `周期复盘草稿 · ${dateLabel}` : `Periodic Review Draft · ${dateLabel}`;
      const listBlocks: string[] = [
        [...completedCommitments.map((c) => `[done] ${c.title}`), ...openCommitments.map((c) => `[open${c.overdue ? "/overdue" : ""}] ${c.title}`)].join("\n") || (locale === "zh" ? "本周期暂无新增承诺记录。" : "No commitment updates in this window."),
        deliberationShifts.map((d) => `${d.question} -> ${d.chosenOption} (${d.status})`).join("\n"),
        preferenceTrialCandidates.map((p) => `${p.dimension}=${p.level} (${p.layer}, count=${p.recurrenceCount})`).join("\n"),
        touchedNotes.map((n) => `${n.title} (rev ${n.revision})`).join("\n"),
      ].filter(Boolean);
      const blocks: NoteBlockDraft[] = [
        { kind: "heading", headingLevel: 1, content: draftTitle },
        { kind: "paragraph", content: summary },
        ...listBlocks.map((content) => ({ kind: "list" as const, content })),
      ];
      const leakCheck = passesRealLeakFirewalls(deps, auth, space, [draftTitle, ...blocks.map((b) => b.content)], "note");
      if (!leakCheck.clean) {
        deps.store.emitEvent({ type: "secret.scan_blocked", spaceId: space.id, authorityEpoch: deps.kernel.getAuthorityEpoch(), payload: { source: "periodic_review.draft_note", kinds: leakCheck.kinds } });
        throw new CognitionOnboardingError(422, "SecretLeakBlocked", `periodic review draft contains sensitive material (${leakCheck.kinds.join(",")})`);
      }
      const created = deps.noteStore.createNote({ spaceId: space.id, compartmentId: space.compartmentId, title: draftTitle, author: "silan", actorId: deriveActorId(auth), blocks, tags: ["periodic-review", "draft"], nowMs: now });
      draftNoteId = created.id;
      deps.store.emitEvent({ type: "note.created", spaceId: space.id, entityId: created.id, authorityEpoch: deps.kernel.getAuthorityEpoch(), payload: { title: created.title, source: "periodic_review", autoDispatched: false } });
    }
    return { spaceId: space.id, budgetStatus: "completed", spentCostUsd: 0, autoDispatched: false, reviewWindow, summary, completedCommitments, openCommitments, deliberationShifts, preferenceTrialCandidates, touchedNotes, draftNoteId };
  } finally {
    lease.finish();
  }
}

function buildThreeNeutralSuggestions(
  locale: "zh" | "en", files: readonly FolderManifestEntry[],
  categoryCounts: Record<IcebreakerFileCategory, number>, keyAnchors: readonly IcebreakerAnchor[], ambiguities: readonly string[],
): FolderIcebreakerSuggestion[] {
  const topFiles = keyAnchors.slice(0, 3).map((a) => a.path);
  const allPaths = files.slice(0, 5).map((f) => f.relativePath);
  const sheetPaths = files.filter((f) => /\.(?:csv|tsv|xlsx?|ods)$/i.test(f.relativePath)).slice(0, 4).map((f) => f.relativePath);
  const docPaths = files.filter((f) => /\.(?:md|txt|docx?|pdf|rtf)$/i.test(f.relativePath)).slice(0, 4).map((f) => f.relativePath);
  const zh = locale === "zh";
  const make = (id: string, category: FolderIcebreakerSuggestion["category"], targetFiles: string[], zhT: [string, string, string], enT: [string, string, string]): FolderIcebreakerSuggestion => {
    const [title, delegationPrompt, reason] = zh ? zhT : enT;
    return { id, category, targetFiles, title, delegationPrompt, reason };
  };
  const pool: FolderIcebreakerSuggestion[] = [];
  if (ambiguities.some((a) => /版本|competing versions/i.test(a))) {
    pool.push(make("sug_clarify_versions", "clarify_versions", topFiles.length > 0 ? topFiles : allPaths.slice(0, 3),
      ["核对并确认当前定稿版本", "请帮我对比目录中相近版本文件的主要差异，列出变更要点并建议保留哪份作为定稿。", "发现多个并存版本，先统一口径能避免后续误用旧稿。"],
      ["Confirm the current authoritative draft", "Compare the overlapping draft versions in this folder, summarize key changes, and suggest which one to keep as final.", "Multiple overlapping versions were spotted; locking the latest draft prevents rework."]));
  }
  if (categoryCounts.sheet > 0) {
    pool.push(make("sug_verify_numbers", "verify_numbers", [...sheetPaths, ...docPaths].slice(0, 4),
      ["交叉核对表格数字与文字说明", "请核对这些表格和说明文档里的关键数字、金额与日期是否一致，并标出所有需要复核的差异项。", "目录同时包含数字表格与文字资料，先核对数字最能降低疏漏风险。"],
      ["Cross-check spreadsheet totals against written notes", "Verify that key figures, budgets, and dates match across these spreadsheets and written documents, and flag mismatches.", "Tables and written notes coexist here; checking figures early prevents silent mismatches."]));
  }
  pool.push(
    make("sug_distill_brief", "distill", topFiles.length > 0 ? topFiles : allPaths.slice(0, 3),
      ["提炼核心资料为一页摘要与待办", "请通读这几份核心资料，帮我提炼出一页工作摘要，包含当前目标、关键事实和接下来最紧要的待办事项。", "把零散资料浓缩成清晰摘要，方便随时回看与继续推进。"],
      ["Distill key materials into a one-page brief and checklist", "Read these core files and prepare a concise one-page brief covering goals, key facts, and immediate next actions.", "Condensing key materials into one readable brief makes follow-up effortless."]),
    make("sug_organize_folder", "organize", allPaths.slice(0, 4),
      ["梳理目录归类与冗余文件清单", "请根据文件内容给出一份清爽的目录归类建议，并列出重复文件、空文件或可归档的历史资料供我确认。", "建立清晰的归档结构能显著减少查找资料的时间成本。"],
      ["Organize folder structure and flag duplicates for cleanup", "Propose a clear folder grouping by topic and list any duplicate, empty, or archive-ready files for my confirmation.", "A clear grouping cuts down search friction across active and archived materials."]),
    make("sug_review_plan", "review_plan", (docPaths.length > 0 ? docPaths : allPaths).slice(0, 4),
      ["整理关键时间节点与后续跟进计划", "请从现有资料中提取所有截止日期、约定事项和待确认问题，整理成一份按时间排序的跟进清单。", "把隐含在文档里的日期和约定显性化，避免重要节点遗漏。"],
      ["Extract key milestones and a follow-up schedule", "Extract upcoming deadlines, commitments, and open questions from these materials into a chronological follow-up plan.", "Surfacing hidden dates and open questions keeps upcoming milestones on track."]),
  );
  return pool.slice(0, 3);
}

/** F-01.02: Read-only mounted folder icebreaker via PlainFolderPort with hard depth/file/byte caps & 3 domain-neutral suggestions. */
export async function runFolderIcebreaker(params: {
  deps: CognitionOnboardingDeps; auth: DaemonAuthContext; spaceId: string;
  folderPath?: string; maxDepth?: number; maxFiles?: number; maxTotalBytes?: number;
  tokenBudget?: number; saveSynthesis?: boolean; locale?: "zh" | "en";
}): Promise<FolderIcebreakerResult> {
  const { deps, auth } = params;
  const space = resolveActiveSpaceOrThrow(deps, auth, params.spaceId);
  if (space.mountedFolders.length === 0) throw new CognitionOnboardingError(400, "NoMountedFolders", "mount at least one folder before running folder icebreaker");

  let port: PlainFolderPort;
  try {
    port = new PlainFolderPort({ kernel: deps.kernel, spaceId: space.id, compartmentId: space.compartmentId, mountedFolders: space.mountedFolders, secretsDir: deps.kekManager.secretsDir, nowMs: deps.nowMs });
  } catch (err) { throwPathError(err, "InvalidMountConfig"); }

  const maxDepth = Math.min(6, Math.max(1, Math.floor(params.maxDepth ?? 4)));
  const maxFiles = Math.min(256, Math.max(1, Math.floor(params.maxFiles ?? 120)));
  const maxTotalBytes = Math.min(256 * 1024, Math.max(4 * 1024, Math.floor(params.maxTotalBytes ?? 128 * 1024)));
  const startedAtMs = deps.nowMs();
  const scanTargets = params.folderPath?.trim() ? [params.folderPath.trim()] : port.getMountedFolders();
  const files: FolderManifestEntry[] = [];
  const relToAbs = new Map<string, string>();
  const directories: Array<{ path: string; fileCount: number; subdirCount: number }> = [];
  const scannedRoots: string[] = [];
  let totalBytes = 0; let truncated = false;

  const walk = (rootIdx: number, rootDir: string, currentDir: string, depth: number, isRoot: boolean): void => {
    if (depth > maxDepth || files.length >= maxFiles) { truncated = true; return; }
    let scanned: ReturnType<PlainFolderPort["scanDirBounded"]>;
    try { scanned = port.scanDirBounded(currentDir, { maxEntries: Math.max(1, maxFiles - files.length + 32), maxDurationMs: 2_500, startedAtMs, nowMs: deps.nowMs }); }
    catch (err) { if (isRoot) throwPathError(err, "InvalidFolderPath"); return; }
    if (isRoot) scannedRoots.push(scanned.dirPath);
    if (scanned.truncated) truncated = true;
    const canonicalRoot = isRoot ? scanned.dirPath : rootDir;
    const relDir = path.relative(canonicalRoot, scanned.dirPath).split(path.sep).join("/") || ".";
    let fileCount = 0; const subdirs: string[] = [];
    for (const entry of scanned.entries) {
      if (entry.kind === "directory") { if (!SKIP_SCAN_DIRS.has(entry.name)) subdirs.push(entry.path); continue; }
      if (entry.kind !== "file") continue;
      if (files.length >= maxFiles) { truncated = true; break; }
      let mtimeMs = 0; let sizeBytes = entry.sizeBytes ?? 0;
      try { const st = fs.lstatSync(entry.path); if (st.isSymbolicLink() || st.nlink > 1) continue; mtimeMs = Math.max(0, Math.floor(st.mtimeMs)); sizeBytes = st.size; } catch { continue; }
      const relRaw = path.relative(canonicalRoot, entry.path).split(path.sep).join("/");
      if (!relRaw || relRaw.startsWith("..")) continue;
      const relativePath = scanTargets.length > 1 ? `folder_${rootIdx + 1}/${relRaw}` : relRaw;
      files.push({ relativePath, sizeBytes, modifiedAtMs: mtimeMs });
      relToAbs.set(relativePath, entry.path);
      totalBytes += sizeBytes; fileCount += 1;
    }
    directories.push({ path: scanTargets.length > 1 ? `folder_${rootIdx + 1}/${relDir}` : relDir, fileCount, subdirCount: subdirs.length });
    for (const sub of subdirs) { if (files.length >= maxFiles) { truncated = true; break; } walk(rootIdx, canonicalRoot, sub, depth + 1, false); }
  };
  scanTargets.forEach((target, idx) => walk(idx, target, target, 0, true));

  let bytesReadBudget = maxTotalBytes;
  const excerptCache = new Map<string, string | null>();
  const readSafeExcerpt = (rel: string, maxChars: number): string | null => {
    if (excerptCache.has(rel)) return excerptCache.get(rel)!;
    const abs = relToAbs.get(rel); const meta = files.find((f) => f.relativePath === rel);
    if (!abs || !meta || bytesReadBudget <= 0 || meta.sizeBytes === 0 || meta.sizeBytes > 512 * 1024) return null;
    try {
      const read = port.readFile(abs);
      if (read.content.includes(0)) { excerptCache.set(rel, null); return null; }
      const slice = read.text.slice(0, Math.min(maxChars, bytesReadBudget));
      bytesReadBudget = Math.max(0, bytesReadBudget - Buffer.byteLength(slice, "utf8"));
      const safe = passesRealLeakFirewalls(deps, auth, space, [slice], "export").clean ? slice : null;
      excerptCache.set(rel, safe); return safe;
    } catch { return null; }
  };

  const proposal = await buildFolderIcebreakerProposal({ spaceId: space.id, compartmentId: space.compartmentId, spaceName: space.name, locale: params.locale, files, readExcerpt: readSafeExcerpt, tokenBudget: params.tokenBudget ?? 2400, maxExcerptFiles: 6, nowMs: deps.nowMs() });
  const locale = detectPreferredLocale([space.name, ...files.map((f) => f.relativePath), ...[...excerptCache.values()].filter((v): v is string => Boolean(v))].join("\n"), params.locale);
  const suggestions = buildThreeNeutralSuggestions(locale, files, proposal.categoryCounts, proposal.keyAnchors, proposal.ambiguities);
  let savedSynthesis = false;
  if (params.saveSynthesis === true && !deps.synthesisStore.getLatest(space.id)) { deps.synthesisStore.save(proposal.synthesisDraft); savedSynthesis = true; }
  return {
    spaceId: space.id, scannedRoots,
    skeleton: {
      directories: directories.slice(0, 64),
      representativeFiles: proposal.keyAnchors.slice(0, 6).map((a) => ({ path: a.path, category: a.category, sizeBytes: files.find((f) => f.relativePath === a.path)?.sizeBytes ?? 0, excerpt: excerptCache.get(a.path)?.replace(/\s+/g, " ").trim().slice(0, 220) ?? null })),
    },
    totalFiles: proposal.totalFiles, totalBytes, truncated, categoryCounts: proposal.categoryCounts,
    keyAnchors: proposal.keyAnchors, ambiguities: proposal.ambiguities, suggestions, synthesisDraft: proposal.synthesisDraft, savedSynthesis,
  };
}

/** F-01.09: Generates a domain-neutral 2-choice single-dimension preference calibration sample set. */
export function generatePreferenceCalibration(params: {
  deps: CognitionOnboardingDeps; auth: DaemonAuthContext; spaceId: string;
  dimension?: PreferenceDimension; feedbackText?: string; promptContext?: string; topic?: string; corePoint?: string; locale?: "zh" | "en";
}): PreferenceCalibrationResult {
  const { deps, auth } = params;
  const space = resolveActiveSpaceOrThrow(deps, auth, params.spaceId);
  const detection = params.feedbackText ? shouldOfferComparisonSamples(params.feedbackText) : null;
  const dimension: PreferenceDimension = params.dimension ?? (params.feedbackText && /(?:提醒|节奏|reminder|cadence|pace)/i.test(params.feedbackText) ? "directness" : (detection?.suggestedDimension ?? "density"));
  const locale = detectPreferredLocale([space.name, params.feedbackText ?? "", params.promptContext ?? "", params.topic ?? ""].join("\n"), params.locale);
  try {
    const sampleSet = buildComparisonSamples({ spaceId: space.id, compartmentId: space.compartmentId, dimension, promptContext: params.promptContext?.trim() || DEFAULT_CALIBRATION_CONTEXT[locale], topic: params.topic, corePoint: params.corePoint, feedbackText: params.feedbackText, spaceName: space.name, locale, sampleCount: 2, nowMs: deps.nowMs() });
    resolveCognitionQueries(deps).insertPreferenceSampleSet(sampleSet);
    return { sampleSet, dimension: sampleSet.dimension, optionsCount: sampleSet.samples.length, fixedAxes: sampleSet.fixedAxes, detection };
  } catch (err) {
    throw new CognitionOnboardingError(400, err instanceof PreferenceValidationError ? "PreferenceValidationError" : "PreferenceCalibrationFailed", err instanceof Error ? err.message : "Failed to build calibration samples");
  }
}

/** F-01.09: Records a user's 2-choice calibration directly into the BE-W2 dual-speed L1 trial layer (never bypasses promotion guardrail). */
export async function applyPreferenceCalibrationChoice(params: {
  deps: CognitionOnboardingDeps; auth: DaemonAuthContext; authRequest: DaemonAuthRequest; spaceId: string;
  rawBody?: unknown; sampleSetId: string; chosenSampleId: string; userRemark?: string;
  applicableConditions?: readonly string[]; exclusionBoundaries?: readonly string[]; layer?: "L0" | "L1";
}): Promise<RecordSampleChoiceResult> {
  const { deps, auth } = params;
  const space = resolveActiveSpaceOrThrow(deps, auth, params.spaceId);
  const forbidden = params.rawBody !== undefined ? hasForbiddenPrefField(params.rawBody) : null;
  if (forbidden) throw new CognitionOnboardingError(403, "SovereignGateDenied", `client-supplied '${forbidden}' is forbidden`);
  const leakCheck = passesRealLeakFirewalls(deps, auth, space, [params.userRemark, ...(params.applicableConditions ?? []), ...(params.exclusionBoundaries ?? [])], "memory");
  if (!leakCheck.clean) throw new CognitionOnboardingError(400, "SecretLeakBlocked", `preference payload contains sensitive credential (${leakCheck.kinds.join(",")})`);
  const sampleSet = resolveCognitionQueries(deps).getPreferenceSampleSet(params.sampleSetId, space.id);
  if (!sampleSet) throw new CognitionOnboardingError(404, "PreferenceSampleSetNotFound", `sample set '${params.sampleSetId}' not found`);
  try {
    const caller = await deps.preferenceRecorder.authorizeCaller(params.authRequest);
    const recorded = deps.preferenceRecorder.recordSampleChoice({
      sampleSet, caller, layer: params.layer,
      choice: { chosenSampleId: params.chosenSampleId, userRemark: params.userRemark, applicableConditions: params.applicableConditions, exclusionBoundaries: params.exclusionBoundaries, promotionMode: "trial" },
    });
    deps.store.emitEvent({ type: "preference.recorded", spaceId: space.id, entityId: recorded.memoryEntry.id, authorityEpoch: deps.kernel.getAuthorityEpoch(), payload: { dimension: recorded.dimension, level: recorded.chosenSample.level, promotionStatus: recorded.promotionStatus } });
    return recorded;
  } catch (err) {
    if (err instanceof PreferenceAuthError) throw new CognitionOnboardingError(403, "PreferenceAuthError", err.message);
    throw new CognitionOnboardingError(400, err instanceof PreferenceValidationError ? "PreferenceValidationError" : "PreferenceChoiceFailed", err instanceof Error ? err.message : "Failed to record preference choice");
  }
}
