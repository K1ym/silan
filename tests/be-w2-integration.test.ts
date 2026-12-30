import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
  type Context,
  type SystemMessage,
} from "@earendil-works/pi-ai";
import { createDaemon } from "../apps/daemon/src/index.ts";
import { S2SoftHarnessPolicySchema, type PlaybookDefinitionV2 } from "../packages/contracts/src/index.ts";
import { ControlledBackgroundCognitionPort } from "../packages/ports/src/index.ts";
import { probeBwrapAvailableAsync } from "../packages/sandbox/src/index.ts";

const makeTmp = (prefix: string) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

async function apiJson<T = Record<string, unknown>>(
  baseUrl: string,
  token: string,
  method: string,
  pathname: string,
  body?: unknown,
): Promise<{ status: number; data: T }> {
  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: (await res.json().catch(() => ({}))) as T };
}

async function waitForCondition(check: () => Promise<boolean>, timeoutMs = 2500): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.fail(`Condition not met within ${timeoutMs}ms`);
}

// E2E-1: Hysteresis compaction + live activeBlockers + tail active constraints (static prefix untouched)
test("BE-W2 E2E-1: /api/runtime/turn wires live activeBlockers & preserves tail constraints across L2 hysteresis compaction", async () => {
  const dataDir = makeTmp("silan-w2-e2e1-");
  const faux = fauxProvider({
    api: "openai-responses",
    provider: "faux-w2-e2e1",
    models: [{ id: "m-w2-e2e1", name: "m-w2-e2e1", contextWindow: 128_000, maxTokens: 4096, reasoning: false, cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0.1 } }],
  });
  const models = createModels();
  models.setProvider(faux.provider);

  const seenContexts: Context[] = [];
  faux.setResponses([
    (ctx) => { seenContexts.push(ctx); return fauxAssistantMessage([fauxToolCall("doc_catalog", {}, { id: "e2e1_cat" })], { stopReason: "toolUse" }); },
    (ctx) => { seenContexts.push(ctx); return fauxAssistantMessage([], { stopReason: "error", errorMessage: "context_length_exceeded" }); },
    (ctx) => { seenContexts.push(ctx); return fauxAssistantMessage([fauxText("L2 compaction checkpoint summary.")]); },
    (ctx) => { seenContexts.push(ctx); return fauxAssistantMessage([fauxText("已保留本期例外与翻案前提并完成核对。")]); },
  ]);

  const daemon = await createDaemon({
    dataDir, port: 0, models, disableExternalHarnesses: true, watchS2Assets: false,
    defaultModel: { provider: faux.provider.id, modelId: "m-w2-e2e1" },
  });
  const tok = daemon.authToken!;
  try {
    const sp = (await apiJson<{ space: { id: string; compartmentId: string } }>(daemon.url, tok, "POST", "/api/spaces", { name: "春季货品运营" })).data.space;

    const cmt = (await apiJson<{ commitment: { id: string } }>(daemon.url, tok, "POST", `/api/spaces/${sp.id}/commitments`, {
      title: "提交春季新品报价单给李总", counterparty: "李总", direction: "owed_by_me", status: "accepted", dueAtMs: Date.now() - 3_600_000,
    })).data.commitment;

    const dlb = (await apiJson<{ deliberation: { id: string; flipConditions: Array<{ id: string }> } }>(daemon.url, tok, "POST", "/api/deliberations", {
      spaceId: sp.id, question: "是否继续采用主供应商 A 供货", chosenOption: "维持主供应商 A", rationale: "既往准时率 98%",
      assumptions: ["交期不超过 5 天"], flipConditions: [{ id: "fc_delay_7d", condition: "供应商 A 交期延迟超过 7 天" }], evidenceQuotes: ["合同约定 5 天"],
    })).data.deliberation;
    assert.equal((await apiJson(daemon.url, tok, "POST", `/api/deliberations/${dlb.id}/flip`, {
      flipConditionId: dlb.flipConditions[0]!.id, triggerEvidence: "最新批次已延迟 9 天仍未发货",
    })).status, 200);

    assert.equal((await apiJson(daemon.url, tok, "POST", "/api/mandates", {
      spaceId: sp.id, title: "对外报价红线", statement: "先核对库存再报价", constraints: ["严禁发送未核对库存的报价单"],
    })).status, 201);

    assert.equal((await apiJson(daemon.url, tok, "POST", "/api/memory", {
      spaceId: sp.id, scope: "space", layer: "L0", title: "春季运费本期例外",
      content: "本期例外：3 月老客户试用单免收运费，下期恢复 15 元/单。", evidenceQuote: "3 月促销会议纪要",
      provenance: "stated", confidence: 0.95, pinned: true, tags: ["exception"],
    })).status, 201);

    const turnRes = await apiJson<{
      executedHarness: string;
      situationFrame: { activeBlockers: string[] };
      s2Trace?: { l2CompactionsTriggered: number };
    }>(daemon.url, tok, "POST", "/api/runtime/turn", {
      spaceId: sp.id, conversationId: "conv_e2e1_hysteresis", prompt: "核对春季报价单和发货阻塞项。", explicitWeight: "heavyweight",
    });

    assert.equal(turnRes.status, 200);
    assert.equal(turnRes.data.executedHarness, "s2");
    assert.equal(turnRes.data.s2Trace?.l2CompactionsTriggered, 1);

    const blockers = turnRes.data.situationFrame.activeBlockers;
    assert.ok(blockers.length >= 2, `Expected >=2 live blockers, got ${JSON.stringify(blockers)}`);
    assert.ok(blockers.some((b) => b.includes(cmt.id) || b.includes("提交春季新品报价单")));
    assert.ok(blockers.some((b) => b.includes(dlb.id) || b.includes("延迟")));

    assert.equal(seenContexts.length, 4);
    const sys0 = seenContexts[0]!.messages[0] as SystemMessage;
    const sysPost = seenContexts[3]!.messages[0] as SystemMessage;
    assert.equal(JSON.stringify(sys0.sections), JSON.stringify(sysPost.sections));
    assert.equal(JSON.stringify(sys0).includes("3 月老客户试用单免收运费"), false);

    for (const ctx of [seenContexts[0]!, seenContexts[1]!, seenContexts[3]!]) {
      const tailMsg = ctx.messages[ctx.messages.length - 1]!;
      assert.equal(tailMsg.role, "user");
      const tailText = JSON.stringify(tailMsg.content);
      assert.ok(tailText.includes("3 月老客户试用单免收运费"));
      assert.ok(tailText.includes("下期恢复 15 元/单"));
      assert.ok(tailText.includes("严禁发送未核对库存的报价单"));
    }
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

// E2E-2: B2 cross-wording + note override + dual-speed preference promote + D3③ budget + real firewall/bwrap + foreground yield
test("BE-W2 E2E-2: B2 Memory 2.0, override feedback, dual-speed preference promotion, D3③ budget, real firewall/bwrap, & foreground abort yield", async () => {
  const dataDir = makeTmp("silan-w2-e2e2-");
  const faux = fauxProvider({
    api: "openai-responses",
    provider: "faux-w2-e2e2",
    models: [{ id: "faux-1", cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 } }],
  });
  faux.setResponses([
    () => fauxAssistantMessage([fauxText("已记录安排，报价回信目前仍是草稿，尚未发送。")]),
    () =>
      fauxAssistantMessage([
        fauxText(
          JSON.stringify({
            facts: [
              {
                sourceRole: "user_prompt",
                evidenceQuote: "我们画册一般用 157g 哑光铜版纸，因为灯下反光小",
                temporalScope: "long_term_preference",
              },
              {
                sourceRole: "user_prompt",
                evidenceQuote: "这期例外改用特种艺术纸",
                temporalScope: "current_period_exception",
                until: "default",
              },
              {
                sourceRole: "assistant_reply",
                evidenceQuote: "报价回信目前仍是草稿，尚未发送。",
                temporalScope: "draft_status",
              },
            ],
          }),
        ),
      ]),
    () => fauxAssistantMessage([fauxText("前台会话已接管。")]),
  ]);
  const models = createModels();
  models.setProvider(faux.provider);

  const daemon = await createDaemon({
    dataDir, port: 0, models, disableExternalHarnesses: true, watchS2Assets: false,
    autoPostTurnDistill: true,
    defaultModel: { provider: faux.provider.id, modelId: faux.models[0]!.id },
    spendBudget: { dailyLimitUsd: 1.0, perTaskLimitUsd: 0.5 },
  });
  const tok = daemon.authToken!;
  try {
    assert.ok(daemon.backgroundCognitionPort instanceof ControlledBackgroundCognitionPort);
    assert.equal(await probeBwrapAvailableAsync("bwrap"), true, "Real Linux bwrap must be available");

    const sp = (await apiJson<{ space: { id: string; compartmentId: string } }>(daemon.url, tok, "POST", "/api/spaces", { name: "设计出版工坊" })).data.space;

    // 1. Cross-wording B2 distillation ('一般用') + assistantReply draft status
    assert.equal((await apiJson(daemon.url, tok, "POST", "/api/runtime/turn", {
      spaceId: sp.id, conversationId: "conv_e2e2_b2",
      prompt: "我们画册一般用 157g 哑光铜版纸，因为灯下反光小；这期例外改用特种艺术纸，下期恢复哑光铜版纸。",
    })).status, 200);
    await waitForCondition(async () => {
      const mem = await apiJson<{ entries: Array<{ content: string }> }>(daemon.url, tok, "GET", `/api/memory?spaceId=${sp.id}`);
      const s = JSON.stringify(mem.data.entries);
      return s.includes("157g 哑光铜版纸") && s.includes("尚未发送");
    });

    // 2. Manual note override feedback (real OutboundLeakFirewall blocks secrets; clean override distills feedback)
    const note = (await apiJson<{ note: { id: string; revision: number; blocks: Array<{ id: string }> } }>(
      daemon.url, tok, "POST", `/api/spaces/${sp.id}/notes`,
      { title: "排版守则", blocks: [{ kind: "paragraph", content: "默认段落排版。" }] },
    )).data.note;
    assert.equal((await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/notes/${note.id}/edits`, {
      baseRevision: note.revision,
      operations: [{ op: "update", blockId: note.blocks[0]!.id, content: `以后用 ${["sk", "proj", "LiveSecretKey1234567890ABCDEFGH"].join("-")}` }],
    })).status, 400);
    assert.equal((await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/notes/${note.id}/edits`, {
      baseRevision: note.revision,
      operations: [{ op: "update", blockId: note.blocks[0]!.id, content: "以后统一保留 18mm 页边距，绝不压缩页脚注释。" }],
    })).status, 200);
    await waitForCondition(async () => {
      const mem = await apiJson<{ entries: Array<{ tags: string[]; content: string }> }>(daemon.url, tok, "GET", `/api/memory?spaceId=${sp.id}`);
      return mem.data.entries.some((e) => e.tags.includes("feedback:user_override") && e.content.includes("18mm 页边距"));
    });

    // 3. Dual-speed preference trial -> /preferences/samples/promote -> L0 + pinned + LivingSynthesis
    const sampleSet = (await apiJson<{ sampleSet: { id: string; dimension: string; samples: Array<{ id: string; level: string }> } }>(
      daemon.url, tok, "POST", `/api/spaces/${sp.id}/preference-samples`, { dimension: "density", promptContext: "编辑审校汇报" },
    )).data.sampleSet;
    const chosen = await apiJson<{ promotionStatus: string; memoryEntry: { layer: string; pinned: boolean }; chosenSample: { level: string } }>(
      daemon.url, tok, "POST", `/api/spaces/${sp.id}/preference-samples/choose`,
      { sampleSetId: sampleSet.id, chosenSampleId: sampleSet.samples[0]!.id, applicableConditions: ["日常进度汇报"], exclusionBoundaries: ["正式报价终稿"] },
    );
    assert.equal(chosen.status, 201);
    assert.equal(chosen.data.promotionStatus, "trial");
    assert.equal(chosen.data.memoryEntry.layer, "L1");
    assert.equal(chosen.data.memoryEntry.pinned, false);

    const promoted = await apiJson<{ promoted: boolean; synthesisRevision?: number; memoryEntry: { layer: string; pinned: boolean } }>(
      daemon.url, tok, "POST", `/api/spaces/${sp.id}/preferences/samples/promote`,
      { dimension: sampleSet.dimension, level: chosen.data.chosenSample.level, explicitPermanentConfirm: true, applicableConditions: ["日常进度汇报"], exclusionBoundaries: ["正式报价终稿"] },
    );
    assert.equal(promoted.status, 200);
    assert.equal(promoted.data.promoted, true);
    assert.equal(promoted.data.memoryEntry.layer, "L0");
    assert.equal(promoted.data.memoryEntry.pinned, true);
    assert.ok((promoted.data.synthesisRevision ?? 0) >= 1);

    // 4. D3③ Budget: unconfirmed & over-threshold -> skipped_budget_inquiry; subscription exempts 5% cap
    const initBudget = await apiJson<{ policy: { enabled: boolean; promptState: string } }>(daemon.url, tok, "GET", "/api/memory/background-budget");
    assert.equal(initBudget.status, 200);
    assert.equal(initBudget.data.policy.enabled, false);
    assert.equal(initBudget.data.policy.promptState, "awaiting_first_enable");

    const wikiUnconfirmed = await apiJson<{ budgetStatus: string; batch: { estimatedCostUsd: number } }>(
      daemon.url, tok, "POST", "/api/wiki/compile", { spaceId: sp.id, useUserBudgetPolicy: true },
    );
    assert.equal(wikiUnconfirmed.status, 200);
    assert.equal(wikiUnconfirmed.data.budgetStatus, "skipped_budget_inquiry");
    assert.equal(wikiUnconfirmed.data.batch.estimatedCostUsd, 0);

    assert.equal((await apiJson(daemon.url, tok, "PUT", "/api/memory/background-budget", {
      action: "confirm_enable", runSchedule: "idle_auto", routeMode: "deterministic_only", billingSource: "metered_api", dailyReminderLimitUsd: 0.01,
    })).status, 200);
    daemon.backgroundCognitionBudgetStore.recordSpend({ taskKind: "idle_consolidation", billingSource: "metered_api", costUsd: 0.01, spaceId: sp.id, compartmentId: sp.compartmentId });
    const consOver = await apiJson<{ skipped: boolean; status: string; inquiryKind: string }>(
      daemon.url, tok, "POST", "/api/memory/consolidate", { spaceId: sp.id, budget: { maxCostUsd: 0.005 } },
    );
    assert.equal(consOver.data.skipped, true);
    assert.equal(consOver.data.status, "skipped_budget_inquiry");
    assert.equal(consOver.data.inquiryKind, "threshold_reached");

    assert.equal((await apiJson(daemon.url, tok, "PUT", "/api/memory/background-budget", {
      action: "confirm_enable", runSchedule: "idle_auto", routeMode: "deterministic_only", billingSource: "subscription_harness",
      dailyReminderLimitUsd: null, exemptMeteredRatioCapForSubscriptionOrLocal: true,
    })).status, 200);
    const wikiSub = await apiJson<{ budgetStatus: string; exemptFromMeteredRatioCap: boolean }>(daemon.url, tok, "POST", "/api/wiki/compile", { spaceId: sp.id });
    assert.equal(wikiSub.data.budgetStatus, "completed");
    assert.equal(wikiSub.data.exemptFromMeteredRatioCap, true);

    const marginSub = await apiJson<{ created: boolean }>(daemon.url, tok, "POST", `/api/spaces/${sp.id}/margin-notes/trigger`, {
      noteId: note.id, trigger: "folder_new_material", triggerSummary: "新稿页边距差异",
      triggerText: "新提交版本页边距调整为 12mm，与 18mm 页边距守则冲突。", estimatedCostUsd: 0.12,
    });
    assert.equal(marginSub.status, 201);
    assert.equal(marginSub.data.created, true);

    // Real OutboundLeakFirewall in daemon.backgroundCognitionPort blocks vault secret fail-closed
    const secretCanary = "E2E2_REAL_VAULT_SECRET_99887766";
    assert.equal((await apiJson(daemon.url, tok, "POST", "/api/secrets", {
      name: "e2e2_billing_key", value: secretCanary, kind: "api_key", spaceId: sp.id,
    })).status, 201);
    const fwBlocked = await daemon.backgroundCognitionPort.infer({
      requestId: "req_e2e2_fw_check", taskKind: "wiki_compile", spaceId: sp.id, compartmentId: sp.compartmentId,
      sourceCompartmentIds: [sp.compartmentId], routeMode: "direct_model", budgetPolicy: daemon.backgroundCognitionBudgetStore.getPolicy(),
      provider: faux.provider.id, modelId: faux.models[0]!.id, systemPrompt: "Summarize", inputText: `Secret: ${secretCanary}`,
      taintState: { confidentiality: "space_private", integrity: "trusted", sources: ["memory_store"] },
      maxOutputTokens: 256, timeoutMs: 10_000, requestedAtMs: Date.now(),
    });
    assert.equal(fwBlocked.status, "blocked_security");

    // 5. Foreground /api/runtime/turn immediately aborts in-flight background AbortSignal
    const bgLease = daemon.backgroundCognitionBudgetStore.beginBackgroundTask("wiki_compile", "bg_e2e2_yield", { spaceId: sp.id, compartmentId: sp.compartmentId });
    assert.equal(bgLease.signal.aborted, false);
    assert.equal((await apiJson(daemon.url, tok, "POST", "/api/runtime/turn", { spaceId: sp.id, conversationId: "conv_e2e2_fg", prompt: "立即开始前台编辑任务。" })).status, 200);
    assert.equal(bgLease.signal.aborted, true, "Foreground turn MUST immediately yield active background AbortSignal");
    bgLease.finish();
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

// E2E-3: CLS-RSI shadow gate + Playbook & S2 Policy dual rollback + tiered review endpoint
test("BE-W2 E2E-3: Playbook shadow gate (422 overfit / 201 single runShadowTap), dual rollback, and /api/isolated-runs/review-tier", async () => {
  const dataDir = makeTmp("silan-w2-e2e3-");
  const daemon = await createDaemon({ dataDir, port: 0, watchS2Assets: false });
  const tok = daemon.authToken!;
  try {
    const sp = (await apiJson<{ space: { id: string; compartmentId: string } }>(daemon.url, tok, "POST", "/api/spaces", { name: "流程治理空间" })).data.space;
    const noteBefore = (await apiJson<{ note: { id: string; revision: number } }>(daemon.url, tok, "POST", `/api/spaces/${sp.id}/notes`, {
      title: "不动原稿", markdown: "原稿内容不受影子门禁影响。",
    })).data.note;
    const egressBefore = daemon.kernel.getEgressLog().length;

    const pbV1 = (await apiJson<{ playbook: PlaybookDefinitionV2 }>(daemon.url, tok, "POST", `/api/spaces/${sp.id}/playbooks/v2`, {
      slug: "quote-check", name: "报价复核 v1", description: "先核数再出稿",
      steps: [
        { id: "s0", title: "读入清单", description: "读取", actionKind: "inspect", executorBinding: "s2" },
        { id: "s1", title: "确定性验算", description: "重算", actionKind: "verify", executorBinding: "deterministic" },
        { id: "s2", title: "起草摘要", description: "草稿", actionKind: "draft", executorBinding: "s2" },
      ],
      acceptancePredicates: [
        { id: "p_all", kind: "deterministic_assertion", label: "全部完成", expression: "all_steps_verified", required: true },
        { id: "p_zero", kind: "deterministic_assertion", label: "零差错", expression: "zero_discrepancies", required: true },
      ],
    })).data.playbook;

    const telemIds: string[] = [];
    for (let i = 0; i < 3; i++) {
      const run = (await apiJson<{ run: { telemetryEvents: Array<{ telemetryId: string }> } }>(daemon.url, tok, "POST", `/api/spaces/${sp.id}/playbooks/v2/${pbV1.id}/run`, {
        inputs: {},
        stepSimulations: [
          { stepIndex: 0, durationMs: 30, humanActiveMs: 3000, interventionCount: 2, frictionKind: "human_edit" },
          { stepIndex: 1, durationMs: 5, humanActiveMs: 20, interventionCount: 0 },
          { stepIndex: 2, durationMs: 15, humanActiveMs: 50, interventionCount: 0 },
        ],
      })).data.run;
      telemIds.push(...run.telemetryEvents.map((e) => e.telemetryId));
    }

    // Overfit patch -> 422 blocked, 0 business disk writes, 0 external egress
    const overfitRes = await apiJson<{ shadowGate: { passed: boolean; shadowTapCalls: number } }>(
      daemon.url, tok, "POST", `/api/spaces/${sp.id}/playbooks/v2/${pbV1.id}/propose-evolution`,
      { evidenceTelemetryIds: telemIds.slice(0, 2), candidatePatchOps: [{ op: "tighten_executor_binding", stepIndex: 1, binding: "s2" }], rationale: "Overfit relaxation" },
    );
    assert.equal(overfitRes.status, 422);
    assert.equal(overfitRes.data.shadowGate.passed, false);
    assert.equal(overfitRes.data.shadowGate.shadowTapCalls, 1);
    assert.equal(daemon.noteStore.getNote(noteBefore.id, { spaceId: sp.id })!.revision, noteBefore.revision);
    assert.equal(daemon.kernel.getEgressLog().length, egressBefore);

    // Legitimate patch -> 201 + single anchored runShadowTap audit -> approve v2 -> rollback to v1
    const legitProp = await apiJson<{ proposal: { id: string }; shadowGate: { passed: boolean; shadowTapCalls: number; shadowRecordId: string; pairedMetrics: { overall: { breaks: number } } } }>(
      daemon.url, tok, "POST", `/api/spaces/${sp.id}/playbooks/v2/${pbV1.id}/propose-evolution`, {},
    );
    assert.equal(legitProp.status, 201);
    assert.equal(legitProp.data.shadowGate.passed, true);
    assert.equal(legitProp.data.shadowGate.shadowTapCalls, 1);
    assert.equal(legitProp.data.shadowGate.pairedMetrics.overall.breaks, 0);
    assert.ok(daemon.kernel.readPlaintext(legitProp.data.shadowGate.shadowRecordId, sp.compartmentId).includes("playbook_v2_shadow_gate_audit"));

    const approved = await apiJson<{ publishedPlaybook: PlaybookDefinitionV2 }>(
      daemon.url, tok, "POST", `/api/spaces/${sp.id}/playbooks/v2/${pbV1.id}/proposals/${legitProp.data.proposal.id}/resolve`, { decision: "approve" },
    );
    assert.equal(approved.status, 200);
    assert.equal(approved.data.publishedPlaybook.version, 2);

    const pbRollback = await apiJson<{ previousVersion: number; activeVersion: number; playbook: PlaybookDefinitionV2 }>(
      daemon.url, tok, "POST", `/api/spaces/${sp.id}/playbooks/v2/quote-check/rollback`, {},
    );
    assert.equal(pbRollback.status, 200);
    assert.equal(pbRollback.data.previousVersion, 2);
    assert.equal(pbRollback.data.activeVersion, 1);
    assert.equal(pbRollback.data.playbook.id, pbV1.id);

    // S2 policy snapshots & rollback HTTP routes
    assert.equal((await apiJson(daemon.url, tok, "PUT", "/api/settings/s2-policy", S2SoftHarnessPolicySchema.parse({ schemaVersion: 1, loop: { maxToolSteps: 13 } }))).status, 200);
    assert.equal((await apiJson(daemon.url, tok, "PUT", "/api/settings/s2-policy", S2SoftHarnessPolicySchema.parse({ schemaVersion: 1, loop: { maxToolSteps: 21 } }))).status, 200);
    const snapsRes = await apiJson<{ snapshots: Array<{ snapshotId: string }> }>(daemon.url, tok, "GET", "/api/s2/policy/snapshots");
    assert.equal(snapsRes.status, 200);
    assert.ok(snapsRes.data.snapshots.length >= 2);
    const polRb = await apiJson<{ ok: boolean; policy: { loop: { maxToolSteps: number } }; rolledBackToSnapshotId: string }>(daemon.url, tok, "POST", "/api/s2/policy/rollback", {});
    assert.equal(polRb.status, 200);
    assert.equal(polRb.data.ok, true);
    assert.equal(polRb.data.policy.loop.maxToolSteps, 13);
    assert.ok(polRb.data.rolledBackToSnapshotId);

    // Cost-of-error tiered clean-room review endpoint
    const t0 = await apiJson<{ tierLevel: number; tier: string; shouldTriggerSealedCleanRoom: boolean }>(daemon.url, tok, "POST", "/api/isolated-runs/review-tier", { deliverableKind: "qa_reply", effectClass: "pure_read" });
    const t1 = await apiJson<{ tierLevel: number; tier: string; shouldTriggerSealedCleanRoom: boolean }>(daemon.url, tok, "POST", "/api/isolated-runs/review-tier", { deliverableKind: "structured_rewrite", targetCount: 2 });
    const t2 = await apiJson<{ tierLevel: number; tier: string; shouldTriggerSealedCleanRoom: boolean }>(daemon.url, tok, "POST", "/api/isolated-runs/review-tier", { deliverableKind: "formal_quote_finalization", involvesFinancialOrQuoteCommitment: true });
    assert.equal(t0.data.tier, "deterministic_only");
    assert.equal(t0.data.shouldTriggerSealedCleanRoom, false);
    assert.equal(t1.data.tier, "optional_spot_check");
    assert.equal(t1.data.shouldTriggerSealedCleanRoom, false);
    assert.equal(t2.data.tier, "require_sealed_cleanroom");
    assert.equal(t2.data.shouldTriggerSealedCleanRoom, true);
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

// E2E-4: Full-chain 0-byte Forget via DELETE /api/spaces/:id across all BE-W2 artifacts
test("BE-W2 E2E-4: DELETE /api/spaces/:id leaves 0 bytes across vectors, Wiki blocks, preference samples, Playbook pointers + runShadowTap audits, & budget records", async () => {
  const dataDir = makeTmp("silan-w2-e2e4-shred-");
  const daemon = await createDaemon({ dataDir, port: 0, watchS2Assets: false });
  const tok = daemon.authToken!;

  const CANARY_MEM = "SHRED_CANARY_MEM_VEC_719283";
  const CANARY_WIKI = "SHRED_CANARY_WIKI_TOPIC_829374";
  const CANARY_PREF = "SHRED_CANARY_PREF_SAMPLE_938475";
  const CANARY_PB = "SHRED_CANARY_PLAYBOOK_SHADOW_647382";
  const CANARY_BUDGET_REQ = "bg_req_shred_canary_556677";

  try {
    const sp = (await apiJson<{ space: { id: string; compartmentId: string } }>(daemon.url, tok, "POST", "/api/spaces", { name: "待彻底遗忘空间" })).data.space;
    const { id: spaceId, compartmentId } = sp;

    // 1. Memories + Int8 vector embeddings
    const m1 = (await apiJson<{ entry: { id: string } }>(daemon.url, tok, "POST", "/api/memory", {
      spaceId, scope: "space", layer: "L2", title: `物料规格 ${CANARY_WIKI}`, content: `${CANARY_MEM} 与 ${CANARY_WIKI} 工艺参数一。`,
      evidenceQuote: CANARY_MEM, provenance: "stated", confidence: 0.9, tags: ["工艺参数"],
    })).data.entry;
    const m2 = (await apiJson<{ entry: { id: string } }>(daemon.url, tok, "POST", "/api/memory", {
      spaceId, scope: "space", layer: "L2", title: `物料规格二 ${CANARY_WIKI}`, content: `${CANARY_MEM} 与 ${CANARY_WIKI} 工艺参数二。`,
      evidenceQuote: CANARY_WIKI, provenance: "stated", confidence: 0.9, tags: ["工艺参数"],
    })).data.entry;
    for (const id of [m1.id, m2.id]) {
      daemon.memoryStore.upsertVector({
        entityKind: "memory", entityId: id, compartmentId, spaceId, scope: "space",
        modelId: "text-embedding-3-small", vector: [0.8, 0.4, 0.2, 0.1], contentText: `${CANARY_MEM} ${id}`,
      });
    }

    // 2. Wiki compiled block + custom budget spend ledger + active background lease
    assert.equal((await apiJson(daemon.url, tok, "PUT", "/api/memory/background-budget", {
      action: "confirm_enable", runSchedule: "idle_auto", routeMode: "deterministic_only", billingSource: "subscription_harness",
      dailyReminderLimitUsd: null, exemptMeteredRatioCapForSubscriptionOrLocal: true,
    })).status, 200);
    const wikiRes = await apiJson<{ batch: { createdNoteIds: string[] } }>(daemon.url, tok, "POST", "/api/wiki/compile", { spaceId });
    assert.equal(wikiRes.status, 200);
    assert.ok(wikiRes.data.batch.createdNoteIds.length >= 1);
    daemon.backgroundCognitionBudgetStore.recordSpend({
      taskKind: "wiki_compile", billingSource: "subscription_harness", costUsd: 0.02,
      requestId: CANARY_BUDGET_REQ, spaceId, compartmentId,
    });
    const bgLease = daemon.backgroundCognitionBudgetStore.beginBackgroundTask("wiki_compile", "bg_e2e4_shred", { spaceId, compartmentId });

    // 3. Preference sample set + chosen trial + promoted preference
    const prefSet = (await apiJson<{ sampleSet: { id: string; dimension: string; samples: Array<{ id: string; level: string }> } }>(
      daemon.url, tok, "POST", `/api/spaces/${spaceId}/preference-samples`, { dimension: "tone", promptContext: CANARY_PREF },
    )).data.sampleSet;
    assert.equal((await apiJson(daemon.url, tok, "POST", `/api/spaces/${spaceId}/preference-samples/choose`, {
      sampleSetId: prefSet.id, chosenSampleId: prefSet.samples[0]!.id, userRemark: CANARY_PREF,
    })).status, 201);
    assert.equal((await apiJson(daemon.url, tok, "POST", `/api/spaces/${spaceId}/preferences/samples/promote`, {
      dimension: prefSet.dimension, level: prefSet.samples[0]!.level, explicitPermanentConfirm: true, userRemark: CANARY_PREF,
    })).status, 200);

    // 4. Playbook V2 + runShadowTap audit record + active version pointer
    const pb = (await apiJson<{ playbook: PlaybookDefinitionV2 }>(daemon.url, tok, "POST", `/api/spaces/${spaceId}/playbooks/v2`, {
      slug: "shred-pb", name: `流程 ${CANARY_PB}`, description: CANARY_PB,
      steps: [
        { id: "s0", title: "读入", description: CANARY_PB, actionKind: "inspect", executorBinding: "s2" },
        { id: "s1", title: "验算", description: "验算", actionKind: "verify", executorBinding: "deterministic" },
      ],
      acceptancePredicates: [{ id: "p_all", kind: "deterministic_assertion", label: "完成", expression: "all_steps_verified", required: true }],
    })).data.playbook;
    for (let i = 0; i < 3; i++) {
      await apiJson(daemon.url, tok, "POST", `/api/spaces/${spaceId}/playbooks/v2/${pb.id}/run`, {
        inputs: {},
        stepSimulations: [
          { stepIndex: 0, durationMs: 25, humanActiveMs: 3200, interventionCount: 2, frictionKind: "human_edit" },
          { stepIndex: 1, durationMs: 5, humanActiveMs: 10, interventionCount: 0 },
        ],
      });
    }
    const prop = await apiJson<{ proposal: { id: string }; shadowGate: { shadowRecordId: string } }>(
      daemon.url, tok, "POST", `/api/spaces/${spaceId}/playbooks/v2/${pb.id}/propose-evolution`, {},
    );
    assert.equal(prop.status, 201);
    const shadowRecordId = prop.data.shadowGate.shadowRecordId;
    assert.equal((await apiJson(daemon.url, tok, "POST", `/api/spaces/${spaceId}/playbooks/v2/${pb.id}/proposals/${prop.data.proposal.id}/resolve`, { decision: "approve" })).status, 200);

    // Execute full Space Forget via DELETE /api/spaces/:id
    assert.equal((await apiJson(daemon.url, tok, "DELETE", `/api/spaces/${spaceId}`)).status, 200);
    assert.equal(bgLease.signal.aborted, true, "Shred must abort active background task for forgotten space");
    bgLease.finish();

    assert.equal(daemon.kernel.getHoldShredState(shadowRecordId), "Shredded");
    const cogDb = daemon.memoryStore.getDatabase();
    for (const [table, col] of [
      ["memory_embeddings", "compartment_id"],
      ["wiki_compile_batches", "compartment_id"],
      ["preference_sample_sets", "compartment_id"],
      ["playbook_active_versions", "compartment_id"],
      ["playbook_proposal_shadow_gates", "compartment_id"],
    ] as const) {
      const row = cogDb.prepare(`SELECT COUNT(*) AS c FROM ${table} WHERE ${col} = ?`).get(compartmentId) as { c: number };
      assert.equal(Number(row.c), 0, `${table} must have 0 rows for shredded compartment`);
    }
    const bgLeft = daemon.store.getDatabase().prepare(
      `SELECT COUNT(*) AS c FROM background_cognition_spend_ledger WHERE compartment_id = ? OR space_id = ? OR request_id = ?`,
    ).get(compartmentId, spaceId, CANARY_BUDGET_REQ) as { c: number };
    assert.equal(Number(bgLeft.c), 0, "background_cognition_spend_ledger must scrub all forgotten identifiers");
  } finally {
    await daemon.close();
  }

  try {
    const canaries = [CANARY_MEM, CANARY_WIKI, CANARY_PREF, CANARY_PB, CANARY_BUDGET_REQ, "playbook_v2_shadow_gate_audit"];
    for (const base of ["kernel.sqlite", "cognition.sqlite", "daemon.sqlite", "ime.sqlite", "clipper.sqlite"]) {
      for (const suffix of ["", "-wal", "-shm"]) {
        const fp = path.join(dataDir, `${base}${suffix}`);
        if (!fs.existsSync(fp)) continue;
        const buf = fs.readFileSync(fp);
        for (const marker of canaries) {
          assert.equal(buf.includes(Buffer.from(marker, "utf8")), false, `0-byte shred violation: found '${marker}' in ${base}${suffix}`);
        }
      }
    }
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
