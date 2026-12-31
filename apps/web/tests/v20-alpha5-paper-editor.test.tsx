// @vitest-environment happy-dom
import { useState } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { NoteDocument, Space } from "@silan/contracts";
import { TooltipProvider } from "@silan/ui/components";
import { PaperBlockEditor, type PaperBlockItem } from "@silan/ui/patterns";
import {
  REMOTE_COVER_FALLBACK_OPTIONS,
  computeActiveOutlineHeadingId,
  getCuratedCoverArtworkDataUri,
  resolveDocumentCover,
} from "../src/lib/covers.ts";
import { PaperStudioView } from "../src/views/PaperStudioView.tsx";
import {
  RightRailHostProvider,
  RightRailShellChromeProvider,
} from "../src/views/RightRailPortal.tsx";

const TEST_SPACE: Space = {
  id: "sp_craft_studio",
  name: "编辑手记空间",
  compartmentId: "cmp_sp_craft_studio",
  description: "深度写作与研究手稿",
  spaceKind: "personal",
  isCodeSpace: false,
  tags: [],
  status: "active",
  lifecycleState: "active",
  archivedAtMs: null,
  mountedFolders: [],
  createdAtMs: 1_700_000_000_000,
  updatedAtMs: 1_700_000_000_000,
};

function makeStudioNote(blocks: readonly PaperBlockItem[], title = "丝绒钴蓝手稿"): NoteDocument {
  return {
    id: "note_alpha5_studio",
    spaceId: TEST_SPACE.id,
    compartmentId: TEST_SPACE.compartmentId,
    title,
    revision: 5,
    blocks: blocks.map((b, idx) => ({
      id: b.id,
      noteId: "note_alpha5_studio",
      sectionId: null,
      position: idx,
      kind: b.kind,
      headingLevel: b.headingLevel,
      content: b.content,
      contentHash: `hash_${b.id}`,
      author: b.author,
      attribution: {
        author: b.author,
        actorId: "human:owner",
        createdAtMs: 1_700_000_000_000,
        updatedAtMs: 1_700_000_000_000,
        revision: 5,
      },
    })),
    sections: [],
    tags: [],
    createdAtMs: 1_700_000_000_000,
    updatedAtMs: 1_700_000_000_000,
  };
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function setProseMirrorText(pmDom: HTMLElement, text: string) {
  const rec = pmDom as unknown as Record<string, unknown>;
  for (const key of Object.keys(rec)) {
    const val = rec[key] as { view?: { state: { doc: { content: { size: number } }; tr: { insertText: (s: string, from: number, to: number) => unknown } }; dispatch: (tr: unknown) => void } } | undefined;
    if (val && typeof val === "object" && val.view && typeof val.view.dispatch === "function") {
      const { state } = val.view;
      val.view.dispatch(state.tr.insertText(text, 1, Math.max(1, state.doc.content.size - 1)));
      return;
    }
  }
  const p = pmDom.querySelector("p") ?? pmDom;
  p.textContent = text;
  fireEvent.input(pmDom);
}

function ControlledPaperEditor({
  initialBlocks,
  initialTitle = "深度创作笔记",
  onSnapshot,
}: {
  readonly initialBlocks: PaperBlockItem[];
  readonly initialTitle?: string;
  readonly onSnapshot?: (blocks: PaperBlockItem[]) => void;
}) {
  const [title, setTitle] = useState(initialTitle);
  const [blocks, setBlocks] = useState<PaperBlockItem[]>(initialBlocks);

  const commit = (next: PaperBlockItem[]) => {
    setBlocks(next);
    onSnapshot?.(next);
  };

  return (
    <PaperBlockEditor
      title={title}
      onTitleChange={setTitle}
      blocks={blocks}
      onChangeBlock={(id, content) => {
        commit(blocks.map((b) => (b.id === id ? { ...b, content } : b)));
      }}
      onAddBlock={vi.fn()}
      onDeleteBlock={(id) => {
        commit(blocks.filter((b) => b.id !== id));
      }}
      onBlocksChange={(next) => commit([...next])}
      onAskSilanAboutBlock={vi.fn()}
    />
  );
}

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.restoreAllMocks();
});

describe("Silan v2.0.0-alpha.5 Track 3 — PaperBlockEditor Micro-Interactions & Pinyin Slash Menu", () => {
  it("transforms live Markdown input rules (# / [] / > / 1. / ``` / ---) and supports 1-step Backspace undo back to literal prefix", async () => {
    let latest: PaperBlockItem[] = [
      { id: "b_live", kind: "paragraph", headingLevel: null, content: "", author: "user" },
    ];

    const { container } = render(
      <ControlledPaperEditor
        initialBlocks={latest}
        onSnapshot={(next) => {
          latest = next;
        }}
      />,
    );

    // Editorial 30px title token + mb-5 breathing room
    const titleInput = screen.getByLabelText("文档标题");
    expect(titleInput.className).toContain("text-paper-title");
    expect(titleInput.className).toContain("mb-5");

    // 1. Type `# ` -> converts to H1 stripping `# `
    const getPm = (id = "b_live") =>
      container.querySelector<HTMLElement>(`[data-block-id="${id}"] .ProseMirror`)!;

    setProseMirrorText(getPm(), "# ");
    await waitFor(() => {
      expect(latest[0]?.kind).toBe("heading");
      expect(latest[0]?.headingLevel).toBe(1);
      expect(latest[0]?.content).toBe("");
    });

    // Immediate Backspace at offset 0 restores paragraph with literal `# `!
    fireEvent.keyDown(getPm(), { key: "Backspace" });
    await waitFor(() => {
      expect(latest[0]?.kind).toBe("paragraph");
      expect(latest[0]?.content).toBe("# ");
    });

    // Subsequent typing & clearing back to empty paragraph
    setProseMirrorText(getPm(), "");
    await waitFor(() => expect(latest[0]?.content).toBe(""));

    // 2. Type `[] ` -> converts to Todo list block (`- [ ] `) with 16x16 rounded-xs checkbox
    setProseMirrorText(getPm(), "[] 核对封面打样色差");
    await waitFor(() => {
      expect(latest[0]?.kind).toBe("list");
      expect(latest[0]?.content).toBe("- [ ] 核对封面打样色差");
    });
    const checkboxBox = screen
      .getByRole("checkbox", { name: "标为已完成" })
      .querySelector("span")!;
    expect(checkboxBox.className).toContain("w-[16px]");
    expect(checkboxBox.className).toContain("h-[16px]");
    expect(checkboxBox.className).toContain("rounded-xs");

    // Immediate Backspace at offset 0 undoes Todo back to paragraph with literal `[] `!
    fireEvent.keyDown(getPm(), { key: "Backspace" });
    await waitFor(() => {
      expect(latest[0]?.kind).toBe("paragraph");
      expect(latest[0]?.content).toBe("[] 核对封面打样色差");
    });

    // 3. `1. ` -> Numbered list (`1. `) + immediate Backspace undo, and ```` ```ts  ```` -> Code block + immediate Backspace undo
    setProseMirrorText(getPm(), "");
    await waitFor(() => expect(latest[0]?.content).toBe(""));
    setProseMirrorText(getPm(), "1. 第一步架构收敛");
    await waitFor(() => {
      expect(latest[0]?.kind).toBe("list");
      expect(latest[0]?.content).toBe("1. 第一步架构收敛");
    });
    fireEvent.keyDown(getPm(), { key: "Backspace" });
    await waitFor(() => {
      expect(latest[0]?.kind).toBe("paragraph");
      expect(latest[0]?.content).toBe("1. 第一步架构收敛");
    });

    setProseMirrorText(getPm(), "");
    await waitFor(() => expect(latest[0]?.content).toBe(""));
    setProseMirrorText(getPm(), "```ts const x = 1;");
    await waitFor(() => {
      expect(latest[0]?.kind).toBe("code");
      expect(latest[0]?.content).toBe("const x = 1;");
    });
    const codeTa = screen.getByLabelText("代码块内容") as HTMLTextAreaElement;
    codeTa.setSelectionRange(0, 0);
    fireEvent.keyDown(codeTa, { key: "Backspace" });
    await waitFor(() => {
      expect(latest[0]?.kind).toBe("paragraph");
      expect(latest[0]?.content).toBe("```ts const x = 1;");
    });

    // 4. Full-width Chinese `》 ` (and `> `) -> converts to Quote block
    setProseMirrorText(getPm(), "");
    await waitFor(() => expect(latest[0]?.content).toBe(""));
    setProseMirrorText(getPm(), "》 纸上留白即是呼吸");
    await waitFor(() => {
      expect(latest[0]?.kind).toBe("quote");
      expect(latest[0]?.content).toBe("纸上留白即是呼吸");
    });
    // Subsequent typing clears 1-step input-rule undo so later Backspace at offset 0 resets cleanly to paragraph
    setProseMirrorText(getPm(), "纸上留白即是呼吸。");
    await waitFor(() => expect(latest[0]?.content).toBe("纸上留白即是呼吸。"));
    fireEvent.keyDown(getPm(), { key: "Backspace" });
    await waitFor(() => {
      expect(latest[0]?.kind).toBe("paragraph");
      expect(latest[0]?.content).toBe("纸上留白即是呼吸。");
    });

    // 5. `---` -> converts current block to divider and inserts/focuses trailing paragraph + 1-step Backspace undo
    setProseMirrorText(getPm(), "");
    await waitFor(() => expect(latest[0]?.content).toBe(""));
    setProseMirrorText(getPm(), "---");
    await waitFor(() => {
      expect(latest).toHaveLength(2);
      expect(latest[0]?.kind).toBe("divider");
      expect(latest[1]?.kind).toBe("paragraph");
    });
    const trailingId = latest[1]!.id;
    fireEvent.keyDown(getPm(trailingId), { key: "Backspace" });
    await waitFor(() => {
      expect(latest).toHaveLength(1);
      expect(latest[0]?.kind).toBe("paragraph");
      expect(latest[0]?.content).toBe("---");
    });
  });

  it("distinguishes < 5px grip click menu vs >= 5px physical drag reorder, supports Alt+Shift+ArrowUp/Down, and hides gutter while typing", async () => {
    let latest: PaperBlockItem[] = [
      { id: "b1", kind: "paragraph", headingLevel: null, content: "第一段文字", author: "user" },
      { id: "b2", kind: "paragraph", headingLevel: null, content: "第二段文字", author: "user" },
      { id: "b3", kind: "paragraph", headingLevel: null, content: "第三段文字", author: "user" },
    ];

    const { container } = render(
      <ControlledPaperEditor
        initialBlocks={latest}
        onSnapshot={(next) => {
          latest = next;
        }}
      />,
    );

    const blockEls = ["b1", "b2", "b3"].map(
      (id) => container.querySelector<HTMLElement>(`[data-block-id="${id}"]`)!,
    );
    blockEls.forEach((el, idx) => {
      vi.spyOn(el, "getBoundingClientRect").mockReturnValue({
        x: 0,
        y: idx * 40,
        top: idx * 40,
        bottom: idx * 40 + 36,
        left: 0,
        right: 520,
        width: 520,
        height: 36,
        toJSON: () => ({}),
      });
    });

    // Grip uses crisp SVG Icon (zero raw "⋮⋮" text!)
    const grips = screen.getAllByRole("button", { name: "块操作菜单" });
    expect(grips[0]?.textContent).toBe("");
    expect(grips[0]?.querySelector("svg")).not.toBeNull();

    // Typing hides gutter handles; pointerMove immediately reveals them again
    const editorRoot = container.querySelector<HTMLElement>("[data-typing-quiet]")!;
    const b1Pm = container.querySelector<HTMLElement>('[data-block-id="b1"] .ProseMirror')!;
    fireEvent.keyDown(b1Pm, { key: "x" });
    expect(editorRoot.getAttribute("data-typing-quiet")).toBe("true");
    fireEvent.pointerMove(editorRoot, { clientX: 24, clientY: 24 });
    expect(editorRoot.getAttribute("data-typing-quiet")).toBe("false");

    // 1. Movement < 5px (3px) -> clean click opens block action menu without reordering
    fireEvent.pointerDown(grips[0]!, { button: 0, pointerId: 1, clientX: 20, clientY: 12 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 22, clientY: 14 });
    expect(screen.queryByTestId("paper-drop-indicator")).toBeNull();
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 22, clientY: 14 });

    expect(screen.getByTestId("paper-block-menu")).toBeTruthy();
    expect(latest.map((b) => b.id)).toEqual(["b1", "b2", "b3"]);

    // Close menu via Escape
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("paper-block-menu")).toBeNull());

    // 2. Movement >= 5px (drag b1 down below b3 at clientY = 132) -> renders 2px accent drop indicator + ghost and reorders!
    fireEvent.pointerDown(grips[0]!, { button: 0, pointerId: 2, clientX: 20, clientY: 12 });
    fireEvent.pointerMove(window, { pointerId: 2, clientX: 24, clientY: 132 });

    const indicator = screen.getByTestId("paper-drop-indicator");
    expect(indicator.getAttribute("data-drop-index")).toBe("3");
    expect(indicator.className).toContain("bg-accent");
    expect(screen.getByTestId("paper-drag-ghost").textContent).toContain("第一段文字");

    fireEvent.pointerUp(window, { pointerId: 2, clientX: 24, clientY: 132 });
    await waitFor(() => {
      expect(latest.map((b) => b.id)).toEqual(["b2", "b3", "b1"]);
    });
    expect(screen.queryByTestId("paper-block-menu")).toBeNull();

    // 3. Alt+Shift+ArrowUp moves b1 back up one slot (`b2, b1, b3`)!
    const movedB1Pm = container.querySelector<HTMLElement>('[data-block-id="b1"] .ProseMirror')!;
    fireEvent.keyDown(movedB1Pm, { key: "ArrowUp", altKey: true, shiftKey: true });
    await waitFor(() => {
      expect(latest.map((b) => b.id)).toEqual(["b2", "b1", "b3"]);
    });

    // Alt+Shift+ArrowDown moves b2 down one slot (`b1, b2, b3`)!
    const b2Pm = container.querySelector<HTMLElement>('[data-block-id="b2"] .ProseMirror')!;
    fireEvent.keyDown(b2Pm, { key: "ArrowDown", altKey: true, shiftKey: true });
    await waitFor(() => {
      expect(latest.map((b) => b.id)).toEqual(["b1", "b2", "b3"]);
    });
  });

  it("supports 2-stage Ctrl+A multi-block selection, Shift+Click range, Ctrl+C Markdown copy, Backspace delete, and 1-keystroke Ctrl+Z restore", async () => {
    const writeTextSpy = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: writeTextSpy },
    });

    let latest: PaperBlockItem[] = [
      { id: "m1", kind: "heading", headingLevel: 1, content: "第一章", author: "user" },
      { id: "m2", kind: "paragraph", headingLevel: null, content: "核心论点段落", author: "user" },
      { id: "m3", kind: "list", headingLevel: null, content: "- [x] 已完成调研", author: "user" },
    ];

    const { container } = render(
      <ControlledPaperEditor
        initialBlocks={latest}
        onSnapshot={(next) => {
          latest = next;
        }}
      />,
    );

    const m2Pm = container.querySelector<HTMLElement>('[data-block-id="m2"] .ProseMirror')!;
    fireEvent.focus(m2Pm);

    // Stage 1 Ctrl+A: selects text inside m2 ONLY (does not enter multi-block selection yet)
    fireEvent.keyDown(m2Pm, { key: "a", ctrlKey: true });
    expect(container.querySelectorAll('[data-block-selected="true"]').length).toBe(0);

    // Stage 2 Ctrl+A: m2's full text is already selected -> escalates to all blocks selected!
    fireEvent.keyDown(m2Pm, { key: "a", ctrlKey: true });
    await waitFor(() => {
      expect(container.querySelectorAll('[data-block-selected="true"]').length).toBe(3);
    });
    const m1Row = container.querySelector<HTMLElement>('[data-block-id="m1"]')!;
    expect(m1Row.className).toContain("bg-accent-soft/75");

    // Ctrl+C serializes selected blocks cleanly as Markdown
    const editorRoot = container.querySelector<HTMLElement>("[data-typing-quiet]")!;
    fireEvent.keyDown(editorRoot, { key: "c", ctrlKey: true });
    expect(writeTextSpy).toHaveBeenCalledWith("# 第一章\n\n核心论点段落\n\n- [x] 已完成调研");

    // Backspace deletes all selected blocks, leaving 1 clean empty paragraph
    fireEvent.keyDown(editorRoot, { key: "Backspace" });
    await waitFor(() => {
      expect(latest).toHaveLength(1);
      expect(latest[0]?.kind).toBe("paragraph");
      expect(latest[0]?.content).toBe("");
    });

    // 1-keystroke Ctrl+Z restores all 3 deleted blocks intact!
    fireEvent.keyDown(editorRoot, { key: "z", ctrlKey: true });
    await waitFor(() => {
      expect(latest.map((b) => b.id)).toEqual(["m1", "m2", "m3"]);
    });

    // Shift+Click on grip handles selects contiguous range (m1..m2)
    const grips = screen.getAllByRole("button", { name: "块操作菜单" });
    fireEvent.click(grips[0]!);
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.click(grips[1]!, { shiftKey: true });
    await waitFor(() => {
      expect(container.querySelectorAll('[data-block-selected="true"]').length).toBe(2);
    });
    fireEvent.keyDown(editorRoot, { key: "Escape" });
    expect(container.querySelectorAll('[data-block-selected="true"]').length).toBe(0);
  });

  it("renders grouped 30px single-row Slash Menu and transforms blocks via Chinese Pinyin initials (/db -> todo, /bg -> table)", async () => {
    let latest: PaperBlockItem[] = [
      { id: "s1", kind: "paragraph", headingLevel: null, content: "", author: "user" },
      { id: "s2", kind: "paragraph", headingLevel: null, content: "", author: "user" },
    ];

    const { container } = render(
      <ControlledPaperEditor
        initialBlocks={latest}
        onSnapshot={(next) => {
          latest = next;
        }}
      />,
    );

    // Open full Slash Menu -> grouped under 基础排版 / 列表与任务 / 富内容与结构 with 30px rows & monospace hints
    fireEvent.click(screen.getAllByRole("button", { name: "在下方插入块" })[0]!);
    const menu = await screen.findByTestId("paper-slash-menu");
    expect(within(menu).getByText("基础排版")).toBeTruthy();
    expect(within(menu).getByText("列表与任务")).toBeTruthy();
    expect(within(menu).getByText("富内容与结构")).toBeTruthy();
    expect(within(menu).getByText("[]")).toBeTruthy();
    expect(within(menu).getByText("---")).toBeTruthy();
    const firstOption = within(menu).getAllByRole("option")[0]!;
    expect(firstOption.className).toContain("h-[30px]");

    // Type `/db` + Enter -> transforms s1 directly into Todo!
    const s1Pm = container.querySelector<HTMLElement>('[data-block-id="s1"] .ProseMirror')!;
    setProseMirrorText(s1Pm, "/db");
    await waitFor(() => {
      expect(within(screen.getByTestId("paper-slash-menu")).getByText("待办事项")).toBeTruthy();
    });
    fireEvent.keyDown(s1Pm, { key: "Enter" });
    await waitFor(() => {
      expect(latest[0]?.kind).toBe("list");
      expect(latest[0]?.content).toBe("- [ ] ");
    });

    // Type `/bg` + Enter in s2 -> transforms s2 directly into Table!
    const s2Pm = container.querySelector<HTMLElement>('[data-block-id="s2"] .ProseMirror')!;
    setProseMirrorText(s2Pm, "/bg");
    await waitFor(() => {
      expect(within(screen.getByTestId("paper-slash-menu")).getByText("表格")).toBeTruthy();
    });
    fireEvent.keyDown(s2Pm, { key: "Enter" });
    await waitFor(() => {
      expect(latest[1]?.kind).toBe("table");
      expect(latest[1]?.content).toContain("| 列 1 | 列 2 |");
    });
  });
});

describe("Silan v2.0.0-alpha.5 Track 3 — PaperStudioView Single-Sheet Studio, Offline SVG Masterpiece Covers & Scroll-Spy Inspector", () => {
  it("delivers <= 1.5KB offline SVG artwork for all 9 curated covers, 40px scroll-hairline top bar, shell chrome integration, Scroll-Spy outline & 3-column compact page inspector", async () => {
    // 1. Verify all 9 curated covers resolve <= 1.5KB procedural SVG data-URIs completely offline
    expect(REMOTE_COVER_FALLBACK_OPTIONS).toHaveLength(9);
    for (const opt of REMOTE_COVER_FALLBACK_OPTIONS) {
      const uri = getCuratedCoverArtworkDataUri(opt.id);
      expect(uri, `expected SVG data-URI for ${opt.id}`).toMatch(/^data:image\/svg\+xml;utf8,/);
      expect(new TextEncoder().encode(uri!).byteLength).toBeLessThanOrEqual(1536);
      expect(resolveDocumentCover(opt.id).artworkDataUri).toBe(uri);
    }

    // Pure Scroll-Spy unit check
    expect(
      computeActiveOutlineHeadingId(["h_intro", "h_method", "h_conclusion"], (id) =>
        id === "h_intro" ? -180 : id === "h_method" ? 42 : 340,
      ),
    ).toBe("h_method");

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/margin-notes")) return jsonResponse({ marginNotes: [] });
      return jsonResponse({ covers: [] });
    });

    const toggleRightRail = vi.fn();
    const returnToFullChat = vi.fn();
    const onChangeCover = vi.fn();

    const outlineBlocks: PaperBlockItem[] = [
      { id: "h_1", kind: "heading", headingLevel: 1, content: "一、光影与纸张触感", author: "user" },
      { id: "p_1", kind: "paragraph", headingLevel: null, content: "开篇正文段落。", author: "user" },
      { id: "h_2", kind: "heading", headingLevel: 2, content: "二、章节目录滚动追踪", author: "user" },
      { id: "p_2", kind: "paragraph", headingLevel: null, content: "中段详细阐述。", author: "user" },
    ];
    const note = makeStudioNote(outlineBlocks);

    const origWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1280 });
    const portalHost = document.createElement("div");
    document.body.appendChild(portalHost);

    try {
      const { container, rerender } = render(
        <TooltipProvider>
          <RightRailHostProvider value={portalHost}>
            <RightRailShellChromeProvider
              value={{
                rightRailEffectiveOpen: true,
                toggleRightRail,
                openRightRail: vi.fn(),
                reserveCenterWindowControlsInset: true,
                splitFromChatActive: true,
                returnToFullChat,
              }}
            >
              <PaperStudioView
                note={note}
                spaceName={TEST_SPACE.name}
                title={note.title}
                blocks={outlineBlocks}
                saveState="saved"
                conflict={null}
                coverId="storm-cobalt"
                onChangeCover={onChangeCover}
                onTitleChange={vi.fn()}
                onChangeBlock={vi.fn()}
                onAddBlock={vi.fn()}
                onDeleteBlock={vi.fn()}
                onResolveConflict={vi.fn()}
                onAskSilanAboutBlock={vi.fn()}
                onBack={vi.fn()}
                onDeleteNote={vi.fn()}
                onToast={vi.fn()}
              />
            </RightRailShellChromeProvider>
          </RightRailHostProvider>
        </TooltipProvider>,
      );

      // 2. 40px integrated topbar reserves Windows controls inset (`pr-[140px]`), offers `返回全屏对话`, and shows hairline only after scrolling > 8px
      const topbar = screen.getByTestId("paper-studio-topbar");
      expect(topbar.className).toContain("h-10");
      expect(topbar.className).toContain("pr-[140px]");
      expect(topbar.className).not.toContain("border-b");

      fireEvent.click(screen.getByRole("button", { name: "返回全屏对话" }));
      expect(returnToFullChat).toHaveBeenCalledTimes(1);

      fireEvent.click(within(topbar).getByRole("button", { name: "页面大纲与设置" }));
      expect(toggleRightRail).toHaveBeenCalledTimes(1);

      // Cover banner uses compact 160px height, renders offline SVG artwork, and uses bg-cover-scrim hover controls
      const banner = screen.getByTestId("paper-cover-banner");
      expect(banner.className).toContain("sm:h-[160px]");
      expect(screen.getByTestId("paper-cover-artwork").getAttribute("style")).toContain(
        "data:image/svg+xml",
      );
      const changeCoverBtn = screen.getByRole("button", { name: "更换封面" });
      expect(changeCoverBtn.className).toContain("bg-cover-scrim");

      // Single-sheet prose column uses @container adaptive padding and max-w-[708px] without floating shadow card
      const sheet = screen.getByTestId("paper-studio-sheet");
      expect(sheet.className).not.toContain("shadow-");
      expect(container.querySelector(".max-w-\\[708px\\]")).not.toBeNull();

      // 3. Simulate scrolling past 8px and scrolling heading h_2 into active viewport -> topbar gains border-b and Scroll-Spy highlights h_2!
      const scrollArea = sheet.parentElement!;
      Object.defineProperty(scrollArea, "scrollTop", { configurable: true, writable: true, value: 220 });
      vi.spyOn(scrollArea, "getBoundingClientRect").mockReturnValue({
        x: 0, y: 40, top: 40, bottom: 640, left: 0, right: 680, width: 680, height: 600, toJSON: () => ({}),
      });
      const h1Dom = container.querySelector<HTMLElement>('[data-block-id="h_1"]')!;
      const h2Dom = container.querySelector<HTMLElement>('[data-block-id="h_2"]')!;
      vi.spyOn(h1Dom, "getBoundingClientRect").mockReturnValue({
        x: 0, y: -120, top: -120, bottom: -84, left: 0, right: 600, width: 600, height: 36, toJSON: () => ({}),
      });
      vi.spyOn(h2Dom, "getBoundingClientRect").mockReturnValue({
        x: 0, y: 88, top: 88, bottom: 120, left: 0, right: 600, width: 600, height: 32, toJSON: () => ({}),
      });

      fireEvent.scroll(scrollArea);
      await waitFor(() => {
        expect(topbar.className).toContain("border-b");
        const h2OutlineBtn = portalHost.querySelector<HTMLElement>('[data-outline-id="h_2"]')!;
        expect(h2OutlineBtn.getAttribute("data-outline-active")).toBe("true");
        expect(h2OutlineBtn.className).toContain("text-accent-text");
      });

      // Calm single-line micro-caption for empty Margin Notes (zero EmptyState monument)
      expect(within(portalHost).getByText("思岚审阅文稿后的建议会静默附在此处")).toBeTruthy();

      // Re-render without portaled host & with 0 headings to verify calm outline caption + compact 页面 tab controls
      rerender(
        <TooltipProvider>
          <PaperStudioView
            note={note}
            spaceName={TEST_SPACE.name}
            title={note.title}
            blocks={[{ id: "p_only", kind: "paragraph", headingLevel: null, content: "纯正文", author: "user" }]}
            saveState="saved"
            conflict={null}
            coverId="storm-cobalt"
            onChangeCover={onChangeCover}
            onTitleChange={vi.fn()}
            onChangeBlock={vi.fn()}
            onAddBlock={vi.fn()}
            onDeleteBlock={vi.fn()}
            onResolveConflict={vi.fn()}
            onAskSilanAboutBlock={vi.fn()}
            onBack={vi.fn()}
            onDeleteNote={vi.fn()}
            onToast={vi.fn()}
          />
        </TooltipProvider>,
      );

      expect(screen.getByText("使用 H1 – H3 标题自动生成章节目录")).toBeTruthy();

      // Switch to 页面 tab -> 4 circular swatches, SegmentedControl page width, 3-column compact cover grid without inner scroll trap
      fireEvent.click(screen.getByRole("tab", { name: "页面" }));
      fireEvent.click(screen.getByRole("tab", { name: "宽幅展开" }));
      expect(container.querySelector(".max-w-\\[880px\\]")).not.toBeNull();

      const coverGrid = screen.getByTestId("inspector-cover-grid");
      expect(coverGrid.className).toContain("grid-cols-3");
      expect(coverGrid.className).not.toContain("overflow-y-auto");

      fireEvent.click(within(coverGrid).getByRole("button", { name: "海边僧侣" }));
      expect(onChangeCover).toHaveBeenCalledWith("monk-cobalt");

      // Switch cover source to 链接 -> compact URL input
      fireEvent.click(screen.getByRole("tab", { name: "链接" }));
      fireEvent.change(screen.getByLabelText("侧栏封面图片链接"), {
        target: { value: "https://silan.io/covers/custom-monk.webp" },
      });
      fireEvent.click(screen.getByRole("button", { name: "应用" }));
      expect(onChangeCover).toHaveBeenCalledWith("https://silan.io/covers/custom-monk.webp");
    } finally {
      portalHost.remove();
      Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: origWidth });
    }
  });
});
