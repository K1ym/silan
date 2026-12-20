import path from "node:path";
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
import {
  assertOutboundPromptClean,
  createExecutorStreamRedactors,
  createIsolatedTempDir,
  emitRedactedExecutorEvent,
  parseStructuredPayload,
  prepareIsolatedCwd,
  redactExecutorText,
  resolveStepApiKeyBuffer,
  sha256Text,
  type ExecutorCapabilities,
  type ExecutorPort,
  type ExecutorStepRequest,
  type ExecutorStepResult,
  type ExecutorToolTranscript,
} from "./types.ts";

export interface PiCodingExecutorAdapterOptions {
  customTools?: readonly ToolDefinition[];
  envelopeStore?: CompartmentEnvelopeStore;
  redactor?: OutputRedactor;
  scanner?: PreSendSecretScanner;
  configureModelRuntime?: (runtime: ModelRuntime) => void | Promise<void>;
  createSessionFn?: (opts: CreateAgentSessionOptions) => Promise<Pick<CreateAgentSessionResult, "session">>;
  nowMs?: () => number;
}

function isToolAllowedByCapCeiling(toolName: string, cap: BotCapPreset): boolean {
  const lower = toolName.toLowerCase();
  if (!cap.allowFileWrite && /(write|edit|delete|remove|patch|mkdir|move|rename|bash|shell|exec)/i.test(lower)) {
    return false;
  }
  if (!cap.allowBrowser && /(browser|playwright|navigate|click|dom)/i.test(lower)) {
    return false;
  }
  if (!cap.allowExternalEgress && /(fetch|http|curl|web|mcp|webhook|upload|send|publish|email)/i.test(lower)) {
    return false;
  }
  return true;
}

export function filterPiCustomTools(
  allTools: readonly ToolDefinition[],
  allowedTools: readonly string[],
  capCeiling: BotCapPreset,
): ToolDefinition[] {
  const allowSet = new Set(allowedTools.map((t) => t.trim()).filter(Boolean));
  if (allowSet.size === 0) return [];
  return allTools.filter((tool) => allowSet.has(tool.name) && isToolAllowedByCapCeiling(tool.name, capCeiling));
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

/**
 * Production ExecutorPort over @earendil-works/pi-coding-agent (MIT).
 * Allocates an isolated 0700 temp `agentDir` (wiped in `finally`), disables ambient host `~/.pi/agent`
 * and workspace extensions via `SettingsManager.inMemory()` + `DefaultResourceLoader(no*=true)`,
 * passes `noTools: "builtin"` with `tools: filteredCustomTools.map((t) => t.name)`,
 * binds `req.apiKey` / `req.provider` / `req.modelId` via an isolated `ModelRuntime`,
 * and persists/restores encrypted snapshots under Bot-KEK `dataDir/artifacts/<botCompartmentId>/`.
 */
export class PiCodingExecutorAdapter implements ExecutorPort {
  readonly recordsSpendDirectly = false;
  readonly capabilities: ExecutorCapabilities;
  private readonly customTools: readonly ToolDefinition[];
  private readonly envelopeStore?: CompartmentEnvelopeStore;
  private readonly redactor?: OutputRedactor;
  private readonly scanner?: PreSendSecretScanner;
  private readonly configureModelRuntime?: (runtime: ModelRuntime) => void | Promise<void>;
  private readonly createSessionFn: (opts: CreateAgentSessionOptions) => Promise<Pick<CreateAgentSessionResult, "session">>;
  private readonly nowMs: () => number;

  constructor(opts: PiCodingExecutorAdapterOptions = {}) {
    this.customTools = opts.customTools ?? [];
    this.envelopeStore = opts.envelopeStore;
    this.redactor = opts.redactor;
    this.scanner = opts.scanner;
    this.configureModelRuntime = opts.configureModelRuntime;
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

  async executeStep(req: ExecutorStepRequest): Promise<ExecutorStepResult> {
    const activeRedactor = req.redactor ?? this.redactor;
    const activeScanner = req.scanner ?? this.scanner;
    assertOutboundPromptClean(activeScanner, req);
    if (req.signal.aborted) throw new Error("ExecutorAborted: signal already aborted before pi session");

    const startMs = this.nowMs();
    const isolatedCwd = prepareIsolatedCwd(req.mountedFolders);
    const agentDir = createIsolatedTempDir("silan-pi-agent-");
    const filteredCustomTools = filterPiCustomTools(this.customTools, req.allowedTools, req.capCeiling);

    let sessionManager = SessionManager.inMemory(isolatedCwd.cwd);
    if (this.envelopeStore && req.botCompartmentId && req.resumeSessionId) {
      const artifactId = `pi_${sha256Text(req.resumeSessionId).slice(0, 24)}`;
      const saved = this.envelopeStore.loadCompartmentArtifact<{
        ownership?: { ownerSpaceId?: string | null; ownerBotId?: string; runId?: string | null };
        sessionId?: string;
        header?: SessionHeader | null;
        entries?: SessionEntry[];
      }>(req.botCompartmentId, "sessions", artifactId);
      const expectedSpaceId = req.spaceId ?? null;
      const own = saved?.ownership;
      const ownershipValid =
        own && typeof own === "object"
          ? own.ownerBotId === req.botId && (own.ownerSpaceId ?? null) === expectedSpaceId
          : expectedSpaceId === null;
      if (saved && ownershipValid && Array.isArray(saved.entries) && saved.entries.length > 0) {
        const fileEntries: FileEntry[] = saved.header ? [saved.header, ...saved.entries] : saved.entries;
        sessionManager = SessionManager.inMemory(
          isolatedCwd.cwd,
          { id: saved.sessionId ?? req.resumeSessionId },
          fileEntries,
        );
      }
    }

    const streamRedactors = createExecutorStreamRedactors(req.onEvent, activeRedactor);
    const keyBuf = resolveStepApiKeyBuffer(req);
    let modelRuntime: ModelRuntime | null = null;
    let runtimeApiKeySet = false;
    let session: AgentSession | null = null;
    let unsubscribe: (() => void) | null = null;
    const onAbort = () => {
      if (session) void session.abort().catch(() => {});
    };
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
      });
      await resourceLoader.reload();

      modelRuntime = await ModelRuntime.create({
        authPath: path.join(agentDir.dir, "auth.json"),
        modelsPath: null,
        allowModelNetwork: false,
        refreshOnCreate: false,
      });
      if (this.configureModelRuntime) {
        await this.configureModelRuntime(modelRuntime);
      }
      if (keyBuf) {
        await modelRuntime.setRuntimeApiKey(req.provider, keyBuf.toString("utf8"));
        zeroBuffer(keyBuf);
        runtimeApiKeySet = true;
      }
      const model = modelRuntime.getModel(req.provider, req.modelId);
      if (!model) {
        throw new Error(`PiModelUnavailable: ${req.provider}/${req.modelId}`);
      }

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
      let costUsd = 0;
      let hasReportedUsage = false;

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
          emitRedactedExecutorEvent(req.onEvent, activeRedactor, {
            type: "tool_start",
            toolName: e.toolName,
            callId: e.toolCallId,
          });
        } else if (ev.type === "tool_execution_end") {
          const e = ev as { toolName: string; toolCallId: string; result?: unknown; isError?: boolean };
          const excerpt = redactExecutorText(JSON.stringify(e.result ?? ""), activeRedactor).slice(0, 400);
          const outputSha256 = sha256Text(excerpt);
          const status = e.isError ? "error" : "ok";
          emitRedactedExecutorEvent(req.onEvent, activeRedactor, {
            type: "tool_end",
            toolName: e.toolName,
            callId: e.toolCallId,
            status,
            outputSha256,
          });
          toolTranscripts.push({ toolName: e.toolName, status, outputSha256, excerpt });
        } else if (ev.type === "message_end") {
          const usage = (ev as { message?: { usage?: { input?: number; output?: number; cost?: { total?: number } } } }).message?.usage;
          if (usage) {
            inputTokens += Number(usage.input ?? 0);
            outputTokens += Number(usage.output ?? 0);
            costUsd += Math.max(0, Number(usage.cost?.total ?? 0));
            hasReportedUsage = true;
            req.onUsageObserved?.({
              inputTokens,
              outputTokens,
              costUsd: Number(costUsd.toFixed(6)),
              usageOrigin: "reported",
            });
          }
        }
      });

      const fullPrompt = [
        req.staticSystemPrefix,
        req.dynamicContext ? `\n[Context Manifest]\n${req.dynamicContext}` : "",
        `\n[Task]\n${req.prompt}`,
      ].join("\n");

      await session.prompt(fullPrompt);
      const tail = streamRedactors.flushAll();
      if (tail.deltaTail) deltaChunks.push(tail.deltaTail);
      if (req.signal.aborted) throw new Error("ExecutorAborted: pi session aborted");

      const finalRaw = deltaChunks.length > 0 ? deltaChunks.join("") : extractLastAssistantText(session);
      const safeText = redactExecutorText(finalRaw.trim(), activeRedactor);
      const structuredPayload = parseStructuredPayload(safeText);
      const sid = session.sessionId;

      if (this.envelopeStore && req.botCompartmentId && sid) {
        const artifactId = `pi_${sha256Text(sid).slice(0, 24)}`;
        const header = sessionManager.getHeader?.() ?? null;
        const entries = sessionManager.getEntries?.() ?? [];
        this.envelopeStore.saveCompartmentArtifact(
          req.botCompartmentId,
          "sessions",
          artifactId,
          {
            ownership: {
              ownerSpaceId: req.spaceId ?? null,
              ownerBotId: req.botId ?? "brain",
              runId: req.runId ?? null,
            },
            sessionId: sid,
            header,
            entries,
          },
          this.nowMs(),
        );
      }

      const actualCost = Number(Math.max(0, costUsd).toFixed(6));
      if (!hasReportedUsage) {
        req.onUsageObserved?.({
          inputTokens,
          outputTokens,
          costUsd: actualCost,
          usageOrigin: "unavailable",
        });
      }
      emitRedactedExecutorEvent(req.onEvent, activeRedactor, { type: "usage", inputTokens, outputTokens, costUsd: actualCost });
      emitRedactedExecutorEvent(req.onEvent, activeRedactor, { type: "status", state: "done" });

      return {
        text: safeText,
        ...(structuredPayload ? { structuredPayload } : {}),
        ...(this.envelopeStore && req.botCompartmentId && sid ? { sessionId: sid } : {}),
        toolTranscripts,
        usage: { inputTokens, outputTokens, costUsd: actualCost, durationMs: Math.max(0, this.nowMs() - startMs) },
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
      if (modelRuntime && runtimeApiKeySet) {
        await modelRuntime.removeRuntimeApiKey(req.provider).catch(() => {});
      }
      agentDir.cleanup();
      isolatedCwd.cleanup();
    }
  }
}
