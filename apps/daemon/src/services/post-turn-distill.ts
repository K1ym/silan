import crypto from "node:crypto";
import {
  buildSemanticMemoryPromptSlots,
  composeTurnUserPromptWithDelivered,
  getCalendarPartsAtInstant,
  isB2EligibleSegment,
  normalizeIanaTimeZone,
  parseRawJudgment,
  planJudgedPostTurnDistillation,
  recordUserOverrideFeedback,
  toMemCellFactDrafts,
  type B2PostTurnDistillPlan,
  type ComposedDeliveredUserMessage,
  type PostTurnMemoryJudge,
} from "../../../../packages/cognition/src/index.ts";
import {
  PERSONAL_KNOWLEDGE_SPACE_ID,
  type BackgroundCognitionInferenceResult,
  type NoteDocument,
} from "../../../../packages/contracts/src/index.ts";
import { isCompartmentShreddedAnywhere, isSpaceCompartmentShredded, validateRunBasis } from "../runtime/basis.ts";
import { deriveActorId } from "../routes/helpers.ts";
import { getCallerSpaceScanner } from "../runtime/tools.ts";
import { inspectSensitiveWritePayload, resolveSensitiveWriteFirewall } from "../security/sensitive-write-guard.ts";
import { listSharedSpaceCompartmentIds } from "../security/shared-space-policy.ts";
import { scrubSeamsText } from "../s2/space-instructions.ts";
import { resolveCognitionQueries } from "../stores/cognition-queries.ts";
import { selectDynamicBackgroundModel } from "./dynamic-background-model.ts";
import type {
  AuthSecurityDeps,
  CognitionRuntimeDeps,
  DaemonAuthContext,
  RouteMemoryWikiDeps,
  RouteStorageCoreDeps,
  S2Deps,
} from "../types.ts";

export type PostTurnDistillDeps = Pick<RouteStorageCoreDeps, "kernel" | "store" | "nowMs"> &
  Partial<Pick<RouteStorageCoreDeps, "daemonShutdownSignal">> &
  Pick<RouteMemoryWikiDeps, "memoryStore" | "cognitionQueries" | "commitmentStore"> &
  Partial<
    Pick<
      RouteMemoryWikiDeps,
      | "postTurnMemoryJudge"
      | "postTurnMemoryJudgeTimeoutMs"
      | "autoPostTurnDistill"
      | "backgroundModelHealthTracker"
      | "backgroundCognitionBudgetStore"
      | "backgroundCognitionPort"
    >
  > &
  Partial<
    Pick<CognitionRuntimeDeps, "hasInjectedModels" | "seamsStore" | "modelPort" | "defaultModel" | "getRuntimeModelSettings">
  > &
  Partial<Pick<S2Deps, "s2AssetRegistry">> &
  Pick<AuthSecurityDeps, "getScannerForSpace" | "scanner"> &
  Partial<
    Pick<
      AuthSecurityDeps,
      "vault" | "redactor" | "getRedactorForSpace" | "leakFirewall" | "getLeakFirewallForAuth" | "getLeakFirewallForSpace"
    >
  >;

export type UserOverrideFeedbackDeps = Pick<RouteStorageCoreDeps, "kernel" | "store"> &
  Partial<Pick<RouteStorageCoreDeps, "nowMs" | "daemonShutdownSignal">> &
  Pick<RouteMemoryWikiDeps, "memoryStore"> &
  Partial<Pick<CognitionRuntimeDeps, "seamsStore">> &
  Pick<AuthSecurityDeps, "getScannerForSpace" | "scanner"> &
  Partial<Pick<AuthSecurityDeps, "leakFirewall" | "getLeakFirewallForAuth" | "getLeakFirewallForSpace">>;

const POST_TURN_MAX_SEGMENTS = 6;
const POST_TURN_MAX_COMMITMENTS = 6;
const POST_TURN_MAX_SEGMENT_CHARS = 1_500;
const POST_TURN_MAX_TOTAL_CHARS = 4_000;
const POST_TURN_MAX_CONFLICTS = 8;
const POST_TURN_MAX_CONFLICTS_PER_FACT = 4;
const POST_TURN_MAX_CONFLICT_HEADS = 40;
const POST_TURN_CONFLICT_HEAD_MAX_CHARS = 1_500;
const POST_TURN_JUDGE_MAX_PROMPT_CHARS = 120_000;
const POST_TURN_JUDGE_MAX_REPLY_CHARS = 120_000;
const POST_TURN_JUDGE_DEFAULT_TIMEOUT_MS = 30_000;
const POST_TURN_JUDGE_MIN_TIMEOUT_MS = 10;
const POST_TURN_JUDGE_MAX_TIMEOUT_MS = 120_000;
const POST_TURN_JUDGE_MAX_INFLIGHT = 8;

const EXPECTED_SHUTDOWN_ERR_RX = /database is not open|not open|closed|SQLITE_MISUSE|CompartmentShredded/i;

export interface PostTurnDistillDiagnostics {
  skippedShutdownOrRace: number;
  skippedUnjudgedMidTurnIntervention: number;
  failedUnexpected: number;
  judgeInvoked: number;
  judgeSucceeded: number;
  judgeEmpty: number;
  judgeRejected: number;
  judgeTimedOut: number;
  judgeFailed: number;
  judgeSkippedOversized: number;
  judgeSkippedOverloaded: number;
  judgeAbortedPostAwait: number;
}

const postTurnDiagnostics: PostTurnDistillDiagnostics = {
  skippedShutdownOrRace: 0,
  skippedUnjudgedMidTurnIntervention: 0,
  failedUnexpected: 0,
  judgeInvoked: 0,
  judgeSucceeded: 0,
  judgeEmpty: 0,
  judgeRejected: 0,
  judgeTimedOut: 0,
  judgeFailed: 0,
  judgeSkippedOversized: 0,
  judgeSkippedOverloaded: 0,
  judgeAbortedPostAwait: 0,
};

const judgeInFlightByStore = new WeakMap<object, number>();

interface ActiveBgDistillEntry {
  readonly controller: AbortController;
  readonly providers: Set<string>;
}

const activeBgDistillByStore = new WeakMap<object, Set<ActiveBgDistillEntry>>();

/** Aborts in-flight background model distillations bound to any newly disabled or removed custom gateway provider. */
export function abortPostTurnDistillForDisabledGateways(
  storeKey: object,
  isProviderDisabled: (providerId: string) => boolean,
): number {
  const entries = activeBgDistillByStore.get(storeKey);
  if (!entries || entries.size === 0) return 0;
  let aborted = 0;
  for (const entry of [...entries]) {
    const matchesDisabled = [...entry.providers].some((p) => isProviderDisabled(p));
    if (!matchesDisabled) continue;
    if (!entry.controller.signal.aborted) {
      entry.controller.abort(new Error("GatewayDisabledAbort"));
      aborted += 1;
    }
    entries.delete(entry);
  }
  return aborted;
}

/** Returns secret-free diagnostic counters for post-turn MemCell distillation. */
export function getPostTurnDistillDiagnostics(): PostTurnDistillDiagnostics {
  return { ...postTurnDiagnostics };
}

/**
 * Returns true when post-turn distillation has an active semantic memory judge:
 * - Default-ON on production daemons (`autoPostTurnDistill !== false && !hasInjectedModels`)
 *   or when `autoPostTurnDistill === true` / `postTurnMemoryJudge` is injected;
 * - Immediately OFF whenever the user pauses background cognition (`paused === true`)
 *   or explicitly customizes the policy to `deterministic_only` / `on_demand_only` / `enabled: false`.
 * - Zero regex fallback (`planB2PostTurnDistillation` is never run on conversation turns).
 */
export function hasActivePostTurnSemanticJudge(
  deps: Pick<
    PostTurnDistillDeps,
    | "postTurnMemoryJudge"
    | "autoPostTurnDistill"
    | "hasInjectedModels"
    | "backgroundCognitionBudgetStore"
    | "backgroundCognitionPort"
  >,
): boolean {
  if (typeof deps.postTurnMemoryJudge === "function") return true;
  if (!deps.backgroundCognitionPort || !deps.backgroundCognitionBudgetStore) return false;
  try {
    const policy = deps.backgroundCognitionBudgetStore.getPolicy();
    if (policy.paused === true || policy.promptState === "paused_by_user") {
      return false;
    }
    if (
      policy.enabled === true &&
      policy.promptState === "confirmed_active" &&
      policy.runSchedule === "idle_auto" &&
      policy.routeMode === "direct_model"
    ) {
      return true;
    }
    const customized = deps.backgroundCognitionBudgetStore.hasCustomPolicy();
    if (customized) {
      return false;
    }
    if (deps.autoPostTurnDistill !== undefined) {
      return deps.autoPostTurnDistill === true;
    }
    return deps.hasInjectedModels !== true;
  } catch {
    return false;
  }
}

function isShutdownError(err: unknown, shutdownSignal?: AbortSignal): boolean {
  return Boolean(shutdownSignal?.aborted || (err instanceof Error && EXPECTED_SHUTDOWN_ERR_RX.test(err.message)));
}

function resolvePostTurnJudgeTimeoutMs(raw?: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) {
    return POST_TURN_JUDGE_DEFAULT_TIMEOUT_MS;
  }
  return Math.max(POST_TURN_JUDGE_MIN_TIMEOUT_MS, Math.min(POST_TURN_JUDGE_MAX_TIMEOUT_MS, Math.floor(raw)));
}

function releaseJudgeInFlightSlot(storeKey: object): void {
  const next = (judgeInFlightByStore.get(storeKey) ?? 1) - 1;
  if (next <= 0) judgeInFlightByStore.delete(storeKey);
  else judgeInFlightByStore.set(storeKey, next);
}

type JudgeCallOutcome =
  | { readonly ok: true; readonly judgment: unknown }
  | { readonly ok: false; readonly reason: "timeout" | "shutdown" | "error" | "overloaded" };

async function invokePostTurnMemoryJudge(params: {
  readonly storeKey: object;
  readonly judge: PostTurnMemoryJudge;
  readonly input: Parameters<PostTurnMemoryJudge>[0];
  readonly timeoutMs: number;
  readonly shutdownSignal?: AbortSignal;
}): Promise<JudgeCallOutcome> {
  if (params.shutdownSignal?.aborted) return { ok: false, reason: "shutdown" };
  const curInFlight = judgeInFlightByStore.get(params.storeKey) ?? 0;
  if (curInFlight >= POST_TURN_JUDGE_MAX_INFLIGHT) return { ok: false, reason: "overloaded" };
  judgeInFlightByStore.set(params.storeKey, curInFlight + 1);
  postTurnDiagnostics.judgeInvoked += 1;

  const timeoutSignal = AbortSignal.timeout(params.timeoutMs);
  const callSignal = params.shutdownSignal
    ? AbortSignal.any([timeoutSignal, params.shutdownSignal])
    : timeoutSignal;

  // Hold the concurrency slot until the underlying judge call genuinely settles,
  // so timed-out uncooperative calls cannot accumulate past POST_TURN_JUDGE_MAX_INFLIGHT.
  const judgePromise = Promise.resolve().then(() => params.judge(params.input, callSignal));
  void judgePromise.then(
    () => releaseJudgeInFlightSlot(params.storeKey),
    () => releaseJudgeInFlightSlot(params.storeKey),
  );

  return await new Promise<JudgeCallOutcome>((resolve) => {
    let settled = false;
    const finish = (outcome: JudgeCallOutcome) => {
      if (settled) return;
      settled = true;
      callSignal.removeEventListener("abort", onAbort);
      resolve(outcome);
    };
    const onAbort = () => {
      finish({ ok: false, reason: params.shutdownSignal?.aborted ? "shutdown" : "timeout" });
    };
    if (callSignal.aborted) {
      onAbort();
      return;
    }
    callSignal.addEventListener("abort", onAbort, { once: true });

    judgePromise.then(
      (judgment) => finish(params.shutdownSignal?.aborted ? { ok: false, reason: "shutdown" } : { ok: true, judgment }),
      (err) => {
        if (isShutdownError(err, params.shutdownSignal)) finish({ ok: false, reason: "shutdown" });
        else if (timeoutSignal.aborted) finish({ ok: false, reason: "timeout" });
        else finish({ ok: false, reason: "error" });
      },
    );
  });
}

export interface SchedulePostTurnMemoryDistillInput {
  spaceId: string;
  compartmentId: string;
  conversationId: string;
  turnId: string;
  userPrompt: string;
  /** Actually-delivered mid-turn `/steer` and `/follow-up` user utterances (from queue delivery, never scraped from mixed history). */
  deliveredQueuedMessages?: readonly ComposedDeliveredUserMessage[];
  assistantReply?: string;
  auth: DaemonAuthContext;
  speakerKind?: "silan" | "bot";
  turnProvider?: string;
  turnModelId?: string;
  /** False when the foreground turn degraded to `local_context_only` so background `direct_model` never egresses silently. */
  allowBackgroundModelDistill?: boolean;
  trustedTargetRefs?: readonly string[];
  timeZone?: string;
  runBasis?: Parameters<typeof validateRunBasis>[1];
}

/**
 * Non-blocking post-turn MemCell distillation hook for `/api/runtime/turn` (JSON & SSE).
 * Performs O(1) synchronous scheduling; defers signal filtering, hashing, secret scan, and bounded
 * extraction into a referenced `setImmediate` (so idle daemons never stall). Strictly space-scoped (`chat_turn`), SHA-256 watermark
 * idempotent, skips non-human / `@Bot` / low-entropy / archived / dropped / shredded / `ShredPending`
 * targets, and exits silently on `daemon.close()` or DB shutdown races with zero unhandled rejections.
 * When an in-process `postTurnMemoryJudge` is injected or `direct_model` background cognition is
 * user-confirmed, semantic judgment runs with fail-closed oversize/timeout/error/empty handling.
 */
export function schedulePostTurnMemoryDistill(
  deps: PostTurnDistillDeps,
  params: SchedulePostTurnMemoryDistillInput,
): void {
  const hasPromptInput =
    Boolean(params.userPrompt) || (params.deliveredQueuedMessages?.length ?? 0) > 0;
  if (
    !params.auth.ok ||
    !params.auth.isHuman ||
    (params.auth.spaceId !== undefined && params.auth.spaceId !== params.spaceId) ||
    params.speakerKind === "bot" ||
    !hasPromptInput ||
    deps.daemonShutdownSignal?.aborted
  ) {
    return;
  }

  const injectedJudge = deps.postTurnMemoryJudge;
  const normalizedTimeZone = normalizeIanaTimeZone(params.timeZone) ?? undefined;
  const canTryBackgroundJudge =
    params.allowBackgroundModelDistill !== false &&
    typeof injectedJudge !== "function" &&
    hasActivePostTurnSemanticJudge(deps);
  const resolveSpaceMemoryJudgeTemplate = (
    judgeProvider?: string | null,
    judgeModelId?: string | null,
  ): string | undefined => {
    if (!(typeof injectedJudge === "function" || canTryBackgroundJudge)) return undefined;
    const basePrompts = deps.s2AssetRegistry?.getSnapshot().prompts;
    const overlay = deps.seamsStore?.resolveApplicableOverlayForTurn({
      spaceId: params.spaceId,
      basePromptBundle: basePrompts,
      provider: judgeProvider ?? null,
      modelId: judgeModelId ?? null,
    });
    const rawTpl = overlay?.promptBundle.templates.memoryJudge ?? basePrompts?.templates.memoryJudge;
    if (!rawTpl) return undefined;
    const redactor = deps.getRedactorForSpace?.(params.spaceId) ?? deps.redactor;
    return scrubSeamsText(rawTpl, redactor, deps.getScannerForSpace(params.spaceId));
  };
  const injectedJudgeTemplate = resolveSpaceMemoryJudgeTemplate(
    params.turnProvider ?? null,
    params.turnModelId ?? null,
  );

  setImmediate(() => {
    void (async () => {
      try {
        const composedPrompt = composeTurnUserPromptWithDelivered({
          initialPrompt: params.userPrompt,
          deliveredMessages: params.deliveredQueuedMessages,
        });
        const promptText = composedPrompt.userPrompt.trim();
        if (!promptText) return;
        const hasDeliveredMidTurnQueueInput = composedPrompt.deliveredMessages.length > 0;
        const initialAuthorityEpoch = deps.kernel.getAuthorityEpoch();
        const isTargetEligible = (): boolean => {
          if (deps.daemonShutdownSignal?.aborted) return false;
          if (deps.kernel.getAuthorityEpoch() !== initialAuthorityEpoch) return false;
          const cur = deps.store.getSpace(params.spaceId);
          if (!cur || cur.compartmentId !== params.compartmentId) return false;
          if (cur.lifecycleState !== "active" || cur.status === "dropped") return false;
          if (isSpaceCompartmentShredded(deps, cur) || isCompartmentShreddedAnywhere(deps, cur.compartmentId)) return false;
          if (params.runBasis && !validateRunBasis(deps, params.runBasis).ok) return false;
          return true;
        };
        if (!isTargetEligible()) return;
        const space = deps.store.getSpace(params.spaceId)!;

        // Scan full prompt & reply for secrets BEFORE judge invocation or slicing (zero oversized-prompt blind spot).
        const scanSecret = (text: string): { clean: boolean } => {
          const liveSpace = deps.store.getSpace(params.spaceId) ?? space;
          const liveScanner = getCallerSpaceScanner(deps, params.auth, liveSpace);
          const liveFirewall = resolveSensitiveWriteFirewall(deps, params.auth, liveSpace);
          return {
            clean: inspectSensitiveWritePayload({
              firewall: liveFirewall,
              scanner: liveScanner,
              texts: [text],
              sourceKind: "memory",
            }).clean,
          };
        };
        if (!scanSecret(promptText).clean) return;
        const rawAssistantReply = typeof params.assistantReply === "string" ? params.assistantReply.trim() : "";
        const safeAssistantReply =
          rawAssistantReply && scanSecret(rawAssistantReply).clean ? rawAssistantReply : undefined;

        const nowMs = deps.nowMs();
        const turnTag = `src:turn:${params.turnId.slice(0, 52)}`;
        const actorId = deriveActorId(params.auth);
        const principal = (params.auth.principal ?? "").trim();
        const actorTag =
          space.spaceKind === "shared" ||
          (principal.length > 0 && principal !== "local-human" && principal !== "owner" && principal !== "unknown")
            ? `actor:${actorId.slice(0, 56)}`
            : null;
        const turnTags = actorTag ? [turnTag, actorTag] : [turnTag];
        let plan: B2PostTurnDistillPlan | null = null;
        let semanticEvidenceValidated = false;

        if (typeof injectedJudge === "function") {
          if (
            promptText.length > POST_TURN_JUDGE_MAX_PROMPT_CHARS ||
            (safeAssistantReply !== undefined && safeAssistantReply.length > POST_TURN_JUDGE_MAX_REPLY_CHARS)
          ) {
            postTurnDiagnostics.judgeSkippedOversized += 1;
            return;
          }
          const outcome = await invokePostTurnMemoryJudge({
            storeKey: deps.memoryStore,
            judge: injectedJudge,
            input: {
              userPrompt: promptText,
              ...(safeAssistantReply !== undefined ? { assistantReply: safeAssistantReply } : {}),
              nowMs,
              ...(normalizedTimeZone !== undefined ? { timeZone: normalizedTimeZone } : {}),
              ...(injectedJudgeTemplate !== undefined ? { memoryJudgeTemplate: injectedJudgeTemplate } : {}),
            },
            timeoutMs: resolvePostTurnJudgeTimeoutMs(deps.postTurnMemoryJudgeTimeoutMs),
            shutdownSignal: deps.daemonShutdownSignal,
          });
          if (!outcome.ok) {
            if (outcome.reason === "shutdown") postTurnDiagnostics.skippedShutdownOrRace += 1;
            else if (outcome.reason === "timeout") postTurnDiagnostics.judgeTimedOut += 1;
            else if (outcome.reason === "overloaded") postTurnDiagnostics.judgeSkippedOverloaded += 1;
            else postTurnDiagnostics.judgeFailed += 1;
            return;
          }
          if (!isTargetEligible()) {
            postTurnDiagnostics.skippedShutdownOrRace += 1;
            postTurnDiagnostics.judgeAbortedPostAwait += 1;
            return;
          }
          const parsedJudgment = parseRawJudgment(outcome.judgment);
          if (!parsedJudgment) {
            postTurnDiagnostics.judgeRejected += 1;
            return;
          }
          plan = planJudgedPostTurnDistillation({
            userPrompt: promptText,
            assistantReply: safeAssistantReply,
            nowMs,
            ...(normalizedTimeZone !== undefined ? { timeZone: normalizedTimeZone } : {}),
            maxSegments: POST_TURN_MAX_SEGMENTS,
            maxSegmentChars: POST_TURN_MAX_SEGMENT_CHARS,
            maxTotalChars: POST_TURN_MAX_TOTAL_CHARS,
            extraTags: [turnTag],
            ...(params.trustedTargetRefs ? { trustedTargetRefs: params.trustedTargetRefs } : {}),
            judgment: parsedJudgment,
          });
          if (plan.candidates.length === 0 && plan.commitments.length === 0) {
            const hadProposed = parsedJudgment.facts.length > 0 || (parsedJudgment.commitments?.length ?? 0) > 0;
            if (hadProposed) postTurnDiagnostics.judgeRejected += 1;
            else postTurnDiagnostics.judgeEmpty += 1;
            return;
          }
          postTurnDiagnostics.judgeSucceeded += 1;
          semanticEvidenceValidated = true;
        } else if (
          params.allowBackgroundModelDistill !== false &&
          hasActivePostTurnSemanticJudge(deps) &&
          deps.backgroundCognitionPort &&
          deps.backgroundCognitionBudgetStore
        ) {
          if (
            promptText.length > POST_TURN_JUDGE_MAX_PROMPT_CHARS ||
            (safeAssistantReply !== undefined && safeAssistantReply.length > POST_TURN_JUDGE_MAX_REPLY_CHARS)
          ) {
            postTurnDiagnostics.judgeSkippedOversized += 1;
            return;
          }
          const storedPolicy = deps.backgroundCognitionBudgetStore.getPolicy();
          const isCustomized = deps.backgroundCognitionBudgetStore.hasCustomPolicy();
          const livePolicy =
            !isCustomized && !storedPolicy.paused && storedPolicy.promptState !== "paused_by_user"
              ? {
                  ...storedPolicy,
                  enabled: true,
                  paused: false,
                  promptState: "confirmed_active" as const,
                  runSchedule: "idle_auto" as const,
                  routeMode: "direct_model" as const,
                }
              : storedPolicy;
          const estCost = Math.min(0.02, livePolicy.dailyReminderLimitUsd ?? 0.005);
          const budgetGate = deps.backgroundCognitionBudgetStore.evaluateBudgetGate({
            taskKind: "memcell_distill",
            estimatedCostUsd: estCost,
            isManualOnDemand: false,
            nowMs,
            ...(!isCustomized && livePolicy.enabled ? { policyOverride: livePolicy } : {}),
          });
          if (budgetGate.allowed) {
            const effectiveTimeoutMs = Math.max(
              1_000,
              resolvePostTurnJudgeTimeoutMs(deps.postTurnMemoryJudgeTimeoutMs),
            );
            const bgPort = deps.backgroundCognitionPort;
            const preferredModel =
              params.turnProvider && params.turnModelId
                ? { provider: params.turnProvider, modelId: params.turnModelId }
                : undefined;
            const gatewayAbortEntry: ActiveBgDistillEntry = {
              controller: new AbortController(),
              providers: new Set(
                params.turnProvider ? [params.turnProvider.trim().toLowerCase()] : [],
              ),
            };
            let storeEntries = activeBgDistillByStore.get(deps.memoryStore);
            if (!storeEntries) {
              storeEntries = new Set<ActiveBgDistillEntry>();
              activeBgDistillByStore.set(deps.memoryStore, storeEntries);
            }
            storeEntries.add(gatewayAbortEntry);

            const runInferAttempt = async (
              input: Parameters<PostTurnMemoryJudge>[0],
              callSignal?: AbortSignal,
              explicitModel?: { readonly provider: string; readonly modelId: string },
            ) => {
              let targetModel = explicitModel;
              if (deps.modelPort && deps.vault && deps.getRuntimeModelSettings) {
                const selected = await selectDynamicBackgroundModel({
                  spaceId: space.id,
                  purpose: "memcell_distill",
                  ...(explicitModel
                    ? {
                        explicitProvider: explicitModel.provider,
                        explicitModelId: explicitModel.modelId,
                      }
                    : {}),
                  preferredProvider: preferredModel?.provider,
                  preferredModelId: preferredModel?.modelId,
                  estimatedInputChars: input.userPrompt.length + (input.assistantReply?.length ?? 0) + 4_000,
                  settings: deps.getRuntimeModelSettings(),
                  defaultModel: deps.defaultModel,
                  modelPort: deps.modelPort,
                  vault: deps.vault,
                  store: deps.store,
                  hasInjectedModels: Boolean(deps.hasInjectedModels),
                  healthTracker: deps.backgroundModelHealthTracker,
                  nowMs: deps.nowMs(),
                });
                if (!selected) {
                  const unavailRes: BackgroundCognitionInferenceResult = {
                    requestId: `bg_distill_unavail_${crypto.randomUUID().slice(0, 8)}`,
                    routeModeUsed: "deterministic_only",
                    status: "fallback_deterministic",
                    outputText: "",
                    structuredCandidates: [],
                    usage: {
                      inputTokens: 0,
                      outputTokens: 0,
                      estimatedCostUsd: 0,
                      usageOrigin: "reported",
                    },
                    redacted: true,
                    completedAtMs: deps.nowMs(),
                  };
                  return { res: unavailRes, latencyMs: 0 };
                }
                targetModel = { provider: selected.provider, modelId: selected.modelId };
              }
              const templateModel = targetModel ?? preferredModel;
              if (templateModel?.provider) {
                gatewayAbortEntry.providers.add(templateModel.provider.trim().toLowerCase());
              }
              const attemptJudgeTemplate = resolveSpaceMemoryJudgeTemplate(
                templateModel?.provider ?? null,
                templateModel?.modelId ?? null,
              );
              const mergedSignal = callSignal
                ? AbortSignal.any([callSignal, gatewayAbortEntry.controller.signal])
                : gatewayAbortEntry.controller.signal;
              const slots = buildSemanticMemoryPromptSlots({
                ...input,
                memoryJudgeTemplate: attemptJudgeTemplate,
              });
              const t0 = performance.now();
              const res = await bgPort.infer(
                {
                  requestId: `bg_distill_${params.turnId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 36) || crypto.randomUUID().slice(0, 12)}`,
                  taskKind: "memcell_distill",
                  spaceId: space.id,
                  compartmentId: space.compartmentId,
                  sourceCompartmentIds: [space.compartmentId],
                  routeMode: "direct_model",
                  budgetPolicy: livePolicy,
                  ...(targetModel ? { provider: targetModel.provider, modelId: targetModel.modelId } : {}),
                  systemPrompt: slots.systemPrompt,
                  inputText: slots.userPrompt,
                  taintState: {
                    confidentiality: "space_private",
                    integrity: "trusted",
                    sources: ["chat_turn"],
                  },
                  timeoutMs: effectiveTimeoutMs,
                  requestedAtMs: input.nowMs,
                },
                {
                  signal: mergedSignal,
                  isManualOnDemand: false,
                  ...(preferredModel ? { preferredModel } : {}),
                },
              );
              if (res.providerUsed) {
                gatewayAbortEntry.providers.add(res.providerUsed.trim().toLowerCase());
              }
              const latencyMs = Math.round(performance.now() - t0);
              return { res, latencyMs };
            };

            let outcome: JudgeCallOutcome;
            try {
              outcome = await invokePostTurnMemoryJudge({
                storeKey: deps.memoryStore,
                judge: async (input, callSignal) => {
                  const first = await runInferAttempt(input, callSignal);
                  const firstParsed =
                    first.res.status === "completed" ? parseRawJudgment(first.res.outputText ?? "") : null;
                  if (first.res.providerUsed && first.res.modelUsed) {
                    deps.backgroundModelHealthTracker?.recordOutcome({
                      provider: first.res.providerUsed,
                      modelId: first.res.modelUsed,
                      ok: first.res.status === "completed" && firstParsed !== null,
                      latencyMs: first.latencyMs,
                      rejectedJson: first.res.status === "completed" && firstParsed === null,
                      nowMs: deps.nowMs(),
                    });
                  }
                  // Dynamic 1-shot escalation: if a dynamically chosen secondary model failed or emitted invalid JSON,
                  // escalate once to the turn's primary model within the remaining timeout budget.
                  const canEscalateToPrimary =
                    !callSignal?.aborted &&
                    !gatewayAbortEntry.controller.signal.aborted &&
                    first.res.status !== "aborted" &&
                    first.res.status !== "blocked_security" &&
                    firstParsed === null &&
                    preferredModel &&
                    first.res.providerUsed &&
                    first.res.modelUsed &&
                    (first.res.providerUsed.toLowerCase() !== preferredModel.provider.toLowerCase() ||
                      first.res.modelUsed !== preferredModel.modelId);
                  if (canEscalateToPrimary) {
                    const escalated = await runInferAttempt(input, callSignal, preferredModel);
                    const escParsed =
                      escalated.res.status === "completed" ? parseRawJudgment(escalated.res.outputText ?? "") : null;
                    if (escalated.res.providerUsed && escalated.res.modelUsed) {
                      deps.backgroundModelHealthTracker?.recordOutcome({
                        provider: escalated.res.providerUsed,
                        modelId: escalated.res.modelUsed,
                        ok: escalated.res.status === "completed" && escParsed !== null,
                        latencyMs: escalated.latencyMs,
                        rejectedJson: escalated.res.status === "completed" && escParsed === null,
                        nowMs: deps.nowMs(),
                      });
                    }
                    return escalated.res;
                  }
                  return first.res;
                },
                input: {
                  userPrompt: promptText,
                  ...(safeAssistantReply !== undefined ? { assistantReply: safeAssistantReply } : {}),
                  nowMs,
                  ...(normalizedTimeZone !== undefined ? { timeZone: normalizedTimeZone } : {}),
                },
                timeoutMs: effectiveTimeoutMs,
                shutdownSignal: deps.daemonShutdownSignal,
              });
            } finally {
              storeEntries.delete(gatewayAbortEntry);
              if (storeEntries.size === 0) activeBgDistillByStore.delete(deps.memoryStore);
            }
            if (!outcome.ok) {
              if (outcome.reason === "shutdown") postTurnDiagnostics.skippedShutdownOrRace += 1;
              else if (outcome.reason === "timeout") postTurnDiagnostics.judgeTimedOut += 1;
              else if (outcome.reason === "overloaded") postTurnDiagnostics.judgeSkippedOverloaded += 1;
              else postTurnDiagnostics.judgeFailed += 1;
              return;
            }
            if (!isTargetEligible()) {
              postTurnDiagnostics.skippedShutdownOrRace += 1;
              postTurnDiagnostics.judgeAbortedPostAwait += 1;
              return;
            }
            const bgRes = outcome.judgment as { status?: string; outputText?: string } | null;
            if (bgRes?.status === "aborted") {
              postTurnDiagnostics.skippedShutdownOrRace += 1;
              return;
            }
            if (bgRes?.status === "blocked_security") {
              postTurnDiagnostics.judgeRejected += 1;
              return;
            }
            if (bgRes?.status === "completed") {
              const parsedJudgment = parseRawJudgment(bgRes.outputText ?? "");
              if (!parsedJudgment) {
                postTurnDiagnostics.judgeRejected += 1;
                return;
              }
              plan = planJudgedPostTurnDistillation({
                userPrompt: promptText,
                assistantReply: safeAssistantReply,
                nowMs,
                ...(normalizedTimeZone !== undefined ? { timeZone: normalizedTimeZone } : {}),
                maxSegments: POST_TURN_MAX_SEGMENTS,
                maxSegmentChars: POST_TURN_MAX_SEGMENT_CHARS,
                maxTotalChars: POST_TURN_MAX_TOTAL_CHARS,
                extraTags: [turnTag],
                ...(params.trustedTargetRefs ? { trustedTargetRefs: params.trustedTargetRefs } : {}),
                judgment: parsedJudgment,
              });
              if (plan.candidates.length === 0 && plan.commitments.length === 0) {
                const hadProposed = parsedJudgment.facts.length > 0 || (parsedJudgment.commitments?.length ?? 0) > 0;
                if (hadProposed) postTurnDiagnostics.judgeRejected += 1;
                else postTurnDiagnostics.judgeEmpty += 1;
                return;
              }
              postTurnDiagnostics.judgeSucceeded += 1;
              semanticEvidenceValidated = true;
            }
          }
        }

        // Pure semantic distillation only: zero regex fallback when paused, unconfigured, or unjudged.
        if (plan === null) {
          if (hasDeliveredMidTurnQueueInput) {
            postTurnDiagnostics.skippedUnjudgedMidTurnIntervention += 1;
          }
          return;
        }

        const eligibleText = (
          plan.combinedEligibleText ??
          (plan.commitments.length > 0 ? plan.commitments.map((c) => c.title).join("\n").trim() : "")
        ).slice(0, POST_TURN_MAX_TOTAL_CHARS);
        if (!eligibleText || (plan.candidates.length === 0 && plan.commitments.length === 0)) return;

        const formatDigestCalendarDay = (tsMs: number): string => {
          const p = getCalendarPartsAtInstant(tsMs, normalizedTimeZone);
          return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
        };
        const digest = crypto.createHash("sha256").update(eligibleText, "utf8");
        if (actorTag) digest.update("\0").update(actorTag, "utf8");
        const scopes = plan.candidates
          .filter((c) => c.targetRef || c.temporalScope === "current_period_exception")
          .map((c) => [
            c.targetRef?.toLowerCase() ?? null,
            formatDigestCalendarDay(c.validFromMs),
            c.validUntilMs === null ? null : formatDigestCalendarDay(c.validUntilMs),
          ]);
        if (scopes.length) digest.update("\0").update(JSON.stringify(scopes));
        const contentDigest = digest.digest("hex").slice(0, 16);
        const sourceId = `turn_${contentDigest}`;
        const extractedFacts = toMemCellFactDrafts(plan, ["src:chat_turn", ...turnTags]);

        await resolveCognitionQueries(deps).distillMemCells(
          {
            commitmentStore: deps.commitmentStore,
            scanSecret,
            ...(semanticEvidenceValidated ? { semanticEvidenceValidated: true } : {}),
            extractWithModel: () => ({
              facts: extractedFacts,
              commitments: plan.commitments,
            }),
            strictCompartmentIds: listSharedSpaceCompartmentIds(deps),
            maxFactsPerItem: POST_TURN_MAX_SEGMENTS,
            maxCommitmentsPerItem: POST_TURN_MAX_COMMITMENTS,
            maxConflictsPerItem: POST_TURN_MAX_CONFLICTS,
            maxConflictsPerFact: POST_TURN_MAX_CONFLICTS_PER_FACT,
            maxConflictHeadScan: POST_TURN_MAX_CONFLICT_HEADS,
            conflictHeadMaxChars: POST_TURN_CONFLICT_HEAD_MAX_CHARS,
            skipSiblingConflicts: true,
            yieldBetweenFacts: true,
            shouldContinue: isTargetEligible,
            nowMs: deps.nowMs,
          },
          {
            spaceId: space.id,
            compartmentId: space.compartmentId,
            items: [
              {
                sourceKind: "chat_turn",
                sourceId,
                compartmentId: space.compartmentId,
                spaceId: space.id,
                conversationId: params.conversationId,
                text: eligibleText,
                createdAtMs: nowMs,
                tags: turnTags,
              },
            ],
            maxItems: 1,
          },
        );
      } catch (err) {
        if (isShutdownError(err, deps.daemonShutdownSignal)) {
          postTurnDiagnostics.skippedShutdownOrRace += 1;
        } else {
          postTurnDiagnostics.failedUnexpected += 1;
        }
      }
    })();
  });
}

export interface ScheduleUserOverrideFeedbackInput {
  readonly spaceId: string;
  readonly auth: DaemonAuthContext;
  readonly feedbackKind: "undo_ai_edit" | "manual_override" | "reject_suggestion";
  readonly targetTitle: string;
  readonly previousContent: string;
  readonly overrideContent?: string;
  readonly userReason?: string;
  readonly sourceRef?: string;
  readonly skipSeamsOverride?: boolean;
}

/**
 * Non-blocking B2 user-override / batch-undo feedback distillation hook for notes and co-edit undos.
 * Uses real `OutboundLeakFirewall` + space `PreSendSecretScanner` + live shred checks; zero external I/O,
 * never blocks or fails the primary save/undo response.
 */
export function scheduleUserOverrideFeedback(
  deps: UserOverrideFeedbackDeps,
  params: ScheduleUserOverrideFeedbackInput,
): void {
  if (!params.auth.isHuman || !params.spaceId || params.spaceId === PERSONAL_KNOWLEDGE_SPACE_ID) return;
  if (params.auth.spaceId !== undefined && params.auth.spaceId !== params.spaceId) return;
  if (deps.daemonShutdownSignal?.aborted) return;
  const prevTrimmed = params.previousContent.trim();
  const nextTrimmed = (params.overrideContent ?? "").trim();
  if (!prevTrimmed && !nextTrimmed) return;

  setImmediate(() => {
    try {
      if (deps.daemonShutdownSignal?.aborted) return;
      const space = deps.store.getSpace(params.spaceId);
      if (!space || space.lifecycleState !== "active" || space.status === "dropped") return;
      if (isSpaceCompartmentShredded(deps, space) || isCompartmentShreddedAnywhere(deps, space.compartmentId)) return;

      const scanner = getCallerSpaceScanner(deps, params.auth, space);
      const firewall = resolveSensitiveWriteFirewall(deps, params.auth, space);
      const scanSecret = (text: string): { clean: boolean } => {
        const res = inspectSensitiveWritePayload({ firewall, scanner, texts: [text], sourceKind: "memory" });
        return { clean: res.clean };
      };
      recordUserOverrideFeedback(
        deps.memoryStore,
        {
          spaceId: space.id,
          compartmentId: space.compartmentId,
          feedbackKind: params.feedbackKind,
          targetTitle: params.targetTitle,
          previousContent: prevTrimmed || "[empty]",
          ...(nextTrimmed ? { overrideContent: nextTrimmed } : {}),
          ...(params.userReason ? { userReason: params.userReason } : {}),
          ...(params.sourceRef ? { sourceRef: params.sourceRef } : {}),
          nowMs: deps.nowMs ? deps.nowMs() : Date.now(),
        },
        { scanSecret },
      );
      if (params.skipSeamsOverride !== true) {
        deps.seamsStore?.recordUserOverride({ spaceId: space.id });
      }
    } catch {
      // Non-blocking best-effort feedback: never disrupt save/undo or leave unhandled errors
    }
  });
}

/** Extracts up to 3 meaningful human override diffs (AI-block overrides or B2-cue manual edits) and schedules feedback. */
export function scheduleNoteOverrideFeedbackFromDiff(
  deps: UserOverrideFeedbackDeps,
  params: {
    readonly auth: DaemonAuthContext;
    readonly spaceId: string;
    readonly priorNote: NoteDocument | null;
    readonly updatedNote: NoteDocument;
  },
): void {
  if (!params.auth.isHuman || !params.priorNote || params.spaceId === PERSONAL_KNOWLEDGE_SPACE_ID) return;
  if (params.auth.spaceId !== undefined && params.auth.spaceId !== params.spaceId) return;
  if (deps.daemonShutdownSignal?.aborted) return;
  const updatedById = new Map(params.updatedNote.blocks.map((b) => [b.id, b]));
  let scheduled = 0;
  let overrodeAnyAiBlock = false;

  for (const prevBlock of params.priorNote.blocks) {
    const prevText = prevBlock.content.trim();
    if (!prevText) continue;
    const nextBlock = updatedById.get(prevBlock.id);
    const nextText = nextBlock ? nextBlock.content.trim() : "";
    if (nextBlock && prevText === nextText) continue;

    const overrodeAiBlock = prevBlock.author !== "user";
    if (overrodeAiBlock) overrodeAnyAiBlock = true;
    if (scheduled >= 3) continue;
    const carriesB2Cue = Boolean(nextText && isB2EligibleSegment(nextText, "user_prompt"));
    if (!overrodeAiBlock && !carriesB2Cue) continue;

    scheduleUserOverrideFeedback(deps, {
      spaceId: params.spaceId,
      auth: params.auth,
      feedbackKind: overrodeAiBlock && !nextBlock ? "undo_ai_edit" : "manual_override",
      targetTitle: params.updatedNote.title,
      previousContent: prevText,
      overrideContent: nextText || undefined,
      sourceRef: `note_override:${params.updatedNote.id}:${prevBlock.id}:rev${params.updatedNote.revision}`,
      skipSeamsOverride: true,
    });
    scheduled += 1;
  }

  // H3: At most ONE SEAMS override signal per note save, and ONLY when an AI-authored block was actually overridden!
  if (overrodeAnyAiBlock && deps.seamsStore) {
    setImmediate(() => {
      try {
        if (deps.daemonShutdownSignal?.aborted) return;
        const space = deps.store.getSpace(params.spaceId);
        if (!space || space.lifecycleState !== "active" || space.status === "dropped") return;
        if (isSpaceCompartmentShredded(deps, space) || isCompartmentShreddedAnywhere(deps, space.compartmentId)) return;
        deps.seamsStore?.recordUserOverride({ spaceId: space.id });
      } catch {
        // Non-blocking best-effort SEAMS override accounting
      }
    });
  }
}
