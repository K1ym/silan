// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  ContractDriftAlert, FederationIdentityCard, FederationPeer, IncomingClaim,
  PlanRun, PlaybookDefinitionV2, PlaybookEvolutionProposal, PlaybookRunV2,
  ProactiveTriggerConfig, SeamsActiveRevision, SeamsEvolutionProposal,
  SeamsProposerResult, SeamsRevisionHealthVerdict, SeamsRevisionTelemetry,
  SeamsTargetControlState, SeamsThreeTaskReplayReport, Space,
} from "@silan/contracts";
import { PlaybooksRecipesPanel } from "../src/views/PlaybooksRecipesPanel.tsx";
import { ProactivePlansPanel } from "../src/views/ProactivePlansPanel.tsx";
import { SeamsEvolutionPanel } from "../src/views/SeamsEvolutionPanel.tsx";
import { SpaceGovernanceDrawers } from "../src/views/SpaceGovernanceDrawers.tsx";
import { automationApi, type SeamsGovernanceReportResponse } from "../src/transport/automation-api.ts";

const SAMPLE_SPACE: Space = {
  id: "sp_alpha", name: "研究与写作", compartmentId: "cmp_sp_alpha", description: "日常研究空间",
  spaceKind: "personal", isCodeSpace: false, tags: ["research"], status: "active",
  lifecycleState: "active", archivedAtMs: null, mountedFolders: [],
  createdAtMs: 1_700_000_000_000, updatedAtMs: 1_700_000_000_000,
};
const SHA_A = "a".repeat(64);
const SHA_B = "b".repeat(64);
const SAMPLE_PUB_PEM = "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEA1234567890abcdef1234567890abcdef1234567890ab=\n-----END PUBLIC KEY-----";

interface RecordedCall { readonly method: string; readonly url: string; readonly body: unknown; }

const jsonResponse = (payload: unknown, status = 200): Response =>
  new Response(JSON.stringify(payload), { status, headers: { "Content-Type": "application/json" } });

const reqInfo = (input: RequestInfo | URL, init?: RequestInit): RecordedCall => ({
  method: (init?.method ?? "GET").toUpperCase(),
  url: typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url,
  body: init?.body ? JSON.parse(String(init.body)) : undefined,
});

function makeTaskOutcome(passed: boolean) {
  return {
    passed, draftText: passed ? "candidate" : "baseline", stagedDraftDiffs: [], toolCalls: [],
    loadedTargetIds: [], adoptedTargetIds: [], interventions: passed ? 0 : 1,
    externalSideEffects: 0 as const, privilegeEscalated: false as const,
    inputTokens: 10, outputTokens: 10, costUsd: 0.001, failureReasons: [],
  };
}

function makeReplayReport(passed: boolean): SeamsThreeTaskReplayReport {
  return {
    passed, verificationStatus: passed ? "verified_behavioral_replay" : "failed_behavioral_replay",
    evidenceLine: passed ? "3-task replay PASS: fixes=2 breaks=0 NFR=0%" : "3-task replay BLOCKED: breaks=1",
    provider: "openai", modelId: "gpt-5.4", maxCostUsd: 1, permissionDigestSha256: SHA_A,
    fixes: passed ? 2 : 0, breaks: passed ? 0 : 1, negativeFlipRate: passed ? 0 : 0.33,
    netGain: passed ? 2 : -1, holdoutGain: passed, adoptedTargetIds: ["prompt_template:rewriteAssist"],
    baselineTotalInterventions: 2, candidateTotalInterventions: passed ? 0 : 2,
    interventionDelta: passed ? -2 : 0, extraInputTokens: 120, extraOutputTokens: 60,
    extraCostUsd: 0.002, totalVerificationCostUsd: 0.0042,
    reuseScope: { level: "space_wide", scopeNarrowed: false, narrowReason: null, allowedProfiles: [], allowedTargetRefs: [], verifiedModels: [{ provider: "openai", modelId: "gpt-5.4" }], degradedModels: [] },
    violationCodes: passed ? [] : ["adjacent_regression_break"],
    taskComparisons: [
      { taskId: "task_origin_1", role: "origin_failed", profile: "general", temporalSlice: "general", targetRef: null, baseline: makeTaskOutcome(false), candidate: makeTaskOutcome(passed), fixed: passed, broken: false, interventionDelta: -1, extraCostUsd: 0 },
      { taskId: "task_adjacent_1", role: "adjacent_healthy", profile: "general", temporalSlice: "general", targetRef: null, baseline: makeTaskOutcome(true), candidate: makeTaskOutcome(passed), fixed: false, broken: !passed, interventionDelta: 0, extraCostUsd: 0 },
      { taskId: "task_holdout_1", role: "holdout_transfer", profile: "general", temporalSlice: "general", targetRef: null, baseline: makeTaskOutcome(false), candidate: makeTaskOutcome(passed), fixed: passed, broken: false, interventionDelta: -1, extraCostUsd: 0 },
    ],
    shadowAuditExecuted: true, shadowRecordId: "shadow_1", evaluatedAtMs: 1_700_000_200_000,
  };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("PlaybooksRecipesPanel", () => {
  it("supports Playbook V2 create, run, signoff, version rollback, evolution proposal & resolve", async () => {
    const calls: RecordedCall[] = [];
    const pbV2: PlaybookDefinitionV2 = {
      id: "pbv2_02", spaceId: "sp_alpha", compartmentId: "cmp_sp_alpha", slug: "weekly-review",
      version: 2, status: "published", name: "周报核验流程", description: "核对周报关键结论并等待人工签核",
      inputs: [], replanHints: [], contributorBotIds: [], createdAtMs: 1_700_000_100_000, updatedAtMs: 1_700_000_200_000,
      steps: [{ id: "step_1", title: "汇总事实清单", description: "整理本周材料", actionKind: "inspect", effectClass: "pure_read", executorBinding: "deterministic", botId: null, requiredInputs: [], dependsOn: [] }],
      acceptancePredicates: [{ id: "pred_signoff", kind: "human_signoff", label: "人工复核签核", required: true, prompt: "确认摘要准确后签核" }],
    };
    const pbV1: PlaybookDefinitionV2 = { ...pbV2, id: "pbv2_01", version: 1, name: "周报核验流程（初版）" };
    const pendingRun: PlaybookRunV2 = {
      id: "pbrun_01", playbookId: "pbv2_02", playbookVersion: 2, spaceId: "sp_alpha", compartmentId: "cmp_sp_alpha",
      planRunId: "pln_01", status: "awaiting_signoff", inputsDigestSha256: SHA_A, humanActiveMs: 420, interventionCount: 1,
      telemetryEvents: [], deliverableSummary: "已整理 4 条周报核心结论，待签核。", outputRef: {}, contributorBotIds: [],
      createdAtMs: 1_700_000_300_000, completedAtMs: null,
      acceptanceResults: [{ predicateId: "pred_signoff", kind: "human_signoff", passed: false, detail: "Awaiting signoff", isolatedRunId: null, score: 0, evaluatedAtMs: 1_700_000_300_000 }],
    };
    const createdProposal: PlaybookEvolutionProposal = {
      id: "pbprop_01", playbookId: "pbv2_02", spaceId: "sp_alpha", compartmentId: "cmp_sp_alpha", baseVersion: 2,
      status: "pending", evidenceTelemetryIds: ["telem_1234567890abcdef"], rationale: "将步骤 0 收紧为确定性执行以减少人工返工",
      patchOps: [{ op: "tighten_executor_binding", stepIndex: 0, binding: "deterministic" }],
      contributorBotIds: [], publishedVersion: null, createdAtMs: 1_700_000_400_000, resolvedAtMs: null,
    };

    let currentPlaybooks: PlaybookDefinitionV2[] = [pbV2];
    let currentProposals: PlaybookEvolutionProposal[] = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const c = reqInfo(input, init);
      calls.push(c);
      if (c.url === "/api/spaces/sp_alpha/playbooks/v2" && c.method === "GET") return jsonResponse({ playbooks: currentPlaybooks });
      if (c.url === "/api/spaces/sp_alpha/playbooks/v2" && c.method === "POST") {
        const body = c.body as { slug: string; name: string; description: string };
        const created: PlaybookDefinitionV2 = { ...pbV2, id: "pbv2_created", slug: body.slug, name: body.name, description: body.description, version: 1 };
        currentPlaybooks = [created, ...currentPlaybooks];
        return jsonResponse({ playbook: created }, 201);
      }
      if (c.url.includes("/playbooks/v2/pbv2_02/runs") && c.method === "GET") return jsonResponse({ playbookId: "pbv2_02", slug: "weekly-review", runs: [pendingRun] });
      if (c.url.includes("/playbooks/v2/weekly-review/versions") && c.method === "GET") {
        return jsonResponse({
          slug: "weekly-review", activeVersion: 2,
          versions: [
            { id: pbV2.id, slug: pbV2.slug, version: 2, status: "published", name: pbV2.name, isActive: true, createdAtMs: pbV2.createdAtMs, updatedAtMs: pbV2.updatedAtMs, playbook: pbV2 },
            { id: pbV1.id, slug: pbV1.slug, version: 1, status: "published", name: pbV1.name, isActive: false, createdAtMs: pbV1.createdAtMs, updatedAtMs: pbV1.updatedAtMs, playbook: pbV1 },
          ],
        });
      }
      if (c.url === "/api/spaces/sp_alpha/playbooks/v2/pbv2_02" && c.method === "GET") return jsonResponse({ playbook: pbV2, runs: [pendingRun], proposals: currentProposals });
      if (c.url.endsWith("/playbooks/v2/pbv2_02/run") && c.method === "POST") return jsonResponse({ run: pendingRun });
      if (c.url.endsWith("/playbooks/v2/pbv2_02/runs/pbrun_01/signoff") && c.method === "POST") {
        return jsonResponse({ run: { ...pendingRun, status: "completed", acceptanceResults: [{ ...pendingRun.acceptanceResults[0]!, passed: true, detail: "Human signoff recorded" }], completedAtMs: 1_700_000_350_000 } });
      }
      if (c.url.endsWith("/playbooks/v2/weekly-review/rollback") && c.method === "POST") {
        currentPlaybooks = [pbV1];
        return jsonResponse({
          slug: "weekly-review", previousVersion: 2, activeVersion: 1, playbook: pbV1,
          versions: [{ id: pbV1.id, slug: pbV1.slug, version: 1, status: "published", name: pbV1.name, isActive: true, createdAtMs: pbV1.createdAtMs, updatedAtMs: pbV1.updatedAtMs, playbook: pbV1 }],
        });
      }
      if (c.url.endsWith("/propose-evolution") && c.method === "POST") {
        currentProposals = [createdProposal];
        return jsonResponse({
          proposal: createdProposal,
          shadowGate: { passed: true, structuralValid: true, behavioralVerified: true, verificationStatus: "verified_behavioral_replay", evidenceLine: "fixes=2 breaks=0 NFR=0.0%", pairedMetrics: { totalCases: 3, fixes: 2, breaks: 0, negativeFlipRate: 0, netGain: 2 } },
        }, 201);
      }
      if (c.url.endsWith("/proposals/pbprop_01/resolve") && c.method === "POST") {
        const pbV3: PlaybookDefinitionV2 = { ...pbV2, id: "pbv2_03", version: 3 };
        currentPlaybooks = [pbV3];
        return jsonResponse({ proposal: { ...createdProposal, status: "approved", publishedVersion: 3 }, publishedPlaybook: pbV3 });
      }
      return jsonResponse({ runs: [], versions: [], proposals: [] });
    });

    render(<PlaybooksRecipesPanel space={SAMPLE_SPACE} labMode onToast={vi.fn()} />);
    await waitFor(() => {
      expect(screen.getAllByText("周报核验流程").length).toBeGreaterThan(0);
      expect(screen.getByText("已整理 4 条周报核心结论，待签核。")).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "执行" }));
    await waitFor(() => expect(calls.some((c) => c.url === "/api/spaces/sp_alpha/playbooks/v2/pbv2_02/run")).toBe(true));

    fireEvent.click(screen.getByRole("button", { name: "确认人工签核" }));
    await waitFor(() => expect(calls.find((c) => c.url.endsWith("/runs/pbrun_01/signoff"))?.body).toEqual({ approvedPredicateIds: ["pred_signoff"] }));

    fireEvent.click(screen.getByRole("button", { name: "提出演进提案" }));
    await waitFor(() => {
      expect(screen.getByText("影子回归门控通过")).toBeTruthy();
      expect(screen.getByText("将步骤 0 收紧为确定性执行以减少人工返工")).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "批准并发布" }));
    await waitFor(() => expect(calls.find((c) => c.url.endsWith("/proposals/pbprop_01/resolve"))?.body).toEqual({ decision: "approve" }));

    fireEvent.click(screen.getByRole("button", { name: "回滚至 v1" }));
    await waitFor(() => expect(calls.find((c) => c.url.endsWith("/rollback"))?.body).toEqual({ targetVersion: 1 }));

    fireEvent.click(screen.getByRole("button", { name: "新建常用流程" }));
    fireEvent.change(screen.getByLabelText("流程标识"), { target: { value: "memo-check" } });
    fireEvent.change(screen.getByLabelText("流程名称"), { target: { value: "备忘录核对" } });
    fireEvent.change(screen.getByLabelText("流程说明"), { target: { value: "快速核对备忘录事实" } });
    fireEvent.change(screen.getByLabelText("首个步骤标题"), { target: { value: "通读并核验" } });
    fireEvent.click(screen.getByRole("button", { name: "保存并发布流程" }));
    await waitFor(() => expect(calls.some((c) => c.url === "/api/spaces/sp_alpha/playbooks/v2" && c.method === "POST")).toBe(true));
  });

  it("exports space recipe with audit badges, lists starter templates, and imports with fail-safe posture", async () => {
    const calls: RecordedCall[] = [];
    const onSpaceImported = vi.fn();

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const c = reqInfo(input, init);
      calls.push(c);
      if (c.url === "/api/spaces/sp_alpha/playbooks/v2") return jsonResponse({ playbooks: [] });
      if (c.url === "/api/recipes/templates") {
        return jsonResponse({
          templates: [{
            id: "writer-editorial", label: "Editorial & Research Writing", audience: "Writers", summary: "Checklist review.",
            capabilities: { verificationRecipes: [{ id: "rec_1", label: "Citation check", kind: "checklist", assertions: ["Every claim cites source"], requireHardSandbox: true, timeoutMs: 30_000 }], reviewRecipes: [], remoteComputeGates: [] },
          }],
        });
      }
      if (c.url === "/api/spaces/sp_alpha/recipe/export") {
        return jsonResponse({
          recipe: { schemaVersion: 1, name: "研究与写作", description: "导出配方", tags: ["research"], guidance: { instructionFiles: [], starterChecklist: [] }, capabilities: { verificationRecipes: [], reviewRecipes: [] }, playbooks: [], surfaceTemplates: [], proactiveDefaults: { enabled: false, emailReplyEnabled: false, calendarChangeEnabled: false, allowDraftReplies: false, allowMarginNotes: true, routineIntervalMs: 1_800_000, externalConnectorsEnabled: false, mountedFoldersCount: 0 } },
          audit: { scannedByOutboundLeakFirewall: true, strippedHostPathsCount: 2, excludedPrivateData: true },
        });
      }
      if (c.url === "/api/spaces/recipes/import" && c.method === "POST") {
        return jsonResponse({
          space: { ...SAMPLE_SPACE, id: "sp_imported", name: "新研究工作区" },
          importedPlaybooks: [], importedCanvases: [], importedSurfaceCount: 0,
          proactiveTriggers: { enabled: false, emailReplyEnabled: false, calendarChangeEnabled: false, routineIntervalMs: 1_800_000, allowDraftReplies: false, allowMarginNotes: true, maxActionsPerTick: 3 },
          safetyPosture: { externalConnectorsEnabled: false, proactiveTriggersEnabled: false, mountedFoldersCount: 0, importedCredentialsCount: 0, importedMemoriesCount: 0 },
          reviewChecklist: ["所有主动触发器默认关闭"],
        }, 201);
      }
      return jsonResponse({});
    });

    render(<PlaybooksRecipesPanel space={SAMPLE_SPACE} onSpaceImported={onSpaceImported} onToast={vi.fn()} />);
    fireEvent.click(screen.getByRole("tab", { name: /空间配方/ }));
    await waitFor(() => expect(screen.getByText("Editorial & Research Writing")).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: "导出空间配方 JSON" }));
    await waitFor(() => {
      expect(screen.getByText("防泄密扫描通过")).toBeTruthy();
      expect(screen.getByText("已脱敏路径 2 处")).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "载入导入区" }));
    fireEvent.change(screen.getByLabelText("新空间名称（可选，默认使用配方名称）"), { target: { value: "新研究工作区" } });
    fireEvent.click(screen.getByRole("button", { name: "导入空间配方" }));
    await waitFor(() => {
      expect(screen.getByText("导入成功：新研究工作区")).toBeTruthy();
      expect(onSpaceImported).toHaveBeenCalledWith(expect.objectContaining({ id: "sp_imported" }));
    });
    expect(calls.some((c) => c.url === "/api/spaces/recipes/import" && c.method === "POST")).toBe(true);
  });
});

describe("SeamsEvolutionPanel", () => {
  it("enforces probe -> proposal -> 3-task draft replay gate before promote, plus verify-model, rollback & reconcile", async () => {
    const calls: RecordedCall[] = [];
    const activeRev: SeamsActiveRevision = {
      id: "seamsrev_01", spaceId: "sp_alpha", compartmentId: "cmp_sp_alpha",
      targetId: "prompt_template:rewriteAssist", targetKind: "prompt_template", revision: 1,
      proposalId: "seamsprop_prev", status: "active",
      patch: { kind: "prompt_template", targetId: "prompt_template:rewriteAssist", slotName: "rewriteAssist", content: "保持客观简洁。" },
      reuseScope: { level: "space_wide", scopeNarrowed: false, narrowReason: null, allowedProfiles: [], allowedTargetRefs: [], verifiedModels: [{ provider: "openai", modelId: "gpt-5.4" }], degradedModels: [] },
      contributorBotIds: [], supersededByProposalId: null, retirementReason: null, retiredAtMs: null,
      createdAtMs: 1_700_000_000_000, updatedAtMs: 1_700_000_000_000,
    };
    const targetState: SeamsTargetControlState = {
      spaceId: "sp_alpha", compartmentId: "cmp_sp_alpha", targetId: "prompt_template:rewriteAssist",
      targetKind: "prompt_template", mode: "frozen", activeRevision: 1, stagnationCount: 0,
      frozenAtMs: 1_700_000_000_000, frozenByProposalId: "seamsprop_prev",
      cooldownUntilMs: null, cooldownReason: null, unfrozenByTargetId: null, updatedAtMs: 1_700_000_000_000,
    };
    const pendingProp: SeamsEvolutionProposal = {
      id: "seamsprop_01", spaceId: "sp_alpha", compartmentId: "cmp_sp_alpha", probeId: "seamsprobe_99",
      status: "pending_verification", structuralValid: true, verificationStatus: "pending_behavioral_replay",
      originTaskIds: ["task_origin_1"],
      patches: [{ kind: "prompt_template", targetId: "prompt_template:rewriteAssist", slotName: "rewriteAssist", content: "优先引用原始证据再润色。" }],
      supersedesTargetIds: [],
      probedEditableTargetIds: ["prompt_template:rewriteAssist"], authorizedUnfrozenTargetIds: [],
      baseRevisionByTarget: { "prompt_template:rewriteAssist": 1 }, rationale: "修复润色时遗漏事实引用的问题",
      contributorBotIds: [], supportingMemoryIds: [], replayReport: null, promotedRevisionNumbers: {},
      createdAtMs: 1_700_000_100_000, updatedAtMs: 1_700_000_100_000, resolvedAtMs: null,
    };

    let replayAttempt = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const c = reqInfo(input, init);
      calls.push(c);
      if (c.url === "/api/spaces/sp_alpha/seams/state" && c.method === "GET") {
        return jsonResponse({ spaceId: "sp_alpha", activeRevisions: [activeRev], targetStates: [targetState], proposals: [] });
      }
      if (c.url === "/api/spaces/sp_alpha/seams/probe" && c.method === "POST") {
        return jsonResponse({ probe: { probeId: "seamsprobe_99", actionable: true, editableTargetIds: ["prompt_template:rewriteAssist"], frozenSkippedTargetIds: [], cooldownSkippedTargetIds: [], unfrozenTargetIds: [], maxEditableTargets: 1, reasonCode: "scoped_editable", rationale: "允许调整 rewriteAssist" } });
      }
      if (c.url === "/api/spaces/sp_alpha/seams/proposals" && c.method === "POST") return jsonResponse({ proposal: pendingProp, issues: [] }, 201);
      if (c.url === "/api/spaces/sp_alpha/seams/proposals/seamsprop_01/replay" && c.method === "POST") {
        replayAttempt += 1;
        if (replayAttempt === 1) {
          const failReport = makeReplayReport(false);
          return jsonResponse({ proposal: { ...pendingProp, verificationStatus: "failed_behavioral_replay", replayReport: failReport }, replayReport: failReport, updatedTargetStates: [], error: "SeamsReplayGateFailed" }, 422);
        }
        const passReport = makeReplayReport(true);
        return jsonResponse({ proposal: { ...pendingProp, status: "verified_ready", verificationStatus: "verified_behavioral_replay", replayReport: passReport }, replayReport: passReport, updatedTargetStates: [] }, 200);
      }
      if (c.url === "/api/spaces/sp_alpha/seams/proposals/seamsprop_01/promote" && c.method === "POST") {
        return jsonResponse({ proposal: { ...pendingProp, status: "promoted", promotedRevisionNumbers: { "prompt_template:rewriteAssist": 2 } }, revisions: [{ ...activeRev, id: "seamsrev_02", revision: 2 }], frozenStates: [{ ...targetState, activeRevision: 2 }] });
      }
      if (c.url === "/api/spaces/sp_alpha/seams/verify-model" && c.method === "POST") {
        return jsonResponse({ compatible: true, verifiedTargetIds: ["prompt_template:rewriteAssist"], rolledBackTargets: [], replayReport: makeReplayReport(true) });
      }
      if (c.url === "/api/spaces/sp_alpha/seams/rollback" && c.method === "POST") {
        return jsonResponse({ previousRevision: 1, activeRevision: 0, restored: null, targetState: { ...targetState, mode: "editable", activeRevision: 0 } });
      }
      if (c.url === "/api/spaces/sp_alpha/seams/reconcile-correction" && c.method === "POST") {
        return jsonResponse({ reconciled: [{ targetId: "prompt_template:rewriteAssist", fromRevision: 1, toRevision: 1 }] });
      }
      return jsonResponse({});
    });

    render(<SeamsEvolutionPanel space={SAMPLE_SPACE} labMode onToast={vi.fn()} />);
    await waitFor(() => expect(screen.getAllByText("prompt_template:rewriteAssist").length).toBeGreaterThan(0));

    fireEvent.click(screen.getByRole("button", { name: "立即回滚" }));
    await waitFor(() => expect(calls.find((c) => c.url.endsWith("/seams/rollback"))?.body).toEqual({ targetId: "prompt_template:rewriteAssist" }));

    fireEvent.click(screen.getByRole("button", { name: "填入纠偏" }));
    fireEvent.click(screen.getByRole("button", { name: "提交人工纠偏对账" }));
    await waitFor(() => expect(calls.find((c) => c.url.endsWith("/seams/reconcile-correction"))?.body).toEqual({ targetIds: ["prompt_template:rewriteAssist"], restoreToBaseline: false, keepCurrentActive: true }));

    fireEvent.click(screen.getByRole("button", { name: "执行作用域探测" }));
    await waitFor(() => expect(screen.getByText(/seamsprobe_99/)).toBeTruthy());

    fireEvent.change(screen.getByLabelText("来源失败任务 ID（逗号分隔）"), { target: { value: "task_origin_1" } });
    fireEvent.change(screen.getByLabelText("演进理由"), { target: { value: "修复润色时遗漏事实引用的问题" } });
    fireEvent.change(screen.getByLabelText("模板内容"), { target: { value: "优先引用原始证据再润色。" } });
    fireEvent.click(screen.getByRole("button", { name: "创建软框架提案" }));

    await waitFor(() => expect(screen.getByText("三任务草稿回放门控 · seamsprop_01")).toBeTruthy());
    const proposalBody = calls.find((c) => c.url.endsWith("/seams/proposals"))?.body as Record<string, unknown>;
    expect(proposalBody.probeId).toBe("seamsprobe_99");
    expect("probedEditableTargetIds" in proposalBody).toBe(false);
    expect((screen.getByRole("button", { name: "晋升当前提案" }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.change(screen.getByLabelText("原失败任务提示词"), { target: { value: "润色包含数据引用的段落" } });
    fireEvent.change(screen.getByLabelText("邻近健康任务提示词"), { target: { value: "润色普通会议纪要" } });
    fireEvent.change(screen.getByLabelText("留出泛化任务提示词"), { target: { value: "整理访谈摘录并保留出处" } });

    fireEvent.click(screen.getByRole("button", { name: "运行三任务草稿回放门控" }));
    await waitFor(() => {
      expect(screen.getByText("三任务回放门控未通过")).toBeTruthy();
      expect(screen.getByText("3-task replay BLOCKED: breaks=1")).toBeTruthy();
    });
    expect((screen.getByRole("button", { name: "晋升当前提案" }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "运行三任务草稿回放门控" }));
    await waitFor(() => {
      expect(screen.getByText("三任务回放门控通过")).toBeTruthy();
      expect((screen.getByRole("button", { name: "晋升当前提案" }) as HTMLButtonElement).disabled).toBe(false);
    });

    fireEvent.click(screen.getByRole("button", { name: "晋升当前提案" }));
    await waitFor(() => expect(calls.some((c) => c.url.endsWith("/proposals/seamsprop_01/promote"))).toBe(true));

    fireEvent.change(screen.getByLabelText("目标提供方 (provider)"), { target: { value: "anthropic" } });
    fireEvent.change(screen.getByLabelText("目标模型 (modelId)"), { target: { value: "claude-sonnet-4" } });
    fireEvent.click(screen.getByRole("button", { name: "执行模型切换核验" }));
    await waitFor(() => expect(screen.getByText("模型兼容验证通过")).toBeTruthy());
  });

  it("wires P2.5 autonomous drafting (draftSeamsProposal + supersedesTargetIds) into 3-task replay -> promote", async () => {
    const calls: RecordedCall[] = [];
    const peerRev: SeamsActiveRevision = {
      id: "seamsrev_peer", spaceId: "sp_alpha", compartmentId: "cmp_sp_alpha",
      targetId: "playbook_clause:brief:legacy_tone", targetKind: "playbook_clause", revision: 1,
      proposalId: "seamsprop_old", status: "active",
      patch: { kind: "playbook_clause", targetId: "playbook_clause:brief:legacy_tone", slug: "brief", clauseKey: "legacy_tone", clauseText: "使用冗长开场白。" },
      reuseScope: { level: "space_wide", scopeNarrowed: false, narrowReason: null, allowedProfiles: [], allowedTargetRefs: [], verifiedModels: [], degradedModels: [] },
      contributorBotIds: [], supersededByProposalId: null, retirementReason: null, retiredAtMs: null,
      createdAtMs: 1_700_000_000_000, updatedAtMs: 1_700_000_000_000,
    };
    const draftedPatch = {
      kind: "playbook_clause" as const, targetId: "playbook_clause:brief:concise",
      slug: "brief", clauseKey: "concise", clauseText: "摘要直接给出核心事实与来源链接。",
    };
    const makeDraftedProp = (id: string, supersedes: string[]): SeamsEvolutionProposal => ({
      id, spaceId: "sp_alpha", compartmentId: "cmp_sp_alpha", probeId: "seamsprobe_p25",
      status: "pending_verification", structuralValid: true, verificationStatus: "pending_behavioral_replay",
      originTaskIds: ["task_origin_1"], patches: [draftedPatch], supersedesTargetIds: supersedes,
      probedEditableTargetIds: ["playbook_clause:brief:concise"], authorizedUnfrozenTargetIds: [],
      baseRevisionByTarget: { "playbook_clause:brief:concise": 0 }, rationale: "改用简洁直达事实的摘要规范并替代旧冗长规则",
      contributorBotIds: [], supportingMemoryIds: [], replayReport: null, promotedRevisionNumbers: {},
      createdAtMs: 1_700_000_100_000, updatedAtMs: 1_700_000_100_000, resolvedAtMs: null,
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const c = reqInfo(input, init);
      calls.push(c);
      if (c.url === "/api/spaces/sp_alpha/seams/state" && c.method === "GET") {
        return jsonResponse({ spaceId: "sp_alpha", activeRevisions: [peerRev], targetStates: [], proposals: [] });
      }
      if (c.url === "/api/spaces/sp_alpha/seams/probe" && c.method === "POST") {
        return jsonResponse({
          probe: { probeId: "seamsprobe_p25", actionable: true, editableTargetIds: ["playbook_clause:brief:concise"], frozenSkippedTargetIds: [], cooldownSkippedTargetIds: [], unfrozenTargetIds: [], maxEditableTargets: 1, reasonCode: "scoped_editable", rationale: "允许演进 concise 条款" },
        });
      }
      if (c.url === "/api/spaces/sp_alpha/seams/draft-proposal" && c.method === "POST") {
        const body = c.body as { autoSubmit?: boolean };
        const result: SeamsProposerResult = {
          probeId: "seamsprobe_p25",
          drafted: { rationale: "改用简洁直达事实的摘要规范并替代旧冗长规则", patches: [draftedPatch], supersedesTargetIds: ["playbook_clause:brief:legacy_tone"] },
          proposal: body.autoSubmit === false ? null : makeDraftedProp("seamsprop_p25_auto", ["playbook_clause:brief:legacy_tone"]),
          providerUsed: "openai", modelUsed: "gpt-5.4", inputTokens: 420, outputTokens: 180, costUsd: 0.0031, latencyMs: 640,
        };
        return jsonResponse(result, body.autoSubmit === false ? 200 : 201);
      }
      if (c.url === "/api/spaces/sp_alpha/seams/proposals" && c.method === "POST") {
        const body = c.body as { supersedesTargetIds?: string[] };
        return jsonResponse({ proposal: makeDraftedProp("seamsprop_p25_sup", body.supersedesTargetIds ?? []), issues: [] }, 201);
      }
      if (c.url.endsWith("/replay") && c.method === "POST") {
        const passReport = makeReplayReport(true);
        const propId = c.url.includes("seamsprop_p25_sup") ? "seamsprop_p25_sup" : "seamsprop_p25_auto";
        return jsonResponse({
          proposal: { ...makeDraftedProp(propId, ["playbook_clause:brief:legacy_tone"]), status: "verified_ready", verificationStatus: "verified_behavioral_replay", replayReport: passReport },
          replayReport: passReport, updatedTargetStates: [],
        });
      }
      if (c.url.endsWith("/promote") && c.method === "POST") {
        return jsonResponse({
          proposal: { ...makeDraftedProp("seamsprop_p25_sup", ["playbook_clause:brief:legacy_tone"]), status: "promoted" },
          revisions: [{ ...peerRev, id: "seamsrev_new", targetId: "playbook_clause:brief:concise", patch: draftedPatch }],
          frozenStates: [],
        });
      }
      return jsonResponse({});
    });

    render(<SeamsEvolutionPanel space={SAMPLE_SPACE} labMode onToast={vi.fn()} />);
    await waitFor(() => expect(screen.getAllByText("playbook_clause:brief:legacy_tone").length).toBeGreaterThan(0));

    fireEvent.click(screen.getByRole("button", { name: "执行作用域探测" }));
    await waitFor(() => {
      expect(screen.getByText(/seamsprobe_p25/)).toBeTruthy();
      expect(screen.getByText("已绑定服务端 probeId")).toBeTruthy();
    });

    // Select active peer revision in supersedesTargetIds selector & draft
    fireEvent.click(screen.getByRole("button", { name: "替代 playbook_clause:brief:legacy_tone (r1)" }));
    fireEvent.change(screen.getByLabelText("失败任务提示词（轨迹上下文）"), { target: { value: "整理本日研究简报" } });
    fireEvent.change(screen.getByLabelText("人工纠偏要求（预期目标）"), { target: { value: "去掉冗长开场白，直接列出核心事实与来源" } });
    fireEvent.change(screen.getByLabelText("起草提供方（可选）"), { target: { value: "openai" } });
    fireEvent.change(screen.getByLabelText("起草模型 ID（可选）"), { target: { value: "gpt-5.4" } });
    fireEvent.click(screen.getByRole("button", { name: "自主起草提案" }));

    await waitFor(() => expect(screen.getByText("三任务草稿回放门控 · seamsprop_p25_sup")).toBeTruthy());
    const draftCall = calls.find((c) => c.url === "/api/spaces/sp_alpha/seams/draft-proposal");
    expect(draftCall?.body).toEqual({
      probeId: "seamsprobe_p25",
      trajectory: {
        originTaskIds: ["task_origin_1"], failedPrompt: "整理本日研究简报",
        observedToolCalls: [], userCorrection: "去掉冗长开场白，直接列出核心事实与来源",
        contributorBotIds: [], supportingMemoryIds: [],
      },
      provider: "openai", modelId: "gpt-5.4", autoSubmit: false,
    });
    const submitCall = calls.find((c) => c.url === "/api/spaces/sp_alpha/seams/proposals");
    expect(submitCall?.body).toEqual(expect.objectContaining({
      probeId: "seamsprobe_p25",
      supersedesTargetIds: ["playbook_clause:brief:legacy_tone"],
    }));
    expect(screen.getByText("替代：playbook_clause:brief:legacy_tone")).toBeTruthy();

    // Seamlessly run 3-task replay gate -> promote drafted proposal
    fireEvent.change(screen.getByLabelText("原失败任务提示词"), { target: { value: "整理本日研究简报" } });
    fireEvent.change(screen.getByLabelText("邻近健康任务提示词"), { target: { value: "撰写普通会议纪要" } });
    fireEvent.change(screen.getByLabelText("留出泛化任务提示词"), { target: { value: "汇总行业研报要点" } });
    fireEvent.click(screen.getByRole("button", { name: "运行三任务草稿回放门控" }));
    await waitFor(() => expect(screen.getByText("三任务回放门控通过")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "晋升当前提案" }));
    await waitFor(() => expect(calls.some((c) => c.url === "/api/spaces/sp_alpha/seams/proposals/seamsprop_p25_sup/promote")).toBe(true));

    // Also verify direct transport contract call to draftSeamsProposal with autoSubmit=true
    const directRes = await automationApi.draftSeamsProposal("sp_alpha", {
      probeId: "seamsprobe_p25",
      trajectory: { originTaskIds: ["task_origin_1"], failedPrompt: "简报", userCorrection: "简洁" },
      autoSubmit: true,
    });
    expect(directRes.drafted.supersedesTargetIds).toEqual(["playbook_clause:brief:legacy_tone"]);
    expect(directRes.proposal?.id).toBe("seamsprop_p25_auto");
  });

  it("renders P3 Long-Term Governance (budget, conflicts, telemetry, sovereign pin, aging dryRun/execute, restore retired)", async () => {
    const calls: RecordedCall[] = [];
    const activeConcise: SeamsActiveRevision = {
      id: "seamsrev_c", spaceId: "sp_alpha", compartmentId: "cmp_sp_alpha",
      targetId: "playbook_clause:brief:concise", targetKind: "playbook_clause", revision: 2,
      proposalId: "seamsprop_c", status: "active",
      patch: { kind: "playbook_clause", targetId: "playbook_clause:brief:concise", slug: "brief", clauseKey: "concise", clauseText: "优先给结论。" },
      reuseScope: { level: "space_wide", scopeNarrowed: false, narrowReason: null, allowedProfiles: [], allowedTargetRefs: [], verifiedModels: [], degradedModels: [] },
      contributorBotIds: [], supersededByProposalId: null, retirementReason: null, retiredAtMs: null,
      createdAtMs: 1_700_000_000_000, updatedAtMs: 1_700_000_000_000,
    };
    const retiredDocSearch: SeamsActiveRevision = {
      id: "seamsrev_ret", spaceId: "sp_alpha", compartmentId: "cmp_sp_alpha",
      targetId: "tool_guideline:doc_search", targetKind: "tool_guideline", revision: 1,
      proposalId: "seamsprop_old", status: "retired",
      patch: { kind: "tool_guideline", targetId: "tool_guideline:doc_search", toolName: "doc_search", guidelines: ["检索前限定目录。"] },
      reuseScope: { level: "space_wide", scopeNarrowed: false, narrowReason: null, allowedProfiles: [], allowedTargetRefs: [], verifiedModels: [], degradedModels: [] },
      contributorBotIds: [], supersededByProposalId: null, retirementReason: "retire_stale: 连续 25 轮未触发", retiredAtMs: 1_700_000_500_000,
      createdAtMs: 1_700_000_000_000, updatedAtMs: 1_700_000_500_000,
    };

    let pinned = false;
    let hasConflicts = true;
    let retiredList: SeamsActiveRevision[] = [retiredDocSearch];
    let activeList: SeamsActiveRevision[] = [activeConcise];

    const makeTelemetry = (): SeamsRevisionTelemetry => ({
      spaceId: "sp_alpha", compartmentId: "cmp_sp_alpha", targetId: "playbook_clause:brief:concise", revision: 2,
      appliedTurns: 10, consecutiveUnappliedTurns: 0, lastAppliedAtMs: 1_700_000_400_000,
      totalInputTokens: 9000, totalOutputTokens: 3000, baselineInputTokensAvg: 700, baselineOutputTokensAvg: 250,
      userOverrideCount: 6, consecutiveOverrideCount: 2, positiveOutcomeCount: 4, pinnedByHuman: pinned,
      updatedAtMs: 1_700_000_400_000,
    });
    const makeVerdict = (): SeamsRevisionHealthVerdict => ({
      targetId: "playbook_clause:brief:concise", revision: 2,
      status: pinned ? "protected_anchor" : "retire_user_overridden",
      pinnedByHuman: pinned, shouldRetire: !pinned,
      advisoryRetirementStatus: pinned ? "retire_user_overridden" : null,
      appliedTurns: 10, consecutiveUnappliedTurns: 0, userOverrideCount: 6, consecutiveOverrideCount: 2,
      positiveOutcomeCount: 4, overrideRatio: 0.6, avgTotalTokensPerTurn: 1200, baselineTotalTokensAvg: 950,
      avgTokenDeltaPerTurn: 250, injectedChars: 420, reason: "人工覆盖率 60% 触发退役建议",
    });
    const makeGovernance = (): SeamsGovernanceReportResponse => ({
      spaceId: "sp_alpha", evaluatedAtMs: 1_700_000_600_000,
      budget: { totalActiveChars: 6800, estimatedActiveTokens: 2267, maxActiveCharsCeiling: 8000, utilizationRatio: 0.85 },
      conflictMatrix: {
        blocking: hasConflicts, totalActiveCharsBefore: 6800, totalActiveCharsAfter: 6800,
        maxActiveCharsCeiling: 8000, estimatedActiveTokensAfter: 2267,
        conflicts: hasConflicts
          ? [{ severity: "hard_conflict", candidateTargetId: "playbook_clause:brief:concise", conflictingTargetId: "playbook_clause:brief:verbose", conflictingRevision: 1, reason: "精简规则与详尽输出规则互斥", suggestedResolution: "supersede" }]
          : [],
      },
      activeRevisions: activeList, retiredRevisions: retiredList,
      telemetry: [makeTelemetry()], healthVerdicts: [makeVerdict()],
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const c = reqInfo(input, init);
      calls.push(c);
      if (c.url === "/api/spaces/sp_alpha/seams/state" && c.method === "GET") {
        return jsonResponse({ spaceId: "sp_alpha", activeRevisions: activeList, targetStates: [], proposals: [] });
      }
      if (c.url === "/api/spaces/sp_alpha/seams/governance" && c.method === "GET") {
        return jsonResponse(makeGovernance());
      }
      if (c.url === "/api/spaces/sp_alpha/seams/revisions/playbook_clause%3Abrief%3Aconcise/pin" && c.method === "POST") {
        const body = c.body as { pinned: boolean; revision?: number };
        pinned = body.pinned;
        return jsonResponse({ targetId: "playbook_clause:brief:concise", revision: 2, pinnedByHuman: pinned, telemetry: makeTelemetry() });
      }
      if (c.url === "/api/spaces/sp_alpha/seams/reconcile-aging" && c.method === "POST") {
        const body = c.body as { dryRun?: boolean };
        const verdict = makeVerdict();
        if (body.dryRun) {
          return jsonResponse({ dryRun: true, evaluatedAtMs: 1_700_000_610_000, verdicts: [verdict], retiredRevisions: [], unlockedStates: [] });
        }
        return jsonResponse({
          dryRun: false, evaluatedAtMs: 1_700_000_620_000, verdicts: [verdict],
          retiredRevisions: pinned ? [] : [{ ...activeConcise, status: "retired", retirementReason: "retire_user_overridden: 覆盖率过高" }],
          unlockedStates: [],
        });
      }
      if (c.url === "/api/spaces/sp_alpha/seams/revisions/tool_guideline%3Adoc_search/restore-retired" && c.method === "POST") {
        const restored: SeamsActiveRevision = { ...retiredDocSearch, status: "active", retirementReason: null, retiredAtMs: null };
        hasConflicts = false;
        retiredList = [];
        activeList = [...activeList, restored];
        return jsonResponse({
          revision: restored,
          targetState: { spaceId: "sp_alpha", compartmentId: "cmp_sp_alpha", targetId: "tool_guideline:doc_search", targetKind: "tool_guideline", mode: "frozen", activeRevision: 1, stagnationCount: 0, frozenAtMs: 1_700_000_700_000, frozenByProposalId: "seamsprop_old", cooldownUntilMs: null, cooldownReason: null, unfrozenByTargetId: null, updatedAtMs: 1_700_000_700_000 },
          telemetry: { ...makeTelemetry(), targetId: "tool_guideline:doc_search", revision: 1, userOverrideCount: 0, consecutiveOverrideCount: 0, pinnedByHuman: false },
          conflictReport: { blocking: false, totalActiveCharsBefore: 6800, totalActiveCharsAfter: 7000, maxActiveCharsCeiling: 8000, estimatedActiveTokensAfter: 2334, conflicts: [] },
        });
      }
      return jsonResponse({});
    });

    render(<SeamsEvolutionPanel space={SAMPLE_SPACE} labMode onToast={vi.fn()} />);
    fireEvent.click(screen.getByRole("tab", { name: /长期治理/ }));

    await waitFor(() => {
      expect(screen.getByText(/6,800 \/ 8,000 字符 \(85\.0%\)/)).toBeTruthy();
      expect(screen.getByText("精简规则与详尽输出规则互斥")).toBeTruthy();
      expect(screen.getByText("建议退役：高频人工覆盖")).toBeTruthy();
      expect(screen.getByText(/Token-ROI 1200 tok\/轮 \(\Δ\+250\)/)).toBeTruthy();
    });

    // 1. Aging dryRun preview BEFORE pinning
    fireEvent.click(screen.getByRole("button", { name: "预演老化 (dryRun)" }));
    await waitFor(() => {
      expect(screen.getByText("老化预演结果（未写入）")).toBeTruthy();
      expect(screen.getByText(/预计退役：playbook_clause:brief:concise r2/)).toBeTruthy();
    });
    expect(calls.find((c) => c.url.endsWith("/seams/reconcile-aging"))?.body).toEqual({ dryRun: true });

    // 2. Sovereign Pin toggle -> protects anchor from aging
    fireEvent.click(screen.getByRole("switch", { name: "钉选锚点 playbook_clause:brief:concise" }));
    await waitFor(() => {
      expect(calls.find((c) => c.url.endsWith("/pin"))?.body).toEqual({ pinned: true, revision: 2 });
      expect(screen.getByText("主权钉选锚点")).toBeTruthy();
    });

    // 3. Inline-confirmed Aging Execute (dryRun: false)
    fireEvent.click(screen.getByRole("button", { name: "执行老化清理" }));
    expect(calls.filter((c) => c.url.endsWith("/seams/reconcile-aging")).length).toBe(1);
    fireEvent.click(screen.getByRole("button", { name: "确认执行老化清理" }));
    await waitFor(() => {
      const agingCalls = calls.filter((c) => c.url.endsWith("/seams/reconcile-aging"));
      expect(agingCalls.length).toBe(2);
      expect(agingCalls[1]?.body).toEqual({ dryRun: false });
      expect(screen.getByText("老化清理执行结果")).toBeTruthy();
    });

    // 4. Restore retired revision & verify calm zero-conflict empty state after refresh
    fireEvent.click(screen.getByRole("button", { name: "恢复已退役修订" }));
    await waitFor(() => {
      expect(calls.find((c) => c.url.endsWith("/restore-retired"))?.body).toEqual({ revision: 1, resetOverrideCounters: true });
      expect(screen.getByText("暂无已退役修订")).toBeTruthy();
      expect(screen.getByText("未检测到跨修订冲突")).toBeTruthy();
    });

    // 5. Unpin sovereign anchor & verify 2-arg restoreRetiredSeamsRevision contract
    fireEvent.click(screen.getByRole("switch", { name: "解除钉选 playbook_clause:brief:concise" }));
    await waitFor(() => {
      const pinCalls = calls.filter((c) => c.url.endsWith("/pin"));
      expect(pinCalls[1]?.body).toEqual({ pinned: false, revision: 2 });
    });
    const directRestored = await automationApi.restoreRetiredSeamsRevision("sp_alpha", "tool_guideline:doc_search");
    expect(directRestored.revision.targetId).toBe("tool_guideline:doc_search");
  });
});

describe("ProactivePlansPanel", () => {
  it("enforces proactive triggers default-off opt-in, manages plans/collaborations/workstream drift ack, and handles federation peers & inbox decide", async () => {
    const calls: RecordedCall[] = [];
    const defaultConfig: ProactiveTriggerConfig = {
      enabled: false, emailReplyEnabled: false, calendarChangeEnabled: false,
      routineIntervalMs: 1_800_000, allowDraftReplies: false, allowMarginNotes: true, maxActionsPerTick: 3,
    };
    const planRun: PlanRun = {
      id: "pln_01", spaceId: "sp_alpha", compartmentId: "cmp_sp_alpha", goal: "整理年度资料与核对表",
      status: "paused_epoch_flip", authorityEpoch: 2, runBasisJson: "{}", mandateIds: [], deliberationIds: [],
      replanCount: 0, maxReplans: 5, createdAtMs: 1_700_000_000_000, updatedAtMs: 1_700_000_100_000,
    };
    const driftAlert: ContractDriftAlert = {
      spaceId: "sp_alpha", mountId: "mnt_0123456789ab", relPath: "contracts/schema.json",
      prevSha256: SHA_A, nextSha256: SHA_B,
      diffstat: { kind: "exact", addedLines: 5, removedLines: 2, netLineDelta: 3, diffstatUnavailable: false },
      sourceWorkstreamId: null, affectedWorkstreamIds: ["ws_binding_1"], affectedBotIds: [],
      eventCursor: 42, generation: 3, verifyHint: "重新核对接口字段", detectedAtMs: 1_700_000_200_000,
    };
    const identity: FederationIdentityCard = {
      instanceId: "inst_local_01", displayName: "本地 Silan 主机",
      publicKeySpkiPem: SAMPLE_PUB_PEM, keyFingerprintSha256: SHA_A, protocolVersion: 1,
    };
    const peer: FederationPeer = {
      peerId: "peer_01", instanceId: "inst_partner_01", displayName: "合作编辑部",
      publicKeySpkiPem: SAMPLE_PUB_PEM, keyFingerprintSha256: SHA_B,
      endpointUrl: "https://partner.example.com/api/federation/inbox/receive",
      allowedSpaceIds: ["sp_alpha"], status: "active",
      createdAtMs: 1_700_000_000_000, updatedAtMs: 1_700_000_000_000, revokedAtMs: null,
    };
    const claim: IncomingClaim = {
      claimId: "claim_01", handoffId: "ho_01", peerInstanceId: "inst_partner_01", targetSpaceId: "sp_alpha",
      trustStatus: "peer_asserted", status: "pending_review", receivedAtMs: 1_700_000_300_000,
      reviewedAtMs: null, reviewNote: null, adoptedNoteId: null,
      envelope: {
        protocolVersion: 1, handoffId: "ho_01", kind: "deliverable", senderInstanceId: "inst_partner_01",
        senderPublicKeyFingerprint: SHA_B, recipientInstanceId: "inst_local_01", targetSpaceId: "sp_alpha",
        nonce: "nonce_0123456789abcdef", sequenceNumber: 1, issuedAtMs: 1_700_000_250_000, expiresAtMs: 1_700_000_550_000,
        payload: { subject: "合作稿件终审交付包", summary: "已补充全部引用来源并完成校对。", deliverableText: "正文摘录：全部数据已交叉核对。", referenceIds: [] },
        payloadDigestSha256: SHA_A, signatureBase64: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
      },
    };

    let currentDrift: ContractDriftAlert[] = [driftAlert];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const c = reqInfo(input, init);
      calls.push(c);
      if (c.url === "/api/spaces/sp_alpha/proactive-triggers" && c.method === "GET") return jsonResponse({ spaceId: "sp_alpha", config: defaultConfig });
      if (c.url === "/api/spaces/sp_alpha/proactive-triggers" && c.method === "PUT") return jsonResponse({ spaceId: "sp_alpha", config: { ...defaultConfig, ...(c.body as object) } });
      if (c.url.startsWith("/api/spaces/sp_alpha/proactive-triggers/runs")) {
        return jsonResponse({ spaceId: "sp_alpha", runs: [{ id: "ptrun_01", spaceId: "sp_alpha", compartmentId: "cmp_sp_alpha", triggerKind: "routine_tick", actionKind: "skipped", status: "skipped_disabled", summary: "空间主动触发器处于默认关闭态，已跳过。", marginNoteId: null, draftId: null, effectId: null, effectState: null, spentCostUsd: 0, createdAtMs: 1_700_000_200_000 }] });
      }
      if (c.url === "/api/spaces/sp_alpha/plans" && c.method === "GET") return jsonResponse({ plans: [planRun] });
      if (c.url === "/api/plans/pln_01" && c.method === "GET") {
        return jsonResponse({
          run: planRun, assumptions: [], edges: [], stepAssumptions: [],
          steps: [{ id: "step_1", planRunId: "pln_01", spaceId: "sp_alpha", compartmentId: "cmp_sp_alpha", botId: null, botCompartmentId: null, revision: 1, reusedFromStepId: null, title: "核对清单项", actionKind: "verify", effectClass: "pure_read", executorBinding: "s2", status: "ready", executionCount: 0, inputDigest: null, outputDigest: null, outputRef: null, undoRef: null, kernelEffectId: null, authorityEpoch: 2, createdAtMs: 1_700_000_000_000, updatedAtMs: 1_700_000_000_000 }],
        });
      }
      if (c.url === "/api/plans/pln_01/replan" && c.method === "POST") {
        return jsonResponse({ run: { ...planRun, replanCount: 1 }, assumptions: [], steps: [], edges: [], stepAssumptions: [] });
      }
      if (c.url === "/api/plans/pln_01/reground" && c.method === "POST") {
        return jsonResponse({ run: { ...planRun, status: "running", authorityEpoch: 3 }, tightenedCapId: "cap_1", authorityEpoch: 3 });
      }
      if (c.url === "/api/spaces/sp_alpha/collaborations" && c.method === "GET") {
        return jsonResponse({
          collaborations: [{
            run: { id: "col_01", spaceId: "sp_alpha", compartmentId: "cmp_sp_alpha", goal: "双视角审阅方案", recipeTag: null, status: "paused_recoverable", displayStatus: "等待确认", initiatorActor: "human", authorityEpochStart: 1, authorityEpochLatest: 1, requireHeterogeneous: true, allowHomogeneousOverride: false, maxRounds: 4, maxCostUsd: 5, spentUsd: 0.25, currentRound: 1, consecutiveRejections: 0, consensusSummary: "尚有一处预算假设待确认", disagreements: [], createdAtMs: 1_700_000_000_000, updatedAtMs: 1_700_000_100_000, completedAtMs: null },
            participants: [{ runId: "col_01", botId: "bot_a", botCompartmentId: "cmp_bot_a", roleLabel: "审阅官", harness: "s2", provider: "openai", modelId: "gpt-5.4", adapterSessionId: null, capCeiling: { allowedRights: ["ReadPlain"], allowFileWrite: false, allowBrowser: false, allowExternalEgress: false, maxSpendUsdPerTurn: null }, disclosureGrant: { allowSpaceMemory: true, allowCrossSpaceMemory: false, allowFileRead: true, allowExternalFetch: false }, joinedAtMs: 1_700_000_000_000 }],
            summary: { runId: "col_01", spaceId: "sp_alpha", goal: "双视角审阅方案", recipeTag: null, status: "paused_recoverable", displayStatus: "等待确认", currentRound: 1, maxRounds: 4, spentUsd: 0.25, maxCostUsd: 5, allowHomogeneousOverride: false, acceptedEvidenceCount: 2, verifiedDiffs: [], consensusSummary: "尚有一处预算假设待确认", openDisagreements: [], nextHumanDecision: null },
          }],
        });
      }
      if (c.url === "/api/collaborations/col_01/resume" && c.method === "POST") {
        return jsonResponse({ run: { id: "col_01", status: "running", displayStatus: "处理中", currentRound: 1, maxRounds: 4 }, summary: { acceptedEvidenceCount: 2, consensusSummary: "已恢复继续协作" } });
      }
      if (c.url === "/api/collaborations/col_01/cancel" && c.method === "POST") {
        return jsonResponse({ run: { id: "col_01", status: "cancelled", displayStatus: "未完成", currentRound: 1, maxRounds: 4 }, summary: { acceptedEvidenceCount: 2, consensusSummary: null } });
      }
      if (c.url === "/api/spaces/sp_alpha/workstreams/drift" && c.method === "GET") return jsonResponse({ spaceId: "sp_alpha", workstreamId: null, alerts: currentDrift });
      if (c.url === "/api/spaces/sp_alpha/workstreams/scan-contracts" && c.method === "POST") {
        return jsonResponse({ spaceId: "sp_alpha", scannedFiles: 18, matchedContracts: 3, seededCount: 0, driftEvents: currentDrift, partialScan: false, partialReason: null, skippedCount: 0, durationMs: 14 });
      }
      if (c.url === "/api/spaces/sp_alpha/workstreams/ws_binding_1/ack" && c.method === "POST") {
        currentDrift = [];
        return jsonResponse({ workstream: { id: "ws_binding_1" }, ackedCursor: 42 });
      }
      if (c.url === "/api/federation/identity") return jsonResponse({ identity });
      if (c.url.startsWith("/api/federation/peers") && c.method === "GET") return jsonResponse({ peers: [peer] });
      if (c.url === "/api/federation/peers" && c.method === "POST") return jsonResponse({ peer: { ...peer, peerId: "peer_02", instanceId: "inst_partner_02", displayName: "新合作节点" } }, 201);
      if (c.url === "/api/federation/peers/peer_01" && c.method === "DELETE") return jsonResponse({ peer: { ...peer, status: "revoked" } });
      if (c.url.startsWith("/api/federation/inbox") && c.method === "GET") return jsonResponse({ claims: [claim] });
      if (c.url === "/api/federation/inbox/claim_01/decide" && c.method === "POST") {
        return jsonResponse({ claim: { ...claim, status: "adopted", reviewNote: "核对无误，采纳", adoptedNoteId: "note_99" }, adoptedNote: { id: "note_99", title: "合作稿件终审交付包" } });
      }
      return jsonResponse({});
    });

    render(<ProactivePlansPanel space={SAMPLE_SPACE} labMode onToast={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByText("默认关闭（未启用）")).toBeTruthy();
      expect(screen.getByText("空间主动触发器处于默认关闭态，已跳过。")).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("switch", { name: "启用本空间主动提醒" }));
    fireEvent.click(screen.getByRole("button", { name: "保存提醒配置" }));
    await waitFor(() => expect(calls.find((c) => c.url === "/api/spaces/sp_alpha/proactive-triggers" && c.method === "PUT")?.body).toEqual(expect.objectContaining({ enabled: true })));

    fireEvent.click(screen.getByRole("tab", { name: /计划与漂移/ }));
    await waitFor(() => {
      expect(screen.getByText("整理年度资料与核对表")).toBeTruthy();
      expect(screen.getByText("双视角审阅方案")).toBeTruthy();
      expect(screen.getByText("contracts/schema.json")).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "查看步骤与操作" }));
    await waitFor(() => expect(screen.getByText("核对清单项")).toBeTruthy());
    fireEvent.change(screen.getByLabelText("调整后的步骤标题"), { target: { value: "补充核验表" } });
    fireEvent.click(screen.getByRole("button", { name: "调整计划" }));
    await waitFor(() => expect(calls.some((c) => c.url === "/api/plans/pln_01/replan")).toBe(true));

    fireEvent.click(screen.getByRole("button", { name: "重新核对前提" }));
    await waitFor(() => expect(calls.some((c) => c.url === "/api/plans/pln_01/reground")).toBe(true));

    fireEvent.click(screen.getByRole("button", { name: "恢复协作" }));
    await waitFor(() => expect(calls.some((c) => c.url === "/api/collaborations/col_01/resume")).toBe(true));

    fireEvent.click(screen.getByRole("button", { name: "取消协作" }));
    await waitFor(() => expect(calls.some((c) => c.url === "/api/collaborations/col_01/cancel")).toBe(true));

    fireEvent.click(screen.getByRole("button", { name: "扫描契约漂移" }));
    await waitFor(() => expect(screen.getByText("扫描文件 18")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "确认漂移 (ws_binding_1)" }));
    await waitFor(() => expect(calls.find((c) => c.url === "/api/spaces/sp_alpha/workstreams/ws_binding_1/ack")?.body).toEqual({ generation: 3, cursor: 42 }));

    fireEvent.click(screen.getByRole("tab", { name: /联邦收件箱/ }));
    await waitFor(() => {
      expect(screen.getByText("本地 Silan 主机")).toBeTruthy();
      expect(screen.getByText("合作编辑部")).toBeTruthy();
      expect(screen.getByText("合作稿件终审交付包")).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "注册可信对端" }));
    fireEvent.change(screen.getByLabelText("对端实例 ID (instanceId)"), { target: { value: "inst_partner_02" } });
    fireEvent.change(screen.getByLabelText("对端显示名称"), { target: { value: "新合作节点" } });
    fireEvent.change(screen.getByLabelText("对端 Ed25519 公钥 (SPKI PEM)"), { target: { value: SAMPLE_PUB_PEM } });
    fireEvent.click(screen.getByRole("button", { name: "确认注册对端" }));
    await waitFor(() => expect(calls.some((c) => c.url === "/api/federation/peers" && c.method === "POST")).toBe(true));

    fireEvent.change(screen.getByLabelText("审阅批注（可选）"), { target: { value: "核对无误，采纳" } });
    fireEvent.click(screen.getByRole("button", { name: "采纳为笔记" }));
    await waitFor(() => expect(calls.find((c) => c.url === "/api/federation/inbox/claim_01/decide")?.body).toEqual({ decision: "adopt", reviewNote: "核对无误，采纳" }));

    fireEvent.click(screen.getAllByRole("button", { name: "吊销对端" })[1]!);
    await waitFor(() => expect(calls.some((c) => c.url === "/api/federation/peers/peer_01" && c.method === "DELETE")).toBe(true));
  });

  it("hides SEAMS, federation inbox, and contract drift when labMode is false (default)", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/proactive-triggers/runs")) return jsonResponse({ spaceId: "sp_alpha", runs: [] });
      if (url.includes("/proactive-triggers")) {
        return jsonResponse({ spaceId: "sp_alpha", config: { enabled: false, emailReplyEnabled: false, calendarChangeEnabled: false, routineIntervalMs: 1_800_000, allowDraftReplies: false, allowMarginNotes: true, maxActionsPerTick: 3 } });
      }
      if (url.includes("/playbooks/v2")) return jsonResponse({ playbooks: [] });
      if (url.includes("/plans")) return jsonResponse({ plans: [] });
      if (url.includes("/collaborations")) return jsonResponse({ collaborations: [] });
      return jsonResponse({});
    });

    render(
      <SpaceGovernanceDrawers
        activeDrawer="automation"
        onClose={vi.fn()}
        space={SAMPLE_SPACE}
        activeConversationId={null}
        onSelectConversation={vi.fn()}
        onStartNewConversation={vi.fn()}
      />,
    );
    expect(screen.getByRole("tab", { name: "常用流程与配方" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "主动提醒与计划" })).toBeTruthy();
    expect(screen.queryByRole("tab", { name: /SEAMS/ })).toBeNull();

    cleanup();
    render(<ProactivePlansPanel space={SAMPLE_SPACE} onToast={vi.fn()} />);
    await waitFor(() => expect(screen.getByRole("tab", { name: /主动提醒/ })).toBeTruthy());
    expect(screen.queryByRole("tab", { name: /联邦收件箱/ })).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: /执行计划/ }));
    await waitFor(() => expect(screen.getByText("多步执行计划")).toBeTruthy());
    expect(screen.queryByText("工作流契约漂移检测")).toBeNull();
  });
});
