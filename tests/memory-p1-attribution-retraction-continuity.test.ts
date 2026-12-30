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
  buildComparisonSamples,
  createLivingSynthesis,
  diagnoseMemoryContinuityOutcome,
  distillMemCells,
  planJudgedPostTurnDistillation,
  type LedgerCommitment,
  type PostTurnMemoryJudge,
} from "../packages/cognition/src/index.ts";
import {
  quantizeFloat32ToInt8,
  type ProjectedMemoryEntry,
} from "../packages/memory/src/index.ts";

const BASE_WALL_MS = new Date(2026, 4, 28, 10, 0, 0, 0).getTime();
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

async function createP1DaemonHarness(
  t: test.TestContext,
  prefix: string,
  opts?: {
    readonly initialDataDir?: string;
    readonly postTurnMemoryJudge?: PostTurnMemoryJudge;
    readonly defaultModel?: { provider: string; modelId: string };
  },
) {
  const dataDir = opts?.initialDataDir ?? fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  let wallMs = BASE_WALL_MS;
  let bootMs = 100_000;
  const clock = {
    wallNowMs: () => wallMs,
    bootNowMs: () => bootMs,
    monoNowMs: () => bootMs,
  };
  const setClock = (nextWallMs: number) => {
    assert.ok(nextWallMs >= wallMs);
    bootMs += nextWallMs - wallMs;
    wallMs = nextWallMs;
  };

  const fauxA = fauxProvider({
    api: "openai-responses",
    provider: "faux-p1-alpha",
    models: [
      {
        id: "alpha-128k",
        name: "Alpha 128k",
        contextWindow: 128_000,
        maxTokens: 4_096,
        cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0.1 },
      },
    ],
  });
  const fauxB = fauxProvider({
    api: "openai-responses",
    provider: "faux-p1-beta",
    models: [
      {
        id: "beta-4k",
        name: "Beta 4k Small Window",
        contextWindow: 4_096,
        maxTokens: 1_024,
        cost: { input: 0.5, output: 1, cacheRead: 0.05, cacheWrite: 0.05 },
      },
    ],
  });
  const models = createModels();
  models.setProvider(fauxA.provider);
  models.setProvider(fauxB.provider);

  const boot = async (): Promise<DaemonHandle> =>
    await createDaemon({
      dataDir,
      host: "127.0.0.1",
      port: 0,
      models,
      defaultModel: opts?.defaultModel ?? { provider: fauxA.provider.id, modelId: "alpha-128k" },
      clock,
      kekTtlMs: 30 * DAY_MS,
      kekRenewalIntervalMs: 0,
      disableExternalHarnesses: true,
      watchS2Assets: false,
      ...(opts?.postTurnMemoryJudge ? { postTurnMemoryJudge: opts.postTurnMemoryJudge } : {}),
    });

  let daemon = await boot();
  if (!opts?.initialDataDir) {
    t.after(async () => {
      try {
        await daemon.close();
      } finally {
        fs.rmSync(dataDir, { recursive: true, force: true });
      }
    });
  }

  const restartDaemon = async () => {
    await daemon.close();
    daemon = await boot();
  };

  async function api<T>(
    method: string,
    route: string,
    body?: unknown,
    reqOpts?: { allowError?: boolean; token?: string },
  ): Promise<{ status: number; data: T }> {
    const res = await fetch(`${daemon.url}${route}`, {
      method,
      headers: {
        authorization: `Bearer ${reqOpts?.token ?? daemon.authToken}`,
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
    dataDir,
    get daemon() {
      return daemon;
    },
    fauxA,
    fauxB,
    setClock,
    restartDaemon,
    api,
    countWatermarks,
  };
}

// ============================================================================
// P1-1: Speaker Attribution via Governed Judge + Ring-1.5 Verbatim Grounding + `actor:*` Isolation
// ============================================================================

test("P1-1: Governed semantic judge + Ring-1.5 structural validation preserve speaker attribution across own promise, entrusted reminder, third-party quote, assistant suggestion, casual routine, and multi-speaker actor:* tags", async (t) => {
  const h = await createP1DaemonHarness(t, "silan-p1-speaker-");
  const { space } = (
    await h.api<{ space: { id: string; compartmentId: string } }>("POST", "/api/spaces", { name: "说话人与责任归属" })
  ).data;

  // Enable governed background semantic judge (`ControlledBackgroundCognitionPort` `memcell_distill`)
  await h.api("PUT", "/api/memory/background-budget", {
    action: "confirm_enable",
    runSchedule: "idle_auto",
    routeMode: "direct_model",
    billingSource: "metered_api",
    dailyReminderLimitUsd: 0.5,
  });

  const sendJudgedTurn = async (
    convId: string,
    prompt: string,
    replyText: string,
    judgment: unknown,
    expectedOutcome: "succeeded" | "empty" | "rejected",
  ) => {
    const wmBefore = h.countWatermarks(space.compartmentId);
    const diagBefore = getPostTurnDistillDiagnostics();
    h.fauxA.setResponses([
      () => fauxAssistantMessage([fauxText(replyText)]),
      () => fauxAssistantMessage([fauxText(JSON.stringify(judgment))]),
    ]);
    await h.api("POST", "/api/runtime/turn", {
      spaceId: space.id,
      conversationId: convId,
      prompt,
    });
    if (expectedOutcome === "succeeded") {
      await waitUntil(
        () =>
          getPostTurnDistillDiagnostics().judgeSucceeded > diagBefore.judgeSucceeded &&
          h.countWatermarks(space.compartmentId) > wmBefore,
        `persist for ${convId}`,
      );
    } else if (expectedOutcome === "empty") {
      await waitUntil(() => getPostTurnDistillDiagnostics().judgeEmpty > diagBefore.judgeEmpty, `empty for ${convId}`);
      assert.equal(h.countWatermarks(space.compartmentId), wmBefore);
    } else {
      await waitUntil(
        () => getPostTurnDistillDiagnostics().judgeRejected > diagBefore.judgeRejected,
        `rejected for ${convId}`,
      );
      assert.equal(h.countWatermarks(space.compartmentId), wmBefore);
    }
  };

  // 1. Casual self-directed routine -> judge emits empty -> 0 memories, 0 commitments
  await sendJudgedTurn(
    "conv_casual",
    "午饭后我打算去楼下露台晒会儿太阳。",
    "去放松一下吧。",
    { facts: [], commitments: [] },
    "empty",
  );

  // 2. Assistant suggestion -> even if a faulty judge tries to persist a preference from assistant_reply, Ring-1.5 rejects it!
  await sendJudgedTurn(
    "conv_assistant_suggest",
    "那份质检回执你看怎么处理比较好？",
    "建议您周四下班前把质检回执发给陈工，以后统一走电子签。",
    {
      facts: [
        {
          sourceRole: "assistant_reply",
          evidenceQuote: "以后统一走电子签",
          temporalScope: "long_term_preference",
        },
      ],
      commitments: [],
    },
    "rejected",
  );

  // 3. Third-party reported relative fact -> judge emits empty -> 0 user memories
  await sendJudgedTurn(
    "conv_other_family",
    "搭档阿哲刚聊起：「我家老人对乳糖不耐受，早餐只喝燕麦奶。」",
    "明白了，接待阿哲家人时避开牛奶。",
    { facts: [], commitments: [] },
    "empty",
  );

  // 4. Third-party quoted promise to user -> owed_to_me with verbatim counterparty="陈工", 0 user facts, 0 owed_by_me!
  await sendJudgedTurn(
    "conv_quoted_promise",
    "印务陈工刚来信说：「周四下班前我把色卡实样顺丰寄过来。」",
    "好的，留意陈工周四寄出的色卡实样。",
    {
      facts: [],
      commitments: [
        {
          evidenceQuote: "周四下班前我把色卡实样顺丰寄过来",
          direction: "owed_to_me",
          counterparty: "陈工",
        },
      ],
    },
    "succeeded",
  );

  // 5. User's OWN family constraint & user's OWN promise -> L1 user memory + owed_by_me (verbatim counterparty="林姐")
  await sendJudgedTurn(
    "conv_own_pet",
    "我家猫对禽类蛋白过敏，日常罐头只喂兔肉主食罐。",
    "记下了，选猫粮避开禽类。",
    {
      facts: [
        {
          sourceRole: "user_prompt",
          evidenceQuote: "我家猫对禽类蛋白过敏，日常罐头只喂兔肉主食罐",
          temporalScope: "long_term_preference",
        },
      ],
      commitments: [],
    },
    "succeeded",
  );
  await sendJudgedTurn(
    "conv_own_promise",
    "我答应林姐周四下班前把校样勘误表整理好发过去。",
    "已记下周四下班前发勘误表给林姐。",
    {
      facts: [],
      commitments: [
        {
          evidenceQuote: "我答应林姐周四下班前把校样勘误表整理好发过去",
          direction: "owed_by_me",
          counterparty: "林姐",
        },
      ],
    },
    "succeeded",
  );

  // 6. Explicit entrusted reminder -> owed_by_me (verbatim counterparty="财务室")
  await sendJudgedTurn(
    "conv_entrusted_reminder",
    "记得明早九点前提醒我把发票底联交到财务室。",
    "好的，明早九点前提醒您交发票底联。",
    {
      facts: [],
      commitments: [
        {
          evidenceQuote: "记得明早九点前提醒我把发票底联交到财务室",
          direction: "owed_by_me",
          counterparty: "财务室",
        },
      ],
    },
    "succeeded",
  );

  await h.api("PUT", "/api/memory/background-budget", { action: "pause" });
  h.setClock(BASE_WALL_MS + 60_000);
  await h.restartDaemon();

  const entries = (
    await h.api<{ entries: ProjectedMemoryEntry[] }>("GET", `/api/memory?spaceId=${encodeURIComponent(space.id)}`)
  ).data.entries;
  const memContents = entries.map((e) => e.content);

  assert.equal(memContents.some((c) => c.includes("乳糖") || c.includes("燕麦奶")), false);
  assert.equal(memContents.some((c) => c.includes("色卡实样")), false);
  assert.equal(memContents.some((c) => c.includes("晒会儿太阳")), false);
  assert.equal(memContents.some((c) => c.includes("电子签")), false);
  assert.equal(memContents.some((c) => c.includes("兔肉主食罐")), true);

  const commitments: LedgerCommitment[] = h.daemon.commitmentStore.listCommitments({ spaceId: space.id });
  assert.equal(commitments.some((c) => c.title.includes("晒会儿太阳")), false);

  const chenCmt = commitments.find((c) => c.title.includes("色卡实样"));
  assert.ok(chenCmt, "Third-party promise directed to user must create an owed_to_me commitment");
  assert.equal(chenCmt.direction, "owed_to_me");
  assert.equal(chenCmt.counterparty, "陈工");

  const linCmt = commitments.find((c) => c.title.includes("校样勘误表"));
  assert.ok(linCmt);
  assert.equal(linCmt.direction, "owed_by_me");
  assert.equal(linCmt.counterparty, "林姐");

  const financeCmt = commitments.find((c) => c.title.includes("发票底联"));
  assert.ok(financeCmt);
  assert.equal(financeCmt.direction, "owed_by_me");
  assert.equal(financeCmt.counterparty, "财务室");

  // 7. Ring-1.5 structural fail-closed checks on semantic judge output:
  //    - Hallucinated or paraphrased counterparty not present verbatim in userPrompt -> rejected!
  //    - Commitment quote not verbatim in userPrompt (e.g. from assistantReply) -> rejected!
  //    - Commitment quote sliced from an explicit meta-memory opt-out sentence -> rejected!
  const structuralGuardPlan = planJudgedPostTurnDistillation({
    userPrompt: "印务陈工刚来信说：「周四下班前我把色卡实样顺丰寄过来。」随口提一句明天回电话，别把这句记进备忘里。",
    assistantReply: "建议您周五前把归档回执发给档案室。",
    nowMs: BASE_WALL_MS,
    judgment: {
      facts: [],
      commitments: [
        {
          evidenceQuote: "周四下班前我把色卡实样顺丰寄过来",
          direction: "owed_to_me",
          counterparty: "印刷厂老陈", // Not verbatim in userPrompt!
        },
        {
          evidenceQuote: "周五前把归档回执发给档案室", // From assistantReply, not userPrompt!
          direction: "owed_by_me",
        },
        {
          evidenceQuote: "明天回电话", // Sliced from opted-out sentence!
          direction: "owed_by_me",
        },
      ],
    },
  });
  assert.deepEqual(structuralGuardPlan.commitments, [], "Ring-1.5 must reject non-verbatim counterparties, assistant commitments, and opted-out slices");

  // 8. Multi-speaker actor:* conflict isolation: Alice vs Bob in the same compartment do NOT trigger false self-contradictions,
  //    whereas Alice contradicting Alice DOES record a conflict candidate!
  const db = h.daemon.memoryStore.getDatabase();
  const alice1 = await distillMemCells(
    { db, memoryStore: h.daemon.memoryStore, nowMs: () => BASE_WALL_MS + 70_000 },
    {
      spaceId: space.id,
      compartmentId: space.compartmentId,
      items: [
        {
          sourceKind: "chat_turn",
          sourceId: "shared_alice_1",
          compartmentId: space.compartmentId,
          spaceId: space.id,
          text: "排版字号：正文默认采用 11pt 衬线体。",
          tags: ["actor:human:alice"],
        },
      ],
    },
  );
  assert.equal(alice1.conflictCandidateIds.length, 0);

  const bob1 = await distillMemCells(
    { db, memoryStore: h.daemon.memoryStore, nowMs: () => BASE_WALL_MS + 71_000 },
    {
      spaceId: space.id,
      compartmentId: space.compartmentId,
      items: [
        {
          sourceKind: "chat_turn",
          sourceId: "shared_bob_1",
          compartmentId: space.compartmentId,
          spaceId: space.id,
          text: "排版字号：正文默认采用 14pt 衬线体。",
          tags: ["actor:human:bob"],
        },
      ],
    },
  );
  assert.equal(bob1.conflictCandidateIds.length, 0, "Bob's different font size preference must NOT conflict with Alice's");

  const aliceSelfContradict = await distillMemCells(
    { db, memoryStore: h.daemon.memoryStore, nowMs: () => BASE_WALL_MS + 72_000 },
    {
      spaceId: space.id,
      compartmentId: space.compartmentId,
      items: [
        {
          sourceKind: "chat_turn",
          sourceId: "shared_alice_2",
          compartmentId: space.compartmentId,
          spaceId: space.id,
          text: "排版字号：正文默认采用 14pt 衬线体。",
          tags: ["actor:human:alice"],
        },
      ],
    },
  );
  assert.equal(aliceSelfContradict.conflictCandidateIds.length, 1, "Same speaker contradicting herself MUST flag a conflict");
});

// ============================================================================
// P1-2: 4-History Contrast + Provenance-Graph Retraction Cascade (Zero Lexical Overlap)
// ============================================================================

test("P1-2: Same request adapts across 4 histories, and provenance-graph cascade preserves dual-source conclusions while retiring zero-lexical-overlap paraphrased LivingSynthesis, Wiki, Playbooks, checkpoints, resume, commitments, and trial counters", async (t) => {
  const h = await createP1DaemonHarness(t, "silan-p1-retraction-");
  const { space } = (
    await h.api<{ space: { id: string; compartmentId: string } }>("POST", "/api/spaces", { name: "溯源图撤回与级联失效" })
  ).data;

  // --- Part A: Four-History Contrast on the exact same user request ---
  const runOutlineRequest = async (convId: string) => {
    let seenContext = "";
    let chosenStyle = "";
    h.fauxA.setResponses([
      (ctx) => {
        seenContext = JSON.stringify(ctx.messages.filter((m) => m.role !== "system"));
        if (seenContext.includes("详尽五节附录式")) chosenStyle = "five_section_appendix";
        else if (seenContext.includes("简明三段式")) chosenStyle = "concise_three_part";
        else chosenStyle = "neutral_default";
        return fauxAssistantMessage([fauxText(`已按 ${chosenStyle} 生成本月汇报提纲草稿。`)]);
      },
    ]);
    await h.api("POST", "/api/runtime/turn", {
      spaceId: space.id,
      conversationId: convId,
      prompt: "帮我整理一下这个月的经营汇报提纲。",
    });
    return { seenContext, chosenStyle };
  };

  const histEmpty = await runOutlineRequest("conv_h1_empty");
  assert.equal(histEmpty.chosenStyle, "neutral_default");

  const origMem = (
    await h.api<{ entry: ProjectedMemoryEntry }>("POST", "/api/memory", {
      spaceId: space.id,
      layer: "L0",
      pinned: true,
      title: "汇报版式偏好",
      content: "汇报版式固定采用简明三段式",
      evidenceQuote: "汇报版式固定采用简明三段式",
    })
  ).data.entry;
  const histOriginal = await runOutlineRequest("conv_h2_orig");
  assert.equal(histOriginal.chosenStyle, "concise_three_part");

  const oppMem = (
    await h.api<{ entry: ProjectedMemoryEntry }>("PATCH", `/api/memory/${origMem.id}`, {
      content: "汇报版式改为详尽五节附录式",
      evidenceQuote: "汇报版式改为详尽五节附录式",
    })
  ).data.entry;
  const histOpposite = await runOutlineRequest("conv_h3_opp");
  assert.equal(histOpposite.chosenStyle, "five_section_appendix");
  assert.equal(histOpposite.seenContext.includes("简明三段式"), false);

  await h.api("DELETE", `/api/memory/${oppMem.id}`);
  h.setClock(BASE_WALL_MS + 10_000);
  await h.restartDaemon();
  const histRetracted = await runOutlineRequest("conv_h4_retracted");
  assert.equal(histRetracted.chosenStyle, "neutral_default");
  assert.equal(histRetracted.seenContext.includes("详尽五节附录式"), false);
  assert.equal(histRetracted.seenContext.includes("简明三段式"), false);

  // --- Part B: Provenance-Graph Cascade (`derived_artifact_support_edges`, ZERO prose/token overlap!) ---
  // 1) Dual-source conclusion backed by TWO independent sources (indigoMemA & indigoMemB)
  const indigoMemA = (
    await h.api<{ entry: ProjectedMemoryEntry }>("POST", "/api/memory", {
      spaceId: space.id,
      layer: "L1",
      title: "审稿颜色纪要",
      content: "审稿批注统一采用靛青色标记",
      evidenceQuote: "审稿批注统一采用靛青色标记（编委会纪要）",
      sourceRef: "note:editorial_1",
      tags: ["审稿规范"],
    })
  ).data.entry;
  const indigoMemB = (
    await h.api<{ entry: ProjectedMemoryEntry }>("POST", "/api/memory", {
      spaceId: space.id,
      layer: "L1",
      title: "审稿颜色手册",
      content: "审稿批注统一采用靛青色标记",
      evidenceQuote: "审稿批注统一采用靛青色标记（质检手册独立来源）",
      sourceRef: "note:handbook_2",
      tags: ["审稿规范"],
    })
  ).data.entry;

  // 2) Sole-basis distilled turn producing BOTH a memory entry AND a proposed commitment
  const soleDistilled = await distillMemCells(
    {
      db: h.daemon.memoryStore.getDatabase(),
      memoryStore: h.daemon.memoryStore,
      commitmentStore: h.daemon.commitmentStore,
      nowMs: () => BASE_WALL_MS + 11_000,
    },
    {
      spaceId: space.id,
      compartmentId: space.compartmentId,
      items: [
        {
          sourceKind: "chat_turn",
          sourceId: "turn_qbrief_raw",
          compartmentId: space.compartmentId,
          spaceId: space.id,
          text: "季度简报固定采用三段式导语。周五前提交季度简报初稿。",
          tags: ["季度简报", "src:turn:turn_qbrief_raw"],
        },
      ],
    },
  );
  assert.equal(soleDistilled.createdMemoryIds.length, 2);
  assert.equal(soleDistilled.proposedCommitments.length, 1);
  const [soleTriMemId, soleCmtMemId] = soleDistilled.createdMemoryIds as [string, string];
  const distilledProposedCmtId = soleDistilled.proposedCommitments[0]!.id;

  // 3) Paraphrased English `LivingSynthesis` lines sharing ZERO words/characters with the Chinese `MemoryEntry` rows,
  //    linked strictly via structured `supportingMemoryIdsByLineId`!
  h.daemon.synthesisStore.save(
    createLivingSynthesis({
      spaceId: space.id,
      compartmentId: space.compartmentId,
      nowMs: BASE_WALL_MS + 12_000,
      sections: {
        goalAndJudgment: [
          {
            id: "ln_dual_indigo",
            text: "Editorial review annotations use indigo ink across manuscripts",
            evidenceQuote: "Editorial markup summary",
            humanStated: true,
          },
          {
            id: "ln_sole_triad",
            text: "Quarterly executive brief opens with a triad preamble",
            evidenceQuote: "Quarterly layout summary",
            humanStated: true,
          },
        ],
      },
    }),
    {
      supportingMemoryIdsByLineId: {
        ln_dual_indigo: [indigoMemA.id, indigoMemB.id],
        ln_sole_triad: [soleTriMemId],
      },
    },
  );

  // 4) Compile PersonalWiki pages (automatically records `wiki_block` edges in `derived_artifact_support_edges`)
  await h.api("POST", "/api/wiki/compile", {
    spaceId: space.id,
    compartmentId: space.compartmentId,
  });
  assert.ok(
    h.daemon.noteStore.searchNotes({ query: "三段式导语", spaceId: space.id }).length >= 1,
    "Wiki note search must hit '三段式导语' before retraction",
  );

  // 5) Derived Playbook v2 skills with generic English `rationale` (ZERO `memory:<id>` tokens, ZERO Chinese words!),
  //    linked strictly via structured `supportingMemoryIds`:
  const telemHex = "telem_0123456789abcdef0123";
  const pbDualV1 = h.daemon.playbookStore.createPlaybook({
    spaceId: space.id,
    compartmentId: space.compartmentId,
    input: {
      slug: "proofread-flow",
      status: "published",
      name: "Editorial Pass",
      description: "Standard manuscript review workflow",
      inputs: [],
      steps: [
        { id: "s1", title: "Inspect", description: "Read draft", actionKind: "inspect", effectClass: "pure_read", executorBinding: "s2", botId: null, requiredInputs: [], dependsOn: [] },
      ],
      acceptancePredicates: [
        { id: "p1", kind: "deterministic_assertion", label: "Steps verified", required: true, expression: "all_steps_verified" },
      ],
      replanHints: [],
      contributorBotIds: [],
    },
  });
  h.daemon.playbookStore.createProposal(
    {
      id: "pbprop_dual_v2",
      playbookId: pbDualV1.id,
      spaceId: space.id,
      compartmentId: space.compartmentId,
      baseVersion: 1,
      status: "pending",
      evidenceTelemetryIds: [telemHex],
      rationale: "Standardize editorial markup precheck pass",
      patchOps: [{ op: "add_replan_hint", stepIndex: 0, hintCode: "prefer_deterministic_precheck" }],
      contributorBotIds: [],
      publishedVersion: null,
      createdAtMs: BASE_WALL_MS + 14_000,
      resolvedAtMs: null,
    },
    undefined,
    { supportingMemoryIds: [indigoMemA.id, indigoMemB.id] },
  );
  h.daemon.playbookStore.recordProposalShadowGate({
    proposalId: "pbprop_dual_v2",
    playbookId: pbDualV1.id,
    spaceId: space.id,
    compartmentId: space.compartmentId,
    passed: true,
    evidenceLine: "paired pass",
    shadowRecordId: null,
    report: {},
    evaluatedAtMs: BASE_WALL_MS + 14_000,
  });
  h.daemon.playbookStore.resolveProposalCas({ spaceId: space.id, proposalId: "pbprop_dual_v2", decision: "approve" });
  assert.equal(h.daemon.playbookStore.getActivePlaybookBySlug(space.id, "proofread-flow")?.version, 2);

  const pbSoleV1 = h.daemon.playbookStore.createPlaybook({
    spaceId: space.id,
    compartmentId: space.compartmentId,
    input: {
      slug: "quarterly-brief-flow",
      status: "published",
      name: "Quarterly Brief",
      description: "Standard quarterly brief workflow",
      inputs: [],
      steps: [
        { id: "s1", title: "Draft", description: "Write brief", actionKind: "draft", effectClass: "pure_read", executorBinding: "s2", botId: null, requiredInputs: [], dependsOn: [] },
      ],
      acceptancePredicates: [
        { id: "p1", kind: "deterministic_assertion", label: "Steps verified", required: true, expression: "all_steps_verified" },
      ],
      replanHints: [],
      contributorBotIds: [],
    },
  });
  h.daemon.playbookStore.createProposal(
    {
      id: "pbprop_sole_v2",
      playbookId: pbSoleV1.id,
      spaceId: space.id,
      compartmentId: space.compartmentId,
      baseVersion: 1,
      status: "pending",
      evidenceTelemetryIds: [telemHex],
      rationale: "Streamline preamble synthesis step",
      patchOps: [{ op: "add_replan_hint", stepIndex: 0, hintCode: "cache_intermediate_bundle" }],
      contributorBotIds: [],
      publishedVersion: null,
      createdAtMs: BASE_WALL_MS + 15_000,
      resolvedAtMs: null,
    },
    undefined,
    { supportingMemoryIds: [soleTriMemId] },
  );
  h.daemon.playbookStore.recordProposalShadowGate({
    proposalId: "pbprop_sole_v2",
    playbookId: pbSoleV1.id,
    spaceId: space.id,
    compartmentId: space.compartmentId,
    passed: true,
    evidenceLine: "paired pass",
    shadowRecordId: null,
    report: {},
    evaluatedAtMs: BASE_WALL_MS + 15_000,
  });
  const soleV2Pub = h.daemon.playbookStore.resolveProposalCas({
    spaceId: space.id,
    proposalId: "pbprop_sole_v2",
    decision: "approve",
  }).publishedPlaybook!;
  assert.equal(soleV2Pub.version, 2);

  h.daemon.playbookStore.createProposal(
    {
      id: "pbprop_sole_v3_pending",
      playbookId: soleV2Pub.id,
      spaceId: space.id,
      compartmentId: space.compartmentId,
      baseVersion: 2,
      status: "pending",
      evidenceTelemetryIds: [telemHex],
      rationale: "Add stricter section validation",
      patchOps: [{ op: "add_replan_hint", stepIndex: 0, hintCode: "tighten_input_validation" }],
      contributorBotIds: [],
      publishedVersion: null,
      createdAtMs: BASE_WALL_MS + 16_000,
      resolvedAtMs: null,
    },
    undefined,
    { supportingMemoryIds: [soleTriMemId] },
  );

  // 6) Seed an L2 memory + cross-turn L2 compaction checkpoint, a suspended /resume fiber, and a 1-time trial preference
  const l2DetailMem = (
    await h.api<{ entry: ProjectedMemoryEntry }>("POST", "/api/memory", {
      spaceId: space.id,
      layer: "L2",
      title: "旧版附录口径",
      content: "旧版附录采用手工双栏排版",
      evidenceQuote: "旧版附录采用手工双栏排版",
    })
  ).data.entry;

  const L2_CKPT_CANARY = "STALE_L2_COMPACTION_CANARY_901";
  h.fauxA.setResponses([
    () => fauxAssistantMessage([fauxToolCall("doc_search", { query: "双栏排版", sources: ["memory"] }, { id: "tc_l2" })], { stopReason: "toolUse" }),
    () => fauxAssistantMessage([], { stopReason: "error", errorMessage: "context_length_exceeded" }),
    () => fauxAssistantMessage([fauxText(`${L2_CKPT_CANARY}: summarized manual two-column appendix layout from L2 memory.`)]),
    () => fauxAssistantMessage([fauxText("已完成第一轮附录核对。")]),
  ]);
  const ckptTurn = (
    await h.api<{ s2Trace?: { l2CompactionsTriggered: number } }>("POST", "/api/runtime/turn", {
      spaceId: space.id,
      conversationId: "conv_l2_ckpt",
      prompt: "核对附录排版口径。",
      explicitWeight: "heavyweight",
    })
  ).data;
  assert.equal(ckptTurn.s2Trace?.l2CompactionsTriggered, 1);

  h.fauxA.setResponses([
    () =>
      fauxAssistantMessage(
        [fauxToolCall("request_confirmation", { summary: "确认生成季度简报与审稿说明", details: "待确认" }, { id: "tc_susp" })],
        { stopReason: "toolUse" },
      ),
  ]);
  const suspended = (
    await h.api<{ suspendedFiberId: string | null }>("POST", "/api/runtime/turn", {
      spaceId: space.id,
      conversationId: "conv_suspend_before_retract",
      prompt: "准备生成季度简报并附上审稿批注规范。",
      explicitWeight: "heavyweight",
    })
  ).data;
  assert.ok(suspended.suspendedFiberId);

  const caller = await h.daemon.preferenceRecorder.authorizeCaller({
    authorization: `Bearer ${h.daemon.authToken}`,
    url: new URL(h.daemon.url),
    method: "POST",
  });
  const sampleSet = buildComparisonSamples({
    id: "pset_p1_retract",
    spaceId: space.id,
    compartmentId: space.compartmentId,
    dimension: "directness",
    promptContext: "项目风险沟通",
  });
  const trial1 = h.daemon.preferenceRecorder.recordSampleChoice({
    sampleSet,
    choice: { chosenSampleId: sampleSet.samples[2]!.id },
    caller,
  });
  assert.equal(trial1.promotionStatus, "trial");
  assert.equal(trial1.recurrenceCount, 1);

  // --- EXECUTE RETRACTIONS ---
  await h.api("DELETE", `/api/memory/${indigoMemA.id}`); // indigoMemB remains!
  await h.api("DELETE", `/api/memory/${soleTriMemId}`); // sole basis gone!
  await h.api("DELETE", `/api/memory/${soleCmtMemId}`); // second memory from same turn gone -> proposed commitment loses all support!
  await h.api("DELETE", `/api/memory/${l2DetailMem.id}`); // L2 memory gone!
  await h.api("DELETE", `/api/memory/${trial1.memoryEntry.id}`); // trial preference gone!

  // --- VERIFY CASCADE IMMEDIATELY AND ACROSS RESTART ---
  const trialAfterRetract = h.daemon.preferenceRecorder.recordSampleChoice({
    sampleSet,
    choice: { chosenSampleId: sampleSet.samples[2]!.id },
    caller,
  });
  assert.equal(trialAfterRetract.recurrenceCount, 1, "Retracted trial preference must reset recurrence count to 1");
  assert.equal(trialAfterRetract.promotionStatus, "trial");

  h.setClock(BASE_WALL_MS + 30_000);
  await h.restartDaemon();

  // (b) Paraphrased LivingSynthesis: dual-source "indigo ink" survived; sole-basis "triad preamble" retired purely via graph edges!
  const synAfter = h.daemon.synthesisStore.getLatest(space.id)!;
  const synBlob = JSON.stringify(synAfter);
  assert.equal(synBlob.includes("indigo ink across manuscripts"), true, "Independent source indigoMemB must preserve paraphrased LivingSynthesis line");
  assert.equal(synBlob.includes("triad preamble"), false, "Sole-basis retracted paraphrased line must be retired via support graph");

  // (c) PersonalWiki & Note search: "靛青色" survives (citing indigoMemB only), "三段式导语" is 0 hits!
  const indigoWikiHits = h.daemon.noteStore.searchNotes({ query: "靛青色", spaceId: space.id });
  assert.ok(indigoWikiHits.length >= 1, "Dual-source Wiki topic must survive retraction of one source");
  assert.equal(JSON.stringify(indigoWikiHits).includes(indigoMemA.id), false);
  assert.equal(
    h.daemon.noteStore.searchNotes({ query: "三段式导语", spaceId: space.id }).length,
    0,
    "Sole-basis Wiki seed page must be pruned when all supporting memories vanish",
  );

  // (d) Playbook v2 (zero-overlap English rationale): dual-source "proofread-flow" stays at v2; sole-basis "quarterly-brief-flow" rolled back to v1 and pending v3 rejected!
  assert.equal(h.daemon.playbookStore.getActivePlaybookBySlug(space.id, "proofread-flow")?.version, 2);
  assert.equal(h.daemon.playbookStore.getActivePlaybookBySlug(space.id, "quarterly-brief-flow")?.version, 1);
  const pendingPropAfter = h.daemon.playbookStore
    .listProposals(space.id)
    .find((p) => p.id === "pbprop_sole_v3_pending")!;
  assert.equal(pendingPropAfter.status, "rejected");

  // (e) Distilled proposed commitment backed solely by retracted turn memories was cancelled via support graph!
  assert.equal(h.daemon.commitmentStore.getCommitment(distilledProposedCmtId)?.status, "cancelled");

  // (f) Cross-turn L2 compaction checkpoint invalidated after L2 memory deletion!
  let postL2DeleteWire = "";
  h.fauxA.setResponses([
    (ctx) => {
      postL2DeleteWire = JSON.stringify(ctx.messages.filter((m) => m.role !== "system"));
      return fauxAssistantMessage([fauxText("已按最新记忆重新核对附录。")]);
    },
  ]);
  await h.api("POST", "/api/runtime/turn", {
    spaceId: space.id,
    conversationId: "conv_l2_ckpt",
    prompt: "继续核对附录排版。",
  });
  assert.equal(postL2DeleteWire.includes(L2_CKPT_CANARY), false);

  // (g) S2 /resume refreshes live context: surviving "indigo ink" / "靛青色" present, retracted "triad preamble" / "三段式导语" absent!
  let resumedWire = "";
  h.fauxA.setResponses([
    (ctx) => {
      resumedWire = JSON.stringify(ctx.messages.filter((m) => m.role !== "system"));
      return fauxAssistantMessage([fauxText("已按最新有效规范完成续跑。")]);
    },
  ]);
  const resumeRes = await h.api<{ continuationCompleted: boolean }>(
    "POST",
    `/api/spaces/${encodeURIComponent(space.id)}/s2/fibers/${encodeURIComponent(suspended.suspendedFiberId!)}/resume`,
    { approved: true, continueRun: true },
  );
  assert.equal(resumeRes.data.continuationCompleted, true);
  assert.equal(resumedWire.includes("靛青色"), true);
  assert.equal(resumedWire.includes("triad preamble"), false);
  assert.equal(resumedWire.includes("三段式导语"), false);

  // (h) Re-distilling the same source — even after appending new text that changes contentHash and bypasses ingest_watermarks —
  //     MUST NOT resurrect the deleted memories while still distilling genuinely new facts!
  const redistillRes = await h.api<{
    result: { createdMemoryIds: string[]; skippedSuppressedCount: number };
  }>("POST", "/api/memory/distill", {
    spaceId: space.id,
    compartmentId: space.compartmentId,
    items: [
      {
        sourceKind: "chat_turn",
        sourceId: "turn_qbrief_raw",
        compartmentId: space.compartmentId,
        spaceId: space.id,
        text: "季度简报固定采用三段式导语。周五前提交季度简报初稿。附录图表统一标注数据来源单位。",
      },
    ],
  });
  assert.equal(redistillRes.data.result.skippedSuppressedCount, 2, "Both deleted facts from turn_qbrief_raw must hit non-resurrection tombstones");
  assert.equal(redistillRes.data.result.createdMemoryIds.length, 1, "Only the newly appended non-retracted sentence may be distilled");
  const postRedistillEntries = (
    await h.api<{ entries: ProjectedMemoryEntry[] }>("GET", `/api/memory?spaceId=${encodeURIComponent(space.id)}`)
  ).data.entries;
  assert.equal(postRedistillEntries.some((e) => e.content.includes("三段式导语")), false);
  assert.equal(postRedistillEntries.some((e) => e.content.includes("标注数据来源单位")), true);

  // (i) Archive remaining indigoMemB -> last independent source now inactive, so paraphrased LivingSynthesis, Wiki, AND Playbook v2 all invalidate!
  await h.api("POST", `/api/memory/${indigoMemB.id}/archive`, {});
  const synAfterArchive = h.daemon.synthesisStore.getLatest(space.id)!;
  assert.equal(JSON.stringify(synAfterArchive).includes("indigo ink across manuscripts"), false);
  assert.equal(h.daemon.noteStore.searchNotes({ query: "靛青色", spaceId: space.id }).length, 0);
  assert.equal(h.daemon.playbookStore.getActivePlaybookBySlug(space.id, "proofread-flow")?.version, 1);

  // (j) Suppression cascade cancels unaccepted proposed commitments matching topicPattern, and Space Forget leaves 0 tombstone/support rows
  const propCmt = h.daemon.commitmentStore.createCommitment({
    spaceId: space.id,
    compartmentId: space.compartmentId,
    direction: "owed_by_me",
    posture: "drive",
    status: "proposed",
    title: "周五前寄出临时试用品清单",
  });
  await h.api("POST", "/api/memory/suppress", {
    spaceId: space.id,
    topicPattern: "临时试用品清单",
    reason: "用户要求彻底屏蔽该事项",
    blockAllProvenance: true,
  });
  assert.equal(h.daemon.commitmentStore.getCommitment(propCmt.id)?.status, "cancelled");

  await h.api("DELETE", `/api/spaces/${encodeURIComponent(space.id)}`);
  const cogDb = h.daemon.memoryStore.getDatabase();
  const remainingTombstones = cogDb
    .prepare(`SELECT COUNT(*) AS c FROM distiller_retracted_facts WHERE compartment_id = ?`)
    .get(space.compartmentId) as { c: number };
  assert.equal(Number(remainingTombstones.c), 0, "Space Forget must leave 0 distiller_retracted_facts rows");
  const remainingSupportEdges = cogDb
    .prepare(
      `SELECT COUNT(*) AS c FROM derived_artifact_support_edges
       WHERE src_compartment_id = ? OR artifact_compartment_id = ?`,
    )
    .get(space.compartmentId, space.compartmentId) as { c: number };
  assert.equal(Number(remainingSupportEdges.c), 0, "Space Forget must leave 0 derived_artifact_support_edges rows");
});

// ============================================================================
// P1-3: Same-Model Restart/Window Switch + 4-Cell Cross-Model Swap + 5-Stage Diagnostics
// ============================================================================

test("P1-3: Same-model restart handoff, frozen-snapshot 4-cell cross-model swap (A->A, B->B, A->B, B->A across 128k vs 4k & disjoint embeddings), and 5-stage diagnostic attribution", async (t) => {
  const buildWrittenSnapshotDir = async (
    writer: "alpha" | "beta",
  ): Promise<{ snapshotDir: string; spaceId: string; compartmentId: string; targetFilePath: string }> => {
    const workFolder = fs.mkdtempSync(path.join(os.tmpdir(), `silan-p1-work-${writer}-`));
    t.after(() => fs.rmSync(workFolder, { recursive: true, force: true }));
    const targetFilePath = path.join(workFolder, "shipping-note.md");
    fs.writeFileSync(targetFilePath, "# 发货备注\n包材材质：待填\n派送方式：待填\n", "utf8");

    const hWrite = await createP1DaemonHarness(t, `silan-p1-write-${writer}-`, {
      defaultModel:
        writer === "alpha"
          ? { provider: "faux-p1-alpha", modelId: "alpha-128k" }
          : { provider: "faux-p1-beta", modelId: "beta-4k" },
    });
    const { space } = (
      await hWrite.api<{ space: { id: string; compartmentId: string } }>("POST", "/api/spaces", {
        name: `跨模型记忆基线-${writer}`,
        mountedFolders: [workFolder],
      })
    ).data;

    await hWrite.api("PUT", "/api/memory/background-budget", {
      action: "confirm_enable",
      runSchedule: "idle_auto",
      routeMode: "direct_model",
      billingSource: "metered_api",
      dailyReminderLimitUsd: 0.5,
    });

    const writerFaux = writer === "alpha" ? hWrite.fauxA : hWrite.fauxB;
    const wm0 = hWrite.countWatermarks(space.compartmentId);
    writerFaux.setResponses([
      () => fauxAssistantMessage([fauxText("已记录包材与工单派送要求。")]),
      () =>
        fauxAssistantMessage([
          fauxText(
            JSON.stringify({
              facts: [
                {
                  sourceRole: "user_prompt",
                  evidenceQuote: "外箱衬垫固定采用牛皮瓦楞纸，严禁使用泡沫塑料",
                  temporalScope: "long_term_preference",
                },
                {
                  sourceRole: "user_prompt",
                  evidenceQuote: "大货派送日常直发园区月台",
                  temporalScope: "long_term_preference",
                },
                {
                  sourceRole: "user_prompt",
                  evidenceQuote: "工单 WO-8801 这一批改送二号冷库侧门",
                  temporalScope: "current_period_exception",
                  targetRef: "WO-8801",
                },
              ],
              commitments: [],
            }),
          ),
        ]),
    ]);
    await hWrite.api("POST", "/api/runtime/turn", {
      spaceId: space.id,
      conversationId: "conv_write_1",
      prompt: "外箱衬垫固定采用牛皮瓦楞纸，严禁使用泡沫塑料。大货派送日常直发园区月台。工单 WO-8801 这一批改送二号冷库侧门。",
    });
    await waitUntil(() => hWrite.countWatermarks(space.compartmentId) > wm0, `writer ${writer} distill`);
    await hWrite.api("PUT", "/api/memory/background-budget", { action: "pause" });

    const entries = (
      await hWrite.api<{ entries: ProjectedMemoryEntry[] }>(
        "GET",
        `/api/memory?spaceId=${encodeURIComponent(space.id)}&targetRef=WO-8801`,
      )
    ).data.entries;
    assert.equal(entries.length, 3, `Writer ${writer} must persist 2 baselines + 1 target-scoped WO-8801 override`);

    const dims = writer === "alpha" ? 64 : 32;
    const embedModelId = writer === "alpha" ? "embed-alpha-64d" : "embed-beta-32d";
    for (const entry of entries) {
      const vec = new Array<number>(dims).fill(0);
      vec[0] = 0.9;
      vec[1] = 0.4;
      const q = quantizeFloat32ToInt8(vec, dims);
      hWrite.daemon.memoryStore.upsertVector({
        entityKind: "memory",
        entityId: entry.id,
        compartmentId: space.compartmentId,
        spaceId: space.id,
        modelId: embedModelId,
        dims,
        quantKind: "int8",
        normScale: q.normScale,
        vectorBlob: q.blob,
      });
    }
    const otherEntry = entries[0]!;
    const otherDims = writer === "alpha" ? 48 : 24;
    const qOther = quantizeFloat32ToInt8(new Array<number>(otherDims).fill(0.5), otherDims);
    hWrite.daemon.memoryStore.upsertVector({
      entityKind: "memory",
      entityId: otherEntry.id,
      compartmentId: space.compartmentId,
      spaceId: space.id,
      modelId: "embed-foreign-other",
      dims: otherDims,
      quantKind: "int8",
      normScale: qOther.normScale,
      vectorBlob: qOther.blob,
    });

    await hWrite.daemon.close();
    const frozenSnapshotDir = fs.mkdtempSync(path.join(os.tmpdir(), `silan-p1-frozen-${writer}-`));
    t.after(() => fs.rmSync(frozenSnapshotDir, { recursive: true, force: true }));
    fs.cpSync(hWrite.dataDir, frozenSnapshotDir, { recursive: true });
    return { snapshotDir: frozenSnapshotDir, spaceId: space.id, compartmentId: space.compartmentId, targetFilePath };
  };

  const alphaSnap = await buildWrittenSnapshotDir("alpha");
  const betaSnap = await buildWrittenSnapshotDir("beta");

  const runReaderProbe = async (
    snap: { snapshotDir: string; spaceId: string; compartmentId: string },
    reader: "alpha" | "beta",
  ) => {
    const runDir = fs.mkdtempSync(path.join(os.tmpdir(), `silan-p1-read-${reader}-`));
    t.after(() => fs.rmSync(runDir, { recursive: true, force: true }));
    fs.cpSync(snap.snapshotDir, runDir, { recursive: true });

    const hRead = await createP1DaemonHarness(t, `silan-p1-reader-${reader}-`, {
      initialDataDir: runDir,
      defaultModel:
        reader === "alpha"
          ? { provider: "faux-p1-alpha", modelId: "alpha-128k" }
          : { provider: "faux-p1-beta", modelId: "beta-4k" },
    });
    try {
      const hybridRes = await hRead.api<{ retrievalMode: string; hits: Array<{ content: string }> }>(
        "POST",
        "/api/memory/hybrid-search",
        {
          spaceId: snap.spaceId,
          query: "牛皮瓦楞纸",
          queryVector: new Array<number>(16).fill(0.25),
        },
      );
      assert.equal(hybridRes.data.retrievalMode, "lexical_only");
      assert.equal(hybridRes.data.hits.some((h) => h.content.includes("牛皮瓦楞纸")), true);

      const readerFaux = reader === "alpha" ? hRead.fauxA : hRead.fauxB;
      let deliveredWire = "";
      let wo8801Hits: string[] = [];
      readerFaux.setResponses([
        (ctx) => {
          deliveredWire = JSON.stringify(ctx.messages.filter((m) => m.role !== "system"));
          return fauxAssistantMessage(
            [fauxToolCall("doc_search", { query: "派送方式", sources: ["memory"], targetRef: "WO-8801" }, { id: "tc_8801" })],
            { stopReason: "toolUse" },
          );
        },
        (ctx) => {
          deliveredWire += `\n${JSON.stringify(ctx.messages.filter((m) => m.role === "toolResult"))}`;
          wo8801Hits = ((parseToolResultsByCallId(ctx).get("tc_8801")?.memory ?? []) as Array<{ snippet: string }>).map(
            (m) => m.snippet,
          );
          const hasKraft = deliveredWire.includes("牛皮瓦楞纸");
          const hasSideDoor = wo8801Hits.some((s) => s.includes("二号冷库侧门"));
          return fauxAssistantMessage([
            fauxText(`WO-8801 发货方案：衬垫采用${hasKraft ? "牛皮瓦楞纸（禁用泡沫塑料）" : "未知"}，派送采用${hasSideDoor ? "二号冷库侧门" : "园区月台"}。`),
          ]);
        },
      ]);

      const turnRes = (
        await hRead.api<{ replyText: string }>("POST", "/api/runtime/turn", {
          spaceId: snap.spaceId,
          conversationId: `conv_new_window_${reader}`,
          prompt: "新窗口核对：请给出 WO-8801 的衬垫材质与派送方式。",
        })
      ).data;

      const persisted = (
        await hRead.api<{ entries: ProjectedMemoryEntry[] }>(
          "GET",
          `/api/memory?spaceId=${encodeURIComponent(snap.spaceId)}&targetRef=WO-8801`,
        )
      ).data.entries;

      const diag = diagnoseMemoryContinuityOutcome({
        expectedMemoryPredicate: (e) => e.content.includes("牛皮瓦楞纸") || e.content.includes("二号冷库侧门"),
        authorizedPersistedEntries: persisted,
        deliveredModelContextText: deliveredWire,
        deliveredEvidencePredicate: (txt) => txt.includes("牛皮瓦楞纸") && txt.includes("二号冷库侧门"),
        modelAdoptedConstraint: turnRes.replyText.includes("牛皮瓦楞纸") && turnRes.replyText.includes("二号冷库侧门"),
        actionSucceeded: true,
      });

      assert.equal(diag.stage, "adopted_and_succeeded");
      assert.equal(diag.extractedCount >= 2, true);
    } finally {
      await hRead.daemon.close();
    }
  };

  await runReaderProbe(alphaSnap, "alpha");
  await runReaderProbe(betaSnap, "beta");
  await runReaderProbe(alphaSnap, "beta");
  await runReaderProbe(betaSnap, "alpha");

  // --- 5-Stage Failure Mode Attribution Verification ---
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-p1-diag-stage-"));
  t.after(() => fs.rmSync(workDir, { recursive: true, force: true }));
  const notePath = path.join(workDir, "spec.md");
  fs.writeFileSync(notePath, "纸张：待定\n", "utf8");

  const hDiag = await createP1DaemonHarness(t, "silan-p1-diag-");
  const { space: diagSpace } = (
    await hDiag.api<{ space: { id: string; compartmentId: string } }>("POST", "/api/spaces", {
      name: "五阶段失据诊断",
      mountedFolders: [workDir],
    })
  ).data;

  // Stage 1: extraction_miss
  hDiag.fauxA.setResponses([() => fauxAssistantMessage([fauxText("好的。")])]);
  await hDiag.api("POST", "/api/runtime/turn", {
    spaceId: diagSpace.id,
    conversationId: "conv_diag_seed",
    prompt: "这壶白茶稍微有点烫。",
  });
  for (let i = 0; i < 12; i += 1) await nextImmediate();
  const emptyEntries = (
    await hDiag.api<{ entries: ProjectedMemoryEntry[] }>("GET", `/api/memory?spaceId=${encodeURIComponent(diagSpace.id)}`)
  ).data.entries;
  assert.equal(
    diagnoseMemoryContinuityOutcome({
      expectedMemoryPredicate: (e) => e.content.includes("有点烫"),
      authorizedPersistedEntries: emptyEntries,
      deliveredModelContextText: "",
      deliveredEvidencePredicate: (txt) => txt.includes("有点烫"),
      modelAdoptedConstraint: false,
      actionSucceeded: true,
    }).stage,
    "extraction_miss",
  );

  await hDiag.api("POST", "/api/memory", {
    spaceId: diagSpace.id,
    layer: "L2",
    title: "装订线规格",
    content: "装订线采用锁线胶装工艺",
    evidenceQuote: "装订线采用锁线胶装工艺",
  });
  await hDiag.api("POST", "/api/memory", {
    spaceId: diagSpace.id,
    layer: "L1",
    title: "纸张要求",
    content: "内页统一采用 100g 道林纸",
    evidenceQuote: "内页统一采用 100g 道林纸",
  });
  const allPersisted = (
    await hDiag.api<{ entries: ProjectedMemoryEntry[] }>("GET", `/api/memory?spaceId=${encodeURIComponent(diagSpace.id)}`)
  ).data.entries;

  // Stage 2: retrieval_miss
  let noSearchWire = "";
  hDiag.fauxA.setResponses([
    (ctx) => {
      noSearchWire = JSON.stringify(ctx.messages.filter((m) => m.role !== "system"));
      return fauxAssistantMessage([fauxText("装订采用骑马钉。")]);
    },
  ]);
  await hDiag.api("POST", "/api/runtime/turn", {
    spaceId: diagSpace.id,
    conversationId: "conv_diag_ret_miss",
    prompt: "装订线用什么工艺？",
  });
  const retMiss = diagnoseMemoryContinuityOutcome({
    expectedMemoryPredicate: (e) => e.content.includes("锁线胶装"),
    authorizedPersistedEntries: allPersisted,
    deliveredModelContextText: noSearchWire,
    deliveredEvidencePredicate: (txt) => txt.includes("锁线胶装"),
    modelAdoptedConstraint: false,
    actionSucceeded: true,
  });
  assert.equal(retMiss.stage, "retrieval_miss");
  assert.equal(retMiss.retrievalMissSubreason, "not_queried_or_unmatched");

  // Stage 3: model_ignored
  let ignoredWire = "";
  hDiag.fauxA.setResponses([
    (ctx) => {
      ignoredWire = JSON.stringify(ctx.messages.filter((m) => m.role !== "system"));
      return fauxAssistantMessage([fauxText("内页采用 157g 亮光铜版纸。")]);
    },
  ]);
  const ignoredRes = (
    await hDiag.api<{ replyText: string }>("POST", "/api/runtime/turn", {
      spaceId: diagSpace.id,
      conversationId: "conv_diag_ignored",
      prompt: "写一下内页纸张方案。",
    })
  ).data;
  assert.equal(
    diagnoseMemoryContinuityOutcome({
      expectedMemoryPredicate: (e) => e.content.includes("100g 道林纸"),
      authorizedPersistedEntries: allPersisted,
      deliveredModelContextText: ignoredWire,
      deliveredEvidencePredicate: (txt) => txt.includes("100g 道林纸"),
      modelAdoptedConstraint: ignoredRes.replyText.includes("100g 道林纸"),
      actionSucceeded: true,
    }).stage,
    "model_ignored",
  );

  // Stage 4: action_failed
  let actionFailWire = "";
  let toolErrored = false;
  hDiag.fauxA.setResponses([
    (ctx) => {
      actionFailWire = JSON.stringify(ctx.messages.filter((m) => m.role !== "system"));
      return fauxAssistantMessage(
        [
          fauxToolCall(
            "files_patch_batch",
            {
              summary: "按记忆写入 100g 道林纸规格",
              files: [
                {
                  path: "spec.md",
                  expectedPreState: { existed: true, sha256: "0".repeat(64) },
                  textEdits: [{ oldText: "纸张：待定", newText: "纸张：内页统一采用 100g 道林纸" }],
                },
              ],
              notes: [],
            },
            { id: "tc_bad_sha" },
          ),
        ],
        { stopReason: "toolUse" },
      );
    },
    (ctx) => {
      const toolMsg = ctx.messages.find((m) => m.role === "toolResult");
      const parsedRes = parseToolResultsByCallId(ctx).get("tc_bad_sha") ?? {};
      toolErrored = Boolean(
        (toolMsg && "isError" in toolMsg && toolMsg.isError) ||
          typeof parsedRes.error === "string" ||
          (typeof parsedRes.rawText === "string" && /error|mismatch|conflict/i.test(parsedRes.rawText)),
      );
      return fauxAssistantMessage([fauxText("尝试写入 100g 道林纸时原稿指纹不匹配，未落盘。")]);
    },
  ]);
  await hDiag.api("POST", "/api/runtime/turn", {
    spaceId: diagSpace.id,
    conversationId: "conv_diag_action_fail",
    prompt: "把内页纸张要求写进 spec.md。",
    explicitWeight: "heavyweight",
  });
  assert.equal(toolErrored, true);
  assert.equal(fs.readFileSync(notePath, "utf8"), "纸张：待定\n");
  assert.equal(
    diagnoseMemoryContinuityOutcome({
      expectedMemoryPredicate: (e) => e.content.includes("100g 道林纸"),
      authorizedPersistedEntries: allPersisted,
      deliveredModelContextText: actionFailWire,
      deliveredEvidencePredicate: (txt) => txt.includes("100g 道林纸"),
      modelAdoptedConstraint: true,
      actionSucceeded: !toolErrored,
    }).stage,
    "action_failed",
  );
});
