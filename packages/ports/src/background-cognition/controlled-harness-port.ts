import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  BackgroundCognitionInferenceRequestSchema,
  BackgroundCognitionInferenceResultSchema,
  type BackgroundCognitionBudgetPolicy,
  type BackgroundCognitionHarnessSecuritySpec,
  type BackgroundCognitionInferencePort,
  type BackgroundCognitionInferenceRequest,
  type BackgroundCognitionInferenceResult,
  type BackgroundCognitionRouteMode,
  type BackgroundCognitionTaskKind,
  type BotCapPreset,
} from "../../../contracts/src/index.ts";
import { OutboundLeakFirewall, type OutputRedactor, type PreSendSecretScanner } from "../../../secrets/src/index.ts";
import type { ExecutorRegistry } from "../executor/index.ts";
import {
  createIsolatedTempDir,
  parseStructuredPayload,
  redactOutboundWireText,
  redactOutboundWireUnknown,
  type ExecutorIsolationLauncher,
  type ExecutorIsolationLaunchParams,
  type ExecutorIsolationLaunchResult,
  type ExecutorPort,
  type ExecutorStepRequest,
} from "../executor/types.ts";
import type { ModelPort } from "../model/model-port.ts";

// BE-W2-B (D3③): Rank-7 Controlled Background Cognition Inference Port (6 hard-locked security guardrails)
export class BackgroundCognitionHardSandboxError extends Error {
  readonly code = "HardSandboxUnavailable";
  readonly status = 503;
  constructor(message = "HardSandboxUnavailable: controlled_harness requires bwrap --unshare-all hard isolation") {
    super(message);
    this.name = "BackgroundCognitionHardSandboxError";
  }
}

export class BackgroundCognitionAuthProfileError extends Error {
  readonly code = "AuthProfileIntegrityDenied";
  readonly status = 403;
  constructor(message: string) {
    super(message);
    this.name = "BackgroundCognitionAuthProfileError";
  }
}

export interface BackgroundCognitionBudgetCheckParams {
  readonly policy: BackgroundCognitionBudgetPolicy;
  readonly taskKind: BackgroundCognitionTaskKind;
  readonly estimatedCostUsd: number;
  readonly isManualOnDemand?: boolean;
  readonly nowMs: number;
}

export interface BackgroundCognitionBudgetCheckVerdict {
  readonly allowed: boolean;
  readonly status?: "skipped_budget_inquiry" | "skipped_paused";
  readonly reason?: string;
}

export interface ResolvedDirectModelConfig {
  readonly provider: string;
  readonly modelId: string;
  readonly apiKey?: string;
  readonly baseUrl?: string;
  readonly apiFormat?: string;
}

export type DirectModelResolver = (input: {
  readonly spaceId: string | null;
  readonly purpose?: string;
  readonly provider?: string;
  readonly modelId?: string;
  readonly preferredProvider?: string;
  readonly preferredModelId?: string;
  readonly estimatedInputChars?: number;
  readonly excludeModels?: ReadonlyArray<{ readonly provider: string; readonly modelId: string }>;
}) => Promise<ResolvedDirectModelConfig | null> | ResolvedDirectModelConfig | null;

export interface ControlledBackgroundCognitionPortOptions {
  readonly mode?: BackgroundCognitionRouteMode;
  readonly silanDataDir?: string;
  readonly executorRegistry?: Pick<ExecutorRegistry, "getExact" | "resolve">;
  readonly isolationLauncher?: ExecutorIsolationLauncher;
  readonly modelPort?: Pick<ModelPort, "streamTurn"> &
    Partial<Pick<ModelPort, "resolveModelProfile" | "getBudgetStatus">>;
  readonly leakFirewall?: OutboundLeakFirewall;
  readonly redactor?: OutputRedactor;
  readonly outboundRedactor?: OutputRedactor;
  readonly scanner?: PreSendSecretScanner;
  readonly authorizeCompartments?: (params: {
    readonly spaceId: string | null;
    readonly compartmentId: string;
    readonly sourceCompartmentIds: readonly string[];
  }) => { readonly allowed: boolean; readonly reason?: string };
  readonly evaluateBudget?: (params: BackgroundCognitionBudgetCheckParams) => BackgroundCognitionBudgetCheckVerdict;
  readonly onSpendRecorded?: (params: {
    readonly requestId: string;
    readonly taskKind: BackgroundCognitionTaskKind;
    readonly costUsd: number;
    readonly billingSource: BackgroundCognitionBudgetPolicy["billingSource"];
    readonly spaceId?: string | null;
    readonly compartmentId?: string;
    readonly nowMs: number;
  }) => void;
  readonly resolveDirectModel?: DirectModelResolver;
  readonly directModelFallback?: { readonly provider: string; readonly modelId: string; readonly apiKey?: string };
  readonly deterministicFallback?: (
    req: BackgroundCognitionInferenceRequest,
  ) => { readonly outputText?: string; readonly structuredCandidates: Array<Record<string, unknown>>; readonly reason?: string };
  readonly onScratchLifecycle?: (ev: {
    readonly requestId: string;
    readonly phase: "created" | "cleaned";
    readonly scratchCwd: string;
    readonly modeOctal?: number;
  }) => void;
  readonly nowMs?: () => number;
}

const RESERVED_COMPARTMENT_PREFIXES = ["system:", "sys:", "cmp_isolated_", "cmp_review_"] as const;
const HOME_FORBIDDEN_SUBDIRS = [".claude", ".codex", ".ssh", ".aws", ".gnupg", ".config"] as const;

function isReservedCompartment(cmpId: string): boolean {
  const lower = cmpId.toLowerCase();
  return RESERVED_COMPARTMENT_PREFIXES.some((p) => lower.startsWith(p));
}

function canonicalizeIfExists(p: string): string {
  const resolved = path.resolve(p);
  try { return fs.realpathSync(resolved); } catch { return resolved; }
}

function isStrictlyInsideDir(child: string, parent: string): boolean {
  const c = path.resolve(child);
  const p = path.resolve(parent);
  if (c === p) return false;
  const prefix = p.endsWith(path.sep) ? p : `${p}${path.sep}`;
  return c.startsWith(prefix);
}

function pathsOverlap(a: string, b: string): boolean {
  const pa = path.resolve(a);
  const pb = path.resolve(b);
  if (pa === pb || pa === "/" || pb === "/") return true;
  const ap = pa.endsWith(path.sep) ? pa : `${pa}${path.sep}`;
  const bp = pb.endsWith(path.sep) ? pb : `${pb}${path.sep}`;
  return pb.startsWith(ap) || pa.startsWith(bp);
}

function assertManagedAuthPathBoundary(candidatePath: string, silanDataDir?: string): void {
  const p = path.resolve(candidatePath);
  const homeLex = path.resolve(os.homedir());
  const homeReal = canonicalizeIfExists(homeLex);
  const forbiddenRoots = new Set<string>([
    "/etc",
    ...HOME_FORBIDDEN_SUBDIRS.map((d) => path.join(homeLex, d)),
    ...HOME_FORBIDDEN_SUBDIRS.map((d) => path.join(homeReal, d)),
  ]);
  if (
    p === "/" ||
    p === "/home" ||
    p === homeLex ||
    p === homeReal ||
    [...forbiddenRoots].some((bad) => pathsOverlap(p, bad))
  ) {
    throw new BackgroundCognitionAuthProfileError(
      "AuthProfileIntegrityDenied: host ~/.claude, ~/.codex, ~/.config, /etc, and sensitive home roots are strictly forbidden",
    );
  }
  const dataRoots = new Set<string>([
    path.resolve(path.join(homeLex, ".silan-data")),
    canonicalizeIfExists(path.join(homeReal, ".silan-data")),
    ...(silanDataDir ? [path.resolve(silanDataDir), canonicalizeIfExists(silanDataDir)] : []),
  ]);
  for (const dataRoot of dataRoots) {
    const secretsRoot = path.join(dataRoot, "secrets");
    if (pathsOverlap(p, secretsRoot)) {
      throw new BackgroundCognitionAuthProfileError(
        "AuthProfileIntegrityDenied: managed authProfileDir must never overlap Silan secrets directory",
      );
    }
    if (pathsOverlap(p, dataRoot)) {
      const runtimeAuthRoot = path.join(dataRoot, "runtime-auth");
      const runtimeAuthReal = canonicalizeIfExists(runtimeAuthRoot);
      const insideRuntimeAuth = isStrictlyInsideDir(p, runtimeAuthRoot) || isStrictlyInsideDir(p, runtimeAuthReal);
      if (!insideRuntimeAuth) {
        throw new BackgroundCognitionAuthProfileError(
          "AuthProfileIntegrityDenied: authProfileDir inside silanDataDir must reside strictly under runtime-auth/<subdir>",
        );
      }
    }
  }
}

export function assertManagedAuthProfileMountTarget(mountTarget: string): string {
  if (
    typeof mountTarget !== "string" ||
    mountTarget.length === 0 ||
    /[\u0000-\u001f\u007f]/.test(mountTarget) ||
    mountTarget.includes("\\") ||
    !mountTarget.startsWith("/") ||
    mountTarget.split("/").includes("..")
  ) {
    throw new BackgroundCognitionAuthProfileError("AuthProfileIntegrityDenied: invalid authProfileMountTarget");
  }
  const normalized = path.posix.resolve(mountTarget);
  if (
    !normalized.startsWith("/home/sandbox/") ||
    normalized === "/home/sandbox" ||
    pathsOverlap(normalized, "/run/silan") ||
    pathsOverlap(normalized, "/etc") ||
    pathsOverlap(normalized, "/proc") ||
    pathsOverlap(normalized, "/dev")
  ) {
    throw new BackgroundCognitionAuthProfileError(
      "AuthProfileIntegrityDenied: authProfileMountTarget must reside strictly under /home/sandbox/",
    );
  }
  return normalized;
}

/** Guardrail #5: Validates managed `0700` isolated auth profile directory (forbids host `~/.claude`, `~/.codex`, `~/.config`, `/etc`, `<dataDir>/secrets`, symlinks, hardlinks). */
export function assertManagedAuthProfileDirIntegrity(
  authProfileDir: string,
  opts?: { readonly silanDataDir?: string },
): string {
  const abs = path.resolve(authProfileDir);
  assertManagedAuthPathBoundary(abs, opts?.silanDataDir);

  let rootSt: fs.Stats;
  try { rootSt = fs.lstatSync(abs); } catch {
    throw new BackgroundCognitionAuthProfileError("AuthProfileIntegrityDenied: managed authProfileDir does not exist");
  }
  if (rootSt.isSymbolicLink() || !rootSt.isDirectory()) {
    throw new BackgroundCognitionAuthProfileError("AuthProfileIntegrityDenied: authProfileDir must be a non-symlink directory");
  }
  if (process.platform !== "win32" && (rootSt.mode & 0o077) !== 0) {
    throw new BackgroundCognitionAuthProfileError("AuthProfileIntegrityDenied: authProfileDir must be owner-only (0700)");
  }
  const realRoot = fs.realpathSync(abs);
  assertManagedAuthPathBoundary(realRoot, opts?.silanDataDir);

  let visited = 0;
  const walk = (dir: string, depth: number): void => {
    if (depth > 8) throw new BackgroundCognitionAuthProfileError("AuthProfileIntegrityDenied: nesting too deep");
    for (const name of fs.readdirSync(dir)) {
      if (++visited > 512) throw new BackgroundCognitionAuthProfileError("AuthProfileIntegrityDenied: too many entries");
      const full = path.join(dir, name);
      const st = fs.lstatSync(full);
      if (st.isSymbolicLink()) throw new BackgroundCognitionAuthProfileError(`AuthProfileIntegrityDenied: symlink forbidden (${name})`);
      if (process.platform !== "win32" && (st.mode & 0o077) !== 0) {
        throw new BackgroundCognitionAuthProfileError(`AuthProfileIntegrityDenied: non-owner mode on ${name}`);
      }
      if (st.isDirectory()) walk(full, depth + 1);
      else if (st.isFile()) {
        if (st.nlink !== 1) throw new BackgroundCognitionAuthProfileError(`AuthProfileIntegrityDenied: hardlink forbidden (${name})`);
      } else {
        throw new BackgroundCognitionAuthProfileError(`AuthProfileIntegrityDenied: non-regular entry (${name})`);
      }
    }
  };
  walk(realRoot, 0);
  return realRoot;
}

function parseAllowedEgressOrigins(origins: readonly string[]): Array<{ hostname: string; port: number }> {
  const out: Array<{ hostname: string; port: number }> = [];
  const seen = new Set<string>();
  for (const raw of origins) {
    try {
      const parsed = new URL(raw);
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") continue;
      const port = parsed.port ? Number(parsed.port) : parsed.protocol === "https:" ? 443 : 80;
      if (!Number.isInteger(port) || port < 1 || port > 65535) continue;
      const key = `${parsed.hostname.toLowerCase()}:${port}`;
      if (!seen.has(key)) { seen.add(key); out.push({ hostname: parsed.hostname, port }); }
    } catch { /* ignore invalid */ }
  }
  return out;
}

function scrubStructuredLeavesWithFirewall(value: unknown, firewall: OutboundLeakFirewall, depth = 0): unknown {
  if (depth > 12 || value === null || value === undefined) return value;
  if (typeof value === "string") {
    const verdict = firewall.inspect(value);
    return verdict.action === "allow" ? value : verdict.scrubbedText;
  }
  if (Array.isArray(value)) {
    return value.map((item) => scrubStructuredLeavesWithFirewall(item, firewall, depth + 1));
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = scrubStructuredLeavesWithFirewall(v, firewall, depth + 1);
    }
    return out;
  }
  return value;
}

function extractStructuredCandidates(
  rawText: string,
  payload: Record<string, unknown> | undefined,
  sourceCompartmentIds: readonly string[],
): Array<Record<string, unknown>> {
  let rawList: unknown[] = [];
  if (payload && Array.isArray(payload.candidates)) rawList = payload.candidates;
  else if (payload) rawList = [payload];
  else {
    const trimmed = rawText.trim();
    const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
    const candidateJson = fenced ? fenced[1]!.trim() : trimmed;
    if (candidateJson.startsWith("[")) {
      try {
        const parsed = JSON.parse(candidateJson) as unknown;
        if (Array.isArray(parsed)) rawList = parsed;
      } catch { /* non-JSON text */ }
    }
  }
  const out: Array<Record<string, unknown>> = [];
  for (const item of rawList.slice(0, 128)) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    // R1-M6: Always stamp authoritative caller-verified sourceCompartmentIds; never trust model-forged provenance.
    out.push({
      ...rec,
      sourceCompartmentIds: [...sourceCompartmentIds],
    });
  }
  return out;
}

function isAbortLikeError(err: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  return err instanceof Error && (err.name === "AbortError" || /ExecutorAborted|aborted/i.test(err.message));
}

/** Hard-locked Rank-7 `BackgroundCognitionInferencePort` enforcing all six `D3③` security guardrails. */
export class ControlledBackgroundCognitionPort implements BackgroundCognitionInferencePort {
  readonly mode: BackgroundCognitionRouteMode;
  private readonly opts: ControlledBackgroundCognitionPortOptions;
  private readonly nowMs: () => number;

  constructor(opts: ControlledBackgroundCognitionPortOptions = {}) {
    this.opts = opts;
    this.mode = opts.mode ?? "controlled_harness";
    this.nowMs = opts.nowMs ?? (() => Date.now());
  }

  private halted(
    requestId: string,
    routeModeUsed: BackgroundCognitionRouteMode,
    status: Exclude<BackgroundCognitionInferenceResult["status"], "completed" | "fallback_deterministic">,
    reason: string,
    harnessUsed?: BackgroundCognitionHarnessSecuritySpec["harness"],
  ): BackgroundCognitionInferenceResult {
    return BackgroundCognitionInferenceResultSchema.parse({
      requestId, routeModeUsed, status, structuredCandidates: [], redacted: true,
      ...(harnessUsed ? { harnessUsed } : {}),
      reason: reason.slice(0, 500),
      completedAtMs: this.nowMs(),
    });
  }

  private runDeterministicFallback(req: BackgroundCognitionInferenceRequest, reason: string): BackgroundCognitionInferenceResult {
    const fb = this.opts.deterministicFallback?.(req);
    const safeOutput = fb?.outputText ? redactOutboundWireText(fb.outputText, this.opts.redactor, this.opts.outboundRedactor) : undefined;
    const safeCandidates = (
      redactOutboundWireUnknown(fb?.structuredCandidates ?? [], this.opts.redactor, this.opts.outboundRedactor) as Array<Record<string, unknown>>
    ).map((c) => ({ ...c, sourceCompartmentIds: [...req.sourceCompartmentIds] }));

    return BackgroundCognitionInferenceResultSchema.parse({
      requestId: req.requestId, routeModeUsed: "deterministic_only", status: "fallback_deterministic",
      ...(safeOutput ? { outputText: safeOutput.slice(0, 128_000) } : {}),
      structuredCandidates: safeCandidates.slice(0, 128),
      redacted: true,
      reason: (fb?.reason ?? reason).slice(0, 500),
      completedAtMs: this.nowMs(),
    });
  }

  private resolveDynamicBackgroundMaxTokens(params: {
    provider: string;
    modelId: string;
    requestedMaxOutputTokens?: number;
    estimatedInputChars: number;
  }): number | undefined {
    const { modelPort } = this.opts;
    if (!modelPort || typeof modelPort.resolveModelProfile !== "function") {
      return params.requestedMaxOutputTokens;
    }
    const profile = modelPort.resolveModelProfile(params.provider, params.modelId);
    if (params.requestedMaxOutputTokens !== undefined) {
      return profile.maxTokens !== undefined
        ? Math.min(params.requestedMaxOutputTokens, profile.maxTokens)
        : params.requestedMaxOutputTokens;
    }
    // Dynamic default (zero hardcoded magic ceilings): omit wire maxTokens so pi-ai uses the
    // model/gateway's native dynamic output + reasoning capacity, tightening ONLY when an active
    // known-price USD budget would otherwise reject pre-flight reservation on a huge catalog ceiling.
    const budget = typeof modelPort.getBudgetStatus === "function" ? modelPort.getBudgetStatus() : null;
    if (
      budget?.enabled &&
      profile.pricing.status === "known" &&
      !profile.pricing.isFree &&
      (profile.pricing.outputUsdPerMillion ?? 0) > 0
    ) {
      const remainingUsd =
        budget.perTaskCapUsd !== null
          ? Math.min(budget.remainingDailyUsd, budget.perTaskCapUsd)
          : budget.remainingDailyUsd;
      const estInputTokens = Math.max(1, Math.ceil(params.estimatedInputChars / 3));
      const inputRate = Math.max(
        profile.pricing.inputUsdPerMillion ?? 0,
        profile.pricing.cacheReadUsdPerMillion ?? 0,
        profile.pricing.cacheWriteUsdPerMillion ?? 0,
      );
      const outputRate = Math.max(
        profile.pricing.outputUsdPerMillion ?? 0,
        profile.pricing.imageOutputUsdPerMillion ?? 0,
      );
      const modelMax = profile.maxTokens ?? 16_384;
      const estFullReserveUsd = (estInputTokens * inputRate + modelMax * outputRate) / 1_000_000;
      if (Number.isFinite(remainingUsd) && remainingUsd > 0 && estFullReserveUsd > remainingUsd) {
        const affordableOutputUsd = remainingUsd - (estInputTokens * inputRate) / 1_000_000;
        if (affordableOutputUsd > 0) {
          const contextHeadroom = Math.max(64, profile.contextWindow - estInputTokens);
          const affordableTokens = Math.floor((affordableOutputUsd * 1_000_000) / outputRate);
          if (affordableTokens >= 64) {
            return Math.min(modelMax, contextHeadroom, affordableTokens);
          }
        }
      }
    }
    return undefined;
  }

  private async runDirectModel(
    req: BackgroundCognitionInferenceRequest,
    scrubbedSystem: string,
    scrubbedInput: string,
    firewall: OutboundLeakFirewall,
    signal: AbortSignal,
    opts?: {
      readonly preferFallback?: boolean;
      readonly overrideModel?: ResolvedDirectModelConfig;
      readonly preferredModel?: { readonly provider: string; readonly modelId: string };
      readonly excludeModels?: ReadonlyArray<{ readonly provider: string; readonly modelId: string }>;
    },
  ): Promise<BackgroundCognitionInferenceResult> {
    if (!this.opts.modelPort) {
      return this.runDeterministicFallback(req, "DirectModelUnavailable: falling back to deterministic_only");
    }
    const resolved = this.opts.resolveDirectModel
      ? await this.opts.resolveDirectModel({
          spaceId: req.spaceId,
          purpose: req.taskKind,
          ...(req.provider ? { provider: req.provider } : {}),
          ...(req.modelId ? { modelId: req.modelId } : {}),
          ...(opts?.preferredModel
            ? {
                preferredProvider: opts.preferredModel.provider,
                preferredModelId: opts.preferredModel.modelId,
              }
            : {}),
          estimatedInputChars: scrubbedSystem.length + scrubbedInput.length,
          ...(opts?.excludeModels ? { excludeModels: opts.excludeModels } : {}),
        })
      : null;
    if (signal.aborted) return this.halted(req.requestId, "direct_model", "aborted", "Aborted during direct_model resolution");

    let chosen: ResolvedDirectModelConfig | null = null;
    if (opts?.preferFallback) {
      chosen = this.opts.resolveDirectModel
        ? resolved
        : (opts.overrideModel ??
            (req.provider && req.modelId ? { provider: req.provider, modelId: req.modelId } : null));
    } else if (req.provider && req.modelId) {
      if (this.opts.resolveDirectModel) {
        chosen =
          resolved &&
          resolved.provider.trim().toLowerCase() === req.provider.trim().toLowerCase() &&
          resolved.modelId.trim() === req.modelId.trim()
            ? resolved
            : null;
      } else {
        const apiKey =
          this.opts.directModelFallback?.provider === req.provider
            ? this.opts.directModelFallback.apiKey
            : undefined;
        chosen = { provider: req.provider, modelId: req.modelId, ...(apiKey ? { apiKey } : {}) };
      }
    } else {
      chosen = this.opts.resolveDirectModel ? resolved : (this.opts.directModelFallback ?? null);
    }

    if (!chosen?.provider || !chosen?.modelId) {
      return this.runDeterministicFallback(req, "DirectModelUnavailable: falling back to deterministic_only");
    }
    const dynamicMaxTokens = this.resolveDynamicBackgroundMaxTokens({
      provider: chosen.provider,
      modelId: chosen.modelId,
      requestedMaxOutputTokens: req.maxOutputTokens,
      estimatedInputChars: scrubbedSystem.length + scrubbedInput.length,
    });
    const handle = this.opts.modelPort.streamTurn({
      provider: chosen.provider, modelId: chosen.modelId, spaceId: req.spaceId,
      staticSystemPrefix: scrubbedSystem, userText: scrubbedInput,
      tools: [], ...(dynamicMaxTokens !== undefined ? { maxTokens: dynamicMaxTokens } : {}),
      ...(chosen.apiKey ? { apiKey: chosen.apiKey } : {}),
      signal,
    });
    const turnRes = await handle.result();
    if (signal.aborted) return this.halted(req.requestId, "direct_model", "aborted", "Aborted during direct_model inference");

    const dualRedacted = redactOutboundWireText(turnRes.text, this.opts.redactor, this.opts.outboundRedactor);
    const outVerdict = firewall.inspect(dualRedacted);
    const finalText = (outVerdict.action === "allow" ? dualRedacted : outVerdict.scrubbedText).slice(0, 128_000);
    const candidates = scrubStructuredLeavesWithFirewall(
      redactOutboundWireUnknown(
        extractStructuredCandidates(finalText, parseStructuredPayload(finalText), req.sourceCompartmentIds),
        this.opts.redactor,
        this.opts.outboundRedactor,
      ),
      firewall,
    ) as Array<Record<string, unknown>>;

    this.opts.onSpendRecorded?.({
      requestId: req.requestId, taskKind: req.taskKind, costUsd: turnRes.usage.costUsd,
      billingSource: req.budgetPolicy.billingSource, spaceId: req.spaceId, compartmentId: req.compartmentId, nowMs: this.nowMs(),
    });
    return BackgroundCognitionInferenceResultSchema.parse({
      requestId: req.requestId, routeModeUsed: "direct_model", status: "completed",
      outputText: finalText, structuredCandidates: candidates,
      providerUsed: turnRes.provider, modelUsed: turnRes.modelId,
      usage: {
        inputTokens: turnRes.usage.inputTokens, outputTokens: turnRes.usage.outputTokens,
        estimatedCostUsd: turnRes.usage.costUsd, usageOrigin: turnRes.usage.usageOrigin ?? "estimated",
      },
      redacted: true, completedAtMs: this.nowMs(),
    });
  }

  private buildHardLockedLauncher(baseLauncher: ExecutorIsolationLauncher, expectedScratchCwd: string): ExecutorIsolationLauncher {
    return {
      requireHardIsolation: true,
      async prepareLaunch(params: ExecutorIsolationLaunchParams): Promise<ExecutorIsolationLaunchResult> {
        if (params.mcpSocketPath !== undefined) {
          throw new BackgroundCognitionHardSandboxError("HardSandboxUnavailable: MCP socket bridge is forbidden in background cognition");
        }
        const launch = await baseLauncher.prepareLaunch({ ...params, scratchCwd: expectedScratchCwd, mcpSocketPath: undefined });
        if (launch.isolationMode !== "bwrap-minroot-unshare-all") {
          await launch.cleanup().catch(() => {});
          throw new BackgroundCognitionHardSandboxError(
            `HardSandboxUnavailable: launcher degraded to '${launch.isolationMode}' instead of bwrap-minroot-unshare-all`,
          );
        }
        return launch;
      },
    };
  }

  async infer(
    rawRequest: BackgroundCognitionInferenceRequest,
    opts?: {
      readonly signal?: AbortSignal;
      readonly isManualOnDemand?: boolean;
      readonly preferredModel?: { readonly provider: string; readonly modelId: string };
      readonly excludeModels?: ReadonlyArray<{ readonly provider: string; readonly modelId: string }>;
    },
  ): Promise<BackgroundCognitionInferenceResult> {
    const requestId = typeof rawRequest?.requestId === "string" && rawRequest.requestId.trim() ? rawRequest.requestId.trim() : "req_bg_invalid";
    const rawRouteMode: BackgroundCognitionRouteMode =
      rawRequest?.routeMode === "direct_model" || rawRequest?.routeMode === "controlled_harness" || rawRequest?.routeMode === "deterministic_only"
        ? rawRequest.routeMode
        : this.mode;

    // Guardrail #6: Immediate AbortSignal yield before any work
    if (opts?.signal?.aborted) return this.halted(requestId, rawRouteMode, "aborted", "Aborted by foreground activity");
    // Guardrail #3: 2D taint filter (reject external_untrusted before schema throw to return structured blocked_security)
    if (rawRequest?.taintState?.integrity === "external_untrusted" && rawRouteMode !== "deterministic_only") {
      return this.halted(requestId, rawRouteMode, "blocked_security", "ExternalUntrustedBlocked: taintState.integrity === 'external_untrusted'");
    }

    const req = BackgroundCognitionInferenceRequestSchema.parse(rawRequest);

    // Budget policy gate (zero silent spend on paused / unconfirmed / over-threshold policies)
    if (req.budgetPolicy.paused || req.budgetPolicy.promptState === "paused_by_user") {
      return this.halted(req.requestId, req.routeMode, "skipped_paused", "Background cognition is paused by user policy");
    }
    if (
      req.routeMode !== "deterministic_only" &&
      (!req.budgetPolicy.enabled || req.budgetPolicy.promptState !== "confirmed_active")
    ) {
      return this.halted(req.requestId, req.routeMode, "skipped_budget_inquiry", `User budget confirmation required (${req.budgetPolicy.promptState}); 0 silent spend`);
    }
    if (req.routeMode !== "deterministic_only" && this.opts.evaluateBudget) {
      const verdict = this.opts.evaluateBudget({
        policy: req.budgetPolicy, taskKind: req.taskKind,
        estimatedCostUsd: Math.min(0.05, req.budgetPolicy.dailyReminderLimitUsd ?? 0.01),
        isManualOnDemand: opts?.isManualOnDemand === true,
        nowMs: this.nowMs(),
      });
      if (!verdict.allowed) {
        return this.halted(req.requestId, req.routeMode, verdict.status ?? "skipped_budget_inquiry", verdict.reason ?? "Budget gate paused for inquiry");
      }
    }

    // Guardrail #3: Compartment isolation + REAL OutboundLeakFirewall.inspect()
    if (req.sourceCompartmentIds.some(isReservedCompartment) || isReservedCompartment(req.compartmentId)) {
      return this.halted(req.requestId, req.routeMode, "blocked_security", "ReservedCompartmentDenied");
    }
    if (this.opts.authorizeCompartments) {
      const authz = this.opts.authorizeCompartments({
        spaceId: req.spaceId, compartmentId: req.compartmentId, sourceCompartmentIds: req.sourceCompartmentIds,
      });
      if (!authz.allowed) return this.halted(req.requestId, req.routeMode, "blocked_security", authz.reason ?? "CrossSpaceCompartmentDenied");
    } else if (req.spaceId !== null && req.sourceCompartmentIds.some((c) => c !== req.compartmentId)) {
      return this.halted(req.requestId, req.routeMode, "blocked_security", "CrossSpaceCompartmentDenied: sourceCompartmentIds must match target compartment");
    }

    const activeFirewall = this.opts.leakFirewall ?? new OutboundLeakFirewall();
    const sysVerdict = activeFirewall.inspect(req.systemPrompt);
    const inputVerdict = activeFirewall.inspect(req.inputText);
    if (sysVerdict.action === "block" || inputVerdict.action === "block") {
      const kinds = [...new Set([...sysVerdict.findings, ...inputVerdict.findings].map((f) => f.kind))].join(",");
      return this.halted(req.requestId, req.routeMode, "blocked_security", `OutboundLeakFirewallBlocked: ${kinds || "secret"}`);
    }
    const scrubbedSystem = sysVerdict.action === "redact" ? sysVerdict.scrubbedText : req.systemPrompt;
    const scrubbedInput = inputVerdict.action === "redact" ? inputVerdict.scrubbedText : req.inputText;

    if (req.routeMode === "deterministic_only") return this.runDeterministicFallback(req, "Deterministic-only route configured");

    const runController = new AbortController();
    const onExtAbort = () => runController.abort(opts?.signal?.reason ?? new Error("ForegroundActiveAbort"));
    opts?.signal?.addEventListener("abort", onExtAbort, { once: true });
    const timeoutHandle = setTimeout(() => runController.abort(new Error(`BackgroundCognitionTimeout(${req.timeoutMs}ms)`)), req.timeoutMs);
    timeoutHandle.unref?.();

    try {
      if (req.routeMode === "direct_model") {
        return await this.runDirectModel(req, scrubbedSystem, scrubbedInput, activeFirewall, runController.signal, {
          ...(opts?.preferredModel ? { preferredModel: opts.preferredModel } : {}),
          ...(opts?.excludeModels ? { excludeModels: opts.excludeModels } : {}),
        });
      }

      const harnessSpec: BackgroundCognitionHarnessSecuritySpec = req.harnessSecurity!;

      // Guardrail #5: Managed 0700 authProfileDir boundary (never touch host ~/.claude, ~/.codex, ~/.config, /etc, or <dataDir>/secrets)
      let validatedAuthProfileDir: string | undefined;
      let validatedAuthMountTarget: string | undefined;
      if (harnessSpec.authProfileDir !== null) {
        validatedAuthProfileDir = assertManagedAuthProfileDirIntegrity(harnessSpec.authProfileDir, {
          silanDataDir: this.opts.silanDataDir,
        });
        if (harnessSpec.authProfileMountTarget) {
          validatedAuthMountTarget = assertManagedAuthProfileMountTarget(harnessSpec.authProfileMountTarget);
        }
      } else if (req.budgetPolicy.billingSource === "subscription_harness") {
        if (this.opts.modelPort && (this.opts.resolveDirectModel || this.opts.directModelFallback || (req.provider && req.modelId))) {
          return await this.runDirectModel(req, scrubbedSystem, scrubbedInput, activeFirewall, runController.signal, {
            preferFallback: true,
            overrideModel: this.opts.directModelFallback,
          });
        }
        return this.runDeterministicFallback(
          req,
          "ManagedAuthProfileMissing: subscription harness requires managed 0700 authProfileDir (host ~/.claude/~/.codex forbidden)",
        );
      }

      // Guardrail #1: Hard OS isolation fail-closed (requireHardIsolation === true)
      const baseLauncher = this.opts.isolationLauncher;
      if (!baseLauncher || baseLauncher.requireHardIsolation !== true) {
        throw new BackgroundCognitionHardSandboxError("HardSandboxUnavailable: controlled_harness requires isolationLauncher with requireHardIsolation: true");
      }
      const adapter: ExecutorPort | undefined = this.opts.executorRegistry?.getExact(harnessSpec.harness);
      if (!adapter) throw new Error(`ControlledHarnessNotRegistered: '${harnessSpec.harness}' adapter is not registered`);

      // Guardrail #2: Ephemeral 0700 empty scratch cwd destroyed unconditionally on exit
      const scratch = createIsolatedTempDir("silan-bg-cog-scratch-");
      let modeOctal: number | undefined;
      try { modeOctal = fs.statSync(scratch.dir).mode & 0o777; } catch { /* ignore */ }
      this.opts.onScratchLifecycle?.({ requestId: req.requestId, phase: "created", scratchCwd: scratch.dir, modeOctal });

      const hardLauncher = this.buildHardLockedLauncher(baseLauncher, scratch.dir);
      const allowedEgressOrigins = parseAllowedEgressOrigins(harnessSpec.allowedEgressOrigins);

      try {
        // Preflight hard sandbox check BEFORE adapter dispatch so missing bwrap fails closed with 0 adapter side effects
        const preflightLaunch = await hardLauncher.prepareLaunch({
          harness: harnessSpec.harness,
          commandArgv: [process.execPath, "-e", "process.exit(0)"],
          scratchCwd: scratch.dir,
          allowedEgressOrigins,
          ...(validatedAuthProfileDir ? { authProfileDir: validatedAuthProfileDir } : {}),
          ...(validatedAuthMountTarget ? { authProfileMountTarget: validatedAuthMountTarget } : {}),
          signal: runController.signal,
        });
        await preflightLaunch.cleanup().catch(() => {});

        const capCeiling: BotCapPreset = {
          allowFileWrite: false, allowBrowser: false, allowExternalEgress: false,
          allowedRights: ["ReadPlain"], maxSpendUsdPerTurn: Math.min(10, req.budgetPolicy.dailyReminderLimitUsd ?? 0.5),
        };
        const stepReq: ExecutorStepRequest = {
          runId: `bg_${req.requestId}`, spaceId: req.spaceId, compartmentId: req.compartmentId, botId: null,
          provider: req.provider ?? harnessSpec.harness, modelId: req.modelId ?? `${harnessSpec.harness}-background`,
          staticSystemPrefix: scrubbedSystem, dynamicContext: "", prompt: scrubbedInput,
          allowedTools: [], capCeiling, mountedFolders: [], worktreeDir: undefined, scratchCwd: scratch.dir,
          mcpBridge: undefined, isolatedExecution: false, allowedEgressOrigins, isolationLauncher: hardLauncher,
          authProfileDir: validatedAuthProfileDir ?? null,
          ...(validatedAuthMountTarget ? { authProfileMountTarget: validatedAuthMountTarget } : {}),
          maxTokens: req.maxOutputTokens, maxCostUsd: capCeiling.maxSpendUsdPerTurn,
          redactor: this.opts.redactor, outboundRedactor: this.opts.outboundRedactor,
          scanner: this.opts.scanner, leakFirewall: activeFirewall, signal: runController.signal,
        };

        const stepRes = await adapter.executeStep(stepReq);
        if (runController.signal.aborted) {
          return this.halted(req.requestId, "controlled_harness", "aborted", "Aborted during controlled_harness", harnessSpec.harness);
        }

        // Guardrail #4 + R1-M6: Dual-layer output redaction + post-output firewall sweep across text & structuredPayload leaves
        const dualRedacted = redactOutboundWireText(stepRes.text, this.opts.redactor, this.opts.outboundRedactor);
        const postVerdict = activeFirewall.inspect(dualRedacted);
        const finalText = (postVerdict.action === "allow" ? dualRedacted : postVerdict.scrubbedText).slice(0, 128_000);
        const cleanPayload = parseStructuredPayload(finalText) ?? (
          stepRes.structuredPayload
            ? (scrubStructuredLeavesWithFirewall(
                redactOutboundWireUnknown(stepRes.structuredPayload, this.opts.redactor, this.opts.outboundRedactor),
                activeFirewall,
              ) as Record<string, unknown>)
            : undefined
        );
        const safeCandidates = scrubStructuredLeavesWithFirewall(
          redactOutboundWireUnknown(
            extractStructuredCandidates(finalText, cleanPayload, req.sourceCompartmentIds),
            this.opts.redactor,
            this.opts.outboundRedactor,
          ),
          activeFirewall,
        ) as Array<Record<string, unknown>>;

        this.opts.onSpendRecorded?.({
          requestId: req.requestId, taskKind: req.taskKind, costUsd: stepRes.usage.costUsd,
          billingSource: req.budgetPolicy.billingSource, spaceId: req.spaceId, compartmentId: req.compartmentId, nowMs: this.nowMs(),
        });
        return BackgroundCognitionInferenceResultSchema.parse({
          requestId: req.requestId, routeModeUsed: "controlled_harness", status: "completed",
          outputText: finalText, structuredCandidates: safeCandidates,
          providerUsed: stepRes.provider, modelUsed: stepRes.modelId, harnessUsed: harnessSpec.harness,
          usage: {
            inputTokens: stepRes.usage.inputTokens, outputTokens: stepRes.usage.outputTokens,
            estimatedCostUsd: stepRes.usage.costUsd, usageOrigin: stepRes.usageOrigin ?? "unavailable",
          },
          redacted: true, completedAtMs: this.nowMs(),
        });
      } finally {
        scratch.cleanup();
        this.opts.onScratchLifecycle?.({ requestId: req.requestId, phase: "cleaned", scratchCwd: scratch.dir });
      }
    } catch (err) {
      if (isAbortLikeError(err, runController.signal)) {
        return this.halted(
          req.requestId, req.routeMode, "aborted",
          err instanceof Error ? err.message : "Aborted during background cognition",
          req.harnessSecurity?.harness,
        );
      }
      throw err;
    } finally {
      clearTimeout(timeoutHandle);
      opts?.signal?.removeEventListener("abort", onExtAbort);
    }
  }
}
