import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { normalizeBotHarness } from "../../../../packages/contracts/src/index.ts";
import type { ExecutorPort } from "../../../../packages/ports/src/executor/index.ts";
import {
  extractRetryAfterMs,
  mapModelErrorToPlainInfo,
  ModelTurnFailedError,
} from "../../../../packages/ports/src/model/index.ts";
import { z } from "zod";
import { readOptionalSafeAsset } from "../s2/space-instructions.ts";
import type { RouteSafeDaemonDeps } from "../types.ts";
import { EXTERNAL_CLI_HARNESSES } from "./executor-failover-runner.ts";
import { scrubSecretPatterns } from "./tools.ts";

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_POLICY_DIR = path.resolve(MODULE_DIR, "../../../../config/s2");
export const SUBTASK_ADMISSION_POLICY_FILENAME = "subtask-admission-policy.json";

/** Immutable OS/process safety hard ceilings — local config overrides can NEVER create unbounded concurrency. */
export const SUBTASK_ADMISSION_HARD_CEILINGS = Object.freeze({
  absoluteMaxGlobalInFlight: 64,
  absoluteMaxPerSpaceInFlight: 64,
  absoluteMaxExternalInFlight: 32,
  absoluteMaxGlobalPending: 128,
  absoluteMaxPerSpacePending: 64,
  absoluteMaxPendingAgeMs: 1_800_000,
  minDrainPollMs: 50,
  maxDrainPollMs: 10_000,
  absoluteMaxProviderCooldownMs: 300_000,
  absoluteMaxRateLimitRequeues: 4,
  absoluteMaxPolicyFileBytes: 16 * 1024,
  minRetryAfterMs: 250,
  maxRetryAfterMs: 60_000,
} as const);

const DEFAULT_QUEUE_POLICY = {
  enabled: true,
  maxGlobalPending: 32,
  maxPerSpacePending: 16,
  maxPendingAgeMs: 300_000,
  drainPollMs: 200,
  maxDrainPerTick: 8,
} as const;

const DEFAULT_PROVIDER_BACKPRESSURE_POLICY = {
  defaultCooldownMs: 2_000,
  maxCooldownMs: 60_000,
  consecutiveBackoffMultiplier: 2,
  consecutiveWindowMs: 60_000,
  maxRateLimitRequeues: 2,
} as const;

export const SubtaskAdmissionPolicySchema = z
  .object({
    schemaVersion: z.literal(1),
    bounds: z
      .object({
        /** Optional operator tightening ceilings; when omitted, admission scales elastically from trusted capacity up to hard ceilings. */
        maxGlobalInFlight: z.number().int().min(1).max(SUBTASK_ADMISSION_HARD_CEILINGS.absoluteMaxGlobalInFlight).optional(),
        maxPerSpaceInFlight: z.number().int().min(1).max(SUBTASK_ADMISSION_HARD_CEILINGS.absoluteMaxPerSpaceInFlight).optional(),
        maxExternalInFlight: z.number().int().min(1).max(SUBTASK_ADMISSION_HARD_CEILINGS.absoluteMaxExternalInFlight).optional(),
        minElasticFloor: z.number().int().min(0).max(4).default(1),
      })
      .strict(),
    host: z
      .object({
        inProcessSlotsPerCpu: z.number().finite().min(0.25).max(8),
        externalSlotsPerCpu: z.number().finite().min(0.25).max(4),
        inProcessWeight: z.number().finite().min(0.5).max(4),
        externalProcessWeight: z.number().finite().min(1).max(8),
        otherDaemonRunWeight: z.number().finite().min(0).max(2),
        minFreeMemMb: z.number().finite().min(64).max(32_768),
        memPerInProcessMb: z.number().finite().min(16).max(4096),
        memPerExternalProcessMb: z.number().finite().min(64).max(8192),
        elevatedLoadPerCpu: z.number().finite().min(0.2).max(10),
        highLoadPerCpu: z.number().finite().min(0.4).max(20),
        criticalLoadPerCpu: z.number().finite().min(0.8).max(40),
        highLoadScale: z.number().finite().min(0.05).max(1),
      })
      .strict(),
    fairness: z
      .object({
        contendedSpaceShareRatio: z.number().finite().min(0.1).max(1),
      })
      .strict(),
    budget: z
      .object({
        minUnitCostUsd: z.number().finite().min(0.0001).max(10),
        computeUnitsPerSubtask: z.number().finite().min(1).max(10_000),
        attentionUnitsPerSubtask: z.number().finite().min(1).max(100),
      })
      .strict(),
    backpressure: z
      .object({
        baseRetryAfterMs: z.number().int().min(SUBTASK_ADMISSION_HARD_CEILINGS.minRetryAfterMs).max(SUBTASK_ADMISSION_HARD_CEILINGS.maxRetryAfterMs),
        maxRetryAfterMs: z.number().int().min(SUBTASK_ADMISSION_HARD_CEILINGS.minRetryAfterMs).max(SUBTASK_ADMISSION_HARD_CEILINGS.maxRetryAfterMs),
      })
      .strict(),
    queue: z
      .object({
        enabled: z.boolean().default(DEFAULT_QUEUE_POLICY.enabled),
        maxGlobalPending: z
          .number()
          .int()
          .min(1)
          .max(SUBTASK_ADMISSION_HARD_CEILINGS.absoluteMaxGlobalPending)
          .optional(),
        maxPerSpacePending: z
          .number()
          .int()
          .min(1)
          .max(SUBTASK_ADMISSION_HARD_CEILINGS.absoluteMaxPerSpacePending)
          .optional(),
        maxPendingAgeMs: z
          .number()
          .int()
          .min(1_000)
          .max(SUBTASK_ADMISSION_HARD_CEILINGS.absoluteMaxPendingAgeMs)
          .default(DEFAULT_QUEUE_POLICY.maxPendingAgeMs),
        drainPollMs: z
          .number()
          .int()
          .min(SUBTASK_ADMISSION_HARD_CEILINGS.minDrainPollMs)
          .max(SUBTASK_ADMISSION_HARD_CEILINGS.maxDrainPollMs)
          .default(DEFAULT_QUEUE_POLICY.drainPollMs),
        maxDrainPerTick: z.number().int().min(1).max(32).default(DEFAULT_QUEUE_POLICY.maxDrainPerTick),
      })
      .strict()
      .default({ ...DEFAULT_QUEUE_POLICY }),
    providerBackpressure: z
      .object({
        defaultCooldownMs: z
          .number()
          .int()
          .min(SUBTASK_ADMISSION_HARD_CEILINGS.minRetryAfterMs)
          .max(SUBTASK_ADMISSION_HARD_CEILINGS.absoluteMaxProviderCooldownMs)
          .default(DEFAULT_PROVIDER_BACKPRESSURE_POLICY.defaultCooldownMs),
        maxCooldownMs: z
          .number()
          .int()
          .min(SUBTASK_ADMISSION_HARD_CEILINGS.minRetryAfterMs)
          .max(SUBTASK_ADMISSION_HARD_CEILINGS.absoluteMaxProviderCooldownMs)
          .default(DEFAULT_PROVIDER_BACKPRESSURE_POLICY.maxCooldownMs),
        consecutiveBackoffMultiplier: z
          .number()
          .finite()
          .min(1)
          .max(4)
          .default(DEFAULT_PROVIDER_BACKPRESSURE_POLICY.consecutiveBackoffMultiplier),
        consecutiveWindowMs: z
          .number()
          .int()
          .min(1_000)
          .max(600_000)
          .default(DEFAULT_PROVIDER_BACKPRESSURE_POLICY.consecutiveWindowMs),
        maxRateLimitRequeues: z
          .number()
          .int()
          .min(0)
          .max(SUBTASK_ADMISSION_HARD_CEILINGS.absoluteMaxRateLimitRequeues)
          .default(DEFAULT_PROVIDER_BACKPRESSURE_POLICY.maxRateLimitRequeues),
      })
      .strict()
      .default({ ...DEFAULT_PROVIDER_BACKPRESSURE_POLICY }),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (
      v.bounds.maxPerSpaceInFlight !== undefined &&
      v.bounds.maxGlobalInFlight !== undefined &&
      v.bounds.maxPerSpaceInFlight > v.bounds.maxGlobalInFlight
    ) {
      ctx.addIssue({ code: "custom", path: ["bounds", "maxPerSpaceInFlight"], message: "must be <= maxGlobalInFlight" });
    }
    if (
      v.bounds.maxExternalInFlight !== undefined &&
      v.bounds.maxGlobalInFlight !== undefined &&
      v.bounds.maxExternalInFlight > v.bounds.maxGlobalInFlight
    ) {
      ctx.addIssue({ code: "custom", path: ["bounds", "maxExternalInFlight"], message: "must be <= maxGlobalInFlight" });
    }
    if (v.bounds.maxPerSpaceInFlight !== undefined && v.bounds.minElasticFloor > v.bounds.maxPerSpaceInFlight) {
      ctx.addIssue({ code: "custom", path: ["bounds", "minElasticFloor"], message: "must be <= maxPerSpaceInFlight" });
    }
    if (!(v.host.elevatedLoadPerCpu < v.host.highLoadPerCpu && v.host.highLoadPerCpu < v.host.criticalLoadPerCpu)) {
      ctx.addIssue({ code: "custom", path: ["host", "highLoadPerCpu"], message: "requires elevatedLoadPerCpu < highLoadPerCpu < criticalLoadPerCpu" });
    }
    if (v.backpressure.baseRetryAfterMs > v.backpressure.maxRetryAfterMs) {
      ctx.addIssue({ code: "custom", path: ["backpressure", "baseRetryAfterMs"], message: "must be <= maxRetryAfterMs" });
    }
    if (
      v.queue.maxPerSpacePending !== undefined &&
      v.queue.maxGlobalPending !== undefined &&
      v.queue.maxPerSpacePending > v.queue.maxGlobalPending
    ) {
      ctx.addIssue({ code: "custom", path: ["queue", "maxPerSpacePending"], message: "must be <= maxGlobalPending" });
    }
    if (v.providerBackpressure.defaultCooldownMs > v.providerBackpressure.maxCooldownMs) {
      ctx.addIssue({
        code: "custom",
        path: ["providerBackpressure", "defaultCooldownMs"],
        message: "must be <= maxCooldownMs",
      });
    }
  });

export type SubtaskAdmissionPolicy = z.infer<typeof SubtaskAdmissionPolicySchema>;

export interface SubtaskExecutorAvailability {
  readonly harness: string;
  readonly available: boolean;
  readonly reason?: string;
  readonly requiresExternalBinary: boolean;
  readonly supportsToolCalls: boolean;
  readonly supportsStructuredOutput: boolean;
}

/** Probes registered `ExecutorRegistry` adapters via exact lookup + live `isAvailable()` (no assumptions, no silent fallback). */
export async function listSubtaskExecutorAvailability(deps: RouteSafeDaemonDeps): Promise<SubtaskExecutorAvailability[]> {
  const out: SubtaskExecutorAvailability[] = [];
  const seen = new Set<string>();
  for (const cap of deps.executorRegistry.listCapabilities()) {
    const harness = normalizeBotHarness(cap.harness);
    if (seen.has(harness)) continue;
    seen.add(harness);
    const adapter = deps.executorRegistry.getExact(harness);
    if (!adapter) continue;
    const base = {
      harness,
      requiresExternalBinary: adapter.capabilities.requiresExternalBinary,
      supportsToolCalls: adapter.capabilities.supportsToolCalls,
      supportsStructuredOutput: adapter.capabilities.supportsStructuredOutput,
    };
    const isExternal = EXTERNAL_CLI_HARNESSES.has(harness) || adapter.capabilities.requiresExternalBinary;
    if (isExternal && deps.disableExternalHarnesses) {
      out.push({ ...base, available: false, reason: "ExternalHarnessDisabled: external harnesses are disabled by daemon configuration" });
      continue;
    }
    try {
      const probe = await adapter.isAvailable();
      out.push({ ...base, available: probe.available === true, ...(probe.available !== true ? { reason: probe.reason ?? "Executor unavailable" } : {}) });
    } catch (err) {
      out.push({ ...base, available: false, reason: scrubSecretPatterns(err instanceof Error ? err.message : "Availability probe failed") });
    }
  }
  return out;
}

export async function resolveExactAvailableExecutor(
  deps: RouteSafeDaemonDeps,
  requestedHarness: string,
): Promise<
  | { readonly ok: true; readonly harness: string; readonly adapter: ExecutorPort }
  | { readonly ok: false; readonly status: 400 | 501 | 503; readonly code: "ExternalHarnessDisabled" | "ExecutorUnavailable"; readonly error: string; readonly availableExecutors: SubtaskExecutorAvailability[] }
> {
  const harness = normalizeBotHarness(requestedHarness);
  const availableExecutors = await listSubtaskExecutorAvailability(deps);
  const adapter = deps.executorRegistry.getExact(harness);
  if (!adapter) {
    return { ok: false, status: 400, code: "ExecutorUnavailable", error: `ExecutorUnavailable: executor '${harness}' is not registered (no silent fallback)`, availableExecutors };
  }
  const isExternal = EXTERNAL_CLI_HARNESSES.has(harness) || adapter.capabilities.requiresExternalBinary;
  if (isExternal && deps.disableExternalHarnesses) {
    return { ok: false, status: 501, code: "ExternalHarnessDisabled", error: `ExternalHarnessDisabled: executor '${harness}' is disabled (no silent fallback)`, availableExecutors };
  }
  const probe = await adapter.isAvailable().catch((err) => ({ available: false, reason: scrubSecretPatterns(err instanceof Error ? err.message : "Availability probe failed") }));
  if (!probe.available) {
    return { ok: false, status: 503, code: "ExecutorUnavailable", error: `ExecutorUnavailable: executor '${harness}' is unavailable (${probe.reason ?? "not installed"}) (no silent fallback)`, availableExecutors };
  }
  return { ok: true, harness, adapter };
}

export interface SubtaskHostMetrics {
  readonly cpuCount: number;
  readonly loadAvg1m: number;
  readonly availableMemMb: number;
  readonly totalMemMb: number;
  readonly processRssMb: number;
}

export type SubtaskSaturationReason =
  | "provider_rate_limited"
  | "queue_full"
  | "in_flight_budget_reserved"
  | "host_cpu_pressure"
  | "host_memory_pressure"
  | "kernel_compute_saturated"
  | "kernel_attention_saturated"
  | "external_executor_saturated"
  | "space_fair_share_saturated"
  | "space_capacity_saturated"
  | "host_capacity_saturated";

export interface ProviderCooldownSnapshot {
  readonly provider: string;
  readonly active: boolean;
  readonly remainingMs: number;
  readonly cooldownUntilMs: number;
  readonly consecutiveHits: number;
}

export interface ActiveSubtaskLease {
  readonly runId: string;
  readonly spaceId: string;
  readonly taskId?: string;
  readonly isExternalExecutor: boolean;
  readonly weight: number;
  readonly reservedMemMb: number;
  readonly reservedMaxCostUsd: number;
  readonly acquiredAtMs: number;
}

export type SubtaskAdmissionDecision =
  | {
      readonly ok: true;
      readonly lease: ActiveSubtaskLease;
      readonly clampedMaxCostUsd: number;
      readonly spaceActive: number;
      readonly spaceEffectiveLimit: number;
    }
  | {
      readonly ok: false;
      readonly status: 402 | 409 | 429;
      readonly code: "BudgetExhausted" | "IdempotencyKeyConflict" | "SubtaskCapacitySaturated";
      readonly error: string;
      readonly details: Record<string, unknown>;
    };

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
  }
  return value;
}

let cachedDefaultPolicy: SubtaskAdmissionPolicy | null = null;

/** Loads and validates the version-controlled default admission policy from `config/s2/subtask-admission-policy.json`. */
export function loadDefaultSubtaskAdmissionPolicy(): SubtaskAdmissionPolicy {
  if (cachedDefaultPolicy) return cachedDefaultPolicy;
  const loaded = readOptionalSafeAsset(
    DEFAULT_POLICY_DIR,
    SUBTASK_ADMISSION_POLICY_FILENAME,
    SUBTASK_ADMISSION_HARD_CEILINGS.absoluteMaxPolicyFileBytes,
  );
  if (!loaded.found) {
    throw new Error(`MissingSubtaskAdmissionPolicy: ${SUBTASK_ADMISSION_POLICY_FILENAME} not found under config/s2`);
  }
  cachedDefaultPolicy = deepFreeze(SubtaskAdmissionPolicySchema.parse(JSON.parse(loaded.text)));
  return cachedDefaultPolicy;
}

/**
 * Resolves layered admission policy (`config/s2/subtask-admission-policy.json` -> optional local
 * `<dataDir>/subtask-admission-policy.json` override). Corrupt, symlinked, or out-of-ceiling overrides
 * fail closed back to the validated repository default; callers can NEVER supply or override capacity.
 */
export function resolveSubtaskAdmissionPolicy(dataDir?: string): {
  readonly policy: SubtaskAdmissionPolicy;
  readonly source: "default" | "override";
} {
  const def = loadDefaultSubtaskAdmissionPolicy();
  if (!dataDir) return { policy: def, source: "default" };
  try {
    const ov = readOptionalSafeAsset(
      dataDir,
      SUBTASK_ADMISSION_POLICY_FILENAME,
      SUBTASK_ADMISSION_HARD_CEILINGS.absoluteMaxPolicyFileBytes,
    );
    if (!ov.found) return { policy: def, source: "default" };
    const parsed = SubtaskAdmissionPolicySchema.safeParse(JSON.parse(ov.text));
    if (!parsed.success) return { policy: def, source: "default" };
    return { policy: deepFreeze(parsed.data), source: "override" };
  } catch {
    return { policy: def, source: "default" };
  }
}

function readLinuxAvailableMemMb(): number | null {
  if (process.platform !== "linux") return null;
  try {
    const text = fs.readFileSync("/proc/meminfo", "utf8");
    const m = /^MemAvailable:\s+(\d+)\s+kB$/m.exec(text);
    if (!m) return null;
    const kb = Number(m[1]);
    return Number.isFinite(kb) && kb >= 0 ? kb / 1024 : null;
  } catch {
    return null;
  }
}

/** Combines OS memory with Node container-aware `process.availableMemory()` / `process.constrainedMemory()` safely. */
export function resolveEffectiveMemoryMb(signals: {
  readonly osTotalBytes: number;
  readonly osAvailableMb: number;
  readonly processAvailableBytes?: number | null;
  readonly processConstrainedBytes?: number | null;
}): { readonly totalMemMb: number; readonly availableMemMb: number } {
  const osTotalMb = Math.max(1, signals.osTotalBytes / (1024 * 1024));
  const constrainedBytes = signals.processConstrainedBytes;
  const totalMemMb =
    typeof constrainedBytes === "number" &&
    Number.isFinite(constrainedBytes) &&
    constrainedBytes > 0 &&
    constrainedBytes < signals.osTotalBytes
      ? constrainedBytes / (1024 * 1024)
      : osTotalMb;
  const osAvailMb = Math.max(0, Number.isFinite(signals.osAvailableMb) ? signals.osAvailableMb : 0);
  const procAvailBytes = signals.processAvailableBytes;
  const procAvailMb =
    typeof procAvailBytes === "number" &&
    Number.isFinite(procAvailBytes) &&
    procAvailBytes > 0 &&
    procAvailBytes <= totalMemMb * 1024 * 1024 * 1.05
      ? procAvailBytes / (1024 * 1024)
      : null;
  const availableMemMb = procAvailMb !== null ? Math.min(osAvailMb, procAvailMb) : Math.min(osAvailMb, totalMemMb);
  return { totalMemMb, availableMemMb };
}

/** Reads trusted OS + container-aware host capacity metrics (never caller-supplied). */
export function probeHostCapacityMetrics(): SubtaskHostMetrics {
  const rawCpus = typeof os.availableParallelism === "function" ? os.availableParallelism() : os.cpus().length;
  const cpuCount = Math.max(1, Number.isFinite(rawCpus) ? Math.floor(rawCpus) : 1);
  const load1 = os.loadavg()[0] ?? 0;
  const loadAvg1m = Number.isFinite(load1) && load1 >= 0 ? load1 : 0;
  const osTotalBytes = os.totalmem();
  const osAvailableMb = readLinuxAvailableMemMb() ?? Math.max(0, os.freemem() / (1024 * 1024));
  const procWithMem = process as typeof process & {
    availableMemory?: () => number;
    constrainedMemory?: () => number;
  };
  let processAvailableBytes: number | null = null;
  let processConstrainedBytes: number | null = null;
  try {
    if (typeof procWithMem.availableMemory === "function") processAvailableBytes = procWithMem.availableMemory();
  } catch { /* ignore on unsupported platforms */ }
  try {
    if (typeof procWithMem.constrainedMemory === "function") processConstrainedBytes = procWithMem.constrainedMemory();
  } catch { /* ignore on unsupported platforms */ }
  const { totalMemMb, availableMemMb } = resolveEffectiveMemoryMb({
    osTotalBytes,
    osAvailableMb,
    processAvailableBytes,
    processConstrainedBytes,
  });
  const processRssMb = Math.max(0, process.memoryUsage().rss / (1024 * 1024));
  return { cpuCount, loadAvg1m, availableMemMb, totalMemMb, processRssMb };
}

function sanitizeHostMetrics(raw: SubtaskHostMetrics): SubtaskHostMetrics {
  const cpuCount = Math.max(1, Number.isFinite(raw.cpuCount) ? Math.floor(raw.cpuCount) : 1);
  const loadAvg1m = Number.isFinite(raw.loadAvg1m) && raw.loadAvg1m >= 0 ? raw.loadAvg1m : 0;
  const totalMemMb = Number.isFinite(raw.totalMemMb) && raw.totalMemMb > 0 ? raw.totalMemMb : 1024;
  const availableMemMb = Number.isFinite(raw.availableMemMb) && raw.availableMemMb >= 0 ? raw.availableMemMb : 0;
  const processRssMb = Number.isFinite(raw.processRssMb) && raw.processRssMb >= 0 ? raw.processRssMb : 0;
  return { cpuCount, loadAvg1m, availableMemMb, totalMemMb, processRssMb };
}

const daemonSubtaskLeases = new WeakMap<object, Map<string, ActiveSubtaskLease>>();
const daemonProviderCooldowns = new WeakMap<
  object,
  Map<string, { cooldownUntilMs: number; lastHitAtMs: number; consecutiveHits: number }>
>();

const FATAL_BILLING_OR_QUOTA_RX =
  /\b(?:insufficient_quota|billing(?:_hard_limit)?|credit balance|monthly limit|usage limit|payment required)\b/i;

function normalizeProviderKey(provider: string): string {
  return provider.trim().toLowerCase();
}

function getProviderCooldownMap(
  deps: Pick<RouteSafeDaemonDeps, "activeCollaborationAborts">,
): Map<string, { cooldownUntilMs: number; lastHitAtMs: number; consecutiveHits: number }> {
  let map = daemonProviderCooldowns.get(deps.activeCollaborationAborts);
  if (!map) {
    map = new Map();
    daemonProviderCooldowns.set(deps.activeCollaborationAborts, map);
  }
  return map;
}

/**
 * Extracts a real provider HTTP 429 / Retry-After signal reusing the shared `packages/ports` error mapper
 * and header parser (never confuses fatal billing/quota exhaustion with transient 429 backpressure).
 */
export function extractProviderRateLimitSignal(
  err: unknown,
  provider?: string,
): { readonly status: 429; readonly retryAfterMs?: number } | null {
  const msg = err instanceof Error ? err.message : typeof err === "string" ? err : "";
  if (FATAL_BILLING_OR_QUOTA_RX.test(msg)) return null;
  if (err instanceof ModelTurnFailedError && err.isSpendError) return null;
  const mapped = mapModelErrorToPlainInfo(err, { provider });
  const is429Status =
    (err instanceof ModelTurnFailedError && err.status === 429) ||
    (err && typeof err === "object" && (err as { status?: unknown }).status === 429) ||
    mapped.httpStatus === 429;
  if (!is429Status && mapped.category !== "rate_limited") return null;
  const retryAfterMs =
    err instanceof ModelTurnFailedError && err.retryAfterMs !== undefined
      ? err.retryAfterMs
      : (mapped.retryAfterMs ?? extractRetryAfterMs(err));
  return {
    status: 429,
    ...(retryAfterMs !== undefined && Number.isFinite(retryAfterMs) && retryAfterMs >= 0
      ? { retryAfterMs: Math.floor(retryAfterMs) }
      : {}),
  };
}

/** Records a real provider 429 / Retry-After cooldown bound by externalized policy and hard safety ceilings. */
export function recordProviderRateLimit(
  deps: Pick<RouteSafeDaemonDeps, "activeCollaborationAborts" | "dataDir" | "nowMs">,
  provider: string,
  retryAfterMs?: number,
): ProviderCooldownSnapshot {
  const key = normalizeProviderKey(provider);
  const now = deps.nowMs();
  if (!key) return { provider: "", active: false, remainingMs: 0, cooldownUntilMs: 0, consecutiveHits: 0 };
  const { policy } = resolveSubtaskAdmissionPolicy(deps.dataDir);
  const cfg = policy.providerBackpressure;
  const map = getProviderCooldownMap(deps);
  const prev = map.get(key);
  const consecutiveHits = prev && now - prev.lastHitAtMs <= cfg.consecutiveWindowMs ? prev.consecutiveHits + 1 : 1;
  const expBackoffMs = Math.round(cfg.defaultCooldownMs * cfg.consecutiveBackoffMultiplier ** Math.max(0, consecutiveHits - 1));
  const rawDelayMs =
    retryAfterMs !== undefined && Number.isFinite(retryAfterMs) && retryAfterMs > 0
      ? Math.floor(retryAfterMs)
      : expBackoffMs;
  const maxAllowedMs = Math.min(cfg.maxCooldownMs, SUBTASK_ADMISSION_HARD_CEILINGS.absoluteMaxProviderCooldownMs);
  const boundedDelayMs = Math.max(SUBTASK_ADMISSION_HARD_CEILINGS.minRetryAfterMs, Math.min(maxAllowedMs, rawDelayMs));
  const cooldownUntilMs = Math.max(prev?.cooldownUntilMs ?? 0, now + boundedDelayMs);
  map.set(key, { cooldownUntilMs, lastHitAtMs: now, consecutiveHits });
  return {
    provider: key,
    active: cooldownUntilMs > now,
    remainingMs: Math.max(0, cooldownUntilMs - now),
    cooldownUntilMs,
    consecutiveHits,
  };
}

/** Queries live cooldown state for a specific model provider (returns inactive once expired). */
export function getProviderCooldownState(
  deps: Pick<RouteSafeDaemonDeps, "activeCollaborationAborts" | "nowMs">,
  provider?: string | null,
): ProviderCooldownSnapshot {
  const key = provider ? normalizeProviderKey(provider) : "";
  if (!key) return { provider: "", active: false, remainingMs: 0, cooldownUntilMs: 0, consecutiveHits: 0 };
  const map = daemonProviderCooldowns.get(deps.activeCollaborationAborts);
  const entry = map?.get(key);
  const now = deps.nowMs();
  if (!entry || entry.cooldownUntilMs <= now) {
    return { provider: key, active: false, remainingMs: 0, cooldownUntilMs: 0, consecutiveHits: entry?.consecutiveHits ?? 0 };
  }
  return {
    provider: key,
    active: true,
    remainingMs: Math.max(0, entry.cooldownUntilMs - now),
    cooldownUntilMs: entry.cooldownUntilMs,
    consecutiveHits: entry.consecutiveHits,
  };
}

/** Clears daemon-scoped provider cooldown entries on daemon shutdown. */
export function clearProviderCooldowns(deps: Pick<RouteSafeDaemonDeps, "activeCollaborationAborts">): void {
  daemonProviderCooldowns.get(deps.activeCollaborationAborts)?.clear();
}

function getLeaseMap(deps: Pick<RouteSafeDaemonDeps, "activeCollaborationAborts">): Map<string, ActiveSubtaskLease> {
  let map = daemonSubtaskLeases.get(deps.activeCollaborationAborts);
  if (!map) {
    map = new Map<string, ActiveSubtaskLease>();
    daemonSubtaskLeases.set(deps.activeCollaborationAborts, map);
  }
  return map;
}

/** Deterministic idempotent release of an async subtask admission lease (cancel / revoke / fail / finish). */
export function releaseSubtaskAdmissionLease(
  deps: Pick<RouteSafeDaemonDeps, "activeCollaborationAborts">,
  runId: string,
): boolean {
  return getLeaseMap(deps).delete(runId);
}

/** Returns reserved maxCostUsd for an active async subtask lease, or null if none is active. */
export function getSubtaskLeaseReservedCostUsd(
  deps: Pick<RouteSafeDaemonDeps, "activeCollaborationAborts">,
  runId: string,
): number | null {
  return getLeaseMap(deps).get(runId)?.reservedMaxCostUsd ?? null;
}

/** Returns current in-memory lease summary (intended for internal accounting and daemon-local diagnostics). */
export function getActiveSubtaskLeaseSummary(
  deps: Pick<RouteSafeDaemonDeps, "activeCollaborationAborts">,
  spaceId: string,
): {
  readonly spaceActive: number;
  readonly spaceWeight: number;
  readonly spaceReservedMemMb: number;
  readonly globalActive: number;
  readonly globalWeight: number;
  readonly globalExternalActive: number;
  readonly globalReservedMemMb: number;
  readonly globalReservedMoneyUsd: number;
} {
  let spaceActive = 0;
  let spaceWeight = 0;
  let spaceReservedMemMb = 0;
  let globalActive = 0;
  let globalWeight = 0;
  let globalExternalActive = 0;
  let globalReservedMemMb = 0;
  let globalReservedMoneyUsd = 0;
  for (const lease of getLeaseMap(deps).values()) {
    globalActive += 1;
    globalWeight += lease.weight;
    if (lease.isExternalExecutor) globalExternalActive += 1;
    globalReservedMemMb += lease.reservedMemMb;
    globalReservedMoneyUsd += lease.reservedMaxCostUsd;
    if (lease.spaceId === spaceId) {
      spaceActive += 1;
      spaceWeight += lease.weight;
      spaceReservedMemMb += lease.reservedMemMb;
    }
  }
  return {
    spaceActive,
    spaceWeight,
    spaceReservedMemMb,
    globalActive,
    globalWeight,
    globalExternalActive,
    globalReservedMemMb,
    globalReservedMoneyUsd: Number(globalReservedMoneyUsd.toFixed(6)),
  };
}

function countOtherActiveDaemonRuns(
  deps: Pick<RouteSafeDaemonDeps, "activeCollaborationAborts" | "activeS2RunAborts" | "activeIsolatedRunAborts">,
  leases: ReadonlyMap<string, ActiveSubtaskLease>,
  parentRunId: string,
): number {
  let count = 0;
  for (const [id, entry] of deps.activeS2RunAborts?.entries() ?? []) {
    if (id !== parentRunId && !entry.controller.signal.aborted) count += 1;
  }
  for (const ctrl of deps.activeIsolatedRunAborts?.values() ?? []) {
    if (!ctrl.signal.aborted) count += 1;
  }
  for (const [id, entry] of deps.activeCollaborationAborts?.entries() ?? []) {
    if (!leases.has(id) && !entry.controller.signal.aborted) count += 1;
  }
  return count;
}

function computeLoadScale(loadPerCpu: number, hostCfg: SubtaskAdmissionPolicy["host"]): number {
  if (loadPerCpu >= hostCfg.criticalLoadPerCpu) return 0;
  if (loadPerCpu >= hostCfg.highLoadPerCpu) return hostCfg.highLoadScale;
  if (loadPerCpu > hostCfg.elevatedLoadPerCpu) {
    const t = (loadPerCpu - hostCfg.elevatedLoadPerCpu) / (hostCfg.highLoadPerCpu - hostCfg.elevatedLoadPerCpu);
    return 1 - t * (1 - hostCfg.highLoadScale);
  }
  return 1;
}

/**
 * Computes privacy-safe retry backoff using ONLY caller-local `spaceActive` and coarse saturation category
 * (NEVER exact global or other-space active counts, preventing cross-space activity inference).
 */
export function computePrivacySafeRetryAfterMs(
  policy: SubtaskAdmissionPolicy,
  spaceLocalLoad: number,
  reason: SubtaskSaturationReason,
): number {
  const categoryFactor =
    reason === "host_cpu_pressure" || reason === "host_memory_pressure" || reason === "queue_full"
      ? 2.0
      : reason === "host_capacity_saturated" ||
          reason === "in_flight_budget_reserved" ||
          reason === "external_executor_saturated" ||
          reason === "kernel_compute_saturated" ||
          reason === "kernel_attention_saturated"
        ? 1.5
        : 1.0;
  const localScale = 1 + Math.min(3, Math.max(0, spaceLocalLoad) * 0.25);
  const scaled = Math.round(policy.backpressure.baseRetryAfterMs * categoryFactor * localScale);
  return Math.max(
    SUBTASK_ADMISSION_HARD_CEILINGS.minRetryAfterMs,
    Math.min(policy.backpressure.maxRetryAfterMs, scaled),
  );
}

/**
 * Synchronous, race-safe bounded elastic admission check and lease reservation.
 * Combines trusted host OS metrics, Ring-0 resource snapshot, live daily/in-flight spend exposure,
 * executor weight (in-process vs external OS process), and multi-space fairness without leaking
 * cross-space identities/counts or accepting caller-supplied capacity claims.
 */
export function tryAcquireSubtaskAdmissionLease(params: {
  readonly deps: RouteSafeDaemonDeps;
  readonly spaceId: string;
  readonly runId: string;
  readonly parentRunId: string;
  readonly taskId?: string;
  readonly isExternalExecutor: boolean;
  readonly effectiveCapMaxCostUsd: number;
  readonly provider?: string;
}): SubtaskAdmissionDecision {
  const { deps, spaceId, runId, parentRunId, taskId, isExternalExecutor, effectiveCapMaxCostUsd, provider } = params;
  const leases = getLeaseMap(deps);
  if (leases.has(runId)) {
    return {
      ok: false,
      status: 409,
      code: "IdempotencyKeyConflict",
      error: "IdempotencyKeyConflict: concurrent launch already in progress for this runId",
      details: { retryable: true, queued: false },
    };
  }

  const { policy } = resolveSubtaskAdmissionPolicy(deps.dataDir);
  const host = sanitizeHostMetrics(deps.subtaskHostMetricsProbe ? deps.subtaskHostMetricsProbe() : probeHostCapacityMetrics());
  const spendSummary = deps.store.getSpendSummary({ excludeIsolatedRuns: true });
  const rSnap = deps.kernel.getResourceSnapshot();

  const ring0MoneyRemaining =
    rSnap.limits.money - rSnap.spent.money - rSnap.liveReserved.money - rSnap.unsettledExposure.money;
  const rawAvailableMoneyUsd = Math.min(spendSummary.remainingDailyUsd, ring0MoneyRemaining);
  if (!Number.isFinite(rawAvailableMoneyUsd) || rawAvailableMoneyUsd <= 0) {
    return {
      ok: false,
      status: 402,
      code: "BudgetExhausted",
      error: "BudgetExhausted: insufficient remaining daily or kernel money budget to launch async subtask",
      details: { reason: "money_budget_exhausted", retryable: false, queued: false },
    };
  }
  const gb = spendSummary.budget;
  const gbEnabled = gb.enabled !== false;
  const activeTaskCap = gbEnabled
    ? (gb.perTaskCapUsd !== undefined ? gb.perTaskCapUsd : (gb.perTaskLimitUsd > 0 ? gb.perTaskLimitUsd : null))
    : null;
  let rawAvailableTaskUsd = Number.POSITIVE_INFINITY;
  if (activeTaskCap !== null && taskId) {
    const sqlTaskSpent = spendSummary.records.reduce((s, r) => (r.taskId === taskId ? s + r.costUsd : s), 0);
    const memTaskSpent = deps.modelPort.getSpendRecords().reduce((s, r) => (r.taskId === taskId ? s + r.costUsd : s), 0);
    rawAvailableTaskUsd = Number((activeTaskCap - Math.max(sqlTaskSpent, memTaskSpent)).toFixed(6));
    if (!Number.isFinite(rawAvailableTaskUsd) || rawAvailableTaskUsd <= 0) {
      return {
        ok: false,
        status: 402,
        code: "BudgetExhausted",
        error: "BudgetExhausted: insufficient remaining per-task spend budget to launch async subtask",
        details: { reason: "task_budget_exhausted", retryable: false, queued: false },
      };
    }
  }

  const computeRemaining =
    rSnap.limits.compute - rSnap.spent.compute - rSnap.liveReserved.compute - rSnap.unsettledExposure.compute;
  if (!Number.isFinite(computeRemaining) || computeRemaining < policy.budget.computeUnitsPerSubtask) {
    return {
      ok: false,
      status: 402,
      code: "BudgetExhausted",
      error: "BudgetExhausted: insufficient Ring-0 compute budget to launch async subtask",
      details: { reason: "kernel_compute_exhausted", retryable: false, queued: false },
    };
  }

  const attentionRemaining =
    rSnap.limits.attention - rSnap.spent.attention - rSnap.liveReserved.attention - rSnap.unsettledExposure.attention;
  if (!Number.isFinite(attentionRemaining) || attentionRemaining < policy.budget.attentionUnitsPerSubtask) {
    return {
      ok: false,
      status: 402,
      code: "BudgetExhausted",
      error: "BudgetExhausted: insufficient Ring-0 attention budget to launch async subtask",
      details: { reason: "kernel_attention_exhausted", retryable: false, queued: false },
    };
  }

  const summary = getActiveSubtaskLeaseSummary(deps, spaceId);
  const otherSpacesActive = summary.globalActive - summary.spaceActive;
  const reqWeight = isExternalExecutor ? policy.host.externalProcessWeight : policy.host.inProcessWeight;
  const memPerSlotMb = isExternalExecutor ? policy.host.memPerExternalProcessMb : policy.host.memPerInProcessMb;
  const otherDaemonRuns = countOtherActiveDaemonRuns(deps, leases, parentRunId);
  const otherDaemonWeight = otherDaemonRuns * policy.host.otherDaemonRunWeight;
  const otherDaemonMemMb = otherDaemonWeight * policy.host.memPerInProcessMb;

  const hardGlobal = SUBTASK_ADMISSION_HARD_CEILINGS.absoluteMaxGlobalInFlight;
  const hardPerSpace = SUBTASK_ADMISSION_HARD_CEILINGS.absoluteMaxPerSpaceInFlight;
  const hardExternal = SUBTASK_ADMISSION_HARD_CEILINGS.absoluteMaxExternalInFlight;
  const policyGlobalCountCap = policy.bounds.maxGlobalInFlight ?? hardGlobal;
  const policyPerSpaceCountCap = policy.bounds.maxPerSpaceInFlight ?? hardPerSpace;
  const policyExternalCountCap = policy.bounds.maxExternalInFlight ?? hardExternal;

  const loadPerCpu = host.loadAvg1m / host.cpuCount;
  const loadScale = computeLoadScale(loadPerCpu, policy.host);
  const cpuWeightCap =
    loadScale <= 0
      ? 0
      : Math.min(
          hardGlobal * Math.max(1, policy.host.inProcessWeight),
          Math.max(
            policy.bounds.minElasticFloor * policy.host.inProcessWeight,
            Math.floor(host.cpuCount * policy.host.inProcessSlotsPerCpu * loadScale),
          ),
        );
  const usableMemMb = Math.max(0, host.availableMemMb - policy.host.minFreeMemMb);
  const kernelComputeCap = Math.floor(computeRemaining / policy.budget.computeUnitsPerSubtask);
  const kernelAttentionCap = Math.floor(attentionRemaining / policy.budget.attentionUnitsPerSubtask);

  // Keep COUNT caps, WEIGHT caps, and unified MB MEMORY caps strictly separate so low weight never
  // bypasses count limits and mixed in-process/external memory never oversubscribes in any order.
  const effectiveGlobalCountCap = Math.min(hardGlobal, policyGlobalCountCap, kernelComputeCap, kernelAttentionCap);
  const externalCpuCountCap =
    loadScale <= 0
      ? 0
      : Math.max(policy.bounds.minElasticFloor, Math.floor(host.cpuCount * policy.host.externalSlotsPerCpu * loadScale));
  const effectiveExternalCountCap = Math.min(
    hardExternal,
    policyExternalCountCap,
    externalCpuCountCap,
    effectiveGlobalCountCap,
  );

  const shareRatio = policy.fairness.contendedSpaceShareRatio;
  const effectiveSpaceCountCap =
    effectiveGlobalCountCap <= 0
      ? 0
      : otherSpacesActive > 0
        ? Math.min(
            policyPerSpaceCountCap,
            hardPerSpace,
            Math.max(policy.bounds.minElasticFloor, Math.ceil(effectiveGlobalCountCap * shareRatio)),
          )
        : Math.min(policyPerSpaceCountCap, hardPerSpace, effectiveGlobalCountCap);
  const effectiveSpaceWeightCap =
    cpuWeightCap <= 0
      ? 0
      : otherSpacesActive > 0
        ? Math.min(
            cpuWeightCap,
            Math.max(policy.bounds.minElasticFloor * policy.host.inProcessWeight, Math.ceil(cpuWeightCap * shareRatio)),
          )
        : cpuWeightCap;
  const effectiveSpaceMemMbCap =
    usableMemMb <= 0
      ? 0
      : otherSpacesActive > 0
        ? Math.min(usableMemMb, Math.max(memPerSlotMb, usableMemMb * shareRatio))
        : usableMemMb;

  const spaceEffectiveLimit = Math.max(
    0,
    Math.min(
      effectiveSpaceCountCap,
      Math.floor(effectiveSpaceWeightCap / reqWeight),
      Math.floor(effectiveSpaceMemMbCap / memPerSlotMb),
      isExternalExecutor ? effectiveExternalCountCap : hardPerSpace,
    ),
  );

  const saturated = (
    reason: SubtaskSaturationReason,
    message: string,
    overrideRetryAfterMs?: number,
    extraDetails?: Record<string, unknown>,
  ): SubtaskAdmissionDecision => {
    const retryAfterMs =
      overrideRetryAfterMs !== undefined
        ? Math.max(
            SUBTASK_ADMISSION_HARD_CEILINGS.minRetryAfterMs,
            Math.min(policy.providerBackpressure.maxCooldownMs, Math.ceil(overrideRetryAfterMs)),
          )
        : computePrivacySafeRetryAfterMs(policy, summary.spaceActive, reason);
    return {
      ok: false,
      status: 429,
      code: "SubtaskCapacitySaturated",
      error: `SubtaskCapacitySaturated(${reason}): ${message}; retry after ${retryAfterMs}ms (not queued)`,
      details: {
        reason,
        retryable: true,
        queued: false,
        retryAfterMs,
        spaceActive: summary.spaceActive,
        spaceEffectiveLimit,
        ...(extraDetails ?? {}),
      },
    };
  };

  // Honor real provider 429 / Retry-After cooldowns BEFORE allocating execution slots for that provider,
  // while leaving other providers unaffected.
  const providerCooldown = getProviderCooldownState(deps, provider);
  if (providerCooldown.active && providerCooldown.remainingMs > 0) {
    return saturated(
      "provider_rate_limited",
      `model provider '${providerCooldown.provider}' is cooling down after HTTP 429 rate-limit response`,
      providerCooldown.remainingMs,
      { providerRateLimited: true, cooldownUntilMs: providerCooldown.cooldownUntilMs },
    );
  }

  // Check uncommitted money headroom AFTER separating hard 402 exhaustion above:
  // if money remains overall but is reserved by live in-flight subtasks, return retryable 429 backpressure.
  let taskReservedByPeersUsd = 0;
  if (activeTaskCap !== null && taskId) {
    for (const existing of leases.values()) {
      if (existing.taskId === taskId) taskReservedByPeersUsd += existing.reservedMaxCostUsd;
    }
  }
  const netAvailableDailyUsd = Number(Math.max(0, rawAvailableMoneyUsd - summary.globalReservedMoneyUsd).toFixed(6));
  const netAvailableTaskUsd = Number.isFinite(rawAvailableTaskUsd)
    ? Number(Math.max(0, rawAvailableTaskUsd - taskReservedByPeersUsd).toFixed(6))
    : Number.POSITIVE_INFINITY;
  const netAvailableMoneyUsd = Math.min(netAvailableDailyUsd, netAvailableTaskUsd);
  const clampedMaxCostUsd = Number(Math.min(effectiveCapMaxCostUsd, netAvailableMoneyUsd).toFixed(6));
  if (
    !Number.isFinite(clampedMaxCostUsd) ||
    clampedMaxCostUsd <= 0 ||
    (summary.globalActive > 0 && netAvailableMoneyUsd < Math.min(effectiveCapMaxCostUsd, policy.budget.minUnitCostUsd))
  ) {
    return saturated(
      "in_flight_budget_reserved",
      "remaining spend budget is currently reserved by in-flight async subtasks",
    );
  }

  const projectedGlobalWeight = summary.globalWeight + otherDaemonWeight + reqWeight;
  const projectedGlobalMemMb = summary.globalReservedMemMb + otherDaemonMemMb + memPerSlotMb;

  if (loadScale <= 0 || (loadScale < 1 && projectedGlobalWeight > cpuWeightCap)) {
    return saturated("host_cpu_pressure", "host CPU load headroom is saturated");
  }
  if (projectedGlobalMemMb > usableMemMb) {
    return saturated("host_memory_pressure", "host available memory headroom is tight");
  }
  if (summary.globalActive + 1 > kernelComputeCap) {
    return saturated("kernel_compute_saturated", "Ring-0 compute headroom is saturated by active subtasks");
  }
  if (summary.globalActive + 1 > kernelAttentionCap) {
    return saturated("kernel_attention_saturated", "Ring-0 attention headroom is saturated by active subtasks");
  }
  if (isExternalExecutor && summary.globalExternalActive + 1 > effectiveExternalCountCap) {
    return saturated("external_executor_saturated", "external executor concurrency headroom is saturated");
  }
  if (
    summary.spaceActive + 1 > effectiveSpaceCountCap ||
    summary.spaceWeight + reqWeight > effectiveSpaceWeightCap ||
    summary.spaceReservedMemMb + memPerSlotMb > effectiveSpaceMemMbCap
  ) {
    return saturated(
      otherSpacesActive > 0 ? "space_fair_share_saturated" : "space_capacity_saturated",
      otherSpacesActive > 0
        ? "Space reached its elastic fair share while shared host capacity is contended"
        : "Space reached its current elastic concurrency limit",
    );
  }
  if (summary.globalActive + 1 > effectiveGlobalCountCap || projectedGlobalWeight > cpuWeightCap) {
    return saturated("host_capacity_saturated", "shared host concurrency headroom is saturated");
  }

  const lease: ActiveSubtaskLease = {
    runId,
    spaceId,
    ...(taskId ? { taskId } : {}),
    isExternalExecutor,
    weight: reqWeight,
    reservedMemMb: memPerSlotMb,
    reservedMaxCostUsd: clampedMaxCostUsd,
    acquiredAtMs: deps.nowMs(),
  };
  leases.set(runId, lease);
  return {
    ok: true,
    lease,
    clampedMaxCostUsd,
    spaceActive: summary.spaceActive + 1,
    spaceEffectiveLimit,
  };
}
