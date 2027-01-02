import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CanvasDocument, CanvasNode, NoteBlock, NoteDocument, Space, SurfaceSpecV1 } from "@silan/contracts";
import { formatActivityActionLabel, formatActivityVersionLabel } from "../src/lib/activity-labels.ts";
import { toInfiniteNode } from "../src/lib/canvas-adapter.ts";
import { buildCommandPaletteItems } from "../src/lib/command-palette.ts";
import { buildWorkspaceGrantDecision, fiberDetailToApproval } from "../src/lib/dock-context.ts";
import { buildLosslessNoteEditOps, daemonBlocksToPaper } from "../src/lib/note-ops.ts";
import {
  automationApi,
  cognitionApi,
  connectorsApi,
  mcpApi,
  mcpMemoryApi,
  sharedSpacesApi,
  silanApi,
  spaceGovernanceApi,
  surfaceTodayApi,
  systemApi,
} from "../src/transport/api.ts";
import { AppSidebar } from "../src/views/AppSidebar.tsx";
import { PaperStudioView } from "../src/views/PaperStudioView.tsx";
import { StudioErrorBoundary } from "../src/views/StudioErrorBoundary.tsx";
import { App } from "../src/App.tsx";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("buildLosslessNoteEditOps", () => {
  it("preserves untouched table and surface blocks losslessly and never emits forged author fields", () => {
    const serverBlocks: NoteBlock[] = [
      {
        id: "blk_para",
        noteId: "note_1",
        sectionId: null,
        kind: "paragraph",
        headingLevel: null,
        content: "周五打样",
        contentHash: "a1b2c3d4e5f60718",
        position: 0,
        author: "user",
        attribution: { author: "user", actorId: "human", createdAtMs: 1000, updatedAtMs: 1000, revision: 1 },
      },
      {
        id: "blk_table",
        noteId: "note_1",
        sectionId: null,
        kind: "table",
        headingLevel: null,
        content: "| 项 | 费 |\n| --- | --- |\n| 封面 | 800 |",
        contentHash: "b1b2c3d4e5f60718",
        position: 1,
        author: "user",
        attribution: { author: "user", actorId: "human", createdAtMs: 1000, updatedAtMs: 1000, revision: 1 },
      },
      {
        id: "blk_surface",
        noteId: "note_1",
        sectionId: null,
        kind: "surface",
        headingLevel: null,
        content: JSON.stringify({ schemaVersion: 1, title: "报价工具" }),
        contentHash: "c1b2c3d4e5f60718",
        position: 2,
        author: "silan",
        attribution: { author: "silan", actorId: "silan", createdAtMs: 1000, updatedAtMs: 1000, revision: 1 },
      },
    ];

    const edited = daemonBlocksToPaper(serverBlocks).map((b) =>
      b.id === "blk_para" ? { ...b, content: "周一打样" } : b,
    );

    const ops = buildLosslessNoteEditOps(serverBlocks, edited);
    expect(ops).toEqual([
      {
        op: "update",
        blockId: "blk_para",
        content: "周一打样",
      },
    ]);

    const serialized = JSON.stringify(ops);
    expect(serialized).not.toContain("author");
    expect(serialized).not.toContain("actorId");
    expect(serialized).not.toContain("blk_table");
    expect(serialized).not.toContain("blk_surface");
  });
});

describe("App shell", () => {
  it("opens directly into the unified workspace without any lock or unlock gate", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      new Response(JSON.stringify({ spaces: [], bots: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );

    render(<App />);
    await waitFor(() => {
      expect(screen.getByText("创建你的第一个空间")).toBeTruthy();
    });
    const sidebar = within(screen.getByLabelText("主侧栏"));
    expect(sidebar.getByText("对话")).toBeTruthy();
    expect(sidebar.getByText("AI 助手")).toBeTruthy();
    expect(sidebar.getByText("今天")).toBeTruthy();
    expect(sidebar.getByText("成果")).toBeTruthy();
    expect(sidebar.getByText("知识库")).toBeTruthy();
    expect(sidebar.queryByText("共享空间")).toBeNull();
    expect(sidebar.getByRole("button", { name: /加入共享空间/ })).toBeTruthy();
    expect(sidebar.getByText("未配置模型")).toBeTruthy();

    const mobileNav = within(screen.getByLabelText("移动端底部切换栏"));
    expect(mobileNav.getByRole("button", { name: "首页" })).toBeTruthy();
    expect(mobileNav.getByRole("button", { name: "今天" })).toBeTruthy();
    expect(mobileNav.getByRole("button", { name: "知识库" })).toBeTruthy();
    expect(mobileNav.getByRole("button", { name: "AI 助手" })).toBeTruthy();
    expect(mobileNav.getByRole("button", { name: "对话" })).toBeTruthy();
    expect(screen.queryByText("解锁工作区")).toBeNull();
  });

  it("shows honest ErrorBanner instead of fake first-space onboarding when workspace bootstrap fails with non-401 error", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/api/auth/session")) {
        return new Response(JSON.stringify({ authenticated: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.includes("/api/workspace/bootstrap")) {
        return new Response(JSON.stringify({ message: "守护进程暂时不可用" }), {
          status: 503,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({}), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    render(<App />);
    await waitFor(() => {
      expect(screen.getByText("无法连接工作区")).toBeTruthy();
    });
    expect(screen.getByText("守护进程暂时不可用")).toBeTruthy();
    expect(screen.queryByText("创建你的第一个空间")).toBeNull();
  });

  it("shows editorial WelcomeView when web session is unauthenticated and enters workspace after token sign-in", async () => {
    let authed = false;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith("/api/auth/session") && method === "GET") {
        return new Response(JSON.stringify({ authenticated: authed }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.endsWith("/api/auth/session") && method === "POST") {
        const body = JSON.parse(String(init?.body ?? "{}")) as { token?: string };
        if (body.token === "valid-token") {
          authed = true;
          return new Response(JSON.stringify({ authenticated: true, principal: "owner" }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response(JSON.stringify({ error: "Unauthorized" }), {
          status: 401,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ spaces: [], bots: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    render(<App />);
    await waitFor(() => {
      expect(screen.getByText("去触碰你本该拥有的一切。")).toBeTruthy();
    });

    const input = screen.getByLabelText("访问令牌");
    fireEvent.change(input, { target: { value: "wrong-token" } });
    fireEvent.click(screen.getByRole("button", { name: "进入工作区" }));

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("访问令牌未通过验证");
    });

    fireEvent.change(input, { target: { value: "valid-token" } });
    fireEvent.click(screen.getByRole("button", { name: "进入工作区" }));

    await waitFor(() => {
      expect(screen.getByText("创建你的第一个空间")).toBeTruthy();
    });
  });

  it("includes Wave 3/4/6 commands, space switching & canvas search in CommandPalette and exposes unified transport barrel", () => {
    const onSelectSpace = vi.fn();
    const onOpenArtifacts = vi.fn();
    const onOpenQuickCapture = vi.fn();
    const onOpenConversationHistory = vi.fn();
    const onOpenSpaceCognition = vi.fn();
    const onOpenSpaceAuthority = vi.fn();
    const onOpenSpaceAutomation = vi.fn();
    const onOpenConnectorsMcp = vi.fn();
    const onOpenSharedSpaces = vi.fn();
    const sampleSpace: Space = {
      id: "sp_editorial",
      name: "秋季刊物",
      description: "编辑排期",
      compartmentId: "cmp_sp_editorial",
      spaceKind: "personal",
      status: "active",
      lifecycleState: "active",
      archivedAtMs: null,
      mountedFolders: [],
      tags: [],
      isCodeSpace: false,
      createdAtMs: 1_700_000_000_000,
      updatedAtMs: 1_700_000_000_000,
    };
    const sampleCanvas: CanvasDocument = {
      id: "cv_moodboard",
      spaceId: "sp_editorial",
      compartmentId: "cmp_sp_editorial",
      title: "封面视觉情绪板",
      kind: "freeform",
      nodes: [],
      edges: [],
      tags: [],
      revision: 1,
      createdAtMs: 1_700_000_000_000,
      updatedAtMs: 1_700_000_000_000,
    };
    const items = buildCommandPaletteItems({
      activeSpace: null,
      spaces: [sampleSpace],
      allNotes: [],
      allCanvases: [sampleCanvas],
      searchHits: [],
      query: "情绪板",
      onSelectSpace,
      onCreateNote: vi.fn(),
      onCreateCanvas: vi.fn(),
      onOpenArtifacts,
      onOpenQuickCapture,
      onSummonSilan: vi.fn(),
      onOpenConversationHistory,
      onOpenSpaceCognition,
      onOpenSpaceAuthority,
      onOpenSpaceAutomation,
      onOpenConnectorsMcp,
      onOpenSharedSpaces,
      onOpenSettings: vi.fn(),
      onOpenNote: vi.fn(),
      onOpenNoteById: vi.fn(),
      onOpenCanvas: vi.fn(),
      onOpenToday: vi.fn(),
    });

    const historyItem = items.find((item) => item.id === "cmd:conversation-history");
    expect(historyItem).toBeDefined();
    expect(historyItem?.label).toBe("对话历史");
    expect(historyItem?.subtitle).toContain("切换或管理当前空间历史会话");
    historyItem?.onSelect();
    expect(onOpenConversationHistory).toHaveBeenCalledTimes(1);

    const waveChecks = [
      ["cmd:artifacts", "成果（全部作品）", onOpenArtifacts],
      ["cmd:quick-capture", "快速录入（语音/文件）", onOpenQuickCapture],
      ["cmd:space-cognition", "空间摘要与复盘", onOpenSpaceCognition],
      ["cmd:space-authority", "空间权限与边界", onOpenSpaceAuthority],
      ["cmd:space-automation", "常用流程与计划", onOpenSpaceAutomation],
      ["cmd:connectors-mcp", "连接与扩展", onOpenConnectorsMcp],
      ["cmd:shared-spaces", "共享空间", onOpenSharedSpaces],
    ] as const;

    for (const [id, label, spy] of waveChecks) {
      const found = items.find((item) => item.id === id);
      expect(found, `missing palette command ${id}`).toBeDefined();
      expect(found?.label).toBe(label);
      found?.onSelect();
      expect(spy).toHaveBeenCalledTimes(1);
    }

    const spaceItem = items.find((item) => item.id === "space:sp_editorial");
    expect(spaceItem?.label).toBe("秋季刊物");
    spaceItem?.onSelect();
    expect(onSelectSpace).toHaveBeenCalledWith("sp_editorial");
    expect(items.some((item) => item.id === "canvas:cv_moodboard")).toBe(true);

    expect(typeof silanApi.getAuthSession).toBe("function");
    expect(typeof systemApi.listPrivacyDevices).toBe("function");
    expect(typeof cognitionApi.listMemories).toBe("function");
    expect(typeof surfaceTodayApi.listMarginNotes).toBe("function");
    expect(typeof spaceGovernanceApi.getSpaceSynthesis).toBe("function");
    expect(typeof spaceGovernanceApi.listSpaceTrustCells).toBe("function");
    expect(typeof connectorsApi.listAccounts).toBe("function");
    expect(typeof mcpApi.listCatalog).toBe("function");
    expect(typeof mcpMemoryApi.listClients).toBe("function");
    expect(typeof sharedSpacesApi.listSpaces).toBe("function");
    expect(typeof automationApi.listPlaybooksV2).toBe("function");
    expect(typeof automationApi.getSeamsState).toBe("function");
  });

  it("forwards surfaceSpec through canvas-adapter and runs surface blocks + margin notes in PaperStudioView", async () => {
    const sampleSpec: SurfaceSpecV1 = {
      version: 1,
      id: "surf_budget",
      title: "印刷预算测算",
      summary: "调整印数查看实时总价",
      primitive: {
        kind: "parameter_tuner",
        inputs: [
          { id: "qty", label: "印数", value: 100, min: 10, max: 1000, step: 10, unit: "本" },
          { id: "price", label: "单价", value: 20, min: 5, max: 100, step: 5, unit: "元" },
        ],
        derived: [
          { id: "total", label: "总价", formula: "qty * price", unit: "元", precision: 0 },
        ],
      },
    };

    const canvasNode: CanvasNode = {
      id: "node_surf_1",
      type: "text",
      x: 10,
      y: 20,
      width: 380,
      height: 320,
      text: "印刷预算测算",
      silan: { surfaceSpec: sampleSpec },
    };

    const infiniteNode = toInfiniteNode(canvasNode, new Map(), {});
    expect(infiniteNode.kind).toBe("surface");
    expect(infiniteNode.data?.surfaceSpec).toEqual(sampleSpec);

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/margin-notes")) {
        return new Response(
          JSON.stringify({
            marginNotes: [
              {
                id: "mn_1",
                spaceId: "sp_book",
                compartmentId: "cmp_book",
                noteId: "note_book",
                sectionId: null,
                blockId: "blk_surf",
                trigger: "folder_new_material",
                collisionFingerprint: "a1b2c3d4e5f60718",
                title: "新报价单已入目录",
                body: "检测到供应商更新了四月纸张报价，可核对单价参数。",
                evidenceQuote: "300g 哑粉纸单价调整为 22 元",
                status: "open",
                ignoreCount: 0,
                estimatedCostUsd: 0,
                createdAtMs: 1_700_000_000_000,
                updatedAtMs: 1_700_000_000_000,
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({}), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    const note: NoteDocument = {
      id: "note_book",
      spaceId: "sp_book",
      compartmentId: "cmp_book",
      title: "春季画册预算",
      revision: 2,
      blocks: [
        {
          id: "blk_surf",
          noteId: "note_book",
          sectionId: null,
          position: 0,
          kind: "surface",
          headingLevel: null,
          content: JSON.stringify(sampleSpec),
          contentHash: "a1b2c3d4e5f60718",
          author: "silan",
          attribution: {
            author: "silan",
            actorId: "silan",
            createdAtMs: 1_700_000_000_000,
            updatedAtMs: 1_700_000_000_000,
            revision: 2,
          },
        },
      ],
      sections: [],
      tags: [],
      createdAtMs: 1_700_000_000_000,
      updatedAtMs: 1_700_000_000_000,
    };

    const origWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1440 });
    try {
      render(
        <PaperStudioView
          note={note}
          spaceName="春季画册"
          title={note.title}
          blocks={daemonBlocksToPaper(note.blocks)}
          saveState="saved"
          conflict={null}
          coverId="sainte-adresse"
          onChangeCover={vi.fn()}
          onTitleChange={vi.fn()}
          onChangeBlock={vi.fn()}
          onAddBlock={vi.fn()}
          onDeleteBlock={vi.fn()}
          onResolveConflict={vi.fn()}
          onAskSilanAboutBlock={vi.fn()}
          onBack={vi.fn()}
          onDeleteNote={vi.fn()}
          onToast={vi.fn()}
        />,
      );

      const runnerSection = screen.getByLabelText("文档内嵌个人工具");
      expect(within(runnerSection).getByText("印刷预算测算")).toBeTruthy();
      expect(within(runnerSection).getByText("2000 元")).toBeTruthy();

      await waitFor(() => {
        expect(screen.getByText("新报价单已入目录")).toBeTruthy();
      });
      expect(screen.getByText(/300g 哑粉纸单价调整为 22 元/)).toBeTruthy();

      fireEvent.click(screen.getByRole("tab", { name: "协作" }));
      await waitFor(() => {
        expect(screen.getByText("导出 Markdown")).toBeTruthy();
      });
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: origWidth });
    }
  });

  it("translates backend activity events and versions, maps grant proposals, and recovers studio errors", () => {
    expect(formatActivityActionLabel({ category: "space", action: "space.created" })).toBe("创建了空间");
    expect(formatActivityActionLabel({ category: "note", action: "note.updated" })).toBe("更新了笔记");
    expect(formatActivityActionLabel({ category: "canvas", action: "canvas.updated" })).toBe("调整了画布");
    expect(formatActivityActionLabel({ category: "commitment", action: "commitment.created" })).toBe("记录了跟进");
    expect(formatActivityActionLabel({ category: "memory", action: "memory.upserted" })).toBe("记住了偏好");
    expect(formatActivityVersionLabel("rev:7")).toBe("第 7 版");
    expect(formatActivityVersionLabel("active")).toBe("进行中");
    expect(formatActivityVersionLabel("proposed")).toBe("待确认");
    expect(formatActivityVersionLabel("completed")).toBe("已完成");
    expect(formatActivityVersionLabel("fulfilled")).toBe("已完成");
    expect(formatActivityVersionLabel("archived")).toBe("已归档");
    expect(formatActivityVersionLabel("cancelled")).toBe("已取消");
    expect(formatActivityVersionLabel("released")).toBe("已取消");
    expect(formatActivityVersionLabel("accepted")).toBe("已采纳");
    expect(formatActivityVersionLabel("dismissed")).toBe("已忽略");
    expect(formatActivityVersionLabel("suspended")).toBe("等待确认");

    const digest = "a".repeat(64);
    const approval = fiberDetailToApproval({
      fiberId: "fib_grant_1",
      spaceId: "sp_1",
      kind: "batch_coedit",
      status: "suspended",
      batchId: "bat_1",
      summary: "批量更新章节目录",
      scopeText: "授权目录：/tmp/book",
      unifiedDiffs: [],
      authorityEpoch: 2,
      mandateFingerprint: digest,
      hasResumeSnapshot: true,
      allowInPlaceTermOverride: true,
      allowedTermOverridePresets: ["once_this_turn", "today", "7d", "until_revoked"],
      grantProposal: {
        spaceId: "sp_1",
        ownerActorId: "human:owner",
        actorScope: "silan:brain",
        actionClass: "s2.files_patch_batch",
        effectClass: "reversible",
        canonicalMountRoot: "/tmp/book",
        authorityEpoch: 2,
        mandateFingerprint: digest,
        term: { kind: "until_revoked" },
        proposalDigestSha256: digest,
      },
      createdAtMs: 1_700_000_000_000,
      updatedAtMs: 1_700_000_000_000,
    });
    expect(approval.grantProposal?.scopeLabel).toBe("/tmp/book");
    expect(approval.grantProposal?.defaultHorizon).toBe("until_revoked");
    expect(buildWorkspaceGrantDecision(approval, { mode: "once" })).toEqual({
      mode: "once",
      proposalDigestSha256: digest,
    });
    expect(buildWorkspaceGrantDecision(approval, { mode: "standing", horizon: "until_revoked" })).toEqual({
      mode: "entrust",
      proposalDigestSha256: digest,
    });

    const Boom = () => {
      throw new Error("editor crashed");
    };
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      render(
        <StudioErrorBoundary label="动态笔记" onBack={vi.fn()}>
          <Boom />
        </StudioErrorBoundary>,
      );
      expect(screen.getByText("动态笔记暂时无法显示")).toBeTruthy();
      expect(screen.getByRole("button", { name: "重新加载" })).toBeTruthy();
    } finally {
      errSpy.mockRestore();
    }
  });

  it("renders archived spaces with one-click wake and shows overflow button when a space exceeds 8 notes", async () => {
    const activeSpace: Space = {
      id: "sp_live",
      name: "日常写作",
      description: "",
      compartmentId: "cmp_sp_live",
      spaceKind: "personal",
      status: "active",
      lifecycleState: "active",
      archivedAtMs: null,
      mountedFolders: [],
      tags: [],
      isCodeSpace: false,
      createdAtMs: 1_700_000_000_000,
      updatedAtMs: 1_700_000_000_000,
    };
    const archivedSpace: Space = {
      ...activeSpace,
      id: "sp_old",
      name: "去年项目",
      compartmentId: "cmp_sp_old",
      lifecycleState: "archived",
      archivedAtMs: 1_700_000_100_000,
    };
    const nineNotes: NoteDocument[] = Array.from({ length: 9 }, (_, i) => ({
      id: `note_${i + 1}`,
      spaceId: "sp_live",
      compartmentId: "cmp_sp_live",
      title: `笔记 ${i + 1}`,
      revision: 1,
      blocks: [],
      sections: [],
      tags: [],
      createdAtMs: 1_700_000_000_000,
      updatedAtMs: 1_700_000_000_000,
    }));
    const onWakeSpace = vi.fn().mockResolvedValue(undefined);
    const onViewAllSpaceArtifacts = vi.fn();

    render(
      <AppSidebar
        spaces={[activeSpace]}
        archivedSpaces={[archivedSpace]}
        activeSpace={activeSpace}
        destination="space"
        allNotes={nineNotes}
        allCanvases={[]}
        activeNoteId={null}
        activeCanvasId={null}
        botCount={0}
        pendingCount={0}
        modelConfigured={false}
        collapsedDesktop={false}
        mobileOpen={false}
        onMobileOpenChange={vi.fn()}
        onSelectDestination={vi.fn()}
        onSelectSpace={vi.fn()}
        onCreateSpace={vi.fn().mockResolvedValue(undefined)}
        onWakeSpace={onWakeSpace}
        onOpenNote={vi.fn()}
        onOpenCanvas={vi.fn()}
        onViewAllSpaceArtifacts={onViewAllSpaceArtifacts}
        onOpenSearch={vi.fn()}
        onOpenSettings={vi.fn()}
      />,
    );

    const sidebar = within(screen.getByLabelText("主侧栏"));
    expect(sidebar.getByText("未配置模型")).toBeTruthy();
    const viewAllBtn = sidebar.getByRole("button", { name: "查看全部 9 项 →" });
    fireEvent.click(viewAllBtn);
    expect(onViewAllSpaceArtifacts).toHaveBeenCalledWith("sp_live");

    fireEvent.click(sidebar.getByRole("button", { name: /已归档空间 \(1\)/ }));
    const wakeBtn = await sidebar.findByRole("button", { name: "唤醒" });
    fireEvent.click(wakeBtn);
    expect(onWakeSpace).toHaveBeenCalledWith("sp_old");
  });
});
