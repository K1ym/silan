import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import module from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";
import { getSchema } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";

const srcRoot = path.resolve(import.meta.dirname, "../src");

module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) {
      const base = path.join(srcRoot, specifier.slice(2));
      for (const candidate of [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts")]) {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return { url: pathToFileURL(candidate).href, shortCircuit: true };
        }
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.startsWith("file:") && url.endsWith(".tsx")) {
      const filePath = fileURLToPath(url);
      const raw = fs.readFileSync(filePath, "utf8");
      const out = ts.transpileModule(raw, {
        fileName: filePath,
        compilerOptions: {
          jsx: ts.JsxEmit.ReactJSX,
          module: ts.ModuleKind.ESNext,
          target: ts.ScriptTarget.ES2022,
        },
      });
      return { format: "module", source: out.outputText, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

const {
  escapeGfmTableCell,
  gfmTableToTiptap,
  isGfmSeparatorRow,
  NoteTableKit,
  splitGfmTableRow,
  tiptapTableToGfm,
} = await import("../src/features/notes/noteTableCodec.ts");
const {
  noteBlocksToTiptapDoc,
  SilanBlockMetaExtension,
  tiptapDocToNoteBlocks,
} = await import("../src/features/notes/noteBlockAdapter.ts");
const { diffBlocksToNoteEditOps } = await import("../src/features/notes/noteBlockDiff.ts");
const {
  countNoteWords,
  createNoteEditorExtensions,
  extractPlainTextFromDoc,
  formatNoteWordCount,
  NOTE_LINK_CONFIG,
  sanitizeLinkHref,
  shouldTitleEnterFocusEditor,
} = await import("../src/features/notes/noteCraftExtensions.ts");
const { SLASH_ITEMS } = await import("../src/features/notes/NoteSlashMenu.tsx");
const { canDeleteNoteBlock } = await import("../src/features/notes/NoteBlockMenu.tsx");
const { groupMarginNotesByBlock } = await import("../src/features/notes/NoteEdgeMargins.tsx");

test("W1-A Table Codec: lossless GFM pipe-table parsing & serialization (CJK, escaped pipes, code spans, alignments, empty cells, inline marks)", () => {
  assert.deepEqual(splitGfmTableRow("| 指标 | 现状 |"), ["指标", "现状"]);
  assert.deepEqual(splitGfmTableRow("| a \\| b | `x | y` |  |"), ["a | b", "`x | y`", ""]);
  assert.equal(isGfmSeparatorRow(["---", ":---", ":---:", "---:"]), true);
  assert.equal(isGfmSeparatorRow(["指标", "现状"]), false);
  assert.equal(escapeGfmTableCell("foo | bar"), "foo \\| bar");

  const tableMd = [
    "| 维度 | 说明 | 权重 | 备注 |",
    "| :--- | :---: | ---: | --- |",
    "| **手感** | 支持 *斜体* 与 `a \\| b` | 100 |  |",
    "| 链接 | [Silan](https://silan.local) 与 ~~旧项~~ | 80 | 含转义 \\| 竖线 |",
  ].join("\n");

  const tiptapTable = gfmTableToTiptap(tableMd, {
    blockId: "blk_123456789abc",
    author: "user",
    sourceRef: "turn:t_table",
  });
  assert.equal(tiptapTable.type, "table");
  assert.equal(tiptapTable.attrs?.blockId, "blk_123456789abc");
  assert.equal(tiptapTable.content?.length, 3);
  assert.equal(tiptapTable.content?.[0]?.content?.[0]?.type, "tableHeader");
  assert.equal(tiptapTable.content?.[0]?.content?.[0]?.attrs?.align, "left");
  assert.equal(tiptapTable.content?.[0]?.content?.[1]?.attrs?.align, "center");
  assert.equal(tiptapTable.content?.[0]?.content?.[2]?.attrs?.align, "right");
  assert.equal(tiptapTable.content?.[0]?.content?.[3]?.attrs?.align, undefined);

  // Verify the produced Tiptap JSON is valid under real ProseMirror schema with NoteTableKit + SilanBlockMetaExtension
  const schema = getSchema([StarterKit, SilanBlockMetaExtension, NoteTableKit]);
  const pmNode = schema.nodeFromJSON(tiptapTable);
  assert.equal(pmNode.type.name, "table");
  assert.equal(pmNode.attrs.blockId, "blk_123456789abc");
  assert.equal(pmNode.attrs.author, "user");
  assert.equal(pmNode.attrs.sourceRef, "turn:t_table");

  const serialized = tiptapTableToGfm(pmNode.toJSON());
  assert.equal(serialized, tableMd, "GFM pipe table must round-trip losslessly through ProseMirror schema");

  // Full noteBlocksToTiptapDoc <-> tiptapDocToNoteBlocks round-trip with 0 edit ops
  const blocks = [
    {
      id: "blk_aaaaaaaaaaaa",
      kind: "table" as const,
      headingLevel: null,
      content: tableMd,
      author: "silan" as const,
      sourceRef: "margin_note:mn_1",
    },
  ];
  const doc = noteBlocksToTiptapDoc(blocks);
  assert.equal(doc.content?.[0]?.type, "table");
  const roundTripped = tiptapDocToNoteBlocks(doc);
  assert.equal(roundTripped.length, 1);
  assert.equal(roundTripped[0].id, "blk_aaaaaaaaaaaa");
  assert.equal(roundTripped[0].kind, "table");
  assert.equal(roundTripped[0].author, "silan");
  assert.equal(roundTripped[0].sourceRef, "margin_note:mn_1");
  assert.equal(roundTripped[0].content, tableMd);
  assert.equal(diffBlocksToNoteEditOps(blocks, roundTripped).length, 0);

  // Empty & single-line graceful fallback never throws
  const emptyTable = gfmTableToTiptap("");
  assert.equal(emptyTable.type, "table");
  assert.equal(emptyTable.content?.length, 2);
});

test("W1-A Slash Menu: expanded 11 items including table/H1/H2/H3/lists, @floating-ui/dom positioning & IME guard", () => {
  const ids = SLASH_ITEMS.map((item) => item.id);
  for (const requiredId of [
    "heading1",
    "heading",
    "heading3",
    "paragraph",
    "bulletList",
    "orderedList",
    "task",
    "table",
    "quote",
    "code",
    "divider",
  ]) {
    assert.ok(ids.includes(requiredId), `SLASH_ITEMS must include "${requiredId}"`);
  }

  const slashSrc = fs.readFileSync(path.join(srcRoot, "features/notes/NoteSlashMenu.tsx"), "utf8");
  const slashViewSrc = fs.readFileSync(path.resolve(srcRoot, "../../../packages/ui/src/workspace/NoteSlashMenuView.tsx"), "utf8");
  assert.match(slashViewSrc, /from\s+["']@floating-ui\/dom["']/, "NoteSlashMenu must use @floating-ui/dom");
  assert.match(slashViewSrc, /computePosition\(/);
  assert.match(slashViewSrc, /flip\(/);
  assert.match(slashViewSrc, /shift\(/);
  assert.match(slashViewSrc, /offset\(/);
  assert.match(slashViewSrc, /autoUpdate\(/);
  assert.match(slashSrc, /insertTable\(\{\s*rows:\s*3,\s*cols:\s*3,\s*withHeaderRow:\s*true\s*\}\)/);
  assert.match(slashSrc, /isComposingRef\.current\s*\|\|\s*event\.isComposing\s*\|\|\s*event\.keyCode\s*===\s*229/);
});

test("W1-A Link & BubbleMenu & BlockMenu & Margin Popover architecture contracts", () => {
  assert.equal(NOTE_LINK_CONFIG.openOnClick, false, "Link extension must configure openOnClick: false");
  const dummyExt = SilanBlockMetaExtension;
  const exts = createNoteEditorExtensions(dummyExt);
  const starter = exts.find((e) => e.name === "starterKit");
  assert.ok(starter, "StarterKit must be registered");
  assert.equal((starter!.options as { link?: { openOnClick?: boolean } }).link?.openOnClick, false);

  assert.equal(sanitizeLinkHref("https://silan.local/docs"), "https://silan.local/docs");
  assert.equal(sanitizeLinkHref("silan.local"), "https://silan.local");
  assert.equal(sanitizeLinkHref("mailto:hi@silan.local"), "mailto:hi@silan.local");
  assert.equal(sanitizeLinkHref("javascript:alert(1)"), null);
  assert.equal(sanitizeLinkHref("data:text/html,boom"), null);
  assert.equal(sanitizeLinkHref("//evil.example/phish"), null);
  assert.equal(sanitizeLinkHref("/docs/guide"), "/docs/guide");
  assert.equal(sanitizeLinkHref("  "), null);

  const bubbleSrc = fs.readFileSync(path.join(srcRoot, "features/notes/NoteBubbleMenu.tsx"), "utf8");
  assert.match(bubbleSrc, /from\s+["']@tiptap\/react\/menus["']/, "BubbleMenu must import from @tiptap/react/menus");
  assert.doesNotMatch(bubbleSrc, /from\s+["']@tiptap\/extension-bubble-menu["']/, "must NOT import transitive @tiptap/extension-bubble-menu");
  assert.match(bubbleSrc, /addRowAfter|deleteRow|addColumnAfter|deleteColumn|deleteTable/);

  const blockMenuSrc = fs.readFileSync(path.join(srcRoot, "features/notes/NoteBlockMenu.tsx"), "utf8");
  const blockMenuViewSrc = fs.readFileSync(path.resolve(srcRoot, "../../../packages/ui/src/workspace/NoteBlockMenuView.tsx"), "utf8");
  assert.match(blockMenuSrc, /from\s+["']@tiptap\/extension-drag-handle-react["']/);
  assert.match(blockMenuSrc, /onNodeChange=/);
  assert.match(blockMenuViewSrc, /from\s+["']@base-ui\/react\/popover["']/);
  assert.equal(canDeleteNoteBlock({ docChildCount: 1, editable: true }), false, "cannot delete the only block");
  assert.equal(canDeleteNoteBlock({ docChildCount: 3, editable: false }), false, "cannot delete protected block");
  assert.equal(canDeleteNoteBlock({ docChildCount: 3, editable: true }), true);

  const marginSrc = fs.readFileSync(path.join(srcRoot, "features/notes/NoteMarginAndConflict.tsx"), "utf8");
  assert.match(marginSrc, /from\s+["']@base-ui\/react\/popover["']/, "NoteMarginNotesPopover must use @base-ui/react/popover");
  assert.doesNotMatch(marginSrc, /addEventListener\(["']pointerdown["']/, "must remove hand-rolled pointerdown listener");
});

test("W1-A Word Count, Multi-Line Auto-Growing Title & 390px Table Scroll CSS", () => {
  assert.equal(countNoteWords(""), 0);
  assert.equal(countNoteWords("你好世界"), 4);
  assert.equal(countNoteWords("你好 Silan v0.5.5 编辑器"), 7);
  assert.equal(formatNoteWordCount("今日复盘 2 条重点"), "8 字");

  const docText = extractPlainTextFromDoc({
    type: "doc",
    content: [
      { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "周报" }] },
      { type: "paragraph", content: [{ type: "text", text: "完成表格与浮栏" }] },
    ],
  });
  assert.equal(countNoteWords(docText), 9);

  assert.equal(shouldTitleEnterFocusEditor({ key: "Enter", shiftKey: false, isComposing: false }), true);
  assert.equal(shouldTitleEnterFocusEditor({ key: "Enter", shiftKey: true, isComposing: false }), false);
  assert.equal(shouldTitleEnterFocusEditor({ key: "Enter", shiftKey: false, isComposing: true }), false);
  assert.equal(shouldTitleEnterFocusEditor({ key: "a", shiftKey: false, isComposing: false }), false);

  const editorSrc = fs.readFileSync(path.join(srcRoot, "features/notes/DynamicNoteEditor.tsx"), "utf8");
  assert.match(editorSrc, /<textarea[\s\S]*aria-label="动态笔记标题"/, "Title must be an auto-growing multi-line textarea");
  assert.match(editorSrc, /liveWordCount/, "Meta bar must render live word count");

  const craftCss = fs.readFileSync(path.join(srcRoot, "styles/prose-editor-craft.css"), "utf8");
  const uiComponentsCss = fs.readFileSync(path.resolve(srcRoot, "../../../packages/ui/src/styles/components.css"), "utf8");
  const uiWorkspaceCss = fs.readFileSync(path.resolve(srcRoot, "../../../packages/ui/src/styles/workspace.css"), "utf8");
  assert.match(craftCss, /\.tableWrapper[\s\S]*max-width:\s*100%[\s\S]*overflow-x:\s*auto/, "Table wrapper must scroll horizontally for 390px viewports");
  assert.doesNotMatch(craftCss, /@import\s+["']tailwindcss|rgba\(|backdrop-blur|cubic-bezier\(/);
  assert.doesNotMatch(uiComponentsCss, /@import\s+["']tailwindcss|rgba\(|backdrop-blur|cubic-bezier\(/);
  assert.doesNotMatch(uiWorkspaceCss, /@import\s+["']tailwindcss|rgba\(|backdrop-blur|cubic-bezier\(/);
});

test("W1-A Margin Note blockId Anchoring Helper", () => {
  const sampleNotes = [
    {
      id: "mn_1", spaceId: "sp_1", compartmentId: "cmp_1", noteId: "n_1", sectionId: null,
      blockId: "blk_a", trigger: "draft_closed" as const, collisionFingerprint: "fp1",
      title: "补充数据", body: "建议补充季度数据", evidenceQuote: "Q3", status: "open" as const,
      ignoreCount: 0, createdAtMs: 1, updatedAtMs: 1,
    },
    {
      id: "mn_2", spaceId: "sp_1", compartmentId: "cmp_1", noteId: "n_1", sectionId: null,
      blockId: "blk_a", trigger: "folder_new_material" as const, collisionFingerprint: "fp2",
      title: "关联资料", body: "文件夹有新稿件", evidenceQuote: "", status: "open" as const,
      ignoreCount: 0, createdAtMs: 2, updatedAtMs: 2,
    },
    {
      id: "mn_3", spaceId: "sp_1", compartmentId: "cmp_1", noteId: "n_1", sectionId: null,
      blockId: "blk_deleted", trigger: "draft_closed" as const, collisionFingerprint: "fp3",
      title: "旧块边注", body: "原块已删", evidenceQuote: "", status: "open" as const,
      ignoreCount: 0, createdAtMs: 3, updatedAtMs: 3,
    },
    {
      id: "mn_4", spaceId: "sp_1", compartmentId: "cmp_1", noteId: "n_1", sectionId: null,
      blockId: null, trigger: "commitment_due_soon" as const, collisionFingerprint: "fp4",
      title: "整篇提醒", body: "明天到期", evidenceQuote: "", status: "open" as const,
      ignoreCount: 0, createdAtMs: 4, updatedAtMs: 4,
    },
  ];

  const grouped = groupMarginNotesByBlock(sampleNotes, new Set(["blk_a", "blk_b"]));
  assert.deepEqual(grouped.anchoredBlockIds, ["blk_a"]);
  assert.equal(grouped.byBlockId.get("blk_a")?.length, 2);
  assert.equal(grouped.unanchored.length, 2);

  const groupedAll = groupMarginNotesByBlock(sampleNotes);
  assert.deepEqual(groupedAll.anchoredBlockIds, ["blk_a", "blk_deleted"]);
  assert.equal(groupedAll.unanchored.length, 1);
});
