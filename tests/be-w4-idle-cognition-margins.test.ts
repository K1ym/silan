import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createModels, fauxAssistantMessage, fauxProvider, fauxText } from "@earendil-works/pi-ai";
import { Hono } from "hono";
import { createInitialPurgeCounters, initializeBackgroundCognitionServices, initializeCognitionStores } from "../apps/daemon/src/bootstrap-stores.ts";
import { createDaemon } from "../apps/daemon/src/index.ts";
import { registerDailyRoutes } from "../apps/daemon/src/routes/daily.ts";
import { registerMemoryConsolidationRoutes } from "../apps/daemon/src/routes/memory-consolidation.ts";
import { registerWikiRoutes } from "../apps/daemon/src/routes/wiki.ts";
import { createReadOnlyFolderSnapshotProvider } from "../apps/daemon/src/services/folder-snapshot.ts";
import { IdleCognitionScheduler } from "../apps/daemon/src/services/idle-cognition-scheduler.ts";
import { DaemonStore } from "../apps/daemon/src/stores/daemon-store.ts";
import type { DaemonAuthContext, DaemonSessionLockSignal, DaemonVariables } from "../apps/daemon/src/types.ts";
import { Microkernel } from "../packages/kernel/src/index.ts";
import { createWikiNoteStoragePort } from "../packages/notes/src/index.ts";
import { ExecutorRegistry, ModelPort } from "../packages/ports/src/index.ts";
import { CredentialVault, OutboundLeakFirewall, OutputRedactor, PreSendSecretScanner } from "../packages/secrets/src/index.ts";

const T0 = 1_766_800_000_000;
const makeTmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));

function createTestEnv(initialNow = T0) {
  let now = initialNow;
  const dir = makeTmp("silan-w4b-");
  const kernel = new Microkernel({ dir });
  const store = new DaemonStore({ dataDir: dir, nowMs: () => now, initialBudget: { dailyLimitUsd: 1.0, perTaskLimitUsd: 0.5 } });
  const cog = initializeCognitionStores({ dataDir: dir, store, nowMs: () => now, purgeCountersRef: createInitialPurgeCounters() });
  const vault = new CredentialVault({ secretsDir: path.join(dir, "secrets"), nowMs: () => now });
  const redactor = new OutputRedactor(), scanner = new PreSendSecretScanner(), leakFirewall = new OutboundLeakFirewall();
  const folderSnapshotProvider = createReadOnlyFolderSnapshotProvider({ secretsDir: path.join(dir, "secrets"), preimageDir: path.join(dir, "preimages"), kernelDir: dir });
  const initBg = (opts: { modelPort?: ModelPort; resolveDirectModel?: Parameters<typeof initializeBackgroundCognitionServices>[0]["resolveDirectModel"] } = {}) =>
    initializeBackgroundCognitionServices({
      dataDir: dir, daemonHost: "127.0.0.1", getDaemonPort: () => 4731, store, memoryStore: cog.memoryStore,
      executorRegistry: new ExecutorRegistry([]), modelPort: opts.modelPort ?? new ModelPort({ models: createModels(), nowMs: () => now }),
      leakFirewall, redactor, globalRedactor: redactor, scanner, nowMs: () => now,
      ...(opts.resolveDirectModel ? { resolveDirectModel: opts.resolveDirectModel } : {}),
    });
  return {
    dir, kernel, store, cog, vault, redactor, scanner, leakFirewall, folderSnapshotProvider, initBg,
    getNow: () => now, advance: (ms: number) => { now += ms; },
    createSpace: (name: string, compartmentId: string, extra?: { mountedFolders?: string[]; spaceKind?: "personal" | "shared" }) =>
      store.createSpace({ name, compartmentId, status: "active", mountedFolders: extra?.mountedFolders ?? [], tags: [] }, kernel.getAuthorityEpoch(), extra?.spaceKind ? { spaceKind: extra.spaceKind } : undefined),
    close() { cog.close(); vault.close(); store.close(); kernel.close(); fs.rmSync(dir, { recursive: true, force: true }); },
  };
}

// 1. DEF-03: Dynamic default model + real CredentialVault apiKey resolution on direct_model
test("DEF-03: direct_model dynamically resolves updated default model and real CredentialVault apiKey", async () => {
  const env = createTestEnv();
  try {
    const fauxA = fauxProvider({ api: "openai-responses", provider: "faux-alpha" });
    const fauxB = fauxProvider({ api: "openai-responses", provider: "faux-beta" });
    fauxA.setResponses([() => fauxAssistantMessage([fauxText('{"candidates":[{"title":"Alpha Topic","summary":"v1"}]}')])]);
    fauxB.setResponses([() => fauxAssistantMessage([fauxText('{"candidates":[{"title":"Beta Topic","summary":"v2"}]}')])]);
    const models = createModels();
    models.setProvider(fauxA.provider); models.setProvider(fauxB.provider);
    const realModelPort = new ModelPort({ models, nowMs: env.getNow });
    const observedCalls: Array<{ provider: string; modelId: string; apiKey?: string }> = [];
    const spyModelPort = Object.assign(Object.create(Object.getPrototypeOf(realModelPort)), realModelPort, {
      streamTurn(req: Parameters<ModelPort["streamTurn"]>[0]) {
        observedCalls.push({ provider: req.provider, modelId: req.modelId, apiKey: req.apiKey });
        return realModelPort.streamTurn(req);
      },
    }) as ModelPort;

    const sp = env.createSpace("研究空间", "cmp_def03");
    env.vault.storeSecret({ name: "FAUX_ALPHA_KEY", value: "vault-alpha-secret-111", kind: "api_key", spaceId: null });
    env.vault.storeSecret({ name: "FAUX_BETA_KEY", value: "vault-beta-secret-222", kind: "api_key", spaceId: sp.id });
    let active = { provider: fauxA.provider.id, modelId: fauxA.models[0]!.id, secretName: "FAUX_ALPHA_KEY" };
    const bg = env.initBg({
      modelPort: spyModelPort,
      resolveDirectModel: async ({ spaceId }) => {
        const sec = await env.vault.resolveSecretValue({ name: active.secretName, callerSpaceId: spaceId, allowGlobal: true });
        return { provider: active.provider, modelId: active.modelId, apiKey: sec.value };
      },
    });
    try {
      const policy = bg.backgroundCognitionBudgetStore.confirmEnable({ runSchedule: "idle_auto", routeMode: "direct_model", billingSource: "metered_api", dailyReminderLimitUsd: 1.0 });
      const baseReq = {
        taskKind: "wiki_compile" as const, spaceId: sp.id, compartmentId: sp.compartmentId, sourceCompartmentIds: [sp.compartmentId],
        routeMode: "direct_model" as const, budgetPolicy: policy, systemPrompt: "Synthesize JSON candidates.",
        inputText: "冬季刊封面纸张规范记录。", taintState: { confidentiality: "space_private" as const, integrity: "trusted" as const, sources: ["memory_store"] },
        maxOutputTokens: 256, timeoutMs: 10_000, requestedAtMs: env.getNow(),
      };
      const res1 = await bg.backgroundCognitionPort.infer({ ...baseReq, requestId: "req_def03_1" });
      assert.equal(res1.status, "completed");
      assert.equal(res1.providerUsed, "faux-alpha");
      assert.equal(res1.structuredCandidates[0]?.title, "Alpha Topic");

      active = { provider: fauxB.provider.id, modelId: fauxB.models[0]!.id, secretName: "FAUX_BETA_KEY" };
      const res2 = await bg.backgroundCognitionPort.infer({ ...baseReq, requestId: "req_def03_2" });
      assert.equal(res2.status, "completed");
      assert.equal(res2.providerUsed, "faux-beta");
      assert.equal(res2.structuredCandidates[0]?.title, "Beta Topic");
      assert.deepStrictEqual(observedCalls, [
        { provider: "faux-alpha", modelId: fauxA.models[0]!.id, apiKey: "vault-alpha-secret-111" },
        { provider: "faux-beta", modelId: fauxB.models[0]!.id, apiKey: "vault-beta-secret-222" },
      ]);
    } finally { bg.close(); }
  } finally { env.close(); }
});

// 2. DEF-06: Single authoritative spend ledger (0 USD local consolidation; wiki + margin_notes share cap even in default mode)
test("DEF-06: 0-LLM consolidation records $0 without tripping pause; wiki and margin_notes share BackgroundCognitionBudgetStore cap", async () => {
  const env = createTestEnv();
  const bg = env.initBg();
  try {
    const sp = env.createSpace("财务空间", "cmp_def06");
    const note = env.cog.noteStore.createNote({
      spaceId: sp.id, compartmentId: sp.compartmentId, title: "采购预算", author: "user", actorId: "human:lev",
      blocks: [{ id: "blk_b1", kind: "paragraph", content: "咖啡豆季度采购预算为 $1200，严禁超支。" }],
    });
    for (let i = 0; i < 3; i++) {
      env.cog.memoryStore.upsertEntry({
        compartmentId: sp.compartmentId, scope: "space", spaceId: sp.id, layer: "L2", title: `咖啡豆批次 ${i}`,
        content: `咖啡豆季度采购规范与烘焙温控参数详情记录第 ${i} 条。`.repeat(12),
        provenance: "stated", evidenceQuote: `记录 ${i}`, confidence: 0.9, tags: ["咖啡豆采购"],
      });
    }
    const app = new Hono<{ Variables: DaemonVariables }>();
    app.use("*", async (c, next) => { c.set("auth", { ok: true, principal: "human:lev", isHuman: true } as DaemonAuthContext); await next(); });
    const deps = {
      kernel: env.kernel, store: env.store, nowMs: env.getNow, scanner: env.scanner, getScannerForSpace: () => env.scanner,
      getRedactorForAuth: () => env.redactor, getRedactorForSpace: () => env.redactor,
      memoryStore: env.cog.memoryStore, cognitionQueries: env.cog.cognitionQueries, commitmentStore: env.cog.commitmentStore,
      deliberationSearchStore: env.cog.deliberationSearchStore, marginNoteStore: env.cog.marginNoteStore, noteStore: env.cog.noteStore,
      backgroundCognitionBudgetStore: bg.backgroundCognitionBudgetStore, backgroundCognitionPort: bg.backgroundCognitionPort,
    };
    registerMemoryConsolidationRoutes(app, deps);
    registerWikiRoutes(app, deps, { wikiStorage: createWikiNoteStoragePort(env.cog.noteStore) });
    registerDailyRoutes(app, deps);

    // Default mode (hasCustomPolicy() === false): /api/wiki/compile writes real spend into shared BackgroundCognitionBudgetStore
    assert.equal(bg.backgroundCognitionBudgetStore.hasCustomPolicy(), false);
    assert.equal((await app.request("/api/wiki/compile", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ spaceId: sp.id }) })).status, 200);
    const spendAfterWiki = bg.backgroundCognitionBudgetStore.getSpendSnapshot(env.getNow()).dailySpentUsd;
    assert.ok(spendAfterWiki > 0, "Default-mode /api/wiki/compile MUST record spend into BackgroundCognitionBudgetStore");

    // 0-LLM local consolidation writes $0 and never triggers pause
    bg.backgroundCognitionBudgetStore.confirmEnable({ runSchedule: "idle_auto", routeMode: "deterministic_only", billingSource: "metered_api", dailyReminderLimitUsd: Number((spendAfterWiki + 0.005).toFixed(6)) });
    const consRes = await app.request("/api/memory/consolidate", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ spaceId: sp.id }) });
    assert.equal(consRes.status, 200);
    const consJson = (await consRes.json()) as { batch: { processedItems: number }; skipped?: boolean };
    assert.equal(consJson.skipped, undefined);
    assert.ok(consJson.batch.processedItems >= 1);
    assert.equal(bg.backgroundCognitionBudgetStore.getSpendSnapshot(env.getNow()).dailySpentUsd, spendAfterWiki);
    assert.equal(bg.backgroundCognitionBudgetStore.getPolicy().promptState, "confirmed_active");

    // Shared dailySpendUsd caps margin_notes: $0.006 exceeds remaining $0.005 -> blocked with 0 silent overspend
    const overMargin = await app.request(`/api/spaces/${sp.id}/margin-notes/trigger`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ noteId: note.id, blockId: "blk_b1", trigger: "folder_new_material", triggerSummary: "报价涨价", triggerText: "咖啡豆季度采购预算更新为 $1500。", estimatedCostUsd: 0.006 }),
    });
    assert.equal(overMargin.status, 200);
    const overBody = (await overMargin.json()) as { created: boolean; reason: string; spentCostUsd: number };
    assert.equal(overBody.created, false);
    assert.equal(overBody.reason, "skipped_budget_inquiry");
    assert.equal(overBody.spentCostUsd, 0);
    assert.equal(bg.backgroundCognitionBudgetStore.getSpendSnapshot(env.getNow()).dailySpentUsd, spendAfterWiki);
  } finally { bg.close(); env.close(); }
});

// 3. F-02.07: Quiet-window + active S2 guard, personal-only cruise, budget cap, and 1-click undo of both batches
test("F-02.07: IdleCognitionScheduler skips foreground activity, cruises active personal spaces under budget cap, and preserves undoable batches", async () => {
  const env = createTestEnv();
  const bg = env.initBg();
  try {
    const spActive = env.createSpace("个人出版", "cmp_pub_act");
    const spShared = env.createSpace("团队协作", "cmp_shared_skip", { spaceKind: "shared" });
    const spArchived = env.createSpace("旧项目", "cmp_arch_skip");
    env.store.bots.archiveSpace(spArchived.id, env.kernel.getAuthorityEpoch());

    for (const [id, content] of [["m_dup_1", "画册纸张统一采用 157g 哑光铜版纸避免反光"], ["m_dup_2", "画册纸张统一采用 157g 哑光铜版纸避免反光。"]]) {
      env.cog.memoryStore.upsertEntry({ id, compartmentId: spActive.compartmentId, scope: "space", spaceId: spActive.id, layer: "L2", title: "画册纸张标准", content, provenance: "stated", evidenceQuote: content, confidence: 0.9, tags: ["印刷规格"] });
    }
    env.cog.memoryStore.upsertEntry({ id: "m_topic_2", compartmentId: spActive.compartmentId, scope: "space", spaceId: spActive.id, layer: "L2", title: "画册装订周期", content: "印厂承诺装订周期不超过 5 个工作日。", provenance: "stated", evidenceQuote: "5 天交付", confidence: 0.9, tags: ["印刷规格"] });
    env.cog.memoryStore.upsertEntry({ id: "m_shared_1", compartmentId: spShared.compartmentId, scope: "space", spaceId: spShared.id, layer: "L2", title: "共享空间条目", content: "共享条目不应被个人巡航整理。".repeat(12), provenance: "stated", evidenceQuote: "q", confidence: 0.9 });

    let activeFgRuns = 0;
    const wikiStorage = createWikiNoteStoragePort(env.cog.noteStore);
    const scheduler = new IdleCognitionScheduler({
      kernel: env.kernel, store: env.store, memoryStore: env.cog.memoryStore, cognitionQueries: env.cog.cognitionQueries,
      noteStore: env.cog.noteStore, commitmentStore: env.cog.commitmentStore, marginNoteStore: env.cog.marginNoteStore,
      folderSnapshotProvider: env.folderSnapshotProvider, backgroundCognitionBudgetStore: bg.backgroundCognitionBudgetStore,
      wikiStorage, dataDir: env.dir, getActiveForegroundRunCount: () => activeFgRuns, now: env.getNow,
    }, { intervalMs: 0, quietWindowMs: 10 * 60_000 });

    env.advance(5 * 60_000);
    assert.equal((await scheduler.runCruiseTick()).reason, "foreground_recent");
    env.advance(6 * 60_000);
    activeFgRuns = 1;
    assert.equal((await scheduler.runCruiseTick()).reason, "foreground_run_active");
    activeFgRuns = 0;

    bg.backgroundCognitionBudgetStore.confirmEnable({ runSchedule: "idle_auto", routeMode: "deterministic_only", billingSource: "metered_api", dailyReminderLimitUsd: 0.003 });
    const capped = await scheduler.runCruiseTick();
    assert.equal(capped.reason, "completed");
    assert.deepStrictEqual(capped.spaces.map((s) => s.spaceId), [spActive.id]);
    assert.ok(capped.spaces[0]!.consolidationBatchId);
    assert.equal(capped.spaces[0]!.wikiBudgetStatus, "skipped_budget_inquiry");
    assert.equal(capped.spaces[0]!.wikiBatchId, null);
    assert.equal(bg.backgroundCognitionBudgetStore.getSpendSnapshot(env.getNow()).dailySpentUsd, 0);

    bg.backgroundCognitionBudgetStore.acknowledgeThresholdDecision({ dailyReminderLimitUsd: 0.05 }, env.getNow());
    const ran = await scheduler.runCruiseTick();
    const wikiBatchId = ran.spaces[0]!.wikiBatchId;
    assert.ok(wikiBatchId);
    assert.ok(env.cog.memoryStore.undoConsolidationBatch(capped.spaces[0]!.consolidationBatchId!).restoredEntryIds.length >= 2);
    assert.equal(env.cog.cognitionQueries.undoWikiCompileBatch({ noteStore: env.cog.noteStore, marginNoteStore: env.cog.marginNoteStore, wikiStorage, nowMs: env.getNow }, wikiBatchId)?.status, "Restored");
  } finally { bg.close(); env.close(); }
});

// 4. F-02.08: Automatic draft_closed, folder_new_material (real file), commitment_due_soon + 2-ignore auto-archive silence
test("F-02.08: draft_closed, real mounted folder_new_material, and commitment_due_soon create quiet margin notes and auto-archive after 2 ignores", async () => {
  const env = createTestEnv();
  const bg = env.initBg();
  const mountDir = makeTmp("silan-w4b-mount-");
  try {
    const sp = env.createSpace("供应链台账", "cmp_f0208", { mountedFolders: [mountDir] });
    const noteDraft = env.cog.noteStore.createNote({
      id: "note_draft_1", spaceId: sp.id, compartmentId: sp.compartmentId, title: "Q4 包装报价草稿", author: "user", actorId: "human:lev",
      blocks: [{ id: "blk_d1", kind: "paragraph", content: "礼盒包装供应商报价单价为 $120，月底前确认。" }],
    });
    const noteDue = env.cog.noteStore.createNote({
      id: "note_due_1", spaceId: sp.id, compartmentId: sp.compartmentId, title: "物流合同核对", author: "user", actorId: "human:lev",
      blocks: [{ id: "blk_c1", kind: "paragraph", content: "华东物流合同续签清单与运费阶梯条款。" }],
    });
    env.cog.memoryStore.upsertEntry({ compartmentId: sp.compartmentId, scope: "space", spaceId: sp.id, layer: "L1", title: "礼盒包装历史报价", content: "礼盒包装供应商去年确认单价为 $95。", provenance: "stated", evidenceQuote: "去年单价 $95", confidence: 0.95 });
    env.cog.commitmentStore.createCommitment({ spaceId: sp.id, compartmentId: sp.compartmentId, direction: "owed_by_me", posture: "drive", status: "accepted", title: "完成华东物流合同续签签署", counterparty: "物流总监", dueAtMs: env.getNow() + 6 * 3_600_000, sourceRef: `note:${noteDue.id}:blk_c1` });

    const scheduler = new IdleCognitionScheduler({
      kernel: env.kernel, store: env.store, memoryStore: env.cog.memoryStore, cognitionQueries: env.cog.cognitionQueries,
      noteStore: env.cog.noteStore, commitmentStore: env.cog.commitmentStore, marginNoteStore: env.cog.marginNoteStore,
      folderSnapshotProvider: env.folderSnapshotProvider, backgroundCognitionBudgetStore: bg.backgroundCognitionBudgetStore,
      dataDir: env.dir, now: env.getNow,
    }, { intervalMs: 0, quietWindowMs: 10 * 60_000, draftQuietWindowMs: 3 * 60_000 });

    scheduler.recordHumanNoteEdit(sp.id, noteDraft.id, ["blk_d1"], env.getNow());
    env.advance(60_000);
    assert.equal((await scheduler.notifyDraftClosed(sp.id, noteDraft.id)).length, 0);

    fs.writeFileSync(path.join(mountDir, "packaging-invoice-update.md"), "礼盒包装供应商最新报价调整为 $145，请核对单价。\n", "utf8");
    env.advance(11 * 60_000);
    assert.equal((await scheduler.runCruiseTick()).reason, "completed");

    const allOpen = env.cog.marginNoteStore.listMarginNotes({ spaceId: sp.id });
    const triggers = new Set(allOpen.map((m) => m.trigger));
    assert.ok(triggers.has("draft_closed") && triggers.has("folder_new_material") && triggers.has("commitment_due_soon"));
    assert.ok(bg.backgroundCognitionBudgetStore.getSpendSnapshot(env.getNow()).dailySpentUsd > 0);

    const dueNote = allOpen.find((m) => m.trigger === "commitment_due_soon")!;
    assert.equal(env.cog.marginNoteStore.ignoreMarginNote(dueNote.id, { spaceId: sp.id }).status, "open");
    const archived = env.cog.marginNoteStore.ignoreMarginNote(dueNote.id, { spaceId: sp.id });
    assert.equal(archived.ignoreCount, 2);
    assert.equal(archived.status, "archived");
    assert.equal((await scheduler.evaluateDueSoonMarginNotes(sp.id)).some((r) => r.created), false);
    assert.equal(env.cog.marginNoteStore.listMarginNotes({ spaceId: sp.id, noteId: noteDue.id }).length, 0);
  } finally { bg.close(); env.close(); fs.rmSync(mountDir, { recursive: true, force: true }); }
});

// 5. DEF-02: Real createDaemon periodic KEK renewal keeps KEKs alive across >24h and stops after lock
test("DEF-02 E2E: createDaemon periodic KEK timer renews across 24h TTL under controllable clock and never revives after lock", async (t) => {
  const dataDir = makeTmp("silan-def02-e2e-");
  let wallMs = T0, bootMs = 10_000;
  const clock = { wallNowMs: () => wallMs, bootNowMs: () => bootMs, monoNowMs: () => bootMs };
  const lockListeners: Array<(sig: DaemonSessionLockSignal) => void> = [];
  const daemon = await createDaemon({
    dataDir, port: 0, clock, kekRenewalIntervalMs: 20, watchS2Assets: false, idleCognition: { enabled: false },
    onSessionLockSignal: (cb) => { lockListeners.push(cb); },
  });
  t.after(async () => { try { await daemon.close(); } finally { fs.rmSync(dataDir, { recursive: true, force: true }); } });
  const sp = daemon.store.createSpace({ id: "sp_kek", name: "KEK", status: "active", compartmentId: "cmp_kek_e2e", mountedFolders: [], tags: [] }, daemon.kernel.getAuthorityEpoch());
  daemon.kekManager.ensureCompartmentKek(daemon.kernel, sp.compartmentId);
  const waitUntil = async (fn: () => boolean) => { for (let i = 0; i < 40 && !fn(); i++) await new Promise((r) => setTimeout(r, 15)); };
  const exp0 = daemon.kekManager.getLeaseInfo(sp.compartmentId)[0]!.expiresAtMs;
  wallMs += 14 * 3_600_000; bootMs += 14 * 3_600_000;
  await waitUntil(() => (daemon.kekManager.getLeaseInfo(sp.compartmentId)[0]?.expiresAtMs ?? 0) > exp0);
  const exp1 = daemon.kekManager.getLeaseInfo(sp.compartmentId)[0]!.expiresAtMs;
  assert.ok(exp1 > exp0);

  wallMs += 14 * 3_600_000; bootMs += 14 * 3_600_000; // +28h > 24h TTL
  await waitUntil(() => (daemon.kekManager.getLeaseInfo(sp.compartmentId)[0]?.expiresAtMs ?? 0) > exp1);
  daemon.kernel.appendRecord({ id: "rec_post_28h", compartment: sp.compartmentId, worldScope: "real", modality: "Is", provenance: "stated", portId: "daemon-port", plaintext: "alive-after-28h" });
  assert.equal(daemon.kernel.readPlaintext("rec_post_28h", sp.compartmentId), "alive-after-28h");

  lockListeners[0]!({ sessionUnlocked: false, screenLocked: true, idleExpired: false });
  assert.deepEqual({ locked: daemon.kekManager.isLocked(), leases: daemon.kekManager.getLeaseInfo().length }, { locked: true, leases: 0 });
  await new Promise((r) => setTimeout(r, 70));
  assert.deepEqual({ locked: daemon.kekManager.isLocked(), leases: daemon.kekManager.getLeaseInfo().length }, { locked: true, leases: 0 });
});
