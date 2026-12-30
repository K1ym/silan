import crypto from "node:crypto";
import type { Hono } from "hono";
import { z } from "zod";
import {
  buildBotSystemFraming,
  buildSpeakerAttribution,
  detectPreferredLocale,
  type S2DeliveredQueuedMessage,
} from "../../../../packages/cognition/src/index.ts";
import {
  BotHarnessSchema,
  FailoverCandidateSchema,
  hasExplicitTurnSpendCap,
  IdSchema,
  ThinkingEffortSchema,
  TurnWeightSchema,
} from "../../../../packages/contracts/src/index.ts";
import { CompartmentShreddedError } from "../../../../packages/memory/src/index.ts";
import {
  BudgetExceededError,
  classifyOperationAvailability,
  mapModelErrorToPlainInfo,
} from "../../../../packages/ports/src/model/index.ts";
import {
  composeSafeDeliveredTurnUserPrompt,
  resolveConfiguredStandaloneTurnHarness,
  selectStandaloneTurnTools,
  startStandaloneExecutorTurn,
} from "../runtime/executor-turn-bridge.ts";
import { resolveSensitiveWriteFirewall } from "../security/sensitive-write-guard.ts";
import { deriveActorId, isUnrestrictedHuman, parseJsonBody } from "./helpers.ts";
import { isBotCompartmentShredded, isCompartmentShreddedAnywhere } from "../runtime/basis.ts";
import type { DaemonVariables, RouteSafeDaemonDeps } from "../types.ts";
import { buildRuntimeS2RunConfig } from "../s2/space-instructions.ts";
import { selectBudgetedPriorTurns } from "../s2/prior-history.ts";
import { resolveTurnContextBudgets } from "../s2/turn-context-budget.ts";
import {
  collectDisclosedCompartmentIds,
  collectLiveMemoryExclusions,
  createGuardedTurnSseResponse,
  createLinkedTurnAbort,
} from "../runtime/bot-turn.ts";
import { ensureNonEmptySingleTurnResult } from "../runtime/single-turn-fallback.ts";
import {
  buildTurnRedactor,
  canCallProviderModel,
  formatSseFrame,
  resolveProviderApiKey,
  scrubSecretPatterns,
  STATIC_SILAN_SYSTEM_PREFIX,
} from "../runtime/tools.ts";

const BotDirectTurnBodySchema = z
  .object({
    conversationId: IdSchema.optional(),
    prompt: z.string().trim().min(1).max(200_000),
    explicitWeight: TurnWeightSchema.optional(),
    provider: z.string().trim().min(1).max(64).optional(),
    modelId: z.string().trim().min(1).max(128).optional(),
    harness: BotHarnessSchema.optional(),
    fallbackCandidates: z.array(FailoverCandidateSchema).max(4).optional(),
    thinkingEffort: ThinkingEffortSchema.optional(),
    maxTokens: z.number().int().min(16).max(32_000).optional(),
    contextWindowTokens: z.number().int().min(1000).max(10_000_000).optional(),
    includeArchived: z.boolean().default(false),
    stream: z.boolean().default(false),
    locale: z.enum(["zh", "en"]).optional(),
  })
  .strict();

/**
 * Registers Bot Home 1v1 direct chat (`POST /api/bots/:id/turn`) without requiring a Space.
 * Enforces Ring-0 shred/epoch RunBasis validation and split-chunk streaming secret redaction.
 */
export function registerBotDirectTurnRoutes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: RouteSafeDaemonDeps,
): void {
  app.post("/api/bots/:id/turn", async (c) => {
    const auth = c.get("auth");
    if (!isUnrestrictedHuman(auth)) {
      return c.json({ error: "SovereignGateDenied: direct 1v1 bot chat requires unrestricted human authority" }, 403);
    }
    const bot = deps.store.bots.getBot(c.req.param("id"));
    if (!bot) return c.json({ error: "BotNotFound" }, 404);
    if (isBotCompartmentShredded(deps, bot)) {
      return c.json({ error: `CompartmentShredded: bot '${bot.id}' was crypto-shredded` }, 410);
    }
    if (bot.lifecycleState === "archived") {
      return c.json({ error: `BotArchived: wake bot '${bot.id}' before starting a direct turn` }, 409);
    }
    const parsed = await parseJsonBody(c.req.raw, BotDirectTurnBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const body = parsed.data;

    const scanRes = deps.scanner.scan(body.prompt);
    if (!scanRes.clean) {
      deps.store.emitEvent({
        type: "secret.scan_blocked",
        spaceId: null,
        entityId: bot.id,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: { source: "bot.direct_turn", findingCount: scanRes.findings.length },
      });
      return c.json({ error: "SecretPasteBlocked", clean: false, findings: scanRes.findings }, 400);
    }

    const provider = body.provider ?? bot.defaultProvider ?? deps.defaultModel?.provider;
    const modelId = body.modelId ?? bot.defaultModel ?? deps.defaultModel?.modelId;
    const apiKey = provider ? await resolveProviderApiKey(deps, provider, null, auth) : undefined;
    const harnessRes = await resolveConfiguredStandaloneTurnHarness(deps, {
      requestedHarness: body.harness,
      configuredHarness: bot.defaultHarness,
      provider,
      apiKey,
    });
    if (!harnessRes.ok) return c.json({ error: harnessRes.error }, harnessRes.status);

    const capturedEpoch = deps.kernel.getAuthorityEpoch();
    const actorId = deriveActorId(auth);
    const conversationId = body.conversationId ?? `bconv_${crypto.randomUUID()}`;
    const turnId = `bturn_${crypto.randomUUID()}`;
    const s2RunConfig = buildRuntimeS2RunConfig({
      registry: deps.s2AssetRegistry,
      dataDir: deps.dataDir,
      space: null,
      botId: bot.id,
      redactor: deps.redactor,
      scanner: deps.scanner,
    });
    const {
      turnWeight,
      effectiveAllTools,
      toolSelection,
      allowedToolNames,
      usingLegacyToolSet,
    } = selectStandaloneTurnTools({
      executedHarness: harnessRes.executedHarness,
      explicitWeight: body.explicitWeight,
      spaceId: null,
      isHuman: auth.isHuman,
      bot,
      maxLightweightTokens: s2RunConfig.policy.routing.lightweightToolBudgetTokens,
      promptBundle: s2RunConfig.promptBundle,
    });
    const effectiveTools = toolSelection.tools;

    const exclusions = collectLiveMemoryExclusions(deps, { callerMode: "bot" });
    const memoryCtx = {
      actorId,
      spaceId: null,
      conversationId,
      botId: bot.id,
      callerMode: "bot" as const,
      includeAllBots: false,
      allowCrossSpace: false,
      includeArchived: body.includeArchived,
      excludedCompartmentIds: exclusions.excludedCompartmentIds,
      excludedBotIds: exclusions.excludedBotIds,
    };
    const turnBudgets = resolveTurnContextBudgets({
      modelPort: deps.modelPort,
      provider,
      modelId,
      requestedContextWindowTokens: body.contextWindowTokens,
      policy: s2RunConfig.policy,
    });
    const l0 = deps.memoryStore.assembleL0(turnBudgets.memoryWindowTokens, memoryCtx);
    const l1 = deps.memoryStore.assembleL1(turnBudgets.memoryWindowTokens, memoryCtx);
    const assembledCmps = collectDisclosedCompartmentIds(deps, [bot.compartmentId], undefined, l0.entries, l1.items);
    const dynamicParts = [buildBotSystemFraming({ bot })];
    if (l0.text.trim()) dynamicParts.push(`# Bot Private L0 Memory\n${l0.text}`);
    if (l1.text.trim()) dynamicParts.push(`# Bot Private L1 Catalog\n${l1.text}`);
    const dynamicContext = dynamicParts.join("\n\n");

    const canCallModel = harnessRes.isExternal || canCallProviderModel(deps, provider, modelId, apiKey);
    const speaker = buildSpeakerAttribution({ bot, provider, model: modelId, harness: harnessRes.speakerHarness });
    const turnRedactor = buildTurnRedactor(deps.getRedactorForAuth(auth), apiKey);
    const memoryCitations = l0.entries.map((e) => ({
      id: e.id,
      title: e.title,
      scope: e.scope,
      evidenceQuote: e.evidenceQuote,
      compartmentId: e.compartmentId,
      ...(e.botId ? { botId: e.botId } : {}),
    }));

    const checkBotTurnBasis = () => {
      const currentBot = deps.store.bots.getBot(bot.id);
      if (!currentBot || isBotCompartmentShredded(deps, currentBot)) {
        return {
          ok: false as const,
          status: 410 as const,
          payload: { error: "CompartmentShredded", stale: true, reason: "compartment_shredded", compartmentShredded: true },
        };
      }
      for (const cmpId of assembledCmps) {
        if (isCompartmentShreddedAnywhere(deps, cmpId)) {
          return {
            ok: false as const,
            status: 410 as const,
            payload: { error: "CompartmentShredded", stale: true, reason: "compartment_shredded", compartmentShredded: true },
          };
        }
      }
      if (currentBot.lifecycleState === "archived") {
        return {
          ok: false as const,
          status: 409 as const,
          payload: { error: "StaleRunBasis", stale: true, reason: "bot_archived" },
        };
      }
      const currentEpoch = deps.kernel.getAuthorityEpoch();
      if (currentEpoch !== capturedEpoch) {
        return {
          ok: false as const,
          status: 409 as const,
          payload: {
            error: "StaleRunBasis",
            stale: true,
            reason: "authority_epoch_advanced",
            capturedEpoch,
            currentEpoch,
          },
        };
      }
      return { ok: true as const };
    };

    const commitBotTurnIfBasisValid = (
      mode: "model" | "local_context_only",
      replyText: string,
      deliveredQueuedMessages?: readonly S2DeliveredQueuedMessage[],
      winningModel?: { provider?: string; modelId?: string },
    ) => {
      const basis = checkBotTurnBasis();
      if (!basis.ok) return basis;
      const safePrompt = turnRedactor.redactText(body.prompt);
      const recordedUserPrompt = composeSafeDeliveredTurnUserPrompt({
        initialPrompt: safePrompt,
        deliveredMessages: deliveredQueuedMessages,
        expectedActorId: actorId,
        authorizedRedactor: turnRedactor.executorRedactor,
        outboundRedactor: deps.redactor,
        firewall: resolveSensitiveWriteFirewall(deps, auth, null),
        scanner: deps.scanner,
      }).userPrompt;
      const safeReply = turnRedactor.redactText(replyText);
      const safeCitations = turnRedactor.redactUnknown(memoryCitations);
      const effectiveCommitProvider = canCallModel ? (winningModel?.provider ?? provider ?? null) : null;
      const effectiveCommitModelId = canCallModel ? (winningModel?.modelId ?? modelId ?? null) : null;
      try {
        deps.store.bots.recordBotChatTurn({
          id: turnId,
          botId: bot.id,
          compartmentId: bot.compartmentId,
          conversationId,
          turnWeight,
          userPrompt: recordedUserPrompt,
          assistantReply: safeReply,
          provider: effectiveCommitProvider,
          modelId: effectiveCommitModelId,
          harness: speaker.harness,
          speaker,
          mode,
          citations: safeCitations,
        });
      } catch (err) {
        if (err instanceof CompartmentShreddedError) {
          return {
            ok: false as const,
            status: 410 as const,
            payload: { error: err.message, stale: true, reason: "compartment_shredded" },
          };
        }
        throw err;
      }
      deps.store.emitEvent({
        type: "runtime.turn",
        spaceId: null,
        entityId: turnId,
        authorityEpoch: capturedEpoch,
        payload: { turnWeight, mode, directBotId: bot.id, speaker },
      });
      return { ok: true as const };
    };

    const meta = {
      turnId,
      botId: bot.id,
      conversationId,
      turnWeight,
      authorityEpoch: capturedEpoch,
      speaker,
      executedHarness: harnessRes.executedHarness,
      mountedToolNames: effectiveTools.map((t) => t.name),
      memoryCitations,
      l1Count: l1.items.length,
    };

    const effectiveLocale = detectPreferredLocale(`${body.prompt}\n${bot.name}`, body.locale);

    if (!canCallModel) {
      const ownEntries = l0.entries.filter((e) => e.compartmentId === bot.compartmentId);
      const localReply =
        effectiveLocale === "zh"
          ? [
              `当前尚未配置可用的云端模型密钥，已为「${bot.name}」（@${bot.handle}）准备好本地上下文。`,
              ...(ownEntries.length > 0
                ? [`已参考 ${ownEntries.length} 条助手记忆：${ownEntries.map((e) => e.title).join("、")}`]
                : []),
              "本地资料与历史记录仍可离线查看；在设置中配置模型服务或 API Key 后即可开始对话。",
            ].join("\n")
          : [
              `No live model API key is configured yet. Local context for ${bot.name} (@${bot.handle}) is ready.`,
              ...(ownEntries.length > 0
                ? [`Referenced ${ownEntries.length} assistant memory item(s): ${ownEntries.map((e) => e.title).join(", ")}`]
                : []),
              "Local materials and history remain available offline; configure a model provider or API key in Settings to start chatting.",
            ].join("\n");
      const safeReply = turnRedactor.redactText(localReply);
      const committed = commitBotTurnIfBasisValid("local_context_only", safeReply);
      if (!committed.ok) {
        turnRedactor.clear();
        return c.json(committed.payload, committed.status);
      }
      const payload = turnRedactor.redactUnknown({
        ...meta,
        mode: "local_context_only" as const,
        modelResult: null,
        replyText: safeReply,
      });
      turnRedactor.clear();
      if (body.stream) {
        const enc = new TextEncoder();
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(enc.encode(formatSseFrame("meta", payload)));
            controller.enqueue(enc.encode(formatSseFrame("text_delta", { delta: safeReply })));
            controller.enqueue(enc.encode(formatSseFrame("done", payload)));
            controller.close();
          },
        });
        return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream; charset=utf-8" } });
      }
      return c.json(payload);
    }

    const staticSystemPrefix = s2RunConfig.promptBundle.systemPreamble || STATIC_SILAN_SYSTEM_PREFIX;
    const priorHistoryWindow = selectBudgetedPriorTurns({
      deps,
      space: null,
      bot,
      conversationId,
      contextWindow: turnBudgets.proactiveCompactionContextWindow,
      hardContextWindow: turnBudgets.hardContextWindow,
      modelProfile: turnBudgets.modelProfile,
      effectiveWorkingContext: turnBudgets.workingContext,
      effectiveHardContextWindowKnown: turnBudgets.hardContextWindowKnown,
      turnCapUsd: hasExplicitTurnSpendCap(bot.capPreset.maxSpendUsdPerTurn)
        ? bot.capPreset.maxSpendUsdPerTurn
        : (deps.modelPort.getBudgetStatus().perTaskCapUsd ?? undefined),
      policy: s2RunConfig.policy,
      promptBundle: s2RunConfig.promptBundle,
      staticSystemPrefix,
      dynamicContext,
      currentUserPrompt: body.prompt,
      mountedToolSchemaTokens: toolSelection.estimatedTokens,
      usingLegacyToolSet,
      authorizedTools: usingLegacyToolSet ? [] : effectiveAllTools.map((t) => t.name),
      initialMountedTools: usingLegacyToolSet ? [] : toolSelection.tools.map((t) => t.name),
    });
    const history = priorHistoryWindow.history;

    const turnAbort = createLinkedTurnAbort(c.req.raw.signal);
    const formatBotTurnError = (err: unknown, rawMsg: string) => {
      const errorInfo = turnRedactor.redactUnknown(
        mapModelErrorToPlainInfo(err, {
          provider,
          redactor: deps.getRedactorForAuth(auth),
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

    const botTurnReq = {
      provider: provider!,
      modelId: modelId!,
      spaceId: null,
      staticSystemPrefix,
      dynamicContext,
      userText: body.prompt,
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
      const bridged = startStandaloneExecutorTurn({
        deps,
        auth,
        executedHarness: harnessRes.executedHarness,
        explicitHarnessRequested: body.harness !== undefined,
        turnKind: "bot_direct",
        turnId,
        space: null,
        bot,
        actorId,
        conversationId,
        provider: provider ?? harnessRes.executedHarness,
        modelId: modelId ?? harnessRes.executedHarness,
        fallbackCandidates: body.fallbackCandidates,
        sourceCompartmentIds: assembledCmps,
        staticSystemPrefix: botTurnReq.staticSystemPrefix,
        dynamicContext,
        prompt: body.prompt,
        history,
        priorHistoryWindow,
        ...(turnBudgets.s2ContextWindowOverride !== undefined ? { s2ContextWindowOverride: turnBudgets.s2ContextWindowOverride } : {}),
        thinkingEffort: botTurnReq.thinkingEffort,
        turnWeight,
        toolSelection,
        effectiveAllTools,
        usingLegacyToolSet,
        mutableAllowedToolNames: allowedToolNames,
        maxTokens: body.maxTokens,
        apiKey,
        redactor: turnRedactor.executorRedactor,
        scanner: deps.scanner,
        s2RunConfig,
        memoryCtx,
        validateRunBasis: () => {
          const b = checkBotTurnBasis();
          return b.ok ? { ok: true } : { ok: false, reason: String(b.payload.reason ?? "stale") };
        },
        abortController: turnAbort.controller,
      });
      const handle = bridged.handle;
      const runMeta = { ...meta, runId: bridged.runId, promptBundleHash: bridged.promptBundleHash, policyHash: bridged.policyHash };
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
      if (!body.stream) {
        const result = await handle.result();
        const liveBotCfg = bridged.getEffectiveS2RunConfig();
        const srBot = bridged.getStepResult();
        const botContProv = srBot?.provider || botTurnReq.provider;
        const botContMod = srBot?.modelId || botTurnReq.modelId;
        const rawSafeResult = turnRedactor.redactUnknown(result);
        const filteredResult = {
          ...rawSafeResult,
          toolCalls: rawSafeResult.toolCalls.filter((tc) => allowedToolNames.has(tc.name)),
        };
        const botContApiKey =
          filteredResult.text.trim().length === 0 &&
          Boolean(botContProv) &&
          botContProv.toLowerCase() !== (botTurnReq.provider ?? "").toLowerCase()
            ? await resolveProviderApiKey(deps, botContProv, null, auth)
            : botTurnReq.apiKey;
        const ensured = await ensureNonEmptySingleTurnResult({
          primaryResult: filteredResult,
          modelPort: deps.modelPort,
          baseReq: {
            ...botTurnReq,
            provider: botContProv,
            modelId: botContMod,
            staticSystemPrefix: liveBotCfg.promptBundle.systemPreamble || botTurnReq.staticSystemPrefix,
            apiKey: botContApiKey,
          },
          turnRedactor,
          outboundRedactor: deps.redactor,
          locale: effectiveLocale,
          noToolContinuationTemplate: liveBotCfg.promptBundle.templates.noToolContinuation,
          checkBasis: checkBotTurnBasis,
          signal: turnAbort.controller.signal,
        });
        if (!ensured.ok) {
          turnAbort.cleanup();
          turnRedactor.clear();
          return c.json(ensured.payload, ensured.status as 409 | 410);
        }
        const safeResult = ensured.result;
        const committed = commitBotTurnIfBasisValid(
          "model",
          safeResult.text,
          srBot?.s2DeliveredQueuedMessages,
          { provider: srBot?.provider, modelId: srBot?.modelId },
        );
        turnAbort.cleanup();
        if (!committed.ok) {
          turnRedactor.clear();
          return c.json(committed.payload, committed.status);
        }
        const payload = turnRedactor.redactUnknown({
          ...runMeta,
          promptBundleHash: liveBotCfg.promptBundleHash,
          policyHash: liveBotCfg.policyHash,
          ...attachS2Meta(),
          mode: "model" as const,
          modelResult: safeResult,
          replyText: safeResult.text,
        });
        turnRedactor.clear();
        return c.json(payload);
      }
      await bridged.ready;
      const safeMeta = turnRedactor.redactUnknown({ ...runMeta, mode: "model" });
      return createGuardedTurnSseResponse({
        handle,
        safeMeta,
        turnRedactor,
        allowedToolNames,
        subscribeExecutorEvents: bridged.subscribeExecutorEvents,
        checkBasis: checkBotTurnBasis,
        commit: (replyText) => {
          const srSse = bridged.getStepResult();
          return commitBotTurnIfBasisValid("model", replyText, srSse?.s2DeliveredQueuedMessages, {
            provider: srSse?.provider,
            modelId: srSse?.modelId,
          });
        },
        onInvalidate: () => turnAbort.controller.abort(),
        onFinally: () => turnAbort.cleanup(),
        formatError: formatBotTurnError,
        onEmptyResult: async (sr, emit) => {
          const liveBotCfg = bridged.getEffectiveS2RunConfig();
          const srBot = bridged.getStepResult();
          const botContProv = srBot?.provider || botTurnReq.provider;
          const botContMod = srBot?.modelId || botTurnReq.modelId;
          const botContApiKey =
            Boolean(botContProv) && botContProv.toLowerCase() !== (botTurnReq.provider ?? "").toLowerCase()
              ? await resolveProviderApiKey(deps, botContProv, null, auth)
              : botTurnReq.apiKey;
          return await ensureNonEmptySingleTurnResult({
            primaryResult: sr,
            modelPort: deps.modelPort,
            baseReq: {
              ...botTurnReq,
              provider: botContProv,
              modelId: botContMod,
              staticSystemPrefix: liveBotCfg.promptBundle.systemPreamble || botTurnReq.staticSystemPrefix,
              apiKey: botContApiKey,
            },
            turnRedactor,
            outboundRedactor: deps.redactor,
            locale: effectiveLocale,
            noToolContinuationTemplate: liveBotCfg.promptBundle.templates.noToolContinuation,
            checkBasis: checkBotTurnBasis,
            signal: turnAbort.controller.signal,
            emitTextDelta: emit.textDelta,
            emitThinkingDelta: emit.thinkingDelta,
          });
        },
        buildDonePayload: (safeResult) => {
          const liveBotCfg = bridged.getEffectiveS2RunConfig();
          return {
            ...safeMeta,
            promptBundleHash: liveBotCfg.promptBundleHash,
            policyHash: liveBotCfg.policyHash,
            ...attachS2Meta(),
            modelResult: safeResult,
            replyText: safeResult.text,
          };
        },
      });
    } catch (err) {
      turnAbort.cleanup();
      const basis = checkBotTurnBasis();
      if (!basis.ok) {
        turnRedactor.clear();
        return c.json(basis.payload, basis.status);
      }
      const payload = formatBotTurnError(err, err instanceof Error ? err.message : "ModelExecutionFailed");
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
  });
}
