#!/usr/bin/env node
import http from "node:http";
import path from "node:path";
import readline from "node:readline";
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  type AgentSessionEvent,
  type FileEntry,
  type SessionEntry,
  type SessionHeader,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { resolveModelProfile } from "../model/context-window.ts";
import { createOpenAiCompatibleProvider, type OpenAiCompatibleConfig } from "../model/openai-compatible.ts";
import { resolveOptionalExplicitSpendCapUsd, UnverifiedModelPricingError } from "../model/spend-tracker.ts";
import { extractCustomGatewayMetadata } from "./types.ts";

interface PiWorkerRequest {
  provider: string;
  modelId: string;
  customGateway?: OpenAiCompatibleConfig;
  staticSystemPrefix: string;
  dynamicContext: string;
  historyContext?: string;
  prompt: string;
  cwd: string;
  agentDir: string;
  maxCostUsd: number | null;
  outputSchema?: Record<string, unknown>;
  mcpSocketPath?: string;
  allowedTools: string[];
  resumeSession?: { sessionId: string; header?: SessionHeader | null; entries: SessionEntry[] };
}

function emit(ev: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(ev)}\n`);
}

function callMcpUnixSocket(socketPath: string, token: string, method: string, params: Record<string, unknown>): Promise<unknown> {
  const payload = JSON.stringify({ jsonrpc: "2.0", id: Date.now(), method, params });
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        socketPath,
        path: "/mcp",
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          ...(token ? { authorization: `Bearer ${token}` } : {}),
          "content-length": Buffer.byteLength(payload, "utf8"),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (d: Buffer) => chunks.push(Buffer.isBuffer(d) ? d : Buffer.from(d)));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8").trim();
          try {
            const parsed = JSON.parse(text) as { result?: unknown; error?: { message?: string } };
            if (parsed.error) reject(new Error(parsed.error.message ?? "McpError"));
            else resolve(parsed.result);
          } catch (err) {
            reject(err);
          }
        });
      },
    );
    req.on("error", reject);
    req.end(payload);
  });
}

async function loadMcpBridgeTools(socketPath: string, token: string, allowed: ReadonlySet<string>): Promise<ToolDefinition[]> {
  const listed = (await callMcpUnixSocket(socketPath, token, "tools/list", {})) as {
    tools?: Array<{ name: string; description?: string; inputSchema?: Record<string, unknown> }>;
  };
  return (listed?.tools ?? [])
    .filter((t) => allowed.size === 0 || allowed.has(t.name))
    .map((t) => ({
      name: t.name,
      label: t.name,
      description: t.description ?? t.name,
      parameters: (t.inputSchema ?? { type: "object", properties: {} }) as never,
      execute: async (_callId, params) => {
        const res = (await callMcpUnixSocket(socketPath, token, "tools/call", {
          name: t.name,
          arguments: params ?? {},
        })) as { content?: Array<{ type: string; text?: string }>; isError?: boolean };
        const txt = (res?.content ?? []).map((c) => c.text ?? "").join("\n");
        if (res?.isError) throw new Error(txt || "McpToolError");
        return { content: [{ type: "text", text: txt }], details: {} };
      },
    }));
}

async function main(): Promise<void> {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  let line = "";
  for await (const l of rl) {
    if (l.trim()) { line = l.trim(); break; }
  }
  rl.close();
  if (!line) throw new Error("PiWorkerEmptyInput");

  const req = JSON.parse(line) as PiWorkerRequest;
  const apiKey = process.env.SILAN_PI_API_KEY;
  delete process.env.SILAN_PI_API_KEY;
  const mcpToken = process.env.SILAN_MCP_BRIDGE_TOKEN ?? "";
  delete process.env.SILAN_MCP_BRIDGE_TOKEN;

  const settingsManager = SettingsManager.inMemory();
  const resourceLoader = new DefaultResourceLoader({
    cwd: req.cwd,
    agentDir: req.agentDir,
    settingsManager,
    noExtensions: true,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
    systemPromptOverride: () => req.staticSystemPrefix,
  });
  await resourceLoader.reload();

  const modelRuntime = await ModelRuntime.create({
    authPath: path.join(req.agentDir, "auth.json"),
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
  if (apiKey) await modelRuntime.setRuntimeApiKey(req.provider, apiKey);
  const model = modelRuntime.getModel(req.provider, req.modelId);
  if (!model) throw new Error(`PiModelUnavailable: ${req.provider}/${req.modelId}`);
  const effectiveMaxCost = resolveOptionalExplicitSpendCapUsd(req.maxCostUsd, "req.maxCostUsd");
  if (effectiveMaxCost !== null) {
    const profile = resolveModelProfile({
      provider: req.provider,
      modelId: req.modelId,
      isCustomGatewayProvider: Boolean(req.customGateway),
      gatewayMetadata: extractCustomGatewayMetadata(req.provider, req.modelId, req.customGateway),
      models: {
        getModel: (p: string, m: string) => (p === req.provider && m === req.modelId ? model : undefined),
      } as never,
    });
    if (profile.pricing.status === "unknown") {
      throw new UnverifiedModelPricingError({
        scope: "task",
        spentUsd: 0,
        limitUsd: effectiveMaxCost,
        provider: req.provider,
        modelId: req.modelId,
      });
    }
  }

  const mcpTools = req.mcpSocketPath
    ? await loadMcpBridgeTools(req.mcpSocketPath, mcpToken, new Set(req.allowedTools))
    : [];
  let sessionManager = SessionManager.inMemory(req.cwd);
  const hasResumeSession = Boolean(req.resumeSession && req.resumeSession.entries.length > 0);
  if (hasResumeSession && req.resumeSession) {
    const fileEntries: FileEntry[] = req.resumeSession.header
      ? [req.resumeSession.header, ...req.resumeSession.entries]
      : req.resumeSession.entries;
    sessionManager = SessionManager.inMemory(req.cwd, { id: req.resumeSession.sessionId }, fileEntries);
  }

  const { session } = await createAgentSession({
    cwd: req.cwd,
    agentDir: req.agentDir,
    settingsManager,
    resourceLoader,
    modelRuntime,
    model,
    noTools: "builtin",
    tools: mcpTools.map((t) => t.name),
    customTools: mcpTools,
    sessionManager,
  });

  let totalCostUsd = 0;
  let budgetExceeded = false;
  let lastAssistantStopReason: string | undefined;
  let lastAssistantError: string | undefined;
  const unsub = session.subscribe((ev: AgentSessionEvent) => {
    if (ev.type === "message_update") {
      const ae = (ev as { assistantMessageEvent?: { type?: string; delta?: string } }).assistantMessageEvent;
      if (ae?.type === "text_delta" && typeof ae.delta === "string") emit({ type: "delta", text: ae.delta });
      else if (ae?.type === "thinking_delta" && typeof ae.delta === "string") emit({ type: "thinking", text: ae.delta });
    } else if (ev.type === "tool_execution_start") {
      const e = ev as { toolName: string; toolCallId: string };
      emit({ type: "tool_start", toolName: e.toolName, callId: e.toolCallId });
    } else if (ev.type === "tool_execution_end") {
      const e = ev as { toolName: string; toolCallId: string; result?: unknown; isError?: boolean };
      emit({ type: "tool_end", toolName: e.toolName, callId: e.toolCallId, isError: Boolean(e.isError), result: e.result });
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
      const u = msg?.usage;
      if (u) {
        totalCostUsd += Math.max(0, Number(u.cost?.total ?? 0));
        emit({ type: "usage", input: Number(u.input ?? 0), output: Number(u.output ?? 0), cacheRead: Number(u.cacheRead ?? 0), cacheWrite: Number(u.cacheWrite ?? 0), costUsd: totalCostUsd });
        if (effectiveMaxCost !== null && totalCostUsd > effectiveMaxCost) {
          budgetExceeded = true;
          void session.abort().catch(() => {});
        }
      }
    }
  });

  try {
    const schemaNote = req.outputSchema ? `\n[Output JSON Schema]\n${JSON.stringify(req.outputSchema)}` : "";
    const historyBlock = typeof req.historyContext === "string" ? req.historyContext.trim() : "";
    const promptBody = [
      req.dynamicContext ? `[Context Manifest]\n${req.dynamicContext}` : "",
      historyBlock,
      `[Task]\n${req.prompt}${schemaNote}`,
    ].filter(Boolean).join("\n\n");
    await session.prompt(promptBody);
    if (budgetExceeded && effectiveMaxCost !== null) {
      throw new Error(`BudgetExceededError: pi worker exceeded maxCostUsd (${totalCostUsd.toFixed(6)} > ${effectiveMaxCost})`);
    }
    const msgs = (session.messages ?? []) as Array<{ role?: string; stopReason?: string; errorMessage?: string }>;
    let termMsg: { stopReason?: string; errorMessage?: string } | undefined;
    for (let i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i]?.role === "assistant") { termMsg = msgs[i]; break; }
    }
    const termStop = termMsg?.stopReason ?? lastAssistantStopReason;
    const termErr = termMsg?.errorMessage ?? lastAssistantError;
    if (termStop === "error") {
      throw new Error(`PiModelError: ${termErr || "model provider request failed"}`);
    }
    if (termStop === "aborted") {
      throw new Error(`ExecutorAborted: ${termErr || "pi worker session aborted"}`);
    }
    emit({
      type: "session_snapshot",
      sessionId: session.sessionId,
      header: sessionManager.getHeader?.() ?? null,
      entries: sessionManager.getEntries?.() ?? [],
    });
    emit({ type: "done" });
  } finally {
    unsub();
    session.dispose();
  }
}

main().catch((err) => {
  emit({ type: "error", message: err instanceof Error ? err.message : String(err) });
  process.exit(1);
});
