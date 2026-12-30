import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createDaemon } from "../apps/daemon/src/index.ts";
import type { DaemonAuthContext, DaemonAuthRequest } from "../apps/daemon/src/types.ts";
import {
  CanvasDocumentSchema,
  JsonCanvas10FileSchema,
  NoteBacklinkSummarySchema,
  NoteDocumentSchema,
  PERSONAL_KNOWLEDGE_COMPARTMENT_ID,
  PERSONAL_KNOWLEDGE_SPACE_ID,
  SurfaceSpecV1Schema,
  WikiLintReportSchema,
  type NoteBacklinkSummary,
  type NoteDocument,
  type WikiLintReport,
  type WikiNoteStoragePort,
} from "../packages/contracts/src/index.ts";
import { createWikiNoteStoragePort, HumanBlockProtectedError } from "../packages/notes/src/index.ts";

const HUMAN_TOKEN = "tok_acj_human_sovereign_0123456789";

interface RefNoteSummary {
  id: string;
  spaceId: string;
  title: string;
  revision: number;
  blockCount: number;
  tags: string[];
  updatedAtMs: number;
}

interface ApiErrorBody {
  error?: string;
  code?: string;
}

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeHumanAuthenticator() {
  return (req: DaemonAuthRequest): DaemonAuthContext => {
    const raw = req.authorization?.replace(/^Bearer\s+/i, "").trim() ?? req.tokenHeader ?? "";
    if (raw === HUMAN_TOKEN) {
      return { ok: true, principal: "human:owner", isHuman: true, authMethod: "header" };
    }
    return { ok: false };
  };
}

async function startIsolatedDaemon(dataDir: string) {
  return createDaemon({
    dataDir,
    host: "127.0.0.1",
    port: 0,
    authenticator: makeHumanAuthenticator(),
    disableExternalHarnesses: true,
    watchS2Assets: false,
  });
}

async function apiJson<T = Record<string, unknown>>(
  baseUrl: string,
  method: string,
  routePath: string,
  body?: unknown,
): Promise<{ status: number; data: T }> {
  const headers: Record<string, string> = {
    authorization: `Bearer ${HUMAN_TOKEN}`,
  };
  if (body !== undefined) {
    headers["content-type"] = "application/json";
  }
  const res = await fetch(`${baseUrl}${routePath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = {} as T;
  try {
    data = JSON.parse(text) as T;
  } catch {
    // non-JSON body
  }
  return { status: res.status, data };
}

async function fetchSpaceNote(baseUrl: string, spaceId: string, noteId: string): Promise<NoteDocument> {
  const res = await apiJson<{ note: unknown }>(baseUrl, "GET", `/api/spaces/${spaceId}/notes/${noteId}`);
  assert.equal(res.status, 200);
  return NoteDocumentSchema.parse(res.data.note);
}

async function fetchBacklinks(baseUrl: string, noteId: string): Promise<NoteBacklinkSummary> {
  const res = await apiJson(baseUrl, "GET", `/api/wiki/pages/${noteId}/backlinks`);
  assert.equal(res.status, 200);
  return NoteBacklinkSummarySchema.parse(res.data);
}

async function fetchWikiLint(baseUrl: string): Promise<WikiLintReport> {
  const res = await apiJson(baseUrl, "GET", "/api/wiki/lint");
  assert.equal(res.status, 200);
  return WikiLintReportSchema.parse(res.data);
}

function createPersonalWikiPage(
  wikiPort: WikiNoteStoragePort,
  input: {
    title: string;
    canonicalSlug: string;
    wikiStatus?: "seed" | "growing" | "evergreen" | "active" | "archived";
    aliases?: readonly string[];
    blocks: Parameters<WikiNoteStoragePort["createWikiPage"]>[0]["blocks"];
  },
): NoteDocument {
  return wikiPort.createWikiPage({
    title: input.title,
    canonicalSlug: input.canonicalSlug,
    compartmentId: PERSONAL_KNOWLEDGE_COMPARTMENT_ID,
    spaceId: PERSONAL_KNOWLEDGE_SPACE_ID,
    ownershipMode: "personal_mountable",
    wikiStatus: input.wikiStatus ?? "growing",
    aliases: input.aliases,
    actorId: "agent:silan",
    blocks: input.blocks,
  });
}

// ============================================================================
// Journey 1: User edits date in a living note -> adjacent interactive surface
//            block & Markdown table fidelity across block edit and anchored
//            bidirectional Markdown round-trip (F-01.06, A1 #2, REG-001).
// ============================================================================

test("ACJ-1: User manually edits date in living note while preserving adjacent interactive surface block and table", async (t) => {
  const dataDir = makeTempDir("silan-acj-note-fidelity-");
  let daemon = await startIsolatedDaemon(dataDir);
  t.after(async () => {
    await daemon.close().catch(() => {});
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const spaceRes = await apiJson<{ space: { id: string } }>(daemon.url, "POST", "/api/spaces", {
    name: "冬季刊筹备",
  });
  assert.equal(spaceRes.status, 201);
  const spaceId = spaceRes.data.space.id;

  const quoteSurface = SurfaceSpecV1Schema.parse({
    version: 1,
    id: "surf_winter_quote",
    title: "冬季刊印刷报价",
    summary: "按当前印厂单价实时核价",
    primitive: {
      kind: "parameter_tuner",
      inputs: [
        { id: "unit_price", label: "单价", value: 12, min: 1, max: 200, unit: "元" },
        { id: "qty", label: "数量", value: 20, min: 1, max: 2000, unit: "份" },
      ],
      derived: [{ id: "total", label: "合计", formula: "unit_price * qty", unit: "元" }],
    },
    state: { unit_price: 12, qty: 20 },
  });
  const surfaceJson = JSON.stringify(quoteSurface);
  const vendorTableMd = [
    "| vendor | paper | unit_price |",
    "| --- | --- | --- |",
    "| 甲印厂 | 哑光纸 | 12 |",
    "| 乙印厂 | 亮光纸 | 14 |",
  ].join("\n");
  const expectedVendors = [
    { vendor: "甲印厂", paper: "哑光纸", unit_price: 12 },
    { vendor: "乙印厂", paper: "亮光纸", unit_price: 14 },
  ];

  const assertVendorBinding = async (noteId: string) => {
    const res = await apiJson<{
      evaluation: { items: Array<{ vendor: string; paper: string; unit_price: number }> };
    }>(daemon.url, "POST", `/api/spaces/${spaceId}/surfaces/evaluate-binding`, {
      binding: {
        source: "note_table",
        noteId,
        readOnly: true,
        allowArbitraryJsExpression: false,
      },
    });
    assert.equal(res.status, 200);
    assert.deepStrictEqual(res.data.evaluation.items, expectedVendors);
  };

  const createRes = await apiJson<{ note: unknown }>(
    daemon.url,
    "POST",
    `/api/spaces/${spaceId}/notes`,
    {
      title: "冬季刊核对说明",
      blocks: [
        { id: "blk_date", kind: "paragraph", content: "打样安排：原定周五打样，待印厂确认哑光纸交期。" },
        { id: "blk_quote_surface", kind: "surface", content: surfaceJson },
        { id: "blk_vendor_table", kind: "table", content: vendorTableMd },
      ],
    },
  );
  assert.equal(createRes.status, 201);
  const createdNote = NoteDocumentSchema.parse(createRes.data.note);
  assert.equal(createdNote.revision, 1);

  await t.test("1A: In-place block PATCH date edit preserves adjacent surface block, table, and note_table binding across restart", async () => {
    const patchRes = await apiJson<{ note: unknown }>(
      daemon.url,
      "PATCH",
      `/api/spaces/${spaceId}/notes/${createdNote.id}`,
      {
        baseRevision: 1,
        operations: [
          {
            op: "update",
            blockId: "blk_date",
            content: "打样安排：改为周一打样，待印厂确认哑光纸交期。",
          },
        ],
      },
    );
    assert.equal(patchRes.status, 200);
    assert.equal(NoteDocumentSchema.parse(patchRes.data.note).revision, 2);

    await daemon.close();
    daemon = await startIsolatedDaemon(dataDir);

    const reopened = await fetchSpaceNote(daemon.url, spaceId, createdNote.id);
    assert.equal(reopened.revision, 2);
    assert.equal(reopened.blocks.length, 3);
    assert.equal(reopened.blocks[0]!.id, "blk_date");
    assert.equal(reopened.blocks[0]!.content, "打样安排：改为周一打样，待印厂确认哑光纸交期。");
    assert.equal(reopened.blocks[1]!.id, "blk_quote_surface");
    assert.equal(reopened.blocks[1]!.kind, "surface");
    assert.equal(reopened.blocks[1]!.content, surfaceJson);
    assert.equal(reopened.blocks[2]!.id, "blk_vendor_table");
    assert.equal(reopened.blocks[2]!.kind, "table");
    assert.equal(reopened.blocks[2]!.content, vendorTableMd);

    await assertVendorBinding(createdNote.id);
  });

  await t.test("1B: Anchored Markdown export (with CRLF) -> edit only date -> import preserves adjacent surface block, attribution, and table", async () => {
    const mdRes = await apiJson<{
      revision: number;
      includeAnchors: boolean;
      markdown: string;
    }>(daemon.url, "GET", `/api/spaces/${spaceId}/notes/${createdNote.id}/markdown`);
    assert.equal(mdRes.status, 200);
    assert.equal(mdRes.data.includeAnchors, true);
    assert.equal(mdRes.data.revision, 2);
    assert.ok(mdRes.data.markdown.includes("<!-- silan:block id=blk_date "));
    assert.ok(mdRes.data.markdown.includes("<!-- silan:block id=blk_quote_surface "));
    assert.ok(mdRes.data.markdown.includes("<!-- silan:block id=blk_vendor_table "));
    assert.ok(mdRes.data.markdown.includes("240 元"));
    assert.equal(mdRes.data.markdown.includes('"primitive"'), false);

    // Edit ONLY the date string and convert line endings to CRLF before re-importing.
    const editedMdCrlf = mdRes.data.markdown
      .replace("改为周一打样", "改为周三打样")
      .replace(/\n/g, "\r\n");
    assert.notEqual(editedMdCrlf, mdRes.data.markdown);

    const importRes = await apiJson<{ note: unknown }>(
      daemon.url,
      "POST",
      `/api/spaces/${spaceId}/notes/${createdNote.id}/import-markdown`,
      {
        baseRevision: mdRes.data.revision,
        markdown: editedMdCrlf,
      },
    );
    assert.equal(importRes.status, 200);

    await daemon.close();
    daemon = await startIsolatedDaemon(dataDir);

    const after = await fetchSpaceNote(daemon.url, spaceId, createdNote.id);
    assert.equal(after.revision, 3);
    assert.equal(
      after.blocks.length,
      3,
      `Untouched surface block must not fragment into extra blocks; got kinds=${JSON.stringify(after.blocks.map((b) => ({ id: b.id, kind: b.kind })))}`,
    );

    const dateBlk = after.blocks.find((b) => b.id === "blk_date");
    const surfaceBlk = after.blocks.find((b) => b.id === "blk_quote_surface");
    const tableBlk = after.blocks.find((b) => b.id === "blk_vendor_table");

    assert.equal(dateBlk?.content, "打样安排：改为周三打样，待印厂确认哑光纸交期。");
    assert.equal(surfaceBlk?.kind, "surface");
    assert.equal(surfaceBlk?.content, surfaceJson);
    assert.equal(surfaceBlk?.author, "user");
    assert.equal(surfaceBlk?.attribution.revision, 1);
    assert.equal(SurfaceSpecV1Schema.safeParse(JSON.parse(surfaceBlk!.content)).success, true);
    assert.equal(tableBlk?.kind, "table");
    assert.equal(tableBlk?.content, vendorTableMd);

    await assertVendorBinding(createdNote.id);
  });

  await t.test("1C: Surface ownership preservation, non-swallowing trailing paragraph, and safe rejection of modified/duplicate/cross-doc anchors", async () => {
    // Add a silan-authored surface block to verify attribution retention and trailing unanchored paragraph isolation.
    const checklistSurface = SurfaceSpecV1Schema.parse({
      version: 1,
      id: "surf_proof_checks",
      title: "印前检查项",
      primitive: {
        kind: "checklist_plan",
        items: [
          { id: "chk_color", label: "校对专色打样", checked: true },
          { id: "chk_paper", label: "确认 120g 哑光纸到货", checked: false },
        ],
      },
    });
    const checklistJson = JSON.stringify(checklistSurface);

    const withSilanSurface = daemon.noteStore.applyEdits(createdNote.id, {
      spaceId,
      baseRevision: 3,
      author: "silan",
      actorId: "agent:silan",
      operations: [
        {
          op: "insert",
          id: "blk_silan_surface",
          afterBlockId: "blk_quote_surface",
          kind: "surface",
          content: checklistJson,
          sourceRef: "turn:surface-audit-1",
        },
      ],
    });
    assert.equal(withSilanSurface.revision, 4);

    const exportedRev4 = await apiJson<{ revision: number; markdown: string }>(
      daemon.url,
      "GET",
      `/api/spaces/${spaceId}/notes/${createdNote.id}/markdown`,
    );
    assert.equal(exportedRev4.status, 200);

    // Insert a brand-new unanchored paragraph immediately after the silan surface block.
    const trailingPara = "补充说明：请印厂附带两张哑光纸样。";
    const withTrailingPara = exportedRev4.data.markdown.replace(
      "<!-- silan:block id=blk_vendor_table ",
      `${trailingPara}\n\n<!-- silan:block id=blk_vendor_table `,
    );
    const importWithPara = await apiJson<{ note: unknown }>(
      daemon.url,
      "POST",
      `/api/spaces/${spaceId}/notes/${createdNote.id}/import-markdown`,
      { baseRevision: 4, markdown: withTrailingPara },
    );
    assert.equal(importWithPara.status, 200);
    const rev5 = NoteDocumentSchema.parse(importWithPara.data.note);
    assert.equal(rev5.revision, 5);
    assert.equal(rev5.blocks.length, 5);

    const preservedSilan = rev5.blocks.find((b) => b.id === "blk_silan_surface");
    assert.equal(preservedSilan?.kind, "surface");
    assert.equal(preservedSilan?.content, checklistJson);
    assert.equal(preservedSilan?.author, "silan");
    assert.equal(preservedSilan?.attribution.actorId, "agent:silan");
    assert.equal(preservedSilan?.attribution.sourceRef, "turn:surface-audit-1");
    assert.equal(preservedSilan?.attribution.revision, 4);
    assert.equal(rev5.blocks[3]?.kind, "paragraph");
    assert.equal(rev5.blocks[3]?.content, trailingPara);

    const exportedRev5 = await apiJson<{ revision: number; markdown: string }>(
      daemon.url,
      "GET",
      `/api/spaces/${spaceId}/notes/${createdNote.id}/markdown`,
    );
    assert.equal(exportedRev5.status, 200);

    // Negative 1: Modifying rendered surface projection under its anchor -> 400 with clear feedback, rev 5 preserved.
    const tamperedSurfaceMd = exportedRev5.data.markdown.replace("240 元", "300 元");
    const tamperedRes = await apiJson<ApiErrorBody>(
      daemon.url,
      "POST",
      `/api/spaces/${spaceId}/notes/${createdNote.id}/import-markdown`,
      { baseRevision: 5, markdown: tamperedSurfaceMd },
    );
    assert.equal(tamperedRes.status, 400);
    assert.equal(tamperedRes.data.code, "note_validation_error");
    assert.ok(tamperedRes.data.error?.includes("SurfaceBlockReadOnlyInMarkdown"));
    assert.ok(tamperedRes.data.error?.includes("blk_quote_surface"));

    // Negative 2: Non-user modifying user-authored surface projection -> HumanBlockProtectedError, rev 5 preserved.
    assert.throws(
      () =>
        daemon.noteStore.importMarkdownIntoNote(createdNote.id, {
          spaceId,
          baseRevision: 5,
          markdown: tamperedSurfaceMd,
          author: "silan",
          actorId: "agent:silan",
        }),
      HumanBlockProtectedError,
    );

    // Negative 3: Duplicate surface anchor -> 400 DuplicateBlockAnchor, rev 5 preserved.
    const surfaceSegmentStart = exportedRev5.data.markdown.indexOf("<!-- silan:block id=blk_quote_surface ");
    const surfaceSegmentEnd = exportedRev5.data.markdown.indexOf("<!-- silan:block id=blk_silan_surface ");
    const duplicatedSurfaceMd = `${exportedRev5.data.markdown}\n\n${exportedRev5.data.markdown.slice(surfaceSegmentStart, surfaceSegmentEnd).trim()}`;
    const dupRes = await apiJson<ApiErrorBody>(
      daemon.url,
      "POST",
      `/api/spaces/${spaceId}/notes/${createdNote.id}/import-markdown`,
      { baseRevision: 5, markdown: duplicatedSurfaceMd },
    );
    assert.equal(dupRes.status, 400);
    assert.equal(dupRes.data.code, "note_validation_error");
    assert.ok(dupRes.data.error?.includes("DuplicateBlockAnchor"));

    // Verify note remained completely unchanged at rev 5 with original surface JSON intact.
    const unchanged = await fetchSpaceNote(daemon.url, spaceId, createdNote.id);
    assert.equal(unchanged.revision, 5);
    assert.equal(unchanged.blocks.find((b) => b.id === "blk_quote_surface")?.content, surfaceJson);

    // Negative 4: Cross-document surface anchor reuse into another note -> 400 SurfaceBlockAnchorNotFound.
    const otherCreate = await apiJson<{ note: unknown }>(
      daemon.url,
      "POST",
      `/api/spaces/${spaceId}/notes`,
      {
        title: "另一份空白笔记",
        blocks: [{ id: "blk_other_1", kind: "paragraph", content: "初始内容。" }],
      },
    );
    assert.equal(otherCreate.status, 201);
    const otherNote = NoteDocumentSchema.parse(otherCreate.data.note);

    const crossDocRes = await apiJson<ApiErrorBody>(
      daemon.url,
      "POST",
      `/api/spaces/${spaceId}/notes/${otherNote.id}/import-markdown`,
      { baseRevision: 1, markdown: exportedRev5.data.markdown },
    );
    assert.equal(crossDocRes.status, 400);
    assert.equal(crossDocRes.data.code, "note_validation_error");
    assert.ok(crossDocRes.data.error?.includes("SurfaceBlockAnchorNotFound"));
    assert.ok(crossDocRes.data.error?.includes("blk_quote_surface"));
    assert.equal((await fetchSpaceNote(daemon.url, spaceId, otherNote.id)).revision, 1);

    // Unanchored export/import semantics remain intact: plain Markdown imports cleanly without forging surfaces.
    const plainExport = await apiJson<{ includeAnchors: boolean; markdown: string }>(
      daemon.url,
      "GET",
      `/api/spaces/${spaceId}/notes/${createdNote.id}/markdown?includeAnchors=false`,
    );
    assert.equal(plainExport.status, 200);
    assert.equal(plainExport.data.includeAnchors, false);
    assert.equal(plainExport.data.markdown.includes("<!-- silan:block"), false);

    const unanchoredImport = await apiJson<{ note: unknown }>(
      daemon.url,
      "POST",
      `/api/spaces/${spaceId}/notes/${otherNote.id}/import-markdown`,
      { baseRevision: 1, markdown: plainExport.data.markdown },
    );
    assert.equal(unanchoredImport.status, 200);
    const otherAfterPlain = NoteDocumentSchema.parse(unanchoredImport.data.note);
    assert.equal(otherAfterPlain.revision, 2);
    assert.equal(otherAfterPlain.blocks.some((b) => b.kind === "surface"), false);
    assert.ok(otherAfterPlain.blocks.some((b) => b.kind === "heading" && b.content === "冬季刊印刷报价"));
    assert.ok(otherAfterPlain.blocks.some((b) => b.kind === "table" && b.content.includes("甲印厂")));
  });
});

// ============================================================================
// Journey 2: Reopening canvas after editing referenced original notes
//            (same-space note + mounted personal daily note) reflects latest
//            note versions, live note_table binding, .canvas round-trip, and
//            clean unmount/delete boundaries.
// ============================================================================

test("ACJ-2: Reopening canvas after editing referenced notes reflects latest revisions, bindings, and unmount/delete cleanup", async (t) => {
  const dataDir = makeTempDir("silan-acj-canvas-ref-");
  let daemon = await startIsolatedDaemon(dataDir);
  t.after(async () => {
    await daemon.close().catch(() => {});
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const spaceRes = await apiJson<{ space: { id: string } }>(daemon.url, "POST", "/api/spaces", {
    name: "开源选型调研",
  });
  assert.equal(spaceRes.status, 201);
  const spaceId = spaceRes.data.space.id;

  const noteCreateRes = await apiJson<{ note: unknown }>(
    daemon.url,
    "POST",
    `/api/spaces/${spaceId}/notes`,
    {
      title: "方案决策稿 v1",
      tags: ["research"],
      blocks: [
        { id: "blk_summary", kind: "paragraph", content: "初版结论：暂选 Beta 方案。" },
        {
          id: "blk_scores",
          kind: "table",
          content: "| candidate | score |\n| --- | --- |\n| Alpha | 70 |\n| Beta | 85 |",
        },
      ],
    },
  );
  assert.equal(noteCreateRes.status, 201);
  const decisionNoteV1 = NoteDocumentSchema.parse(noteCreateRes.data.note);

  const dailyCreateRes = await apiJson<{ note: unknown }>(
    daemon.url,
    "PUT",
    "/api/today/note/2026-12-26",
    {
      title: "Today · 2026-12-26",
      blocks: [{ id: "blk_daily_1", kind: "paragraph", content: "今日启动开源执行器对比。" }],
    },
  );
  assert.equal(dailyCreateRes.status, 200);
  const dailyNoteV1 = NoteDocumentSchema.parse(dailyCreateRes.data.note);

  const mountRes = await apiJson(daemon.url, "PUT", `/api/notes/${dailyNoteV1.id}/mounts`, {
    mounts: [{ spaceId, mountScope: "page" }],
  });
  assert.equal(mountRes.status, 200);

  const boundSurface = SurfaceSpecV1Schema.parse({
    version: 1,
    id: "surf_candidate_board",
    title: "候选方案评分表",
    primitive: {
      kind: "structured_table",
      columns: [
        { key: "candidate", label: "Candidate" },
        { key: "score", label: "Score", align: "right", format: "number" },
      ],
      rows: [
        { candidate: "Alpha", score: 70 },
        { candidate: "Beta", score: 85 },
      ],
    },
    binding: {
      source: "note_table",
      noteId: decisionNoteV1.id,
      spaceId,
      readOnly: true,
      allowArbitraryJsExpression: false,
      refreshMode: "on_open",
      sortBy: { field: "score", direction: "desc" },
    },
  });

  const canvasCreateRes = await apiJson<{ canvas: unknown }>(
    daemon.url,
    "POST",
    `/api/spaces/${spaceId}/canvases`,
    {
      id: "cnv_research_board",
      title: "调研证据板",
      kind: "evidence_board",
      nodes: [
        {
          id: "n_decision",
          type: "text",
          x: 0,
          y: 0,
          width: 320,
          height: 200,
          text: "核心决策稿引用节点",
          silan: { refNoteId: decisionNoteV1.id, surfaceSpec: boundSurface },
        },
        {
          id: "n_daily",
          type: "text",
          x: 380,
          y: 0,
          width: 280,
          height: 160,
          text: "Today 挂载记录引用节点",
          silan: { refNoteId: dailyNoteV1.id },
        },
      ],
      edges: [{ id: "e_ctx", fromNode: "n_daily", toNode: "n_decision", label: "来源记录" }],
    },
  );
  assert.equal(canvasCreateRes.status, 201);

  await t.test("2A: Editing referenced notes -> restart -> reopening canvas resolves latest revisions, live note_table, and .canvas round-trip", async () => {
    const openV1 = await apiJson<{ canvas: unknown; refNotes: Record<string, RefNoteSummary> }>(
      daemon.url,
      "GET",
      `/api/spaces/${spaceId}/canvases/cnv_research_board`,
    );
    assert.equal(openV1.status, 200);
    assert.equal(openV1.data.refNotes[decisionNoteV1.id]?.revision, 1);
    assert.equal(openV1.data.refNotes[decisionNoteV1.id]?.title, "方案决策稿 v1");
    assert.equal(openV1.data.refNotes[decisionNoteV1.id]?.blockCount, 2);
    assert.equal(openV1.data.refNotes[dailyNoteV1.id]?.revision, 1);
    assert.equal(openV1.data.refNotes[dailyNoteV1.id]?.blockCount, 1);

    const editDecisionRes = await apiJson<{ note: unknown }>(
      daemon.url,
      "PATCH",
      `/api/spaces/${spaceId}/notes/${decisionNoteV1.id}`,
      {
        baseRevision: 1,
        title: "方案决策稿 v2（含翻案前提）",
        tags: ["research", "revised"],
        operations: [
          {
            op: "update",
            blockId: "blk_scores",
            content:
              "| candidate | score |\n| --- | --- |\n| Alpha | 92 |\n| Beta | 85 |\n| Gamma | 88 |",
          },
          {
            op: "insert",
            id: "blk_revisit",
            afterBlockId: "blk_scores",
            kind: "paragraph",
            content: "翻案前提：延迟预算放宽至 50ms 后优先采用 Alpha。",
          },
        ],
      },
    );
    assert.equal(editDecisionRes.status, 200);
    assert.equal(NoteDocumentSchema.parse(editDecisionRes.data.note).revision, 2);

    const editDailyRes = await apiJson<{ note: unknown }>(
      daemon.url,
      "PUT",
      "/api/today/note/2026-12-26",
      {
        baseRevision: 1,
        title: "Today · 2026-12-26（已复核）",
        blocks: [
          { id: "blk_daily_1", kind: "paragraph", content: "今日启动开源执行器对比。" },
          { id: "blk_daily_2", kind: "paragraph", content: "已将复核结果写回方案决策稿 v2。" },
        ],
      },
    );
    assert.equal(editDailyRes.status, 200);
    assert.equal(NoteDocumentSchema.parse(editDailyRes.data.note).revision, 2);

    await daemon.close();
    daemon = await startIsolatedDaemon(dataDir);

    const reopenV2 = await apiJson<{ canvas: unknown; refNotes: Record<string, RefNoteSummary> }>(
      daemon.url,
      "GET",
      `/api/spaces/${spaceId}/canvases/cnv_research_board`,
    );
    assert.equal(reopenV2.status, 200);
    const canvasV2 = CanvasDocumentSchema.parse(reopenV2.data.canvas);
    const decisionNode = canvasV2.nodes.find((n) => n.id === "n_decision");
    assert.equal(decisionNode?.silan?.refNoteId, decisionNoteV1.id);
    assert.equal(decisionNode?.silan?.surfaceSpec?.binding?.noteId, decisionNoteV1.id);

    const refDecisionV2 = reopenV2.data.refNotes[decisionNoteV1.id];
    assert.ok(refDecisionV2);
    assert.equal(refDecisionV2.revision, 2);
    assert.equal(refDecisionV2.title, "方案决策稿 v2（含翻案前提）");
    assert.equal(refDecisionV2.blockCount, 3);
    assert.deepStrictEqual(refDecisionV2.tags, ["research", "revised"]);
    assert.ok(refDecisionV2.updatedAtMs >= decisionNoteV1.updatedAtMs);

    const refDailyV2 = reopenV2.data.refNotes[dailyNoteV1.id];
    assert.ok(refDailyV2);
    assert.equal(refDailyV2.revision, 2);
    assert.equal(refDailyV2.title, "Today · 2026-12-26（已复核）");
    assert.equal(refDailyV2.blockCount, 2);

    const evalV2 = await apiJson<{
      evaluation: { items: Array<{ candidate: string; score: number }> };
    }>(daemon.url, "POST", `/api/spaces/${spaceId}/surfaces/evaluate-binding`, {
      binding: decisionNode!.silan!.surfaceSpec!.binding,
    });
    assert.equal(evalV2.status, 200);
    assert.deepStrictEqual(evalV2.data.evaluation.items, [
      { candidate: "Alpha", score: 92 },
      { candidate: "Gamma", score: 88 },
      { candidate: "Beta", score: 85 },
    ]);

    const exportRes = await apiJson(
      daemon.url,
      "GET",
      `/api/spaces/${spaceId}/canvases/cnv_research_board/export.canvas`,
    );
    assert.equal(exportRes.status, 200);
    const exportedCanvas = JsonCanvas10FileSchema.parse(exportRes.data);

    const reimportRes = await apiJson<{ canvas: { id: string } }>(
      daemon.url,
      "POST",
      `/api/spaces/${spaceId}/canvases/import`,
      { title: "调研证据板（重导副本）", canvas: exportedCanvas },
    );
    assert.equal(reimportRes.status, 201);

    const openCopy = await apiJson<{ canvas: unknown; refNotes: Record<string, RefNoteSummary> }>(
      daemon.url,
      "GET",
      `/api/spaces/${spaceId}/canvases/${reimportRes.data.canvas.id}`,
    );
    assert.equal(openCopy.status, 200);
    assert.equal(openCopy.data.refNotes[decisionNoteV1.id]?.revision, 2);
    assert.equal(openCopy.data.refNotes[decisionNoteV1.id]?.title, "方案决策稿 v2（含翻案前提）");
  });

  await t.test("2B: Unmounting mounted note hides refNote; deleting original note clears refNoteId and returns 404 on binding", async () => {
    const unmountRes = await apiJson(daemon.url, "PUT", `/api/notes/${dailyNoteV1.id}/mounts`, {
      mounts: [],
    });
    assert.equal(unmountRes.status, 200);

    const afterUnmount = await apiJson<{ refNotes: Record<string, RefNoteSummary> }>(
      daemon.url,
      "GET",
      `/api/spaces/${spaceId}/canvases/cnv_research_board`,
    );
    assert.equal(afterUnmount.status, 200);
    assert.equal(afterUnmount.data.refNotes[dailyNoteV1.id], undefined);
    assert.equal(afterUnmount.data.refNotes[decisionNoteV1.id]?.revision, 2);

    const delNoteRes = await apiJson<{ deleted: boolean }>(
      daemon.url,
      "DELETE",
      `/api/spaces/${spaceId}/notes/${decisionNoteV1.id}`,
    );
    assert.equal(delNoteRes.status, 200);
    assert.equal(delNoteRes.data.deleted, true);

    const afterDelete = await apiJson<{ canvas: unknown; refNotes: Record<string, RefNoteSummary> }>(
      daemon.url,
      "GET",
      `/api/spaces/${spaceId}/canvases/cnv_research_board`,
    );
    assert.equal(afterDelete.status, 200);
    const canvasAfterDel = CanvasDocumentSchema.parse(afterDelete.data.canvas);
    assert.equal(canvasAfterDel.nodes.find((n) => n.id === "n_decision")?.silan?.refNoteId, undefined);
    assert.equal(afterDelete.data.refNotes[decisionNoteV1.id], undefined);

    const bindingDeletedRes = await apiJson(
      daemon.url,
      "POST",
      `/api/spaces/${spaceId}/surfaces/evaluate-binding`,
      {
        binding: {
          source: "note_table",
          noteId: decisionNoteV1.id,
          readOnly: true,
          allowArbitraryJsExpression: false,
        },
      },
    );
    assert.equal(bindingDeletedRes.status, 404);
  });
});

// ============================================================================
// Journey 3: Cross-page Wiki links after editing or deleting the target page
//            conform to backlinks & /api/wiki/lint contracts.
// ============================================================================

test("ACJ-3: Cross-page Wiki links conform to backlinks and /api/wiki/lint contracts after editing or deleting target pages", async (t) => {
  const dataDir = makeTempDir("silan-acj-wiki-links-");
  let daemon = await startIsolatedDaemon(dataDir);
  t.after(async () => {
    await daemon.close().catch(() => {});
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  await t.test("3A: Editing target body preserves links; deleting target marks cross-page Wiki & Today links unresolved across restart; recreating target re-resolves", async () => {
    const wikiPort = createWikiNoteStoragePort(daemon.noteStore);

    const paperSpec = createPersonalWikiPage(wikiPort, {
      title: "冬季刊纸张规格",
      canonicalSlug: "winter-paper-spec",
      blocks: [
        { id: "blk_ps_1", kind: "heading", headingLevel: 1, content: "哑光参数" },
        { id: "blk_ps_2", kind: "paragraph", content: "默认采用 120g 哑光纸。" },
      ],
    });

    const indexPage = createPersonalWikiPage(wikiPort, {
      title: "冬季刊索引",
      canonicalSlug: "winter-index",
      blocks: [
        {
          id: "blk_idx_1",
          kind: "paragraph",
          content: "印厂核对见 [[winter-paper-spec#哑光参数|纸张规格]]。",
        },
      ],
    });

    const dailyRes = await apiJson<{ note: unknown }>(
      daemon.url,
      "PUT",
      "/api/today/note/2026-12-26",
      {
        title: "Today · 2026-12-26",
        blocks: [
          { id: "blk_td_1", kind: "paragraph", content: "今日跟进 [[winter-paper-spec]] 的交付。" },
        ],
      },
    );
    assert.equal(dailyRes.status, 200);
    const dailyNote = NoteDocumentSchema.parse(dailyRes.data.note);

    const initTargetBl = await fetchBacklinks(daemon.url, paperSpec.id);
    assert.equal(initTargetBl.incoming.length, 2);
    assert.deepStrictEqual(
      initTargetBl.incoming.map((l) => l.srcNoteId).sort(),
      [dailyNote.id, indexPage.id].sort(),
    );

    const initLint = await fetchWikiLint(daemon.url);
    assert.equal(initLint.unresolvedCount, 0);
    assert.equal(initLint.orphanCount, 0);

    const editBodyRes = await apiJson<{ note: unknown }>(
      daemon.url,
      "POST",
      `/api/notes/${paperSpec.id}/edits`,
      {
        baseRevision: 1,
        operations: [
          { op: "update", blockId: "blk_ps_2", content: "更新为 135g 哑光纸，防灯下反光。" },
        ],
      },
    );
    assert.equal(editBodyRes.status, 200);

    const afterEditBl = await fetchBacklinks(daemon.url, paperSpec.id);
    assert.equal(afterEditBl.incoming.length, 2);
    assert.ok(afterEditBl.incoming.every((l) => l.resolved && l.dstNoteId === paperSpec.id));

    const deleteRes = await apiJson<{ deleted: boolean }>(
      daemon.url,
      "DELETE",
      `/api/notes/${paperSpec.id}`,
    );
    assert.equal(deleteRes.status, 200);
    assert.equal(deleteRes.data.deleted, true);

    assert.equal(
      (await apiJson(daemon.url, "GET", `/api/wiki/pages/${paperSpec.id}/backlinks`)).status,
      404,
    );

    await daemon.close();
    daemon = await startIsolatedDaemon(dataDir);

    const idxBlAfterDel = await fetchBacklinks(daemon.url, indexPage.id);
    assert.equal(idxBlAfterDel.outgoing.length, 1);
    assert.equal(idxBlAfterDel.outgoing[0]!.resolved, false);
    assert.equal(idxBlAfterDel.outgoing[0]!.dstNoteId, null);
    assert.equal(idxBlAfterDel.outgoing[0]!.dstCompartmentId, null);
    assert.deepStrictEqual(idxBlAfterDel.unresolvedTargets, ["winter-paper-spec"]);

    const dailyBlAfterDel = await fetchBacklinks(daemon.url, dailyNote.id);
    assert.equal(dailyBlAfterDel.outgoing.length, 1);
    assert.equal(dailyBlAfterDel.outgoing[0]!.resolved, false);
    assert.equal(dailyBlAfterDel.outgoing[0]!.dstNoteId, null);
    assert.deepStrictEqual(dailyBlAfterDel.unresolvedTargets, ["winter-paper-spec"]);

    const lintAfterDel = await fetchWikiLint(daemon.url);
    assert.equal(lintAfterDel.unresolvedCount, 1);
    assert.ok(
      lintAfterDel.issues.some(
        (i) => i.kind === "unresolved_link" && i.noteId === indexPage.id && i.target === "winter-paper-spec",
      ),
    );

    const replacement = createPersonalWikiPage(createWikiNoteStoragePort(daemon.noteStore), {
      title: "冬季刊纸张规格（重建版）",
      canonicalSlug: "winter-paper-spec",
      blocks: [{ id: "blk_ps_new", kind: "paragraph", content: "重建后的纸张规格说明。" }],
    });

    const repBl = await fetchBacklinks(daemon.url, replacement.id);
    assert.equal(repBl.incoming.length, 2);
    assert.deepStrictEqual(
      repBl.incoming.map((l) => l.srcNoteId).sort(),
      [dailyNote.id, indexPage.id].sort(),
    );
    assert.equal((await fetchWikiLint(daemon.url)).unresolvedCount, 0);
  });

  await t.test("3B: Renaming target title keeps slug & existing alias resolved, invalidates stale title-only links, respects visibility scope, and reconnects on recreate", async () => {
    const wikiPort = createWikiNoteStoragePort(daemon.noteStore);

    const menuTarget = createPersonalWikiPage(wikiPort, {
      title: "春季菜单",
      canonicalSlug: "spring-menu",
      aliases: ["春季主菜单"],
      blocks: [{ id: "blk_m_1", kind: "paragraph", content: "春季限定饮品与点心清单。" }],
    });

    const shopDirectory = createPersonalWikiPage(wikiPort, {
      title: "门店目录",
      canonicalSlug: "shop-directory",
      blocks: [
        {
          id: "blk_dir_1",
          kind: "paragraph",
          content: "稳定 slug [[spring-menu]]；保留别名 [[春季主菜单]]；旧标题 [[春季菜单]]。",
        },
      ],
    });

    const seasonalOps = createPersonalWikiPage(wikiPort, {
      title: "季节运营备忘",
      canonicalSlug: "seasonal-ops",
      blocks: [{ id: "blk_ops_1", kind: "paragraph", content: "备料参考 [[春季菜单]]。" }],
    });

    const beforeRename = await fetchBacklinks(daemon.url, shopDirectory.id);
    assert.equal(beforeRename.outgoing.length, 3);
    assert.ok(beforeRename.outgoing.every((l) => l.resolved && l.dstNoteId === menuTarget.id));
    assert.deepStrictEqual(beforeRename.unresolvedTargets, []);

    // Rename menuTarget from "春季菜单" -> "夏季菜单" (slug "spring-menu" and alias "春季主菜单" stay; old title has no alias).
    const renameRes = await apiJson<{ note: unknown }>(
      daemon.url,
      "POST",
      `/api/notes/${menuTarget.id}/edits`,
      {
        baseRevision: 1,
        title: "夏季菜单",
        operations: [{ op: "update", blockId: "blk_m_1", content: "改为夏季限定饮品清单。" }],
      },
    );
    assert.equal(renameRes.status, 200);

    const afterRename = await fetchBacklinks(daemon.url, shopDirectory.id);
    const slugLink = afterRename.outgoing.find((l) => l.rawTarget === "spring-menu");
    const aliasLink = afterRename.outgoing.find((l) => l.rawTarget === "春季主菜单");
    const titleLink = afterRename.outgoing.find((l) => l.rawTarget === "春季菜单");

    assert.equal(slugLink?.resolved, true);
    assert.equal(slugLink?.dstNoteId, menuTarget.id);
    assert.equal(aliasLink?.resolved, true);
    assert.equal(aliasLink?.dstNoteId, menuTarget.id);

    assert.equal(titleLink?.resolved, false);
    assert.equal(titleLink?.dstNoteId, null);
    assert.equal(titleLink?.dstCompartmentId, null);
    assert.deepStrictEqual(afterRename.unresolvedTargets, ["春季菜单"]);

    const opsAfterRename = await fetchBacklinks(daemon.url, seasonalOps.id);
    assert.equal(opsAfterRename.outgoing[0]?.resolved, false);
    assert.equal(opsAfterRename.outgoing[0]?.dstNoteId, null);

    const lintAfterRename = await fetchWikiLint(daemon.url);
    assert.ok(
      lintAfterRename.issues.some(
        (i) => i.kind === "unresolved_link" && i.noteId === shopDirectory.id && i.target === "春季菜单",
      ),
    );
    assert.ok(
      lintAfterRename.issues.some(
        (i) => i.kind === "unresolved_link" && i.noteId === seasonalOps.id && i.target === "春季菜单",
      ),
    );

    // Visibility guard 1: an unrelated space_exclusive note with the old title MUST NOT hijack personal links.
    const isolatedSpace = await apiJson<{ space: { id: string } }>(daemon.url, "POST", "/api/spaces", {
      name: "独立隔离空间",
    });
    assert.equal(isolatedSpace.status, 201);
    const isolatedNoteRes = await apiJson<{ note: unknown }>(
      daemon.url,
      "POST",
      `/api/spaces/${isolatedSpace.data.space.id}/notes`,
      {
        title: "春季菜单",
        blocks: [{ id: "blk_iso_1", kind: "paragraph", content: "独立空间内部草案。" }],
      },
    );
    assert.equal(isolatedNoteRes.status, 201);
    const afterIsolated = await fetchBacklinks(daemon.url, shopDirectory.id);
    assert.equal(afterIsolated.outgoing.find((l) => l.rawTarget === "春季菜单")?.resolved, false);

    // Visibility guard 2: shared_snapshot source whose same-compartment target renames away MUST NOT fall back to personal_mountable.
    createPersonalWikiPage(wikiPort, {
      title: "共享隔离目标",
      canonicalSlug: "shared-isolation-target",
      blocks: [{ id: "blk_p_iso", kind: "paragraph", content: "个人 Wiki 同名页。" }],
    });
    const sharedTarget = daemon.noteStore.createNote({
      spaceId: "spc_partner_iso",
      compartmentId: "cmp_partner_iso",
      ownershipMode: "shared_snapshot",
      title: "共享隔离目标",
      author: "user",
      actorId: "human:owner",
      blocks: [{ id: "blk_st_1", kind: "paragraph", content: "共享快照内原页。" }],
    });
    const sharedSource = daemon.noteStore.createNote({
      spaceId: "spc_partner_iso",
      compartmentId: "cmp_partner_iso",
      ownershipMode: "shared_snapshot",
      title: "共享快照引用页",
      author: "user",
      actorId: "human:owner",
      blocks: [{ id: "blk_ss_1", kind: "paragraph", content: "引用 [[共享隔离目标]]。" }],
    });
    assert.equal(daemon.noteStore.listBacklinks(sharedSource.id).outgoing[0]?.dstNoteId, sharedTarget.id);
    daemon.noteStore.applyEdits(sharedTarget.id, {
      baseRevision: 1,
      title: "共享隔离目标（改名）",
      author: "user",
      actorId: "human:owner",
      operations: [],
    });
    const sharedBlAfterRename = daemon.noteStore.listBacklinks(sharedSource.id);
    assert.equal(sharedBlAfterRename.outgoing[0]?.resolved, false);
    assert.equal(sharedBlAfterRename.outgoing[0]?.dstNoteId, null);

    // Recreating a visible personal_mountable Wiki page titled "春季菜单" reconnects all stale incoming links.
    const newSpringMenu = createPersonalWikiPage(wikiPort, {
      title: "春季菜单",
      canonicalSlug: "spring-menu-2027",
      wikiStatus: "seed",
      blocks: [{ id: "blk_new_spring", kind: "paragraph", content: "新版春季菜单草案。" }],
    });

    const afterNewSpring = await fetchBacklinks(daemon.url, shopDirectory.id);
    const reboundTitleLink = afterNewSpring.outgoing.find((l) => l.rawTarget === "春季菜单");
    assert.equal(reboundTitleLink?.resolved, true);
    assert.equal(reboundTitleLink?.dstNoteId, newSpringMenu.id);

    const opsRebound = await fetchBacklinks(daemon.url, seasonalOps.id);
    assert.equal(opsRebound.outgoing[0]?.resolved, true);
    assert.equal(opsRebound.outgoing[0]?.dstNoteId, newSpringMenu.id);
    assert.equal(
      (await fetchWikiLint(daemon.url)).issues.some((i) => i.kind === "unresolved_link" && i.target === "春季菜单"),
      false,
    );
  });
});
