import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createModels, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { WebSocket } from "ws";
import { createDaemon, type DaemonAuthContext } from "../apps/daemon/src/index.ts";
import {
  ApiConflictErrorSchema,
  ConversationTurnsResponseSchema,
  DetachedRunStatusViewSchema,
  PyramidSummarySchema,
  S2ResumeResponseSchema,
  S2RunStopResponseSchema,
  TwoLineReceiptSchema,
  WorkspaceBootstrapResponseSchema,
  type ConversationTurnsResponse,
  type DaemonEvent,
  type DetachedPublicRunStatus,
  type DetachedRunEffectState,
  type DetachedRunStatusView,
  type S2TouchedNoteRef,
} from "../packages/contracts/src/index.ts";

const sha256 = (text: string): string => crypto.createHash("sha256").update(text, "utf8").digest("hex");

interface SseFrame { readonly event: string; readonly data: Record<string, unknown>; }
interface NoteDto { readonly id: string; readonly title: string; readonly revision: number; readonly blocks: ReadonlyArray<{ readonly id: string; readonly content: string }>; }
interface WsWatcher {
  readonly events: DaemonEvent[];
  waitForEvent(pred: (ev: DaemonEvent) => boolean, timeoutMs?: number): Promise<DaemonEvent>;
  close(): Promise<void>;
}

function parseSseBuffer(raw: string): SseFrame[] {
  const frames: SseFrame[] = [];
  for (const block of raw.split("\n\n")) {
    if (!block.trim()) continue;
    let event = "message";
    const dataLines: string[] = [];
    for (const line of block.split("\n")) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
    }
    if (dataLines.length > 0) {
      try { frames.push({ event, data: JSON.parse(dataLines.join("\n")) as Record<string, unknown> }); } catch { /* ignore */ }
    }
  }
  return frames;
}

function createGate() {
  let enter!: () => void;
  let release!: () => void;
  const onEntered = new Promise<void>((r) => { enter = r; });
  const gate = new Promise<void>((r) => { release = r; });
  return { enter, onEntered, gate, release };
}

const notePatchCall = (noteId: string, baseRevision: number, content: string, id: string, afterBlockId?: string) =>
  fauxToolCall("note_patch_blocks", {
    noteId,
    baseRevision,
    operations: [{ op: "insert", ...(afterBlockId ? { afterBlockId } : {}), kind: "paragraph", content }],
  }, { id });

const mixedBatchCall = (p: {
  id: string; summary: string; filePath: string; prevContent: string; newContent: string;
  noteId: string; baseRevision: number; afterBlockId?: string; noteContent: string;
}) =>
  fauxToolCall("files_patch_batch", {
    summary: p.summary,
    files: [{ path: p.filePath, newContent: p.newContent, expectedPreState: { existed: true, sha256: sha256(p.prevContent) } }],
    notes: [{ noteId: p.noteId, baseRevision: p.baseRevision, operations: [{ op: "insert", ...(p.afterBlockId ? { afterBlockId: p.afterBlockId } : {}), kind: "paragraph", content: p.noteContent }] }],
  }, { id: p.id });

function assertNoteContents(note: NoteDto, revision: number, includes: readonly string[], excludes: readonly string[] = []) {
  assert.equal(note.revision, revision);
  for (const s of includes) assert.equal(note.blocks.some((b) => b.content.includes(s)), true, `note ${note.id} missing "${s}"`);
  for (const s of excludes) assert.equal(note.blocks.some((b) => b.content.includes(s)), false, `note ${note.id} unexpectedly contains "${s}"`);
}

function assertTurnsMatchRun(turnsBody: ConversationTurnsResponse, runView: DetachedRunStatusView) {
  assert.equal(turnsBody.runs?.length, 1);
  assert.equal(turnsBody.runs![0]!.runId, runView.runId);
  assert.deepEqual(turnsBody.runs![0]!.twoLineReceipt, runView.twoLineReceipt);
  assert.deepEqual(turnsBody.runs![0]!.touchedNotes, runView.touchedNotes);
  assert.deepEqual(turnsBody.runs![0]!.pyramidSummary, runView.pyramidSummary);
  assert.deepEqual(turnsBody.runs![0]!.notes, runView.notes);
}

function assertRunReceipt(
  view: DetachedRunStatusView,
  exp: {
    runStatus: DetachedPublicRunStatus;
    effectState: DetachedRunEffectState;
    suspendedFiberId?: string | null;
    replayForbidden?: boolean;
    batchStatus?: string;
    noteIds?: readonly string[];
    touchedNotes?: readonly S2TouchedNoteRef[];
    actionMatches?: readonly RegExp[];
    actionExcludes?: readonly RegExp[];
    remainingMatches?: readonly RegExp[];
    remainingExcludes?: readonly RegExp[];
    headlineEqualsAction?: boolean;
    artifactRefKeys?: readonly string[];
  },
) {
  assert.equal(view.runStatus, exp.runStatus);
  assert.equal(view.effectState, exp.effectState);
  if (exp.suspendedFiberId !== undefined) assert.equal(view.suspendedFiberId, exp.suspendedFiberId);
  if (exp.replayForbidden !== undefined) assert.equal(view.replayForbidden, exp.replayForbidden);
  if (exp.batchStatus !== undefined) assert.equal(view.batches[0]?.status, exp.batchStatus);
  if (exp.noteIds !== undefined) assert.deepEqual(view.notes.map((n) => n.noteId), [...exp.noteIds]);
  if (exp.touchedNotes !== undefined) assert.deepEqual(view.touchedNotes, [...exp.touchedNotes]);
  const receipt = TwoLineReceiptSchema.parse(view.twoLineReceipt);
  const summary = PyramidSummarySchema.parse(view.pyramidSummary);
  for (const rx of exp.actionMatches ?? []) assert.match(receipt.actionLine, rx);
  for (const rx of exp.actionExcludes ?? []) assert.doesNotMatch(receipt.actionLine, rx);
  for (const rx of exp.remainingMatches ?? []) assert.match(receipt.remainingLine, rx);
  for (const rx of exp.remainingExcludes ?? []) assert.doesNotMatch(receipt.remainingLine, rx);
  if (exp.headlineEqualsAction) assert.equal(summary.headline, receipt.actionLine);
  if (exp.artifactRefKeys !== undefined) {
    assert.deepEqual(summary.artifactRefs.map((r) => `${r.kind}:${r.id}`), [...exp.artifactRefKeys]);
  }
  return { receipt, summary };
}

function createHandoffJourneyHarness(t: test.TestContext, opts?: { readonly failDirFsync?: () => boolean }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "silan-run-handoff-"));
  const dataDir = path.join(root, "data");
  const mountDir = fs.realpathSync(fs.mkdtempSync(path.join(root, "mount-")));
  const faux = fauxProvider({
    api: "openai-responses",
    provider: "faux-run-handoff",
    models: [{ id: "faux-paid", name: "Faux Paid", cost: { input: 10, output: 20, cacheRead: 0, cacheWrite: 0 } }],
  });
  const models = createModels();
  models.setProvider(faux.provider);

  const open = () =>
    createDaemon({
      dataDir, port: 0, models, disableExternalHarnesses: true, watchS2Assets: false,
      enableDetachedRuns: true, authorizationMode: "explicit_default_b",
      defaultModel: { provider: faux.provider.id, modelId: "faux-paid" },
      ...(opts?.failDirFsync ? { kernelConfig: { faultHooks: { failDirFsyncWithEio: opts.failDirFsync } } } : {}),
      authenticator({ authorization }): DaemonAuthContext {
        if (authorization === "Bearer owner") return { ok: true, principal: "editor", isHuman: true };
        if (authorization === "Bearer other") return { ok: true, principal: "visitor", isHuman: true };
        return { ok: false };
      },
    });

  let daemon!: Awaited<ReturnType<typeof open>>;
  const openWatchers = new Set<WsWatcher>();
  t.after(async () => {
    for (const w of [...openWatchers]) await w.close();
    try { await daemon?.close(); } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  const start = async () => (daemon = await open());
  const restart = async () => {
    for (const w of [...openWatchers]) await w.close();
    await daemon.close();
    return (daemon = await open());
  };

  async function api(method: "GET" | "POST" | "PATCH" | "DELETE", route: string, body?: unknown, token = "owner") {
    const res = await fetch(daemon.url + route, {
      method,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    });
    return { status: res.status, ok: res.ok, json: (await res.json()) as Record<string, unknown> };
  }

  async function readSse(route: string, body: Record<string, unknown>, token = "owner") {
    const res = await fetch(daemon.url + route, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ ...body, stream: true }),
    });
    return { status: res.status, frames: parseSseBuffer(await res.text()) };
  }

  async function openTurnSse(body: Record<string, unknown>, signal?: AbortSignal, token = "owner") {
    const res = await fetch(daemon.url + "/api/runtime/turn", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ ...body, stream: true }),
      signal,
    });
    assert.equal(res.status, 200);
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    let buf = "";
    const frames: SseFrame[] = [];
    const waitForFrame = async (pred: (f: SseFrame) => boolean) => {
      while (true) {
        const found = frames.find(pred);
        if (found) return found;
        const chunk = await reader.read();
        if (chunk.done) break;
        buf += dec.decode(chunk.value, { stream: true });
        for (let sep = buf.indexOf("\n\n"); sep !== -1; sep = buf.indexOf("\n\n")) {
          frames.push(...parseSseBuffer(buf.slice(0, sep)));
          buf = buf.slice(sep + 2);
        }
      }
      return frames.find(pred) ?? null;
    };
    const meta = await waitForFrame((f) => f.event === "meta");
    assert.ok(meta && typeof meta.data.runId === "string", "SSE meta frame must include runId");
    return { meta: meta.data, runId: String(meta.data.runId), frames, cancel: () => reader.cancel() };
  }

  async function connectWs(afterCursor = daemon.store.getLatestCursor(), token = "owner"): Promise<WsWatcher> {
    return new Promise<WsWatcher>((resolve, reject) => {
      const ws = new WebSocket(`${daemon.wsUrl}?afterCursor=${afterCursor}`, { headers: { authorization: `Bearer ${token}` } });
      const events: DaemonEvent[] = [];
      const listeners = new Set<() => void>();
      let settled = false;
      const close = async () => {
        openWatchers.delete(handle);
        if (ws.readyState === WebSocket.CLOSED) return;
        await new Promise<void>((done) => { ws.once("close", () => done()); ws.close(); });
      };
      const waitForEvent = (pred: (ev: DaemonEvent) => boolean, timeoutMs = 5_000): Promise<DaemonEvent> => {
        const existing = events.find(pred);
        if (existing) return Promise.resolve(existing);
        return new Promise<DaemonEvent>((res, rej) => {
          const timer = setTimeout(() => {
            listeners.delete(check);
            rej(new Error(`Timed out after ${timeoutMs}ms waiting for WS event (seen: ${events.map((e) => e.type).join(", ")})`));
          }, timeoutMs);
          timer.unref?.();
          const check = () => {
            const match = events.find(pred);
            if (match) { clearTimeout(timer); listeners.delete(check); res(match); }
          };
          listeners.add(check);
        });
      };
      const handle: WsWatcher = { events, waitForEvent, close };
      ws.on("message", (raw) => {
        const msg = JSON.parse(raw.toString("utf8")) as { type: string; event?: DaemonEvent };
        if (msg.type === "event" && msg.event) { events.push(msg.event); for (const fn of [...listeners]) fn(); }
        else if (msg.type === "synced" && !settled) { settled = true; openWatchers.add(handle); resolve(handle); }
      });
      ws.on("error", (err) => { if (!settled) { settled = true; reject(err); } });
    });
  }

  const createSpace = async (id: string, name: string, mountedFolders?: string[]) =>
    assert.equal((await api("POST", "/api/spaces", { id, name, ...(mountedFolders ? { mountedFolders } : {}) })).status, 201);
  const createNote = async (spaceId: string, title: string, blockId: string, content: string): Promise<NoteDto> => {
    const res = await api("POST", `/api/spaces/${spaceId}/notes`, { title, blocks: [{ id: blockId, kind: "paragraph", content }] });
    assert.equal(res.status, 201);
    return res.json.note as NoteDto;
  };
  const readNote = async (spaceId: string, noteId: string): Promise<NoteDto> => {
    const res = await api("GET", `/api/spaces/${spaceId}/notes/${noteId}`);
    assert.equal(res.status, 200);
    return res.json.note as NoteDto;
  };
  const launchDetached = async (body: { spaceId: string; conversationId: string; prompt: string; clientRequestId: string }) => {
    const res = await api("POST", "/api/runtime/turn", { ...body, explicitWeight: "heavyweight", detachOnDisconnect: true, stream: false });
    assert.equal(res.status, 202);
    return String(res.json.runId);
  };
  const getRun = async (spaceId: string, runId: string) => {
    const res = await api("GET", `/api/spaces/${spaceId}/s2/runs/${runId}`);
    assert.equal(res.status, 200);
    return DetachedRunStatusViewSchema.parse(res.json);
  };
  const getTurns = async (spaceId: string, conversationId: string, query = "includeRunStatus=1&includeRecovery=1") => {
    const res = await api("GET", `/api/spaces/${spaceId}/turns?conversationId=${conversationId}&${query}`);
    assert.equal(res.status, 200);
    return ConversationTurnsResponseSchema.parse(res.json);
  };
  const getBootstrap = async (activeSpaceId: string) => {
    const res = await api("GET", `/api/workspace/bootstrap?activeSpaceId=${activeSpaceId}`);
    assert.equal(res.status, 200);
    return WorkspaceBootstrapResponseSchema.parse(res.json);
  };
  const stopRun = async (spaceId: string, runId: string, expectedStatus: 200 | 202) => {
    const res = await api("POST", `/api/spaces/${spaceId}/s2/runs/${runId}/stop`, {});
    assert.equal(res.status, expectedStatus);
    return S2RunStopResponseSchema.parse(res.json);
  };
  const waitForSettled = (ws: WsWatcher, runId: string, attemptId?: string) =>
    ws.waitForEvent((ev) => ev.type === "s2.run_settled" && ev.entityId === runId && (!attemptId || (ev.payload as { attemptId?: string }).attemptId === attemptId));
  const waitNoteRev = (ws: WsWatcher, noteId: string, rev: number) =>
    ws.waitForEvent((ev) => ev.type === "note.updated" && ev.entityId === noteId && (ev.payload as { revision?: number }).revision === rev);

  async function assertDedupNonCompleted(
    body: { spaceId: string; conversationId: string; prompt: string; clientRequestId: string },
    expectedRunId: string,
    expectedRunStatus: string,
  ) {
    const req = { ...body, explicitWeight: "heavyweight", detachOnDisconnect: true };
    const dupJson = await api("POST", "/api/runtime/turn", { ...req, stream: false });
    assert.equal(dupJson.status, 200);
    assert.equal(dupJson.json.deduplicated, true);
    assert.equal(dupJson.json.runId, expectedRunId);
    assert.equal(dupJson.json.runStatus, expectedRunStatus);
    assert.equal(dupJson.json.replayForbidden, true);
    const dupSse = await readSse("/api/runtime/turn", req);
    assert.equal(dupSse.status, 200);
    assert.equal(dupSse.frames.some((f) => f.event === "done"), false);
    assert.equal(dupSse.frames.some((f) => f.event === "error"), true);
  }

  return {
    root, dataDir, mountDir, faux, start, restart, api, readSse, openTurnSse, connectWs,
    createSpace, createNote, readNote, launchDetached, getRun, getTurns, getBootstrap, stopRun,
    waitForSettled, waitNoteRev, assertDedupNonCompleted,
    get daemon() { return daemon; },
  };
}

test("Journey 1: off-page SSE completion and explicit mid-run /stop with partial note both preserve deliverables and honest receipts across daemon restart", async (t) => {
  const h = createHandoffJourneyHarness(t);
  await h.start();

  await h.createSpace("winter", "冬季刊筹备");
  const noteDone = await h.createNote("winter", "封面核对稿", "blk_done_0", "封面初稿");
  const noteStop = await h.createNote("winter", "印厂联络清单", "blk_stop_0", "联络初稿");
  const ws = await h.connectWs();

  // Run A: SSE client disconnects mid-step-2; background finishes step 2 and commits turn.
  const doneGate = createGate();
  let doneModelCalls = 0;
  h.faux.setResponses([
    () => { doneModelCalls += 1; return fauxAssistantMessage([notePatchCall(noteDone.id, 1, "第一轮：哑光纸样已确认", "tc_done_1", "blk_done_0")], { stopReason: "toolUse" }); },
    async () => { doneModelCalls += 1; doneGate.enter(); await doneGate.gate; return fauxAssistantMessage([notePatchCall(noteDone.id, 2, "第二轮：周一打样排期已补齐", "tc_done_2")], { stopReason: "toolUse" }); },
    () => { doneModelCalls += 1; return fauxAssistantMessage([fauxText("封面核对稿两轮修订均已写入原笔记。")]); },
  ]);

  const sseAbort = new AbortController();
  const sse = await h.openTurnSse({
    spaceId: "winter", conversationId: "conv-winter-complete", prompt: "分两轮补齐封面核对稿",
    explicitWeight: "heavyweight", detachOnDisconnect: true, clientRequestId: "req_winter_complete_1",
  }, sseAbort.signal);
  const runDoneId = sse.runId;
  assert.equal(sse.meta.detached, true);
  assert.equal(sse.meta.deduplicated, false);

  await Promise.all([doneGate.onEntered, h.waitNoteRev(ws, noteDone.id, 2)]);
  sseAbort.abort();
  await sse.cancel().catch(() => {});
  assert.equal(sse.frames.some((f) => f.event === "done"), false);

  doneGate.release();
  assert.equal(((await h.waitForSettled(ws, runDoneId)).payload as { runStatus?: string }).runStatus, "completed");
  assert.equal(doneModelCalls, 3);

  // Run B: step 1 writes partial note, then explicit /stop halts step 2 before any further write.
  const stopGate = createGate();
  let stopStep3Calls = 0;
  const SECRET_STOP_PROMPT_MARKER = "绝密停手提示语_NEVER_LEAK_SIDEBAR";
  h.faux.setResponses([
    () => fauxAssistantMessage([notePatchCall(noteStop.id, 1, "已核对印厂 A 报价", "tc_stop_1", "blk_stop_0")], { stopReason: "toolUse" }),
    async () => { stopGate.enter(); await stopGate.gate; return fauxAssistantMessage([notePatchCall(noteStop.id, 2, "停手后不应写入的印厂 B 报价", "tc_stop_2")], { stopReason: "toolUse" }); },
    () => { stopStep3Calls += 1; return fauxAssistantMessage([fauxText("不应到达的第三步回复")]); },
  ]);

  const stopReqBody = {
    spaceId: "winter", conversationId: "conv-winter-stop",
    prompt: `请分两步整理印厂联络清单 ${SECRET_STOP_PROMPT_MARKER}`, clientRequestId: "req_winter_stop_1",
  };
  const runStopId = await h.launchDetached(stopReqBody);
  await Promise.all([stopGate.onEntered, h.waitNoteRev(ws, noteStop.id, 2)]);

  const stopReq = await h.stopRun("winter", runStopId, 202);
  assert.equal(stopReq.state, "stop_requested");
  assert.equal(stopReq.stopRequested, true);
  assert.equal(stopReq.abortReason, "user_stop");

  stopGate.release();
  const stopSettledPayload = (await h.waitForSettled(ws, runStopId)).payload as { runStatus?: string; stopReason?: string };
  assert.equal(stopSettledPayload.runStatus, "stopped");
  assert.equal(stopSettledPayload.stopReason, "user_stop");
  assert.equal(stopStep3Calls, 0);

  // Full Daemon Restart
  await h.restart();
  let postRestartModelCalls = 0;
  h.faux.setResponses([() => { postRestartModelCalls += 1; return fauxAssistantMessage([fauxText("重启后不应被重放调用")]); }]);

  // 1. Bootstrap & conversation discovery with zero prompt leak.
  const boot = await h.getBootstrap("winter");
  assert.equal(boot.health.detachedRunsEnabled, true);
  assert.equal(JSON.stringify(boot).includes(SECRET_STOP_PROMPT_MARKER), false);
  const doneThreads = boot.recentThreads.filter((x) => x.conversationId === "conv-winter-complete");
  const stopThreads = boot.recentThreads.filter((x) => x.conversationId === "conv-winter-stop");
  assert.equal(doneThreads.length, 1);
  assert.equal(doneThreads[0]!.turnCount, 1);
  assert.equal(stopThreads.length, 1, "stopped zero-turn conversation must remain discoverable after restart");
  assert.equal(stopThreads[0]!.turnCount, 0);
  assert.equal(stopThreads[0]!.lastSpeaker, null);
  assert.equal(stopThreads[0]!.preview, "已停止");

  const convList = (await h.api("GET", "/api/spaces/winter/conversations")).json.conversations as Array<{ conversationId: string }>;
  assert.equal(convList.filter((x) => x.conversationId === "conv-winter-complete").length, 1);
  assert.equal(convList.filter((x) => x.conversationId === "conv-winter-stop").length, 1);

  // 2. Post-restart readback for STOPPED run.
  assertNoteContents(await h.readNote("winter", noteStop.id), 2, ["已核对印厂 A 报价"], ["停手后不应写入"]);
  const stopRunView = await h.getRun("winter", runStopId);
  assert.equal(stopRunView.attemptStatus, "aborted");
  assert.equal(stopRunView.stopReason, "user_stop");
  assert.equal(stopRunView.hasCommittedTurn, false);
  assert.equal(stopRunView.replyText, null);
  assert.equal(stopRunView.turn, null);
  assert.deepEqual(
    stopRunView.notes.map((n) => ({ noteId: n.noteId, title: n.title, revision: n.revision })),
    [{ noteId: noteStop.id, title: "印厂联络清单", revision: 2 }],
  );
  const { receipt: stopReceipt, summary: stopSummary } = assertRunReceipt(stopRunView, {
    runStatus: "stopped", effectState: "confirmed", suspendedFiberId: null, replayForbidden: true,
    touchedNotes: [{ noteId: noteStop.id, title: "印厂联络清单", revision: 2, source: "note_patch_blocks" }],
    actionMatches: [/停止/, /印厂联络清单/], remainingMatches: [/未完成|中止/], headlineEqualsAction: true,
  });
  assert.equal(stopReceipt.pendingSuspension, null);
  assert.equal(stopSummary.pendingDecision, null);
  assert.equal(stopSummary.artifactRefs.some((r) => r.kind === "note" && r.id === noteStop.id && r.revision === 2), true);

  const stopTurnsBody = await h.getTurns("winter", "conv-winter-stop");
  assert.equal(stopTurnsBody.turns.length, 0, "stopped run must never fabricate a chat_turn");
  assertTurnsMatchRun(stopTurnsBody, stopRunView);
  await h.assertDedupNonCompleted(stopReqBody, runStopId, "stopped");

  const stopIdemAfterRestart = await h.stopRun("winter", runStopId, 200);
  assert.equal(stopIdemAfterRestart.state, "aborted");
  assert.equal(stopIdemAfterRestart.alreadyTerminal, true);
  assert.equal(stopIdemAfterRestart.abortReason, "user_stop");
  assert.equal(stopIdemAfterRestart.stopReason, "user_stop");

  // 3. Post-restart readback for COMPLETED run.
  assertNoteContents(await h.readNote("winter", noteDone.id), 3, ["第一轮：哑光纸样已确认", "第二轮：周一打样排期已补齐"]);
  const doneRunView = await h.getRun("winter", runDoneId);
  assert.equal(doneRunView.attemptStatus, "completed");
  assert.equal(doneRunView.stopReason, null);
  assert.equal(doneRunView.hasCommittedTurn, true);
  assert.equal(doneRunView.replyText, "封面核对稿两轮修订均已写入原笔记。");
  assert.equal(doneRunView.turn?.assistantReply, "封面核对稿两轮修订均已写入原笔记。");
  const { receipt: doneReceipt, summary: doneSummary } = assertRunReceipt(doneRunView, {
    runStatus: "completed", effectState: "confirmed", suspendedFiberId: null,
    touchedNotes: [{ noteId: noteDone.id, title: "封面核对稿", revision: 3, source: "note_patch_blocks" }],
    actionMatches: [/封面核对稿/], remainingMatches: [/无未完成步骤/],
  });
  assert.equal(doneReceipt.pendingSuspension, null);
  assert.equal(doneSummary.headline, doneRunView.replyText);
  assert.equal(doneSummary.pendingDecision, null);
  assert.equal(doneSummary.artifactRefs.some((r) => r.kind === "note" && r.id === noteDone.id && r.revision === 3), true);

  const doneTurnsBody = await h.getTurns("winter", "conv-winter-complete");
  assert.equal(doneTurnsBody.turns.length, 1);
  assert.equal(doneTurnsBody.turns[0]!.id, doneRunView.turnId);
  assert.equal(doneTurnsBody.turns[0]!.assistantReply, doneRunView.replyText);
  assert.equal(doneTurnsBody.turns[0]!.recovery, undefined);
  assert.deepEqual(doneTurnsBody.turns[0]!.touchedNotes, doneRunView.touchedNotes);
  assertTurnsMatchRun(doneTurnsBody, doneRunView);

  const dupDoneSse = await h.readSse("/api/runtime/turn", {
    spaceId: "winter", conversationId: "conv-winter-complete", prompt: "分两轮补齐封面核对稿",
    explicitWeight: "heavyweight", detachOnDisconnect: true, clientRequestId: "req_winter_complete_1",
  });
  assert.equal(dupDoneSse.status, 200);
  const doneFrame = dupDoneSse.frames.find((f) => f.event === "done");
  assert.ok(doneFrame, "deduplicated completed run SSE must emit real committed done frame");
  assert.equal(doneFrame.data.deduplicated, true);
  assert.equal(doneFrame.data.replyText, "封面核对稿两轮修订均已写入原笔记。");

  const doneStopAfterRestart = await h.stopRun("winter", runDoneId, 200);
  assert.equal(doneStopAfterRestart.state, "completed");
  assert.equal(doneStopAfterRestart.alreadyTerminal, true);
  assert.equal(postRestartModelCalls, 0, "post-restart readback and dedup must never replay model");
});

test("Journey 2: suspended mixed batch stays honest before approval across restart, and detached /resume preserves Phase-1 batch + Phase-2 partial note when stopped mid-continuation", async (t) => {
  const h = createHandoffJourneyHarness(t);
  await h.start();

  const coverPath = path.join(h.mountDir, "cover.md");
  fs.writeFileSync(coverPath, "cover-v0\n", "utf8");
  await h.createSpace("editorial", "编辑部冬季刊", [h.mountDir]);
  const noteBrief = await h.createNote("editorial", "冬季刊核对说明", "blk_brief_0", "周五打样初稿");
  const noteLog = await h.createNote("editorial", "打样复核记录", "blk_log_0", "待复核");

  const ws1 = await h.connectWs();
  h.faux.setResponses([
    () => fauxAssistantMessage([mixedBatchCall({
      id: "tc_ed_batch_1", summary: "同步封面文件与核对说明", filePath: coverPath, prevContent: "cover-v0\n",
      newContent: "cover-v1-monday\n", noteId: noteBrief.id, baseRevision: 1, afterBlockId: "blk_brief_0", noteContent: "已改为周一打样",
    })], { stopReason: "toolUse" }),
  ]);

  const runId = await h.launchDetached({
    spaceId: "editorial", conversationId: "conv-editorial-handoff",
    prompt: "更新封面文件并同步核对说明，完成后继续写打样复核记录", clientRequestId: "req_editorial_batch_1",
  });
  const [pausedEv, outboxEv] = await Promise.all([
    h.waitForSettled(ws1, runId),
    ws1.waitForEvent((ev) => ev.type === "outbox.batch_delivered" && (ev.payload as { conversationId?: string }).conversationId === "conv-editorial-handoff"),
  ]);
  const pausedPayload = pausedEv.payload as { runStatus?: string; effectState?: string; suspendedFiberId?: string; twoLineReceipt?: { actionLine?: string } };
  assert.equal(pausedPayload.runStatus, "suspended");
  assert.equal(pausedPayload.effectState, "staged");
  assert.doesNotMatch(pausedPayload.twoLineReceipt?.actionLine ?? "", /已保存/);
  assert.equal((outboxEv.payload as { disposition?: string }).disposition, "immediate_approval");
  const fiberId = String(pausedPayload.suspendedFiberId);
  assert.ok(fiberId && fiberId !== "undefined");

  assert.equal(fs.readFileSync(coverPath, "utf8"), "cover-v0\n");
  assert.equal((await h.readNote("editorial", noteBrief.id)).revision, 1);

  // Restart #1 while suspended
  await h.restart();
  const preTurns = await h.getTurns("editorial", "conv-editorial-handoff");
  assert.equal(preTurns.turns.length, 1);
  assert.ok(preTurns.turns[0]!.recovery, "live suspended batch must be discoverable after restart");
  assert.equal(preTurns.turns[0]!.recovery!.suspendedFiberId, fiberId);
  const batchId = preTurns.turns[0]!.recovery!.batchId;
  assert.equal(preTurns.turns[0]!.touchedNotes, undefined, "staged batch must not appear as committed touchedNotes");

  const preRunView = await h.getRun("editorial", runId);
  assert.equal(preRunView.batches.length, 1);
  assert.equal(preRunView.batches[0]!.batchId, batchId);
  assertRunReceipt(preRunView, {
    runStatus: "suspended", effectState: "staged", suspendedFiberId: fiberId, batchStatus: "staged",
    noteIds: [], touchedNotes: [], actionExcludes: [/已保存/], headlineEqualsAction: true, artifactRefKeys: [],
  });
  assert.equal(preRunView.twoLineReceipt?.pendingSuspension?.fiberId, fiberId);
  assert.equal(preRunView.pyramidSummary?.pendingDecision?.urgency, "immediate_approval");
  assertTurnsMatchRun(preTurns, preRunView);

  // Approve & continue off-page with approval note; stop mid-Phase-2 AFTER partial noteLog.
  const ws2 = await h.connectWs();
  let capturedPhase2Prompt = "";
  const contGate = createGate();
  let contStep3Calls = 0;
  h.faux.setResponses([
    (ctx) => { capturedPhase2Prompt = JSON.stringify(ctx.messages); return fauxAssistantMessage([notePatchCall(noteLog.id, 1, "续跑第一步：已登记周一打样核对项", "tc_ed_cont_1", "blk_log_0")], { stopReason: "toolUse" }); },
    async () => { contGate.enter(); await contGate.gate; return fauxAssistantMessage([notePatchCall(noteLog.id, 2, "停手后不应写入的第二步复核", "tc_ed_cont_2")], { stopReason: "toolUse" }); },
    () => { contStep3Calls += 1; return fauxAssistantMessage([fauxText("不应完成的续跑收尾")]); },
  ]);

  const resumeRes = await h.api("POST", `/api/spaces/editorial/s2/fibers/${fiberId}/resume`, {
    approved: true, continueRun: true, detachOnDisconnect: true, stream: false, reason: "优先核对周一打样",
  });
  assert.equal(resumeRes.status, 202);
  const parsedResume = S2ResumeResponseSchema.parse(resumeRes.json);
  assert.equal(parsedResume.status, "committed");
  assert.equal(parsedResume.continuationDetached, true);
  assert.equal(parsedResume.approvalNoteApplied, true);
  assert.equal(parsedResume.continuationRunId, runId);
  const att2Id = parsedResume.continuationAttemptId!;
  assert.ok(att2Id);

  assert.equal(fs.readFileSync(coverPath, "utf8"), "cover-v1-monday\n");
  assert.equal((await h.readNote("editorial", noteBrief.id)).revision, 2);

  await Promise.all([contGate.onEntered, h.waitNoteRev(ws2, noteLog.id, 2)]);
  assert.equal(capturedPhase2Prompt.includes("优先核对周一打样"), true, "approval note must reach detached continuation context");
  assert.equal((await h.stopRun("editorial", runId, 202)).abortReason, "user_stop");
  contGate.release();

  const [contSettledEv, fiberResumedEv] = await Promise.all([
    h.waitForSettled(ws2, runId, att2Id),
    ws2.waitForEvent((ev) => ev.type === "s2.fiber_resumed" && ev.entityId === fiberId),
  ]);
  assert.equal((contSettledEv.payload as { runStatus?: string }).runStatus, "stopped");
  assert.equal((fiberResumedEv.payload as { continuationCompleted?: boolean }).continuationCompleted, false);
  assert.equal((fiberResumedEv.payload as { runStatus?: string }).runStatus, "stopped");
  assert.equal((fiberResumedEv.payload as { stopReason?: string }).stopReason, "user_stop");
  assert.equal(contStep3Calls, 0);

  // Restart #2 after stopping mid-continuation
  await h.restart();
  assert.equal(fs.readFileSync(coverPath, "utf8"), "cover-v1-monday\n");
  assertNoteContents(await h.readNote("editorial", noteBrief.id), 2, ["已改为周一打样"]);
  assertNoteContents(await h.readNote("editorial", noteLog.id), 2, ["续跑第一步：已登记周一打样核对项"], ["停手后不应写入"]);

  const finalRunView = await h.getRun("editorial", runId);
  assert.equal(finalRunView.attemptCount, 2);
  assert.equal(finalRunView.attemptId, att2Id);
  assert.equal(finalRunView.attemptStatus, "aborted");
  assert.equal(finalRunView.stopReason, "user_stop");
  assert.equal(finalRunView.batches.length, 1);
  assert.equal(finalRunView.batches[0]!.batchId, batchId);
  assert.equal(finalRunView.batches[0]!.undoable, true);
  assert.equal(finalRunView.batches[0]!.filesCount, 1);
  assert.equal(finalRunView.batches[0]!.notesCount, 1);
  const { receipt: finalReceipt, summary: finalSummary } = assertRunReceipt(finalRunView, {
    runStatus: "stopped", effectState: "confirmed", suspendedFiberId: null, replayForbidden: true, batchStatus: "committed",
    noteIds: [noteBrief.id, noteLog.id],
    touchedNotes: [
      { noteId: noteBrief.id, title: "冬季刊核对说明", revision: 2, source: "batch_coedit" },
      { noteId: noteLog.id, title: "打样复核记录", revision: 2, source: "note_patch_blocks" },
    ],
    actionMatches: [/停止/, /1 份文件/, /冬季刊核对说明/, /打样复核记录/],
    remainingMatches: [/未完成|中止/], headlineEqualsAction: true,
  });
  assert.equal(finalReceipt.pendingSuspension, null);
  assert.equal(finalSummary.pendingDecision, null);
  assert.equal(finalSummary.artifactRefs.some((r) => r.kind === "note" && r.id === noteBrief.id && r.revision === 2), true);
  assert.equal(finalSummary.artifactRefs.some((r) => r.kind === "note" && r.id === noteLog.id && r.revision === 2), true);
  assert.equal(finalSummary.artifactRefs.some((r) => r.kind === "batch" && r.id === batchId), true);

  const postTurns = await h.getTurns("editorial", "conv-editorial-handoff");
  assert.equal(postTurns.turns.length, 1);
  assert.equal(postTurns.turns[0]!.recovery, undefined, "consumed fiber must never resurrect after restart");
  assert.deepEqual(postTurns.turns[0]!.touchedNotes, finalRunView.touchedNotes);
  assertTurnsMatchRun(postTurns, finalRunView);

  const replayFiberRes = await h.api("POST", `/api/spaces/editorial/s2/fibers/${fiberId}/resume`, {
    approved: true, continueRun: true, detachOnDisconnect: true,
  });
  assert.equal(replayFiberRes.status, 409);
  assert.equal(ApiConflictErrorSchema.parse(replayFiberRes.json).code, "already_settled");

  const stopAfterRestart2 = await h.stopRun("editorial", runId, 200);
  assert.equal(stopAfterRestart2.state, "aborted");
  assert.equal(stopAfterRestart2.alreadyTerminal, true);
  assert.equal(stopAfterRestart2.stopReason, "user_stop");
});

test("Journey 3: daemon restart mid-run preserves partial note with honest interrupted receipt, blocks replay, and allows user handoff edit plus new follow-up run", async (t) => {
  const h = createHandoffJourneyHarness(t);
  await h.start();

  await h.createSpace("study", "方案调研");
  const noteStudy = await h.createNote("study", "开源对比笔记", "blk_study_0", "调研提纲");
  const ws1 = await h.connectWs();
  const step2Gate = createGate();
  let interruptedStep3Calls = 0;
  const SECRET_SHUTDOWN_PROMPT = "绝密重启中断词_NEVER_LEAK_SIDEBAR";

  h.faux.setResponses([
    () => fauxAssistantMessage([notePatchCall(noteStudy.id, 1, "第一部分：许可边界已整理", "tc_study_1", "blk_study_0")], { stopReason: "toolUse" }),
    async (_ctx, opts) => {
      step2Gate.enter();
      await new Promise<void>((r) => (opts?.signal?.aborted ? r() : opts?.signal?.addEventListener("abort", () => r(), { once: true })));
      throw new Error("AbortError");
    },
    () => { interruptedStep3Calls += 1; return fauxAssistantMessage([fauxText("停机后不应到达第三步")]); },
  ]);

  const run1ReqBody = {
    spaceId: "study", conversationId: "conv-restart-handoff",
    prompt: `整理开源对比笔记 ${SECRET_SHUTDOWN_PROMPT}`, clientRequestId: "req_study_interrupted_1",
  };
  const run1Id = await h.launchDetached(run1ReqBody);
  await Promise.all([step2Gate.onEntered, h.waitNoteRev(ws1, noteStudy.id, 2)]);

  // Restart #1 while step 2 is in flight
  await h.restart();
  assert.equal(interruptedStep3Calls, 0);
  let dedupModelCalls = 0;
  h.faux.setResponses([() => { dedupModelCalls += 1; return fauxAssistantMessage([fauxText("中断请求绝不可自动重放")]); }]);

  const bootAfterInt = await h.getBootstrap("study");
  assert.equal(JSON.stringify(bootAfterInt).includes(SECRET_SHUTDOWN_PROMPT), false);
  const intThread = bootAfterInt.recentThreads.find((x) => x.conversationId === "conv-restart-handoff");
  assert.ok(intThread, "interrupted zero-turn conversation must be discoverable after restart");
  assert.equal(intThread.turnCount, 0);
  assert.equal(intThread.preview, "已中断");

  assertNoteContents(await h.readNote("study", noteStudy.id), 2, ["第一部分：许可边界已整理"]);
  const run1View = await h.getRun("study", run1Id);
  assert.equal(run1View.attemptStatus, "aborted");
  assert.equal(run1View.stopReason, "daemon_shutdown");
  assert.equal(run1View.hasCommittedTurn, false);
  assert.equal(run1View.replyText, null);
  assert.equal(run1View.costState, "unsettled");
  const { receipt: run1Receipt, summary: run1Summary } = assertRunReceipt(run1View, {
    runStatus: "interrupted", effectState: "confirmed", replayForbidden: true,
    touchedNotes: [{ noteId: noteStudy.id, title: "开源对比笔记", revision: 2, source: "note_patch_blocks" }],
    actionMatches: [/已中断/, /开源对比笔记/], remainingMatches: [/未完成/], headlineEqualsAction: true,
  });
  assert.equal(run1Receipt.pendingSuspension, null);
  assert.equal(run1Summary.artifactRefs.some((r) => r.kind === "note" && r.id === noteStudy.id && r.revision === 2), true);

  const turnsAfterInt = await h.getTurns("study", "conv-restart-handoff", "includeRunStatus=1");
  assert.equal(turnsAfterInt.turns.length, 0);
  assertTurnsMatchRun(turnsAfterInt, run1View);
  await h.assertDedupNonCompleted(run1ReqBody, run1Id, "interrupted");
  assert.equal(dedupModelCalls, 0);

  const parsedStopInt = await h.stopRun("study", run1Id, 200);
  assert.equal(parsedStopInt.state, "aborted");
  assert.equal(parsedStopInt.alreadyTerminal, true);
  assert.equal(parsedStopInt.abortReason, "shutdown");
  assert.equal(parsedStopInt.stopReason, "daemon_shutdown");

  // Human edits rev 2 -> 3, then launches follow-up run reading both prior work + human edit.
  const humanEditRes = await h.api("POST", `/api/spaces/study/notes/${noteStudy.id}/edits`, {
    baseRevision: 2, operations: [{ op: "insert", kind: "paragraph", content: "人工结论：优先保留零外部依赖边界" }],
  });
  assert.equal(humanEditRes.status, 200);
  assert.equal((humanEditRes.json.note as { revision: number }).revision, 3);

  const ws2 = await h.connectWs();
  let observedReadResult = "";
  h.faux.setResponses([
    () => fauxAssistantMessage([fauxToolCall("doc_read_window", { targetKind: "note", noteId: noteStudy.id, startLine: 1, maxLines: 50 }, { id: "tc_study_read" })], { stopReason: "toolUse" }),
    (ctx) => { observedReadResult = JSON.stringify(ctx.messages); return fauxAssistantMessage([notePatchCall(noteStudy.id, 3, "第二部分：已按人工结论补充退出成本对比", "tc_study_cont")], { stopReason: "toolUse" }); },
    () => fauxAssistantMessage([fauxText("已按你最新人工结论补齐第二部分，原有内容均保留。")]),
  ]);

  const run2Id = await h.launchDetached({
    spaceId: "study", conversationId: "conv-restart-handoff",
    prompt: "请重读我刚改过的开源对比笔记，再补齐第二部分", clientRequestId: "req_study_followup_2",
  });
  assert.equal(((await h.waitForSettled(ws2, run2Id)).payload as { runStatus?: string }).runStatus, "completed");
  assert.equal(observedReadResult.includes("第一部分：许可边界已整理"), true, "follow-up read must see preserved partial work");
  assert.equal(observedReadResult.includes("人工结论：优先保留零外部依赖边界"), true, "follow-up read must see human edit");

  // Restart #2
  await h.restart();
  assertNoteContents(await h.readNote("study", noteStudy.id), 4, [
    "第一部分：许可边界已整理", "人工结论：优先保留零外部依赖边界", "第二部分：已按人工结论补充退出成本对比",
  ]);
  const finalTurns = await h.getTurns("study", "conv-restart-handoff");
  assert.equal(finalTurns.turns.length, 1);
  assert.equal(finalTurns.turns[0]!.assistantReply, "已按你最新人工结论补齐第二部分，原有内容均保留。");
  assert.equal(finalTurns.turns[0]!.recovery, undefined);
  assert.deepEqual(finalTurns.turns[0]!.touchedNotes, [{ noteId: noteStudy.id, title: "开源对比笔记", revision: 4, source: "note_patch_blocks" }]);

  assert.equal(finalTurns.runs?.length, 2);
  const finalRun2 = finalTurns.runs!.find((r) => r.runId === run2Id)!;
  const finalRun1 = finalTurns.runs!.find((r) => r.runId === run1Id)!;
  assert.ok(finalRun2 && finalRun1);
  assert.equal(finalRun2.runStatus, "completed");
  assert.equal(finalRun2.hasCommittedTurn, true);
  assert.equal(finalRun2.turnId, finalTurns.turns[0]!.id);
  assert.deepEqual(finalRun2.touchedNotes, finalTurns.turns[0]!.touchedNotes);
  assert.equal(finalRun2.pyramidSummary?.headline, finalRun2.replyText);

  assert.equal(finalRun1.runStatus, "interrupted");
  assert.equal(finalRun1.stopReason, "daemon_shutdown");
  assert.equal(finalRun1.replayForbidden, true);
  assert.equal(finalRun1.hasCommittedTurn, false);
  assert.match(finalRun1.twoLineReceipt!.actionLine, /已中断/);
  assert.match(finalRun1.twoLineReceipt!.remainingLine, /未完成/);

  const handoffThreads = (await h.getBootstrap("study")).recentThreads.filter((x) => x.conversationId === "conv-restart-handoff");
  assert.equal(handoffThreads.length, 1, "persisted thread and prior interrupted run must deduplicate to one sidebar thread");
  assert.equal(handoffThreads[0]!.turnCount, 1);
});

test("Journey 4: mixed-batch rejection, rollback, partial failure (compensation_incomplete & OutcomeUnknown), and positive commit stay honest and preserve prior committed actions", async (t) => {
  let failDirFsync = false;
  const h = createHandoffJourneyHarness(t, { failDirFsync: () => failDirFsync });
  await h.start();

  await h.createSpace("desk", "校准工作台", [h.mountDir]);
  const ws = await h.connectWs();

  const stageMixedRun = async (p: {
    convId: string; reqId: string; summary: string; fileName: string;
    targetNoteTitle: string; priorNoteTitle?: string;
  }) => {
    const filePath = path.join(h.mountDir, p.fileName);
    fs.writeFileSync(filePath, "file-v0\n", "utf8");
    const targetNote = await h.createNote("desk", p.targetNoteTitle, `blk_t_${p.reqId}`, "目标初稿");
    const priorNote = p.priorNoteTitle ? await h.createNote("desk", p.priorNoteTitle, `blk_p_${p.reqId}`, "先落盘初稿") : null;
    h.faux.setResponses([() => fauxAssistantMessage([
      ...(priorNote ? [notePatchCall(priorNote.id, 1, "先期已落盘内容", `tc_p_${p.reqId}`, `blk_p_${p.reqId}`)] : []),
      mixedBatchCall({
        id: `tc_b_${p.reqId}`, summary: p.summary, filePath, prevContent: "file-v0\n", newContent: "file-v1\n",
        noteId: targetNote.id, baseRevision: 1, afterBlockId: `blk_t_${p.reqId}`, noteContent: "批次待确认内容",
      }),
    ], { stopReason: "toolUse" })]);
    const runId = await h.launchDetached({ spaceId: "desk", conversationId: p.convId, prompt: `执行 ${p.summary}`, clientRequestId: p.reqId });
    const payload = (await h.waitForSettled(ws, runId)).payload as { runStatus?: string; suspendedFiberId?: string };
    assert.equal(payload.runStatus, "suspended");
    const fiberId = String(payload.suspendedFiberId);
    assert.ok(fiberId && fiberId !== "undefined");
    return { runId, fiberId, filePath, targetNote, priorNote };
  };

  const resume = async (fiberId: string, body: Record<string, unknown>) => {
    const res = await h.api("POST", `/api/spaces/desk/s2/fibers/${fiberId}/resume`, body);
    assert.equal(res.status, 200, `expected 200 on resume, got ${res.status}: ${JSON.stringify(res.json)}`);
    return S2ResumeResponseSchema.parse(res.json);
  };

  const withOnNoteUpdated = async <T>(noteId: string, onUpdated: () => void, fn: () => Promise<T>): Promise<T> => {
    let fired = false;
    const origEmit = h.daemon.store.emitEvent.bind(h.daemon.store);
    h.daemon.store.emitEvent = ((input: Parameters<typeof origEmit>[0]) => {
      const ev = origEmit(input);
      if (!fired && ev.type === "note.updated" && ev.entityId === noteId) {
        fired = true;
        onUpdated();
      }
      return ev;
    }) as typeof origEmit;
    try {
      const out = await fn();
      assert.equal(fired, true, `expected note.updated hook to fire for ${noteId}`);
      return out;
    } finally {
      h.daemon.store.emitEvent = origEmit;
    }
  };

  // 4A: Pure mixed batch rejected (no prior actions) -> effectState="none", zero false saved claims.
  const rejPure = await stageMixedRun({ convId: "conv-j4-rej-pure", reqId: "req_j4_rej_pure", summary: "拟改纯混合批次", fileName: "rej-pure.md", targetNoteTitle: "未批准目标笔记" });
  assertRunReceipt(await h.getRun("desk", rejPure.runId), {
    runStatus: "suspended", effectState: "staged", noteIds: [], touchedNotes: [], actionExcludes: [/已保存/],
  });
  const parsedRejPure = await resume(rejPure.fiberId, { approved: false, continueRun: true, detachOnDisconnect: true, reason: "暂不修改" });
  assert.equal(parsedRejPure.status, "rejected");
  assert.equal(parsedRejPure.continuationCompleted, false);
  assert.equal(parsedRejPure.continuationDetached, false);
  assert.deepEqual(parsedRejPure.touchedNotes, []);
  assert.match(parsedRejPure.twoLineReceipt!.actionLine, /未执行/);
  assert.doesNotMatch(parsedRejPure.twoLineReceipt!.actionLine, /已保存|已落盘|未批准目标笔记/);

  // 4B: Prior committed note + staged mixed batch -> rejected preserves prior note ONLY.
  const rejPrior = await stageMixedRun({ convId: "conv-j4-rej-prior", reqId: "req_j4_rej_prior", summary: "拟改带前置动作批次", fileName: "rej-prior.md", targetNoteTitle: "被拒批次笔记", priorNoteTitle: "先期保留笔记" });
  const priorRefRej: S2TouchedNoteRef = { noteId: rejPrior.priorNote!.id, title: "先期保留笔记", revision: 2, source: "note_patch_blocks" };
  assertRunReceipt(await h.getRun("desk", rejPrior.runId), {
    runStatus: "suspended", effectState: "confirmed", noteIds: [priorRefRej.noteId], touchedNotes: [priorRefRej],
    actionMatches: [/先期保留笔记/], actionExcludes: [/被拒批次笔记/], artifactRefKeys: [`note:${priorRefRej.noteId}`],
  });
  const parsedRejPrior = await resume(rejPrior.fiberId, { approved: false, continueRun: false, reason: "保留前一步，放弃这一批" });
  assert.equal(parsedRejPrior.status, "rejected");
  assert.deepEqual(parsedRejPrior.touchedNotes, []);
  assert.match(parsedRejPrior.twoLineReceipt!.actionLine, /未执行/);
  assert.doesNotMatch(parsedRejPrior.twoLineReceipt!.actionLine, /被拒批次笔记/);

  // 4C: Rolled-back mixed batch (pure AND with prior committed note).
  const rbPure = await stageMixedRun({ convId: "conv-j4-rb-pure", reqId: "req_j4_rb_pure", summary: "触发纯回滚批次", fileName: "rb-pure.md", targetNoteTitle: "回滚目标笔记" });
  const parsedRbPure = await withOnNoteUpdated(
    rbPure.targetNote.id,
    () => fs.writeFileSync(rbPure.filePath, "external-conflict-v1\n", "utf8"),
    () => resume(rbPure.fiberId, { approved: true, continueRun: true, detachOnDisconnect: true }),
  );
  assert.equal(parsedRbPure.status, "rolled_back");
  assert.equal(parsedRbPure.continuationCompleted, false);
  assert.deepEqual(parsedRbPure.touchedNotes, []);
  assert.match(parsedRbPure.twoLineReceipt!.actionLine, /已回滚/);
  assert.doesNotMatch(parsedRbPure.twoLineReceipt!.actionLine, /已保存|已落盘|回滚目标笔记/);

  const rbPrior = await stageMixedRun({ convId: "conv-j4-rb-prior", reqId: "req_j4_rb_prior", summary: "带前置动作回滚批次", fileName: "rb-prior.md", targetNoteTitle: "被回滚批次笔记", priorNoteTitle: "回滚前已保存笔记" });
  const parsedRbPrior = await withOnNoteUpdated(
    rbPrior.targetNote.id,
    () => fs.writeFileSync(rbPrior.filePath, "external-conflict-v2\n", "utf8"),
    () => resume(rbPrior.fiberId, { approved: true, continueRun: true, detachOnDisconnect: true }),
  );
  assert.equal(parsedRbPrior.status, "rolled_back");
  assert.deepEqual(parsedRbPrior.touchedNotes, []);
  assert.match(parsedRbPrior.twoLineReceipt!.actionLine, /已回滚/);
  assert.doesNotMatch(parsedRbPrior.twoLineReceipt!.actionLine, /被回滚批次笔记/);

  // 4D-1: Partial failure (`compensation_incomplete` rollback conflict, zero OutcomeUnknown) with prior committed note.
  const compRun = await stageMixedRun({ convId: "conv-j4-comp-inc", reqId: "req_j4_comp_inc", summary: "触发部分回滚冲突", fileName: "comp-inc.md", targetNoteTitle: "冲突回滚批次笔记", priorNoteTitle: "冲突前已保存笔记" });
  const parsedComp = await withOnNoteUpdated(
    compRun.targetNote.id,
    () => {
      fs.writeFileSync(compRun.filePath, "external-conflict-v3\n", "utf8");
      h.daemon.noteStore.applyEdits(compRun.targetNote.id, {
        baseRevision: 2, author: "user", actorId: "human:editor", spaceId: "desk",
        operations: [{ op: "insert", kind: "paragraph", content: "并发人工编辑阻断回滚" }],
      });
    },
    () => resume(compRun.fiberId, { approved: true, continueRun: true, detachOnDisconnect: true }),
  );
  assert.equal(parsedComp.status, "compensation_incomplete");
  assert.equal(parsedComp.continuationCompleted, false);
  assert.deepEqual(parsedComp.manifest?.ambiguousEffectIds, []);
  assert.deepEqual(parsedComp.touchedNotes, []);
  assert.match(parsedComp.twoLineReceipt!.actionLine, /部分回滚未完成/);
  assert.doesNotMatch(parsedComp.twoLineReceipt!.actionLine, /冲突回滚批次笔记/);

  // 4D-2: Partial failure (`OutcomeUnknown` via kernel fault hook) with prior committed note.
  const unkRun = await stageMixedRun({ convId: "conv-j4-outcome-unk", reqId: "req_j4_outcome_unk", summary: "触发落盘结果未知", fileName: "outcome-unk.md", targetNoteTitle: "未知状态批次笔记", priorNoteTitle: "未知前已保存笔记" });
  failDirFsync = true;
  let parsedUnk: ReturnType<typeof S2ResumeResponseSchema.parse>;
  try { parsedUnk = await resume(unkRun.fiberId, { approved: true, continueRun: true, detachOnDisconnect: true }); }
  finally { failDirFsync = false; }
  assert.equal(parsedUnk.status, "compensation_incomplete");
  assert.ok((parsedUnk.manifest?.ambiguousEffectIds.length ?? 0) > 0);
  assert.deepEqual(parsedUnk.touchedNotes, []);
  assert.match(parsedUnk.twoLineReceipt!.actionLine, /结果未知/);
  assert.doesNotMatch(parsedUnk.twoLineReceipt!.actionLine, /未知状态批次笔记/);

  const priorRefUnk: S2TouchedNoteRef = { noteId: unkRun.priorNote!.id, title: "未知前已保存笔记", revision: 2, source: "note_patch_blocks" };
  const unkViewPreRestart = await h.getRun("desk", unkRun.runId);
  assert.ok(unkViewPreRestart.unknownEffectIds.length > 0);
  assertRunReceipt(unkViewPreRestart, {
    runStatus: "failed_dirty", effectState: "outcome_unknown", replayForbidden: true,
    noteIds: [priorRefUnk.noteId], touchedNotes: [priorRefUnk],
    actionMatches: [/结果未知/, /未知前已保存笔记/], actionExcludes: [/未知状态批次笔记/], headlineEqualsAction: true,
  });

  // 4E: Positive control (`approved: true, continueRun: false` on mixed batch).
  const posRun = await stageMixedRun({ convId: "conv-j4-pos-commit", reqId: "req_j4_pos_commit", summary: "正对照混合批改落盘", fileName: "pos-commit.md", targetNoteTitle: "正对照落盘笔记" });
  const parsedPos = await resume(posRun.fiberId, { approved: true, continueRun: false });
  const posRef: S2TouchedNoteRef = { noteId: posRun.targetNote.id, title: "正对照落盘笔记", revision: 2, source: "batch_coedit" };
  assert.equal(parsedPos.status, "committed");
  assert.deepEqual(parsedPos.touchedNotes, [posRef]);
  assert.match(parsedPos.twoLineReceipt!.actionLine, /1 份文件/);
  assert.match(parsedPos.twoLineReceipt!.actionLine, /正对照落盘笔记/);
  assert.match(parsedPos.twoLineReceipt!.remainingLine, /仅提交本次确认内容/);

  // 4F: Same-note prior direct patch + rejected subsequent mixed batch on that SAME note preserves rev 2.
  const sameFilePath = path.join(h.mountDir, "same-note.md");
  fs.writeFileSync(sameFilePath, "same-v0\n", "utf8");
  const sameNote = await h.createNote("desk", "同笔记保留对照", "blk_same_0", "同笔记初稿");
  h.faux.setResponses([
    () => fauxAssistantMessage([
      notePatchCall(sameNote.id, 1, "第一步已直写", "tc_same_p", "blk_same_0"),
      mixedBatchCall({ id: "tc_same_b", summary: "拟对同笔记做二次批改", filePath: sameFilePath, prevContent: "same-v0\n", newContent: "same-v1\n", noteId: sameNote.id, baseRevision: 2, afterBlockId: "blk_same_0", noteContent: "第二步待批被拒内容" }),
    ], { stopReason: "toolUse" }),
  ]);
  const sameRunId = await h.launchDetached({ spaceId: "desk", conversationId: "conv-j4-same-note", prompt: "先改同笔记再拟批改", clientRequestId: "req_j4_same_note" });
  const sameFiberId = String(((await h.waitForSettled(ws, sameRunId)).payload as { suspendedFiberId?: string }).suspendedFiberId);
  assert.equal((await resume(sameFiberId, { approved: false, continueRun: false })).status, "rejected");

  // Full Daemon Restart: verify ALL runs stay honest and consistent across restart.
  await h.restart();

  assert.equal(fs.readFileSync(rejPure.filePath, "utf8"), "file-v0\n");
  assertNoteContents(await h.readNote("desk", rejPure.targetNote.id), 1, ["目标初稿"], ["批次待确认内容"]);
  const rejPureView = await h.getRun("desk", rejPure.runId);
  assertRunReceipt(rejPureView, {
    runStatus: "completed", effectState: "none", suspendedFiberId: null, batchStatus: "rejected",
    noteIds: [], touchedNotes: [], actionMatches: [/未执行/], actionExcludes: [/已保存|已落盘|已完成|未批准目标笔记/],
    remainingExcludes: [/无未完成步骤/], headlineEqualsAction: true, artifactRefKeys: [],
  });
  const rejPureTurns = await h.getTurns("desk", "conv-j4-rej-pure");
  assert.equal(rejPureTurns.turns[0]!.recovery, undefined);
  assert.equal(rejPureTurns.turns[0]!.touchedNotes, undefined);
  assertTurnsMatchRun(rejPureTurns, rejPureView);

  assert.equal(fs.readFileSync(rejPrior.filePath, "utf8"), "file-v0\n");
  assertNoteContents(await h.readNote("desk", rejPrior.priorNote!.id), 2, ["先期已落盘内容"]);
  assertNoteContents(await h.readNote("desk", rejPrior.targetNote.id), 1, ["目标初稿"], ["批次待确认内容"]);
  assertRunReceipt(await h.getRun("desk", rejPrior.runId), {
    runStatus: "completed", effectState: "confirmed", batchStatus: "rejected",
    noteIds: [priorRefRej.noteId], touchedNotes: [priorRefRej],
    actionMatches: [/先期保留笔记/, /未执行/], actionExcludes: [/被拒批次笔记/],
    headlineEqualsAction: true, artifactRefKeys: [`note:${priorRefRej.noteId}`],
  });

  assertNoteContents(await h.readNote("desk", rbPure.targetNote.id), 3, ["目标初稿"], ["批次待确认内容"]);
  assertRunReceipt(await h.getRun("desk", rbPure.runId), {
    runStatus: "completed", effectState: "rolled_back", batchStatus: "rolled_back",
    noteIds: [], touchedNotes: [], actionMatches: [/已回滚/], actionExcludes: [/已保存|已落盘|回滚目标笔记/],
    headlineEqualsAction: true, artifactRefKeys: [],
  });

  const priorRefRb: S2TouchedNoteRef = { noteId: rbPrior.priorNote!.id, title: "回滚前已保存笔记", revision: 2, source: "note_patch_blocks" };
  assertRunReceipt(await h.getRun("desk", rbPrior.runId), {
    runStatus: "completed", effectState: "confirmed", batchStatus: "rolled_back",
    noteIds: [priorRefRb.noteId], touchedNotes: [priorRefRb],
    actionMatches: [/回滚前已保存笔记/, /已回滚/], actionExcludes: [/被回滚批次笔记/], headlineEqualsAction: true,
  });

  const priorRefComp: S2TouchedNoteRef = { noteId: compRun.priorNote!.id, title: "冲突前已保存笔记", revision: 2, source: "note_patch_blocks" };
  assertRunReceipt(await h.getRun("desk", compRun.runId), {
    runStatus: "failed_dirty", effectState: "compensation_incomplete", replayForbidden: true, batchStatus: "compensation_incomplete",
    noteIds: [priorRefComp.noteId], touchedNotes: [priorRefComp],
    actionMatches: [/部分回滚未完成/, /冲突前已保存笔记/], actionExcludes: [/冲突回滚批次笔记/],
    headlineEqualsAction: true, artifactRefKeys: [`note:${priorRefComp.noteId}`],
  });

  // After quiescent startup recovery reconciles the OutcomeUnknown batch to rolled_back, prior note stays intact.
  const unkViewAfterRestart = await h.getRun("desk", unkRun.runId);
  assert.deepEqual(unkViewAfterRestart.unknownEffectIds, []);
  assertRunReceipt(unkViewAfterRestart, {
    runStatus: "completed", effectState: "confirmed", batchStatus: "rolled_back",
    noteIds: [priorRefUnk.noteId], touchedNotes: [priorRefUnk],
    actionMatches: [/未知前已保存笔记/, /已回滚/], actionExcludes: [/未知状态批次笔记/], headlineEqualsAction: true,
  });

  assert.equal(fs.readFileSync(posRun.filePath, "utf8"), "file-v1\n");
  assertNoteContents(await h.readNote("desk", posRun.targetNote.id), 2, ["批次待确认内容"]);
  const posView = await h.getRun("desk", posRun.runId);
  assert.equal(posView.batches[0]!.undoable, true);
  assertRunReceipt(posView, {
    runStatus: "completed", effectState: "confirmed", suspendedFiberId: null, batchStatus: "committed",
    noteIds: [posRef.noteId], touchedNotes: [posRef],
    actionMatches: [/已落盘/, /1 份文件/, /正对照落盘笔记/], remainingMatches: [/仅提交本次确认内容/],
    headlineEqualsAction: true, artifactRefKeys: [`note:${posRef.noteId}`, `batch:${posView.batches[0]!.batchId}`],
  });
  const posTurns = await h.getTurns("desk", "conv-j4-pos-commit");
  assert.equal(posTurns.turns[0]!.recovery, undefined);
  assert.deepEqual(posTurns.turns[0]!.touchedNotes, posView.touchedNotes);
  assertTurnsMatchRun(posTurns, posView);

  assert.equal(fs.readFileSync(sameFilePath, "utf8"), "same-v0\n");
  assertNoteContents(await h.readNote("desk", sameNote.id), 2, ["第一步已直写"], ["第二步待批被拒内容"]);
  assertRunReceipt(await h.getRun("desk", sameRunId), {
    runStatus: "completed", effectState: "confirmed", batchStatus: "rejected",
    noteIds: [sameNote.id],
    touchedNotes: [{ noteId: sameNote.id, title: "同笔记保留对照", revision: 2, source: "note_patch_blocks" }],
    actionMatches: [/同笔记保留对照/, /未执行/], headlineEqualsAction: true, artifactRefKeys: [`note:${sameNote.id}`],
  });
});
