import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import {
  DAILY_COMPARTMENT_ID,
  PERSONAL_KNOWLEDGE_COMPARTMENT_ID,
  PERSONAL_KNOWLEDGE_SPACE_ID,
} from "../packages/contracts/src/v055-memory-wiki.ts";
import {
  createSharedSpaceSnapshotFromNote,
  createWikiNoteStoragePort,
  extractWikiLinksFromBlocks,
  getDailyNoteByDate,
  getOrCreateDailyNote,
  HumanBlockProtectedError,
  initNotesSchema,
  listBlockSourceCompartments,
  listDailyNoteMonthIndex,
  listMountedNoteIdsForSpace,
  NoteBoundaryError,
  NoteStore,
  NoteValidationError,
  recommendSpacesForNote,
  RevisionConflictError,
} from "../packages/notes/src/index.ts";

const T0 = 1_766_300_000_000;

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function scanDbFilesForMarker(dir: string, baseName: string, marker: string): number {
  const needle = Buffer.from(marker, "utf8");
  let hits = 0;
  for (const suffix of ["", "-wal", "-shm"]) {
    const filePath = path.join(dir, `${baseName}${suffix}`);
    if (!fs.existsSync(filePath)) continue;
    const buf = fs.readFileSync(filePath);
    let idx = buf.indexOf(needle);
    while (idx !== -1) {
      hits += 1;
      idx = buf.indexOf(needle, idx + 1);
    }
  }
  return hits;
}

test("M2B-1: Idempotent legacy DB migration upgrades notes columns and 7-kind note_blocks CHECK without data loss", () => {
  const dir = makeTempDir("silan-v055-legacy-");
  const dbPath = path.join(dir, "legacy-notes.sqlite");
  try {
    const raw = new DatabaseSync(dbPath);
    raw.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      CREATE TABLE notes (
        id TEXT PRIMARY KEY,
        space_id TEXT NOT NULL,
        compartment_id TEXT NOT NULL,
        title TEXT NOT NULL,
        revision INTEGER NOT NULL CHECK(revision >= 1),
        tags_json TEXT NOT NULL DEFAULT '[]',
        created_at_ms INTEGER NOT NULL,
        updated_at_ms INTEGER NOT NULL
      );
      CREATE TABLE note_sections (
        id TEXT NOT NULL,
        note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
        space_id TEXT NOT NULL,
        compartment_id TEXT NOT NULL,
        heading_block_id TEXT,
        title TEXT NOT NULL,
        level INTEGER NOT NULL,
        position INTEGER NOT NULL,
        summary TEXT NOT NULL DEFAULT '',
        block_count INTEGER NOT NULL DEFAULT 0,
        estimated_tokens INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (note_id, id)
      );
      CREATE TABLE note_blocks (
        id TEXT NOT NULL,
        note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
        space_id TEXT NOT NULL,
        compartment_id TEXT NOT NULL,
        section_id TEXT,
        position INTEGER NOT NULL CHECK(position >= 0),
        kind TEXT NOT NULL CHECK(kind IN ('heading', 'paragraph', 'list', 'code', 'quote', 'table', 'divider')),
        heading_level INTEGER CHECK(heading_level IS NULL OR (heading_level >= 1 AND heading_level <= 6)),
        content TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        author TEXT NOT NULL CHECK(author IN ('user', 'silan', 'persona')),
        actor_id TEXT NOT NULL,
        source_ref TEXT,
        block_revision INTEGER NOT NULL CHECK(block_revision >= 1),
        created_at_ms INTEGER NOT NULL,
        updated_at_ms INTEGER NOT NULL,
        PRIMARY KEY (note_id, id)
      );
      CREATE VIRTUAL TABLE note_fts USING fts5(
        note_id UNINDEXED, block_id UNINDEXED, section_id UNINDEXED, space_id UNINDEXED, compartment_id UNINDEXED,
        title, section_title, content, tokenize = 'trigram'
      );
    `);
    raw
      .prepare(`INSERT INTO notes VALUES ('note_old_1', 'spc_old', 'cmp_old', 'Legacy Note', 1, '["old"]', ?, ?)`)
      .run(T0, T0);
    raw
      .prepare(
        `INSERT INTO note_blocks VALUES ('blk_old_1', 'note_old_1', 'spc_old', 'cmp_old', 'sec_1', 0, 'paragraph', NULL, 'Preserved legacy body', 'abcd1234abcd1234', 'user', 'human:lev', NULL, 1, ?, ?)`,
      )
      .run(T0, T0);
    raw
      .prepare(
        `INSERT INTO note_sections VALUES ('sec_1', 'note_old_1', 'spc_old', 'cmp_old', NULL, 'Legacy Note', 0, 0, 'Preserved legacy body', 1, 5)`,
      )
      .run();
    raw.close();

    const store = new NoteStore({ dbPath, nowMs: () => T0 + 1000 });
    try {
      // Idempotent second call must succeed cleanly
      initNotesSchema(store.getDatabase());

      const migrated = store.getNote("note_old_1");
      assert.ok(migrated);
      assert.equal(migrated.title, "Legacy Note");
      assert.equal(migrated.ownershipMode, "space_exclusive");
      assert.equal(migrated.pageKind, "standard");
      assert.equal(migrated.wikiStatus, "active");
      assert.deepStrictEqual(migrated.aliases, []);
      assert.equal(migrated.blocks.length, 1);
      assert.equal(migrated.blocks[0].content, "Preserved legacy body");

      // Upgraded note_blocks CHECK accepts 'surface' blocks
      const surfaceJson = JSON.stringify({
        version: 1,
        surfaceId: "surf_1",
        surfaceKind: "budget_table",
        title: "Bakery Butter Quotes",
        summary: "Updated vendor pricing",
        fallbackMarkdown: "| Vendor | Price |\n| --- | --- |\n| Meadow | 68 CNY/kg |",
      });
      const updated = store.applyEdits("note_old_1", {
        baseRevision: 1,
        author: "user",
        actorId: "human:lev",
        operations: [{ op: "insert", id: "blk_surf_1", kind: "surface", content: surfaceJson }],
      });
      assert.equal(updated.blocks.length, 2);
      assert.equal(updated.blocks[1].kind, "surface");
    } finally {
      store.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("M2B-2: Surface block deterministic Markdown export (zero raw JSON) and FTS5 indexing via extractBlockIndexText", () => {
  const store = new NoteStore({ nowMs: () => T0 });
  try {
    const surfacePayload = JSON.stringify({
      version: 1,
      surfaceId: "surf_pricing_42",
      surfaceKind: "supplier_comparison",
      title: "Spring Packaging Quote Board",
      summary: "Eco kraft box lead time and MOQ summary",
      fallbackMarkdown: "### Packaging Board\n- BoxCo: 2.4 CNY / unit (MOQ 500)",
      data: { secretInternalJsonKey: "SHOULD_NOT_APPEAR_IN_EXPORT" },
    });

    const doc = store.createNote({
      id: "note_surface",
      spaceId: "spc_bakery",
      compartmentId: "cmp_bakery",
      title: "Supplier Notes",
      author: "user",
      actorId: "human:owner",
      blocks: [
        { id: "blk_p", kind: "paragraph", content: "Review supplier schedule before Friday." },
        { id: "blk_surf", kind: "surface", content: surfacePayload },
      ],
    });

    const plainMd = store.exportMarkdown(doc.id, { includeAnchors: false });
    assert.ok(plainMd.includes("### Packaging Board\n- BoxCo: 2.4 CNY / unit (MOQ 500)"));
    assert.equal(plainMd.includes("surf_pricing_42"), false);
    assert.equal(plainMd.includes("fallbackMarkdown"), false);
    assert.equal(plainMd.includes("SHOULD_NOT_APPEAR_IN_EXPORT"), false);

    // Searchable by surface title, summary, and fallbackMarkdown (never raw JSON in snippet)
    const byTitle = store.searchNotes({ query: "Packaging Quote Board", spaceId: "spc_bakery" });
    assert.equal(byTitle.length, 1);
    assert.equal(byTitle[0].blockId, "blk_surf");
    assert.equal(byTitle[0].snippet.includes("surfaceId"), false);

    const bySummary = store.searchNotes({ query: "kraft box lead time", spaceId: "spc_bakery" });
    assert.equal(bySummary.length, 1);
    assert.equal(bySummary[0].blockId, "blk_surf");

    const byFallback = store.searchNotes({ query: "BoxCo", spaceId: "spc_bakery" });
    assert.equal(byFallback.length, 1);
    assert.equal(byFallback[0].blockId, "blk_surf");
  } finally {
    store.close();
  }
});

test("M2B-3: Multi-space zero-copy mounts, boundary/delete guards, recommendations, and isolated shared snapshots", () => {
  let now = T0;
  const store = new NoteStore({ nowMs: () => now });
  try {
    const personal = store.createNote({
      id: "note_personal_1",
      spaceId: PERSONAL_KNOWLEDGE_SPACE_ID,
      compartmentId: PERSONAL_KNOWLEDGE_COMPARTMENT_ID,
      ownershipMode: "personal_mountable",
      title: "原料采购与春季新品配方",
      author: "user",
      actorId: "human:owner",
      tags: ["采购", "bakery"],
      blocks: [
        { id: "blk_u1", kind: "paragraph", content: "黄油涨价至68元/公斤，需要同步春季新品成本表。" },
        { id: "blk_ai1", kind: "paragraph", content: "AI note: check distributor discount.", author: "silan", actorId: "agent:silan" },
      ],
    });

    // Reject mounting space_exclusive notes
    const exclusive = store.createNote({
      id: "note_excl_1",
      spaceId: "spc_a",
      compartmentId: "cmp_a",
      ownershipMode: "space_exclusive",
      title: "Space A Exclusive",
      author: "user",
      actorId: "human:owner",
      blocks: [{ id: "blk_e1", kind: "paragraph", content: "Private to space A" }],
    });
    assert.throws(
      () => store.mountNote(exclusive.id, [{ spaceId: "spc_b", spaceCompartmentId: "cmp_b" }], "human:owner"),
      NoteValidationError,
    );

    // Block-scoped mount validates block existence
    assert.throws(
      () =>
        store.mountNote(
          personal.id,
          [{ spaceId: "spc_a", spaceCompartmentId: "cmp_a", mountScope: "block", blockId: "blk_missing" }],
          "human:owner",
        ),
      NoteValidationError,
    );

    // Mount personal note to Space A (page) and Space B (page + block)
    const mounts = store.mountNote(
      personal.id,
      [
        { spaceId: "spc_a", spaceCompartmentId: "cmp_a", mountScope: "page" },
        { spaceId: "spc_b", spaceCompartmentId: "cmp_b", mountScope: "page" },
        { spaceId: "spc_b", spaceCompartmentId: "cmp_b", mountScope: "block", blockId: "blk_u1" },
      ],
      "human:owner",
    );
    assert.equal(mounts.length, 3);
    assert.deepStrictEqual(listMountedNoteIdsForSpace(store.getDatabase(), "spc_b"), ["note_personal_1"]);

    // Appears in BOTH listNotes and searchNotes for Space A and Space B, NOT Space C
    assert.ok(store.listNotes({ spaceId: "spc_a" }).some((n) => n.id === personal.id));
    assert.ok(store.listNotes({ spaceId: "spc_b" }).some((n) => n.id === personal.id));
    assert.equal(store.listNotes({ spaceId: "spc_c" }).length, 0);
    assert.equal(store.searchNotes({ query: "黄油涨价", spaceId: "spc_a" })[0]?.noteId, personal.id);
    assert.equal(store.searchNotes({ query: "黄油涨价", spaceId: "spc_b" })[0]?.noteId, personal.id);
    assert.equal(store.searchNotes({ query: "黄油涨价", spaceId: "spc_c" }).length, 0);
    assert.throws(() => store.getNote(personal.id, { spaceId: "spc_c" }), NoteBoundaryError);

    // Zero-copy edit from Space B reflects immediately in Space A
    now += 500;
    const edited = store.applyEdits(personal.id, {
      spaceId: "spc_b",
      baseRevision: 1,
      author: "silan",
      actorId: "agent:silan",
      operations: [{ op: "update", blockId: "blk_ai1", content: "Updated from Space B via mount!" }],
    });
    assert.equal(edited.revision, 2);
    const seenFromA = store.getNote(personal.id, { spaceId: "spc_a" })!;
    assert.equal(seenFromA.revision, 2);
    assert.equal(seenFromA.blocks[1].content, "Updated from Space B via mount!");
    assert.deepStrictEqual(seenFromA.mountedSpaceIds, ["spc_a", "spc_b"]);

    // Stale baseRevision and HumanBlockProtectedError still enforced through mounted space!
    assert.throws(
      () =>
        store.applyEdits(personal.id, {
          spaceId: "spc_a",
          baseRevision: 1,
          author: "user",
          actorId: "human:owner",
          operations: [{ op: "update", blockId: "blk_u1", content: "Stale edit" }],
        }),
      RevisionConflictError,
    );
    assert.throws(
      () =>
        store.applyEdits(personal.id, {
          spaceId: "spc_b",
          baseRevision: 2,
          author: "silan",
          actorId: "agent:silan",
          operations: [{ op: "update", blockId: "blk_u1", content: "Forbidden AI overwrite" }],
        }),
      HumanBlockProtectedError,
    );

    // Cannot delete a personal note from a space where it is only mounted
    assert.throws(() => store.deleteNote(personal.id, "spc_b"), NoteBoundaryError);

    // Space recommendations score overlap and flag alreadyMounted
    const recs = recommendSpacesForNote(store.getDatabase(), {
      noteId: personal.id,
      candidateSpaces: [
        { id: "spc_a", name: "原料采购", description: "黄油与面粉供应商", tags: ["采购"], compartmentId: "cmp_a" },
        { id: "spc_spring", name: "春季新品", description: "新品研发配方", tags: ["bakery", "新品"], compartmentId: "cmp_spring" },
        { id: "spc_unrelated", name: "税务归档", description: "发票", tags: ["tax"], compartmentId: "cmp_tax" },
      ],
      limit: 3,
    });
    assert.equal(recs.length, 2);
    assert.equal(recs.find((r) => r.spaceId === "spc_a")?.alreadyMounted, true);
    assert.equal(recs.find((r) => r.spaceId === "spc_spring")?.alreadyMounted, false);

    // Shared snapshot creates isolated copy, NEVER a live mount, and rejects live mounting
    const snapshot = createSharedSpaceSnapshotFromNote(store, {
      sourceNoteId: personal.id,
      targetSpaceId: "spc_shared_partner",
      targetCompartmentId: "cmp_shared_partner",
      actorId: "human:owner",
      sanitizedBlocks: [{ kind: "paragraph", content: "Sanitized partner butter price: 68 CNY/kg." }],
      nowMs: now + 100,
    });
    assert.equal(snapshot.ownershipMode, "shared_snapshot");
    assert.equal(snapshot.spaceId, "spc_shared_partner");
    assert.equal(store.listNoteMounts(personal.id).some((m) => m.spaceId === "spc_shared_partner"), false);
    assert.throws(
      () => store.mountNote(snapshot.id, [{ spaceId: "spc_a", spaceCompartmentId: "cmp_a" }], "human:owner"),
      NoteValidationError,
    );

    // Further edits on personal note do NOT leak into shared snapshot
    store.applyEdits(personal.id, {
      baseRevision: 2,
      author: "user",
      actorId: "human:owner",
      operations: [{ op: "insert", kind: "paragraph", content: "Private margin secret: 45% markup" }],
    });
    const snapReloaded = store.getNote(snapshot.id)!;
    assert.equal(snapReloaded.blocks.length, 1);
    assert.equal(snapReloaded.blocks[0].content.includes("markup"), false);
  } finally {
    store.close();
  }
});

test("M2B-4: Today daily note lazy creation and Rank-5 monthly index with excluded compartments guard", () => {
  const store = new NoteStore({ nowMs: () => T0 });
  try {
    assert.equal(getDailyNoteByDate(store, "2026-12-21"), null);

    const d21 = getOrCreateDailyNote(store, {
      dateKey: "2026-12-21",
      actorId: "human:lev",
      blocks: [
        { kind: "paragraph", content: "Morning check-in." },
        { kind: "paragraph", content: "Confirm packaging samples." },
      ],
    });
    assert.equal(d21.pageKind, "daily");
    assert.equal(d21.dailyDate, "2026-12-21");
    assert.equal(d21.ownershipMode, "personal_mountable");
    assert.equal(d21.spaceId, PERSONAL_KNOWLEDGE_SPACE_ID);
    assert.equal(d21.compartmentId, DAILY_COMPARTMENT_ID);
    assert.ok(d21.tags.includes("today-daily"));
    assert.ok(d21.tags.includes("daily:2026-12-21"));

    // Calling again returns the same note idempotently
    const d21Again = getOrCreateDailyNote(store, { dateKey: "2026-12-21", actorId: "human:lev" });
    assert.equal(d21Again.id, d21.id);

    // Another day in same month, one in another month, one in excluded compartment
    getOrCreateDailyNote(store, {
      dateKey: "2026-12-05",
      actorId: "human:lev",
      blocks: [{ kind: "paragraph", content: "Earlier December note" }],
    });
    getOrCreateDailyNote(store, {
      dateKey: "2026-11-30",
      actorId: "human:lev",
      blocks: [{ kind: "paragraph", content: "November note" }],
    });
    getOrCreateDailyNote(store, {
      dateKey: "2026-12-18",
      actorId: "human:lev",
      compartmentId: "cmp_hidden_daily",
      blocks: [{ kind: "paragraph", content: "Blind/excluded compartment daily note" }],
    });

    const decIndex = listDailyNoteMonthIndex(store.getDatabase(), {
      month: "2026-12",
      excludedCompartmentIds: ["cmp_hidden_daily"],
    });
    assert.deepStrictEqual(
      decIndex.map((d) => ({ date: d.date, hasNote: d.hasNote, blockCount: d.blockCount })),
      [
        { date: "2026-12-05", hasNote: true, blockCount: 1 },
        { date: "2026-12-21", hasNote: true, blockCount: 2 },
      ],
    );
  } finally {
    store.close();
  }
});

test("M2B-5: Wiki links extraction (headings, aliases, skipping code), auto-resolution, backlinks & WikiNoteStoragePort", () => {
  const store = new NoteStore({ nowMs: () => T0 });
  try {
    // Pure scanner tests
    const extracted = extractWikiLinksFromBlocks([
      {
        id: "b1",
        kind: "paragraph",
        content:
          "See [[Spring Menu]], [[Spring Menu#Pricing|春季价目]], `[[InlineCodeIgnored]]`, and [[供应商名单|Suppliers]].\n```md\n[[FencedCodeIgnored]]\n```\nAfter fence [[Evergreen Index#Top]].",
      },
      { id: "b2", kind: "code", content: "const x = '[[CodeBlockIgnored]]';" },
    ]);
    assert.deepStrictEqual(
      extracted.map((e) => ({
        target: e.rawTarget,
        norm: e.normalizedTarget,
        heading: e.targetHeading,
        alias: e.displayAlias,
      })),
      [
        { target: "Spring Menu", norm: "spring-menu", heading: null, alias: null },
        { target: "Spring Menu", norm: "spring-menu", heading: "Pricing", alias: "春季价目" },
        { target: "供应商名单", norm: "供应商名单", heading: null, alias: "Suppliers" },
        { target: "Evergreen Index", norm: "evergreen-index", heading: "Top", alias: null },
      ],
    );

    const wikiPort = createWikiNoteStoragePort(store);

    // Create source note linking to an unresolved target "Spring Menu"
    const source = store.createNote({
      id: "note_daily_src",
      spaceId: PERSONAL_KNOWLEDGE_SPACE_ID,
      compartmentId: DAILY_COMPARTMENT_ID,
      ownershipMode: "personal_mountable",
      pageKind: "daily",
      dailyDate: "2026-12-21",
      title: "Today · 2026-12-21",
      author: "user",
      actorId: "human:lev",
      blocks: [{ id: "blk_ref", kind: "paragraph", content: "Drafted ideas for [[Spring Menu#Pricing|Menu]] and [[Missing Page]]." }],
    });

    const beforeBacklinks = wikiPort.listBacklinks(source.id);
    assert.equal(beforeBacklinks.outgoing.length, 2);
    assert.equal(beforeBacklinks.outgoing.every((l) => !l.resolved), true);
    assert.deepStrictEqual(beforeBacklinks.unresolvedTargets.sort(), ["Missing Page", "Spring Menu"]);

    // Creating target wiki page automatically resolves the pending link!
    const targetPage = wikiPort.createWikiPage({
      title: "Spring Menu",
      canonicalSlug: "spring-menu",
      compartmentId: PERSONAL_KNOWLEDGE_COMPARTMENT_ID,
      spaceId: PERSONAL_KNOWLEDGE_SPACE_ID,
      ownershipMode: "personal_mountable",
      wikiStatus: "growing",
      aliases: ["春季菜单"],
      tags: ["menu"],
      actorId: "agent:silan",
      blocks: [
        { id: "blk_w1", kind: "heading", headingLevel: 1, content: "Pricing" },
        { id: "blk_w2", kind: "paragraph", content: "Matcha croissant pricing." },
      ],
    });

    assert.equal(wikiPort.findWikiPageBySlug("spring-menu")?.id, targetPage.id);
    assert.equal(wikiPort.listWikiPages({ status: "growing", query: "croissant" }).length, 1);

    const targetBacklinks = wikiPort.listBacklinks(targetPage.id);
    assert.equal(targetBacklinks.incoming.length, 1);
    assert.equal(targetBacklinks.incoming[0].srcNoteId, source.id);
    assert.equal(targetBacklinks.incoming[0].resolved, true);
    assert.equal(targetBacklinks.incoming[0].targetHeading, "Pricing");
    assert.equal(targetBacklinks.incoming[0].displayAlias, "Menu");

    // Excluded compartment hides incoming backlinks
    const maskedBacklinks = wikiPort.listBacklinks(targetPage.id, { excludedCompartmentIds: [DAILY_COMPARTMENT_ID] });
    assert.equal(maskedBacklinks.incoming.length, 0);

    // Compartment isolation: unrelated exclusive space cannot leak resolution across exclusive compartments,
    // and shared_snapshot cannot resolve to personal wiki pages!
    const exclA = store.createNote({
      id: "note_excl_secret",
      spaceId: "spc_secret_x",
      compartmentId: "cmp_secret_x",
      ownershipMode: "space_exclusive",
      title: "Secret Project X",
      author: "user",
      actorId: "human:lev",
      blocks: [{ kind: "paragraph", content: "Top secret" }],
    });
    const exclB = store.createNote({
      id: "note_excl_other",
      spaceId: "spc_other_y",
      compartmentId: "cmp_other_y",
      ownershipMode: "space_exclusive",
      title: "Other Space Note",
      author: "user",
      actorId: "human:lev",
      blocks: [{ kind: "paragraph", content: "Mentions [[Secret Project X]]." }],
    });
    assert.equal(wikiPort.listBacklinks(exclA.id).incoming.length, 0);
    assert.equal(wikiPort.listBacklinks(exclB.id).outgoing[0].resolved, false);

    const sharedSnap = store.createNote({
      id: "note_shared_snap",
      spaceId: "spc_partner",
      compartmentId: "cmp_partner",
      ownershipMode: "shared_snapshot",
      title: "Partner Snapshot",
      author: "user",
      actorId: "human:lev",
      blocks: [{ kind: "paragraph", content: "References [[Spring Menu]]." }],
    });
    assert.equal(wikiPort.listBacklinks(sharedSnap.id).outgoing[0].resolved, false);

    // deleteNoteIfUntouched respects expectedRevision
    const seedPage = wikiPort.createWikiPage({
      title: "Temp Seed",
      canonicalSlug: "temp-seed",
      compartmentId: PERSONAL_KNOWLEDGE_COMPARTMENT_ID,
      spaceId: PERSONAL_KNOWLEDGE_SPACE_ID,
      ownershipMode: "personal_mountable",
      wikiStatus: "seed",
      actorId: "agent:silan",
      blocks: [{ kind: "paragraph", content: "Initial seed" }],
    });
    assert.equal(wikiPort.deleteNoteIfUntouched(seedPage.id, 99), false);
    assert.equal(wikiPort.deleteNoteIfUntouched(seedPage.id, 1), true);
    assert.equal(store.getNote(seedPage.id), null);
  } finally {
    store.close();
  }
});

test("M2B-6: On-disk SQLite selective compartment forget strips only tainted AI blocks (0 bytes) while preserving human edits (B2 regression) and Space B", () => {
  const dir = makeTempDir("silan-v055-selective-forget-");
  const dbPath = path.join(dir, "notes.sqlite");

  const EXCLUSIVE_SECRET = "EXCLUSIVE_SECRET_ALPHA_881";
  const EXCLUSIVE_CJK = "独家机密配方八八一";
  const TAINTED_CMPA_MARKER = "TAINTED_FROM_CMPA_992";
  const HUMAN_SURVIVES_MARKER = "HUMAN_SURVIVES_777";
  const CMPB_SURVIVES_MARKER = "SURVIVES_FROM_CMPB_334";

  try {
    const store = new NoteStore({ dbPath, nowMs: () => T0 });
    try {
      // 1. Space A exclusive note
      store.createNote({
        id: "note_excl_a",
        spaceId: "spc_a",
        compartmentId: "cmp_a",
        ownershipMode: "space_exclusive",
        title: `Space A Dossier ${EXCLUSIVE_SECRET}`,
        author: "user",
        actorId: "human:lev",
        blocks: [
          { id: "blk_ea_1", kind: "paragraph", content: `Confidential: ${EXCLUSIVE_SECRET} / ${EXCLUSIVE_CJK}` },
        ],
      });

      // 2. Personal mountable note mounted to Space A and Space B
      const personal = store.createNote({
        id: "note_personal_shared_wiki",
        spaceId: PERSONAL_KNOWLEDGE_SPACE_ID,
        compartmentId: PERSONAL_KNOWLEDGE_COMPARTMENT_ID,
        ownershipMode: "personal_mountable",
        pageKind: "wiki",
        canonicalSlug: "operating-playbook",
        title: "Operating Playbook",
        author: "user",
        actorId: "human:lev",
        blocks: [
          { id: "blk_human", kind: "paragraph", content: `Human original note ${HUMAN_SURVIVES_MARKER}` },
          {
            id: "blk_ai_a",
            kind: "paragraph",
            content: `Compiled from Space A: ${TAINTED_CMPA_MARKER} linking [[Space A Dossier ${EXCLUSIVE_SECRET}]]`,
            author: "silan",
            actorId: "agent:silan",
            sourceRef: "wiki:compiled:batch_1",
          },
          {
            id: "blk_ai_b",
            kind: "paragraph",
            content: `Compiled from Space B: ${CMPB_SURVIVES_MARKER}`,
            author: "silan",
            actorId: "agent:silan",
            sourceRef: "wiki:compiled:batch_2",
          },
        ],
      });

      store.mountNote(
        personal.id,
        [
          { spaceId: "spc_a", spaceCompartmentId: "cmp_a" },
          { spaceId: "spc_b", spaceCompartmentId: "cmp_b" },
        ],
        "human:lev",
      );

      // Record compartment provenance for AI-compiled blocks (plus attempt on human block to verify author != 'user' guard!)
      store.recordBlockSourceCompartments(personal.id, "blk_ai_a", ["cmp_a"]);
      store.recordBlockSourceCompartments(personal.id, "blk_ai_b", ["cmp_b"]);
      store.recordBlockSourceCompartments(personal.id, "blk_human", ["cmp_a"]);

      // B2 REGRESSION: Human edits blk_human BEFORE forgetting cmp_a -> MUST NOT wipe note_block_source_compartments!
      store.applyEdits(personal.id, {
        baseRevision: 1,
        author: "user",
        actorId: "human:lev",
        operations: [
          { op: "update", blockId: "blk_human", content: `Human refined note ${HUMAN_SURVIVES_MARKER} (rev 2)` },
        ],
      });

      const taintBeforePurge = listBlockSourceCompartments(store.getDatabase(), personal.id);
      assert.ok(taintBeforePurge.some((t) => t.blockId === "blk_ai_a" && t.sourceCompartmentId === "cmp_a"));
      assert.ok(taintBeforePurge.some((t) => t.blockId === "blk_ai_b" && t.sourceCompartmentId === "cmp_b"));

      // 3. Selective compartment forget of cmp_a
      const purge = store.purgeCompartmentNotes("cmp_a");
      assert.equal(purge.compartmentId, "cmp_a");
      assert.equal(purge.deletedNotes, 1);
      assert.equal(purge.unboundMounts, 1);
      assert.equal(purge.strippedCompiledBlocks, 1);
      assert.deepStrictEqual(purge.strippedNoteIds, [personal.id]);

      // Exclusive note is completely gone
      assert.equal(store.getNote("note_excl_a"), null);

      // Personal note survives with Space B mount intact, Space A mount unbound
      const surviving = store.getNote(personal.id)!;
      assert.ok(surviving);
      assert.deepStrictEqual(surviving.mountedSpaceIds, ["spc_b"]);
      assert.throws(() => store.getNote(personal.id, { spaceId: "spc_a" }), NoteBoundaryError);
      assert.ok(store.getNote(personal.id, { spaceId: "spc_b" }));

      // blk_human (even though tainted row existed!) and blk_ai_b survive; blk_ai_a is stripped!
      assert.deepStrictEqual(
        surviving.blocks.map((b) => b.id),
        ["blk_human", "blk_ai_b"],
      );
      assert.ok(surviving.blocks[0].content.includes(HUMAN_SURVIVES_MARKER));
      assert.ok(surviving.blocks[0].content.includes("(rev 2)"));
      assert.ok(surviving.blocks[1].content.includes(CMPB_SURVIVES_MARKER));

      // Search reflects stripped content and zero residual wiki links referencing cmp_a
      assert.equal(store.searchNotes({ query: TAINTED_CMPA_MARKER }).length, 0);
      assert.equal(store.searchNotes({ query: EXCLUSIVE_SECRET }).length, 0);
      assert.equal(store.searchNotes({ query: CMPB_SURVIVES_MARKER, spaceId: "spc_b" }).length, 1);
      const remainingLinks = store.listBacklinks(personal.id);
      assert.equal(remainingLinks.outgoing.length, 0);
    } finally {
      store.close();
    }

    // Physical 0-byte verification across .sqlite, .sqlite-wal, .sqlite-shm!
    assert.equal(scanDbFilesForMarker(dir, "notes.sqlite", EXCLUSIVE_SECRET), 0);
    assert.equal(scanDbFilesForMarker(dir, "notes.sqlite", EXCLUSIVE_CJK), 0);
    assert.equal(scanDbFilesForMarker(dir, "notes.sqlite", TAINTED_CMPA_MARKER), 0);
    assert.ok(scanDbFilesForMarker(dir, "notes.sqlite", HUMAN_SURVIVES_MARKER) > 0);
    assert.ok(scanDbFilesForMarker(dir, "notes.sqlite", CMPB_SURVIVES_MARKER) > 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
