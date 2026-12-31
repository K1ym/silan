import type { ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import type { ImageContent } from "@earendil-works/pi-ai";
import type {
  BotCapPreset,
  ExecutorCapabilities,
  ExecutorEvent,
  S2ExecutionTrace,
  S2PersistedVaultEntry,
  S2PromptBundle,
  S2SoftHarnessPolicy,
  ThinkingEffort,
  TurnWeight,
  UsageOrigin,
} from "../../../contracts/src/index.ts";
import type { CapToken, Microkernel } from "../../../kernel/src/index.ts";
import type {
  HysteresisCompactionDiagnostics,
  S2DeliveredQueuedMessage,
  S2HistoryMessage,
  S2MessageQueue,
  S2Middleware,
  S2PromptWorkspaceSummary,
  S2ToolBackend,
  S2ToolRegistry,
} from "../../../cognition/src/index.ts";
import {
  getPatternOnlySecretScanner,
  scrubSecretPatterns,
  type OutboundLeakFirewall,
  type OutputRedactor,
  type PreSendSecretScanner,
  type RuntimeCredentialLease,
} from "../../../secrets/src/index.ts";
import type {
  ContextWindowSource,
  MaxTokensSource,
  ResolvedModelPricing,
  ResolvedWorkingContext,
} from "../model/context-window.ts";
import type { CostCallCategory, TurnCostAccountingSummary } from "../model/cost-accounting.ts";
import type { ModelCalibrationSnapshot } from "../model/profile-calibration.ts";
import type {
  GatewayModelMetadataRecord,
  OpenAiCompatibleConfig,
} from "../model/openai-compatible.ts";
import { resolveOptionalExplicitSpendCapUsd } from "../model/spend-tracker.ts";
import { createStreamingChunkRedactor } from "../model/stream-helpers.ts";
import type {
  ModelStreamEvent,
  ModelTurnMessage,
  ModelTurnResult,
} from "../model/types.ts";
import type { TurnToolDefinition } from "../model/turn-routing.ts";

export type { ExecutorCapabilities, ExecutorEvent, UsageOrigin };

export type ExecutorIsolationMode = "bwrap-minroot-unshare-all" | "degraded-audit-only";

export interface ExecutorIsolationLaunchParams {
  readonly harness: string;
  readonly commandArgv: readonly string[];
  readonly scratchCwd: string;
  readonly env?: Record<string, string | undefined>;
  readonly roBindPaths?: ReadonlyArray<{ hostPath: string; sandboxPath?: string }>;
  readonly rwBindPaths?: ReadonlyArray<{ hostPath: string; sandboxPath: string }>;
  readonly mcpSocketPath?: string;
  readonly allowedEgressOrigins?: ReadonlyArray<{ hostname: string; port: number }>;
  readonly allowLocalGatewayOrigins?: readonly string[];
  readonly authProfileDir?: string;
  readonly authProfileMountTarget?: string;
  readonly signal: AbortSignal;
}

export interface ExecutorIsolationLaunchResult {
  readonly command: string;
  readonly args: string[];
  readonly cwd: string;
  readonly env: Record<string, string>;
  readonly isolationMode: ExecutorIsolationMode;
  readonly bridgeRootInSandbox: string;
  readonly mcpSocketInSandbox?: string;
  readonly nodePathInSandbox: string;
  readonly cleanup: () => Promise<void>;
}

/** Rank-7 port implemented by Rank-8 `apps/daemon/src/executor-isolation-launcher.ts` (`BOUNDARY-3`). */
export interface ExecutorIsolationLauncher {
  readonly requireHardIsolation: boolean;
  prepareLaunch(params: ExecutorIsolationLaunchParams): Promise<ExecutorIsolationLaunchResult>;
}

export interface ObservedUsageTelemetry {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  costUsd: number;
  usageOrigin: UsageOrigin;
}

export interface ExecutorStepRequest {
  runId: string;
  spaceId: string | null;
  compartmentId: string;
  botId: string | null;
  botCompartmentId?: string;
  /** Optional compartment ID for native external executor session persistence (defaults to `botCompartmentId`). */
  nativeSessionCompartmentId?: string;
  /** Optional safe slot key scoping native external executor sessions inside `nativeSessionCompartmentId`. */
  nativeSessionSlotKey?: string;
  /** Optional domain-neutral active-work tail context block appended deterministically at the prompt tail. */
  activeWorkContextBlock?: string;
  /** Optional tail-appended external active constraints / exceptions / overturn premises block (never in staticSystemPrefix). */
  externalActiveConstraintsBlock?: string;
  /** Optional delegation nesting depth (0 = root turn, 1 = direct child delegation; >=2 rejected by guard). */
  delegationDepth?: number;
  provider: string;
  modelId: string;
  staticSystemPrefix: string;
  staticSystemSections?: Readonly<Record<string, string>>;
  dynamicContext: string;
  prompt: string;
  /** Optional standalone turn metadata (`Wave E1`). */
  turnKind?: "space_runtime" | "bot_direct" | "collaboration";
  /** Optional explicit cost accounting category override (e.g. `"subtask"` for async subtask attribution). */
  costCallCategory?: CostCallCategory;
  taskId?: string;
  turnId?: string;
  conversationId?: string;
  history?: readonly ModelTurnMessage[];
  images?: readonly ImageContent[];
  thinkingEffort?: ThinkingEffort;
  explicitWeight?: TurnWeight;
  turnTools?: readonly TurnToolDefinition[];
  /** Preserves full `ModelStreamEvent` (including `ToolCall` arguments) for standalone SSE framing. */
  onModelStreamEvent?: (ev: ModelStreamEvent) => void;
  /** Invoked once Step-0 `ModelPort.streamTurn` pre-flight (model lookup + budget reserve) succeeds. */
  onStreamReady?: () => void;
  /** Optional Ring-1.5 S2 overrides injected by daemon or tests (`Wave E1`). */
  s2Backend?: S2ToolBackend;
  s2Kernel?: Microkernel;
  s2Cap?: CapToken;
  validateRunBasis?: () => { ok: true } | { ok: false; reason: string };
  maxToolSteps?: number;
  s2ChunkSteps?: number;
  s2SoftInlineTokenCeiling?: number;
  s2TargetTokens?: number;
  /** Run-scoped S2 v2 locked policy, prompt bundle, hashes, and frozen Space instructions (Wave S2-W1). */
  s2Policy?: S2SoftHarnessPolicy;
  s2PromptBundle?: S2PromptBundle;
  s2PromptBundleHash?: string;
  s2PolicyHash?: string;
  s2WorkspaceSummary?: S2PromptWorkspaceSummary;
  s2SpaceInstructions?: string;
  s2ExtraGuidelines?: readonly string[];
  /** Wave S2-W2 Target #3: Optional live steering & follow-up message queue. */
  s2SteerQueue?: S2MessageQueue;
  /** Wave S2-W2 Target #6: Optional hard context window override for deterministic overflow / proactive compaction testing. */
  s2ContextWindowOverride?: number;
  /** Optional explicit effective working context window override (clamped to <= hard context window; never treated as hard limit). */
  s2WorkingContextWindowOverride?: number;
  /** Optional zero-secret failover re-budgeting diagnostics supplied by daemon failover runner. */
  s2FailoverRebudgetDiagnostics?: FailoverRebudgetDiagnostics;
  /** Wave S2-W3 Target #8: Optional pluggable S2 tool registry (e.g. builtin + Space MCP tools) & middlewares. */
  s2ToolRegistry?: S2ToolRegistry;
  s2Middlewares?: readonly S2Middleware[];
  /** Wave S2-W3 Target #7: Optional pre-assembled S2 history (True Resume / rich cross-turn) & hydrated vault entries. */
  s2InitialHistory?: readonly S2HistoryMessage[];
  s2InitialVaultEntries?: readonly S2PersistedVaultEntry[];
  /** Full authorized tool set (distinct from initial `allowedTools` mount when deferred activation is active). */
  authorizedTools?: readonly string[];
  /** Optional initial mounted subset for step 0; remaining `authorizedTools` stay deferred for `activate_tools`. */
  initialMountedTools?: readonly string[];
  resumeSessionId?: string;
  outputSchema?: Record<string, unknown>;
  allowedTools: readonly string[];
  capCeiling: BotCapPreset;
  mountedFolders?: readonly string[];
  maxTokens?: number;
  maxCostUsd?: number | null;
  apiKey?: string;
  /** Per-step auth-scoped output redactor (`C1-H1`). Overrides adapter default when provided. */
  redactor?: OutputRedactor;
  /** Optional full-vault outbound wire redactor for silent cross-space/global secret stripping (`RT-W2-B3`). */
  outboundRedactor?: OutputRedactor;
  /** Per-step auth-scoped pre-send secret scanner (`C1-H1`). Overrides adapter default when provided. */
  scanner?: PreSendSecretScanner;
  /** Per-step auth-scoped outbound leak firewall for ACP `rawInput` inspection (`C1-H3`). */
  leakFirewall?: OutboundLeakFirewall;
  /** RAM-only credential lease zeroed on abort/TTL/dispose (`C1-H5`). */
  credentialLease?: RuntimeCredentialLease;
  /** Must be explicitly true before ACP allows native host mutations (`edit`/`delete`/`move`/`execute`) (`C1-H3`). */
  isolatedExecution?: boolean;
  /** Wave E2: Rank-8 `--unshare-all` CLI isolation launcher (bwrap + Unix-socket egress proxy). */
  isolationLauncher?: ExecutorIsolationLauncher;
  /** Wave E2: Step-scoped Unix-socket MCP bridge handle for confined external CLIs. */
  mcpBridge?: { socketPath: string; token: string };
  /** Wave E2: Disposable worktree dir mounted ONLY when human consented to `allowNativeCliWorktreeWrite`. */
  worktreeDir?: string;
  /** Optional caller-provisioned 0700 empty scratch cwd reused by external CLI adapters without duplicating temp dirs. */
  scratchCwd?: string;
  /** Wave E2: Unconditional `(hostname, port)` provider egress allowlist for confined CLIs. */
  allowedEgressOrigins?: ReadonlyArray<{ hostname: string; port: number }>;
  /** Wave E2: Optional loopback custom-gateway origins (never daemonPort) for confined CLIs. */
  allowLocalGatewayOrigins?: readonly string[];
  /** Wave E2: Optional Silan custom gateway config forwarded to confined Pi worker (`QA-E2-B1`). */
  customGateway?: OpenAiCompatibleConfig;
  /** Wave E2: Read-only auth profile dir (e.g. Antigravity `--ro-bind`); pass `null` to explicitly suppress adapter defaults. */
  authProfileDir?: string | null;
  /** Optional sandbox mount target inside `/home/sandbox/` for `authProfileDir`. */
  authProfileMountTarget?: string;
  /** Wave E2: Invoked BEFORE dispatching any external or file mutation effect for dirty-attempt tracking. */
  onDispatchedEffect?: (effectId: string) => void;
  /** Invoked strictly after local pre-flight & budget reserve pass, right before each real upstream provider dispatch. */
  onBeforeProviderDispatch?: () => void;
  /** Incremental & exit usage observer invoked BEFORE `executeStep` resolves or rejects (`C1-H6`). */
  onUsageObserved?: (usage: ObservedUsageTelemetry) => void;
  onEvent?: (ev: ExecutorEvent) => void;
  signal: AbortSignal;
}

export interface ExecutorToolTranscript {
  toolName: string;
  status: "ok" | "error" | "blocked";
  outputSha256: string;
  excerpt: string;
}

export interface FailoverRebudgetDiagnostics {
  readonly rebudgeted: boolean;
  readonly direction: "smaller" | "equal" | "larger";
  /** Structurally enforced invariant: switching to a larger model NEVER expands already-disclosed material. */
  readonly disclosureExpanded: false;
  readonly fromProvider: string;
  readonly fromModelId: string;
  readonly toProvider: string;
  readonly toModelId: string;
  readonly primaryHardContextWindow: number;
  readonly candidateHardContextWindow: number;
  readonly candidateWorkingContextTokens: number;
  readonly candidateProactiveWindowTokens: number;
  readonly candidateTokenScaleFactor: number;
  readonly estimatedTokensBefore: number;
  readonly estimatedTokensAfter: number;
  readonly historyMessagesBefore: number;
  readonly historyMessagesAfter: number;
  readonly droppedHistoryMessages: number;
  readonly droppedHistoryTurns: number;
  readonly trimmedL1Entries: number;
  readonly trimmedL0Entries: number;
  readonly trimmedAnalogies: boolean;
  readonly preservedCurrentPrompt: true;
  readonly preservedPinnedImages: boolean;
  readonly preservedExternalConstraints: boolean;
  readonly preservedToolPairing: true;
  readonly omissionNoticeInjected: boolean;
}

export interface S2ModelRuntimeInspection {
  readonly provider: string;
  readonly modelId: string;
  readonly matchedKey?: string;
  /** Hard maximum context window used strictly for overflow detection (never replaced by workingContext). */
  readonly hardContextWindow: number;
  readonly hardContextWindowKnown: boolean;
  readonly hardContextWindowSource: ContextWindowSource;
  /** Hard maximum output tokens resolved from exact provider+model metadata when known. */
  readonly maxOutputTokens?: number;
  readonly maxOutputTokensSource: MaxTokensSource;
  readonly effectiveDesiredMaxOutput: number;
  /** Effective working context window (evidenced/configured strictly separated from conservative fallback). */
  readonly workingContext: ResolvedWorkingContext;
  /** Actual compaction base window passed into S2 proactive compaction (always <= hardContextWindow). */
  readonly proactiveCompactionContextWindow: number;
  /** Exact provider+model pricing metadata (unknown is never misreported as free). */
  readonly pricing: ResolvedModelPricing;
  /** Budget limits and pricing-aware pre-flight/compaction guard telemetry observed during this run. */
  readonly budget: {
    readonly enabled?: boolean;
    readonly turnCapUsd: number | null;
    readonly dailyLimitUsd: number;
    readonly perTaskLimitUsd: number;
    readonly dailyCapUsd?: number | null;
    readonly perTaskCapUsd?: number | null;
    readonly preflightChecksExecuted: number;
    readonly compactionSummarizerSkippedByBudget: boolean;
  };
  /** Pre-flight estimates and actual settled/unsettled spend broken down across main steps, retries, and compaction. */
  readonly costAccounting?: TurnCostAccountingSummary;
  /** Exact-model runtime calibration snapshot observed after this run (when trusted usage or feedback exists). */
  readonly calibration?: ModelCalibrationSnapshot;
  /** Failover input re-budgeting diagnostics when this run executed as a failover candidate. */
  readonly failoverRebudget?: FailoverRebudgetDiagnostics;
  /** Whether static, zero-secret model runtime metadata was injected into S2's prompt. */
  readonly promptMetadataInjected: boolean;
  readonly promptSectionKey: "model_runtime" | "static_prefix" | "caller_frozen_sections";
  /** Hysteresis / L2 compaction diagnostics recorded during this run (when compaction occurred). */
  readonly compactionDiagnostics?: readonly HysteresisCompactionDiagnostics[];
}

export interface ExecutorStepResult {
  text: string;
  structuredPayload?: Record<string, unknown>;
  sessionId?: string;
  toolTranscripts: ExecutorToolTranscript[];
  usage: {
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
    costUsd: number;
    durationMs?: number;
  };
  usageOrigin?: UsageOrigin;
  harness: string;
  provider: string;
  modelId: string;
  /** Populated by built-in `model` / `s2` adapters for lossless standalone turn parity (`Wave E1`). */
  modelTurnResult?: ModelTurnResult;
  s2Trace?: S2ExecutionTrace;
  batchIds?: string[];
  suspendedFiberId?: string | null;
  /** Wave S2-W3 Target #7: Structured S2 history, vault entries, and active tool/suspension state for persistence & True Resume. */
  s2History?: S2HistoryMessage[];
  s2VaultEntries?: S2PersistedVaultEntry[];
  s2MountedToolNames?: string[];
  s2AuthorizedToolNames?: string[];
  s2PendingToolCallId?: string | null;
  s2PendingToolName?: string | null;
  /** Redacted, actually-delivered `/steer` and `/follow-up` user messages from the S2 queue in delivery order. */
  s2DeliveredQueuedMessages?: readonly S2DeliveredQueuedMessage[];
  /** Zero-secret inspection of the exact provider+model context, working window, pricing, and budget info used by S2. */
  s2ModelRuntime?: S2ModelRuntimeInspection;
}

export interface ExecutorPort {
  readonly capabilities: ExecutorCapabilities;
  /** `true` when the adapter already persists `spend_records` via `ModelPort`; `false` when caller settles spend (`C1-H6`). */
  readonly recordsSpendDirectly?: boolean;
  isAvailable(): Promise<{ available: boolean; reason?: string }>;
  executeStep(req: ExecutorStepRequest): Promise<ExecutorStepResult>;
}

/** Extracts exact `(provider, modelId)` gateway pricing/context metadata from an `OpenAiCompatibleConfig`. */
export function extractCustomGatewayMetadata(
  provider: string,
  modelId: string,
  customGateway?: OpenAiCompatibleConfig,
): GatewayModelMetadataRecord | null {
  if (!customGateway) return null;
  const entry = customGateway.models?.find((m) => m.id === modelId);
  return {
    providerId: customGateway.providerId ?? provider,
    modelId,
    configured: Boolean(entry),
    contextWindow: entry?.contextWindow ?? customGateway.defaultContextWindow,
    contextWindowConfigured: entry?.contextWindow !== undefined || customGateway.defaultContextWindow !== undefined,
    workingContextWindow: entry?.workingContextWindow ?? customGateway.defaultWorkingContextWindow,
    maxTokens: entry?.maxTokens ?? customGateway.defaultMaxTokens,
    maxTokensConfigured: entry?.maxTokens !== undefined || customGateway.defaultMaxTokens !== undefined,
    cost: entry?.cost ?? customGateway.defaultCost,
    pricingMode: entry?.pricingMode ?? customGateway.defaultPricingMode,
  };
}

/** Resolves the effective explicit USD step ceiling (`null` when neither request nor capCeiling imposes an explicit cap). */
export function resolveEffectiveStepCostCapUsd(
  reqMaxCostUsd: number | null | undefined,
  capMaxSpendUsdPerTurn?: number | null,
): number | null {
  const reqCap = resolveOptionalExplicitSpendCapUsd(reqMaxCostUsd, "req.maxCostUsd");
  const ceilingCap = resolveOptionalExplicitSpendCapUsd(capMaxSpendUsdPerTurn, "capCeiling.maxSpendUsdPerTurn");
  if (reqCap !== null && ceilingCap !== null) return Math.min(reqCap, ceilingCap);
  return reqCap ?? ceilingCap;
}

/** Resolves a step API key copy into a caller-zeroable Buffer from `credentialLease` (preferred) or legacy `apiKey`. */
export function resolveStepApiKeyBuffer(req: Pick<ExecutorStepRequest, "credentialLease" | "apiKey">): Buffer | null {
  if (req.credentialLease && req.credentialLease.leasedNames.length > 0) {
    return Buffer.from(req.credentialLease.getBuffer(req.credentialLease.leasedNames[0]));
  }
  if (req.apiKey) return Buffer.from(req.apiKey, "utf8");
  return null;
}

/**
 * Stateful split-chunk streaming redactor for logical `delta` and `thinking` executor events (`C1-H2` / `E0-S1`).
 * Applies both registered-secret prefix-sensitive holdback AND unregistered pattern scrubbing BEFORE framing.
 */
export function createExecutorStreamRedactors(
  onEvent: ((ev: ExecutorEvent) => void) | undefined,
  redactor: OutputRedactor | undefined,
  outboundRedactor?: OutputRedactor,
): {
  pushDelta: (chunk: string) => string;
  pushThinking: (chunk: string) => string;
  flushAll: () => { deltaTail: string; thinkingTail: string };
} {
  const deltaStream = createStreamingChunkRedactor(redactor, { scrubUnregisteredPatterns: true, outboundRedactor });
  const thinkingStream = createStreamingChunkRedactor(redactor, { scrubUnregisteredPatterns: true, outboundRedactor });
  let flushed = false;
  return {
    pushDelta(chunk: string): string {
      if (!chunk) return "";
      const emitted = deltaStream.push(chunk);
      if (emitted) onEvent?.({ type: "delta", text: emitted });
      return emitted;
    },
    pushThinking(chunk: string): string {
      if (!chunk) return "";
      const emitted = thinkingStream.push(chunk);
      if (emitted) onEvent?.({ type: "thinking", text: emitted });
      return emitted;
    },
    flushAll(): { deltaTail: string; thinkingTail: string } {
      if (flushed) return { deltaTail: "", thinkingTail: "" };
      flushed = true;
      const thinkingTail = thinkingStream.flush();
      if (thinkingTail) onEvent?.({ type: "thinking", text: thinkingTail });
      const deltaTail = deltaStream.flush();
      if (deltaTail) onEvent?.({ type: "delta", text: deltaTail });
      return { deltaTail, thinkingTail };
    },
  };
}

const ENV_ALLOWLIST = ["PATH", "LANG", "LC_ALL", "LC_CTYPE", "TERM", "TZ", "TMPDIR"] as const;

export function buildWhitelistedEnv(extra: Record<string, string | undefined> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of ENV_ALLOWLIST) {
    const val = process.env[key];
    if (typeof val === "string" && val.length > 0) env[key] = val;
  }
  if (!env.PATH) env.PATH = "/usr/local/bin:/usr/bin:/bin";
  for (const [k, v] of Object.entries(extra)) {
    if (typeof v === "string") env[k] = v;
  }
  return env;
}

export const EXTERNAL_EXECUTOR_HISTORY_MAX_MESSAGES = 12;
export const EXTERNAL_EXECUTOR_HISTORY_MAX_CHARS = 8_000;

export interface SelectedExternalHistoryEntry {
  readonly role: "user" | "assistant";
  readonly text: string;
}

function extractModelTurnMessageText(content: ModelTurnMessage["content"]): string {
  if (typeof content === "string") return content;
  return content
    .filter((b): b is { type: "text"; text: string } => Boolean(b && b.type === "text" && typeof b.text === "string"))
    .map((b) => b.text)
    .join("\n");
}

/**
 * Selects bounded prior `user`/`assistant` plain-text entries from caller-authorized `req.history`.
 * Strips `system`, `toolResult`, `toolCalls`, `isCurrentTurn`, empty text, and a trailing `user` duplicate of `currentPrompt`.
 */
export function selectExternalExecutorHistoryEntries(
  history: readonly ModelTurnMessage[] | undefined,
  currentPrompt?: string,
  maxMessages = EXTERNAL_EXECUTOR_HISTORY_MAX_MESSAGES,
): SelectedExternalHistoryEntry[] {
  if (!history || history.length === 0 || maxMessages <= 0) return [];
  const eligible: SelectedExternalHistoryEntry[] = [];
  for (const msg of history) {
    if (msg.isCurrentTurn === true) continue;
    if (msg.role !== "user" && msg.role !== "assistant") continue;
    const text = extractModelTurnMessageText(msg.content).trim();
    if (!text) continue;
    eligible.push({ role: msg.role, text });
  }
  const normalizedPrompt = (currentPrompt ?? "").trim();
  if (
    normalizedPrompt.length > 0 &&
    eligible.length > 0 &&
    eligible[eligible.length - 1]!.role === "user" &&
    eligible[eligible.length - 1]!.text === normalizedPrompt
  ) {
    eligible.pop();
  }
  return eligible.length > maxMessages ? eligible.slice(-maxMessages) : eligible;
}

export function assertOutboundPromptClean(
  scanner: PreSendSecretScanner | undefined,
  req: Partial<
    Pick<
      ExecutorStepRequest,
      | "staticSystemPrefix"
      | "staticSystemSections"
      | "s2SpaceInstructions"
      | "s2WorkspaceSummary"
      | "s2ExtraGuidelines"
      | "s2PromptBundle"
      | "dynamicContext"
      | "activeWorkContextBlock"
      | "externalActiveConstraintsBlock"
      | "prompt"
      | "history"
    >
  >,
): void {
  const active = scanner ?? getPatternOnlySecretScanner();
  const selectedHistory = selectExternalExecutorHistoryEntries(req.history, req.prompt);
  const segments: Array<string | undefined> = [
    req.staticSystemPrefix,
    ...(req.staticSystemSections ? Object.values(req.staticSystemSections) : []),
    req.s2SpaceInstructions,
    req.s2WorkspaceSummary?.spaceName,
    ...(req.s2WorkspaceSummary?.capabilitiesSummary ?? []),
    ...(req.s2ExtraGuidelines ?? []),
    req.dynamicContext,
    req.activeWorkContextBlock,
    req.externalActiveConstraintsBlock,
    ...selectedHistory.map((e) => e.text),
    req.prompt,
  ];
  if (req.s2PromptBundle) {
    segments.push(req.s2PromptBundle.systemPreamble);
    for (const entry of Object.values(req.s2PromptBundle.toolPrompts)) {
      segments.push(entry.snippet, entry.description, ...entry.guidelines);
    }
  }
  for (const segment of segments) {
    if (!segment) continue;
    const res = active.scan(segment);
    if (!res.clean) {
      const kinds = [...new Set(res.findings.map((f) => f.kind))].join(",");
      throw new Error(`PreSendSecretBlocked: outbound executor prompt contained secret pattern (${kinds})`);
    }
  }
}

export function redactExecutorText(text: string, redactor?: OutputRedactor): string {
  const afterVault = redactor && redactor.size() > 0 ? redactor.redactText(text) : text;
  return scrubSecretPatterns(afterVault);
}

/**
 * Scrubs outbound provider wire text with the caller's authorized redactor first (preserving authorized
 * `[REDACTED:<name>]` markers + `provider_api_key` + pattern scrubbing), then silently strips any remaining
 * foreign-space / global Vault secrets into anonymous `[REDACTED]` so 0 plaintext bytes leave the host
 * while 0 secret names or error oracles are leaked to unauthorized callers (`RT-W2-B3`).
 */
export function redactOutboundWireText(
  text: string,
  authorizedRedactor?: OutputRedactor,
  outboundVaultRedactor?: OutputRedactor,
): string {
  const step1 = redactExecutorText(text, authorizedRedactor);
  if (!outboundVaultRedactor || outboundVaultRedactor.size() === 0) return step1;
  return outboundVaultRedactor.redactText(step1, { anonymous: true });
}

export function redactOutboundWireUnknown(
  value: unknown,
  authorizedRedactor?: OutputRedactor,
  outboundVaultRedactor?: OutputRedactor,
): unknown {
  if (typeof value === "string") return redactOutboundWireText(value, authorizedRedactor, outboundVaultRedactor);
  if (Array.isArray(value)) {
    return value.map((v) => redactOutboundWireUnknown(v, authorizedRedactor, outboundVaultRedactor));
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const safeKey = redactOutboundWireText(k, authorizedRedactor, outboundVaultRedactor);
      out[safeKey] = redactOutboundWireUnknown(v, authorizedRedactor, outboundVaultRedactor);
    }
    return out;
  }
  return value;
}

export function emitRedactedExecutorEvent(
  onEvent: ((ev: ExecutorEvent) => void) | undefined,
  redactor: OutputRedactor | undefined,
  ev: ExecutorEvent,
  outboundRedactor?: OutputRedactor,
): void {
  if (!onEvent) return;
  const scrub = (s: string) => redactOutboundWireText(s, redactor, outboundRedactor);
  if (ev.type === "delta" || ev.type === "thinking") {
    onEvent({ ...ev, text: scrub(ev.text) });
  } else if (ev.type === "status") {
    onEvent({ ...ev, ...(ev.detail !== undefined ? { detail: scrub(ev.detail) } : {}) });
  } else if (ev.type === "tool_update") {
    onEvent({ ...ev, delta: scrub(ev.delta) });
  } else if (ev.type === "s2_status") {
    onEvent({ ...ev, detail: scrub(ev.detail) });
  } else if (ev.type === "permission_staged") {
    onEvent({ ...ev, summary: scrub(ev.summary) });
  } else {
    onEvent(ev);
  }
}

/** Resolves a validated mounted folder OR creates an isolated 0700 empty temp dir (never daemon process.cwd()). */
export function prepareIsolatedCwd(
  mountedFolders?: readonly string[],
  opts?: { forceScratchCwd?: boolean },
): { cwd: string; isTemp: boolean; cleanup: () => void } {
  if (!opts?.forceScratchCwd) {
    for (const raw of mountedFolders ?? []) {
      if (!raw || !raw.trim()) continue;
      try {
        const st = fs.lstatSync(raw);
        if (st.isSymbolicLink() || !st.isDirectory()) continue;
        return { cwd: fs.realpathSync(raw), isTemp: false, cleanup: () => {} };
      } catch {
        continue;
      }
    }
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-exec-cwd-"));
  if (process.platform !== "win32") fs.chmodSync(tmpDir, 0o700);
  return {
    cwd: tmpDir,
    isTemp: true,
    cleanup: () => {
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        // best-effort cleanup
      }
    },
  };
}

function resolveCodexNpmWrapperNativeBinary(realPath: string): string | null {
  const normalized = realPath.replace(/\\/g, "/");
  if (!normalized.endsWith("/@openai/codex/bin/codex.js")) return realPath;
  let targetTriple: string | null = null;
  let platformPackage: string | null = null;
  if (process.platform === "linux" || process.platform === "android") {
    if (process.arch === "x64") {
      targetTriple = "x86_64-unknown-linux-musl";
      platformPackage = "@openai/codex-linux-x64";
    } else if (process.arch === "arm64") {
      targetTriple = "aarch64-unknown-linux-musl";
      platformPackage = "@openai/codex-linux-arm64";
    }
  } else if (process.platform === "darwin") {
    if (process.arch === "x64") {
      targetTriple = "x86_64-apple-darwin";
      platformPackage = "@openai/codex-darwin-x64";
    } else if (process.arch === "arm64") {
      targetTriple = "aarch64-apple-darwin";
      platformPackage = "@openai/codex-darwin-arm64";
    }
  } else if (process.platform === "win32") {
    if (process.arch === "x64") {
      targetTriple = "x86_64-pc-windows-msvc";
      platformPackage = "@openai/codex-win32-x64";
    } else if (process.arch === "arm64") {
      targetTriple = "aarch64-pc-windows-msvc";
      platformPackage = "@openai/codex-win32-arm64";
    }
  }
  if (!targetTriple || !platformPackage) return null;
  const binName = process.platform === "win32" ? "codex.exe" : "codex";
  let vendorRoot: string;
  try {
    const req = createRequire(realPath);
    const pkgJson = req.resolve(`${platformPackage}/package.json`);
    vendorRoot = path.join(path.dirname(pkgJson), "vendor");
  } catch {
    vendorRoot = path.join(path.dirname(realPath), "..", "vendor");
  }
  const nativeBin = path.join(vendorRoot, targetTriple, "bin", binName);
  if (!fs.existsSync(nativeBin)) return null;
  try {
    fs.accessSync(nativeBin, fs.constants.X_OK);
    return fs.realpathSync(nativeBin);
  } catch {
    return null;
  }
}

function collectStandardUserCliDirs(): string[] {
  const home = os.homedir();
  if (process.platform === "win32") {
    const appData = process.env.APPDATA ?? path.join(home, "AppData", "Roaming");
    const localAppData = process.env.LOCALAPPDATA ?? path.join(home, "AppData", "Local");
    return [
      path.join(appData, "npm"),
      path.join(localAppData, "Programs"),
      path.join(home, ".local", "bin"),
      path.join(home, ".cargo", "bin"),
      path.join(home, ".volta", "bin"),
      path.join(home, ".bun", "bin"),
    ];
  }
  return [
    "/opt/homebrew/bin",
    "/usr/local/bin",
    path.join(home, ".local", "bin"),
    path.join(home, ".npm-global", "bin"),
    path.join(home, ".cargo", "bin"),
    path.join(home, ".volta", "bin"),
    path.join(home, ".bun", "bin"),
  ];
}

/** Real filesystem + PATH + user-install-dir executable probe (`fs.constants.X_OK`) for external CLI adapters (`Wave E2`). */
export function probeExecutableAvailable(binaryPath: string): { available: boolean; resolvedPath?: string; reason?: string } {
  const trimmed = binaryPath.trim();
  if (!trimmed) return { available: false, reason: "empty binary path" };
  const resolveRunnable = (candidate: string): string | null => {
    try {
      const st = fs.statSync(candidate);
      if (!st.isFile()) return null;
      if (process.platform !== "win32") {
        fs.accessSync(candidate, fs.constants.X_OK);
      }
      const real = fs.realpathSync(candidate);
      return resolveCodexNpmWrapperNativeBinary(real);
    } catch {
      return null;
    }
  };
  const candidateNames =
    process.platform === "win32" && !/\.(exe|cmd|bat)$/iu.test(trimmed)
      ? [trimmed, `${trimmed}.exe`, `${trimmed}.cmd`]
      : [trimmed];
  if (trimmed.includes("/") || trimmed.includes("\\")) {
    for (const name of candidateNames) {
      const abs = path.resolve(name);
      const real = resolveRunnable(abs);
      if (real) return { available: true, resolvedPath: real };
    }
    return { available: false, reason: `binary '${trimmed}' not found or not executable` };
  }
  const hasExplicitEmptyPath = process.env.PATH === "";
  const pathDirs = (process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin")
    .split(path.delimiter)
    .filter((d) => d.length > 0);
  const searchDirs = hasExplicitEmptyPath
    ? []
    : Array.from(new Set([...pathDirs, ...collectStandardUserCliDirs()]));
  for (const dir of searchDirs) {
    for (const name of candidateNames) {
      const candidate = path.join(dir, name);
      const real = resolveRunnable(candidate);
      if (real) {
        return { available: true, resolvedPath: real };
      }
    }
  }
  return { available: false, reason: `binary '${trimmed}' not found on PATH or standard user install directories` };
}

export function createIsolatedTempDir(prefix: string): { dir: string; cleanup: () => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  if (process.platform !== "win32") fs.chmodSync(dir, 0o700);
  return {
    dir,
    cleanup: () => {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // best-effort wipe
      }
    },
  };
}

export function createIsolatedExecHome(prefix = "silan-exec-home-"): {
  dir: string;
  envVars: Record<string, string>;
  cleanup: () => void;
} {
  const tmp = createIsolatedTempDir(prefix);
  return {
    dir: tmp.dir,
    envVars: {
      HOME: tmp.dir,
      XDG_CONFIG_HOME: path.join(tmp.dir, "config"),
      XDG_DATA_HOME: path.join(tmp.dir, "data"),
      XDG_CACHE_HOME: path.join(tmp.dir, "cache"),
    },
    cleanup: tmp.cleanup,
  };
}

function signalProcessGroupOrChild(child: ChildProcess, sig: NodeJS.Signals): void {
  if (process.platform !== "win32" && typeof child.pid === "number" && child.pid > 0) {
    try {
      process.kill(-child.pid, sig);
      return;
    } catch {
      // Fallback to direct child signal if not a process group leader
    }
  }
  try {
    child.kill(sig);
  } catch {
    // ignore
  }
}

export function killChildBounded(child: ChildProcess, graceMs = 1500): void {
  if (child.exitCode !== null || child.signalCode !== null) return;
  signalProcessGroupOrChild(child, "SIGTERM");
  const timer = setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) {
      signalProcessGroupOrChild(child, "SIGKILL");
    }
  }, graceMs);
  timer.unref?.();
}

export function killAndWaitChildBounded(child: ChildProcess, graceMs = 1500): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  killChildBounded(child, graceMs);
  return new Promise<void>((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(guard);
      child.off("close", done);
      child.off("exit", done);
      child.off("error", done);
      resolve();
    };
    const guard = setTimeout(done, graceMs + 250);
    guard.unref?.();
    child.once("close", done);
    child.once("exit", done);
    child.once("error", done);
  });
}

export function sha256Text(text: string): string {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex");
}

export function parseStructuredPayload(text: string): Record<string, unknown> | undefined {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  try {
    const parsed = JSON.parse(candidate) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Not structured JSON
  }
  return undefined;
}
