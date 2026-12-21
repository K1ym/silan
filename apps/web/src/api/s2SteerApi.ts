/**
 * Silan v0.5.5 S2 Mid-Run Steering & Follow-Up API Client (`apps/web/src/api/s2SteerApi.ts`):
 * - POST /api/spaces/:id/s2/runs/:runId/steer      (Space run steering)
 * - POST /api/bots/:id/s2/runs/:runId/steer        (Bot 1v1 run steering)
 * - POST /api/spaces/:id/s2/runs/:runId/follow-up  (Space run follow-up)
 * - POST /api/bots/:id/s2/runs/:runId/follow-up    (Bot 1v1 run follow-up)
 *
 * Gracefully degrades on HTTP 404 / 405 / 501 from older daemons without throwing.
 */

import { silanClient } from "./silanClient.ts";
import { SilanApiError } from "./silanTransport.ts";
import type { JsonRequester } from "./workspaceApi.ts";
import { redactAllSecrets } from "../lib/promptHelpers.ts";
import type { S2QueueDrainMode, S2SteerOutcome } from "../lib/v055Contracts.ts";

export type S2RunTarget = {
  kind: "space" | "bot";
  id: string;
};

export interface S2RunQueueBody {
  message: string;
  mode?: S2QueueDrainMode;
}

type RawSteerResponse = {
  queued?: boolean;
  queueDepth?: number;
  detail?: string;
};

const enc = encodeURIComponent;

function buildS2RunActionPath(target: S2RunTarget, runId: string, action: "steer" | "follow-up"): string {
  const scope = target.kind === "bot" ? "bots" : "spaces";
  return `/api/${scope}/${enc(target.id)}/s2/runs/${enc(runId)}/${action}`;
}

async function postS2RunQueueMessage(
  target: S2RunTarget,
  runId: string,
  action: "steer" | "follow-up",
  body: S2RunQueueBody,
  requester: JsonRequester,
): Promise<S2SteerOutcome> {
  const path = buildS2RunActionPath(target, runId, action);
  const payload = body.mode ? { message: body.message, mode: body.mode } : { message: body.message };
  try {
    const res = await requester.request<RawSteerResponse>("POST", path, payload);
    return {
      supported: true,
      queued: res.queued !== false,
      ...(typeof res.queueDepth === "number" ? { queueDepth: res.queueDepth } : {}),
      ...(typeof res.detail === "string" && res.detail ? { detail: res.detail } : {}),
    };
  } catch (err) {
    if (err instanceof SilanApiError && (err.status === 404 || err.status === 405 || err.status === 501)) {
      return { supported: false, reason: `legacy_daemon_http_${err.status}` };
    }
    throw err;
  }
}

export function steerS2Run(
  target: S2RunTarget,
  runId: string,
  body: S2RunQueueBody,
  requester: JsonRequester = silanClient,
): Promise<S2SteerOutcome> {
  return postS2RunQueueMessage(target, runId, "steer", body, requester);
}

export function followUpS2Run(
  target: S2RunTarget,
  runId: string,
  body: S2RunQueueBody,
  requester: JsonRequester = silanClient,
): Promise<S2SteerOutcome> {
  return postS2RunQueueMessage(target, runId, "follow-up", body, requester);
}

export function scrubSteerMessageFixpoint(raw: string): { cleaned: string; redactedCount: number } {
  let cleaned = raw;
  let redactedCount = 0;
  for (let pass = 0; pass < 5; pass += 1) {
    const res = redactAllSecrets(cleaned);
    if (res.redactedCount === 0) break;
    cleaned = res.cleaned;
    redactedCount += res.redactedCount;
  }
  return { cleaned, redactedCount };
}

export async function dispatchS2SteerForPrompt(
  target: S2RunTarget | null,
  runId: string | null,
  message: string,
  mode?: S2QueueDrainMode,
  requester: JsonRequester = silanClient,
): Promise<{ queued: boolean; unsupported?: boolean; detail?: string }> {
  if (!runId || !target) return { queued: false, detail: "当前对话暂不支持运行中插话" };
  const { cleaned, redactedCount } = scrubSteerMessageFixpoint(message.trim());
  if (!cleaned.trim()) {
    return {
      queued: false,
      detail: redactedCount > 0 ? "检测到疑似明文凭据，已阻止插话发送" : "请输入插话内容",
    };
  }
  try {
    const outcome = await steerS2Run(target, runId, { message: cleaned, mode }, requester);
    if (!outcome.supported) return { queued: false, unsupported: true, detail: "当前宿主版本暂不支持运行中插话" };
    return { queued: outcome.queued, detail: outcome.detail };
  } catch (err) {
    return { queued: false, detail: err instanceof Error ? err.message : "运行中插话发送失败" };
  }
}
