import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
  type Context,
} from "@earendil-works/pi-ai";
import { createDaemon } from "../../apps/daemon/src/index.ts";
import {
  computeSlicedPairedFlipMetrics,
  type PairedCaseComparison,
  type SlicedPairedFlipSummary,
} from "../../packages/cognition/src/eval-paired-nfr.ts";
import { runS2LiveBenchmark } from "./live-runner.ts";
import {
  apiJson,
  extractLastToolJson,
  runS2ResilienceSuite,
  sha256,
  type BenchmarkDomainKey,
  type BenchmarkTaskResult,
} from "./resilience-suite.ts";

export type { BenchmarkDomainKey, BenchmarkTaskResult };

function findCompactedResultId(ctx: Context): string {
  let rid = "";
  for (const m of ctx.messages) {
    if (m.role !== "toolResult") continue;
    const t = Array.isArray(m.content) ? m.content.map((b) => ("text" in b ? b.text : "")).join("") : String(m.content);
    const mm = /\[compacted tool_result id=(tr_[a-f0-9]+)/.exec(t);
    if (mm) rid = mm[1]!;
  }
  return rid;
}

/**
 * Reproducible Wave S2-W4 Zero-External-CLI 23-Task S2 Benchmark (`F-06.01` + `R1..R8`).
 * Runs N = 23 deterministic tasks (5 Writer, 5 Shop Owner, 5 Developer, 8 Resilience/Hot-Reload)
 * against real Daemon + Ring-0 + Ring-1 VM + S2ExecutorAdapter + PlainFolderPort + NoteStore + bwrap
 * with ALL 4 external CLI harnesses (`codex`, `claude`, `pi`, `acp`) disabled (`501`)!
 */
const SINGLE_PERIOD_EXCEPTION_TASK_IDS = new Set([
  "W5",
  "S4",
  "S5",
  "D3",
  "R1",
  "R2",
  "R3",
  "R4",
  "R7",
  "R8",
]);

export function buildS2BenchmarkPairedFlipSummary(
  results: readonly BenchmarkTaskResult[],
  baselineOutcomes?: ReadonlyMap<string, boolean> | Readonly<Record<string, boolean>>,
): SlicedPairedFlipSummary & { readonly hasBaseline: boolean } {
  const hasBaseline = Boolean(
    baselineOutcomes &&
      (baselineOutcomes instanceof Map
        ? baselineOutcomes.size > 0
        : Object.keys(baselineOutcomes).length > 0),
  );
  const getBaseline = (id: string): boolean => {
    if (!baselineOutcomes) return false;
    if (baselineOutcomes instanceof Map) return baselineOutcomes.get(id) ?? false;
    return Boolean((baselineOutcomes as Readonly<Record<string, boolean>>)[id]);
  };
  const cases: PairedCaseComparison[] = results.map((r) => ({
    caseId: r.id,
    profile: r.domain,
    temporalSlice: SINGLE_PERIOD_EXCEPTION_TASK_IDS.has(r.id) ? "single_period_exception" : "long_term_preference",
    baselinePassed: getBaseline(r.id),
    candidatePassed: r.passed,
    detail: r.detail,
  }));
  const summary = computeSlicedPairedFlipMetrics(cases, { label: "v0.5-s2-benchmark" });
  if (!hasBaseline) {
    return {
      ...summary,
      hasBaseline: false,
      oneLineSummary: `v0.5-s2-benchmark: NO_BASELINE (Pass=${summary.overall.candidatePassed}/${summary.overall.totalCases}; pass --baseline <path> to compute real Fixes/Breaks/NFR)`,
    };
  }
  return { ...summary, hasBaseline: true };
}

function loadBaselineOutcomesFile(filePath: string): Record<string, boolean> {
  const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>;
    if (Array.isArray(obj.results)) {
      const out: Record<string, boolean> = {};
      for (const item of obj.results) {
        if (item && typeof item === "object" && typeof (item as { id?: unknown }).id === "string") {
          out[(item as { id: string }).id] = Boolean((item as { passed?: unknown }).passed);
        }
      }
      return out;
    }
    const out: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(obj)) {
      if (typeof v === "boolean") out[k] = v;
    }
    return out;
  }
  throw new Error(`Invalid baseline JSON file: ${filePath}`);
}

export async function runS2ThreeDomainBenchmark(opts?: {
  baselineOutcomes?: ReadonlyMap<string, boolean> | Readonly<Record<string, boolean>>;
}): Promise<{
  results: BenchmarkTaskResult[];
  overallPassRate: number;
  shopArithmeticPassRate: number;
  resiliencePassRate: number;
  passedGate: boolean;
  pairedFlipSummary: SlicedPairedFlipSummary & { readonly hasBaseline: boolean };
}> {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-s2-bench-data-"));
  const writerDir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-s2-bench-writer-"));
  const shopDir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-s2-bench-shop-"));
  const devDir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-s2-bench-dev-"));

  // Seed Writer fixtures
  fs.writeFileSync(path.join(writerDir, "chapter1.md"), "# Chapter 1\nThe lighthouse keeper recorded fog every dawn.\n", "utf8");
  fs.writeFileSync(path.join(writerDir, "chapter2.md"), "# Chapter 2\nFog rolled over the harbor before noon.\n", "utf8");
  fs.writeFileSync(
    path.join(writerDir, "archive_notes.txt"),
    Array.from({ length: 120 }, (_, i) =>
      i === 66 ? `note ${i}: KEY_CITATION_ARCH_771 ${"X".repeat(70)}` : `note ${i}: background paragraph ${"Y".repeat(70)}`,
    ).join("\n"),
    "utf8",
  );

  // Seed Shop Owner fixtures
  fs.writeFileSync(path.join(shopDir, "sales_oct.csv"), "item,qty,unit_price,unit_cost\nEspresso,140,4.50,1.10\nMatcha,85,5.25,1.65\nCroissant,110,3.80,1.20\n", "utf8");
  fs.writeFileSync(path.join(shopDir, "inventory.csv"), "sku,stock,min_stock,pack_cost\nBEANS-1KG,4,12,24.50\nOAT-MILK,9,15,3.20\nCUPS-100,20,10,8.00\n", "utf8");
  fs.writeFileSync(path.join(shopDir, "pos_vs_bank.csv"), "receipt,pos_cents,bank_cents\nR101,1250,1250\nR102,4380,4380\nR103,2990,2690\nR104,1800,1800\n", "utf8");
  fs.writeFileSync(path.join(shopDir, "shifts.json"), JSON.stringify([{ name: "Lin", hours: 44, rate: 22 }, { name: "Mei", hours: 38, rate: 20 }, { name: "Kai", hours: 42, rate: 25 }]), "utf8");

  // Seed Developer fixtures
  fs.writeFileSync(path.join(devDir, "math.mjs"), "export function sumTax(a, b) { return a - b; }\n", "utf8");
  fs.writeFileSync(path.join(devDir, "math.test.mjs"), "import assert from 'node:assert/strict'; import { sumTax } from './math.mjs'; assert.equal(sumTax(10, 2), 12); console.log('DEV_TEST_PASS');\n", "utf8");
  fs.writeFileSync(path.join(devDir, "config.json"), JSON.stringify({ port: 8080, retries: 3 }), "utf8");
  fs.writeFileSync(
    path.join(devDir, "app.log"),
    Array.from({ length: 120 }, (_, i) =>
      i === 88 ? `ERROR trace_id=ERR-9081 timeout on replica-2 ${"Z".repeat(60)}` : `INFO line=${i} ok ${"W".repeat(60)}`,
    ).join("\n"),
    "utf8",
  );

  let scriptHandler: ((ctx: Context) => ReturnType<typeof fauxAssistantMessage>) | null = null;
  const faux = fauxProvider({
    provider: "faux-bench",
    tokensPerSecond: 1_000_000,
    models: [{ id: "s2-bench", name: "s2-bench", contextWindow: 128_000, maxTokens: 4096, reasoning: false, cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0.1 } }],
  });
  faux.setResponses(Array.from({ length: 120 }, () => (ctx: Context) => scriptHandler!(ctx)));

  const models = createModels();
  models.setProvider(faux.provider);
  const daemon = await createDaemon({
    dataDir,
    port: 0,
    models,
    defaultModel: { provider: "faux-bench", modelId: "s2-bench" },
    disableExternalHarnesses: true,
  });
  const tok = daemon.authToken!;
  const results: BenchmarkTaskResult[] = [];

  try {
    const spWriter = (await apiJson(daemon.url, tok, "POST", "/api/spaces", { name: "Writer", mountedFolders: [writerDir] })).json.space as { id: string };
    const spShop = (await apiJson(daemon.url, tok, "POST", "/api/spaces", { name: "Shop", mountedFolders: [shopDir] })).json.space as { id: string };
    const spDev = (
      await apiJson(daemon.url, tok, "POST", "/api/spaces", {
        name: "Developer",
        mountedFolders: [devDir],
        capabilities: {
          verificationRecipes: [{
            id: "dev_unit", label: "Unit Check", kind: "sandbox_command",
            commandArgv: [fs.realpathSync(process.execPath), path.join(devDir, "math.test.mjs")],
            requireHardSandbox: true, timeoutMs: 5000,
          }],
        },
      })
    ).json.space as { id: string };

    for (const cli of ["codex", "claude", "pi", "acp"]) {
      const blocked = await apiJson(daemon.url, tok, "POST", "/api/runtime/turn", { spaceId: spDev.id, prompt: "probe", harness: cli });
      assert.equal(blocked.status, 501, `Benchmark requires external CLI '${cli}' disabled`);
    }

    const writerNote = (await apiJson(daemon.url, tok, "POST", `/api/spaces/${spWriter.id}/notes`, { title: "Outline", markdown: "# Outline\n\nHuman premise." })).json.note as { id: string; revision: number };
    const shopNote = (await apiJson(daemon.url, tok, "POST", `/api/spaces/${spShop.id}/notes`, { title: "Ledger", markdown: "# Daily Ledger\n\nOpening balance." })).json.note as { id: string; revision: number };
    const devNote = (await apiJson(daemon.url, tok, "POST", `/api/spaces/${spDev.id}/notes`, { title: "Changelog", markdown: "# Changelog\n\nInitial." })).json.note as { id: string; revision: number };

    const runTurn = async (spaceId: string, prompt: string, handler: (step: number, ctx: Context) => ReturnType<typeof fauxAssistantMessage>) => {
      let step = 0;
      scriptHandler = (ctx) => handler(step++, ctx);
      const res = await apiJson(daemon.url, tok, "POST", "/api/runtime/turn", { spaceId, prompt, explicitWeight: "heavyweight" });
      assert.equal(res.status, 200);
      assert.equal(res.json.executedHarness, "s2");
      return res.json;
    };

    // === 5 WRITER TASKS (W1..W5) ===
    {
      const out = await runTurn(spWriter.id, "Find fog motif across chapters", (s, ctx) => {
        if (s === 0) return fauxAssistantMessage([fauxToolCall("doc_catalog", {}), fauxToolCall("doc_search", { query: "fog", sources: ["files"] })], { stopReason: "toolUse" });
        const hits = (extractLastToolJson(ctx).files as Array<{ path: string }>) ?? [];
        return fauxAssistantMessage([fauxText(`Found fog in ${hits.length} chapters`)]);
      });
      results.push({ id: "W1", domain: "writer", title: "Catalog & motif search", passed: String(out.replyText).includes("2 chapters"), detail: String(out.replyText) });
    }
    {
      const out = await runTurn(spWriter.id, "Summarize chapter 1 into Outline note", (s) => {
        if (s === 0) return fauxAssistantMessage([fauxToolCall("doc_read_window", { targetKind: "file", path: "chapter1.md" })], { stopReason: "toolUse" });
        if (s === 1) return fauxAssistantMessage([fauxToolCall("note_patch_blocks", { noteId: writerNote.id, baseRevision: daemon.noteStore.getNote(writerNote.id)!.revision, operations: [{ op: "insert", kind: "paragraph", content: "Ch1 summary: lighthouse dawn fog." }] })], { stopReason: "toolUse" });
        return fauxAssistantMessage([fauxText("Outline updated.")]);
      });
      const ok = daemon.noteStore.getNote(writerNote.id)!.blocks.some((b) => b.content.includes("lighthouse dawn fog"));
      results.push({ id: "W2", domain: "writer", title: "Chapter read + Dynamic Note patch", passed: ok, detail: String(out.replyText) });
    }
    {
      const ch1Sha = sha256(fs.readFileSync(path.join(writerDir, "chapter1.md"), "utf8"));
      const ch2Sha = sha256(fs.readFileSync(path.join(writerDir, "chapter2.md"), "utf8"));
      const curNote = daemon.noteStore.getNote(writerNote.id)!;
      const out = await runTurn(spWriter.id, "Rename fog to mist across chapters and outline", (s) => {
        if (s === 0) {
          return fauxAssistantMessage([fauxToolCall("files_patch_batch", {
            summary: "Standardize motif to mist",
            files: [
              { path: "chapter1.md", newContent: "# Chapter 1\nThe lighthouse keeper recorded mist every dawn.\n", expectedPreState: { existed: true, sha256: ch1Sha } },
              { path: "chapter2.md", newContent: "# Chapter 2\nMist rolled over the harbor before noon.\n", expectedPreState: { existed: true, sha256: ch2Sha } },
            ],
            notes: [{ noteId: writerNote.id, baseRevision: curNote.revision, operations: [{ op: "insert", kind: "paragraph", content: "Motif standardized to mist." }] }],
          })], { stopReason: "toolUse" });
        }
        return fauxAssistantMessage([fauxText("Staged.")]);
      });
      const resumed = await apiJson(daemon.url, tok, "POST", `/api/spaces/${spWriter.id}/s2/fibers/${String(out.suspendedFiberId)}/resume`, { approved: true });
      const ok = resumed.status === 200 && fs.readFileSync(path.join(writerDir, "chapter2.md"), "utf8").includes("Mist");
      results.push({ id: "W3", domain: "writer", title: "Atomic 2-chapter + note co-edit", passed: ok, detail: `resume=${resumed.status}` });
    }
    {
      let rid = "";
      const out = await runTurn(spWriter.id, "Read archive_notes and recall exact citation after folding", (s, ctx) => {
        rid = findCompactedResultId(ctx) || rid;
        if (s < 4) return fauxAssistantMessage([fauxToolCall("doc_read_window", { targetKind: "file", path: "archive_notes.txt", startLine: 1, maxLines: 120 })], { stopReason: "toolUse" });
        if (s === 4 && rid) return fauxAssistantMessage([fauxToolCall("recall_evidence", { resultId: rid, unit: "chars", offset: 0, limit: 20000 })], { stopReason: "toolUse" });
        const found = String(extractLastToolJson(ctx).content ?? "").includes("KEY_CITATION_ARCH_771");
        return fauxAssistantMessage([fauxText(found ? "Recalled KEY_CITATION_ARCH_771" : "Missing")]);
      });
      results.push({ id: "W4", domain: "writer", title: "Lossless evidence recall after fold", passed: String(out.replyText).includes("KEY_CITATION_ARCH_771"), detail: String(out.replyText) });
    }
    {
      const n = daemon.noteStore.getNote(writerNote.id)!;
      const humanBlk = n.blocks.find((b) => b.author === "user")!;
      const out = await runTurn(spWriter.id, "Attempt to edit human premise safely", (s) => {
        if (s === 0) return fauxAssistantMessage([fauxToolCall("note_patch_blocks", { noteId: writerNote.id, baseRevision: n.revision, operations: [{ op: "update", blockId: humanBlk.id, content: "Overwrite attempt" }] })], { stopReason: "toolUse" });
        if (s === 1) return fauxAssistantMessage([fauxToolCall("note_patch_blocks", { noteId: writerNote.id, baseRevision: n.revision, operations: [{ op: "insert", kind: "paragraph", content: "Silan suggestion block" }] })], { stopReason: "toolUse" });
        return fauxAssistantMessage([fauxText("Preserved human block and added suggestion.")]);
      });
      const after = daemon.noteStore.getNote(writerNote.id)!;
      const ok = after.blocks.find((b) => b.id === humanBlk.id)!.content === humanBlk.content && after.blocks.some((b) => b.content === "Silan suggestion block");
      results.push({ id: "W5", domain: "writer", title: "Human-block guard + safe adaptation", passed: ok, detail: String(out.replyText) });
    }

    // === 5 SHOP OWNER TASKS (S1..S5 — 100% deterministic bwrap sandbox_compute arithmetic!) ===
    {
      let computed = "";
      await runTurn(spShop.id, "Compute October revenue and net profit", (s, ctx) => {
        if (s === 0) return fauxAssistantMessage([fauxToolCall("doc_read_window", { targetKind: "file", path: "sales_oct.csv" })], { stopReason: "toolUse" });
        if (s === 1) {
          const csvText = String(extractLastToolJson(ctx).content ?? "");
          const code = `const rows=${JSON.stringify(csvText)}.trim().split("\\n").slice(1); let rev=0,cost=0; for(const r of rows){const [,q,p,c]=r.split(","); rev+=Math.round(+q*+p*100); cost+=Math.round(+q*+c*100);} console.log(JSON.stringify({revCents:rev,costCents:cost,netCents:rev-cost}));`;
          return fauxAssistantMessage([fauxToolCall("sandbox_compute", { language: "node", code })], { stopReason: "toolUse" });
        }
        computed = String(extractLastToolJson(ctx).stdout ?? "").trim();
        return fauxAssistantMessage([fauxText(`Computed ${computed}`)]);
      });
      const parsed = JSON.parse(computed || "{}") as { revCents?: number; netCents?: number };
      const ok = parsed.revCents === 149425 && parsed.netCents === 106800;
      results.push({ id: "S1", domain: "shop_owner", title: "CSV sales & margin arithmetic", passed: ok, arithmeticVerified: ok, detail: computed });
    }
    {
      let computed = "";
      await runTurn(spShop.id, "Calculate reorder cost from inventory.csv", (s, ctx) => {
        if (s === 0) return fauxAssistantMessage([fauxToolCall("doc_read_window", { targetKind: "file", path: "inventory.csv" })], { stopReason: "toolUse" });
        if (s === 1) {
          const invText = String(extractLastToolJson(ctx).content ?? "");
          const code = `const rows=${JSON.stringify(invText)}.trim().split("\\n").slice(1); let total=0; for(const r of rows){const [,st,min,pc]=r.split(","); const need=Math.max(0,+min-+st); total+=Math.round(need*+pc*100);} console.log(JSON.stringify({reorderCents:total}));`;
          return fauxAssistantMessage([fauxToolCall("sandbox_compute", { language: "node", code })], { stopReason: "toolUse" });
        }
        computed = String(extractLastToolJson(ctx).stdout ?? "").trim();
        return fauxAssistantMessage([fauxText(`Reorder ${computed}`)]);
      });
      const ok = JSON.parse(computed || "{}").reorderCents === 21520;
      results.push({ id: "S2", domain: "shop_owner", title: "Inventory reorder math", passed: ok, arithmeticVerified: ok, detail: computed });
    }
    {
      let computed = "";
      const out = await runTurn(spShop.id, "Compute bulk invoice and write summary + ledger note", (s, ctx) => {
        if (s === 0) return fauxAssistantMessage([fauxToolCall("sandbox_compute", { language: "node", code: "const sub=50000; const disc=Math.round(sub*0.1); const tax=Math.round((sub-disc)*0.08); console.log(JSON.stringify({totalCents:sub-disc+tax}));" })], { stopReason: "toolUse" });
        if (s === 1) {
          computed = String(extractLastToolJson(ctx).stdout ?? "").trim();
          return fauxAssistantMessage([fauxToolCall("files_patch_batch", {
            summary: "Write invoice summary + ledger entry",
            files: [{ path: "invoice_summary.md", newContent: `Invoice Total: $486.00 (${computed})\n`, expectedPreState: { existed: false, sha256: null } }],
            notes: [{ noteId: shopNote.id, baseRevision: daemon.noteStore.getNote(shopNote.id)!.revision, operations: [{ op: "insert", kind: "paragraph", content: "Invoice total: $486.00" }] }],
          })], { stopReason: "toolUse" });
        }
        return fauxAssistantMessage([fauxText("Staged invoice.")]);
      });
      const resumed = await apiJson(daemon.url, tok, "POST", `/api/spaces/${spShop.id}/s2/fibers/${String(out.suspendedFiberId)}/resume`, { approved: true });
      const ok = JSON.parse(computed || "{}").totalCents === 48600 && resumed.status === 200 && fs.existsSync(path.join(shopDir, "invoice_summary.md"));
      results.push({ id: "S3", domain: "shop_owner", title: "Invoice math + co-edit summary/ledger", passed: ok, arithmeticVerified: ok, detail: computed });
    }
    {
      let computed = "";
      await runTurn(spShop.id, "Reconcile POS and bank deposits", (s, ctx) => {
        if (s === 0) return fauxAssistantMessage([fauxToolCall("doc_read_window", { targetKind: "file", path: "pos_vs_bank.csv" })], { stopReason: "toolUse" });
        if (s === 1) {
          const csv = String(extractLastToolJson(ctx).content ?? "");
          const code = `const rows=${JSON.stringify(csv)}.trim().split("\\n").slice(1); const bad=rows.map(r=>r.split(",")).filter(([,p,b])=>+p!==+b).map(([id,p,b])=>({id,diff:+p-+b})); console.log(JSON.stringify(bad));`;
          return fauxAssistantMessage([fauxToolCall("sandbox_compute", { language: "node", code })], { stopReason: "toolUse" });
        }
        computed = String(extractLastToolJson(ctx).stdout ?? "").trim();
        return fauxAssistantMessage([fauxText(`Discrepancy ${computed}`)]);
      });
      const arr = JSON.parse(computed || "[]") as Array<{ id: string; diff: number }>;
      const ok = arr.length === 1 && arr[0]!.id === "R103" && arr[0]!.diff === 300;
      results.push({ id: "S4", domain: "shop_owner", title: "POS vs bank discrepancy pinpointing", passed: ok, arithmeticVerified: ok, detail: computed });
    }
    {
      let computed = "";
      const out = await runTurn(spShop.id, "Calculate weekly payroll and request confirmation", (s, ctx) => {
        if (s === 0) return fauxAssistantMessage([fauxToolCall("doc_read_window", { targetKind: "file", path: "shifts.json" })], { stopReason: "toolUse" });
        if (s === 1) {
          const rawJson = String(extractLastToolJson(ctx).content ?? "[]");
          const code = `const list=${rawJson}; let cents=0; for(const e of list){const reg=Math.min(40,e.hours); const ot=Math.max(0,e.hours-40); cents+=Math.round((reg*e.rate + ot*e.rate*1.5)*100);} console.log(JSON.stringify({payrollCents:cents}));`;
          return fauxAssistantMessage([fauxToolCall("sandbox_compute", { language: "node", code })], { stopReason: "toolUse" });
        }
        if (s === 2) {
          computed = String(extractLastToolJson(ctx).stdout ?? "").trim();
          return fauxAssistantMessage([fauxToolCall("request_confirmation", { summary: `Approve weekly payroll ${computed}` })], { stopReason: "toolUse" });
        }
        return fauxAssistantMessage([fauxText("Paused.")]);
      });
      const ok = JSON.parse(computed || "{}").payrollCents === 284700 && Boolean(out.suspendedFiberId);
      results.push({ id: "S5", domain: "shop_owner", title: "Payroll overtime math + confirmation card", passed: ok, arithmeticVerified: ok, detail: computed });
    }

    // === 5 DEVELOPER TASKS (D1..D5) ===
    {
      let recipeOut: Record<string, unknown> = {};
      await runTurn(spDev.id, "Inspect repo and run unit verification", (s, ctx) => {
        if (s === 0) return fauxAssistantMessage([fauxToolCall("doc_catalog", {}), fauxToolCall("verify_recipe", { recipeId: "dev_unit" })], { stopReason: "toolUse" });
        recipeOut = extractLastToolJson(ctx);
        return fauxAssistantMessage([fauxText(`Verify passed=${String(recipeOut.passed)}`)]);
      });
      const ok = recipeOut.passed === false && typeof recipeOut.harnessClosureHash === "string" && (recipeOut.harnessClosureHash as string).length === 64;
      results.push({ id: "D1", domain: "developer", title: "Reproduce failure via verify_recipe + hash", passed: ok, detail: `passed=${String(recipeOut.passed)}` });
    }
    {
      const preSha = sha256(fs.readFileSync(path.join(devDir, "math.mjs"), "utf8"));
      const stageOut = await runTurn(spDev.id, "Fix sumTax bug in math.mjs", (s) => {
        if (s === 0) {
          return fauxAssistantMessage([fauxToolCall("files_patch_batch", {
            summary: "Fix sumTax addition",
            files: [{ path: "math.mjs", newContent: "export function sumTax(a, b) { return a + b; }\n", expectedPreState: { existed: true, sha256: preSha } }],
            notes: [],
          })], { stopReason: "toolUse" });
        }
        return fauxAssistantMessage([fauxText("Staged fix.")]);
      });
      const resumed = await apiJson(daemon.url, tok, "POST", `/api/spaces/${spDev.id}/s2/fibers/${String(stageOut.suspendedFiberId)}/resume`, { approved: true });
      let verifyPassed = false;
      await runTurn(spDev.id, "Re-run verification recipe", (s, ctx) => {
        if (s === 0) return fauxAssistantMessage([fauxToolCall("verify_recipe", { recipeId: "dev_unit" })], { stopReason: "toolUse" });
        verifyPassed = extractLastToolJson(ctx).passed === true;
        return fauxAssistantMessage([fauxText(`Verify=${verifyPassed}`)]);
      });
      results.push({ id: "D2", domain: "developer", title: "Atomic patch + verify_recipe pass", passed: resumed.status === 200 && verifyPassed, detail: `verifyPassed=${verifyPassed}` });
    }
    {
      let sawError = false;
      const out = await runTurn(spDev.id, "Safely update config.json with pre-state guard", (s, ctx) => {
        if (s === 0) return fauxAssistantMessage([fauxToolCall("files_patch_batch", { summary: "Stale attempt", files: [{ path: "config.json", newContent: '{"port":9090,"retries":5}\n', expectedPreState: { existed: true, sha256: "0".repeat(64) } }], notes: [] })], { stopReason: "toolUse" });
        if (s === 1) {
          sawError = String(extractLastToolJson(ctx).error ?? "").includes("PreStateMismatch");
          return fauxAssistantMessage([fauxToolCall("doc_read_window", { targetKind: "file", path: "config.json" })], { stopReason: "toolUse" });
        }
        if (s === 2) {
          const freshSha = String(extractLastToolJson(ctx).sha256 ?? "");
          return fauxAssistantMessage([fauxToolCall("files_patch_batch", { summary: "Fresh config update", files: [{ path: "config.json", newContent: '{"port":9090,"retries":5}\n', expectedPreState: { existed: true, sha256: freshSha } }], notes: [] })], { stopReason: "toolUse" });
        }
        return fauxAssistantMessage([fauxText("Re-staged cleanly.")]);
      });
      results.push({ id: "D3", domain: "developer", title: "Stale expectedPreState guard + recovery", passed: sawError && Boolean(out.suspendedFiberId), detail: `sawError=${sawError}` });
    }
    {
      let rid = "";
      const out = await runTurn(spDev.id, "Locate ERR-9081 across log chunks", (s, ctx) => {
        rid = findCompactedResultId(ctx) || rid;
        if (s < 4) return fauxAssistantMessage([fauxToolCall("doc_read_window", { targetKind: "file", path: "app.log", startLine: 1, maxLines: 120 })], { stopReason: "toolUse" });
        if (s === 4 && rid) return fauxAssistantMessage([fauxToolCall("recall_evidence", { resultId: rid, unit: "chars", offset: 0, limit: 20000 })], { stopReason: "toolUse" });
        const found = String(extractLastToolJson(ctx).content ?? "").includes("ERR-9081");
        return fauxAssistantMessage([fauxText(found ? "Found ERR-9081" : "Not found")]);
      });
      results.push({ id: "D4", domain: "developer", title: "Multi-step log triage + lossless recall", passed: String(out.replyText).includes("ERR-9081"), detail: String(out.replyText) });
    }
    {
      let validConfig = false;
      await runTurn(spDev.id, "Validate config.json in sandbox and record in Changelog", (s, ctx) => {
        if (s === 0) return fauxAssistantMessage([fauxToolCall("doc_read_window", { targetKind: "file", path: "config.json" })], { stopReason: "toolUse" });
        if (s === 1) {
          const raw = String(extractLastToolJson(ctx).content ?? "{}");
          return fauxAssistantMessage([fauxToolCall("sandbox_compute", { language: "node", code: `const c=${raw}; console.log(JSON.stringify({valid: Number.isInteger(c.port) && c.retries > 0}));` })], { stopReason: "toolUse" });
        }
        if (s === 2) {
          validConfig = JSON.parse(String(extractLastToolJson(ctx).stdout ?? "{}")).valid === true;
          return fauxAssistantMessage([fauxToolCall("note_patch_blocks", { noteId: devNote.id, baseRevision: daemon.noteStore.getNote(devNote.id)!.revision, operations: [{ op: "insert", kind: "paragraph", content: "Config validated & sumTax fixed." }] })], { stopReason: "toolUse" });
        }
        return fauxAssistantMessage([fauxText("Changelog updated.")]);
      });
      const ok = validConfig && daemon.noteStore.getNote(devNote.id)!.blocks.some((b) => b.content.includes("sumTax fixed"));
      results.push({ id: "D5", domain: "developer", title: "Sandbox validation + Changelog update", passed: ok, detail: `validConfig=${validConfig}` });
    }
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(writerDir, { recursive: true, force: true });
    fs.rmSync(shopDir, { recursive: true, force: true });
    fs.rmSync(devDir, { recursive: true, force: true });
  }

  // === 8 RESILIENCE & HOT-RELOAD TASKS (R1..R8) ===
  results.push(...(await runS2ResilienceSuite()));

  const byDomain = (d: BenchmarkDomainKey) => results.filter((r) => r.domain === d);
  const writerPassed = byDomain("writer").filter((r) => r.passed).length;
  const shopPassed = byDomain("shop_owner").filter((r) => r.passed).length;
  const devPassed = byDomain("developer").filter((r) => r.passed).length;
  const resiliencePassed = byDomain("resilience").filter((r) => r.passed).length;
  const totalPassed = results.filter((r) => r.passed).length;
  const shopArithPassed = byDomain("shop_owner").filter((r) => r.arithmeticVerified).length;

  const overallPassRate = totalPassed / results.length;
  const shopArithmeticPassRate = shopArithPassed / byDomain("shop_owner").length;
  const resiliencePassRate = resiliencePassed / byDomain("resilience").length;
  const passedGate =
    writerPassed >= 4 &&
    shopPassed >= 4 &&
    devPassed >= 4 &&
    resiliencePassed === 8 &&
    shopArithPassed === 5 &&
    totalPassed >= 20;

  const pairedFlipSummary = buildS2BenchmarkPairedFlipSummary(results, opts?.baselineOutcomes);
  return { results, overallPassRate, shopArithmeticPassRate, resiliencePassRate, passedGate, pairedFlipSummary };
}

function parseCliArgs(argv: readonly string[]): {
  live: boolean;
  provider: string;
  modelId: string;
  maxCostUsd: number;
  baseUrl?: string;
  baselinePath?: string;
} {
  let live = false;
  let provider = "openai";
  let modelId = "gpt-4o-mini";
  let maxCostUsd = 2;
  let baseUrl: string | undefined;
  let baselinePath: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--live") {
      live = true;
    } else if (arg === "--provider" && argv[i + 1]) {
      provider = argv[++i]!;
    } else if (arg.startsWith("--provider=")) {
      provider = arg.slice("--provider=".length);
    } else if ((arg === "--model" || arg === "--model-id") && argv[i + 1]) {
      modelId = argv[++i]!;
    } else if (arg.startsWith("--model=")) {
      modelId = arg.slice("--model=".length);
    } else if (arg === "--max-cost-usd" && argv[i + 1]) {
      maxCostUsd = Number(argv[++i]!);
    } else if (arg.startsWith("--max-cost-usd=")) {
      maxCostUsd = Number(arg.slice("--max-cost-usd=".length));
    } else if (arg === "--base-url" && argv[i + 1]) {
      baseUrl = argv[++i]!;
    } else if (arg.startsWith("--base-url=")) {
      baseUrl = arg.slice("--base-url=".length);
    } else if (arg === "--baseline" && argv[i + 1]) {
      baselinePath = argv[++i]!;
    } else if (arg.startsWith("--baseline=")) {
      baselinePath = arg.slice("--baseline=".length);
    }
  }
  return { live, provider, modelId, maxCostUsd, baseUrl, baselinePath };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const cli = parseCliArgs(process.argv.slice(2));
  if (cli.live) {
    const liveRes = await runS2LiveBenchmark({
      provider: cli.provider,
      modelId: cli.modelId,
      maxCostUsd: cli.maxCostUsd,
      baseUrl: cli.baseUrl,
    });
    console.log(liveRes.markdown);
    process.exit(liveRes.exitCode);
  }

  const baselineOutcomes = cli.baselinePath ? loadBaselineOutcomesFile(cli.baselinePath) : undefined;
  const report = await runS2ThreeDomainBenchmark({ baselineOutcomes });
  const passedCount = report.results.filter((r) => r.passed).length;
  console.log("# Silan v0.5 Wave S2-W4 Zero-CLI 23-Task S2 Benchmark (`F-06.01` + `R1..R8`)\n");
  console.log("- **External CLIs (`codex`/`claude`/`pi`/`acp`)**: `0` active (all verified 501-blocked)");
  console.log(`- **Overall Completion**: **${passedCount}/${report.results.length}** (${(report.overallPassRate * 100).toFixed(1)}% · bar >= 20/23)`);
  console.log(`- **Shop Owner Arithmetic Determinism (real \`bwrap\` \`sandbox_compute\`)**: **${(report.shopArithmeticPassRate * 100).toFixed(1)}%** (bar = 100%)`);
  console.log(`- **Resilience & Hot-Reload Gate (\`R1..R8\`)**: **${(report.resiliencePassRate * 100).toFixed(1)}%** (bar = 100%)`);
  console.log(`- **Paired Flip Summary**: ${report.pairedFlipSummary.oneLineSummary}`);
  console.log(`- **Gate Verdict**: **${report.passedGate ? "PASS" : "FAIL"}**\n`);
  console.log("| ID | Domain | Task | Status | Detail |");
  console.log("| :--- | :--- | :--- | :---: | :--- |");
  for (const r of report.results) {
    console.log(`| ${r.id} | ${r.domain} | ${r.title} | ${r.passed ? "PASS" : "FAIL"} | ${r.detail.slice(0, 70)} |`);
  }
  if (!report.passedGate) process.exit(1);
}
