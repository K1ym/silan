import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createDaemon, type DaemonAuthContext } from "../apps/daemon/src/index.ts";
import {
  assertDelegationDepthAllowed,
  boundDelegationReturnPayload,
  buildDelegatedPromptWithUserWords,
  computeNextDelegationDepth,
  createDefaultDelegationModelPresetConfig,
  DEFAULT_DELEGATION_MODEL_PRESET_ENABLED,
  DELEGATION_RETURN_KEEP_HEAD_TOKENS,
  DELEGATION_RETURN_KEEP_TAIL_TOKENS,
  DELEGATION_RETURN_MAX_TOKENS,
  DELEGATION_USER_WORDS_CLOSE_TAG,
  DELEGATION_USER_WORDS_OPEN_TAG,
  DelegationDepthExceededError,
  estimateBilingualTokens,
  MAX_DELEGATION_DEPTH,
  resolveDelegationModelPreset,
} from "../apps/daemon/src/runtime/delegation-guard.ts";
import type { ExecutorPort, ExecutorStepRequest, ExecutorStepResult } from "../packages/ports/src/executor/index.ts";

function hasLoneSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

test("B1-GUARD-1: Hard lock 1 enforces MAX_DELEGATION_DEPTH = 1 and throws DelegationDepthExceededError at depth >= 2", () => {
  assert.equal(MAX_DELEGATION_DEPTH, 1);
  assert.equal(assertDelegationDepthAllowed(0), 0);
  assert.equal(assertDelegationDepthAllowed(1), 1);
  assert.equal(computeNextDelegationDepth(0), 1);
  assert.equal(computeNextDelegationDepth(), 1);

  assert.throws(
    () => assertDelegationDepthAllowed(2),
    (err: unknown) =>
      err instanceof DelegationDepthExceededError &&
      err.code === "DELEGATION_DEPTH_EXCEEDED" &&
      err.attemptedDepth === 2 &&
      err.maxDepth === 1,
  );
  assert.throws(
    () => computeNextDelegationDepth(1),
    (err: unknown) =>
      err instanceof DelegationDepthExceededError &&
      err.attemptedDepth === 2 &&
      err.maxDepth === 1,
  );
  assert.throws(() => assertDelegationDepthAllowed(5), DelegationDepthExceededError);

  for (const invalid of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => assertDelegationDepthAllowed(invalid), /InvalidDelegationDepth/);
  }
  assert.throws(() => computeNextDelegationDepth(-1), /InvalidDelegationDepth/);
});

test("B1-GUARD-2: Hard lock 2 deterministically appends verbatim user_words at the tail with zero paraphrasing", () => {
  const exactUserWords =
    "  请核对报价单 QT-2026-0418（不要改单价 120.50 元！）\n例外：仅本期账期用 Net-45，下期恢复 Net-30。  ";
  const activeWorkBlock = "Active Work (last: s2)\nGoal: Check QT-2026-0418\nConstraints:\n- Net-45 Q4 exception";

  const prompt = buildDelegatedPromptWithUserWords({
    coordinatorBrief: "Verify line items and summarize discrepancies.",
    userWords: exactUserWords,
    activeWorkBlock,
  });

  const briefIdx = prompt.indexOf("[Coordinator Brief]");
  const activeIdx = prompt.indexOf("Active Work (last: s2)");
  const userIdx = prompt.indexOf("[Original User Words — Verbatim]");
  const openIdx = prompt.indexOf(DELEGATION_USER_WORDS_OPEN_TAG);
  const closeIdx = prompt.lastIndexOf(DELEGATION_USER_WORDS_CLOSE_TAG);

  assert.ok(briefIdx === 0, "Coordinator brief should come first");
  assert.ok(activeIdx > briefIdx, "Active work block should follow brief");
  assert.ok(userIdx > activeIdx, "Verbatim user_words block must sit at the tail");
  assert.ok(openIdx > userIdx && closeIdx > openIdx);

  const extracted = prompt.slice(openIdx + DELEGATION_USER_WORDS_OPEN_TAG.length + 1, closeIdx - 1);
  assert.equal(extracted, exactUserWords, "user_words must be preserved byte-for-byte verbatim (including whitespace/punctuation)");
  assert.ok(prompt.endsWith(DELEGATION_USER_WORDS_CLOSE_TAG));

  const withoutActiveWork = buildDelegatedPromptWithUserWords({
    coordinatorBrief: "Check vendor receipt.",
    userWords: "Order #INV-9901 must stay unchanged.",
  });
  assert.ok(withoutActiveWork.includes("Order #INV-9901 must stay unchanged."));
  assert.equal(withoutActiveWork.includes("Active Work"), false);

  assert.throws(
    () => buildDelegatedPromptWithUserWords({ coordinatorBrief: "Brief", userWords: "   \n\t " }),
    /DelegationUserWordsRequired/,
  );
});

test("B1-GUARD-3: Hard lock 3 passes <=4,000 tokens untouched and truncates >4,000 tokens (English & Chinese/CJK) to ~800 head + ~800 tail + traceRef", () => {
  assert.equal(DELEGATION_RETURN_MAX_TOKENS, 4_000);
  assert.equal(DELEGATION_RETURN_KEEP_HEAD_TOKENS, 800);
  assert.equal(DELEGATION_RETURN_KEEP_TAIL_TOKENS, 800);

  // Under threshold: 100% untouched
  const shortContent = "Summary for order ORD-1001: 全部核对通过，无异常。";
  const untouched = boundDelegationReturnPayload({
    content: shortContent,
    traceRef: "trace://space/sp_a/turn/t_short",
  });
  assert.equal(untouched.truncated, false);
  assert.equal(untouched.content, shortContent);
  assert.equal(untouched.omittedTokens, 0);
  assert.equal(untouched.omittedChars, 0);
  assert.equal(untouched.traceRef, "trace://space/sp_a/turn/t_short");

  // Over threshold (English > 4,000 tokens: ~6,000 tokens = ~24,000 ASCII chars)
  const enHeadMarker = "HEAD_MARKER_INV_2026_001 ";
  const enMidMarker = "MIDDLE_DROPPED_SECTION_554433";
  const enTailMarker = " TAIL_MARKER_VERDICT_APPROVED_999";
  const enPayload =
    enHeadMarker +
    "a".repeat(10_000) +
    enMidMarker +
    "b".repeat(14_000) +
    enTailMarker;
  assert.ok(estimateBilingualTokens(enPayload) > 4_000);

  const enBounded = boundDelegationReturnPayload({
    content: enPayload,
    traceRef: "s2_trace_turn_en_401",
  });
  assert.equal(enBounded.truncated, true);
  assert.ok(enBounded.originalTokens > 4_000);
  assert.ok(enBounded.finalTokens < 4_000, `Bounded payload should be well below 4k tokens, got ${enBounded.finalTokens}`);
  assert.ok(enBounded.headTokens >= 795 && enBounded.headTokens <= 800, `Expected head ~800 tokens, got ${enBounded.headTokens}`);
  assert.ok(enBounded.tailTokens >= 795 && enBounded.tailTokens <= 800, `Expected tail ~800 tokens, got ${enBounded.tailTokens}`);
  assert.ok(enBounded.omittedTokens > 4_000);
  assert.ok(enBounded.omittedChars > 10_000);
  assert.ok(enBounded.content.startsWith(enHeadMarker));
  assert.ok(enBounded.content.endsWith(enTailMarker));
  assert.equal(enBounded.content.includes(enMidMarker), false, "Middle overflow section must be omitted");
  assert.ok(enBounded.content.includes("[Full Raw Trace Pointer: s2_trace_turn_en_401]"));
  assert.equal(hasLoneSurrogate(enBounded.content), false);

  // Over threshold (Chinese / CJK + emoji surrogate pairs near boundaries: > 5,000 tokens)
  const zhHeadMarker = "【开头关键标识：报价单QT-8899】";
  const zhMidMarker = "【中段超长原始明细_MID_DROP_7788】";
  const zhTailMarker = "【结尾最终结论：审批待确认_END_6677】";
  const zhPayload =
    zhHeadMarker +
    "甲乙丙丁🚀".repeat(500) +
    zhMidMarker +
    "戊己庚辛📄".repeat(700) +
    zhTailMarker;
  assert.ok(estimateBilingualTokens(zhPayload) > 4_000);

  const zhBounded = boundDelegationReturnPayload({
    content: zhPayload,
    traceRef: "s2_trace_turn_zh_402",
  });
  assert.equal(zhBounded.truncated, true);
  assert.ok(zhBounded.headTokens >= 795 && zhBounded.headTokens <= 800, `Expected CJK head ~800 tokens, got ${zhBounded.headTokens}`);
  assert.ok(zhBounded.tailTokens >= 795 && zhBounded.tailTokens <= 800, `Expected CJK tail ~800 tokens, got ${zhBounded.tailTokens}`);
  assert.ok(zhBounded.finalTokens < 2_000);
  assert.ok(zhBounded.content.startsWith(zhHeadMarker));
  assert.ok(zhBounded.content.endsWith(zhTailMarker));
  assert.equal(zhBounded.content.includes(zhMidMarker), false);
  assert.ok(zhBounded.content.includes("s2_trace_turn_zh_402"));
  assert.equal(hasLoneSurrogate(zhBounded.content), false, "Must never split UTF-16 surrogate pairs when slicing");

  // Validation failures fail closed
  assert.throws(() => boundDelegationReturnPayload({ content: "abc", traceRef: "   " }), /DelegationTraceRefRequired/);
  assert.throws(
    () => boundDelegationReturnPayload({ content: "abc", traceRef: "t1", maxTokens: 1000, keepHeadTokens: 600, keepTailTokens: 600 }),
    /InvalidDelegationKeepTokens/,
  );
});

test("B1-GUARD-4: Optional @Bot 90/10 model preset defaults to disabled, forces direct_single_task when K<=1, and splits coordinator/worker only when enabled && K>1", () => {
  const strongModel = { provider: "anthropic", modelId: "claude-opus-4-6" };
  const fastModel = { provider: "anthropic", modelId: "claude-haiku-4-5" };

  assert.equal(DEFAULT_DELEGATION_MODEL_PRESET_ENABLED, false);
  const defaultCfg = createDefaultDelegationModelPresetConfig({ strongModel, fastModel });
  assert.equal(defaultCfg.enabled, false);

  // Disabled by default (omitted or explicit false) -> direct_single_task even when K > 1
  for (const enabled of [undefined, false] as const) {
    const res = resolveDelegationModelPreset({
      enabled,
      taskFanoutCount: 4,
      role: "worker",
      strongModel,
      fastModel,
    });
    assert.deepEqual(res, {
      applied: false,
      mode: "direct_single_task",
      reason: "preset_disabled",
      selectedModel: strongModel,
    });
  }

  // Enabled, but K <= 1 (single task K=1, K=0, negative, NaN) -> forced direct_single_task
  for (const k of [1, 0, -2, Number.NaN]) {
    for (const role of ["coordinator", "worker"] as const) {
      const res = resolveDelegationModelPreset({
        enabled: true,
        taskFanoutCount: k,
        role,
        strongModel,
        fastModel,
      });
      assert.deepEqual(res, {
        applied: false,
        mode: "direct_single_task",
        reason: "single_task_fanout",
        selectedModel: strongModel,
      });
    }
  }

  // Enabled && K > 1 -> 90/10 split: strong coordinator + fast workers
  const coordRes = resolveDelegationModelPreset({
    enabled: true,
    taskFanoutCount: 3,
    role: "coordinator",
    strongModel,
    fastModel,
  });
  assert.deepEqual(coordRes, {
    applied: true,
    mode: "split_90_10",
    role: "coordinator",
    selectedModel: strongModel,
  });

  const workerRes = resolveDelegationModelPreset({
    enabled: true,
    taskFanoutCount: 3,
    role: "worker",
    strongModel,
    fastModel,
  });
  assert.deepEqual(workerRes, {
    applied: true,
    mode: "split_90_10",
    role: "worker",
    selectedModel: fastModel,
  });
});

test("B1-GUARD-5: R1 regression [R1-M2] — real HTTP /api/collaborations/:runId/step forwards delegation controls, applies 90/10 effective model before lease/spend/round CAS, and keeps single UTF-16-safe traceRef", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-b1-guard5-"));
  const seenReqs: Array<{ req: ExecutorStepRequest; observedKey: string | undefined }> = [];
  const emojiLongPayload =
    "HEAD_SURROGATE_MARKER_🚀 " +
    "中文字段与表情符号📄✨ ".repeat(3_500) +
    " TAIL_SURROGATE_MARKER_🎯";

  const mockExec: ExecutorPort = {
    capabilities: { harness: "model", supportsStreaming: false, supportsResume: false, supportsToolCalls: false, supportsStructuredOutput: true, requiresExternalBinary: false },
    async isAvailable() { return { available: true }; },
    async executeStep(req): Promise<ExecutorStepResult> {
      const secretName = req.provider === "openai" ? "OPENAI_API_KEY" : "ANTHROPIC_API_KEY";
      const observedKey = req.apiKey ?? (req.credentialLease ? Buffer.from(req.credentialLease.getBuffer(secretName)).toString("utf8") : undefined);
      seenReqs.push({ req, observedKey });
      return {
        text: emojiLongPayload,
        structuredPayload: { summary: emojiLongPayload, claims: ["c1"], evidence: [] },
        toolTranscripts: [],
        harness: "model",
        provider: req.provider,
        modelId: req.modelId,
        usage: { inputTokens: 100, outputTokens: 5_000, costUsd: 0.02, durationMs: 8 },
      };
    },
  };

  const token = "silan_guard5_owner_token_0123456789";
  const daemon = await createDaemon({
    dataDir: dir,
    port: 0,
    watchS2Assets: false,
    disableExternalHarnesses: true,
    extraExecutors: [mockExec],
    authenticator({ authorization }): DaemonAuthContext {
      return authorization === `Bearer ${token}` ? { ok: true, principal: "owner", isHuman: true } : { ok: false };
    },
  });
  t.after(async () => {
    try { await daemon.close(); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  const api = async (method: "GET" | "POST", route: string, body?: unknown) => {
    const res = await fetch(daemon.url + route, {
      method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, json: (await res.json()) as Record<string, unknown> };
  };

  assert.equal((await api("POST", "/api/spaces", { id: "sp_g5", name: "Guard5 Space" })).status, 201);
  // Register vault credentials ONLY for the fast worker provider to prove credential lease uses effectiveProvider (90/10) BEFORE dispatch!
  assert.equal((await api("POST", "/api/secrets", { name: "OPENAI_API_KEY", spaceId: "sp_g5", kind: "api_key", value: "sk-proj-fastworker1234567890abcdef" })).status, 201);
  assert.equal((await api("POST", "/api/secrets", { name: "ANTHROPIC_API_KEY", spaceId: "sp_g5", kind: "api_key", value: "sk-ant-strongcoord1234567890abcdef" })).status, 201);

  for (const [id, handle, defaultModel] of [
    ["bot_coord", "coord", "claude-opus-4-6"],
    ["bot_worker", "worker", "claude-sonnet-4-5"],
  ] as const) {
    assert.equal((await api("POST", "/api/bots", {
      id, name: id, handle, personaPrompt: `Specialist ${id}`,
      defaultHarness: "model", defaultProvider: "anthropic", defaultModel,
    })).status, 201);
    assert.equal((await api("POST", "/api/spaces/sp_g5/bots", { botId: id })).status, 201);
  }

  const created = await api("POST", "/api/spaces/sp_g5/collaborations", {
    goal: "EXACT_VERBATIM_GOAL_7711",
    participants: [
      { botId: "bot_coord", roleLabel: "Coordinator" },
      { botId: "bot_worker", roleLabel: "Worker" },
    ],
  });
  assert.equal(created.status, 201);
  const runId = (created.json.run as { id: string }).id;

  // 1. Real HTTP depth-2 rejection via route passthrough
  const depth2Res = await api("POST", `/api/collaborations/${runId}/step`, {
    synthesize: false,
    delegationDepth: 1,
    conversationId: "conv_g5",
  });
  assert.equal(depth2Res.status, 400);
  assert.equal(depth2Res.json.code, "DELEGATION_DEPTH_EXCEEDED");
  assert.equal(seenReqs.length, 0);

  // 2. Round 1 (Worker propose -> 90/10 fast model BEFORE lease/spend/round CAS) & Round 2 (Coordinator synthesize -> strong model)
  const preset = {
    enabled: true,
    strongModel: { provider: "anthropic", modelId: "claude-opus-4-6" },
    fastModel: { provider: "openai", modelId: "gpt-4o-mini" },
  };
  const step1 = await api("POST", `/api/collaborations/${runId}/step`, {
    synthesize: false,
    delegationDepth: 0,
    conversationId: "conv_g5",
    taskFanoutCount: 3,
    delegationModelPreset: preset,
  });
  assert.equal(step1.status, 200, JSON.stringify(step1.json));
  // Effective worker provider/model MUST be applied BEFORE credential lease, spend settlement, and round CAS!
  assert.equal(seenReqs[0]!.req.provider, "openai");
  assert.equal(seenReqs[0]!.req.modelId, "gpt-4o-mini");
  assert.equal(seenReqs[0]!.observedKey, "sk-proj-fastworker1234567890abcdef", "credential lease must resolve against effectiveProvider (openai), not bot default (anthropic)");
  const round1 = step1.json.round as { provider: string; modelId: string; summary: string };
  assert.equal(round1.provider, "openai");
  assert.equal(round1.modelId, "gpt-4o-mini");

  // Single non-duplicated trace pointer & zero lone surrogates!
  const ptr = `[Full Raw Trace Pointer: collaboration:${runId}:round:1]`;
  assert.equal(round1.summary.split(ptr).length - 1, 1, "trace pointer must appear exactly once");
  assert.ok(round1.summary.includes("HEAD_SURROGATE_MARKER_🚀"));
  assert.ok(round1.summary.includes("TAIL_SURROGATE_MARKER_🎯"));
  assert.equal(hasLoneSurrogate(round1.summary), false, "clamped summary must never split UTF-16 surrogate pairs");

  // Round 2 (position="synthesize" -> coordinator role uses strong model)
  const step2 = await api("POST", `/api/collaborations/${runId}/step`, {
    synthesize: true,
    position: "synthesize",
    delegationDepth: 0,
    conversationId: "conv_g5",
    taskFanoutCount: 3,
    delegationModelPreset: preset,
  });
  assert.equal(step2.status, 200, JSON.stringify(step2.json));
  assert.equal(seenReqs[1]!.req.provider, "anthropic");
  assert.equal(seenReqs[1]!.req.modelId, "claude-opus-4-6");
  assert.equal(seenReqs[1]!.observedKey, "sk-ant-strongcoord1234567890abcdef");
  const round2 = step2.json.round as { provider: string; modelId: string };
  assert.equal(round2.provider, "anthropic");
  assert.equal(round2.modelId, "claude-opus-4-6");

  // Spend ledger MUST record BOTH fast worker model and strong coordinator model!
  const spendEvents = daemon.store.getEventsAfter(0).events.filter((e) => e.type === "spend.recorded");
  assert.ok(spendEvents.some((e) => e.payload.provider === "openai" && e.payload.model === "gpt-4o-mini"), `expected fast model spend event, got ${JSON.stringify(spendEvents)}`);
  assert.ok(spendEvents.some((e) => e.payload.provider === "anthropic" && e.payload.model === "claude-opus-4-6"), `expected strong model spend event, got ${JSON.stringify(spendEvents)}`);
});
