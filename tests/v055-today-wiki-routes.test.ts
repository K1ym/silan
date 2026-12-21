import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { Hono } from "hono";
import { createDaemon } from "../apps/daemon/src/index.ts";
import { registerModelCatalogRoutes } from "../apps/daemon/src/routes-model-catalog.ts";
import { registerTodayAndMountRoutes } from "../apps/daemon/src/routes-today.ts";
import { registerMemoryV2Routes, registerWikiRoutes } from "../apps/daemon/src/routes-wiki.ts";
import { DaemonStore } from "../apps/daemon/src/store.ts";
import type { DaemonAuthContext, DaemonRouterDeps, DaemonVariables } from "../apps/daemon/src/types.ts";
import { CommitmentStore, MarginNoteStore } from "../packages/cognition/src/index.ts";
import {
  distillMemCells,
  initMemoryDistillerSchema,
  isLowEntropyChitchat,
  purgeCompartmentIngestWatermarksInTx,
} from "../packages/cognition/src/memory-distiller.ts";
import {
  compilePersonalWiki,
  getDailyWikiCompileSpendUsd,
  initPersonalWikiCompilerSchema,
  lintPersonalWiki,
  listWikiCompileBatches,
  MAX_WIKI_COMPILE_DAILY_RATIO,
  purgeCompartmentWikiBatchesInTx,
  undoWikiCompileBatch,
} from "../packages/cognition/src/personal-wiki-compiler.ts";
import {
  DAILY_COMPARTMENT_ID,
  PERSONAL_KNOWLEDGE_COMPARTMENT_ID,
  PERSONAL_KNOWLEDGE_SPACE_ID,
  type HybridMemoryRoutePort,
  type ModelCatalogRoutePort,
  type NoteBacklinkSummary,
  type NoteDocument,
  type NoteMountRoutePort,
  type NoteOwnershipMode,
  type NoteSpaceMount,
  type NoteWikiLink,
  type TodayNoteRoutePort,
  type WikiNoteStoragePort,
  type WikiPageStatus,
} from "../packages/contracts/src/index.ts";
import { MemoryProjectionStore } from "../packages/memory/src/index.ts";
import {
  HumanBlockProtectedError,
  NoteStore,
  RevisionConflictError,
} from "../packages/notes/src/index.ts";
import {
  OutboundLeakFirewall,
  OutputRedactor,
  PreSendSecretScanner,
} from "../packages/secrets/src/index.ts";

// ---------------------------------------------------------------------------
// Minimal in-test pure port adapters backed by real NoteStore & MemoryStore
// ---------------------------------------------------------------------------

interface InTestWikiMeta {
  canonicalSlug: string;
  ownershipMode: NoteOwnershipMode;
  wikiStatus: WikiPageStatus;
  aliases: string[];
}

function createInTestWikiStorage(noteStore: NoteStore): WikiNoteStoragePort & {
  blockSources: Map<string, string[]>;
  wikiLinks: NoteWikiLink[];
  setWikiMeta: (noteId: string, meta: InTestWikiMeta) => void;
} {
  const wikiMeta = new Map<string, InTestWikiMeta>();
  const blockSources = new Map<string, string[]>();
  const wikiLinks: NoteWikiLink[] = [];

  const decorate = (doc: NoteDocument): NoteDocument => {
    const m = wikiMeta.get(doc.id);
    return m
      ? {
          ...doc,
          pageKind: "wiki",
          canonicalSlug: m.canonicalSlug,
          ownershipMode: m.ownershipMode,
          wikiStatus: m.wikiStatus,
          aliases: m.aliases,
        }
      : doc;
  };

  return {
    blockSources,
    wikiLinks,
    setWikiMeta(noteId: string, meta: InTestWikiMeta) {
      wikiMeta.set(noteId, meta);
    },
    findWikiPageBySlug(slug, opts) {
      for (const [id, m] of wikiMeta.entries()) {
        if (m.canonicalSlug !== slug) continue;
        const doc = noteStore.getNote(id);
        if (!doc) continue;
        if (opts?.compartmentId && doc.compartmentId !== opts.compartmentId) continue;
        return decorate(doc);
      }
      return null;
    },
    listWikiPages(opts) {
      const excluded = new Set(opts?.excludedCompartmentIds ?? []);
      const out: NoteDocument[] = [];
      for (const [id, m] of wikiMeta.entries()) {
        const doc = noteStore.getNote(id);
        if (!doc) continue;
        if (excluded.has(doc.compartmentId)) continue;
        if (opts?.compartmentId && doc.compartmentId !== opts.compartmentId) continue;
        if (opts?.spaceId && doc.spaceId !== opts.spaceId) continue;
        if (opts?.status && m.wikiStatus !== opts.status) continue;
        if (opts?.query) {
          const q = opts.query.toLowerCase();
          const hay = `${doc.title} ${m.canonicalSlug} ${m.aliases.join(" ")}`.toLowerCase();
          if (!hay.includes(q)) continue;
        }
        out.push(decorate(doc));
      }
      return out;
    },
    createWikiPage(input) {
      const doc = noteStore.createNote({
        spaceId: input.spaceId,
        compartmentId: input.compartmentId,
        title: input.title,
        author: "silan",
        actorId: input.actorId,
        tags: [...(input.tags ?? [])],
        nowMs: input.nowMs,
        blocks: input.blocks.map((b) => ({
          id: b.id,
          kind: b.kind,
          headingLevel: b.headingLevel,
          content: b.content,
          sourceRef: b.sourceRef,
          author: "silan",
          actorId: input.actorId,
        })),
      });
      wikiMeta.set(doc.id, {
        canonicalSlug: input.canonicalSlug,
        ownershipMode: input.ownershipMode,
        wikiStatus: input.wikiStatus,
        aliases: [...(input.aliases ?? [])],
      });
      return decorate(doc);
    },
    registerBlockSourceCompartments(noteId, blockId, sourceCompartmentIds) {
      blockSources.set(`${noteId}:${blockId}`, [...new Set(sourceCompartmentIds)]);
    },
    listBacklinks(noteId, opts): NoteBacklinkSummary {
      const excluded = new Set(opts?.excludedCompartmentIds ?? []);
      const visible = wikiLinks.filter(
        (l) => !excluded.has(l.srcCompartmentId) && (l.dstCompartmentId === null || !excluded.has(l.dstCompartmentId)),
      );
      const incoming = visible.filter((l) => l.dstNoteId === noteId);
      const outgoing = visible.filter((l) => l.srcNoteId === noteId);
      const unresolvedTargets = [...new Set(outgoing.filter((l) => !l.resolved).map((l) => l.rawTarget))];
      return { noteId, incoming, outgoing, unresolvedTargets };
    },
    listAllWikiLinks(opts) {
      const excluded = new Set(opts?.excludedCompartmentIds ?? []);
      return wikiLinks.filter((l) => {
        if (excluded.has(l.srcCompartmentId)) return false;
        if (l.dstCompartmentId !== null && excluded.has(l.dstCompartmentId)) return false;
        if (opts?.compartmentId && l.srcCompartmentId !== opts.compartmentId) return false;
        return true;
      });
    },
    deleteNoteIfUntouched(noteId, expectedRevision) {
      const doc = noteStore.getNote(noteId);
      if (!doc || doc.revision !== expectedRevision) return false;
      noteStore.deleteNote(noteId, doc.spaceId);
      wikiMeta.delete(noteId);
      return true;
    },
  };
}

// ---------------------------------------------------------------------------
// 1. MemCell Distiller Unit Tests
// ---------------------------------------------------------------------------

test("M2-D1: distillMemCells filters low-entropy chitchat, deduplicates watermarks, blocks secrets & suppressions, detects conflicts, and proposes commitments", async () => {
  const db = new DatabaseSync(":memory:");
  const memoryStore = new MemoryProjectionStore({ db, nowMs: () => 1_766_300_000_000 });
  const commitmentStore = new CommitmentStore({ db, nowMs: () => 1_766_300_000_000 });
  const scanner = new PreSendSecretScanner();
  initMemoryDistillerSchema(db);

  // Verify low-entropy chitchat filter directly
  assert.equal(isLowEntropyChitchat("好的"), true);
  assert.equal(isLowEntropyChitchat("收到"), true);
  assert.equal(isLowEntropyChitchat("ok"), true);
  assert.equal(isLowEntropyChitchat("👍"), true);
  assert.equal(isLowEntropyChitchat("hello"), true);
  assert.equal(isLowEntropyChitchat("黄油报价涨至 68 元/公斤"), false);

  // Seed existing active head entry to verify conflict detection WITHOUT overwriting head
  const originalHead = memoryStore.upsertEntry({
    compartmentId: "cmp_bakery",
    scope: "space",
    spaceId: "sp_bakery",
    layer: "L2",
    title: "黄油原料采购报价",
    content: "法国黄油当前供应商报价为 52 元/公斤，常规采购量 20 公斤。",
    provenance: "stated",
    evidenceQuote: "法国黄油当前供应商报价为 52 元/公斤",
    confidence: 0.95,
  });

  // Add suppression for a topic we want skipped
  memoryStore.addSuppression({
    compartmentId: "cmp_bakery",
    scope: "space",
    spaceId: "sp_bakery",
    topicPattern: "私密财务密码",
    reason: "User suppressed sensitive topic",
    createdBy: "human:owner",
  });

  const input = {
    spaceId: "sp_bakery",
    items: [
      {
        sourceKind: "chat_turn" as const,
        sourceId: "turn_filler",
        compartmentId: "cmp_bakery",
        spaceId: "sp_bakery",
        text: "收到，好的 👍",
      },
      {
        sourceKind: "chat_turn" as const,
        sourceId: "turn_secret",
        compartmentId: "cmp_bakery",
        spaceId: "sp_bakery",
        text: `请记录供应商 API Key ${["sk", "proj", "ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890abcd"].join("-")}`,
      },
      {
        sourceKind: "chat_turn" as const,
        sourceId: "turn_suppressed",
        compartmentId: "cmp_bakery",
        spaceId: "sp_bakery",
        text: "这里提到私密财务密码相关的内部记账备注",
      },
      {
        sourceKind: "daily_note" as const,
        sourceId: "day_2026_12_21",
        compartmentId: "cmp_bakery",
        spaceId: "sp_bakery",
        title: "黄油原料采购报价",
        text: "法国黄油报价涨至 68 元/公斤。我来跟进：周五前找包装厂确认春季礼盒新盒样。对方跟进：等供应商回复新的冷链配送运费表。",
      },
    ],
  };

  const firstRun = await distillMemCells(
    {
      db,
      memoryStore,
      commitmentStore,
      scanSecret: (t) => scanner.scan(t),
      nowMs: () => 1_766_300_100_000,
    },
    input,
  );

  assert.equal(firstRun.processedItems, 4);
  assert.equal(firstRun.skippedLowEntropyCount, 1);
  assert.equal(firstRun.skippedSecretCount, 1);
  assert.equal(firstRun.skippedSuppressedCount, 1);
  assert.equal(firstRun.deduplicatedCount, 0);
  assert.ok(firstRun.createdMemoryIds.length >= 1, "should create inferred atomic facts");

  // Every created memory must be provenance='inferred', never L0, non-empty evidenceQuote & sourceRef
  for (const memId of firstRun.createdMemoryIds) {
    const entry = memoryStore.openMemory(memId, { actorId: "human:owner", spaceId: "sp_bakery", asOfMs: 1_766_300_100_000 });
    assert.ok(entry);
    assert.equal(entry.provenance, "inferred");
    assert.notEqual(entry.layer, "L0");
    assert.ok(entry.evidenceQuote.length > 0);
    assert.equal(entry.sourceRef, "daily_note:day_2026_12_21");
  }

  // Existing head MUST NOT be overwritten; numeric conflict must be in memory_conflict_candidates
  const headHistory = memoryStore.getLineageHistory(originalHead.lineageId);
  assert.equal(headHistory.length, 1);
  assert.equal(headHistory[0].isHead, true);
  assert.equal(headHistory[0].supersededAtMs, null);
  assert.ok(firstRun.conflictCandidateIds.length >= 1, "numeric discrepancy should record conflict candidate");
  const pendingConflicts = memoryStore.listConflictCandidates({ spaceId: "sp_bakery", status: "pending" });
  assert.ok(pendingConflicts.some((c) => c.entryAId === originalHead.id));

  // Verify proposed commitments for BOTH 我来跟进 and 对方跟进 with status='proposed'
  assert.ok(
    firstRun.proposedCommitments.some(
      (c) => c.direction === "owed_by_me" && c.directionLabel === "我来跟进" && c.status === "proposed",
    ),
    "should propose owed_by_me commitment",
  );
  assert.ok(
    firstRun.proposedCommitments.some(
      (c) => c.direction === "owed_to_me" && c.directionLabel === "对方跟进" && c.status === "proposed",
    ),
    "should propose owed_to_me commitment",
  );
  const storedCommitments = commitmentStore.listCommitments({ spaceId: "sp_bakery" });
  assert.ok(storedCommitments.every((c) => c.status === "proposed"));

  // Re-running the exact same daily_note must be deduplicated via ingest_watermarks
  const secondRun = await distillMemCells(
    { db, memoryStore, commitmentStore, scanSecret: (t) => scanner.scan(t), nowMs: () => 1_766_300_200_000 },
    { spaceId: "sp_bakery", items: [input.items[3]] },
  );
  assert.equal(secondRun.deduplicatedCount, 1);
  assert.equal(secondRun.createdMemoryIds.length, 0);

  // Purging compartment watermarks removes rows for that compartment
  const purgedWm = purgeCompartmentIngestWatermarksInTx(db, "cmp_bakery");
  assert.equal(purgedWm, 1);
});

// ---------------------------------------------------------------------------
// 2. Personal Wiki Compiler Unit Tests
// ---------------------------------------------------------------------------

test("M2-D2: compilePersonalWiki protects human blocks, routes conflicts to quiet 边注, caps <=5% daily budget, supports 1-click undo & conflict preservation, and purges multi-compartment batches without resetting spend", async () => {
  const db = new DatabaseSync(":memory:");
  const now = 1_766_304_000_000;
  const memoryStore = new MemoryProjectionStore({ db, nowMs: () => now });
  const noteStore = new NoteStore({ db, nowMs: () => now });
  const marginNoteStore = new MarginNoteStore({ db, dailyBudgetUsd: 1.0, nowMs: () => now });
  const wikiStorage = createInTestWikiStorage(noteStore);
  initPersonalWikiCompilerSchema(db);

  // Create an existing Wiki page authored by a human (author: "user")
  const existingPage = noteStore.createNote({
    spaceId: PERSONAL_KNOWLEDGE_SPACE_ID,
    compartmentId: PERSONAL_KNOWLEDGE_COMPARTMENT_ID,
    title: "黄油原料采购手册",
    author: "user",
    actorId: "human:owner",
    tags: ["wiki", "原料采购"],
    blocks: [
      { id: "blk_h1", kind: "heading", headingLevel: 1, content: "黄油原料采购手册", author: "user", actorId: "human:owner" },
      {
        id: "blk_human_price",
        kind: "paragraph",
        content: "法国黄油当前供应商基准报价为 52 元/公斤，每批订货 20 公斤。",
        author: "user",
        actorId: "human:owner",
      },
    ],
  });
  wikiStorage.setWikiMeta(existingPage.id, {
    canonicalSlug: "butter-sourcing",
    ownershipMode: "personal_mountable",
    wikiStatus: "growing",
    aliases: ["黄油采购", "法国黄油"],
  });
  const humanBlockSnapshotBefore = JSON.stringify(existingPage.blocks);

  // Memory 1: Conflicting numeric figure from cmp_bakery -> MUST trigger quiet 边注, NEVER touch human block
  memoryStore.upsertEntry({
    compartmentId: "cmp_bakery",
    scope: "space",
    spaceId: "sp_bakery",
    layer: "L2",
    title: "黄油原料采购报价变动",
    content: "法国黄油供应商最新报价涨至 68 元/公斤，下月起执行。",
    provenance: "inferred",
    evidenceQuote: "法国黄油供应商最新报价涨至 68 元/公斤",
    confidence: 0.75,
    tags: ["黄油采购"],
  });

  // Memory 2: Non-conflicting complementary detail from cmp_ops -> appended ONLY in author:'silan' managed block
  memoryStore.upsertEntry({
    compartmentId: "cmp_ops",
    scope: "space",
    spaceId: "sp_ops",
    layer: "L2",
    title: "黄油原料采购冷链验收",
    content: "法国黄油冷链入库需检查外箱封条完整并留存批次标签。",
    provenance: "inferred",
    evidenceQuote: "法国黄油冷链入库需检查外箱封条完整",
    confidence: 0.75,
    tags: ["黄油采购"],
  });

  // Memories 3 & 4: New topic cluster (>=2 items) -> creates a new Seed Wiki page
  memoryStore.upsertEntry({
    compartmentId: "cmp_bakery",
    scope: "space",
    spaceId: "sp_bakery",
    layer: "L2",
    title: "春季礼盒包装盒样",
    content: "春季礼盒优先选用可回收牛皮纸外盒，附手写感谢卡。",
    provenance: "inferred",
    evidenceQuote: "春季礼盒优先选用可回收牛皮纸外盒",
    confidence: 0.75,
    tags: ["春季礼盒"],
  });
  memoryStore.upsertEntry({
    compartmentId: "cmp_bakery",
    scope: "space",
    spaceId: "sp_bakery",
    layer: "L2",
    title: "春季礼盒内衬防震方案",
    content: "春季礼盒内衬采用蜂窝纸隔断，减少点心运输破损。",
    provenance: "inferred",
    evidenceQuote: "春季礼盒内衬采用蜂窝纸隔断",
    confidence: 0.75,
    tags: ["春季礼盒"],
  });

  // Compile with dailyBudgetUsd = 1.0 -> 5% cap = $0.05, costPerPageUsd = $0.02 -> can compile 2 pages ($0.04 <= $0.05)
  const compiled = await compilePersonalWiki(
    {
      db,
      noteStore,
      memoryStore,
      marginNoteStore,
      wikiStorage,
      defaultDailyBudgetUsd: 1.0,
      costPerPageUsd: 0.02,
      minClusterEvidence: 2,
      nowMs: () => now,
    },
    {},
  );

  assert.equal(compiled.batch.touchedHumanBlocks, 0);
  assert.equal(compiled.batch.dailyBudgetCapUsd, Number((1.0 * MAX_WIKI_COMPILE_DAILY_RATIO).toFixed(6)));
  assert.equal(compiled.batch.updatedNoteIds.length, 1);
  assert.equal(compiled.batch.createdNoteIds.length, 1);
  assert.equal(compiled.batch.createdMarginNoteIds.length, 1);

  // HARD INVARIANT: human blocks remain 100% byte-identical
  const afterPage = noteStore.getNote(existingPage.id)!;
  const userBlocksAfter = afterPage.blocks.filter((b) => b.author === "user");
  assert.equal(JSON.stringify(userBlocksAfter), humanBlockSnapshotBefore);
  const silanBlocks = afterPage.blocks.filter((b) => b.author === "silan");
  assert.equal(silanBlocks.length, 1);
  assert.equal(silanBlocks[0].attribution.sourceRef, "wiki:compiled:butter-sourcing");

  // Quiet 边注 created with estimatedCostUsd: 0 and anchored to human block
  const marginNotes = marginNoteStore.listMarginNotes({ noteId: existingPage.id });
  assert.equal(marginNotes.length, 1);
  assert.equal(marginNotes[0].blockId, "blk_human_price");
  assert.equal(marginNotes[0].estimatedCostUsd, 0);

  // Source compartment tracking registered on managed block
  assert.deepStrictEqual(
    wikiStorage.blockSources.get(`${existingPage.id}:${silanBlocks[0].id}`),
    ["cmp_ops"],
  );

  // Budget cap test: spent is $0.04, cap is $0.05, next $0.02 page must stop immediately with stoppedReason='budget_cap'
  const capped = await compilePersonalWiki(
    { db, noteStore, memoryStore, marginNoteStore, wikiStorage, defaultDailyBudgetUsd: 1.0, costPerPageUsd: 0.02, nowMs: () => now },
    {},
  );
  assert.equal(capped.batch.stoppedReason, "budget_cap");
  assert.equal(capped.batch.estimatedCostUsd, 0);

  // 0-LLM Lint detects orphan pages and unresolved wikilinks
  wikiStorage.wikiLinks.push({
    id: "lnk_1",
    srcNoteId: existingPage.id,
    srcBlockId: "blk_human_price",
    srcCompartmentId: existingPage.compartmentId,
    rawTarget: "不存在的供应商页",
    normalizedTarget: "不存在的供应商页",
    targetHeading: null,
    displayAlias: null,
    relationKind: "references",
    dstNoteId: null,
    dstCompartmentId: null,
    resolved: false,
    updatedAtMs: now,
  });
  const lint = lintPersonalWiki(wikiStorage, { memoryStore });
  assert.equal(lint.unresolvedCount, 1);
  assert.equal(lint.orphanCount, 1, "seed page without incoming/outgoing links should be flagged as orphan");

  // 1-Click Undo: ConflictPreservedUserEdit when human edits page after compile
  noteStore.applyEdits(existingPage.id, {
    baseRevision: afterPage.revision,
    author: "user",
    actorId: "human:owner",
    spaceId: existingPage.spaceId,
    operations: [{ op: "update", blockId: "blk_human_price", content: "法国黄油基准报价已人工核实为 65 元/公斤。" }],
  });
  const undoConflict = undoWikiCompileBatch(
    { db, noteStore, marginNoteStore, wikiStorage, nowMs: () => now + 1000 },
    compiled.batch.batchId,
  );
  assert.ok(undoConflict);
  assert.equal(undoConflict.status, "ConflictPreservedUserEdit");
  assert.equal(undoConflict.conflicts.length, 1);
  // Seed page & human edit remain intact
  assert.ok(noteStore.getNote(compiled.batch.createdNoteIds[0]));
  assert.ok(noteStore.getNote(existingPage.id)!.blocks.some((b) => b.content.includes("65 元/公斤")));

  // Multi-compartment purge wipes batch snapshots via wiki_compile_batch_compartments WITHOUT resetting daily spend ledger
  const spendBeforePurge = getDailyWikiCompileSpendUsd(db, now);
  assert.equal(spendBeforePurge, 0.04);
  const purgedBatches = purgeCompartmentWikiBatchesInTx(db, "cmp_ops");
  assert.equal(purgedBatches, 1, "shredding contributing source cmp_ops must purge batch containing its snapshot");
  assert.equal(getDailyWikiCompileSpendUsd(db, now), 0.04, "shredding must NEVER reset daily spend ledger");

  // Clean 1-click undo happy path on a fresh day
  const nextDay = now + 86_400_000;
  const freshCompile = await compilePersonalWiki(
    { db, noteStore, memoryStore, marginNoteStore, wikiStorage, defaultDailyBudgetUsd: 1.0, costPerPageUsd: 0.01, nowMs: () => nextDay },
    {},
  );
  assert.equal(freshCompile.batch.status, "applied");
  const undone = undoWikiCompileBatch(
    { db, noteStore, marginNoteStore, wikiStorage, nowMs: () => nextDay + 500 },
    freshCompile.batch.batchId,
  );
  assert.ok(undone);
  assert.equal(undone.status, "Restored");
  assert.equal(listWikiCompileBatches(db, { dayKey: new Date(nextDay).toISOString().slice(0, 10) })[0]?.status, "undone");
});

// ---------------------------------------------------------------------------
// 3. Full Hono HTTP Route Tests (Today, Mounts, Wiki, Memory V2, Model Catalog)
// ---------------------------------------------------------------------------

test("M2-D3: Hono HTTP routes enforce human auth, secret blocking, Mode A shared-space isolation, leak firewall, SSRF, and 0 API-key echo", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-v055-m2d-routes-"));
  const now = 1_766_304_000_000;
  const db = new DatabaseSync(":memory:");
  const store = new DaemonStore({ dataDir: tmpDir, nowMs: () => now });
  const memoryStore = new MemoryProjectionStore({ db, nowMs: () => now });
  const noteStore = new NoteStore({ db, nowMs: () => now });
  const commitmentStore = new CommitmentStore({ db, nowMs: () => now });
  const marginNoteStore = new MarginNoteStore({ db, dailyBudgetUsd: 2.0, nowMs: () => now });
  const scanner = new PreSendSecretScanner();
  const leakFirewall = new OutboundLeakFirewall();
  const redactor = new OutputRedactor();

  const personalSpace = store.createSpace({ name: "原料采购", description: "黄油与包装供应链", status: "active", mountedFolders: [], tags: ["黄油", "采购"] }, 1);
  const archivedSpace = store.createSpace({ name: "去年旧活动", status: "active", mountedFolders: [], tags: [] }, 1);
  store.getDatabase().prepare(`UPDATE spaces SET lifecycle_state = 'archived' WHERE id = ?`).run(archivedSpace.id);
  const sharedSpace = store.createSpace({ name: "门店合伙人共享", status: "active", mountedFolders: [], tags: [] }, 1, { spaceKind: "shared" });
  const shreddedSpace = store.createSpace({ name: "待遗忘项目", status: "active", mountedFolders: [], tags: [] }, 1);
  store.purgeCompartmentData(shreddedSpace.compartmentId, shreddedSpace.id);

  const personalNote = noteStore.createNote({
    spaceId: PERSONAL_KNOWLEDGE_SPACE_ID,
    compartmentId: PERSONAL_KNOWLEDGE_COMPARTMENT_ID,
    title: "春季原料采购清单",
    author: "user",
    actorId: "human:owner",
    blocks: [{ kind: "paragraph", content: "法国黄油采购计划与供应商对比。", author: "user", actorId: "human:owner" }],
  });
  const secretPersonalNote = noteStore.createNote({
    spaceId: PERSONAL_KNOWLEDGE_SPACE_ID,
    compartmentId: PERSONAL_KNOWLEDGE_COMPARTMENT_ID,
    title: "含密钥草稿",
    author: "user",
    actorId: "human:owner",
    blocks: [
      {
        kind: "paragraph",
        content: `不要发出去：${["sk", "proj", "ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890abcd"].join("-")}`,
        author: "user",
        actorId: "human:owner",
      },
    ],
  });

  const wikiStorage = createInTestWikiStorage(noteStore);
  const wikiPage = wikiStorage.createWikiPage({
    title: "供应链复盘",
    canonicalSlug: "supply-review",
    compartmentId: PERSONAL_KNOWLEDGE_COMPARTMENT_ID,
    spaceId: PERSONAL_KNOWLEDGE_SPACE_ID,
    ownershipMode: "personal_mountable",
    wikiStatus: "growing",
    actorId: "silan:wiki_compiler",
    blocks: [{ kind: "paragraph", content: "供应链复盘内容", sourceRef: "wiki:compiled:supply-review" }],
  });

  const mountsByNote = new Map<string, NoteSpaceMount[]>();
  const dailyNotes = new Map<string, NoteDocument>();
  let lastExcludedCalendarCmps: readonly string[] = [];
  let lastRecommendCandidates: readonly string[] = [];
  let lastHybridSharedSpaceFlag: string | undefined;

  const todayPort: TodayNoteRoutePort = {
    getDailyCalendarMonth({ month, excludedCompartmentIds }) {
      lastExcludedCalendarCmps = excludedCompartmentIds ?? [];
      return {
        month,
        days: [{ date: `${month}-21`, noteId: dailyNotes.get(`${month}-21`)?.id ?? null, hasNote: dailyNotes.has(`${month}-21`), blockCount: 1, memoryCount: 0, wikiUpdateCount: 0, followupCount: 0 }],
      };
    },
    getDailySnapshot({ date, ensureNote, actorId }) {
      let doc = dailyNotes.get(date) ?? null;
      if (!doc && ensureNote) {
        doc = noteStore.createNote({
          spaceId: PERSONAL_KNOWLEDGE_SPACE_ID,
          compartmentId: DAILY_COMPARTMENT_ID,
          title: `Today ${date}`,
          author: "user",
          actorId,
          tags: ["today-daily", `daily:${date}`],
          blocks: [],
        });
        dailyNotes.set(date, doc);
      }
      return { date, note: doc, distilledMemories: [], wikiUpdates: [], followups: { owedByMe: [], owedToMe: [] }, lastCompileReceipt: null };
    },
    upsertDailyNote(params) {
      if (params.title === "__TRIGGER_HUMAN_BLOCK__") {
        throw new HumanBlockProtectedError({
          noteId: "nt_daily",
          blockId: "blk_1",
          attemptedBy: "silan",
          actualRevision: 2,
          conflicts: [{ blockId: "blk_1", kind: "human_protected", currentAuthor: "user", reason: "Human block locked" }],
        });
      }
      const existing = dailyNotes.get(params.date);
      if (existing && params.baseRevision !== undefined && params.baseRevision !== existing.revision) {
        throw new RevisionConflictError({ noteId: existing.id, expectedRevision: params.baseRevision, actualRevision: existing.revision, conflicts: [] });
      }
      if (!existing) {
        const created = noteStore.createNote({
          spaceId: PERSONAL_KNOWLEDGE_SPACE_ID,
          compartmentId: DAILY_COMPARTMENT_ID,
          title: params.title ?? `Today ${params.date}`,
          author: params.author,
          actorId: params.actorId,
          markdown: params.markdown,
          blocks: params.blocks?.map((b) => ({ ...b, author: params.author, actorId: params.actorId })),
          tags: [...(params.tags ?? []), "today-daily", `daily:${params.date}`],
          nowMs: params.nowMs,
        });
        dailyNotes.set(params.date, created);
        return created;
      }
      const updated = noteStore.applyEdits(existing.id, {
        baseRevision: params.baseRevision ?? existing.revision,
        author: params.author,
        actorId: params.actorId,
        spaceId: existing.spaceId,
        title: params.title,
        tags: params.tags,
        operations: [{ op: "insert", afterBlockId: existing.blocks.at(-1)?.id ?? null, kind: "paragraph", content: params.markdown ?? params.blocks?.[0]?.content ?? "updated" }],
        nowMs: params.nowMs,
      });
      dailyNotes.set(params.date, updated);
      return updated;
    },
  };

  const mountPort: NoteMountRoutePort = {
    listMounts(noteId) {
      const n = noteStore.getNote(noteId);
      if (!n) return null;
      return { ownershipMode: "personal_mountable", mounts: mountsByNote.get(noteId) ?? [] };
    },
    replaceMounts({ noteId, mounts, mountedBy, nowMs }) {
      const next: NoteSpaceMount[] = mounts.map((m) => ({
        noteId,
        spaceId: m.spaceId,
        spaceCompartmentId: m.spaceCompartmentId,
        mountScope: m.mountScope,
        blockId: m.blockId ?? "",
        mountedBy,
        mountedAtMs: nowMs ?? now,
      }));
      mountsByNote.set(noteId, next);
      return next;
    },
    recommendMounts({ candidateSpaces, limit }) {
      lastRecommendCandidates = candidateSpaces.map((s) => s.id);
      return candidateSpaces.slice(0, limit ?? 5).map((s) => ({
        spaceId: s.id,
        spaceName: s.name,
        score: 0.85,
        reason: "Matched tags",
        matchedTerms: [...s.tags].slice(0, 3),
        alreadyMounted: false,
      }));
    },
    createSharedSpaceSnapshot({ sourceNoteId, targetSpaceId, targetCompartmentId, actorId, nowMs }) {
      const src = noteStore.getNote(sourceNoteId)!;
      const snap = noteStore.createNote({
        spaceId: targetSpaceId,
        compartmentId: targetCompartmentId,
        title: `${src.title} (快照)`,
        author: "user",
        actorId,
        blocks: src.blocks.map((b) => ({ kind: b.kind, headingLevel: b.headingLevel, content: b.content, author: "user", actorId })),
        nowMs,
      });
      return { ...snap, ownershipMode: "shared_snapshot" };
    },
  };

  const hybridPort: HybridMemoryRoutePort = {
    searchHybrid(params) {
      lastHybridSharedSpaceFlag = params.strictCompartmentId ?? undefined;
      return { retrievalMode: "lexical_only", rrfK: params.rrfK, modelId: null, latencyMs: 1.2, hits: [] };
    },
  };

  const catalogPort: ModelCatalogRoutePort = {
    getCatalog(modelType) {
      const entries = [
        { id: "text-embedding-3-small", providerFamily: "openai", modelType: "embedding" as const, displayName: "OpenAI Embed 3 Small", aliases: [], matchPatterns: [], contextWindow: 8191, defaultDims: 1536, supportsMrl: true, recommendedDims: 512, pricePerMillionInputUsd: 0.02, zhRetrievalTier: "strong" as const, qualityTier: "balanced" as const, localOnly: false },
        { id: "gpt-4.1-mini", providerFamily: "openai", modelType: "chat" as const, displayName: "GPT-4.1 Mini", aliases: [], matchPatterns: [], contextWindow: 128000, supportsMrl: false, pricePerMillionInputUsd: 0.4, qualityTier: "fast" as const, localOnly: false },
      ];
      return { version: 1, updatedAt: "2026-12-21", entries: modelType ? entries.filter((e) => e.modelType === modelType) : entries };
    },
    async detectEmbeddings({ baseUrl, apiKey }) {
      if (baseUrl.includes("echo-key-error.example")) {
        throw new Error(`Upstream 401 rejected key ${apiKey}`);
      }
      return {
        retrievalMode: "hybrid",
        recommended: {
          gatewayModelId: "openai/text-embedding-3-small",
          matchedCatalogId: "text-embedding-3-small",
          matchedBy: "alias",
          displayName: "OpenAI Embed 3 Small",
          providerFamily: "openai",
          defaultDims: 1536,
          recommendedDims: 512,
          supportsMrl: true,
          pricePerMillionInputUsd: 0.02,
          zhRetrievalTier: "strong",
          recommendedScore: 92,
          recommendedRank: 1,
          reason: "Supports MRL 512d with strong multilingual recall",
        },
        candidates: [],
        totalGatewayModels: 1,
        fetchedAtMs: now,
      };
    },
  };

  const deps = {
    daemonHost: "127.0.0.1",
    getDaemonPort: () => 4731,
    kernel: { getAuthorityEpoch: () => 1 },
    store,
    memoryStore,
    noteStore,
    commitmentStore,
    marginNoteStore,
    scanner,
    redactor,
    leakFirewall,
    getRedactorForAuth: () => redactor,
    getRedactorForSpace: () => redactor,
    getLeakFirewallForAuth: () => leakFirewall,
    getLeakFirewallForSpace: () => leakFirewall,
    getScannerForSpace: () => scanner,
    nowMs: () => now,
  } as unknown as DaemonRouterDeps;

  let currentAuth: DaemonAuthContext = { ok: true, principal: "owner", isHuman: true };
  let lastSharedSpaceContext: string | undefined;

  const app = new Hono<{ Variables: DaemonVariables }>();
  app.use("*", async (c, next) => {
    c.set("auth", currentAuth);
    await next();
    lastSharedSpaceContext = c.get("sharedSpaceId");
  });

  registerTodayAndMountRoutes(app, deps, { todayPort, mountPort });
  registerWikiRoutes(app, deps, { wikiStorage });
  registerMemoryV2Routes(app, deps, { hybridPort });
  registerModelCatalogRoutes(app, deps, { catalogPort });

  try {
    // --- Today Calendar & Daily Note ---
    const calRes = await app.request("/api/today/calendar?month=2026-12");
    assert.equal(calRes.status, 200);
    assert.ok(lastExcludedCalendarCmps.includes(sharedSpace.compartmentId), "calendar excludes Mode A shared space");
    assert.ok(lastExcludedCalendarCmps.includes(shreddedSpace.compartmentId), "calendar excludes shredded space");

    assert.equal((await app.request("/api/today/calendar?month=bad")).status, 400);

    const getDay = await app.request("/api/today/note/2026-12-21?ensure=true");
    assert.equal(getDay.status, 200);
    const daySnap = (await getDay.json()) as { note: NoteDocument };
    assert.ok(daySnap.note.id);

    // Forged author field -> 403
    const forgedRes = await app.request("/api/today/note/2026-12-21", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ markdown: "hi", author: "user" }),
    });
    assert.equal(forgedRes.status, 403);

    // Secret paste blocked -> 400 + secret.scan_blocked event
    const secretDayRes = await app.request("/api/today/note/2026-12-21", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ markdown: `key ${["sk", "proj", "ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890abcd"].join("-")}` }),
    });
    assert.equal(secretDayRes.status, 400);
    assert.equal(((await secretDayRes.json()) as { error: string }).error, "SecretPasteBlocked");

    // Clean save -> 200, stale baseRevision -> 409, human block protected -> 403
    const saveRes = await app.request("/api/today/note/2026-12-21", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ baseRevision: 1, markdown: "今天盘点了春季原料。" }),
    });
    assert.equal(saveRes.status, 200);

    const conflictRes = await app.request("/api/today/note/2026-12-21", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ baseRevision: 1, markdown: "stale edit" }),
    });
    assert.equal(conflictRes.status, 409);

    const humanProtectedRes = await app.request("/api/today/note/2026-12-21", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "__TRIGGER_HUMAN_BLOCK__", markdown: "test" }),
    });
    assert.equal(humanProtectedRes.status, 403);

    // --- Mounts Recommend / List / Put ---
    const recRes = await app.request(`/api/notes/${personalNote.id}/mounts/recommend`, { method: "POST" });
    assert.equal(recRes.status, 200);
    assert.deepStrictEqual(lastRecommendCandidates, [personalSpace.id], "only active non-shared non-shredded spaces recommended");

    // Mode A Shared Space live mount MUST fail closed with 403 SharedSpaceLiveMountBlocked
    const sharedLiveMount = await app.request(`/api/notes/${personalNote.id}/mounts`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mounts: [{ spaceId: sharedSpace.id, mountScope: "page" }] }),
    });
    assert.equal(sharedLiveMount.status, 403);
    assert.match(((await sharedLiveMount.json()) as { error: string }).error, /SharedSpaceLiveMountBlocked/);

    // Personal space mount succeeds -> 200 & GET returns mount
    const okMount = await app.request(`/api/notes/${personalNote.id}/mounts`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mounts: [{ spaceId: personalSpace.id, mountScope: "page" }] }),
    });
    assert.equal(okMount.status, 200);
    const getMounts = await app.request(`/api/notes/${personalNote.id}/mounts`);
    assert.equal(getMounts.status, 200);
    assert.equal(((await getMounts.json()) as { mounts: NoteSpaceMount[] }).mounts.length, 1);

    // Snapshot without confirm -> 400
    const unconfirmedSnap = await app.request(`/api/notes/${personalNote.id}/mounts`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sharedSnapshotTargetSpaceId: sharedSpace.id }),
    });
    assert.equal(unconfirmedSnap.status, 400);
    assert.match(((await unconfirmedSnap.json()) as { error: string }).error, /ConfirmationRequired/);

    // Snapshot with secret content -> 400 OutboundLeakBlocked
    const leakedSnap = await app.request(`/api/notes/${secretPersonalNote.id}/mounts`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sharedSnapshotTargetSpaceId: sharedSpace.id, confirmSharedSnapshot: true }),
    });
    assert.equal(leakedSnap.status, 400);
    assert.equal(((await leakedSnap.json()) as { error: string }).error, "OutboundLeakBlocked");

    // Confirmed clean snapshot -> 201 + sharedSpaceId response marked
    const cleanSnap = await app.request(`/api/notes/${personalNote.id}/mounts`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sharedSnapshotTargetSpaceId: sharedSpace.id, confirmSharedSnapshot: true }),
    });
    assert.equal(cleanSnap.status, 201);
    assert.equal(lastSharedSpaceContext, sharedSpace.id);
    assert.equal(((await cleanSnap.json()) as { snapshotNote: NoteDocument }).snapshotNote.ownershipMode, "shared_snapshot");

    // --- Wiki Routes ---
    const pagesRes = await app.request("/api/wiki/pages");
    assert.equal(pagesRes.status, 200);
    assert.equal(((await pagesRes.json()) as { pages: NoteDocument[] }).pages.length, 1);

    const blRes = await app.request(`/api/wiki/pages/${wikiPage.id}/backlinks`);
    assert.equal(blRes.status, 200);

    const lintRes = await app.request("/api/wiki/lint");
    assert.equal(lintRes.status, 200);

    const compileRes = await app.request("/api/wiki/compile", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(compileRes.status, 200);
    const compiledBody = (await compileRes.json()) as { batch: { batchId: string } };

    const undoRes = await app.request(`/api/wiki/undo-batch/${compiledBody.batch.batchId}`, { method: "POST" });
    assert.equal(undoRes.status, 200);
    assert.equal((await app.request("/api/wiki/undo-batch/wkb_missing", { method: "POST" })).status, 404);

    // --- Memory V2 Routes ---
    const distillRes = await app.request("/api/memory/distill", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        spaceId: personalSpace.id,
        items: [
          {
            sourceKind: "daily_note",
            sourceId: "dn_route_1",
            compartmentId: personalSpace.compartmentId,
            spaceId: personalSpace.id,
            text: "秋季礼盒决定采用环保纸盒。我来跟进：周五前发报价给设计团队。",
          },
        ],
      }),
    });
    assert.equal(distillRes.status, 200);
    const distillBody = (await distillRes.json()) as { result: { createdMemoryIds: string[]; proposedCommitments: unknown[] } };
    assert.ok(distillBody.result.createdMemoryIds.length >= 1);
    assert.equal(distillBody.result.proposedCommitments.length, 1);

    const hybridRes = await app.request("/api/memory/hybrid-search", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query: "环保纸盒", spaceId: sharedSpace.id }),
    });
    assert.equal(hybridRes.status, 200);
    assert.equal(lastHybridSharedSpaceFlag, sharedSpace.compartmentId, "Mode A strictCompartmentId enforced on hybrid search");
    assert.equal(lastSharedSpaceContext, sharedSpace.id);

    // --- Model Catalog & Detect Embeddings Routes ---
    const catRes = await app.request("/api/settings/model/catalog?type=embedding");
    assert.equal(catRes.status, 200);
    assert.equal(((await catRes.json()) as { catalog: { entries: unknown[] } }).catalog.entries.length, 1);

    // SSRF IMDS blocked -> 400
    const ssrfRes = await app.request("/api/settings/model/detect-embeddings", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ baseUrl: "http://169.254.169.254/latest/meta-data" }),
    });
    assert.equal(ssrfRes.status, 400);

    // Zero API key echo in errors
    const transientSecret = "sk-transient-secret-value-998877665544332211";
    const errRes = await app.request("/api/settings/model/detect-embeddings", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ baseUrl: "https://echo-key-error.example/v1", apiKey: transientSecret }),
    });
    assert.equal(errRes.status, 502);
    const errText = await errRes.text();
    assert.equal(errText.includes(transientSecret), false, "API key MUST NEVER echo in error response");

    // Clean detect-embeddings -> 200
    const okDetect = await app.request("/api/settings/model/detect-embeddings", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ baseUrl: "https://api.openai.com/v1", apiKey: transientSecret }),
    });
    assert.equal(okDetect.status, 200);

    // Non-human caller blocked -> 403 across human-gated endpoints
    currentAuth = { ok: true, principal: "agent:bot_1", isHuman: false, spaceId: personalSpace.id };
    assert.equal((await app.request("/api/today/calendar?month=2026-12")).status, 403);
    assert.equal((await app.request("/api/settings/model/catalog")).status, 403);
    assert.equal(
      (
        await app.request("/api/settings/model/detect-embeddings", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ baseUrl: "https://api.openai.com/v1" }),
        })
      ).status,
      403,
    );
    assert.equal((await app.request("/api/wiki/compile", { method: "POST", body: "{}" })).status, 403);
    assert.equal(
      (
        await app.request("/api/memory/distill", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ items: [{ sourceKind: "daily_note", sourceId: "x", compartmentId: personalSpace.compartmentId, text: "test long content 12345" }] }),
        })
      ).status,
      403,
    );
  } finally {
    store.close();
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("M2-E2E: Live isolated 127.0.0.1:0 createDaemon full 4-lane flow & selective 0-byte compartment shred", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-m2-live-daemon-"));
  const authToken = "silan-m2-live-e2e-token-1234567890";
  const headers = {
    authorization: `Bearer ${authToken}`,
    "content-type": "application/json",
  };

  // Start local mock gateway serving /v1/models & /v1/embeddings
  const mockGateway = http.createServer((req, res) => {
    if (req.url === "/v1/models" && req.method === "GET") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          data: [
            { id: "gpt-4.1-mini" },
            { id: "openai/text-embedding-3-small" },
            { id: "newapi/BAAI/bge-m3" },
            { id: "BAAI/bge-reranker-v2-m3" },
          ],
        }),
      );
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "not_found" }));
  });
  await new Promise<void>((resolve) => mockGateway.listen(0, "127.0.0.1", () => resolve()));
  const gatewayPort = (mockGateway.address() as AddressInfo).port;

  const daemon = await createDaemon({
    dataDir: tmpDir,
    host: "127.0.0.1",
    port: 0,
    authToken,
    disableExternalHarnesses: true,
    watchS2Assets: false,
  });

  try {
    const api = async (urlPath: string, init?: RequestInit) => {
      const res = await fetch(`${daemon.url}${urlPath}`, {
        ...init,
        headers: { ...headers, ...(init?.headers ?? {}) },
      });
      const json = await res.json().catch(() => null);
      return { status: res.status, json };
    };

    // 1. Create Personal Space A, Personal Space B, and Mode A Shared Space S
    const spARes = await api("/api/spaces", {
      method: "POST",
      body: JSON.stringify({ name: "烘焙原料采购", description: "黄油、面粉与供应商报价台账", tags: ["烘焙", "采购", "供应商"] }),
    });
    assert.equal(spARes.status, 201);
    const spaceA = (spARes.json as { space: { id: string; compartmentId: string } }).space;

    const spBRes = await api("/api/spaces", {
      method: "POST",
      body: JSON.stringify({ name: "春季新品研发", description: "低糖开心果卷配方与试吃反馈", tags: ["新品", "烘焙", "配方"] }),
    });
    assert.equal(spBRes.status, 201);
    const spaceB = (spBRes.json as { space: { id: string; compartmentId: string } }).space;

    const sharedSpace = daemon.store.createSpace(
      { name: "合伙人共享门店空间", description: "Mode A 共享空间", status: "active", mountedFolders: [], tags: ["共享"] },
      daemon.kernel.getAuthorityEpoch(),
      { spaceKind: "shared" },
    );

    // 2. Today daily note PUT + GET + calendar monthly density
    const putToday = await api("/api/today/note/2026-12-21", {
      method: "PUT",
      body: JSON.stringify({
        title: "2026-12-21 随手记",
        blocks: [
          {
            kind: "paragraph",
            content: "今天核对 [[烘焙原料台账]]，黄油供应商报价涨到 68 元/公斤，周五前我来跟进确认新盒样，并持续优化春季新品配方。",
          },
        ],
      }),
    });
    assert.equal(putToday.status, 200);
    const dailyNote = (putToday.json as { note: { id: string; revision: number; ownershipMode?: string; pageKind?: string } }).note;
    assert.equal(dailyNote.ownershipMode, "personal_mountable");
    assert.equal(dailyNote.pageKind, "daily");

    const calRes = await api("/api/today/calendar?month=2026-12");
    assert.equal(calRes.status, 200);
    const calBody = calRes.json as { month: string; days: Array<{ date: string; hasNote: boolean; blockCount: number }> };
    assert.equal(calBody.month, "2026-12");
    assert.ok(calBody.days.some((d) => d.date === "2026-12-21" && d.hasNote && d.blockCount >= 1));

    const snapRes = await api("/api/today/note/2026-12-21");
    assert.equal(snapRes.status, 200);
    assert.equal((snapRes.json as { note: { id: string } }).note.id, dailyNote.id);

    // 3. Multi-space mount recommend (excludes Mode A sharedSpace) & zero-copy mount to Space A + Space B
    const recRes = await api(`/api/notes/${dailyNote.id}/mounts/recommend`, { method: "POST", body: "{}" });
    assert.equal(recRes.status, 200);
    const recs = (recRes.json as { recommendations: Array<{ spaceId: string }> }).recommendations;
    assert.ok(recs.length >= 1);
    assert.equal(recs.some((r) => r.spaceId === sharedSpace.id), false, "Mode A shared space MUST NOT be recommended for live mount");

    const mountRes = await api(`/api/notes/${dailyNote.id}/mounts`, {
      method: "PUT",
      body: JSON.stringify({
        mounts: [
          { spaceId: spaceA.id, mountScope: "page" },
          { spaceId: spaceB.id, mountScope: "page" },
        ],
      }),
    });
    assert.equal(mountRes.status, 200);
    const listA = await api(`/api/spaces/${spaceA.id}/notes`);
    const listB = await api(`/api/spaces/${spaceB.id}/notes`);
    assert.ok((listA.json as { notes: Array<{ id: string }> }).notes.some((n) => n.id === dailyNote.id));
    assert.ok((listB.json as { notes: Array<{ id: string }> }).notes.some((n) => n.id === dailyNote.id));

    // Mode A Shared Space live mount -> 403; confirmed shared_snapshot -> 201
    const badSharedMount = await api(`/api/notes/${dailyNote.id}/mounts`, {
      method: "PUT",
      body: JSON.stringify({ mounts: [{ spaceId: sharedSpace.id, mountScope: "page" }] }),
    });
    assert.equal(badSharedMount.status, 403);

    const okSharedSnap = await api(`/api/notes/${dailyNote.id}/mounts`, {
      method: "PUT",
      body: JSON.stringify({ sharedSnapshotTargetSpaceId: sharedSpace.id, confirmSharedSnapshot: true }),
    });
    assert.equal(okSharedSnap.status, 201);
    assert.equal((okSharedSnap.json as { snapshotNote: { ownershipMode: string } }).snapshotNote.ownershipMode, "shared_snapshot");

    // 4. MemCell distill + Hybrid search (lexical_only & hybrid)
    const secretSentinelA = "SHRED_MARKER_ALPHA_991188";
    const distillRes = await api("/api/memory/distill", {
      method: "POST",
      body: JSON.stringify({
        spaceId: spaceA.id,
        items: [
          {
            sourceKind: "daily_note",
            sourceId: "2026-12-21-a1",
            compartmentId: spaceA.compartmentId,
            spaceId: spaceA.id,
            title: "烘焙原料台账",
            text: `黄油采购单价调整为 68 元/公斤，保密合同编号 ${secretSentinelA}。周五前我来跟进核对供应商报价单。`,
          },
          {
            sourceKind: "daily_note",
            sourceId: "2026-12-21-a2",
            compartmentId: spaceA.compartmentId,
            spaceId: spaceA.id,
            title: "烘焙原料台账",
            text: `冷链物流费率上调 5%，批次标记 ${secretSentinelA}。`,
          },
          {
            sourceKind: "chat_turn",
            sourceId: "2026-12-21-filler",
            compartmentId: spaceA.compartmentId,
            spaceId: spaceA.id,
            text: "好的收到",
          },
        ],
      }),
    });
    assert.equal(distillRes.status, 200);
    const distillBody = (distillRes.json as { result: { createdMemoryIds: string[]; skippedLowEntropyCount: number; proposedCommitments: Array<{ directionLabel: string; status: string }> } }).result;
    assert.ok(distillBody.createdMemoryIds.length >= 2);
    assert.equal(distillBody.skippedLowEntropyCount, 1);
    assert.ok(distillBody.proposedCommitments.some((c) => c.directionLabel === "我来跟进" && c.status === "proposed"));

    const hybridLex = await api("/api/memory/hybrid-search", {
      method: "POST",
      body: JSON.stringify({ query: "黄油采购单价", spaceId: spaceA.id }),
    });
    assert.equal(hybridLex.status, 200);
    assert.equal((hybridLex.json as { retrievalMode: string; hits: unknown[] }).retrievalMode, "lexical_only");
    assert.ok((hybridLex.json as { hits: unknown[] }).hits.length >= 1);

    // 5. Personal Wiki compile, backlinks, lint, undo & re-compile + attach distinctive vector on wiki page
    const compileRes = await api("/api/wiki/compile", {
      method: "POST",
      body: JSON.stringify({ targetDate: "2026-12-21" }),
    });
    assert.equal(compileRes.status, 200);
    const batch1 = (compileRes.json as { batch: { batchId: string; touchedHumanBlocks: number; createdNoteIds: string[]; updatedNoteIds: string[] } }).batch;
    assert.equal(batch1.touchedHumanBlocks, 0);
    const wikiPageId = batch1.createdNoteIds[0] ?? batch1.updatedNoteIds[0];
    assert.ok(wikiPageId, "Expected at least one personal Wiki page compiled");

    const pagesRes = await api("/api/wiki/pages");
    assert.equal(pagesRes.status, 200);
    assert.ok((pagesRes.json as { pages: Array<{ id: string }> }).pages.some((p) => p.id === wikiPageId));

    const backlinksRes = await api(`/api/wiki/pages/${wikiPageId}/backlinks`);
    assert.equal(backlinksRes.status, 200);

    const lintRes = await api("/api/wiki/lint");
    assert.equal(lintRes.status, 200);

    const undoRes = await api(`/api/wiki/undo-batch/${batch1.batchId}`, { method: "POST" });
    assert.equal(undoRes.status, 200);
    assert.equal((undoRes.json as { status: string }).status, "Restored");

    // Re-compile into a mounted personal note containing BOTH a human block & a Space-A tainted silan block
    const compileRes2 = await api("/api/wiki/compile", {
      method: "POST",
      body: JSON.stringify({ targetDate: "2026-12-21" }),
    });
    assert.equal(compileRes2.status, 200);
    const wikiPageId2 =
      (compileRes2.json as { batch: { createdNoteIds: string[]; updatedNoteIds: string[] } }).batch.createdNoteIds[0] ??
      (compileRes2.json as { batch: { updatedNoteIds: string[] } }).batch.updatedNoteIds[0];
    assert.ok(wikiPageId2);
    const wikiDoc = daemon.noteStore.getNote(wikiPageId2)!;
    const humanBlockText = "HUMAN_PRESERVED_RECIPE_NOTES_XYZ";
    daemon.noteStore.applyEdits(wikiPageId2, {
      baseRevision: wikiDoc.revision,
      author: "user",
      actorId: "human:lev",
      operations: [{ op: "insert", kind: "paragraph", content: humanBlockText }],
    });
    // Index a distinctive 512d vector on this compiled wiki page under cmp_personal
    const vec512 = Array.from({ length: 512 }, (_, i) => Math.sin((i + 1) * 0.731) + Math.cos((i + 7) * 1.193));
    daemon.memoryStore.upsertVector({
      entityKind: "wiki_page",
      entityId: wikiPageId2,
      compartmentId: wikiDoc.compartmentId,
      spaceId: wikiDoc.spaceId,
      scope: "global",
      modelId: "text-embedding-3-small",
      vector: vec512,
      targetDims: 512,
      contentHash: "a1b2c3d4e5f60708",
    });
    daemon.memoryStore.upsertVector({
      entityKind: "note_section",
      entityId: `${wikiPageId2}:sec_0`,
      compartmentId: wikiDoc.compartmentId,
      spaceId: wikiDoc.spaceId,
      scope: "global",
      modelId: "text-embedding-3-small",
      vector: vec512,
      targetDims: 512,
      contentHash: "1122334455667788",
    });

    // 6. Built-in model catalog & live mock gateway embedding auto-detection + SSRF check
    const catalogRes = await api("/api/settings/model/catalog?type=embedding");
    assert.equal(catalogRes.status, 200);
    assert.ok((catalogRes.json as { catalog: { entries: unknown[] } }).catalog.entries.length >= 10);

    const detectRes = await api("/api/settings/model/detect-embeddings", {
      method: "POST",
      body: JSON.stringify({ baseUrl: `http://127.0.0.1:${gatewayPort}/v1` }),
    });
    assert.equal(detectRes.status, 200);
    const detectBody = detectRes.json as { retrievalMode: string; recommended: { gatewayModelId: string } | null; candidates: unknown[] };
    assert.equal(detectBody.retrievalMode, "hybrid");
    assert.ok(detectBody.recommended !== null);
    assert.equal(detectBody.candidates.length, 2);

    const ssrfRes = await api("/api/settings/model/detect-embeddings", {
      method: "POST",
      body: JSON.stringify({ baseUrl: "http://169.254.169.254/latest/meta-data" }),
    });
    assert.equal(ssrfRes.status, 400);

    // 7. Full compartment shred on Space A -> 0 bytes of secretSentinelA in cognition.sqlite/-wal,
    //    dailyNote stays mounted in Space B (unbound from A), human block & wiki page survive with stale vectors purged!
    const shredRes = await api(`/api/compartments/${spaceA.compartmentId}/shred`, { method: "POST" });
    assert.equal(shredRes.status, 200);

    // Daily note still exists, mounted ONLY in Space B
    const dailyMountsAfter = await api(`/api/notes/${dailyNote.id}/mounts`);
    assert.equal(dailyMountsAfter.status, 200);
    const mountSpaceIds = (dailyMountsAfter.json as { mounts: Array<{ spaceId: string }> }).mounts.map((m) => m.spaceId);
    assert.deepStrictEqual(mountSpaceIds, [spaceB.id]);

    // Wiki page human block survived, Space A tainted silan block stripped, stale wiki_page & note_section vectors purged!
    const wikiAfter = daemon.noteStore.getNote(wikiPageId2)!;
    assert.ok(wikiAfter.blocks.some((b) => b.author === "user" && b.content.includes(humanBlockText)));
    assert.equal(wikiAfter.blocks.some((b) => b.content.includes(secretSentinelA)), false);
    const remainingWikiVecs = daemon.memoryStore
      .getDatabase()
      .prepare(`SELECT COUNT(*) AS c FROM memory_embeddings WHERE entity_id = ? OR entity_id LIKE ?`)
      .get(wikiPageId2, `${wikiPageId2}:%`) as { c: number };
    assert.equal(Number(remainingWikiVecs.c), 0, "Stale wiki_page/note_section vectors MUST be purged in same tx");

    // 0-byte physical scan across cognition.sqlite / -wal / -shm for Space A's secret sentinel
    const markerBuf = Buffer.from(secretSentinelA, "utf8");
    for (const suffix of ["", "-wal", "-shm"]) {
      const fp = path.join(tmpDir, `cognition.sqlite${suffix}`);
      if (!fs.existsSync(fp)) continue;
      const raw = fs.readFileSync(fp);
      assert.equal(raw.includes(markerBuf), false, `Found residual Space A sentinel bytes in cognition.sqlite${suffix}`);
    }
  } finally {
    await daemon.close();
    await new Promise<void>((resolve) => mockGateway.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("M2-R1-HARDENING: closes RT-R1-B1..B5, RT-NB1..NB4, QA-B1..B2, QA-NB1..NB2 on live isolated daemon", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-m2-r1-hardening-"));
  const authToken = "tok_m2_r1_hardening_test_123456";
  const daemon = await createDaemon({
    host: "127.0.0.1",
    port: 0,
    dataDir: tmpDir,
    authToken,
    disableExternalHarnesses: true,
    watchS2Assets: false,
  });

  const api = async (urlPath: string, init: RequestInit = {}, token = authToken) => {
    const res = await fetch(`${daemon.url}${urlPath}`, {
      ...init,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(init.headers ?? {}) },
    });
    const text = await res.text();
    let json: unknown = null;
    try { json = JSON.parse(text); } catch { /* raw */ }
    return { status: res.status, json, text };
  };

  try {
    const spActive = daemon.store.createSpace(
      { name: "研发台账", description: "个人活跃空间", status: "active", mountedFolders: [], tags: ["研发"] },
      daemon.kernel.getAuthorityEpoch(),
    );
    const spArchived = daemon.store.createSpace(
      { name: "历史归档项目", description: "已归档", status: "active", mountedFolders: [], tags: ["归档"] },
      daemon.kernel.getAuthorityEpoch(),
    );
    const archRes = await api(`/api/spaces/${spArchived.id}/archive`, {
      method: "POST",
      body: JSON.stringify({ reason: "archived for R1 test" }),
    });
    assert.equal(archRes.status, 200);
    const spShared = daemon.store.createSpace(
      { name: "ModeA共享空间", description: "严格共享", status: "active", mountedFolders: [], tags: ["共享"] },
      daemon.kernel.getAuthorityEpoch(),
      { spaceKind: "shared" },
    );

    // QA-B2 & RT-NB3: Reject impossible calendar months and dates with 400
    for (const badPath of ["/api/today/calendar?month=2026-13", "/api/today/calendar?month=2026-00", "/api/today/note/2026-13-45", "/api/today/note/2026-02-30"]) {
      const r = await api(badPath);
      assert.equal(r.status, 400, `Expected 400 for invalid calendar path ${badPath}, got ${r.status}`);
    }
    const badPut = await api("/api/today/note/2026-02-30", { method: "PUT", body: JSON.stringify({ markdown: "invalid date" }) });
    assert.equal(badPut.status, 400);

    // QA-NB1: ?modelType=embedding alias works identically to ?type=embedding
    const catByModelType = await api("/api/settings/model/catalog?modelType=embedding");
    assert.equal(catByModelType.status, 200);
    const catEntries = (catByModelType.json as { catalog: { entries: Array<{ modelType: string }> } }).catalog.entries;
    assert.ok(catEntries.length >= 10 && catEntries.every((e) => e.modelType === "embedding"));

    // RT-NB4: Prepending a new block at index 0 via PUT /api/today/note/:date preserves position 0
    const todayDate = new Date().toISOString().slice(0, 10);
    const p1 = await api(`/api/today/note/${todayDate}`, {
      method: "PUT",
      body: JSON.stringify({ blocks: [{ kind: "paragraph", content: "原始第一段内容" }] }),
    });
    assert.equal(p1.status, 200);
    const origNote = (p1.json as { note: { id: string; revision: number; blocks: Array<{ id: string; content: string }> } }).note;
    const origBlkId = origNote.blocks[0]!.id;
    const p2 = await api(`/api/today/note/${todayDate}`, {
      method: "PUT",
      body: JSON.stringify({
        baseRevision: origNote.revision,
        blocks: [
          { kind: "paragraph", content: "前插置顶段A" },
          { kind: "paragraph", content: "前插第二段B" },
          { id: origBlkId, kind: "paragraph", content: "原始第一段内容" },
        ],
      }),
    });
    assert.equal(p2.status, 200);
    const updatedContents = (p2.json as { note: { blocks: Array<{ content: string }> } }).note.blocks.map((b) => b.content);
    assert.deepStrictEqual(updatedContents, ["前插置顶段A", "前插第二段B", "原始第一段内容"]);

    // RT-NB1: Vault secret hidden in note tags MUST be blocked on shared_snapshot
    const storeSec = await api("/api/secrets", {
      method: "POST",
      body: JSON.stringify({ name: "VAULT_TAG_CANARY", kind: "api_key", value: "silan-tag-secret-canary-778899" }),
    });
    assert.equal(storeSec.status, 201);
    const taggedNote = await api("/api/today/note/2026-12-20", {
      method: "PUT",
      body: JSON.stringify({ markdown: "纯净正文内容", tags: ["silan-tag-secret-canary-778899"] }),
    });
    assert.equal(taggedNote.status, 200);
    const taggedId = (taggedNote.json as { note: { id: string } }).note.id;
    const leakSnap = await api(`/api/notes/${taggedId}/mounts`, {
      method: "PUT",
      body: JSON.stringify({ sharedSnapshotTargetSpaceId: spShared.id, confirmSharedSnapshot: true }),
    });
    assert.equal(leakSnap.status, 400);
    assert.equal((leakSnap.json as { error: string }).error, "OutboundLeakBlocked");

    // RT-R1-B1: Mode A Shared Space compartment with spaceId: null or mixed batch MUST return 403
    const bypassDistill = await api("/api/memory/distill", {
      method: "POST",
      body: JSON.stringify({
        items: [
          { sourceKind: "chat_turn", sourceId: "s1", compartmentId: spShared.compartmentId, spaceId: null, text: "共享报价 88 元/公斤" },
          { sourceKind: "daily_note", sourceId: "s2", compartmentId: "cmp_personal", spaceId: "personal", text: "个人备注 12 元/公斤" },
        ],
      }),
    });
    assert.equal(bypassDistill.status, 403);
    const singleBypass = await api("/api/memory/distill", {
      method: "POST",
      body: JSON.stringify({
        items: [{ sourceKind: "chat_turn", sourceId: "s3", compartmentId: spShared.compartmentId, text: "共享报价 99 元/公斤" }],
      }),
    });
    assert.equal(singleBypass.status, 403);

    // RT-R1-B3: Private !shareWithBrain Bot, archived space, and suppressed memory excluded from Today & Wiki
    const botRes = await api("/api/bots", {
      method: "POST",
      body: JSON.stringify({
        name: "私密助理",
        personaPrompt: "私密备忘",
        disclosurePolicy: { shareWithBrain: false },
        tags: ["私密"],
      }),
    });
    assert.equal(botRes.status, 201);
    const privateBot = (botRes.json as { bot: { id: string; compartmentId: string } }).bot;
    daemon.memoryStore.upsertEntry({
      compartmentId: privateBot.compartmentId, scope: "bot", spaceId: null, botId: privateBot.id, layer: "L2",
      title: "私密机器人口令", content: "PRIVATE_BOT_SECRET_CANARY_1111 售价 42 元", provenance: "inferred",
      evidenceQuote: "PRIVATE_BOT_SECRET_CANARY_1111", confidence: 0.9,
    });
    // Also create a Hold-gated ShredPending Bot with a botInSpace memory inside spActive
    const shredBotRes = await api("/api/bots", {
      method: "POST",
      body: JSON.stringify({ name: "待遗忘助理", personaPrompt: "测试待遗忘", tags: ["测试"] }),
    });
    assert.equal(shredBotRes.status, 201);
    const shredBot = (shredBotRes.json as { bot: { id: string; compartmentId: string } }).bot;
    daemon.memoryStore.upsertEntry({
      compartmentId: spActive.compartmentId, scope: "botInSpace", spaceId: spActive.id, botId: shredBot.id, layer: "L2",
      title: "待遗忘协作记录", content: "SHRED_PENDING_BOT_IN_SPACE_CANARY_4444 价格 77 元", provenance: "inferred",
      evidenceQuote: "SHRED_PENDING_BOT_IN_SPACE_CANARY_4444", confidence: 0.9,
    });
    const botRec = await api(`/api/compartments/${shredBot.compartmentId}/records`, {
      method: "POST",
      body: JSON.stringify({ plaintext: "bot legal hold record" }),
    });
    assert.equal(botRec.status, 201);
    const botHold = await api("/api/holds", {
      method: "POST",
      body: JSON.stringify({ recordId: (botRec.json as { record: { id: string } }).record.id, holder: "audit:r1" }),
    });
    assert.equal(botHold.status, 201);
    const botShred = await api(`/api/compartments/${shredBot.compartmentId}/shred`, { method: "POST" });
    assert.ok(botShred.status === 200 || botShred.status === 202);
    daemon.memoryStore.upsertEntry({
      compartmentId: spArchived.compartmentId, scope: "space", spaceId: spArchived.id, layer: "L2",
      title: "归档项目机密", content: "ARCHIVED_SPACE_CANARY_2222 预算 5000 元", provenance: "inferred",
      evidenceQuote: "ARCHIVED_SPACE_CANARY_2222", confidence: 0.9,
    });
    daemon.memoryStore.upsertEntry({
      compartmentId: spActive.compartmentId, scope: "space", spaceId: spActive.id, layer: "L2",
      title: "被抑制主题", content: "SUPPRESSED_TOPIC_CANARY_3333 不应出现在 Today 或 Wiki", provenance: "inferred",
      evidenceQuote: "SUPPRESSED_TOPIC_CANARY_3333", confidence: 0.9,
    });
    daemon.memoryStore.addSuppression({
      compartmentId: spActive.compartmentId, scope: "space", spaceId: spActive.id,
      topicPattern: "SUPPRESSED_TOPIC_CANARY_3333", reason: "user suppressed", createdBy: "human:owner",
    });
    // Legitimate active memories for Wiki seed & margin note
    daemon.memoryStore.upsertEntry({
      compartmentId: spActive.compartmentId, scope: "space", spaceId: spActive.id, layer: "L2",
      title: "冷萃咖啡豆采购", content: "埃塞俄比亚咖啡豆采购报价为 120 元/公斤，每批 10 公斤。", provenance: "inferred",
      evidenceQuote: "埃塞俄比亚咖啡豆采购报价为 120 元/公斤", confidence: 0.85, tags: ["咖啡豆采购"],
    });
    daemon.memoryStore.upsertEntry({
      compartmentId: spActive.compartmentId, scope: "space", spaceId: spActive.id, layer: "L2",
      title: "冷萃咖啡豆烘焙", content: "埃塞俄比亚咖啡豆中浅烘焙后静置 72 小时风味最佳。", provenance: "inferred",
      evidenceQuote: "静置 72 小时风味最佳", confidence: 0.85, tags: ["咖啡豆采购"],
    });

    const todaySnap = await api(`/api/today/note/${todayDate}`);
    assert.equal(todaySnap.status, 200);
    assert.equal(todaySnap.text.includes("PRIVATE_BOT_SECRET_CANARY_1111"), false);
    assert.equal(todaySnap.text.includes("SHRED_PENDING_BOT_IN_SPACE_CANARY_4444"), false);
    assert.equal(todaySnap.text.includes("ARCHIVED_SPACE_CANARY_2222"), false);
    assert.equal(todaySnap.text.includes("SUPPRESSED_TOPIC_CANARY_3333"), false);

    // RT-R1-B2: Escalating dailyBudgetUsd or spoofing targetDate MUST NOT bypass 5% daily cap
    const budget1 = await api("/api/spend/budget", { method: "PUT", body: JSON.stringify({ dailyLimitUsd: 0.1, perTaskLimitUsd: 0.05 }) });
    assert.equal(budget1.status, 200);
    const compile1 = await api("/api/wiki/compile", {
      method: "POST",
      body: JSON.stringify({ dailyBudgetUsd: 1000, targetDate: "2099-01-01" }),
    });
    assert.equal(compile1.status, 200);
    const batch1 = (compile1.json as { batch: { batchId: string; dailyBudgetCapUsd: number; createdNoteIds: string[] } }).batch;
    assert.ok(batch1.dailyBudgetCapUsd <= 0.005001, `Budget cap must stay clamped <= 0.005, got ${batch1.dailyBudgetCapUsd}`);
    assert.equal(batch1.createdNoteIds.length, 1);

    // Verify leaked private/archived/suppressed/shred-pending-bot memories did NOT enter Wiki
    const wikiPagesRes = await api("/api/wiki/pages");
    assert.equal(wikiPagesRes.text.includes("PRIVATE_BOT_SECRET_CANARY_1111"), false);
    assert.equal(wikiPagesRes.text.includes("SHRED_PENDING_BOT_IN_SPACE_CANARY_4444"), false);
    assert.equal(wikiPagesRes.text.includes("ARCHIVED_SPACE_CANARY_2222"), false);
    assert.equal(wikiPagesRes.text.includes("SUPPRESSED_TOPIC_CANARY_3333"), false);

    // Second compile with spoofed targetDate must still hit budget_cap
    const compile2 = await api("/api/wiki/compile", {
      method: "POST",
      body: JSON.stringify({ dailyBudgetUsd: 1000, targetDate: "2099-01-02" }),
    });
    assert.equal(compile2.status, 200);
    assert.equal((compile2.json as { batch: { stoppedReason: string } }).batch.stoppedReason, "budget_cap");

    // QA-NB2 & RT-NB2: Human editing a seed-only Wiki page makes undo return 409 ConflictPreservedUserEdit
    const seedId = batch1.createdNoteIds[0]!;
    const editSeed = await api(`/api/notes/${seedId}/edits`, {
      method: "POST",
      body: JSON.stringify({
        baseRevision: 1,
        operations: [{ op: "insert", kind: "paragraph", content: "埃塞俄比亚咖啡豆人工锁定报价为 120 元/公斤。" }],
      }),
    });
    assert.equal(editSeed.status, 200);
    const undoConflict = await api(`/api/wiki/undo-batch/${batch1.batchId}`, { method: "POST" });
    assert.equal(undoConflict.status, 409);
    assert.equal((undoConflict.json as { status: string }).status, "ConflictPreservedUserEdit");

    // QA-B1: Contradicting compile produces quiet 边注 reachable via BOTH GET /api/margin-notes AND GET /api/spaces/personal/margin-notes
    const budget2 = await api("/api/spend/budget", { method: "PUT", body: JSON.stringify({ dailyLimitUsd: 5.0, perTaskLimitUsd: 1.0 }) });
    assert.equal(budget2.status, 200);
    daemon.memoryStore.upsertEntry({
      compartmentId: spActive.compartmentId, scope: "space", spaceId: spActive.id, layer: "L2",
      title: "冷萃咖啡豆涨价", content: "埃塞俄比亚咖啡豆最新供应商报价涨至 158 元/公斤。", provenance: "inferred",
      evidenceQuote: "报价涨至 158 元/公斤", confidence: 0.85, tags: ["咖啡豆采购"],
    });
    daemon.memoryStore.upsertEntry({
      compartmentId: spActive.compartmentId, scope: "space", spaceId: spActive.id, layer: "L2",
      title: "冷萃咖啡豆保存指南", content: "埃塞俄比亚咖啡豆入库后应密封避光存放并贴好批次贴纸。", provenance: "inferred",
      evidenceQuote: "入库后应密封避光存放", confidence: 0.85, tags: ["咖啡豆采购"],
    });
    const compile3 = await api("/api/wiki/compile", { method: "POST", body: JSON.stringify({}) });
    assert.equal(compile3.status, 200);
    const batch3 = (compile3.json as { batch: { batchId: string; createdMarginNoteIds: string[]; updatedNoteIds: string[] } }).batch;
    assert.ok(batch3.createdMarginNoteIds.length >= 1, "Expected quiet 边注 on human block contradiction");
    assert.ok(batch3.updatedNoteIds.includes(seedId), "Expected complementary memory to update managed silan block");

    const mnGlobal = await api(`/api/margin-notes?noteId=${seedId}`);
    assert.equal(mnGlobal.status, 200);
    assert.ok((mnGlobal.json as { marginNotes: unknown[] }).marginNotes.length >= 1);

    const mnPersonal = await api(`/api/spaces/personal/margin-notes?noteId=${seedId}`);
    assert.equal(mnPersonal.status, 200);
    assert.ok((mnPersonal.json as { marginNotes: unknown[] }).marginNotes.length >= 1);

    // RT-R1-B4: Compartment mismatch on compile -> 403; Undo after note deleted -> 404 (never 500)
    const mismatchCompile = await api("/api/wiki/compile", {
      method: "POST",
      body: JSON.stringify({ spaceId: spShared.id, compartmentId: "cmp_personal" }),
    });
    assert.equal(mismatchCompile.status, 403);

    daemon.noteStore.deleteNote(seedId, "personal");
    const undoDeleted = await api(`/api/wiki/undo-batch/${batch3.batchId}`, { method: "POST" });
    assert.equal(undoDeleted.status, 404);

    // RT-R1-B5: Hold-gated ShredPending on cmp_daily returns 410 on /api/notes/:id & /api/today/note/:date
    const dailyRec = await api("/api/compartments/cmp_daily/records", {
      method: "POST",
      body: JSON.stringify({ plaintext: "daily audit anchor" }),
    });
    assert.equal(dailyRec.status, 201);
    const dailyRecId = (dailyRec.json as { record: { id: string } }).record.id;
    const holdRes = await api("/api/holds", {
      method: "POST",
      body: JSON.stringify({ recordId: dailyRecId, holder: "audit:r1" }),
    });
    assert.equal(holdRes.status, 201);
    const shredDaily = await api("/api/compartments/cmp_daily/shred", { method: "POST" });
    assert.ok(shredDaily.status === 200 || shredDaily.status === 202);
    const lockedNote = await api(`/api/notes/${origNote.id}`);
    assert.equal(lockedNote.status, 410);
    const lockedTodayGet = await api(`/api/today/note/${todayDate}`);
    assert.equal(lockedTodayGet.status, 410);
    const lockedTodayPut = await api(`/api/today/note/${todayDate}`, { method: "PUT", body: JSON.stringify({ markdown: "blocked" }) });
    assert.equal(lockedTodayPut.status, 410);
  } finally {
    await daemon.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("M2-R2-HARDENING: closes RT-R2-B1..B3 & RT-R2-NB1..NB3 on live isolated daemon", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-m2-r2-hardening-"));
  const authToken = "tok_m2_r2_hardening_test_654321";
  const scopedHumanToken = "tok_m2_r2_scoped_human_archived";
  let archivedSpaceIdRef = "";
  const daemon = await createDaemon({
    host: "127.0.0.1",
    port: 0,
    dataDir: tmpDir,
    authToken,
    disableExternalHarnesses: true,
    watchS2Assets: false,
    authenticator: (req) => {
      if (req.authorization === `Bearer ${authToken}`) return { ok: true, principal: "human:owner", isHuman: true };
      if (req.authorization === `Bearer ${scopedHumanToken}` && archivedSpaceIdRef) {
        return { ok: true, principal: "human:scoped_r2", isHuman: true, spaceId: archivedSpaceIdRef };
      }
      return { ok: false };
    },
  });

  const api = async (urlPath: string, init: RequestInit = {}, token = authToken) => {
    const res = await fetch(`${daemon.url}${urlPath}`, {
      ...init,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(init.headers ?? {}) },
    });
    const text = await res.text();
    let json: unknown = null;
    try { json = JSON.parse(text); } catch { /* raw */ }
    return { status: res.status, json, text };
  };

  try {
    const spA = daemon.store.createSpace(
      { name: "空间Alpha", description: "个人空间A", status: "active", mountedFolders: [], tags: ["alpha"] },
      daemon.kernel.getAuthorityEpoch(),
    );
    const spB = daemon.store.createSpace(
      { name: "空间Beta", description: "个人空间B", status: "active", mountedFolders: [], tags: ["beta"] },
      daemon.kernel.getAuthorityEpoch(),
    );
    const spArchived = daemon.store.createSpace(
      { name: "归档空间Gamma", description: "已归档", status: "active", mountedFolders: [], tags: ["gamma"] },
      daemon.kernel.getAuthorityEpoch(),
    );
    archivedSpaceIdRef = spArchived.id;
    assert.equal((await api(`/api/spaces/${spArchived.id}/archive`, { method: "POST", body: JSON.stringify({ reason: "r2" }) })).status, 200);

    // RT-R2-B2: Unscoped POST /api/wiki/compile MUST NOT cross-pollute a space_exclusive Wiki page owned by spA with spB memories
    const spAWiki = daemon.noteStore.createNote({
      spaceId: spA.id,
      compartmentId: spA.compartmentId,
      title: "抹茶原料台账",
      author: "user",
      actorId: "human:owner",
      ownershipMode: "space_exclusive",
      pageKind: "wiki",
      canonicalSlug: "matcha-ledger",
      wikiStatus: "active",
      tags: ["wiki", "抹茶"],
      blocks: [{ kind: "paragraph", content: "宇治抹茶当前基准报价 200 元/公斤。", author: "user", actorId: "human:owner" }],
    });
    daemon.memoryStore.upsertEntry({
      compartmentId: spB.compartmentId, scope: "space", spaceId: spB.id, layer: "L2",
      title: "抹茶采购机密", content: "SP_B_CROSS_POLLUTE_CANARY_8801 宇治抹茶新报价 350 元/公斤。", provenance: "inferred",
      evidenceQuote: "SP_B_CROSS_POLLUTE_CANARY_8801", confidence: 0.9, tags: ["抹茶"],
    });
    daemon.memoryStore.upsertEntry({
      compartmentId: spB.compartmentId, scope: "space", spaceId: spB.id, layer: "L2",
      title: "抹茶烘焙备注", content: "SP_B_CROSS_POLLUTE_CANARY_8802 宇治抹茶冷藏保存建议。", provenance: "inferred",
      evidenceQuote: "SP_B_CROSS_POLLUTE_CANARY_8802", confidence: 0.9, tags: ["抹茶"],
    });
    const unscopedCompile = await api("/api/wiki/compile", { method: "POST", body: JSON.stringify({}) });
    assert.equal(unscopedCompile.status, 200);
    const spAWikiAfter = daemon.noteStore.getNote(spAWiki.id)!;
    assert.equal(spAWikiAfter.revision, 1, "Unscoped personal Wiki compile MUST NOT touch spA space_exclusive Wiki page");
    assert.equal(JSON.stringify(spAWikiAfter).includes("SP_B_CROSS_POLLUTE_CANARY"), false);
    const spAMarginNotes = await api(`/api/spaces/${spA.id}/margin-notes`);
    assert.equal(spAMarginNotes.status, 200);
    assert.equal(spAMarginNotes.text.includes("SP_B_CROSS_POLLUTE_CANARY"), false);

    // RT-R2-B3: Space-scoped GET /api/margin-notes & GET /api/spaces/:spaceId/margin-notes MUST filter margin_note_compartments under Hold-gated ShredPending
    const spASecretMargin = await daemon.marginNoteStore.evaluateTrigger({
      spaceId: spA.id,
      compartmentId: spA.compartmentId,
      sourceCompartmentIds: [spB.compartmentId],
      noteId: spAWiki.id,
      trigger: "folder_new_material",
      triggerSummary: "宇治抹茶基准报价冲突",
      triggerText: "宇治抹茶基准报价 480 元/公斤，来源空间B秘密渠道 MARGIN_SHRED_PENDING_CANARY_9901",
      noteReader: daemon.noteStore,
      estimatedCostUsd: 0,
    });
    assert.equal(spASecretMargin.created, true);

    // Place Legal Hold on spB & shred it -> enters ShredPending
    const recB = await api(`/api/compartments/${spB.compartmentId}/records`, {
      method: "POST",
      body: JSON.stringify({ plaintext: "hold anchor B" }),
    });
    assert.equal(recB.status, 201);
    assert.equal(
      (await api("/api/holds", { method: "POST", body: JSON.stringify({ recordId: (recB.json as { record: { id: string } }).record.id, holder: "audit:r2" }) })).status,
      201,
    );
    const shredB = await api(`/api/compartments/${spB.compartmentId}/shred`, { method: "POST" });
    assert.ok(shredB.status === 200 || shredB.status === 202);

    // Both space-scoped margin-note endpoints MUST hide the spB-sourced margin note immediately
    const mnSpaceRoute = await api(`/api/spaces/${spA.id}/margin-notes`);
    assert.equal(mnSpaceRoute.status, 200);
    assert.equal(mnSpaceRoute.text.includes("MARGIN_SHRED_PENDING_CANARY_9901"), false);
    const mnQueryRoute = await api(`/api/margin-notes?spaceId=${spA.id}`);
    assert.equal(mnQueryRoute.status, 200);
    assert.equal(mnQueryRoute.text.includes("MARGIN_SHRED_PENDING_CANARY_9901"), false);

    // RT-R2-NB3: Today wikiUpdates & calendar MUST hide wiki_compile_batches linked to ShredPending spB
    const todayDate = new Date().toISOString().slice(0, 10);
    const todaySnap = await api(`/api/today/note/${todayDate}`);
    assert.equal(todaySnap.status, 200);
    assert.equal((todaySnap.json as { wikiUpdates: unknown[] }).wikiUpdates.length, 0);

    // RT-R2-B1: Mount a daily note into spA, put cmp_daily into Hold-gated ShredPending -> space note routes MUST return 410 & listNotes MUST exclude it
    const dailyPut = await api(`/api/today/note/${todayDate}`, {
      method: "PUT",
      body: JSON.stringify({ markdown: "DAILY_SHRED_PENDING_MOUNTED_CANARY_7701" }),
    });
    assert.equal(dailyPut.status, 200);
    const dailyNoteId = (dailyPut.json as { note: { id: string } }).note.id;
    const mountRes = await api(`/api/notes/${dailyNoteId}/mounts`, {
      method: "PUT",
      body: JSON.stringify({ mounts: [{ spaceId: spA.id, mountScope: "page" }] }),
    });
    assert.equal(mountRes.status, 200);

    const recDaily = await api("/api/compartments/cmp_daily/records", {
      method: "POST",
      body: JSON.stringify({ plaintext: "hold anchor daily" }),
    });
    assert.equal(recDaily.status, 201);
    assert.equal(
      (await api("/api/holds", { method: "POST", body: JSON.stringify({ recordId: (recDaily.json as { record: { id: string } }).record.id, holder: "audit:r2" }) })).status,
      201,
    );
    const shredDaily = await api("/api/compartments/cmp_daily/shred", { method: "POST" });
    assert.ok(shredDaily.status === 200 || shredDaily.status === 202);

    assert.equal((await api(`/api/spaces/${spA.id}/notes/${dailyNoteId}`)).status, 410);
    assert.equal((await api(`/api/spaces/${spA.id}/notes/${dailyNoteId}/markdown`)).status, 410);
    const spANotesList = await api(`/api/spaces/${spA.id}/notes`);
    assert.equal(spANotesList.status, 200);
    assert.equal(spANotesList.text.includes("DAILY_SHRED_PENDING_MOUNTED_CANARY_7701"), false);

    // RT-R2-NB2: ShredPending cmp_personal returns 410 on GET /api/wiki/pages?spaceId=personal & /api/wiki/lint?spaceId=personal
    const recPers = await api("/api/compartments/cmp_personal/records", {
      method: "POST",
      body: JSON.stringify({ plaintext: "hold anchor personal" }),
    });
    assert.equal(recPers.status, 201);
    assert.equal(
      (await api("/api/holds", { method: "POST", body: JSON.stringify({ recordId: (recPers.json as { record: { id: string } }).record.id, holder: "audit:r2" }) })).status,
      201,
    );
    const shredPers = await api("/api/compartments/cmp_personal/shred", { method: "POST" });
    assert.ok(shredPers.status === 200 || shredPers.status === 202);
    assert.equal((await api("/api/wiki/pages?spaceId=personal")).status, 410);
    assert.equal((await api("/api/wiki/lint?spaceId=personal")).status, 410);

    // RT-R2-NB1: Space-scoped human calling POST /api/wiki/compile on archived space gets 409 SpaceArchived
    const archivedScopedCompile = await api("/api/wiki/compile", { method: "POST", body: JSON.stringify({}) }, scopedHumanToken);
    assert.equal(archivedScopedCompile.status, 409);
  } finally {
    await daemon.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
