// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CanvasDocument, NoteDocument, Space } from "@silan/contracts";
import { ArtifactsLibraryView } from "../src/views/ArtifactsLibraryView.tsx";
import { QuickCaptureModal } from "../src/views/QuickCaptureModal.tsx";
import { SharedSpacesPanel } from "../src/views/SharedSpacesPanel.tsx";
import { FirstSpaceOnboarding, WelcomeView } from "../src/views/WelcomeView.tsx";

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

const SPACE_ALPHA: Space = {
  id: "sp_alpha",
  name: "秋季出版计划",
  compartmentId: "cmp_sp_alpha",
  description: "图书编辑与印制推进",
  spaceKind: "personal",
  isCodeSpace: false,
  tags: [],
  status: "active",
  lifecycleState: "active",
  archivedAtMs: null,
  mountedFolders: ["/Users/demo/book"],
  createdAtMs: 1_700_000_000_000,
  updatedAtMs: 1_700_000_000_000,
};

const SPACE_BETA: Space = {
  id: "sp_beta",
  name: "家庭预算",
  compartmentId: "cmp_sp_beta",
  description: "季度收支与采购清单",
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

const NOTE_PINNED: NoteDocument = {
  id: "note_pinned_1",
  spaceId: "sp_alpha",
  compartmentId: "cmp_sp_alpha",
  title: "封面打样核对单",
  revision: 2,
  blocks: [
    {
      id: "blk_1",
      noteId: "note_pinned_1",
      sectionId: null,
      position: 0,
      kind: "paragraph",
      headingLevel: null,
      content: "确认特种纸克重与 Pantone 钴蓝色号。",
      contentHash: "a1b2c3d4e5f60718",
      author: "user",
      attribution: {
        author: "user",
        actorId: "human_owner",
        createdAtMs: 1_700_000_100_000,
        updatedAtMs: 1_700_000_100_000,
        revision: 2,
      },
    },
  ],
  sections: [],
  tags: ["pinned"],
  pageKind: "standard",
  createdAtMs: 1_700_000_100_000,
  updatedAtMs: 1_700_000_500_000,
};

const NOTE_SURFACE_TOOL: NoteDocument = {
  id: "note_tool_1",
  spaceId: "sp_beta",
  compartmentId: "cmp_sp_beta",
  title: "采购预算测算表",
  revision: 1,
  blocks: [
    {
      id: "blk_surf",
      noteId: "note_tool_1",
      sectionId: null,
      position: 0,
      kind: "surface",
      headingLevel: null,
      content: JSON.stringify({
        version: 1,
        id: "surf_budget",
        title: "家庭月度预算测算",
        primitive: {
          kind: "metric_strip",
          metrics: [{ id: "m1", label: "预算上限", value: 8000, unit: "元" }],
        },
      }),
      contentHash: "b1c2d3e4f5a60718",
      author: "user",
      attribution: {
        author: "user",
        actorId: "human_owner",
        createdAtMs: 1_700_000_200_000,
        updatedAtMs: 1_700_000_200_000,
        revision: 1,
      },
    },
  ],
  sections: [],
  tags: [],
  pageKind: "standard",
  createdAtMs: 1_700_000_200_000,
  updatedAtMs: 1_700_000_300_000,
};

const CANVAS_PLAIN: CanvasDocument = {
  id: "cnv_plain_1",
  spaceId: "sp_alpha",
  compartmentId: "cmp_sp_alpha",
  title: "章节结构板",
  kind: "freeform",
  revision: 1,
  tags: [],
  nodes: [
    { id: "nd_1", type: "text", x: 0, y: 0, width: 280, height: 140, text: "序章构想" },
  ],
  edges: [],
  createdAtMs: 1_700_000_150_000,
  updatedAtMs: 1_700_000_400_000,
};

const CANVAS_TOOL: CanvasDocument = {
  id: "cnv_tool_1",
  spaceId: "sp_beta",
  compartmentId: "cmp_sp_beta",
  title: "印厂报价对比画布",
  kind: "comparison",
  revision: 1,
  tags: [],
  nodes: [
    {
      id: "nd_surf",
      type: "text",
      x: 0,
      y: 0,
      width: 360,
      height: 240,
      text: "",
      silan: {
        surfaceSpec: {
          version: 1,
          id: "surf_cnv",
          title: "印厂报价对比",
          primitive: {
            kind: "checklist_plan",
            items: [{ id: "c1", label: "确认纸张单价", checked: false }],
          },
        },
      },
    },
  ],
  edges: [],
  createdAtMs: 1_700_000_250_000,
  updatedAtMs: 1_700_000_600_000,
};

describe("ArtifactsLibraryView", () => {
  it("filters by type, space combobox, search query, toggles pin, and opens artifacts/spaces", async () => {
    const onOpenNote = vi.fn();
    const onOpenCanvas = vi.fn();
    const onOpenSpace = vi.fn();
    const onCreateNote = vi.fn();
    const onCreateCanvas = vi.fn();
    const onTogglePinNote = vi.fn();

    render(
      <ArtifactsLibraryView
        spaces={[SPACE_ALPHA, SPACE_BETA]}
        notesBySpace={{
          sp_alpha: [NOTE_PINNED],
          sp_beta: [NOTE_SURFACE_TOOL],
        }}
        canvasesBySpace={{
          sp_alpha: [CANVAS_PLAIN],
          sp_beta: [CANVAS_TOOL],
        }}
        mountsBySpace={{ sp_alpha: ["/Users/demo/book"] }}
        onOpenNote={onOpenNote}
        onOpenCanvas={onOpenCanvas}
        onOpenSpace={onOpenSpace}
        onCreateNote={onCreateNote}
        onCreateCanvas={onCreateCanvas}
        onTogglePinNote={onTogglePinNote}
        onToast={vi.fn()}
      />,
    );

    expect(screen.getByRole("heading", { name: "成果" })).toBeTruthy();
    // Default scope shows finalized deliverables first; switch to 全部作品 to inspect all 4 items
    expect(screen.getByText("已定稿 1 项 · 共 4 项")).toBeTruthy();
    expect(screen.getByText("封面打样核对单")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: /全部作品/ }));
    expect(screen.getByText("共 4 项")).toBeTruthy();
    expect(screen.getByText("封面打样核对单")).toBeTruthy();
    expect(screen.getByText("采购预算测算表")).toBeTruthy();
    expect(screen.getByText("章节结构板")).toBeTruthy();
    expect(screen.getByText("印厂报价对比画布")).toBeTruthy();

    // Filter to 个人工具 -> shows note with kind="surface" + canvas with surfaceSpec
    fireEvent.click(screen.getByRole("tab", { name: /个人工具/ }));
    expect(screen.getByText("采购预算测算表")).toBeTruthy();
    expect(screen.getByText("印厂报价对比画布")).toBeTruthy();
    expect(screen.queryByText("封面打样核对单")).toBeNull();
    expect(screen.queryByText("章节结构板")).toBeNull();

    // Filter to 已置顶 -> shows only pinned note
    fireEvent.click(screen.getByRole("tab", { name: /已置顶/ }));
    expect(screen.getByText("封面打样核对单")).toBeTruthy();
    expect(screen.queryByText("采购预算测算表")).toBeNull();

    // Toggle pin button calls onTogglePinNote with nextPinned=false
    fireEvent.click(screen.getByLabelText("取消置顶 封面打样核对单"));
    expect(onTogglePinNote).toHaveBeenCalledWith("sp_alpha", "note_pinned_1", false);

    // Click space pill -> onOpenSpace
    fireEvent.click(screen.getByLabelText("进入空间 秋季出版计划"));
    expect(onOpenSpace).toHaveBeenCalledWith("sp_alpha");

    // Click note card -> onOpenNote
    fireEvent.click(screen.getByText("封面打样核对单"));
    expect(onOpenNote).toHaveBeenCalledWith("sp_alpha", "note_pinned_1");

    // Switch back to 全部 and filter by Space via Combobox
    fireEvent.click(within(screen.getByRole("tablist", { name: "成果类型筛选" })).getByRole("tab", { name: /^全部/ }));
    const spaceCombo = screen.getByLabelText("按空间筛选");
    fireEvent.focus(spaceCombo);
    fireEvent.click(screen.getByLabelText("展开建议列表"));
    const betaOption = await screen.findByRole("option", { name: /家庭预算/ });
    fireEvent.click(betaOption);

    await waitFor(() => {
      expect(screen.queryByText("封面打样核对单")).toBeNull();
      expect(screen.getByText("采购预算测算表")).toBeTruthy();
      expect(screen.getByText("印厂报价对比画布")).toBeTruthy();
    });

    // Click canvas card -> onOpenCanvas
    fireEvent.click(screen.getByText("印厂报价对比画布"));
    expect(onOpenCanvas).toHaveBeenCalledWith("sp_beta", "cnv_tool_1");

    // Search filters further
    fireEvent.change(screen.getByLabelText("搜索成果"), { target: { value: "测算" } });
    expect(screen.getByText("采购预算测算表")).toBeTruthy();
    expect(screen.queryByText("印厂报价对比画布")).toBeNull();
  });

  it("shows honest empty state with 1-click create actions when space has zero artifacts", () => {
    const onCreateNote = vi.fn();
    const onCreateCanvas = vi.fn();
    render(
      <ArtifactsLibraryView
        spaces={[SPACE_ALPHA]}
        notesBySpace={{ sp_alpha: [] }}
        canvasesBySpace={{ sp_alpha: [] }}
        onOpenNote={vi.fn()}
        onOpenCanvas={vi.fn()}
        onOpenSpace={vi.fn()}
        onCreateNote={onCreateNote}
        onCreateCanvas={onCreateCanvas}
      />,
    );

    expect(screen.getByText("这里会汇集你全部的笔记、画布与个人工具")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "新建动态笔记" }));
    expect(onCreateNote).toHaveBeenCalledWith("sp_alpha");
    fireEvent.click(screen.getByRole("button", { name: "新建无边画布" }));
    expect(onCreateCanvas).toHaveBeenCalledWith("sp_alpha");
  });
});

describe("QuickCaptureModal", () => {
  it("picks a local file via native picker and parses it via POST /api/attachments/parse", async () => {
    const parsedPayloads: unknown[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      if (url === "/api/attachments/parse" && method === "POST") {
        parsedPayloads.push(JSON.parse(String(init?.body ?? "{}")));
        return jsonResponse({
          attachments: [
            {
              kind: "table",
              format: "csv",
              filename: "sales.csv",
              headers: ["品项", "数量"],
              rowCount: 2,
              columnCount: 2,
              previewRows: [["画册", "300"], ["明信片", "500"]],
              truncatedRows: 0,
              markdownSummary: "| 品项 | 数量 |\n| --- | --- |\n| 画册 | 300 |",
            },
          ],
          imageCount: 0,
          dynamicContextBlock: "# Parsed Attachments\n| 品项 | 数量 |\n| --- | --- |\n| 画册 | 300 |",
        });
      }
      return jsonResponse({});
    });

    const csvFile = new File(["品项,数量\n画册,300\n明信片,500"], "sales.csv", { type: "text/csv" });
    Object.defineProperty(window, "showOpenFilePicker", {
      configurable: true,
      writable: true,
      value: vi.fn().mockResolvedValue([{ getFile: async () => csvFile }]),
    });

    render(
      <QuickCaptureModal
        open
        onOpenChange={vi.fn()}
        spaces={[SPACE_ALPHA]}
        activeSpaceId="sp_alpha"
        initialTab="file"
        onToast={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "选择本地文件" }));
    await waitFor(() => {
      expect(screen.getByText("sales.csv")).toBeTruthy();
      expect(screen.getByText("CSV 表格")).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "开始解析" }));
    await waitFor(() => {
      expect(screen.getByText("已解析 1 项")).toBeTruthy();
      expect(screen.getByText("2 行 × 2 列")).toBeTruthy();
    });

    expect(parsedPayloads).toHaveLength(1);
    expect(parsedPayloads[0]).toMatchObject({
      attachments: [{ kind: "table", format: "csv", filename: "sales.csv" }],
    });

    delete (window as { showOpenFilePicker?: unknown }).showOpenFilePicker;
  });

  it("handles 503 asr_unconfigured honestly on voice memo capture and offers recovery to file tab", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      if (url === "/api/spaces/sp_alpha/audio/memo" && method === "POST") {
        return jsonResponse(
          { error: "asr_unconfigured", code: "asr_unconfigured", message: "No ASR provider configured" },
          503,
        );
      }
      return jsonResponse({});
    });

    const audioFile = new File([new Uint8Array([82, 73, 70, 70, 1, 2, 3, 4])], "meeting.wav", {
      type: "audio/wav",
    });
    Object.defineProperty(window, "showOpenFilePicker", {
      configurable: true,
      writable: true,
      value: vi.fn().mockResolvedValue([{ getFile: async () => audioFile }]),
    });

    render(
      <QuickCaptureModal
        open
        onOpenChange={vi.fn()}
        spaces={[SPACE_ALPHA]}
        activeSpaceId="sp_alpha"
        initialTab="voice"
        onToast={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "选择本地音频" }));
    await waitFor(() => expect(screen.getByText("meeting.wav")).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: "转写并整理" }));
    await waitFor(() => {
      expect(screen.getByText("语音转写服务尚未配置")).toBeTruthy();
      expect(screen.getByText(/当前后台尚未配置语音转写服务（ASR）/)).toBeTruthy();
    });

    // Click recovery button to jump directly to File Parse tab
    fireEvent.click(screen.getByRole("button", { name: "改用文件解析" }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "选择本地文件" })).toBeTruthy();
    });

    delete (window as { showOpenFilePicker?: unknown }).showOpenFilePicker;
  });
});

describe("WelcomeView, FirstSpaceOnboarding & SharedSpacesPanel standalone upgrades", () => {
  it("renders friendly token hint in WelcomeView and loads starter recipe templates in FirstSpaceOnboarding", async () => {
    const importedCalls: unknown[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      if (url === "/api/recipes/templates" && method === "GET") {
        return jsonResponse({
          templates: [
            {
              id: "writer-editorial",
              label: "写作与研究",
              audience: "Writers",
              summary: "包含引用核对与清样复核清单。",
              capabilities: { verificationRecipes: [], reviewRecipes: [], remoteComputeGates: [] },
            },
          ],
        });
      }
      if (url === "/api/spaces/recipes/import" && method === "POST") {
        importedCalls.push(JSON.parse(String(init?.body ?? "{}")));
        return jsonResponse({ space: { ...SPACE_ALPHA, id: "sp_imported", name: "写作与研究" } }, 201);
      }
      return jsonResponse({});
    });

    const { unmount } = render(<WelcomeView onSignedIn={vi.fn()} />);
    expect(screen.getByText("可在启动终端或本机工作区配置中查看访问令牌")).toBeTruthy();
    unmount();

    const onSpaceImported = vi.fn();
    render(<FirstSpaceOnboarding onCreateSpace={vi.fn()} onSpaceImported={onSpaceImported} />);

    await waitFor(() => {
      expect(screen.getByText("或从场景起步")).toBeTruthy();
      expect(screen.getByText("写作与研究")).toBeTruthy();
    });

    fireEvent.click(screen.getByText("写作与研究"));
    await waitFor(() => {
      expect(importedCalls).toHaveLength(1);
      expect(onSpaceImported).toHaveBeenCalledWith(expect.objectContaining({ id: "sp_imported" }));
    });
  });

  it("renders SharedSpacesPanel in standalone Velvet framing with simplified copy", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "/api/shared-spaces") {
        return jsonResponse({
          sharedSpaces: [],
          selfIdentity: {
            pubId: "pub_self_standalone",
            ed25519PubB64: "AAA=",
            x25519PubB64: "BBB=",
          },
        });
      }
      return jsonResponse({});
    });

    render(<SharedSpacesPanel standalone personalSpaces={[SPACE_ALPHA]} onToast={vi.fn()} />);
    expect(screen.getByRole("heading", { name: "共享空间" })).toBeTruthy();
    await waitFor(() => {
      expect(screen.getByText("展开身份码核验信息")).toBeTruthy();
    });
  });
});
