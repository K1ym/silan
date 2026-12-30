import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { zeroBuffer, type OutputRedactor, type PreSendSecretScanner } from "../../../secrets/src/index.ts";
import type { CompartmentEnvelopeStore } from "../effects/envelope-store.ts";
import { resolveModelProfile } from "../model/context-window.ts";
import {
  resolveOptionalExplicitSpendCapUsd,
  UnrepresentableSpendCapError,
  UnverifiedModelPricingError,
} from "../model/spend-tracker.ts";
import {
  buildNativeSessionHistoryWatermark,
  formatExternalActiveWorkTailBlock,
  formatExternalExecutorHistory,
  formatResumedInterveningHistory,
  normalizeNativeSessionSlotKey,
  resolveNativeSessionStorageTarget,
  sanitizeExternalExecutorStepRequest,
  type NativeSessionHistoryWatermark,
  type ResolvedNativeSessionTarget,
} from "./s2-adapter-helpers.ts";
import {
  buildWhitelistedEnv,
  createExecutorStreamRedactors,
  createIsolatedExecHome,
  emitRedactedExecutorEvent,
  extractCustomGatewayMetadata,
  killAndWaitChildBounded,
  killChildBounded,
  parseStructuredPayload,
  prepareIsolatedCwd,
  probeExecutableAvailable,
  redactOutboundWireText,
  resolveEffectiveStepCostCapUsd,
  resolveStepApiKeyBuffer,
  sha256Text,
  type ExecutorCapabilities,
  type ExecutorIsolationLaunchResult,
  type ExecutorPort,
  type ExecutorStepRequest,
  type ExecutorStepResult,
  type ExecutorToolTranscript,
} from "./types.ts";

export interface ClaudeCliExecutorAdapterOptions {
  binaryPath?: string;
  mcpConfigPath?: string;
  envelopeStore?: CompartmentEnvelopeStore;
  redactor?: OutputRedactor;
  scanner?: PreSendSecretScanner;
  nowMs?: () => number;
}

interface StoredClaudeCliSession {
  ownership?: {
    ownerSpaceId?: string | null;
    ownerBotId?: string | null;
    runId?: string | null;
    slotKey?: string;
  };
  sessionId: string;
  files?: Record<string, string>;
  historyWatermark?: NativeSessionHistoryWatermark;
}

function sanitizeClaudeSessionId(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const clean = raw.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  if (clean.length === 0 || clean.length > 256) return undefined;
  return clean;
}

export function buildClaudeSessionArtifactId(sessionId: string, normalizedSlotKey?: string): string {
  const sessionDigest = sha256Text(sessionId);
  if (normalizedSlotKey !== undefined) {
    const cleanSlot = normalizeNativeSessionSlotKey(normalizedSlotKey);
    return `claude_cli_slot_${sha256Text(cleanSlot).slice(0, 16)}_${sessionDigest.slice(0, 16)}`;
  }
  return `claude_cli_${sessionDigest.slice(0, 24)}`;
}

function collectClaudeSessionFiles(claudeDir: string): Record<string, string> {
  if (!fs.existsSync(claudeDir)) return {};
  const files: Record<string, string> = {};
  let count = 0;
  const walk = (dir: string, relBase: string) => {
    if (count >= 64) return;
    for (const name of fs.readdirSync(dir).sort()) {
      if (count >= 64) return;
      const full = path.join(dir, name);
      const rel = relBase ? `${relBase}/${name}` : name;
      const st = fs.lstatSync(full);
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) walk(full, rel);
      else if (st.isFile() && st.size <= 4 * 1024 * 1024) {
        files[rel] = fs.readFileSync(full, "utf8");
        count += 1;
      }
    }
  };
  walk(claudeDir, "");
  return files;
}

function restoreClaudeSessionFiles(claudeDir: string, files: Record<string, string>): void {
  fs.mkdirSync(claudeDir, { recursive: true, mode: 0o700 });
  for (const [rel, content] of Object.entries(files)) {
    if (!rel || rel.includes("..") || rel.includes("\0") || path.isAbsolute(rel)) continue;
    const target = path.resolve(claudeDir, rel);
    if (!target.startsWith(`${claudeDir}${path.sep}`)) continue;
    fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
    fs.writeFileSync(target, content, { mode: 0o600 });
  }
}

const CLAUDE_CLI_MIN_DECIMALS = 4;
const CLAUDE_CLI_MAX_DECIMALS = 12;

function toPlainFixedDecimalFloor(value: number, minDecimals: number, maxDecimals: number): string | null {
  const raw = value.toString().toLowerCase();
  const [mantissa, expPart] = raw.split("e");
  const exp = expPart !== undefined ? Number(expPart) : 0;
  const [mInt, mFrac = ""] = mantissa!.split(".");
  const digits = `${mInt}${mFrac}`;
  const dotPos = mInt!.length + exp;

  let intStr: string;
  let fracStr: string;
  if (dotPos <= 0) {
    intStr = "0";
    fracStr = `${"0".repeat(-dotPos)}${digits}`;
  } else if (dotPos >= digits.length) {
    intStr = `${digits}${"0".repeat(dotPos - digits.length)}`;
    fracStr = "";
  } else {
    intStr = digits.slice(0, dotPos);
    fracStr = digits.slice(dotPos);
  }
  intStr = intStr.replace(/^0+(?=\d)/, "") || "0";

  let scaled = BigInt(`${intStr}${fracStr.slice(0, maxDecimals).padEnd(maxDecimals, "0")}`);
  if (scaled <= 0n) return null;

  const formatScaled = (n: bigint): string => {
    const padded = n.toString().padStart(maxDecimals + 1, "0");
    const whole = padded.slice(0, padded.length - maxDecimals);
    const fracFull = padded.slice(padded.length - maxDecimals);
    const trimmed = fracFull.replace(/0+$/, "");
    const frac = trimmed.length < minDecimals ? trimmed.padEnd(minDecimals, "0") : trimmed;
    return `${whole}.${frac}`;
  };

  let formatted = formatScaled(scaled);
  while (scaled > 0n && Number(formatted) > value) {
    scaled -= 1n;
    if (scaled <= 0n) return null;
    formatted = formatScaled(scaled);
  }
  const parsed = Number(formatted);
  return Number.isFinite(parsed) && parsed > 0 && parsed <= value ? formatted : null;
}

/**
 * Formats an optional explicit USD cap as a plain non-scientific decimal string (`0 < Number(out) <= maxCostUsd`).
 * Never amplifies by rounding up, never emits zero (`0.000000`), and never silently drops invalid or sub-quantum caps.
 */
export function formatClaudeCliMaxBudgetUsd(maxCostUsd?: number | null): string | null {
  const cap = resolveOptionalExplicitSpendCapUsd(maxCostUsd, "maxCostUsd");
  if (cap === null) return null;
  const formatted = toPlainFixedDecimalFloor(cap, CLAUDE_CLI_MIN_DECIMALS, CLAUDE_CLI_MAX_DECIMALS);
  if (!formatted) {
    throw new UnrepresentableSpendCapError({
      requestedUsd: cap,
      minimumRepresentableUsd: 10 ** -CLAUDE_CLI_MAX_DECIMALS,
    });
  }
  return formatted;
}

/** Builds mandatory zero-SDK isolation flags for `claude` CLI (zero built-in tools, zero ambient config/session). */
export function buildClaudeCliArgs(
  maxCostUsd?: number | null,
  opts?: {
    modelId?: string;
    mcpConfigPath?: string;
    appendSystemPrompt?: string;
    jsonSchema?: Record<string, unknown>;
    resumeSessionId?: string;
    allowSessionPersistence?: boolean;
  },
): string[] {
  const explicitBudget = formatClaudeCliMaxBudgetUsd(maxCostUsd);
  const args = [
    "-p",
    "--output-format", "stream-json",
    "--verbose",
    "--include-partial-messages",
    "--input-format", "stream-json",
    "--permission-mode", "dontAsk",
    "--tools", "",
    ...(opts?.allowSessionPersistence === true ? [] : ["--no-session-persistence"]),
    "--strict-mcp-config",
    "--setting-sources", "",
    ...(explicitBudget !== null ? ["--max-budget-usd", explicitBudget] : []),
  ];
  if (opts?.resumeSessionId) args.push("--resume", opts.resumeSessionId);
  if (opts?.modelId) args.push("--model", opts.modelId);
  if (opts?.appendSystemPrompt) args.push("--append-system-prompt", opts.appendSystemPrompt);
  if (opts?.jsonSchema) args.push("--json-schema", JSON.stringify(opts.jsonSchema));
  if (opts?.mcpConfigPath) args.push("--mcp-config", opts.mcpConfigPath);
  return args;
}

/**
 * Compliant zero-SDK subprocess bridge for `claude` CLI (`harness: "claude"`, Wave E2 `--unshare-all` + B1 continuity).
 * Zero `@anthropic-ai/claude-agent-sdk` dependency (`BOUNDARY-2`); enforces `--tools ""`, `--setting-sources ""`,
 * `--strict-mcp-config`, ephemeral `0600` `--mcp-config` -> `/run/silan/mcp.sock`, Rank-8 `ExecutorIsolationLauncher`,
 * Space/Bot-KEK encrypted session slots with `historyWatermark`, active-work tail context, RAM-only API key lease
 * zeroed immediately, and dual-layer OutputRedactor scrubbing.
 */
export class ClaudeCliExecutorAdapter implements ExecutorPort {
  readonly recordsSpendDirectly = false;
  readonly capabilities: ExecutorCapabilities;
  readonly usesDefaultHostBinary: boolean;

  private readonly binaryPath: string;
  private readonly mcpConfigPath?: string;
  private readonly envelopeStore?: CompartmentEnvelopeStore;
  private readonly redactor?: OutputRedactor;
  private readonly scanner?: PreSendSecretScanner;
  private readonly nowMs: () => number;

  constructor(opts: ClaudeCliExecutorAdapterOptions = {}) {
    this.usesDefaultHostBinary = opts.binaryPath === undefined || opts.binaryPath.trim() === "claude";
    this.binaryPath = opts.binaryPath ?? "claude";
    this.mcpConfigPath = opts.mcpConfigPath;
    this.envelopeStore = opts.envelopeStore;
    this.redactor = opts.redactor;
    this.scanner = opts.scanner;
    this.nowMs = opts.nowMs ?? (() => Date.now());
    this.capabilities = {
      harness: "claude",
      supportsStreaming: true,
      supportsResume: Boolean(opts.envelopeStore),
      supportsToolCalls: true,
      supportsStructuredOutput: true,
      requiresExternalBinary: true,
    };
  }

  private loadVerifiedResumeSession(
    req: ExecutorStepRequest,
    sessionTarget: ResolvedNativeSessionTarget | null,
  ): { sessionId: string; files?: Record<string, string>; historyWatermark?: NativeSessionHistoryWatermark } | undefined {
    if (!this.envelopeStore || !sessionTarget || !req.resumeSessionId) return undefined;
    const artifactId = buildClaudeSessionArtifactId(req.resumeSessionId, sessionTarget.normalizedSlotKey);
    const saved = this.envelopeStore.loadCompartmentArtifact<StoredClaudeCliSession>(
      sessionTarget.compartmentId,
      "sessions",
      artifactId,
    );
    const expectedSpaceId = req.spaceId ?? null;
    const expectedOwnerBotId = req.botId ?? "brain";
    const own = saved?.ownership;
    const slotMatches =
      sessionTarget.normalizedSlotKey !== undefined
        ? own?.slotKey === sessionTarget.normalizedSlotKey
        : own?.slotKey === undefined;
    const ownershipValid =
      slotMatches &&
      (own && typeof own === "object"
        ? (own.ownerBotId ?? "brain") === expectedOwnerBotId && (own.ownerSpaceId ?? null) === expectedSpaceId
        : expectedSpaceId === null);
    const sid = sanitizeClaudeSessionId(saved?.sessionId ?? req.resumeSessionId);
    if (saved && ownershipValid && sid) {
      return {
        sessionId: sid,
        ...(saved.files ? { files: saved.files } : {}),
        ...(saved.historyWatermark ? { historyWatermark: saved.historyWatermark } : {}),
      };
    }
    return undefined;
  }

  private saveSessionSnapshot(
    req: ExecutorStepRequest,
    sessionTarget: ResolvedNativeSessionTarget | null,
    sessionId: string,
    files: Record<string, string>,
    assistantReply: string,
  ): void {
    if (!this.envelopeStore || !sessionTarget || !sessionId) return;
    const now = this.nowMs();
    const historyWatermark = buildNativeSessionHistoryWatermark({
      history: req.history,
      prompt: req.prompt,
      assistantReply,
      nowMs: now,
    });
    const artifactId = buildClaudeSessionArtifactId(sessionId, sessionTarget.normalizedSlotKey);
    this.envelopeStore.saveCompartmentArtifact(
      sessionTarget.compartmentId,
      "sessions",
      artifactId,
      {
        ownership: {
          ownerSpaceId: req.spaceId ?? null,
          ownerBotId: req.botId ?? "brain",
          runId: req.runId ?? null,
          ...(sessionTarget.normalizedSlotKey !== undefined ? { slotKey: sessionTarget.normalizedSlotKey } : {}),
        },
        sessionId,
        files,
        historyWatermark,
      },
      now,
    );
  }

  async isAvailable(): Promise<{ available: boolean; reason?: string }> {
    const probed = probeExecutableAvailable(this.binaryPath);
    return probed.available ? { available: true } : { available: false, reason: probed.reason ?? "claude binary not found" };
  }

  async executeStep(req: ExecutorStepRequest): Promise<ExecutorStepResult> {
    const activeRedactor = req.redactor ?? this.redactor;
    const outRed = req.outboundRedactor;
    const scrubText = (s: string) => redactOutboundWireText(s, activeRedactor, outRed);
    const activeScanner = req.scanner ?? this.scanner;
    req = sanitizeExternalExecutorStepRequest(req, activeScanner, activeRedactor);
    if (req.signal.aborted) throw new Error("ExecutorAborted: signal already aborted before claude CLI");
    const effectiveMaxCost = resolveEffectiveStepCostCapUsd(req.maxCostUsd, req.capCeiling.maxSpendUsdPerTurn);
    if (effectiveMaxCost !== null) {
      const profile = resolveModelProfile({
        provider: req.provider,
        modelId: req.modelId,
        isCustomGatewayProvider: Boolean(req.customGateway),
        gatewayMetadata: extractCustomGatewayMetadata(req.provider, req.modelId, req.customGateway),
      });
      const nativeAnthropicCliPriced =
        !req.customGateway &&
        req.provider.trim().toLowerCase() === "anthropic" &&
        /^claude-(?:3|4|(?:sonnet|opus|haiku)-[34])(?:[-.]|$)/i.test(req.modelId.trim());
      if (profile.pricing.status === "unknown" && !nativeAnthropicCliPriced) {
        throw new UnverifiedModelPricingError({
          scope: "task",
          spentUsd: 0,
          limitUsd: effectiveMaxCost,
          provider: req.provider,
          modelId: req.modelId,
        });
      }
    }
    const sessionTarget = resolveNativeSessionStorageTarget(req);
    const canPersistSession = Boolean(this.envelopeStore && sessionTarget);
    const resumeSession = this.loadVerifiedResumeSession(req, sessionTarget);
    const isResumingSession = Boolean(resumeSession);

    const startMs = this.nowMs();
    const useWorktree = Boolean(req.worktreeDir && req.capCeiling.allowFileWrite);
    const isolatedCwd = useWorktree
      ? { cwd: req.worktreeDir!, isTemp: false, cleanup: () => {} }
      : req.scratchCwd
        ? { cwd: req.scratchCwd, isTemp: false, cleanup: () => {} }
        : prepareIsolatedCwd(req.mountedFolders, { forceScratchCwd: true });
    const isolatedHome = createIsolatedExecHome("silan-exec-home-");
    const claudeStateDir = path.join(isolatedHome.dir, ".claude");
    if (canPersistSession) {
      fs.mkdirSync(claudeStateDir, { recursive: true, mode: 0o700 });
      if (resumeSession?.files) restoreClaudeSessionFiles(claudeStateDir, resumeSession.files);
    }
    const keyBuf = resolveStepApiKeyBuffer(req);

    let launch: ExecutorIsolationLaunchResult | null = null;
    let child: ReturnType<typeof spawn> | null = null;
    const baseEnv = buildWhitelistedEnv({
      ...isolatedHome.envVars,
      ...(req.mcpBridge ? { SILAN_MCP_BRIDGE_TOKEN: req.mcpBridge.token } : {}),
    });

    try {
      let effectiveMcpConfig = this.mcpConfigPath;
      const mcpConfigHostPath = path.join(isolatedCwd.cwd, ".silan-mcp-config.json");
      const roBinds: Array<{ hostPath: string; sandboxPath?: string }> = [];

      if (req.mcpBridge) {
        const bridgeInSandbox = req.isolationLauncher
          ? "/opt/silan-bridge/apps/cli/src/mcp-bridge-stdio.ts"
          : path.resolve("apps/cli/src/mcp-bridge-stdio.ts");
        const socketArg = req.isolationLauncher ? "/run/silan/mcp.sock" : req.mcpBridge.socketPath;
        const cfg = {
          mcpServers: {
            silan: {
              command: fs.realpathSync(process.execPath),
              args: [bridgeInSandbox, "--socket", socketArg],
            },
          },
        };
        fs.writeFileSync(mcpConfigHostPath, JSON.stringify(cfg), { mode: 0o600 });
        effectiveMcpConfig = mcpConfigHostPath;
      } else if (effectiveMcpConfig && fs.existsSync(effectiveMcpConfig)) {
        roBinds.push({ hostPath: effectiveMcpConfig, sandboxPath: effectiveMcpConfig });
      }

      const cliArgs = buildClaudeCliArgs(effectiveMaxCost, {
        modelId: req.modelId,
        mcpConfigPath: effectiveMcpConfig,
        appendSystemPrompt: req.staticSystemPrefix || undefined,
        jsonSchema: req.outputSchema,
        ...(isResumingSession ? { resumeSessionId: resumeSession!.sessionId } : {}),
        ...(canPersistSession ? { allowSessionPersistence: true } : {}),
      });

      emitRedactedExecutorEvent(req.onEvent, activeRedactor, { type: "status", state: "thinking" }, outRed);
      if (req.isolationLauncher) {
        const launchEnv: Record<string, string | undefined> = {
          ...(keyBuf ? { ANTHROPIC_API_KEY: keyBuf.toString("utf8") } : {}),
          ...(req.mcpBridge ? { SILAN_MCP_BRIDGE_TOKEN: req.mcpBridge.token } : {}),
        };
        launch = await req.isolationLauncher.prepareLaunch({
          harness: "claude",
          commandArgv: [this.binaryPath, ...cliArgs],
          scratchCwd: isolatedCwd.cwd,
          env: launchEnv,
          roBindPaths: roBinds,
          ...(canPersistSession ? { rwBindPaths: [{ hostPath: claudeStateDir, sandboxPath: "/home/sandbox/.claude" }] } : {}),
          mcpSocketPath: req.mcpBridge?.socketPath,
          allowedEgressOrigins: req.allowedEgressOrigins,
          allowLocalGatewayOrigins: req.allowLocalGatewayOrigins,
          ...(req.authProfileDir ? { authProfileDir: req.authProfileDir } : {}),
          ...(req.authProfileMountTarget ? { authProfileMountTarget: req.authProfileMountTarget } : {}),
          signal: req.signal,
        });
        delete launchEnv.ANTHROPIC_API_KEY;
        if (keyBuf) zeroBuffer(keyBuf);
        child = spawn(launch.command, launch.args, {
          shell: false,
          detached: process.platform !== "win32",
          cwd: launch.cwd,
          env: launch.env,
          stdio: ["pipe", "pipe", "pipe"],
        });
        delete launch.env.ANTHROPIC_API_KEY;
      } else {
        if (keyBuf) baseEnv.ANTHROPIC_API_KEY = keyBuf.toString("utf8");
        child = spawn(this.binaryPath, cliArgs, {
          shell: false,
          detached: process.platform !== "win32",
          cwd: isolatedCwd.cwd,
          env: baseEnv,
          stdio: ["pipe", "pipe", "pipe"],
        });
        delete baseEnv.ANTHROPIC_API_KEY;
        if (keyBuf) zeroBuffer(keyBuf);
      }
    } catch (err) {
      delete baseEnv.ANTHROPIC_API_KEY;
      if (keyBuf) zeroBuffer(keyBuf);
      await launch?.cleanup().catch(() => {});
      isolatedHome.cleanup();
      isolatedCwd.cleanup();
      throw err;
    }

    let spawnError: Error | null = null;
    const exitPromise = new Promise<number | null>((resolve) => {
      child!.on("error", (err) => { spawnError = err; resolve(null); });
      child!.once("close", (code) => resolve(code));
    });
    child.stdin?.on("error", () => {});

    const onAbort = () => killChildBounded(child!);
    req.signal.addEventListener("abort", onAbort, { once: true });

    const streamRedactors = createExecutorStreamRedactors(req.onEvent, activeRedactor, outRed);
    const chunks: string[] = [];
    let streamedDeltaCount = 0;
    let stderrRing = Buffer.alloc(0);
    const toolTranscripts: ExecutorToolTranscript[] = [];
    const activeToolNames = new Map<string, string>();
    let finalResultText = "";
    let capturedSessionId: string | undefined;
    let inputTokens = 0;
    let outputTokens = 0;
    let cacheReadTokens = 0;
    let cacheWriteTokens = 0;
    let costUsd = 0;
    let hasReportedUsage = false;

    const notifyUsage = () => {
      req.onUsageObserved?.({
        inputTokens,
        outputTokens,
        cacheReadTokens,
        cacheWriteTokens,
        costUsd: Number(Math.max(0, costUsd).toFixed(6)),
        usageOrigin: hasReportedUsage ? "reported" : "unavailable",
      });
    };

    const handleDeltaEvent = (delta: { type?: string; text?: string; thinking?: string } | undefined) => {
      if (delta?.type === "text_delta" && typeof delta.text === "string") {
        streamedDeltaCount += 1;
        const safe = streamRedactors.pushDelta(delta.text);
        if (safe) chunks.push(safe);
      } else if (delta?.type === "thinking_delta" && typeof delta.thinking === "string") {
        streamRedactors.pushThinking(delta.thinking);
      }
    };

    try {
      child.stderr!.on("data", (d: Buffer) => {
        const buf = Buffer.isBuffer(d) ? d : Buffer.from(d);
        if (buf.byteLength >= 16_384) stderrRing = Buffer.from(buf.subarray(buf.byteLength - 16_384));
        else {
          const merged = Buffer.concat([stderrRing, buf]);
          stderrRing = merged.byteLength > 16_384 ? Buffer.from(merged.subarray(merged.byteLength - 16_384)) : merged;
        }
      });
      const historyBlock = isResumingSession
        ? formatResumedInterveningHistory(req.history, resumeSession!.historyWatermark, req.prompt)
        : formatExternalExecutorHistory(req.history, { currentPrompt: req.prompt });
      const activeWorkTailBlock = formatExternalActiveWorkTailBlock(req.activeWorkContextBlock, {
        scanner: activeScanner,
        redactor: activeRedactor,
        outboundRedactor: req.outboundRedactor,
      });
      const fullPrompt = [
        req.dynamicContext ? `[Context Manifest]\n${req.dynamicContext}` : "",
        historyBlock,
        `[Task]\n${req.prompt}`,
        activeWorkTailBlock,
      ].filter(Boolean).join("\n\n");
      child.stdin!.write(`${JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "text", text: fullPrompt }] } })}\n`);
      child.stdin!.end();

      const rl = readline.createInterface({ input: child.stdout!, crlfDelay: Infinity });
      for await (const line of rl) {
        if (!line.trim()) continue;
        let obj: Record<string, unknown>;
        try { obj = JSON.parse(line) as Record<string, unknown>; } catch { continue; }
        const sidCandidate = sanitizeClaudeSessionId(obj.session_id ?? obj.sessionId);
        if (sidCandidate) capturedSessionId = sidCandidate;
        const evType = String(obj.type ?? "");
        if (evType === "stream_event") {
          const inner = obj.event as { type?: string; delta?: { type?: string; text?: string; thinking?: string } } | undefined;
          if (inner?.type === "content_block_delta") handleDeltaEvent(inner.delta);
        } else if (evType === "content_block_delta") {
          handleDeltaEvent(obj.delta as { type?: string; text?: string; thinking?: string } | undefined);
        } else if (evType === "assistant") {
          const content = (obj.message as { content?: Array<{ type?: string; text?: string; name?: string; id?: string }> } | undefined)?.content ?? [];
          for (const blk of content) {
            if (blk.type === "text" && typeof blk.text === "string" && streamedDeltaCount === 0) {
              const safe = streamRedactors.pushDelta(blk.text);
              if (safe) chunks.push(safe);
            } else if (blk.type === "tool_use" && blk.name) {
              const callId = blk.id ?? `cl_${sha256Text(blk.name).slice(0, 10)}`;
              activeToolNames.set(callId, blk.name);
              emitRedactedExecutorEvent(req.onEvent, activeRedactor, { type: "tool_start", toolName: blk.name, callId }, outRed);
              if (!req.mcpBridge) {
                const emptyHash = sha256Text("");
                emitRedactedExecutorEvent(req.onEvent, activeRedactor, { type: "tool_end", toolName: blk.name, callId, status: "blocked", outputSha256: emptyHash }, outRed);
                toolTranscripts.push({ toolName: blk.name, status: "blocked", outputSha256: emptyHash, excerpt: "tool_disabled" });
              }
            }
          }
        } else if (evType === "tool_result" || (evType === "user" && Array.isArray((obj.message as { content?: unknown[] } | undefined)?.content))) {
          const blocks = evType === "tool_result"
            ? [obj]
            : ((obj.message as { content?: Array<Record<string, unknown>> }).content ?? []).filter((b) => b.type === "tool_result");
          for (const blk of blocks) {
            const callId = String(blk.tool_use_id ?? blk.id ?? "cl_tool");
            const toolName = activeToolNames.get(callId) ?? String(blk.tool_name ?? "mcp_tool");
            const isError = Boolean(blk.is_error);
            const excerpt = scrubText(JSON.stringify(blk.content ?? "")).slice(0, 400);
            const outputSha256 = sha256Text(excerpt);
            const status = isError ? "error" : "ok";
            emitRedactedExecutorEvent(req.onEvent, activeRedactor, { type: "tool_end", toolName, callId, status, outputSha256 }, outRed);
            toolTranscripts.push({ toolName, status, outputSha256, excerpt });
          }
        } else if (evType === "result") {
          if (typeof obj.result === "string") finalResultText = obj.result;
          if (typeof obj.total_cost_usd === "number" && Number.isFinite(obj.total_cost_usd)) {
            costUsd = Math.max(0, obj.total_cost_usd);
            hasReportedUsage = true;
          }
          const u = obj.usage as Record<string, unknown> | undefined;
          if (u) {
            inputTokens = Number(u.input_tokens ?? inputTokens);
            outputTokens = Number(u.output_tokens ?? outputTokens);
            cacheReadTokens = Number(u.cache_read_input_tokens ?? cacheReadTokens);
            cacheWriteTokens = Number(u.cache_creation_input_tokens ?? cacheWriteTokens);
            hasReportedUsage = true;
          }
          if (hasReportedUsage) notifyUsage();
        }
      }

      const tail = streamRedactors.flushAll();
      if (tail.deltaTail) chunks.push(tail.deltaTail);
      const exitCode = await exitPromise;
      if (spawnError) throw new Error(`ClaudeCliSpawnFailed: ${(spawnError as Error).message}`);
      if (req.signal.aborted) throw new Error("ExecutorAborted: claude CLI aborted");
      if (exitCode !== 0) {
        const errPreview = scrubText(stderrRing.toString("utf8").trim()).slice(0, 300);
        throw new Error(`ClaudeCliFailed (exit=${exitCode}): ${errPreview || "nonzero exit"}`);
      }

      const finalText = scrubText((finalResultText || chunks.join("")).trim());
      const resolvedSessionId =
        capturedSessionId ??
        resumeSession?.sessionId ??
        (canPersistSession
          ? `claude_${sha256Text(`${req.runId}:${sessionTarget!.normalizedSlotKey ?? ""}`).slice(0, 16)}`
          : undefined);
      if (canPersistSession && resolvedSessionId) {
        this.saveSessionSnapshot(req, sessionTarget, resolvedSessionId, collectClaudeSessionFiles(claudeStateDir), finalText);
      }
      const structuredPayload = parseStructuredPayload(finalText);
      const actualCost = Number(Math.max(0, costUsd).toFixed(6));
      if (!hasReportedUsage) notifyUsage();
      emitRedactedExecutorEvent(req.onEvent, activeRedactor, { type: "usage", inputTokens, outputTokens, costUsd: actualCost }, outRed);
      emitRedactedExecutorEvent(req.onEvent, activeRedactor, { type: "status", state: "done" }, outRed);

      return {
        text: finalText,
        ...(structuredPayload ? { structuredPayload } : {}),
        ...(resolvedSessionId ? { sessionId: resolvedSessionId } : {}),
        toolTranscripts,
        usage: { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, costUsd: actualCost, durationMs: Math.max(0, this.nowMs() - startMs) },
        usageOrigin: hasReportedUsage ? "reported" : "unavailable",
        harness: "claude",
        provider: req.provider,
        modelId: req.modelId,
      };
    } finally {
      try { fs.unlinkSync(path.join(isolatedCwd.cwd, ".silan-mcp-config.json")); } catch { /* ignore */ }
      streamRedactors.flushAll();
      req.signal.removeEventListener("abort", onAbort);
      await killAndWaitChildBounded(child);
      await launch?.cleanup().catch(() => {});
      isolatedHome.cleanup();
      isolatedCwd.cleanup();
    }
  }
}
