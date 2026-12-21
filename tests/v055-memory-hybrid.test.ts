import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  CompartmentShreddedError,
  MemoryProjectionStore,
  computeEmbeddingContentHash,
  cosineSimilarityInt8,
  deleteMemoryLineageInDb,
  dequantizeInt8ToFloat32,
  dotProductInt8,
  insertProvenanceEdgesInTx,
  quantizeFloat32ToInt8,
} from "../packages/memory/src/index.ts";

const BASE_TIME = 1_770_000_000_000;
const MODEL_ID = "bge-m3-int8-512";

/** Deterministic sparse semantic vector builder over a 64d concept basis (or 512d with padding). */
function makeConceptVector(weights: Readonly<Record<number, number>>, dims = 64): number[] {
  const vec = new Array<number>(dims).fill(0);
  for (const [idxStr, val] of Object.entries(weights)) {
    const idx = Number(idxStr);
    if (idx >= 0 && idx < dims) vec[idx] = val;
  }
  return vec;
}

/** Deterministic PRNG (Mulberry32) for reproducible 2,000 × 512d benchmark vectors. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeRandomVector(dims: number, rng: () => number): number[] {
  const out = new Array<number>(dims);
  for (let i = 0; i < dims; i++) {
    out[i] = rng() * 2 - 1;
  }
  return out;
}

test("M2-A Test 1 (Ablation & Quantization): Bilingual Hybrid RRF Recall@10 beats pure FTS5 by >= +10pp while preserving exact keyword precision", () => {
  // 1a. Verify MRL quantization + dequantization + Int8 cosine/dot helpers
  const fullVec = makeConceptVector({ 0: 0.9, 1: -0.4, 2: 0.2, 10: 0.7, 30: -0.5 }, 64);
  const q32 = quantizeFloat32ToInt8(fullVec, 32);
  assert.equal(q32.dims, 32);
  assert.equal(q32.blob.byteLength, 32);
  assert.ok(q32.normScale > 0);
  const deq = dequantizeInt8ToFloat32(q32.blob, q32.normScale);
  assert.equal(deq.length, 32);
  assert.ok(cosineSimilarityInt8(q32.blob, q32.blob) > 0.9999);
  assert.ok(dotProductInt8(q32.blob, q32.blob) > 0);
  assert.match(computeEmbeddingContentHash("hello 世界"), /^[a-f0-9]{16}$/);

  const store = new MemoryProjectionStore({ nowMs: () => BASE_TIME });
  try {
    interface CorpusDoc {
      id: string;
      title: string;
      content: string;
      tags: string[];
      vec: number[];
      provenance?: "verified" | "stated" | "claimed" | "inferred" | "peer";
      pinned?: boolean;
      recordedAtMs?: number;
    }

    // 24 bilingual memories across writer/researcher, bakery shop-owner, and developer domains
    const corpus: CorpusDoc[] = [
      // Writer / Urban Researcher domain
      {
        id: "mem_w1",
        title: "菜场改造后老商户流失观察",
        content: "实地走访东门菜场，翻新后摊位月租上涨四成，三家经营二十年的老铺被迫迁离。",
        tags: ["田野调查", "城市更新"],
        vec: makeConceptVector({ 0: 1.0, 1: 0.85, 2: 0.3 }),
      },
      {
        id: "mem_w2",
        title: "独立书店夜间沙龙记录",
        content: "周五晚间读者围读非虚构作品，现场讨论城市记忆与口述史采编方式。",
        tags: ["书店", "口述史"],
        vec: makeConceptVector({ 3: 1.0, 4: 0.7 }),
      },
      {
        id: "mem_w3",
        title: "出版社二审修改意见",
        content: "编辑建议删减第三章重复引文，补充 ISBN 978-7-111-64209-1 参考目录页码。",
        tags: ["出版", "书稿"],
        vec: makeConceptVector({ 5: 1.0, 6: 0.6 }),
      },
      {
        id: "mem_w4",
        title: "旧城改造口述访谈提纲",
        content: "聚焦老街坊对公共空间变迁的真实感受，记录租金与客流变化。",
        tags: ["访谈", "社区"],
        vec: makeConceptVector({ 0: 0.85, 1: 0.75, 4: 0.4 }),
      },
      {
        id: "mem_w5",
        title: "Long-form essay pacing checklist",
        content: "Open with a grounded sensory scene, alternate structural tension with concrete evidence quotes.",
        tags: ["writing", "craft"],
        vec: makeConceptVector({ 7: 1.0, 8: 0.7 }),
      },
      {
        id: "mem_w6",
        title: "Archival newspaper microfilm notes",
        content: "Municipal library reel #44 documents the 1987 riverfront tramway closure.",
        tags: ["archive", "history"],
        vec: makeConceptVector({ 9: 1.0, 4: 0.5 }),
      },
      // Shop-owner / Community Bakery domain
      {
        id: "mem_b1",
        title: "进口黄油报价调整通知",
        content: "供应商周三发函，法国发酵黄油批发价由 59 元涨至 68 元/公斤，下月起执行。",
        tags: ["采购", "乳制品"],
        vec: makeConceptVector({ 10: 1.0, 11: 0.9, 12: 0.4 }),
        provenance: "verified",
      },
      {
        id: "mem_b2",
        title: "海盐焦糖泡芙试吃反馈",
        content: "五位熟客尝完春季新品后表示内馅糖度偏高，建议减糖 15% 并增加海盐风味。",
        tags: ["新品", "烘焙配方"],
        vec: makeConceptVector({ 13: 1.0, 14: 0.9 }),
      },
      {
        id: "mem_b3",
        title: "礼盒包装厂打样进度",
        content: "牛皮纸六粒装手提盒首批打样预计周五送达门店，需核对防油衬纸厚度。",
        tags: ["包装", "供应链"],
        vec: makeConceptVector({ 15: 1.0, 11: 0.4 }),
      },
      {
        id: "mem_b4",
        title: "周末早市客单价统计",
        content: "周六上午八点至十一点现烤可颂售出 142 只，搭配美式咖啡套餐转化率最高。",
        tags: ["营收", "门店"],
        vec: makeConceptVector({ 16: 1.0, 13: 0.3 }),
      },
      {
        id: "mem_b5",
        title: "Oven deck calibration log",
        content: "Upper hearth element runs 8C hotter on the right side; rotate sourdough trays at minute 18.",
        tags: ["bakery", "equipment"],
        vec: makeConceptVector({ 17: 1.0, 14: 0.3 }),
      },
      {
        id: "mem_b6",
        title: "Cold-chain milk delivery window",
        content: "Pasture dairy truck arrives strictly before 06:30 AM at the rear alley gate.",
        tags: ["dairy", "logistics"],
        vec: makeConceptVector({ 10: 0.65, 18: 1.0 }),
      },
      // Developer / Architect domain
      {
        id: "mem_d1",
        title: "SQLite WAL checkpoint failure postmortem",
        content: "Incident ERR_WAL_409 occurred because a long-lived reader held a shared lock during vacuum.",
        tags: ["sqlite", "incident"],
        vec: makeConceptVector({ 20: 1.0, 21: 0.9 }),
        provenance: "verified",
      },
      {
        id: "mem_d2",
        title: "客户端加密擦除合规要求",
        content: "客户项目结束后须触发彻底遗忘流程，确保磁盘库文件与日志区零字节残留。",
        tags: ["隐私", "合规"],
        vec: makeConceptVector({ 22: 1.0, 23: 0.95 }),
        pinned: true,
      },
      {
        id: "mem_d3",
        title: "多语言检索分桶评估",
        content: "对比 512 维对称量化与浮点索引，内存占用缩减四倍且前十召回几乎无损。",
        tags: ["检索", "量化"],
        vec: makeConceptVector({ 24: 1.0, 25: 0.85 }),
      },
      {
        id: "mem_d4",
        title: "API gateway timeout budget",
        content: "Upstream embedding requests use a 12s abort controller with bounded retry backoff.",
        tags: ["gateway", "resilience"],
        vec: makeConceptVector({ 26: 1.0, 27: 0.8 }),
      },
      {
        id: "mem_d5",
        title: "Offline-first sync conflict rule",
        content: "Never overwrite user-authored blocks during background compilation; emit a quiet margin note.",
        tags: ["sync", "architecture"],
        vec: makeConceptVector({ 28: 1.0, 29: 0.85 }),
      },
      {
        id: "mem_d6",
        title: "Kubernetes ingress TLS renewal note",
        content: "Cert-manager rotates wildcard certificates 30 days ahead of expiry via DNS-01.",
        tags: ["infra", "tls"],
        vec: makeConceptVector({ 30: 1.0, 31: 0.7 }),
      },
      // Additional neutral personal memories (parenting, health, travel, finance, learning)
      {
        id: "mem_p1",
        title: "秋季露营装备清单",
        content: "保暖睡袋温标需低于零度，另备头灯备用电池与防潮铝箔垫。",
        tags: ["户外", "出行"],
        vec: makeConceptVector({ 35: 1.0, 36: 0.8 }),
      },
      {
        id: "mem_p2",
        title: "年度体检眼科复查提醒",
        content: "医生叮嘱每半年复查眼压并减少深夜暗光环境下阅读电子屏幕。",
        tags: ["健康", "复查"],
        vec: makeConceptVector({ 37: 1.0, 38: 0.8 }),
      },
      {
        id: "mem_p3",
        title: "Piano sight-reading practice routine",
        content: "Spend 15 minutes daily on Bach two-part inventions at 72 BPM before repertoire pieces.",
        tags: ["music", "learning"],
        vec: makeConceptVector({ 39: 1.0, 40: 0.8 }),
      },
      {
        id: "mem_p4",
        title: "家庭应急储蓄配置原则",
        content: "保留六个月基本生活费在随时可赎回的货币基金账户，不参与高波动资产。",
        tags: ["理财", "家庭"],
        vec: makeConceptVector({ 41: 1.0, 42: 0.8 }),
      },
      {
        id: "mem_p5",
        title: "孩子过敏原检测报告",
        content: "尘螨与腰果轻度阳性，外出就餐需提前告知厨房避开坚果酱料。",
        tags: ["家庭", "健康"],
        vec: makeConceptVector({ 43: 1.0, 38: 0.4 }),
      },
      {
        id: "mem_p6",
        title: "京都红叶季民宿预订",
        content: "鸭川沿岸町屋支持入住前七天免费取消，含次日清晨和式早餐。",
        tags: ["旅行", "住宿"],
        vec: makeConceptVector({ 44: 1.0, 36: 0.4 }),
      },
    ];

    for (const doc of corpus) {
      store.upsertEntry({
        id: doc.id,
        compartmentId: "cmp_personal",
        scope: "space",
        spaceId: "space_main",
        layer: "L2",
        title: doc.title,
        content: doc.content,
        provenance: doc.provenance ?? "stated",
        evidenceQuote: doc.content.slice(0, 40),
        confidence: 0.92,
        pinned: doc.pinned ?? false,
        recordedAtMs: doc.recordedAtMs ?? BASE_TIME,
        tags: doc.tags,
      });
      store.upsertVector({
        entityKind: "memory",
        entityId: doc.id,
        compartmentId: "cmp_personal",
        spaceId: "space_main",
        scope: "space",
        modelId: MODEL_ID,
        vector: doc.vec,
        contentText: `${doc.title}\n${doc.content}`,
      });
    }

    const ctx = { actorId: "human:lev", spaceId: "space_main" };

    // Semantic / synonym / cross-language queries where FTS5 misses while vectors hit
    const semanticQueries: Array<{ query: string; queryVector: number[]; expectedId: string }> = [
      {
        query: "社区空间续租难",
        queryVector: makeConceptVector({ 0: 0.95, 1: 0.9 }),
        expectedId: "mem_w1",
      },
      {
        query: "baking butter price surge",
        queryVector: makeConceptVector({ 10: 0.95, 11: 0.9 }),
        expectedId: "mem_b1",
      },
      {
        query: "上次说太甜的是哪款点心",
        queryVector: makeConceptVector({ 13: 0.95, 14: 0.9 }),
        expectedId: "mem_b2",
      },
      {
        query: "client NDA zero residue erasure",
        queryVector: makeConceptVector({ 22: 0.95, 23: 0.95 }),
        expectedId: "mem_d2",
      },
      {
        query: "512d int8 quantization memory footprint",
        queryVector: makeConceptVector({ 24: 0.95, 25: 0.9 }),
        expectedId: "mem_d3",
      },
      {
        query: "protect human written blocks during sleep compile",
        queryVector: makeConceptVector({ 28: 0.95, 29: 0.9 }),
        expectedId: "mem_d5",
      },
      {
        query: "cold weather camping sleeping bag gear",
        queryVector: makeConceptVector({ 35: 0.95, 36: 0.85 }),
        expectedId: "mem_p1",
      },
      {
        query: "child nut allergy restaurant warning",
        queryVector: makeConceptVector({ 43: 0.98, 38: 0.35 }),
        expectedId: "mem_p5",
      },
    ];

    // Exact-number / exact-code queries where lexical precision must be preserved at Rank #1
    const exactQueries: Array<{ query: string; queryVector: number[]; expectedId: string }> = [
      {
        query: "ERR_WAL_409",
        queryVector: makeConceptVector({ 20: 0.6, 21: 0.5, 26: 0.5 }),
        expectedId: "mem_d1",
      },
      {
        query: "978-7-111-64209-1",
        queryVector: makeConceptVector({ 5: 0.5, 7: 0.6 }),
        expectedId: "mem_w3",
      },
      {
        query: "68 元",
        queryVector: makeConceptVector({ 10: 0.5, 15: 0.5 }),
        expectedId: "mem_b1",
      },
    ];

    const allEval = [...semanticQueries, ...exactQueries];
    let lexicalHitsAt10 = 0;
    let hybridHitsAt10 = 0;

    for (const q of allEval) {
      const lexRes = store.searchHybrid({ query: q.query, limit: 10 }, ctx);
      assert.equal(lexRes.retrievalMode, "lexical_only");
      if (lexRes.hits.some((h) => h.memoryId === q.expectedId)) {
        lexicalHitsAt10 += 1;
      }

      const hybRes = store.searchHybrid(
        { query: q.query, queryVector: q.queryVector, modelId: MODEL_ID, limit: 10 },
        ctx,
      );
      assert.equal(hybRes.retrievalMode, "hybrid");
      assert.equal(hybRes.modelId, MODEL_ID);
      if (hybRes.hits.some((h) => h.memoryId === q.expectedId)) {
        hybridHitsAt10 += 1;
      }
    }

    const lexicalRecall = lexicalHitsAt10 / allEval.length;
    const hybridRecall = hybridHitsAt10 / allEval.length;
    const recallGainPp = (hybridRecall - lexicalRecall) * 100;
    console.log(
      `[M2-A Ablation] ${allEval.length}-query bilingual Recall@10: lexical=${lexicalHitsAt10}/${allEval.length} (${(lexicalRecall * 100).toFixed(1)}%), hybrid=${hybridHitsAt10}/${allEval.length} (${(hybridRecall * 100).toFixed(1)}%), delta=+${recallGainPp.toFixed(1)}pp`,
    );

    assert.ok(
      recallGainPp >= 10,
      `Expected Hybrid Recall@10 gain >= +10pp over lexical, got lexical=${(lexicalRecall * 100).toFixed(1)}% hybrid=${(hybridRecall * 100).toFixed(1)}% (gain=+${recallGainPp.toFixed(1)}pp)`,
    );
    assert.equal(hybridRecall, 1.0, "Hybrid RRF should achieve 100% Recall@10 on evaluation set");

    // Verify exact-number / exact-code precision stays Rank #1
    for (const eq of exactQueries) {
      const res = store.searchHybrid(
        { query: eq.query, queryVector: eq.queryVector, modelId: MODEL_ID, limit: 5 },
        ctx,
      );
      assert.equal(res.hits[0]?.memoryId, eq.expectedId, `Exact query '${eq.query}' must rank ${eq.expectedId} #1`);
      assert.ok(res.hits[0]!.matchSources.includes("lexical"));
    }

    // Verify Route C: pinned zero-decay vs unpinned aged entry + provenance boost ordering
    const oldTs = BASE_TIME - 180 * 86_400_000;
    const sharedVec = makeConceptVector({ 55: 1.0, 56: 0.9 });
    store.upsertEntry({
      id: "mem_pinned_old",
      compartmentId: "cmp_personal",
      scope: "space",
      spaceId: "space_main",
      layer: "L2",
      title: "Pinned old verified principle",
      content: "Core writing principle pinned forever.",
      provenance: "verified",
      evidenceQuote: "Core writing principle pinned forever.",
      confidence: 0.7,
      pinned: true,
      recordedAtMs: oldTs,
      validFromMs: oldTs,
    });
    store.upsertEntry({
      id: "mem_unpinned_old",
      compartmentId: "cmp_personal",
      scope: "space",
      spaceId: "space_main",
      layer: "L2",
      title: "Unpinned old peer note",
      content: "Old peer remark about writing.",
      provenance: "peer",
      evidenceQuote: "Old peer remark about writing.",
      confidence: 0.7,
      pinned: false,
      recordedAtMs: oldTs,
      validFromMs: oldTs,
    });
    for (const id of ["mem_pinned_old", "mem_unpinned_old"]) {
      store.upsertVector({
        entityKind: "memory",
        entityId: id,
        compartmentId: "cmp_personal",
        spaceId: "space_main",
        modelId: MODEL_ID,
        vector: sharedVec,
      });
    }
    const routeC = store.searchHybrid(
      { query: "unmatched_token_xyz", queryVector: sharedVec, modelId: MODEL_ID, limit: 5 },
      ctx,
    );
    const pinnedHit = routeC.hits.find((h) => h.memoryId === "mem_pinned_old");
    const peerHit = routeC.hits.find((h) => h.memoryId === "mem_unpinned_old");
    assert.ok(pinnedHit && peerHit);
    assert.equal(pinnedHit.decayFactor, 1.0);
    assert.equal(pinnedHit.provenanceBoost, 1.15);
    assert.ok(peerHit.decayFactor < 0.75);
    assert.equal(peerHit.provenanceBoost, 0.9);
    assert.ok(pinnedHit.rrfScore > peerHit.rrfScore);
  } finally {
    store.close();
  }
});

test("M2-A Test 2 (Performance): 2,000 × 512d Int8 vector top-K & hybrid scan completes in < 30 ms", () => {
  const store = new MemoryProjectionStore({ nowMs: () => BASE_TIME });
  try {
    const db = store.getDatabase();
    const rng = mulberry32(20261221);
    const targetVec = makeRandomVector(512, rng);
    const targetEntryId = "mem_perf_0042";

    const insertEntry = db.prepare(`
      INSERT INTO memory_entries(
        id, lineage_id, revision, is_head, compartment_id, scope, space_id,
        layer, title, content, valid_from, recorded_at, provenance, world_scope,
        evidence_quote, confidence, pinned, decay_score, lifecycle_state, tags_json
      ) VALUES (?, ?, 1, 1, 'cmp_perf', 'space', 'space_perf', 'L2', ?, ?, ?, ?, 'stated', 'real', ?, 0.9, 0, 1.0, 'active', '[]')
    `);
    const insertEmb = db.prepare(`
      INSERT INTO memory_embeddings(
        entity_kind, entity_id, compartment_id, space_id, scope, bot_id,
        model_id, dims, quant_kind, vector_blob, norm_scale, content_hash, updated_at_ms
      ) VALUES ('memory', ?, 'cmp_perf', 'space_perf', 'space', NULL, ?, 512, 'int8', ?, ?, ?, ?)
    `);

    db.exec("BEGIN IMMEDIATE");
    try {
      for (let i = 0; i < 2000; i++) {
        const id = `mem_perf_${String(i).padStart(4, "0")}`;
        const vec = id === targetEntryId ? targetVec : makeRandomVector(512, rng);
        const q = quantizeFloat32ToInt8(vec, 512);
        assert.equal(q.blob.byteLength, 512);
        insertEntry.run(id, `lin_${id}`, `Title ${i}`, `Corpus entry ${i}`, BASE_TIME, BASE_TIME, `Quote ${i}`);
        insertEmb.run(id, MODEL_ID, q.blob, q.normScale, "0123456789abcdef", BASE_TIME);
      }
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }

    const ctx = { actorId: "human:lev", spaceId: "space_perf" };
    // Warm up JIT / statement plan
    const warmTopK = store.getVectorIndex().searchTopK({
      queryVector: targetVec,
      entityKind: "memory",
      modelId: MODEL_ID,
      spaceIds: ["space_perf"],
      limit: 10,
    });
    assert.equal(warmTopK[0]?.entityId, targetEntryId);
    assert.ok(warmTopK[0]!.similarity > 0.99);

    const warmHybrid = store.searchHybrid(
      { query: "semantic_only_probe_token", queryVector: targetVec, modelId: MODEL_ID, limit: 10 },
      ctx,
    );
    assert.equal(warmHybrid.retrievalMode, "hybrid");
    assert.equal(warmHybrid.hits[0]?.memoryId, targetEntryId);

    // Measure 5 timed runs and verify median < 30 ms
    const topKTimes: number[] = [];
    const hybridTimes: number[] = [];
    for (let run = 0; run < 5; run++) {
      const t0 = performance.now();
      const topK = store.getVectorIndex().searchTopK({
        queryVector: targetVec,
        entityKind: "memory",
        modelId: MODEL_ID,
        spaceIds: ["space_perf"],
        limit: 10,
      });
      topKTimes.push(performance.now() - t0);
      assert.equal(topK[0]?.entityId, targetEntryId);

      const t1 = performance.now();
      const hyb = store.searchHybrid(
        { query: "semantic_only_probe_token", queryVector: targetVec, modelId: MODEL_ID, limit: 10 },
        ctx,
      );
      hybridTimes.push(performance.now() - t1);
      assert.equal(hyb.hits[0]?.memoryId, targetEntryId);
    }

    topKTimes.sort((a, b) => a - b);
    hybridTimes.sort((a, b) => a - b);
    const medianTopKMs = topKTimes[2]!;
    const medianHybridMs = hybridTimes[2]!;
    console.log(
      `[M2-A Perf] 2000x512d Int8 scan median: vectorTopK=${medianTopKMs.toFixed(2)}ms, hybridSearch=${medianHybridMs.toFixed(2)}ms`,
    );

    assert.ok(medianTopKMs < 30, `Expected 2k 512d vector top-K < 30ms, got ${medianTopKMs.toFixed(2)}ms`);
    assert.ok(medianHybridMs < 30, `Expected 2k 512d hybrid scan < 30ms, got ${medianHybridMs.toFixed(2)}ms`);
  } finally {
    store.close();
  }
});

test("M2-A Test 3 (Vec2Text 0-Byte Physical Forgetting): purgeCompartmentProjection leaves 0 plaintext & 0 vector bytes across .sqlite/.sqlite-wal/.sqlite-shm", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-v055-vec2text-"));
  const dbPath = path.join(tmpDir, "cognition.sqlite");
  const store = new MemoryProjectionStore({ dbPath, nowMs: () => BASE_TIME });

  try {
    const plaintextMarker = "VEC2TEXT_SECRET_MARKER_9F8E7D6C5B4A";
    const survivorMarker = "SURVIVOR_COMPARTMENT_B_MARKER_1A2B3C";

    // High-entropy non-repeating 512-byte distinctive vector signature
    const secretBlob = new Uint8Array(512);
    const rng = mulberry32(0xdeadbeef);
    for (let i = 0; i < 512; i++) {
      // Values in [1..126] (valid positive Int8 bytes) with non-repeating pattern
      secretBlob[i] = 1 + Math.floor(rng() * 126);
    }
    const secretSliceA = Buffer.from(secretBlob.subarray(0, 64));
    const secretSliceB = Buffer.from(secretBlob.subarray(256, 320));
    const secretFullBuf = Buffer.from(secretBlob);

    const survivorVec = makeConceptVector({ 11: 1.0, 22: 0.8 }, 512);

    store.upsertEntry({
      id: "mem_secret_a",
      compartmentId: "cmp_secret_a",
      scope: "space",
      spaceId: "space_secret_a",
      layer: "L2",
      title: `Secret NDA ${plaintextMarker}`,
      content: `Confidential client blueprint ${plaintextMarker}`,
      provenance: "stated",
      evidenceQuote: plaintextMarker,
      confidence: 0.95,
    });
    store.upsertVector({
      entityKind: "memory",
      entityId: "mem_secret_a",
      compartmentId: "cmp_secret_a",
      spaceId: "space_secret_a",
      scope: "space",
      modelId: MODEL_ID,
      vectorBlob: secretBlob,
      dims: 512,
      quantKind: "int8",
      normScale: 0.0123,
      contentText: plaintextMarker,
    });
    // Also attach a note_section vector in cmp_secret_a to ensure non-memory vectors are purged too
    store.upsertVector({
      entityKind: "note_section",
      entityId: "note_secret_a:sec_1",
      compartmentId: "cmp_secret_a",
      spaceId: "space_secret_a",
      scope: "space",
      modelId: MODEL_ID,
      vectorBlob: secretBlob,
      dims: 512,
      quantKind: "int8",
      normScale: 0.0123,
      contentText: plaintextMarker,
    });

    store.upsertEntry({
      id: "mem_survivor_b",
      compartmentId: "cmp_survivor_b",
      scope: "space",
      spaceId: "space_survivor_b",
      layer: "L2",
      title: "Survivor bakery recipe",
      content: `Keep sourdough starter healthy ${survivorMarker}`,
      provenance: "verified",
      evidenceQuote: survivorMarker,
      confidence: 0.95,
    });
    store.upsertVector({
      entityKind: "memory",
      entityId: "mem_survivor_b",
      compartmentId: "cmp_survivor_b",
      spaceId: "space_survivor_b",
      scope: "space",
      modelId: MODEL_ID,
      vector: survivorVec,
      targetDims: 512,
      contentText: survivorMarker,
    });

    const scanDiskFiles = (needle: Buffer): number => {
      let hits = 0;
      for (const suffix of ["", "-wal", "-shm"]) {
        const filePath = `${dbPath}${suffix}`;
        if (!fs.existsSync(filePath)) continue;
        const buf = fs.readFileSync(filePath);
        if (buf.indexOf(needle) !== -1) hits += 1;
      }
      return hits;
    };

    // Sanity check BEFORE purge: both plaintext & vector bytes MUST exist on disk (anti-vacuous check)
    assert.ok(
      scanDiskFiles(Buffer.from(plaintextMarker, "utf8")) > 0,
      "Precondition: plaintext marker must be persisted before purge",
    );
    assert.ok(
      scanDiskFiles(secretFullBuf) > 0,
      "Precondition: distinctive 512-byte vector signature must be persisted before purge",
    );

    // Execute atomic compartment purge + WAL TRUNCATE + VACUUM
    const purgeResult = store.purgeCompartmentProjection("cmp_secret_a");
    assert.equal(purgeResult.deletedEntries, 1);
    assert.deepEqual(store.getVectorIndex().verifyZeroResidue("cmp_secret_a"), {
      remainingRows: 0,
      clean: true,
    });

    // Verify 0-byte physical forgetting across .sqlite, .sqlite-wal, .sqlite-shm
    assert.equal(
      scanDiskFiles(Buffer.from(plaintextMarker, "utf8")),
      0,
      "Plaintext marker must have 0 bytes remaining across .sqlite/.sqlite-wal/.sqlite-shm",
    );
    assert.equal(
      scanDiskFiles(secretFullBuf),
      0,
      "Full 512-byte vector signature must have 0 bytes remaining across .sqlite/.sqlite-wal/.sqlite-shm",
    );
    assert.equal(
      scanDiskFiles(secretSliceA),
      0,
      "Vector signature prefix slice must have 0 bytes remaining across .sqlite/.sqlite-wal/.sqlite-shm",
    );
    assert.equal(
      scanDiskFiles(secretSliceB),
      0,
      "Vector signature mid slice must have 0 bytes remaining across .sqlite/.sqlite-wal/.sqlite-shm",
    );

    // Verify survivor compartment B remains 100% searchable
    const survivorRes = store.searchHybrid(
      { query: "sourdough", queryVector: survivorVec, modelId: MODEL_ID, limit: 5 },
      { actorId: "human:lev", spaceId: "space_survivor_b" },
    );
    assert.equal(survivorRes.retrievalMode, "hybrid");
    assert.equal(survivorRes.hits.length, 1);
    assert.equal(survivorRes.hits[0]?.memoryId, "mem_survivor_b");
    assert.ok(survivorRes.hits[0]!.vectorSimilarity! > 0.99);

    // Verify shredded compartment refuses subsequent vector upserts
    assert.throws(
      () =>
        store.upsertVector({
          entityKind: "memory",
          entityId: "mem_late",
          compartmentId: "cmp_secret_a",
          spaceId: "space_secret_a",
          modelId: MODEL_ID,
          vector: survivorVec,
        }),
      CompartmentShreddedError,
    );
  } finally {
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("M2-A Test 4 (Isolation): Disclosure, Mode A, Archived, Superseded, Suppressed, and Excluded compartments leak 0 vector or 1-hop link hits", () => {
  const store = new MemoryProjectionStore({
    nowMs: () => BASE_TIME,
    resolveSpaceStrictCompartmentId: (spaceId) => (spaceId === "space_shared_a" ? "cmp_shared_a" : null),
    listStrictCompartmentIds: () => ["cmp_shared_a"],
  });
  try {
    const hotVec = makeConceptVector({ 0: 1.0, 1: 0.9, 2: 0.8 });
    const coldVec = makeConceptVector({ 60: 1.0 });

    const seed = store.upsertEntry({
      id: "mem_seed",
      compartmentId: "cmp_personal",
      scope: "space",
      spaceId: "space_personal",
      layer: "L2",
      title: "Alpha anchor seed",
      content: "Visible personal anchor for link expansion tests.",
      provenance: "stated",
      evidenceQuote: "Visible personal anchor",
      confidence: 0.95,
    });
    const visibleNeighbor = store.upsertEntry({
      id: "mem_vis_neighbor",
      compartmentId: "cmp_personal",
      scope: "space",
      spaceId: "space_personal",
      layer: "L2",
      title: "Authorized companion detail",
      content: "Supporting context reachable purely via 1-hop link.",
      provenance: "stated",
      evidenceQuote: "Supporting context",
      confidence: 0.9,
    });

    // Restricted / forbidden memories that ALL match `hotVec` AND have 1-hop provenance edges from `mem_seed`
    const botBPrivate = store.upsertEntry({
      id: "mem_bot_b_private",
      compartmentId: "cmp_bot_b",
      scope: "bot",
      botId: "bot_b",
      layer: "L2",
      title: "Bot B private secret",
      content: "Only bot_b or authorized brain may read this.",
      provenance: "stated",
      evidenceQuote: "Bot B private",
      confidence: 0.95,
    });
    const isolatedBlind = store.upsertEntry({
      id: "mem_isolated_blind",
      compartmentId: "cmp_isolated_blind",
      scope: "space",
      spaceId: "space_personal",
      layer: "L2",
      title: "Blind isolated compartment fact",
      content: "Must never appear when compartment is excluded.",
      provenance: "stated",
      evidenceQuote: "Blind isolated",
      confidence: 0.95,
    });
    const sharedModeA = store.upsertEntry({
      id: "mem_shared_mode_a",
      compartmentId: "cmp_shared_a",
      scope: "space",
      spaceId: "space_shared_a",
      layer: "L2",
      title: "Shared Mode A contract",
      content: "Strictly locked inside cmp_shared_a.",
      provenance: "stated",
      evidenceQuote: "Shared Mode A",
      confidence: 0.95,
    });
    const archivedEntry = store.upsertEntry({
      id: "mem_archived",
      compartmentId: "cmp_personal",
      scope: "space",
      spaceId: "space_personal",
      layer: "L2",
      title: "Archived old decision",
      content: "Formalized forgotten archived record.",
      provenance: "stated",
      evidenceQuote: "Archived decision",
      confidence: 0.95,
    });
    store.archiveMemory(archivedEntry.id);

    const rev1 = store.upsertEntry({
      id: "mem_superseded_v1",
      lineageId: "lin_evolving",
      compartmentId: "cmp_personal",
      scope: "space",
      spaceId: "space_personal",
      layer: "L2",
      title: "Superseded revision v1",
      content: "Old superseded fact.",
      provenance: "stated",
      evidenceQuote: "Old superseded",
      confidence: 0.95,
    });
    store.upsertEntry({
      id: "mem_current_v2",
      lineageId: "lin_evolving",
      compartmentId: "cmp_personal",
      scope: "space",
      spaceId: "space_personal",
      layer: "L2",
      title: "Current revision v2",
      content: "Updated active fact with unrelated vector.",
      provenance: "stated",
      evidenceQuote: "Updated active",
      confidence: 0.95,
    });

    const suppressedEntry = store.upsertEntry({
      id: "mem_suppressed_nfkc",
      compartmentId: "cmp_personal",
      scope: "space",
      spaceId: "space_personal",
      layer: "L2",
      title: "隐藏主题",
      content: "包含全角与零宽字符的\u200B保\u200B密\u200B代\u200B号\u200B内容",
      provenance: "inferred",
      evidenceQuote: "保密代号",
      confidence: 0.95,
    });
    store.addSuppression({
      compartmentId: "cmp_personal",
      scope: "space",
      spaceId: "space_personal",
      topicPattern: "保密代号",
      reason: "User suppressed topic",
      createdBy: "human:lev",
    });

    // Attach high-similarity `hotVec` to all restricted targets + seed, `coldVec` to visibleNeighbor
    const hotTargets = [
      { id: seed.id, cmp: seed.compartmentId, spaceId: seed.spaceId, scope: seed.scope, botId: null },
      { id: botBPrivate.id, cmp: botBPrivate.compartmentId, spaceId: null, scope: botBPrivate.scope, botId: "bot_b" },
      { id: isolatedBlind.id, cmp: isolatedBlind.compartmentId, spaceId: "space_personal", scope: "space" as const, botId: null },
      { id: sharedModeA.id, cmp: sharedModeA.compartmentId, spaceId: "space_shared_a", scope: "space" as const, botId: null },
      { id: archivedEntry.id, cmp: archivedEntry.compartmentId, spaceId: "space_personal", scope: "space" as const, botId: null },
      { id: rev1.id, cmp: rev1.compartmentId, spaceId: "space_personal", scope: "space" as const, botId: null },
      { id: suppressedEntry.id, cmp: suppressedEntry.compartmentId, spaceId: "space_personal", scope: "space" as const, botId: null },
    ];
    for (const t of hotTargets) {
      store.upsertVector({
        entityKind: "memory",
        entityId: t.id,
        compartmentId: t.cmp,
        spaceId: t.spaceId,
        scope: t.scope,
        botId: t.botId,
        modelId: MODEL_ID,
        vector: hotVec,
      });
    }
    store.upsertVector({
      entityKind: "memory",
      entityId: visibleNeighbor.id,
      compartmentId: visibleNeighbor.compartmentId,
      spaceId: visibleNeighbor.spaceId,
      scope: visibleNeighbor.scope,
      modelId: MODEL_ID,
      vector: coldVec,
    });

    // Wire 1-hop provenance edges from `mem_seed` to EVERY restricted target + `mem_vis_neighbor`
    insertProvenanceEdgesInTx(
      store.getDatabase(),
      [
        { dstId: visibleNeighbor.id, dstCmp: visibleNeighbor.compartmentId },
        { dstId: botBPrivate.id, dstCmp: botBPrivate.compartmentId },
        { dstId: isolatedBlind.id, dstCmp: isolatedBlind.compartmentId },
        { dstId: sharedModeA.id, dstCmp: sharedModeA.compartmentId },
        { dstId: archivedEntry.id, dstCmp: archivedEntry.compartmentId },
        { dstId: rev1.id, dstCmp: rev1.compartmentId },
        { dstId: suppressedEntry.id, dstCmp: suppressedEntry.compartmentId },
      ].map((edge) => ({
        compartmentId: seed.compartmentId,
        srcId: seed.id,
        srcLineageId: seed.lineageId,
        dstId: edge.dstId,
        dstCompartmentId: edge.dstCmp,
        relation: "supports" as const,
        createdAtMs: BASE_TIME,
      })),
    );

    // 4a. Restricted bot (`bot_a`) in `space_personal` with `cmp_isolated_blind` excluded
    const botARes = store.searchHybrid(
      { query: "Alpha anchor", queryVector: hotVec, modelId: MODEL_ID, limit: 20, expandLinks: true },
      {
        actorId: "bot:bot_a",
        callerMode: "bot",
        botId: "bot_a",
        spaceId: "space_personal",
        excludedCompartmentIds: ["cmp_isolated_blind"],
      },
    );
    const botAHitIds = botARes.hits.map((h) => h.memoryId);
    assert.ok(botAHitIds.includes(seed.id), "Visible seed should be returned");
    assert.ok(botAHitIds.includes(visibleNeighbor.id), "Authorized 1-hop neighbor should be returned");
    const neighborHit = botARes.hits.find((h) => h.memoryId === visibleNeighbor.id)!;
    assert.ok(neighborHit.linkRank !== null && neighborHit.matchSources.includes("link"));

    for (const forbiddenId of [
      botBPrivate.id,
      isolatedBlind.id,
      sharedModeA.id,
      archivedEntry.id,
      rev1.id,
      suppressedEntry.id,
    ]) {
      assert.ok(!botAHitIds.includes(forbiddenId), `Restricted bot_a must NOT see ${forbiddenId}`);
    }

    // Verify expandLinks: false suppresses link-only neighbor
    const noLinksRes = store.searchHybrid(
      { query: "Alpha anchor", queryVector: hotVec, modelId: MODEL_ID, limit: 20, expandLinks: false },
      {
        actorId: "bot:bot_a",
        callerMode: "bot",
        botId: "bot_a",
        spaceId: "space_personal",
        excludedCompartmentIds: ["cmp_isolated_blind"],
      },
    );
    assert.ok(!noLinksRes.hits.some((h) => h.memoryId === visibleNeighbor.id));

    // 4b. Silan Brain with excludedBotIds + excludedCompartmentIds
    const brainRes = store.searchHybrid(
      { query: "Alpha anchor", queryVector: hotVec, modelId: MODEL_ID, limit: 20, expandLinks: true },
      {
        actorId: "brain:silan",
        callerMode: "silan_brain",
        spaceId: "space_personal",
        excludedBotIds: ["bot_b"],
        excludedCompartmentIds: ["cmp_isolated_blind"],
      },
    );
    const brainHitIds = brainRes.hits.map((h) => h.memoryId);
    assert.ok(!brainHitIds.includes(botBPrivate.id), "excludedBotIds must block bot_b");
    assert.ok(!brainHitIds.includes(isolatedBlind.id), "excludedCompartmentIds must block isolated compartment");
    assert.ok(!brainHitIds.includes(sharedModeA.id), "Personal brain fan-out must exclude Mode A shared space");
    assert.ok(!brainHitIds.includes(archivedEntry.id));
    assert.ok(!brainHitIds.includes(rev1.id));
    assert.ok(!brainHitIds.includes(suppressedEntry.id));

    // 4c. Mode A Shared Space (`space_shared_a` -> strictCompartmentId: `cmp_shared_a`)
    const modeARes = store.searchHybrid(
      { query: "Alpha anchor", queryVector: hotVec, modelId: MODEL_ID, limit: 20, expandLinks: true },
      {
        actorId: "human:partner",
        spaceId: "space_shared_a",
        strictCompartmentId: "cmp_shared_a",
        allowCrossSpace: true, // Must be ignored/clamped by Mode A
      },
    );
    assert.deepEqual(
      modeARes.hits.map((h) => h.memoryId),
      [sharedModeA.id],
      "Mode A must strictly return ONLY cmp_shared_a entries",
    );

    // 4d. includeArchived: true unlocks archived entry (while still blocking suppressed/superseded/excluded)
    const withArchivedRes = store.searchHybrid(
      { query: "Alpha anchor", queryVector: hotVec, modelId: MODEL_ID, limit: 20, includeArchived: true },
      {
        actorId: "human:lev",
        spaceId: "space_personal",
        excludedCompartmentIds: ["cmp_isolated_blind"],
      },
    );
    assert.ok(withArchivedRes.hits.some((h) => h.memoryId === archivedEntry.id));
    assert.ok(!withArchivedRes.hits.some((h) => h.memoryId === rev1.id));
    assert.ok(!withArchivedRes.hits.some((h) => h.memoryId === suppressedEntry.id));

    // 4e. Verify real-name audit trail was written for searchHybrid
    const auditLogs = store.queryAccessLog({ actorId: "bot:bot_a" });
    assert.ok(auditLogs.some((l) => l.operation === "search_memory" && l.allowed));
  } finally {
    store.close();
  }
});

test("M2-A Test 5 (Cleanup): Single-entry delete trigger & deleteNoteEmbeddingsInTx leave zero orphan vectors and zero collateral damage", () => {
  const store = new MemoryProjectionStore({ nowMs: () => BASE_TIME });
  try {
    const vec = makeConceptVector({ 0: 1.0, 2: 0.5 });

    // 5a. Single-entry / lineage delete trigger on memory_entries
    const mem = store.upsertEntry({
      id: "mem_trigger_del",
      compartmentId: "cmp_personal",
      scope: "space",
      spaceId: "space_personal",
      layer: "L2",
      title: "Temporary memory",
      content: "Will be deleted via deleteMemoryLineageInDb.",
      provenance: "stated",
      evidenceQuote: "Will be deleted",
      confidence: 0.9,
    });
    store.upsertVector({
      entityKind: "memory",
      entityId: mem.id,
      compartmentId: "cmp_personal",
      spaceId: "space_personal",
      modelId: MODEL_ID,
      vector: vec,
    });
    const beforeCount = store
      .getDatabase()
      .prepare(`SELECT COUNT(*) AS cnt FROM memory_embeddings WHERE entity_kind = 'memory' AND entity_id = ?`)
      .get(mem.id) as { cnt: number };
    assert.equal(Number(beforeCount.cnt), 1);

    const deleted = deleteMemoryLineageInDb(store.getDatabase(), mem.id, BASE_TIME + 1);
    assert.equal(deleted?.deletedRevisions, 1);

    const afterCount = store
      .getDatabase()
      .prepare(`SELECT COUNT(*) AS cnt FROM memory_embeddings WHERE entity_kind = 'memory' AND entity_id = ?`)
      .get(mem.id) as { cnt: number };
    assert.equal(Number(afterCount.cnt), 0, "AFTER DELETE trigger must remove orphan memory vector");

    // 5b. deleteNoteEmbeddingsInTx deletes wiki_page(note_1) + note_section(note_1, note_1:sec_1, note_1:sec_2) without touching note_10:sec_1 or note_1_extra:sec_1
    const noteVectors: Array<{ kind: "wiki_page" | "note_section"; id: string }> = [
      { kind: "wiki_page", id: "note_1" },
      { kind: "note_section", id: "note_1" },
      { kind: "note_section", id: "note_1:sec_1" },
      { kind: "note_section", id: "note_1:sec_2" },
      { kind: "wiki_page", id: "note_10" },
      { kind: "note_section", id: "note_10:sec_1" },
      { kind: "note_section", id: "note_1_extra:sec_1" },
    ];
    for (const nv of noteVectors) {
      store.upsertVector({
        entityKind: nv.kind,
        entityId: nv.id,
        compartmentId: "cmp_personal",
        spaceId: "personal",
        modelId: MODEL_ID,
        vector: vec,
      });
    }

    const removed = store.deleteNoteEmbeddingsInTx(["note_1"]);
    assert.equal(removed, 4);

    const remaining = (
      store
        .getDatabase()
        .prepare(`SELECT entity_kind, entity_id FROM memory_embeddings ORDER BY entity_kind, entity_id`)
        .all() as Array<{ entity_kind: string; entity_id: string }>
    ).map((r) => ({ entity_kind: r.entity_kind, entity_id: r.entity_id }));
    assert.deepEqual(remaining, [
      { entity_kind: "note_section", entity_id: "note_10:sec_1" },
      { entity_kind: "note_section", entity_id: "note_1_extra:sec_1" },
      { entity_kind: "wiki_page", entity_id: "note_10" },
    ]);
  } finally {
    store.close();
  }
});

test("M2-A Test 6 (Honest Fallback): Omitting queryVector or matching 0 visible vectors returns retrievalMode='lexical_only' cleanly", () => {
  const store = new MemoryProjectionStore({ nowMs: () => BASE_TIME });
  try {
    store.upsertEntry({
      id: "mem_lex_only",
      compartmentId: "cmp_personal",
      scope: "space",
      spaceId: "space_personal",
      layer: "L2",
      title: "Sourdough fermentation schedule",
      content: "Bulk ferment dough for 4 hours at 24C before cold proofing overnight.",
      provenance: "stated",
      evidenceQuote: "Bulk ferment dough for 4 hours",
      confidence: 0.9,
    });

    const ctx = { actorId: "human:lev", spaceId: "space_personal" };

    // Case A: queryVector omitted
    const resNoVec = store.searchHybrid({ query: "sourdough fermentation", limit: 10 }, ctx);
    assert.equal(resNoVec.retrievalMode, "lexical_only");
    assert.equal(resNoVec.modelId, null);
    assert.equal(resNoVec.rrfK, 60);
    assert.equal(resNoVec.hits.length, 1);
    assert.equal(resNoVec.hits[0]?.memoryId, "mem_lex_only");
    assert.equal(resNoVec.hits[0]?.lexicalRank, 1);
    assert.equal(resNoVec.hits[0]?.vectorRank, null);
    assert.equal(resNoVec.hits[0]?.vectorSimilarity, null);
    assert.deepEqual(resNoVec.hits[0]?.matchSources, ["lexical"]);

    // Case B: queryVector provided, but zero vectors exist in DB
    const resNoStoredVecs = store.searchHybrid(
      { query: "sourdough", queryVector: makeConceptVector({ 0: 1.0 }), modelId: MODEL_ID, limit: 10 },
      ctx,
    );
    assert.equal(resNoStoredVecs.retrievalMode, "lexical_only");
    assert.equal(resNoStoredVecs.modelId, null);
    assert.equal(resNoStoredVecs.hits.length, 1);
    assert.equal(resNoStoredVecs.hits[0]?.memoryId, "mem_lex_only");
  } finally {
    store.close();
  }
});
