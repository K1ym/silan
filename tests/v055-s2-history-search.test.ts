import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
  type Context,
} from "@earendil-works/pi-ai";
import { createDaemon } from "../apps/daemon/src/index.ts";
import {
  readSovereignHistoryTurnWindow,
  searchSovereignHistory,
} from "../apps/daemon/src/s2/history-search.ts";
import {
  saveS2ConversationVault,
  saveS2TurnTrajectory,
} from "../apps/daemon/src/s2/trajectory-store.ts";
import {
  S2DocReadWindowArgsSchema,
  S2_TOOL_DESCRIPTORS,
  validateS2ToolArgs,
} from "../packages/cognition/src/index.ts";
import {
  S2DocSearchArgsSchema,
  S2_HARD_KERNEL_CEILINGS,
} from "../packages/contracts/src/index.ts";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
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
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, json: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
}

function extractLastToolJson(ctx: Context): Record<string, unknown> {
  for (let i = ctx.messages.length - 1; i >= 0; i -= 1) {
    const m = ctx.messages[i]!;
    if (m.role !== "toolResult") continue;
    const text = Array.isArray(m.content)
      ? m.content.map((b) => ("text" in b ? b.text : "")).join("")
      : String(m.content);
    try {
      return JSON.parse(text) as Record<string, unknown>;
    } catch {
      return { raw: text };
    }
  }
  return {};
}

function makeFakeExecutionTrace(runId: string) {
  return {
    runId,
    stepsExecuted: 2,
    modelCalls: 2,
    compactionsTriggered: 0,
    compactedResultCount: 0,
    suspendedFiberId: null,
    batchIds: [],
    toolCalls: [],
    pcTaint: "L_public" as const,
    remainingFuel: 100,
  };
}

function makeRuntimeSecretLikeKey(): string {
  // Dynamically assembled at runtime so no static provider-key literal exists in source
  return ["sk", "proj", "AbCdEfGhIjKlMnOpQrStUvWxYz987654"].join("-");
}

test("W2.5-1: S2DocSearchArgsSchema & S2DocReadWindowArgsSchema contracts preserve backward compatibility and validate strict history bounds", () => {
  // Default sources remain ["files", "notes", "memory"] (backward-compatible)
  const defArgs = S2DocSearchArgsSchema.parse({ query: "timeout" });
  assert.deepEqual(defArgs.sources, ["files", "notes", "memory"]);
  assert.equal(defArgs.sinceIso, undefined);
  assert.equal(defArgs.untilIso, undefined);
  assert.equal(defArgs.conversationId, undefined);

  // Opt-in history + bounded filters
  const histArgs = S2DocSearchArgsSchema.parse({
    query: "ERR-9081",
    sources: ["history"],
    sinceIso: "2026-01-01T00:00:00Z",
    untilIso: "2026-12-31T23:59:59Z",
    conversationId: "conv_hist_1",
    includeTraces: false,
  });
  assert.deepEqual(histArgs.sources, ["history"]);
  assert.equal(histArgs.includeTraces, false);

  // Rejects malformed ISO dates and inverted time ranges
  assert.throws(() => S2DocSearchArgsSchema.parse({ query: "x", sinceIso: "123" }));
  assert.throws(() =>
    S2DocSearchArgsSchema.parse({
      query: "x",
      sinceIso: "2026-06-01T00:00:00Z",
      untilIso: "2026-05-01T00:00:00Z",
    }),
  );

  // doc_read_window targetKind: "history_turn" requires turnId and enforces absoluteMaxDocReadLines
  const readArgs = S2DocReadWindowArgsSchema.parse({
    targetKind: "history_turn",
    turnId: "turn_001",
    conversationId: "conv_hist_1",
    startLine: 1,
    maxLines: 50,
  });
  assert.equal(readArgs.targetKind, "history_turn");
  assert.equal(readArgs.turnId, "turn_001");
  assert.throws(() => S2DocReadWindowArgsSchema.parse({ targetKind: "history_turn" }));
  assert.throws(() =>
    S2DocReadWindowArgsSchema.parse({
      targetKind: "history_turn",
      turnId: "turn_001",
      maxLines: S2_HARD_KERNEL_CEILINGS.absoluteMaxDocReadLines + 1,
    }),
  );

  const vOk = validateS2ToolArgs("doc_search", { query: "ping", sources: ["memory", "history"] });
  assert.equal(vOk.ok, true);
  const descSearch = S2_TOOL_DESCRIPTORS.find((d) => d.name === "doc_search")!;
  const descRead = S2_TOOL_DESCRIPTORS.find((d) => d.name === "doc_read_window")!;
  assert.ok(descSearch.description.includes("history"));
  assert.ok(descRead.description.includes("history_turn"));
});

test("W2.5-2: Raw turn FTS5 search (CJK 1-2 & >=3 chars, English, regex + ReDoS guard, time range, conversationId) + update/delete sync", async () => {
  const dataDir = makeTempDir("silan-w25-raw-");
  const daemon = await createDaemon({ dataDir, port: 0, disableExternalHarnesses: true });
  const tok = daemon.authToken!;

  try {
    const sp = (
      await apiJson(daemon.url, tok, "POST", "/api/spaces", { id: "spc_raw", name: "Raw Search Space" })
    ).json.space as { id: string; compartmentId: string };

    const t1Ms = Date.parse("2026-02-10T10:00:00Z");
    const t2Ms = Date.parse("2026-03-15T12:00:00Z");
    const t3Ms = Date.parse("2026-04-20T14:00:00Z");

    daemon.store.recordChatTurn({
      id: "turn_cjk_1",
      spaceId: sp.id,
      compartmentId: sp.compartmentId,
      conversationId: "conv_alpha",
      turnWeight: "lightweight",
      userPrompt: "请帮我查一下锚点和退税流程",
      assistantReply: "已定位到数据库连接池超时问题，错误码 ERR-4021。",
      provider: "local",
      modelId: "test",
      createdAtMs: t1Ms,
    });
    daemon.store.recordChatTurn({
      id: "turn_en_2",
      spaceId: sp.id,
      compartmentId: sp.compartmentId,
      conversationId: "conv_beta",
      turnWeight: "heavyweight",
      userPrompt: "Check ExactCaseToken and cafe menu prices",
      assistantReply: "Confirmed price tier $18.40/seat for Q2 invoice ERR-8899.",
      provider: "local",
      modelId: "test",
      createdAtMs: t2Ms,
    });
    daemon.store.recordChatTurn({
      id: "turn_late_3",
      spaceId: sp.id,
      compartmentId: sp.compartmentId,
      conversationId: "conv_alpha",
      turnWeight: "lightweight",
      userPrompt: "Later follow up on deployment",
      assistantReply: "Initial reply placeholder",
      provider: "local",
      modelId: "test",
      createdAtMs: t3Ms,
    });

    // Trigger UPDATE sync on turns_fts
    daemon.store.updateChatTurnReply(sp.id, "turn_late_3", "Updated reply with UPDATED_FTS_SYNC_TOKEN");

    const scope = { kind: "space" as const, spaceId: sp.id, compartmentId: sp.compartmentId };

    // 1-char CJK ("锚") & 2-char CJK ("退税") & >=3-char CJK ("连接池超时")
    assert.deepEqual(
      daemon.store.searchRawConversationTurns(scope, { query: "锚" }).hits.map((h) => h.turn.id),
      ["turn_cjk_1"],
    );
    assert.deepEqual(
      daemon.store.searchRawConversationTurns(scope, { query: "退税" }).hits.map((h) => h.turn.id),
      ["turn_cjk_1"],
    );
    assert.deepEqual(
      daemon.store.searchRawConversationTurns(scope, { query: "连接池超时" }).hits.map((h) => h.turn.id),
      ["turn_cjk_1"],
    );

    // Case-sensitive vs case-insensitive English literal
    assert.equal(
      daemon.store.searchRawConversationTurns(scope, { query: "exactcasetoken", ignoreCase: true }).hits.length,
      1,
    );
    assert.equal(
      daemon.store.searchRawConversationTurns(scope, { query: "exactcasetoken", ignoreCase: false }).hits.length,
      0,
    );
    assert.equal(
      daemon.store.searchRawConversationTurns(scope, { query: "ExactCaseToken", ignoreCase: false }).hits.length,
      1,
    );

    // Regex mode + ReDoS rejection
    const rxHits = daemon.store.searchRawConversationTurns(scope, {
      query: "ERR-[0-9]{4}",
      mode: "regex",
    });
    assert.deepEqual(
      rxHits.hits.map((h) => h.turn.id).sort(),
      ["turn_cjk_1", "turn_en_2"],
    );
    assert.throws(
      () => daemon.store.searchRawConversationTurns(scope, { query: "(a+)+$", mode: "regex" }),
      /UnsafeRegexPattern/,
    );

    // Time range & conversationId filters
    const marchOnly = daemon.store.searchRawConversationTurns(scope, {
      query: "ERR-",
      mode: "literal",
      sinceMs: Date.parse("2026-03-01T00:00:00Z"),
      untilMs: Date.parse("2026-03-31T23:59:59Z"),
    });
    assert.deepEqual(marchOnly.hits.map((h) => h.turn.id), ["turn_en_2"]);

    const convBetaOnly = daemon.store.searchRawConversationTurns(scope, {
      query: "ERR-",
      conversationId: "conv_beta",
    });
    assert.deepEqual(convBetaOnly.hits.map((h) => h.turn.id), ["turn_en_2"]);

    // UPDATE sync verified
    assert.deepEqual(
      daemon.store.searchRawConversationTurns(scope, { query: "UPDATED_FTS_SYNC_TOKEN" }).hits.map((h) => h.turn.id),
      ["turn_late_3"],
    );
    assert.equal(
      daemon.store.searchRawConversationTurns(scope, { query: "Initial reply placeholder" }).hits.length,
      0,
    );

    // DELETE conversation sync verified
    daemon.store.deleteSpaceConversationWithTurnIds(sp.id, "conv_beta");
    assert.equal(
      daemon.store.searchRawConversationTurns(scope, { query: "ExactCaseToken" }).hits.length,
      0,
    );
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("W2.5-3: Encrypted s2_trace & s2_vault search, doc_read_window(history_turn) bounded paging, & end-to-end S2 kernel tool loop", async () => {
  const dataDir = makeTempDir("silan-w25-trace-");
  let scriptHandler: ((ctx: Context) => ReturnType<typeof fauxAssistantMessage>) | null = null;
  const faux = fauxProvider({
    provider: "faux-w25",
    tokensPerSecond: 1_000_000,
    models: [
      {
        id: "s2-w25",
        name: "s2-w25",
        contextWindow: 128_000,
        maxTokens: 4096,
        reasoning: false,
        cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0.1 },
      },
    ],
  });
  faux.setResponses(Array.from({ length: 30 }, () => (ctx: Context) => scriptHandler!(ctx)));
  const models = createModels();
  models.setProvider(faux.provider);

  const daemon = await createDaemon({
    dataDir,
    port: 0,
    models,
    defaultModel: { provider: "faux-w25", modelId: "s2-w25" },
    disableExternalHarnesses: true,
  });
  const tok = daemon.authToken!;

  try {
    const sp = (
      await apiJson(daemon.url, tok, "POST", "/api/spaces", { id: "spc_trace", name: "Trace Space" })
    ).json.space as { id: string; compartmentId: string };

    // Record a brief raw turn whose assistant reply does NOT contain the buried error code or stack trace
    const turnTs = Date.parse("2026-03-10T08:30:00Z");
    daemon.store.recordChatTurn({
      id: "turn_buried_01",
      spaceId: sp.id,
      compartmentId: sp.compartmentId,
      conversationId: "conv_diag",
      turnWeight: "heavyweight",
      userPrompt: "Please inspect the staging database failure log",
      assistantReply: "Finished triaging the staging database outage.",
      provider: "faux-w25",
      modelId: "s2-w25",
      createdAtMs: turnTs,
    });

    // Save encrypted S2 trace with buried toolCall args + toolResult containing exact error code & stack lines
    saveS2TurnTrajectory({
      dataDir,
      kernel: daemon.kernel,
      trajectory: {
        version: 1,
        turnId: "turn_buried_01",
        runId: "run_buried_01",
        conversationId: "conv_diag",
        spaceId: sp.id,
        botId: null,
        botCompartmentId: null,
        compartmentId: sp.compartmentId,
        actorId: "human:local",
        messages: [
          { role: "system", content: "INTERNAL_SYSTEM_NEVER_EXPOSED_TOKEN" },
          { role: "user", content: "Please inspect the staging database failure log", timestampMs: turnTs },
          {
            role: "assistant",
            content: "Running diagnostic query on staging replica.",
            toolCalls: [
              { id: "tc_1", name: "sandbox_compute", arguments: { code: "check('REPLICA_NODE_GAMMA_7')" } },
            ],
            timestampMs: turnTs + 100,
          },
          {
            role: "toolResult",
            toolCallId: "tc_1",
            toolName: "sandbox_compute",
            content: [
              "line 1: connecting to staging...",
              "line 2: pool exhausted",
              "line 3: FATAL ERR_PG_POOL_9942 deadlock on shard_04 (retryable=false)",
              "line 4: stack at pgPool.acquire (pool.ts:412)",
              "line 5: recommended action: raise max_connections=120",
              "line 6: tail marker BURIED_TAIL_MARKER_551",
            ].join("\n"),
            isError: false,
            timestampMs: turnTs + 200,
          },
          { role: "assistant", content: "Finished triaging the staging database outage.", timestampMs: turnTs + 300 },
        ],
        trace: makeFakeExecutionTrace("run_buried_01"),
        createdAtMs: turnTs,
      },
    });

    // Save encrypted conversation vault with a compacted tool result
    saveS2ConversationVault({
      dataDir,
      kernel: daemon.kernel,
      compartmentId: sp.compartmentId,
      conversationId: "conv_diag",
      spaceId: sp.id,
      botId: null,
      nowMs: turnTs + 400,
      newEntries: [
        {
          resultId: "tr_vault_buried_1",
          toolName: "doc_read_window",
          rawContent: "invoice ledger row 88: VAULT_BURIED_LEDGER_7731 discrepancy +$420.00",
          inlineContent: "[compacted]",
          compacted: true,
          totalChars: 70,
          totalLines: 1,
          recordedAtMs: turnTs + 400,
          producerBotId: null,
          producerCompartmentId: null,
        },
      ],
    });

    // Also plant a corrupt encrypted trace file to verify graceful skip (never crashes search)
    const corruptPath = path.join(dataDir, "artifacts", sp.compartmentId, "sessions", "s2_trace_corrupt_999.enc.json");
    fs.writeFileSync(corruptPath, "{not valid json", { encoding: "utf8", mode: 0o600 });

    // End-to-end S2 kernel turn: doc_search(history) -> doc_read_window(history_turn) with paging + vault hit + system message exclusion
    let step = 0;
    let searchMemRes: Record<string, unknown> = {};
    let searchHistRes: Record<string, unknown> = {};
    let searchNoTracesRes: Record<string, unknown> = {};
    let searchVaultRes: Record<string, unknown> = {};
    let searchSysRes: Record<string, unknown> = {};
    let page1Res: Record<string, unknown> = {};
    let page2Res: Record<string, unknown> = {};

    scriptHandler = (ctx) => {
      const s = step++;
      if (s === 0) {
        return fauxAssistantMessage(
          [
            fauxToolCall("doc_search", { query: "ERR_PG_POOL_9942", sources: ["memory"] }, { id: "tc_mem" }),
            fauxToolCall("doc_search", { query: "ERR_PG_POOL_9942", sources: ["history"] }, { id: "tc_hist" }),
            fauxToolCall("doc_search", { query: "ERR_PG_POOL_9942", sources: ["history"], includeTraces: false }, { id: "tc_notr" }),
            fauxToolCall("doc_search", { query: "VAULT_BURIED_LEDGER_7731", sources: ["history"] }, { id: "tc_vault" }),
            fauxToolCall("doc_search", { query: "INTERNAL_SYSTEM_NEVER_EXPOSED_TOKEN", sources: ["history"] }, { id: "tc_sys" }),
          ],
          { stopReason: "toolUse" },
        );
      }
      if (s === 1) {
        // Parse the 5 toolResults from the previous step
        const resultsById = new Map<string, Record<string, unknown>>();
        for (const m of ctx.messages) {
          if (m.role !== "toolResult") continue;
          const text = Array.isArray(m.content)
            ? m.content.map((b) => ("text" in b ? b.text : "")).join("")
            : String(m.content);
          try {
            resultsById.set(m.toolCallId, JSON.parse(text) as Record<string, unknown>);
          } catch {
            // ignore
          }
        }
        searchMemRes = resultsById.get("tc_mem") ?? {};
        searchHistRes = resultsById.get("tc_hist") ?? {};
        searchNoTracesRes = resultsById.get("tc_notr") ?? {};
        searchVaultRes = resultsById.get("tc_vault") ?? {};
        searchSysRes = resultsById.get("tc_sys") ?? {};

        const hits = (searchHistRes.history ?? []) as Array<{ turnId: string; conversationId: string }>;
        assert.ok(hits.length >= 1, "Expected buried ERR_PG_POOL_9942 hit in history");
        return fauxAssistantMessage(
          [
            fauxToolCall(
              "doc_read_window",
              { targetKind: "history_turn", turnId: hits[0]!.turnId, conversationId: hits[0]!.conversationId, startLine: 1, maxLines: 6 },
              { id: "tc_p1" },
            ),
          ],
          { stopReason: "toolUse" },
        );
      }
      if (s === 2) {
        page1Res = extractLastToolJson(ctx);
        return fauxAssistantMessage(
          [
            fauxToolCall(
              "doc_read_window",
              { targetKind: "history_turn", turnId: "turn_buried_01", startLine: 7, maxLines: 20 },
              { id: "tc_p2" },
            ),
          ],
          { stopReason: "toolUse" },
        );
      }
      page2Res = extractLastToolJson(ctx);
      return fauxAssistantMessage([
        fauxText(`Diagnosed ERR_PG_POOL_9942 with action: max_connections=120 (${String(page2Res.hasTrace)})`),
      ]);
    };

    const turnRes = await apiJson(daemon.url, tok, "POST", "/api/runtime/turn", {
      spaceId: sp.id,
      conversationId: "conv_live_check",
      prompt: "What was the exact staging database error code and recommended fix?",
      explicitWeight: "heavyweight",
    });
    assert.equal(turnRes.status, 200);
    assert.equal(turnRes.json.executedHarness, "s2");
    assert.ok(String(turnRes.json.replyText).includes("ERR_PG_POOL_9942"));

    // Verify search behaviors
    assert.equal(((searchMemRes.memory ?? []) as unknown[]).length, 0, "Not distilled into MemCell");
    assert.equal(searchMemRes.history, undefined, "history key omitted when not requested in sources");
    const histHits = (searchHistRes.history ?? []) as Array<{ kind: string; role: string; turnId: string; snippet: string }>;
    assert.ok(histHits.some((h) => h.kind === "trace" && h.role === "toolResult" && h.turnId === "turn_buried_01" && h.snippet.includes("ERR_PG_POOL_9942")));
    assert.equal(((searchNoTracesRes.history ?? []) as unknown[]).length, 0, "includeTraces=false skips encrypted traces");
    const vaultHits = (searchVaultRes.history ?? []) as Array<{ kind: string; resultId?: string; snippet: string }>;
    assert.ok(vaultHits.some((h) => h.kind === "vault" && h.resultId === "tr_vault_buried_1" && h.snippet.includes("VAULT_BURIED_LEDGER_7731")));
    assert.equal(((searchSysRes.history ?? []) as unknown[]).length, 0, "System messages must NEVER be searchable/exposed");

    // Verify bounded paging
    assert.equal(page1Res.targetKind, "history_turn");
    assert.equal(page1Res.linesReturned, 6);
    assert.equal(page1Res.hasMore, true);
    assert.equal(page1Res.hasTrace, true);
    assert.ok(String(page1Res.content).includes("--- USER ---"));
    assert.ok(String(page2Res.content).includes("ERR_PG_POOL_9942"));
    assert.ok(String(page2Res.content).includes("BURIED_TAIL_MARKER_551"));
    assert.equal(page2Res.hasMore, false);
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("W2.5-4: Strict sovereignty & isolation (Cross-Space, Shared Space Mode A, Bot Home, excluded/ShredPending Bot contributingBotIds, ShredPending fail-closed)", async () => {
  const dataDir = makeTempDir("silan-w25-iso-");
  let scriptHandler: ((ctx: Context) => ReturnType<typeof fauxAssistantMessage>) | null = null;
  const faux = fauxProvider({
    provider: "faux-iso",
    tokensPerSecond: 1_000_000,
    models: [
      {
        id: "s2-iso",
        name: "s2-iso",
        contextWindow: 128_000,
        maxTokens: 4096,
        reasoning: false,
        cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0.1 },
      },
    ],
  });
  faux.setResponses(Array.from({ length: 40 }, () => (ctx: Context) => scriptHandler!(ctx)));
  const models = createModels();
  models.setProvider(faux.provider);

  const daemon = await createDaemon({
    dataDir,
    port: 0,
    models,
    defaultModel: { provider: "faux-iso", modelId: "s2-iso" },
    disableExternalHarnesses: true,
  });
  const tok = daemon.authToken!;

  try {
    const spA = (await apiJson(daemon.url, tok, "POST", "/api/spaces", { id: "spc_iso_a", name: "Personal A" })).json.space as { id: string; compartmentId: string };
    const spB = (await apiJson(daemon.url, tok, "POST", "/api/spaces", { id: "spc_iso_b", name: "Personal B" })).json.space as { id: string; compartmentId: string };
    const spC = (await apiJson(daemon.url, tok, "POST", "/api/spaces", { id: "spc_iso_c", name: "Hold Space C" })).json.space as { id: string; compartmentId: string };
    const sharedRes = await apiJson(daemon.url, tok, "POST", "/api/shared-spaces", {
      spaceId: "shspc_iso_m1",
      name: "Shared Mode A",
      displayName: "Host",
    });
    assert.equal(sharedRes.status, 201);
    const spShared = daemon.store.getSpace("shspc_iso_m1")!;

    const bot1 = (
      await apiJson(daemon.url, tok, "POST", "/api/bots", {
        name: "Bot Alpha",
        handle: "bot-alpha",
        personaPrompt: "Alpha assistant",
      })
    ).json.bot as { id: string; compartmentId: string };
    const bot2 = (
      await apiJson(daemon.url, tok, "POST", "/api/bots", {
        name: "Bot Beta",
        handle: "bot-beta",
        personaPrompt: "Beta assistant",
      })
    ).json.bot as { id: string; compartmentId: string };

    // Attach bot2 to Space A
    assert.equal(
      (await apiJson(daemon.url, tok, "POST", `/api/spaces/${spA.id}/bots`, { botId: bot2.id })).status,
      201,
    );

    const now = Date.now();
    // Seed distinct markers in each compartment
    daemon.store.recordChatTurn({
      id: "turn_a_own",
      spaceId: spA.id,
      compartmentId: spA.compartmentId,
      conversationId: "conv_a",
      turnWeight: "lightweight",
      userPrompt: "ISO_PROBE_SHARED_TOKEN personal A own note",
      assistantReply: "PERSONAL_A_ONLY_MARKER",
      provider: "faux-iso",
      modelId: "s2-iso",
      createdAtMs: now - 5000,
    });
    daemon.store.recordChatTurn({
      id: "turn_a_bot2",
      spaceId: spA.id,
      compartmentId: spA.compartmentId,
      conversationId: "conv_a",
      turnWeight: "lightweight",
      userPrompt: "ISO_PROBE_SHARED_TOKEN ask bot2",
      assistantReply: "BOT2_SPOKEN_IN_SPACE_A_MARKER",
      provider: "faux-iso",
      modelId: "s2-iso",
      speaker: { kind: "bot", botId: bot2.id, botName: "Bot Beta", botHandle: "bot-beta", harness: "s2" },
      createdAtMs: now - 4000,
    });
    // Also record a surviving trace in Space A whose message has contributingBotIds: [bot2.id]
    saveS2TurnTrajectory({
      dataDir,
      kernel: daemon.kernel,
      trajectory: {
        version: 1,
        turnId: "turn_a_own",
        runId: "run_a_own",
        conversationId: "conv_a",
        spaceId: spA.id,
        botId: null,
        botCompartmentId: null,
        compartmentId: spA.compartmentId,
        actorId: "human:local",
        messages: [
          {
            role: "assistant",
            content: "ISO_PROBE_SHARED_TOKEN BOT2_CONTRIB_CHECKPOINT_MARKER",
            contributingBotIds: [bot2.id],
            contributingCompartmentIds: [bot2.compartmentId],
            timestampMs: now - 4500,
          },
          {
            role: "toolResult",
            toolCallId: "tc_keep",
            toolName: "doc_search",
            content: "ISO_PROBE_SHARED_TOKEN SURVIVING_SPACE_A_TRACE_MARKER",
            timestampMs: now - 4400,
          },
        ],
        trace: makeFakeExecutionTrace("run_a_own"),
        createdAtMs: now - 4500,
      },
    });

    daemon.store.recordChatTurn({
      id: "turn_b_own",
      spaceId: spB.id,
      compartmentId: spB.compartmentId,
      conversationId: "conv_b",
      turnWeight: "lightweight",
      userPrompt: "ISO_PROBE_SHARED_TOKEN personal B secret note",
      assistantReply: "PERSONAL_B_ONLY_MARKER",
      provider: "faux-iso",
      modelId: "s2-iso",
      createdAtMs: now - 3000,
    });

    daemon.store.recordChatTurn({
      id: "turn_shared_own",
      spaceId: spShared.id,
      compartmentId: spShared.compartmentId,
      conversationId: "conv_shared",
      turnWeight: "lightweight",
      userPrompt: "ISO_PROBE_SHARED_TOKEN shared team note",
      assistantReply: "SHARED_MODE_A_ONLY_MARKER",
      provider: "faux-iso",
      modelId: "s2-iso",
      createdAtMs: now - 2000,
    });

    daemon.store.bots.recordBotChatTurn({
      id: "bturn_bot1_home",
      botId: bot1.id,
      compartmentId: bot1.compartmentId,
      conversationId: "bconv_bot1",
      turnWeight: "lightweight",
      userPrompt: "ISO_PROBE_SHARED_TOKEN bot1 home prompt",
      assistantReply: "BOT1_HOME_ONLY_MARKER",
      provider: "faux-iso",
      modelId: "s2-iso",
      harness: "s2",
      createdAtMs: now - 1000,
    });
    daemon.store.bots.recordBotChatTurn({
      id: "bturn_bot2_home",
      botId: bot2.id,
      compartmentId: bot2.compartmentId,
      conversationId: "bconv_bot2",
      turnWeight: "lightweight",
      userPrompt: "ISO_PROBE_SHARED_TOKEN bot2 home prompt",
      assistantReply: "BOT2_HOME_ONLY_MARKER",
      provider: "faux-iso",
      modelId: "s2-iso",
      harness: "s2",
      createdAtMs: now - 900,
    });

    // Put Bot 2 into ShredPending (legal hold on a Ring-0 record in bot2's compartment -> KEK still alive, rows not physically purged yet!)
    const bot2Rec = daemon.kernel.appendRecord({
      id: "rec_hold_bot2",
      compartment: bot2.compartmentId,
      worldScope: "real",
      modality: "Is",
      provenance: "stated",
      portId: "daemon-port",
      plaintext: "hold-bot2",
    });
    daemon.store.trackCompartmentRecord(bot2.compartmentId, bot2Rec.id);
    daemon.kernel.placeHold("hold_bot2", bot2Rec.id, "audit_hold");
    const shredBot2 = await apiJson(daemon.url, tok, "POST", `/api/compartments/${bot2.compartmentId}/shred`);
    assert.equal(shredBot2.status, 200);
    assert.equal(shredBot2.json.status, "ShredPending");

    // 1. Query from Personal Space A: MUST see PERSONAL_A & SURVIVING_SPACE_A_TRACE, ZERO Space B / Shared / Bot1 Home / ShredPending Bot2 turns or contributingBotIds!
    let spaceAHist: Record<string, unknown> = {};
    let crossReadErr: Record<string, unknown> = {};
    let stepA = 0;
    scriptHandler = (ctx) => {
      const s = stepA++;
      if (s === 0) {
        return fauxAssistantMessage(
          [
            fauxToolCall("doc_search", { query: "ISO_PROBE_SHARED_TOKEN", sources: ["history"], limit: 50 }, { id: "tc_sa" }),
            fauxToolCall("doc_read_window", { targetKind: "history_turn", turnId: "turn_b_own" }, { id: "tc_cross" }),
          ],
          { stopReason: "toolUse" },
        );
      }
      for (const m of ctx.messages) {
        if (m.role !== "toolResult") continue;
        const txt = Array.isArray(m.content) ? m.content.map((b) => ("text" in b ? b.text : "")).join("") : String(m.content);
        if (m.toolCallId === "tc_sa") spaceAHist = JSON.parse(txt) as Record<string, unknown>;
        if (m.toolCallId === "tc_cross") crossReadErr = JSON.parse(txt) as Record<string, unknown>;
      }
      return fauxAssistantMessage([fauxText("Checked Space A isolation.")]);
    };
    assert.equal(
      (
        await apiJson(daemon.url, tok, "POST", "/api/runtime/turn", {
          spaceId: spA.id,
          conversationId: "conv_a_probe",
          prompt: "Audit isolation",
          explicitWeight: "heavyweight",
        })
      ).status,
      200,
    );
    const spaceAStr = JSON.stringify(spaceAHist);
    assert.ok(spaceAStr.includes("turn_a_own"));
    assert.ok(spaceAStr.includes("SURVIVING_SPACE_A_TRACE_MARKER"));
    assert.equal(spaceAStr.includes("PERSONAL_B_ONLY_MARKER"), false, "Space B leaked into Space A");
    assert.equal(spaceAStr.includes("SHARED_MODE_A_ONLY_MARKER"), false, "Shared Space leaked into Space A");
    assert.equal(spaceAStr.includes("BOT1_HOME_ONLY_MARKER"), false, "Bot 1 Home leaked into Space A");
    assert.equal(spaceAStr.includes("BOT2_SPOKEN_IN_SPACE_A_MARKER"), false, "ShredPending Bot2 raw turn leaked into Space A");
    assert.equal(spaceAStr.includes("BOT2_CONTRIB_CHECKPOINT_MARKER"), false, "ShredPending Bot2 contributingBotIds trace leaked into Space A");
    assert.ok(JSON.stringify(crossReadErr).includes("HistoryTurnNotFound"), "Cross-space history_turn read must fail closed");

    // 2. Query from Shared Space Mode A: MUST see ONLY SHARED_MODE_A_ONLY_MARKER, ZERO personal spaces or bot homes!
    let sharedHist: Record<string, unknown> = {};
    let stepSh = 0;
    scriptHandler = (ctx) => {
      if (stepSh++ === 0) {
        return fauxAssistantMessage(
          [fauxToolCall("doc_search", { query: "ISO_PROBE_SHARED_TOKEN", sources: ["history"], limit: 50 }, { id: "tc_sh" })],
          { stopReason: "toolUse" },
        );
      }
      sharedHist = extractLastToolJson(ctx);
      return fauxAssistantMessage([fauxText("Checked Shared Space isolation.")]);
    };
    assert.equal(
      (
        await apiJson(daemon.url, tok, "POST", "/api/runtime/turn", {
          spaceId: spShared.id,
          conversationId: "conv_sh_probe",
          prompt: "Audit shared isolation",
          explicitWeight: "heavyweight",
        })
      ).status,
      200,
    );
    const sharedStr = JSON.stringify(sharedHist);
    assert.ok(sharedStr.includes("turn_shared_own"));
    assert.equal(sharedStr.includes("turn_a_own"), false, "Personal Space A leaked into Shared Space");
    assert.equal(sharedStr.includes("turn_b_own"), false, "Personal Space B leaked into Shared Space");
    assert.equal(sharedStr.includes("bturn_bot1_home"), false, "Bot Home leaked into Shared Space");

    // 3. Query from Bot 1 Home (POST /api/bots/:id/turn, space === null): MUST see ONLY BOT1_HOME_ONLY_MARKER + read_window(history_turn) works!
    let botHomeHist: Record<string, unknown> = {};
    let botHomeRead: Record<string, unknown> = {};
    let stepBot = 0;
    scriptHandler = (ctx) => {
      const s = stepBot++;
      if (s === 0) {
        return fauxAssistantMessage(
          [fauxToolCall("doc_search", { query: "ISO_PROBE_SHARED_TOKEN", sources: ["history"], limit: 50 }, { id: "tc_bh" })],
          { stopReason: "toolUse" },
        );
      }
      if (s === 1) {
        botHomeHist = extractLastToolJson(ctx);
        return fauxAssistantMessage(
          [fauxToolCall("doc_read_window", { targetKind: "history_turn", turnId: "bturn_bot1_home" }, { id: "tc_bhr" })],
          { stopReason: "toolUse" },
        );
      }
      botHomeRead = extractLastToolJson(ctx);
      return fauxAssistantMessage([fauxText("Checked Bot Home isolation.")]);
    };
    assert.equal(
      (
        await apiJson(daemon.url, tok, "POST", `/api/bots/${bot1.id}/turn`, {
          conversationId: "bconv_bot1_probe",
          prompt: "Audit bot home history",
          explicitWeight: "heavyweight",
        })
      ).status,
      200,
    );
    const botHomeStr = JSON.stringify(botHomeHist);
    assert.ok(botHomeStr.includes("bturn_bot1_home"));
    assert.equal(botHomeStr.includes("turn_a_own"), false, "Space A leaked into Bot Home");
    assert.equal(botHomeStr.includes("bturn_bot2_home"), false, "Bot 2 Home leaked into Bot 1 Home");
    assert.equal(botHomeStr.includes("turn_shared_own"), false, "Shared Space leaked into Bot Home");
    assert.ok(String(botHomeRead.content).includes("BOT1_HOME_ONLY_MARKER"));

    // 4. Space C in ShredPending (legal hold active): direct S2 backend history search & read MUST fail closed!
    daemon.store.recordChatTurn({
      id: "turn_c_held",
      spaceId: spC.id,
      compartmentId: spC.compartmentId,
      conversationId: "conv_c",
      turnWeight: "lightweight",
      userPrompt: "SHRED_PENDING_SPACE_C_MARKER",
      assistantReply: "Held reply",
      provider: "faux-iso",
      modelId: "s2-iso",
      createdAtMs: now,
    });
    const spCRec = daemon.kernel.appendRecord({
      id: "rec_hold_sp_c",
      compartment: spC.compartmentId,
      worldScope: "real",
      modality: "Is",
      provenance: "stated",
      portId: "daemon-port",
      plaintext: "hold-c",
    });
    daemon.store.trackCompartmentRecord(spC.compartmentId, spCRec.id);
    daemon.kernel.placeHold("hold_sp_c", spCRec.id, "audit_hold_c");
    const shredC = await apiJson(daemon.url, tok, "POST", `/api/compartments/${spC.compartmentId}/shred`);
    assert.equal(shredC.status, 200);
    assert.equal(shredC.json.status, "ShredPending");
    assert.equal(
      daemon.store.searchRawConversationTurns(
        { kind: "space", spaceId: spC.id, compartmentId: spC.compartmentId },
        { query: "SHRED_PENDING_SPACE_C_MARKER" },
      ).hits.length,
      0,
      "Store raw turn search must return 0 hits on ShredPending compartment",
    );
    const turnCBlocked = await apiJson(daemon.url, tok, "POST", "/api/runtime/turn", {
      spaceId: spC.id,
      prompt: "probe shredded space",
      explicitWeight: "heavyweight",
    });
    assert.equal(turnCBlocked.status, 410, "ShredPending Space must fail closed with 410");

    // Direct history-search engine & history_turn read window MUST also fail closed with CompartmentShredded on ShredPending
    const liveSpC = daemon.store.getSpace(spC.id)!;
    await assert.rejects(
      () =>
        searchSovereignHistory({
          deps: { dataDir, kernel: daemon.kernel, store: daemon.store, memoryStore: daemon.memoryStore },
          auth: { ok: true, principal: "human:local", isHuman: true },
          space: liveSpC,
          bot: null,
          args: S2DocSearchArgsSchema.parse({ query: "SHRED_PENDING_SPACE_C_MARKER", sources: ["history"] }),
          redactText: (s) => s,
        }),
      /CompartmentShredded/,
    );
    await assert.rejects(
      () =>
        readSovereignHistoryTurnWindow({
          deps: { dataDir, kernel: daemon.kernel, store: daemon.store, memoryStore: daemon.memoryStore },
          auth: { ok: true, principal: "human:local", isHuman: true },
          space: liveSpC,
          bot: null,
          args: S2DocReadWindowArgsSchema.parse({ targetKind: "history_turn", turnId: "turn_c_held" }),
          redactText: (s) => s,
        }),
      /CompartmentShredded/,
    );
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("W2.5-5: Zero secret leakage (Space secret, Cross-Space anonymous [REDACTED], unregistered key-shaped secret) + Zero existence oracle", async () => {
  const dataDir = makeTempDir("silan-w25-redact-");
  const SPACE_A_SECRET = "SpaceA_History_Pass_918273";
  const SPACE_B_SECRET = "SpaceB_Cross_Token_445566";
  const UNREGISTERED_KEY = makeRuntimeSecretLikeKey();

  let scriptHandler: ((ctx: Context) => ReturnType<typeof fauxAssistantMessage>) | null = null;
  const faux = fauxProvider({
    provider: "faux-red",
    tokensPerSecond: 1_000_000,
    models: [
      {
        id: "s2-red",
        name: "s2-red",
        contextWindow: 128_000,
        maxTokens: 4096,
        reasoning: false,
        cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0.1 },
      },
    ],
  });
  faux.setResponses(Array.from({ length: 20 }, () => (ctx: Context) => scriptHandler!(ctx)));
  const models = createModels();
  models.setProvider(faux.provider);

  const daemon = await createDaemon({
    dataDir,
    port: 0,
    models,
    defaultModel: { provider: "faux-red", modelId: "s2-red" },
    disableExternalHarnesses: true,
  });
  const tok = daemon.authToken!;

  try {
    const spA = (await apiJson(daemon.url, tok, "POST", "/api/spaces", { id: "spc_red_a", name: "Redact A" })).json.space as { id: string; compartmentId: string };
    const spB = (await apiJson(daemon.url, tok, "POST", "/api/spaces", { id: "spc_red_b", name: "Redact B" })).json.space as { id: string; compartmentId: string };

    assert.equal(
      (await apiJson(daemon.url, tok, "POST", "/api/secrets", { name: "SPACE_A_DB_PASS", kind: "generic", value: SPACE_A_SECRET, spaceId: spA.id })).status,
      201,
    );
    assert.equal(
      (await apiJson(daemon.url, tok, "POST", "/api/secrets", { name: "SPACE_B_CROSS_ORACLE_NAME", kind: "generic", value: SPACE_B_SECRET, spaceId: spB.id })).status,
      201,
    );

    const now = Date.now();
    daemon.store.recordChatTurn({
      id: "turn_red_1",
      spaceId: spA.id,
      compartmentId: spA.compartmentId,
      conversationId: "conv_red",
      turnWeight: "heavyweight",
      userPrompt: `REDACT_AUDIT_MARKER own=${SPACE_A_SECRET} cross=${SPACE_B_SECRET}`,
      assistantReply: `REDACT_AUDIT_MARKER unreg=${UNREGISTERED_KEY}`,
      provider: "faux-red",
      modelId: "s2-red",
      createdAtMs: now,
    });
    saveS2TurnTrajectory({
      dataDir,
      kernel: daemon.kernel,
      trajectory: {
        version: 1,
        turnId: "turn_red_1",
        runId: "run_red_1",
        conversationId: "conv_red",
        spaceId: spA.id,
        botId: null,
        botCompartmentId: null,
        compartmentId: spA.compartmentId,
        actorId: "human:local",
        messages: [
          {
            role: "toolResult",
            toolCallId: "tc_r1",
            toolName: "doc_read_window",
            content: `REDACT_AUDIT_MARKER trace dump own=${SPACE_A_SECRET} cross=${SPACE_B_SECRET} unreg=${UNREGISTERED_KEY}`,
            timestampMs: now + 10,
          },
        ],
        trace: makeFakeExecutionTrace("run_red_1"),
        createdAtMs: now,
      },
    });

    let histOut: Record<string, unknown> = {};
    let oracleOut: Record<string, unknown> = {};
    let winOut: Record<string, unknown> = {};
    let step = 0;
    scriptHandler = (ctx) => {
      const s = step++;
      if (s === 0) {
        return fauxAssistantMessage(
          [
            fauxToolCall("doc_search", { query: "REDACT_AUDIT_MARKER", sources: ["history"] }, { id: "tc_h" }),
            fauxToolCall("doc_search", { query: SPACE_B_SECRET, sources: ["history"] }, { id: "tc_ora" }),
            fauxToolCall("doc_read_window", { targetKind: "history_turn", turnId: "turn_red_1", startLine: 1, maxLines: 50 }, { id: "tc_w" }),
          ],
          { stopReason: "toolUse" },
        );
      }
      for (const m of ctx.messages) {
        if (m.role !== "toolResult") continue;
        const txt = Array.isArray(m.content) ? m.content.map((b) => ("text" in b ? b.text : "")).join("") : String(m.content);
        if (m.toolCallId === "tc_h") histOut = JSON.parse(txt) as Record<string, unknown>;
        if (m.toolCallId === "tc_ora") oracleOut = JSON.parse(txt) as Record<string, unknown>;
        if (m.toolCallId === "tc_w") winOut = JSON.parse(txt) as Record<string, unknown>;
      }
      return fauxAssistantMessage([fauxText("Redaction verified.")]);
    };

    assert.equal(
      (
        await apiJson(daemon.url, tok, "POST", "/api/runtime/turn", {
          spaceId: spA.id,
          conversationId: "conv_red_probe",
          prompt: "Check audit marker in history",
          explicitWeight: "heavyweight",
        })
      ).status,
      200,
    );

    const combined = `${JSON.stringify(histOut)}\n${JSON.stringify(winOut)}`;
    assert.ok(combined.includes("REDACT_AUDIT_MARKER"), "Searchable marker must be returned");
    assert.ok(combined.includes("[REDACTED"), "Redaction markers must be present");
    assert.equal(combined.includes(SPACE_A_SECRET), false, "Space A secret leaked");
    assert.equal(combined.includes(SPACE_B_SECRET), false, "Cross-space Space B secret leaked");
    assert.equal(combined.includes("SPACE_B_CROSS_ORACLE_NAME"), false, "Cross-space secret name oracle leaked");
    assert.equal(combined.includes(UNREGISTERED_KEY), false, "Unregistered key-shaped secret leaked");
    assert.equal(
      ((oracleOut.history ?? []) as unknown[]).length,
      0,
      "Direct search for cross-space secret value must return 0 hits (zero existence oracle)",
    );
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("W2.5-6: 0-Byte Physical Forgetting across turns_fts, daemon.sqlite / -wal / -shm, and encrypted S2 artifacts on compartment shred", async () => {
  const dataDir = makeTempDir("silan-w25-zero-");
  const SPACE_CANARY = "CANARY_PHYSICAL_FORGET_SPACE_982341";
  const TRACE_CANARY = "CANARY_PHYSICAL_FORGET_TRACE_774129";
  const BOT_CANARY = "CANARY_PHYSICAL_FORGET_BOTHOME_661092";
  const SURVIVOR_MARKER = "SURVIVOR_SPACE_INTACT_MARKER_334455";

  const daemon = await createDaemon({ dataDir, port: 0, disableExternalHarnesses: true });
  const tok = daemon.authToken!;

  try {
    const spKeep = (await apiJson(daemon.url, tok, "POST", "/api/spaces", { id: "spc_keep", name: "Keep Space" })).json.space as { id: string; compartmentId: string };
    const spForget = (await apiJson(daemon.url, tok, "POST", "/api/spaces", { id: "spc_forget", name: "Forget Space" })).json.space as { id: string; compartmentId: string };
    const botForget = (
      await apiJson(daemon.url, tok, "POST", "/api/bots", {
        name: "Forget Bot",
        handle: "forget-bot",
        personaPrompt: "Temporary bot",
      })
    ).json.bot as { id: string; compartmentId: string };

    const now = Date.now();
    daemon.store.recordChatTurn({
      id: "turn_keep_1",
      spaceId: spKeep.id,
      compartmentId: spKeep.compartmentId,
      conversationId: "conv_keep",
      turnWeight: "lightweight",
      userPrompt: `Keep this ${SURVIVOR_MARKER}`,
      assistantReply: "Preserved reply",
      provider: "local",
      modelId: "test",
      createdAtMs: now,
    });
    daemon.store.recordChatTurn({
      id: "turn_forget_1",
      spaceId: spForget.id,
      compartmentId: spForget.compartmentId,
      conversationId: "conv_forget",
      turnWeight: "heavyweight",
      userPrompt: `Sensitive prompt ${SPACE_CANARY}`,
      assistantReply: `Sensitive reply repeating ${SPACE_CANARY}`,
      provider: "local",
      modelId: "test",
      createdAtMs: now,
    });
    saveS2TurnTrajectory({
      dataDir,
      kernel: daemon.kernel,
      trajectory: {
        version: 1,
        turnId: "turn_forget_1",
        runId: "run_forget_1",
        conversationId: "conv_forget",
        spaceId: spForget.id,
        botId: null,
        botCompartmentId: null,
        compartmentId: spForget.compartmentId,
        actorId: "human:local",
        messages: [{ role: "toolResult", toolCallId: "tc_f1", toolName: "doc_search", content: TRACE_CANARY }],
        trace: makeFakeExecutionTrace("run_forget_1"),
        createdAtMs: now,
      },
    });
    daemon.store.bots.recordBotChatTurn({
      id: "bturn_forget_1",
      botId: botForget.id,
      compartmentId: botForget.compartmentId,
      conversationId: "bconv_forget",
      turnWeight: "lightweight",
      userPrompt: `Bot home prompt ${BOT_CANARY}`,
      assistantReply: `Bot home reply ${BOT_CANARY}`,
      provider: "local",
      modelId: "test",
      harness: "s2",
      createdAtMs: now,
    });

    // Confirm indexed before shred
    assert.equal(
      daemon.store.searchRawConversationTurns(
        { kind: "space", spaceId: spForget.id, compartmentId: spForget.compartmentId },
        { query: SPACE_CANARY },
      ).hits.length,
      1,
    );
    assert.equal(
      daemon.store.searchRawConversationTurns(
        { kind: "bot_home", botId: botForget.id, compartmentId: botForget.compartmentId },
        { query: BOT_CANARY },
      ).hits.length,
      1,
    );

    // Shred both spForget and botForget
    assert.equal(
      (await apiJson(daemon.url, tok, "POST", `/api/compartments/${spForget.compartmentId}/shred`)).status,
      200,
    );
    assert.equal(
      (await apiJson(daemon.url, tok, "POST", `/api/compartments/${botForget.compartmentId}/shred`)).status,
      200,
    );

    // Assert 0 rows in turns_fts for both shredded compartments
    const db = daemon.store.getDatabase();
    const ftsLeftSpace = Number(
      (db.prepare(`SELECT COUNT(*) AS cnt FROM turns_fts WHERE compartment_id = ?`).get(spForget.compartmentId) as { cnt: number }).cnt,
    );
    const ftsLeftBot = Number(
      (db.prepare(`SELECT COUNT(*) AS cnt FROM turns_fts WHERE compartment_id = ?`).get(botForget.compartmentId) as { cnt: number }).cnt,
    );
    assert.equal(ftsLeftSpace, 0, "turns_fts must have 0 rows for shredded Space");
    assert.equal(ftsLeftBot, 0, "turns_fts must have 0 rows for shredded Bot");

    // Assert encrypted artifacts directory for shredded Space is gone
    assert.equal(fs.existsSync(path.join(dataDir, "artifacts", spForget.compartmentId)), false);

    // Binary scan across daemon.sqlite, daemon.sqlite-wal, daemon.sqlite-shm: 0 bytes of either canary!
    for (const suffix of ["", "-wal", "-shm"]) {
      const filePath = `${daemon.store.dbPath}${suffix}`;
      if (!fs.existsSync(filePath)) continue;
      const rawBuf = fs.readFileSync(filePath);
      assert.equal(
        rawBuf.indexOf(Buffer.from(SPACE_CANARY, "utf8")),
        -1,
        `Found forbidden SPACE_CANARY bytes in ${path.basename(filePath)}`,
      );
      assert.equal(
        rawBuf.indexOf(Buffer.from("PHYSICAL_FORGET_SPACE", "utf8")),
        -1,
        `Found forbidden SPACE_CANARY trigram bytes in ${path.basename(filePath)}`,
      );
      assert.equal(
        rawBuf.indexOf(Buffer.from(BOT_CANARY, "utf8")),
        -1,
        `Found forbidden BOT_CANARY bytes in ${path.basename(filePath)}`,
      );
      assert.equal(
        rawBuf.indexOf(Buffer.from("PHYSICAL_FORGET_BOTHOME", "utf8")),
        -1,
        `Found forbidden BOT_CANARY trigram bytes in ${path.basename(filePath)}`,
      );
    }

    // Survivor Space remains intact and searchable in turns_fts
    assert.deepEqual(
      daemon.store
        .searchRawConversationTurns(
          { kind: "space", spaceId: spKeep.id, compartmentId: spKeep.compartmentId },
          { query: SURVIVOR_MARKER },
        )
        .hits.map((h) => h.turn.id),
      ["turn_keep_1"],
    );
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
