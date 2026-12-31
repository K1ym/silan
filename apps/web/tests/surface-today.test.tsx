import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  DailyCalendarMonthSummary,
  DailySnapshot,
  NoteDocument,
  SurfaceSpecV1,
  TodayPinnedWidget,
} from "@silan/contracts";
import { listMarginNotes } from "../src/transport/surface-today-api.ts";
import { ConversationHistoryDrawer } from "../src/views/ConversationHistoryDrawer.tsx";
import { SurfaceSpecRunner } from "../src/views/SurfaceSpecRunner.tsx";
import { TodayCalendarSection } from "../src/views/TodayCalendarSection.tsx";
import { TodayView } from "../src/views/TodayView.tsx";
import { TodayWidgetsSection } from "../src/views/TodayWidgetsSection.tsx";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function makeNote(id: string, title: string, content: string, revision = 1): NoteDocument {
  return {
    id,
    spaceId: "personal",
    compartmentId: "cmp_daily",
    title,
    revision,
    blocks: [
      {
        id: "blk_1",
        noteId: id,
        sectionId: null,
        position: 0,
        kind: "paragraph",
        headingLevel: null,
        content,
        contentHash: "a1b2c3d4e5f60718",
        author: "user",
        attribution: {
          author: "user",
          actorId: "human_owner",
          createdAtMs: 1_700_000_000_000,
          updatedAtMs: 1_700_000_000_000,
          revision,
        },
      },
    ],
    sections: [],
    tags: ["daily"],
    pageKind: "daily",
    createdAtMs: 1_700_000_000_000,
    updatedAtMs: 1_700_000_000_000,
  };
}

const SAMPLE_TUNER_SPEC: SurfaceSpecV1 = {
  version: 1,
  id: "surf_quote",
  title: "印刷报价测算器",
  summary: "实时调整印量与单价，计算总预算",
  primitive: {
    kind: "parameter_tuner",
    inputs: [
      { id: "qty", label: "印数", value: 100, min: 10, max: 1000, step: 10, unit: "本" },
      { id: "unit_price", label: "单价", value: 25, min: 5, max: 200, step: 5, unit: "元" },
    ],
    derived: [
      { id: "total_cost", label: "预计总价", formula: "round(qty * unit_price, 2)", unit: "元", precision: 2 },
    ],
  },
  binding: {
    source: "space_notes",
    readOnly: true,
    allowArbitraryJsExpression: false,
    spaceId: "sp_book",
    refreshMode: "manual",
    limit: 10,
  },
};

describe("ConversationHistoryDrawer", () => {
  it("loads persisted conversations, displays recovery badges, switches, starts new, and deletes", async () => {
    const deleteCalls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();

      if (url.endsWith("/api/spaces/sp_book/conversations") && method === "GET") {
        return jsonResponse({
          spaceId: "sp_book",
          conversations: [
            {
              conversationId: "conv_1",
              turnCount: 4,
              firstTurnAtMs: 1_700_000_000_000,
              lastTurnAtMs: 1_700_000_100_000,
              lastSpeaker: null,
              lastMode: "model",
              preview: "核对春季画册打样清单",
            },
            {
              conversationId: "conv_2",
              turnCount: 2,
              firstTurnAtMs: 1_700_000_000_000,
              lastTurnAtMs: 1_700_000_050_000,
              lastSpeaker: null,
              lastMode: "model",
              preview: "整理纸张克重对比表",
            },
          ],
        });
      }

      if (url.includes("/api/spaces/sp_book/turns") && url.includes("conversationId=conv_1")) {
        return jsonResponse({
          spaceId: "sp_book",
          conversationId: "conv_1",
          turns: [
            {
              id: "turn_1",
              conversationId: "conv_1",
              turnWeight: "normal",
              userPrompt: "请生成批量修改草案",
              assistantReply: "已准备好批量修改，请确认。",
              provider: "openai",
              modelId: "gpt-4o",
              speaker: null,
              mode: "model",
              citations: [],
              createdAtMs: 1_700_000_100_000,
              recovery: { batchId: "batch_9", suspendedFiberId: "fiber_9" },
            },
          ],
        });
      }

      if (url.includes("/api/spaces/sp_book/turns") && url.includes("conversationId=conv_2")) {
        return jsonResponse({
          spaceId: "sp_book",
          conversationId: "conv_2",
          turns: [],
        });
      }

      if (url.endsWith("/api/spaces/sp_book/conversations/conv_2") && method === "DELETE") {
        deleteCalls.push("conv_2");
        return jsonResponse({
          deleted: true,
          spaceId: "sp_book",
          conversationId: "conv_2",
          deletedTurns: 2,
        });
      }

      return jsonResponse({});
    });

    const onSelectConversation = vi.fn();
    const onStartNewConversation = vi.fn();
    const onResumeRecovery = vi.fn();
    const onDeletedConversation = vi.fn();

    render(
      <ConversationHistoryDrawer
        open
        onOpenChange={vi.fn()}
        spaceId="sp_book"
        spaceName="春季画册"
        activeConversationId="conv_1"
        onSelectConversation={onSelectConversation}
        onStartNewConversation={onStartNewConversation}
        onResumeRecovery={onResumeRecovery}
        onDeletedConversation={onDeletedConversation}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText("核对春季画册打样清单")).toBeTruthy();
      expect(screen.getByText("待恢复确认")).toBeTruthy();
    });

    expect(screen.getByText("4 轮")).toBeTruthy();
    expect(screen.getByText("2 轮")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "继续确认" }));
    expect(onResumeRecovery).toHaveBeenCalledWith({
      conversationId: "conv_1",
      batchId: "batch_9",
      suspendedFiberId: "fiber_9",
    });

    fireEvent.click(screen.getByText("整理纸张克重对比表"));
    await waitFor(() => {
      expect(onSelectConversation).toHaveBeenCalledWith("conv_2", expect.objectContaining({ conversationId: "conv_2" }));
    });

    fireEvent.click(screen.getByRole("button", { name: "开启新对话" }));
    expect(onStartNewConversation).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByLabelText("删除对话 整理纸张克重对比表"));
    fireEvent.click(screen.getByRole("button", { name: "确认删除" }));

    await waitFor(() => {
      expect(deleteCalls).toEqual(["conv_2"]);
      expect(onDeletedConversation).toHaveBeenCalledWith("conv_2");
      expect(screen.queryByText("整理纸张克重对比表")).toBeNull();
    });
  });
});

describe("SurfaceSpecRunner", () => {
  it("evaluates formulas & bindings, validates specs, saves records, and resolves C1 rule evolution", async () => {
    const savedBodies: Record<string, unknown>[] = [];
    const resolveBodies: Record<string, unknown>[] = [];

    const updatedSpec: SurfaceSpecV1 = {
      ...SAMPLE_TUNER_SPEC,
      primitive: {
        kind: "parameter_tuner",
        inputs: SAMPLE_TUNER_SPEC.primitive.kind === "parameter_tuner" ? SAMPLE_TUNER_SPEC.primitive.inputs : [],
        derived: [
          {
            id: "total_cost",
            label: "含税总价",
            formula: "round(qty * unit_price * 1.06, 2)",
            unit: "元",
            precision: 2,
          },
        ],
      },
    };

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();

      if (url.endsWith("/api/surfaces/validate") && method === "POST") {
        return jsonResponse({ valid: true, spec: SAMPLE_TUNER_SPEC, markdown: "### 印刷报价测算器" });
      }
      if (url.endsWith("/api/spaces/sp_book/surfaces/evaluate-binding") && method === "POST") {
        return jsonResponse({
          evaluation: {
            source: "space_notes",
            spaceId: "sp_book",
            readOnly: true,
            allowArbitraryJsExpression: false,
            totalMatched: 1,
            returnedCount: 1,
            items: [{ title: "纸厂询价记录", updated: "2026-12-30" }],
            evaluatedAtMs: 1_700_000_200_000,
          },
        });
      }
      if (url.endsWith("/api/spaces/sp_book/canvases/cnv_1/nodes/node_1/records") && method === "GET") {
        return jsonResponse({
          layers: {
            version: 1,
            artifactId: "surf_quote",
            spaceId: "sp_book",
            canvasId: "cnv_1",
            nodeId: "node_1",
            ruleLayer: {
              ruleVersion: 1,
              extraInputs: [],
              derivedFormulas: [],
              privilegeDelta: "none",
              grantedNewCapabilities: [],
            },
            humanOverrideLayer: { manualOverrides: { qty: 100 }, lockedByHuman: true },
            historicalRecordsLayer: { records: [] },
          },
          records: [],
          ruleVersion: 1,
          manualOverrides: { qty: 100 },
        });
      }
      if (url.endsWith("/api/spaces/sp_book/canvases/cnv_1/nodes/node_1/records") && method === "POST") {
        const parsed = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        savedBodies.push(parsed);
        return jsonResponse(
          {
            record: {
              recordId: "rec_1",
              label: String(parsed.label),
              ruleVersionUsed: 1,
              inputsSnapshot: { qty: 120, unit_price: 25 },
              derivedOutputs: { total_cost: 3000 },
              immutable: true,
              savedAtMs: 1_700_000_300_000,
            },
          },
          201,
        );
      }
      if (url.endsWith("/api/spaces/sp_book/canvases/cnv_1/nodes/node_1/evolve-rules/preview") && method === "POST") {
        return jsonResponse({
          preview: {
            proposalId: "prop_1",
            canvasId: "cnv_1",
            nodeId: "node_1",
            currentRuleVersion: 1,
            proposedRuleVersion: 2,
            privilegeDelta: "none",
            grantedNewCapabilities: [],
            preservedHumanOverrides: { qty: 120 },
            untouchedHistoricalRecordIds: ["rec_1"],
            activeBeforeOutputs: { total_cost: 3000 },
            activeAfterOutputs: { total_cost: 3180 },
            previewSpec: updatedSpec,
            previewMarkdown: "### 印刷报价测算器\n含税总价: 3180",
            persistedToDisk: false,
          },
        });
      }
      if (url.endsWith("/api/spaces/sp_book/canvases/cnv_1/nodes/node_1/evolve-rules/resolve") && method === "POST") {
        const parsed = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        resolveBodies.push(parsed);
        return jsonResponse({
          result: {
            decision: "adopt",
            applied: true,
            ruleVersion: 2,
            privilegeDelta: "none",
            grantedNewCapabilities: [],
            preservedHumanOverrides: { qty: 120 },
            untouchedHistoricalRecordCount: 1,
            activeOutputs: { total_cost: 3180 },
            updatedSpec,
            canvasRevision: 4,
            savedActiveRecord: null,
          },
        });
      }
      return jsonResponse({});
    });

    const onSpecUpdated = vi.fn();
    render(
      <SurfaceSpecRunner
        spec={SAMPLE_TUNER_SPEC}
        spaceId="sp_book"
        canvasId="cnv_1"
        nodeId="node_1"
        canvasRevision={3}
        onSpecUpdated={onSpecUpdated}
      />,
    );

    // Initial live formula evaluation: 100 * 25 = 2500.00
    expect(screen.getByText("2500.00 元")).toBeTruthy();

    // Update qty input -> live recalculation: 120 * 25 = 3000.00
    fireEvent.change(screen.getByLabelText("印数"), { target: { value: "120" } });
    expect(screen.getByText("3000.00 元")).toBeTruthy();

    // Validate spec via POST /api/surfaces/validate
    fireEvent.click(screen.getByRole("button", { name: "校验结构" }));
    await waitFor(() => {
      expect(screen.getByText("结构有效")).toBeTruthy();
    });

    // Evaluate binding via POST /api/spaces/sp_book/surfaces/evaluate-binding
    fireEvent.click(screen.getByRole("button", { name: "刷新数据" }));
    await waitFor(() => {
      expect(screen.getByText(/纸厂询价记录/)).toBeTruthy();
    });

    // Switch to Records tab and save an immutable execution record
    fireEvent.click(screen.getByRole("tab", { name: /历史记录/ }));
    fireEvent.change(screen.getByLabelText("记录名称"), { target: { value: "三月首印报价" } });
    fireEvent.click(screen.getByRole("button", { name: "保存执行记录" }));

    await waitFor(() => {
      expect(screen.getByText("三月首印报价")).toBeTruthy();
    });
    expect(savedBodies).toHaveLength(1);
    expect(JSON.stringify(savedBodies[0])).not.toContain("author");
    expect(JSON.stringify(savedBodies[0])).not.toContain("actorId");

    // Switch to Rule Evolution tab -> preview -> adopt
    fireEvent.click(screen.getByRole("tab", { name: "规则演进" }));
    fireEvent.change(screen.getByLabelText("显示名称"), { target: { value: "含税总价" } });
    fireEvent.change(screen.getByLabelText("安全计算公式"), {
      target: { value: "round(qty * unit_price * 1.06, 2)" },
    });
    fireEvent.change(screen.getByLabelText("变更说明"), { target: { value: "计入 6% 税率" } });
    fireEvent.click(screen.getByRole("button", { name: "预览规则演进" }));

    await waitFor(() => {
      expect(screen.getByText("无新增权限 · 纯公式演进")).toBeTruthy();
      expect(screen.getByText("1 条历史记录保持冻结")).toBeTruthy();
      expect(screen.getByText("3180")).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "采纳新规则" }));
    await waitFor(() => {
      expect(onSpecUpdated).toHaveBeenCalledWith(
        updatedSpec,
        expect.objectContaining({ decision: "adopt", ruleVersion: 2 }),
      );
      expect(screen.getByText("规则 v2")).toBeTruthy();
      expect(screen.getByText("3180.00 元")).toBeTruthy();
    });
    expect(resolveBodies[0]?.decision).toBe("adopt");
  });

  it("renders checklist_plan, structured_table, and diff_preview cleanly", () => {
    const checklistSpec: SurfaceSpecV1 = {
      version: 1,
      id: "surf_check",
      title: "发布前核对",
      primitive: {
        kind: "checklist_plan",
        items: [
          { id: "c1", label: "确认封面色卡", checked: false, ownerDirection: "owed_by_me" },
          { id: "c2", label: "纸厂回传打样", checked: true, ownerDirection: "owed_to_me" },
        ],
      },
    };
    const onStateChange = vi.fn();
    render(<SurfaceSpecRunner spec={checklistSpec} onStateChange={onStateChange} />);
    expect(screen.getByText("已完成 1 / 2")).toBeTruthy();
    fireEvent.click(screen.getByRole("switch", { name: "切换 确认封面色卡" }));
    expect(onStateChange).toHaveBeenCalledWith({ c1: true });
    expect(screen.getByText("已完成 2 / 2")).toBeTruthy();
  });
});

describe("TodayCalendarSection", () => {
  it("fetches calendar month data, switches months, and opens or creates daily note on click", async () => {
    const requestedMonths: string[] = [];
    const createdDates: string[] = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();

      if (url.includes("/api/today/calendar")) {
        const parsedUrl = new URL(url, "http://localhost");
        const month = parsedUrl.searchParams.get("month") ?? "2026-12";
        requestedMonths.push(month);
        const body: DailyCalendarMonthSummary = {
          month,
          days: [
            {
              date: `${month}-10`,
              noteId: "note_day_10",
              hasNote: true,
              blockCount: 2,
              memoryCount: 1,
              wikiUpdateCount: 0,
              followupCount: 2,
            },
          ],
        };
        return jsonResponse(body);
      }

      if (url.includes("/api/today/note/2026-12-10") && method === "GET") {
        const snap: DailySnapshot = {
          date: "2026-12-10",
          note: makeNote("note_day_10", "2026-12-10 每日页", "周四会议纪要"),
          distilledMemories: [],
          wikiUpdates: [],
          followups: { owedByMe: [], owedToMe: [] },
          lastCompileReceipt: null,
        };
        return jsonResponse(snap);
      }

      if (url.includes("/api/today/note/2026-12-12") && method === "GET") {
        const snap: DailySnapshot = {
          date: "2026-12-12",
          note: null,
          distilledMemories: [],
          wikiUpdates: [],
          followups: { owedByMe: [], owedToMe: [] },
          lastCompileReceipt: null,
        };
        return jsonResponse(snap);
      }

      if (url.endsWith("/api/today/note/2026-12-12") && method === "PUT") {
        createdDates.push("2026-12-12");
        return jsonResponse({ note: makeNote("note_day_12", "2026-12-12 每日页", "") });
      }

      return jsonResponse({});
    });

    const onOpenNote = vi.fn();
    render(<TodayCalendarSection selectedDate="2026-12-10" onOpenNote={onOpenNote} />);

    await waitFor(() => {
      expect(screen.getByLabelText("2026-12-10，已有每日页，2 项跟进")).toBeTruthy();
    });

    fireEvent.click(screen.getByLabelText("2026-12-10，已有每日页，2 项跟进"));
    await waitFor(() => {
      expect(onOpenNote).toHaveBeenCalledWith("note_day_10");
    });

    // Click a date without existing note -> ensures / creates via PUT and opens
    fireEvent.click(screen.getByLabelText("2026-12-12"));
    await waitFor(() => {
      expect(createdDates).toEqual(["2026-12-12"]);
      expect(onOpenNote).toHaveBeenCalledWith("note_day_12");
    });

    fireEvent.click(screen.getByLabelText("上个月"));
    await waitFor(() => {
      expect(requestedMonths).toContain("2026-11");
    });
  });
});

describe("TodayWidgetsSection", () => {
  it("lists, adds, renames, opens target note, and deletes persisted widgets", async () => {
    let widgetsStore: TodayPinnedWidget[] = [
      {
        id: "twdg_1",
        title: "本周跟进清单",
        position: 0,
        spaceId: "sp_book",
        compartmentId: "cmp_daily",
        sourceCompartmentId: "cmp_book",
        canvasId: null,
        noteId: "note_linked_1",
        nodeId: null,
        surfaceSpec: {
          version: 1,
          id: "surf_w1",
          title: "本周跟进清单",
          summary: "聚焦关键节点",
          primitive: {
            kind: "checklist_plan",
            items: [{ id: "i1", label: "校对封底文字", checked: false }],
          },
        },
        binding: null,
        pinnedByActorId: "human_owner",
        createdAtMs: 1_700_000_000_000,
        updatedAtMs: 1_700_000_000_000,
      },
    ];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();

      if (url.endsWith("/api/today/widgets") && method === "GET") {
        return jsonResponse({
          widgets: widgetsStore,
          recommendedMaxWidgets: 4,
          exceedsRecommendedCap: widgetsStore.length > 4,
          softCapHint: null,
        });
      }
      if (url.endsWith("/api/today/widgets") && method === "POST") {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          title: string;
          spaceId: string;
          surfaceSpec: SurfaceSpecV1;
        };
        const created: TodayPinnedWidget = {
          id: "twdg_2",
          title: body.title,
          position: widgetsStore.length,
          spaceId: body.spaceId,
          compartmentId: "cmp_daily",
          sourceCompartmentId: "cmp_book",
          canvasId: null,
          noteId: null,
          nodeId: null,
          surfaceSpec: body.surfaceSpec,
          binding: null,
          pinnedByActorId: "human_owner",
          createdAtMs: 1_700_000_100_000,
          updatedAtMs: 1_700_000_100_000,
        };
        widgetsStore = [...widgetsStore, created];
        return jsonResponse(
          {
            widget: created,
            totalPinned: widgetsStore.length,
            recommendedMaxWidgets: 4,
            exceedsRecommendedCap: false,
            softCapHint: null,
          },
          201,
        );
      }
      if (url.endsWith("/api/today/widgets/twdg_1") && method === "PATCH") {
        const body = JSON.parse(String(init?.body ?? "{}")) as { title?: string };
        widgetsStore = widgetsStore.map((w) =>
          w.id === "twdg_1" ? { ...w, title: body.title ?? w.title } : w,
        );
        return jsonResponse({ widget: widgetsStore[0] });
      }
      if (url.endsWith("/api/today/widgets/twdg_2") && method === "DELETE") {
        widgetsStore = widgetsStore.filter((w) => w.id !== "twdg_2");
        return jsonResponse({ deleted: true, widgetId: "twdg_2" });
      }
      return jsonResponse({});
    });

    const onOpenNoteById = vi.fn();
    render(
      <TodayWidgetsSection
        activeSpaceId="sp_book"
        onOpenNoteById={onOpenNoteById}
        onToast={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText("本周跟进清单")).toBeTruthy();
      expect(screen.getByText("1 / 4")).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "打开关联笔记" }));
    expect(onOpenNoteById).toHaveBeenCalledWith("note_linked_1");

    // Rename widget via PATCH
    fireEvent.click(screen.getByLabelText("重命名 本周跟进清单"));
    fireEvent.change(screen.getByLabelText("编辑工具名称"), { target: { value: "画册跟进清单" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => {
      expect(screen.getByText("画册跟进清单")).toBeTruthy();
    });

    // Add widget via POST
    fireEvent.click(screen.getByRole("button", { name: "固定工具" }));
    fireEvent.change(screen.getByLabelText("工具名称"), { target: { value: "预算测算" } });
    fireEvent.click(screen.getByRole("button", { name: "固定到今天" }));
    await waitFor(() => {
      expect(screen.getByText("预算测算")).toBeTruthy();
      expect(screen.getByText("2 / 4")).toBeTruthy();
    });

    // Delete added widget via DELETE
    fireEvent.click(screen.getByLabelText("取消固定 预算测算"));
    await waitFor(() => {
      expect(screen.queryByText("预算测算")).toBeNull();
      expect(screen.getByText("1 / 4")).toBeTruthy();
    });
  });
});

describe("TodayView & margin-notes client", () => {
  it("composes Tabs, TodayCalendarSection, TodayWidgetsSection, daily note save, and commitments", async () => {
    const savedDailyBodies: unknown[] = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();

      if (url.includes("/api/today/calendar")) {
        return jsonResponse({ month: "2026-12", days: [] });
      }
      if (url.endsWith("/api/today/widgets") && method === "GET") {
        return jsonResponse({
          widgets: [],
          recommendedMaxWidgets: 4,
          exceedsRecommendedCap: false,
          softCapHint: null,
        });
      }
      if (url.includes("/api/today/note/") && method === "GET") {
        return jsonResponse({
          date: "2026-12-30",
          note: makeNote("note_today", "今日页", "晨间规划", 1),
          distilledMemories: [],
          wikiUpdates: [],
          followups: { owedByMe: [], owedToMe: [] },
          lastCompileReceipt: null,
        });
      }
      if (url.includes("/api/today/note/") && method === "PUT") {
        savedDailyBodies.push(JSON.parse(String(init?.body ?? "{}")));
        return jsonResponse({ note: makeNote("note_today", "今日页", "晨间规划与下午复盘", 2) });
      }
      if (url.includes("/api/margin-notes")) {
        return jsonResponse({ marginNotes: [] });
      }
      return jsonResponse({});
    });

    const onCreateCommitment = vi.fn().mockResolvedValue(undefined);
    const onToggleCommitment = vi.fn().mockResolvedValue(undefined);
    const onOpenNoteById = vi.fn();
    const onToast = vi.fn();

    render(
      <TodayView
        activeSpaceId="sp_book"
        commitments={[
          {
            id: "cmt_1",
            spaceId: "sp_book",
            title: "发送打样确认邮件",
            direction: "owed_by_me",
            status: "accepted",
            createdAtMs: 1_700_000_000_000,
            updatedAtMs: 1_700_000_000_000,
          },
        ]}
        widgets={[]}
        onCreateCommitment={onCreateCommitment}
        onToggleCommitment={onToggleCommitment}
        onOpenNoteById={onOpenNoteById}
        onToast={onToast}
      />,
    );

    await waitFor(() => {
      const editor = screen.getByLabelText("当日每日页内容") as HTMLTextAreaElement;
      expect(editor.value).toBe("晨间规划");
    });

    fireEvent.change(screen.getByLabelText("当日每日页内容"), {
      target: { value: "晨间规划与下午复盘" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => {
      expect(savedDailyBodies).toHaveLength(1);
      expect(onToast).toHaveBeenCalledWith("每日页已保存于本机");
    });

    // Switch to 双向跟进 tab
    fireEvent.click(screen.getByRole("tab", { name: /双向跟进/ }));
    fireEvent.change(screen.getByLabelText("新增跟进事项"), {
      target: { value: "跟进物流单号" },
    });
    fireEvent.click(screen.getByRole("button", { name: "添加" }));

    await waitFor(() => {
      expect(onCreateCommitment).toHaveBeenCalledWith({
        title: "跟进物流单号",
        direction: "owed_by_me",
      });
    });

    // Verify listMarginNotes client route
    const marginRes = await listMarginNotes({ spaceId: "sp_book", includeClosed: false });
    expect(marginRes.marginNotes).toEqual([]);
  });

  it("excludes cancelled/released commitments from TodayView pending followups and debounces daily note auto-save", async () => {
    const savedDailyBodies: Array<{ blocks?: Array<{ content?: string }> }> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.includes("/api/today/calendar")) return jsonResponse({ month: "2026-12", days: [] });
      if (url.endsWith("/api/today/widgets") && method === "GET") return jsonResponse({ widgets: [], recommendedMaxWidgets: 4, exceedsRecommendedCap: false, softCapHint: null });
      if (url.includes("/api/today/note/") && method === "GET") return jsonResponse({ date: "2026-12-30", note: makeNote("note_auto", "今日页", "初稿记录", 1), distilledMemories: [], wikiUpdates: [], followups: { owedByMe: [], owedToMe: [] }, lastCompileReceipt: null });
      if (url.includes("/api/today/note/") && method === "PUT") {
        const parsed = JSON.parse(String(init?.body ?? "{}")) as { blocks?: Array<{ content?: string }> };
        savedDailyBodies.push(parsed);
        return jsonResponse({ note: makeNote("note_auto", "今日页", parsed.blocks?.[0]?.content ?? "", 2) });
      }
      return jsonResponse({});
    });
    const base = { spaceId: "sp_book", direction: "owed_by_me" as const, createdAtMs: 1_700_000_000_000, updatedAtMs: 1_700_000_000_000 };
    render(<TodayView activeSpaceId="sp_book" commitments={[{ ...base, id: "c1", title: "核对最终印刷样张", status: "accepted" }, { ...base, id: "c2", title: "已取消的旧会议安排", status: "cancelled" }, { ...base, id: "c3", title: "已解除的临时委托", status: "released" }, { ...base, id: "c4", title: "已完成的纸张寄送", status: "fulfilled" }]} widgets={[]} onCreateCommitment={vi.fn().mockResolvedValue(undefined)} onToggleCommitment={vi.fn().mockResolvedValue(undefined)} onOpenNoteById={vi.fn()} onToast={vi.fn()} />);
    await waitFor(() => expect((screen.getByLabelText("当日每日页内容") as HTMLTextAreaElement).value).toBe("初稿记录"));
    const pendingBox = within(screen.getByLabelText("今日待跟进"));
    expect(pendingBox.getByText("全部 1 项")).toBeTruthy();
    expect(pendingBox.getByText("核对最终印刷样张")).toBeTruthy();
    expect(pendingBox.queryByText("已取消的旧会议安排")).toBeNull();
    expect(pendingBox.queryByText("已解除的临时委托")).toBeNull();
    expect(pendingBox.queryByText("已完成的纸张寄送")).toBeNull();
    fireEvent.change(screen.getByLabelText("当日每日页内容"), { target: { value: "通勤路上记下新想法" } });
    await waitFor(() => { expect(savedDailyBodies).toHaveLength(1); expect(savedDailyBodies[0]?.blocks?.[0]?.content).toBe("通勤路上记下新想法"); expect(screen.getByText(/已自动保存于本机/)).toBeTruthy(); }, { timeout: 2500 });
  });

  it("pins an existing note directly to TodayWidgetsSection via POST /api/today/widgets", async () => {
    const postBodies: Array<Record<string, unknown>> = [];
    const existingNote = { ...makeNote("note_existing_99", "季度复盘提纲", "核对核心里程碑与预算偏差"), spaceId: "sp_book" };
    const spBook = { id: "sp_book", name: "画册出版", compartmentId: "cmp_book", description: "", spaceKind: "personal" as const, isCodeSpace: false, tags: [], status: "active" as const, lifecycleState: "active" as const, archivedAtMs: null, mountedFolders: [], createdAtMs: 1_700_000_000_000, updatedAtMs: 1_700_000_000_000 };
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith("/api/today/widgets") && method === "GET") return jsonResponse({ widgets: [], recommendedMaxWidgets: 4, exceedsRecommendedCap: false, softCapHint: null });
      if (url.endsWith("/api/today/widgets") && method === "POST") {
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        postBodies.push(body);
        return jsonResponse({ widget: { id: "twdg_existing_1", title: String(body.title), position: 0, spaceId: String(body.spaceId), compartmentId: "cmp_daily", sourceCompartmentId: "cmp_book", canvasId: null, noteId: String(body.noteId), nodeId: null, surfaceSpec: body.surfaceSpec as SurfaceSpecV1, binding: null, pinnedByActorId: "human_owner", createdAtMs: 1_700_000_100_000, updatedAtMs: 1_700_000_100_000 }, totalPinned: 1, recommendedMaxWidgets: 4, exceedsRecommendedCap: false, softCapHint: null }, 201);
      }
      return jsonResponse({});
    });
    const onOpenNoteById = vi.fn();
    render(<TodayWidgetsSection activeSpaceId="sp_book" spaces={[spBook]} notesBySpace={{ sp_book: [existingNote] }} canvasesBySpace={{ sp_book: [] }} onOpenNoteById={onOpenNoteById} onToast={vi.fn()} />);
    await waitFor(() => expect(screen.getByText("尚未固定今日工具")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "固定一个工具" }));
    fireEvent.click(screen.getByLabelText("展开建议列表"));
    fireEvent.click(await screen.findByRole("option", { name: /季度复盘提纲/ }));
    fireEvent.click(screen.getByRole("button", { name: "固定到今天" }));
    await waitFor(() => { expect(postBodies[0]).toMatchObject({ spaceId: "sp_book", noteId: "note_existing_99", title: "季度复盘提纲" }); expect(screen.getByRole("button", { name: "打开关联笔记" })).toBeTruthy(); });
    fireEvent.click(screen.getByRole("button", { name: "打开关联笔记" }));
    expect(onOpenNoteById).toHaveBeenCalledWith("note_existing_99");
  });
});
