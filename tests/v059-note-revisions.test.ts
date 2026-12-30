import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createDaemon, type DaemonAuthContext, type DaemonHandle } from "../apps/daemon/src/index.ts";
import {
  GetNoteRevisionResponseSchema,
  ListNoteRevisionsResponseSchema,
  RestoreNoteRevisionResponseSchema,
} from "../packages/contracts/src/index.ts";
import { NoteStore } from "../packages/notes/src/index.ts";

function countBytesInDir(rootDir: string, needleText: string): number {
  const needle = Buffer.from(needleText, "utf8");
  let hits = 0;
  const walk = (dir: string) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) {
        const buf = fs.readFileSync(full);
        for (let i = 0; (i = buf.indexOf(needle, i)) !== -1; i += needle.length) hits += 1;
      }
    }
  };
  walk(rootDir);
  return hits;
}

test("NoteRevisions Storage: atomic capture across all write kinds, bounded retention, and legacy pre-upgrade baseline", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-revisions-store-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let now = 1_770_000_000_000;
  const store = new NoteStore({
    dbPath: path.join(dir, "notes.sqlite"),
    nowMs: () => (now += 1_000),
    maxRevisionsPerNote: 5,
  });
  t.after(() => store.close());

  // 1. create -> rev 1
  const created = store.createNote({
    id: "note_rev_all",
    spaceId: "spc_alpha",
    compartmentId: "cmp_spc_alpha",
    title: "Draft v1",
    author: "user",
    actorId: "human:owner",
    blocks: [
      { id: "blk_1", kind: "heading", headingLevel: 1, content: "Heading v1" },
      { id: "blk_2", kind: "paragraph", content: "Body v1" },
    ],
  });
  assert.equal(created.revision, 1);

  // 2. applyEdits -> rev 2
  const edited = store.applyEdits(created.id, {
    baseRevision: 1,
    author: "user",
    actorId: "human:owner",
    spaceId: "spc_alpha",
    title: "Draft v2",
    operations: [{ op: "update", blockId: "blk_2", content: "Body v2" }],
  });
  assert.equal(edited.revision, 2);

  // 3. importMarkdown -> rev 3
  const exportedMd = store.exportMarkdown(created.id, { spaceId: "spc_alpha", includeAnchors: true });
  const imported = store.importMarkdownIntoNote(created.id, {
    baseRevision: 2,
    author: "user",
    actorId: "human:owner",
    spaceId: "spc_alpha",
    markdown: exportedMd.replace("Body v2", "Body v3 via markdown"),
  });
  assert.equal(imported.revision, 3);

  // 4. applyBatchEdits -> rev 4
  const batchApplied = store.applyBatchEdits([
    {
      noteId: created.id,
      batchId: "batch_rev_01",
      input: {
        baseRevision: 3,
        author: "silan",
        actorId: "silan:brain",
        spaceId: "spc_alpha",
        operations: [{ op: "insert", id: "blk_ai", kind: "paragraph", content: "AI appended v4" }],
      },
    },
  ]);
  assert.equal(batchApplied[0]!.updated.revision, 4);

  // 5. restoreBatchSnapshots -> rev 5
  const undone = store.restoreBatchSnapshots([
    {
      noteId: created.id,
      spaceId: "spc_alpha",
      batchId: "batch_rev_01",
      expectedCurrentRevision: 4,
      title: batchApplied[0]!.priorSnapshot.title,
      tags: batchApplied[0]!.priorSnapshot.tags,
      blocks: batchApplied[0]!.priorSnapshot.blocks,
    },
  ]);
  assert.equal(undone.status, "Restored");
  assert.equal(undone.restored[0]!.revision, 5);

  // 6. patchNoteBlock (transclusion edit) -> rev 6 (exceeds maxRevisionsPerNote=5!)
  const patched = store.patchNoteBlock(created.id, "blk_2", {
    spaceId: "spc_alpha",
    baseBlockRevision: undone.restored[0]!.blocks.find((b) => b.id === "blk_2")!.attribution.revision,
    content: "Body v6 transclusion",
    author: "user",
    actorId: "human:owner",
  });
  assert.equal(patched.note.revision, 6);

  // 7. restoreNoteRevision -> rev 7 (restoring rev 1 baseline!)
  const restored = store.restoreNoteRevision(created.id, 1, {
    baseRevision: 6,
    author: "user",
    actorId: "human:owner",
    spaceId: "spc_alpha",
  });
  assert.equal(restored.note.revision, 7);
  assert.equal(restored.note.title, "Draft v1");
  assert.equal(restored.note.blocks.find((b) => b.id === "blk_2")?.content, "Body v1");
  assert.equal(restored.revision.sourceKind, "restore");
  assert.equal(restored.revision.restoredFromRevision, 1);

  // Bounded retention (cap=5): preserves creation baseline rev 1 AND newest 4 (4, 5, 6, 7), pruning intermediate 2 & 3
  const list = store.listNoteRevisions(created.id, { spaceId: "spc_alpha", limit: 20 });
  assert.deepStrictEqual(
    list.revisions.map((r) => r.revision),
    [7, 6, 5, 4, 1],
  );
  assert.deepStrictEqual(
    list.revisions.map((r) => r.sourceKind),
    ["restore", "block_transclusion_edit", "batch_undo", "batch_commit", "create"],
  );
  assert.equal(list.revisions.find((r) => r.revision === 4)?.batchId, "batch_rev_01");
  assert.equal(list.revisions.find((r) => r.revision === 5)?.batchId, "batch_rev_01");

  // 8. Legacy pre-upgrade note compatibility: remove all revision rows to simulate pre-upgrade note at rev 7
  store.getDatabase().prepare(`DELETE FROM note_revisions WHERE note_id = ?`).run(created.id);
  const preUpgradeList = store.listNoteRevisions(created.id, { spaceId: "spc_alpha" });
  assert.equal(preUpgradeList.revisions.length, 1);
  assert.equal(preUpgradeList.revisions[0]!.revision, 7);
  const persistedCountBeforeWrite = (
    store.getDatabase().prepare(`SELECT COUNT(*) AS c FROM note_revisions WHERE note_id = ?`).get(created.id) as {
      c: number;
    }
  ).c;
  assert.equal(persistedCountBeforeWrite, 0, "Read-only listing must perform zero DB writes");

  // First write after upgrade to rev 8 MUST backfill rev 7 baseline AND record rev 8 in same tx
  const postUpgrade = store.applyEdits(created.id, {
    baseRevision: 7,
    author: "user",
    actorId: "human:owner",
    spaceId: "spc_alpha",
    operations: [{ op: "update", blockId: "blk_2", content: "Body v8 post-upgrade" }],
  });
  assert.equal(postUpgrade.revision, 8);
  const afterUpgradeList = store.listNoteRevisions(created.id, { spaceId: "spc_alpha" });
  assert.deepStrictEqual(
    afterUpgradeList.revisions.map((r) => r.revision),
    [8, 7],
  );
  const rev7 = store.getNoteRevision(created.id, 7, { spaceId: "spc_alpha" });
  assert.equal(rev7.revision.blocks.find((b) => b.id === "blk_2")?.content, "Body v1");
});

test("NoteRevisions HTTP E2E: pagination, structured diff, 409 lock, 403 human-block/forged-auth/IDOR, vault firewall, restore, and 0-byte Forget", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-revisions-http-"));
  const dataDir = path.join(dir, "data");
  let daemon: DaemonHandle | null = null;
  t.after(async () => {
    try {
      await daemon?.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  daemon = await createDaemon({
    dataDir,
    port: 0,
    watchS2Assets: false,
    idleCognition: { enabled: false },
    authenticator({ authorization }): DaemonAuthContext {
      if (authorization === "Bearer human") return { ok: true, principal: "editor", isHuman: true };
      if (authorization === "Bearer agent_a") return { ok: true, principal: "silan:helper", isHuman: false, spaceId: "spc_a" };
      if (authorization === "Bearer human_b") return { ok: true, principal: "guest", isHuman: true, spaceId: "spc_b" };
      return { ok: false };
    },
  });

  const api = async (
    token: string,
    method: "GET" | "POST" | "DELETE",
    route: string,
    body?: unknown,
  ) => {
    const res = await fetch(daemon!.url + route, {
      method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, json: (await res.json()) as Record<string, unknown> };
  };

  assert.equal((await api("human", "POST", "/api/spaces", { id: "spc_a", name: "Space A" })).status, 201);
  assert.equal((await api("human", "POST", "/api/spaces", { id: "spc_b", name: "Space B" })).status, 201);

  const REV1_ONLY_CANARY = "NOTE_REV1_HISTORY_FORGET_CANARY_77391";
  const SECRET_VAL = "sk-ant-api03-REVFIREWALLSECRETVALUE998877665544332211";

  // Rev 1: human creates note with two human blocks (including canary)
  const createRes = await api("human", "POST", "/api/spaces/spc_a/notes", {
    id: "note_tl",
    title: "Timeline Spec v1",
    blocks: [
      { id: "b_keep", kind: "paragraph", content: "Human core paragraph" },
      { id: "b_old", kind: "paragraph", content: `Initial draft ${REV1_ONLY_CANARY}` },
    ],
  });
  assert.equal(createRes.status, 201);

  // Rev 2: agent appends an AI block (allowed — does not touch human blocks)
  const edit2 = await api("agent_a", "POST", "/api/spaces/spc_a/notes/note_tl/edits", {
    baseRevision: 1,
    operations: [{ op: "insert", id: "b_ai", kind: "paragraph", content: "AI note v2" }],
  });
  assert.equal(edit2.status, 200);

  // Rev 3: human updates title, modifies b_old (erasing canary from live note_blocks), adds b_new, and moves b_ai to top
  const edit3 = await api("human", "POST", "/api/spaces/spc_a/notes/note_tl/edits", {
    baseRevision: 2,
    title: "Timeline Spec v3",
    operations: [
      { op: "update", blockId: "b_old", content: "Cleaned paragraph without canary" },
      { op: "insert", id: "b_new", kind: "quote", content: "Added quote v3" },
      { op: "move", blockId: "b_ai", afterBlockId: null },
    ],
  });
  assert.equal(edit3.status, 200);

  // Rev 4: agent updates its own AI block
  const edit4 = await api("agent_a", "POST", "/api/spaces/spc_a/notes/note_tl/edits", {
    baseRevision: 3,
    operations: [{ op: "update", blockId: "b_ai", content: "AI note v4 refined" }],
  });
  assert.equal(edit4.status, 200);

  // Paginated list (limit=2 -> [4, 3], then beforeRevision=3 -> [2, 1])
  const page1 = await api("human", "GET", "/api/spaces/spc_a/notes/note_tl/revisions?limit=2");
  assert.equal(page1.status, 200);
  const parsedPage1 = ListNoteRevisionsResponseSchema.parse(page1.json);
  assert.deepStrictEqual(parsedPage1.revisions.map((r) => r.revision), [4, 3]);
  assert.equal(parsedPage1.hasMore, true);
  assert.equal(parsedPage1.nextBeforeRevision, 3);

  const page2 = await api(
    "human",
    "GET",
    `/api/spaces/spc_a/notes/note_tl/revisions?limit=2&beforeRevision=${parsedPage1.nextBeforeRevision}`,
  );
  assert.equal(page2.status, 200);
  const parsedPage2 = ListNoteRevisionsResponseSchema.parse(page2.json);
  assert.deepStrictEqual(parsedPage2.revisions.map((r) => r.revision), [2, 1]);
  assert.equal(parsedPage2.hasMore, false);

  // Snapshot + structured diff (rev 3 compared against rev 2)
  const rev3Res = await api("human", "GET", "/api/spaces/spc_a/notes/note_tl/revisions/3?compareTo=2");
  assert.equal(rev3Res.status, 200);
  const parsedRev3 = GetNoteRevisionResponseSchema.parse(rev3Res.json);
  assert.equal(parsedRev3.revision.revision, 3);
  assert.equal(parsedRev3.diff?.titleChanged, true);
  assert.equal(parsedRev3.diff?.previousTitle, "Timeline Spec v1");
  assert.equal(parsedRev3.diff?.nextTitle, "Timeline Spec v3");
  assert.deepStrictEqual(parsedRev3.diff?.added.map((b) => b.blockId), ["b_new"]);
  assert.deepStrictEqual(parsedRev3.diff?.modified.map((b) => b.blockId), ["b_old"]);
  assert.deepStrictEqual(parsedRev3.diff?.moved.map((b) => b.blockId), ["b_ai"]);

  // Cross-space IDOR rejected (403)
  assert.equal((await api("human", "GET", "/api/spaces/spc_b/notes/note_tl/revisions")).status, 403);
  assert.equal((await api("human_b", "GET", "/api/spaces/spc_a/notes/note_tl/revisions")).status, 403);
  assert.equal(
    (await api("human_b", "POST", "/api/spaces/spc_a/notes/note_tl/revisions/1/restore", { baseRevision: 4 })).status,
    403,
  );

  // Optimistic lock 409 on stale baseRevision
  const staleRestore = await api("human", "POST", "/api/spaces/spc_a/notes/note_tl/revisions/2/restore", {
    baseRevision: 2,
  });
  assert.equal(staleRestore.status, 409);
  assert.equal(staleRestore.json.code, "revision_conflict");
  assert.equal(staleRestore.json.actualRevision, 4);

  // Forged client author rejected (403)
  const forgedRestore = await api("agent_a", "POST", "/api/spaces/spc_a/notes/note_tl/revisions/1/restore", {
    baseRevision: 4,
    author: "user",
  });
  assert.equal(forgedRestore.status, 403);

  // Non-human agent attempting to restore rev 1 (would overwrite human-edited b_old and delete human b_new) -> 403 HumanBlockProtectedError
  const agentBlocked = await api("agent_a", "POST", "/api/spaces/spc_a/notes/note_tl/revisions/1/restore", {
    baseRevision: 4,
  });
  assert.equal(agentBlocked.status, 403);
  assert.equal(agentBlocked.json.code, "human_block_protected");

  // Non-human agent restoring rev 3 (only reverts AI block b_ai from v4 back to v2, leaving all human blocks identical) -> 200
  const agentAllowed = await api("agent_a", "POST", "/api/spaces/spc_a/notes/note_tl/revisions/3/restore", {
    baseRevision: 4,
  });
  assert.equal(agentAllowed.status, 200);
  const parsedAgentRestore = RestoreNoteRevisionResponseSchema.parse(agentAllowed.json);
  assert.equal(parsedAgentRestore.note.revision, 5);
  assert.equal(parsedAgentRestore.restoredFromRevision, 3);
  assert.equal(parsedAgentRestore.revision.author, "silan");
  assert.equal(parsedAgentRestore.revision.actorId, "silan:helper");

  // Human restores rev 1 -> monotonic rev 6, preserves full history 1..6, emits monotonic note.updated
  const cursorBeforeRestore = daemon.store.getLatestCursor();
  const humanRestore = await api("human", "POST", "/api/spaces/spc_a/notes/note_tl/revisions/1/restore", {
    baseRevision: 5,
    changeSummary: "Roll back to initial clean spec",
  });
  assert.equal(humanRestore.status, 200);
  const parsedHumanRestore = RestoreNoteRevisionResponseSchema.parse(humanRestore.json);
  assert.equal(parsedHumanRestore.note.revision, 6);
  assert.equal(parsedHumanRestore.note.title, "Timeline Spec v1");
  assert.equal(parsedHumanRestore.revision.restoredFromRevision, 1);
  assert.equal(parsedHumanRestore.revision.author, "user");
  assert.equal(parsedHumanRestore.revision.actorId, "human:editor");

  const evBatch = daemon.store.getEventsAfter(cursorBeforeRestore, 50);
  const restoreEv = evBatch.events.find((e) => e.type === "note.updated" && e.entityId === "note_tl");
  assert.ok(restoreEv, "Restore must emit note.updated event");
  assert.equal(restoreEv.payload.revision, 6);
  assert.equal(restoreEv.payload.restoredFromRevision, 1);
  assert.equal(restoreEv.payload.actorId, "human:editor");

  // Vault sensitive write firewall blocks restoring a historical snapshot that now matches a stored secret
  const secretNoteRes = await api("human", "POST", "/api/spaces/spc_a/notes", {
    id: "note_sec",
    title: "Pre-secret draft",
    blocks: [{ id: "b_s1", kind: "paragraph", content: "placeholder" }],
  });
  assert.equal(secretNoteRes.status, 201);
  // Seed historical snapshot with literal token before secret is stored in Vault
  daemon.noteStore.applyEdits("note_sec", {
    baseRevision: 1,
    author: "user",
    actorId: "human:editor",
    spaceId: "spc_a",
    operations: [{ op: "update", blockId: "b_s1", content: `old value ${SECRET_VAL}` }],
  });
  daemon.noteStore.applyEdits("note_sec", {
    baseRevision: 2,
    author: "user",
    actorId: "human:editor",
    spaceId: "spc_a",
    operations: [{ op: "update", blockId: "b_s1", content: "scrubbed value" }],
  });
  assert.equal(
    (
      await api("human", "POST", "/api/secrets", {
        name: "TEST_ANT_KEY",
        spaceId: "spc_a",
        kind: "api_key",
        value: SECRET_VAL,
      })
    ).status,
    201,
  );
  const blockedSecretRestore = await api("human", "POST", "/api/spaces/spc_a/notes/note_sec/revisions/2/restore", {
    baseRevision: 3,
  });
  assert.equal(blockedSecretRestore.status, 400);
  assert.equal(blockedSecretRestore.json.error, "SecretPasteBlocked");

  // Also test 0-byte Forget across surviving Personal Wiki note_revisions (compiled block sourced from spc_a!)
  const WIKI_TAINT_CANARY = "WIKI_HISTORY_TAINT_CANARY_55129";
  const wikiNote = daemon.noteStore.createNote({
    id: "note_wiki_survive",
    spaceId: "personal",
    compartmentId: "cmp_personal",
    ownershipMode: "personal_mountable",
    pageKind: "wiki",
    title: "Personal Wiki Page",
    author: "user",
    actorId: "human:editor",
    blocks: [{ id: "b_human_keep", kind: "paragraph", content: "Human personal memory" }],
  });
  daemon.noteStore.applyEdits(wikiNote.id, {
    baseRevision: 1,
    author: "silan",
    actorId: "silan:brain",
    operations: [{ op: "insert", id: "b_compiled_a", kind: "paragraph", content: `Compiled from A: ${WIKI_TAINT_CANARY}` }],
  });
  daemon.noteStore.recordBlockSourceCompartments(wikiNote.id, "b_compiled_a", ["cmp_spc_a"]);

  // Edit note_tl so REV1_ONLY_CANARY exists ONLY in historical note_revisions (not current note_blocks)
  assert.equal(
    (
      await api("human", "POST", "/api/spaces/spc_a/notes/note_tl/edits", {
        baseRevision: 6,
        operations: [{ op: "update", blockId: "b_old", content: "Latest without canary" }],
      })
    ).status,
    200,
  );

  // Forget Space A -> 0 bytes of REV1_ONLY_CANARY and WIKI_TAINT_CANARY on disk + 410 on shredded space
  assert.equal((await api("human", "DELETE", "/api/spaces/spc_a")).status, 200);
  assert.equal((await api("human", "GET", "/api/spaces/spc_a/notes/note_tl/revisions")).status, 404);
  // Also test shredded compartment direct shred -> 410 when space row tombstoned
  assert.equal((await api("human", "POST", "/api/spaces", { id: "spc_shred_only", name: "To Shred" })).status, 201);
  assert.equal(
    (
      await api("human", "POST", "/api/spaces/spc_shred_only/notes", {
        id: "note_shred_410",
        title: "Before shred",
        blocks: [{ id: "b_x", kind: "paragraph", content: "bye" }],
      })
    ).status,
    201,
  );
  assert.equal((await api("human", "POST", "/api/compartments/cmp_spc_shred_only/shred")).status, 200);
  assert.equal((await api("human", "GET", "/api/spaces/spc_shred_only/notes/note_shred_410/revisions")).status, 410);

  // Surviving Personal Wiki note keeps human block and scrubbed revision history
  const survivingWiki = daemon.noteStore.getNote("note_wiki_survive");
  assert.ok(survivingWiki);
  assert.deepStrictEqual(survivingWiki.blocks.map((b) => b.id), ["b_human_keep"]);

  await daemon.close();
  daemon = null;
  assert.equal(countBytesInDir(dataDir, REV1_ONLY_CANARY), 0, "Historical note_revisions canary must be 0 bytes after Forget");
  assert.equal(countBytesInDir(dataDir, WIKI_TAINT_CANARY), 0, "Tainted compiled block in surviving wiki note_revisions must be 0 bytes after Forget");
});

test("NoteRevisions R1 Red-Team Regressions: B1 authorship downgrade, B2 deleted/edited taint & Bot Forget + secret scrub, B3 Vault redaction, H1 block-mount/pre-mount/restore guards, H2 unprefixed archived & tombstoned guards", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-note-revs-r1-"));
  const dataDir = path.join(dir, "data");
  let wallMs = 1_772_000_000_000;
  let bootMs = 10_000;
  const clock = { wallNowMs: () => wallMs, bootNowMs: () => bootMs, monoNowMs: () => bootMs };
  let daemon: DaemonHandle | null = null;

  t.after(async () => {
    try {
      await daemon?.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  daemon = await createDaemon({
    dataDir,
    port: 0,
    clock,
    watchS2Assets: false,
    idleCognition: { enabled: false },
    authenticator({ authorization }): DaemonAuthContext {
      if (authorization === "Bearer human") return { ok: true, principal: "owner", isHuman: true };
      if (authorization === "Bearer human_a") return { ok: true, principal: "owner_a", isHuman: true, spaceId: "spc_a" };
      if (authorization === "Bearer human_page") return { ok: true, principal: "owner_p", isHuman: true, spaceId: "spc_page" };
      if (authorization === "Bearer agent_a") return { ok: true, principal: "silan:brain", isHuman: false, spaceId: "spc_a" };
      if (authorization?.startsWith("Bearer bot:")) {
        return { ok: true, principal: authorization.slice(7), isHuman: false, spaceId: "spc_keep" };
      }
      return { ok: false };
    },
  });

  const api = async (
    token: string,
    method: "GET" | "POST" | "PUT" | "DELETE",
    route: string,
    body?: unknown,
  ) => {
    const res = await fetch(daemon!.url + route, {
      method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, json: (await res.json()) as Record<string, unknown> };
  };

  assert.equal((await api("human", "POST", "/api/spaces", { id: "spc_a", name: "Space A" })).status, 201);
  assert.equal((await api("human", "POST", "/api/spaces", { id: "spc_keep", name: "Space Keep" })).status, 201);
  assert.equal((await api("human", "POST", "/api/spaces", { id: "spc_blk", name: "Block Mounted Space" })).status, 201);
  assert.equal((await api("human", "POST", "/api/spaces", { id: "spc_page", name: "Page Mounted Space" })).status, 201);
  assert.equal((await api("human", "POST", "/api/spaces", { id: "spc_arch", name: "Archived Space" })).status, 201);

  // --- B1: Bot CANNOT downgrade a human-authored block back to non-human via restore even if content is identical! ---
  assert.equal(
    (
      await api("agent_a", "POST", "/api/spaces/spc_a/notes", {
        id: "note_b1",
        title: "B1 Authorship Test",
        blocks: [{ id: "b1", kind: "paragraph", content: "Shared sentence" }],
      })
    ).status,
    201,
  );
  // Human claims/edits b1 in rev 2 with IDENTICAL content -> b1 is now author='user'
  assert.equal(
    (
      await api("human", "POST", "/api/spaces/spc_a/notes/note_b1/edits", {
        baseRevision: 1,
        operations: [{ op: "update", blockId: "b1", content: "Shared sentence" }],
      })
    ).status,
    200,
  );
  assert.equal(daemon.noteStore.getNote("note_b1")?.blocks[0]?.author, "user");
  const b1Attack = await api("agent_a", "POST", "/api/spaces/spc_a/notes/note_b1/revisions/1/restore", {
    baseRevision: 2,
  });
  assert.equal(b1Attack.status, 403, "B1: non-human restore attempting to downgrade human block author MUST fail with 403");
  assert.equal(b1Attack.json.code, "human_block_protected");
  assert.equal(daemon.noteStore.getNote("note_b1")?.blocks[0]?.author, "user");

  // --- B3: Non-human & space-scoped human reading revisions & diffs MUST have Space + Global Vault secrets redacted! ---
  const SPC_A_SECRET = "SPC_A_RETRO_REV_SECRET_774411";
  const GLOBAL_SECRET = "GLOBAL_RETRO_REV_SECRET_992200";
  assert.equal(
    (
      await api("human", "POST", "/api/spaces/spc_a/notes", {
        id: "note_b3",
        title: `Title ${SPC_A_SECRET}`,
        blocks: [{ id: "b_s", kind: "paragraph", content: `Rev1 ${SPC_A_SECRET} and ${GLOBAL_SECRET}` }],
      })
    ).status,
    201,
  );
  assert.equal(
    (
      await api("human", "POST", "/api/spaces/spc_a/notes/note_b3/edits", {
        baseRevision: 1,
        operations: [{ op: "update", blockId: "b_s", content: `Rev2 ${GLOBAL_SECRET} updated` }],
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await api("human", "POST", "/api/secrets", {
        name: "SPCA_KEY",
        spaceId: "spc_a",
        kind: "api_key",
        value: SPC_A_SECRET,
      })
    ).status,
    201,
  );
  assert.equal(
    (
      await api("human", "POST", "/api/secrets", {
        name: "GLOBAL_MASTER_ORACLE_NAME",
        spaceId: null,
        kind: "api_key",
        value: GLOBAL_SECRET,
      })
    ).status,
    201,
  );

  for (const caller of ["agent_a", "human_a"] as const) {
    const rev2Res = await api(caller, "GET", "/api/spaces/spc_a/notes/note_b3/revisions/2");
    assert.equal(rev2Res.status, 200);
    const wire = JSON.stringify(rev2Res.json);
    assert.equal(wire.includes(SPC_A_SECRET), false, `B3 (${caller}): Space Vault secret must be redacted in revision/diff`);
    assert.equal(wire.includes(GLOBAL_SECRET), false, `B3 (${caller}): Global Vault secret must be redacted in revision/diff`);
    assert.equal(wire.includes("GLOBAL_MASTER_ORACLE_NAME"), false, `B3 (${caller}): Global secret name must not leak (anonymous redaction)`);
  }

  // --- H1: mount_scope='block' denied whole-note revisions; page-mount hides pre-mount history; non-sovereign mounted restore denied ---
  wallMs += 1_000;
  const personalNote = daemon.noteStore.createNote({
    id: "note_h1_personal",
    spaceId: "personal",
    compartmentId: "cmp_personal",
    ownershipMode: "personal_mountable",
    title: "Personal Journal",
    author: "user",
    actorId: "human:owner",
    blocks: [
      { id: "blk_pub", kind: "paragraph", content: "Pre-mount secret rev 1" },
      { id: "blk_priv", kind: "paragraph", content: "Private sibling" },
    ],
  });
  wallMs += 1_000;
  daemon.noteStore.applyEdits(personalNote.id, {
    baseRevision: 1,
    author: "user",
    actorId: "human:owner",
    operations: [{ op: "update", blockId: "blk_pub", content: "Pre-mount secret rev 2" }],
  });
  wallMs += 5_000; // mount timestamp is strictly AFTER rev 1 and rev 2
  assert.equal(
    (
      await api("human", "PUT", `/api/notes/${personalNote.id}/mounts`, {
        mounts: [
          { spaceId: "spc_blk", mountScope: "block", blockId: "blk_pub" },
          { spaceId: "spc_page", mountScope: "page" },
        ],
      })
    ).status,
    200,
  );
  wallMs += 1_000;
  daemon.noteStore.applyEdits(personalNote.id, {
    baseRevision: 2,
    author: "user",
    actorId: "human:owner",
    operations: [{ op: "update", blockId: "blk_pub", content: "Post-mount rev 3" }],
  });

  // Block-only mounted space MUST be denied whole-note revision timeline/get/restore
  assert.equal((await api("human", "GET", `/api/spaces/spc_blk/notes/${personalNote.id}/revisions`)).status, 403);
  assert.equal((await api("human", "GET", `/api/spaces/spc_blk/notes/${personalNote.id}/revisions/3`)).status, 403);
  assert.equal(
    (await api("human", "POST", `/api/spaces/spc_blk/notes/${personalNote.id}/revisions/3/restore`, { baseRevision: 3 })).status,
    403,
  );

  // Page-mounted space ONLY sees post-mount revisions (>= mounted_at_ms), NEVER pre-mount rev 1/2 or diff against rev 2!
  const pageRevs = await api("human_page", "GET", `/api/spaces/spc_page/notes/${personalNote.id}/revisions`);
  assert.equal(pageRevs.status, 200);
  const pageList = ListNoteRevisionsResponseSchema.parse(pageRevs.json);
  assert.deepStrictEqual(pageList.revisions.map((r) => r.revision), [3]);
  assert.equal((await api("human_page", "GET", `/api/spaces/spc_page/notes/${personalNote.id}/revisions/1`)).status, 404);
  assert.equal((await api("human_page", "GET", `/api/spaces/spc_page/notes/${personalNote.id}/revisions/2`)).status, 404);
  const pageRev3 = await api("human_page", "GET", `/api/spaces/spc_page/notes/${personalNote.id}/revisions/3`);
  assert.equal(pageRev3.status, 200);
  assert.equal(pageRev3.json.diff, null, "H1: default diff must NOT leak pre-mount revision 2");

  // Non-sovereign principal in mounted space CANNOT restore personal source note
  const scopedMountedRestore = await api(
    "human_page",
    "POST",
    `/api/spaces/spc_page/notes/${personalNote.id}/revisions/3/restore`,
    { baseRevision: 3 },
  );
  assert.equal(scopedMountedRestore.status, 403);

  // --- H2: Unprefixed `/api/notes/:id/revisions/:rev/restore` on archived space (409) & tombstoned shared space (409) ---
  assert.equal(
    (
      await api("human", "POST", "/api/spaces/spc_arch/notes", {
        id: "note_arch_h2",
        title: "Archived Note",
        blocks: [{ id: "ba", kind: "paragraph", content: "v1" }],
      })
    ).status,
    201,
  );
  daemon.store.bots.archiveSpace("spc_arch", daemon.kernel.getAuthorityEpoch());
  const unprefixedArchivedRestore = await api("human", "POST", "/api/notes/note_arch_h2/revisions/1/restore", {
    baseRevision: 1,
  });
  assert.equal(unprefixedArchivedRestore.status, 409, "H2: unprefixed restore on archived space must fail with 409");

  const sharedCreate = await api("human", "POST", "/api/shared-spaces", { name: "Shared Tombstone Room" });
  assert.equal(sharedCreate.status, 201);
  const sharedSpaceId = (sharedCreate.json.space as { id: string }).id;
  assert.equal(
    (
      await api("human", "POST", `/api/spaces/${sharedSpaceId}/notes`, {
        id: "note_sh_tomb",
        title: "Shared Note",
        blocks: [{ id: "bsh", kind: "paragraph", content: "shared v1" }],
      })
    ).status,
    201,
  );
  assert.equal((await api("human", "POST", `/api/shared-spaces/${sharedSpaceId}/withdraw-share`, {})).status, 200);
  assert.equal((await api("human", "GET", `/api/spaces/${sharedSpaceId}/notes/note_sh_tomb/revisions`)).status, 409);
  assert.equal((await api("human", "GET", "/api/notes/note_sh_tomb/revisions")).status, 409);
  assert.equal(
    (await api("human", "POST", "/api/notes/note_sh_tomb/revisions/1/restore", { baseRevision: 1 })).status,
    409,
  );

  // --- B2: Deleted & Human-edited cross-space compiled blocks + Bot Forget + scrub-accident 0-byte guarantees ---
  const DELETED_TAINT_CANARY = "B2_DELETED_COMPILED_CANARY_44192";
  const EDITED_TAINT_CANARY = "B2_HUMAN_EDITED_COMPILED_CANARY_88371";
  const BOT_REV_CANARY = "B2_FORGOTTEN_BOT_HISTORY_CANARY_61904";
  const SCRUB_REV_CANARY = "B2_ACCIDENT_SCRUB_REV_CANARY_55991";

  const wikiB2 = daemon.noteStore.createNote({
    id: "note_wiki_b2",
    spaceId: "personal",
    compartmentId: "cmp_personal",
    ownershipMode: "personal_mountable",
    pageKind: "wiki",
    title: "B2 Wiki",
    author: "user",
    actorId: "human:owner",
    blocks: [{ id: "b_keep", kind: "paragraph", content: "Human root block" }],
  });
  // Rev 2: add two compiled blocks tainted from spc_a
  daemon.noteStore.applyEdits(wikiB2.id, {
    baseRevision: 1,
    author: "silan",
    actorId: "silan:brain",
    operations: [
      { op: "insert", id: "b_del_a", kind: "paragraph", content: `From A deleted later: ${DELETED_TAINT_CANARY}` },
      { op: "insert", id: "b_edit_a", kind: "paragraph", content: `From A edited later: ${EDITED_TAINT_CANARY}` },
    ],
  });
  daemon.noteStore.recordBlockSourceCompartments(wikiB2.id, "b_del_a", ["cmp_spc_a"]);
  daemon.noteStore.recordBlockSourceCompartments(wikiB2.id, "b_edit_a", ["cmp_spc_a"]);
  // Rev 3: delete b_del_a AND human rewrites b_edit_a into author='user' clean content!
  daemon.noteStore.applyEdits(wikiB2.id, {
    baseRevision: 2,
    author: "user",
    actorId: "human:owner",
    operations: [
      { op: "delete", blockId: "b_del_a" },
      { op: "update", blockId: "b_edit_a", content: "Human completely rewrote this cleanly" },
    ],
  });

  // Bot writes into Space Keep note -> Forget Bot must wipe BOT_REV_CANARY AND botId from note_revisions & note_blocks
  const botCreate = await api("human", "POST", "/api/bots", {
    name: "Forgettable Bot",
    handle: "forgetbot_r1",
    personaPrompt: "Assistant",
  });
  assert.equal(botCreate.status, 201);
  const botId = String((botCreate.json.bot as { id: string }).id);
  const botCompartmentId = String((botCreate.json.bot as { compartmentId: string }).compartmentId);
  assert.equal(
    (
      await api("human", "POST", "/api/spaces/spc_keep/notes", {
        id: "note_bot_b2",
        title: "Space Keep Note",
        blocks: [{ id: "b_hum_keep", kind: "paragraph", content: "Human block survives bot forget" }],
      })
    ).status,
    201,
  );
  assert.equal(
    (
      await api(`bot:${botId}`, "POST", "/api/spaces/spc_keep/notes/note_bot_b2/edits", {
        baseRevision: 1,
        operations: [{ op: "insert", id: "b_bot_written", kind: "paragraph", content: `Bot authored ${BOT_REV_CANARY}` }],
      })
    ).status,
    200,
  );

  // Accidental secret scrub across historical note_revisions (secret only in rev 1, replaced in rev 2)
  assert.equal(
    (
      await api("human", "POST", "/api/spaces/spc_keep/notes", {
        id: "note_scrub_b2",
        title: "Scrub History Test",
        blocks: [{ id: "b_sc", kind: "paragraph", content: `Oops leaked ${SCRUB_REV_CANARY}` }],
      })
    ).status,
    201,
  );
  assert.equal(
    (
      await api("human", "POST", "/api/spaces/spc_keep/notes/note_scrub_b2/edits", {
        baseRevision: 1,
        operations: [{ op: "update", blockId: "b_sc", content: "Cleaned up in rev 2" }],
      })
    ).status,
    200,
  );
  const scrubRes = await api("human", "POST", "/api/secrets/scrub-accident", {
    spaceId: "spc_keep",
    literalText: SCRUB_REV_CANARY,
  });
  assert.equal(scrubRes.status, 200);

  // Forget Space A & Forget Bot -> 0 bytes for all canaries & forgotten botId
  assert.equal((await api("human", "DELETE", "/api/spaces/spc_a")).status, 200);
  assert.equal((await api("human", "POST", `/api/compartments/${botCompartmentId}/shred`)).status, 200);

  // Verify surviving notes kept human content cleanly and zero botId/canary remains in note_revisions or note_blocks
  const survivedWiki = daemon.noteStore.getNote("note_wiki_b2")!;
  assert.ok(survivedWiki.blocks.some((b) => b.id === "b_edit_a" && b.content === "Human completely rewrote this cleanly"));
  const survivedKeep = daemon.noteStore.getNote("note_bot_b2")!;
  assert.deepStrictEqual(survivedKeep.blocks.map((b) => b.id), ["b_hum_keep"]);
  const revBotLeak = daemon.noteStore
    .getDatabase()
    .prepare(`SELECT COUNT(*) AS cnt FROM note_revisions WHERE actor_id LIKE ? OR blocks_json LIKE ? OR change_summary LIKE ?`)
    .get(`%${botId}%`, `%${botId}%`, `%${botId}%`) as { cnt: number };
  assert.equal(Number(revBotLeak.cnt), 0, "B2: note_revisions must contain 0 references to forgotten botId");

  await daemon.close();
  daemon = null;
  const cogDbBytes = fs.readFileSync(path.join(dataDir, "cognition.sqlite"));
  assert.equal(countBytesInDir(dataDir, DELETED_TAINT_CANARY), 0, "B2: deleted tainted compiled block must leave 0 bytes in note_revisions");
  assert.equal(countBytesInDir(dataDir, EDITED_TAINT_CANARY), 0, "B2: human-edited tainted compiled block must leave 0 bytes in old note_revisions");
  assert.equal(cogDbBytes.includes(Buffer.from(BOT_REV_CANARY)), false, "B2: forgotten Bot block content must leave 0 bytes in cognition.sqlite");
  assert.equal(cogDbBytes.includes(Buffer.from(`bot:${botId}`)), false, "B2: forgotten Bot actor_id (`bot:<id>`) must leave 0 bytes in cognition.sqlite");
  assert.equal(cogDbBytes.includes(Buffer.from(SCRUB_REV_CANARY)), false, "B2: post-send scrub must leave 0 bytes in historical note_revisions");
});
