import crypto from "node:crypto";
import type {
  Api,
  AssistantMessage,
  CacheRetention,
  Context,
  Model,
  Models,
  SimpleStreamOptions,
  ThinkingContent,
  ThinkingLevel,
} from "@earendil-works/pi-ai";
import { clampThinkingLevel } from "@earendil-works/pi-ai";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import type {
  ModelGatewayConfig,
  ModelMetadataOverride,
  SpendBudgetConfigInput,
  SpendRecord,
  TurnWeight,
} from "../../../contracts/src/index.ts";
import type { OutputRedactor } from "../../../secrets/src/index.ts";
import {
  applyModelProfileOverridesToPiModel,
  resolveModelProfile,
  type ResolvedContextWindow,
  type ResolvedModelProfile,
} from "./context-window.ts";
import { OpenAiCompatibleGatewayRegistry } from "./model-gateways.ts";
import {
  attachCanonicalBuiltinOpenAiCompatModels,
  synthesizeBuiltinOpenAiCompatModel,
} from "./openai-compatible.ts";
import {
  buildTranscriptPiContext,
  estimateModelTurnInputTokens,
  prepareCacheSafePromptSlots,
  ToolCallReasoningCache,
} from "./model-transcript.ts";
import {
  ModelProfileCalibrator,
  normalizeCalibrationIdentity,
  type CalibrationFeedbackEvent,
  type MeasuredWorkingWindowRecord,
  type ModelCalibrationIdentity,
  type ModelCalibrationSnapshot,
} from "./profile-calibration.ts";
import { BudgetExceededError, estimateConservativeTurnCostUsd, SpendTracker } from "./spend-tracker.ts";
import {
  computeFinalTurnUsageSummary,
  createStreamingChunkRedactor,
  extractAssistantMessageParts,
  linkAbortSignal,
  type NormalizedTurnBounds,
  summarizeModelUsage,
  validateTurnRequestBounds,
} from "./stream-helpers.ts";
import type { ToolSelectionResult } from "./turn-routing.ts";
import { classifyTurnWeight, selectTurnTools } from "./turn-routing.ts";
import {
  buildTerminalAssistantMeta,
  extractRetryAfterMs,
  makeModelTurnFailedError,
  ModelTurnFailedError,
  type ModelPortOptions,
  type ModelProbeResult,
  type ModelProviderRateLimitEvent,
  type ModelStreamEvent,
  type ModelStreamHandle,
  type ModelTranscriptMessage,
  type ModelTurnMessage,
  type ModelTurnRequest,
  type ModelTurnResult,
} from "./types.ts";

export type {
  ModelPortOptions,
  ModelProbeResult,
  ModelProviderRateLimitEvent,
  ModelStreamEvent,
  ModelStreamHandle,
  ModelTranscriptMessage,
  ModelTurnMessage,
  ModelTurnRequest,
  ModelTurnResult,
  ModelTurnUsageSummary,
} from "./types.ts";

/**
 * Neutral multi-provider ModelPort over @earendil-works/pi-ai:
 * unified streaming, thinking effort, context window resolution, cache & USD spend accounting,
 * and 2-tier lazy tool mounting with cache-safe prompt prefix enforcement.
 */
export class ModelPort {
  private modelsInstance: Models | null;
  private readonly gatewayRegistry: OpenAiCompatibleGatewayRegistry;
  private readonly contextWindowOverrides?: Readonly<Record<string, number>>;
  private readonly workingContextWindowOverrides?: Readonly<Record<string, number>>;
  private modelMetadataOverrides: Readonly<Record<string, ModelMetadataOverride>>;
  private readonly spendTracker: SpendTracker;
  private readonly calibrator: ModelProfileCalibrator;
  private readonly redactor?: OutputRedactor;
  private readonly nowMs: () => number;
  private readonly defaultCacheRetention: CacheRetention;
  private readonly hasCustomModels: boolean;
  private readonly rateLimitListeners = new Set<(event: ModelProviderRateLimitEvent) => void>();
  private readonly recentToolCallReasoning = new ToolCallReasoningCache();

  constructor(opts?: ModelPortOptions) {
    this.modelsInstance = opts?.models ?? null;
    this.hasCustomModels = Boolean(opts?.models);
    this.gatewayRegistry = new OpenAiCompatibleGatewayRegistry(opts?.openAiCompatible);
    this.contextWindowOverrides = opts?.contextWindowOverrides;
    this.workingContextWindowOverrides = opts?.workingContextWindowOverrides;
    this.modelMetadataOverrides = opts?.modelMetadataOverrides ? { ...opts.modelMetadataOverrides } : {};
    this.redactor = opts?.redactor;
    this.nowMs = opts?.nowMs ?? (() => Date.now());
    this.defaultCacheRetention = opts?.defaultCacheRetention ?? "short";
    if (
      this.defaultCacheRetention !== "none" &&
      this.defaultCacheRetention !== "short" &&
      this.defaultCacheRetention !== "long"
    ) {
      throw new Error("InvalidCacheRetention: defaultCacheRetention must be 'none', 'short', or 'long'");
    }
    this.spendTracker = new SpendTracker({
      budget: opts?.budget,
      nowMs: this.nowMs,
      onRecord: opts?.onSpendRecord,
      initialRecords: opts?.initialSpendRecords,
      spendStore: opts?.spendStore,
      resolvePricingStatus: (provider, modelId) => this.resolveModelProfile(provider, modelId).pricing.status,
    });
    this.calibrator = opts?.calibrator ?? new ModelProfileCalibrator({ nowMs: this.nowMs });
  }

  private getModels(): Models {
    if (!this.modelsInstance) {
      const built = builtinModels();
      attachCanonicalBuiltinOpenAiCompatModels(built, true);
      this.gatewayRegistry.attachToModels(built, true);
      this.modelsInstance = built;
    } else {
      attachCanonicalBuiltinOpenAiCompatModels(this.modelsInstance, !this.hasCustomModels);
      this.gatewayRegistry.attachToModels(this.modelsInstance, false);
    }
    return this.modelsInstance;
  }

  syncOpenAiCompatibleGateways(configs: readonly ModelGatewayConfig[]): void {
    this.gatewayRegistry.syncCustomGateways(this.getModels(), configs);
  }

  syncModelMetadataOverrides(overrides?: Readonly<Record<string, ModelMetadataOverride>>): void {
    this.modelMetadataOverrides = overrides ? { ...overrides } : {};
  }

  /** Subscribes to real provider HTTP 429 / Retry-After signals observed during model turns. */
  onRateLimit(listener: (event: ModelProviderRateLimitEvent) => void): () => void {
    this.rateLimitListeners.add(listener);
    return () => {
      this.rateLimitListeners.delete(listener);
    };
  }

  private emitRateLimitSignal(provider: string, modelId: string, status: number, retryAfterMs?: number): void {
    if (this.rateLimitListeners.size === 0) return;
    const ev: ModelProviderRateLimitEvent = {
      provider,
      modelId,
      status,
      ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
      atMs: this.nowMs(),
    };
    for (const listener of this.rateLimitListeners) {
      try {
        listener(ev);
      } catch {
        // Observer errors never disrupt model turn handling
      }
    }
  }

  hasRegisteredProvider(providerId: string): boolean {
    const clean = providerId.trim();
    if (!clean) return false;
    const models = this.getModels();
    if (models.getProvider(clean)) return true;
    const lower = clean.toLowerCase();
    return models.getProviders().some((p) => p.id.toLowerCase() === lower);
  }

  listBuiltinProviders(): string[] {
    return this.gatewayRegistry.listBuiltinProviders(this.getModels());
  }

  private lookupOrSynthesizeModel(models: Models, provider: string, modelId: string): Model<Api> | undefined {
    const existing = models.getModel(provider, modelId);
    if (existing) return existing;
    return (
      this.gatewayRegistry.ensureModel(provider, modelId) ??
      synthesizeBuiltinOpenAiCompatModel(models, provider, modelId)
    );
  }

  /**
   * Resolves the exact normalized `(provider, modelId, gatewayOrigin?, apiFormat?)` identity used
   * to isolate calibration and same-task quality evidence (zero secrets).
   */
  getCalibrationIdentity(provider: string | undefined, modelId: string): ModelCalibrationIdentity | null {
    const cleanProvider = provider?.trim() || undefined;
    const gwId = cleanProvider ? this.gatewayRegistry.getGatewayIdentity(cleanProvider) : undefined;
    return normalizeCalibrationIdentity({
      provider: cleanProvider,
      modelId,
      gatewayBaseUrl: gwId?.baseUrl,
      apiFormat: gwId?.apiFormat,
    });
  }

  getCalibrator(): ModelProfileCalibrator {
    return this.calibrator;
  }

  getCalibrationSnapshot(provider: string | undefined, modelId: string): ModelCalibrationSnapshot | undefined {
    const identity = this.getCalibrationIdentity(provider, modelId);
    return identity ? this.calibrator.getSnapshot(identity) : undefined;
  }

  recordCalibrationFeedback(
    provider: string,
    modelId: string,
    event:
      | {
          readonly kind: "hard_overflow" | "silent_overflow";
          readonly observedInputTokens: number;
          readonly knownHardContextWindow?: number;
          readonly nowMs?: number;
        }
      | {
          readonly kind: "proactive_compaction";
          readonly totalTokensBefore: number;
          readonly totalTokensAfter: number;
          readonly achievedHysteresisTarget: boolean;
          readonly triggerThresholdTokens?: number;
          readonly knownHardContextWindow?: number;
          readonly nowMs?: number;
        },
  ): ModelCalibrationSnapshot | null {
    const identity = this.getCalibrationIdentity(provider, modelId);
    if (!identity) return null;
    const baseProfile = this.resolveModelProfile(provider, modelId);
    const knownHardContextWindow =
      event.knownHardContextWindow ?? (baseProfile.contextWindowKnown ? baseProfile.contextWindow : undefined);
    return this.calibrator.recordFeedback({
      ...event,
      identity,
      ...(knownHardContextWindow !== undefined ? { knownHardContextWindow } : {}),
    } as CalibrationFeedbackEvent);
  }

  registerMeasuredWorkingWindow(record: MeasuredWorkingWindowRecord): string {
    return this.calibrator.registerMeasuredWorkingWindow(record);
  }

  /**
   * Resolves exact `(provider, modelId)` hard context window, max output tokens,
   * effective working context window (explicit config / same-task measured / pricing tier / calibrated / conservative),
   * and pricing (known/free vs unknown — never steals another provider's metadata).
   */
  resolveModelProfile(provider: string | undefined, modelId: string): ResolvedModelProfile {
    const models = this.getModels();
    const cleanProvider = provider?.trim() || undefined;
    const isCustomGatewayProvider = cleanProvider ? this.gatewayRegistry.hasProvider(cleanProvider) : false;
    const gatewayMetadata =
      cleanProvider && isCustomGatewayProvider
        ? this.gatewayRegistry.getModelMetadata(cleanProvider, modelId)
        : undefined;
    const calibrationIdentity = this.getCalibrationIdentity(cleanProvider, modelId);
    return resolveModelProfile({
      provider: cleanProvider,
      modelId,
      overrides: this.contextWindowOverrides,
      workingContextOverrides: this.workingContextWindowOverrides,
      modelOverrides: this.modelMetadataOverrides,
      gatewayMetadata,
      isCustomGatewayProvider,
      models,
      calibrationIdentity,
      calibrator: this.calibrator,
    });
  }

  resolveContextWindow(provider: string | undefined, modelId: string): ResolvedContextWindow {
    return this.resolveModelProfile(provider, modelId);
  }

  /** Lists exact resolved profiles (zero secrets) for registered models, optionally filtered by exact provider. */
  listRegisteredModelProfiles(opts?: { readonly provider?: string }): ResolvedModelProfile[] {
    const models = this.getModels();
    const filterProvider = opts?.provider?.trim();
    const providers = filterProvider
      ? (() => {
          const exact = models.getProvider(filterProvider);
          return exact ? [exact] : [];
        })()
      : models.getProviders();
    const out: ResolvedModelProfile[] = [];
    for (const p of providers) {
      for (const m of p.getModels()) {
        out.push(this.resolveModelProfile(p.id, m.id));
      }
    }
    return out;
  }

  setBudget(budget: SpendBudgetConfigInput): void {
    this.spendTracker.setBudget(budget);
  }

  getBudgetStatus() {
    return this.spendTracker.getBudgetStatus();
  }

  getSpendRecords(): readonly SpendRecord[] {
    return this.spendTracker.getRecords();
  }

  private sanitizeError(err: unknown): string {
    const raw = err instanceof Error ? err.message : String(err);
    return this.redactor ? this.redactor.redactText(raw) : raw;
  }

  streamTurn(req: ModelTurnRequest): ModelStreamHandle {
    // 1. Enforce cache-safe system prefix (supports both flat staticSystemPrefix and named staticSystemSections)
    const promptSlots = prepareCacheSafePromptSlots(req);

    // 2. Classify turn weight & apply 2-tier lazy tool mounting (single-turn ModelPort has no dynamic tool activation)
    const hasAttachments = (req.images?.length ?? 0) > 0;
    const turnWeight = classifyTurnWeight({
      text: req.userText,
      hasAttachments,
      explicitWeight: req.explicitWeight,
      canActivateTools: false,
    });
    const toolSelection = selectTurnTools(req.tools ?? [], turnWeight, {
      maxLightweightTokens: req.maxLightweightToolTokens,
    });

    // 3. Validate & normalize request bounds and resolve model from pi-ai Models collection
    const bounds = validateTurnRequestBounds(req, this.defaultCacheRetention);
    const models = this.getModels();
    const foundModel = this.lookupOrSynthesizeModel(models, bounds.provider, bounds.modelId);
    if (!foundModel) {
      throw new Error(`ModelNotFound: provider=${bounds.provider} modelId=${bounds.modelId}`);
    }
    const modelProfile = this.resolveModelProfile(bounds.provider, bounds.modelId);
    const model = applyModelProfileOverridesToPiModel(foundModel, modelProfile);
    const contextWindow: ResolvedContextWindow = modelProfile;
    const clampedMaxTokens =
      req.maxTokens !== undefined && Number.isFinite(model.maxTokens) && model.maxTokens > 0
        ? Math.min(req.maxTokens, Math.floor(model.maxTokens))
        : req.maxTokens;
    const effectiveReq = clampedMaxTokens !== req.maxTokens ? { ...req, maxTokens: clampedMaxTokens } : req;
    const reasoningScopeKey = bounds.runId ?? req.sessionId ?? bounds.taskId ?? "";
    const effectiveHistory = this.recentToolCallReasoning.rehydrateHistory(
      req.history,
      bounds.provider,
      bounds.modelId,
      model.api,
      reasoningScopeKey,
    );

    // 4. Compute effective thinking level, build transcript context, & reserve conservative spend pre-flight
    let effectiveReasoning: ThinkingLevel | undefined;
    if (req.thinkingEffort && req.thinkingEffort !== "off" && model.reasoning) {
      const clamped = clampThinkingLevel(model, req.thinkingEffort);
      if (clamped !== "off") {
        effectiveReasoning = clamped;
      }
    }

    const piContext = buildTranscriptPiContext({
      model,
      promptSlots,
      userText: req.userText,
      images: req.images,
      history: effectiveHistory,
      toolSelection,
      nowMs: this.nowMs(),
    });
    const rawEstInputTokens = estimateModelTurnInputTokens({
      piContext,
      promptSlots,
      userText: req.userText,
      imagesCount: req.images?.length ?? 0,
      history: effectiveHistory,
      toolSelection,
    });
    const estInputTokens = this.calibrator.scaleEstimatedTokens(
      modelProfile.calibrationIdentity,
      rawEstInputTokens,
    );
    const conservativeCost = estimateConservativeTurnCostUsd({
      model,
      estimatedInputTokens: estInputTokens,
      maxOutputTokens: clampedMaxTokens,
      reasoning: effectiveReasoning,
      cacheRetention: bounds.cacheRetention,
    });
    // Caller-supplied estimatedMinCostUsd can raise the floor reservation, never weaken conservativeCost.
    const reserveUsd = Math.max(conservativeCost, req.estimatedMinCostUsd ?? 0);
    const releaseReservation = this.spendTracker.reserve({
      taskId: bounds.taskId,
      estimatedCostUsd: reserveUsd,
      pricingStatus: modelProfile.pricing.status,
      provider: bounds.provider,
      modelId: bounds.modelId,
      explicitMaxCostUsd: req.maxCostUsd,
    });

    try {
      return this.dispatchStreamTurn(effectiveReq, {
        models,
        model,
        bounds,
        contextWindow,
        calibrationIdentity: modelProfile.calibrationIdentity,
        piContext,
        turnWeight,
        toolSelection,
        rawEstInputTokens,
        estInputTokens,
        effectiveReasoning,
        reasoningScopeKey,
        releaseReservation,
      });
    } catch (err) {
      releaseReservation();
      throw err;
    }
  }

  private dispatchStreamTurn(
    req: ModelTurnRequest,
    prepared: {
      models: Models;
      model: Model<Api>;
      bounds: NormalizedTurnBounds;
      contextWindow: ResolvedContextWindow;
      calibrationIdentity?: ModelCalibrationIdentity;
      piContext: Context;
      turnWeight: TurnWeight;
      toolSelection: ToolSelectionResult;
      rawEstInputTokens: number;
      estInputTokens: number;
      effectiveReasoning?: ThinkingLevel;
      reasoningScopeKey: string;
      releaseReservation: () => void;
    },
  ): ModelStreamHandle {
    const {
      models,
      model,
      bounds,
      contextWindow,
      calibrationIdentity,
      piContext,
      turnWeight,
      toolSelection,
      rawEstInputTokens,
      estInputTokens,
      effectiveReasoning,
      reasoningScopeKey,
      releaseReservation,
    } = prepared;

    const linkedAbort = linkAbortSignal(req.signal);
    let lastHttpErrorResponse: { status: number; headers: Record<string, string> } | null = null;
    let emittedRateLimitForTurn = false;
    const streamOptions: SimpleStreamOptions = {
      temperature: req.temperature,
      maxTokens: req.maxTokens,
      cacheRetention: bounds.cacheRetention,
      sessionId: req.sessionId,
      apiKey: req.apiKey,
      signal: linkedAbort.controller.signal,
      onResponse: (resp) => {
        if (resp.status >= 400) {
          lastHttpErrorResponse = { status: resp.status, headers: resp.headers };
          if (resp.status === 429) {
            emittedRateLimitForTurn = true;
            this.emitRateLimitSignal(
              bounds.provider,
              bounds.modelId,
              resp.status,
              extractRetryAfterMs({ headers: resp.headers }),
            );
          }
        } else {
          lastHttpErrorResponse = null;
        }
      },
    };
    if (effectiveReasoning) {
      streamOptions.reasoning = effectiveReasoning;
    }

    let reservationReleased = false;
    let spendSettledCleanly = false;
    const releaseOnce = (forceRelease = false) => {
      linkedAbort.cleanup();
      if (reservationReleased) return;
      // Fail closed: if spend recording threw after a dispatched provider call, keep the reservation held
      // so billed spend can never reset to $0.
      if (!forceRelease && !spendSettledCleanly) return;
      reservationReleased = true;
      releaseReservation();
    };

    const startMs = this.nowMs();
    let piStream: ReturnType<Models["streamSimple"]>;
    try {
      req.onBeforeProviderDispatch?.();
      piStream = models.streamSimple(model, piContext, streamOptions);
    } catch (err) {
      releaseOnce(true);
      throw err;
    }

    let resolveResult!: (value: ModelTurnResult) => void;
    let rejectResult!: (reason: unknown) => void;
    const resultPromise = new Promise<ModelTurnResult>((res, rej) => {
      resolveResult = res;
      rejectResult = rej;
    });
    // Prevent unhandled rejection if caller only consumes events iterable.
    resultPromise.catch(() => {});

    const self = this;
    let sawProviderActivity = false;
    let emittedOutputChars = 0;
    let spendRecordPromise: Promise<SpendRecord> | null = null;

    const recordTurnSpendOnce = (
      msg: AssistantMessage | undefined,
      allowActivityFallback: boolean,
    ): Promise<SpendRecord> => {
      if (spendRecordPromise) return spendRecordPromise;
      spendRecordPromise = (async () => {
        const usageSummary = computeFinalTurnUsageSummary({
          model,
          msg,
          allowActivityFallback,
          sawProviderActivity,
          emittedOutputChars,
          estInputTokens,
          pricing: contextWindow.pricing,
        });
        const recorded = await self.spendTracker.recordSpend({
          id: `sp_${crypto.randomUUID()}`,
          spaceId: bounds.spaceId,
          taskId: bounds.taskId,
          ...(bounds.runId !== undefined ? { runId: bounds.runId } : {}),
          ...(bounds.turnId !== undefined ? { turnId: bounds.turnId } : {}),
          usageOrigin: usageSummary.usageOrigin,
          ...(contextWindow.pricing?.status ? { pricingStatus: contextWindow.pricing.status } : {}),
          provider: bounds.provider,
          model: bounds.modelId,
          inputTokens: usageSummary.inputTokens,
          outputTokens: usageSummary.outputTokens,
          cacheReadTokens: usageSummary.cacheReadTokens,
          cacheWriteTokens: usageSummary.cacheWriteTokens,
          costUsd: usageSummary.costUsd,
          cachedRatio: usageSummary.cachedRatio,
          turnWeight,
          recordedAtMs: Math.max(0, Math.floor(self.nowMs())),
        });
        if (calibrationIdentity) {
          const reportedPromptTokens =
            usageSummary.inputTokens + usageSummary.cacheReadTokens + usageSummary.cacheWriteTokens;
          const observedOverflow =
            msg?.stopReason === "error" &&
            /context_length_exceeded|prompt (?:is )?too long|context window exceeded/i.test(
              msg.errorMessage ?? "",
            );
          self.calibrator.recordTrustedUsage({
            identity: calibrationIdentity,
            usageOrigin: usageSummary.usageOrigin,
            estimatedInputTokens: rawEstInputTokens,
            reportedInputTokens: reportedPromptTokens,
            latencyMs: Math.max(0, self.nowMs() - startMs),
            overflowed: observedOverflow,
            nowMs: self.nowMs(),
          });
        }
        spendSettledCleanly = true;
        try { req.onSpendSettled?.(recorded); } catch { /* observer error never blocks spend settlement */ }
        return recorded;
      })();
      spendRecordPromise.catch(() => {});
      return spendRecordPromise;
    };

    // Background settlement ensures unconsumed, cancelled, or rejected handles still record billed/unavailable
    // usage before releasing the in-flight reservation (reservation stays held if recordSpend throws).
    void piStream.result().then(
      async (msg) => {
        const isFailure = msg.stopReason === "error" || msg.stopReason === "aborted";
        try {
          await recordTurnSpendOnce(msg, isFailure);
        } catch {
          // Active consumers surface persistence failures via finalizeAssistantMessage/generateEvents.
        } finally {
          releaseOnce();
        }
      },
      async () => {
        try {
          await recordTurnSpendOnce(undefined, true);
        } catch {
          // Active consumers surface persistence failures via generateEvents; reservation stays held fail-closed.
        } finally {
          releaseOnce();
        }
      },
    );

    async function* generateEvents(): AsyncGenerator<ModelStreamEvent> {
      const textStream = createStreamingChunkRedactor(self.redactor);
      const thinkingStream = createStreamingChunkRedactor(self.redactor);
      let settled = false;
      try {
        for await (const ev of piStream) {
          if (ev.type === "start") {
            sawProviderActivity = true;
          } else if (ev.type === "text_delta") {
            sawProviderActivity = true;
            emittedOutputChars += ev.delta.length;
            const safe = textStream.push(ev.delta);
            if (safe) yield { type: "text_delta", delta: safe };
          } else if (ev.type === "thinking_delta") {
            sawProviderActivity = true;
            emittedOutputChars += ev.delta.length;
            const safe = thinkingStream.push(ev.delta);
            if (safe) yield { type: "thinking_delta", delta: safe };
          } else if (ev.type === "toolcall_start" || ev.type === "toolcall_delta") {
            sawProviderActivity = true;
            if (ev.type === "toolcall_delta") emittedOutputChars += ev.delta.length;
          } else if (ev.type === "toolcall_end") {
            sawProviderActivity = true;
            const safeCall = self.redactor ? self.redactor.redactUnknown(ev.toolCall) : ev.toolCall;
            yield { type: "tool_call", toolCall: safeCall };
          } else if (ev.type === "done") {
            const tailThinking = thinkingStream.flush();
            if (tailThinking) yield { type: "thinking_delta", delta: tailThinking };
            const tailText = textStream.flush();
            if (tailText) yield { type: "text_delta", delta: tailText };
            const turnResult = await finalizeAssistantMessage(ev.message);
            settled = true;
            resolveResult(turnResult);
            yield { type: "done", result: turnResult };
            return;
          } else if (ev.type === "error") {
            settled = true;
            let spendErr: unknown = null;
            await recordTurnSpendOnce(ev.error, true).catch((e) => { spendErr = e; });
            releaseOnce();
            const msg = self.sanitizeError(spendErr ?? ev.error.errorMessage ?? `ModelError:${ev.reason}`);
            const retrySource =
              lastHttpErrorResponse && extractRetryAfterMs(lastHttpErrorResponse) !== undefined
                ? lastHttpErrorResponse
                : ev.error.errorMessage;
            const failedErr = makeModelTurnFailedError({
              message: msg,
              msg: ev.error,
              provider: bounds.provider,
              modelId: bounds.modelId,
              stopReason: ev.error.stopReason,
              rawRetrySource: retrySource,
              status: lastHttpErrorResponse?.status,
              isSpendError: Boolean(spendErr),
            });
            if (!spendErr && !emittedRateLimitForTurn && (failedErr.status === 429 || /\b429\b|too many requests|rate[\s_-]?limit/i.test(msg))) {
              emittedRateLimitForTurn = true;
              self.emitRateLimitSignal(bounds.provider, bounds.modelId, 429, failedErr.retryAfterMs);
            }
            rejectResult(failedErr);
            yield { type: "error", errorMessage: msg };
            return;
          }
        }
        const tailThinking = thinkingStream.flush();
        if (tailThinking) yield { type: "thinking_delta", delta: tailThinking };
        const tailText = textStream.flush();
        if (tailText) yield { type: "text_delta", delta: tailText };
        const finalMsg = await piStream.result();
        if (finalMsg.stopReason === "error" || finalMsg.stopReason === "aborted") {
          settled = true;
          let spendErr: unknown = null;
          await recordTurnSpendOnce(finalMsg, true).catch((e) => { spendErr = e; });
          releaseOnce();
          const msg = self.sanitizeError(spendErr ?? finalMsg.errorMessage ?? `ModelError:${finalMsg.stopReason}`);
          const retrySource =
            lastHttpErrorResponse && extractRetryAfterMs(lastHttpErrorResponse) !== undefined
              ? lastHttpErrorResponse
              : finalMsg.errorMessage;
          const failedErr = makeModelTurnFailedError({
            message: msg,
            msg: finalMsg,
            provider: bounds.provider,
            modelId: bounds.modelId,
            stopReason: finalMsg.stopReason,
            rawRetrySource: retrySource,
            status: lastHttpErrorResponse?.status,
            isSpendError: Boolean(spendErr),
          });
          if (!spendErr && !emittedRateLimitForTurn && (failedErr.status === 429 || /\b429\b|too many requests|rate[\s_-]?limit/i.test(msg))) {
            emittedRateLimitForTurn = true;
            self.emitRateLimitSignal(bounds.provider, bounds.modelId, 429, failedErr.retryAfterMs);
          }
          rejectResult(failedErr);
          yield { type: "error", errorMessage: msg };
          return;
        }
        const turnResult = await finalizeAssistantMessage(finalMsg);
        settled = true;
        resolveResult(turnResult);
        yield { type: "done", result: turnResult };
      } catch (err) {
        settled = true;
        const wasAborted = linkedAbort.controller.signal.aborted || Boolean(req.signal?.aborted);
        if (!linkedAbort.controller.signal.aborted) {
          linkedAbort.controller.abort(err instanceof Error ? err : new Error(String(err)));
        }
        let settledMsg: AssistantMessage | null = null;
        let spendErr: unknown = null;
        try {
          settledMsg = await piStream.result();
        } catch {
          // Stream rejected without producing an AssistantMessage; settle spend as estimated/unavailable below.
        }
        try {
          await recordTurnSpendOnce(settledMsg ?? undefined, true);
        } catch (e) {
          spendErr = e;
        }
        releaseOnce();
        const effectiveErr = spendErr ?? err;
        const msg = self.sanitizeError(effectiveErr);
        if (!spendErr && (err instanceof BudgetExceededError || err instanceof ModelTurnFailedError)) {
          if (err instanceof ModelTurnFailedError && !emittedRateLimitForTurn && (err.status === 429 || /\b429\b|too many requests|rate[\s_-]?limit/i.test(msg))) {
            emittedRateLimitForTurn = true;
            self.emitRateLimitSignal(bounds.provider, bounds.modelId, 429, err.retryAfterMs);
          }
          rejectResult(err);
        } else {
          const retrySource = spendErr
            ? undefined
            : lastHttpErrorResponse && extractRetryAfterMs(lastHttpErrorResponse) !== undefined
              ? lastHttpErrorResponse
              : err;
          const failedErr = makeModelTurnFailedError({
            message: msg,
            msg: settledMsg,
            provider: bounds.provider,
            modelId: bounds.modelId,
            stopReason: wasAborted ? "aborted" : (settledMsg?.stopReason ?? "error"),
            rawRetrySource: retrySource,
            status: lastHttpErrorResponse?.status,
            isSpendError: Boolean(spendErr),
            cause: effectiveErr,
          });
          if (!spendErr && !emittedRateLimitForTurn && (failedErr.status === 429 || /\b429\b|too many requests|rate[\s_-]?limit/i.test(msg))) {
            emittedRateLimitForTurn = true;
            self.emitRateLimitSignal(bounds.provider, bounds.modelId, 429, failedErr.retryAfterMs);
          }
          rejectResult(failedErr);
        }
        yield { type: "error", errorMessage: msg };
      } finally {
        if (!settled) {
          settled = true;
          if (!linkedAbort.controller.signal.aborted) {
            linkedAbort.controller.abort(new Error("StreamAbandonedByCaller"));
          }
          // Keep reservation held until piStream actually settles and its usage is recorded!
          let settledMsg: AssistantMessage | undefined;
          try {
            settledMsg = await piStream.result();
          } catch {
            // Stream rejected on early caller exit; settle spend as estimated/unavailable below.
          }
          try {
            await recordTurnSpendOnce(settledMsg, true);
          } catch {
            // Best-effort settlement on early caller exit; reservation stays held fail-closed if recordSpend threw.
          }
          rejectResult(new Error("StreamAbandonedByCaller"));
        }
        releaseOnce();
      }
    }

    async function finalizeAssistantMessage(msg: AssistantMessage): Promise<ModelTurnResult> {
      const endMs = self.nowMs();
      const parts = extractAssistantMessageParts(msg);
      const spendRecord = await recordTurnSpendOnce(msg, false);
      releaseOnce();
      if (!spendRecord) {
        throw new Error("SpendRecordUnavailable: completed turn failed to record spend");
      }
      const baseUsage = summarizeModelUsage(model, msg.usage, { pricing: contextWindow.pricing });
      const usageSummary = {
        ...baseUsage,
        ...(spendRecord.usageOrigin ? { usageOrigin: spendRecord.usageOrigin } : {}),
      };
      const safeText = self.redactor ? self.redactor.redactText(parts.text) : parts.text;
      const safeThinking = self.redactor ? self.redactor.redactText(parts.thinking) : parts.thinking;
      const safeToolCalls = self.redactor
        ? parts.toolCalls.map((tc) => self.redactor!.redactUnknown(tc))
        : parts.toolCalls;
      const thinkingBlocks = msg.content.filter((b): b is ThinkingContent => b.type === "thinking");
      const rawSig = thinkingBlocks.find(
        (b) => typeof b.thinkingSignature === "string" && b.thinkingSignature.length > 0,
      )?.thinkingSignature;
      const safeSig =
        rawSig && (!self.redactor || self.redactor.redactText(rawSig) === rawSig) ? rawSig : undefined;
      if (thinkingBlocks.length > 0 && safeToolCalls.length > 0) {
        self.recentToolCallReasoning.remember(
          reasoningScopeKey,
          bounds.provider,
          bounds.modelId,
          safeToolCalls.map((tc) => tc.id),
          { api: model.api, thinking: safeThinking, ...(safeSig ? { thinkingSignature: safeSig } : {}) },
        );
      }

      return {
        provider: bounds.provider,
        modelId: bounds.modelId,
        text: safeText,
        thinking: safeThinking,
        ...(safeSig ? { thinkingSignature: safeSig } : {}),
        toolCalls: safeToolCalls,
        stopReason: msg.stopReason,
        terminalAssistantMeta: buildTerminalAssistantMeta({ msg, provider: bounds.provider, modelId: bounds.modelId }),
        turnWeight,
        mountedToolNames: toolSelection.tools.map((t) => t.name),
        estimatedToolSchemaTokens: toolSelection.estimatedTokens,
        contextWindow,
        usage: usageSummary,
        spendRecord,
        latencyMs: Math.max(0, endMs - startMs),
      };
    }

    let consumed = false;
    const events: AsyncIterable<ModelStreamEvent> = {
      [Symbol.asyncIterator]() {
        if (consumed) {
          throw new Error("ModelStreamAlreadyConsumed: events iterable may only be consumed once");
        }
        consumed = true;
        return generateEvents();
      },
    };

    return {
      turnWeight,
      toolSelection,
      contextWindow,
      events,
      async result(): Promise<ModelTurnResult> {
        if (!consumed) {
          for await (const _ of events) {
            // Drain stream to completion
          }
        }
        return resultPromise;
      },
    };
  }

  async completeTurn(req: ModelTurnRequest): Promise<ModelTurnResult> {
    return this.streamTurn(req).result();
  }

  /**
   * Live/transport connectivity probe for verifying real provider credentials or mock transports.
   * Never leaks the supplied API key in its return value or error message.
   */
  async probeModel(params: {
    provider: string;
    modelId: string;
    apiKey?: string;
    timeoutMs?: number;
    prompt?: string;
  }): Promise<ModelProbeResult> {
    const startMs = this.nowMs();
    const contextWindow = this.resolveContextWindow(params.provider, params.modelId);
    const controller = new AbortController();
    const timer =
      params.timeoutMs && params.timeoutMs > 0
        ? setTimeout(() => controller.abort(new Error("ProbeTimeout")), params.timeoutMs)
        : null;

    try {
      const turn = await this.completeTurn({
        provider: params.provider,
        modelId: params.modelId,
        staticSystemPrefix: "You are a connectivity probe. Reply tersely.",
        userText: params.prompt ?? "Reply with OK.",
        explicitWeight: "lightweight",
        thinkingEffort: "off",
        apiKey: params.apiKey,
        signal: controller.signal,
      });
      return {
        ok: true,
        provider: params.provider,
        modelId: params.modelId,
        contextWindow,
        latencyMs: Math.max(0, this.nowMs() - startMs),
        text: turn.text,
        usage: turn.usage,
      };
    } catch (err) {
      let message = this.sanitizeError(err);
      if (params.apiKey && params.apiKey.length >= 4 && message.includes(params.apiKey)) {
        message = message.split(params.apiKey).join("[REDACTED:probe_api_key]");
      }
      return {
        ok: false,
        provider: params.provider,
        modelId: params.modelId,
        contextWindow,
        latencyMs: Math.max(0, this.nowMs() - startMs),
        error: message,
      };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}

export function createModelPort(opts?: ModelPortOptions): ModelPort {
  return new ModelPort(opts);
}
