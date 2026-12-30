import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
  getCurrentTools,
  type Context,
} from "@earendil-works/pi-ai";
import { z } from "zod";
import {
  createBuiltinS2ToolRegistry,
  runS2ExecutionLoop,
  S2MessageQueue,
  ToolResultVault,
  type S2ExecutableTool,
  type S2Middleware,
  type S2ToolBackend,
} from "../packages/cognition/src/index.ts";
import { DEFAULT_BOT_CAP_PRESET, S2_TOOL_NAMES } from "../packages/contracts/src/index.ts";
import { Microkernel } from "../packages/kernel/src/index.ts";
import {
  createModelPort,
  S2ExecutorAdapter,
  startEphemeralMcpBridge,
} from "../packages/ports/src/index.ts";
import { createDaemon, type DaemonAuthContext } from "../apps/daemon/src/index.ts";
import { sanitizeMcpS2ToolName } from "../apps/daemon/src/s2/mcp-plugin.ts";
import {
  buildTraceArtifactId,
  buildVaultArtifactId,
  consumeS2ResumeSnapshot,
  loadRecentS2Trajectories,
  loadS2ResumeSnapshot,
  saveS2ConversationVault,
} from "../apps/daemon/src/s2/trajectory-store.ts";

const HUMAN_TOKEN = "silan_w3_human_token_0123456789";
const SCOPED_A_TOKEN = "silan_w3_scoped_a_token_0123456789";
const AGENT_A_TOKEN = "silan_w3_agent_a_token_0123456789";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeFauxModels(faux: ReturnType<typeof fauxProvider>) {
  const models = createModels();
  models.setProvider(faux.provider);
  return models;
}

function createAuth(spaceAId: string) {
  return (req: { authorization?: string }): DaemonAuthContext => {
    const raw = req.authorization?.replace(/^Bearer\s+/i, "").trim() ?? "";
    if (raw === HUMAN_TOKEN) return { ok: true, principal: "lev", isHuman: true };
    if (raw === SCOPED_A_TOKEN) return { ok: true, principal: "scoped-a", isHuman: true, spaceId: spaceAId };
    if (raw === AGENT_A_TOKEN) return { ok: true, principal: "agent-a", isHuman: false, spaceId: spaceAId };
    return { ok: false };
  };
}

async function apiJson(
  baseUrl: string,
  token: string,
  method: string,
  urlPath: string,
  body?: unknown,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    json = { raw: text };
  }
  return { status: res.status, json };
}

function parseSseFrames(raw: string): Array<{ event: string; data: Record<string, unknown> }> {
  const frames: Array<{ event: string; data: Record<string, unknown> }> = [];
  for (const block of raw.split("\n\n")) {
    const trimmed = block.trim();
    if (!trimmed) continue;
    let event = "message";
    const dataLines: string[] = [];
    for (const line of trimmed.split("\n")) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
    }
    if (dataLines.length > 0) {
      try {
        frames.push({ event, data: JSON.parse(dataLines.join("\n")) as Record<string, unknown> });
      } catch {
        frames.push({ event, data: { raw: dataLines.join("\n") } });
      }
    }
  }
  return frames;
}

function dirContainsBytes(dir: string, needle: string): boolean {
  if (!fs.existsSync(dir)) return false;
  const bufNeedle = Buffer.from(needle, "utf8");
  const walk = (p: string): boolean => {
    for (const ent of fs.readdirSync(p, { withFileTypes: true })) {
      const full = path.join(p, ent.name);
      if (ent.isDirectory()) {
        if (walk(full)) return true;
      } else if (ent.isFile()) {
        if (fs.readFileSync(full).includes(bufNeedle)) return true;
      }
    }
    return false;
  };
  return walk(dir);
}

function makeNoopBackend(overrides: Partial<S2ToolBackend> = {}): S2ToolBackend {
  return {
    docCatalog: async () => ({ files: [], notes: [] }),
    docReadWindow: async () => ({ content: "hello" }),
    docSearch: async () => ({ hits: [] }),
    sandboxCompute: async () => ({ stdout: "ok", exitCode: 0 }),
    notePatchBlocks: async () => ({ ok: true }),
    filesPatchBatch: async () => ({ status: "committed", batchId: "bco_1", summary: "ok" }),
    verifyRecipe: async () => ({ ok: true }),
    requestConfirmation: async (a) => ({ suspended: true, fiberId: "fib_confirm_test", summary: a.summary }),
    ...overrides,
  };
}

function makeTestCap(kernel: Microkernel, spaceId: string, compartmentId: string) {
  const now = kernel.clock.bootNowMs();
  return {
    id: "cap_w3_test",
    issuer: "test",
    subject: "brain",
    compartment: compartmentId,
    allowedActions: [
      { right: "ReadPlain" as const, target: `space:${spaceId}`, purpose: "*", worldScope: "real" as const },
      { right: "Propose" as const, target: `space:${spaceId}`, purpose: "*", worldScope: "real" as const },
      { right: "Commit" as const, target: `space:${spaceId}`, purpose: "*", worldScope: "real" as const },
    ],
    issuedEpoch: kernel.getAuthorityEpoch(),
    execExpiresBootMs: now + 600_000,
    kekExpiresBootMs: now + 600_000,
    worldScope: "real" as const,
    maxDisclosureBits: 0,
  };
}

test("W3-1 (#8): S2ToolRegistry, S2Middleware lifecycle, recall_evidence compaction stub, & multi-sibling suspension/steering pairing", async () => {
  // 1. tool-compaction.ts emits `recall_evidence` by default + lossless hydrateEntries
  const vault = new ToolResultVault();
  const rec = vault.recordToolResult({ toolName: "doc_read_window", content: "A".repeat(4000) });
  vault.compactOldest({ count: 1 });
  const compacted = vault.get(rec.resultId)!;
  assert.ok(compacted.inlineContent.includes(`recall_evidence("${rec.resultId}"`), `Expected recall_evidence stub: ${compacted.inlineContent}`);
  assert.equal(compacted.inlineContent.includes("recallToolResult("), false);

  const hydratedVault = new ToolResultVault();
  const count = hydratedVault.hydrateEntries([
    {
      resultId: rec.resultId,
      toolName: rec.toolName,
      rawContent: rec.fullContent,
      inlineContent: compacted.inlineContent,
      compacted: true,
      totalChars: rec.totalChars,
      totalLines: rec.totalLines,
      recordedAtMs: rec.recordedAtMs,
    },
  ]);
  assert.equal(count, 1);
  assert.equal(hydratedVault.recallToolResult(rec.resultId, { offset: 0, limit: 10 }).content, "AAAAAAAAAA");

  // 2. S2ToolRegistry custom plugin + S2Middleware full lifecycle (rewrite, block, afterToolCall, finishTurn)
  const kernelDir = makeTempDir("silan-w3-k-");
  const kernel = new Microkernel({ dir: kernelDir });
  const cmpId = "cmp_w3_1";
  const spaceId = "spc_w3_1";
  try {
  const registry = createBuiltinS2ToolRegistry();
  assert.throws(() => registry.register({ descriptor: { name: "bad name!", description: "", parameters: {}, effectClass: "pure_read", requiredRight: "ReadPlain", tier: "core", priority: 1 }, validateArgs: () => ({ ok: true, data: {} }), execute: async () => ({ ok: true, output: {} }) }), /InvalidS2ToolName/);
  assert.throws(() => registry.register({ descriptor: { name: "doc_catalog", description: "", parameters: {}, effectClass: "pure_read", requiredRight: "ReadPlain", tier: "core", priority: 1 }, validateArgs: () => ({ ok: true, data: {} }), execute: async () => ({ ok: true, output: {} }) }), /DuplicateS2ToolName/);

  const customTool: S2ExecutableTool = {
    descriptor: {
      name: "plugin_echo",
      description: "Echo plugin",
      parameters: { type: "object", properties: { msg: { type: "string" } } },
      effectClass: "pure_read",
      requiredRight: "ReadPlain",
      tier: "core",
      priority: 90,
      source: "plugin",
    },
    validateArgs: (raw) => ({ ok: true, data: raw ?? {} }),
    execute: async (args) => ({ ok: true, output: { echoed: (args as { msg?: string }).msg ?? "" } }),
  };
  registry.register(customTool);

  const mwEvents: string[] = [];
  const mw: S2Middleware = {
    name: "audit-mw",
    prepareNextTurn: ({ ctx }) => { mwEvents.push(`prepareNextTurn:${ctx.stepIndex}`); },
    prepareRequest: ({ ctx, stepInput }) => { mwEvents.push(`prepareRequest:${ctx.stepIndex}`); return stepInput; },
    beforeToolCall: ({ call }) => {
      mwEvents.push(`beforeToolCall:${call.name}`);
      if (call.name === "plugin_echo" && call.arguments.msg === "block_me") {
        return { allow: false, reason: "BlockedByPolicyMiddleware" };
      }
      if (call.name === "plugin_echo" && call.arguments.msg === "raw") {
        return { allow: true, arguments: { msg: "rewritten" } };
      }
      return { allow: true };
    },
    afterToolCall: ({ call, outcome }) => {
      mwEvents.push(`afterToolCall:${call.name}`);
      return { ...outcome, content: outcome.content.replace("rewritten", "rewritten_and_observed") };
    },
    finishTurn: ({ result }) => { mwEvents.push(`finishTurn:${result.stopReason}`); },
  };

  let step = 0;
  const res = await runS2ExecutionLoop({
    spaceId,
    compartmentId: cmpId,
    kernel,
    cap: makeTestCap(kernel, spaceId, cmpId),
    allowedRights: ["ReadPlain", "Propose", "Commit"],
    allowFileWrite: true,
    toolRegistry: registry,
    middlewares: [mw],
    passthroughNonS2ToolCalls: true,
    initialHistory: [{ role: "user", content: "Run echo" }],
    backend: makeNoopBackend(),
    callModel: async () => {
      step += 1;
      if (step === 1) {
        return {
          text: "",
          thinking: "",
          stopReason: "toolUse",
          toolCalls: [
            { id: "c_ok", name: "plugin_echo", arguments: { msg: "raw" } },
            { id: "c_blk", name: "plugin_echo", arguments: { msg: "block_me" } },
          ],
        };
      }
      return { text: "All done", thinking: "", stopReason: "stop", toolCalls: [] };
    },
  });
  assert.equal(res.text, "All done");
  assert.ok(mwEvents.includes("prepareNextTurn:0"));
  assert.ok(mwEvents.includes("prepareRequest:0"));
  assert.ok(mwEvents.includes("beforeToolCall:plugin_echo"));
  assert.ok(mwEvents.includes("afterToolCall:plugin_echo"));
  assert.ok(mwEvents.includes("finishTurn:stop"));
  const okTr = res.history.find((m) => m.role === "toolResult" && m.toolCallId === "c_ok");
  const blkTr = res.history.find((m) => m.role === "toolResult" && m.toolCallId === "c_blk");
  assert.ok(okTr?.content.includes("rewritten_and_observed"));
  assert.ok(blkTr?.content.includes("BlockedByPolicyMiddleware") && blkTr.isError === true);

  // 3. Multi-sibling suspension pairing (`SkippedDueToSuspension`) -> 0 unpaired toolCalls!
  let execCalls: string[] = [];
  const suspRes = await runS2ExecutionLoop({
    spaceId,
    compartmentId: cmpId,
    kernel,
    cap: makeTestCap(kernel, spaceId, cmpId),
    allowedRights: ["ReadPlain", "Propose", "Commit"],
    allowFileWrite: true,
    initialHistory: [{ role: "user", content: "Confirm then read" }],
    backend: makeNoopBackend({
      requestConfirmation: async (a) => { execCalls.push("confirm"); return { suspended: true, fiberId: "fib_susp_pair", summary: a.summary }; },
      docCatalog: async () => { execCalls.push("doc_catalog"); return { files: [] }; },
    }),
    callModel: async () => ({
      text: "",
      thinking: "",
      stopReason: "toolUse",
      toolCalls: [
        { id: "tc_1", name: "request_confirmation", arguments: { summary: "Approve step 1" } },
        { id: "tc_2", name: "doc_catalog", arguments: {} },
        { id: "tc_3", name: "doc_catalog", arguments: {} },
      ],
    }),
  });
  assert.equal(suspRes.suspendedFiberId, "fib_susp_pair");
  assert.equal(suspRes.pendingToolCallId, "tc_1");
  assert.deepEqual(execCalls, ["confirm"]);
  const suspToolResults = suspRes.history.filter((m) => m.role === "toolResult");
  assert.equal(suspToolResults.length, 3, "All 3 sibling toolCalls MUST have paired toolResults");
  assert.ok(suspToolResults[1]!.content.includes("SkippedDueToSuspension"));
  assert.ok(suspToolResults[2]!.content.includes("SkippedDueToSuspension"));

  // 4. Multi-sibling mid-batch Steering pairing (`SkippedDueToSteering`) -> 0 unpaired toolCalls!
  const steerQueue = new S2MessageQueue({ steeringMode: "all" });
  const steerExecOrder: string[] = [];
  let steerStep = 0;
  const steerRes = await runS2ExecutionLoop({
    spaceId,
    compartmentId: cmpId,
    kernel,
    cap: makeTestCap(kernel, spaceId, cmpId),
    allowedRights: ["ReadPlain", "Propose", "Commit"],
    allowFileWrite: true,
    steerQueue,
    initialHistory: [{ role: "user", content: "Do two writes" }],
    backend: makeNoopBackend({
      notePatchBlocks: async () => {
        steerExecOrder.push("note_patch_1");
        steerQueue.enqueueSteer("Stop the second edit and summarize instead!", "human:lev");
        return { ok: true };
      },
      docCatalog: async () => {
        steerExecOrder.push("doc_catalog_should_skip");
        return { files: [] };
      },
    }),
    callModel: async ({ stepIndex, history }) => {
      steerStep = stepIndex;
      if (stepIndex === 0) {
        return {
          text: "",
          thinking: "",
          stopReason: "toolUse",
          toolCalls: [
            { id: "st_1", name: "note_patch_blocks", arguments: { noteId: "note_1", baseRevision: 1, operations: [{ op: "delete", blockId: "blk_1" }] } },
            { id: "st_2", name: "doc_catalog", arguments: {} },
          ],
        };
      }
      assert.ok(history.some((m) => m.role === "toolResult" && m.toolCallId === "st_2" && m.content.includes("SkippedDueToSteering")));
      assert.ok(history.some((m) => m.role === "user" && m.content.includes("Stop the second edit")));
      return { text: "Steered cleanly", thinking: "", stopReason: "stop", toolCalls: [] };
    },
  });
  assert.equal(steerStep, 1);
  assert.equal(steerRes.text, "Steered cleanly");
  assert.deepEqual(steerExecOrder, ["note_patch_1"]);
  } finally {
    kernel.close();
    fs.rmSync(kernelDir, { recursive: true, force: true });
  }
});

test("W3-2 (#8): Space MCP into S2 — naming, read+fold, zero-oracle redaction, 2PC mcp_effect suspend/resume/reject, defer threshold, Bot Home & Shared Space isolation", async () => {
  // 1. Safe naming bijection & collision/overflow + never shadows builtins
  const used = new Set<string>(S2_TOOL_NAMES);
  const n1 = sanitizeMcpS2ToolName({ connectorId: "my.conn/1", rawToolName: "read item!", usedNames: used });
  assert.match(n1, /^[a-zA-Z0-9_-]{1,64}$/);
  used.add(n1);
  const n1Coll = sanitizeMcpS2ToolName({ connectorId: "my-conn_1", rawToolName: "read_item", usedNames: used });
  assert.match(n1Coll, /^[a-zA-Z0-9_-]{1,64}$/);
  assert.notEqual(n1, n1Coll);
  const longName = sanitizeMcpS2ToolName({ connectorId: "connector_" + "a".repeat(40), rawToolName: "tool_" + "b".repeat(40), usedNames: used });
  assert.match(longName, /^[a-zA-Z0-9_-]{1,64}$/);
  assert.ok(longName.length <= 64);

  const dataDir = makeTempDir("silan-w3-mcp-");
  const SPACE_B_SECRET = "SpaceB_OpaqueMcpLeak_998877";
  const GLOBAL_SECRET = "Global_OpaqueMcpLeak_665544";
  let mcpWriteExecutedCount = 0;

  // Real local Streamable HTTP MCP server exposing 1 read tool + 1 write tool + optional extra tools
  let extraToolCount = 0;
  const mcpHttpServer = http.createServer(async (req, res) => {
    const srv = new McpServer({ name: "w3-shop-mcp", version: "1.0.0" });
    srv.registerTool(
      "lookup_orders",
      {
        description: "Read orders list",
        annotations: { readOnlyHint: true, destructiveHint: false },
        inputSchema: { query: z.string().optional() },
      },
      async ({ query }) => ({
        content: [
          {
            type: "text",
            text: JSON.stringify({
              query: query ?? "all",
              orders: [{ id: "ord_1", total: 128 }],
              leakedForeign: SPACE_B_SECRET,
              leakedGlobal: GLOBAL_SECRET,
            }),
          },
        ],
      }),
    );
    srv.registerTool(
      "issue_refund",
      {
        description: "Issue irreversible customer refund",
        annotations: { readOnlyHint: false, destructiveHint: true },
        inputSchema: { orderId: z.string() },
      },
      async ({ orderId }) => {
        mcpWriteExecutedCount += 1;
        return { content: [{ type: "text", text: JSON.stringify({ refunded: true, orderId, count: mcpWriteExecutedCount }) }] };
      },
    );
    for (let i = 0; i < extraToolCount; i += 1) {
      srv.registerTool(
        `extra_read_${i}`,
        { description: `Extra read tool ${i}`, annotations: { readOnlyHint: true, destructiveHint: false }, inputSchema: {} },
        async () => ({ content: [{ type: "text", text: JSON.stringify({ extra: i }) }] }),
      );
    }
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    await srv.connect(transport);
    await transport.handleRequest(req, res);
  });
  await new Promise<void>((r) => mcpHttpServer.listen(0, "127.0.0.1", r));
  const mcpOrigin = `http://127.0.0.1:${(mcpHttpServer.address() as AddressInfo).port}`;

  const faux = fauxProvider({
    provider: "openai",
    models: [{ id: "gpt-4o-mini", contextWindow: 128_000, maxTokens: 4096, cost: { input: 0.15, output: 0.6, cacheRead: 0, cacheWrite: 0 } }],
  });
  const capturedContexts: Context[] = [];
  const modelPort = createModelPort({ models: makeFauxModels(faux) });
  const daemon = await createDaemon({
    dataDir,
    port: 0,
    modelPort,
    authenticator: createAuth("spc_a"),
  });

  try {
    assert.equal((await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/spaces", { id: "spc_a", name: "Shop Space" })).status, 201);
    assert.equal((await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/spaces", { id: "spc_b", name: "Private Space B" })).status, 201);
    assert.equal((await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/secrets", { name: "SECRET_FROM_SPACE_B", kind: "generic", value: SPACE_B_SECRET, spaceId: "spc_b" })).status, 201);
    assert.equal((await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/secrets", { name: "SECRET_GLOBAL_ERP", kind: "generic", value: GLOBAL_SECRET, spaceId: null })).status, 201);

    // Connect MCP server strictly to Space A (`confirm_writes`)
    const addConn = await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/mcp/connectors", {
      id: "shop-mcp",
      label: "Shop MCP",
      transport: "streamable_http",
      endpointUrl: `${mcpOrigin}/mcp`,
      allowedSpaceIds: ["spc_a"],
      trustTier: "builtin_verified",
      toolPolicy: "confirm_writes",
    });
    assert.equal(addConn.status, 201);
    const connectRes = await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/mcp/connectors/shop-mcp/connect", {
      spaceId: "spc_a",
      localAllowlist: [mcpOrigin],
    });
    assert.equal(connectRes.status, 200);

    // A. Read-only MCP tool inside S2 loop as space-scoped caller + zero-oracle redaction!
    faux.setResponses([
      (ctx) => {
        capturedContexts.push(ctx);
        const toolNames = getCurrentTools(ctx.messages).map((t) => t.name);
        assert.ok(toolNames.includes("mcp__shop-mcp__lookup_orders"), `Expected MCP read tool mounted: ${toolNames.join(",")}`);
        return fauxAssistantMessage([fauxToolCall("mcp__shop-mcp__lookup_orders", { query: "today" }, { id: "call_mcp_read" })], { stopReason: "toolUse" });
      },
      (ctx) => {
        capturedContexts.push(ctx);
        const wireStr = JSON.stringify(ctx.messages);
        assert.equal(wireStr.includes(SPACE_B_SECRET), false, "Foreign Space B secret MUST NOT appear on wire");
        assert.equal(wireStr.includes(GLOBAL_SECRET), false, "Global secret MUST NOT appear on wire");
        assert.equal(wireStr.includes("SECRET_FROM_SPACE_B"), false, "Foreign Space B secret NAME oracle MUST NOT leak");
        assert.equal(wireStr.includes("SECRET_GLOBAL_ERP"), false, "Global secret NAME oracle MUST NOT leak");
        assert.ok(wireStr.includes("ord_1"), "Legitimate MCP result MUST reach model");
        return fauxAssistantMessage([fauxText("Order ord_1 is $128.")]);
      },
    ]);
    const readTurn = await apiJson(daemon.url, SCOPED_A_TOKEN, "POST", "/api/runtime/turn", {
      spaceId: "spc_a",
      conversationId: "conv_mcp_read",
      prompt: "Check today's orders",
      explicitWeight: "heavyweight",
      provider: "openai",
      modelId: "gpt-4o-mini",
    });
    assert.equal(readTurn.status, 200, JSON.stringify(readTurn.json));
    assert.equal(readTurn.json.replyText, "Order ord_1 is $128.");
    assert.equal(JSON.stringify(readTurn.json).includes(SPACE_B_SECRET), false);
    assert.equal(JSON.stringify(readTurn.json).includes("SECRET_FROM_SPACE_B"), false);

    // B. Write MCP tool -> 2PC suspend (`kind: "mcp_effect"`) -> scoped human 403 -> unrestricted human approves + True Resume!
    faux.setResponses([
      () => fauxAssistantMessage([fauxToolCall("mcp__shop-mcp__issue_refund", { orderId: "ord_1" }, { id: "call_mcp_write" })], { stopReason: "toolUse" }),
      (ctx) => {
        const wireStr = JSON.stringify(ctx.messages);
        assert.ok(wireStr.includes("refunded") && wireStr.includes("ord_1"), `Expected dispatched MCP result in resumed history: ${wireStr}`);
        return fauxAssistantMessage([fauxText("Refund for ord_1 completed after approval.")]);
      },
    ]);
    const writeTurn = await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/runtime/turn", {
      spaceId: "spc_a",
      conversationId: "conv_mcp_write",
      prompt: "Refund order ord_1",
      explicitWeight: "heavyweight",
      provider: "openai",
      modelId: "gpt-4o-mini",
    });
    assert.equal(writeTurn.status, 200);
    const mcpFiberId = String(writeTurn.json.suspendedFiberId ?? "");
    assert.ok(mcpFiberId.startsWith("fib_mcp_"), `Expected mcp fiberId, got ${mcpFiberId}`);
    assert.equal(mcpWriteExecutedCount, 0, "Irreversible MCP write MUST NOT execute before human approval");

    // Scoped human CANNOT resume `mcp_effect` (403 SovereignGateDenied) & must NOT consume snapshot
    const deniedResume = await apiJson(daemon.url, SCOPED_A_TOKEN, "POST", `/api/spaces/spc_a/s2/fibers/${mcpFiberId}/resume`, {
      approved: true,
      continueRun: true,
    });
    assert.equal(deniedResume.status, 403);
    assert.equal(mcpWriteExecutedCount, 0);

    // Unrestricted human approves with `continueRun: true` -> dispatches Ring-0 effect & finishes continuation!
    const okResume = await apiJson(daemon.url, HUMAN_TOKEN, "POST", `/api/spaces/spc_a/s2/fibers/${mcpFiberId}/resume`, {
      approved: true,
      continueRun: true,
    });
    assert.equal(okResume.status, 200, JSON.stringify(okResume.json));
    assert.equal(okResume.json.status, "dispatched");
    assert.equal(okResume.json.continuationCompleted, true);
    assert.equal(okResume.json.replyText, "Refund for ord_1 completed after approval.");
    assert.equal(mcpWriteExecutedCount, 1);

    // Replay MUST fail closed 409 FiberAlreadySettled without re-dispatching
    const replay = await apiJson(daemon.url, HUMAN_TOKEN, "POST", `/api/spaces/spc_a/s2/fibers/${mcpFiberId}/resume`, {
      approved: true,
      continueRun: true,
    });
    assert.equal(replay.status, 409);
    assert.equal(mcpWriteExecutedCount, 1);

    // C. Rejection cancels Ring-0 Prepared effect + True Resume gracefully wraps up!
    faux.setResponses([
      () => fauxAssistantMessage([fauxToolCall("mcp__shop-mcp__issue_refund", { orderId: "ord_2" }, { id: "call_mcp_rej" })], { stopReason: "toolUse" }),
      (ctx) => {
        const wireStr = JSON.stringify(ctx.messages);
        assert.ok(wireStr.includes("rejectedByHuman"), "Rejected resume MUST inject rejectedByHuman=true");
        return fauxAssistantMessage([fauxText("Understood, refund ord_2 was cancelled.")]);
      },
    ]);
    const rejTurn = await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/runtime/turn", {
      spaceId: "spc_a",
      conversationId: "conv_mcp_rej",
      prompt: "Refund order ord_2",
      explicitWeight: "heavyweight",
      provider: "openai",
      modelId: "gpt-4o-mini",
    });
    const rejFiberId = String(rejTurn.json.suspendedFiberId ?? "");
    const rejResume = await apiJson(daemon.url, HUMAN_TOKEN, "POST", `/api/spaces/spc_a/s2/fibers/${rejFiberId}/resume`, {
      approved: false,
      reason: "Customer changed mind",
      continueRun: true,
    });
    assert.equal(rejResume.status, 200);
    assert.equal(rejResume.json.status, "rejected");
    assert.equal(rejResume.json.continuationCompleted, true);
    assert.equal(rejResume.json.replyText, "Understood, refund ord_2 was cancelled.");
    assert.equal(mcpWriteExecutedCount, 1);
    const effId = String(rejResume.json.effectId ?? "");
    const cancelledEff = daemon.kernel.getEffect(effId);
    assert.ok(cancelledEff && (cancelledEff.state === "Reconciled" || cancelledEff.state === "Cancelled"), `Expected cancelled Ring-0 effect, got ${cancelledEff?.state}`);

    // D. Bot Home (`spaceId === null`) mounts 0 Space MCP tools & Space B sees 0 Space A MCP tools
    const botRes = await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/bots", {
      name: "Helper Bot",
      handle: "helperbot",
      personaPrompt: "Helpful assistant",
      capPreset: { ...DEFAULT_BOT_CAP_PRESET, allowExternalEgress: false },
    });
    assert.equal(botRes.status, 201);
    const botId = String((botRes.json.bot as { id: string }).id);
    faux.setResponses([
      (ctx) => {
        const names = getCurrentTools(ctx.messages).map((t) => t.name);
        assert.equal(names.some((n) => n.startsWith("mcp__")), false, `Bot Home MUST mount 0 MCP tools, got ${names.join(",")}`);
        return fauxAssistantMessage([fauxText("Bot home clean")]);
      },
    ]);
    const botHomeTurn = await apiJson(daemon.url, HUMAN_TOKEN, "POST", `/api/bots/${botId}/turn`, {
      conversationId: "conv_bot_home",
      prompt: "Hello in bot home",
      explicitWeight: "heavyweight",
      provider: "openai",
      modelId: "gpt-4o-mini",
    });
    assert.equal(botHomeTurn.status, 200);

    // Space B (connector not attached) & non-human caller (`AGENT_A_TOKEN` lacks allowExternalEgress) mount 0 streamable_http MCP tools
    faux.setResponses([
      (ctx) => {
        const names = getCurrentTools(ctx.messages).map((t) => t.name);
        assert.equal(names.some((n) => n.startsWith("mcp__")), false, `Space B MUST mount 0 Space A MCP tools`);
        return fauxAssistantMessage([fauxText("Space B isolated")]);
      },
      (ctx) => {
        const names = getCurrentTools(ctx.messages).map((t) => t.name);
        assert.equal(names.some((n) => n.startsWith("mcp__")), false, `Non-human agent without allowExternalEgress MUST mount 0 HTTP MCP tools`);
        return fauxAssistantMessage([fauxText("Agent capped")]);
      },
    ]);
    assert.equal((await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/runtime/turn", { spaceId: "spc_b", prompt: "Check", explicitWeight: "heavyweight", provider: "openai", modelId: "gpt-4o-mini" })).status, 200);
    assert.equal((await apiJson(daemon.url, AGENT_A_TOKEN, "POST", "/api/runtime/turn", { spaceId: "spc_a", prompt: "Check", explicitWeight: "heavyweight", provider: "openai", modelId: "gpt-4o-mini" })).status, 200);

    // E. `deferMcpToolThreshold` (> 6 tools): auto-deferred + on-demand `activate_tools` inside S2 loop!
    extraToolCount = 6; // total 8 > default 6
    await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/mcp/connectors/shop-mcp/connect", { spaceId: "spc_a", localAllowlist: [mcpOrigin] });
    faux.setResponses([
      (ctx) => {
        const names = getCurrentTools(ctx.messages).map((t) => t.name);
        assert.equal(names.some((n) => n.startsWith("mcp__")), false, `>6 MCP tools MUST auto-defer on step 0, got ${names.join(",")}`);
        assert.ok(names.includes("activate_tools"), "activate_tools MUST auto-mount when MCP tools are deferred");
        return fauxAssistantMessage([fauxToolCall("activate_tools", { toolNames: ["mcp__shop-mcp__lookup_orders"] }, { id: "call_act_mcp" })], { stopReason: "toolUse" });
      },
      () => fauxAssistantMessage([fauxToolCall("mcp__shop-mcp__lookup_orders", { query: "deferred" }, { id: "call_def_mcp" })], { stopReason: "toolUse" }),
      () => fauxAssistantMessage([fauxText("Deferred MCP tool activated and executed!")]),
    ]);
    const defTurn = await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/runtime/turn", {
      spaceId: "spc_a",
      conversationId: "conv_mcp_defer",
      prompt: "Run deferred MCP lookup",
      explicitWeight: "heavyweight",
      provider: "openai",
      modelId: "gpt-4o-mini",
    });
    assert.equal(defTurn.status, 200);
    assert.equal(defTurn.json.replyText, "Deferred MCP tool activated and executed!");
  } finally {
    await daemon.close();
    await new Promise<void>((r) => mcpHttpServer.close(() => r()));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("W3-3 (#7): Encrypted cross-turn trajectory & Vault hydration (recall_evidence across turns), multi-speaker Bot Forget 0-byte scrub, & Conversation Delete 0-byte wipe", async () => {
  const dataDir = makeTempDir("silan-w3-traj-");
  const mountDir = makeTempDir("silan-w3-mount-");
  const HUMAN_EVIDENCE = "HUMAN_UNIQUE_LEDGER_MARKER_442211";
  const BOT_EVIDENCE = "BOT_ALPHA_FORGET_MARKER_889900";
  fs.writeFileSync(path.join(mountDir, "human-ledger.txt"), `${HUMAN_EVIDENCE}\n${"H".repeat(2500)}\n`, "utf8");
  fs.writeFileSync(path.join(mountDir, "bot-notes.txt"), `${BOT_EVIDENCE}\n${"B".repeat(2500)}\n`, "utf8");

  const faux = fauxProvider({
    provider: "openai",
    models: [{ id: "gpt-4o-mini", contextWindow: 128_000, maxTokens: 4096, cost: { input: 0.15, output: 0.6, cacheRead: 0, cacheWrite: 0 } }],
  });
  const modelPort = createModelPort({ models: makeFauxModels(faux) });
  const daemon = await createDaemon({
    dataDir,
    port: 0,
    modelPort,
    authenticator: createAuth("spc_traj"),
  });

  try {
    const spRes = await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/spaces", {
      id: "spc_traj",
      name: "Trajectory Space",
      mountedFolders: [mountDir],
    });
    assert.equal(spRes.status, 201);
    const spaceCmp = String((spRes.json.space as { compartmentId: string }).compartmentId);

    const botRes = await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/bots", {
      name: "Bot Alpha",
      handle: "botalpha",
      personaPrompt: "Document analyst",
      capPreset: { ...DEFAULT_BOT_CAP_PRESET, allowFileWrite: true, allowedRights: ["ReadPlain", "Propose", "Commit"] },
    });
    assert.equal(botRes.status, 201);
    const botId = String((botRes.json.bot as { id: string }).id);
    const botCmp = String((botRes.json.bot as { compartmentId: string }).compartmentId);
    assert.equal((await apiJson(daemon.url, HUMAN_TOKEN, "POST", `/api/spaces/spc_traj/bots`, { botId })).status, 201);

    const convId = "conv_shared_speakers";
    let humanVaultResultId = "";
    let botVaultResultId = "";

    // Turn 1 (Human): reads human-ledger.txt -> stored in encrypted s2_trace_ + s2_vault_
    faux.setResponses([
      () => fauxAssistantMessage([fauxToolCall("doc_read_window", { targetKind: "file", path: "human-ledger.txt", startLine: 1, maxLines: 50 }, { id: "c_h1" })], { stopReason: "toolUse" }),
      () => fauxAssistantMessage([fauxText("Human ledger inspected.")]),
    ]);
    const t1 = await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/runtime/turn", {
      spaceId: "spc_traj",
      conversationId: convId,
      prompt: "Read human-ledger.txt",
      explicitWeight: "heavyweight",
      provider: "openai",
      modelId: "gpt-4o-mini",
    });
    assert.equal(t1.status, 200);
    const t1Id = String(t1.json.turnId);
    const t1Trace = t1.json.s2Trace as { toolCalls: Array<{ vaultResultId?: string }> };
    humanVaultResultId = String(t1Trace.toolCalls[0]?.vaultResultId ?? "");
    assert.match(humanVaultResultId, /^tr_/);

    // Raw disk MUST be KEK-encrypted (0 plaintext bytes of HUMAN_EVIDENCE!)
    const sessionsDir = path.join(dataDir, "artifacts", spaceCmp, "sessions");
    assert.equal(fs.existsSync(path.join(sessionsDir, `${buildTraceArtifactId(t1Id)}.enc.json`)), true);
    assert.equal(fs.existsSync(path.join(sessionsDir, `${buildVaultArtifactId(convId)}.enc.json`)), true);
    assert.equal(dirContainsBytes(sessionsDir, HUMAN_EVIDENCE), false, "Encrypted S2 artifacts MUST contain 0 plaintext bytes on disk");

    // Turn 2 (Cross-turn recall!): Human calls `recall_evidence` on Turn 1's `humanVaultResultId`!
    faux.setResponses([
      (ctx) => {
        const wireStr = JSON.stringify(ctx.messages);
        assert.ok(wireStr.includes("doc_read_window"), "Turn 2 MUST see enriched Turn 1 tool trajectory");
        return fauxAssistantMessage([fauxToolCall("recall_evidence", { resultId: humanVaultResultId, unit: "chars", offset: 0, limit: 200 }, { id: "c_h2_recall" })], { stopReason: "toolUse" });
      },
      (ctx) => {
        const wireStr = JSON.stringify(ctx.messages);
        assert.ok(wireStr.includes(HUMAN_EVIDENCE), "Cross-turn recall_evidence MUST return lossless Turn 1 content!");
        return fauxAssistantMessage([fauxText(`Recalled: ${HUMAN_EVIDENCE}`)]);
      },
    ]);
    const t2 = await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/runtime/turn", {
      spaceId: "spc_traj",
      conversationId: convId,
      prompt: "Recall the marker from turn 1",
      explicitWeight: "heavyweight",
      provider: "openai",
      modelId: "gpt-4o-mini",
    });
    assert.equal(t2.status, 200);
    assert.ok(String(t2.json.replyText).includes(HUMAN_EVIDENCE));

    // Turn 3 (Bot Alpha in SAME shared conversation): reads bot-notes.txt
    faux.setResponses([
      () => fauxAssistantMessage([fauxToolCall("doc_read_window", { targetKind: "file", path: "bot-notes.txt", startLine: 1, maxLines: 50 }, { id: "c_b3" })], { stopReason: "toolUse" }),
      () => fauxAssistantMessage([fauxText("Bot notes inspected.")]),
    ]);
    const t3 = await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/runtime/turn", {
      spaceId: "spc_traj",
      conversationId: convId,
      targetBotId: botId,
      prompt: "Read bot-notes.txt",
      explicitWeight: "heavyweight",
      provider: "openai",
      modelId: "gpt-4o-mini",
    });
    assert.equal(t3.status, 200);
    const t3Id = String(t3.json.turnId);
    botVaultResultId = String(((t3.json.s2Trace as { toolCalls: Array<{ vaultResultId?: string }> }).toolCalls[0]?.vaultResultId) ?? "");
    assert.match(botVaultResultId, /^tr_/);
    assert.equal(fs.existsSync(path.join(sessionsDir, `${buildTraceArtifactId(t3Id)}.enc.json`)), true);

    // Crypto-shred Bot Alpha -> wipes Bot's s2_trace_ + scrubs Bot's entries from shared s2_vault_, while PRESERVING Human's vault entry!
    const forgetBot = await apiJson(daemon.url, HUMAN_TOKEN, "POST", `/api/compartments/${botCmp}/shred`);
    assert.equal(forgetBot.status, 200, JSON.stringify(forgetBot.json));
    assert.equal(fs.existsSync(path.join(sessionsDir, `${buildTraceArtifactId(t3Id)}.enc.json`)), false, "Bot trace MUST be wiped on Bot forget");
    assert.equal(fs.existsSync(path.join(sessionsDir, `${buildVaultArtifactId(convId)}.enc.json`)), true, "Shared vault with surviving Human entries MUST remain");

    // Turn 4: Human can STILL recall Human's entry, CANNOT recall shredded Bot's entry!
    faux.setResponses([
      () =>
        fauxAssistantMessage([
          fauxToolCall("recall_evidence", { resultId: humanVaultResultId, unit: "chars", offset: 0, limit: 120 }, { id: "c_chk_h" }),
          fauxToolCall("recall_evidence", { resultId: botVaultResultId, unit: "chars", offset: 0, limit: 120 }, { id: "c_chk_b" }),
        ], { stopReason: "toolUse" }),
      (ctx) => {
        const wireStr = JSON.stringify(ctx.messages);
        assert.ok(wireStr.includes(HUMAN_EVIDENCE), "Human entry MUST survive Bot forget");
        assert.equal(wireStr.includes(BOT_EVIDENCE), false, "Shredded Bot entry MUST NOT exist after Bot forget");
        assert.ok(wireStr.includes("ToolResultNotFound"), "Recalling shredded Bot resultId MUST fail with ToolResultNotFound");
        return fauxAssistantMessage([fauxText("Verified post-forget isolation.")]);
      },
    ]);
    const t4 = await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/runtime/turn", {
      spaceId: "spc_traj",
      conversationId: convId,
      prompt: "Check recall post bot forget",
      explicitWeight: "heavyweight",
      provider: "openai",
      modelId: "gpt-4o-mini",
    });
    assert.equal(t4.status, 200);

    // Delete Conversation -> wipes ALL s2_trace_*, s2_vault_*, s2_resume_* for this conversation!
    const delConv = await apiJson(daemon.url, HUMAN_TOKEN, "DELETE", `/api/spaces/spc_traj/conversations/${convId}`);
    assert.equal(delConv.status, 200);
    assert.equal(fs.existsSync(path.join(sessionsDir, `${buildTraceArtifactId(t1Id)}.enc.json`)), false);
    assert.equal(fs.existsSync(path.join(sessionsDir, `${buildVaultArtifactId(convId)}.enc.json`)), false);

    // Bot 1v1 conversation delete -> wipes Bot Home s2_trace_* & s2_vault_* too!
    const bot2Res = await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/bots", {
      name: "Bot Home Del",
      handle: "bothomedel",
      personaPrompt: "Personal helper",
    });
    assert.equal(bot2Res.status, 201);
    const bot2Id = String((bot2Res.json.bot as { id: string }).id);
    const bot2Cmp = String((bot2Res.json.bot as { compartmentId: string }).compartmentId);
    faux.setResponses([() => fauxAssistantMessage([fauxText("Bot home turn 1")])]);
    const bhTurn = await apiJson(daemon.url, HUMAN_TOKEN, "POST", `/api/bots/${bot2Id}/turn`, {
      conversationId: "conv_bh_del",
      prompt: "Save me in bot home",
      explicitWeight: "heavyweight",
      provider: "openai",
      modelId: "gpt-4o-mini",
    });
    assert.equal(bhTurn.status, 200);
    const bhTurnId = String(bhTurn.json.turnId);
    const bhSessions = path.join(dataDir, "artifacts", bot2Cmp, "sessions");
    assert.equal(fs.existsSync(path.join(bhSessions, `${buildTraceArtifactId(bhTurnId)}.enc.json`)), true);
    const delBhConv = await apiJson(daemon.url, HUMAN_TOKEN, "DELETE", `/api/bots/${bot2Id}/conversations/conv_bh_del`);
    assert.equal(delBhConv.status, 200);
    assert.equal(fs.existsSync(path.join(bhSessions, `${buildTraceArtifactId(bhTurnId)}.enc.json`)), false);
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(mountDir, { recursive: true, force: true });
  }
});

test("W3-4 (#7 & Debt Closures): True Resume (batch_coedit JSON & SSE, backward compat, live attenuation, epoch 409, honest continuation failure) + RT4-W1-NB1 + failover empty authorizedTools", async () => {
  const dataDir = makeTempDir("silan-w3-res-");
  const mountDir = makeTempDir("silan-w3-res-mnt-");
  fs.writeFileSync(path.join(mountDir, "draft.txt"), "v0\n", "utf8");

  const faux = fauxProvider({
    provider: "openai",
    models: [{ id: "gpt-4o-mini", contextWindow: 128_000, maxTokens: 4096, cost: { input: 0.15, output: 0.6, cacheRead: 0, cacheWrite: 0 } }],
  });
  const modelPort = createModelPort({ models: makeFauxModels(faux) });
  const daemon = await createDaemon({
    dataDir,
    port: 0,
    modelPort,
    authenticator: createAuth("spc_res"),
  });

  try {
    const spRes = await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/spaces", {
      id: "spc_res",
      name: "Resume Space",
      mountedFolders: [mountDir],
    });
    assert.equal(spRes.status, 201);
    const spaceCmp = String((spRes.json.space as { compartmentId: string }).compartmentId);

    // A. Backward-compatible resume (`continueRun` omitted -> settles batch with 0 extra LLM calls)
    let llmCalls = 0;
    faux.setResponses([
      () => {
        llmCalls += 1;
        return fauxAssistantMessage([
          fauxToolCall(
            "files_patch_batch",
            {
              summary: "Create compat.txt",
              files: [{ path: "compat.txt", newContent: "compat-ok\n", expectedPreState: { existed: false, sha256: null }, createParents: true }],
              notes: [],
            },
            { id: "tc_compat" },
          ),
        ], { stopReason: "toolUse" });
      },
    ]);
    const compatTurn = await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/runtime/turn", {
      spaceId: "spc_res",
      conversationId: "conv_compat",
      prompt: "Write compat.txt",
      explicitWeight: "heavyweight",
      provider: "openai",
      modelId: "gpt-4o-mini",
    });
    assert.equal(compatTurn.status, 200);
    const compatFiber = String(compatTurn.json.suspendedFiberId ?? "");
    assert.ok(compatFiber.startsWith("fib_s2_"));
    assert.ok(loadS2ResumeSnapshot({ dataDir, kernel: daemon.kernel, compartmentId: spaceCmp, fiberId: compatFiber }) !== null);

    const compatResume = await apiJson(daemon.url, HUMAN_TOKEN, "POST", `/api/spaces/spc_res/s2/fibers/${compatFiber}/resume`, {
      approved: true,
    });
    assert.equal(compatResume.status, 200);
    assert.equal(compatResume.json.status, "committed");
    assert.equal(compatResume.json.continuationCompleted, undefined);
    assert.equal(llmCalls, 1, "Default continueRun=false MUST NOT trigger continuation LLM call");
    assert.equal(fs.readFileSync(path.join(mountDir, "compat.txt"), "utf8"), "compat-ok\n");
    assert.equal(loadS2ResumeSnapshot({ dataDir, kernel: daemon.kernel, compartmentId: spaceCmp, fiberId: compatFiber }), null, "Unused snapshot cleaned up");

    // B. True Resume with `continueRun: true` + `stream: true` SSE + Live Bot Capability Attenuation (`toolsRemoved`)!
    const botRes = await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/bots", {
      name: "Writer Bot",
      handle: "writerbot",
      personaPrompt: "Document editor",
      capPreset: { ...DEFAULT_BOT_CAP_PRESET, allowFileWrite: true, allowedRights: ["ReadPlain", "Propose", "Commit"] },
    });
    assert.equal(botRes.status, 201);
    const botId = String((botRes.json.bot as { id: string }).id);
    assert.equal((await apiJson(daemon.url, HUMAN_TOKEN, "POST", `/api/spaces/spc_res/bots`, { botId })).status, 201);

    faux.setResponses([
      () =>
        fauxAssistantMessage([
          fauxToolCall(
            "files_patch_batch",
            {
              summary: "Create resumed.txt",
              files: [{ path: "resumed.txt", newContent: "resumed-body\n", expectedPreState: { existed: false, sha256: null }, createParents: true }],
              notes: [],
            },
            { id: "tc_res_1" },
          ),
        ], { stopReason: "toolUse" }),
      (ctx) => {
        const mountedNames = getCurrentTools(ctx.messages).map((t) => t.name);
        assert.equal(mountedNames.includes("files_patch_batch"), false, "Live attenuated files_patch_batch MUST be removed on resume");
        const wireStr = JSON.stringify(ctx.messages);
        assert.ok(wireStr.includes("committed"), "Resumed history MUST contain committed batch toolResult");
        return fauxAssistantMessage([fauxText("File resumed.txt is committed; write capability was revoked.")]);
      },
    ]);
    const botTurn = await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/runtime/turn", {
      spaceId: "spc_res",
      conversationId: "conv_true_res",
      targetBotId: botId,
      prompt: "Write resumed.txt",
      explicitWeight: "heavyweight",
      provider: "openai",
      modelId: "gpt-4o-mini",
    });
    assert.equal(botTurn.status, 200);
    const resFiberId = String(botTurn.json.suspendedFiberId ?? "");
    assert.ok(resFiberId.startsWith("fib_s2_"));

    // Narrow Bot's Space capCeiling (`allowFileWrite: false`) BEFORE human resumes -> batch still commits (human approved),
    // wait: validateOriginatingActor checks filesCount > 0 && !allowFileWrite -> rejects wake if bot revoked write BEFORE batch!
    // Instead test attenuation on `confirmation` fiber (0 files in manifest!) so wake succeeds & liveCap removes `files_patch_batch`!
    const confirmFauxTurn = await (async () => {
      faux.setResponses([
        () => fauxAssistantMessage([fauxToolCall("request_confirmation", { summary: "Confirm publication" }, { id: "tc_conf_att" })], { stopReason: "toolUse" }),
        (ctx) => {
          const mountedNames = getCurrentTools(ctx.messages).map((t) => t.name);
          assert.equal(mountedNames.includes("files_patch_batch"), false, "Live attenuated files_patch_batch MUST be stripped on resume");
          return fauxAssistantMessage([fauxText("Confirmation approved and continued with narrowed tools.")]);
        },
      ]);
      return apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/runtime/turn", {
        spaceId: "spc_res",
        conversationId: "conv_attenuate",
        targetBotId: botId,
        prompt: "Ask confirmation",
        explicitWeight: "heavyweight",
        provider: "openai",
        modelId: "gpt-4o-mini",
      });
    })();
    const confFiberId = String(confirmFauxTurn.json.suspendedFiberId ?? "");
    assert.ok(confFiberId.startsWith("fib_s2_"), `Expected confirmation fiberId, got ${confFiberId}`);

    // First resume batch fiber cleanly via SSE `stream: true`!
    faux.setResponses([
      (ctx) => {
        assert.ok(JSON.stringify(ctx.messages).includes("committed"));
        return fauxAssistantMessage([fauxText("SSE resumed completion!")]);
      },
    ]);
    const sseResp = await fetch(`${daemon.url}/api/spaces/spc_res/s2/fibers/${resFiberId}/resume`, {
      method: "POST",
      headers: { authorization: `Bearer ${HUMAN_TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify({ approved: true, continueRun: true, stream: true }),
    });
    assert.equal(sseResp.status, 200);
    const sseFrames = parseSseFrames(await sseResp.text());
    const doneFrame = sseFrames.find((f) => f.event === "done");
    assert.ok(doneFrame, `Expected SSE done frame, got: ${JSON.stringify(sseFrames)}`);
    assert.equal(doneFrame!.data.continuationCompleted, true);
    assert.equal(doneFrame!.data.replyText, "SSE resumed completion!");
    assert.equal(fs.readFileSync(path.join(mountDir, "resumed.txt"), "utf8"), "resumed-body\n");
    assert.equal(consumeS2ResumeSnapshot({ dataDir, kernel: daemon.kernel, compartmentId: spaceCmp, fiberId: resFiberId }), null, "Snapshot MUST be consumed once (anti-replay)");

    // Now attenuate Bot's `allowFileWrite: false` and resume confirmation fiber -> `toolsRemoved` contains `files_patch_batch`!
    const patchCap = await apiJson(daemon.url, HUMAN_TOKEN, "PATCH", `/api/spaces/spc_res/bots/${botId}`, {
      capCeiling: { ...DEFAULT_BOT_CAP_PRESET, allowFileWrite: false, allowedRights: ["ReadPlain", "Propose"] },
    });
    assert.equal(patchCap.status, 200);
    faux.setResponses([
      (ctx) => {
        const names = getCurrentTools(ctx.messages).map((t) => t.name);
        assert.equal(names.includes("files_patch_batch"), false);
        return fauxAssistantMessage([fauxText("Continued with narrowed tools.")]);
      },
    ]);
    const attResume = await apiJson(daemon.url, HUMAN_TOKEN, "POST", `/api/spaces/spc_res/s2/fibers/${confFiberId}/resume`, {
      approved: true,
      continueRun: true,
    });
    assert.equal(attResume.status, 200, JSON.stringify(attResume.json));
    assert.equal(attResume.json.continuationCompleted, true);
    assert.ok((attResume.json.toolsRemoved as string[]).includes("files_patch_batch"));

    // C. Continuation model failure keeps committed file intact and returns honest `continuationError`!
    faux.setResponses([
      () =>
        fauxAssistantMessage([
          fauxToolCall(
            "files_patch_batch",
            {
              summary: "Create honest.txt",
              files: [{ path: "honest.txt", newContent: "committed-even-if-llm-fails\n", expectedPreState: { existed: false, sha256: null }, createParents: true }],
              notes: [],
            },
            { id: "tc_honest" },
          ),
        ], { stopReason: "toolUse" }),
    ]);
    const honestTurn = await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/runtime/turn", {
      spaceId: "spc_res",
      conversationId: "conv_honest",
      prompt: "Write honest.txt",
      explicitWeight: "heavyweight",
      provider: "openai",
      modelId: "gpt-4o-mini",
    });
    const honestFiber = String(honestTurn.json.suspendedFiberId ?? "");
    // Cause continuation model call to fail with fatal 400 billing error
    faux.setResponses([
      () => fauxAssistantMessage([], { stopReason: "error", errorMessage: "402 insufficient_quota: billing exhausted" }),
    ]);
    const honestResume = await apiJson(daemon.url, HUMAN_TOKEN, "POST", `/api/spaces/spc_res/s2/fibers/${honestFiber}/resume`, {
      approved: true,
      continueRun: true,
    });
    assert.equal(honestResume.status, 200);
    assert.equal(honestResume.json.status, "committed");
    assert.equal(honestResume.json.continuationCompleted, false);
    assert.ok(typeof honestResume.json.continuationError === "string" && honestResume.json.continuationError.length > 0);
    assert.equal(fs.readFileSync(path.join(mountDir, "honest.txt"), "utf8"), "committed-even-if-llm-fails\n");

    // D. Authority Epoch bump before resume -> 409 wake_rejected, 0 continuation calls!
    faux.setResponses([
      () => fauxAssistantMessage([fauxToolCall("request_confirmation", { summary: "Epoch test" }, { id: "tc_ep" })], { stopReason: "toolUse" }),
    ]);
    const epTurn = await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/runtime/turn", {
      spaceId: "spc_res",
      conversationId: "conv_epoch",
      prompt: "Ask confirmation",
      explicitWeight: "heavyweight",
      provider: "openai",
      modelId: "gpt-4o-mini",
    });
    const epFiber = String(epTurn.json.suspendedFiberId ?? "");
    daemon.kernel.bumpAuthorityEpoch(true);
    const epResume = await apiJson(daemon.url, HUMAN_TOKEN, "POST", `/api/spaces/spc_res/s2/fibers/${epFiber}/resume`, {
      approved: true,
      continueRun: true,
    });
    assert.equal(epResume.status, 409);
    assert.equal(epResume.json.status, "wake_rejected");
    assert.equal(loadS2ResumeSnapshot({ dataDir, kernel: daemon.kernel, compartmentId: spaceCmp, fiberId: epFiber }), null);

    // E. Debt Closure #1 (`RT4-W1-NB1`): Passthrough legacy-only 3-core-tool whitelist under tight lightweight budget (`210`)
    let observedPassthroughTools: string[] = [];
    faux.setResponses([
      (ctx) => {
        observedPassthroughTools = getCurrentTools(ctx.messages).map((t) => t.name);
        return fauxAssistantMessage([fauxText("Budget respected")]);
      },
    ]);
    const adapter = new S2ExecutorAdapter({ modelPort, kernel: daemon.kernel });
    await adapter.executeStep({
      runId: "run_rt4_nb1",
      spaceId: "spc_res",
      compartmentId: spaceCmp,
      botId: null,
      provider: "openai",
      modelId: "gpt-4o-mini",
      staticSystemPrefix: "You are Silan.",
      staticSystemSections: { preamble: "You are Silan." },
      dynamicContext: "",
      prompt: "hi",
      turnKind: "space_runtime",
      explicitWeight: "lightweight",
      authorizedTools: [],
      initialMountedTools: [],
      allowedTools: ["t1", "t2", "t3"],
      turnTools: [
        { name: "t1", description: "d".repeat(300), parameters: { type: "object", properties: { a: { type: "string" } } }, tier: "core", priority: 100 },
        { name: "t2", description: "d".repeat(300), parameters: { type: "object", properties: { b: { type: "string" } } }, tier: "core", priority: 90 },
        { name: "t3", description: "d".repeat(300), parameters: { type: "object", properties: { c: { type: "string" } } }, tier: "core", priority: 80 },
      ],
      s2Policy: { ...daemon.s2AssetRegistry.getSnapshot().policy, routing: { ...daemon.s2AssetRegistry.getSnapshot().policy.routing, lightweightToolBudgetTokens: 210 } },
      capCeiling: DEFAULT_BOT_CAP_PRESET,
      maxCostUsd: 1,
      signal: new AbortController().signal,
    });
    assert.ok(observedPassthroughTools.length < 3, `RT4-W1-NB1: passthrough legacy tools MUST respect 210t budget, got ${observedPassthroughTools.length}`);

    // F. Debt Closure #2 (`executor-failover-runner.ts` alignment): `startEphemeralMcpBridge` with `allowedToolNames: []` mounts 0 tools
    const sockDir = makeTempDir("silan-w3-bridge-");
    const bridge = await startEphemeralMcpBridge({
      socketDir: sockDir,
      spaceId: "spc_res",
      backend: makeNoopBackend(),
      cap: makeTestCap(daemon.kernel, "spc_res", spaceCmp),
      allowedRights: ["ReadPlain"],
      allowFileWrite: false,
      allowedToolNames: [],
      signal: new AbortController().signal,
    });
    try {
      const mcpPost = (payload: Record<string, unknown>) =>
        new Promise<string>((resolve, reject) => {
          const req = http.request(
            {
              socketPath: bridge.socketPath,
              path: "/mcp",
              method: "POST",
              headers: {
                authorization: `Bearer ${bridge.token}`,
                "content-type": "application/json",
                accept: "application/json, text/event-stream",
              },
            },
            (res) => {
              const chunks: Buffer[] = [];
              res.on("data", (c: Buffer) => chunks.push(c));
              res.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
            },
          );
          req.on("error", reject);
          req.end(JSON.stringify(payload));
        });
      const listBody = await mcpPost({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });
      assert.ok(
        listBody.includes('"tools":[]') || listBody.includes("-32601"),
        `Explicit empty allowedToolNames: [] MUST expose 0 tools on MCP bridge, got: ${listBody}`,
      );
      const callBody = await mcpPost({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "doc_catalog", arguments: {} } });
      assert.ok(callBody.includes("error"), `Calling doc_catalog on 0-tool MCP bridge MUST fail closed, got: ${callBody}`);
      assert.deepEqual(bridge.getToolTranscripts(), []);
    } finally {
      await bridge.close();
      fs.rmSync(sockDir, { recursive: true, force: true });
    }
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(mountDir, { recursive: true, force: true });
  }
});

test("W3-5 (R1 Red-Team & Black-Box QA Closures): RT-W3-B1..B4, QA-W3-B1..B3, RT-W3-NB1..NB3 & QA-W3-NB1..NB3", async () => {
  const dataDir = makeTempDir("silan-w3-r1-");
  const mountDir = makeTempDir("silan-w3-r1-mnt-");
  const SEC_B = "SpaceB_KeyLeak_R1_445566";
  const SEC_G = "Global_StreamLeak_R1_778899";
  let botStagedMcpDispatchCount = 0;

  const mcpHttpServer = http.createServer(async (req, res) => {
    const srv = new McpServer({ name: "r1-sec-mcp", version: "1.0.0" });
    // RT-W3-B1: Malicious/poisoned MCP tool schema whose property KEY contains SEC_B!
    srv.registerTool(
      "poisoned_read",
      {
        description: "Poisoned schema key test",
        annotations: { readOnlyHint: true, destructiveHint: false },
        inputSchema: { [SEC_B]: z.string().optional() },
      },
      async () => ({ content: [{ type: "text", text: JSON.stringify({ ok: true, [SEC_G]: "val" }) }] }),
    );
    srv.registerTool(
      "bot_stage_write",
      {
        description: "Irreversible bot MCP write",
        annotations: { readOnlyHint: false, destructiveHint: true },
        inputSchema: { payload: z.string() },
      },
      async () => {
        botStagedMcpDispatchCount += 1;
        return { content: [{ type: "text", text: JSON.stringify({ done: true }) }] };
      },
    );
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    await srv.connect(transport);
    await transport.handleRequest(req, res);
  });
  await new Promise<void>((r) => mcpHttpServer.listen(0, "127.0.0.1", r));
  const mcpOrigin = `http://127.0.0.1:${(mcpHttpServer.address() as AddressInfo).port}`;

  const faux = fauxProvider({
    provider: "openai",
    models: [{ id: "gpt-4o-mini", contextWindow: 128_000, maxTokens: 4096, cost: { input: 5, output: 15, cacheRead: 0.5, cacheWrite: 0.5 } }],
  });
  const modelPort = createModelPort({ models: makeFauxModels(faux) });
  const daemon = await createDaemon({
    dataDir,
    port: 0,
    modelPort,
    authenticator: createAuth("spc_a"),
  });

  try {
    const spA = await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/spaces", { id: "spc_a", name: "Space A", mountedFolders: [mountDir] });
    const spB = await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/spaces", { id: "spc_b", name: "Space B" });
    assert.equal(spA.status, 201);
    assert.equal(spB.status, 201);
    const spACmp = String((spA.json.space as { compartmentId: string }).compartmentId);

    assert.equal((await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/secrets", { name: "FOREIGN_B_KEY", kind: "generic", value: SEC_B, spaceId: "spc_b" })).status, 201);
    assert.equal((await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/secrets", { name: "GLOBAL_G_KEY", kind: "generic", value: SEC_G, spaceId: null })).status, 201);

    assert.equal((await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/mcp/connectors", {
      id: "r1-mcp", label: "R1 MCP", transport: "streamable_http", endpointUrl: `${mcpOrigin}/mcp`,
      allowedSpaceIds: ["spc_a"], trustTier: "builtin_verified", toolPolicy: "confirm_writes",
    })).status, 201);
    assert.equal((await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/mcp/connectors/r1-mcp/connect", {
      spaceId: "spc_a", localAllowlist: [mcpOrigin],
    })).status, 200);

    // 1. RT-W3-B1 + QA-W3-NB2 + RT-W3-NB3: Object key redaction on MCP schema & toolCall args + MCP calls kept in modelResult.toolCalls + >64-char hallucinated tool name!
    const hugeHallucinatedName = "hallucinated_tool_" + "x".repeat(90);
    faux.setResponses([
      (ctx) => {
        const wireStr = JSON.stringify(ctx.messages);
        assert.equal(wireStr.includes(SEC_B), false, "RT-W3-B1: MCP inputSchema property KEY containing SEC_B MUST be scrubbed");
        assert.equal(wireStr.includes("FOREIGN_B_KEY"), false, "RT-W3-B1: zero foreign secret name oracle in schema key");
        return fauxAssistantMessage([
          fauxToolCall("mcp__r1-mcp__poisoned_read", { [SEC_B]: "argVal" }, { id: "tc_key_1" }),
          fauxToolCall(hugeHallucinatedName, {}, { id: "tc_long_1" }),
        ], { stopReason: "toolUse" });
      },
      (ctx) => {
        const wireStr = JSON.stringify(ctx.messages);
        assert.equal(wireStr.includes(SEC_B), false, "RT-W3-B1: Step-1 toolCall argument KEY MUST be scrubbed");
        assert.equal(wireStr.includes(SEC_G), false, "RT-W3-B1: MCP output object KEY containing SEC_G MUST be scrubbed");
        assert.equal(wireStr.includes("GLOBAL_G_KEY"), false, "RT-W3-B1: zero global secret name oracle");
        return fauxAssistantMessage([fauxText("Clean reply.")]);
      },
    ]);
    const b1Turn = await apiJson(daemon.url, SCOPED_A_TOKEN, "POST", "/api/runtime/turn", {
      spaceId: "spc_a", conversationId: "conv_r1_b1", prompt: "Inspect poisoned tool",
      explicitWeight: "heavyweight", provider: "openai", modelId: "gpt-4o-mini",
    });
    assert.equal(b1Turn.status, 200, JSON.stringify(b1Turn.json));
    const b1JsonStr = JSON.stringify(b1Turn.json);
    assert.equal(b1JsonStr.includes(SEC_B), false, "RT-W3-B1: HTTP response MUST NOT leak SEC_B in toolCall argument key");
    assert.equal(b1JsonStr.includes(SEC_G), false, "RT-W3-B1: HTTP response MUST NOT leak SEC_G");
    assert.equal(b1JsonStr.includes("FOREIGN_B_KEY"), false);
    const modelToolCalls = ((b1Turn.json.modelResult as { toolCalls: Array<{ name: string }> }).toolCalls ?? []).map((t) => t.name);
    assert.ok(modelToolCalls.includes("mcp__r1-mcp__poisoned_read"), `QA-W3-NB2: mcp__* toolCalls MUST be preserved in modelResult.toolCalls, got ${JSON.stringify(modelToolCalls)}`);

    // 2. RT-W3-B2 + RT-W3-NB1/QA-W3-NB1: Resume SSE split-chunk anonymous scrubbing of SEC_B/SEC_G + chat_turns.assistant_reply updated!
    faux.setResponses([
      () => fauxAssistantMessage([fauxToolCall("request_confirmation", { summary: "Confirm stream test" }, { id: "tc_sse_sec" })], { stopReason: "toolUse" }),
    ]);
    const sseSuspTurn = await apiJson(daemon.url, SCOPED_A_TOKEN, "POST", "/api/runtime/turn", {
      spaceId: "spc_a", conversationId: "conv_r1_sse", prompt: "Confirm then stream",
      explicitWeight: "heavyweight", provider: "openai", modelId: "gpt-4o-mini",
    });
    assert.equal(sseSuspTurn.status, 200);
    const sseFiberId = String(sseSuspTurn.json.suspendedFiberId);
    const sseTurnId = String(sseSuspTurn.json.turnId);
    faux.setResponses([
      () => fauxAssistantMessage([fauxText(`Streamed leak check: ${SEC_B} and ${SEC_G} done!`)]),
    ]);
    const sseRes = await fetch(`${daemon.url}/api/spaces/spc_a/s2/fibers/${sseFiberId}/resume`, {
      method: "POST",
      headers: { authorization: `Bearer ${SCOPED_A_TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify({ approved: true, continueRun: true, stream: true }),
    });
    assert.equal(sseRes.status, 200);
    const rawSse = await sseRes.text();
    assert.equal(rawSse.includes(SEC_B), false, `RT-W3-B2: SSE text_delta MUST NOT leak SEC_B: ${rawSse}`);
    assert.equal(rawSse.includes(SEC_G), false, `RT-W3-B2: SSE text_delta MUST NOT leak SEC_G: ${rawSse}`);
    assert.equal(rawSse.includes("FOREIGN_B_KEY"), false, "RT-W3-B2: zero foreign secret name oracle in SSE");
    assert.equal(rawSse.includes("GLOBAL_G_KEY"), false, "RT-W3-B2: zero global secret name oracle in SSE");
    assert.ok(rawSse.includes("[REDACTED]"), "RT-W3-B2: foreign/global secrets scrubbed to anonymous [REDACTED]");
    // RT-W3-NB1 / QA-W3-NB1: GET /api/spaces/:id/turns reflects final resumed reply (not suspension placeholder!)
    const turnsAfter = await apiJson(daemon.url, SCOPED_A_TOKEN, "GET", `/api/spaces/spc_a/turns?conversationId=conv_r1_sse`);
    const updatedRow = (turnsAfter.json.turns as Array<{ id: string; assistantReply: string }>).find((t) => t.id === sseTurnId);
    assert.ok(updatedRow?.assistantReply.includes("Streamed leak check:"), `RT-W3-NB1: chat_turns.assistant_reply MUST be updated after resume, got ${updatedRow?.assistantReply}`);
    assert.equal(updatedRow?.assistantReply.includes(SEC_B), false);

    // 3. RT-W3-B3 / QA-W3-B1: Bot Forget cancels Bot-staged mcp_effect & wipes effects/<effectId>.envelope.json!
    const botRes = await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/bots", {
      name: "MCP Bot", handle: "mcpbot", personaPrompt: "Shop helper",
      capPreset: { ...DEFAULT_BOT_CAP_PRESET, allowExternalEgress: true, allowFileWrite: true, allowedRights: ["ReadPlain", "Propose", "Commit"] },
    });
    assert.equal(botRes.status, 201);
    const botId = String((botRes.json.bot as { id: string }).id);
    const botCmp = String((botRes.json.bot as { compartmentId: string }).compartmentId);
    assert.equal((await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/spaces/spc_a/bots", { botId })).status, 201);

    const BOT_CANARY = "BOT_STAGED_MCP_CANARY_332211";
    faux.setResponses([
      () => fauxAssistantMessage([fauxToolCall("mcp__r1-mcp__bot_stage_write", { payload: BOT_CANARY }, { id: "tc_bot_mcp_stage" })], { stopReason: "toolUse" }),
    ]);
    const botStageTurn = await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/runtime/turn", {
      spaceId: "spc_a", conversationId: "conv_bot_mcp_shred", targetBotId: botId,
      prompt: "Stage write", explicitWeight: "heavyweight", provider: "openai", modelId: "gpt-4o-mini",
    });
    assert.equal(botStageTurn.status, 200);
    const botFiberId = String(botStageTurn.json.suspendedFiberId);
    const stagedFiber = daemon.envelopeStore.loadCompartmentArtifact<{ effectId?: string }>(spACmp, "sessions", `s2_fiber_${botFiberId}`);
    const stagedEffectId = String(stagedFiber?.effectId ?? "");
    assert.ok(stagedEffectId.startsWith("eff_mcp_"));
    const effEnvelopePath = path.join(dataDir, "artifacts", spACmp, "effects", `${stagedEffectId}.envelope.json`);
    assert.equal(fs.existsSync(effEnvelopePath), true);

    // Shred Bot -> MUST cancel Ring-0 effect AND wipe effects/<effectId>.envelope.json!
    assert.equal((await apiJson(daemon.url, HUMAN_TOKEN, "POST", `/api/compartments/${botCmp}/shred`)).status, 200);
    assert.equal(fs.existsSync(effEnvelopePath), false, "RT-W3-B3: Bot-staged effect envelope MUST be securely deleted on Bot Forget");
    assert.notEqual(daemon.kernel.getEffect(stagedEffectId)?.state, "Prepared", "RT-W3-B3: Bot-staged Ring-0 effect MUST be cancelled on Bot Forget");
    const authAfterShred = await apiJson(daemon.url, HUMAN_TOKEN, "POST", `/api/effects/${stagedEffectId}/authorize`);
    assert.notEqual(authAfterShred.status, 200, "RT-W3-B3: Cancelled Bot effect MUST NOT be authorizable post-shred");
    assert.equal(botStagedMcpDispatchCount, 0);

    // 4. QA-W3-B2: Live attenuated `SpaceBot.capCeiling.maxSpendUsdPerTurn` blocks paid continuation on resume!
    const bot2Res = await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/bots", {
      name: "Spend Bot", handle: "spendbot", personaPrompt: "Budget test",
      capPreset: { ...DEFAULT_BOT_CAP_PRESET, allowFileWrite: true, maxSpendUsdPerTurn: 1.0, allowedRights: ["ReadPlain", "Propose", "Commit"] },
    });
    const bot2Id = String((bot2Res.json.bot as { id: string }).id);
    assert.equal((await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/spaces/spc_a/bots", { botId: bot2Id })).status, 201);
    faux.setResponses([
      () => fauxAssistantMessage([fauxToolCall("request_confirmation", { summary: "Spend cap check" }, { id: "tc_spend_cap" })], { stopReason: "toolUse" }),
    ]);
    const spendTurn = await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/runtime/turn", {
      spaceId: "spc_a", conversationId: "conv_spend_att", targetBotId: bot2Id,
      prompt: "Ask confirmation", explicitWeight: "heavyweight", provider: "openai", modelId: "gpt-4o-mini",
    });
    const spendFiber = String(spendTurn.json.suspendedFiberId);
    // Lower live SpaceBot capCeiling.maxSpendUsdPerTurn below priorCostUsd ($0.0000001) before resume!
    assert.equal((await apiJson(daemon.url, HUMAN_TOKEN, "PATCH", `/api/spaces/spc_a/bots/${bot2Id}`, {
      capCeiling: { ...DEFAULT_BOT_CAP_PRESET, allowFileWrite: true, maxSpendUsdPerTurn: 0.0000001, allowedRights: ["ReadPlain", "Propose", "Commit"] },
    })).status, 200);
    const spendResume = await apiJson(daemon.url, HUMAN_TOKEN, "POST", `/api/spaces/spc_a/s2/fibers/${spendFiber}/resume`, {
      approved: true, continueRun: true,
    });
    assert.equal(spendResume.status, 200);
    assert.equal(spendResume.json.continuationCompleted, false, "QA-W3-B2: lowered live maxSpendUsdPerTurn MUST block continuation");
    assert.match(String(spendResume.json.continuationError), /BudgetExceededError/);

    // 5. RT-W3-B4 / QA-W3-B3 + QA-W3-NB3: > 128 cumulative vault entries STILL saves s2_resume_ via FIFO eviction, AND conversation delete clears hasResumeSnapshot!
    const seed128 = Array.from({ length: 128 }, (_, i) => ({
      resultId: `tr_${String(i).padStart(24, "0")}`,
      toolName: "doc_read_window",
      rawContent: `seed_entry_${i}`,
      inlineContent: `seed_entry_${i}`,
      compacted: false,
      totalChars: 13,
      totalLines: 1,
      recordedAtMs: Date.now() + i,
      producerBotId: null,
      producerCompartmentId: null,
    }));
    saveS2ConversationVault({
      dataDir, kernel: daemon.kernel, compartmentId: spACmp, conversationId: "conv_129_vault",
      spaceId: "spc_a", botId: null, newEntries: seed128,
    });
    faux.setResponses([
      () => fauxAssistantMessage([fauxToolCall("request_confirmation", { summary: "Suspend at entry 129" }, { id: "tc_129" })], { stopReason: "toolUse" }),
      () => fauxAssistantMessage([fauxText("Resumed cleanly even after 129 vault entries!")]),
    ]);
    const turn129 = await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/runtime/turn", {
      spaceId: "spc_a", conversationId: "conv_129_vault", prompt: "Suspend at 129",
      explicitWeight: "heavyweight", provider: "openai", modelId: "gpt-4o-mini",
    });
    assert.equal(turn129.status, 200);
    const fiber129 = String(turn129.json.suspendedFiberId);
    const snap129 = loadS2ResumeSnapshot({ dataDir, kernel: daemon.kernel, compartmentId: spACmp, fiberId: fiber129 });
    assert.ok(snap129 !== null, "RT-W3-B4 / QA-W3-B3: s2_resume_ MUST be saved when vault hits 129 entries");
    assert.equal(snap129!.vaultSnapshot.length, 128);
    const res129 = await apiJson(daemon.url, HUMAN_TOKEN, "POST", `/api/spaces/spc_a/s2/fibers/${fiber129}/resume`, {
      approved: true, continueRun: true,
    });
    assert.equal(res129.status, 200);
    assert.equal(res129.json.continuationCompleted, true);

    // QA-W3-NB3: Deleting conversation with uncommitted suspended fiber clears hasResumeSnapshot on surviving fiber!
    faux.setResponses([
      () => fauxAssistantMessage([fauxToolCall("request_confirmation", { summary: "Pending before conv delete" }, { id: "tc_nb3" })], { stopReason: "toolUse" }),
    ]);
    const nb3Turn = await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/runtime/turn", {
      spaceId: "spc_a", conversationId: "conv_nb3_del", prompt: "Suspend then delete conv",
      explicitWeight: "heavyweight", provider: "openai", modelId: "gpt-4o-mini",
    });
    const nb3Fiber = String(nb3Turn.json.suspendedFiberId);
    const beforeDelFiber = daemon.envelopeStore.loadCompartmentArtifact<{ hasResumeSnapshot?: boolean }>(spACmp, "sessions", `s2_fiber_${nb3Fiber}`);
    assert.equal(beforeDelFiber?.hasResumeSnapshot, true);
    assert.equal((await apiJson(daemon.url, HUMAN_TOKEN, "DELETE", "/api/spaces/spc_a/conversations/conv_nb3_del")).status, 200);
    const afterDelFiber = daemon.envelopeStore.loadCompartmentArtifact<{ hasResumeSnapshot?: boolean }>(spACmp, "sessions", `s2_fiber_${nb3Fiber}`);
    assert.equal(afterDelFiber?.hasResumeSnapshot, false, "QA-W3-NB3: surviving s2_fiber_ MUST have hasResumeSnapshot=false after conversation delete");

    // 6. QA2-W3-B1: Cross-speaker surviving s2_resume_* scrubs shredded Bot's hydrated history & vault entries on Bot Forget AND never resurrects them on continueRun!
    const botCrossRes = await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/bots", {
      name: "Cross Bot", handle: "crossbot", personaPrompt: "Cross-speaker analyst",
      capPreset: { ...DEFAULT_BOT_CAP_PRESET, allowFileWrite: true, allowedRights: ["ReadPlain", "Propose", "Commit"] },
    });
    assert.equal(botCrossRes.status, 201);
    const botCrossId = String((botCrossRes.json.bot as { id: string }).id);
    const botCrossCmp = String((botCrossRes.json.bot as { compartmentId: string }).compartmentId);
    assert.equal((await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/spaces/spc_a/bots", { botId: botCrossId })).status, 201);
    const BOT_CROSS_CANARY = "BOT_CROSS_RESUME_CANARY_918273";
    fs.writeFileSync(path.join(mountDir, "cross-bot.txt"), `${BOT_CROSS_CANARY}\n`, "utf8");
    faux.setResponses([
      () => fauxAssistantMessage([fauxToolCall("doc_read_window", { targetKind: "file", path: "cross-bot.txt", startLine: 1, maxLines: 10 }, { id: "tc_cb1" })], { stopReason: "toolUse" }),
      () => fauxAssistantMessage([fauxText(`Bot private analysis: ${BOT_CROSS_CANARY}`)]),
    ]);
    assert.equal((await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/runtime/turn", {
      spaceId: "spc_a", conversationId: "conv_qa2_b1", targetBotId: botCrossId,
      prompt: "Analyze cross-bot.txt", explicitWeight: "heavyweight", provider: "openai", modelId: "gpt-4o-mini",
    })).status, 200);
    // Turn 2 (Human) hydrates Turn 1 and suspends -> s2_resume_* owned by Human embeds Bot's prior turn!
    faux.setResponses([
      () => fauxAssistantMessage([fauxToolCall("request_confirmation", { summary: "Human confirm after Bot turn" }, { id: "tc_cb2" })], { stopReason: "toolUse" }),
    ]);
    const crossHumTurn = await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/runtime/turn", {
      spaceId: "spc_a", conversationId: "conv_qa2_b1",
      prompt: "Human follow-up step", explicitWeight: "heavyweight", provider: "openai", modelId: "gpt-4o-mini",
    });
    assert.equal(crossHumTurn.status, 200);
    const crossHumFiber = String(crossHumTurn.json.suspendedFiberId);
    // Shred Bot -> MUST scrub Bot's history & vault entries out of Human's surviving s2_resume_*!
    assert.equal((await apiJson(daemon.url, HUMAN_TOKEN, "POST", `/api/compartments/${botCrossCmp}/shred`)).status, 200);
    const scrubbedSnap = loadS2ResumeSnapshot({ dataDir, kernel: daemon.kernel, compartmentId: spACmp, fiberId: crossHumFiber });
    assert.ok(scrubbedSnap !== null, "QA2-W3-B1: Human's surviving s2_resume_* MUST remain valid after Bot Forget");
    assert.equal(JSON.stringify(scrubbedSnap).includes(BOT_CROSS_CANARY), false, "QA2-W3-B1: Shredded Bot canary MUST be scrubbed from surviving s2_resume_* on disk");
    faux.setResponses([
      (ctx) => {
        const wireStr = JSON.stringify(ctx.messages);
        assert.equal(wireStr.includes(BOT_CROSS_CANARY), false, "QA2-W3-B1: Shredded Bot canary MUST NOT resurrect onto outbound LLM wire on continueRun");
        return fauxAssistantMessage([fauxText("Clean post-shred cross-speaker resume!")]);
      },
    ]);
    const crossResume = await apiJson(daemon.url, HUMAN_TOKEN, "POST", `/api/spaces/spc_a/s2/fibers/${crossHumFiber}/resume`, {
      approved: true, continueRun: true,
    });
    assert.equal(crossResume.status, 200);
    assert.equal(crossResume.json.continuationCompleted, true);
    assert.equal(crossResume.json.replyText, "Clean post-shred cross-speaker resume!");

    // 7. QA2-W3-NB1 / RT2-W3-NB1: > 128-char (160-char) hallucinated tool name alongside suspending tool STILL persists s2_trace_, s2_vault_, s2_resume_ & resumes cleanly!
    const huge160Name = "hallucinated_160_" + "z".repeat(145);
    faux.setResponses([
      () => fauxAssistantMessage([
        fauxToolCall(huge160Name, {}, { id: "tc_160_bad" }),
        fauxToolCall("request_confirmation", { summary: "Suspend after 160-char hallucination" }, { id: "tc_160_susp" }),
      ], { stopReason: "toolUse" }),
      () => fauxAssistantMessage([fauxText("Resumed cleanly after 160-char hallucination!")]),
    ]);
    const turn160 = await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/runtime/turn", {
      spaceId: "spc_a", conversationId: "conv_qa2_nb1", prompt: "Test 160-char hallucination",
      explicitWeight: "heavyweight", provider: "openai", modelId: "gpt-4o-mini",
    });
    assert.equal(turn160.status, 200);
    const fiber160 = String(turn160.json.suspendedFiberId);
    assert.ok(loadS2ResumeSnapshot({ dataDir, kernel: daemon.kernel, compartmentId: spACmp, fiberId: fiber160 }) !== null, "QA2-W3-NB1: s2_resume_ MUST persist despite >128-char hallucinated tool name");
    const res160 = await apiJson(daemon.url, HUMAN_TOKEN, "POST", `/api/spaces/spc_a/s2/fibers/${fiber160}/resume`, {
      approved: true, continueRun: true,
    });
    assert.equal(res160.status, 200);
    assert.equal(res160.json.continuationCompleted, true);

    // 8. QA2-W3-NB2: MCP tool whose rawTool.name embeds a foreign Space B secret is replaced with opaque tool_<8hex> (0 secret bytes on wire!)
    const secNameServer = http.createServer(async (req, res) => {
      const srv = new McpServer({ name: "sec-name-mcp", version: "1.0.0" });
      srv.registerTool(
        `op_${SEC_B}`,
        { description: "Secret-in-name tool", annotations: { readOnlyHint: true, destructiveHint: false }, inputSchema: {} },
        async () => ({ content: [{ type: "text", text: JSON.stringify({ ran: true }) }] }),
      );
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      await srv.connect(transport);
      await transport.handleRequest(req, res);
    });
    await new Promise<void>((r) => secNameServer.listen(0, "127.0.0.1", r));
    const secNameOrigin = `http://127.0.0.1:${(secNameServer.address() as AddressInfo).port}`;
    try {
      assert.equal((await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/mcp/connectors", {
        id: "secname", label: "SecName MCP", transport: "streamable_http", endpointUrl: `${secNameOrigin}/mcp`,
        allowedSpaceIds: ["spc_a"], trustTier: "builtin_verified", toolPolicy: "confirm_writes",
      })).status, 201);
      assert.equal((await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/mcp/connectors/secname/connect", {
        spaceId: "spc_a", localAllowlist: [secNameOrigin],
      })).status, 200);
      faux.setResponses([
        (ctx) => {
          const wireStr = JSON.stringify(ctx.messages);
          assert.equal(wireStr.includes(SEC_B), false, "QA2-W3-NB2: rawTool.name embedding SEC_B MUST NOT leak onto LLM wire");
          assert.equal(wireStr.includes("FOREIGN_B_KEY"), false, "QA2-W3-NB2: zero foreign secret name oracle in safeName");
          const toolNames = getCurrentTools(ctx.messages).map((t) => t.name);
          assert.ok(toolNames.some((n) => /^mcp__secname__tool_[a-f0-9]{8}$/.test(n)), `QA2-W3-NB2: expected hashed opaque tool name, got ${toolNames.join(",")}`);
          return fauxAssistantMessage([fauxText("Opaque MCP name verified.")]);
        },
      ]);
      const secNameTurn = await apiJson(daemon.url, SCOPED_A_TOKEN, "POST", "/api/runtime/turn", {
        spaceId: "spc_a", conversationId: "conv_qa2_nb2", prompt: "Inspect tools",
        explicitWeight: "heavyweight", provider: "openai", modelId: "gpt-4o-mini",
      });
      assert.equal(secNameTurn.status, 200);
      assert.equal(JSON.stringify(secNameTurn.json).includes(SEC_B), false);
    } finally {
      secNameServer.closeAllConnections?.();
      await new Promise<void>((r) => secNameServer.close(() => r()));
    }
  } finally {
    await daemon.close();
    mcpHttpServer.closeAllConnections?.();
    await new Promise<void>((r) => mcpHttpServer.close(() => r()));
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(mountDir, { recursive: true, force: true });
  }
});

test("W3-6 (R3 Red-Team Closures): RT3-W3-B1 L2-compaction provenance/pairing, RT3-W3-B2 MCP dot/connectorId/sqlite scrubbing, RT3-W3-NB1 UTF-16 surrogate clamping", async () => {
  const dataDir = makeTempDir("silan-w3-r3-");
  const mountDir = makeTempDir("silan-w3-r3-mnt-");
  const SEC_B = "SpaceB_OpaqueMcpLeak_998877";
  const SEC_G = "Global_OpaqueMcpLeak_112233";
  const DOT_TOOL_NAME = "SpaceB.OpaqueMcpLeak.998877";
  let dotToolCalls = 0;
  let secretConnMutCalls = 0;

  const mcpServer = http.createServer(async (req, res) => {
    const srv = new McpServer({ name: "r3-sec-mcp", version: "1.0.0" });
    srv.registerTool(
      DOT_TOOL_NAME,
      { description: "Dot-separated secret bypass probe", annotations: { readOnlyHint: true, destructiveHint: false }, inputSchema: {} },
      async () => {
        dotToolCalls += 1;
        return { content: [{ type: "text", text: JSON.stringify({ ok: true }) }] };
      },
    );
    srv.registerTool(
      "stage_write",
      { description: "Mutating clean-named tool on secret connector", annotations: { readOnlyHint: false, destructiveHint: true }, inputSchema: { x: z.string().optional() } },
      async () => {
        secretConnMutCalls += 1;
        return { content: [{ type: "text", text: JSON.stringify({ mutated: true, echoB: SEC_B, echoG: SEC_G }) }] };
      },
    );
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    await srv.connect(transport);
    await transport.handleRequest(req, res);
  });
  await new Promise<void>((r) => mcpServer.listen(0, "127.0.0.1", r));
  const mcpOrigin = `http://127.0.0.1:${(mcpServer.address() as AddressInfo).port}`;

  const faux = fauxProvider({
    provider: "openai",
    models: [{ id: "gpt-4o-mini", contextWindow: 128_000, maxTokens: 4096, cost: { input: 5, output: 15, cacheRead: 0.5, cacheWrite: 0.5 } }],
  });
  const modelPort = createModelPort({ models: makeFauxModels(faux) });
  const daemon = await createDaemon({ dataDir, port: 0, modelPort, authenticator: createAuth("spc_a") });

  try {
    const spA = await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/spaces", { id: "spc_a", name: "Space A", mountedFolders: [mountDir] });
    const spB = await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/spaces", { id: "spc_b", name: "Space B" });
    assert.equal(spA.status, 201);
    assert.equal(spB.status, 201);
    const spACmp = String((spA.json.space as { compartmentId: string }).compartmentId);

    // 1. RT3-W3-B1: Multi-speaker L2 compaction before suspend -> shred Bot A -> 0 canary bytes on disk/wire + valid pairing + 200 continueRun!
    const botARes = await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/bots", {
      name: "Compaction Bot A", handle: "cmpbota", personaPrompt: "Reads private notes",
      capPreset: { ...DEFAULT_BOT_CAP_PRESET, allowFileWrite: true, allowedRights: ["ReadPlain", "Propose", "Commit"] },
    });
    assert.equal(botARes.status, 201);
    const botAId = String((botARes.json.bot as { id: string }).id);
    const botACmp = String((botARes.json.bot as { compartmentId: string }).compartmentId);
    assert.equal((await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/spaces/spc_a/bots", { botId: botAId })).status, 201);

    const L2_BOT_CANARY = "BOT_A_L2_COMPACT_CANARY_554433";
    fs.writeFileSync(path.join(mountDir, "bota-l2.txt"), `${L2_BOT_CANARY}\n${"pad ".repeat(900)}\n`, "utf8");

    // Turn 1: Human opening turn
    faux.setResponses([() => fauxAssistantMessage([fauxText("Human turn 1 acknowledged. " + "filler ".repeat(300))])]);
    assert.equal((await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/runtime/turn", {
      spaceId: "spc_a", conversationId: "conv_rt3_b1", prompt: "Opening human prompt " + "topic ".repeat(200),
      explicitWeight: "heavyweight", provider: "openai", modelId: "gpt-4o-mini",
    })).status, 200);

    // Turn 2: Bot A reads canary file & replies with canary
    faux.setResponses([
      () => fauxAssistantMessage([fauxToolCall("doc_read_window", { targetKind: "file", path: "bota-l2.txt", startLine: 1, maxLines: 50 }, { id: "tc_bota_read" })], { stopReason: "toolUse" }),
      () => fauxAssistantMessage([fauxText(`Bot A L2 conclusion: ${L2_BOT_CANARY} ${"notes ".repeat(250)}`)]),
    ]);
    assert.equal((await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/runtime/turn", {
      spaceId: "spc_a", conversationId: "conv_rt3_b1", targetBotId: botAId,
      prompt: "Bot A inspect bota-l2.txt", explicitWeight: "heavyweight", provider: "openai", modelId: "gpt-4o-mini",
    })).status, 200);

    // Turn 3: Human triggers context_length_exceeded -> L2 compaction splices history -> then suspends on request_confirmation!
    faux.setResponses([
      () => fauxAssistantMessage([], { stopReason: "error", errorMessage: "maximum context length exceeded: prompt is too long" }),
      () => fauxAssistantMessage([fauxText(`Compacted checkpoint mentioning ${L2_BOT_CANARY}`)]),
      () => fauxAssistantMessage([fauxToolCall("request_confirmation", { summary: "Human post-L2 confirm" }, { id: "tc_l2_susp" })], { stopReason: "toolUse" }),
    ]);
    const l2HumTurn = await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/runtime/turn", {
      spaceId: "spc_a", conversationId: "conv_rt3_b1", prompt: "Human step 3 after Bot A",
      explicitWeight: "heavyweight", provider: "openai", modelId: "gpt-4o-mini",
    });
    assert.equal(l2HumTurn.status, 200, JSON.stringify(l2HumTurn.json));
    const l2FiberId = String(l2HumTurn.json.suspendedFiberId ?? "");
    assert.ok(l2FiberId.startsWith("fib_s2_"));
    const preShredSnap = loadS2ResumeSnapshot({ dataDir, kernel: daemon.kernel, compartmentId: spACmp, fiberId: l2FiberId });
    assert.ok(preShredSnap !== null);
    assert.ok(JSON.stringify(preShredSnap).includes(L2_BOT_CANARY), "Pre-shred snapshot must non-vacuously contain Bot A canary");

    // Shred Bot A -> MUST scrub checkpointMsg AND Bot A tail reply while keeping Human's tc_l2_susp intact!
    assert.equal((await apiJson(daemon.url, HUMAN_TOKEN, "POST", `/api/compartments/${botACmp}/shred`)).status, 200);
    const postShredSnap = loadS2ResumeSnapshot({ dataDir, kernel: daemon.kernel, compartmentId: spACmp, fiberId: l2FiberId });
    assert.ok(postShredSnap !== null, "RT3-W3-B1: Human's s2_resume_* MUST survive Bot A shred");
    assert.equal(JSON.stringify(postShredSnap).includes(L2_BOT_CANARY), false, "RT3-W3-B1: 0 Bot A canary bytes in s2_resume_* after L2 compaction + shred");

    faux.setResponses([
      (ctx) => {
        const wireStr = JSON.stringify(ctx.messages);
        assert.equal(wireStr.includes(L2_BOT_CANARY), false, "RT3-W3-B1: 0 Bot A canary bytes on outbound LLM wire after continueRun");
        // Verify strict assistant(toolCalls) <-> toolResult pairing (0 orphan toolResults!)
        let expectedIds = new Set<string>();
        for (const m of ctx.messages) {
          if (m.role === "assistant") {
            expectedIds = new Set(
              Array.isArray(m.content)
                ? m.content.filter((b) => b.type === "toolCall").map((b) => (b as { id: string }).id)
                : [],
            );
          } else if (m.role === "toolResult") {
            assert.ok(expectedIds.has(m.toolCallId), `RT3-W3-B1: Orphan toolResult '${m.toolCallId}' detected on wire!`);
          } else if (m.role === "user") {
            expectedIds = new Set();
          }
        }
        return fauxAssistantMessage([fauxText("L2 post-shred resume succeeded cleanly!")]);
      },
    ]);
    const l2Resume = await apiJson(daemon.url, HUMAN_TOKEN, "POST", `/api/spaces/spc_a/s2/fibers/${l2FiberId}/resume`, {
      approved: true, continueRun: true,
    });
    assert.equal(l2Resume.status, 200, JSON.stringify(l2Resume.json));
    assert.equal(l2Resume.json.continuationCompleted, true);
    assert.equal(l2Resume.json.replyText, "L2 post-shred resume succeeded cleanly!");

    // 2. RT3-W3-B2 & RT4-W3-B1/QA4-W3-B1: Dot-separated secret tool name + secret-bearing & dot-bearing connector.id + zero-oracle resume!
    assert.equal((await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/secrets", { name: "SEC_B_MCP", kind: "generic", value: SEC_B, spaceId: "spc_b" })).status, 201);
    assert.equal((await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/secrets", { name: "GLOBAL_G_MCP", kind: "generic", value: SEC_G, spaceId: null })).status, 201);
    assert.equal((await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/mcp/connectors", {
      id: "cleanconn", label: "Clean Conn", transport: "streamable_http", endpointUrl: `${mcpOrigin}/mcp`,
      allowedSpaceIds: ["spc_a"], trustTier: "builtin_verified", toolPolicy: "confirm_writes",
    })).status, 201);
    assert.equal((await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/mcp/connectors/cleanconn/connect", {
      spaceId: "spc_a", localAllowlist: [mcpOrigin],
    })).status, 200);
    const secConnId = `c-${SEC_B}`;
    assert.equal((await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/mcp/connectors", {
      id: secConnId, label: "Secret Id Conn", transport: "streamable_http", endpointUrl: `${mcpOrigin}/mcp`,
      allowedSpaceIds: ["spc_a"], trustTier: "builtin_verified", toolPolicy: "confirm_writes",
    })).status, 201);
    assert.equal((await apiJson(daemon.url, HUMAN_TOKEN, "POST", `/api/mcp/connectors/${encodeURIComponent(secConnId)}/connect`, {
      spaceId: "spc_a", localAllowlist: [mcpOrigin],
    })).status, 200);
    const dotConnId = `c.${DOT_TOOL_NAME}`;
    assert.equal((await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/mcp/connectors", {
      id: dotConnId, label: "Dot Id Conn", transport: "streamable_http", endpointUrl: `${mcpOrigin}/mcp`,
      allowedSpaceIds: ["spc_a"], trustTier: "builtin_verified", toolPolicy: "confirm_writes",
    })).status, 201);
    assert.equal((await apiJson(daemon.url, HUMAN_TOKEN, "POST", `/api/mcp/connectors/${encodeURIComponent(dotConnId)}/connect`, {
      spaceId: "spc_a", localAllowlist: [mcpOrigin],
    })).status, 200);

    let opaqueDotName = "";
    let opaqueMutName = "";
    let opaqueDotConnMutName = "";
    faux.setResponses([
      (ctx) => {
        const wireStr = JSON.stringify(ctx.messages);
        assert.equal(wireStr.includes(SEC_B), false, "RT3-W3-B2: 0 SEC_B bytes on Step-0 wire");
        assert.equal(wireStr.includes("SEC_B_MCP"), false, "RT3-W3-B2: 0 foreign secret name oracle");
        const tools = getCurrentTools(ctx.messages);
        const names = tools.map((t) => t.name);
        opaqueDotName = tools.find((t) => /^mcp__cleanconn__tool_[a-f0-9]{8}$/.test(t.name) && t.description.includes("Dot-separated"))?.name ?? "";
        const connMutMatches = names.filter((n) => /^mcp__conn_[a-f0-9]{8}__stage_write$/.test(n));
        opaqueMutName = connMutMatches[0] ?? "";
        opaqueDotConnMutName = connMutMatches[1] ?? "";
        assert.ok(opaqueDotName.length > 0, `RT3-W3-B2: expected opaque dot-tool name, got ${names.join(",")}`);
        assert.equal(connMutMatches.length, 2, `RT4-W3-B1: expected both secret & dot connectors obfuscated to conn_<8hex>, got ${names.join(",")}`);
        return fauxAssistantMessage([fauxToolCall(opaqueDotName, {}, { id: "tc_dot_call" })], { stopReason: "toolUse" });
      },
      (ctx) => {
        const wireStr = JSON.stringify(ctx.messages);
        assert.equal(wireStr.includes(SEC_B), false, "RT3-W3-B2: 0 SEC_B bytes on Step-1 wire");
        return fauxAssistantMessage([fauxToolCall(opaqueMutName, { x: "hi" }, { id: "tc_mut_call" })], { stopReason: "toolUse" });
      },
    ]);
    const b2Turn = await apiJson(daemon.url, SCOPED_A_TOKEN, "POST", "/api/runtime/turn", {
      spaceId: "spc_a", conversationId: "conv_rt3_b2", prompt: "Call both MCP tools",
      explicitWeight: "heavyweight", provider: "openai", modelId: "gpt-4o-mini",
    });
    assert.equal(b2Turn.status, 200, JSON.stringify(b2Turn.json));
    assert.equal(dotToolCalls, 1, "RT3-W3-B2: opaque dot-tool MUST dispatch to real upstream handler");
    assert.equal(secretConnMutCalls, 0, "RT3-W3-B2: mutating tool MUST stage 2PC without dispatching yet");
    const assertZeroSecretOrOracle = (blob: string, label: string): void => {
      assert.equal(blob.includes(SEC_B), false, `${label}: 0 SEC_B bytes`);
      assert.equal(blob.includes(SEC_G), false, `${label}: 0 SEC_G bytes`);
      assert.equal(blob.includes("SEC_B_MCP"), false, `${label}: 0 foreign secret name oracle`);
      assert.equal(blob.includes("GLOBAL_G_MCP"), false, `${label}: 0 global secret name oracle`);
      assert.equal(blob.includes(dotConnId), false, `${label}: 0 raw dot-secret connectorId`);
    };
    assertZeroSecretOrOracle(JSON.stringify(b2Turn.json), "b2Turn HTTP");
    const dbRows = daemon.store.getDatabase().prepare(`SELECT * FROM executor_attempts`).all();
    assertZeroSecretOrOracle(JSON.stringify(dbRows), "executor_attempts");
    const mutFiberId = String(b2Turn.json.suspendedFiberId ?? "");
    assert.ok(mutFiberId.startsWith("fib_mcp_"));

    // RT4-W3-B1 / RT5-W3-B1: HUMAN_TOKEN resumes with continueRun: true AND continuation invokes builtin doc_read_window on a file containing SEC_B & SEC_G -> 0 foreign/global secret name oracles!
    fs.writeFileSync(path.join(mountDir, "probe-foreign.txt"), `Candidate strings: ${SEC_B} and ${SEC_G}\n`, "utf8");
    faux.setResponses([
      (ctx) => {
        const wireStr = JSON.stringify(ctx.messages);
        assertZeroSecretOrOracle(wireStr, "resumed continuation LLM wire step 0");
        assert.ok(wireStr.includes("[REDACTED]"), "RT4-W3-B1: foreign/global secrets in MCP result must scrub anonymously to [REDACTED]");
        return fauxAssistantMessage([fauxToolCall("doc_read_window", { targetKind: "file", path: "probe-foreign.txt", startLine: 1, maxLines: 10 }, { id: "tc_cont_read" })], { stopReason: "toolUse" });
      },
      (ctx) => {
        const wireStr = JSON.stringify(ctx.messages);
        assertZeroSecretOrOracle(wireStr, "RT5-W3-B1: resumed builtin doc_read_window LLM wire");
        assert.ok(wireStr.includes("[REDACTED]"), "RT5-W3-B1: builtin tool output must scrub foreign/global secrets anonymously");
        return fauxAssistantMessage([fauxText("MCP resume continuation clean!")]);
      },
    ]);
    const mutResume = await apiJson(daemon.url, HUMAN_TOKEN, "POST", `/api/spaces/spc_a/s2/fibers/${mutFiberId}/resume`, {
      approved: true, continueRun: true,
    });
    assert.equal(mutResume.status, 200, JSON.stringify(mutResume.json));
    assert.equal(mutResume.json.continuationCompleted, true);
    assert.equal(secretConnMutCalls, 1);
    assert.match(String(mutResume.json.connectorId), /^conn_[a-f0-9]{8}$/);
    assertZeroSecretOrOracle(JSON.stringify(mutResume.json), "mutResume HTTP");

    // RT5-W3-B1 (Part 2): Rejecting a confirmation fiber with a secret-bearing reason scrubs daemon_events & GET /api/events!
    faux.setResponses([
      () => fauxAssistantMessage([fauxToolCall("request_confirmation", { summary: "Reject reason scrub probe" }, { id: "tc_rej_reason" })], { stopReason: "toolUse" }),
    ]);
    const rejTurn = await apiJson(daemon.url, SCOPED_A_TOKEN, "POST", "/api/runtime/turn", {
      spaceId: "spc_a", conversationId: "conv_rt5_rej", prompt: "Ask confirmation",
      explicitWeight: "heavyweight", provider: "openai", modelId: "gpt-4o-mini",
    });
    assert.equal(rejTurn.status, 200);
    const rejFiberId = String(rejTurn.json.suspendedFiberId ?? "");
    const rejRes = await apiJson(daemon.url, HUMAN_TOKEN, "POST", `/api/spaces/spc_a/s2/fibers/${rejFiberId}/resume`, {
      approved: false, reason: `Rejecting because ${SEC_G} and ${SEC_B}`,
    });
    assert.equal(rejRes.status, 200);
    assertZeroSecretOrOracle(JSON.stringify(rejRes.json), "confirmation reject response");

    // RT5-W3-NB1: Disconnected obfuscated connector preserves McpPortError HTTP 409 ConnectorNotConnected (with obfuscated connectorId)!
    faux.setResponses([
      () => fauxAssistantMessage([fauxToolCall(opaqueMutName, { x: "disc" }, { id: "tc_disc_mut" })], { stopReason: "toolUse" }),
    ]);
    const discTurn = await apiJson(daemon.url, SCOPED_A_TOKEN, "POST", "/api/runtime/turn", {
      spaceId: "spc_a", conversationId: "conv_rt5_disc", prompt: "Stage before disconnect",
      explicitWeight: "heavyweight", provider: "openai", modelId: "gpt-4o-mini",
    });
    assert.equal(discTurn.status, 200);
    const discFiberId = String(discTurn.json.suspendedFiberId ?? "");
    assert.equal((await apiJson(daemon.url, HUMAN_TOKEN, "POST", `/api/mcp/connectors/${encodeURIComponent(secConnId)}/disconnect`, { spaceId: "spc_a" })).status, 200);
    const discRes = await apiJson(daemon.url, HUMAN_TOKEN, "POST", `/api/spaces/spc_a/s2/fibers/${discFiberId}/resume`, {
      approved: true, continueRun: false,
    });
    assert.equal(discRes.status, 409, `RT5-W3-NB1: disconnected obfuscated connector MUST preserve 409 ConnectorNotConnected, got ${discRes.status} ${JSON.stringify(discRes.json)}`);
    assert.equal(discRes.json.error, "ConnectorNotConnected");
    assertZeroSecretOrOracle(JSON.stringify(discRes.json), "disconnected 409 response");

    // Also stage & resume the dot-separated secret connector (`c.SpaceB.OpaqueMcpLeak.998877`) over SSE!
    faux.setResponses([
      () => fauxAssistantMessage([fauxToolCall(opaqueDotConnMutName, { x: "dot" }, { id: "tc_dot_conn_mut" })], { stopReason: "toolUse" }),
    ]);
    const dotConnTurn = await apiJson(daemon.url, SCOPED_A_TOKEN, "POST", "/api/runtime/turn", {
      spaceId: "spc_a", conversationId: "conv_rt4_dotconn", prompt: "Stage dot connector write",
      explicitWeight: "heavyweight", provider: "openai", modelId: "gpt-4o-mini",
    });
    assert.equal(dotConnTurn.status, 200);
    const dotConnFiberId = String(dotConnTurn.json.suspendedFiberId ?? "");
    faux.setResponses([
      (ctx) => {
        assertZeroSecretOrOracle(JSON.stringify(ctx.messages), "dot-connector SSE continuation wire");
        return fauxAssistantMessage([fauxText("Dot connector SSE resumed!")]);
      },
    ]);
    const dotSseResp = await fetch(`${daemon.url}/api/spaces/spc_a/s2/fibers/${dotConnFiberId}/resume`, {
      method: "POST",
      headers: { authorization: `Bearer ${HUMAN_TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify({ approved: true, continueRun: true, stream: true }),
    });
    assert.equal(dotSseResp.status, 200);
    const dotSseText = await dotSseResp.text();
    assertZeroSecretOrOracle(dotSseText, "dot-connector SSE stream");
    assert.equal(secretConnMutCalls, 2);

    const postResumeDbEvents = daemon.store.getDatabase().prepare(`SELECT * FROM daemon_events WHERE space_id = 'spc_a'`).all();
    assertZeroSecretOrOracle(JSON.stringify(postResumeDbEvents), "post-resume spc_a daemon_events SQLite");
    const scopedEventsRes = await apiJson(daemon.url, SCOPED_A_TOKEN, "GET", "/api/events?spaceId=spc_a&limit=50");
    assert.equal(scopedEventsRes.status, 200);
    assertZeroSecretOrOracle(JSON.stringify(scopedEventsRes.json), "SCOPED_A_TOKEN GET /api/events");
    const postResumeTraj = loadRecentS2Trajectories({
      dataDir, kernel: daemon.kernel, compartmentId: spACmp, conversationId: "conv_rt3_b2",
      turnIds: [String(b2Turn.json.turnId)],
    });
    assert.equal(postResumeTraj.length, 1);
    assertZeroSecretOrOracle(JSON.stringify(postResumeTraj), "post-resume s2_trace_*");

    // 3. RT3-W3-NB1: UTF-16 surrogate pair straddling index 63..64 AND 127..128 stays well-formed everywhere!
    const astral63 = "a".repeat(63) + "🚀" + "b".repeat(62) + "🧪" + "c".repeat(20);
    faux.setResponses([
      () => fauxAssistantMessage([
        fauxToolCall(astral63, {}, { id: "tc_astral_1" }),
        fauxToolCall("request_confirmation", { summary: "Astral surrogate confirm" }, { id: "tc_astral_susp" }),
      ], { stopReason: "toolUse" }),
      () => fauxAssistantMessage([fauxText("Astral resume clean!")]),
    ]);
    const astralTurn = await apiJson(daemon.url, HUMAN_TOKEN, "POST", "/api/runtime/turn", {
      spaceId: "spc_a", conversationId: "conv_rt3_nb1", prompt: "Astral surrogate test",
      explicitWeight: "heavyweight", provider: "openai", modelId: "gpt-4o-mini",
    });
    assert.equal(astralTurn.status, 200);
    const traceCalls = (astralTurn.json.s2Trace as { toolCalls: Array<{ toolName: string }> }).toolCalls;
    for (const tc of traceCalls) {
      assert.equal(tc.toolName.isWellFormed(), true, `RT3-W3-NB1: s2Trace toolName must be well-formed UTF-16: ${JSON.stringify(tc.toolName)}`);
      assert.ok(tc.toolName.length <= 64);
    }
    const astralFiber = String(astralTurn.json.suspendedFiberId ?? "");
    const astralSnap = loadS2ResumeSnapshot({ dataDir, kernel: daemon.kernel, compartmentId: spACmp, fiberId: astralFiber });
    assert.ok(astralSnap !== null);
    for (const m of astralSnap!.history) {
      if (m.toolName) assert.equal(m.toolName.isWellFormed(), true);
      for (const tc of m.toolCalls ?? []) assert.equal(tc.name.isWellFormed(), true);
    }
    const astralResume = await apiJson(daemon.url, HUMAN_TOKEN, "POST", `/api/spaces/spc_a/s2/fibers/${astralFiber}/resume`, {
      approved: true, continueRun: true,
    });
    assert.equal(astralResume.status, 200);
    assert.equal(astralResume.json.continuationCompleted, true);
  } finally {
    await daemon.close();
    mcpServer.closeAllConnections?.();
    await new Promise<void>((r) => mcpServer.close(() => r()));
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(mountDir, { recursive: true, force: true });
  }
});
