// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { NoteDocument, Space } from "@silan/contracts";
import { PaperBlockEditor, type PaperBlockItem } from "@silan/ui/patterns";
import * as CoversModule from "../src/lib/covers.ts";
import {
  DEFAULT_DOCUMENT_COVER_ID,
  DOCUMENT_COVER_OPTIONS,
  fetchCoverGallery,
  getDocumentCoverSrc,
  resetCoverGalleryCache,
} from "../src/lib/covers.ts";
import { daemonBlocksToPaper } from "../src/lib/note-ops.ts";
import { usePaperEditor } from "../src/hooks/usePaperEditor.ts";
import { PaperStudioView } from "../src/views/PaperStudioView.tsx";
import { SettingsDialogView } from "../src/views/SettingsDialogView.tsx";
import { CustomGatewaysPanel, buildGatewaySecretName } from "../src/views/VaultBudgetSettingsPanel.tsx";
import { WelcomeView } from "../src/views/WelcomeView.tsx";

const SAMPLE_SPACE: Space = {
  id: "sp_notes",
  name: "产品手记",
  compartmentId: "cmp_sp_notes",
  description: "日常笔记空间",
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

function makeNote(id = "note_alpha", title = "京都秋日考察笔记"): NoteDocument {
  return {
    id,
    spaceId: SAMPLE_SPACE.id,
    compartmentId: SAMPLE_SPACE.compartmentId,
    title,
    revision: 3,
    blocks: [
      {
        id: "blk_1",
        noteId: id,
        sectionId: null,
        position: 0,
        kind: "paragraph",
        headingLevel: null,
        content: "清晨六点抵达**南禅寺**，重点核对*水路阁*与`胶片测光`，参考 [路线图](https://silan.io/kyoto)。",
        contentHash: "a1b2c3d4e5f60718",
        author: "user",
        attribution: {
          author: "user",
          actorId: "human:owner",
          createdAtMs: 1_700_000_000_000,
          updatedAtMs: 1_700_000_000_000,
          revision: 3,
        },
      },
      {
        id: "blk_2",
        noteId: id,
        sectionId: null,
        position: 1,
        kind: "list",
        headingLevel: null,
        content: "- [ ] 预订岚山小火车车票",
        contentHash: "b1b2c3d4e5f60718",
        author: "user",
        attribution: {
          author: "user",
          actorId: "human:owner",
          createdAtMs: 1_700_000_000_000,
          updatedAtMs: 1_700_000_000_000,
          revision: 3,
        },
      },
    ],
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

afterEach(() => {
  cleanup();
  resetCoverGalleryCache();
  window.localStorage.clear();
  window.history.replaceState(null, "", "/");
  vi.restoreAllMocks();
});

describe("Module 6.1 & 6.2 — 0-Byte Covers, Coverless Default & Harmonized Paper Tone Persistence", () => {
  it("strips 100% of base64 raster paintings from covers.ts and defaults new notes to coverless 'none'", async () => {
    const serializedExports = JSON.stringify(CoversModule);
    expect(serializedExports).not.toContain("data:image/");
    expect(DEFAULT_DOCUMENT_COVER_ID).toBe("none");
    expect(getDocumentCoverSrc("none")).toBeNull();
    expect(DOCUMENT_COVER_OPTIONS.some((c) => c.src?.startsWith("data:image/"))).toBe(false);

    const sampleNote = makeNote("note_coverless");
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes(`/api/spaces/${SAMPLE_SPACE.id}/notes/note_coverless`)) {
        return jsonResponse({ note: sampleNote });
      }
      if (url.endsWith("/api/system/cover-gallery")) {
        return jsonResponse({
          covers: [
            {
              id: "autumn-kyoto",
              label: "岚山朝雾",
              credit: "Silan 画廊",
              url: "https://silan.io/covers/autumn-kyoto.webp",
            },
          ],
        });
      }
      return jsonResponse({});
    });

    const { result } = renderHook(() =>
      usePaperEditor({ onNoteSaved: vi.fn(), onNoteDeleted: vi.fn(), onToast: vi.fn() }),
    );
    expect(result.current.coverId).toBe("none");

    await act(async () => {
      await result.current.openNote(sampleNote);
    });
    expect(result.current.coverId).toBe("none");

    const gallery = await fetchCoverGallery();
    expect(gallery.some((item) => item.id === "autumn-kyoto" && item.src === "https://silan.io/covers/autumn-kyoto.webp")).toBe(true);
  });

  it("supports hover-reveal cover picker, custom cover URLs, 1-click remove, harmonized paper tone on actual writing sheet, and zero block-insert clutter in right inspector", async () => {
    const noteA = makeNote("note_tone_a", "信笺手稿 A");
    const noteB = makeNote("note_tone_b", "素白手稿 B");
    const onChangeCover = vi.fn();

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/api/system/cover-gallery")) {
        return jsonResponse({
          covers: [
            { id: "velvet-dawn", label: "丝绒拂晓", credit: "Silan 画廊", url: "https://silan.io/covers/velvet-dawn.webp" },
          ],
        });
      }
      if (url.includes("/api/margin-notes")) return jsonResponse({ marginNotes: [] });
      return jsonResponse({});
    });

    const origWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1440 });
    try {
      const { rerender, unmount } = render(
        <PaperStudioView
          note={noteA}
          spaceName={SAMPLE_SPACE.name}
          title={noteA.title}
          blocks={daemonBlocksToPaper(noteA.blocks)}
          saveState="saved"
          conflict={null}
          coverId="none"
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
        />,
      );

      // Coverless default: zero cover banner, "添加封面" button available above title
      expect(screen.queryByTestId("paper-cover-banner")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "添加封面" }));
      await waitFor(() => expect(screen.getByTestId("note-cover-picker")).toBeTruthy());

      // Apply custom cover URL via @silan/ui Input
      fireEvent.click(screen.getByRole("tab", { name: "图片链接" }));
      fireEvent.change(screen.getByLabelText("自定义封面图片链接"), {
        target: { value: "https://silan.io/covers/custom-editorial.webp" },
      });
      fireEvent.click(screen.getByRole("button", { name: "应用封面" }));
      expect(onChangeCover).toHaveBeenCalledWith("https://silan.io/covers/custom-editorial.webp");

      // Re-render with active custom cover -> banner renders and 1-click "移除封面" clears to "none"
      rerender(
        <PaperStudioView
          note={noteA}
          spaceName={SAMPLE_SPACE.name}
          title={noteA.title}
          blocks={daemonBlocksToPaper(noteA.blocks)}
          saveState="saved"
          conflict={null}
          coverId="https://silan.io/covers/custom-editorial.webp"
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
        />,
      );
      expect(screen.getByTestId("paper-cover-banner")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "移除封面" }));
      expect(onChangeCover).toHaveBeenCalledWith("none");

      // Switch right inspector to "页面" tab -> NO "插入内容块" clutter!
      fireEvent.click(screen.getByRole("tab", { name: "页面" }));
      expect(screen.queryByText("插入内容块")).toBeNull();

      // Choose "暖米信笺" -> tints BOTH stage surround AND actual reading/writing sheet!
      fireEvent.click(screen.getByRole("button", { name: "暖米信笺" }));
      expect(screen.getByTestId("paper-studio-stage").getAttribute("data-paper-tone")).toBe("warm");
      expect(screen.getByTestId("paper-studio-sheet").getAttribute("data-paper-tone")).toBe("warm");

      // Switch to Note B -> defaults to "pure"
      rerender(
        <PaperStudioView
          note={noteB}
          spaceName={SAMPLE_SPACE.name}
          title={noteB.title}
          blocks={daemonBlocksToPaper(noteB.blocks)}
          saveState="saved"
          conflict={null}
          coverId="none"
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
        />,
      );
      await waitFor(() => {
        expect(screen.getByTestId("paper-studio-sheet").getAttribute("data-paper-tone")).toBe("pure");
      });

      // Unmount and remount Note A -> restores Note A's persisted "warm" paper tone!
      unmount();
      render(
        <PaperStudioView
          note={noteA}
          spaceName={SAMPLE_SPACE.name}
          title={noteA.title}
          blocks={daemonBlocksToPaper(noteA.blocks)}
          saveState="saved"
          conflict={null}
          coverId="none"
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
        />,
      );
      expect(screen.getByTestId("paper-studio-sheet").getAttribute("data-paper-tone")).toBe("warm");
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: origWidth });
    }
  });
});

describe("Module 6.3, 6.4 & 6.5 — Notion-Grade PaperBlockEditor (Marks, Gutter Handles, Slash Menu & Selection Pill)", () => {
  it("eliminates full-block grey hover boxes, preserves rich Markdown marks, toggles todo items, and highlights block ONLY when ⋮⋮ menu is active", async () => {
    let latestBlocks: PaperBlockItem[] = daemonBlocksToPaper(makeNote().blocks);
    const onChangeBlock = vi.fn((id: string, content: string) => {
      latestBlocks = latestBlocks.map((b) => (b.id === id ? { ...b, content } : b));
    });
    const onBlocksChange = vi.fn((next: readonly PaperBlockItem[]) => {
      latestBlocks = [...next];
    });

    const { container, rerender } = render(
      <PaperBlockEditor
        title="京都秋日考察笔记"
        onTitleChange={vi.fn()}
        blocks={latestBlocks}
        onChangeBlock={onChangeBlock}
        onAddBlock={vi.fn()}
        onDeleteBlock={vi.fn()}
        onBlocksChange={onBlocksChange}
      />,
    );

    const firstBlockEl = container.querySelector<HTMLElement>('[data-block-id="blk_1"]')!;
    expect(firstBlockEl.className).not.toContain("hover:bg-surface-hover");
    expect(firstBlockEl.className).not.toContain("bg-accent-soft");

    // Rich inline formatting marks rendered inside Tiptap ProseMirror DOM (bold, italic, code, link)
    await waitFor(() => {
      expect(firstBlockEl.querySelector("strong")?.textContent).toBe("南禅寺");
      expect(firstBlockEl.querySelector("em")?.textContent).toBe("水路阁");
      expect(firstBlockEl.querySelector("code")?.textContent).toBe("胶片测光");
      expect(firstBlockEl.querySelector("a")?.getAttribute("href")).toBe("https://silan.io/kyoto");
    });

    // Todo checkbox toggles `- [ ]` -> `- [x]` cleanly
    const todoCheckbox = screen.getByRole("checkbox", { name: "标为已完成" });
    fireEvent.click(todoCheckbox);
    expect(onChangeBlock).toHaveBeenCalledWith("blk_2", "- [x] 预订岚山小火车车票");

    // Clicking ⋮⋮ grip handle opens block action menu and highlights ONLY the active block
    const gripButtons = screen.getAllByRole("button", { name: "块操作菜单" });
    fireEvent.click(gripButtons[0]!);
    expect(screen.getByTestId("paper-block-menu")).toBeTruthy();
    expect(firstBlockEl.className).toContain("bg-accent-soft");

    // Transform paragraph into H2 via ⋮⋮ block menu
    fireEvent.click(screen.getByRole("menuitem", { name: "转为二级标题" }));
    expect(onBlocksChange).toHaveBeenCalled();
    expect(latestBlocks[0]?.kind).toBe("heading");
    expect(latestBlocks[0]?.headingLevel).toBe(2);
    // Rich Markdown marks preserved through block-type transformation!
    expect(latestBlocks[0]?.content).toContain("**南禅寺**");
    expect(latestBlocks[0]?.content).toContain("[路线图](https://silan.io/kyoto)");

    rerender(
      <PaperBlockEditor
        title="京都秋日考察笔记"
        onTitleChange={vi.fn()}
        blocks={latestBlocks}
        onChangeBlock={onChangeBlock}
        onAddBlock={vi.fn()}
        onDeleteBlock={vi.fn()}
        onBlocksChange={onBlocksChange}
      />,
    );
    expect(container.querySelector('[data-block-id="blk_1"]')?.getAttribute("data-block-kind")).toBe("heading");
  });

  it("opens keyboard-navigable Slash Command Menu with all 11 block types and shows Floating Formatting Pill on text selection", async () => {
    let blocks: PaperBlockItem[] = [
      { id: "b_slash", kind: "paragraph", headingLevel: null, content: "", author: "user" },
      { id: "b_prose", kind: "paragraph", headingLevel: null, content: "需要润色并加粗的关键段落", author: "user" },
    ];
    const onAskSilan = vi.fn();
    const onBlocksChange = vi.fn((next: readonly PaperBlockItem[]) => {
      blocks = [...next];
    });

    const { container } = render(
      <PaperBlockEditor
        title="斜杠与选区测试"
        onTitleChange={vi.fn()}
        blocks={blocks}
        onChangeBlock={vi.fn()}
        onAddBlock={vi.fn()}
        onDeleteBlock={vi.fn()}
        onBlocksChange={onBlocksChange}
        onAskSilanAboutBlock={onAskSilan}
      />,
    );

    // Open Slash Command Menu on empty block via left-gutter `+` button
    const plusButtons = screen.getAllByRole("button", { name: "在下方插入块" });
    fireEvent.click(plusButtons[0]!);

    const slashMenu = await screen.findByTestId("paper-slash-menu");
    for (const label of [
      "正文",
      "一级标题",
      "二级标题",
      "三级标题",
      "待办事项",
      "项目列表",
      "编号列表",
      "引用",
      "代码块",
      "分割线",
      "表格",
    ]) {
      expect(within(slashMenu).getByText(label)).toBeTruthy();
    }

    // Navigate down with ArrowDown and press Enter inside ProseMirror to transform block!
    const firstPm = container.querySelector<HTMLElement>('[data-block-id="b_slash"] .ProseMirror')!;
    fireEvent.keyDown(firstPm, { key: "ArrowDown" }); // index 0 (正文) -> index 1 (一级标题)
    fireEvent.keyDown(firstPm, { key: "Enter" });

    await waitFor(() => {
      expect(screen.queryByTestId("paper-slash-menu")).toBeNull();
    });
    expect(blocks[0]?.kind).toBe("heading");
    expect(blocks[0]?.headingLevel).toBe(1);

    // Select text inside second block -> pops up Floating Formatting Pill!
    const secondPm = container.querySelector<HTMLElement>('[data-block-id="b_prose"] .ProseMirror')!;
    fireEvent.focus(secondPm);
    // Select all inside Tiptap via keyboard Ctrl+A / Cmd+A or ProseMirror text selection
    const textNode = secondPm.querySelector("p")?.firstChild;
    if (textNode) {
      const range = document.createRange();
      range.setStart(textNode, 0);
      range.setEnd(textNode, 4);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
      document.dispatchEvent(new Event("selectionchange"));
    }

    const toolbar = await screen.findByTestId("paper-selection-toolbar");
    expect(within(toolbar).getByRole("button", { name: "切换块类型" })).toBeTruthy();
    expect(within(toolbar).getByRole("button", { name: "加粗" })).toBeTruthy();
    expect(within(toolbar).getByRole("button", { name: "斜体" })).toBeTruthy();
    expect(within(toolbar).getByRole("button", { name: "删除线" })).toBeTruthy();
    expect(within(toolbar).getByRole("button", { name: "行内代码" })).toBeTruthy();
    expect(within(toolbar).getByRole("button", { name: "链接" })).toBeTruthy();

    fireEvent.click(within(toolbar).getByRole("button", { name: "问思岚" }));
    expect(onAskSilan).toHaveBeenCalledTimes(1);
  });
});

describe("Module 7 & Module 1.2 UI — Fixed Settings Geometry, Inline Custom Gateway API Key, Auth & Connection Tab, Desktop Bootstrap", () => {
  it("tests connectivity directly with inline custom gateway API Key, auto-stores secret on save, and updates existing gateway key in 1 click", async () => {
    const calls: Array<{ method: string; url: string; body: unknown }> = [];
    let currentSettings = {
      defaultProvider: "openai",
      defaultModelId: "gpt-4o",
      defaultThinkingEffort: "off" as const,
      customGateways: [],
    };

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ method, url, body });

      if (url === "/api/settings/model/fetch-models" && method === "POST") {
        return jsonResponse({
          models: [{ id: "deepseek-chat", name: "DeepSeek V3" }],
          fetchedAtMs: Date.now(),
        });
      }
      if (url === "/api/secrets" && method === "POST") {
        const rec = body as { name: string };
        return jsonResponse(
          {
            secret: {
              id: "sec_gw_1",
              name: rec.name,
              spaceId: null,
              kind: "api_key",
              externalRef: null,
              version: 1,
              revoked: false,
              createdAtMs: Date.now(),
              updatedAtMs: Date.now(),
              rotatedAtMs: null,
            },
          },
          201,
        );
      }
      if (url === "/api/secrets/sec_gw_1/rotate" && method === "POST") {
        return jsonResponse({
          secret: {
            id: "sec_gw_1",
            name: "GATEWAY_MY_RELAY_API_KEY",
            spaceId: null,
            kind: "api_key",
            externalRef: null,
            version: 2,
            revoked: false,
            createdAtMs: Date.now(),
            updatedAtMs: Date.now(),
            rotatedAtMs: Date.now(),
          },
        });
      }
      if (url === "/api/settings/model" && method === "PUT") {
        currentSettings = body as typeof currentSettings;
        return jsonResponse({ settings: currentSettings, activeDefaultModel: null });
      }
      return jsonResponse({});
    });

    expect(buildGatewaySecretName("my-relay")).toBe("GATEWAY_MY_RELAY_API_KEY");

    const { rerender } = render(
      <CustomGatewaysPanel
        settings={currentSettings}
        secrets={[]}
        onSettingsUpdated={(next) => {
          currentSettings = next as typeof currentSettings;
        }}
        onToast={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "添加自定义接口" }));
    const keyInput = screen.getByLabelText("自定义接口 API Key") as HTMLInputElement;
    expect(keyInput.placeholder).toBe("sk-...（本地免密接口可留空）");
    expect(keyInput.type).toBe("password");

    fireEvent.change(screen.getByLabelText("接口显示名称"), { target: { value: "自建中转站" } });
    fireEvent.change(screen.getByLabelText("自定义接口标识"), { target: { value: "my-relay" } });
    fireEvent.change(screen.getByLabelText("自定义接口地址"), { target: { value: "https://relay.example.com/v1" } });
    fireEvent.change(keyInput, { target: { value: "sk-inline-relay-secret-123" } });

    // 1. Test connectivity uses inline apiKey directly!
    fireEvent.click(screen.getByRole("button", { name: "测试并拉取模型" }));
    await waitFor(() => {
      expect((screen.getByLabelText("自定义接口模型列表") as HTMLInputElement).value).toBe("deepseek-chat");
    });
    expect(calls.find((c) => c.url === "/api/settings/model/fetch-models")?.body).toEqual({
      baseUrl: "https://relay.example.com/v1",
      apiFormat: "openai-completions",
      apiKey: "sk-inline-relay-secret-123",
      providerId: "my-relay",
    });

    // 2. Save gateway auto-stores secret as GATEWAY_MY_RELAY_API_KEY and binds secretName!
    fireEvent.click(screen.getByRole("button", { name: "保存接口" }));
    await waitFor(() => {
      expect(calls.some((c) => c.url === "/api/secrets" && c.method === "POST")).toBe(true);
      expect(calls.some((c) => c.url === "/api/settings/model" && c.method === "PUT")).toBe(true);
    });
    expect(calls.find((c) => c.url === "/api/secrets" && c.method === "POST")?.body).toEqual({
      name: "GATEWAY_MY_RELAY_API_KEY",
      value: "sk-inline-relay-secret-123",
      spaceId: null,
      kind: "api_key",
    });
    expect(currentSettings.customGateways[0]).toMatchObject({
      providerId: "my-relay",
      secretName: "GATEWAY_MY_RELAY_API_KEY",
    });

    // 3. Re-render with saved gateway & stored secret -> 1-click "更新密钥" rotates secret cleanly!
    rerender(
      <CustomGatewaysPanel
        settings={currentSettings}
        secrets={[
          {
            id: "sec_gw_1",
            name: "GATEWAY_MY_RELAY_API_KEY",
            spaceId: null,
            kind: "api_key",
            externalRef: null,
            version: 1,
            revoked: false,
            createdAtMs: Date.now(),
            updatedAtMs: Date.now(),
            rotatedAtMs: null,
          },
        ]}
        onSettingsUpdated={vi.fn()}
        onToast={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "更新密钥" }));
    fireEvent.change(screen.getByLabelText("更新 自建中转站 API Key"), {
      target: { value: "sk-rotated-relay-secret-456" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存密钥" }));
    await waitFor(() => {
      expect(calls.find((c) => c.url === "/api/secrets/sec_gw_1/rotate")?.body).toEqual({
        callerSpaceId: null,
        value: "sk-rotated-relay-secret-456",
      });
    });
  });

  it("locks SettingsDialogView to fixed vh-free dimensions with stable right scroll pane and consolidates '授权与连接' tab", async () => {
    const calls: Array<{ method: string; url: string }> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      calls.push({ method, url });

      if (url === "/api/settings/model") {
        return jsonResponse({
          settings: { defaultProvider: "openai", defaultModelId: "gpt-4o", defaultThinkingEffort: "off", customGateways: [] },
          activeDefaultModel: { provider: "openai", modelId: "gpt-4o" },
        });
      }
      if (url.startsWith("/api/settings/model/catalog")) return jsonResponse({ catalog: { entries: [] } });
      if (url.startsWith("/api/settings/model/profile")) {
        return jsonResponse({
          profile: {
            modelId: "gpt-4o",
            contextWindow: 128_000,
            contextWindowKnown: true,
            source: "catalog",
            workingContext: null,
            pricing: { status: "unknown", source: "catalog", currency: "USD", unit: "usd_per_1m_tokens", isFree: false, inputUsdPerMillion: null, outputUsdPerMillion: null, cacheReadUsdPerMillion: null, cacheWriteUsdPerMillion: null },
          },
        });
      }
      if (url.startsWith("/api/secrets")) return jsonResponse({ secrets: [] });
      if (url.startsWith("/api/onboarding/probe")) return jsonResponse({ probedAtMs: Date.now(), anyConfigured: true, configuredProviders: ["openai"], providers: [] });
      if (url.endsWith("/api/auth/methods")) {
        return jsonResponse({
          localToken: true,
          cloudConnect: { available: true, linked: true, cloudAppUrl: "https://app.silan.io", relayUrl: "https://relay.silan.io" },
        });
      }
      if (url.endsWith("/api/cloud-connect/status")) {
        return jsonResponse({
          linked: true,
          relayUrl: "https://relay.silan.io",
          clerkIssuer: "https://clerk.silan.io",
          clerkClientIdConfigured: true,
          environmentId: "env_studio_mac",
          environmentLabel: "Mac Studio 主力机",
          environmentPublicKeyPem: "-----BEGIN PUBLIC KEY-----\nTEST\n-----END PUBLIC KEY-----",
          cloudUserId: "user_lev",
          endpoint: { providerKind: "cloudflare_tunnel", httpBaseUrl: "https://studio.silan.io" },
          tunnelStatus: "running",
          tunnelId: "tun_1",
          tunnelName: "silan-studio",
          tunnelBinaryFound: true,
          lastCheckedAtMs: Date.now(),
          lastError: null,
          allowedCloudOrigins: ["https://app.silan.io"],
          pendingDeviceAuthFlowId: null,
          hasAuthorizedDeviceToken: true,
        });
      }
      if (url === "/api/system/local-token" && method === "GET") {
        return jsonResponse({ configured: true, maskedToken: "slnd_••••9a8b", rotatedAtMs: 1_700_000_000_000 });
      }
      if (url === "/api/system/local-token/rotate" && method === "POST") {
        return jsonResponse({ configured: true, token: "slnd_rotated_new_secret_token_2026", rotatedAtMs: Date.now() });
      }
      if (url.startsWith("/api/privacy/devices")) {
        return jsonResponse({
          observedAtMs: Date.now(),
          includeRevoked: false,
          identityCorrelation: "separate_by_role_and_source_id",
          summary: { totalCount: 1, imeSessionCount: 1, activeImeSessionCount: 1, computeNodeCount: 0, activeComputeNodeCount: 0, directConnectedComputeNodeCount: 0, activeLeaseCount: 0 },
          devices: [
            {
              entryKey: "ime_session:dev_ipad",
              sourceId: "dev_ipad",
              role: "ime_session",
              label: "iPad Pro 随身端",
              authorizationStatus: "active",
              visibleScope: { spaces: [], scopes: ["ime:assist"], globalAssistMemory: false },
              connectivity: { liveConnectionState: "unobservable", lastActivityAtMs: 1_700_000_500_000, lastActivitySource: "ime_session_last_seen" },
              activeLeaseCount: null,
              createdAtMs: 1_700_000_000_000,
              revokedAtMs: null,
            },
          ],
        });
      }
      return jsonResponse({});
    });

    render(
      <SettingsDialogView
        open
        onOpenChange={vi.fn()}
        activeSpace={SAMPLE_SPACE}
        theme="light"
        onThemeChange={vi.fn()}
        onMountFolder={vi.fn().mockResolvedValue(undefined)}
        onForgetSpace={vi.fn().mockResolvedValue(undefined)}
        onToast={vi.fn()}
      />,
    );

    const dialog = screen.getByRole("dialog", { name: "设置" });
    expect(dialog.className).toContain("sm:w-[min(860px,92vw)]");
    expect(dialog.className).toContain("sm:h-[600px]");
    expect(dialog.className).toContain("sm:max-h-[88%]");
    expect(dialog.className).not.toMatch(/\d+(?:vh|dvh|svh|lvh)/);

    const scrollPane = screen.getByTestId("settings-content-pane");
    expect(scrollPane.className).toContain("overflow-y-auto");
    expect(scrollPane.className).toContain("[scrollbar-gutter:stable]");

    // Switch to unified "授权与连接" tab
    const nav = screen.getByRole("navigation", { name: "设置分类" });
    fireEvent.click(within(nav).getByRole("button", { name: "授权与连接" }));

    await waitFor(() => {
      expect(screen.getByTestId("auth-connection-panel")).toBeTruthy();
      expect(screen.getByText("已绑定云端")).toBeTruthy();
      expect(screen.getByTestId("local-access-key-display").textContent).toBe("slnd_••••9a8b");
      expect(screen.getByText("iPad Pro 随身端")).toBeTruthy();
    });

    // Rotate local access key and verify new key is revealed for copying
    fireEvent.click(screen.getByRole("button", { name: "轮换密钥" }));
    fireEvent.click(screen.getByRole("button", { name: "确认轮换" }));
    await waitFor(() => {
      expect(calls.some((c) => c.url === "/api/system/local-token/rotate" && c.method === "POST")).toBe(true);
      expect(screen.getByTestId("local-access-key-display").textContent).toBe("slnd_rotated_new_secret_token_2026");
      expect(screen.getByRole("button", { name: "复制访问密钥" })).toBeTruthy();
    });
  });

  it("silently exchanges #desktopBootstrap=slnd_... in WelcomeView without flashing the token entry form", async () => {
    window.history.replaceState(null, "", "/#desktopBootstrap=slnd_desktop_auto_token_987654321");

    const loginBodies: unknown[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/api/auth/session") && init?.method === "POST") {
        loginBodies.push(JSON.parse(String(init.body)));
        return jsonResponse({ authenticated: true, principal: "local-session", isHuman: true, spaceId: null });
      }
      return jsonResponse({ localToken: true, cloudConnect: { available: false, linked: false, cloudAppUrl: "https://app.silan.io", relayUrl: "https://relay.silan.io" } });
    });

    const onSignedIn = vi.fn();
    render(<WelcomeView onSignedIn={onSignedIn} />);

    // Desktop users immediately see calm bootstrap status and NEVER see the token input form
    expect(screen.getByTestId("desktop-bootstrap-loading")).toBeTruthy();
    expect(screen.queryByLabelText("访问令牌")).toBeNull();
    expect(window.location.hash).toBe("");

    await waitFor(() => {
      expect(onSignedIn).toHaveBeenCalledTimes(1);
    });
    expect(loginBodies).toEqual([{ token: "slnd_desktop_auto_token_987654321" }]);
  });
});
