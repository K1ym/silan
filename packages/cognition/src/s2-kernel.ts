import crypto from "node:crypto";
import { capAllows, type ActionDescriptor, type Right } from "../../kernel/src/index.ts";
import {
  branch, createExecContext, emitObservedEvent, handleTighten, invoke, loopBounded, parReduce, pure,
  type ExecContext, type Program,
} from "../../vm/src/index.ts";
import {
  S2ExecutionTraceSchema,
  S2_HARD_KERNEL_CEILINGS,
  type S2ToolCallTrace, type S2ToolName,
} from "../../contracts/src/index.ts";
import {
  filterS2ToolsForCapabilities, getS2ToolDescriptor, validateS2ToolArgs,
  type S2ToolDescriptor,
} from "./s2-aci.ts";
import { S2ChunkFolder } from "./s2-folding.ts";
import {
  assertActiveRun, buildTightenedS2Cap, computeS2VmFuel, dispatchS2BuiltinTool, foldHistoryAtStepBoundary,
  formatToolPayload, isFatalControlError, makeToolFailure, recordToolBatchOutcomes, recordTruncatedToolStep, sha256Text,
  S2ExecutionAbortError, S2_DEFAULT_MAX_TOOL_STEPS, S2_HARD_MAX_TOOL_STEPS,
  type RunS2KernelParams, type RunS2KernelResult, type S2HistoryMessage, type S2LifecycleEvent,
  type S2ModelStepInput, type S2ModelStepResult, type S2ToolCallInput, type SingleToolExecOutcome,
} from "./s2-kernel-helpers.ts";
import {
  computePolicyHash, computePromptBundleHash, DEFAULT_S2_PROMPT_BUNDLE, DEFAULT_S2_SOFT_HARNESS_POLICY,
} from "./s2-policy.ts";
import { buildS2SystemPromptSections, diffSystemPromptSections } from "./s2-prompt.ts";
import {
  callModelWithStepRecovery,
  S2CompactionLivelockGuard,
  type S2StepRecoveryCounters,
} from "./s2-recovery.ts";
import { injectQueuedMessages } from "./s2-steering.ts";

export {
  S2ExecutionAbortError, S2_DEFAULT_MAX_TOOL_STEPS, S2_HARD_MAX_TOOL_STEPS,
  type RunS2KernelParams, type RunS2KernelResult, type S2HistoryMessage, type S2LifecycleEvent,
  type S2ModelStepInput, type S2ModelStepResult, type S2ToolCallInput,
};

interface LoopState {
  readonly history: S2HistoryMessage[];
  finalText: string;
  finalThinking: string;
  stopReason: string;
  stepsExecuted: number;
  consecutiveLengthTruncations: number;
  steeringDeliveredCount: number;
  followUpsDeliveredCount: number;
  suspendedFiberId: string | null;
  readonly batchIds: string[];
  readonly toolTraces: S2ToolCallTrace[];
}

/**
 * Ring-1.5 `S2` pure execution kernel compiled onto frozen Ring-1 `packages/vm` combinators
 * (`handleTighten`, `loopBounded`, `branch`, `parReduce`, `invoke`).
 *
 * Strictly zero `node:fs` / `child_process` / `http` imports (`BOUNDARY-3` Rank 6).
 */
export async function runS2ExecutionLoop(params: RunS2KernelParams): Promise<RunS2KernelResult> {
  const runId = params.runId ?? `s2run_${crypto.randomBytes(8).toString("hex")}`;
  const now = params.nowMs ?? (() => Date.now());
  const policy = params.policy ?? DEFAULT_S2_SOFT_HARNESS_POLICY;
  const promptBundle = params.promptBundle ?? DEFAULT_S2_PROMPT_BUNDLE;
  const promptBundleHash = params.promptBundleHash ?? computePromptBundleHash(promptBundle);
  const policyHash = params.policyHash ?? computePolicyHash(policy);

  const maxToolSteps = Math.max(
    1,
    Math.min(S2_HARD_MAX_TOOL_STEPS, Math.floor(params.maxToolSteps ?? policy.loop.maxToolSteps)),
  );
  const maxFollowUpTurns = Math.max(
    0,
    Math.min(S2_HARD_KERNEL_CEILINGS.absoluteMaxFollowUpTurns, Math.floor(policy.loop.maxFollowUpTurns)),
  );
  const maxTotalIterations = maxToolSteps + maxFollowUpTurns + 1;
  const maxConsecutiveTruncations = policy.loop.maxConsecutiveLengthTruncations;

  const authorizedTools = filterS2ToolsForCapabilities({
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
  const activateToolDesc = getS2ToolDescriptor("activate_tools");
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

  const runAbort = new AbortController();
  const rootSignal = params.signal
    ? AbortSignal.any([params.signal, runAbort.signal])
    : runAbort.signal;

  const vmFuel = computeS2VmFuel(maxToolSteps, policy.loop.maxFollowUpTurns);
  const execCtx = createExecContext(params.kernel, params.cap, vmFuel);
  const targetResource = params.spaceId ? `space:${params.spaceId}` : `compartment:${params.compartmentId}`;

  const emitToolEnd = (stepIndex: number, outcome: SingleToolExecOutcome): void => {
    params.onLifecycleEvent?.({
      type: "tool_end",
      stepIndex,
      callId: outcome.callId,
      toolName: outcome.toolName,
      status: outcome.trace.status,
      durationMs: outcome.trace.durationMs,
      outputSha256: sha256Text(outcome.content),
    });
  };

  const executeSingleTool = (
    call: S2ToolCallInput,
    stepIndex: number,
    callSignal: AbortSignal,
  ): Program<SingleToolExecOutcome> => {
    const activeDesc = mountedToolMap.get(call.name);
    const knownDesc = activeDesc ?? getS2ToolDescriptor(call.name);
    const right: Right = activeDesc ? activeDesc.requiredRight : "ReadPlain";
    const action: ActionDescriptor = {
      right,
      target: targetResource,
      purpose: `s2_tool:${call.name}`,
      worldScope: "real",
    };

    return invoke<SingleToolExecOutcome>(action, async (ctx) => {
      const started = now();
      assertActiveRun({ signal: callSignal, validateRunBasis: params.validateRunBasis, ctx });
      params.onLifecycleEvent?.({ type: "tool_start", stepIndex, callId: call.id, toolName: call.name });

      if (!activeDesc) {
        const fail = makeToolFailure({
          stepIndex,
          callId: call.id,
          toolName: call.name,
          effectClass: knownDesc?.effectClass ?? "pure_read",
          status: "blocked",
          durationMs: now() - started,
          error: authorizedToolMap.has(call.name)
            ? `ToolDeferred: '${call.name}' is authorized but not yet mounted; call activate_tools({"toolNames":["${call.name}"]}) first`
            : `ToolUnavailable: '${call.name}' is not enabled for this Space or capability ceiling`,
        });
        emitToolEnd(stepIndex, fail);
        return { value: fail, taint: "L_public" };
      }
      const desc = activeDesc;

      const validated = validateS2ToolArgs(desc.name as S2ToolName, call.arguments, policy.tools);
      if (!validated.ok) {
        const fail = makeToolFailure({
          stepIndex,
          callId: call.id,
          toolName: desc.name,
          effectClass: desc.effectClass,
          status: "error",
          durationMs: now() - started,
          error: validated.error,
        });
        emitToolEnd(stepIndex, fail);
        return { value: fail, taint: "L_public" };
      }

      if (desc.effectClass !== "pure_read") {
        assertActiveRun({ signal: callSignal, validateRunBasis: params.validateRunBasis, ctx });
        if (!capAllows(ctx.cap, action, ctx.kernel.clock.bootNowMs(), ctx.kernel.getAuthorityEpoch())) {
          throw new S2ExecutionAbortError("StaleRunBasis", `InvokeCapDenied:${action.right}@${action.target}`);
        }
      }

      let acceptingUpdates = true;
      try {
        const invCtx = {
          signal: callSignal,
          stepIndex,
          callId: call.id,
          cap: ctx.cap,
          onProgress: (update: { stream: "stdout" | "stderr" | "progress"; delta: string }) => {
            if (!acceptingUpdates || !update.delta) return;
            params.onLifecycleEvent?.({
              type: "tool_update",
              stepIndex,
              callId: call.id,
              toolName: desc.name,
              stream: update.stream,
              delta: update.delta,
            });
          },
        };
        const dispatched = await dispatchS2BuiltinTool({
          toolName: desc.name,
          validatedData: validated.data,
          backend: params.backend,
          folder,
          invCtx,
          mountedToolMap,
          mountedTools,
          authorizedToolMap,
        });
        if (!dispatched.ok) {
          const fail = makeToolFailure({
            stepIndex,
            callId: call.id,
            toolName: desc.name,
            effectClass: desc.effectClass,
            status: "blocked",
            durationMs: now() - started,
            error: dispatched.deniedError,
          });
          emitToolEnd(stepIndex, fail);
          return { value: fail, taint: "L_public" };
        }
        const { output, suspendedFiberId, batchId, activatedTools } = dispatched;

        const isError =
          typeof output === "object" &&
          output !== null &&
          "status" in output &&
          ((output as { status?: string }).status === "rolled_back" ||
            (output as { status?: string }).status === "compensation_incomplete");

        const outcome: SingleToolExecOutcome = {
          callId: call.id,
          toolName: desc.name,
          content: formatToolPayload(output),
          isError,
          suspendedFiberId,
          batchId,
          activatedTools,
          trace: {
            stepIndex,
            callId: call.id,
            toolName: desc.name,
            effectClass: desc.effectClass,
            status: suspendedFiberId ? "suspended" : isError ? "error" : "ok",
            durationMs: Math.max(0, now() - started),
            compacted: false,
            ...(batchId ? { batchId } : {}),
            ...(suspendedFiberId ? { fiberId: suspendedFiberId } : {}),
          },
        };
        emitToolEnd(stepIndex, outcome);
        return { value: outcome, taint: "L_public" };
      } catch (err) {
        if (isFatalControlError(err)) throw err;
        const fail = makeToolFailure({
          stepIndex,
          callId: call.id,
          toolName: desc.name,
          effectClass: desc.effectClass,
          status: "error",
          durationMs: now() - started,
          error: err instanceof Error ? err.message : String(err),
        });
        emitToolEnd(stepIndex, fail);
        return { value: fail, taint: "L_public" };
      } finally {
        acceptingUpdates = false;
      }
    });
  };

  const initialState: LoopState = {
    history: params.initialHistory.map((m) => ({ ...m })),
    finalText: "",
    finalThinking: "",
    stopReason: "stop",
    stepsExecuted: 0,
    consecutiveLengthTruncations: 0,
    steeringDeliveredCount: 0,
    followUpsDeliveredCount: 0,
    suspendedFiberId: null,
    batchIds: [],
    toolTraces: [],
  };
  const livelockGuard = new S2CompactionLivelockGuard(policy.compaction.livelockRepeatThreshold);
  const recoveryCounters: S2StepRecoveryCounters = {
    modelCalls: 0,
    retriesExecuted: 0,
    overflowRecoveries: 0,
    l2CompactionsTriggered: 0,
  };

  const loopProgram = loopBounded<LoopState>(maxTotalIterations, initialState, (state, iter) => {
    return async (ctx) => {
      assertActiveRun({ signal: rootSignal, validateRunBasis: params.validateRunBasis, ctx });
      params.onLifecycleEvent?.({ type: "step_start", stepIndex: iter });

      const reachedToolLimit = state.stepsExecuted >= maxToolSteps;
      const stepTools = reachedToolLimit ? [] : [...mountedTools];
      let stepTaint = ctx.pcTaint;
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
              const res = await params.callModel({
                stepIndex: iter,
                history: state.history,
                tools: stepTools,
                initialTools: initialToolsSnapshot,
                systemSections: currentSystemSections,
                initialSystemSections,
                signal: rootSignal,
              });
              return { value: res, taint: "L_public" as const };
            },
          )(ctx);
          stepTaint = out.taint;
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
        recordTruncatedToolStep({
          stepIndex: iter,
          modelOut: modelOutVal,
          rawCalls,
          history: state.history,
          toolTraces: state.toolTraces,
          resolveEffectClass: (name) => (mountedToolMap.get(name) ?? getS2ToolDescriptor(name))?.effectClass ?? "pure_read",
          onLifecycleEvent: params.onLifecycleEvent,
          nowMs: now,
        });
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
        params.passthroughNonS2ToolCalls === true && rawCalls.length > 0 && rawCalls.every((c) => !getS2ToolDescriptor(c.name));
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
          } else {
            outcomes = [];
            for (const c of calls) {
              const one = await executeSingleTool(c, iter, rootSignal)(branchCtx);
              outcomes.push(one.value);
              if (one.value.suspendedFiberId) break;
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

          if (suspendedFiberId) {
            state.suspendedFiberId = suspendedFiberId;
            state.stopReason = "suspended";
            state.finalText =
              modelOutVal.text.trim().length > 0
                ? modelOutVal.text
                : "已暂停等待你的确认（待确认卡片已生成）。";
            emitObservedEvent(branchCtx, "s2:suspended", { fiberId: suspendedFiberId }, "L_public");
            return { value: { done: true, next: state }, taint: branchCtx.pcTaint };
          }

          // Inner loop (Steering injection point): strictly after all paired toolResults, before next LLM call!
          assertActiveRun({ signal: rootSignal, validateRunBasis: params.validateRunBasis, ctx: branchCtx });
          state.steeringDeliveredCount += await injectQueuedMessages({
            kind: "steer", stepIndex: iter, queue: params.steerQueue, getter: params.getSteeringMessages,
            history: state.history, nowMs: now, onDelivered: (ev) => params.onLifecycleEvent?.(ev),
          });

          return { value: { done: false, next: state }, taint: branchCtx.pcTaint };
        },
      )(ctx);
    };
  });

  const tightened = buildTightenedS2Cap(params.cap, params.allowedRights, params.spaceId);
  try {
    const finalTagged = await handleTighten(tightened, loopProgram)(execCtx);
    const foldStats = folder.getStats();
    const trace = S2ExecutionTraceSchema.parse({
      runId,
      stepsExecuted: finalTagged.value.stepsExecuted,
      modelCalls: recoveryCounters.modelCalls,
      compactionsTriggered: foldStats.compactionsTriggered + recoveryCounters.l2CompactionsTriggered,
      compactedResultCount: foldStats.compactedResultCount,
      suspendedFiberId: finalTagged.value.suspendedFiberId,
      batchIds: finalTagged.value.batchIds,
      toolCalls: finalTagged.value.toolTraces,
      pcTaint: finalTagged.taint,
      remainingFuel: Math.max(0, execCtx.rootFuelRemaining.value),
      promptBundleHash,
      policyHash,
      retriesExecuted: recoveryCounters.retriesExecuted,
      overflowRecoveries: recoveryCounters.overflowRecoveries,
      l2CompactionsTriggered: recoveryCounters.l2CompactionsTriggered,
      steeringDeliveredCount: finalTagged.value.steeringDeliveredCount,
      followUpsDeliveredCount: finalTagged.value.followUpsDeliveredCount,
    });

    return {
      text: finalTagged.value.finalText,
      thinking: finalTagged.value.finalThinking,
      stopReason: finalTagged.value.stopReason,
      suspendedFiberId: finalTagged.value.suspendedFiberId,
      batchIds: finalTagged.value.batchIds,
      history: finalTagged.value.history,
      trace,
    };
  } finally {
    params.steerQueue?.close();
    runAbort.abort();
  }
}
