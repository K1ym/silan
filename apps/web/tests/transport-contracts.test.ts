import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ApplyCanvasPatchHttpBodySchema,
  FetchGatewayModelsInputSchema,
  S2ResumeRequestBodySchema,
  S2SteerRequestBodySchema,
  SpendBudgetConfigSchema,
  type DaemonEvent,
  type NoteBlock,
  type NoteDocument,
  type Space,
} from "@silan/contracts";
import { buildCommandPaletteItems } from "../src/lib/command-palette.ts";
import {
  buildLosslessNoteEditOps,
  mergeNoteBlocksThreeWay,
  parseRevisionConflicts,
} from "../src/lib/note-ops.ts";
import {
  SilanApiError,
  sanitizeCanvasNodeInput,
  silanApi,
} from "../src/transport/api.ts";
import { normalizeTurnPayload } from "../src/transport/runtime-stream.ts";
import {
  SilanRealtimeClient,
  type RealtimeWebSocketLike,
} from "../src/transport/ws-client.ts";
import { usePaperEditor } from "../src/hooks/usePaperEditor.ts";
import { useSilanDock } from "../src/hooks/useSilanDock.ts";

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

function makeNoteBlock(overrides: Partial<NoteBlock> & { id: string; content: string; position: number }): NoteBlock {
  const author = overrides.author ?? "user";
  return {
    noteId: "note_1",
    sectionId: null,
    kind: "paragraph",
    headingLevel: null,
    contentHash: "a1b2c3d4e5f60718",
    author,
    attribution: {
      author,
      actorId: author === "user" ? "human:owner" : "silan:brain",
      createdAtMs: 1_000,
      updatedAtMs: 1_000,
      revision: 1,
    },
    ...overrides,
  };
}

function makeNoteDocument(overrides: Partial<NoteDocument> & { blocks: NoteBlock[] }): NoteDocument {
  return {
    id: "note_1",
    spaceId: "sp_1",
    compartmentId: "cmp_sp_1",
    title: "季度计划",
    revision: 1,
    sections: [],
    tags: [],
    createdAtMs: 1_000,
    updatedAtMs: 1_000,
    ...overrides,
  };
}

// ============================================================================
// 1. Typed Honest Errors & Zero Fake Fallbacks
// ============================================================================

describe("SilanApiError & zero-mock fallbacks", () => {
  it("classifies 401/403/409/410 and SpaceArchived accurately without swallowing errors", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    fetchSpy.mockResolvedValueOnce(jsonResponse({ error: "Unauthorized" }, 401));
    await expect(silanApi.listSecrets()).rejects.toMatchObject({
      name: "SilanApiError",
      status: 401,
      isAuthError: true,
      isConflict: false,
      isForgotten: false,
      isArchived: false,
    });

    fetchSpy.mockResolvedValueOnce(
      jsonResponse({ error: "CompartmentShredded: space 'sp_1' was crypto-shredded" }, 410),
    );
    await expect(silanApi.getSpaceContents("sp_1")).rejects.toMatchObject({
      status: 410,
      isForgotten: true,
      isAuthError: false,
    });

    fetchSpy.mockResolvedValueOnce(
      jsonResponse({ error: "SpaceArchived: wake space 'sp_1' first", code: "space_archived" }, 409),
    );
    await expect(silanApi.getSpaceActivity("sp_1")).rejects.toMatchObject({
      status: 409,
      isConflict: true,
      isArchived: true,
    });

    fetchSpy.mockResolvedValueOnce(jsonResponse({ error: "InternalError" }, 500));
    await expect(silanApi.getPrivacyDevices()).rejects.toBeInstanceOf(SilanApiError);
    // Must NEVER fall back to /api/nodes
    expect(fetchSpy).toHaveBeenCalledTimes(4);
    expect(String(fetchSpy.mock.calls[3]?.[0])).toBe("/api/privacy/devices");
  });

  it("never synthesizes local_0 mounts in getSpaceContents or fake text in getSpaceActivity", async () => {
    const space: Space = {
      id: "sp_1",
      name: "项目空间",
      compartmentId: "cmp_sp_1",
      spaceKind: "personal",
      status: "active",
      lifecycleState: "active",
      archivedAtMs: null,
      mountedFolders: ["/tmp/project"],
      isCodeSpace: false,
      tags: [],
      createdAtMs: 1000,
      updatedAtMs: 1000,
    };
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    fetchSpy.mockResolvedValueOnce(jsonResponse({ error: "MountUnavailable" }, 503));
    await expect(silanApi.getSpaceContents(space, [], [])).rejects.toBeInstanceOf(SilanApiError);

    fetchSpy.mockResolvedValueOnce(jsonResponse({ error: "ActivityUnavailable" }, 500));
    await expect(silanApi.getSpaceActivity("sp_1", [])).rejects.toBeInstanceOf(SilanApiError);
  });
});

// ============================================================================
// 2. P0/P1 Direct Backend Contract Fixes
// ============================================================================

describe("P0/P1 daemon route contracts", () => {
  it("resumeFiber sends strict S2ResumeRequestBodySchema (approved + reason, NEVER decision) and parses real S2ResumeResponse", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      jsonResponse({
        status: "committed",
        fiberId: "fib_1",
        batchId: "batch_1",
        approvalStatus: "approved",
        actionStatus: "executed",
        actionExecuted: true,
        continuationRunId: "run_cont_2",
        twoLineReceipt: {
          actionLine: "已写入 1 份笔记并保留你的手改",
          remainingLine: "无剩余待处理动作",
        },
      }),
    );

    const res = await silanApi.resumeFiber("sp_1", "fib_1", {
      approved: true,
      note: "同意修改",
      continueRun: true,
    });

    const [url, init] = fetchSpy.mock.calls[0]!;
    expect(url).toBe("/api/spaces/sp_1/s2/fibers/fib_1/resume");
    const sentBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    expect(sentBody).toEqual({
      approved: true,
      reason: "同意修改",
      continueRun: true,
    });
    expect("decision" in sentBody).toBe(false);
    expect("note" in sentBody).toBe(false);
    // Validate directly against real @silan/contracts strict Zod schema
    expect(S2ResumeRequestBodySchema.safeParse(sentBody).success).toBe(true);

    expect(res.applied).toBe(true);
    expect(res.status).toBe("committed");
    expect(res.batchId).toBe("batch_1");
    expect(res.resumedRunId).toBe("run_cont_2");
    expect(res.message).toBe("已写入 1 份笔记并保留你的手改");

    // Verify outcome_unknown / dispatched does NOT falsely report applied: true
    fetchSpy.mockResolvedValueOnce(
      jsonResponse({
        status: "dispatched",
        fiberId: "fib_2",
        approvalStatus: "approved",
        actionStatus: "outcome_unknown",
      }),
    );
    const pendingRes = await silanApi.resumeFiber("sp_1", "fib_2", { approved: true });
    expect(pendingRes.applied).toBe(false);
    expect(pendingRes.actionStatus).toBe("outcome_unknown");
  });

  it("globalSearch parses real { hits: [{ entityId, entityKind, spaceId, title, snippet, score }] } and command-palette handles all 4 kinds", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      jsonResponse({
        query: "预算",
        hits: [
          {
            entityId: "note_9",
            entityKind: "note",
            spaceId: "sp_1",
            isGlobalScope: false,
            compartmentId: "cmp_sp_1",
            title: "年度预算表",
            snippet: "总[[预算]] 12 万",
            score: 0.94,
            updatedAtMs: 2_000,
            crossSpace: false,
            redacted: false,
            metadata: {},
          },
          {
            entityId: "mem_3",
            entityKind: "memory",
            spaceId: "sp_1",
            isGlobalScope: false,
            compartmentId: "cmp_sp_1",
            title: "差旅预算上限",
            snippet: "单次不超过 3000 元",
            score: 0.88,
            updatedAtMs: 1_900,
            crossSpace: false,
            redacted: false,
            metadata: {},
          },
          {
            entityId: "cmt_5",
            entityKind: "commitment",
            spaceId: "sp_1",
            isGlobalScope: false,
            compartmentId: "cmp_sp_1",
            title: "周五提交预算复核",
            snippet: "财务部",
            score: 0.82,
            updatedAtMs: 1_800,
            crossSpace: false,
            redacted: false,
            metadata: {},
          },
          {
            entityId: "dlb_7",
            entityKind: "deliberation",
            spaceId: "sp_1",
            isGlobalScope: false,
            compartmentId: "cmp_sp_1",
            title: "预算分配方案对比",
            snippet: "采用渐进投入",
            score: 0.79,
            updatedAtMs: 1_700,
            crossSpace: false,
            redacted: false,
            metadata: {},
          },
        ],
        totalMatched: 4,
        searchedKinds: ["note", "memory", "commitment", "deliberation"],
        durationMs: 1.2,
      }),
    );

    const hits = await silanApi.globalSearch("预算", { spaceId: "sp_1", limit: 10 });
    expect(hits).toHaveLength(4);
    expect(hits[0]).toMatchObject({
      entityId: "note_9",
      entityKind: "note",
      id: "note_9",
      kind: "note",
      spaceId: "sp_1",
      title: "年度预算表",
      score: 0.94,
    });

    const openNoteById = vi.fn();
    const openToday = vi.fn();
    const openMemory = vi.fn();
    const openDeliberation = vi.fn();

    const palette = buildCommandPaletteItems({
      activeSpace: null,
      spaces: [],
      allNotes: [],
      allCanvases: [],
      searchHits: hits,
      onCreateNote: vi.fn(),
      onCreateCanvas: vi.fn(),
      onSummonSilan: vi.fn(),
      onOpenSettings: vi.fn(),
      onOpenNote: vi.fn(),
      onOpenNoteById: openNoteById,
      onOpenCanvas: vi.fn(),
      onOpenToday: openToday,
      onOpenMemory: openMemory,
      onOpenDeliberation: openDeliberation,
    });

    const hitItems = palette.filter((i) => i.group === "搜索结果");
    expect(hitItems.map((i) => i.id)).toEqual([
      "hit:note:note_9",
      "hit:memory:mem_3",
      "hit:commitment:cmt_5",
      "hit:deliberation:dlb_7",
    ]);
    hitItems.forEach((i) => i.onSelect());
    expect(openNoteById).toHaveBeenCalledWith("note_9");
    expect(openMemory).toHaveBeenCalledWith(hits[1]);
    expect(openToday).toHaveBeenCalledTimes(1);
    expect(openDeliberation).toHaveBeenCalledWith(hits[3]);
  });

  it("listMemories / listMemoriesPage parses real { entries, total, limit, offset } with full ProjectedMemoryEntry fields", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      jsonResponse({
        entries: [
          {
            id: "mem_1",
            lineageId: "lin_1",
            revision: 2,
            isHead: true,
            compartmentId: "cmp_sp_1",
            scope: "space",
            spaceId: "sp_1",
            layer: "L0",
            title: "交稿截止日",
            content: "封面定稿截止为 10 月 15 日",
            validFromMs: 1_000,
            validToMs: null,
            expiresAtMs: null,
            recordedAtMs: 5_000,
            supersededAtMs: null,
            provenance: "stated",
            worldScope: "real",
            evidenceQuote: "用户在会议中确认 10 月 15 日交稿",
            confidence: 1,
            pinned: true,
            decayScore: 1,
            lifecycleState: "active",
            archivedAtMs: null,
            tags: ["deadline"],
            truthVerified: true,
          },
        ],
        total: 12,
        limit: 20,
        offset: 0,
      }),
    );

    const page = await silanApi.listMemoriesPage({ spaceId: "sp_1", scope: "space", limit: 20, offset: 0 });
    expect(String(fetchSpy.mock.calls[0]?.[0])).toBe(
      "/api/memory?spaceId=sp_1&scope=space&limit=20&offset=0",
    );
    expect(page.total).toBe(12);
    expect(page.limit).toBe(20);
    expect(page.offset).toBe(0);
    expect(page.entries[0]).toMatchObject({
      id: "mem_1",
      title: "交稿截止日",
      content: "封面定稿截止为 10 月 15 日",
      scope: "space",
      layer: "L0",
      evidenceQuote: "用户在会议中确认 10 月 15 日交稿",
      provenance: "stated",
      lifecycleState: "active",
      pinned: true,
      updatedAtMs: 5_000,
    });
  });

  it("clipUrl hits POST /api/spaces/:spaceId/clip with strict { url } body, rejects personal, and listClips hits GET /api/spaces/:spaceId/clips", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    await expect(silanApi.clipUrl({ url: "https://example.com/a", spaceId: "personal" })).rejects.toMatchObject({
      status: 400,
      code: "InvalidClipSpaceId",
    });
    expect(fetchSpy).not.toHaveBeenCalled();

    fetchSpy.mockResolvedValueOnce(
      jsonResponse(
        {
          clip: {
            id: "clip_1",
            spaceId: "sp_1",
            compartmentId: "cmp_sp_1",
            requestedUrl: "https://example.com/article",
            finalUrl: "https://example.com/article",
            canonicalUrl: "https://example.com/article",
            title: "Example Article",
            excerpt: "Summary",
            markdown: "# Example",
            textContent: "Example",
            contentSha256: "a".repeat(64),
            contentType: "text/html",
            byteLength: 512,
            clippedAtMs: 2_000,
            deduplicated: false,
            readOnly: true,
          },
        },
        201,
      ),
    );

    const clipped = await silanApi.clipUrl({ url: "https://example.com/article", spaceId: "sp_1" });
    expect(fetchSpy.mock.calls[0]?.[0]).toBe("/api/spaces/sp_1/clip");
    expect(JSON.parse(String(fetchSpy.mock.calls[0]?.[1]?.body))).toEqual({
      url: "https://example.com/article",
    });
    expect(clipped.clip.id).toBe("clip_1");

    fetchSpy.mockResolvedValueOnce(jsonResponse({ clips: [clipped.clip] }));
    const listed = await silanApi.listClips("sp_1");
    expect(fetchSpy.mock.calls[1]?.[0]).toBe("/api/spaces/sp_1/clips");
    expect(listed.clips).toHaveLength(1);
  });

  it("browseMountFolder uses ?subpath= instead of ?path=", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      jsonResponse({
        cursor: 10,
        authorityEpoch: 1,
        spaceId: "sp_1",
        mount: {
          kind: "mounted_folder",
          snapshotIndex: 0,
          snapshotRef: "sref_" + "a".repeat(32),
          idStability: "ephemeral_snapshot_only",
          usableForAuthorization: false,
          name: "docs",
          duplicateNameOrdinal: null,
          browseEndpoint: `/api/spaces/sp_1/contents/mounts/sref_${"a".repeat(32)}`,
        },
        subpath: "reports/q1",
        entries: [{ name: "summary.md", relativePath: "reports/q1/summary.md", kind: "file", sizeBytes: 420 }],
        visitedCount: 1,
        skippedCount: 0,
        maxEntries: 100,
        truncated: false,
        truncatedReason: null,
      }),
    );

    const entries = await silanApi.browseMountFolder(
      "sp_1",
      {
        snapshotRef: `sref_${"a".repeat(32)}`,
        name: "docs",
        duplicateNameOrdinal: null,
        browseEndpoint: `/api/spaces/sp_1/contents/mounts/sref_${"a".repeat(32)}`,
      },
      "reports/q1",
    );

    const reqUrl = String(fetchSpy.mock.calls[0]?.[0]);
    const parsedUrl = new URL(reqUrl, "http://127.0.0.1");
    expect(parsedUrl.searchParams.get("subpath")).toBe("reports/q1");
    expect(parsedUrl.searchParams.has("path")).toBe(false);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.relativePath).toBe("reports/q1/summary.md");
  });

  it("getSpaceActivity parses real res.items with entryId/category/action/outcome/actor/target/occurredAtMs", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      jsonResponse({
        viewVersion: 1,
        spaceId: "sp_1",
        spaceKind: "personal",
        authorityEpoch: 3,
        generatedAtMs: 9_000,
        cursor: {
          requestedAfterCursor: null,
          nextCursor: 42,
          latestCursor: 42,
          hasMore: false,
          truncatedOlder: false,
          status: "ok",
          reconcileRequired: false,
        },
        items: [
          {
            entryId: "act_42",
            cursor: 42,
            occurredAtMs: 8_500,
            authorityEpoch: 3,
            category: "note",
            action: "updated",
            outcome: "committed",
            actor: {
              kind: "assistant",
              actorId: "silan:brain",
              botId: null,
              initiatedByActorId: "human:owner",
              certainty: "verified",
            },
            target: {
              kind: "note",
              id: "note_1",
              label: "季度计划",
              observedVersion: "rev:2",
              currentVersion: "rev:2",
              currentState: "active",
              superseded: false,
              openEndpoint: "/api/spaces/sp_1/notes/note_1",
            },
            runRef: { runId: "run_1", batchId: "batch_1", fiberId: null, effectId: null },
            evidence: {
              sourceKind: "daemon_event_verified",
              verifiedStores: ["notes"],
              evidenceRole: "episodic_operation_trace",
              notLongTermPreference: true,
            },
            linkedAnnotations: [],
          },
        ],
        currentProgress: {
          pendingApprovals: [
            {
              kind: "s2_fiber",
              id: "fib_9",
              actionKind: "batch_coedit",
              label: "更新 README.md",
              outcome: "pending_approval",
              actorKind: "assistant",
              actorId: "silan:brain",
              batchId: "batch_9",
              effectId: null,
              updatedAtMs: 8_900,
              openEndpoint: "/api/spaces/sp_1/s2/fibers/fib_9",
            },
          ],
          activeRuns: [],
          activeCanvases: [],
          unverifiedEffects: [],
        },
        counts: { returned: 1, pendingApprovals: 1, activeRuns: 0, unverifiedEffects: 0, linkedAnnotations: 0 },
      }),
    );

    const activity = await silanApi.getSpaceActivity("sp_1");
    expect(activity.items).toHaveLength(1);
    expect(activity.items[0]).toMatchObject({
      entryId: "act_42",
      category: "note",
      action: "updated",
      outcome: "committed",
      occurredAtMs: 8_500,
    });
    expect(activity.items[0]?.actor.kind).toBe("assistant");
    expect(activity.items[0]?.target.label).toBe("季度计划");
    expect(activity.recentEntries[0]?.targetNoteId).toBe("note_1");
    expect(activity.pendingApprovals[0]).toMatchObject({ id: "fib_9", fiberId: "fib_9" });
  });

  it("createNote strips pageKind into tags and editNote handles title-only edits without empty operations: []", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const createdNote = makeNoteDocument({
      blocks: [makeNoteBlock({ id: "blk_1", content: "正文", position: 0 })],
    });
    fetchSpy.mockResolvedValueOnce(jsonResponse({ note: createdNote }, 201));

    await silanApi.createNote("sp_1", {
      title: "术语表",
      pageKind: "wiki",
      blocks: [{ kind: "paragraph", content: "正文" }],
    });
    const createPayload = JSON.parse(String(fetchSpy.mock.calls[0]?.[1]?.body)) as Record<string, unknown>;
    expect("pageKind" in createPayload).toBe(false);
    expect(createPayload.tags).toEqual(["wiki"]);

    // Title-only edit on a note with blocks: sends identity move op (satisfies operations.min(1), preserves silan authorship!)
    fetchSpy.mockResolvedValueOnce(jsonResponse({ note: { ...createdNote, title: "新标题", revision: 2 } }));
    await silanApi.editNote("sp_1", "note_1", {
      baseRevision: 1,
      title: "新标题",
      operations: [],
      anchorBlockId: "blk_1",
    });
    expect(fetchSpy.mock.calls[1]?.[0]).toBe("/api/spaces/sp_1/notes/note_1/edits");
    expect(JSON.parse(String(fetchSpy.mock.calls[1]?.[1]?.body))).toEqual({
      baseRevision: 1,
      title: "新标题",
      operations: [{ op: "move", blockId: "blk_1", afterBlockId: null }],
    });

    // Title-only edit on a 0-block note: uses import-markdown with empty markdown
    fetchSpy.mockResolvedValueOnce(jsonResponse({ note: { ...createdNote, blocks: [], title: "空白标题", revision: 2 } }));
    await silanApi.editNote("sp_1", "note_1", {
      baseRevision: 1,
      title: "空白标题",
      operations: [],
      anchorBlockId: null,
    });
    expect(fetchSpy.mock.calls[2]?.[0]).toBe("/api/spaces/sp_1/notes/note_1/import-markdown");
    expect(JSON.parse(String(fetchSpy.mock.calls[2]?.[1]?.body))).toEqual({
      baseRevision: 1,
      markdown: "",
      title: "空白标题",
    });
  });

  it("patchCanvas supports move_node & update_meta, strips server-owned authorship keys, and exposes delete/export/import", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const sanitized = sanitizeCanvasNodeInput({
      id: "node_1",
      type: "text",
      x: 10,
      y: 20,
      width: 200,
      height: 120,
      text: "Hello",
      author: "user",
      actorId: "human:evil",
      silan: {
        refNoteId: "note_1",
        author: "silan",
        actorId: "silan:brain",
        nodeRevision: 4,
        surfaceSpec: { schemaVersion: 1, kind: "table", columns: [{ key: "author", label: "Author" }] },
      },
    });
    expect("author" in sanitized).toBe(false);
    expect("actorId" in sanitized).toBe(false);
    expect(sanitized.silan).toEqual({
      refNoteId: "note_1",
      surfaceSpec: { schemaVersion: 1, kind: "table", columns: [{ key: "author", label: "Author" }] },
    });

    fetchSpy.mockResolvedValueOnce(
      jsonResponse({
        canvas: {
          id: "cv_1",
          spaceId: "sp_1",
          compartmentId: "cmp_sp_1",
          title: "架构白板",
          kind: "freeform",
          revision: 2,
          tags: [],
          nodes: [],
          edges: [],
          createdAtMs: 1_000,
          updatedAtMs: 2_000,
        },
        rebased: false,
      }),
    );

    await silanApi.patchCanvas("sp_1", "cv_1", {
      baseRevision: 1,
      operations: [
        {
          op: "upsert_node",
          node: {
            id: "node_1",
            type: "text",
            x: 100,
            y: 120,
            width: 240,
            height: 140,
            text: "卡片内容",
            silan: {
              refNoteId: "note_1",
              author: "silan",
              actorId: "silan:brain",
              nodeRevision: 3,
            },
          },
        },
        { op: "move_node", nodeId: "node_1", x: 320, y: 240, width: 280, height: 160 },
        { op: "update_meta", title: "架构白板" },
      ],
    });

    const patchBody = JSON.parse(String(fetchSpy.mock.calls[0]?.[1]?.body)) as Record<string, unknown>;
    expect(ApplyCanvasPatchHttpBodySchema.safeParse(patchBody).success).toBe(true);
    expect(JSON.stringify(patchBody)).not.toContain("nodeRevision");
    expect(JSON.stringify(patchBody)).not.toContain("actorId");

    fetchSpy.mockResolvedValueOnce(jsonResponse({ deleted: true, canvasId: "cv_1", spaceId: "sp_1" }));
    const del = await silanApi.deleteCanvas("sp_1", "cv_1");
    expect(del.deleted).toBe(true);

    fetchSpy.mockResolvedValueOnce(jsonResponse({ nodes: [], edges: [] }));
    const exported = await silanApi.exportCanvas("sp_1", "cv_1");
    expect(fetchSpy.mock.calls[2]?.[0]).toBe("/api/spaces/sp_1/canvases/cv_1/export.canvas");
    expect(exported.nodes).toEqual([]);

    fetchSpy.mockResolvedValueOnce(jsonResponse({ canvas: { id: "cv_2" } }, 201));
    await silanApi.importCanvas("sp_1", { title: "导入画布", canvas: { nodes: [], edges: [] } });
    expect(fetchSpy.mock.calls[3]?.[0]).toBe("/api/spaces/sp_1/canvases/import");
  });

  it("validates Wave 1/2 direct-wire methods (health, steer, onboarding probe, model profile, fetch models, spend, ws ticket, events)", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    fetchSpy.mockResolvedValueOnce(
      jsonResponse({
        ok: true,
        status: "ready",
        version: "0.5.8",
        chainValid: true,
        reconciledCount: 0,
        authorizationMode: "explicit_default_b",
        enableDetachedRuns: true,
      }),
    );
    const health = await silanApi.getHealth();
    expect(health.enableDetachedRuns).toBe(true);
    expect(health.authorizationMode).toBe("explicit_default_b");

    fetchSpy.mockResolvedValueOnce(jsonResponse({ queued: true, runId: "run_1", messageId: "m1", queueDepth: 1 }, 202));
    await silanApi.steerRun("sp_1", "run_1", "只修改第二段");
    expect(S2SteerRequestBodySchema.safeParse(JSON.parse(String(fetchSpy.mock.calls[1]?.[1]?.body))).success).toBe(true);

    fetchSpy.mockResolvedValueOnce(jsonResponse({ models: [], fetchedAtMs: 1_000 }));
    await silanApi.fetchUpstreamModels({ baseUrl: "https://api.openai.com/v1", apiFormat: "openai-completions" });
    expect(FetchGatewayModelsInputSchema.safeParse(JSON.parse(String(fetchSpy.mock.calls[2]?.[1]?.body))).success).toBe(true);

    fetchSpy.mockResolvedValueOnce(jsonResponse({ budget: { enabled: true, dailyLimitUsd: 25, perTaskLimitUsd: 5 } }));
    await silanApi.updateSpendBudget({ enabled: true, dailyLimitUsd: 25, perTaskLimitUsd: 5 });
    expect(SpendBudgetConfigSchema.safeParse(JSON.parse(String(fetchSpy.mock.calls[3]?.[1]?.body))).success).toBe(true);

    fetchSpy.mockResolvedValueOnce(jsonResponse({ ticket: "tk_123", expiresAtMs: 99_999 }, 201));
    const ticket = await silanApi.createWsTicket();
    expect(ticket.ticket).toBe("tk_123");

    fetchSpy.mockResolvedValueOnce(jsonResponse({ cursor: 15, events: [], hasMore: false }));
    const evBatch = await silanApi.getEvents(10, 50);
    expect(fetchSpy.mock.calls[5]?.[0]).toBe("/api/events?afterCursor=10&limit=50");
    expect(evBatch.cursor).toBe(15);
  });
});

// ============================================================================
// 3. runtime-stream.ts & ws-client.ts
// ============================================================================

describe("runtime-stream.ts normalization", () => {
  it("parses real daemon suspendedFiberId, batchIds, modelResult.modelId, spendRecord.costUsd, toolCalls, and removes fake empty placeholder", () => {
    const result = normalizeTurnPayload(
      {
        turnId: "turn_1",
        runId: "run_turn_1",
        conversationId: "conv_1",
        mode: "model",
        replyText: "",
        suspendedFiberId: "fib_live_1",
        batchIds: ["batch_live_1", "batch_live_2"],
        s2Trace: {
          runId: "run_turn_1",
          suspendedFiberId: "fib_live_1",
          batchIds: ["batch_live_1"],
          toolCalls: [
            {
              stepIndex: 0,
              callId: "tc_1",
              toolName: "note_patch_blocks",
              effectClass: "reversible",
              status: "ok",
              durationMs: 45,
              noteId: "note_77",
            },
          ],
        },
        modelResult: {
          provider: "anthropic",
          modelId: "claude-sonnet-4-5",
          text: "",
          thinking: "先核对原稿再提出改动",
          toolCalls: [{ id: "tc_2", name: "files_patch_batch", arguments: { summary: "更新配置" } }],
          spendRecord: {
            id: "spnd_1",
            provider: "anthropic",
            model: "claude-sonnet-4-5",
            inputTokens: 1200,
            outputTokens: 300,
            costUsd: 0.0081,
            pricingStatus: "known",
            recordedAtMs: 5_000,
          },
        },
      },
      undefined,
    );

    expect(result.suspendedFiberId).toBe("fib_live_1");
    expect(result.status).toBe("waiting");
    expect(result.batchIds).toEqual(["batch_live_1", "batch_live_2"]);
    expect(result.batchId).toBe("batch_live_1");
    expect(result.modelLabel).toBe("claude-sonnet-4-5");
    expect(result.provider).toBe("anthropic");
    expect(result.costUsd).toBe(0.0081);
    expect(result.costKnown).toBe(true);
    expect(result.costLabel).toBe("$0.0081");
    expect(result.reply).toBe("");
    expect(result.reply).not.toContain("已收到请求");
    expect(result.modifiedNoteIds).toEqual(["note_77"]);
    expect(result.toolCalls.map((t) => t.callId)).toEqual(["tc_2", "tc_1"]);
  });
});

describe("SilanRealtimeClient (ws-client.ts)", () => {
  it("mints WS ticket, connects with afterCursor, enforces monotonic cursors, and catches up via /api/events on reconnect", async () => {
    const sockets: Array<RealtimeWebSocketLike & { url: string; sent: string[] }> = [];
    const ticketProvider = vi.fn(async () => ({ ticket: `tk_${sockets.length + 1}`, expiresAtMs: Date.now() + 30_000 }));
    const eventsFetcher = vi.fn(async (afterCursor: number) => ({
      cursor: 12,
      hasMore: false,
      events: [
        {
          cursor: 11,
          type: "note.updated",
          spaceId: "sp_1",
          entityId: "note_1",
          authorityEpoch: 1,
          timestampMs: 2_000,
          payload: { revision: 2 },
        },
        {
          cursor: 12,
          type: "canvas.updated",
          spaceId: "sp_1",
          entityId: "cv_1",
          authorityEpoch: 1,
          timestampMs: 2_100,
          payload: { revision: 3 },
        },
      ] satisfies DaemonEvent[],
    }));

    const client = new SilanRealtimeClient({
      initialCursor: 10,
      wsOrigin: "ws://127.0.0.1:4177",
      baseDelayMs: 5,
      heartbeatMs: 0,
      ticketProvider,
      eventsFetcher,
      webSocketFactory: (url) => {
        const sock: RealtimeWebSocketLike & { url: string; sent: string[] } = {
          url,
          sent: [],
          readyState: 1,
          onopen: null,
          onmessage: null,
          onclose: null,
          onerror: null,
          send(data: string) {
            this.sent.push(data);
          },
          close() {
            this.onclose?.({ code: 1000 });
          },
        };
        sockets.push(sock);
        return sock;
      },
    });

    const received: DaemonEvent[] = [];
    const noteUpdates: DaemonEvent[] = [];
    client.onEvent((ev) => received.push(ev));
    client.subscribe("note.updated", (ev) => noteUpdates.push(ev));

    await client.connect();
    expect(sockets).toHaveLength(1);
    expect(sockets[0]?.url).toBe("ws://127.0.0.1:4177/ws?ticket=tk_1&afterCursor=10");

    sockets[0]!.onopen?.({});
    sockets[0]!.onmessage?.({ data: JSON.stringify({ type: "synced", cursor: 10 }) });
    expect(client.getState()).toBe("connected");

    // Stale duplicate cursor <= 10 must be ignored
    sockets[0]!.onmessage?.({
      data: JSON.stringify({
        type: "event",
        event: {
          cursor: 10,
          type: "note.updated",
          spaceId: "sp_1",
          entityId: "note_1",
          authorityEpoch: 1,
          timestampMs: 1_000,
          payload: {},
        },
      }),
    });
    expect(received).toHaveLength(0);

    // Drop connection -> triggers reconnect + HTTP catch-up via /api/events
    sockets[0]!.onclose?.({ code: 1006 });
    await waitFor(() => {
      expect(sockets.length).toBeGreaterThanOrEqual(2);
    });
    expect(eventsFetcher).toHaveBeenCalledWith(10, 200);
    expect(received.map((e) => e.cursor)).toEqual([11, 12]);
    expect(noteUpdates).toHaveLength(1);
    expect(client.getCursor()).toBe(12);
    expect(sockets[1]?.url).toBe("ws://127.0.0.1:4177/ws?ticket=tk_2&afterCursor=12");

    client.disconnect();
    expect(client.getState()).toBe("disconnected");
  });
});

// ============================================================================
// 4. usePaperEditor 409 Block-Level 3-Way Merge & Title-Only Save
// ============================================================================

describe("usePaperEditor & 3-way merge", () => {
  it("mergeNoteBlocksThreeWay strictly preserves concurrent AI-added and untouched blocks in keep_mine and merge_both", () => {
    const baseBlocks: NoteBlock[] = [
      makeNoteBlock({ id: "blk_1", content: "开头", position: 0 }),
      makeNoteBlock({ id: "blk_2", content: "初稿段落", position: 1 }),
    ];
    const serverBlocks: NoteBlock[] = [
      makeNoteBlock({ id: "blk_1", content: "开头", position: 0 }),
      makeNoteBlock({ id: "blk_ai_new", content: "Silan 补充的数据核查结论", position: 1, author: "silan" }),
      makeNoteBlock({ id: "blk_2", content: "初稿段落（AI 建议版）", position: 2, author: "silan" }),
    ];
    const localBlocks = [
      { id: "blk_1", kind: "paragraph" as const, headingLevel: null, content: "开头", author: "user" as const },
      { id: "blk_2", kind: "paragraph" as const, headingLevel: null, content: "初稿段落（我的手改）", author: "user" as const },
      { id: "blk_user_new", kind: "paragraph" as const, headingLevel: null, content: "我的备注", author: "user" as const },
    ];

    const keepMine = mergeNoteBlocksThreeWay({
      baseBlocks,
      localBlocks,
      serverBlocks,
      mode: "keep_mine",
    });
    expect(keepMine.blocks.map((b) => b.id)).toEqual(["blk_1", "blk_ai_new", "blk_2", "blk_user_new"]);
    expect(keepMine.blocks.find((b) => b.id === "blk_ai_new")?.content).toBe("Silan 补充的数据核查结论");
    expect(keepMine.blocks.find((b) => b.id === "blk_2")?.content).toBe("初稿段落（我的手改）");

    // Diff against serverBlocks must NEVER emit delete for blk_ai_new!
    const keepMineOps = buildLosslessNoteEditOps(serverBlocks, keepMine.blocks);
    expect(keepMineOps.some((op) => op.op === "delete" && op.blockId === "blk_ai_new")).toBe(false);
    expect(keepMineOps).toEqual([
      { op: "update", blockId: "blk_2", content: "初稿段落（我的手改）" },
      { op: "insert", id: "blk_user_new", afterBlockId: "blk_2", kind: "paragraph", headingLevel: null, content: "我的备注" },
    ]);

    const mergeBoth = mergeNoteBlocksThreeWay({
      baseBlocks,
      localBlocks,
      serverBlocks,
      mode: "merge_both",
    });
    expect(mergeBoth.blocks.map((b) => b.id)).toEqual(["blk_1", "blk_ai_new", "blk_2", "blk_user_new"]);
    expect(mergeBoth.blocks.find((b) => b.id === "blk_2")?.content).toBe(
      "初稿段落（我的手改）\n\n---\n初稿段落（AI 建议版）",
    );
  });

  it("usePaperEditor parses real 409 err.body.conflicts and preserves concurrent AI blocks on resolveConflict('keep_mine')", async () => {
    const rev1 = makeNoteDocument({
      revision: 1,
      blocks: [
        makeNoteBlock({ id: "blk_1", content: "原始正文", position: 0 }),
      ],
    });
    const rev2Server = makeNoteDocument({
      revision: 2,
      blocks: [
        makeNoteBlock({ id: "blk_1", content: "AI 更新的正文", position: 0, author: "silan" }),
        makeNoteBlock({ id: "blk_ai_added", content: "AI 并发新增的总结段落", position: 1, author: "silan" }),
      ],
    });
    const rev3Saved = makeNoteDocument({
      revision: 3,
      blocks: [
        makeNoteBlock({ id: "blk_1", content: "人类修改后的正文", position: 0, author: "user" }),
        makeNoteBlock({ id: "blk_ai_added", content: "AI 并发新增的总结段落", position: 1, author: "silan" }),
      ],
    });

    const editBodies: Array<Record<string, unknown>> = [];
    let getCount = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url === "/api/spaces/sp_1/notes/note_1" && method === "GET") {
        getCount += 1;
        return jsonResponse({ note: getCount === 1 ? rev1 : rev2Server });
      }
      if (url === "/api/spaces/sp_1/notes/note_1/edits" && method === "POST") {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        editBodies.push(body);
        if (body.baseRevision === 1) {
          return jsonResponse(
            {
              error: "RevisionConflict",
              code: "revision_conflict",
              noteId: "note_1",
              expectedRevision: 1,
              actualRevision: 2,
              conflicts: [
                {
                  blockId: "blk_1",
                  kind: "modified",
                  currentAuthor: "silan",
                  currentContent: "AI 更新的正文",
                  attemptedContent: "人类修改后的正文",
                  reason: "Note revision advanced from 1 to 2 before edit",
                },
              ],
            },
            409,
          );
        }
        return jsonResponse({ note: rev3Saved });
      }
      throw new Error(`Unexpected request: ${method} ${url}`);
    });

    const onNoteSaved = vi.fn();
    const onToast = vi.fn();
    const { result } = renderHook(() =>
      usePaperEditor({ onNoteSaved, onNoteDeleted: vi.fn(), onToast }),
    );

    await act(async () => {
      await result.current.openNote(rev1);
    });

    act(() => {
      result.current.updateBlock("blk_1", "人类修改后的正文");
    });

    await act(async () => {
      await result.current.saveNow();
    });

    expect(result.current.conflict).toMatchObject({
      blockId: "blk_1",
      humanContent: "人类修改后的正文",
      agentContent: "AI 更新的正文",
      reason: "Note revision advanced from 1 to 2 before edit",
    });
    expect(result.current.conflicts).toHaveLength(1);
    expect(parseRevisionConflicts({ conflicts: result.current.conflicts })).toHaveLength(1);

    await act(async () => {
      await result.current.resolveConflict("keep_mine");
    });

    // Second edit must be based on revision 2 and MUST NOT delete blk_ai_added!
    expect(editBodies).toHaveLength(2);
    expect(editBodies[1]).toEqual({
      baseRevision: 2,
      operations: [{ op: "update", blockId: "blk_1", content: "人类修改后的正文" }],
    });
    expect(result.current.conflict).toBeNull();
    expect(result.current.blocks.map((b) => b.id)).toEqual(["blk_1", "blk_ai_added"]);
    expect(onNoteSaved).toHaveBeenCalledWith(rev3Saved);
  });

  it("usePaperEditor title-only save sends lossless identity move op (never empty operations: []) and preserves silan authorship", async () => {
    const rev1 = makeNoteDocument({
      revision: 1,
      title: "旧标题",
      blocks: [makeNoteBlock({ id: "blk_silan", content: "AI 撰写段落", position: 0, author: "silan" })],
    });
    const rev2 = makeNoteDocument({
      revision: 2,
      title: "新标题",
      blocks: rev1.blocks,
    });

    const editBodies: Array<Record<string, unknown>> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url === "/api/spaces/sp_1/notes/note_1" && method === "GET") {
        return jsonResponse({ note: rev1 });
      }
      if (url === "/api/spaces/sp_1/notes/note_1/edits" && method === "POST") {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        editBodies.push(body);
        return jsonResponse({ note: rev2 });
      }
      throw new Error(`Unexpected request: ${method} ${url}`);
    });

    const onNoteSaved = vi.fn();
    const { result } = renderHook(() =>
      usePaperEditor({ onNoteSaved, onNoteDeleted: vi.fn(), onToast: vi.fn() }),
    );

    await act(async () => {
      await result.current.openNote(rev1);
    });

    act(() => {
      result.current.updateTitle("新标题");
    });

    await act(async () => {
      await result.current.saveNow();
    });

    expect(editBodies).toEqual([
      {
        baseRevision: 1,
        title: "新标题",
        operations: [{ op: "move", blockId: "blk_silan", afterBlockId: null }],
      },
    ]);
    expect(result.current.saveState).toBe("saved");
    expect(result.current.error).toBeNull();
  });
});

// ============================================================================
// 5. useSilanDock Per-Space Persistence & A2 Fiber Recovery Hydration
// ============================================================================

describe("useSilanDock persistence & A2 approval recovery", () => {
  it("hydrates persisted conversations & turns?includeRecovery=1 per space, auto-loads fiber detail, and resumes with strict contract", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();

      if (url === "/api/spaces/sp_1/conversations" && method === "GET") {
        return jsonResponse({
          spaceId: "sp_1",
          conversations: [
            {
              conversationId: "conv_sp1",
              turnCount: 1,
              firstTurnAtMs: 1_000,
              lastTurnAtMs: 2_000,
              lastSpeaker: null,
              lastMode: "model",
              preview: "请帮我更新方案",
            },
          ],
        });
      }
      if (
        url.startsWith("/api/spaces/sp_1/turns?conversationId=conv_sp1&includeRecovery=1") &&
        method === "GET"
      ) {
        return jsonResponse({
          spaceId: "sp_1",
          conversationId: "conv_sp1",
          turns: [
            {
              id: "turn_1",
              conversationId: "conv_sp1",
              turnWeight: "heavyweight",
              userPrompt: "请帮我更新方案",
              assistantReply: "已准备好批量修改，请确认。",
              provider: "anthropic",
              modelId: "claude-sonnet-4-5",
              speaker: null,
              mode: "model",
              citations: [],
              createdAtMs: 2_000,
              recovery: { batchId: "batch_rec_1", suspendedFiberId: "fib_rec_1" },
            },
          ],
        });
      }
      if (url === "/api/spaces/sp_1/s2/fibers/fib_rec_1" && method === "GET") {
        return jsonResponse({
          fiber: {
            fiberId: "fib_rec_1",
            spaceId: "sp_1",
            kind: "batch_coedit",
            status: "suspended",
            batchId: "batch_rec_1",
            summary: "修改 README.md 与报价单",
            unifiedDiffs: [{ target: "README.md", diff: "- old\n+ new" }],
            authorityEpoch: 1,
            mandateFingerprint: "a".repeat(64),
            hasResumeSnapshot: true,
            targetMountRoot: "/tmp/project",
            createdAtMs: 2_000,
            updatedAtMs: 2_000,
          },
        });
      }
      if (url === "/api/spaces/sp_1/s2/fibers/fib_rec_1/resume" && method === "POST") {
        return jsonResponse({
          status: "committed",
          fiberId: "fib_rec_1",
          batchId: "batch_rec_1",
          approvalStatus: "approved",
          actionStatus: "executed",
          actionExecuted: true,
          touchedNotes: [{ noteId: "note_1", title: "季度计划", revision: 2, source: "batch_coedit" }],
        });
      }
      if (url === "/api/spaces/sp_2/conversations" && method === "GET") {
        return jsonResponse({ spaceId: "sp_2", conversations: [] });
      }
      throw new Error(`Unexpected request: ${method} ${url}`);
    });

    const onArtifactsChanged = vi.fn(async () => {});
    const onToast = vi.fn();

    const { result, rerender } = renderHook(
      ({ spaceId }: { spaceId: string | null }) =>
        useSilanDock({
          activeSpaceId: spaceId,
          contextLabel: null,
          onArtifactsChanged,
          onToast,
        }),
      { initialProps: { spaceId: "sp_1" as string | null } },
    );

    await waitFor(() => {
      expect(result.current.activeConversationId).toBe("conv_sp1");
      expect(result.current.activeApproval?.id).toBe("fib_rec_1");
    });

    expect(result.current.turns).toHaveLength(2);
    expect(result.current.activeApproval?.summary).toBe("修改 README.md 与报价单");
    expect(result.current.activeApproval?.unifiedDiffs).toEqual([
      { target: "README.md", diff: "- old\n+ new" },
    ]);
    expect(result.current.status).toBe("waiting");

    await act(async () => {
      await result.current.decideApproval("fib_rec_1", true, "批准改动");
    });

    const resumeCall = fetchSpy.mock.calls.find(([u]) => String(u).endsWith("/fib_rec_1/resume"));
    expect(JSON.parse(String(resumeCall?.[1]?.body))).toEqual({
      approved: true,
      reason: "批准改动",
    });
    expect(result.current.activeApproval).toBeNull();
    expect(result.current.status).toBe("done");
    expect(onArtifactsChanged).toHaveBeenCalledWith(["note_1"]);

    // Switching to sp_2 strictly isolates turns and conversationId
    rerender({ spaceId: "sp_2" });
    await waitFor(() => {
      expect(result.current.loadingHistory).toBe(false);
    });
    expect(result.current.activeConversationId).toBeUndefined();
    expect(result.current.turns).toEqual([]);
    expect(result.current.activeApproval).toBeNull();
  });

  it("submits a live turn, derives real costLabel from spendRecord.costUsd, and auto-fetches getFiberDetail on live suspendedFiberId", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url === "/api/spaces/sp_1/conversations" && method === "GET") {
        return jsonResponse({ spaceId: "sp_1", conversations: [] });
      }
      if (url === "/api/runtime/turn" && method === "POST") {
        return jsonResponse({
          turnId: "turn_live_1",
          runId: "run_live_1",
          conversationId: "conv_live_1",
          mode: "model",
          replyText: "请确认以下文件修改。",
          suspendedFiberId: "fib_live_9",
          batchIds: ["batch_live_9"],
          modelResult: {
            provider: "openai",
            modelId: "gpt-4.1",
            text: "请确认以下文件修改。",
            thinking: "",
            toolCalls: [],
            spendRecord: {
              id: "spnd_9",
              provider: "openai",
              model: "gpt-4.1",
              inputTokens: 500,
              outputTokens: 120,
              costUsd: 0.0042,
              pricingStatus: "known",
              recordedAtMs: 5_000,
            },
          },
        });
      }
      if (url === "/api/spaces/sp_1/s2/fibers/fib_live_9" && method === "GET") {
        return jsonResponse({
          fiber: {
            fiberId: "fib_live_9",
            spaceId: "sp_1",
            kind: "batch_coedit",
            status: "suspended",
            batchId: "batch_live_9",
            summary: "批量更新 config.json",
            unifiedDiffs: [{ target: "config.json", diff: "- a\n+ b" }],
            authorityEpoch: 1,
            mandateFingerprint: "b".repeat(64),
            hasResumeSnapshot: true,
            createdAtMs: 5_000,
            updatedAtMs: 5_000,
          },
        });
      }
      throw new Error(`Unexpected request: ${method} ${url}`);
    });

    const { result } = renderHook(() =>
      useSilanDock({
        activeSpaceId: "sp_1",
        contextLabel: null,
        onArtifactsChanged: vi.fn(async () => {}),
        onToast: vi.fn(),
      }),
    );

    await waitFor(() => expect(result.current.loadingHistory).toBe(false));

    await act(async () => {
      await result.current.submitPrompt("更新 config.json");
    });

    expect(result.current.activeConversationId).toBe("conv_live_1");
    expect(result.current.activeApproval).toMatchObject({
      id: "fib_live_9",
      summary: "批量更新 config.json",
      unifiedDiffs: [{ target: "config.json", diff: "- a\n+ b" }],
    });
    const assistantTurn = result.current.turns.find((t) => t.role === "assistant");
    expect(assistantTurn?.costLabel).toBe("$0.0042");
    expect(assistantTurn?.modelLabel).toBe("gpt-4.1");
    expect(result.current.tasks[0]?.costLabel).toBe("$0.0042");
  });
});
