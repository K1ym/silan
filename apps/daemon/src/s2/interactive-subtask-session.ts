import type { DaemonAuthContext, RouteSafeDaemonDeps } from "../types.ts";

const supervisedInteractiveSpaces = new WeakMap<object, Set<string>>();
const supervisedInteractiveRuns = new WeakMap<object, Set<string>>();

/**
 * Marks a Space / live parent S2 run as actively supervised in an interactive session
 * (e.g. SSE `stream: true` chat turn or cookie-authenticated Web/Desktop session),
 * allowing in-session supervised `subtask_*` delegation without requiring background detached DDL.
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
