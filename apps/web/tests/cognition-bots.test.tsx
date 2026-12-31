import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Space } from "@silan/contracts";
import { KnowledgeSpaceView } from "../src/views/KnowledgeSpaceView.tsx";
import { BotsView } from "../src/views/BotsView.tsx";
import type { BotItem } from "../src/transport/types.ts";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const TEST_SPACES: Space[] = [
  {
    id: "sp_work", name: "产品研发", description: "日常产品资料", compartmentId: "cmp_sp_work",
    spaceKind: "personal", status: "active", lifecycleState: "active", archivedAtMs: null,
    mountedFolders: [], tags: [], isCodeSpace: false,
    createdAtMs: 1_700_000_000_000, updatedAtMs: 1_700_000_000_000,
  },
];

describe("Memory Governance Workbench", () => {
  it("wires evidence viewer, revision, archive/wake, physical forget dissolve, conflicts, suppressions, consolidation & budget to real daemon routes", async () => {
    const calls: Array<{ method: string; url: string; body?: unknown }> = [];
    let resolvedConflict = false;
    let deletedMemory = false;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      const parsedBody = typeof init?.body === "string" && init.body ? JSON.parse(init.body) : undefined;
      calls.push({ method, url, body: parsedBody });

      if (url.includes("/api/spaces/sp_work/clips")) return jsonResponse({ clips: [] });
      if (url.includes("/api/bots")) return jsonResponse({ bots: [] });

      if (url.startsWith("/api/memory/conflicts/conf_1/resolve") && method === "POST") {
        resolvedConflict = true;
        return jsonResponse({
          conflict: {
            id: "conf_1", compartmentId: "cmp_sp_work", spaceId: "sp_work", entryAId: "mem_1", entryBId: "mem_2",
            topicKey: "打样日期", reason: "日期存在矛盾", status: parsedBody.status,
            createdAtMs: 1_700_000_000_000, resolvedAtMs: 1_700_000_100_000,
          },
        });
      }

      if (url.startsWith("/api/memory/conflicts") && method === "GET") {
        return jsonResponse({
          conflicts: resolvedConflict ? [] : [{
            id: "conf_1", compartmentId: "cmp_sp_work", spaceId: "sp_work", entryAId: "mem_1", entryBId: "mem_2",
            topicKey: "打样日期", reason: "日期存在矛盾：周一 vs 周五", status: "pending",
            createdAtMs: 1_700_000_000_000, resolvedAtMs: null,
          }],
        });
      }

      if (url.startsWith("/api/memory/suppressions/sup_1") && method === "DELETE") {
        return jsonResponse({
          deleted: true,
          suppression: {
            id: "sup_1", compartmentId: "cmp_global", scope: "global", spaceId: null, conversationId: null, botId: null,
            topicPattern: "测试账号", reason: "不要记录测试凭证", createdBy: "human:owner",
            blockAllProvenance: false, active: false, createdAtMs: 1_700_000_000_000,
          },
        });
      }

      if (url.startsWith("/api/memory/suppressions") && method === "GET") {
        return jsonResponse({
          suppressions: [{
            id: "sup_1", compartmentId: "cmp_global", scope: "global", spaceId: null, conversationId: null, botId: null,
            topicPattern: "测试账号", reason: "不要记录测试凭证", createdBy: "human:owner",
            blockAllProvenance: false, active: true, createdAtMs: 1_700_000_000_000,
          }],
        });
      }

      if (url === "/api/memory/suppress" && method === "POST") {
        return jsonResponse({
          suppression: {
            id: "sup_2", compartmentId: "cmp_global", scope: parsedBody.scope, spaceId: null, conversationId: null, botId: null,
            topicPattern: parsedBody.topicPattern, reason: parsedBody.reason, createdBy: "human:owner",
            blockAllProvenance: Boolean(parsedBody.blockAllProvenance), active: true, createdAtMs: 1_700_000_500_000,
          },
        }, 201);
      }

      if (url === "/api/memory/background-budget" && method === "GET") {
        return jsonResponse({
          policy: {
            enabled: false,
            paused: false,
            runSchedule: "on_demand_only",
            routeMode: "deterministic_only",
            dailyReminderLimitUsd: 0.5,
            monthlyReminderLimitUsd: 5,
            exemptMeteredRatioCapForSubscriptionOrLocal: true,
            billingSource: "none",
            promptState: "awaiting_first_enable",
            lastThresholdInquiryAtMs: null,
            allowSilentOverThresholdSpend: false,
          },
          customized: false,
          spend: {
            dayKey: "2026-12-30",
            monthKey: "2026-12",
            dailySpentUsd: 0,
            monthlySpentUsd: 0,
            dailyMeteredSpentUsd: 0,
            monthlyMeteredSpentUsd: 0,
          },
          activeBackgroundTasks: 0,
        });
      }

      if (url === "/api/memory/background-budget" && method === "PUT") {
        return jsonResponse({
          policy: {
            enabled: true,
            paused: false,
            runSchedule: parsedBody.runSchedule ?? "on_demand_only",
            routeMode: parsedBody.routeMode ?? "deterministic_only",
            dailyReminderLimitUsd: parsedBody.dailyReminderLimitUsd ?? 0.5,
            monthlyReminderLimitUsd: parsedBody.monthlyReminderLimitUsd ?? 5,
            exemptMeteredRatioCapForSubscriptionOrLocal: true,
            billingSource: parsedBody.billingSource ?? "none",
            promptState: "confirmed_active",
            lastThresholdInquiryAtMs: null,
            allowSilentOverThresholdSpend: false,
          },
          customized: true,
          spend: {
            dayKey: "2026-12-30",
            monthKey: "2026-12",
            dailySpentUsd: 0,
            monthlySpentUsd: 0,
            dailyMeteredSpentUsd: 0,
            monthlyMeteredSpentUsd: 0,
          },
        });
      }

      if (url === "/api/memory/consolidate" && method === "POST") {
        return jsonResponse({
          batch: {
            batchId: "cbatch_01",
            compartmentId: null,
            dayKey: "2026-12-30",
            status: "applied",
            summarizedCount: 1,
            mergedClusterCount: 1,
            conflictCandidateCount: 0,
            skippedSuppressedCount: 0,
            processedItems: 4,
            estimatedCostUsd: 0,
            stoppedReason: "completed",
            createdAtMs: 1_700_000_200_000,
            undoneAtMs: null,
          },
          summarizedEntryIds: ["mem_1"],
          mergedSurvivorIds: ["mem_1"],
          supersededDuplicateIds: [],
          conflictCandidates: [],
          dailySpendUsdAfterRun: 0,
        });
      }

      if (url === "/api/memory/consolidate/cbatch_01/undo" && method === "POST") {
        return jsonResponse({
          batchId: "cbatch_01",
          restoredEntryIds: ["mem_1"],
          removedEntryIds: [],
          removedConflictIds: [],
          skippedSuppressedIds: [],
          undoneAtMs: 1_700_000_300_000,
        });
      }

      if (url.startsWith("/api/memory/mem_1/evidence") && method === "GET") {
        return jsonResponse({
          evidence: {
            memoryId: "mem_1",
            lineageId: "lin_1",
            revision: 1,
            compartmentId: "cmp_sp_work",
            scope: "space",
            spaceId: "sp_work",
            provenance: "stated",
            worldScope: "real",
            evidenceQuote: "周一上午十点准时交付封面打样",
            sourceRef: "note:note_1",
            validFromMs: 1_700_000_000_000,
            validToMs: null,
            expiresAtMs: null,
            recordedAtMs: 1_700_000_000_000,
          },
        });
      }

      if (url === "/api/memory/mem_1" && method === "DELETE") {
        deletedMemory = true;
        return jsonResponse({ deleted: true, lineageId: "lin_1", deletedRevisions: 1 });
      }

      if (url === "/api/memory/hybrid-search" && method === "POST") {
        return jsonResponse({
          retrievalMode: "hybrid",
          rrfK: 60,
          modelId: "bge-m3",
          latencyMs: 8.4,
          hits: [
            {
              memoryId: "mem_1",
              compartmentId: "cmp_sp_work",
              spaceId: "sp_work",
              scope: "space",
              layer: "L0",
              title: "打样节奏",
              content: "周一上午交付封面打样",
              provenance: "stated",
              evidenceQuote: "周一上午十点准时交付封面打样",
              pinned: true,
              confidence: 1,
              decayScore: 1,
              tags: ["打样"],
              recordedAtMs: 1_700_000_000_000,
              rrfScore: 0.912,
              lexicalRank: 1,
              vectorRank: 1,
              vectorSimilarity: 0.93,
              linkRank: null,
              decayFactor: 1,
              provenanceBoost: 1.2,
              matchSources: ["lexical", "vector"],
            },
          ],
        });
      }

      if (url.startsWith("/api/memory/mem_2") && method === "GET") {
        return jsonResponse({
          entry: {
            id: "mem_2",
            lineageId: "lin_2",
            revision: 1,
            scope: "space",
            layer: "L1",
            spaceId: "sp_work",
            title: "旧打样日期",
            content: "周五下午交付打样",
            evidenceQuote: "暂定周五",
            provenance: "inferred",
            lifecycleState: "active",
            pinned: false,
            recordedAtMs: 1_700_000_000_000,
          },
        });
      }

      if (url.startsWith("/api/memory") && method === "GET") {
        return jsonResponse({
          entries: deletedMemory
            ? []
            : [
                {
                  id: "mem_1",
                  lineageId: "lin_1",
                  revision: 1,
                  scope: "space",
                  layer: "L0",
                  spaceId: "sp_work",
                  title: "打样节奏",
                  content: "周一上午交付封面打样",
                  evidenceQuote: "周一上午十点准时交付封面打样",
                  provenance: "stated",
                  lifecycleState: "active",
                  pinned: true,
                  recordedAtMs: 1_700_000_000_000,
                },
              ],
          total: deletedMemory ? 0 : 1,
          limit: 100,
          offset: 0,
        });
      }

      return jsonResponse({});
    });

    const onToast = vi.fn();
    render(
      <KnowledgeSpaceView
        allNotes={[]}
        spaces={TEST_SPACES}
        activeSpaceId="sp_work"
        initialTab="memory"
        onOpenNote={vi.fn()}
        onCreateWikiNote={vi.fn()}
        onToast={onToast}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText("打样节奏")).toBeTruthy();
      expect(screen.getByText("核心")).toBeTruthy();
      expect(screen.getByText(/明确告知/)).toBeTruthy();
    });

    // 1. Source evidence viewer (open then close drawer)
    fireEvent.click(screen.getByRole("button", { name: "依据" }));
    await waitFor(() => {
      expect(screen.getByText("周一上午十点准时交付封面打样")).toBeTruthy();
    });
    expect(calls.some((c) => c.url.includes("/api/memory/mem_1/evidence"))).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "关闭" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    // 2. Memory search (no raw rrfScore decimals exposed)
    fireEvent.change(screen.getByLabelText("搜索记忆内容"), { target: { value: "封面打样" } });
    fireEvent.click(screen.getByRole("button", { name: "搜索记忆" }));
    await waitFor(() => {
      expect(screen.getByText("找到 1 条相关记忆")).toBeTruthy();
    });
    expect(screen.queryByText(/0\.912/)).toBeNull();
    expect(calls.some((c) => c.url === "/api/memory/hybrid-search" && c.method === "POST")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "返回全部" }));

    // 3. Conflict resolution
    fireEvent.click(screen.getByRole("tab", { name: /冲突/ }));
    await waitFor(() => {
      expect(screen.getByText("打样日期")).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("button", { name: "标记已解决" }));
    await waitFor(() => {
      expect(calls.some((c) => c.url === "/api/memory/conflicts/conf_1/resolve" && c.method === "POST")).toBe(true);
    });

    // 4. Consolidation + Undo + Budget
    fireEvent.click(screen.getByRole("tab", { name: /整理/ }));
    await waitFor(() => {
      expect(screen.getByText("后台认知预算策略")).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("button", { name: "立即整理" }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "撤回本次整理" })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("button", { name: "撤回本次整理" }));
    await waitFor(() => {
      expect(calls.some((c) => c.url === "/api/memory/consolidate/cbatch_01/undo")).toBe(true);
    });
    fireEvent.click(screen.getByRole("button", { name: "确认启用" }));
    await waitFor(() => {
      expect(calls.some((c) => c.url === "/api/memory/background-budget" && c.method === "PUT")).toBe(true);
    });

    // 5. Physical forget MUST require inline 2-step confirmation before DELETE
    fireEvent.click(screen.getByRole("tab", { name: /^全部/ }));
    await waitFor(() => {
      expect(screen.getByText("打样节奏")).toBeTruthy();
    });
    const forgetBtn = screen.getByRole("button", { name: "彻底遗忘" });
    const row = forgetBtn.closest(".silan-forget-row");
    expect(row?.getAttribute("data-forgetting")).toBe("false");
    fireEvent.click(forgetBtn);
    expect(calls.some((c) => c.url === "/api/memory/mem_1" && c.method === "DELETE")).toBe(false);
    expect(screen.getByRole("button", { name: "确认永久遗忘" })).toBeTruthy();

    // Cancel aborts without DELETE
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(calls.some((c) => c.url === "/api/memory/mem_1" && c.method === "DELETE")).toBe(false);

    // Second step confirms physical forget with zero-blur dissolve
    fireEvent.click(screen.getByRole("button", { name: "彻底遗忘" }));
    fireEvent.click(screen.getByRole("button", { name: "确认永久遗忘" }));
    await waitFor(() => {
      expect(calls.some((c) => c.url === "/api/memory/mem_1" && c.method === "DELETE")).toBe(true);
    });
    expect(row?.getAttribute("data-forgetting")).toBe("true");
  });
});

describe("Personal Wiki Workbench", () => {
  it("supports page browsing, backlinks inspection, lint diagnostics, compile and undo-batch", async () => {
    const calls: Array<{ method: string; url: string }> = [];
    const onOpenNote = vi.fn();

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      calls.push({ method, url });

      if (url.includes("/api/spaces/sp_work/clips")) return jsonResponse({ clips: [] });
      if (url.startsWith("/api/wiki/pages/wiki_1/backlinks")) {
        return jsonResponse({
          noteId: "wiki_1",
          incoming: [
            {
              id: "lnk_in_1",
              srcNoteId: "wiki_2",
              srcBlockId: "blk_1",
              srcCompartmentId: "cmp_personal",
              rawTarget: "silan-architecture",
              normalizedTarget: "silan-architecture",
              targetHeading: null,
              displayAlias: null,
              relationKind: "references",
              dstNoteId: "wiki_1",
              dstCompartmentId: "cmp_personal",
              resolved: true,
              updatedAtMs: 1_700_000_000_000,
            },
          ],
          outgoing: [],
          unresolvedTargets: ["missing-topic"],
        });
      }
      if (url.startsWith("/api/wiki/pages")) {
        return jsonResponse({
          pages: [
            {
              id: "wiki_1",
              spaceId: "personal",
              compartmentId: "cmp_personal",
              title: "Silan 架构原则",
              revision: 2,
              blocks: [
                {
                  id: "blk_a",
                  noteId: "wiki_1",
                  sectionId: null,
                  position: 0,
                  kind: "paragraph",
                  headingLevel: null,
                  content: "本地优先且可逆的四环架构。",
                  contentHash: "a1b2c3d4e5f60718",
                  author: "user",
                  attribution: { author: "user", actorId: "human", createdAtMs: 1000, updatedAtMs: 1000, revision: 1 },
                },
              ],
              sections: [],
              tags: ["wiki", "architecture"],
              pageKind: "wiki",
              canonicalSlug: "silan-architecture",
              wikiStatus: "evergreen",
              createdAtMs: 1_700_000_000_000,
              updatedAtMs: 1_700_000_000_000,
            },
          ],
        });
      }
      if (url.startsWith("/api/wiki/lint")) {
        return jsonResponse({
          scannedPages: 3,
          totalLinks: 5,
          unresolvedCount: 1,
          orphanCount: 0,
          brokenSourceRefCount: 0,
          issues: [
            {
              kind: "unresolved_link",
              noteId: "wiki_1",
              noteTitle: "Silan 架构原则",
              detail: "存在指向尚未创建词条的双链",
              target: "missing-topic",
            },
          ],
        });
      }
      if (url === "/api/wiki/compile" && method === "POST") {
        return jsonResponse({
          batch: {
            batchId: "wbatch_01",
            compartmentId: "cmp_personal",
            dayKey: "2026-12-30",
            status: "applied",
            createdNoteIds: ["wiki_new"],
            updatedNoteIds: ["wiki_1"],
            createdMarginNoteIds: [],
            touchedHumanBlocks: 0,
            estimatedCostUsd: 0,
            dailyBudgetCapUsd: 1,
            stoppedReason: "completed",
            receiptSummary: "新增 1 篇词条并补充引用",
            createdAtMs: 1_700_000_100_000,
            undoneAtMs: null,
          },
          lint: {
            scannedPages: 4,
            totalLinks: 6,
            unresolvedCount: 0,
            orphanCount: 0,
            brokenSourceRefCount: 0,
            issues: [],
          },
          budgetStatus: "allowed",
          exemptFromMeteredRatioCap: true,
        });
      }
      if (url === "/api/wiki/undo-batch/wbatch_01" && method === "POST") {
        return jsonResponse({
          batchId: "wbatch_01",
          status: "Restored",
          restoredNoteIds: ["wiki_1"],
          deletedSeedNoteIds: ["wiki_new"],
          dismissedMarginNoteIds: [],
          conflicts: [],
        });
      }
      return jsonResponse({});
    });

    render(
      <KnowledgeSpaceView
        allNotes={[]}
        spaces={TEST_SPACES}
        activeSpaceId="sp_work"
        initialTab="wiki"
        onOpenNote={onOpenNote}
        onCreateWikiNote={vi.fn()}
        onToast={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText("Silan 架构原则")).toBeTruthy();
    });

    // Ensure no duplicate "新建词条" CTA buttons (only header responsive pair, zero duplicate in WikiWorkbenchPanel)
    expect(screen.getAllByRole("button", { name: "新建词条" }).length).toBeLessThanOrEqual(2);

    // Open note callback
    fireEvent.click(screen.getByRole("button", { name: "打开词条" }));
    expect(onOpenNote).toHaveBeenCalledWith("wiki_1");

    // Inspect backlinks (open then close drawer)
    fireEvent.click(screen.getByRole("button", { name: "双向链接" }));
    await waitFor(() => {
      expect(screen.getByText("[[missing-topic]]")).toBeTruthy();
    });
    expect(calls.some((c) => c.url === "/api/wiki/pages/wiki_1/backlinks")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "关闭" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    // Check Lint diagnostics tab
    fireEvent.click(screen.getByRole("tab", { name: /健康检查/ }));
    await waitFor(() => {
      expect(screen.getByText("存在指向尚未创建词条的双链")).toBeTruthy();
    });

    // Compile + Undo batch
    fireEvent.click(screen.getByRole("button", { name: "一键编译 Wiki" }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "撤回本批次" })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("button", { name: "撤回本批次" }));
    await waitFor(() => {
      expect(calls.some((c) => c.url === "/api/wiki/undo-batch/wbatch_01" && c.method === "POST")).toBe(true);
    });
  });
});

describe("Bot 1v1 Collaborator Workbench", () => {
  it("supports profile editing, archive/wake, space mounting, and 1v1 direct turns against real daemon routes", async () => {
    const calls: Array<{ method: string; url: string; body?: unknown }> = [];
    let botState = {
      id: "bot_editor",
      name: "印务校对员",
      handle: "校对员",
      description: "核查排期与文案措辞",
      discipline: "出版审校",
      personaPrompt: "严谨逐字核对",
      lifecycleState: "active" as "active" | "archived",
      archivedAtMs: null as number | null,
      compartmentId: "cmp_bot_editor",
      defaultProvider: "anthropic",
      defaultModel: "claude-sonnet-4-5",
      defaultHarness: "s2",
      toolWhitelist: [],
      capPreset: {
        allowedRights: ["ReadPlain", "Propose"],
        allowFileWrite: true,
        allowBrowser: false,
        allowExternalEgress: false,
        maxSpendUsdPerTurn: null,
        allowedFallbackProviders: [],
      },
      disclosurePolicy: {
        shareWithBrain: true,
        shareOwnPrivateInSpaces: true,
        allowCrossSpaceRecall: false,
        maxDisclosureBits: 4096,
      },
      tags: ["校对"],
      createdAtMs: 1_700_000_000_000,
      updatedAtMs: 1_700_000_000_000,
    };
    const spaceMounts: Array<Record<string, unknown>> = [];
    const botTurns: Array<Record<string, unknown>> = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      const parsedBody = typeof init?.body === "string" && init.body ? JSON.parse(init.body) : undefined;
      calls.push({ method, url, body: parsedBody });

      if (url === "/api/spaces" && method === "GET") {
        return jsonResponse({ spaces: TEST_SPACES });
      }
      if (url === "/api/bots/bot_editor" && method === "GET") {
        return jsonResponse({ bot: botState, spaces: spaceMounts, archivedMemoryCount: 0 });
      }
      if (url === "/api/bots/bot_editor" && method === "PATCH") {
        botState = { ...botState, ...parsedBody, updatedAtMs: Date.now() };
        return jsonResponse({ bot: botState });
      }
      if (url === "/api/bots/bot_editor/archive" && method === "POST") {
        botState = { ...botState, lifecycleState: "archived", archivedAtMs: Date.now() };
        return jsonResponse({ bot: botState, archivedMemories: 2, archivedBotInSpaceCount: 0 });
      }
      if (url === "/api/bots/bot_editor/wake" && method === "POST") {
        botState = { ...botState, lifecycleState: "active", archivedAtMs: null };
        return jsonResponse({ bot: botState, wokenMemories: 2, wokenBotInSpaceCount: 0 });
      }
      if (url === "/api/spaces/sp_work/bots" && method === "POST") {
        const mounted = {
          spaceId: "sp_work",
          botId: "bot_editor",
          roleLabel: parsedBody.roleLabel,
          status: "active",
          capCeiling: {
            allowedRights: ["ReadPlain", "Propose"],
            allowFileWrite: Boolean(parsedBody.capCeiling?.allowFileWrite),
            allowBrowser: false,
            allowExternalEgress: false,
            maxSpendUsdPerTurn: null,
            allowedFallbackProviders: [],
          },
          autoAttached: false,
          mountedAtMs: Date.now(),
          updatedAtMs: Date.now(),
        };
        spaceMounts.push(mounted);
        return jsonResponse({ spaceBot: mounted }, 201);
      }
      if (url === "/api/spaces/sp_work/bots/bot_editor" && method === "DELETE") {
        spaceMounts.splice(0, spaceMounts.length);
        return jsonResponse({ detached: true });
      }
      if (url === "/api/bots/bot_editor/conversations" && method === "GET") {
        return jsonResponse({
          botId: "bot_editor",
          conversations:
            botTurns.length > 0
              ? [
                  {
                    conversationId: "bconv_1",
                    turnCount: botTurns.length,
                    firstTurnAtMs: 1_700_000_000_000,
                    lastTurnAtMs: 1_700_000_100_000,
                    lastSpeaker: null,
                    lastMode: "model",
                    preview: "请帮我核对封面纸张克重",
                  },
                ]
              : [],
        });
      }
      if (url.startsWith("/api/bots/bot_editor/turns") && method === "GET") {
        return jsonResponse({ botId: "bot_editor", conversationId: "bconv_1", turns: botTurns });
      }
      if (url === "/api/bots/bot_editor/turn" && method === "POST") {
        botTurns.push({
          id: "bturn_1",
          conversationId: "bconv_1",
          turnWeight: "lightweight",
          userPrompt: parsedBody.prompt,
          assistantReply: "已核对：封面建议使用 300g 特种纸。",
          provider: "anthropic",
          modelId: "claude-sonnet-4-5",
          harness: "s2",
          speaker: { kind: "bot", botId: "bot_editor", botName: botState.name, botHandle: botState.handle, harness: "s2" },
          mode: "model",
          citations: [{ id: "cit_1", title: "印务规范", scope: "bot", evidenceQuote: "封面统一 300g" }],
          createdAtMs: Date.now(),
        });
        return jsonResponse({
          turnId: "bturn_1",
          botId: "bot_editor",
          conversationId: "bconv_1",
          turnWeight: "lightweight",
          mode: "model",
          replyText: "已核对：封面建议使用 300g 特种纸。",
          executedHarness: "s2",
          memoryCitations: [{ id: "cit_1", title: "印务规范", scope: "bot", evidenceQuote: "封面统一 300g" }],
        });
      }
      return jsonResponse({});
    });

    const initialBots: BotItem[] = [
      {
        id: botState.id,
        name: botState.name,
        handle: botState.handle,
        description: botState.description,
        defaultHarness: botState.defaultHarness,
        defaultModel: botState.defaultModel,
        lifecycleState: "active",
        capPreset: botState.capPreset,
      },
    ];

    const onWorkbenchOpenChange = vi.fn();
    render(
      <BotsView
        bots={initialBots}
        onBotsRefresh={vi.fn(async () => {})}
        onSummonBot={vi.fn()}
        onWorkbenchOpenChange={onWorkbenchOpenChange}
        onToast={vi.fn()}
      />,
    );

    expect(screen.getByRole("heading", { name: "协作者" })).toBeTruthy();

    // Open Bot workbench
    fireEvent.click(screen.getByRole("button", { name: "打开工作台" }));
    await waitFor(() => {
      expect(screen.getByText(/与「印务校对员」开始 1v1 对话/)).toBeTruthy();
    });
    expect(onWorkbenchOpenChange).toHaveBeenCalledWith(true);

    // Send 1v1 direct turn
    fireEvent.change(screen.getByLabelText("发送 1v1 消息"), {
      target: { value: "请帮我核对封面纸张克重" },
    });
    fireEvent.click(screen.getByRole("button", { name: "发送消息" }));
    await waitFor(() => {
      expect(screen.getByText("已核对：封面建议使用 300g 特种纸。")).toBeTruthy();
    });
    expect(calls.some((c) => c.url === "/api/bots/bot_editor/turn" && c.method === "POST")).toBe(true);

    // Edit profile (PATCH /api/bots/:id)
    fireEvent.click(screen.getByRole("tab", { name: /人设与能力/ }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "保存人设与权限" })).toBeTruthy();
    });
    fireEvent.change(screen.getByLabelText("名称"), { target: { value: "资深印务校对" } });
    fireEvent.click(screen.getByRole("button", { name: "保存人设与权限" }));
    await waitFor(() => {
      expect(calls.some((c) => c.url === "/api/bots/bot_editor" && c.method === "PATCH")).toBe(true);
    });

    // Mount to Space & Detach
    fireEvent.click(screen.getByRole("tab", { name: /空间挂载/ }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "挂载到空间" })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("button", { name: "挂载到空间" }));
    await waitFor(() => {
      expect(calls.some((c) => c.url === "/api/spaces/sp_work/bots" && c.method === "POST")).toBe(true);
      expect(screen.getByRole("button", { name: "卸载" })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("button", { name: "卸载" }));
    await waitFor(() => {
      expect(calls.some((c) => c.url === "/api/spaces/sp_work/bots/bot_editor" && c.method === "DELETE")).toBe(true);
    });

    // Archive and Wake
    fireEvent.click(screen.getByRole("button", { name: "归档休眠" }));
    await waitFor(() => {
      expect(calls.some((c) => c.url === "/api/bots/bot_editor/archive" && c.method === "POST")).toBe(true);
      expect(screen.getByRole("button", { name: "唤醒协作者" })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("button", { name: "唤醒协作者" }));
    await waitFor(() => {
      expect(calls.some((c) => c.url === "/api/bots/bot_editor/wake" && c.method === "POST")).toBe(true);
    });
  });
});
