import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CapabilityCell, LivingSynthesis, NoteDocument, Space, WorkspaceGrant } from "@silan/contracts";
import { NoteCollabPanel } from "../src/views/NoteCollabPanel.tsx";
import { SpaceAuthorityDrawer } from "../src/views/SpaceAuthorityDrawer.tsx";
import { SpaceCognitionDrawer } from "../src/views/SpaceCognitionDrawer.tsx";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const TEST_SPACE: Space = {
  id: "sp_alpha", name: "季度规划空间", description: "核心项目空间", compartmentId: "cmp_sp_alpha",
  spaceKind: "personal", status: "active", lifecycleState: "active", archivedAtMs: null,
  mountedFolders: ["/tmp/alpha"], tags: [], isCodeSpace: false,
  createdAtMs: 1_700_000_000_000, updatedAtMs: 1_700_000_000_000,
};

const TEST_SPACE_TWO: Space = { ...TEST_SPACE, id: "sp_beta", name: "客户资料空间", compartmentId: "cmp_sp_beta" };

const TEST_NOTE: NoteDocument = {
  id: "note_01", spaceId: "sp_alpha", compartmentId: "cmp_sp_alpha", title: "发布清单", revision: 3,
  blocks: [{
    id: "blk_1", noteId: "note_01", sectionId: null, position: 0, kind: "paragraph", headingLevel: null,
    content: "第一版发布检查清单", contentHash: "aaaaaaaaaaaaaaaa", author: "user",
    attribution: { author: "user", actorId: "human:owner", createdAtMs: 1_700_000_000_000, updatedAtMs: 1_700_000_000_000, revision: 1 },
  }],
  sections: [], tags: ["release"], ownershipMode: "personal_mountable",
  createdAtMs: 1_700_000_000_000, updatedAtMs: 1_700_000_000_000,
};

const makeSynthesis = (revision = 1, lineText = "确保零数据丢失"): LivingSynthesis => ({
  id: "syn_01", spaceId: "sp_alpha", compartmentId: "cmp_sp_alpha", revision,
  goalAndJudgment: [{
    id: "ln_goal_1", text: lineText, lineHash: "1111222233334444",
    evidenceQuote: "用户在会议纪要中明确提出", humanStated: true, revision,
  }],
  verifiedFacts: [], openTensions: [], rejectedOptions: [], blockersAndNextStep: [], knownGaps: [],
  updatedAtMs: 1_700_000_000_000,
});

const makeTrustCell = (overrides: Partial<CapabilityCell> = {}): CapabilityCell => ({
  id: "cell_01", spaceId: "sp_alpha", compartmentId: "cmp_sp_alpha", actorScope: "silan:brain",
  botId: null, botCompartmentId: null, actionClass: "s2.files_patch_batch", targetScope: "/tmp/alpha",
  effectClass: "reversible", state: "amortized", consecutiveConfirmations: 3, requiredConfirmations: 3,
  totalOverturns: 0, envelope: { maxBytesChanged: 8192, maxFilesPerAction: 4, maxCostUsdPerOp: 1_000_000_000, maxOpsPerHour: 20 },
  opsInWindow: 1, windowStartMs: 1_700_000_000_000, authorityEpoch: 1, mandateFingerprint: "a".repeat(64),
  grantedAtMs: 1_700_000_000_000, expiresAtMs: null, lastUsedAtMs: 1_700_000_100_000,
  revokedReason: null, createdAtMs: 1_700_000_000_000, updatedAtMs: 1_700_000_100_000, ...overrides,
});

const makeGrant = (overrides: Partial<WorkspaceGrant> = {}): WorkspaceGrant => ({
  id: "gr_01", spaceId: "sp_alpha", compartmentId: "cmp_sp_alpha", ownerActorId: "human:owner",
  actorScope: "silan:brain", actionClass: "s2.files_patch_batch", effectClass: "reversible",
  canonicalMountRoot: "/tmp/alpha", authorityEpoch: 1, mandateFingerprint: "b".repeat(64),
  status: "active", term: { kind: "until_revoked" }, grantVersion: 1, sourceFiberId: "fib_01",
  sourceBatchId: "bat_01", proposalDigestSha256: "c".repeat(64), grantedAtMs: 1_700_000_000_000,
  revokedAtMs: null, revokedReason: null, createdAtMs: 1_700_000_000_000, updatedAtMs: 1_700_000_000_000, ...overrides,
});

describe("SpaceCognitionDrawer", () => {
  it("loads situation & synthesis, generates, revises, and overrides without sending forbidden auth flags", async () => {
    const calls: Array<{ method: string; url: string; body?: Record<string, unknown> }> = [];
    let currentSyn: LivingSynthesis | null = null;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      const body = typeof init?.body === "string" && init.body ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
      calls.push({ method, url, body });

      if (url === "/api/spaces/sp_alpha/situation" && method === "GET") {
        return jsonResponse({
          frame: { spaceId: "sp_alpha", generatedAtMs: 1_700_000_000_000, activeMandateSummary: "优先保障发布稳定性", recentFileChanges: [], openCommitments: [], activeBlockers: ["缺少回归测试报告"] },
          dynamicTurnContext: "[SituationFrame space=sp_alpha]", jsonBytes: 180, buildDurationMs: 1.2,
        });
      }
      if (url === "/api/spaces/sp_alpha/synthesis" && method === "GET") return jsonResponse({ synthesis: currentSyn });
      if (url === "/api/spaces/sp_alpha/synthesis" && method === "POST") {
        currentSyn = makeSynthesis(1, "确保零数据丢失");
        return jsonResponse({ synthesis: currentSyn }, 201);
      }
      if (url === "/api/spaces/sp_alpha/synthesis/revise" && method === "POST") {
        const added = ((body?.operations as Array<Record<string, unknown>>) ?? [])[0];
        currentSyn = {
          ...makeSynthesis(2, "确保零数据丢失"),
          goalAndJudgment: [
            ...makeSynthesis(1, "确保零数据丢失").goalAndJudgment,
            { id: "ln_goal_2", text: String(added?.text ?? ""), lineHash: "5555666677778888", evidenceQuote: String(added?.evidenceQuote ?? ""), humanStated: true, revision: 2 },
          ],
        };
        return jsonResponse({ synthesis: currentSyn, stats: { previousRevision: 1, newRevision: 2, addedCount: 1, updatedCount: 0, retiredCount: 0, totalBefore: 1, totalAfter: 2, retirementRatio: 0, exemptedProtectedIds: [] } });
      }
      if (url === "/api/spaces/sp_alpha/synthesis/override" && method === "POST") {
        const upd = ((body?.operations as Array<Record<string, unknown>>) ?? [])[0];
        currentSyn = makeSynthesis(3, String(upd?.text ?? ""));
        return jsonResponse({ synthesis: currentSyn, stats: { previousRevision: 2, newRevision: 3, addedCount: 0, updatedCount: 1, retiredCount: 0, totalBefore: 2, totalAfter: 1, retirementRatio: 0, exemptedProtectedIds: [] } });
      }
      throw new Error(`Unexpected request: ${method} ${url}`);
    });

    render(<SpaceCognitionDrawer open onOpenChange={() => {}} spaceId="sp_alpha" spaceName="季度规划空间" />);
    await screen.findByText("优先保障发布稳定性");
    await screen.findByText("尚未建立空间摘要");
    expect(screen.queryByText("180 B")).toBeNull();
    expect(screen.queryByRole("tab", { name: /结构张力/ })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "生成空间摘要" }));
    await screen.findByText("确保零数据丢失");

    fireEvent.change(screen.getByLabelText("摘要条目内容"), { target: { value: "周五前完成灰度演练" } });
    fireEvent.click(screen.getByRole("button", { name: "追加到摘要" }));
    await screen.findByText("周五前完成灰度演练");

    fireEvent.click(screen.getAllByRole("button", { name: "覆写" })[0]!);
    fireEvent.change(screen.getByLabelText("编辑摘要内容"), { target: { value: "确保全链路零数据丢失" } });
    fireEvent.click(screen.getByRole("button", { name: "确认人工覆写" }));
    await screen.findByText("确保全链路零数据丢失");

    for (const c of calls.filter((x) => x.method === "POST")) {
      const serialized = JSON.stringify(c.body ?? {});
      expect(serialized).not.toContain("humanStated");
      expect(serialized).not.toContain("explicitHumanOverride");
    }
    expect(calls.some((c) => c.url === "/api/spaces/sp_alpha/synthesis/revise")).toBe(true);
    expect(calls.some((c) => c.url === "/api/spaces/sp_alpha/synthesis/override")).toBe(true);
  });

  it("extracts tensions, retrieves cross-space analogies, runs periodic review, folder icebreaker, and preference calibration", async () => {
    const calls: Array<{ method: string; url: string; body?: Record<string, unknown> }> = [];
    let extracted = false;
    const card = {
      id: "ten_1", spaceId: "sp_alpha", compartmentId: "cmp_sp_alpha", predicate: "speed_vs_reversibility",
      deNounedSkeleton: "High delivery speed increases irreversible rollback risk", anchor: "灰度发布方案",
      evidenceQuote: "直接全量上新会导致旧数据无法回滚", confidence: 0.88, silenceThreshold: 0.72, createdAtMs: 1_700_000_000_000,
    };

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      const body = typeof init?.body === "string" && init.body ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
      calls.push({ method, url, body });

      if (url === "/api/spaces/sp_alpha/tensions" && method === "GET") return jsonResponse({ cards: extracted ? [card] : [] });
      if (url === "/api/spaces/sp_alpha/tensions/extract" && method === "POST") { extracted = true; return jsonResponse({ cards: [card] }, 201); }
      if (url.startsWith("/api/spaces/sp_alpha/analogies") && method === "GET") {
        return jsonResponse({
          spaceId: "sp_alpha", queryPredicates: ["speed_vs_reversibility"], silent: false, scannedSpacesCount: 2, filteredSensitiveCount: 1,
          analogies: [{ sourceKind: "tension_card", sourceSpaceId: "sp_beta", sourceSpaceName: "客户资料空间", sourceRef: "合同迁移复盘", predicate: "speed_vs_reversibility", structuralPattern: "Staging migrations preserves rollback options", evidenceQuote: "先跑双写校验再切流量", relevanceReason: "Exact structural isomorphism.", score: 0.91 }],
        });
      }
      if (url.startsWith("/api/spaces/sp_alpha/reflection") && method === "GET") {
        return jsonResponse({
          digest: {
            id: "ref_1", spaceId: "sp_alpha", windowKind: "weekly", windowStartMs: 1_699_000_000_000, windowEndMs: 1_700_000_000_000, generatedAtMs: 1_700_000_000_000,
            deliberations: { total: 3, active: 2, flipped: 1, validatedAssumptions: 4, falsifiedAssumptions: 1, validationRatio: 0.8, keyDecisions: [] },
            commitments: { total: 4, fulfilled: 3, open: 1, overdue: 0, disputed: 0, cancelled: 0, fulfillmentRate: 0.75, overdueRate: 0 },
            recurringTensions: [], summaryLines: ["本周履约率稳步提升。"],
          },
        });
      }
      if (url === "/api/spaces/sp_alpha/periodic-review" && method === "POST") {
        return jsonResponse({
          spaceId: "sp_alpha", budgetStatus: "completed", spentCostUsd: 0, autoDispatched: false,
          reviewWindow: { windowDays: 7, startMs: 1_699_000_000_000, endMs: 1_700_000_000_000, generatedAtMs: 1_700_000_000_000 },
          summary: "近 7 天复盘：完成 3 项承诺、待跟进 1 项。", completedCommitments: [], openCommitments: [],
          deliberationShifts: [], preferenceTrialCandidates: [], touchedNotes: [], draftNoteId: "note_review_1",
        }, 201);
      }
      if (url === "/api/spaces/sp_alpha/folder-icebreaker" && method === "POST") {
        return jsonResponse({
          spaceId: "sp_alpha", scannedRoots: ["/tmp/alpha"], skeleton: { directories: [], representativeFiles: [] },
          totalFiles: 12, totalBytes: 42_000, truncated: false, categoryCounts: { doc: 5, sheet: 2, pdf: 1, code: 4, media: 0, misc: 0 },
          keyAnchors: [], ambiguities: ["发现多个草稿版本"], synthesisDraft: makeSynthesis(1), savedSynthesis: false,
          suggestions: [{ id: "sug_1", title: "核对并确认当前定稿版本", delegationPrompt: "帮我对比目录中相近版本文件", targetFiles: ["v1.md"], reason: "避免误用旧稿", category: "clarify_versions" }],
        });
      }
      if (url === "/api/spaces/sp_alpha/preference-calibration" && method === "POST") {
        return jsonResponse({
          sampleSet: {
            id: "pset_01", spaceId: "sp_alpha", compartmentId: "cmp_sp_alpha", dimension: "density",
            fixedAxes: { directness: "diplomatic", tone: "warm", structure: "bullets" }, promptContext: "同步本周重点事项",
            samples: [
              { id: "smp_1", label: "极简要点", dimension: "density", level: "concise", text: "先说结论：下周二发布。", dimensionSummary: "精炼结论优先" },
              { id: "smp_2", label: "详尽展开", dimension: "density", level: "detailed", text: "完整背景与逐项里程碑清单。", dimensionSummary: "保留完整细节" },
            ],
            createdAtMs: 1_700_000_000_000,
          },
          dimension: "density", optionsCount: 2, fixedAxes: { directness: "diplomatic", tone: "warm", structure: "bullets" }, detection: null,
        }, 201);
      }
      if (url === "/api/spaces/sp_alpha/preference-calibration/choose" && method === "POST") {
        return jsonResponse({
          memoryEntry: { id: "mem_pref_1", title: "偏好：精炼要点", content: "density=concise", layer: "L1", pinned: false },
          chosenSample: { id: "smp_1", label: "极简要点", dimension: "density", level: "concise", text: "先说结论：下周二发布。", dimensionSummary: "精炼结论优先" },
          dimension: "density", recordedProvenance: "self_stated", actorId: "human:owner", promotionStatus: "trial",
          recurrenceCount: 1, applicableConditions: [], exclusionBoundaries: [],
        }, 201);
      }
      throw new Error(`Unexpected request: ${method} ${url}`);
    });

    const onOpenNoteId = vi.fn();
    render(<SpaceCognitionDrawer open onOpenChange={() => {}} spaceId="sp_alpha" spaceName="季度规划空间" labMode defaultTab="tensions" onOpenNoteId={onOpenNoteId} />);

    fireEvent.click(await screen.findByRole("button", { name: "从空间记录提取张力" }));
    await screen.findByText("High delivery speed increases irreversible rollback risk");

    fireEvent.click(screen.getByRole("button", { name: "检索跨空间类比" }));
    await screen.findByText("Staging migrations preserves rollback options");

    fireEvent.click(screen.getByRole("tab", { name: "复盘与校准" }));
    await screen.findByText("本周履约率稳步提升。");

    fireEvent.click(screen.getByRole("button", { name: "运行周期复盘" }));
    await screen.findByText("近 7 天复盘：完成 3 项承诺、待跟进 1 项。");
    fireEvent.click(screen.getByRole("button", { name: "打开复盘草稿" }));
    expect(onOpenNoteId).toHaveBeenCalledWith("note_review_1");

    fireEvent.click(screen.getByRole("button", { name: "启动目录破冰" }));
    await screen.findByText("核对并确认当前定稿版本");

    fireEvent.click(screen.getByRole("button", { name: "生成双样例对比" }));
    await screen.findByText("先说结论：下周二发布。");

    fireEvent.click(screen.getByRole("button", { name: "选择「极简要点」" }));
    await screen.findByText("已进入试跑观察");
    expect(calls.find((c) => c.url === "/api/spaces/sp_alpha/preference-calibration/choose")?.body).toMatchObject({ sampleSetId: "pset_01", chosenSampleId: "smp_1", layer: "L1" });
  });
});

describe("SpaceAuthorityDrawer", () => {
  it("lists trust cells, inspects events, and executes inline-confirmed freeze & revoke", async () => {
    const calls: Array<{ method: string; url: string; body?: Record<string, unknown> }> = [];
    let currentCell = makeTrustCell({ state: "amortized" });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      const body = typeof init?.body === "string" && init.body ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
      calls.push({ method, url, body });

      if (url === "/api/spaces/sp_alpha/trust-cells" && method === "GET") return jsonResponse({ cells: [currentCell] });
      if (url.startsWith("/api/trust-cells/cell_01/events") && method === "GET") {
        return jsonResponse({ events: [{ id: "ev_1", cellId: "cell_01", spaceId: "sp_alpha", compartmentId: "cmp_sp_alpha", eventKind: "human_confirm", observedMetrics: { bytesChanged: 512, filesCount: 2, costUsd: 0, opsInWindow: 1 }, authorityEpoch: 1, createdAtMs: 1_700_000_050_000 }] });
      }
      if (url === "/api/trust-cells/cell_01/freeze" && method === "POST") {
        currentCell = makeTrustCell({ state: "frozen_by_user" });
        return jsonResponse({ cell: currentCell });
      }
      if (url === "/api/trust-cells/cell_01/revoke" && method === "POST") {
        currentCell = makeTrustCell({ state: "revoked", revokedReason: String(body?.reason ?? "Revoked") });
        return jsonResponse({ cell: currentCell });
      }
      throw new Error(`Unexpected request: ${method} ${url}`);
    });

    render(<SpaceAuthorityDrawer open onOpenChange={() => {}} space={TEST_SPACE} />);
    await screen.findByText("s2.files_patch_batch");

    fireEvent.click(screen.getByRole("button", { name: "审计记录" }));
    await screen.findByText("人工确认");

    fireEvent.click(screen.getByRole("button", { name: "冻结" }));
    await screen.findByText(/确认冻结该常规操作权限/);
    fireEvent.click(screen.getByRole("button", { name: "确认执行" }));
    await screen.findByText("已冻结");

    fireEvent.click(screen.getByRole("button", { name: "吊销" }));
    fireEvent.change(screen.getByLabelText("吊销原因"), { target: { value: "调整目录边界" } });
    fireEvent.click(screen.getByRole("button", { name: "确认执行" }));
    await screen.findByText("已吊销");

    expect(calls.some((c) => c.url === "/api/trust-cells/cell_01/freeze" && c.body?.unfreeze === false)).toBe(true);
    expect(calls.some((c) => c.url === "/api/trust-cells/cell_01/revoke" && c.body?.reason === "调整目录边界")).toBe(true);
  });

  it("honestly disables Default B grants tab when /api/health reports legacy_trust_cell", async () => {
    const calls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      calls.push(url);
      if (url === "/api/health") {
        return jsonResponse({ ok: true, status: "ok", version: "0.5.8", chainValid: true, reconciledCount: 0, authorizationMode: "legacy_trust_cell", enableDetachedRuns: false });
      }
      throw new Error(`Unexpected request: ${url}`);
    });

    render(<SpaceAuthorityDrawer open onOpenChange={() => {}} space={TEST_SPACE} defaultTab="grants" />);
    await screen.findByText("当前未启用持续托付模式");
    await screen.findByText("常规单次确认");
    expect(calls).toEqual(["/api/health"]);
  });

  it("lists and revokes standing grants when Default B is enabled, and updates local-only policy & archive", async () => {
    const calls: Array<{ method: string; url: string; body?: Record<string, unknown> }> = [];
    let currentGrant = makeGrant();
    let localPaths = ["secrets-local/"];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      const body = typeof init?.body === "string" && init.body ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
      calls.push({ method, url, body });

      if (url === "/api/health") return jsonResponse({ ok: true, status: "ok", version: "0.5.8", chainValid: true, reconciledCount: 0, authorizationMode: "explicit_default_b", enableDetachedRuns: true });
      if (url.startsWith("/api/spaces/sp_alpha/grants") && method === "GET") return jsonResponse({ spaceId: "sp_alpha", authorizationMode: "explicit_default_b", grants: [currentGrant], snapshotCursor: 12 });
      if (url === "/api/spaces/sp_alpha/grants/gr_01/revoke" && method === "POST") {
        currentGrant = makeGrant({ status: "revoked", grantVersion: 2, revokedAtMs: 1_700_000_200_000, revokedReason: String(body?.reason ?? "user_revoked") });
        return jsonResponse({ grant: currentGrant, changed: true, alreadyRevoked: false, alreadyExpired: false, previousGrantVersion: 1, revokedTrustCellIds: ["cell_01"], abortedRunCount: 1, conservativeSpaceAbortCount: 0, staledFiberIds: ["fib_99"] });
      }
      if (url === "/api/spaces/sp_alpha/nodes/local-only-policy" && method === "GET") return jsonResponse({ ok: true, spaceId: "sp_alpha", localOnlyPaths: localPaths, updatedAtMs: 1_700_000_000_000 });
      if (url === "/api/spaces/sp_alpha/nodes/local-only-policy" && method === "PUT") {
        localPaths = (body?.localOnlyPaths as string[]) ?? [];
        return jsonResponse({ ok: true, spaceId: "sp_alpha", localOnlyPaths: localPaths, updatedAtMs: 1_700_000_300_000 });
      }
      if (url === "/api/spaces/sp_alpha/archive" && method === "POST") {
        return jsonResponse({ space: { ...TEST_SPACE, lifecycleState: "archived", archivedAtMs: 1_700_000_400_000 }, archivedMemories: 5 });
      }
      throw new Error(`Unexpected request: ${method} ${url}`);
    });

    const onSpaceUpdated = vi.fn();
    render(<SpaceAuthorityDrawer open onOpenChange={() => {}} space={TEST_SPACE} defaultTab="grants" onSpaceUpdated={onSpaceUpdated} />);
    await screen.findByText("持续托付已启用");
    await screen.findByText("/tmp/alpha");
    fireEvent.click(screen.getByRole("button", { name: "撤销持续授权" }));
    fireEvent.click(screen.getByRole("button", { name: "确认撤销" }));
    await screen.findByText(/最近撤销回执/);

    fireEvent.click(screen.getByRole("tab", { name: "目录与归档" }));
    await screen.findByText("secrets-local/");
    fireEvent.change(screen.getByLabelText("新增仅本地路径规则"), { target: { value: "finance/payroll.csv" } });
    fireEvent.click(screen.getByRole("button", { name: "添加" }));
    fireEvent.click(screen.getByRole("button", { name: "保存路径策略" }));
    await waitFor(() => {
      expect(calls.some((c) => c.method === "PUT" && c.url === "/api/spaces/sp_alpha/nodes/local-only-policy" && JSON.stringify(c.body).includes("finance/payroll.csv"))).toBe(true);
    });

    fireEvent.click(screen.getByRole("button", { name: "归档空间" }));
    fireEvent.click(screen.getByRole("button", { name: "确认归档" }));
    await screen.findByText(/空间已归档，降权整理 5 条记忆/);
    expect(onSpaceUpdated).toHaveBeenCalledWith(expect.objectContaining({ id: "sp_alpha", lifecycleState: "archived" }));
  });
});

describe("NoteCollabPanel", () => {
  it("exports & imports server-side Markdown, manages zero-copy mounts, parses attachments, and handles 503 asr_unconfigured honestly", async () => {
    const calls: Array<{ method: string; url: string; body?: Record<string, unknown> }> = [];
    let currentMounts = [{ noteId: "note_01", spaceId: "sp_beta", spaceCompartmentId: "cmp_sp_beta", mountScope: "page" as const, blockId: "", mountedBy: "human:owner", mountedAtMs: 1_700_000_000_000 }];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      const body = typeof init?.body === "string" && init.body ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
      calls.push({ method, url, body });

      if (url === "/api/spaces/sp_alpha/notes/note_01/markdown" && method === "GET") {
        return jsonResponse({ noteId: "note_01", spaceId: "sp_alpha", revision: 3, includeAnchors: true, markdown: "# 发布清单\n\n第一版发布检查清单" });
      }
      if (url === "/api/spaces/sp_alpha/notes/note_01/import-markdown" && method === "POST") {
        return jsonResponse({ note: { ...TEST_NOTE, revision: 4, title: String(body?.title ?? TEST_NOTE.title) } });
      }
      if (url === "/api/notes/note_01/mounts" && method === "GET") {
        return jsonResponse({ noteId: "note_01", ownershipMode: "personal_mountable", mounts: currentMounts });
      }
      if (url === "/api/notes/note_01/mounts/recommend" && method === "POST") {
        return jsonResponse({ noteId: "note_01", recommendations: [{ spaceId: "sp_gamma", spaceName: "运维复盘空间", score: 0.84, reason: "共同关键词：发布", matchedTerms: ["发布"], alreadyMounted: false }] });
      }
      if (url === "/api/notes/note_01/mounts" && method === "PUT") {
        const reqMounts = (body?.mounts as Array<{ spaceId: string; mountScope: "page" | "block" }>) ?? [];
        currentMounts = reqMounts.map((m) => ({ noteId: "note_01", spaceId: m.spaceId, spaceCompartmentId: `cmp_${m.spaceId}`, mountScope: "page" as const, blockId: "", mountedBy: "human:owner", mountedAtMs: 1_700_000_500_000 }));
        return jsonResponse({ noteId: "note_01", mounts: currentMounts });
      }
      if (url === "/api/attachments/parse" && method === "POST") {
        return jsonResponse({
          attachments: [{ kind: "table", format: "csv", filename: "metrics.csv", headers: ["指标", "数值"], rowCount: 1, columnCount: 2, previewRows: [["转化率", "12.5"]], truncatedRows: 0, markdownSummary: "| 指标 | 数值 |\n| --- | --- |\n| 转化率 | 12.5 |" }],
          imageCount: 0, dynamicContextBlock: "# Parsed Attachments\n| 指标 | 数值 |\n| --- | --- |\n| 转化率 | 12.5 |",
        });
      }
      if (url === "/api/spaces/sp_alpha/audio/memo" && method === "POST") {
        return jsonResponse({ error: "asr_unconfigured", code: "asr_unconfigured", message: "No ASR provider configured" }, 503);
      }
      throw new Error(`Unexpected request: ${method} ${url}`);
    });

    const onNoteUpdated = vi.fn();
    render(<NoteCollabPanel spaceId="sp_alpha" note={TEST_NOTE} availableSpaces={[TEST_SPACE, TEST_SPACE_TWO]} onNoteUpdated={onNoteUpdated} />);

    fireEvent.click(screen.getByRole("button", { name: "预览原文" }));
    await screen.findByDisplayValue(/第一版发布检查清单/);

    fireEvent.change(screen.getByLabelText("待导入 Markdown 内容"), { target: { value: "# 新发布清单\n\n已更新内容" } });
    fireEvent.click(screen.getByRole("button", { name: "导入并更新当前文档" }));
    await waitFor(() => { expect(onNoteUpdated).toHaveBeenCalledWith(expect.objectContaining({ revision: 4 })); });

    fireEvent.click(screen.getByRole("tab", { name: "关联空间" }));
    await screen.findByText("客户资料空间");
    fireEvent.click(screen.getByRole("button", { name: "获取推荐" }));
    await screen.findByText("运维复盘空间");
    fireEvent.click(screen.getByRole("button", { name: "一键关联" }));
    await waitFor(() => {
      expect(calls.some((c) => c.method === "PUT" && c.url === "/api/notes/note_01/mounts" && JSON.stringify(c.body).includes("sp_gamma"))).toBe(true);
    });

    fireEvent.click(screen.getByRole("tab", { name: "附件与语音" }));
    fireEvent.change(screen.getByLabelText("附件文件名"), { target: { value: "metrics.csv" } });
    fireEvent.change(screen.getByLabelText("附件内容"), { target: { value: "指标,数值\n转化率,12.5" } });
    fireEvent.click(screen.getByRole("button", { name: "解析附件内容" }));
    await screen.findByText("已解析 1 项");
    const parsedOutput = (await screen.findByLabelText("附件解析结果")) as HTMLTextAreaElement;
    expect(parsedOutput.value).toContain("# Parsed Attachments");
    expect(parsedOutput.value).toContain("转化率");

    fireEvent.change(screen.getByLabelText("音频文件内容"), { target: { value: "UklGRiQAAABXQVZFZm10IBAAAAABAAEA" } });
    fireEvent.click(screen.getByRole("button", { name: "提交语音纪要" }));
    await screen.findByText("语音转写服务尚未配置");
    await screen.findByText(/当前尚未配置语音转写服务/);
  });
});
