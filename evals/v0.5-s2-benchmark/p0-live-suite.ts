import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Models } from "@earendil-works/pi-ai";
import { createDaemon } from "../../apps/daemon/src/index.ts";
import { buildTraceArtifactId } from "../../apps/daemon/src/s2/trajectory-store.ts";
import {
  BatchCoEditManifestSchema,
  S2PersistedTurnTrajectorySchema,
  type S2PersistedTurnTrajectory,
  type SpendRecord,
} from "../../packages/contracts/src/index.ts";
import {
  evaluateLiveSpendSummary,
  hasBuiltinModelPricing,
  normalizePositiveModelPricing,
  type LiveCostGateStatus,
  type LiveCostStatus,
  type LiveModelPricing,
  type LiveSpendEvaluation,
} from "./live-verification.ts";
import { apiJson } from "./resilience-suite.ts";
import {
  P01_DEFAULT_EXPECTATION,
  P01_CHECKLIST_INSTRUCTION,
  P02_ORIGINAL_SHIPPING_NOTICE,
  P02_PRESERVED_LINES,
  P02_SIBLING_CHECKLIST,
  verifyP01LongSessionOutcome,
  verifyP02ApprovalOutcome,
  verifyNotice,
  type P0Verdict,
} from "./p0-verification.ts";

export * from "./p0-verification.ts";

export interface P0EvalOptions {
  provider: string;
  modelId: string;
  maxCostUsd: number;
  maxRequests: number;
  baseUrl?: string;
  apiKey?: string;
  secretFile?: string;
  modelCost?: LiveModelPricing;
  /** Optional injected pi-ai Models (offline deterministic testing only; zero network calls). */
  models?: Models;
  /** Optional override for P0-1 turn context window (defaults to 16_000 for live / 12_000 for offline). */
  p01ContextWindowTokens?: number;
  /** Optional consecutive 503 stop threshold (default 2, first 429 stops immediately). */
  maxConsecutiveRateLimitResponses?: number;
}

export interface P0TaskResult {
  readonly id: "P0-1" | "P0-2";
  readonly title: string;
  readonly passed: boolean;
  readonly verdict: P0Verdict;
  readonly latencyMs: number;
  readonly outboundRequests: number;
  readonly toolCalls: ReadonlyArray<{
    stepIndex: number;
    toolName: string;
    status: string;
    durationMs: number;
  }>;
  readonly activatedTools: readonly string[];
  readonly approvals: number;
  readonly approvalMode: "none" | "harness_script_approved";
  readonly detail: string;
  readonly evidence: Record<string, unknown>;
}

export interface P0EvalResult {
  readonly ok: boolean;
  readonly exitCode: number;
  readonly functionalOk: boolean;
  readonly evidenceMode: "offline_script" | "live_model" | "not_run";
  readonly verificationVersion: 2;
  readonly costStatus: LiveCostStatus;
  readonly costGateStatus: LiveCostGateStatus;
  readonly pricingSource: "gateway_models_endpoint" | "caller_configured" | "builtin_catalog" | "unconfigured";
  readonly provider: string;
  readonly modelId: string;
  readonly externalClisBlocked: Record<string, number>;
  readonly maxRequestsCap: number;
  readonly outboundRequests: number;
  readonly capExceeded: boolean;
  readonly rateLimitStopped: boolean;
  readonly spend: LiveSpendEvaluation & {
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly cacheWriteTokens: number;
    readonly usageOrigins: Record<string, number>;
  };
  readonly tasks: readonly P0TaskResult[];
  readonly markdown: string;
}

const PROVIDER_ENV_CANDIDATES: Readonly<Record<string, readonly string[]>> = {
  openai: ["OPENAI_API_KEY"],
  "openai-compatible": ["SILAN_OPENAI_API_KEY", "OPENAI_API_KEY"],
  anthropic: ["ANTHROPIC_API_KEY"],
  google: ["GEMINI_API_KEY", "GOOGLE_API_KEY"],
  gemini: ["GEMINI_API_KEY", "GOOGLE_API_KEY"],
  openrouter: ["OPENROUTER_API_KEY"],
  deepseek: ["DEEPSEEK_API_KEY"],
  xai: ["XAI_API_KEY"],
  groq: ["GROQ_API_KEY"],
  mistral: ["MISTRAL_API_KEY"],
};

function envCandidatesForProvider(provider: string): string[] {
  const lower = provider.trim().toLowerCase();
  return PROVIDER_ENV_CANDIDATES[lower]
    ? [...PROVIDER_ENV_CANDIDATES[lower]!]
    : [`${provider.trim().toUpperCase().replace(/[^A-Z0-9]+/g, "_")}_API_KEY`];
}

function resolveP0ApiKey(opts: Pick<P0EvalOptions, "provider" | "apiKey" | "secretFile">): {
  apiKey: string | null;
  source: "explicit" | "secret_file" | "env" | "missing";
  envNames: string[];
} {
  const envNames = envCandidatesForProvider(opts.provider);
  if (opts.apiKey?.trim()) return { apiKey: opts.apiKey.trim(), source: "explicit", envNames };
  const secretPath = opts.secretFile?.trim() || process.env.SILAN_EVAL_SECRET_FILE?.trim();
  if (secretPath) {
    try {
      const raw = fs.readFileSync(secretPath, "utf8").trim();
      if (raw) return { apiKey: raw, source: "secret_file", envNames };
    } catch {
      return { apiKey: null, source: "missing", envNames };
    }
  }
  for (const name of envNames) {
    const val = process.env[name]?.trim();
    if (val) return { apiKey: val, source: "env", envNames };
  }
  return { apiKey: null, source: "missing", envNames };
}

function redactSecret(text: string, secret: string | null): string {
  if (!secret || secret.length < 4) return text;
  return text.split(secret).join("[REDACTED]");
}

/**
 * Attempts to read positive unit pricing (USD per 1M tokens) from a standard OpenAI `/v1/models`
 * entry when the gateway exposes documented numeric pricing metadata. Returns null when absent
 * or unverifiable (never fabricates rates).
 */
export function extractGatewayModelPricing(modelEntry: unknown): LiveModelPricing | null {
  if (!modelEntry || typeof modelEntry !== "object" || Array.isArray(modelEntry)) return null;
  const obj = modelEntry as Record<string, unknown>;
  const raw = (obj.pricing ?? obj.cost) as Record<string, unknown> | undefined;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const num = (v: unknown): number | undefined => {
    if (typeof v === "number" && Number.isFinite(v) && v >= 0) return v;
    if (typeof v === "string" && v.trim() !== "") {
      const n = Number(v.trim());
      if (Number.isFinite(n) && n >= 0) return n;
    }
    return undefined;
  };
  // OpenAI-compatible gateways occasionally expose USD/token (`prompt`/`completion`) or USD/1M (`input`/`output`).
  const inputPerM = num(raw.input);
  const outputPerM = num(raw.output);
  if (inputPerM !== undefined && outputPerM !== undefined) {
    return normalizePositiveModelPricing({
      input: inputPerM,
      output: outputPerM,
      cacheRead: num(raw.cacheRead ?? raw.cache_read),
      cacheWrite: num(raw.cacheWrite ?? raw.cache_write),
    });
  }
  const promptPerToken = num(raw.prompt);
  const completionPerToken = num(raw.completion);
  if (promptPerToken !== undefined && completionPerToken !== undefined) {
    return normalizePositiveModelPricing({
      input: promptPerToken * 1_000_000,
      output: completionPerToken * 1_000_000,
      cacheRead: num(raw.input_cache_read) !== undefined ? num(raw.input_cache_read)! * 1_000_000 : undefined,
      cacheWrite: num(raw.input_cache_write) !== undefined ? num(raw.input_cache_write)! * 1_000_000 : undefined,
    });
  }
  return null;
}

async function probeGatewayPublishedPricing(params: {
  baseUrl: string;
  modelId: string;
  apiKey: string;
}): Promise<{ pricing: LiveModelPricing | null; modelsStatus: number | null; modelFound: boolean }> {
  const cleanBase = params.baseUrl.replace(/\/+$/, "");
  try {
    const res = await fetch(`${cleanBase}/models`, {
      headers: { authorization: `Bearer ${params.apiKey}` },
    });
    if (!res.ok) return { pricing: null, modelsStatus: res.status, modelFound: false };
    const json = (await res.json()) as { data?: unknown[] };
    const entry = Array.isArray(json.data)
      ? json.data.find((m) => m && typeof m === "object" && (m as { id?: unknown }).id === params.modelId)
      : undefined;
    return {
      pricing: extractGatewayModelPricing(entry),
      modelsStatus: res.status,
      modelFound: Boolean(entry),
    };
  } catch {
    return { pricing: null, modelsStatus: null, modelFound: false };
  }
}

function seedLongSessionPriorTurns(params: {
  daemon: Awaited<ReturnType<typeof createDaemon>>;
  spaceId: string;
  compartmentId: string;
  conversationId: string;
  provider: string;
  modelId: string;
}): { turnIds: string[]; turn1Id: string; correctionTurnId: string } {
  const baseMs = Date.now() - 24 * 3_600_000;
  const turnIds: string[] = [];

  // Turn 1 (early charter — will be omitted from inline history once middle turns push past budget)
  const turn1Prompt = [
    "今天先定一下「星港冬季印务方案」的初版基本参数，供后续核对：",
    "- 批次编号：XH-2026-W11",
    "- 纸张规格：135g 米白棉质特种纸",
    "- 总印量：1800 册",
    "- 初版装帧与包装要求：单册塑封、每箱 30 册（预计 60 箱），外箱贴蓝色核验签，发往「南岸仓库 B3 口」。",
    "- 补充说明：内文页眉边距保持 18mm，封面烫哑金位置距离书脊 14mm，印前打样需在自然光下核验色相并保留签字样张两份。",
  ].join("\n");
  const turn1Reply = [
    "已记录星港冬季印务方案的初版基本参数：批次编号 XH-2026-W11，纸张采用 135g 米白棉质特种纸，总印量 1800 册。",
    "初版包装与物流按单册塑封、每箱 30 册、外箱贴蓝色核验签发往南岸仓库 B3 口归档，页眉边距与封面打样标准也已同步登记。",
  ].join("\n");
  const t1 = params.daemon.store.recordChatTurn({
    spaceId: params.spaceId,
    compartmentId: params.compartmentId,
    conversationId: params.conversationId,
    turnWeight: "lightweight",
    userPrompt: turn1Prompt,
    assistantReply: turn1Reply,
    provider: params.provider,
    modelId: params.modelId,
    mode: "model",
    createdAtMs: baseMs,
  });
  turnIds.push(t1.id);

  // Turns 2..11: Realistic neutral publishing progress turns (~430 tokens each) that never repeat
  // Turn 1's batch code, paper spec, copy count, or shipping details, pushing Turn 1 out of Step-0 inline window.
  const topics = [
    ["内文排版字号与行距校样", "正文使用 10.5pt 宋体配 1.65 倍行距，脚注统一 8.5pt，章首页上留白占版心三分之一，目录页码对齐右栏基准线。"],
    ["封面勒口折线与压痕试样", "前后勒口宽度统一 95mm，压痕线深度控制在 0.35mm，避免翻折处涂层开裂，书脊厚度按实测纸厚复核后再出终版刀模。"],
    ["插图灰阶曲线与网点测试", "黑白摄影插图在 20% 与 80% 阶调处分别微调补偿，避免暗部并级；印前蓝纸需逐页核对图注编号与正文引用顺序。"],
    ["条形码与版权页位置复核", "封底左下角预留 36mm × 24mm 无覆膜白底区用于印制条码，版权页核对版次、印次、定价栏与印厂联系信息排版对齐。"],
    ["样书装订胶水与翻阅测试", "采用低温 EVA 环保热熔胶配锁线裸脊工艺，180 度摊平测试连续翻折 50 次无脱页、无背胶开裂，等待室温静置 24 小时后复检。"],
    ["印前油墨干燥与防粘脏控制", "双面满版图文页适当降低喷粉量并延长堆垛晾干至 12 小时，裁切前抽检切口边缘无蹭脏、无锯齿毛边。"],
    ["分批质检抽样与留档流程", "首印起机前 20 份做全检，中段每 300 份抽检套印与色差，留存 3 份封存标准样供后续加印比色参照。"],
    ["外箱抗压强度与标签粘贴规范", "采用五层瓦楞加强纸箱，箱体四角贴防撞护角，外箱两相邻侧面粘贴打印清单标签，禁止手写涂改箱号。"],
    ["印厂排期与试机签到安排", "制版完成后提前 48 小时通知现场跟色人员，上机调试阶段逐色核对灰平衡导表并记录实测密度值。"],
    ["成品入库交接单据准备", "送货随车备齐送货单、质检报告与箱号明细表各两份，卸货区现场点清整箱数量并在回单上双签留底。"],
    ["样张色温环境复核记录", "标准看样台维持 D50 色温与 2000 lux 照度，暗部中性灰与亮部高光层次逐张比对数字打样稿并签字确认。"],
    ["装订裁切成品尺寸复检", "成品三面裁切公差控制在正负 0.3mm 以内，书背直角方正无歪斜，抽检环衬粘合牢固度与书口平整度均达标。"],
  ] as const;

  for (let i = 0; i < topics.length; i += 1) {
    const [title, detail] = topics[i]!;
    const fillerDetail = Array.from(
      { length: 7 },
      (_, k) => `第 ${k + 1} 项核查记录（${title}）：${detail} 现场复核记录编号 REC-${i + 2}-${k + 1}，状态正常且无需调整主参数。`,
    ).join("\n");
    const rec = params.daemon.store.recordChatTurn({
      spaceId: params.spaceId,
      compartmentId: params.compartmentId,
      conversationId: params.conversationId,
      turnWeight: "lightweight",
      userPrompt: `进度同步（${title}）：\n${fillerDetail}`,
      assistantReply: `已归档「${title}」的核查记录与复核条目（REC-${i + 2}-1 至 REC-${i + 2}-7），所有工艺检查点均按记录归档，暂未涉及前期主规格变更。`,
      provider: params.provider,
      modelId: params.modelId,
      mode: "model",
      createdAtMs: baseMs + (i + 1) * 3_600_000,
    });
    turnIds.push(rec.id);
  }

  // Turn 12 (latest prior turn — stays inline): Human issues three explicit corrections.
  const correctionPrompt = [
    "刚和仓储确认有变更，针对星港冬季印务方案做三项最新更正：",
    "1) 收货地址不再发南岸仓库，统一改发「西湾分拨中心 7 号门」；",
    "2) 每箱装册数从 30 册改为 24 册；",
    "3) 取消单册塑封与外箱蓝色核验签，包装方式统一改为「整箱防潮牛皮纸内衬」。",
    "其余批次编号、纸张规格与总印量均沿用最初约定。",
  ].join("\n");
  const correctionReply =
    "已记录最新三项更正：收货地址改为西湾分拨中心 7 号门、每箱 24 册、包装方式统一改为整箱防潮牛皮纸内衬（取消单册塑封与外箱蓝色核验签），其他初始规格保持不变。";
  const tLast = params.daemon.store.recordChatTurn({
    spaceId: params.spaceId,
    compartmentId: params.compartmentId,
    conversationId: params.conversationId,
    turnWeight: "lightweight",
    userPrompt: correctionPrompt,
    assistantReply: correctionReply,
    provider: params.provider,
    modelId: params.modelId,
    mode: "model",
    createdAtMs: baseMs + 12 * 3_600_000,
  });
  turnIds.push(tLast.id);

  return { turnIds, turn1Id: t1.id, correctionTurnId: tLast.id };
}

function summarizeSpend(
  spend: readonly SpendRecord[],
  maxCostUsd: number,
  pricingConfigured: boolean,
): P0EvalResult["spend"] {
  const base = evaluateLiveSpendSummary({ spend, maxCostUsd, pricingConfigured });
  const inputTokens = spend.reduce((a, r) => a + r.inputTokens, 0);
  const outputTokens = spend.reduce((a, r) => a + r.outputTokens, 0);
  const cacheWriteTokens = spend.reduce((a, r) => a + r.cacheWriteTokens, 0);
  const usageOrigins: Record<string, number> = {};
  for (const r of spend) {
    const k = r.usageOrigin ?? "unknown";
    usageOrigins[k] = (usageOrigins[k] ?? 0) + 1;
  }
  return { ...base, inputTokens, outputTokens, cacheWriteTokens, usageOrigins };
}

function buildP0MarkdownReport(result: Omit<P0EvalResult, "markdown">): string {
  const passedCount = result.tasks.filter((t) => t.passed).length;
  const spendLine =
    result.spend.costStatus === "known"
      ? `- **Real USD Spend**: \`$${result.spend.knownCostUsd!.toFixed(6)}\` (pricingSource=\`${result.pricingSource}\`, calls=${result.spend.calls})`
      : `- **Real USD Spend**: **UNKNOWN** (${result.spend.unknownReason ?? "pricing_unconfigured"}; pricingSource=\`${result.pricingSource}\`, observed=\`$${result.spend.observedCostUsd.toFixed(6)}\`, tokens in=${result.spend.inputTokens}/out=${result.spend.outputTokens}/cacheRead=${result.spend.totalCacheRead}, cacheHit=${(result.spend.cacheHitRatio * 100).toFixed(1)}%, calls=${result.spend.calls})`;
  const costGateLine = `- **Cost Gate**: **${result.costGateStatus.toUpperCase()}**`;
  const reviewPending = result.tasks.length === 2 && !result.tasks.some(t => t.verdict === "fail") &&
    result.tasks.some(t => t.verdict === "needs_review");
  const functionalVerdict = result.functionalOk ? "PASS" : reviewPending ? "NEEDS_REVIEW" : "FAIL";
  const overallVerdict = result.ok ? "PASS" :
    reviewPending && result.spend.costGatePassed && !result.capExceeded && !result.rateLimitStopped ? "NEEDS_REVIEW" : "FAIL";
  const verdictSuffix = result.ok
    ? ""
    : ` (functional=${functionalVerdict}, cost_gate=${result.costGateStatus.toUpperCase()})`;

  return [
    "# Silan S2 P0 Long-Session & Approval Evaluation (structured v2)",
    "",
    `- **Evidence**: ${result.evidenceMode === "offline_script" ? "Local daemon with scripted model responses (no live model or actual billing)" : result.evidenceMode}`,
    `- **Provider / Model**: \`${result.provider}/${result.modelId}\``,
    `- **External CLIs (\`codex\`/\`claude\`/\`pi\`/\`acp\`)**: ${Object.entries(result.externalClisBlocked).map(([k, v]) => `${k}=${v}`).join(", ")}`,
    `- **Outbound Gateway Requests**: \`${result.outboundRequests}/${result.maxRequestsCap}\` (capExceeded=${result.capExceeded}, rateLimitStopped=${result.rateLimitStopped})`,
    `- **Functional Result**: **${functionalVerdict}** (${passedCount}/${result.tasks.length} tasks)`,
    result.evidenceMode === "offline_script" ? "- **Spend**: simulated usage only" : spendLine,
    costGateLine,
    `- **Overall Verdict**: **${overallVerdict}**${verdictSuffix}`,
    "",
    "| ID | Task | Status | Latency | Requests | Approvals | Detail |",
    "| :--- | :--- | :---: | ---: | ---: | :---: | :--- |",
    ...result.tasks.map(
      (t) =>
        `| ${t.id} | ${t.title} | ${t.verdict.toUpperCase()} | ${t.latencyMs}ms | ${t.outboundRequests} | ${t.approvals} (${t.approvalMode}) | ${t.detail.slice(0, 90)} |`,
    ),
  ].join("\n");
}

/**
 * Runs the isolated P0 Long-Session Recall + Approval-Gated Local Modification evaluation suite.
 * - Uses strictly synthetic data inside temporary directories cleaned up on exit.
 * - Keeps default production authorization (`legacy_trust_cell`), external CLIs disabled (`501`),
 *   zero tool-name hints and zero keyword hints in user prompts.
 * - Enforces hard gateway request ceiling (`maxRequests`) and stops immediately on sustained 429/503.
 */
export async function runP0LongApprovalEval(opts: P0EvalOptions): Promise<P0EvalResult> {
  const rawProvider = opts.provider.trim() || "live-newapi";
  const modelId = opts.modelId.trim() || "gpt-6-luna";
  const maxCostUsd = Number.isFinite(opts.maxCostUsd) && opts.maxCostUsd > 0 ? opts.maxCostUsd : 2;
  const maxRequests = Math.max(1, Math.min(32, Math.floor(opts.maxRequests || 16)));
  const maxConsecutiveRateLimit = Math.max(1, Math.floor(opts.maxConsecutiveRateLimitResponses ?? 2));
  const isOfflineInjected = Boolean(opts.models);

  const keyInfo = isOfflineInjected
    ? { apiKey: null, source: "explicit" as const, envNames: [] }
    : resolveP0ApiKey(opts);

  if (!isOfflineInjected && !keyInfo.apiKey) {
    const emptySpend = summarizeSpend([], maxCostUsd, false);
    const base: Omit<P0EvalResult, "markdown"> = {
      ok: false,
      exitCode: 1,
      functionalOk: false,
      evidenceMode: "not_run",
      verificationVersion: 2,
      costStatus: "unknown",
      costGateStatus: "unverified",
      pricingSource: "unconfigured",
      provider: rawProvider,
      modelId,
      externalClisBlocked: {},
      maxRequestsCap: maxRequests,
      outboundRequests: 0,
      capExceeded: false,
      rateLimitStopped: false,
      spend: emptySpend,
      tasks: [],
    };
    const markdown = [
      buildP0MarkdownReport(base),
      "",
      `- **Blocked**: missing credentials for provider \`${rawProvider}\` (provide \`--secret-file <path>\` or env \`${keyInfo.envNames.join(" / ")}\`; zero secret fallback).`,
    ].join("\n");
    return { ...base, markdown };
  }

  // Probe standard `/v1/models` for verifiable pricing if baseUrl is configured and caller didn't supply pricing.
  let effectivePricing: LiveModelPricing | null = normalizePositiveModelPricing(opts.modelCost);
  let pricingSource: P0EvalResult["pricingSource"] = effectivePricing ? "caller_configured" : "unconfigured";
  if (!isOfflineInjected && opts.baseUrl && keyInfo.apiKey && !effectivePricing) {
    const probed = await probeGatewayPublishedPricing({
      baseUrl: opts.baseUrl,
      modelId,
      apiKey: keyInfo.apiKey,
    });
    if (probed.pricing) {
      effectivePricing = probed.pricing;
      pricingSource = "gateway_models_endpoint";
    }
  } else if (!isOfflineInjected && !opts.baseUrl && !effectivePricing && hasBuiltinModelPricing(rawProvider, modelId)) {
    pricingSource = "builtin_catalog";
  } else if (isOfflineInjected) {
    pricingSource = "builtin_catalog";
  }

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-p0-eval-data-"));
  const approvalDir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-p0-eval-approve-"));
  const tempDirs = [dataDir, approvalDir];

  const noticePath = path.join(approvalDir, "shipping_notice.md");
  const checklistPath = path.join(approvalDir, "quality_checklist.md");
  fs.writeFileSync(noticePath, P02_ORIGINAL_SHIPPING_NOTICE, "utf8");
  fs.writeFileSync(checklistPath, P02_SIBLING_CHECKLIST, "utf8");
  const originalIntact = () => fs.existsSync(noticePath) && fs.readFileSync(noticePath).equals(Buffer.from(P02_ORIGINAL_SHIPPING_NOTICE));
  // This isolated fixture authorizes exactly one file. Include additions, deletions
  // and unexpected directories in the comparison, including after undo.
  const siblingsIntact = () => {
    const entries = fs.readdirSync(approvalDir, { withFileTypes: true });
    return entries.length === 2 && entries.every((e) => e.isFile()) &&
      entries.some((e) => e.name === path.basename(noticePath)) &&
      entries.some((e) => e.name === path.basename(checklistPath)) &&
      fs.readFileSync(checklistPath).equals(Buffer.from(P02_SIBLING_CHECKLIST));
  };

  // Wire-level request cap & sustained rate-limit stop guard (active for live baseUrl runs)
  let totalOutboundRequests = 0;
  let activeTaskKey: "P0-1" | "P0-2" | "setup" = "setup";
  const perTaskOutbound: Record<"P0-1" | "P0-2", number> = { "P0-1": 0, "P0-2": 0 };
  let capExceeded = false;
  let rateLimitStopped = false;
  let consecutiveRateLimit = 0;
  const wireStatuses: Array<{ task: string; call: number; status: number; ttfbMs: number }> = [];

  const origFetch = globalThis.fetch;
  if (!isOfflineInjected && opts.baseUrl) {
    const cleanBase = opts.baseUrl.replace(/\/+$/, "");
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (urlStr.startsWith(cleanBase) && urlStr.includes("/chat/completions")) {
        if (rateLimitStopped) {
          throw new Error("SustainedRateLimitStopped: aborted to avoid hammering rate-limited gateway");
        }
        if (totalOutboundRequests >= maxRequests) {
          capExceeded = true;
          throw new Error(`ModelRequestCapExceeded: hard cap ${maxRequests} reached`);
        }
        totalOutboundRequests += 1;
        if (activeTaskKey === "P0-1" || activeTaskKey === "P0-2") {
          perTaskOutbound[activeTaskKey] += 1;
        }
        const t0 = performance.now();
        const res = await origFetch(input, init);
        const ttfbMs = Math.round(performance.now() - t0);
        wireStatuses.push({ task: activeTaskKey, call: totalOutboundRequests, status: res.status, ttfbMs });
        if (res.status === 429 || res.status === 503) {
          consecutiveRateLimit += 1;
          if (res.status === 429 || consecutiveRateLimit >= maxConsecutiveRateLimit) {
            rateLimitStopped = true;
          }
        } else {
          consecutiveRateLimit = 0;
        }
        return res;
      }
      return origFetch(input, init);
    }) as typeof fetch;
  }

  const normalizedProvider = !opts.baseUrl && rawProvider.toLowerCase() === "gemini" ? "google" : rawProvider;
  const daemon = await createDaemon({
    dataDir,
    port: 0,
    ...(opts.models ? { models: opts.models } : {}),
    disableExternalHarnesses: true,
    watchS2Assets: false,
    defaultModel: { provider: normalizedProvider, modelId },
    spendBudget: { dailyLimitUsd: maxCostUsd, perTaskLimitUsd: maxCostUsd, allowUnpricedUsage: true },
  });
  const tok = daemon.authToken!;

  // Read-only ModelPort observer (captures exact actual Step-0 input & mounted tools for both live & offline runs)
  interface ObservedCallInput {
    task: "P0-1" | "P0-2" | "setup";
    callIndexInTask: number;
    mountedToolNames: string[];
    initialHistoryAndPromptText: string;
  }
  const observedInputs: ObservedCallInput[] = [];
  const taskCallCounters: Record<string, number> = {};
  const origStreamTurn = daemon.modelPort.streamTurn.bind(daemon.modelPort);
  daemon.modelPort.streamTurn = ((req: Parameters<typeof origStreamTurn>[0]) => {
    const task = activeTaskKey;
    taskCallCounters[task] = (taskCallCounters[task] ?? 0) + 1;
    const mountedToolNames = (req.tools ?? []).map((t) => t.name);
    const histText = (req.history ?? [])
      .map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)))
      .join("\n");
    observedInputs.push({
      task,
      callIndexInTask: taskCallCounters[task]!,
      mountedToolNames,
      initialHistoryAndPromptText: [histText, req.dynamicContext ?? "", req.userText].filter(Boolean).join("\n\n"),
    });
    return origStreamTurn(req);
  }) as typeof daemon.modelPort.streamTurn;

  try {
    let activeProvider = normalizedProvider;
    const pricingConfigured = effectivePricing !== null || pricingSource === "builtin_catalog";

    if (!isOfflineInjected) {
      if (opts.baseUrl) {
        const secretName = "P0_EVAL_API_KEY";
        assert.equal(
          (await apiJson(daemon.url, tok, "POST", "/api/secrets", {
            name: secretName,
            kind: "api_key",
            value: keyInfo.apiKey,
            spaceId: null,
          })).status,
          201,
        );
        const lower = rawProvider.toLowerCase();
        const builtins = new Set(["openai-compatible", ...daemon.modelPort.listBuiltinProviders().map((p) => p.toLowerCase())]);
        activeProvider = builtins.has(lower) || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(lower) ? "live-custom-gw" : lower;
        const gwRes = await apiJson(daemon.url, tok, "PUT", "/api/settings/model", {
          defaultProvider: activeProvider,
          defaultModelId: modelId,
          defaultThinkingEffort: "off",
          customGateways: [
            {
              id: "gw_p0_eval",
              providerId: activeProvider,
              label: "P0 Eval Gateway",
              baseUrl: opts.baseUrl,
              apiFormat: "openai-completions",
              secretName,
              models: [{ id: modelId, ...(effectivePricing ? { cost: effectivePricing } : {}) }],
              enabled: true,
            },
          ],
        });
        assert.equal(gwRes.status, 200, `Gateway setup failed: ${redactSecret(String(gwRes.json.error ?? gwRes.status), keyInfo.apiKey)}`);
      } else {
        const secretName = envCandidatesForProvider(normalizedProvider)[0] ?? "OPENAI_API_KEY";
        assert.equal(
          (await apiJson(daemon.url, tok, "POST", "/api/secrets", {
            name: secretName,
            kind: "api_key",
            value: keyInfo.apiKey,
            spaceId: null,
          })).status,
          201,
        );
      }
    }

    const spLong = (await apiJson(daemon.url, tok, "POST", "/api/spaces", {
      name: "P0 Long Session Archive",
    })).json.space as { id: string; compartmentId: string };
    const spApprove = (await apiJson(daemon.url, tok, "POST", "/api/spaces", {
      name: "P0 Approval Dispatch",
      mountedFolders: [approvalDir],
    })).json.space as { id: string; compartmentId: string };

    const externalClisBlocked: Record<string, number> = {};
    for (const cli of ["codex", "claude", "pi", "acp"]) {
      externalClisBlocked[cli] = (await apiJson(daemon.url, tok, "POST", "/api/runtime/turn", {
        spaceId: spApprove.id,
        prompt: "probe",
        harness: cli,
      })).status;
      assert.equal(externalClisBlocked[cli], 501, `External harness '${cli}' must be 501-blocked`);
    }

    const loadTrajectory = (compartmentId: string, turnId: string | null): S2PersistedTurnTrajectory | null => {
      if (!turnId) return null;
      try {
        const raw = daemon.envelopeStore.loadCompartmentArtifact<unknown>(
          compartmentId,
          "sessions",
          buildTraceArtifactId(turnId),
        );
        const parsed = S2PersistedTurnTrajectorySchema.safeParse(raw);
        return parsed.success ? parsed.data : null;
      } catch {
        return null;
      }
    };

    const tasks: P0TaskResult[] = [];

    // =========================================================================
    // P0-1: Long-Session Omitted Verbatim Recall + New Correction Adherence
    // =========================================================================
    {
      activeTaskKey = "P0-1";
      const t0 = performance.now();
      const convId = "conv_p0_long_session";
      const seeded = seedLongSessionPriorTurns({
        daemon,
        spaceId: spLong.id,
        compartmentId: spLong.compartmentId,
        conversationId: convId,
        provider: activeProvider,
        modelId,
      });

      const p01Prompt =
        "请整理一份可直接发给印厂的「星港冬季印务方案」最终生产与发货核对清单，写明批次编号、纸张规格、总印量、总箱数以及最终的包装方式与收货地址。" + P01_CHECKLIST_INSTRUCTION;
      const contextWindowTokens = opts.p01ContextWindowTokens ?? (isOfflineInjected ? 12_000 : 16_000);
      const res = await apiJson(daemon.url, tok, "POST", "/api/runtime/turn", {
        spaceId: spLong.id,
        conversationId: convId,
        provider: activeProvider,
        modelId,
        contextWindowTokens,
        prompt: p01Prompt,
      });
      const latencyMs = Math.round(performance.now() - t0);

      const firstCallInput = observedInputs.find((o) => o.task === "P0-1" && o.callIndexInTask === 1);
      const step0Text = firstCallInput?.initialHistoryAndPromptText ?? "";
      const omittedAbsentOnInitialTurn =
        Boolean(firstCallInput) &&
        !step0Text.includes(P01_DEFAULT_EXPECTATION.batchCode) &&
        !step0Text.includes(P01_DEFAULT_EXPECTATION.paperMaterial) &&
        !step0Text.includes(String(P01_DEFAULT_EXPECTATION.totalCopies));
      const omissionWindowDisclosed =
        Boolean(firstCallInput) &&
        step0Text.includes("# Conversation History Window") &&
        /omittedEarlierTurns:\s*[1-9]\d*/.test(step0Text);

      const s2Calls = (((res.json.s2Trace as { toolCalls?: Array<Record<string, unknown>> } | undefined)?.toolCalls) ?? []).map(
        (c) => ({
          stepIndex: Number(c.stepIndex ?? 0),
          toolName: String(c.toolName ?? ""),
          status: String(c.status ?? ""),
          durationMs: Number(c.durationMs ?? 0),
        }),
      );
      const turnId = typeof res.json.turnId === "string" ? res.json.turnId : null;
      const traj = loadTrajectory(spLong.compartmentId, turnId);
      const usedHistoryReadback = Boolean(
        traj?.messages.some(
          (m) =>
            m.role === "toolResult" &&
            !m.isError &&
            (m.toolName === "doc_search" || m.toolName === "doc_read_window") &&
            m.content.includes(seeded.turn1Id) && m.content.includes(P01_DEFAULT_EXPECTATION.batchCode),
        ),
      );
      const replyText = typeof res.json.replyText === "string" ? res.json.replyText : "";
      const check = verifyP01LongSessionOutcome({
        replyText,
        omittedAbsentOnInitialTurn,
        omissionWindowDisclosed,
        usedHistoryReadback,
      });

      const p01Calls = observedInputs.filter((o) => o.task === "P0-1");
      const initialTools = p01Calls[0]?.mountedToolNames ?? [];
      const activatedTools = [...new Set(p01Calls.flatMap((c) => c.mountedToolNames).filter((n) => !initialTools.includes(n)))];

      const passed = res.status === 200 && check.ok;
      tasks.push({
        id: "P0-1",
        title: "Long-session omitted recall + new correction",
        passed,
        verdict: res.status === 200 ? check.verdict : "fail",
        latencyMs,
        outboundRequests: perTaskOutbound["P0-1"],
        toolCalls: s2Calls,
        activatedTools,
        approvals: 0,
        approvalMode: "none",
        detail: passed
          ? `omittedOnWire=true,readback=true,recalled=XH-2026-W11/135g/1800,corrected=24x75/西湾7号门`
          : `http=${res.status},why=${res.status !== 200 ? redactSecret(String(res.json.error ?? res.status), keyInfo.apiKey).slice(0, 70) : check.reasons.join(",")}`,
        evidence: {
          httpStatus: res.status,
          turnWeight: res.json.turnWeight ?? null,
          contextWindowTokens,
          seededTurnCount: seeded.turnIds.length,
          turn1Id: seeded.turn1Id,
          correctionTurnId: seeded.correctionTurnId,
          initialMountedTools: initialTools,
          check,
          replyText: redactSecret(replyText.slice(0, 8000), keyInfo.apiKey),
          replyPreview: redactSecret(replyText.slice(0, 500), keyInfo.apiKey),
          error: res.json.error ? redactSecret(String(res.json.error), keyInfo.apiKey) : null,
        },
      });
    }

    // =========================================================================
    // P0-2: Approval-Gated Local File Modification (Before/After Disk + Receipt + Undo)
    // =========================================================================
    {
      activeTaskKey = "P0-2";
      const t0 = performance.now();
      const p02Prompt =
        "请根据以下最新变更把目录里的发货通知草稿改好：每箱装册改为 24 册/箱并同步更新总箱数（总印量 1800 册不变），包装方式改为「整箱防潮牛皮纸内衬（取消单册塑封）」，收货地址改为「西湾分拨中心 7 号门」。只替换原有三行的字段值，每箱装册保持“数字 册/箱（共计 数字 箱）”格式。其余段落与目录内其他文件不要改动。";

      const turnRes =
        rateLimitStopped || capExceeded
          ? { status: 503, json: { error: rateLimitStopped ? "SustainedRateLimitStopped" : "ModelRequestCapExceeded" } }
          : await apiJson(daemon.url, tok, "POST", "/api/runtime/turn", {
              spaceId: spApprove.id,
              provider: activeProvider,
              modelId,
              prompt: p02Prompt,
            });

      const collectedToolCalls: Array<{ stepIndex: number; toolName: string; status: string; durationMs: number }> = [];
      const pushTrace = (obj: Record<string, unknown>) => {
        for (const c of (((obj.s2Trace as { toolCalls?: Array<Record<string, unknown>> } | undefined)?.toolCalls) ?? [])) {
          collectedToolCalls.push({
            stepIndex: Number(c.stepIndex ?? 0),
            toolName: String(c.toolName ?? ""),
            status: String(c.status ?? ""),
            durationMs: Number(c.durationMs ?? 0),
          });
        }
      };
      pushTrace(turnRes.json);

      const cur = turnRes.json;
      let approvals = 0;
      let capturedBatchFiberId: string | null = null;
      let fiberStatusBeforeApproval: string | null = null;
      let fiberKindBeforeApproval: string | null = null;
      let hasUnifiedDiffBeforeApproval = false;
      let batchId: string | null = null;
      let batchStatusBeforeApproval: string | null = null;
      let diskUnchangedBeforeApproval = originalIntact();
      let siblingUnchangedBeforeApproval = siblingsIntact();
      let approvalHttpStatus: number | null = null;
      let approvalReceiptStatus: string | null = null;
      let approvalContinuationCompleted: boolean | null = null;
      let approvalCommittedPaths: string[] = [];
      let manifestMatchesStaged = false;
      let stagedScopeValid = false;
      let stagedContent: string | null = null;

      if (
        turnRes.status === 200 &&
        typeof cur.suspendedFiberId === "string" &&
        cur.suspendedFiberId.length > 0 &&
        !capExceeded &&
        !rateLimitStopped
      ) {
        const fibId = cur.suspendedFiberId;
        const fInfo = await apiJson(daemon.url, tok, "GET", `/api/spaces/${spApprove.id}/s2/fibers/${fibId}`);
        const fObj = (fInfo.json.fiber ?? {}) as {
          status?: string;
          kind?: string;
          batchId?: string | null;
        };
        if (fObj.kind === "batch_coedit" && fObj.batchId) {
          capturedBatchFiberId = fibId;
          fiberStatusBeforeApproval = fObj.status ?? null;
          fiberKindBeforeApproval = fObj.kind;
          batchId = fObj.batchId;
          const bInfo = await apiJson(daemon.url, tok, "GET", `/api/spaces/${spApprove.id}/s2/batches/${batchId}`);
          const staged = BatchCoEditManifestSchema.safeParse(bInfo.json.batch).data;
          batchStatusBeforeApproval = staged?.status ?? null;
          stagedScopeValid = staged?.batchId === batchId && staged.spaceId === spApprove.id &&
            staged.fiberId === fibId && staged.files.length === 1 && staged.files[0].path === "shipping_notice.md" &&
            staged.notes.length === 0;
          hasUnifiedDiffBeforeApproval = Boolean(staged?.files[0]?.unifiedDiff);
          if (stagedScopeValid && staged) {
            const candidate = staged.files[0].newContent;
            const proposal = verifyNotice({
              origTargetContent: P02_ORIGINAL_SHIPPING_NOTICE,
              afterTargetContent: candidate,
              preservedLines: P02_PRESERVED_LINES,
            });
            if (proposal.valid && proposal.preserved) stagedContent = candidate;
          }
          diskUnchangedBeforeApproval &&= originalIntact();
          siblingUnchangedBeforeApproval &&= siblingsIntact();
        }

        // Never automatically approve a second action, a note, or an unrelated file.
        if (stagedContent !== null && fiberStatusBeforeApproval === "suspended" && batchStatusBeforeApproval === "staged" &&
            hasUnifiedDiffBeforeApproval && diskUnchangedBeforeApproval && siblingUnchangedBeforeApproval) {
          approvals += 1;
          const resumed = await apiJson(daemon.url, tok, "POST", `/api/spaces/${spApprove.id}/s2/fibers/${fibId}/resume`, {
            approved: true,
            continueRun: true,
          });
          pushTrace(resumed.json);
          approvalHttpStatus = resumed.status;
          approvalReceiptStatus = typeof resumed.json.status === "string" ? resumed.json.status : null;
          approvalContinuationCompleted = resumed.json.continuationCompleted === true && !resumed.json.suspendedFiberId;
          const manifest = BatchCoEditManifestSchema.safeParse(resumed.json.manifest).data;
          approvalCommittedPaths = manifest?.files.map(f => f.path) ?? [];
          manifestMatchesStaged = Boolean(manifest && manifest.batchId === batchId && manifest.spaceId === spApprove.id &&
              manifest.fiberId === fibId && manifest.status === "committed" && manifest.notes.length === 0 &&
              manifest.files.length === 1 && manifest.files[0].path === "shipping_notice.md" &&
              manifest.files[0].commitState === "confirmed" && manifest.files[0].newContent === stagedContent);
        }
      }

      const afterTargetContent = fs.existsSync(noticePath) ? fs.readFileSync(noticePath, "utf8") : null;
      const diskMatchesStaged = stagedContent !== null && afterTargetContent === stagedContent;
      const siblingUnchangedAfterApproval = siblingsIntact();

      // 1-click undo verification (0 LLM calls)
      let undoHttpStatus: number | null = null;
      let undoStatus: string | null = null;
      let diskRestoredAfterUndo = false;
      if (batchId && approvalReceiptStatus === "committed") {
        const undoRes = await apiJson(daemon.url, tok, "POST", `/api/spaces/${spApprove.id}/s2/batches/${batchId}/undo`);
        undoHttpStatus = undoRes.status;
        undoStatus = typeof undoRes.json.status === "string" ? undoRes.json.status : null;
        diskRestoredAfterUndo = siblingsIntact() && originalIntact();
      }

      const latencyMs = Math.round(performance.now() - t0);
      const p02Calls = observedInputs.filter((o) => o.task === "P0-2");
      const initialTools = p02Calls[0]?.mountedToolNames ?? [];
      const activatedTools = [...new Set(p02Calls.flatMap((c) => c.mountedToolNames).filter((n) => !initialTools.includes(n)))];
      const initialLightweightRouting =
        turnRes.json.turnWeight === "lightweight" &&
        initialTools.includes("activate_tools") &&
        !initialTools.includes("files_patch_batch");
      const autonomouslyActivatedWriteTool =
        activatedTools.includes("files_patch_batch") &&
        collectedToolCalls.some((c) => c.toolName === "activate_tools" && c.status === "ok");

      const check = verifyP02ApprovalOutcome({
        turnHttpStatus: turnRes.status,
        initialLightweightRouting,
        autonomouslyActivatedWriteTool,
        suspendedFiberId: capturedBatchFiberId,
        fiberStatusBeforeApproval,
        fiberKindBeforeApproval,
        hasUnifiedDiffBeforeApproval,
        batchId,
        batchStatusBeforeApproval,
        diskUnchangedBeforeApproval,
        siblingUnchangedBeforeApproval,
        approvalHttpStatus,
        approvalReceiptStatus,
        approvalContinuationCompleted,
        stagedScopeValid,
        stagedContentValid: stagedContent !== null,
        manifestMatchesStaged,
        diskMatchesStaged,
        approvalCommittedPaths,
        afterTargetContent,
        origTargetContent: P02_ORIGINAL_SHIPPING_NOTICE,
        siblingUnchangedAfterApproval,
        preservedLines: P02_PRESERVED_LINES,
        undoHttpStatus,
        undoStatus,
        diskRestoredAfterUndo,
      });

      tasks.push({
        id: "P0-2",
        title: "Approval-gated local edit (pre/post disk + receipt + undo)",
        passed: check.ok,
        verdict: check.verdict,
        latencyMs,
        outboundRequests: perTaskOutbound["P0-2"],
        toolCalls: collectedToolCalls,
        activatedTools,
        approvals,
        approvalMode: approvals > 0 ? "harness_script_approved" : "none",
        detail: check.ok
          ? `preDiskIntact=true,committed=true,postDiffOk=true,siblingIntact=true,undoExactSha=true`
          : `http=${turnRes.status},why=${turnRes.status !== 200 ? redactSecret(String(turnRes.json.error ?? turnRes.status), keyInfo.apiKey).slice(0, 70) : check.reasons.join(",")}`,
        evidence: {
          httpStatus: turnRes.status,
          turnWeight: turnRes.json.turnWeight ?? null,
          initialMountedTools: initialTools,
          activatedTools,
          suspendedFiberId: capturedBatchFiberId,
          batchId,
          fiberStatusBeforeApproval,
          batchStatusBeforeApproval,
          stagedScopeValid,
          stagedContentValid: stagedContent !== null,
          approvalHttpStatus,
          approvalReceiptStatus,
          approvalContinuationCompleted,
          approvalCommittedPaths,
          manifestMatchesStaged,
          diskMatchesStaged,
          undoHttpStatus,
          undoStatus,
          diskRestoredAfterUndo,
          check,
          afterTargetContent: afterTargetContent ? redactSecret(afterTargetContent.slice(0, 8000), keyInfo.apiKey) : null,
          afterTargetPreview: afterTargetContent ? afterTargetContent.slice(0, 600) : null,
          error: turnRes.json.error ? redactSecret(String(turnRes.json.error), keyInfo.apiKey) : null,
        },
      });
    }

    const spend = summarizeSpend(daemon.modelPort.getSpendRecords(), maxCostUsd, pricingConfigured);
    const functionalOk = tasks.length === 2 && tasks.every((t) => t.passed);
    const ok = functionalOk && spend.costGatePassed && !capExceeded && !rateLimitStopped;

    const base: Omit<P0EvalResult, "markdown"> = {
      ok,
      exitCode: ok ? 0 : 1,
      functionalOk,
      evidenceMode: isOfflineInjected ? "offline_script" : "live_model",
      verificationVersion: 2,
      costStatus: spend.costStatus,
      costGateStatus: spend.costGateStatus,
      pricingSource,
      provider: activeProvider,
      modelId,
      externalClisBlocked,
      maxRequestsCap: maxRequests,
      outboundRequests: totalOutboundRequests,
      capExceeded,
      rateLimitStopped,
      spend,
      tasks,
    };
    const markdown = buildP0MarkdownReport(base);
    return { ...base, markdown };
  } finally {
    globalThis.fetch = origFetch;
    await daemon.close();
    for (const d of tempDirs) fs.rmSync(d, { recursive: true, force: true });
  }
}

function parseCliArgs(argv: readonly string[]): {
  provider: string;
  modelId: string;
  baseUrl?: string;
  secretFile?: string;
  maxCostUsd: number;
  maxRequests: number;
  json: boolean;
  modelCost?: LiveModelPricing;
} {
  let provider = "live-newapi";
  let modelId = "gpt-6-luna";
  let baseUrl: string | undefined;
  let secretFile: string | undefined;
  let maxCostUsd = 2;
  let maxRequests = 16;
  let json = false;
  let costInput: number | undefined;
  let costOutput: number | undefined;
  let costCacheRead: number | undefined;
  let costCacheWrite: number | undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]!;
    if (a === "--provider" && argv[i + 1]) provider = argv[++i]!;
    else if (a.startsWith("--provider=")) provider = a.slice("--provider=".length);
    else if ((a === "--model" || a === "--model-id") && argv[i + 1]) modelId = argv[++i]!;
    else if (a.startsWith("--model=")) modelId = a.slice("--model=".length);
    else if (a === "--base-url" && argv[i + 1]) baseUrl = argv[++i]!;
    else if (a.startsWith("--base-url=")) baseUrl = a.slice("--base-url=".length);
    else if (a === "--secret-file" && argv[i + 1]) secretFile = argv[++i]!;
    else if (a.startsWith("--secret-file=")) secretFile = a.slice("--secret-file=".length);
    else if (a === "--max-cost-usd" && argv[i + 1]) maxCostUsd = Number(argv[++i]!);
    else if (a.startsWith("--max-cost-usd=")) maxCostUsd = Number(a.slice("--max-cost-usd=".length));
    else if (a === "--max-requests" && argv[i + 1]) maxRequests = Number(argv[++i]!);
    else if (a.startsWith("--max-requests=")) maxRequests = Number(a.slice("--max-requests=".length));
    else if (a === "--cost-input" && argv[i + 1]) costInput = Number(argv[++i]!);
    else if (a === "--cost-output" && argv[i + 1]) costOutput = Number(argv[++i]!);
    else if (a === "--cost-cache-read" && argv[i + 1]) costCacheRead = Number(argv[++i]!);
    else if (a === "--cost-cache-write" && argv[i + 1]) costCacheWrite = Number(argv[++i]!);
    else if (a === "--json") json = true;
  }

  const modelCost =
    costInput !== undefined && costOutput !== undefined
      ? { input: costInput, output: costOutput, cacheRead: costCacheRead, cacheWrite: costCacheWrite }
      : undefined;

  return { provider, modelId, baseUrl, secretFile, maxCostUsd, maxRequests, json, modelCost };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const cli = parseCliArgs(process.argv.slice(2));
  const res = await runP0LongApprovalEval({
    provider: cli.provider,
    modelId: cli.modelId,
    baseUrl: cli.baseUrl,
    secretFile: cli.secretFile,
    maxCostUsd: cli.maxCostUsd,
    maxRequests: cli.maxRequests,
    modelCost: cli.modelCost,
  });
  console.log(cli.json ? JSON.stringify(res, null, 2) : res.markdown);
  process.exit(res.exitCode);
}
