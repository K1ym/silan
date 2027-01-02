import crypto from "node:crypto";
import type { Hono } from "hono";
import { buildResumeContext, buildSituationFrame, detectPreferredLocale, renderSituationFrameDynamicSlot, type S2DeliveredQueuedMessage } from "../../../../packages/cognition/src/index.ts";
import { hasExplicitTurnSpendCap, PERSONAL_INBOX_COMPARTMENT_ID, PERSONAL_INBOX_SPACE_ID } from "../../../../packages/contracts/src/index.ts";
import { BudgetExceededError, classifyOperationAvailability, mapModelErrorToPlainInfo } from "../../../../packages/ports/src/model/index.ts";
import { registerSupervisedInteractiveSubtaskContext } from "../s2/interactive-subtask-session.ts";
import { resolveConfiguredStandaloneTurnHarness, selectStandaloneTurnTools, startStandaloneExecutorTurn } from "../runtime/executor-turn-bridge.ts";
import { commitSpaceRuntimeTurnIfBasisValid } from "./conversations.ts";
import { deriveActorId, parseJsonBody, readRawJsonBody, resolveAuthorizedSpaceId } from "./helpers.ts";
import { redactCrossSpaceTensionHits } from "./cognition.ts";
import { resolveAutoFallbackTurnModel } from "./model-catalog.ts";
import {
  buildDetachedRuntimeTurnHooks,
  buildRuntimeTurnSseResponse,
  resolveExplicitTurnProviderOrGateway,
} from "./s2-runs.ts";
import { parseRuntimeAttachments } from "../runtime/attachments.ts";
import type { DaemonVariables, RouteSafeDaemonDeps } from "../types.ts";
import { buildStaleRunBasisPayload, captureRunBasis, isSpaceCompartmentShredded, ReflectBodySchema, RuntimeTurnBodySchema, SignalBodySchema, validateRunBasis } from "../runtime/basis.ts";
import { buildTurnRedactor, canCallProviderModel, formatSseFrame, getCallerSpaceScanner, resolveProviderApiKey, scrubSecretPatterns, SILAN_TURN_TOOLS, STATIC_SILAN_SYSTEM_PREFIX } from "../runtime/tools.ts";
import { collectDisclosedCompartmentIds, collectExcludedTensionCompartmentIds, createLinkedTurnAbort, prepareSpaceTurnSpeaker } from "../runtime/bot-turn.ts";
import { buildLocalSpaceContextReply, ensureNonEmptySingleTurnResult } from "../runtime/single-turn-fallback.ts";
import { resolveLivePersonalContextSpace, resolveUnifiedTurnContextSpace } from "../s2/context-space.ts";
import { buildRuntimeS2RunConfig, isPersonalChatSpaceAlias, resolveOrProvisionPersonalInboxSpace } from "../s2/space-instructions.ts";
import { discoverSpaceMcpS2Tools } from "../s2/mcp-plugin.ts";
import { getAuthorizedSpaceNodeTurnTools, registerPreDiscoveredRunExtraTools, withSpaceNodeToolsDeps } from "../s2/node-tools-plugin.ts";
import { appendTrustedDynamicContextSegment } from "../s2/trajectory-store.ts";
import { selectBudgetedPriorTurns } from "../s2/prior-history.ts";
import { resolveTurnContextBudgets } from "../s2/turn-context-budget.ts";
import { buildTurnExternalActiveConstraints, collectLiveSpaceActiveBlockers } from "../s2/active-blockers.ts";
import { buildDeduplicatedDetachedSseResponse, buildDetachedRunStatus } from "../s2/run-status.ts";
import {
  DetachedEffectSummaryCollector, isDetachedTurnRequested,
  publishDetachedRunSettlement, publishDetachedRunStarted,
  trackDetachedRunPromise, validateDetachedTurnAdmission,
} from "../runtime/detached-runs.ts";
import { prepareSpaceActivityHandoff } from "../services/space-activity-handoff.ts";
import { markSharedSpaceResponse } from "../security/shared-space-policy.ts";
import { buildCompartmentShredded410Body } from "../stores/cursor-monotonic.ts";

export { SILAN_TURN_TOOLS, STATIC_SILAN_SYSTEM_PREFIX };

export function registerRuntimeRoutes(app: Hono<{ Variables: DaemonVariables }>, deps: RouteSafeDaemonDeps): void {
  // --- Signal Beat ---
  app.post("/api/runtime/signals", async (c) => {
    const auth = c.get("auth");
    const parsed = await parseJsonBody(c.req.raw, SignalBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const scope = resolveAuthorizedSpaceId(auth, parsed.data.spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    if (!deps.store.getSpace(parsed.data.spaceId)) return c.json({ error: "SpaceNotFound" }, 404);
    markSharedSpaceResponse(c, deps, parsed.data.spaceId);

    const serverActor = deriveActorId(auth);
    const signal = deps.cognitiveRuntime.ingestSignal({
      id: parsed.data.id,
      idempotencyKey: parsed.data.idempotencyKey,
      spaceId: parsed.data.spaceId,
      kind: parsed.data.kind,
      source: auth.isHuman ? (parsed.data.source ?? serverActor) : serverActor,
      payloadText: parsed.data.payloadText,
      isEvidence: parsed.data.isEvidence,
      allowAuthorityEpochBump: auth.isHuman === true,
      receivedAtMs: deps.nowMs(),
    });
    return c.json({ signal }, 201);
  });

  // --- Reflection Beat (strictly 0 LLM spend; only authenticated humans may advance Ring-0 authority_epoch) ---
  app.post("/api/runtime/reflect", async (c) => {
    const auth = c.get("auth");
    const parsed = await parseJsonBody(c.req.raw, ReflectBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const scope = resolveAuthorizedSpaceId(auth, parsed.data.spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const space = deps.store.getSpace(parsed.data.spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    markSharedSpaceResponse(c, deps, space.id);

    const now = deps.nowMs();
    const actor = deriveActorId(auth);
    const isHumanCaller = auth.isHuman === true;
    const previousEpoch = deps.kernel.getAuthorityEpoch();
    const result = await deps.cognitiveRuntime.runReflectionBeat({
      spaceId: space.id,
      commitments: deps.commitmentStore.listCommitments({ spaceId: space.id }),
      deliberations: deps.store.listDeliberations(space.id),
      evidence: parsed.data.evidence?.map((ev) => ({
        id: ev.id ?? `ev_${crypto.randomUUID().slice(0, 12)}`,
        spaceId: space.id,
        source: isHumanCaller ? (ev.source ?? actor) : actor,
        text: ev.text,
        observedAtMs: now,
        allowAuthorityEpochBump: isHumanCaller,
      })),
      nowMs: now,
      dueSoonWindowMs: parsed.data.dueSoonWindowMs,
      allowAuthorityEpochBump: isHumanCaller,
    });
    const authorityEpoch = deps.kernel.getAuthorityEpoch();

    deps.store.emitEvent({
      type: "runtime.reflected",
      spaceId: space.id,
      authorityEpoch,
      payload: {
        llmCalls: result.llmCalls,
        overdueCount: result.overdueCommitments.length,
        dueSoonCount: result.dueSoonCommitments.length,
        flipCount: result.triggeredFlips.length,
        reviewFlagCount: result.reviewFlaggedDeliberations.length,
        ...(result.budgetExhausted ? { budgetExhausted: true } : {}),
      },
    });
    await deps.idleCognitionScheduler
      ?.evaluateDueSoonMarginNotes(space.id, parsed.data.dueSoonWindowMs !== undefined ? { dueSoonWindowMs: parsed.data.dueSoonWindowMs } : undefined)
      .catch(() => undefined);
    return c.json({ ...result, previousEpoch, authorityEpoch });
  });

  // --- Unified Turn Route (/api/runtime/turn -> powers `silan chat`) ---
  app.post("/api/runtime/turn", async (c) => {
    const auth = c.get("auth");
    const rawBodyRes = await readRawJsonBody(c.req.raw);
    if (!rawBodyRes.ok) return c.json({ error: rawBodyRes.error }, 400);
    if (!rawBodyRes.raw || typeof rawBodyRes.raw !== "object" || Array.isArray(rawBodyRes.raw)) {
      return c.json({ error: "ValidationError: body expected object" }, 400);
    }

    const rawObj = { ...(rawBodyRes.raw as Record<string, unknown>) };
    const rawSpaceIdVal = rawObj.spaceId;
    const explicitUserNamedPersonalSpace =
      typeof rawSpaceIdVal === "string" &&
      rawSpaceIdVal.trim() === "personal" &&
      deps.store.getSpace("personal") !== undefined;
    if (
      !explicitUserNamedPersonalSpace &&
      (rawSpaceIdVal === undefined ||
        rawSpaceIdVal === null ||
        (typeof rawSpaceIdVal === "string" && isPersonalChatSpaceAlias(rawSpaceIdVal)))
    ) {
      const personalRes = resolveOrProvisionPersonalInboxSpace(deps, auth);
      if (!personalRes.ok) {
        if (personalRes.status === 410) {
          return c.json(
            buildCompartmentShredded410Body({
              compartmentId: PERSONAL_INBOX_COMPARTMENT_ID,
              shreddedSpaceId: PERSONAL_INBOX_SPACE_ID,
              snapshotCursor: deps.store.getLatestCursor(),
            }),
            410,
          );
        }
        return c.json({ error: personalRes.error }, personalRes.status);
      }
      rawObj.spaceId = personalRes.space.id;
    }

    const rawProviderId = rawObj.providerId;
    const rawGatewayId = rawObj.gatewayId;
    delete rawObj.providerId;
    delete rawObj.gatewayId;

    const explicitResolved = await resolveExplicitTurnProviderOrGateway({
      deps,
      auth,
      rawObj,
      rawProviderId,
      rawGatewayId,
    });
    if (!explicitResolved.ok) {
      return c.json({ error: explicitResolved.error }, 400);
    }

    const parsedTurn = RuntimeTurnBodySchema.safeParse(rawObj);
    if (!parsedTurn.success) {
      const issue = parsedTurn.error.issues[0];
      return c.json(
        { error: `ValidationError: ${issue?.path.join(".") || "body"} ${issue?.message ?? "invalid"}` },
        400,
      );
    }
    const body = parsedTurn.data;

    const scope = resolveAuthorizedSpaceId(auth, body.spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const space = deps.store.getSpace(body.spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    markSharedSpaceResponse(c, deps, space.id);
    if (isSpaceCompartmentShredded(deps, space)) {
      return c.json(
        buildCompartmentShredded410Body({
          compartmentId: space.compartmentId,
          shreddedSpaceId: space.id,
          snapshotCursor: deps.store.getLatestCursor(),
        }),
        410,
      );
    }
    if (space.lifecycleState === "archived") {
      return c.json({ error: `SpaceArchived: wake space '${space.id}' before starting new turns` }, 409);
    }
    const { contextSpace, personalContextSpace } = resolveUnifiedTurnContextSpace(
      deps,
      auth,
      space,
      body.contextSpaceId,
    );

    // 1. Parse optional multimodal attachments (`F-03.01`) & pre-send secret scan (ZERO echo, ZERO persistence)
    let parsedAttachments: Awaited<ReturnType<typeof parseRuntimeAttachments>> | null = null;
    if (body.attachments && body.attachments.length > 0) {
      try {
        parsedAttachments = await parseRuntimeAttachments(body.attachments);
      } catch (err) {
        return c.json({ error: err instanceof Error ? err.message : "AttachmentParseFailed" }, 400);
      }
    }
    const scannerToUse = getCallerSpaceScanner(deps, auth, space);
    const scanSample = [body.prompt, ...(parsedAttachments?.scannableTexts ?? [])].join("\n");
    const scanRes = scannerToUse.scan(scanSample);
    if (!scanRes.clean) {
      deps.store.emitEvent({
        type: "secret.scan_blocked",
        spaceId: space.id,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: { source: "runtime.turn", findingCount: scanRes.findings.length, kinds: scanRes.findings.map((f) => f.kind) },
      });
      return c.json({ error: "SecretPasteBlocked", clean: false, findings: scanRes.findings }, 400);
    }

    const turnStartMs = performance.now();
    deps.idleCognitionScheduler?.recordForegroundActivity();
    deps.proactiveTriggerService?.notifyForegroundActivity("runtime_turn");
    deps.backgroundCognitionBudgetStore?.abortAllForForegroundActivity(`foreground_turn:${space.id}`);
    const now = deps.nowMs();
    const actorId = deriveActorId(auth);
    const isHumanCaller = auth.isHuman === true;
    const detachedRequested = isDetachedTurnRequested(body);
    const conversationId = body.conversationId ?? `conv_${crypto.randomUUID()}`;
    const turnId = `turn_${crypto.randomUUID()}`;
    const candidateRunId = `run_${turnId}`;
    if (
      auth.authMethod === "cookie" ||
      Boolean(deps.webDistDir) ||
      (body.stream === true && body.explicitWeight !== "heavyweight")
    ) {
      registerSupervisedInteractiveSubtaskContext(deps, {
        spaceId: space.id,
        runId: candidateRunId,
      });
    }
    let acceptedAttemptId: string | null = null;
    if (detachedRequested) {
      const admission = validateDetachedTurnAdmission({ deps, auth, actorId, space, body });
      if (!admission.ok) return c.json({ error: admission.error }, admission.status);
      const acceptRes = deps.store.attempts.acceptDetachedAttempt({
        runId: candidateRunId,
        turnId,
        conversationId,
        spaceId: space.id,
        ownerActorId: actorId,
        clientRequestId: body.clientRequestId ?? null,
        requestDigestSha256: admission.requestDigestSha256,
        compatibleLegacyDigestSha256: admission.legacyRequestDigestSha256,
        botId: null,
        sourceCompartmentIds: [space.compartmentId],
      });
      if (acceptRes.outcome === "conflict") {
        return c.json(
          {
            error: "IdempotencyConflict: clientRequestId already used with a different request payload",
            existingRunId: acceptRes.existingRunId,
            existingAttemptId: acceptRes.existingAttemptId,
          },
          409,
        );
      }
      if (acceptRes.outcome === "deduplicated") {
        const view = buildDetachedRunStatus(deps, space, acceptRes.attempt);
        const streamCursor = deps.store.getLatestCursor();
        if (body.stream) return buildDeduplicatedDetachedSseResponse(view, streamCursor);
        return c.json(
          {
            accepted: true,
            deduplicated: true,
            detached: body.detachOnDisconnect === true,
            streamCursor,
            status: view.runStatus,
            ...view,
          },
          view.runStatus === "running" ? 202 : 200,
        );
      }
      acceptedAttemptId = acceptRes.attempt.attemptId;
      publishDetachedRunStarted(deps, {
        spaceId: space.id,
        runId: candidateRunId,
        attemptId: acceptedAttemptId,
        conversationId,
        turnId,
        clientRequestId: body.clientRequestId ?? null,
      });
    }

    const settleAcceptedFailedClean = () => {
      if (!acceptedAttemptId) return;
      try {
        const settled = deps.store.attempts.settleDetachedAttempt(acceptedAttemptId, { status: "failed_clean" });
        if (settled) publishDetachedRunSettlement(deps, { space, attemptId: acceptedAttemptId });
      } catch {
        // Ignore if already settled or DB closed
      }
    };

    try {
    // 2. Capture structural attachment flag (turn weight & tool budget are resolved once harness/capabilities are known)
    const effectiveHasAttachments = body.hasAttachments || (body.attachments?.length ?? 0) > 0;

    // 3. Deterministic 0-LLM Reflection Beat FIRST so post-flip state & RunBasis align with model context!
    const epochBefore = deps.kernel.getAuthorityEpoch();
    const reflection = body.runReflect
      ? await deps.cognitiveRuntime.runReflectionBeat({
          spaceId: space.id,
          commitments: deps.commitmentStore.listCommitments({ spaceId: space.id }),
          deliberations: deps.store.listDeliberations(space.id),
          evidence: [
            {
              id: `ev_${turnId}`,
              spaceId: space.id,
              source: actorId,
              text: body.prompt,
              observedAtMs: now,
              allowAuthorityEpochBump: isHumanCaller,
              strictPatternOnly: true,
            },
          ],
          nowMs: now,
          allowAuthorityEpochBump: isHumanCaller,
        })
      : null;
    const runBasis = captureRunBasis(deps, space);
    const contextSpaceBasis = personalContextSpace ? captureRunBasis(deps, personalContextSpace) : null;
    const authorityEpoch = runBasis.authorityEpoch;
    const speakerRes = prepareSpaceTurnSpeaker(deps, {
      space,
      contextSpace: personalContextSpace,
      contextSpaceId: body.contextSpaceId ?? null,
      prompt: body.prompt,
      conversationId,
      actorId,
      auth,
      authorityEpoch,
      targetBotId: body.targetBotId,
      requestedProvider: body.provider,
      requestedModelId: body.modelId,
      allowCrossSpace: body.allowCrossSpace,
      includeArchived: body.includeArchived,
      disclosedMemoryIds: body.disclosedMemoryIds,
      disclosedCompartmentIds: body.disclosedCompartmentIds,
      validAtMs: body.validAtMs,
      targetRef: body.targetRef,
      timeZone: body.timeZone,
    });
    if (!speakerRes.ok) {
      settleAcceptedFailedClean();
      return c.json({ error: speakerRes.error }, speakerRes.status);
    }
    const prepared = speakerRes.prepared;
    if (prepared.bot) {
      runBasis.botId = prepared.bot.id;
      runBasis.botCompartmentId = prepared.bot.compartmentId;
    }
    let provider = prepared.effectiveProvider;
    let modelId = prepared.effectiveModelId;
    let apiKey = provider ? await resolveProviderApiKey(deps, provider, space.id, auth) : undefined;
    if (
      !body.provider &&
      !body.modelId &&
      !canCallProviderModel(deps, provider, modelId, apiKey) &&
      (!prepared.bot || (!prepared.spaceBot?.providerOverride && !prepared.bot.defaultProvider))
    ) {
      const autoFallback = await resolveAutoFallbackTurnModel({
        deps,
        spaceId: space.id,
        auth,
        currentProvider: provider,
        currentModelId: modelId,
        currentApiKey: apiKey,
      });
      if (
        autoFallback.provider &&
        autoFallback.modelId &&
        canCallProviderModel(deps, autoFallback.provider, autoFallback.modelId, autoFallback.apiKey)
      ) {
        provider = autoFallback.provider;
        modelId = autoFallback.modelId;
        apiKey = autoFallback.apiKey;
        prepared.speaker = { ...prepared.speaker, provider, model: modelId };
      }
    }
    const harnessRes = await resolveConfiguredStandaloneTurnHarness(deps, {
      requestedHarness: body.harness,
      configuredHarness: prepared.bot
        ? (prepared.spaceBot?.harnessOverride ?? prepared.bot.defaultHarness)
        : undefined,
      provider,
      apiKey,
    });
    if (!harnessRes.ok) {
      settleAcceptedFailedClean();
      return c.json({ error: harnessRes.error }, harnessRes.status);
    }
    prepared.speaker = { ...prepared.speaker, harness: harnessRes.speakerHarness };
    const s2RunConfig = buildRuntimeS2RunConfig({
      registry: deps.s2AssetRegistry, dataDir: deps.dataDir, space, ...(personalContextSpace ? { contextSpace: personalContextSpace } : {}), botId: prepared.bot?.id ?? null,
      seamsStore: deps.seamsStore, turnProfile: body.profile, turnTargetRef: prepared.memoryCtx.targetRef ?? null, provider, modelId,
      redactor: auth.isHuman && space.spaceKind !== "shared" ? deps.getRedactorForAuth(auth) : deps.getRedactorForSpace(space.id),
      scanner: scannerToUse,
    });
    const {
      turnWeight, effectiveAllTools, toolSelection, allowedToolNames, droppedToolNames, usingLegacyToolSet,
    } = selectStandaloneTurnTools({
      executedHarness: harnessRes.executedHarness, explicitWeight: body.explicitWeight, hasAttachments: effectiveHasAttachments,
      spaceId: space.id, isHuman: auth.isHuman, prepared,
      maxLightweightTokens: s2RunConfig.policy.routing.lightweightToolBudgetTokens, promptBundle: s2RunConfig.promptBundle,
    });
    if (!usingLegacyToolSet && prepared.bot === null && auth.isHuman === true && deps.store.nodes.listNodes().some((n) => n.allowedSpaceIds.includes(space.id))) {
      const nodeTurnTools = getAuthorizedSpaceNodeTurnTools({
        spaceId: space.id, isHuman: true, bot: null, allowFileWrite: true,
        allowedRights: ["ReadPlain", "Propose", "Commit"], promptBundle: s2RunConfig.promptBundle,
      });
      for (const nt of nodeTurnTools) {
        if (!effectiveAllTools.some((t) => t.name === nt.name)) effectiveAllTools.push(nt);
        allowedToolNames.add(nt.name);
      }
    }

    // 4. Zero-LLM deterministic context assembly AFTER Reflection Beat (dynamic slot ONLY — static prefix untouched!)
    const sitStartMs = performance.now();
    const spaceMandates = deps.store.listMandates(space.id);
    const spaceCommitments = deps.commitmentStore.listCommitments({ spaceId: space.id });
    const spaceDeliberations = deps.store.listDeliberations(space.id);
    const synthesis = deps.synthesisStore.getLatest(space.id);
    const activeBlockers = collectLiveSpaceActiveBlockers(deps, space, now, {
      mandates: spaceMandates,
      commitments: spaceCommitments,
      deliberations: spaceDeliberations,
      synthesis,
    });
    const situationFrame = buildSituationFrame({
      spaceId: space.id,
      nowMs: now,
      mountedFolders: personalContextSpace ? personalContextSpace.mountedFolders : space.mountedFolders,
      folderProvider: deps.folderSnapshotProvider,
      mandates: spaceMandates,
      commitments: spaceCommitments,
      deliberations: spaceDeliberations,
      activeBlockers,
    });
    const situationSlot = renderSituationFrameDynamicSlot(
      situationFrame,
      Number((performance.now() - sitStartMs).toFixed(2)),
      { timeZone: prepared.memoryCtx.timeZone ?? (Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC") },
    );

    const turnBudgets = resolveTurnContextBudgets({ modelPort: deps.modelPort, provider, modelId, requestedContextWindowTokens: body.contextWindowTokens, policy: s2RunConfig.policy });
    const l0 = deps.memoryStore.assembleL0(turnBudgets.memoryWindowTokens, prepared.memoryCtx);
    const l1 = deps.memoryStore.assembleL1(turnBudgets.memoryWindowTokens, prepared.memoryCtx);
    const disclosedCmps = space.spaceKind === "shared"
      ? []
      : collectDisclosedCompartmentIds(
          deps,
          body.disclosedCompartmentIds,
          body.disclosedMemoryIds,
          l0.entries,
          l1.items,
        );
    if (disclosedCmps.length > 0) runBasis.disclosedCompartmentIds = disclosedCmps;
    const externalActiveConstraintsBlock =
      buildTurnExternalActiveConstraints({
        spaceId: space.id,
        nowMs: prepared.memoryCtx.validAtMs ?? now,
        targetRef: prepared.memoryCtx.targetRef ?? null,
        synthesis,
        l0Entries: l0.entries,
        l1Items: l1.items,
        mandates: spaceMandates,
        deliberations: spaceDeliberations,
        activeWork: deps.activeWorkStore?.getActiveWork(space.id, conversationId) ?? null,
        activeBlockers,
        maxTokens: s2RunConfig.policy.compaction.externalConstraintsMaxTokens ?? 500,
      }).text || undefined;

    const allowCrossSpaceTensions =
      space.spaceKind !== "shared" &&
      (prepared.kind !== "bot" || prepared.effectiveDisclosure?.allowCrossSpaceRecall === true);
    const shouldRetrieveTensions =
      allowCrossSpaceTensions && (body.includeTensions ?? body.explicitWeight !== "lightweight");
    const rawTensions = shouldRetrieveTensions
      ? deps.tensionStore.retrieve({
          text: body.prompt,
          excludeSpaceId: space.id,
          callerSpaceId: space.id,
          canonicalizeCrossSpaceScoring: true,
          excludedCompartmentIds: collectExcludedTensionCompartmentIds(deps),
          limit: 3,
        })
      : null;
    const tensionHits = rawTensions
      ? redactCrossSpaceTensionHits({
          hits: rawTensions.hits,
          callerSpaceId: space.id,
          discloseSourceAnchors: false,
        })
      : [];

    const dynamicParts: string[] = [situationSlot.dynamicTurnContext];
    if (prepared.botFraming) dynamicParts.push(prepared.botFraming);
    if (synthesis) {
      dynamicParts.push(buildResumeContext({ synthesis, l0Text: l0.text, l0Entries: l0.entries }).text);
    } else if (l0.text.trim()) {
      dynamicParts.push(`# L0 Memory\n${l0.text}`);
    }
    if (l1.text.trim()) dynamicParts.push(`# L1 Memory Catalog\n${l1.text}`);
    if (turnBudgets.memoryWindowTokens > 4_096) {
      const progressiveIndex = deps.memoryStore.assembleProgressiveIndex(prepared.memoryCtx, {
        timeZone: prepared.memoryCtx.timeZone ?? (Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"),
      });
      if (progressiveIndex.promptMapText.trim()) dynamicParts.push(progressiveIndex.promptMapText);
    }
    if (tensionHits.length > 0) {
      dynamicParts.push(
        "# Cross-Domain Structural Analogies (De-Nouned)\n" +
          tensionHits.map((h) => `- [${h.card.predicate}] ${h.card.deNounedSkeleton} (score=${h.score})`).join("\n"),
      );
    }
    const spaceHandoff = prepareSpaceActivityHandoff({ deps, auth, space, bot: prepared.bot, conversationId, memoryCtx: prepared.memoryCtx, appendTo: dynamicParts });
    const { dynamicContext, segment: attachmentDynamicSegment } = appendTrustedDynamicContextSegment(dynamicParts, parsedAttachments?.dynamicContextBlock);
    const assemblyLatencyMs = Number((performance.now() - turnStartMs).toFixed(2));

    // 5. Resolve model execution (injected faux/live provider or honest local-context-only fallback)
    const canCallModel = harnessRes.isExternal || canCallProviderModel(deps, provider, modelId, apiKey);
    const turnBaseRedactor = auth.isHuman && space.spaceKind !== "shared" ? deps.getRedactorForAuth(auth) : deps.getRedactorForSpace(space.id);
    const turnRedactor = buildTurnRedactor(turnBaseRedactor, apiKey);

    const memoryCitations = l0.entries.map((e) => ({
      id: e.id, title: e.title, scope: e.scope, evidenceQuote: e.evidenceQuote, compartmentId: e.compartmentId,
      ...(e.botId ? { botId: e.botId } : {}),
    }));

    const effectiveLocale = detectPreferredLocale(`${body.prompt}\n${space.name}`, body.locale);

    const buildLocalReply = (): string =>
      buildLocalSpaceContextReply({
        locale: effectiveLocale, spaceName: space.name, spaceCompartmentId: space.compartmentId,
        speakerKind: prepared.kind, bot: prepared.bot, l0Entries: l0.entries,
        activeMandateSummary: situationFrame.activeMandateSummary, synthesisRevision: synthesis?.revision ?? null,
        triggeredFlipsCount: reflection?.triggeredFlips.length ?? 0,
        topTensionSkeleton: tensionHits[0]?.card.deNounedSkeleton ?? null,
      });

    const commitTurnIfBasisValid = (
      mode: "model" | "local_context_only",
      replyText: string,
      deliveredQueuedMessages?: readonly S2DeliveredQueuedMessage[],
      suspendedFiberId?: string | null,
      turnUsage?: { readonly inputTokens?: number; readonly outputTokens?: number } | null,
      effectiveTurnConfig?: typeof s2RunConfig,
      settledModel?: { readonly provider?: string | null; readonly modelId?: string | null },
    ) =>
      commitSpaceRuntimeTurnIfBasisValid({
        deps, auth, actorId, space, runBasis, turnId, conversationId, turnWeight,
        prompt: body.prompt, canCallModel, provider, modelId, prepared, turnRedactor,
        scannerToUse, memoryCitations, mountedToolCount: toolSelection.tools.length,
        estimatedToolSchemaTokens: toolSelection.estimatedTokens, reflection,
        spaceHandoffCommit: () => spaceHandoff.commit(), s2RunConfig, acceptedAttemptId,
        mode, replyText, deliveredQueuedMessages, suspendedFiberId, turnUsage,
        effectiveTurnConfig, settledModel,
      });

    const meta = {
      turnId, spaceId: space.id, conversationId, turnWeight, speaker: prepared.speaker,
      executedHarness: harnessRes.executedHarness, autoAttachedBot: prepared.autoAttached,
      matchedMention: prepared.matchedMention ?? null,
      runBasis: { authorityEpoch: runBasis.authorityEpoch, compartmentGeneration: runBasis.compartmentGeneration },
      staticSystemPrefixSafe: true,
      toolSelection: {
        weight: toolSelection.weight, mountedToolNames: toolSelection.tools.map((t) => t.name),
        estimatedTokens: toolSelection.estimatedTokens, droppedToolNames,
      },
      situationFrame, synthesisRevision: synthesis?.revision ?? null, memoryCitations,
      l1Count: l1.items.length, tensionHits, attachments: parsedAttachments?.attachments ?? [],
      reflection: reflection
        ? {
            llmCalls: reflection.llmCalls, triggeredFlips: reflection.triggeredFlips,
            reviewFlaggedDeliberations: reflection.reviewFlaggedDeliberations,
            overdueCount: reflection.overdueCommitments.length, previousEpoch: epochBefore,
            authorityEpoch, budgetExhausted: reflection.budgetExhausted === true,
          }
        : null,
      assemblyLatencyMs,
    };

    if (!canCallModel) {
      const replyText = turnRedactor.redactText(buildLocalReply());
      const committed = commitTurnIfBasisValid("local_context_only", replyText);
      if (!committed.ok) {
        settleAcceptedFailedClean();
        turnRedactor.clear();
        return c.json(committed.stalePayload, 409);
      }
      if (acceptedAttemptId) {
        const settledLocal = deps.store.attempts.settleDetachedAttempt(acceptedAttemptId, { status: "completed" });
        if (settledLocal) publishDetachedRunSettlement(deps, { space, attemptId: acceptedAttemptId });
      }
      const detachedLocalExtras = acceptedAttemptId
        ? {
            runId: candidateRunId, attemptId: acceptedAttemptId, accepted: true, deduplicated: false,
            detached: body.detachOnDisconnect === true, status: "completed" as const,
            runStatus: "completed" as const, streamCursor: deps.store.getLatestCursor(),
          }
        : {};
      const safeLocalReply = committed.safeReply;
      const payload = turnRedactor.redactUnknown({
        ...meta,
        ...detachedLocalExtras,
        mode: "local_context_only" as const,
        modelResult: null,
        replyText: safeLocalReply,
      });
      turnRedactor.clear();
      if (body.stream) {
        const enc = new TextEncoder();
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(enc.encode(formatSseFrame("meta", payload)));
            controller.enqueue(enc.encode(formatSseFrame("text_delta", { delta: safeLocalReply })));
            controller.enqueue(enc.encode(formatSseFrame("done", payload)));
            controller.close();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache" },
        });
      }
      return c.json(payload);
    }

    // Live / injected ModelPort execution
    const staticSystemPrefix = s2RunConfig.promptBundle.systemPreamble || STATIC_SILAN_SYSTEM_PREFIX;
    const effectivePromptTurnCapUsd = hasExplicitTurnSpendCap(prepared.bot?.capPreset.maxSpendUsdPerTurn)
      ? prepared.bot!.capPreset.maxSpendUsdPerTurn
      : (deps.modelPort.getBudgetStatus().perTaskCapUsd ?? undefined);
    const priorHistoryWindow = selectBudgetedPriorTurns({
      deps, space, bot: null, conversationId, contextWindow: turnBudgets.proactiveCompactionContextWindow, hardContextWindow: turnBudgets.hardContextWindow, modelProfile: turnBudgets.modelProfile,
      effectiveWorkingContext: turnBudgets.workingContext, effectiveHardContextWindowKnown: turnBudgets.hardContextWindowKnown, turnCapUsd: effectivePromptTurnCapUsd,
      policy: s2RunConfig.policy, promptBundle: s2RunConfig.promptBundle, staticSystemPrefix, dynamicContext, externalActiveConstraintsBlock, currentUserPrompt: body.prompt, mountedToolSchemaTokens: toolSelection.estimatedTokens,
      usingLegacyToolSet, authorizedTools: usingLegacyToolSet ? [] : effectiveAllTools.map((t) => t.name), initialMountedTools: usingLegacyToolSet ? [] : toolSelection.tools.map((t) => t.name),
    });
    const history = priorHistoryWindow.history;

    const detachOnDisconnect = acceptedAttemptId !== null && body.detachOnDisconnect === true;
    const turnAbort = detachOnDisconnect
      ? { controller: new AbortController(), cleanup: () => {} }
      : createLinkedTurnAbort(c.req.raw.signal);
    const effectCollector = acceptedAttemptId ? new DetachedEffectSummaryCollector() : null;
    let unregisterPreDiscoveredMcp: (() => void) | null = null;
    if (harnessRes.isExternal && !usingLegacyToolSet) {
      const mcpPre = await discoverSpaceMcpS2Tools({
        deps, space, bot: prepared.bot, auth: { ...auth, spaceId: space.id }, runId: candidateRunId,
        conversationId, turnId, policy: s2RunConfig.policy, redactor: turnBaseRedactor, outboundRedactor: deps.redactor,
      });
      if (mcpPre.executableTools.length > 0) {
        unregisterPreDiscoveredMcp = registerPreDiscoveredRunExtraTools(candidateRunId, mcpPre.executableTools);
      }
    }
    let backgroundOwnsRedactor = false;
    let cleanupPending = false;
    const releaseTurnResources = () => {
      unregisterPreDiscoveredMcp?.();
      unregisterPreDiscoveredMcp = null;
      turnRedactor.clear();
      turnAbort.cleanup();
    };
    const formatTurnError = (err: unknown, rawMsg: string) => {
      const errorInfo = turnRedactor.redactUnknown(
        mapModelErrorToPlainInfo(err, {
          provider,
          redactor: turnBaseRedactor,
          locale: effectiveLocale,
        }),
      );
      return {
        error: scrubSecretPatterns(turnRedactor.redactText(rawMsg)),
        degraded: true,
        errorInfo,
        availability: classifyOperationAvailability("cloud_llm_turn", effectiveLocale),
      };
    };

    const checkSpaceBasis = () => {
      const check = validateRunBasis(deps, runBasis);
      if (!check.ok) return { ok: false, status: 409, payload: buildStaleRunBasisPayload(runBasis, check) } as const;
      if (contextSpaceBasis && personalContextSpace) {
        const ctxCheck = validateRunBasis(deps, contextSpaceBasis);
        if (!ctxCheck.ok) return { ok: false, status: 409, payload: buildStaleRunBasisPayload(contextSpaceBasis, ctxCheck) } as const;
      }
      return { ok: true } as const;
    };
    const turnReq = {
      provider: provider!,
      modelId: modelId!,
      spaceId: space.id,
      taskId: body.taskId,
      staticSystemPrefix,
      dynamicContext,
      userText: body.prompt,
      ...(parsedAttachments && parsedAttachments.images.length > 0 ? { images: parsedAttachments.images } : {}),
      history,
      tools: effectiveAllTools,
      explicitWeight: turnWeight,
      thinkingEffort: body.thinkingEffort ?? deps.getRuntimeModelSettings().defaultThinkingEffort,
      maxTokens: body.maxTokens,
      sessionId: conversationId,
      apiKey,
      signal: turnAbort.controller.signal,
    };

    try {
      const turnDeps = usingLegacyToolSet ? deps : withSpaceNodeToolsDeps(deps);
      let bridged!: ReturnType<typeof startStandaloneExecutorTurn>;
      bridged = startStandaloneExecutorTurn({
        deps: turnDeps, auth, executedHarness: harnessRes.executedHarness, explicitHarnessRequested: body.harness !== undefined, turnKind: "space_runtime",
        turnId, space, ...(contextSpace ? { contextSpace } : {}), ...(personalContextSpace ? { personalContextSpace } : {}), bot: prepared.bot, spaceBot: prepared.spaceBot, actorId, conversationId,
        taskId: body.taskId, provider: provider ?? harnessRes.executedHarness, modelId: modelId ?? harnessRes.executedHarness,
        fallbackCandidates: body.fallbackCandidates, sourceCompartmentIds: runBasis.disclosedCompartmentIds,
        staticSystemPrefix: turnReq.staticSystemPrefix, dynamicContext, ...(attachmentDynamicSegment ? { attachmentDynamicSegment } : {}), prompt: body.prompt, history, priorHistoryWindow,
        ...(turnBudgets.s2ContextWindowOverride !== undefined ? { s2ContextWindowOverride: turnBudgets.s2ContextWindowOverride } : {}),
        ...(externalActiveConstraintsBlock ? { externalActiveConstraintsBlock } : {}),
        ...(parsedAttachments && parsedAttachments.images.length > 0 ? { images: parsedAttachments.images } : {}),
        thinkingEffort: turnReq.thinkingEffort, turnWeight, turnProfile: body.profile, toolSelection, effectiveAllTools, usingLegacyToolSet, mutableAllowedToolNames: allowedToolNames,
        maxTokens: body.maxTokens, apiKey, redactor: turnRedactor.executorRedactor,
        scanner: scannerToUse,
        s2RunConfig, memoryCtx: prepared.memoryCtx, abortController: turnAbort.controller,
        validateRunBasis: () => {
          const check = validateRunBasis(deps, runBasis);
          if (!check.ok) return { ok: false, reason: check.reason };
          if (contextSpaceBasis && personalContextSpace) {
            const ctxCheck = validateRunBasis(deps, contextSpaceBasis);
            if (!ctxCheck.ok) return { ok: false, reason: ctxCheck.reason };
            const liveCtx = resolveLivePersonalContextSpace(deps, space, personalContextSpace.id);
            if (!liveCtx.ok) return { ok: false, reason: liveCtx.reason ?? "context_space_inactive" };
          }
          return { ok: true };
        },
        ...(acceptedAttemptId
          ? buildDetachedRuntimeTurnHooks({
              deps, auth, space, runBasis, acceptedAttemptId, candidateRunId, conversationId, turnId,
              turnAbort, effectCollector: effectCollector!, turnRedactor, allowedToolNames, turnReq, effectiveLocale,
              checkSpaceBasis, getBridged: () => bridged,
              onCleanupRequested: () => {
                if (backgroundOwnsRedactor) releaseTurnResources();
                else cleanupPending = true;
              },
              commitTurnIfBasisValid,
            })
          : {}),
      });
      const handle = bridged.handle;
      if (acceptedAttemptId) {
        trackDetachedRunPromise(deps.activeS2RunAborts, handle.result());
      }
      const runMeta = {
        ...meta,
        runId: bridged.runId,
        promptBundleHash: bridged.promptBundleHash,
        policyHash: bridged.policyHash,
        ...(acceptedAttemptId
          ? {
              attemptId: acceptedAttemptId,
              detached: detachOnDisconnect,
              deduplicated: false,
              streamCursor: deps.store.getLatestCursor(),
            }
          : {}),
      };
      const attachS2Meta = () => {
        const sr = bridged.getStepResult();
        const fm = bridged.getFailoverMeta();
        const hasBatchMeta = Boolean(sr?.s2Trace || (sr?.batchIds && sr.batchIds.length > 0) || sr?.suspendedFiberId);
        return {
          executedHarness: fm.executedHarness,
          ...(fm.handoffIds.length > 0 ? { handoffIds: fm.handoffIds } : {}),
          ...(sr?.s2Trace ? { s2Trace: sr.s2Trace } : {}),
          ...(hasBatchMeta ? { batchIds: sr?.batchIds ?? [], suspendedFiberId: sr?.suspendedFiberId ?? null } : {}),
        };
      };

      if (detachOnDisconnect && !body.stream) {
        await bridged.ready;
        const streamCursor = deps.store.getLatestCursor();
        const payload = turnRedactor.redactUnknown({
          accepted: true,
          deduplicated: false,
          detached: true,
          runId: bridged.runId,
          turnId,
          attemptId: acceptedAttemptId,
          conversationId,
          spaceId: space.id,
          status: "running" as const,
          runStatus: "running" as const,
          streamCursor,
        });
        backgroundOwnsRedactor = true;
        if (cleanupPending) releaseTurnResources();
        return c.json(payload, 202);
      }

      if (body.stream) {
        await bridged.ready;
        const safeMeta = turnRedactor.redactUnknown(runMeta);
        if (detachOnDisconnect) {
          backgroundOwnsRedactor = true;
          if (cleanupPending) releaseTurnResources();
        }
        return buildRuntimeTurnSseResponse({
          deps, auth, space, bridged, safeMeta, turnRedactor, allowedToolNames, turnReq, effectiveLocale,
          turnAbort, detachOnDisconnect, acceptedAttemptId, checkSpaceBasis, formatTurnError, attachS2Meta,
          onFinallyCleanup: () => { unregisterPreDiscoveredMcp?.(); unregisterPreDiscoveredMcp = null; turnAbort.cleanup(); },
          commitTurnIfBasisValid,
        });
      }

      const rawResult = await handle.result();
      const liveFinalCfg = bridged.getEffectiveS2RunConfig();
      const effectiveRunMeta = {
        ...runMeta,
        promptBundleHash: liveFinalCfg.promptBundleHash,
        policyHash: liveFinalCfg.policyHash,
      };
      if (acceptedAttemptId) {
        const safeMeta = turnRedactor.redactUnknown(effectiveRunMeta);
        releaseTurnResources();
        return c.json({ ...safeMeta, ...attachS2Meta(), mode: "model" as const, modelResult: rawResult, replyText: rawResult.text });
      }
      const rawSafeResult = turnRedactor.redactUnknown(rawResult);
      const filteredResult = { ...rawSafeResult, toolCalls: rawSafeResult.toolCalls.filter((tc) => allowedToolNames.has(tc.name)) };
      const srFinal = bridged.getStepResult();
      const finalProv = srFinal?.provider || turnReq.provider;
      const finalMod = srFinal?.modelId || turnReq.modelId;
      const finalContApiKey =
        filteredResult.text.trim().length === 0 &&
        Boolean(finalProv) &&
        finalProv.toLowerCase() !== (turnReq.provider ?? "").toLowerCase()
          ? await resolveProviderApiKey(deps, finalProv, space.id, auth)
          : turnReq.apiKey;
      const ensured = await ensureNonEmptySingleTurnResult({
        primaryResult: filteredResult,
        modelPort: deps.modelPort,
        baseReq: {
          ...turnReq,
          provider: finalProv,
          modelId: finalMod,
          staticSystemPrefix: liveFinalCfg.promptBundle.systemPreamble || turnReq.staticSystemPrefix,
          apiKey: finalContApiKey,
        },
        turnRedactor,
        outboundRedactor: deps.redactor,
        locale: effectiveLocale,
        noToolContinuationTemplate: liveFinalCfg.promptBundle.templates.noToolContinuation,
        checkBasis: checkSpaceBasis,
        signal: turnAbort.controller.signal,
      });
      if (!ensured.ok) {
        releaseTurnResources();
        return c.json(ensured.payload, ensured.status as 409);
      }
      const safeResult = ensured.result;
      const safeMeta = turnRedactor.redactUnknown(effectiveRunMeta);
      const committed = commitTurnIfBasisValid(
        "model",
        safeResult.text,
        srFinal?.s2DeliveredQueuedMessages,
        srFinal?.suspendedFiberId,
        safeResult.usage,
        liveFinalCfg,
        { provider: srFinal?.provider, modelId: srFinal?.modelId },
      );
      releaseTurnResources();
      if (!committed.ok) return c.json(committed.stalePayload, 409);
      const finalSafeResult =
        committed.safeReply === safeResult.text ? safeResult : { ...safeResult, text: committed.safeReply };
      return c.json({ ...safeMeta, ...attachS2Meta(), mode: "model" as const, modelResult: finalSafeResult, replyText: committed.safeReply });
    } catch (err) {
      settleAcceptedFailedClean();
      unregisterPreDiscoveredMcp?.();
      unregisterPreDiscoveredMcp = null;
      turnAbort.cleanup();
      const basis = checkSpaceBasis();
      if (!basis.ok) {
        turnRedactor.clear();
        return c.json(basis.payload, basis.status);
      }
      const payload = formatTurnError(err, err instanceof Error ? err.message : "ModelTurnFailed");
      turnRedactor.clear();
      if (err instanceof BudgetExceededError) return c.json(payload, 402);
      if (payload.error.includes("ExternalHarnessDisabled")) return c.json(payload, 501);
      if (payload.error.includes("HardSandboxUnavailable")) return c.json(payload, 503);
      if (payload.error.includes("ModelNotFound")) return c.json(payload, 404);
      const status =
        payload.errorInfo.httpStatus && payload.errorInfo.httpStatus >= 400 && payload.errorInfo.httpStatus < 600
          ? (payload.errorInfo.httpStatus as 400 | 401 | 402 | 403 | 404 | 429 | 502 | 503)
          : 502;
      return c.json(payload, status);
    }
    } catch (err) {
      settleAcceptedFailedClean();
      throw err;
    }
  });
}
