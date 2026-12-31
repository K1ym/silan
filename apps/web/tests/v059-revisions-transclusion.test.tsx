import { cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ApplyCanvasPatchHttpBodySchema, PatchNoteBlockBodySchema, RestoreNoteRevisionBodySchema,
  type CanvasBlockTransclusion, type CanvasDocument, type NoteBlock, type NoteDocument,
  type NoteRevisionSummary,
} from "@silan/contracts";
import {
  TRANSCLUSION_SYNC_EVENT, buildCiteNoteUpsertOp, shouldReloadCanvasForTransclusionSync,
  toInfiniteNode, type TransclusionSyncEventDetail,
} from "../src/lib/canvas-adapter.ts";
import { daemonBlocksToPaper, extractNoteSnippet } from "../src/lib/note-ops.ts";
import { useWorkspaceRealtime } from "../src/hooks/useWorkspaceRealtime.ts";
import {
  SilanApiError, isHumanBlockProtectedError, noteRevisionsApi,
  patchNoteBlock as patchNoteBlockFromApi,
} from "../src/transport/api.ts";
import {
  extractTransclusionConflict, patchCanvasNodeTransclusion, sanitizeCanvasNodeInput,
  sanitizeCanvasPatchOperation,
} from "../src/transport/canvas-api.ts";
import {
  getNoteRevision, listNoteBlockReferences, listNoteRevisions, patchNoteBlock, restoreNoteRevision,
} from "../src/transport/note-revisions-api.ts";
import { CanvasInspectorPanel } from "../src/views/CanvasInspectorPanel.tsx";
import { CanvasWorkspaceView } from "../src/views/CanvasWorkspaceView.tsx";
import { NoteRevisionsPanel } from "../src/views/NoteRevisionsPanel.tsx";
import { PaperStudioView } from "../src/views/PaperStudioView.tsx";

beforeEach(() => {
  if (typeof globalThis.ResizeObserver === "undefined") {
    globalThis.ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function makeBlock(overrides: Partial<NoteBlock> & { id: string; content: string; position: number }): NoteBlock {
  const author = overrides.author ?? "user";
  return {
    noteId: "note_1", sectionId: null, kind: "paragraph", headingLevel: null,
    contentHash: "a1b2c3d4e5f60718", author,
    attribution: {
      author, actorId: author === "user" ? "human:owner" : "silan:brain",
      createdAtMs: 1_700_000_000_000, updatedAtMs: 1_700_000_100_000, revision: 2,
    },
    ...overrides,
  };
}

function makeNote(overrides?: Partial<NoteDocument>): NoteDocument {
  return {
    id: "note_1", spaceId: "sp_1", compartmentId: "cmp_sp_1", title: "春季出版方案",
    revision: 3, sections: [], tags: ["print"],
    blocks: [
      makeBlock({ id: "blk_1", content: "首印数量暂定 1500 册", position: 0 }),
      makeBlock({ id: "blk_2", content: "封面采用 300g 哑粉纸", position: 1, author: "silan" }),
    ],
    createdAtMs: 1_700_000_000_000, updatedAtMs: 1_700_000_200_000,
    ...overrides,
  };
}

function makeRevSummary(revision: number, overrides?: Partial<NoteRevisionSummary>): NoteRevisionSummary {
  return {
    noteId: "note_1", spaceId: "sp_1", revision, title: "春季出版方案",
    author: "user", actorId: "human:owner", actorKind: "human", sourceKind: "edit",
    changeSummary: `版本 ${revision} 改动`, batchId: null, restoredFromRevision: null,
    blockCount: 2, createdAtMs: 1_700_000_000_000 + revision * 60_000,
    ...overrides,
  };
}

function makeCanvas(overrides?: Partial<CanvasDocument>): CanvasDocument {
  return {
    id: "cv_1", spaceId: "sp_1", compartmentId: "cmp_sp_1", title: "出版排期白板",
    kind: "freeform", revision: 2, tags: [], edges: [],
    nodes: [
      {
        id: "node_live", type: "text", x: 40, y: 40, width: 340, height: 240,
        text: "首印数量暂定 1500 册",
        silan: { refNoteId: "note_1", refBlockId: "blk_1", author: "user", nodeRevision: 1 },
      },
      {
        id: "node_denied", type: "text", x: 420, y: 40, width: 300, height: 180,
        text: "私密段落",
        silan: { refNoteId: "note_secret", refBlockId: "blk_secret", author: "user", nodeRevision: 1 },
      },
      {
        id: "node_missing", type: "text", x: 40, y: 320, width: 300, height: 180,
        text: "已删段落",
        silan: { refNoteId: "note_1", refBlockId: "blk_deleted", author: "user", nodeRevision: 1 },
      },
    ],
    createdAtMs: 1_700_000_000_000, updatedAtMs: 1_700_000_200_000,
    ...overrides,
  };
}

describe("v0.5.9 transport & canvas-adapter contracts", () => {
  it("preserves refBlockId with refNoteId, strips forged authorship, and drops orphan refBlockId", () => {
    const clean = sanitizeCanvasNodeInput({
      id: "node_tr", type: "text", x: 10, y: 20, width: 320, height: 200, text: "live",
      author: "user", actorId: "human:spoof",
      silan: { refNoteId: "note_1", refBlockId: "blk_2", author: "silan", actorId: "silan:spoof", nodeRevision: 9 },
    });
    expect(clean.silan).toEqual({ refNoteId: "note_1", refBlockId: "blk_2" });
    expect("author" in clean).toBe(false);

    const orphan = sanitizeCanvasNodeInput({
      id: "node_orphan", type: "text", x: 0, y: 0, width: 240, height: 120, text: "no note",
      silan: { refBlockId: "blk_only", nodeRevision: 1 },
    });
    expect(orphan.silan).toBeUndefined();

    const op = sanitizeCanvasPatchOperation({
      op: "upsert_node",
      node: {
        id: "node_tr", type: "text", x: 10, y: 20, width: 320, height: 200, text: "live",
        silan: { refNoteId: "note_1", refBlockId: "blk_2", author: "user", nodeRevision: 4 },
      },
    });
    expect(ApplyCanvasPatchHttpBodySchema.safeParse({ baseRevision: 1, operations: [op] }).success).toBe(true);
  });

  it("wires note-revisions-api & patchCanvasNodeTransclusion with strict schema compliance & 409 currentBlock", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    fetchSpy.mockResolvedValueOnce(jsonResponse({
      noteId: "note_1", spaceId: "sp_1", currentRevision: 3, revisions: [], nextBeforeRevision: 2, hasMore: true,
    }));
    const listRes = await listNoteRevisions("sp_1", "note_1", { limit: 10, beforeRevision: 3 });
    expect(fetchSpy.mock.calls[0]?.[0]).toBe("/api/spaces/sp_1/notes/note_1/revisions?limit=10&beforeRevision=3");
    expect(listRes.hasMore).toBe(true);

    fetchSpy.mockResolvedValueOnce(jsonResponse({
      revision: { ...makeRevSummary(1), tags: [], blocks: [] }, diff: null,
    }));
    await getNoteRevision("sp_1", "note_1", 1, { compareTo: 3 });
    expect(fetchSpy.mock.calls[1]?.[0]).toBe("/api/spaces/sp_1/notes/note_1/revisions/1?compareTo=3");

    fetchSpy.mockResolvedValueOnce(jsonResponse({
      note: makeNote({ revision: 4 }), restoredFromRevision: 1, revision: makeRevSummary(4, { sourceKind: "restore", restoredFromRevision: 1 }),
    }));
    await restoreNoteRevision("sp_1", "note_1", 1, {
      baseRevision: 3, changeSummary: "回退至初版",
      ...({ author: "user", actorId: "spoof" } as Record<string, unknown>),
    } as { baseRevision: number; changeSummary?: string });
    const restoreBody = JSON.parse(String(fetchSpy.mock.calls[2]?.[1]?.body)) as Record<string, unknown>;
    expect(RestoreNoteRevisionBodySchema.safeParse(restoreBody).success).toBe(true);
    expect("author" in restoreBody).toBe(false);

    fetchSpy.mockResolvedValueOnce(jsonResponse({ noteId: "note_1", blockId: "blk_1", spaceId: "sp_1", references: [] }));
    await listNoteBlockReferences("sp_1", "note_1", "blk_1");
    expect(fetchSpy.mock.calls[3]?.[0]).toBe("/api/spaces/sp_1/notes/note_1/blocks/blk_1/references");

    await expect(patchNoteBlock("sp_1", "note_1", "blk_1", { content: "x" })).rejects.toMatchObject({
      status: 400, code: "missing_base_revision",
    });

    const serverCurrentBlock = makeBlock({
      id: "blk_1", content: "其他人刚改成了 2000 册", position: 0,
      attribution: { author: "user", actorId: "human:owner", createdAtMs: 1_700_000_000_000, updatedAtMs: 1_700_000_500_000, revision: 4 },
    });
    fetchSpy.mockResolvedValueOnce(jsonResponse({
      error: "BlockRevisionConflict", code: "revision_conflict", noteId: "note_1", blockId: "blk_1",
      expectedRevision: 3, actualRevision: 5, expectedBlockRevision: 2, actualBlockRevision: 4,
      currentBlock: serverCurrentBlock, conflicts: [],
    }, 409));

    let caught: unknown;
    try {
      await patchCanvasNodeTransclusion("sp_1", "cv_1", "node_live", { baseBlockRevision: 2, baseNoteRevision: 3, content: "本地拟改为 1800 册" });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(SilanApiError);
    expect(extractTransclusionConflict(caught)).toMatchObject({
      code: "revision_conflict", actualRevision: 5, actualBlockRevision: 4,
      currentBlock: { id: "blk_1", content: "其他人刚改成了 2000 册" },
    });
    expect(PatchNoteBlockBodySchema.safeParse(JSON.parse(String(fetchSpy.mock.calls[4]?.[1]?.body))).success).toBe(true);
  });

  it("forwards refBlockId & resolved/degraded transclusions through canvas-adapter", () => {
    const note = makeNote();
    const op = buildCiteNoteUpsertOp(0, note, note.blocks[1]);
    expect(op.op === "upsert_node" && op.node.type === "text" && op.node.silan).toEqual({
      refNoteId: "note_1", refBlockId: "blk_2",
    });

    const canvas = makeCanvas();
    const transclusions: Record<string, CanvasBlockTransclusion> = {
      node_live: {
        nodeId: "node_live", refNoteId: "note_1", refBlockId: "blk_1", status: "resolved",
        noteSpaceId: "sp_1", noteTitle: "春季出版方案", noteRevision: 3, blockId: "blk_1",
        kind: "paragraph", headingLevel: null, content: "服务端最新首印数量：1600 册",
        contentHash: "a1b2c3d4e5f60718", author: "silan", actorId: "silan:brain",
        blockRevision: 2, updatedAtMs: 1_700_000_250_000,
      },
      node_denied: { nodeId: "node_denied", refNoteId: "note_secret", refBlockId: "blk_secret", status: "access_denied" },
    };
    const resolved = toInfiniteNode(canvas.nodes[0]!, new Map([[note.id, note]]), {}, transclusions);
    expect(resolved.data?.refBlockId).toBe("blk_1");
    expect(resolved.data?.body).toBe("服务端最新首印数量：1600 册");

    const denied = toInfiniteNode(canvas.nodes[1]!, new Map(), {}, transclusions);
    expect(denied.data?.transclusion?.status).toBe("access_denied");
    expect(denied.data?.body).toContain("没有读取该段落原文的权限");
  });

  it("extractNoteSnippet strips Markdown table pipes and divider syntax cleanly", () => {
    const tableSnippet = extractNoteSnippet(makeNote({
      blocks: [makeBlock({ id: "blk_tbl", kind: "table", position: 0, content: "| 物料项目 | 数量 | 单价 |\n| --- | :---: | ---: |\n| 封面哑粉纸 | 1500 | 22元 |" })],
    }));
    expect(tableSnippet).not.toContain("|");
    expect(tableSnippet).not.toContain("---");
    expect(tableSnippet).toContain("物料项目 · 数量 · 单价");
    expect(tableSnippet).toContain("封面哑粉纸 · 1500 · 22元");

    const inlineSnippet = extractNoteSnippet(makeNote({
      blocks: [makeBlock({ id: "blk_inline_tbl", kind: "paragraph", position: 0, content: "| 物料项目 | --- | 预算合计 |" })],
    }));
    expect(inlineSnippet).toBe("物料项目 · 预算合计");
  });
});

describe("NoteRevisionsPanel & PaperStudioView history tab", () => {
  it("loads paginated timeline, renders structured diff, restores with optimistic lock, and lists block canvas references", async () => {
    const note = makeNote();
    const onNoteRestored = vi.fn();
    const onOpenCanvas = vi.fn();
    const onToast = vi.fn();
    const restoredNote = makeNote({ revision: 4, title: "春季出版方案（初稿）" });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.includes("/revisions?limit=20&beforeRevision=2")) {
        return jsonResponse({
          noteId: "note_1", spaceId: "sp_1", currentRevision: 3, nextBeforeRevision: null, hasMore: false,
          revisions: [makeRevSummary(1, { title: "春季出版方案（初稿）", sourceKind: "create", changeSummary: "Created note", blockCount: 1 })],
        });
      }
      if (url.includes("/notes/note_1/revisions?")) {
        return jsonResponse({
          noteId: "note_1", spaceId: "sp_1", currentRevision: 3, nextBeforeRevision: 2, hasMore: true,
          revisions: [
            makeRevSummary(3, { author: "silan", actorKind: "assistant", sourceKind: "block_transclusion_edit", changeSummary: "画布同步修改印数" }),
            makeRevSummary(2, { changeSummary: "补充纸张克重" }),
          ],
        });
      }
      if (url.includes("/notes/note_1/revisions/1?compareTo=3")) {
        return jsonResponse({
          revision: { ...makeRevSummary(1, { title: "春季出版方案（初稿）", sourceKind: "create" }), tags: [], blocks: [] },
          diff: {
            fromRevision: 3, toRevision: 1, titleChanged: true, previousTitle: "春季出版方案", nextTitle: "春季出版方案（初稿）", tagsChanged: false,
            added: [{ blockId: "blk_old", position: 0, kind: "paragraph", headingLevel: null, content: "原始备忘段", author: "user" }],
            removed: [{ blockId: "blk_2", previousPosition: 1, kind: "paragraph", headingLevel: null, content: "封面采用 300g 哑粉纸", author: "silan" }],
            modified: [{
              blockId: "blk_1", previousPosition: 0, position: 0, previousKind: "paragraph", kind: "paragraph",
              previousHeadingLevel: null, headingLevel: null, previousContent: "首印数量暂定 1500 册", content: "首印数量暂定 1000 册",
              previousAuthor: "user", author: "user",
            }],
            moved: [{ blockId: "blk_move", fromPosition: 2, toPosition: 1, kind: "quote", content: "装帧参考要点" }],
          },
        });
      }
      if (url.endsWith("/notes/note_1/revisions/1/restore") && method === "POST") {
        expect(JSON.parse(String(init?.body))).toEqual({ baseRevision: 3, changeSummary: "回退印数方案" });
        return jsonResponse({
          note: restoredNote, restoredFromRevision: 1,
          revision: makeRevSummary(4, { sourceKind: "restore", restoredFromRevision: 1, changeSummary: "回退印数方案" }),
        });
      }
      if (url.includes("/notes/note_1/blocks/blk_1/references")) {
        return jsonResponse({
          noteId: "note_1", blockId: "blk_1", spaceId: "sp_1",
          references: [{
            canvasId: "cv_1", canvasTitle: "出版排期白板", spaceId: "sp_1", nodeId: "node_live",
            nodeType: "text", x: 40, y: 40, width: 340, height: 240, nodeRevision: 2, updatedAtMs: 1_700_000_250_000,
          }],
        });
      }
      return jsonResponse({});
    });

    render(
      <NoteRevisionsPanel
        spaceId="sp_1"
        note={note}
        onNoteRestored={onNoteRestored}
        onOpenCanvas={onOpenCanvas}
        onToast={onToast}
      />,
    );
    await waitFor(() => {
      expect(screen.getByText("画布同步修改印数")).toBeTruthy();
      expect(screen.getByText("出版排期白板")).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "出版排期白板" }));
    expect(onOpenCanvas).toHaveBeenCalledWith("sp_1", "cv_1");

    fireEvent.click(screen.getByRole("button", { name: "加载更早版本" }));
    await waitFor(() => expect(screen.getByText("创建了笔记")).toBeTruthy());

    fireEvent.click(screen.getByText("创建了笔记"));
    await waitFor(() => expect(screen.getByText("标题变化")).toBeTruthy());
    expect(screen.getByText("原始备忘段")).toBeTruthy();
    expect(screen.getByText("封面采用 300g 哑粉纸")).toBeTruthy();
    expect(screen.getByText(/位置调整 #3 → #2/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "复制修改段落 #1" }));
    expect(onToast).toHaveBeenCalledWith("已复制段落 #1");

    fireEvent.click(screen.getByRole("button", { name: "恢复到此版本" }));
    fireEvent.change(screen.getByLabelText("恢复说明"), { target: { value: "回退印数方案" } });
    fireEvent.click(screen.getByRole("button", { name: "确认恢复至 v1" }));

    await waitFor(() => expect(onNoteRestored).toHaveBeenCalledWith(restoredNote));
    expect(onToast).toHaveBeenCalledWith("已恢复到第 1 版（当前第 4 版）");
  });

  it("handles 409 RevisionConflict (with refresh recovery) and 403 HumanBlockProtected honestly", async () => {
    const note = makeNote();
    const onRefreshNote = vi.fn();
    let restoreAttempt = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.includes("/notes/note_1/revisions?")) {
        return jsonResponse({
          noteId: "note_1", spaceId: "sp_1", currentRevision: 3, nextBeforeRevision: null, hasMore: false,
          revisions: [makeRevSummary(2, { changeSummary: "第二次保存" })],
        });
      }
      if (url.includes("/notes/note_1/revisions/2?compareTo=3")) {
        return jsonResponse({
          revision: { ...makeRevSummary(2), tags: [], blocks: [] },
          diff: { fromRevision: 3, toRevision: 2, titleChanged: false, tagsChanged: false, added: [], removed: [], modified: [], moved: [] },
        });
      }
      if (url.endsWith("/notes/note_1/revisions/2/restore") && method === "POST") {
        restoreAttempt += 1;
        return restoreAttempt === 1
          ? jsonResponse({ error: "RevisionConflict", code: "revision_conflict", noteId: "note_1", expectedRevision: 3, actualRevision: 5, conflicts: [] }, 409)
          : jsonResponse({ error: "HumanBlockProtected", code: "human_block_protected", noteId: "note_1", blockId: "blk_1", attemptedBy: "silan", actualRevision: 3, conflicts: [] }, 403);
      }
      if (url.includes("/references")) return jsonResponse({ noteId: "note_1", blockId: "blk_1", spaceId: "sp_1", references: [] });
      return jsonResponse({});
    });

    render(<NoteRevisionsPanel spaceId="sp_1" note={note} onRefreshNote={onRefreshNote} />);
    await waitFor(() => expect(screen.getByText("第二次保存")).toBeTruthy());

    fireEvent.click(screen.getByText("第二次保存"));
    await waitFor(() => expect(screen.getByRole("button", { name: "恢复到此版本" })).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: "恢复到此版本" }));
    fireEvent.click(screen.getByRole("button", { name: "确认恢复至 v2" }));
    await waitFor(() => {
      expect(screen.getByText("版本已更新，请先刷新")).toBeTruthy();
      expect(screen.getByText(/第 5 版/)).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("button", { name: "刷新最新内容" }));
    await waitFor(() => expect(onRefreshNote).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole("button", { name: "恢复到此版本" }));
    fireEvent.click(screen.getByRole("button", { name: "确认恢复至 v2" }));
    await waitFor(() => expect(screen.getByText("受保护的人类手写段落")).toBeTruthy());
  });

  it("exposes the '历史' tab in PaperStudioView right rail", async () => {
    const note = makeNote();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/margin-notes")) return jsonResponse({ marginNotes: [] });
      if (url.includes("/revisions")) return jsonResponse({ noteId: note.id, spaceId: note.spaceId, currentRevision: 3, revisions: [], nextBeforeRevision: null, hasMore: false });
      if (url.includes("/references")) return jsonResponse({ noteId: note.id, blockId: "blk_1", spaceId: note.spaceId, references: [] });
      return jsonResponse({});
    });

    const origWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1440 });
    try {
      render(
        <PaperStudioView
          note={note} spaceName="春季画册" title={note.title} blocks={daemonBlocksToPaper(note.blocks)}
          saveState="saved" conflict={null} coverId="sainte-adresse"
          onChangeCover={vi.fn()} onTitleChange={vi.fn()} onChangeBlock={vi.fn()}
          onAddBlock={vi.fn()} onDeleteBlock={vi.fn()} onResolveConflict={vi.fn()}
          onAskSilanAboutBlock={vi.fn()} onBack={vi.fn()} onDeleteNote={vi.fn()} onToast={vi.fn()}
        />,
      );
      fireEvent.click(screen.getByRole("tab", { name: "历史" }));
      await waitFor(() => expect(screen.getByText("版本时间线")).toBeTruthy());
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: origWidth });
    }
  });
});

describe("CanvasWorkspaceView live block transclusion & Inspector block picker", () => {
  it("renders resolved/degraded transclusions, writes through in-place, recovers from 409 currentBlock, and syncs externally", async () => {
    const note = makeNote();
    let canvas = makeCanvas();
    const onCanvasUpdated = vi.fn((next: CanvasDocument) => { canvas = next; });
    let getCanvasCalls = 0;
    let patchAttempt = 0;

    const transclusionsPayload: Record<string, CanvasBlockTransclusion> = {
      node_live: {
        nodeId: "node_live", refNoteId: "note_1", refBlockId: "blk_1", status: "resolved",
        noteSpaceId: "sp_1", noteTitle: "春季出版方案", noteRevision: 3, blockId: "blk_1",
        kind: "paragraph", headingLevel: null, content: "首印数量暂定 1500 册",
        contentHash: "a1b2c3d4e5f60718", author: "silan", actorId: "silan:brain",
        blockRevision: 2, updatedAtMs: 1_700_000_200_000,
      },
      node_denied: { nodeId: "node_denied", refNoteId: "note_secret", refBlockId: "blk_secret", status: "access_denied" },
      node_missing: { nodeId: "node_missing", refNoteId: "note_1", refBlockId: "blk_deleted", status: "missing_block" },
    };

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith("/api/spaces/sp_1/canvases/cv_1") && method === "GET") {
        getCanvasCalls += 1;
        return jsonResponse({ canvas, refNotes: {}, transclusions: transclusionsPayload });
      }
      if (url.endsWith("/api/spaces/sp_1/canvases/cv_1/nodes/node_live/transclusion") && method === "PATCH") {
        patchAttempt += 1;
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        if (patchAttempt === 1) {
          expect(body).toEqual({ baseBlockRevision: 2, baseNoteRevision: 3, content: "首印数量上调至 2200 册" });
          return jsonResponse({
            error: "BlockRevisionConflict", code: "revision_conflict", noteId: "note_1", blockId: "blk_1",
            expectedRevision: 3, actualRevision: 4, expectedBlockRevision: 2, actualBlockRevision: 3,
            currentBlock: makeBlock({
              id: "blk_1", content: "另一张画布刚改为 2000 册", position: 0,
              attribution: { author: "user", actorId: "human:owner", createdAtMs: 1_700_000_000_000, updatedAtMs: 1_700_000_400_000, revision: 3 },
            }),
            conflicts: [],
          }, 409);
        }
        expect(body).toEqual({ baseBlockRevision: 3, baseNoteRevision: 4, content: "首印数量上调至 2200 册" });
        const updatedBlock = makeBlock({
          id: "blk_1", content: "首印数量上调至 2200 册", position: 0,
          attribution: { author: "user", actorId: "human:owner", createdAtMs: 1_700_000_000_000, updatedAtMs: 1_700_000_600_000, revision: 4 },
        });
        transclusionsPayload.node_live = {
          ...(transclusionsPayload.node_live as Extract<CanvasBlockTransclusion, { status: "resolved" }>),
          content: updatedBlock.content, noteRevision: 5, blockRevision: 4, author: "user",
        };
        return jsonResponse({
          note: makeNote({ revision: 5, blocks: [updatedBlock] }), block: updatedBlock,
          updatedBlockIds: ["blk_1"], affectedCanvasIds: ["cv_1", "cv_other"],
        });
      }
      return jsonResponse({});
    });

    const origWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1440 });
    try {
      render(
        <CanvasWorkspaceView
          spaceId="sp_1" spaceName="春季画册" canvas={canvas} notes={[note]}
          onCanvasUpdated={onCanvasUpdated} onOpenNote={vi.fn()} onBack={vi.fn()} onToast={vi.fn()}
        />,
      );
      await waitFor(() => {
        expect(screen.getByText("首印数量暂定 1500 册")).toBeTruthy();
        expect(screen.getAllByText("无权读取").length).toBeGreaterThan(0);
        expect(screen.getAllByText("段落已删除").length).toBeGreaterThan(0);
      });
      expect(screen.getByText("段落 v2")).toBeTruthy();

      fireEvent.click(screen.getByRole("button", { name: "编辑原文" }));
      const textarea = screen.getByLabelText("编辑引用段落原文");
      expect(textarea.closest(".nodrag.nowheel.nopan")).not.toBeNull();
      fireEvent.change(textarea, { target: { value: "首印数量上调至 2200 册" } });
      fireEvent.click(screen.getByRole("button", { name: "写回原段落" }));

      await waitFor(() => expect(screen.getByText("另一张画布刚改为 2000 册")).toBeTruthy());
      expect(screen.getByRole("button", { name: "采用最新原文" })).toBeTruthy();

      fireEvent.click(screen.getByRole("button", { name: "重试覆盖" }));
      await waitFor(() => {
        expect(screen.getByText("首印数量上调至 2200 册")).toBeTruthy();
        expect(screen.getByText("段落 v4")).toBeTruthy();
      });

      const callsBeforeSync = getCanvasCalls;
      window.dispatchEvent(new CustomEvent(TRANSCLUSION_SYNC_EVENT, {
        detail: { spaceId: "sp_1", noteId: "note_1", blockId: "blk_1", affectedCanvasIds: ["cv_1"] },
      }));
      await waitFor(() => expect(getCanvasCalls).toBeGreaterThan(callsBeforeSync));
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: origWidth });
    }
  });

  it("adopts server currentBlock cleanly when clicking '采用最新原文' after 409 conflict", async () => {
    const note = makeNote();
    const canvas = makeCanvas({ nodes: [makeCanvas().nodes[0]!] });
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith("/api/spaces/sp_1/canvases/cv_1") && method === "GET") {
        return jsonResponse({
          canvas,
          refNotes: {},
          transclusions: {
            node_live: {
              nodeId: "node_live", refNoteId: "note_1", refBlockId: "blk_1", status: "resolved",
              noteSpaceId: "sp_1", noteTitle: "春季出版方案", noteRevision: 3, blockId: "blk_1",
              kind: "paragraph", headingLevel: null, content: "旧原文 1500 册",
              contentHash: "a1b2c3d4e5f60718", author: "user", actorId: "human:owner",
              blockRevision: 2, updatedAtMs: 1_700_000_200_000,
            },
          },
        });
      }
      if (url.endsWith("/nodes/node_live/transclusion") && method === "PATCH") {
        return jsonResponse({
          error: "BlockRevisionConflict", code: "revision_conflict", noteId: "note_1", blockId: "blk_1",
          expectedRevision: 3, actualRevision: 6, expectedBlockRevision: 2, actualBlockRevision: 5,
          currentBlock: makeBlock({
            id: "blk_1", content: "权威服务端新原文 3000 册", position: 0,
            attribution: { author: "user", actorId: "human:owner", createdAtMs: 1_700_000_000_000, updatedAtMs: 1_700_000_900_000, revision: 5 },
          }),
          conflicts: [],
        }, 409);
      }
      return jsonResponse({});
    });

    const origWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1440 });
    try {
      render(
        <CanvasWorkspaceView
          spaceId="sp_1" spaceName="春季画册" canvas={canvas} notes={[note]}
          onCanvasUpdated={vi.fn()} onOpenNote={vi.fn()} onBack={vi.fn()} onToast={vi.fn()}
        />,
      );
      await waitFor(() => expect(screen.getByText("旧原文 1500 册")).toBeTruthy());
      fireEvent.click(screen.getByRole("button", { name: "编辑原文" }));
      fireEvent.change(screen.getByLabelText("编辑引用段落原文"), { target: { value: "本地草稿" } });
      fireEvent.click(screen.getByRole("button", { name: "写回原段落" }));

      await waitFor(() => expect(screen.getByText("权威服务端新原文 3000 册")).toBeTruthy());
      fireEvent.click(screen.getByRole("button", { name: "采用最新原文" }));

      await waitFor(() => {
        expect(screen.getByText("权威服务端新原文 3000 册")).toBeTruthy();
        expect(screen.getByText("段落 v5")).toBeTruthy();
      });
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: origWidth });
    }
  });

  it("fetches blocks on demand in CanvasInspectorPanel when citing a note with empty blocks summary", async () => {
    const emptySummaryNote = makeNote({ blocks: [] });
    const fullNote = makeNote();
    const onCiteNote = vi.fn().mockResolvedValue(undefined);
    let getNoteCalls = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/api/spaces/sp_1/notes/note_1")) {
        getNoteCalls += 1;
        return jsonResponse({ note: fullNote });
      }
      return jsonResponse({});
    });

    const origWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1440 });
    try {
      render(
        <CanvasInspectorPanel
          open onOpenChange={vi.fn()} canvas={makeCanvas({ nodes: [] })} infiniteNodes={[]}
          notes={[emptySummaryNote]} selectedNodeId={null} showGrid saving={false}
          onSelectNode={vi.fn()} onAddTextNode={vi.fn().mockResolvedValue(undefined)}
          onAddGroup={vi.fn().mockResolvedValue(undefined)} onCiteNote={onCiteNote}
          onDeleteNode={vi.fn()} onOpenNote={vi.fn()} onShowGridChange={vi.fn()}
          onExportCanvas={vi.fn().mockResolvedValue(undefined)} onDeleteCanvas={vi.fn().mockResolvedValue(undefined)}
        />,
      );

      await waitFor(() => expect(getNoteCalls).toBe(1));
      const scopeTrigger = screen.getByLabelText("选择引用范围或段落");
      await waitFor(() => expect((scopeTrigger as HTMLButtonElement).disabled).toBe(false));
      fireEvent.pointerDown(scopeTrigger);
      fireEvent.click(scopeTrigger);
      const option = await screen.findByRole("option", { name: /首印数量暂定 1500 册/ });
      fireEvent.pointerMove(option);
      fireEvent.pointerDown(option);
      fireEvent.pointerUp(option);
      fireEvent.click(option);

      const citeBtn = await screen.findByRole("button", { name: "嵌入实时段落卡片" });
      fireEvent.click(citeBtn);
      await waitFor(() => {
        expect(onCiteNote).toHaveBeenCalledWith(
          emptySummaryNote,
          expect.objectContaining({ id: "blk_1", content: "首印数量暂定 1500 册" }),
        );
      });
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: origWidth });
    }
  });

  it("selects node in CanvasInspectorPanel without navigating away, and opens note only via explicit button", async () => {
    const note = makeNote();
    const onSelectNode = vi.fn();
    const onOpenNote = vi.fn();
    const canvas = makeCanvas();
    const infiniteNodes = [toInfiniteNode(canvas.nodes[0]!, new Map([[note.id, note]]), {})];

    const origWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1440 });
    try {
      render(
        <CanvasInspectorPanel
          open onOpenChange={vi.fn()} canvas={canvas} infiniteNodes={infiniteNodes}
          notes={[note]} selectedNodeId={null} showGrid saving={false}
          onSelectNode={onSelectNode} onAddTextNode={vi.fn().mockResolvedValue(undefined)}
          onAddGroup={vi.fn().mockResolvedValue(undefined)} onCiteNote={vi.fn().mockResolvedValue(undefined)}
          onDeleteNode={vi.fn()} onOpenNote={onOpenNote} onShowGridChange={vi.fn()}
          onExportCanvas={vi.fn().mockResolvedValue(undefined)} onDeleteCanvas={vi.fn().mockResolvedValue(undefined)}
        />,
      );
      fireEvent.click(screen.getByRole("tab", { name: /节点/ }));
      fireEvent.click(screen.getByText("春季出版方案"));
      expect(onSelectNode).toHaveBeenCalledWith("node_live");
      expect(onOpenNote).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole("button", { name: "打开原稿" }));
      expect(onOpenNote).toHaveBeenCalledWith("note_1");
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: origWidth });
    }
  });

  it("supports inline editing of regular text cards on CanvasWorkspaceView", async () => {
    let canvas = makeCanvas({
      nodes: [
        { id: "node_plain", type: "text", x: 40, y: 40, width: 260, height: 160, text: "原始文字卡片" },
      ],
    });
    const patchCalls: unknown[] = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith("/api/spaces/sp_1/canvases/cv_1") && method === "GET") {
        return jsonResponse({ canvas, refNotes: {}, transclusions: {} });
      }
      if (url.endsWith("/api/spaces/sp_1/canvases/cv_1") && method === "PATCH") {
        const body = JSON.parse(String(init?.body)) as { operations: Array<{ node?: { text?: string } }> };
        patchCalls.push(body);
        canvas = {
          ...canvas,
          revision: canvas.revision + 1,
          nodes: [{ id: "node_plain", type: "text", x: 40, y: 40, width: 260, height: 160, text: body.operations[0]?.node?.text ?? "" }],
        };
        return jsonResponse({ canvas });
      }
      return jsonResponse({});
    });

    const origWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1440 });
    try {
      render(
        <CanvasWorkspaceView
          spaceId="sp_1" spaceName="春季画册" canvas={canvas} notes={[]}
          onCanvasUpdated={vi.fn()} onOpenNote={vi.fn()} onBack={vi.fn()} onToast={vi.fn()}
        />,
      );
      await waitFor(() => expect(screen.getByText("原始文字卡片")).toBeTruthy());
      fireEvent.click(screen.getByRole("button", { name: "编辑" }));
      fireEvent.change(screen.getByLabelText("编辑画布卡片文字"), { target: { value: "修改后的卡片文字" } });
      fireEvent.click(screen.getByRole("button", { name: "保存" }));
      await waitFor(() => expect(patchCalls).toHaveLength(1));
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: origWidth });
    }
  });

  it("re-exports noteRevisionsApi from api.ts and dispatches silan:transclusion-updated on live WS note.updated", async () => {
    expect(noteRevisionsApi.patchNoteBlock).toBe(patchNoteBlock);
    expect(patchNoteBlockFromApi).toBe(patchNoteBlock);
    expect(typeof isHumanBlockProtectedError).toBe("function");

    const sockets: Array<{
      readyState: number;
      onopen: ((ev: unknown) => void) | null;
      onmessage: ((ev: { data: unknown }) => void) | null;
      onclose: ((ev: { code?: number; reason?: string }) => void) | null;
      onerror: ((ev: unknown) => void) | null;
      send: (data: string) => void;
      close: () => void;
    }> = [];
    class FakeWebSocket {
      readyState = 1;
      onopen: ((ev: unknown) => void) | null = null;
      onmessage: ((ev: { data: unknown }) => void) | null = null;
      onclose: ((ev: { code?: number; reason?: string }) => void) | null = null;
      onerror: ((ev: unknown) => void) | null = null;
      constructor(_url: string) {
        sockets.push(this);
      }
      send(_data: string) {}
      close() {
        this.onclose?.({ code: 1000 });
      }
    }

    vi.stubGlobal("WebSocket", FakeWebSocket);
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      jsonResponse({ ticket: "ws_tk_live", expiresAtMs: Date.now() + 60_000 }, 201),
    );

    const received: TransclusionSyncEventDetail[] = [];
    const listener = (ev: Event) => {
      received.push((ev as CustomEvent<TransclusionSyncEventDetail>).detail);
    };
    window.addEventListener(TRANSCLUSION_SYNC_EVENT, listener);

    const canvas = makeCanvas();
    try {
      const { unmount } = renderHook(() =>
        useWorkspaceRealtime({
          enabled: true,
          activeSpace: null,
          activeCanvas: canvas,
          activeNoteId: null,
          onLockWorkspace: vi.fn(),
          onActiveSpaceShredded: vi.fn(),
          onRefreshWorkspace: vi.fn(async () => {}),
          onRefreshSpace: vi.fn(async () => {}),
          onRefreshActiveNote: vi.fn(async () => {}),
          onActiveNoteDeleted: vi.fn(),
          onCanvasUpdated: vi.fn(),
          onActiveCanvasDeleted: vi.fn(),
          onToast: vi.fn(),
        }),
      );

      await waitFor(() => expect(sockets).toHaveLength(1));
      sockets[0]!.onopen?.({});
      sockets[0]!.onmessage?.({ data: JSON.stringify({ type: "synced", cursor: 1 }) });
      sockets[0]!.onmessage?.({
        data: JSON.stringify({
          type: "event",
          event: {
            cursor: 2,
            type: "note.updated",
            spaceId: "sp_1",
            entityId: "note_1",
            authorityEpoch: 1,
            timestampMs: 1_700_000_500_000,
            payload: {
              affectedCanvasIds: ["cv_1", "cv_2"],
              updatedBlockIds: ["blk_1"],
            },
          },
        }),
      });
      sockets[0]!.onmessage?.({
        data: JSON.stringify({
          type: "event",
          event: {
            cursor: 3,
            type: "note.updated",
            spaceId: null,
            authorityEpoch: 1,
            timestampMs: 1_700_000_600_000,
            payload: {
              spaceId: "sp_1",
              noteId: "note_1",
              updatedBlockIds: ["blk_1"],
            },
          },
        }),
      });

      expect(received).toEqual([
        { spaceId: "sp_1", noteId: "note_1", blockId: "blk_1", affectedCanvasIds: ["cv_1", "cv_2"] },
        { spaceId: "sp_1", noteId: "note_1", blockId: "blk_1", affectedCanvasIds: [] },
      ]);
      expect(shouldReloadCanvasForTransclusionSync("cv_1", canvas.nodes, received[0]!)).toBe(true);
      expect(shouldReloadCanvasForTransclusionSync("cv_1", canvas.nodes, received[1]!)).toBe(true);
      unmount();
    } finally {
      window.removeEventListener(TRANSCLUSION_SYNC_EVENT, listener);
      vi.unstubAllGlobals();
    }
  });
});
