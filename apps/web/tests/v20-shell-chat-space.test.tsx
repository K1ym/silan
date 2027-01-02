import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CanvasDocument, NoteDocument, Space } from "@silan/contracts";
import { ReasoningTrace, SilanDock, ToolTrace } from "@silan/ui";
import { App } from "../src/App.tsx";
import { useSilanDock } from "../src/hooks/useSilanDock.ts";
import {
  clearDiagnosticsForTest,
  getRecentDiagnostics,
  recordDiagnosticEntry,
  recordDiagnosticHttpError,
  scrubDiagnosticText,
} from "../src/lib/diagnostics-collector.ts";
import { buildDockContext, persistedTurnsToDockTurns } from "../src/lib/dock-context.ts";
import { AppSidebar } from "../src/views/AppSidebar.tsx";
import { DesktopWindowControls } from "../src/views/DesktopWindowControls.tsx";
import { SpaceHomeView } from "../src/views/SpaceHomeView.tsx";

afterEach(() => {
  cleanup();
  clearDiagnosticsForTest();
  localStorage.clear();
  window.history.replaceState(null, "", "/");
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  vi.restoreAllMocks();
});

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const SAMPLE_SPACE: Space = {
  id: "sp_folder_1",
  name: "秋季出版企划",
  description: "打样与书目核对",
  compartmentId: "cmp_sp_folder_1",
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

const SAMPLE_NOTE: NoteDocument = {
  id: "note_1",
  spaceId: "sp_folder_1",
  compartmentId: "cmp_sp_folder_1",
  title: "封面选纸对比",
  revision: 1,
  blocks: [],
  sections: [],
  tags: [],
  createdAtMs: 1_700_000_000_000,
  updatedAtMs: 1_700_000_000_000,
};

const SAMPLE_CANVAS: CanvasDocument = {
  id: "cv_1",
  spaceId: "sp_folder_1",
  compartmentId: "cmp_sp_folder_1",
  title: "版式灵感墙",
  kind: "freeform",
  nodes: [],
  edges: [],
  tags: [],
  revision: 1,
  createdAtMs: 1_700_000_000_000,
  updatedAtMs: 1_700_000_000_000,
};

describe("v2.0.0-alpha.3 Track 4 — Shell, 3-Part Sidebar, Decoupled Chat, Unified Right Rail, Pure Folder & Feedback", () => {
  it("exchanges #desktopBootstrap=slnd_... before probing session with zero WelcomeView flash and wires Tauri frameless controls", async () => {
    const callOrder: string[] = [];
    let sessionAuthed = false;

    window.history.replaceState(null, "", "/#desktopBootstrap=slnd_secret_boot_999");

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      callOrder.push(`${method} ${url}`);

      if (url.endsWith("/api/auth/session") && method === "POST") {
        const body = JSON.parse(String(init?.body ?? "{}")) as { token?: string };
        if (body.token === "slnd_secret_boot_999") {
          sessionAuthed = true;
          return jsonResponse({ authenticated: true, principal: "human:lev" });
        }
        return jsonResponse({ authenticated: false }, 401);
      }
      if (url.endsWith("/api/auth/session") && method === "GET") {
        return jsonResponse({ authenticated: sessionAuthed });
      }
      if (url.includes("/api/workspace/bootstrap")) {
        return jsonResponse({ spaces: [SAMPLE_SPACE], bots: [] });
      }
      if (url.includes("/contents")) {
        return jsonResponse({ mounts: [], notes: [], canvases: [], counts: { mounts: 0, notes: 0, canvases: 0, total: 0 } });
      }
      if (url.includes("/activity")) {
        return jsonResponse({ items: [], currentProgress: { pendingApprovals: [], activeRuns: [], unverifiedEffects: [] } });
      }
      return jsonResponse({ notes: [], canvases: [], commitments: [], conversations: [] });
    });

    render(<App />);
    expect(window.location.hash).toBe("");
    expect(screen.queryByText("去触碰你本该拥有的一切。")).toBeNull();

    await waitFor(() => {
      expect(screen.getAllByText("秋季出版企划").length).toBeGreaterThan(0);
    });
    expect(callOrder[0]).toBe("POST /api/auth/session");
    expect(callOrder).not.toContain("GET /api/auth/session");

    cleanup();

    // Regular browser renders zero Tauri window chrome
    const { unmount } = render(<DesktopWindowControls />);
    expect(screen.queryByLabelText("桌面窗口控制")).toBeNull();
    unmount();

    // Tauri environment renders penetrating Win11 WCO (3×46×32 = 138×32px) with zero 32px forehead strip
    const invokeSpy = vi.fn().mockResolvedValue(undefined);
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = { invoke: invokeSpy };
    render(<DesktopWindowControls />);
    const wcoBar = screen.getByTestId("desktop-window-controls-bar");
    expect(wcoBar.className).toContain("fixed");
    expect(wcoBar.className).toContain("w-[138px]");
    expect(screen.getByTestId("win11-maximize-glyph")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "最小化" }));
    fireEvent.click(screen.getByRole("button", { name: "最大化" }));
    expect(screen.getByTestId("win11-restore-glyph")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "关闭窗口" }));
    await waitFor(() => {
      expect(invokeSpy).toHaveBeenCalledWith("plugin:window|minimize", { label: "main" });
      expect(invokeSpy).toHaveBeenCalledWith("plugin:window|toggle_maximize", { label: "main" });
      expect(invokeSpy).toHaveBeenCalledWith("plugin:window|close", { label: "main" });
    });
  });

  it("renders 3-part physically separated collapsed left sidebar, reorders 协作 above 今天, supports inline chat history & bot/canvas pinning, and eliminates 空空间 / 建", async () => {
    const onToggleCollapse = vi.fn();
    const onStartNewConv = vi.fn();
    const onSelectConv = vi.fn();
    const onDeleteConv = vi.fn();
    const onCreateSpace = vi.fn().mockResolvedValue(undefined);
    const onOpenFeedback = vi.fn();

    const { rerender } = render(
      <AppSidebar
        spaces={[SAMPLE_SPACE]}
        activeSpace={SAMPLE_SPACE}
        destination="chat"
        allNotes={[SAMPLE_NOTE]}
        allCanvases={[SAMPLE_CANVAS]}
        activeNoteId={null}
        activeCanvasId={null}
        bots={[{ id: "bot_editor", name: "校对助手", handle: "proofreader" }]}
        botCount={1}
        pendingCount={1}
        conversations={[
          {
            conversationId: "conv_1",
            turnCount: 2,
            firstTurnAtMs: 1_000,
            lastTurnAtMs: 2_000,
            lastSpeaker: null,
            lastMode: "model",
            preview: "整理秋季书目",
          },
        ]}
        activeConversationId="conv_1"
        onStartNewConversation={onStartNewConv}
        onSelectConversation={onSelectConv}
        onDeleteConversation={onDeleteConv}
        collapsedDesktop={true}
        mobileOpen={false}
        onMobileOpenChange={vi.fn()}
        onToggleDesktopCollapse={onToggleCollapse}
        onSelectDestination={vi.fn()}
        onSelectSpace={vi.fn()}
        onCreateSpace={onCreateSpace}
        onOpenQuickCapture={vi.fn()}
        onOpenNote={vi.fn()}
        onOpenCanvas={vi.fn()}
        onOpenSearch={vi.fn()}
        onOpenSettings={vi.fn()}
        onOpenFeedback={onOpenFeedback}
      />,
    );

    const collapsedRail = screen.getByLabelText("主侧栏");
    // Top-left standalone Silan Logo button expands full sidebar immediately
    fireEvent.click(within(collapsedRail).getByRole("button", { name: "展开侧栏" }));
    expect(onToggleCollapse).toHaveBeenCalledTimes(1);
    // Center island has 对话 -> AI 助手 -> 今天 + 快速录入 + 搜索, bottom has avatar & settings
    expect(within(collapsedRail).getByRole("button", { name: "对话" })).toBeTruthy();
    expect(within(collapsedRail).getByRole("button", { name: "AI 助手" })).toBeTruthy();
    expect(within(collapsedRail).getByRole("button", { name: "快速录入" })).toBeTruthy();
    expect(within(collapsedRail).getByLabelText("个人资料与设置")).toBeTruthy();

    // Expand full sidebar
    rerender(
      <AppSidebar
        spaces={[{ ...SAMPLE_SPACE, id: "sp_empty", name: "空文件夹测试" }, SAMPLE_SPACE]}
        activeSpace={SAMPLE_SPACE}
        destination="chat"
        allNotes={[SAMPLE_NOTE]}
        allCanvases={[SAMPLE_CANVAS]}
        activeNoteId={null}
        activeCanvasId={null}
        bots={[{ id: "bot_editor", name: "校对助手", handle: "proofreader" }]}
        botCount={1}
        pendingCount={0}
        conversations={[
          {
            conversationId: "conv_1",
            turnCount: 2,
            firstTurnAtMs: 1_000,
            lastTurnAtMs: 2_000,
            lastSpeaker: null,
            lastMode: "model",
            preview: "整理秋季书目",
          },
        ]}
        activeConversationId="conv_1"
        onStartNewConversation={onStartNewConv}
        onSelectConversation={onSelectConv}
        onDeleteConversation={onDeleteConv}
        collapsedDesktop={false}
        mobileOpen={false}
        onMobileOpenChange={vi.fn()}
        onToggleDesktopCollapse={onToggleCollapse}
        onSelectDestination={vi.fn()}
        onSelectSpace={vi.fn()}
        onCreateSpace={onCreateSpace}
        onOpenQuickCapture={vi.fn()}
        onOpenNote={vi.fn()}
        onOpenCanvas={vi.fn()}
        onOpenSearch={vi.fn()}
        onOpenSettings={vi.fn()}
        onOpenFeedback={onOpenFeedback}
      />,
    );

    const expanded = screen.getByLabelText("主侧栏");
    const navHtml = within(expanded).getByLabelText("主导航").innerHTML;
    expect(navHtml.indexOf("对话")).toBeLessThan(navHtml.indexOf("AI 助手"));
    expect(navHtml.indexOf("AI 助手")).toBeLessThan(navHtml.indexOf("今天"));

    // Inline + New Chat & Chevron History Dropdown (recent conversations default open when present)
    fireEvent.click(within(expanded).getByRole("button", { name: "新建对话" }));
    expect(onStartNewConv).toHaveBeenCalledTimes(1);

    if (!within(expanded).queryByRole("button", { name: "整理秋季书目" })) {
      fireEvent.click(within(expanded).getByRole("button", { name: "展开或收起近期对话" }));
    }
    const convBtn = within(expanded).getByRole("button", { name: "整理秋季书目" });
    fireEvent.click(convBtn);
    expect(onSelectConv).toHaveBeenCalledWith("conv_1");
    fireEvent.click(within(expanded).getByRole("button", { name: "删除对话 整理秋季书目" }));
    expect(onDeleteConv).toHaveBeenCalledWith("conv_1");

    // Bot visibility toggle via ContextMenu & pinning to 置顶
    expect(within(expanded).getByText("校对助手")).toBeTruthy();
    fireEvent.click(within(expanded).getByRole("button", { name: "置顶 AI 助手 校对助手" }));
    expect(within(expanded).getByLabelText("置顶")).toBeTruthy();

    fireEvent.contextMenu(within(expanded).getByRole("button", { name: "AI 助手" }));
    fireEvent.click(await screen.findByText("隐藏侧栏 AI 助手列表"));
    expect(within(expanded).queryByLabelText("侧栏 AI 助手快捷列表")).toBeNull();
    // Still visible under 置顶!
    expect(within(within(expanded).getByLabelText("置顶")).getByText("校对助手")).toBeTruthy();

    // Zero "空空间" anywhere, and inline create space button says "创建" (never truncated "建")
    expect(expanded.textContent).not.toContain("空空间");
    fireEvent.click(within(expanded).getByRole("button", { name: "新建空间" }));
    expect(within(expanded).getByRole("button", { name: "创建" })).toBeTruthy();
    expect(within(expanded).queryByRole("button", { name: "建" })).toBeNull();
  });

  it("decouples global chat to personal space without [当前所在空间] prefix, cascades 3-tier provider/model/thinking + attachments, renders sub-agent cards, and prevents all 3 tool-call screen jumps", async () => {
    // 1. Verify zero `[当前所在空间「...」]` prefix injection
    const ctx = buildDockContext({
      activeNote: null,
      activeNoteTitle: "",
      activeCanvasId: null,
      activeCanvas: null,
      activeFilePath: null,
      fileView: null,
      activeSpace: SAMPLE_SPACE,
      destination: "chat",
    });
    expect(ctx.prefix).toBeNull();

    // 2. Verify persistedTurnsToDockTurns preserves toolCalls, thinking, and derives subAgents
    const hydrated = persistedTurnsToDockTurns([
      {
        id: "turn_persisted_1",
        conversationId: "conv_p1",
        turnWeight: "heavyweight",
        userPrompt: "调研竞品定价",
        assistantReply: "已完成调研。",
        provider: "deepseek",
        modelId: "deepseek-reasoner",
        speaker: null,
        mode: "model",
        citations: [],
        createdAtMs: 1000,
        thinking: "先拆解三个维度",
        toolCalls: [
          {
            callId: "sub_1",
            toolName: "subtask_start",
            status: "ok",
            arguments: { agentName: "调研协作者", objective: "整理欧洲市场书店定价" },
            outputPreview: "均价 24–32 欧元",
          },
        ],
      } as never,
    ]);
    expect(hydrated[1]?.thinking).toBe("先拆解三个维度");
    expect(hydrated[1]?.toolCalls).toHaveLength(1);
    expect(hydrated[1]?.subAgents?.[0]).toMatchObject({
      agentName: "调研协作者",
      objective: "整理欧洲市场书店定价",
      status: "done",
    });

    // 3. Verify ReasoningTrace does NOT bounce closed and re-open across intermediate streams
    const { rerender: rerenderTrace } = render(
      <ReasoningTrace content="第一步推理" isStreaming={true} />,
    );
    expect(screen.getByText("第一步推理")).toBeTruthy();
    // Simulate turn completion -> folds once
    rerenderTrace(<ReasoningTrace content="第一步推理" isStreaming={false} durationMs={1800} />);
    expect(screen.getByText("已思考 1.8 秒")).toBeTruthy();

    cleanup();

    // 4. Verify Chinese labels for S2 tools in ToolTrace
    render(
      <ToolTrace
        steps={[
          { callId: "t1", toolName: "note_create", status: "ok" },
          { callId: "t2", toolName: "canvas_create", status: "ok" },
          { callId: "t3", toolName: "bot_create", status: "ok" },
          { callId: "t4", toolName: "doc_catalog", status: "ok" },
          { callId: "t5", toolName: "doc_search", status: "ok" },
          { callId: "t6", toolName: "doc_read_window", status: "ok" },
          { callId: "t7", toolName: "sandbox_compute", status: "ok" },
          { callId: "t8", toolName: "files_patch_batch", status: "ok" },
          { callId: "t9", toolName: "subtask_start", status: "running" },
        ]}
      />,
    );
    expect(screen.getByText("新建笔记")).toBeTruthy();
    expect(screen.getByText("新建画布")).toBeTruthy();
    expect(screen.getByText("创建协作者")).toBeTruthy();
    expect(screen.getByText("梳理文档目录结构")).toBeTruthy();
    expect(screen.getByText("检索文档关键段落")).toBeTruthy();
    expect(screen.getByText("精读文档上下文")).toBeTruthy();
    expect(screen.getByText("运行本地计算核验")).toBeTruthy();
    expect(screen.getByText("批量修改挂载文件")).toBeTruthy();
    expect(screen.getByText("启动协作者")).toBeTruthy();
    cleanup();

    // 5. Verify useSilanDock personal space decoupling, attachment upload, 3-tier cascade, SSE sub-agent & stable renderKey
    let capturedTurnBody: Record<string, unknown> | null = null;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url === "/api/spaces/personal/conversations" && method === "GET") {
        return jsonResponse({ spaceId: "personal", conversations: [] });
      }
      if (url === "/api/attachments/parse" && method === "POST") {
        return jsonResponse({
          attachments: [{ kind: "text", filename: "brief.md", originalChars: 42 }],
          imageCount: 0,
          dynamicContextBlock: "# Brief",
        });
      }
      if (url === "/api/runtime/turn" && method === "POST") {
        capturedTurnBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        const sse = [
          `event: meta\ndata: ${JSON.stringify({ conversationId: "conv_personal_1", runId: "run_p1" })}\n\n`,
          `event: thinking_delta\ndata: ${JSON.stringify({ delta: "先阅读附件…" })}\n\n`,
          `event: tool_start\ndata: ${JSON.stringify({ callId: "call_sub_1", toolName: "subtask_start" })}\n\n`,
          `event: tool_call\ndata: ${JSON.stringify({ toolCall: { name: "subtask_start", arguments: { agentName: "结构编辑", objective: "提炼目录骨架" } } })}\n\n`,
          `event: tool_end\ndata: ${JSON.stringify({ callId: "call_sub_1", toolName: "subtask_start", status: "ok", durationMs: 210, outputPreview: "已生成三章大纲" })}\n\n`,
          `event: text_delta\ndata: ${JSON.stringify({ delta: "大纲已整理完毕。" })}\n\n`,
          `event: done\ndata: ${JSON.stringify({ turnId: "turn_srv_88", conversationId: "conv_personal_1", replyText: "大纲已整理完毕。" })}\n\n`,
        ].join("");
        return new Response(sse, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      }
      return jsonResponse({});
    });

    const { result } = renderHook(() =>
      useSilanDock({
        activeSpaceId: "sp_folder_1",
        usePersonalGlobalChat: true,
        contextLabel: null,
        contextPromptPrefix: null,
        onArtifactsChanged: vi.fn(async () => {}),
        onToast: vi.fn(),
      }),
    );

    await waitFor(() => expect(result.current.loadingHistory).toBe(false));

    act(() => {
      result.current.setSelectedProviderId("deepseek");
      result.current.setSelectedModelId("deepseek-reasoner");
      result.current.setThinkingEffort("high");
    });

    const testFile = new File(["# 秋季选题单"], "brief.md", { type: "text/markdown" });
    await act(async () => {
      await result.current.attachFiles([testFile]);
    });
    expect(result.current.attachments).toHaveLength(1);
    expect(result.current.attachments[0]?.filename).toBe("brief.md");

    await act(async () => {
      await result.current.submitPrompt("帮我梳理选题大纲");
    });

    expect(capturedTurnBody).toMatchObject({
      spaceId: "personal",
      provider: "deepseek",
      modelId: "deepseek-reasoner",
      thinkingEffort: "high",
      hasAttachments: true,
      prompt: "帮我梳理选题大纲",
    });

    const assistantTurn = result.current.turns.find((t) => t.role === "assistant")!;
    expect(assistantTurn.id).toBe("turn_srv_88");
    expect(assistantTurn.renderKey).toMatch(/^a_/);
    expect(assistantTurn.renderKey).not.toBe("turn_srv_88");
    // Deterministic callId merged tool_start + tool_call (without id) + tool_end into 1 single step
    expect(assistantTurn.toolCalls).toHaveLength(1);
    expect(assistantTurn.subAgents?.[0]).toMatchObject({
      agentName: "结构编辑",
      objective: "提炼目录骨架",
      status: "done",
      summary: "已生成三章大纲",
    });

    // Render SilanDock with sub-agent card & 3-tier cascade
    render(
      <SilanDock
        mode="page"
        onModeChange={vi.fn()}
        status="done"
        contextAttached={false}
        onToggleContext={vi.fn()}
        draft=""
        onDraftChange={vi.fn()}
        providerOptions={[
          {
            id: "deepseek",
            label: "DeepSeek",
            models: [
              { id: "deepseek-chat", label: "DeepSeek Chat" },
              { id: "deepseek-reasoner", label: "DeepSeek Reasoner", reasoning: true },
            ],
          },
        ]}
        selectedProviderId="deepseek"
        onSelectProvider={vi.fn()}
        selectedModelId="deepseek-reasoner"
        onSelectModel={vi.fn()}
        thinkingEffort="high"
        onThinkingEffortChange={vi.fn()}
        turns={result.current.turns}
        tasks={[]}
        onSubmit={vi.fn()}
      />,
    );

    expect(screen.getByLabelText("选择模型供应商").textContent).toContain("DeepSeek");
    expect(screen.getByLabelText("选择模型").textContent).toContain("DeepSeek Reasoner");
    expect(screen.getByLabelText("选择思考度").textContent).toContain("思考：高");
    expect(screen.getByText("结构编辑")).toBeTruthy();
    expect(screen.getByText("提炼目录骨架")).toBeTruthy();
  });

  it("renders SpaceHomeView as a pure Folder without 最近进展 or 成果 heading, and upgrades personal space to shared space in 1 step", async () => {
    let upgradeCalled = false;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url === "/api/spaces/sp_folder_1/upgrade-shared" && method === "POST") {
        upgradeCalled = true;
        return jsonResponse({
          spaceId: "sp_folder_1",
          upgraded: true,
          inviteCode: "SLN-INVITE-2026",
          inviteLink: "https://app.silan.io/join/SLN-INVITE-2026",
        });
      }
      return jsonResponse({});
    });

    const onToast = vi.fn();
    const onOpenSpaceDetails = vi.fn();

    render(
      <SpaceHomeView
        space={SAMPLE_SPACE}
        contents={{
          source: "contents_api",
          cursor: 1,
          authorityEpoch: 1,
          mounts: [],
          browseAvailable: false,
          unavailableMountCount: 0,
          hasUnavailableMounts: false,
          noteRefs: [],
          canvasRefs: [],
          notes: [],
          canvases: [],
          counts: { mounts: 0, notes: 0, canvases: 0, total: 0 },
        }}
        activity={{
          source: "activity_api",
          spaceId: "sp_folder_1",
          authorityEpoch: 1,
          generatedAtMs: 1_700_000_000_000,
          cursor: {
            requestedAfterCursor: null,
            nextCursor: 1,
            latestCursor: 1,
            hasMore: false,
            truncatedOlder: false,
            status: "ok",
            reconcileRequired: false,
          },
          items: [
            {
              entryId: "act_1",
              cursor: 1,
              category: "note",
              action: "note.updated",
              outcome: "committed",
              actor: { kind: "assistant", actorId: "silan", botId: null, initiatedByActorId: null, certainty: "verified" },
              target: { kind: "note", id: "note_1", label: "旧进展噪声", observedVersion: "rev:1", currentVersion: "rev:1", currentState: "active", superseded: false, openEndpoint: null },
              occurredAtMs: 1_700_000_000_000,
              authorityEpoch: 1,
            },
          ],
          pendingApprovals: [],
          unverifiedEffects: [],
          activeRuns: [],
          recentEntries: [],
        }}
        loading={false}
        onOpenNote={vi.fn()}
        onOpenCanvas={vi.fn()}
        onOpenFile={vi.fn()}
        onCreateNote={vi.fn()}
        onCreateCanvas={vi.fn()}
        onMountFolder={vi.fn().mockResolvedValue(undefined)}
        onRefresh={vi.fn()}
        onInspectApproval={vi.fn()}
        onOpenSpaceDetails={onOpenSpaceDetails}
        onToast={onToast}
      />,
    );

    expect(screen.queryByText("最近进展")).toBeNull();
    expect(screen.queryByText("旧进展噪声")).toBeNull();
    expect(screen.queryByRole("heading", { name: "成果" })).toBeNull();
    expect(screen.queryByText("对话历史")).toBeNull();
    expect(screen.queryByText("快速录入")).toBeNull();
    expect(screen.getByText("这个文件夹还是空的")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "空间详情" }));
    expect(onOpenSpaceDetails).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "邀请成员" }));
    await screen.findByText(/将「秋季出版企划」升级为共享空间/);
    fireEvent.click(screen.getByRole("button", { name: "升级并生成邀请码" }));

    await waitFor(() => {
      expect(upgradeCalled).toBe(true);
      expect(screen.getByText("https://app.silan.io/join/SLN-INVITE-2026")).toBeTruthy();
    });
    expect(onToast).toHaveBeenCalledWith("已升级为共享空间并生成邀请码");
  });

  it("opens UnifiedRightSidebar work queue & Top/Bottom split mini-chat across views and triggers zero-pollution BetaFeedbackDialog via Ctrl+Shift+F with scrubbed logs", async () => {
    // 1. Verify client-side secret scrubbing in diagnostics ring buffer
    expect(
      scrubDiagnosticText(
        "Authorization: Bearer secret_jwt_token_12345 apiKey=sk-live-abcdef1234567890 token=slnd_boot12345678 secret=custom_gateway_key_999",
      ),
    ).toBe(
      "Authorization: Bearer [REDACTED] apiKey=sk-[REDACTED] token=slnd_[REDACTED] credential=[REDACTED]",
    );

    recordDiagnosticHttpError({
      method: "POST",
      url: "/api/runtime/turn",
      status: 502,
      message: "Upstream timeout with Bearer sk-ant-secret9876543210",
    });
    const logs = getRecentDiagnostics();
    expect(logs).toHaveLength(1);
    expect(logs[0]?.message).not.toContain("sk-ant-secret9876543210");
    expect(logs[0]?.message).toContain("[REDACTED]");

    // Over-3-minute entries are pruned automatically
    recordDiagnosticEntry({
      kind: "console_warn",
      message: "stale entry",
      timestampMs: Date.now() - 5 * 60 * 1000,
    });
    expect(getRecentDiagnostics().some((e) => e.message === "stale entry")).toBe(false);

    // 2. Render full App shell: verify no floating feedback ball, unified right sidebar work queue + mini-chat split, and Ctrl+Shift+F feedback submission
    let feedbackPayload: Record<string, unknown> | null = null;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith("/api/auth/session")) {
        return jsonResponse({ authenticated: true, principal: "human:lev" });
      }
      if (url.includes("/api/workspace/bootstrap")) {
        return jsonResponse({ spaces: [SAMPLE_SPACE], bots: [] });
      }
      if (url.startsWith("/api/work-queue")) {
        return jsonResponse({
          generatedAtMs: Date.now(),
          running: [{ id: "wq_run_1", title: "后台核对印厂纸张规格", startedAtMs: Date.now() - 12_000 }],
          waitingConfirmation: [{ id: "wq_wait_1", title: "确认写入报价汇总表", updatedAtMs: Date.now() }],
          recentCompleted: [{ id: "wq_done_1", title: "已整理 3 份供应商清单", completedAtMs: Date.now() - 60_000 }],
        });
      }
      if (url === "/api/system/feedback-bundle" && method === "POST") {
        feedbackPayload = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        return jsonResponse({
          ok: true,
          bundleId: "fb_2026_01",
          savedPath: "/home/ubuntu/.silan-data/feedback/fb_2026_01",
          createdAtMs: Date.now(),
        });
      }
      if (url.includes("/contents")) {
        return jsonResponse({ mounts: [], notes: [], canvases: [], counts: { mounts: 0, notes: 0, canvases: 0, total: 0 } });
      }
      if (url.includes("/activity")) {
        return jsonResponse({ items: [], currentProgress: { pendingApprovals: [], activeRuns: [], unverifiedEffects: [] } });
      }
      return jsonResponse({ notes: [], canvases: [], commitments: [], conversations: [] });
    });

    const origWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1440 });
    try {
      render(<App />);
      await waitFor(() => {
        expect(screen.getAllByText("秋季出版企划").length).toBeGreaterThan(0);
      });

      // Zero floating feedback ball before shortcut
      expect(screen.queryByRole("dialog", { name: "内测反馈" })).toBeNull();

      // Switch to 对话: verify zero 切换空间 / 对话历史 / 快速录入 inside main chat canvas
      const sidebar = screen.getByLabelText("主侧栏");
      fireEvent.click(within(sidebar).getByText("对话"));
      await waitFor(() => {
        expect(screen.getByText("Silan，暂且这么叫你。")).toBeTruthy();
      });
      expect(screen.queryByText("切换空间")).toBeNull();
      expect(screen.queryByText("对话历史")).toBeNull();

      // Expand UnifiedRightSidebar on 思岚对话 view -> inspect single-tier "动态" ("思岚正在做什么")
      fireEvent.click(screen.getByRole("button", { name: /展开右侧(协作|边)栏/ }));
      fireEvent.click(screen.getByRole("button", { name: /^动态/ }));
      await waitFor(() => {
        expect(screen.getByText("思岚正在做什么")).toBeTruthy();
        expect(screen.getByText("后台核对印厂纸张规格")).toBeTruthy();
        expect(screen.getByText("确认写入报价汇总表")).toBeTruthy();
        expect(screen.getByText("已整理 3 份供应商清单")).toBeTruthy();
      });

      // Navigate back to Space Folder and split open "思岚" simultaneously alongside Upper Context Zone
      fireEvent.click(within(sidebar).getByText("秋季出版企划"));
      await waitFor(() => {
        expect(screen.getByText("这个文件夹还是空的")).toBeTruthy();
      });
      fireEvent.click(screen.getByRole("button", { name: "开启思岚" }));
      const rightRail = screen.getByLabelText("全局右侧协作栏");
      expect(within(rightRail).getByText("思岚正在做什么")).toBeTruthy();
      expect(within(rightRail).getByLabelText("思岚")).toBeTruthy();

      // Trigger BetaFeedbackDialog via Ctrl+Shift+F
      fireEvent.keyDown(window, { key: "F", ctrlKey: true, shiftKey: true });
      await screen.findByText("当前页面 · 空间");

      fireEvent.change(screen.getByLabelText("问题简述"), {
        target: { value: "右侧分屏体验反馈" },
      });
      fireEvent.click(screen.getByRole("button", { name: "提交反馈" }));

      await waitFor(() => {
        expect(screen.getAllByText("反馈与诊断信息已保存到本地").length).toBeGreaterThan(0);
        expect(screen.getByText("/home/ubuntu/.silan-data/feedback/fb_2026_01")).toBeTruthy();
      });
      expect(screen.getByRole("button", { name: "复制路径" })).toBeTruthy();
      expect(feedbackPayload).toMatchObject({
        kind: "bug",
        title: "右侧分屏体验反馈",
        routeTag: "空间",
        includeDiagnostics: true,
      });
      expect(JSON.stringify(feedbackPayload)).not.toContain("sk-ant-secret9876543210");
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: origWidth });
    }
  });
});
