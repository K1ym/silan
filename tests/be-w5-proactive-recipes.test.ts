import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Hono } from "hono";
import { parseArgv, extractGlobalOptions } from "../apps/cli/src/argv.ts";
import { DaemonClient } from "../apps/cli/src/client.ts";
import {
  runProactiveTriggerCommand,
  runSpaceRecipeExportCommand,
  runSpaceRecipeImportCommand,
} from "../apps/cli/src/commands-space-recipes.ts";
import { createInitialPurgeCounters, createRedactorManager, initializeCognitionStores, registerDaemonPorts } from "../apps/daemon/src/bootstrap-stores.ts";
import { createDaemon } from "../apps/daemon/src/index.ts";
import { registerProactiveTriggerRoutes } from "../apps/daemon/src/routes/proactive-triggers.ts";
import { registerSpaceRecipeRoutes } from "../apps/daemon/src/routes/space-recipes.ts";
import { createProactiveTriggerShredParticipant, ProactiveTriggerService } from "../apps/daemon/src/services/proactive-trigger-service.ts";
import { BackgroundCognitionBudgetStore } from "../apps/daemon/src/stores/background-cognition-budget.ts";
import { DaemonStore } from "../apps/daemon/src/stores/daemon-store.ts";
import type { DaemonAuthContext, DaemonVariables } from "../apps/daemon/src/types.ts";
import { SpaceCapabilitiesSchema, SurfaceSpecV1Schema } from "../packages/contracts/src/index.ts";
import { Microkernel } from "../packages/kernel/src/index.ts";
import { CompartmentEnvelopeStore } from "../packages/ports/src/effects/index.ts";
import { CredentialVault, KekManager, OutputRedactor, PreSendSecretScanner } from "../packages/secrets/src/index.ts";

const T0 = 1_766_900_000_000;
const makeTmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));

function createHarness() {
  let now = T0;
  let activeForegroundRuns = 0;
  const dir = makeTmp("silan-w5c-");
  const kernel = new Microkernel({ dir });
  registerDaemonPorts(kernel);
  const kekManager = new KekManager({ dataDir: dir, masterKey: Buffer.alloc(32, 7) });
  const store = new DaemonStore({ dataDir: dir, nowMs: () => now, initialBudget: { dailyLimitUsd: 1.0, perTaskLimitUsd: 0.5 } });
  const cog = initializeCognitionStores({ dataDir: dir, store, nowMs: () => now, purgeCountersRef: createInitialPurgeCounters() });
  const vault = new CredentialVault({ secretsDir: path.join(dir, "secrets"), nowMs: () => now });
  const envelopeStore = new CompartmentEnvelopeStore({ dataDir: dir, kernel });
  const scanner = new PreSendSecretScanner();
  const guard = createRedactorManager(() => vault, scanner);
  const budgetStore = new BackgroundCognitionBudgetStore({ db: store.getDatabase(), nowMs: () => now });

  const service = new ProactiveTriggerService({
    db: store.getDatabase(), dataDir: dir, kernel, store, envelopeStore,
    memoryStore: cog.memoryStore, noteStore: cog.noteStore, commitmentStore: cog.commitmentStore,
    marginNoteStore: cog.marginNoteStore, backgroundCognitionBudgetStore: budgetStore,
    leakFirewall: guard.leakFirewall, getLeakFirewallForAuth: guard.getLeakFirewallForAuth,
    getLeakFirewallForSpace: guard.getLeakFirewallForSpace, getRedactorForSpace: guard.getRedactorForSpace,
    scanner, getScannerForSpace: guard.getScannerForSpace,
    getActiveForegroundRunCount: () => activeForegroundRuns, nowMs: () => now,
  });

  const app = new Hono<{ Variables: DaemonVariables }>();
  app.use("*", async (c, next) => {
    const role = c.req.header("x-test-role");
    const auth: DaemonAuthContext = role === "agent"
      ? { ok: true, principal: "agent:silan", isHuman: false, spaceId: c.req.header("x-test-space") ?? undefined }
      : { ok: true, principal: "human:lev", isHuman: true };
    c.set("auth", auth);
    await next();
  });

  const routeDeps = {
    kernel, store, nowMs: () => now, kekManager, memoryStore: cog.memoryStore, noteStore: cog.noteStore,
    playbookStore: cog.playbookStore, backgroundCognitionBudgetStore: budgetStore,
    leakFirewall: guard.leakFirewall, getLeakFirewallForAuth: guard.getLeakFirewallForAuth,
    getLeakFirewallForSpace: guard.getLeakFirewallForSpace, scanner, getScannerForSpace: guard.getScannerForSpace,
  };
  registerSpaceRecipeRoutes(app, routeDeps, { proactiveTriggerService: service });
  registerProactiveTriggerRoutes(app, routeDeps, { proactiveTriggerService: service });

  const createSpace = (name: string, cmp: string, extra?: { description?: string; mountedFolders?: string[]; capabilities?: ReturnType<typeof SpaceCapabilitiesSchema.parse>; tags?: string[] }) => {
    const sp = store.createSpace({ name, compartmentId: cmp, status: "active", description: extra?.description, mountedFolders: extra?.mountedFolders ?? [], capabilities: extra?.capabilities, tags: extra?.tags ?? [] }, kernel.getAuthorityEpoch());
    kekManager.ensureCompartmentKek(kernel, sp.compartmentId);
    return sp;
  };
  const createEmailAccount = (spaceId: string, compartmentId: string) =>
    store.connectors.createAccount({
      spaceId, compartmentId, kind: "email_imap_smtp", label: "Work Mail", accountAddress: "owner@studio.test",
      config: { imapHost: "imap.studio.test", imapPort: 993, imapSecure: true, smtpHost: "smtp.studio.test", smtpPort: 465, smtpSecure: true, mailbox: "INBOX" },
      authMode: "app_password", allowPrivateLan: false,
    });
  const reqJson = async <T>(method: string, urlPath: string, body?: unknown, headers?: Record<string, string>) => {
    const res = await app.request(urlPath, {
      method,
      headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...(headers ?? {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, data: (await res.json()) as T };
  };
  const runCliHelper = (argv: string[], fn: typeof runProactiveTriggerCommand) => {
    const parsed = parseArgv(argv);
    const client = new DaemonClient({
      baseUrl: "http://127.0.0.1:4731", token: "tok_test_w5c_12345678",
      fetchImpl: (input, init) => {
        const u = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
        return Promise.resolve(app.request(`${u.pathname}${u.search}`, init));
      },
    });
    return fn({ parsed, globalOpts: extractGlobalOptions(parsed, {}), deps: {}, redactor: new OutputRedactor(), getClient: () => client, emit: () => {} }, parsed.positionals);
  };

  return {
    dir, kernel, store, cog, vault, guard, budgetStore, service, app, createSpace, createEmailAccount, reqJson, runCliHelper,
    setFgRuns: (n: number) => { activeForegroundRuns = n; },
    advance: (ms: number) => { now += ms; },
    getNow: () => now,
    close() { service.stop(); budgetStore.close(); cog.close(); vault.close(); store.close(); kernel.close(); fs.rmSync(dir, { recursive: true, force: true }); },
  };
}

// 1. Proactive Triggers: default OFF, opt-in email/CalDAV -> margin note or 2PC draft preview (0 unapproved send), real LeakFirewall, budget cap, foreground yield, & forget purge
test("W5C-1: ProactiveTriggerService defaults OFF; opt-in enforces 2PC pre-send preview, real LeakFirewall, budget cap, foreground yield & forget purge", async () => {
  const h = createHarness();
  try {
    const spOff = h.createSpace("默认关闭空间", "cmp_w5c_off");
    const spOn = h.createSpace("主动协作空间", "cmp_w5c_on");
    const mailAcc = h.createEmailAccount(spOn.id, spOn.compartmentId);
    const vaultToken = "VAULT-SUPER-SECRET-987654321-XYZ";
    h.vault.storeSecret({ name: "STUDIO_ERP_TOKEN", value: vaultToken, kind: "token", spaceId: spOn.id });
    h.guard.syncRedactor();

    h.cog.noteStore.createNote({
      id: "note_w5c_sched", spaceId: spOn.id, compartmentId: spOn.compartmentId, title: "春季发布评审安排", author: "user", actorId: "human:lev",
      blocks: [{ id: "blk_1", kind: "paragraph", content: "春季发布评审会议原定周五上午 10:00，物料预算 12000 元，需提前核对日程与客户回信。" }],
    });
    h.cog.commitmentStore.createCommitment({
      spaceId: spOn.id, compartmentId: spOn.compartmentId, direction: "owed_by_me", posture: "drive", status: "accepted",
      title: "确认春季发布评审会议物料清单", counterparty: "印刷厂", dueAtMs: h.getNow() + 4 * 3_600_000,
    });

    // Default OFF: 0 execution across email, calendar, and routine tick
    assert.equal((await h.reqJson<{ config: { enabled: boolean } }>("GET", `/api/spaces/${spOff.id}/proactive-triggers`)).data.config.enabled, false);
    assert.equal((await h.service.handleEmailReplyEvent(spOff.id, { from: "client@ex.com", subject: "Re: 春季发布", textBody: "请确认时间" })).run.status, "skipped_disabled");
    assert.equal((await h.service.handleCalendarChangeEvent(spOff.id, { remoteUid: "ev_0", summary: "春季发布评审", startMs: h.getNow(), endMs: h.getNow() + 3600_000 })).run.status, "skipped_disabled");
    assert.equal((await h.service.runRoutineTick({ force: true })).enabledSpaceCount, 0);
    assert.equal(h.cog.marginNoteStore.listMarginNotes({ spaceId: spOff.id }).length, 0);

    // Agent cannot enable proactive triggers (403 SovereignGateDenied); Human explicitly enables
    const agentDenied = await h.reqJson("PUT", `/api/spaces/${spOn.id}/proactive-triggers`, { enabled: true }, { "x-test-role": "agent", "x-test-space": spOn.id });
    assert.equal(agentDenied.status, 403);
    const enabledRes = await h.reqJson<{ config: { enabled: boolean; allowDraftReplies: boolean } }>("PUT", `/api/spaces/${spOn.id}/proactive-triggers`, {
      enabled: true, emailReplyEnabled: true, calendarChangeEnabled: true, allowDraftReplies: true, allowMarginNotes: true,
    });
    assert.equal(enabledRes.status, 200);
    assert.equal(enabledRes.data.config.enabled, true);
    h.budgetStore.confirmEnable({ runSchedule: "idle_auto", routeMode: "deterministic_only", billingSource: "metered_api", dailyReminderLimitUsd: 0.013 });

    // (a) CalDAV conflict via real ingestCalDavSyncResult -> creates quiet MarginNote (<=5% quota & 2-ignore archive preserved)
    const calRuns = await h.service.ingestCalDavSyncResult(spOn.id, "cal_acc_1", {
      calendarUrl: "https://cal.studio.test/main", syncToken: "tok_2", ctag: "c2", syncTokenReset: false, expandedInstanceCount: 2, skippedAdversarialUids: [],
      events: [
        { uid: "ev_pub", summary: "春季发布评审会议", description: "原定周五 10:00 调整至 14:00", location: "会议室A", startMs: h.getNow() + 3600_000, endMs: h.getNow() + 7200_000, recurrenceId: null, remoteUrl: "https://cal.studio.test/1.ics", remoteEtag: "\"e1\"", summaryText: "春季发布评审会议" },
        { uid: "ev_conf", summary: "客户验收电话", description: "冲突时段", location: "", startMs: h.getNow() + 4000_000, endMs: h.getNow() + 6000_000, recurrenceId: null, remoteUrl: "https://cal.studio.test/2.ics", remoteEtag: "\"e2\"", summaryText: "客户验收电话" },
      ],
    });
    assert.equal(calRuns[0]?.executed, true);
    assert.equal(calRuns[0]?.run.actionKind, "margin_note");
    const firstMarginId = calRuns[0]!.marginNote!.id;
    assert.equal(h.cog.marginNoteStore.ignoreMarginNote(firstMarginId, { spaceId: spOn.id }).status, "open");
    assert.equal(h.cog.marginNoteStore.ignoreMarginNote(firstMarginId, { spaceId: spOn.id }).status, "archived");

    // (b) Email reply draft with real secret (Vault secret + sk- pattern) -> blocked by REAL OutboundLeakFirewall (0 drafts, 0 Ring-0 effects)
    const leakRes = await h.reqJson<{ result: { run: { status: string }; findings?: unknown[] } }>(
      "POST", `/api/spaces/${spOn.id}/proactive-triggers/events`,
      { kind: "email_reply", accountId: mailAcc.id, from: "vendor@print.test", subject: "Re: 春季发布报价", textBody: "请发密钥", preferredAction: "email_reply_draft", suggestedReplyText: `附凭据 ${vaultToken} 与 sk-proj-AbCdEfGhIjKlMnOpQrStUvWxYz123456` },
    );
    assert.equal(leakRes.status, 422);
    assert.equal(leakRes.data.result.run.status, "blocked_leak_firewall");
    assert.equal(h.store.connectors.listDrafts(mailAcc.id).length, 0);

    // (c) Clean email reply draft -> stops strictly in pre-send preview + Ring-0 2PC Prepared (0 unapproved outbound sends!)
    const draftRes = await h.reqJson<{
      result: { executed: boolean; run: { actionKind: string; effectId: string; effectState: string }; stagedDraft: { draftId: string; effectId: string; effectState: string; preSendPreview: { canDispatch: boolean; requestOut: boolean; leakFirewall: { safeToSend: boolean } } } };
    }>("POST", `/api/spaces/${spOn.id}/proactive-triggers/events`, {
      kind: "email_reply", accountId: mailAcc.id, from: "vendor@print.test", subject: "春季发布纸样确认", textBody: "请问明天上午方便签样吗？",
      preferredAction: "email_reply_draft", suggestedReplyText: "收到，明天上午 10:30 可确认纸样，请按原定 12000 元预算执行。", estimatedCostUsd: 0.004,
    });
    assert.equal(draftRes.status, 202);
    assert.equal(draftRes.data.result.run.actionKind, "email_reply_draft");
    assert.equal(draftRes.data.result.stagedDraft.effectState, "Prepared");
    assert.equal(draftRes.data.result.stagedDraft.preSendPreview.canDispatch, false);
    assert.equal(draftRes.data.result.stagedDraft.preSendPreview.requestOut, false);
    assert.equal(draftRes.data.result.stagedDraft.preSendPreview.leakFirewall.safeToSend, true);
    const eff = h.kernel.getEffect(draftRes.data.result.stagedDraft.effectId);
    assert.equal(eff?.state, "Prepared");
    assert.equal(Number(eff?.request_out ?? 0), 0);

    // (d) Exceeding BackgroundCognitionBudgetStore daily cap ($0.013) -> honest skip with 0 silent spend
    const spendBefore = h.budgetStore.getSpendSnapshot(h.getNow()).dailySpentUsd;
    assert.ok(spendBefore > 0 && spendBefore <= 0.013);
    const overBudget = await h.service.handleEmailReplyEvent(spOn.id, {
      accountId: mailAcc.id, from: "vendor@print.test", subject: "二次确认", textBody: "确认报价",
      preferredAction: "email_reply_draft", suggestedReplyText: "好的", estimatedCostUsd: 0.009,
    });
    assert.equal(overBudget.executed, false);
    assert.equal(overBudget.run.status, "skipped_budget");
    assert.equal(h.budgetStore.getSpendSnapshot(h.getNow()).dailySpentUsd, spendBefore);
    assert.equal(h.budgetStore.getPolicy().promptState, "awaiting_threshold_decision");

    // (e) Foreground active: pre-flight skip AND mid-flight immediate AbortController yield
    h.budgetStore.acknowledgeThresholdDecision({ dailyReminderLimitUsd: 0.5 }, h.getNow());
    h.setFgRuns(1);
    assert.equal((await h.service.runRoutineTick({ force: true })).reason, "foreground_run_active");
    assert.equal((await h.service.handleEmailReplyEvent(spOn.id, { from: "a@b.test", subject: "春季发布评审", textBody: "会议变更", preferredAction: "margin_note" })).run.status, "skipped_foreground_active");
    h.setFgRuns(0);
    const midFlight = await h.service.handleEmailReplyEvent(
      spOn.id,
      { from: "a@b.test", subject: "春季发布评审补充", textBody: "春季发布评审会议预算变更 18000 元", preferredAction: "margin_note" },
      { generateMarginDraft: async () => { h.service.notifyForegroundActivity("user_typed"); return { title: "t", body: "b", evidenceQuote: "q" }; } },
    );
    assert.equal(midFlight.executed, false);
    assert.equal(midFlight.run.status, "aborted");

    // (f) Timer hygiene (.unref + stop) & Space Forget ShredParticipant 0-row erasure
    h.service.start(60_000);
    h.service.stop();
    const cliStatus = await h.runCliHelper(["status", spOn.id], runProactiveTriggerCommand);
    assert.equal((cliStatus.data as { config: { enabled: boolean } }).config.enabled, true);
    const shred = createProactiveTriggerShredParticipant(h.service);
    shred.purge({ spaceId: spOn.id, compartmentId: spOn.compartmentId } as never);
    assert.equal(h.service.getSpaceConfig(spOn.id).enabled, false);
    assert.equal(h.service.listRuns(spOn.id).length, 0);
  } finally { h.close(); }
});

// 2. Portable Space Recipes: export Playbook + SurfaceSpec + verification/review recipes, 0-byte private/path/Vault leak, fail-closed on secret Playbook, safe OFF import & CLI
test("W5C-2: Portable Space Recipes export 0-byte secrets/paths/memories, fail-closed on secret Playbook, and import with connectors & proactive triggers forced OFF", async () => {
  const h = createHarness();
  const mountDir = makeTmp("silan-w5c-mount-");
  const outRecipeFile = path.join(h.dir, "exported-recipe.json");
  try {
    const vaultSecret = "VAULT-RECIPE-CANARY-SECRET-778899";
    const privateMemCanary = "PRIVATE_MEMORY_CANARY_NEVER_EXPORT_42";
    const srcCaps = SpaceCapabilitiesSchema.parse({
      verificationRecipes: [{
        id: "ver_margin_calc", label: "核对成本与毛利", kind: "sandbox_command",
        commandArgv: ["node", path.join(mountDir, "scripts", "check-margins.mjs")],
        assertions: [`核对 ${mountDir}/ledger.csv 价格一致`], requireHardSandbox: true, timeoutMs: 15_000,
      }],
      reviewRecipes: [{
        id: "rev_clean_room", label: "洁净室读者审校", recipeTag: "fresh-eyes-reader",
        instructionTemplate: "无前文独立审校，指出逻辑断层与未引用数字。",
        mask: { maskPaths: true, maskIdentityHeaders: true, stripPatterns: [], sealBeforeReveal: true },
        requiredBeforePublish: true,
      }],
      customInstructions: `参考工作目录 ${mountDir} 的格式规范。`,
    });
    const src = h.createSpace("精品咖啡店运营", "cmp_w5c_src", {
      description: `门店排班与定价模板（本机示例 ${mountDir}）`, mountedFolders: [mountDir], capabilities: srcCaps, tags: ["ops", "pricing"],
    });
    h.createEmailAccount(src.id, src.compartmentId);
    h.vault.storeSecret({ name: "SHOP_POS_API_KEY", value: vaultSecret, kind: "api_key", spaceId: src.id });
    h.guard.syncRedactor();
    h.cog.memoryStore.upsertEntry({
      compartmentId: src.compartmentId, scope: "space", spaceId: src.id, layer: "L1",
      title: "店主私人备忘", content: privateMemCanary, provenance: "stated", evidenceQuote: privateMemCanary, confidence: 0.95,
    });
    h.service.setSpaceConfig(src.id, { enabled: true, emailReplyEnabled: true, allowDraftReplies: true });

    h.cog.playbookStore.createPlaybook({
      spaceId: src.id, compartmentId: src.compartmentId,
      input: {
        slug: "seasonal-menu-pricing", name: "季节新品定价复核", description: `按成本表核算售价（示例 ${mountDir}）`, status: "published",
        inputs: [{ name: "costSheet", slotType: "table_rules", description: "原料成本规则", required: true }],
        steps: [{ id: "st_1", title: "核算毛利率", description: "校验单品毛利", actionKind: "compute", effectClass: "pure_read", executorBinding: "deterministic", botId: null, requiredInputs: ["costSheet"], dependsOn: [] }],
        acceptancePredicates: [{ id: "acc_1", kind: "deterministic_assertion", label: "零偏差", required: true, expression: "zero_discrepancies" }],
        replanHints: ["优先核对最新原料报价"], contributorBotIds: [],
      },
    });
    const surfSpec = SurfaceSpecV1Schema.parse({
      version: 1, id: "surf_drink_margin", title: "饮品毛利试算器",
      primitive: {
        kind: "parameter_tuner",
        inputs: [{ id: "cost", label: "原料成本", value: 8, min: 1, max: 100, unit: "元" }, { id: "price", label: "售价", value: 28, min: 5, max: 200, unit: "元" }],
        derived: [{ id: "margin", label: "毛利", formula: "price - cost", unit: "元" }],
      },
      binding: { source: "space_notes", readOnly: true, allowArbitraryJsExpression: false, spaceId: src.id, refreshMode: "manual" },
      provenance: { spaceId: src.id, sourceRef: "private_turn_99" },
    });
    h.cog.noteStore.createCanvas({
      spaceId: src.id, compartmentId: src.compartmentId, title: "定价工具画布", author: "user", actorId: "human:lev",
      nodes: [{ id: "nd_surf", type: "text", x: 0, y: 0, width: 400, height: 300, text: "", silan: { surfaceSpec: surfSpec } }], edges: [],
    });

    // Export via CLI -> verifies 0-byte host path / Vault secret / private memory / connector leakage
    const cliExp = await h.runCliHelper([src.id, "--out", outRecipeFile], runSpaceRecipeExportCommand);
    const exportedJson = fs.readFileSync(outRecipeFile, "utf8");
    assert.equal(exportedJson.includes(mountDir), false, "0-byte host mountedFolder leak");
    assert.equal(exportedJson.includes(vaultSecret), false, "0-byte Vault secret leak");
    assert.equal(exportedJson.includes(privateMemCanary), false, "0-byte private memory leak");
    assert.equal(exportedJson.includes("owner@studio.test"), false, "0-byte connector account leak");
    assert.equal(exportedJson.includes("private_turn_99"), false, "0-byte provenance leak");
    const exportedRecipe = (cliExp.data as { recipe: { playbooks: unknown[]; surfaceTemplates: unknown[]; capabilities: { verificationRecipes: Array<{ commandArgv?: string[] }>; reviewRecipes: unknown[] }; proactiveDefaults: { enabled: boolean; externalConnectorsEnabled: boolean } } }).recipe;
    assert.equal(exportedRecipe.playbooks.length, 1);
    assert.equal(exportedRecipe.surfaceTemplates.length, 1);
    assert.deepStrictEqual(exportedRecipe.capabilities.verificationRecipes[0]?.commandArgv, ["node", "scripts/check-margins.mjs"]);
    assert.equal(exportedRecipe.capabilities.reviewRecipes.length, 1);
    assert.equal(exportedRecipe.proactiveDefaults.enabled, false);
    assert.equal(exportedRecipe.proactiveDefaults.externalConnectorsEnabled, false);

    // Import via CLI -> new Space has all templates, 0 mounts, 0 connectors, proactiveTriggers forced OFF
    const cliImp = await h.runCliHelper([outRecipeFile, "--name", "导入后的新门店"], runSpaceRecipeImportCommand);
    const impData = cliImp.data as { space: { id: string; mountedFolders: string[]; capabilities?: { verificationRecipes: unknown[]; reviewRecipes: unknown[] } }; importedPlaybooks: unknown[]; importedSurfaceCount: number; proactiveTriggers: { enabled: boolean; emailReplyEnabled: boolean; allowDraftReplies: boolean }; reviewChecklist: string[] };
    assert.equal(impData.importedPlaybooks.length, 1);
    assert.equal(impData.importedSurfaceCount, 1);
    assert.equal(impData.space.mountedFolders.length, 0);
    assert.equal(impData.space.capabilities?.verificationRecipes.length, 1);
    assert.equal(impData.space.capabilities?.reviewRecipes.length, 1);
    assert.equal(h.store.connectors.listAccounts({ spaceId: impData.space.id }).length, 0);
    assert.equal(impData.proactiveTriggers.enabled, false);
    assert.equal(h.service.getSpaceConfig(impData.space.id).enabled, false);
    assert.ok(impData.reviewChecklist.length >= 3);

    // Crafted import attempting proactiveDefaults.enabled=true is rejected by schema (400)
    const badImport = await h.reqJson("POST", "/api/spaces/recipes/import", { recipe: { ...exportedRecipe, proactiveDefaults: { ...exportedRecipe.proactiveDefaults, enabled: true } } });
    assert.equal(badImport.status, 400);

    // Secret-bearing Playbook MUST fail-closed on export via real OutboundLeakFirewall (422, 0 plaintext echo)
    h.cog.playbookStore.createPlaybook({
      spaceId: src.id, compartmentId: src.compartmentId,
      input: {
        slug: "leaky-playbook", name: "含密流程", description: `切勿外泄 ${vaultSecret}`, status: "published",
        inputs: [], steps: [{ id: "st_s", title: "step", description: "use key sk-proj-AbCdEfGhIjKlMnOpQrStUvWxYz123456", actionKind: "compute", effectClass: "pure_read", executorBinding: "s2", botId: null, requiredInputs: [], dependsOn: [] }],
        acceptancePredicates: [{ id: "acc_s", kind: "deterministic_assertion", label: "ok", required: true, expression: "non_empty_output" }],
        replanHints: [], contributorBotIds: [],
      },
    });
    const blockedExp = await h.reqJson<{ error: string; findings?: unknown[] }>("GET", `/api/spaces/${src.id}/recipe/export`);
    assert.equal(blockedExp.status, 422);
    assert.equal(blockedExp.data.error, "SecretLeakBlocked");
    assert.equal(JSON.stringify(blockedExp.data).includes(vaultSecret), false, "Error response must not echo plaintext secret");
  } finally { h.close(); fs.rmSync(mountDir, { recursive: true, force: true }); }
});

// 3. Real createDaemon thin-wiring E2E: production defaults, HTTP routes, 503 asr_unconfigured, & Space Forget 0-byte shred
test("W5C-3: createDaemon preserves production defaults, wires proactive/recipe routes, returns 503 asr_unconfigured, and 0-byte shreds proactive tables", async (t) => {
  const dir = makeTmp("silan-w5-int-e2e-");
  const daemon = await createDaemon({ dataDir: dir, port: 0, watchS2Assets: false });
  t.after(async () => { await daemon.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const tok = daemon.authToken!;
  const call = async <T>(method: string, urlPath: string, body?: unknown) => {
    const res = await fetch(`${daemon.url}${urlPath}`, {
      method,
      headers: { authorization: `Bearer ${tok}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, data: (await res.json()) as T };
  };

  const health = await call<{ authorizationMode: string; enableDetachedRuns: boolean }>("GET", "/api/health");
  assert.equal(health.status, 200);
  assert.equal(health.data.authorizationMode, "legacy_trust_cell");
  assert.equal(health.data.enableDetachedRuns, false);

  const sp = (await call<{ space: { id: string; compartmentId: string } }>("POST", "/api/spaces", { id: "sp_w5_int", name: "W5 Integration Space" })).data.space;
  assert.equal((await call<{ config: { enabled: boolean } }>("GET", `/api/spaces/${sp.id}/proactive-triggers`)).data.config.enabled, false);

  const wavB64 = Buffer.from("RIFF\x24\x00\x00\x00WAVEfmt \x10\x00\x00\x00\x01\x00\x01\x00\x80\x3e\x00\x00\x00\x7d\x00\x00\x02\x00\x10\x00data\x00\x00\x00\x00", "latin1").toString("base64");
  const asrRes = await call<{ error: string }>("POST", `/api/spaces/${sp.id}/audio/memo`, { audioBase64: wavB64, mimeType: "audio/wav" });
  assert.equal(asrRes.status, 503);
  assert.equal(asrRes.data.error, "asr_unconfigured");

  const exp = await call<{ recipe: Record<string, unknown> }>("GET", `/api/spaces/${sp.id}/recipe/export`);
  assert.equal(exp.status, 200);
  const imp = await call<{ space: { id: string }; proactiveTriggers: { enabled: boolean } }>("POST", "/api/spaces/recipes/import", { recipe: exp.data.recipe, spaceName: "W5 Imported Space" });
  assert.equal(imp.status, 201);
  assert.equal(imp.data.proactiveTriggers.enabled, false);
  assert.equal((await call<{ config: { enabled: boolean } }>("GET", `/api/spaces/${imp.data.space.id}/proactive-triggers`)).data.config.enabled, false);

  assert.equal((await call("PUT", `/api/spaces/${sp.id}/proactive-triggers`, { enabled: true, emailReplyEnabled: true })).status, 200);
  assert.equal((await call("POST", `/api/spaces/${sp.id}/proactive-triggers/events`, { kind: "email_reply", from: "u@ex.test", subject: "Check", textBody: "Check" })).status, 200);
  const runs = (await call<{ runs: Array<{ id: string }> }>("GET", `/api/spaces/${sp.id}/proactive-triggers/runs`)).data.runs;
  assert.equal(runs.length, 1);
  const runId = runs[0]!.id;

  assert.equal((await call("POST", `/api/compartments/${sp.compartmentId}/shred`, {})).status, 200);
  const db = daemon.store.getDatabase();
  assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM proactive_trigger_configs WHERE space_id = ?`).get(sp.id) as { n: number }).n, 0);
  assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM proactive_trigger_runs WHERE space_id = ?`).get(sp.id) as { n: number }).n, 0);
  assert.equal(fs.readFileSync(path.join(dir, "daemon.sqlite")).includes(runId), false);
});
