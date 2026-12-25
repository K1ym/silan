import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { createModels, fauxAssistantMessage, fauxProvider, fauxText } from "@earendil-works/pi-ai";
import { createDaemon } from "../apps/daemon/src/index.ts";
import {
  classifyB2TemporalScope,
  distillUserOverrideFeedback,
  planB2PostTurnDistillation,
  recordUserOverrideFeedback,
} from "../packages/cognition/src/b2-semantic-distill.ts";
import { MarginNoteStore } from "../packages/cognition/src/margin-notes.ts";
import { compilePersonalWiki, initPersonalWikiCompilerSchema } from "../packages/cognition/src/personal-wiki-compiler.ts";
import { buildComparisonSamples, createPreferenceRecorder, promoteTrialPreference } from "../packages/cognition/src/preference-samples.ts";
import { LivingSynthesisStore } from "../packages/cognition/src/synthesis.ts";
import type { NoteDocument, WikiNoteStoragePort } from "../packages/contracts/src/index.ts";
import {
  calibrateBatchVectors,
  clusterWithCjkAntiCollapseGuard,
  enforceClusterSizeCap,
  verifyCjkClusterPair,
  type CjkClusterItem,
} from "../packages/memory/src/cjk-clustering-guard.ts";
import { runIdleConsolidationInTx, undoConsolidationBatchInTx } from "../packages/memory/src/consolidation.ts";
import { inspectHybridRetrievalAvailability } from "../packages/memory/src/hybrid-search.ts";
import { MemoryProjectionStore } from "../packages/memory/src/index.ts";
import { NoteStore } from "../packages/notes/src/index.ts";
import { loadBuiltinModelCatalog, resolveBestEmbeddingModelForGateway } from "../packages/ports/src/model/model-catalog.ts";
import { PreSendSecretScanner } from "../packages/secrets/src/index.ts";

const T0 = 1_766_500_000_000;
const DAY_MS = 86_400_000;

/**
 * Generates anisotropic 64-d embeddings mimicking `multilingual-e5-small` CJK cone collapse:
 * every pair of unrelated vectors sits in raw cosine [0.78, 0.92] along a shared cone axis,
 * while carrying distinct orthogonal semantic directions.
 */
function makeAnisotropicConeVector(topicIndex: number, jitterSeed = 0, dims = 64): number[] {
  const vec = new Array<number>(dims).fill(0);
  vec[0] = 0.72;
  vec[1] = 0.44;
  vec[2] = 0.28;
  vec[3] = 0.19;
  const p = 4 + ((topicIndex * 3) % (dims - 8));
  vec[p] = 0.36;
  vec[p + 1] = 0.21;
  if (jitterSeed !== 0) {
    const j = 4 + ((topicIndex * 7 + jitterSeed * 5) % (dims - 8));
    vec[j] += (jitterSeed % 2 === 0 ? 1 : -1) * 0.025;
  }
  return vec;
}

function rawCosine(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  return dot / Math.sqrt(na * nb);
}

function createMinimalWikiStorage(noteStore: NoteStore): WikiNoteStoragePort {
  const meta = new Map<string, { slug: string; status: "seed" | "growing" | "evergreen" | "active" | "archived" }>();
  const decorate = (doc: NoteDocument): NoteDocument => {
    const m = meta.get(doc.id);
    return m ? { ...doc, pageKind: "wiki", canonicalSlug: m.slug, wikiStatus: m.status, ownershipMode: "personal_mountable" } : doc;
  };
  return {
    findWikiPageBySlug(slug, opts) {
      for (const [id, m] of meta.entries()) {
        if (m.slug !== slug) continue;
        const doc = noteStore.getNote(id);
        if (doc && (!opts?.compartmentId || doc.compartmentId === opts.compartmentId)) return decorate(doc);
      }
      return null;
    },
    listWikiPages(opts) {
      const excl = new Set(opts?.excludedCompartmentIds ?? []);
      return [...meta.keys()]
        .map((id) => noteStore.getNote(id))
        .filter((d): d is NoteDocument => Boolean(d && !excl.has(d.compartmentId) && (!opts?.compartmentId || d.compartmentId === opts.compartmentId) && (!opts?.spaceId || d.spaceId === opts.spaceId)))
        .map(decorate);
    },
    createWikiPage(input) {
      const doc = noteStore.createNote({
        spaceId: input.spaceId, compartmentId: input.compartmentId, title: input.title, author: "silan",
        actorId: input.actorId, tags: [...(input.tags ?? [])], nowMs: input.nowMs,
        blocks: input.blocks.map((b) => ({ ...b, author: "silan", actorId: input.actorId })),
      });
      meta.set(doc.id, { slug: input.canonicalSlug, status: input.wikiStatus });
      return decorate(doc);
    },
    registerBlockSourceCompartments() {},
    listBacklinks(noteId) { return { noteId, incoming: [], outgoing: [], unresolvedTargets: [] }; },
    listAllWikiLinks() { return []; },
    deleteNoteIfUntouched(noteId, rev) {
      const doc = noteStore.getNote(noteId);
      if (!doc || doc.revision !== rev) return false;
      noteStore.deleteNote(noteId, doc.spaceId);
      meta.delete(noteId);
      return true;
    },
  };
}

// ============================================================================
// 1. CJK Anti-Collapse Guardrails (#1 Mean-Centered Quantile, #2 Max Size Cap,
//    #3 CJK Trigram + [[wikilinks]] / Entity Double-Verification) — 0 sqlite-vec
// ============================================================================

test("W2B-CJK-1: Defeats multilingual-e5-small 0.78-0.92 anisotropic cone collapse across 12 unrelated Chinese memories", async () => {
  const unrelatedTopics = [
    { id: "m_01", title: "手工面包发酵湿度记录", content: "面团基础发酵温度控制在二十六度，保持表皮湿润避免结壳。" },
    { id: "m_02", title: "东门菜场老店租金观察", content: "翻新改造后蔬菜摊位月租上涨四成，三家老铺被迫搬迁。" },
    { id: "m_03", title: "秋季高山露营睡袋温标", content: "海拔三千米夜间气温骤降，必须携带羽绒防潮垫与备用头灯。" },
    { id: "m_04", title: "儿童过敏原饮食避忌单", content: "外出聚餐需提前告知后厨避开腰果酱料与贝类海鲜调味。" },
    { id: "m_05", title: "巴赫二部创意曲视奏练习", content: "每日坚持七十二拍慢速分手练琴，稳固左手十六分音符均匀度。" },
    { id: "m_06", title: "云南古树普洱炭火焙茶", content: "竹筐低温慢焙四小时去除青味，静置两周后茶汤回甘明显。" },
    { id: "m_07", title: "阳台月季冬季重剪修枝", content: "霜降之后保留健壮主枝三节芽点，施足腐熟羊粪底肥过冬。" },
    { id: "m_08", title: "年度眼科体检眼压复查", content: "医生叮嘱每半年复查双侧眼压，减少深夜关灯刷手机时间。" },
    { id: "m_09", title: "京都鸭川民宿退改政策", content: "红叶季传统町屋支持入住前七日免费取消，清晨提供和式早膳。" },
    { id: "m_10", title: "自由泳长距离换气节奏", content: "每划水三次右侧抬头吸气，保持肩髋同步转动减少水阻。" },
    { id: "m_11", title: "手作皮具植鞣革封边蜡", content: "砂纸从四百目逐级打磨至两千目，配合蜂蜡木棒快速抛光。" },
    { id: "m_12", title: "家庭应急货币基金配置", content: "预留六个月生活刚需开销在随时可赎回的低风险现金账户。" },
  ];

  const items: CjkClusterItem[] = unrelatedTopics.map((t, idx) => ({
    ...t, modelId: "multilingual-e5-small", vector: makeAnisotropicConeVector(idx, 0, 64),
  }));
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      const sim = rawCosine(items[i]!.vector!, items[j]!.vector!);
      assert.ok(sim >= 0.78 && sim <= 0.92, `Fixture must have raw cosine in [0.78, 0.92], got ${sim}`);
    }
  }

  const res = clusterWithCjkAntiCollapseGuard(items);
  assert.equal(res.calibration.anisotropyDetected, true, "Must detect anisotropic CJK embedding cone");
  assert.equal(res.clusters.length, 12, "12 unrelated CJK items must NEVER collapse into a mega-cluster");
  assert.ok(res.clusters.every((c) => c.members.length === 1));
  assert.ok(res.rejectedPairCount > 0);

  // Store pure SQLite BLOB Int8 vectors and verify consolidation + Wiki compiler also refuse collapse
  const db = new DatabaseSync(":memory:");
  const memStore = new MemoryProjectionStore({ db, nowMs: () => T0 });
  const noteStore = new NoteStore({ db, nowMs: () => T0 });
  const marginStore = new MarginNoteStore({ db, nowMs: () => T0 });
  const wikiStorage = createMinimalWikiStorage(noteStore);
  initPersonalWikiCompilerSchema(db);
  try {
    for (const item of items) {
      memStore.upsertEntry({
        id: item.id, compartmentId: "cmp_cjk", scope: "space", spaceId: "spc_cjk", layer: "L2",
        title: item.title, content: item.content, provenance: "inferred", evidenceQuote: item.content, confidence: 0.8,
      });
      memStore.upsertVector({
        entityKind: "memory", entityId: item.id, compartmentId: "cmp_cjk", spaceId: "spc_cjk",
        modelId: "multilingual-e5-small", vector: item.vector!,
      });
    }
    const cons = runIdleConsolidationInTx(
      db,
      {
        compartmentId: "cmp_cjk",
        budget: { maxCostUsd: 1, dailyCostCapUsd: 1, maxItemsPerRun: 50, costPerItemUsd: 0.001, summaryMinLength: 280, nearDuplicateThreshold: 0.75 },
        utilityPruning: { enabled: false },
      },
      T0 + 1000,
    );
    assert.equal(cons.batch.mergedClusterCount, 0, "Anisotropic unrelated CJK memories must produce 0 merges");
    assert.ok(cons.skippedClusterCollapseCount > 0);

    const wiki = await compilePersonalWiki(
      { db, noteStore, memoryStore: memStore, marginNoteStore: marginStore, wikiStorage, defaultDailyBudgetUsd: 2.0, minClusterEvidence: 2, nowMs: () => T0 + 2000 },
      { compartmentId: "cmp_cjk", spaceId: "spc_cjk" },
    );
    assert.equal(wiki.batch.createdNoteIds.length, 0, "Unrelated anisotropic CJK memories must NOT form a giant Wiki seed page");
  } finally {
    marginStore.close();
    noteStore.close();
    memStore.close();
  }
});

test("W2B-CJK-2: Guardrail #2 hard maxClusterSize=8 forced split + Guardrail #3 CJK trigram / [[wikilinks]] / entity double-verification", () => {
  const backgroundNoise: CjkClusterItem[] = [
    { id: "bg_1", title: "摄影灯具色温测试", content: "棚拍持续灯保持五千六百开尔文色温稳定。", modelId: "bge-m3", vector: makeAnisotropicConeVector(14) },
    { id: "bg_2", title: "木工榫卯开槽尺寸", content: "燕尾榫斜度按一比六画线确保拼接牢固。", modelId: "bge-m3", vector: makeAnisotropicConeVector(15) },
  ];
  const relatedTwelve: CjkClusterItem[] = Array.from({ length: 12 }, (_, idx) => ({
    id: `win_${idx + 1}`,
    title: `冬季刊封面纸张打样记录 ${idx + 1}`,
    content: `冬季刊封面打样第 ${idx + 1} 轮：[[冬季刊排版规范]] 核对哑光纸色彩与覆膜质感，编号 SKU-WIN-01。`,
    tags: ["冬季刊"],
    modelId: "bge-m3",
    vector: makeAnisotropicConeVector(1, idx + 1),
  }));

  const grouped = clusterWithCjkAntiCollapseGuard([...relatedTwelve, ...backgroundNoise], { maxClusterSize: 8 });
  const winClusters = grouped.clusters.filter((c) => c.members.some((m) => m.id.startsWith("win_")));
  assert.ok(winClusters.length >= 2, `12 related items must split into >= 2 clusters under maxClusterSize=8, got ${winClusters.length}`);
  assert.ok(winClusters.every((c) => c.members.length <= 8), "No cluster may ever exceed maxClusterSize=8");
  assert.ok(grouped.forcedSplitCount >= 1);

  const splitBuckets = enforceClusterSizeCap(relatedTwelve, 8);
  assert.equal(splitBuckets.length, 2);
  assert.ok(splitBuckets.every((b) => b.length <= 8));
  assert.equal(splitBuckets.reduce((s, b) => s + b.length, 0), 12);

  // High centered cosine WITHOUT lexical/link/entity overlap MUST be rejected
  const fakeHighVecA: CjkClusterItem = { id: "no_lex_a", title: "量子退火算法推导", content: "绝热演化哈密顿量能隙决定采样收敛速度。", modelId: "bge-m3", vector: makeAnisotropicConeVector(3, 1) };
  const fakeHighVecB: CjkClusterItem = { id: "no_lex_b", title: "手工酸种面包整形", content: "高水合面团折叠四次提升面筋张力与气孔分布。", modelId: "bge-m3", vector: makeAnisotropicConeVector(3, 2) };
  const calNoLex = calibrateBatchVectors([fakeHighVecA, fakeHighVecB, ...backgroundNoise]);
  const rejectNoLex = verifyCjkClusterPair(fakeHighVecA, fakeHighVecB, calNoLex);
  assert.equal(rejectNoLex.passesVectorCalibration, true);
  assert.equal(rejectNoLex.passesCorroboration, false);
  assert.equal(rejectNoLex.canCluster, false, "High centered cosine without lexical/link/entity overlap must be rejected");

  // Adding explicit [[wikilink]] corroborates the pair
  const passWithLink = verifyCjkClusterPair(
    { ...fakeHighVecA, content: `${fakeHighVecA.content} 参见 [[跨学科专题页]]` },
    { ...fakeHighVecB, content: `${fakeHighVecB.content} 参见 [[跨学科专题页]]` },
    calNoLex,
  );
  assert.equal(passWithLink.passesCorroboration, true);
  assert.ok(passWithLink.sharedLinks.includes("跨学科专题页"));
  assert.equal(passWithLink.canCluster, true);
});

// ============================================================================
// 2. B2 Cross-Wording ("一般用") + assistantReply Draft State + Temporal Scope
//    + User Override Feedback + Gateway Embedding Auto-Resolve & Honest lexical_only
// ============================================================================

test("W2B-B2-1: Cross-wording ('一般用'), assistantReply draft status, temporal scope separation, and user override feedback work across models", async (t) => {
  const prompt = "冬季刊封面一般用哑光纸，因为上一期在灯下反光。这期例外改用亮光纸，下期恢复哑光纸。";
  const reply = "冬季刊给印厂的回信仍是草稿，尚未发送。";
  const plan = planB2PostTurnDistillation({ userPrompt: prompt, assistantReply: reply, nowMs: T0 });

  assert.equal(plan.hasExceptionSeparation, true, "Must separate long_term_preference from current_period_exception");
  assert.equal(plan.hasDraftStatus, true, "Must extract draft/unsent status from assistantReply");

  const baseline = plan.candidates.find((c) => c.temporalScope === "long_term_preference");
  const exception = plan.candidates.find((c) => c.temporalScope === "current_period_exception");
  const draft = plan.candidates.find((c) => c.temporalScope === "draft_status");
  assert.ok(baseline && baseline.content.includes("一般用哑光纸") && baseline.validUntilMs === null);
  assert.ok(baseline.rationale?.includes("灯下反光"));
  assert.ok(exception && exception.content.includes("这期例外改用亮光纸") && exception.validUntilMs !== null);
  assert.ok(exception.revertCondition?.includes("下期恢复哑光纸"));
  assert.ok(draft && draft.sourceRole === "assistant_reply" && draft.content.includes("尚未发送"));
  assert.ok(draft.tags.includes("src:assistant_reply") && draft.tags.includes("status:draft_unsent"));

  const enScope = classifyB2TemporalScope("Normally we use matte stock; exception this round switch to gloss and revert next issue.");
  assert.equal(enScope.temporalScope, "current_period_exception");

  // User override / undo feedback distillation + secret fail-closed guard
  const memStore = new MemoryProjectionStore({ nowMs: () => T0 });
  const scanner = new PreSendSecretScanner();
  try {
    const overrideRes = recordUserOverrideFeedback(
      memStore,
      {
        spaceId: "spc_pub", compartmentId: "cmp_pub", feedbackKind: "manual_override", targetTitle: "冬季刊封面工艺",
        previousContent: "使用亮光纸烫银工艺", overrideContent: "本次改用哑光特种纸，下期恢复标准纸张",
        userReason: "展台灯光太强会反光", nowMs: T0,
      },
      { scanSecret: (txt) => scanner.scan(txt) },
    );
    assert.equal(overrideRes.stored, true);
    assert.ok(overrideRes.entry);
    assert.equal(overrideRes.distilled.isExceptionOverride, true);
    assert.equal(overrideRes.entry.layer, "L1");
    assert.equal(overrideRes.entry.pinned, false);
    assert.ok(overrideRes.entry.validToMs !== null && overrideRes.entry.validToMs > T0);
    assert.ok(overrideRes.entry.tags.includes("feedback:user_override"));

    const secretOverride = recordUserOverrideFeedback(
      memStore,
      {
        spaceId: "spc_pub", compartmentId: "cmp_pub", feedbackKind: "undo_ai_edit", targetTitle: "配置备份",
        previousContent: "old", overrideContent: `token=${["sk", "proj", "ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890abcd"].join("-")}`, nowMs: T0,
      },
      { scanSecret: (txt) => scanner.scan(txt) },
    );
    assert.equal(secretOverride.stored, false);
    assert.equal(secretOverride.entry, null);
    assert.equal(
      distillUserOverrideFeedback({
        spaceId: "spc_pub", compartmentId: "cmp_pub", feedbackKind: "undo_ai_edit", targetTitle: "标题格式",
        previousContent: "采用长段落", overrideContent: "一般用短条目", nowMs: T0,
      }).temporalScope,
      "long_term_preference",
    );
  } finally {
    memStore.close();
  }

  // End-to-end daemon test: Turn 1 on model A with "一般用" + assistantReply draft -> Turn 2 on model B in fresh conversation
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-w2b-b2-e2e-"));
  const fauxA = fauxProvider({ api: "openai-responses", provider: "faux-model-a" });
  const fauxB = fauxProvider({ api: "openai-responses", provider: "faux-model-b" });
  const models = createModels();
  models.setProvider(fauxA.provider);
  models.setProvider(fauxB.provider);

  let modelBInitialContext = "";
  fauxA.setResponses([() => fauxAssistantMessage([fauxText(reply)])]);
  fauxB.setResponses([
    (ctx) => {
      modelBInitialContext = JSON.stringify(ctx.messages);
      return fauxAssistantMessage([fauxText("已找回冬季刊全部纸张偏好、本期例外与草稿未发送状态。")]);
    },
  ]);

  const daemon = await createDaemon({
    dataDir, port: 0, models, disableExternalHarnesses: true, watchS2Assets: false,
    defaultModel: { provider: fauxA.provider.id, modelId: fauxA.models[0]!.id },
  });
  t.after(async () => {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const post = async (route: string, body: unknown) => {
    const res = await fetch(`${daemon.url}${route}`, {
      method: "POST",
      headers: { authorization: `Bearer ${daemon.authToken}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const json = await res.json();
    assert.ok(res.ok, JSON.stringify(json));
    return json;
  };

  const { space } = (await post("/api/spaces", { name: "刊物编辑室" })) as { space: { id: string } };
  await post("/api/runtime/turn", { spaceId: space.id, conversationId: "conv_issue_a", prompt, explicitWeight: "heavyweight" });

  const deadline = Date.now() + 2500;
  let memText = "";
  while (Date.now() < deadline) {
    const res = await fetch(`${daemon.url}/api/memory?spaceId=${encodeURIComponent(space.id)}`, {
      headers: { authorization: `Bearer ${daemon.authToken}` },
    });
    memText = await res.text();
    if (memText.includes("哑光纸") && memText.includes("尚未发送")) break;
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.ok(memText.includes("哑光纸"), "Cross-wording '一般用' must distill baseline preference");
  assert.ok(memText.includes("这期例外"), "Current-period exception must distill separately");
  assert.ok(memText.includes("尚未发送"), "assistantReply draft/unsent status must distill into memory");

  await post("/api/runtime/turn", {
    spaceId: space.id, conversationId: "conv_issue_b", provider: fauxB.provider.id,
    modelId: fauxB.models[0]!.id, prompt: "继续处理冬季刊封面和给印厂的回信。", explicitWeight: "heavyweight",
  });
  for (const marker of ["哑光纸", "灯下反光", "这期例外", "下期恢复", "尚未发送"]) {
    assert.ok(modelBInitialContext.includes(marker), `Cross-model fresh conversation must surface '${marker}'`);
  }
});

test("W2B-B2-2: resolveBestEmbeddingModelForGateway auto-discovers bound gateway embeddings and honestly reports lexical_only", () => {
  const catalog = loadBuiltinModelCatalog();
  const openaiBest = resolveBestEmbeddingModelForGateway(catalog, "openai");
  assert.equal(openaiBest.retrievalMode, "hybrid");
  assert.ok(openaiBest.modelId && openaiBest.modelId.includes("embedding"));

  const gatewayWithEmbed = resolveBestEmbeddingModelForGateway(catalog, {
    providerId: "relay-1",
    gatewayModels: ["gpt-4o", "bge-reranker-v2-m3", "siliconflow/Qwen/Qwen3-Embedding-4B"],
  });
  assert.equal(gatewayWithEmbed.retrievalMode, "hybrid");
  assert.equal(gatewayWithEmbed.modelId, "siliconflow/Qwen/Qwen3-Embedding-4B");

  const chatOnlyGateway = resolveBestEmbeddingModelForGateway(catalog, {
    providerId: "relay-chat-only",
    gatewayModels: ["gpt-4o", "claude-sonnet-4-5", "BAAI/bge-reranker-v2-m3"],
  });
  assert.equal(chatOnlyGateway.retrievalMode, "lexical_only");
  assert.equal(chatOnlyGateway.modelId, null);
  assert.equal(resolveBestEmbeddingModelForGateway(catalog, "anthropic").retrievalMode, "lexical_only");
  assert.equal(resolveBestEmbeddingModelForGateway(catalog, null).retrievalMode, "lexical_only");

  const memStore = new MemoryProjectionStore({ nowMs: () => T0 });
  try {
    memStore.upsertEntry({
      compartmentId: "cmp_lex", scope: "space", spaceId: "spc_lex", layer: "L2",
      title: "冬季刊纸张标准", content: "一般用哑光纸防止反光", provenance: "stated", evidenceQuote: "一般用哑光纸", confidence: 0.9,
    });
    const avail = inspectHybridRetrievalAvailability(memStore.getDatabase(), { spaceId: "spc_lex" });
    assert.equal(avail.retrievalMode, "lexical_only");
    assert.equal(avail.modelId, null);

    const searchZeroVec = memStore.searchHybrid(
      { query: "哑光纸", queryVector: [0, 0, 0, 0], modelId: "missing-model", spaceId: "spc_lex" },
      { actorId: "human:lev", spaceId: "spc_lex" },
    );
    assert.equal(searchZeroVec.retrievalMode, "lexical_only");
    assert.equal(searchZeroVec.modelId, null);
    assert.ok(searchZeroVec.hits.length >= 1);
  } finally {
    memStore.close();
  }
});

// ============================================================================
// 3. Dual-Speed Preference Trial Layer + Sleep-Time Low-Utility Pruning & Undo
// ============================================================================

test("W2B-PREF-1: Dual-speed preference trial lands in L1 unpinned first and promotes to L0+pinned + LivingSynthesis only on recurrence >= 2 or explicit confirm", async () => {
  const memStore = new MemoryProjectionStore({ nowMs: () => T0 });
  const synStore = new LivingSynthesisStore();
  try {
    const recorder = createPreferenceRecorder({
      memoryStore: memStore, synthesisStore: synStore, nowMs: () => T0,
      authenticator: (cred: { token: string }) =>
        cred.token === "human-ok"
          ? { ok: true, actorId: "human:lev", principal: "lev", isHuman: true, allowedSpaceIds: ["spc_edit"] }
          : { ok: false },
    });
    const caller = await recorder.authorizeCaller({ token: "human-ok" });
    const sampleSet = buildComparisonSamples({
      spaceId: "spc_edit", compartmentId: "cmp_edit", dimension: "density", promptContext: "月度刊物审校总结", nowMs: T0,
    });

    const first = recorder.recordSampleChoice({
      sampleSet,
      choice: {
        chosenSampleId: sampleSet.samples[0]!.id,
        applicableConditions: ["月度复盘与刊物大纲"],
        exclusionBoundaries: ["法律条款逐字核对时不得简略"],
      },
      caller,
      nowMs: T0 + 1000,
    });
    assert.equal(first.promotionStatus, "trial");
    assert.equal(first.recurrenceCount, 1);
    assert.equal(first.memoryEntry.layer, "L1");
    assert.equal(first.memoryEntry.pinned, false);
    assert.ok(first.memoryEntry.tags.includes("preference:trial"));
    assert.ok(first.memoryEntry.tags.includes("trial:count:1"));
    assert.ok(first.memoryEntry.content.includes("月度复盘与刊物大纲"));
    assert.ok(first.memoryEntry.content.includes("法律条款逐字核对时不得简略"));
    assert.equal(synStore.getLatest("spc_edit"), null, "Trial preference must NOT write into LivingSynthesis yet");

    const notYet = promoteTrialPreference(
      { memoryStore: memStore, synthesisStore: synStore, nowMs: () => T0 + 2000 },
      { spaceId: "spc_edit", compartmentId: "cmp_edit", dimension: "density", level: sampleSet.samples[0]!.level, recurrenceCount: 1, explicitPermanentConfirm: false },
    );
    assert.equal(notYet.promoted, false);
    assert.equal(notYet.memoryEntry.layer, "L1");
    assert.equal(notYet.memoryEntry.pinned, false);

    const promoted = recorder.promoteTrialPreference({
      spaceId: "spc_edit", compartmentId: "cmp_edit", dimension: "density", level: sampleSet.samples[0]!.level,
      caller, recurrenceCount: 2, nowMs: T0 + 3000,
    });
    assert.equal(promoted.promoted, true);
    assert.equal(promoted.memoryEntry.layer, "L0");
    assert.equal(promoted.memoryEntry.pinned, true);
    assert.ok(promoted.memoryEntry.tags.includes("preference:promoted"));
    assert.ok(promoted.synthesisRevision && promoted.synthesisRevision >= 1);
    assert.ok(synStore.getLatest("spc_edit")?.goalAndJudgment.some((l) => l.humanStated && l.text.includes("density=")));

    const toneSet = buildComparisonSamples({
      spaceId: "spc_edit", compartmentId: "cmp_edit", dimension: "tone", promptContext: "对外合作邮件语气", nowMs: T0 + 4000,
    });
    const immediateConfirm = recorder.recordSampleChoice({
      sampleSet: toneSet,
      choice: { chosenSampleId: toneSet.samples[1]!.id, explicitPermanentConfirm: true },
      caller,
      nowMs: T0 + 5000,
    });
    assert.equal(immediateConfirm.promotionStatus, "promoted");
    assert.equal(immediateConfirm.memoryEntry.layer, "L0");
    assert.equal(immediateConfirm.memoryEntry.pinned, true);
  } finally {
    synStore.close();
    memStore.close();
  }
});

test("W2B-PRUNE-1: Sleep-time low-utility demotion & archival skips pinned/manually-locked entries and fully reverts on undoConsolidationBatch", () => {
  const oldTs = T0 - 45 * DAY_MS;
  const db = new DatabaseSync(":memory:");
  const memStore = new MemoryProjectionStore({ db, nowMs: () => oldTs });
  try {
    memStore.upsertEntry({
      id: "mem_pinned_guard", compartmentId: "cmp_prune", scope: "space", spaceId: "spc_prune", layer: "L2",
      title: "置顶长期约定", content: "不可归档的置顶规则", provenance: "stated", evidenceQuote: "置顶规则",
      confidence: 0.2, decayScore: 0.1, pinned: true, recordedAtMs: oldTs,
    });
    memStore.upsertEntry({
      id: "mem_locked_guard", compartmentId: "cmp_prune", scope: "space", spaceId: "spc_prune", layer: "L2",
      title: "人工锁定规则", content: "不可归档的人工锁定条目", provenance: "stated", evidenceQuote: "人工锁定",
      confidence: 0.2, decayScore: 0.1, pinned: false, tags: ["manual_lock"], recordedAtMs: oldTs,
    });
    memStore.upsertEntry({
      id: "mem_low_demote", compartmentId: "cmp_prune", scope: "space", spaceId: "spc_prune", layer: "L2",
      title: "旧次要线索", content: "很久之前提到的弱信号备注", provenance: "inferred", evidenceQuote: "弱信号",
      confidence: 0.5, decayScore: 0.6, recordedAtMs: oldTs,
    });
    memStore.upsertEntry({
      id: "mem_very_low_archive", compartmentId: "cmp_prune", scope: "space", spaceId: "spc_prune", layer: "L2",
      title: "过期极低效用草稿碎片", content: "极低置信度且已衰减的过期碎片", provenance: "inferred", evidenceQuote: "过期碎片",
      confidence: 0.3, decayScore: 0.4, recordedAtMs: oldTs,
    });

    const cons = runIdleConsolidationInTx(
      db,
      {
        compartmentId: "cmp_prune",
        budget: { maxCostUsd: 1, dailyCostCapUsd: 1, maxItemsPerRun: 20, costPerItemUsd: 0.001, summaryMinLength: 280, nearDuplicateThreshold: 0.8 },
        utilityPruning: { enabled: true, minAgeDays: 30, archiveUtilityThreshold: 0.2, demoteUtilityThreshold: 0.4 },
      },
      T0,
    );
    assert.deepStrictEqual(cons.demotedEntryIds, ["mem_low_demote"]);
    assert.deepStrictEqual(cons.archivedEntryIds, ["mem_very_low_archive"]);

    const ctx = { actorId: "human:lev", spaceId: "spc_prune", asOfMs: T0 };
    assert.equal(memStore.openMemory("mem_pinned_guard", ctx)?.lifecycleState, "active");
    assert.equal(memStore.openMemory("mem_locked_guard", ctx)?.lifecycleState, "active");
    const demoted = memStore.openMemory("mem_low_demote", ctx)!;
    assert.equal(demoted.decayScore, 0.3);
    assert.ok(demoted.tags.includes("consolidated:demoted"));
    assert.equal(memStore.openMemory("mem_very_low_archive", ctx), null);
    assert.equal(memStore.openMemory("mem_very_low_archive", ctx, { includeArchived: true })?.lifecycleState, "archived");

    const undo = undoConsolidationBatchInTx(db, cons.batch.batchId, T0 + 1000);
    assert.ok(undo.restoredEntryIds.includes("mem_low_demote"));
    assert.ok(undo.restoredEntryIds.includes("mem_very_low_archive"));

    const restoredDemote = memStore.openMemory("mem_low_demote", ctx)!;
    assert.equal(restoredDemote.decayScore, 0.6);
    assert.equal(restoredDemote.tags.includes("consolidated:demoted"), false);
    const restoredArchive = memStore.openMemory("mem_very_low_archive", ctx)!;
    assert.equal(restoredArchive.lifecycleState, "active");
    assert.equal(restoredArchive.decayScore, 0.4);
  } finally {
    memStore.close();
  }
});
