import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import module from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import { getSchema } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { EditorState } from "@tiptap/pm/state";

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

const {
  generateBlockId,
  noteBlocksToTiptapDoc,
  SilanBlockMetaExtension,
  NoteTableKit,
  tiptapDocToNoteBlocks,
} = await import("../src/features/notes/noteBlockAdapter.ts");
const {
  buildEditNoteBatches,
  computeConflictReplayPayload,
  diffBlocksToNoteEditOps,
  MAX_EDIT_OPS_PER_BATCH,
  submitNoteEditBatches,
} = await import("../src/features/notes/noteBlockDiff.ts");
const {
  acceptMarginNoteAsNewBlock,
  replayLocalNoteEdits,
} = await import("../src/features/notes/noteEditorActions.ts");
const { highlightCodeTokens } = await import("../src/workers/shikiWorker.ts");
const { getCachedCodeHighlight, requestCodeHighlight } = await import("../src/workers/shikiClient.ts");
const { CITATION_SCHEME, transformCitationTokens } = await import("../src/lib/citationTokens.ts");
const { StreamingMarkdown } = await import("../src/components/stream/StreamingMarkdown.tsx");
const { dispatchLiveTurn } = await import("../src/hooks/daemonTurnDispatch.ts");
const { useStreamStore } = await import("../src/stores/useStreamStore.ts");
const { fetchAllPaginatedMemories } = await import("../src/hooks/useWorkspaceQueries.ts");
const { MAIN_BRAIN_BOT, MAIN_BRAIN_PERSONA } = await import("../src/types/domain.ts");

const FORBIDDEN_AUTHOR_FIELDS = new Set(["author", "actorId", "attribution"]);
function findForbiddenAuthorKey(val: unknown): string | null {
  if (!val || typeof val !== "object") return null;
  if (Array.isArray(val)) {
    for (const item of val) {
      const hit = findForbiddenAuthorKey(item);
      if (hit) return hit;
    }
    return null;
  }
  for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
    if (FORBIDDEN_AUTHOR_FIELDS.has(k)) return k;
    const hit = findForbiddenAuthorKey(v);
    if (hit) return hit;
  }
  return null;
}

test("Phase2B-Adapter: lossless 7-kind NoteBlock <-> Tiptap JSON round-trip, headingLevel:null, metadata & fresh blk_ IDs", () => {
  const input = [
    { id: "blk_111111111111", kind: "heading" as const, headingLevel: 2, content: "章节 **重点**", author: "user" as const, actorId: "human:1", revision: 3, contentHash: "h1", sourceRef: "turn:t_1" },
    { id: "blk_222222222222", kind: "paragraph" as const, headingLevel: null, content: "支持 **粗体**、*斜体*、`行内代码` 与 [链接](https://silan.local)", author: "user" as const, actorId: "human:1", revision: 3, contentHash: "h2" },
    { id: "blk_333333333333", kind: "list" as const, headingLevel: null, content: "- 第一条\n- 第二条", author: "silan" as const, actorId: "silan", revision: 2 },
    { id: "blk_333333333334", kind: "list" as const, headingLevel: null, content: "- [x] 已确认事项\n- [ ] 待跟进事项", author: "user" as const, actorId: "human:1", revision: 3 },
    { id: "blk_444444444444", kind: "code" as const, headingLevel: null, content: "```typescript\nconst count: number = 42;\n```", author: "user" as const },
    { id: "blk_555555555555", kind: "quote" as const, headingLevel: null, content: "保持克制与长期留存", author: "persona" as const, sourceRef: "margin_note:mn_7" },
    { id: "blk_666666666666", kind: "table" as const, headingLevel: null, content: "| 指标 | 现状 |\n| --- | --- |\n| 帧率 | 60fps |", author: "user" as const },
    { id: "blk_777777777777", kind: "divider" as const, headingLevel: null, content: "---", author: "user" as const },
  ];

  const doc = noteBlocksToTiptapDoc(input);
  assert.equal(doc.type, "doc");
  assert.equal(doc.content?.length, input.length);
  assert.equal(doc.content?.[3]?.type, "taskList");
  assert.equal(doc.content?.[4]?.attrs?.language, "typescript");
  assert.equal(doc.content?.[6]?.type, "table");
  assert.equal(doc.content?.[7]?.type, "horizontalRule");

  const roundTripped = tiptapDocToNoteBlocks(doc);
  assert.equal(roundTripped.length, input.length);
  for (let i = 0; i < input.length; i += 1) {
    assert.equal(roundTripped[i].id, input[i].id, `blockId preserved at ${i}`);
    assert.equal(roundTripped[i].kind, input[i].kind, `kind preserved at ${i}`);
    assert.equal(roundTripped[i].author, input[i].author, `author preserved at ${i}`);
    if (input[i].kind !== "heading") {
      assert.equal(roundTripped[i].headingLevel, null, `non-heading block ${input[i].kind} must enforce headingLevel: null`);
    } else {
      assert.equal(roundTripped[i].headingLevel, 2);
    }
  }
  assert.equal(roundTripped[0].sourceRef, "turn:t_1");
  assert.equal(roundTripped[0].actorId, "human:1");
  assert.equal(roundTripped[0].revision, 3);
  assert.equal(roundTripped[0].contentHash, "h1");
  assert.equal(roundTripped[5].sourceRef, "margin_note:mn_7");
  assert.match(roundTripped[1].content, /\*\*粗体\*\*/);
  assert.match(roundTripped[1].content, /`行内代码`/);
  assert.match(roundTripped[1].content, /\[链接\]\(https:\/\/silan\.local\)/);
  assert.match(roundTripped[3].content, /- \[x\] 已确认事项/);
  assert.match(roundTripped[3].content, /- \[ \] 待跟进事项/);
  assert.equal(roundTripped[4].content, "```typescript\nconst count: number = 42;\n```");
  assert.equal(roundTripped[6].content, input[6].content);
  assert.equal(roundTripped[7].content, "---");

  // Fresh blk_<12hex> IDs for new or duplicate-ID split blocks
  const freshId = generateBlockId();
  assert.match(freshId, /^blk_[0-9a-f]{12}$/);
  const splitOut = tiptapDocToNoteBlocks({
    type: "doc",
    content: [
      { type: "paragraph", attrs: { blockId: "blk_aaaaaaaaaaaa", author: "user" }, content: [{ type: "text", text: "第一段" }] },
      { type: "paragraph", attrs: { blockId: "blk_aaaaaaaaaaaa", author: "user" }, content: [{ type: "text", text: "回车拆分新段" }] },
      { type: "paragraph", content: [{ type: "text", text: "无属性新段" }] },
    ],
  });
  assert.equal(splitOut[0].id, "blk_aaaaaaaaaaaa");
  assert.match(splitOut[1].id, /^blk_[0-9a-f]{12}$/);
  assert.notEqual(splitOut[1].id, "blk_aaaaaaaaaaaa");
  assert.match(splitOut[2].id, /^blk_[0-9a-f]{12}$/);
  assert.equal(SilanBlockMetaExtension.name, "silanBlockMeta");
});

test("Phase2B-Diff: minimal insert/update/delete/move, zero forged author keys, title-only guard, >256 chunking & 409 replay", async () => {
  const prev = [
    { id: "blk_a", kind: "heading" as const, headingLevel: 2, content: "标题", author: "user" as const, actorId: "human:1" },
    { id: "blk_b", kind: "paragraph" as const, headingLevel: null, content: "段落 B", author: "user" as const },
    { id: "blk_c", kind: "paragraph" as const, headingLevel: null, content: "段落 C", author: "silan" as const },
  ];
  const next = [
    { id: "blk_c", kind: "paragraph" as const, headingLevel: null, content: "段落 C（改）", author: "silan" as const },
    { id: "blk_a", kind: "heading" as const, headingLevel: 2, content: "标题", author: "user" as const },
    { id: "blk_d", kind: "quote" as const, headingLevel: null, content: "新增引用", author: "user" as const, sourceRef: "turn:t99" },
  ];
  const ops = diffBlocksToNoteEditOps(prev, next);
  assert.ok(ops.some((o) => o.op === "delete" && o.blockId === "blk_b"));
  assert.ok(ops.some((o) => o.op === "update" && o.blockId === "blk_c"));
  assert.ok(ops.some((o) => o.op === "move" && o.blockId === "blk_c" && o.afterBlockId === null));
  assert.ok(ops.some((o) => o.op === "insert" && o.id === "blk_d" && o.sourceRef === "turn:t99" && o.headingLevel === null));
  assert.equal(findForbiddenAuthorKey(ops), null, "diff ops MUST NEVER contain author/actorId/attribution");

  // Title-only edit still emits operations.length >= 1 to satisfy EditNoteBodySchema.min(1)
  const titleBatches = buildEditNoteBatches(prev, prev, { baseRevision: 4, title: "新标题", prevTitle: "旧标题" });
  assert.equal(titleBatches.length, 1);
  assert.equal(titleBatches[0].title, "新标题");
  assert.ok(titleBatches[0].operations.length >= 1);
  assert.equal(findForbiddenAuthorKey(titleBatches), null);

  // > 256 ops chunking sequentially updates baseRevision from each server response
  const manyNext = Array.from({ length: 310 }, (_, i) => ({
    id: `blk_${String(i).padStart(12, "0")}`,
    kind: "paragraph" as const,
    headingLevel: null,
    content: `行 ${i}`,
    author: "user" as const,
  }));
  const largeBatches = buildEditNoteBatches([], manyNext, { baseRevision: 5 });
  assert.equal(largeBatches.length, 2);
  assert.equal(largeBatches[0].operations.length, MAX_EDIT_OPS_PER_BATCH);
  assert.equal(largeBatches[1].operations.length, 310 - MAX_EDIT_OPS_PER_BATCH);
  assert.equal(findForbiddenAuthorKey(largeBatches), null);

  const submittedRevs: number[] = [];
  const finalNote = await submitNoteEditBatches(
    async (_sp, _id, payload) => {
      submittedRevs.push(payload.baseRevision);
      return {
        note: {
          id: "n1", spaceId: "sp1", compartmentId: "c1", title: "大笔记",
          revision: payload.baseRevision + 1, blocks: [], tags: [], createdAtMs: 1, updatedAtMs: 2,
        },
      };
    },
    "sp1",
    "n1",
    largeBatches,
  );
  assert.deepEqual(submittedRevs, [5, 6]);
  assert.equal(finalNote?.revision, 7);

  // 409 conflict replay fetches latestDoc FIRST before re-diffing against latestDoc.revision
  const latestDoc = {
    id: "n1", spaceId: "sp1", compartmentId: "c1", title: "最新标题", revision: 9,
    blocks: [{ id: "blk_remote", kind: "paragraph" as const, headingLevel: null, content: "远端正文", author: "silan" as const }],
    tags: [], createdAtMs: 1, updatedAtMs: 9,
  };
  const replayBatches = computeConflictReplayPayload(latestDoc, [
    { id: "blk_remote", kind: "paragraph", headingLevel: null, content: "远端正文", author: "silan" },
    { id: "blk_local", kind: "paragraph", headingLevel: null, content: "我的本地改动", author: "user" },
  ]);
  assert.equal(replayBatches.length, 1);
  assert.equal(replayBatches[0].baseRevision, 9);
  assert.equal(replayBatches[0].operations[0].op, "insert");
  assert.equal(findForbiddenAuthorKey(replayBatches), null);

  // Verify live HTTP order of replayLocalNoteEdits (GET latest -> POST edits) & acceptMarginNoteAsNewBlock (sourceRef: margin_note:<id>)
  const origFetch = globalThis.fetch;
  const calls: { method: string; url: string; body?: unknown }[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url, body });
    if (method === "GET" && url.endsWith("/api/spaces/sp1/notes/n1")) {
      return new Response(JSON.stringify({ note: latestDoc }), { status: 200 });
    }
    if (method === "POST" && url.endsWith("/api/spaces/sp1/notes/n1/edits")) {
      assert.equal(findForbiddenAuthorKey(body), null, "HTTP edit payload must contain zero forged author fields");
      return new Response(JSON.stringify({ note: { ...latestDoc, revision: 10 } }), { status: 200 });
    }
    if (method === "POST" && url.endsWith("/api/margin-notes/mn_42/accept")) {
      return new Response(JSON.stringify({ marginNote: { id: "mn_42", status: "accepted" } }), { status: 200 });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }) as typeof fetch;

  try {
    const mine = [{ ...latestDoc.blocks[0], content: "本地覆盖", author: "user" as const }];
    await assert.rejects(
      replayLocalNoteEdits("sp1", "n1", mine, "最新标题"),
      { name: "NoteConflictReplayBlockedError", reason: "missing_base" },
    );
    assert.deepEqual(calls.map(c => c.method), ["GET"], "missing edit base must block a blind overwrite");
    calls.length = 0;
    // The remote title changed since v8, while only the local paragraph changed.
    const replayed = await replayLocalNoteEdits("sp1", "n1", mine, "原始标题", {
      revision: 8, blocks: latestDoc.blocks, title: "原始标题", tags: [],
    });
    assert.equal(replayed.revision, 10);
    assert.equal(calls[0].method, "GET");
    assert.ok(calls[0].url.endsWith("/api/spaces/sp1/notes/n1"), "replay MUST fetch latestDoc first");
    assert.equal(calls[1].method, "POST");
    assert.equal((calls[1].body as { baseRevision: number }).baseRevision, 9);
    assert.equal((calls[1].body as { title?: string }).title, undefined);
    assert.deepEqual((calls[1].body as { operations: unknown[] }).operations, [
      { op: "update", blockId: "blk_remote", content: "本地覆盖" },
    ]);

    calls.length = 0;
    await acceptMarginNoteAsNewBlock("sp1", "n1", {
      id: "mn_42", spaceId: "sp1", compartmentId: "c1", noteId: "n1", sectionId: null, blockId: "blk_remote",
      trigger: "draft_closed", collisionFingerprint: "fp1", title: "补充依据", body: "可补充季度数据",
      evidenceQuote: "Q3", status: "open", ignoreCount: 0, createdAtMs: 1, updatedAtMs: 1,
    });
    const editCall = calls.find((c) => c.url.endsWith("/edits"));
    assert.ok(editCall, "acceptMarginNote must submit an insert op");
    const op0 = (editCall!.body as { operations: { op: string; sourceRef?: string }[] }).operations[0];
    assert.equal(op0.op, "insert", "acceptMarginNote must insert a NEW block, never mutate human blocks");
    assert.equal(op0.sourceRef, "margin_note:mn_42");
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("Phase2B-Stream & Shiki: zero-WASM JS regex engine, structured tokens (zero HTML), citation chips & streaming tokenizer", async () => {
  const staticRes = await highlightCodeTokens("const x: number = 42;\nconsole.log(x);", "ts", false, false);
  assert.equal(staticRes.lines.length, 2);
  assert.ok(staticRes.lines[0].some((t) => t.content.includes("const") && Boolean(t.color)));

  const streamRes = await highlightCodeTokens("function greet() { return '你好'; }", "typescript", true, true);
  assert.ok(streamRes.lines.length >= 1);
  assert.ok(streamRes.lines[0].some((t) => t.content.includes("function")));

  // Citation token transform ignores fenced/open code blocks & inline code and rewrites prose tokens safely
  const transformed = transformCitationTokens("参考 [记忆:mem_1|季度目标] 与 `[记忆:inline_1]`\n```ts\nconst s = '[记忆:raw_code]';");
  assert.match(transformed, /\[季度目标\]\(streamdown:\/\/silan-citation\/mem_1\)/);
  assert.match(transformed, /`\[记忆:inline_1\]`/);
  assert.match(transformed, /'\[记忆:raw_code\]'/);

  // FE2B-B2 & FE2B-NB4: Real renderToStaticMarkup(<StreamingMarkdown />) renders MemoryCitationChip (ZERO [blocked]) and blocks external <img>
  const renderedHtml = renderToStaticMarkup(
    React.createElement(StreamingMarkdown, {
      content: "根据 [记忆:mem_42|春季菜单偏好] 和 `[记忆:in_code]` 以及 ![跟踪图](https://evil.example/pixel.png)\n```ts\nconst x = '[记忆:open_fence]';",
    }),
  );
  assert.equal(CITATION_SCHEME, "streamdown://silan-citation/");
  assert.match(renderedHtml, /title="记忆引用：春季菜单偏好"/, "MemoryCitationChip button must actually mount");
  assert.doesNotMatch(renderedHtml, /\[blocked\]/, "Streamdown rehype-sanitize must never strip citation links");
  assert.match(renderedHtml, /\[记忆:in_code\]/, "inline code citation token must stay literal");
  assert.match(renderedHtml, /\[记忆:open_fence\]/, "open streaming fence citation token must stay literal");
  assert.doesNotMatch(renderedHtml, /<img\b/i, "external markdown images must never emit auto-loading <img>");
  assert.match(renderedHtml, /href="https:\/\/evil\.example\/pixel\.png"/, "external markdown image should render as click-to-open link");

  const workerSrc = fs
    .readFileSync(path.join(srcRoot, "workers/shikiWorker.ts"), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/.*$/gm, "");
  assert.match(workerSrc, /createJavaScriptRegexEngine/, "shikiWorker must use pure JS regex engine (zero WASM)");
  assert.doesNotMatch(workerSrc, /codeToHtml|oniguruma|wasm/i, "shikiWorker must never emit HTML or load WASM");
  assert.match(workerSrc, /\.catch\(\([\s\S]*highlighterPromise\s*=\s*null/, "shikiWorker must clear rejected highlighterPromise");
});

test("FE2B-B1: dispatchLiveTurn streams SSE runtimeTurn & botDirectTurn into useStreamStore under non-null streamKey", async () => {
  const origFetch = globalThis.fetch;
  useStreamStore.getState().resetAll();
  const observedBodies: { url: string; body: Record<string, unknown> }[] = [];
  const snapshots: { status: string; thinking: string; text: string; toolCount: number }[] = [];

  const makeSse = (frames: Array<{ event: string; data: unknown }>) => {
    const enc = new TextEncoder();
    return new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          for (const f of frames) {
            controller.enqueue(enc.encode(`event: ${f.event}\ndata: ${JSON.stringify(f.data)}\n\n`));
          }
          controller.close();
        },
      }),
      { status: 200, headers: { "content-type": "text/event-stream; charset=utf-8" } },
    );
  };

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    observedBodies.push({ url, body });
    if (url.endsWith("/api/runtime/turn")) {
      return makeSse([
        { event: "meta", data: { turnId: "t_sse_1", spaceId: "sp_1", conversationId: "conv_new_1" } },
        { event: "thinking_delta", data: { delta: "先检索空间记忆…" } },
        { event: "tool_call", data: { toolCall: { id: "tc_1", name: "memory.search", status: "done" } } },
        { event: "text_delta", data: { delta: "你好，" } },
        { event: "text_delta", data: { delta: "Silan。" } },
        {
          event: "done",
          data: {
            turnId: "t_sse_1", spaceId: "sp_1", conversationId: "conv_new_1",
            turnWeight: "lightweight", mode: "model", speaker: { kind: "silan", harness: "model" },
            autoAttachedBot: false, matchedMention: null, memoryCitations: [], l1Count: 0, replyText: "你好，Silan。",
          },
        },
      ]);
    }
    if (url.endsWith("/api/bots/bot_1/turn")) {
      return makeSse([
        { event: "meta", data: { turnId: "bt_sse_1", botId: "bot_1", conversationId: "bconv_1" } },
        { event: "text_delta", data: { delta: "红队复核完毕" } },
        {
          event: "done",
          data: {
            turnId: "bt_sse_1", botId: "bot_1", conversationId: "bconv_1",
            turnWeight: "lightweight", mode: "model",
            speaker: { kind: "bot", botId: "bot_1", botName: "红队", botHandle: "red", harness: "model" },
            mountedToolNames: [], memoryCitations: [], l1Count: 0, replyText: "红队复核完毕",
          },
        },
      ]);
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }) as typeof fetch;

  const streamKey = "pending-1700000000000";
  const unsub = useStreamStore.subscribe((state) => {
    const b = state.buffers[streamKey];
    if (b) snapshots.push({ status: b.status, thinking: b.thinking, text: b.text, toolCount: b.toolCalls.length });
  });

  try {
    const spaceRes = await dispatchLiveTurn({
      prompt: "帮我梳理进展",
      speaker: MAIN_BRAIN_PERSONA,
      spaceId: "sp_1",
      bots: [MAIN_BRAIN_BOT],
      streamKey,
    });
    assert.equal(spaceRes.ok, true);
    assert.equal(observedBodies[0].body.stream, true, "dispatchLiveTurn must invoke streamRuntimeTurn with stream:true");
    const finalBuf = useStreamStore.getState().buffers[streamKey];
    assert.ok(finalBuf, "stream buffer must exist under deterministic pending streamKey");
    assert.equal(finalBuf.status, "done");
    assert.equal(finalBuf.thinking, "先检索空间记忆…");
    assert.equal(finalBuf.text, "你好，Silan。");
    assert.equal(finalBuf.toolCalls.length, 1);
    assert.equal(finalBuf.toolCalls[0].name, "memory.search");
    assert.ok(snapshots.some((s) => s.status === "streaming"));

    useStreamStore.getState().clearStream(streamKey);
    assert.equal(useStreamStore.getState().buffers[streamKey], undefined, "atomic clearStream must remove buffer");

    const botKey = "pending-bot-1";
    const botRes = await dispatchLiveTurn({
      prompt: "请盲审",
      speaker: { id: "bot_1", botId: "bot_1", name: "红队", roleLabel: "盲审", isRole: true },
      spaceId: null,
      bots: [
        MAIN_BRAIN_BOT,
        {
          id: "bot_1", name: "红队", handle: "@red", specialty: "审计", disclosureLabel: "隔离",
          activeSpaceIds: [], personaId: "bot_1", discloseToBrain: false, crossSpaceFacts: false, lifecycleState: "active",
        },
      ],
      streamKey: botKey,
    });
    assert.equal(botRes.ok, true);
    assert.equal(observedBodies[1].body.stream, true, "dispatchLiveTurn must invoke streamBotDirectTurn with stream:true");
    assert.equal(useStreamStore.getState().buffers[botKey]?.text, "红队复核完毕");
    useStreamStore.getState().clearStream(botKey);
  } finally {
    unsub();
    globalThis.fetch = origFetch;
    useStreamStore.getState().resetAll();
  }
});

test("FE2B-B3 & FE2BQA-3.7: zero-edit lossless round-trip across nested/tight lists, ordered start=3, multiline, unfenced/tilde code, *italic*, intraword _ & silan blocks", () => {
  const blocks = [
    { id: "blk_000000000001", kind: "heading" as const, headingLevel: 2, content: "章节 *重点* LOCAL_DRAFT_KEEP_99", author: "silan" as const },
    { id: "blk_000000000002", kind: "paragraph" as const, headingLevel: null, content: "第一行 LOCAL_DRAFT_KEEP_99 与 *斜体* 和 snake_case_var\n第二行保留换行", author: "user" as const },
    { id: "blk_000000000003", kind: "list" as const, headingLevel: null, content: "- Parent\n  - Child 1\n  - Child 2\n- Sibling", author: "silan" as const },
    { id: "blk_000000000004", kind: "list" as const, headingLevel: null, content: "3. Third\n4. Fourth", author: "persona" as const },
    { id: "blk_000000000005", kind: "list" as const, headingLevel: null, content: "- [x] Done\n  - [ ] Subtask", author: "user" as const },
    { id: "blk_000000000006", kind: "quote" as const, headingLevel: null, content: "Quote line 1\nQuote line 2", author: "persona" as const },
    { id: "blk_000000000007", kind: "code" as const, headingLevel: null, content: "const unfenced = LOCAL_DRAFT_KEEP_99;\nconsole.log(unfenced);", author: "silan" as const },
    { id: "blk_000000000008", kind: "code" as const, headingLevel: null, content: "~~~~markdown\n```ts\nconst x = 1;\n```\n~~~~", author: "user" as const },
    { id: "blk_000000000009", kind: "table" as const, headingLevel: null, content: "| Key | Value |\n| --- | --- |\n| LOCAL_DRAFT_KEEP_99 | ok |", author: "user" as const },
    { id: "blk_000000000010", kind: "divider" as const, headingLevel: null, content: "---", author: "user" as const },
  ];

  const roundTripped = tiptapDocToNoteBlocks(noteBlocksToTiptapDoc(blocks));
  assert.equal(diffBlocksToNoteEditOps(blocks, roundTripped).length, 0, "zero-edit round-trip MUST emit 0 NoteEditOps");
  assert.equal(roundTripped[1].content.includes("LOCAL_DRAFT_KEEP_99"), true);
  assert.equal(roundTripped[1].content.includes("\\_"), false, "intraword underscores must never be escaped");
  assert.equal(roundTripped[2].author, "silan", "untouched silan block authorship preserved");
  assert.equal(roundTripped[3].author, "persona", "untouched persona block authorship preserved");
});

test("FE2B-B4: keepOnSplit:false on all block meta attrs & appendTransaction persistent blockId + pos-0 split preservation", () => {
  const globalAttrs = SilanBlockMetaExtension.config.addGlobalAttributes?.call({
    name: "silanBlockMeta", options: {}, storage: {}, extensions: [],
  }) ?? [];
  assert.equal(globalAttrs.length, 1);
  for (const key of ["blockId", "author", "actorId", "revision", "contentHash", "sourceRef"]) {
    assert.equal(globalAttrs[0].attributes[key].keepOnSplit, false, `${key} must set keepOnSplit: false`);
  }

  const schema = getSchema([StarterKit, SilanBlockMetaExtension, NoteTableKit]);
  const plugins = SilanBlockMetaExtension.config.addProseMirrorPlugins?.call({
    name: "silanBlockMeta", options: {}, storage: {}, editor: {} as never, type: null, parent: null,
  }) ?? [];
  assert.equal(plugins.length, 1);

  const initDoc = schema.node("doc", null, [
    schema.node("paragraph", { blockId: "blk_aaaaaaaaaaaa", author: "silan", sourceRef: "turn:t1" }, [schema.text("原始内容")]),
  ]);
  let state = EditorState.create({ schema, doc: initDoc, plugins });

  // 1. Inserting a block with missing blockId and a duplicate blockId -> appendTransaction assigns persistent fresh IDs & clears metadata
  const dupPara = schema.node("paragraph", { blockId: "blk_aaaaaaaaaaaa", author: "silan", sourceRef: "turn:t1" }, [schema.text("重复段落")]);
  const nullPara = schema.node("paragraph", { blockId: null, author: null, sourceRef: null }, [schema.text("新段落")]);
  state = state.apply(state.tr.insert(state.doc.content.size, [dupPara, nullPara]));
  assert.equal(state.doc.child(0).attrs.blockId, "blk_aaaaaaaaaaaa");
  assert.match(String(state.doc.child(1).attrs.blockId), /^blk_[0-9a-f]{12}$/);
  assert.notEqual(state.doc.child(1).attrs.blockId, "blk_aaaaaaaaaaaa");
  assert.equal(state.doc.child(1).attrs.sourceRef, null, "duplicate split block must clear sourceRef");
  assert.match(String(state.doc.child(2).attrs.blockId), /^blk_[0-9a-f]{12}$/);

  // 2. Pos-0 split: blank paragraph inserted above keeps old attrs initially, non-empty original paragraph below has null blockId -> plugin swaps so original block keeps blk_aaaaaaaaaaaa & sourceRef
  const pos0State0 = EditorState.create({ schema, doc: initDoc, plugins });
  const pos0Doc = schema.node("doc", null, [
    schema.node("paragraph", { blockId: "blk_aaaaaaaaaaaa", author: "silan", sourceRef: "turn:t1" }),
    schema.node("paragraph", { blockId: null, author: null, sourceRef: null }, [schema.text("原始内容")]),
  ]);
  const pos0State1 = pos0State0.apply(pos0State0.tr.replaceWith(0, pos0State0.doc.content.size, pos0Doc.content));
  assert.notEqual(pos0State1.doc.child(0).attrs.blockId, "blk_aaaaaaaaaaaa", "blank line above must receive a fresh blockId");
  assert.equal(pos0State1.doc.child(0).attrs.sourceRef, null, "blank line above must clear sourceRef");
  assert.equal(pos0State1.doc.child(1).attrs.blockId, "blk_aaaaaaaaaaaa", "original non-empty block below must retain original blockId");
  assert.equal(pos0State1.doc.child(1).attrs.sourceRef, "turn:t1", "original non-empty block below must retain sourceRef");
});

test("FE2B-B5: acceptMarginNoteAsNewBlock falls back when mn.blockId was deleted and scrubs secrets", async () => {
  const origFetch = globalThis.fetch;
  let capturedBody: { operations: { afterBlockId?: string | null; content: string }[] } | null = null;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    if ((init?.method ?? "GET") === "GET" && url.endsWith("/api/spaces/sp1/notes/n1")) {
      return new Response(
        JSON.stringify({
          note: {
            id: "n1", spaceId: "sp1", compartmentId: "c1", title: "笔记", revision: 4,
            blocks: [{ id: "blk_survivor", kind: "paragraph", headingLevel: null, content: "仍在", author: "user" }],
            tags: [], createdAtMs: 1, updatedAtMs: 4,
          },
        }),
        { status: 200 },
      );
    }
    if (init?.method === "POST" && url.endsWith("/api/spaces/sp1/notes/n1/edits")) {
      capturedBody = JSON.parse(String(init.body));
      return new Response(JSON.stringify({ note: { id: "n1", spaceId: "sp1", compartmentId: "c1", title: "笔记", revision: 5, blocks: [], tags: [], createdAtMs: 1, updatedAtMs: 5 } }), { status: 200 });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }) as typeof fetch;

  try {
    await acceptMarginNoteAsNewBlock("sp1", "n1", {
      id: "mn_99", spaceId: "sp1", compartmentId: "c1", noteId: "n1", sectionId: null, blockId: "blk_deleted_earlier",
      trigger: "draft_closed", collisionFingerprint: "fp", title: "提示", body: "勿泄漏 sk-proj-ABCDEFGHIJKLMNOPQRSTUVWXYZ123456",
      evidenceQuote: "", status: "open", ignoreCount: 0, createdAtMs: 1, updatedAtMs: 1,
    });
    assert.ok(capturedBody);
    assert.equal(capturedBody!.operations[0].afterBlockId, "blk_survivor", "deleted anchor must fall back to last existing block");
    assert.doesNotMatch(capturedBody!.operations[0].content, /sk-proj-/, "margin note content must be secret-redacted");
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("FE2B-B6: shikiClient skips tokenCache when stream:true and caches when stream:false", async () => {
  const origWorker = globalThis.Worker;
  class FakeWorker {
    onmessage: ((ev: MessageEvent) => void) | null = null;
    onerror: (() => void) | null = null;
    postMessage(req: { id: number; code: string }) {
      queueMicrotask(() => {
        this.onmessage?.({ data: { id: req.id, result: { lines: [[{ content: req.code, color: "#005cc5" }]] } } } as MessageEvent);
      });
    }
    terminate() {}
  }
  (globalThis as unknown as { Worker: unknown }).Worker = FakeWorker;
  try {
    const streamRes = await requestCodeHighlight("const streamingPrefix = 1", "ts", false, true);
    assert.ok(streamRes);
    assert.equal(getCachedCodeHighlight("const streamingPrefix = 1", "ts", false), null, "stream:true must NOT pollute tokenCache");

    const finalRes = await requestCodeHighlight("const finalizedCode = 2", "ts", false, false);
    assert.ok(finalRes);
    assert.deepEqual(getCachedCodeHighlight("const finalizedCode = 2", "ts", false), finalRes, "stream:false must populate tokenCache");
  } finally {
    (globalThis as unknown as { Worker: unknown }).Worker = origWorker;
  }
});

test("FE2BQA-4: fetchAllPaginatedMemories loops limit=200 offsets across 450 memories with bounded cap", async () => {
  const totalCount = 450;
  const allEntries = Array.from({ length: totalCount }, (_, i) => ({
    id: `mem_${i}`, lineageId: `lin_${i}`, revision: 1, layer: "L1" as const, scope: "space" as const,
    compartmentId: "cmp_1", title: `记忆 ${i}`, content: `内容 ${i}`, evidenceQuote: "",
    lifecycleState: "active" as const, recordedAtMs: 1000 + i,
  }));
  const offsets: number[] = [];
  const fakeClient = {
    async listMemories(opts?: { limit?: number; offset?: number }) {
      const limit = opts?.limit ?? 200;
      const offset = opts?.offset ?? 0;
      offsets.push(offset);
      const entries = allEntries.slice(offset, offset + limit);
      return { entries, total: totalCount, limit, offset, hasMore: offset + entries.length < totalCount };
    },
  };
  const loaded = await fetchAllPaginatedMemories(fakeClient as never, 200, 2000);
  assert.equal(loaded.length, 450);
  assert.deepEqual(offsets, [0, 200, 400]);
});

test("Phase2B-Isolation & LOC Caps: strict lazy CodeMirror, zero innerHTML across apps/web/src, and every LOC cap enforced", () => {
  const walk = (dir: string): string[] =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((ent) => {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) return walk(full);
      return /\.(ts|tsx)$/.test(ent.name) ? [full] : [];
    });

  const uiSrcRoot = path.resolve(srcRoot, "../../../packages/ui/src");
  for (const [label, root] of [["apps/web/src", srcRoot], ["packages/ui/src", uiSrcRoot]] as const) {
    for (const file of walk(root)) {
      const rel = path.relative(root, file).replace(/\\/g, "/");
      const content = fs.readFileSync(file, "utf8");
      const lines = content.split("\n").length;
      assert.ok(lines <= 900, `${label}/${rel} exceeds 900 LOC cap (${lines})`);
      assert.doesNotMatch(content, /dangerouslySetInnerHTML|\.innerHTML\b/, `${label}/${rel} must never use innerHTML`);
      if (!(label === "apps/web/src" && rel === "features/space/LazyCodeDiffSurface.tsx")) {
        assert.doesNotMatch(content, /from\s+["']@codemirror\//, `Static @codemirror import leaked into ${label}/${rel}`);
      }
    }
  }

  const wbSrc = fs.readFileSync(path.join(srcRoot, "features/space/FolderWorkbench.tsx"), "utf8");
  assert.match(wbSrc, /lazy\(\(\)\s*=>\s*import\(["']\.\/LazyCodeDiffSurface["']\)\)/, "FolderWorkbench must strictly React.lazy load LazyCodeDiffSurface");

  const caps: Record<string, number> = {
    "workers/shikiWorker.ts": 95,
    "workers/shikiClient.ts": 100,
    "features/notes/noteBlockAdapter.ts": 100,
    "features/notes/noteMarkdownCodec.ts": 100,
    "features/notes/noteBlockDiff.ts": 100,
    "features/notes/noteEditorActions.ts": 100,
    "styles/prose-editor.css": 160,
    "components/stream/StreamingMarkdown.tsx": 150,
    "components/ConversationStream.tsx": 320,
    "features/notes/DynamicNoteEditor.tsx": 360,
    "features/knowledge/MemoryGovernancePane.tsx": 320,
    "features/space/LazyCodeDiffSurface.tsx": 180,
  };
  for (const [rel, maxLoc] of Object.entries(caps)) {
    const lineCount = fs.readFileSync(path.join(srcRoot, rel), "utf8").trimEnd().split("\n").length;
    assert.ok(lineCount <= maxLoc, `${rel} exceeds Phase 2B LOC cap: ${lineCount} > ${maxLoc}`);
  }
});
