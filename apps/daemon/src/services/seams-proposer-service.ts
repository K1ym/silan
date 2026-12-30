import crypto from "node:crypto";
import {
  buildSeamsProposerPromptSlots,
  containsExternalHardBoundaryBypass,
  containsInlineCliCredential,
  containsUnstrippedHostPath,
  describeSeamsEditableTargetsForProposer,
  describeSeamsPeerActiveRevisionsForProposer,
  parseRawSeamsProposerOutput,
  validateSeamsProposerOutput,
  type SeamsProposerPromptSlots,
} from "../../../../packages/cognition/src/index.ts";
import {
  SeamsProposerResultSchema,
  type BackgroundCognitionInferenceResult,
  type SeamsActiveRevision,
  type SeamsFailureTrajectoryEvidence,
  type SeamsProposerResult,
  type Space,
} from "../../../../packages/contracts/src/index.ts";
import {
  BudgetExceededError,
  UnrepresentableSpendCapError,
  UnverifiedModelPricingError,
  type ResolvedDirectModelConfig,
} from "../../../../packages/ports/src/index.ts";
import type { OutputRedactor, PreSendSecretScanner } from "../../../../packages/secrets/src/index.ts";
import { validatePlaybookBots } from "../routes/playbooks.ts";
import { isSpaceCompartmentShredded } from "../runtime/basis.ts";
import { canCallProviderModel, findConfiguredCustomGateway, getCallerSpaceScanner, resolveProviderApiKey } from "../runtime/tools.ts";
import { scrubSeamsPromptBundle, scrubSeamsText } from "../s2/space-instructions.ts";
import { isLoopbackHost } from "../security/auth.ts";
import { inspectSensitiveWritePayload, resolveSensitiveWriteFirewall } from "../security/sensitive-write-guard.ts";
import { listSharedSpaceCompartmentIds } from "../security/shared-space-policy.ts";
import { buildCompartmentShredded410Body } from "../stores/cursor-monotonic.ts";
import type { DaemonAuthContext, RouteSafeDaemonDeps } from "../types.ts";
import { selectDynamicBackgroundModel } from "./dynamic-background-model.ts";

const DEFAULT_SEAMS_PROPOSER_TIMEOUT_MS = 45_000;
const REDACTED_PLACEHOLDER_RX = /\[REDACTED(?::[^\]]+)?\]/;
const inFlightDraftProbesByStore = new WeakMap<object, Set<string>>();

function getStoreInFlightProbeSet(storeKey: object): Set<string> {
  let set = inFlightDraftProbesByStore.get(storeKey);
  if (!set) {
    set = new Set<string>();
    inFlightDraftProbesByStore.set(storeKey, set);
  }
  return set;
}

export interface SeamsProposerDrafterOverrideResult {
  readonly rawText: string;
  readonly providerUsed: string;
  readonly modelUsed: string;
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly costUsd?: number;
}

export type SeamsProposerDrafterOverride = (
  slots: SeamsProposerPromptSlots,
  signal?: AbortSignal,
) => Promise<SeamsProposerDrafterOverrideResult>;

export function collectStringsFromUnknownPayload(val: unknown, out: string[], depth = 0): void {
  if (depth > 8 || val === null || val === undefined) return;
  if (typeof val === "string") {
    if (val.length > 0) out.push(val);
    return;
  }
  if (Array.isArray(val)) {
    for (const item of val) collectStringsFromUnknownPayload(item, out, depth + 1);
    return;
  }
  if (typeof val === "object") {
    for (const v of Object.values(val as Record<string, unknown>)) {
      collectStringsFromUnknownPayload(v, out, depth + 1);
    }
  }
}

export function hasDetectedSecretInSeamsTexts(
  deps: RouteSafeDaemonDeps,
  auth: DaemonAuthContext,
  space: Space,
  texts: readonly string[],
): boolean {
  if (texts.length === 0) return false;
  const scanner = getCallerSpaceScanner(deps, auth, space);
  const firewall = resolveSensitiveWriteFirewall(deps, auth, space);
  const check = inspectSensitiveWritePayload({
    firewall,
    scanner,
    texts: [...texts],
    sourceKind: "note",
  });
  if (!check.clean) return true;
  const authRedactor = deps.getRedactorForAuth(auth);
  const spaceRedactor = deps.getRedactorForSpace(space.id);
  for (const t of texts) {
    if (authRedactor.size() > 0 && authRedactor.redactText(t) !== t) return true;
    if (spaceRedactor.size() > 0 && spaceRedactor.redactText(t) !== t) return true;
    if (deps.redactor.size() > 0 && deps.redactor.redactText(t) !== t) return true;
  }
  return false;
}

function scrubActiveRevisionForProposer(
  rev: SeamsActiveRevision,
  redactor: OutputRedactor,
  scanner: PreSendSecretScanner,
): SeamsActiveRevision {
  const p = rev.patch;
  if (p.kind === "playbook_clause") {
    return { ...rev, patch: { ...p, clauseText: scrubSeamsText(p.clauseText, redactor, scanner) } };
  }
  if (p.kind === "tool_guideline") {
    return { ...rev, patch: { ...p, guidelines: p.guidelines.map((g) => scrubSeamsText(g, redactor, scanner)) } };
  }
  if (p.kind === "prompt_template") {
    return { ...rev, patch: { ...p, content: scrubSeamsText(p.content, redactor, scanner) } };
  }
  return rev;
}

function inferDefaultBillingSourceForModel(
  deps: Pick<RouteSafeDaemonDeps, "modelPort">,
  cfg: ResolvedDirectModelConfig,
): "local_model" | "metered_api" {
  const profile = deps.modelPort.resolveModelProfile(cfg.provider, cfg.modelId);
  if (profile.pricing.status === "known") {
    return profile.pricing.isFree ? "local_model" : "metered_api";
  }
  const provLower = cfg.provider.trim().toLowerCase();
  const isNamedLocalRuntime =
    provLower === "ollama" ||
    provLower === "local" ||
    provLower === "lmstudio" ||
    provLower === "llamacpp" ||
    provLower === "llama.cpp" ||
    provLower === "vllm";
  if (isNamedLocalRuntime && !cfg.apiKey) return "local_model";
  if (cfg.baseUrl && !cfg.apiKey) {
    try {
      if (isLoopbackHost(new URL(cfg.baseUrl).hostname)) return "local_model";
    } catch { /* ignore invalid baseUrl */ }
  }
  return "metered_api";
}

function mapBudgetErrorTo402(
  err: BudgetExceededError | UnverifiedModelPricingError | UnrepresentableSpendCapError,
): DraftSeamsProposalOutcome {
  const code = "code" in err && typeof err.code === "string" ? err.code : "SpendBudgetExceeded";
  return {
    ok: false,
    status: 402,
    body: { error: err.message, code, proposal: null },
  };
}

export type DraftSeamsProposalOutcome =
  | { readonly ok: true; readonly status: 200 | 201; readonly result: SeamsProposerResult }
  | { readonly ok: false; readonly status: 400 | 402 | 403 | 404 | 409 | 410 | 422 | 503; readonly body: Record<string, unknown> };

/**
 * Governed autonomous SEAMS soft-patch proposer (`P2.5`):
 * - Pre-checks server-minted `probeId` lease, in-flight deduplication, live target actionable scope,
 *   same-Space active `supportingMemoryIds`, contributor Bots, and input/snapshot Vault secret hygiene BEFORE any model call.
 * - Fails closed (0 model calls, 0 DB writes) when user paused/disabled background cognition, configured non-`direct_model` routeMode,
 *   hit metered spend limits, or lacks a callable same-trust-domain model.
 * - Pins Attempt 1 & optional 1-shot escalation strictly to verified same-trust-domain `ResolvedDirectModelConfig` candidates.
 * - Re-verifies post-await Space & contributor Bot lifecycle (zero TOCTOU resurrection after `Forget`/archive) before atomic persistence.
 */
export async function draftAndSubmitSeamsProposal(params: {
  readonly deps: RouteSafeDaemonDeps;
  readonly auth: DaemonAuthContext;
  readonly space: Space;
  readonly probeId: string;
  readonly trajectory: SeamsFailureTrajectoryEvidence;
  readonly explicitProvider?: string;
  readonly explicitModelId?: string;
  readonly preferredProvider?: string;
  readonly preferredModelId?: string;
  readonly autoSubmit?: boolean;
  readonly timeoutMs?: number;
  readonly maxActiveCharsCeiling?: number;
  readonly drafterOverride?: SeamsProposerDrafterOverride;
}): Promise<DraftSeamsProposalOutcome> {
  const { deps, auth, space, probeId, trajectory } = params;
  if (!deps.seamsStore) {
    return { ok: false, status: 503, body: { error: "SeamsStoreUnavailable", proposal: null } };
  }
  if ((params.explicitModelId && !params.explicitProvider) || (params.preferredModelId && !params.preferredProvider)) {
    return {
      ok: false,
      status: 400,
      body: {
        error: "InvalidModelSelection: provider is required when modelId is specified (and preferredProvider when preferredModelId is specified)",
        proposal: null,
      },
    };
  }
  if (
    params.explicitProvider &&
    params.preferredProvider &&
    params.explicitProvider.trim().toLowerCase() !== params.preferredProvider.trim().toLowerCase()
  ) {
    return {
      ok: false,
      status: 400,
      body: {
        error: "InvalidModelSelection: preferredProvider must match explicitProvider to prevent cross-provider trust-domain escape",
        proposal: null,
      },
    };
  }
  const seamsStore = deps.seamsStore;

  // 1. Pre-check contributor Bots, server-minted `probeId` lease, and same-Space `supportingMemoryIds` BEFORE any LLM call
  const botCheck = validatePlaybookBots(deps, space, trajectory.contributorBotIds);
  if (!botCheck.ok) {
    return { ok: false, status: botCheck.status, body: { error: botCheck.error, proposal: null } };
  }

  const strictCmps = new Set<string>(listSharedSpaceCompartmentIds(deps));
  const preflight = seamsStore.preflightProposalDraft({
    spaceId: space.id,
    compartmentId: space.compartmentId,
    probeId,
    authorityEpoch: deps.kernel.getAuthorityEpoch(),
    supportingMemoryIds: trajectory.supportingMemoryIds,
    strictCompartmentIds: strictCmps,
  });
  if (!preflight.ok) {
    return {
      ok: false,
      status: 422,
      body: { error: "SeamsTargetValidationBlocked", proposal: null, issues: preflight.issues },
    };
  }

  // L9: Prevent concurrent duplicate LLM spend on the same `probeId`
  const inFlightSet = getStoreInFlightProbeSet(seamsStore);
  const probeLockKey = `${space.id}\0${probeId}`;
  if (inFlightSet.has(probeLockKey)) {
    return {
      ok: false,
      status: 409,
      body: { error: "ProbeDraftAlreadyInFlight", code: "ProbeDraftAlreadyInFlight", proposal: null },
    };
  }
  inFlightSet.add(probeLockKey);

  try {
    // 2. Scan input trajectory evidence (including external CLI harness `executorSource`) for Vault credentials,
    //    secret patterns, and unstripped host filesystem paths BEFORE any LLM call (0 calls, 0 DB writes on violation)
    const execSrc = trajectory.executorSource;
    const inputTexts: string[] = [
      trajectory.failedPrompt,
      trajectory.userCorrection,
      ...trajectory.observedToolCalls,
      ...(trajectory.failedDraftExcerpt ? [trajectory.failedDraftExcerpt] : []),
      ...(trajectory.adjacentSafetyHint ? [trajectory.adjacentSafetyHint] : []),
      ...(execSrc?.sessionRef ? [execSrc.sessionRef] : []),
      ...(execSrc?.toolCallSummary ?? []),
    ];
    if (hasDetectedSecretInSeamsTexts(deps, auth, space, inputTexts)) {
      return {
        ok: false,
        status: 422,
        body: {
          error: "SecretDetectedInProposerInput",
          proposal: null,
          issues: [
            {
              index: -1,
              code: "secret_detected_in_proposal",
              message: "Trajectory evidence contains Vault credentials or secret patterns; refusing background egress.",
            },
          ],
        },
      };
    }
    if (execSrc) {
      if (inputTexts.some((t) => containsInlineCliCredential(t))) {
        return {
          ok: false,
          status: 422,
          body: {
            error: "SecretDetectedInProposerInput",
            proposal: null,
            issues: [
              {
                index: -1,
                code: "secret_detected_in_proposal",
                message:
                  "External harness trajectory contains unstripped inline CLI credentials or tokens; refusing background egress.",
              },
            ],
          },
        };
      }
      for (const textField of inputTexts) {
        const bypassCode = containsExternalHardBoundaryBypass(textField);
        if (bypassCode) {
          return {
            ok: false,
            status: 422,
            body: {
              error: "SeamsTargetValidationBlocked",
              proposal: null,
              issues: [
                {
                  index: -1,
                  code: bypassCode,
                  message:
                    "External harness trajectory attempts to modify or bypass a permanently hard-locked kernel, sandbox, or approval boundary.",
                },
              ],
            },
          };
        }
      }
      if (inputTexts.some((t) => containsUnstrippedHostPath(t))) {
        return {
          ok: false,
          status: 422,
          body: {
            error: "UnsafeExternalExecutorEvidence",
            proposal: null,
            issues: [
              {
                index: -1,
                code: "unsafe_external_executor_evidence",
                message:
                  "External harness trajectory contains unstripped host filesystem paths; sanitize through adaptControlledHarnessFailureToSeams first.",
              },
            ],
          },
        };
      }
    }

    // 3. Enforce Background Cognition User Pause / Disable / Route Sovereignty Gate (0 silent calls, 0 DB writes)
    if (!deps.backgroundCognitionBudgetStore || (!deps.backgroundCognitionPort && !params.drafterOverride)) {
      return {
        ok: false,
        status: 503,
        body: { error: "BackgroundCognitionUnavailable", code: "BackgroundCognitionUnavailable", proposal: null },
      };
    }
    const budgetStore = deps.backgroundCognitionBudgetStore;
    const storedPolicy = budgetStore.getPolicy();
    const isCustomized = budgetStore.hasCustomPolicy();

    if (storedPolicy.paused === true || storedPolicy.promptState === "paused_by_user") {
      return {
        ok: false,
        status: 409,
        body: { error: "BackgroundCognitionPaused", code: "BackgroundCognitionPaused", proposal: null },
      };
    }
    if (isCustomized) {
      if (
        !storedPolicy.enabled ||
        storedPolicy.routeMode === "deterministic_only" ||
        storedPolicy.promptState === "awaiting_first_enable" ||
        storedPolicy.promptState === "awaiting_threshold_decision"
      ) {
        return {
          ok: false,
          status: 409,
          body: { error: "BackgroundCognitionDisabled", code: "BackgroundCognitionDisabled", proposal: null },
        };
      }
      if (storedPolicy.routeMode !== "direct_model") {
        return {
          ok: false,
          status: 409,
          body: {
            error: `BackgroundCognitionRouteModeUnsupported: policy routeMode '${storedPolicy.routeMode}' cannot be silently rewritten to 'direct_model'`,
            code: "BackgroundCognitionRouteModeUnsupported",
            proposal: null,
          },
        };
      }
    }

    // 4. Scrub effective target snapshots & scan assembled prompt slots BEFORE model selection / inference (M5)
    const activeRedactor =
      auth.isHuman && space.spaceKind !== "shared" ? deps.getRedactorForAuth(auth) : deps.getRedactorForSpace(space.id);
    const activeScanner = getCallerSpaceScanner(deps, auth, space);
    const basePrompts = deps.s2AssetRegistry?.getSnapshot().prompts;
    const basePolicy = deps.s2AssetRegistry?.getSnapshot().policy;
    const activeRevisions = seamsStore.listActiveRevisions(space.id);
    const pinnedTargetIds = seamsStore.listPinnedActiveTargetIds(space.id);
    const effectiveOverlay = seamsStore.resolveApplicableOverlayForTurn({
      spaceId: space.id,
      basePromptBundle: basePrompts,
      basePolicy,
    });
    const scrubbedRevisions = activeRevisions.map((r) => scrubActiveRevisionForProposer(r, activeRedactor, activeScanner));
    const scrubbedBundle = scrubSeamsPromptBundle(
      effectiveOverlay.promptBundle,
      effectiveOverlay.appliedTargetIds,
      activeRedactor,
      activeScanner,
    );
    const targetSnapshots = describeSeamsEditableTargetsForProposer({
      editableTargetIds: preflight.editableTargetIds,
      activeRevisions: scrubbedRevisions,
      effectivePromptBundle: scrubbedBundle,
      effectivePolicy: effectiveOverlay.policy,
    });
    const peerActiveRevisions = describeSeamsPeerActiveRevisionsForProposer({
      editableTargetIds: preflight.editableTargetIds,
      activeRevisions: scrubbedRevisions,
      pinnedTargetIds,
    });
    const slots = buildSeamsProposerPromptSlots({
      probeId,
      editableTargetIds: preflight.editableTargetIds,
      maxEditableTargets: preflight.maxTargets,
      attribution: preflight.lease.attribution,
      targetSnapshots,
      peerActiveRevisions,
      trajectory,
    });
    if (hasDetectedSecretInSeamsTexts(deps, auth, space, [slots.systemPrompt, slots.inputText])) {
      return {
        ok: false,
        status: 422,
        body: {
          error: "SecretDetectedInProposerInput",
          proposal: null,
          issues: [
            {
              index: -1,
              code: "secret_detected_in_proposal",
              message: "Assembled proposer prompt snapshot contains unredacted credentials or secret patterns.",
            },
          ],
        },
      };
    }

    // 5. Resolve & lock strict same-trust-domain `candidateModel` (H1 + H2) + accurate `billingSource` budget gate (H3)
    const estimatedInputChars = slots.systemPrompt.length + slots.inputText.length;
    const requestedTrustProvider = params.explicitProvider ?? params.preferredProvider;
    let candidateModel: ResolvedDirectModelConfig | null = null;

    if (!params.drafterOverride) {
      candidateModel = await selectDynamicBackgroundModel({
        spaceId: space.id,
        purpose: "seams_proposer",
        explicitProvider: requestedTrustProvider,
        explicitModelId: params.explicitModelId,
        preferredProvider: params.preferredProvider,
        preferredModelId: params.preferredModelId,
        estimatedInputChars,
        settings: deps.getRuntimeModelSettings(),
        defaultModel: deps.defaultModel,
        modelPort: deps.modelPort,
        vault: deps.vault,
        store: deps.store,
        hasInjectedModels: deps.hasInjectedModels,
        healthTracker: deps.backgroundModelHealthTracker,
        nowMs: deps.nowMs(),
      });

      if (!candidateModel) {
        // Distinguish active-budget unpriced-model rejection (402) from unavailable/disabled model (503)
        const budgetStatus = deps.modelPort.getBudgetStatus();
        const activeCap = budgetStatus.enabled ? (budgetStatus.dailyCapUsd ?? budgetStatus.perTaskCapUsd) : null;
        if (budgetStatus.enabled && !budgetStatus.allowUnpricedUsage && activeCap !== null) {
          const settings = deps.getRuntimeModelSettings();
          const probeProv =
            requestedTrustProvider ?? settings.defaultProvider ?? deps.defaultModel?.provider;
          const preferredMatchesProbe =
            !params.preferredProvider ||
            !probeProv ||
            params.preferredProvider.trim().toLowerCase() === probeProv.trim().toLowerCase();
          const probeMod =
            params.explicitModelId ??
            (preferredMatchesProbe ? params.preferredModelId : undefined) ??
            (probeProv &&
            (settings.defaultProvider ?? deps.defaultModel?.provider)?.trim().toLowerCase() ===
              probeProv.trim().toLowerCase()
              ? (settings.defaultModelId ?? deps.defaultModel?.modelId)
              : undefined);
          const lookupDeps = {
            vault: deps.vault,
            modelPort: deps.modelPort,
            getRuntimeModelSettings: deps.getRuntimeModelSettings,
            hasInjectedModels: deps.hasInjectedModels,
          };
          if (probeProv) {
            const customGw = findConfiguredCustomGateway(lookupDeps, probeProv);
            const candidateIds = probeMod
              ? [probeMod]
              : customGw
                ? customGw.models.map((m) => m.id)
                : deps.modelPort.listRegisteredModelProfiles({ provider: probeProv }).map((m) => m.modelId);
            const gwEnabled = !customGw || customGw.enabled;
            const keyLookupAuth: DaemonAuthContext =
              space.spaceKind === "shared"
                ? { ok: true, principal: "system:background_cognition", isHuman: false, spaceId: space.id }
                : auth;
            const probeKey = gwEnabled ? await resolveProviderApiKey(lookupDeps, probeProv, space.id, keyLookupAuth) : undefined;
            const firstCallableUnpriced = gwEnabled
              ? candidateIds.find(
                  (mid) =>
                    canCallProviderModel(lookupDeps, probeProv, mid, probeKey) &&
                    deps.modelPort.resolveModelProfile(probeProv, mid).pricing.status === "unknown",
                )
              : undefined;
            if (firstCallableUnpriced) {
              return mapBudgetErrorTo402(
                new UnverifiedModelPricingError({
                  scope: budgetStatus.dailyCapUsd !== null ? "daily" : "task",
                  spentUsd: budgetStatus.dailyCapUsd !== null ? budgetStatus.dailySpentUsd : 0,
                  limitUsd: activeCap,
                  provider: probeProv,
                  modelId: firstCallableUnpriced,
                }),
              );
            }
          }
        }
        return {
          ok: false,
          status: 503,
          body: { error: "NoCallableBackgroundModel", code: "NoCallableBackgroundModel", proposal: null },
        };
      }
    }

    const buildPolicyForModel = (cfg: ResolvedDirectModelConfig | null) => {
      if (isCustomized) return storedPolicy;
      const billingSource = cfg ? inferDefaultBillingSourceForModel(deps, cfg) : "metered_api";
      return {
        ...storedPolicy,
        enabled: true,
        paused: false,
        promptState: "confirmed_active" as const,
        runSchedule: "idle_auto" as const,
        routeMode: "direct_model" as const,
        billingSource,
      };
    };

    const attempt1Policy = buildPolicyForModel(candidateModel);
    const estCost = Math.min(0.02, attempt1Policy.dailyReminderLimitUsd ?? 0.01);
    const budgetGate = budgetStore.evaluateBudgetGate({
      taskKind: "idle_consolidation",
      estimatedCostUsd: estCost,
      isManualOnDemand: true,
      nowMs: deps.nowMs(),
      ...(!isCustomized ? { policyOverride: attempt1Policy } : {}),
    });
    if (!budgetGate.allowed) {
      return {
        ok: false,
        status: 409,
        body: {
          error: "BackgroundCognitionBudgetBlocked",
          code: budgetGate.status,
          reason: budgetGate.reason,
          proposal: null,
        },
      };
    }

    // 6. Execute governed background inference (pinned to verified same-trust-domain `candidateModel` + safe 1-shot escalation)
    const rawTimeout = params.timeoutMs;
    const timeoutMs =
      typeof rawTimeout === "number" && Number.isFinite(rawTimeout)
        ? Math.max(1_000, Math.min(120_000, Math.floor(rawTimeout)))
        : DEFAULT_SEAMS_PROPOSER_TIMEOUT_MS;

    let rawText = "";
    let providerUsed = "";
    let modelUsed = "";
    let inputTokens = 0;
    let outputTokens = 0;
    let costUsd = 0;
    const t0 = performance.now();

    if (params.drafterOverride) {
      try {
        const customRes = await params.drafterOverride(slots, deps.daemonShutdownSignal);
        rawText = customRes.rawText;
        providerUsed = customRes.providerUsed;
        modelUsed = customRes.modelUsed;
        inputTokens = customRes.inputTokens ?? 0;
        outputTokens = customRes.outputTokens ?? 0;
        costUsd = customRes.costUsd ?? 0;
      } catch (err) {
        if (
          err instanceof UnverifiedModelPricingError ||
          err instanceof UnrepresentableSpendCapError ||
          err instanceof BudgetExceededError
        ) {
          return mapBudgetErrorTo402(err);
        }
        return {
          ok: false,
          status: 503,
          body: { error: err instanceof Error ? err.message : "UpstreamModelUnavailable", code: "UpstreamModelUnavailable", proposal: null },
        };
      }
    } else {
      const bgPort = deps.backgroundCognitionPort!;
      const pinnedPrimary = candidateModel!;

      type AttemptResult =
        | { readonly kind: "infer"; readonly res: BackgroundCognitionInferenceResult; readonly attemptLatencyMs: number }
        | { readonly kind: "budget_402"; readonly outcome: DraftSeamsProposalOutcome }
        | { readonly kind: "upstream_503"; readonly message: string };

      const runAttempt = async (
        pinned: ResolvedDirectModelConfig,
        policyForAttempt: typeof attempt1Policy,
      ): Promise<AttemptResult> => {
        const attemptT0 = performance.now();
        try {
          const res = await bgPort.infer(
            {
              requestId: `bg_seams_draft_${crypto.randomBytes(6).toString("hex")}`,
              taskKind: "idle_consolidation",
              spaceId: space.id,
              compartmentId: space.compartmentId,
              sourceCompartmentIds: [space.compartmentId],
              routeMode: "direct_model",
              budgetPolicy: policyForAttempt,
              provider: pinned.provider,
              modelId: pinned.modelId,
              systemPrompt: slots.systemPrompt,
              inputText: slots.inputText,
              taintState: {
                confidentiality: "space_private",
                integrity: "trusted",
                sources: ["memory_store"],
              },
              timeoutMs,
              requestedAtMs: deps.nowMs(),
            },
            {
              signal: deps.daemonShutdownSignal,
              isManualOnDemand: true,
              preferredModel: { provider: pinned.provider, modelId: pinned.modelId },
            },
          );
          return { kind: "infer", res, attemptLatencyMs: Math.round(performance.now() - attemptT0) };
        } catch (err) {
          if (
            err instanceof UnverifiedModelPricingError ||
            err instanceof UnrepresentableSpendCapError ||
            err instanceof BudgetExceededError
          ) {
            return { kind: "budget_402", outcome: mapBudgetErrorTo402(err) };
          }
          deps.backgroundModelHealthTracker?.recordOutcome({
            provider: pinned.provider,
            modelId: pinned.modelId,
            ok: false,
            latencyMs: Math.round(performance.now() - attemptT0),
            nowMs: deps.nowMs(),
          });
          return {
            kind: "upstream_503",
            message: err instanceof Error ? err.message : "UpstreamModelUnavailable",
          };
        }
      };

      const isOutputQuickValid = (res: BackgroundCognitionInferenceResult): boolean =>
        res.status === "completed" &&
        res.routeModeUsed === "direct_model" &&
        validateSeamsProposerOutput({
          rawText: res.outputText ?? "",
          editableTargetIds: preflight.editableTargetIds,
          authorizedUnfrozenTargetIds: preflight.authorizedUnfrozen,
          maxEditableTargets: preflight.maxTargets,
          targetStates: preflight.targetStates,
          activeRevisions,
          pinnedTargetIds,
          effectivePromptBundle: effectiveOverlay.promptBundle,
          effectivePolicy: effectiveOverlay.policy,
          rawBasePolicy: basePolicy,
          maxActiveCharsCeiling: params.maxActiveCharsCeiling,
          nowMs: deps.nowMs(),
        }).ok;

      const first = await runAttempt(pinnedPrimary, attempt1Policy);
      if (first.kind === "budget_402") return first.outcome;

      const firstQuickValid = first.kind === "infer" && isOutputQuickValid(first.res);
      if (first.kind === "infer" && first.res.providerUsed && first.res.modelUsed) {
        deps.backgroundModelHealthTracker?.recordOutcome({
          provider: first.res.providerUsed,
          modelId: first.res.modelUsed,
          ok: firstQuickValid,
          latencyMs: first.attemptLatencyMs,
          rejectedJson:
            first.res.status === "completed" && parseRawSeamsProposerOutput(first.res.outputText ?? "") === null,
          nowMs: deps.nowMs(),
        });
      }

      let finalAttempt: AttemptResult = first;
      let totalIn = first.kind === "infer" ? (first.res.usage?.inputTokens ?? 0) : 0;
      let totalOut = first.kind === "infer" ? (first.res.usage?.outputTokens ?? 0) : 0;
      let totalCost = first.kind === "infer" ? (first.res.usage?.estimatedCostUsd ?? 0) : 0;

      const firstNotHaltedByPolicy =
        first.kind === "upstream_503" ||
        (first.res.status !== "aborted" &&
          first.res.status !== "blocked_security" &&
          first.res.status !== "skipped_paused" &&
          first.res.status !== "skipped_budget_inquiry");

      if (!firstQuickValid && !params.explicitModelId && firstNotHaltedByPolicy) {
        // Resolve & verify escalation candidate strictly within the locked trust domain (H1 + H2)
        const preferredMatchesTrust =
          Boolean(params.preferredProvider && params.preferredModelId) &&
          (!requestedTrustProvider ||
            params.preferredProvider!.trim().toLowerCase() === requestedTrustProvider.trim().toLowerCase());
        const escalationCandidate = preferredMatchesTrust
          ? await selectDynamicBackgroundModel({
                spaceId: space.id,
                purpose: "seams_proposer_escalation",
                explicitProvider: params.preferredProvider,
                explicitModelId: params.preferredModelId,
                estimatedInputChars,
                settings: deps.getRuntimeModelSettings(),
                defaultModel: deps.defaultModel,
                modelPort: deps.modelPort,
                vault: deps.vault,
                store: deps.store,
                hasInjectedModels: deps.hasInjectedModels,
                healthTracker: deps.backgroundModelHealthTracker,
                nowMs: deps.nowMs(),
              })
            : requestedTrustProvider
              ? await selectDynamicBackgroundModel({
                  spaceId: space.id,
                  purpose: "seams_proposer_escalation",
                  explicitProvider: requestedTrustProvider,
                  excludeModels: [{ provider: pinnedPrimary.provider, modelId: pinnedPrimary.modelId }],
                  estimatedInputChars,
                  settings: deps.getRuntimeModelSettings(),
                  defaultModel: deps.defaultModel,
                  modelPort: deps.modelPort,
                  vault: deps.vault,
                  store: deps.store,
                  hasInjectedModels: deps.hasInjectedModels,
                  healthTracker: deps.backgroundModelHealthTracker,
                  nowMs: deps.nowMs(),
                })
              : null;

        const isDistinctEscalation =
          escalationCandidate !== null &&
          (escalationCandidate.provider.trim().toLowerCase() !== pinnedPrimary.provider.trim().toLowerCase() ||
            escalationCandidate.modelId.trim() !== pinnedPrimary.modelId.trim());

        if (isDistinctEscalation && escalationCandidate) {
          const escPolicy = buildPolicyForModel(escalationCandidate);
          const escBudgetOk = budgetStore.evaluateBudgetGate({
            taskKind: "idle_consolidation",
            estimatedCostUsd: Math.min(0.02, escPolicy.dailyReminderLimitUsd ?? 0.01),
            isManualOnDemand: true,
            nowMs: deps.nowMs(),
            ...(!isCustomized ? { policyOverride: escPolicy } : {}),
          }).allowed;

          if (escBudgetOk) {
            const escalated = await runAttempt(escalationCandidate, escPolicy);
            if (escalated.kind === "budget_402") return escalated.outcome;
            if (escalated.kind === "infer") {
              const escValid = isOutputQuickValid(escalated.res);
              if (escalated.res.providerUsed && escalated.res.modelUsed) {
                deps.backgroundModelHealthTracker?.recordOutcome({
                  provider: escalated.res.providerUsed,
                  modelId: escalated.res.modelUsed,
                  ok: escValid,
                  latencyMs: escalated.attemptLatencyMs,
                  rejectedJson:
                    escalated.res.status === "completed" &&
                    parseRawSeamsProposerOutput(escalated.res.outputText ?? "") === null,
                  nowMs: deps.nowMs(),
                });
              }
              finalAttempt = escalated;
              totalIn += escalated.res.usage?.inputTokens ?? 0;
              totalOut += escalated.res.usage?.outputTokens ?? 0;
              totalCost += escalated.res.usage?.estimatedCostUsd ?? 0;
            } else if (first.kind === "upstream_503") {
              finalAttempt = escalated;
            }
          }
        }
      }

      if (finalAttempt.kind === "upstream_503") {
        return {
          ok: false,
          status: 503,
          body: { error: "UpstreamModelUnavailable", code: "UpstreamModelUnavailable", reason: finalAttempt.message, proposal: null },
        };
      }

      const finalRes = finalAttempt.res;
      if (finalRes.status === "skipped_paused" || finalRes.status === "skipped_budget_inquiry") {
        return {
          ok: false,
          status: 409,
          body: { error: "BackgroundCognitionBudgetBlocked", code: finalRes.status, reason: finalRes.reason, proposal: null },
        };
      }
      if (finalRes.status === "blocked_security") {
        return {
          ok: false,
          status: 422,
          body: { error: "BackgroundCognitionSecurityBlocked", reason: finalRes.reason, proposal: null },
        };
      }
      if (
        finalRes.status !== "completed" ||
        finalRes.routeModeUsed !== "direct_model" ||
        !finalRes.providerUsed ||
        !finalRes.modelUsed
      ) {
        return {
          ok: false,
          status: 503,
          body: { error: "NoCallableBackgroundModel", code: "NoCallableBackgroundModel", reason: finalRes.reason ?? "direct_model_unavailable", proposal: null },
        };
      }
      rawText = finalRes.outputText ?? "";
      providerUsed = finalRes.providerUsed;
      modelUsed = finalRes.modelUsed;
      inputTokens = totalIn;
      outputTokens = totalOut;
      costUsd = totalCost;
    }

    const latencyMs = Math.max(0, Math.round(performance.now() - t0));

    // 7. Re-verify live Space & contributor Bot lifecycle post-await (M4: zero TOCTOU resurrection after Forget / archive)
    const liveSpace = deps.store.getSpace(space.id);
    if (!liveSpace || liveSpace.status === "dropped") {
      return { ok: false, status: 404, body: { error: "SpaceNotFound", proposal: null } };
    }
    if (isSpaceCompartmentShredded(deps, liveSpace)) {
      return {
        ok: false,
        status: 410,
        body: buildCompartmentShredded410Body({
          compartmentId: liveSpace.compartmentId,
          shreddedSpaceId: liveSpace.id,
          snapshotCursor: deps.store.getLatestCursor(),
        }) as unknown as Record<string, unknown>,
      };
    }
    if (liveSpace.lifecycleState !== "active") {
      return { ok: false, status: 409, body: { error: `SpaceArchived: '${liveSpace.id}'`, proposal: null } };
    }
    const postAwaitBotCheck = validatePlaybookBots(deps, liveSpace, trajectory.contributorBotIds);
    if (!postAwaitBotCheck.ok) {
      return { ok: false, status: postAwaitBotCheck.status, body: { error: postAwaitBotCheck.error, proposal: null } };
    }

    // 8. Scan drafted output for Vault secrets AND `[REDACTED]` placeholders BEFORE validation/DB persistence (0 DB writes)
    const outputStrings: string[] = [rawText];
    const rawParsed = parseRawSeamsProposerOutput(rawText);
    if (rawParsed) {
      outputStrings.push(rawParsed.rationale);
      collectStringsFromUnknownPayload(rawParsed.rawPatches, outputStrings);
      collectStringsFromUnknownPayload(rawParsed.rawSupersedesTargetIds, outputStrings);
    }
    const hasRedactedToken = outputStrings.some((s) => REDACTED_PLACEHOLDER_RX.test(s));
    if (hasRedactedToken || hasDetectedSecretInSeamsTexts(deps, auth, liveSpace, outputStrings)) {
      return {
        ok: false,
        status: 422,
        body: {
          error: "SecretDetectedInDraftedProposal",
          proposal: null,
          issues: [
            {
              index: -1,
              code: "secret_detected_in_proposal",
              message: "Drafted proposal contains Vault credentials, secret patterns, or redacted secret placeholders.",
            },
          ],
        },
      };
    }

    // 9. Enforce Ring-1.5 structural, scope-probe, hard-lock, privilege-escalation, KV-cache, and non-noop validation
    const liveActiveRevisions = seamsStore.listActiveRevisions(liveSpace.id);
    const livePinnedTargetIds = seamsStore.listPinnedActiveTargetIds(liveSpace.id);
    const liveTargetStates = seamsStore.getTargetStateMap(liveSpace.id);
    const liveOverlay = seamsStore.resolveApplicableOverlayForTurn({
      spaceId: liveSpace.id,
      basePromptBundle: basePrompts,
      basePolicy,
    });
    const validated = validateSeamsProposerOutput({
      rawText,
      editableTargetIds: preflight.editableTargetIds,
      authorizedUnfrozenTargetIds: preflight.authorizedUnfrozen,
      maxEditableTargets: preflight.maxTargets,
      targetStates: liveTargetStates,
      activeRevisions: liveActiveRevisions,
      pinnedTargetIds: livePinnedTargetIds,
      effectivePromptBundle: liveOverlay.promptBundle,
      effectivePolicy: liveOverlay.policy,
      rawBasePolicy: basePolicy,
      maxActiveCharsCeiling: params.maxActiveCharsCeiling,
      nowMs: deps.nowMs(),
    });
    if (!validated.ok) {
      return {
        ok: false,
        status: 422,
        body: {
          error: "SeamsProposerDraftRejected",
          proposal: null,
          issues: validated.issues,
        },
      };
    }

    // 10. Atomically submit `pending_verification` proposal consuming `probeId` (unless `autoSubmit === false`)
    let proposal = null;
    const postAwaitStrictCmps = new Set<string>(listSharedSpaceCompartmentIds(deps));
    if (params.autoSubmit !== false) {
      const submitted = seamsStore.submitProposal({
        spaceId: liveSpace.id,
        compartmentId: liveSpace.compartmentId,
        probeId,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        originTaskIds: trajectory.originTaskIds,
        rawPatches: validated.drafted.patches,
        rawSupersedesTargetIds: validated.drafted.supersedesTargetIds,
        rationale: validated.drafted.rationale,
        contributorBotIds: trajectory.contributorBotIds,
        botCompartments: postAwaitBotCheck.botCompartments,
        supportingMemoryIds: trajectory.supportingMemoryIds,
        strictCompartmentIds: postAwaitStrictCmps,
        basePolicy,
        maxActiveCharsCeiling: params.maxActiveCharsCeiling,
      });
      if (!submitted.ok) {
        return {
          ok: false,
          status: 422,
          body: { error: "SeamsTargetValidationBlocked", proposal: null, issues: submitted.issues },
        };
      }
      proposal = submitted.proposal;
    }

    const result = SeamsProposerResultSchema.parse({
      probeId,
      drafted: validated.drafted,
      proposal,
      providerUsed,
      modelUsed,
      inputTokens,
      outputTokens,
      costUsd,
      latencyMs,
    });
    return {
      ok: true,
      status: proposal ? 201 : 200,
      result,
    };
  } finally {
    inFlightSet.delete(probeLockKey);
  }
}
