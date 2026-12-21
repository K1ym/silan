import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import module from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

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
  load(url, context, nextLoad) {
    if (url.startsWith("file:") && url.endsWith(".tsx")) {
      const filePath = fileURLToPath(url);
      const raw = fs.readFileSync(filePath, "utf8");
      const out = ts.transpileModule(raw, {
        fileName: filePath,
        compilerOptions: {
          jsx: ts.JsxEmit.ReactJSX,
          module: ts.ModuleKind.ESNext,
          target: ts.ScriptTarget.ES2022,
        },
      });
      return { format: "module", source: out.outputText, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

const { SilanApiError, SilanDaemonClient } = await import("../src/api/silanClient.ts");
const { isUnsupportedQuickSummonStreamError } = await import("../src/api/silanClientCore.ts");
const {
  dispatchLiveTurn,
  executeStreamedTurn,
  normalizeAgentToolCall,
  reconcileDoneToolCalls,
} = await import("../src/hooks/daemonTurnDispatch.ts");
const {
  shouldApplyDraftRestore,
  shouldClearDraftAfterSubmit,
} = await import("../src/hooks/usePromptComposer.ts");
const { shouldCommitHistoryLoad } = await import("../src/hooks/useThreadStream.ts");
const { draftScopeKey, useDraftStore } = await import("../src/stores/useDraftStore.ts");
const { buildLiveAgentTurn, mapPersistedTurnsToConversation } = await import("../src/hooks/daemonMappers.ts");
const { advancePacedCursor } = await import("../src/lib/streamPacing.ts");
const { deriveStreamPhase, useStreamStore } = await import("../src/stores/useStreamStore.ts");
const { formatToolDetail, formatToolLabel, resolveToolDisplayName } = await import("../src/ui/ai/ToolChips.tsx");
const { emptyReplyHint } = await import("../src/components/ConversationStream.tsx");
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
    "ui/ai/ToolChips.tsx": 145,
    "ui/ai/LoadingState.tsx": 65,
    "stores/useDraftStore.ts": 70,
    "features/notes/noteSaveCoordinator.ts": 95,
    "features/notes/DynamicNoteEditor.tsx": 360,
    "lib/effectCopy.ts": 80,
    "hooks/turnAttachments.ts": 240,
    "hooks/useThreadStream.ts": 240,
    "hooks/usePromptComposer.ts": 180,
    "hooks/daemonTurnDispatch.ts": 360,
    "hooks/useSilanSession.ts": 380,
    "components/PromptBar.tsx": 360,
    "styles/foundation.css": 597,
    "styles/prose-editor.css": 160,
    "workers/shikiWorker.ts": 95,
    "workers/shikiClient.ts": 100,
    "components/stream/ShikiCodeBlock.tsx": 110,
    "components/stream/AgentTurnBody.tsx": 125,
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
  const uiSrcRoot = path.resolve(srcRoot, "../../../packages/ui/src");
  const uiCaps: Record<string, number> = {
    "lib/motionPresets.ts": 80,
    "primitives/SilanMotionProvider.tsx": 60,
    "lib/streamPacing.ts": 100,
    "ai/ThinkingState.tsx": 380,
    "ai/ToolChips.tsx": 145,
    "ai/LoadingState.tsx": 65,
  };
  for (const [rel, maxLoc] of Object.entries(uiCaps)) {
    const lines = fs.readFileSync(path.join(uiSrcRoot, rel), "utf8").trimEnd().split("\n").length;
    assert.ok(lines <= maxLoc, `packages/ui/src/${rel} exceeded LOC cap: ${lines} > ${maxLoc}`);
  }
  const glideSrc = fs.readFileSync(path.join(uiSrcRoot, "primitives/GlideMenu.tsx"), "utf8");
  assert.doesNotMatch(glideSrc, /\bglide-indicator\b/);
});

test("Codex Bug #1: In-flight draft edits are never wiped on submit completion or overwritten by stale draftRestore", () => {
  // Unmodified draft during submit -> clears cleanly
  assert.equal(shouldClearDraftAfterSubmit(3, 3), true);
  // User edited draft while onSubmit was awaiting -> must NOT wipe newer draft
  assert.equal(shouldClearDraftAfterSubmit(3, 4), false);

  // Failed submit where user did NOT edit draft -> restore allowed
  assert.equal(
    shouldApplyDraftRestore({ lastSubmitVersion: 3, currentVersion: 3, currentDraft: "", restoreText: "旧草稿" }),
    true,
  );
  // Failed submit where user typed a newer draft -> restore MUST be blocked
  assert.equal(
    shouldApplyDraftRestore({ lastSubmitVersion: 3, currentVersion: 4, currentDraft: "新输入的草稿", restoreText: "旧草稿" }),
    false,
  );
  assert.equal(
    shouldApplyDraftRestore({ lastSubmitVersion: null, currentVersion: 1, currentDraft: "用户正在输入", restoreText: "旧草稿" }),
    false,
  );

  const composerSrc = fs.readFileSync(path.join(srcRoot, "hooks/usePromptComposer.ts"), "utf8");
  assert.match(composerSrc, /useDraftStore/);
  assert.match(composerSrc, /shouldClearDraftAfterSubmit/);
  assert.match(composerSrc, /shouldApplyDraftRestore/);

  // B3: Persistent useDraftStore preserves draft B & chips across hero <-> docked remounts on failed submit
  useDraftStore.getState().resetAll();
  const key = draftScopeKey("sp-remount");
  assert.equal(key, "space:sp-remount");
  assert.equal(draftScopeKey(null), "home");

  useDraftStore.getState().setDraft(key, "草稿 A");
  const verA = useDraftStore.getState().drafts[key].version;
  useDraftStore.getState().markSubmitted(key, verA);
  // B-R2-1: markSubmitted clears composer immediately so Docked mounts clean ("") without A lingering
  assert.equal(useDraftStore.getState().drafts[key].draft, "", "markSubmitted must clear draft immediately");
  assert.equal(useDraftStore.getState().drafts[key].chips.length, 0);
  assert.equal(useDraftStore.getState().drafts[key].version, verA);

  // User naturally appends B while A is pending in Docked, then A fails & remounts back to Hero with draftRestore(A)
  useDraftStore.getState().setDraft(key, (cur) => `${cur}新草稿 B`);
  useDraftStore.getState().setChips(key, [{ id: "note-1", label: "会议纪要", noteId: "n-1" }]);
  assert.equal(useDraftStore.getState().restoreIfUnchanged(key, verA, "草稿 A", []), false);
  const appliedOverB = useDraftStore.getState().applyRestore(key, { text: "草稿 A", chips: [], nonce: 1001 });
  assert.equal(appliedOverB, false, "failed submit A's draftRestore must NOT overwrite newer draft B after remount");
  assert.equal(useDraftStore.getState().clearIfUnchanged(key, verA), false, "slow success must NOT wipe newer draft B");
  assert.equal(useDraftStore.getState().drafts[key].draft, "新草稿 B");
  assert.equal(useDraftStore.getState().drafts[key].chips.length, 1);

  // Untouched draft restores cleanly on failure (via restoreIfUnchanged or applyRestore) and clears cleanly on success
  const key2 = draftScopeKey(null);
  useDraftStore.getState().setDraft(key2, "未改动草稿");
  const ver2 = useDraftStore.getState().drafts[key2].version;
  useDraftStore.getState().markSubmitted(key2, ver2);
  assert.equal(useDraftStore.getState().drafts[key2].draft, "");
  assert.equal(useDraftStore.getState().restoreIfUnchanged(key2, ver2, "未改动草稿", []), true);
  assert.equal(useDraftStore.getState().drafts[key2].draft, "未改动草稿");
  useDraftStore.getState().markSubmitted(key2, ver2);
  assert.equal(useDraftStore.getState().applyRestore(key2, { text: "未改动草稿", chips: [], nonce: 2001 }), true);
  assert.equal(useDraftStore.getState().drafts[key2].draft, "未改动草稿");
  assert.equal(useDraftStore.getState().clearIfUnchanged(key2, ver2), true);
  assert.equal(useDraftStore.getState().drafts[key2].draft, "");
  useDraftStore.getState().resetAll();
});

test("Codex Bug #2: useStreamStore.pushToolCall upserts by ID & reconcileDoneToolCalls upgrades requested -> completed in-place", async () => {
  useStreamStore.getState().resetAll();
  const s = useStreamStore.getState();
  s.startStream("t-upsert", { spaceId: "sp-1" });
  s.pushToolCall("t-upsert", { id: "call-42", name: "read_file", args: { path: "notes/a.md" }, status: "requested" });
  s.pushToolCall("t-upsert", { id: "call-42", name: "read_file", status: "running" });
  s.pushToolCall("t-upsert", { id: "call-42", name: "read_file", status: "done", resultPreview: "正文 120 字" });

  const calls = useStreamStore.getState().buffers["t-upsert"]?.toolCalls ?? [];
  assert.equal(calls.length, 1, "same-ID tool calls must upsert in-place without duplicates");
  assert.equal(calls[0].status, "done");
  assert.deepEqual(calls[0].args, { path: "notes/a.md" }, "upsert must preserve original args when update omits args");
  assert.equal(calls[0].resultPreview, "正文 120 字");
  useStreamStore.getState().resetAll();

  // Direct reconcileDoneToolCalls upgrade: requested -> completed & failed while preserving arguments/result evidence
  const upgraded = reconcileDoneToolCalls(
    [
      { id: "c1", name: "read_file", arguments: { path: "a.md" }, status: "requested" },
      { id: "c2", name: "write_file", arguments: { path: "b.md" }, status: "running" },
      { id: "c3", name: "search_memory", arguments: { query: "ok" }, status: "completed", resultPreview: "已命中" },
    ],
    [
      { id: "c1", name: "read_file", status: "completed", result: "文件内容" },
      { id: "c2", name: "write_file", status: "failed", error: "ReadOnly" },
      { id: "c3", name: "search_memory" }, // raw model call without status must NOT downgrade completed
    ],
  );
  assert.equal(upgraded?.length, 3);
  assert.equal(upgraded?.[0].status, "completed");
  assert.deepEqual(upgraded?.[0].arguments, { path: "a.md" });
  assert.equal(upgraded?.[0].resultPreview, "文件内容");
  assert.equal(upgraded?.[1].status, "failed");
  assert.equal(upgraded?.[1].resultPreview, "ReadOnly");
  assert.equal(upgraded?.[2].status, "completed", "must never downgrade completed back to requested");
  assert.equal(upgraded?.[2].resultPreview, "已命中");

  // End-to-end executeStreamedTurn verification
  const streamedRes = await executeStreamedTurn(
    "t-reconcile",
    "sp-1",
    "conv-r",
    undefined,
    async (onEvent) => {
      onEvent({ type: "tool_call", toolCall: { id: "tc-up", name: "read_file", arguments: { path: "spec.md" } } });
      onEvent({
        type: "done",
        data: {
          turnId: "turn-up",
          spaceId: "sp-1",
          conversationId: "conv-r",
          turnWeight: "lightweight",
          mode: "model",
          speaker: { kind: "silan_brain" },
          autoAttachedBot: false,
          matchedMention: null,
          memoryCitations: [],
          l1Count: 0,
          replyText: "已读取完成",
          modelResult: {
            provider: "openai",
            modelId: "gpt-4o",
            text: "已读取完成",
            toolCalls: [{ id: "tc-up", name: "read_file", status: "completed", result: "读取成功" }],
          },
        },
      });
    },
  );
  assert.equal(streamedRes.ok, true);
  if (streamedRes.ok) {
    assert.equal(streamedRes.extras.toolCalls?.length, 1);
    assert.equal(streamedRes.extras.toolCalls?.[0].status, "completed");
    assert.deepEqual(streamedRes.extras.toolCalls?.[0].arguments, { path: "spec.md" });
    assert.equal(streamedRes.extras.toolCalls?.[0].resultPreview, "读取成功");
  }
  useStreamStore.getState().resetAll();
});

test("Codex Bug #3: quickSummon omits thinkingEffort & narrow 400 fallback never caches arbitrary validation errors", async () => {
  const origFetch = globalThis.fetch;
  const bodies: Record<string, unknown>[] = [];
  let callIndex = 0;

  globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    bodies.push(body);
    callIndex += 1;
    // First call: simulate arbitrary 400 validation failure (NOT unrecognized 'stream' key)
    if (callIndex === 1) {
      return new Response(
        JSON.stringify({ error: "ValidationError", message: "text exceeds maximum length" }),
        { status: 400, headers: { "content-type": "application/json" } },
      );
    }
    // Subsequent calls: modern SSE streaming still works
    return new Response(
      'event: text_delta\ndata: {"delta":"流式恢复正常"}\n\nevent: done\ndata: {"mode":"ask","status":"model","replyText":""}\n\n',
      { status: 200, headers: { "content-type": "text/event-stream; charset=utf-8" } },
    );
  }) as typeof fetch;

  try {
    const client = new SilanDaemonClient({ baseUrl: "http://127.0.0.1:4731" });
    await assert.rejects(
      () => client.quickSummonStream({ mode: "ask", text: "超长文本", locale: "zh" }, () => {}),
      /text exceeds maximum length/,
      "arbitrary 400 must rethrow instead of silently falling back",
    );
    assert.equal(bodies.length, 1, "arbitrary 400 must NOT retry plain JSON");

    // Next call MUST still attempt stream: true (fallback flag was NOT poisoned)
    const events: unknown[] = [];
    await client.quickSummonStream({ mode: "ask", text: "正常提问", locale: "zh" }, (ev) => events.push(ev));
    assert.equal(bodies.length, 2);
    assert.equal(bodies[1].stream, true, "arbitrary 400 must NOT poison quickSummonStreamSupported");
    assert.equal(events.length, 2);

    // dispatchLiveTurn with thinkingEffort MUST omit thinkingEffort on quickSummon path
    const dispatched = await dispatchLiveTurn({
      prompt: "快速提问",
      speaker: MAIN_BRAIN_PERSONA,
      spaceId: null,
      bots: [],
      thinkingEffort: "high",
      streamKey: "qs-no-effort",
    });
    assert.equal(dispatched.ok, true);
    assert.equal("thinkingEffort" in bodies[2], false, "quickSummon must NEVER send unsupported thinkingEffort key");
    useStreamStore.getState().resetAll();
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("Codex Bug #7: Single unified stream phase, zero nested role=status, and dead TurnChrome exports removed", () => {
  assert.equal(deriveStreamPhase({ status: "streaming" }), "waiting");
  assert.equal(deriveStreamPhase({ status: "streaming", thinking: "分析中" }), "thinking");
  assert.equal(deriveStreamPhase({ status: "streaming", thinking: "分析中", toolCalls: [{ status: "running" }] }), "working");
  assert.equal(deriveStreamPhase({ status: "streaming", thinking: "分析中", text: "正文开始" }), "streaming");
  assert.equal(deriveStreamPhase({ status: "error", text: "半截" }), "error");

  const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  const streamingRowSrc = stripComments(fs.readFileSync(path.join(srcRoot, "components/stream/StreamingTurnRow.tsx"), "utf8"));
  const statusRoleMatches = streamingRowSrc.match(/role="status"/g) ?? [];
  assert.equal(statusRoleMatches.length, 1, "StreamingTurnRow must have strictly 1 non-nested sr-only role=status");
  assert.match(streamingRowSrc, /sr-only[^>]*role="status"/, "role=status must be an isolated sr-only phase announcer");

  const uiLoadingSrc = stripComments(fs.readFileSync(path.resolve(srcRoot, "../../../packages/ui/src/ai/LoadingState.tsx"), "utf8"));
  assert.doesNotMatch(uiLoadingSrc, /role="status"/, "LoadingState must not emit unconditional nested role=status");

  const chromeSrc = fs.readFileSync(path.join(srcRoot, "components/stream/TurnChrome.tsx"), "utf8");
  assert.doesNotMatch(chromeSrc, /ThinkingDisclosure|ToolActivityRow/, "dead parallel TurnChrome exports must be removed");
});

test("B4, B5, B6, N4: History-load race guard, tool-chip secret redaction before basename/truncation, full daemon tool & stopReason vocabulary, and strict stream-400 matcher", () => {
  // B4: Delayed history load dropped whenever sendPrompt / switch / reset increments historyLoadGenRef
  assert.equal(shouldCommitHistoryLoad(2, 2, 5, 5), true);
  assert.equal(shouldCommitHistoryLoad(2, 2, 5, 6), false, "new sendPrompt must invalidate in-flight history load");
  assert.equal(shouldCommitHistoryLoad(2, 3, 5, 5), false, "session switch must invalidate in-flight history load");
  const threadStreamSrc = fs.readFileSync(path.join(srcRoot, "hooks/useThreadStream.ts"), "utf8");
  assert.match(threadStreamSrc, /historyLoadGenRef/);
  assert.match(threadStreamSrc, /shouldCommitHistoryLoad\(/);

  // B5: Secret-bearing args & result previews redacted BEFORE basename extraction and BEFORE 240-char truncation
  const secretToken = ["sk", "proj", "A".repeat(40)].join("-");
  const straddlingResult = `${"x".repeat(229)} ${secretToken} tail`;
  const normalized = normalizeAgentToolCall({
    id: "tc-sec",
    name: "read_mounted_file",
    arguments: { path: `/workspace/${secretToken}/plan.md`, query: `check ${secretToken}` },
    status: "completed",
    result: straddlingResult,
  });
  assert.doesNotMatch(JSON.stringify(normalized.arguments), /sk-proj-/);
  assert.doesNotMatch(normalized.resultPreview ?? "", /sk-proj-/, "secret straddling 240-char boundary must be redacted BEFORE slice");

  const secretLeafLabel = formatToolLabel({
    name: "read_mounted_file",
    status: "completed",
    arguments: { path: `/tmp/${secretToken}.txt` },
  });
  assert.doesNotMatch(secretLeafLabel, /sk-proj-/);
  assert.equal(secretLeafLabel, "读取挂载文件");
  const secretDetail = formatToolDetail({ query: `token=${secretToken}` });
  assert.doesNotMatch(secretDetail ?? "", /sk-proj-/);

  // B6: Every registered daemon tool name maps to calm Chinese, with neutral fallback for unknown tools
  const daemonTools = [
    "get_situation", "memory_search", "open_memory", "read_mounted_file",
    "write_mounted_file", "undo_file_effect", "revise_living_synthesis",
    "retrieve_structural_tensions", "list_mounted_files", "read_note", "list_notes",
  ];
  for (const toolName of daemonTools) {
    const label = resolveToolDisplayName(toolName);
    assert.notEqual(label, toolName, `${toolName} must not leak raw snake_case`);
    assert.notEqual(label, "辅助操作", `${toolName} must have an explicit Chinese label`);
    assert.doesNotMatch(label, /_/);
  }
  assert.equal(resolveToolDisplayName("custom_unknown_tool"), "辅助操作");
  // NB-R2-1: Pre-scrubbed bare extension remnant (e.g., "/workspace/keys/.txt") must omit orphan ".txt"
  assert.equal(
    formatToolLabel({ id: "t-ext", name: "read_mounted_file", arguments: { path: "/workspace/keys/.txt" }, status: "requested" }),
    "读取挂载文件",
  );

  // B6: ConversationStream emptyReplyHint maps all stopReason values without leaking raw protocol strings
  assert.equal(emptyReplyHint("toolUse"), "（模型请求了工具调用，未附带额外正文）");
  assert.equal(emptyReplyHint("length"), "（输出已达长度上限）");
  assert.equal(emptyReplyHint("aborted"), "（生成已中止）");
  assert.equal(emptyReplyHint("error"), "（模型响应中断）");
  assert.equal(emptyReplyHint("stop"), "");
  assert.equal(emptyReplyHint("end_turn"), "");
  const unknownHint = emptyReplyHint("content_filter_xyz");
  assert.doesNotMatch(unknownHint, /content_filter_xyz/);
  assert.equal(unknownHint, "（生成已提前结束）");

  // N4 + Red-Team R2 real-daemon format: daemon puts validation text in `error` -> mapped to `err.code`
  assert.equal(
    isUnsupportedQuickSummonStreamError(
      new SilanApiError(400, 'ValidationError: body Unrecognized key: "stream"', "Bad Request", {
        error: 'ValidationError: body Unrecognized key: "stream"',
      }),
    ),
    true,
    "real daemon parseJsonBody error mapped to err.code MUST trigger legacy JSON fallback",
  );
  assert.equal(
    isUnsupportedQuickSummonStreamError(
      new SilanApiError(400, 'ValidationError: body Unrecognized key: "thinkingEffort"', "stream context invalid"),
    ),
    false,
    "err.code + err.message must be matched individually, never concatenated across fields",
  );
  assert.equal(
    isUnsupportedQuickSummonStreamError(new SilanApiError(400, "ValidationError", "Unrecognized key(s) in object: 'stream'")),
    true,
  );
  assert.equal(
    isUnsupportedQuickSummonStreamError(new SilanApiError(400, "ValidationError", "Invalid body", {
      issues: [{ code: "unrecognized_keys", keys: ["stream"] }],
    })),
    true,
  );
  assert.equal(
    isUnsupportedQuickSummonStreamError(new SilanApiError(400, "ValidationError", "Unrecognized key(s) in object: 'thinkingEffort'", {
      input: { text: "please inspect 'stream' logs" },
    })),
    false,
    "unrelated unrecognized key with 'stream' in details must NOT trigger stream fallback",
  );
  assert.equal(
    isUnsupportedQuickSummonStreamError(new SilanApiError(400, "ValidationError", "Unrecognized key(s) in object: 'foo'; text 'stream' too short")),
    false,
    "unrelated clause mentioning 'stream' after semicolon must NOT trigger stream fallback",
  );
  assert.equal(
    isUnsupportedQuickSummonStreamError(new SilanApiError(500, "InternalError", "Unrecognized key(s) in object: 'stream'")),
    false,
  );
});
