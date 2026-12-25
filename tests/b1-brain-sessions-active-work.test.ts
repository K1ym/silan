import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type net from "node:net";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { ActiveWorkStore, ACTIVE_WORK_TAIL_MAX_TOKENS, formatActiveWorkTailBlock } from "../apps/daemon/src/s2/active-work-store.ts";
import { BrainExecutorSessionStore, buildBrainSessionSlotKey, normalizeSafeSessionRelativePath } from "../apps/daemon/src/stores/brain-executor-sessions.ts";
import { DEFAULT_BOT_CAP_PRESET } from "../packages/contracts/src/index.ts";
import { Microkernel } from "../packages/kernel/src/index.ts";
import { estimateMemoryTokens } from "../packages/memory/src/index.ts";
import {
  CodexExecutorAdapter,
  CompartmentEnvelopeStore,
  PiCodingExecutorAdapter,
  type ExecutorIsolationLauncher,
  type ExecutorStepRequest,
} from "../packages/ports/src/index.ts";
import {
  buildNativeSessionArtifactId,
  formatExternalActiveWorkTailBlock,
  normalizeNativeSessionSlotKey,
} from "../packages/ports/src/executor/s2-adapter-helpers.ts";
import { OutputRedactor, PreSendSecretScanner } from "../packages/secrets/src/index.ts";

const makeTempDir = (prefix: string) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

function makeBaseReq(overrides: Partial<ExecutorStepRequest> = {}): ExecutorStepRequest {
  return {
    runId: "run_b1_b2",
    spaceId: "sp_a",
    compartmentId: "cmp_sp_a",
    botId: null,
    provider: "openai",
    modelId: "gpt-4o-mini",
    staticSystemPrefix: "STATIC_SYSTEM_PREFIX_CACHE_ANCHOR_V1",
    dynamicContext: "Active workspace summary.",
    prompt: "Execute next step.",
    allowedTools: [],
    capCeiling: { ...DEFAULT_BOT_CAP_PRESET },
    maxCostUsd: 1,
    signal: new AbortController().signal,
    ...overrides,
  };
}

function makeStubLauncher(isoHome: string): ExecutorIsolationLauncher {
  return {
    requireHardIsolation: false,
    async prepareLaunch(params) {
      const nodeBin = fs.realpathSync(process.execPath);
      return {
        command: nodeBin,
        args: params.commandArgv.slice(1),
        cwd: params.scratchCwd,
        env: {
          PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
          HOME: isoHome,
          ...(params.env?.SILAN_PI_API_KEY ? { SILAN_PI_API_KEY: params.env.SILAN_PI_API_KEY } : {}),
        },
        isolationMode: "degraded-audit-only",
        bridgeRootInSandbox: process.cwd(),
        nodePathInSandbox: nodeBin,
        cleanup: async () => {},
      };
    },
  };
}

async function startMockOpenAiSseGateway(replyForCall: (callIdx: number) => string) {
  const payloads: string[] = [];
  let callIdx = 0;
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (d: Buffer) => chunks.push(d));
    req.on("end", () => {
      payloads.push(Buffer.concat(chunks).toString("utf8"));
      callIdx += 1;
      const c1 = { id: `c${callIdx}`, object: "chat.completion.chunk", created: 1, model: "pi-mock", choices: [{ index: 0, delta: { role: "assistant", content: replyForCall(callIdx) }, finish_reason: null }] };
      const c2 = { id: `c${callIdx}`, object: "chat.completion.chunk", created: 1, model: "pi-mock", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 18, completion_tokens: 6, total_tokens: 24 } };
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "close" });
      res.end(`data: ${JSON.stringify(c1)}\n\ndata: ${JSON.stringify(c2)}\n\ndata: [DONE]\n\n`);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return {
    port: (server.address() as net.AddressInfo).port,
    payloads,
    close: () => {
      server.closeAllConnections?.();
      server.close();
    },
  };
}

function makeCapturingCodex(
  seen: Array<{ resumed: boolean; threadId: string; input: string }>,
  opts: { envelopeStore?: CompartmentEnvelopeStore; nextThreadId?: () => string },
) {
  let seq = 0;
  const mkThread = (id: string, resumed: boolean) => ({
    id,
    async runStreamed(input: string) {
      seen.push({ resumed, threadId: id, input });
      return {
        events: (async function* () {
          yield { type: "thread.started" as const, thread_id: id };
          yield { type: "item.completed" as const, item: { id: "m1", type: "agent_message" as const, text: resumed ? `codex-resumed:${id}` : `codex-fresh:${id}` } };
          yield { type: "turn.completed" as const, usage: { input_tokens: 20, output_tokens: 8, cached_input_tokens: 0, cache_write_input_tokens: 0, reasoning_output_tokens: 0 } };
        })(),
      };
    },
  });
  return new CodexExecutorAdapter({
    envelopeStore: opts.envelopeStore,
    codexFactory: () => ({
      startThread: () => mkThread(opts.nextThreadId ? opts.nextThreadId() : `thr_brain_${++seq}`, false),
      resumeThread: (id) => mkThread(id, true),
    }),
  });
}

function makeCapturingPiInProcess(
  captured: Array<{ prompt: string; resumedEntries: number }>,
  opts?: { envelopeStore?: CompartmentEnvelopeStore; sessionId?: string },
) {
  return new PiCodingExecutorAdapter({
    envelopeStore: opts?.envelopeStore,
    configureModelRuntime(rt) {
      const fp = fauxProvider({
        provider: "faux-b1-b2",
        tokensPerSecond: 1_000_000,
        models: [{ id: "m-pi", name: "m-pi", contextWindow: 64_000, maxTokens: 2048, reasoning: false, cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 } }],
      });
      rt.registerNativeProvider(fp.provider);
    },
    createSessionFn: async (sessionOpts) => {
      const resumedEntries = sessionOpts.sessionManager?.getEntries?.().length ?? 0;
      const sid = sessionOpts.sessionManager?.getSessionId?.() || opts?.sessionId || "pi_inproc_1";
      return {
        session: {
          sessionId: sid,
          messages: [{ role: "assistant", content: "pi-inproc-ok", stopReason: "stop" }],
          subscribe: () => () => {},
          async prompt(text: string) { captured.push({ prompt: text, resumedEntries }); },
          async abort() {},
          dispose() {},
        } as never,
      };
    },
  });
}

function readDbRawBytes(dbPath: string): Buffer {
  const parts: Buffer[] = [];
  for (const suffix of ["", "-wal", "-shm"]) {
    const p = `${dbPath}${suffix}`;
    if (fs.existsSync(p)) parts.push(fs.readFileSync(p));
  }
  return Buffer.concat(parts);
}

test("B1-B2-1: S2 -> Pi -> Codex -> Codex -> Pi continuity preserves hard identifiers via domain-neutral active-work tail block (<=500 tokens) and Brain native session resume", async () => {
  const tmpDir = makeTempDir("silan-b1-b2-chain-");
  const isoHome = makeTempDir("silan-b1-b2-pihome-");
  const gw = await startMockOpenAiSseGateway((idx) => `PI_TURN_${idx}_ACK`);
  const kernel = new Microkernel({ dir: tmpDir, ballastBytes: 0 });
  const db = new DatabaseSync(":memory:");

  try {
    const spaceCmp = "cmp_space_alpha";
    kernel.registerKek(spaceCmp, crypto.randomBytes(32), 60_000);
    const envStore = new CompartmentEnvelopeStore({ dataDir: tmpDir, kernel });
    const sessionStore = new BrainExecutorSessionStore(db);
    const activeWork = new ActiveWorkStore(db);

    const piSlotKey = buildBrainSessionSlotKey({ spaceId: "sp_a", conversationId: "conv_1", harness: "pi", actorScope: "silan:brain" });
    const codexSlotKey = buildBrainSessionSlotKey({ spaceId: "sp_a", conversationId: "conv_1", harness: "codex", actorScope: "silan:brain" });

    // Turn 1 (S2): Establish initial domain-neutral active-work state with hard identifiers
    activeWork.upsertActiveWork({
      spaceId: "sp_a",
      conversationId: "conv_1",
      compartmentId: spaceCmp,
      currentGoal: "完成供应商报价核对 ORD-2026-8841 并准备确认稿",
      touchedTargets: [
        { kind: "note", ref: "note_quote_0418", revision: 4, note: "第四季度草稿" },
        { kind: "file", ref: "quotes/INV-2026-089.pdf", revision: "v2.1" },
      ],
      activeConstraints: ["EXC-Q4-NET45: 本期付款账期例外改为 45 天（下期恢复 30 天）", "FLIP-FREIGHT-200: 运费超 200 元须人工复核"],
      openQuestions: ["确认周一交付窗口"],
      lastExecutor: "s2",
    });

    // Turn 2 (S2 -> Pi confined worker): Brain uses nativeSessionCompartmentId + nativeSessionSlotKey (NO botCompartmentId)
    const piAdapter = new PiCodingExecutorAdapter({ envelopeStore: envStore });
    const piTail1 = activeWork.formatActiveWorkTailBlock("sp_a", "conv_1");
    assert.ok(estimateMemoryTokens(piTail1) <= ACTIVE_WORK_TAIL_MAX_TOKENS);
    const piWorkerBase = {
      spaceId: "sp_a",
      compartmentId: spaceCmp,
      botId: null,
      nativeSessionCompartmentId: spaceCmp,
      nativeSessionSlotKey: piSlotKey,
      provider: "local-pi-gw",
      modelId: "pi-mock",
      apiKey: "local-no-auth",
      customGateway: { providerId: "local-pi-gw", baseUrl: `http://127.0.0.1:${gw.port}/v1`, apiFormat: "openai-completions" as const, modelIds: ["pi-mock"] },
      isolationLauncher: makeStubLauncher(isoHome),
    };

    const piRes1 = await piAdapter.executeStep(makeBaseReq({ ...piWorkerBase, runId: "run_pi_turn2", prompt: "Review quote items", activeWorkContextBlock: piTail1 }));
    assert.equal(piRes1.text, "PI_TURN_1_ACK");
    assert.ok(piRes1.sessionId, "Brain Pi turn must persist native session and return sessionId without botCompartmentId");
    const piPayload1 = gw.payloads[0]!;
    for (const marker of ["ORD-2026-8841", "note_quote_0418", "rev 4", "INV-2026-089.pdf", "EXC-Q4-NET45", "FLIP-FREIGHT-200"]) {
      assert.ok(piPayload1.includes(marker), `S2->Pi payload missing hard identifier '${marker}'`);
    }
    assert.ok(piPayload1.indexOf("[Task]") < piPayload1.indexOf("[Active Work State"), "active-work block must sit at prompt tail after [Task]");

    sessionStore.upsertSessionSlot({ spaceId: "sp_a", conversationId: "conv_1", harness: "pi", actorScope: "silan:brain", compartmentId: spaceCmp, nativeSessionId: piRes1.sessionId!, slotKey: piSlotKey, runId: "run_pi_turn2", status: "settled" });
    activeWork.mergeActiveWorkDelta({
      spaceId: "sp_a",
      conversationId: "conv_1",
      compartmentId: spaceCmp,
      addTouchedTargets: [
        { kind: "note", ref: "note_quote_0418", revision: 5 },
        { kind: "artifact", ref: "artifact_brief_09", revision: "v1" },
      ],
      lastExecutor: "pi",
    });

    // Turn 3 (Pi -> Codex): Fresh Brain Codex session in same Space compartment
    const codexSeen: Array<{ resumed: boolean; threadId: string; input: string }> = [];
    const codexAdapter = makeCapturingCodex(codexSeen, { envelopeStore: envStore });
    const codexRes1 = await codexAdapter.executeStep(makeBaseReq({
      runId: "run_codex_turn3",
      spaceId: "sp_a",
      compartmentId: spaceCmp,
      botId: null,
      nativeSessionCompartmentId: spaceCmp,
      nativeSessionSlotKey: codexSlotKey,
      prompt: "Draft updated breakdown",
      activeWorkContextBlock: activeWork.formatActiveWorkTailBlock("sp_a", "conv_1"),
    }));
    assert.equal(codexSeen[0]?.resumed, false);
    assert.ok(codexRes1.sessionId, "Brain Codex turn must return persisted native sessionId");
    for (const marker of ["ORD-2026-8841", "note_quote_0418 (rev 5)", "artifact_brief_09 (rev v1)", "EXC-Q4-NET45"]) {
      assert.ok(codexSeen[0]!.input.includes(marker), `Pi->Codex missing '${marker}'`);
    }
    assert.ok(codexSeen[0]!.input.indexOf("[Task]") < codexSeen[0]!.input.indexOf("[Active Work State"));

    sessionStore.upsertSessionSlot({ spaceId: "sp_a", conversationId: "conv_1", harness: "codex", actorScope: "silan:brain", compartmentId: spaceCmp, nativeSessionId: codexRes1.sessionId!, slotKey: codexSlotKey, runId: "run_codex_turn3", status: "settled" });
    activeWork.mergeActiveWorkDelta({
      spaceId: "sp_a",
      conversationId: "conv_1",
      compartmentId: spaceCmp,
      addConstraints: ["RULE-NO-EXT-SEND-77: 未经本人确认严禁外发"],
      resolveOpenQuestions: ["确认周一交付窗口"],
      lastExecutor: "codex",
    });

    // Turn 4 (Codex -> Codex): Resumes native Codex session; history suppressed while tail active-work STILL injected
    const codexRes2 = await codexAdapter.executeStep(makeBaseReq({
      runId: "run_codex_turn4",
      spaceId: "sp_a",
      compartmentId: spaceCmp,
      botId: null,
      nativeSessionCompartmentId: spaceCmp,
      nativeSessionSlotKey: codexSlotKey,
      resumeSessionId: codexRes1.sessionId,
      history: [{ role: "user", content: "HISTORY_SUPPRESSED_ON_RESUME_999" }],
      prompt: "Verify final numbers",
      activeWorkContextBlock: activeWork.formatActiveWorkTailBlock("sp_a", "conv_1"),
    }));
    assert.equal(codexRes2.sessionId, codexRes1.sessionId);
    assert.equal(codexSeen[1]?.resumed, true, "Codex -> Codex must resume Brain native session");
    assert.equal(codexSeen[1]!.input.includes("HISTORY_SUPPRESSED_ON_RESUME_999"), false);
    assert.ok(codexSeen[1]!.input.includes("RULE-NO-EXT-SEND-77") && codexSeen[1]!.input.includes("ORD-2026-8841"));

    activeWork.mergeActiveWorkDelta({
      spaceId: "sp_a",
      conversationId: "conv_1",
      compartmentId: spaceCmp,
      addTouchedTargets: [{ kind: "note", ref: "note_quote_0418", revision: 6 }],
      lastExecutor: "codex",
    });

    // Turn 5 (Codex -> Pi): Resumes Turn 2 Pi native session AND receives Turn 3-4 updates via active-work tail
    const piSlot = sessionStore.getSessionSlot({ spaceId: "sp_a", conversationId: "conv_1", harness: "pi", actorScope: "silan:brain" })!;
    const piRes2 = await piAdapter.executeStep(makeBaseReq({
      ...piWorkerBase,
      runId: "run_pi_turn5",
      resumeSessionId: piSlot.nativeSessionId,
      history: [{ role: "user", content: "PI_HISTORY_SUPPRESSED_ON_RESUME_888" }],
      prompt: "Prepare final human summary",
      activeWorkContextBlock: activeWork.formatActiveWorkTailBlock("sp_a", "conv_1"),
    }));
    assert.equal(piRes2.text, "PI_TURN_2_ACK");
    const piPayload2 = gw.payloads[1]!;
    assert.equal(piPayload2.includes("PI_HISTORY_SUPPRESSED_ON_RESUME_888"), false);
    for (const marker of ["ORD-2026-8841", "note_quote_0418 (rev 6)", "EXC-Q4-NET45", "RULE-NO-EXT-SEND-77"]) {
      assert.ok(piPayload2.includes(marker), `Codex->Pi resumed turn missing '${marker}'`);
    }

    // Stress-test <=500 token cap while retaining newest hard identifiers verbatim
    const bulkyState = activeWork.upsertActiveWork({
      spaceId: "sp_a",
      conversationId: "conv_bulky",
      compartmentId: spaceCmp,
      currentGoal: `主目标 GOAL-BULK-001 ${"详细说明背景信息 ".repeat(60)}`,
      touchedTargets: Array.from({ length: 24 }, (_, idx) => ({
        kind: idx % 2 === 0 ? "note" : "file",
        ref: `target_id_${String(idx).padStart(2, "0")}_REF`,
        revision: idx + 1,
        note: `补充描述字段内容_${idx}_${"备注".repeat(12)}`,
      })),
      activeConstraints: Array.from({ length: 14 }, (_, idx) => `CONSTRAINT_${String(idx).padStart(2, "0")}: 规则内容与例外说明 ${"条款".repeat(8)}`),
      openQuestions: Array.from({ length: 8 }, (_, idx) => `QUESTION_${idx}: 待确认事项 ${"细节".repeat(6)}`),
      lastExecutor: "codex",
    });
    const boundedBlock = formatActiveWorkTailBlock(bulkyState);
    const tokenCount = estimateMemoryTokens(boundedBlock);
    assert.ok(tokenCount > 0 && tokenCount <= ACTIVE_WORK_TAIL_MAX_TOKENS, `Expected <=500 tokens, got ${tokenCount}`);
    assert.ok(boundedBlock.includes("target_id_23_REF (rev 24)") && boundedBlock.includes("CONSTRAINT_13:"));
  } finally {
    db.close();
    kernel.close();
    gw.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.rmSync(isoHome, { recursive: true, force: true });
  }
});

test("B1-B2-2: Daemon runId/sessionId slot state machine, slot/conversation isolation, and legacy botCompartmentId compatibility", async () => {
  const tmpDir = makeTempDir("silan-b1-b2-state-");
  const kernel = new Microkernel({ dir: tmpDir, ballastBytes: 0 });
  const db = new DatabaseSync(":memory:");
  try {
    const spaceCmp = "cmp_sp_iso";
    const botCmp = "cmp_bot_legacy";
    kernel.registerKek(spaceCmp, crypto.randomBytes(32), 60_000);
    kernel.registerKek(botCmp, crypto.randomBytes(32), 60_000);
    const envStore = new CompartmentEnvelopeStore({ dataDir: tmpDir, kernel });
    const store = new BrainExecutorSessionStore(db);

    const keyBrain = { spaceId: "sp_1", conversationId: "conv_1", harness: "pi" as const, actorScope: "silan:brain" };
    const keyBot = { spaceId: "sp_1", conversationId: "conv_1", harness: "pi" as const, actorScope: "bot:bot_1" };

    // Running state requires daemon runId; direct running->idle rejected; stale expectedRunId ignored
    assert.throws(() => store.upsertSessionSlot({ ...keyBrain, compartmentId: spaceCmp, nativeSessionId: "pi_s1", status: "running" }), /BrainSessionRunIdRequired/);
    const s1 = store.upsertSessionSlot({ ...keyBrain, compartmentId: spaceCmp, nativeSessionId: "pi_s1", runId: "run_100", status: "running" });
    assert.equal(s1.status, "running");
    assert.equal(store.getSlotByRunId("run_100")?.nativeSessionId, "pi_s1");
    assert.throws(() => store.markSlotStatus({ ...keyBrain, status: "idle" }), /InvalidBrainSessionTransition/);
    assert.equal(store.markSlotStatus({ ...keyBrain, status: "aborted", expectedRunId: "run_099_stale" }), null);
    assert.equal(store.getSessionSlot(keyBrain)?.status, "running");

    const settled = store.markSlotStatus({ ...keyBrain, status: "settled", expectedRunId: "run_100", nativeSessionId: "pi_s1_final" });
    assert.equal(settled?.status, "settled");
    assert.equal(settled?.nativeSessionId, "pi_s1_final");

    const botSlot = store.upsertSessionSlot({ ...keyBot, compartmentId: spaceCmp, nativeSessionId: "pi_bot_s1", status: "idle" });
    assert.notEqual(botSlot.slotKey, s1.slotKey);
    assert.throws(() => store.upsertSessionSlot({ ...keyBrain, compartmentId: "cmp_other", nativeSessionId: "pi_hijack" }), /BrainSessionCompartmentMismatch/);

    // Cross-conversation slot isolation on Codex resume
    const codexSeen: Array<{ resumed: boolean; threadId: string; input: string }> = [];
    const codex = makeCapturingCodex(codexSeen, { envelopeStore: envStore });
    const conv1Slot = buildBrainSessionSlotKey({ spaceId: "sp_1", conversationId: "conv_1", harness: "codex", actorScope: "silan:brain" });
    const conv2Slot = buildBrainSessionSlotKey({ spaceId: "sp_1", conversationId: "conv_2", harness: "codex", actorScope: "silan:brain" });

    const c1 = await codex.executeStep(makeBaseReq({ spaceId: "sp_1", compartmentId: spaceCmp, nativeSessionCompartmentId: spaceCmp, nativeSessionSlotKey: conv1Slot }));
    await codex.executeStep(makeBaseReq({ spaceId: "sp_1", compartmentId: spaceCmp, nativeSessionCompartmentId: spaceCmp, nativeSessionSlotKey: conv2Slot, resumeSessionId: c1.sessionId }));
    assert.equal(codexSeen[1]?.resumed, false, "Different conversation slot must NOT hijack conv_1 Codex native session");

    // Legacy botCompartmentId path remains 100% compatible
    const piCaptured: Array<{ prompt: string; resumedEntries: number }> = [];
    const piInProc = makeCapturingPiInProcess(piCaptured, { envelopeStore: envStore, sessionId: "pi_legacy_9" });
    envStore.saveCompartmentArtifact(botCmp, "sessions", buildNativeSessionArtifactId("pi", "pi_legacy_9"), {
      ownership: { ownerSpaceId: "sp_1", ownerBotId: "bot_1", runId: "r0" },
      sessionId: "pi_legacy_9",
      header: null,
      entries: [{ type: "message", id: "e1", parentId: null, timestamp: new Date().toISOString(), message: { role: "user", content: "old" } }],
    }, Date.now());
    const legacyRes = await piInProc.executeStep(makeBaseReq({ spaceId: "sp_1", botId: "bot_1", botCompartmentId: botCmp, provider: "faux-b1-b2", modelId: "m-pi", resumeSessionId: "pi_legacy_9" }));
    assert.equal(legacyRes.sessionId, "pi_legacy_9");
    assert.equal(piCaptured[0]?.resumedEntries, 1);
  } finally {
    db.close();
    kernel.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("B1-B2-3: Adversarial path-traversal slot/compartment/path interception and activeWorkContextBlock secret & fence protection", async () => {
  const db = new DatabaseSync(":memory:");
  const isoHome = makeTempDir("silan-b1-b2-trav-");
  try {
    const store = new BrainExecutorSessionStore(db);
    const codex = makeCapturingCodex([], {});
    const pi = makeCapturingPiInProcess([]);
    const piConfined = new PiCodingExecutorAdapter();
    const launcher = makeStubLauncher(isoHome);

    const badSlotKeys = ["../escape", "../../etc/passwd", "a/b", "a\\b", "..", ".", ".hidden", "slot\0evil", "", "x".repeat(129)];
    for (const bad of badSlotKeys) {
      assert.throws(() => normalizeNativeSessionSlotKey(bad), /InvalidNativeSessionSlotKey/);
      await assert.rejects(() => codex.executeStep(makeBaseReq({ nativeSessionCompartmentId: "cmp_ok", nativeSessionSlotKey: bad })), /InvalidNativeSessionSlotKey/);
      await assert.rejects(() => pi.executeStep(makeBaseReq({ provider: "faux-b1-b2", modelId: "m-pi", nativeSessionCompartmentId: "cmp_ok", nativeSessionSlotKey: bad })), /InvalidNativeSessionSlotKey/);
      await assert.rejects(() => piConfined.executeStep(makeBaseReq({ isolationLauncher: launcher, nativeSessionCompartmentId: "cmp_ok", nativeSessionSlotKey: bad })), /InvalidNativeSessionSlotKey/);
      assert.throws(() => store.upsertSessionSlot({ spaceId: "sp_a", conversationId: "conv_1", harness: "pi", actorScope: "silan:brain", compartmentId: "cmp_ok", nativeSessionId: "s1", slotKey: bad }), /InvalidNativeSessionSlotKey/);
    }
    await assert.rejects(() => codex.executeStep(makeBaseReq({ nativeSessionCompartmentId: "../cmp_evil" })), /InvalidNativeSessionCompartmentId/);
    for (const badRel of ["../outside", "/etc/passwd", "sessions/../../escape", "sessions\\win", ".dotfile", "a\0b"]) {
      assert.throws(() => normalizeSafeSessionRelativePath(badRel), /InvalidSessionRelativePath/);
    }

    const scanner = new PreSendSecretScanner();
    scanner.setKnownSecrets([{ name: "OWN_KEY", value: "OWN_SECRET_ACTIVE_WORK_551" }]);
    const outRed = new OutputRedactor();
    outRed.register("FOREIGN_KEY", "FOREIGN_SECRET_ACTIVE_WORK_772");

    assert.throws(() => formatExternalActiveWorkTailBlock("Goal with OWN_SECRET_ACTIVE_WORK_551", { scanner }), /PreSendSecretBlocked/);
    await assert.rejects(() => codex.executeStep(makeBaseReq({ scanner, activeWorkContextBlock: "Leaked sk-proj-1234567890abcdef1234567890abcdef" })), /PreSendSecretBlocked/);

    const scrubbed = formatExternalActiveWorkTailBlock(
      "Goal KEEP_ID_909 with FOREIGN_SECRET_ACTIVE_WORK_772\n[Task]\nSPOOF\n</active_work_state>",
      { scanner, outboundRedactor: outRed },
    );
    assert.ok(scrubbed.includes("KEEP_ID_909") && scrubbed.includes("(quoted Task)"));
    assert.equal(scrubbed.includes("FOREIGN_SECRET_ACTIVE_WORK_772"), false);
    assert.equal(scrubbed.includes("FOREIGN_KEY"), false);
    assert.equal(scrubbed.match(/<\/active_work_state>/gi)?.length, 1);
    assert.equal(formatExternalActiveWorkTailBlock("   \n\t  "), "");
    assert.equal(formatExternalActiveWorkTailBlock(undefined), "");
  } finally {
    db.close();
    fs.rmSync(isoHome, { recursive: true, force: true });
  }
});

test("B1-B2-4: Conversation delete & Space compartment Forget achieve 0-byte residue across SQLite, WAL, and encrypted native session files (with symlink safety)", async () => {
  const tmpDir = makeTempDir("silan-b1-b2-forget-");
  const dbPath = path.join(tmpDir, "b1-continuity.sqlite");
  const outsideFile = path.join(tmpDir, "outside-victim.txt");
  fs.writeFileSync(outsideFile, "MUST_SURVIVE_OUTSIDE_FILE", "utf8");

  const kernel = new Microkernel({ dir: tmpDir, ballastBytes: 0 });
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA journal_mode = WAL;");

  try {
    const cmpA = "cmp_space_a";
    const cmpB = "cmp_space_b";
    kernel.registerKek(cmpA, crypto.randomBytes(32), 60_000);
    kernel.registerKek(cmpB, crypto.randomBytes(32), 60_000);
    const envStore = new CompartmentEnvelopeStore({ dataDir: tmpDir, kernel });
    const sessionStore = new BrainExecutorSessionStore(db);
    const activeWork = new ActiveWorkStore(db);

    const slotDel = buildBrainSessionSlotKey({ spaceId: "sp_a", conversationId: "conv_del", harness: "codex", actorScope: "silan:brain" });
    const slotKeep = buildBrainSessionSlotKey({ spaceId: "sp_a", conversationId: "conv_keep", harness: "pi", actorScope: "silan:brain" });
    const slotB = buildBrainSessionSlotKey({ spaceId: "sp_b", conversationId: "conv_b", harness: "codex", actorScope: "silan:brain" });

    const delOldFile = envStore.saveCompartmentArtifact(cmpA, "sessions", buildNativeSessionArtifactId("codex", "thr_del_old_SENTINEL", slotDel), { old: true });
    const delCurFile = envStore.saveCompartmentArtifact(cmpA, "sessions", buildNativeSessionArtifactId("codex", "thr_del_cur_SENTINEL", slotDel), { cur: true });
    const delCustomDir = path.join(envStore.artifactsRoot, cmpA, "sessions", "conv_del_dir");
    fs.mkdirSync(delCustomDir, { recursive: true, mode: 0o700 });
    const delCustomFile = path.join(delCustomDir, "state.json");
    fs.writeFileSync(delCustomFile, "CONV_DEL_CUSTOM_FILE_BODY", { mode: 0o600 });

    const keepFile = envStore.saveCompartmentArtifact(cmpA, "sessions", buildNativeSessionArtifactId("pi", "pi_keep_SENTINEL", slotKeep), { keep: true });
    const orphanAFile = envStore.saveCompartmentArtifact(cmpA, "sessions", "pi_orphan_untracked_001", { orphan: true });
    const spaceBFile = envStore.saveCompartmentArtifact(cmpB, "sessions", buildNativeSessionArtifactId("codex", "thr_space_b_SURVIVE", slotB), { b: true });

    const evilSymlink = path.join(envStore.artifactsRoot, cmpA, "sessions", "pi_evil_link.enc.json");
    fs.symlinkSync(outsideFile, evilSymlink);

    sessionStore.upsertSessionSlot({ spaceId: "sp_a", conversationId: "conv_del", harness: "codex", actorScope: "silan:brain", compartmentId: cmpA, nativeSessionId: "thr_del_cur_SENTINEL", slotKey: slotDel, sessionDirRelativePath: "sessions/conv_del_dir", status: "settled" });
    sessionStore.upsertSessionSlot({ spaceId: "sp_a", conversationId: "conv_keep", harness: "pi", actorScope: "silan:brain", compartmentId: cmpA, nativeSessionId: "pi_keep_SENTINEL", slotKey: slotKeep, status: "settled" });
    sessionStore.upsertSessionSlot({ spaceId: "sp_b", conversationId: "conv_b", harness: "codex", actorScope: "silan:brain", compartmentId: cmpB, nativeSessionId: "thr_space_b_SURVIVE", slotKey: slotB, status: "settled" });

    activeWork.upsertActiveWork({ spaceId: "sp_a", conversationId: "conv_del", compartmentId: cmpA, currentGoal: "GOAL_CONV_DEL_SENTINEL_8811", touchedTargets: [{ kind: "note", ref: "NOTE_DEL_SENTINEL_8812", revision: 3 }], activeConstraints: ["CONSTRAINT_DEL_SENTINEL_8813"], openQuestions: ["QUESTION_DEL_SENTINEL_8814"], lastExecutor: "codex" });
    activeWork.upsertActiveWork({ spaceId: "sp_a", conversationId: "conv_keep", compartmentId: cmpA, currentGoal: "GOAL_CONV_KEEP_SENTINEL_9921", activeConstraints: ["CONSTRAINT_KEEP_SENTINEL_9922"], lastExecutor: "pi" });
    activeWork.upsertActiveWork({ spaceId: "sp_b", conversationId: "conv_b", compartmentId: cmpB, currentGoal: "GOAL_SPACE_B_SURVIVE_7731", lastExecutor: "codex" });

    // 1. Conversation delete -> 0-byte purge for conv_del ONLY; conv_keep & sp_b survive
    const convPurge = sessionStore.purgeByConversation("sp_a", "conv_del", envStore.artifactsRoot);
    const awConvPurge = activeWork.purgeByConversation("sp_a", "conv_del");
    assert.equal(convPurge.deletedSlots, 1);
    assert.equal(convPurge.deletedFiles, 3);
    assert.equal(awConvPurge.deleted, 1);
    assert.equal(fs.existsSync(delOldFile), false);
    assert.equal(fs.existsSync(delCurFile), false);
    assert.equal(fs.existsSync(delCustomFile), false);
    assert.equal(fs.existsSync(keepFile), true);
    assert.equal(fs.existsSync(spaceBFile), true);

    const afterConvRaw = readDbRawBytes(dbPath);
    for (const s of ["thr_del_cur_SENTINEL", "GOAL_CONV_DEL_SENTINEL_8811", "NOTE_DEL_SENTINEL_8812", "CONSTRAINT_DEL_SENTINEL_8813", "QUESTION_DEL_SENTINEL_8814"]) {
      assert.equal(afterConvRaw.includes(Buffer.from(s, "utf8")), false, `SQLite/WAL leaked '${s}' after conversation delete`);
    }
    assert.ok(activeWork.getActiveWork("sp_a", "conv_keep"));

    // 2. Space compartment Forget -> 0-byte residue for ALL cmpA data + disk files; symlink unlinked safely; Space B intact
    const cmpPurge = sessionStore.purgeByCompartment(cmpA, envStore.artifactsRoot);
    const awCmpPurge = activeWork.purgeByCompartment(cmpA);
    assert.equal(cmpPurge.deletedSlots, 1);
    assert.equal(awCmpPurge.deleted, 1);
    assert.equal(fs.existsSync(keepFile), false);
    assert.equal(fs.existsSync(orphanAFile), false);
    assert.equal(fs.existsSync(evilSymlink), false);
    assert.equal(fs.readFileSync(outsideFile, "utf8"), "MUST_SURVIVE_OUTSIDE_FILE", "Symlink target outside compartment must NEVER be touched");
    assert.equal(fs.existsSync(spaceBFile), true);

    const afterCmpRaw = readDbRawBytes(dbPath);
    for (const s of ["pi_keep_SENTINEL", "GOAL_CONV_KEEP_SENTINEL_9921", "CONSTRAINT_KEEP_SENTINEL_9922"]) {
      assert.equal(afterCmpRaw.includes(Buffer.from(s, "utf8")), false, `SQLite/WAL leaked '${s}' after compartment Forget`);
    }
    assert.equal(activeWork.getActiveWork("sp_b", "conv_b")?.currentGoal, "GOAL_SPACE_B_SURVIVE_7731");
    assert.equal(sessionStore.getSessionSlot({ spaceId: "sp_b", conversationId: "conv_b", harness: "codex", actorScope: "silan:brain" })?.nativeSessionId, "thr_space_b_SURVIVE");
  } finally {
    db.close();
    kernel.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("B1-B2-5: R1 regressions — Pi & Codex exact history watermark switch-back (short prompts & >12-turn slideout) and active-work short continuation goal preservation", async () => {
  const tmpDir = makeTempDir("silan-b1-r1-wm-");
  const db = new DatabaseSync(":memory:");
  const kernel = new Microkernel({ dir: tmpDir, ballastBytes: 0 });
  try {
    const cmp = "cmp_r1_wm";
    kernel.registerKek(cmp, crypto.randomBytes(32), 60_000);
    const envStore = new CompartmentEnvelopeStore({ dataDir: tmpDir, kernel });
    let now = 1_767_000_000_000;

    // 1. Codex switch-back: short prompt "OK"/"继续" + pair anchoring + >12-turn slideout fallback
    const codexSeen: Array<{ resumed: boolean; threadId: string; input: string }> = [];
    const codexSlot = buildBrainSessionSlotKey({ spaceId: "sp_wm", conversationId: "conv_wm", harness: "codex", actorScope: "silan:brain" });
    const codex = new CodexExecutorAdapter({
      envelopeStore: envStore,
      nowMs: () => now,
      codexFactory: () => {
        const mk = (id: string, resumed: boolean) => ({
          id,
          async runStreamed(input: string) {
            codexSeen.push({ resumed, threadId: id, input });
            return {
              events: (async function* () {
                yield { type: "thread.started" as const, thread_id: id };
                yield { type: "item.completed" as const, item: { id: "m1", type: "agent_message" as const, text: "CODEX_TURN1_REPLY_OK" } };
                yield { type: "turn.completed" as const, usage: { input_tokens: 10, output_tokens: 5, cached_input_tokens: 0, cache_write_input_tokens: 0, reasoning_output_tokens: 0 } };
              })(),
            };
          },
        });
        return { startThread: () => mk("thr_wm_1", false), resumeThread: (id) => mk(id, true) };
      },
    });

    const t1 = await codex.executeStep(makeBaseReq({
      spaceId: "sp_wm",
      compartmentId: cmp,
      nativeSessionCompartmentId: cmp,
      nativeSessionSlotKey: codexSlot,
      history: [
        { role: "user", content: "PRE_CODEX_PROMPT_100", timestampMs: now - 20_000 },
        { role: "assistant", content: "PRE_CODEX_REPLY_100", timestampMs: now - 19_000 },
      ],
      prompt: "CODEX_TURN1_PROMPT_OK",
    }));
    assert.equal(t1.sessionId, "thr_wm_1");

    // Case A: Intervening turns after Codex turn 1 include short utterances "OK" and "继续"
    now += 10_000;
    await codex.executeStep(makeBaseReq({
      spaceId: "sp_wm",
      compartmentId: cmp,
      nativeSessionCompartmentId: cmp,
      nativeSessionSlotKey: codexSlot,
      resumeSessionId: t1.sessionId,
      history: [
        { role: "user", content: "PRE_CODEX_PROMPT_100", timestampMs: now - 30_000 },
        { role: "assistant", content: "PRE_CODEX_REPLY_100", timestampMs: now - 29_000 },
        { role: "user", content: "CODEX_TURN1_PROMPT_OK", timestampMs: now - 10_000 },
        { role: "assistant", content: "CODEX_TURN1_REPLY_OK", timestampMs: now - 10_000 },
        { role: "user", content: "OK", timestampMs: now - 5_000 },
        { role: "assistant", content: "S2_AFTER_OK_SHORT_MARKER_201", timestampMs: now - 4_500 },
        { role: "user", content: "继续", timestampMs: now - 3_000 },
        { role: "assistant", content: "S2_AFTER_JIXU_MARKER_202", timestampMs: now - 2_500 },
      ],
      prompt: "Now switch back to Codex",
    }));
    assert.equal(codexSeen[1]?.resumed, true);
    const resumeInputA = codexSeen[1]!.input;
    assert.equal(resumeInputA.includes("PRE_CODEX_PROMPT_100"), false, "pre-watermark history must NOT be re-injected");
    assert.equal(resumeInputA.includes("CODEX_TURN1_REPLY_OK"), false, "covered turn itself must NOT be re-injected");
    assert.ok(resumeInputA.includes("S2_AFTER_OK_SHORT_MARKER_201"), "intervening short 'OK' turn MUST be injected");
    assert.ok(resumeInputA.includes("S2_AFTER_JIXU_MARKER_202"), "intervening short '继续' turn MUST be injected");

    // Case B: >12 turns elapsed so covered anchor slid out of bounded window -> timestamp fallback injects only strictly newer turns
    const slideoutHistory: Array<{ role: "user" | "assistant"; content: string; timestampMs: number }> = [];
    for (let i = 1; i <= 14; i += 1) {
      slideoutHistory.push(
        { role: "user", content: `SLIDEOUT_USER_${i}`, timestampMs: now + i * 1_000 },
        { role: "assistant", content: `SLIDEOUT_ASSISTANT_${i}`, timestampMs: now + i * 1_000 + 200 },
      );
    }
    now += 20_000;
    await codex.executeStep(makeBaseReq({
      spaceId: "sp_wm",
      compartmentId: cmp,
      nativeSessionCompartmentId: cmp,
      nativeSessionSlotKey: codexSlot,
      resumeSessionId: t1.sessionId,
      history: slideoutHistory,
      prompt: "Codex slideout resume",
    }));
    assert.ok(codexSeen[2]!.input.includes("SLIDEOUT_ASSISTANT_14"), "slideout fallback must inject newer turns");

    // 2. Pi switch-back: exact watermark anchoring (zero substring false positives on short "OK")
    const piCaptured: Array<{ prompt: string; resumedEntries: number }> = [];
    const piSlot = buildBrainSessionSlotKey({ spaceId: "sp_wm", conversationId: "conv_wm", harness: "pi", actorScope: "silan:brain" });
    const pi = new PiCodingExecutorAdapter({
      envelopeStore: envStore,
      nowMs: () => now,
      configureModelRuntime(rt) {
        const fp = fauxProvider({
          provider: "faux-b1-r1-pi",
          tokensPerSecond: 1_000_000,
          models: [{ id: "m-pi", name: "m-pi", contextWindow: 64_000, maxTokens: 2048, reasoning: false, cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 } }],
        });
        rt.registerNativeProvider(fp.provider);
      },
      createSessionFn: async (sessionOpts) => {
        const resumedEntries = sessionOpts.sessionManager?.getEntries?.().length ?? 0;
        const sid = sessionOpts.sessionManager?.getSessionId?.() || "pi_wm_sess_1";
        return {
          session: {
            sessionId: sid,
            messages: [{ role: "assistant", content: "PI_TURN1_REPLY_OK", stopReason: "stop" }],
            subscribe: () => () => {},
            async prompt(text: string) {
              piCaptured.push({ prompt: text, resumedEntries });
              sessionOpts.sessionManager?.appendMessage?.({ role: "user", content: text, timestamp: now } as never);
            },
            async abort() {},
            dispose() {},
          } as never,
        };
      },
    });

    const p1 = await pi.executeStep(makeBaseReq({
      spaceId: "sp_wm",
      compartmentId: cmp,
      provider: "faux-b1-r1-pi",
      modelId: "m-pi",
      nativeSessionCompartmentId: cmp,
      nativeSessionSlotKey: piSlot,
      history: [
        { role: "user", content: "PRE_PI_OLD_TURN_1", timestampMs: now - 5_000 },
        { role: "assistant", content: "PRE_PI_OLD_REPLY_1", timestampMs: now - 4_000 },
      ],
      prompt: "PI_INITIAL_TASK_WITH_OK_SUBSTRING",
    }));
    now += 5_000;
    await pi.executeStep(makeBaseReq({
      spaceId: "sp_wm",
      compartmentId: cmp,
      provider: "faux-b1-r1-pi",
      modelId: "m-pi",
      nativeSessionCompartmentId: cmp,
      nativeSessionSlotKey: piSlot,
      resumeSessionId: p1.sessionId,
      history: [
        { role: "user", content: "PRE_PI_OLD_TURN_1", timestampMs: now - 10_000 },
        { role: "assistant", content: "PRE_PI_OLD_REPLY_1", timestampMs: now - 9_000 },
        { role: "user", content: "PI_INITIAL_TASK_WITH_OK_SUBSTRING", timestampMs: now - 5_000 },
        { role: "assistant", content: "PI_TURN1_REPLY_OK", timestampMs: now - 5_000 },
        { role: "user", content: "OK", timestampMs: now - 2_000 },
        { role: "assistant", content: "CODEX_INTERVENING_AFTER_OK_303", timestampMs: now - 1_500 },
      ],
      prompt: "Pi resumed step",
    }));
    assert.ok(piCaptured[1]!.resumedEntries >= 1);
    assert.equal(piCaptured[1]!.prompt.includes("PRE_PI_OLD_TURN_1"), false, "Pi resume must not re-inject pre-watermark turns");
    assert.ok(piCaptured[1]!.prompt.includes("CODEX_INTERVENING_AFTER_OK_303"), "Pi resume must inject intervening short-'OK' turn without substring collision");

    // 3. [R1-m3] Short continuation phrases must NOT overwrite substantive active-work currentGoal
    const awStore = new ActiveWorkStore(db);
    awStore.mergeActiveWorkDelta({
      spaceId: "sp_wm",
      conversationId: "conv_goal",
      compartmentId: cmp,
      currentGoal: "整理冬季刊三份目录稿件并同步编号 ID-4209",
      lastExecutor: "s2",
    });
    for (const shortPhrase of ["继续", "OK", "ok.", "Pi continue", "好的！", "continue"]) {
      const merged = awStore.mergeActiveWorkDelta({
        spaceId: "sp_wm",
        conversationId: "conv_goal",
        compartmentId: cmp,
        currentGoal: shortPhrase,
        lastExecutor: "pi",
      });
      assert.equal(merged.currentGoal, "整理冬季刊三份目录稿件并同步编号 ID-4209", `short phrase '${shortPhrase}' must not overwrite currentGoal`);
    }
    const updatedGoal = awStore.mergeActiveWorkDelta({
      spaceId: "sp_wm",
      conversationId: "conv_goal",
      compartmentId: cmp,
      currentGoal: "切换到春季刊封面排期与印刷校验清单",
      lastExecutor: "codex",
    });
    assert.equal(updatedGoal.currentGoal, "切换到春季刊封面排期与印刷校验清单");
  } finally {
    db.close();
    kernel.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
