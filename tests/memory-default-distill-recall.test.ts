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
  type Context,
} from "@earendil-works/pi-ai";
import { createDaemon, type DaemonHandle } from "../apps/daemon/src/index.ts";
import { getPostTurnDistillDiagnostics } from "../apps/daemon/src/services/memory-wiki.ts";
import {
  extractCompactionManifest,
  S2ChunkFolder,
  S2CompactionLivelockGuard,
  type PostTurnMemoryJudge,
} from "../packages/cognition/src/index.ts";
import type { ProjectedMemoryEntry } from "../packages/memory/src/index.ts";

const THU_10_00 = new Date(2026, 4, 28, 10, 0, 0, 0).getTime();
const SAT_18_00 = new Date(2026, 4, 30, 18, 0, 0, 0).getTime();
const DAY_MS = 86_400_000;

const nextImmediate = () => new Promise<void>((resolve) => setImmediate(resolve));

async function waitUntil(predicate: () => boolean | Promise<boolean>, label: string, timeoutMs = 4_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (let spins = 0; !(await predicate()); spins += 1) {
    if (Date.now() >= deadline) {
      throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label}`);
    }
    if (spins < 64) {
      await nextImmediate();
    } else {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 10);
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

async function createDefaultDaemonHarness(
  t: test.TestContext,
  prefix: string,
  opts?: {
    readonly initialWallMs?: number;
    readonly postTurnMemoryJudge?: PostTurnMemoryJudge;
    readonly autoPostTurnDistill?: boolean;
  },
) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  let wallMs = opts?.initialWallMs ?? THU_10_00;
  let bootMs = 100_000;
  const clock = {
    wallNowMs: () => wallMs,
    bootNowMs: () => bootMs,
    monoNowMs: () => bootMs,
  };
  const setClock = (nextWallMs: number) => {
    assert.ok(nextWallMs >= wallMs, `Clock must move forward (${nextWallMs} < ${wallMs})`);
    bootMs += nextWallMs - wallMs;
    wallMs = nextWallMs;
  };

  const faux = fauxProvider({
    api: "openai-responses",
    provider: "faux-default-mem",
    models: [
      {
        id: "faux-default-mem-v1",
        name: "Faux Default Mem v1",
        contextWindow: 128_000,
        maxTokens: 4_096,
        cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0.1 },
      },
      {
        id: "faux-flagship-v1",
        name: "Faux Flagship v1",
        contextWindow: 200_000,
        maxTokens: 16_384,
        cost: { input: 15, output: 75, cacheRead: 1.5, cacheWrite: 3.75 },
      },
      {
        id: "faux-fast-v1",
        name: "Faux Fast v1",
        contextWindow: 64_000,
        maxTokens: 8_192,
        cost: { input: 0.25, output: 1.0, cacheRead: 0.05, cacheWrite: 0.05 },
      },
    ],
  });
  const models = createModels();
  models.setProvider(faux.provider);

  const boot = async (): Promise<DaemonHandle> =>
    await createDaemon({
      dataDir,
      host: "127.0.0.1",
      port: 0,
      models,
      defaultModel: { provider: faux.provider.id, modelId: "faux-default-mem-v1" },
      clock,
      kekTtlMs: 30 * DAY_MS,
      kekRenewalIntervalMs: 0,
      disableExternalHarnesses: true,
      watchS2Assets: false,
      ...(opts?.autoPostTurnDistill !== undefined ? { autoPostTurnDistill: opts.autoPostTurnDistill } : {}),
      ...(opts?.postTurnMemoryJudge ? { postTurnMemoryJudge: opts.postTurnMemoryJudge } : {}),
    });

  let daemon = await boot();
  t.after(async () => {
    try {
      await daemon.close();
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  const restartDaemon = async () => {
    await daemon.close();
    daemon = await boot();
  };

  async function api<T>(
    method: string,
    route: string,
    body?: unknown,
    reqOpts?: { allowError?: boolean },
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
    if (!reqOpts?.allowError) {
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

  return {
    get daemon() {
      return daemon;
    },
    faux,
    setClock,
    restartDaemon,
    api,
    countWatermarks,
  };
}

// ============================================================================
// 1. Default-ON Semantic Distillation + Dynamic Model Selector + 3-Tier Progressive Disclosure (Zero Regex Fallback)
// ============================================================================

test("Default-ON active-turn semantic distillation dynamically selects cost-efficient healthy model, escalates on broken JSON, enforces zero regex fallback when paused, and powers 3-tier Progressive Disclosure", async (t) => {
  const h = await createDefaultDaemonHarness(t, "silan-default-on-progressive-", {
    autoPostTurnDistill: true,
  });
  const { space } = (
    await h.api<{ space: { id: string; compartmentId: string } }>("POST", "/api/spaces", {
      name: "默认开启与渐进式记忆空间",
    })
  ).data;

  // Observe every ModelPort.streamTurn modelId to verify dynamic background model selection & primary escalation
  const observedCalls: Array<{ modelId: string; hasTools: boolean; dynamicContext: string }> = [];
  const origStream = h.daemon.modelPort.streamTurn.bind(h.daemon.modelPort);
  h.daemon.modelPort.streamTurn = ((req: Parameters<typeof origStream>[0]) => {
    observedCalls.push({
      modelId: req.modelId,
      hasTools: (req.tools?.length ?? 0) > 0,
      dynamicContext: req.dynamicContext ?? "",
    });
    return origStream(req);
  }) as typeof h.daemon.modelPort.streamTurn;

  // 1) WITHOUT calling PUT /api/memory/background-budget: run foreground turn on flagship ($15/$75),
  //    verify background memcell_distill runs Default-ON and dynamically picks faux-fast-v1 ($0.25/$1.00)!
  const seedPrompt =
    "出入库单据固定采用双联编号。这周六盘点那场临时改到早上八点，工单 BATCH-808 这一单改走冷链箱。昨晚随口说想买台暗房放大机只是瞎聊，别把这事放进备忘里。";
  const wm0 = h.countWatermarks(space.compartmentId);
  h.faux.setResponses([
    () => fauxAssistantMessage([fauxText("已记录双联编号常态、周六盘点与 BATCH-808 特例。")]),
    () =>
      fauxAssistantMessage([
        fauxText(
          JSON.stringify({
            facts: [
              {
                sourceRole: "user_prompt",
                evidenceQuote: "出入库单据固定采用双联编号",
                temporalScope: "long_term_preference",
              },
              {
                sourceRole: "user_prompt",
                evidenceQuote: "这周六盘点那场临时改到早上八点",
                temporalScope: "current_period_exception",
                calendarWindow: { fromLocalDate: "2026-05-30", throughLocalDate: "2026-05-30" },
              },
              {
                sourceRole: "user_prompt",
                evidenceQuote: "工单 BATCH-808 这一单改走冷链箱",
                temporalScope: "current_period_exception",
                targetRef: "BATCH-808",
              },
            ],
          }),
        ),
      ]),
  ]);

  await h.api("POST", "/api/runtime/turn", {
    spaceId: space.id,
    conversationId: "conv_default_on_1",
    provider: "faux-default-mem",
    modelId: "faux-flagship-v1",
    timeZone: "Asia/Shanghai",
    prompt: seedPrompt,
  });
  await waitUntil(() => h.countWatermarks(space.compartmentId) > wm0, "Default-ON semantic distill watermark");

  assert.equal(observedCalls.length, 2);
  assert.equal(observedCalls[0]?.modelId, "faux-flagship-v1");
  assert.equal(observedCalls[1]?.modelId, "faux-fast-v1", "Dynamic model selector must pick cost-efficient healthy model on same provider");

  // 2) Dynamic 1-shot escalation: when fast model emits invalid JSON, background distill escalates once to primary flagship!
  const wm1 = h.countWatermarks(space.compartmentId);
  observedCalls.length = 0;
  h.faux.setResponses([
    () => fauxAssistantMessage([fauxText("好的，已记下周报模板。")]),
    () => fauxAssistantMessage([fauxText("NOT_VALID_JSON_AT_ALL")]),
    () =>
      fauxAssistantMessage([
        fauxText(
          JSON.stringify({
            facts: [
              {
                sourceRole: "user_prompt",
                evidenceQuote: "复盘纪要一律保留结论先行三段式",
                temporalScope: "long_term_preference",
              },
            ],
          }),
        ),
      ]),
  ]);
  await h.api("POST", "/api/runtime/turn", {
    spaceId: space.id,
    conversationId: "conv_default_on_2",
    provider: "faux-default-mem",
    modelId: "faux-flagship-v1",
    prompt: "复盘纪要一律保留结论先行三段式。",
  });
  await waitUntil(() => h.countWatermarks(space.compartmentId) > wm1, "Escalated semantic distill watermark");
  assert.equal(observedCalls.length, 3);
  assert.equal(observedCalls[1]?.modelId, "faux-fast-v1");
  assert.equal(observedCalls[2]?.modelId, "faux-flagship-v1", "Must escalate to turn's primary model on JSON failure");

  // 3) Zero Regex Fallback when user pauses background cognition: explicit "记住：..." writes 0 memories and makes 0 background calls!
  await h.api("PUT", "/api/memory/background-budget", { action: "pause" });
  const wmPaused = h.countWatermarks(space.compartmentId);
  observedCalls.length = 0;
  h.faux.setResponses([() => fauxAssistantMessage([fauxText("已收到。")])]);
  await h.api("POST", "/api/runtime/turn", {
    spaceId: space.id,
    conversationId: "conv_paused_zero_regex",
    provider: "faux-default-mem",
    modelId: "faux-flagship-v1",
    prompt: "记住严禁使用未签名构建脚本，偏好以后统一用深色网格。",
  });
  for (let i = 0; i < 12; i += 1) await nextImmediate();
  assert.equal(observedCalls.length, 1, "Paused policy must make 0 background model calls");
  assert.equal(h.countWatermarks(space.compartmentId), wmPaused, "Zero regex fallback: paused policy must write 0 memories");

  // 4) 3-Tier Progressive Disclosure:
  //    - Tier 1 (`# Memory Index Map`) exposes complete=true CalendarOverrides (2026-05-30) & TargetScopedOverrides (BATCH-808) WITHOUT leaking rule bodies ("早上八点" / "冷链箱") into Thursday's ambient prompt!
  //    - Tier 2 (`doc_catalog(includeMemoryIndex: true)` + `doc_read_window(targetKind: "memory", memoryId)`) unfolds full L2 entry, validity window, and linkedSourceTurn!
  let ambientContextSeen = "";
  let catalogPayload: Record<string, unknown> | undefined;
  let unfoldedBatchMem: Record<string, unknown> | undefined;
  let unfoldedSatMem: Record<string, unknown> | undefined;

  const batchEntries = (
    await h.api<{ entries: ProjectedMemoryEntry[] }>(
      "GET",
      `/api/memory?spaceId=${encodeURIComponent(space.id)}&targetRef=BATCH-808`,
    )
  ).data.entries;
  const batchMemId = batchEntries.find((e) => e.content.includes("冷链箱"))!.id;
  const satEntries = (
    await h.api<{ entries: ProjectedMemoryEntry[] }>(
      "GET",
      `/api/memory?spaceId=${encodeURIComponent(space.id)}&validAtMs=${new Date("2026-05-30T10:00:00+08:00").getTime()}`,
    )
  ).data.entries;
  const satMemId = satEntries.find((e) => e.content.includes("早上八点"))!.id;

  h.faux.setResponses([
    (ctx) => {
      ambientContextSeen = JSON.stringify(ctx.messages);
      return fauxAssistantMessage(
        [
          fauxToolCall("doc_catalog", { includeMemoryIndex: true }, { id: "tc_cat" }),
          fauxToolCall("doc_read_window", { targetKind: "memory", memoryId: batchMemId }, { id: "tc_mem_batch" }),
          fauxToolCall("doc_read_window", { targetKind: "memory", memoryId: satMemId }, { id: "tc_mem_sat" }),
        ],
        { stopReason: "toolUse" },
      );
    },
    (ctx) => {
      const res = parseToolResultsByCallId(ctx);
      catalogPayload = res.get("tc_cat");
      unfoldedBatchMem = res.get("tc_mem_batch");
      unfoldedSatMem = res.get("tc_mem_sat");
      return fauxAssistantMessage([fauxText("渐进式披露核对完毕。")]);
    },
  ]);

  await h.api("POST", "/api/runtime/turn", {
    spaceId: space.id,
    conversationId: "conv_progressive_probe",
    provider: "faux-default-mem",
    modelId: "faux-flagship-v1",
    timeZone: "Asia/Shanghai",
    prompt: "查一下当前空间的特例索引与对应详情。",
  });

  assert.ok(ambientContextSeen.includes("# Memory Index Map (Progressive Disclosure)"));
  assert.ok(ambientContextSeen.includes(`2026-05-30 [scheduled_future] -> [${satMemId}]`));
  assert.ok(ambientContextSeen.toLowerCase().includes(`batch-808 -> [${batchMemId.toLowerCase()}]`));
  assert.equal(ambientContextSeen.includes("早上八点"), false, "Tier-1 map must not leak future calendar body into Thursday ambient prompt");
  assert.equal(ambientContextSeen.includes("冷链箱"), false, "Tier-1 map must not leak target-scoped body into unpinned ambient prompt");
  assert.equal(ambientContextSeen.includes("暗房放大机"), false);
  assert.equal(ambientContextSeen.includes("未签名构建脚本"), false);

  const memIdx = catalogPayload?.memoryIndex as { standingCount: number; calendarOverridesComplete: boolean; targetOverridesComplete: boolean } | undefined;
  assert.ok(memIdx);
  assert.equal(memIdx.standingCount, 2);
  assert.equal(memIdx.calendarOverridesComplete, true);
  assert.equal(memIdx.targetOverridesComplete, true);

  assert.equal(unfoldedBatchMem?.found, true);
  assert.equal(unfoldedBatchMem?.targetRef, "batch-808");
  assert.ok(String(unfoldedBatchMem?.content).includes("冷链箱"));
  assert.ok((unfoldedBatchMem?.linkedSourceTurn as { turnId?: string } | undefined)?.turnId);

  assert.equal(unfoldedSatMem?.found, true);
  assert.equal(unfoldedSatMem?.temporalStatus, "scheduled_future");
  assert.ok(String(unfoldedSatMem?.evidenceQuote).includes("早上八点"));

  // Pinned-target non-escalation: turn pinned to BATCH-999 cannot unfold BATCH-808 via doc_read_window(targetKind: "memory")
  let crossTargetUnfold: Record<string, unknown> | undefined;
  h.faux.setResponses([
    () =>
      fauxAssistantMessage(
        [fauxToolCall("doc_read_window", { targetKind: "memory", memoryId: batchMemId }, { id: "tc_blocked" })],
        { stopReason: "toolUse" },
      ),
    (ctx) => {
      crossTargetUnfold = parseToolResultsByCallId(ctx).get("tc_blocked");
      return fauxAssistantMessage([fauxText("隔离校验完毕。")]);
    },
  ]);
  await h.api("POST", "/api/runtime/turn", {
    spaceId: space.id,
    conversationId: "conv_pinned_999",
    provider: "faux-default-mem",
    modelId: "faux-flagship-v1",
    targetRef: "BATCH-999",
    prompt: "查 BATCH-999。",
  });
  assert.equal(crossTargetUnfold?.found, false, "Pinned target BATCH-999 must not cross-read BATCH-808 memory");
});

// ============================================================================
// 2. Governed Background Semantic Judge (`memcell_distill`) + Active Scoped Co-Recall
// ============================================================================

test("Governed background semantic judge ('memcell_distill') extracts cue-free phrasing, calendar windows, and target-scoped exceptions once confirmed, supports active doc_search co-recall, fails closed on opt-out slicing, and stops on pause", async (t) => {
  const h = await createDefaultDaemonHarness(t, "silan-bg-memcell-judge-");
  const { space } = (
    await h.api<{ space: { id: string; compartmentId: string } }>("POST", "/api/spaces", { name: "受控后台语义提炼与召回" })
  ).data;

  // Confirming on_demand_only must NOT trigger automatic post-turn background LLM calls
  await h.api("PUT", "/api/memory/background-budget", {
    action: "confirm_enable",
    runSchedule: "on_demand_only",
    routeMode: "direct_model",
    billingSource: "metered_api",
    dailyReminderLimitUsd: 0.5,
  });
  const diagOnDemand = getPostTurnDistillDiagnostics();
  h.faux.setResponses([() => fauxAssistantMessage([fauxText("收到。")])]);
  await h.api("POST", "/api/runtime/turn", {
    spaceId: space.id,
    conversationId: "conv_bg_ondemand",
    prompt: "按需模式下不应自动触发后台大模型。",
  });
  for (let i = 0; i < 16; i += 1) await nextImmediate();
  assert.equal(getPostTurnDistillDiagnostics().judgeInvoked, diagOnDemand.judgeInvoked, "on_demand_only must invoke 0 automatic post-turn judge calls");

  // Confirm idle_auto + direct_model background cognition
  const enableRes = await h.api<{ policy: { enabled: boolean; promptState: string; routeMode: string; runSchedule: string } }>(
    "PUT",
    "/api/memory/background-budget",
    {
      action: "confirm_enable",
      runSchedule: "idle_auto",
      routeMode: "direct_model",
      billingSource: "metered_api",
      dailyReminderLimitUsd: 0.5,
    },
  );
  assert.equal(enableRes.data.policy.enabled, true);
  assert.equal(enableRes.data.policy.promptState, "confirmed_active");
  assert.equal(enableRes.data.policy.runSchedule, "idle_auto");
  assert.equal(enableRes.data.policy.routeMode, "direct_model");

  const runJudgedTurn = async (convId: string, prompt: string, judgment: unknown) => {
    const diagBefore = getPostTurnDistillDiagnostics();
    const wmBefore = h.countWatermarks(space.compartmentId);
    h.faux.setResponses([
      () => fauxAssistantMessage([fauxText("好的，已记下安排。")]),
      () => fauxAssistantMessage([fauxText(JSON.stringify(judgment))]),
    ]);
    await h.api("POST", "/api/runtime/turn", {
      spaceId: space.id,
      conversationId: convId,
      prompt,
    });
    await waitUntil(() => {
      const d = getPostTurnDistillDiagnostics();
      return d.judgeSucceeded > diagBefore.judgeSucceeded && h.countWatermarks(space.compartmentId) > wmBefore;
    }, `judged turn ${convId}`);
  };

  // Fresh out-of-distribution turns (zero sample sentences from blind eval):
  // (a) Cue-free standing preference
  await runJudgedTurn(
    "conv_bg_subtle",
    "长途高铁我总挑靠走廊的座位，起身活动方便。",
    {
      facts: [
        {
          sourceRole: "user_prompt",
          evidenceQuote: "长途高铁我总挑靠走廊的座位",
          temporalScope: "long_term_preference",
          rationale: "起身活动方便",
        },
      ],
      commitments: [],
    },
  );

  // (b) Standing schedule + anaphoric Saturday override ("那场改在八点一刻") + unrelated 14d cycle override
  await runJudgedTurn(
    "conv_bg_standup",
    "工作室晨会一向定在九点半开始，不过这周六客户到访，那场改在八点一刻，下周恢复九点半。",
    {
      facts: [
        {
          sourceRole: "user_prompt",
          evidenceQuote: "工作室晨会一向定在九点半开始",
          temporalScope: "long_term_preference",
        },
        {
          sourceRole: "user_prompt",
          evidenceQuote: "这周六客户到访，那场改在八点一刻",
          temporalScope: "current_period_exception",
          calendarWindow: { fromLocalDate: "2026-05-30", throughLocalDate: "2026-05-30" },
        },
      ],
      commitments: [],
    },
  );

  await runJudgedTurn(
    "conv_bg_cycle",
    "本月展陈折页临时改用再生棉纸，下轮恢复铜版纸。",
    {
      facts: [
        {
          sourceRole: "user_prompt",
          evidenceQuote: "本月展陈折页临时改用再生棉纸",
          temporalScope: "current_period_exception",
          until: "default",
        },
      ],
      commitments: [],
    },
  );

  // (c) Standing shipping baseline + target-scoped WO-7741 single-order override
  await runJudgedTurn(
    "conv_bg_wo7741",
    "大货发运平时统一走干线零担，工单 WO-7741 这一票改走冷链专车直达。",
    {
      facts: [
        {
          sourceRole: "user_prompt",
          evidenceQuote: "大货发运平时统一走干线零担",
          temporalScope: "long_term_preference",
        },
        {
          sourceRole: "user_prompt",
          evidenceQuote: "工单 WO-7741 这一票改走冷链专车直达",
          temporalScope: "current_period_exception",
          targetRef: "WO-7741",
        },
      ],
      commitments: [],
    },
  );

  const spendSnap = h.daemon.backgroundCognitionBudgetStore.getSpendSnapshot(THU_10_00);
  assert.ok(spendSnap.dailySpentUsd > 0, "Background memcell_distill spend must be accounted in budget store");

  // Fail-closed check 1: judge returning empty verdict on a turn with numbers/cues must NOT fall back to regex heuristics
  const diagMid = getPostTurnDistillDiagnostics();
  h.faux.setResponses([
    () => fauxAssistantMessage([fauxText("明白，只当随口讨论。")]),
    () => fauxAssistantMessage([fauxText(JSON.stringify({ facts: [], commitments: [] }))]),
  ]);
  await h.api("POST", "/api/runtime/turn", {
    spaceId: space.id,
    conversationId: "conv_bg_empty",
    prompt: "如果把预算改成 9999 元会不会太高？",
  });
  await waitUntil(() => getPostTurnDistillDiagnostics().judgeEmpty > diagMid.judgeEmpty, "background judgeEmpty");

  // Fail-closed check 2: misbehaving judge slicing the first half of an explicit opt-out sentence is deterministically rejected!
  const diagSliced = getPostTurnDistillDiagnostics();
  h.faux.setResponses([
    () => fauxAssistantMessage([fauxText("收到，不记入备忘。")]),
    () =>
      fauxAssistantMessage([
        fauxText(
          JSON.stringify({
            facts: [
              {
                sourceRole: "user_prompt",
                evidenceQuote: "随口说想买台暗房放大机",
                temporalScope: "long_term_preference",
              },
            ],
            commitments: [],
          }),
        ),
      ]),
  ]);
  await h.api("POST", "/api/runtime/turn", {
    spaceId: space.id,
    conversationId: "conv_bg_optout_sliced",
    prompt: "随口说想买台暗房放大机只是聊聊，别把这事放进备忘里。",
  });
  await waitUntil(
    () => getPostTurnDistillDiagnostics().judgeRejected > diagSliced.judgeRejected,
    "background judgeRejected on opt-out substring slice",
  );

  // Pause background policy -> 0 further background model invocations during recall verification
  await h.api("PUT", "/api/memory/background-budget", { action: "pause" });
  h.setClock(THU_10_00 + 60_000);
  await h.restartDaemon();

  const ambientAfterRestart = (
    await h.api<{ entries: ProjectedMemoryEntry[] }>("GET", `/api/memory?spaceId=${encodeURIComponent(space.id)}`)
  ).data.entries;
  const ambientText = JSON.stringify(ambientAfterRestart);
  assert.equal(ambientText.includes("暗房放大机"), false);
  assert.equal(ambientText.includes("9999"), false);
  assert.equal(ambientText.includes("八点一刻"), false, "Future Saturday override must not be active on Thursday");
  assert.equal(ambientText.includes("冷链专车直达"), false, "Target-bound WO-7741 override must not leak into unscoped ambient memory");
  assert.equal(ambientText.includes("靠走廊的座位"), true);

  // Active S2 `doc_search` co-recall verification across calendar days and targetRefs:
  const diagPaused = getPostTurnDistillDiagnostics();
  let toolSnippets: Record<string, string[]> = {};
  h.faux.setResponses([
    () =>
      fauxAssistantMessage(
        [
          fauxToolCall("doc_search", { query: "晨会", sources: ["memory"], validAtIso: "2026-05-28" }, { id: "tc_thu" }),
          fauxToolCall("doc_search", { query: "晨会", sources: ["memory"], validAtIso: "2026-05-30" }, { id: "tc_sat" }),
          fauxToolCall("doc_search", { query: "晨会", sources: ["memory"], validAtIso: "2026-05-31" }, { id: "tc_sun" }),
          fauxToolCall("doc_search", { query: "发运安排", sources: ["memory"], targetRef: "WO-7741" }, { id: "tc_7741" }),
          fauxToolCall("doc_search", { query: "发运安排", sources: ["memory"], targetRef: "WO-9902" }, { id: "tc_9902" }),
        ],
        { stopReason: "toolUse" },
      ),
    (ctx) => {
      const res = parseToolResultsByCallId(ctx);
      const readSnippets = (id: string) =>
        ((res.get(id)?.memory ?? []) as Array<{ snippet: string }>).map((m) => m.snippet);
      toolSnippets = {
        thu: readSnippets("tc_thu"),
        sat: readSnippets("tc_sat"),
        sun: readSnippets("tc_sun"),
        wo7741: readSnippets("tc_7741"),
        wo9902: readSnippets("tc_9902"),
      };
      return fauxAssistantMessage([fauxText("已核对周六晨会与两笔工单发运安排。")]);
    },
  ]);

  await h.api("POST", "/api/runtime/turn", {
    spaceId: space.id,
    conversationId: "conv_recall_verify",
    prompt: "查一下这周六晨会时间，以及 WO-7741 和 WO-9902 的发运安排。",
  });
  for (let i = 0; i < 12; i += 1) await nextImmediate();
  assert.equal(getPostTurnDistillDiagnostics().judgeInvoked, diagPaused.judgeInvoked, "Paused policy must invoke 0 background calls");

  assert.equal(toolSnippets.thu!.some((s) => s.includes("九点半")), true);
  assert.equal(toolSnippets.thu!.some((s) => s.includes("八点一刻")), false);
  assert.equal(toolSnippets.sat!.some((s) => s.includes("九点半")), true);
  assert.equal(toolSnippets.sat!.some((s) => s.includes("八点一刻")), true, "Plain query '晨会' on Saturday must co-recall anaphoric '那场改在八点一刻'");
  assert.equal(toolSnippets.sat!.some((s) => s.includes("再生棉纸")), false, "Unrelated 14-day cycle override must not pollute Saturday standup query");
  assert.equal(toolSnippets.sun!.some((s) => s.includes("九点半")), true);
  assert.equal(toolSnippets.sun!.some((s) => s.includes("八点一刻")), false);
  assert.equal(toolSnippets.wo7741!.some((s) => s.includes("冷链专车直达")), true, "Target-scoped query for WO-7741 must co-recall WO-7741 override");
  assert.equal(toolSnippets.wo9902!.some((s) => s.includes("冷链专车直达")), false);
});

// ============================================================================
// 3. Pause/Resume & Cross-Turn Compaction Scope Preservation (`validAtMs` & `targetRef`)
// ============================================================================

test("S2 pause/resume across restart preserves validAtMs and targetRef isolation, and cross-turn compaction checkpoints invalidate on targetRef switch", async (t) => {
  let judgeFn: PostTurnMemoryJudge | null = null;
  const h = await createDefaultDaemonHarness(t, "silan-resume-compact-scope-", {
    postTurnMemoryJudge: async (input, signal) => {
      const fn = judgeFn;
      judgeFn = null;
      return fn ? await fn(input, signal) : { facts: [] };
    },
  });
  const { space } = (
    await h.api<{ space: { id: string; compartmentId: string } }>("POST", "/api/spaces", { name: "续跑与压缩范围保持" })
  ).data;

  judgeFn = async () => ({
    facts: [
      { sourceRole: "user_prompt", evidenceQuote: "大货发运平时统一走干线零担", temporalScope: "long_term_preference" },
      { sourceRole: "user_prompt", evidenceQuote: "工单 WO-7741 这一票改走冷链专车直达", temporalScope: "current_period_exception", targetRef: "WO-7741" },
      {
        sourceRole: "user_prompt",
        evidenceQuote: "这周六那场晨会改在八点一刻",
        temporalScope: "current_period_exception",
        calendarWindow: { fromLocalDate: "2026-05-30", throughLocalDate: "2026-05-30" },
      },
    ],
  });
  const wm0 = h.countWatermarks(space.compartmentId);
  h.faux.setResponses([() => fauxAssistantMessage([fauxText("已记录。")])]);
  await h.api("POST", "/api/runtime/turn", {
    spaceId: space.id,
    conversationId: "conv_seed",
    prompt: "大货发运平时统一走干线零担。工单 WO-7741 这一票改走冷链专车直达。这周六那场晨会改在八点一刻。",
  });
  await waitUntil(() => h.countWatermarks(space.compartmentId) > wm0, "seed distill");

  // --- Part A: Suspend turn pinned to targetRef="WO-7741" & validAtMs=SAT_18_00, restart daemon, then resume ---
  h.faux.setResponses([
    () =>
      fauxAssistantMessage(
        [
          fauxToolCall(
            "request_confirmation",
            { summary: "确认周六 WO-7741 发运单备注", details: "按冷链专车与周六晨会时间登记" },
            { id: "tc_confirm_1" },
          ),
        ],
        { stopReason: "toolUse" },
      ),
  ]);
  const suspended = (
    await h.api<{ suspendedFiberId: string | null }>("POST", "/api/runtime/turn", {
      spaceId: space.id,
      conversationId: "conv_resume_pinned",
      prompt: "工单 WO-9902 也顺带提一句，但当前会话核对 WO-7741 周六发运。",
      explicitWeight: "heavyweight",
      targetRef: "WO-7741",
      validAtMs: SAT_18_00,
    })
  ).data;
  assert.ok(suspended.suspendedFiberId, "Turn must suspend on request_confirmation");

  h.setClock(THU_10_00 + 30_000);
  await h.restartDaemon();

  let resumedStep0Blob = "";
  let crossTargetProbeHits: string[] = [];
  let ownTargetProbeHits: string[] = [];
  // Post-resume trustedTargetRefs enforcement: judge tries to write WO-9902 from a turn pinned to WO-7741 -> rejected!
  judgeFn = async () => ({
    facts: [
      {
        sourceRole: "user_prompt",
        evidenceQuote: "工单 WO-9902 也顺带提一句",
        temporalScope: "current_period_exception",
        targetRef: "WO-9902",
      },
    ],
  });
  const diagBeforeResume = getPostTurnDistillDiagnostics();

  h.faux.setResponses([
    (ctx) => {
      resumedStep0Blob = JSON.stringify(ctx.messages.filter((m) => m.role !== "system"));
      return fauxAssistantMessage(
        [
          fauxToolCall("doc_search", { query: "发运", sources: ["memory"], targetRef: "WO-7741" }, { id: "tc_res_7741" }),
          fauxToolCall("doc_search", { query: "发运", sources: ["memory"], targetRef: "WO-9902" }, { id: "tc_res_9902" }),
        ],
        { stopReason: "toolUse" },
      );
    },
    (ctx) => {
      const res = parseToolResultsByCallId(ctx);
      ownTargetProbeHits = ((res.get("tc_res_7741")?.memory ?? []) as Array<{ snippet: string }>).map((m) => m.snippet);
      crossTargetProbeHits = ((res.get("tc_res_9902")?.memory ?? []) as Array<{ snippet: string }>).map((m) => m.snippet);
      return fauxAssistantMessage([fauxText("已确认周六八点一刻与 WO-7741 冷链专车发运。")]);
    },
  ]);

  const resumeRes = await h.api<{ continuationCompleted: boolean; replyText?: string }>(
    "POST",
    `/api/spaces/${encodeURIComponent(space.id)}/s2/fibers/${encodeURIComponent(suspended.suspendedFiberId!)}/resume`,
    {
      approved: true,
      continueRun: true,
    },
  );
  assert.equal(resumeRes.data.continuationCompleted, true);
  assert.equal(resumedStep0Blob.includes("八点一刻"), true, "Resumed turn must preserve Saturday validAtMs exception");
  assert.equal(resumedStep0Blob.includes("冷链专车直达"), true, "Resumed turn must preserve WO-7741 targetRef exception");
  assert.equal(ownTargetProbeHits.some((s) => s.includes("冷链专车直达")), true);
  assert.equal(crossTargetProbeHits.some((s) => s.includes("冷链专车直达")), false, "Resumed turn pinned to WO-7741 must still block cross-target read");

  await waitUntil(
    () => getPostTurnDistillDiagnostics().judgeRejected > diagBeforeResume.judgeRejected,
    "post-resume cross-target write rejected by preserved trustedTargetRefs",
  );

  // --- Part B: Cross-turn L2 compaction checkpoint reuses for same targetRef and invalidates on targetRef switch ---
  const CKPT_CANARY = "COMPACTION_CHECKPOINT_WO7741_COLDCHAIN_CANARY";
  h.faux.setResponses([
    () => fauxAssistantMessage([fauxToolCall("doc_catalog", {}, { id: "c_cat_1" })], { stopReason: "toolUse" }),
    () => fauxAssistantMessage([], { stopReason: "error", errorMessage: "context_length_exceeded" }),
    () =>
      fauxAssistantMessage([
        fauxText(
          `${CKPT_CANARY}: verified WO-7741 cold-chain dispatch details and temperature seal checklist across prior workspace checks.`,
        ),
      ]),
    () => fauxAssistantMessage([fauxText("WO-7741 第一轮核对完成。")]),
  ]);
  const compactTurn1 = (
    await h.api<{ s2Trace?: { l2CompactionsTriggered: number } }>("POST", "/api/runtime/turn", {
      spaceId: space.id,
      conversationId: "conv_target_ckpt",
      prompt: "核对 WO-7741 目录与温控要求。",
      targetRef: "WO-7741",
      explicitWeight: "heavyweight",
    })
  ).data;
  assert.equal(compactTurn1.s2Trace?.l2CompactionsTriggered, 1);

  let sameTargetInput = "";
  h.faux.setResponses([
    (ctx) => {
      sameTargetInput = JSON.stringify(ctx.messages.filter((m) => m.role !== "system"));
      return fauxAssistantMessage([fauxText("WO-7741 续接完成。")]);
    },
  ]);
  await h.api("POST", "/api/runtime/turn", {
    spaceId: space.id,
    conversationId: "conv_target_ckpt",
    prompt: "继续看 WO-7741。",
    targetRef: "WO-7741",
  });
  assert.equal(sameTargetInput.includes(CKPT_CANARY), true, "Same targetRef turn should reuse compaction checkpoint");

  let switchedTargetInput = "";
  h.faux.setResponses([
    (ctx) => {
      switchedTargetInput = JSON.stringify(ctx.messages.filter((m) => m.role !== "system"));
      return fauxAssistantMessage([fauxText("WO-9902 独立核对完成。")]);
    },
  ]);
  await h.api("POST", "/api/runtime/turn", {
    spaceId: space.id,
    conversationId: "conv_target_ckpt",
    prompt: "现在改看 WO-9902。",
    targetRef: "WO-9902",
  });
  assert.equal(
    switchedTargetInput.includes(CKPT_CANARY),
    false,
    "Switching targetRef from WO-7741 to WO-9902 must invalidate WO-7741's compaction checkpoint",
  );

  // Verify S2CompactionLivelockGuard distinguishes doc_search scopes (validAtIso / targetRef)
  const folder = new S2ChunkFolder({ chunkSteps: 4, softInlineTokenCeiling: 4_000, targetTokens: 2_000 });
  const manifest = extractCompactionManifest(
    [
      {
        role: "assistant",
        content: "",
        toolCalls: [
          { id: "tc_1", name: "doc_search", arguments: { query: "晨会", sources: ["memory"], validAtIso: "2026-05-28" } },
          { id: "tc_2", name: "doc_search", arguments: { query: "发运", sources: ["memory"], targetRef: "WO-7741" } },
        ],
      },
    ],
    folder,
  );
  const guard = new S2CompactionLivelockGuard(1);
  guard.recordEvictedTargets(manifest.evictedReadTargets);
  assert.equal(guard.evaluateCompactionCycle().tripped, false);
  guard.recordStepToolOutcomes(
    [
      { id: "tc_3", name: "doc_search", arguments: { query: "晨会", sources: ["memory"], validAtIso: "2026-05-30" } },
      { id: "tc_4", name: "doc_search", arguments: { query: "发运", sources: ["memory"], targetRef: "WO-9902" } },
    ],
    [
      {
        callId: "tc_3",
        toolName: "doc_search",
        content: "{}",
        isError: false,
        suspendedFiberId: null,
        trace: { stepIndex: 1, callId: "tc_3", toolName: "doc_search", effectClass: "pure_read", status: "ok", durationMs: 1, compacted: false },
      },
      {
        callId: "tc_4",
        toolName: "doc_search",
        content: "{}",
        isError: false,
        suspendedFiberId: null,
        trace: { stepIndex: 1, callId: "tc_4", toolName: "doc_search", effectClass: "pure_read", status: "ok", durationMs: 1, compacted: false },
      },
    ],
  );
  assert.equal(guard.evaluateCompactionCycle().tripped, false, "Different validAtIso/targetRef must not trip livelock");
  guard.recordEvictedTargets([]);
  guard.recordStepToolOutcomes(
    [{ id: "tc_5", name: "doc_search", arguments: { query: "晨会", sources: ["memory"], validAtIso: "2026-05-28" } }],
    [
      {
        callId: "tc_5",
        toolName: "doc_search",
        content: "{}",
        isError: false,
        suspendedFiberId: null,
        trace: { stepIndex: 2, callId: "tc_5", toolName: "doc_search", effectClass: "pure_read", status: "ok", durationMs: 1, compacted: false },
      },
    ],
  );
  assert.equal(guard.evaluateCompactionCycle().tripped, true, "Identical validAtIso must still trip livelock");
});

// ============================================================================
// 4. Caller TimeZone (`America/New_York`) vs Daemon Process TimeZone
// ============================================================================

test("Caller timeZone ('America/New_York') governs background semantic judge reference clock, calendar boundaries, and doc_search validAtIso across UTC day boundaries", async (t) => {
  // 2026-05-29T02:00:00Z = Friday 02:00 in UTC / Friday 10:00 in Shanghai,
  // BUT still Thursday 2026-05-28 22:00 EDT in America/New_York!
  const NY_THU_22_00_UTC_FRI_02_00 = Date.UTC(2026, 4, 29, 2, 0, 0, 0);
  // Friday 21:00 EDT in New York = 2026-05-30T01:00:00Z (already Saturday in UTC & Shanghai!)
  const NY_FRI_21_00_UTC_SAT_01_00 = Date.UTC(2026, 4, 30, 1, 0, 0, 0);
  // Saturday 00:00 EDT = 2026-05-30T04:00:00Z; Sunday 00:00 EDT = 2026-05-31T04:00:00Z
  const NY_SAT_00_00 = Date.UTC(2026, 4, 30, 4, 0, 0, 0);
  const NY_SUN_00_00 = Date.UTC(2026, 4, 31, 4, 0, 0, 0);
  // Saturday 21:00 EDT in New York = 2026-05-31T01:00:00Z (already Sunday in UTC & Shanghai!)
  const NY_SAT_21_00_UTC_SUN_01_00 = Date.UTC(2026, 4, 31, 1, 0, 0, 0);

  const h = await createDefaultDaemonHarness(t, "silan-caller-tz-ny-", {
    initialWallMs: NY_THU_22_00_UTC_FRI_02_00,
  });
  const { space } = (
    await h.api<{ space: { id: string; compartmentId: string } }>("POST", "/api/spaces", { name: "跨时区日程" })
  ).data;

  // Invalid IANA timezone fails closed with 400
  const badTz = await h.api(
    "POST",
    "/api/runtime/turn",
    { spaceId: space.id, prompt: "晨会定在九点半。", timeZone: "Mars/Olympus_Mons" },
    { allowError: true },
  );
  assert.equal(badTz.status, 400);

  // Enable governed background semantic judge so we verify the real background prompt clock + calendar window math
  await h.api("PUT", "/api/memory/background-budget", {
    action: "confirm_enable",
    runSchedule: "idle_auto",
    routeMode: "direct_model",
    billingSource: "metered_api",
    dailyReminderLimitUsd: 0.5,
  });

  let judgePromptWire = "";
  const wm0 = h.countWatermarks(space.compartmentId);
  h.faux.setResponses([
    () => fauxAssistantMessage([fauxText("好的。")]),
    (ctx) => {
      judgePromptWire = JSON.stringify(ctx.messages);
      return fauxAssistantMessage([
        fauxText(
          JSON.stringify({
            facts: [
              {
                sourceRole: "user_prompt",
                evidenceQuote: "平时巡店排在上午十点",
                temporalScope: "long_term_preference",
              },
              {
                sourceRole: "user_prompt",
                evidenceQuote: "今晚先改线上复盘",
                temporalScope: "current_period_exception",
                until: "next_local_day",
              },
              {
                sourceRole: "user_prompt",
                evidenceQuote: "工作室晨会一向定在九点半开始",
                temporalScope: "long_term_preference",
              },
              {
                sourceRole: "user_prompt",
                evidenceQuote: "这周六盘点改在八点一刻",
                temporalScope: "current_period_exception",
                calendarWindow: { fromLocalDate: "2026-05-30", throughLocalDate: "2026-05-30" },
              },
            ],
            commitments: [],
          }),
        ),
      ]);
    },
  ]);
  await h.api("POST", "/api/runtime/turn", {
    spaceId: space.id,
    conversationId: "conv_ny_seed",
    timeZone: "America/New_York",
    prompt: "平时巡店排在上午十点，今晚先改线上复盘，明早恢复巡店。工作室晨会一向定在九点半开始，这周六盘点改在八点一刻。",
  });
  await waitUntil(() => h.countWatermarks(space.compartmentId) > wm0, "NY seed distill");
  await h.api("PUT", "/api/memory/background-budget", { action: "pause" });

  assert.equal(
    judgePromptWire.includes("2026-05-28 22:00 (Thursday, America/New_York, UTC-04:00)"),
    true,
    `Background judge must receive caller America/New_York reference clock; got: ${judgePromptWire}`,
  );

  // Verify exact New York EDT boundaries stored in SQLite
  const satEntries = (
    await h.api<{ entries: ProjectedMemoryEntry[] }>(
      "GET",
      `/api/memory?spaceId=${encodeURIComponent(space.id)}&validAtMs=${NY_SAT_21_00_UTC_SUN_01_00}`,
    )
  ).data.entries;
  const nySatStandup = satEntries.find((e) => e.content.includes("八点一刻"))!;
  assert.ok(nySatStandup, "Saturday standup exception must be active at Saturday 21:00 EDT");
  assert.equal(nySatStandup.validFromMs, NY_SAT_00_00);
  assert.equal(nySatStandup.validToMs, NY_SUN_00_00);

  const thuEntries = (
    await h.api<{ entries: ProjectedMemoryEntry[] }>(
      "GET",
      `/api/memory?spaceId=${encodeURIComponent(space.id)}&validAtMs=${NY_THU_22_00_UTC_FRI_02_00 + 1_000}`,
    )
  ).data.entries;
  const nyTonightReview = thuEntries.find((e) => e.content.includes("线上复盘"))!;
  assert.ok(nyTonightReview);
  assert.equal(nyTonightReview.validToMs, Date.UTC(2026, 4, 29, 4, 0, 0, 0), "Thursday-only override must expire at Friday 00:00 EDT (04:00Z)");

  // Advance to Friday 21:00 EDT (already Saturday 01:00 UTC!): Saturday exception MUST NOT activate early, and Thursday override MUST be expired!
  h.setClock(NY_FRI_21_00_UTC_SAT_01_00);
  await h.restartDaemon();

  let friNightAmbient = "";
  let nyFriWallSearchHits: string[] = [];
  let nySatSearchHits: string[] = [];
  h.faux.setResponses([
    (ctx) => {
      friNightAmbient = JSON.stringify(ctx.messages.filter((m) => m.role !== "system"));
      return fauxAssistantMessage(
        [
          fauxToolCall("doc_search", { query: "晨会", sources: ["memory"], validAtIso: "2026-05-29T21:00:00" }, { id: "tc_ny_fri_wall" }),
          fauxToolCall("doc_search", { query: "晨会", sources: ["memory"], validAtIso: "2026-05-30" }, { id: "tc_ny_sat" }),
        ],
        { stopReason: "toolUse" },
      );
    },
    (ctx) => {
      const parsed = parseToolResultsByCallId(ctx);
      nyFriWallSearchHits = ((parsed.get("tc_ny_fri_wall")?.memory ?? []) as Array<{ snippet: string }>).map(
        (m) => m.snippet,
      );
      nySatSearchHits = ((parsed.get("tc_ny_sat")?.memory ?? []) as Array<{ snippet: string }>).map(
        (m) => m.snippet,
      );
      return fauxAssistantMessage([fauxText("周五仍为九点半，周六改在八点一刻。")]);
    },
  ]);

  await h.api("POST", "/api/runtime/turn", {
    spaceId: space.id,
    conversationId: "conv_ny_fri_check",
    timeZone: "America/New_York",
    prompt: "现在是纽约周五晚上，确认一下今晚和明天周六的晨会时间。",
  });

  assert.equal(friNightAmbient.includes("八点一刻"), false, "Friday 21:00 EDT must NOT prematurely activate Saturday exception");
  assert.equal(friNightAmbient.includes("线上复盘"), false, "Thursday-only override must be expired on Friday 21:00 EDT");
  assert.equal(nyFriWallSearchHits.some((s) => s.includes("九点半")), true);
  assert.equal(nyFriWallSearchHits.some((s) => s.includes("八点一刻")), false);
  assert.equal(nySatSearchHits.some((s) => s.includes("九点半")), true);
  assert.equal(nySatSearchHits.some((s) => s.includes("八点一刻")), true);
});
