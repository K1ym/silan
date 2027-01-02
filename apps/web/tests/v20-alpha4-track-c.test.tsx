// @vitest-environment happy-dom
import { useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { NoteDocument, Space } from "@silan/contracts";
import { Dialog, Toaster, toast } from "@silan/ui/components";
import { SilanDock, ToolTrace } from "@silan/ui/ai";
import { PaperBlockEditor, type PaperBlockItem } from "@silan/ui/patterns";
import { App } from "../src/App.tsx";
import { DOCUMENT_COVER_OPTIONS } from "../src/lib/covers.ts";
import {
  clearDiagnosticsForTest,
  getRecentDiagnostics,
  installDiagnosticsCollector,
} from "../src/lib/diagnostics-collector.ts";
import {
  buildTurnExecutionReceipt,
  persistedTurnsToDockTurns,
  stripInternalPromptFraming,
  upsertDockSubAgent,
} from "../src/lib/dock-context.ts";
import { extractNoteSnippet } from "../src/lib/note-ops.ts";
import { normalizeTurnPayload, stripRawToolJsonFromProse } from "../src/transport/turn-normalizer.ts";
import { readScreenshotFile } from "../src/views/BetaFeedbackDialog.tsx";
import { CustomGatewaysPanel } from "../src/views/CustomGatewaysSection.tsx";
import { DesktopWindowControls } from "../src/views/DesktopWindowControls.tsx";
import { PaperStudioView } from "../src/views/PaperStudioView.tsx";
import { SettingsDialogView } from "../src/views/SettingsDialogView.tsx";
import { SidebarSpacesSection } from "../src/views/SidebarSpacesSection.tsx";
import { FirstSpaceOnboarding } from "../src/views/WelcomeView.tsx";

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const STUDIO_SPACE: Space = {
  id: "sp_design_studio",
  name: "产品设计工作室",
  description: "视觉规范与手稿",
  compartmentId: "cmp_sp_design_studio",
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

const STUDIO_NOTE: NoteDocument = {
  id: "note_studio_1",
  spaceId: "sp_design_studio",
  compartmentId: "cmp_sp_design_studio",
  title: "纸张质感手稿",
  revision: 1,
  blocks: [
    {
      id: "blk_a",
      noteId: "note_studio_1",
      sectionId: null,
      position: 0,
      kind: "paragraph",
      headingLevel: null,
      content: "第一段引导文字",
      contentHash: "h1",
      author: "user",
      attribution: {
        author: "user",
        actorId: "human:owner",
        createdAtMs: 1_700_000_000_000,
        updatedAtMs: 1_700_000_000_000,
        revision: 1,
      },
    },
  ],
  sections: [],
  tags: [],
  createdAtMs: 1_700_000_000_000,
  updatedAtMs: 1_700_000_000_000,
};

afterEach(() => {
  cleanup();
  clearDiagnosticsForTest();
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState(null, "", "/");
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  vi.restoreAllMocks();
});

describe("Silan v2.0.0-alpha.4 Track C — Frameless Safe-Zone, Physical Feel, Paper Sheet, Single-Tier Rail & Human Copy", () => {
  it("[P0-1] renders DesktopWindowControls as h-[32px] z-[70] non-overlapping strip without duplicate onMouseDown, dismisses topmost Dialog via Escape on document.body, and deduplicates bottom-right Toaster", async () => {
    const invokeSpy = vi.fn().mockResolvedValue(false);
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = { invoke: invokeSpy };

    render(<DesktopWindowControls />);
    const bar = screen.getByTestId("desktop-window-controls-bar");
    expect(bar.className).toContain("hidden");
    expect(bar.className).toContain("md:flex");
    expect(bar.className).toContain("fixed");
    expect(bar.className).toContain("top-0");
    expect(bar.className).toContain("right-0");
    expect(bar.className).toContain("h-8");
    expect(bar.className).toContain("w-[138px]");
    expect(bar.className).toContain("z-[80]");

    const captionButtons = bar.querySelectorAll("button");
    expect(captionButtons.length).toBe(3);
    for (const btn of captionButtons) {
      expect(btn.className).toContain("w-[46px]");
      expect(btn.className).toContain("h-8");
      expect(btn.className).toContain("rounded-none");
    }
    invokeSpy.mockClear();
    fireEvent.mouseDown(bar, { button: 0, detail: 1 });
    // Tauri v2 handles [data-tauri-drag-region] natively — React onMouseDown MUST NOT duplicate start_dragging
    expect(invokeSpy).not.toHaveBeenCalledWith("plugin:window|start_dragging", expect.anything());
    cleanup();

    // BaseDialog Escape dismissal when focus shifts to document.body
    const onCloseOuter = vi.fn();
    const onCloseInner = vi.fn();
    render(
      <>
        <Dialog open onOpenChange={onCloseOuter} title="外层设置弹窗">
          <div>外层内容</div>
        </Dialog>
        <Dialog open onOpenChange={onCloseInner} title="内层确认弹窗">
          <div>内层内容</div>
        </Dialog>
      </>,
    );
    document.body.focus();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onCloseInner).toHaveBeenCalledWith(false);
    expect(onCloseOuter).not.toHaveBeenCalled();
    cleanup();

    // Bottom-right Toaster deduplication & stale error dismissal on new success
    render(<Toaster />);
    act(() => {
      toast.error("连接探测失败");
    });
    await waitFor(() => {
      expect(screen.getAllByRole("heading", { name: "连接探测失败", hidden: true })).toHaveLength(1);
    });

    act(() => {
      toast.success("已创建空间「个人随笔」");
      toast.success("已创建空间「个人随笔」");
    });

    await waitFor(() => {
      expect(
        screen.getAllByRole("heading", { name: "已创建空间「个人随笔」", hidden: true }),
      ).toHaveLength(1);
      expect(screen.queryByRole("heading", { name: "连接探测失败", hidden: true })).toBeNull();
    });
  });

  it("[P0-2] renders 4 warm Chinese templates in FirstSpaceOnboarding with active Velvet Cobalt primary CTA and strips Markdown control chars from snippets", () => {
    const onCreate = vi.fn().mockResolvedValue(undefined);
    render(<FirstSpaceOnboarding onCreateSpace={onCreate} />);

    for (const label of [
      "个人日常与随笔",
      "选题研究与写作",
      "旅行与生活企划",
      "项目与小店经营",
    ]) {
      expect(screen.getByText(label)).toBeTruthy();
    }
    const cta = screen.getByRole("button", { name: "创建空间" }) as HTMLButtonElement;
    expect(cta.disabled).toBe(false);
    expect(cta.className).toContain("bg-accent");

    fireEvent.click(screen.getByText("旅行与生活企划"));
    fireEvent.click(cta);
    expect(onCreate).toHaveBeenCalledWith("旅行与生活企划");

    // Markdown syntax stripped from Note card preview snippets
    const snippet = extractNoteSnippet({
      ...STUDIO_NOTE,
      blocks: [
        {
          ...STUDIO_NOTE.blocks[0]!,
          content: "## **重点标题** 与 ***加粗斜体***、`代码片段` 和 [参考链接](https://silan.io)",
        },
      ],
    });
    expect(snippet).toBe("重点标题 与 加粗斜体、代码片段 和 参考链接");
  });

  it("[P0-3 & P1-7] supports Backspace paragraph merge, mid-sentence Slash block insertion below, selection toolbar auto-flip near top, full-height paper sheet & bespoke painting gradient fallback", async () => {
    let blocks: PaperBlockItem[] = [
      { id: "p1", kind: "paragraph", headingLevel: null, content: "第一段开头", author: "user" },
      { id: "p2", kind: "paragraph", headingLevel: null, content: "续接尾部", author: "user" },
    ];

    function ControlledEditor({ initial }: { readonly initial: PaperBlockItem[] }) {
      const [items, setItems] = useState<PaperBlockItem[]>(initial);
      blocks = items;
      return (
        <PaperBlockEditor
          title="段落合并与斜杠测试"
          onTitleChange={vi.fn()}
          blocks={items}
          onChangeBlock={(id, content) =>
            setItems((prev) => prev.map((b) => (b.id === id ? { ...b, content } : b)))
          }
          onAddBlock={vi.fn()}
          onDeleteBlock={vi.fn()}
          onBlocksChange={(next) => setItems([...next])}
        />
      );
    }

    const { container } = render(<ControlledEditor initial={blocks} />);

    // 1. Backspace at offset 0 of p2 merges "续接尾部" onto p1!
    const p2Pm = container.querySelector<HTMLElement>('[data-block-id="p2"] .ProseMirror')!;
    fireEvent.focus(p2Pm);
    fireEvent.keyDown(p2Pm, { key: "Backspace" });

    await waitFor(() => {
      expect(blocks).toHaveLength(1);
      expect(blocks[0]?.content).toBe("第一段开头续接尾部");
    });
    cleanup();

    // 2. Non-empty block "/" slash command keeps prefix text untouched and inserts target block right below!
    const { container: midContainer } = render(
      <ControlledEditor
        initial={[
          { id: "p_mid", kind: "paragraph", headingLevel: null, content: "前半句文字", author: "user" },
        ]}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "在下方插入块" }));
    const slashMenu = await screen.findByTestId("paper-slash-menu");
    fireEvent.click(within(slashMenu).getByText("待办事项"));

    await waitFor(() => {
      expect(blocks).toHaveLength(2);
      expect(blocks[0]?.content).toBe("前半句文字");
      expect(blocks[1]?.kind).toBe("list");
      expect(blocks[1]?.content).toBe("- [ ] ");
    });

    // 3. Selection toolbar on first block auto-flips below selection (top >= 76px) so Document Title is never covered
    const firstPm = midContainer.querySelector<HTMLElement>('[data-block-id="p_mid"] .ProseMirror')!;
    fireEvent.focus(firstPm);
    const textNode = firstPm.querySelector("p")?.firstChild;
    if (textNode) {
      const range = document.createRange();
      range.setStart(textNode, 0);
      range.setEnd(textNode, 3);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
      document.dispatchEvent(new Event("selectionchange"));
    }
    const selToolbar = await screen.findByTestId("paper-selection-toolbar");
    expect(Number.parseInt(selToolbar.style.top, 10)).toBeGreaterThanOrEqual(76);
    cleanup();

    const rembrandt = DOCUMENT_COVER_OPTIONS.find((c) => c.id === "storm-cobalt")!;
    expect(rembrandt.previewGradient).toContain("--color-cover-storm-cobalt");

    render(
      <PaperStudioView
        note={STUDIO_NOTE}
        spaceName={STUDIO_SPACE.name}
        title={STUDIO_NOTE.title}
        blocks={[{ id: "b1", kind: "paragraph", headingLevel: null, content: "正文", author: "user" }]}
        saveState="saved"
        conflict={null}
        coverId="storm-cobalt"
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

    const sheet = screen.getByTestId("paper-studio-sheet");
    expect(sheet.className).toContain("min-h-[calc(100%-16px)]");
    expect(sheet.querySelector(".pb-24")).not.toBeNull();

    const banner = screen.getByTestId("paper-cover-banner");
    expect(banner.style.backgroundImage).toBe(rembrandt.previewGradient);
  });

  it("[P0-4 & P1-5] gates initial conversations/work-queue on authReady (0 startup 401s), strips [SituationFrame] & leaked tool JSON, deduplicates sub-agents by runId, suppresses 0-artifact disclaimer receipts, and preserves miniChatOpen across right-rail collapse", async () => {
    // 1. Strip [SituationFrame] and leaked tool output JSON
    expect(
      stripInternalPromptFraming(
        "[SituationFrame space=sp_1 activeView=note]\n[CurrentViewContext: note_1]\n帮我润色这段引言",
      ),
    ).toBe("帮我润色这段引言");

    const cleanedReply = stripRawToolJsonFromProse(
      '{"ok":true,"activated":["note_create"]}\n好的，已经为你准备好笔记结构。\n```json\n{"ok":true,"example":1}\n```',
    );
    expect(cleanedReply).not.toContain('"activated"');
    expect(cleanedReply).toContain("好的，已经为你准备好笔记结构。");
    expect(cleanedReply).toContain('"example":1');

    const hydrated = persistedTurnsToDockTurns([
      {
        id: "t_frame_1",
        conversationId: "c1",
        turnWeight: "lightweight",
        userPrompt: "[SituationFrame mode=docked] 请总结要点",
        assistantReply: '{"ok":true,"activated":["doc_search"]}\n这是三个核心要点。',
        provider: "openai",
        modelId: "gpt-4o",
        speaker: null,
        mode: "model",
        citations: [],
        createdAtMs: 1000,
      },
    ]);
    expect(hydrated[0]?.content).toBe("请总结要点");
    expect(hydrated[1]?.content).toBe("这是三个核心要点。");

    // 2. Sub-agent deduplication across tool callId + WS runId
    let subs = upsertDockSubAgent([], {
      id: "call_sub_9",
      agentName: "子智能体协作者",
      objective: "核对参考文献",
      status: "running",
    });
    subs = upsertDockSubAgent(subs, {
      id: "sub_run_77",
      runId: "sub_run_77",
      agentName: "文献核验员",
      objective: "核对参考文献",
      status: "done",
      summary: "全部 5 处引用已核实",
    });
    subs = upsertDockSubAgent(subs, {
      id: "call_sub_9",
      runId: "sub_run_77",
      agentName: "文献核验员",
      objective: "核对参考文献",
      status: "done",
      summary: "全部 5 处引用已核实",
    });
    expect(subs).toHaveLength(1);
    expect(subs[0]?.agentName).toBe("文献核验员");
    expect(subs[0]?.status).toBe("done");

    // 3. Pure-chat turn with 0 touched artifacts produces null receipt (zero gray disclaimer box!)
    const pureChatTurn = normalizeTurnPayload(
      { conversationId: "c_pure", replyText: "你好！今天想写点什么？", status: "done" },
      "c_pure",
    );
    expect(buildTurnExecutionReceipt(pureChatTurn)).toBeNull();

    // Turn that created a Note in another space carries actual spaceId onto artifact chip
    const artifactTurn = normalizeTurnPayload(
      {
        conversationId: "c_art",
        replyText: "已为你创建笔记。",
        status: "done",
        toolCalls: [
          {
            callId: "tc_n1",
            toolName: "note_create",
            status: "ok",
            outputPreview: JSON.stringify({
              ok: true,
              noteId: "note_inbox_99",
              title: "灵感速记",
              spaceId: "spc_personal_inbox",
            }),
          },
        ],
      },
      "c_art",
    );
    const artReceipt = buildTurnExecutionReceipt(artifactTurn);
    expect(artReceipt?.artifacts?.[0]).toEqual({
      id: "note_inbox_99",
      kind: "note",
      title: "灵感速记",
      spaceId: "spc_personal_inbox",
    });

    // 4. ToolTrace translates activate_tools -> "准备所需工具"
    render(<ToolTrace steps={[{ callId: "act_1", toolName: "activate_tools", status: "ok" }]} />);
    expect(screen.getByText("准备所需工具")).toBeTruthy();
    cleanup();

    // 5. Docked / embedded SilanDock renders compact SilanPromptComposer combining model & thinking into 1 single-line selector pill
    render(
      <SilanDock
        mode="docked"
        embedded
        onModeChange={vi.fn()}
        status="idle"
        contextAttached={false}
        onToggleContext={vi.fn()}
        draft=""
        onDraftChange={vi.fn()}
        turns={[]}
        tasks={[]}
        providerOptions={[
          {
            id: "deepseek",
            label: "DeepSeek",
            models: [{ id: "deepseek-reasoner", label: "DeepSeek R1", reasoning: true }],
          },
        ]}
        selectedProviderId="deepseek"
        selectedModelId="deepseek-reasoner"
        thinkingEffort="high"
        onThinkingEffortChange={vi.fn()}
        onSubmit={vi.fn()}
      />,
    );
    expect(screen.getByLabelText("选择模型与思考度").textContent).toContain("DeepSeek R1");
    expect(screen.getByLabelText("选择模型与思考度").textContent).toContain("· 深度");
    cleanup();

    // 6. Boot sequencing: zero 401 before #desktopBootstrap POST /api/auth/session settles + F5 note route restore + miniChatOpen preserved
    let authed = false;
    const unauthorizedUrls: string[] = [];
    window.history.replaceState(
      null,
      "",
      "/?space=sp_design_studio&note=note_studio_1#desktopBootstrap=slnd_boot_ok_2026",
    );

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith("/api/auth/session") && method === "POST") {
        await new Promise((r) => setTimeout(r, 25));
        authed = true;
        return jsonResponse({ authenticated: true, principal: "human:lev" });
      }
      if (!authed) {
        unauthorizedUrls.push(`${method} ${url}`);
        return jsonResponse({ error: "Unauthorized" }, 401);
      }
      if (url.includes("/api/workspace/bootstrap")) {
        return jsonResponse({ spaces: [STUDIO_SPACE], bots: [] });
      }
      if (url.includes("/api/spaces/sp_design_studio/notes/note_studio_1")) {
        return jsonResponse({ note: STUDIO_NOTE });
      }
      if (url.includes("/api/spaces/sp_design_studio/notes")) {
        return jsonResponse({ notes: [STUDIO_NOTE] });
      }
      if (url.includes("/contents")) {
        return jsonResponse({
          mounts: [],
          notes: [STUDIO_NOTE],
          canvases: [],
          counts: { mounts: 0, notes: 1, canvases: 0, total: 1 },
        });
      }
      if (url.includes("/activity")) {
        return jsonResponse({
          items: [],
          currentProgress: { pendingApprovals: [], activeRuns: [], unverifiedEffects: [] },
        });
      }
      return jsonResponse({ notes: [], canvases: [], commitments: [], conversations: [] });
    });

    render(<App />);
    await waitFor(() => {
      expect(screen.getByDisplayValue("纸张质感手稿")).toBeTruthy();
    });
    expect(unauthorizedUrls).toEqual([]);

    // Single-tier UnifiedRightSidebar inside Note shows 大纲 · 页面 · 动态 (zero 2-row stack) and preserves miniChatOpen on collapse/reopen
    const rightRail = screen.getByLabelText("全局右侧协作栏");
    await waitFor(() => {
      expect(within(rightRail).getByRole("button", { name: /^大纲/ })).toBeTruthy();
      expect(within(rightRail).getByRole("button", { name: "页面" })).toBeTruthy();
      expect(within(rightRail).getByRole("button", { name: /^动态/ })).toBeTruthy();
    });
    expect(within(rightRail).queryByRole("button", { name: "当前视图" })).toBeNull();

    fireEvent.click(within(rightRail).getByRole("button", { name: "开启思岚" }));
    expect(within(rightRail).getByLabelText("思岚")).toBeTruthy();

    fireEvent.click(within(rightRail).getByRole("button", { name: "收起右侧协作栏" }));
    fireEvent.click(screen.getAllByRole("button", { name: /展开右侧协作栏|页面大纲与设置/ })[0]!);
    await waitFor(() => {
      expect(within(screen.getByLabelText("全局右侧协作栏")).getByLabelText("思岚")).toBeTruthy();
    });
  });

  it("[P1-8 & P1-9] hides superseded personal spaces, avoids nested button semantics, preserves Custom Gateway reasoning/contextWindow metadata, auto-generates slug, exposes 全局默认模型, normalizes feedback PNGs & suppresses ResizeObserver noise", async () => {
    // 1. Superseded personal space hidden when upgraded shared space exists + sibling buttons (no nested button)
    const sharedSpace: Space = {
      ...STUDIO_SPACE,
      id: "shspc_team_1",
      name: "产品设计工作室",
      spaceKind: "shared",
    };
    const supersededPersonal: Space = {
      ...STUDIO_SPACE,
      id: "sp_old_personal",
      tags: ["upgraded_to_shared:shspc_team_1"],
    };

    const { container: spacesDom } = render(
      <SidebarSpacesSection
        variant="desktop"
        spaces={[supersededPersonal, sharedSpace]}
        activeSpace={sharedSpace}
        destination="space"
        allNotes={[]}
        allCanvases={[]}
        activeNoteId={null}
        activeCanvasId={null}
        onSelectSpace={vi.fn()}
        onCreateSpace={vi.fn().mockResolvedValue(undefined)}
        onOpenNote={vi.fn()}
        onOpenCanvas={vi.fn()}
      />,
    );
    expect(screen.getAllByText("产品设计工作室")).toHaveLength(1);
    expect(screen.getByText("共享")).toBeTruthy();
    expect(spacesDom.querySelectorAll("button button, button [role='button']").length).toBe(0);
    cleanup();

    // 2. CustomGatewaysPanel preserves reasoning/contextWindow/maxTokens, auto-generates slug & auto-sets default model when unconfigured
    let savedPayload: Record<string, unknown> | null = null;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url === "/api/settings/model/fetch-models" && method === "POST") {
        return jsonResponse({
          models: [
            {
              id: "Qwen2.5-Coder-32B",
              name: "Qwen 2.5 Coder 32B",
              contextWindow: 65_536,
              maxTokens: 16_384,
              reasoning: true,
            },
          ],
          fetchedAtMs: Date.now(),
        });
      }
      if (url === "/api/settings/model" && method === "PUT") {
        savedPayload = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        return jsonResponse({ settings: savedPayload, activeDefaultModel: null });
      }
      return jsonResponse({ catalog: { entries: [] }, secrets: [] });
    });

    render(
      <CustomGatewaysPanel
        settings={null}
        secrets={[]}
        onSettingsUpdated={vi.fn()}
        onToast={vi.fn()}
      />,
    );
    expect(screen.getByText("尚未接入自定义接口")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "添加自定义接口" }));
    // Empty-state card hidden while add form is open!
    expect(screen.queryByText("尚未接入自定义接口")).toBeNull();

    // Leave providerId empty -> auto-generated from Chinese Display Name!
    fireEvent.change(screen.getByLabelText("接口显示名称"), { target: { value: "本机推理服务" } });
    fireEvent.change(screen.getByLabelText("自定义接口地址"), {
      target: { value: "http://127.0.0.1:11434/v1" },
    });
    fireEvent.click(screen.getByRole("button", { name: "测试并拉取模型" }));
    await waitFor(() => {
      expect((screen.getByLabelText("自定义接口模型列表") as HTMLInputElement).value).toBe(
        "Qwen2.5-Coder-32B",
      );
    });
    fireEvent.click(screen.getByRole("button", { name: "保存接口" }));

    await waitFor(() => expect(savedPayload).not.toBeNull());
    const savedGateways = (savedPayload!.customGateways as Array<Record<string, unknown>>) ?? [];
    expect(savedGateways).toHaveLength(1);
    expect(String(savedGateways[0]!.providerId)).toMatch(/^custom-[a-z0-9]+$/);
    expect((savedGateways[0]!.models as Array<Record<string, unknown>>)[0]).toMatchObject({
      id: "Qwen2.5-Coder-32B",
      name: "Qwen 2.5 Coder 32B",
      contextWindow: 65_536,
      maxTokens: 16_384,
      reasoning: true,
    });
    expect(savedPayload!.defaultProvider).toBe(savedGateways[0]!.providerId);
    expect(savedPayload!.defaultModelId).toBe("Qwen2.5-Coder-32B");
    cleanup();

    // 3. SettingsDialogView renders 全局默认模型 card at top with py-5 scroll padding
    render(
      <SettingsDialogView
        open
        onOpenChange={vi.fn()}
        activeSpace={STUDIO_SPACE}
        theme="light"
        onThemeChange={vi.fn()}
        onMountFolder={vi.fn().mockResolvedValue(undefined)}
        onForgetSpace={vi.fn().mockResolvedValue(undefined)}
        onToast={vi.fn()}
      />,
    );
    expect(screen.getByLabelText("全局默认模型")).toBeTruthy();
    expect(screen.getByTestId("settings-content-pane").className).toContain("py-5");
    cleanup();

    // 4. BetaFeedbackDialog normalizes JPEG/WebP filenames & mimeType to image/png
    const jpegFile = new File([new Uint8Array([255, 216, 255, 224])], "capture.jpg", {
      type: "image/jpeg",
    });
    const normalized = await readScreenshotFile(jpegFile);
    expect(normalized?.filename).toBe("capture.png");
    expect(normalized?.mimeType).toBe("image/png");

    // 5. ResizeObserver loop noise suppressed in diagnostics-collector
    const uninstall = installDiagnosticsCollector();
    window.dispatchEvent(
      new ErrorEvent("error", {
        message: "ResizeObserver loop completed with undelivered notifications.",
      }),
    );
    expect(getRecentDiagnostics()).toHaveLength(0);
    uninstall();
  });
});
