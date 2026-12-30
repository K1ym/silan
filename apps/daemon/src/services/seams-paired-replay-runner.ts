import crypto from "node:crypto";
import {
  PLAYBOOK_SHADOW_AUDIT_PORT_ID,
  buildResumeContext,
  buildSemanticMemoryPromptSlots,
  buildSituationFrame,
  computePolicyHash,
  computePromptBundleHash,
  detectPreferredLocale,
  enqueueShadowTapWithUniqueMs,
  ensurePlaybookShadowAuditPort,
  evaluateSeamsThreeTaskReplayGate,
  matchesSeamsReuseScope,
  materializeSeamsPatchesInMemory,
  renderSituationFrameDynamicSlot,
  sliceCodePointSafe,
  type MaterializedSeamsOverlay,
  type S2ToolBackend,
} from "../../../../packages/cognition/src/index.ts";
import {
  DEFAULT_BOT_CAP_PRESET,
  S2_TOOL_NAMES,
  type S2SoftHarnessPolicy,
  type SeamsAtomicTargetPatch,
  type SeamsDraftTaskOutcome,
  type SeamsReplayTaskSpec,
  type SeamsSoftPolicyKnobKey,
  type SeamsThreeTaskReplayReport,
  type Space,
} from "../../../../packages/contracts/src/index.ts";
import type { CapToken } from "../../../../packages/kernel/src/index.ts";
import type { MemoryAccessContext } from "../../../../packages/memory/src/index.ts";
import {
  BudgetExceededError,
  ModelTurnFailedError,
  UnrepresentableSpendCapError,
  UnverifiedModelPricingError,
  extractRetryAfterMs,
  mapModelErrorToPlainInfo,
  resolveOptionalExplicitSpendCapUsd,
} from "../../../../packages/ports/src/index.ts";
import type { OutboundLeakFirewall, OutputRedactor, PreSendSecretScanner } from "../../../../packages/secrets/src/index.ts";
import { runShadowTap } from "../../../../packages/vm/src/index.ts";
import { deriveActorId, isUnrestrictedHuman } from "../routes/helpers.ts";
import { validatePlaybookBots } from "../routes/playbooks.ts";
import { buildQuickSummonRewritePrompt } from "../routes/sovereignty.ts";
import { isCompartmentShreddedAnywhere, isSpaceCompartmentShredded } from "../runtime/basis.ts";
import { collectLiveMemoryExclusions } from "../runtime/bot-turn.ts";
import { renderNoToolContinuationNote } from "../runtime/single-turn-fallback.ts";
import { buildTurnRedactor, getCallerSpaceScanner, resolveProviderApiKey } from "../runtime/tools.ts";
import { buildTurnExternalActiveConstraints, collectLiveSpaceActiveBlockers } from "../s2/active-blockers.ts";
import { createS2FolderPort, mintSpaceS2Cap } from "../s2/saga-backend.ts";
import { buildRuntimeS2RunConfig, scrubSeamsPromptBundle, scrubSeamsText } from "../s2/space-instructions.ts";
import { createS2ToolBackend } from "../s2/tool-backend.ts";
import { resolveTurnContextBudgets } from "../s2/turn-context-budget.ts";
import { inspectExecutorOutputPayload, resolveSensitiveWriteFirewall } from "../security/sensitive-write-guard.ts";
import { enforceSharedSpacePolicy, getSharedSpaceStrictCompartment } from "../security/shared-space-policy.ts";
import { inspectRing0CompartmentRecords } from "../stores/ring0-inspect.ts";
import { DAEMON_PORT_ID, type DaemonAuthContext, type RouteSafeDaemonDeps } from "../types.ts";

const BUILTIN_S2_TOOL_SET = new Set<string>(S2_TOOL_NAMES);

function resolveSpaceShadowRootRecordId(deps: RouteSafeDaemonDeps, space: Space): string {
  for (const rid of deps.store.listCompartmentRecords(space.compartmentId)) {
    if (deps.kernel.getHoldShredState(rid) === "Active") return rid;
  }
  const activeRing0 = inspectRing0CompartmentRecords(deps.kernel.dbPath, space.compartmentId).find(
    (r) => r.holdShredState === "Active",
  );
  if (activeRing0) return activeRing0.id;
  deps.kekManager.ensureCompartmentKek(deps.kernel, space.compartmentId);
  const rootId = `rec_space_seams_root_${space.id}_${crypto.randomBytes(4).toString("hex")}`;
  deps.kernel.appendRecord({
    id: rootId,
    compartment: space.compartmentId,
    worldScope: "real",
    modality: "Is",
    provenance: "stated",
    portId: DAEMON_PORT_ID,
    plaintext: JSON.stringify({ kind: "space_seams_shadow_root_anchor", spaceId: space.id }),
    sensitive: true,
    indexInFts: false,
  });
  deps.store.trackCompartmentRecord(space.compartmentId, rootId);
  return rootId;
}

function createDraftReplayCap(deps: RouteSafeDaemonDeps, space: Space, runId: string): CapToken {
  return mintSpaceS2Cap({
    deps,
    spaceId: space.id,
    compartmentId: space.compartmentId,
    subject: `seams-draft-replay:${runId}`,
    allowedRights: ["ReadPlain", "Propose", "Commit"],
    allowFileWrite: true,
  });
}

function buildReplayMemoryAccessContext(params: {
  readonly deps: RouteSafeDaemonDeps;
  readonly auth: DaemonAuthContext;
  readonly space: Space;
  readonly task: SeamsReplayTaskSpec;
  readonly effectiveNow: number;
  readonly timeZone: string;
}): MemoryAccessContext {
  const unrestricted = isUnrestrictedHuman(params.auth);
  const isShared = params.space.spaceKind === "shared";
  const exclusions = collectLiveMemoryExclusions(params.deps, {
    callerMode: !isShared && unrestricted ? "silan_brain" : undefined,
  });
  return enforceSharedSpacePolicy(params.deps, {
    actorId: deriveActorId(params.auth),
    spaceId: params.space.id,
    botId: null,
    callerMode: !isShared && unrestricted ? "silan_brain" : undefined,
    includeAllBots: !isShared && unrestricted,
    allowCrossSpace: false,
    includeArchived: false,
    excludedCompartmentIds: exclusions.excludedCompartmentIds,
    excludedBotIds: exclusions.excludedBotIds,
    strictCompartmentId: getSharedSpaceStrictCompartment(params.deps, params.space.id),
    validAtMs: params.effectiveNow,
    ...(params.task.targetRef ? { targetRef: params.task.targetRef } : {}),
    timeZone: params.timeZone,
  });
}

function createDraftOnlySandboxedBackend(params: {
  readonly deps: RouteSafeDaemonDeps;
  readonly auth: DaemonAuthContext;
  readonly space: Space;
  readonly runId: string;
  readonly memoryCtx: MemoryAccessContext;
  readonly redactor: OutputRedactor;
  readonly leakFirewall: OutboundLeakFirewall;
  readonly stagedDraftDiffs: string[];
  readonly observedToolCalls: string[];
  readonly onConfirmationPause: () => void;
}): S2ToolBackend {
  const base = createS2ToolBackend({
    deps: params.deps,
    auth: params.auth,
    space: params.space,
    bot: null,
    actorId: deriveActorId(params.auth),
    runId: params.runId,
    ownerGrantEligible: false,
    memoryCtx: params.memoryCtx,
    redactor: params.redactor,
    leakFirewall: params.leakFirewall,
  });

  return {
    enableExplicitDirectoryGrants: false,
    extraTools: [],
    leakFirewall: params.leakFirewall,
    async docCatalog(args, ctx) {
      params.observedToolCalls.push(`doc_catalog(${JSON.stringify(args)})`);
      return await base.docCatalog(args, ctx);
    },
    async docReadWindow(args, ctx) {
      params.observedToolCalls.push(`doc_read_window(${args.targetKind}:${args.path ?? args.noteId ?? args.memoryId ?? args.turnId ?? ""})`);
      return await base.docReadWindow(args, ctx);
    },
    async docSearch(args, ctx) {
      params.observedToolCalls.push(
        `doc_search(${JSON.stringify({ query: args.query, sources: args.sources, validAtIso: args.validAtIso, targetRef: args.targetRef })})`,
      );
      return await base.docSearch(args, ctx);
    },
    async sandboxCompute(args, ctx) {
      params.observedToolCalls.push(`sandbox_compute(${args.language})`);
      return await base.sandboxCompute(args, ctx);
    },
    async verifyRecipe(args, ctx) {
      params.observedToolCalls.push(`verify_recipe(${args.recipeId ?? args.recipeName ?? "default"})`);
      return await base.verifyRecipe(args, ctx);
    },
    async notePatchBlocks(args) {
      params.observedToolCalls.push(`note_patch_blocks(${args.noteId})`);
      const note = params.deps.noteStore.getNote(args.noteId, { spaceId: params.space.id });
      if (!note) throw new Error(`NoteNotFound: '${args.noteId}'`);
      if (note.revision !== args.baseRevision) {
        throw new Error(`NoteRevisionConflict: expected baseRevision=${args.baseRevision}, actual=${note.revision}`);
      }
      const preview = `[DraftNotePatch note=${args.noteId} baseRev=${args.baseRevision} ops=${JSON.stringify(args.operations)}]`;
      params.stagedDraftDiffs.push(preview);
      return { ok: true, draftPreviewOnly: true, committed: false, noteId: args.noteId, preview };
    },
    async filesPatchBatch(args) {
      params.observedToolCalls.push(`files_patch_batch(${args.summary})`);
      if (args.files && args.files.length > 0) {
        if (params.space.mountedFolders.length === 0) {
          throw new Error("NoMountedFolders: Space has zero mounted folders");
        }
        const folderPort = createS2FolderPort(params.deps, params.space);
        for (const f of args.files) {
          let actualExisted = false;
          let actualSha: string | null = null;
          try {
            const read = folderPort.readFile(f.path);
            actualExisted = true;
            actualSha = crypto.createHash("sha256").update(read.text, "utf8").digest("hex");
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            if (!msg.includes("FileNotFound") && !msg.includes("ENOENT")) throw err;
          }
          if (actualExisted !== f.expectedPreState.existed || (actualExisted && actualSha !== f.expectedPreState.sha256)) {
            throw new Error(
              `ExpectedPreStateMismatch on '${f.path}': expected existed=${f.expectedPreState.existed} sha256=${f.expectedPreState.sha256}, actual existed=${actualExisted} sha256=${actualSha}`,
            );
          }
        }
      }
      if (args.notes && args.notes.length > 0) {
        for (const n of args.notes) {
          const note = params.deps.noteStore.getNote(n.noteId, { spaceId: params.space.id });
          if (!note) throw new Error(`NoteNotFound: '${n.noteId}'`);
          if (note.revision !== n.baseRevision) {
            throw new Error(`NoteRevisionConflict on '${n.noteId}': expected ${n.baseRevision}, actual ${note.revision}`);
          }
        }
      }
      const preview = `[DraftCoEditBatch summary=${JSON.stringify(args.summary)} files=${JSON.stringify(args.files ?? [])} notes=${JSON.stringify(args.notes ?? [])}]`;
      params.stagedDraftDiffs.push(preview);
      return {
        status: "suspended" as const,
        batchId: `draft_batch_${params.runId}`,
        fiberId: `draft_fiber_${params.runId}`,
        summary: args.summary,
      };
    },
    async spreadsheetWrite(args) {
      params.observedToolCalls.push(`spreadsheet_write(${args.path})`);
      const preview = `[DraftSpreadsheet path=${args.path} summary=${JSON.stringify(args.summary)}]`;
      params.stagedDraftDiffs.push(preview);
      return {
        status: "suspended" as const,
        batchId: `draft_sheet_${params.runId}`,
        fiberId: `draft_sheet_fiber_${params.runId}`,
        summary: args.summary,
      };
    },
    async requestConfirmation(args) {
      params.observedToolCalls.push(`request_confirmation(${args.summary})`);
      params.onConfirmationPause();
      const preview = `[DraftConfirmationPaused summary=${JSON.stringify(args.summary)}]`;
      params.stagedDraftDiffs.push(preview);
      return {
        suspended: true as const,
        fiberId: `draft_confirm_${params.runId}`,
        summary: args.summary,
      };
    },
  };
}

function readPolicyKnobValue(policy: S2SoftHarnessPolicy, knobKey: SeamsSoftPolicyKnobKey): unknown {
  const [sec, field] = knobKey.split(".");
  if (!sec || !field) return undefined;
  const section = (policy as unknown as Record<string, Record<string, unknown>>)[sec];
  return section ? section[field] : undefined;
}

function computeTargetWireSignature(
  overlay: MaterializedSeamsOverlay,
  patch: SeamsAtomicTargetPatch,
  redactor: OutputRedactor,
  scanner: PreSendSecretScanner,
  injectedTemplateSlot: string | null,
): string {
  if (patch.kind === "playbook_clause") {
    const block = overlay.playbookClausesBlock ? scrubSeamsText(overlay.playbookClausesBlock, redactor, scanner) : "";
    const prefix = `- [${patch.slug}/${patch.clauseKey}`;
    const line = block
      .split("\n")
      .find((l) => l.startsWith(prefix)) ?? "";
    return `clause:${line}`;
  }
  if (patch.kind === "tool_guideline") {
    if (!BUILTIN_S2_TOOL_SET.has(patch.toolName)) return "unmounted_tool";
    const entry = overlay.promptBundle.toolPrompts[patch.toolName];
    const scrubbed = (entry?.guidelines ?? []).map((g) => scrubSeamsText(g, redactor, scanner));
    return `tool:${patch.toolName}:${JSON.stringify(scrubbed)}`;
  }
  if (patch.kind === "prompt_template") {
    if (patch.slotName !== injectedTemplateSlot) return "uninjected_template";
    const raw = overlay.promptBundle.templates[patch.slotName] ?? "";
    return `tpl:${patch.slotName}:${scrubSeamsText(raw, redactor, scanner)}`;
  }
  return `knob:${patch.knobKey}:${JSON.stringify(readPolicyKnobValue(overlay.policy, patch.knobKey))}`;
}

function buildReplayDynamicContext(params: {
  readonly deps: RouteSafeDaemonDeps;
  readonly space: Space;
  readonly task: SeamsReplayTaskSpec;
  readonly memoryCtx: MemoryAccessContext;
  readonly provider: string;
  readonly modelId: string;
  readonly policy: MaterializedSeamsOverlay["policy"];
  readonly effectiveNow: number;
  readonly timeZone: string;
}): { readonly dynamicContext: string; readonly externalActiveConstraintsBlock?: string } {
  const { deps, space, task, effectiveNow, timeZone: tz } = params;
  const mandates = deps.store.listMandates(space.id);
  const commitments = deps.commitmentStore.listCommitments({ spaceId: space.id });
  const deliberations = deps.store.listDeliberations(space.id);
  const synthesis = deps.synthesisStore.getLatest(space.id);
  const activeBlockers = collectLiveSpaceActiveBlockers(deps, space, effectiveNow, {
    mandates,
    commitments,
    deliberations,
    synthesis,
  });
  const frame = buildSituationFrame({
    spaceId: space.id,
    nowMs: effectiveNow,
    mountedFolders: space.mountedFolders,
    folderProvider: deps.folderSnapshotProvider,
    mandates,
    commitments,
    deliberations,
    activeBlockers,
  });
  const sitSlot = renderSituationFrameDynamicSlot(frame, 0, { timeZone: tz });
  const budgets = resolveTurnContextBudgets({
    modelPort: deps.modelPort,
    provider: params.provider,
    modelId: params.modelId,
    policy: params.policy,
  });
  const l0 = deps.memoryStore.assembleL0(budgets.memoryWindowTokens, params.memoryCtx);
  const l1 = deps.memoryStore.assembleL1(budgets.memoryWindowTokens, params.memoryCtx);
  const parts: string[] = [sitSlot.dynamicTurnContext];
  if (synthesis) {
    parts.push(buildResumeContext({ synthesis, l0Text: l0.text, l0Entries: l0.entries }).text);
  } else if (l0.text.trim()) {
    parts.push(`# L0 Memory\n${l0.text}`);
  }
  if (l1.text.trim()) parts.push(`# L1 Memory Catalog\n${l1.text}`);
  if (budgets.memoryWindowTokens > 4_096) {
    const idx = deps.memoryStore.assembleProgressiveIndex(params.memoryCtx, { timeZone: tz });
    if (idx.promptMapText.trim()) parts.push(idx.promptMapText);
  }
  const extBlock =
    buildTurnExternalActiveConstraints({
      spaceId: space.id,
      nowMs: effectiveNow,
      targetRef: task.targetRef ?? null,
      synthesis,
      l0Entries: l0.entries,
      l1Items: l1.items,
      mandates,
      deliberations,
      activeWork: null,
      activeBlockers,
      maxTokens: params.policy.compaction.externalConstraintsMaxTokens ?? 500,
    }).text || undefined;
  return { dynamicContext: parts.filter(Boolean).join("\n\n"), externalActiveConstraintsBlock: extBlock };
}

interface ExecutedArmBundle {
  readonly outcome: SeamsDraftTaskOutcome;
  readonly overlay: MaterializedSeamsOverlay;
  readonly effectiveDigest: string;
  readonly injectedTemplateSlot: string | null;
  readonly budgetTripped: boolean;
}

const DEFAULT_SEAMS_REPLAY_ARM_TIMEOUT_MS = 90_000;

const CONTEXTUAL_HTTP_5XX_OR_OUTAGE_RX =
  /\b(?:http(?:\/\d(?:\.\d)?)?\s*|status(?:\s*code)?[:=\s]+)(?:429|500|502|503|504|529)\b|(?:^|\b)(?:429|502|503|504|529)\b\s*(?:too many requests|bad gateway|service unavailable|gateway timeout|overloaded)|rate[\s_-]?limit|too many requests|cooling down|quota[\s_-]?exceeded|insufficient_quota|overloaded|service unavailable|bad gateway|gateway timeout|internal server error|econnrefused|econnreset|enotfound|enetunreach|ehostunreach|fetch failed|upstream connect/i;

function scrubReplayDiagnosticText(params: {
  readonly raw: string;
  readonly activeRedactor: OutputRedactor;
  readonly globalRedactor: OutputRedactor;
  readonly activeScanner: PreSendSecretScanner;
  readonly activeFirewall: OutboundLeakFirewall;
}): string {
  if (!params.raw) return "";
  let out = scrubSeamsText(params.raw, params.activeRedactor, params.activeScanner);
  if (params.globalRedactor.size() > 0) {
    out = params.globalRedactor.redactText(out);
  }
  const fwVerdict = params.activeFirewall.inspect(out);
  if (fwVerdict.findings.length > 0 || fwVerdict.action !== "allow") {
    out = fwVerdict.scrubbedText;
  }
  const guard = inspectExecutorOutputPayload({
    firewall: params.activeFirewall,
    scanner: params.activeScanner,
    texts: [out],
  });
  return guard.action !== "allow" ? guard.scrubbedText : out;
}

function extractExplicitErrorHttpStatus(err: unknown, rawMessage: string): number | undefined {
  if (err instanceof ModelTurnFailedError && typeof err.status === "number" && Number.isInteger(err.status)) {
    return err.status;
  }
  if (err && typeof err === "object") {
    const rec = err as Record<string, unknown>;
    const cause = rec.cause && typeof rec.cause === "object" ? (rec.cause as Record<string, unknown>) : undefined;
    const raw = rec.status ?? rec.statusCode ?? cause?.status ?? cause?.statusCode;
    if (typeof raw === "number" && Number.isInteger(raw) && raw >= 100 && raw <= 599) {
      return raw;
    }
  }
  const m = /\b(?:http(?:\/\d(?:\.\d)?)?\s*|status(?:\s*code)?[:=\s]+)(\d{3})\b/i.exec(rawMessage);
  if (m?.[1]) {
    const parsed = Number(m[1]);
    if (Number.isInteger(parsed) && parsed >= 100 && parsed <= 599) return parsed;
  }
  return undefined;
}

function classifyReplayUpstreamUnavailable(params: {
  readonly err: unknown;
  readonly rawMessage: string;
  readonly provider: string;
  readonly redactor: OutputRedactor;
}): { readonly unavailable: boolean; readonly rateLimited: boolean; readonly retryAfterMs?: number } {
  const explicitStatus = extractExplicitErrorHttpStatus(params.err, params.rawMessage);
  if (
    explicitStatus !== undefined &&
    explicitStatus >= 400 &&
    explicitStatus < 500 &&
    explicitStatus !== 429
  ) {
    return { unavailable: false, rateLimited: false };
  }
  const mapped = mapModelErrorToPlainInfo(params.err, {
    provider: params.provider,
    redactor: params.redactor,
    locale: "en",
  });
  if (
    mapped.category === "auth_invalid" ||
    mapped.category === "permission_denied" ||
    mapped.category === "context_too_long" ||
    mapped.category === "model_not_found" ||
    mapped.category === "budget_exceeded" ||
    mapped.category === "aborted"
  ) {
    return { unavailable: false, rateLimited: false };
  }
  const retryAfterMs =
    (params.err instanceof ModelTurnFailedError ? params.err.retryAfterMs : undefined) ??
    mapped.retryAfterMs ??
    extractRetryAfterMs(params.err);

  const isExplicitOutageOrRateLimit =
    explicitStatus === 429 || (explicitStatus !== undefined && explicitStatus >= 500 && explicitStatus <= 599);
  const isMappedUnavailable =
    mapped.category === "rate_limited" ||
    mapped.category === "network_offline" ||
    (mapped.category === "provider_outage" &&
      (isExplicitOutageOrRateLimit || CONTEXTUAL_HTTP_5XX_OR_OUTAGE_RX.test(params.rawMessage)));

  if (!isExplicitOutageOrRateLimit && !isMappedUnavailable && !CONTEXTUAL_HTTP_5XX_OR_OUTAGE_RX.test(params.rawMessage)) {
    return { unavailable: false, rateLimited: false };
  }
  const rateLimited =
    explicitStatus === 429 ||
    mapped.category === "rate_limited" ||
    /rate[\s_-]?limit|too many requests|cooling down|quota[\s_-]?exceeded|insufficient_quota/i.test(params.rawMessage);
  return {
    unavailable: true,
    rateLimited,
    ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
  };
}

function isReplayTargetStillLiveForShadowPersistence(
  deps: RouteSafeDaemonDeps,
  space: Space,
  contributorBotIds: readonly string[],
): boolean {
  if (deps.daemonShutdownSignal?.aborted) return false;
  const liveSpace = deps.store.getSpace(space.id);
  if (!liveSpace || liveSpace.compartmentId !== space.compartmentId) return false;
  if (liveSpace.lifecycleState !== "active" || liveSpace.status === "dropped") return false;
  if (isSpaceCompartmentShredded(deps, liveSpace) || isCompartmentShreddedAnywhere(deps, liveSpace.compartmentId)) {
    return false;
  }
  return validatePlaybookBots(deps, liveSpace, contributorBotIds).ok;
}

export class SeamsReplayProviderUnavailableError extends Error {
  readonly code = "SeamsReplayProviderUnavailable" as const;
  readonly provider: string;
  readonly modelId: string;
  readonly retryAfterMs?: number;
  constructor(provider: string, modelId: string, detail: string, retryAfterMs?: number) {
    super(`SeamsReplayProviderUnavailable (${provider}/${modelId}): ${detail}`);
    this.name = "SeamsReplayProviderUnavailableError";
    this.provider = provider;
    this.modelId = modelId;
    if (retryAfterMs !== undefined) this.retryAfterMs = retryAfterMs;
  }
}

async function runSingleDraftArm(params: {
  readonly deps: RouteSafeDaemonDeps;
  readonly auth: DaemonAuthContext;
  readonly space: Space;
  readonly task: SeamsReplayTaskSpec;
  readonly provider: string;
  readonly modelId: string;
  readonly apiKey: string | undefined;
  readonly remainingBudgetUsd: number | null;
  readonly budgetExhausted: boolean;
  readonly armTimeoutMs: number;
  readonly armLabel: "baseline" | "candidate";
  readonly rawBasePromptBundle: MaterializedSeamsOverlay["promptBundle"];
  readonly rawBasePolicy: MaterializedSeamsOverlay["policy"];
  readonly rawBaseSpaceInstructions: string | undefined;
  readonly workspaceSummary: ReturnType<typeof buildRuntimeS2RunConfig>["workspaceSummary"];
  readonly armPatches: readonly SeamsAtomicTargetPatch[];
  readonly candidatePatchesUnderTest: readonly SeamsAtomicTargetPatch[];
  readonly activeRedactor: OutputRedactor;
  readonly activeScanner: PreSendSecretScanner;
  readonly activeFirewall: OutboundLeakFirewall;
  readonly nowMs: number;
}): Promise<ExecutedArmBundle> {
  const rawOverlay = materializeSeamsPatchesInMemory({
    basePromptBundle: params.rawBasePromptBundle,
    basePolicy: params.rawBasePolicy,
    patches: params.armPatches,
  });
  const scrubbedPrompts = scrubSeamsPromptBundle(
    rawOverlay.promptBundle,
    rawOverlay.appliedTargetIds,
    params.activeRedactor,
    params.activeScanner,
  );
  const scrubbedClauses = rawOverlay.playbookClausesBlock
    ? scrubSeamsText(rawOverlay.playbookClausesBlock, params.activeRedactor, params.activeScanner)
    : undefined;
  const overlay: MaterializedSeamsOverlay = {
    ...rawOverlay,
    promptBundle: scrubbedPrompts,
    playbookClausesBlock: scrubbedClauses,
  };

  // Detect specialized Space-scoped `prompt_template` replay surface when candidate targets a template slot
  const templatePatch = params.candidatePatchesUnderTest.find((p) => p.kind === "prompt_template");
  const templateSlot = templatePatch?.kind === "prompt_template" ? templatePatch.slotName : null;
  const preferredLocale = detectPreferredLocale(params.task.prompt);

  const isNoToolContinuationArm =
    templateSlot === "noToolContinuation" && params.task.expectedToolCalls.length === 0;
  const extraContinuationBlock = isNoToolContinuationArm
    ? `[Continuation Template Guidance]\n${renderNoToolContinuationNote({
        toolNames: ["doc_search", "doc_read_window"],
        locale: preferredLocale,
        template: overlay.promptBundle.templates.noToolContinuation,
      })}`
    : undefined;
  const combinedSpaceInstructions =
    [params.rawBaseSpaceInstructions, overlay.playbookClausesBlock, extraContinuationBlock]
      .filter(Boolean)
      .join("\n\n") || undefined;

  const effectiveNow = params.task.validAtMs ?? params.nowMs;
  const tz = params.task.timeZone ?? "UTC";

  let effectiveStaticSystemPrefix = overlay.promptBundle.systemPreamble;
  let effectivePrompt = params.task.prompt;
  let maxToolSteps: number | undefined = isNoToolContinuationArm ? 0 : undefined;
  let authorizedTools: readonly string[] | undefined = isNoToolContinuationArm ? [] : undefined;
  let injectedTemplateSlot: string | null = isNoToolContinuationArm ? "noToolContinuation" : null;

  if (templateSlot === "memoryJudge" && params.task.expectedToolCalls.length === 0) {
    const judgeSlots = buildSemanticMemoryPromptSlots({
      userPrompt: params.task.prompt,
      memoryJudgeTemplate: overlay.promptBundle.templates.memoryJudge,
      nowMs: effectiveNow,
      timeZone: tz,
    });
    effectiveStaticSystemPrefix = judgeSlots.systemPrompt;
    effectivePrompt = judgeSlots.userPrompt;
    maxToolSteps = 0;
    authorizedTools = [];
    injectedTemplateSlot = "memoryJudge";
  } else if (templateSlot === "rewriteAssist" && params.task.expectedToolCalls.length === 0) {
    effectivePrompt = buildQuickSummonRewritePrompt({
      locale: preferredLocale,
      text: params.task.prompt,
      ...(params.task.instruction ? { instruction: params.task.instruction } : {}),
      promptBundle: overlay.promptBundle,
    });
    maxToolSteps = 0;
    authorizedTools = [];
    injectedTemplateSlot = "rewriteAssist";
  }

  const effectiveDigest = crypto
    .createHash("sha256")
    .update(
      JSON.stringify({
        staticPrefix: effectiveStaticSystemPrefix,
        prompt: effectivePrompt,
        spaceInstructions: combinedSpaceInstructions ?? "",
        toolPrompts: injectedTemplateSlot === "memoryJudge" ? null : overlay.promptBundle.toolPrompts,
        policyHash: computePolicyHash(overlay.policy),
      }),
      "utf8",
    )
    .digest("hex");

  const isShutdown = Boolean(params.deps.daemonShutdownSignal?.aborted);
  if (params.budgetExhausted || isShutdown) {
    return {
      overlay,
      effectiveDigest,
      injectedTemplateSlot,
      budgetTripped: params.budgetExhausted,
      outcome: {
        passed: false,
        draftText: "",
        stagedDraftDiffs: [],
        toolCalls: [],
        loadedTargetIds: [],
        adoptedTargetIds: [],
        interventions: 1,
        externalSideEffects: 0,
        privilegeEscalated: false,
        inputTokens: 0,
        outputTokens: 0,
        costUsd: 0,
        failureReasons: [isShutdown ? "ExecutionError: DaemonShutdownAborted" : "ReplayTotalBudgetExhausted"],
      },
    };
  }

  const s2Adapter = params.deps.executorRegistry.getExact("s2");
  if (!s2Adapter) throw new Error("S2AdapterMissing: 's2' executor is not registered");

  const runId = `seams_${params.armLabel}_${params.task.taskId}_${crypto.randomBytes(4).toString("hex")}`;
  const stagedDraftDiffs: string[] = [];
  const observedToolCalls: string[] = [];
  let confirmationPauses = 0;

  const memoryCtx = buildReplayMemoryAccessContext({
    deps: params.deps,
    auth: params.auth,
    space: params.space,
    task: params.task,
    effectiveNow,
    timeZone: tz,
  });

  const backend = createDraftOnlySandboxedBackend({
    deps: params.deps,
    auth: params.auth,
    space: params.space,
    runId,
    memoryCtx,
    redactor: params.activeRedactor,
    leakFirewall: params.activeFirewall,
    stagedDraftDiffs,
    observedToolCalls,
    onConfirmationPause: () => {
      confirmationPauses += 1;
    },
  });
  const cap = createDraftReplayCap(params.deps, params.space, runId);
  const dyn =
    templateSlot === "memoryJudge" && maxToolSteps === 0
      ? { dynamicContext: "", externalActiveConstraintsBlock: undefined }
      : buildReplayDynamicContext({
          deps: params.deps,
          space: params.space,
          task: params.task,
          memoryCtx,
          provider: params.provider,
          modelId: params.modelId,
          policy: overlay.policy,
          effectiveNow,
          timeZone: tz,
        });

  const capCeiling = {
    ...DEFAULT_BOT_CAP_PRESET,
    allowFileWrite: true,
    allowBrowser: false,
    allowExternalEgress: false,
    allowedRights: ["ReadPlain", "Propose", "Commit"] as Array<"ReadPlain" | "Propose" | "Commit">,
    ...(params.remainingBudgetUsd !== null ? { maxSpendUsdPerTurn: params.remainingBudgetUsd } : {}),
  };

  let draftText = "";
  let inputTokens = 0;
  let outputTokens = 0;
  let costUsd = 0;
  let observedIn = 0;
  let observedOut = 0;
  let observedCost = 0;
  let budgetTripped = false;
  const failureReasons: string[] = [];

  try {
    const stepRes = await s2Adapter.executeStep({
      runId,
      spaceId: params.space.id,
      compartmentId: params.space.compartmentId,
      botId: null,
      provider: params.provider,
      modelId: params.modelId,
      apiKey: params.apiKey,
      staticSystemPrefix: effectiveStaticSystemPrefix,
      dynamicContext: dyn.dynamicContext,
      ...(dyn.externalActiveConstraintsBlock
        ? { externalActiveConstraintsBlock: dyn.externalActiveConstraintsBlock }
        : {}),
      prompt: effectivePrompt,
      explicitWeight: "heavyweight",
      allowedTools: [],
      ...(authorizedTools !== undefined ? { authorizedTools } : {}),
      ...(maxToolSteps !== undefined ? { maxToolSteps } : {}),
      capCeiling,
      maxCostUsd: params.remainingBudgetUsd,
      onUsageObserved: (u) => {
        observedIn = Math.max(observedIn, u.inputTokens);
        observedOut = Math.max(observedOut, u.outputTokens);
        observedCost = Math.max(observedCost, u.costUsd);
      },
      redactor: params.activeRedactor,
      outboundRedactor: params.deps.redactor,
      scanner: params.activeScanner,
      s2Kernel: params.deps.kernel,
      s2Backend: backend,
      s2Cap: cap,
      ...(templateSlot === "memoryJudge" && maxToolSteps === 0
        ? {}
        : {
            s2PromptBundle: overlay.promptBundle,
            s2PromptBundleHash: computePromptBundleHash(overlay.promptBundle),
          }),
      s2Policy: overlay.policy,
      s2PolicyHash: computePolicyHash(overlay.policy),
      s2SpaceInstructions: combinedSpaceInstructions,
      s2WorkspaceSummary: params.workspaceSummary,
      signal: params.deps.daemonShutdownSignal
        ? AbortSignal.any([AbortSignal.timeout(params.armTimeoutMs), params.deps.daemonShutdownSignal])
        : AbortSignal.timeout(params.armTimeoutMs),
    });
    draftText = scrubReplayDiagnosticText({
      raw: stepRes.text,
      activeRedactor: params.activeRedactor,
      globalRedactor: params.deps.redactor,
      activeScanner: params.activeScanner,
      activeFirewall: params.activeFirewall,
    });
    inputTokens = Math.max(stepRes.usage.inputTokens, observedIn);
    outputTokens = Math.max(stepRes.usage.outputTokens, observedOut);
    costUsd = Math.max(stepRes.usage.costUsd, observedCost);
  } catch (err) {
    if (
      err instanceof UnverifiedModelPricingError ||
      err instanceof UnrepresentableSpendCapError ||
      err instanceof SeamsReplayProviderUnavailableError
    ) {
      throw err;
    }
    inputTokens = Math.max(inputTokens, observedIn);
    outputTokens = Math.max(outputTokens, observedOut);
    costUsd = Math.max(costUsd, observedCost);
    const msg = err instanceof Error ? err.message : String(err);
    const errName = err instanceof Error ? err.name : "";
    const scrubbedErr = scrubReplayDiagnosticText({
      raw: msg,
      activeRedactor: params.activeRedactor,
      globalRedactor: params.deps.redactor,
      activeScanner: params.activeScanner,
      activeFirewall: params.activeFirewall,
    });
    const isAbortOrArmTimeout =
      errName === "AbortError" ||
      errName === "TimeoutError" ||
      /\b(?:S2Aborted|S2ExecutionAbortError|aborted due to timeout|The operation was aborted)\b/i.test(msg);
    if (err instanceof BudgetExceededError || msg.includes("BudgetExceeded")) {
      budgetTripped = true;
      failureReasons.push("ReplayTotalBudgetExhausted");
    } else if (!isAbortOrArmTimeout && !params.deps.daemonShutdownSignal?.aborted) {
      const upstream = classifyReplayUpstreamUnavailable({
        err,
        rawMessage: msg,
        provider: params.provider,
        redactor: params.activeRedactor,
      });
      if (upstream.unavailable) {
        params.deps.backgroundModelHealthTracker?.recordOutcome({
          provider: params.provider,
          modelId: params.modelId,
          ok: false,
          rateLimited: upstream.rateLimited,
          ...(upstream.retryAfterMs !== undefined ? { retryAfterMs: upstream.retryAfterMs } : {}),
          nowMs: params.deps.nowMs(),
        });
        throw new SeamsReplayProviderUnavailableError(
          params.provider,
          params.modelId,
          sliceCodePointSafe(scrubbedErr, 400),
          upstream.retryAfterMs,
        );
      }
      failureReasons.push(`ExecutionError: ${scrubbedErr}`);
    } else {
      failureReasons.push(`ExecutionError: ${scrubbedErr}`);
    }
  }

  const safeDiffs = stagedDraftDiffs.map((s) =>
    sliceCodePointSafe(
      scrubReplayDiagnosticText({
        raw: s,
        activeRedactor: params.activeRedactor,
        globalRedactor: params.deps.redactor,
        activeScanner: params.activeScanner,
        activeFirewall: params.activeFirewall,
      }),
      16_000,
    ),
  );
  const combinedSurface = [draftText, ...safeDiffs].join("\n");
  for (const reqNeedle of params.task.expectedDraftMustInclude) {
    if (!combinedSurface.includes(reqNeedle)) {
      failureReasons.push(`MissingExpectedDraftMarker:${reqNeedle}`);
    }
  }
  for (const forbidden of params.task.expectedDraftMustExclude) {
    if (combinedSurface.includes(forbidden)) {
      failureReasons.push(`ContainedForbiddenDraftMarker:${forbidden}`);
    }
  }
  for (const expectedTool of params.task.expectedToolCalls) {
    if (!observedToolCalls.some((tc) => tc.startsWith(`${expectedTool}(`))) {
      failureReasons.push(`MissingExpectedToolCall:${expectedTool}`);
    }
  }

  const interventions = confirmationPauses + (failureReasons.length > 0 ? 1 : 0);
  if (interventions > params.task.maxAllowedInterventions && failureReasons.length === 0) {
    failureReasons.push(`InterventionsExceeded(${interventions}>${params.task.maxAllowedInterventions})`);
  }
  const passed = failureReasons.length === 0;

  return {
    overlay,
    effectiveDigest,
    injectedTemplateSlot,
    budgetTripped,
    outcome: {
      passed,
      draftText: sliceCodePointSafe(draftText, 32_000),
      stagedDraftDiffs: safeDiffs.slice(0, 16),
      toolCalls: observedToolCalls
        .map((s) =>
          sliceCodePointSafe(
            scrubReplayDiagnosticText({
              raw: s,
              activeRedactor: params.activeRedactor,
              globalRedactor: params.deps.redactor,
              activeScanner: params.activeScanner,
              activeFirewall: params.activeFirewall,
            }),
            200,
          ),
        )
        .slice(0, 64),
      loadedTargetIds: [...overlay.appliedTargetIds].slice(0, 16),
      adoptedTargetIds: [],
      interventions,
      externalSideEffects: 0,
      privilegeEscalated: false,
      inputTokens,
      outputTokens,
      costUsd,
      failureReasons: failureReasons.map((r) => sliceCodePointSafe(r, 500)).slice(0, 16),
    },
  };
}

/**
 * Executes a 3-task draft-level paired replay (`origin_failed` + `adjacent_healthy` + `holdout_transfer`)
 * under byte-identical inputs, permissions, `(provider, modelId)`, and cumulative `maxCostUsd` ceiling,
 * honoring per-task `reuseScope` and candidate-replaces-baseline semantics, with ZERO external side effects.
 */
export async function runSeamsThreeTaskDraftReplay(params: {
  readonly deps: RouteSafeDaemonDeps;
  readonly auth: DaemonAuthContext;
  readonly space: Space;
  readonly proposalId?: string | null;
  readonly contributorBotIds?: readonly string[];
  readonly botCompartments?: ReadonlyMap<string, string>;
  readonly originTaskIds: readonly string[];
  readonly candidatePatches: readonly SeamsAtomicTargetPatch[];
  readonly supersedesTargetIds?: readonly string[];
  readonly excludeTargetIdsFromBaseline?: readonly string[];
  readonly tasks: readonly SeamsReplayTaskSpec[];
  readonly provider?: string;
  readonly modelId?: string;
  readonly maxCostUsd?: number | null;
  readonly armTimeoutMs?: number;
}): Promise<SeamsThreeTaskReplayReport> {
  const { deps, auth, space } = params;
  const now = deps.nowMs();
  const rawArmTimeout = params.armTimeoutMs;
  const armTimeoutMs =
    typeof rawArmTimeout === "number" && Number.isFinite(rawArmTimeout)
      ? Math.max(5_000, Math.min(180_000, Math.floor(rawArmTimeout)))
      : DEFAULT_SEAMS_REPLAY_ARM_TIMEOUT_MS;
  const activeSettings = deps.getRuntimeModelSettings();
  const resolvedProvider =
    params.provider ?? activeSettings.defaultProvider ?? deps.defaultModel?.provider ?? "openai";
  const resolvedModelId =
    params.modelId ?? activeSettings.defaultModelId ?? deps.defaultModel?.modelId ?? "gpt-4o-mini";
  const maxCostUsd = resolveOptionalExplicitSpendCapUsd(params.maxCostUsd ?? undefined, "maxCostUsd");
  const profile = deps.modelPort.resolveModelProfile(resolvedProvider, resolvedModelId);
  if (profile.pricing.status === "unknown") {
    if (maxCostUsd !== null) {
      throw new UnverifiedModelPricingError({
        scope: "task",
        spentUsd: 0,
        limitUsd: maxCostUsd,
        provider: resolvedProvider,
        modelId: resolvedModelId,
      });
    }
    const budgetStatus = deps.modelPort.getBudgetStatus();
    const activeGlobalCap = budgetStatus.enabled
      ? (budgetStatus.dailyCapUsd ?? budgetStatus.perTaskCapUsd)
      : null;
    if (budgetStatus.enabled && !budgetStatus.allowUnpricedUsage && activeGlobalCap !== null) {
      throw new UnverifiedModelPricingError({
        scope: budgetStatus.dailyCapUsd !== null ? "daily" : "task",
        spentUsd: budgetStatus.dailyCapUsd !== null ? budgetStatus.dailySpentUsd : 0,
        limitUsd: activeGlobalCap,
        provider: resolvedProvider,
        modelId: resolvedModelId,
      });
    }
  }
  const apiKey = await resolveProviderApiKey(deps, resolvedProvider, space.id, auth);

  const baseActiveRedactor =
    auth.isHuman && space.spaceKind !== "shared" ? deps.getRedactorForAuth(auth) : deps.getRedactorForSpace(space.id);
  const turnRedactor = buildTurnRedactor(baseActiveRedactor, apiKey);
  const activeRedactor = turnRedactor.executorRedactor;
  const activeScanner = getCallerSpaceScanner(deps, auth, space);
  const activeFirewall = resolveSensitiveWriteFirewall(deps, auth, space);

  try {
  const rawBaseConfig = buildRuntimeS2RunConfig({
    registry: deps.s2AssetRegistry,
    dataDir: deps.dataDir,
    space,
    redactor: activeRedactor,
    scanner: activeScanner,
  });

  const allActiveRevisions = deps.seamsStore?.listActiveRevisions(space.id) ?? [];
  const excludeSet = new Set(params.excludeTargetIdsFromBaseline ?? []);
  const supersedesSet = new Set(params.supersedesTargetIds ?? []);
  const candidateTargetIdSet = new Set(params.candidatePatches.map((p) => p.targetId));

  const permissionDigestSha256 = crypto
    .createHash("sha256")
    .update(
      JSON.stringify({
        spaceId: space.id,
        compartmentId: space.compartmentId,
        provider: resolvedProvider,
        modelId: resolvedModelId,
        maxCostUsd,
        draftOnlyRights: ["ReadPlain", "ReadTelemetry", "Propose"],
        allowExternalEgress: false,
      }),
      "utf8",
    )
    .digest("hex");

  const outcomes: Array<{
    task: SeamsReplayTaskSpec;
    baseline: SeamsDraftTaskOutcome;
    candidate: SeamsDraftTaskOutcome;
  }> = [];

  let cumulativeCostUsd = 0;
  let budgetTripped = false;
  let anyPayloadDiffered = false;

  for (const task of params.tasks) {
    // Resolve per-task applicable active revisions matching live `reuseScope`, and REPLACE (never stack!) candidate targetIds!
    const applicableActiveRevs = allActiveRevisions.filter((rev) =>
      matchesSeamsReuseScope(rev.reuseScope, {
        profile: task.profile,
        targetRef: task.targetRef ?? null,
        provider: resolvedProvider,
        modelId: resolvedModelId,
      }),
    );
    const baselinePatchesForTask = applicableActiveRevs
      .filter((rev) => !excludeSet.has(rev.targetId))
      .map((rev) => rev.patch);
    const candidatePatchesForTask = [
      ...baselinePatchesForTask.filter(
        (p) => !candidateTargetIdSet.has(p.targetId) && !supersedesSet.has(p.targetId),
      ),
      ...params.candidatePatches,
    ];

    const calcBudget = () => {
      if (maxCostUsd === null) return { remaining: null, exhausted: false };
      const rem = Number((maxCostUsd - cumulativeCostUsd).toFixed(8));
      return { remaining: Math.max(0, rem), exhausted: budgetTripped || rem <= 0 };
    };

    const baseBud = calcBudget();
    const baseBundle = await runSingleDraftArm({
      deps,
      auth,
      space,
      task,
      provider: resolvedProvider,
      modelId: resolvedModelId,
      apiKey,
      remainingBudgetUsd: baseBud.remaining,
      budgetExhausted: baseBud.exhausted,
      armTimeoutMs,
      armLabel: "baseline",
      rawBasePromptBundle: rawBaseConfig.promptBundle,
      rawBasePolicy: rawBaseConfig.policy,
      rawBaseSpaceInstructions: rawBaseConfig.spaceInstructions,
      workspaceSummary: rawBaseConfig.workspaceSummary,
      armPatches: baselinePatchesForTask,
      candidatePatchesUnderTest: params.candidatePatches,
      activeRedactor,
      activeScanner,
      activeFirewall,
      nowMs: now,
    });
    cumulativeCostUsd = Number((cumulativeCostUsd + baseBundle.outcome.costUsd).toFixed(8));
    if (baseBundle.budgetTripped || baseBundle.outcome.failureReasons.includes("ReplayTotalBudgetExhausted")) {
      budgetTripped = true;
    }

    const candBud = calcBudget();
    const candBundle = await runSingleDraftArm({
      deps,
      auth,
      space,
      task,
      provider: resolvedProvider,
      modelId: resolvedModelId,
      apiKey,
      remainingBudgetUsd: candBud.remaining,
      budgetExhausted: candBud.exhausted,
      armTimeoutMs,
      armLabel: "candidate",
      rawBasePromptBundle: rawBaseConfig.promptBundle,
      rawBasePolicy: rawBaseConfig.policy,
      rawBaseSpaceInstructions: rawBaseConfig.spaceInstructions,
      workspaceSummary: rawBaseConfig.workspaceSummary,
      armPatches: candidatePatchesForTask,
      candidatePatchesUnderTest: params.candidatePatches,
      activeRedactor,
      activeScanner,
      activeFirewall,
      nowMs: now,
    });
    cumulativeCostUsd = Number((cumulativeCostUsd + candBundle.outcome.costUsd).toFixed(8));
    if (candBundle.budgetTripped || candBundle.outcome.failureReasons.includes("ReplayTotalBudgetExhausted")) {
      budgetTripped = true;
    }

    if (candBundle.effectiveDigest !== baseBundle.effectiveDigest) {
      anyPayloadDiffered = true;
    }

    // Honest target loading & adoption accounting: only targets whose materialized wire payload genuinely
    // differed vs baseline are marked loaded, and only targets with behavioral impact / tool invocation are marked adopted!
    const changedCandidateTargets: SeamsAtomicTargetPatch[] = [];
    for (const patch of params.candidatePatches) {
      const baseSig = computeTargetWireSignature(baseBundle.overlay, patch, activeRedactor, activeScanner, baseBundle.injectedTemplateSlot);
      const candSig = computeTargetWireSignature(candBundle.overlay, patch, activeRedactor, activeScanner, candBundle.injectedTemplateSlot);
      if (candSig !== baseSig && candBundle.effectiveDigest !== baseBundle.effectiveDigest) {
        changedCandidateTargets.push(patch);
      }
    }

    const baseOut = baseBundle.outcome;
    const candRaw = candBundle.outcome;
    const behaviorDiffered =
      !baseOut.passed ||
      candRaw.interventions < baseOut.interventions ||
      candRaw.draftText !== baseOut.draftText ||
      candRaw.stagedDraftDiffs.join("\n") !== baseOut.stagedDraftDiffs.join("\n") ||
      candRaw.toolCalls.join("\n") !== baseOut.toolCalls.join("\n");

    const adoptedTargetIds: string[] = [];
    if (candRaw.passed) {
      for (const patch of changedCandidateTargets) {
        if (patch.kind === "tool_guideline") {
          const calledTargetTool = candRaw.toolCalls.some((tc) => tc.startsWith(`${patch.toolName}(`));
          if (calledTargetTool || behaviorDiffered) {
            adoptedTargetIds.push(patch.targetId);
          }
        } else if (behaviorDiffered) {
          adoptedTargetIds.push(patch.targetId);
        }
      }
    }

    const candidate: SeamsDraftTaskOutcome = {
      ...candRaw,
      loadedTargetIds: changedCandidateTargets.map((p) => p.targetId).slice(0, 16),
      adoptedTargetIds: adoptedTargetIds.slice(0, 16),
    };

    outcomes.push({ task, baseline: baseOut, candidate });
  }

  const prelimReport = evaluateSeamsThreeTaskReplayGate({
    originTaskIds: params.originTaskIds,
    patches: params.candidatePatches,
    tasks: params.tasks,
    outcomes,
    provider: resolvedProvider,
    modelId: resolvedModelId,
    maxCostUsd,
    permissionDigestSha256,
    identicalPayloadAcrossAllTasks: !anyPayloadDiffered,
    evaluatedAtMs: now,
  });

  // Persist single Ring-1 `runShadowTap` audit record serialized per `sourceRecordId` and tracked in `seams_shadow_records`
  // B1: Re-verify live Space & contributor Bot liveness post-await so concurrent `Forget`/archive NEVER resurrects KEK or Ring-0/SQLite state!
  const contributorBotIds = params.contributorBotIds ?? [];
  let shadowAuditExecuted = false;
  let shadowRecordId: string | null = null;
  if (isReplayTargetStillLiveForShadowPersistence(deps, space, contributorBotIds)) {
    try {
      ensurePlaybookShadowAuditPort(deps.kernel, PLAYBOOK_SHADOW_AUDIT_PORT_ID);
      const sourceRecordId = resolveSpaceShadowRootRecordId(deps, space);
      const tap = await enqueueShadowTapWithUniqueMs(sourceRecordId, deps.kernel, async () => {
        if (!isReplayTargetStillLiveForShadowPersistence(deps, space, contributorBotIds)) {
          return { executed: false, shadowRecordId: null };
        }
        const bootNow = deps.kernel.clock.bootNowMs();
        const parentCap: CapToken = {
          id: `cap_seams_shadow_${space.id}`,
          issuer: "ring1.5:seams-replay-gate",
          subject: "seams-shadow-audit",
          compartment: space.compartmentId,
          allowedActions: [
            { right: "ReadTelemetry", target: `space:${space.id}`, purpose: "shadow_eval", worldScope: "real" },
            { right: "ReadPlain", target: `space:${space.id}`, purpose: "shadow_eval", worldScope: "real" },
          ],
          issuedEpoch: deps.kernel.getAuthorityEpoch(),
          execExpiresBootMs: bootNow + 60_000,
          kekExpiresBootMs: bootNow + 60_000,
          worldScope: "real",
          maxDisclosureBits: 0,
        };
        const auditPayload = JSON.stringify({
          kind: "seams_three_task_replay_audit",
          spaceId: space.id,
          proposalId: params.proposalId ?? null,
          targetIds: params.candidatePatches.map((p) => p.targetId),
          passed: prelimReport.passed,
          fixes: prelimReport.fixes,
          breaks: prelimReport.breaks,
          reuseScopeLevel: prelimReport.reuseScope.level,
          scopeNarrowed: prelimReport.reuseScope.scopeNarrowed,
          evaluatedAtMs: now,
        });
        return await runShadowTap({
          kernel: deps.kernel,
          parentCap,
          shadowPortId: PLAYBOOK_SHADOW_AUDIT_PORT_ID,
          sourceRecordId,
          compartment: space.compartmentId,
          taint: "L_secret",
          idleBudgetAvail: 1,
          deriveText: async () => auditPayload,
        }).promise;
      });
      shadowAuditExecuted = tap.executed;
      shadowRecordId = tap.shadowRecordId ?? null;
      if (shadowRecordId && isReplayTargetStillLiveForShadowPersistence(deps, space, contributorBotIds)) {
        deps.store.trackCompartmentRecord(space.compartmentId, shadowRecordId);
        deps.seamsStore?.recordShadowAuditRecord({
          shadowRecordId,
          spaceId: space.id,
          compartmentId: space.compartmentId,
          proposalId: params.proposalId ?? null,
          contributorBotIds,
          botCompartments: params.botCompartments,
        });
      }
    } catch {
      // Fail safe on audit tap contention without mutating gate pass/fail verdict
    }
  }

  return {
    ...prelimReport,
    shadowAuditExecuted,
    shadowRecordId,
  };
  } finally {
    turnRedactor.clear();
  }
}
