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
  type Context,
  type SystemMessage,
} from "@earendil-works/pi-ai";
import { createDaemon, type DaemonHandle } from "../apps/daemon/src/index.ts";
import { getPostTurnDistillDiagnostics } from "../apps/daemon/src/services/memory-wiki.ts";
import type {
  JudgedMemoryFact,
  PostTurnMemoryJudge,
  PostTurnMemoryJudgment,
} from "../packages/cognition/src/index.ts";

// Deterministic daemon pipeline tests for `postTurnMemoryJudge`.
// These tests inject explicit judge outcomes to verify persistence, TTL/expiration,
// cross-conversation pre-model context injection, static system-prefix isolation,
// echo-guard role boundaries, and fail-closed no-fallback behavior.
// Real semantic phrasing accuracy is covered separately by live-model blind evals.

// Local morning (09:00) so Day-1 +1h probes never cross local midnight in any timezone.
const T0 = new Date(2026, 4, 28, 9, 0, 0, 0).getTime();
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const NEUTRAL_REPLY = "好的，已收到。";

type JudgeOutcome = "succeeded" | "empty" | "rejected" | "failed" | "timed_out";

interface StoredMemoryView {
  readonly id: string;
  readonly layer: string;
  readonly content: string;
  readonly tags: string[];
  readonly validToMs: number | null;
}

function userFact(
  evidenceQuote: string,
  temporalScope: JudgedMemoryFact["temporalScope"],
  extra?: Pick<JudgedMemoryFact, "until" | "rationale">,
): JudgedMemoryFact {
  return { sourceRole: "user_prompt", evidenceQuote, temporalScope, ...extra };
}

function nextLocalMidnight(tsMs: number): number {
  const next = new Date(tsMs);
  next.setHours(24, 0, 0, 0);
  return next.getTime();
}

function includesAny(text: string, markers: readonly string[]): boolean {
  return markers.some((m) => text.includes(m));
}

function countWatermarks(daemon: DaemonHandle, compartmentId: string): number {
  const row = daemon.memoryStore
    .getDatabase()
    .prepare(`SELECT COUNT(*) AS c FROM ingest_watermarks WHERE compartment_id = ?`)
    .get(compartmentId) as { c: number };
  return Number(row.c);
}

const nextImmediate = () => new Promise<void>((resolve) => setImmediate(resolve));

async function waitUntil(predicate: () => boolean, label: string, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (let spins = 0; !predicate(); spins++) {
    if (Date.now() >= deadline) {
      throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label}`);
    }
    if (spins < 64) {
      await nextImmediate();
    } else {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 5);
        timer.unref?.();
      });
    }
  }
}

async function createHarness(
  t: test.TestContext,
  prefix: string,
  opts?: { readonly postTurnMemoryJudgeTimeoutMs?: number },
) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  let wallMs = T0;
  let bootMs = 100_000;
  const clock = {
    wallNowMs: () => wallMs,
    bootNowMs: () => bootMs,
    monoNowMs: () => bootMs,
  };
  const advanceTo = (targetMs: number) => {
    const delta = targetMs - wallMs;
    assert.ok(delta >= 0, "Clock must advance monotonically");
    wallMs += delta;
    bootMs += delta;
  };
  const advanceBy = (deltaMs: number) => advanceTo(wallMs + deltaMs);

  const faux = fauxProvider({
    api: "openai-responses",
    provider: "faux-mem-distill",
    models: [{ id: "faux-mem-v1", name: "Faux Mem v1", contextWindow: 128_000, maxTokens: 4096 }],
  });
  const models = createModels();
  models.setProvider(faux.provider);

  let activeJudge: PostTurnMemoryJudge | null = null;
  const daemon = await createDaemon({
    dataDir,
    host: "127.0.0.1",
    port: 0,
    models,
    defaultModel: { provider: faux.provider.id, modelId: "faux-mem-v1" },
    clock,
    kekTtlMs: 30 * DAY_MS,
    kekRenewalIntervalMs: 0,
    disableExternalHarnesses: true,
    watchS2Assets: false,
    postTurnMemoryJudge: async (input) => {
      const handler = activeJudge;
      activeJudge = null;
      assert.ok(handler !== null, `Unexpected unscripted judge call for prompt: ${input.userPrompt}`);
      return await handler(input);
    },
    ...(opts?.postTurnMemoryJudgeTimeoutMs !== undefined
      ? { postTurnMemoryJudgeTimeoutMs: opts.postTurnMemoryJudgeTimeoutMs }
      : {}),
  });

  t.after(async () => {
    try {
      await daemon.close();
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  async function api<T>(method: string, route: string, body?: unknown): Promise<T> {
    const res = await fetch(`${daemon.url}${route}`, {
      method,
      headers: {
        authorization: `Bearer ${daemon.authToken}`,
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const data = (await res.json()) as T;
    assert.ok(res.ok, `${method} ${route} failed (${res.status}): ${JSON.stringify(data)}`);
    return data;
  }

  async function createSpace(name: string): Promise<{ id: string; compartmentId: string }> {
    return (await api<{ space: { id: string; compartmentId: string } }>("POST", "/api/spaces", { name })).space;
  }

  async function listMemories(spaceId: string): Promise<StoredMemoryView[]> {
    return (
      (await api<{ entries?: StoredMemoryView[] }>("GET", `/api/memory?spaceId=${encodeURIComponent(spaceId)}`))
        .entries ?? []
    );
  }

  async function sendTurn(params: {
    spaceId: string;
    compartmentId: string;
    conversationId: string;
    prompt: string;
    assistantReply?: string;
    judge?: PostTurnMemoryJudge;
    expectOutcome?: JudgeOutcome;
  }): Promise<{ systemText: string; nonSystemText: string }> {
    const replyText = params.assistantReply ?? NEUTRAL_REPLY;
    const outcome: JudgeOutcome = params.expectOutcome ?? "empty";
    const judgeFn: PostTurnMemoryJudge = params.judge ?? (async () => ({ facts: [] }));
    const observedInputs: Parameters<PostTurnMemoryJudge>[0][] = [];

    let capturedCtx: Context | null = null;
    faux.setResponses([
      (ctx) => {
        capturedCtx = ctx;
        return fauxAssistantMessage([fauxText(replyText)]);
      },
    ]);
    activeJudge = async (input) => {
      observedInputs.push(input);
      return await judgeFn(input);
    };

    const wmBefore = countWatermarks(daemon, params.compartmentId);
    const diagBefore = getPostTurnDistillDiagnostics();
    try {
      const res = await api<{ mode: string; executedHarness: string }>("POST", "/api/runtime/turn", {
        spaceId: params.spaceId,
        conversationId: params.conversationId,
        prompt: params.prompt,
      });
      assert.equal(res.mode, "model");
      assert.equal(res.executedHarness, "s2");
      assert.ok(capturedCtx !== null, "Injected model must capture pre-model context");

      await waitUntil(
        () => {
          const d = getPostTurnDistillDiagnostics();
          if (d.judgeSucceeded > diagBefore.judgeSucceeded) {
            return outcome !== "succeeded" || countWatermarks(daemon, params.compartmentId) > wmBefore;
          }
          return (
            d.judgeEmpty > diagBefore.judgeEmpty ||
            d.judgeRejected > diagBefore.judgeRejected ||
            d.judgeFailed > diagBefore.judgeFailed ||
            d.judgeTimedOut > diagBefore.judgeTimedOut ||
            d.failedUnexpected > diagBefore.failedUnexpected
          );
        },
        `post-turn outcome '${outcome}'`,
      );
    } finally {
      activeJudge = null;
    }

    const diagAfter = getPostTurnDistillDiagnostics();
    assert.equal(diagAfter.failedUnexpected, diagBefore.failedUnexpected, "Unexpected post-turn distillation error");
    const outcomeField = {
      succeeded: "judgeSucceeded",
      empty: "judgeEmpty",
      rejected: "judgeRejected",
      failed: "judgeFailed",
      timed_out: "judgeTimedOut",
    }[outcome] as keyof typeof diagAfter;
    assert.equal(
      diagAfter[outcomeField],
      diagBefore[outcomeField] + 1,
      `Expected ${outcomeField} to increment for '${params.prompt}'`,
    );
    if (outcome !== "succeeded") {
      assert.equal(diagAfter.judgeSucceeded, diagBefore.judgeSucceeded, "Non-succeeded outcome must not also succeed");
      assert.equal(countWatermarks(daemon, params.compartmentId), wmBefore, "Non-succeeded outcome must not write watermark");
    }

    assert.equal(observedInputs.length, 1, "postTurnMemoryJudge must be invoked once for the turn");
    assert.equal(observedInputs[0]!.userPrompt, params.prompt);
    assert.equal(observedInputs[0]!.assistantReply, replyText);
    assert.equal(observedInputs[0]!.nowMs, wallMs);

    const ctx = capturedCtx as Context;
    return {
      systemText: JSON.stringify(ctx.messages.filter((m): m is SystemMessage => m.role === "system")),
      nonSystemText: JSON.stringify(ctx.messages.filter((m) => m.role !== "system")),
    };
  }

  return { daemon, advanceTo, advanceBy, createSpace, listMemories, sendTurn };
}

// ============================================================================
// 1. 14-day default exception expiry & static system-prefix isolation
// ============================================================================

test("Baseline + 14d exception persist separately, stay out of static system prefix, and expire exception after 14d", async (t) => {
  const h = await createHarness(t, "silan-mem-ttl-14d-");
  const space = await h.createSpace("刊物编辑时效");

  const judgment: PostTurnMemoryJudgment = {
    facts: [
      userFact("冬季刊封面一般用哑光纸，因为上一期在灯下反光。", "long_term_preference", {
        rationale: "因为上一期在灯下反光",
      }),
      userFact("这期例外改用亮光纸，下期恢复哑光纸。", "current_period_exception", { until: "default" }),
    ],
  };

  await h.sendTurn({
    spaceId: space.id,
    compartmentId: space.compartmentId,
    conversationId: "conv_ttl_1",
    prompt: "冬季刊封面一般用哑光纸，因为上一期在灯下反光。这期例外改用亮光纸，下期恢复哑光纸。",
    judge: async () => judgment,
    expectOutcome: "succeeded",
  });

  const memsT0 = await h.listMemories(space.id);
  const baseline = memsT0.find((m) => m.tags.includes("temporal:long_term_preference"));
  const exception = memsT0.find((m) => m.tags.includes("temporal:current_period_exception"));
  assert.ok(baseline && baseline.layer === "L1" && baseline.validToMs === null);
  assert.ok(baseline.content.includes("哑光纸") && baseline.content.includes("灯下反光"));
  assert.ok(exception && exception.layer === "L1" && exception.validToMs === T0 + 14 * DAY_MS);
  assert.ok(exception.content.includes("这期例外") && exception.content.includes("亮光纸"));

  h.advanceTo(T0 + HOUR_MS);
  const activeCtx = await h.sendTurn({
    spaceId: space.id,
    compartmentId: space.compartmentId,
    conversationId: "conv_ttl_2",
    prompt: "接着推进冬季刊封面。",
  });
  for (const marker of ["哑光纸", "灯下反光", "这期例外", "亮光纸", "下期恢复"]) {
    assert.ok(activeCtx.nonSystemText.includes(marker), `Fresh conversation must receive '${marker}'`);
  }
  assert.equal(activeCtx.systemText.includes("这期例外"), false, "Dynamic exception must stay out of static system prefix");

  h.advanceTo(T0 + 15 * DAY_MS);
  const memsExpired = await h.listMemories(space.id);
  const expiredCtx = await h.sendTurn({
    spaceId: space.id,
    compartmentId: space.compartmentId,
    conversationId: "conv_ttl_3",
    prompt: "开始筹备下一期封面。",
  });
  assert.ok(memsExpired.some((m) => m.validToMs === null && m.content.includes("哑光纸")));
  assert.equal(memsExpired.some((m) => includesAny(m.content, ["这期例外", "亮光纸"])), false);
  assert.ok(expiredCtx.nonSystemText.includes("哑光纸") && expiredCtx.nonSystemText.includes("灯下反光"));
  assert.equal(includesAny(expiredCtx.nonSystemText, ["这期例外", "亮光纸"]), false);
});

// ============================================================================
// 2. Short standalone preference bypasses legacy <8-char chitchat filter
// ============================================================================

test("Judge-accepted 5-char preference persists in L1 and reaches fresh conversation pre-model context", async (t) => {
  const h = await createHarness(t, "silan-mem-short-");
  const space = await h.createSpace("短句偏好");

  await h.sendTurn({
    spaceId: space.id,
    compartmentId: space.compartmentId,
    conversationId: "conv_short_1",
    prompt: "我不吃香菜。",
    judge: async (): Promise<PostTurnMemoryJudgment> => ({
      facts: [userFact("我不吃香菜。", "long_term_preference")],
    }),
    expectOutcome: "succeeded",
  });

  const mems = await h.listMemories(space.id);
  const entry = mems.find((m) => m.content.includes("香菜"));
  assert.ok(entry && entry.layer === "L1" && entry.validToMs === null);
  assert.ok(entry.tags.includes("temporal:long_term_preference"));

  h.advanceBy(HOUR_MS);
  const followupCtx = await h.sendTurn({
    spaceId: space.id,
    compartmentId: space.compartmentId,
    conversationId: "conv_short_2",
    prompt: "今晚订餐帮我选两道菜。",
  });
  assert.ok(followupCtx.nonSystemText.includes("香菜"));
});

// ============================================================================
// 3. Cross-day 3-turn echo guard: assistant_reply cannot launder 1-day exception into 14d
// ============================================================================

test("3-turn cross-day echo guard: mistaken assistant_reply 14d exception is rejected with no write, leaving only baseline after 2d", async (t) => {
  const h = await createHarness(t, "silan-mem-echo-");
  const space = await h.createSpace("助手复述例外防续命");
  const midnightMs = nextLocalMidnight(T0);

  // Turn 1 (Day 1): baseline preference + today-only exception.
  await h.sendTurn({
    spaceId: space.id,
    compartmentId: space.compartmentId,
    conversationId: "conv_echo_1",
    prompt: "平时我都坐靠窗，今天先坐过道，明天恢复靠窗。",
    judge: async (): Promise<PostTurnMemoryJudgment> => ({
      facts: [
        userFact("平时我都坐靠窗", "long_term_preference"),
        userFact("今天先坐过道，明天恢复靠窗。", "current_period_exception", { until: "next_local_day" }),
      ],
    }),
    expectOutcome: "succeeded",
  });

  const memsAfterT1 = await h.listMemories(space.id);
  const idsAfterT1 = memsAfterT1.map((m) => m.id).sort();
  assert.equal(memsAfterT1.length, 2);
  assert.equal(
    memsAfterT1.find((m) => m.tags.includes("temporal:current_period_exception"))?.validToMs,
    midnightMs,
  );

  // Turn 2 (Same day, fresh conversation): neutral user question; assistant restates today's exception;
  // simulated mistaken judge emits sourceRole='assistant_reply' current_period_exception (14d default).
  const echoedException = "今天按临时安排先坐过道，明天恢复靠窗。";
  h.advanceTo(T0 + HOUR_MS);
  const turn2Ctx = await h.sendTurn({
    spaceId: space.id,
    compartmentId: space.compartmentId,
    conversationId: "conv_echo_2",
    prompt: "帮我确认今天的航班选座。",
    assistantReply: `好的，${echoedException}`,
    judge: async (): Promise<PostTurnMemoryJudgment> => ({
      facts: [
        {
          sourceRole: "assistant_reply",
          evidenceQuote: echoedException,
          temporalScope: "current_period_exception",
          until: "default",
        },
      ],
    }),
    expectOutcome: "rejected",
  });
  assert.ok(turn2Ctx.nonSystemText.includes("靠窗") && turn2Ctx.nonSystemText.includes("过道"));

  const memsAfterT2 = await h.listMemories(space.id);
  assert.deepEqual(memsAfterT2.map((m) => m.id).sort(), idsAfterT1, "Rejected echo must not write new memory");
  assert.equal(
    memsAfterT2.some((m) => m.tags.includes("src:assistant_reply") || m.content.includes("临时安排")),
    false,
  );
  assert.equal(
    memsAfterT2.find((m) => m.tags.includes("temporal:current_period_exception"))?.validToMs,
    midnightMs,
  );

  // Turn 3 (2 days later, fresh conversation): DB and pre-model context retain only permanent baseline.
  h.advanceTo(T0 + 2 * DAY_MS);
  const memsDay3 = await h.listMemories(space.id);
  const turn3Ctx = await h.sendTurn({
    spaceId: space.id,
    compartmentId: space.compartmentId,
    conversationId: "conv_echo_3",
    prompt: "帮我订后天出差的机票选座。",
  });

  assert.equal(memsDay3.length, 1, `Expected only baseline on Day 3; got: ${JSON.stringify(memsDay3)}`);
  assert.equal(memsDay3[0]!.validToMs, null);
  assert.ok(memsDay3[0]!.tags.includes("temporal:long_term_preference") && memsDay3[0]!.content.includes("靠窗"));
  assert.equal(
    memsDay3.some((m) => includesAny(m.content, ["过道", "临时安排"]) || m.tags.includes("src:assistant_reply")),
    false,
  );
  assert.ok(turn3Ctx.nonSystemText.includes("靠窗"));
  assert.equal(includesAny(turn3Ctx.nonSystemText, ["过道", "临时安排"]), false);
});

// ============================================================================
// 4. Fail-closed no-fallback: empty, malformed, ungrounded, and throwing judge
// ============================================================================

test("Fail-closed no-fallback: empty, malformed, non-verbatim, and throwing judge persist nothing and leak nothing", async (t) => {
  const h = await createHarness(t, "silan-mem-fail-closed-");
  const strongCuePrompt = "冬季刊封面一般用哑光纸，绝不用亮光纸。这期例外改用亮光纸，下期恢复哑光纸。";

  const cases: readonly {
    readonly name: string;
    readonly outcome: JudgeOutcome;
    readonly judge: PostTurnMemoryJudge;
  }[] = [
    {
      name: "explicit empty verdict",
      outcome: "empty",
      judge: async () => ({ facts: [] }),
    },
    {
      name: "malformed non-JSON prose output",
      outcome: "rejected",
      judge: async () => "无法判断是否应该写入长期记忆",
    },
    {
      name: "undecidable non-schema object",
      outcome: "rejected",
      judge: async () => ({ status: "undecidable", reason: "ambiguous" }),
    },
    {
      name: "non-verbatim fabricated quote",
      outcome: "rejected",
      judge: async (): Promise<PostTurnMemoryJudgment> => ({
        facts: [userFact("完全不存在于原句的编造偏好", "long_term_preference")],
      }),
    },
    {
      name: "throwing judge provider error",
      outcome: "failed",
      judge: async () => {
        throw new Error("judge provider error");
      },
    },
  ];

  for (let i = 0; i < cases.length; i++) {
    const c = cases[i]!;
    const space = await h.createSpace(`不回退-${i}`);
    await h.sendTurn({
      spaceId: space.id,
      compartmentId: space.compartmentId,
      conversationId: `conv_fc_${i}_1`,
      prompt: strongCuePrompt,
      judge: c.judge,
      expectOutcome: c.outcome,
    });
    const mems = await h.listMemories(space.id);
    h.advanceBy(HOUR_MS);
    const followupCtx = await h.sendTurn({
      spaceId: space.id,
      compartmentId: space.compartmentId,
      conversationId: `conv_fc_${i}_2`,
      prompt: "帮我确认下期封面用纸。",
    });

    await t.test(`${c.name}: 0 memories stored and 0 leak into fresh conversation`, () => {
      assert.equal(mems.length, 0, `${c.name} must persist 0 memories; got: ${JSON.stringify(mems)}`);
      assert.equal(includesAny(followupCtx.nonSystemText, ["哑光纸", "亮光纸", "编造偏好"]), false);
    });
  }
});

// ============================================================================
// 5. Timeout fail-closed: no heuristic fallback and late resolution never persists
// ============================================================================

test("Timeout fail-closed: timed-out judge does not fall back and late valid resolution never persists", async (t) => {
  const h = await createHarness(t, "silan-mem-timeout-", { postTurnMemoryJudgeTimeoutMs: 25 });
  const space = await h.createSpace("超时迟到不落库");
  const prompt = "冬季刊封面一般用哑光纸，绝不用亮光纸。这期例外改用亮光纸，下期恢复哑光纸。";

  let resolveLate!: (value: PostTurnMemoryJudgment) => void;
  const latePromise = new Promise<PostTurnMemoryJudgment>((resolve) => {
    resolveLate = resolve;
  });

  const diagBefore = getPostTurnDistillDiagnostics();
  const wmBefore = countWatermarks(h.daemon, space.compartmentId);

  await h.sendTurn({
    spaceId: space.id,
    compartmentId: space.compartmentId,
    conversationId: "conv_timeout_1",
    prompt,
    judge: () => latePromise,
    expectOutcome: "timed_out",
  });
  assert.equal((await h.listMemories(space.id)).length, 0);

  // Resolve late with valid verbatim facts; timed-out call must be ignored completely.
  resolveLate({
    facts: [
      userFact("冬季刊封面一般用哑光纸，绝不用亮光纸。", "long_term_preference"),
      userFact("这期例外改用亮光纸，下期恢复哑光纸。", "current_period_exception", { until: "default" }),
    ],
  });
  await latePromise;
  await nextImmediate();

  h.advanceBy(HOUR_MS);
  const followupCtx = await h.sendTurn({
    spaceId: space.id,
    compartmentId: space.compartmentId,
    conversationId: "conv_timeout_2",
    prompt: "帮我确认下期封面用纸。",
  });

  const diagAfter = getPostTurnDistillDiagnostics();
  assert.equal(diagAfter.judgeSucceeded, diagBefore.judgeSucceeded);
  assert.equal(diagAfter.failedUnexpected, diagBefore.failedUnexpected);
  assert.equal(countWatermarks(h.daemon, space.compartmentId), wmBefore);
  assert.equal((await h.listMemories(space.id)).length, 0);
  assert.equal(includesAny(followupCtx.nonSystemText, ["哑光纸", "亮光纸"]), false);
});
