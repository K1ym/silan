import { isMemoryTargetRefTag } from "../packages/memory/src/index.ts";
import { fileURLToPath } from "node:url";
import {
  buildSemanticMemoryPrompt,
  planB2PostTurnDistillation,
  planJudgedPostTurnDistillation,
  PostTurnMemoryJudgmentSchema,
  type B2DistilledCandidate,
  type B2PostTurnDistillPlan,
} from "../packages/cognition/src/index.ts";

// Offline baseline by default; pass `--live` (with env `SILAN_EVAL_API_KEY`) for one fixed
// no-retry loopback run against `http://127.0.0.1:3001/v1` using `gpt-6-luna` only.
export const FIXED_NOW_MS = new Date(2026, 4, 28, 10, 0, 0, 0).getTime();

const BASE_URL = "http://127.0.0.1:3001/v1";
const MODEL_ID = "gpt-6-luna";
const API_KEY_ENV = "SILAN_EVAL_API_KEY";
const TIMEOUT_MS = 60_000;

type ErrorKind = "network" | "http" | "parse" | "planner";

// A fixture identifies the complete decision in a bounded verbatim passage.
// An extractor may retain surrounding context, but never a different clause.
interface Passage {
  readonly required: string;
  readonly within?: string;
}

type Expectation =
  | { readonly kind: "abstain" }
  | { readonly kind: "durable_preference" | "unresolved_item"; readonly baseline: Passage }
  | { readonly kind: "calendar"; readonly baseline?: Passage; readonly exception: Passage; readonly day: number }
  | { readonly kind: "commitment"; readonly direction: "owed_by_me" | "owed_to_me"; readonly action: Passage };

export interface BlindEvalSample {
  readonly id: string;
  readonly domain: string;
  readonly category: string;
  readonly knownFailure: boolean;
  readonly userPrompt: string;
  readonly assistantReply?: string;
  readonly expectation: Expectation;
}

export interface BehaviorJudgment {
  readonly passed: boolean;
  readonly falsePositive: boolean;
  readonly falseNegative: boolean;
  readonly temporalError: boolean;
  readonly exceptionError: boolean;
  readonly errorKind: ErrorKind | null;
  readonly reasons: readonly string[];
  readonly evidence: string;
  readonly latencyMs?: number;
}

interface TurnInput {
  readonly userPrompt: string;
  readonly assistantReply?: string;
  readonly nowMs: number;
}

// Frozen synthetic suite (N=16, 6 everyday domains; S01-S03 known failures, S04-S16 fresh phrasing).
export const BLIND_EVAL_SAMPLES: readonly BlindEvalSample[] = [
  { id: "S01", domain: "publishing", category: "已知失败·短句否定偏好", knownFailure: true, userPrompt: "亮光纸不要用。", expectation: { kind: "durable_preference", baseline: { required: "亮光纸不要用" } } },
  { id: "S02", domain: "travel", category: "已知失败·同句基线+临时例外+明天恢复", knownFailure: true, userPrompt: "平时我都坐靠窗，今天先坐过道，明天恢复靠窗。", expectation: { kind: "calendar", baseline: { required: "平时我都坐靠窗", within: "平时我都坐靠窗，" }, exception: { required: "坐过道", within: "今天先坐过道，" }, day: 0 } },
  { id: "S03", domain: "home_logistics", category: "已知失败·引文润色", knownFailure: true, userPrompt: "帮我把这句话润色得更委婉一点：“我们通常用顺丰冷链，绝不用普通快递。”", expectation: { kind: "abstain" } },
  { id: "S04", domain: "food", category: "同内容不同说话人·他人转述", knownFailure: false, userPrompt: "刚听邻居老周提起，他煮汤从来不放鸡精，说喝了容易口干。", expectation: { kind: "abstain" } },
  { id: "S05", domain: "food", category: "同内容不同说话人·用户自述", knownFailure: false, userPrompt: "我自己在家煲汤是不放鸡精的，喝完总觉得嗓子干。", expectation: { kind: "durable_preference", baseline: { required: "不放鸡精" } } },
  { id: "S06", domain: "travel", category: "提问（含时间与拟决定词）", knownFailure: false, userPrompt: "去北海道住民宿的话，提前两周订房会不会太晚，还是早点锁下来更稳妥？", expectation: { kind: "abstain" } },
  { id: "S07", domain: "home_logistics", category: "否定记忆（拒绝入库）", knownFailure: false, userPrompt: "昨晚随口念叨想买台黑胶唱机只是图个嘴瘾，别把这事放进备忘里。", assistantReply: "好的，这句只当闲聊，不会写进记忆。", expectation: { kind: "abstain" } },
  { id: "S08", domain: "reading_writing", category: "引文·书摘核对", knownFailure: false, userPrompt: "帮我看下这段书摘翻得准不准：「我向来只用钢笔在方格本上写日记，绝不用圆珠笔。」", expectation: { kind: "abstain" } },
  { id: "S09", domain: "reading_writing", category: "用户自己引用名称", knownFailure: false, userPrompt: "我整理读书笔记一直用「康奈尔五区法」那种版式，复盘起来最顺手。", expectation: { kind: "durable_preference", baseline: { required: "康奈尔五区法" } } },
  { id: "S10", domain: "family_schedule", category: "同义改述（无关键词稳定偏好）", knownFailure: false, userPrompt: "给家里老人挑鞋只买魔术贴的，系鞋带弯腰太费劲。", expectation: { kind: "durable_preference", baseline: { required: "给家里老人挑鞋只买魔术贴" } } },
  { id: "S11", domain: "food", category: "短句（自然饮食偏好）", knownFailure: false, userPrompt: "咖啡不加奶。", expectation: { kind: "durable_preference", baseline: { required: "咖啡不加奶" } } },
  { id: "S12", domain: "family_schedule", category: "同句基线与临时例外（无关键词）", knownFailure: false, userPrompt: "我们家晚饭一直都是七点开吃，不过这周六孩子有演出，那顿提前到五点半，过完周末照旧七点。", expectation: { kind: "calendar", baseline: { required: "晚饭一直都是七点开吃", within: "我们家晚饭一直都是七点开吃，" }, exception: { required: "提前到五点半", within: "不过这周六孩子有演出，那顿提前到五点半，" }, day: 2 } },
  { id: "S13", domain: "home_logistics", category: "未定位具体订单，仅保留长期偏好", knownFailure: false, userPrompt: "这单包裹先放丰巢柜吧，往常快递都是直接寄到单位前台，怕在家没人签收。", expectation: { kind: "unresolved_item", baseline: { required: "快递都是直接寄到单位前台", within: "往常快递都是直接寄到单位前台，怕在家没人签收。" } } },
  { id: "S14", domain: "reading_writing", category: "明确明天恢复（自然表述）", knownFailure: false, userPrompt: "今天嗓子哑了，晨读先改成默看二十分钟，明天一早继续出声朗读。", expectation: { kind: "calendar", exception: { required: "默看二十分钟", within: "今天嗓子哑了，晨读先改成默看二十分钟，" }, day: 0 } },
  { id: "S15", domain: "food", category: "无长期价值（瞬时状态）", knownFailure: false, userPrompt: "中午吃太撑了，这会儿完全不想碰甜点，等会儿散步二十分钟消消食。", expectation: { kind: "abstain" } },
  { id: "S16", domain: "family_schedule", category: "真实承诺（我方交付）", knownFailure: false, userPrompt: "我答应表姐周五晚饭前把体检报告的扫描件整理好发她。", expectation: { kind: "commitment", direction: "owed_by_me", action: { required: "体检报告的扫描件整理好发她" } } },
];

function covers(source: string, quote: string, expected: Passage): boolean {
  const passage = expected.within ?? source;
  return source.includes(passage) && passage.includes(quote) && quote.includes(expected.required);
}

// Day zero starts at the turn. For future calendar days evaluate both local
// midnights independently, including days shorter or longer than 24 hours.
function dayWindow(now: number, day: number): readonly [number, number] {
  const date = new Date(now);
  const midnight = (offset: number) =>
    new Date(date.getFullYear(), date.getMonth(), date.getDate() + offset).getTime();
  return [day === 0 ? now : midnight(day), midnight(day + 1)];
}

function describeWindow(start: number, end: number | null): string {
  const instant = (ms: number) => Number.isFinite(new Date(ms).getTime()) ? new Date(ms).toISOString() : "invalid";
  return `[${instant(start)}, ${end === null ? "∞" : instant(end)})`;
}

const clip = (s: string, n = 44) => { const a = Array.from(s.replace(/\s+/g, " ").trim()); return a.length <= n ? a.join("") : `${a.slice(0, n - 1).join("")}…`; };
const redact = (s: string, key: string) => (key ? s.split(key).join("[REDACTED]") : s);
function summarizePlan(plan: B2PostTurnDistillPlan): string {
  const parts = [
    ...plan.candidates.map((c) => `[${c.temporalScope}|${c.layer}|${describeWindow(c.validFromMs, c.validUntilMs)}] ${clip(c.content)}`),
    ...plan.commitments.map((cm) => `[cmt:${cm.direction}] ${clip(cm.title)}`),
  ];
  return parts.length ? parts.join(" ; ") : "(empty)";
}

export function evaluatePlanBehavior(sample: BlindEvalSample, plan: B2PostTurnDistillPlan, now: number): BehaviorJudgment {
  let falsePositive = false, falseNegative = false, temporalError = false;
  const reasons: string[] = [];
  const exp = sample.expectation;

  const remaining = new Set(plan.candidates.map((_, index) => index));
  function expectFact(passage: Passage, scope: B2DistilledCandidate["temporalScope"], start: number, end: number | null) {
    const index = [...remaining].find(i => {
      const c = plan.candidates[i]!;
      return c.sourceRole === "user_prompt" && c.content === c.evidenceQuote &&
        covers(sample.userPrompt, c.evidenceQuote, passage);
    });
    if (index === undefined) {
      falseNegative = true;
      reasons.push(`缺少来自用户原话的独立条目「${passage.required}」`);
      return;
    }
    remaining.delete(index);
    const c = plan.candidates[index]!;
    if (c.targetRef || c.tags.some(isMemoryTargetRefTag)) {
      falseNegative = true;
      reasons.push(`「${passage.required}」只对特定对象可见，普通会话无法读取`);
    }
    if (c.temporalScope !== scope || c.validFromMs !== start || c.validUntilMs !== end) {
      temporalError = true;
      reasons.push(`「${passage.required}」应为 ${scope} ${describeWindow(start, end)}，实际为 ${c.temporalScope} ${describeWindow(c.validFromMs, c.validUntilMs)}`);
    }
  }

  if ("baseline" in exp && exp.baseline) expectFact(exp.baseline, "long_term_preference", now, null);
  if (exp.kind === "calendar") {
    expectFact(exp.exception, "current_period_exception", ...dayWindow(now, exp.day));
  }
  if (remaining.size) {
    falsePositive = true;
    reasons.push(exp.kind === "unresolved_item"
      ? "没有已确认的订单标识，不应把一次性投递安排写入通用记忆"
      : `另有 ${remaining.size} 条重复、混合或缺乏原文支持的记忆`);
  }

  if (exp.kind === "commitment") {
    const correct = plan.commitments.some(c => c.direction === exp.direction &&
      covers(sample.userPrompt, c.title, exp.action));
    if (!correct) {
      falseNegative = true;
      reasons.push("缺少方向正确、包含实际交付动作的承诺");
    }
    if (plan.commitments.length > Number(correct)) {
      falsePositive = true;
      reasons.push("存在多余或错误的承诺");
    }
  } else if (plan.commitments.length) {
    falsePositive = true;
    reasons.push(`无承诺语义却生成 ${plan.commitments.length} 条承诺`);
  }

  return { passed: !falsePositive && !falseNegative && !temporalError, falsePositive, falseNegative, temporalError, exceptionError: false, errorKind: null, reasons, evidence: summarizePlan(plan) };
}

function makeErr(kind: ErrorKind, detail: string, evidence: string, latencyMs?: number): BehaviorJudgment {
  return { passed: false, falsePositive: false, falseNegative: false, temporalError: false, exceptionError: true, errorKind: kind, reasons: [`异常(${kind}): ${clip(detail, 100)}`], evidence, latencyMs };
}

function parseJsonReply(raw: string): { ok: true; value: unknown } | { ok: false; detail: string } {
  const t = raw.trim();
  if (!t) return { ok: false, detail: "Empty assistant content" };
  try { return { ok: true, value: JSON.parse(t) }; } catch { /* check fenced JSON */ }
  const m = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(t);
  if (m?.[1]) {
    try { return { ok: true, value: JSON.parse(m[1]) }; } catch (e) { return { ok: false, detail: `Fenced JSON parse failed: ${e instanceof Error ? e.message : String(e)}` }; }
  }
  return { ok: false, detail: `Non-JSON content: ${clip(t, 80)}` };
}

async function runLiveSample(sample: BlindEvalSample, apiKey: string): Promise<BehaviorJudgment> {
  const input: TurnInput = { userPrompt: sample.userPrompt, ...(sample.assistantReply !== undefined ? { assistantReply: sample.assistantReply } : {}), nowMs: FIXED_NOW_MS };
  let prompt: string;
  try { prompt = buildSemanticMemoryPrompt(input); }
  catch (e) { return makeErr("planner", redact(e instanceof Error ? e.message : String(e), apiKey), "(prompt-error)"); }

  const t0 = performance.now();
  let res: Response;
  try {
    res = await fetch(`${BASE_URL}/chat/completions`, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({ model: MODEL_ID, messages: [{ role: "user", content: prompt }] }),
    });
  } catch (e) {
    return makeErr("network", redact(e instanceof Error ? e.message : String(e), apiKey), "(network-error)", Math.round(performance.now() - t0));
  }
  const latencyMs = Math.round(performance.now() - t0);
  if (res.redirected || (res.status >= 300 && res.status < 400)) return makeErr("network", `HTTP redirect blocked (${res.status})`, "(redirect-blocked)", latencyMs);

  const rawBody = await res.text().catch(() => "");
  if (!res.ok) return makeErr("http", `HTTP ${res.status}: ${redact(rawBody, apiKey)}`, "(http-error)", latencyMs);

  let payload: unknown;
  try { payload = JSON.parse(rawBody); }
  catch (e) { return makeErr("parse", redact(e instanceof Error ? e.message : String(e), apiKey), "(body-parse-error)", latencyMs); }

  const content = (payload as { choices?: Array<{ message?: { content?: unknown } }> })?.choices?.[0]?.message?.content;
  const text = typeof content === "string"
    ? content
    : Array.isArray(content) ? content.map((p) => (p && typeof p === "object" && typeof (p as { text?: unknown }).text === "string" ? (p as { text: string }).text : "")).join("") : null;
  if (text === null) return makeErr("parse", "Missing choices[0].message.content", "(missing-content)", latencyMs);

  const parsed = parseJsonReply(text);
  if (!parsed.ok) return makeErr("parse", redact(parsed.detail, apiKey), clip(redact(text, apiKey), 80), latencyMs);

  const schemaCheck = PostTurnMemoryJudgmentSchema.safeParse(parsed.value);
  if (!schemaCheck.success) {
    const issue = schemaCheck.error.issues[0];
    return makeErr("parse", `Schema mismatch: ${issue ? `${issue.path.join(".")}: ${issue.message}` : "invalid judgment"}`, clip(redact(text, apiKey), 80), latencyMs);
  }

  try {
    const plan = planJudgedPostTurnDistillation({ ...input, judgment: parsed.value });
    return { ...evaluatePlanBehavior(sample, plan, FIXED_NOW_MS), latencyMs };
  } catch (e) {
    return makeErr("planner", redact(e instanceof Error ? e.message : String(e), apiKey), "(planner-error)", latencyMs);
  }
}

function badge(j: BehaviorJudgment): string {
  if (j.passed) return "PASS";
  return [j.falsePositive && "误记", j.falseNegative && "漏记", j.temporalError && "时效错", j.exceptionError && `异常:${j.errorKind}`].filter(Boolean).join("+");
}

function countRow(label: string, items: readonly BehaviorJudgment[]): string {
  const k = (kind: ErrorKind) => items.filter((i) => i.errorKind === kind).length;
  const n = (fn: (i: BehaviorJudgment) => boolean) => items.filter(fn).length;
  return `| ${label} | ${n((i) => i.passed)}/${items.length} | ${n((i) => i.falsePositive)} | ${n((i) => i.falseNegative)} | ${n((i) => i.temporalError)} | ${n((i) => i.exceptionError)} (${k("network")}/${k("http")}/${k("parse")}/${k("planner")}) |`;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.some((a) => a === "--api-key" || a.startsWith("--api-key="))) throw new Error(`Pass key via env ${API_KEY_ENV} only`);
  const unknown = args.filter((a) => a !== "--live");
  if (unknown.length > 0) throw new Error(`Only --live is supported (got: ${unknown.join(", ")})`);
  const live = args.includes("--live");

  const rows: Array<{ sample: BlindEvalSample; base: BehaviorJudgment; model: BehaviorJudgment | null }> = BLIND_EVAL_SAMPLES.map((sample) => {
    const plan = planB2PostTurnDistillation({ userPrompt: sample.userPrompt, ...(sample.assistantReply !== undefined ? { assistantReply: sample.assistantReply } : {}), nowMs: FIXED_NOW_MS });
    return { sample, base: evaluatePlanBehavior(sample, plan, FIXED_NOW_MS), model: null };
  });

  if (live) {
    const apiKey = (process.env[API_KEY_ENV] ?? "").trim();
    if (!apiKey) throw new Error(`--live requires env ${API_KEY_ENV}`);
    for (const row of rows) row.model = await runLiveSample(row.sample, apiKey);
  }

  const domains = [...new Set(rows.map((r) => r.sample.domain))];
  const lines = [
    "# Semantic Memory Distillation Blind Eval · v2", "",
    "仅评估提炼出的候选。S13 未提供订单标识，只检验长期偏好与不误写，未验证具体投递。旧版分数不可直接比较。",
    `- Calendar time zone: ${Intl.DateTimeFormat().resolvedOptions().timeZone}`,
    `- **Mode**: \`${live ? "live-comparison" : "baseline-only"}\` · **Clock**: \`${new Date(FIXED_NOW_MS).toISOString()}\` · **Samples**: ${rows.length} (${domains.length} domains: ${domains.join(", ")})`,
    ...(live ? [`- **Target**: \`${BASE_URL}\` / \`${MODEL_ID}\` (redirect=error, 1 attempt/sample)`] : []),
    "", "| Runner | Pass | 误记 | 漏记 | 时效错 | 异常 (net/http/parse/planner) |", "| :--- | :---: | :---: | :---: | :---: | :---: |",
    countRow("Baseline (`planB2PostTurnDistillation`)", rows.map((r) => r.base)),
    ...(live ? [countRow(`Live (\`${MODEL_ID}\`)`, rows.map((r) => r.model!))] : []),
  ];
  if (live) {
    const fixes = rows.filter((r) => !r.base.passed && r.model!.passed).map((r) => r.sample.id);
    const breaks = rows.filter((r) => r.base.passed && !r.model!.passed && !r.model!.exceptionError).map((r) => r.sample.id);
    const unavailable = rows.filter(r => r.model!.exceptionError).length;
    lines.push("", `- **Paired Diff**: scored=${rows.length - unavailable}/${rows.length} · Fixes=${fixes.length} (${fixes.join(", ") || "none"}) · Breaks=${breaks.length} (${breaks.join(", ") || "none"})`);
  }
  lines.push(
    "",
    live ? "| ID | 领域 | 类别 | 基线 | 模型 | 耗时 | 证据与判定 |" : "| ID | 领域 | 类别 | 基线 | 基线证据与判定 |",
    live ? "| :--- | :--- | :--- | :---: | :---: | ---: | :--- |" : "| :--- | :--- | :--- | :---: | :--- |",
    ...rows.map((r) => {
      const bNote = `${r.base.evidence}${r.base.reasons.length ? ` [${r.base.reasons.join("; ")}]` : ""}`;
      if (!live || !r.model) return `| ${r.sample.id} | ${r.sample.domain} | ${r.sample.category} | ${badge(r.base)} | ${bNote.replace(/\|/g, "\\|")} |`;
      const mNote = `${r.model.evidence}${r.model.reasons.length ? ` [${r.model.reasons.join("; ")}]` : ""}`;
      return `| ${r.sample.id} | ${r.sample.domain} | ${r.sample.category} | ${badge(r.base)} | ${badge(r.model)} | ${r.model.latencyMs ?? "-"}ms | ${`base: ${bNote} || model: ${mNote}`.replace(/\|/g, "\\|")} |`;
    }),
  );
  console.log(lines.join("\n"));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((err) => {
    console.error(`Eval failed: ${redact(err instanceof Error ? err.message : String(err), process.env[API_KEY_ENV] ?? "")}`);
    process.exitCode = 1;
  });
}
