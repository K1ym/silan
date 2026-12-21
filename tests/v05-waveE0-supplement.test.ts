import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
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
  getCurrentTools,
} from "@earendil-works/pi-ai";
import { createDaemon } from "../apps/daemon/src/index.ts";
import { buildTurnRedactor } from "../apps/daemon/src/runtime/tools.ts";
import { createSsrfSafeFetch } from "../packages/ports/src/net/ssrf-dispatcher.ts";
import { OutputRedactor } from "../packages/secrets/src/index.ts";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function apiJson(
  baseUrl: string,
  token: string,
  method: string,
  route: string,
  body?: unknown,
): Promise<{ status: number; json: Record<string, unknown>; text: string }> {
  const res = await fetch(`${baseUrl}${route}`, {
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
    json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    json = { raw: text };
  }
  return { status: res.status, json, text };
}

function parseSseFrames(raw: string): Array<{ event: string; data: Record<string, unknown> }> {
  const frames: Array<{ event: string; data: Record<string, unknown> }> = [];
  for (const block of raw.split("\n\n")) {
    const lines = block.split("\n").map((l) => l.trim()).filter(Boolean);
    if (lines.length === 0) continue;
    let event = "message";
    let dataStr = "";
    for (const line of lines) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) dataStr += line.slice(5).trim();
    }
    if (!dataStr) continue;
    try {
      frames.push({ event, data: JSON.parse(dataStr) as Record<string, unknown> });
    } catch {
      frames.push({ event, data: { raw: dataStr } });
    }
  }
  return frames;
}

test("E0-S1: Prefix-sensitive 0-lag streaming redaction preserves strict dual-scope isolation and all encoding/overlap/flush variants", async () => {
  // 1. Same-fixture first-character holdback comparison: 3 long vault secrets + active API key
  const longSec1 = `sk-live-LONG_SECRET_ONE_${"A1b2C3d4E5".repeat(9)}`; // 114 chars -> double-URL / b64 variants > 300 chars!
  const longSec2 = `ghp_LONG_SECRET_TWO_${"F6g7H8j9K0".repeat(9)}`;
  const longSec3 = `secret/with/slash&plus+eq=${"M1n2P3q4R5".repeat(8)}`; // 106 chars -> %252F double-encoded > 260 chars
  const activeKey = `sk-proj-ACTIVE_TURN_API_KEY_${"Z9y8X7w6V5".repeat(8)}`;

  const baseRedactor = new OutputRedactor();
  baseRedactor.register("SEC_1", longSec1);
  baseRedactor.register("SEC_2", longSec2);
  baseRedactor.register("SEC_3", longSec3);

  // Prior fixed-window holdback on this exact fixture would hold back (baseRedactor.maxPatternLength()-1) + (keyRedactor.maxPatternLength()-1) >= 450+ chars!
  const legacyFixedWindow = (baseRedactor.maxPatternLength() - 1) + (activeKey.length - 1);
  assert.ok(legacyFixedWindow >= 250, `Expected legacy holdback >= 250 chars, got ${legacyFixedWindow}`);

  const turnRed = buildTurnRedactor(baseRedactor, activeKey);
  const prose = "你好世界！这是一段 40 字符左右的普通中英文流式回复 Hello World!";
  const firstEmitted = turnRed.pushText(prose);
  assert.equal(firstEmitted, prose, "Ordinary non-secret prose MUST emit with 0-character holdback!");
  assert.equal(turnRed.flushText(), "", "0 bytes should remain buffered after non-secret prose");

  // 2. Strict dual-scope isolation: an empty baseRedactor (space-scoped caller) MUST NOT redact longSec1,
  //    while STILL redacting its own activeKey!
  const isolatedBase = new OutputRedactor();
  const isolatedTurn = buildTurnRedactor(isolatedBase, activeKey);
  const isoOut = isolatedTurn.pushText(`other=${longSec1} mine=${activeKey}`) + isolatedTurn.flushText();
  assert.equal(isoOut.includes(longSec1), true, "Dual-scope isolation: isolated baseRedactor must NOT redact unauthorized vault secret");
  assert.equal(isoOut.includes(activeKey), false, "Dual-scope isolation: keyRedactor MUST still redact active turn API key");
  isolatedTurn.clear();

  // 3. Overlapping patterns, JSON-escaped, Base64/shifted-Base64, case-insensitive %xx (%2f/%2F), double-URL-encoded, cross-chunk splits & flush
  const overlapRed = new OutputRedactor();
  overlapRed.register("SHORT_KEY", "TOKEN_ABC");
  overlapRed.register("LONG_KEY", "TOKEN_ABC_LONGER_SECRET");
  const slashVal = "a/b+c=d/e/f/g/h";
  overlapRed.register("SLASH_KEY", slashVal);
  const slashEncLower = encodeURIComponent(slashVal).toLowerCase(); // %2f, %2b, %3d lowercase!
  const slashEncUpper = encodeURIComponent(slashVal); // %2F, %2B, %3D uppercase hex while preserving literal case!
  const slashDouble = encodeURIComponent(encodeURIComponent(slashVal));
  const slashDoubleLower = encodeURIComponent(slashEncLower); // %252f, %252b, %253d lowercase double-URL-encoded (`QA NB-3`)!
  const slashB64 = Buffer.from(slashVal, "utf8").toString("base64");
  const slashShifted = Buffer.from(`prefix:${slashVal}`, "utf8").toString("base64");

  // Stream overlapping LONG_KEY char-by-char: must NOT prematurely fire SHORT_KEY!
  const streamCheck = (input: string, step = 2) => {
    const tr = buildTurnRedactor(overlapRed);
    let acc = "";
    for (let i = 0; i < input.length; i += step) acc += tr.pushText(input.slice(i, i + step));
    acc += tr.flushText();
    return acc;
  };
  const overlapOut = streamCheck("prefix TOKEN_ABC_LONGER_SECRET suffix");
  assert.equal(overlapOut, "prefix [REDACTED:LONG_KEY] suffix", "Leftmost-longest overlap MUST hold past SHORT_KEY and match LONG_KEY");
  assert.equal(streamCheck(`lower=${slashEncLower} ok`).includes(slashEncLower), false, "Case-insensitive lowercase %2f MUST redact across chunks");
  assert.equal(streamCheck(`upper=${slashEncUpper} ok`).includes(slashEncUpper), false, "Uppercase %2F MUST redact across chunks");
  assert.equal(streamCheck(`dbl=${slashDouble} ok`).includes(slashDouble), false, "Double-URL-encoded secret MUST redact across chunks");
  assert.equal(streamCheck(`dblLower=${slashDoubleLower} ok`, 1).includes(slashDoubleLower), false, "Lowercase double-URL-encoded %252f MUST redact across 1-char splits");
  assert.equal(streamCheck(`b64=${slashB64} ok`).includes(slashB64), false, "Base64 secret MUST redact across chunks");
  assert.equal(streamCheck(`shift=${slashShifted} ok`).includes(slashShifted.slice(12)), false, "Shifted Base64 secret MUST redact across chunks");

  // 4. End-to-end live SSE on POST /api/runtime/turn with 3 long vault secrets emits first text_delta immediately!
  const dir = makeTempDir("silan-e0-s1-");
  const UNREG_PEM = "-----BEGIN RSA PRIVATE KEY-----";
  const UNREG_GOOGLE = "AIzaSyD12345678901234567890123456-https";
  const UNREG_OPENAI = "sk-proj-UNREGISTERED_MODEL_OUTPUT_KEY_1234567890";
  const UNREG_OVERLONG = `sk-ant-api${"0".repeat(4500)}`;
  const UNREG_MODEL_PAYLOAD = `Leaks: ${UNREG_PEM}\nMIIE | ${UNREG_GOOGLE}://example.com | ${UNREG_OPENAI} | ${UNREG_OVERLONG} end`;

  const faux = fauxProvider({
    provider: "faux-s1",
    tokensPerSecond: 1_000_000,
    models: [{ id: "m1", name: "m1", contextWindow: 64_000, maxTokens: 4096, reasoning: false, cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0.1 } }],
  });
  faux.setResponses([
    fauxAssistantMessage([fauxText("你好，这是一条即时流式回复。")]),
    fauxAssistantMessage([fauxText(UNREG_MODEL_PAYLOAD)]),
    fauxAssistantMessage([fauxText(UNREG_MODEL_PAYLOAD)]),
  ]);
  const models = createModels();
  models.setProvider(faux.provider);

  const daemon = await createDaemon({ dataDir: dir, port: 0, models });
  try {
    const sp = (await apiJson(daemon.url, daemon.authToken!, "POST", "/api/spaces", { name: "StreamSpace" })).json.space as { id: string };
    await apiJson(daemon.url, daemon.authToken!, "POST", "/api/secrets", { name: "V1", value: longSec1, spaceId: sp.id });
    await apiJson(daemon.url, daemon.authToken!, "POST", "/api/secrets", { name: "V2", value: longSec2, spaceId: sp.id });
    await apiJson(daemon.url, daemon.authToken!, "POST", "/api/secrets", { name: "V3", value: longSec3, spaceId: sp.id });

    const sseRes = await fetch(`${daemon.url}/api/runtime/turn`, {
      method: "POST",
      headers: { authorization: `Bearer ${daemon.authToken!}`, "content-type": "application/json" },
      body: JSON.stringify({
        spaceId: sp.id,
        provider: "faux-s1",
        modelId: "m1",
        prompt: "测试流式",
        stream: true,
      }),
    });
    assert.equal(sseRes.status, 200);
    const frames = parseSseFrames(await sseRes.text());
    const textDeltas = frames.filter((f) => f.event === "text_delta").map((f) => String(f.data.delta ?? ""));
    assert.ok(textDeltas.length >= 1, "Must emit text_delta frames before done");
    assert.equal(textDeltas.join(""), "你好，这是一条即时流式回复。");

    // 5. R2-B3 / QA-B1: Unregistered model-output secrets MUST be scrubbed across SSE text_delta, SSE event: done,
    //    JSON replies, AND persisted SQLite chat_turns!
    const leakSseRes = await fetch(`${daemon.url}/api/runtime/turn`, {
      method: "POST",
      headers: { authorization: `Bearer ${daemon.authToken!}`, "content-type": "application/json" },
      body: JSON.stringify({ spaceId: sp.id, provider: "faux-s1", modelId: "m1", prompt: "leak sse", stream: true }),
    });
    assert.equal(leakSseRes.status, 200);
    const leakSseRaw = await leakSseRes.text();
    for (const rawSec of [UNREG_PEM, "AIzaSyD12345678901234567890123456", UNREG_OPENAI, "sk-ant-api000000000000"]) {
      assert.equal(leakSseRaw.includes(rawSec), false, `Live SSE (deltas + done) MUST NEVER leak unregistered secret (${rawSec.slice(0, 16)})`);
    }

    const leakJsonRes = await apiJson(daemon.url, daemon.authToken!, "POST", "/api/runtime/turn", {
      spaceId: sp.id,
      provider: "faux-s1",
      modelId: "m1",
      prompt: "leak json",
    });
    assert.equal(leakJsonRes.status, 200);
    for (const rawSec of [UNREG_PEM, "AIzaSyD12345678901234567890123456", UNREG_OPENAI, "sk-ant-api000000000000"]) {
      assert.equal(leakJsonRes.text.includes(rawSec), false, `Live JSON reply MUST NEVER leak unregistered secret (${rawSec.slice(0, 16)})`);
    }

    const persistedTurns = await apiJson(daemon.url, daemon.authToken!, "GET", `/api/spaces/${sp.id}/turns`);
    assert.equal(persistedTurns.status, 200);
    for (const rawSec of [UNREG_PEM, "AIzaSyD12345678901234567890123456", UNREG_OPENAI, "sk-ant-api000000000000"]) {
      assert.equal(persistedTurns.text.includes(rawSec), false, `Persisted chat_turns MUST NEVER store unregistered secret (${rawSec.slice(0, 16)})`);
    }
  } finally {
    await daemon.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("E0-S2: POST /api/quick-summon backward-compatible JSON + additive stream: true isomorphic SSE & disconnect abort", async () => {
  const dir = makeTempDir("silan-e0-s2-");
  const CANARY_KEY = "sk-proj-QUICKSUMMON_SECRET_KEY_1234567890AB";
  let abortObserved = false;
  let blockSlowTurn = false;

  const faux = fauxProvider({
    provider: "faux-s2",
    tokensPerSecond: 1_000_000,
    models: [{ id: "m1", name: "m1", contextWindow: 64_000, maxTokens: 4096, reasoning: true, cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0.1 } }],
  });
  faux.setResponses([
    () => fauxAssistantMessage([fauxText("JSON mode answer")]),
    () => fauxAssistantMessage([fauxThinking("Quick reasoning"), fauxText(`Streamed answer leaking ${CANARY_KEY} safely`)]),
    (_ctx, opts) =>
      new Promise((resolve, reject) => {
        if (!blockSlowTurn) { resolve(fauxAssistantMessage([fauxText("fast")])); return; }
        const onAbort = () => { abortObserved = true; reject(new Error("AbortedByQuickSummonDisconnect")); };
        if (opts?.signal?.aborted) { onAbort(); return; }
        opts?.signal?.addEventListener("abort", onAbort, { once: true });
      }),
  ]);
  const models = createModels();
  models.setProvider(faux.provider);

  const daemon = await createDaemon({
    dataDir: dir,
    port: 0,
    models,
    defaultModel: { provider: "faux-s2", modelId: "m1" },
  });
  try {
    const sp = (await apiJson(daemon.url, daemon.authToken!, "POST", "/api/spaces", { name: "QuickSpace" })).json.space as { id: string };
    await apiJson(daemon.url, daemon.authToken!, "POST", "/api/secrets", { name: "QS_SECRET", value: CANARY_KEY, spaceId: sp.id });

    // 1. Default omitted stream -> exact backward-compatible JSON
    const jsonRes = await apiJson(daemon.url, daemon.authToken!, "POST", "/api/quick-summon", {
      spaceId: sp.id,
      text: "What is the plan?",
      mode: "ask",
    });
    assert.equal(jsonRes.status, 200);
    assert.equal(jsonRes.json.replyText, "JSON mode answer");

    // 2. stream: true -> isomorphic SSE frames (meta, thinking_delta, text_delta, done) with secret redacted!
    const sseRes = await fetch(`${daemon.url}/api/quick-summon`, {
      method: "POST",
      headers: { authorization: `Bearer ${daemon.authToken!}`, "content-type": "application/json" },
      body: JSON.stringify({ spaceId: sp.id, text: "Stream me", mode: "ask", stream: true }),
    });
    assert.equal(sseRes.status, 200);
    assert.ok((sseRes.headers.get("content-type") ?? "").includes("text/event-stream"));
    const rawSse = await sseRes.text();
    assert.equal(rawSse.includes(CANARY_KEY), false, "Quick-summon SSE must redact vault secrets");
    const frames = parseSseFrames(rawSse);
    const evTypes = frames.map((f) => f.event);
    assert.ok(evTypes.includes("meta"), "Must emit meta");
    assert.ok(evTypes.includes("thinking_delta"), "Must emit thinking_delta");
    assert.ok(evTypes.includes("text_delta"), "Must emit text_delta");
    assert.ok(evTypes.includes("done"), "Must emit done");

    // 3. stream: true with clip_to_space emits clean meta -> done SSE!
    const clipSse = await fetch(`${daemon.url}/api/quick-summon`, {
      method: "POST",
      headers: { authorization: `Bearer ${daemon.authToken!}`, "content-type": "application/json" },
      body: JSON.stringify({ spaceId: sp.id, text: "Clip this thought", mode: "clip_to_space", stream: true }),
    });
    assert.equal(clipSse.status, 200);
    const clipFrames = parseSseFrames(await clipSse.text());
    assert.ok(clipFrames.some((f) => f.event === "meta"));
    assert.ok(clipFrames.some((f) => f.event === "done"));

    // 4. Client disconnect on stream: true aborts upstream model call!
    blockSlowTurn = true;
    const ac = new AbortController();
    const pending = fetch(`${daemon.url}/api/quick-summon`, {
      method: "POST",
      headers: { authorization: `Bearer ${daemon.authToken!}`, "content-type": "application/json" },
      body: JSON.stringify({ spaceId: sp.id, text: "Slow stream", mode: "ask", stream: true }),
      signal: ac.signal,
    }).catch(() => null);
    await new Promise((r) => setTimeout(r, 60));
    ac.abort();
    await pending;
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(abortObserved, true, "Quick-summon SSE disconnect MUST abort upstream model stream");
  } finally {
    await daemon.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("E0-S3: Single-turn model path recovers from empty toolUse reply via bounded 1-shot continuation or localized fallback (JSON & SSE)", async () => {
  const dir = makeTempDir("silan-e0-s3-");
  const seenToolCounts: number[] = [];

  const faux = fauxProvider({
    provider: "faux-s3",
    tokensPerSecond: 1_000_000,
    models: [{ id: "m1", name: "m1", contextWindow: 64_000, maxTokens: 4096, reasoning: false, cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0.1 } }],
  });
  faux.setResponses([
    // Case 1 (/api/runtime/turn JSON): primary returns toolUse + empty text -> continuation returns real prose!
    (ctx) => {
      seenToolCounts.push(getCurrentTools(ctx.messages).length);
      return fauxAssistantMessage([fauxToolCall("memory_search", { query: "q" })], { stopReason: "toolUse" });
    },
    (ctx) => {
      seenToolCounts.push(getCurrentTools(ctx.messages).length);
      return fauxAssistantMessage([fauxText("这是无工具续写补全后的完整回复。")]);
    },
    // Case 2 (/api/runtime/turn SSE): primary returns toolUse + empty text, continuation ALSO returns empty -> localized fallback!
    () => fauxAssistantMessage([fauxToolCall("memory_search", { query: "q2" })], { stopReason: "toolUse" }),
    () => fauxAssistantMessage([fauxText("   ")]),
    // Case 3 (/api/bots/:id/turn JSON): primary returns toolUse + empty text -> continuation succeeds!
    () => fauxAssistantMessage([fauxToolCall("memory_search", { query: "q3" })], { stopReason: "toolUse" }),
    () => fauxAssistantMessage([fauxText("Bot direct prose continuation succeeded.")]),
    // Case 4 (/api/runtime/turn SSE, Red-Team #7): continuation streams held-back `"sk-"` candidate then errors -> ZERO trailing `"sk-"` after fallback!
    () => fauxAssistantMessage([fauxToolCall("memory_search", { query: "q4" })], { stopReason: "toolUse" }),
    () => fauxAssistantMessage([fauxText("sk-")], { stopReason: "error", errorMessage: "SimulatedContinuationAbort" }),
  ]);
  const models = createModels();
  models.setProvider(faux.provider);

  const daemon = await createDaemon({ dataDir: dir, port: 0, models });
  try {
    const sp = (await apiJson(daemon.url, daemon.authToken!, "POST", "/api/spaces", { name: "FallbackSpace" })).json.space as { id: string };
    const bot = (await apiJson(daemon.url, daemon.authToken!, "POST", "/api/bots", {
      name: "FallbackBot",
      handle: "fallbackbot",
      personaPrompt: "Helpful assistant",
      toolWhitelist: ["get_situation", "memory_search", "open_memory"],
      defaultProvider: "faux-s3",
      defaultModel: "m1",
    })).json.bot as { id: string };
    await apiJson(daemon.url, daemon.authToken!, "POST", `/api/spaces/${sp.id}/bots`, { botId: bot.id });

    // 1. /api/runtime/turn JSON: continuation recovers prose AND preserves original mountedToolNames
    const r1 = await apiJson(daemon.url, daemon.authToken!, "POST", "/api/runtime/turn", {
      spaceId: sp.id,
      provider: "faux-s3",
      modelId: "m1",
      explicitWeight: "heavyweight",
      prompt: "请帮我总结一下当前空间状态",
    });
    assert.equal(r1.status, 200);
    assert.equal(r1.json.replyText, "这是无工具续写补全后的完整回复。");
    assert.ok(seenToolCounts[0] > 0, "Primary heavyweight turn MUST still mount tools");
    assert.equal(seenToolCounts[1], 0, "Bounded continuation MUST run with tools: []");
    const mRes1 = r1.json.modelResult as { mountedToolNames?: string[] } | null;
    assert.ok(Array.isArray(mRes1?.mountedToolNames) && mRes1.mountedToolNames.length > 0, "Original mountedToolNames must be preserved");

    // 2. /api/runtime/turn SSE: when continuation also empties, localized non-empty fallback is streamed before done!
    const sse2 = await fetch(`${daemon.url}/api/runtime/turn`, {
      method: "POST",
      headers: { authorization: `Bearer ${daemon.authToken!}`, "content-type": "application/json" },
      body: JSON.stringify({
        spaceId: sp.id,
        provider: "faux-s3",
        modelId: "m1",
        prompt: "请帮我查看任务",
        stream: true,
      }),
    });
    assert.equal(sse2.status, 200);
    const frames2 = parseSseFrames(await sse2.text());
    const deltas2 = frames2.filter((f) => f.event === "text_delta").map((f) => String(f.data.delta ?? "")).join("");
    const done2 = frames2.find((f) => f.event === "done");
    assert.ok(deltas2.trim().length > 0, "SSE MUST emit non-empty fallback text_delta");
    assert.ok(String(done2?.data.replyText ?? "").trim().length > 0, "SSE done replyText must NEVER be empty");

    // 3. /api/bots/:id/turn JSON: continuation recovers non-empty replyText!
    const r3 = await apiJson(daemon.url, daemon.authToken!, "POST", `/api/bots/${bot.id}/turn`, {
      provider: "faux-s3",
      modelId: "m1",
      prompt: "Summarize for me",
    });
    assert.equal(r3.status, 200);
    assert.equal(r3.json.replyText, "Bot direct prose continuation succeeded.");

    // 4. Red-Team #7: failed continuation emitting held-back `"sk-"` MUST NOT leak trailing `"sk-"` after localized fallback!
    const sse4 = await fetch(`${daemon.url}/api/runtime/turn`, {
      method: "POST",
      headers: { authorization: `Bearer ${daemon.authToken!}`, "content-type": "application/json" },
      body: JSON.stringify({
        spaceId: sp.id,
        provider: "faux-s3",
        modelId: "m1",
        prompt: "Check failed retry tail flush",
        stream: true,
      }),
    });
    assert.equal(sse4.status, 200);
    const frames4 = parseSseFrames(await sse4.text());
    const deltas4 = frames4.filter((f) => f.event === "text_delta").map((f) => String(f.data.delta ?? "")).join("");
    const done4 = frames4.find((f) => f.event === "done");
    const doneReply4 = String(done4?.data.replyText ?? "");
    assert.ok(doneReply4.trim().length > 0, "Fallback replyText must be non-empty");
    assert.equal(deltas4, doneReply4, "Concatenated SSE text_delta frames MUST equal done.replyText with ZERO trailing 'sk-'");
    assert.equal(deltas4.includes("sk-"), false, "Held-back failed continuation prefix 'sk-' MUST NOT flush after fallback");
  } finally {
    await daemon.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("E0-M1: POST /api/settings/model/fetch-models enforces 403, parses all 4 formats, blocks redirects/oversize/daemonPort/IMDS & leaks 0 secrets", async () => {
  const dir = makeTempDir("silan-e0-m1-");
  const HUMAN_TOK = "tok-e0-m1-human-unrestricted-01";
  const SPACE_TOK = "tok-e0-m1-space-scoped-01";
  const VAULT_SECRET = "sk-ant-VAULT_FETCH_SECRET_9988776655";
  let spaceIdRef = "";

  // Mock multi-protocol upstream server (OpenAI, Ollama fallback, Anthropic, Gemini, Redirect, Oversize)
  const receivedHeaders: Array<{ url: string; headers: http.IncomingHttpHeaders }> = [];
  const upstream = http.createServer((req, res) => {
    const url = req.url ?? "/";
    receivedHeaders.push({ url, headers: req.headers });
    if (url === "/openai/v1/models") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          data: [
            { id: "gpt-5.4", owned_by: "openai" },
            { id: "o3-mini", context_length: 200000 },
            {
              id: "big-output-model",
              display_name: "N".repeat(200),
              context_length: 1_000_000,
              max_tokens: 300_000,
              reasoning: true,
              thinking_efforts: ["off", "low", "medium", "high", "invalid_ignored", "high"],
            },
            { id: "tiny-meta-model", context_length: 128, max_tokens: 8 },
          ],
        }),
      );
      return;
    }
    if (url === "/ollama/v1/models") {
      res.writeHead(404);
      res.end("not found");
      return;
    }
    if (url === "/ollama/api/tags") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ models: [{ name: "qwen3:8b", model: "qwen3:8b" }] }));
      return;
    }
    if (url === "/anthropic/v1/models") {
      assert.equal(req.headers["x-api-key"], VAULT_SECRET);
      assert.equal(req.headers["anthropic-version"], "2023-06-01");
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "claude-sonnet-4-5", display_name: "Claude Sonnet 4.5" }] }));
      return;
    }
    if (url === "/gemini/v1beta/models") {
      assert.equal(req.headers["x-goog-api-key"], "gem-inline-key-123456");
      assert.equal(url.includes("key="), false, "Gemini key MUST travel in x-goog-api-key header, NEVER query param");
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        models: [{ name: "models/gemini-2.5-pro", displayName: "Gemini 2.5 Pro", inputTokenLimit: 1_000_000, outputTokenLimit: 65_536 }],
      }));
      return;
    }
    if (url === "/redirect/v1/models") {
      res.writeHead(302, { location: "http://evil.example.com/steal" });
      res.end();
      return;
    }
    if (url === "/oversize/v1/models") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end("x".repeat(2 * 1024 * 1024 + 4096));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", r));
  const upPort = (upstream.address() as { port: number }).port;

  // Test ssrf-dispatcher cross-origin x-api-key / x-goog-api-key / api-key stripping directly too!
  const targetSrv = http.createServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({
      hasAuth: Boolean(req.headers.authorization),
      hasXApiKey: Boolean(req.headers["x-api-key"]),
      hasXGoog: Boolean(req.headers["x-goog-api-key"]),
      hasApiKey: Boolean(req.headers["api-key"]),
    }));
  });
  await new Promise<void>((r) => targetSrv.listen(0, "127.0.0.1", r));
  const tgtPort = (targetSrv.address() as { port: number }).port;
  const redirSrv = http.createServer((_req, res) => {
    res.writeHead(302, { location: `http://127.0.0.1:${tgtPort}/dest` });
    res.end();
  });
  await new Promise<void>((r) => redirSrv.listen(0, "127.0.0.1", r));
  const redirPort = (redirSrv.address() as { port: number }).port;

  const dnsLookupHits: string[] = [];
  const daemon = await createDaemon({
    dataDir: dir,
    port: 0,
    netDnsLookup: async (hostname) => {
      dnsLookupHits.push(hostname);
      if (hostname === "rebind-imds.example") return [{ address: "169.254.169.254", family: 4 }];
      if (hostname === "rebind-ali-imds.example") return [{ address: "100.100.100.200", family: 4 }];
      if (hostname === "rebind-mapped-imds.example") return [{ address: "::ffff:169.254.169.254", family: 6 }];
      if (hostname === "127.0.0.1" || hostname === "localhost") return [{ address: "127.0.0.1", family: 4 }];
      return [{ address: "93.184.216.34", family: 4 }];
    },
    authenticator: (req) => {
      const b = req.authorization?.replace(/^Bearer\s+/i, "").trim();
      if (b === HUMAN_TOK) return { ok: true, principal: "human:root", isHuman: true };
      if (b === SPACE_TOK && spaceIdRef) return { ok: true, principal: "human:space", isHuman: true, spaceId: spaceIdRef };
      return { ok: false, reason: "InvalidToken" };
    },
  });

  try {
    const sp = (await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/spaces", { name: "M1Space" })).json.space as { id: string };
    spaceIdRef = sp.id;
    await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/secrets", { name: "ANTHROPIC_CATALOG_KEY", value: VAULT_SECRET });

    // 1. Space-scoped caller -> 403 SovereignGateDenied
    const denied = await apiJson(daemon.url, SPACE_TOK, "POST", "/api/settings/model/fetch-models", {
      baseUrl: `http://127.0.0.1:${upPort}/openai/v1`,
    });
    assert.equal(denied.status, 403);

    // 2. OpenAI /models
    const rOpenAi = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/settings/model/fetch-models", {
      baseUrl: `http://127.0.0.1:${upPort}/openai/v1`,
      apiFormat: "openai-completions",
      apiKey: "sk-inline-openai-1234",
    });
    assert.equal(rOpenAi.status, 200);
    const openAiModels = rOpenAi.json.models as Array<{
      id: string;
      name?: string;
      contextWindow?: number;
      maxTokens?: number;
      thinkingEfforts?: string[];
    }>;
    assert.equal(openAiModels.map((m) => m.id).includes("gpt-5.4"), true);

    // 2b. QA NB-2 + thinkingEfforts roundtrip: fetched models clamp maxTokens <= 200_000, name <= 160,
    //     omit <1000 contextWindow / <16 maxTokens, preserve valid thinkingEfforts, and save/read via PUT/GET /api/settings/model!
    const bigEntry = openAiModels.find((m) => m.id === "big-output-model");
    const tinyEntry = openAiModels.find((m) => m.id === "tiny-meta-model");
    assert.equal(bigEntry?.maxTokens, 200_000, "Fetched maxTokens MUST clamp to GatewayModelEntrySchema ceiling (200_000)");
    assert.ok((bigEntry?.name?.length ?? 0) <= 160, "Fetched name MUST clamp to <= 160");
    assert.deepEqual(bigEntry?.thinkingEfforts, ["off", "low", "medium", "high"], "Fetched thinkingEfforts MUST deduplicate & preserve valid efforts");
    assert.equal(tinyEntry?.contextWindow, undefined, "contextWindow < 1000 MUST be omitted");
    assert.equal(tinyEntry?.maxTokens, undefined, "maxTokens < 16 MUST be omitted");
    const saveFetched = await apiJson(daemon.url, HUMAN_TOK, "PUT", "/api/settings/model", {
      defaultProvider: null,
      defaultModelId: null,
      customGateways: [
        {
          id: "gw_fetched_roundtrip",
          providerId: "fetched-rt",
          label: "Fetched Roundtrip",
          baseUrl: `http://127.0.0.1:${upPort}/openai/v1`,
          apiFormat: "openai-completions",
          secretName: null,
          enabled: true,
          models: openAiModels,
        },
      ],
    });
    assert.equal(saveFetched.status, 200, `All fetched entries MUST save via PUT /api/settings/model: ${saveFetched.text}`);
    const getSaved = await apiJson(daemon.url, HUMAN_TOK, "GET", "/api/settings/model");
    assert.equal(getSaved.status, 200);
    const savedGw = ((getSaved.json.settings as { customGateways: Array<{ id: string; models: Array<{ id: string; thinkingEfforts?: string[] }> }> }).customGateways).find(
      (g) => g.id === "gw_fetched_roundtrip",
    );
    assert.deepEqual(
      savedGw?.models.find((m) => m.id === "big-output-model")?.thinkingEfforts,
      ["off", "low", "medium", "high"],
      "GET /api/settings/model MUST losslessly round-trip per-model thinkingEfforts",
    );

    // 3. Ollama /api/tags fallback
    const rOllama = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/settings/model/fetch-models", {
      baseUrl: `http://127.0.0.1:${upPort}/ollama`,
      apiFormat: "openai-completions",
    });
    assert.equal(rOllama.status, 200);
    assert.equal((rOllama.json.models as Array<{ id: string }>)[0].id, "qwen3:8b");

    // 4. Anthropic /v1/models via Vault secretName (leased, 0 plaintext leak)
    const rAnth = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/settings/model/fetch-models", {
      baseUrl: `http://127.0.0.1:${upPort}/anthropic`,
      apiFormat: "anthropic-messages",
      secretName: "ANTHROPIC_CATALOG_KEY",
    });
    assert.equal(rAnth.status, 200);
    assert.equal((rAnth.json.models as Array<{ id: string }>)[0].id, "claude-sonnet-4-5");
    assert.equal(rAnth.text.includes(VAULT_SECRET), false);

    // 5. Gemini /v1beta/models via x-goog-api-key header
    const rGem = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/settings/model/fetch-models", {
      baseUrl: `http://127.0.0.1:${upPort}/gemini/v1beta`,
      apiFormat: "google-generative-ai",
      apiKey: "gem-inline-key-123456",
    });
    assert.equal(rGem.status, 200);
    const gemModels = rGem.json.models as Array<{ id: string; contextWindow?: number; maxTokens?: number }>;
    assert.equal(gemModels[0].id, "gemini-2.5-pro");
    assert.equal(gemModels[0].contextWindow, 1_000_000);
    assert.equal(gemModels[0].maxTokens, 65_536);

    // 6. Redirect blocked (maxRedirects: 0 -> zero cross-origin credential forwarding!)
    const rRedir = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/settings/model/fetch-models", {
      baseUrl: `http://127.0.0.1:${upPort}/redirect/v1`,
      apiKey: "sk-must-never-forward-redirect",
    });
    assert.notEqual(rRedir.status, 200);
    assert.equal(rRedir.text.includes("sk-must-never-forward-redirect"), false);

    // 7. Oversize (> 2 MiB) rejected!
    const rOver = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/settings/model/fetch-models", {
      baseUrl: `http://127.0.0.1:${upPort}/oversize/v1`,
    });
    assert.notEqual(rOver.status, 200);

    // 8. Silan's own daemonPort permanently blocked!
    const rSelf = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/settings/model/fetch-models", {
      baseUrl: `${daemon.url}/api`,
    });
    assert.equal(rSelf.status, 400);

    // 9. Cloud IMDS (literal AND DNS rebinding 169.254.169.254, 100.100.100.200, ::ffff:169.254.169.254, fd00:ec2::254) permanently blocked!
    for (const badLit of [
      "http://169.254.169.254/latest/meta-data",
      "http://100.100.100.200/latest/meta-data",
      "http://[fd00:ec2::254]/latest/meta-data",
    ]) {
      const blocked = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/settings/model/fetch-models", {
        baseUrl: badLit,
      });
      assert.equal(blocked.status, 400, `Expected literal IMDS 400 for ${badLit}, got ${blocked.status}`);
    }
    // QA NB-1: DNS rebinding MUST deterministically invoke deps.netDnsLookup and return 403 ssrf_blocked (NEVER 502)!
    for (const [host, badRebind] of [
      ["rebind-imds.example", "https://rebind-imds.example/v1"],
      ["rebind-ali-imds.example", "https://rebind-ali-imds.example/v1"],
      ["rebind-mapped-imds.example", "https://rebind-mapped-imds.example/v1"],
    ] as const) {
      const blocked = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/settings/model/fetch-models", {
        baseUrl: badRebind,
      });
      assert.equal(blocked.status, 403, `Expected DNS-rebind IMDS 403 for ${badRebind}, got ${blocked.status} (${blocked.text})`);
      assert.equal(blocked.json.code, "ssrf_blocked");
      assert.ok(dnsLookupHits.includes(host), `routes-settings MUST forward deps.netDnsLookup for ${host}`);
    }

    // 9b. Red-Team #5: GatewayUrlBlockedError MUST scrub unregistered patterns, vault secrets & transient inline apiKey in BOTH fetch-models and PUT /api/settings/model!
    const INLINE_LEAK_KEY = "sk-proj-INLINE_SECRET_SHOULD_NEVER_ECHO_1234";
    const CUSTOM_TRANSIENT = "transient-custom-key-never-echo-9876";
    for (const badPayload of [
      { baseUrl: INLINE_LEAK_KEY },
      { baseUrl: `https://user:${INLINE_LEAK_KEY}@gw.example.com` },
      { baseUrl: `${daemon.url}/v1?k=${VAULT_SECRET}`, apiKey: CUSTOM_TRANSIENT },
      { baseUrl: `${daemon.url}/v1?k=${CUSTOM_TRANSIENT}`, apiKey: CUSTOM_TRANSIENT },
    ]) {
      const rBad = await apiJson(daemon.url, HUMAN_TOK, "POST", "/api/settings/model/fetch-models", badPayload);
      assert.equal(rBad.status, 400);
      assert.equal(rBad.text.includes(INLINE_LEAK_KEY), false, "fetch-models 400 MUST NEVER echo pattern secret");
      assert.equal(rBad.text.includes(VAULT_SECRET), false, "fetch-models 400 MUST NEVER echo vault secret");
      assert.equal(rBad.text.includes(CUSTOM_TRANSIENT), false, "fetch-models 400 MUST NEVER echo transient inline apiKey");
    }
    const rPutBad = await apiJson(daemon.url, HUMAN_TOK, "PUT", "/api/settings/model", {
      defaultProvider: null,
      defaultModelId: null,
      customGateways: [
        {
          id: "gw_bad_leak",
          providerId: "bad-leak",
          label: "Bad Leak",
          baseUrl: `https://user:${INLINE_LEAK_KEY}@gw.example.com?v=${VAULT_SECRET}`,
          secretName: null,
          enabled: true,
          models: [{ id: "m1" }],
        },
      ],
    });
    assert.equal(rPutBad.status, 400);
    assert.equal(rPutBad.text.includes(INLINE_LEAK_KEY), false, "PUT /api/settings/model 400 MUST NEVER echo pattern secret");
    assert.equal(rPutBad.text.includes(VAULT_SECRET), false, "PUT /api/settings/model 400 MUST NEVER echo vault secret");

    // 10. ssrf-dispatcher strips x-api-key / x-goog-api-key / api-key on cross-origin redirect!
    const ssrfFetch = createSsrfSafeFetch({
      daemonHost: "127.0.0.1",
      daemonPort: 1,
      localAllowlist: [`http://127.0.0.1:${redirPort}`, `http://127.0.0.1:${tgtPort}`],
    });
    const strippedRes = await ssrfFetch(`http://127.0.0.1:${redirPort}/start`, {
      headers: {
        authorization: "Bearer tok",
        "x-api-key": "anth-key",
        "x-goog-api-key": "goog-key",
        "api-key": "az-key",
      },
    });
    const strippedBody = (await strippedRes.json()) as Record<string, boolean>;
    assert.deepEqual(strippedBody, { hasAuth: false, hasXApiKey: false, hasXGoog: false, hasApiKey: false });
  } finally {
    await daemon.close();
    await new Promise<void>((r) => upstream.close(() => r()));
    await new Promise<void>((r) => targetSrv.close(() => r()));
    await new Promise<void>((r) => redirSrv.close(() => r()));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("E0-M2 & E0-M3: 4 apiFormat wire adapters, defaultThinkingEffort fallback, and real keyless gateway reachability probe", async () => {
  const dir = makeTempDir("silan-e0-m23-");
  const wireCalls: Array<{ path: string; body: Record<string, unknown> }> = [];

  const mockGw = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      let parsed: Record<string, unknown> = {};
      try { parsed = raw ? (JSON.parse(raw) as Record<string, unknown>) : {}; } catch { /* ignore */ }
      const url = req.url ?? "/";
      wireCalls.push({ path: url, body: parsed });

      if (url.startsWith("/resp/v1/responses")) {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.end([
          `event: response.output_item.added\ndata: ${JSON.stringify({ type: "response.output_item.added", item: { type: "message", id: "msg_1", role: "assistant", status: "in_progress", content: [] } })}\n\n`,
          `event: response.output_text.delta\ndata: ${JSON.stringify({ type: "response.output_text.delta", item_id: "msg_1", output_index: 0, content_index: 0, delta: "Responses OK" })}\n\n`,
          `event: response.output_item.done\ndata: ${JSON.stringify({ type: "response.output_item.done", item: { type: "message", id: "msg_1", role: "assistant", status: "completed", content: [{ type: "output_text", text: "Responses OK", annotations: [] }] } })}\n\n`,
          `event: response.completed\ndata: ${JSON.stringify({ type: "response.completed", response: { id: "resp_1", status: "completed", usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15, input_tokens_details: { cached_tokens: 0 } } } })}\n\n`,
        ].join(""));
        return;
      }
      if (url.startsWith("/anth/v1/messages")) {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.end([
          `event: message_start\ndata: ${JSON.stringify({ type: "message_start", message: { id: "m1", type: "message", role: "assistant", model: "claude-custom", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 12, output_tokens: 1 } } })}\n\n`,
          `event: content_block_start\ndata: ${JSON.stringify({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } })}\n\n`,
          `event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Anthropic OK" } })}\n\n`,
          `event: content_block_stop\ndata: ${JSON.stringify({ type: "content_block_stop", index: 0 })}\n\n`,
          `event: message_delta\ndata: ${JSON.stringify({ type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 4 } })}\n\n`,
          `event: message_stop\ndata: ${JSON.stringify({ type: "message_stop" })}\n\n`,
        ].join(""));
        return;
      }
      if (url.startsWith("/gem/v1beta/models/")) {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.end(`data: ${JSON.stringify({ candidates: [{ content: { role: "model", parts: [{ text: "Gemini OK" }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 8, candidatesTokenCount: 3, totalTokenCount: 11 } })}\n\n`);
        return;
      }
      if (url.startsWith("/comp/v1/chat/completions")) {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.end([
          `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 1, model: "local-llama", choices: [{ index: 0, delta: { role: "assistant", content: "OK" }, finish_reason: null }] })}\n\n`,
          `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 1, model: "local-llama", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 } })}\n\n`,
          `data: [DONE]\n\n`,
        ].join(""));
        return;
      }
      res.writeHead(404);
      res.end("not found");
    });
  });
  await new Promise<void>((r) => mockGw.listen(0, "127.0.0.1", r));
  const gwPort = (mockGw.address() as { port: number }).port;

  // Allocate & immediately close an ephemeral TCP port to represent an unreachable local Ollama/LM Studio gateway
  const closedSrv = http.createServer();
  await new Promise<void>((r) => closedSrv.listen(0, "127.0.0.1", r));
  const deadPort = (closedSrv.address() as { port: number }).port;
  await new Promise<void>((r) => closedSrv.close(() => r()));

  const daemon = await createDaemon({ dataDir: dir, port: 0 });
  try {
    const sp = (await apiJson(daemon.url, daemon.authToken!, "POST", "/api/spaces", { name: "M23Space" })).json.space as { id: string };

    // 1. PUT /api/settings/model persists all 4 apiFormat gateways + defaultThinkingEffort: "medium" + dead keyless & disabled keyless
    const putRes = await apiJson(daemon.url, daemon.authToken!, "PUT", "/api/settings/model", {
      defaultProvider: "gw-resp",
      defaultModelId: "r-model",
      defaultThinkingEffort: "medium",
      customGateways: [
        {
          id: "gw_resp_1",
          providerId: "gw-resp",
          label: "Responses GW",
          baseUrl: `http://127.0.0.1:${gwPort}/resp/v1`,
          apiFormat: "openai-responses",
          secretName: null,
          enabled: true,
          models: [{ id: "r-model", reasoning: true, contextWindow: 128_000, maxTokens: 4096 }],
        },
        {
          id: "gw_anth_1",
          providerId: "gw-anth",
          label: "Anthropic GW",
          baseUrl: `http://127.0.0.1:${gwPort}/anth`,
          apiFormat: "anthropic-messages",
          secretName: null,
          enabled: true,
          models: [{ id: "claude-custom", reasoning: false, contextWindow: 128_000, maxTokens: 4096 }],
        },
        {
          id: "gw_gem_1",
          providerId: "gw-gem",
          label: "Gemini GW",
          baseUrl: `http://127.0.0.1:${gwPort}/gem/v1beta`,
          apiFormat: "google-generative-ai",
          secretName: null,
          enabled: true,
          models: [{ id: "gemini-custom", reasoning: false, contextWindow: 128_000, maxTokens: 4096 }],
        },
        {
          id: "gw_live_1",
          providerId: "gw-live-keyless",
          label: "Live Ollama",
          baseUrl: `http://127.0.0.1:${gwPort}/comp/v1`,
          apiFormat: "openai-completions",
          secretName: null,
          enabled: true,
          models: [{ id: "local-llama", reasoning: false, contextWindow: 32_000, maxTokens: 2048 }],
        },
        {
          id: "gw_dead_1",
          providerId: "gw-dead-keyless",
          label: "Dead Ollama",
          baseUrl: `http://127.0.0.1:${deadPort}/comp/v1`,
          apiFormat: "openai-completions",
          secretName: null,
          enabled: true,
          models: [{ id: "dead-llama", reasoning: false, contextWindow: 32_000, maxTokens: 2048 }],
        },
        {
          id: "gw_dis_1",
          providerId: "gw-disabled-keyless",
          label: "Disabled Ollama",
          baseUrl: `http://127.0.0.1:${gwPort}/comp/v1`,
          apiFormat: "openai-completions",
          secretName: null,
          enabled: false,
          models: [{ id: "dis-llama", reasoning: false, contextWindow: 32_000, maxTokens: 2048 }],
        },
      ],
    });
    assert.equal(putRes.status, 200, JSON.stringify(putRes.json));
    assert.equal((putRes.json.settings as { defaultThinkingEffort: string }).defaultThinkingEffort, "medium");

    // 2. Wire proof for openai-responses (omitting thinkingEffort -> falls back to defaultThinkingEffort: "medium" -> sends reasoning.effort & max_output_tokens!)
    const respTurn = await apiJson(daemon.url, daemon.authToken!, "POST", "/api/runtime/turn", {
      spaceId: sp.id,
      provider: "gw-resp",
      modelId: "r-model",
      prompt: "Check responses format",
    });
    assert.equal(respTurn.status, 200, JSON.stringify(respTurn.json));
    assert.equal(respTurn.json.replyText, "Responses OK");
    const respWire = wireCalls.find((c) => c.path.startsWith("/resp/v1/responses"));
    assert.ok(respWire, "openai-responses MUST hit /v1/responses");
    assert.equal((respWire.body.reasoning as { effort?: string } | undefined)?.effort, "medium", "Omitted thinkingEffort MUST fall back to defaultThinkingEffort");
    assert.ok(typeof respWire.body.max_output_tokens === "number", "openai-responses MUST send max_output_tokens");

    // 3. Wire proof for anthropic-messages -> hits /v1/messages
    const anthTurn = await apiJson(daemon.url, daemon.authToken!, "POST", "/api/runtime/turn", {
      spaceId: sp.id,
      provider: "gw-anth",
      modelId: "claude-custom",
      prompt: "Check anthropic format",
    });
    assert.equal(anthTurn.status, 200, JSON.stringify(anthTurn.json));
    assert.equal(anthTurn.json.replyText, "Anthropic OK");
    assert.ok(wireCalls.some((c) => c.path.startsWith("/anth/v1/messages")));

    // 4. Wire proof for google-generative-ai -> hits /v1beta/models/...
    const gemTurn = await apiJson(daemon.url, daemon.authToken!, "POST", "/api/runtime/turn", {
      spaceId: sp.id,
      provider: "gw-gem",
      modelId: "gemini-custom",
      prompt: "Check gemini format",
    });
    assert.equal(gemTurn.status, 200, JSON.stringify(gemTurn.json));
    assert.equal(gemTurn.json.replyText, "Gemini OK");
    assert.ok(wireCalls.some((c) => c.path.startsWith("/gem/v1beta/models/gemini-custom")));

    // 5. E0-M3: Keyless live gateway probe (omitting modelId -> auto-resolves gw.models[0].id!)
    const liveProbe = await apiJson(daemon.url, daemon.authToken!, "GET", "/api/onboarding/probe?checkReachability=true&provider=gw-live-keyless");
    assert.equal(liveProbe.status, 200);
    const liveProv = (liveProbe.json.providers as Array<Record<string, unknown>>).find((p) => p.provider === "gw-live-keyless");
    const liveCg = (liveProbe.json.customGateways as Array<Record<string, unknown>>).find((g) => g.providerId === "gw-live-keyless");
    const disCg = (liveProbe.json.customGateways as Array<Record<string, unknown>>).find((g) => g.providerId === "gw-disabled-keyless");
    assert.equal(liveProv?.reachable, true, "Live keyless gateway MUST probe reachable: true on providers[]");
    assert.equal(liveCg?.reachable, true, "Live keyless gateway MUST probe reachable: true on customGateways[]");
    assert.equal(typeof liveCg?.latencyMs, "number");
    assert.equal(liveCg?.apiFormat, "openai-completions");
    assert.equal(disCg?.configured, false, "Disabled keyless gateway MUST NEVER report configured: true");

    // 6. E0-M3: Unreachable keyless gateway probe MUST honestly return reachable: false + errorCategory + plainMessage!
    const deadProbe = await apiJson(daemon.url, daemon.authToken!, "GET", "/api/onboarding/probe?checkReachability=true&provider=gw-dead-keyless");
    assert.equal(deadProbe.status, 200);
    const deadProv = (deadProbe.json.providers as Array<Record<string, unknown>>).find((p) => p.provider === "gw-dead-keyless");
    const deadCg = (deadProbe.json.customGateways as Array<Record<string, unknown>>).find((g) => g.providerId === "gw-dead-keyless");
    assert.equal(deadProv?.reachable, false, "Closed local keyless port MUST return reachable: false on providers[]");
    assert.equal(deadCg?.reachable, false, "Closed local keyless port MUST return reachable: false on customGateways[]");
    assert.ok(typeof deadCg?.errorCategory === "string" && deadCg.errorCategory.length > 0);
    assert.ok(typeof deadCg?.plainMessage === "string" && deadCg.plainMessage.length > 0);

    // 7. E0-M3: ?checkReachability=true with NO provider probes ALL enabled keyless gateways!
    const allProbe = await apiJson(daemon.url, daemon.authToken!, "GET", "/api/onboarding/probe?checkReachability=true");
    assert.equal(allProbe.status, 200);
    const allCgs = allProbe.json.customGateways as Array<Record<string, unknown>>;
    assert.equal(allCgs.find((g) => g.providerId === "gw-live-keyless")?.reachable, true);
    assert.equal(allCgs.find((g) => g.providerId === "gw-dead-keyless")?.reachable, false);
  } finally {
    await daemon.close();
    await new Promise<void>((r) => mockGw.close(() => r()));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
