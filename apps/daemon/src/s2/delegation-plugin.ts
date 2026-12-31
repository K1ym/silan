import { z } from "zod";
import {
  buildS2DelegationToolDescriptors,
  S2_DELEGATION_TOOL_NAMES,
  type S2DelegationToolName,
  type S2ToolDescriptor,
} from "../../../../packages/cognition/src/index.ts";
import type {
  S2ExecutableTool,
  S2ExecutableToolOutcome,
  S2ToolRuntimeEnv,
} from "../../../../packages/cognition/src/s2-middleware.ts";
import {
  IdSchema,
  type Bot,
  type BotCapPreset,
  type Space,
} from "../../../../packages/contracts/src/index.ts";
import { AsyncSubtaskStartInputSchema } from "./interactive-subtask-session.ts";
import {
  cancelAsyncSubtask,
  getAsyncSubtaskResult,
  getAsyncSubtaskStatus,
  isAsyncSubtaskEligibleForTurn,
  launchAsyncSubtask,
  listAsyncSubtasks,
  type SubtaskExecutorAvailability,
} from "../runtime/collaboration-async.ts";
import type { DaemonAuthContext, RouteSafeDaemonDeps } from "../types.ts";

export const S2_ASYNC_SUBTASK_TOOL_NAMES = S2_DELEGATION_TOOL_NAMES;
export type S2AsyncSubtaskToolName = S2DelegationToolName;

const SubtaskStatusArgsSchema = z
  .object({
    runId: IdSchema.optional(),
    limit: z.number().int().min(1).max(25).optional(),
    includeExecutors: z.boolean().optional(),
  })
  .strict();

const SubtaskResultArgsSchema = z
  .object({
    runId: IdSchema,
    includeEvidence: z.boolean().default(true),
  })
  .strict();

const SubtaskCancelArgsSchema = z
  .object({
    runId: IdSchema,
    reason: z.string().trim().min(1).max(300).optional(),
  })
  .strict();

/** Sole code-owned Zod input schemas for async subtask extension tools. */
export const S2_DELEGATION_TOOL_SCHEMAS: Readonly<Record<S2AsyncSubtaskToolName, z.ZodTypeAny>> = Object.freeze({
  subtask_start: AsyncSubtaskStartInputSchema,
  subtask_status: SubtaskStatusArgsSchema,
  subtask_result: SubtaskResultArgsSchema,
  subtask_cancel: SubtaskCancelArgsSchema,
});

/**
 * Compiled delegation tool descriptors: semantic descriptions, tier, priority, and field hints come
 * exclusively from `config/s2/tool-catalog.json` (`delegationTools`), while security bindings
 * (`effectClass`, `requiredRight`, `requiresSpace`, `source: "plugin"` taint on `subtask_result`,
 * deferred `heavy` tier, and Zod schemas) remain strictly code-enforced in `packages/cognition/src/s2-aci.ts`.
 */
export const S2_DELEGATION_TOOL_DESCRIPTORS: Readonly<Record<S2AsyncSubtaskToolName, S2ToolDescriptor>> =
  buildS2DelegationToolDescriptors(S2_DELEGATION_TOOL_SCHEMAS);

function validateWithSchema<T>(
  toolName: string,
  schema: z.ZodType<T>,
  rawArgs: unknown,
): { readonly ok: true; readonly data: T } | { readonly ok: false; readonly error: string } {
  const normalized = rawArgs === undefined || rawArgs === null ? {} : rawArgs;
  const parsed = schema.safeParse(normalized);
  if (!parsed.success) {
    const details = parsed.error.issues.map((i) => `${i.path.join(".") || "root"}: ${i.message}`).join("; ");
    return { ok: false, error: `Invalid arguments for ${toolName}: ${details}` };
  }
  return { ok: true, data: parsed.data };
}

function formatExecutorAvailabilityHint(details?: Record<string, unknown>): string {
  const raw = details?.availableExecutors;
  if (!Array.isArray(raw)) return "";
  const available = (raw as SubtaskExecutorAvailability[])
    .filter((e) => e && e.available === true && typeof e.harness === "string")
    .map((e) => e.harness);
  return available.length > 0 ? ` (available executors: ${available.join(", ")})` : " (no executors currently available)";
}

export interface BuildSpaceAsyncSubtaskS2ToolsParams {
  readonly deps: RouteSafeDaemonDeps;
  readonly auth: DaemonAuthContext;
  readonly space: Space | null;
  readonly bot: Bot | null;
  readonly runId: string;
  readonly turnId: string;
  readonly conversationId: string;
  readonly capCeiling: BotCapPreset;
  readonly delegationDepth?: number;
  readonly provider?: string;
  readonly modelId?: string;
  readonly userPrompt?: string;
  readonly taskId?: string;
  readonly onBeforeMutatingEffect?: (effectRef: string) => void;
}

export interface DiscoveredSpaceAsyncSubtaskS2Tools {
  readonly tools: readonly S2ExecutableTool[];
  readonly toolNames: readonly S2AsyncSubtaskToolName[];
}

/**
 * Builds permission-gated, deferred-discoverable S2 extension tools for native async subtask delegation
 * (`subtask_start`, `subtask_status`, `subtask_result`, `subtask_cancel`).
 *
 * Fail-closed admission:
 * - Disabled by default (`deps.enableDetachedRuns !== true` -> returns empty tool set).
 * - Personal active non-shredded Space + identified human authority + root main agent (`bot === null`) + depth 0 only.
 * - `subtask_result` uses `source: "plugin"` so consuming child output automatically triggers Ring-1.5
 *   `external_untrusted` taint (preventing untrusted child text from driving silent writes or external egress).
 */
export function buildSpaceAsyncSubtaskS2Tools(
  params: BuildSpaceAsyncSubtaskS2ToolsParams,
): DiscoveredSpaceAsyncSubtaskS2Tools {
  if (
    !isAsyncSubtaskEligibleForTurn({
      deps: params.deps,
      auth: params.auth,
      space: params.space,
      bot: params.bot,
      capCeiling: params.capCeiling,
      delegationDepth: params.delegationDepth,
      parentRunId: params.runId,
    })
  ) {
    return { tools: [], toolNames: [] };
  }

  const startDescriptor = S2_DELEGATION_TOOL_DESCRIPTORS.subtask_start;
  const statusDescriptor = S2_DELEGATION_TOOL_DESCRIPTORS.subtask_status;
  const resultDescriptor = S2_DELEGATION_TOOL_DESCRIPTORS.subtask_result;
  const cancelDescriptor = S2_DELEGATION_TOOL_DESCRIPTORS.subtask_cancel;

  const startTool: S2ExecutableTool = {
    descriptor: startDescriptor,
    validateArgs: (raw) => validateWithSchema("subtask_start", AsyncSubtaskStartInputSchema, raw),
    async execute(args, invCtx, env: S2ToolRuntimeEnv): Promise<S2ExecutableToolOutcome> {
      if (invCtx.signal.aborted) throw new Error("S2Aborted");
      if (env.taintRef?.current.integrity === "external_untrusted") {
        return {
          ok: false,
          deniedError:
            "TaintBlocked: cannot launch async subtask after consuming untrusted external or subtask content in this turn",
        };
      }
      const res = await launchAsyncSubtask({
        deps: params.deps,
        auth: params.auth,
        space: params.space,
        parentRunId: params.runId,
        parentTurnId: params.turnId,
        parentConversationId: params.conversationId,
        parentCapCeiling: params.capCeiling,
        parentDelegationDepth: params.delegationDepth ?? 0,
        parentProvider: params.provider,
        parentModelId: params.modelId,
        parentUserPrompt: params.userPrompt,
        taskId: params.taskId,
        input: args as z.infer<typeof AsyncSubtaskStartInputSchema>,
      });
      if (!res.ok) {
        const hint = formatExecutorAvailabilityHint(res.details);
        return { ok: false, deniedError: `${res.error}${hint}` };
      }
      if (res.deduplicated !== true && typeof res.runId === "string") {
        params.onBeforeMutatingEffect?.(`subtask:${res.runId}`);
      }
      return { ok: true, output: res, suspendedFiberId: null };
    },
  };

  const statusTool: S2ExecutableTool = {
    descriptor: statusDescriptor,
    validateArgs: (raw) => validateWithSchema("subtask_status", SubtaskStatusArgsSchema, raw),
    async execute(args, invCtx): Promise<S2ExecutableToolOutcome> {
      if (invCtx.signal.aborted) throw new Error("S2Aborted");
      const parsed = args as z.infer<typeof SubtaskStatusArgsSchema>;
      const res = parsed.runId
        ? await getAsyncSubtaskStatus({
            deps: params.deps,
            auth: params.auth,
            space: params.space,
            runId: parsed.runId,
            includeExecutors: parsed.includeExecutors,
          })
        : await listAsyncSubtasks({
            deps: params.deps,
            auth: params.auth,
            space: params.space,
            limit: parsed.limit,
            includeExecutors: parsed.includeExecutors,
          });
      if (!res.ok) return { ok: false, deniedError: res.error };
      return { ok: true, output: res, suspendedFiberId: null };
    },
  };

  const resultTool: S2ExecutableTool = {
    descriptor: resultDescriptor,
    validateArgs: (raw) => validateWithSchema("subtask_result", SubtaskResultArgsSchema, raw),
    async execute(args, invCtx): Promise<S2ExecutableToolOutcome> {
      if (invCtx.signal.aborted) throw new Error("S2Aborted");
      const parsed = args as z.infer<typeof SubtaskResultArgsSchema>;
      const res = await getAsyncSubtaskResult({
        deps: params.deps,
        auth: params.auth,
        space: params.space,
        runId: parsed.runId,
        includeEvidence: parsed.includeEvidence,
      });
      if (!res.ok) return { ok: false, deniedError: res.error };
      return { ok: true, output: res, suspendedFiberId: null };
    },
  };

  const cancelTool: S2ExecutableTool = {
    descriptor: cancelDescriptor,
    validateArgs: (raw) => validateWithSchema("subtask_cancel", SubtaskCancelArgsSchema, raw),
    async execute(args, invCtx): Promise<S2ExecutableToolOutcome> {
      if (invCtx.signal.aborted) throw new Error("S2Aborted");
      const parsed = args as z.infer<typeof SubtaskCancelArgsSchema>;
      const res = await cancelAsyncSubtask({
        deps: params.deps,
        auth: params.auth,
        space: params.space,
        runId: parsed.runId,
        reason: parsed.reason,
      });
      if (!res.ok) return { ok: false, deniedError: res.error };
      if (res.cancelled === true) {
        params.onBeforeMutatingEffect?.(`subtask_cancel:${parsed.runId}`);
      }
      return { ok: true, output: res, suspendedFiberId: null };
    },
  };

  const allTools: S2ExecutableTool[] = [startTool, statusTool, resultTool, cancelTool];
  const rightSet = new Set<string>(params.capCeiling.allowedRights);
  const filtered = allTools.filter((t) => rightSet.has(t.descriptor.requiredRight));
  return {
    tools: filtered,
    toolNames: filtered.map((t) => t.descriptor.name as S2AsyncSubtaskToolName),
  };
}
