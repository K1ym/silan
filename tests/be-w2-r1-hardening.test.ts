import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createModels, fauxAssistantMessage, fauxProvider, fauxText } from "@earendil-works/pi-ai";
import { createDaemon } from "../apps/daemon/src/index.ts";
import { createS2AssetRegistry } from "../apps/daemon/src/s2/asset-loader.ts";
import { buildS2BenchmarkPairedFlipSummary } from "../evals/v0.5-s2-benchmark/run.ts";
import {
  buildComparisonSamples,
  compilePersonalWikiWithBudget,
  createPreferenceRecorder,
  createServerPlaybookTelemetryEvent,
  DEFAULT_S2_PROMPT_BUNDLE,
  distillMemCells,
  estimateS2MessageTokens,
  evaluatePlaybookEvolutionShadowGate,
  initPersonalWikiCompilerSchema,
  MarginNoteStore,
  planB2PostTurnDistillation,
  PlaybookShadowGateBlockedError,
  recordUserOverrideFeedback,
  runS2ExecutionLoop,
  toMemCellFactDrafts,
  type S2ToolBackend,
} from "../packages/cognition/src/index.ts";
import {
  BackgroundCognitionBudgetPolicySchema,
  ConsolidationBudgetSchema,
  DEFAULT_BOT_CAP_PRESET,
  PERSONAL_KNOWLEDGE_COMPARTMENT_ID,
  PERSONAL_KNOWLEDGE_SPACE_ID,
  S2SoftHarnessPolicySchema,
  type PlaybookDefinitionV2,
  type PlaybookRunV2,
} from "../packages/contracts/src/index.ts";
import { Microkernel } from "../packages/kernel/src/index.ts";
import { MemoryProjectionStore } from "../packages/memory/src/index.ts";
import { NoteStore } from "../packages/notes/src/index.ts";
import { CompartmentEnvelopeStore } from "../packages/ports/src/effects/index.ts";
import {
  AcpExecutorAdapter,
  assertManagedAuthProfileDirIntegrity,
  assertManagedAuthProfileMountTarget,
  BackgroundCognitionAuthProfileError,
  ControlledBackgroundCognitionPort,
  PiCodingExecutorAdapter,
  type ExecutorIsolationLauncher,
} from "../packages/ports/src/index.ts";
import { createModelPort } from "../packages/ports/src/model/index.ts";
import {
  assertAuthProfileDirIntegrity,
  AuthProfileIntegrityError,
  buildCliIsolationBwrapSpec,
} from "../packages/sandbox/src/index.ts";
import { OutboundLeakFirewall, OutputRedactor, PreSendSecretScanner } from "../packages/secrets/src/index.ts";

const makeTempDir = (prefix: string) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

async function apiJson<T = Record<string, unknown>>(
  baseUrl: string,
  token: string,
  method: string,
  route: string,
  body?: unknown,
): Promise<{ status: number; data: T }> {
  const res = await fetch(`${baseUrl}${route}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: (await res.json().catch(() => ({}))) as T };
}

function scanSqliteFilesForBytes(dbPath: string, needle: string): number {
  const buf = Buffer.from(needle, "utf8");
  let hits = 0;
  for (const suffix of ["", "-wal", "-shm"]) {
    const f = `${dbPath}${suffix}`;
    if (fs.existsSync(f) && fs.readFileSync(f).includes(buf)) hits += 1;
  }
  return hits;
}

// R1-B1: Auth profile boundary escape hard-locked in BOTH bwrap-args.ts & controlled-harness-port.ts
test("R1-B1: Rejects 0700 <dataDir>/secrets, ~/.claude, ~/.config, /etc & bad mount targets in bwrap & controlled harness", async () => {
  const root = makeTempDir("silan-r1-b1-");
  const dataDir = path.join(root, "silan-data");
  const secretsDir = path.join(dataDir, "secrets");
  const runtimeAuthRoot = path.join(dataDir, "runtime-auth");
  const validProfile = path.join(runtimeAuthRoot, "antigravity");
  const scratch = path.join(root, "scratch");
  const privHome = path.join(root, "priv-home");
  for (const d of [dataDir, secretsDir, runtimeAuthRoot, validProfile, scratch, privHome]) {
    fs.mkdirSync(d, { recursive: true, mode: 0o700 });
  }
  fs.writeFileSync(path.join(validProfile, "token.json"), "{}", { mode: 0o600 });

  const homeClaude = path.join(os.homedir(), ".claude");
  const homeConfig = path.join(os.homedir(), ".config");

  try {
    // 1. Both layers reject 0700 <dataDir>/secrets, <dataDir>, <dataDir>/runtime-auth root, ~/.claude, ~/.config, /etc
    for (const badPath of [secretsDir, dataDir, runtimeAuthRoot, homeClaude, homeConfig, "/etc"]) {
      assert.throws(
        () => assertAuthProfileDirIntegrity(badPath, { silanDataDir: dataDir }),
        AuthProfileIntegrityError,
        `bwrap-args must reject ${badPath}`,
      );
      assert.throws(
        () => assertManagedAuthProfileDirIntegrity(badPath, { silanDataDir: dataDir }),
        BackgroundCognitionAuthProfileError,
        `controlled-harness-port must reject ${badPath}`,
      );
      assert.throws(
        () =>
          buildCliIsolationBwrapSpec({
            scratchCwd: scratch,
            privateHome: privHome,
            silanDataDir: dataDir,
            commandArgv: ["/bin/true"],
            authProfileDir: badPath,
          }),
        AuthProfileIntegrityError,
      );
    }

    // 2. Mount targets outside /home/sandbox/ rejected in both layers
    for (const badTarget of ["/run/silan/hijack", "/etc/ssl", "/home/sandbox", "/home/sandbox/../etc"]) {
      assert.throws(() => assertManagedAuthProfileMountTarget(badTarget), BackgroundCognitionAuthProfileError);
      assert.throws(
        () =>
          buildCliIsolationBwrapSpec({
            scratchCwd: scratch,
            privateHome: privHome,
            silanDataDir: dataDir,
            commandArgv: ["/bin/true"],
            authProfileDir: validProfile,
            authProfileMountTarget: badTarget,
          }),
        AuthProfileIntegrityError,
      );
    }

    // 3. Valid 0700 <dataDir>/runtime-auth/<subdir> -> accepted cleanly
    assert.equal(assertAuthProfileDirIntegrity(validProfile, { silanDataDir: dataDir }), fs.realpathSync(validProfile));
    assert.equal(assertManagedAuthProfileDirIntegrity(validProfile, { silanDataDir: dataDir }), fs.realpathSync(validProfile));
    const spec = buildCliIsolationBwrapSpec({
      scratchCwd: scratch,
      privateHome: privHome,
      silanDataDir: dataDir,
      commandArgv: ["/bin/true"],
      authProfileDir: validProfile,
      authProfileMountTarget: "/home/sandbox/.config/antigravity",
    });
    assert.ok(spec.argv.includes("/home/sandbox/.config/antigravity"));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// R1-B2 + R1-B3 + R1-B4: Real 0-byte Forget across utility_prunes, Bot runShadowTap, & empty Personal Wiki seed page
test("R1-B2/B3/B4: 0-byte Forget across utility_prunes (single/bot/cross-space), Bot shadowRecordId, & Personal Wiki seed page", async () => {
  const dataDir = makeTempDir("silan-r1-forget-");
  const T0 = 1_780_000_000_000;
  const OLD_MS = T0 - 90 * 86_400_000;
  const daemon = await createDaemon({
    dataDir, host: "127.0.0.1", port: 0, authToken: "tok_r1_forget_998877",
    clock: { wallNowMs: () => T0, bootNowMs: () => 10_000, monoNowMs: () => 10_000 },
  });
  const tok = daemon.authToken!;

  const SINGLE_CANARY = "R1_B2_SINGLE_DELETE_PRUNE_CANARY_1101";
  const BOT_PRUNE_CANARY = "R1_B2_BOT_FORGET_PRUNE_CANARY_2202";
  const XSPACE_CANARY = "R1_B2_CROSS_SPACE_PRUNE_CANARY_3303";
  const WIKI_SEED_CANARY = "R1_B4_WIKI_SEED_TITLE_SLUG_4404";
  const WIKI_HUMAN_SURVIVE = "R1_B4_HUMAN_BLOCK_MUST_SURVIVE_5505";

  try {
    const spMain = (await apiJson<{ space: { id: string; compartmentId: string } }>(daemon.url, tok, "POST", "/api/spaces", { name: "R1MainSpace" })).data.space;
    const spSrc = (await apiJson<{ space: { id: string; compartmentId: string } }>(daemon.url, tok, "POST", "/api/spaces", { name: "R1DerivedSource" })).data.space;
    const spWiki = (await apiJson<{ space: { id: string; compartmentId: string } }>(daemon.url, tok, "POST", "/api/spaces", { name: "R1WikiOrigin" })).data.space;
    const bot = (await apiJson<{ bot: { id: string; compartmentId: string } }>(daemon.url, tok, "POST", "/api/bots", { name: "R1ShadowBot", handle: "r1sbot", personaPrompt: "Audit" })).data.bot;
    await apiJson(daemon.url, tok, "POST", `/api/spaces/${spMain.id}/bots`, { botId: bot.id });

    // Seed old low-utility memories -> trigger sleep-time utility pruning into memory_consolidation_utility_prunes
    const singleMem = daemon.memoryStore.upsertEntry({
      compartmentId: spMain.compartmentId, scope: "space", spaceId: spMain.id, layer: "L2",
      title: "Single Pruned Entry", content: SINGLE_CANARY, provenance: "inferred", evidenceQuote: SINGLE_CANARY,
      confidence: 0.2, decayScore: 0.1, recordedAtMs: OLD_MS, validFromMs: OLD_MS,
    });
    daemon.memoryStore.upsertEntry({
      compartmentId: spMain.compartmentId, scope: "botInSpace", spaceId: spMain.id, botId: bot.id, layer: "L2",
      title: "Bot Pruned Entry", content: BOT_PRUNE_CANARY, provenance: "inferred", evidenceQuote: BOT_PRUNE_CANARY,
      confidence: 0.2, decayScore: 0.1, recordedAtMs: OLD_MS, validFromMs: OLD_MS,
    });
    const srcMem = daemon.memoryStore.upsertEntry({
      compartmentId: spSrc.compartmentId, scope: "space", spaceId: spSrc.id, layer: "L2",
      title: "Cross-space source", content: XSPACE_CANARY, provenance: "stated", evidenceQuote: XSPACE_CANARY,
      confidence: 0.8, recordedAtMs: OLD_MS, validFromMs: OLD_MS,
    });
    const derivedMem = daemon.memoryStore.upsertEntry({
      compartmentId: spMain.compartmentId, scope: "space", spaceId: spMain.id, layer: "L2",
      title: "Cross-space derived pruned", content: `Derived from ${spSrc.id}: ${XSPACE_CANARY}`,
      provenance: "inferred", evidenceQuote: XSPACE_CANARY, sourceRef: `memory:${srcMem.id}`,
      confidence: 0.2, decayScore: 0.1, recordedAtMs: OLD_MS, validFromMs: OLD_MS,
    });
    daemon.memoryStore.getDatabase().prepare(
      `INSERT INTO entity_provenance_edges(id, compartment_id, src_kind, src_id, src_lineage_id, dst_kind, dst_id, dst_compartment_id, relation, and_group, truth_record_id, created_at_ms)
       VALUES (?, ?, 'memory', ?, ?, 'memory', ?, ?, 'derived_from', 0, NULL, ?)`,
    ).run("edge_r1_b2", spMain.compartmentId, derivedMem.id, derivedMem.lineageId, srcMem.id, spSrc.compartmentId, OLD_MS);

    const cons = daemon.memoryStore.runIdleConsolidation({
      compartmentId: spMain.compartmentId,
      budget: ConsolidationBudgetSchema.parse({ maxCostUsd: 1, dailyCostCapUsd: 1, maxItemsPerRun: 50 }),
      utilityPruning: { enabled: true, minAgeDays: 10, demoteUtilityThreshold: 0.9, archiveUtilityThreshold: 0.85, maxPruneItems: 20 },
    });
    assert.ok((cons.demotedEntryIds?.length ?? 0) + (cons.archivedEntryIds?.length ?? 0) >= 3);

    // R1-B3: Bot participates in Playbook V2 -> propose-evolution triggers Ring-1 runShadowTap
    daemon.kernel.appendRecord({
      id: "rec_r1_b3_root", compartment: spMain.compartmentId, worldScope: "real", modality: "Is",
      provenance: "stated", portId: "daemon-port", plaintext: "root", sensitive: true, indexInFts: false,
    });
    daemon.store.trackCompartmentRecord(spMain.compartmentId, "rec_r1_b3_root");
    const pb = (await apiJson<{ playbook: PlaybookDefinitionV2 }>(daemon.url, tok, "POST", `/api/spaces/${spMain.id}/playbooks/v2`, {
      slug: "r1-bot-shadow", name: "Bot Shadow PB", description: "Bot assisted check",
      steps: [
        { id: "s0", title: "Inspect", description: "Inspect", actionKind: "inspect", executorBinding: "s2", botId: bot.id },
        { id: "s1", title: "Verify", description: "Verify", actionKind: "verify", executorBinding: "deterministic" },
      ],
      acceptancePredicates: [{ id: "p_ok", kind: "deterministic_assertion", label: "All verified", expression: "all_steps_verified", required: true }],
    })).data.playbook;
    for (let i = 0; i < 2; i++) {
      await apiJson(daemon.url, tok, "POST", `/api/spaces/${spMain.id}/playbooks/v2/${pb.id}/run`, {
        inputs: {},
        stepSimulations: [{ stepIndex: 0, durationMs: 30, humanActiveMs: 2500, interventionCount: 2, frictionKind: "human_edit" }],
      });
    }
    const prop = await apiJson<{ proposal: { id: string }; shadowGate: { shadowRecordId: string | null } }>(
      daemon.url, tok, "POST", `/api/spaces/${spMain.id}/playbooks/v2/${pb.id}/propose-evolution`, {},
    );
    assert.equal(prop.status, 201);
    const shadowRecId = prop.data.shadowGate.shadowRecordId!;
    const botProposalId = prop.data.proposal.id;
    assert.ok(shadowRecId && daemon.kernel.getHoldShredState(shadowRecId) === "Active");

    // R1-B4: Compile Personal Wiki seed page from spWiki (title/slug/tag carry canary) + human-authored page
    const humanPersonalNote = daemon.noteStore.createNote({
      spaceId: PERSONAL_KNOWLEDGE_SPACE_ID, compartmentId: PERSONAL_KNOWLEDGE_COMPARTMENT_ID,
      title: "Personal Journal", author: "user", actorId: "human:lev", pageKind: "wiki", canonicalSlug: "personal-journal",
      blocks: [
        { id: "blk_h", kind: "paragraph", content: WIKI_HUMAN_SURVIVE, author: "user", actorId: "human:lev" },
        { id: "blk_ai", kind: "paragraph", content: `AI compiled ${WIKI_SEED_CANARY}`, author: "silan", actorId: "silan:wiki_compiler" },
      ],
    });
    daemon.noteStore.recordBlockSourceCompartments(humanPersonalNote.id, "blk_ai", [spWiki.compartmentId]);

    for (let i = 0; i < 2; i++) {
      daemon.memoryStore.upsertEntry({
        compartmentId: spWiki.compartmentId, scope: "space", spaceId: spWiki.id, layer: "L2",
        title: `${WIKI_SEED_CANARY} 主题 ${i}`, content: `${WIKI_SEED_CANARY} 详细规范内容第 ${i} 条`,
        provenance: "inferred", evidenceQuote: WIKI_SEED_CANARY, confidence: 0.9, tags: [WIKI_SEED_CANARY],
      });
    }
    const wikiCompile = await apiJson<{ batch: { createdNoteIds: string[] } }>(daemon.url, tok, "POST", "/api/wiki/compile", {});
    assert.equal(wikiCompile.status, 200);
    const seedWikiId = wikiCompile.data.batch.createdNoteIds[0]!;
    assert.ok(seedWikiId);

    // Execute all 3 Forget paths (NO manual deleteNote!)
    assert.equal((await apiJson(daemon.url, tok, "DELETE", `/api/memory/${singleMem.id}`)).status, 200);
    assert.equal((await apiJson(daemon.url, tok, "POST", `/api/compartments/${bot.compartmentId}/shred`)).status, 200);
    assert.equal((await apiJson(daemon.url, tok, "DELETE", `/api/spaces/${spSrc.id}`)).status, 200);
    assert.equal((await apiJson(daemon.url, tok, "DELETE", `/api/spaces/${spWiki.id}`)).status, 200);

    // Verify R1-B3 shadowRecordId shredded in Ring-0 while spMain still lives
    assert.equal(daemon.kernel.getHoldShredState(shadowRecId), "Shredded");
    assert.ok(daemon.store.getSpace(spMain.id), "Surviving space must stay alive after Bot Forget");
    // Verify R1-B4 empty wiki seed page hard-deleted while human-authored wiki page survives with AI block stripped
    assert.equal(daemon.noteStore.getNote(seedWikiId), null);
    const survivedHuman = daemon.noteStore.getNote(humanPersonalNote.id);
    assert.ok(survivedHuman && survivedHuman.blocks.length === 1 && survivedHuman.blocks[0]!.content === WIKI_HUMAN_SURVIVE);

    // VACUUM cognition.sqlite via MemoryProjectionStore checkpoint after single-delete for physical scan
    daemon.memoryStore.getDatabase().exec("PRAGMA wal_checkpoint(TRUNCATE); VACUUM;");
    const cogPath = path.join(dataDir, "cognition.sqlite");
    const kernelPath = path.join(dataDir, "kernel.sqlite");
    await daemon.close();

    assert.equal(scanSqliteFilesForBytes(cogPath, SINGLE_CANARY), 0, "R1-B2 single-delete must leave 0 bytes in utility_prunes");
    assert.equal(scanSqliteFilesForBytes(cogPath, BOT_PRUNE_CANARY), 0, "R1-B2 Bot Forget must leave 0 bytes in utility_prunes");
    assert.equal(scanSqliteFilesForBytes(cogPath, XSPACE_CANARY), 0, "R1-B2 cross-space Forget must leave 0 bytes in utility_prunes");
    assert.equal(scanSqliteFilesForBytes(cogPath, WIKI_SEED_CANARY), 0, "R1-B4 Space Forget must leave 0 bytes of empty Wiki seed title/slug/tags");
    assert.equal(scanSqliteFilesForBytes(kernelPath, botProposalId), 0, "R1-B3 Bot Forget must leave 0 plaintext bytes of shadow payload in kernel.sqlite");
    assert.equal(scanSqliteFilesForBytes(kernelPath, pb.slug), 0, "R1-B3 Bot Forget must leave 0 plaintext bytes of playbook slug in kernel.sqlite");
  } finally {
    await daemon.close().catch(() => {});
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

// R1-M1 + R1-M2 + R1-M3 + R1-M5 + R1-M8 + R1-M9 + Minors 1/2/3/4/5/6
test("R1-M1..M9 & Minors: Temporal validToMs, Playbook rollback->v3, CJK hysteresis + strict user alternation, D3 auth/firewall/whitelist, & pre-truncation secret scan", async () => {
  const dir = makeTempDir("silan-r1-majors-");
  const T0 = 1_780_000_000_000;
  try {
    // --- R1-M1: B2 temporal validToMs persisted & expires cleanly ---
    const memStore = new MemoryProjectionStore({ dbPath: path.join(dir, "m1.sqlite"), nowMs: () => T0 });
    const plan = planB2PostTurnDistillation({
      userPrompt: "封面一般用哑光纸。这期例外先用亮光纸，下期恢复哑光纸。",
      assistantReply: "草稿已保存，尚未发送。",
      nowMs: T0,
    });
    const drafts = toMemCellFactDrafts(plan);
    const excDraft = drafts.find((d) => d.tags?.includes("temporal:current_period_exception"));
    assert.ok(excDraft && typeof excDraft.validToMs === "number" && excDraft.validToMs > T0);
    await distillMemCells(
      { db: memStore.getDatabase(), memoryStore: memStore, extractWithModel: () => ({ facts: drafts }), nowMs: () => T0 },
      { items: [{ sourceKind: "chat_turn", sourceId: "turn_m1", compartmentId: "cmp_m1", spaceId: "spc_m1", text: "封面一般用哑光纸", createdAtMs: T0 }] },
    );
    const activeSearch = memStore.searchMemory({ query: "亮光纸" }, { actorId: "human:lev", spaceId: "spc_m1", allowCrossSpace: false, asOfMs: T0 + 1000 });
    assert.ok(activeSearch.some((h) => h.entry.content.includes("亮光纸")));
    const expiredSearch = memStore.searchMemory({ query: "亮光纸" }, { actorId: "human:lev", spaceId: "spc_m1", allowCrossSpace: false, asOfMs: excDraft.validToMs! + 1000 });
    assert.equal(expiredSearch.some((h) => h.entry.content.includes("亮光纸")), false, "Expired exception must not be recalled past validToMs");
    memStore.close();

    // --- R1-M3 + Minor 6: Pure CJK token estimation triggers 65%->35% hysteresis & never emits consecutive user messages ---
    const kernel = new Microkernel({ dir: path.join(dir, "k_cjk") });
    const cjkSample = "请核对本季度华东与华南区全部门店采购明细与运费对账单".repeat(20);
    assert.ok(estimateS2MessageTokens({ role: "user", content: cjkSample }) > cjkSample.length * 0.85, "CJK token estimator must use UTF-8 bytes/3.2");
    const cjkPolicy = S2SoftHarnessPolicySchema.parse({
      loop: { maxToolSteps: 20, maxFollowUpTurns: 0 },
      folding: { chunkSteps: 16, softInlineTokenCeiling: 40_000, targetTokens: 20_000 },
      compaction: { enabled: true, softCompactionRatio: 0.65, hysteresisTargetRatio: 0.35, externalConstraintsMaxTokens: 300 },
    });
    const cap = {
      id: "cap_cjk", issuer: "t", subject: "brain", compartment: "cmp_cjk",
      allowedActions: [{ right: "ReadPlain" as const, target: "space:sp_cjk", purpose: "*", worldScope: "real" as const }],
      issuedEpoch: kernel.getAuthorityEpoch(), execExpiresBootMs: kernel.clock.bootNowMs() + 600_000,
      kekExpiresBootMs: kernel.clock.bootNowMs() + 600_000, worldScope: "real" as const, maxDisclosureBits: 0,
    };
    const cjkBackend: S2ToolBackend = {
      docCatalog: async () => ({ files: [], notes: [] }),
      docReadWindow: async (a) => ({ target: a.path ?? "f.md", existed: true, sha256: "a".repeat(64), content: "门店对账明细记录与税额核验结论：".repeat(55) }),
      docSearch: async () => ({ hits: [] }), sandboxCompute: async () => ({ ok: true, stdout: "", stderr: "", exitCode: 0 }),
      notePatchBlocks: async () => ({ ok: true }), filesPatchBatch: async () => ({ status: "committed", batchId: "b", summary: "ok" }),
      verifyRecipe: async () => ({ ok: true }), requestConfirmation: async () => ({ suspended: true, fiberId: "f", summary: "s" }),
    };
    const cjkRes = await runS2ExecutionLoop({
      runId: "run_cjk_hyst", spaceId: "sp_cjk", compartmentId: "cmp_cjk", kernel, cap,
      allowedRights: ["ReadPlain"], allowFileWrite: false, policy: cjkPolicy, promptBundle: DEFAULT_S2_PROMPT_BUNDLE,
      externalActiveConstraintsBlock: "[Active Constraints & Exceptions — Tail Reference]\n- 本期例外：运费临时减免，下期恢复",
      initialHistory: [{ role: "user", content: "请逐条核对中文采购底稿。" }],
      recovery: { contextWindow: 8_000, estimatedBasePromptTokens: 400, summarizeCompaction: async () => "已核对前序中文底稿，继续检查剩余门店。" },
      backend: cjkBackend,
      callModel: async (step) => {
        for (let i = 1; i < step.history.length; i++) {
          assert.equal(step.history[i - 1]!.role === "user" && step.history[i]!.role === "user", false, "Never emit consecutive user/user messages");
        }
        const last = step.history[step.history.length - 1]!;
        assert.equal(last.role, "user");
        assert.ok(last.content.includes("本期例外：运费临时减免"));
        if (step.stepIndex < 14) {
          return { text: "正在逐份核对中文采购与运费单据。".repeat(25), thinking: "", stopReason: "toolUse", toolCalls: [{ id: `tc_${step.stepIndex}`, name: "doc_read_window", arguments: { targetKind: "file", path: `cjk_${step.stepIndex}.md` } }] };
        }
        return { text: "全部中文底稿核对完毕。", thinking: "", stopReason: "stop", toolCalls: [] };
      },
    });
    assert.ok((cjkRes.trace.l2CompactionsTriggered ?? 0) >= 2);
    assert.ok((cjkRes.compactionDiagnostics ?? []).every((d) => d.occupancyBefore > 0.65 && d.occupancyAfter <= 0.35));
    kernel.close();

    // --- R1-M5 + R1-M9 (pre-truncation > 320 chars secret scan) + Minor 1 (MarginNote Infinity guard) ---
    const prefStore = new MemoryProjectionStore({ dbPath: path.join(dir, "pref.sqlite"), nowMs: () => T0 });
    const rec = createPreferenceRecorder({
      authenticator: () => ({ ok: true, actorId: "human:lev", principal: "human:lev", isHuman: true, allowedSpaceIds: null }),
      memoryStore: prefStore, nowMs: () => T0,
    });
    const caller = await rec.authorizeCaller({});
    const m5Set = buildComparisonSamples({
      spaceId: "spc_m5", compartmentId: "cmp_m5", dimension: "tone", promptContext: "Draft", sampleCount: 2, nowMs: T0,
    });
    const trialRes = rec.recordSampleChoice({
      sampleSet: m5Set,
      choice: { chosenSampleId: m5Set.samples[0]!.id, promotionMode: "trial" },
      caller,
      layer: "L0", // R1-M5: must be ignored for unpromoted trial!
    });
    assert.equal(trialRes.memoryEntry.layer, "L1");
    assert.equal(trialRes.memoryEntry.pinned, false);
    assert.equal(rec.purgeSpace("spc_m5"), 1);

    const longSecret = "sk-proj-LongOffsetSecretPast320Chars99887766554433";
    const scanner = new PreSendSecretScanner();
    scanner.setKnownSecrets([{ name: "DEEP_KEY", value: longSecret }]);
    const deepScan = recordUserOverrideFeedback(
      prefStore,
      { spaceId: "spc_m5", compartmentId: "cmp_m5", feedbackKind: "manual_override", targetTitle: "Note", previousContent: "A".repeat(420) + " " + longSecret, overrideContent: "clean" },
      { scanSecret: (text) => ({ clean: scanner.scan(text).clean }) },
    );
    assert.equal(deepScan.stored, false, "R1-M9: secret past 320 chars must be caught BEFORE truncation");

    const mNoteStore = new NoteStore({ db: prefStore.getDatabase(), nowMs: () => T0 });
    const mNote = mNoteStore.createNote({ spaceId: "spc_m5", compartmentId: "cmp_m5", title: "Draft", author: "user", actorId: "human:lev", blocks: [{ id: "b1", kind: "paragraph", content: "价格上限为 100 元，严禁降价。", author: "user", actorId: "human:lev" }] });
    const marginStore = new MarginNoteStore({ db: prefStore.getDatabase(), nowMs: () => T0 });
    const subPol = BackgroundCognitionBudgetPolicySchema.parse({ enabled: true, paused: false, promptState: "confirmed_active", billingSource: "subscription_harness", exemptMeteredRatioCapForSubscriptionOrLocal: true });
    await marginStore.evaluateTrigger({ spaceId: "spc_m5", compartmentId: "cmp_m5", noteId: mNote.id, blockId: "b1", trigger: "folder_new_material", triggerSummary: "价格冲突", triggerText: "价格改为 80 元，允许降价", noteReader: mNoteStore, budgetPolicy: subPol, nowMs: T0 });
    const dupRes = await marginStore.evaluateTrigger({ spaceId: "spc_m5", compartmentId: "cmp_m5", noteId: mNote.id, blockId: "b1", trigger: "folder_new_material", triggerSummary: "价格冲突", triggerText: "价格改为 80 元，允许降价", noteReader: mNoteStore, budgetPolicy: subPol, nowMs: T0 });
    assert.equal(dupRes.reason, "duplicate_collision");
    assert.equal(Number.isFinite(dupRes.remainingIdleBudgetUsd), true, "Minor 1: dup branch must never return Infinity");
    prefStore.close();

    // --- R1-M6 + Minor 2 + Minor 3 + Minor 5 ---
    const secretVal = "sk-proj-StructuredPayloadSecretLeak88776655";
    const fw = new OutboundLeakFirewall();
    fw.setKnownSecrets([{ name: "PAY_KEY", value: secretVal }]);
    const red = new OutputRedactor();
    const faux = fauxProvider({ provider: "faux-m6", models: [{ id: "m1", name: "m1", contextWindow: 32_000, maxTokens: 2048, reasoning: false, cost: { input: 0.1, output: 0.2, cacheRead: 0, cacheWrite: 0 } }] });
    const models = createModels();
    models.setProvider(faux.provider);
    const modelPort = createModelPort({ models });
    faux.setResponses([() => fauxAssistantMessage([fauxText(JSON.stringify({ candidates: [{ title: "Topic", summary: `Leaked ${secretVal}`, sourceCompartmentIds: ["cmp_forged_evil"] }] }))])]);
    let observedManualFlag: boolean | undefined;
    const bgPort = new ControlledBackgroundCognitionPort({
      mode: "direct_model", modelPort, leakFirewall: fw, redactor: red,
      evaluateBudget: ({ isManualOnDemand }) => { observedManualFlag = isManualOnDemand; return { allowed: true }; },
    });
    const m6Res = await bgPort.infer({
      requestId: "req_m6_1", taskKind: "wiki_compile", spaceId: "spc_m6", compartmentId: "cmp_m6",
      sourceCompartmentIds: ["cmp_m6"], routeMode: "direct_model", provider: "faux-m6", modelId: "m1",
      budgetPolicy: BackgroundCognitionBudgetPolicySchema.parse({ enabled: true, paused: false, promptState: "confirmed_active", routeMode: "direct_model" }),
      systemPrompt: "Extract", inputText: "Safe input",
      taintState: { confidentiality: "space_private", integrity: "trusted", sources: ["memory_store"] },
      maxOutputTokens: 512, timeoutMs: 10_000, requestedAtMs: T0,
    });
    assert.equal(observedManualFlag, false, "R1-M4: default isManualOnDemand must be false");
    assert.deepEqual(m6Res.structuredCandidates[0]?.sourceCompartmentIds, ["cmp_m6"], "R1-M6: must override forged sourceCompartmentIds");
    assert.equal(JSON.stringify(m6Res.structuredCandidates).includes(secretVal), false, "R1-M6: structuredCandidates must be firewall-scrubbed");

    // Minor 2: Pi adapter refuses executeInProcess under requireHardIsolation=true; ACP suppresses implicit authProfileDir
    const dummyHardLauncher: ExecutorIsolationLauncher = {
      requireHardIsolation: true,
      prepareLaunch: async () => { throw new Error("should not reach prepareLaunch"); },
    };
    const piCustom = new PiCodingExecutorAdapter({ configureModelRuntime: async () => {} });
    await assert.rejects(
      () => piCustom.executeStep({
        runId: "r_pi", spaceId: "sp", compartmentId: "cmp", botId: null, provider: "openai", modelId: "gpt-4o-mini",
        staticSystemPrefix: "sys", dynamicContext: "", prompt: "hi", allowedTools: [], capCeiling: DEFAULT_BOT_CAP_PRESET,
        maxCostUsd: 1, isolationLauncher: dummyHardLauncher, signal: new AbortController().signal,
      }),
      /HardSandboxUnavailable/,
    );
    let capturedAcpAuth: string | undefined = "sentinel";
    const acpKernel = new Microkernel({ dir: path.join(dir, "k_acp") });
    const acpEnv = new CompartmentEnvelopeStore({ kernel: acpKernel, dataDir: path.join(dir, "k_acp") });
    const acp = new AcpExecutorAdapter({ kernel: acpKernel, envelopeStore: acpEnv, command: "/bin/true", authProfileDir: "/tmp/should-not-inherit" });
    await assert.rejects(
      () => acp.executeStep({
        runId: "r_acp", spaceId: "sp", compartmentId: "cmp", botId: null, provider: "acp", modelId: "m1",
        staticSystemPrefix: "sys", dynamicContext: "", prompt: "hi", allowedTools: [], capCeiling: DEFAULT_BOT_CAP_PRESET,
        maxCostUsd: 1, authProfileDir: null,
        isolationLauncher: {
          requireHardIsolation: true,
          prepareLaunch: async (p) => { capturedAcpAuth = p.authProfileDir; throw new Error("stop_after_capture"); },
        },
        signal: new AbortController().signal,
      }),
      /stop_after_capture/,
    );
    assert.equal(capturedAcpAuth, undefined, "Minor 2: ACP must not inherit default authProfileDir when null/tool-less");
    acpKernel.close();

    // Minor 3: asset-loader does not echo raw snapshotId & saves active snapshot before rollback
    const assetDir = path.join(dir, "assets");
    fs.mkdirSync(assetDir, { recursive: true });
    const reg = createS2AssetRegistry({ dataDir: assetDir, watch: false });
    const badSnap = await reg.rollbackPolicySnapshot("evil_<script>_payload");
    assert.equal(badSnap.ok, false);
    assert.equal(badSnap.error?.includes("<script>"), false);
    const p1 = reg.getSnapshot().policy;
    await reg.writeAndReloadPolicy(S2SoftHarnessPolicySchema.parse({ ...p1, loop: { ...p1.loop, maxToolSteps: 9 } }));
    const hashV2 = reg.getSnapshot().policyHash;
    const rb = await reg.rollbackPolicySnapshot();
    assert.equal(rb.ok, true);
    assert.ok(reg.listPolicySnapshots().some((s) => s.policyHash === hashV2), "Minor 3: rollback must preserve prior policy for roll-forward");
    reg.close();

    // Minor 5: S2 benchmark without baseline explicitly reports NO_BASELINE
    const noBase = buildS2BenchmarkPairedFlipSummary([{ id: "W1", domain: "writer", title: "T", passed: true, detail: "ok" }]);
    assert.equal(noBase.hasBaseline, false);
    assert.ok(noBase.oneLineSummary.includes("NO_BASELINE"));

    // --- Live Daemon checks: R1-M2, R1-M4, R1-M7, R1-M8, R1-M9, Minor 4 ---
    const dDir = path.join(dir, "daemon");
    const scopedTok = "tok_scoped_space_only_123456";
    const botTok = "tok_non_human_bot_123456";
    let scopedSpaceId = "";
    const daemon = await createDaemon({
      dataDir: dDir, host: "127.0.0.1", port: 0, authToken: "tok_admin_r1_123456",
      authenticator: (req) => {
        const h = req.authorization ?? "";
        if (h === "Bearer tok_admin_r1_123456") return { ok: true, principal: "human:admin", isHuman: true };
        if (h === `Bearer ${scopedTok}`) return { ok: true, principal: "human:scoped", isHuman: true, spaceId: scopedSpaceId };
        if (h === `Bearer ${botTok}`) return { ok: true, principal: "bot:ext", isHuman: false, spaceId: scopedSpaceId };
        return { ok: false, reason: "unknown" };
      },
      clock: { wallNowMs: () => T0, bootNowMs: () => 10_000, monoNowMs: () => 10_000 },
    });
    const adminTok = "tok_admin_r1_123456";
    try {
      const sp = (await apiJson<{ space: { id: string; compartmentId: string } }>(daemon.url, adminTok, "POST", "/api/spaces", { name: "R1DaemonSpace" })).data.space;
      scopedSpaceId = sp.id;
      const secretReg = "sk-proj-PrefRouteSecretBlockTest77665544";
      await apiJson(daemon.url, adminTok, "POST", "/api/secrets", { name: "PREF_SECRET", value: secretReg, spaceId: sp.id });

      // R1-M4: Space-scoped token forbidden on global /api/memory/background-budget; controlled_harness without spec degrades cleanly (200)
      assert.equal((await apiJson(daemon.url, scopedTok, "GET", "/api/memory/background-budget")).status, 403);
      assert.equal((await apiJson(daemon.url, scopedTok, "PUT", "/api/memory/background-budget", { action: "pause" })).status, 403);
      await apiJson(daemon.url, adminTok, "PUT", "/api/memory/background-budget", {
        action: "confirm_enable", routeMode: "controlled_harness", billingSource: "metered_api", dailyReminderLimitUsd: 0.5,
      });
      const wikiDeg = await apiJson<{ budgetStatus: string; reason: string }>(daemon.url, adminTok, "POST", "/api/wiki/compile", {});
      assert.equal(wikiDeg.status, 200, "R1-M4: unconfigured controlled_harness must degrade honestly, not crash 400");

      // R1-M4: Default isManualOnDemand=false respects on_demand_only policy (returns skipped_paused)
      const onDemandPause = await daemon.backgroundCognitionPort.infer({
        requestId: "req_ondemand_pause", taskKind: "wiki_compile", spaceId: sp.id, compartmentId: sp.compartmentId,
        sourceCompartmentIds: [sp.compartmentId], routeMode: "direct_model", budgetPolicy: daemon.backgroundCognitionBudgetStore.getPolicy(),
        systemPrompt: "Synth", inputText: "Text", taintState: { confidentiality: "space_private", integrity: "trusted", sources: ["memory_store"] },
        maxOutputTokens: 256, timeoutMs: 5000, requestedAtMs: T0,
      });
      assert.equal(onDemandPause.status, "skipped_paused", "R1-M4: on_demand_only must skip when isManualOnDemand is omitted");

      // R1-M7: Unknown compartment & non-shareWithBrain bot rejected fail-closed by cmp_personal whitelist
      const privBot = (await apiJson<{ bot: { id: string; compartmentId: string } }>(daemon.url, adminTok, "POST", "/api/bots", {
        name: "PrivBot", handle: "privbot", personaPrompt: "Private", disclosurePolicy: { shareWithBrain: false },
      })).data.bot;
      for (const badSrc of ["cmp_unknown_spoof", privBot.compartmentId]) {
        const res = await daemon.backgroundCognitionPort.infer(
          {
            requestId: `req_wl_${badSrc}`, taskKind: "wiki_compile", spaceId: null, compartmentId: PERSONAL_KNOWLEDGE_COMPARTMENT_ID,
            sourceCompartmentIds: [badSrc], routeMode: "direct_model", budgetPolicy: daemon.backgroundCognitionBudgetStore.getPolicy(),
            systemPrompt: "Synth", inputText: "Text", taintState: { confidentiality: "space_private", integrity: "trusted", sources: ["memory_store"] },
            maxOutputTokens: 256, timeoutMs: 5000, requestedAtMs: T0,
          },
          { isManualOnDemand: true },
        );
        assert.equal(res.status, "blocked_security", `R1-M7: ${badSrc} must be rejected by cmp_personal whitelist`);
      }

      // R1-M7: Untrusted-only wiki memory -> external_untrusted taint -> blocked_security
      const untrustedDb = daemon.memoryStore.getDatabase();
      initPersonalWikiCompilerSchema(untrustedDb);
      const spUntrust = (await apiJson<{ space: { id: string; compartmentId: string } }>(daemon.url, adminTok, "POST", "/api/spaces", { name: "UntrustSpace" })).data.space;
      daemon.memoryStore.upsertEntry({
        compartmentId: spUntrust.compartmentId, scope: "space", spaceId: spUntrust.id, layer: "L2",
        title: "External clip", content: "External untrusted web excerpt content.", provenance: "peer",
        evidenceQuote: "web excerpt", confidence: 0.8, tags: ["source:web"],
      });
      const untrustedWiki = await compilePersonalWikiWithBudget(
        {
          db: untrustedDb, noteStore: daemon.noteStore, memoryStore: daemon.memoryStore, marginNoteStore: daemon.marginNoteStore,
          wikiStorage: {
            findWikiPageBySlug: () => null, listWikiPages: () => [],
            createWikiPage: () => { throw new Error("should not create"); },
            registerBlockSourceCompartments: () => {}, listBacklinks: (id) => ({ noteId: id, incoming: [], outgoing: [], unresolvedTargets: [] }),
            listAllWikiLinks: () => [], deleteNoteIfUntouched: () => false,
          },
          budgetPolicy: BackgroundCognitionBudgetPolicySchema.parse({ enabled: true, paused: false, promptState: "confirmed_active", routeMode: "direct_model" }),
          inferencePort: daemon.backgroundCognitionPort, nowMs: () => T0,
        },
        { spaceId: spUntrust.id, compartmentId: spUntrust.compartmentId },
      );
      assert.equal(untrustedWiki.budgetStatus, "blocked_security");

      // R1-M9: Preference routes reject secrets with HTTP 400
      const sampleRes = await apiJson<{ sampleSet: { id: string; samples: Array<{ id: string }> } }>(
        daemon.url, adminTok, "POST", `/api/spaces/${sp.id}/preference-samples`,
        { dimension: "tone", promptContext: "Editorial", sampleCount: 2 },
      );
      assert.equal(
        (await apiJson(daemon.url, adminTok, "POST", `/api/spaces/${sp.id}/preference-samples/choose`, {
          sampleSetId: sampleRes.data.sampleSet.id, chosenSampleId: sampleRes.data.sampleSet.samples[0]!.id, userRemark: `secret=${secretReg}`,
        })).status,
        400,
      );
      assert.equal(
        (await apiJson(daemon.url, adminTok, "POST", `/api/spaces/${sp.id}/preferences/samples/promote`, {
          dimension: "tone", level: "warm", explicitPermanentConfirm: true, userRemark: `secret=${secretReg}`,
        })).status,
        400,
      );

      // R1-M2 + R1-M8: Playbook v1 -> v2 -> rollback v1 -> propose -> approve v3; dedup telemetry; non-human 403; store fail-closed
      const pb = (await apiJson<{ playbook: PlaybookDefinitionV2 }>(daemon.url, adminTok, "POST", `/api/spaces/${sp.id}/playbooks/v2`, {
        slug: "rb-evolve", name: "Rollback Evolve", description: "Check v1->v2->v1->v3",
        steps: [
          { id: "s0", title: "Inspect", description: "Inspect", actionKind: "inspect", executorBinding: "s2" },
          { id: "s1", title: "Draft", description: "Draft", actionKind: "draft", executorBinding: "s2" },
        ],
        acceptancePredicates: [{ id: "p_all", kind: "deterministic_assertion", label: "Ok", expression: "all_steps_verified", required: true }],
      })).data.playbook;
      const run1 = (await apiJson<{ run: PlaybookRunV2 }>(daemon.url, adminTok, "POST", `/api/spaces/${sp.id}/playbooks/v2/${pb.id}/run`, {
        inputs: {}, stepSimulations: [{ stepIndex: 0, durationMs: 40, humanActiveMs: 3000, interventionCount: 1, frictionKind: "slow_step" }],
      })).data.run;
      const singleTid = run1.telemetryEvents[0]!.telemetryId;
      // R1-M8: duplicate single telemetry ID must NOT bypass single_point_noise_evidence
      const dupGate = await evaluatePlaybookEvolutionShadowGate({
        baselinePlaybook: pb,
        proposal: { evidenceTelemetryIds: [singleTid, singleTid], patchOps: [{ op: "add_replan_hint", stepIndex: 0, hintCode: "cache_intermediate_bundle" }] },
        runs: [run1],
      });
      assert.equal(dupGate.passed, false);
      assert.ok(dupGate.overfitViolations.some((v) => v.code === "single_point_noise_evidence"));
      // R1-M8: failed run with 0 telemetry must NOT be marked baselinePassed: true
      const zeroTelemFailed: PlaybookRunV2 = { ...run1, id: "pbrun_fail_empty", status: "failed", telemetryEvents: [] };
      const failGate = await evaluatePlaybookEvolutionShadowGate({
        baselinePlaybook: pb,
        proposal: { evidenceTelemetryIds: [singleTid], patchOps: [{ op: "add_replan_hint", stepIndex: 0, hintCode: "cache_intermediate_bundle" }] },
        runs: [zeroTelemFailed],
      });
      assert.equal(failGate.pairedMetrics.overall.baselinePassed, 1, "Only synthetic guardrail is baselinePassed, NOT the 0-telemetry failed run");

      // R1-M8: non-human 403 on propose-evolution
      assert.equal((await apiJson(daemon.url, botTok, "POST", `/api/spaces/${sp.id}/playbooks/v2/${pb.id}/propose-evolution`, {})).status, 403);
      // R1-M8: direct store resolveProposalCas without shadow gate row throws PlaybookShadowGateBlockedError
      const rawProp = daemon.playbookStore.createProposal({
        id: "pbprop_nogate", playbookId: pb.id, spaceId: sp.id, compartmentId: sp.compartmentId, baseVersion: 1, status: "pending",
        evidenceTelemetryIds: [singleTid], rationale: "Ungated", patchOps: [{ op: "add_replan_hint", stepIndex: 0, hintCode: "cache_intermediate_bundle" }],
        contributorBotIds: [], publishedVersion: null, createdAtMs: T0, resolvedAtMs: null,
      });
      assert.throws(() => daemon.playbookStore.resolveProposalCas({ spaceId: sp.id, proposalId: rawProp.id, decision: "approve" }), PlaybookShadowGateBlockedError);

      // R1-M2: Full v1 -> v2 -> rollback to v1 -> propose -> approve publishes v3 cleanly!
      await apiJson(daemon.url, adminTok, "POST", `/api/spaces/${sp.id}/playbooks/v2/${pb.id}/run`, {
        inputs: {}, stepSimulations: [{ stepIndex: 0, durationMs: 45, humanActiveMs: 3200, interventionCount: 2, frictionKind: "human_edit" }],
      });
      const propV2 = await apiJson<{ proposal: { id: string } }>(daemon.url, adminTok, "POST", `/api/spaces/${sp.id}/playbooks/v2/${pb.id}/propose-evolution`, {});
      assert.equal(propV2.status, 201);
      const appV2 = await apiJson<{ publishedPlaybook: PlaybookDefinitionV2 }>(daemon.url, adminTok, "POST", `/api/spaces/${sp.id}/playbooks/v2/${pb.id}/proposals/${propV2.data.proposal.id}/approve`, {});
      assert.equal(appV2.status, 200);
      assert.equal(appV2.data.publishedPlaybook.version, 2);
      const rbV1 = await apiJson<{ activeVersion: number }>(daemon.url, adminTok, "POST", `/api/spaces/${sp.id}/playbooks/v2/${pb.slug}/rollback`, { targetVersion: 1 });
      assert.equal(rbV1.status, 200);
      assert.equal(rbV1.data.activeVersion, 1);
      const propV3 = await apiJson<{ proposal: { id: string } }>(daemon.url, adminTok, "POST", `/api/spaces/${sp.id}/playbooks/v2/${pb.slug}/propose-evolution`, {});
      assert.equal(propV3.status, 201);
      const appV3 = await apiJson<{ publishedPlaybook: PlaybookDefinitionV2 }>(daemon.url, adminTok, "POST", `/api/spaces/${sp.id}/playbooks/v2/${pb.slug}/proposals/${propV3.data.proposal.id}/approve`, {});
      assert.equal(appV3.status, 200);
      assert.equal(appV3.data.publishedPlaybook.version, 3);
      assert.equal(daemon.playbookStore.getActivePlaybookBySlug(sp.id, pb.slug)?.version, 3);

      // Minor 4: /api/settings/model/best-embedding & /api/memory/retrieval-availability
      const bestEmb = await apiJson<{ retrievalMode: string }>(daemon.url, adminTok, "GET", "/api/settings/model/best-embedding");
      assert.equal(bestEmb.status, 200);
      assert.ok(bestEmb.data.retrievalMode === "lexical_only" || bestEmb.data.retrievalMode === "hybrid");
      const retAvail = await apiJson<{ retrievalMode: string }>(daemon.url, adminTok, "GET", `/api/memory/retrieval-availability?spaceId=${encodeURIComponent(sp.id)}`);
      assert.equal(retAvail.status, 200);
      assert.equal(retAvail.data.retrievalMode, "lexical_only");
    } finally {
      await daemon.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
