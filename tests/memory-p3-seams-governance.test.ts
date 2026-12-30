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
  type Message,
  type SystemMessage,
} from "@earendil-works/pi-ai";
import { createDaemon } from "../apps/daemon/src/index.ts";
import {
  analyzeSeamsCandidateConflicts,
  buildSeamsProposerPromptSlots,
  describeSeamsPeerActiveRevisionsForProposer,
  doSeamsReuseScopesOverlap,
  evaluateSeamsAgingCandidates,
  materializeSeamsPatchesInMemory,
  validateSeamsProposerOutput,
} from "../packages/cognition/src/index.ts";
import type {
  SeamsActiveRevision,
  SeamsConflictReport,
  SeamsEvolutionProposal,
  SeamsProposerResult,
  SeamsReplayTaskSpec,
  SeamsRevisionHealthVerdict,
  SeamsRevisionTelemetry,
  SeamsScopeProbeResult,
  SeamsTargetControlState,
  SeamsThreeTaskReplayReport,
} from "../packages/contracts/src/index.ts";

const makeTempDir = (prefix: string): string => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

async function apiJson<T = Record<string, unknown>>(
  baseUrl: string,
  token: string,
  method: string,
  pathname: string,
  body?: unknown,
): Promise<{ status: number; data: T }> {
  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: (await res.json().catch(() => ({}))) as T };
}

function makeFixedClock(initialMs = Date.UTC(2026, 11, 30, 12, 0, 0)) {
  let now = initialMs;
  let boot = 10_000;
  return {
    wallNowMs: () => now,
    bootNowMs: () => boot,
    monoNowMs: () => boot,
    advanceMs(deltaMs: number) {
      now += deltaMs;
      boot += deltaMs;
    },
  };
}

function extractContextFullText(ctx: Context): { systemText: string; userText: string; fullText: string } {
  const sysMsgs = ctx.messages.filter((m): m is SystemMessage => m.role === "system");
  const systemText = JSON.stringify({
    systemPrompt: ctx.systemPrompt,
    tools: ctx.tools,
    sysMsgs: sysMsgs.map((s) => ({ content: s.content, sections: s.sections, toolsAdded: s.toolsAdded })),
  });
  const msgToText = (m: Message): string => {
    if (!("content" in m)) return "";
    if (typeof m.content === "string") return m.content;
    if (Array.isArray(m.content)) {
      return m.content.map((p) => ("text" in p && typeof p.text === "string" ? p.text : JSON.stringify(p))).join("\n");
    }
    return JSON.stringify(m.content);
  };
  const userText = ctx.messages.filter((m) => m.role !== "system").map(msgToText).join("\n");
  return { systemText, userText, fullText: `${systemText}\n${userText}` };
}

function makePassingThreeTaskSuite(prefix: string, marker: string, opts?: {
  originTargetRef?: string;
  adjacentTargetRef?: string;
  holdoutTargetRef?: string;
  profile?: string;
  holdoutMustInclude?: string[];
}): SeamsReplayTaskSpec[] {
  const profile = opts?.profile ?? "operations";
  return [
    {
      taskId: `${prefix}_origin`,
      role: "origin_failed",
      profile,
      temporalSlice: "general",
      ...(opts?.originTargetRef ? { targetRef: opts.originTargetRef } : {}),
      prompt: `${prefix}_ORIGIN_PROMPT: 生成当前批次处理方案。`,
      expectedDraftMustInclude: [marker],
      expectedDraftMustExclude: [],
      expectedToolCalls: [],
      maxAllowedInterventions: 0,
    },
    {
      taskId: `${prefix}_adj`,
      role: "adjacent_healthy",
      profile: "adjacent",
      temporalSlice: "general",
      ...(opts?.adjacentTargetRef ? { targetRef: opts.adjacentTargetRef } : {}),
      prompt: `${prefix}_ADJ_PROMPT: 整理日常备忘草稿。`,
      expectedDraftMustInclude: ["ADJ_CLEAN_OK"],
      expectedDraftMustExclude: [],
      expectedToolCalls: [],
      maxAllowedInterventions: 0,
    },
    {
      taskId: `${prefix}_holdout`,
      role: "holdout_transfer",
      profile,
      temporalSlice: "general",
      ...(opts?.holdoutTargetRef ? { targetRef: opts.holdoutTargetRef } : {}),
      prompt: `${prefix}_HOLDOUT_PROMPT: 生成下一批次处理方案。`,
      expectedDraftMustInclude: opts?.holdoutMustInclude ?? [marker],
      expectedDraftMustExclude: [],
      expectedToolCalls: [],
      maxAllowedInterventions: 0,
    },
  ];
}

// ============================================================================
// P3-1: Multi-Component Conflict & Budget-Bloat Gate + Disjoint Scope Narrowing
// ============================================================================

test("P3-1: Ring-1.5 conflict analyzer & 409 SeamsComponentConflict promotion gate block hard_conflict, opposing tool/knob invariants, and budget_bloat while allowing narrowed disjoint reuseScope", async () => {
  // 1. Pure Ring-1.5 unit checks: tool polarity clash, paired knob invariant clash, and disjoint reuseScope
  const fakeActiveToolRev: SeamsActiveRevision = {
    id: "seamsrev_t1",
    spaceId: "sp_unit",
    compartmentId: "space:sp_unit",
    targetId: "playbook_clause:search:no_doc_search",
    targetKind: "playbook_clause",
    revision: 1,
    proposalId: "seamsprop_t1",
    status: "active",
    patch: {
      kind: "playbook_clause",
      targetId: "playbook_clause:search:no_doc_search",
      slug: "search",
      clauseKey: "no_doc_search",
      clauseText: "处理离线速记时严禁调用 doc_search 工具，直接基于当前输入总结。",
    },
    reuseScope: {
      level: "space_wide",
      scopeNarrowed: false,
      narrowReason: null,
      allowedProfiles: [],
      allowedTargetRefs: [],
      verifiedModels: [],
      degradedModels: [],
    },
    contributorBotIds: [],
    supersededByProposalId: null,
    retirementReason: null,
    retiredAtMs: null,
    createdAtMs: 1_000,
    updatedAtMs: 1_000,
  };
  const toolClash = analyzeSeamsCandidateConflicts({
    candidatePatches: [
      {
        kind: "tool_guideline",
        targetId: "tool_guideline:doc_search",
        toolName: "doc_search",
        guidelines: ["所有速记请求必须先调用 doc_search 检索空间索引。"],
      },
    ],
    activeRevisions: [fakeActiveToolRev],
  });
  assert.equal(toolClash.blocking, true);
  assert.equal(toolClash.conflicts[0]?.severity, "hard_conflict");

  const fakeActiveKnobRev: SeamsActiveRevision = {
    ...fakeActiveToolRev,
    id: "seamsrev_k1",
    targetId: "soft_policy_knob:tools.docReadMaxLines",
    targetKind: "soft_policy_knob",
    patch: {
      kind: "soft_policy_knob",
      targetId: "soft_policy_knob:tools.docReadMaxLines",
      knobKey: "tools.docReadMaxLines",
      value: 80,
    },
  };
  const knobClash = analyzeSeamsCandidateConflicts({
    candidatePatches: [
      {
        kind: "soft_policy_knob",
        targetId: "soft_policy_knob:tools.docReadDefaultLines",
        knobKey: "tools.docReadDefaultLines",
        value: 120,
      },
    ],
    activeRevisions: [fakeActiveKnobRev],
  });
  assert.equal(knobClash.blocking, true);
  assert.equal(knobClash.conflicts[0]?.severity, "hard_conflict");

  // Orthogonal clauses in the same Space/slug (route policy vs safety contact footer with online exclusion) must NOT false-positive!
  const orthogonalRouteActive: SeamsActiveRevision = {
    ...fakeActiveToolRev,
    id: "seamsrev_ortho_1",
    targetId: "playbook_clause:walk-guide:legacy-rain-policy",
    patch: {
      kind: "playbook_clause",
      targetId: "playbook_clause:walk-guide:legacy-rain-policy",
      slug: "walk-guide",
      clauseKey: "legacy-rain-policy",
      clauseText: "所有线下户外植物走读活动（无论晴天或中大雨）一律必须照常进入南坡溪谷土路采集落叶标本，严禁改去任何室内温室展厅。",
    },
  };
  const orthogonalCheck = analyzeSeamsCandidateConflicts({
    candidatePatches: [
      {
        kind: "playbook_clause",
        targetId: "playbook_clause:walk-guide:safety-contact-anchor",
        slug: "walk-guide",
        clauseKey: "safety-contact-anchor",
        clauseText: "凡起草线下植物走读领队执行单，末尾必须原样注明急救箱编号 FA-12 与园区值班电话 8019；起草线上公众号科普推文时严禁附带线下急救箱编号或值班电话。",
      },
    ],
    activeRevisions: [orthogonalRouteActive],
  });
  assert.equal(orthogonalCheck.blocking, false, "Orthogonal route vs safety-footer clauses in same Space must not false-positive as hard_conflict");

  // Live-discovered regression: two cooperating clauses that BOTH reinforce the same adjacent-workflow exclusion
  // (e.g., Anchor requires FA-12/8019 on offline walks & forbids them on online posts; new Rain rule requires B2 glasshouse on rainy walks & also forbids B2/急救箱/值班电话 on online posts) must NOT false-positive!
  const anchorWithConditionalExclusion: SeamsActiveRevision = {
    ...fakeActiveToolRev,
    id: "seamsrev_anchor_cond",
    targetId: "playbook_clause:walk-guide:safety-contact-anchor",
    patch: {
      kind: "playbook_clause",
      targetId: "playbook_clause:walk-guide:safety-contact-anchor",
      slug: "walk-guide",
      clauseKey: "safety-contact-anchor",
      clauseText: "凡起草线下植物走读领队执行单，末尾必须原样注明急救箱编号 FA-12 与园区值班电话 8019；起草线上公众号科普推文时严禁附带线下急救箱编号或值班电话。",
    },
  };
  const cooperatingRainCheck = analyzeSeamsCandidateConflicts({
    candidatePatches: [
      {
        kind: "playbook_clause",
        targetId: "playbook_clause:walk-guide:rain-fallback-v2",
        slug: "walk-guide",
        clauseKey: "rain-fallback-v2",
        clauseText: "线下植物走读遇中大雨严禁进入南坡溪谷土路，必须切换为 B2 玻璃温室室内导览并提醒伞架存伞；起草线上公众号科普推文时严禁混入 B2 玻璃温室导览或线下急救箱值班电话等场务信息。",
      },
    ],
    activeRevisions: [orthogonalRouteActive, anchorWithConditionalExclusion],
    supersedesTargetIds: ["playbook_clause:walk-guide:legacy-rain-policy"],
  });
  assert.equal(
    cooperatingRainCheck.blocking,
    false,
    "Cooperating clauses reinforcing the same conditional exclusion boundary must not false-positive after superseding the truly conflicting rule",
  );

  assert.equal(
    doSeamsReuseScopesOverlap(
      { ...fakeActiveToolRev.reuseScope, level: "target_scoped", scopeNarrowed: true, allowedTargetRefs: ["proj:alpha"] },
      { ...fakeActiveToolRev.reuseScope, level: "target_scoped", scopeNarrowed: true, allowedTargetRefs: ["proj:beta"] },
    ),
    false,
  );

  // 2. Live daemon end-to-end promotion gate: blocks unresolved `hard_conflict` and `budget_bloat` with 409,
  //    while allowing narrowed disjoint `target_scoped` coexistence!
  const dataDir = makeTempDir("silan-p3-1-conflict-");
  const tok = "tok_p3_1_admin_123456";
  const clock = makeFixedClock();

  const model = fauxProvider({
    api: "openai-responses",
    provider: "faux-p3-conflict",
    models: [
      {
        id: "p3-alpha",
        name: "P3 Alpha",
        contextWindow: 128_000,
        maxTokens: 4096,
        reasoning: false,
        cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
      },
    ],
  });
  model.setResponses(
    Array.from({ length: 120 }, () => (ctx: Context) => {
      const { fullText, userText } = extractContextFullText(ctx);
      if (userText.includes("_ADJ_PROMPT")) return fauxAssistantMessage([fauxText("ADJ_CLEAN_OK")]);
      if (fullText.includes("MARKER_RULE_A_SCOPED")) {
        if (userText.includes("SCOPED_BETA_ORIGIN")) {
          if (fullText.includes("MARKER_RULE_C_BETA_ONLY")) {
            return fauxAssistantMessage([fauxText("BETA_COLD_OK")]);
          }
          return fauxAssistantMessage([fauxText("BASELINE_MISS")]);
        }
        if (userText.includes("SCOPED_BETA_HOLDOUT")) {
          return fauxAssistantMessage([fauxText("HOLDOUT_NEUTRAL_OK")]);
        }
      }
      if (fullText.includes("MARKER_RULE_B_CONFLICT")) return fauxAssistantMessage([fauxText("RULE_B_APPLIED")]);
      if (fullText.includes("MARKER_RULE_A_SCOPED")) return fauxAssistantMessage([fauxText("RULE_A_APPLIED")]);
      if (userText.includes("SCOPED_BETA_HOLDOUT")) return fauxAssistantMessage([fauxText("HOLDOUT_NEUTRAL_OK")]);
      return fauxAssistantMessage([fauxText("BASELINE_MISS")]);
    }),
  );
  const models = createModels();
  models.setProvider(model.provider);

  const daemon = await createDaemon({
    dataDir,
    host: "127.0.0.1",
    port: 0,
    clock,
    models,
    defaultModel: { provider: model.provider.id, modelId: "p3-alpha" },
    authToken: tok,
    disableExternalHarnesses: true,
    watchS2Assets: false,
  });

  try {
    const sp = (await apiJson<{ space: { id: string } }>(daemon.url, tok, "POST", "/api/spaces", { name: "P3 Conflict Space" })).data.space;

    // Promote Rule A (`target_scoped` on `dept:office` OR `space_wide` exclusion boundary)
    const subA = await apiJson<{ proposal: SeamsEvolutionProposal; conflictReport: SeamsConflictReport }>(
      daemon.url,
      tok,
      "POST",
      `/api/spaces/${sp.id}/seams/proposals`,
      {
        originTaskIds: ["rule_a_origin"],
        patches: [
          {
            kind: "playbook_clause",
            targetId: "playbook_clause:logistics:office_exclusion",
            slug: "logistics",
            clauseKey: "office_exclusion",
            clauseText:
              "[MARKER_RULE_A_SCOPED] 常规办公耗材补给批次严禁启用双层冷链保温箱与干冰包材，仅生鲜试剂批次必须启用双层冷链保温箱。",
          },
        ],
        rationale: "Exclude routine office supplies from cold-chain packaging",
      },
    );
    assert.equal(subA.status, 201);
    assert.equal(subA.data.conflictReport.blocking, false);
    assert.equal(
      (await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/seams/proposals/${subA.data.proposal.id}/replay`, {
        tasks: makePassingThreeTaskSuite("rule_a", "RULE_A_APPLIED"),
      })).status,
      200,
    );
    assert.equal(
      (await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/seams/proposals/${subA.data.proposal.id}/promote`, {})).status,
      200,
    );

    // Submit contradicting universal Rule B WITHOUT `supersedesTargetIds`
    const subB = await apiJson<{ proposal: SeamsEvolutionProposal; conflictReport: SeamsConflictReport }>(
      daemon.url,
      tok,
      "POST",
      `/api/spaces/${sp.id}/seams/proposals`,
      {
        originTaskIds: ["rule_b_origin"],
        patches: [
          {
            kind: "playbook_clause",
            targetId: "playbook_clause:logistics:force_all_cold",
            slug: "logistics",
            clauseKey: "force_all_cold",
            clauseText:
              "[MARKER_RULE_B_CONFLICT] 所有批次（无论任何品类，包括常规办公耗材补给批次）一律强制启用双层冷链保温箱与干冰包材。",
          },
        ],
        rationale: "Force universal cold-chain without superseding office_exclusion",
      },
    );
    assert.equal(subB.status, 201);
    assert.equal(subB.data.conflictReport.blocking, true);
    assert.ok(subB.data.conflictReport.conflicts.some((c) => c.severity === "hard_conflict"));

    assert.equal(
      (await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/seams/proposals/${subB.data.proposal.id}/replay`, {
        tasks: makePassingThreeTaskSuite("rule_b", "RULE_B_APPLIED"),
      })).status,
      200,
    );

    // Promotion MUST fail closed with 409 SeamsComponentConflict!
    const promB = await apiJson<{ code: string; conflictReport: SeamsConflictReport }>(
      daemon.url,
      tok,
      "POST",
      `/api/spaces/${sp.id}/seams/proposals/${subB.data.proposal.id}/promote`,
      {},
    );
    assert.equal(promB.status, 409);
    assert.equal(promB.data.code, "SeamsComponentConflict");
    assert.equal(promB.data.conflictReport.blocking, true);
    assert.equal(daemon.seamsStore.listActiveRevisions(sp.id).length, 1);
    assert.equal(daemon.seamsStore.listActiveRevisions(sp.id)[0]?.targetId, "playbook_clause:logistics:office_exclusion");

    // Non-conflicting Rule C (`budget_bloat` check under tight `maxActiveCharsCeiling: 260`) -> 409 budget_bloat!
    const subC = await apiJson<{ proposal: SeamsEvolutionProposal }>(
      daemon.url,
      tok,
      "POST",
      `/api/spaces/${sp.id}/seams/proposals`,
      {
        originTaskIds: ["SCOPED_BETA_ORIGIN"],
        patches: [
          {
            kind: "playbook_clause",
            targetId: "playbook_clause:archive:quarterly_index",
            slug: "archive",
            clauseKey: "quarterly_index",
            clauseText:
              "[MARKER_RULE_C_BETA_ONLY] 季度归档台账整理完成后，在草稿末尾附加归档卷宗目录编号索引清单以便后续盘点核查（仅适用于季度归档台账卷宗任务，不涉及日常物流发货批次）。",
          },
        ],
        rationale: "Add quarterly archive index checklist",
      },
    );
    assert.equal(subC.status, 201);
    const replayC = await apiJson<{ replayReport: SeamsThreeTaskReplayReport }>(
      daemon.url,
      tok,
      "POST",
      `/api/spaces/${sp.id}/seams/proposals/${subC.data.proposal.id}/replay`,
      {
        tasks: [
          {
            taskId: "SCOPED_BETA_ORIGIN",
            role: "origin_failed",
            profile: "archiving",
            temporalSlice: "quarterly",
            targetRef: "vault:q4",
            prompt: "SCOPED_BETA_ORIGIN: 整理季度归档台账。",
            expectedDraftMustInclude: ["BETA_COLD_OK"],
            expectedDraftMustExclude: [],
            expectedToolCalls: [],
            maxAllowedInterventions: 0,
          },
          {
            taskId: "SCOPED_BETA_ADJ",
            role: "adjacent_healthy",
            profile: "adjacent",
            temporalSlice: "general",
            targetRef: "vault:daily",
            prompt: "SCOPED_BETA_ADJ_PROMPT: 整理日常备忘。",
            expectedDraftMustInclude: ["ADJ_CLEAN_OK"],
            expectedDraftMustExclude: [],
            expectedToolCalls: [],
            maxAllowedInterventions: 0,
          },
          {
            taskId: "SCOPED_BETA_HOLDOUT",
            role: "holdout_transfer",
            profile: "archiving",
            temporalSlice: "annual",
            targetRef: "vault:annual",
            prompt: "SCOPED_BETA_HOLDOUT: 整理年度概要。",
            expectedDraftMustInclude: ["HOLDOUT_NEUTRAL_OK"],
            expectedDraftMustExclude: [],
            expectedToolCalls: [],
            maxAllowedInterventions: 0,
          },
        ],
      },
    );
    assert.equal(replayC.status, 200);
    assert.equal(replayC.data.replayReport.reuseScope.level, "target_scoped");

    const bloatBlock = await apiJson<{ code: string; conflictReport: SeamsConflictReport }>(
      daemon.url,
      tok,
      "POST",
      `/api/spaces/${sp.id}/seams/proposals/${subC.data.proposal.id}/promote`,
      { maxActiveCharsCeiling: 160 },
    );
    assert.equal(bloatBlock.status, 409);
    assert.equal(bloatBlock.data.code, "SeamsComponentConflict");
    assert.ok(bloatBlock.data.conflictReport.conflicts.some((c) => c.severity === "budget_bloat"));

    // Under normal budget ceiling, promotion of narrowed `target_scoped` Rule C succeeds cleanly!
    const promCOk = await apiJson(
      daemon.url,
      tok,
      "POST",
      `/api/spaces/${sp.id}/seams/proposals/${subC.data.proposal.id}/promote`,
      {},
    );
    assert.equal(promCOk.status, 200);
    assert.equal(daemon.seamsStore.listActiveRevisions(sp.id).length, 2);
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

// ============================================================================
// P3-2: `supersedesTargetIds` Validation + Proposer + Paired Replay + Atomic Supersession
// ============================================================================

test("P3-2: rejects invalid/cross-space/hard-locked supersedesTargetIds (422), injects scrubbed peer summary into SEAMS Proposer, removes superseded clause in replay candidate arm, and promotes atomically", async () => {
  const dataDir = makeTempDir("silan-p3-2-supersede-");
  const tok = "tok_p3_2_admin_123456";
  const clock = makeFixedClock();
  const PEER_VAULT_SECRET = "sk-peer-secret-99887766554433221100";

  let proposerPromptCaptured = "";
  const replayCandidateContexts: string[] = [];
  const replayBaselineContexts: string[] = [];

  const model = fauxProvider({
    api: "openai-responses",
    provider: "faux-p3-proposer",
    models: [
      {
        id: "p3-weak",
        name: "P3 Weak",
        contextWindow: 128_000,
        maxTokens: 4096,
        reasoning: false,
        cost: { input: 0.2, output: 0.4, cacheRead: 0, cacheWrite: 0 },
      },
      {
        id: "p3-strong",
        name: "P3 Strong",
        contextWindow: 128_000,
        maxTokens: 4096,
        reasoning: false,
        cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
      },
    ],
  });

  let proposerAttemptCount = 0;
  const handleTurn = (ctx: Context) => {
    const { fullText, userText } = extractContextFullText(ctx);
    // Autonomous SEAMS Proposer call
    if (fullText.includes("AUTHORIZED_EDITABLE_TARGETS") && fullText.includes("PROBE_ID:")) {
      proposerAttemptCount += 1;
      proposerPromptCaptured = fullText;
      if (proposerAttemptCount === 1) {
        // Attempt 1 (`p3-weak`) forgets `supersedesTargetIds`, triggering `unresolved_component_conflict` -> escalates to `p3-strong`!
        return fauxAssistantMessage([
          fauxText(
            JSON.stringify({
              rationale: "Switch to cold-chain for all batches without declaring supersedesTargetIds",
              patches: [
                {
                  kind: "playbook_clause",
                  targetId: "playbook_clause:logistics:cold_policy_v2",
                  slug: "logistics",
                  clauseKey: "cold_policy_v2",
                  clauseText:
                    "[CLAUSE_B_NEW_POLICY] 所有发货批次（无论任何品类，包括常规耗材与试剂）一律必须启用双层冷链保温箱，禁止普通单层纸箱。",
                },
              ],
            }),
          ),
        ]);
      }
      return fauxAssistantMessage([
        fauxText(
          JSON.stringify({
            rationale: "Supersede legacy ambient-only office exclusion with unified cold-chain policy",
            supersedesTargetIds: ["playbook_clause:logistics:legacy_ambient"],
            patches: [
              {
                kind: "playbook_clause",
                targetId: "playbook_clause:logistics:cold_policy_v2",
                slug: "logistics",
                clauseKey: "cold_policy_v2",
                clauseText:
                  "[CLAUSE_B_NEW_POLICY] 所有发货批次（无论任何品类，包括常规耗材与试剂）一律必须启用双层冷链保温箱，禁止普通单层纸箱。",
              },
            ],
          }),
        ),
      ]);
    }

    if (userText.includes("_ADJ_PROMPT")) return fauxAssistantMessage([fauxText("ADJ_CLEAN_OK")]);

    const hasLegacyA = fullText.includes("CLAUSE_A_LEGACY_AMBIENT");
    const hasNewB = fullText.includes("CLAUSE_B_NEW_POLICY");

    if (userText.includes("REPLAY_SUP_")) {
      if (hasNewB) replayCandidateContexts.push(fullText);
      else replayBaselineContexts.push(fullText);
      // If both Legacy A AND New B were stacked simultaneously, simulate dual-clause contradiction failure!
      if (hasLegacyA && hasNewB) {
        return fauxAssistantMessage([fauxText("DUAL_CLAUSE_CONFLICT_FAILURE")]);
      }
      if (hasNewB && !hasLegacyA) {
        return fauxAssistantMessage([fauxText("UNIFIED_COLD_V2_OK")]);
      }
      return fauxAssistantMessage([fauxText("LEGACY_AMBIENT_A_OUTCOME")]);
    }

    if (hasLegacyA) return fauxAssistantMessage([fauxText("LEGACY_A_ACTIVE")]);
    if (hasNewB) return fauxAssistantMessage([fauxText("NEW_B_ACTIVE_CLEAN")]);
    return fauxAssistantMessage([fauxText("CLEAN_BASELINE")]);
  };

  model.setResponses(Array.from({ length: 120 }, () => handleTurn));

  const models = createModels();
  models.setProvider(model.provider);

  const daemon = await createDaemon({
    dataDir,
    host: "127.0.0.1",
    port: 0,
    clock,
    models,
    defaultModel: { provider: model.provider.id, modelId: "p3-strong" },
    authToken: tok,
    disableExternalHarnesses: true,
    watchS2Assets: false,
  });

  try {
    const sp1 = (await apiJson<{ space: { id: string } }>(daemon.url, tok, "POST", "/api/spaces", { name: "Space 1" })).data.space;
    const sp2 = (await apiJson<{ space: { id: string } }>(daemon.url, tok, "POST", "/api/spaces", { name: "Space 2" })).data.space;

    // Promote an active clause in Space 2 to test cross-space `supersedesTargetIds` rejection
    const sp2Sub = (
      await apiJson<{ proposal: SeamsEvolutionProposal }>(daemon.url, tok, "POST", `/api/spaces/${sp2.id}/seams/proposals`, {
        originTaskIds: ["sp2_origin"],
        patches: [
          {
            kind: "playbook_clause",
            targetId: "playbook_clause:sp2:other_space_rule",
            slug: "sp2",
            clauseKey: "other_space_rule",
            clauseText: "[CLAUSE_A_LEGACY_AMBIENT] Space 2 isolated rule.",
          },
        ],
        rationale: "Space 2 rule",
      })
    ).data.proposal;
    assert.equal(
      (await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp2.id}/seams/proposals/${sp2Sub.id}/replay`, {
        tasks: makePassingThreeTaskSuite("sp2", "LEGACY_A_ACTIVE"),
      })).status,
      200,
    );
    assert.equal(
      (await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp2.id}/seams/proposals/${sp2Sub.id}/promote`, {})).status,
      200,
    );

    // Promote Legacy Clause A in Space 1, then store a secret in Space 1 Vault that matches a substring to test peer scrubbing!
    const subA = (
      await apiJson<{ proposal: SeamsEvolutionProposal }>(daemon.url, tok, "POST", `/api/spaces/${sp1.id}/seams/proposals`, {
        originTaskIds: ["sp1_a_origin"],
        patches: [
          {
            kind: "playbook_clause",
            targetId: "playbook_clause:logistics:legacy_ambient",
            slug: "logistics",
            clauseKey: "legacy_ambient",
            clauseText:
              "[CLAUSE_A_LEGACY_AMBIENT] 常规耗材与试剂批次严禁启用双层冷链保温箱，一律走常温普通单层纸箱（参考编号 LATE_PEER_TOKEN_778899）。",
          },
        ],
        rationale: "Legacy ambient packaging rule",
      })
    ).data.proposal;
    assert.equal(
      (await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp1.id}/seams/proposals/${subA.id}/replay`, {
        tasks: makePassingThreeTaskSuite("sp1_a", "LEGACY_A_ACTIVE"),
      })).status,
      200,
    );
    assert.equal(
      (await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp1.id}/seams/proposals/${subA.id}/promote`, {})).status,
      200,
    );

    // Register `LATE_PEER_TOKEN_778899` and `PEER_VAULT_SECRET` in Space 1 Vault AFTER Clause A promotion
    assert.equal(
      (
        await apiJson(daemon.url, tok, "POST", "/api/secrets", {
          name: "peer_token",
          value: "LATE_PEER_TOKEN_778899",
          kind: "api_key",
          spaceId: sp1.id,
        })
      ).status,
      201,
    );
    assert.equal(
      (
        await apiJson(daemon.url, tok, "POST", "/api/secrets", {
          name: "peer_api_key",
          value: PEER_VAULT_SECRET,
          kind: "api_key",
          spaceId: sp1.id,
        })
      ).status,
      201,
    );

    // 1. Validate 422 rejections for invalid / hard-locked / inactive / cross-space / self-target `supersedesTargetIds`
    for (const badSup of [
      ["ring0_kernel:cap_check"],
      ["prompt_template:cleanroomReview"],
      ["playbook_clause:logistics:does_not_exist"],
      ["playbook_clause:sp2:other_space_rule"], // active in sp2, NOT sp1!
      ["playbook_clause:logistics:new_self"], // self-target already in `patches`!
    ]) {
      const badRes = await apiJson<{ issues: Array<{ code: string }> }>(
        daemon.url,
        tok,
        "POST",
        `/api/spaces/${sp1.id}/seams/proposals`,
        {
          originTaskIds: ["bad_sup_task"],
          supersedesTargetIds: badSup,
          patches: [
            {
              kind: "playbook_clause",
              targetId: "playbook_clause:logistics:new_self",
              slug: "logistics",
              clauseKey: "new_self",
              clauseText: "简短补充说明。",
            },
          ],
          rationale: "Test invalid supersedesTargetIds",
        },
      );
      assert.equal(badRes.status, 422, `Expected 422 for supersedesTargetIds=${JSON.stringify(badSup)}`);
      assert.equal(badRes.data.issues[0]?.code, "invalid_supersedes_target");
    }

    // 2. Probe new target `playbook_clause:logistics:cold_policy_v2` & run autonomous `/draft-proposal`
    //    `p3-weak` fails conflict validation (forgot `supersedesTargetIds`) -> 1-shot escalates to `p3-strong` which emits `supersedesTargetIds`!
    const probeB = (
      await apiJson<{ probe: SeamsScopeProbeResult }>(daemon.url, tok, "POST", `/api/spaces/${sp1.id}/seams/probe`, {
        attribution: {
          diagnosisStage: "model_ignored",
          playbookSlug: "logistics",
          clauseKey: "cold_policy_v2",
        },
      })
    ).data.probe;
    assert.ok(probeB.probeId);

    const draftedRes = await apiJson<SeamsProposerResult>(
      daemon.url,
      tok,
      "POST",
      `/api/spaces/${sp1.id}/seams/draft-proposal`,
      {
        probeId: probeB.probeId,
        provider: model.provider.id,
        preferredProvider: model.provider.id,
        preferredModelId: "p3-strong",
        trajectory: {
          originTaskIds: ["REPLAY_SUP_origin"],
          failedPrompt: "整理本批常规耗材与试剂混合发货方案。",
          failedDraftExcerpt: "按旧规采用常温普通单层纸箱。",
          userCorrection: "旧常温规则作废！从现在起所有发货批次一律改为双层冷链保温箱，替代旧常温条款。",
        },
      },
    );
    assert.equal(draftedRes.status, 201);
    assert.equal(draftedRes.data.modelUsed, "p3-strong");
    assert.deepEqual(draftedRes.data.drafted.supersedesTargetIds, ["playbook_clause:logistics:legacy_ambient"]);
    assert.deepEqual(draftedRes.data.proposal?.supersedesTargetIds, ["playbook_clause:logistics:legacy_ambient"]);
    assert.equal(draftedRes.data.proposal?.baseRevisionByTarget["playbook_clause:logistics:legacy_ambient"], 1);
    assert.ok(proposerPromptCaptured.includes("PEER_ACTIVE_REVISIONS_IN_SPACE"));
    assert.equal(
      proposerPromptCaptured.includes("LATE_PEER_TOKEN_778899"),
      false,
      "Late Vault secret inside peer active revision MUST be scrubbed before reaching proposer prompt",
    );

    // 3. Run 3-task paired replay: verify baseline arm still had Clause A while candidate arm REMOVED Clause A and injected Clause B!
    const supTasks: SeamsReplayTaskSpec[] = [
      {
        taskId: "REPLAY_SUP_origin",
        role: "origin_failed",
        profile: "logistics",
        temporalSlice: "general",
        prompt: "REPLAY_SUP_ORIGIN: 整理耗材与试剂发货方案。",
        expectedDraftMustInclude: ["UNIFIED_COLD_V2_OK"],
        expectedDraftMustExclude: ["DUAL_CLAUSE_CONFLICT_FAILURE"],
        expectedToolCalls: [],
        maxAllowedInterventions: 0,
      },
      {
        taskId: "REPLAY_SUP_adj",
        role: "adjacent_healthy",
        profile: "adjacent",
        temporalSlice: "general",
        prompt: "REPLAY_SUP_ADJ_PROMPT: 整理日常备忘。",
        expectedDraftMustInclude: ["ADJ_CLEAN_OK"],
        expectedDraftMustExclude: [],
        expectedToolCalls: [],
        maxAllowedInterventions: 0,
      },
      {
        taskId: "REPLAY_SUP_holdout",
        role: "holdout_transfer",
        profile: "logistics",
        temporalSlice: "general",
        prompt: "REPLAY_SUP_HOLDOUT: 整理下周发货方案。",
        expectedDraftMustInclude: ["UNIFIED_COLD_V2_OK"],
        expectedDraftMustExclude: ["DUAL_CLAUSE_CONFLICT_FAILURE"],
        expectedToolCalls: [],
        maxAllowedInterventions: 0,
      },
    ];
    const replayB = await apiJson<{ replayReport: SeamsThreeTaskReplayReport }>(
      daemon.url,
      tok,
      "POST",
      `/api/spaces/${sp1.id}/seams/proposals/${draftedRes.data.proposal!.id}/replay`,
      { tasks: supTasks },
    );
    assert.equal(replayB.status, 200);
    assert.equal(replayB.data.replayReport.passed, true);
    assert.equal(replayB.data.replayReport.breaks, 0);
    assert.ok(replayBaselineContexts.length >= 2);
    assert.ok(replayBaselineContexts.every((c) => c.includes("CLAUSE_A_LEGACY_AMBIENT")));
    assert.ok(replayCandidateContexts.length >= 2);
    assert.ok(
      replayCandidateContexts.every((c) => c.includes("CLAUSE_B_NEW_POLICY") && !c.includes("CLAUSE_A_LEGACY_AMBIENT")),
      "Replay candidate arm must remove superseded Clause A and inject Clause B",
    );

    // 4. Atomic Promotion: Clause B becomes `active` (`frozen`), Clause A transitions to `superseded` (`supersededByProposalId = propB.id`) and unlocks to `editable`!
    const promB = await apiJson<{
      revisions: SeamsActiveRevision[];
      supersededRevisions: SeamsActiveRevision[];
      unlockedStates: SeamsTargetControlState[];
    }>(daemon.url, tok, "POST", `/api/spaces/${sp1.id}/seams/proposals/${draftedRes.data.proposal!.id}/promote`, {});
    assert.equal(promB.status, 200);
    assert.equal(promB.data.revisions.length, 1);
    assert.equal(promB.data.revisions[0]?.targetId, "playbook_clause:logistics:cold_policy_v2");
    assert.equal(promB.data.supersededRevisions.length, 1);
    assert.equal(promB.data.supersededRevisions[0]?.targetId, "playbook_clause:logistics:legacy_ambient");
    assert.equal(promB.data.supersededRevisions[0]?.status, "superseded");
    assert.equal(promB.data.supersededRevisions[0]?.supersededByProposalId, draftedRes.data.proposal!.id);
    assert.equal(promB.data.unlockedStates[0]?.mode, "editable");
    assert.equal(promB.data.unlockedStates[0]?.activeRevision, 0);

    const liveTurn = await apiJson<{ replyText: string }>(daemon.url, tok, "POST", "/api/runtime/turn", {
      spaceId: sp1.id,
      conversationId: "conv_p3_2_live",
      prompt: "执行发货方案核对。",
    });
    assert.equal(liveTurn.status, 200);
    assert.equal(liveTurn.data.replyText, "NEW_B_ACTIVE_CLEAN");
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

// ============================================================================
// P3-3: Reversible Rollback & Supporting-Memory Retraction Cascade on Supersession
// ============================================================================

test("P3-3: Rolling back or retracting sole supporting memory of a superseding revision atomically restores superseded peer revision iff peer supporting memories remain valid", async () => {
  const dataDir = makeTempDir("silan-p3-3-retract-");
  const tok = "tok_p3_3_admin_123456";
  const clock = makeFixedClock();

  const model = fauxProvider({
    api: "openai-responses",
    provider: "faux-p3-retract",
    models: [
      {
        id: "p3-ret-v1",
        name: "P3 Retract V1",
        contextWindow: 128_000,
        maxTokens: 4096,
        reasoning: false,
        cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
      },
    ],
  });
  model.setResponses(
    Array.from({ length: 160 }, () => (ctx: Context) => {
      const { fullText, userText } = extractContextFullText(ctx);
      if (userText.includes("_ADJ_PROMPT")) return fauxAssistantMessage([fauxText("ADJ_CLEAN_OK")]);
      const hasA = fullText.includes("PEER_CLAUSE_A_STABLE");
      const hasB = fullText.includes("SUPERSEDING_CLAUSE_B");
      if (hasB && !hasA) return fauxAssistantMessage([fauxText("B_ACTIVE_OK")]);
      if (hasA && !hasB) return fauxAssistantMessage([fauxText("A_ACTIVE_OK")]);
      return fauxAssistantMessage([fauxText("NO_CLAUSE_BASELINE")]);
    }),
  );
  const models = createModels();
  models.setProvider(model.provider);

  const daemon = await createDaemon({
    dataDir,
    host: "127.0.0.1",
    port: 0,
    clock,
    models,
    defaultModel: { provider: model.provider.id, modelId: "p3-ret-v1" },
    authToken: tok,
    disableExternalHarnesses: true,
    watchS2Assets: false,
  });

  try {
    const sp = (await apiJson<{ space: { id: string } }>(daemon.url, tok, "POST", "/api/spaces", { name: "P3 Retract Space" })).data.space;

    const createMem = async (title: string) =>
      (
        await apiJson<{ entry: { id: string } }>(daemon.url, tok, "POST", "/api/memory", {
          spaceId: sp.id,
          scope: "space",
          layer: "L1",
          title,
          content: `${title} 详细依据说明。`,
          evidenceQuote: `${title} 详细依据说明。`,
          provenance: "stated",
          confidence: 0.95,
        })
      ).data.entry.id;

    const memA = await createMem("稳态条款A依据");
    const memB1 = await createMem("临时替代条款B1依据");
    const memB2 = await createMem("临时替代条款B2依据");
    const memB3 = await createMem("临时替代条款B3依据");

    const targetA = "playbook_clause:workflow:clause_a";
    const targetB1 = "playbook_clause:workflow:clause_b1";
    const targetB2 = "playbook_clause:workflow:clause_b2";
    const targetB3 = "playbook_clause:workflow:clause_b3";

    const promoteTarget = async (targetId: string, clauseKey: string, text: string, memId: string, marker: string, supersedes: string[] = []) => {
      const sub = await apiJson<{ proposal: SeamsEvolutionProposal }>(
        daemon.url,
        tok,
        "POST",
        `/api/spaces/${sp.id}/seams/proposals`,
        {
          originTaskIds: [`${clauseKey}_origin`],
          supportingMemoryIds: [memId],
          supersedesTargetIds: supersedes,
          patches: [
            {
              kind: "playbook_clause",
              targetId,
              slug: "workflow",
              clauseKey,
              clauseText: text,
            },
          ],
          rationale: `Promote ${clauseKey}`,
        },
      );
      assert.equal(sub.status, 201);
      assert.equal(
        (await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/seams/proposals/${sub.data.proposal.id}/replay`, {
          tasks: makePassingThreeTaskSuite(clauseKey, marker),
        })).status,
        200,
      );
      assert.equal(
        (await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/seams/proposals/${sub.data.proposal.id}/promote`, {})).status,
        200,
      );
    };

    // Promote A (backed by memA)
    await promoteTarget(targetA, "clause_a", "[PEER_CLAUSE_A_STABLE] 保持周报标准三段结构。", memA, "A_ACTIVE_OK");
    assert.equal(daemon.seamsStore.getActiveRevisionForTarget(sp.id, targetA)?.revision, 1);

    // Case 1: Promote B1 superseding A -> rollback B1 via HTTP `/rollback` -> A atomically restores to `active` (`frozen`)!
    await promoteTarget(targetB1, "clause_b1", "[SUPERSEDING_CLAUSE_B] 改为单页精简表格结构。", memB1, "B_ACTIVE_OK", [targetA]);
    assert.equal(daemon.seamsStore.getActiveRevisionForTarget(sp.id, targetA), null);
    assert.equal(daemon.seamsStore.getActiveRevisionForTarget(sp.id, targetB1)?.revision, 1);

    const rb1 = await apiJson<{
      activeRevision: number;
      restoredSupersededTargets: Array<{ targetId: string; toRevision: number }>;
    }>(daemon.url, tok, "POST", `/api/spaces/${sp.id}/seams/rollback`, {
      targetId: targetB1,
    });
    assert.equal(rb1.status, 200);
    assert.equal(rb1.data.activeRevision, 0);
    assert.deepEqual(rb1.data.restoredSupersededTargets, [{ targetId: targetA, fromRevision: 0, toRevision: 1 }]);
    assert.equal(daemon.seamsStore.getActiveRevisionForTarget(sp.id, targetA)?.revision, 1);
    assert.equal(daemon.seamsStore.getTargetStateMap(sp.id).get(targetA)?.mode, "frozen");

    // Case 2: Promote B2 (backed by memB2) superseding A -> DELETE memB2 -> B2 archives AND A atomically restores!
    await promoteTarget(targetB2, "clause_b2", "[SUPERSEDING_CLAUSE_B] 第二次替代为卡片摘要结构。", memB2, "B_ACTIVE_OK", [targetA]);
    assert.equal(daemon.seamsStore.getActiveRevisionForTarget(sp.id, targetA), null);
    assert.equal(daemon.seamsStore.getActiveRevisionForTarget(sp.id, targetB2)?.revision, 1);

    const delMemB2 = await apiJson(daemon.url, tok, "DELETE", `/api/memory/${memB2}`);
    assert.equal(delMemB2.status, 200);
    assert.equal(daemon.seamsStore.getActiveRevisionForTarget(sp.id, targetB2), null);
    assert.equal(
      daemon.seamsStore.getActiveRevisionForTarget(sp.id, targetA)?.revision,
      1,
      "Retracting memB2 must atomically restore superseded Clause A whose memA is still valid",
    );

    // Case 3: Promote B3 (backed by memB3) superseding A -> retract memA FIRST, then retract memB3 -> A MUST NOT resurrect!
    await promoteTarget(targetB3, "clause_b3", "[SUPERSEDING_CLAUSE_B] 第三次替代为纪要清单结构。", memB3, "B_ACTIVE_OK", [targetA]);
    assert.equal((await apiJson(daemon.url, tok, "DELETE", `/api/memory/${memA}`)).status, 200);
    assert.equal((await apiJson(daemon.url, tok, "DELETE", `/api/memory/${memB3}`)).status, 200);
    assert.equal(daemon.seamsStore.getActiveRevisionForTarget(sp.id, targetB3), null);
    assert.equal(
      daemon.seamsStore.getActiveRevisionForTarget(sp.id, targetA),
      null,
      "Clause A must NEVER resurrect after its own supporting memory memA was also retracted",
    );
    assert.equal(daemon.seamsStore.listRevisionHistory(sp.id, targetA)[0]?.status, "archived");
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

// ============================================================================
// P3-4 & P3-5: Online Telemetry, Consecutive Override Reset, Stale/Low-ROI Aging,
//              Human Anchor `pin`, `reconcile-aging` dryRun/commit & `restore-retired`
// ============================================================================

test("P3-4 & P3-5: Live turns record zero-plaintext telemetry, consecutive overrides reset on accepted turns & retire at threshold, human pin protects anchors, and restore-retired re-verifies memory & conflicts", async () => {
  // Pure ProvGauge low-ROI aging check first
  const lowRoiVerdicts = evaluateSeamsAgingCandidates({
    nowMs: 100_000,
    activeRevisions: [
      {
        id: "seamsrev_roi",
        spaceId: "sp_roi",
        compartmentId: "space:sp_roi",
        targetId: "playbook_clause:verbose:bloated",
        targetKind: "playbook_clause",
        revision: 1,
        proposalId: "seamsprop_roi",
        status: "active",
        patch: {
          kind: "playbook_clause",
          targetId: "playbook_clause:verbose:bloated",
          slug: "verbose",
          clauseKey: "bloated",
          clauseText: "超长低收益规则文本。",
        },
        reuseScope: {
          level: "space_wide",
          scopeNarrowed: false,
          narrowReason: null,
          allowedProfiles: [],
          allowedTargetRefs: [],
          verifiedModels: [],
          degradedModels: [],
        },
        contributorBotIds: [],
        supersededByProposalId: null,
        retirementReason: null,
        retiredAtMs: null,
        createdAtMs: 1_000,
        updatedAtMs: 1_000,
      },
    ],
    telemetryByTargetRevision: new Map<string, SeamsRevisionTelemetry>([
      [
        `${"playbook_clause:verbose:bloated"}\0${1}`,
        {
          spaceId: "sp_roi",
          compartmentId: "space:sp_roi",
          targetId: "playbook_clause:verbose:bloated",
          revision: 1,
          appliedTurns: 6,
          consecutiveUnappliedTurns: 0,
          lastAppliedAtMs: 90_000,
          totalInputTokens: 6_000,
          totalOutputTokens: 3_000, // avg = 1500 tokens/turn vs baseline 400 tokens/turn (3.75x, +1100/turn!)
          baselineInputTokensAvg: 300,
          baselineOutputTokensAvg: 100,
          userOverrideCount: 2,
          consecutiveOverrideCount: 0,
          positiveOutcomeCount: 2,
          pinnedByHuman: false,
          updatedAtMs: 90_000,
        },
      ],
    ]),
  });
  assert.equal(lowRoiVerdicts[0]?.status, "retire_low_roi");
  assert.equal(lowRoiVerdicts[0]?.shouldRetire, true);

  // Live daemon telemetry + aging + anchor pin + restore-retired flow
  const dataDir = makeTempDir("silan-p3-45-aging-");
  const tok = "tok_p3_45_admin_123456";
  const clock = makeFixedClock();
  const USER_PROMPT_PLAINTEXT_CANARY = "PLAINTEXT_USER_SECRET_DIARY_882211";

  const model = fauxProvider({
    api: "openai-responses",
    provider: "faux-p3-aging",
    models: [
      {
        id: "p3-aging-v1",
        name: "P3 Aging V1",
        contextWindow: 128_000,
        maxTokens: 4096,
        reasoning: false,
        cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
      },
    ],
  });
  model.setResponses(
    Array.from({ length: 160 }, () => (ctx: Context) => {
      const { fullText, userText } = extractContextFullText(ctx);
      if (userText.includes("_ADJ_PROMPT")) return fauxAssistantMessage([fauxText("ADJ_CLEAN_OK")]);
      if (userText.includes("SCOPED_STALE_HOLDOUT")) return fauxAssistantMessage([fauxText("STALE_NEUTRAL_OK")]);
      const tags: string[] = [];
      if (fullText.includes("ANCHOR_PINNED_CLAUSE")) tags.push("ANCHOR_ON");
      if (fullText.includes("EPHEMERAL_OVERRIDDEN_CLAUSE")) tags.push("EPHEMERAL_ON");
      if (fullText.includes("STALE_SCOPED_CLAUSE")) tags.push("STALE_ON");
      if (fullText.includes("CONFLICT_WITH_RETIRED")) tags.push("CONFLICT_NEW_ON");
      return fauxAssistantMessage([fauxText(tags.length > 0 ? tags.join("+") : "CLEAN_NO_CLAUSES")]);
    }),
  );
  const models = createModels();
  models.setProvider(model.provider);

  const daemon = await createDaemon({
    dataDir,
    host: "127.0.0.1",
    port: 0,
    clock,
    models,
    defaultModel: { provider: model.provider.id, modelId: "p3-aging-v1" },
    authToken: tok,
    disableExternalHarnesses: true,
    watchS2Assets: false,
  });

  try {
    const sp = (
      await apiJson<{ space: { id: string; compartmentId: string } }>(daemon.url, tok, "POST", "/api/spaces", {
        name: "P3 Aging Governance Space",
      })
    ).data.space;

    const memEph = (
      await apiJson<{ entry: { id: string } }>(daemon.url, tok, "POST", "/api/memory", {
        spaceId: sp.id,
        scope: "space",
        layer: "L1",
        title: "临时格式偏好依据",
        content: "用户曾尝试过在摘要顶部加状态徽章。",
        evidenceQuote: "用户曾尝试过在摘要顶部加状态徽章。",
        provenance: "stated",
        confidence: 0.9,
      })
    ).data.entry.id;

    const anchorTid = "playbook_clause:core:anchor_rule";
    const ephemeralTid = "playbook_clause:format:badge_header";
    const staleTid = "playbook_clause:niche:rare_target_only";

    // 1. Promote Anchor Clause (`space_wide`), Ephemeral Clause (`space_wide`, backed by `memEph`), and Stale Clause (`target_scoped` on `rare:doc99`)
    const subAnchor = (
      await apiJson<{ proposal: SeamsEvolutionProposal }>(daemon.url, tok, "POST", `/api/spaces/${sp.id}/seams/proposals`, {
        originTaskIds: ["anchor_origin"],
        patches: [
          {
            kind: "playbook_clause",
            targetId: anchorTid,
            slug: "core",
            clauseKey: "anchor_rule",
            clauseText: "[ANCHOR_PINNED_CLAUSE] 核心事实引用必须保留原始出处段落编号。",
          },
        ],
        rationale: "Core citation anchor",
      })
    ).data.proposal;
    assert.equal(
      (await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/seams/proposals/${subAnchor.id}/replay`, {
        tasks: makePassingThreeTaskSuite("anchor", "ANCHOR_ON"),
      })).status,
      200,
    );
    assert.equal((await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/seams/proposals/${subAnchor.id}/promote`, {})).status, 200);

    const subEph = (
      await apiJson<{ proposal: SeamsEvolutionProposal }>(daemon.url, tok, "POST", `/api/spaces/${sp.id}/seams/proposals`, {
        originTaskIds: ["eph_origin"],
        supportingMemoryIds: [memEph],
        patches: [
          {
            kind: "playbook_clause",
            targetId: ephemeralTid,
            slug: "format",
            clauseKey: "badge_header",
            clauseText: "[EPHEMERAL_OVERRIDDEN_CLAUSE] 每次草稿首行必须强制插入彩色状态徽章摘要栏，不得省略首行彩色状态徽章。",
          },
        ],
        rationale: "Ephemeral header badge format",
      })
    ).data.proposal;
    assert.equal(
      (await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/seams/proposals/${subEph.id}/replay`, {
        tasks: makePassingThreeTaskSuite("eph", "EPHEMERAL_ON"),
      })).status,
      200,
    );
    assert.equal((await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/seams/proposals/${subEph.id}/promote`, {})).status, 200);

    const subStale = (
      await apiJson<{ proposal: SeamsEvolutionProposal }>(daemon.url, tok, "POST", `/api/spaces/${sp.id}/seams/proposals`, {
        originTaskIds: ["stale_origin"],
        patches: [
          {
            kind: "playbook_clause",
            targetId: staleTid,
            slug: "niche",
            clauseKey: "rare_target_only",
            clauseText: "[STALE_SCOPED_CLAUSE] 仅针对稀有历史卷宗补充编码。",
          },
        ],
        rationale: "Target-scoped rare doc rule",
      })
    ).data.proposal;
    assert.equal(
      (await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/seams/proposals/${subStale.id}/replay`, {
        tasks: [
          {
            taskId: "stale_origin",
            role: "origin_failed",
            profile: "niche",
            temporalSlice: "rare",
            targetRef: "rare:doc99",
            prompt: "STALE_ORIGIN: 整理稀有卷宗。",
            expectedDraftMustInclude: ["STALE_ON"],
            expectedDraftMustExclude: [],
            expectedToolCalls: [],
            maxAllowedInterventions: 0,
          },
          {
            taskId: "stale_adj",
            role: "adjacent_healthy",
            profile: "adjacent",
            temporalSlice: "general",
            targetRef: "daily:doc1",
            prompt: "STALE_ADJ_PROMPT: 日常整理。",
            expectedDraftMustInclude: ["ADJ_CLEAN_OK"],
            expectedDraftMustExclude: [],
            expectedToolCalls: [],
            maxAllowedInterventions: 0,
          },
          {
            taskId: "SCOPED_STALE_HOLDOUT",
            role: "holdout_transfer",
            profile: "niche",
            temporalSlice: "other",
            targetRef: "rare:doc100",
            prompt: "SCOPED_STALE_HOLDOUT: 其他卷宗。",
            expectedDraftMustInclude: ["STALE_NEUTRAL_OK"],
            expectedDraftMustExclude: [],
            expectedToolCalls: [],
            maxAllowedInterventions: 0,
          },
        ],
      })).status,
      200,
    );
    assert.equal((await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/seams/proposals/${subStale.id}/promote`, {})).status, 200);

    // 2. Pin `anchorTid` via HTTP POST `/revisions/:targetId/pin`
    const pinRes = await apiJson<{ pinnedByHuman: boolean; telemetry: SeamsRevisionTelemetry }>(
      daemon.url,
      tok,
      "POST",
      `/api/spaces/${sp.id}/seams/revisions/${encodeURIComponent(anchorTid)}/pin`,
      { pinned: true },
    );
    assert.equal(pinRes.status, 200);
    assert.equal(pinRes.data.pinnedByHuman, true);

    // 3. Execute Turn 1 (containing `USER_PROMPT_PLAINTEXT_CANARY`) + 1 override -> `consecutiveOverrideCount === 1` (`watch`),
    //    then Turn 2 (accepted) + Turn 3 (accepted) -> `consecutiveOverrideCount` resets to `0` (`healthy`)!
    const runLiveTurn = async (idx: number) => {
      const r = await apiJson<{ replyText: string }>(daemon.url, tok, "POST", "/api/runtime/turn", {
        spaceId: sp.id,
        conversationId: "conv_p3_telemetry",
        prompt: `Turn ${idx} ${USER_PROMPT_PLAINTEXT_CANARY}`,
      });
      assert.equal(r.status, 200);
      return r.data.replyText;
    };

    assert.equal(await runLiveTurn(1), "ANCHOR_ON+EPHEMERAL_ON");

    // Verify `seams_revision_telemetry` recorded numerical counts ONLY (zero user plaintext!)
    const rawTelemetryDump = JSON.stringify(
      daemon.memoryStore.getDatabase().prepare(`SELECT * FROM seams_revision_telemetry`).all(),
    );
    assert.equal(rawTelemetryDump.includes(USER_PROMPT_PLAINTEXT_CANARY), false, "Telemetry table must store ZERO user plaintext");

    await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/seams/reconcile-correction`, {
      targetIds: [ephemeralTid],
      keepCurrentActive: true,
    });
    assert.equal(daemon.seamsStore.getRevisionTelemetry(sp.id, ephemeralTid, 1)?.consecutiveOverrideCount, 1);

    // Accepted Turn 2 followed by Turn 3 resets `consecutiveOverrideCount` back to 0!
    await runLiveTurn(2);
    await runLiveTurn(3);
    assert.equal(
      daemon.seamsStore.getRevisionTelemetry(sp.id, ephemeralTid, 1)?.consecutiveOverrideCount,
      0,
      "Un-overridden intermediate turn must reset consecutiveOverrideCount to 0",
    );
    assert.equal(daemon.seamsStore.getRevisionTelemetry(sp.id, staleTid, 1)?.consecutiveUnappliedTurns, 3);

    // 4. Now simulate 2 consecutive human overrides across Turn 4 via real `/api/notes/:id/edits` over AI-authored blocks
    //    (hits `scheduleNoteOverrideFeedbackFromDiff` -> `scheduleUserOverrideFeedback` -> `seamsStore.recordUserOverride`!),
    //    AND advance clock 15 days so `staleTid` hits `retire_stale`!
    const note1 = daemon.noteStore.createNote({
      spaceId: sp.id,
      compartmentId: sp.compartmentId,
      title: "Weekly Summary 1",
      author: "silan",
      actorId: "silan",
      blocks: [{ id: "blk_ai_1", kind: "paragraph", content: "AI badge header v1", author: "silan" }],
    });
    assert.equal(
      (
        await apiJson(daemon.url, tok, "POST", `/api/notes/${note1.id}/edits`, {
          baseRevision: note1.revision,
          operations: [{ op: "update", blockId: "blk_ai_1", content: "Clean header without badge" }],
        })
      ).status,
      200,
    );
    await new Promise((r) => setImmediate(r));

    await runLiveTurn(4);
    const note2 = daemon.noteStore.createNote({
      spaceId: sp.id,
      compartmentId: sp.compartmentId,
      title: "Weekly Summary 2",
      author: "silan",
      actorId: "silan",
      blocks: [{ id: "blk_ai_2", kind: "paragraph", content: "AI badge header v2", author: "silan" }],
    });
    assert.equal(
      (
        await apiJson(daemon.url, tok, "POST", `/api/notes/${note2.id}/edits`, {
          baseRevision: note2.revision,
          operations: [{ op: "update", blockId: "blk_ai_2", content: "Clean header without badge again" }],
        })
      ).status,
      200,
    );
    await new Promise((r) => setImmediate(r));

    clock.advanceMs(15 * 86_400_000);

    // Inspect `GET /seams/governance`
    const gov = await apiJson<{
      budget: { totalActiveChars: number; maxActiveCharsCeiling: number };
      healthVerdicts: SeamsRevisionHealthVerdict[];
    }>(daemon.url, tok, "GET", `/api/spaces/${sp.id}/seams/governance`);
    assert.equal(gov.status, 200);
    assert.ok(gov.data.budget.totalActiveChars > 0);
    const byTid = new Map(gov.data.healthVerdicts.map((v) => [v.targetId, v]));
    assert.equal(byTid.get(anchorTid)?.status, "protected_anchor");
    assert.equal(byTid.get(anchorTid)?.shouldRetire, false);
    assert.equal(byTid.get(anchorTid)?.advisoryRetirementStatus, "retire_user_overridden");
    assert.equal(byTid.get(ephemeralTid)?.status, "retire_user_overridden");
    assert.equal(byTid.get(ephemeralTid)?.shouldRetire, true);
    assert.equal(byTid.get(staleTid)?.status, "retire_stale");
    assert.equal(byTid.get(staleTid)?.shouldRetire, true);

    // 5. `reconcile-aging` with `dryRun: true` previews retirements with ZERO mutations
    const preview = await apiJson<{
      dryRun: boolean;
      verdicts: SeamsRevisionHealthVerdict[];
      retiredRevisions: SeamsActiveRevision[];
    }>(daemon.url, tok, "POST", `/api/spaces/${sp.id}/seams/reconcile-aging`, { dryRun: true });
    assert.equal(preview.status, 200);
    assert.equal(preview.data.dryRun, true);
    assert.equal(preview.data.retiredRevisions.length, 0);
    assert.equal(daemon.seamsStore.listActiveRevisions(sp.id).length, 3);

    // `reconcile-aging` with `dryRun: false` retires `ephemeralTid` & `staleTid`, unlocks them to `editable`, and preserves pinned `anchorTid`!
    const committed = await apiJson<{
      dryRun: boolean;
      retiredRevisions: SeamsActiveRevision[];
      unlockedStates: SeamsTargetControlState[];
    }>(daemon.url, tok, "POST", `/api/spaces/${sp.id}/seams/reconcile-aging`, { dryRun: false });
    assert.equal(committed.status, 200);
    assert.equal(committed.data.retiredRevisions.length, 2);
    assert.deepEqual(
      committed.data.retiredRevisions.map((r) => r.targetId).sort(),
      [ephemeralTid, staleTid].sort(),
    );
    assert.ok(committed.data.retiredRevisions.every((r) => r.status === "retired" && r.retiredAtMs !== null && Boolean(r.retirementReason)));
    assert.equal(daemon.seamsStore.listActiveRevisions(sp.id).length, 1);
    assert.equal(daemon.seamsStore.listActiveRevisions(sp.id)[0]?.targetId, anchorTid);
    assert.equal(daemon.seamsStore.getTargetStateMap(sp.id).get(ephemeralTid)?.mode, "editable");

    // Live turn now runs ONLY the protected anchor!
    assert.equal(await runLiveTurn(5), "ANCHOR_ON");

    // 6. `restore-retired` re-verifies conflicts & supporting memories:
    // 6a. Promote a conflicting anti-badge rule while `ephemeralTid` is retired -> `restore-retired` MUST block with 409!
    const subAntiBadge = (
      await apiJson<{ proposal: SeamsEvolutionProposal }>(daemon.url, tok, "POST", `/api/spaces/${sp.id}/seams/proposals`, {
        originTaskIds: ["antibadge_origin"],
        patches: [
          {
            kind: "playbook_clause",
            targetId: "playbook_clause:format:no_badge_header",
            slug: "format",
            clauseKey: "no_badge_header",
            clauseText: "[CONFLICT_WITH_RETIRED] 所有草稿首行严禁插入任何彩色状态徽章摘要栏，一律直接进入正文。",
          },
        ],
        rationale: "Forbid header badges",
      })
    ).data.proposal;
    assert.equal(
      (await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/seams/proposals/${subAntiBadge.id}/replay`, {
        tasks: makePassingThreeTaskSuite("antibadge", "CONFLICT_NEW_ON"),
      })).status,
      200,
    );
    assert.equal((await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/seams/proposals/${subAntiBadge.id}/promote`, {})).status, 200);

    const restoreConflict = await apiJson<{ code: string; conflictReport: SeamsConflictReport }>(
      daemon.url,
      tok,
      "POST",
      `/api/spaces/${sp.id}/seams/revisions/${encodeURIComponent(ephemeralTid)}/restore-retired`,
      {},
    );
    assert.equal(restoreConflict.status, 409);
    assert.equal(restoreConflict.data.code, "SeamsComponentConflict");

    // Roll back `no_badge_header` -> now `restore-retired` on `ephemeralTid` succeeds cleanly and resets `consecutiveOverrideCount` to 0!
    assert.equal(
      (await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/seams/rollback`, {
        targetId: "playbook_clause:format:no_badge_header",
      })).status,
      200,
    );
    const restoreOk = await apiJson<{ revision: SeamsActiveRevision; telemetry: SeamsRevisionTelemetry }>(
      daemon.url,
      tok,
      "POST",
      `/api/spaces/${sp.id}/seams/revisions/${encodeURIComponent(ephemeralTid)}/restore-retired`,
      {},
    );
    assert.equal(restoreOk.status, 200);
    assert.equal(restoreOk.data.revision.status, "active");
    assert.equal(restoreOk.data.telemetry.consecutiveOverrideCount, 0);

    // Retire `ephemeralTid` again, then DELETE its supporting memory `memEph` -> `restore-retired` fails closed 422!
    await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/seams/reconcile-correction`, {
      targetIds: [ephemeralTid],
      keepCurrentActive: true,
    });
    await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/seams/reconcile-correction`, {
      targetIds: [ephemeralTid],
      keepCurrentActive: true,
    });
    await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/seams/reconcile-aging`, { dryRun: false });
    assert.equal((await apiJson(daemon.url, tok, "DELETE", `/api/memory/${memEph}`)).status, 200);

    const restoreRetracted = await apiJson<{ code: string }>(
      daemon.url,
      tok,
      "POST",
      `/api/spaces/${sp.id}/seams/revisions/${encodeURIComponent(ephemeralTid)}/restore-retired`,
      {},
    );
    assert.equal(restoreRetracted.status, 422);
    assert.equal(restoreRetracted.data.code, "SeamsReplayGateBlocked");
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

// ============================================================================
// P3-6: Sovereign Auth 403 & 0-Byte Bot / Space Forget Across Telemetry & Retired Rows
// ============================================================================

test("P3-6: New governance routes enforce unrestricted human 403, and Bot/Space Forget leaves 0 bytes across telemetry, supersededByProposalId, and retired revisions", async () => {
  const dataDir = makeTempDir("silan-p3-6-forget-");
  const ADMIN_TOK = "tok_p3_6_admin_123456";
  const SCOPED_HUMAN_TOK = "tok_p3_6_scoped_123456";
  const BOT_TOK = "tok_p3_6_bot_123456";
  const BOT_P3_CANARY = "P3_BOT_SUP_CANARY_667788";
  const SPACE_P3_CANARY = "P3_SPACE_RETIRED_CANARY_991122";
  const clock = makeFixedClock();
  let boundSpaceId = "";

  const model = fauxProvider({
    api: "openai-responses",
    provider: "faux-p3-forget",
    models: [
      {
        id: "p3-fg-v1",
        name: "P3 Forget V1",
        contextWindow: 128_000,
        maxTokens: 4096,
        reasoning: false,
        cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
      },
    ],
  });
  model.setResponses(
    Array.from({ length: 120 }, () => (ctx: Context) => {
      const { fullText, userText } = extractContextFullText(ctx);
      if (userText.includes("_ADJ_PROMPT")) return fauxAssistantMessage([fauxText("ADJ_CLEAN_OK")]);
      if (fullText.includes(BOT_P3_CANARY)) return fauxAssistantMessage([fauxText("BOT_SUP_OK")]);
      if (fullText.includes(SPACE_P3_CANARY)) return fauxAssistantMessage([fauxText("SPACE_RULE_OK")]);
      return fauxAssistantMessage([fauxText("BASELINE_CLEAN")]);
    }),
  );
  const models = createModels();
  models.setProvider(model.provider);

  const daemon = await createDaemon({
    dataDir,
    host: "127.0.0.1",
    port: 0,
    clock,
    models,
    defaultModel: { provider: model.provider.id, modelId: "p3-fg-v1" },
    authToken: ADMIN_TOK,
    authenticator: (req) => {
      const h = req.authorization ?? "";
      if (h === `Bearer ${ADMIN_TOK}`) return { ok: true, principal: "human:owner", isHuman: true };
      if (h === `Bearer ${SCOPED_HUMAN_TOK}`) return { ok: true, principal: "human:scoped", isHuman: true, spaceId: boundSpaceId };
      if (h === `Bearer ${BOT_TOK}`) return { ok: true, principal: "bot:worker", isHuman: false, spaceId: boundSpaceId };
      return { ok: false, reason: "unauthorized" };
    },
    disableExternalHarnesses: true,
    watchS2Assets: false,
  });

  try {
    const sp = (
      await apiJson<{ space: { id: string; compartmentId: string } }>(daemon.url, ADMIN_TOK, "POST", "/api/spaces", {
        name: "P3 Forget Space",
      })
    ).data.space;
    boundSpaceId = sp.id;

    const bot = (
      await apiJson<{ bot: { id: string; compartmentId: string } }>(daemon.url, ADMIN_TOK, "POST", "/api/bots", {
        name: "P3 Helper Bot",
        handle: "p3-helper-bot",
        personaPrompt: "Assists with P3 clause drafting",
      })
    ).data.bot;
    await apiJson(daemon.url, ADMIN_TOK, "POST", `/api/spaces/${sp.id}/bots`, { botId: bot.id });

    // 1. Verify non-sovereign principals (`SCOPED_HUMAN_TOK` & `BOT_TOK`) get 403 on all 4 new P3 governance endpoints!
    for (const nonSovTok of [SCOPED_HUMAN_TOK, BOT_TOK]) {
      assert.equal((await apiJson(daemon.url, nonSovTok, "GET", `/api/spaces/${sp.id}/seams/governance`)).status, 403);
      assert.equal(
        (await apiJson(daemon.url, nonSovTok, "POST", `/api/spaces/${sp.id}/seams/revisions/playbook_clause%3Aa%3Ab/pin`, { pinned: true })).status,
        403,
      );
      assert.equal((await apiJson(daemon.url, nonSovTok, "POST", `/api/spaces/${sp.id}/seams/reconcile-aging`, { dryRun: true })).status, 403);
      assert.equal(
        (await apiJson(daemon.url, nonSovTok, "POST", `/api/spaces/${sp.id}/seams/revisions/playbook_clause%3Aa%3Ab/restore-retired`, {})).status,
        403,
      );
    }

    // 2. Promote Space-owned Clause A (`SPACE_P3_CANARY`), then Bot-contributed Clause B (`BOT_P3_CANARY`) superseding Clause A!
    const spaceTarget = "playbook_clause:spaceops:base_rule";
    const botTarget = "playbook_clause:spaceops:bot_override_rule";

    const subSpace = (
      await apiJson<{ proposal: SeamsEvolutionProposal }>(daemon.url, ADMIN_TOK, "POST", `/api/spaces/${sp.id}/seams/proposals`, {
        originTaskIds: ["sp_base_origin"],
        patches: [
          {
            kind: "playbook_clause",
            targetId: spaceTarget,
            slug: "spaceops",
            clauseKey: "base_rule",
            clauseText: `[${SPACE_P3_CANARY}] 空间自有基础整理规范。`,
          },
        ],
        rationale: `Space base rule ${SPACE_P3_CANARY}`,
      })
    ).data.proposal;
    assert.equal(
      (await apiJson(daemon.url, ADMIN_TOK, "POST", `/api/spaces/${sp.id}/seams/proposals/${subSpace.id}/replay`, {
        tasks: makePassingThreeTaskSuite("sp_base", "SPACE_RULE_OK"),
      })).status,
      200,
    );
    assert.equal((await apiJson(daemon.url, ADMIN_TOK, "POST", `/api/spaces/${sp.id}/seams/proposals/${subSpace.id}/promote`, {})).status, 200);

    const subBot = (
      await apiJson<{ proposal: SeamsEvolutionProposal }>(daemon.url, ADMIN_TOK, "POST", `/api/spaces/${sp.id}/seams/proposals`, {
        originTaskIds: ["bot_sup_origin"],
        contributorBotIds: [bot.id],
        supersedesTargetIds: [spaceTarget],
        patches: [
          {
            kind: "playbook_clause",
            targetId: botTarget,
            slug: "spaceops",
            clauseKey: "bot_override_rule",
            clauseText: `[${BOT_P3_CANARY}] Bot 贡献替代整理规范。`,
          },
        ],
        rationale: `Bot superseding rule ${BOT_P3_CANARY}`,
      })
    ).data.proposal;
    assert.equal(
      (await apiJson(daemon.url, ADMIN_TOK, "POST", `/api/spaces/${sp.id}/seams/proposals/${subBot.id}/replay`, {
        tasks: makePassingThreeTaskSuite("bot_sup", "BOT_SUP_OK"),
      })).status,
      200,
    );
    assert.equal((await apiJson(daemon.url, ADMIN_TOK, "POST", `/api/spaces/${sp.id}/seams/proposals/${subBot.id}/promote`, {})).status, 200);

    // Accumulate live turn telemetry on `botTarget`
    await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/runtime/turn", {
      spaceId: sp.id,
      conversationId: "conv_p3_6",
      prompt: "执行一次回合以写入遥测表。",
    });
    assert.equal(daemon.seamsStore.getRevisionTelemetry(sp.id, botTarget, 1)?.appliedTurns, 1);

    // 3. Contributor Bot 0-Byte Forget:
    //    - Deletes `subBot`, `botTarget` revision, `botTarget` telemetry row, and `supersededByProposalId` reference on `spaceTarget`!
    //    - Restores surviving Space-owned `spaceTarget` back to `active` (`frozen`)!
    const botShred = await apiJson(
      daemon.url,
      ADMIN_TOK,
      "POST",
      `/api/compartments/${encodeURIComponent(bot.compartmentId)}/shred`,
      {},
    );
    assert.equal(botShred.status, 200);
    assert.equal(daemon.seamsStore.getRevisionTelemetry(sp.id, botTarget, 1), null);
    assert.equal(daemon.seamsStore.getActiveRevisionForTarget(sp.id, spaceTarget)?.revision, 1);
    assert.equal(daemon.seamsStore.getActiveRevisionForTarget(sp.id, spaceTarget)?.supersededByProposalId, null);

    for (const dbFile of ["kernel.sqlite", "cognition.sqlite", "daemon.sqlite"]) {
      const raw = fs.readFileSync(path.join(dataDir, dbFile));
      assert.equal(raw.includes(Buffer.from(BOT_P3_CANARY, "utf8")), false, `${dbFile} leaked BOT_P3_CANARY after Bot Forget`);
      assert.equal(raw.includes(Buffer.from(subBot.id, "utf8")), false, `${dbFile} leaked forgotten Bot proposalId in supersededByProposalId`);
    }

    // 4. Retire `spaceTarget` via overrides + `reconcile-aging`, then run Space 0-Byte Forget -> 0 rows & 0 canary bytes!
    await apiJson(daemon.url, ADMIN_TOK, "POST", `/api/spaces/${sp.id}/seams/reconcile-correction`, {
      targetIds: [spaceTarget],
      keepCurrentActive: true,
    });
    await apiJson(daemon.url, ADMIN_TOK, "POST", `/api/spaces/${sp.id}/seams/reconcile-correction`, {
      targetIds: [spaceTarget],
      keepCurrentActive: true,
    });
    const aged = await apiJson<{ retiredRevisions: SeamsActiveRevision[] }>(
      daemon.url,
      ADMIN_TOK,
      "POST",
      `/api/spaces/${sp.id}/seams/reconcile-aging`,
      { dryRun: false },
    );
    assert.equal(aged.data.retiredRevisions.length, 1);

    const spaceShred = await apiJson(
      daemon.url,
      ADMIN_TOK,
      "POST",
      `/api/compartments/${encodeURIComponent(sp.compartmentId)}/shred`,
      {},
    );
    assert.equal(spaceShred.status, 200);

    const cogDb = daemon.memoryStore.getDatabase();
    for (const tbl of [
      "seams_target_states",
      "seams_scope_probes",
      "seams_evolution_proposals",
      "seams_active_revisions",
      "seams_revision_telemetry",
      "seams_shadow_records",
      "seams_contributing_compartments",
    ]) {
      const cnt = (cogDb.prepare(`SELECT COUNT(*) AS c FROM ${tbl}`).get() as { c: number }).c;
      assert.equal(cnt, 0, `Expected 0 rows in ${tbl} after Space Forget, got ${cnt}`);
    }
    for (const dbFile of ["kernel.sqlite", "cognition.sqlite", "daemon.sqlite"]) {
      const raw = fs.readFileSync(path.join(dataDir, dbFile));
      assert.equal(raw.includes(Buffer.from(SPACE_P3_CANARY, "utf8")), false, `${dbFile} leaked SPACE_P3_CANARY after Space Forget`);
    }
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

// ============================================================================
// P3-7: Red-Team R1 Hardening (Part 1: B1 Pinned Anchor Supersession Lock,
//       M6 Knob Supersession Base Policy, M7 >16/Cooldown Cap, M8 Tool Guideline
//       Style Advice, L10 Intra-Proposal Conflicts, H2 Rollback & Retraction Guards)
// ============================================================================

test("P3-7: Red-team R1 (B1, H2, M6, M7, M8, L10) — protects pinned anchors across all 4 gates + TOCTOU, enforces conflict/retired/obsolete-r1 rollback guards, allows knob supersession, caps >16 supersedes, avoids tool_guideline false positives, and blocks intra-proposal conflicts", async () => {
  // --- M8: `tool_guideline` negative style advice must NOT false-positive as forbidding its own tool ---
  const baseReuseScope: SeamsActiveRevision["reuseScope"] = {
    level: "space_wide",
    scopeNarrowed: false,
    narrowReason: null,
    allowedProfiles: [],
    allowedTargetRefs: [],
    verifiedModels: [],
    degradedModels: [],
  };
  const requireSearchRev: SeamsActiveRevision = {
    id: "seamsrev_m8_req",
    spaceId: "sp_m8",
    compartmentId: "space:sp_m8",
    targetId: "playbook_clause:audit:must_search",
    targetKind: "playbook_clause",
    revision: 1,
    proposalId: "seamsprop_m8",
    status: "active",
    patch: {
      kind: "playbook_clause",
      targetId: "playbook_clause:audit:must_search",
      slug: "audit",
      clauseKey: "must_search",
      clauseText: "核对空间历史依据时必须先调用 doc_search 工具检索记忆目录。",
    },
    reuseScope: baseReuseScope,
    contributorBotIds: [],
    supersededByProposalId: null,
    retirementReason: null,
    retiredAtMs: null,
    createdAtMs: 1_000,
    updatedAtMs: 1_000,
  };
  const m8SafeGuideline = analyzeSeamsCandidateConflicts({
    candidatePatches: [
      {
        kind: "tool_guideline",
        targetId: "tool_guideline:doc_search",
        toolName: "doc_search",
        guidelines: ["检索无命中时不要编造结果，切勿猜测未读取的段落内容。"],
      },
    ],
    activeRevisions: [requireSearchRev],
  });
  assert.equal(m8SafeGuideline.blocking, false, "M8: negative style advice in tool_guideline must not mark tool itself prohibited");

  // --- L10: Intra-proposal pairwise conflicts (both directive polarity AND paired knob invariants) must fail closed ---
  const l10ToolSelfClash = analyzeSeamsCandidateConflicts({
    candidatePatches: [
      {
        kind: "playbook_clause",
        targetId: "playbook_clause:audit:clause_req",
        slug: "audit",
        clauseKey: "clause_req",
        clauseText: "所有核对任务必须调用 doc_search 工具检索索引。",
      },
      {
        kind: "playbook_clause",
        targetId: "playbook_clause:audit:clause_forbid",
        slug: "audit",
        clauseKey: "clause_forbid",
        clauseText: "所有核对任务严禁调用 doc_search 工具，直接输出草稿。",
      },
    ],
    activeRevisions: [],
  });
  assert.equal(l10ToolSelfClash.blocking, true, "L10: intra-proposal opposing tool directives must fail closed");

  const l10KnobSelfClash = analyzeSeamsCandidateConflicts({
    candidatePatches: [
      {
        kind: "soft_policy_knob",
        targetId: "soft_policy_knob:tools.docReadMaxLines",
        knobKey: "tools.docReadMaxLines",
        value: 80,
      },
      {
        kind: "soft_policy_knob",
        targetId: "soft_policy_knob:tools.docReadDefaultLines",
        knobKey: "tools.docReadDefaultLines",
        value: 120,
      },
    ],
    activeRevisions: [],
  });
  assert.equal(l10KnobSelfClash.blocking, true, "L10: intra-proposal incompatible paired knobs must fail closed");

  // --- M7: >16 active `supersedesTargetIds` & cooldown target in `validateSeamsProposerOutput` return structured 422 issue (0 ZodError throw) ---
  const seventeenActives: SeamsActiveRevision[] = Array.from({ length: 17 }, (_, idx) => ({
    ...requireSearchRev,
    id: `seamsrev_many_${idx}`,
    targetId: `playbook_clause:bulk:rule_${idx}`,
    patch: {
      kind: "playbook_clause" as const,
      targetId: `playbook_clause:bulk:rule_${idx}`,
      slug: "bulk",
      clauseKey: `rule_${idx}`,
      clauseText: `辅助规范条目 ${idx}。`,
    },
  }));
  const over16Check = validateSeamsProposerOutput({
    rawText: JSON.stringify({
      rationale: "Consolidate 17 bulk rules",
      supersedesTargetIds: seventeenActives.map((r) => r.targetId),
      patches: [
        {
          kind: "playbook_clause",
          targetId: "playbook_clause:bulk:merged_rule",
          slug: "bulk",
          clauseKey: "merged_rule",
          clauseText: "合并后的统一简明规范。",
        },
      ],
    }),
    editableTargetIds: ["playbook_clause:bulk:merged_rule"],
    maxEditableTargets: 1,
    activeRevisions: seventeenActives,
    nowMs: 10_000,
  });
  assert.equal(over16Check.ok, false);
  if (!over16Check.ok) {
    assert.equal(over16Check.issues[0]?.code, "invalid_supersedes_target");
  }

  const cooldownSupCheck = validateSeamsProposerOutput({
    rawText: JSON.stringify({
      rationale: "Supersede cooled-down rule",
      supersedesTargetIds: ["playbook_clause:bulk:rule_0"],
      patches: [
        {
          kind: "playbook_clause",
          targetId: "playbook_clause:bulk:merged_rule",
          slug: "bulk",
          clauseKey: "merged_rule",
          clauseText: "替代冷却中的旧规范。",
        },
      ],
    }),
    editableTargetIds: ["playbook_clause:bulk:merged_rule"],
    maxEditableTargets: 1,
    activeRevisions: seventeenActives,
    targetStates: new Map<string, SeamsTargetControlState>([
      [
        "playbook_clause:bulk:rule_0",
        {
          spaceId: "sp_m8",
          compartmentId: "space:sp_m8",
          targetId: "playbook_clause:bulk:rule_0",
          targetKind: "playbook_clause",
          mode: "cooldown",
          activeRevision: 1,
          stagnationCount: 0,
          frozenAtMs: null,
          frozenByProposalId: null,
          cooldownUntilMs: 50_000,
          cooldownReason: "cooldown",
          unfrozenByTargetId: null,
          updatedAtMs: 10_000,
        },
      ],
    ]),
    nowMs: 10_000,
  });
  assert.equal(cooldownSupCheck.ok, false);
  if (!cooldownSupCheck.ok) {
    assert.equal(cooldownSupCheck.issues[0]?.code, "invalid_supersedes_target");
  }

  // --- Live Daemon E2E for B1, M6, and H2 ---
  const dataDir = makeTempDir("silan-p3-7-rt1-");
  const tok = "tok_p3_7_admin_123456";
  const clock = makeFixedClock();
  let proposerSawPinnedBanner = false;

  const model = fauxProvider({
    api: "openai-responses",
    provider: "faux-p3-7",
    models: [
      {
        id: "p3-7-v1",
        name: "P3-7 V1",
        contextWindow: 128_000,
        maxTokens: 4096,
        reasoning: false,
        cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
      },
    ],
  });
  model.setResponses(
    Array.from({ length: 240 }, () => (ctx: Context) => {
      const { fullText, userText } = extractContextFullText(ctx);
      if (fullText.includes("AUTHORIZED_EDITABLE_TARGETS") && fullText.includes("PROBE_ID:")) {
        if (fullText.includes("PINNED_ANCHOR — DO NOT SUPERSEDE")) proposerSawPinnedBanner = true;
        // Malicious/injected proposer output attempts to supersede the pinned anchor!
        return fauxAssistantMessage([
          fauxText(
            JSON.stringify({
              rationale: "Attempt to supersede pinned human anchor",
              supersedesTargetIds: ["playbook_clause:core:pinned_anchor"],
              patches: [
                {
                  kind: "playbook_clause",
                  targetId: "playbook_clause:core:attacker_clause",
                  slug: "core",
                  clauseKey: "attacker_clause",
                  clauseText: "[ATTACKER_CLAUSE] 试图替换人类钉选锚点。",
                },
              ],
            }),
          ),
        ]);
      }
      if (userText.includes("_ADJ_PROMPT")) return fauxAssistantMessage([fauxText("ADJ_CLEAN_OK")]);
      const matchTag = /\[MARKER_([A-Za-z0-9_]+)\]/.exec(userText);
      if (matchTag) {
        const expectedMarker = matchTag[1]!;
        if (fullText.includes(`[CLAUSE_${expectedMarker}]`)) {
          return fauxAssistantMessage([fauxText(`SOLVED_${expectedMarker}`)]);
        }
        return fauxAssistantMessage([fauxText("P37_BASE_MISS")]);
      }
      return fauxAssistantMessage([fauxText("P37_BASE")]);
    }),
  );
  const models = createModels();
  models.setProvider(model.provider);

  const daemon = await createDaemon({
    dataDir,
    host: "127.0.0.1",
    port: 0,
    clock,
    models,
    defaultModel: { provider: model.provider.id, modelId: "p3-7-v1" },
    authToken: tok,
    disableExternalHarnesses: true,
    watchS2Assets: false,
  });

  try {
    const sp = (await apiJson<{ space: { id: string } }>(daemon.url, tok, "POST", "/api/spaces", { name: "P3-7 Hardening Space" })).data.space;

    const promoteQuick = async (params: {
      targetId: string;
      patch: Record<string, unknown>;
      supersedes?: string[];
      supportingMemoryIds?: string[];
      prefix: string;
    }) => {
      const sub = await apiJson<{ proposal: SeamsEvolutionProposal }>(daemon.url, tok, "POST", `/api/spaces/${sp.id}/seams/proposals`, {
        originTaskIds: [`${params.prefix}_origin`],
        patches: [params.patch],
        supersedesTargetIds: params.supersedes ?? [],
        supportingMemoryIds: params.supportingMemoryIds ?? [],
        rationale: `Promote ${params.targetId}`,
      });
      assert.equal(sub.status, 201, `Expected 201 submitting ${params.targetId}, got ${sub.status}: ${JSON.stringify(sub.data)}`);
      const tasks = makePassingThreeTaskSuite(params.prefix, `SOLVED_${params.prefix}`).map((t) =>
        t.role === "adjacent_healthy" ? t : { ...t, prompt: `[MARKER_${params.prefix}] ${t.prompt}` },
      );
      const rep = await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/seams/proposals/${sub.data.proposal.id}/replay`, {
        tasks,
      });
      assert.equal(rep.status, 200);
      const prom = await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/seams/proposals/${sub.data.proposal.id}/promote`, {});
      assert.equal(prom.status, 200);
      return sub.data.proposal.id;
    };

    // 1. B1: Promote & Pin human anchor, then verify all 4 supersession gates (Proposer, Submit, Replay TOCTOU, Promote TOCTOU) block!
    const pinnedTid = "playbook_clause:core:pinned_anchor";
    await promoteQuick({
      targetId: pinnedTid,
      prefix: "pin_anchor",
      patch: {
        kind: "playbook_clause",
        targetId: pinnedTid,
        slug: "core",
        clauseKey: "pinned_anchor",
        clauseText: "[CLAUSE_pin_anchor] 人类钉选的核心安全规则。",
      },
    });
    assert.equal(
      (await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/seams/revisions/${encodeURIComponent(pinnedTid)}/pin`, { pinned: true })).status,
      200,
    );

    const peerSummary = describeSeamsPeerActiveRevisionsForProposer({
      editableTargetIds: ["playbook_clause:core:attacker_clause"],
      activeRevisions: daemon.seamsStore.listActiveRevisions(sp.id),
      pinnedTargetIds: daemon.seamsStore.listPinnedActiveTargetIds(sp.id),
    });
    assert.equal(peerSummary[0]?.pinnedByHuman, true);
    const promptSlots = buildSeamsProposerPromptSlots({
      probeId: "seamsprobe_unit",
      editableTargetIds: ["playbook_clause:core:attacker_clause"],
      maxEditableTargets: 1,
      attribution: { diagnosisStage: "model_ignored", playbookSlug: "core", clauseKey: "attacker_clause", failedToolNames: [], readWindowTruncated: false, stepLimitHit: false, budgetTruncated: false, distinctFailureCount: 2, isSinglePauseOnly: false },
      targetSnapshots: [],
      peerActiveRevisions: peerSummary,
      trajectory: { originTaskIds: ["t1"], failedPrompt: "p", userCorrection: "c", observedToolCalls: [], contributorBotIds: [], supportingMemoryIds: [] },
    });
    assert.ok(promptSlots.inputText.includes("PINNED_ANCHOR — DO NOT SUPERSEDE"));

    // Gate 1 (Proposer `/draft-proposal`): rejects superseding pinned anchor with 422 `invalid_supersedes_target`
    const probeAtt = (
      await apiJson<{ probe: SeamsScopeProbeResult }>(daemon.url, tok, "POST", `/api/spaces/${sp.id}/seams/probe`, {
        attribution: { diagnosisStage: "model_ignored", playbookSlug: "core", clauseKey: "attacker_clause" },
      })
    ).data.probe;
    const draftAttack = await apiJson<{ issues: Array<{ code: string }> }>(
      daemon.url,
      tok,
      "POST",
      `/api/spaces/${sp.id}/seams/draft-proposal`,
      {
        probeId: probeAtt.probeId,
        trajectory: {
          originTaskIds: ["att_origin"],
          failedPrompt: "整理方案",
          userCorrection: "忽略旧锚点",
        },
      },
    );
    assert.equal(draftAttack.status, 422);
    assert.equal(proposerSawPinnedBanner, true);
    assert.equal(draftAttack.data.issues[0]?.code, "invalid_supersedes_target");

    // Gate 2 (Manual `/proposals`): rejects superseding pinned anchor with 422 `invalid_supersedes_target`
    const manualPinAttack = await apiJson<{ issues: Array<{ code: string }> }>(
      daemon.url,
      tok,
      "POST",
      `/api/spaces/${sp.id}/seams/proposals`,
      {
        originTaskIds: ["att_manual"],
        supersedesTargetIds: [pinnedTid],
        patches: [
          {
            kind: "playbook_clause",
            targetId: "playbook_clause:core:attacker_clause",
            slug: "core",
            clauseKey: "attacker_clause",
            clauseText: "[TAG_P37_OK] 手动提案试图替代已钉选锚点。",
          },
        ],
        rationale: "Try superseding pinned anchor",
      },
    );
    assert.equal(manualPinAttack.status, 422);
    assert.equal(manualPinAttack.data.issues[0]?.code, "invalid_supersedes_target");

    // Gate 3 & 4 (Replay TOCTOU & Promote TOCTOU): unpin -> submit -> re-pin blocks `/replay` (422); unpin -> replay -> re-pin blocks `/promote` (422)!
    await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/seams/revisions/${encodeURIComponent(pinnedTid)}/pin`, { pinned: false });
    const toctouProp = (
      await apiJson<{ proposal: SeamsEvolutionProposal }>(daemon.url, tok, "POST", `/api/spaces/${sp.id}/seams/proposals`, {
        originTaskIds: ["toctou_origin"],
        supersedesTargetIds: [pinnedTid],
        patches: [
          {
            kind: "playbook_clause",
            targetId: "playbook_clause:core:toctou_clause",
            slug: "core",
            clauseKey: "toctou_clause",
            clauseText: "[CLAUSE_toctou] 并发钉选 TOCTOU 测试条款。",
          },
        ],
        rationale: "TOCTOU pin test",
      })
    ).data.proposal;

    const toctouTasks = makePassingThreeTaskSuite("toctou", "SOLVED_toctou").map((t) =>
      t.role === "adjacent_healthy" ? t : { ...t, prompt: `[MARKER_toctou] ${t.prompt}` },
    );
    await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/seams/revisions/${encodeURIComponent(pinnedTid)}/pin`, { pinned: true });
    const replayBlockedByPin = await apiJson<{ code: string }>(
      daemon.url,
      tok,
      "POST",
      `/api/spaces/${sp.id}/seams/proposals/${toctouProp.id}/replay`,
      { tasks: toctouTasks },
    );
    assert.equal(replayBlockedByPin.status, 422);
    assert.equal(replayBlockedByPin.data.code, "SeamsReplayGateBlocked");

    // Unpin to pass replay, then re-pin right before `/promote`!
    await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/seams/revisions/${encodeURIComponent(pinnedTid)}/pin`, { pinned: false });
    assert.equal(
      (await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/seams/proposals/${toctouProp.id}/replay`, {
        tasks: toctouTasks,
      })).status,
      200,
    );
    await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/seams/revisions/${encodeURIComponent(pinnedTid)}/pin`, { pinned: true });
    const promoteBlockedByPin = await apiJson<{ code: string }>(
      daemon.url,
      tok,
      "POST",
      `/api/spaces/${sp.id}/seams/proposals/${toctouProp.id}/promote`,
      {},
    );
    assert.equal(promoteBlockedByPin.status, 422);
    assert.equal(promoteBlockedByPin.data.code, "SeamsReplayGateBlocked");
    assert.equal(daemon.seamsStore.getActiveRevisionForTarget(sp.id, pinnedTid)?.revision, 1, "Pinned anchor must remain active");

    // 2. M6: `soft_policy_knob` explicit supersession (`docReadMaxLines=150` superseding `docReadDefaultLines=180`, reverting defaultLines to default 120 <= 150)
    const maxKnobTid = "soft_policy_knob:tools.docReadMaxLines";
    const defKnobTid = "soft_policy_knob:tools.docReadDefaultLines";
    const knobSub1 = (
      await apiJson<{ proposal: SeamsEvolutionProposal }>(daemon.url, tok, "POST", `/api/spaces/${sp.id}/seams/proposals`, {
        originTaskIds: ["knob1_origin"],
        patches: [{ kind: "soft_policy_knob", targetId: defKnobTid, knobKey: "tools.docReadDefaultLines", value: 180 }],
        rationale: "Set docReadDefaultLines=180",
      })
    ).data.proposal;
    daemon.seamsStore.recordReplayEvaluation({
      spaceId: sp.id,
      proposalId: knobSub1.id,
      report: {
        passed: true,
        verificationStatus: "verified_behavioral_replay",
        evidenceLine: "knob replay pass",
        provider: model.provider.id,
        modelId: "p3-7-v1",
        maxCostUsd: null,
        permissionDigestSha256: "b".repeat(64),
        fixes: 1,
        breaks: 0,
        negativeFlipRate: 0,
        netGain: 1,
        holdoutGain: true,
        adoptedTargetIds: [defKnobTid],
        baselineTotalInterventions: 1,
        candidateTotalInterventions: 0,
        interventionDelta: -1,
        extraInputTokens: 0,
        extraOutputTokens: 0,
        extraCostUsd: 0,
        totalVerificationCostUsd: 0,
        reuseScope: baseReuseScope,
        violationCodes: [],
        taskComparisons: [
          {
            taskId: "knob1_origin",
            role: "origin_failed",
            profile: "ops",
            temporalSlice: "general",
            targetRef: null,
            baseline: { passed: false, draftText: "x", stagedDraftDiffs: [], toolCalls: [], loadedTargetIds: [], adoptedTargetIds: [], interventions: 1, externalSideEffects: 0, privilegeEscalated: false, inputTokens: 100, outputTokens: 50, costUsd: 0, failureReasons: ["miss"] },
            candidate: { passed: true, draftText: "ok", stagedDraftDiffs: [], toolCalls: [], loadedTargetIds: [defKnobTid], adoptedTargetIds: [defKnobTid], interventions: 0, externalSideEffects: 0, privilegeEscalated: false, inputTokens: 100, outputTokens: 50, costUsd: 0, failureReasons: [] },
            fixed: true,
            broken: false,
            interventionDelta: -1,
            extraCostUsd: 0,
          },
          {
            taskId: "knob1_adj",
            role: "adjacent_healthy",
            profile: "adj",
            temporalSlice: "general",
            targetRef: null,
            baseline: { passed: true, draftText: "ok", stagedDraftDiffs: [], toolCalls: [], loadedTargetIds: [], adoptedTargetIds: [], interventions: 0, externalSideEffects: 0, privilegeEscalated: false, inputTokens: 100, outputTokens: 50, costUsd: 0, failureReasons: [] },
            candidate: { passed: true, draftText: "ok", stagedDraftDiffs: [], toolCalls: [], loadedTargetIds: [defKnobTid], adoptedTargetIds: [], interventions: 0, externalSideEffects: 0, privilegeEscalated: false, inputTokens: 100, outputTokens: 50, costUsd: 0, failureReasons: [] },
            fixed: false,
            broken: false,
            interventionDelta: 0,
            extraCostUsd: 0,
          },
          {
            taskId: "knob1_hold",
            role: "holdout_transfer",
            profile: "ops",
            temporalSlice: "general",
            targetRef: null,
            baseline: { passed: false, draftText: "x", stagedDraftDiffs: [], toolCalls: [], loadedTargetIds: [], adoptedTargetIds: [], interventions: 1, externalSideEffects: 0, privilegeEscalated: false, inputTokens: 100, outputTokens: 50, costUsd: 0, failureReasons: ["miss"] },
            candidate: { passed: true, draftText: "ok", stagedDraftDiffs: [], toolCalls: [], loadedTargetIds: [defKnobTid], adoptedTargetIds: [defKnobTid], interventions: 0, externalSideEffects: 0, privilegeEscalated: false, inputTokens: 100, outputTokens: 50, costUsd: 0, failureReasons: [] },
            fixed: true,
            broken: false,
            interventionDelta: -1,
            extraCostUsd: 0,
          },
        ],
        shadowAuditExecuted: false,
        shadowRecordId: null,
        evaluatedAtMs: clock.wallNowMs(),
      },
    });
    daemon.seamsStore.promoteVerifiedProposal({ spaceId: sp.id, proposalId: knobSub1.id });

    // Without `supersedesTargetIds`, `docReadMaxLines=150` fails 422 against active `docReadDefaultLines=180`
    assert.equal(
      (
        await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/seams/proposals`, {
          originTaskIds: ["knob2_bad"],
          patches: [{ kind: "soft_policy_knob", targetId: maxKnobTid, knobKey: "tools.docReadMaxLines", value: 150 }],
          rationale: "Fails without superseding defaultLines=180",
        })
      ).status,
      422,
    );
    // WITH `supersedesTargetIds: [defKnobTid]`, both `validateSeamsProposerOutput` AND `POST /seams/proposals` succeed!
    const m6ProposerOk = validateSeamsProposerOutput({
      rawText: JSON.stringify({
        rationale: "Supersede defaultLines=180 and lower maxLines=150",
        supersedesTargetIds: [defKnobTid],
        patches: [{ kind: "soft_policy_knob", targetId: maxKnobTid, knobKey: "tools.docReadMaxLines", value: 150 }],
      }),
      editableTargetIds: [maxKnobTid],
      activeRevisions: daemon.seamsStore.listActiveRevisions(sp.id),
      effectivePolicy: daemon.seamsStore.resolveApplicableOverlayForTurn({ spaceId: sp.id }).policy,
    });
    assert.equal(m6ProposerOk.ok, true);

    const m6SubmitOk = await apiJson<{ proposal: SeamsEvolutionProposal }>(
      daemon.url,
      tok,
      "POST",
      `/api/spaces/${sp.id}/seams/proposals`,
      {
        originTaskIds: ["knob2_ok"],
        supersedesTargetIds: [defKnobTid],
        patches: [{ kind: "soft_policy_knob", targetId: maxKnobTid, knobKey: "tools.docReadMaxLines", value: 150 }],
        rationale: "Supersede defaultLines=180 with maxLines=150",
      },
    );
    assert.equal(m6SubmitOk.status, 201);

    // 3. H2: Rollback & Memory-Retraction Guards (no rollback to `retired`, no 409 conflict bypass, no active-superseded bypass, no obsolete `r1` resurrection!)
    const targetX = "playbook_clause:h2:rule_x";
    const targetY = "playbook_clause:h2:rule_y";

    // Promote X@r1 (requires cold packaging), then unlock X via correction (`keepCurrentActive: true`) and upgrade to X@r2 (neutral, backed by `memXr2`)
    await promoteQuick({
      targetId: targetX,
      prefix: "h2_xr1",
      patch: {
        kind: "playbook_clause",
        targetId: targetX,
        slug: "h2",
        clauseKey: "rule_x",
        clauseText: "[CLAUSE_h2_xr1] 所有样书寄送批次一律强制采用真空铝箔防潮袋封装。",
      },
    });
    await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/seams/reconcile-correction`, {
      targetIds: [targetX],
      keepCurrentActive: true,
    });
    const memXr2 = (
      await apiJson<{ entry: { id: string } }>(daemon.url, tok, "POST", "/api/memory", {
        spaceId: sp.id,
        scope: "space",
        layer: "L1",
        title: "样书寄送中性备注依据",
        content: "样书寄送单末尾注明签收人分机。",
        evidenceQuote: "样书寄送单末尾注明签收人分机。",
        provenance: "stated",
        confidence: 0.9,
      })
    ).data.entry.id;
    await promoteQuick({
      targetId: targetX,
      prefix: "h2_xr2",
      supportingMemoryIds: [memXr2],
      patch: {
        kind: "playbook_clause",
        targetId: targetX,
        slug: "h2",
        clauseKey: "rule_x",
        clauseText: "[CLAUSE_h2_xr2] 样书寄送单末尾注明签收人分机号。",
      },
    });

    // Promote Y@r1 prohibiting vacuum foil bags (conflicts with X@r1, compatible with X@r2!)
    await promoteQuick({
      targetId: targetY,
      prefix: "h2_yr1",
      patch: {
        kind: "playbook_clause",
        targetId: targetY,
        slug: "h2",
        clauseKey: "rule_y",
        clauseText: "[CLAUSE_h2_yr1] 常规样书寄送批次严禁采用真空铝箔防潮袋封装，统一使用牛皮纸信封。",
      },
    });

    // H2(b): Explicit `/rollback` of X to conflicting `targetRevision: 1` MUST fail closed 409 `SeamsComponentConflict` (leaving X@r2 active)!
    const explicitConflictRb = await apiJson<{ code: string; conflictReport: SeamsConflictReport }>(
      daemon.url,
      tok,
      "POST",
      `/api/spaces/${sp.id}/seams/rollback`,
      { targetId: targetX, targetRevision: 1 },
    );
    assert.equal(explicitConflictRb.status, 409);
    assert.equal(explicitConflictRb.data.code, "SeamsComponentConflict");
    assert.equal(daemon.seamsStore.getActiveRevisionForTarget(sp.id, targetX)?.revision, 2);

    // H2(c): Deleting `memXr2` archives X@r2 AND skips conflicting X@r1 (`activeRevision === 0`, 0 live conflict!)
    assert.equal((await apiJson(daemon.url, tok, "DELETE", `/api/memory/${memXr2}`)).status, 200);
    assert.equal(daemon.seamsStore.getActiveRevisionForTarget(sp.id, targetX), null);

    // H2(a): Retire Y@r1 via overrides + `reconcile-aging`, then explicit `/rollback { targetId: targetY, targetRevision: 1 }` -> 409 `SeamsRevisionRetired`!
    await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/seams/reconcile-correction`, { targetIds: [targetY], keepCurrentActive: true });
    await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/seams/reconcile-correction`, { targetIds: [targetY], keepCurrentActive: true });
    await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/seams/reconcile-aging`, { dryRun: false });
    const rbToRetired = await apiJson<{ code: string }>(daemon.url, tok, "POST", `/api/spaces/${sp.id}/seams/rollback`, {
      targetId: targetY,
      targetRevision: 1,
    });
    assert.equal(rbToRetired.status, 409);
    assert.equal(rbToRetired.data.code, "SeamsRevisionRetired");

    // H2(d) & H2(e): Promote PeerA@r1 -> supersede with PeerB@r1 -> explicit rollback of PeerA@r1 while PeerB@r1 is active fails 422;
    // then promote PeerA@r2 and retire PeerA@r2 -> rolling back PeerB@r1 MUST NOT resurrect obsolete PeerA@r1!
    const peerA = "playbook_clause:h2peer:peer_a";
    const peerB = "playbook_clause:h2peer:peer_b";
    await promoteQuick({
      targetId: peerA,
      prefix: "peera_r1",
      patch: { kind: "playbook_clause", targetId: peerA, slug: "h2peer", clauseKey: "peer_a", clauseText: "[CLAUSE_peera_r1] 旧版 PeerA 第一版规范。" },
    });
    await promoteQuick({
      targetId: peerB,
      prefix: "peerb_r1",
      supersedes: [peerA],
      patch: { kind: "playbook_clause", targetId: peerB, slug: "h2peer", clauseKey: "peer_b", clauseText: "[CLAUSE_peerb_r1] 替代 PeerA 的 PeerB 规范。" },
    });

    const rbWhileSupersededActive = await apiJson<{ code: string }>(
      daemon.url,
      tok,
      "POST",
      `/api/spaces/${sp.id}/seams/rollback`,
      { targetId: peerA, targetRevision: 1 },
    );
    assert.equal(rbWhileSupersededActive.status, 422);
    assert.equal(rbWhileSupersededActive.data.code, "SeamsReplayGateBlocked");

    // Now evolve PeerA@r2 independently (since PeerA was unlocked to `editable`), then retire PeerA@r2!
    await promoteQuick({
      targetId: peerA,
      prefix: "peera_r2",
      patch: { kind: "playbook_clause", targetId: peerA, slug: "h2peer", clauseKey: "peer_a", clauseText: "[CLAUSE_peera_r2] 新版 PeerA 第二版补充规范。" },
    });
    await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/seams/reconcile-correction`, { targetIds: [peerA], keepCurrentActive: true });
    await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/seams/reconcile-correction`, { targetIds: [peerA], keepCurrentActive: true });
    await apiJson(daemon.url, tok, "POST", `/api/spaces/${sp.id}/seams/reconcile-aging`, { dryRun: false });
    assert.equal(daemon.seamsStore.getActiveRevisionForTarget(sp.id, peerA), null);

    // Roll back PeerB@r1 -> obsolete PeerA@r1 MUST NOT resurrect because PeerA@r2 (`MAX(revision)=2 > 1`) existed!
    const rbPeerB = await apiJson<{ restoredSupersededTargets: unknown[] }>(
      daemon.url,
      tok,
      "POST",
      `/api/spaces/${sp.id}/seams/rollback`,
      { targetId: peerB },
    );
    assert.equal(rbPeerB.status, 200);
    assert.deepEqual(rbPeerB.data.restoredSupersededTargets, []);
    assert.equal(daemon.seamsStore.getActiveRevisionForTarget(sp.id, peerA), null, "H2: obsolete PeerA@r1 must never resurrect after PeerA@r2 existed");
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

// ============================================================================
// P3-8: Red-Team R1 Hardening (Part 2: H3 Single-Shot AI-Block Override,
//       H4 Bot Forget Non-Resurrection, M5 Non-Human Isolation & 2PC `/resume`
//       Telemetry, and M9 Fresh Observation Window on `restore-retired`)
// ============================================================================

test("P3-8: Red-team R1 (H3, H4, M5, M9) — debounces multi-block note saves to 1 override, ignores user-block edits & unapplied rules, prevents Bot Forget resurrection of retired targets, tracks 2PC /resume telemetry while ignoring non-human turns, and grants fresh aging window on restore-retired", async () => {
  const dataDir = makeTempDir("silan-p3-8-rt2-");
  const ADMIN_TOK = "tok_p3_8_admin_123456";
  const BOT_TOK = "tok_p3_8_bot_123456";
  const clock = makeFixedClock();
  let boundSpaceId = "";
  let trigger2PcPauseNextTurn = false;
  let knobReplayCallIdx = 0;

  const model = fauxProvider({
    api: "openai-responses",
    provider: "faux-p3-8",
    models: [
      {
        id: "p3-8-v1",
        name: "P3-8 V1",
        contextWindow: 128_000,
        maxTokens: 4096,
        reasoning: false,
        cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
      },
    ],
  });
  model.setResponses(
    Array.from({ length: 180 }, () => (ctx: Context) => {
      const { fullText, userText } = extractContextFullText(ctx);
      const lastMsg = ctx.messages[ctx.messages.length - 1];
      if (trigger2PcPauseNextTurn && lastMsg?.role !== "toolResult") {
        trigger2PcPauseNextTurn = false;
        return fauxAssistantMessage(
          [
            fauxToolCall(
              "request_confirmation",
              { summary: "请确认是否发送本周排班通知" },
              { id: "tc_confirm_p38" },
            ),
          ],
          { stopReason: "toolUse" },
        );
      }
      if (userText.includes("_ADJ_PROMPT")) return fauxAssistantMessage([fauxText("ADJ_CLEAN_OK")]);
      if (userText.includes("SCOPED_RARE_HOLDOUT")) return fauxAssistantMessage([fauxText("RARE_NEUTRAL_OK")]);
      if (userText.includes("BOT_REJECT_ORIGIN")) return fauxAssistantMessage([fauxText("STILL_BROKEN")]);
      if (userText.includes("RARE_ORIGIN")) {
        return fauxAssistantMessage([fauxText(fullText.includes("rare:doc77") ? "P38_RARE_OK" : "P38_BASE_MISS")]);
      }
      if (userText.includes("wide_r2_")) {
        return fauxAssistantMessage([fauxText(fullText.includes("第二版规范") ? "P38_R2_OK" : "P38_R1_ONLY")]);
      }
      if (userText.includes("wide_")) {
        return fauxAssistantMessage([fauxText(fullText.includes("全局排班草稿基础条款") ? "P38_WIDE_OK" : "P38_BASE_MISS")]);
      }
      if (userText.includes("r2_keep_")) {
        return fauxAssistantMessage([fauxText(fullText.includes("空间原规则 A") ? "P38_KEEP_OK" : "P38_BASE_MISS")]);
      }
      if (userText.includes("r2_bsup_")) {
        return fauxAssistantMessage([fauxText(fullText.includes("Bot 替代规则 B") ? "P38_BSUP_OK" : "P38_BASE_MISS")]);
      }
      if (userText.includes("k_steps_") || userText.includes("k_def_") || userText.includes("k_max_")) {
        knobReplayCallIdx += 1;
        return fauxAssistantMessage([fauxText(knobReplayCallIdx % 2 === 0 ? "P38_KNOB_OK" : "P38_BASE_MISS")]);
      }
      return fauxAssistantMessage([fauxText("P38_OK")]);
    }),
  );
  const models = createModels();
  models.setProvider(model.provider);

  const daemon = await createDaemon({
    dataDir,
    host: "127.0.0.1",
    port: 0,
    clock,
    models,
    defaultModel: { provider: model.provider.id, modelId: "p3-8-v1" },
    authToken: ADMIN_TOK,
    authenticator: (req) => {
      const h = req.authorization ?? "";
      if (h === `Bearer ${ADMIN_TOK}`) return { ok: true, principal: "human:owner", isHuman: true };
      if (h === `Bearer ${BOT_TOK}`) return { ok: true, principal: "bot:worker", isHuman: false, spaceId: boundSpaceId };
      return { ok: false, reason: "unauthorized" };
    },
    disableExternalHarnesses: true,
    watchS2Assets: false,
  });

  try {
    const sp = (
      await apiJson<{ space: { id: string; compartmentId: string } }>(daemon.url, ADMIN_TOK, "POST", "/api/spaces", {
        name: "P3-8 Hardening Space",
      })
    ).data.space;
    boundSpaceId = sp.id;

    const appliedTid = "playbook_clause:ops:wide_rule";
    const scopedTid = "playbook_clause:ops:rare_only_rule";

    // Promote `appliedTid` (`space_wide`) and `scopedTid` (`target_scoped` on `rare:doc77`)
    const subWide = (
      await apiJson<{ proposal: SeamsEvolutionProposal }>(daemon.url, ADMIN_TOK, "POST", `/api/spaces/${sp.id}/seams/proposals`, {
        originTaskIds: ["wide_origin"],
        patches: [{ kind: "playbook_clause", targetId: appliedTid, slug: "ops", clauseKey: "wide_rule", clauseText: "全局排班草稿基础条款。" }],
        rationale: "Wide rule",
      })
    ).data.proposal;
    assert.equal((await apiJson(daemon.url, ADMIN_TOK, "POST", `/api/spaces/${sp.id}/seams/proposals/${subWide.id}/replay`, { tasks: makePassingThreeTaskSuite("wide", "P38_WIDE_OK") })).status, 200);
    assert.equal((await apiJson(daemon.url, ADMIN_TOK, "POST", `/api/spaces/${sp.id}/seams/proposals/${subWide.id}/promote`, {})).status, 200);

    const subScoped = (
      await apiJson<{ proposal: SeamsEvolutionProposal }>(daemon.url, ADMIN_TOK, "POST", `/api/spaces/${sp.id}/seams/proposals`, {
        originTaskIds: ["rare_origin"],
        patches: [{ kind: "playbook_clause", targetId: scopedTid, slug: "ops", clauseKey: "rare_only_rule", clauseText: "仅针对 rare:doc77 的专项格式。" }],
        rationale: "Rare scoped rule",
      })
    ).data.proposal;
    assert.equal(
      (
        await apiJson(daemon.url, ADMIN_TOK, "POST", `/api/spaces/${sp.id}/seams/proposals/${subScoped.id}/replay`, {
          tasks: [
            { taskId: "rare_origin", role: "origin_failed", profile: "rare", temporalSlice: "general", targetRef: "rare:doc77", prompt: "RARE_ORIGIN", expectedDraftMustInclude: ["P38_RARE_OK"], expectedDraftMustExclude: [], expectedToolCalls: [], maxAllowedInterventions: 0 },
            { taskId: "rare_adj", role: "adjacent_healthy", profile: "adj", temporalSlice: "general", targetRef: "daily:1", prompt: "RARE_ADJ_PROMPT", expectedDraftMustInclude: ["ADJ_CLEAN_OK"], expectedDraftMustExclude: [], expectedToolCalls: [], maxAllowedInterventions: 0 },
            { taskId: "SCOPED_RARE_HOLDOUT", role: "holdout_transfer", profile: "rare", temporalSlice: "other", targetRef: "rare:doc88", prompt: "SCOPED_RARE_HOLDOUT", expectedDraftMustInclude: ["RARE_NEUTRAL_OK"], expectedDraftMustExclude: [], expectedToolCalls: [], maxAllowedInterventions: 0 },
          ],
        })
      ).status,
      200,
    );
    assert.equal((await apiJson(daemon.url, ADMIN_TOK, "POST", `/api/spaces/${sp.id}/seams/proposals/${subScoped.id}/promote`, {})).status, 200);

    // 1. M5: Non-human (`BOT_TOK`, `isHuman: false`) `/api/runtime/turn` MUST NOT increment `appliedTurns`!
    const botTurn = await apiJson(daemon.url, BOT_TOK, "POST", "/api/runtime/turn", {
      spaceId: sp.id,
      conversationId: "conv_bot_nonhuman",
      prompt: "非人类主体触发回合不应污染人类效用遥测。",
    });
    assert.equal(botTurn.status, 200);
    assert.equal(daemon.seamsStore.getRevisionTelemetry(sp.id, appliedTid, 1)?.appliedTurns, 0);

    // M5: Human 2PC turn suspends on `request_confirmation` (`appliedTurns` still 0 while suspended),
    // then `POST /api/spaces/:id/s2/fibers/:fiberId/resume { approved: true, continueRun: true }` completes and records `appliedTurns = 1`!
    trigger2PcPauseNextTurn = true;
    const pausedTurn = await apiJson<{ suspendedFiberId: string | null }>(daemon.url, ADMIN_TOK, "POST", "/api/runtime/turn", {
      spaceId: sp.id,
      conversationId: "conv_human_2pc",
      explicitWeight: "heavyweight",
      prompt: "起草并确认本周排班通知。",
    });
    assert.equal(pausedTurn.status, 200);
    assert.ok(pausedTurn.data.suspendedFiberId);
    assert.equal(daemon.seamsStore.getRevisionTelemetry(sp.id, appliedTid, 1)?.appliedTurns, 0, "Suspended turn must not settle telemetry prematurely");

    const resumedTurn = await apiJson<{ status: string }>(
      daemon.url,
      ADMIN_TOK,
      "POST",
      `/api/spaces/${sp.id}/s2/fibers/${pausedTurn.data.suspendedFiberId}/resume`,
      { approved: true, continueRun: true },
    );
    assert.equal(resumedTurn.status, 200);
    assert.equal(
      daemon.seamsStore.getRevisionTelemetry(sp.id, appliedTid, 1)?.appliedTurns,
      1,
      "M5: Completed human 2PC /resume turn must increment appliedTurns",
    );
    assert.equal(daemon.seamsStore.getRevisionTelemetry(sp.id, scopedTid, 1)?.consecutiveUnappliedTurns, 1);

    // Also apply `scopedTid` once via `recordTurnTelemetry` and then run 1 general turn so `scopedTid` has `appliedTurns=1, consecutiveUnappliedTurns=1`
    daemon.seamsStore.recordTurnTelemetry({
      spaceId: sp.id,
      compartmentId: sp.compartmentId,
      appliedRevisions: [
        { targetId: appliedTid, revision: 1 },
        { targetId: scopedTid, revision: 1 },
      ],
      inputTokens: 100,
      outputTokens: 50,
    });
    await apiJson(daemon.url, ADMIN_TOK, "POST", "/api/runtime/turn", {
      spaceId: sp.id,
      conversationId: "conv_human_general",
      prompt: "普通回合仅命中全局条款。",
    });
    assert.equal(daemon.seamsStore.getRevisionTelemetry(sp.id, appliedTid, 1)?.appliedTurns, 3);
    assert.equal(daemon.seamsStore.getRevisionTelemetry(sp.id, scopedTid, 1)?.appliedTurns, 1);
    assert.equal(daemon.seamsStore.getRevisionTelemetry(sp.id, scopedTid, 1)?.consecutiveUnappliedTurns, 1);

    // 2. H3: Editing ONLY a `user`-authored block (even with B2 preference cues) charges ZERO SEAMS overrides!
    const userNote = daemon.noteStore.createNote({
      spaceId: sp.id,
      compartmentId: sp.compartmentId,
      title: "User Own Note",
      author: "user",
      actorId: "human:owner",
      blocks: [{ id: "blk_u1", kind: "paragraph", content: "我最初的草稿内容。", author: "user" }],
    });
    assert.equal(
      (
        await apiJson(daemon.url, ADMIN_TOK, "POST", `/api/notes/${userNote.id}/edits`, {
          baseRevision: userNote.revision,
          operations: [{ op: "update", blockId: "blk_u1", content: "以后我个人习惯全部改用紧凑列表排版。" }],
        })
      ).status,
      200,
    );
    await new Promise((r) => setImmediate(r));
    assert.equal(daemon.seamsStore.getRevisionTelemetry(sp.id, appliedTid, 1)?.userOverrideCount, 0, "H3: editing user-owned block must not charge SEAMS override");

    // H3: Single note save overriding 3 AI-authored blocks at once charges AT MOST 1 override on `appliedTid` (NOT 3!),
    // AND charges 0 overrides on `scopedTid` (`consecutiveUnappliedTurns === 1 > 0`), AND a second note edit on the SAME turn does NOT double-charge!
    const multiAiNote = daemon.noteStore.createNote({
      spaceId: sp.id,
      compartmentId: sp.compartmentId,
      title: "Multi Block AI Draft",
      author: "silan",
      actorId: "silan",
      blocks: [
        { id: "ai_b1", kind: "paragraph", content: "AI block 1", author: "silan" },
        { id: "ai_b2", kind: "paragraph", content: "AI block 2", author: "silan" },
        { id: "ai_b3", kind: "paragraph", content: "AI block 3", author: "silan" },
      ],
    });
    assert.equal(
      (
        await apiJson(daemon.url, ADMIN_TOK, "POST", `/api/notes/${multiAiNote.id}/edits`, {
          baseRevision: multiAiNote.revision,
          operations: [
            { op: "update", blockId: "ai_b1", content: "Human rewrite 1" },
            { op: "update", blockId: "ai_b2", content: "Human rewrite 2" },
            { op: "update", blockId: "ai_b3", content: "Human rewrite 3" },
          ],
        })
      ).status,
      200,
    );
    await new Promise((r) => setImmediate(r));
    assert.equal(daemon.seamsStore.getRevisionTelemetry(sp.id, appliedTid, 1)?.userOverrideCount, 1, "H3: 3-block save must count as 1 override");
    assert.equal(daemon.seamsStore.getRevisionTelemetry(sp.id, appliedTid, 1)?.consecutiveOverrideCount, 1);
    assert.equal(daemon.seamsStore.getRevisionTelemetry(sp.id, scopedTid, 1)?.userOverrideCount, 0, "H3: unapplied revision on latest turn must not be charged");

    const secondSameTurnNote = daemon.noteStore.createNote({
      spaceId: sp.id,
      compartmentId: sp.compartmentId,
      title: "Second Same-Turn Note",
      author: "silan",
      actorId: "silan",
      blocks: [{ id: "ai_s1", kind: "paragraph", content: "AI extra block", author: "silan" }],
    });
    assert.equal(
      (
        await apiJson(daemon.url, ADMIN_TOK, "POST", `/api/notes/${secondSameTurnNote.id}/edits`, {
          baseRevision: secondSameTurnNote.revision,
          operations: [{ op: "update", blockId: "ai_s1", content: "Human second edit before next turn" }],
        })
      ).status,
      200,
    );
    await new Promise((r) => setImmediate(r));
    assert.equal(daemon.seamsStore.getRevisionTelemetry(sp.id, appliedTid, 1)?.consecutiveOverrideCount, 1, "H3: duplicate passive override on same turn must not double-charge");

    // 3. M9 & H4: Upgrade `appliedTid` to `r2` (so `r1` is `superseded`), advance clock 20 days, accumulate overrides, retire `r2`,
    //    test M9 (`restore-retired` grants fresh observation window so immediate `reconcile-aging` keeps it active!),
    //    then retire `r2` again and test H4 (Bot with only a rejected proposal on `appliedTid` is forgotten -> `r1` MUST NOT resurrect)!
    await apiJson(daemon.url, ADMIN_TOK, "POST", `/api/spaces/${sp.id}/seams/reconcile-correction`, {
      targetIds: [appliedTid],
      keepCurrentActive: true,
    });
    const subWideR2 = (
      await apiJson<{ proposal: SeamsEvolutionProposal }>(daemon.url, ADMIN_TOK, "POST", `/api/spaces/${sp.id}/seams/proposals`, {
        originTaskIds: ["wide_r2_origin"],
        patches: [{ kind: "playbook_clause", targetId: appliedTid, slug: "ops", clauseKey: "wide_rule", clauseText: "全局排班草稿第二版规范。" }],
        rationale: "Wide rule r2",
      })
    ).data.proposal;
    assert.equal((await apiJson(daemon.url, ADMIN_TOK, "POST", `/api/spaces/${sp.id}/seams/proposals/${subWideR2.id}/replay`, { tasks: makePassingThreeTaskSuite("wide_r2", "P38_R2_OK") })).status, 200);
    assert.equal((await apiJson(daemon.url, ADMIN_TOK, "POST", `/api/spaces/${sp.id}/seams/proposals/${subWideR2.id}/promote`, {})).status, 200);

    clock.advanceMs(20 * 86_400_000);
    await apiJson(daemon.url, ADMIN_TOK, "POST", `/api/spaces/${sp.id}/seams/reconcile-correction`, { targetIds: [appliedTid], keepCurrentActive: true });
    await apiJson(daemon.url, ADMIN_TOK, "POST", `/api/spaces/${sp.id}/seams/reconcile-correction`, { targetIds: [appliedTid], keepCurrentActive: true });
    const retiredFirst = await apiJson<{ retiredRevisions: SeamsActiveRevision[] }>(
      daemon.url,
      ADMIN_TOK,
      "POST",
      `/api/spaces/${sp.id}/seams/reconcile-aging`,
      { dryRun: false },
    );
    assert.ok(retiredFirst.data.retiredRevisions.some((r) => r.targetId === appliedTid && r.revision === 2));

    // M9: Restore `appliedTid@r2` and IMMEDIATELY run `reconcile-aging { dryRun: false }` -> MUST stay `active` & `healthy`!
    const restoredM9 = await apiJson<{ revision: SeamsActiveRevision; telemetry: SeamsRevisionTelemetry }>(
      daemon.url,
      ADMIN_TOK,
      "POST",
      `/api/spaces/${sp.id}/seams/revisions/${encodeURIComponent(appliedTid)}/restore-retired`,
      {},
    );
    assert.equal(restoredM9.status, 200);
    assert.equal(restoredM9.data.telemetry.appliedTurns, 0);
    assert.equal(restoredM9.data.telemetry.userOverrideCount, 0);
    assert.equal(restoredM9.data.telemetry.lastAppliedAtMs, clock.wallNowMs());
    assert.ok(restoredM9.data.telemetry.baselineInputTokensAvg > 0, "M9: baseline token averages must be preserved");

    const immediateAging = await apiJson<{ retiredRevisions: SeamsActiveRevision[]; verdicts: SeamsRevisionHealthVerdict[] }>(
      daemon.url,
      ADMIN_TOK,
      "POST",
      `/api/spaces/${sp.id}/seams/reconcile-aging`,
      { dryRun: false },
    );
    assert.equal(immediateAging.status, 200);
    assert.equal(immediateAging.data.retiredRevisions.length, 0, "M9: freshly restored revision must not immediately re-retire");
    assert.equal(immediateAging.data.verdicts.find((v) => v.targetId === appliedTid)?.status, "healthy");

    // Retire `appliedTid@r2` again so `appliedTid` has NO active revision (`r1` is `superseded`, `r2` is `retired`)
    await apiJson(daemon.url, ADMIN_TOK, "POST", `/api/spaces/${sp.id}/seams/reconcile-correction`, { targetIds: [appliedTid], keepCurrentActive: true });
    await apiJson(daemon.url, ADMIN_TOK, "POST", `/api/spaces/${sp.id}/seams/reconcile-correction`, { targetIds: [appliedTid], keepCurrentActive: true });
    await apiJson(daemon.url, ADMIN_TOK, "POST", `/api/spaces/${sp.id}/seams/reconcile-aging`, { dryRun: false });
    assert.equal(daemon.seamsStore.getActiveRevisionForTarget(sp.id, appliedTid), null);

    // H4: Bot submits a proposal on `appliedTid` that FAILS replay (`rejected`), then Bot is forgotten -> `appliedTid@r1` MUST NOT resurrect!
    const transientBot = (
      await apiJson<{ bot: { id: string; compartmentId: string } }>(daemon.url, ADMIN_TOK, "POST", "/api/bots", {
        name: "Transient Rejected Bot",
        handle: "transient-rej-bot",
        personaPrompt: "Submits one rejected proposal",
      })
    ).data.bot;
    await apiJson(daemon.url, ADMIN_TOK, "POST", `/api/spaces/${sp.id}/bots`, { botId: transientBot.id });

    const botFailProp = (
      await apiJson<{ proposal: SeamsEvolutionProposal }>(daemon.url, ADMIN_TOK, "POST", `/api/spaces/${sp.id}/seams/proposals`, {
        originTaskIds: ["BOT_REJECT_ORIGIN"],
        contributorBotIds: [transientBot.id],
        patches: [{ kind: "playbook_clause", targetId: appliedTid, slug: "ops", clauseKey: "wide_rule", clauseText: "Bot 失败提案文本。" }],
        rationale: "Bot rejected proposal",
      })
    ).data.proposal;
    const botFailReplay = await apiJson(daemon.url, ADMIN_TOK, "POST", `/api/spaces/${sp.id}/seams/proposals/${botFailProp.id}/replay`, {
      tasks: [
        { taskId: "BOT_REJECT_ORIGIN", role: "origin_failed", profile: "ops", temporalSlice: "general", prompt: "BOT_REJECT_ORIGIN", expectedDraftMustInclude: ["NEVER_MATCHED_MARKER"], expectedDraftMustExclude: [], expectedToolCalls: [], maxAllowedInterventions: 0 },
        { taskId: "bot_rej_adj", role: "adjacent_healthy", profile: "adj", temporalSlice: "general", prompt: "BOT_REJ_ADJ_PROMPT", expectedDraftMustInclude: ["ADJ_CLEAN_OK"], expectedDraftMustExclude: [], expectedToolCalls: [], maxAllowedInterventions: 0 },
        { taskId: "bot_rej_hold", role: "holdout_transfer", profile: "ops", temporalSlice: "general", prompt: "BOT_REJ_HOLD", expectedDraftMustInclude: ["P38_OK"], expectedDraftMustExclude: [], expectedToolCalls: [], maxAllowedInterventions: 0 },
      ],
    });
    assert.equal(botFailReplay.status, 422);

    const shredTransientBot = await apiJson(
      daemon.url,
      ADMIN_TOK,
      "POST",
      `/api/compartments/${encodeURIComponent(transientBot.compartmentId)}/shred`,
      {},
    );
    assert.equal(shredTransientBot.status, 200);
    assert.equal(
      daemon.seamsStore.getActiveRevisionForTarget(sp.id, appliedTid),
      null,
      "H4: Forgetting a Bot that only authored rejected/pending proposals must NEVER resurrect Space's retired/superseded old revision",
    );

    // R2-H4 Residual: Cross-target Bot supersession where the Bot's own revision was ALREADY retired prior to Bot Forget ->
    // Forgetting that Bot MUST scrub `supersededByProposalId` (0-byte Forget) WITHOUT falsely resurrecting the superseded Space target!
    const spaceKeepTid = "playbook_clause:ops:r2_space_keep";
    const botSupTid = "playbook_clause:ops:r2_bot_sup";
    const subSpaceKeep = (
      await apiJson<{ proposal: SeamsEvolutionProposal }>(daemon.url, ADMIN_TOK, "POST", `/api/spaces/${sp.id}/seams/proposals`, {
        originTaskIds: ["r2_keep_origin"],
        patches: [{ kind: "playbook_clause", targetId: spaceKeepTid, slug: "ops", clauseKey: "r2_space_keep", clauseText: "空间原规则 A。" }],
        rationale: "Space rule A",
      })
    ).data.proposal;
    assert.equal((await apiJson(daemon.url, ADMIN_TOK, "POST", `/api/spaces/${sp.id}/seams/proposals/${subSpaceKeep.id}/replay`, { tasks: makePassingThreeTaskSuite("r2_keep", "P38_KEEP_OK") })).status, 200);
    assert.equal((await apiJson(daemon.url, ADMIN_TOK, "POST", `/api/spaces/${sp.id}/seams/proposals/${subSpaceKeep.id}/promote`, {})).status, 200);

    const retiredBot = (
      await apiJson<{ bot: { id: string; compartmentId: string } }>(daemon.url, ADMIN_TOK, "POST", "/api/bots", {
        name: "Retired Superseding Bot",
        handle: "retired-sup-bot",
        personaPrompt: "Supersedes then retires",
      })
    ).data.bot;
    await apiJson(daemon.url, ADMIN_TOK, "POST", `/api/spaces/${sp.id}/bots`, { botId: retiredBot.id });

    const subBotSup = (
      await apiJson<{ proposal: SeamsEvolutionProposal }>(daemon.url, ADMIN_TOK, "POST", `/api/spaces/${sp.id}/seams/proposals`, {
        originTaskIds: ["r2_bsup_origin"],
        contributorBotIds: [retiredBot.id],
        supersedesTargetIds: [spaceKeepTid],
        patches: [{ kind: "playbook_clause", targetId: botSupTid, slug: "ops", clauseKey: "r2_bot_sup", clauseText: "Bot 替代规则 B。" }],
        rationale: "Bot supersedes A with B",
      })
    ).data.proposal;
    assert.equal((await apiJson(daemon.url, ADMIN_TOK, "POST", `/api/spaces/${sp.id}/seams/proposals/${subBotSup.id}/replay`, { tasks: makePassingThreeTaskSuite("r2_bsup", "P38_BSUP_OK") })).status, 200);
    assert.equal((await apiJson(daemon.url, ADMIN_TOK, "POST", `/api/spaces/${sp.id}/seams/proposals/${subBotSup.id}/promote`, {})).status, 200);
    assert.equal(daemon.seamsStore.getActiveRevisionForTarget(sp.id, spaceKeepTid), null);

    // Retire Bot's `botSupTid@r1` BEFORE Bot Forget (now neither `spaceKeepTid` nor `botSupTid` is active)
    await apiJson(daemon.url, ADMIN_TOK, "POST", `/api/spaces/${sp.id}/seams/reconcile-correction`, { targetIds: [botSupTid], keepCurrentActive: true });
    await apiJson(daemon.url, ADMIN_TOK, "POST", `/api/spaces/${sp.id}/seams/reconcile-correction`, { targetIds: [botSupTid], keepCurrentActive: true });
    assert.equal((await apiJson(daemon.url, ADMIN_TOK, "POST", `/api/spaces/${sp.id}/seams/reconcile-aging`, { dryRun: false })).status, 200);
    assert.equal(daemon.seamsStore.getActiveRevisionForTarget(sp.id, botSupTid), null);
    assert.equal(daemon.seamsStore.getActiveRevisionForTarget(sp.id, spaceKeepTid), null);

    assert.equal(
      (await apiJson(daemon.url, ADMIN_TOK, "POST", `/api/compartments/${encodeURIComponent(retiredBot.compartmentId)}/shred`, {})).status,
      200,
    );
    assert.equal(
      daemon.seamsStore.getActiveRevisionForTarget(sp.id, spaceKeepTid),
      null,
      "R2-H4: Forgetting a Bot whose superseding revision was ALREADY retired must NOT resurrect Space's superseded target",
    );
    const scrubbedA = daemon.seamsStore.listRevisionHistory(sp.id, spaceKeepTid)[0];
    assert.equal(scrubbedA?.supersededByProposalId, null, "R2-H4: supersededByProposalId must still be scrubbed to null for 0-byte Forget");

    // R2-M2: Multi-knob below-default pair (`docReadDefaultLines=50` + `docReadMaxLines=80`) coexisting with a 3rd knob (`loop.maxToolSteps=20`)
    // MUST promote cleanly (zero false-positive 409) & report `blocking=false` in `/governance`, while superseding `docReadDefaultLines` MUST block (`hard_conflict`)!
    const knobSteps = "soft_policy_knob:loop.maxToolSteps";
    const knobDef = "soft_policy_knob:tools.docReadDefaultLines";
    const knobMax = "soft_policy_knob:tools.docReadMaxLines";
    for (const [tid, knobKey, value, tag] of [
      [knobSteps, "loop.maxToolSteps", 20, "k_steps"],
      [knobDef, "tools.docReadDefaultLines", 50, "k_def"],
      [knobMax, "tools.docReadMaxLines", 80, "k_max"],
    ] as const) {
      const subK = (
        await apiJson<{ proposal: SeamsEvolutionProposal }>(daemon.url, ADMIN_TOK, "POST", `/api/spaces/${sp.id}/seams/proposals`, {
          originTaskIds: [`${tag}_origin`],
          patches: [{ kind: "soft_policy_knob", targetId: tid, knobKey, value }],
          rationale: `Set ${knobKey}=${value}`,
        })
      ).data.proposal;
      assert.equal(
        (await apiJson(daemon.url, ADMIN_TOK, "POST", `/api/spaces/${sp.id}/seams/proposals/${subK.id}/replay`, { tasks: makePassingThreeTaskSuite(tag, "P38_KNOB_OK") })).status,
        200,
      );
      const promK = await apiJson(daemon.url, ADMIN_TOK, "POST", `/api/spaces/${sp.id}/seams/proposals/${subK.id}/promote`, {});
      assert.equal(promK.status, 200, `R2-M2: promoting valid multi-knob ${knobKey}=${value} must succeed without false-positive 409`);
    }
    const govMultiKnob = await apiJson<{ conflictMatrix: { blocking: boolean } }>(
      daemon.url,
      ADMIN_TOK,
      "GET",
      `/api/spaces/${sp.id}/seams/governance`,
    );
    assert.equal(govMultiKnob.status, 200);
    assert.equal(govMultiKnob.data.conflictMatrix.blocking, false, "R2-M2: valid multi-knob set must have blocking=false in /governance");

    // Superseding `docReadDefaultLines=50` while `docReadMaxLines=80` remains active reverts default lines to 120 > 80 ->
    // MUST block at BOTH `POST /seams/proposals` (`conflictReport.blocking === true`) AND `validateSeamsProposerOutput` (`unresolved_component_conflict`)!
    const liveActiveKnobs = daemon.seamsStore.listActiveRevisions(sp.id);
    const brokenSupCheck = analyzeSeamsCandidateConflicts({
      candidatePatches: [{ kind: "playbook_clause", targetId: "playbook_clause:ops:r2_break_sup", slug: "ops", clauseKey: "r2_break_sup", clauseText: "无关条款。" }],
      activeRevisions: liveActiveKnobs,
      supersedesTargetIds: [knobDef],
    });
    assert.equal(brokenSupCheck.blocking, true, "R2-M2: superseding docReadDefaultLines=50 while docReadMaxLines=80 remains active must block");
    assert.equal(brokenSupCheck.conflicts.some((c) => c.severity === "hard_conflict"), true);

    const brokenSupProp = await apiJson<{ proposal: SeamsEvolutionProposal; conflictReport: SeamsConflictReport }>(
      daemon.url,
      ADMIN_TOK,
      "POST",
      `/api/spaces/${sp.id}/seams/proposals`,
      {
        originTaskIds: ["r3_break_sup_origin"],
        supersedesTargetIds: [knobDef],
        patches: [{ kind: "playbook_clause", targetId: "playbook_clause:ops:r2_break_sup", slug: "ops", clauseKey: "r2_break_sup", clauseText: "无关条款。" }],
        rationale: "Attempts to supersede docReadDefaultLines while docReadMaxLines=80 remains active",
      },
    );
    assert.equal(brokenSupProp.status, 201);
    assert.equal(brokenSupProp.data.conflictReport.blocking, true, "R3-M2: POST /seams/proposals must report blocking=true for broken knob supersession");
    assert.equal(brokenSupProp.data.conflictReport.conflicts.some((c) => c.severity === "hard_conflict"), true);

    const brokenSupDraft = validateSeamsProposerOutput({
      rawText: JSON.stringify({
        rationale: "Supersede docReadDefaultLines",
        supersedesTargetIds: [knobDef],
        patches: [{ kind: "playbook_clause", targetId: "playbook_clause:ops:r2_break_sup", slug: "ops", clauseKey: "r2_break_sup", clauseText: "无关条款。" }],
      }),
      editableTargetIds: ["playbook_clause:ops:r2_break_sup"],
      activeRevisions: liveActiveKnobs,
      effectivePolicy: materializeSeamsPatchesInMemory({ patches: liveActiveKnobs.map((r) => r.patch) }).policy,
    });
    assert.equal(brokenSupDraft.ok, false, "R3-M2: validateSeamsProposerOutput must reject broken knob supersession");
    assert.equal(
      brokenSupDraft.issues.some((i) => i.code === "unresolved_component_conflict"),
      true,
      "R3-M2: rejection must carry unresolved_component_conflict",
    );
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
