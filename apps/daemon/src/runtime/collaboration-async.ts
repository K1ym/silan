import crypto from "node:crypto";
import { DEFAULT_S2_PROMPT_FRAGMENTS, renderSafePromptTemplate } from "../../../../packages/cognition/src/index.ts";
import {
  attenuateBotCapPreset, attenuateBotDisclosurePolicy, BotCapPresetSchema, BotDisclosurePolicySchema,
  BotHarnessSchema, DEFAULT_BOT_CAP_PRESET, DEFAULT_BOT_DISCLOSURE_POLICY, EXPLICIT_TURN_SPEND_CAP_MAX_USD, hasExplicitTurnSpendCap, IdSchema,
  mapCollaborationDisplayStatus, normalizeBotHarness, UNBOUNDED_BOT_TURN_SPEND_USD,
  type Bot, type BotCapPreset, type CollaborationEvidenceItem, type CollaborationRunStatus, type Space,
} from "../../../../packages/contracts/src/index.ts";
import { redactOutboundWireText } from "../../../../packages/ports/src/executor/index.ts";
import { z } from "zod";
import { deriveActorId } from "../routes/helpers.ts";
import {
  isSupervisedInteractiveSubtaskAllowed,
  registerSupervisedInteractiveSubtaskContext,
} from "../s2/interactive-subtask-session.ts";
import { scopeAuthToSpace } from "../s2/saga-backend.ts";
import {
  inspectExecutorOutputPayload, inspectSensitiveWritePayload, resolveSensitiveWriteFirewall,
} from "../security/sensitive-write-guard.ts";
import type { CollaborationRunBundle } from "../stores/collaborations.ts";
import type { DaemonAuthContext, RouteSafeDaemonDeps } from "../types.ts";
import {
  isBotCompartmentShredded, isCompartmentShreddedAnywhere, isSpaceCompartmentShredded,
  validateRunBasis, type RunBasisSnapshot,
} from "./basis.ts";
import {
  listSubtaskExecutorAvailability, releaseSubtaskAdmissionLease, resolveExactAvailableExecutor,
  resolveSubtaskAdmissionPolicy, tryAcquireSubtaskAdmissionLease, type SubtaskSaturationReason,
} from "./collaboration-admission.ts";
import {
  ASYNC_SUBTASK_RECIPE_TAG, canonicalizeSubtaskTargetRefs, inspectCollaborationBaselineFreshness,
  isIndependentSubtaskParticipant, saveCollaborationRunBaseline, SILAN_SUBTASK_PARTICIPANT_ID,
  type AsyncSubtaskTargetRef, type CollaborationBaselineScope,
} from "./collaboration-baseline.ts";
import {
  cancelQueuedAsyncSubtask, checkSubtaskQueueCapacity, consumeAsyncSubtaskCompletionReceipt,
  deleteSubtaskQueueArtifact, dispatchRunningAsyncSubtask, enqueuePlannedAsyncSubtask, getQueuedSubtaskStatusMeta,
  loadAsyncSubtaskCompletionReceipt, recordAsyncSubtaskCompletionReceipt, scheduleSubtaskQueueDrain,
  TERMINAL_SUBTASK_RECEIPT_STATUSES, type QueuedSubtaskRecord,
} from "./collaboration-queue.ts";
import { buildCollaborationSummary, captureCollaborationRunBasis } from "./collaboration-runner.ts";
import {
  assertDelegationDepthAllowed, boundDelegationReturnPayload, computeNextDelegationDepth,
  DelegationDepthExceededError,
} from "./delegation-guard.ts";
import { isIdentifiedHumanOwner } from "./detached-runs.ts";
import { EXTERNAL_CLI_HARNESSES } from "./executor-failover-runner.ts";
import { getCallerSpaceScanner, scrubSecretPatterns } from "./tools.ts";

export {
  getActiveSubtaskLeaseSummary, getProviderCooldownState, listSubtaskExecutorAvailability,
  loadDefaultSubtaskAdmissionPolicy, probeHostCapacityMetrics, recordProviderRateLimit,
  resolveExactAvailableExecutor, resolveSubtaskAdmissionPolicy, SUBTASK_ADMISSION_HARD_CEILINGS,
  SubtaskAdmissionPolicySchema, type ProviderCooldownSnapshot, type SubtaskAdmissionPolicy,
  type SubtaskExecutorAvailability, type SubtaskHostMetrics, type SubtaskSaturationReason,
} from "./collaboration-admission.ts";
export {
  ASYNC_SUBTASK_RECIPE_TAG, createMinimalDisclosureSubtaskBackend,
  inspectCollaborationBaselineFreshness as inspectSubtaskBasisFreshness, isIndependentSubtaskParticipant,
  SILAN_SUBTASK_PARTICIPANT_ID, type AsyncSubtaskTargetRef, type SubtaskBasisFreshness,
} from "./collaboration-baseline.ts";
export {
  consumeAsyncSubtaskCompletionReceipt, getPendingSubtaskQueueSummary, initializeAndRecoverAsyncSubtaskQueue,
  listAsyncSubtaskCompletionReceipts, loadAsyncSubtaskCompletionReceipt, shutdownAsyncSubtaskQueue,
  type AsyncSubtaskCompletionReceipt, type QueuedSubtaskStatusMeta, type SubtaskQueueRecoveryReport,
} from "./collaboration-queue.ts";

export const DEFAULT_ASYNC_SUBTASK_MAX_COST_USD: number | null = null;
export const MAX_VERBATIM_USER_WORDS_CHARS = 4_000;
export const ASYNC_SUBTASK_TRUST_BOUNDARY = "untrusted_subtask_output_not_user_instruction";

export type SubtaskUserWordsStatus =
  | "attached_verbatim"
  | "omitted_minimal_disclosure"
  | "omitted_external_executor"
  | "omitted_recipient_changed"
  | "omitted_scoped_isolation"
  | "omitted_restricted_bot"
  | "absent_no_human_source"
  | "omitted_oversized"
  | "omitted_disclosure_cap"
  | "omitted_sensitive";
export const ASYNC_SUBTASK_ADVISORY = DEFAULT_S2_PROMPT_FRAGMENTS.delegation.advisory;
export const ASYNC_SUBTASK_READ_ONLY_TOOLS = ["doc_catalog", "doc_read_window", "doc_search", "recall_evidence"] as const;
export const ASYNC_SUBTASK_MCP_READ_ONLY_TOOLS = ["doc_catalog", "doc_read_window", "doc_search"] as const;

export const AsyncSubtaskTargetRefSchema = z
  .object({ kind: z.enum(["note", "file"]), ref: z.string().trim().min(1).max(1024) })
  .strict();

export const AsyncSubtaskStartInputSchema = z
  .object({
    goal: z.string().trim().min(1).max(2000),
    brief: z.string().trim().min(1).max(4000).optional(),
    executor: BotHarnessSchema.optional(),
    botId: IdSchema.optional(),
    provider: z.string().trim().min(1).max(64).optional(),
    modelId: z.string().trim().min(1).max(128).optional(),
    targetRefs: z.array(AsyncSubtaskTargetRefSchema).max(16).optional(),
    allowWorkspaceRead: z.boolean().default(true),
    includeVerbatimUserWords: z.boolean().default(false),
    allowQueue: z.boolean().default(true),
    maxCostUsd: z.number().finite().min(0.001).max(EXPLICIT_TURN_SPEND_CAP_MAX_USD).nullable().optional(),
    idempotencyKey: z.string().trim().min(1).max(128).optional(),
  })
  .strict();
export type AsyncSubtaskStartInput = z.infer<typeof AsyncSubtaskStartInputSchema>;
export type AsyncSubtaskStartRawInput = z.input<typeof AsyncSubtaskStartInputSchema>;

export interface AsyncSubtaskOriginMeta {
  readonly parentRunId: string;
  readonly parentTurnId: string;
  readonly parentConversationId: string;
  readonly taskId?: string;
  readonly ownerActorId: string;
  readonly idempotencyKey?: string;
  readonly idempotencyDigest?: string;
  readonly allowWorkspaceRead: boolean;
  readonly targetRefs?: ReadonlyArray<AsyncSubtaskTargetRef>;
  readonly includeVerbatimUserWords?: boolean;
  readonly requestedMaxCostUsd?: number;
  readonly effectiveCapMaxCostUsd?: number;
  readonly disclosureMaxBits?: number;
  readonly delegationDepth: number;
  readonly userWordsStatus?: SubtaskUserWordsStatus;
}

export interface AsyncSubtaskRunBasisSnapshot extends RunBasisSnapshot {
  subtaskOrigin?: AsyncSubtaskOriginMeta;
}

export type AsyncSubtaskActionOutcome<T extends Record<string, unknown>> =
  | ({ readonly ok: true } & T)
  | { readonly ok: false; readonly status: number; readonly code: string; readonly error: string; readonly details?: Record<string, unknown> };

const sha256Hex = (text: string) => crypto.createHash("sha256").update(text, "utf8").digest("hex");
const fail = (status: number, code: string, error: string, details?: Record<string, unknown>) =>
  ({ ok: false as const, status, code, error, ...(details ? { details } : {}) });

export { isSupervisedInteractiveSubtaskAllowed, registerSupervisedInteractiveSubtaskContext };

function parseRunBasis(runBasisJson: string): AsyncSubtaskRunBasisSnapshot | null {
  try {
    const parsed = JSON.parse(runBasisJson) as AsyncSubtaskRunBasisSnapshot;
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function isSubtaskBundleShredded(deps: RouteSafeDaemonDeps, bundle: CollaborationRunBundle): boolean {
  if (isCompartmentShreddedAnywhere(deps, bundle.run.compartmentId)) return true;
  const basis = parseRunBasis(bundle.runBasisJson);
  if (!basis || basis.compartmentGeneration === 0) return true;
  for (const p of bundle.participants) {
    if (isCompartmentShreddedAnywhere(deps, p.botCompartmentId)) return true;
    if (isIndependentSubtaskParticipant({ recipeTag: bundle.run.recipeTag, spaceCompartmentId: bundle.run.compartmentId, participant: p, runBasisJson: bundle.runBasisJson })) {
      continue;
    }
    const bot = deps.store.bots.getBot(p.botId);
    if (!bot || isBotCompartmentShredded(deps, bot)) return true;
  }
  return false;
}

function assertAsyncSubtaskGate(params: {
  deps: RouteSafeDaemonDeps;
  auth: DaemonAuthContext;
  space: Space | null;
  actorId?: string;
  parentRunId?: string;
}): { ok: true; space: Space; actorId: string } | ReturnType<typeof fail> {
  const { deps, auth, space } = params;
  if (
    !isSupervisedInteractiveSubtaskAllowed(deps, {
      auth,
      spaceId: space?.id ?? null,
      parentRunId: params.parentRunId ?? null,
    })
  ) {
    return fail(501, "DetachedExecutionDisabled", "DetachedExecutionDisabled: background async subtasks are disabled by default (enableDetachedRuns is false)");
  }
  const actorId = params.actorId ?? deriveActorId(auth);
  if (!auth.ok || auth.isHuman !== true || !isIdentifiedHumanOwner(actorId)) {
    return fail(403, "SovereignGateDenied", "SovereignGateDenied: async subtasks require an identified human authority");
  }
  if (!space) return fail(400, "SpaceRequired", "SpaceRequired: async subtasks require a personal Space");
  if (isSpaceCompartmentShredded(deps, space)) return fail(410, "CompartmentShredded", "CompartmentShredded: space compartment was crypto-shredded");
  if (space.spaceKind !== "personal") return fail(403, "SpaceScopeUnsupported", "SpaceScopeUnsupported: async subtasks are only permitted in personal Spaces");
  if (space.status !== "active" || space.lifecycleState !== "active" || space.archivedAtMs !== null) {
    return fail(409, "SpaceArchived", "SpaceArchived: wake Space before running async subtasks");
  }
  if (auth.spaceId !== undefined && auth.spaceId !== null && auth.spaceId !== space.id) {
    return fail(403, "SpaceScopeDenied", "SpaceScopeDenied: caller is not authorized for this Space");
  }
  return { ok: true, space, actorId };
}

function defaultProviderModelForHarness(
  deps: RouteSafeDaemonDeps,
  harness: string,
  parentProvider?: string,
  parentModelId?: string,
): { provider?: string; modelId?: string } {
  let settings: ReturnType<RouteSafeDaemonDeps["getRuntimeModelSettings"]> | null = null;
  try { settings = deps.getRuntimeModelSettings(); } catch { /* ignore */ }
  const provider = parentProvider ?? settings?.defaultProvider ?? deps.defaultModel?.provider;
  const modelId = parentModelId ?? settings?.defaultModelId ?? deps.defaultModel?.modelId;
  if (provider && modelId) return { provider, modelId };
  if (harness === "codex") return { provider: "openai", modelId: "codex" };
  if (harness === "antigravity" || harness === "acp") return { provider: "google", modelId: harness };
  if (harness === "claude") return { provider: "anthropic", modelId: "claude" };
  return { provider, modelId };
}

function buildSubtaskRedact(deps: RouteSafeDaemonDeps, space: Space): (s: string) => string {
  const spaceRed = deps.getRedactorForSpace(space.id);
  return (text: string) => scrubSecretPatterns(redactOutboundWireText(text, spaceRed, deps.redactor));
}

function resolveSubtaskUserWordsDisclosure(params: {
  readonly includeVerbatimUserWords: boolean;
  readonly isExternalExecutor: boolean;
  readonly sameModelRecipient: boolean;
  readonly allowWorkspaceRead: boolean;
  readonly hasNarrowedTargetRefs: boolean;
  readonly hasRestrictedBot: boolean;
  readonly parentUserPrompt?: string;
  readonly disclosureMaxBits?: number;
  readonly redact: (s: string) => string;
  readonly checkSensitive: (text: string) => boolean;
}): {
  readonly status: SubtaskUserWordsStatus;
  readonly verbatimUserWords?: string;
  readonly omissionNotice?: string;
} {
  const notices = DEFAULT_S2_PROMPT_FRAGMENTS.delegation.userWordsOmitted;
  // Minimal disclosure by default: never forward the entire parent-turn prompt unless explicitly opted in.
  if (params.includeVerbatimUserWords !== true) {
    return { status: "omitted_minimal_disclosure", omissionNotice: notices.minimalDisclosure };
  }
  // Never disclose raw parent-turn prompt to external/non-s2 executors, unknown/changed model recipients,
  // narrowed/workspace-disabled tasks, or mounted Bots.
  if (params.isExternalExecutor) {
    return { status: "omitted_external_executor", omissionNotice: notices.externalExecutor };
  }
  if (!params.sameModelRecipient) {
    return { status: "omitted_recipient_changed", omissionNotice: notices.recipientChanged };
  }
  if (!params.allowWorkspaceRead || params.hasNarrowedTargetRefs) {
    return { status: "omitted_scoped_isolation", omissionNotice: notices.scopedIsolation };
  }
  if (params.hasRestrictedBot) {
    return { status: "omitted_restricted_bot", omissionNotice: notices.restrictedBot };
  }
  const raw = params.parentUserPrompt;
  if (typeof raw !== "string" || raw.trim().length === 0) {
    return { status: "absent_no_human_source", omissionNotice: notices.absentNoHumanSource };
  }
  if (params.checkSensitive(raw) || params.redact(raw) !== raw) {
    return { status: "omitted_sensitive", omissionNotice: notices.sensitive };
  }
  if (raw.length > MAX_VERBATIM_USER_WORDS_CHARS) {
    return {
      status: "omitted_oversized",
      omissionNotice: renderSafePromptTemplate(notices.oversized, {
        chars: raw.length,
        maxChars: MAX_VERBATIM_USER_WORDS_CHARS,
      }),
    };
  }
  if (
    params.disclosureMaxBits !== undefined &&
    Buffer.byteLength(raw, "utf8") * 8 > params.disclosureMaxBits
  ) {
    return { status: "omitted_disclosure_cap", omissionNotice: notices.disclosureCap };
  }
  return { status: "attached_verbatim", verbatimUserWords: raw };
}

function loadOwnedSubtaskBundle(
  deps: RouteSafeDaemonDeps,
  space: Space,
  actorId: string,
  runId: string,
): { ok: true; bundle: CollaborationRunBundle; basis: AsyncSubtaskRunBasisSnapshot } | ReturnType<typeof fail> {
  const bundle = deps.store.collaborations.getRun(runId);
  if (
    !bundle ||
    bundle.run.spaceId !== space.id ||
    bundle.run.compartmentId !== space.compartmentId ||
    bundle.run.recipeTag !== ASYNC_SUBTASK_RECIPE_TAG ||
    bundle.run.initiatorActor !== actorId
  ) {
    return fail(404, "SubtaskNotFound", "SubtaskNotFound");
  }
  if (isSubtaskBundleShredded(deps, bundle)) return fail(410, "CompartmentShredded", "CompartmentShredded");
  const basis = parseRunBasis(bundle.runBasisJson);
  return basis ? { ok: true, bundle, basis } : fail(410, "CompartmentShredded", "CompartmentShredded");
}

function buildStatusView(
  deps: RouteSafeDaemonDeps,
  space: Space,
  bundle: CollaborationRunBundle,
  basis: AsyncSubtaskRunBasisSnapshot,
  redact: (s: string) => string,
): Record<string, unknown> {
  const participant = bundle.participants[0];
  const latestRound = bundle.rounds.length > 0 ? bundle.rounds[bundle.rounds.length - 1]! : null;
  const basisCheck = validateRunBasis(deps, basis);
  let effectiveStatus: CollaborationRunStatus = bundle.run.status;
  if (!basisCheck.ok && !basisCheck.compartmentShredded && (effectiveStatus === "planned" || effectiveStatus === "running" || effectiveStatus === "paused_recoverable")) {
    const transitioned = deps.store.collaborations.transitionStatus({
      runId: bundle.run.id,
      expectedStatuses: ["planned", "running", "paused_recoverable"],
      nextStatus: "revoked_by_epoch",
      authorityEpoch: basisCheck.currentAuthorityEpoch,
      eventType: "collaboration.revoked",
      eventPayload: { reason: basisCheck.reason },
    });
    if (transitioned) {
      effectiveStatus = transitioned.status;
      deleteSubtaskQueueArtifact(deps, bundle.run.compartmentId, bundle.run.id);
    }
  }
  const isIndependent = participant
    ? isIndependentSubtaskParticipant({ recipeTag: bundle.run.recipeTag, spaceCompartmentId: bundle.run.compartmentId, participant, runBasisJson: bundle.runBasisJson })
    : true;
  const liveSpace = deps.store.getSpace(space.id) ?? space;
  const queueMeta = getQueuedSubtaskStatusMeta(deps, liveSpace, bundle.run.id, effectiveStatus);
  const receipt = TERMINAL_SUBTASK_RECEIPT_STATUSES.has(effectiveStatus)
    ? (loadAsyncSubtaskCompletionReceipt(deps, liveSpace, bundle.run.id) ??
        recordAsyncSubtaskCompletionReceipt({
          deps,
          space: liveSpace,
          runId: bundle.run.id,
          ...(!basisCheck.ok ? { terminalReason: basisCheck.reason } : {}),
        }))
    : null;
  return {
    runId: bundle.run.id,
    spaceId: bundle.run.spaceId,
    status: effectiveStatus,
    displayStatus: mapCollaborationDisplayStatus(effectiveStatus),
    inFlight: (effectiveStatus === "planned" || effectiveStatus === "running") && deps.activeCollaborationAborts.has(bundle.run.id),
    queued: queueMeta.queued,
    ...(queueMeta.queued
      ? {
          ...(queueMeta.queueReason ? { queueReason: queueMeta.queueReason } : {}),
          ...(queueMeta.queuedAtMs !== undefined ? { queuedAtMs: queueMeta.queuedAtMs } : {}),
          ...(queueMeta.notBeforeMs !== undefined ? { notBeforeMs: queueMeta.notBeforeMs } : {}),
          ...(queueMeta.spaceQueuePosition !== undefined ? { spaceQueuePosition: queueMeta.spaceQueuePosition } : {}),
          ...(queueMeta.spaceQueueDepth !== undefined ? { spaceQueueDepth: queueMeta.spaceQueueDepth } : {}),
        }
      : {}),
    executor: participant?.harness ?? "s2",
    provider: participant?.provider ?? null,
    modelId: participant?.modelId ?? null,
    botId: isIndependent ? null : (participant?.botId ?? null),
    taskId: basis.subtaskOrigin?.taskId ?? null,
    parentRunId: basis.subtaskOrigin?.parentRunId ?? null,
    ...(basis.subtaskOrigin?.userWordsStatus ? { userWordsStatus: basis.subtaskOrigin.userWordsStatus } : {}),
    currentRound: bundle.run.currentRound,
    maxRounds: bundle.run.maxRounds,
    spentUsd: bundle.run.spentUsd,
    maxCostUsd: bundle.run.maxCostUsd,
    evidenceCount: bundle.seenDigests.size,
    hasResult: latestRound !== null && effectiveStatus !== "revoked_by_epoch" && effectiveStatus !== "cancelled" && basisCheck.ok,
    ...(receipt
      ? {
          receiptAvailable: true,
          receiptConsumed: receipt.consumedAtMs !== null,
          ...(receipt.consumedAtMs !== null ? { receiptConsumedAtMs: receipt.consumedAtMs } : {}),
          ...(receipt.terminalReason ? { terminalReason: receipt.terminalReason } : {}),
          ...(receipt.rateLimited ? { rateLimited: true } : {}),
          ...(receipt.retryAfterMs !== null ? { retryAfterMs: receipt.retryAfterMs } : {}),
        }
      : {}),
    basisValid: basisCheck.ok,
    ...(!basisCheck.ok ? { basisInvalidReason: basisCheck.reason } : {}),
    basisFreshness: inspectCollaborationBaselineFreshness(deps, liveSpace, bundle.run.id, redact),
    createdAtMs: bundle.run.createdAtMs,
    updatedAtMs: bundle.run.updatedAtMs,
    completedAtMs: bundle.run.completedAtMs,
  };
}

export interface LaunchAsyncSubtaskParams {
  readonly deps: RouteSafeDaemonDeps;
  readonly auth: DaemonAuthContext;
  readonly space: Space | null;
  readonly parentRunId: string;
  readonly parentTurnId: string;
  readonly parentConversationId: string;
  readonly parentCapCeiling: BotCapPreset;
  readonly parentDelegationDepth?: number;
  readonly parentProvider?: string;
  readonly parentModelId?: string;
  readonly parentUserPrompt?: string;
  readonly taskId?: string;
  readonly input: AsyncSubtaskStartRawInput;
}

/** Asynchronously launches ONE isolated, read-only delegated subtask over `collaboration_runs` + `executeCollaborationStep`. */
export async function launchAsyncSubtask(params: LaunchAsyncSubtaskParams): Promise<AsyncSubtaskActionOutcome<Record<string, unknown>>> {
  const { deps, auth } = params;
  const parsedInput = AsyncSubtaskStartInputSchema.safeParse(params.input);
  if (!parsedInput.success) {
    return fail(400, "InvalidSubtaskInput", parsedInput.error.issues.map((i) => `${i.path.join(".") || "root"}: ${i.message}`).join("; "));
  }
  const input = parsedInput.data;
  const gate = assertAsyncSubtaskGate({
    deps,
    auth,
    space: params.space,
    parentRunId: params.parentRunId,
  });
  if (!gate.ok) return gate;
  const { space, actorId } = gate;

  let nextDepth: number;
  try {
    nextDepth = assertDelegationDepthAllowed(computeNextDelegationDepth(params.parentDelegationDepth ?? 0));
  } catch (err) {
    if (err instanceof DelegationDepthExceededError) {
      return fail(400, err.code, err.message, { attemptedDepth: err.attemptedDepth, maxDepth: err.maxDepth });
    }
    throw err;
  }
  if (!params.parentCapCeiling.allowedRights.includes("Propose")) {
    return fail(403, "CapabilityDenied", "CapabilityDenied: launching async subtasks requires 'Propose' capability");
  }

  let resolvedBot: Bot | null = null;
  let resolvedMount: ReturnType<typeof deps.store.bots.listSpaceBots>[number] | null = null;
  if (input.botId) {
    const bot = deps.store.bots.getBot(input.botId);
    if (!bot) return fail(404, "BotNotFound", `BotNotFound: '${input.botId}'`);
    if (isBotCompartmentShredded(deps, bot)) return fail(410, "CompartmentShredded", `CompartmentShredded: bot '${bot.id}' was crypto-shredded`);
    if (bot.lifecycleState !== "active") return fail(409, "BotArchived", `BotArchived: '${bot.id}' is not active`);
    const mount = deps.store.bots.listSpaceBots(space.id).find((sb) => sb.botId === bot.id) ?? null;
    if (!mount || mount.status !== "active") return fail(409, "BotNotMountedActive", `BotNotMountedActive: '${bot.id}' is not actively mounted in Space '${space.id}'`);
    resolvedBot = bot;
    resolvedMount = mount;
  }

  const execRes = await resolveExactAvailableExecutor(
    deps,
    normalizeBotHarness(input.executor ?? resolvedMount?.harnessOverride ?? resolvedBot?.defaultHarness ?? "s2"),
  );
  if (!execRes.ok) return fail(execRes.status, execRes.code, execRes.error, { availableExecutors: execRes.availableExecutors });

  const defaults = defaultProviderModelForHarness(deps, execRes.harness, params.parentProvider, params.parentModelId);
  const provider = input.provider ?? resolvedMount?.providerOverride ?? resolvedBot?.defaultProvider ?? defaults.provider;
  const modelId = input.modelId ?? resolvedMount?.modelOverride ?? resolvedBot?.defaultModel ?? defaults.modelId;
  if (!provider || !modelId) return fail(400, "ModelNotConfigured", `ModelNotConfigured: no provider/modelId configured for executor '${execRes.harness}'`);

  const spaceAuth = scopeAuthToSpace(auth, space);
  const redact = buildSubtaskRedact(deps, space);
  const firewall = resolveSensitiveWriteFirewall(deps, spaceAuth, space);
  const scanner = getCallerSpaceScanner(deps, spaceAuth, space);
  const briefText = input.brief ?? input.goal;
  const leakCheck = inspectSensitiveWritePayload({
    firewall,
    scanner,
    texts: [input.goal, briefText],
    sourceKind: "note",
  });
  if (leakCheck.action !== "allow") {
    return fail(400, "SecretLeakBlocked", `SecretLeakBlocked: ${leakCheck.findings.map((f) => f.kind).join(",") || "sensitive credential blocked"}`);
  }

  let targetRefs: AsyncSubtaskTargetRef[] | undefined;
  try {
    targetRefs = canonicalizeSubtaskTargetRefs({
      deps,
      space,
      allowWorkspaceRead: input.allowWorkspaceRead,
      targetRefs: input.targetRefs,
    });
  } catch (err) {
    return fail(400, "InvalidTargetRef", redact(err instanceof Error ? err.message : "Invalid subtask targetRefs"));
  }
  const childActor = resolvedBot ? `bot:${resolvedBot.id}` : SILAN_SUBTASK_PARTICIPANT_ID;
  const childReadAuth: DaemonAuthContext = { ok: true, principal: childActor, isHuman: false, spaceId: space.id };

  const hasExplicitInputCap = hasExplicitTurnSpendCap(input.maxCostUsd);
  const requestedCapUsd = hasExplicitInputCap ? input.maxCostUsd! : null;
  const requestedMaxCostUsd = requestedCapUsd ?? UNBOUNDED_BOT_TURN_SPEND_USD;
  const botCap = resolvedBot ? attenuateBotCapPreset(resolvedBot.capPreset, resolvedMount?.capCeiling) : DEFAULT_BOT_CAP_PRESET;
  const attenuatedCap = attenuateBotCapPreset(
    attenuateBotCapPreset(params.parentCapCeiling, botCap),
    BotCapPresetSchema.parse({
      allowedRights: ["ReadPlain"],
      allowFileWrite: false,
      allowBrowser: false,
      allowExternalEgress: false,
      maxSpendUsdPerTurn: requestedCapUsd,
      allowedFallbackProviders: [],
    }),
  );
  if (!attenuatedCap.allowedRights.includes("ReadPlain")) {
    return fail(403, "CapabilityDenied", "CapabilityDenied: caller or Bot lacks ReadPlain capability for subtask");
  }
  const explicitSubtaskCapUsd = hasExplicitTurnSpendCap(attenuatedCap.maxSpendUsdPerTurn)
    ? attenuatedCap.maxSpendUsdPerTurn
    : null;
  const effectiveCapMaxCostUsd = explicitSubtaskCapUsd ?? UNBOUNDED_BOT_TURN_SPEND_USD;
  const inheritedTaskId = params.taskId ?? `s2:${params.parentRunId}`;
  const disclosureGrant = resolvedBot
    ? attenuateBotDisclosurePolicy(attenuateBotDisclosurePolicy(resolvedBot.disclosurePolicy, resolvedMount?.disclosureOverride), { allowCrossSpaceRecall: false })
    : BotDisclosurePolicySchema.parse({ ...DEFAULT_BOT_DISCLOSURE_POLICY, shareWithBrain: true, shareOwnPrivateInSpaces: false, allowCrossSpaceRecall: false });
  const botWhitelist = resolvedBot && resolvedBot.toolWhitelist.length > 0 ? new Set(resolvedBot.toolWhitelist) : null;
  const allowedReadTools = input.allowWorkspaceRead ? ASYNC_SUBTASK_READ_ONLY_TOOLS.filter((t) => !botWhitelist || botWhitelist.has(t)) : [];
  const allowedMcpReadTools = input.allowWorkspaceRead ? ASYNC_SUBTASK_MCP_READ_ONLY_TOOLS.filter((t) => !botWhitelist || botWhitelist.has(t)) : [];
  const includeVerbatimUserWords = input.includeVerbatimUserWords === true;
  const isExternalExecutor =
    execRes.harness !== "s2" ||
    EXTERNAL_CLI_HARNESSES.has(execRes.harness) ||
    execRes.adapter.capabilities.requiresExternalBinary;
  // S2 is an execution harness, not a guarantee the model stays local: only attach parent user words when the
  // parent turn's exact model recipient (provider + modelId) is known and unchanged for the child.
  const sameModelRecipient =
    Boolean(params.parentProvider?.trim() && params.parentModelId?.trim()) &&
    params.parentProvider!.trim() === provider.trim() &&
    params.parentModelId!.trim() === modelId.trim();
  const userWordsDisclosure = resolveSubtaskUserWordsDisclosure({
    includeVerbatimUserWords,
    isExternalExecutor,
    sameModelRecipient,
    allowWorkspaceRead: input.allowWorkspaceRead,
    hasNarrowedTargetRefs: Boolean(targetRefs && targetRefs.length > 0),
    hasRestrictedBot: resolvedBot !== null,
    parentUserPrompt: params.parentUserPrompt,
    disclosureMaxBits: resolvedBot ? disclosureGrant.maxDisclosureBits : undefined,
    redact,
    checkSensitive: (text) =>
      inspectSensitiveWritePayload({ firewall, scanner, texts: [text], sourceKind: "note" }).action !== "allow",
  });
  // Bind the actual attached verbatim text (hash only; never persist raw user words) so changed parent words
  // cannot replay an old result, while keeping undisclosed user text strictly out of the idempotency digest.
  const attachedUserWordsHash =
    userWordsDisclosure.status === "attached_verbatim" && userWordsDisclosure.verbatimUserWords !== undefined
      ? sha256Hex(userWordsDisclosure.verbatimUserWords)
      : null;

  // Bind every specification, budget, capability, and disclosure limit into idempotencyDigest so replaying
  // the same key with different budget or disclosure settings fails closed and can NEVER expand authorization.
  const idempotencyDigest = sha256Hex(
    JSON.stringify({
      goal: input.goal,
      brief: briefText,
      executor: execRes.harness,
      botId: resolvedBot?.id ?? null,
      provider,
      modelId,
      allowWorkspaceRead: input.allowWorkspaceRead,
      targetRefs: targetRefs ?? null,
      includeVerbatimUserWords,
      userWordsStatus: userWordsDisclosure.status,
      attachedUserWordsHash,
      requestedMaxCostUsd,
      effectiveCapMaxCostUsd,
      allowedRights: [...attenuatedCap.allowedRights].sort(),
      allowedReadTools,
      allowedMcpReadTools,
      disclosureMaxBits: disclosureGrant.maxDisclosureBits,
      disclosureShareWithBrain: disclosureGrant.shareWithBrain,
      disclosureAllowCrossSpaceRecall: disclosureGrant.allowCrossSpaceRecall,
    }),
  );
  const runId = input.idempotencyKey
    ? `sub_${sha256Hex(`${space.id}\0${actorId}\0${input.idempotencyKey}`).slice(0, 20)}`
    : `sub_${crypto.randomUUID().slice(0, 16)}`;

  const resolveExistingIdempotentHit = (
    existing: CollaborationRunBundle,
  ): AsyncSubtaskActionOutcome<Record<string, unknown>> => {
    if (
      existing.run.spaceId !== space.id ||
      existing.run.initiatorActor !== actorId ||
      existing.run.recipeTag !== ASYNC_SUBTASK_RECIPE_TAG ||
      isSubtaskBundleShredded(deps, existing)
    ) {
      return fail(409, "IdempotencyKeyConflict", "IdempotencyKeyConflict");
    }
    const existingBasis = parseRunBasis(existing.runBasisJson);
    if (
      !existingBasis?.subtaskOrigin?.idempotencyDigest ||
      existingBasis.subtaskOrigin.idempotencyDigest !== idempotencyDigest ||
      existing.run.maxCostUsd > effectiveCapMaxCostUsd
    ) {
      return fail(
        409,
        "IdempotencyKeyConflict",
        "IdempotencyKeyConflict: idempotencyKey already used for a different subtask specification, budget, or disclosure bound",
      );
    }
    const basisCheck = validateRunBasis(deps, existingBasis);
    if (!basisCheck.ok) {
      if (basisCheck.compartmentShredded) return fail(410, "CompartmentShredded", "CompartmentShredded");
      if (existing.run.status === "planned" || existing.run.status === "running" || existing.run.status === "paused_recoverable") {
        deps.store.collaborations.transitionStatus({
          runId: existing.run.id,
          expectedStatuses: ["planned", "running", "paused_recoverable"],
          nextStatus: "revoked_by_epoch",
          authorityEpoch: basisCheck.currentAuthorityEpoch,
          eventType: "collaboration.revoked",
          eventPayload: { reason: basisCheck.reason },
        });
        deleteSubtaskQueueArtifact(deps, existing.run.compartmentId, existing.run.id);
        recordAsyncSubtaskCompletionReceipt({ deps, space, runId: existing.run.id, terminalReason: basisCheck.reason });
      }
      return fail(409, "StaleRunBasis", `StaleRunBasis: ${basisCheck.reason}`);
    }
    return {
      ok: true,
      deduplicated: true,
      isolatedContext: true,
      readOnly: true,
      ...buildStatusView(deps, space, existing, existingBasis, redact),
    };
  };

  if (input.idempotencyKey) {
    const existing = deps.store.collaborations.getRun(runId);
    if (existing) return resolveExistingIdempotentHit(existing);
  }

  const baseBasis = captureCollaborationRunBasis(deps, space.id, resolvedBot ? [{ botId: resolvedBot.id, botCompartmentId: resolvedBot.compartmentId }] : []);
  const fullRunBasis: AsyncSubtaskRunBasisSnapshot = {
    ...baseBasis,
    subtaskOrigin: {
      parentRunId: params.parentRunId,
      parentTurnId: params.parentTurnId,
      parentConversationId: params.parentConversationId,
      taskId: inheritedTaskId,
      ownerActorId: actorId,
      ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey, idempotencyDigest } : {}),
      allowWorkspaceRead: input.allowWorkspaceRead,
      ...(targetRefs ? { targetRefs } : {}),
      includeVerbatimUserWords,
      requestedMaxCostUsd,
      effectiveCapMaxCostUsd,
      disclosureMaxBits: disclosureGrant.maxDisclosureBits,
      delegationDepth: nextDepth,
      userWordsStatus: userWordsDisclosure.status,
    },
  };
  const preBasis = validateRunBasis(deps, fullRunBasis);
  if (!preBasis.ok) return fail(preBasis.compartmentShredded ? 410 : 409, preBasis.compartmentShredded ? "CompartmentShredded" : "StaleRunBasis", `StaleRunBasis: ${preBasis.reason}`);

  const scopeFragments = DEFAULT_S2_PROMPT_FRAGMENTS.delegation.scope;
  const scopeHint = !input.allowWorkspaceRead
    ? `\n${scopeFragments.workspaceDisabled}`
    : targetRefs?.length
      ? `\n${renderSafePromptTemplate(scopeFragments.disclosedTargets, { targets: targetRefs.map((r) => `${r.kind}:${r.ref}`).join(", ") })}`
      : `\n${scopeFragments.workspaceReadOnly}`;
  const baselineScope: CollaborationBaselineScope = {
    allowWorkspaceRead: input.allowWorkspaceRead,
    ...(targetRefs ? { targetRefs } : {}),
  };
  const redactedBrief = redact(briefText);
  const redactedGoal = redact(input.goal);
  const { policy: admissionPolicy } = resolveSubtaskAdmissionPolicy(deps.dataDir);
  const activeBudget = deps.modelPort.getBudgetStatus();
  const hasActiveGlobalHardCap =
    activeBudget.enabled !== false &&
    (activeBudget.dailyCapUsd !== null || activeBudget.perTaskCapUsd !== null);
  const leaseCapMaxCostUsd = explicitSubtaskCapUsd !== null
    ? Math.min(explicitSubtaskCapUsd, UNBOUNDED_BOT_TURN_SPEND_USD)
    : isExternalExecutor && hasActiveGlobalHardCap
      ? UNBOUNDED_BOT_TURN_SPEND_USD
      : admissionPolicy.budget.minUnitCostUsd;
  const queueRequestedMaxCostUsd = hasExplicitInputCap
    ? Math.min(requestedMaxCostUsd, UNBOUNDED_BOT_TURN_SPEND_USD)
    : admissionPolicy.budget.minUnitCostUsd;
  const buildQueueRecord = (queueReason: SubtaskSaturationReason, notBeforeMs: number): QueuedSubtaskRecord => ({
    version: 1, runId, spaceId: space.id, compartmentId: space.compartmentId, actorId, botId: resolvedBot?.id ?? null,
    harness: execRes.harness, provider, modelId, briefText: redactedBrief, scopeHint,
    allowWorkspaceRead: input.allowWorkspaceRead, ...(targetRefs ? { targetRefs } : {}),
    allowedReadTools, allowedMcpReadTools,
    ...(userWordsDisclosure.omissionNotice ? { userWordsOmissionNotice: userWordsDisclosure.omissionNotice } : {}),
    verbatimUserWordsRequired: userWordsDisclosure.status === "attached_verbatim",
    allowQueue: input.allowQueue !== false,
    parentRunId: params.parentRunId, parentTurnId: params.parentTurnId, parentConversationId: params.parentConversationId,
    taskId: inheritedTaskId, parentDelegationDepth: params.parentDelegationDepth ?? 0,
    requestedMaxCostUsd: queueRequestedMaxCostUsd, effectiveCapMaxCostUsd: leaseCapMaxCostUsd,
    isExternalExecutor, queuedAtMs: deps.nowMs(), notBeforeMs, queueReason, rateLimitRequeueCount: 0,
  });

  const createSubtaskRunOrDedupe = (maxCostUsd: number, capCeiling: BotCapPreset):
    | { ok: true; created: CollaborationRunBundle }
    | { ok: false; outcome: AsyncSubtaskActionOutcome<Record<string, unknown>> } => {
    try {
      return {
        ok: true,
        created: deps.store.collaborations.createRun({
          id: runId, spaceId: space.id, compartmentId: space.compartmentId, goal: redactedGoal,
          recipeTag: ASYNC_SUBTASK_RECIPE_TAG, initiatorActor: actorId, authorityEpoch: fullRunBasis.authorityEpoch,
          runBasisJson: JSON.stringify(fullRunBasis), requireHeterogeneous: false, allowHomogeneousOverride: true,
          maxRounds: 1, maxCostUsd,
          participants: [{
            botId: resolvedBot ? resolvedBot.id : SILAN_SUBTASK_PARTICIPANT_ID,
            botCompartmentId: resolvedBot ? resolvedBot.compartmentId : space.compartmentId,
            roleLabel: resolvedBot ? (resolvedMount?.roleLabel ?? resolvedBot.name) : `Subtask (${execRes.harness})`,
            harness: execRes.harness, provider, modelId, capCeiling, disclosureGrant,
          }],
        }),
      };
    } catch (err) {
      if (err instanceof Error && err.message.includes("UNIQUE") && input.idempotencyKey) {
        const raced = deps.store.collaborations.getRun(runId);
        return { ok: false, outcome: raced ? resolveExistingIdempotentHit(raced) : fail(409, "IdempotencyKeyConflict", "IdempotencyKeyConflict") };
      }
      throw err;
    }
  };

  // Synchronous race-safe bounded elastic admission: checks trusted host/kernel/budget headroom and provider 429 cooldown.
  const admission = tryAcquireSubtaskAdmissionLease({
    deps, spaceId: space.id, runId, parentRunId: params.parentRunId, taskId: inheritedTaskId, isExternalExecutor,
    effectiveCapMaxCostUsd: leaseCapMaxCostUsd, provider,
  });
  if (!admission.ok) {
    if (admission.status !== 429 || input.allowQueue === false || !admissionPolicy.queue.enabled) {
      return fail(admission.status, admission.code, admission.error, admission.details);
    }
    const spaceEffectiveLimit = typeof admission.details.spaceEffectiveLimit === "number" ? admission.details.spaceEffectiveLimit : 0;
    const queueCap = checkSubtaskQueueCapacity({ deps, spaceId: space.id, policy: admissionPolicy, spaceEffectiveLimit });
    if (!queueCap.ok) return fail(queueCap.status, queueCap.code, queueCap.error, queueCap.details);

    const createdRes = createSubtaskRunOrDedupe(
      effectiveCapMaxCostUsd,
      BotCapPresetSchema.parse({ ...attenuatedCap, maxSpendUsdPerTurn: explicitSubtaskCapUsd }),
    );
    if (!createdRes.ok) return createdRes.outcome;
    const createdQueued = createdRes.created;
    const queueReason = (admission.details.reason as SubtaskSaturationReason | undefined) ?? "host_capacity_saturated";
    const cooldownUntilMs = typeof admission.details.cooldownUntilMs === "number" ? admission.details.cooldownUntilMs : deps.nowMs();
    try {
      saveCollaborationRunBaseline(deps, space, createdQueued.run.id, baselineScope);
      enqueuePlannedAsyncSubtask({
        deps, space, record: buildQueueRecord(queueReason, cooldownUntilMs),
        ...(userWordsDisclosure.verbatimUserWords !== undefined ? { ephemeralVerbatimUserWords: userWordsDisclosure.verbatimUserWords } : {}),
      });
      deps.store.emitEvent({
        type: "collaboration.queued", spaceId: space.id, entityId: createdQueued.run.id,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: {
          runId: createdQueued.run.id, status: "planned", queueReason, notBeforeMs: cooldownUntilMs,
          executor: execRes.harness, goal: redactedGoal, parentRunId: params.parentRunId,
        },
      });
    } catch (err) {
      deps.store.collaborations.transitionStatus({
        runId: createdQueued.run.id, expectedStatuses: ["planned"], nextStatus: "failed",
        authorityEpoch: deps.kernel.getAuthorityEpoch(), eventType: "collaboration.failed", eventPayload: { reason: "queue_enqueue_failed" },
      });
      throw err;
    }
    const liveQueued = deps.store.collaborations.getRun(createdQueued.run.id) ?? createdQueued;
    return { ok: true, deduplicated: false, isolatedContext: true, readOnly: true, spaceEffectiveLimit, ...buildStatusView(deps, space, liveQueued, fullRunBasis, redact) };
  }

  const runMaxCostUsd = explicitSubtaskCapUsd !== null ? admission.clampedMaxCostUsd : UNBOUNDED_BOT_TURN_SPEND_USD;
  const participantCapSpendUsd =
    explicitSubtaskCapUsd !== null ? Math.min(admission.clampedMaxCostUsd, EXPLICIT_TURN_SPEND_CAP_MAX_USD) : null;
  let leaseHandedOff = false;
  try {
    const createdRes = createSubtaskRunOrDedupe(
      runMaxCostUsd,
      BotCapPresetSchema.parse({ ...attenuatedCap, maxSpendUsdPerTurn: participantCapSpendUsd }),
    );
    if (!createdRes.ok) return createdRes.outcome;
    const created = createdRes.created;
    saveCollaborationRunBaseline(deps, space, created.run.id, baselineScope);
    const runningRun = deps.store.collaborations.transitionStatus({
      runId: created.run.id, expectedStatuses: ["planned"], nextStatus: "running",
      authorityEpoch: fullRunBasis.authorityEpoch, eventType: "collaboration.running",
      eventPayload: { executor: execRes.harness, goal: redactedGoal, parentRunId: params.parentRunId },
    });
    if (!runningRun) return fail(409, "SubtaskStartConflict", "SubtaskStartConflict");

    dispatchRunningAsyncSubtask({
      deps, space, bot: resolvedBot, fullRunBasis, record: buildQueueRecord("host_capacity_saturated", deps.nowMs()),
      ...(userWordsDisclosure.verbatimUserWords !== undefined ? { ephemeralVerbatimUserWords: userWordsDisclosure.verbatimUserWords } : {}),
    });
    leaseHandedOff = true;
    const liveBundle = deps.store.collaborations.getRun(created.run.id) ?? { ...created, run: runningRun };
    return { ok: true, deduplicated: false, isolatedContext: true, readOnly: true, spaceEffectiveLimit: admission.spaceEffectiveLimit, ...buildStatusView(deps, space, liveBundle, fullRunBasis, redact) };
  } finally {
    if (!leaseHandedOff) releaseSubtaskAdmissionLease(deps, runId);
  }
}

/** Pure metadata-only status check for one subtask (no child prose/claims returned). */
export async function getAsyncSubtaskStatus(params: {
  readonly deps: RouteSafeDaemonDeps; readonly auth: DaemonAuthContext; readonly space: Space | null;
  readonly runId: string; readonly includeExecutors?: boolean;
}): Promise<AsyncSubtaskActionOutcome<Record<string, unknown>>> {
  const gate = assertAsyncSubtaskGate(params);
  if (!gate.ok) return gate;
  const loaded = loadOwnedSubtaskBundle(params.deps, gate.space, gate.actorId, params.runId);
  if (!loaded.ok) return loaded;
  return {
    ok: true,
    ...buildStatusView(params.deps, gate.space, loaded.bundle, loaded.basis, buildSubtaskRedact(params.deps, gate.space)),
    ...(params.includeExecutors === true ? { executors: await listSubtaskExecutorAvailability(params.deps) } : {}),
  };
}

/** Lists caller-owned async subtasks in the current Space (metadata-only) + available executors. */
export async function listAsyncSubtasks(params: {
  readonly deps: RouteSafeDaemonDeps; readonly auth: DaemonAuthContext; readonly space: Space | null;
  readonly limit?: number; readonly includeExecutors?: boolean;
}): Promise<AsyncSubtaskActionOutcome<Record<string, unknown>>> {
  const gate = assertAsyncSubtaskGate(params);
  if (!gate.ok) return gate;
  const limit = Math.max(1, Math.min(25, Math.floor(params.limit ?? 10)));
  const excluded = params.deps.store.collectExcludedState();
  const redact = buildSubtaskRedact(params.deps, gate.space);
  const subtasks = params.deps.store.collaborations
    .listRunsBySpace(gate.space.id, { excludedBotIds: excluded.botIds, excludedCompartmentIds: excluded.compartmentIds })
    .filter((b) => b.run.recipeTag === ASYNC_SUBTASK_RECIPE_TAG && b.run.initiatorActor === gate.actorId && !isSubtaskBundleShredded(params.deps, b))
    .slice(0, limit)
    .flatMap((b) => {
      const basis = parseRunBasis(b.runBasisJson);
      return basis ? [buildStatusView(params.deps, gate.space, b, basis, redact)] : [];
    });
  return {
    ok: true,
    spaceId: gate.space.id,
    subtasks,
    ...(params.includeExecutors !== false ? { executors: await listSubtaskExecutorAvailability(params.deps) } : {}),
  };
}

/** Retrieves distilled bounded result, verified evidence, and basis freshness; refuses adoption if revoked/cancelled/stale. */
export async function getAsyncSubtaskResult(params: {
  readonly deps: RouteSafeDaemonDeps; readonly auth: DaemonAuthContext; readonly space: Space | null;
  readonly runId: string; readonly includeEvidence?: boolean;
}): Promise<AsyncSubtaskActionOutcome<Record<string, unknown>>> {
  const gate = assertAsyncSubtaskGate(params);
  if (!gate.ok) return gate;
  const loaded = loadOwnedSubtaskBundle(params.deps, gate.space, gate.actorId, params.runId);
  if (!loaded.ok) return loaded;

  const { bundle, basis } = loaded;
  const redact = buildSubtaskRedact(params.deps, gate.space);
  const basisCheck = validateRunBasis(params.deps, basis);
  if (!basisCheck.ok) {
    if (basisCheck.compartmentShredded) return fail(410, "CompartmentShredded", "CompartmentShredded");
    if (bundle.run.status === "planned" || bundle.run.status === "running" || bundle.run.status === "paused_recoverable") {
      params.deps.store.collaborations.transitionStatus({
        runId: bundle.run.id, expectedStatuses: ["planned", "running", "paused_recoverable"], nextStatus: "revoked_by_epoch",
        authorityEpoch: basisCheck.currentAuthorityEpoch, eventType: "collaboration.revoked", eventPayload: { reason: basisCheck.reason },
      });
      deleteSubtaskQueueArtifact(params.deps, bundle.run.compartmentId, bundle.run.id);
      recordAsyncSubtaskCompletionReceipt({ deps: params.deps, space: gate.space, runId: bundle.run.id, terminalReason: basisCheck.reason });
    }
    return fail(409, "SubtaskRevokedOrStale", `SubtaskRevokedOrStale: authority basis changed (${basisCheck.reason}); late result cannot be adopted`, { runId: bundle.run.id, status: "revoked_by_epoch", reason: basisCheck.reason, adoptable: false });
  }
  if (bundle.run.status === "revoked_by_epoch" || bundle.run.status === "cancelled") {
    return fail(409, "SubtaskRevokedOrCancelled", `SubtaskRevokedOrCancelled: subtask '${bundle.run.id}' has status '${bundle.run.status}'; result cannot be adopted`, { runId: bundle.run.id, status: bundle.run.status, adoptable: false });
  }

  const statusView = buildStatusView(params.deps, gate.space, bundle, basis, redact);
  if (bundle.run.status === "planned" || bundle.run.status === "running") return { ok: true, ready: false, ...statusView };

  const consumedReceipt = consumeAsyncSubtaskCompletionReceipt(params.deps, gate.space, gate.actorId, bundle.run.id);
  const receiptMeta = consumedReceipt
    ? {
        receipt: {
          completedAtMs: consumedReceipt.completedAtMs,
          consumedAtMs: consumedReceipt.consumedAtMs,
          terminalReason: consumedReceipt.terminalReason,
          rateLimited: consumedReceipt.rateLimited,
          retryAfterMs: consumedReceipt.retryAfterMs,
        },
      }
    : {};

  const latestRound = bundle.rounds.length > 0 ? bundle.rounds[bundle.rounds.length - 1]! : null;
  const collabSummary = buildCollaborationSummary(bundle);
  if (!latestRound) {
    return { ok: true, ready: true, hasOutput: false, trustBoundary: ASYNC_SUBTASK_TRUST_BOUNDARY, advisory: ASYNC_SUBTASK_ADVISORY, ...statusView, ...receiptMeta, nextHumanDecision: collabSummary.nextHumanDecision };
  }

  const spaceAuth = scopeAuthToSpace(params.auth, gate.space);
  const fw = resolveSensitiveWriteFirewall(params.deps, spaceAuth, gate.space);
  const scanner = getCallerSpaceScanner(params.deps, spaceAuth, gate.space);
  const scrubField = (raw: string) => {
    const r = redact(raw);
    const g = inspectExecutorOutputPayload({ firewall: fw, scanner, texts: [r] });
    return g.action !== "allow" ? g.scrubbedText : r;
  };
  const traceRef = `collaboration:${bundle.run.id}:round:${latestRound.roundIndex}`;
  const bounded = boundDelegationReturnPayload({ content: scrubField(latestRound.summary), traceRef });
  const formatEvidence = (ev: CollaborationEvidenceItem) => ({
    id: ev.id, kind: ev.kind, sourceRef: redact(ev.sourceRef), verifiedContentHash: ev.verifiedContentHash, summary: redact(ev.summary),
    ...(ev.noteId ? { noteId: ev.noteId } : {}),
    ...(ev.fromRevision !== undefined ? { fromRevision: ev.fromRevision } : {}),
    ...(ev.toRevision !== undefined ? { toRevision: ev.toRevision } : {}),
    ...(ev.lineStart !== undefined ? { lineStart: ev.lineStart } : {}),
    ...(ev.lineEnd !== undefined ? { lineEnd: ev.lineEnd } : {}),
    ...(ev.toolName ? { toolName: ev.toolName } : {}),
  });

  return {
    ok: true, ready: true, hasOutput: true,
    trustBoundary: ASYNC_SUBTASK_TRUST_BOUNDARY, advisory: ASYNC_SUBTASK_ADVISORY,
    ...statusView,
    ...receiptMeta,
    origin: {
      runId: bundle.run.id, roundIndex: latestRound.roundIndex, executor: latestRound.harness,
      provider: latestRound.provider, modelId: latestRound.modelId, speakerKind: latestRound.speaker.kind,
      botId: statusView.botId, authorityEpoch: latestRound.authorityEpoch, createdAtMs: latestRound.createdAtMs,
    },
    summary: bounded.content, truncated: bounded.truncated, traceRef: bounded.traceRef,
    claims: latestRound.claims.map(scrubField),
    evidenceAccepted: latestRound.evidenceAccepted, rejectionReason: latestRound.rejectionReason,
    ...(params.includeEvidence !== false ? { evidence: latestRound.evidenceBundle.map(formatEvidence) } : {}),
    openDisagreements: bundle.run.disagreements, nextHumanDecision: collabSummary.nextHumanDecision,
  };
}

/** Immediately aborts and cancels a caller-owned async subtask in this Space (idempotent on terminal runs). */
export async function cancelAsyncSubtask(params: {
  readonly deps: RouteSafeDaemonDeps; readonly auth: DaemonAuthContext; readonly space: Space | null;
  readonly runId: string; readonly reason?: string;
}): Promise<AsyncSubtaskActionOutcome<Record<string, unknown>>> {
  const gate = assertAsyncSubtaskGate(params);
  if (!gate.ok) return gate;
  const loaded = loadOwnedSubtaskBundle(params.deps, gate.space, gate.actorId, params.runId);
  if (!loaded.ok) return loaded;

  const { bundle, basis } = loaded;
  const redact = buildSubtaskRedact(params.deps, gate.space);
  const active = params.deps.activeCollaborationAborts.get(bundle.run.id);
  if (active && !active.controller.signal.aborted) active.controller.abort(new Error("SubtaskCancelledByParent"));

  let cancelled = false;
  if (bundle.run.status === "planned") {
    cancelled = cancelQueuedAsyncSubtask({
      deps: params.deps, spaceId: gate.space.id, compartmentId: gate.space.compartmentId,
      runId: bundle.run.id, actorId: gate.actorId, reason: params.reason,
    });
  } else {
    const transitioned = params.deps.store.collaborations.transitionStatus({
      runId: bundle.run.id, expectedStatuses: ["planned", "running", "paused_recoverable"], nextStatus: "cancelled",
      authorityEpoch: params.deps.kernel.getAuthorityEpoch(), eventType: "collaboration.cancelled",
      eventPayload: { cancelledBy: gate.actorId, ...(params.reason ? { reason: redact(params.reason).slice(0, 300) } : {}) },
    });
    cancelled = transitioned !== null;
    if (cancelled) {
      recordAsyncSubtaskCompletionReceipt({ deps: params.deps, space: gate.space, runId: bundle.run.id, terminalReason: params.reason ?? "cancelled_by_parent" });
    }
  }
  if (!active) {
    releaseSubtaskAdmissionLease(params.deps, bundle.run.id);
    scheduleSubtaskQueueDrain(params.deps, 0);
  } else {
    // Allow well-behaved async executors unwinding on AbortSignal to settle their finally() and free the lease.
    await Promise.resolve();
  }
  const refreshed = params.deps.store.collaborations.getRun(bundle.run.id) ?? bundle;
  return { ok: true, cancelled, alreadyTerminal: !cancelled, ...buildStatusView(params.deps, gate.space, refreshed, basis, redact) };
}

/** Checks whether the caller has permission & runtime eligibility to discover async subtask tools in S2. */
export function isAsyncSubtaskEligibleForTurn(params: {
  readonly deps: RouteSafeDaemonDeps; readonly auth: DaemonAuthContext; readonly space: Space | null;
  readonly bot: Bot | null; readonly capCeiling: BotCapPreset; readonly delegationDepth?: number;
  readonly parentRunId?: string;
}): boolean {
  if (params.bot !== null || (params.delegationDepth ?? 0) >= 1 || !params.capCeiling.allowedRights.includes("ReadPlain")) {
    return false;
  }
  return assertAsyncSubtaskGate({
    deps: params.deps,
    auth: params.auth,
    space: params.space,
    parentRunId: params.parentRunId,
  }).ok;
}
