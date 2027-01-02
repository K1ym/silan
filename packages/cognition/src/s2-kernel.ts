import crypto from "node:crypto";
import {
  branch, createExecContext, emitObservedEvent, handleTighten, invoke, joinTaint, loopBounded, parReduce, pure,
  type ExecContext,
} from "../../vm/src/index.ts";
import {
  S2ExecutionTraceSchema,
  S2_HARD_KERNEL_CEILINGS,
  type S2TaintState,
  type S2ToolCallTrace,
} from "../../contracts/src/index.ts";
import type { S2ToolDescriptor } from "./s2-aci.ts";
import { S2ChunkFolder } from "./s2-folding.ts";
import {
  assertActiveRun, buildTightenedS2Cap, computeS2VmFuel, foldHistoryAtStepBoundary,
  recordToolBatchOutcomes, recordTruncatedToolStep,
  S2ExecutionAbortError, S2_DEFAULT_MAX_TOOL_STEPS, S2_HARD_MAX_TOOL_STEPS,
  type RunS2KernelParams, type RunS2KernelResult, type S2HistoryMessage, type S2LifecycleEvent,
  type S2ModelStepInput, type S2ModelStepResult, type S2ToolCallInput, type SingleToolExecOutcome,
} from "./s2-kernel-helpers.ts";
import {
  buildSkippedToolCallOutcome, createBuiltinS2ToolRegistry, runS2ToolCall,
  type S2MiddlewareContext,
} from "./s2-middleware.ts";
import {
  computePolicyHash, computePromptBundleHash, DEFAULT_S2_PROMPT_BUNDLE, DEFAULT_S2_SOFT_HARNESS_POLICY,
} from "./s2-policy.ts";
import { buildS2SystemPromptSections, diffSystemPromptSections } from "./s2-prompt.ts";
import {
  callModelWithStepRecovery,
  S2CompactionLivelockGuard,
  type S2StepRecoveryCounters,
} from "./s2-recovery.ts";
import { injectQueuedMessages, type S2DeliveredQueuedMessage } from "./s2-steering.ts";
import {
  clampExternalActiveConstraintsBlock,
  DEFAULT_EXTERNAL_CONSTRAINTS_MAX_TOKENS,
  estimateS2MixedTokens,
  type HysteresisCompactionDiagnostics,
} from "./s2-hysteresis.ts";
import {
  deriveApprovedTaintCallKeysFromHistory,
  deriveInitialS2TaintFromHistory,
  foldS2TaintToVmLevel,
  toKernelTaintLabels,
} from "./s2-taint-lattice.ts";
import type {
  S2AssistantThinkingFields,
  S2ReasoningStepResult,
  S2TranscriptMessage,
} from "./types.ts";

export * from "./s2-hysteresis.ts";
export * from "./s2-taint-lattice.ts";
export type {
  S2AssistantThinkingFields,
  S2ReasoningStepResult,
  S2TranscriptMessage,
} from "./types.ts";
export {
  S2ExecutionAbortError, S2_DEFAULT_MAX_TOOL_STEPS, S2_HARD_MAX_TOOL_STEPS,
  type RunS2KernelParams, type RunS2KernelResult, type S2HistoryMessage, type S2LifecycleEvent,
  type S2ModelStepInput, type S2ModelStepResult, type S2ToolCallInput,
};

export interface RunS2ExecutionLoopParams extends RunS2KernelParams {
  /**
   * Optional domain-neutral external active constraints / current-period exceptions / overturn premises
   * tail block (`<= policy.compaction.externalConstraintsMaxTokens ?? 500` tokens).
   * Never placed into `staticSystemPrefix`/`staticSystemSections`, and excluded from L2 compaction slices
   * so it attaches dynamically at the tail of every model step with 100% survival across 3+ compactions.
   */
  readonly externalActiveConstraintsBlock?: string;
}

export interface RunS2ExecutionLoopResult extends RunS2KernelResult {
  readonly compactionDiagnostics?: readonly HysteresisCompactionDiagnostics[];
}

interface LoopState {
  readonly history: S2TranscriptMessage[];
  finalText: string;
  finalThinking: string;
  stopReason: string;
  stepsExecuted: number;
  consecutiveLengthTruncations: number;
  steeringDeliveredCount: number;
  followUpsDeliveredCount: number;
  readonly deliveredQueuedMessages: S2DeliveredQueuedMessage[];
  suspendedFiberId: string | null;
  pendingToolCallId: string | null;
  pendingToolName: string | null;
  s2TaintState: S2TaintState;
  readonly batchIds: string[];
  readonly toolTraces: S2ToolCallTrace[];
}

function extractStepThinkingFields(out: S2ModelStepResult): S2AssistantThinkingFields {
  const ext = out as S2ReasoningStepResult;
  const sig =
    typeof ext.thinkingSignature === "string" && ext.thinkingSignature.length > 0
      ? ext.thinkingSignature
      : undefined;
  const hasThinking = (typeof out.thinking === "string" && out.thinking.length > 0) || sig !== undefined;
  if (!hasThinking) return {};
  return {
    thinking: out.thinking ?? "",
    ...(sig ? { thinkingSignature: sig } : {}),
  };
}

/**
 * Ring-1.5 `S2` pure execution kernel compiled onto frozen Ring-1 `packages/vm` combinators
 * (`handleTighten`, `loopBounded`, `branch`, `parReduce`, `invoke`).
 *
 * Strictly zero `node:fs` / `child_process` / `http` imports (`BOUNDARY-3` Rank 6).
 */
export async function runS2ExecutionLoop(params: RunS2ExecutionLoopParams): Promise<RunS2ExecutionLoopResult> {
  const runId = params.runId ?? `s2run_${crypto.randomBytes(8).toString("hex")}`;
  const now = params.nowMs ?? (() => Date.now());
  const policy = params.policy ?? DEFAULT_S2_SOFT_HARNESS_POLICY;
  const promptBundle = params.promptBundle ?? DEFAULT_S2_PROMPT_BUNDLE;
  const promptBundleHash = params.promptBundleHash ?? computePromptBundleHash(promptBundle);
  const policyHash = params.policyHash ?? computePolicyHash(policy);
  const normalizedExternalConstraints = clampExternalActiveConstraintsBlock(
    params.externalActiveConstraintsBlock,
    policy.compaction.externalConstraintsMaxTokens ?? DEFAULT_EXTERNAL_CONSTRAINTS_MAX_TOKENS,
  );
  const externalConstraintsTokens = normalizedExternalConstraints
    ? estimateS2MixedTokens(normalizedExternalConstraints)
    : 0;

  const maxToolSteps = Math.max(
    0,
    Math.min(S2_HARD_MAX_TOOL_STEPS, Math.floor(params.maxToolSteps ?? policy.loop.maxToolSteps)),
  );
  const maxFollowUpTurns = Math.max(
    0,
    Math.min(S2_HARD_KERNEL_CEILINGS.absoluteMaxFollowUpTurns, Math.floor(policy.loop.maxFollowUpTurns)),
  );
  const maxTotalIterations = maxToolSteps + maxFollowUpTurns + 1;
  const maxConsecutiveTruncations = policy.loop.maxConsecutiveLengthTruncations;

  const toolRegistry = params.toolRegistry ?? createBuiltinS2ToolRegistry();
  const middlewares = params.middlewares ?? [];
  const authorizedTools = toolRegistry.filterForCapabilities({
    spaceId: params.spaceId,
    allowFileWrite: params.allowFileWrite,
    allowedRights: params.allowedRights,
    allowedToolNames: params.authorizedToolNames ?? params.allowedToolNames,
  });
  const authorizedToolMap = new Map<string, S2ToolDescriptor>(authorizedTools.map((t) => [t.name, t]));

  const initialMountFilter = params.initialMountedToolNames ? new Set(params.initialMountedToolNames) : null;
  const mountedTools: S2ToolDescriptor[] = initialMountFilter
    ? authorizedTools.filter((t) => initialMountFilter.has(t.name))
    : [...authorizedTools];
  const mountedToolMap = new Map<string, S2ToolDescriptor>(mountedTools.map((t) => [t.name, t]));

  const getDeferredTools = (): S2ToolDescriptor[] =>
    authorizedTools.filter((t) => !mountedToolMap.has(t.name));

  // Auto-mount `activate_tools` whenever authorized tools are deferred (zero extra tokens when all tools are mounted).
  const activateToolDesc = toolRegistry.get("activate_tools")?.descriptor;
  if (
    activateToolDesc &&
    getDeferredTools().length > 0 &&
    !mountedToolMap.has("activate_tools") &&
    params.allowedRights.includes("ReadPlain")
  ) {
    mountedTools.push(activateToolDesc);
    mountedToolMap.set(activateToolDesc.name, activateToolDesc);
  }

  const initialSystemSections = Object.freeze(
    buildS2SystemPromptSections({
      promptBundle,
      mountedTools,
      deferredTools: getDeferredTools(),
      extraGuidelines: params.extraGuidelines,
      modelInfo: params.modelInfo,
      workspaceSummary: params.workspaceSummary,
      spaceInstructions: params.spaceInstructions,
      extraSections: params.extraSections,
    }),
  );
  const initialToolsSnapshot: readonly S2ToolDescriptor[] = Object.freeze([...mountedTools]);
  let currentSystemSections: Record<string, string> = { ...initialSystemSections };

  const folder = new S2ChunkFolder({
    spaceId: params.spaceId ?? undefined,
    beatId: runId,
    chunkSteps: params.chunkSteps ?? policy.folding.chunkSteps,
    softInlineTokenCeiling: params.softInlineTokenCeiling ?? policy.folding.softInlineTokenCeiling,
    targetTokens: params.targetTokens ?? policy.folding.targetTokens,
  });
  if (params.initialVaultEntries && params.initialVaultEntries.length > 0) {
    folder.hydrateVaultEntries(params.initialVaultEntries);
  }

  const runAbort = new AbortController();
  const rootSignal = params.signal
    ? AbortSignal.any([params.signal, runAbort.signal])
    : runAbort.signal;

  const initialS2Taint = deriveInitialS2TaintFromHistory(params.initialHistory);
  const taintRef: { current: S2TaintState } = { current: initialS2Taint };
  const approvedTaintCallKeys = deriveApprovedTaintCallKeysFromHistory(params.initialHistory);

  const vmFuel = computeS2VmFuel(Math.max(1, maxToolSteps), policy.loop.maxFollowUpTurns);
  const execCtx = createExecContext(params.kernel, params.cap, vmFuel);
  execCtx.pcTaint = foldS2TaintToVmLevel(initialS2Taint);
  const targetResource = params.spaceId ? `space:${params.spaceId}` : `compartment:${params.compartmentId}`;
  const toolRuntimeEnv = {
    backend: params.backend,
    folder,
    mountedToolMap,
    mountedTools,
    authorizedToolMap,
    policyTools: policy.tools,
    taintRef,
    approvedTaintCallKeys,
  };

  const executeSingleTool = (call: S2ToolCallInput, stepIndex: number, callSignal: AbortSignal) =>
    runS2ToolCall({
      call,
      stepIndex,
      callSignal,
      runId,
      spaceId: params.spaceId,
      compartmentId: params.compartmentId,
      targetResource,
      registry: toolRegistry,
      middlewares,
      env: toolRuntimeEnv,
      validateRunBasis: params.validateRunBasis,
      onLifecycleEvent: params.onLifecycleEvent,
      nowMs: now,
    });

  const initialState: LoopState = {
    history: params.initialHistory.map((m) => ({ ...m })),
    finalText: "",
    finalThinking: "",
    stopReason: "stop",
    stepsExecuted: 0,
    consecutiveLengthTruncations: 0,
    steeringDeliveredCount: 0,
    followUpsDeliveredCount: 0,
    deliveredQueuedMessages: [],
    suspendedFiberId: null,
    pendingToolCallId: null,
    pendingToolName: null,
    s2TaintState: initialS2Taint,
    batchIds: [],
    toolTraces: [],
  };
  const livelockGuard = new S2CompactionLivelockGuard(policy.compaction.livelockRepeatThreshold);
  const seenDeliveredMessageIds = new Set<string>();
  const recordDeliveredQueuedMessages = (
    target: S2DeliveredQueuedMessage[],
    msgs: readonly S2DeliveredQueuedMessage[],
  ): void => {
    for (const m of msgs) {
      if (m.id.length > 0) {
        if (seenDeliveredMessageIds.has(m.id)) continue;
        seenDeliveredMessageIds.add(m.id);
      }
      target.push(m);
    }
  };
  const recoveryCounters: S2StepRecoveryCounters = {
    modelCalls: 0,
    retriesExecuted: 0,
    overflowRecoveries: 0,
    l2CompactionsTriggered: 0,
    compactionDiagnostics: [],
  };
  let totalThinkingDurationMs = 0;

  const loopProgram = loopBounded<LoopState>(maxTotalIterations, initialState, (state, iter) => {
    return async (ctx) => {
      assertActiveRun({ signal: rootSignal, validateRunBasis: params.validateRunBasis, ctx });
      params.onLifecycleEvent?.({ type: "step_start", stepIndex: iter });

      const mwCtx: S2MiddlewareContext = {
        runId,
        spaceId: params.spaceId,
        compartmentId: params.compartmentId,
        stepIndex: iter,
        s2TaintState: state.s2TaintState,
        taintLabels: toKernelTaintLabels(state.s2TaintState),
      };
      for (const mw of middlewares) {
        if (mw.prepareNextTurn) {
          await mw.prepareNextTurn({ ctx: mwCtx, history: state.history, mountedTools });
        }
      }

      const reachedToolLimit = state.stepsExecuted >= maxToolSteps;
      const stepTools = reachedToolLimit ? [] : [...mountedTools];
      let stepTaint = joinTaint(ctx.pcTaint, foldS2TaintToVmLevel(state.s2TaintState));
      const stepOutcome = await callModelWithStepRecovery({
        stepIndex: iter,
        reachedToolLimit,
        history: state.history,
        folder,
        policy,
        promptBundle,
        recovery: params.recovery,
        livelockGuard,
        counters: recoveryCounters,
        completedSteps: state.stepsExecuted,
        externalConstraintsTokens,
        signal: rootSignal,
        validateRunBasis: params.validateRunBasis,
        ctx,
        nowMs: now,
        onLifecycleEvent: params.onLifecycleEvent,
        invokeModelStep: async () => {
          const out = await invoke(
            { right: "ReadPlain", target: targetResource, purpose: "s2_model_step", worldScope: "real" },
            async (invCtx) => {
              assertActiveRun({ signal: rootSignal, validateRunBasis: params.validateRunBasis, ctx: invCtx });
              const stepHistory: readonly S2HistoryMessage[] = normalizedExternalConstraints
                ? (() => {
                    const last = state.history[state.history.length - 1];
                    if (last && last.role === "user") {
                      return [
                        ...state.history.slice(0, -1),
                        {
                          ...last,
                          content: last.content
                            ? `${last.content}\n\n${normalizedExternalConstraints}`
                            : normalizedExternalConstraints,
                        },
                      ];
                    }
                    return [
                      ...state.history,
                      {
                        role: "user",
                        content: normalizedExternalConstraints,
                        timestampMs: now(),
                        isCurrentTurn: true,
                      },
                    ];
                  })()
                : state.history;
              let stepInput: S2ModelStepInput & { readonly externalActiveConstraintsBlock?: string } = {
                stepIndex: iter,
                history: stepHistory,
                tools: stepTools,
                initialTools: initialToolsSnapshot,
                systemSections: currentSystemSections,
                initialSystemSections,
                signal: rootSignal,
                ...(normalizedExternalConstraints
                  ? { externalActiveConstraintsBlock: normalizedExternalConstraints }
                  : {}),
              };
              for (const mw of middlewares) {
                if (mw.prepareRequest) {
                  stepInput = await mw.prepareRequest({ ctx: mwCtx, stepInput });
                }
              }
              folder.markAllObserved();
              const callStartMs = now();
              const res = await params.callModel(stepInput);
              const callElapsedMs = Math.max(0, Math.round(now() - callStartMs));
              if (typeof res.thinking === "string" && res.thinking.trim().length > 0) {
                totalThinkingDurationMs += callElapsedMs;
              }
              return { value: res, taint: foldS2TaintToVmLevel(state.s2TaintState) };
            },
          )(ctx);
          stepTaint = joinTaint(stepTaint, out.taint);
          return out.value;
        },
      });
      if (stepOutcome.kind === "livelock") {
        state.stopReason = "compaction_livelock";
        state.finalText = `检测到上下文压缩后反复重读相同目标（${stepOutcome.repeatedTargets.join("、") || "已折叠内容"}）且无新进展，已自动停止以避免空转。请缩小范围或指定具体目标后重试。`;
        params.onLifecycleEvent?.({ type: "step_end", stepIndex: iter, toolCallCount: 0 });
        return { value: { done: true, next: state }, taint: stepTaint };
      }
      if (stepOutcome.kind === "overflow_exhausted") {
        state.stopReason = "context_overflow";
        state.finalText = "上下文长度在自动压缩续跑后仍超出模型窗口上限，已安全停止。请开启新对话或拆分任务后重试。";
        params.onLifecycleEvent?.({ type: "step_end", stepIndex: iter, toolCallCount: 0 });
        return { value: { done: true, next: state }, taint: stepTaint };
      }
      const modelOutVal = stepOutcome.result;
      const rawCalls = reachedToolLimit ? [] : modelOutVal.toolCalls;

      // W1.4: Truncated tool-call defense (`stopReason === "length"` with partial tool calls).
      // Never execute potentially half-baked tool calls; return structured error toolResults so the model recovers.
      if (modelOutVal.stopReason === "length" && rawCalls.length > 0) {
        state.consecutiveLengthTruncations += 1;
        const assistantIdx = state.history.length;
        recordTruncatedToolStep({
          stepIndex: iter,
          modelOut: modelOutVal,
          rawCalls,
          history: state.history,
          toolTraces: state.toolTraces,
          resolveEffectClass: (name) => (mountedToolMap.get(name) ?? toolRegistry.get(name)?.descriptor)?.effectClass ?? "pure_read",
          onLifecycleEvent: params.onLifecycleEvent,
          nowMs: now,
        });
        const truncThinking = extractStepThinkingFields(modelOutVal);
        if (truncThinking.thinking !== undefined && state.history[assistantIdx]?.role === "assistant") {
          state.history[assistantIdx] = { ...state.history[assistantIdx]!, ...truncThinking };
        }
        state.stepsExecuted += 1;
        params.onLifecycleEvent?.({ type: "step_end", stepIndex: iter, toolCallCount: rawCalls.length });
        if (state.consecutiveLengthTruncations >= maxConsecutiveTruncations) {
          state.stopReason = "length";
          state.finalText =
            modelOutVal.text.trim().length > 0
              ? modelOutVal.text
              : "工具调用因输出长度上限连续截断，已停止执行。请拆分任务或缩小单次改动范围后重试。";
          state.finalThinking = modelOutVal.thinking;
          return { value: { done: true, next: state }, taint: stepTaint };
        }
        return { value: { done: false, next: state }, taint: stepTaint };
      }

      state.consecutiveLengthTruncations = 0;

      const isPassthroughExit =
        params.passthroughNonS2ToolCalls === true && rawCalls.length > 0 && rawCalls.every((c) => !toolRegistry.has(c.name));
      const shouldStopWithoutToolLoop =
        rawCalls.length === 0 || modelOutVal.stopReason === "stop" || isPassthroughExit;
      const calls = shouldStopWithoutToolLoop ? [] : rawCalls;

      return branch<{ done: boolean; next: LoopState }>(
        pure(calls.length === 0),
        async (doneCtx) => {
          state.finalText = modelOutVal.text;
          state.finalThinking = modelOutVal.thinking;
          state.stopReason = modelOutVal.stopReason;
          params.onLifecycleEvent?.({ type: "step_end", stepIndex: iter, toolCallCount: 0 });

          // Outer loop (Follow-Up) & late Steering strictly when no toolCalls and not passthrough/suspended (`RT-W2-B4`)
          if (
            !isPassthroughExit &&
            rawCalls.length === 0 &&
            iter + 1 < maxTotalIterations &&
            state.followUpsDeliveredCount < maxFollowUpTurns
          ) {
            assertActiveRun({ signal: rootSignal, validateRunBasis: params.validateRunBasis, ctx: doneCtx });
            const lateSteerCount = await injectQueuedMessages({
              kind: "steer", stepIndex: iter, queue: params.steerQueue, getter: params.getSteeringMessages,
              history: state.history, assistantPrelude: modelOutVal.text, nowMs: now,
              onDelivered: (ev) => params.onLifecycleEvent?.(ev),
              onDeliveredMessages: (msgs) => recordDeliveredQueuedMessages(state.deliveredQueuedMessages, msgs),
            });
            if (lateSteerCount > 0) {
              state.steeringDeliveredCount += lateSteerCount;
              state.followUpsDeliveredCount += 1;
              return { value: { done: false, next: state }, taint: stepTaint };
            }
            const followCount = await injectQueuedMessages({
              kind: "follow_up", stepIndex: iter, queue: params.steerQueue, getter: params.getFollowUpMessages,
              history: state.history, assistantPrelude: modelOutVal.text, nowMs: now,
              onDelivered: (ev) => params.onLifecycleEvent?.(ev),
              onDeliveredMessages: (msgs) => recordDeliveredQueuedMessages(state.deliveredQueuedMessages, msgs),
            });
            if (followCount > 0) {
              state.followUpsDeliveredCount += 1;
              return { value: { done: false, next: state }, taint: stepTaint };
            }
          }
          return { value: { done: true, next: state }, taint: stepTaint };
        },
        async (branchCtx) => {
          state.history.push({
            role: "assistant",
            content: modelOutVal.text,
            ...extractStepThinkingFields(modelOutVal),
            toolCalls: calls,
            timestampMs: now(),
          });

          const allPureRead =
            calls.length > 1 &&
            calls.every((c) => {
              const d = mountedToolMap.get(c.name);
              return d?.effectClass === "pure_read" && d.name !== "activate_tools";
            });

          let outcomes: SingleToolExecOutcome[];
          let batchVmTaint = joinTaint(branchCtx.pcTaint, stepTaint);
          if (allPureRead) {
            const batchAbort = new AbortController();
            const siblingSignal = AbortSignal.any([rootSignal, batchAbort.signal]);
            const branchPrograms = calls.map((c) => {
              const prog = executeSingleTool(c, iter, siblingSignal);
              return async (bCtx: ExecContext) => {
                try {
                  return await prog(bCtx);
                } catch (err) {
                  batchAbort.abort(err);
                  throw err;
                }
              };
            });
            const reduced = await parReduce(branchPrograms, (rs) => rs.map((r) => r.value))(branchCtx);
            outcomes = reduced.value;
            batchVmTaint = joinTaint(batchVmTaint, reduced.taint);
          } else {
            outcomes = [];
            for (let i = 0; i < calls.length; i += 1) {
              const c = calls[i]!;
              const one = await executeSingleTool(c, iter, rootSignal)({ ...branchCtx, pcTaint: batchVmTaint });
              outcomes.push(one.value);
              batchVmTaint = joinTaint(batchVmTaint, one.taint);
              if (one.value.suspendedFiberId) {
                state.pendingToolCallId = one.value.callId;
                state.pendingToolName = one.value.toolName;
                for (let j = i + 1; j < calls.length; j += 1) {
                  const skipped = calls[j]!;
                  const sDesc = mountedToolMap.get(skipped.name) ?? toolRegistry.get(skipped.name)?.descriptor;
                  outcomes.push(
                    buildSkippedToolCallOutcome({
                      stepIndex: iter,
                      call: skipped,
                      effectClass: sDesc?.effectClass ?? "pure_read",
                      reason: "SkippedDueToSuspension",
                    }),
                  );
                }
                break;
              }
              if (i + 1 < calls.length && params.steerQueue?.hasPendingSteering()) {
                for (let j = i + 1; j < calls.length; j += 1) {
                  const skipped = calls[j]!;
                  const sDesc = mountedToolMap.get(skipped.name) ?? toolRegistry.get(skipped.name)?.descriptor;
                  outcomes.push(
                    buildSkippedToolCallOutcome({
                      stepIndex: iter,
                      call: skipped,
                      effectClass: sDesc?.effectClass ?? "pure_read",
                      reason: "SkippedDueToSteering",
                    }),
                  );
                }
                break;
              }
            }
          }

          const { suspendedFiberId, newlyActivatedAll } = recordToolBatchOutcomes({
            stepIndex: iter,
            outcomes,
            folder,
            history: state.history,
            toolTraces: state.toolTraces,
            batchIds: state.batchIds,
            nowMs: now,
          });

          // Cache-preserving append-only system delta after `activate_tools` expands mounted tools.
          if (newlyActivatedAll.length > 0) {
            const nextSections = buildS2SystemPromptSections({
              promptBundle, mountedTools, deferredTools: getDeferredTools(),
              extraGuidelines: params.extraGuidelines, modelInfo: params.modelInfo,
              workspaceSummary: params.workspaceSummary, spaceInstructions: params.spaceInstructions,
              extraSections: params.extraSections,
            });
            const sectionDelta = diffSystemPromptSections(currentSystemSections, nextSections);
            currentSystemSections = nextSections;
            state.history.push({
              role: "system", content: "",
              ...(sectionDelta ? { sections: sectionDelta } : {}),
              toolsAdded: newlyActivatedAll, timestampMs: now(),
            });
          }

          state.stepsExecuted += 1;
          foldHistoryAtStepBoundary({
            completedSteps: state.stepsExecuted, folder, history: state.history, toolTraces: state.toolTraces, nowMs: now(),
          });

          livelockGuard.recordStepToolOutcomes(calls, outcomes);
          params.onLifecycleEvent?.({ type: "step_end", stepIndex: iter, toolCallCount: outcomes.length });

          state.s2TaintState = taintRef.current;
          const nextVmTaint = joinTaint(batchVmTaint, foldS2TaintToVmLevel(state.s2TaintState));

          if (suspendedFiberId) {
            state.suspendedFiberId = suspendedFiberId;
            state.stopReason = "suspended";
            state.finalText =
              modelOutVal.text.trim().length > 0
                ? modelOutVal.text
                : "已暂停等待你的确认（待确认卡片已生成）。";
            emitObservedEvent(branchCtx, "s2:suspended", { fiberId: suspendedFiberId }, "L_public");
            return { value: { done: true, next: state }, taint: nextVmTaint };
          }

          // Inner loop (Steering injection point): strictly after all paired toolResults, before next LLM call!
          assertActiveRun({ signal: rootSignal, validateRunBasis: params.validateRunBasis, ctx: branchCtx });
          if (iter + 1 < maxTotalIterations) {
            state.steeringDeliveredCount += await injectQueuedMessages({
              kind: "steer", stepIndex: iter, queue: params.steerQueue, getter: params.getSteeringMessages,
              history: state.history, nowMs: now, onDelivered: (ev) => params.onLifecycleEvent?.(ev),
              onDeliveredMessages: (msgs) => recordDeliveredQueuedMessages(state.deliveredQueuedMessages, msgs),
            });
          }

          return { value: { done: false, next: state }, taint: nextVmTaint };
        },
      )(ctx);
    };
  });

  const tightened = buildTightenedS2Cap(params.cap, params.allowedRights, params.spaceId);
  try {
    const finalTagged = await handleTighten(tightened, loopProgram)(execCtx);
    const foldStats = folder.getStats();
    const finalS2Taint = finalTagged.value.s2TaintState;
    const finalPcTaint = joinTaint(finalTagged.taint, foldS2TaintToVmLevel(finalS2Taint));
    const hasAnyThinking =
      totalThinkingDurationMs > 0 ||
      finalTagged.value.finalThinking.trim().length > 0 ||
      finalTagged.value.history.some(
        (m) => m.role === "assistant" && typeof m.thinking === "string" && m.thinking.trim().length > 0,
      );
    const trace = S2ExecutionTraceSchema.parse({
      runId,
      stepsExecuted: finalTagged.value.stepsExecuted,
      modelCalls: recoveryCounters.modelCalls,
      compactionsTriggered: foldStats.compactionsTriggered + recoveryCounters.l2CompactionsTriggered,
      compactedResultCount: foldStats.compactedResultCount,
      suspendedFiberId: finalTagged.value.suspendedFiberId,
      batchIds: finalTagged.value.batchIds,
      toolCalls: finalTagged.value.toolTraces,
      pcTaint: finalPcTaint,
      s2TaintState: finalS2Taint,
      remainingFuel: Math.max(0, execCtx.rootFuelRemaining.value),
      promptBundleHash,
      policyHash,
      retriesExecuted: recoveryCounters.retriesExecuted,
      overflowRecoveries: recoveryCounters.overflowRecoveries,
      l2CompactionsTriggered: recoveryCounters.l2CompactionsTriggered,
      steeringDeliveredCount: finalTagged.value.steeringDeliveredCount,
      followUpsDeliveredCount: finalTagged.value.followUpsDeliveredCount,
      ...(hasAnyThinking ? { thinkingDurationMs: totalThinkingDurationMs } : {}),
    });

    const result: RunS2ExecutionLoopResult = {
      text: finalTagged.value.finalText,
      thinking: finalTagged.value.finalThinking,
      stopReason: finalTagged.value.stopReason,
      suspendedFiberId: finalTagged.value.suspendedFiberId,
      batchIds: finalTagged.value.batchIds,
      history: finalTagged.value.history,
      trace,
      vaultEntries: folder.exportVaultEntries(),
      mountedToolNames: mountedTools.map((t) => t.name),
      authorizedToolNames: authorizedTools.map((t) => t.name),
      pendingToolCallId: finalTagged.value.pendingToolCallId,
      pendingToolName: finalTagged.value.pendingToolName,
      ...(finalTagged.value.deliveredQueuedMessages.length > 0
        ? { deliveredQueuedMessages: finalTagged.value.deliveredQueuedMessages }
        : {}),
      ...(recoveryCounters.compactionDiagnostics && recoveryCounters.compactionDiagnostics.length > 0
        ? { compactionDiagnostics: recoveryCounters.compactionDiagnostics }
        : {}),
    };
    const finishCtx: S2MiddlewareContext = {
      runId,
      spaceId: params.spaceId,
      compartmentId: params.compartmentId,
      stepIndex: finalTagged.value.stepsExecuted,
      s2TaintState: finalS2Taint,
      taintLabels: toKernelTaintLabels(finalS2Taint),
    };
    for (const mw of middlewares) {
      if (mw.finishTurn) await mw.finishTurn({ ctx: finishCtx, result });
    }
    return result;
  } finally {
    params.steerQueue?.close();
    runAbort.abort();
  }
}
