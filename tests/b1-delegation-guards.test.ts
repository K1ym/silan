import assert from "node:assert/strict";
import test from "node:test";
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
