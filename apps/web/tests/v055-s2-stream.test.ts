import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import module from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import ts from "typescript";
import type { BatchCoEditManifest } from "../src/lib/v05Contracts.ts";
import type { S2LiveToolStep, S2RuntimeNotice } from "../src/lib/v055Contracts.ts";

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
      const out = ts.transpileModule(fs.readFileSync(filePath, "utf8"), {
        fileName: filePath,
        compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      });
      return { format: "module", source: out.outputText, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

const { consumeSseStream } = await import("../src/api/sseStream.ts");
const { SilanApiError } = await import("../src/api/silanTransport.ts");
const { resumeS2Fiber } = await import("../src/api/s2Api.ts");
const { steerS2Run, followUpS2Run, dispatchS2SteerForPrompt } = await import("../src/api/s2SteerApi.ts");
const { useStreamStore, deriveStreamPhase } = await import("../src/stores/useStreamStore.ts");
const { formatStepDuration } = await import("../src/lib/s2TimelineSummary.ts");
const { S2LiveStepList, formatRuntimeNoticeLabel } = await import("../src/ui/ai/S2LiveStepList.tsx");
const { StreamingTurnRow } = await import("../src/components/stream/StreamingTurnRow.tsx");
const { S2ExecutionTimeline } = await import("../src/ui/ai/S2ExecutionTimeline.tsx");
const { S2BatchConfirmCard } = await import("../src/ui/ai/S2BatchConfirmCard.tsx");
const { TurnActions } = await import("../src/components/stream/TurnChrome.tsx");

function renderWithQuery(node: React.ReactElement): string {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderToStaticMarkup(React.createElement(QueryClientProvider, { client: qc }, node));
}

function makeSseResponse(chunks: string[]): Response {
  const enc = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(enc.encode(chunk));
      controller.close();
    },
  });
  return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream; charset=utf-8" } });
}

test("W1-D-1: consumeSseStream parses real S2 frames (tool_start/update/end, s2_status, runId) alongside legacy frames", async () => {
  const collected: unknown[] = [];
  const res = makeSseResponse([
    'event: meta\ndata: {"turnId":"t-1","spaceId":"sp-1","runId":"run-42"}\n\n',
    'event: thinking_delta\ndata: {"delta":"分析资料中"}\n\n',
    'event: tool_start\ndata: {"callId":"call-1","toolName":"doc_read_window","stepIndex":0}\n\n',
    'event: tool_update\ndata: {"callId":"call-1","toolName":"doc_read_window","stream":"stdout","delta":"chunk A\\n"}\n\n',
    'event: tool_end\ndata: {"callId":"call-1","toolName":"doc_read_window","status":"ok","durationMs":145,"outputSha256":"abc123"}\n\n',
    'event: tool_start\ndata: {"callId":"call-2","toolName":"sandbox_compute","stepIndex":1}\n\n',
    'event: tool_end\ndata: {"callId":"call-2","toolName":"sandbox_compute","status":"blocked","durationMs":12}\n\n',
    'event: s2_status\ndata: {"kind":"transient_retry","detail":"模型通道繁忙，准备重试","attempt":2,"maxAttempts":3,"runId":"run-42"}\n\n',
    'event: tool_call\ndata: {"toolCall":{"id":"legacy-1","name":"read_note","status":"completed"}}\n\n',
    'event: text_delta\ndata: {"delta":"已完成分析"}\n\n',
    'event: done\ndata: {"replyText":"已完成分析"}\n\n',
  ]);
  await consumeSseStream(res, (ev) => { collected.push(ev); });

  assert.equal(collected.length, 11);
  assert.deepEqual(collected[0], { type: "meta", runId: "run-42", data: { turnId: "t-1", spaceId: "sp-1", runId: "run-42" } });
  assert.deepEqual(collected[1], { type: "thinking_delta", delta: "分析资料中" });
  assert.deepEqual(collected[2], { type: "tool_start", callId: "call-1", toolName: "doc_read_window", stepIndex: 0, data: { callId: "call-1", toolName: "doc_read_window", stepIndex: 0 } });
  assert.deepEqual(collected[3], { type: "tool_update", callId: "call-1", toolName: "doc_read_window", stream: "stdout", delta: "chunk A\n", data: { callId: "call-1", toolName: "doc_read_window", stream: "stdout", delta: "chunk A\n" } });
  assert.deepEqual(collected[4], { type: "tool_end", callId: "call-1", toolName: "doc_read_window", status: "done", durationMs: 145, outputSha256: "abc123", data: { callId: "call-1", toolName: "doc_read_window", status: "ok", durationMs: 145, outputSha256: "abc123" } });
  assert.deepEqual(collected[6], { type: "tool_end", callId: "call-2", toolName: "sandbox_compute", status: "error", durationMs: 12, data: { callId: "call-2", toolName: "sandbox_compute", status: "blocked", durationMs: 12 } });
  assert.deepEqual(collected[7], { type: "s2_status", kind: "transient_retry", detail: "模型通道繁忙，准备重试", attempt: 2, maxAttempts: 3, runId: "run-42", data: { kind: "transient_retry", detail: "模型通道繁忙，准备重试", attempt: 2, maxAttempts: 3, runId: "run-42" } });
  assert.deepEqual(collected[8], { type: "tool_call", toolCall: { id: "legacy-1", name: "read_note", status: "completed" } });
  assert.deepEqual(collected[9], { type: "text_delta", delta: "已完成分析" });
  assert.deepEqual(collected[10], { type: "done", data: { replyText: "已完成分析" } });
});

test("W1-D-2: useStreamStore manages runId, liveSteps, bounded outputPreview (<= 600), runtimeNotice & thread isolation", async () => {
  const store = useStreamStore.getState();
  store.resetAll();
  store.startStream("thread-A", { spaceId: "sp-1" });
  store.startStream("thread-B", { spaceId: "sp-2" });
  const threadBRefBefore = useStreamStore.getState().buffers["thread-B"];

  store.setRunId("thread-A", "run-99");
  store.startToolStep("thread-A", { callId: "c1", toolName: "sandbox_compute", stepIndex: 0, startedAtMs: 1000 });
  store.appendToolStepUpdate("thread-A", "c1", "A".repeat(450));
  store.appendToolStepUpdate("thread-A", "c1", "B".repeat(300));

  const midBuf = useStreamStore.getState().buffers["thread-A"];
  assert.equal(midBuf.runId, "run-99");
  assert.equal(midBuf.liveSteps.length, 1);
  assert.equal(midBuf.liveSteps[0].status, "running");
  assert.equal(midBuf.liveSteps[0].outputPreview?.length, 600, "outputPreview must stay bounded <= 600 chars");
  assert.ok(midBuf.liveSteps[0].outputPreview?.endsWith("B".repeat(300)), "must preserve tail of high-volume stdout");
  assert.equal(deriveStreamPhase({ status: "streaming", liveSteps: midBuf.liveSteps }), "working");
  assert.equal(deriveStreamPhase({ status: "streaming", liveSteps: midBuf.liveSteps, text: "开始输出" }), "streaming");

  store.finishToolStep("thread-A", { callId: "c1", status: "done", durationMs: 1420, outputSha256: "sha-1" });
  const notice: S2RuntimeNotice = { kind: "compaction", detail: "已压缩早期工具输出", atMs: 2500 };
  store.setRuntimeNotice("thread-A", notice);

  const afterBuf = useStreamStore.getState().buffers["thread-A"];
  assert.equal(afterBuf.liveSteps[0].status, "done");
  assert.equal(afterBuf.liveSteps[0].durationMs, 1420);
  assert.equal(afterBuf.liveSteps[0].outputSha256, "sha-1");
  assert.deepEqual(afterBuf.runtimeNotice, notice);
  assert.strictEqual(useStreamStore.getState().buffers["thread-B"], threadBRefBefore);

  // R1-B5: PEM private key > 600 chars must be redacted BEFORE tail truncation so tail never leaks raw key material
  const pemChunk = `-----BEGIN PRIVATE KEY-----\n${"A1b2C3d4E5f6G7h8I9j0".repeat(45)}\n-----END PRIVATE KEY-----`;
  store.startToolStep("thread-A", { callId: "c-secret", toolName: "read_file" });
  store.appendToolStepUpdate("thread-A", "c-secret", pemChunk);
  const preview = useStreamStore.getState().buffers["thread-A"].liveSteps.find((s) => s.callId === "c-secret")?.outputPreview ?? "";
  assert.ok(!preview.includes("A1b2C3d4E5f6G7h8I9j0"), "raw PEM body must never survive tail truncation");

  // R1-B4: dispatchS2SteerForPrompt scrubs secrets & surfaces legacy-daemon detail
  const sent: string[] = [];
  const steerOk = await dispatchS2SteerForPrompt(
    { kind: "space", id: "sp-1" },
    "run-1",
    "请先核对 sk-1234567890abcdef1234567890 再继续",
    undefined,
    { async request<T>(_m: string, _p: string, body?: unknown): Promise<T> { sent.push((body as { message: string }).message); return { queued: true } as T; } },
  );
  assert.equal(steerOk.queued, true);
  assert.ok(sent[0] && !sent[0].includes("sk-1234567890abcdef1234567890"));
  const steerLegacy = await dispatchS2SteerForPrompt(
    { kind: "space", id: "sp-1" },
    "run-1",
    "继续",
    undefined,
    { async request<T>(): Promise<T> { throw new SilanApiError(404, "NotFound", "missing"); } },
  );
  assert.equal(steerLegacy.queued, false);
  assert.equal(steerLegacy.unsupported, true);
  assert.match(steerLegacy.detail ?? "", /不支持运行中插话/);
  store.resetAll();
});

test("W1-D-3: steerS2Run & followUpS2Run target Space/Bot routes and degrade cleanly on 404/405/501", async () => {
  const calls: Array<{ method: string; path: string; body: unknown }> = [];
  const requester = {
    async request<T>(method: string, reqPath: string, body?: unknown): Promise<T> {
      calls.push({ method, path: reqPath, body });
      return { queued: true, queueDepth: 2 } as T;
    },
  };

  const spaceRes = await steerS2Run({ kind: "space", id: "sp/1" }, "run/42", { message: "先核对表头", mode: "one-at-a-time" }, requester);
  const botRes = await followUpS2Run({ kind: "bot", id: "bot/7" }, "run/42", { message: "补充总结" }, requester);
  assert.deepEqual(spaceRes, { supported: true, queued: true, queueDepth: 2 });
  assert.deepEqual(botRes, { supported: true, queued: true, queueDepth: 2 });
  assert.deepEqual(calls, [
    { method: "POST", path: "/api/spaces/sp%2F1/s2/runs/run%2F42/steer", body: { message: "先核对表头", mode: "one-at-a-time" } },
    { method: "POST", path: "/api/bots/bot%2F7/s2/runs/run%2F42/follow-up", body: { message: "补充总结" } },
  ]);

  for (const status of [404, 405, 501] as const) {
    const degraded = await steerS2Run(
      { kind: "space", id: "sp-1" },
      "run-1",
      { message: "调整方向" },
      { async request<T>(): Promise<T> { throw new SilanApiError(status, `HTTP_${status}`, "Not Found"); } },
    );
    assert.deepEqual(degraded, { supported: false, reason: `legacy_daemon_http_${status}` });
  }

  await assert.rejects(
    () => steerS2Run(
      { kind: "space", id: "sp-1" },
      "run-1",
      { message: "调整方向" },
      { async request<T>(): Promise<T> { throw new SilanApiError(500, "InternalError", "boom"); } },
    ),
    /boom/,
  );
});

test("W1-D-4: resumeS2Fiber retries cleanly without continueRun on legacy .strict() HTTP 400 and preserves unrelated 400", async () => {
  const bodies: unknown[] = [];
  let attempt = 0;
  const res = await resumeS2Fiber("sp-1", "fib-1", { approved: true, continueRun: true }, {
    async request<T>(_method: string, _path: string, body?: unknown): Promise<T> {
      bodies.push(body);
      attempt += 1;
      if (attempt === 1) throw new SilanApiError(400, "ValidationError", "Unrecognized key(s) in object: 'continueRun'");
      return { status: "confirmed", fiberId: "fib-1", batchId: null } as T;
    },
  });
  assert.deepEqual(res, { status: "confirmed", fiberId: "fib-1", batchId: null });
  assert.deepEqual(bodies, [{ approved: true, continueRun: true }, { approved: true }]);

  let badCalls = 0;
  await assert.rejects(
    () => resumeS2Fiber("sp-1", "fib-1", { approved: false, reason: "x", continueRun: true }, {
      async request<T>(): Promise<T> {
        badCalls += 1;
        throw new SilanApiError(400, "ValidationError", "reason exceeds maximum length");
      },
    }),
    /reason exceeds maximum length/,
  );
  assert.equal(badCalls, 1);
});

test("W1-D-5: S2LiveStepList, StreamingTurnRow, S2ExecutionTimeline & S2BatchConfirmCard SSR + canonical labels + single live region", () => {
  assert.equal(formatStepDuration(42), "42ms");
  assert.equal(formatStepDuration(1420), "1.4s");
  assert.equal(formatRuntimeNoticeLabel("context_compaction"), "上下文整理");
  assert.equal(formatRuntimeNoticeLabel("transient_retry"), "自动重试");

  const steps: S2LiveToolStep[] = [
    { callId: "s1", toolName: "doc_read_window", stepIndex: 0, status: "done", startedAtMs: 1000, durationMs: 42 },
    { callId: "s2", toolName: "sandbox_compute", stepIndex: 1, status: "running", startedAtMs: 1050, durationMs: 1400, outputPreview: "line 1" },
    { callId: "s3", toolName: "verify_recipe", stepIndex: 2, status: "error", startedAtMs: 2450, durationMs: 18 },
  ];
  const notice: S2RuntimeNotice = { kind: "transient_retry", detail: "连接波动，正在重试", attempt: 2, maxAttempts: 3, atMs: 2500 };

  const listHtml = renderToStaticMarkup(React.createElement(S2LiveStepList, { steps, notice, isStreaming: true }));
  assert.match(listHtml, /分段读取资料/);
  assert.match(listHtml, /沙箱确定性复算/);
  assert.match(listHtml, /执行验收核对/);
  assert.match(listHtml, /已完成/);
  assert.match(listHtml, /处理中/);
  assert.match(listHtml, /未完成/);
  assert.match(listHtml, /42ms/);
  assert.match(listHtml, /1\.4s/);
  assert.match(listHtml, /自动重试/);
  assert.match(listHtml, /2\/3/);
  assert.doesNotMatch(listHtml, /role="status"/, "S2LiveStepList must not introduce nested role=status");

  const rowHtml = renderWithQuery(React.createElement(StreamingTurnRow, {
    threadId: "thr-live",
    inFlight: { prompt: "帮我查一下", speaker: { id: "silan", name: "Silan", handle: "@silan", isRole: false }, spaceId: "sp-1", startedAtMs: 900 },
  }));
  assert.equal((rowHtml.match(/role="status"/g) ?? []).length, 1, "StreamingTurnRow SSR must emit strictly 1 role=status");
  assert.match(rowHtml, /class="sr-only"[^>]*role="status"/);

  const streamingRowSrc = fs.readFileSync(path.join(srcRoot, "components/stream/StreamingTurnRow.tsx"), "utf8");
  assert.match(streamingRowSrc, /<S2LiveStepList\s+steps=\{liveSteps\}\s+notice=\{runtimeNotice\}/);
  assert.match(streamingRowSrc, /deriveStreamPhase\(\{[\s\S]*liveSteps/);

  const tlHtml = renderWithQuery(React.createElement(S2ExecutionTimeline, { spaceId: "sp-1", liveSteps: steps, runtimeNotice: notice, isStreaming: true }));
  assert.match(tlHtml, /读取 1 份资料 → 沙箱复算 1 项 → 验收核对 1 项/);

  const stagedBatch: BatchCoEditManifest = {
    manifestVersion: 1, batchId: "b-1", spaceId: "sp-1", compartmentId: "cmp-1", summary: "更新两份文件",
    fiberId: "fib-1", fiberGeneration: 1, programHash: "hash", actorScope: "silan:brain", noteAuthor: "silan",
    actorId: "human", botId: null, botCompartmentId: null, targetScope: "space:sp-1", manifestDigestSha256: "digest",
    authorityEpoch: 1, mandateFingerprint: "fp", trustCellEligible: false, trustCellId: null, status: "staged",
    files: [], notes: [], priorNoteSnapshots: [], notesRestored: false, ambiguousEffectIds: [], conflictPaths: [],
    ownership: { ownerSpaceId: "sp-1", ownerBotId: null, runId: null }, createdAtMs: 1000, updatedAtMs: 1000,
  };
  const cardHtml = renderWithQuery(React.createElement(S2BatchConfirmCard, { spaceId: "sp-1", batch: stagedBatch }));
  assert.match(cardHtml, /批准后自动继续执行/);
});

test("W1-D-6: TurnChrome uses @base-ui/react/menu with zero hand-rolled pointerdown listener", () => {
  const chromeSrc = fs.readFileSync(path.resolve(srcRoot, "../../../packages/ui/src/ai/TurnChromeView.tsx"), "utf8");
  assert.match(chromeSrc, /from\s+["']@base-ui\/react\/menu["']/);
  assert.match(chromeSrc, /Menu\.Root/);
  assert.match(chromeSrc, /Menu\.Trigger/);
  assert.match(chromeSrc, /Menu\.Popup/);
  assert.match(chromeSrc, /Menu\.Item/);
  assert.doesNotMatch(chromeSrc, /addEventListener\(["']pointerdown["']/, "TurnChrome must not hand-roll pointerdown listener");

  const html = renderToStaticMarkup(React.createElement(TurnActions, {
    turn: { id: "turn-1", role: "agent", speaker: "Silan", text: "正文回复", citations: [], ts: "10:00", turnSpaceId: "sp-1" },
    quoteSeed: "正文回复",
    onSaveToNote: async () => true,
    onRecordRuling: async () => true,
    onRecordMemory: async () => true,
    onInspectCitations: () => {},
  }));
  assert.match(html, /复制/);
  assert.match(html, /沉淀/);
});
