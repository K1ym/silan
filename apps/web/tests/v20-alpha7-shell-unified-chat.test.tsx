import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CapabilityCell, CanvasDocument, DaemonEvent, NoteDocument, RuntimeModelSettings, Space } from "@silan/contracts";
import { Toaster, TooltipProvider } from "@silan/ui/components";
import { App } from "../src/App.tsx";
import { useSilanDock } from "../src/hooks/useSilanDock.ts";
import { useWorkspaceRealtime } from "../src/hooks/useWorkspaceRealtime.ts";
import { buildCommandPaletteItems, formatPlatformShortcut, stripWikiLinkBrackets } from "../src/lib/command-palette.ts";
import { REMOTE_COVER_FALLBACK_OPTIONS, getCuratedCoverArtworkDataUri, resolveDocumentCover } from "../src/lib/covers.ts";
import { buildTurnExecutionReceipt } from "../src/lib/dock-rehydrate.ts";
import { moveNoteToSpace } from "../src/transport/notes-api.ts";
import type { TurnExecutionResult } from "../src/transport/types.ts";
import {
  SilanRealtimeClient,
  type RealtimeConnectionState,
  type RealtimeEventHandler,
  type RealtimeStateHandler,
} from "../src/transport/ws-client.ts";
import { saveTurnMarkdownAsNote } from "../src/views/AppSilanDockBridge.tsx";
import { BackupPrivacySettingsPanel } from "../src/views/BackupPrivacySettingsPanel.tsx";
import { CustomGatewaysPanel, formatFriendlySecretName } from "../src/views/CustomGatewaysSection.tsx";
import { QuickCaptureModal } from "../src/views/QuickCaptureModal.tsx";
import { SettingsDialogView } from "../src/views/SettingsDialogView.tsx";
import { SpaceAuthorityDrawer } from "../src/views/SpaceAuthorityDrawer.tsx";
import { SpaceGovernanceDrawers } from "../src/views/SpaceGovernanceDrawers.tsx";
import { UnifiedRightSidebar } from "../src/views/UnifiedRightSidebar.tsx";
import { FirstSpaceOnboarding, WelcomeView } from "../src/views/WelcomeView.tsx";

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const SPACE_PUBLISH: Space = {
  id: "sp_publish", name: "秋季出版企划", description: "书目统筹与印厂校样", compartmentId: "cmp_sp_publish",
  spaceKind: "personal", status: "active", lifecycleState: "active", archivedAtMs: null,
  mountedFolders: ["/Users/lev/Books"], tags: [], isCodeSpace: false,
  createdAtMs: 1_715_000_000_000, updatedAtMs: 1_715_000_010_000,
};

const SPACE_SHARED: Space = {
  id: "shspc_editorial", name: "编辑部共创室", description: "端到端加密共享空间", compartmentId: "cmp_shspc_editorial",
  spaceKind: "shared", status: "active", lifecycleState: "active", archivedAtMs: null,
  mountedFolders: [], tags: [], isCodeSpace: false,
  createdAtMs: 1_715_000_005_000, updatedAtMs: 1_715_000_015_000,
};

const NOTE_PROOF: NoteDocument = {
  id: "note_proof_1", spaceId: "sp_publish", compartmentId: "cmp_sp_publish", title: "纸张打样记录", revision: 2,
  blocks: [{
    id: "blk_p1", noteId: "note_proof_1", sectionId: null, position: 0, kind: "paragraph", headingLevel: null,
    content: "内文采用 100g 象牙白道林纸，封面 260g 棉感特种纸。", contentHash: "1111222233334444", author: "user",
    attribution: { author: "user", actorId: "human:lev", createdAtMs: 1_715_000_000_000, updatedAtMs: 1_715_000_010_000, revision: 2 },
  }],
  sections: [], tags: [], ownershipMode: "personal_mountable",
  createdAtMs: 1_715_000_000_000, updatedAtMs: 1_715_000_010_000,
};

const CANVAS_LAYOUT: CanvasDocument = {
  id: "cv_layout_1", spaceId: "sp_publish", compartmentId: "cmp_sp_publish", title: "版式节奏推演",
  kind: "freeform", nodes: [], edges: [], tags: [], revision: 1,
  createdAtMs: 1_715_000_000_000, updatedAtMs: 1_715_000_010_000,
};

const makeTrustCell = (overrides: Partial<CapabilityCell> = {}): CapabilityCell => ({
  id: "cell_limit_1", spaceId: "sp_publish", compartmentId: "cmp_sp_publish", actorScope: "silan:brain",
  botId: null, botCompartmentId: null, actionClass: "s2.files_patch_batch", targetScope: "/Users/lev/Books",
  effectClass: "reversible", state: "revoked", consecutiveConfirmations: 0, requiredConfirmations: 3, totalOverturns: 0,
  envelope: { maxBytesChanged: 8192, maxFilesPerAction: 1, maxCostUsdPerOp: 1_000_000, maxOpsPerHour: 20 },
  opsInWindow: 1, windowStartMs: 1_715_000_000_000, authorityEpoch: 1, mandateFingerprint: "a".repeat(64),
  grantedAtMs: 1_715_000_000_000, expiresAtMs: null, lastUsedAtMs: 1_715_000_020_000,
  revokedReason: "Files count (2) exceeded cell limit (1)",
  createdAtMs: 1_715_000_000_000, updatedAtMs: 1_715_000_020_000, ...overrides,
});

beforeEach(() => {
  localStorage.clear();
  window.history.replaceState(null, "", "/");
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Silan v2.0.0-alpha.7 Track 3 — Unified Single Conversation Stream, Three-Column Floating Trio, History, IA & Settings", () => {
  it("defaults dock.mode to 'pill', forwards contextSpaceId, merges legacy space conversations, rehydrates thinking/toolCalls/touchedNotes/isError with includeRecovery=1&includeRunStatus=1, and moves notes across spaces", async () => {
    const turnRequests: Array<Record<string, unknown>> = [];
    const fetchedTurnUrls: string[] = [];
    const movedRequests: Array<{ url: string; body: Record<string, unknown> }> = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();

      if (url === "/api/spaces/personal/conversations" && method === "GET") {
        return jsonResponse({
          spaceId: "personal",
          conversations: [{
            conversationId: "conv_global_1", turnCount: 2, firstTurnAtMs: 1_000, lastTurnAtMs: 5_000,
            lastSpeaker: null, lastMode: "model", preview: "全局统一书目讨论",
          }],
        });
      }
      if (url === "/api/spaces/sp_publish/conversations" && method === "GET") {
        return jsonResponse({
          spaceId: "sp_publish",
          conversations: [{
            conversationId: "conv_legacy_space_1", turnCount: 1, firstTurnAtMs: 2_000, lastTurnAtMs: 3_000,
            lastSpeaker: null, lastMode: "model", preview: "旧空间专属校样会话",
          }],
        });
      }
      if (url.startsWith("/api/spaces/personal/turns") && method === "GET") {
        fetchedTurnUrls.push(url);
        return jsonResponse({
          spaceId: "personal",
          conversationId: "conv_global_1",
          runs: [{
            runId: "run_failed_2", attemptId: "att_2", attemptCount: 1, spaceId: "personal",
            conversationId: "conv_global_1", turnId: "turn_err_2", clientRequestId: null,
            runStatus: "failed_clean", attemptStatus: "failed_clean", startedAtMs: 4_000, updatedAtMs: 4_500,
          }],
          turns: [
            {
              id: "turn_ok_1", conversationId: "conv_global_1", turnWeight: "heavyweight",
              userPrompt: "帮我把打样结论整理成笔记", assistantReply: "已整理并写入空间笔记。",
              provider: "deepseek", modelId: "deepseek-reasoner", speaker: null, mode: "model",
              thinking: "先核对 100g 道林纸参数，再创建结构化笔记。", thinkingDurationMs: 2400,
              toolCalls: [{ id: "tc_1", toolName: "create_note", label: "创建笔记：纸张打样记录", status: "done" }],
              touchedNotes: [{
                noteId: "note_proof_1", title: "纸张打样记录", spaceId: "sp_publish",
                spaceName: "秋季出版企划", revision: 2, source: "s2_tool",
              }],
              citations: [], createdAtMs: 3_000,
            },
            {
              id: "turn_err_2", conversationId: "conv_global_1", turnWeight: "lightweight",
              userPrompt: "继续同步印厂排期", assistantReply: "请求未完成（上游超时）",
              provider: "deepseek", modelId: "deepseek-chat", speaker: null, mode: "model",
              runId: "run_failed_2", citations: [], createdAtMs: 4_500,
            },
          ],
        });
      }
      if (url.startsWith("/api/spaces/sp_publish/turns") && method === "GET") {
        fetchedTurnUrls.push(url);
        return jsonResponse({
          spaceId: "sp_publish",
          conversationId: "conv_legacy_space_1",
          turns: [{
            id: "turn_legacy_1", conversationId: "conv_legacy_space_1", turnWeight: "lightweight",
            userPrompt: "核对封面烫金面积", assistantReply: "封面烫金控制在 18×24mm。",
            provider: "openai", modelId: "gpt-4.1", speaker: null, mode: "model", citations: [], createdAtMs: 3_000,
          }],
        });
      }
      if (url === "/api/runtime/turn" && method === "POST") {
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        turnRequests.push(body);
        return jsonResponse({
          turnId: "turn_live_3", conversationId: "conv_global_1", turnWeight: "lightweight",
          reply: "已在秋季出版企划上下文下完成核查。", mode: "model",
          touchedNotes: [{
            noteId: "note_proof_1", title: "纸张打样记录", spaceId: "sp_publish",
            spaceName: "秋季出版企划", revision: 3, source: "s2_tool",
          }],
        });
      }
      if (url === "/api/spaces/sp_publish/notes/note_proof_1/move" && method === "POST") {
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        movedRequests.push({ url, body });
        return jsonResponse({
          moved: true, sourceSpaceId: "sp_publish", targetSpaceId: String(body.targetSpaceId),
          note: { ...NOTE_PROOF, spaceId: String(body.targetSpaceId) },
        });
      }
      if (url === "/api/spaces/sp_publish/notes" && method === "POST") {
        return jsonResponse({ note: NOTE_PROOF }, 201);
      }
      return jsonResponse({});
    });

    const { result } = renderHook(() =>
      useSilanDock({
        activeSpaceId: "sp_publish",
        contextSpaceId: "sp_publish",
        usePersonalGlobalChat: true,
        spaces: [SPACE_PUBLISH],
        contextLabel: "秋季出版企划",
      }),
    );

    expect(result.current.mode).toBe("pill");

    await waitFor(() => {
      expect(result.current.activeConversationId).toBe("conv_global_1");
      expect(result.current.turns).toHaveLength(4);
    });

    expect(fetchedTurnUrls[0]).toContain("includeRecovery=1");
    expect(fetchedTurnUrls[0]).toContain("includeRunStatus=1");

    const firstAssistant = result.current.turns[1]!;
    expect(firstAssistant.thinking).toContain("100g 道林纸");
    expect(firstAssistant.thinkingDurationMs).toBe(2400);
    expect(firstAssistant.toolCalls?.[0]?.toolName).toBe("create_note");
    expect(firstAssistant.toolCalls?.[0]?.status).toBe("ok");
    expect(firstAssistant.receipt?.artifactSpaceId).toBe("sp_publish");
    expect(firstAssistant.receipt?.artifactSpaceName).toBe("秋季出版企划");
    expect(firstAssistant.receipt?.artifacts?.[0]).toMatchObject({
      id: "note_proof_1",
      spaceId: "sp_publish",
      spaceName: "秋季出版企划",
    });
    expect(result.current.turns[3]!.isError).toBe(true);

    await waitFor(() => {
      expect(result.current.conversations.map((c) => c.conversationId)).toContain("conv_legacy_space_1");
    });

    await act(async () => {
      await result.current.submitPrompt("继续核查内文克重");
    });
    expect(turnRequests[0]).toMatchObject({
      spaceId: "personal",
      contextSpaceId: "sp_publish",
      conversationId: "conv_global_1",
    });

    await act(async () => {
      await result.current.selectConversation("conv_legacy_space_1");
    });
    expect(result.current.activeConversationId).toBe("conv_legacy_space_1");
    expect(result.current.turns[1]?.content).toContain("18×24mm");

    expect(
      buildTurnExecutionReceipt({
        conversationId: "conv_0",
        turnId: "t_local_0",
        reply: "尚未配置模型服务",
        citations: [],
        toolCalls: [],
        modifiedNoteIds: [],
        suspendedFiberId: null,
        batchIds: [],
        costUsd: null,
        costKnown: false,
        costLabel: "未计费",
        status: "done",
        isLocalFallback: true,
      } satisfies TurnExecutionResult),
    ).toBeNull();

    const moveRes = await moveNoteToSpace("sp_publish", "note_proof_1", "shspc_editorial");
    expect(movedRequests[0]).toEqual({
      url: "/api/spaces/sp_publish/notes/note_proof_1/move",
      body: { targetSpaceId: "shspc_editorial" },
    });
    expect(moveRes.note.spaceId).toBe("shspc_editorial");

    render(<TooltipProvider><Toaster /></TooltipProvider>);
    const savedReceiptSpy = vi.fn();
    await saveTurnMarkdownAsNote({
      markdown: "# 印厂纸张确认单\n\n确认 100g 象牙白道林纸",
      targetSpaceId: "sp_publish",
      targetSpaceName: "秋季出版企划",
      turnId: "turn_ok_1",
      upsertNote: vi.fn(),
      onOpenArtifact: vi.fn(),
      onNoteSavedReceipt: savedReceiptSpy,
      showToast: vi.fn(),
    });
    expect(savedReceiptSpy).toHaveBeenCalledWith("turn_ok_1", NOTE_PROOF, "秋季出版企划");
    expect(await screen.findByText("已存到「秋季出版企划」")).toBeTruthy();
  });

  it("keeps ONE unified conversation stream & activeApproval alive across destinations and right-rail expand/collapse, deduplicates pendingCount=1, restores Three-Column Floating Trio, and handles Browser Back/Forward popstate", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/api/auth/session")) return jsonResponse({ authenticated: true, principal: "human:lev" });
      if (url.includes("/api/workspace/bootstrap")) {
        return jsonResponse({
          spaces: [SPACE_PUBLISH, SPACE_SHARED],
          bots: [{ id: "bot_1", name: "校对助手", handle: "proof" }],
        });
      }
      if (url === "/api/spaces/personal/conversations") {
        return jsonResponse({
          spaceId: "personal",
          conversations: [{
            conversationId: "conv_unified_99", turnCount: 1, firstTurnAtMs: 1_000, lastTurnAtMs: 2_000,
            lastSpeaker: null, lastMode: "model", preview: "统一对话流不中断",
          }],
        });
      }
      if (url.startsWith("/api/spaces/personal/turns")) {
        return jsonResponse({
          spaceId: "personal",
          conversationId: "conv_unified_99",
          turns: [{
            id: "turn_u1", conversationId: "conv_unified_99", turnWeight: "heavyweight",
            userPrompt: "批量校对书稿目录", assistantReply: "准备就绪，请确认写入。",
            provider: "openai", modelId: "gpt-4.1", speaker: null, mode: "model", citations: [], createdAtMs: 2_000,
            recovery: { batchId: "batch_dup_1", suspendedFiberId: "fib_same_1" },
          }],
        });
      }
      if (url.endsWith("/s2/fibers/fib_same_1")) {
        return jsonResponse({
          fiber: {
            fiberId: "fib_same_1", spaceId: "personal", kind: "batch_coedit", status: "suspended",
            batchId: "batch_dup_1", summary: "更新目录章节编号", unifiedDiffs: [],
            authorityEpoch: 1, mandateFingerprint: "b".repeat(64), hasResumeSnapshot: true,
            createdAtMs: 2_000, updatedAtMs: 2_000,
          },
        });
      }
      if (url.includes("/contents")) {
        return jsonResponse({
          mounts: [], notes: [NOTE_PROOF], canvases: [CANVAS_LAYOUT],
          counts: { mounts: 0, notes: 1, canvases: 1, total: 2 },
        });
      }
      if (url.includes("/notes/note_proof_1")) return jsonResponse({ note: NOTE_PROOF });
      if (url.includes("/activity")) {
        return jsonResponse({
          items: [],
          currentProgress: {
            pendingApprovals: [{
              entryId: "act_pending_1", fiberId: "fib_same_1", category: "approval",
              action: "batch_coedit", outcome: "pending", label: "更新目录章节编号", occurredAtMs: 2_000,
            }],
            activeRuns: [], unverifiedEffects: [],
          },
        });
      }
      return jsonResponse({ notes: [NOTE_PROOF], canvases: [CANVAS_LAYOUT], commitments: [], conversations: [] });
    });

    const pushStateSpy = vi.spyOn(window.history, "pushState");
    const origWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1440 });
    try {
      render(<App />);
      await waitFor(() => expect(screen.getAllByText("秋季出版企划").length).toBeGreaterThan(0));

      const desk = screen.getByTestId("floating-trio-desk");
      expect(desk.className).toContain("md:bg-studio");
      expect(desk.className).toContain("md:p-2.5");
      const sidebar = screen.getByLabelText("主侧栏");
      expect(sidebar.className).toContain("rounded-card");
      expect(sidebar.className).toContain("bg-surface");
      expect(sidebar.className).toContain("border-hairline");
      const centerStage = screen.getByTestId("center-floating-stage");
      expect(centerStage.className).toContain("md:rounded-card");
      expect(centerStage.className).toContain("bg-surface");

      expect(within(sidebar).getByText("对话")).toBeTruthy();
      expect(within(sidebar).getByText("AI 助手")).toBeTruthy();
      expect(within(sidebar).queryByText("思岚对话")).toBeNull();
      expect(within(sidebar).queryByRole("button", { name: "共享空间" })).toBeNull();
      expect(within(sidebar).getByText("编辑部共创室")).toBeTruthy();
      expect(within(sidebar).getByText("共享")).toBeTruthy();
      expect(within(sidebar).getByRole("button", { name: /加入共享空间/ })).toBeTruthy();

      const searchBtn = within(sidebar).getByRole("button", { name: "全局搜索" });
      expect(searchBtn.className).toContain("bg-recessed");
      expect(searchBtn.querySelector("kbd")).toBeNull();
      expect(within(sidebar).getByRole("button", { name: /切换到(深色|浅色)主题/ })).toBeTruthy();

      await waitFor(() => {
        const chatRow = within(sidebar).getByText("对话").closest("div")!;
        expect(chatRow.textContent).toContain("1");
        expect(chatRow.textContent).not.toContain("2");
      });

      const pushCountBeforeNote = pushStateSpy.mock.calls.length;
      fireEvent.click(within(sidebar).getByRole("button", { name: "纸张打样记录" }));
      await waitFor(() => expect(window.location.search).toContain("note=note_proof_1"));
      expect(pushStateSpy.mock.calls.length).toBeGreaterThan(pushCountBeforeNote);

      window.history.replaceState(null, "", "/?view=space&space=sp_publish");
      act(() => { window.dispatchEvent(new PopStateEvent("popstate")); });
      await waitFor(() => expect(window.location.search).not.toContain("note=note_proof_1"));

      fireEvent.click(screen.getByRole("button", { name: "展开右侧协作栏" }));
      const rightRail = screen.getByLabelText("全局右侧协作栏");
      expect(rightRail.className).toContain("rounded-card");
      fireEvent.click(within(rightRail).getByRole("button", { name: "对话" }));
      await waitFor(() => {
        expect(within(rightRail).getByText("批量校对书稿目录")).toBeTruthy();
        expect(within(rightRail).getAllByText("更新目录章节编号").length).toBeGreaterThan(0);
      });

      fireEvent.click(within(rightRail).getByRole("button", { name: /展开全屏对话|全屏对话/ }));
      await waitFor(() => {
        const main = screen.getByRole("main");
        expect(within(main).getByText("批量校对书稿目录")).toBeTruthy();
        expect(within(main).getAllByText("更新目录章节编号").length).toBeGreaterThan(0);
      });
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: origWidth });
    }
  });

  it("suppresses historical catch-up approval toasts in useWorkspaceRealtime and only toasts once for live connected approvals", () => {
    const origWS = globalThis.WebSocket;
    if (typeof origWS !== "function") {
      globalThis.WebSocket = class StubWS {} as unknown as typeof WebSocket;
    }

    let currentState: RealtimeConnectionState = "connecting";
    const eventHandlers = new Set<RealtimeEventHandler>();
    const stateHandlers = new Set<RealtimeStateHandler>();

    vi.spyOn(SilanRealtimeClient.prototype, "getState").mockImplementation(() => currentState);
    vi.spyOn(SilanRealtimeClient.prototype, "connect").mockResolvedValue(undefined);
    vi.spyOn(SilanRealtimeClient.prototype, "disconnect").mockImplementation(() => {
      currentState = "disconnected";
    });
    vi.spyOn(SilanRealtimeClient.prototype, "onEvent").mockImplementation((fn) => {
      eventHandlers.add(fn);
      return () => eventHandlers.delete(fn);
    });
    vi.spyOn(SilanRealtimeClient.prototype, "onStateChange").mockImplementation((fn) => {
      stateHandlers.add(fn);
      return () => stateHandlers.delete(fn);
    });

    try {
      const onToast = vi.fn();
      renderHook(() =>
        useWorkspaceRealtime({
          enabled: true, activeSpace: SPACE_PUBLISH, activeNoteId: null, activeCanvas: null,
          onLockWorkspace: vi.fn(), onActiveSpaceShredded: vi.fn(),
          onRefreshWorkspace: vi.fn().mockResolvedValue(undefined),
          onRefreshSpace: vi.fn().mockResolvedValue(undefined),
          onRefreshActiveNote: vi.fn().mockResolvedValue(undefined),
          onActiveNoteDeleted: vi.fn(),
          onCanvasUpdated: vi.fn(), onActiveCanvasDeleted: vi.fn(), onBotsChanged: vi.fn(), onToast,
        }),
      );

      act(() => {
        for (const fn of eventHandlers) {
          fn({
            cursor: 1, type: "s2.fiber_suspended", spaceId: "sp_publish",
            entityId: "fib_hist_1", payload: { suspendedFiberId: "fib_hist_1" }, occurredAtMs: 1_000,
          } as unknown as DaemonEvent);
        }
      });
      expect(onToast).not.toHaveBeenCalled();

      act(() => {
        currentState = "connected";
        for (const fn of stateHandlers) fn("connected");
      });
      act(() => {
        for (const fn of eventHandlers) {
          fn({
            cursor: 2, type: "s2.fiber_suspended", spaceId: "sp_publish",
            entityId: "fib_live_2", payload: { suspendedFiberId: "fib_live_2" }, occurredAtMs: 2_000,
          } as unknown as DaemonEvent);
          fn({
            cursor: 3, type: "effect.prepared", spaceId: "sp_publish",
            entityId: "fib_live_2", payload: { fiberId: "fib_live_2" }, occurredAtMs: 2_100,
          } as unknown as DaemonEvent);
        }
      });
      expect(onToast).toHaveBeenCalledTimes(1);
      expect(onToast).toHaveBeenCalledWith("有新的操作等待你确认");
    } finally {
      globalThis.WebSocket = origWS;
    }
  });

  it("preserves WelcomeView editorial soul, offers warm inline first-run API key onboarding with 1-click skip, and purges procedural SVG cover slop", async () => {
    for (const opt of REMOTE_COVER_FALLBACK_OPTIONS) {
      expect(getCuratedCoverArtworkDataUri(opt.id)).toBeNull();
      expect(resolveDocumentCover(opt.id).artworkDataUri).toBeNull();
    }

    render(<WelcomeView onSignedIn={vi.fn()} />);
    expect(screen.getByText("去触碰你本该拥有的一切。").className).toContain("silan-welcome-heading");
    cleanup();

    const onCreateSpace = vi.fn().mockResolvedValue(undefined);
    const onSaveQuickApiKey = vi.fn().mockResolvedValue(undefined);
    render(
      <FirstSpaceOnboarding
        modelConfigured={false}
        onCreateSpace={onCreateSpace}
        onSaveQuickApiKey={onSaveQuickApiKey}
        onOpenModelSettings={vi.fn()}
      />,
    );

    expect(screen.getByText("连接一个常用模型（可选）")).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText("给第一个空间起个名字…"), {
      target: { value: "我的写作室" },
    });
    fireEvent.click(screen.getByRole("button", { name: "稍后再配，先进入工作台" }));
    await waitFor(() => expect(onCreateSpace).toHaveBeenCalledWith("我的写作室"));
    expect(onSaveQuickApiKey).not.toHaveBeenCalled();
  });

  it("cleans up Right Rail shallow tabs, command-palette wiki-link stripping & platform shortcuts, QuickCaptureModal title, SpaceAuthorityDrawer plain Chinese, and Settings dedup + memory toggle", async () => {
    expect(stripWikiLinkBrackets("参考 [[纸张打样记录|内文道林纸]] 与 [[版式规范]]")).toBe(
      "参考 内文道林纸 与 版式规范",
    );
    expect(formatPlatformShortcut("K", "Linux x86_64")).toBe("Ctrl+K");
    expect(formatPlatformShortcut("J", "Win32")).toBe("Ctrl+J");
    expect(formatPlatformShortcut("K", "MacIntel")).toBe("⌘K");

    const paletteItems = buildCommandPaletteItems({
      activeSpace: SPACE_PUBLISH,
      spaces: [SPACE_PUBLISH, SPACE_SHARED],
      allNotes: [
        { ...NOTE_PROOF, title: "[[纸张打样记录]]" },
        { ...NOTE_PROOF, title: "[[纸张打样记录]]" },
      ],
      allCanvases: [],
      searchHits: [{
        id: "note_proof_1", entityId: "note_proof_1", kind: "note", entityKind: "note",
        spaceId: "sp_publish", title: "[[纸张打样记录]]", snippet: "详见 [[封面特种纸|260g 棉感纸]]", score: 0.9,
      }],
      platform: "Linux x86_64",
      onCreateNote: vi.fn(), onCreateCanvas: vi.fn(), onSummonSilan: vi.fn(), onOpenSettings: vi.fn(),
      onOpenNote: vi.fn(), onOpenNoteById: vi.fn(), onOpenCanvas: vi.fn(), onOpenToday: vi.fn(),
    });

    const summonItem = paletteItems.find((i) => i.id === "cmd:silan");
    expect(summonItem?.subtitle).toContain("Ctrl+J");
    expect(summonItem?.subtitle).not.toContain("⌘J");
    const hitItem = paletteItems.find((i) => i.id === "hit:note:note_proof_1");
    expect(hitItem?.label).toBe("纸张打样记录");
    expect(hitItem?.subtitle).toContain("260g 棉感纸");
    expect(hitItem?.subtitle).not.toContain("[[");
    expect(paletteItems.filter((i) => i.id.endsWith("note_proof_1"))).toHaveLength(1);

    render(
      <TooltipProvider>
        <UnifiedRightSidebar
          open onOpenChange={vi.fn()} upperOpen onUpperOpenChange={vi.fn()} upperTab="queue" onUpperTabChange={vi.fn()}
          miniChatOpen={false} onMiniChatOpenChange={vi.fn()} destination="space" isStudioMode={false}
          activeSpace={SPACE_PUBLISH} spaceActivity={null} dockStatus="idle" dockTasks={[]} activeApproval={null}
          workQueueRefreshTick={0} onInspectApproval={vi.fn()} onOpenNoteById={vi.fn()} onOpenCanvasById={vi.fn()}
          onRightRailHostRef={vi.fn()} dockedChatElement={<div>对话内容</div>}
        />
      </TooltipProvider>,
    );
    const rightRail = screen.getByLabelText("全局右侧协作栏");
    expect(within(rightRail).getByRole("button", { name: "对话" })).toBeTruthy();
    expect(within(rightRail).getByRole("button", { name: /^动态/ })).toBeTruthy();
    expect(within(rightRail).queryByRole("button", { name: "空间" })).toBeNull();
    expect(within(rightRail).queryByText("常用流程")).toBeNull();
    cleanup();

    render(<QuickCaptureModal open onOpenChange={vi.fn()} spaces={[SPACE_PUBLISH]} activeSpaceId="sp_publish" />);
    expect(screen.getByRole("dialog", { name: "快速录入" })).toBeTruthy();
    cleanup();

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "/api/spaces/sp_publish/trust-cells") {
        return jsonResponse({
          cells: [
            makeTrustCell({ id: "cell_limit_1", revokedReason: "Files count (2) exceeded cell limit (1)" }),
            makeTrustCell({ id: "cell_once_2", actionClass: "s2.note_patch", revokedReason: "once_this_turn" }),
          ],
        });
      }
      return jsonResponse({});
    });

    render(<SpaceAuthorityDrawer open onOpenChange={vi.fn()} space={SPACE_PUBLISH} />);
    await screen.findByText("已使用（单次授权）");
    expect(screen.getByText("已转为人工确认")).toBeTruthy();
    expect(screen.getByText(/超出单次自动放行文件数上限，已转为人工确认/)).toBeTruthy();
    expect(screen.queryByText("已吊销")).toBeNull();
    cleanup();

    const onForgetSpace = vi.fn().mockResolvedValue(undefined);
    render(
      <SpaceGovernanceDrawers
        activeDrawer="details" onClose={vi.fn()} space={SPACE_PUBLISH} activeConversationId={null}
        onSelectConversation={vi.fn()} onStartNewConversation={vi.fn()} onForgetSpace={onForgetSpace}
      />,
    );
    expect(screen.getByText("彻底遗忘当前空间")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "彻底遗忘" }));
    fireEvent.click(screen.getByRole("button", { name: "确认彻底销毁" }));
    await waitFor(() => expect(onForgetSpace).toHaveBeenCalledWith("sp_publish"));
    cleanup();

    let savedSettings: RuntimeModelSettings | null = null;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      if (url === "/api/settings/model" && method === "GET") {
        return jsonResponse({
          settings: {
            defaultProvider: "deepseek", defaultModelId: "deepseek-chat", defaultThinkingEffort: "medium",
            customGateways: [], shareGlobalChatMemoryWithSpaces: true,
          },
        });
      }
      if (url === "/api/settings/model" && method === "PUT") {
        savedSettings = JSON.parse(String(init?.body ?? "{}")) as RuntimeModelSettings;
        return jsonResponse({ settings: savedSettings });
      }
      if (url.startsWith("/api/privacy/audit")) {
        return jsonResponse({
          auditedAtMs: 1_715_000_050_000, ring0ChainValid: true, authorityEpoch: 1, imeAuthorityEpoch: 1,
          imeDevices: [], mcpMemoryClients: [],
          memoryAccessLog: [
            {
              id: 1, tsMs: 1_715_000_040_000, actorId: "silan:brain", operation: "assemble_l1", layer: "L1",
              callerSpaceId: "sp_publish", callerConversationId: null, targetMemoryId: null,
              targetSpaceId: "sp_publish", targetCompartmentId: "cmp_sp_publish", crossSpace: false, allowed: true, resultCount: 3,
            },
            {
              id: 2, tsMs: 1_715_000_030_000, actorId: "silan:brain", operation: "assemble_l0", layer: "L0",
              callerSpaceId: "sp_publish", callerConversationId: null, targetMemoryId: null,
              targetSpaceId: "sp_publish", targetCompartmentId: "cmp_sp_publish", crossSpace: false, allowed: true, resultCount: 1,
            },
          ],
          fileEffects: [], pendingShredCompartments: [], compartments: [], botCompartments: [],
        });
      }
      return jsonResponse({ devices: [], nodes: [], secrets: [] });
    });

    render(<BackupPrivacySettingsPanel open onToast={vi.fn()} />);
    await screen.findByText("记忆目录装配");
    expect(screen.getByText("记忆摘要装配")).toBeTruthy();
    expect(screen.queryByText("assemble_l1")).toBeNull();
    expect(screen.queryByText("assemble_l0")).toBeNull();

    const memoryShareSwitch = screen.getByRole("switch", { name: "在个人空间中共享全局对话记忆" });
    expect(memoryShareSwitch.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(memoryShareSwitch);
    await waitFor(() => expect(savedSettings?.shareGlobalChatMemoryWithSpaces).toBe(false));
    cleanup();

    expect(formatFriendlySecretName("GATEWAY_STUDIO_API_KEY").label).toBe("自定义接口密钥（Studio）");
    render(<CustomGatewaysPanel settings={null} secrets={[]} onSettingsUpdated={vi.fn()} onToast={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "添加自定义接口" }));
    expect((screen.getByLabelText("接口关联凭据名称") as HTMLInputElement).placeholder).toBe("例如：OPENAI_RELAY_KEY");
    cleanup();

    render(
      <TooltipProvider>
        <SettingsDialogView
          open onOpenChange={vi.fn()} activeSpace={SPACE_PUBLISH} initialTab="devices" theme="light"
          onThemeChange={vi.fn()} onMountFolder={vi.fn().mockResolvedValue(undefined)}
          onForgetSpace={vi.fn().mockResolvedValue(undefined)} onLogout={vi.fn().mockResolvedValue(undefined)}
          onToast={vi.fn()}
        />
      </TooltipProvider>,
    );
    expect(screen.queryByLabelText("Silan Connect 账号与远程访问")).toBeNull();
    const nav = screen.getByRole("navigation", { name: "设置分类" });
    fireEvent.click(within(nav).getByRole("button", { name: "常规与外观" }));
    expect(screen.queryByRole("button", { name: "退出登录" })).toBeNull();
    fireEvent.click(within(nav).getByRole("button", { name: "授权与连接" }));
    await screen.findByLabelText("Silan Connect 账号与远程访问");
    expect(screen.getByRole("button", { name: "退出登录" })).toBeTruthy();
  });
});
