import crypto from "node:crypto";
import { capAllows, type ActionDescriptor, type CapToken, type Microkernel, type Right } from "../../kernel/src/index.ts";
import {
  branch, createExecContext, emitObservedEvent, handleTighten, invoke, loopBounded, parReduce, pure,
  type ExecContext, type Program,
} from "../../vm/src/index.ts";
import {
  S2ExecutionTraceSchema,
  type S2ExecutionTrace, type S2FilesPatchBatchInput, type S2NoteEditOp, type S2ToolCallTrace, type S2ToolName,
} from "../../contracts/src/index.ts";
import {
  filterS2ToolsForCapabilities, getS2ToolDescriptor, validateS2ToolArgs,
  type S2DocCatalogArgs, type S2DocReadWindowArgs, type S2DocSearchArgs, type S2NotePatchBlocksArgs,
  type S2RecallEvidenceArgs, type S2RequestConfirmationArgs, type S2SandboxComputeArgs,
  type S2ToolBackend, type S2ToolDescriptor, type S2VerifyRecipeArgs,
} from "./s2-aci.ts";
import { S2ChunkFolder, type S2FoldableHistoryEntry } from "./s2-folding.ts";

export const S2_DEFAULT_MAX_TOOL_STEPS = 12;
export const S2_HARD_MAX_TOOL_STEPS = 24;

export class S2ExecutionAbortError extends Error {
  readonly code: "S2Aborted" | "StaleRunBasis";
  constructor(code: "S2Aborted" | "StaleRunBasis", message: string) {
    super(message);
    this.name = "S2ExecutionAbortError";
    this.code = code;
  }
}

export interface S2ToolCallInput {
  readonly id: string;
  readonly name: string;
  readonly arguments: Record<string, unknown>;
}

export interface S2HistoryMessage extends S2FoldableHistoryEntry {
  role: "user" | "assistant" | "toolResult";
  content: string;
  toolCalls?: readonly S2ToolCallInput[];
  toolCallId?: string;
  toolName?: string;
  isError?: boolean;
  timestampMs?: number;
}

export interface S2ModelStepResult {
  readonly text: string;
  readonly thinking: string;
  readonly toolCalls: readonly S2ToolCallInput[];
  readonly stopReason: string;
}

export interface S2ModelStepInput {
  readonly stepIndex: number;
  readonly history: readonly S2HistoryMessage[];
  readonly tools: readonly S2ToolDescriptor[];
  readonly signal: AbortSignal;
}

export interface RunS2KernelParams {
  readonly runId?: string;
  readonly spaceId: string | null;
  readonly compartmentId: string;
  readonly kernel: Microkernel;
  readonly cap: CapToken;
  readonly allowedRights: readonly Right[];
  readonly allowFileWrite: boolean;
  readonly allowedToolNames?: readonly string[];
  /** When true, non-S2 tool calls (e.g., legacy single-turn tool names) exit cleanly to the caller fallback. */
  readonly passthroughNonS2ToolCalls?: boolean;
  readonly initialHistory: readonly S2HistoryMessage[];
  readonly maxToolSteps?: number;
  readonly chunkSteps?: number;
  readonly softInlineTokenCeiling?: number;
  readonly targetTokens?: number;
  readonly signal?: AbortSignal;
  readonly validateRunBasis?: () => { ok: true } | { ok: false; reason: string };
  readonly callModel: (input: S2ModelStepInput) => Promise<S2ModelStepResult>;
  readonly backend: S2ToolBackend;
  readonly nowMs?: () => number;
}

export interface RunS2KernelResult {
  readonly text: string;
  readonly thinking: string;
  readonly stopReason: string;
  readonly suspendedFiberId: string | null;
  readonly batchIds: string[];
  readonly history: S2HistoryMessage[];
  readonly trace: S2ExecutionTrace;
}

interface LoopState {
  readonly history: S2HistoryMessage[];
  finalText: string;
  finalThinking: string;
  stopReason: string;
  modelCalls: number;
  stepsExecuted: number;
  suspendedFiberId: string | null;
  readonly batchIds: string[];
  readonly toolTraces: S2ToolCallTrace[];
}

interface SingleToolExecOutcome {
  readonly callId: string;
  readonly toolName: string;
  readonly content: string;
  readonly isError: boolean;
  readonly suspendedFiberId: string | null;
  readonly batchId?: string;
  readonly trace: S2ToolCallTrace;
}

function isFatalControlError(err: unknown): boolean {
  if (err instanceof S2ExecutionAbortError) return true;
  if (!(err instanceof Error)) return false;
  if (err.name === "AbortError" || err.name === "BudgetExceededError") return true;
  return /^(FiberCancelled|FuelExhausted|InvokeCapDenied|ClockRollbackTrap|StaleRunBasis|S2Aborted|SecretLeakBlocked|BudgetExceeded)/.test(
    err.message,
  );
}

function assertActiveRun(params: {
  signal?: AbortSignal;
  validateRunBasis?: () => { ok: true } | { ok: false; reason: string };
  ctx: ExecContext;
}): void {
  if (params.ctx.cancelled.value || params.signal?.aborted) {
    params.ctx.cancelled.value = true;
    throw new S2ExecutionAbortError("S2Aborted", "S2 execution aborted");
  }
  if (params.validateRunBasis) {
    const basis = params.validateRunBasis();
    if (!basis.ok) {
      params.ctx.cancelled.value = true;
      throw new S2ExecutionAbortError("StaleRunBasis", `StaleRunBasis: ${basis.reason}`);
    }
  }
}

function formatToolPayload(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function makeToolFailure(params: {
  stepIndex: number;
  callId: string;
  toolName: string;
  effectClass: "pure_read" | "reversible" | "irreversible";
  status: "error" | "blocked";
  durationMs: number;
  error: string;
}): SingleToolExecOutcome {
  return {
    callId: params.callId,
    toolName: params.toolName,
    content: JSON.stringify({ ok: false, error: params.error }),
    isError: true,
    suspendedFiberId: null,
    trace: {
      stepIndex: params.stepIndex,
      callId: params.callId,
      toolName: params.toolName,
      effectClass: params.effectClass,
      status: params.status,
      durationMs: Math.max(0, params.durationMs),
      compacted: false,
    },
  };
}

function buildTightenedS2Cap(
  parentCap: CapToken,
  allowedRights: readonly Right[],
  spaceId: string | null,
): Omit<CapToken, "parentId"> {
  const permitted = new Set<Right>(allowedRights);
  // Retain VM baseline ReadPlain (when granted on parentCap) so Ring-1 invoke fuel/clock checks for
  // s2_model_step & unavailable-tool blocked outcomes never crash 502; actual ReadPlain ACI tools stay
  // strictly gated by filterS2ToolsForCapabilities(params.allowedRights).
  permitted.add("ReadPlain");
  // Bot Home (`spaceId === null`) is strictly read-and-propose.
  if (spaceId === null) {
    permitted.delete("Commit");
  }
  const filteredActions: ActionDescriptor[] = parentCap.allowedActions.filter((a) =>
    permitted.has(a.right),
  );
  return {
    id: `${parentCap.id}:s2`,
    issuer: parentCap.issuer,
    subject: `${parentCap.subject}:s2`,
    compartment: parentCap.compartment,
    allowedActions: filteredActions,
    issuedEpoch: parentCap.issuedEpoch,
    execExpiresBootMs: parentCap.execExpiresBootMs,
    kekExpiresBootMs: parentCap.kekExpiresBootMs,
    worldScope: parentCap.worldScope,
    maxDisclosureBits: parentCap.maxDisclosureBits,
  };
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
  const maxToolSteps = Math.max(
    1,
    Math.min(S2_HARD_MAX_TOOL_STEPS, Math.floor(params.maxToolSteps ?? S2_DEFAULT_MAX_TOOL_STEPS)),
  );
  const activeTools = filterS2ToolsForCapabilities({
    spaceId: params.spaceId,
    allowFileWrite: params.allowFileWrite,
    allowedRights: params.allowedRights,
    allowedToolNames: params.allowedToolNames,
  });
  const activeToolMap = new Map<string, S2ToolDescriptor>(activeTools.map((t) => [t.name, t]));
  const folder = new S2ChunkFolder({
    spaceId: params.spaceId ?? undefined,
    beatId: runId,
    chunkSteps: params.chunkSteps,
    softInlineTokenCeiling: params.softInlineTokenCeiling,
    targetTokens: params.targetTokens,
  });

  const runAbort = new AbortController();
  const rootSignal = params.signal
    ? AbortSignal.any([params.signal, runAbort.signal])
    : runAbort.signal;

  const execCtx = createExecContext(params.kernel, params.cap, Math.max(64, maxToolSteps * 16));
  const targetResource = params.spaceId ? `space:${params.spaceId}` : `compartment:${params.compartmentId}`;

  const executeSingleTool = (
    call: S2ToolCallInput,
    stepIndex: number,
    callSignal: AbortSignal,
  ): Program<SingleToolExecOutcome> => {
    const activeDesc = activeToolMap.get(call.name);
    const knownDesc = activeDesc ?? getS2ToolDescriptor(call.name);
    // Unavailable/disallowed tools run under ReadPlain so Ring-1 fuel/clock checks apply without crashing with 502 InvokeCapDenied!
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

      if (!activeDesc) {
        return {
          value: makeToolFailure({
            stepIndex,
            callId: call.id,
            toolName: call.name,
            effectClass: knownDesc?.effectClass ?? "pure_read",
            status: "blocked",
            durationMs: now() - started,
            error: `ToolUnavailable: '${call.name}' is not enabled for this Space or capability ceiling`,
          }),
          taint: "L_public",
        };
      }
      const desc = activeDesc;

      const validated = validateS2ToolArgs(desc.name as S2ToolName, call.arguments);
      if (!validated.ok) {
        return {
          value: makeToolFailure({
            stepIndex,
            callId: call.id,
            toolName: desc.name,
            effectClass: desc.effectClass,
            status: "error",
            durationMs: now() - started,
            error: validated.error,
          }),
          taint: "L_public",
        };
      }

      // Revalidate basis & live epoch cap right before any mutating or confirmation call!
      if (desc.effectClass !== "pure_read") {
        assertActiveRun({ signal: callSignal, validateRunBasis: params.validateRunBasis, ctx });
        if (!capAllows(ctx.cap, action, ctx.kernel.clock.bootNowMs(), ctx.kernel.getAuthorityEpoch())) {
          throw new S2ExecutionAbortError("StaleRunBasis", `InvokeCapDenied:${action.right}@${action.target}`);
        }
      }

      try {
        const invCtx = { signal: callSignal, stepIndex, callId: call.id, cap: ctx.cap };
        let output: unknown;
        let suspendedFiberId: string | null = null;
        let batchId: string | undefined;

        switch (desc.name) {
          case "doc_catalog": output = await params.backend.docCatalog(validated.data as S2DocCatalogArgs, invCtx); break;
          case "doc_read_window": output = await params.backend.docReadWindow(validated.data as S2DocReadWindowArgs, invCtx); break;
          case "doc_search": output = await params.backend.docSearch(validated.data as S2DocSearchArgs, invCtx); break;
          case "recall_evidence": {
            const r = validated.data as S2RecallEvidenceArgs;
            output = folder.recall(r.resultId, { unit: r.unit, offset: r.offset, limit: r.limit });
            break;
          }
          case "sandbox_compute": output = await params.backend.sandboxCompute(validated.data as S2SandboxComputeArgs, invCtx); break;
          case "note_patch_blocks":
            output = await params.backend.notePatchBlocks(validated.data as S2NotePatchBlocksArgs & { operations: S2NoteEditOp[] }, invCtx);
            break;
          case "files_patch_batch": {
            const res = await params.backend.filesPatchBatch(validated.data as S2FilesPatchBatchInput, invCtx);
            output = res;
            batchId = res.batchId;
            if (res.status === "suspended" && res.fiberId) suspendedFiberId = res.fiberId;
            break;
          }
          case "verify_recipe": output = await params.backend.verifyRecipe(validated.data as S2VerifyRecipeArgs, invCtx); break;
          case "request_confirmation": {
            const res = await params.backend.requestConfirmation(validated.data as S2RequestConfirmationArgs, invCtx);
            output = res;
            suspendedFiberId = res.fiberId;
            break;
          }
        }

        const isError =
          typeof output === "object" &&
          output !== null &&
          "status" in output &&
          ((output as { status?: string }).status === "rolled_back" ||
            (output as { status?: string }).status === "compensation_incomplete");

        return {
          value: {
            callId: call.id,
            toolName: desc.name,
            content: formatToolPayload(output),
            isError,
            suspendedFiberId,
            batchId,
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
          },
          taint: "L_public",
        };
      } catch (err) {
        if (isFatalControlError(err)) throw err;
        return {
          value: makeToolFailure({
            stepIndex,
            callId: call.id,
            toolName: desc.name,
            effectClass: desc.effectClass,
            status: "error",
            durationMs: now() - started,
            error: err instanceof Error ? err.message : String(err),
          }),
          taint: "L_public",
        };
      }
    });
  };

  const initialState: LoopState = {
    history: params.initialHistory.map((m) => ({ ...m })),
    finalText: "",
    finalThinking: "",
    stopReason: "stop",
    modelCalls: 0,
    stepsExecuted: 0,
    suspendedFiberId: null,
    batchIds: [],
    toolTraces: [],
  };

  const loopProgram = loopBounded<LoopState>(maxToolSteps + 1, initialState, (state, iter) => {
    return async (ctx) => {
      assertActiveRun({ signal: rootSignal, validateRunBasis: params.validateRunBasis, ctx });

      const reachedToolLimit = iter >= maxToolSteps;
      const stepTools = reachedToolLimit ? [] : activeTools;
      const modelOut = await invoke(
        { right: "ReadPlain", target: targetResource, purpose: "s2_model_step", worldScope: "real" },
        async (invCtx) => {
          assertActiveRun({ signal: rootSignal, validateRunBasis: params.validateRunBasis, ctx: invCtx });
          const res = await params.callModel({
            stepIndex: iter,
            history: state.history,
            tools: stepTools,
            signal: rootSignal,
          });
          return { value: res, taint: "L_public" as const };
        },
      )(ctx);

      state.modelCalls += 1;
      const rawCalls = reachedToolLimit ? [] : modelOut.value.toolCalls;
      const shouldStopWithoutToolLoop =
        rawCalls.length === 0 ||
        modelOut.value.stopReason === "stop" ||
        (params.passthroughNonS2ToolCalls === true && rawCalls.every((c) => !getS2ToolDescriptor(c.name)));
      const calls = shouldStopWithoutToolLoop ? [] : rawCalls;

      return branch<{ done: boolean; next: LoopState }>(
        pure(calls.length === 0),
        async () => {
          state.finalText = modelOut.value.text;
          state.finalThinking = modelOut.value.thinking;
          state.stopReason = modelOut.value.stopReason;
          return { value: { done: true, next: state }, taint: modelOut.taint };
        },
        async (branchCtx) => {
          state.history.push({
            role: "assistant",
            content: modelOut.value.text,
            toolCalls: calls,
            timestampMs: now(),
          });

          const allPureRead =
            calls.length > 1 &&
            calls.every((c) => {
              const d = activeToolMap.get(c.name);
              return d?.effectClass === "pure_read";
            });

          let outcomes: SingleToolExecOutcome[];
          if (allPureRead) {
            // Immediate < 200ms sibling cancellation via platform-native AbortSignal.any (ZERO Rank-7 import!).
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

          let suspendedFiberId: string | null = null;
          for (const out of outcomes) {
            const historyIndex = state.history.length;
            const stored = folder.recordOutput({
              callId: out.callId,
              toolName: out.toolName,
              content: out.content,
              stepIndex: iter,
              historyIndex,
            });
            state.history.push({
              role: "toolResult",
              toolCallId: out.callId,
              toolName: out.toolName,
              content: stored.inlineContent,
              isError: out.isError,
              timestampMs: now(),
            });
            state.toolTraces.push({ ...out.trace, vaultResultId: stored.resultId });
            if (out.batchId && !state.batchIds.includes(out.batchId)) {
              state.batchIds.push(out.batchId);
            }
            if (out.suspendedFiberId) {
              suspendedFiberId = out.suspendedFiberId;
            }
          }

          state.stepsExecuted += 1;
          const foldRes = folder.maybeFoldAtBoundary({
            completedSteps: state.stepsExecuted,
            history: state.history,
            nowMs: now(),
          });
          if (foldRes.triggered) {
            const compactedSet = new Set(foldRes.compactedIds);
            for (const t of state.toolTraces) {
              if (t.vaultResultId && compactedSet.has(t.vaultResultId)) {
                t.compacted = true;
              }
            }
          }

          if (suspendedFiberId) {
            state.suspendedFiberId = suspendedFiberId;
            state.stopReason = "suspended";
            state.finalText =
              modelOut.value.text.trim().length > 0
                ? modelOut.value.text
                : "已暂停等待你的确认（待确认卡片已生成）。";
            emitObservedEvent(branchCtx, "s2:suspended", { fiberId: suspendedFiberId }, "L_public");
            return { value: { done: true, next: state }, taint: branchCtx.pcTaint };
          }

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
      modelCalls: finalTagged.value.modelCalls,
      compactionsTriggered: foldStats.compactionsTriggered,
      compactedResultCount: foldStats.compactedResultCount,
      suspendedFiberId: finalTagged.value.suspendedFiberId,
      batchIds: finalTagged.value.batchIds,
      toolCalls: finalTagged.value.toolTraces,
      pcTaint: finalTagged.taint,
      remainingFuel: Math.max(0, execCtx.rootFuelRemaining.value),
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
    runAbort.abort();
  }
}
