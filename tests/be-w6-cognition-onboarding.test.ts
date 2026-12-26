import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Hono } from "hono";
import { createDaemon, type DaemonAuthContext, type DaemonHandle, type DaemonVariables } from "../apps/daemon/src/index.ts";
import { registerCognitionOnboardingRoutes } from "../apps/daemon/src/routes/cognition-onboarding.ts";
import { selectStandaloneTurnTools } from "../apps/daemon/src/runtime/executor-turn-bridge.ts";
import { runPeriodicReview, type CognitionOnboardingDeps } from "../apps/daemon/src/services/cognition-onboarding.ts";
import { DEFAULT_BOT_CAP_PRESET, S2_TOOL_NAMES, S2ToolNameSchema, type Bot } from "../packages/contracts/src/index.ts";

const HUMAN_TOK = "silan_w6a_human_token_0123456789abcdef";
const T0 = Date.now();
const makeTempDir = (prefix: string) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const humanAuth = (req: { authorization?: string }): DaemonAuthContext =>
  req.authorization === `Bearer ${HUMAN_TOK}` ? { ok: true, principal: "lev", isHuman: true } : { ok: false };

function buildOnboardingApp(daemon: DaemonHandle, nowFn: () => number) {
  const deps: CognitionOnboardingDeps = {
    kernel: daemon.kernel, store: daemon.store, nowMs: nowFn, kekManager: daemon.kekManager,
    leakFirewall: daemon.leakFirewall, getLeakFirewallForAuth: () => daemon.leakFirewall,
    getLeakFirewallForSpace: () => daemon.leakFirewall, scanner: daemon.scanner, getScannerForSpace: () => daemon.scanner,
    memoryStore: daemon.memoryStore, commitmentStore: daemon.commitmentStore, preferenceRecorder: daemon.preferenceRecorder,
    synthesisStore: daemon.synthesisStore, tensionStore: daemon.tensionStore,
    backgroundCognitionBudgetStore: daemon.backgroundCognitionBudgetStore, noteStore: daemon.noteStore,
  };
  const app = new Hono<{ Variables: DaemonVariables }>();
  app.use("/api/*", async (c, next) => {
    const auth = humanAuth({ authorization: c.req.header("authorization") });
    if (!auth.ok) return c.json({ error: "Unauthorized" }, 401);
    c.set("auth", auth);
    await next();
  });
  registerCognitionOnboardingRoutes(app, deps);
  const reqJson = async (method: string, urlPath: string, body?: unknown) => {
    const res = await app.request(`http://127.0.0.1${urlPath}`, {
      method,
      headers: { authorization: `Bearer ${HUMAN_TOK}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    return { status: res.status, json: text ? (JSON.parse(text) as Record<string, unknown>) : {}, text };
  };
  return { app, deps, reqJson };
}

async function daemonApi(daemon: DaemonHandle, method: string, urlPath: string, body?: unknown) {
  const res = await fetch(`${daemon.url}${urlPath}`, {
    method,
    headers: { authorization: `Bearer ${HUMAN_TOK}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  return { status: res.status, json: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
}

test("1. BE-W5 Minor: S2_TOOL_NAMES includes spreadsheet_write & single-tool whitelist Bot stays on S2 toolset", () => {
  assert.ok(S2_TOOL_NAMES.includes("spreadsheet_write"));
  assert.equal(S2ToolNameSchema.parse("spreadsheet_write"), "spreadsheet_write");

  const makeBot = (toolWhitelist: string[]): Bot => ({
    id: "bot_sheet_only", name: "Sheet Assistant", handle: "sheet-assistant", compartmentId: "cmp_bot_sheet_only",
    personaPrompt: "Help maintain clean household & shop spreadsheets.", defaultHarness: "s2",
    capPreset: { ...DEFAULT_BOT_CAP_PRESET, allowFileWrite: true, allowedRights: ["ReadPlain", "Propose", "Commit"] },
    disclosurePolicy: { shareWithBrain: false, allowCrossSpaceRecall: false, shareOwnPrivateInSpaces: false, maxDisclosureBits: 0 },
    toolWhitelist, tags: [], lifecycleState: "active", archivedAtMs: null, createdAtMs: T0, updatedAtMs: T0,
  });

  const s2Sel = selectStandaloneTurnTools({
    executedHarness: "s2", turnWeight: "heavyweight", spaceId: "spc_shop", bot: makeBot(["spreadsheet_write"]),
  });
  assert.equal(s2Sel.usingLegacyToolSet, false);
  assert.deepStrictEqual(s2Sel.effectiveAllTools.map((t) => t.name), ["spreadsheet_write"]);

  const legacySel = selectStandaloneTurnTools({
    executedHarness: "s2", turnWeight: "heavyweight", spaceId: "spc_shop", bot: makeBot(["read_note"]),
  });
  assert.equal(legacySel.usingLegacyToolSet, true);
});

test("2. F-02.04: Cross-space analogies cite provenance & exclude archived/shredded/shared/private/secret items via real OutboundLeakFirewall", async () => {
  const dataDir = makeTempDir("silan-w6a-f0204-");
  const daemon = await createDaemon({ dataDir, port: 0, authenticator: humanAuth });
  try {
    const { reqJson } = buildOnboardingApp(daemon, () => T0);
    for (const [id, name] of [["spc_bakery", "面包店运营"], ["spc_studio", "设计工作室"], ["spc_archived", "旧展览归档"], ["spc_forgotten", "已遗忘项目"]] as const) {
      assert.equal((await daemonApi(daemon, "POST", "/api/spaces", { id, name })).status, 201);
    }
    assert.equal((await daemonApi(daemon, "POST", "/api/shared-spaces", { spaceId: "spc_shared", name: "共享空间" })).status, 201);

    const vaultSecret = "StudioVaultOpaqueSecret_99118822ZZ";
    assert.equal((await daemonApi(daemon, "POST", "/api/secrets", { name: "studio_vendor_key", kind: "api_key", value: vaultSecret })).status, 201);

    const studio = daemon.store.getSpace("spc_studio")!;
    const archived = daemon.store.getSpace("spc_archived")!;
    const forgotten = daemon.store.getSpace("spc_forgotten")!;
    const shared = daemon.store.getSpace("spc_shared")!;
    const tensionText = "Rushing into an irreversible supplier contract creates one-way lock-in that cannot be unwound cheaply.";

    daemon.tensionStore.saveCard({ spaceId: studio.id, compartmentId: studio.compartmentId, predicate: "speed_vs_reversibility", anchor: "studio-print-contract", evidenceQuote: "Rushing the print sign-off locked in non-refundable plates.", confidence: 0.92, createdAtMs: T0 });
    daemon.memoryStore.upsertEntry({ compartmentId: studio.compartmentId, scope: "space", spaceId: studio.id, layer: "L1", title: "Rush supplier lock-in lesson", content: tensionText, provenance: "stated", worldScope: "real", evidenceQuote: "Signing before sample check made cancellation impossible.", sourceRef: "memo:studio-01", confidence: 0.9, tags: ["operations"], validFromMs: T0 - 1_000, recordedAtMs: T0 - 1_000 });
    daemon.noteStore.createNote({ spaceId: studio.id, compartmentId: studio.compartmentId, title: "Supplier lock-in playbook", pageKind: "wiki", author: "user", actorId: "human:lev", blocks: [{ kind: "paragraph", content: tensionText }], nowMs: T0 });
    daemon.memoryStore.upsertEntry({ compartmentId: studio.compartmentId, scope: "space", spaceId: studio.id, layer: "L1", title: "Private contract note", content: tensionText, provenance: "stated", worldScope: "real", evidenceQuote: "Private family terms cannot be shared across spaces.", confidence: 0.9, tags: ["space_private"], validFromMs: T0 - 1_000, recordedAtMs: T0 - 1_000 });
    daemon.memoryStore.upsertEntry({ compartmentId: studio.compartmentId, scope: "space", spaceId: studio.id, layer: "L1", title: "Leaked key memo", content: `${tensionText} key=sk-ant-api03-SECRETLEAKBLOCKED1234567890abcdefghijklmnop`, provenance: "stated", worldScope: "real", evidenceQuote: "sk-ant-api03-SECRETLEAKBLOCKED1234567890abcdefghijklmnop", confidence: 0.9, tags: ["ops"], validFromMs: T0 - 1_000, recordedAtMs: T0 - 1_000 });
    daemon.noteStore.createNote({ spaceId: studio.id, compartmentId: studio.compartmentId, title: "Vault leaked wiki", pageKind: "wiki", author: "user", actorId: "human:lev", blocks: [{ kind: "paragraph", content: `${tensionText} token=${vaultSecret}` }], nowMs: T0 });

    daemon.tensionStore.saveCard({ spaceId: archived.id, compartmentId: archived.compartmentId, predicate: "speed_vs_reversibility", anchor: "archived-anchor", evidenceQuote: "Archived space rushing mistake.", confidence: 0.95, createdAtMs: T0 });
    daemon.tensionStore.saveCard({ spaceId: forgotten.id, compartmentId: forgotten.compartmentId, predicate: "speed_vs_reversibility", anchor: "forgotten-anchor", evidenceQuote: "Forgotten space rushing mistake.", confidence: 0.95, createdAtMs: T0 });
    daemon.tensionStore.saveCard({ spaceId: shared.id, compartmentId: shared.compartmentId, predicate: "speed_vs_reversibility", anchor: "shared-anchor", evidenceQuote: "Shared space rushing mistake.", confidence: 0.95, createdAtMs: T0 });

    assert.equal((await daemonApi(daemon, "POST", "/api/spaces/spc_archived/archive")).status, 200);
    assert.equal((await daemonApi(daemon, "POST", `/api/compartments/${forgotten.compartmentId}/shred`, { teardownSpace: true })).status, 200);

    const hitRes = await reqJson("GET", `/api/spaces/spc_bakery/analogies?query=${encodeURIComponent(tensionText)}`);
    assert.equal(hitRes.status, 200);
    const analogies = hitRes.json.analogies as Array<Record<string, unknown>>;
    assert.ok(analogies.length >= 3);
    assert.ok(analogies.every((a) => a.sourceSpaceId === "spc_studio" && Boolean(a.sourceRef) && Boolean(a.structuralPattern) && Boolean(a.evidenceQuote) && Boolean(a.relevanceReason)));
    assert.ok(analogies.some((a) => a.sourceKind === "tension_card" && a.sourceRef === "studio-print-contract"));
    assert.ok(analogies.some((a) => a.sourceKind === "memory" && Boolean(a.memoryId)));
    assert.ok(analogies.some((a) => a.sourceKind === "wiki" && Boolean(a.noteId)));
    assert.ok(!hitRes.text.includes("spc_archived") && !hitRes.text.includes("spc_forgotten") && !hitRes.text.includes("spc_shared"));
    assert.ok(!hitRes.text.includes("space_private") && !hitRes.text.includes("sk-ant-api03") && !hitRes.text.includes(vaultSecret));
    assert.ok(Number(hitRes.json.filteredSensitiveCount) >= 3);

    const silentRes = await reqJson("GET", `/api/spaces/spc_bakery/analogies?query=${encodeURIComponent("Bought fresh bread and oranges today")}`);
    assert.equal(silentRes.status, 200);
    assert.deepStrictEqual(silentRes.json.analogies, []);
    assert.equal(silentRes.json.silent, true);
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("3. F-02.09: Periodic review aggregates commitments/deliberations/trial prefs/notes into editable draft under budget & AbortSignal", async () => {
  const dataDir = makeTempDir("silan-w6a-f0209-");
  const daemon = await createDaemon({ dataDir, port: 0, authenticator: humanAuth });
  try {
    const { deps, reqJson } = buildOnboardingApp(daemon, () => T0);
    assert.equal((await daemonApi(daemon, "POST", "/api/spaces", { id: "spc_review", name: "季度筹备" })).status, 201);
    const space = daemon.store.getSpace("spc_review")!;

    const doneCmt = daemon.commitmentStore.createCommitment({ spaceId: space.id, compartmentId: space.compartmentId, direction: "owed_by_me", posture: "drive", status: "accepted", title: "发给合作方活动日程", nowMs: T0 - 86_400_000 });
    daemon.commitmentStore.transitionStatus(doneCmt.id, "fulfilled", { nowMs: T0 - 3_600_000 });
    daemon.commitmentStore.createCommitment({ spaceId: space.id, compartmentId: space.compartmentId, direction: "owed_to_me", posture: "watch", title: "确认场地报价单", dueAtMs: T0 - 1_000, nowMs: T0 - 86_400_000 });

    const delib = daemon.store.createDeliberation({
      spaceId: space.id, question: "选择线下场地", chosenOption: "社区空间 A", rationale: "交通便利且预算可控",
      rejectedOptions: [{ option: "酒店大堂", reason: "费用超预算" }], assumptions: ["参会人数不超过 40 人"],
      flipConditions: [{ id: "fc_cap", condition: "报名人数超过 50 人", triggered: false }], evidenceQuotes: ["当前已报名 32 人"],
    }, 1);
    daemon.store.flipDeliberation(delib.id, { flipConditionId: "fc_cap", triggerEvidence: "报名已达 56 人", flipLinkedMandate: false }, 1);
    daemon.noteStore.createNote({ spaceId: space.id, compartmentId: space.compartmentId, title: "嘉宾联络清单", author: "user", actorId: "human:lev", blocks: [{ kind: "paragraph", content: "已确认 5 位分享嘉宾。" }], nowMs: T0 - 7_200_000 });
    daemon.memoryStore.upsertEntry({ compartmentId: space.compartmentId, scope: "space", spaceId: space.id, layer: "L1", title: "Space style preference: density = concise", content: "Prefer concise summaries.", provenance: "stated", worldScope: "real", evidenceQuote: "User selected concise sample.", confidence: 0.88, pinned: false, tags: ["preference", "preference_sample", "preference:trial", "trial:count:1", "dimension:density", "level:concise"], recordedAtMs: T0 - 1_800_000 });

    const rev = await reqJson("POST", "/api/spaces/spc_review/periodic-review", { windowDays: 7 });
    assert.equal(rev.status, 201);
    assert.equal(rev.json.budgetStatus, "completed");
    assert.equal(rev.json.spentCostUsd, 0);
    assert.equal(rev.json.autoDispatched, false);
    assert.equal((rev.json.completedCommitments as unknown[]).length, 1);
    assert.equal((rev.json.openCommitments as unknown[]).length, 1);
    assert.equal((rev.json.deliberationShifts as unknown[]).length, 1);
    assert.equal((rev.json.preferenceTrialCandidates as unknown[]).length, 1);
    assert.equal((rev.json.touchedNotes as unknown[]).length, 1);
    const draftNoteId = rev.json.draftNoteId as string;
    const draftNote = daemon.noteStore.getNote(draftNoteId, { spaceId: space.id })!;
    assert.ok(draftNote && draftNote.tags.includes("periodic-review"));
    const edited = daemon.noteStore.applyEdits(draftNoteId, { baseRevision: draftNote.revision, author: "user", actorId: "human:lev", spaceId: space.id, operations: [{ op: "update", blockId: draftNote.blocks[1]!.id, content: "人类已补充复盘心得。" }] });
    assert.equal(edited.revision, draftNote.revision + 1);
    assert.equal(daemon.backgroundCognitionBudgetStore.getSpendSnapshot(T0).dailySpentUsd, 0);

    // Budget cap enforcement & AbortSignal preemption
    daemon.backgroundCognitionBudgetStore.confirmEnable({ billingSource: "metered_api", dailyReminderLimitUsd: 0.05 }, T0);
    daemon.backgroundCognitionBudgetStore.recordSpend({ taskKind: "wiki_compile", billingSource: "metered_api", costUsd: 0.06, nowMs: T0 });
    const blocked = await reqJson("POST", "/api/spaces/spc_review/periodic-review", { windowDays: 7 });
    assert.equal(blocked.status, 200);
    assert.equal(blocked.json.budgetStatus, "skipped_budget_inquiry");
    assert.equal(blocked.json.draftNoteId, null);

    daemon.backgroundCognitionBudgetStore.acknowledgeThresholdDecision({ dailyReminderLimitUsd: 1, resumeActive: true }, T0);
    const ac = new AbortController();
    ac.abort();
    const aborted = runPeriodicReview({ deps, auth: { ok: true, principal: "lev", isHuman: true }, spaceId: space.id, signal: ac.signal });
    assert.equal(aborted.budgetStatus, "aborted");
    assert.equal(aborted.draftNoteId, null);
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("4. F-01.02: Folder icebreaker scans real mount into 3 domain-neutral suggestions & rejects outside/traversal/secrets/symlink paths", async () => {
  const dataDir = makeTempDir("silan-w6a-f0102-data-");
  const mountDir = makeTempDir("silan-w6a-f0102-mount-");
  const outsideDir = makeTempDir("silan-w6a-f0102-out-");
  const daemon = await createDaemon({ dataDir, port: 0, authenticator: humanAuth });
  try {
    fs.writeFileSync(path.join(mountDir, "春季报价_v1.md"), "春季礼盒报价初稿：单价 88 元，预计 200 盒。");
    fs.writeFileSync(path.join(mountDir, "春季报价_v2_final.md"), "春季礼盒定稿：单价 92 元，3 月 15 日前交付。");
    fs.writeFileSync(path.join(mountDir, "成本核算.csv"), "项目,金额\n包装,4200\n原料,9600\n");
    fs.writeFileSync(path.join(mountDir, "客户跟进.txt"), "林女士希望下周三前收到样品确认。");
    fs.writeFileSync(path.join(outsideDir, "private.txt"), "outside secret file");
    fs.symlinkSync(outsideDir, path.join(mountDir, "escape-link"));

    assert.equal((await daemonApi(daemon, "POST", "/api/spaces", { id: "spc_shop", name: "礼盒店", mountedFolders: [mountDir] })).status, 201);
    const { reqJson } = buildOnboardingApp(daemon, () => T0);

    const res = await reqJson("POST", "/api/spaces/spc_shop/folder-icebreaker", {});
    assert.equal(res.status, 200);
    assert.equal(res.json.totalFiles, 4);
    const suggestions = res.json.suggestions as Array<{ title: string; delegationPrompt: string; targetFiles: string[]; reason: string }>;
    assert.equal(suggestions.length, 3);
    for (const sug of suggestions) {
      assert.ok(sug.title.length > 0 && sug.delegationPrompt.length > 0 && sug.reason.length > 0 && sug.targetFiles.length > 0);
      assert.doesNotMatch(`${sug.title} ${sug.delegationPrompt} ${sug.reason}`, /\b(?:git|tsc|npm|cargo|pytest|repo|deploy|refactor|pull request)\b/i);
    }

    for (const badPath of [outsideDir, "../outside", daemon.kekManager.secretsDir, path.join(mountDir, "escape-link")]) {
      const denied = await reqJson("POST", "/api/spaces/spc_shop/folder-icebreaker", { folderPath: badPath });
      assert.equal(denied.status, 403, `Expected 403 for ${badPath}, got ${denied.status}: ${denied.text}`);
    }
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(mountDir, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

test("5. F-01.09: 2-choice preference calibration writes directly into BE-W2 dual-speed L1 trial layer without bypassing promotion gate", async () => {
  const dataDir = makeTempDir("silan-w6a-f0109-");
  const daemon = await createDaemon({ dataDir, port: 0, authenticator: humanAuth });
  try {
    assert.equal((await daemonApi(daemon, "POST", "/api/spaces", { id: "spc_cal", name: "写作与规划" })).status, 201);
    const { reqJson } = buildOnboardingApp(daemon, () => T0);

    const cal = await reqJson("POST", "/api/spaces/spc_cal/preference-calibration", { feedbackText: "平时同步有点太啰嗦了" });
    assert.equal(cal.status, 201);
    assert.equal(cal.json.optionsCount, 2);
    const sampleSet = cal.json.sampleSet as { id: string; dimension: string; fixedAxes: Record<string, string>; samples: Array<{ id: string; level: string }> };
    assert.equal(sampleSet.dimension, "density");
    assert.equal(sampleSet.samples.length, 2);
    assert.equal(Object.keys(sampleSet.fixedAxes).length, 3);

    const forged = await reqJson("POST", "/api/spaces/spc_cal/preference-calibration/choose", { sampleSetId: sampleSet.id, chosenSampleId: sampleSet.samples[0]!.id, isHuman: true });
    assert.equal(forged.status, 403);

    const chosen = await reqJson("POST", "/api/spaces/spc_cal/preference-calibration/choose", {
      sampleSetId: sampleSet.id, chosenSampleId: sampleSet.samples[0]!.id, userRemark: "希望先说重点", layer: "L0",
    });
    assert.equal(chosen.status, 201);
    assert.equal(chosen.json.promotionStatus, "trial");
    assert.equal(chosen.json.recurrenceCount, 1);
    const mem = chosen.json.memoryEntry as { id: string; layer: string; pinned: boolean; tags: string[] };
    assert.equal(mem.layer, "L1");
    assert.equal(mem.pinned, false);
    assert.ok(mem.tags.includes("preference:trial"));

    const l0 = daemon.memoryStore.assembleL0(128_000, { actorId: "human:lev", spaceId: "spc_cal", allowCrossSpace: false });
    assert.ok(!l0.entries.some((e) => e.id === mem.id));
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
