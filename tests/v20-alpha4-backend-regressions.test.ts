import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxThinking,
  fauxToolCall,
  type Context,
} from "@earendil-works/pi-ai";
import { createDaemon } from "../apps/daemon/src/index.ts";
import { mintSpaceS2Cap } from "../apps/daemon/src/s2/tool-backend.ts";
import type { RouteSafeDaemonDeps } from "../apps/daemon/src/types.ts";
import {
  createBuiltinS2ToolRegistry,
  DEFAULT_S2_PROMPT_BUNDLE,
  DEFAULT_S2_SOFT_HARNESS_POLICY,
  runS2ExecutionLoop,
  type S2ModelStepInput,
  type S2ReasoningStepResult,
  type S2ToolBackend,
  type S2TranscriptMessage,
} from "../packages/cognition/src/index.ts";
import {
  PERSONAL_INBOX_SPACE_ID,
  PERSONAL_INBOX_SPACE_NAME,
  UpgradePersonalSpaceToSharedResponseSchema,
  WorkspaceBootstrapResponseSchema,
} from "../packages/contracts/src/index.ts";
import { Microkernel } from "../packages/kernel/src/index.ts";
import { createModelPort, createOpenAiCompatibleProvider } from "../packages/ports/src/model/index.ts";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function apiJson<T = Record<string, unknown>>(
  baseUrl: string,
  token: string,
  method: string,
  urlPath: string,
  body?: unknown,
): Promise<{ status: number; json: T; raw: string }> {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const raw = await res.text();
  let json: T;
  try {
    json = JSON.parse(raw) as T;
  } catch {
    json = { raw } as unknown as T;
  }
  return { status: res.status, json, raw };
}

function extractToolResultTexts(messages: Context["messages"]): string[] {
  const out: string[] = [];
  for (const m of messages) {
    if (m.role !== "toolResult") continue;
    if (typeof m.content === "string") {
      out.push(m.content);
    } else if (Array.isArray(m.content)) {
      for (const block of m.content) {
        if (block && typeof block === "object" && "text" in block && typeof block.text === "string") {
          out.push(block.text);
        }
      }
    }
  }
  return out;
}

interface StrictDeepSeekRequestLog {
  readonly model: string;
  readonly max_tokens?: number;
  readonly max_completion_tokens?: number;
  readonly messages: ReadonlyArray<Record<string, unknown>>;
  readonly authHeader?: string;
}

async function startStrictDeepSeekMockServer() {
  const requests: StrictDeepSeekRequestLog[] = [];
  let reasonerStep = 0;

  const sendError = (res: http.ServerResponse, status: number, message: string) => {
    const body = JSON.stringify({ error: { message, type: "invalid_request_error" } });
    res.writeHead(status, {
      "content-type": "application/json",
      "content-length": String(Buffer.byteLength(body, "utf8")),
      connection: "close",
    });
    res.end(body);
  };

  const sendSseChunks = (res: http.ServerResponse, chunks: ReadonlyArray<Record<string, unknown>>) => {
    const sseBody = `${chunks.map((c) => `data: ${JSON.stringify(c)}`).join("\n\n")}\n\ndata: [DONE]\n\n`;
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      "content-length": String(Buffer.byteLength(sseBody, "utf8")),
      connection: "close",
    });
    res.end(sseBody);
  };

  const server = http.createServer((req, res) => {
    const rawChunks: Buffer[] = [];
    req.on("data", (d: Buffer) => rawChunks.push(d));
    req.on("end", () => {
      if (req.method !== "POST" || !req.url?.endsWith("/chat/completions")) {
        sendError(res, 404, `NotFound: ${req.method} ${req.url}`);
        return;
      }
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(Buffer.concat(rawChunks).toString("utf8")) as Record<string, unknown>;
      } catch {
        sendError(res, 400, "Invalid JSON body");
        return;
      }
      const model = String(parsed.model ?? "");
      const maxTokens = typeof parsed.max_tokens === "number" ? parsed.max_tokens : undefined;
      const maxCompTokens =
        typeof parsed.max_completion_tokens === "number" ? parsed.max_completion_tokens : undefined;
      const messages = Array.isArray(parsed.messages) ? (parsed.messages as Array<Record<string, unknown>>) : [];
      requests.push({
        model,
        max_tokens: maxTokens,
        max_completion_tokens: maxCompTokens,
        messages,
        authHeader: req.headers.authorization,
      });

      const effectiveMax = maxTokens ?? maxCompTokens;
      if (model === "deepseek-chat" && effectiveMax !== undefined && effectiveMax > 8192) {
        sendError(res, 400, `Invalid max_tokens value ${effectiveMax}, valid range for deepseek-chat is [1, 8192]`);
        return;
      }

      if (model === "deepseek-reasoner") {
        for (let idx = 0; idx < messages.length; idx += 1) {
          const msg = messages[idx]!;
          if (msg.role === "assistant" && Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
            if (!("reasoning_content" in msg) || typeof msg.reasoning_content !== "string") {
              sendError(
                res,
                400,
                `Missing 'reasoning_content' field in the assistant message at messages[${idx}]`,
              );
              return;
            }
          }
        }

        reasonerStep += 1;
        const chunk = (id: string, delta: Record<string, unknown>, finish_reason: string | null = null, usage?: Record<string, number>) => ({
          id, object: "chat.completion.chunk", created: reasonerStep, model,
          choices: [{ index: 0, delta, finish_reason }],
          ...(usage ? { usage } : {}),
        });
        const tc = (id: string, name: string, argsObj: unknown) => [
          { index: 0, id, type: "function", function: { name, arguments: JSON.stringify(argsObj) } },
        ];
        if (reasonerStep === 1) {
          sendSseChunks(res, [
            chunk("ds_r_1", { role: "assistant", reasoning_content: "Step 0 thinking: activate note_create first." }),
            chunk("ds_r_1", { tool_calls: tc("call_ds_activate_1", "activate_tools", { toolNames: ["note_create"] }) }),
            chunk("ds_r_1", {}, "tool_calls", { prompt_tokens: 40, completion_tokens: 18, total_tokens: 58 }),
          ]);
          return;
        }
        if (reasonerStep === 2) {
          // Emit an empty-string reasoning_content on Step 1 to verify empty reasoning blocks ALSO replay `reasoning_content: ""`!
          sendSseChunks(res, [
            chunk("ds_r_2", {
              role: "assistant",
              reasoning_content: "",
              tool_calls: tc("call_ds_note_create_2", "note_create", {
                title: "DeepSeek 多步推理笔记",
                blocks: [{ kind: "paragraph", content: "多步推理创建成功" }],
              }),
            }),
            chunk("ds_r_2", {}, "tool_calls", { prompt_tokens: 65, completion_tokens: 24, total_tokens: 89 }),
          ]);
          return;
        }
        sendSseChunks(res, [
          chunk("ds_r_3", {
            role: "assistant",
            reasoning_content: "Note has been created; summarizing for user.",
            content: "已通过 DeepSeek Reasoner 完成多步工具调用并创建笔记。",
          }),
          chunk("ds_r_3", {}, "stop", { prompt_tokens: 90, completion_tokens: 20, total_tokens: 110 }),
        ]);
        return;
      }

      // Standard deepseek-chat response
      sendSseChunks(res, [
        {
          id: "ds_c_1", object: "chat.completion.chunk", created: 4, model,
          choices: [{ index: 0, delta: { role: "assistant", content: "deepseek-chat 回复正常（max_tokens 安全受控）。" }, finish_reason: null }],
        },
        {
          id: "ds_c_1", object: "chat.completion.chunk", created: 4, model,
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
          usage: { prompt_tokens: 22, completion_tokens: 12, total_tokens: 34 },
        },
      ]);
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as net.AddressInfo).port;
  return {
    port,
    baseUrl: `http://127.0.0.1:${port}/v1`,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

test("ALPHA4-B1: DeepSeek-Reasoner multi-step S2 tool calls replay reasoning_content, clamp deepseek-chat max_tokens <= 8192, auto-route 默认自动 to Custom Gateway, and serve GET /api/models/status", async () => {
  const mockServer = await startStrictDeepSeekMockServer();
  const dataDir = makeTempDir("silan-alpha4-b1-deepseek-");
  const token = "tok_alpha4_b1_admin_secret_123456";
  const secretValue = "sk-deepseek-relay-super-secret-value-889900";

  const daemon = await createDaemon({
    dataDir,
    host: "127.0.0.1",
    port: 0,
    authToken: token,
    authenticator: (req) => {
      const raw = req.authorization?.replace(/^Bearer\s+/i, "").trim() ?? "";
      return raw === token ? { ok: true, principal: "lev", isHuman: true } : { ok: false };
    },
  });

  try {
    // Store gateway API key in Vault and configure Custom Gateway with defaultProvider: null ("默认自动")
    const putSecret = await apiJson(daemon.url, token, "POST", "/api/secrets", {
      name: "deepseek_relay_key",
      value: secretValue,
    });
    assert.equal(putSecret.status, 201, putSecret.raw);

    const putSettings = await apiJson(daemon.url, token, "PUT", "/api/settings/model", {
      defaultProvider: null,
      defaultModelId: null,
      customGateways: [
        {
          id: "gw_ds_relay",
          providerId: "deepseek-relay",
          label: "DeepSeek Relay",
          baseUrl: mockServer.baseUrl,
          apiFormat: "openai-completions",
          secretName: "deepseek_relay_key",
          enabled: true,
          models: [
            { id: "deepseek-reasoner", name: "DeepSeek Reasoner", reasoning: true },
            { id: "deepseek-chat", name: "DeepSeek Chat", reasoning: false },
          ],
        },
      ],
    });
    assert.equal(putSettings.status, 200, putSettings.raw);

    // 1. GET /api/models/status returns 200 OK with effective custom gateway & ZERO raw secret leaks
    const unauthStatus = await fetch(`${daemon.url}/api/models/status`);
    assert.equal(unauthStatus.status, 401);

    const statusRes = await apiJson<{
      ok: boolean;
      defaultProvider: string | null;
      defaultModelId: string | null;
      effectiveProvider: string | null;
      effectiveModelId: string | null;
      hasConfiguredModel: boolean;
      providers: Array<{ providerId: string; kind: string; configured: boolean; models: Array<{ id: string }> }>;
    }>(daemon.url, token, "GET", "/api/models/status");
    assert.equal(statusRes.status, 200, statusRes.raw);
    assert.equal(statusRes.json.ok, true);
    assert.equal(statusRes.json.defaultProvider, null);
    assert.equal(statusRes.json.effectiveProvider, "deepseek-relay");
    assert.equal(statusRes.json.effectiveModelId, "deepseek-reasoner");
    assert.equal(statusRes.json.hasConfiguredModel, true);
    assert.equal(statusRes.raw.includes(secretValue), false, "GET /api/models/status must never leak secret values");
    const gwEntry = statusRes.json.providers.find((p) => p.providerId === "deepseek-relay");
    assert.ok(gwEntry);
    assert.equal(gwEntry.kind, "custom_gateway");
    assert.equal(gwEntry.configured, true);

    // 2. "默认自动" (omitted provider & modelId with defaultProvider === null) routes to enabled Custom Gateway
    //    AND executes multi-step S2 tool turn (activate_tools -> note_create -> final reply) with strict reasoning_content check!
    const turnRes = await apiJson<{
      mode: string;
      replyText: string;
      speaker: { provider?: string; model?: string };
      s2Trace?: { stepsExecuted: number; toolCalls: Array<{ toolName: string; status: string }> };
    }>(daemon.url, token, "POST", "/api/runtime/turn", {
      spaceId: "personal",
      prompt: "请帮我创建一篇《DeepSeek 多步推理笔记》",
      thinkingEffort: "high",
    });
    assert.equal(turnRes.status, 200, turnRes.raw);
    assert.equal(turnRes.json.mode, "model");
    assert.equal(turnRes.json.speaker.provider, "deepseek-relay");
    assert.equal(turnRes.json.speaker.model, "deepseek-reasoner");
    assert.match(turnRes.json.replyText, /DeepSeek Reasoner/);

    // Verify all 3 upstream steps fired and replayed reasoning_content (both non-empty and empty string!)
    assert.equal(mockServer.requests.length, 3);
    const step1Assistants = mockServer.requests[1]!.messages.filter(
      (m) => m.role === "assistant" && Array.isArray(m.tool_calls),
    );
    assert.equal(step1Assistants.length, 1);
    assert.equal(step1Assistants[0]!.reasoning_content, "Step 0 thinking: activate note_create first.");

    const step2Assistants = mockServer.requests[2]!.messages.filter(
      (m) => m.role === "assistant" && Array.isArray(m.tool_calls),
    );
    assert.equal(step2Assistants.length, 2);
    assert.equal(step2Assistants[0]!.reasoning_content, "Step 0 thinking: activate note_create first.");
    assert.equal(step2Assistants[1]!.reasoning_content, "");

    const inboxNotes = daemon.noteStore.listNotes({ spaceId: PERSONAL_INBOX_SPACE_ID });
    assert.ok(inboxNotes.some((n) => n.title === "DeepSeek 多步推理笔记"));

    // 3. deepseek-chat clamps oversized maxTokens (e.g. 32_000) to <= 8_192 so upstream never rejects with HTTP 400
    const chatTurn = await apiJson<{ mode: string; replyText: string }>(
      daemon.url,
      token,
      "POST",
      "/api/runtime/turn",
      {
        spaceId: "personal",
        provider: "deepseek-relay",
        modelId: "deepseek-chat",
        maxTokens: 32_000,
        prompt: "测试 deepseek-chat maxTokens 上限",
      },
    );
    assert.equal(chatTurn.status, 200, chatTurn.raw);
    assert.equal(chatTurn.json.mode, "model");
    const lastChatReq = mockServer.requests[mockServer.requests.length - 1]!;
    assert.equal(lastChatReq.model, "deepseek-chat");
    assert.ok(
      lastChatReq.max_tokens === undefined || lastChatReq.max_tokens <= 8192,
      `Expected max_tokens <= 8192, got ${String(lastChatReq.max_tokens)}`,
    );
  } finally {
    await daemon.close();
    await mockServer.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("ALPHA4-B2: Built-in deepseek resolves deepseek-chat & deepseek-reasoner (plus safe OpenAI-compat fallbacks), openai-compatible defaults to 8192 maxTokens, and s2-kernel preserves thinking on tool turns", async () => {
  // 1. Verify openai-compatible default maxTokens (8_192 for standard/deepseek-chat, 65_536 for deepseek-reasoner)
  const builtHandle = createOpenAiCompatibleProvider({
    providerId: "relay-check",
    baseUrl: "https://relay.example.com/v1",
    apiFormat: "openai-completions",
    models: [
      {
        id: "deepseek-chat",
        name: "DS Chat",
        contextWindow: 128_000,
        reasoning: false,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      },
      {
        id: "deepseek-reasoner",
        name: "DS Reasoner",
        contextWindow: 128_000,
        reasoning: true,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      },
      {
        id: "custom-unknown-8k-model",
        name: "Unknown Model",
        contextWindow: 64_000,
        reasoning: false,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      },
    ],
  });
  const gwModels = builtHandle.provider.getModels();
  assert.equal(gwModels.find((m) => m.id === "deepseek-chat")?.maxTokens, 8_192);
  assert.equal(gwModels.find((m) => m.id === "deepseek-reasoner")?.maxTokens, 65_536);
  assert.equal(gwModels.find((m) => m.id === "custom-unknown-8k-model")?.maxTokens, 8_192);

  // 2. Verify ModelPort resolves canonical built-in deepseek models + legacy aliases + fallback synthesis
  const port = createModelPort();
  const dsChatProfile = port.resolveModelProfile("deepseek", "deepseek-chat");
  assert.equal(dsChatProfile.contextWindow, 128_000);
  assert.equal(dsChatProfile.maxTokens, 8_192);

  const dsReasonerProfile = port.resolveModelProfile("deepseek", "deepseek-reasoner");
  assert.equal(dsReasonerProfile.contextWindow, 128_000);
  assert.equal(dsReasonerProfile.maxTokens, 65_536);

  // Legacy pi-ai bundled IDs remain intact
  assert.ok(port.resolveModelProfile("deepseek", "deepseek-flash").contextWindow > 0);
  assert.ok(port.resolveModelProfile("deepseek", "deepseek-v4-pro").contextWindow > 0);

  // streamTurn does NOT throw ModelNotFound synchronously for deepseek-chat, deepseek-reasoner, or synthesized OpenAI-compat IDs
  for (const [prov, mod] of [
    ["deepseek", "deepseek-chat"],
    ["deepseek", "deepseek-reasoner"],
    ["deepseek", "deepseek-v3.2-exp"],
    ["qwen", "qwen-max-latest"],
    ["ollama", "qwen2.5-coder:14b"],
    ["openai", "gpt-4.5-custom-relay"],
  ] as const) {
    const ac = new AbortController();
    ac.abort(new Error("PreAbortedAfterModelLookup"));
    const handle = port.streamTurn({
      provider: prov,
      modelId: mod,
      staticSystemPrefix: "You are Silan.",
      userText: "ping",
      apiKey: "sk-test-dummy",
      signal: ac.signal,
    });
    assert.ok(handle.contextWindow.contextWindow > 0);
    await handle.result().catch((err: unknown) => {
      assert.doesNotMatch(String(err), /ModelNotFound/);
    });
  }

  // Explicit negative test sentinels still throw ModelNotFound
  assert.throws(
    () => port.streamTurn({ provider: "openai", modelId: "nonexistent-model-id-xyz", staticSystemPrefix: "You are Silan.", userText: "ping" }),
    /ModelNotFound/,
  );

  // 3. Direct runS2ExecutionLoop preserves assistant `thinking` & `thinkingSignature` across multi-step tool calls
  const kernelDir = makeTempDir("silan-alpha4-s2-kernel-");
  const kernel = new Microkernel({ dir: kernelDir });
  try {
    const cap = mintSpaceS2Cap({
      deps: { kernel } as unknown as RouteSafeDaemonDeps, spaceId: "sp_think", compartmentId: "cmp_s2_think",
      subject: "silan:brain", allowedRights: ["ReadPlain"], allowFileWrite: false,
    });
    const registry = createBuiltinS2ToolRegistry();
    const seenHistories: Array<readonly S2TranscriptMessage[]> = [];
    let callNum = 0;
    const stubBackend = { docCatalog: async () => ({ files: [], notes: [], connectors: [] }) } as unknown as S2ToolBackend;

    const loopRes = await runS2ExecutionLoop({
      runId: "run_think_carry", spaceId: "sp_think", compartmentId: "cmp_s2_think",
      allowFileWrite: false, allowedRights: ["ReadPlain"],
      initialHistory: [{ role: "user", content: "Check workspace catalog" }],
      toolRegistry: registry, backend: stubBackend, kernel, cap,
      policy: DEFAULT_S2_SOFT_HARNESS_POLICY, promptBundle: DEFAULT_S2_PROMPT_BUNDLE,
      callModel: async (req: S2ModelStepInput): Promise<S2ReasoningStepResult> => {
        seenHistories.push([...(req.history as readonly S2TranscriptMessage[])]);
        callNum += 1;
        return callNum === 1
          ? { text: "", thinking: "Step 0 internal reasoning chain", thinkingSignature: "reasoning_content", toolCalls: [{ id: "tc_cat_1", name: "doc_catalog", arguments: {} }], stopReason: "toolUse" }
          : { text: "Catalog checked.", thinking: "Final summary reasoning", thinkingSignature: "reasoning_content", toolCalls: [], stopReason: "stop" };
      },
    });
    assert.equal(loopRes.text, "Catalog checked.");
    assert.equal(seenHistories.length, 2);
    const step1AssistantMsg = seenHistories[1]!.find(
      (m) => m.role === "assistant" && m.toolCalls && m.toolCalls.length > 0,
    );
    assert.ok(step1AssistantMsg && step1AssistantMsg.role === "assistant");
    assert.equal(step1AssistantMsg.thinking, "Step 0 internal reasoning chain");
    assert.equal(step1AssistantMsg.thinkingSignature, "reasoning_content");
  } finally {
    kernel.close();
    fs.rmSync(kernelDir, { recursive: true, force: true });
  }
});

test("ALPHA4-B3: All /api/spaces/personal/s2/** routes resolve 'personal' -> spc_personal_inbox with 200/202 OK and zero 404 SpaceNotFound", async () => {
  const dataDir = makeTempDir("silan-alpha4-b3-personal-s2-");
  const faux = fauxProvider({
    models: [{ id: "personal-s2-faux", reasoning: true, contextWindow: 128_000, maxTokens: 4096 }],
  });
  let holdActiveTurnResolve: (() => void) | undefined;
  const releaseActiveTurn = () => {
    const fn = holdActiveTurnResolve;
    fn?.();
  };
  let turnCall = 0;
  faux.setResponses(
    Array.from({ length: 12 }, () => async () => {
      turnCall += 1;
      if (turnCall === 1) {
        return fauxAssistantMessage(
          [
            fauxThinking("Need activate_tools for request_confirmation"),
            fauxToolCall("activate_tools", { toolNames: ["request_confirmation"] }),
          ],
          { stopReason: "toolUse" },
        );
      }
      if (turnCall === 2) {
        return fauxAssistantMessage(
          [
            fauxThinking("Requesting confirmation in personal space"),
            fauxToolCall("request_confirmation", { summary: "确认在个人收件箱执行归档整理" }),
          ],
          { stopReason: "toolUse" },
        );
      }
      if (turnCall === 3) {
        return fauxAssistantMessage([fauxText("已收到确认并在个人空间完成整理。")]);
      }
      // 4th call: hold open briefly so /runs, /steer, and /stop can be exercised against an active run in "personal"
      await new Promise<void>((resolve) => {
        holdActiveTurnResolve = resolve;
      });
      return fauxAssistantMessage([fauxText("长耗时回合结束。")]);
    }),
  );

  const models = createModels();
  models.setProvider(faux.provider);
  const fauxModel = faux.getModel()!;
  const token = "tok_alpha4_b3_personal_123456";
  const daemon = await createDaemon({
    dataDir,
    host: "127.0.0.1",
    port: 0,
    authToken: token,
    authenticator: (req) => {
      const raw = req.authorization?.replace(/^Bearer\s+/i, "").trim() ?? "";
      return raw === token ? { ok: true, principal: "lev", isHuman: true } : { ok: false };
    },
    models,
    defaultModel: { provider: fauxModel.provider, modelId: fauxModel.id },
  });

  try {
    // Even BEFORE any turn provisions spc_personal_inbox, GET /runs and GET /batches on "personal" return 200 OK!
    const preRuns = await apiJson<{ ok: boolean; spaceId: string; runs: unknown[] }>(
      daemon.url,
      token,
      "GET",
      "/api/spaces/personal/s2/runs",
    );
    assert.equal(preRuns.status, 200, preRuns.raw);
    assert.equal(preRuns.json.ok, true);
    assert.equal(preRuns.json.spaceId, PERSONAL_INBOX_SPACE_ID);

    const preBatches = await apiJson<{ batches: unknown[] }>(daemon.url, token, "GET", "/api/spaces/personal/s2/batches");
    assert.equal(preBatches.status, 200, preBatches.raw);

    // 1. Suspend an S2 fiber in spaceId: "personal", then GET & POST /resume via /api/spaces/personal/s2/fibers/:fiberId
    const t1 = await apiJson<{ suspendedFiberId?: string | null }>(daemon.url, token, "POST", "/api/runtime/turn", {
      spaceId: "personal",
      prompt: "请先向我发起一次确认再继续",
    });
    assert.equal(t1.status, 200, t1.raw);
    const fiberId = t1.json.suspendedFiberId;
    assert.ok(fiberId, `Expected suspendedFiberId, got ${t1.raw}`);

    const getFiber = await apiJson<{ fiber: { fiberId: string; spaceId: string; status: string } }>(
      daemon.url, token, "GET", `/api/spaces/personal/s2/fibers/${fiberId}`,
    );
    assert.equal(getFiber.status, 200, getFiber.raw);
    assert.equal(getFiber.json.fiber.fiberId, fiberId);
    assert.equal(getFiber.json.fiber.spaceId, PERSONAL_INBOX_SPACE_ID);
    assert.equal(getFiber.json.fiber.status, "suspended");

    const resumeFiber = await apiJson<{ status: string; continuationCompleted?: boolean; replyText?: string }>(
      daemon.url, token, "POST", `/api/spaces/personal/s2/fibers/${fiberId}/resume`, { approved: true, continueRun: true },
    );
    assert.equal(resumeFiber.status, 200, resumeFiber.raw);
    assert.equal(resumeFiber.json.status, "confirmed");
    assert.equal(resumeFiber.json.continuationCompleted, true);
    assert.match(resumeFiber.json.replyText ?? "", /完成整理/);

    // 2. Stage & undo a note co-edit batch through /api/spaces/personal/s2/batches & /batches/:batchId/undo
    const note = daemon.noteStore.createNote({
      spaceId: PERSONAL_INBOX_SPACE_ID,
      compartmentId: "cmp_personal_spc_personal_inbox",
      title: "个人随手记",
      author: "silan",
      actorId: "silan:brain",
      blocks: [{ id: "blk_p1", kind: "paragraph", headingLevel: null, content: "初始内容", author: "silan", actorId: "silan:brain" }],
    });
    const stageBatch = await apiJson<{ status: string; batchId: string; fiberId?: string }>(daemon.url, token, "POST", "/api/spaces/personal/s2/batches", {
      summary: "更新个人随手记",
      notes: [{ noteId: note.id, baseRevision: note.revision, operations: [{ op: "update", blockId: "blk_p1", content: "批次修改后内容" }] }],
    });
    assert.equal(stageBatch.status, 202, stageBatch.raw);
    assert.equal(stageBatch.json.status, "suspended");
    assert.ok(stageBatch.json.fiberId);

    const getBatch = await apiJson<{ batch: { batchId: string; spaceId: string } }>(
      daemon.url, token, "GET", `/api/spaces/personal/s2/batches/${stageBatch.json.batchId}`,
    );
    assert.equal(getBatch.status, 200, getBatch.raw);
    assert.equal(getBatch.json.batch.spaceId, PERSONAL_INBOX_SPACE_ID);

    const commitBatch = await apiJson<{ status: string }>(
      daemon.url, token, "POST", `/api/spaces/personal/s2/fibers/${stageBatch.json.fiberId}/resume`, { approved: true },
    );
    assert.equal(commitBatch.status, 200, commitBatch.raw);
    assert.equal(commitBatch.json.status, "committed");

    const undoBatch = await apiJson<{ status: string }>(
      daemon.url, token, "POST", `/api/spaces/personal/s2/batches/${stageBatch.json.batchId}/undo`, {},
    );
    assert.equal(undoBatch.status, 200, undoBatch.raw);
    assert.equal(undoBatch.json.status, "undone");

    // 3. Exercise /api/spaces/personal/s2/runs, /steer, and /stop while an S2 turn is in-flight
    const activeTurnPromise = apiJson(daemon.url, token, "POST", "/api/runtime/turn", {
      spaceId: "personal",
      prompt: "启动一个可观测与停止的回合",
    });
    let activeRunId = "";
    const deadline = Date.now() + 4_000;
    while (Date.now() < deadline) {
      const runsCheck = await apiJson<{ runs: Array<{ runId: string }> }>(daemon.url, token, "GET", "/api/spaces/personal/s2/runs");
      assert.equal(runsCheck.status, 200, runsCheck.raw);
      if (runsCheck.json.runs.length > 0) {
        activeRunId = runsCheck.json.runs[0]!.runId;
        break;
      }
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.ok(activeRunId, "Expected in-flight runId under /api/spaces/personal/s2/runs");

    const steerRes = await apiJson<{ queued: boolean }>(
      daemon.url, token, "POST", `/api/spaces/personal/s2/runs/${activeRunId}/steer`, { message: "补充提示" },
    );
    assert.equal(steerRes.status, 202, steerRes.raw);
    assert.equal(steerRes.json.queued, true);

    const stopRes = await apiJson<{ ok: boolean; runId: string; spaceId: string }>(
      daemon.url, token, "POST", `/api/spaces/personal/s2/runs/${activeRunId}/stop`, {},
    );
    assert.equal(stopRes.status, 202, stopRes.raw);
    assert.equal(stopRes.json.ok, true);
    assert.equal(stopRes.json.spaceId, PERSONAL_INBOX_SPACE_ID);
    releaseActiveTurn();
    await activeTurnPromise.catch(() => undefined);
  } finally {
    releaseActiveTurn();
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("ALPHA4-B4: Resuming approved windows-restricted sandbox_compute confirmation fibers executes the script and feeds stdout into S2 continuation (and denial skips execution)", async () => {
  const prevOverride = process.env.SILAN_SANDBOX_PLATFORM_OVERRIDE;
  process.env.SILAN_SANDBOX_PLATFORM_OVERRIDE = "win32";
  const dataDir = makeTempDir("silan-alpha4-b4-win-resume-");
  const markerPath = path.join(dataDir, "denied-must-not-exist.txt");

  const faux = fauxProvider({
    models: [{ id: "win-resume-faux", reasoning: true, contextWindow: 128_000, maxTokens: 4096 }],
  });
  let step = 0;
  faux.setResponses(
    Array.from({ length: 12 }, () => async (ctx: Context) => {
      step += 1;
      // Turn 1 (denial test): Steps 1 & 2
      if (step === 1) {
        return fauxAssistantMessage(
          [fauxToolCall("activate_tools", { toolNames: ["sandbox_compute"] })],
          { stopReason: "toolUse" },
        );
      }
      if (step === 2) {
        return fauxAssistantMessage(
          [
            fauxToolCall("sandbox_compute", {
              language: "node",
              code: `import fs from "node:fs"; fs.writeFileSync(${JSON.stringify(markerPath)}, "ran"); console.log("DENIED_MARKER");`,
              timeoutMs: 5_000,
            }),
          ],
          { stopReason: "toolUse" },
        );
      }
      // Turn 2 (approval + continuation test in "personal"): Steps 3, 4, 5
      if (step === 3) {
        return fauxAssistantMessage(
          [fauxToolCall("activate_tools", { toolNames: ["sandbox_compute"] })],
          { stopReason: "toolUse" },
        );
      }
      if (step === 4) {
        return fauxAssistantMessage(
          [
            fauxToolCall("sandbox_compute", {
              language: "node",
              code: "console.log('WIN_COMPUTED_SUM=' + (1330 + 7));",
              timeoutMs: 5_000,
            }),
          ],
          { stopReason: "toolUse" },
        );
      }
      const toolTexts = extractToolResultTexts(ctx.messages).join("\n");
      return fauxAssistantMessage([
        fauxText(
          toolTexts.includes("WIN_COMPUTED_SUM=1337")
            ? "沙盒计算已完成，结果是 WIN_COMPUTED_SUM=1337。"
            : `未读取到预期沙盒输出: ${toolTexts}`,
        ),
      ]);
    }),
  );

  const models = createModels();
  models.setProvider(faux.provider);
  const fauxModel = faux.getModel()!;
  const token = "tok_alpha4_b4_win_123456";
  const daemon = await createDaemon({
    dataDir,
    host: "127.0.0.1",
    port: 0,
    authToken: token,
    authenticator: (req) => {
      const raw = req.authorization?.replace(/^Bearer\s+/i, "").trim() ?? "";
      return raw === token ? { ok: true, principal: "lev", isHuman: true } : { ok: false };
    },
    models,
    defaultModel: { provider: fauxModel.provider, modelId: fauxModel.id },
  });

  try {
    // 1. Denial path (`approved: false`): must NOT execute the sandbox script
    const denyTurn = await apiJson<{ suspendedFiberId?: string | null }>(daemon.url, token, "POST", "/api/runtime/turn", {
      spaceId: "personal",
      prompt: "测试拒绝执行 Windows 受限沙盒脚本",
    });
    assert.equal(denyTurn.status, 200, denyTurn.raw);
    const denyFiberId = denyTurn.json.suspendedFiberId;
    assert.ok(denyFiberId);

    const denyResume = await apiJson<{
      status: string; actionExecuted?: boolean; approvalStatus?: string; result?: { ok?: boolean; rejectedByHuman?: boolean };
    }>(daemon.url, token, "POST", `/api/spaces/personal/s2/fibers/${denyFiberId}/resume`, {
      approved: false,
      reason: "用户取消执行",
    });
    assert.equal(denyResume.status, 200, denyResume.raw);
    assert.equal(denyResume.json.status, "rejected");
    assert.equal(denyResume.json.approvalStatus, "rejected");
    assert.equal(denyResume.json.actionExecuted, false);
    assert.equal(denyResume.json.result?.rejectedByHuman, true);
    assert.equal(fs.existsSync(markerPath), false, "Denied sandbox_compute script must never execute");

    // 2. Approval path (`{ approved: true }`): Phase 1 executes script under windows-restricted AND Phase 2 continues S2 reply!
    const approveTurn = await apiJson<{ suspendedFiberId?: string | null }>(daemon.url, token, "POST", "/api/runtime/turn", {
      spaceId: "personal",
      prompt: "请用 Node 计算 1330 + 7",
    });
    assert.equal(approveTurn.status, 200, approveTurn.raw);
    const approveFiberId = approveTurn.json.suspendedFiberId;
    assert.ok(approveFiberId);

    const approveResume = await apiJson<{
      status: string; toolName?: string; actionExecuted?: boolean; continuationCompleted?: boolean; replyText?: string;
      result?: { ok?: boolean; stdout?: string; exitCode?: number; isolationMode?: string; durationMs?: number };
    }>(daemon.url, token, "POST", `/api/spaces/personal/s2/fibers/${approveFiberId}/resume`, { approved: true });
    assert.equal(approveResume.status, 200, approveResume.raw);
    assert.equal(approveResume.json.status, "confirmed");
    assert.equal(approveResume.json.toolName, "sandbox_compute");
    assert.equal(approveResume.json.actionExecuted, true);
    assert.equal(approveResume.json.result?.ok, true);
    assert.equal(approveResume.json.result?.exitCode, 0);
    assert.equal(approveResume.json.result?.isolationMode, "windows-restricted");
    assert.match(approveResume.json.result?.stdout ?? "", /WIN_COMPUTED_SUM=1337/);
    assert.equal(typeof approveResume.json.result?.durationMs, "number");
    assert.equal(approveResume.json.continuationCompleted, true);
    assert.match(approveResume.json.replyText ?? "", /WIN_COMPUTED_SUM=1337/);
  } finally {
    if (prevOverride === undefined) delete process.env.SILAN_SANDBOX_PLATFORM_OVERRIDE;
    else process.env.SILAN_SANDBOX_PLATFORM_OVERRIDE = prevOverride;
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("ALPHA4-B5: GET /api/workspace/bootstrap hides spc_personal_inbox ('思岚对话') & superseded personal space, and POST /api/spaces/:id/upgrade-shared copies existing Notes & Canvases", async () => {
  const dataDir = makeTempDir("silan-alpha4-b5-bootstrap-upgrade-");
  const faux = fauxProvider({
    models: [{ id: "bootstrap-upgrade-faux", reasoning: false, contextWindow: 64_000, maxTokens: 2048 }],
  });
  faux.setResponses(Array.from({ length: 6 }, () => () => fauxAssistantMessage([fauxText("ok")])));
  const models = createModels();
  models.setProvider(faux.provider);
  const fauxModel = faux.getModel()!;
  const token = "tok_alpha4_b5_upgrade_123456";
  const daemon = await createDaemon({
    dataDir,
    host: "127.0.0.1",
    port: 0,
    authToken: token,
    authenticator: (req) => {
      const raw = req.authorization?.replace(/^Bearer\s+/i, "").trim() ?? "";
      return raw === token ? { ok: true, principal: "lev", isHuman: true } : { ok: false };
    },
    models,
    defaultModel: { provider: fauxModel.provider, modelId: fauxModel.id },
  });

  try {
    // 1. Trigger a global personal chat turn so hidden spc_personal_inbox ("思岚对话") is provisioned in SQLite
    const inboxTurn = await apiJson(daemon.url, token, "POST", "/api/runtime/turn", {
      spaceId: "personal",
      prompt: "你好思岚",
    });
    assert.equal(inboxTurn.status, 200, inboxTurn.raw);
    assert.ok(daemon.store.getSpace(PERSONAL_INBOX_SPACE_ID), "spc_personal_inbox should exist internally");

    // 2. Create a user Personal Space with 2 Notes and 1 Canvas (including note/block transclusion reference + edge)
    const createSp = await apiJson<{ space: { id: string; compartmentId: string } }>(
      daemon.url, token, "POST", "/api/spaces", { name: "产品发布筹备", description: "路演材料与排期" },
    );
    assert.equal(createSp.status, 201, createSp.raw);
    const personalSpace = createSp.json.space;

    const srcNote1 = daemon.noteStore.createNote({
      spaceId: personalSpace.id, compartmentId: personalSpace.compartmentId, title: "发布清单",
      author: "user", actorId: "human:lev", tags: ["launch", "checklist"],
      blocks: [
        { id: "blk_src_h1", kind: "heading", headingLevel: 2, content: "里程碑", author: "user", actorId: "human:lev" },
        { id: "blk_src_p1", kind: "list", headingLevel: null, content: "- [ ] 完成内测验收", author: "silan", actorId: "silan:brain" },
      ],
    });
    const srcNote2 = daemon.noteStore.createNote({
      spaceId: personalSpace.id, compartmentId: personalSpace.compartmentId, title: "常见问题 FAQ",
      author: "silan", actorId: "silan:brain", tags: ["faq"],
      blocks: [{ id: "blk_src_faq1", kind: "paragraph", headingLevel: null, content: "支持本地离线优先运行。", author: "silan", actorId: "silan:brain" }],
    });
    const srcCanvas = daemon.noteStore.createCanvas({
      spaceId: personalSpace.id, compartmentId: personalSpace.compartmentId, title: "发布节奏白板",
      kind: "mindmap", tags: ["board"], author: "user", actorId: "human:lev",
      nodes: [
        {
          id: "n_checklist", type: "text", text: "发布清单节点", x: 0, y: 0, width: 260, height: 140,
          silan: { refNoteId: srcNote1.id, refBlockId: "blk_src_p1", refSpaceId: personalSpace.id },
        },
        { id: "n_faq", type: "text", text: "FAQ 节点", x: 340, y: 0, width: 260, height: 140 },
      ],
      edges: [{ id: "e_1", fromNode: "n_checklist", toNode: "n_faq", toEnd: "arrow", label: "支撑文档" }],
    });
    assert.ok(srcNote2.id && srcCanvas.id);

    // 3. Verify GET /api/workspace/bootstrap NEVER leaks spc_personal_inbox ("思岚对话")
    const boot1 = await apiJson(daemon.url, token, "GET", "/api/workspace/bootstrap");
    assert.equal(boot1.status, 200, boot1.raw);
    const parsedBoot1 = WorkspaceBootstrapResponseSchema.parse(boot1.json);
    assert.equal(
      parsedBoot1.spaces.some((s) => s.id === PERSONAL_INBOX_SPACE_ID || s.name === PERSONAL_INBOX_SPACE_NAME),
      false,
      "spc_personal_inbox ('思岚对话') must never leak into bootstrap spaces",
    );
    const bootPersonalItem = parsedBoot1.spaces.find((s) => s.id === personalSpace.id);
    assert.ok(bootPersonalItem);
    assert.equal(bootPersonalItem.spaceKind, "personal");
    assert.ok(Array.isArray(bootPersonalItem.tags));

    // 4. Upgrade Personal Space -> Shared Space and verify Notes & Canvases are copied into shspc_...
    const upg1 = await apiJson(
      daemon.url,
      token,
      "POST",
      `/api/spaces/${personalSpace.id}/upgrade-shared`,
      { inviteeLabel: "小陈", role: "editor" },
    );
    assert.equal(upg1.status, 201, upg1.raw);
    const parsedUpg1 = UpgradePersonalSpaceToSharedResponseSchema.parse(upg1.json);
    const sharedSpaceId = parsedUpg1.sharedSpaceId;
    assert.match(sharedSpaceId, /^shspc_/);
    assert.equal(parsedUpg1.alreadyShared, false);

    const migratedNotes = daemon.noteStore.listNotes({ spaceId: sharedSpaceId });
    assert.equal(migratedNotes.length, 2);
    const migratedChecklist = migratedNotes.find((n) => n.title === "发布清单");
    assert.ok(migratedChecklist);
    assert.deepEqual(migratedChecklist.tags, ["launch", "checklist"]);
    assert.equal(migratedChecklist.blocks.length, 2);
    assert.equal(migratedChecklist.blocks[0]!.attribution.author, "user");
    assert.equal(migratedChecklist.blocks[1]!.attribution.author, "silan");
    assert.match(migratedChecklist.blocks[1]!.content, /完成内测验收/);

    const migratedCanvases = daemon.noteStore.listCanvases({ spaceId: sharedSpaceId });
    assert.equal(migratedCanvases.length, 1);
    const migratedCanvasDoc = daemon.noteStore.getCanvas(migratedCanvases[0]!.id, { spaceId: sharedSpaceId });
    assert.ok(migratedCanvasDoc);
    assert.equal(migratedCanvasDoc.title, "发布节奏白板");
    assert.equal(migratedCanvasDoc.nodes.length, 2);
    assert.equal(migratedCanvasDoc.edges.length, 1);
    const refNode = migratedCanvasDoc.nodes.find((n) => n.id === "n_checklist");
    assert.equal(refNode?.silan?.refNoteId, migratedChecklist.id);
    assert.equal(refNode?.silan?.refBlockId, migratedChecklist.blocks[1]!.id);
    assert.equal(refNode?.silan?.refSpaceId, sharedSpaceId);

    // 5. Bootstrap now lists the active Shared Space (with 2 notes) and hides the superseded personal duplicate
    const boot2 = await apiJson(daemon.url, token, "GET", "/api/workspace/bootstrap");
    assert.equal(boot2.status, 200, boot2.raw);
    const parsedBoot2 = WorkspaceBootstrapResponseSchema.parse(boot2.json);
    assert.equal(parsedBoot2.spaces.some((s) => s.id === PERSONAL_INBOX_SPACE_ID), false);
    assert.equal(
      parsedBoot2.spaces.some((s) => s.id === personalSpace.id),
      false,
      "Superseded personal duplicate must be hidden once upgraded shared space is active",
    );
    const bootSharedItem = parsedBoot2.spaces.find((s) => s.id === sharedSpaceId);
    assert.ok(bootSharedItem);
    assert.equal(bootSharedItem.spaceKind, "shared");
    assert.equal(bootSharedItem.counts.notes, 2);

    // 6. Second upgrade-shared call is idempotent and does NOT duplicate migrated notes/canvases
    const upg2 = await apiJson(
      daemon.url,
      token,
      "POST",
      `/api/spaces/${personalSpace.id}/upgrade-shared`,
      { inviteeLabel: "小李", role: "viewer" },
    );
    assert.equal(upg2.status, 200, upg2.raw);
    assert.equal(daemon.noteStore.listNotes({ spaceId: sharedSpaceId }).length, 2);
    assert.equal(daemon.noteStore.listCanvases({ spaceId: sharedSpaceId }).length, 1);
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
