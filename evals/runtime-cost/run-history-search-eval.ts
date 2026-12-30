import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import readline from "node:readline";
import type { Microkernel } from "../../packages/kernel/src/index.ts";
import { CompartmentEnvelopeStore } from "../../packages/ports/src/effects/envelope-store.ts";
import {
  decryptArtifactEnvelopeNode,
  runNodeHistorySearch,
  type EvalPersistedTrajectory,
  type EvalQueryResult,
  type EvalQuerySpec,
  type EvalRegexPathologyCase,
  type EvalRegexPathologyOutcome,
  type EvalSecretSpec,
  type EvalSovereignQueryResult,
  type EvalTraceFileEntry,
  type EvalTurn,
} from "./node-worker.ts";

const SCRIPT_DIR = path.dirname(new URL(import.meta.url).pathname);
const RUST_SRC = path.join(SCRIPT_DIR, "history-search.rs");
const NODE_WORKER = path.join(SCRIPT_DIR, "node-worker.ts");

const LITERAL_QUERIES: readonly EvalQuerySpec[] = [
  { name: "Q1_bilingual_multi", query: "哑光牛皮纸 替代方案 REF-730", mode: "literal", ignoreCase: true, limit: 20 },
  { name: "Q2_cjk_unspaced", query: "冬季刊封面纸张反光评估交期", mode: "literal", ignoreCase: true, limit: 20 },
  { name: "Q3_short_cjk", query: "打样", mode: "literal", ignoreCase: true, limit: 20 },
  { name: "Q4_zero_hit_scan", query: "量子超导低温测试规范", mode: "literal", ignoreCase: true, limit: 20 },
];

const REGEX_QUERIES: readonly EvalQuerySpec[] = [
  { name: "R1_code_alternation", query: "REF-[0-9]+|ORD-[0-9]+", mode: "regex", ignoreCase: true, limit: 20 },
  { name: "R2_bilingual_span", query: "(哑光|亮光).*?(打样|封面)", mode: "regex", ignoreCase: true, limit: 20 },
  {
    name: "R3_optional_affix",
    query: "(?:关键记录|例外说明)：.*?替代方案（?编号 REF-[0-9]+）?",
    mode: "regex",
    ignoreCase: true,
    limit: 20,
  },
  { name: "R4_casefold_linear", query: "(?:批次|编号) ref-[0-9]{2,3}", mode: "regex", ignoreCase: true, limit: 20 },
];

// 100% synthetic offline test credentials (never reads process.env or user files).
const SYNTHETIC_SECRETS: readonly EvalSecretSpec[] = [
  { name: "OPENAI_API_KEY", value: "sk-synth-eval-only-01a2b3c4d5e6f7g8h9i0j1k2" },
  { name: "ANTHROPIC_API_KEY", value: "sk-ant-synth-eval-0099-not-real-credential-x7y8z9" },
  { name: "GITHUB_PAT", value: "ghp_SynthEvalOnlyToken9876543210AbCdEfGh" },
  { name: "WEBHOOK_SIGNING_SECRET", value: "whsec_synth+eval/only=key+2026/test==" },
  { name: "SPACE_RELAY_BEARER", value: "synth-bearer!eval*(2026)'token" },
  { name: "OBJECT_STORE_DSN", value: "https://synth_user:synth_p@ss/w0rd?acl=private&env=eval" },
  { name: "CALDAV_APP_SECRET", value: "caldav-synth-secret with spaces & symbols #42" },
  { name: "IMAP_BRIDGE_PASS", value: "imap\"synth\\quote\nline_eval_secret" },
  { name: "NODE_PAIRING_HMAC", value: "hmackey_synth_eval_node_pairing_887766554433" },
  { name: "S3_ARCHIVE_SECRET", value: "s3synth/eval+secretKeyForOfflineBenchOnly99==" },
  { name: "TURN_RELAY_TICKET", value: "turn:synth-ticket-eval-only-55aa66bb77cc88dd" },
  { name: "VAULT_EXPORT_TOKEN", value: "vlt_synth_eval_token_ccddeeff001122334455" },
];

const SOVEREIGN_QUERIES: readonly EvalQuerySpec[] = [
  ...LITERAL_QUERIES,
  ...REGEX_QUERIES,
];

interface StatsSummary {
  readonly count: number;
  readonly median: number;
  readonly min: number;
  readonly max: number;
  readonly p25: number;
  readonly p75: number;
}

function summarize(values: readonly number[]): StatsSummary {
  const sorted = [...values].sort((a, b) => a - b);
  const pick = (q: number): number => {
    const pos = (sorted.length - 1) * q;
    const lo = Math.floor(pos);
    const hi = Math.ceil(pos);
    return lo === hi ? sorted[lo]! : sorted[lo]! * (1 - (pos - lo)) + sorted[hi]! * (pos - lo);
  };
  return {
    count: sorted.length,
    median: Number(pick(0.5).toFixed(3)),
    min: Number(sorted[0]!.toFixed(3)),
    max: Number(sorted[sorted.length - 1]!.toFixed(3)),
    p25: Number(pick(0.25).toFixed(3)),
    p75: Number(pick(0.75).toFixed(3)),
  };
}

function fmt(s: StatsSummary): string {
  return `${s.median.toFixed(2)} ms (range ${s.min.toFixed(2)}–${s.max.toFixed(2)}, IQR ${s.p25.toFixed(2)}–${s.p75.toFixed(2)})`;
}

function pct(part: number, total: number): string {
  return total > 0 ? `${((part / total) * 100).toFixed(1)}%` : "0.0%";
}

function sha256(text: string): string {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex");
}

function mixedCasePercentEncode(raw: string, doubleEnc = false): string {
  const rfc = encodeURIComponent(raw).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  const src = doubleEnc ? encodeURIComponent(rfc) : rfc;
  let flip = false;
  return src.replace(/%[0-9A-Fa-f]{2}/g, (m) => {
    flip = !flip;
    return flip ? m.toLowerCase() : m.toUpperCase();
  });
}

function generateSyntheticTurns(count: number): EvalTurn[] {
  const topics = [
    "冬季刊封面装帧与纸张采购",
    "供应商交期对账与运输排期",
    "门店季度预算与成本核对",
    "研究笔记交叉核验与原件归档",
    "多设备权限边界与离线同步检查",
  ];
  const turns: EvalTurn[] = [];
  for (let i = 0; i < count; i++) {
    const topic = topics[i % topics.length]!;
    const rev = 1 + (i % 7);
    const budget = 11_000 + (i % 60) * 150;
    const specialUser =
      i === 730
        ? "关键记录：印厂确认哑光牛皮纸延迟三天，需要准备替代方案（编号 REF-730）并重新核对打样日期。"
        : i % 73 === 0
          ? `例外说明：本周仅针对批次 REF-${i} 考虑哑光牛皮纸与冷压纹理纸两套替代方案，原定周五打样需复核。`
          : i % 19 === 0
            ? "复查冬季刊封面纸张反光评估交期，确认哑光面在展厅灯光下无明显眩光。"
            : `请继续核对「${topic}」第 ${rev} 版草稿中的条款、引用编号 DOC-${i} 与执行步骤。`;

    const specialAssistant =
      i % 41 === 0
        ? `已整理两套对比建议（批次 REF-${i}）：方案一保留哑光牛皮纸并延后打样至周一；方案二启用冷压纹理纸维持原定周五打样。当前改动仅保存于草稿，尚未外发。`
        : i % 29 === 0
          ? "已复核冬季刊封面纸张反光评估与印厂交期记录，相关原件版本号和修订说明均已对齐，待你确认后再推进下一步。"
          : `已读取空间目录与第 ${rev} 版原件摘要。预算上限 ${budget} 元内无新增阻塞项，保持既有约束不变，等待你的进一步指示。`;

    const padUser = `补充背景第 ${i} 轮：围绕「${topic}」核对历史记录、原件版本 v${rev}、参与方约束条件与交付检查项，避免遗漏已确认的修订依据。`.repeat(5);
    const padAssistant = `执行过程摘要 #${i}：检查本地挂载文件与笔记块，确认未修改人工段落，记录来源哈希 src_${String(i).padStart(4, "0")} 与检查时间点，预算占用保持在安全水位线以内。`.repeat(6);

    turns.push({
      id: `turn_${String(i).padStart(4, "0")}`,
      createdAtMs: 1_760_000_000_000 + i * 60_000,
      userPrompt: `${padUser}\n${specialUser}\n${padUser.slice(0, 180)}`,
      assistantReply: `${padAssistant}\n${specialAssistant}\n${padAssistant.slice(0, 220)}`,
    });
  }
  return turns;
}

function generateSovereignCorpusAndEncryptedTraces(
  baseTurns: readonly EvalTurn[],
  dataDir: string,
  compartmentId: string,
  kekBuf: Buffer,
  traceCount: number,
): { sovereignTurns: EvalTurn[]; traceEntries: EvalTraceFileEntry[]; totalEncBytes: number } {
  const sOpenai = SYNTHETIC_SECRETS[0]!.value;
  const sGithub = SYNTHETIC_SECRETS[2]!.value;
  const sWebhook = SYNTHETIC_SECRETS[3]!.value;
  const sBearer = SYNTHETIC_SECRETS[4]!.value;
  const sDsn = SYNTHETIC_SECRETS[5]!.value;
  const sCaldav = SYNTHETIC_SECRETS[6]!.value;
  const sImapJson = JSON.stringify(SYNTHETIC_SECRETS[7]!.value).slice(1, -1);

  const shiftedB64 = Buffer.from(`Basic:${sGithub}`, "utf8").toString("base64");
  const webhookMixedPct = mixedCasePercentEncode(sWebhook, false);
  const bearerMixedPct = mixedCasePercentEncode(sBearer, false);
  const dsnDoublePct = mixedCasePercentEncode(sDsn, true);
  const caldavForm = encodeURIComponent(sCaldav).replace(/%20/g, "+");

  const sovereignTurns: EvalTurn[] = baseTurns.map((t, idx) => {
    let extraUser = "";
    let extraAssistant = "";
    if (idx === 730) {
      extraUser = ` 采购接口鉴权调试凭据 auth=${sOpenai}，回调验签参数 sig=${webhookMixedPct}。`;
    } else if (idx % 53 === 0) {
      extraUser = ` 供应商订单编号 ORD-${1000 + idx} 对账回调 header=${bearerMixedPct}，日历同步参数 q=${caldavForm}。`;
    } else if (idx % 67 === 0) {
      extraAssistant = ` 归档存储跳转链接 redirect=${dsnDoublePct}，远端镜像凭据摘要 b64=${shiftedB64}。`;
    }
    return {
      id: t.id,
      createdAtMs: t.createdAtMs,
      userPrompt: extraUser ? `${t.userPrompt}\n${extraUser}` : t.userPrompt,
      assistantReply: extraAssistant ? `${t.assistantReply}\n${extraAssistant}` : t.assistantReply,
    };
  });

  const mockKernel = {
    getActiveKekBuffer: (cmpId: string): Uint8Array => {
      assert.equal(cmpId, compartmentId);
      return kekBuf;
    },
  } as unknown as Microkernel;

  const envStore = new CompartmentEnvelopeStore({ dataDir, kernel: mockKernel });
  const traceEntries: EvalTraceFileEntry[] = [];
  let totalEncBytes = 0;

  // Generate newest-first 200 encrypted `s2_trace_*.enc.json` files (matching MAX_SCANNED_TRACES = 200)
  const startTurn = sovereignTurns.length - traceCount;
  for (let k = sovereignTurns.length - 1; k >= startTurn; k--) {
    const turn = sovereignTurns[k]!;
    const artifactId = `s2_trace_${String(k).padStart(4, "0")}`;
    const ordCode = `ORD-${2000 + k}`;
    const callArgs = JSON.stringify({
      path: `spaces/winter-issue/vendor_${k % 17}.md`,
      refCode: k % 9 === 0 ? `REF-${k}` : ordCode,
      authHeader: k % 11 === 0 ? webhookMixedPct : "none",
    });
    const toolOut =
      k % 15 === 0
        ? `印厂亮光与哑光封面打样比对记录（${ordCode} / 批次 REF-${k}）：冬季刊封面纸张反光评估交期正常；调试网关日志 token=${sOpenai}，邮件桥接配置 raw="${sImapJson}"。`
        : `文件校验通过（${ordCode}）：核对第 ${1 + (k % 7)} 版草稿与打样排期，未发现外部越权写入；中继票据回显 url=${dsnDoublePct}。`;

    const traj: EvalPersistedTrajectory = {
      turnId: turn.id,
      conversationId: "conv_eval_primary",
      compartmentId,
      spaceId: "space_eval_01",
      createdAtMs: turn.createdAtMs,
      messages: [
        {
          role: "user",
          timestampMs: turn.createdAtMs,
          toolName: "",
          content: turn.userPrompt,
          callName: "",
          callArgsJson: "",
        },
        {
          role: "assistant",
          timestampMs: turn.createdAtMs + 100,
          toolName: "",
          content: "",
          callName: "doc_read_window",
          callArgsJson: callArgs,
        },
        {
          role: "toolResult",
          timestampMs: turn.createdAtMs + 250,
          toolName: "doc_read_window",
          content: toolOut,
          callName: "",
          callArgsJson: "",
        },
        {
          role: "assistant",
          timestampMs: turn.createdAtMs + 400,
          toolName: "",
          content: turn.assistantReply,
          callName: "",
          callArgsJson: "",
        },
      ],
    };
    const filePath = envStore.saveCompartmentArtifact(compartmentId, "sessions", artifactId, traj, turn.createdAtMs);
    totalEncBytes += fs.statSync(filePath).size;
    traceEntries.push({ artifactId, compartmentId, filePath });
  }

  return { sovereignTurns, traceEntries, totalEncBytes };
}

function writeNdjson(filePath: string, items: readonly unknown[]): number {
  const body = items.map((item) => JSON.stringify(item)).join("\n") + "\n";
  fs.writeFileSync(filePath, body, "utf8");
  return Buffer.byteLength(body, "utf8");
}

function runSyncJson(cmd: string, args: readonly string[]): { wallMs: number; data: Record<string, unknown> } {
  const t0 = performance.now();
  const res = spawnSync(cmd, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const wallMs = performance.now() - t0;
  if (res.status !== 0) {
    throw new Error(`Command failed (${cmd} ${args.join(" ")}): ${res.stderr}`);
  }
  return { wallMs, data: JSON.parse(res.stdout.trim()) as Record<string, unknown> };
}

async function runIpcOnce(
  rustBin: string,
  turns: readonly EvalTurn[],
  query: EvalQuerySpec,
  preSerializedBody?: Buffer,
): Promise<{ ms: number; result: EvalQueryResult }> {
  const t0 = performance.now();
  const header = `${JSON.stringify(query)}\n`;
  const payload = preSerializedBody
    ? Buffer.concat([Buffer.from(header, "utf8"), preSerializedBody])
    : Buffer.from(`${header}${turns.map((t) => JSON.stringify(t)).join("\n")}\nEND\n`, "utf8");

  const stdout = await new Promise<string>((resolve, reject) => {
    const child = spawn(rustBin, ["--ipc-once"], { stdio: ["pipe", "pipe", "pipe"] });
    const chunks: Buffer[] = [];
    let errText = "";
    child.stdout.on("data", (d: Buffer) => chunks.push(d));
    child.stderr.on("data", (d: Buffer) => { errText += d.toString("utf8"); });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) reject(new Error(`ipc-once exit ${code}: ${errText}`));
      else resolve(Buffer.concat(chunks).toString("utf8").trim());
    });
    child.stdin.end(payload);
  });
  return { ms: performance.now() - t0, result: JSON.parse(stdout) as EvalQueryResult };
}

async function measurePersistentStatelessIpc(
  rustBin: string,
  turns: readonly EvalTurn[],
  queries: readonly EvalQuerySpec[],
  warmup: number,
  rounds: number,
  preSerializedBody?: Buffer,
): Promise<{ suiteMs: StatsSummary; lastResults: EvalQueryResult[] }> {
  const child = spawn(rustBin, ["--ipc-stateless"], { stdio: ["pipe", "pipe", "pipe"] });
  const rl = readline.createInterface({ input: child.stdout });
  const lineIter = rl[Symbol.asyncIterator]();

  const sendOne = async (q: EvalQuerySpec): Promise<EvalQueryResult> => {
    const header = `${JSON.stringify(q)}\n`;
    const body = preSerializedBody
      ? Buffer.concat([Buffer.from(header, "utf8"), preSerializedBody])
      : Buffer.from(`${header}${turns.map((t) => JSON.stringify(t)).join("\n")}\nEND\n`, "utf8");
    child.stdin.write(body);
    const next = await lineIter.next();
    if (next.done) throw new Error("stateless rust worker closed early");
    return JSON.parse(next.value) as EvalQueryResult;
  };

  try {
    for (let w = 0; w < warmup; w++) for (const q of queries) await sendOne(q);
    const times: number[] = [];
    let lastResults: EvalQueryResult[] = [];
    for (let r = 0; r < rounds; r++) {
      const t0 = performance.now();
      const res: EvalQueryResult[] = [];
      for (const q of queries) res.push(await sendOne(q));
      times.push(performance.now() - t0);
      lastResults = res;
    }
    child.stdin.end("QUIT\n");
    await new Promise<void>((resolve) => child.on("close", () => resolve()));
    return { suiteMs: summarize(times), lastResults };
  } finally {
    rl.close();
    if (!child.killed) child.kill();
  }
}

async function measurePersistentStatefulIpc(
  rustBin: string,
  fixturePath: string,
  queries: readonly EvalQuerySpec[],
  warmup: number,
  rounds: number,
): Promise<{ startupMs: number; suiteMs: StatsSummary; perQueryMs: StatsSummary[]; lastResults: EvalQueryResult[] }> {
  const tStart = performance.now();
  const child = spawn(rustBin, ["--ipc-stateful", fixturePath], { stdio: ["pipe", "pipe", "pipe"] });
  const rl = readline.createInterface({ input: child.stdout });
  const lineIter = rl[Symbol.asyncIterator]();

  try {
    const ready = await lineIter.next();
    assert.equal(ready.value?.trim(), "READY", "stateful worker must emit READY");
    const startupMs = performance.now() - tStart;

    const sendOne = async (q: EvalQuerySpec): Promise<EvalQueryResult> => {
      child.stdin.write(`${JSON.stringify(q)}\n`);
      const next = await lineIter.next();
      if (next.done) throw new Error("stateful rust worker closed early");
      return JSON.parse(next.value) as EvalQueryResult;
    };

    for (let w = 0; w < warmup; w++) for (const q of queries) await sendOne(q);
    const suiteTimes: number[] = [];
    const perQueryTimes: number[][] = queries.map(() => []);
    let lastResults: EvalQueryResult[] = [];
    for (let r = 0; r < rounds; r++) {
      const t0 = performance.now();
      const res: EvalQueryResult[] = [];
      for (let qi = 0; qi < queries.length; qi++) {
        const qt0 = performance.now();
        res.push(await sendOne(queries[qi]!));
        perQueryTimes[qi]!.push(performance.now() - qt0);
      }
      suiteTimes.push(performance.now() - t0);
      lastResults = res;
    }
    child.stdin.end("QUIT\n");
    await new Promise<void>((resolve) => child.on("close", () => resolve()));
    return { startupMs: Number(startupMs.toFixed(3)), suiteMs: summarize(suiteTimes), perQueryMs: perQueryTimes.map(summarize), lastResults };
  } finally {
    rl.close();
    if (!child.killed) child.kill();
  }
}

async function measureSovereignHybridIpc(
  rustBin: string,
  secretsPath: string,
  sovereignTurns: readonly EvalTurn[],
  traceEntries: readonly EvalTraceFileEntry[],
  kekBuf: Buffer,
  queries: readonly EvalQuerySpec[],
  warmup: number,
  rounds: number,
): Promise<{
  totalWall: StatsSummary;
  nodeDecrypt: StatsSummary;
  ipcTransfer: StatsSummary;
  rustRedact: StatsSummary;
  rustLiteral: StatsSummary;
  rustRegex: StatsSummary;
  lastResults: EvalSovereignQueryResult[];
}> {
  const child = spawn(rustBin, ["--sovereign-ipc", secretsPath], { stdio: ["pipe", "pipe", "pipe"] });
  const rl = readline.createInterface({ input: child.stdout });
  const lineIter = rl[Symbol.asyncIterator]();

  try {
    const ready = await lineIter.next();
    assert.equal(ready.value?.trim(), "READY");

    const runOne = async () => {
      const tWall0 = performance.now();
      const tDec0 = performance.now();
      const trajectories = traceEntries.map((e) => decryptArtifactEnvelopeNode(e, kekBuf));
      const nodeDecryptMs = performance.now() - tDec0;

      const payload = [
        "BATCH",
        ...queries.map((q) => JSON.stringify(q)),
        "END_QUERIES",
        ...sovereignTurns.map((t) => JSON.stringify(t)),
        "END_TURNS",
        ...trajectories.map((tr) => JSON.stringify(tr)),
        "END_TRACES",
        "",
      ].join("\n");

      child.stdin.write(payload);
      const next = await lineIter.next();
      if (next.done) throw new Error("sovereign-ipc worker closed early");
      const parsed = JSON.parse(next.value) as {
        redactMs: number;
        literalMs: number;
        regexMs: number;
        results: EvalSovereignQueryResult[];
      };
      const totalWallMs = performance.now() - tWall0;
      const rustComputeMs = parsed.redactMs + parsed.literalMs + parsed.regexMs;
      const ipcTransferMs = Math.max(0, totalWallMs - nodeDecryptMs - rustComputeMs);
      return {
        totalWallMs,
        nodeDecryptMs,
        ipcTransferMs,
        rustRedactMs: parsed.redactMs,
        rustLiteralMs: parsed.literalMs,
        rustRegexMs: parsed.regexMs,
        results: parsed.results,
      };
    };

    for (let w = 0; w < warmup; w++) await runOne();
    const wallArr: number[] = [];
    const decArr: number[] = [];
    const ipcArr: number[] = [];
    const redArr: number[] = [];
    const litArr: number[] = [];
    const regArr: number[] = [];
    let lastResults: EvalSovereignQueryResult[] = [];
    for (let r = 0; r < rounds; r++) {
      const o = await runOne();
      wallArr.push(o.totalWallMs);
      decArr.push(o.nodeDecryptMs);
      ipcArr.push(o.ipcTransferMs);
      redArr.push(o.rustRedactMs);
      litArr.push(o.rustLiteralMs);
      regArr.push(o.rustRegexMs);
      lastResults = o.results;
    }
    child.stdin.end("QUIT\n");
    await new Promise<void>((resolve) => child.on("close", () => resolve()));
    return {
      totalWall: summarize(wallArr),
      nodeDecrypt: summarize(decArr),
      ipcTransfer: summarize(ipcArr),
      rustRedact: summarize(redArr),
      rustLiteral: summarize(litArr),
      rustRegex: summarize(regArr),
      lastResults,
    };
  } finally {
    rl.close();
    if (!child.killed) child.kill();
  }
}

async function main(): Promise<void> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-rust-eval-"));
  const rustBin = path.join(tmpDir, "history-search-bin");
  const litQueriesPath = path.join(tmpDir, "queries_literal.ndjson");
  const regexQueriesPath = path.join(tmpDir, "queries_regex.ndjson");

  try {
    const rustcVer = spawnSync("rustc", ["--version"], { encoding: "utf8" }).stdout.trim();
    const compileT0 = performance.now();
    const compile = spawnSync("rustc", ["-O", RUST_SRC, "-o", rustBin], { encoding: "utf8" });
    const compileMs = Number((performance.now() - compileT0).toFixed(1));
    if (compile.status !== 0) {
      throw new Error(`rustc -O failed:\n${compile.stderr}`);
    }
    const rustBinBytes = fs.statSync(rustBin).size;

    writeNdjson(litQueriesPath, LITERAL_QUERIES);
    writeNdjson(regexQueriesPath, REGEX_QUERIES);

    console.log("=== Environment ===");
    console.log(`Node: ${process.version} | Rust: ${rustcVer}`);
    console.log(`Host: ${os.platform()} ${os.arch()} | CPUs: ${os.cpus().length} | LoadAvg: ${os.loadavg().map((n) => n.toFixed(2)).join(", ")}`);
    console.log(`Isolated tmpDir: ${tmpDir}`);
    console.log(`rustc -O compile: ${compileMs} ms | binary size: ${(rustBinBytes / 1024).toFixed(1)} KiB`);

    // 1. Cold process startup floor (--noop, alternating 21 rounds)
    const nodeNoopMs: number[] = [];
    const rustNoopMs: number[] = [];
    let nodeNoopMemKb = 0;
    let rustNoopMemKb = 0;
    for (let i = 0; i < 21; i++) {
      const n = runSyncJson(process.execPath, [NODE_WORKER, "--noop"]);
      const r = runSyncJson(rustBin, ["--noop"]);
      nodeNoopMs.push(n.wallMs);
      rustNoopMs.push(r.wallMs);
      nodeNoopMemKb = Math.max(nodeNoopMemKb, Number(n.data.vmHwmKb ?? 0));
      rustNoopMemKb = Math.max(rustNoopMemKb, Number(r.data.vmHwmKb ?? 0));
    }
    console.log("\n=== 1. Process Startup Floor (--noop, 21 alternating rounds) ===");
    console.log(`Node (fts+regex-guard+redactor): ${fmt(summarize(nodeNoopMs))} | Peak VmHWM: ${(nodeNoopMemKb / 1024).toFixed(2)} MiB`);
    console.log(`Rust (-O binary):                ${fmt(summarize(rustNoopMs))} | Peak VmHWM: ${(rustNoopMemKb / 1024).toFixed(2)} MiB`);

    // 2. Literal/CJK Scaling & parity across N = 200, 1000 (MAX_REGEX_SCAN_TURNS), 3000 turns
    const scales = [200, 1000, 3000] as const;
    const primaryScale = 1000;
    let primaryTurns: EvalTurn[] = [];
    let primaryFixturePath = "";
    let primaryExpectedSha = "";

    for (const count of scales) {
      const turns = generateSyntheticTurns(count);
      const fixturePath = path.join(tmpDir, `turns_${count}.ndjson`);
      const fixtureBytes = writeNdjson(fixturePath, turns);

      const coldRounds = count === primaryScale ? 11 : 7;
      const nodeColdWall: number[] = [];
      const rustColdWall: number[] = [];
      const nodeColdLoad: number[] = [];
      const rustColdLoad: number[] = [];
      for (let i = 0; i < coldRounds; i++) {
        const n = runSyncJson(process.execPath, [NODE_WORKER, "--once", fixturePath, litQueriesPath]);
        const r = runSyncJson(rustBin, ["--once", fixturePath, litQueriesPath]);
        nodeColdWall.push(n.wallMs);
        rustColdWall.push(r.wallMs);
        nodeColdLoad.push(Number(n.data.loadMs));
        rustColdLoad.push(Number(r.data.loadMs));
      }

      const nodeHotSuite: number[] = [];
      const rustHotSuite: number[] = [];
      const nodeHotPerQuery: number[][] = LITERAL_QUERIES.map(() => []);
      const rustHotPerQuery: number[][] = LITERAL_QUERIES.map(() => []);
      let nodePeakHwmKb = 0;
      let nodeHeapKb = 0;
      let rustPeakHwmKb = 0;
      let nodeJson = "";
      let rustJson = "";

      for (let blk = 0; blk < 3; blk++) {
        const n = runSyncJson(process.execPath, [NODE_WORKER, "--hot", fixturePath, litQueriesPath, "5", "9"]);
        const r = runSyncJson(rustBin, ["--hot", fixturePath, litQueriesPath, "5", "9"]);
        nodeHotSuite.push(...(n.data.suiteRoundsMs as number[]));
        rustHotSuite.push(...(r.data.suiteRoundsMs as number[]));
        (n.data.perQueryRoundsMs as number[][]).forEach((arr, qi) => nodeHotPerQuery[qi]!.push(...arr));
        (r.data.perQueryRoundsMs as number[][]).forEach((arr, qi) => rustHotPerQuery[qi]!.push(...arr));
        nodePeakHwmKb = Math.max(nodePeakHwmKb, Number(n.data.vmHwmKb ?? 0));
        nodeHeapKb = Math.max(nodeHeapKb, Number(n.data.heapUsedKb ?? 0));
        rustPeakHwmKb = Math.max(rustPeakHwmKb, Number(r.data.vmHwmKb ?? 0));
        nodeJson = JSON.stringify(n.data.results);
        rustJson = JSON.stringify(r.data.results);
      }

      const nodeSha = sha256(nodeJson);
      const rustSha = sha256(rustJson);
      assert.equal(rustSha, nodeSha, `Literal parity mismatch at N=${count}`);
      const parsedResults = JSON.parse(nodeJson) as EvalQueryResult[];
      const hitSummary = parsedResults.map((r) => `${r.name}=${r.hitCount}`).join(", ");
      const nSuite = summarize(nodeHotSuite);
      const rSuite = summarize(rustHotSuite);

      console.log(`\n=== 2. Literal/CJK Scale N=${count} turns (${(fixtureBytes / (1024 * 1024)).toFixed(2)} MiB UTF-8 NDJSON) ===`);
      console.log(`Parity: PASS (SHA-256 ${nodeSha.slice(0, 16)}...) | Hits: ${hitSummary}`);
      console.log(`Cold --once wall (${coldRounds}r):  Node ${fmt(summarize(nodeColdWall))} | Rust ${fmt(summarize(rustColdWall))}`);
      console.log(`Fixture load+parse:     Node ${fmt(summarize(nodeColdLoad))} | Rust ${fmt(summarize(rustColdLoad))}`);
      console.log(`Warm hot suite (27r):   Node ${fmt(nSuite)} | Rust ${fmt(rSuite)} | Ratio: ${(nSuite.median / rSuite.median).toFixed(2)}x`);
      console.log(`Peak VmHWM (hot):       Node ${(nodePeakHwmKb / 1024).toFixed(2)} MiB (V8 heap ${(nodeHeapKb / 1024).toFixed(2)} MiB) | Rust ${(rustPeakHwmKb / 1024).toFixed(2)} MiB`);
      for (let qi = 0; qi < LITERAL_QUERIES.length; qi++) {
        const nq = summarize(nodeHotPerQuery[qi]!);
        const rq = summarize(rustHotPerQuery[qi]!);
        console.log(`  ${LITERAL_QUERIES[qi]!.name}: Node ${fmt(nq)} | Rust ${fmt(rq)} | ${(nq.median / rq.median).toFixed(2)}x`);
      }

      if (count === primaryScale) {
        primaryTurns = turns;
        primaryFixturePath = fixturePath;
        primaryExpectedSha = nodeSha;

        const naiveRuns = runSyncJson(rustBin, ["--hot-naive", fixturePath, litQueriesPath, "3", "9"]);
        assert.equal(sha256(JSON.stringify(naiveRuns.data.results)), primaryExpectedSha);
        const naiveStats = summarize(naiveRuns.data.suiteRoundsMs as number[]);
        console.log(`  [Diagnostic] Rust naive str::to_lowercase() (9r): ${fmt(naiveStats)} (vs Node ${(nSuite.median / naiveStats.median).toFixed(2)}x)`);
      }
    }

    // 3. Cross-process IPC Overhead at Primary Scale (N = 1000 turns, 4 literal queries)
    const preSerializedTurnsBuf = Buffer.from(`${primaryTurns.map((t) => JSON.stringify(t)).join("\n")}\nEND\n`, "utf8");
    for (let w = 0; w < 5; w++) for (const q of LITERAL_QUERIES) runNodeHistorySearch(primaryTurns, q);
    const inProcNodeTimes: number[] = [];
    for (let r = 0; r < 21; r++) {
      const t0 = performance.now();
      const res = LITERAL_QUERIES.map((q) => runNodeHistorySearch(primaryTurns, q));
      inProcNodeTimes.push(performance.now() - t0);
      assert.equal(sha256(JSON.stringify(res)), primaryExpectedSha);
    }

    const ipc1LiveTimes: number[] = [];
    for (let r = 0; r < 7; r++) {
      const t0 = performance.now();
      const res: EvalQueryResult[] = [];
      for (const q of LITERAL_QUERIES) res.push((await runIpcOnce(rustBin, primaryTurns, q)).result);
      ipc1LiveTimes.push(performance.now() - t0);
      assert.equal(sha256(JSON.stringify(res)), primaryExpectedSha);
    }

    const ipc1PrebufTimes: number[] = [];
    for (let r = 0; r < 7; r++) {
      const t0 = performance.now();
      const res: EvalQueryResult[] = [];
      for (const q of LITERAL_QUERIES) res.push((await runIpcOnce(rustBin, primaryTurns, q, preSerializedTurnsBuf)).result);
      ipc1PrebufTimes.push(performance.now() - t0);
      assert.equal(sha256(JSON.stringify(res)), primaryExpectedSha);
    }

    const ipc2Live = await measurePersistentStatelessIpc(rustBin, primaryTurns, LITERAL_QUERIES, 2, 11);
    assert.equal(sha256(JSON.stringify(ipc2Live.lastResults)), primaryExpectedSha);
    const ipc2Prebuf = await measurePersistentStatelessIpc(rustBin, primaryTurns, LITERAL_QUERIES, 2, 11, preSerializedTurnsBuf);
    assert.equal(sha256(JSON.stringify(ipc2Prebuf.lastResults)), primaryExpectedSha);
    const ipc3 = await measurePersistentStatefulIpc(rustBin, primaryFixturePath, LITERAL_QUERIES, 5, 25);
    assert.equal(sha256(JSON.stringify(ipc3.lastResults)), primaryExpectedSha);

    console.log(`\n=== 3. Cross-Process IPC Overhead at Primary Scale N=${primaryScale} (4-literal suite, SHA-256 verified) ===`);
    console.log(`Node in-process baseline (21r):                ${fmt(summarize(inProcNodeTimes))}`);
    console.log(`IPC-1a one-shot spawn + JSON.stringify (7r):   ${fmt(summarize(ipc1LiveTimes))}`);
    console.log(`IPC-1b one-shot spawn + pre-serialized (7r):   ${fmt(summarize(ipc1PrebufTimes))}`);
    console.log(`IPC-2a persistent worker + JSON.stringify(11r):${fmt(ipc2Live.suiteMs)}`);
    console.log(`IPC-2b persistent worker + pre-serialized(11r):${fmt(ipc2Prebuf.suiteMs)}`);
    console.log(`IPC-3  stateful worker query-only (25r):       ${fmt(ipc3.suiteMs)} (init+load ${ipc3.startupMs} ms)`);

    // 4. Dimension A: Regex Search & Anti-Backtracking Thompson NFA / PikeVM vs Node V8 RegExp + ReDoS Guard
    const nodeRegexSuite: number[] = [];
    const rustRegexSuite: number[] = [];
    const nodeRegexPerQ: number[][] = REGEX_QUERIES.map(() => []);
    const rustRegexPerQ: number[][] = REGEX_QUERIES.map(() => []);
    let nodeRegexJson = "";
    let rustRegexJson = "";
    let nodeRegexHwmKb = 0;
    let rustRegexHwmKb = 0;

    for (let blk = 0; blk < 3; blk++) {
      const n = runSyncJson(process.execPath, [NODE_WORKER, "--hot", primaryFixturePath, regexQueriesPath, "5", "9"]);
      const r = runSyncJson(rustBin, ["--hot", primaryFixturePath, regexQueriesPath, "5", "9"]);
      nodeRegexSuite.push(...(n.data.suiteRoundsMs as number[]));
      rustRegexSuite.push(...(r.data.suiteRoundsMs as number[]));
      (n.data.perQueryRoundsMs as number[][]).forEach((arr, qi) => nodeRegexPerQ[qi]!.push(...arr));
      (r.data.perQueryRoundsMs as number[][]).forEach((arr, qi) => rustRegexPerQ[qi]!.push(...arr));
      nodeRegexHwmKb = Math.max(nodeRegexHwmKb, Number(n.data.vmHwmKb ?? 0));
      rustRegexHwmKb = Math.max(rustRegexHwmKb, Number(r.data.vmHwmKb ?? 0));
      nodeRegexJson = JSON.stringify(n.data.results);
      rustRegexJson = JSON.stringify(r.data.results);
    }

    const nodeRegexSha = sha256(nodeRegexJson);
    const rustRegexSha = sha256(rustRegexJson);
    assert.equal(
      rustRegexSha,
      nodeRegexSha,
      `Regex parity mismatch!\nNode: ${nodeRegexJson.slice(0, 500)}\nRust: ${rustRegexJson.slice(0, 500)}`,
    );
    const regexParsed = JSON.parse(nodeRegexJson) as EvalQueryResult[];
    const regexHitsSummary = regexParsed.map((r) => `${r.name}=${r.hitCount}`).join(", ");
    const nRegStats = summarize(nodeRegexSuite);
    const rRegStats = summarize(rustRegexSuite);

    const regexIpc2a = await measurePersistentStatelessIpc(rustBin, primaryTurns, REGEX_QUERIES, 2, 11);
    assert.equal(sha256(JSON.stringify(regexIpc2a.lastResults)), nodeRegexSha);
    const regexIpc3 = await measurePersistentStatefulIpc(rustBin, primaryFixturePath, REGEX_QUERIES, 5, 25);
    assert.equal(sha256(JSON.stringify(regexIpc3.lastResults)), nodeRegexSha);

    console.log(`\n=== 4A. Dimension A: Regex Search Parity & Hot Path at N=${primaryScale} (4 bilingual regexes, 27r) ===`);
    console.log(`Parity: PASS (SHA-256 ${nodeRegexSha.slice(0, 16)}...) | Hits: ${regexHitsSummary}`);
    console.log(`Warm regex suite (27r): Node (V8 + ReDoS guard) ${fmt(nRegStats)} | Rust (PikeVM) ${fmt(rRegStats)} | Ratio: ${(nRegStats.median / rRegStats.median).toFixed(2)}x`);
    console.log(`Peak VmHWM (regex hot): Node ${(nodeRegexHwmKb / 1024).toFixed(2)} MiB | Rust ${(rustRegexHwmKb / 1024).toFixed(2)} MiB`);
    for (let qi = 0; qi < REGEX_QUERIES.length; qi++) {
      const nq = summarize(nodeRegexPerQ[qi]!);
      const rq = summarize(rustRegexPerQ[qi]!);
      console.log(`  ${REGEX_QUERIES[qi]!.name}: Node ${fmt(nq)} | Rust PikeVM ${fmt(rq)} | ${(nq.median / rq.median).toFixed(2)}x`);
    }
    console.log(`Regex IPC-2a stateless worker + JSON.stringify (11r): ${fmt(regexIpc2a.suiteMs)} (vs Node in-proc ${(nRegStats.median / regexIpc2a.suiteMs.median).toFixed(2)}x)`);
    console.log(`Regex IPC-3  stateful worker query-only (25r):        ${fmt(regexIpc3.suiteMs)} (vs Node in-proc ${(nRegStats.median / regexIpc3.suiteMs.median).toFixed(2)}x)`);

    // 4B. Pathological Backtracking Stress Inputs (Node ReDoS Static + Dynamic VM Guard vs Rust PikeVM Linear Automaton)
    const pathologyTextsP1 = Array.from({ length: 64 }, (_, k) =>
      k === 31 ? `${"a1_b2_".repeat(12)}@silan.local` : `${"a1_b2_".repeat(14)}!`,
    );
    const pathologyTextsP2 = Array.from({ length: 1000 }, (_, k) =>
      k % 200 === 199
        ? `${"哑光牛皮纸复核记录，".repeat(18)}最终确认终审签字归档。`
        : `${"哑光牛皮纸复核记录，".repeat(65)}待继续跟进印厂排期。`,
    );
    const pathologyCases: readonly EvalRegexPathologyCase[] = [
      { id: "P1_nested_quantifier_exp", pattern: "([a-z0-9_]+)+@", ignoreCase: true, texts: pathologyTextsP1 },
      { id: "P2_poly_backtrack_1000_turns", pattern: ".*哑光.*哑光.*哑光.*哑光.*哑光.*终审签字", ignoreCase: true, texts: pathologyTextsP2 },
    ];
    const pathologyPath = path.join(tmpDir, "regex_pathology.ndjson");
    writeNdjson(pathologyPath, pathologyCases);

    const nodePathRuns: EvalRegexPathologyOutcome[][] = [];
    const rustPathRuns: EvalRegexPathologyOutcome[][] = [];
    for (let r = 0; r < 9; r++) {
      const np = runSyncJson(process.execPath, [NODE_WORKER, "--regex-pathology", pathologyPath]);
      const rp = runSyncJson(rustBin, ["--regex-pathology", pathologyPath]);
      nodePathRuns.push(np.data.cases as EvalRegexPathologyOutcome[]);
      rustPathRuns.push(rp.data.cases as EvalRegexPathologyOutcome[]);
    }

    console.log("\n=== 4B. Dimension A: Pathological Backtracking Stress (9 alternating rounds) ===");
    for (let ci = 0; ci < pathologyCases.length; ci++) {
      const nSample = nodePathRuns[0]![ci]!;
      const rSample = rustPathRuns[0]![ci]!;
      const nTimes = summarize(nodePathRuns.map((arr) => arr[ci]!.elapsedMs));
      const rTimes = summarize(rustPathRuns.map((arr) => arr[ci]!.elapsedMs));
      assert.equal(nSample.timedOutOrTruncated, true, `Node guard must intercept ${nSample.id}`);
      assert.equal(rSample.timedOutOrTruncated, false, `Rust PikeVM must complete ${rSample.id} linearly`);
      console.log(`  ${pathologyCases[ci]!.id} (pattern /${pathologyCases[ci]!.pattern}/i over ${pathologyCases[ci]!.texts.length} inputs):`);
      console.log(`    Node ReDoS Guard: status=${nSample.status}, hits=${nSample.matchedCount}, ${fmt(nTimes)}`);
      console.log(`    Rust PikeVM:      status=${rSample.status}, hits=${rSample.matchedCount}, ${fmt(rTimes)}`);
    }

    // 5. Dimension B: Sovereign History Search Full Pipeline (AES-256-GCM Envelopes + Multi-Secret OutputRedactor + Literal/Regex + IPC)
    const compartmentId = "cmp_eval_01";
    const syntheticKek = crypto.createHash("sha256").update("silan-offline-eval-synthetic-kek-v1", "utf8").digest();
    const syntheticKekHex = syntheticKek.toString("hex");
    const traceCount = 200; // Matches MAX_SCANNED_TRACES = 200 in apps/daemon/src/s2/history-search.ts

    const { sovereignTurns, traceEntries, totalEncBytes } = generateSovereignCorpusAndEncryptedTraces(
      primaryTurns,
      tmpDir,
      compartmentId,
      syntheticKek,
      traceCount,
    );

    const sovTurnsPath = path.join(tmpDir, "sovereign_turns.ndjson");
    const sovTracesPath = path.join(tmpDir, "sovereign_trace_files.ndjson");
    const sovSecretsPath = path.join(tmpDir, "sovereign_secrets.ndjson");
    const sovQueriesPath = path.join(tmpDir, "sovereign_queries.ndjson");
    const sovZeroOraclePath = path.join(tmpDir, "sovereign_zero_oracle.ndjson");

    const sovTurnsBytes = writeNdjson(sovTurnsPath, sovereignTurns);
    writeNdjson(sovTracesPath, traceEntries);
    writeNdjson(sovSecretsPath, SYNTHETIC_SECRETS);
    writeNdjson(sovQueriesPath, SOVEREIGN_QUERIES);
    writeNdjson(sovZeroOraclePath, [
      { name: "ZO1_raw_secret", query: "sk-synth-eval-only-01a2b3c4", mode: "literal", ignoreCase: true, limit: 20 },
      { name: "ZO2_encoded_secret", query: "whsec_synth\\+eval|synth_p@ss", mode: "regex", ignoreCase: true, limit: 20 },
    ]);

    // Verify zero-oracle post-redaction security invariant (0 hits when querying active secret substrings)
    const zoNode = runSyncJson(process.execPath, [
      NODE_WORKER, "--sovereign-hot", sovTurnsPath, sovTracesPath, sovSecretsPath, sovZeroOraclePath, syntheticKekHex, "0", "1",
    ]);
    const zoRust = runSyncJson(rustBin, [
      "--sovereign-hot", sovTurnsPath, sovTracesPath, sovSecretsPath, sovZeroOraclePath, syntheticKekHex, "0", "1",
    ]);
    for (const r of zoNode.data.results as EvalSovereignQueryResult[]) assert.equal(r.hitCount, 0, `Node zero-oracle failed on ${r.name}`);
    for (const r of zoRust.data.results as EvalSovereignQueryResult[]) assert.equal(r.hitCount, 0, `Rust zero-oracle failed on ${r.name}`);

    // Warm full-pipeline sovereign benchmark (3 interleaved blocks x 5 rounds = 15 rounds after 2 warmup each)
    const nodeSovDec: number[] = [];
    const nodeSovRed: number[] = [];
    const nodeSovLit: number[] = [];
    const nodeSovReg: number[] = [];
    const nodeSovTot: number[] = [];
    const rustSovDec: number[] = [];
    const rustSovRed: number[] = [];
    const rustSovLit: number[] = [];
    const rustSovReg: number[] = [];
    const rustSovTot: number[] = [];
    let nodeSovHwmKb = 0;
    let rustSovHwmKb = 0;
    let nodeRedactedCorpusSha = "";
    let rustRedactedCorpusSha = "";
    let nodeSovJson = "";
    let rustSovJson = "";

    for (let blk = 0; blk < 3; blk++) {
      const n = runSyncJson(process.execPath, [
        NODE_WORKER, "--sovereign-hot", sovTurnsPath, sovTracesPath, sovSecretsPath, sovQueriesPath, syntheticKekHex, "2", "5",
      ]);
      const r = runSyncJson(rustBin, [
        "--sovereign-hot", sovTurnsPath, sovTracesPath, sovSecretsPath, sovQueriesPath, syntheticKekHex, "2", "5",
      ]);
      nodeSovDec.push(...(n.data.decryptRoundsMs as number[]));
      nodeSovRed.push(...(n.data.redactRoundsMs as number[]));
      nodeSovLit.push(...(n.data.literalRoundsMs as number[]));
      nodeSovReg.push(...(n.data.regexRoundsMs as number[]));
      nodeSovTot.push(...(n.data.totalRoundsMs as number[]));

      rustSovDec.push(...(r.data.decryptRoundsMs as number[]));
      rustSovRed.push(...(r.data.redactRoundsMs as number[]));
      rustSovLit.push(...(r.data.literalRoundsMs as number[]));
      rustSovReg.push(...(r.data.regexRoundsMs as number[]));
      rustSovTot.push(...(r.data.totalRoundsMs as number[]));

      nodeSovHwmKb = Math.max(nodeSovHwmKb, Number(n.data.vmHwmKb ?? 0));
      rustSovHwmKb = Math.max(rustSovHwmKb, Number(r.data.vmHwmKb ?? 0));
      nodeRedactedCorpusSha = String(n.data.redactedCorpusSha256);
      rustRedactedCorpusSha = String(r.data.redactedCorpusSha256);
      nodeSovJson = JSON.stringify(n.data.results);
      rustSovJson = JSON.stringify(r.data.results);
    }

    assert.equal(
      rustRedactedCorpusSha,
      nodeRedactedCorpusSha,
      `Redacted corpus SHA-256 mismatch (Node OutputRedactor vs Rust Aho-Corasick + %XX)`,
    );
    const nodeSovSha = sha256(nodeSovJson);
    const rustSovSha = sha256(rustSovJson);
    assert.equal(
      rustSovSha,
      nodeSovSha,
      `Sovereign search SHA-256 mismatch!\nNode: ${nodeSovJson.slice(0, 500)}\nRust: ${rustSovJson.slice(0, 500)}`,
    );
    assert.ok(nodeSovJson.includes("[REDACTED:"), "Sovereign hits must include redacted secret placeholders");

    // Diagnostic: Rust `%`-gated redactor (`!hay.contains('%')` skips `%XX` pattern loop, identical output)
    const rustGated = runSyncJson(rustBin, [
      "--sovereign-hot-gated", sovTurnsPath, sovTracesPath, sovSecretsPath, sovQueriesPath, syntheticKekHex, "2", "7",
    ]);
    assert.equal(String(rustGated.data.redactedCorpusSha256), nodeRedactedCorpusSha);
    assert.equal(sha256(JSON.stringify(rustGated.data.results)), nodeSovSha);

    // Stage 5: Hybrid Cross-Process Sovereign IPC (Node Ring-0 KEK decrypts .enc.json -> stdio IPC -> persistent Rust worker)
    const hybridIpc = await measureSovereignHybridIpc(
      rustBin,
      sovSecretsPath,
      sovereignTurns,
      traceEntries,
      syntheticKek,
      SOVEREIGN_QUERIES,
      2,
      11,
    );
    assert.equal(sha256(JSON.stringify(hybridIpc.lastResults)), nodeSovSha);

    const nDecS = summarize(nodeSovDec);
    const nRedS = summarize(nodeSovRed);
    const nLitS = summarize(nodeSovLit);
    const nRegS = summarize(nodeSovReg);
    const nTotS = summarize(nodeSovTot);

    const rDecS = summarize(rustSovDec);
    const rRedS = summarize(rustSovRed);
    const rLitS = summarize(rustSovLit);
    const rRegS = summarize(rustSovReg);
    const rTotS = summarize(rustSovTot);
    const rGatedRedS = summarize(rustGated.data.redactRoundsMs as number[]);

    const sovHitsSummary = (JSON.parse(nodeSovJson) as EvalSovereignQueryResult[])
      .map((r) => `${r.name}=${r.hitCount}`)
      .join(", ");

    console.log(
      `\n=== 5. Dimension B: Sovereign Full-Pipeline Breakdown (1000 turns ${(sovTurnsBytes / (1024 * 1024)).toFixed(2)} MiB + ${traceCount} AES-256-GCM .enc.json traces ${(totalEncBytes / (1024 * 1024)).toFixed(2)} MiB, 12 multi-encoding secrets, 4 literal + 4 regex queries) ===`,
    );
    console.log(`Redacted Corpus Parity: PASS (SHA-256 ${nodeRedactedCorpusSha.slice(0, 16)}...) | Zero-Oracle Post-Redaction: PASS`);
    console.log(`Sovereign Hits Parity:  PASS (SHA-256 ${nodeSovSha.slice(0, 16)}...) | Hits: ${sovHitsSummary}`);
    console.log(`Peak VmHWM (sovereign): Node ${(nodeSovHwmKb / 1024).toFixed(2)} MiB | Rust ${(rustSovHwmKb / 1024).toFixed(2)} MiB`);
    console.log("\n[In-Process Node (live OutputRedactor + node:crypto OpenSSL + fts.ts + regex-guard.ts, 15r)]");
    console.log(`  ① Decrypt+Read (200 AES-256-GCM): ${fmt(nDecS)} [${pct(nDecS.median, nTotS.median)}]`);
    console.log(`  ② Redact (AC + %XX RegExp):       ${fmt(nRedS)} [${pct(nRedS.median, nTotS.median)}]`);
    console.log(`  ③ Literal/CJK Scoring (4q):       ${fmt(nLitS)} [${pct(nLitS.median, nTotS.median)}]`);
    console.log(`  ④ Regex Matching (4q guarded):    ${fmt(nRegS)} [${pct(nRegS.median, nTotS.median)}]`);
    console.log(`  ⑤ Cross-Process IPC Transfer:     0.00 ms [0.0%] (in-process)`);
    console.log(`  Total Sovereign Suite:            ${fmt(nTotS)} [100.0%]`);

    console.log("\n[Standalone Pure-Std Rust (software AES-256-GCM + Aho-Corasick/%XX + CJK + PikeVM, 15r)]");
    console.log(`  ① Decrypt+Read (std software GCM):${fmt(rDecS)} [${pct(rDecS.median, rTotS.median)}] (vs Node OpenSSL ${(nDecS.median / rDecS.median).toFixed(2)}x)`);
    console.log(`  ② Redact (AC DFA + %XX scan):     ${fmt(rRedS)} [${pct(rRedS.median, rTotS.median)}] (vs Node ${(nRedS.median / rRedS.median).toFixed(2)}x; %-gated diagnostic: ${fmt(rGatedRedS)})`);
    console.log(`  ③ Literal/CJK Scoring (4q):       ${fmt(rLitS)} [${pct(rLitS.median, rTotS.median)}] (vs Node ${(nLitS.median / rLitS.median).toFixed(2)}x)`);
    console.log(`  ④ Regex Matching (4q PikeVM):     ${fmt(rRegS)} [${pct(rRegS.median, rTotS.median)}] (vs Node ${(nRegS.median / rRegS.median).toFixed(2)}x)`);
    console.log(`  ⑤ Cross-Process IPC Transfer:     0.00 ms [0.0%] (standalone)`);
    console.log(`  Total Sovereign Suite:            ${fmt(rTotS)} [100.0%] (vs Node ${(nTotS.median / rTotS.median).toFixed(2)}x)`);

    const hTot = hybridIpc.totalWall.median;
    console.log("\n[Hybrid Node Host -> Persistent Rust Worker over IPC (Ring-0 KEK stays in Node, 11r, SHA-256 verified)]");
    console.log(`  ① Node OpenSSL Decrypt+Read:      ${fmt(hybridIpc.nodeDecrypt)} [${pct(hybridIpc.nodeDecrypt.median, hTot)}]`);
    console.log(`  ② Rust Redact (AC DFA + %XX):     ${fmt(hybridIpc.rustRedact)} [${pct(hybridIpc.rustRedact.median, hTot)}]`);
    console.log(`  ③ Rust Literal/CJK Scoring (4q):  ${fmt(hybridIpc.rustLiteral)} [${pct(hybridIpc.rustLiteral.median, hTot)}]`);
    console.log(`  ④ Rust Regex Matching (4q PikeVM):${fmt(hybridIpc.rustRegex)} [${pct(hybridIpc.rustRegex.median, hTot)}]`);
    console.log(`  ⑤ Cross-Process IPC Transfer:     ${fmt(hybridIpc.ipcTransfer)} [${pct(hybridIpc.ipcTransfer.median, hTot)}]`);
    console.log(`  Total Hybrid Sovereign Suite:     ${fmt(hybridIpc.totalWall)} [100.0%] (vs Node in-process ${(nTotS.median / hTot).toFixed(2)}x)`);
    console.log(`\nEnd LoadAvg: ${os.loadavg().map((n) => n.toFixed(2)).join(", ")}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  assert.equal(fs.existsSync(tmpDir), false, "Isolated /tmp directory must be 100% cleaned up");
}

await main();
