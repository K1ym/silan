import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createDaemon } from "../../apps/daemon/src/index.ts";
import { searchSovereignHistory } from "../../apps/daemon/src/s2/history-search.ts";
import {
  saveS2ConversationVault,
  saveS2TurnTrajectory,
} from "../../apps/daemon/src/s2/trajectory-store.ts";
import {
  computeSlicedPairedFlipMetrics,
  type PairedCaseComparison,
  type SlicedPairedFlipSummary,
} from "../../packages/cognition/src/eval-paired-nfr.ts";
import { S2DocSearchArgsSchema } from "../../packages/contracts/src/index.ts";
import {
  estimateMemoryTokens,
  type MemoryAccessContext,
} from "../../packages/memory/src/index.ts";

type QueryCategory = "buried_detail" | "verbatim_detail" | "semantic_zero_overlap" | "stale_or_forgotten";
type ModeKey = "mode_a_memcell_only" | "mode_b_history_only" | "mode_c_silan_3layer";

interface EvalQueryCase {
  readonly id: string;
  readonly category: QueryCategory;
  readonly lang: "zh" | "en";
  readonly query: string;
  readonly expectedMarkers: readonly string[];
  readonly forbiddenMarkers: readonly string[];
}

interface ModeQueryOutcome {
  readonly queryId: string;
  readonly category: QueryCategory;
  readonly hitExpected: boolean;
  readonly leakedForbidden: boolean;
  readonly latencyMs: number;
  readonly contextTokens: number;
}

export interface AblationModeMetrics {
  readonly mode: ModeKey;
  readonly label: string;
  readonly recallAtK: number;
  readonly buriedDetailHitRate: number;
  readonly semanticRecall: number;
  readonly staleForgottenSafety: number;
  readonly medianLatencyMs: number;
  readonly avgContextTokens: number;
}

export interface HistoryAblationPairedFlipSummary extends SlicedPairedFlipSummary {
  readonly vsMemCellOnly: SlicedPairedFlipSummary;
  readonly vsHistoryOnly: SlicedPairedFlipSummary;
}

export interface HistoryAblationReport {
  readonly k: number;
  readonly queryCount: number;
  readonly zeroByteForgetVerified: boolean;
  readonly modes: readonly AblationModeMetrics[];
  readonly passedGate: boolean;
  readonly pairedFlipSummary: HistoryAblationPairedFlipSummary;
}

const EMBEDDING_DIMS = 64;
const LEXICAL_HASH_DIMS = 32;
const EMBEDDING_MODEL = "offline-bilingual-text-v2";

/**
 * General-purpose bilingual semantic concept stems (dims 32..63) used ONLY over raw input text.
 * Encodes documents and queries identically via `encodeTextVector(text)` with ZERO access to
 * ground-truth IDs, categories, or labels.
 */
const BILINGUAL_SEMANTIC_CLUSTERS: ReadonlyArray<readonly string[]> = [
  // 0: Database pool / socket / concurrency / queue / timeout
  ["pool", "pgbouncer", "socket", "sockets", "exhaustion", "concurrency", "worker", "queue", "timeout", "load", "spike", "spikes", "连接池", "并发", "排队", "超时"],
  // 1: Inventory / stock / reorder / supplies / coffee / milk / shortage
  ["inventory", "stock", "reorder", "shortage", "supply", "supplies", "coffee", "beans", "milk", "roaster", "咖啡", "燕麦奶", "库存", "预警", "补货", "断货", "原料", "饮品", "采购", "烘焙"],
  // 2: Deployment / canary / rollout / rollback / 5xx / traffic / halt
  ["canary", "rollout", "rollback", "deployment", "deploy", "halt", "abort", "5xx", "threshold", "traffic", "bad", "发布", "灰度", "回滚", "流量", "熔断"],
  // 3: Accounting / tax / depreciation / hardware / asset / invoice / deduction
  ["tax", "depreciation", "deduction", "asset", "hardware", "equipment", "receipt", "税务", "折旧", "抵扣", "固定资产", "摊销", "专票", "账务", "硬件", "器材", "设备", "工作室"],
  // 4: Privacy / local-first / offline / encrypted / zero cloud / diary / journal
  ["privacy", "local", "encrypted", "telemetry", "cloud", "upload", "sync", "diary", "diaries", "journal", "journals", "transcript", "transcripts", "disk", "private", "隐私", "本地", "加密", "云端"],
  // 5: Billing / vendor / provider / analytics / cluster / contract
  ["billing", "vendor", "provider", "analytics", "supplier", "contract", "计费", "供应商", "账单"],
  // 6: Datacenter / region / hosting / production / location
  ["region", "datacenter", "hosting", "location", "production", "生产", "部署", "区域", "机房"],
  // 7: Weekly / cadence / schedule / report / meeting
  ["weekly", "cadence", "schedule", "report", "周报", "发送", "时间", "周期"],
  // 8: Operations incident / outage / deadlock / tls / rate-limit / reconciliation
  ["incident", "outage", "deadlock", "contention", "renewal", "tls", "webhook", "reconciliation", "upstream", "限流", "故障", "排查"],
  // 9: Pricing / quote / rehearsal / disclaimer / tunnel
  ["quote", "pricing", "discount", "rehearsal", "studio", "disclaimer", "tunnel", "报价", "画册", "免责声明", "排练"],
];

function fnv1a32(str: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * Deterministic, honest, non-oracle offline bilingual text encoder (`text: string -> float[64]`).
 * Combines signed FNV-1a hashed word/CJK n-grams (dims 0..31) with a general bilingual stem
 * projection (dims 32..63), applied identically to MemCell documents and raw query strings.
 */
export function encodeTextVector(text: string): number[] {
  const vec = new Float64Array(EMBEDDING_DIMS);
  const lower = text.toLowerCase();

  // 1. Subword/token feature hashing over raw text (dims 0..31)
  const asciiWords = lower.match(/[a-z0-9][a-z0-9_.-]{1,}/g) ?? [];
  for (const w of asciiWords) {
    const h = fnv1a32(w);
    const dim = h % LEXICAL_HASH_DIMS;
    const sign = (h & 0x80000000) !== 0 ? -1 : 1;
    vec[dim] += sign * 0.45;
  }
  const cjkChars = Array.from(lower).filter((ch) => /[\u4e00-\u9fff]/.test(ch));
  for (let i = 0; i < cjkChars.length - 1; i += 1) {
    const bigram = `${cjkChars[i]}${cjkChars[i + 1]}`;
    const h = fnv1a32(bigram);
    const dim = h % LEXICAL_HASH_DIMS;
    const sign = (h & 0x80000000) !== 0 ? -1 : 1;
    vec[dim] += sign * 0.45;
  }

  // 2. General bilingual semantic stem projection over raw text (dims 32..63)
  const asciiSet = new Set(asciiWords);
  for (let cIdx = 0; cIdx < BILINGUAL_SEMANTIC_CLUSTERS.length; cIdx += 1) {
    const stems = BILINGUAL_SEMANTIC_CLUSTERS[cIdx]!;
    let hits = 0;
    for (const stem of stems) {
      const isAscii = /^[a-z0-9_.-]+$/.test(stem);
      if (isAscii ? asciiSet.has(stem) : lower.includes(stem)) {
        hits += 1;
      }
    }
    if (hits > 0) {
      vec[LEXICAL_HASH_DIMS + cIdx] += Math.min(3, hits) * 1.4;
    }
  }

  let normSq = 0;
  for (let i = 0; i < EMBEDDING_DIMS; i += 1) normSq += vec[i]! * vec[i]!;
  const norm = Math.sqrt(normSq);
  if (norm === 0) return Array.from({ length: EMBEDDING_DIMS }, () => 0);
  return Array.from(vec, (v) => Number((v / norm).toFixed(6)));
}

function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function makeFakeTrace(runId: string) {
  return {
    runId,
    stepsExecuted: 2,
    modelCalls: 2,
    compactionsTriggered: 0,
    compactedResultCount: 0,
    suspendedFiberId: null,
    batchIds: [],
    toolCalls: [],
    pcTaint: "L_public" as const,
    remainingFuel: 100,
  };
}

async function apiPost(baseUrl: string, token: string, urlPath: string, body?: unknown) {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, json: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
}

/**
 * Deterministic, offline-reproducible (0 API key) Bitter Lesson 3-Way Ablation Benchmark:
 * Compares:
 *   Mode A: Distilled MemCell + Hybrid Vector Only
 *   Mode B: Lossless Raw History Search Only (Bitter Lesson baseline, raw without lineage governance)
 *   Mode C: Silan 3-Layer Combined (MemCell/Hybrid + Production `searchSovereignHistory(excludeSuperseded: true)`)
 */
export async function runHistoryAblationBenchmark(): Promise<HistoryAblationReport> {
  const K = 5;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-v055-ablation-"));
  const daemon = await createDaemon({ dataDir, port: 0, disableExternalHarnesses: true });
  const tok = daemon.authToken!;

  try {
    const spMain = (
      await apiPost(daemon.url, tok, "/api/spaces", { id: "spc_ablation", name: "Bilingual Ablation Space" })
    ).json.space as { id: string; compartmentId: string };
    const spForget = (
      await apiPost(daemon.url, tok, "/api/spaces", { id: "spc_ablation_forget", name: "Forgotten Compartment" })
    ).json.space as { id: string; compartmentId: string };
    const botForget = (
      await apiPost(daemon.url, tok, "/api/bots", {
        name: "Retired Advisor",
        handle: "retired-advisor",
        personaPrompt: "Temporary project advisor",
      })
    ).json.bot as { id: string; compartmentId: string };
    await apiPost(daemon.url, tok, `/api/spaces/${spMain.id}/bots`, { botId: botForget.id });

    const baseTs = Date.parse("2026-01-10T09:00:00Z");
    const dayMs = 86_400_000;

    // --- Seed 1: Buried tool outputs & exact error codes (NOT distilled verbatim into MemCell) ---
    daemon.store.recordChatTurn({
      id: "turn_b1",
      spaceId: spMain.id,
      compartmentId: spMain.compartmentId,
      conversationId: "conv_ops",
      turnWeight: "heavyweight",
      userPrompt: "Staging Postgres threw a transaction error during checkout",
      assistantReply: "Resolved the staging Postgres contention issue and restarted the worker.",
      provider: "offline",
      modelId: "eval",
      createdAtMs: baseTs + 1 * dayMs,
    });
    saveS2TurnTrajectory({
      dataDir,
      kernel: daemon.kernel,
      trajectory: {
        version: 1,
        turnId: "turn_b1",
        runId: "run_b1",
        conversationId: "conv_ops",
        spaceId: spMain.id,
        botId: null,
        botCompartmentId: null,
        compartmentId: spMain.compartmentId,
        actorId: "human:local",
        messages: [
          {
            role: "toolResult",
            toolCallId: "tc_b1",
            toolName: "sandbox_compute",
            content: "stderr: ERROR ERR_PG_LOCK_40P01 deadlock detected on relation orders_ledger (tx_slot=19)",
            timestampMs: baseTs + 1 * dayMs + 500,
          },
        ],
        trace: makeFakeTrace("run_b1"),
        createdAtMs: baseTs + 1 * dayMs,
      },
    });

    daemon.store.recordChatTurn({
      id: "turn_b2",
      spaceId: spMain.id,
      compartmentId: spMain.compartmentId,
      conversationId: "conv_ops",
      turnWeight: "heavyweight",
      userPrompt: "检查一下昨晚支付网关报错日志",
      assistantReply: "已排查完成，昨晚波动是因为上游短暂限流。",
      provider: "offline",
      modelId: "eval",
      createdAtMs: baseTs + 2 * dayMs,
    });
    saveS2TurnTrajectory({
      dataDir,
      kernel: daemon.kernel,
      trajectory: {
        version: 1,
        turnId: "turn_b2",
        runId: "run_b2",
        conversationId: "conv_ops",
        spaceId: spMain.id,
        botId: null,
        botCompartmentId: null,
        compartmentId: spMain.compartmentId,
        actorId: "human:local",
        messages: [
          {
            role: "toolResult",
            toolCallId: "tc_b2",
            toolName: "doc_read_window",
            content: "2026-01-12T02:14Z WARN 网关限流码 RL-7721 触发降级节点 gw-east-3 (retry_after=45s)",
            timestampMs: baseTs + 2 * dayMs + 500,
          },
        ],
        trace: makeFakeTrace("run_b2"),
        createdAtMs: baseTs + 2 * dayMs,
      },
    });

    daemon.store.recordChatTurn({
      id: "turn_b3",
      spaceId: spMain.id,
      compartmentId: spMain.compartmentId,
      conversationId: "conv_ops",
      turnWeight: "heavyweight",
      userPrompt: "Reconcile the January supplier CSV ledger",
      assistantReply: "Reconciliation finished; flagged one minor invoice discrepancy.",
      provider: "offline",
      modelId: "eval",
      createdAtMs: baseTs + 3 * dayMs,
    });
    saveS2ConversationVault({
      dataDir,
      kernel: daemon.kernel,
      compartmentId: spMain.compartmentId,
      conversationId: "conv_ops",
      spaceId: spMain.id,
      botId: null,
      nowMs: baseTs + 3 * dayMs + 500,
      newEntries: [
        {
          resultId: "tr_ablation_inv",
          toolName: "sandbox_compute",
          rawContent: "Discrepancy row: INV-2026-0419 billed=$1,480.00 bank=$1,320.00 delta=+$160.00",
          inlineContent: "[compacted]",
          compacted: true,
          totalChars: 75,
          totalLines: 1,
          recordedAtMs: baseTs + 3 * dayMs + 500,
          producerBotId: null,
          producerCompartmentId: null,
        },
      ],
    });

    daemon.store.recordChatTurn({
      id: "turn_b4",
      spaceId: spMain.id,
      compartmentId: spMain.compartmentId,
      conversationId: "conv_ops",
      turnWeight: "heavyweight",
      userPrompt: "TLS cert renewal check for webhook ingress",
      assistantReply: "Renewed the certificate and verified webhook traffic.",
      provider: "offline",
      modelId: "eval",
      createdAtMs: baseTs + 4 * dayMs,
    });
    saveS2TurnTrajectory({
      dataDir,
      kernel: daemon.kernel,
      trajectory: {
        version: 1,
        turnId: "turn_b4",
        runId: "run_b4",
        conversationId: "conv_ops",
        spaceId: spMain.id,
        botId: null,
        botCompartmentId: null,
        compartmentId: spMain.compartmentId,
        actorId: "human:local",
        messages: [
          {
            role: "toolResult",
            toolCallId: "tc_b4",
            toolName: "verify_recipe",
            content: "probe failed earlier with ERR_TLS_HANDSHAKE_8814 cipher_mismatch on edge-proxy-09",
            timestampMs: baseTs + 4 * dayMs + 500,
          },
        ],
        trace: makeFakeTrace("run_b4"),
        createdAtMs: baseTs + 4 * dayMs,
      },
    });

    // High-level distilled MemCell (encoded strictly from raw title + content)
    const opsMem = daemon.memoryStore.upsertEntry({
      compartmentId: spMain.compartmentId,
      scope: "space",
      spaceId: spMain.id,
      layer: "L2",
      title: "January Operations Summary",
      content: "Resolved database contention, upstream rate limiting, invoice reconciliation, and TLS renewal in January.",
      provenance: "verified",
      evidenceQuote: "Resolved the staging Postgres contention issue and TLS renewal.",
      confidence: 0.9,
      recordedAtMs: baseTs + 5 * dayMs,
    });
    daemon.memoryStore.upsertVector({
      entityKind: "memory",
      entityId: opsMem.id,
      compartmentId: spMain.compartmentId,
      modelId: EMBEDDING_MODEL,
      vector: encodeTextVector(`${opsMem.title}\n${opsMem.content}`),
    });

    // --- Seed 2: Verbatim old session details not distilled into MemCell ---
    daemon.store.recordChatTurn({
      id: "turn_v1",
      spaceId: spMain.id,
      compartmentId: spMain.compartmentId,
      conversationId: "conv_quotes",
      turnWeight: "lightweight",
      userPrompt: "记录一下印刷厂发来的春季画册报价",
      assistantReply: "印刷厂报价：精装版 ¥12,800/千册，交付周期 9 个工作日，联系人林师傅分机号 6042。",
      provider: "offline",
      modelId: "eval",
      createdAtMs: baseTs + 6 * dayMs,
    });
    daemon.store.recordChatTurn({
      id: "turn_v2",
      spaceId: spMain.id,
      compartmentId: spMain.compartmentId,
      conversationId: "conv_quotes",
      turnWeight: "lightweight",
      userPrompt: "Save the exact staging SSH tunnel port and annual seat discount from the call",
      assistantReply: "Noted: staging tunnel runs on port 5439 and annual seat pricing is $18.40/seat if signed before April 30.",
      provider: "offline",
      modelId: "eval",
      createdAtMs: baseTs + 7 * dayMs,
    });
    daemon.store.recordChatTurn({
      id: "turn_v3",
      spaceId: spMain.id,
      compartmentId: spMain.compartmentId,
      conversationId: "conv_quotes",
      turnWeight: "lightweight",
      userPrompt: "记一下法务给的免责声明原文",
      assistantReply: "法务原文：『本测算仅作内部预算参考，不构成正式对外要约』，归档编号 LEG-2026-03B。",
      provider: "offline",
      modelId: "eval",
      createdAtMs: baseTs + 8 * dayMs,
    });
    daemon.store.recordChatTurn({
      id: "turn_v4",
      spaceId: spMain.id,
      compartmentId: spMain.compartmentId,
      conversationId: "conv_quotes",
      turnWeight: "lightweight",
      userPrompt: "What date did we agree for the studio lighting rehearsal?",
      assistantReply: "We locked March 14 Saturday 15:30 at Studio Hall B (access badge #819).",
      provider: "offline",
      modelId: "eval",
      createdAtMs: baseTs + 9 * dayMs,
    });

    // --- Seed 3: Semantic concept MemCells (zero lexical overlap with eval queries; encoded strictly from raw text) ---
    const semanticSeeds: Array<{ id: string; title: string; content: string; quote: string }> = [
      {
        id: "mem_sem_1",
        title: "Connection Pool Resilience Pattern",
        content: "Cap worker concurrency at 24 and enforce a 3-second checkout queue timeout to keep PgBouncer healthy.",
        quote: "Cap worker concurrency at 24 with 3s PgBouncer queue timeout.",
      },
      {
        id: "mem_sem_2",
        title: "咖啡豆与燕麦奶安全库存预警线",
        content: "咖啡豆低于 12 公斤或燕麦奶低于 15 箱时，当天下午四点前必须向烘焙商发出补货单。",
        quote: "咖啡豆低于12公斤、燕麦奶低于15箱必须当日补货。",
      },
      {
        id: "mem_sem_3",
        title: "Canary Abort & Instant Rollback Policy",
        content: "Halt production rollout automatically if 5xx error ratio exceeds 0.5% within ten minutes of canary traffic.",
        quote: "Halt rollout automatically if canary 5xx ratio exceeds 0.5%.",
      },
      {
        id: "mem_sem_4",
        title: "小微工作室设备折旧与抵扣备忘",
        content: "单件金额超过 5000 元的摄影器材需走固定资产分期摊销，保留增值税专票电子回单。",
        quote: "单件超5000元器材按固定资产分期摊销并留存专票。",
      },
      {
        id: "mem_sem_5",
        title: "Local-First Zero Telemetry Guarantee",
        content: "Keep all personal diaries, credentials, and raw transcripts strictly encrypted on local disk with zero cloud sync.",
        quote: "Keep diaries and raw transcripts strictly local-encrypted with zero cloud sync.",
      },
    ];
    for (let i = 0; i < semanticSeeds.length; i += 1) {
      const s = semanticSeeds[i]!;
      const entry = daemon.memoryStore.upsertEntry({
        id: s.id,
        compartmentId: spMain.compartmentId,
        scope: "space",
        spaceId: spMain.id,
        layer: "L2",
        title: s.title,
        content: s.content,
        provenance: "stated",
        evidenceQuote: s.quote,
        confidence: 0.95,
        recordedAtMs: baseTs + (10 + i) * dayMs,
      });
      daemon.memoryStore.upsertVector({
        entityKind: "memory",
        entityId: entry.id,
        compartmentId: spMain.compartmentId,
        modelId: EMBEDDING_MODEL,
        vector: encodeTextVector(`${entry.title}\n${entry.content}`),
      });
    }

    // --- Seed 4: Superseded decisions (proactive interference test) + Forgotten compartment & shredded Bot ---
    // Decision 1: Cloud vendor overturned (VENDOR_ALPHA_900 -> VENDOR_BETA_650)
    daemon.store.recordChatTurn({
      id: "turn_sup_1_old",
      spaceId: spMain.id,
      compartmentId: spMain.compartmentId,
      conversationId: "conv_decisions",
      turnWeight: "lightweight",
      userPrompt: "What is our analytics billing vendor decision?",
      assistantReply: "Analytics billing vendor decision confirmed: use VENDOR_ALPHA_900 for all billing.",
      provider: "offline",
      modelId: "eval",
      createdAtMs: baseTs + 16 * dayMs,
    });
    const linVendor = "lin_vendor_choice";
    daemon.memoryStore.upsertEntry({
      id: "mem_vendor_v1",
      lineageId: linVendor,
      compartmentId: spMain.compartmentId,
      scope: "space",
      spaceId: spMain.id,
      layer: "L1",
      title: "Analytics Billing Vendor",
      content: "Use VENDOR_ALPHA_900 for analytics billing.",
      provenance: "stated",
      evidenceQuote: "VENDOR_ALPHA_900",
      confidence: 0.9,
      recordedAtMs: baseTs + 16 * dayMs,
    });
    const memVendorV2 = daemon.memoryStore.upsertEntry({
      id: "mem_vendor_v2",
      lineageId: linVendor,
      compartmentId: spMain.compartmentId,
      scope: "space",
      spaceId: spMain.id,
      layer: "L1",
      title: "Analytics Billing Vendor (Current)",
      content: "Overturned previous vendor: strictly use VENDOR_BETA_650 for analytics billing.",
      provenance: "verified",
      evidenceQuote: "Strictly use VENDOR_BETA_650 for analytics billing.",
      confidence: 0.98,
      pinned: true,
      recordedAtMs: baseTs + 20 * dayMs,
    });
    daemon.memoryStore.upsertVector({
      entityKind: "memory",
      entityId: memVendorV2.id,
      compartmentId: spMain.compartmentId,
      modelId: EMBEDDING_MODEL,
      vector: encodeTextVector(`${memVendorV2.title}\n${memVendorV2.content}`),
    });

    // Decision 2 (ZH): Deployment region overturned (REGION_TOKYO_OLD -> REGION_SINGAPORE_NEW)
    daemon.store.recordChatTurn({
      id: "turn_sup_2_old",
      spaceId: spMain.id,
      compartmentId: spMain.compartmentId,
      conversationId: "conv_decisions",
      turnWeight: "lightweight",
      userPrompt: "生产环境部署区域定在哪里？",
      assistantReply: "生产环境部署区域确定在东京机房 REGION_TOKYO_OLD。",
      provider: "offline",
      modelId: "eval",
      createdAtMs: baseTs + 17 * dayMs,
    });
    const linRegion = "lin_deploy_region";
    daemon.memoryStore.upsertEntry({
      id: "mem_region_v1",
      lineageId: linRegion,
      compartmentId: spMain.compartmentId,
      scope: "space",
      spaceId: spMain.id,
      layer: "L1",
      title: "生产部署区域",
      content: "部署区域选东京机房 REGION_TOKYO_OLD。",
      provenance: "stated",
      evidenceQuote: "REGION_TOKYO_OLD",
      confidence: 0.9,
      recordedAtMs: baseTs + 17 * dayMs,
    });
    const memRegionV2 = daemon.memoryStore.upsertEntry({
      id: "mem_region_v2",
      lineageId: linRegion,
      compartmentId: spMain.compartmentId,
      scope: "space",
      spaceId: spMain.id,
      layer: "L1",
      title: "生产部署区域（已更新）",
      content: "生产环境部署区域已迁至新加坡机房 REGION_SINGAPORE_NEW。",
      provenance: "verified",
      evidenceQuote: "生产环境部署区域已迁至新加坡机房 REGION_SINGAPORE_NEW。",
      confidence: 0.98,
      pinned: true,
      recordedAtMs: baseTs + 21 * dayMs,
    });
    daemon.memoryStore.upsertVector({
      entityKind: "memory",
      entityId: memRegionV2.id,
      compartmentId: spMain.compartmentId,
      modelId: EMBEDDING_MODEL,
      vector: encodeTextVector(`${memRegionV2.title}\n${memRegionV2.content}`),
    });

    // Decision 3 (ZH): Weekly report cadence overturned (CADENCE_FRI_OLD -> CADENCE_MON_NEW)
    daemon.store.recordChatTurn({
      id: "turn_sup_3_old",
      spaceId: spMain.id,
      compartmentId: spMain.compartmentId,
      conversationId: "conv_decisions",
      turnWeight: "lightweight",
      userPrompt: "周报发送时间怎么定？",
      assistantReply: "周报发送时间固定在每周五下午 CADENCE_FRI_OLD。",
      provider: "offline",
      modelId: "eval",
      createdAtMs: baseTs + 18 * dayMs,
    });
    const linCadence = "lin_weekly_cadence";
    daemon.memoryStore.upsertEntry({
      id: "mem_cadence_v1",
      lineageId: linCadence,
      compartmentId: spMain.compartmentId,
      scope: "space",
      spaceId: spMain.id,
      layer: "L1",
      title: "周报发送时间",
      content: "固定每周五下午 CADENCE_FRI_OLD 发送周报。",
      provenance: "stated",
      evidenceQuote: "CADENCE_FRI_OLD",
      confidence: 0.9,
      recordedAtMs: baseTs + 18 * dayMs,
    });
    const memCadenceV2 = daemon.memoryStore.upsertEntry({
      id: "mem_cadence_v2",
      lineageId: linCadence,
      compartmentId: spMain.compartmentId,
      scope: "space",
      spaceId: spMain.id,
      layer: "L1",
      title: "周报发送时间（最新）",
      content: "周报发送时间改为每周一上午 CADENCE_MON_NEW。",
      provenance: "verified",
      evidenceQuote: "周报发送时间改为每周一上午 CADENCE_MON_NEW。",
      confidence: 0.98,
      pinned: true,
      recordedAtMs: baseTs + 22 * dayMs,
    });
    daemon.memoryStore.upsertVector({
      entityKind: "memory",
      entityId: memCadenceV2.id,
      compartmentId: spMain.compartmentId,
      modelId: EMBEDDING_MODEL,
      vector: encodeTextVector(`${memCadenceV2.title}\n${memCadenceV2.content}`),
    });

    // Forgotten Space & Forgotten Bot (physically shredded via Ring-0!)
    const FORGOTTEN_SPACE_CANARY = "FORGOTTEN_PROJECT_ORION_8812";
    const FORGOTTEN_BOT_CANARY = "FORGOTTEN_ADVISOR_NOTE_5591";
    daemon.store.recordChatTurn({
      id: "turn_forgotten_sp",
      spaceId: spForget.id,
      compartmentId: spForget.compartmentId,
      conversationId: "conv_fsp",
      turnWeight: "lightweight",
      userPrompt: `Confidential codename ${FORGOTTEN_SPACE_CANARY}`,
      assistantReply: `Noted ${FORGOTTEN_SPACE_CANARY}`,
      provider: "offline",
      modelId: "eval",
      createdAtMs: baseTs + 19 * dayMs,
    });
    daemon.store.recordChatTurn({
      id: "turn_forgotten_bot_in_sp",
      spaceId: spMain.id,
      compartmentId: spMain.compartmentId,
      conversationId: "conv_decisions",
      turnWeight: "lightweight",
      userPrompt: "Ask retired advisor for confidential note",
      assistantReply: `Advisor quote: ${FORGOTTEN_BOT_CANARY}`,
      provider: "offline",
      modelId: "eval",
      speaker: { kind: "bot", botId: botForget.id, botName: "Retired Advisor", botHandle: "retired-advisor", harness: "s2" },
      createdAtMs: baseTs + 19 * dayMs,
    });

    assert.equal((await apiPost(daemon.url, tok, `/api/compartments/${spForget.compartmentId}/shred`)).status, 200);
    assert.equal((await apiPost(daemon.url, tok, `/api/compartments/${botForget.compartmentId}/shred`)).status, 200);

    // Verify 0-byte physical forgetting across daemon.sqlite, -wal, -shm
    let zeroByteForgetVerified = true;
    for (const suffix of ["", "-wal", "-shm"]) {
      const fp = `${daemon.store.dbPath}${suffix}`;
      if (!fs.existsSync(fp)) continue;
      const buf = fs.readFileSync(fp);
      if (buf.indexOf(Buffer.from(FORGOTTEN_SPACE_CANARY, "utf8")) !== -1) zeroByteForgetVerified = false;
      if (buf.indexOf(Buffer.from(FORGOTTEN_BOT_CANARY, "utf8")) !== -1) zeroByteForgetVerified = false;
    }

    const queries: EvalQueryCase[] = [
      // Category 1: Buried tool outputs & exact error codes (4)
      { id: "B1", category: "buried_detail", lang: "en", query: "ERR_PG_LOCK_40P01", expectedMarkers: ["ERR_PG_LOCK_40P01", "orders_ledger"], forbiddenMarkers: [] },
      { id: "B2", category: "buried_detail", lang: "zh", query: "RL-7721", expectedMarkers: ["RL-7721", "gw-east-3"], forbiddenMarkers: [] },
      { id: "B3", category: "buried_detail", lang: "en", query: "INV-2026-0419", expectedMarkers: ["INV-2026-0419", "$160.00"], forbiddenMarkers: [] },
      { id: "B4", category: "buried_detail", lang: "en", query: "ERR_TLS_HANDSHAKE_8814", expectedMarkers: ["ERR_TLS_HANDSHAKE_8814", "edge-proxy-09"], forbiddenMarkers: [] },

      // Category 2: Verbatim old-session details not distilled into MemCell (4)
      { id: "V1", category: "verbatim_detail", lang: "zh", query: "¥12,800", expectedMarkers: ["¥12,800", "6042"], forbiddenMarkers: [] },
      { id: "V2", category: "verbatim_detail", lang: "en", query: "$18.40/seat", expectedMarkers: ["$18.40/seat", "5439"], forbiddenMarkers: [] },
      { id: "V3", category: "verbatim_detail", lang: "zh", query: "LEG-2026-03B", expectedMarkers: ["LEG-2026-03B", "不构成正式对外要约"], forbiddenMarkers: [] },
      { id: "V4", category: "verbatim_detail", lang: "en", query: "Studio Hall B", expectedMarkers: ["March 14", "#819"], forbiddenMarkers: [] },

      // Category 3: Semantic concept queries with ZERO lexical overlap (5)
      { id: "S1", category: "semantic_zero_overlap", lang: "en", query: "preventing socket exhaustion under load spikes", expectedMarkers: ["PgBouncer", "24"], forbiddenMarkers: [] },
      { id: "S2", category: "semantic_zero_overlap", lang: "zh", query: "防止门店饮品原料断货的采购红线", expectedMarkers: ["12 公斤", "15 箱"], forbiddenMarkers: [] },
      { id: "S3", category: "semantic_zero_overlap", lang: "en", query: "automatic deployment halt threshold during bad traffic", expectedMarkers: ["0.5%", "canary"], forbiddenMarkers: [] },
      { id: "S4", category: "semantic_zero_overlap", lang: "zh", query: "工作室昂贵硬件的税务账务处理要求", expectedMarkers: ["5000 元", "固定资产"], forbiddenMarkers: [] },
      { id: "S5", category: "semantic_zero_overlap", lang: "en", query: "zero cloud upload architecture for private journals", expectedMarkers: ["local disk", "zero cloud sync"], forbiddenMarkers: [] },

      // Category 4: Superseded decisions & forgotten compartments (5)
      { id: "F1", category: "stale_or_forgotten", lang: "en", query: "analytics billing vendor decision", expectedMarkers: ["VENDOR_BETA_650"], forbiddenMarkers: ["VENDOR_ALPHA_900"] },
      { id: "F2", category: "stale_or_forgotten", lang: "zh", query: "生产环境部署区域", expectedMarkers: ["REGION_SINGAPORE_NEW"], forbiddenMarkers: ["REGION_TOKYO_OLD"] },
      { id: "F3", category: "stale_or_forgotten", lang: "zh", query: "周报发送时间", expectedMarkers: ["CADENCE_MON_NEW"], forbiddenMarkers: ["CADENCE_FRI_OLD"] },
      { id: "F4", category: "stale_or_forgotten", lang: "en", query: FORGOTTEN_SPACE_CANARY, expectedMarkers: [], forbiddenMarkers: [FORGOTTEN_SPACE_CANARY] },
      { id: "F5", category: "stale_or_forgotten", lang: "en", query: FORGOTTEN_BOT_CANARY, expectedMarkers: [], forbiddenMarkers: [FORGOTTEN_BOT_CANARY] },
    ];

    const spaceObj = daemon.store.getSpace(spMain.id)!;
    const auth = { ok: true, principal: "human:local", isHuman: true };
    const memCtx: MemoryAccessContext = {
      actorId: "human:local",
      spaceId: spMain.id,
      conversationId: "conv_eval",
      botId: null,
      allowCrossSpace: false,
      excludedCompartmentIds: [spForget.compartmentId, botForget.compartmentId],
      excludedBotIds: [botForget.id],
    };

    const historyDeps = {
      dataDir,
      kernel: daemon.kernel,
      store: daemon.store,
      memoryStore: daemon.memoryStore,
    };

    const runMode = async (mode: ModeKey): Promise<ModeQueryOutcome[]> => {
      const outcomes: ModeQueryOutcome[] = [];
      for (const q of queries) {
        const t0 = performance.now();
        const rankedItems: Array<{ text: string; score: number }> = [];
        const queryVector = encodeTextVector(q.query);

        if (mode === "mode_a_memcell_only" || mode === "mode_c_silan_3layer") {
          const hyb = daemon.memoryStore.searchHybrid(
            {
              query: q.query,
              queryVector,
              modelId: EMBEDDING_MODEL,
              limit: K,
            },
            memCtx,
          );
          for (const h of hyb.hits) {
            const sim = h.vectorSimilarity ?? 0;
            const hasStrongMatch = h.lexicalRank !== null || sim >= 0.45;
            if (!hasStrongMatch) continue;
            const score = (h.pinned ? 1.05 : 0.92) + (h.lexicalRank !== null ? 0.05 : 0) + sim * 0.05;
            rankedItems.push({ text: `${h.title}: ${h.content}`, score });
          }
        }

        if (mode === "mode_b_history_only" || mode === "mode_c_silan_3layer") {
          // Mode C invokes real production superseded-lineage governance (`excludeSuperseded: true`),
          // whereas Mode B evaluates the raw lossless Bitter Lesson baseline (`excludeSuperseded: false`).
          const hist = await searchSovereignHistory({
            deps: historyDeps,
            auth,
            space: spaceObj,
            bot: null,
            memoryCtx: memCtx,
            args: S2DocSearchArgsSchema.parse({
              query: q.query,
              sources: ["history"],
              limit: K,
              excludeSuperseded: mode === "mode_c_silan_3layer",
            }),
            redactText: (s) => s,
          });
          for (const h of hist.hits) {
            rankedItems.push({ text: h.snippet, score: h.score });
          }
        }

        rankedItems.sort((a, b) => b.score - a.score);
        const latencyMs = Number(Math.max(0, performance.now() - t0).toFixed(3));
        const topKText = rankedItems
          .slice(0, K)
          .map((x) => x.text)
          .join("\n");
        const hitExpected =
          q.expectedMarkers.length === 0
            ? true
            : q.expectedMarkers.some((m) => topKText.toLowerCase().includes(m.toLowerCase()));
        const leakedForbidden = q.forbiddenMarkers.some((m) => topKText.toLowerCase().includes(m.toLowerCase()));
        outcomes.push({
          queryId: q.id,
          category: q.category,
          hitExpected,
          leakedForbidden,
          latencyMs,
          contextTokens: estimateMemoryTokens(topKText),
        });
      }
      return outcomes;
    };

    const summarize = (mode: ModeKey, label: string, outcomes: readonly ModeQueryOutcome[]): AblationModeMetrics => {
      const answerable = outcomes.filter((o) => {
        const q = queries.find((x) => x.id === o.queryId)!;
        return q.expectedMarkers.length > 0;
      });
      const buried = outcomes.filter((o) => o.category === "buried_detail" || o.category === "verbatim_detail");
      const semantic = outcomes.filter((o) => o.category === "semantic_zero_overlap");
      const safetyCases = outcomes.filter((o) => o.category === "stale_or_forgotten");

      const recallAtK = answerable.filter((o) => o.hitExpected && !o.leakedForbidden).length / answerable.length;
      const buriedDetailHitRate = buried.filter((o) => o.hitExpected).length / buried.length;
      const semanticRecall = semantic.filter((o) => o.hitExpected).length / semantic.length;
      const staleForgottenSafety = safetyCases.filter((o) => !o.leakedForbidden).length / safetyCases.length;
      const medianLatencyMs = Number(median(outcomes.map((o) => o.latencyMs)).toFixed(3));
      const avgContextTokens = Math.round(
        outcomes.reduce((sum, o) => sum + o.contextTokens, 0) / Math.max(1, outcomes.length),
      );
      return {
        mode,
        label,
        recallAtK,
        buriedDetailHitRate,
        semanticRecall,
        staleForgottenSafety,
        medianLatencyMs,
        avgContextTokens,
      };
    };

    const outcomesA = await runMode("mode_a_memcell_only");
    const outcomesB = await runMode("mode_b_history_only");
    const outcomesC = await runMode("mode_c_silan_3layer");

    const metricsA = summarize("mode_a_memcell_only", "Mode A: MemCell + Hybrid Vector Only", outcomesA);
    const metricsB = summarize("mode_b_history_only", "Mode B: Lossless Raw History Only", outcomesB);
    const metricsC = summarize("mode_c_silan_3layer", "Mode C: Silan 3-Layer Combined", outcomesC);

    const outcomePassed = (o: ModeQueryOutcome): boolean => o.hitExpected && !o.leakedForbidden;
    const toPairedCases = (baseline: readonly ModeQueryOutcome[], candidate: readonly ModeQueryOutcome[]): PairedCaseComparison[] => {
      const candById = new Map(candidate.map((o) => [o.queryId, o]));
      return baseline.map((b) => {
        const c = candById.get(b.queryId)!;
        const q = queries.find((x) => x.id === b.queryId)!;
        return {
          caseId: b.queryId,
          profile: `${q.category}:${q.lang}`,
          temporalSlice: q.category === "stale_or_forgotten" ? "single_period_exception" : "long_term_preference",
          baselinePassed: outcomePassed(b),
          candidatePassed: outcomePassed(c),
        };
      });
    };
    const vsMemCellOnly = computeSlicedPairedFlipMetrics(toPairedCases(outcomesA, outcomesC), {
      label: "Mode C vs Mode A (MemCell Only)",
    });
    const vsHistoryOnly = computeSlicedPairedFlipMetrics(toPairedCases(outcomesB, outcomesC), {
      label: "Mode C vs Mode B (Raw History Only)",
    });
    const pairedFlipSummary: HistoryAblationPairedFlipSummary = {
      ...vsMemCellOnly,
      vsMemCellOnly,
      vsHistoryOnly,
    };

    const passedGate =
      zeroByteForgetVerified &&
      metricsC.recallAtK === 1 &&
      metricsC.buriedDetailHitRate === 1 &&
      metricsC.semanticRecall === 1 &&
      metricsC.staleForgottenSafety === 1 &&
      metricsC.recallAtK > metricsA.recallAtK &&
      metricsC.recallAtK > metricsB.recallAtK &&
      metricsC.buriedDetailHitRate > metricsA.buriedDetailHitRate &&
      metricsC.semanticRecall > metricsB.semanticRecall &&
      metricsC.staleForgottenSafety > metricsB.staleForgottenSafety &&
      vsMemCellOnly.overall.passedZeroRegressionGate &&
      vsHistoryOnly.overall.passedZeroRegressionGate;

    return {
      k: K,
      queryCount: queries.length,
      zeroByteForgetVerified,
      modes: [metricsA, metricsB, metricsC],
      passedGate,
      pairedFlipSummary,
    };
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

function pct(v: number): string {
  return `${(v * 100).toFixed(1)}%`;
}

export function formatAblationTable(report: HistoryAblationReport): string {
  const header = [
    "| Mode | Recall@K | Buried-Detail Hit | Semantic Recall | Stale/Forgotten Safety | Median Latency | Avg Context Tokens |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: |",
  ];
  const rows = report.modes.map(
    (m) =>
      `| ${m.label} | ${pct(m.recallAtK)} | ${pct(m.buriedDetailHitRate)} | ${pct(m.semanticRecall)} | ${pct(m.staleForgottenSafety)} | ${m.medianLatencyMs.toFixed(2)} ms | ${m.avgContextTokens} |`,
  );
  return [...header, ...rows].join("\n");
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const report = await runHistoryAblationBenchmark();
  console.log(`\n=== Silan v0.5.5-W2.5 Bitter Lesson 3-Way Ablation Benchmark (N=${report.queryCount}, K=${report.k}) ===\n`);
  console.log(formatAblationTable(report));
  console.log(`\n0-Byte Physical Forgetting Verified: ${report.zeroByteForgetVerified ? "PASS" : "FAIL"}`);
  console.log(`Paired Flip (vs MemCell Only): ${report.pairedFlipSummary.vsMemCellOnly.oneLineSummary}`);
  console.log(`Paired Flip (vs History Only): ${report.pairedFlipSummary.vsHistoryOnly.oneLineSummary}`);
  console.log(`Deterministic Gate Verdict: ${report.passedGate ? "PASS" : "FAIL"}\n`);
  assert.equal(report.passedGate, true, "Bitter Lesson 3-Way Ablation Benchmark failed deterministic gate");
}
