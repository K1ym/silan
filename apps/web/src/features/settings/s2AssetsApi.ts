/**
 * Ring-2 Thin Client & Safe Full-Policy Merge Helpers for S2 Externalized Assets & Soft Harness Policy:
 * - GET  /api/settings/s2-assets
 * - POST /api/settings/s2-assets/reload
 * - PUT  /api/settings/s2-policy
 *
 * Gracefully degrades on HTTP 404 (older daemon) and 503 (registry unavailable).
 * Never sends partial PUT payloads — always deep-clones the full loaded snapshot and patches only modified fields.
 */

import { silanClient } from "@/api/silanClient";
import { SilanApiError } from "@/api/silanTransport";
import type { JsonRequester } from "@/api/workspaceApi";
import {
  S2_HARD_KERNEL_CEILINGS,
  type S2AssetsSnapshot,
  type S2QueueDrainMode,
  type S2SoftHarnessPolicy,
} from "@/lib/v055Contracts";

export interface S2SoftPolicyPatch {
  maxToolSteps?: number;
  maxRetries?: number;
  steeringMode?: S2QueueDrainMode;
  followUpMode?: S2QueueDrainMode;
}

export type S2AssetsFetchResult =
  | { available: true; snapshot: S2AssetsSnapshot }
  | { available: false; status: number; reason: string };

export type S2AssetsReloadResult =
  | { available: true; ok: boolean; error?: string; versionSeq?: number }
  | { available: false; status: number; reason: string };

export type S2PolicySaveResult =
  | { available: true; ok: boolean; policy?: S2SoftHarnessPolicy; error?: string }
  | { available: false; status: number; reason: string };

const VALID_MODES: ReadonlySet<S2QueueDrainMode> = new Set(["all", "one-at-a-time"]);

function deepClonePolicy(policy: S2SoftHarnessPolicy): S2SoftHarnessPolicy {
  if (typeof structuredClone === "function") {
    return structuredClone(policy);
  }
  return JSON.parse(JSON.stringify(policy)) as S2SoftHarnessPolicy;
}

/**
 * Deep-clones the full loaded `S2SoftHarnessPolicy` (preserving `scopedOverrides`, `folding`,
 * `compaction`, `routing`, `tools`, `retry.baseDelayMs/maxDelayMs`, etc.) and patches only the
 * user-modified soft harness fields so `PUT /api/settings/s2-policy` never wipes disk state.
 */
export function cloneAndPatchS2Policy(
  base: S2SoftHarnessPolicy,
  patch: S2SoftPolicyPatch,
): S2SoftHarnessPolicy {
  const next = deepClonePolicy(base);
  if (patch.maxToolSteps !== undefined) next.loop.maxToolSteps = patch.maxToolSteps;
  if (patch.steeringMode !== undefined) next.loop.steeringMode = patch.steeringMode;
  if (patch.followUpMode !== undefined) next.loop.followUpMode = patch.followUpMode;
  if (patch.maxRetries !== undefined) next.retry.maxRetries = patch.maxRetries;
  return next;
}

/** Validates soft policy against hard kernel ceilings (`S2_HARD_KERNEL_CEILINGS`) and invariants. */
export function validateS2SoftPolicy(policy: S2SoftHarnessPolicy): string | null {
  const steps = policy.loop.maxToolSteps;
  if (!Number.isInteger(steps) || steps < 1 || steps > S2_HARD_KERNEL_CEILINGS.absoluteMaxToolSteps) {
    return `单轮最大工具步数须为 1–${S2_HARD_KERNEL_CEILINGS.absoluteMaxToolSteps} 之间的整数`;
  }
  const retries = policy.retry.maxRetries;
  if (!Number.isInteger(retries) || retries < 0 || retries > S2_HARD_KERNEL_CEILINGS.absoluteMaxRetries) {
    return `失败重试次数须为 0–${S2_HARD_KERNEL_CEILINGS.absoluteMaxRetries} 之间的整数`;
  }
  if (!VALID_MODES.has(policy.loop.steeringMode)) {
    return "运行中插话排队方式无效";
  }
  if (!VALID_MODES.has(policy.loop.followUpMode)) {
    return "后续追问排队方式无效";
  }
  if (
    !Number.isInteger(policy.retry.baseDelayMs) ||
    !Number.isInteger(policy.retry.maxDelayMs) ||
    policy.retry.baseDelayMs < 100 ||
    policy.retry.baseDelayMs > policy.retry.maxDelayMs ||
    policy.retry.maxDelayMs > S2_HARD_KERNEL_CEILINGS.absoluteMaxRetryDelayMs
  ) {
    return `重试退避间隔须为整数且满足 100 <= baseDelayMs <= maxDelayMs <= ${S2_HARD_KERNEL_CEILINGS.absoluteMaxRetryDelayMs}ms`;
  }
  return null;
}

function unavailableFromError(err: unknown): { available: false; status: number; reason: string } | null {
  if (err instanceof SilanApiError && (err.status === 404 || err.status === 503 || err.status === 403)) {
    const reason = err.status === 404
      ? "当前本地后台版本暂未提供 S2 软策略配置接口"
      : err.status === 503
        ? "本地后台未启用 S2 资产注册表"
        : "当前会话无权访问 S2 策略配置";
    return { available: false, status: err.status, reason };
  }
  return null;
}

export async function fetchS2Assets(requester: JsonRequester = silanClient): Promise<S2AssetsFetchResult> {
  try {
    const snapshot = await requester.request<S2AssetsSnapshot>("GET", "/api/settings/s2-assets");
    return { available: true, snapshot };
  } catch (err) {
    const fallback = unavailableFromError(err);
    if (fallback) return fallback;
    throw err;
  }
}

export async function reloadS2Assets(requester: JsonRequester = silanClient): Promise<S2AssetsReloadResult> {
  try {
    const res = await requester.request<{ ok: boolean; error?: string; versionSeq?: number }>(
      "POST",
      "/api/settings/s2-assets/reload",
      {},
    );
    return { available: true, ok: Boolean(res.ok), error: res.error, versionSeq: res.versionSeq };
  } catch (err) {
    const fallback = unavailableFromError(err);
    if (fallback) return fallback;
    throw err;
  }
}

export async function saveS2Policy(
  policy: S2SoftHarnessPolicy,
  requester: JsonRequester = silanClient,
): Promise<S2PolicySaveResult> {
  const validationError = validateS2SoftPolicy(policy);
  if (validationError) {
    return { available: true, ok: false, error: validationError };
  }
  try {
    const res = await requester.request<{ ok: boolean; policy?: S2SoftHarnessPolicy; error?: string }>(
      "PUT",
      "/api/settings/s2-policy",
      policy,
    );
    return { available: true, ok: Boolean(res.ok), policy: res.policy, error: res.error };
  } catch (err) {
    const fallback = unavailableFromError(err);
    if (fallback) return fallback;
    throw err;
  }
}
