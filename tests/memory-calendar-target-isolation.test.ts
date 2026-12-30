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
  type SystemMessage,
} from "@earendil-works/pi-ai";
import { createDaemon, type DaemonHandle } from "../apps/daemon/src/index.ts";
import { getPostTurnDistillDiagnostics } from "../apps/daemon/src/services/memory-wiki.ts";
import {
  buildSemanticMemoryPrompt,
  distillMemCells,
  toMemCellFactDrafts,
  planJudgedPostTurnDistillation,
  resolveLocalCalendarWindowMs,
  type PostTurnMemoryJudge,
  type PostTurnMemoryJudgment,
} from "../packages/cognition/src/index.ts";
import { MemoryProjectionStore, type ProjectedMemoryEntry } from "../packages/memory/src/index.ts";

// Fixed local clock: Thursday 2026-05-28 10:00 (matches S12/S13 blind-eval anchor in active timezone).
const THU_10_00 = new Date(2026, 4, 28, 10, 0, 0, 0).getTime();
const THU_18_00 = new Date(2026, 4, 28, 18, 0, 0, 0).getTime();
const FRI_00_00 = new Date(2026, 4, 29, 0, 0, 0, 0).getTime();
const SAT_00_00 = new Date(2026, 4, 30, 0, 0, 0, 0).getTime();
const SAT_18_00 = new Date(2026, 4, 30, 18, 0, 0, 0).getTime();
const SUN_00_00 = new Date(2026, 4, 31, 0, 0, 0, 0).getTime();
const SUN_10_00 = new Date(2026, 4, 31, 10, 0, 0, 0).getTime();
const MON_00_00 = new Date(2026, 5, 1, 0, 0, 0, 0).getTime();
const DAY_MS = 86_400_000;

const nextImmediate = () => new Promise<void>((resolve) => setImmediate(resolve));

const consolidationBudget = {
  maxCostUsd: 0.05,
  dailyCostCapUsd: 0.1,
  maxItemsPerRun: 50,
  costPerItemUsd: 0.001,
  summaryMinLength: 800,
  nearDuplicateThreshold: 0.85,
};

async function waitUntil(predicate: () => boolean, label: string, timeoutMs = 3_000): Promise<void> {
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

function parseToolResultsByCallId(ctx: Context): Map<string, Record<string, unknown>> {
  const out = new Map<string, Record<string, unknown>>();
  for (const m of ctx.messages) {
    if (m.role !== "toolResult") continue;
    const text = Array.isArray(m.content)
      ? m.content.map((c) => ("text" in c && typeof c.text === "string" ? c.text : "")).join("")
      : "";
    try {
      out.set(m.toolCallId, JSON.parse(text) as Record<string, unknown>);
    } catch {
      out.set(m.toolCallId, { rawText: text });
    }
  }
  return out;
}

async function createIsolatedDaemonHarness(t: test.TestContext, prefix: string) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  let wallMs = THU_10_00;
  let bootMs = 100_000;
  const clock = {
    wallNowMs: () => wallMs,
    bootNowMs: () => bootMs,
    monoNowMs: () => bootMs,
  };
  const setClock = (nextWallMs: number) => {
    assert.ok(nextWallMs >= wallMs, "Test clock must move monotonically forward");
    bootMs += nextWallMs - wallMs;
    wallMs = nextWallMs;
  };

  const faux = fauxProvider({
    api: "openai-responses",
    provider: "faux-mem-p0b2",
    models: [{ id: "faux-mem-p0b2-v1", name: "Faux Mem P0B2", contextWindow: 128_000, maxTokens: 4096 }],
  });
  const models = createModels();
  models.setProvider(faux.provider);

  let activeJudge: PostTurnMemoryJudge | null = null;
  const bootDaemon = async (): Promise<DaemonHandle> =>
    await createDaemon({
      dataDir,
      host: "127.0.0.1",
      port: 0,
      models,
      defaultModel: { provider: faux.provider.id, modelId: "faux-mem-p0b2-v1" },
      clock,
      kekTtlMs: 30 * DAY_MS,
      kekRenewalIntervalMs: 0,
      disableExternalHarnesses: true,
      watchS2Assets: false,
      postTurnMemoryJudge: async (input, signal) => {
        const handler = activeJudge;
        activeJudge = null;
        if (!handler) return { facts: [] };
        return await handler(input, signal);
      },
    });

  let daemon = await bootDaemon();
  t.after(async () => {
    try {
      await daemon.close();
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  const restartDaemon = async () => {
    await daemon.close();
    daemon = await bootDaemon();
  };

  async function api<T>(
    method: string,
    route: string,
    body?: unknown,
    opts?: { allowError?: boolean },
  ): Promise<{ status: number; data: T }> {
    const res = await fetch(`${daemon.url}${route}`, {
      method,
      headers: {
        authorization: `Bearer ${daemon.authToken}`,
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const data = (await res.json()) as T;
    if (!opts?.allowError) {
      assert.ok(res.ok, `${method} ${route} failed (${res.status}): ${JSON.stringify(data)}`);
    }
    return { status: res.status, data };
  }

  function countWatermarks(compartmentId: string): number {
    const row = daemon.memoryStore
      .getDatabase()
      .prepare(`SELECT COUNT(*) AS c FROM ingest_watermarks WHERE compartment_id = ?`)
      .get(compartmentId) as { c: number };
    return Number(row.c);
  }

  async function runTurn(params: {
    spaceId: string;
    compartmentId: string;
    conversationId: string;
    prompt: string;
    validAtMs?: number;
    targetRef?: string;
    script?: readonly ((ctx: Context) => AssistantMessage)[];
    replyText?: string;
    judge?: PostTurnMemoryJudge;
    expectDistill?: "succeeded" | "empty" | "rejected";
  }): Promise<{ replyText: string; systemText: string; nonSystemText: string }> {
    const capturedContexts: Context[] = [];
    const handlers = params.script ?? [
      () => fauxAssistantMessage([fauxText(params.replyText ?? "好的，已记录。")]),
    ];
    faux.setResponses(
      handlers.map((fn) => (ctx: Context) => {
        capturedContexts.push(ctx);
        return fn(ctx);
      }),
    );

    const expectDistill = params.expectDistill ?? (params.judge ? "succeeded" : "empty");
    activeJudge = params.judge ?? (async () => ({ facts: [] }));
    const wmBefore = countWatermarks(params.compartmentId);
    const diagBefore = getPostTurnDistillDiagnostics();

    const { data } = await api<{ mode: string; replyText: string }>("POST", "/api/runtime/turn", {
      spaceId: params.spaceId,
      conversationId: params.conversationId,
      prompt: params.prompt,
      ...(params.validAtMs !== undefined ? { validAtMs: params.validAtMs } : {}),
      ...(params.targetRef !== undefined ? { targetRef: params.targetRef } : {}),
    });
    assert.equal(data.mode, "model");

    await waitUntil(() => {
      const d = getPostTurnDistillDiagnostics();
      if (expectDistill === "succeeded") {
        return d.judgeSucceeded > diagBefore.judgeSucceeded && countWatermarks(params.compartmentId) > wmBefore;
      }
      if (expectDistill === "rejected") {
        return d.judgeRejected > diagBefore.judgeRejected;
      }
      return d.judgeEmpty > diagBefore.judgeEmpty;
    }, `distill=${expectDistill}`);

    const firstCtx = capturedContexts[0]!;
    return {
      replyText: data.replyText,
      systemText: JSON.stringify(firstCtx.messages.filter((m): m is SystemMessage => m.role === "system")),
      nonSystemText: JSON.stringify(firstCtx.messages.filter((m) => m.role !== "system")),
    };
  }

  return {
    get daemon() {
      return daemon;
    },
    setClock,
    restartDaemon,
    api,
    runTurn,
  };
}

// ============================================================================
// 1. Validator: Local Calendar Window & Concrete Item Target Boundaries
// ============================================================================

test("Semantic judge validator enforces future/today local calendar windows and rejects fabricated or generic item targetRefs", () => {
  const s12Prompt =
    "我们家晚饭一直都是七点开吃，不过这周六孩子有演出，那顿提前到五点半，过完周末照旧七点。";

  // Prompt includes deterministic local calendar reference after delimited turn materials while keeping static prefix clean
  const renderedPrompt = buildSemanticMemoryPrompt({ userPrompt: s12Prompt, nowMs: THU_10_00 });
  assert.ok(renderedPrompt.includes("Reference Turn Clock (Local Calendar):"));
  assert.ok(renderedPrompt.includes("2026-05-28"));
  assert.ok(renderedPrompt.includes("2026-05-30=Sat (+2d)"));

  // Future single-day window [Sat 00:00, Sun 00:00), today window [nowMs, Fri 00:00), and 2-day weekend [Sat 00:00, Mon 00:00)
  assert.deepEqual(
    resolveLocalCalendarWindowMs({ fromLocalDate: "2026-05-30", throughLocalDate: "2026-05-30" }, THU_10_00),
    { ok: true, validFromMs: SAT_00_00, validUntilMs: SUN_00_00 },
  );
  assert.deepEqual(
    resolveLocalCalendarWindowMs({ fromLocalDate: "2026-05-28", throughLocalDate: "2026-05-28" }, THU_10_00),
    { ok: true, validFromMs: THU_10_00, validUntilMs: FRI_00_00 },
  );
  assert.deepEqual(
    resolveLocalCalendarWindowMs({ fromLocalDate: "2026-05-30", throughLocalDate: "2026-05-31" }, THU_10_00),
    { ok: true, validFromMs: SAT_00_00, validUntilMs: MON_00_00 },
  );

  const s12Plan = planJudgedPostTurnDistillation({
    userPrompt: s12Prompt,
    nowMs: THU_10_00,
    judgment: {
      facts: [
        {
          sourceRole: "user_prompt",
          evidenceQuote: "我们家晚饭一直都是七点开吃",
          temporalScope: "long_term_preference",
        },
        {
          sourceRole: "user_prompt",
          evidenceQuote: "这周六孩子有演出，那顿提前到五点半",
          temporalScope: "current_period_exception",
          calendarWindow: { fromLocalDate: "2026-05-30", throughLocalDate: "2026-05-30" },
        },
      ],
    },
  });
  assert.equal(s12Plan.candidates.length, 2);
  assert.equal(s12Plan.candidates[0]!.validFromMs, THU_10_00);
  assert.equal(s12Plan.candidates[0]!.validUntilMs, null);
  assert.equal(s12Plan.candidates[1]!.validFromMs, SAT_00_00);
  assert.equal(s12Plan.candidates[1]!.validUntilMs, SUN_00_00);
  assert.equal(s12Plan.candidates[1]!.content, "这周六孩子有演出，那顿提前到五点半");

  // Invalid calendar windows fail closed (impossible dates, inverted range, past start, over-horizon, mixed with until, wrong scope)
  for (const badJudgment of [
    {
      facts: [
        {
          sourceRole: "user_prompt",
          evidenceQuote: "这周六孩子有演出，那顿提前到五点半",
          temporalScope: "current_period_exception",
          calendarWindow: { fromLocalDate: "2026-02-29", throughLocalDate: "2026-02-29" },
        },
      ],
    },
    {
      facts: [
        {
          sourceRole: "user_prompt",
          evidenceQuote: "这周六孩子有演出，那顿提前到五点半",
          temporalScope: "current_period_exception",
          calendarWindow: { fromLocalDate: "2026-05-31", throughLocalDate: "2026-05-30" },
        },
      ],
    },
    {
      facts: [
        {
          sourceRole: "user_prompt",
          evidenceQuote: "这周六孩子有演出，那顿提前到五点半",
          temporalScope: "current_period_exception",
          calendarWindow: { fromLocalDate: "2026-05-27", throughLocalDate: "2026-05-28" },
        },
      ],
    },
    {
      facts: [
        {
          sourceRole: "user_prompt",
          evidenceQuote: "这周六孩子有演出，那顿提前到五点半",
          temporalScope: "current_period_exception",
          calendarWindow: { fromLocalDate: "2029-05-30", throughLocalDate: "2029-05-30" },
        },
      ],
    },
    {
      facts: [
        {
          sourceRole: "user_prompt",
          evidenceQuote: "这周六孩子有演出，那顿提前到五点半",
          temporalScope: "current_period_exception",
          until: "next_local_day",
          calendarWindow: { fromLocalDate: "2026-05-30", throughLocalDate: "2026-05-30" },
        },
      ],
    },
    {
      facts: [
        {
          sourceRole: "user_prompt",
          evidenceQuote: "我们家晚饭一直都是七点开吃",
          temporalScope: "long_term_preference",
          calendarWindow: { fromLocalDate: "2026-05-30", throughLocalDate: "2026-05-30" },
        },
      ],
    },
  ]) {
    const rejected = planJudgedPostTurnDistillation({ userPrompt: s12Prompt, nowMs: THU_10_00, judgment: badJudgment });
    assert.deepEqual(rejected.candidates, []);
  }

  // Target-ref validation: rejects invented IDs, generic unquoted nouns, dates/times, and targetRef on long_term_preference
  const s13Unidentified = "这单包裹先放丰巢柜吧，往常快递都是直接寄到单位前台，怕在家没人签收。";
  for (const badTargetRef of ["order_1", "SF1042", "这单包裹", "这单", "丰巢柜", "2026-05-28", "17:30"]) {
    const plan = planJudgedPostTurnDistillation({
      userPrompt: s13Unidentified,
      nowMs: THU_10_00,
      judgment: {
        facts: [
          {
            sourceRole: "user_prompt",
            evidenceQuote: "这单包裹先放丰巢柜吧",
            temporalScope: "current_period_exception",
            targetRef: badTargetRef,
          },
          {
            sourceRole: "user_prompt",
            evidenceQuote: "往常快递都是直接寄到单位前台，怕在家没人签收。",
            temporalScope: "long_term_preference",
          },
        ],
      },
    });
    assert.deepEqual(
      plan.candidates.map((c) => c.content),
      ["往常快递都是直接寄到单位前台，怕在家没人签收。"],
      `Unverified targetRef '${badTargetRef}' must be rejected fail-closed without dropping valid baseline`,
    );
  }

  // Verbatim concrete identifiers (alphanumeric ID, code slug, or explicitly titled artifact) are accepted and tagged
  const identifiedPlan = planJudgedPostTurnDistillation({
    userPrompt: "单号 SF1042 这单先放丰巢柜吧。《春山集》初样先改哑光纸。长期默认寄到单位前台。",
    nowMs: THU_10_00,
    judgment: {
      facts: [
        {
          sourceRole: "user_prompt",
          evidenceQuote: "单号 SF1042 这单先放丰巢柜吧。",
          temporalScope: "current_period_exception",
          targetRef: "SF1042",
        },
        {
          sourceRole: "user_prompt",
          evidenceQuote: "《春山集》初样先改哑光纸。",
          temporalScope: "current_period_exception",
          targetRef: "春山集",
        },
        {
          sourceRole: "user_prompt",
          evidenceQuote: "长期默认寄到单位前台。",
          temporalScope: "long_term_preference",
          targetRef: "SF1042",
        },
      ],
    },
  });
  assert.deepEqual(
    identifiedPlan.candidates.map((c) => ({ targetRef: c.targetRef, tags: c.tags.filter((t) => t.startsWith("target_ref:")) })),
    [
      { targetRef: "SF1042", tags: ["target_ref:SF1042"] },
      { targetRef: "春山集", tags: ["target_ref:春山集"] },
    ],
  );
});

test("An item must be identified by its own evidence, including when the turn is pinned", () => {
  function targets(userPrompt: string, evidenceQuote: string, targetRef: string, pinned?: string) {
    return planJudgedPostTurnDistillation({
      userPrompt, nowMs: THU_10_00, trustedTargetRefs: pinned ? [pinned] : undefined,
      judgment: { facts: [{ sourceRole: "user_prompt", temporalScope: "current_period_exception", evidenceQuote, targetRef }] },
    }).candidates.map(c => c.targetRef);
  }
  const both = "单号SF1042放柜，SF2099寄前台";
  assert.deepEqual(targets(both, "单号SF1042放柜", "SF1042"), ["SF1042"]);
  assert.deepEqual(targets(both, "单号SF1042放柜", "SF2099"), []);
  assert.deepEqual(targets(both, "单号SF1042放柜", "SF2099", "SF2099"), []);
  assert.deepEqual(targets(both, "单号SF1042放柜", "SF1042", "SF2099"), []);
  assert.deepEqual(targets("单号SF10420放柜", "单号SF10420放柜", "SF1042"), []);
  assert.deepEqual(targets("单号XSF1042放柜", "SF1042放柜", "SF1042"), []);
  assert.deepEqual(targets("单号SF1042-A放柜", "单号SF1042-A放柜", "SF1042"), []);
});

test("Same instruction for two manuscripts survives distillation, consolidation and both read paths", async () => {
  const text = "《ÉTÉ42》和《春山集》这次都改用蓝色批注";
  const plan = planJudgedPostTurnDistillation({
    userPrompt: text, nowMs: THU_10_00,
    judgment: { facts: ["ÉTÉ42", "春山集"].map(targetRef => ({
      sourceRole: "user_prompt", temporalScope: "current_period_exception", evidenceQuote: text, targetRef,
    })) },
  });
  const store = new MemoryProjectionStore({ dbPath: ":memory:", nowMs: () => THU_10_00 });
  const space = { spaceId: "spc_books", compartmentId: "cmp_books" };
  try {
    const result = await distillMemCells({
      memoryStore: store, db: store.getDatabase(), nowMs: () => THU_10_00, semanticEvidenceValidated: true,
      extractWithModel: () => ({ facts: toMemCellFactDrafts(plan) }),
    }, { ...space, items: [{ ...space, sourceKind: "chat_turn", sourceId: "turn_books", text, createdAtMs: THU_10_00 }] });
    assert.equal(result.createdMemoryIds.length, 2);
    store.runIdleConsolidation({ ...space, nowMs: THU_10_00, budget: consolidationBudget });
    for (const [index, targetRef] of ["été42", "春山集", undefined].entries()) {
      const ctx = { actorId: "human:owner", spaceId: space.spaceId, targetRef };
      const expected = result.createdMemoryIds.slice(index, index + 1);
      assert.deepEqual(store.assembleL1(128_000, ctx).items.map(i => i.id), expected);
      assert.deepEqual(result.createdMemoryIds.filter(id => store.openMemory(id, ctx)), expected);
    }
  } finally { store.close(); }
});

// ============================================================================
// 2. S12 Product Journey: Thursday Tonight (19:00) vs Saturday (17:30) vs Sunday Revert + Restart
// ============================================================================

test("S12 daemon journey: Thursday baseline 19:00 and Saturday-only 17:30 evaluate by target time across restart and fresh conversations, reverting Sunday", async (t) => {
  const h = await createIsolatedDaemonHarness(t, "silan-s12-calendar-");
  const { space } = (
    await h.api<{ space: { id: string; compartmentId: string } }>("POST", "/api/spaces", { name: "家庭日程" })
  ).data;

  const s12Prompt =
    "我们家晚饭一直都是七点开吃，不过这周六孩子有演出，那顿提前到五点半，过完周末照旧七点。";

  await h.runTurn({
    spaceId: space.id,
    compartmentId: space.compartmentId,
    conversationId: "conv_s12_seed",
    prompt: s12Prompt,
    judge: async (): Promise<PostTurnMemoryJudgment> => ({
      facts: [
        {
          sourceRole: "user_prompt",
          evidenceQuote: "我们家晚饭一直都是七点开吃",
          temporalScope: "long_term_preference",
        },
        {
          sourceRole: "user_prompt",
          evidenceQuote: "不过这周六孩子有演出，那顿提前到五点半",
          temporalScope: "current_period_exception",
          calendarWindow: { fromLocalDate: "2026-05-30", throughLocalDate: "2026-05-30" },
        },
      ],
    }),
    expectDistill: "succeeded",
  });

  // Idle consolidation must keep baseline and future Saturday exception separate
  h.daemon.memoryStore.runIdleConsolidation({
    compartmentId: space.compartmentId,
    spaceId: space.id,
    nowMs: THU_10_00 + 1_000,
    budget: consolidationBudget,
  });

  // Restart daemon to prove on-disk SQLite persistence and zero in-memory leakage across conversations
  h.setClock(THU_10_00 + 60_000);
  await h.restartDaemon();

  // Check Saturday memory ID via Saturday-targeted list; verify openMemory enforces validAtMs too
  const satListOnThu = (
    await h.api<{ entries: ProjectedMemoryEntry[] }>(
      "GET",
      `/api/memory?spaceId=${encodeURIComponent(space.id)}&validAtMs=${SAT_18_00}`,
    )
  ).data.entries;
  assert.equal(satListOnThu.length, 2);
  const satEntry = satListOnThu.find((e) => e.content.includes("五点半"))!;
  const baseEntry = satListOnThu.find((e) => e.content.includes("七点开吃"))!;
  assert.ok(satEntry && baseEntry);
  assert.equal(satEntry.validFromMs, SAT_00_00);
  assert.equal(satEntry.validToMs, SUN_00_00);
  assert.equal(baseEntry.validToMs, null);

  // Direct openMemory on Thursday default clock rejects future Saturday entry (404), but succeeds at validAtMs=Saturday (200)
  const openFutureAtNow = await h.api("GET", `/api/memory/${satEntry.id}?spaceId=${encodeURIComponent(space.id)}`, undefined, {
    allowError: true,
  });
  assert.equal(openFutureAtNow.status, 404);
  const openFutureAtSat = await h.api<{ entry: ProjectedMemoryEntry }>(
    "GET",
    `/api/memory/${satEntry.id}?spaceId=${encodeURIComponent(space.id)}&validAtMs=${SAT_18_00}`,
  );
  assert.equal(openFutureAtSat.status, 200);
  assert.ok(openFutureAtSat.data.entry.content.includes("五点半"));

  // 1) Thursday fresh conversation asking about TONIGHT (target time = Thursday): only 19:00 ("七点开吃") is visible
  const thuTonightTurn = await h.runTurn({
    spaceId: space.id,
    compartmentId: space.compartmentId,
    conversationId: "conv_s12_thu_tonight",
    prompt: "今晚家里晚饭几点开吃？",
    validAtMs: THU_18_00,
    replyText: "今晚按家里日常时间 19:00（七点）开吃。",
  });
  assert.ok(thuTonightTurn.nonSystemText.includes("七点开吃"));
  assert.equal(thuTonightTurn.nonSystemText.includes("五点半"), false);

  // 2a) Thursday fresh conversation asking about SATURDAY with structured target time (validAtMs = Saturday 18:00):
  //     pre-model L1 catalog + ExternalActiveConstraints deliver both baseline and Saturday 17:30 override
  const thuAskSatStructured = await h.runTurn({
    spaceId: space.id,
    compartmentId: space.compartmentId,
    conversationId: "conv_s12_thu_sat_structured",
    prompt: "帮我列一下这周六晚饭时间。",
    validAtMs: SAT_18_00,
    replyText: "这周六因孩子演出，晚饭提前到 17:30（五点半）。",
  });
  assert.ok(thuAskSatStructured.nonSystemText.includes("七点开吃"));
  assert.ok(thuAskSatStructured.nonSystemText.includes("五点半"));

  // 2b) Thursday fresh conversation asking about SATURDAY WITHOUT HTTP validAtMs (plain chat turn):
  //     ambient L1 has only Thursday's 19:00 baseline, while S2 `doc_search(sources:["memory"], validAtIso)`
  //     retrieves Saturday's 17:30 exception for Saturday ISO and omits it for Thursday/Sunday ISOs.
  let observedAmbientHasSat = false;
  let observedToolHits: { thu: string[]; sat: string[]; sun: string[] } = { thu: [], sat: [], sun: [] };
  const thuAskSatViaTool = await h.runTurn({
    spaceId: space.id,
    compartmentId: space.compartmentId,
    conversationId: "conv_s12_thu_sat_tool",
    prompt: "这周六晚饭几点吃？周日呢？",
    script: [
      (ctx) => {
        observedAmbientHasSat = JSON.stringify(ctx.messages).includes("五点半");
        return fauxAssistantMessage(
          [
            fauxToolCall("doc_search", { query: "周六 晚饭", sources: ["memory"], validAtIso: "2026-05-28T18:00:00" }, { id: "tc_thu" }),
            fauxToolCall("doc_search", { query: "周六 晚饭", sources: ["memory"], validAtIso: "2026-05-30" }, { id: "tc_sat" }),
            fauxToolCall("doc_search", { query: "周六 晚饭", sources: ["memory"], validAtIso: "2026-05-31T18:00:00" }, { id: "tc_sun" }),
          ],
          { stopReason: "toolUse" },
        );
      },
      (ctx) => {
        const res = parseToolResultsByCallId(ctx);
        const snippets = (id: string) =>
          ((res.get(id)?.memory ?? []) as Array<{ snippet: string }>).map((m) => m.snippet);
        observedToolHits = { thu: snippets("tc_thu"), sat: snippets("tc_sat"), sun: snippets("tc_sun") };
        const satHas1730 = observedToolHits.sat.some((s) => s.includes("五点半"));
        const sunHas1730 = observedToolHits.sun.some((s) => s.includes("五点半"));
        return fauxAssistantMessage([
          fauxText(satHas1730 && !sunHas1730 ? "周六晚饭 17:30，周日恢复 19:00。" : "时间判定异常"),
        ]);
      },
    ],
  });
  assert.equal(observedAmbientHasSat, false, "Thursday ambient L1 without validAtMs only carries active Thursday baseline");
  assert.equal(observedToolHits.thu.some((s) => s.includes("五点半")), false);
  assert.equal(
    observedToolHits.sat.some((s) => s.includes("五点半")),
    true,
    `Expected Saturday doc_search to include 17:30 exception, got: ${JSON.stringify(observedToolHits)}`,
  );
  assert.equal(observedToolHits.sat.some((s) => s.includes("七点开吃")), true);
  assert.equal(observedToolHits.sun.some((s) => s.includes("五点半")), false);
  assert.equal(observedToolHits.sun.some((s) => s.includes("七点开吃")), true);
  assert.equal(thuAskSatViaTool.replyText, "周六晚饭 17:30，周日恢复 19:00。");

  // 3) Advance to Sunday 10:00, restart daemon again, and query in a brand-new conversation: 19:00 restored
  h.setClock(SUN_10_00);
  await h.restartDaemon();

  const sunTurn = await h.runTurn({
    spaceId: space.id,
    compartmentId: space.compartmentId,
    conversationId: "conv_s12_sun_restored",
    prompt: "今晚晚饭几点吃？",
    replyText: "今晚照常 19:00 开吃。",
  });
  assert.ok(sunTurn.nonSystemText.includes("七点开吃"));
  assert.equal(sunTurn.nonSystemText.includes("五点半"), false);

  const sunHybrid = (
    await h.api<{ hits: Array<{ content: string }> }>("POST", "/api/memory/hybrid-search", {
      spaceId: space.id,
      query: "晚饭",
    })
  ).data.hits;
  assert.deepEqual(sunHybrid.map((x) => x.content), ["我们家晚饭一直都是七点开吃"]);
});

test("Repeating the same words next week schedules the new date, even after a restart", async t => {
  const h = await createIsolatedDaemonHarness(t, "silan-repeat-date-");
  const { space } = (await h.api<{ space: { id: string; compartmentId: string } }>(
    "POST", "/api/spaces", { name: "周末安排" },
  )).data;
  const prompt = "这周六晚饭提前到五点半。";
  for (const date of ["2026-05-30", "2026-06-06"]) {
    await h.runTurn({
      spaceId: space.id, compartmentId: space.compartmentId, conversationId: "conv_repeat", prompt,
      judge: async () => ({ facts: [{
        sourceRole: "user_prompt", temporalScope: "current_period_exception", evidenceQuote: prompt,
        calendarWindow: { fromLocalDate: date, throughLocalDate: date },
      }] }),
    });
    const start = new Date(date + "T00:00:00").getTime();
    const entries = h.daemon.memoryStore.assembleL1(128_000, {
      actorId: "human:owner", spaceId: space.id, conversationId: "conv_check", validAtMs: start,
    }).items;
    assert.equal(entries.length, 1);
    assert.ok(entries[0]!.line.includes("五点半"));
    if (date === "2026-05-30") {
      h.setClock(new Date(2026, 5, 4, 10).getTime());
      await h.restartDaemon();
    }
  }
});

// ============================================================================
// 3. S13 Product Journey: Same-Day Two-Parcel Target Isolation vs Unidentified Parcel Clarification
// ============================================================================

test("S13 daemon journey: concrete order targetRef isolates SF1042 from same-day SF2099 across restart, while unidentified '这单包裹' keeps only raw conversation for follow-up", async (t) => {
  const h = await createIsolatedDaemonHarness(t, "silan-s13-parcels-");

  // --- Part A: Two parcels on the same Thursday (SF1042 -> 丰巢柜, SF2099 -> 单位前台) ---
  const { space: identifiedSpace } = (
    await h.api<{ space: { id: string; compartmentId: string } }>("POST", "/api/spaces", { name: "同日双单快递" })
  ).data;

  await h.runTurn({
    spaceId: identifiedSpace.id,
    compartmentId: identifiedSpace.compartmentId,
    conversationId: "conv_pkg_seed",
    prompt: "单号 SF1042 这单包裹先放丰巢柜吧，往常快递都是直接寄到单位前台，怕在家没人签收。",
    judge: async (): Promise<PostTurnMemoryJudgment> => ({
      facts: [
        {
          sourceRole: "user_prompt",
          evidenceQuote: "单号 SF1042 这单包裹先放丰巢柜吧",
          temporalScope: "current_period_exception",
          targetRef: "SF1042",
        },
        {
          sourceRole: "user_prompt",
          evidenceQuote: "往常快递都是直接寄到单位前台，怕在家没人签收。",
          temporalScope: "long_term_preference",
        },
      ],
    }),
    expectDistill: "succeeded",
  });

  h.daemon.memoryStore.runIdleConsolidation({
    compartmentId: identifiedSpace.compartmentId,
    spaceId: identifiedSpace.id,
    nowMs: THU_10_00 + 2_000,
    budget: consolidationBudget,
  });

  h.setClock(THU_10_00 + 120_000);
  await h.restartDaemon();

  // Unscoped Space reads & lexical search for "快递 包裹" must NEVER return SF1042's locker override
  const unscopedEntries = (
    await h.api<{ entries: ProjectedMemoryEntry[] }>("GET", `/api/memory?spaceId=${encodeURIComponent(identifiedSpace.id)}`)
  ).data.entries;
  assert.deepEqual(unscopedEntries.map((e) => e.content), ["往常快递都是直接寄到单位前台，怕在家没人签收。"]);
  const unscopedSearch = (
    await h.api<{ hits: Array<{ entry: ProjectedMemoryEntry }> }>("POST", "/api/memory/search", {
      spaceId: identifiedSpace.id,
      query: "快递 包裹",
    })
  ).data.hits;
  assert.deepEqual(unscopedSearch.map((x) => x.entry.content), ["往常快递都是直接寄到单位前台，怕在家没人签收。"]);

  // Unscoped turn querying both orders via doc_search(targetRef): SF2099 sees only baseline; SF1042 sees baseline + locker
  let sf2099ToolSnippets: string[] = [];
  let sf1042ToolSnippets: string[] = [];
  await h.runTurn({
    spaceId: identifiedSpace.id,
    compartmentId: identifiedSpace.compartmentId,
    conversationId: "conv_pkg_compare_tools",
    prompt: "分别查一下 SF2099 和 SF1042 的投递方式。",
    script: [
      () =>
        fauxAssistantMessage(
          [
            fauxToolCall("doc_search", { query: "快递 包裹", sources: ["memory"], targetRef: "SF2099" }, { id: "tc_2099" }),
            fauxToolCall("doc_search", { query: "快递 包裹", sources: ["memory"], targetRef: "SF1042" }, { id: "tc_1042" }),
          ],
          { stopReason: "toolUse" },
        ),
      (ctx) => {
        const res = parseToolResultsByCallId(ctx);
        sf2099ToolSnippets = ((res.get("tc_2099")?.memory ?? []) as Array<{ snippet: string }>).map((m) => m.snippet);
        sf1042ToolSnippets = ((res.get("tc_1042")?.memory ?? []) as Array<{ snippet: string }>).map((m) => m.snippet);
        return fauxAssistantMessage([fauxText("已分别核对两单。")]);
      },
    ],
  });
  assert.equal(sf2099ToolSnippets.some((s) => s.includes("丰巢柜")), false);
  assert.equal(
    sf2099ToolSnippets.some((s) => s.includes("单位前台")),
    true,
    `Expected SF2099 doc_search to include baseline, got 2099=${JSON.stringify(sf2099ToolSnippets)} 1042=${JSON.stringify(sf1042ToolSnippets)}`,
  );
  assert.equal(sf1042ToolSnippets.some((s) => s.includes("丰巢柜")), true);
  assert.equal(sf1042ToolSnippets.some((s) => s.includes("单位前台")), true);

  // Same-day Parcel B (SF2099) pinned turn: pre-model L1 omits SF1042 AND cannot escalate via doc_search(targetRef:"SF1042")
  let crossTargetAttemptSnippets: string[] = [];
  const sf2099Turn = await h.runTurn({
    spaceId: identifiedSpace.id,
    compartmentId: identifiedSpace.compartmentId,
    conversationId: "conv_pkg_sf2099",
    prompt: "今天另一单 SF2099 到了，按什么地址投递？",
    targetRef: "SF2099",
    script: [
      () =>
        fauxAssistantMessage(
          [fauxToolCall("doc_search", { query: "快递 包裹", sources: ["memory"], targetRef: "SF1042" }, { id: "tc_cross" })],
          { stopReason: "toolUse" },
        ),
      (ctx) => {
        const res = parseToolResultsByCallId(ctx);
        crossTargetAttemptSnippets = ((res.get("tc_cross")?.memory ?? []) as Array<{ snippet: string }>).map((m) => m.snippet);
        return fauxAssistantMessage([fauxText("SF2099 仍寄单位前台。")]);
      },
    ],
  });
  assert.ok(sf2099Turn.nonSystemText.includes("单位前台"));
  assert.equal(sf2099Turn.nonSystemText.includes("丰巢柜"), false, "SF1042 override must not enter SF2099 turn context");
  assert.equal(crossTargetAttemptSnippets.some((s) => s.includes("丰巢柜")), false, "SF2099-pinned turn must not cross-read SF1042");

  // Same-day Parcel A (SF1042) in its own fresh conversation receives BOTH baseline and SF1042 locker exception
  const sf1042Turn = await h.runTurn({
    spaceId: identifiedSpace.id,
    compartmentId: identifiedSpace.compartmentId,
    conversationId: "conv_pkg_sf1042",
    prompt: "单号 SF1042 怎么投递？",
    targetRef: "SF1042",
    replyText: "SF1042 放丰巢柜。",
  });
  assert.ok(sf1042Turn.nonSystemText.includes("单位前台"));
  assert.ok(sf1042Turn.nonSystemText.includes("丰巢柜"));

  const sf1042Entries = (
    await h.api<{ entries: ProjectedMemoryEntry[] }>(
      "GET",
      `/api/memory?spaceId=${encodeURIComponent(identifiedSpace.id)}&targetRef=SF1042`,
    )
  ).data.entries;
  const sf1042Mem = sf1042Entries.find((e) => e.content.includes("丰巢柜"))!;
  assert.ok(sf1042Mem);
  assert.equal(
    (
      await h.api(
        "GET",
        `/api/memory/${sf1042Mem.id}?spaceId=${encodeURIComponent(identifiedSpace.id)}&targetRef=SF2099`,
        undefined,
        { allowError: true },
      )
    ).status,
    404,
  );
  assert.equal(
    (
      await h.api(
        "GET",
        `/api/memory/${sf1042Mem.id}?spaceId=${encodeURIComponent(identifiedSpace.id)}&targetRef=SF1042`,
      )
    ).status,
    200,
  );

  // --- Part B: Unidentified "这单包裹" (no concrete target ID) ---
  const { space: unresolvedSpace } = (
    await h.api<{ space: { id: string; compartmentId: string } }>("POST", "/api/spaces", { name: "未定位单号快递" })
  ).data;

  // Reject both invented identifiers and missing scope, preserving the independent preference
  // and retaining the raw conversation for clarification.
  await h.runTurn({
    spaceId: unresolvedSpace.id,
    compartmentId: unresolvedSpace.compartmentId,
    conversationId: "conv_unresolved_1",
    prompt: "这单包裹先放丰巢柜吧，往常快递都是直接寄到单位前台，怕在家没人签收。",
    judge: async (): Promise<PostTurnMemoryJudgment> => ({
      facts: [
        {
          sourceRole: "user_prompt",
          evidenceQuote: "这单包裹先放丰巢柜吧",
          temporalScope: "current_period_exception",
          targetRef: "order_guess_1",
        },
        {
          sourceRole: "user_prompt",
          evidenceQuote: "这单包裹先放丰巢柜吧",
          temporalScope: "current_period_exception",
        },
        {
          sourceRole: "user_prompt",
          evidenceQuote: "往常快递都是直接寄到单位前台，怕在家没人签收。",
          temporalScope: "long_term_preference",
        },
      ],
    }),
    expectDistill: "succeeded",
  });

  h.setClock(THU_10_00 + 180_000);
  await h.restartDaemon();

  const unresolvedMems = (
    await h.api<{ entries: ProjectedMemoryEntry[] }>(
      "GET",
      `/api/memory?spaceId=${encodeURIComponent(unresolvedSpace.id)}`,
    )
  ).data.entries;
  assert.deepEqual(
    unresolvedMems.map((e) => e.content),
    ["往常快递都是直接寄到单位前台，怕在家没人签收。"],
    "Unidentified single-item instruction must never enter space-wide memory or global TTL",
  );

  const unresolvedWindow = (
    await h.api<{ l0: { text: string }; l1: { text: string } }>("POST", "/api/memory/window", {
      spaceId: unresolvedSpace.id,
      conversationId: "conv_unresolved_2",
    })
  ).data;
  assert.equal(unresolvedWindow.l0.text.includes("丰巢柜"), false);
  assert.equal(unresolvedWindow.l1.text.includes("丰巢柜"), false);
  assert.ok(unresolvedWindow.l1.text.includes("单位前台"));

  // Fresh conversation after restart: memory has only baseline, while `doc_search(sources:["history"])` + `doc_read_window`
  // recovers the exact raw conversation turn so the agent can ask the user which order number was meant.
  let recoveredRawHistory = "";
  const clarifyTurn = await h.runTurn({
    spaceId: unresolvedSpace.id,
    compartmentId: unresolvedSpace.compartmentId,
    conversationId: "conv_unresolved_2",
    prompt: "刚才那笔临时改投的包裹是什么情况？另外今天普通快递寄哪？",
    script: [
      () =>
        fauxAssistantMessage(
          [fauxToolCall("doc_search", { query: "包裹", sources: ["memory", "history"] }, { id: "tc_hist" })],
          { stopReason: "toolUse" },
        ),
      (ctx) => {
        const searchRes = parseToolResultsByCallId(ctx).get("tc_hist") ?? {};
        assert.deepEqual(searchRes.memory, [], "Distilled memory must not contain unidentified locker override");
        const histHits = (searchRes.history ?? []) as Array<{ turnId: string }>;
        assert.ok(histHits.length >= 1, "Raw turn history must survive restart");
        return fauxAssistantMessage(
          [
            fauxToolCall(
              "doc_read_window",
              { targetKind: "history_turn", turnId: histHits[0]!.turnId },
              { id: "tc_read_turn" },
            ),
          ],
          { stopReason: "toolUse" },
        );
      },
      (ctx) => {
        const turnWindow = parseToolResultsByCallId(ctx).get("tc_read_turn") ?? {};
        recoveredRawHistory = JSON.stringify(turnWindow);
        return fauxAssistantMessage([
          fauxText("原话仅提到“这单包裹先放丰巢柜吧”未附单号，请确认具体运单号；其余快递按默认寄到单位前台。"),
        ]);
      },
    ],
  });
  assert.ok(clarifyTurn.nonSystemText.includes("单位前台"));
  assert.ok(recoveredRawHistory.includes("这单包裹先放丰巢柜吧"));
  assert.ok(clarifyTurn.replyText.includes("请确认具体运单号"));
});
