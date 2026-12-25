import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type AgentSession,
  type AgentSessionEvent,
  type CreateAgentSessionOptions,
  type CreateAgentSessionResult,
  type FileEntry,
  type SessionEntry,
  type SessionHeader,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import type { BotCapPreset } from "../../../contracts/src/index.ts";
import { zeroBuffer, type OutputRedactor, type PreSendSecretScanner } from "../../../secrets/src/index.ts";
import type { CompartmentEnvelopeStore } from "../effects/envelope-store.ts";
import { createOpenAiCompatibleProvider } from "../model/openai-compatible.ts";
import { BudgetExceededError } from "../model/spend-tracker.ts";
import {
  buildNativeSessionArtifactId,
  formatExternalActiveWorkTailBlock,
  formatExternalExecutorHistory,
  resolveNativeSessionStorageTarget,
  sanitizeExternalExecutorStepRequest,
  type ResolvedNativeSessionTarget,
} from "./s2-adapter-helpers.ts";
import {
  createExecutorStreamRedactors,
  createIsolatedTempDir,
  emitRedactedExecutorEvent,
  killAndWaitChildBounded,
  killChildBounded,
  parseStructuredPayload,
  prepareIsolatedCwd,
  redactExecutorText,
  resolveStepApiKeyBuffer,
  sha256Text,
  type ExecutorCapabilities,
  type ExecutorIsolationLaunchResult,
  type ExecutorPort,
  type ExecutorStepRequest,
  type ExecutorStepResult,
  type ExecutorToolTranscript,
} from "./types.ts";

export interface SilanPiToolMetadata {
  readonly effectClass: "pure_read" | "reversible" | "irreversible";
  readonly requiresFileWrite?: boolean;
  readonly requiresBrowser?: boolean;
  readonly requiresExternalEgress?: boolean;
}

export type SilanPiToolDefinition = ToolDefinition & { readonly silanMeta?: SilanPiToolMetadata };

export interface PiCodingExecutorAdapterOptions {
  customTools?: readonly SilanPiToolDefinition[];
  envelopeStore?: CompartmentEnvelopeStore;
  redactor?: OutputRedactor;
  scanner?: PreSendSecretScanner;
  configureModelRuntime?: (runtime: ModelRuntime) => void | Promise<void>;
  createSessionFn?: (opts: CreateAgentSessionOptions) => Promise<Pick<CreateAgentSessionResult, "session">>;
  nowMs?: () => number;
}

function isToolAllowedByCapCeiling(tool: SilanPiToolDefinition, cap: BotCapPreset): boolean {
  if (tool.silanMeta) {
    if (tool.silanMeta.requiresFileWrite && !cap.allowFileWrite) return false;
    if (tool.silanMeta.requiresBrowser && !cap.allowBrowser) return false;
    if (tool.silanMeta.requiresExternalEgress && !cap.allowExternalEgress) return false;
    if (tool.silanMeta.effectClass === "irreversible" && !cap.allowedRights.includes("Export") && !cap.allowedRights.includes("Commit")) {
      return false;
    }
    return true;
  }
  const lower = tool.name.toLowerCase();
  if (!cap.allowFileWrite && /(write|edit|delete|remove|patch|mkdir|move|rename|bash|shell|exec)/i.test(lower)) return false;
  if (!cap.allowBrowser && /(browser|playwright|navigate|click|dom)/i.test(lower)) return false;
  if (!cap.allowExternalEgress && /(fetch|http|curl|web|mcp|webhook|upload|send|publish|email)/i.test(lower)) return false;
  return true;
}

export function filterPiCustomTools(
  allTools: readonly SilanPiToolDefinition[],
  allowedTools: readonly string[],
  capCeiling: BotCapPreset,
): SilanPiToolDefinition[] {
  const allowSet = new Set(allowedTools.map((t) => t.trim()).filter(Boolean));
  if (allowSet.size === 0) return [];
  return allTools.filter((tool) => allowSet.has(tool.name) && isToolAllowedByCapCeiling(tool, capCeiling));
}

function extractLastAssistantText(session: Pick<AgentSession, "messages">): string {
  const msgs = session.messages ?? [];
  for (let i = msgs.length - 1; i >= 0; i--) {
    const msg = msgs[i] as { role?: string; content?: unknown };
    if (msg.role !== "assistant") continue;
    if (typeof msg.content === "string") return msg.content;
    if (Array.isArray(msg.content)) {
      return msg.content
        .filter((b): b is { type: string; text?: string } => Boolean(b && typeof b === "object"))
        .filter((b) => b.type === "text" && typeof b.text === "string")
        .map((b) => b.text!)
        .join("");
    }
  }
  return "";
}

function extractSessionEntryText(entry: SessionEntry): string {
  const raw = entry as unknown as { type?: string; message?: { content?: unknown } };
  if (raw.type !== "message" || !raw.message) return "";
  const content = raw.message.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .filter((b): b is { type?: string; text?: string } => Boolean(b && typeof b === "object"))
      .filter((b) => typeof b.text === "string")
      .map((b) => b.text!)
      .join("");
  }
  return "";
}

function extractHistoryMessageText(msg: ExecutorStepRequest["history"] extends ReadonlyArray<infer T> | undefined ? T : never): string {
  const content = (msg as { content?: unknown }).content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .filter((b): b is { type?: string; text?: string } => Boolean(b && typeof b === "object"))
      .filter((b) => b.type === "text" && typeof b.text === "string")
      .map((b) => b.text!)
      .join("");
  }
  return "";
}

/**
 * When resuming a Pi native session after intervening turns executed by another harness
 * (e.g. `S2 -> Pi -> Codex -> Pi`), returns ONLY the delta history messages newer than
 * Pi's saved session entries so Pi stays aware of cross-executor turns without duplicating
 * turns already stored inside `resumeSession.entries`.
 */
function buildResumedPiHistoryContext(
  history: ExecutorStepRequest["history"],
  resumeSession: { entries: SessionEntry[] } | undefined,
  currentPrompt: string,
): string {
  if (!resumeSession) {
    return formatExternalExecutorHistory(history, { currentPrompt });
  }
  if (!history || history.length === 0) return "";
  const entryTexts = resumeSession.entries.map(extractSessionEntryText).filter((t) => t.trim().length > 0);
  if (entryTexts.length === 0) {
    return formatExternalExecutorHistory(history, { currentPrompt });
  }
  let lastCoveredIdx = -1;
  for (let i = history.length - 1; i >= 0; i -= 1) {
    const m = history[i]!;
    if (m.role !== "user" && m.role !== "assistant") continue;
    const text = extractHistoryMessageText(m).trim();
    if (!text) continue;
    const needle = text.length > 160 ? text.slice(0, 160) : text;
    if (entryTexts.some((et) => et.includes(needle))) {
      lastCoveredIdx = i;
      break;
    }
  }
  if (lastCoveredIdx === -1) return "";
  const intervening = history.slice(lastCoveredIdx + 1);
  return intervening.length > 0 ? formatExternalExecutorHistory(intervening, { currentPrompt }) : "";
}

interface StoredPiSession {
  ownership?: {
    ownerSpaceId?: string | null;
    ownerBotId?: string | null;
    runId?: string | null;
    slotKey?: string;
  };
  sessionId?: string;
  header?: SessionHeader | null;
  entries?: SessionEntry[];
}

/**
 * Production ExecutorPort over @earendil-works/pi-coding-agent (MIT, Wave E2 confined subprocess parity).
 * When `req.isolationLauncher` is provided and no test `createSessionFn` is injected, executes Pi inside
 * a dedicated `pi-worker-entry.ts` subprocess under `bwrap --unshare-all` + `/run/silan/{mcp,egress}.sock`.
 */
export class PiCodingExecutorAdapter implements ExecutorPort {
  readonly recordsSpendDirectly = false;
  readonly capabilities: ExecutorCapabilities;
  private readonly customTools: readonly SilanPiToolDefinition[];
  private readonly envelopeStore?: CompartmentEnvelopeStore;
  private readonly redactor?: OutputRedactor;
  private readonly scanner?: PreSendSecretScanner;
  private readonly configureModelRuntime?: (runtime: ModelRuntime) => void | Promise<void>;
  private readonly hasCustomSessionFactory: boolean;
  private readonly createSessionFn: (opts: CreateAgentSessionOptions) => Promise<Pick<CreateAgentSessionResult, "session">>;
  private readonly nowMs: () => number;

  constructor(opts: PiCodingExecutorAdapterOptions = {}) {
    this.customTools = opts.customTools ?? [];
    this.envelopeStore = opts.envelopeStore;
    this.redactor = opts.redactor;
    this.scanner = opts.scanner;
    this.configureModelRuntime = opts.configureModelRuntime;
    this.hasCustomSessionFactory = Boolean(opts.createSessionFn);
    this.createSessionFn = opts.createSessionFn ?? ((o) => createAgentSession(o));
    this.nowMs = opts.nowMs ?? (() => Date.now());
    this.capabilities = {
      harness: "pi",
      supportsStreaming: true,
      supportsResume: Boolean(opts.envelopeStore),
      supportsToolCalls: true,
      supportsStructuredOutput: true,
      requiresExternalBinary: false,
    };
  }

  async isAvailable(): Promise<{ available: boolean; reason?: string }> {
    return { available: true };
  }

  private loadVerifiedResumeSession(
    req: ExecutorStepRequest,
    sessionTarget: ResolvedNativeSessionTarget | null,
  ): { sessionId: string; header?: SessionHeader | null; entries: SessionEntry[] } | undefined {
    if (!this.envelopeStore || !sessionTarget || !req.resumeSessionId) return undefined;
    const artifactId = buildNativeSessionArtifactId("pi", req.resumeSessionId, sessionTarget.normalizedSlotKey);
    const saved = this.envelopeStore.loadCompartmentArtifact<StoredPiSession>(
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
    if (saved && ownershipValid && Array.isArray(saved.entries) && saved.entries.length > 0) {
      return { sessionId: saved.sessionId ?? req.resumeSessionId, header: saved.header ?? null, entries: saved.entries };
    }
    return undefined;
  }

  private saveSessionSnapshot(
    req: ExecutorStepRequest,
    sessionTarget: ResolvedNativeSessionTarget | null,
    sessionId: string,
    header: SessionHeader | null,
    entries: SessionEntry[],
  ): void {
    if (!this.envelopeStore || !sessionTarget || !sessionId) return;
    const artifactId = buildNativeSessionArtifactId("pi", sessionId, sessionTarget.normalizedSlotKey);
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
        header,
        entries,
      },
      this.nowMs(),
    );
  }

  async executeStep(req: ExecutorStepRequest): Promise<ExecutorStepResult> {
    const activeRedactor = req.redactor ?? this.redactor;
    const activeScanner = req.scanner ?? this.scanner;
    req = sanitizeExternalExecutorStepRequest(req, activeScanner, activeRedactor);
    if (req.signal.aborted) throw new Error("ExecutorAborted: signal already aborted before pi session");
    const sessionTarget = resolveNativeSessionStorageTarget(req);

    if (!this.hasCustomSessionFactory && !this.configureModelRuntime && req.isolationLauncher) {
      return this.executeInConfinedWorker(req, sessionTarget, activeScanner, activeRedactor);
    }
    return this.executeInProcess(req, sessionTarget, activeScanner, activeRedactor);
  }

  private async executeInConfinedWorker(
    req: ExecutorStepRequest,
    sessionTarget: ResolvedNativeSessionTarget | null,
    activeScanner?: PreSendSecretScanner,
    activeRedactor?: OutputRedactor,
  ): Promise<ExecutorStepResult> {
    const startMs = this.nowMs();
    const useWorktree = Boolean(req.worktreeDir && req.capCeiling.allowFileWrite);
    const isolatedCwd = useWorktree
      ? { cwd: req.worktreeDir!, isTemp: false, cleanup: () => {} }
      : prepareIsolatedCwd(req.mountedFolders, { forceScratchCwd: true });
    const resumeSession = this.loadVerifiedResumeSession(req, sessionTarget);
    const historyContext = buildResumedPiHistoryContext(req.history, resumeSession, req.prompt);
    const activeWorkTailBlock = formatExternalActiveWorkTailBlock(req.activeWorkContextBlock, {
      scanner: activeScanner,
      redactor: activeRedactor,
      outboundRedactor: req.outboundRedactor,
    });
    const workerPrompt = activeWorkTailBlock ? `${req.prompt}\n\n${activeWorkTailBlock}` : req.prompt;
    const keyBuf = resolveStepApiKeyBuffer(req);
    const streamRedactors = createExecutorStreamRedactors(req.onEvent, activeRedactor);
    let launch: ExecutorIsolationLaunchResult | null = null;
    let child: ReturnType<typeof spawn> | null = null;

    try {
      emitRedactedExecutorEvent(req.onEvent, activeRedactor, { type: "status", state: "thinking" });
      const workerRel = "packages/ports/src/executor/pi-worker-entry.ts";
      const launchEnv: Record<string, string | undefined> = {
        ...(keyBuf ? { SILAN_PI_API_KEY: keyBuf.toString("utf8") } : {}),
        ...(req.mcpBridge ? { SILAN_MCP_BRIDGE_TOKEN: req.mcpBridge.token } : {}),
      };
      const nodeBin = fs.realpathSync(process.execPath);
      launch = await req.isolationLauncher!.prepareLaunch({
        harness: "pi",
        commandArgv: [nodeBin, `/opt/silan-bridge/${workerRel}`],
        scratchCwd: isolatedCwd.cwd,
        env: launchEnv,
        mcpSocketPath: req.mcpBridge?.socketPath,
        allowedEgressOrigins: req.allowedEgressOrigins,
        allowLocalGatewayOrigins: req.allowLocalGatewayOrigins,
        signal: req.signal,
      });
      delete launchEnv.SILAN_PI_API_KEY;
      if (keyBuf) zeroBuffer(keyBuf);

      const workerScript = launch.isolationMode === "degraded-audit-only"
        ? path.join(launch.bridgeRootInSandbox, workerRel)
        : `/opt/silan-bridge/${workerRel}`;
      const fixedArgs = launch.args.map((a) => (a === `/opt/silan-bridge/${workerRel}` ? workerScript : a));

      child = spawn(launch.command, fixedArgs, {
        shell: false,
        detached: process.platform !== "win32",
        cwd: launch.cwd,
        env: launch.env,
        stdio: ["pipe", "pipe", "pipe"],
      });
      delete launch.env.SILAN_PI_API_KEY;

      let spawnErr: Error | null = null;
      const exitPromise = new Promise<number | null>((resolve) => {
        child!.on("error", (err) => { spawnErr = err; resolve(null); });
        child!.once("close", (code) => resolve(code));
      });
      const onAbort = () => killChildBounded(child!);
      req.signal.addEventListener("abort", onAbort, { once: true });

      const deltaChunks: string[] = [];
      const toolTranscripts: ExecutorToolTranscript[] = [];
      let stderrText = "";
      let workerError = "";
      let inputTokens = 0;
      let outputTokens = 0;
      let cacheReadTokens = 0;
      let cacheWriteTokens = 0;
      let costUsd = 0;
      let hasReportedUsage = false;
      let capturedSid: string | undefined;

      child.stderr!.on("data", (d: Buffer) => {
        if (stderrText.length < 16_384) stderrText += d.toString("utf8");
      });

      const workerInput = {
        provider: req.provider,
        modelId: req.modelId,
        ...(req.customGateway ? { customGateway: { ...req.customGateway, apiKey: undefined } } : {}),
        staticSystemPrefix: req.staticSystemPrefix,
        dynamicContext: req.dynamicContext,
        ...(historyContext ? { historyContext } : {}),
        prompt: workerPrompt,
        cwd: isolatedCwd.cwd,
        agentDir: "/tmp/silan-pi-agent",
        maxCostUsd: Math.min(req.maxCostUsd, req.capCeiling.maxSpendUsdPerTurn),
        ...(req.outputSchema ? { outputSchema: req.outputSchema } : {}),
        ...(launch.mcpSocketInSandbox ? { mcpSocketPath: launch.mcpSocketInSandbox } : {}),
        allowedTools: [...req.allowedTools],
        ...(resumeSession ? { resumeSession } : {}),
      };
      child.stdin!.write(`${JSON.stringify(workerInput)}\n`);
      child.stdin!.end();

      const rl = readline.createInterface({ input: child.stdout!, crlfDelay: Infinity });
      try {
        for await (const line of rl) {
          if (!line.trim()) continue;
          let ev: Record<string, unknown>;
          try { ev = JSON.parse(line) as Record<string, unknown>; } catch { continue; }
          if (ev.type === "delta" && typeof ev.text === "string") {
            const safe = streamRedactors.pushDelta(ev.text);
            if (safe) deltaChunks.push(safe);
          } else if (ev.type === "thinking" && typeof ev.text === "string") {
            streamRedactors.pushThinking(ev.text);
          } else if (ev.type === "tool_start") {
            emitRedactedExecutorEvent(req.onEvent, activeRedactor, { type: "tool_start", toolName: String(ev.toolName ?? ""), callId: String(ev.callId ?? "") });
          } else if (ev.type === "tool_end") {
            const excerpt = redactExecutorText(JSON.stringify(ev.result ?? ""), activeRedactor).slice(0, 400);
            const outputSha256 = sha256Text(excerpt);
            const status = ev.isError ? "error" : "ok";
            const toolName = String(ev.toolName ?? "");
            emitRedactedExecutorEvent(req.onEvent, activeRedactor, { type: "tool_end", toolName, callId: String(ev.callId ?? ""), status, outputSha256 });
            toolTranscripts.push({ toolName, status, outputSha256, excerpt });
          } else if (ev.type === "usage") {
            inputTokens += Number(ev.input ?? 0);
            outputTokens += Number(ev.output ?? 0);
            cacheReadTokens += Number(ev.cacheRead ?? 0);
            cacheWriteTokens += Number(ev.cacheWrite ?? 0);
            costUsd = Math.max(costUsd, Number(ev.costUsd ?? 0));
            hasReportedUsage = true;
            req.onUsageObserved?.({ inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, costUsd: Number(costUsd.toFixed(6)), usageOrigin: "reported" });
          } else if (ev.type === "session_snapshot" && typeof ev.sessionId === "string") {
            capturedSid = ev.sessionId;
            this.saveSessionSnapshot(req, sessionTarget, ev.sessionId, (ev.header as SessionHeader | null) ?? null, (ev.entries as SessionEntry[]) ?? []);
          } else if (ev.type === "error" && typeof ev.message === "string") {
            workerError = ev.message;
          }
        }
      } finally {
        req.signal.removeEventListener("abort", onAbort);
      }

      const tail = streamRedactors.flushAll();
      if (tail.deltaTail) deltaChunks.push(tail.deltaTail);
      const exitCode = await exitPromise;
      if (spawnErr) throw new Error(`PiWorkerSpawnFailed: ${(spawnErr as Error).message}`);
      if (req.signal.aborted) throw new Error("ExecutorAborted: pi worker aborted");
      if (workerError.includes("BudgetExceededError")) throw new BudgetExceededError("task", costUsd, req.maxCostUsd);
      if (exitCode !== 0 || workerError) {
        const msg = redactExecutorText(workerError || stderrText.trim() || `exit=${exitCode}`, activeRedactor).slice(0, 300);
        throw new Error(`PiWorkerFailed: ${msg}`);
      }

      const safeText = redactExecutorText(deltaChunks.join("").trim(), activeRedactor);
      const structuredPayload = parseStructuredPayload(safeText);
      const actualCost = Number(Math.max(0, costUsd).toFixed(6));
      if (!hasReportedUsage) req.onUsageObserved?.({ inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, costUsd: actualCost, usageOrigin: "unavailable" });
      emitRedactedExecutorEvent(req.onEvent, activeRedactor, { type: "usage", inputTokens, outputTokens, costUsd: actualCost });
      emitRedactedExecutorEvent(req.onEvent, activeRedactor, { type: "status", state: "done" });

      return {
        text: safeText,
        ...(structuredPayload ? { structuredPayload } : {}),
        ...(this.envelopeStore && sessionTarget && capturedSid ? { sessionId: capturedSid } : {}),
        toolTranscripts,
        usage: { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, costUsd: actualCost, durationMs: Math.max(0, this.nowMs() - startMs) },
        usageOrigin: hasReportedUsage ? "reported" : "unavailable",
        harness: "pi",
        provider: req.provider,
        modelId: req.modelId,
      };
    } finally {
      if (keyBuf) zeroBuffer(keyBuf);
      streamRedactors.flushAll();
      if (child) await killAndWaitChildBounded(child);
      await launch?.cleanup().catch(() => {});
      isolatedCwd.cleanup();
    }
  }

  private async executeInProcess(
    req: ExecutorStepRequest,
    sessionTarget: ResolvedNativeSessionTarget | null,
    activeScanner?: PreSendSecretScanner,
    activeRedactor?: OutputRedactor,
  ): Promise<ExecutorStepResult> {
    const startMs = this.nowMs();
    const isolatedCwd = prepareIsolatedCwd(req.mountedFolders, { forceScratchCwd: true });
    const agentDir = createIsolatedTempDir("silan-pi-agent-");
    const filteredCustomTools = filterPiCustomTools(this.customTools, req.allowedTools, req.capCeiling);
    const resumeSession = this.loadVerifiedResumeSession(req, sessionTarget);
    const historyContext = buildResumedPiHistoryContext(req.history, resumeSession, req.prompt);
    const activeWorkTailBlock = formatExternalActiveWorkTailBlock(req.activeWorkContextBlock, {
      scanner: activeScanner,
      redactor: activeRedactor,
      outboundRedactor: req.outboundRedactor,
    });
    let sessionManager = SessionManager.inMemory(isolatedCwd.cwd);
    if (resumeSession) {
      const fileEntries: FileEntry[] = resumeSession.header ? [resumeSession.header, ...resumeSession.entries] : resumeSession.entries;
      sessionManager = SessionManager.inMemory(isolatedCwd.cwd, { id: resumeSession.sessionId }, fileEntries);
    }

    const streamRedactors = createExecutorStreamRedactors(req.onEvent, activeRedactor);
    const keyBuf = resolveStepApiKeyBuffer(req);
    let modelRuntime: ModelRuntime | null = null;
    let runtimeApiKeySet = false;
    let session: AgentSession | null = null;
    let unsubscribe: (() => void) | null = null;
    const onAbort = () => { if (session) void session.abort().catch(() => {}); };
    req.signal.addEventListener("abort", onAbort, { once: true });

    try {
      emitRedactedExecutorEvent(req.onEvent, activeRedactor, { type: "status", state: "thinking" });
      const settingsManager = SettingsManager.inMemory();
      const resourceLoader = new DefaultResourceLoader({
        cwd: isolatedCwd.cwd,
        agentDir: agentDir.dir,
        settingsManager,
        noExtensions: true,
        noSkills: true,
        noPromptTemplates: true,
        noThemes: true,
        noContextFiles: true,
        systemPromptOverride: () => req.staticSystemPrefix,
      });
      await resourceLoader.reload();

      modelRuntime = await ModelRuntime.create({
        authPath: path.join(agentDir.dir, "auth.json"),
        modelsPath: null,
        allowModelNetwork: false,
        refreshOnCreate: false,
      });
      if (req.customGateway) {
        const gw = createOpenAiCompatibleProvider({
          ...req.customGateway,
          providerId: req.provider,
          modelIds: [...(req.customGateway.modelIds ?? []), req.modelId],
          isolateAuth: true,
        });
        gw.ensureModel(req.modelId);
        modelRuntime.registerNativeProvider(gw.provider);
      }
      if (this.configureModelRuntime) await this.configureModelRuntime(modelRuntime);
      if (keyBuf) {
        await modelRuntime.setRuntimeApiKey(req.provider, keyBuf.toString("utf8"));
        zeroBuffer(keyBuf);
        runtimeApiKeySet = true;
      }
      const model = modelRuntime.getModel(req.provider, req.modelId);
      if (!model) throw new Error(`PiModelUnavailable: ${req.provider}/${req.modelId}`);

      const created = await this.createSessionFn({
        cwd: isolatedCwd.cwd,
        agentDir: agentDir.dir,
        settingsManager,
        resourceLoader,
        modelRuntime,
        model,
        noTools: "builtin",
        tools: filteredCustomTools.map((t) => t.name),
        customTools: filteredCustomTools,
        sessionManager,
      });
      session = created.session;

      const deltaChunks: string[] = [];
      const toolTranscripts: ExecutorToolTranscript[] = [];
      let inputTokens = 0;
      let outputTokens = 0;
      let cacheReadTokens = 0;
      let cacheWriteTokens = 0;
      let costUsd = 0;
      let hasReportedUsage = false;
      let budgetExceeded = false;
      let lastAssistantStopReason: string | undefined;
      let lastAssistantError: string | undefined;
      const effectiveMaxCost = Math.min(req.maxCostUsd, req.capCeiling.maxSpendUsdPerTurn);

      unsubscribe = session.subscribe((ev: AgentSessionEvent) => {
        if (ev.type === "message_update") {
          const ae = (ev as { assistantMessageEvent?: { type?: string; delta?: string } }).assistantMessageEvent;
          if (ae?.type === "text_delta" && typeof ae.delta === "string") {
            const safe = streamRedactors.pushDelta(ae.delta);
            if (safe) deltaChunks.push(safe);
          } else if (ae?.type === "thinking_delta" && typeof ae.delta === "string") {
            streamRedactors.pushThinking(ae.delta);
          }
        } else if (ev.type === "tool_execution_start") {
          const e = ev as { toolName: string; toolCallId: string };
          emitRedactedExecutorEvent(req.onEvent, activeRedactor, { type: "tool_start", toolName: e.toolName, callId: e.toolCallId });
        } else if (ev.type === "tool_execution_end") {
          const e = ev as { toolName: string; toolCallId: string; result?: unknown; isError?: boolean };
          const excerpt = redactExecutorText(JSON.stringify(e.result ?? ""), activeRedactor).slice(0, 400);
          const outputSha256 = sha256Text(excerpt);
          const status = e.isError ? "error" : "ok";
          emitRedactedExecutorEvent(req.onEvent, activeRedactor, { type: "tool_end", toolName: e.toolName, callId: e.toolCallId, status, outputSha256 });
          toolTranscripts.push({ toolName: e.toolName, status, outputSha256, excerpt });
        } else if (ev.type === "message_end") {
          const msg = (ev as {
            message?: {
              role?: string;
              stopReason?: string;
              errorMessage?: string;
              usage?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number; cost?: { total?: number } };
            };
          }).message;
          if (msg?.role === "assistant") {
            if (typeof msg.stopReason === "string") lastAssistantStopReason = msg.stopReason;
            if (typeof msg.errorMessage === "string") lastAssistantError = msg.errorMessage;
          }
          const usage = msg?.usage;
          if (usage) {
            inputTokens += Number(usage.input ?? 0);
            outputTokens += Number(usage.output ?? 0);
            cacheReadTokens += Number(usage.cacheRead ?? 0);
            cacheWriteTokens += Number(usage.cacheWrite ?? 0);
            costUsd += Math.max(0, Number(usage.cost?.total ?? 0));
            hasReportedUsage = true;
            req.onUsageObserved?.({ inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, costUsd: Number(costUsd.toFixed(6)), usageOrigin: "reported" });
            if (costUsd > effectiveMaxCost) {
              budgetExceeded = true;
              if (session) void session.abort().catch(() => {});
            }
          }
        }
      });

      const schemaNote = req.outputSchema ? `\n[Output JSON Schema]\n${JSON.stringify(req.outputSchema)}` : "";
      const fullPrompt = [
        req.dynamicContext ? `[Context Manifest]\n${req.dynamicContext}` : "",
        historyContext,
        `[Task]\n${req.prompt}${schemaNote}`,
        activeWorkTailBlock,
      ].filter(Boolean).join("\n\n");

      await session.prompt(fullPrompt);
      const tail = streamRedactors.flushAll();
      if (tail.deltaTail) deltaChunks.push(tail.deltaTail);
      if (budgetExceeded) throw new BudgetExceededError("task", costUsd, effectiveMaxCost);
      if (req.signal.aborted) throw new Error("ExecutorAborted: pi session aborted");
      const msgs = (session.messages ?? []) as Array<{ role?: string; stopReason?: string; errorMessage?: string }>;
      let termMsg: { stopReason?: string; errorMessage?: string } | undefined;
      for (let i = msgs.length - 1; i >= 0; i--) {
        if (msgs[i]?.role === "assistant") { termMsg = msgs[i]; break; }
      }
      const termStop = termMsg?.stopReason ?? lastAssistantStopReason;
      const termErr = termMsg?.errorMessage ?? lastAssistantError;
      if (termStop === "error") {
        throw new Error(`PiModelError: ${redactExecutorText(termErr || "model provider request failed", activeRedactor)}`);
      }
      if (termStop === "aborted") {
        throw new Error(`ExecutorAborted: ${redactExecutorText(termErr || "pi session aborted", activeRedactor)}`);
      }

      const finalRaw = deltaChunks.length > 0 ? deltaChunks.join("") : extractLastAssistantText(session);
      const safeText = redactExecutorText(finalRaw.trim(), activeRedactor);
      const structuredPayload = parseStructuredPayload(safeText);
      const sid = session.sessionId;
      if (sid) this.saveSessionSnapshot(req, sessionTarget, sid, sessionManager.getHeader?.() ?? null, sessionManager.getEntries?.() ?? []);

      const actualCost = Number(Math.max(0, costUsd).toFixed(6));
      if (!hasReportedUsage) req.onUsageObserved?.({ inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, costUsd: actualCost, usageOrigin: "unavailable" });
      emitRedactedExecutorEvent(req.onEvent, activeRedactor, { type: "usage", inputTokens, outputTokens, costUsd: actualCost });
      emitRedactedExecutorEvent(req.onEvent, activeRedactor, { type: "status", state: "done" });

      return {
        text: safeText,
        ...(structuredPayload ? { structuredPayload } : {}),
        ...(this.envelopeStore && sessionTarget && sid ? { sessionId: sid } : {}),
        toolTranscripts,
        usage: { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, costUsd: actualCost, durationMs: Math.max(0, this.nowMs() - startMs) },
        usageOrigin: hasReportedUsage ? "reported" : "unavailable",
        harness: "pi",
        provider: req.provider,
        modelId: req.modelId,
      };
    } finally {
      if (keyBuf) zeroBuffer(keyBuf);
      streamRedactors.flushAll();
      req.signal.removeEventListener("abort", onAbort);
      unsubscribe?.();
      session?.dispose();
      if (modelRuntime && runtimeApiKeySet) await modelRuntime.removeRuntimeApiKey(req.provider).catch(() => {});
      agentDir.cleanup();
      isolatedCwd.cleanup();
    }
  }
}
