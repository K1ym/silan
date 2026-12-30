import crypto from "node:crypto";
import type { ActionDescriptor, CapToken, Microkernel, Right } from "../../kernel/src/index.ts";
import type { ExecContext } from "../../vm/src/index.ts";
import {
  S2_HARD_KERNEL_CEILINGS,
  type S2ExecutionTrace,
  type S2PromptBundle,
  type S2SoftHarnessPolicy,
  type S2ToolCallTrace,
} from "../../contracts/src/index.ts";
import type {
  S2ToolBackend, S2ToolDescriptor,
} from "./s2-aci.ts";
import type { S2ChunkFolder, S2FoldableHistoryEntry } from "./s2-folding.ts";
import type { S2Middleware, S2ToolRegistry } from "./s2-middleware.ts";
import type { S2PromptModelInfo, S2PromptWorkspaceSummary } from "./s2-prompt.ts";
import type { S2RecoveryAdapter } from "./s2-recovery.ts";
import type { S2DeliveredQueuedMessage, S2MessageQueue, S2QueuedMessage } from "./s2-steering.ts";

export const S2_DEFAULT_MAX_TOOL_STEPS = 12;
export const S2_HARD_MAX_TOOL_STEPS = S2_HARD_KERNEL_CEILINGS.absoluteMaxToolSteps;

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
  role: "system" | "user" | "assistant" | "toolResult";
  content: string;
  sections?: Record<string, string | null>;
  toolsAdded?: readonly S2ToolDescriptor[];
  toolsRemoved?: ReadonlyArray<{ name: string }>;
  toolCalls?: readonly S2ToolCallInput[];
  toolCallId?: string;
  toolName?: string;
  isError?: boolean;
  timestampMs?: number;
  producerBotId?: string | null;
  producerCompartmentId?: string | null;
  contributingBotIds?: readonly string[];
  contributingCompartmentIds?: readonly string[];
  isCurrentTurn?: boolean;
}

export type S2LifecycleEvent =
  | { readonly type: "step_start"; readonly stepIndex: number }
  | { readonly type: "step_end"; readonly stepIndex: number; readonly toolCallCount: number }
  | { readonly type: "tool_start"; readonly stepIndex: number; readonly callId: string; readonly toolName: string }
  | {
      readonly type: "tool_update";
      readonly stepIndex: number;
      readonly callId: string;
      readonly toolName: string;
      readonly stream: "stdout" | "stderr" | "progress";
      readonly delta: string;
    }
  | {
      readonly type: "tool_end";
      readonly stepIndex: number;
      readonly callId: string;
      readonly toolName: string;
      readonly status: "ok" | "error" | "blocked" | "suspended";
      readonly durationMs: number;
      readonly outputSha256: string;
    }
  | {
      readonly type: "steering_delivered";
      readonly stepIndex: number;
      readonly count: number;
      readonly preview: string;
    }
  | {
      readonly type: "followup_delivered";
      readonly stepIndex: number;
      readonly count: number;
      readonly preview: string;
    }
  | {
      readonly type: "s2_status";
      readonly kind: "retry" | "compaction" | "steering" | "followup";
      readonly detail: string;
      readonly attempt?: number;
      readonly maxAttempts?: number;
    };

export interface S2ModelStepResult {
  readonly text: string;
  readonly thinking: string;
  readonly toolCalls: readonly S2ToolCallInput[];
  readonly stopReason: string;
  readonly usage?: {
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly cacheReadTokens: number;
    readonly cacheWriteTokens: number;
  };
}

export interface S2ModelStepInput {
  readonly stepIndex: number;
  readonly history: readonly S2HistoryMessage[];
  /** Currently mounted tools for this step (`[]` on final wrap-up step). */
  readonly tools: readonly S2ToolDescriptor[];
  /** Immutable step-0 mounted tool set so leading `SystemMessage` stays byte-identical across steps (KV cache safe). */
  readonly initialTools: readonly S2ToolDescriptor[];
  /** Current effective system sections (post any `activate_tools` deltas). */
  readonly systemSections: Readonly<Record<string, string>>;
  /** Immutable step-0 system sections so leading `SystemMessage` stays byte-identical across steps (KV cache safe). */
  readonly initialSystemSections: Readonly<Record<string, string>>;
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
  /** Legacy alias for `authorizedToolNames`. */
  readonly allowedToolNames?: readonly string[];
  /** Full authorized tool set for this Space/Bot ceiling (never pruned by lightweight routing). */
  readonly authorizedToolNames?: readonly string[];
  /** Optional initial subset of `authorizedToolNames` mounted on step 0; remaining tools stay deferred for `activate_tools`. */
  readonly initialMountedToolNames?: readonly string[];
  /** When true, non-S2 tool calls (e.g., legacy single-turn tool names) exit cleanly to the caller fallback. */
  readonly passthroughNonS2ToolCalls?: boolean;
  readonly initialHistory: readonly S2HistoryMessage[];
  /** Run-scoped locked soft policy snapshot. */
  readonly policy?: S2SoftHarnessPolicy;
  /** Run-scoped locked prompt bundle snapshot. */
  readonly promptBundle?: S2PromptBundle;
  readonly promptBundleHash?: string;
  readonly policyHash?: string;
  readonly modelInfo?: S2PromptModelInfo;
  readonly workspaceSummary?: S2PromptWorkspaceSummary;
  /** Frozen Space instructions loaded & scrubbed once at run start. */
  readonly spaceInstructions?: string;
  readonly extraGuidelines?: readonly string[];
  readonly extraSections?: Readonly<Record<string, string>>;
  readonly maxToolSteps?: number;
  readonly chunkSteps?: number;
  readonly softInlineTokenCeiling?: number;
  readonly targetTokens?: number;
  readonly signal?: AbortSignal;
  readonly validateRunBasis?: () => { ok: true } | { ok: false; reason: string };
  /** Wave S2-W2 Target #3: Optional live steering & follow-up message queue. */
  readonly steerQueue?: S2MessageQueue;
  readonly getSteeringMessages?: () => Promise<readonly S2QueuedMessage[]> | readonly S2QueuedMessage[];
  readonly getFollowUpMessages?: () => Promise<readonly S2QueuedMessage[]> | readonly S2QueuedMessage[];
  /** Wave S2-W2 Target #6: Optional recovery adapter (pi-ai classifier + LLM compaction summarizer + budget hook). */
  readonly recovery?: S2RecoveryAdapter;
  /** Wave S2-W3 Target #8: Optional pluggable tool registry (defaults to builtin 10 tools) & middleware chain. */
  readonly toolRegistry?: S2ToolRegistry;
  readonly middlewares?: readonly S2Middleware[];
  /** Wave S2-W3 Target #7: Optional pre-hydrated conversation ToolResultVault entries for cross-turn/resume recall. */
  readonly initialVaultEntries?: ReadonlyArray<{
    readonly resultId: string;
    readonly toolName: string;
    readonly rawContent: string;
    readonly inlineContent: string;
    readonly compacted: boolean;
    readonly totalChars: number;
    readonly totalLines: number;
    readonly recordedAtMs: number;
  }>;
  readonly onLifecycleEvent?: (ev: S2LifecycleEvent) => void;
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
  readonly vaultEntries?: Array<{
    resultId: string;
    toolName: string;
    rawContent: string;
    inlineContent: string;
    compacted: boolean;
    totalChars: number;
    totalLines: number;
    recordedAtMs: number;
  }>;
  readonly mountedToolNames?: string[];
  readonly authorizedToolNames?: string[];
  readonly pendingToolCallId?: string | null;
  readonly pendingToolName?: string | null;
  /** Actually-delivered `/steer` and `/follow-up` user messages recorded from the queue in delivery order. */
  readonly deliveredQueuedMessages?: readonly S2DeliveredQueuedMessage[];
}

export interface SingleToolExecOutcome {
  readonly callId: string;
  readonly toolName: string;
  readonly content: string;
  readonly isError: boolean;
  readonly suspendedFiberId: string | null;
  readonly batchId?: string;
  readonly activatedTools?: readonly S2ToolDescriptor[];
  readonly trace: S2ToolCallTrace;
}

export function sha256Text(text: string): string {
  return crypto.createHash("sha256").update(text).digest("hex");
}

export function isFatalControlError(err: unknown): boolean {
  if (err instanceof S2ExecutionAbortError) return true;
  if (!(err instanceof Error)) return false;
  if (err.name === "AbortError" || err.name === "BudgetExceededError") return true;
  return /^(FiberCancelled|FuelExhausted|InvokeCapDenied|ClockRollbackTrap|StaleRunBasis|S2Aborted|SecretLeakBlocked|BudgetExceeded|SpendBudgetExceeded)/.test(
    err.message,
  );
}

export function assertActiveRun(params: {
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

export function formatToolPayload(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export function sliceUtf16Safe(input: string, maxLen: number): string {
  if (input.length <= maxLen) return input;
  let end = maxLen;
  if (end > 0) {
    const code = input.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  }
  return input.slice(0, end);
}

export function clampS2TraceToolName(name: string): string {
  const trimmed = name.trim();
  if (trimmed.length === 0) return "unknown_tool";
  return sliceUtf16Safe(trimmed, 64).trim() || "unknown_tool";
}

export function makeToolFailure(params: {
  stepIndex: number;
  callId: string;
  toolName: string;
  effectClass: "pure_read" | "reversible" | "irreversible";
  status: "error" | "blocked";
  durationMs: number;
  error: string;
}): SingleToolExecOutcome {
  const safeName = clampS2TraceToolName(params.toolName);
  return {
    callId: params.callId,
    toolName: params.toolName,
    content: JSON.stringify({ ok: false, error: params.error }),
    isError: true,
    suspendedFiberId: null,
    trace: {
      stepIndex: params.stepIndex,
      callId: params.callId,
      toolName: safeName,
      effectClass: params.effectClass,
      status: params.status,
      durationMs: Math.max(0, params.durationMs),
      compacted: false,
    },
  };
}

export function buildTightenedS2Cap(
  parentCap: CapToken,
  allowedRights: readonly Right[],
  spaceId: string | null,
): Omit<CapToken, "parentId"> {
  const permitted = new Set<Right>(allowedRights);
  permitted.add("ReadPlain");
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

export function computeS2VmFuel(maxToolSteps: number, maxFollowUpTurns: number): number {
  return Math.min(
    S2_HARD_KERNEL_CEILINGS.absoluteMaxVmFuel,
    Math.max(64, (maxToolSteps + maxFollowUpTurns) * 20),
  );
}

export function buildTruncatedToolCallOutcome(params: {
  stepIndex: number;
  call: S2ToolCallInput;
  effectClass: "pure_read" | "reversible" | "irreversible";
}): SingleToolExecOutcome {
  const content = JSON.stringify({
    ok: false,
    error: "TruncatedToolCallOutputLimit",
    toolName: params.call.name,
    message:
      "Tool call arguments were truncated because model output reached the maxTokens limit and were NOT executed. Shorten arguments or split into smaller steps and resend.",
  });
  return {
    callId: params.call.id,
    toolName: params.call.name,
    content,
    isError: true,
    suspendedFiberId: null,
    trace: {
      stepIndex: params.stepIndex,
      callId: params.call.id,
      toolName: clampS2TraceToolName(params.call.name),
      effectClass: params.effectClass,
      status: "error",
      durationMs: 0,
      compacted: false,
    },
  };
}

export function applyActivateToolsRequest(params: {
  toolNames: readonly string[];
  mountedToolMap: Map<string, S2ToolDescriptor>;
  mountedTools: S2ToolDescriptor[];
  authorizedToolMap: ReadonlyMap<string, S2ToolDescriptor>;
}):
  | { ok: false; denied: string[] }
  | { ok: true; added: S2ToolDescriptor[]; alreadyMounted: string[]; denied: string[] } {
  const added: S2ToolDescriptor[] = [];
  const alreadyMounted: string[] = [];
  const denied: string[] = [];
  for (const name of params.toolNames) {
    if (params.mountedToolMap.has(name)) {
      alreadyMounted.push(name);
    } else {
      const candidate = params.authorizedToolMap.get(name);
      if (candidate) {
        params.mountedToolMap.set(candidate.name, candidate);
        params.mountedTools.push(candidate);
        added.push(candidate);
      } else {
        denied.push(name);
      }
    }
  }
  if (added.length === 0 && alreadyMounted.length === 0 && denied.length > 0) {
    return { ok: false, denied };
  }
  return { ok: true, added, alreadyMounted, denied };
}

export function recordTruncatedToolStep(params: {
  stepIndex: number;
  modelOut: S2ModelStepResult;
  rawCalls: readonly S2ToolCallInput[];
  history: S2HistoryMessage[];
  toolTraces: S2ToolCallTrace[];
  resolveEffectClass: (name: string) => "pure_read" | "reversible" | "irreversible";
  onLifecycleEvent?: (ev: S2LifecycleEvent) => void;
  nowMs: () => number;
}): void {
  params.history.push({
    role: "assistant",
    content: params.modelOut.text,
    toolCalls: params.rawCalls,
    timestampMs: params.nowMs(),
  });
  for (const call of params.rawCalls) {
    params.onLifecycleEvent?.({ type: "tool_start", stepIndex: params.stepIndex, callId: call.id, toolName: call.name });
    const outcome = buildTruncatedToolCallOutcome({
      stepIndex: params.stepIndex,
      call,
      effectClass: params.resolveEffectClass(call.name),
    });
    params.onLifecycleEvent?.({
      type: "tool_end",
      stepIndex: params.stepIndex,
      callId: outcome.callId,
      toolName: outcome.toolName,
      status: outcome.trace.status,
      durationMs: outcome.trace.durationMs,
      outputSha256: sha256Text(outcome.content),
    });
    params.history.push({
      role: "toolResult",
      toolCallId: outcome.callId,
      toolName: outcome.toolName,
      content: outcome.content,
      isError: true,
      timestampMs: params.nowMs(),
    });
    params.toolTraces.push(outcome.trace);
  }
}

const MAX_REJECTED_TOOL_CALL_ARGS_CHARS = 8_192;

export function recordToolBatchOutcomes(params: {
  stepIndex: number;
  outcomes: readonly SingleToolExecOutcome[];
  folder: S2ChunkFolder;
  history: S2HistoryMessage[];
  toolTraces: S2ToolCallTrace[];
  batchIds: string[];
  nowMs: () => number;
}): { suspendedFiberId: string | null; newlyActivatedAll: S2ToolDescriptor[] } {
  const assistantHistoryIdx = params.history.length - 1;
  const assistantMsg = assistantHistoryIdx >= 0 ? params.history[assistantHistoryIdx] : undefined;
  if (assistantMsg && assistantMsg.role === "assistant" && assistantMsg.toolCalls && assistantMsg.toolCalls.length > 0) {
    const failedCallIds = new Set(params.outcomes.filter((o) => o.isError).map((o) => o.callId));
    if (failedCallIds.size > 0) {
      let mutated = false;
      const scrubbedCalls = assistantMsg.toolCalls.map((c) => {
        if (!failedCallIds.has(c.id)) return c;
        const rawJson = formatToolPayload(c.arguments);
        if (rawJson.length <= MAX_REJECTED_TOOL_CALL_ARGS_CHARS) return c;
        mutated = true;
        return {
          ...c,
          arguments: {
            _rejectedOversizedArguments: true,
            originalChars: rawJson.length,
            preview: sliceUtf16Safe(rawJson, 512),
          },
        };
      });
      if (mutated) {
        params.history[assistantHistoryIdx] = { ...assistantMsg, toolCalls: scrubbedCalls };
      }
    }
  }

  let suspendedFiberId: string | null = null;
  const newlyActivatedAll: S2ToolDescriptor[] = [];
  for (const out of params.outcomes) {
    const historyIndex = params.history.length;
    const stored = params.folder.recordOutput({
      callId: out.callId,
      toolName: out.toolName,
      content: out.content,
      stepIndex: params.stepIndex,
      historyIndex,
    });
    params.history.push({
      role: "toolResult",
      toolCallId: out.callId,
      toolName: out.toolName,
      content: stored.inlineContent,
      isError: out.isError,
      timestampMs: params.nowMs(),
    });
    params.toolTraces.push({ ...out.trace, vaultResultId: stored.resultId });
    if (out.batchId && !params.batchIds.includes(out.batchId)) {
      params.batchIds.push(out.batchId);
    }
    if (out.suspendedFiberId) suspendedFiberId = out.suspendedFiberId;
    if (out.activatedTools && out.activatedTools.length > 0) {
      newlyActivatedAll.push(...out.activatedTools);
    }
  }
  return { suspendedFiberId, newlyActivatedAll };
}

export function foldHistoryAtStepBoundary(params: {
  completedSteps: number;
  folder: S2ChunkFolder;
  history: S2HistoryMessage[];
  toolTraces: S2ToolCallTrace[];
  nowMs: number;
}): void {
  const foldRes = params.folder.maybeFoldAtBoundary({
    completedSteps: params.completedSteps,
    history: params.history,
    nowMs: params.nowMs,
  });
  if (foldRes.triggered) {
    const compactedSet = new Set(foldRes.compactedIds);
    for (const t of params.toolTraces) {
      if (t.vaultResultId && compactedSet.has(t.vaultResultId)) t.compacted = true;
    }
  }
}
