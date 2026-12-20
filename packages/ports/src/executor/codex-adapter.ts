import fs from "node:fs";
import path from "node:path";
import { Codex, type CodexOptions, type ThreadEvent, type ThreadOptions } from "@openai/codex-sdk";
import { zeroBuffer, type OutputRedactor, type PreSendSecretScanner } from "../../../secrets/src/index.ts";
import type { CompartmentEnvelopeStore } from "../effects/envelope-store.ts";
import {
  assertOutboundPromptClean,
  buildWhitelistedEnv,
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

export interface CodexLikeThread {
  readonly id: string | null;
  runStreamed(
    input: string,
    opts?: { outputSchema?: unknown; signal?: AbortSignal },
  ): Promise<{ events: AsyncIterable<ThreadEvent> }>;
}

export interface CodexLikeClient {
  startThread(opts?: ThreadOptions): CodexLikeThread;
  resumeThread(id: string, opts?: ThreadOptions): CodexLikeThread;
}

export interface CodexExecutorAdapterOptions {
  codexPathOverride?: string;
  envelopeStore?: CompartmentEnvelopeStore;
  redactor?: OutputRedactor;
  scanner?: PreSendSecretScanner;
  codexFactory?: (opts: CodexOptions) => CodexLikeClient;
  nowMs?: () => number;
}

function collectSessionFiles(rootDir: string): Record<string, string> {
  const sessionsDir = path.join(rootDir, "sessions");
  if (!fs.existsSync(sessionsDir)) return {};
  const files: Record<string, string> = {};
  const walk = (dir: string, relBase: string) => {
    for (const name of fs.readdirSync(dir).sort()) {
      const full = path.join(dir, name);
      const rel = relBase ? `${relBase}/${name}` : name;
      const st = fs.lstatSync(full);
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) walk(full, rel);
      else if (st.isFile() && st.size <= 4 * 1024 * 1024) files[rel] = fs.readFileSync(full, "utf8");
    }
  };
  walk(sessionsDir, "");
  return files;
}

function restoreSessionFiles(rootDir: string, files: Record<string, string>): void {
  const sessionsDir = path.join(rootDir, "sessions");
  fs.mkdirSync(sessionsDir, { recursive: true, mode: 0o700 });
  for (const [rel, content] of Object.entries(files)) {
    if (rel.includes("..") || path.isAbsolute(rel)) continue;
    const target = path.resolve(sessionsDir, rel);
    if (!target.startsWith(`${sessionsDir}${path.sep}`)) continue;
    fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
    fs.writeFileSync(target, content, { mode: 0o600 });
  }
}

/**
 * Production ExecutorPort over @openai/codex-sdk (Apache-2.0).
 * Enforces strict env whitelist (never inherits ambient process.env), isolated 0700 HOME/CODEX_HOME
 * wiped in `finally`, Bot-KEK encrypted session snapshots, and validated mount / isolated temp cwd.
 */
export class CodexExecutorAdapter implements ExecutorPort {
  readonly recordsSpendDirectly = false;
  readonly capabilities: ExecutorCapabilities;
  private readonly codexPathOverride?: string;
  private readonly envelopeStore?: CompartmentEnvelopeStore;
  private readonly redactor?: OutputRedactor;
  private readonly scanner?: PreSendSecretScanner;
  private readonly codexFactory: (opts: CodexOptions) => CodexLikeClient;
  private readonly nowMs: () => number;

  constructor(opts: CodexExecutorAdapterOptions = {}) {
    this.codexPathOverride = opts.codexPathOverride;
    this.envelopeStore = opts.envelopeStore;
    this.redactor = opts.redactor;
    this.scanner = opts.scanner;
    this.codexFactory = opts.codexFactory ?? ((co) => new Codex(co));
    this.nowMs = opts.nowMs ?? (() => Date.now());
    this.capabilities = {
      harness: "codex",
      supportsStreaming: true,
      supportsResume: Boolean(opts.envelopeStore),
      supportsToolCalls: true,
      supportsStructuredOutput: true,
      requiresExternalBinary: true,
    };
  }

  async isAvailable(): Promise<{ available: boolean; reason?: string }> {
    if (this.codexPathOverride) {
      const ok = fs.existsSync(this.codexPathOverride);
      return ok ? { available: true } : { available: false, reason: "codexPathOverride not found" };
    }
    return { available: true };
  }

  async executeStep(req: ExecutorStepRequest): Promise<ExecutorStepResult> {
    const activeRedactor = req.redactor ?? this.redactor;
    const activeScanner = req.scanner ?? this.scanner;
    assertOutboundPromptClean(activeScanner, req);
    if (req.signal.aborted) throw new Error("ExecutorAborted: signal already aborted before codex dispatch");

    const startMs = this.nowMs();
    const isolatedHome = createIsolatedTempDir("silan-codex-home-");
    const isolatedCwd = prepareIsolatedCwd(req.mountedFolders);
    const codexHome = path.join(isolatedHome.dir, "codex");
    fs.mkdirSync(codexHome, { recursive: true, mode: 0o700 });

    const whitelistedEnv = buildWhitelistedEnv({
      HOME: isolatedHome.dir,
      CODEX_HOME: codexHome,
      XDG_CONFIG_HOME: path.join(isolatedHome.dir, "config"),
      XDG_DATA_HOME: path.join(isolatedHome.dir, "data"),
      XDG_CACHE_HOME: path.join(isolatedHome.dir, "cache"),
    });

    const botCmp = req.botCompartmentId;
    const canPersistSession = Boolean(this.envelopeStore && botCmp);
    let restoredForResume = false;
    if (canPersistSession && req.resumeSessionId) {
      const artifactId = `codex_${sha256Text(req.resumeSessionId).slice(0, 24)}`;
      const saved = this.envelopeStore!.loadCompartmentArtifact<{
        ownership?: { ownerSpaceId?: string | null; ownerBotId?: string; runId?: string | null };
        files?: Record<string, string>;
      }>(botCmp!, "sessions", artifactId);
      const expectedSpaceId = req.spaceId ?? null;
      const own = saved?.ownership;
      const ownershipValid =
        own && typeof own === "object"
          ? own.ownerBotId === req.botId && (own.ownerSpaceId ?? null) === expectedSpaceId
          : expectedSpaceId === null;
      if (saved?.files && ownershipValid) {
        restoreSessionFiles(codexHome, saved.files);
        restoredForResume = true;
      }
    }

    const streamRedactors = createExecutorStreamRedactors(req.onEvent, activeRedactor);
    const keyBuf = resolveStepApiKeyBuffer(req);
    let threadId: string | undefined;
    try {
      emitRedactedExecutorEvent(req.onEvent, activeRedactor, { type: "status", state: "thinking" });
      const client = this.codexFactory({
        env: whitelistedEnv,
        ...(keyBuf ? { apiKey: keyBuf.toString("utf8") } : {}),
        ...(this.codexPathOverride ? { codexPathOverride: this.codexPathOverride } : {}),
      });
      if (keyBuf) zeroBuffer(keyBuf);
      const threadOpts: ThreadOptions = {
        model: req.modelId,
        workingDirectory: isolatedCwd.cwd,
        skipGitRepoCheck: true,
        sandboxMode: req.capCeiling.allowFileWrite ? "workspace-write" : "read-only",
        networkAccessEnabled: req.capCeiling.allowExternalEgress,
        webSearchMode: req.capCeiling.allowExternalEgress ? "cached" : "disabled",
        webSearchEnabled: req.capCeiling.allowExternalEgress,
        approvalPolicy: "never",
      };
      const thread =
        restoredForResume && req.resumeSessionId
          ? client.resumeThread(req.resumeSessionId, threadOpts)
          : client.startThread(threadOpts);

      const combinedPrompt = [
        req.staticSystemPrefix,
        req.dynamicContext ? `\n[Context Manifest]\n${req.dynamicContext}` : "",
        `\n[Task]\n${req.prompt}`,
      ].join("\n");

      const streamed = await thread.runStreamed(combinedPrompt, {
        ...(req.outputSchema ? { outputSchema: req.outputSchema } : {}),
        signal: req.signal,
      });

      const chunks: string[] = [];
      const toolTranscripts: ExecutorToolTranscript[] = [];
      let inputTokens = 0;
      let outputTokens = 0;
      let cacheReadTokens = 0;
      let cacheWriteTokens = 0;
      let hasUsage = false;

      for await (const ev of streamed.events) {
        if (ev.type === "thread.started") {
          threadId = ev.thread_id;
        } else if (ev.type === "item.completed") {
          const item = ev.item;
          if (item.type === "agent_message") {
            const safe = streamRedactors.pushDelta(item.text);
            if (safe) chunks.push(safe);
          } else if (item.type === "reasoning") {
            streamRedactors.pushThinking(item.text);
          } else if (item.type === "command_execution" || item.type === "mcp_tool_call" || item.type === "file_change") {
            const toolName = item.type === "mcp_tool_call" ? item.tool : item.type;
            const excerpt = redactExecutorText(JSON.stringify(item), activeRedactor).slice(0, 400);
            const outputSha256 = sha256Text(excerpt);
            const status = item.status === "failed" ? "error" : "ok";
            emitRedactedExecutorEvent(req.onEvent, activeRedactor, { type: "tool_start", toolName, callId: item.id });
            emitRedactedExecutorEvent(req.onEvent, activeRedactor, { type: "tool_end", toolName, callId: item.id, status, outputSha256 });
            toolTranscripts.push({ toolName, status, outputSha256, excerpt });
          }
        } else if (ev.type === "turn.completed") {
          inputTokens = ev.usage.input_tokens;
          outputTokens = ev.usage.output_tokens;
          cacheReadTokens = ev.usage.cached_input_tokens;
          cacheWriteTokens = ev.usage.cache_write_input_tokens;
          hasUsage = true;
          const observedCost = Number((((inputTokens * 2 + outputTokens * 8) / 1_000_000)).toFixed(6));
          req.onUsageObserved?.({
            inputTokens,
            outputTokens,
            cacheReadTokens,
            cacheWriteTokens,
            costUsd: observedCost,
            usageOrigin: "estimated",
          });
        } else if (ev.type === "turn.failed") {
          throw new Error(`CodexTurnFailed: ${redactExecutorText(ev.error.message, activeRedactor)}`);
        } else if (ev.type === "error") {
          throw new Error(`CodexStreamError: ${redactExecutorText(ev.message, activeRedactor)}`);
        }
      }

      const tail = streamRedactors.flushAll();
      if (tail.deltaTail) chunks.push(tail.deltaTail);
      if (req.signal.aborted) throw new Error("ExecutorAborted: codex aborted");
      threadId = threadId ?? thread.id ?? undefined;
      if (canPersistSession && threadId) {
        const files = collectSessionFiles(codexHome);
        const artifactId = `codex_${sha256Text(threadId).slice(0, 24)}`;
        this.envelopeStore!.saveCompartmentArtifact(
          botCmp!,
          "sessions",
          artifactId,
          {
            ownership: {
              ownerSpaceId: req.spaceId ?? null,
              ownerBotId: req.botId ?? "brain",
              runId: req.runId ?? null,
            },
            threadId,
            files,
          },
          this.nowMs(),
        );
      }

      const finalText = redactExecutorText(chunks.join("\n").trim(), activeRedactor);
      const structuredPayload = parseStructuredPayload(finalText);
      const costUsd = Number((((inputTokens * 2 + outputTokens * 8) / 1_000_000)).toFixed(6));
      if (!hasUsage) {
        req.onUsageObserved?.({
          inputTokens,
          outputTokens,
          cacheReadTokens,
          cacheWriteTokens,
          costUsd,
          usageOrigin: "unavailable",
        });
      }
      emitRedactedExecutorEvent(req.onEvent, activeRedactor, { type: "usage", inputTokens, outputTokens, costUsd });
      emitRedactedExecutorEvent(req.onEvent, activeRedactor, { type: "status", state: "done" });

      return {
        text: finalText,
        ...(structuredPayload ? { structuredPayload } : {}),
        ...(canPersistSession && threadId ? { sessionId: threadId } : {}),
        toolTranscripts,
        usage: {
          inputTokens,
          outputTokens,
          cacheReadTokens,
          cacheWriteTokens,
          costUsd,
          durationMs: Math.max(0, this.nowMs() - startMs),
        },
        usageOrigin: hasUsage ? "estimated" : "unavailable",
        harness: "codex",
        provider: req.provider,
        modelId: req.modelId,
      };
    } finally {
      if (keyBuf) zeroBuffer(keyBuf);
      streamRedactors.flushAll();
      isolatedHome.cleanup();
      isolatedCwd.cleanup();
    }
  }
}
