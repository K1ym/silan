import { capAllows, type ActionDescriptor, type Right } from "../../kernel/src/index.ts";
import { invoke, type Program } from "../../vm/src/index.ts";
import { IdSchema, type S2FilesPatchBatchInput, type S2NoteEditOp, type S2SoftHarnessPolicy, type S2TaintState } from "../../contracts/src/index.ts";
import {
  getS2ToolDescriptors, validateS2ToolArgs,
  type S2ActivateToolsArgs, type S2BotCreateArgs, type S2BuiltinToolName, type S2CanvasCreateArgs,
  type S2DocCatalogArgs, type S2DocReadWindowArgs, type S2DocSearchArgs, type S2NoteCreateArgs,
  type S2NotePatchBlocksArgs, type S2RecallEvidenceArgs, type S2RequestConfirmationArgs,
  type S2SandboxComputeArgs, type S2SpreadsheetWriteArgs, type S2ToolBackend, type S2ToolDescriptor,
  type S2ToolDescriptorModeOptions, type S2ToolEffectClass, type S2ToolInvocationContext, type S2VerifyRecipeArgs,
} from "./s2-aci.ts";
import type { S2ChunkFolder } from "./s2-folding.ts";
import {
  applyActivateToolsRequest, assertActiveRun, clampS2TraceToolName, formatToolPayload, isFatalControlError, makeToolFailure,
  sha256Text, S2ExecutionAbortError, type RunS2KernelResult, type S2HistoryMessage,
  type S2LifecycleEvent, type S2ModelStepInput, type S2ToolCallInput, type SingleToolExecOutcome,
} from "./s2-kernel-helpers.ts";
import {
  classifyS2ToolOutputTaint,
  computeS2TaintCallApprovalKey,
  createCleanS2Taint,
  evaluateS2TaintBeforeEffect,
  foldS2TaintToVmLevel,
  joinS2Taint,
  toKernelTaintLabels,
} from "./s2-taint-lattice.ts";

export const S2_SAFE_TOOL_NAME_RX = /^[a-zA-Z0-9_-]{1,64}$/;

function extractCommittedNotePatchTrace(
  toolName: string,
  traceStatus: "ok" | "error" | "blocked" | "suspended",
  output: unknown,
): { noteId: string; noteRevision?: number } | null {
  if ((toolName !== "note_patch_blocks" && toolName !== "note_create") || traceStatus !== "ok") return null;
  if (!output || typeof output !== "object" || Array.isArray(output)) return null;
  const obj = output as Record<string, unknown>;
  if (obj.ok === false || Boolean(obj.error)) return null;
  if (typeof obj.status === "string" && obj.status !== "ok" && obj.status !== "committed") return null;
  const parsedId = IdSchema.safeParse(obj.noteId);
  if (!parsedId.success) return null;
  if (obj.revision !== undefined) {
    if (typeof obj.revision !== "number" || !Number.isSafeInteger(obj.revision) || obj.revision < 1) return null;
    return { noteId: parsedId.data, noteRevision: obj.revision };
  }
  return { noteId: parsedId.data };
}

export type S2ExecutableToolOutcome =
  | { readonly ok: true; readonly output: unknown; readonly suspendedFiberId?: string | null; readonly batchId?: string; readonly activatedTools?: readonly S2ToolDescriptor[] }
  | { readonly ok: false; readonly deniedError: string };

export interface S2ToolRuntimeEnv {
  readonly backend: S2ToolBackend; readonly folder: S2ChunkFolder;
  readonly mountedToolMap: Map<string, S2ToolDescriptor>; readonly mountedTools: S2ToolDescriptor[];
  readonly authorizedToolMap: ReadonlyMap<string, S2ToolDescriptor>; readonly policyTools?: S2SoftHarnessPolicy["tools"];
  readonly taintRef?: { current: S2TaintState };
  readonly approvedTaintCallKeys?: Set<string>;
}

export interface S2ExecutableTool {
  readonly descriptor: S2ToolDescriptor;
  /** True only for adapters that enforce Ring-0 2PC (`prepareExternalEffect` with `taintLabels`) before any dispatch. */
  readonly handlesTaintedExternal2PC?: boolean;
  validateArgs(rawArgs: unknown, policyTools?: S2SoftHarnessPolicy["tools"]): { readonly ok: true; readonly data: unknown } | { readonly ok: false; readonly error: string };
  execute(args: unknown, invCtx: S2ToolInvocationContext, env: S2ToolRuntimeEnv): Promise<S2ExecutableToolOutcome>;
}

export interface S2MiddlewareContext {
  readonly runId: string; readonly spaceId: string | null; readonly compartmentId: string; readonly stepIndex: number;
  readonly s2TaintState?: S2TaintState;
  readonly taintLabels?: readonly string[];
}

type S2BeforeToolDecision =
  | { readonly allow: true; readonly arguments?: Record<string, unknown> }
  | { readonly allow: false; readonly reason: string };

export interface S2Middleware {
  readonly name: string;
  prepareNextTurn?(params: { ctx: S2MiddlewareContext; history: S2HistoryMessage[]; mountedTools: readonly S2ToolDescriptor[] }): Promise<void> | void;
  prepareRequest?(params: { ctx: S2MiddlewareContext; stepInput: S2ModelStepInput }): Promise<S2ModelStepInput> | S2ModelStepInput;
  beforeToolCall?(params: { ctx: S2MiddlewareContext; call: S2ToolCallInput; descriptor: S2ToolDescriptor }): Promise<S2BeforeToolDecision> | S2BeforeToolDecision;
  afterToolCall?(params: { ctx: S2MiddlewareContext; call: S2ToolCallInput; descriptor: S2ToolDescriptor; outcome: SingleToolExecOutcome }): Promise<SingleToolExecOutcome> | SingleToolExecOutcome;
  finishTurn?(params: { ctx: S2MiddlewareContext; result: RunS2KernelResult }): Promise<void> | void;
}

export class S2ToolRegistry {
  private readonly tools = new Map<string, S2ExecutableTool>();

  register(tool: S2ExecutableTool): void {
    const { name } = tool.descriptor;
    if (!S2_SAFE_TOOL_NAME_RX.test(name)) throw new Error(`InvalidS2ToolName: '${name}'`);
    if (this.tools.has(name)) throw new Error(`DuplicateS2ToolName: '${name}' already registered`);
    this.tools.set(name, tool);
  }
  registerMany(tools: readonly S2ExecutableTool[]): void { for (const t of tools) this.register(t); }
  has(name: string): boolean { return this.tools.has(name); }
  get(name: string): S2ExecutableTool | undefined { return this.tools.get(name); }
  listDescriptors(): S2ToolDescriptor[] { return [...this.tools.values()].map((t) => t.descriptor); }

  filterForCapabilities(params: {
    spaceId: string | null; allowFileWrite: boolean; allowedRights: readonly Right[];
    allowedToolNames?: readonly string[]; includeActivateTools?: boolean;
  }): S2ToolDescriptor[] {
    const rightSet = new Set<Right>(params.allowedRights);
    const nameFilter = params.allowedToolNames ? new Set(params.allowedToolNames) : null;
    return this.listDescriptors().filter((tool) => {
      if (tool.name === "activate_tools" && !params.includeActivateTools && !(nameFilter && nameFilter.has("activate_tools"))) return false;
      if (tool.requiresSpace && params.spaceId === null) return false;
      if (tool.requiresFileWrite && !params.allowFileWrite) return false;
      if (!rightSet.has(tool.requiredRight)) return false;
      if (nameFilter && !nameFilter.has(tool.name)) return false;
      return true;
    });
  }
}

type BuiltinExecutor = (args: unknown, invCtx: S2ToolInvocationContext, env: S2ToolRuntimeEnv) => Promise<S2ExecutableToolOutcome>;

const BUILTIN_TOOL_EXECUTORS: Record<S2BuiltinToolName, BuiltinExecutor> = {
  doc_catalog: async (a, c, e) => ({ ok: true, output: await e.backend.docCatalog(a as S2DocCatalogArgs, c) }),
  doc_read_window: async (a, c, e) => ({ ok: true, output: await e.backend.docReadWindow(a as S2DocReadWindowArgs, c) }),
  doc_search: async (a, c, e) => ({ ok: true, output: await e.backend.docSearch(a as S2DocSearchArgs, c) }),
  recall_evidence: async (a, _c, e) => {
    const r = a as S2RecallEvidenceArgs;
    return { ok: true, output: e.folder.recall(r.resultId, { unit: r.unit, offset: r.offset, limit: r.limit }) };
  },
  activate_tools: async (a, _c, e) => {
    const act = applyActivateToolsRequest({
      toolNames: (a as S2ActivateToolsArgs).toolNames,
      mountedToolMap: e.mountedToolMap, mountedTools: e.mountedTools, authorizedToolMap: e.authorizedToolMap,
    });
    if (!act.ok) return { ok: false, deniedError: `ToolActivationDenied: unauthorized tools [${act.denied.join(", ")}]` };
    return {
      ok: true,
      output: { ok: true, activated: act.added.map((t) => t.name), alreadyMounted: act.alreadyMounted, denied: act.denied },
      ...(act.added.length > 0 ? { activatedTools: act.added } : {}),
    };
  },
  sandbox_compute: async (a, c, e) => {
    const r = await e.backend.sandboxCompute(a as S2SandboxComputeArgs, c);
    const fiberId =
      typeof r === "object" &&
      r !== null &&
      (r as { suspended?: unknown }).suspended === true &&
      typeof (r as { fiberId?: unknown }).fiberId === "string"
        ? (r as { fiberId: string }).fiberId
        : null;
    return { ok: true, output: r, ...(fiberId ? { suspendedFiberId: fiberId } : {}) };
  },
  note_create: async (a, c, e) => {
    if (!e.backend.noteCreate) {
      return { ok: false, deniedError: "NoteCreateUnavailable: backend does not support note_create" };
    }
    return { ok: true, output: await e.backend.noteCreate(a as S2NoteCreateArgs, c) };
  },
  note_patch_blocks: async (a, c, e) => ({ ok: true, output: await e.backend.notePatchBlocks(a as S2NotePatchBlocksArgs & { operations: S2NoteEditOp[] }, c) }),
  canvas_create: async (a, c, e) => {
    if (!e.backend.canvasCreate) {
      return { ok: false, deniedError: "CanvasCreateUnavailable: backend does not support canvas_create" };
    }
    return { ok: true, output: await e.backend.canvasCreate(a as S2CanvasCreateArgs, c) };
  },
  bot_create: async (a, c, e) => {
    if (!e.backend.botCreate) {
      return { ok: false, deniedError: "BotCreateUnavailable: backend does not support bot_create" };
    }
    return { ok: true, output: await e.backend.botCreate(a as S2BotCreateArgs, c) };
  },
  files_patch_batch: async (a, c, e) => {
    const r = await e.backend.filesPatchBatch(a as S2FilesPatchBatchInput, c);
    return { ok: true, output: r, batchId: r.batchId, suspendedFiberId: r.status === "suspended" && r.fiberId ? r.fiberId : null };
  },
  spreadsheet_write: async (a, c, e) => {
    if (!e.backend.spreadsheetWrite) {
      return { ok: false, deniedError: "SpreadsheetWriteUnavailable: backend does not support spreadsheet_write" };
    }
    const r = await e.backend.spreadsheetWrite(a as S2SpreadsheetWriteArgs, c);
    return { ok: true, output: r, batchId: r.batchId, suspendedFiberId: r.status === "suspended" && r.fiberId ? r.fiberId : null };
  },
  verify_recipe: async (a, c, e) => ({ ok: true, output: await e.backend.verifyRecipe(a as S2VerifyRecipeArgs, c) }),
  request_confirmation: async (a, c, e) => {
    const r = await e.backend.requestConfirmation(a as S2RequestConfirmationArgs, c);
    return { ok: true, output: r, suspendedFiberId: r.suspended ? r.fiberId : null };
  },
};

export function createBuiltinS2ToolRegistry(opts?: S2ToolDescriptorModeOptions): S2ToolRegistry {
  const registry = new S2ToolRegistry();
  for (const descriptor of getS2ToolDescriptors(opts)) {
    const name = descriptor.name as S2BuiltinToolName;
    registry.register({ descriptor, validateArgs: (raw, pt) => validateS2ToolArgs(name, raw, pt), execute: BUILTIN_TOOL_EXECUTORS[name] });
  }
  return registry;
}

export function buildSkippedToolCallOutcome(params: {
  stepIndex: number; call: S2ToolCallInput; effectClass: S2ToolEffectClass;
  reason: "SkippedDueToSuspension" | "SkippedDueToSteering";
}): SingleToolExecOutcome {
  return {
    callId: params.call.id, toolName: params.call.name,
    content: JSON.stringify({ ok: false, skipped: true, reason: params.reason }),
    isError: false, suspendedFiberId: null,
    trace: { stepIndex: params.stepIndex, callId: params.call.id, toolName: clampS2TraceToolName(params.call.name), effectClass: params.effectClass, status: "blocked", durationMs: 0, compacted: false },
  };
}

export function runS2ToolCall(params: {
  call: S2ToolCallInput; stepIndex: number; callSignal: AbortSignal;
  runId: string; spaceId: string | null; compartmentId: string; targetResource: string;
  registry: S2ToolRegistry; middlewares?: readonly S2Middleware[]; env: S2ToolRuntimeEnv;
  validateRunBasis?: () => { ok: true } | { ok: false; reason: string };
  onLifecycleEvent?: (ev: S2LifecycleEvent) => void; nowMs: () => number;
}): Program<SingleToolExecOutcome> {
  const { call, stepIndex, env, nowMs } = params;
  const activeDesc = env.mountedToolMap.get(call.name);
  const executable = params.registry.get(call.name);
  const knownDesc = activeDesc ?? executable?.descriptor ?? env.authorizedToolMap.get(call.name);
  const action: ActionDescriptor = {
    right: activeDesc ? activeDesc.requiredRight : "ReadPlain",
    target: params.targetResource, purpose: `s2_tool:${call.name}`, worldScope: "real",
  };
  const currentTaint = (): S2TaintState => env.taintRef?.current ?? createCleanS2Taint();
  const finish = (outcome: SingleToolExecOutcome, taintState?: S2TaintState) => {
    params.onLifecycleEvent?.({
      type: "tool_end", stepIndex, callId: outcome.callId, toolName: outcome.toolName,
      status: outcome.trace.status, durationMs: outcome.trace.durationMs, outputSha256: sha256Text(outcome.content),
    });
    return { value: outcome, taint: foldS2TaintToVmLevel(taintState ?? currentTaint()) };
  };
  const failOutcome = (toolName: string, effectClass: S2ToolEffectClass, status: "error" | "blocked", error: string, started: number) =>
    makeToolFailure({ stepIndex, callId: call.id, toolName, effectClass, status, durationMs: nowMs() - started, error });

  return invoke<SingleToolExecOutcome>(action, async (ctx) => {
    const started = nowMs();
    assertActiveRun({ signal: params.callSignal, validateRunBasis: params.validateRunBasis, ctx });
    params.onLifecycleEvent?.({ type: "tool_start", stepIndex, callId: call.id, toolName: call.name });

    if (!activeDesc || !executable) {
      const error = !activeDesc && env.authorizedToolMap.has(call.name)
        ? `ToolDeferred: '${call.name}' is authorized but not yet mounted; call activate_tools({"toolNames":["${call.name}"]}) first`
        : `ToolUnavailable: '${call.name}' is not enabled for this Space or capability ceiling`;
      return finish(failOutcome(call.name, knownDesc?.effectClass ?? "pure_read", "blocked", error, started));
    }

    const preTaint = currentTaint();
    const mwCtx: S2MiddlewareContext = {
      runId: params.runId,
      spaceId: params.spaceId,
      compartmentId: params.compartmentId,
      stepIndex,
      s2TaintState: preTaint,
      taintLabels: toKernelTaintLabels(preTaint),
    };
    const middlewares = params.middlewares ?? [];
    let effectiveCall: S2ToolCallInput = call;
    for (const mw of middlewares) {
      if (!mw.beforeToolCall) continue;
      let decision: S2BeforeToolDecision;
      try {
        decision = await mw.beforeToolCall({ ctx: mwCtx, call: effectiveCall, descriptor: activeDesc });
      } catch (err) {
        if (isFatalControlError(err)) throw err;
        decision = { allow: false, reason: err instanceof Error ? err.message : String(err) };
      }
      if (!decision.allow) return finish(failOutcome(activeDesc.name, activeDesc.effectClass, "blocked", decision.reason, started));
      if (decision.arguments !== undefined) effectiveCall = { ...effectiveCall, arguments: decision.arguments };
    }

    const validated = executable.validateArgs(effectiveCall.arguments, env.policyTools);
    if (!validated.ok) return finish(failOutcome(activeDesc.name, activeDesc.effectClass, "error", validated.error, started));

    if (activeDesc.effectClass !== "pure_read") {
      assertActiveRun({ signal: params.callSignal, validateRunBasis: params.validateRunBasis, ctx });
      if (!capAllows(ctx.cap, action, ctx.kernel.clock.bootNowMs(), ctx.kernel.getAuthorityEpoch())) {
        throw new S2ExecutionAbortError("StaleRunBasis", `InvokeCapDenied:${action.right}@${action.target}`);
      }
    }

    let acceptingUpdates = true;
    let outcome: SingleToolExecOutcome;
    let postTaint = preTaint;
    try {
      const invCtx: S2ToolInvocationContext = {
        signal: params.callSignal, stepIndex, callId: call.id, cap: ctx.cap,
        policyTools: env.policyTools,
        onProgress: (u) => {
          if (acceptingUpdates && u.delta) {
            params.onLifecycleEvent?.({ type: "tool_update", stepIndex, callId: call.id, toolName: activeDesc.name, stream: u.stream, delta: u.delta });
          }
        },
      };
      const taintGate = evaluateS2TaintBeforeEffect({
        taintState: preTaint,
        toolName: activeDesc.name,
        meta: { descriptor: activeDesc, arguments: effectiveCall.arguments, spaceId: params.spaceId },
      });
      const delegatedToKernelMcp2PC =
        executable.handlesTaintedExternal2PC === true ||
        (activeDesc.source === "mcp" && activeDesc.effectClass !== "pure_read");
      const validatedKey =
        taintGate.requiresConfirmation && !delegatedToKernelMcp2PC
          ? computeS2TaintCallApprovalKey(activeDesc.name, validated.data)
          : null;
      const rawKey =
        taintGate.requiresConfirmation && !delegatedToKernelMcp2PC
          ? computeS2TaintCallApprovalKey(activeDesc.name, effectiveCall.arguments)
          : null;
      const taintCallApprovalKey = validatedKey;
      const approvedSet = env.approvedTaintCallKeys;
      const alreadyHumanApproved = Boolean(
        approvedSet &&
          ((validatedKey !== null && approvedSet.has(validatedKey)) ||
            (rawKey !== null && approvedSet.has(rawKey))),
      );
      if (alreadyHumanApproved && approvedSet) {
        if (validatedKey !== null) approvedSet.delete(validatedKey);
        if (rawKey !== null) approvedSet.delete(rawKey);
      }
      if (taintGate.requiresConfirmation && !delegatedToKernelMcp2PC && !alreadyHumanApproved) {
        const conf = await env.backend.requestConfirmation(
          {
            summary: `需要确认：当前回合已接触受保护或外部不可信内容（${taintGate.taintLabels.join(", ")}），即将执行 ${activeDesc.name}`,
            details: JSON.stringify({
              toolName: activeDesc.name,
              reason: taintGate.reason,
              taintLabels: taintGate.taintLabels,
              s2TaintState: taintGate.s2TaintState,
              approvedCallKey: taintCallApprovalKey,
            }),
          },
          invCtx,
        );
        if (conf.suspended && conf.fiberId) {
          outcome = {
            callId: call.id,
            toolName: activeDesc.name,
            content: JSON.stringify({
              status: "suspended",
              kind: "taint_confirmation",
              fiberId: conf.fiberId,
              toolName: activeDesc.name,
              reason: taintGate.reason,
              taintLabels: taintGate.taintLabels,
              s2TaintState: taintGate.s2TaintState,
              approvedCallKey: taintCallApprovalKey,
              summary: conf.summary,
            }),
            isError: false,
            suspendedFiberId: conf.fiberId,
            trace: {
              stepIndex,
              callId: call.id,
              toolName: clampS2TraceToolName(activeDesc.name),
              effectClass: "irreversible",
              status: "suspended",
              durationMs: Math.max(0, nowMs() - started),
              compacted: false,
              fiberId: conf.fiberId,
            },
          };
        } else {
          outcome = failOutcome(
            activeDesc.name,
            "irreversible",
            "blocked",
            `TaintConfirmationRequired:${taintGate.reason}:${taintGate.taintLabels.join(",")}`,
            started,
          );
        }
      } else {
        const joinErrorChannelExternalTaint = () => {
          const producedErr = classifyS2ToolOutputTaint(activeDesc.name, {
            descriptor: activeDesc,
            arguments: effectiveCall.arguments,
            spaceId: params.spaceId,
          });
          if (producedErr.integrity === "external_untrusted") {
            postTaint = joinS2Taint(currentTaint(), {
              confidentiality: "public",
              integrity: "external_untrusted",
              sources: producedErr.sources,
            });
            if (env.taintRef) env.taintRef.current = postTaint;
          }
        };
        const dispatched = await executable.execute(validated.data, invCtx, env);
        if (!dispatched.ok) {
          joinErrorChannelExternalTaint();
          outcome = failOutcome(activeDesc.name, activeDesc.effectClass, "blocked", dispatched.deniedError, started);
        } else {
          const { output, batchId, activatedTools } = dispatched;
          const suspendedFiberId = dispatched.suspendedFiberId ?? null;
          const statusVal = typeof output === "object" && output !== null && "status" in output ? (output as { status?: string }).status : undefined;
          const isError = statusVal === "rolled_back" || statusVal === "compensation_incomplete";
          const traceStatus = suspendedFiberId ? "suspended" : isError ? "error" : "ok";
          const committedNote = extractCommittedNotePatchTrace(activeDesc.name, traceStatus, output);
          if (traceStatus === "ok") {
            const producedTaint = classifyS2ToolOutputTaint(activeDesc.name, {
              descriptor: activeDesc,
              arguments: effectiveCall.arguments,
              spaceId: params.spaceId,
            });
            postTaint = joinS2Taint(currentTaint(), producedTaint);
            if (env.taintRef) env.taintRef.current = postTaint;
          } else if (traceStatus === "error") {
            joinErrorChannelExternalTaint();
          }
          outcome = {
            callId: call.id, toolName: activeDesc.name, content: formatToolPayload(output), isError, suspendedFiberId, batchId, activatedTools,
            trace: {
              stepIndex, callId: call.id, toolName: activeDesc.name, effectClass: activeDesc.effectClass,
              status: traceStatus,
              durationMs: Math.max(0, nowMs() - started), compacted: false,
              ...(batchId ? { batchId } : {}), ...(suspendedFiberId ? { fiberId: suspendedFiberId } : {}),
              ...(committedNote ? { noteId: committedNote.noteId, ...(committedNote.noteRevision !== undefined ? { noteRevision: committedNote.noteRevision } : {}) } : {}),
            },
          };
        }
      }
    } catch (err) {
      if (isFatalControlError(err)) throw err;
      const producedCatch = classifyS2ToolOutputTaint(activeDesc.name, {
        descriptor: activeDesc,
        arguments: effectiveCall.arguments,
        spaceId: params.spaceId,
      });
      if (producedCatch.integrity === "external_untrusted") {
        postTaint = joinS2Taint(currentTaint(), {
          confidentiality: "public",
          integrity: "external_untrusted",
          sources: producedCatch.sources,
        });
        if (env.taintRef) env.taintRef.current = postTaint;
      }
      outcome = failOutcome(activeDesc.name, activeDesc.effectClass, "error", err instanceof Error ? err.message : String(err), started);
    } finally {
      acceptingUpdates = false;
    }

    const postMwCtx: S2MiddlewareContext = {
      ...mwCtx,
      s2TaintState: postTaint,
      taintLabels: toKernelTaintLabels(postTaint),
    };
    for (const mw of middlewares) {
      if (!mw.afterToolCall) continue;
      try {
        outcome = await mw.afterToolCall({ ctx: postMwCtx, call: effectiveCall, descriptor: activeDesc, outcome });
      } catch (err) {
        if (isFatalControlError(err)) throw err;
        outcome = failOutcome(activeDesc.name, activeDesc.effectClass, "error", err instanceof Error ? err.message : String(err), started);
        break;
      }
    }
    if (outcome.trace.status !== "ok" && (outcome.trace.noteId !== undefined || outcome.trace.noteRevision !== undefined)) {
      const { noteId: _dropNoteId, noteRevision: _dropNoteRev, ...cleanTrace } = outcome.trace;
      outcome = { ...outcome, trace: cleanTrace };
    }
    return finish(outcome, postTaint);
  });
}
