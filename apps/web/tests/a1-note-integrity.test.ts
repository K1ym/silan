import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getSchema } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { EditorState } from "@tiptap/pm/state";
import { createDaemon } from "../../../apps/daemon/src/index.ts";
import { silanClient } from "../src/api/silanClient.ts";
import type { DaemonNote } from "../src/api/silanTypes.ts";
import {
  normalizeDaemonBlock,
  noteBlocksToTiptapDoc,
  NoteTableKit,
  SilanBlockMetaExtension,
  tiptapDocToNoteBlocks,
  type CanonicalNoteBlock,
} from "../src/features/notes/noteBlockAdapter.ts";
import {
  buildEditNoteBatches,
  computeConflictReplayPayload,
  diffBlocksToNoteEditOps,
  planConflictReplay,
} from "../src/features/notes/noteBlockDiff.ts";
import {
  appendConflictAsNewBlocks,
  NoteConflictReplayBlockedError,
  prepareSafeNoteSaveBatches,
  replayLocalNoteEdits,
} from "../src/features/notes/noteEditorActions.ts";
import { findProtectedSurfaceMutations } from "../src/features/notes/noteSurfaceGuard.ts";

const QUOTE_SURFACE = {
  version: 1,
  id: "price",
  title: "报价",
  primitive: {
    kind: "parameter_tuner",
    inputs: [{ id: "unit_price", label: "单价", value: 12, min: 1, max: 100 }],
    derived: [{ id: "total", label: "合计", formula: "unit_price * 20", unit: "元" }],
  },
};
const QUOTE_SURFACE_JSON = JSON.stringify(QUOTE_SURFACE);

const FORBIDDEN_AUTHOR_KEYS = new Set(["author", "actorId", "attribution"]);
function findForbiddenAuthorKey(val: unknown): string | null {
  if (!val || typeof val !== "object") return null;
  if (Array.isArray(val)) {
    for (const item of val) {
      const hit = findForbiddenAuthorKey(item);
      if (hit) return hit;
    }
    return null;
  }
  for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
    if (FORBIDDEN_AUTHOR_KEYS.has(k)) return k;
    const hit = findForbiddenAuthorKey(v);
    if (hit) return hit;
  }
  return null;
}

function makeDaemonNote(
  blocks: DaemonNote["blocks"],
  opts?: { id?: string; title?: string; revision?: number; tags?: string[] },
): DaemonNote {
  return {
    id: opts?.id ?? "note_a1_1",
    spaceId: "sp_a1",
    compartmentId: "cmp_a1",
    title: opts?.title ?? "冬季刊核对说明",
    revision: opts?.revision ?? 1,
    blocks,
    tags: opts?.tags ?? [],
    createdAtMs: 1000,
    updatedAtMs: 2000,
  };
}

test("A1-Surface-1: surface block survives Tiptap JSON + ProseMirror schema round-trip verbatim with 0 ops on adjacent date edit", () => {
  const prev: CanonicalNoteBlock[] = [
    { id: "blk_date00000001", kind: "paragraph", headingLevel: null, content: "周五打样", author: "user", actorId: "human:1", revision: 1 },
    {
      id: "blk_surf00000002",
      kind: "surface",
      headingLevel: null,
      content: QUOTE_SURFACE_JSON,
      author: "silan",
      actorId: "silan",
      revision: 1,
      contentHash: "hash_surface_1",
      sourceRef: "turn:quote_1",
    },
  ];

  const tiptapDoc = noteBlocksToTiptapDoc(prev);
  const schema = getSchema([StarterKit, SilanBlockMetaExtension, NoteTableKit]);
  const pmDoc = schema.nodeFromJSON(tiptapDoc);
  const roundTripped = tiptapDocToNoteBlocks(pmDoc.toJSON());

  assert.equal(diffBlocksToNoteEditOps(prev, roundTripped).length, 0);
  assert.equal(roundTripped[1].id, "blk_surf00000002");
  assert.equal(roundTripped[1].kind, "surface");
  assert.equal(roundTripped[1].headingLevel, null);
  assert.equal(roundTripped[1].content, QUOTE_SURFACE_JSON);
  assert.equal(roundTripped[1].author, "silan");
  assert.equal(roundTripped[1].actorId, "silan");
  assert.equal(roundTripped[1].revision, 1);
  assert.equal(roundTripped[1].contentHash, "hash_surface_1");
  assert.equal(roundTripped[1].sourceRef, "turn:quote_1");

  // Edit only adjacent date paragraph -> only 1 op targeting the date block; zero ops on surface
  const editedJson = pmDoc.toJSON();
  editedJson.content![0].content![0].text = "周一打样";
  const next = tiptapDocToNoteBlocks(editedJson);
  const prepared = prepareSafeNoteSaveBatches(prev, next, { baseRevision: 1, title: "冬季刊核对说明", prevTitle: "冬季刊核对说明" });
  assert.equal(prepared.ok, true);
  if (!prepared.ok) throw new Error("unreachable");
  assert.equal(prepared.batches.length, 1);
  assert.deepEqual(prepared.batches[0].operations, [
    { op: "update", blockId: "blk_date00000001", content: "周一打样" },
  ]);
  assert.equal(findForbiddenAuthorKey(prepared.batches), null);
});

test("A1-Surface-2: ProseMirror filterTransaction blocks interactive surface edits/deletes while allowing adjacent edits & hydration, and save guard blocks unsafe surface mutations", () => {
  const prev: CanonicalNoteBlock[] = [
    { id: "blk_date00000001", kind: "paragraph", headingLevel: null, content: "周五打样", author: "user" },
    { id: "blk_surf00000002", kind: "surface", headingLevel: null, content: QUOTE_SURFACE_JSON, author: "silan", sourceRef: "turn:q1" },
  ];
  const schema = getSchema([StarterKit, SilanBlockMetaExtension, NoteTableKit]);
  const plugins = SilanBlockMetaExtension.config.addProseMirrorPlugins?.call({
    name: "silanBlockMeta", options: {}, storage: {}, editor: {} as never, type: null, parent: null,
  }) ?? [];
  const pmDoc = schema.nodeFromJSON(noteBlocksToTiptapDoc(prev));
  let state = EditorState.create({ schema, doc: pmDoc, plugins });

  // 1. Editing adjacent paragraph is allowed and preserves surface verbatim
  const p0End = state.doc.child(0).nodeSize - 1;
  state = state.apply(state.tr.insertText("周一打样", 1, p0End));
  assert.equal(state.doc.child(0).textContent, "周一打样");
  assert.equal(state.doc.child(1).attrs.blockKind, "surface");
  assert.equal(state.doc.child(1).attrs.surfaceContent, QUOTE_SURFACE_JSON);

  // 2. Inserting a new paragraph after surface is allowed
  const newPara = schema.node("paragraph", { blockId: null }, [schema.text("新增备注")]);
  state = state.apply(state.tr.insert(state.doc.content.size, newPara));
  assert.equal(state.doc.childCount, 3);
  assert.equal(state.doc.child(1).attrs.blockId, "blk_surf00000002");

  // 3. Attempting to type inside surface is rejected
  const surfStart = state.doc.child(0).nodeSize;
  const surfNode = state.doc.child(1);
  const afterTypeAttempt = state.apply(state.tr.insertText("X", surfStart + 1));
  assert.equal(afterTypeAttempt.doc.eq(state.doc), true, "typing inside surface must be rejected");

  // 4. Attempting to delete surface is rejected
  const afterDeleteAttempt = state.apply(state.tr.delete(surfStart, surfStart + surfNode.nodeSize));
  assert.equal(afterDeleteAttempt.doc.eq(state.doc), true, "deleting surface must be rejected");

  // 5. Attempting to convert surface to heading is rejected
  const afterConvertAttempt = state.apply(state.tr.setNodeMarkup(surfStart, schema.nodes.heading, { ...surfNode.attrs, level: 2 }));
  assert.equal(afterConvertAttempt.doc.eq(state.doc), true, "converting surface node type must be rejected");

  // 6. Attempting select-all delete without preventUpdate is rejected
  const afterClearAttempt = state.apply(state.tr.delete(0, state.doc.content.size));
  assert.equal(afterClearAttempt.doc.eq(state.doc), true, "select-all deleting surface must be rejected");

  // 7. Programmatic hydration (`preventUpdate: true`, used by setContent({ emitUpdate: false })) is allowed
  const hydrated = schema.nodeFromJSON(noteBlocksToTiptapDoc([prev[0]]));
  const afterHydrate = state.apply(state.tr.replaceWith(0, state.doc.content.size, hydrated.content).setMeta("preventUpdate", true));
  assert.equal(afterHydrate.doc.childCount, 1);

  // 8. Explicit dangerous-save guard blocks any update/delete targeting a pre-existing surface block
  const corruptedNext: CanonicalNoteBlock[] = [
    { ...prev[0], content: "周一打样" },
    { ...prev[1], kind: "paragraph" },
  ];
  const blockedUpdate = prepareSafeNoteSaveBatches(prev, corruptedNext, { baseRevision: 1 });
  assert.equal(blockedUpdate.ok, false);
  const blockedDelete = prepareSafeNoteSaveBatches(prev, [prev[0]], { baseRevision: 1 });
  assert.equal(blockedDelete.ok, false);
  assert.equal(findProtectedSurfaceMutations(prev, buildEditNoteBatches(prev, [prev[0]], { baseRevision: 1 })).length, 1);
});

test("A1-Surface-3 & A1-Replay-1: Real daemon HTTP end-to-end — date edit, title-only edit with surface-first (mixed & surface-only), and 3-way conflict replay", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-a1-note-"));
  const dataDir = path.join(tmpDir, "data");
  let daemon: Awaited<ReturnType<typeof createDaemon>> | null = null;
  const origFetch = globalThis.fetch;

  try {
    daemon = await createDaemon({
      dataDir,
      port: 0,
      disableExternalHarnesses: true,
      watchS2Assets: false,
    });
    const daemonUrl = daemon.url;
    const daemonToken = daemon.authToken;
    globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
      const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const targetUrl = rawUrl.startsWith("http") ? rawUrl : `${daemonUrl}${rawUrl}`;
      const headers = new Headers(init?.headers);
      if (!headers.has("authorization")) headers.set("authorization", `Bearer ${daemonToken}`);
      return origFetch(targetUrl, { ...init, headers });
    }) as typeof fetch;

    const { space } = await silanClient.createSpace({ name: "冬季刊与报价测试" });

    // 1. Create note with date paragraph + Silan-authored surface block via NoteStore
    const note1 = daemon.noteStore.createNote({
      spaceId: space.id,
      compartmentId: space.compartmentId,
      title: "冬季刊核对说明",
      author: "silan",
      actorId: "silan",
      blocks: [
        { kind: "paragraph", content: "周五打样" },
        { kind: "surface", content: QUOTE_SURFACE_JSON, sourceRef: "turn:quote_v1" },
      ],
    });
    const prev1 = note1.blocks.map(normalizeDaemonBlock);
    const doc1 = noteBlocksToTiptapDoc(prev1);
    doc1.content![0].content![0].text = "周一打样";
    const next1 = tiptapDocToNoteBlocks(doc1);
    const prep1 = prepareSafeNoteSaveBatches(prev1, next1, {
      baseRevision: note1.revision,
      title: note1.title,
      prevTitle: note1.title,
    });
    assert.equal(prep1.ok, true);
    if (!prep1.ok) throw new Error("unreachable");
    assert.equal(prep1.batches.length, 1);
    assert.equal(prep1.batches[0].operations.length, 1);
    assert.equal(prep1.batches[0].operations[0].op, "update");
    assert.equal(prep1.batches[0].operations[0].blockId, note1.blocks[0].id);

    await silanClient.editNote(space.id, note1.id, prep1.batches[0]);
    const { note: saved1 } = await silanClient.getNote(space.id, note1.id);
    assert.equal(saved1.revision, 2);
    assert.equal(saved1.title, "冬季刊核对说明");
    assert.equal(saved1.blocks[0].content, "周一打样");
    assert.equal(saved1.blocks[1].id, note1.blocks[1].id);
    assert.equal(saved1.blocks[1].kind, "surface");
    assert.equal(saved1.blocks[1].content, QUOTE_SURFACE_JSON);
    assert.equal(saved1.blocks[1].author, "silan");
    assert.equal(saved1.blocks[1].attribution?.actorId, "silan");
    assert.equal(saved1.blocks[1].attribution?.revision, 1);
    assert.equal(saved1.blocks[1].attribution?.sourceRef, "turn:quote_v1");

    // 2. Title-only edit when FIRST block is surface (mixed: [surface, paragraph])
    const noteSurfFirst = daemon.noteStore.createNote({
      spaceId: space.id,
      compartmentId: space.compartmentId,
      title: "报价初稿",
      author: "silan",
      actorId: "silan",
      blocks: [
        { kind: "surface", content: QUOTE_SURFACE_JSON, sourceRef: "turn:quote_first" },
        { kind: "paragraph", content: "周五打样" },
      ],
    });
    const prevSF = noteSurfFirst.blocks.map(normalizeDaemonBlock);
    const prepSF = prepareSafeNoteSaveBatches(prevSF, prevSF, {
      baseRevision: noteSurfFirst.revision,
      title: "报价定稿",
      prevTitle: "报价初稿",
    });
    assert.equal(prepSF.ok, true);
    if (!prepSF.ok) throw new Error("unreachable");
    assert.equal(prepSF.batches.length, 1);
    assert.equal(prepSF.batches[0].title, "报价定稿");
    for (const op of prepSF.batches[0].operations) {
      assert.notEqual(op.op, "update", "surface-first title-only edit must not emit update on surface");
      assert.notEqual(op.op, "delete", "surface-first title-only edit must not emit delete");
      if ("blockId" in op) assert.notEqual(op.blockId, noteSurfFirst.blocks[0].id, "should target non-surface block when available");
    }
    await silanClient.editNote(space.id, noteSurfFirst.id, prepSF.batches[0]);
    const { note: savedSF } = await silanClient.getNote(space.id, noteSurfFirst.id);
    assert.equal(savedSF.title, "报价定稿");
    assert.equal(savedSF.revision, 2);
    assert.equal(savedSF.blocks[0].id, noteSurfFirst.blocks[0].id);
    assert.equal(savedSF.blocks[0].kind, "surface");
    assert.equal(savedSF.blocks[0].content, QUOTE_SURFACE_JSON);
    assert.equal(savedSF.blocks[0].author, "silan");
    assert.equal(savedSF.blocks[0].attribution?.revision, 1);
    assert.equal(savedSF.blocks[1].author, "silan");
    assert.equal(savedSF.blocks[1].attribution?.revision, 1);

    // 3. Title-only edit when ONLY block is surface ([surface])
    const noteSurfOnly = daemon.noteStore.createNote({
      spaceId: space.id,
      compartmentId: space.compartmentId,
      title: "单组件报价 v1",
      author: "silan",
      actorId: "silan",
      blocks: [{ kind: "surface", content: QUOTE_SURFACE_JSON, sourceRef: "turn:quote_only" }],
    });
    const prevSO = noteSurfOnly.blocks.map(normalizeDaemonBlock);
    const prepSO = prepareSafeNoteSaveBatches(prevSO, prevSO, {
      baseRevision: noteSurfOnly.revision,
      title: "单组件报价 v2",
      prevTitle: "单组件报价 v1",
    });
    assert.equal(prepSO.ok, true);
    if (!prepSO.ok) throw new Error("unreachable");
    assert.equal(prepSO.batches.length, 1);
    assert.deepEqual(prepSO.batches[0].operations, [
      { op: "move", blockId: noteSurfOnly.blocks[0].id, afterBlockId: null },
    ]);
    await silanClient.editNote(space.id, noteSurfOnly.id, prepSO.batches[0]);
    const { note: savedSO } = await silanClient.getNote(space.id, noteSurfOnly.id);
    assert.equal(savedSO.title, "单组件报价 v2");
    assert.equal(savedSO.blocks.length, 1, "must not insert a bogus empty paragraph");
    assert.equal(savedSO.blocks[0].id, noteSurfOnly.blocks[0].id);
    assert.equal(savedSO.blocks[0].kind, "surface");
    assert.equal(savedSO.blocks[0].content, QUOTE_SURFACE_JSON);
    assert.equal(savedSO.blocks[0].author, "silan");
    assert.equal(savedSO.blocks[0].attribution?.revision, 1);

    // 4. End-to-end 3-way conflict replay via real daemon: remote adds paragraph while local edits date
    const baseBlocks = saved1.blocks.map(normalizeDaemonBlock);
    const baseSnapshot = { revision: saved1.revision, blocks: baseBlocks, title: saved1.title, tags: saved1.tags };
    // Remote concurrently appends a new block and updates title on server (rev 2 -> 3)
    daemon.noteStore.applyEdits(note1.id, {
      baseRevision: saved1.revision,
      author: "silan",
      actorId: "silan",
      spaceId: space.id,
      title: "冬季刊核对说明（远端标题）",
      operations: [{ op: "insert", afterBlockId: saved1.blocks[1].id, kind: "paragraph", content: "另一端新增段落" }],
    });
    // Local only changes date from 周一打样 -> 周二打样 (stale base rev 2, old title)
    const localAfterEdit: CanonicalNoteBlock[] = [
      { ...baseBlocks[0], content: "周二打样" },
      baseBlocks[1],
    ];
    const replayed = await replayLocalNoteEdits(space.id, note1.id, localAfterEdit, saved1.title, baseSnapshot);
    assert.equal(replayed.revision, 4);
    assert.equal(replayed.title, "冬季刊核对说明（远端标题）", "remote title must be preserved when local did not edit title");
    assert.equal(replayed.blocks.length, 3, "remote appended paragraph must be preserved");
    assert.equal(replayed.blocks[0].content, "周二打样");
    assert.equal(replayed.blocks[1].kind, "surface");
    assert.equal(replayed.blocks[1].content, QUOTE_SURFACE_JSON);
    assert.equal(replayed.blocks[1].author, "silan");
    assert.equal(replayed.blocks[1].attribution?.revision, 1);
    assert.equal(replayed.blocks[2].content, "另一端新增段落");
    assert.equal(replayed.blocks[2].author, "silan");
  } finally {
    globalThis.fetch = origFetch;
    await daemon?.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("A1-Replay-2: Three-way merge preserves remote add/edit/delete/reorder/surface-update/title and replays disjoint local add/edit/delete/title", () => {
  const b0: CanonicalNoteBlock = { id: "blk_0", kind: "paragraph", headingLevel: null, content: "周五打样", author: "user" };
  const b1: CanonicalNoteBlock = { id: "blk_1", kind: "paragraph", headingLevel: null, content: "旧备注", author: "silan" };
  const b2: CanonicalNoteBlock = { id: "blk_2", kind: "paragraph", headingLevel: null, content: "可删段落", author: "silan" };
  const surf: CanonicalNoteBlock = { id: "blk_s", kind: "surface", headingLevel: null, content: QUOTE_SURFACE_JSON, author: "silan" };

  // Case 1: Remote modifies b1, deletes b2, updates surface JSON, adds remote_new; local only edits b0 and inserts local_new after b0
  const updatedSurfaceJson = JSON.stringify({ ...QUOTE_SURFACE, title: "报价（含运费）" });
  const latest = makeDaemonNote(
    [
      b0,
      { ...b1, content: "远端修改后的备注" },
      { ...surf, content: updatedSurfaceJson },
      { id: "blk_r", kind: "paragraph", headingLevel: null, content: "远端新增", author: "silan" },
    ],
    { revision: 5, title: "远端新标题" },
  );
  const local: CanonicalNoteBlock[] = [
    { ...b0, content: "周一打样" },
    { id: "blk_l", kind: "paragraph", headingLevel: null, content: "本地新增", author: "user" },
    b1,
    b2,
    surf,
  ];
  const base = { revision: 4, blocks: [b0, b1, b2, surf], title: "原标题", tags: [] };

  const plan = planConflictReplay(latest, local, { title: "原标题", tags: [], base });
  assert.equal(plan.status, "ready");
  if (plan.status !== "ready") throw new Error("unreachable");
  assert.equal(plan.mergedTitle, "远端新标题");
  assert.deepEqual(
    plan.mergedBlocks.map((b) => [b.id, b.kind, b.content]),
    [
      ["blk_0", "paragraph", "周一打样"],
      ["blk_l", "paragraph", "本地新增"],
      ["blk_1", "paragraph", "远端修改后的备注"],
      ["blk_s", "surface", updatedSurfaceJson],
      ["blk_r", "paragraph", "远端新增"],
    ],
  );
  const ops = plan.batches.flatMap((b) => b.operations);
  assert.equal(ops.some((op) => op.op === "delete"), false, "remote add must never be deleted");
  assert.equal(ops.some((op) => "blockId" in op && op.blockId === "blk_s"), false, "surface block must never be mutated");
  assert.equal(ops.some((op) => op.op === "insert" && op.id === "blk_2"), false, "remote deletion must not be resurrected");
  assert.equal(ops.some((op) => op.op === "update" && op.blockId === "blk_0" && op.content === "周一打样"), true);
  assert.equal(ops.some((op) => op.op === "insert" && op.id === "blk_l" && op.afterBlockId === "blk_0"), true);
  assert.equal(findForbiddenAuthorKey(plan.batches), null);

  // Case 2: Local deletes untouched b2 while remote appends blk_r
  const latest2 = makeDaemonNote([b0, b2, surf, { id: "blk_r", kind: "paragraph", headingLevel: null, content: "远端追加", author: "silan" }], { revision: 3 });
  const plan2 = planConflictReplay(latest2, [{ ...b0, content: "周一打样" }, surf], {
    title: "冬季刊核对说明",
    base: { revision: 2, blocks: [b0, b2, surf], title: "冬季刊核对说明" },
  });
  assert.equal(plan2.status, "ready");
  if (plan2.status !== "ready") throw new Error("unreachable");
  const ops2 = plan2.batches.flatMap((b) => b.operations);
  assert.deepEqual(ops2, [
    { op: "delete", blockId: "blk_2" },
    { op: "update", blockId: "blk_0", content: "周一打样" },
  ]);

  // Case 3: Remote reordered [b1, b0], local only edited b0 -> remote reorder preserved
  const latest3 = makeDaemonNote([b1, b0], { revision: 2 });
  const plan3 = planConflictReplay(latest3, [{ ...b0, content: "周一打样" }, b1], {
    base: { revision: 1, blocks: [b0, b1] },
  });
  assert.equal(plan3.status, "ready");
  if (plan3.status !== "ready") throw new Error("unreachable");
  assert.deepEqual(plan3.batches[0].operations, [{ op: "update", blockId: "blk_0", content: "周一打样" }]);

  // Case 4: Pure legal insertion without base (phase2b-editor-stream.test.ts compatibility)
  const latest4 = makeDaemonNote([{ id: "blk_remote", kind: "paragraph", headingLevel: null, content: "远端正文", author: "silan" }], { revision: 9, title: "最新标题" });
  const batches4 = computeConflictReplayPayload(latest4, [
    { id: "blk_remote", kind: "paragraph", headingLevel: null, content: "远端正文", author: "silan" },
    { id: "blk_local", kind: "paragraph", headingLevel: null, content: "我的本地改动", author: "user" },
  ]);
  assert.equal(batches4.length, 1);
  assert.equal(batches4[0].baseRevision, 9);
  assert.equal(batches4[0].operations[0].op, "insert");
});

test("A1-Replay-3: Same-block/delete/title/tags/order/anchor/surface conflicts & missing/unreliable base STOP with zero POSTs and preserve both sides", async () => {
  const b0: CanonicalNoteBlock = { id: "blk_0", kind: "paragraph", headingLevel: null, content: "周五打样", author: "user" };
  const b1: CanonicalNoteBlock = { id: "blk_1", kind: "paragraph", headingLevel: null, content: "说明", author: "silan" };
  const surf: CanonicalNoteBlock = { id: "blk_s", kind: "surface", headingLevel: null, content: QUOTE_SURFACE_JSON, author: "silan" };
  const base = { revision: 1, blocks: [b0, b1, surf], title: "原题", tags: ["冬季刊"] };

  // 1. Same-block content conflict
  const pSame = planConflictReplay(
    makeDaemonNote([{ ...b0, content: "周六打样" }, b1, surf], { revision: 2, title: "原题", tags: ["冬季刊"] }),
    [{ ...b0, content: "周一打样" }, b1, surf],
    { title: "原题", tags: ["冬季刊"], base },
  );
  assert.equal(pSame.status, "blocked");
  if (pSame.status === "blocked") assert.equal(pSame.reason, "same_block_conflict");

  // 2. Remote deleted b0 while local modified b0
  const pModDel = planConflictReplay(
    makeDaemonNote([b1, surf], { revision: 2, title: "原题", tags: ["冬季刊"] }),
    [{ ...b0, content: "周一打样" }, b1, surf],
    { title: "原题", tags: ["冬季刊"], base },
  );
  assert.equal(pModDel.status, "blocked");
  if (pModDel.status === "blocked") assert.equal(pModDel.reason, "same_block_conflict");

  // 3. Local deleted b0 while remote modified b0
  const pDelMod = planConflictReplay(
    makeDaemonNote([{ ...b0, content: "周六打样" }, b1, surf], { revision: 2, title: "原题", tags: ["冬季刊"] }),
    [b1, surf],
    { title: "原题", tags: ["冬季刊"], base },
  );
  assert.equal(pDelMod.status, "blocked");
  if (pDelMod.status === "blocked") assert.equal(pDelMod.reason, "same_block_conflict");

  // 4. Both edited title differently
  const pTitle = planConflictReplay(
    makeDaemonNote([b0, b1, surf], { revision: 2, title: "远端标题", tags: ["冬季刊"] }),
    [b0, b1, surf],
    { title: "本地标题", tags: ["冬季刊"], base },
  );
  assert.equal(pTitle.status, "blocked");
  if (pTitle.status === "blocked") assert.equal(pTitle.reason, "title_conflict");

  // 5. Both edited tags differently
  const pTags = planConflictReplay(
    makeDaemonNote([b0, b1, surf], { revision: 2, title: "原题", tags: ["远端标签"] }),
    [b0, b1, surf],
    { title: "原题", tags: ["本地标签"], base },
  );
  assert.equal(pTags.status, "blocked");
  if (pTags.status === "blocked") assert.equal(pTags.reason, "tags_conflict");

  // 6. Anchor deleted by remote for local insertion
  const pAnchor = planConflictReplay(
    makeDaemonNote([b1, surf], { revision: 2, title: "原题", tags: ["冬季刊"] }),
    [b0, { id: "blk_new", kind: "paragraph", headingLevel: null, content: "接在b0后", author: "user" }, b1, surf],
    { title: "原题", tags: ["冬季刊"], base },
  );
  assert.equal(pAnchor.status, "blocked");
  if (pAnchor.status === "blocked") assert.equal(pAnchor.reason, "anchor_conflict");

  // 7. Reorder vs remote addition conflict
  const pOrder = planConflictReplay(
    makeDaemonNote([b0, b1, surf, { id: "blk_r", kind: "paragraph", headingLevel: null, content: "远端新增", author: "silan" }], { revision: 2, title: "原题", tags: ["冬季刊"] }),
    [b1, b0, surf],
    { title: "原题", tags: ["冬季刊"], base },
  );
  assert.equal(pOrder.status, "blocked");
  if (pOrder.status === "blocked") assert.equal(pOrder.reason, "order_conflict");

  // 8. Missing base with missing remote block (handoff.mjs without base) -> blocked, 0 batches!
  const latestHandoff = makeDaemonNote(
    [b0, surf, { id: "concurrent", kind: "paragraph", headingLevel: null, content: "另一端新增", author: "silan" }],
    { revision: 2, title: "原题" },
  );
  assert.deepEqual(computeConflictReplayPayload(latestHandoff, [{ ...b0, content: "周一打样" }, surf]), []);

  // 9. Unreliable base (`reliable: false`, future revision, same-rev mismatch)
  const pUnrel1 = planConflictReplay(latestHandoff, [{ ...b0, content: "周一打样" }, surf], { base: { ...base, reliable: false } });
  assert.equal(pUnrel1.status, "blocked");
  if (pUnrel1.status === "blocked") assert.equal(pUnrel1.reason, "unreliable_base");

  const pUnrel2 = planConflictReplay(latestHandoff, [{ ...b0, content: "周一打样" }, surf], { base: { ...base, revision: 99 } });
  assert.equal(pUnrel2.status, "blocked");
  if (pUnrel2.status === "blocked") assert.equal(pUnrel2.reason, "unreliable_base");

  const pUnrel3 = planConflictReplay(latestHandoff, [{ ...b0, content: "周一打样" }, surf], { base: { ...base, revision: 2 } });
  assert.equal(pUnrel3.status, "blocked");
  if (pUnrel3.status === "blocked") assert.equal(pUnrel3.reason, "unreliable_base");

  // 10. Local surface mutation blocked even with valid base
  const pSurf = planConflictReplay(latestHandoff, [b0, b1, { ...surf, kind: "paragraph" }], { title: "原题", tags: ["冬季刊"], base });
  assert.equal(pSurf.status, "blocked");
  if (pSurf.status === "blocked") assert.equal(pSurf.reason, "surface_mutation_blocked");

  // 11. Live HTTP verification: replayLocalNoteEdits sends GET only and ZERO POSTs when blocked
  const origFetch = globalThis.fetch;
  const calls: { method: string; url: string }[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    const method = init?.method ?? "GET";
    calls.push({ method, url });
    return new Response(
      JSON.stringify({
        note: makeDaemonNote([{ ...b0, content: "周六打样" }, b1, surf], { revision: 2, title: "原题", tags: ["冬季刊"] }),
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as typeof fetch;
  try {
    await assert.rejects(
      () => replayLocalNoteEdits("sp_a1", "note_a1_1", [{ ...b0, content: "周一打样" }, b1, surf], "原题", base),
      (err: unknown) => err instanceof NoteConflictReplayBlockedError && err.reason === "same_block_conflict" && err.conflicts.length >= 1,
    );
    assert.deepEqual(calls.map((c) => c.method), ["GET"], "blocked replay must NEVER send POST /edits");

    // Missing base on overwrite also sends ZERO POSTs
    calls.length = 0;
    await assert.rejects(
      () => replayLocalNoteEdits("sp_a1", "note_a1_1", [{ ...b0, content: "周一打样" }, b1, surf], "原题"),
      (err: unknown) => err instanceof NoteConflictReplayBlockedError && err.reason === "missing_base",
    );
    assert.deepEqual(calls.map((c) => c.method), ["GET"], "missing-base overwrite must NEVER send POST /edits");
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("A1-Wiring-1: appendConflictAsNewBlocks skips surface & untouched blocks, and DynamicNoteEditor wires real save & replay guards without DOM/style changes", async () => {
  const b0: CanonicalNoteBlock = { id: "blk_0", kind: "paragraph", headingLevel: null, content: "周五打样", author: "user" };
  const surf: CanonicalNoteBlock = { id: "blk_s", kind: "surface", headingLevel: null, content: QUOTE_SURFACE_JSON, author: "silan" };
  const base = { revision: 1, blocks: [b0, surf], title: "冬季刊" };
  const latestDoc = makeDaemonNote(
    [
      { ...b0, content: "周六打样" },
      { ...surf, content: JSON.stringify({ ...QUOTE_SURFACE, title: "远端更新报价" }) },
    ],
    { revision: 2, title: "冬季刊" },
  );

  const origFetch = globalThis.fetch;
  let postedBody: { operations: { op: string; kind?: string; content?: string }[] } | null = null;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    if ((init?.method ?? "GET") === "GET") {
      return new Response(JSON.stringify({ note: latestDoc }), { status: 200, headers: { "content-type": "application/json" } });
    }
    postedBody = JSON.parse(String(init?.body));
    return new Response(JSON.stringify({ note: { ...latestDoc, revision: 3 } }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    const res = await appendConflictAsNewBlocks("sp_a1", "note_a1_1", [{ ...b0, content: "周一打样" }, surf], base);
    assert.equal(res.appendedCount, 1, "must append only locally modified non-surface block");
    assert.ok(postedBody);
    assert.equal(postedBody!.operations.length, 1);
    assert.equal(postedBody!.operations[0].op, "insert");
    assert.equal(postedBody!.operations[0].kind, "paragraph");
    assert.equal(postedBody!.operations[0].content, "周一打样");
  } finally {
    globalThis.fetch = origFetch;
  }

  // Verify real DynamicNoteEditor wiring (save guard, base tracking, blocked replay handling)
  const editorSrc = fs.readFileSync(path.resolve(import.meta.dirname, "../src/features/notes/DynamicNoteEditor.tsx"), "utf8");
  assert.match(editorSrc, /prepareSafeNoteSaveBatches\(/);
  assert.match(editorSrc, /serverBaseReliableRef/);
  assert.match(editorSrc, /currentReplayBase\(\)/);
  assert.match(editorSrc, /replayLocalNoteEdits\([\s\S]*currentReplayBase\(\)/);
  assert.match(editorSrc, /instanceof NoteConflictReplayBlockedError/);
  assert.match(editorSrc, /appendConflictAsNewBlocks\([\s\S]*currentReplayBase\(\)/);
});
