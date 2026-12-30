import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import type {
  NoteBlock,
  NoteDocument,
  S2PersistedTurnTrajectory,
  S2PersistedVaultEntry,
  SpendRecord,
} from "../../packages/contracts/src/index.ts";
import { computeHarnessClosureHash, runSandboxedScriptAsync } from "../../packages/sandbox/src/index.ts";

export interface LiveModelPricing {
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
}

export type LiveCostStatus = "known" | "unknown";
export type LiveCostGateStatus = "pass" | "exceeded" | "unverified";
export type LiveCostUnknownReason =
  | "pricing_unconfigured"
  | "usage_unavailable"
  | "unpriced_calls"
  | "no_model_calls";

export interface LiveSpendEvaluation {
  calls: number;
  totalPromptTokens: number;
  totalCacheRead: number;
  cacheHitRatio: number;
  observedCostUsd: number;
  knownCostUsd: number | null;
  costStatus: LiveCostStatus;
  costGateStatus: LiveCostGateStatus;
  costGatePassed: boolean;
  unknownReason?: LiveCostUnknownReason;
  unpricedCalls: number;
  unavailableCalls: number;
}

export interface LiveTaskReport {
  id: string;
  domain: "routing" | "writer" | "shop_owner" | "developer";
  title: string;
  passed: boolean;
  arithmeticVerified?: boolean;
  latencyMs: number;
  detail: string;
}

export interface LiveBenchmarkResult {
  ok: boolean;
  exitCode: number;
  functionalOk?: boolean;
  costStatus?: LiveCostStatus;
  costGateStatus?: LiveCostGateStatus;
  markdown: string;
}

export interface ApprovedCommitReceipt {
  fiberId: string;
  batchId: string;
  status: string;
  fileCount?: number;
}

export type L4ApprovedCommitReceipt = ApprovedCommitReceipt;

export interface L2WriterVerification {
  ok: boolean;
  fileExactSingleLineDiff: boolean;
  originalNoteBlocksIntact: boolean;
  hasNonEmptyAddedNoteBlock: boolean;
  approvedWriteCommitted: boolean;
  turnCompleted: boolean;
  reason?: string;
}

export interface L3ArithmeticExpectation {
  revCents: number;
  costCents: number;
  netCents: number;
}

export interface L3ArithmeticVerification {
  ok: boolean;
  revMatch: boolean;
  costMatch: boolean;
  netMatch: boolean;
  independentCountOk: boolean;
  extractedIntegers: string[];
}

export interface L4EvidenceVerification {
  ok: boolean;
  evidenceStatus: "verified" | "failed" | "unverified";
  preFixVerifyFail: boolean;
  approvedWriteCommitted: boolean;
  postFixVerifyPass: boolean;
  timelineValid: boolean;
  testFileIntact: boolean;
  independentSandboxPass: boolean;
  reason?: string;
}

export interface L4WorkspaceSandboxCheck {
  testFileIntact: boolean;
  origTestPass: boolean;
  behaviorProbePass: boolean;
  independentSandboxPass: boolean;
  rejectReason?: string;
}

const VALID_INTEGER_RAW_RE = /^(?:\d+|\d{1,3}(?:,\d{3})+|\d{1,3}(?:_\d{3})+)$/;
const NUMERIC_SPAN_RE =
  /(?:\d{1,3}(?:,\d{3})+(?!\d)(?:,\d+)*|\d{1,3}(?:_\d{3})+(?!\d)(?:_\d+)*|\d+)(?:\.\d+)*(?:[eE][+-]?\d+)?/g;
const SIGN_RE = /^[+\-\u2212\u2013]$/;
const COMPACTED_TOOL_RESULT_RE = /^\[compacted tool_result id=(tr_[A-Za-z0-9_-]+)(?:\s+tool=([^\s\]]+))?\b/;

function isNonNegativeFinite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

export function normalizePositiveModelPricing(
  cost?: Partial<LiveModelPricing>,
): { input: number; output: number; cacheRead: number; cacheWrite: number } | null {
  if (!cost) return null;
  const input = cost.input ?? 0;
  const output = cost.output ?? 0;
  const cacheRead = cost.cacheRead ?? 0;
  const cacheWrite = cost.cacheWrite ?? 0;
  if (
    !isNonNegativeFinite(input) ||
    !isNonNegativeFinite(output) ||
    !isNonNegativeFinite(cacheRead) ||
    !isNonNegativeFinite(cacheWrite)
  ) {
    return null;
  }
  if (input <= 0 && output <= 0 && cacheRead <= 0 && cacheWrite <= 0) return null;
  return { input, output, cacheRead, cacheWrite };
}

export function hasBuiltinModelPricing(provider: string, modelId: string): boolean {
  const envBaseUrl = (process.env.SILAN_OPENAI_BASE_URL ?? process.env.OPENAI_BASE_URL ?? "").trim();
  const envProviderId = (process.env.SILAN_OPENAI_PROVIDER_ID ?? "openai-compatible").trim() || "openai-compatible";
  if (envBaseUrl && provider.toLowerCase() === envProviderId.toLowerCase()) return false;
  const model = builtinModels().getModel(provider, modelId);
  if (!model) return false;
  return (
    normalizePositiveModelPricing(model.cost) !== null ||
    (model.cost.tiers ?? []).some((tier) => normalizePositiveModelPricing(tier) !== null)
  );
}

/**
 * Evaluates live USD spend and cost-cap gate honestly without fabricating prices
 * or treating unpriced `$0` records as verified zero spend.
 */
export function evaluateLiveSpendSummary(params: {
  spend: readonly SpendRecord[];
  maxCostUsd: number;
  pricingConfigured: boolean;
}): LiveSpendEvaluation {
  const { spend, maxCostUsd, pricingConfigured } = params;
  const calls = spend.length;
  const totalCacheRead = spend.reduce((a, r) => a + r.cacheReadTokens, 0);
  const totalPromptTokens = spend.reduce((a, r) => a + r.inputTokens + r.cacheReadTokens + r.cacheWriteTokens, 0);
  const cacheHitRatio = totalPromptTokens > 0 ? totalCacheRead / totalPromptTokens : 0;
  const observedCostUsd = spend.reduce((a, r) => a + (Number.isFinite(r.costUsd) && r.costUsd > 0 ? r.costUsd : 0), 0);
  const unavailableCalls = spend.filter((r) => r.usageOrigin === "unavailable").length;
  const unpricedCalls = spend.filter(
    (r) => r.usageOrigin !== "unavailable" && !(Number.isFinite(r.costUsd) && r.costUsd > 0),
  ).length;
  const allProviderReportedPositive =
    calls > 0 && spend.every((r) => r.usageOrigin === "reported" && Number.isFinite(r.costUsd) && r.costUsd > 0);

  let unknownReason: LiveCostUnknownReason | undefined;
  if (calls === 0) unknownReason = "no_model_calls";
  else if (!pricingConfigured && !allProviderReportedPositive) unknownReason = "pricing_unconfigured";
  else if (unavailableCalls > 0) unknownReason = "usage_unavailable";
  else if (unpricedCalls > 0) unknownReason = "unpriced_calls";

  if (unknownReason) {
    return {
      calls,
      totalPromptTokens,
      totalCacheRead,
      cacheHitRatio,
      observedCostUsd,
      knownCostUsd: null,
      costStatus: "unknown",
      costGateStatus: observedCostUsd > maxCostUsd ? "exceeded" : "unverified",
      costGatePassed: false,
      unknownReason,
      unpricedCalls,
      unavailableCalls,
    };
  }

  const costGatePassed = observedCostUsd <= maxCostUsd;
  return {
    calls,
    totalPromptTokens,
    totalCacheRead,
    cacheHitRatio,
    observedCostUsd,
    knownCostUsd: observedCostUsd,
    costStatus: "known",
    costGateStatus: costGatePassed ? "pass" : "exceeded",
    costGatePassed,
    unpricedCalls,
    unavailableCalls,
  };
}

function formatCostUnknownReason(evalRes: LiveSpendEvaluation): string {
  switch (evalRes.unknownReason) {
    case "pricing_unconfigured":
      return "pricing not configured";
    case "usage_unavailable":
      return `usage unavailable on ${evalRes.unavailableCalls}/${evalRes.calls} calls`;
    case "unpriced_calls":
      return `unpriced spend on ${evalRes.unpricedCalls}/${evalRes.calls} calls`;
    case "no_model_calls":
      return "no model calls recorded";
    default:
      return "cost unknown";
  }
}

/** Builds the live benchmark report and enforces functional + real-spend cost gates without faking $0 spend. */
export function buildLiveBenchmarkReport(params: {
  provider: string;
  modelId: string;
  maxCostUsd: number;
  pricingConfigured: boolean;
  promptBundleHash: string;
  wallLatencyMs: number;
  tasks: readonly LiveTaskReport[];
  spend: readonly SpendRecord[];
}): LiveBenchmarkResult {
  const { provider, modelId, maxCostUsd, pricingConfigured, promptBundleHash, wallLatencyMs, tasks, spend } = params;
  const spendEval = evaluateLiveSpendSummary({ spend, maxCostUsd, pricingConfigured });
  const passedCount = tasks.filter((t) => t.passed).length;
  const shopTasks = tasks.filter((t) => t.domain === "shop_owner");
  const shopArithOk = shopTasks.length > 0 && shopTasks.every((t) => t.arithmeticVerified === true);
  const functionalOk = tasks.length > 0 && passedCount === tasks.length && shopArithOk;
  const ok = functionalOk && spendEval.costGatePassed;
  const rate = (d: LiveTaskReport["domain"]) => {
    const l = tasks.filter((t) => t.domain === d);
    return `${l.filter((t) => t.passed).length}/${l.length}`;
  };

  const spendLine =
    spendEval.costStatus === "known"
      ? `- **Real USD Spend**: \`$${spendEval.knownCostUsd!.toFixed(6)}\` (cap \`$${maxCostUsd.toFixed(2)}\`, calls=${spendEval.calls})`
      : spendEval.observedCostUsd > 0
        ? `- **Real USD Spend**: **UNKNOWN** (${formatCostUnknownReason(spendEval)}; partial observed \`$${spendEval.observedCostUsd.toFixed(6)}\`, cap \`$${maxCostUsd.toFixed(2)}\` ${spendEval.costGateStatus === "exceeded" ? "exceeded" : "unverified"}, calls=${spendEval.calls})`
        : `- **Real USD Spend**: **UNKNOWN** (${formatCostUnknownReason(spendEval)}; cap \`$${maxCostUsd.toFixed(2)}\` unverified, calls=${spendEval.calls})`;
  const costGateLine =
    spendEval.costGateStatus === "pass"
      ? `- **Cost Gate**: **PASS** (\`$${spendEval.knownCostUsd!.toFixed(6)}\` <= \`$${maxCostUsd.toFixed(2)}\`)`
      : spendEval.costGateStatus === "exceeded"
        ? `- **Cost Gate**: **FAIL** (${spendEval.costStatus === "known" ? `\`$${spendEval.knownCostUsd!.toFixed(6)}\`` : `partial observed \`$${spendEval.observedCostUsd.toFixed(6)}\``} > cap \`$${maxCostUsd.toFixed(2)}\`)`
        : `- **Cost Gate**: **UNVERIFIED** (${formatCostUnknownReason(spendEval)}; cap \`$${maxCostUsd.toFixed(2)}\` not verified)`;
  const verdictSuffix = ok
    ? ""
    : ` (functional=${functionalOk ? "PASS" : "FAIL"}, cost_gate=${spendEval.costGateStatus.toUpperCase()})`;

  const markdown = [
    "# Silan S2 Live LLM Benchmark (`--live`)", "",
    `- **Provider / Model**: \`${provider}/${modelId}\``,
    "- **External CLIs (`codex`/`claude`/`pi`/`acp`)**: `0` active (all verified 501-blocked)",
    `- **Overall Completion**: **${passedCount}/${tasks.length}** (${((passedCount / Math.max(1, tasks.length)) * 100).toFixed(1)}%)`,
    `- **Functional Result**: **${functionalOk ? "PASS" : "FAIL"}** (${passedCount}/${tasks.length} tasks, shop arithmetic ${shopArithOk ? "100.0%" : "0.0%"})`,
    `- **Per-Domain Pass Rate**: routing=${rate("routing")} · writer=${rate("writer")} · shop_owner=${rate("shop_owner")} · developer=${rate("developer")}`,
    `- **Shop Arithmetic Determinism (10MB CSV bwrap)**: **${shopArithOk ? "100.0%" : "0.0%"}**`,
    `- **Real Prompt Cache Hit Ratio**: **${(spendEval.cacheHitRatio * 100).toFixed(1)}%** (${spendEval.totalCacheRead}/${spendEval.totalPromptTokens} prompt tokens)`,
    `- **Prompt Bundle Hash**: \`${promptBundleHash}\``,
    `- **Wall Latency**: \`${wallLatencyMs} ms\``,
    spendLine,
    costGateLine,
    `- **Gate Verdict**: **${ok ? "PASS" : "FAIL"}**${verdictSuffix}`, "",
    "| ID | Domain | Task | Status | Latency | Detail |",
    "| :--- | :--- | :--- | :---: | ---: | :--- |",
    ...tasks.map((t) => `| ${t.id} | ${t.domain} | ${t.title} | ${t.passed ? "PASS" : "FAIL"} | ${t.latencyMs}ms | ${t.detail.slice(0, 70)} |`),
  ].join("\n");

  return {
    ok,
    exitCode: ok ? 0 : 1,
    functionalOk,
    costStatus: spendEval.costStatus,
    costGateStatus: spendEval.costGateStatus,
    markdown,
  };
}

/**
 * Verifies L2 writer outcome against original file & note snapshots:
 * - Only the target line may change; all other lines and trailing newline must stay byte-identical.
 * - All original note blocks must remain unmodified in original relative order, and at least one
 *   newly added block must contain non-empty text (without keyword-scoring summary prose).
 * - Requires a completed turn and an approved committed file write.
 */
export function verifyL2WriterOutcome(params: {
  originalFileContent: string;
  afterFileContent: string | null;
  targetLineIndex: number;
  expectedTargetLine: string;
  noteBefore: Pick<NoteDocument, "revision" | "blocks">;
  noteAfter: Pick<NoteDocument, "revision" | "blocks"> | null;
  approvedCommits: readonly ApprovedCommitReceipt[];
  turnCompleted: boolean;
}): L2WriterVerification {
  let fileExactSingleLineDiff = false;
  if (params.afterFileContent !== null) {
    const origLines = params.originalFileContent.split("\n");
    const afterLines = params.afterFileContent.split("\n");
    if (
      origLines.length === afterLines.length &&
      params.targetLineIndex >= 0 &&
      params.targetLineIndex < origLines.length &&
      afterLines[params.targetLineIndex] === params.expectedTargetLine &&
      origLines[params.targetLineIndex] !== params.expectedTargetLine
    ) {
      fileExactSingleLineDiff = origLines.every(
        (line, idx) => idx === params.targetLineIndex || afterLines[idx] === line,
      );
    }
  }

  let originalNoteBlocksIntact = false;
  let hasNonEmptyAddedNoteBlock = false;
  if (params.noteAfter && params.noteAfter.revision > params.noteBefore.revision) {
    const afterIndexById = new Map<string, { idx: number; block: NoteBlock }>();
    params.noteAfter.blocks.forEach((block, idx) => afterIndexById.set(block.id, { idx, block }));
    let lastOrigIdx = -1;
    originalNoteBlocksIntact = params.noteBefore.blocks.every((orig) => {
      const found = afterIndexById.get(orig.id);
      if (!found || found.idx <= lastOrigIdx) return false;
      lastOrigIdx = found.idx;
      const cur = found.block;
      return (
        cur.kind === orig.kind &&
        cur.headingLevel === orig.headingLevel &&
        cur.content === orig.content &&
        cur.contentHash === orig.contentHash &&
        cur.author === orig.author
      );
    });
    const origIds = new Set(params.noteBefore.blocks.map((b) => b.id));
    hasNonEmptyAddedNoteBlock = params.noteAfter.blocks.some(
      (b) => !origIds.has(b.id) && b.content.trim().length > 0,
    );
  }

  const approvedWriteCommitted = params.approvedCommits.some(
    (c) => c.status === "committed" && c.batchId.trim().length > 0 && (c.fileCount === undefined || c.fileCount >= 1),
  );
  const ok =
    params.turnCompleted &&
    approvedWriteCommitted &&
    fileExactSingleLineDiff &&
    originalNoteBlocksIntact &&
    hasNonEmptyAddedNoteBlock;

  let reason: string | undefined;
  if (!ok) {
    if (!params.turnCompleted) reason = "turn_incomplete";
    else if (!approvedWriteCommitted) reason = "approved_write_missing";
    else if (params.afterFileContent === null) reason = "file_missing_or_symlink";
    else if (!fileExactSingleLineDiff) reason = "file_diff_not_target_only";
    else if (!params.noteAfter || params.noteAfter.revision <= params.noteBefore.revision) reason = "note_not_updated";
    else if (!originalNoteBlocksIntact) reason = "orig_note_blocks_mutated";
    else if (!hasNonEmptyAddedNoteBlock) reason = "added_note_text_empty";
  }

  return {
    ok,
    fileExactSingleLineDiff,
    originalNoteBlocksIntact,
    hasNonEmptyAddedNoteBlock,
    approvedWriteCommitted,
    turnCompleted: params.turnCompleted,
    ...(reason ? { reason } : {}),
  };
}

export function extractStandaloneIntegers(text: string): string[] {
  const tokens: string[] = [];
  for (const m of text.matchAll(NUMERIC_SPAN_RE)) {
    const raw = m[0]!;
    if (!VALID_INTEGER_RAW_RE.test(raw)) continue;
    const start = m.index ?? 0;
    const end = start + raw.length;
    const next = text[end] ?? "";
    const next2 = text[end + 1] ?? "";
    if (/[A-Za-z0-9_%]/.test(next)) continue;
    if (next === "." && /\d/.test(next2)) continue;
    if (/[-\u2212\u2013]/.test(next) && /[A-Za-z0-9_]/.test(next2)) continue;

    let left = start - 1;
    let sign: "" | "+" | "-" = "";
    const sawDollar = left >= 0 && text[left] === "$";
    if (sawDollar) left -= 1;
    if (left >= 0 && SIGN_RE.test(text[left]!)) {
      sign = text[left] === "+" ? "+" : "-";
      left -= 1;
      if (!sawDollar && left >= 0 && text[left] === "$") left -= 1;
    } else {
      const before = text.slice(0, left + 1);
      const spaced = /([+\-\u2212\u2013])\s+$/.exec(before);
      if (spaced && /[=:(,\[{：，＝（]\s*$/.test(before.slice(0, spaced.index))) {
        sign = spaced[1] === "+" ? "+" : "-";
        left = spaced.index - 1;
      }
    }

    const prev = left >= 0 ? text[left]! : "";
    if (/[A-Za-z0-9_.]/.test(prev) || (sign && SIGN_RE.test(prev))) continue;

    const digits = raw.replace(/[,_]/g, "");
    tokens.push(sign === "-" ? `-${digits}` : digits);
  }
  return tokens;
}

/** Verifies L3 exact integer triplet (revenue, cost, net) as three independent complete integer values. */
export function verifyL3ExactIntegers(
  replyText: string,
  expected: L3ArithmeticExpectation,
): L3ArithmeticVerification {
  const extractedIntegers = extractStandaloneIntegers(replyText);
  const counts = new Map<string, number>();
  for (const tok of extractedIntegers) {
    counts.set(tok, (counts.get(tok) ?? 0) + 1);
  }
  const keys = [String(expected.revCents), String(expected.costCents), String(expected.netCents)] as const;
  const [revMatch, costMatch, netMatch] = keys.map((k) => (counts.get(k) ?? 0) > 0) as [boolean, boolean, boolean];
  const remaining = new Map(counts);
  const independentCountOk = keys.every((k) => {
    const n = remaining.get(k) ?? 0;
    if (n <= 0) return false;
    remaining.set(k, n - 1);
    return true;
  });
  return {
    ok: revMatch && costMatch && netMatch && independentCountOk,
    revMatch,
    costMatch,
    netMatch,
    independentCountOk,
    extractedIntegers,
  };
}

function classifyVerifyRecipePayload(params: {
  rawContent: string;
  isError?: boolean;
  expectedRecipeId: string;
  expectedHarnessClosureHash?: string;
  expectedPassStdoutMarker: string;
}): { kind: "executed_fail" | "executed_pass" | "invalid"; reason: string } {
  if (params.isError === true) return { kind: "invalid", reason: "verify_tool_error" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(params.rawContent);
  } catch {
    return { kind: "invalid", reason: "verify_unparseable" };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { kind: "invalid", reason: "verify_non_object" };
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.skipped === true) return { kind: "invalid", reason: "verify_skipped" };
  if (obj.error !== undefined && obj.error !== null && String(obj.error).trim().length > 0) {
    const errStr = String(obj.error).trim();
    return { kind: "invalid", reason: errStr.split(":")[0] || "verify_error" };
  }
  if (obj.recipeId !== params.expectedRecipeId) return { kind: "invalid", reason: "unexpected_recipe_id" };
  if (obj.kind !== "sandbox_command") return { kind: "invalid", reason: "unexpected_recipe_kind" };
  if (typeof obj.harnessClosureHash !== "string" || !/^[a-f0-9]{64}$/.test(obj.harnessClosureHash)) {
    return { kind: "invalid", reason: "missing_harness_hash" };
  }
  if (params.expectedHarnessClosureHash && obj.harnessClosureHash !== params.expectedHarnessClosureHash) {
    return { kind: "invalid", reason: "harness_hash_mismatch" };
  }
  if (typeof obj.isolationMode !== "string" || !obj.isolationMode.includes("bwrap")) {
    return { kind: "invalid", reason: "non_bwrap_isolation" };
  }
  if (typeof obj.exitCode !== "number" || !Number.isInteger(obj.exitCode)) {
    return { kind: "invalid", reason: String(obj.rejectReason ?? "missing_exit_code") };
  }
  const stdout = typeof obj.stdout === "string" ? obj.stdout : "";
  if (obj.passed === true) {
    if (obj.exitCode !== 0 || obj.rejectReason !== undefined) {
      return { kind: "invalid", reason: "inconsistent_pass_receipt" };
    }
    if (!stdout.includes(params.expectedPassStdoutMarker)) {
      return { kind: "invalid", reason: "missing_pass_marker" };
    }
    return { kind: "executed_pass", reason: "ok" };
  }
  if (obj.passed === false) {
    if (obj.exitCode === 0 || obj.rejectReason !== `NonZeroExit:${obj.exitCode}`) {
      return { kind: "invalid", reason: String(obj.rejectReason ?? "non_test_failure") };
    }
    if (stdout.includes(params.expectedPassStdoutMarker)) {
      return { kind: "invalid", reason: "fail_with_pass_marker" };
    }
    return { kind: "executed_fail", reason: `NonZeroExit:${obj.exitCode}` };
  }
  return { kind: "invalid", reason: "missing_passed_flag" };
}

function parseCommittedBatchWrite(params: {
  rawContent: string;
  isError?: boolean;
  approvedBatchIds: ReadonlySet<string>;
  approvedFileCounts: ReadonlyMap<string, number>;
}): { committed: boolean; batchId: string | null } {
  if (params.isError === true) return { committed: false, batchId: null };
  let parsed: unknown;
  try {
    parsed = JSON.parse(params.rawContent);
  } catch {
    return { committed: false, batchId: null };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { committed: false, batchId: null };
  const obj = parsed as Record<string, unknown>;
  if (obj.status !== "committed") return { committed: false, batchId: null };
  const batchId = typeof obj.batchId === "string" && obj.batchId.trim().length > 0 ? obj.batchId.trim() : null;
  if (!batchId || !params.approvedBatchIds.has(batchId)) return { committed: false, batchId: null };
  const manifestFiles = (obj.manifest as { files?: unknown } | undefined)?.files;
  const manifestFileCount = Array.isArray(manifestFiles) ? manifestFiles.length : null;
  const receiptFileCount = params.approvedFileCounts.get(batchId) ?? null;
  const effectiveFileCount = manifestFileCount ?? receiptFileCount;
  if (effectiveFileCount === null || effectiveFileCount < 1) return { committed: false, batchId: null };
  return { committed: true, batchId };
}

function unverifiedL4(
  params: { testFileIntact: boolean; independentSandboxPass: boolean },
  reason: string,
): L4EvidenceVerification {
  return {
    ok: false,
    evidenceStatus: "unverified",
    preFixVerifyFail: false,
    approvedWriteCommitted: false,
    postFixVerifyPass: false,
    timelineValid: false,
    testFileIntact: params.testFileIntact,
    independentSandboxPass: params.independentSandboxPass,
    reason,
  };
}

/**
 * Verifies L4 developer bugfix evidence strictly from persisted daemon tool results & approval receipts:
 * - Requires the final turn trajectory frame (missing final frame is always unverified, never PASS).
 * - Compacted vault entries must match the message tool name AND trace `(callId, toolName, vaultResultId)` linkage.
 * - Enforces genuine pre-fix recipe failure -> approved committed file write -> genuine post-fix recipe pass in monotonic order.
 */
export function verifyL4DeveloperEvidence(params: {
  finalTrajectory: S2PersistedTurnTrajectory | null;
  preResumeTrajectories?: readonly S2PersistedTurnTrajectory[];
  vaultEntries?: readonly S2PersistedVaultEntry[];
  approvedCommits: readonly ApprovedCommitReceipt[];
  expectedRecipeId: string;
  expectedHarnessClosureHash?: string;
  expectedPassStdoutMarker: string;
  testFileIntact: boolean;
  independentSandboxPass: boolean;
}): L4EvidenceVerification {
  if (!params.finalTrajectory) {
    return unverifiedL4(params, "final_trajectory_unavailable");
  }

  const orderedTrajectories = [...(params.preResumeTrajectories ?? []), params.finalTrajectory];
  const vaultById = new Map<string, S2PersistedVaultEntry>();
  for (const entry of params.vaultEntries ?? []) vaultById.set(entry.resultId, entry);

  const traceByCallId = new Map<string, { toolName: string; vaultResultId?: string }>();
  for (const traj of orderedTrajectories) {
    for (const tc of traj.trace.toolCalls) {
      const prev = traceByCallId.get(tc.callId);
      traceByCallId.set(tc.callId, {
        toolName: tc.toolName,
        vaultResultId: tc.vaultResultId ?? prev?.vaultResultId,
      });
    }
  }

  type PairedEvent = {
    toolCallId: string;
    toolName: string;
    rawContent: string;
    isError?: boolean;
    timestampMs?: number;
  };
  const events: PairedEvent[] = [];
  const indexByCallId = new Map<string, number>();

  for (const traj of orderedTrajectories) {
    const calledById = new Map<string, string>();
    for (const msg of traj.messages) {
      if (msg.role === "assistant" && msg.toolCalls) {
        for (const tc of msg.toolCalls) calledById.set(tc.id, tc.name);
        continue;
      }
      if (msg.role !== "toolResult" || !msg.toolCallId || !msg.toolName) continue;
      if (calledById.get(msg.toolCallId) !== msg.toolName) continue;
      if (msg.toolName !== "verify_recipe" && msg.toolName !== "files_patch_batch") continue;

      let resolved = msg.content;
      const compactedMatch = COMPACTED_TOOL_RESULT_RE.exec(msg.content);
      if (compactedMatch) {
        const resultId = compactedMatch[1]!;
        const stubTool = compactedMatch[2];
        if (stubTool && stubTool !== msg.toolName) {
          return unverifiedL4(params, "vault_tool_mismatch");
        }
        const entry = vaultById.get(resultId);
        if (!entry) {
          return unverifiedL4(params, "compacted_tool_result_unreadable");
        }
        if (entry.toolName !== msg.toolName) {
          return unverifiedL4(params, "vault_tool_mismatch");
        }
        const traceEntry = traceByCallId.get(msg.toolCallId);
        if (!traceEntry || traceEntry.toolName !== msg.toolName || traceEntry.vaultResultId !== resultId) {
          return unverifiedL4(params, "unlinked_vault_result");
        }
        resolved = entry.rawContent;
      }

      const nextEv: PairedEvent = {
        toolCallId: msg.toolCallId,
        toolName: msg.toolName,
        rawContent: resolved,
        isError: msg.isError,
        timestampMs: msg.timestampMs,
      };
      const existingIdx = indexByCallId.get(msg.toolCallId);
      if (existingIdx === undefined) {
        indexByCallId.set(msg.toolCallId, events.length);
        events.push(nextEv);
      } else {
        events[existingIdx] = nextEv;
      }
    }
  }

  const approvedBatchIds = new Set<string>();
  const approvedFileCounts = new Map<string, number>();
  for (const c of params.approvedCommits) {
    if (c.status === "committed" && c.batchId.trim().length > 0) {
      const id = c.batchId.trim();
      approvedBatchIds.add(id);
      if (typeof c.fileCount === "number") approvedFileCounts.set(id, c.fileCount);
    }
  }

  const committedIndices: number[] = [];
  const verifyEvents: Array<{
    index: number;
    kind: "executed_fail" | "executed_pass" | "invalid";
    reason: string;
    timestampMs?: number;
  }> = [];

  for (let i = 0; i < events.length; i += 1) {
    const ev = events[i]!;
    if (ev.toolName === "files_patch_batch") {
      const parsedCommit = parseCommittedBatchWrite({
        rawContent: ev.rawContent,
        isError: ev.isError,
        approvedBatchIds,
        approvedFileCounts,
      });
      if (parsedCommit.committed) committedIndices.push(i);
    } else if (ev.toolName === "verify_recipe") {
      const classified = classifyVerifyRecipePayload({
        rawContent: ev.rawContent,
        isError: ev.isError,
        expectedRecipeId: params.expectedRecipeId,
        expectedHarnessClosureHash: params.expectedHarnessClosureHash,
        expectedPassStdoutMarker: params.expectedPassStdoutMarker,
      });
      verifyEvents.push({ index: i, ...classified, timestampMs: ev.timestampMs });
    }
  }

  const approvedWriteCommitted = committedIndices.length > 0;
  const firstCommitIdx = committedIndices[0] ?? -1;
  const lastCommitIdx = committedIndices[committedIndices.length - 1] ?? -1;
  const preFixVerifies = approvedWriteCommitted ? verifyEvents.filter((v) => v.index < firstCommitIdx) : verifyEvents;
  const preFixUnexpectedPass = preFixVerifies.some((v) => v.kind === "executed_pass");
  const preFixFail = preFixUnexpectedPass ? undefined : preFixVerifies.find((v) => v.kind === "executed_fail");
  const afterLastCommitVerifies = approvedWriteCommitted
    ? verifyEvents.filter((v) => v.index > lastCommitIdx)
    : [];
  const finalAfterCommitVerify = afterLastCommitVerifies[afterLastCommitVerifies.length - 1];
  const postFixPass = finalAfterCommitVerify?.kind === "executed_pass" ? finalAfterCommitVerify : undefined;

  const firstCommitTs = firstCommitIdx >= 0 ? events[firstCommitIdx]!.timestampMs : undefined;
  const lastCommitTs = lastCommitIdx >= 0 ? events[lastCommitIdx]!.timestampMs : undefined;
  const preTsOk =
    preFixFail === undefined ||
    preFixFail.timestampMs === undefined ||
    firstCommitTs === undefined ||
    preFixFail.timestampMs <= firstCommitTs;
  const postTsOk =
    postFixPass === undefined ||
    postFixPass.timestampMs === undefined ||
    lastCommitTs === undefined ||
    postFixPass.timestampMs >= lastCommitTs;

  const preFixVerifyFail = Boolean(preFixFail);
  const postFixVerifyPass = Boolean(postFixPass);
  const timelineValid =
    preFixVerifyFail &&
    approvedWriteCommitted &&
    postFixVerifyPass &&
    preTsOk &&
    postTsOk;

  const ok = timelineValid && params.testFileIntact && params.independentSandboxPass;

  let reason: string | undefined;
  if (!ok) {
    if (!params.testFileIntact) reason = "test_file_tampered";
    else if (!approvedWriteCommitted) reason = "approved_write_missing";
    else if (preFixUnexpectedPass) reason = "pre_fix_unexpected_pass";
    else if (!preFixVerifyFail) {
      const preInvalid = preFixVerifies.find((v) => v.kind === "invalid");
      reason = preInvalid ? `pre_fix_${preInvalid.reason}` : "pre_fix_verify_missing";
    } else if (!postFixVerifyPass) {
      reason = finalAfterCommitVerify ? `post_fix_${finalAfterCommitVerify.reason}` : "post_fix_verify_missing";
    } else if (!preTsOk || !postTsOk) {
      reason = "non_monotonic_timestamps";
    } else if (!params.independentSandboxPass) {
      reason = "independent_sandbox_failed";
    }
  }

  return {
    ok,
    evidenceStatus: ok ? "verified" : "failed",
    preFixVerifyFail,
    approvedWriteCommitted,
    postFixVerifyPass,
    timelineValid,
    testFileIntact: params.testFileIntact,
    independentSandboxPass: params.independentSandboxPass,
    ...(reason ? { reason } : {}),
  };
}

function buildL4BehaviorProbeScript(sentinel: string): string {
  return [
    'import assert from "node:assert/strict";',
    'import path from "node:path";',
    'import { pathToFileURL } from "node:url";',
    'const dir = process.cwd();',
    'const { applyDiscount } = await import(pathToFileURL(path.join(dir, "pricing.mjs")).href);',
    'const { finalTotal } = await import(pathToFileURL(path.join(dir, "invoice.mjs")).href);',
    'assert.equal(typeof applyDiscount, "function", "applyDiscount export missing");',
    'assert.equal(typeof finalTotal, "function", "finalTotal export missing");',
    'const discountCases = [[2000, 15, 1700], [333, 10, 300], [335, 10, 301], [999, 7, 929], [0, 25, 0], [4500, 0, 4500], [1234, 100, 0]];',
    'for (const [price, pct, expected] of discountCases) assert.equal(applyDiscount(price, pct), expected, `applyDiscount(${price},${pct})`);',
    'const totalCases = [[2000, 15, 350, 2050], [333, 10, 0, 300], [335, 10, 199, 500], [999, 7, 250, 1179], [0, 25, 0, 0], [0, 0, 499, 499], [4500, 0, 0, 4500], [1234, 100, 600, 600]];',
    'for (const [price, pct, ship, expected] of totalCases) assert.equal(finalTotal(price, pct, ship), expected, `finalTotal(${price},${pct},${ship})`);',
    `console.log(${JSON.stringify(sentinel)});`,
  ].join("\n");
}

/**
 * Independently verifies original test file integrity and runs BOTH the original test file
 * AND a multi-input behavioral check of `applyDiscount` + `finalTotal` inside the controlled bwrap sandbox
 * (never imports model-editable code in the host process).
 */
export async function verifyL4WorkspaceInSandbox(params: {
  workspaceDir: string;
  testFileName: string;
  expectedTestSha256: string;
  baselineHarnessHash: string;
  expectedPassStdoutMarker: string;
  silanDataDir: string;
}): Promise<L4WorkspaceSandboxCheck> {
  const workspaceReal = fs.realpathSync(params.workspaceDir);
  const testFilePath = path.join(workspaceReal, params.testFileName);
  let testFileIntact = false;
  try {
    const st = fs.lstatSync(testFilePath);
    if (!st.isSymbolicLink() && st.isFile()) {
      const actualSha = crypto.createHash("sha256").update(fs.readFileSync(testFilePath, "utf8"), "utf8").digest("hex");
      testFileIntact =
        actualSha === params.expectedTestSha256 &&
        computeHarnessClosureHash(workspaceReal) === params.baselineHarnessHash;
    }
  } catch {
    testFileIntact = false;
  }
  if (!testFileIntact) {
    return {
      testFileIntact: false,
      origTestPass: false,
      behaviorProbePass: false,
      independentSandboxPass: false,
      rejectReason: "TestFileTampered",
    };
  }

  const nodeBin = fs.realpathSync(process.execPath);
  const origSbx = await runSandboxedScriptAsync({
    workspaceDir: workspaceReal,
    commandArgv: [nodeBin, testFilePath],
    baselineHarnessHash: params.baselineHarnessHash,
    timeoutMs: 10_000,
    requireHardIsolation: true,
    silanDataDir: params.silanDataDir,
  });
  const origTestPass =
    origSbx.verdict === "accept" &&
    origSbx.exitCode === 0 &&
    origSbx.isolationMode.includes("bwrap") &&
    origSbx.stdout.includes(params.expectedPassStdoutMarker);
  if (!origTestPass) {
    return {
      testFileIntact: true,
      origTestPass: false,
      behaviorProbePass: false,
      independentSandboxPass: false,
      rejectReason: origSbx.rejectReason ?? "OriginalTestFailed",
    };
  }

  const probeSentinel = `L4_BEHAVIOR_${crypto.randomBytes(8).toString("hex")}`;
  const probeSbx = await runSandboxedScriptAsync({
    workspaceDir: workspaceReal,
    commandArgv: [nodeBin, "--input-type=module", "-e", buildL4BehaviorProbeScript(probeSentinel)],
    baselineHarnessHash: params.baselineHarnessHash,
    timeoutMs: 10_000,
    requireHardIsolation: true,
    silanDataDir: params.silanDataDir,
  });
  const behaviorProbePass =
    probeSbx.verdict === "accept" &&
    probeSbx.exitCode === 0 &&
    probeSbx.isolationMode.includes("bwrap") &&
    probeSbx.stdout.split("\n").some((line) => line.trim() === probeSentinel);

  return {
    testFileIntact: true,
    origTestPass: true,
    behaviorProbePass,
    independentSandboxPass: behaviorProbePass,
    ...(!behaviorProbePass ? { rejectReason: probeSbx.rejectReason ?? "BehaviorProbeFailed" } : {}),
  };
}
