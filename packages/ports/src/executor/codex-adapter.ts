import fs from "node:fs";
import path from "node:path";
import {
  CodexCliClient,
  type CodexOptions,
  type ThreadEvent,
  type ThreadOptions,
} from "./codex-cli-bridge.ts";
export type { CodexOptions, ThreadEvent, ThreadOptions } from "./codex-cli-bridge.ts";
import type { Right } from "../../../kernel/src/index.ts";
import { zeroBuffer, type OutputRedactor, type PreSendSecretScanner } from "../../../secrets/src/index.ts";
import type { CompartmentEnvelopeStore } from "../effects/envelope-store.ts";
import { resolveModelProfile } from "../model/context-window.ts";
import { extractSilanToolEffectRefs, listAuthorizedBridgeToolNames } from "./ephemeral-mcp-bridge.ts";
import {
  buildNativeSessionArtifactId,
  buildNativeSessionHistoryWatermark,
  formatExternalActiveWorkTailBlock,
  formatExternalExecutorHistory,
  formatResumedInterveningHistory,
  resolveNativeSessionStorageTarget,
  sanitizeExternalExecutorStepRequest,
  type NativeSessionHistoryWatermark,
} from "./s2-adapter-helpers.ts";
import {
  buildWhitelistedEnv,
  createExecutorStreamRedactors,
  createIsolatedTempDir,
  emitRedactedExecutorEvent,
  extractCustomGatewayMetadata,
  parseStructuredPayload,
  prepareIsolatedCwd,
  probeExecutableAvailable,
  redactOutboundWireText,
  resolveStepApiKeyBuffer,
  sha256Text,
  type ExecutorCapabilities,
  type ExecutorIsolationLaunchResult,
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

function estimateCodexCostUsd(
  provider: string,
  modelId: string,
  usage: { input: number; output: number; cacheRead: number; cacheWrite: number },
  customGateway?: ExecutorStepRequest["customGateway"],
): { costUsd: number; origin: "estimated" | "unavailable" } {
  const gwMeta = extractCustomGatewayMetadata(provider, modelId, customGateway);
  const isNonBuiltinCustomGw =
    Boolean(customGateway) && (Boolean(gwMeta) || provider.trim().toLowerCase() !== "openai");
  const profile = resolveModelProfile({
    provider,
    modelId,
    isCustomGatewayProvider: isNonBuiltinCustomGw,
    gatewayMetadata: gwMeta,
  });
  const pricing = profile.pricing;
  if (pricing.status !== "known") return { costUsd: 0, origin: "unavailable" };
  if (pricing.isFree) return { costUsd: 0, origin: "estimated" };
  let inRate = pricing.inputUsdPerMillion ?? 0;
  let outRate = pricing.outputUsdPerMillion ?? 0;
  let crRate = pricing.cacheReadUsdPerMillion ?? 0;
  let cwRate = pricing.cacheWriteUsdPerMillion ?? 0;
  const totalIn = usage.input + usage.cacheRead + usage.cacheWrite;
  for (const t of pricing.tiers ?? []) {
    if (totalIn > t.inputTokensAbove) {
      inRate = t.inputUsdPerMillion;
      outRate = t.outputUsdPerMillion;
      crRate = t.cacheReadUsdPerMillion;
      cwRate = t.cacheWriteUsdPerMillion;
    }
  }
  const totalUsd =
    (usage.input * inRate +
      usage.output * outRate +
      usage.cacheRead * crRate +
      usage.cacheWrite * cwRate) /
    1_000_000;
  return { costUsd: Number(Math.max(0, totalUsd).toFixed(6)), origin: "estimated" };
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

function writeCodexConfinementWrapper(dir: string, launch: ExecutorIsolationLaunchResult): string {
  const specPath = path.join(dir, "codex-bwrap-spec.json");
  const scriptPath = path.join(dir, "codex-bwrap-entry.mjs");
  fs.writeFileSync(
    specPath,
    JSON.stringify({
      command: launch.command,
      args: launch.args,
      cwd: launch.cwd,
      env: launch.env,
      isolationMode: launch.isolationMode,
    }),
    { mode: 0o600 },
  );
  const nodeBin = fs.realpathSync(process.execPath);
  const body = `#!${nodeBin}
import { spawn } from "node:child_process";
import fs from "node:fs";
const spec = JSON.parse(fs.readFileSync(${JSON.stringify(specPath)}, "utf8"));
const env = { ...spec.env };
if (process.env.OPENAI_API_KEY) env.OPENAI_API_KEY = process.env.OPENAI_API_KEY;
if (process.env.CODEX_API_KEY) env.CODEX_API_KEY = process.env.CODEX_API_KEY;
const bwrapArgs = [...spec.args];
const forwardedArgs = process.argv.slice(2);
if (spec.isolationMode === "bwrap-minroot-unshare-all") {
  let sepIdx = bwrapArgs.indexOf("--");
  if (sepIdx >= 0) {
    let schemaIdx = 0;
    for (let i = 0; i < forwardedArgs.length; i++) {
      const tok = forwardedArgs[i];
      let hostSchema = "";
      let inlineEq = false;
      if (tok === "--output-schema" && i + 1 < forwardedArgs.length) {
        hostSchema = forwardedArgs[i + 1];
      } else if (tok.startsWith("--output-schema=")) {
        hostSchema = tok.slice("--output-schema=".length);
        inlineEq = true;
      }
      if (hostSchema) {
        const st = fs.lstatSync(hostSchema);
        if (st.isSymbolicLink() || !st.isFile()) throw new Error("InvalidOutputSchemaPath");
        const realSchema = fs.realpathSync(hostSchema);
        const sandboxSchema = \`/tmp/codex-output-schema-\${schemaIdx++}.json\`;
        bwrapArgs.splice(sepIdx, 0, "--ro-bind", realSchema, sandboxSchema);
        sepIdx += 3;
        if (inlineEq) forwardedArgs[i] = \`--output-schema=\${sandboxSchema}\`;
        else { forwardedArgs[i + 1] = sandboxSchema; i += 1; }
      }
    }
  }
}
const child = spawn(spec.command, [...bwrapArgs, ...forwardedArgs], { cwd: spec.cwd, env, stdio: "inherit", shell: false });
for (const sig of ["SIGTERM", "SIGINT"]) process.on(sig, () => { try { child.kill(sig); } catch {} });
child.once("close", (code, sig) => process.exit(typeof code === "number" ? code : sig ? 128 : 1));
child.on("error", () => process.exit(127));
`;
  fs.writeFileSync(scriptPath, body, { mode: 0o700 });
  return scriptPath;
}

/**
 * Production ExecutorPort over a user-installed `codex` CLI binary (zero-SDK subprocess bridge,
 * Wave E2 `--unshare-all` parity). Never bundles `@openai/codex` binaries inside Silan; probes
 * user-installed `codex` on demand.
 * Enforces scratch cwd (or consented disposable worktree), Rank-8 `ExecutorIsolationLauncher`,
 * `config.mcp_servers` -> `/run/silan/mcp.sock`, incremental `item.updated` streaming deduped
 * against `item.completed`, `@earendil-works/pi-ai` `calculateCost`, and Space/Bot-KEK sessions
 * (B1 phase-1 continuity scope: `S2 <-> Pi <-> Codex`).
 */
export class CodexExecutorAdapter implements ExecutorPort {
  readonly recordsSpendDirectly = false;
  readonly capabilities: ExecutorCapabilities;
  private readonly codexPathOverride?: string;
  private readonly envelopeStore?: CompartmentEnvelopeStore;
  private readonly redactor?: OutputRedactor;
  private readonly scanner?: PreSendSecretScanner;
  private readonly hasCustomFactory: boolean;
  private readonly codexFactory: (opts: CodexOptions) => CodexLikeClient;
  private readonly nowMs: () => number;

  constructor(opts: CodexExecutorAdapterOptions = {}) {
    this.codexPathOverride = opts.codexPathOverride;
    this.envelopeStore = opts.envelopeStore;
    this.redactor = opts.redactor;
    this.scanner = opts.scanner;
    this.hasCustomFactory = Boolean(opts.codexFactory);
    this.codexFactory = opts.codexFactory ?? ((co) => new CodexCliClient(co));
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
    if (this.hasCustomFactory) return { available: true };
    const probed = probeExecutableAvailable(this.codexPathOverride ?? "codex");
    return probed.available
      ? { available: true }
      : {
          available: false,
          reason:
            probed.reason ??
            "codex CLI not installed (optional — install on demand via `npm i -g @openai/codex`)",
        };
  }

  async executeStep(req: ExecutorStepRequest): Promise<ExecutorStepResult> {
    const activeRedactor = req.redactor ?? this.redactor;
    const activeScanner = req.scanner ?? this.scanner;
    req = sanitizeExternalExecutorStepRequest(req, activeScanner, activeRedactor);
    if (req.signal.aborted) throw new Error("ExecutorAborted: signal already aborted before codex dispatch");
    const sessionTarget = resolveNativeSessionStorageTarget(req);

    const startMs = this.nowMs();
    const isolatedHome = createIsolatedTempDir("silan-codex-home-");
    const useWorktree = Boolean(req.worktreeDir && req.capCeiling.allowFileWrite);
    const isolatedCwd = useWorktree
      ? { cwd: req.worktreeDir!, isTemp: false, cleanup: () => {} }
      : req.scratchCwd
        ? { cwd: req.scratchCwd, isTemp: false, cleanup: () => {} }
        : prepareIsolatedCwd(req.mountedFolders, { forceScratchCwd: true });
    const codexHome = path.join(isolatedHome.dir, "codex");
    fs.mkdirSync(codexHome, { recursive: true, mode: 0o700 });

    const canPersistSession = Boolean(this.envelopeStore && sessionTarget);
    let restoredForResume = false;
    let savedHistoryWatermark: NativeSessionHistoryWatermark | undefined;
    if (canPersistSession && req.resumeSessionId) {
      const artifactId = buildNativeSessionArtifactId("codex", req.resumeSessionId, sessionTarget!.normalizedSlotKey);
      const saved = this.envelopeStore!.loadCompartmentArtifact<{
        ownership?: {
          ownerSpaceId?: string | null;
          ownerBotId?: string | null;
          runId?: string | null;
          slotKey?: string;
        };
        files?: Record<string, string>;
        historyWatermark?: NativeSessionHistoryWatermark;
      }>(sessionTarget!.compartmentId, "sessions", artifactId);
      const expectedSpaceId = req.spaceId ?? null;
      const expectedOwnerBotId = req.botId ?? "brain";
      const own = saved?.ownership;
      const slotMatches =
        sessionTarget!.normalizedSlotKey !== undefined
          ? own?.slotKey === sessionTarget!.normalizedSlotKey
          : own?.slotKey === undefined;
      const ownershipValid =
        slotMatches &&
        (own && typeof own === "object"
          ? (own.ownerBotId ?? "brain") === expectedOwnerBotId && (own.ownerSpaceId ?? null) === expectedSpaceId
          : expectedSpaceId === null);
      if (saved?.files && ownershipValid) {
        restoreSessionFiles(codexHome, saved.files);
        restoredForResume = true;
        savedHistoryWatermark = saved.historyWatermark;
      }
    }

    const outRed = req.outboundRedactor;
    const scrubText = (s: string) => redactOutboundWireText(s, activeRedactor, outRed);
    const streamRedactors = createExecutorStreamRedactors(req.onEvent, activeRedactor, outRed);
    const keyBuf = resolveStepApiKeyBuffer(req);
    let launch: ExecutorIsolationLaunchResult | null = null;
    let threadId: string | undefined;
    try {
      emitRedactedExecutorEvent(req.onEvent, activeRedactor, { type: "status", state: "thinking" }, outRed);
      let effectiveCodexPath = this.codexPathOverride;
      const requestedToolWhitelist =
        req.authorizedTools !== undefined
          ? req.authorizedTools
          : req.allowedTools.length > 0
            ? req.allowedTools
            : undefined;
      const authorizedBridgeTools = req.mcpBridge
        ? listAuthorizedBridgeToolNames({
            spaceId: req.spaceId,
            allowFileWrite: req.capCeiling.allowFileWrite && req.spaceId !== null,
            allowedRights: req.capCeiling.allowedRights as Right[],
            allowedToolNames: requestedToolWhitelist,
            backend: req.s2Backend,
          })
        : [];
      const silanToolsApprovalConfig =
        authorizedBridgeTools.length > 0
          ? Object.fromEntries(authorizedBridgeTools.map((name) => [name, { approval_mode: "approve" }]))
          : undefined;
      let mcpServersConfig: CodexOptions["config"] | undefined;
      const extraEnv: Record<string, string> = {
        HOME: isolatedHome.dir,
        CODEX_HOME: codexHome,
        XDG_CONFIG_HOME: path.join(isolatedHome.dir, "config"),
        XDG_DATA_HOME: path.join(isolatedHome.dir, "data"),
        XDG_CACHE_HOME: path.join(isolatedHome.dir, "cache"),
        ...(req.mcpBridge ? { SILAN_MCP_BRIDGE_TOKEN: req.mcpBridge.token } : {}),
      };

      if (!this.hasCustomFactory) {
        const probed = probeExecutableAvailable(this.codexPathOverride ?? "codex");
        if (!probed.available || !probed.resolvedPath) {
          throw new Error(`CodexBinaryUnavailable: ${probed.reason ?? "codex binary not found"}`);
        }
        effectiveCodexPath = probed.resolvedPath;
        if (req.isolationLauncher) {
          launch = await req.isolationLauncher.prepareLaunch({
            harness: "codex",
            commandArgv: [probed.resolvedPath],
            scratchCwd: isolatedCwd.cwd,
            env: {
              CODEX_HOME: "/home/sandbox/.codex",
              ...(req.mcpBridge ? { SILAN_MCP_BRIDGE_TOKEN: req.mcpBridge.token } : {}),
            },
            rwBindPaths: [{ hostPath: codexHome, sandboxPath: "/home/sandbox/.codex" }],
            mcpSocketPath: req.mcpBridge?.socketPath,
            allowedEgressOrigins: req.allowedEgressOrigins,
            allowLocalGatewayOrigins: req.allowLocalGatewayOrigins,
            ...(req.authProfileDir ? { authProfileDir: req.authProfileDir } : {}),
            ...(req.authProfileMountTarget ? { authProfileMountTarget: req.authProfileMountTarget } : {}),
            signal: req.signal,
          });
          effectiveCodexPath = writeCodexConfinementWrapper(isolatedHome.dir, launch);
          if (req.mcpBridge && launch.mcpSocketInSandbox) {
            mcpServersConfig = {
              mcp_servers: {
                silan: {
                  command: launch.nodePathInSandbox,
                  args: [path.join(launch.bridgeRootInSandbox, "apps/cli/src/mcp-bridge-stdio.ts"), "--socket", launch.mcpSocketInSandbox],
                  env_vars: ["SILAN_MCP_BRIDGE_TOKEN"],
                  ...(silanToolsApprovalConfig ? { tools: silanToolsApprovalConfig } : {}),
                },
              },
            };
          }
        } else if (req.mcpBridge) {
          mcpServersConfig = {
            mcp_servers: {
              silan: {
                command: fs.realpathSync(process.execPath),
                args: [path.resolve("apps/cli/src/mcp-bridge-stdio.ts"), "--socket", req.mcpBridge.socketPath],
                env_vars: ["SILAN_MCP_BRIDGE_TOKEN"],
                ...(silanToolsApprovalConfig ? { tools: silanToolsApprovalConfig } : {}),
              },
            },
          };
        }
      } else if (req.mcpBridge) {
        mcpServersConfig = {
          mcp_servers: {
            silan: {
              command: fs.realpathSync(process.execPath),
              args: [path.resolve("apps/cli/src/mcp-bridge-stdio.ts"), "--socket", req.mcpBridge.socketPath],
              env_vars: ["SILAN_MCP_BRIDGE_TOKEN"],
              ...(silanToolsApprovalConfig ? { tools: silanToolsApprovalConfig } : {}),
            },
          },
        };
      }

      const codexConfig: CodexOptions["config"] = {
        check_for_update_on_startup: false,
        analytics: { enabled: false },
        features: {
          multi_agent: false,
          multi_agent_v2: false,
          statsig_gates: false,
          apps: false,
          daemon_updates: false,
        },
        ...(mcpServersConfig ?? {}),
      };
      const whitelistedEnv = buildWhitelistedEnv(extraEnv);
      const client = this.codexFactory({
        env: whitelistedEnv,
        ...(req.customGateway?.baseUrl ? { baseUrl: req.customGateway.baseUrl } : {}),
        ...(keyBuf ? { apiKey: keyBuf.toString("utf8") } : {}),
        ...(effectiveCodexPath ? { codexPathOverride: effectiveCodexPath } : {}),
        config: codexConfig,
      });
      if (keyBuf) zeroBuffer(keyBuf);
      const allowExternalEgress = req.capCeiling.allowExternalEgress === true;
      const threadOpts: ThreadOptions = {
        model: req.modelId,
        workingDirectory: isolatedCwd.cwd,
        skipGitRepoCheck: true,
        sandboxMode: useWorktree ? "workspace-write" : "read-only",
        networkAccessEnabled: allowExternalEgress,
        webSearchMode: allowExternalEgress ? "cached" : "disabled",
        webSearchEnabled: allowExternalEgress,
        approvalPolicy: "never",
      };
      const isResumingSession = Boolean(restoredForResume && req.resumeSessionId);
      const thread = isResumingSession
        ? client.resumeThread(req.resumeSessionId!, threadOpts)
        : client.startThread(threadOpts);

      const historyBlock = isResumingSession
        ? formatResumedInterveningHistory(req.history, savedHistoryWatermark, req.prompt)
        : formatExternalExecutorHistory(req.history, { currentPrompt: req.prompt });
      const activeWorkTailBlock = formatExternalActiveWorkTailBlock(req.activeWorkContextBlock, {
        scanner: activeScanner,
        redactor: activeRedactor,
        outboundRedactor: req.outboundRedactor,
      });
      const combinedPrompt = [
        req.staticSystemPrefix,
        req.dynamicContext ? `\n[Context Manifest]\n${req.dynamicContext}` : "",
        ...(historyBlock ? [`\n${historyBlock}`] : []),
        `\n[Task]\n${req.prompt}`,
        ...(activeWorkTailBlock ? [`\n${activeWorkTailBlock}`] : []),
      ].join("\n");

      const streamed = await thread.runStreamed(combinedPrompt, {
        ...(req.outputSchema ? { outputSchema: req.outputSchema } : {}),
        signal: req.signal,
      });

      const chunks: string[] = [];
      const streamedByItemId = new Map<string, string>();
      const toolTranscripts: ExecutorToolTranscript[] = [];
      const observedBatchIds: string[] = [];
      let observedSuspendedFiberId: string | null = null;
      let inputTokens = 0;
      let outputTokens = 0;
      let cacheReadTokens = 0;
      let cacheWriteTokens = 0;
      let hasUsage = false;

      const emitIncrementalItemText = (itemId: string, kind: "delta" | "thinking", fullText: string) => {
        const prev = streamedByItemId.get(itemId) ?? "";
        const delta = fullText.startsWith(prev) ? fullText.slice(prev.length) : fullText;
        streamedByItemId.set(itemId, fullText);
        if (!delta) return;
        if (kind === "delta") {
          const safe = streamRedactors.pushDelta(delta);
          if (safe) chunks.push(safe);
        } else {
          streamRedactors.pushThinking(delta);
        }
      };

      for await (const ev of streamed.events) {
        if (ev.type === "thread.started") {
          threadId = ev.thread_id;
        } else if (ev.type === "item.updated") {
          const item = ev.item;
          if (item.type === "agent_message" && typeof item.text === "string") {
            emitIncrementalItemText(item.id, "delta", item.text);
          } else if (item.type === "reasoning" && typeof item.text === "string") {
            emitIncrementalItemText(item.id, "thinking", item.text);
          }
        } else if (ev.type === "item.completed") {
          const item = ev.item;
          if (item.type === "agent_message") {
            emitIncrementalItemText(item.id, "delta", item.text);
          } else if (item.type === "reasoning") {
            emitIncrementalItemText(item.id, "thinking", item.text);
          } else if (item.type === "command_execution" || item.type === "mcp_tool_call" || item.type === "file_change") {
            const toolName = item.type === "mcp_tool_call" ? item.tool : item.type;
            const excerpt = scrubText(JSON.stringify(item)).slice(0, 400);
            const outputSha256 = sha256Text(excerpt);
            const status = item.status === "failed" ? "error" : "ok";
            if (item.type === "mcp_tool_call" && item.server === "silan" && item.status === "completed") {
              const refs = extractSilanToolEffectRefs(item.tool, item.result);
              if (refs.batchId && !observedBatchIds.includes(refs.batchId)) observedBatchIds.push(refs.batchId);
              if (refs.suspendedFiberId) observedSuspendedFiberId = refs.suspendedFiberId;
            }
            emitRedactedExecutorEvent(req.onEvent, activeRedactor, { type: "tool_start", toolName, callId: item.id }, outRed);
            emitRedactedExecutorEvent(req.onEvent, activeRedactor, { type: "tool_end", toolName, callId: item.id, status, outputSha256 }, outRed);
            toolTranscripts.push({ toolName, status, outputSha256, excerpt });
          }
        } else if (ev.type === "turn.completed") {
          inputTokens = ev.usage.input_tokens;
          outputTokens = ev.usage.output_tokens;
          cacheReadTokens = ev.usage.cached_input_tokens;
          cacheWriteTokens = ev.usage.cache_write_input_tokens;
          hasUsage = true;
          const priced = estimateCodexCostUsd(
            req.provider,
            req.modelId,
            {
              input: inputTokens,
              output: outputTokens,
              cacheRead: cacheReadTokens,
              cacheWrite: cacheWriteTokens,
            },
            req.customGateway,
          );
          req.onUsageObserved?.({
            inputTokens,
            outputTokens,
            cacheReadTokens,
            cacheWriteTokens,
            costUsd: priced.costUsd,
            usageOrigin: priced.origin,
          });
        } else if (ev.type === "turn.failed") {
          throw new Error(`CodexTurnFailed: ${scrubText(ev.error.message)}`);
        } else if (ev.type === "error") {
          if (/^Reconnecting\.\.\./i.test(ev.message)) {
            emitRedactedExecutorEvent(req.onEvent, activeRedactor, { type: "s2_status", kind: "retry", detail: scrubText(ev.message).slice(0, 400) }, outRed);
          } else {
            throw new Error(`CodexStreamError: ${scrubText(ev.message)}`);
          }
        }
      }

      const tail = streamRedactors.flushAll();
      if (tail.deltaTail) chunks.push(tail.deltaTail);
      if (req.signal.aborted) throw new Error("ExecutorAborted: codex aborted");
      const finalText = scrubText(chunks.join("").trim());
      threadId = threadId ?? thread.id ?? undefined;
      if (canPersistSession && threadId) {
        const files = collectSessionFiles(codexHome);
        const now = this.nowMs();
        const historyWatermark = buildNativeSessionHistoryWatermark({
          history: req.history,
          prompt: req.prompt,
          assistantReply: finalText,
          nowMs: now,
        });
        const artifactId = buildNativeSessionArtifactId("codex", threadId, sessionTarget!.normalizedSlotKey);
        this.envelopeStore!.saveCompartmentArtifact(
          sessionTarget!.compartmentId,
          "sessions",
          artifactId,
          {
            ownership: {
              ownerSpaceId: req.spaceId ?? null,
              ownerBotId: req.botId ?? "brain",
              runId: req.runId ?? null,
              ...(sessionTarget!.normalizedSlotKey !== undefined ? { slotKey: sessionTarget!.normalizedSlotKey } : {}),
            },
            threadId,
            files,
            historyWatermark,
          },
          now,
        );
      }

      const structuredPayload = parseStructuredPayload(finalText);
      const priced = estimateCodexCostUsd(
        req.provider,
        req.modelId,
        {
          input: inputTokens,
          output: outputTokens,
          cacheRead: cacheReadTokens,
          cacheWrite: cacheWriteTokens,
        },
        req.customGateway,
      );
      if (!hasUsage) {
        req.onUsageObserved?.({
          inputTokens,
          outputTokens,
          cacheReadTokens,
          cacheWriteTokens,
          costUsd: priced.costUsd,
          usageOrigin: "unavailable",
        });
      }
      emitRedactedExecutorEvent(req.onEvent, activeRedactor, { type: "usage", inputTokens, outputTokens, costUsd: priced.costUsd }, outRed);
      emitRedactedExecutorEvent(req.onEvent, activeRedactor, { type: "status", state: "done" }, outRed);

      return {
        text: finalText,
        ...(structuredPayload ? { structuredPayload } : {}),
        ...(canPersistSession && threadId ? { sessionId: threadId } : {}),
        ...(observedBatchIds.length > 0 ? { batchIds: observedBatchIds } : {}),
        ...(observedSuspendedFiberId ? { suspendedFiberId: observedSuspendedFiberId } : {}),
        toolTranscripts,
        usage: {
          inputTokens,
          outputTokens,
          cacheReadTokens,
          cacheWriteTokens,
          costUsd: priced.costUsd,
          durationMs: Math.max(0, this.nowMs() - startMs),
        },
        usageOrigin: hasUsage ? priced.origin : "unavailable",
        harness: "codex",
        provider: req.provider,
        modelId: req.modelId,
      };
    } finally {
      if (keyBuf) zeroBuffer(keyBuf);
      streamRedactors.flushAll();
      await launch?.cleanup().catch(() => {});
      isolatedHome.cleanup();
      isolatedCwd.cleanup();
    }
  }
}
