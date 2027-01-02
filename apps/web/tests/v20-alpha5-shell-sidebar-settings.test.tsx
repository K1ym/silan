import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CanvasDocument, NoteDocument, RuntimeModelSettings, SecretMetadata, Space } from "@silan/contracts";
import { TooltipProvider } from "@silan/ui/components";
import { App } from "../src/App.tsx";
import {
  SHELL_LAYOUT_STORAGE_KEY,
  deduplicateUpgradedArtifacts,
  loadShellLayoutPrefs,
  resolveSupersededSpaceIds,
} from "../src/lib/shell-layout.ts";
import { saveTurnMarkdownAsNote } from "../src/views/AppSilanDockBridge.tsx";
import { BotsView } from "../src/views/BotsView.tsx";
import { DesktopWindowControls, isTauriDesktopRuntime } from "../src/views/DesktopWindowControls.tsx";
import { RightRailShellChromeProvider } from "../src/views/RightRailPortal.tsx";
import { SettingsDialogView } from "../src/views/SettingsDialogView.tsx";
import { SpaceHomeView } from "../src/views/SpaceHomeView.tsx";
import { UnifiedRightSidebar } from "../src/views/UnifiedRightSidebar.tsx";
import { FirstSpaceOnboarding } from "../src/views/WelcomeView.tsx";

afterEach(() => {
  cleanup();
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

const SPACE_A: Space = {
  id: "sp_craft_1",
  name: "独立出版工作室",
  description: "秋季新书企划与装帧打样",
  compartmentId: "cmp_sp_craft_1",
  spaceKind: "personal",
  status: "active",
  lifecycleState: "active",
  archivedAtMs: null,
  mountedFolders: [],
  tags: [],
  isCodeSpace: false,
  createdAtMs: 1_710_000_000_000,
  updatedAtMs: 1_710_000_000_000,
};

const SPACE_B: Space = {
  id: "sp_archive_2",
  name: "印刷资料室",
  description: "特种纸样与供应商报价",
  compartmentId: "cmp_sp_archive_2",
  spaceKind: "personal",
  status: "active",
  lifecycleState: "active",
  archivedAtMs: null,
  mountedFolders: [],
  tags: [],
  isCodeSpace: false,
  createdAtMs: 1_710_000_100_000,
  updatedAtMs: 1_710_000_100_000,
};

const NOTE_A: NoteDocument = {
  id: "note_craft_1",
  spaceId: "sp_craft_1",
  compartmentId: "cmp_sp_craft_1",
  title: "特种纸克重对比",
  revision: 3,
  blocks: [
    {
      id: "blk_1",
      noteId: "note_craft_1",
      sectionId: null,
      position: 0,
      kind: "paragraph",
      headingLevel: null,
      content: "内文选用 100g 米白道林纸，封面使用 250g 细纹刚古纸。",
      contentHash: "h1",
      author: "user",
      attribution: {
        author: "user",
        actorId: "human:lev",
        createdAtMs: 1_710_000_000_000,
        updatedAtMs: 1_710_000_000_000,
        revision: 1,
      },
    },
  ],
  sections: [],
  tags: [],
  createdAtMs: 1_710_000_000_000,
  updatedAtMs: 1_710_000_050_000,
};

const CANVAS_A: CanvasDocument = {
  id: "cv_craft_1",
  spaceId: "sp_craft_1",
  compartmentId: "cmp_sp_craft_1",
  title: "书籍装帧情绪板",
  kind: "freeform",
  nodes: [],
  edges: [],
  tags: [],
  revision: 1,
  createdAtMs: 1_710_000_000_000,
  updatedAtMs: 1_710_000_020_000,
};

describe("v2.0.0-alpha.5 Track 2 — Penetrating Frameless Shell, Single Inset Sheet, 3 Splitters, Quiet Sidebar, Craft 3 Space & Orthogonal Settings", () => {
  it("renders Win11 3×(46×32) penetrating WCO without 32px forehead, Single Inset Sheet, and 3 resizable splitters persisted to silan.shell.layout.v1", async () => {
    expect(isTauriDesktopRuntime()).toBe(false);

    const invokeSpy = vi.fn().mockResolvedValue(false);
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = { invoke: invokeSpy };
    expect(isTauriDesktopRuntime()).toBe(true);

    // 1. Verify Win11 3×(46×32 = 138×32px) geometry & double-square restore glyph
    const { unmount } = render(<DesktopWindowControls />);
    const wco = screen.getByTestId("desktop-window-controls-bar");
    expect(wco.className).toContain("fixed");
    expect(wco.className).toContain("top-0");
    expect(wco.className).toContain("right-0");
    expect(wco.className).toContain("h-8");
    expect(wco.className).toContain("w-[138px]");
    expect(screen.queryByLabelText("桌面窗口拖拽区")).toBeNull();

    const minBtn = screen.getByRole("button", { name: "最小化" });
    const maxBtn = screen.getByRole("button", { name: "最大化" });
    const closeBtn = screen.getByRole("button", { name: "关闭窗口" });
    for (const btn of [minBtn, maxBtn, closeBtn]) {
      expect(btn.className).toContain("w-[46px]");
      expect(btn.className).toContain("h-8");
      expect(btn.className).toContain("rounded-none");
    }
    expect(closeBtn.className).toContain("hover:bg-win-close");
    expect(screen.getByTestId("win11-maximize-glyph")).toBeTruthy();

    fireEvent.click(maxBtn);
    expect(screen.getByRole("button", { name: "还原" })).toBeTruthy();
    expect(screen.getByTestId("win11-restore-glyph")).toBeTruthy();
    unmount();

    // 2. Render full App in Tauri mode: verify Single Inset Sheet, pr-[140px] WCO safe-zone, and 3 ResizeHandle splitters
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/api/auth/session")) {
        return jsonResponse({ authenticated: true, principal: "human:lev" });
      }
      if (url.includes("/api/workspace/bootstrap")) {
        return jsonResponse({ spaces: [SPACE_A], bots: [] });
      }
      if (url.includes("/contents")) {
        return jsonResponse({
          mounts: [],
          notes: [NOTE_A],
          canvases: [CANVAS_A],
          counts: { mounts: 0, notes: 1, canvases: 1, total: 2 },
        });
      }
      if (url.includes("/activity")) {
        return jsonResponse({
          items: [],
          currentProgress: { pendingApprovals: [], activeRuns: [], unverifiedEffects: [] },
        });
      }
      if (url.startsWith("/api/work-queue")) {
        return jsonResponse({
          generatedAtMs: Date.now(),
          running: [],
          waitingConfirmation: [],
          recentCompleted: [],
        });
      }
      return jsonResponse({ notes: [NOTE_A], canvases: [CANVAS_A], commitments: [], conversations: [] });
    });

    const origWidth = window.innerWidth;
    const origHeight = window.innerHeight;
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1440 });
    Object.defineProperty(window, "innerHeight", { configurable: true, writable: true, value: 860 });
    try {
      render(<App />);
      await waitFor(() => {
        expect(screen.getAllByText("独立出版工作室").length).toBeGreaterThan(0);
      });

      const trioDesk = screen.getByTestId("floating-trio-desk");
      expect(trioDesk.className).toContain("md:bg-studio");
      expect(trioDesk.className).toContain("md:p-2.5");

      const centerStage = screen.getByTestId("center-floating-stage");
      expect(centerStage.className).toContain("md:rounded-card");
      expect(centerStage.className).toContain("bg-surface");

      // Right rail starts closed -> SpaceHomeView's 40px top toolbar reserves md:pr-[140px]
      const spaceToolbar = centerStage.querySelector("[data-tauri-drag-region]") as HTMLElement;
      expect(spaceToolbar.className).toContain("md:pr-[140px]");

      // Left vertical splitter: drag to 300px, double-click resets to 248px, drag < 132px snaps collapsed
      const leftSplitter = screen.getByRole("separator", { name: "调整左侧栏宽度" });
      fireEvent.pointerDown(leftSplitter, { pointerId: 1, clientX: 248, clientY: 200 });
      fireEvent.pointerMove(leftSplitter, { pointerId: 1, clientX: 300, clientY: 200 });
      fireEvent.pointerUp(leftSplitter, { pointerId: 1, clientX: 300, clientY: 200 });
      expect(loadShellLayoutPrefs().leftRailWidth).toBe(300);

      fireEvent.doubleClick(leftSplitter);
      expect(loadShellLayoutPrefs().leftRailWidth).toBe(248);

      fireEvent.pointerDown(leftSplitter, { pointerId: 2, clientX: 248, clientY: 200 });
      fireEvent.pointerMove(leftSplitter, { pointerId: 2, clientX: 100, clientY: 200 });
      fireEvent.pointerUp(leftSplitter, { pointerId: 2, clientX: 100, clientY: 200 });
      await waitFor(() => {
        expect(loadShellLayoutPrefs().sidebarCollapsed).toBe(true);
        expect(screen.getByRole("button", { name: "展开侧栏" })).toBeTruthy();
      });

      // Expand left sidebar back
      fireEvent.click(screen.getByRole("button", { name: "展开侧栏" }));
      expect(loadShellLayoutPrefs().sidebarCollapsed).toBe(false);

      // Open right rail + mini-chat simultaneously to expose vertical right splitter & horizontal top/bottom splitter
      fireEvent.click(screen.getByRole("button", { name: "展开右侧协作栏" }));
      const rightRail = screen.getByLabelText("全局右侧协作栏");
      const rightHeader = rightRail.querySelector("[data-tauri-drag-region]") as HTMLElement;
      expect(rightHeader.className).toContain("md:pr-[140px]");

      fireEvent.click(within(rightRail).getByRole("button", { name: "开启思岚" }));

      const rightSplitter = screen.getByRole("separator", { name: "调整右侧栏宽度" });
      fireEvent.pointerDown(rightSplitter, { pointerId: 3, clientX: 1100, clientY: 200 });
      fireEvent.pointerMove(rightSplitter, { pointerId: 3, clientX: 1040, clientY: 200 });
      fireEvent.pointerUp(rightSplitter, { pointerId: 3, clientX: 1040, clientY: 200 });
      expect(loadShellLayoutPrefs().rightRailWidth).toBe(384);

      fireEvent.doubleClick(rightSplitter);
      expect(loadShellLayoutPrefs().rightRailWidth).toBe(324);

      const horizSplitter = screen.getByRole("separator", { name: "调整右侧上下分屏比例" });
      expect(horizSplitter).toBeTruthy();
      expect(localStorage.getItem(SHELL_LAYOUT_STORAGE_KEY)).toBeTruthy();
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: origWidth });
      Object.defineProperty(window, "innerHeight", { configurable: true, writable: true, value: origHeight });
    }
  });

  it("switches UnifiedRightSidebar to short-window accordion fallback below 460px height and wires actionable Work Queue items without manual refresh button", async () => {
    const onStopRun = vi.fn();
    const onApproveWaitingItem = vi.fn();
    const onOpenNoteById = vi.fn();

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.startsWith("/api/work-queue")) {
        return jsonResponse({
          generatedAtMs: Date.now(),
          running: [{ id: "run_live_1", title: "校对第三章引文出处", startedAtMs: Date.now() - 8000 }],
          waitingConfirmation: [
            {
              id: "wait_live_1",
              fiberId: "fib_99",
              title: "写入书目核查摘要",
              scopeText: "追加 1 个段落到特种纸克重对比",
              updatedAtMs: Date.now(),
            },
          ],
          recentCompleted: [
            {
              id: "done_live_1",
              title: "已生成印前核查单",
              targetNoteId: "note_craft_1",
              completedAtMs: Date.now() - 30_000,
            },
          ],
        });
      }
      return jsonResponse({});
    });

    const origHeight = window.innerHeight;
    Object.defineProperty(window, "innerHeight", { configurable: true, writable: true, value: 420 });
    try {
      render(
        <TooltipProvider>
          <RightRailShellChromeProvider
            value={{
              rightRailEffectiveOpen: true,
              toggleRightRail: vi.fn(),
              openRightRail: vi.fn(),
              reserveCenterWindowControlsInset: false,
              splitFromChatActive: false,
              returnToFullChat: vi.fn(),
            }}
          >
            <UnifiedRightSidebar
              open={true}
              onOpenChange={vi.fn()}
              upperOpen={true}
              onUpperOpenChange={vi.fn()}
              upperTab="queue"
              onUpperTabChange={vi.fn()}
              miniChatOpen={true}
              onMiniChatOpenChange={vi.fn()}
              destination="space"
              isStudioMode={false}
              activeSpace={SPACE_A}
              spaceActivity={null}
              activeDrawer={null}
              onSelectSpaceGovernance={vi.fn()}
              dockStatus="idle"
              dockTasks={[]}
              activeApproval={null}
              workQueueRefreshTick={0}
              onStopRun={onStopRun}
              onApproveWaitingItem={onApproveWaitingItem}
              onInspectApproval={vi.fn()}
              onOpenNoteById={onOpenNoteById}
              onOpenCanvasById={vi.fn()}
              onRightRailHostRef={vi.fn()}
              dockedChatElement={<div data-testid="mock-docked-chat">思岚分屏对话流</div>}
            />
          </RightRailShellChromeProvider>
        </TooltipProvider>,
      );

      // Short window (< 460px) activates mutually-exclusive accordion instead of horizontal splitter
      expect(screen.getByTestId("right-rail-short-accordion")).toBeTruthy();
      expect(screen.queryByRole("separator", { name: "调整右侧上下分屏比例" })).toBeNull();

      // Switch accordion to upper Work Queue section
      fireEvent.click(screen.getByRole("button", { name: "上下文面板" }));
      await waitFor(() => {
        expect(screen.getByText("校对第三章引文出处")).toBeTruthy();
      });

      // Zero manual refresh button in 动态 tab
      expect(screen.queryByRole("button", { name: /刷新/ })).toBeNull();

      fireEvent.click(screen.getByRole("button", { name: "停止" }));
      expect(onStopRun).toHaveBeenCalledWith("run_live_1");

      fireEvent.click(screen.getByRole("button", { name: "批准" }));
      expect(onApproveWaitingItem).toHaveBeenCalledTimes(1);

      fireEvent.click(screen.getByText("已生成印前核查单"));
      expect(onOpenNoteById).toHaveBeenCalledWith("note_craft_1");
    } finally {
      Object.defineProperty(window, "innerHeight", { configurable: true, writable: true, value: origHeight });
    }
  });

  it("keeps ongoing personal conversationId & turns alive in Claude-Artifacts side-by-side split when opening an artifact or saving a turn as a Note", async () => {
    const createdNotes: NoteDocument[] = [];
    const conversationFetchSpaces: string[] = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();

      if (url.endsWith("/api/auth/session")) {
        return jsonResponse({ authenticated: true, principal: "human:lev" });
      }
      if (url.includes("/api/workspace/bootstrap")) {
        return jsonResponse({ spaces: [SPACE_A], bots: [] });
      }
      if (url === "/api/spaces/personal/conversations" && method === "GET") {
        conversationFetchSpaces.push("personal");
        return jsonResponse({
          spaceId: "personal",
          conversations: [
            {
              conversationId: "conv_claude_split_1",
              turnCount: 2,
              firstTurnAtMs: 1000,
              lastTurnAtMs: 2000,
              lastSpeaker: null,
              lastMode: "model",
              preview: "装帧成本测算对话",
            },
          ],
        });
      }
      if (url === "/api/spaces/sp_craft_1/conversations" && method === "GET") {
        conversationFetchSpaces.push("sp_craft_1");
        return jsonResponse({ spaceId: "sp_craft_1", conversations: [] });
      }
      if (url.startsWith("/api/spaces/personal/turns")) {
        return jsonResponse({
          conversationId: "conv_claude_split_1",
          turns: [
            {
              id: "turn_split_1",
              conversationId: "conv_claude_split_1",
              turnWeight: "standard",
              userPrompt: "帮我整理特种纸方案",
              assistantReply: "内文使用 100g 米白道林纸，兼顾护眼与不透印。",
              provider: "openai",
              modelId: "gpt-4.1",
              speaker: null,
              mode: "model",
              citations: [],
              createdAtMs: 2000,
              touchedNotes: [
                {
                  noteId: "note_craft_1",
                  spaceId: "sp_craft_1",
                  title: "特种纸克重对比",
                },
              ],
            },
          ],
        });
      }
      if (url === "/api/spaces/sp_craft_1/notes" && method === "POST") {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          title: string;
          blocks: Array<{ kind: string; content: string }>;
        };
        const saved: NoteDocument = {
          id: `note_saved_${createdNotes.length + 1}`,
          spaceId: "sp_craft_1",
          compartmentId: "cmp_sp_craft_1",
          title: body.title,
          revision: 1,
          blocks: body.blocks.map((b, idx) => ({
            id: `blk_s_${idx}`,
            noteId: `note_saved_${createdNotes.length + 1}`,
            sectionId: null,
            position: idx,
            kind: b.kind as "paragraph",
            headingLevel: null,
            content: b.content,
            contentHash: `hs_${idx}`,
            author: "user",
            attribution: {
              author: "user",
              actorId: "human:lev",
              createdAtMs: Date.now(),
              updatedAtMs: Date.now(),
              revision: 1,
            },
          })),
          sections: [],
          tags: [],
          createdAtMs: Date.now(),
          updatedAtMs: Date.now(),
        };
        createdNotes.push(saved);
        return jsonResponse({ note: saved }, 201);
      }
      if (url.startsWith("/api/spaces/sp_craft_1/notes/note_saved_1")) {
        return jsonResponse({ note: createdNotes[0] ?? NOTE_A });
      }
      if (url.startsWith("/api/spaces/sp_craft_1/notes/note_craft_1")) {
        return jsonResponse({ note: NOTE_A });
      }
      if (url.includes("/contents")) {
        return jsonResponse({
          mounts: [],
          notes: [NOTE_A, ...createdNotes],
          canvases: [CANVAS_A],
          counts: { mounts: 0, notes: 1 + createdNotes.length, canvases: 1, total: 2 + createdNotes.length },
        });
      }
      if (url.includes("/activity")) {
        return jsonResponse({
          items: [],
          currentProgress: { pendingApprovals: [], activeRuns: [], unverifiedEffects: [] },
        });
      }
      return jsonResponse({ notes: [NOTE_A, ...createdNotes], canvases: [CANVAS_A], commitments: [], conversations: [] });
    });

    const origWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1440 });
    try {
      render(<App />);
      await waitFor(() => {
        expect(screen.getAllByText("独立出版工作室").length).toBeGreaterThan(0);
      });

      // Switch to main 对话 and wait for active personal conversation conv_claude_split_1 to hydrate
      const sidebar = screen.getByLabelText("主侧栏");
      fireEvent.click(within(sidebar).getByText("对话"));
      await within(sidebar).findByRole("button", { name: "装帧成本测算对话" });
      await waitFor(() => {
        expect(screen.getByText("帮我整理特种纸方案")).toBeTruthy();
      });

      // Clear boot-time space conversation fetches so we strictly assert ZERO sp_craft_1 conversation switch during split!
      conversationFetchSpaces.length = 0;

      // Click the HonestReceipt artifact chip ("特种纸克重对比") inside main 思岚对话
      const mainStage = screen.getByRole("main");
      fireEvent.click(within(mainStage).getByRole("button", { name: /特种纸克重对比/ }));

      // Verify Claude-Artifacts side-by-side split:
      // 1) Center stage opens Note editor
      // 2) Right rail opens docked Silan chat WITH THE EXACT SAME conversation ("帮我整理特种纸方案") still alive!
      // 3) useSilanDock NEVER switched primarySpaceKey to sp_craft_1!
      await waitFor(() => {
        expect(screen.getByRole("button", { name: /返回全屏对话/ })).toBeTruthy();
      });
      const rightRail = screen.getByLabelText("全局右侧协作栏");
      expect(within(rightRail).getByText("帮我整理特种纸方案")).toBeTruthy();
      expect(conversationFetchSpaces).not.toContain("sp_craft_1");

      // Click ← 返回全屏对话 -> closes center artifact and returns smoothly to full-page chat with thread intact
      fireEvent.click(screen.getByRole("button", { name: /返回全屏对话/ }));
      await waitFor(() => {
        expect(screen.queryByRole("button", { name: /返回全屏对话/ })).toBeNull();
        expect(screen.getByText("帮我整理特种纸方案")).toBeTruthy();
      });

      // Verify 沉淀为笔记 (onSaveTurnAsNote -> saveTurnMarkdownAsNote): creates real Note, fires "已沉淀为笔记" toast, and "分屏查看" opens split view!
      const upsertSpy = vi.fn();
      const openArtifactSpy = vi.fn();
      const saved = await saveTurnMarkdownAsNote({
        markdown: "# 装帧纸张定稿建议\n\n- 内文 100g 米白道林纸\n- 封面 250g 细纹刚古纸",
        targetSpaceId: "sp_craft_1",
        upsertNote: upsertSpy,
        onOpenArtifact: openArtifactSpy,
        showToast: vi.fn(),
      });
      expect(saved?.title).toBe("装帧纸张定稿建议");
      expect(createdNotes).toHaveLength(1);
      expect(upsertSpy).toHaveBeenCalledTimes(1);
      const splitViewToastBtn = await screen.findByRole("button", { name: "分屏查看" });
      fireEvent.click(splitViewToastBtn);
      expect(openArtifactSpy).toHaveBeenCalledWith("note_saved_1", "note", "sp_craft_1");
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: origWidth });
    }
  });

  it("supports Quiet 28px Sidebar ContextMenu + F2 InlineRenameInput, 5s Undo Toast on Note delete, Craft 3 Grid/List stationery cards, and .md drag-and-drop import", async () => {
    let renamedSpacePayload: Record<string, unknown> | null = null;
    let renamedNoteTitle: string | null = null;
    let deletedNoteCount = 0;
    const createdNoteTitles: string[] = [];

    localStorage.setItem(
      "silan.note.view-prefs.v1",
      JSON.stringify({ note_craft_1: { paperTone: "warm" } }),
    );
    localStorage.setItem(
      "silan.note.covers.v1",
      JSON.stringify({ note_craft_1: "sainte-adresse" }),
    );

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();

      if (url.endsWith("/api/auth/session")) {
        return jsonResponse({ authenticated: true, principal: "human:lev" });
      }
      if (url.includes("/api/workspace/bootstrap")) {
        return jsonResponse({ spaces: [SPACE_A, SPACE_B], bots: [] });
      }
      if (url === "/api/spaces/sp_craft_1" && method === "PATCH") {
        renamedSpacePayload = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        return jsonResponse({ space: { ...SPACE_A, ...renamedSpacePayload } });
      }
      if (url === "/api/spaces/sp_craft_1/notes/note_craft_1/edits" && method === "POST") {
        const body = JSON.parse(String(init?.body ?? "{}")) as { title?: string };
        renamedNoteTitle = body.title ?? null;
        return jsonResponse({ note: { ...NOTE_A, title: body.title ?? NOTE_A.title, revision: 4 } });
      }
      if (url === "/api/spaces/sp_craft_1/notes/note_craft_1" && method === "DELETE") {
        deletedNoteCount += 1;
        return jsonResponse({ deleted: true });
      }
      if (url === "/api/spaces/sp_craft_1/notes" && method === "POST") {
        const body = JSON.parse(String(init?.body ?? "{}")) as { title: string };
        createdNoteTitles.push(body.title);
        return jsonResponse(
          {
            note: {
              ...NOTE_A,
              id: `note_recreated_${createdNoteTitles.length}`,
              title: body.title,
            },
          },
          201,
        );
      }
      if (url.includes("/contents")) {
        return jsonResponse({
          mounts: [],
          notes: [NOTE_A],
          canvases: [CANVAS_A],
          counts: { mounts: 0, notes: 1, canvases: 1, total: 2 },
        });
      }
      if (url.includes("/activity")) {
        return jsonResponse({
          items: [],
          currentProgress: { pendingApprovals: [], activeRuns: [], unverifiedEffects: [] },
        });
      }
      return jsonResponse({ notes: [NOTE_A], canvases: [CANVAS_A], commitments: [], conversations: [] });
    });

    const origWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1440 });
    try {
      render(<App />);
      await waitFor(() => {
        expect(screen.getAllByText("独立出版工作室").length).toBeGreaterThan(0);
      });

      const sidebar = screen.getByLabelText("主侧栏");
      // 今天 row renders its 22x22 date squircle with Velvet Forget-Me-Not bg-accent-soft tint (DESIGN.md §2)
      const todayBtn = within(sidebar).getByRole("button", { name: /今天/ });
      expect(todayBtn.innerHTML).toContain("bg-accent-soft");

      // Zero static count badges on 成果 and 知识库
      expect(within(sidebar).getByRole("button", { name: "成果" }).textContent).toBe("成果");
      expect(within(sidebar).getByRole("button", { name: "知识库" }).textContent).toBe("知识库");

      // F2 on sidebar Note row opens InlineRenameInput and saves via editNote
      const sidebarNoteBtn = within(sidebar).getByRole("button", { name: "特种纸克重对比" });
      fireEvent.keyDown(sidebarNoteBtn, { key: "F2" });
      const noteRenameInput = within(sidebar).getByLabelText("重命名笔记 特种纸克重对比");
      fireEvent.change(noteRenameInput, { target: { value: "特种纸克重终稿" } });
      fireEvent.keyDown(noteRenameInput, { key: "Enter" });
      await waitFor(() => {
        expect(renamedNoteTitle).toBe("特种纸克重终稿");
      });

      // Right-click Space row -> ContextMenu -> 重命名
      const spaceRowBtn = within(sidebar).getByRole("button", { name: "独立出版工作室" });
      fireEvent.contextMenu(spaceRowBtn);
      const renameMenuItem = await screen.findByText("重命名");
      fireEvent.click(renameMenuItem);
      const spaceRenameInput = await within(sidebar).findByLabelText("重命名空间 独立出版工作室");
      fireEvent.change(spaceRenameInput, { target: { value: "独立出版印务社" } });
      fireEvent.keyDown(spaceRenameInput, { key: "Enter" });
      await waitFor(() => {
        expect(renamedSpacePayload).toEqual({ name: "独立出版印务社" });
      });

      // Craft 3 Grid/List view-mode toggle in SpaceHomeView
      const artifactsContainer = screen.getByTestId("space-artifacts-container");
      expect(artifactsContainer.getAttribute("data-view-mode")).toBe("grid");
      fireEvent.click(screen.getByRole("button", { name: "列表视图" }));
      expect(artifactsContainer.getAttribute("data-view-mode")).toBe("list");
      fireEvent.click(screen.getByRole("button", { name: "网格视图" }));
      expect(artifactsContainer.getAttribute("data-view-mode")).toBe("grid");

      // Right-click Note card -> 删除 -> triggers 5s Undo ("撤回") toast that recreates the note!
      const cardTitle = within(artifactsContainer).getByText("特种纸克重终稿");
      fireEvent.contextMenu(cardTitle);
      fireEvent.click(await screen.findByText("删除"));
      await waitFor(() => {
        expect(deletedNoteCount).toBe(1);
      });
      const undoBtn = await screen.findByRole("button", { name: "撤回" });
      fireEvent.click(undoBtn);
      await waitFor(() => {
        expect(createdNoteTitles).toContain("特种纸克重终稿");
      });

      // Drag-and-drop external .md file onto SpaceHomeView -> imports as real Note
      const droppedMd = new File(["# 印厂打样核对清单\n\n- 核对书脊厚度 14.5mm"], "proofing.md", {
        type: "text/markdown",
      });
      fireEvent.drop(artifactsContainer, {
        dataTransfer: {
          files: [droppedMd],
          types: ["Files"],
        },
      });
      await waitFor(() => {
        expect(createdNoteTitles).toContain("proofing");
      });
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: origWidth });
    }

    // Verify shared-space upgrade artifact deduplication + single-row FirstSpaceOnboarding + secondary Bot card buttons
    const sharedUpgradedSpaces: Space[] = [
      { ...SPACE_A, tags: ["upgraded_to_shared:shspc_craft_1"] },
      { ...SPACE_A, id: "shspc_craft_1", spaceKind: "shared" },
    ];
    const superseded = resolveSupersededSpaceIds(sharedUpgradedSpaces);
    expect(superseded.has("sp_craft_1")).toBe(true);
    const deduped = deduplicateUpgradedArtifacts(
      [
        NOTE_A,
        { ...NOTE_A, id: "note_migrated_1", spaceId: "shspc_craft_1" },
      ],
      sharedUpgradedSpaces,
      superseded,
    );
    expect(deduped).toHaveLength(1);
    expect(deduped[0]?.spaceId).toBe("shspc_craft_1");

    cleanup();
    render(<FirstSpaceOnboarding onCreateSpace={vi.fn().mockResolvedValue(undefined)} />);
    expect(screen.getByPlaceholderText("给第一个空间起个名字…")).toBeTruthy();
    expect(screen.getByRole("button", { name: "创建空间" })).toBeTruthy();

    cleanup();
    render(
      <TooltipProvider>
        <BotsView
          bots={[
            {
              id: "bot_1",
              name: "装帧顾问",
              handle: "book_designer",
            },
          ]}
          onBotsRefresh={vi.fn()}
          onSummonBot={vi.fn()}
          onToast={vi.fn()}
        />
      </TooltipProvider>,
    );
    const workbenchBtn = screen.getByRole("button", { name: "打开工作台" });
    // Card button uses crisp secondary styling, NOT primary cobalt bg-accent
    expect(workbenchBtn.className).not.toContain("bg-accent ");
  });

  it("enforces headerless 860×600 Orthogonal Settings where saving a 1st provider activates default and saving a 2nd provider NEVER overwrites the 1st global default", async () => {
    let modelSettings: RuntimeModelSettings = {
      defaultProvider: null,
      defaultModelId: null,
      defaultThinkingEffort: "medium",
      customGateways: [],
    };
    const storedSecrets: SecretMetadata[] = [];
    const savedModelSettingsHistory: RuntimeModelSettings[] = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();

      if (url === "/api/settings/model" && method === "GET") {
        return jsonResponse({ settings: modelSettings, activeDefaultModel: null });
      }
      if (url === "/api/settings/model" && method === "PUT") {
        const next = JSON.parse(String(init?.body ?? "{}")) as RuntimeModelSettings;
        modelSettings = next;
        savedModelSettingsHistory.push(next);
        return jsonResponse({
          settings: modelSettings,
          activeDefaultModel:
            modelSettings.defaultProvider && modelSettings.defaultModelId
              ? { provider: modelSettings.defaultProvider, modelId: modelSettings.defaultModelId }
              : null,
        });
      }
      if (url.startsWith("/api/secrets") && method === "GET") {
        return jsonResponse({ secrets: storedSecrets });
      }
      if (url === "/api/secrets" && method === "POST") {
        const body = JSON.parse(String(init?.body ?? "{}")) as { name: string; kind: string };
        const created: SecretMetadata = {
          id: `sec_${storedSecrets.length + 1}`,
          name: body.name,
          spaceId: null,
          kind: "api_key",
          externalRef: null,
          version: 1,
          revoked: false,
          createdAtMs: Date.now(),
          updatedAtMs: Date.now(),
          rotatedAtMs: null,
        };
        storedSecrets.push(created);
        return jsonResponse({ secret: created }, 201);
      }
      if (url.startsWith("/api/models/catalog")) {
        return jsonResponse({
          models: [
            { id: "gpt-4.1", displayName: "GPT-4.1", providerFamily: "openai", modelType: "chat" },
            {
              id: "deepseek-chat",
              displayName: "DeepSeek Chat",
              providerFamily: "deepseek",
              modelType: "chat",
            },
          ],
        });
      }
      if (url.startsWith("/api/onboarding/probe")) {
        return jsonResponse({
          anyConfigured: storedSecrets.length > 0,
          configuredProviders: storedSecrets.map((s) =>
            s.name === "OPENAI_API_KEY" ? "openai" : "deepseek",
          ),
          providers: [],
        });
      }
      return jsonResponse({});
    });

    const onToast = vi.fn();
    render(
      <TooltipProvider>
        <SettingsDialogView
          open={true}
          onOpenChange={vi.fn()}
          activeSpace={SPACE_A}
          theme="light"
          onThemeChange={vi.fn()}
          onMountFolder={vi.fn().mockResolvedValue(undefined)}
          onForgetSpace={vi.fn().mockResolvedValue(undefined)}
          onToast={onToast}
        />
      </TooltipProvider>,
    );

    // 0 providers configured -> calm status & NO open key form hijacking attention by default
    await waitFor(() => {
      expect(screen.getByText("配置下方任一服务商密钥后自动激活")).toBeTruthy();
    });
    expect(screen.queryByLabelText("OpenAI API Key")).toBeNull();

    // 1. Configure 1st provider (OpenAI) -> auto-sets OpenAI (gpt-4.1) as global default
    fireEvent.click(screen.getByRole("button", { name: "配置密钥 OpenAI" }));
    const openaiKeyInput = await screen.findByLabelText("OpenAI API Key");
    fireEvent.change(openaiKeyInput, { target: { value: "sk-openai-first-provider-key" } });
    fireEvent.click(screen.getByRole("button", { name: "验证并保存" }));

    await waitFor(() => {
      expect(storedSecrets.map((s) => s.name)).toContain("OPENAI_API_KEY");
      expect(modelSettings.defaultProvider).toBe("openai");
      expect(modelSettings.defaultModelId).toBe("gpt-4.1");
    });

    // 2. Configure 2nd provider (DeepSeek) -> stores DEEPSEEK_API_KEY while STRICTLY PRESERVING OpenAI as global default!
    const settingsCountBeforeSecond = savedModelSettingsHistory.length;
    fireEvent.click(screen.getByRole("button", { name: "配置密钥 DeepSeek" }));
    const deepseekKeyInput = await screen.findByLabelText("DeepSeek API Key");
    fireEvent.change(deepseekKeyInput, { target: { value: "sk-deepseek-second-provider-key" } });
    fireEvent.click(screen.getByRole("button", { name: "验证并保存" }));

    await waitFor(() => {
      expect(storedSecrets.map((s) => s.name)).toContain("DEEPSEEK_API_KEY");
    });
    expect(modelSettings.defaultProvider).toBe("openai");
    expect(modelSettings.defaultModelId).toBe("gpt-4.1");
    expect(savedModelSettingsHistory.length).toBe(settingsCountBeforeSecond);
    expect(onToast).toHaveBeenCalledWith("已保存 DeepSeek 密钥（全局默认模型保持不变）");

    // 3. Explicit "设为默认" switches global default to DeepSeek without touching keys
    fireEvent.click(await screen.findByRole("button", { name: "设为默认" }));
    await waitFor(() => {
      expect(modelSettings.defaultProvider).toBe("deepseek");
      expect(modelSettings.defaultModelId).toBe("deepseek-chat");
    });
  });
});
