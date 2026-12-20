import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import module from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

const srcRoot = path.resolve(import.meta.dirname, "../src");

module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) {
      const base = path.join(srcRoot, specifier.slice(2));
      for (const candidate of [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts")]) {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return { url: pathToFileURL(candidate).href, shortCircuit: true };
        }
      }
    }
    return nextResolve(specifier, context);
  },
});

const { SilanDaemonClient } = await import("../src/api/silanClient.ts");
const {
  dispatchLiveTurn,
  executeStreamedTurn,
  normalizeAgentToolCall,
} = await import("../src/hooks/daemonTurnDispatch.ts");
const { buildLiveAgentTurn, mapPersistedTurnsToConversation } = await import("../src/hooks/daemonMappers.ts");
const { advancePacedCursor } = await import("../src/lib/streamPacing.ts");
const { useStreamStore } = await import("../src/stores/useStreamStore.ts");
const {
  getCachedCodeHighlight,
  requestCodeHighlight,
  resetShikiClient,
} = await import("../src/workers/shikiClient.ts");
const { MAIN_BRAIN_PERSONA } = await import("../src/types/domain.ts");

test("Wave F1-1: Live stream completion, empty-reply retention (thinking + pi-ai arguments/args + honest requested vs completed), reload hydration boundary & abort (B4)", async () => {
  // 1a. Normalizing pi-ai `arguments` vs legacy `args` & honest status distinction
  const requestedTool = normalizeAgentToolCall({
    id: "call_1",
    name: "read_file",
    arguments: { path: "notes/plan.md" },
  });
  assert.deepEqual(requestedTool, {
    id: "call_1",
    name: "read_file",
    arguments: { path: "notes/plan.md" },
    status: "requested",
    resultPreview: undefined,
  });

  const legacyArgsTool = normalizeAgentToolCall({
    id: "call_2",
    name: "search_memory",
    args: { query: "预算" },
    status: "done",
    result: "命中 2 条记忆",
  });
  assert.equal(legacyArgsTool.status, "completed");
  assert.deepEqual(legacyArgsTool.arguments, { query: "预算" });
  assert.equal(legacyArgsTool.resultPreview, "命中 2 条记忆");

  const failedTool = normalizeAgentToolCall({
    id: "call_3",
    name: "write_file",
    arguments: { path: "a.md" },
    error: "PermissionDenied",
  });
  assert.equal(failedTool.status, "failed");
  assert.equal(failedTool.resultPreview, "PermissionDenied");

  // 1b. Live SSE completion where done.replyText is "" falls back to accumulatedText
  useStreamStore.getState().resetAll();
  const completedRes = await executeStreamedTurn(
    "thread-live",
    "sp-1",
    "conv-1",
    undefined,
    async (onEvent) => {
      onEvent({ type: "meta", data: { turnId: "t-1", spaceId: "sp-1", conversationId: "conv-1" } });
      onEvent({ type: "thinking_delta", delta: "先检查当前空间上下文。" });
      onEvent({ type: "text_delta", delta: "流式正文" });
      onEvent({ type: "text_delta", delta: "完整保留。" });
      onEvent({
        type: "done",
        data: {
          turnId: "t-1",
          spaceId: "sp-1",
          conversationId: "conv-1",
          turnWeight: "lightweight",
          mode: "model",
          speaker: { kind: "silan_brain" },
          autoAttachedBot: false,
          matchedMention: null,
          memoryCitations: [],
          l1Count: 0,
          replyText: "",
        },
      });
    },
  );
  assert.equal(completedRes.ok, true);
  if (completedRes.ok) {
    assert.equal(completedRes.payload.replyText, "流式正文完整保留。", "empty done.replyText must fall back to accumulatedText");
    assert.equal(completedRes.extras.thinking, "先检查当前空间上下文。");
    const turn = buildLiveAgentTurn(completedRes.payload as never, completedRes.extras);
    assert.equal(turn.content.kind, "answer");
    if (turn.content.kind === "answer") assert.equal(turn.content.text, "流式正文完整保留。");
    assert.equal(turn.thinking, "先检查当前空间上下文。");
  }

  // 1c. Empty reply with thinking + model-requested toolCalls (stopReason: "toolUse") retains trajectory honestly
  const emptyToolRes = await executeStreamedTurn(
    "thread-tool-only",
    "sp-1",
    "conv-2",
    undefined,
    async (onEvent) => {
      onEvent({ type: "thinking_delta", delta: "需要读取文件确认细节。" });
      onEvent({ type: "tool_call", toolCall: { id: "tc-9", name: "read_file", arguments: { path: "README.md" } } });
      onEvent({
        type: "done",
        data: {
          turnId: "t-empty",
          spaceId: "sp-1",
          conversationId: "conv-2",
          turnWeight: "lightweight",
          mode: "model",
          speaker: { kind: "silan_brain" },
          autoAttachedBot: false,
          matchedMention: null,
          memoryCitations: [],
          l1Count: 0,
          replyText: "",
          modelResult: {
            provider: "openai",
            modelId: "gpt-4o",
            text: "",
            thinking: "需要读取文件确认细节。",
            stopReason: "toolUse",
            toolCalls: [{ id: "tc-9", name: "read_file", arguments: { path: "README.md" } }],
            usage: { inputTokens: 100, outputTokens: 20, cachedRatio: 0, costUsd: 0.001 },
          },
        },
      });
    },
  );
  assert.equal(emptyToolRes.ok, true);
  if (emptyToolRes.ok) {
    const turn = buildLiveAgentTurn(emptyToolRes.payload as never, emptyToolRes.extras);
    assert.equal(turn.thinking, "需要读取文件确认细节。");
    assert.equal(turn.stopReason, "toolUse");
    assert.equal(turn.toolCalls?.length, 1);
    assert.equal(turn.toolCalls?.[0].status, "requested", "unexecuted model tool call must NEVER be fabricated as completed");
    assert.deepEqual(turn.toolCalls?.[0].arguments, { path: "README.md" });
  }

  // 1d. Thread switching isolation & abort/cancellation clears stream cleanly
  useStreamStore.getState().startStream("thread-other", { spaceId: "sp-2" });
  useStreamStore.getState().appendTextDelta("thread-other", "其他会话正文");
  useStreamStore.getState().flushNow();

  const ac = new AbortController();
  const aborted = await executeStreamedTurn(
    "thread-abort",
    "sp-1",
    "conv-3",
    ac.signal,
    async (onEvent) => {
      onEvent({ type: "text_delta", delta: "半截内容" });
      ac.abort();
    },
  );
  assert.equal(aborted.ok, false);
  if (!aborted.ok) assert.equal(aborted.error, "已取消发送");
  assert.equal(useStreamStore.getState().buffers["thread-abort"], undefined, "aborted stream buffer must be cleared");
  assert.equal(useStreamStore.getState().buffers["thread-other"]?.text, "其他会话正文", "unrelated thread buffer must remain untouched");
  useStreamStore.getState().resetAll();

  // 1e. Honest SQLite reload hydration boundary (persists assistantReply & citations only)
  const hydrated = mapPersistedTurnsToConversation(
    [
      {
        id: "pt-1",
        conversationId: "conv-1",
        turnWeight: "lightweight",
        userPrompt: "帮我看下",
        assistantReply: "",
        provider: "openai",
        modelId: "gpt-4o",
        speaker: { kind: "silan_brain" },
        mode: "model",
        citations: [],
        createdAtMs: 1000,
      },
    ],
    { spaceId: "sp-1" },
  );
  assert.equal(hydrated.length, 2);
  const agentTurn = hydrated[1];
  assert.equal(agentTurn.role, "agent");
  if (agentTurn.role === "agent") {
    assert.equal(agentTurn.content.kind, "answer");
    if (agentTurn.content.kind === "answer") assert.equal(agentTurn.content.text, "");
    assert.equal(agentTurn.thinking, undefined, "SQLite reload must honestly omit unpersisted thinking");
    assert.equal(agentTurn.toolCalls, undefined, "SQLite reload must honestly omit unpersisted toolCalls");
  }
});

test("Wave F1-2: streamPacing native VSync smooth reveal across 60/120/144/240Hz & instant reducedMotion pass-through", () => {
  // Instant pass-through under reducedMotion
  assert.equal(advancePacedCursor(0, 640, 4.17, true), 640);
  assert.equal(advancePacedCursor(12, 500, 16.67, true), 500);

  // Smooth progressive catch-up across native refresh rates (240Hz = 4.17ms, 120Hz = 8.33ms, 60Hz = 16.67ms)
  for (const dt of [4.17, 6.94, 8.33, 16.67]) {
    let cursor = 0;
    const target = 200;
    let frames = 0;
    while (cursor < target && frames < 200) {
      const next = advancePacedCursor(cursor, target, dt, false);
      assert.ok(next > cursor && next <= target, `cursor must advance monotonically at dt=${dt}ms`);
      cursor = next;
      frames += 1;
    }
    assert.equal(cursor, target, `must converge to target at dt=${dt}ms`);
    assert.ok(frames >= 3, `should pace across multiple frames at dt=${dt}ms, got ${frames}`);
  }

  // Target shrinking / already caught up snaps immediately
  assert.equal(advancePacedCursor(50, 20, 16, false), 20);
  assert.equal(advancePacedCursor(50, 50, 16, false), 50);
});

test("Wave F1-3: shikiClient blockKey stale-request coalescing + FE2B-B6 stream:true non-caching", async () => {
  const origWorker = globalThis.Worker;
  resetShikiClient();

  const posted: { id: number; code: string; blockKey?: string; stream?: boolean }[] = [];
  const pendingReplies: (() => void)[] = [];

  class DeferredFakeWorker {
    onmessage: ((ev: MessageEvent) => void) | null = null;
    onerror: (() => void) | null = null;
    postMessage(req: { id: number; code: string; blockKey?: string; stream?: boolean }) {
      posted.push(req);
      pendingReplies.push(() => {
        this.onmessage?.({
          data: { id: req.id, result: { lines: [[{ content: req.code, color: "#2f5fa8" }]] } },
        } as MessageEvent);
      });
    }
    terminate() {}
  }

  (globalThis as unknown as { Worker: unknown }).Worker = DeferredFakeWorker;
  try {
    // Rapidly enqueue 4 streaming updates for the SAME blockKey before worker responds to #1
    const p1 = requestCodeHighlight("const a = 1", "ts", false, true, "blk-1");
    const p2 = requestCodeHighlight("const a = 1\nconst b = 2", "ts", false, true, "blk-1");
    const p3 = requestCodeHighlight("const a = 1\nconst b = 2\nconst c = 3", "ts", false, true, "blk-1");
    const p4 = requestCodeHighlight("const a = 1\nconst b = 2\nconst c = 3\nconst d = 4", "ts", false, true, "blk-1");

    // Only #1 should have been posted to worker while in-flight; #2 and #3 superseded immediately!
    assert.equal(posted.length, 1);
    assert.equal(await p2, null, "superseded queued request #2 must resolve null");
    assert.equal(await p3, null, "superseded queued request #3 must resolve null");

    // Finish #1 -> stale #1 resolves null, worker immediately dispatches latest #4
    pendingReplies.shift()!();
    assert.equal(await p1, null, "stale in-flight request #1 must resolve null when #4 is queued");
    assert.equal(posted.length, 2, "must coalesce 4 rapid updates into strictly 2 worker posts");
    assert.equal(posted[1].code, "const a = 1\nconst b = 2\nconst c = 3\nconst d = 4");

    // Finish #4 -> resolves with highlighted lines AND does NOT pollute tokenCache (stream:true)
    pendingReplies.shift()!();
    const res4 = await p4;
    assert.ok(res4);
    assert.equal(res4?.lines[0][0].content, "const a = 1\nconst b = 2\nconst c = 3\nconst d = 4");
    assert.equal(
      getCachedCodeHighlight("const a = 1\nconst b = 2\nconst c = 3\nconst d = 4", "ts", false),
      null,
      "stream:true must NOT populate tokenCache",
    );

    // Final non-streaming request (stream:false) MUST populate tokenCache
    const pFinal = requestCodeHighlight("const done = true", "ts", false, false, "blk-1");
    pendingReplies.shift()!();
    const resFinal = await pFinal;
    assert.deepEqual(getCachedCodeHighlight("const done = true", "ts", false), resFinal);
  } finally {
    resetShikiClient();
    (globalThis as unknown as { Worker: unknown }).Worker = origWorker;
  }
});

test("Wave F1-4: quickSummonStream caches legacy daemon HTTP 400 strict-schema fallback & supports E0-S2 SSE streaming", async () => {
  const origFetch = globalThis.fetch;
  const requests: { url: string; body: Record<string, unknown> }[] = [];

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    requests.push({ url, body });
    if (body.stream === true) {
      return new Response(
        JSON.stringify({ error: "ValidationError", message: "Unrecognized key(s) in object: 'stream'" }),
        { status: 400, headers: { "content-type": "application/json" } },
      );
    }
    return new Response(
      JSON.stringify({ mode: "ask", status: "model", replyText: "旧宿主 JSON 回退成功" }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as typeof fetch;

  try {
    const legacyClient = new SilanDaemonClient({ baseUrl: "http://127.0.0.1:4731" });
    const events1: unknown[] = [];
    await legacyClient.quickSummonStream({ mode: "ask", text: "你好", locale: "zh" }, (ev) => events1.push(ev));

    assert.equal(requests.length, 2, "first call must probe stream:true then transparently retry plain JSON on 400");
    assert.equal(requests[0].body.stream, true);
    assert.equal("stream" in requests[1].body, false);
    assert.deepEqual(events1, [
      { type: "done", data: { mode: "ask", status: "model", replyText: "旧宿主 JSON 回退成功" } },
    ]);

    // Second call skips stream:true completely (cached fallback)
    const events2: unknown[] = [];
    await legacyClient.quickSummonStream({ mode: "ask", text: "第二次提问", locale: "zh" }, (ev) => events2.push(ev));
    assert.equal(requests.length, 3, "cached fallback must send strictly 1 plain JSON request");
    assert.equal("stream" in requests[2].body, false);
    assert.equal(events2.length, 1);

    // Modern E0-S2 SSE streaming path through dispatchLiveTurn (unscoped Silan ask)
    globalThis.fetch = (async () => {
      const sse = [
        'event: thinking_delta\ndata: {"delta":"快速思考"}\n\n',
        'event: text_delta\ndata: {"delta":"流式快速回答"}\n\n',
        'event: done\ndata: {"mode":"ask","status":"model","replyText":""}\n\n',
      ].join("");
      return new Response(sse, {
        status: 200,
        headers: { "content-type": "text/event-stream; charset=utf-8" },
      });
    }) as typeof fetch;

    const dispatched = await dispatchLiveTurn({
      prompt: "直接提问",
      speaker: MAIN_BRAIN_PERSONA,
      spaceId: null,
      bots: [],
      streamKey: "qs-stream-test",
    });
    assert.equal(dispatched.ok, true);
    if (dispatched.ok) {
      assert.equal(dispatched.turn.content.kind, "answer");
      if (dispatched.turn.content.kind === "answer") {
        assert.equal(dispatched.turn.content.text, "流式快速回答");
      }
      assert.equal(dispatched.turn.thinking, "快速思考");
    }
    useStreamStore.getState().resetAll();
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("Wave F1-5: Structural invariants & tight LOC caps across Wave F1-Core files", () => {
  const caps: Record<string, number> = {
    "lib/motionPresets.ts": 80,
    "ui/SilanMotionProvider.tsx": 60,
    "lib/streamPacing.ts": 100,
    "lib/themeObserver.ts": 40,
    "ui/ai/StreamingText.tsx": 150,
    "ui/ai/ThinkingState.tsx": 95,
    "ui/ai/ToolChips.tsx": 120,
    "ui/ai/LoadingState.tsx": 65,
    "hooks/turnAttachments.ts": 240,
    "hooks/useThreadStream.ts": 240,
    "hooks/usePromptComposer.ts": 180,
    "hooks/daemonTurnDispatch.ts": 360,
    "hooks/useSilanSession.ts": 380,
    "components/PromptBar.tsx": 360,
    "styles/foundation.css": 597,
    "workers/shikiWorker.ts": 95,
    "workers/shikiClient.ts": 100,
    "components/stream/StreamingMarkdown.tsx": 150,
    "components/ConversationStream.tsx": 320,
  };
  for (const [rel, maxLoc] of Object.entries(caps)) {
    const lines = fs.readFileSync(path.join(srcRoot, rel), "utf8").trimEnd().split("\n").length;
    assert.ok(lines <= maxLoc, `${rel} exceeded LOC cap: ${lines} > ${maxLoc}`);
  }

  const foundationCss = fs.readFileSync(path.join(srcRoot, "styles/foundation.css"), "utf8");
  assert.match(foundationCss, /@source "\.\.\/\.\.\/node_modules\/streamdown\/dist\/\*\.js";/);
  const chromeCss = fs.readFileSync(path.join(srcRoot, "styles/phase2-chrome.css"), "utf8");
  assert.match(chromeCss, /@import "streamdown\/styles\.css";/);
  const storeSrc = fs.readFileSync(path.join(srcRoot, "hooks/useSilanStore.ts"), "utf8");
  assert.doesNotMatch(storeSrc, /lastSyncedAt/);
  const wbSrc = fs.readFileSync(path.join(srcRoot, "features/space/FolderWorkbench.tsx"), "utf8");
  assert.doesNotMatch(wbSrc, /key=\{p\.activeTab\}/);
  assert.doesNotMatch(wbSrc, /\bRobot\b/);
  const glideSrc = fs.readFileSync(path.join(srcRoot, "ui/GlideMenu.tsx"), "utf8");
  assert.doesNotMatch(glideSrc, /\bglide-indicator\b/);
});
