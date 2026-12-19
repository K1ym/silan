import { spawn } from "node:child_process";
import fs from "node:fs";
import readline from "node:readline";
import { zeroBuffer, type OutputRedactor, type PreSendSecretScanner } from "../../../secrets/src/index.ts";
import {
  assertOutboundPromptClean, buildWhitelistedEnv, createIsolatedExecHome, emitRedactedExecutorEvent,
  killAndWaitChildBounded, killChildBounded, parseStructuredPayload, prepareIsolatedCwd, redactExecutorText, sha256Text,
  type ExecutorCapabilities, type ExecutorPort, type ExecutorStepRequest, type ExecutorStepResult, type ExecutorToolTranscript,
} from "./types.ts";

export interface ClaudeCliExecutorAdapterOptions {
  binaryPath?: string;
  mcpConfigPath?: string;
  redactor?: OutputRedactor;
  scanner?: PreSendSecretScanner;
  nowMs?: () => number;
}

/** Builds mandatory zero-SDK isolation flags for `claude` CLI (zero built-in tools, zero ambient config/session). */
export function buildClaudeCliArgs(maxCostUsd: number, opts?: { modelId?: string; mcpConfigPath?: string }): string[] {
  const clamped = Math.max(0.01, Math.min(100, Number.isFinite(maxCostUsd) ? maxCostUsd : 0.5));
  const args = [
    "--output-format", "stream-json", "--verbose", "--input-format", "stream-json",
    "--permission-mode", "dontAsk", "--tools", "", "--no-session-persistence",
    "--strict-mcp-config", "--setting-sources", "", "--max-budget-usd", clamped.toFixed(4),
  ];
  if (opts?.modelId) args.push("--model", opts.modelId);
  if (opts?.mcpConfigPath) args.push("--mcp-config", opts.mcpConfigPath);
  return args;
}

/**
 * Compliant zero-SDK subprocess bridge for `claude` CLI (`harness: "claude"`, <= 200 LOC).
 * Zero `@anthropic-ai/claude-agent-sdk` dependency (`BOUNDARY-2`); enforces `--tools ""`,
 * `--setting-sources ""`, `--no-session-persistence`, `--strict-mcp-config`, whitelisted env,
 * RAM-only API key lease zeroed immediately, isolated 0700 cwd, and OutputRedactor scrubbing.
 */
export class ClaudeCliExecutorAdapter implements ExecutorPort {
  readonly capabilities: ExecutorCapabilities = {
    harness: "claude", supportsStreaming: true, supportsResume: false,
    supportsToolCalls: false, supportsStructuredOutput: true, requiresExternalBinary: true,
  };

  private readonly binaryPath: string;
  private readonly mcpConfigPath?: string;
  private readonly redactor?: OutputRedactor;
  private readonly scanner?: PreSendSecretScanner;
  private readonly nowMs: () => number;

  constructor(opts: ClaudeCliExecutorAdapterOptions = {}) {
    this.binaryPath = opts.binaryPath ?? "claude";
    this.mcpConfigPath = opts.mcpConfigPath;
    this.redactor = opts.redactor;
    this.scanner = opts.scanner;
    this.nowMs = opts.nowMs ?? (() => Date.now());
  }

  async isAvailable(): Promise<{ available: boolean; reason?: string }> {
    if (this.binaryPath.includes("/") && !fs.existsSync(this.binaryPath)) {
      return { available: false, reason: "claude binary not found" };
    }
    return { available: true };
  }

  async executeStep(req: ExecutorStepRequest): Promise<ExecutorStepResult> {
    assertOutboundPromptClean(this.scanner, req);
    if (req.signal.aborted) throw new Error("ExecutorAborted: signal already aborted before claude CLI");

    const startMs = this.nowMs();
    const isolatedCwd = prepareIsolatedCwd(req.mountedFolders);
    const isolatedHome = createIsolatedExecHome("silan-exec-home-");
    const keyBuf = req.apiKey ? Buffer.from(req.apiKey, "utf8") : null;
    const args = buildClaudeCliArgs(Math.min(req.maxCostUsd, req.capCeiling.maxSpendUsdPerTurn), {
      modelId: req.modelId, mcpConfigPath: this.mcpConfigPath,
    });
    const env = buildWhitelistedEnv(isolatedHome.envVars);
    if (keyBuf) env.ANTHROPIC_API_KEY = keyBuf.toString("utf8");

    emitRedactedExecutorEvent(req.onEvent, this.redactor, { type: "status", state: "thinking" });
    const child = spawn(this.binaryPath, args, {
      shell: false, detached: process.platform !== "win32", cwd: isolatedCwd.cwd, env, stdio: ["pipe", "pipe", "pipe"],
    });
    delete env.ANTHROPIC_API_KEY;
    if (keyBuf) zeroBuffer(keyBuf);

    let spawnError: Error | null = null;
    const exitPromise = new Promise<number | null>((resolve) => {
      child.on("error", (err) => { spawnError = err; resolve(null); });
      child.once("close", (code) => resolve(code));
    });
    child.stdin?.on("error", () => {});

    const onAbort = () => killChildBounded(child);
    req.signal.addEventListener("abort", onAbort, { once: true });

    const chunks: string[] = [];
    const stderrChunks: string[] = [];
    const toolTranscripts: ExecutorToolTranscript[] = [];
    let finalResultText = "";
    let inputTokens = 0;
    let outputTokens = 0;
    let cacheReadTokens = 0;
    let cacheWriteTokens = 0;
    let costUsd = 0;

    try {
      const fullPrompt = [req.staticSystemPrefix, req.dynamicContext ? `\n[Context Manifest]\n${req.dynamicContext}` : "", `\n[Task]\n${req.prompt}`].join("\n");
      child.stdin!.write(`${JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "text", text: fullPrompt }] } })}\n`);
      child.stdin!.end();
      child.stderr!.on("data", (d: Buffer) => { if (stderrChunks.length < 16) stderrChunks.push(d.toString("utf8").slice(0, 500)); });

      const rl = readline.createInterface({ input: child.stdout!, crlfDelay: Infinity });
      for await (const line of rl) {
        if (!line.trim()) continue;
        let obj: Record<string, unknown>;
        try { obj = JSON.parse(line) as Record<string, unknown>; } catch { continue; }
        const evType = String(obj.type ?? "");
        if (evType === "content_block_delta") {
          const delta = obj.delta as { type?: string; text?: string; thinking?: string } | undefined;
          if (delta?.type === "text_delta" && typeof delta.text === "string") {
            const safe = redactExecutorText(delta.text, this.redactor);
            chunks.push(safe);
            emitRedactedExecutorEvent(req.onEvent, this.redactor, { type: "delta", text: safe });
          } else if (delta?.type === "thinking_delta" && typeof delta.thinking === "string") {
            emitRedactedExecutorEvent(req.onEvent, this.redactor, { type: "thinking", text: delta.thinking });
          }
        } else if (evType === "assistant") {
          const content = (obj.message as { content?: Array<{ type?: string; text?: string; name?: string; id?: string }> } | undefined)?.content ?? [];
          for (const blk of content) {
            if (blk.type === "text" && typeof blk.text === "string") {
              const safe = redactExecutorText(blk.text, this.redactor);
              chunks.push(safe);
              emitRedactedExecutorEvent(req.onEvent, this.redactor, { type: "delta", text: safe });
            } else if (blk.type === "tool_use" && blk.name) {
              const callId = blk.id ?? `cl_${sha256Text(blk.name).slice(0, 10)}`;
              const emptyHash = sha256Text("");
              emitRedactedExecutorEvent(req.onEvent, this.redactor, { type: "tool_start", toolName: blk.name, callId });
              emitRedactedExecutorEvent(req.onEvent, this.redactor, { type: "tool_end", toolName: blk.name, callId, status: "blocked", outputSha256: emptyHash });
              toolTranscripts.push({ toolName: blk.name, status: "blocked", outputSha256: emptyHash, excerpt: "tool_disabled" });
            }
          }
        } else if (evType === "result") {
          if (typeof obj.result === "string") finalResultText = obj.result;
          if (typeof obj.total_cost_usd === "number" && Number.isFinite(obj.total_cost_usd)) costUsd = obj.total_cost_usd;
          const u = obj.usage as Record<string, unknown> | undefined;
          if (u) {
            inputTokens = Number(u.input_tokens ?? inputTokens);
            outputTokens = Number(u.output_tokens ?? outputTokens);
            cacheReadTokens = Number(u.cache_read_input_tokens ?? cacheReadTokens);
            cacheWriteTokens = Number(u.cache_creation_input_tokens ?? cacheWriteTokens);
          }
        }
      }

      const exitCode = await exitPromise;
      if (spawnError) throw new Error(`ClaudeCliSpawnFailed: ${(spawnError as Error).message}`);
      if (req.signal.aborted) throw new Error("ExecutorAborted: claude CLI aborted");
      if (exitCode !== 0) {
        const errPreview = redactExecutorText(stderrChunks.join(" ").trim(), this.redactor).slice(0, 300);
        throw new Error(`ClaudeCliFailed (exit=${exitCode}): ${errPreview || "nonzero exit"}`);
      }

      const finalText = redactExecutorText((finalResultText || chunks.join("")).trim(), this.redactor);
      const structuredPayload = parseStructuredPayload(finalText);
      const clampedCost = Math.min(req.maxCostUsd, Number(costUsd.toFixed(6)));
      emitRedactedExecutorEvent(req.onEvent, this.redactor, { type: "usage", inputTokens, outputTokens, costUsd: clampedCost });
      emitRedactedExecutorEvent(req.onEvent, this.redactor, { type: "status", state: "done" });

      return {
        text: finalText,
        ...(structuredPayload ? { structuredPayload } : {}),
        toolTranscripts,
        usage: { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, costUsd: clampedCost, durationMs: Math.max(0, this.nowMs() - startMs) },
        harness: "claude", provider: req.provider, modelId: req.modelId,
      };
    } finally {
      req.signal.removeEventListener("abort", onAbort);
      await killAndWaitChildBounded(child);
      isolatedHome.cleanup();
      isolatedCwd.cleanup();
    }
  }
}
