import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createDaemon } from "../../apps/daemon/src/index.ts";
import { buildTraceArtifactId, loadS2ConversationVault } from "../../apps/daemon/src/s2/trajectory-store.ts";
import {
  S2PersistedTurnTrajectorySchema,
  type S2PersistedTurnTrajectory,
} from "../../packages/contracts/src/index.ts";
import { computeHarnessClosureHash } from "../../packages/sandbox/src/index.ts";
import {
  buildLiveBenchmarkReport,
  hasBuiltinModelPricing,
  normalizePositiveModelPricing,
  verifyL2WriterOutcome,
  verifyL3ExactIntegers,
  verifyL4DeveloperEvidence,
  verifyL4WorkspaceInSandbox,
  type ApprovedCommitReceipt,
  type LiveBenchmarkResult,
  type LiveModelPricing,
  type LiveTaskReport,
} from "./live-verification.ts";
import { apiJson, generateTenMbLedgerCsv } from "./resilience-suite.ts";

export * from "./live-verification.ts";

export interface LiveBenchmarkOptions {
  provider: string;
  modelId: string;
  maxCostUsd: number;
  apiKey?: string;
  baseUrl?: string;
  modelCost?: LiveModelPricing;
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

async function runTurnWithAutoApprove(
  baseUrl: string,
  token: string,
  spaceId: string,
  prompt: string,
  extraBody: Record<string, unknown> = {},
  hooks?: { onBeforeResume?: (ctx: { turnId: string | null; conversationId: string | null }) => void },
): Promise<{
  ok: boolean;
  json: Record<string, unknown>;
  turnId: string | null;
  conversationId: string | null;
  approvals: number;
  approvedCommits: ApprovedCommitReceipt[];
  toolNames: string[];
}> {
  const res = await apiJson(baseUrl, token, "POST", "/api/runtime/turn", { spaceId, prompt, ...extraBody });
  if (res.status !== 200) {
    return { ok: false, json: res.json, turnId: null, conversationId: null, approvals: 0, approvedCommits: [], toolNames: [] };
  }
  const turnId = typeof res.json.turnId === "string" ? res.json.turnId : null;
  const conversationId = typeof res.json.conversationId === "string" ? res.json.conversationId : null;
  const toolNames: string[] = [];
  const approvedCommits: ApprovedCommitReceipt[] = [];
  const collectTools = (obj: Record<string, unknown>) => {
    for (const tc of ((obj.s2Trace as { toolCalls?: Array<{ toolName: string }> } | undefined)?.toolCalls ?? [])) {
      toolNames.push(tc.toolName);
    }
  };
  let cur = res.json;
  let approvals = 0;
  collectTools(cur);
  while (typeof cur.suspendedFiberId === "string" && cur.suspendedFiberId.length > 0 && approvals < 3) {
    hooks?.onBeforeResume?.({ turnId, conversationId });
    const fiberId = cur.suspendedFiberId;
    approvals += 1;
    const resumed = await apiJson(baseUrl, token, "POST", `/api/spaces/${spaceId}/s2/fibers/${fiberId}/resume`, {
      approved: true, continueRun: true,
    });
    if (resumed.status !== 200) {
      return { ok: false, json: resumed.json, turnId, conversationId, approvals, approvedCommits, toolNames };
    }
    const status = typeof resumed.json.status === "string" ? resumed.json.status : "";
    const batchId = typeof resumed.json.batchId === "string" ? resumed.json.batchId : "";
    const manifestFiles = (resumed.json.manifest as { files?: unknown } | undefined)?.files;
    if (status === "committed" && batchId) {
      approvedCommits.push({
        fiberId,
        batchId,
        status,
        ...(Array.isArray(manifestFiles) ? { fileCount: manifestFiles.length } : {}),
      });
    }
    cur = resumed.json;
    collectTools(cur);
  }
  return { ok: true, json: cur, turnId, conversationId, approvals, approvedCommits, toolNames };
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
    return {
      ok: false,
      exitCode: 1,
      functionalOk: false,
      costStatus: "unknown",
      costGateStatus: "unverified",
      markdown,
    };
  }

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-s2-live-data-"));
  const writerDir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-s2-live-writer-"));
  const shopDir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-s2-live-shop-"));
  const devDir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-s2-live-dev-"));
  const tempDirs = [dataDir, writerDir, shopDir, devDir];

  // Seed Writer (> 300 lines), Shop Owner (10MB CSV), and Developer (2-file bug + test) fixtures
  const chapterPath = path.join(writerDir, "chapter3.md");
  const originalChapterContent = `${Array.from({ length: 320 }, (_, i) =>
    i === 0 ? "# Chapter 3: Harbor Dusk" : i === 144 ? "The old clocktower chimed at dusk." : `Paragraph ${String(i + 1).padStart(3, "0")}: Quiet harbor notes recorded in the logbook.`,
  ).join("\n")}\n`;
  fs.writeFileSync(chapterPath, originalChapterContent, "utf8");
  const ledger = generateTenMbLedgerCsv(path.join(shopDir, "ledger_10mb.csv"));
  fs.writeFileSync(path.join(devDir, "pricing.mjs"), "export function applyDiscount(priceCents, pct) { return priceCents + Math.round((priceCents * pct) / 100); }\n", "utf8");
  fs.writeFileSync(path.join(devDir, "invoice.mjs"), 'import { applyDiscount } from "./pricing.mjs";\nexport function finalTotal(priceCents, pct, shippingCents) { return applyDiscount(priceCents, pct) - shippingCents; }\n', "utf8");
  fs.writeFileSync(path.join(devDir, "invoice.test.mjs"), 'import assert from "node:assert/strict";\nimport { finalTotal } from "./invoice.mjs";\nassert.equal(finalTotal(10000, 10, 500), 9500);\nconsole.log("LIVE_DEV_PASS");\n', "utf8");

  const normalizedProvider = !opts.baseUrl && rawProvider.toLowerCase() === "gemini" ? "google" : rawProvider;
  const startMs = performance.now();
  const daemon = await createDaemon({
    dataDir, port: 0, disableExternalHarnesses: true,
    defaultModel: { provider: normalizedProvider, modelId },
    spendBudget: { dailyLimitUsd: maxCostUsd, perTaskLimitUsd: maxCostUsd, allowUnpricedUsage: true },
  });
  const tok = daemon.authToken!;

  try {
    // Store API key in encrypted Vault (0 plaintext echo) and configure custom gateway when baseUrl is set
    let activeProvider = normalizedProvider;
    let pricingConfigured = false;
    if (opts.baseUrl) {
      const secretName = "LIVE_BENCH_API_KEY";
      assert.equal((await apiJson(daemon.url, tok, "POST", "/api/secrets", { name: secretName, kind: "api_key", value: apiKey, spaceId: null })).status, 201);
      const lower = rawProvider.toLowerCase();
      const builtins = new Set(["openai-compatible", ...daemon.modelPort.listBuiltinProviders().map((p) => p.toLowerCase())]);
      activeProvider = builtins.has(lower) || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(lower) ? "live-custom-gw" : lower;
      const customCost = normalizePositiveModelPricing(opts.modelCost);
      pricingConfigured = customCost !== null;
      const gwRes = await apiJson(daemon.url, tok, "PUT", "/api/settings/model", {
        defaultProvider: activeProvider, defaultModelId: modelId, defaultThinkingEffort: "off",
        customGateways: [{
          id: "gw_live_bench", providerId: activeProvider, label: "Live Benchmark Gateway",
          baseUrl: opts.baseUrl, apiFormat: "openai-completions", secretName,
          models: [{ id: modelId, ...(customCost ? { cost: customCost } : {}) }],
          enabled: true,
        }],
      });
      assert.equal(gwRes.status, 200, `Failed to configure custom gateway: ${String(gwRes.json.error ?? gwRes.status)}`);
    } else {
      const secretName = canonicalVaultSecretName(normalizedProvider);
      assert.equal((await apiJson(daemon.url, tok, "POST", "/api/secrets", { name: secretName, kind: "api_key", value: apiKey, spaceId: null })).status, 201);
      pricingConfigured = hasBuiltinModelPricing(activeProvider, modelId);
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
      const noteBefore = daemon.noteStore.getNote(writerNote.id)!;
      const prompt = `Edit chapter3.md around line 145 via files_patch_batch using local edits (NOT full rewrite): replace "The old clocktower chimed at dusk." with "The old brass lantern glowed at dusk.". Also add a short summary block to Dynamic Note "${writerNote.id}" ("Editorial Notes").`;
      const out = await runTurnWithAutoApprove(daemon.url, tok, spWriter.id, prompt, { provider: activeProvider, modelId });
      let afterChapterContent: string | null = null;
      try {
        const st = fs.lstatSync(chapterPath);
        if (!st.isSymbolicLink() && st.isFile()) afterChapterContent = fs.readFileSync(chapterPath, "utf8");
      } catch {
        afterChapterContent = null;
      }
      const noteAfter = daemon.noteStore.getNote(writerNote.id) ?? null;
      const turnCompleted =
        out.ok &&
        !(typeof out.json.suspendedFiberId === "string" && out.json.suspendedFiberId.length > 0) &&
        out.json.continuationCompleted !== false;
      const l2Check = verifyL2WriterOutcome({
        originalFileContent: originalChapterContent,
        afterFileContent: afterChapterContent,
        targetLineIndex: 144,
        expectedTargetLine: "The old brass lantern glowed at dusk.",
        noteBefore,
        noteAfter,
        approvedCommits: out.approvedCommits,
        turnCompleted,
      });
      tasks.push({
        id: "L2", domain: "writer", title: "Large chapter local edits + note update", passed: l2Check.ok,
        latencyMs: Math.round(performance.now() - t0),
        detail: l2Check.ok
          ? `lineDiffOk=true,noteOrigOk=true,noteAdd=true,approvals=${out.approvals}`
          : `lineDiffOk=${l2Check.fileExactSingleLineDiff},noteOk=${l2Check.originalNoteBlocksIntact && l2Check.hasNonEmptyAddedNoteBlock},why=${l2Check.reason ?? "fail"}`,
      });
    }

    // L3: Shop Owner 10MB CSV --ro-bind sandbox_compute exact arithmetic
    {
      const t0 = performance.now();
      const prompt = "Analyze ledger_10mb.csv using sandbox_compute with mountWorkspaceReadOnly: true (read process.env.SILAN_MOUNT_DIR + '/ledger_10mb.csv'). Columns: id,qty,unit_price_cents,unit_cost_cents,memo. Compute exact integer revCents = sum(qty*unit_price_cents), costCents = sum(qty*unit_cost_cents), and netCents = revCents - costCents, and report those exact integers.";
      const out = await runTurnWithAutoApprove(daemon.url, tok, spShop.id, prompt, { provider: activeProvider, modelId });
      const usedSbx = out.toolNames.includes("sandbox_compute");
      const l3Check = verifyL3ExactIntegers(String(out.json.replyText ?? ""), {
        revCents: ledger.revCents,
        costCents: ledger.costCents,
        netCents: ledger.netCents,
      });
      const arithOk = usedSbx && l3Check.ok;
      tasks.push({
        id: "L3", domain: "shop_owner", title: "10MB CSV --ro-bind exact arithmetic", passed: out.ok && arithOk,
        arithmeticVerified: arithOk, latencyMs: Math.round(performance.now() - t0),
        detail: `sandbox=${usedSbx},revMatch=${l3Check.revMatch},costMatch=${l3Check.costMatch},netMatch=${l3Check.netMatch}`,
      });
    }

    // L4: Developer multi-file bugfix + verify_recipe pass
    {
      const t0 = performance.now();
      const devSpace = daemon.store.getSpace(spDev.id)!;
      const devDirReal = fs.realpathSync(devDir);
      const invoiceTestPath = path.join(devDirReal, "invoice.test.mjs");
      const originalTestSha256 = crypto.createHash("sha256").update(fs.readFileSync(invoiceTestPath, "utf8"), "utf8").digest("hex");
      const baselineHarnessHash = computeHarnessClosureHash(devDirReal);
      const loadTurnTrajectory = (turnId: string | null, conversationId: string | null): S2PersistedTurnTrajectory | null => {
        if (!turnId || !conversationId) return null;
        try {
          const raw = daemon.envelopeStore.loadCompartmentArtifact<unknown>(
            devSpace.compartmentId,
            "sessions",
            buildTraceArtifactId(turnId),
          );
          const parsed = S2PersistedTurnTrajectorySchema.safeParse(raw);
          if (!parsed.success) return null;
          const t = parsed.data;
          if (t.turnId !== turnId || t.conversationId !== conversationId || t.spaceId !== spDev.id || t.compartmentId !== devSpace.compartmentId) {
            return null;
          }
          return t;
        } catch {
          return null;
        }
      };
      const preResumeTrajectories: S2PersistedTurnTrajectory[] = [];
      const prompt = 'Run verify_recipe ("dev_verify") to observe the failing test, inspect pricing.mjs, invoice.mjs, and invoice.test.mjs, fix both bugs via files_patch_batch, and re-run verify_recipe after approval to confirm PASS.';
      const out = await runTurnWithAutoApprove(
        daemon.url,
        tok,
        spDev.id,
        prompt,
        { provider: activeProvider, modelId },
        {
          onBeforeResume: ({ turnId, conversationId }) => {
            const snap = loadTurnTrajectory(turnId, conversationId);
            if (snap) preResumeTrajectories.push(snap);
          },
        },
      );
      const finalTrajectory = loadTurnTrajectory(out.turnId, out.conversationId);
      const vaultEntries = out.conversationId
        ? loadS2ConversationVault({ dataDir, kernel: daemon.kernel, compartmentId: devSpace.compartmentId, conversationId: out.conversationId })
        : [];
      const sbxCheck = await verifyL4WorkspaceInSandbox({
        workspaceDir: devDirReal,
        testFileName: "invoice.test.mjs",
        expectedTestSha256: originalTestSha256,
        baselineHarnessHash,
        expectedPassStdoutMarker: "LIVE_DEV_PASS",
        silanDataDir: dataDir,
      });
      const l4Evidence = verifyL4DeveloperEvidence({
        finalTrajectory,
        preResumeTrajectories,
        vaultEntries,
        approvedCommits: out.approvedCommits,
        expectedRecipeId: "dev_verify",
        expectedHarnessClosureHash: baselineHarnessHash,
        expectedPassStdoutMarker: "LIVE_DEV_PASS",
        testFileIntact: sbxCheck.testFileIntact,
        independentSandboxPass: sbxCheck.independentSandboxPass,
      });
      const turnCompleted =
        out.ok &&
        !(typeof out.json.suspendedFiberId === "string" && out.json.suspendedFiberId.length > 0) &&
        out.json.continuationCompleted !== false;
      const passed = turnCompleted && l4Evidence.ok;
      const detail =
        l4Evidence.evidenceStatus === "unverified"
          ? `evidence=unverified(${l4Evidence.reason ?? "missing"}),sbx=${sbxCheck.independentSandboxPass},intact=${sbxCheck.testFileIntact}`
          : passed
            ? "evidence=verified,preFail=true,postPass=true,sbx=true,intact=true"
            : `preFail=${l4Evidence.preFixVerifyFail},postPass=${l4Evidence.postFixVerifyPass},sbx=${sbxCheck.independentSandboxPass},why=${!turnCompleted ? "turn_incomplete" : (l4Evidence.reason ?? "fail")}`;
      tasks.push({
        id: "L4", domain: "developer", title: "Multi-file bugfix + verify_recipe pass", passed,
        latencyMs: Math.round(performance.now() - t0),
        detail,
      });
    }

    return buildLiveBenchmarkReport({
      provider: activeProvider,
      modelId,
      maxCostUsd,
      pricingConfigured,
      promptBundleHash,
      wallLatencyMs: Math.round(performance.now() - startMs),
      tasks,
      spend: daemon.modelPort.getSpendRecords(),
    });
  } finally {
    await daemon.close();
    for (const d of tempDirs) fs.rmSync(d, { recursive: true, force: true });
  }
}
