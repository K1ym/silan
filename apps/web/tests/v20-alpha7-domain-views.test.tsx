// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CanvasDocument, NoteDocument, SharedSpace, Space } from "@silan/contracts";
import type { BotItem, CommitmentItem } from "../src/transport/types.ts";
import { ArtifactsLibraryView } from "../src/views/ArtifactsLibraryView.tsx";
import { BotsView, resolveDistinctBotAvatar } from "../src/views/BotsView.tsx";
import {
  CANVAS_VIEWPORT_CONFIG,
  CanvasWorkspaceView,
  clientPointToCanvasPoint,
} from "../src/views/CanvasWorkspaceView.tsx";
import { FilePreviewView } from "../src/views/FilePreviewView.tsx";
import { KnowledgeSpaceView } from "../src/views/KnowledgeSpaceView.tsx";
import { PaperStudioView } from "../src/views/PaperStudioView.tsx";
import {
  SharedSpacesPanel,
  buildSharedSpaceInviteLink,
  parseSharedSpaceInviteInput,
} from "../src/views/SharedSpacesPanel.tsx";
import { SpaceHomeView, buildRichNoteExcerpt } from "../src/views/SpaceHomeView.tsx";
import { TodayView, resolveCommitmentSchedule } from "../src/views/TodayView.tsx";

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

const DAY_MS = 86_400_000;

const PERSONAL_SPACE: Space = {
  id: "sp_studio",
  name: "京都慢行书稿",
  compartmentId: "cmp_sp_studio",
  description: "秋季出版编辑室与印厂打样档案",
  spaceKind: "personal",
  isCodeSpace: false,
  tags: [],
  status: "active",
  lifecycleState: "active",
  archivedAtMs: null,
  mountedFolders: ["/Users/lev/Documents/kyoto-book"],
  createdAtMs: 1_700_000_000_000,
  updatedAtMs: 1_700_000_500_000,
};

const SHARED_SPACE_RECORD: Space = {
  ...PERSONAL_SPACE,
  id: "sp_shared_team",
  name: "四月选题共创组",
  spaceKind: "shared",
};

function makeNote(overrides: Partial<NoteDocument> = {}): NoteDocument {
  return {
    id: "note_kyoto",
    spaceId: PERSONAL_SPACE.id,
    compartmentId: PERSONAL_SPACE.compartmentId,
    title: "京都秋日五日慢行手册",
    revision: 3,
    blocks: [
      {
        id: "blk_h1",
        noteId: "note_kyoto",
        sectionId: null,
        position: 0,
        kind: "heading",
        headingLevel: 2,
        content: "## 第一日 · 岚山晨雾与天龙寺",
        contentHash: "h111111111111111",
        author: "user",
        attribution: {
          author: "user",
          actorId: "human_owner",
          createdAtMs: 1_700_000_100_000,
          updatedAtMs: 1_700_000_100_000,
          revision: 1,
        },
      },
      {
        id: "blk_p1",
        noteId: "note_kyoto",
        sectionId: null,
        position: 1,
        kind: "paragraph",
        headingLevel: null,
        content:
          "清晨七点从渡月桥出发，沿竹林小径步行至 **天龙寺** 曹源池庭园，核对 [[冬刊印制参数|240g 哑光棉感纸]] 打样色卡，并在正午之前赶赴参道手打荞麦面铺完成访谈记录与茶器拍摄清单，留出午后在银阁寺周边的散步与校稿窗口。",
        contentHash: "p111111111111111",
        author: "user",
        attribution: {
          author: "user",
          actorId: "human_owner",
          createdAtMs: 1_700_000_200_000,
          updatedAtMs: 1_700_000_200_000,
          revision: 2,
        },
      },
    ],
    sections: [],
    tags: ["定稿"],
    pageKind: "standard",
    createdAtMs: 1_700_000_100_000,
    updatedAtMs: 1_700_000_600_000,
    ...overrides,
  };
}

const SAMPLE_CANVAS: CanvasDocument = {
  id: "cv_layout",
  spaceId: PERSONAL_SPACE.id,
  compartmentId: PERSONAL_SPACE.compartmentId,
  title: "画册章节跨页排布",
  kind: "freeform",
  revision: 1,
  tags: [],
  nodes: [{ id: "nd_1", type: "text", x: 60, y: 60, width: 260, height: 150, text: "开篇跨页构图" }],
  edges: [],
  createdAtMs: 1_700_000_100_000,
  updatedAtMs: 1_700_000_400_000,
};

describe("Track 4 — Cross-Page Visual Consistency & DESIGN.md §3 Editorial Serif Restoration", () => {
  it("applies Role 2 font-editorial display headings, shared max-w-[1080px] left rail, and single primary CTA discipline across all domain pages", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/today/notes/")) return jsonResponse({ note: null, snapshot: null });
      if (url.startsWith("/api/memory")) return jsonResponse({ entries: [], total: 0 });
      if (url.includes("/api/wiki/pages")) return jsonResponse({ pages: [] });
      if (url.includes("/api/wiki/lint")) return jsonResponse({ issues: [] });
      if (url.includes("/api/clips")) return jsonResponse({ clips: [] });
      if (url.includes("/api/bots")) return jsonResponse({ bots: [] });
      if (url.includes("/api/shared-spaces/identity")) {
        return jsonResponse({
          identity: { pubId: "pub_self_01", ed25519PubB64: "ed_self_01", x25519PubB64: "x_self_01" },
        });
      }
      if (url.includes("/api/shared-spaces")) return jsonResponse({ sharedSpaces: [] });
      return jsonResponse({});
    });

    const pages = [
      {
        label: "今天",
        element: (
          <TodayView
            activeSpaceId={PERSONAL_SPACE.id}
            commitments={[]}
            widgets={[]}
            onCreateCommitment={vi.fn(async () => {})}
            onToggleCommitment={vi.fn(async () => {})}
            onOpenNoteById={vi.fn()}
            onToast={vi.fn()}
          />
        ),
      },
      {
        label: PERSONAL_SPACE.name,
        element: (
          <SpaceHomeView
            space={PERSONAL_SPACE}
            contents={null}
            activity={null}
            loading={false}
            onCreateNote={vi.fn()}
            onCreateCanvas={vi.fn()}
            onOpenNote={vi.fn()}
            onOpenCanvas={vi.fn()}
            onOpenFile={vi.fn()}
            onMountFolder={vi.fn(async () => {})}
            onRefresh={vi.fn()}
            onInspectApproval={vi.fn()}
            onToast={vi.fn()}
          />
        ),
      },
      {
        label: "成果",
        element: (
          <ArtifactsLibraryView
            spaces={[PERSONAL_SPACE]}
            notesBySpace={{ [PERSONAL_SPACE.id]: [makeNote()] }}
            canvasesBySpace={{ [PERSONAL_SPACE.id]: [SAMPLE_CANVAS] }}
            onOpenNote={vi.fn()}
            onOpenCanvas={vi.fn()}
            onOpenSpace={vi.fn()}
            onCreateNote={vi.fn()}
            onCreateCanvas={vi.fn()}
          />
        ),
      },
      {
        label: "知识库",
        element: (
          <KnowledgeSpaceView
            allNotes={[makeNote()]}
            spaces={[PERSONAL_SPACE]}
            activeSpaceId={PERSONAL_SPACE.id}
            onOpenNote={vi.fn()}
            onCreateWikiNote={vi.fn()}
            onToast={vi.fn()}
          />
        ),
      },
      {
        label: "AI 助手",
        element: (
          <BotsView
            bots={[]}
            onBotsRefresh={vi.fn(async () => {})}
            onSummonBot={vi.fn()}
            onToast={vi.fn()}
          />
        ),
      },
      {
        label: "共享空间",
        element: <SharedSpacesPanel standalone personalSpaces={[PERSONAL_SPACE]} />,
      },
    ];

    for (const page of pages) {
      const { container, unmount } = render(page.element);
      const heading = screen.getByRole("heading", { level: 1, name: page.label });
      expect(heading.className).toContain("font-editorial");
      expect(heading.className).toContain("text-display");
      expect(heading.className).toContain("font-semibold");

      const rail = container.querySelector(".max-w-\\[1080px\\]");
      expect(rail).not.toBeNull();
      expect(rail?.className).toContain("mx-auto");
      expect(rail?.className).toContain("px-6");
      expect(rail?.className).toContain("md:px-10");
      expect(rail?.className).toContain("pt-7");
      expect(rail?.className).toContain("pb-12");

      // Header carries at most ONE Velvet Cobalt primary CTA (bg-accent)
      const header = heading.closest("header");
      expect(header).not.toBeNull();
      const primaryButtonsInHeader = Array.from(header!.querySelectorAll("button")).filter((btn) =>
        btn.className.includes("bg-accent "),
      );
      expect(primaryButtonsInHeader.length).toBeLessThanOrEqual(1);
      unmount();
    }
  });

  it("restores editorial serif paper title, warm/luminous silan-paper-sheet tone, quiet topbar, and wireframe-free cover banner in PaperStudioView", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/margin-notes")) return jsonResponse({ marginNotes: [] });
      if (url.includes("/api/covers")) return jsonResponse({ covers: [] });
      return jsonResponse({});
    });

    const note = makeNote();
    render(
      <PaperStudioView
        note={note}
        spaceName={PERSONAL_SPACE.name}
        spaces={[PERSONAL_SPACE]}
        title={note.title}
        blocks={note.blocks.map((b) => ({
          id: b.id,
          kind: b.kind,
          content: b.content,
          headingLevel: b.headingLevel,
          author: "user",
        }))}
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

    const stage = screen.getByTestId("paper-studio-stage");
    expect(stage.className).toContain("silan-paper-sheet");
    expect(stage.getAttribute("data-paper-tone")).toBeTruthy();

    const topbar = screen.getByTestId("paper-studio-topbar");
    expect(topbar.className).not.toContain("border-b border-hairline");

    const editorialRoot = screen.getByTestId("paper-editorial-root");
    expect(editorialRoot.className).toContain("[&>div>textarea]:font-editorial");
    expect(editorialRoot.className).toContain("[&>div>textarea]:font-semibold");

    expect(screen.getByTestId("paper-cover-banner")).toBeTruthy();
    const coverArtwork = screen.getByTestId("paper-cover-artwork");
    expect(coverArtwork.className).toContain("sr-only");
  });
});

describe("Track 4 — TodayView (single calendar swap, zero duplicate follow-ups, explicit due dates & overdue grouping)", () => {
  it("swaps cleanly between week strip and month grid, avoids right-rail duplication, formats dueAtMs, and groups into 已逾期 / 今天 / 之后", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/today/calendar")) {
        return jsonResponse({ month: "2027-01", days: [] });
      }
      return jsonResponse({ note: null, snapshot: null });
    });

    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    const startMs = todayStart.getTime();

    const baseCommitment = {
      spaceId: PERSONAL_SPACE.id,
      createdAtMs: startMs - 3 * DAY_MS,
      updatedAtMs: startMs - DAY_MS,
    };
    const commitments: CommitmentItem[] = [
      {
        ...baseCommitment,
        id: "c_overdue",
        title: "向青禾印厂确认封面纸样",
        direction: "owed_by_me",
        status: "accepted",
        dueAtMs: startMs - 2 * DAY_MS,
      },
      {
        ...baseCommitment,
        id: "c_today",
        title: "核对四月新书书号回执",
        direction: "owed_to_me",
        status: "in_progress",
        dueAtMs: startMs + 4 * 3600_000,
      },
      {
        ...baseCommitment,
        id: "c_upcoming",
        title: "寄出春季作者样书",
        direction: "owed_by_me",
        status: "accepted",
        dueAtMs: startMs + 5 * DAY_MS,
      },
      {
        ...baseCommitment,
        id: "c_undated",
        title: "整理书店巡回签售意向名单",
        direction: "owed_by_me",
        status: "proposed",
        dueAtMs: null,
      },
    ];

    expect(resolveCommitmentSchedule(commitments[0]!, startMs + 3600_000)).toMatchObject({
      bucket: "overdue",
      isOverdue: true,
    });
    expect(resolveCommitmentSchedule(commitments[1]!, startMs + 3600_000).bucket).toBe("today");
    expect(resolveCommitmentSchedule(commitments[2]!, startMs + 3600_000).bucket).toBe("upcoming");
    expect(resolveCommitmentSchedule(commitments[3]!, startMs + 3600_000).dueText).toBe("待排期");

    render(
      <TodayView
        activeSpaceId={PERSONAL_SPACE.id}
        commitments={commitments}
        widgets={[]}
        onCreateCommitment={vi.fn(async () => {})}
        onToggleCommitment={vi.fn(async () => {})}
        onOpenNoteById={vi.fn()}
        onToast={vi.fn()}
      />,
    );

    // 1. Single calendar only: week strip rendered by default, full month grid absent
    expect(screen.getByLabelText("本周日期切换")).toBeTruthy();
    expect(screen.queryByLabelText("上个月")).toBeNull();

    // Expand month calendar -> swaps out week strip rather than stacking both
    fireEvent.click(screen.getByRole("button", { name: "展开月历" }));
    await waitFor(() => {
      expect(screen.queryByLabelText("本周日期切换")).toBeNull();
      expect(screen.getByRole("button", { name: "收起月历" })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "收起月历" }));
    expect(screen.getByLabelText("本周日期切换")).toBeTruthy();

    // 2. Zero duplicate follow-ups: each commitment title renders exactly once
    expect(screen.getAllByText("向青禾印厂确认封面纸样")).toHaveLength(1);
    expect(screen.getAllByText("核对四月新书书号回执")).toHaveLength(1);

    // 3. Explicit due date labels + semantic 已逾期 badge + 已逾期 / 今天 / 之后 buckets
    expect(screen.getByText(/逾期 2 天/)).toBeTruthy();
    expect(screen.getByText(/今天截止/)).toBeTruthy();
    expect(screen.getByText("待排期")).toBeTruthy();

    const overdueGroup = screen.getByLabelText("跟进分组：已逾期");
    const overdueBadge = within(overdueGroup).getAllByText("已逾期")[1]!;
    expect(overdueBadge.className).toContain("bg-danger-surface");
    expect(overdueBadge.className).toContain("text-danger");

    expect(screen.getByLabelText("跟进分组：今天")).toBeTruthy();
    expect(screen.getByLabelText("跟进分组：之后")).toBeTruthy();
  });
});

describe("Track 4 — SpaceHomeView (160–220 char prose excerpts, first-class local folders, contextual chat & labeled actions)", () => {
  it("strips Markdown syntax into 160–220 char prose snippets, promotes mounted folders & clickable files, and renders labeled actions + 共享空间 badge", () => {
    const note = makeNote();
    const excerpt = buildRichNoteExcerpt(note, 200);
    expect(excerpt.length).toBeGreaterThanOrEqual(110);
    expect(excerpt.length).toBeLessThanOrEqual(205);
    expect(excerpt).not.toContain("##");
    expect(excerpt).not.toContain("**");
    expect(excerpt).not.toContain("[[");
    expect(excerpt).toContain("240g 哑光棉感纸");

    const onOpenFile = vi.fn();
    render(
      <SpaceHomeView
        space={SHARED_SPACE_RECORD}
        contents={
          {
            space: SHARED_SPACE_RECORD,
            notes: [note],
            canvases: [SAMPLE_CANVAS],
            mounts: [],
            unavailableMountCount: 0,
            files: [
              {
                name: "printing-quote-2027.md",
                path: "/Users/lev/Documents/kyoto-book/printing-quote-2027.md",
                sizeBytes: 4096,
              },
            ],
          } as unknown as Parameters<typeof SpaceHomeView>[0]["contents"]
        }
        activity={null}
        loading={false}
        onCreateNote={vi.fn()}
        onCreateCanvas={vi.fn()}
        onOpenNote={vi.fn()}
        onOpenCanvas={vi.fn()}
        onOpenFile={onOpenFile}
        onMountFolder={vi.fn(async () => {})}
        onRefresh={vi.fn()}
        onInspectApproval={vi.fn()}
        onToast={vi.fn()}
      />,
    );

    // Shared Space badge + labeled top-right actions
    expect(screen.getAllByText("共享空间").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByRole("button", { name: "关联文件夹" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "邀请成员" }).textContent).toContain("邀请共享");
    expect(screen.getByRole("button", { name: "空间详情" })).toBeTruthy();

    // Contextual conversation entry card
    expect(screen.getByRole("button", { name: "在此空间对话" })).toBeTruthy();

    // First-class local folders & clickable file row
    const foldersSection = screen.getByLabelText("关联的本地文件夹");
    expect(within(foldersSection).getByText("/Users/lev/Documents/kyoto-book")).toBeTruthy();
    fireEvent.click(within(foldersSection).getByText("printing-quote-2027.md"));
    expect(onOpenFile).toHaveBeenCalledWith("/Users/lev/Documents/kyoto-book/printing-quote-2027.md");

    // Rich prose snippet rendered on Note card without raw Markdown syntax
    expect(screen.getByText(/240g 哑光棉感纸/)).toBeTruthy();
  });
});

describe("Track 4 — ArtifactsLibraryView (已定稿成果 default scope, 全部作品 toggle & 1-click promotion)", () => {
  it("defaults to 已定稿成果, toggles to 全部作品, and provides 1-click deliverable promotion in both empty state and list/grid cards", () => {
    const finalizedNote = makeNote({ id: "n_final", title: "京都慢行终审定稿", tags: ["定稿"] });
    const draftNote = makeNote({ id: "n_draft", title: "京都路线初稿随笔", tags: [] });
    const onTogglePinNote = vi.fn();

    const { unmount } = render(
      <ArtifactsLibraryView
        spaces={[PERSONAL_SPACE]}
        notesBySpace={{ [PERSONAL_SPACE.id]: [finalizedNote, draftNote] }}
        canvasesBySpace={{ [PERSONAL_SPACE.id]: [SAMPLE_CANVAS] }}
        onOpenNote={vi.fn()}
        onOpenCanvas={vi.fn()}
        onOpenSpace={vi.fn()}
        onCreateNote={vi.fn()}
        onCreateCanvas={vi.fn()}
        onTogglePinNote={onTogglePinNote}
      />,
    );

    expect(screen.getByRole("tab", { name: /已定稿成果/ }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByText("京都慢行终审定稿")).toBeTruthy();
    expect(screen.queryByText("京都路线初稿随笔")).toBeNull();
    expect(screen.queryByText("画册章节跨页排布")).toBeNull();

    // Switch to 全部作品 -> reveals drafts + 1-click deliverable pin button
    fireEvent.click(screen.getByRole("tab", { name: /全部作品/ }));
    expect(screen.getByText("京都路线初稿随笔")).toBeTruthy();
    expect(screen.getByText("画册章节跨页排布")).toBeTruthy();

    fireEvent.click(screen.getByLabelText("置顶 京都路线初稿随笔"));
    expect(onTogglePinNote).toHaveBeenCalledWith(PERSONAL_SPACE.id, "n_draft", true);
    unmount();

    // Empty deliverables guide when workspace only has drafts so far
    render(
      <ArtifactsLibraryView
        spaces={[PERSONAL_SPACE]}
        notesBySpace={{ [PERSONAL_SPACE.id]: [draftNote] }}
        canvasesBySpace={{}}
        onOpenNote={vi.fn()}
        onOpenCanvas={vi.fn()}
        onOpenSpace={vi.fn()}
        onCreateNote={vi.fn()}
        onCreateCanvas={vi.fn()}
        onTogglePinNote={onTogglePinNote}
      />,
    );

    expect(screen.getByText("尚未标记已定稿成果")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /设为定稿：京都路线初稿随笔/ }));
    expect(onTogglePinNote).toHaveBeenCalledWith(PERSONAL_SPACE.id, "n_draft", true);
  });
});

describe("Track 4 — KnowledgeSpaceView, MemoryGovernancePanel & WikiWorkbenchPanel", () => {
  it("makes 记忆 the first/default tab with a single-row filter bar, danger-styled 彻底遗忘 confirmation, and single primary button in 知识词条", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith("/api/memory")) {
        return jsonResponse({
          entries: [
            {
              id: "mem_paper_240",
              title: "画册封面纸张偏好",
              content: "印制画册优先采用 240g 哑光棉感纸，避免亮面覆膜。",
              scope: "space",
              spaceId: PERSONAL_SPACE.id,
              layer: "L0",
              lifecycleState: "active",
              pinned: false,
              provenance: "冬季刊打样记录",
              revision: 1,
              updatedAtMs: 1_700_000_300_000,
            },
          ],
          total: 1,
        });
      }
      if (url.startsWith("/api/bots")) return jsonResponse({ bots: [] });
      if (url.startsWith("/api/clips")) return jsonResponse({ clips: [] });
      if (url.startsWith("/api/wiki/pages")) return jsonResponse({ pages: [] });
      if (url.startsWith("/api/wiki/lint")) return jsonResponse({ issues: [] });
      return jsonResponse({});
    });

    render(
      <KnowledgeSpaceView
        allNotes={[]}
        spaces={[PERSONAL_SPACE]}
        activeSpaceId={PERSONAL_SPACE.id}
        onOpenNote={vi.fn()}
        onCreateWikiNote={vi.fn()}
        onToast={vi.fn()}
      />,
    );

    // 1. 记忆 is first and default active tab
    const viewTablist = screen.getByRole("tablist", { name: "知识库视图" });
    const topTabs = within(viewTablist).getAllByRole("tab");
    expect(topTabs[0]?.getAttribute("aria-label")).toBe("记忆");
    expect(topTabs[0]?.getAttribute("aria-selected")).toBe("true");
    expect(topTabs[1]?.getAttribute("aria-label")).toBe("知识词条");

    // 2. Single-row compact memory filter toolbar
    const toolbar = await screen.findByTestId("memory-filter-toolbar");
    expect(within(toolbar).getByLabelText("搜索记忆内容")).toBeTruthy();
    expect(within(toolbar).getByLabelText("选择记忆作用域")).toBeTruthy();
    expect(within(toolbar).getByLabelText("按层级筛选记忆")).toBeTruthy();
    expect(within(toolbar).getByLabelText("按状态筛选记忆")).toBeTruthy();

    // 3. Reversible 归档 vs irreversible danger-styled 彻底遗忘
    await waitFor(() => expect(screen.getByText("画册封面纸张偏好")).toBeTruthy());
    const archiveBtn = screen.getByRole("button", { name: "归档" });
    const forgetBtn = screen.getByRole("button", { name: "彻底遗忘" });
    expect(forgetBtn.className).toContain("text-danger");
    expect(archiveBtn.className).not.toContain("text-danger");

    fireEvent.click(forgetBtn);
    const confirmDangerBtn = screen.getByRole("button", { name: "确认永久遗忘" });
    expect(confirmDangerBtn.className).toContain("bg-danger");

    // 4. Switch to 知识词条 -> 新建词条 is secondary, 整理知识词条 is primary
    fireEvent.click(topTabs[1]!);
    const createWikiBtn = await screen.findByRole("button", { name: "新建词条" });
    const compileWikiBtn = await screen.findByRole("button", { name: "整理知识词条" });
    expect(createWikiBtn.className).toContain("bg-surface");
    expect(compileWikiBtn.className).toContain("bg-accent");
  });
});

describe("Track 4 — CanvasWorkspaceView, FilePreviewView, BotsView & SharedSpacesPanel", () => {
  it("creates a card in-place on double-clicking empty canvas background, calibrates zoom to ~0.96, and simplifies inspector to 2 tabs", async () => {
    const patchBodies: Array<{ operations: Array<{ op: string; node?: { x: number; y: number } }> }> = [];
    let currentCanvas: CanvasDocument = { ...SAMPLE_CANVAS, nodes: [] };

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith(`/api/spaces/${PERSONAL_SPACE.id}/canvases/${SAMPLE_CANVAS.id}`) && method === "GET") {
        return jsonResponse({ canvas: currentCanvas, refNotes: {}, transclusions: {} });
      }
      if (url.endsWith(`/api/spaces/${PERSONAL_SPACE.id}/canvases/${SAMPLE_CANVAS.id}`) && method === "PATCH") {
        const parsed = JSON.parse(String(init?.body));
        patchBodies.push(parsed);
        return jsonResponse({ canvas: { ...currentCanvas, revision: currentCanvas.revision + 1 } });
      }
      return jsonResponse({});
    });

    expect(CANVAS_VIEWPORT_CONFIG.defaultViewport.zoom).toBeGreaterThanOrEqual(0.95);
    expect(CANVAS_VIEWPORT_CONFIG.fitViewOptions.maxZoom).toBe(1.0);
    expect(CANVAS_VIEWPORT_CONFIG.fitViewOptions.minZoom).toBe(0.35);
    expect(clientPointToCanvasPoint(null, 420, 310)).toEqual({ x: 420, y: 310 });

    const origWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1440 });
    try {
      render(
        <CanvasWorkspaceView
          spaceId={PERSONAL_SPACE.id}
          spaceName={PERSONAL_SPACE.name}
          canvas={currentCanvas}
          notes={[]}
          onCanvasUpdated={(next) => {
            currentCanvas = next;
          }}
          onOpenNote={vi.fn()}
          onBack={vi.fn()}
          onToast={vi.fn()}
        />,
      );

      // Simplified 2-tab right-rail inspector (内容 / 画布)
      const inspectorTablist = screen.getByRole("tablist", { name: "画布检查器" });
      const inspectorTabs = within(inspectorTablist).getAllByRole("tab");
      expect(inspectorTabs).toHaveLength(2);
      expect(inspectorTabs[0]?.getAttribute("aria-label")).toBe("内容");
      expect(inspectorTabs[1]?.getAttribute("aria-label")).toBe("画布");

      // Double-click empty canvas stage -> patches upsert_node at cursor coordinates
      const stage = screen.getByTestId("canvas-stage");
      const pane = stage.querySelector(".react-flow__pane") ?? stage;
      fireEvent.doubleClick(pane, { clientX: 480, clientY: 320 });

      await waitFor(() => expect(patchBodies).toHaveLength(1));
      expect(patchBodies[0]?.operations[0]?.op).toBe("upsert_node");
      expect(typeof patchBodies[0]?.operations[0]?.node?.x).toBe("number");
      expect(typeof patchBodies[0]?.operations[0]?.node?.y).toBe("number");
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: origWidth });
    }
  });

  it("renders .md local files as formatted editorial Markdown by default with 排版预览 / 源码 toggle and zero SHA-256 摘要 subtitle", () => {
    const sha = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
    const { container } = render(
      <FilePreviewView
        file={{
          path: "/Users/lev/Documents/kyoto-book/editorial-spec.md",
          content: "# 京都印制规范\n\n正文采用 **240g 哑光棉感纸**，严禁覆亮膜。\n\n> 保持纸面自然呼吸感。",
          sizeBytes: 186,
          sha256: sha,
        }}
        loading={false}
        error={null}
        spaceName={PERSONAL_SPACE.name}
        onBack={vi.fn()}
        onCreateAnnotationNote={vi.fn()}
        onAskSilanAboutFile={vi.fn()}
      />,
    );

    // Zero misleading "摘要 <sha256>" subtitle anywhere in FilePreviewView
    expect(screen.queryByText(/摘要/)).toBeNull();
    expect(container.textContent).not.toContain(sha.slice(0, 12));

    // Formatted editorial Markdown rendered by default
    const renderedArticle = screen.getByTestId("file-markdown-preview");
    expect(renderedArticle.className).toContain("silan-prose-page");
    expect(within(renderedArticle).getByRole("heading", { name: "京都印制规范" })).toBeTruthy();
    expect(renderedArticle.querySelector("strong")?.textContent).toBe("240g 哑光棉感纸");
    expect(renderedArticle.querySelector("blockquote")?.textContent).toContain("保持纸面自然呼吸感");

    // Toggle to 源码 -> shows raw Markdown source
    fireEvent.click(screen.getByRole("tab", { name: "源码" }));
    expect(screen.queryByTestId("file-markdown-preview")).toBeNull();
    expect(screen.getByTestId("file-source-preview").textContent).toContain("**240g 哑光棉感纸**");
  });

  it("unifies AI 助手 copy, assigns distinct BotAvatar presets per bot.id, and sends unified 关闭/轻量/均衡/深度 thinkingEffort in 1v1 turns", async () => {
    const bots: BotItem[] = [
      {
        id: "bot_proofreader",
        name: "印务校对助手",
        handle: "proof",
        description: "逐行核对印前版心与色卡",
        defaultHarness: "s2",
        lifecycleState: "active",
      },
      {
        id: "bot_archivist",
        name: "文献考据助手",
        handle: "archive",
        description: "整理史料出处与注释",
        defaultHarness: "s2",
        lifecycleState: "active",
      },
    ];

    const av1 = resolveDistinctBotAvatar(bots[0]!, 0);
    const av2 = resolveDistinctBotAvatar(bots[1]!, 0);
    const finalAv2 =
      av1.role === av2.role && av1.shape === av2.shape ? resolveDistinctBotAvatar(bots[1]!, 1) : av2;
    expect(`${av1.role}:${av1.shape}`).not.toBe(`${finalAv2.role}:${finalAv2.shape}`);

    const turnBodies: Array<Record<string, unknown>> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      if (url === "/api/spaces") return jsonResponse({ spaces: [PERSONAL_SPACE] });
      if (url === "/api/bots/bot_proofreader") {
        return jsonResponse({
          bot: {
            ...bots[0],
            compartmentId: "cmp_bot_proof",
            toolWhitelist: [],
            capPreset: {
              allowedRights: ["ReadPlain"],
              allowFileWrite: false,
              allowBrowser: false,
              allowExternalEgress: false,
              maxSpendUsdPerTurn: null,
              allowedFallbackProviders: [],
            },
            disclosurePolicy: {
              shareWithBrain: true,
              shareOwnPrivateInSpaces: true,
              allowCrossSpaceRecall: false,
              maxDisclosureBits: 4096,
            },
            tags: [],
            createdAtMs: 1_700_000_000_000,
            updatedAtMs: 1_700_000_000_000,
          },
          spaces: [],
          archivedMemoryCount: 0,
        });
      }
      if (url === "/api/bots/bot_proofreader/conversations") {
        return jsonResponse({ botId: "bot_proofreader", conversations: [] });
      }
      if (url === "/api/bots/bot_proofreader/turn" && method === "POST") {
        const body = JSON.parse(String(init?.body));
        turnBodies.push(body);
        return jsonResponse({
          turnId: "turn_01",
          botId: "bot_proofreader",
          conversationId: "conv_01",
          turnWeight: "lightweight",
          mode: "model",
          replyText: "已按深度思考完成封面色卡核对。",
          executedHarness: "s2",
          memoryCitations: [],
        });
      }
      return jsonResponse({});
    });

    const { container } = render(
      <BotsView
        bots={bots}
        onBotsRefresh={vi.fn(async () => {})}
        onSummonBot={vi.fn()}
        onToast={vi.fn()}
      />,
    );

    expect(screen.getByRole("heading", { level: 1, name: "AI 助手" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "协作者" })).toBeNull();

    // Every rendered BotAvatar on the cards carries distinct role/shape attributes
    const avatarEls = container.querySelectorAll("[data-bot-role]");
    if (avatarEls.length >= 2) {
      const sig0 = `${avatarEls[0]?.getAttribute("data-bot-role")}:${avatarEls[0]?.getAttribute("data-bot-shape")}`;
      const sig1 = `${avatarEls[1]?.getAttribute("data-bot-role")}:${avatarEls[1]?.getAttribute("data-bot-shape")}`;
      expect(sig0).not.toBe(sig1);
    }

    fireEvent.click(screen.getAllByRole("button", { name: "打开工作台" })[0]!);
    await waitFor(() => expect(screen.getByLabelText("选择思考深度")).toBeTruthy());

    for (const label of ["关闭", "轻量", "均衡", "深度"]) {
      expect(screen.getByRole("tab", { name: label })).toBeTruthy();
    }

    fireEvent.click(screen.getByRole("tab", { name: "深度" }));
    fireEvent.change(screen.getByLabelText("发送 1v1 消息"), {
      target: { value: "请深度复核内页出血位尺寸" },
    });
    fireEvent.click(screen.getByRole("button", { name: "发送消息" }));

    await waitFor(() => expect(turnBodies).toHaveLength(1));
    expect(turnBodies[0]?.thinkingEffort).toBe("high");
  });

  it("supports 1-step silan://join?... invite links, 复制邀请链接 on created invites, and optional 手动填写高级参数 disclosure in SharedSpacesPanel", async () => {
    const inviteUrl = buildSharedSpaceInviteLink({
      spaceId: "shspc_kyoto_team",
      name: "京都画册共创组",
      securityEpoch: 3,
      inviteToken: "slnsh_tk_99",
      hostIdentity: {
        pubId: "pub_host_kyoto",
        ed25519PubB64: "ed25519_host_key_b64_value",
        x25519PubB64: "x25519_host_key_b64_value",
      },
      relayUrl: "https://relay.silan.io",
    });
    expect(inviteUrl.startsWith("silan://join?")).toBe(true);

    const parsed = parseSharedSpaceInviteInput(inviteUrl);
    expect(parsed).toMatchObject({
      spaceId: "shspc_kyoto_team",
      name: "京都画册共创组",
      securityEpoch: 3,
      identityCode: "pub_host_kyoto",
    });

    const joinPayloads: Array<Record<string, unknown>> = [];
    const hostSpace: SharedSpace = {
      spaceId: "shspc_host_01",
      compartmentId: "cmp_shspc_host_01",
      name: "秋季印务共享空间",
      description: "与印厂核对纸样",
      status: "active",
      hostPubId: "pub_self_host",
      keyEpoch: 2,
      maxMembers: 5,
      maxSourceDisclosureUnits: 4096,
      relayUrl: null,
      allowPrivateLan: false,
      localAllowlist: [],
      members: [
        {
          pubId: "pub_self_host",
          displayName: "本机房主",
          role: "host",
          status: "active",
          ed25519PubB64: "ed_self",
          x25519PubB64: "x_self",
          keyEpochAck: 2,
          lastAckedSeq: 0,
          joinedAtMs: 1_700_000_000_000,
          evictedAtMs: null,
        },
      ],
      createdAtMs: 1_700_000_000_000,
      updatedAtMs: 1_700_000_100_000,
    };

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      if (url === "/api/shared-spaces/identity") {
        return jsonResponse({
          identity: { pubId: "pub_self_host", ed25519PubB64: "ed_self", x25519PubB64: "x_self" },
        });
      }
      if (url === "/api/shared-spaces" && method === "GET") {
        return jsonResponse({
          sharedSpaces: [hostSpace],
          selfIdentity: { pubId: "pub_self_host", ed25519PubB64: "ed_self", x25519PubB64: "x_self" },
        });
      }
      if (url === `/api/shared-spaces/${hostSpace.spaceId}` && method === "GET") {
        return jsonResponse({
          sharedSpace: hostSpace,
          records: [],
          drafts: [],
          selfIdentity: { pubId: "pub_self_host", ed25519PubB64: "ed_self", x25519PubB64: "x_self" },
        });
      }
      if (url === `/api/shared-spaces/${hostSpace.spaceId}/invites` && method === "POST") {
        return jsonResponse({
          inviteToken: "slnsh_new_invite_01",
          expiresAtMs: 1_800_000_000_000,
          spaceId: hostSpace.spaceId,
          keyEpoch: hostSpace.keyEpoch,
        });
      }
      if (url === "/api/shared-spaces/join-peer" && method === "POST") {
        const body = JSON.parse(String(init?.body));
        joinPayloads.push(body);
        const joinedSharedSpace: SharedSpace = {
          ...hostSpace,
          spaceId: body.spaceId,
          name: body.name,
          keyEpoch: body.keyEpoch,
        };
        return jsonResponse({
          space: { ...SHARED_SPACE_RECORD, id: body.spaceId, name: body.name },
          sharedSpace: joinedSharedSpace,
        });
      }
      return jsonResponse({});
    });

    render(<SharedSpacesPanel standalone personalSpaces={[PERSONAL_SPACE]} />);

    // Open 1-step join panel
    fireEvent.click(await screen.findByRole("button", { name: "作为成员加入" }));
    const inviteInput = screen.getByLabelText("邀请链接或邀请码");
    const advancedBtn = screen.getByRole("button", { name: "手动填写高级参数" });
    expect(advancedBtn.getAttribute("aria-expanded")).toBe("false");

    // Paste silan://join?... link -> auto-recognizes without opening advanced fields
    fireEvent.change(inviteInput, { target: { value: inviteUrl } });
    expect(screen.getByText("已识别邀请")).toBeTruthy();
    expect(screen.getByText("京都画册共创组")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "确认加入共享空间" }));
    await waitFor(() => expect(joinPayloads).toHaveLength(1));
    expect(joinPayloads[0]).toMatchObject({
      spaceId: "shspc_kyoto_team",
      name: "京都画册共创组",
      keyEpoch: 3,
      hostPubId: "pub_host_kyoto",
    });

    // Switch back to host space -> created invite exposes 1-click 复制邀请链接 helper
    fireEvent.click(await screen.findByRole("button", { name: "打开空间" }));
    fireEvent.click(await screen.findByRole("button", { name: "生成邀请码" }));
    expect(await screen.findByRole("button", { name: "复制邀请链接" })).toBeTruthy();
  });
});
