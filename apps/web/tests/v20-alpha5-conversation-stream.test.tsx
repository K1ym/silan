// @vitest-environment happy-dom
import { useState } from "react";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  HonestReceipt,
  SilanDock,
  ToolTrace,
  type SilanDockTurn,
  type SilanMentionItem,
  type SilanPromptProviderOption,
} from "@silan/ui/ai";
import { useSilanDock } from "../src/hooks/useSilanDock.ts";
import { clearDiagnosticsForTest } from "../src/lib/diagnostics-collector.ts";
import {
  buildTurnExecutionReceipt,
  persistedTurnsToDockTurns,
} from "../src/lib/dock-context.ts";
import { normalizeTurnPayload } from "../src/transport/turn-normalizer.ts";

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const SAMPLE_PROVIDERS: readonly SilanPromptProviderOption[] = [
  {
    id: "anthropic",
    label: "Anthropic",
    configured: true,
    models: [
      { id: "claude-sonnet-4-6", label: "Claude Sonnet 4.6", reasoning: true },
      { id: "claude-opus-4-6", label: "Claude Opus 4.6", reasoning: true },
    ],
  },
  {
    id: "deepseek",
    label: "DeepSeek",
    configured: true,
    models: [{ id: "deepseek-reasoner", label: "DeepSeek R1", reasoning: true }],
  },
  {
    id: "openai",
    label: "OpenAI",
    configured: false,
    models: [{ id: "gpt-5.4", label: "GPT-5.4" }],
  },
];

const SAMPLE_MENTIONS: readonly SilanMentionItem[] = [
  { id: "note_1", kind: "note", label: "冬季刊打样排期", subtitle: "出版企划" },
  { id: "cv_1", kind: "canvas", label: "章节结构画布", subtitle: "空间画布" },
  { id: "file_1", kind: "file", label: "budget-2026.csv", subtitle: "挂载目录" },
  { id: "bot_1", kind: "bot", label: "文献核验员", subtitle: "协作者" },
];

afterEach(() => {
  cleanup();
  clearDiagnosticsForTest();
  localStorage.clear();
  sessionStorage.clear();
  vi.restoreAllMocks();
});

describe("Silan v2.0.0-alpha.5 Track 1 — Flagship Conversation Stream, Claude-Chin Composer & Global Chat Persistence", () => {
  it("auto-collapses ToolTrace on >= 2 completed steps while keeping 1-step & running/error batches expanded", () => {
    // 1. Single ok step renders directly expanded (100% compatible with single-step contract)
    const { rerender } = render(
      <ToolTrace
        steps={[
          {
            callId: "tc_single",
            toolName: "read_note",
            status: "ok",
            durationMs: 120,
            arguments: { noteId: "note_1" },
            outputPreview: "已读取 5 个段落",
          },
        ]}
      />,
    );

    expect(screen.getByText("读取动态笔记")).toBeTruthy();
    expect(screen.getByText("120ms")).toBeTruthy();
    expect(screen.queryByText(/已完成.*项工作区操作/)).toBeNull();

    // 2. >= 2 all-ok steps auto-collapse to a single quiet 26px summary row
    rerender(
      <ToolTrace
        steps={[
          { callId: "tc_1", toolName: "read_note", status: "ok", durationMs: 110 },
          { callId: "tc_2", toolName: "doc_search", status: "ok", durationMs: 190 },
          { callId: "tc_3", toolName: "note_patch_blocks", status: "ok", durationMs: 120 },
        ]}
      />,
    );

    const summaryToggle = screen.getByRole("button", {
      name: /已完成 3 项工作区操作 · 420ms/,
    });
    expect(summaryToggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("检索文档关键段落")).toBeNull();

    // Clicking expands all individual steps
    fireEvent.click(summaryToggle);
    expect(summaryToggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("读取动态笔记")).toBeTruthy();
    expect(screen.getByText("检索文档关键段落")).toBeTruthy();
    expect(screen.getByText("起草笔记修改")).toBeTruthy();

    // 3. Multi-step batch with a running step stays expanded by default
    cleanup();
    render(
      <ToolTrace
        steps={[
          { callId: "tc_r1", toolName: "read_note", status: "ok", durationMs: 85 },
          { callId: "tc_r2", toolName: "sandbox_compute", status: "running" },
        ]}
      />,
    );
    expect(screen.getByText("读取动态笔记")).toBeTruthy();
    expect(screen.getByText("运行本地计算核验")).toBeTruthy();
  });

  it("renders floating ↓ 回到底部 capsule when scrolled away from bottom and transitions 40px page header hairline & inline rename", async () => {
    const onRenameConversation = vi.fn();
    const onStartNewConversation = vi.fn();
    const onToggleRightRail = vi.fn();

    const turns: SilanDockTurn[] = Array.from({ length: 6 }, (_, idx) =>
      idx % 2 === 0
        ? { id: `u_${idx}`, role: "user", content: `第 ${idx + 1} 条提问` }
        : { id: `a_${idx}`, role: "assistant", content: `第 ${idx + 1} 条详细回答内容` },
    );

    const { container, rerender } = render(
      <SilanDock
        mode="page"
        onModeChange={vi.fn()}
        status="idle"
        contextAttached={false}
        onToggleContext={vi.fn()}
        draft=""
        onDraftChange={vi.fn()}
        turns={turns}
        tasks={[]}
        conversationTitle="秋季选题讨论"
        reserveWindowControlsInset
        rightRailOpen={false}
        onToggleRightRail={onToggleRightRail}
        onStartNewConversation={onStartNewConversation}
        onRenameConversation={onRenameConversation}
        onSubmit={vi.fn()}
      />,
    );

    // Header has data-tauri-drag-region, pr-[140px] safe-zone, borderless at scroll top
    const header = container.querySelector("header[data-tauri-drag-region]")!;
    expect(header).toBeTruthy();
    expect(header.className).toContain("pr-[140px]");
    expect(header.className).not.toContain("border-b");

    // Inline rename on clicking title
    fireEvent.click(screen.getByRole("button", { name: "秋季选题讨论" }));
    const renameInput = screen.getByLabelText("重命名当前对话") as HTMLInputElement;
    fireEvent.change(renameInput, { target: { value: "冬季刊终审排期" } });
    fireEvent.keyDown(renameInput, { key: "Enter" });
    expect(onRenameConversation).toHaveBeenCalledWith("冬季刊终审排期");

    fireEvent.click(screen.getByRole("button", { name: "新对话" }));
    expect(onStartNewConversation).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "展开右侧边栏" }));
    expect(onToggleRightRail).toHaveBeenCalledTimes(1);

    // Simulate user scrolling up from bottom inside StickToBottom.Content scroll container
    const scrollContainer = Array.from(container.querySelectorAll("div")).find(
      (el) => el.style.scrollbarGutter === "stable both-edges",
    )!;
    expect(scrollContainer).toBeTruthy();

    Object.defineProperty(scrollContainer, "scrollHeight", { configurable: true, value: 1600 });
    Object.defineProperty(scrollContainer, "clientHeight", { configurable: true, value: 400 });
    Object.defineProperty(scrollContainer, "scrollTop", {
      configurable: true,
      writable: true,
      value: 1200,
    });
    fireEvent.scroll(scrollContainer);

    scrollContainer.scrollTop = 120;
    fireEvent.wheel(scrollContainer, { deltaY: -160 });
    fireEvent.scroll(scrollContainer);

    await waitFor(() => {
      expect(header.className).toContain("border-b");
      expect(screen.getByRole("button", { name: /回到底部/ })).toBeTruthy();
    });

    // When status === "running", capsule shows pulsing "生成中 · 回到底部"
    rerender(
      <SilanDock
        mode="page"
        onModeChange={vi.fn()}
        status="running"
        contextAttached={false}
        onToggleContext={vi.fn()}
        draft=""
        onDraftChange={vi.fn()}
        turns={turns}
        tasks={[]}
        conversationTitle="秋季选题讨论"
        onSubmit={vi.fn()}
      />,
    );

    const runningCapsule = await screen.findByRole("button", { name: /生成中 · 回到底部/ });
    expect(runningCapsule).toBeTruthy();

    // Clicking capsule triggers scrollToBottom() and dismisses the floating capsule
    fireEvent.click(runningCapsule);
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: /回到底部/ })).toBeNull();
    });
  });

  it("supports hover turn actions (编辑并重发, 重新生成 + 换模型重试, 沉淀为笔记), interactive HonestReceipt bot/canvas/note chips, and docked quick-prompts", async () => {
    const onEditUserTurn = vi.fn();
    const onRegenerateTurn = vi.fn();
    const onSaveTurnAsNote = vi.fn();
    const onOpenArtifact = vi.fn();

    render(
      <SilanDock
        mode="page"
        onModeChange={vi.fn()}
        status="done"
        contextAttached={false}
        onToggleContext={vi.fn()}
        draft=""
        onDraftChange={vi.fn()}
        providerOptions={SAMPLE_PROVIDERS}
        onEditUserTurn={onEditUserTurn}
        onRegenerateTurn={onRegenerateTurn}
        onSaveTurnAsNote={onSaveTurnAsNote}
        onOpenArtifact={onOpenArtifact}
        turns={[
          {
            id: "u_edit_1",
            role: "user",
            content: "帮我起草初版提纲",
            attachmentNames: ["选题草稿.md"],
          },
          {
            id: "a_done_1",
            role: "assistant",
            content: "这是为你整理的三章企划提纲。",
            modelLabel: "Claude Sonnet 4.6",
            costLabel: "$0.0038",
            subAgents: [
              {
                id: "sub_1",
                agentName: "文献核验员",
                role: "verifier",
                roleLabel: "核验",
                objective: "核对第三章引文出处",
                status: "done",
                durationMs: 840,
                summary: "已核实全部 4 处原始文献。",
              },
            ],
            receipt: {
              id: "rcpt_1",
              status: "done",
              headline: "已更新 3 份内容",
              detail: "已保存至本机。",
              artifacts: [
                { id: "n_1", kind: "note", title: "冬季刊企划提纲", spaceId: "sp_1" },
                { id: "c_1", kind: "canvas", title: "选题结构白板", spaceId: "sp_1" },
                { id: "b_1", kind: "bot", title: "印前校对协作者" },
              ],
            },
          },
        ]}
        tasks={[]}
        onSubmit={vi.fn()}
      />,
    );

    // User attachment chip stacked above user bubble
    expect(screen.getByText("选题草稿.md")).toBeTruthy();

    // Edit user turn inline and resend
    fireEvent.click(screen.getByRole("button", { name: "编辑消息" }));
    const editBox = screen.getByLabelText("编辑消息内容") as HTMLTextAreaElement;
    expect(editBox.value).toBe("帮我起草初版提纲");
    fireEvent.change(editBox, { target: { value: "帮我起草五章深度提纲" } });
    fireEvent.click(screen.getByRole("button", { name: "保存并重发" }));
    expect(onEditUserTurn).toHaveBeenCalledWith("u_edit_1", "帮我起草五章深度提纲");

    // Save assistant turn as note
    fireEvent.click(screen.getByRole("button", { name: "沉淀为笔记" }));
    expect(onSaveTurnAsNote).toHaveBeenCalledWith("这是为你整理的三章企划提纲。", "a_done_1");

    // 1-click regenerate
    fireEvent.click(screen.getByRole("button", { name: "重新生成" }));
    expect(onRegenerateTurn).toHaveBeenCalledWith("a_done_1");

    // Switch model & retry dropdown
    fireEvent.click(screen.getByRole("button", { name: "换模型重试" }));
    const retryOption = await screen.findByText("DeepSeek · DeepSeek R1");
    fireEvent.click(retryOption);
    expect(onRegenerateTurn).toHaveBeenCalledWith("a_done_1", "deepseek", "deepseek-reasoner");

    // Collaborator row expands concise summary
    fireEvent.click(screen.getByText("文献核验员"));
    expect(screen.getByText("已核实全部 4 处原始文献。")).toBeTruthy();

    // All 3 HonestReceipt artifact chips (including bot!) are interactive
    fireEvent.click(screen.getByRole("button", { name: /冬季刊企划提纲/ }));
    expect(onOpenArtifact).toHaveBeenCalledWith("n_1", "note", "sp_1");
    fireEvent.click(screen.getByRole("button", { name: /选题结构白板/ }));
    expect(onOpenArtifact).toHaveBeenCalledWith("c_1", "canvas", "sp_1");
    fireEvent.click(screen.getByRole("button", { name: /印前校对协作者/ }));
    expect(onOpenArtifact).toHaveBeenCalledWith("b_1", "bot", undefined);

    cleanup();

    // Standalone HonestReceipt with bot chip is clickable
    const onSelectBot = vi.fn();
    render(
      <HonestReceipt
        status="done"
        headline="已创建协作者"
        detail="随时可委派任务"
        artifacts={[{ id: "bot_9", kind: "bot", title: "税务核对助手" }]}
        onSelectArtifact={onSelectBot}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /税务核对助手/ }));
    expect(onSelectBot).toHaveBeenCalledWith({
      id: "bot_9",
      kind: "bot",
      title: "税务核对助手",
    });

    cleanup();

    // Docked embedded mode renders calm quick-prompt pills when turns === 0
    const onDockedDraftChange = vi.fn();
    const onDockedAttach = vi.fn();
    const { container: dockedDom } = render(
      <SilanDock
        mode="docked"
        embedded
        onModeChange={vi.fn()}
        status="idle"
        contextAttached={false}
        onToggleContext={vi.fn()}
        draft=""
        onDraftChange={onDockedDraftChange}
        onAttachFiles={onDockedAttach}
        turns={[]}
        tasks={[]}
        onSubmit={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "梳理当前重点" }));
    expect(onDockedDraftChange).toHaveBeenCalledWith("梳理当前重点");

    // Full-pane drag-and-drop file overlay shows and drops files cleanly
    const dropRoot = dockedDom.querySelector("section[aria-label='思岚'] > div")!;
    fireEvent.dragEnter(dropRoot, { dataTransfer: { types: ["Files"], files: [] } });
    expect(screen.getByText("松开以添加文件至本次对话")).toBeTruthy();

    const droppedPdf = new File(["%PDF-1.7"], "proof.pdf", { type: "application/pdf" });
    fireEvent.drop(dropRoot, { dataTransfer: { types: ["Files"], files: [droppedPdf] } });
    expect(screen.queryByText("松开以添加文件至本次对话")).toBeNull();
    expect(onDockedAttach).toHaveBeenCalledWith([droppedPdf]);
  });

  it("renders 3-tier ProviderGlyph [自动 · 模型名] merged pill, 已就绪/未配置密钥 grouping, @ mention popover, >= 18-line long-paste collapse, ArrowUp recall & Stop+Steer", async () => {
    const onOpenProviderSettings = vi.fn();
    const onAttachFiles = vi.fn();
    const onSubmit = vi.fn();
    const onSteer = vi.fn();
    const onStop = vi.fn();

    function ControlledDockHarness({
      running = false,
      existingTurns = [],
    }: {
      readonly running?: boolean;
      readonly existingTurns?: readonly SilanDockTurn[];
    }) {
      const [draft, setDraft] = useState("");
      const [providerId, setProviderId] = useState("");
      const [modelId, setModelId] = useState("");
      const [effort, setEffort] = useState<"off" | "low" | "medium" | "high">("medium");

      return (
        <SilanDock
          mode="page"
          onModeChange={vi.fn()}
          status={running ? "running" : "idle"}
          contextAttached={false}
          onToggleContext={vi.fn()}
          draft={draft}
          onDraftChange={setDraft}
          turns={existingTurns}
          tasks={[]}
          modelLabel="Claude Sonnet 4.6"
          providerOptions={SAMPLE_PROVIDERS}
          selectedProviderId={providerId}
          onSelectProvider={setProviderId}
          selectedModelId={modelId}
          onSelectModel={setModelId}
          onOpenProviderSettings={onOpenProviderSettings}
          thinkingEffort={effort}
          onThinkingEffortChange={setEffort}
          mentionItems={SAMPLE_MENTIONS}
          onAttachFiles={onAttachFiles}
          onSubmit={onSubmit}
          onSteer={onSteer}
          onStop={onStop}
        />
      );
    }

    const { unmount } = render(
      <ControlledDockHarness
        existingTurns={[{ id: "u_prev", role: "user", content: "上一条历史提问内容" }]}
      />,
    );

    // 1. Merged cohesive [自动 · Claude Sonnet 4.6] pill with ProviderGlyph SVG
    const providerTrigger = screen.getByLabelText("选择模型供应商");
    expect(providerTrigger.textContent).toContain("自动 · Claude Sonnet 4.6");
    expect(providerTrigger.querySelector("svg")).not.toBeNull();
    expect(screen.queryByLabelText("选择模型")).toBeNull();

    // 2. Open Tier-1 menu: verify 已就绪 and 未配置密钥 groups + 去配置 → action
    fireEvent.click(providerTrigger);
    expect(await screen.findByText("已就绪")).toBeTruthy();
    expect(screen.getByText("未配置密钥")).toBeTruthy();
    const unconfItem = screen.getByText("OpenAI · 去配置 →");
    fireEvent.click(unconfItem);
    expect(onOpenProviderSettings).toHaveBeenCalledWith("openai");

    // Select ready provider -> cascades to Tier-1 + / + Tier-2 model pill
    fireEvent.click(providerTrigger);
    fireEvent.click(await screen.findByText("Anthropic"));
    expect(screen.getByLabelText("选择模型供应商").textContent).toContain("Anthropic");
    expect(screen.getByLabelText("选择模型").textContent).toContain("Claude Sonnet 4.6");

    // 3. ArrowUp on empty draft recalls last user turn
    const textarea = screen.getByPlaceholderText("和思岚聊聊，或把一件事交给我…") as HTMLTextAreaElement;
    fireEvent.keyDown(textarea, { key: "ArrowUp" });
    expect(textarea.value).toBe("上一条历史提问内容");

    // Clear and test @ Mention Popover keyboard navigation & selection
    fireEvent.change(textarea, { target: { value: "@冬季", selectionStart: 3 } });
    const listbox = await screen.findByRole("listbox", { name: "引用工作区内容" });
    expect(listbox.textContent).toContain("冬季刊打样排期");

    fireEvent.keyDown(textarea, { key: "Enter" });
    expect(screen.getByLabelText("移除引用 冬季刊打样排期")).toBeTruthy();
    expect(textarea.value).toBe("");

    fireEvent.change(textarea, { target: { value: "请提炼风险点" } });
    fireEvent.keyDown(textarea, { key: "Enter" });
    expect(onSubmit).toHaveBeenCalledWith("[引用笔记「冬季刊打样排期」 (id: note_1)]\n请提炼风险点");

    // 4. Smart Long-Text Paste Collapse (>= 18 lines converts to synthetic File attachment)
    const twentyLines = Array.from({ length: 20 }, (_, i) => `第 ${i + 1} 行长文本粘贴内容`).join("\n");
    const pasteEv = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(pasteEv, "clipboardData", {
      value: {
        files: [],
        getData: (mime: string) => (mime === "text/plain" ? twentyLines : ""),
      },
    });
    const notCancelled = textarea.dispatchEvent(pasteEv);
    expect(notCancelled).toBe(false);
    expect(onAttachFiles).toHaveBeenCalledTimes(1);
    const attachedFiles = onAttachFiles.mock.calls[0]![0] as readonly File[];
    expect(attachedFiles[0]?.name).toBe("粘贴文本-20行.txt");
    expect(await attachedFiles[0]?.text()).toBe(twentyLines);

    // Short paste (< 18 lines) is NOT intercepted
    onAttachFiles.mockClear();
    const shortPasteEv = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(shortPasteEv, "clipboardData", {
      value: {
        files: [],
        getData: () => "简短两行\n直接粘贴",
      },
    });
    expect(textarea.dispatchEvent(shortPasteEv)).toBe(true);
    expect(onAttachFiles).not.toHaveBeenCalled();

    unmount();

    // 5. Running mode displays BOTH Steer (发送插话) and Stop (停止本次执行) when draft is non-empty
    render(
      <ControlledDockHarness
        running
        existingTurns={[{ id: "u_run", role: "user", content: "执行分析" }]}
      />,
    );
    const runningInput = screen.getByPlaceholderText("运行中可随时插话更正…");
    expect(screen.getByLabelText("停止本次执行")).toBeTruthy();
    expect(screen.queryByLabelText("发送插话")).toBeNull();

    fireEvent.change(runningInput, { target: { value: "补充一条约束" } });
    const steerBtn = screen.getByLabelText("发送插话");
    expect(steerBtn).toBeTruthy();
    expect(screen.getByLabelText("停止本次执行")).toBeTruthy();
    fireEvent.click(steerBtn);
    expect(onSteer).toHaveBeenCalledWith("补充一条约束");
  });

  it("preserves globalConversations across usePersonalGlobalChat transitions, persists renamed titles, truncates on edit/regenerate, and extracts real artifact titles", async () => {
    // 1. Real artifact titles for Notes, Canvases & Bots in buildTurnExecutionReceipt and persistedTurnsToDockTurns
    const livePayload = normalizeTurnPayload(
      {
        conversationId: "conv_art_1",
        replyText: "已创建笔记、画布与协作者。",
        status: "done",
        modifiedNoteIds: ["note_real_1"],
        toolCalls: [
          {
            callId: "tc_1",
            toolName: "note_patch_blocks",
            status: "ok",
            arguments: { noteId: "note_real_1", title: "京都五日勘景手册" },
          },
          {
            callId: "tc_2",
            toolName: "canvas_create",
            status: "ok",
            outputPreview: JSON.stringify({
              ok: true,
              canvas: { id: "cv_real_2", title: "京都路线动线图", spaceId: "sp_kyoto" },
            }),
          },
          {
            callId: "tc_3",
            toolName: "bot_create",
            status: "ok",
            outputPreview: JSON.stringify({
              ok: true,
              botId: "bot_real_3",
              name: "日文资料校译员",
            }),
          },
        ],
      },
      "conv_art_1",
    );
    const liveReceipt = buildTurnExecutionReceipt(livePayload, "sp_kyoto");
    expect(liveReceipt?.artifacts).toEqual([
      { id: "note_real_1", kind: "note", title: "京都五日勘景手册", spaceId: "sp_kyoto" },
      { id: "cv_real_2", kind: "canvas", title: "京都路线动线图", spaceId: "sp_kyoto" },
      { id: "bot_real_3", kind: "bot", title: "日文资料校译员" },
    ]);

    const persisted = persistedTurnsToDockTurns([
      {
        id: "t_persisted_art",
        conversationId: "conv_art_1",
        turnWeight: "heavyweight",
        userPrompt: "创建勘景资料",
        assistantReply: "已全部创建。",
        provider: "anthropic",
        modelId: "claude-sonnet-4-6",
        speaker: null,
        mode: "model",
        citations: [],
        createdAtMs: 1_000,
        touchedNotes: [{ noteId: "note_real_1", revision: 2, source: "tool" } as never],
        toolCalls: [
          {
            callId: "tc_p1",
            toolName: "note_update",
            status: "ok",
            arguments: { noteId: "note_real_1" },
            outputPreview: JSON.stringify({ noteId: "note_real_1", title: "京都五日勘景手册" }),
          },
          {
            callId: "tc_p2",
            toolName: "bot_create",
            status: "ok",
            arguments: { name: "日文资料校译员" },
            outputPreview: JSON.stringify({ botId: "bot_real_3" }),
          },
        ],
      } as never,
    ]);
    expect(persisted[1]?.receipt?.artifacts).toEqual([
      { id: "note_real_1", kind: "note", title: "京都五日勘景手册" },
      { id: "bot_real_3", kind: "bot", title: "日文资料校译员" },
    ]);

    // 2. Global conversations persistence across usePersonalGlobalChat transitions + rename + editAndResend + regenerate
    const turnBodies: Array<Record<string, unknown>> = [];
    const truncatedCalls: string[] = [];
    let turnCounter = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();

      if (
        url.startsWith("/api/spaces/personal/conversations/conv_global_1/turns") &&
        method === "DELETE"
      ) {
        truncatedCalls.push(url);
        return jsonResponse({
          truncated: true,
          spaceId: "personal",
          conversationId: "conv_global_1",
          deletedTurns: 1,
          remainingTurns: 1,
        });
      }

      if (url === "/api/spaces/personal/conversations" && method === "GET") {
        return jsonResponse({
          spaceId: "personal",
          conversations: [
            {
              conversationId: "conv_global_1",
              turnCount: 2,
              firstTurnAtMs: 1_000,
              lastTurnAtMs: 3_000,
              lastSpeaker: null,
              lastMode: "model",
              preview: "原始对话标题",
            },
            {
              conversationId: "conv_global_2",
              turnCount: 1,
              firstTurnAtMs: 500,
              lastTurnAtMs: 900,
              lastSpeaker: null,
              lastMode: "model",
              preview: "春季预算清单",
            },
          ],
        });
      }
      if (url.startsWith("/api/spaces/personal/turns?conversationId=conv_global_1")) {
        return jsonResponse({
          spaceId: "personal",
          conversationId: "conv_global_1",
          turns: [
            {
              id: "t_g1",
              conversationId: "conv_global_1",
              turnWeight: "lightweight",
              userPrompt: "第一问",
              assistantReply: "第一答",
              provider: "anthropic",
              modelId: "claude-sonnet-4-6",
              speaker: null,
              mode: "model",
              citations: [],
              createdAtMs: 1_000,
            },
            {
              id: "t_g2",
              conversationId: "conv_global_1",
              turnWeight: "lightweight",
              userPrompt: "第二问待修改",
              assistantReply: "第二答旧版本",
              provider: "anthropic",
              modelId: "claude-sonnet-4-6",
              speaker: null,
              mode: "model",
              citations: [],
              createdAtMs: 2_000,
            },
          ],
        });
      }
      if (url === "/api/spaces/sp_studio/conversations" && method === "GET") {
        return jsonResponse({ spaceId: "sp_studio", conversations: [] });
      }
      if (url === "/api/runtime/turn" && method === "POST") {
        turnCounter += 1;
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        turnBodies.push(body);
        return jsonResponse({
          turnId: `turn_new_${turnCounter}`,
          conversationId: "conv_global_1",
          replyText: `全新回复 #${turnCounter}`,
          status: "done",
        });
      }
      return jsonResponse({});
    });

    const { result, rerender, unmount } = renderHook(
      ({
        activeSpaceId,
        usePersonalGlobalChat,
      }: {
        readonly activeSpaceId: string | null;
        readonly usePersonalGlobalChat: boolean;
      }) =>
        useSilanDock({
          activeSpaceId,
          usePersonalGlobalChat,
          contextLabel: null,
          onArtifactsChanged: vi.fn(async () => {}),
          onToast: vi.fn(),
        }),
      {
        initialProps: {
          activeSpaceId: "sp_studio" as string | null,
          usePersonalGlobalChat: true,
        },
      },
    );

    await waitFor(() => {
      expect(result.current.loadingHistory).toBe(false);
      expect(result.current.turns).toHaveLength(4);
    });
    expect(result.current.conversations.map((c) => c.conversationId)).toEqual([
      "conv_global_1",
      "conv_global_2",
    ]);

    // Rename conversation -> persists to localStorage under "silan.conv.titles.v1"
    await act(async () => {
      await result.current.renameConversation("conv_global_1", "京都企划终稿讨论");
    });
    expect(result.current.conversations[0]?.preview).toBe("京都企划终稿讨论");
    expect(JSON.parse(localStorage.getItem("silan.conv.titles.v1") ?? "{}")).toEqual({
      conv_global_1: "京都企划终稿讨论",
    });

    // Edit second user turn (`t_g2:user`) -> truncates from `t_g2:user` onward and submits edited prompt
    await act(async () => {
      await result.current.editAndResendTurn("t_g2:user", "第二问全新修订");
    });
    expect(result.current.turns.map((t) => t.content)).toEqual([
      "第一问",
      "第一答",
      "第二问全新修订",
      "全新回复 #1",
    ]);

    // Regenerate latest assistant turn with provider/model override -> preserves user turn and replaces assistant reply
    await act(async () => {
      await result.current.regenerateTurn("turn_new_1", "deepseek", "deepseek-reasoner");
    });
    expect(result.current.turns.map((t) => t.content)).toEqual([
      "第一问",
      "第一答",
      "第二问全新修订",
      "全新回复 #2",
    ]);
    expect(turnBodies[1]).toMatchObject({
      provider: "deepseek",
      modelId: "deepseek-reasoner",
      prompt: "第二问全新修订",
    });
    expect(truncatedCalls).toEqual([
      "/api/spaces/personal/conversations/conv_global_1/turns?fromTurnId=t_g2",
      "/api/spaces/personal/conversations/conv_global_1/turns?fromTurnId=turn_new_1",
    ]);

    // Transition into Space/Note (`usePersonalGlobalChat: false`) where sp_studio has 0 conversations:
    // Left Sidebar `conversations` MUST stay populated with globalConversations (plus renamed title)!
    rerender({ activeSpaceId: "sp_studio", usePersonalGlobalChat: false });
    await waitFor(() => expect(result.current.loadingHistory).toBe(false));
    expect(result.current.conversations.map((c) => c.preview)).toEqual([
      "京都企划终稿讨论",
      "春季预算清单",
    ]);

    unmount();

    // Fresh reload / remount overlays persisted renamed title from localStorage automatically
    const { result: reloaded } = renderHook(() =>
      useSilanDock({
        activeSpaceId: "sp_studio",
        usePersonalGlobalChat: false,
        contextLabel: null,
        onArtifactsChanged: vi.fn(async () => {}),
        onToast: vi.fn(),
      }),
    );
    await waitFor(() => {
      expect(reloaded.current.conversations).toHaveLength(2);
    });
    expect(reloaded.current.conversations[0]?.preview).toBe("京都企划终稿讨论");
  });

  it("renders @ mention context as clean clickable chips above user bubbles (zero raw brackets), syncs defaultThinkingEffort, and exposes 1-click 配置模型服务 on 0-key fallback turns", () => {
    const onOpenArtifact = vi.fn();
    const onOpenProviderSettings = vi.fn();
    const onEditUserTurn = vi.fn();

    render(
      <SilanDock
        mode="page"
        onModeChange={vi.fn()}
        status="done"
        contextAttached={false}
        onToggleContext={vi.fn()}
        draft=""
        onDraftChange={vi.fn()}
        onOpenArtifact={onOpenArtifact}
        onOpenProviderSettings={onOpenProviderSettings}
        onEditUserTurn={onEditUserTurn}
        turns={[
          {
            id: "t_m1:user",
            role: "user",
            content: "[引用笔记「冬季刊打样排期」 (id: note_1)]\n请检查排期冲突",
          },
          {
            id: "t_m1",
            role: "assistant",
            content: "当前尚未配置可用的云端模型密钥，已为你整理好本地工作区上下文。",
            isLocalFallback: true,
          },
        ]}
        tasks={[]}
        onSubmit={vi.fn()}
      />,
    );

    // Raw bracket framing is stripped from both header title AND bubble text, and rendered as a clickable @ chip
    expect(screen.queryByText(/\[引用笔记/)).toBeNull();
    expect(screen.getAllByText("请检查排期冲突")).toHaveLength(2);

    const mentionChip = screen.getByRole("button", { name: "冬季刊打样排期" });
    fireEvent.click(mentionChip);
    expect(onOpenArtifact).toHaveBeenCalledWith("note_1", "note");

    // Editing user turn edits clean prose while preserving the @ mention context on commit
    fireEvent.click(screen.getByRole("button", { name: "编辑消息" }));
    const editBox = screen.getByLabelText("编辑消息内容") as HTMLTextAreaElement;
    expect(editBox.value).toBe("请检查排期冲突");
    fireEvent.change(editBox, { target: { value: "请重点检查印厂截稿日" } });
    fireEvent.click(screen.getByRole("button", { name: "保存并重发" }));
    expect(onEditUserTurn).toHaveBeenCalledWith(
      "t_m1:user",
      "[引用笔记「冬季刊打样排期」 (id: note_1)]\n请重点检查印厂截稿日",
    );

    // 0-key fallback turn exposes 1-click 配置模型服务 button even after hydration
    fireEvent.click(screen.getByRole("button", { name: "配置模型服务" }));
    expect(onOpenProviderSettings).toHaveBeenCalledTimes(1);
  });
});
