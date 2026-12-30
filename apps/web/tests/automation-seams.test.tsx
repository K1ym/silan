// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  ContractDriftAlert, FederationIdentityCard, FederationPeer, IncomingClaim,
  PlanRun, PlaybookDefinitionV2, PlaybookEvolutionProposal, PlaybookRunV2,
  ProactiveTriggerConfig, SeamsActiveRevision, SeamsEvolutionProposal,
  SeamsTargetControlState, SeamsThreeTaskReplayReport, Space,
} from "@silan/contracts";
import { PlaybooksRecipesPanel } from "../src/views/PlaybooksRecipesPanel.tsx";
import { ProactivePlansPanel } from "../src/views/ProactivePlansPanel.tsx";
import { SeamsEvolutionPanel } from "../src/views/SeamsEvolutionPanel.tsx";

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

    render(<PlaybooksRecipesPanel space={SAMPLE_SPACE} onToast={vi.fn()} />);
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

    fireEvent.click(screen.getByRole("button", { name: "新建 Playbook" }));
    fireEvent.change(screen.getByLabelText("流程标识 (slug)"), { target: { value: "memo-check" } });
    fireEvent.change(screen.getByLabelText("流程名称"), { target: { value: "备忘录核对" } });
    fireEvent.change(screen.getByLabelText("流程说明"), { target: { value: "快速核对备忘录事实" } });
    fireEvent.change(screen.getByLabelText("首个步骤标题"), { target: { value: "通读并核验" } });
    fireEvent.click(screen.getByRole("button", { name: "保存并发布 Playbook" }));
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
    fireEvent.click(screen.getByRole("tab", { name: /可移植空间配方/ }));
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
      contributorBotIds: [], createdAtMs: 1_700_000_000_000, updatedAtMs: 1_700_000_000_000,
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

    render(<SeamsEvolutionPanel space={SAMPLE_SPACE} onToast={vi.fn()} />);
    await waitFor(() => expect(screen.getAllByText("prompt_template:rewriteAssist").length).toBeGreaterThan(0));

    fireEvent.click(screen.getByRole("button", { name: "立即回滚" }));
    await waitFor(() => expect(calls.find((c) => c.url.endsWith("/seams/rollback"))?.body).toEqual({ targetId: "prompt_template:rewriteAssist" }));

    fireEvent.click(screen.getByRole("button", { name: "填入纠偏" }));
    fireEvent.click(screen.getByRole("button", { name: "提交人工纠偏对账" }));
    await waitFor(() => expect(calls.find((c) => c.url.endsWith("/seams/reconcile-correction"))?.body).toEqual({ targetIds: ["prompt_template:rewriteAssist"], restoreToBaseline: false, keepCurrentActive: true }));

    fireEvent.click(screen.getByRole("tab", { name: /探测与提案/ }));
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

    fireEvent.click(screen.getByRole("tab", { name: /模型切换核验/ }));
    fireEvent.change(screen.getByLabelText("目标提供方 (provider)"), { target: { value: "anthropic" } });
    fireEvent.change(screen.getByLabelText("目标模型 (modelId)"), { target: { value: "claude-sonnet-4" } });
    fireEvent.click(screen.getByRole("button", { name: "执行模型切换核验" }));
    await waitFor(() => expect(screen.getByText("模型兼容验证通过")).toBeTruthy());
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

    render(<ProactivePlansPanel space={SAMPLE_SPACE} onToast={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByText("默认关闭（未启用）")).toBeTruthy();
      expect(screen.getByText("空间主动触发器处于默认关闭态，已跳过。")).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("switch", { name: "启用本空间主动触发器" }));
    fireEvent.click(screen.getByRole("button", { name: "保存触发器配置" }));
    await waitFor(() => expect(calls.find((c) => c.url === "/api/spaces/sp_alpha/proactive-triggers" && c.method === "PUT")?.body).toEqual(expect.objectContaining({ enabled: true })));

    fireEvent.click(screen.getByRole("tab", { name: /多步计划与协作/ }));
    await waitFor(() => {
      expect(screen.getByText("整理年度资料与核对表")).toBeTruthy();
      expect(screen.getByText("双视角审阅方案")).toBeTruthy();
      expect(screen.getByText("contracts/schema.json")).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "查看步骤与操作" }));
    await waitFor(() => expect(screen.getByText("核对清单项")).toBeTruthy());
    fireEvent.change(screen.getByLabelText("重规划替代步骤标题"), { target: { value: "补充核验表" } });
    fireEvent.click(screen.getByRole("button", { name: "执行重规划 (Replan)" }));
    await waitFor(() => expect(calls.some((c) => c.url === "/api/plans/pln_01/replan")).toBe(true));

    fireEvent.click(screen.getByRole("button", { name: "重新锚定计划 (Reground)" }));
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
});
