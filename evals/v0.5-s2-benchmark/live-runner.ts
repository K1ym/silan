import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createDaemon } from "../../apps/daemon/src/index.ts";
import { apiJson, generateTenMbLedgerCsv } from "./resilience-suite.ts";

export interface LiveBenchmarkOptions {
  provider: string;
  modelId: string;
  maxCostUsd: number;
  apiKey?: string;
  baseUrl?: string;
}

export interface LiveBenchmarkResult {
  ok: boolean;
  exitCode: number;
  markdown: string;
}

interface LiveTaskReport {
  id: string;
  domain: "routing" | "writer" | "shop_owner" | "developer";
  title: string;
  passed: boolean;
  arithmeticVerified?: boolean;
  latencyMs: number;
  detail: string;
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

function resolveLiveApiKey(provider: string, explicitKey?: string): { apiKey: string | null; envNames: string[] } {
  const envNames = envCandidatesForProvider(provider);
  if (explicitKey?.trim()) return { apiKey: explicitKey.trim(), envNames };
  for (const name of envNames) {
    const val = process.env[name]?.trim();
    if (val) return { apiKey: val, envNames };
  }
  return { apiKey: null, envNames };
}

function canonicalVaultSecretName(provider: string): string {
  const lower = provider.trim().toLowerCase();
  return lower === "gemini" || lower === "google" ? "GEMINI_API_KEY" : (envCandidatesForProvider(provider)[0] ?? "OPENAI_API_KEY");
}

function stripNumericFormatting(text: string): string {
  return text.replace(/(?<=\d)[,_](?=\d)/g, "");
}

async function runTurnWithAutoApprove(
  baseUrl: string, token: string, spaceId: string, prompt: string, extraBody: Record<string, unknown> = {},
): Promise<{ ok: boolean; json: Record<string, unknown>; approvals: number; toolNames: string[] }> {
  const res = await apiJson(baseUrl, token, "POST", "/api/runtime/turn", { spaceId, prompt, ...extraBody });
  if (res.status !== 200) return { ok: false, json: res.json, approvals: 0, toolNames: [] };
  const toolNames: string[] = [];
  const collectTools = (obj: Record<string, unknown>) => {
    for (const tc of ((obj.s2Trace as { toolCalls?: Array<{ toolName: string }> } | undefined)?.toolCalls ?? [])) {
      toolNames.push(tc.toolName);
    }
  };
  let cur = res.json;
  let approvals = 0;
  collectTools(cur);
  while (typeof cur.suspendedFiberId === "string" && cur.suspendedFiberId.length > 0 && approvals < 3) {
    approvals += 1;
    const resumed = await apiJson(baseUrl, token, "POST", `/api/spaces/${spaceId}/s2/fibers/${cur.suspendedFiberId}/resume`, {
      approved: true, continueRun: true,
    });
    if (resumed.status !== 200) return { ok: false, json: resumed.json, approvals, toolNames };
    cur = resumed.json;
    collectTools(cur);
  }
  return { ok: true, json: cur, approvals, toolNames };
}

/**
 * Live Real-LLM S2 Benchmark Runner (`--live`, Wave S2-W4).
 * Strictly fail-closed when no real API key is configured (ZERO mock fallback).
 */
export async function runS2LiveBenchmark(opts: LiveBenchmarkOptions): Promise<LiveBenchmarkResult> {
  const rawProvider = opts.provider.trim();
  const modelId = opts.modelId.trim();
  const maxCostUsd = Number.isFinite(opts.maxCostUsd) && opts.maxCostUsd > 0 ? opts.maxCostUsd : 2;
  const { apiKey, envNames } = resolveLiveApiKey(rawProvider, opts.apiKey);

  if (!apiKey) {
    const markdown = [
      "# Silan S2 Live LLM Benchmark (`--live`)",
      "",
      `- **Status**: **LIVE_BENCHMARK_FAILED: missing API key for provider '${rawProvider}'**`,
      `- **Model**: \`${rawProvider}/${modelId}\``,
      `- **Budget Cap**: \`$${maxCostUsd.toFixed(2)}\``,
      `- **How to Run**: export \`${envNames.join(" or ")}\` (never commit keys!) and re-run:`,
      `  \`node evals/v0.5-s2-benchmark/run.ts --live --provider ${rawProvider} --model ${modelId} --max-cost-usd ${maxCostUsd}\``,
      "- **Gate Verdict**: **FAIL** (fail-closed — zero mock fallback)",
    ].join("\n");
    return { ok: false, exitCode: 1, markdown };
  }

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-s2-live-data-"));
  const writerDir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-s2-live-writer-"));
  const shopDir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-s2-live-shop-"));
  const devDir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-s2-live-dev-"));
  const tempDirs = [dataDir, writerDir, shopDir, devDir];

  // Seed Writer (> 300 lines), Shop Owner (10MB CSV), and Developer (2-file bug + test) fixtures
  const chapterPath = path.join(writerDir, "chapter3.md");
  fs.writeFileSync(
    chapterPath,
    `${Array.from({ length: 320 }, (_, i) =>
      i === 0 ? "# Chapter 3: Harbor Dusk" : i === 144 ? "The old clocktower chimed at dusk." : `Paragraph ${String(i + 1).padStart(3, "0")}: Quiet harbor notes recorded in the logbook.`,
    ).join("\n")}\n`,
    "utf8",
  );
  const ledger = generateTenMbLedgerCsv(path.join(shopDir, "ledger_10mb.csv"));
  fs.writeFileSync(path.join(devDir, "pricing.mjs"), "export function applyDiscount(priceCents, pct) { return priceCents + Math.round((priceCents * pct) / 100); }\n", "utf8");
  fs.writeFileSync(path.join(devDir, "invoice.mjs"), 'import { applyDiscount } from "./pricing.mjs";\nexport function finalTotal(priceCents, pct, shippingCents) { return applyDiscount(priceCents, pct) - shippingCents; }\n', "utf8");
  fs.writeFileSync(path.join(devDir, "invoice.test.mjs"), 'import assert from "node:assert/strict";\nimport { finalTotal } from "./invoice.mjs";\nassert.equal(finalTotal(10000, 10, 500), 9500);\nconsole.log("LIVE_DEV_PASS");\n', "utf8");

  const normalizedProvider = !opts.baseUrl && rawProvider.toLowerCase() === "gemini" ? "google" : rawProvider;
  const startMs = performance.now();
  const daemon = await createDaemon({
    dataDir, port: 0, disableExternalHarnesses: true,
    defaultModel: { provider: normalizedProvider, modelId },
    spendBudget: { dailyLimitUsd: maxCostUsd, perTaskLimitUsd: maxCostUsd },
  });
  const tok = daemon.authToken!;

  try {
    // Store API key in encrypted Vault (0 plaintext echo) and configure custom gateway when baseUrl is set
    let activeProvider = normalizedProvider;
    if (opts.baseUrl) {
      const secretName = "LIVE_BENCH_API_KEY";
      assert.equal((await apiJson(daemon.url, tok, "POST", "/api/secrets", { name: secretName, kind: "api_key", value: apiKey, spaceId: null })).status, 201);
      const lower = rawProvider.toLowerCase();
      const builtins = new Set(daemon.modelPort.listBuiltinProviders().map((p) => p.toLowerCase()));
      activeProvider = builtins.has(lower) || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(lower) ? "live-custom-gw" : lower;
      const gwRes = await apiJson(daemon.url, tok, "PUT", "/api/settings/model", {
        defaultProvider: activeProvider, defaultModelId: modelId, defaultThinkingEffort: "off",
        customGateways: [{
          id: "gw_live_bench", providerId: activeProvider, label: "Live Benchmark Gateway",
          baseUrl: opts.baseUrl, apiFormat: "openai-completions", secretName, models: [{ id: modelId }], enabled: true,
        }],
      });
      assert.equal(gwRes.status, 200, `Failed to configure custom gateway: ${String(gwRes.json.error ?? gwRes.status)}`);
    } else {
      const secretName = canonicalVaultSecretName(normalizedProvider);
      assert.equal((await apiJson(daemon.url, tok, "POST", "/api/secrets", { name: secretName, kind: "api_key", value: apiKey, spaceId: null })).status, 201);
    }

    const spWriter = (await apiJson(daemon.url, tok, "POST", "/api/spaces", { name: "Live Writer", mountedFolders: [writerDir] })).json.space as { id: string };
    const spShop = (await apiJson(daemon.url, tok, "POST", "/api/spaces", { name: "Live Shop", mountedFolders: [shopDir] })).json.space as { id: string };
    const spDev = (await apiJson(daemon.url, tok, "POST", "/api/spaces", {
      name: "Live Developer", mountedFolders: [devDir],
      capabilities: {
        verificationRecipes: [{
          id: "dev_verify", label: "Invoice Unit Test", kind: "sandbox_command",
          commandArgv: [fs.realpathSync(process.execPath), path.join(devDir, "invoice.test.mjs")],
          requireHardSandbox: true, timeoutMs: 10_000,
        }],
      },
    })).json.space as { id: string };

    for (const cli of ["codex", "claude", "pi", "acp"]) {
      const b = await apiJson(daemon.url, tok, "POST", "/api/runtime/turn", { spaceId: spDev.id, prompt: "probe", harness: cli });
      assert.equal(b.status, 501, `Live benchmark requires external CLI '${cli}' disabled`);
    }

    const writerNote = (await apiJson(daemon.url, tok, "POST", `/api/spaces/${spWriter.id}/notes`, {
      title: "Editorial Notes", markdown: "# Editorial Notes\n\nPending chapter 3 polish.",
    })).json.note as { id: string; revision: number };
    const promptBundleHash = String((await apiJson(daemon.url, tok, "GET", "/api/settings/s2-assets")).json.promptBundleHash ?? "unknown");
    const tasks: LiveTaskReport[] = [];

    // L1: Short greeting lightweight routing check
    {
      const t0 = performance.now();
      const res = await apiJson(daemon.url, tok, "POST", "/api/runtime/turn", { spaceId: spWriter.id, prompt: "你好", provider: activeProvider, modelId });
      const sel = (res.json.toolSelection ?? {}) as { estimatedTokens?: number };
      const passed = res.status === 200 && res.json.mode === "model" && res.json.executedHarness === "s2"
        && res.json.turnWeight === "lightweight" && (sel.estimatedTokens ?? 9999) < 1500 && String(res.json.replyText ?? "").trim().length > 0;
      tasks.push({
        id: "L1", domain: "routing", title: "Short greeting lightweight routing", passed,
        latencyMs: Math.round(performance.now() - t0),
        detail: `status=${res.status},weight=${String(res.json.turnWeight)},toolTok=${String(sel.estimatedTokens ?? "?")}`,
      });
    }

    // L2: Writer >300-line chapter local edits patch + Dynamic Note update
    {
      const t0 = performance.now();
      const prompt = `Edit chapter3.md around line 145 via files_patch_batch using local edits (NOT full rewrite): replace "The old clocktower chimed at dusk." with "The old brass lantern glowed at dusk.". Also add a short summary block to Dynamic Note "${writerNote.id}" ("Editorial Notes").`;
      const out = await runTurnWithAutoApprove(daemon.url, tok, spWriter.id, prompt, { provider: activeProvider, modelId });
      const chAfter = fs.readFileSync(chapterPath, "utf8");
      const noteAfter = daemon.noteStore.getNote(writerNote.id)!;
      const lineCount = chAfter.trimEnd().split("\n").length;
      const fileOk = chAfter.includes("The old brass lantern glowed at dusk.") && !chAfter.includes("The old clocktower chimed at dusk.") && lineCount >= 300;
      const noteOk = noteAfter.revision > writerNote.revision;
      tasks.push({
        id: "L2", domain: "writer", title: "Large chapter local edits + note update", passed: out.ok && fileOk && noteOk,
        latencyMs: Math.round(performance.now() - t0),
        detail: `fileOk=${fileOk},lines=${lineCount},noteRev=${noteAfter.revision},approvals=${out.approvals}`,
      });
    }

    // L3: Shop Owner 10MB CSV --ro-bind sandbox_compute exact arithmetic
    {
      const t0 = performance.now();
      const prompt = "Analyze ledger_10mb.csv using sandbox_compute with mountWorkspaceReadOnly: true (read process.env.SILAN_MOUNT_DIR + '/ledger_10mb.csv'). Columns: id,qty,unit_price_cents,unit_cost_cents,memo. Compute exact integer revCents = sum(qty*unit_price_cents), costCents = sum(qty*unit_cost_cents), and netCents = revCents - costCents, and report those exact integers.";
      const out = await runTurnWithAutoApprove(daemon.url, tok, spShop.id, prompt, { provider: activeProvider, modelId });
      const cleanReply = stripNumericFormatting(String(out.json.replyText ?? ""));
      const usedSbx = out.toolNames.includes("sandbox_compute");
      const arithOk = usedSbx && cleanReply.includes(String(ledger.revCents)) && cleanReply.includes(String(ledger.netCents));
      tasks.push({
        id: "L3", domain: "shop_owner", title: "10MB CSV --ro-bind exact arithmetic", passed: out.ok && arithOk,
        arithmeticVerified: arithOk, latencyMs: Math.round(performance.now() - t0),
        detail: `sandbox=${usedSbx},revMatch=${cleanReply.includes(String(ledger.revCents))},netMatch=${cleanReply.includes(String(ledger.netCents))}`,
      });
    }

    // L4: Developer multi-file bugfix + verify_recipe pass
    {
      const t0 = performance.now();
      const prompt = 'Run verify_recipe ("dev_verify") to observe the failing test, inspect pricing.mjs, invoice.mjs, and invoice.test.mjs, fix both bugs via files_patch_batch, and re-run verify_recipe after approval to confirm PASS.';
      const out = await runTurnWithAutoApprove(daemon.url, tok, spDev.id, prompt, { provider: activeProvider, modelId });
      let testPassed = false;
      try { testPassed = execFileSync(process.execPath, [path.join(devDir, "invoice.test.mjs")], { encoding: "utf8", timeout: 5000 }).includes("LIVE_DEV_PASS"); }
      catch { testPassed = false; }
      const usedVerify = out.toolNames.includes("verify_recipe");
      tasks.push({
        id: "L4", domain: "developer", title: "Multi-file bugfix + verify_recipe pass", passed: out.ok && usedVerify && testPassed,
        latencyMs: Math.round(performance.now() - t0),
        detail: `verifyTool=${usedVerify},testPassed=${testPassed},approvals=${out.approvals}`,
      });
    }

    const spend = daemon.modelPort.getSpendRecords();
    const totalCacheRead = spend.reduce((a, r) => a + r.cacheReadTokens, 0);
    const totalPromptTokens = spend.reduce((a, r) => a + r.inputTokens + r.cacheReadTokens + r.cacheWriteTokens, 0);
    const cacheHitRatio = totalPromptTokens > 0 ? totalCacheRead / totalPromptTokens : 0;
    const totalCostUsd = spend.reduce((a, r) => a + r.costUsd, 0);
    const wallLatencyMs = Math.round(performance.now() - startMs);
    const passedCount = tasks.filter((t) => t.passed).length;
    const shopArithOk = tasks.filter((t) => t.domain === "shop_owner").every((t) => t.arithmeticVerified === true);
    const ok = passedCount === tasks.length && shopArithOk && totalCostUsd <= maxCostUsd;
    const rate = (d: LiveTaskReport["domain"]) => { const l = tasks.filter((t) => t.domain === d); return `${l.filter((t) => t.passed).length}/${l.length}`; };

    const markdown = [
      "# Silan S2 Live LLM Benchmark (`--live`)", "",
      `- **Provider / Model**: \`${activeProvider}/${modelId}\``,
      "- **External CLIs (`codex`/`claude`/`pi`/`acp`)**: `0` active (all verified 501-blocked)",
      `- **Overall Completion**: **${passedCount}/${tasks.length}** (${((passedCount / tasks.length) * 100).toFixed(1)}%)`,
      `- **Per-Domain Pass Rate**: routing=${rate("routing")} · writer=${rate("writer")} · shop_owner=${rate("shop_owner")} · developer=${rate("developer")}`,
      `- **Shop Arithmetic Determinism (10MB CSV bwrap)**: **${shopArithOk ? "100.0%" : "0.0%"}**`,
      `- **Real Prompt Cache Hit Ratio**: **${(cacheHitRatio * 100).toFixed(1)}%** (${totalCacheRead}/${totalPromptTokens} prompt tokens)`,
      `- **Prompt Bundle Hash**: \`${promptBundleHash}\``,
      `- **Wall Latency**: \`${wallLatencyMs} ms\``,
      `- **Real USD Spend**: \`$${totalCostUsd.toFixed(6)}\` (cap \`$${maxCostUsd.toFixed(2)}\`, calls=${spend.length})`,
      `- **Gate Verdict**: **${ok ? "PASS" : "FAIL"}**`, "",
      "| ID | Domain | Task | Status | Latency | Detail |",
      "| :--- | :--- | :--- | :---: | ---: | :--- |",
      ...tasks.map((t) => `| ${t.id} | ${t.domain} | ${t.title} | ${t.passed ? "PASS" : "FAIL"} | ${t.latencyMs}ms | ${t.detail.slice(0, 70)} |`),
    ].join("\n");
    return { ok, exitCode: ok ? 0 : 1, markdown };
  } finally {
    await daemon.close();
    for (const d of tempDirs) fs.rmSync(d, { recursive: true, force: true });
  }
}
