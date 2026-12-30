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
  type AssistantMessage,
  type Context,
} from "@earendil-works/pi-ai";
import {
  buildActiveWorkGoalWithDelivered,
  composeTurnUserPromptWithDelivered,
  DEFAULT_S2_PROMPT_FRAGMENTS,
  DEFAULT_S2_SOFT_HARNESS_POLICY,
  runS2ExecutionLoop,
  S2MessageQueue,
  S2_CHECKPOINT_MARKER,
  type PostTurnMemoryJudge,
  type PostTurnMemoryJudgment,
  type S2ToolBackend,
} from "../packages/cognition/src/index.ts";
import { Microkernel } from "../packages/kernel/src/index.ts";
import { createDaemon, type DaemonOptions } from "../apps/daemon/src/index.ts";
import { getPostTurnDistillDiagnostics } from "../apps/daemon/src/services/memory-wiki.ts";

type SseFrame = { event: string; data: Record<string, unknown> };
type FauxResponse = (ctx: Context) => AssistantMessage | Promise<AssistantMessage>;

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function parseSseFrames(raw: string): SseFrame[] {
  const frames: SseFrame[] = [];
  for (const chunk of raw.split("\n\n")) {
    let event = "";
    let dataStr = "";
    for (const line of chunk.split("\n").filter(Boolean)) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) dataStr += line.slice(5).trim();
    }
    if (!event || !dataStr) continue;
    try {
      frames.push({ event, data: JSON.parse(dataStr) as Record<string, unknown> });
    } catch {
      frames.push({ event, data: { raw: dataStr } });
    }
  }
  return frames;
}

async function openSseRun(res: Response): Promise<{ runId: string; readRest: () => Promise<SseFrame[]> }> {
  assert.equal(res.status, 200);
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let buf = "";
  let runId = "";
  const allFrames: SseFrame[] = [];
  const flush = () => {
    let idx: number;
    while ((idx = buf.indexOf("\n\n")) !== -1) {
      const chunk = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      for (const f of parseSseFrames(`${chunk}\n\n`)) {
        allFrames.push(f);
        if (f.event === "meta" && typeof f.data.runId === "string") runId = f.data.runId;
      }
    }
  };
  while (!runId) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    flush();
  }
  assert.ok(runId, "SSE meta frame must include runId");
  return {
    runId,
    async readRest() {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        flush();
      }
      if (buf.trim()) flush();
      return allFrames;
    },
  };
}

async function waitUntil(predicate: () => boolean, label: string, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (let spins = 0; !predicate(); spins++) {
    if (Date.now() >= deadline) throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label}`);
    if (spins < 64) await new Promise<void>((r) => setImmediate(r));
    else await new Promise<void>((r) => setTimeout(r, 5).unref?.());
  }
}

async function createDaemonFixture(
  t: test.TestContext,
  opts: {
    prefix: string;
    providerId: string;
    authToken?: string;
    authenticator?: DaemonOptions["authenticator"];
    postTurnMemoryJudge?: PostTurnMemoryJudge;
  },
) {
  const dataDir = makeTempDir(opts.prefix);
  const faux = fauxProvider({ api: "openai-responses", provider: opts.providerId });
  const models = createModels();
  models.setProvider(faux.provider);
  const defaultToken = opts.authToken ?? "steer-test-token-1234";
  const daemon = await createDaemon({
    dataDir,
    port: 0,
    models,
    defaultModel: { provider: faux.provider.id, modelId: faux.models[0]!.id },
    disableExternalHarnesses: true,
    watchS2Assets: false,
    ...(opts.authenticator ? { authenticator: opts.authenticator } : { authToken: defaultToken }),
    ...(opts.postTurnMemoryJudge ? { postTurnMemoryJudge: opts.postTurnMemoryJudge } : {}),
  });
  t.after(async () => {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  async function api(
    method: string,
    urlPath: string,
    body?: unknown,
    token = defaultToken,
  ): Promise<{ status: number; json: Record<string, unknown> }> {
    const res = await fetch(`${daemon.url}${urlPath}`, {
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
    return { status: res.status, json };
  }

  /** Starts an SSE turn, pauses at `gateStepIndex`, invokes `onInFlight(runId)`, releases, and returns all SSE frames. */
  async function runGatedSseTurn(params: {
    route?: string;
    token?: string;
    body: Record<string, unknown>;
    gateStepIndex?: number;
    responses: readonly FauxResponse[];
    onInFlight: (runId: string) => Promise<void>;
  }): Promise<{ runId: string; frames: SseFrame[]; contexts: Context[] }> {
    let notifyEntered!: () => void;
    let releaseGate!: () => void;
    const entered = new Promise<void>((r) => { notifyEntered = r; });
    const gate = new Promise<void>((r) => { releaseGate = r; });
    const gateIdx = params.gateStepIndex ?? 0;
    const contexts: Context[] = [];
    faux.setResponses(
      params.responses.map((fn, idx) => async (ctx) => {
        contexts.push(ctx);
        if (idx === gateIdx) {
          notifyEntered();
          await gate;
        }
        return await fn(ctx);
      }),
    );
    const res = await fetch(`${daemon.url}${params.route ?? "/api/runtime/turn"}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${params.token ?? defaultToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ ...params.body, stream: true }),
    });
    const sse = await openSseRun(res);
    await entered;
    try {
      await params.onInFlight(sse.runId);
    } finally {
      releaseGate();
    }
    const frames = await sse.readRest();
    return { runId: sse.runId, frames, contexts };
  }

  async function runJsonTurn(
    body: Record<string, unknown>,
    responses: readonly FauxResponse[],
    token = defaultToken,
  ): Promise<{ status: number; json: Record<string, unknown>; contexts: Context[] }> {
    const contexts: Context[] = [];
    faux.setResponses(
      responses.map((fn) => async (ctx) => {
        contexts.push(ctx);
        return await fn(ctx);
      }),
    );
    const res = await api("POST", "/api/runtime/turn", body, token);
    return { ...res, contexts };
  }

  return { daemon, faux, api, runGatedSseTurn, runJsonTurn };
}

test("Default daemon + SSE (no tools, long >1200-char prompt): delivered /steer survives next turn, prevents stale L1 memory, and keeps bounded activeWork.currentGoal off the outdated decision", async (t) => {
  const fx = await createDaemonFixture(t, { prefix: "silan-steer-default-long-", providerId: "faux-steer-long" });
  const spRes = await fx.api("POST", "/api/spaces", { name: "冬季刊印务" });
  assert.equal(spRes.status, 201);
  const spaceId = String((spRes.json.space as { id: string }).id);
  const convId = "conv_steer_notool_long_1";

  const longHead = "冬季刊封面一般用亮光纸，帮我整理一份印刷说明。";
  const longTailMarker = "补充工艺附录尾标_END_991";
  const initialPrompt = `${longHead}${"章节版式出血与装订工艺参数核对说明。".repeat(72)}${longTailMarker}`;
  assert.ok(initialPrompt.length > 1_200, "Initial prompt must exceed activeWorkStore.currentGoal 1000-char ceiling");
  const steerCorrection = "等等，刚才说反了，封面其实不用亮光纸，改用哑光纸。";

  const diagBefore = getPostTurnDistillDiagnostics();
  const turn1 = await fx.runGatedSseTurn({
    body: { spaceId, conversationId: convId, prompt: initialPrompt },
    responses: [
      () => fauxAssistantMessage([fauxText("初稿：暂按亮光纸整理印刷说明。")]),
      () => fauxAssistantMessage([fauxText("已按更正改为哑光纸整理封面印刷说明。")]),
    ],
    onInFlight: async (runId) => {
      const steerRes = await fx.api("POST", `/api/spaces/${spaceId}/s2/runs/${runId}/steer`, { message: steerCorrection });
      assert.equal(steerRes.status, 202);
      assert.equal(steerRes.json.queued, true);
    },
  });

  const doneFrame = turn1.frames.find((f) => f.event === "done");
  assert.ok(doneFrame, "Turn 1 SSE must emit done");
  const trace1 = doneFrame!.data.s2Trace as { stepsExecuted: number; steeringDeliveredCount: number };
  assert.equal(trace1.stepsExecuted, 0, "Turn 1 must be tool-less");
  assert.equal(trace1.steeringDeliveredCount, 1);

  await waitUntil(
    () => getPostTurnDistillDiagnostics().skippedUnjudgedMidTurnIntervention > diagBefore.skippedUnjudgedMidTurnIntervention,
    "unjudged mid-turn intervention distill skip",
  );

  // 1. Old preference MUST NOT enter L1/L2 memory on the default daemon
  const memEntries = ((await fx.api("GET", `/api/memory?spaceId=${encodeURIComponent(spaceId)}`)).json.entries as Array<{ content: string }>) ?? [];
  assert.equal(memEntries.some((m) => m.content.includes("亮光纸")), false, "Stale old preference must not auto-persist");

  // 2. chat_turns preserves FULL original long prompt (head + tail) AND delivered /steer in chronological order
  const storedTurns = fx.daemon.store.listChatTurns(spaceId, convId, 12);
  assert.equal(storedTurns.length, 1);
  const t1Prompt = storedTurns[0]!.userPrompt;
  assert.ok(t1Prompt.includes(longHead) && t1Prompt.includes(longTailMarker), "chat_turns must preserve full initial prompt");
  assert.ok(t1Prompt.includes(steerCorrection), "chat_turns must preserve delivered /steer");
  assert.ok(t1Prompt.indexOf(longTailMarker) < t1Prompt.indexOf(steerCorrection), "chronological order must hold");
  assert.equal(t1Prompt.includes("# L0 Memory"), false, "dynamic context must never pollute chat_turns");

  // 3. Bounded activeWorkStore.currentGoal (<=1000 chars) MUST NOT drop /steer behind the 1200-char outdated prompt
  const activeWork = fx.daemon.activeWorkStore.getActiveWork(spaceId, convId);
  assert.ok(activeWork, "activeWork must be recorded after S2 turn");
  assert.ok(activeWork!.currentGoal.length <= 1_000);
  assert.ok(activeWork!.currentGoal.includes(steerCorrection), `currentGoal must retain latest /steer, got: ${activeWork!.currentGoal}`);
  assert.ok(activeWork!.currentGoal.startsWith(DEFAULT_S2_PROMPT_FRAGMENTS.turnUpdates.historyHint));
  assert.equal(activeWork!.currentGoal.includes(longHead), false, "currentGoal must not present outdated initial decision");

  // 4. Turn 2 (tool-less Turn 1 -> reads chat_turns + activeWork) receives correction in BOTH history and tail constraints
  const turn2 = await fx.runJsonTurn(
    { spaceId, conversationId: convId, prompt: "再核对一下刚才定的封面用纸。" },
    [() => fauxAssistantMessage([fauxText("确认：封面采用哑光纸。")])],
  );
  assert.equal(turn2.status, 200);
  const turn2Msgs = turn2.contexts[0]!.messages.filter((m) => m.role !== "system");
  const turn2Text = JSON.stringify(turn2Msgs);
  assert.ok(turn2Text.includes(steerCorrection), "Turn 2 pre-model context must include Turn 1 delivered /steer");
  const turn2CurrentUser = JSON.stringify(turn2Msgs[turn2Msgs.length - 1]);
  assert.ok(turn2CurrentUser.includes(steerCorrection), "Turn 2 Active Work / external constraints tail must carry /steer");
  assert.equal(turn2CurrentUser.includes(longHead), false, "Turn 2 tail Goal must not resurrect stale initial decision");

  // 5. Fresh conversation in default daemon has zero stale old-preference L1 poisoning
  const fresh = await fx.runJsonTurn(
    { spaceId, conversationId: "conv_steer_notool_fresh", prompt: "准备一下春季刊封面用纸。" },
    [() => fauxAssistantMessage([fauxText("请告诉我本次封面用纸要求。")])],
  );
  assert.equal(fresh.status, 200);
  assert.equal(JSON.stringify(fresh.contexts[0]!.messages).includes("亮光纸"), false);
});

test("With tools + beyond recent 4-turn trajectory: delivered /steer + /follow-up stay ordered across turns, undelivered items stay excluded, and general follow-up never enters L1", async (t) => {
  const mountDir = makeTempDir("silan-steer-beyond-mount-");
  fs.writeFileSync(path.join(mountDir, "spec.txt"), "cover_spec=v1\n", "utf8");
  t.after(() => fs.rmSync(mountDir, { recursive: true, force: true }));

  const fx = await createDaemonFixture(t, { prefix: "silan-steer-beyond-traj-", providerId: "faux-steer-traj" });
  assert.equal(
    (await fx.api("PUT", "/api/settings/s2-policy", {
      schemaVersion: 1,
      loop: { maxFollowUpTurns: 1, steeringMode: "one-at-a-time", followUpMode: "one-at-a-time" },
    })).status,
    200,
  );
  const spaceId = String(((await fx.api("POST", "/api/spaces", { name: "轨迹超窗验证", mountedFolders: [mountDir] })).json.space as { id: string }).id);
  const convId = "conv_beyond_traj_1";

  const initialPrompt = "画册封面一般用亮光纸，先检查挂载目录再出清单。";
  const steerText = "等等，封面不用亮光纸，改用哑光特种纸。";
  const followUpDelivered = "顺便按三点列出来";
  const followUpUndelivered = "这条超出上限不应被记为已送达";

  const diagBefore = getPostTurnDistillDiagnostics();
  const turn1 = await fx.runGatedSseTurn({
    body: { spaceId, conversationId: convId, prompt: initialPrompt, explicitWeight: "heavyweight" },
    gateStepIndex: 1,
    responses: [
      () => fauxAssistantMessage([fauxToolCall("doc_catalog", {}, { id: "t1_cat_0" })], { stopReason: "toolUse" }),
      () => fauxAssistantMessage([fauxToolCall("doc_read_window", { path: "spec.txt" }, { id: "t1_read_1" })], { stopReason: "toolUse" }),
      () => fauxAssistantMessage([fauxText("已改为哑光特种纸并整理清单。")]),
      () => fauxAssistantMessage([fauxText("1. 哑光特种纸\n2. 覆膜工艺\n3. 校色签样")]),
    ],
    onInFlight: async (runId) => {
      assert.equal((await fx.api("POST", `/api/spaces/${spaceId}/s2/runs/${runId}/steer`, { message: steerText })).status, 202);
      assert.equal((await fx.api("POST", `/api/spaces/${spaceId}/s2/runs/${runId}/follow-up`, { message: followUpDelivered })).status, 202);
      assert.equal((await fx.api("POST", `/api/spaces/${spaceId}/s2/runs/${runId}/follow-up`, { message: followUpUndelivered })).status, 202);
    },
  });

  const trace = turn1.frames.find((f) => f.event === "done")!.data.s2Trace as {
    steeringDeliveredCount: number;
    followUpsDeliveredCount: number;
    stepsExecuted: number;
  };
  assert.deepEqual({ s: trace.stepsExecuted, st: trace.steeringDeliveredCount, fu: trace.followUpsDeliveredCount }, { s: 2, st: 1, fu: 1 });
  await waitUntil(
    () => getPostTurnDistillDiagnostics().skippedUnjudgedMidTurnIntervention > diagBefore.skippedUnjudgedMidTurnIntervention,
    "unjudged steer+follow-up distill skip",
  );
  assert.equal((((await fx.api("GET", `/api/memory?spaceId=${encodeURIComponent(spaceId)}`)).json.entries as unknown[]) ?? []).length, 0);

  const p = fx.daemon.store.listChatTurns(spaceId, convId, 12)[0]!.userPrompt;
  assert.ok(p.includes(initialPrompt) && p.includes(steerText) && p.includes(followUpDelivered));
  assert.equal(p.includes(followUpUndelivered), false, "Undelivered queued item must not be persisted");
  assert.ok(p.indexOf(initialPrompt) < p.indexOf(steerText) && p.indexOf(steerText) < p.indexOf(followUpDelivered));

  const aw = fx.daemon.activeWorkStore.getActiveWork(spaceId, convId);
  assert.ok(aw && aw.currentGoal.includes(followUpDelivered) && aw.currentGoal.includes(steerText));
  assert.equal(aw!.currentGoal.includes(initialPrompt), false);

  // Push Turn 1 beyond the 4-turn persisted trajectory window via 5 intervening tool turns (Turns 2..6)
  for (let i = 2; i <= 6; i += 1) {
    const mid = await fx.runJsonTurn(
      { spaceId, conversationId: convId, prompt: `中间核对第 ${i} 轮目录。`, explicitWeight: "heavyweight" },
      [
        () => fauxAssistantMessage([fauxToolCall("doc_catalog", {}, { id: `mid_cat_${i}` })], { stopReason: "toolUse" }),
        () => fauxAssistantMessage([fauxText(`中间轮次 ${i} 完成。`)]),
      ],
    );
    assert.equal(mid.status, 200);
  }

  const turn7 = await fx.runJsonTurn(
    { spaceId, conversationId: convId, prompt: "最后确认一下第一轮确定的封面纸张。" },
    [() => fauxAssistantMessage([fauxText("已复核：封面仍为哑光特种纸。")])],
  );
  assert.equal(turn7.status, 200);
  const turn7Serialized = JSON.stringify(turn7.contexts[0]!.messages.filter((m) => m.role !== "system"));
  assert.equal(turn7Serialized.includes("t1_read_1"), false, "Turn 1 tool trajectory must be outside the 4-turn window");
  assert.ok(turn7Serialized.includes(steerText) && turn7Serialized.includes(followUpDelivered));
  assert.equal(turn7Serialized.includes(followUpUndelivered), false);
});

test("Judged post-turn distillation receives full delivered /steer & /follow-up inputs, persists only corrected preferences, and keeps general follow-up out of L1", async (t) => {
  const observedJudgeInputs: Array<{ userPrompt: string }> = [];
  let nextJudgeFn: PostTurnMemoryJudge | null = null;
  const fx = await createDaemonFixture(t, {
    prefix: "silan-steer-judged-",
    providerId: "faux-steer-judged",
    postTurnMemoryJudge: async (input) => {
      observedJudgeInputs.push({ userPrompt: input.userPrompt });
      const fn = nextJudgeFn;
      nextJudgeFn = null;
      assert.ok(fn !== null, `Unexpected judge call: ${input.userPrompt}`);
      return await fn(input);
    },
  });
  const spaceId = String(((await fx.api("POST", "/api/spaces", { name: "语义提炼更正空间" })).json.space as { id: string }).id);

  const cases: Array<{
    convId: string;
    init: string;
    endpoint: "steer" | "follow-up";
    msg: string;
    judgment: PostTurnMemoryJudgment;
    expectDiag: "judgeSucceeded" | "judgeEmpty";
  }> = [
    {
      convId: "conv_j_1",
      init: "冬季刊封面一般用亮光纸，帮我拟一份印刷说明。",
      endpoint: "steer",
      msg: "等等，刚才说错了，冬季刊封面其实一般用哑光纸，不要用亮光纸。",
      judgment: { facts: [{ sourceRole: "user_prompt", evidenceQuote: "冬季刊封面其实一般用哑光纸，不要用亮光纸。", temporalScope: "long_term_preference" }] },
      expectDiag: "judgeSucceeded",
    },
    {
      convId: "conv_j_2",
      init: "内页默认用铜版纸，写一段工艺备注。",
      endpoint: "follow-up",
      msg: "补充更正一下，内页平时固定用轻型纸，不用铜版纸。",
      judgment: { facts: [{ sourceRole: "user_prompt", evidenceQuote: "内页平时固定用轻型纸，不用铜版纸。", temporalScope: "long_term_preference" }] },
      expectDiag: "judgeSucceeded",
    },
    {
      convId: "conv_j_3",
      init: "帮我梳理这期排版待办。",
      endpoint: "follow-up",
      msg: "顺便按要点分条输出",
      judgment: { facts: [] },
      expectDiag: "judgeEmpty",
    },
  ];

  for (let idx = 0; idx < cases.length; idx += 1) {
    const c = cases[idx]!;
    nextJudgeFn = async () => c.judgment;
    const diagBefore = getPostTurnDistillDiagnostics();
    await fx.runGatedSseTurn({
      body: { spaceId, conversationId: c.convId, prompt: c.init },
      responses: [
        () => fauxAssistantMessage([fauxText("step0")]),
        () => fauxAssistantMessage([fauxText("step1")]),
      ],
      onInFlight: async (runId) => {
        assert.equal((await fx.api("POST", `/api/spaces/${spaceId}/s2/runs/${runId}/${c.endpoint}`, { message: c.msg })).status, 202);
      },
    });
    await waitUntil(
      () => getPostTurnDistillDiagnostics()[c.expectDiag] > diagBefore[c.expectDiag],
      `judged ${c.endpoint} case ${idx}`,
    );
    const seen = observedJudgeInputs[idx]!.userPrompt;
    assert.ok(seen.includes(c.init) && seen.includes(c.msg) && seen.indexOf(c.init) < seen.indexOf(c.msg));
  }

  const memEntries =
    ((await fx.api("GET", `/api/memory?spaceId=${encodeURIComponent(spaceId)}`)).json.entries as Array<{ layer: string; content: string }>) ?? [];
  assert.equal(memEntries.length, 2);
  assert.ok(memEntries.some((m) => m.layer === "L1" && m.content.includes("哑光纸")));
  assert.ok(memEntries.some((m) => m.layer === "L1" && m.content.includes("轻型纸")));
  assert.equal(memEntries.some((m) => m.content.includes("顺便按要点分条输出")), false);

  nextJudgeFn = async () => ({ facts: [] });
  const fresh = await fx.runJsonTurn(
    { spaceId, conversationId: "conv_j_fresh", prompt: "新开一期，封面和内页各选什么纸？" },
    [() => fauxAssistantMessage([fauxText("封面哑光纸、内页轻型纸。")])],
  );
  const freshText = JSON.stringify(fresh.contexts[0]!.messages.filter((m) => m.role !== "system"));
  assert.ok(freshText.includes("哑光纸") && freshText.includes("轻型纸"));
  assert.equal(freshText.includes("冬季刊封面一般用亮光纸"), false);
  assert.equal(freshText.includes("内页默认用铜版纸"), false);
});

test("Mixed-history isolation, idempotency, bounded goal UTF-16 safety, zero-oracle redaction, permissions, and bot direct parity", async (t) => {
  // 1. Ring-1.5 queue-source isolation, idempotency, actor check, and bounded goal helper
  const kernelDir = makeTempDir("silan-steer-iso-kernel-");
  const kernel = new Microkernel({ dir: kernelDir });
  t.after(() => {
    kernel.close();
    fs.rmSync(kernelDir, { recursive: true, force: true });
  });
  const nowBoot = kernel.clock.bootNowMs();
  const cap = {
    id: "cap_steer_iso",
    issuer: "test",
    subject: "brain",
    compartment: "cmp_steer_iso",
    allowedActions: [
      { right: "ReadPlain" as const, target: "space:spc_steer_iso", purpose: "*", worldScope: "real" as const },
      { right: "Propose" as const, target: "space:spc_steer_iso", purpose: "*", worldScope: "real" as const },
    ],
    issuedEpoch: kernel.getAuthorityEpoch(),
    execExpiresBootMs: nowBoot + 600_000,
    kekExpiresBootMs: nowBoot + 600_000,
    worldScope: "real" as const,
    maxDisclosureBits: 0,
  };
  const noopBackend: S2ToolBackend = {
    docCatalog: async () => ({ files: [], notes: [] }),
    docReadWindow: async () => ({ target: "a.txt", existed: true, sha256: "a".repeat(64), content: "ok" }),
    docSearch: async () => ({ hits: [] }),
    sandboxCompute: async () => ({ ok: true, stdout: "", stderr: "", exitCode: 0, isolationMode: "bwrap-minroot-unshare-all" }),
    notePatchBlocks: async () => ({ ok: true, noteId: "n1", revision: 1 }),
    filesPatchBatch: async () => ({ status: "committed", batchId: "b1", summary: "ok", filesChanged: 0, notesChanged: 0 }),
    verifyRecipe: async () => ({ ok: true, passed: true, stdout: "", stderr: "" }),
    requestConfirmation: async () => ({ suspended: true, fiberId: "f1", summary: "ok" }),
  };

  const queue = new S2MessageQueue({ steeringMode: "one-at-a-time", followUpMode: "one-at-a-time" });
  let stepCount = 0;
  const loopRes = await runS2ExecutionLoop({
    spaceId: "spc_steer_iso",
    compartmentId: "cmp_steer_iso",
    kernel,
    cap,
    allowedRights: ["ReadPlain"],
    allowFileWrite: false,
    initialHistory: [
      { role: "user", content: `${S2_CHECKPOINT_MARKER}\nSynthesized compaction summary (NOT human speech)`, isCurrentTurn: false },
      { role: "assistant", content: "Prior assistant reply", isCurrentTurn: false },
      { role: "user", content: "# Situation Frame\nSystem dynamic context\n\n原始提问", isCurrentTurn: true },
    ],
    externalActiveConstraintsBlock: "External constraint injected as user tail block",
    policy: { ...DEFAULT_S2_SOFT_HARNESS_POLICY, loop: { ...DEFAULT_S2_SOFT_HARNESS_POLICY.loop, maxFollowUpTurns: 3 } },
    steerQueue: queue,
    backend: noopBackend,
    callModel: async () => {
      stepCount += 1;
      if (stepCount === 1) queue.enqueueSteer("真实队列更正 A", "human:alice");
      else if (stepCount === 2) queue.enqueueFollowUp("真实队列追补 B", "human:alice");
      return { text: `step${stepCount}`, thinking: "", toolCalls: [], stopReason: "stop" };
    },
  });

  assert.deepEqual(
    loopRes.deliveredQueuedMessages?.map((m) => ({ kind: m.kind, text: m.text, actorId: m.actorId })),
    [
      { kind: "steer", text: "真实队列更正 A", actorId: "human:alice" },
      { kind: "follow_up", text: "真实队列追补 B", actorId: "human:alice" },
    ],
  );

  const composed = composeTurnUserPromptWithDelivered({
    initialPrompt: "原始提问",
    expectedActorId: "human:alice",
    deliveredMessages: [
      loopRes.deliveredQueuedMessages![0]!,
      loopRes.deliveredQueuedMessages![0]!,
      { ...loopRes.deliveredQueuedMessages![1]!, id: "steer_spoof", actorId: "human:intruder", text: "伪造注入" },
      loopRes.deliveredQueuedMessages![1]!,
    ],
  });
  assert.equal(composed.deliveredMessages.length, 2);
  assert.equal(composed.userPrompt.includes("伪造注入"), false);
  assert.equal(composed.userPrompt.includes(S2_CHECKPOINT_MARKER), false);
  assert.equal(composed.userPrompt.includes("External constraint"), false);
  assert.equal(composed.userPrompt.split("真实队列更正 A").length - 1, 1, "Duplicate id must appear once");

  const longEmojiGoal = buildActiveWorkGoalWithDelivered({
    initialPrompt: `旧决定_OLD_${"冗长背景。".repeat(300)}`,
    deliveredMessages: [{ id: "steer_long", kind: "steer", text: "新干预🚀".repeat(400) }],
  });
  assert.ok(longEmojiGoal.length <= 1_000 && longEmojiGoal.endsWith("…"));
  assert.equal(longEmojiGoal.includes("旧决定_OLD_"), false);
  const codeBeforeEllipsis = longEmojiGoal.charCodeAt(longEmojiGoal.length - 2);
  assert.equal(
    codeBeforeEllipsis >= 0xd800 && codeBeforeEllipsis <= 0xdbff,
    false,
    "Truncation must not leave an unpaired UTF-16 high surrogate",
  );

  // 2. Real daemon zero-oracle redaction (chat_turns + activeWork.currentGoal), ownership 403, and Bot direct parity
  let spAId = "";
  const fx = await createDaemonFixture(t, {
    prefix: "silan-steer-sec-",
    providerId: "faux-steer-sec",
    authenticator: (req) => {
      if (req.authorization === "Bearer tok-human") return { ok: true, principal: "alice", isHuman: true };
      if (req.authorization === "Bearer tok-bob") return { ok: true, principal: "bob", isHuman: true };
      if (req.authorization === "Bearer tok-scoped-a" && spAId) {
        return { ok: true, principal: "alice-scoped", isHuman: true, spaceId: spAId };
      }
      return { ok: false };
    },
  });

  spAId = String(((await fx.api("POST", "/api/spaces", { name: "Space A" }, "tok-human")).json.space as { id: string }).id);
  const spBId = String(((await fx.api("POST", "/api/spaces", { name: "Space B" }, "tok-human")).json.space as { id: string }).id);
  const SPACE_B_PIN = "SpaceBPin_SteerTest_991122";
  assert.equal(
    (await fx.api("POST", "/api/secrets", { name: "SPACE_B_PIN", kind: "generic", value: SPACE_B_PIN, spaceId: spBId }, "tok-human")).status,
    201,
  );

  const convSec = "conv_sec_1";
  await fx.runGatedSseTurn({
    token: "tok-scoped-a",
    body: { spaceId: spAId, conversationId: convSec, prompt: "整理空间 A 清单" },
    responses: [() => fauxAssistantMessage([fauxText("draft")]), () => fauxAssistantMessage([fauxText("done")])],
    onInFlight: async (runId) => {
      assert.equal((await fx.api("POST", `/api/spaces/${spAId}/s2/runs/${runId}/steer`, { message: "越权篡改偏好" }, "tok-bob")).status, 403);
      assert.equal(
        (await fx.api("POST", `/api/spaces/${spAId}/s2/runs/${runId}/steer`, { message: `改用哑光纸并核对 ${SPACE_B_PIN}` }, "tok-scoped-a")).status,
        202,
      );
    },
  });

  const secTurn = fx.daemon.store.listChatTurns(spAId, convSec, 12)[0]!;
  const secGoal = fx.daemon.activeWorkStore.getActiveWork(spAId, convSec)!.currentGoal;
  for (const field of [secTurn.userPrompt, secGoal]) {
    assert.ok(field.includes("改用哑光纸并核对 [REDACTED]"), `Expected anonymous redaction, got: ${field}`);
    assert.equal(field.includes(SPACE_B_PIN), false, "Plaintext foreign secret must never persist");
    assert.equal(field.includes("SPACE_B_PIN"), false, "Foreign secret name must never leak");
    assert.equal(field.includes("越权篡改偏好"), false, "Unauthorized steer must never persist");
  }

  // Bot 1v1 direct turn parity
  const botId = String(
    ((await fx.api("POST", "/api/bots", { name: "PrintBot", handle: "printbot", personaPrompt: "Helpful assistant" }, "tok-human")).json.bot as { id: string }).id,
  );
  const botConv = "bconv_steer_1";
  await fx.runGatedSseTurn({
    route: `/api/bots/${botId}/turn`,
    token: "tok-human",
    body: { conversationId: botConv, prompt: "默认按方案 A" },
    responses: [() => fauxAssistantMessage([fauxText("bot step 0")]), () => fauxAssistantMessage([fauxText("bot steered reply")])],
    onInFlight: async (runId) => {
      assert.equal((await fx.api("POST", `/api/bots/${botId}/s2/runs/${runId}/steer`, { message: "改为方案 B" }, "tok-human")).status, 202);
    },
  });
  const botTurns = fx.daemon.store.bots.listBotChatTurns(botId, botConv, 12);
  assert.equal(botTurns.length, 1);
  assert.ok(botTurns[0]!.userPrompt.includes("改为方案 B"), "Direct bot turn must retain delivered /steer");
});
