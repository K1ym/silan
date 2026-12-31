import { z } from "zod";
import {
  BotHarnessSchema,
  EXPLICIT_TURN_SPEND_CAP_MAX_USD,
  IdSchema,
} from "../../../../packages/contracts/src/index.ts";
import type { DaemonAuthContext, RouteSafeDaemonDeps } from "../types.ts";

export const AsyncSubtaskTargetRefSchema = z
  .object({ kind: z.enum(["note", "file"]), ref: z.string().trim().min(1).max(1024) })
  .strict();

export const AsyncSubtaskStartInputSchema = z
  .object({
    goal: z.string().trim().min(1).max(2000),
    brief: z.string().trim().min(1).max(4000).optional(),
    executor: BotHarnessSchema.optional(),
    botId: IdSchema.optional(),
    provider: z.string().trim().min(1).max(64).optional(),
    modelId: z.string().trim().min(1).max(128).optional(),
    targetRefs: z.array(AsyncSubtaskTargetRefSchema).max(16).optional(),
    allowWorkspaceRead: z.boolean().default(true),
    includeVerbatimUserWords: z.boolean().default(false),
    allowQueue: z.boolean().default(true),
    maxCostUsd: z.number().finite().min(0.001).max(EXPLICIT_TURN_SPEND_CAP_MAX_USD).nullable().optional(),
    idempotencyKey: z.string().trim().min(1).max(128).optional(),
  })
  .strict();
export type AsyncSubtaskStartInput = z.infer<typeof AsyncSubtaskStartInputSchema>;
export type AsyncSubtaskStartRawInput = z.input<typeof AsyncSubtaskStartInputSchema>;

const supervisedInteractiveSpaces = new WeakMap<object, Set<string>>();
const supervisedInteractiveRuns = new WeakMap<object, Set<string>>();

/**
 * Marks a Space / live parent S2 run as actively supervised in an interactive Web/Desktop session
 * (cookie-authenticated or hosted webDistDir session), allowing in-session supervised `subtask_*`
 * delegation without requiring background detached DDL.
 */
export function registerSupervisedInteractiveSubtaskContext(
  deps: Pick<RouteSafeDaemonDeps, "store">,
  params: { readonly spaceId: string; readonly runId?: string },
): void {
  let spaces = supervisedInteractiveSpaces.get(deps.store);
  if (!spaces) {
    spaces = new Set<string>();
    supervisedInteractiveSpaces.set(deps.store, spaces);
  }
  spaces.add(params.spaceId);

  if (params.runId) {
    let runs = supervisedInteractiveRuns.get(deps.store);
    if (!runs) {
      runs = new Set<string>();
      supervisedInteractiveRuns.set(deps.store, runs);
    }
    runs.add(params.runId);
  }
}

export function isSupervisedInteractiveSubtaskAllowed(
  deps: Pick<RouteSafeDaemonDeps, "store" | "enableDetachedRuns"> &
    Partial<Pick<RouteSafeDaemonDeps, "webDistDir" | "activeS2RunAborts">>,
  params?: {
    readonly auth?: DaemonAuthContext;
    readonly spaceId?: string | null;
    readonly parentRunId?: string | null;
  },
): boolean {
  if (deps.enableDetachedRuns === true) return true;
  if (Boolean(deps.webDistDir)) return true;
  if (params?.auth?.authMethod === "cookie") return true;
  if (params?.parentRunId && supervisedInteractiveRuns.get(deps.store)?.has(params.parentRunId)) {
    return true;
  }
  if (params?.spaceId && supervisedInteractiveSpaces.get(deps.store)?.has(params.spaceId)) {
    return true;
  }
  return false;
}
