/**
 * Silan A3-2 S2 Detached Run Control, Double-Gate & Read-Only Sync API (`apps/web/src/api/s2RunApi.ts`):
 * - `POST /api/spaces/:id/s2/runs/:runId/stop` (with `"interrupted"` compat & honest legacy degradation)
 * - `GET /api/spaces/:id/s2/runs/:runId` (pure read-only run truth projection; zero replay/mutation)
 * - Reusable double-gate (`client dev opt-in` && `bootstrap.health.detachedRunsEnabled === true` && owner personal space)
 * - Re-exports per-`QueryClient` cache, tracked-run registry & event bus (`s2RunStore.ts`) for `useThreadStream` / `useS2Decision`.
 */

import type { QueryClient } from "@tanstack/react-query";
import { queryKeys } from "../lib/queryKeys.ts";
import { useStreamStore, type StreamingTurnState } from "../stores/useStreamStore.ts";
import {
  getCachedConversationRuns,
  getCachedS2RunStatus,
  isDetachedRunTerminal,
  isDetachedRunWsEvent,
  isIncomingDetachedRunStale,
  listTrackedDetachedRuns,
  mergeDetachedRunViews,
  parseDetachedRunStatusView,
  preferFresherDetachedRun,
  publishConversationDetachedRuns,
  publishDetachedRunStatus,
  purgeShreddedRunCache,
  registerTrackedDetachedRun,
  s2ConversationRunsQueryKey,
  s2RunStatusQueryKey,
  subscribeS2RunStatusEvents,
  subscribeTrackedDetachedRuns,
  unregisterTrackedDetachedRun,
  type S2RunStatusSyncEvent,
  type S2RunSyncSource,
  type TrackedDetachedRunRef,
} from "./s2RunStore.ts";
import { silanClient } from "./silanClient.ts";
import { SilanApiError } from "./silanTransport.ts";
import type { DetachedRunStatusView } from "./silanWebLiveTypes.ts";
import type { JsonRequester } from "./workspaceApi.ts";
import type { WorkspaceBootstrapResponse, WorkspaceHealthSummary } from "./workspaceTypes.ts";

export {
  getCachedConversationRuns,
  getCachedS2RunStatus,
  isDetachedRunTerminal,
  isDetachedRunWsEvent,
  isIncomingDetachedRunStale,
  listTrackedDetachedRuns,
  mergeDetachedRunViews,
  parseDetachedRunStatusView,
  preferFresherDetachedRun,
  publishConversationDetachedRuns,
  publishDetachedRunStatus,
  purgeShreddedRunCache,
  registerTrackedDetachedRun,
  s2ConversationRunsQueryKey,
  s2RunStatusQueryKey,
  subscribeS2RunStatusEvents,
  subscribeTrackedDetachedRuns,
  unregisterTrackedDetachedRun,
  type S2RunStatusSyncEvent,
  type S2RunSyncSource,
  type TrackedDetachedRunRef,
};

export type S2StopRunState = "stop_requested" | "aborted" | "interrupted" | "completed" | "failed";
export type S2StopRunAbortReason = "user_stop" | "authority_revoked" | "shutdown" | "signal_aborted";
export type S2StopRunTarget = { spaceId: string; runId: string };

export type S2StopRunOutcome =
  | {
      supported: true;
      runId: string;
      spaceId: string;
      state: S2StopRunState;
      stopRequested: boolean;
      alreadyTerminal: boolean;
      attemptStatus?: string;
      abortReason?: S2StopRunAbortReason;
      stopReason?: string;
    }
  | {
      supported: false;
      reason: "legacy_daemon_http_404" | "legacy_daemon_http_405" | "legacy_daemon_http_501";
      status: 404 | 405 | 501;
    };

type RawStopS2RunResponse = {
  ok?: boolean;
  runId?: string;
  spaceId?: string;
  state?: string;
  stopRequested?: boolean;
  alreadyTerminal?: boolean;
  attemptStatus?: string;
  abortReason?: string;
  stopReason?: string;
};

const VALID_STOP_STATES = new Set<S2StopRunState>(["stop_requested", "aborted", "interrupted", "completed", "failed"]);
const VALID_ABORT_REASONS = new Set<S2StopRunAbortReason>(["user_stop", "authority_revoked", "shutdown", "signal_aborted"]);
const BOT_MENTION_RX =
  /(?:^|[\s([{"'（【《「，。！？；：、,:;!?])@([^\s@()[\]{}"'<>（）【】《》「」“”‘’，。！？；：、,:;!?]{1,64})/gu;
const enc = encodeURIComponent;

// ---------------------------------------------------------------------------
// 1. Double-Gate & Personal-Space Eligibility (default OFF; server + dev opt-in)
// ---------------------------------------------------------------------------

let devDetachedRunsClientOverride: boolean | null = null;

function readViteDevDetachedRunsFlag(): boolean {
  const env = (import.meta as ImportMeta & { env?: Record<string, unknown> }).env;
  if (!env || env.DEV !== true) return false;
  const raw = env.VITE_SILAN_DETACHED_RUNS;
  return raw === true || raw === "1" || raw === "true";
}

/** Explicit dev/test override for Web detached runs (`null` resets to default `false` / Vite dev env). */
export function setDetachedRunsClientOption(enabled: boolean | null): void {
  devDetachedRunsClientOverride = enabled;
}

export function isDetachedRunsClientOptionEnabled(explicit?: boolean): boolean {
  if (typeof explicit === "boolean") return explicit;
  if (devDetachedRunsClientOverride !== null) return devDetachedRunsClientOverride;
  return readViteDevDetachedRunsFlag();
}

export function isServerDetachedRunsEnabled(
  bootstrap?: { health?: Pick<WorkspaceHealthSummary, "detachedRunsEnabled"> } | null,
  explicit?: boolean,
): boolean {
  if (typeof explicit === "boolean") return explicit;
  return bootstrap?.health?.detachedRunsEnabled === true;
}

export type DetachedSessionCandidate = {
  authenticated?: boolean;
  principal?: string | null;
  isHuman?: boolean;
  spaceId?: string | null;
};

export function isIdentifiedUnrestrictedHumanSession(session?: DetachedSessionCandidate | null): boolean {
  if (!session) return false;
  if (session.authenticated === false || session.isHuman !== true) return false;
  if (session.spaceId !== null && session.spaceId !== undefined) return false;
  const principal = typeof session.principal === "string" ? session.principal.trim().toLowerCase() : "";
  return principal.length > 0 && principal !== "anonymous" && principal !== "unknown";
}

export type DetachedSpaceCandidate = {
  id: string;
  spaceKind?: "personal" | "shared";
  lifecycleState?: string;
  status?: string;
  archivedAtMs?: number | null;
};

export type DetachedBotCandidate = {
  id: string;
  name: string;
  handle: string;
  isMainBrain?: boolean;
};

export function promptTargetsRegisteredBot(prompt: string, bots: readonly DetachedBotCandidate[]): boolean {
  if (!prompt || bots.length === 0) return false;
  const candidates = bots.filter((b) => !b.isMainBrain);
  if (candidates.length === 0) return false;
  for (const match of prompt.matchAll(BOT_MENTION_RX)) {
    const raw = (match[1] ?? "").trim().replace(/[.…]+$/u, "");
    if (!raw) continue;
    const lower = raw.toLowerCase();
    for (const bot of candidates) {
      const handle = bot.handle.replace(/^@/, "").toLowerCase();
      if (handle === lower || bot.name.toLowerCase() === lower || bot.id === raw) return true;
    }
  }
  return false;
}

export type DetachedRunIneligibleReason =
  | "client_disabled"
  | "server_disabled"
  | "not_unrestricted_human"
  | "missing_space"
  | "space_not_found"
  | "non_personal_space"
  | "space_not_active"
  | "bot_turn"
  | "bot_mention"
  | "unsupported_harness"
  | "fallback_candidates";

export type DetachedRunEligibilityInput = {
  bootstrap?: Pick<WorkspaceBootstrapResponse, "health" | "session" | "spaces"> | null;
  queryClient?: Pick<QueryClient, "getQueryData">;
  clientEnabled?: boolean;
  serverEnabled?: boolean;
  session?: DetachedSessionCandidate | null;
  spaceId?: string | null;
  space?: DetachedSpaceCandidate | null;
  spaces?: readonly DetachedSpaceCandidate[];
  speaker?: { isRole: boolean } | null;
  targetBotId?: string | null;
  prompt?: string;
  bots?: readonly DetachedBotCandidate[];
  harness?: string;
  fallbackCandidates?: readonly unknown[];
};

export type DetachedRunEligibilityResult =
  | { eligible: true }
  | { eligible: false; reason: DetachedRunIneligibleReason };

/**
 * Reusable fail-closed double-gate for detached runs (shared by turn dispatch, re-entry sync, and downstream `useS2Decision`).
 * Requires: client dev opt-in === true AND server `bootstrap.health.detachedRunsEnabled === true` AND verified
 * unrestricted human owner AND active personal space (and for turns: main agent, s2 harness, no `@Bot`, no failover).
 */
export function evaluatePersonalDetachedEligibility(input: DetachedRunEligibilityInput): DetachedRunEligibilityResult {
  if (!isDetachedRunsClientOptionEnabled(input.clientEnabled)) return { eligible: false, reason: "client_disabled" };
  const bootstrap =
    input.bootstrap !== undefined
      ? input.bootstrap
      : (input.queryClient?.getQueryData<WorkspaceBootstrapResponse>(queryKeys.workspaceBootstrap) ?? null);
  if (!isServerDetachedRunsEnabled(bootstrap, input.serverEnabled)) return { eligible: false, reason: "server_disabled" };
  const session = input.session !== undefined ? input.session : bootstrap?.session;
  if (!isIdentifiedUnrestrictedHumanSession(session)) return { eligible: false, reason: "not_unrestricted_human" };
  const spaceId = input.spaceId?.trim() ?? "";
  if (!spaceId) return { eligible: false, reason: "missing_space" };

  const space =
    (input.space && input.space.id === spaceId ? input.space : null) ??
    input.spaces?.find((s) => s.id === spaceId) ??
    bootstrap?.spaces?.find((s) => s.id === spaceId) ??
    null;
  if (!space) return { eligible: false, reason: "space_not_found" };
  if (space.spaceKind && space.spaceKind !== "personal") return { eligible: false, reason: "non_personal_space" };
  if (
    (space.lifecycleState && space.lifecycleState !== "active") ||
    (space.status && space.status !== "active") ||
    (space.archivedAtMs !== undefined && space.archivedAtMs !== null)
  ) {
    return { eligible: false, reason: "space_not_active" };
  }
  if (input.speaker?.isRole || input.targetBotId) return { eligible: false, reason: "bot_turn" };
  if (input.harness !== undefined && input.harness !== "s2") return { eligible: false, reason: "unsupported_harness" };
  if (input.fallbackCandidates && input.fallbackCandidates.length > 0) return { eligible: false, reason: "fallback_candidates" };
  if (input.prompt && input.bots && input.bots.length > 0 && promptTargetsRegisteredBot(input.prompt, input.bots)) {
    return { eligible: false, reason: "bot_mention" };
  }
  return { eligible: true };
}

export function isPersonalDetachedRunEnabled(input: DetachedRunEligibilityInput): boolean {
  return evaluatePersonalDetachedEligibility(input).eligible;
}

export function createDetachedClientRequestId(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") return `req_${globalThis.crypto.randomUUID()}`;
  return `req_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

// ---------------------------------------------------------------------------
// 2. Explicit Stop (`POST .../stop`) & Read-Only Run Status (`GET .../runs/:id`)
// ---------------------------------------------------------------------------

export function buildS2RunStopPath(spaceId: string, runId: string): string {
  return `/api/spaces/${enc(spaceId)}/s2/runs/${enc(runId)}/stop`;
}

export function buildS2RunStatusPath(spaceId: string, runId: string): string {
  return `/api/spaces/${enc(spaceId)}/s2/runs/${enc(runId)}`;
}

function isLegacyRouteUnsupportedError(err: SilanApiError): err is SilanApiError & { status: 404 | 405 | 501 } {
  if (err.status === 405 || err.status === 501) return true;
  if (err.status === 404) return err.code !== "RunNotFound" && err.code !== "SpaceNotFound";
  return false;
}

export async function stopS2Run(
  spaceId: string,
  runId: string,
  requester: JsonRequester = silanClient,
): Promise<S2StopRunOutcome> {
  const cleanSpaceId = spaceId.trim();
  const cleanRunId = runId.trim();
  if (!cleanSpaceId || !cleanRunId) throw new Error("InvalidStopTarget: spaceId and runId are required");
  try {
    const res = await requester.request<RawStopS2RunResponse>("POST", buildS2RunStopPath(cleanSpaceId, cleanRunId), {});
    if (typeof res.state !== "string" || !VALID_STOP_STATES.has(res.state as S2StopRunState)) {
      throw new Error("InvalidStopResponse: missing or unrecognized stop state");
    }
    const state = res.state as S2StopRunState;
    const abortReason =
      typeof res.abortReason === "string" && VALID_ABORT_REASONS.has(res.abortReason as S2StopRunAbortReason)
        ? (res.abortReason as S2StopRunAbortReason)
        : undefined;
    const stopReason = typeof res.stopReason === "string" && res.stopReason.trim() ? res.stopReason.trim() : undefined;
    return {
      supported: true,
      runId: typeof res.runId === "string" && res.runId ? res.runId : cleanRunId,
      spaceId: typeof res.spaceId === "string" && res.spaceId ? res.spaceId : cleanSpaceId,
      state,
      stopRequested: res.stopRequested === true,
      alreadyTerminal: res.alreadyTerminal === true || state !== "stop_requested",
      ...(typeof res.attemptStatus === "string" && res.attemptStatus ? { attemptStatus: res.attemptStatus } : {}),
      ...(abortReason ? { abortReason } : {}),
      ...(stopReason ? { stopReason } : {}),
    };
  } catch (err) {
    if (err instanceof SilanApiError && isLegacyRouteUnsupportedError(err)) {
      return { supported: false, reason: `legacy_daemon_http_${err.status}`, status: err.status };
    }
    throw err;
  }
}

export type StopTargetResolution =
  | { ok: true; spaceId: string; runId: string; matchesActiveStream: boolean }
  | {
      ok: false;
      reason:
        | "no_active_run"
        | "invalid_target"
        | "bot_turn_unsupported"
        | "no_space_scope"
        | "space_mismatch"
        | "non_personal_space"
        | "missing_run_id";
      matchesActiveStream: boolean;
    };

export function resolveStoppablePersonalRun(input: {
  streamKey: string | null;
  buffer: StreamingTurnState | undefined;
  inFlight: { spaceId: string | null; speaker: { isRole: boolean } } | null;
  spaces?: readonly { id: string; spaceKind?: "personal" | "shared" }[];
  explicitTarget?: S2StopRunTarget;
}): StopTargetResolution {
  const { streamKey, buffer, inFlight, spaces, explicitTarget } = input;
  const isNonPersonalSpace = (spaceId: string): boolean => {
    const found = spaces?.find((s) => s.id === spaceId);
    return Boolean(found && found.spaceKind && found.spaceKind !== "personal");
  };

  if (explicitTarget) {
    const spaceId = explicitTarget.spaceId.trim();
    const runId = explicitTarget.runId.trim();
    const matchesActiveStream = Boolean(
      inFlight && streamKey && buffer && !inFlight.speaker.isRole && inFlight.spaceId === spaceId && buffer.spaceId === spaceId && buffer.runId === runId,
    );
    if (!spaceId || !runId) return { ok: false, reason: "invalid_target", matchesActiveStream: false };
    if (isNonPersonalSpace(spaceId)) return { ok: false, reason: "non_personal_space", matchesActiveStream };
    return { ok: true, spaceId, runId, matchesActiveStream };
  }

  if (!inFlight) return { ok: false, reason: "no_active_run", matchesActiveStream: false };
  if (inFlight.speaker.isRole) return { ok: false, reason: "bot_turn_unsupported", matchesActiveStream: true };
  const spaceId = inFlight.spaceId?.trim() ?? "";
  if (!spaceId) return { ok: false, reason: "no_space_scope", matchesActiveStream: true };
  if (isNonPersonalSpace(spaceId)) return { ok: false, reason: "non_personal_space", matchesActiveStream: true };
  if (!streamKey || !buffer) return { ok: false, reason: "missing_run_id", matchesActiveStream: true };
  if (buffer.spaceId !== spaceId) return { ok: false, reason: "space_mismatch", matchesActiveStream: true };
  const runId = buffer.runId?.trim() ?? "";
  if (!runId) return { ok: false, reason: "missing_run_id", matchesActiveStream: true };
  return { ok: true, spaceId, runId, matchesActiveStream: true };
}

export function formatS2StopOutcomeMessage(
  result:
    | { kind: "server"; outcome: Extract<S2StopRunOutcome, { supported: true }> }
    | { kind: "legacy_degraded"; status: 404 | 405 | 501; detachedLocal: boolean }
    | { kind: "error"; detail: string; detachedLocal: boolean }
    | { kind: "local_detached"; reason: string },
): string {
  if (result.kind === "server") {
    const { state, abortReason } = result.outcome;
    if (state === "stop_requested") {
      return abortReason === "user_stop" ? "已发送停止请求，正在终止后续步骤" : "当前任务已在终止中（非本次点击触发）";
    }
    if (state === "aborted") {
      return abortReason === "user_stop" ? "已停止当前任务" : "当前任务已终止（非本次点击触发）";
    }
    if (state === "interrupted") return "当前任务此前已中断，未执行停止，请先核对已落盘产物，系统不会自动重放";
    if (state === "completed") return "当前任务已完成，未执行停止";
    return "当前任务已结束，未执行停止";
  }
  if (result.kind === "legacy_degraded") {
    return result.detachedLocal
      ? `当前服务版本不支持显式停止（HTTP ${result.status}），已断开本地流（兼容模式下断开连接可能中止任务，无法确认服务端状态）`
      : `当前服务版本不支持显式停止（HTTP ${result.status}），无法确认服务端状态`;
  }
  if (result.kind === "error") {
    return result.detachedLocal
      ? `停止请求未确认（${result.detail}），已断开本地流（兼容模式下断开连接可能中止任务）`
      : `停止请求失败（${result.detail}）`;
  }
  return "已断开本地流（兼容模式下断开连接可能中止生成，未发送服务端停止请求）";
}

export type ThreadStopRunResult =
  | { kind: "noop"; compatDisconnectMayAbort: false }
  | { kind: "local_detached"; reason: string; message: string; compatDisconnectMayAbort: true }
  | { kind: "server"; outcome: Extract<S2StopRunOutcome, { supported: true }>; message: string; compatDisconnectMayAbort: false }
  | { kind: "legacy_degraded"; outcome: Extract<S2StopRunOutcome, { supported: false }>; message: string; compatDisconnectMayAbort: boolean }
  | { kind: "error"; error: string; message: string; compatDisconnectMayAbort: boolean };

export async function executeThreadStopRun(params: {
  target?: S2StopRunTarget;
  inFlight: { spaceId: string | null; speaker: { isRole: boolean } } | null;
  streamKey: string | null;
  spaces?: readonly { id: string; spaceKind?: "personal" | "shared" }[];
  bufferOverride?: StreamingTurnState;
  requester?: JsonRequester;
  detachLocal: () => { abort: () => void; dispatchGen: number; sessionGen: number };
  isCurrentGen: (dispatchGen: number, sessionGen: number) => boolean;
  onNotice?: (message: string) => void;
}): Promise<ThreadStopRunResult> {
  const buffer = params.bufferOverride ?? (params.streamKey ? useStreamStore.getState().buffers[params.streamKey] : undefined);
  const resolved = resolveStoppablePersonalRun({
    streamKey: params.streamKey, buffer, inFlight: params.inFlight, spaces: params.spaces, explicitTarget: params.target,
  });

  if (!resolved.ok) {
    if (!resolved.matchesActiveStream) {
      if (params.target) {
        const message = `停止目标无效或不在支持范围内（${resolved.reason}）`;
        params.onNotice?.(message);
        return { kind: "error", error: resolved.reason, message, compatDisconnectMayAbort: false };
      }
      return { kind: "noop", compatDisconnectMayAbort: false };
    }
    const detached = params.detachLocal();
    detached.abort();
    const message = formatS2StopOutcomeMessage({ kind: "local_detached", reason: resolved.reason });
    if (params.isCurrentGen(detached.dispatchGen, detached.sessionGen)) params.onNotice?.(message);
    return { kind: "local_detached", reason: resolved.reason, message, compatDisconnectMayAbort: true };
  }

  // Send `POST /stop` BEFORE closing the SSE controller so compat daemons observe explicit `user_stop`.
  const detached = resolved.matchesActiveStream ? params.detachLocal() : null;
  const shouldEmitNotice = () => (detached ? params.isCurrentGen(detached.dispatchGen, detached.sessionGen) : true);

  try {
    const outcome = await stopS2Run(resolved.spaceId, resolved.runId, params.requester ?? silanClient);
    if (!outcome.supported) {
      const message = formatS2StopOutcomeMessage({ kind: "legacy_degraded", status: outcome.status, detachedLocal: detached !== null });
      if (shouldEmitNotice()) params.onNotice?.(message);
      return { kind: "legacy_degraded", outcome, message, compatDisconnectMayAbort: detached !== null };
    }
    const message = formatS2StopOutcomeMessage({ kind: "server", outcome });
    if (shouldEmitNotice()) params.onNotice?.(message);
    return { kind: "server", outcome, message, compatDisconnectMayAbort: false };
  } catch (err) {
    const detail = err instanceof Error ? err.message : "未知错误";
    const message = formatS2StopOutcomeMessage({ kind: "error", detail, detachedLocal: detached !== null });
    if (shouldEmitNotice()) params.onNotice?.(message);
    return { kind: "error", error: detail, message, compatDisconnectMayAbort: detached !== null };
  } finally {
    detached?.abort();
  }
}

export type S2RunStatusReadResult =
  | { supported: true; run: DetachedRunStatusView }
  | {
      supported: false;
      reason: "legacy_daemon_http_404" | "legacy_daemon_http_405" | "detached_disabled_http_501";
      status: 404 | 405 | 501;
    };

/** Pure read-only fetch for `GET /api/spaces/:id/s2/runs/:runId` (never mutates, never replays). */
export async function getS2RunStatus(
  spaceId: string,
  runId: string,
  requester: JsonRequester = silanClient,
): Promise<S2RunStatusReadResult> {
  const cleanSpaceId = spaceId.trim();
  const cleanRunId = runId.trim();
  if (!cleanSpaceId || !cleanRunId) throw new Error("InvalidRunStatusTarget: spaceId and runId are required");
  try {
    const raw = await requester.request<unknown>("GET", buildS2RunStatusPath(cleanSpaceId, cleanRunId));
    const parsed = parseDetachedRunStatusView(raw);
    if (!parsed || parsed.spaceId !== cleanSpaceId || parsed.runId !== cleanRunId) {
      throw new Error("InvalidRunStatusResponse: malformed or mismatched detached run status");
    }
    return { supported: true, run: parsed };
  } catch (err) {
    if (err instanceof SilanApiError && isLegacyRouteUnsupportedError(err)) {
      return {
        supported: false,
        reason: err.status === 501 ? "detached_disabled_http_501" : `legacy_daemon_http_${err.status}`,
        status: err.status,
      };
    }
    throw err;
  }
}

export type RefreshS2RunStatusResult =
  | { ok: true; run: DetachedRunStatusView }
  | { ok: false; skipped: true; reason: DetachedRunIneligibleReason }
  | { ok: false; unsupported: Extract<S2RunStatusReadResult, { supported: false }> }
  | { ok: false; shredded: true; error: SilanApiError }
  | { ok: false; error: unknown };

const inFlightRunRefreshByClient = new WeakMap<QueryClient, Map<string, Promise<RefreshS2RunStatusResult>>>();

function getInFlightRefreshMap(qc: QueryClient): Map<string, Promise<RefreshS2RunStatusResult>> {
  let map = inFlightRunRefreshByClient.get(qc);
  if (!map) { map = new Map(); inFlightRunRefreshByClient.set(qc, map); }
  return map;
}

/** Single-flight, on-demand, pure read-only refresh for `GET /api/spaces/:id/s2/runs/:runId`. */
export async function refreshS2RunStatusReadOnly(
  qc: QueryClient,
  params: {
    spaceId: string;
    runId: string;
    source: S2RunSyncSource;
    requester?: JsonRequester;
    gate?: DetachedRunEligibilityInput;
  },
): Promise<RefreshS2RunStatusResult> {
  const spaceId = params.spaceId.trim();
  const runId = params.runId.trim();
  if (!spaceId || !runId) return { ok: false, error: new Error("InvalidRunStatusTarget") };
  if (params.gate) {
    const check = evaluatePersonalDetachedEligibility({ ...params.gate, spaceId, queryClient: params.gate.queryClient ?? qc });
    if (!check.eligible) return { ok: false, skipped: true, reason: check.reason };
  }
  const flightKey = `${spaceId}\0${runId}`;
  const inFlight = getInFlightRefreshMap(qc);
  const existing = inFlight.get(flightKey);
  if (existing) return existing;

  const promise = (async (): Promise<RefreshS2RunStatusResult> => {
    try {
      const res = await getS2RunStatus(spaceId, runId, params.requester ?? silanClient);
      if (!res.supported) return { ok: false, unsupported: res };
      const published = publishDetachedRunStatus(qc, res.run, params.source);
      return { ok: true, run: published };
    } catch (err) {
      if (err instanceof SilanApiError && (err.status === 410 || /CompartmentShredded/i.test(`${err.code} ${err.message}`))) {
        purgeShreddedRunCache(qc, spaceId, params.source, runId);
        return { ok: false, shredded: true, error: err };
      }
      return { ok: false, error: err };
    } finally {
      inFlight.delete(flightKey);
    }
  })();

  inFlight.set(flightKey, promise);
  return promise;
}
