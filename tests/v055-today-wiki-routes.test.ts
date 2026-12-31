import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { createModels, fauxAssistantMessage, fauxProvider, fauxText } from "@earendil-works/pi-ai";
import { Hono } from "hono";
import { createDaemon } from "../apps/daemon/src/index.ts";
import { getPostTurnDistillDiagnostics, schedulePostTurnMemoryDistill } from "../apps/daemon/src/services/memory-wiki.ts";
import { captureRunBasis } from "../apps/daemon/src/runtime/basis.ts";
import { registerModelCatalogRoutes } from "../apps/daemon/src/routes/model-catalog.ts";
import { registerTodayAndMountRoutes } from "../apps/daemon/src/routes/today.ts";
import { registerMemoryV2Routes, registerWikiRoutes } from "../apps/daemon/src/routes/wiki.ts";
import { DaemonStore } from "../apps/daemon/src/stores/daemon-store.ts";
import type { DaemonAuthContext, DaemonRouterDeps, DaemonVariables } from "../apps/daemon/src/types.ts";
import { CommitmentStore, MarginNoteStore, type PostTurnMemoryJudge } from "../packages/cognition/src/index.ts";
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
import { flushEventLoopTicks, waitFor } from "./helpers/wait-for.ts";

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

test("M2-W2: post-turn non-blocking MemCell distill hook (JSON & SSE), RT-R3-NB1, guards & daemon.close() safety", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-m2-w2-post-turn-"));
  const authToken = "tok_m2_w2_post_turn_test_998877";
  const faux = fauxProvider({ api: "openai-responses", provider: "faux-m2-w2" });
  const models = createModels();
  models.setProvider(faux.provider);
  faux.setResponses([
    () => fauxAssistantMessage([fauxText("已记录冷萃报价与跟进事项。")]),
    () => fauxAssistantMessage([fauxText("SSE 已确认烘焙温度参数。")]),
    () => fauxAssistantMessage([fauxText("重复消息已收到。")]),
    () => fauxAssistantMessage([fauxText("好的，没问题。")]),
    () => fauxAssistantMessage([fauxText("好的，已帮你审阅第 1 章节奏。")]),
  ]);

  const m2w2SemanticJudge: PostTurnMemoryJudge = async (input) => {
    const raw = input.userPrompt.trim();
    if (!raw || raw.includes("无需记录") || isLowEntropyChitchat(raw)) {
      return { facts: [] };
    }
    // Semicolon commitment burst (R2-NB2)
    if (raw.includes("；") && !raw.includes("\n") && raw.startsWith("我来跟进")) {
      const parts = raw
        .split("；")
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 10);
      return {
        facts: [],
        commitments: parts.map((evidenceQuote) => ({
          evidenceQuote,
          direction: "owed_by_me" as const,
        })),
      };
    }

    const lines = raw
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && l !== "Background reference note line.");
    const segments: string[] = [];
    for (const line of lines) {
      if (line.includes("。") && line.length <= 400) {
        const parts = line.match(/[^。]+。?/g) ?? [line];
        for (const p of parts) {
          const trimmed = p.trim();
          if (trimmed) segments.push(trimmed);
        }
      } else {
        segments.push(line);
      }
    }

    const facts: Array<{
      sourceRole: "user_prompt";
      evidenceQuote: string;
      temporalScope: "general_fact" | "long_term_preference";
    }> = [];
    const commitments: Array<{
      evidenceQuote: string;
      direction: "owed_by_me" | "owed_to_me";
    }> = [];

    for (const seg of segments) {
      if (/[?？]$/.test(seg) || /^Review\s+/i.test(seg) || isLowEntropyChitchat(seg)) {
        continue;
      }
      let quote = seg;
      if (quote.length > 1_500) {
        const prefIdx = quote.lastIndexOf("I prefer ");
        quote = prefIdx >= 0 ? quote.slice(prefIdx) : quote.slice(-600);
      }
      const isOwedByMe = /(?:我来跟进|周五前提交)/.test(quote);
      const isOwedToMe = /(?:对方跟进|等(?:工厂|客户))/.test(quote);
      const hasFactSignal =
        /(?:报价|元|USD|出豆|预算|含水率|锁定|I prefer)/i.test(quote);

      if (hasFactSignal && facts.length < 8) {
        facts.push({
          sourceRole: "user_prompt",
          evidenceQuote: quote,
          temporalScope: /I prefer/i.test(quote) ? "long_term_preference" : "general_fact",
        });
      }
      if (isOwedByMe && commitments.length < 8) {
        commitments.push({ evidenceQuote: quote, direction: "owed_by_me" });
      } else if (isOwedToMe && commitments.length < 8) {
        commitments.push({ evidenceQuote: quote, direction: "owed_to_me" });
      }
    }
    return commitments.length > 0 ? { facts, commitments } : { facts };
  };

  const daemon = await createDaemon({
    host: "127.0.0.1",
    port: 0,
    dataDir: tmpDir,
    authToken,
    models,
    postTurnMemoryJudge: m2w2SemanticJudge,
    defaultModel: { provider: faux.provider.id, modelId: faux.models[0]!.id },
    disableExternalHarnesses: true,
    watchS2Assets: false,
  });

  const api = async (urlPath: string, init: RequestInit = {}) => {
    const res = await fetch(`${daemon.url}${urlPath}`, {
      ...init,
      headers: { Authorization: `Bearer ${authToken}`, "Content-Type": "application/json", ...(init.headers ?? {}) },
    });
    const text = await res.text();
    let json: unknown = null;
    try { json = JSON.parse(text); } catch { /* SSE / raw */ }
    return { status: res.status, json, text };
  };

  const waitUntil = async (pred: () => boolean, timeoutMs = 3_000, message?: string): Promise<void> => {
    await waitFor(pred, { timeoutMs, intervalMs: 15, message });
  };

  const listSpaceMemories = (spaceId: string) =>
    daemon.memoryStore
      .getDatabase()
      .prepare(`SELECT id, compartment_id, provenance, content, source_ref FROM memory_entries WHERE space_id = ? AND is_head = 1`)
      .all(spaceId) as Array<{ id: string; compartment_id: string; provenance: string; content: string; source_ref: string | null }>;

  try {
    const spA = daemon.store.createSpace(
      { name: "冷萃供应链", description: "咖啡浓缩液与冷链采购", status: "active", mountedFolders: [], tags: ["供应链"] },
      daemon.kernel.getAuthorityEpoch(),
    );
    const spB = daemon.store.createSpace(
      { name: "独立隔离空间B", description: "不相关空间", status: "active", mountedFolders: [], tags: ["其他"] },
      daemon.kernel.getAuthorityEpoch(),
    );
    const spArchived = daemon.store.createSpace(
      { name: "已归档测试空间", description: "归档", status: "active", mountedFolders: [], tags: ["归档"] },
      daemon.kernel.getAuthorityEpoch(),
    );
    assert.equal((await api(`/api/spaces/${spArchived.id}/archive`, { method: "POST", body: JSON.stringify({ reason: "m2-w2" }) })).status, 200);

    const spShredPending = daemon.store.createSpace(
      { name: "待遗忘锁定空间", description: "Hold-gated", status: "active", mountedFolders: [], tags: ["遗忘"] },
      daemon.kernel.getAuthorityEpoch(),
    );
    const holdRec = await api(`/api/compartments/${spShredPending.compartmentId}/records`, {
      method: "POST",
      body: JSON.stringify({ plaintext: "m2-w2 hold record" }),
    });
    assert.equal(holdRec.status, 201);
    assert.equal(
      (await api("/api/holds", { method: "POST", body: JSON.stringify({ recordId: (holdRec.json as { record: { id: string } }).record.id, holder: "audit:m2w2" }) })).status,
      201,
    );
    const shredPendingRes = await api(`/api/compartments/${spShredPending.compartmentId}/shred`, { method: "POST" });
    assert.ok(shredPendingRes.status === 200 || shredPendingRes.status === 202);

    // 1. JSON mode /api/runtime/turn -> non-blocking MemCell distill (fact + 我来跟进 & 对方跟进 commitments)
    const jsonPrompt = "冷萃浓缩液供应商最新报价涨至 78 元/升。我来跟进：周四前核对冷链物流协议。对方跟进：等工厂寄出新版检测报告。";
    const turnJson = await api("/api/runtime/turn", {
      method: "POST",
      body: JSON.stringify({ spaceId: spA.id, conversationId: "conv_m2w2_1", prompt: jsonPrompt }),
    });
    assert.equal(turnJson.status, 200);

    await waitUntil(() => {
      const mems = listSpaceMemories(spA.id);
      const cmts = daemon.commitmentStore.listCommitments({ spaceId: spA.id });
      return mems.length >= 1 && cmts.length >= 2;
    });

    const memsAfterJson = listSpaceMemories(spA.id);
    assert.ok(memsAfterJson.length >= 1, "JSON /api/runtime/turn MUST auto-distill inferred MemCell");
    assert.ok(memsAfterJson.every((m) => m.provenance === "inferred" && m.compartment_id === spA.compartmentId && m.source_ref?.startsWith("chat_turn:turn_")));
    assert.equal(listSpaceMemories(spB.id).length, 0, "Zero cross-space pollution into spB");

    const cmtsAfterJson = daemon.commitmentStore.listCommitments({ spaceId: spA.id });
    assert.ok(cmtsAfterJson.some((c) => c.direction === "owed_by_me" && c.status === "proposed"), "Expected proposed 我来跟进 commitment");
    assert.ok(cmtsAfterJson.some((c) => c.direction === "owed_to_me" && c.status === "proposed"), "Expected proposed 对方跟进 commitment");

    // 2. stream: true SSE mode /api/runtime/turn -> non-blocking MemCell distill on SSE commit path
    const ssePrompt = "春季冷萃豆烘焙曲线锁定为 204 度出豆，静置 48 小时后封装。";
    const turnSse = await api("/api/runtime/turn", {
      method: "POST",
      body: JSON.stringify({ spaceId: spA.id, conversationId: "conv_m2w2_1", prompt: ssePrompt, stream: true }),
    });
    assert.equal(turnSse.status, 200);
    assert.ok(turnSse.text.includes("event: done"), "SSE stream must emit done frame cleanly");

    const countBeforeSseDistill = memsAfterJson.length;
    await waitUntil(() => listSpaceMemories(spA.id).length > countBeforeSseDistill);
    const memsAfterSse = listSpaceMemories(spA.id);
    assert.ok(memsAfterSse.some((m) => m.content.includes("204")), "SSE /api/runtime/turn MUST auto-distill MemCell");

    // 3. Idempotent SHA-256 watermark deduplication across repeated identical turn prompts + direct watermark inspection (NB3)
    const memCountBeforeDup = memsAfterSse.length;
    const cmtCountBeforeDup = daemon.commitmentStore.listCommitments({ spaceId: spA.id }).length;
    const wmRowsBefore = daemon.memoryStore
      .getDatabase()
      .prepare(`SELECT source_kind, source_id, last_content_hash FROM ingest_watermarks WHERE compartment_id = ?`)
      .all(spA.compartmentId) as Array<{ source_kind: string; source_id: string; last_content_hash: string }>;
    assert.ok(wmRowsBefore.length >= 2, "Expected ingest_watermarks rows for both JSON and SSE turns");
    const expectedJsonHash = crypto.createHash("sha256").update(jsonPrompt.split("。").filter(Boolean).map((s) => `${s}。`).join("\n"), "utf8").digest("hex");
    assert.ok(wmRowsBefore.some((r) => r.source_kind === "chat_turn" && r.source_id.startsWith("turn_") && r.last_content_hash === expectedJsonHash));

    const diagBeforeDup = getPostTurnDistillDiagnostics();
    const dupTurn = await api("/api/runtime/turn", {
      method: "POST",
      body: JSON.stringify({ spaceId: spA.id, conversationId: "conv_m2w2_1", prompt: jsonPrompt, stream: true }),
    });
    assert.equal(dupTurn.status, 200);
    await waitUntil(
      () => getPostTurnDistillDiagnostics().judgeSucceeded > diagBeforeDup.judgeSucceeded,
      3_000,
      "dupTurn post-turn judge completion",
    );
    await flushEventLoopTicks(4);
    assert.equal(listSpaceMemories(spA.id).length, memCountBeforeDup, "Repeated turn prompt MUST be deduplicated by ingest_watermarks");
    assert.equal(daemon.commitmentStore.listCommitments({ spaceId: spA.id }).length, cmtCountBeforeDup, "Repeated turn prompt MUST NOT duplicate proposed commitments");

    // 4. Low-entropy chitchat & ephemeral imperative commands skipped (0 new memories)
    const emptyBeforeChitchat = getPostTurnDistillDiagnostics().judgeEmpty;
    const chitchatTurn = await api("/api/runtime/turn", {
      method: "POST",
      body: JSON.stringify({ spaceId: spA.id, conversationId: "conv_m2w2_1", prompt: "收到，好的 👍" }),
    });
    assert.equal(chitchatTurn.status, 200);
    const imperativeTurn = await api("/api/runtime/turn", {
      method: "POST",
      body: JSON.stringify({ spaceId: spA.id, conversationId: "conv_m2w2_1", prompt: "Review chapter 1 pacing" }),
    });
    assert.equal(imperativeTurn.status, 200);
    await waitUntil(
      () => getPostTurnDistillDiagnostics().judgeEmpty >= emptyBeforeChitchat + 2,
      3_000,
      "chitchat and imperative turns must settle with empty judgment",
    );
    assert.equal(listSpaceMemories(spA.id).length, memCountBeforeDup);

    // 5. Secret text blocked (dynamic literal to satisfy Push Protection) — both HTTP gate & direct hook defense-in-depth
    const syntheticKey = ["sk", "proj", `M2W2SyntheticKey${"9876543210AbCdEf".repeat(2)}`].join("-");
    const secretTurn = await api("/api/runtime/turn", {
      method: "POST",
      body: JSON.stringify({ spaceId: spA.id, conversationId: "conv_m2w2_1", prompt: `记录接口密钥 ${syntheticKey} 预算 99 元` }),
    });
    assert.equal(secretTurn.status, 400);
    assert.equal((secretTurn.json as { error: string }).error, "SecretPasteBlocked");

    // Direct hook defense-in-depth: post-schedule TOCTOU (runBasis epoch flip + archive + ShredPending) & secret scan (NB3)
    const mockDeps = {
      store: daemon.store,
      memoryStore: daemon.memoryStore,
      commitmentStore: daemon.commitmentStore,
      postTurnMemoryJudge: m2w2SemanticJudge,
      kernel: daemon.kernel,
      scanner: daemon.scanner,
      getScannerForSpace: () => daemon.scanner,
      nowMs: () => Date.now(),
    } as unknown as DaemonRouterDeps;
    const humanAuth: DaemonAuthContext = { ok: true, principal: "human:owner", isHuman: true };
    const spToctou = daemon.store.createSpace(
      { name: "TOCTOU测试空间", description: "先调度后归档与升代", status: "active", mountedFolders: [], tags: ["toctou"] },
      daemon.kernel.getAuthorityEpoch(),
    );
    const liveBasis = captureRunBasis(mockDeps, spToctou);
    schedulePostTurnMemoryDistill(mockDeps, {
      spaceId: spToctou.id, compartmentId: spToctou.compartmentId, conversationId: "conv_toctou", turnId: "turn_toctou_flip",
      userPrompt: "实时升代竞态报价 199 元不应落记忆。", auth: humanAuth, speakerKind: "silan", runBasis: liveBasis,
    });
    // Mutate authority epoch synchronously BEFORE setImmediate executes -> validateRunBasis must abort!
    daemon.kernel.bumpAuthorityEpoch(true);

    schedulePostTurnMemoryDistill(mockDeps, {
      spaceId: spA.id, compartmentId: spA.compartmentId, conversationId: "conv_direct", turnId: "turn_sec_direct",
      userPrompt: `测试直调秘密拦截 ${syntheticKey} 报价 88 元`, auth: humanAuth, speakerKind: "silan",
    });
    schedulePostTurnMemoryDistill(mockDeps, {
      spaceId: spArchived.id, compartmentId: spArchived.compartmentId, conversationId: "conv_arch", turnId: "turn_arch_direct",
      userPrompt: "归档空间冷链报价 66 元不应落记忆", auth: humanAuth, speakerKind: "silan",
    });
    schedulePostTurnMemoryDistill(mockDeps, {
      spaceId: spShredPending.id, compartmentId: spShredPending.compartmentId, conversationId: "conv_shred", turnId: "turn_shred_direct",
      userPrompt: "待遗忘空间报价 55 元不应落记忆", auth: humanAuth, speakerKind: "silan",
    });
    await flushEventLoopTicks(4);
    assert.equal(listSpaceMemories(spToctou.id).length, 0, "Stale runBasis flipped before setImmediate MUST abort distill");
    assert.equal(listSpaceMemories(spA.id).length, memCountBeforeDup);
    assert.equal(listSpaceMemories(spArchived.id).length, 0);
    assert.equal(
      Number((daemon.memoryStore.getDatabase().prepare(`SELECT COUNT(*) AS c FROM memory_entries WHERE compartment_id = ?`).get(spShredPending.compartmentId) as { c: number }).c),
      0,
    );

    // 6. Archived (409) & ShredPending (410) HTTP /api/runtime/turn rejected cleanly
    assert.equal((await api("/api/runtime/turn", { method: "POST", body: JSON.stringify({ spaceId: spArchived.id, prompt: "归档测试 123 元" }) })).status, 409);
    assert.equal((await api("/api/runtime/turn", { method: "POST", body: JSON.stringify({ spaceId: spShredPending.id, prompt: "遗忘测试 456 元" }) })).status, 410);

    // 7. RT-R3-NB1: Unscoped POST /api/wiki/compile {} MUST return 410 when cmp_personal is ShredPending OR Shredded
    const persRec = await api("/api/compartments/cmp_personal/records", {
      method: "POST",
      body: JSON.stringify({ plaintext: "m2-w2 personal hold anchor" }),
    });
    assert.equal(persRec.status, 201);
    const persHold = await api("/api/holds", {
      method: "POST",
      body: JSON.stringify({ recordId: (persRec.json as { record: { id: string } }).record.id, holder: "audit:rt-r3-nb1" }),
    });
    assert.equal(persHold.status, 201);
    const holdId = (persHold.json as { holdId: string }).holdId;
    const shredPersPending = await api("/api/compartments/cmp_personal/shred", { method: "POST" });
    assert.ok(shredPersPending.status === 200 || shredPersPending.status === 202);

    const compilePendingEmpty = await api("/api/wiki/compile", { method: "POST", body: JSON.stringify({}) });
    assert.equal(compilePendingEmpty.status, 410, "RT-R3-NB1: POST /api/wiki/compile {} MUST return 410 while cmp_personal is ShredPending");
    assert.equal(getDailyWikiCompileSpendUsd(daemon.memoryStore.getDatabase()), 0, "410 compile MUST charge $0 spend");

    // Release hold -> cmp_personal becomes permanently Shredded; POST /api/wiki/compile {} MUST STILL return 410
    const releaseRes = await api(`/api/holds/${holdId}/release`, { method: "POST", body: JSON.stringify({}) });
    assert.equal(releaseRes.status, 200);
    const compileShreddedEmpty = await api("/api/wiki/compile", { method: "POST", body: JSON.stringify({}) });
    assert.equal(compileShreddedEmpty.status, 410, "RT-R3-NB1: POST /api/wiki/compile {} MUST return 410 after cmp_personal is permanently Shredded");
  } finally {
    await daemon.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 8. M2-W2 Red-Team R1 regressions: B1 (8,000-digit O(1) schedule), B2 (70-line bounded extraction + 0 self-conflicts),
  //    B3/QA-W2-NB1 (src:turn tag never becomes Wiki title & cross-turn clustering works), NB1 (65k prompt), NB2 (per-segment + shared commitments),
  //    NB3 (JSON + SSE shutdown races, non-human, @Bot, Mode A Shared Space)
  const hardTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "silan-m2-w2-rt-hardening-"));
  const agentToken = "tok_m2_w2_agent_nonhuman";
  let isoSpaceIdRef = "";
  const hardDaemon = await createDaemon({
    host: "127.0.0.1",
    port: 0,
    dataDir: hardTmpDir,
    authToken,
    postTurnMemoryJudge: m2w2SemanticJudge,
    disableExternalHarnesses: true,
    watchS2Assets: false,
    authenticator: (req) => {
      if (req.authorization === `Bearer ${authToken}`) return { ok: true, principal: "human:owner", isHuman: true };
      if (req.authorization === `Bearer ${agentToken}` && isoSpaceIdRef) {
        return { ok: true, principal: "agent:worker", isHuman: false, spaceId: isoSpaceIdRef };
      }
      return { ok: false };
    },
  });
  const hApi = async (urlPath: string, init: RequestInit = {}, token = authToken) => {
    const res = await fetch(`${hardDaemon.url}${urlPath}`, {
      ...init,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(init.headers ?? {}) },
    });
    const text = await res.text();
    let json: unknown = null;
    try { json = JSON.parse(text); } catch { /* SSE/raw */ }
    return { status: res.status, json, text };
  };
  const listHardMems = (spaceId: string) =>
    hardDaemon.memoryStore
      .getDatabase()
      .prepare(`SELECT id, title, content, tags_json, compartment_id FROM memory_entries WHERE space_id = ? AND is_head = 1`)
      .all(spaceId) as Array<{ id: string; title: string; content: string; tags_json: string; compartment_id: string }>;

  try {
    const spPrice = hardDaemon.store.createSpace(
      { name: "价目表与长文本测试", description: "B1/B2/NB1/NB2", status: "active", mountedFolders: [], tags: ["价目"] },
      hardDaemon.kernel.getAuthorityEpoch(),
    );
    const spWikiCluster = hardDaemon.store.createSpace(
      { name: "木材采购台账", description: "B3 跨回合聚类", status: "active", mountedFolders: [], tags: ["采购"] },
      hardDaemon.kernel.getAuthorityEpoch(),
    );
    const spShared = hardDaemon.store.createSpace(
      { name: "ModeA共享空间", description: "共享隔离", status: "active", mountedFolders: [], tags: ["共享"] },
      hardDaemon.kernel.getAuthorityEpoch(),
      { spaceKind: "shared" },
    );

    // B1: 8,000-digit numeric reference MUST schedule synchronously in < 10ms (O(1)) and never stall event loop
    const longDigits = `订单编号 ${"9".repeat(8000)} 无需记录`;
    const mockHardDeps = {
      store: hardDaemon.store,
      memoryStore: hardDaemon.memoryStore,
      commitmentStore: hardDaemon.commitmentStore,
      postTurnMemoryJudge: m2w2SemanticJudge,
      kernel: hardDaemon.kernel,
      scanner: hardDaemon.scanner,
      getScannerForSpace: () => hardDaemon.scanner,
      nowMs: () => Date.now(),
    } as unknown as DaemonRouterDeps;
    const tSched0 = performance.now();
    schedulePostTurnMemoryDistill(mockHardDeps, {
      spaceId: spPrice.id, compartmentId: spPrice.compartmentId, conversationId: "conv_b1", turnId: "turn_b1_digits",
      userPrompt: longDigits, auth: { ok: true, principal: "human:owner", isHuman: true }, speakerKind: "silan",
    });
    const schedMs = performance.now() - tSched0;
    assert.ok(schedMs < 10, `B1: schedulePostTurnMemoryDistill MUST be O(1) (< 10ms), got ${schedMs.toFixed(2)}ms`);

    // B2: 70-line retail price list MUST stay bounded (<= 6 facts) with 0 intra-turn self-conflicts
    const priceLines = Array.from({ length: 70 }, (_, i) => `品项${i + 1}：手工甜点配送报价 ${20 + i} 元/盒。`).join("\n");
    const tB2Start = performance.now();
    assert.equal((await hApi("/api/runtime/turn", { method: "POST", body: JSON.stringify({ spaceId: spPrice.id, prompt: priceLines }) })).status, 200);
    await waitUntil(() => {
      const wm = hardDaemon.memoryStore
        .getDatabase()
        .prepare(`SELECT COUNT(*) AS c FROM ingest_watermarks WHERE compartment_id = ?`)
        .get(spPrice.compartmentId) as { c: number };
      return wm.c >= 1;
    }, 3_000, "B2 70-line price list distill watermark");
    const b2Elapsed = performance.now() - tB2Start;
    const priceMems = listHardMems(spPrice.id);
    assert.ok(priceMems.length >= 1 && priceMems.length <= 6, `B2: 70-line price list must be bounded <= 6 facts, got ${priceMems.length}`);
    const priceConflicts = hardDaemon.memoryStore.listConflictCandidates({ spaceId: spPrice.id, status: "pending" });
    assert.equal(priceConflicts.length, 0, `B2: sibling lines in one price list MUST create 0 self-conflicts, got ${priceConflicts.length}`);
    assert.ok(b2Elapsed < 1000, `B2: bounded post-turn extraction must stay fast, got ${b2Elapsed.toFixed(0)}ms`);

    // NB1: 65,000-char prompt containing a durable preference at the end MUST distill (not silently dropped by 64k schema cap)
    const spLong = hardDaemon.store.createSpace(
      { name: "长文本偏好空间", description: "NB1", status: "active", mountedFolders: [], tags: ["长文"] },
      hardDaemon.kernel.getAuthorityEpoch(),
    );
    const longPrefPrompt = `${"Background reference note line.\n".repeat(2050)}I prefer oat milk for morning standups and budget is $250/month.`;
    assert.ok(longPrefPrompt.length > 64_000);
    assert.equal((await hApi("/api/runtime/turn", { method: "POST", body: JSON.stringify({ spaceId: spLong.id, prompt: longPrefPrompt }) })).status, 200);
    await waitUntil(() => listHardMems(spLong.id).length >= 1);
    assert.ok(listHardMems(spLong.id).some((m) => m.content.includes("oat milk")), "NB1: 65k+ prompt preference must distill cleanly");

    // NB2: Shared commitment cues work & pure questions + ephemeral commands are rejected per segment
    const spNb2 = hardDaemon.store.createSpace(
      { name: "语义信号过滤空间", description: "NB2", status: "active", mountedFolders: [], tags: ["信号"] },
      hardDaemon.kernel.getAuthorityEpoch(),
    );
    const emptyBeforeNb2 = getPostTurnDistillDiagnostics().judgeEmpty;
    assert.equal((await hApi("/api/runtime/turn", { method: "POST", body: JSON.stringify({ spaceId: spNb2.id, prompt: "What is the price of tea?\nReview chapter 1 pacing" }) })).status, 200);
    await waitUntil(
      () => getPostTurnDistillDiagnostics().judgeEmpty > emptyBeforeNb2,
      3_000,
      "NB2 empty judgment settlement",
    );
    assert.equal(listHardMems(spNb2.id).length, 0, "NB2: pure question + ephemeral command must yield 0 memories");

    assert.equal((await hApi("/api/runtime/turn", { method: "POST", body: JSON.stringify({ spaceId: spNb2.id, prompt: "等客户明天回复签收文件。周五前提交季度报告。" }) })).status, 200);
    await waitUntil(() => hardDaemon.commitmentStore.listCommitments({ spaceId: spNb2.id }).length >= 2);
    const nb2Cmts = hardDaemon.commitmentStore.listCommitments({ spaceId: spNb2.id });
    assert.ok(nb2Cmts.some((c) => c.direction === "owed_to_me"), "NB2: 等客户明天回复签收文件 must propose owed_to_me");
    assert.ok(nb2Cmts.some((c) => c.direction === "owed_by_me"), "NB2: 周五前提交季度报告 must propose owed_by_me");

    // B3 & QA-W2-NB1: Two separate turns on `桦木采购` MUST cluster into a Wiki page titled `桦木采购`, NEVER `turn:turn_...`
    assert.equal((await hApi("/api/runtime/turn", { method: "POST", body: JSON.stringify({ spaceId: spWikiCluster.id, prompt: "桦木采购：东北桦木当前报价 4200 元/立方米。" }) })).status, 200);
    assert.equal((await hApi("/api/runtime/turn", { method: "POST", body: JSON.stringify({ spaceId: spWikiCluster.id, prompt: "桦木采购：烘干含水率锁定在 10% 以下再入库。" }) })).status, 200);
    await waitUntil(() => listHardMems(spWikiCluster.id).length >= 2);
    for (const m of listHardMems(spWikiCluster.id)) {
      const tags = JSON.parse(m.tags_json) as string[];
      assert.ok(tags.every((t) => !t.startsWith("turn:")), `B3: internal turn tag must use src:turn: prefix, got ${tags.join(",")}`);
    }
    const wikiCompile = await hApi("/api/wiki/compile", { method: "POST", body: JSON.stringify({}) });
    assert.equal(wikiCompile.status, 200);
    const wikiPages = (await hApi("/api/wiki/pages")).json as { pages: Array<{ title: string }> };
    assert.ok(wikiPages.pages.some((p) => p.title.includes("桦木采购")), "B3/QA-W2-NB1: cross-turn memories must cluster under 桦木采购");
    assert.ok(wikiPages.pages.every((p) => !p.title.startsWith("turn:")), `B3: Wiki titles must NEVER be turn:<id>, got ${wikiPages.pages.map((p) => p.title).join(",")}`);

    // NB3: Non-human agent token, @Bot turn, and Mode A Shared Space isolation
    const spIso = hardDaemon.store.createSpace(
      { name: "主体隔离验证空间", description: "NB3", status: "active", mountedFolders: [], tags: ["隔离"] },
      hardDaemon.kernel.getAuthorityEpoch(),
    );
    isoSpaceIdRef = spIso.id;
    assert.equal((await hApi("/api/runtime/turn", { method: "POST", body: JSON.stringify({ spaceId: spIso.id, prompt: "非人类测试报价 500 元/件。" }) }, agentToken)).status, 200);
    const botCreate = await hApi("/api/bots", { method: "POST", body: JSON.stringify({ name: "隔离测试助理", handle: "iso_bot", personaPrompt: "测试", tags: [] }) });
    assert.equal(botCreate.status, 201);
    const isoBot = (botCreate.json as { bot: { id: string } }).bot;
    assert.equal((await hApi(`/api/spaces/${spIso.id}/bots`, { method: "POST", body: JSON.stringify({ botId: isoBot.id }) })).status, 201);
    assert.equal((await hApi("/api/runtime/turn", { method: "POST", body: JSON.stringify({ spaceId: spIso.id, prompt: "@iso_bot 报价 600 元/件。" }) })).status, 200);
    await flushEventLoopTicks(4);
    assert.equal(listHardMems(spIso.id).length, 0, "NB3: non-human and @Bot turns must not distill into space compartment");

    assert.equal((await hApi("/api/runtime/turn", { method: "POST", body: JSON.stringify({ spaceId: spShared.id, prompt: "共享门店原料预算锁定 8800 元。" }) })).status, 200);
    await waitUntil(() => listHardMems(spShared.id).length >= 1);
    const sharedMems = listHardMems(spShared.id);
    assert.ok(sharedMems.length >= 1, "NB3: Mode A Shared Space turn MUST store at least 1 distilled memory");
    assert.ok(sharedMems.every((m) => m.compartment_id === spShared.compartmentId));
    const personalMemSearch = await hApi("/api/memory/hybrid-search", { method: "POST", body: JSON.stringify({ query: "8800" }) });
    assert.equal(personalMemSearch.status, 200);
    assert.equal(personalMemSearch.text.includes("8800"), false, "NB3: Mode A distilled memory must never leak to personal search");

    // R2-B1 & R3-NB1: Populated Space (200 existing ~3KB memories) + 70-line price list MUST NOT stall a 1ms timer through watermark completion
    const spPop = hardDaemon.store.createSpace(
      { name: "满载记忆历史空间", description: "R2-B1 200条长记忆不阻塞事件循环", status: "active", mountedFolders: [], tags: ["性能"] },
      hardDaemon.kernel.getAuthorityEpoch(),
    );
    const fillerBody = "这是一段用于性能基线测试的历史归档背景文字，包含多种日常项目记录与常规操作说明。".repeat(80);
    const popNow = Date.now();
    const popDb = hardDaemon.memoryStore.getDatabase();
    const insPop = popDb.prepare(
      `INSERT INTO memory_entries(id, lineage_id, revision, is_head, compartment_id, scope, space_id, layer, title, content, valid_from, recorded_at, provenance, world_scope, evidence_quote, confidence, pinned, decay_score, lifecycle_state, tags_json)
       VALUES (?, ?, 1, 1, ?, 'space', ?, 'L2', ?, ?, ?, ?, 'inferred', 'real', ?, 0.8, 0, 1.0, 'active', '[]')`,
    );
    popDb.exec("BEGIN IMMEDIATE");
    for (let i = 0; i < 200; i++) {
      insPop.run(`mem_pop_${i}`, `lin_pop_${i}`, spPop.compartmentId, spPop.id, `历史记录${i}`, `${fillerBody} 编号${i}`, popNow - i * 1000, popNow - i * 1000, `引文${i}`);
    }
    popDb.exec("COMMIT");

    let maxLoopLagMs = 0;
    let lastTick = performance.now();
    const lagTimer = setInterval(() => {
      const nowTick = performance.now();
      const lag = nowTick - lastTick - 1;
      if (lag > maxLoopLagMs) maxLoopLagMs = lag;
      lastTick = nowTick;
    }, 1);
    try {
      const tPop0 = performance.now();
      assert.equal((await hApi("/api/runtime/turn", { method: "POST", body: JSON.stringify({ spaceId: spPop.id, prompt: priceLines }) })).status, 200);
      await waitUntil(() => {
        const wm = popDb.prepare(`SELECT COUNT(*) AS c FROM ingest_watermarks WHERE compartment_id = ?`).get(spPop.compartmentId) as { c: number };
        return wm.c >= 1 && listHardMems(spPop.id).length >= 206;
      });
      const popTotalMs = performance.now() - tPop0;
      assert.equal(listHardMems(spPop.id).length, 206, "R2-B1/R3-NB1: populated-space turn must finish all 6 facts + watermark");
      assert.ok(popTotalMs < 800, `R2-B1: populated-space post-turn distill should complete quickly (<800ms), got ${popTotalMs.toFixed(1)}ms`);
      assert.ok(maxLoopLagMs < 150, `R2-B1: populated-space post-turn distill must not stall 1ms event-loop timer (maxLag=${maxLoopLagMs.toFixed(1)}ms)`);
    } finally {
      clearInterval(lagTimer);
    }

    // R2-B2 & R3-B3: Manual POST /api/memory/distill keeps full b569b03 compatibility (all 25 facts + commitment, >900-char conflict, 5 prior conflicts uncapped)
    const spManual = hardDaemon.store.createSpace(
      { name: "手动提炼空间", description: "R2-B2/R3-B3 保持手动提炼完整无截断", status: "active", mountedFolders: [], tags: ["手动"] },
      hardDaemon.kernel.getAuthorityEpoch(),
    );
    const manualLines = [
      ...Array.from({ length: 24 }, (_, i) => `观察项${i + 1}：手工批次${i + 1}合格率 ${90 + (i % 9)}%。`),
      "周五前提交季度报告。",
    ].join("\n");
    const manualRes = await hApi("/api/memory/distill", {
      method: "POST",
      body: JSON.stringify({
        spaceId: spManual.id,
        items: [{ sourceKind: "daily_note", sourceId: "note_25_obs", compartmentId: spManual.compartmentId, spaceId: spManual.id, text: manualLines }],
      }),
    });
    assert.equal(manualRes.status, 200);
    const manualBody = (manualRes.json as { result: { createdMemoryIds: string[]; proposedCommitments: unknown[] } }).result;
    assert.equal(manualBody.createdMemoryIds.length, 25, `R2-B2: manual distill must preserve all 25 facts, got ${manualBody.createdMemoryIds.length}`);
    assert.equal(manualBody.proposedCommitments.length, 1, "R2-B2: manual distill must preserve 25th-line commitment");

    // R3-B3(a) & R4-NB1: Manual price change after >900 characters in a SINGLE uninterrupted segment must still detect 1 conflict
    const spManualLong = hardDaemon.store.createSpace(
      { name: "手动长文冲突空间", description: "R3-B3a", status: "active", mountedFolders: [], tags: ["长文冲突"] },
      hardDaemon.kernel.getAuthorityEpoch(),
    );
    const longPreamble = "这是一段用于记录供应商历史沟通细节的背景说明文字，".repeat(42);
    assert.ok(longPreamble.length > 900 && !/[。！？!?\n]/.test(longPreamble), "R4-NB1: preamble must be uninterrupted single segment");
    assert.equal((await hApi("/api/memory/distill", {
      method: "POST",
      body: JSON.stringify({
        spaceId: spManualLong.id,
        items: [{ sourceKind: "daily_note", sourceId: "long_v1", compartmentId: spManualLong.compartmentId, spaceId: spManualLong.id, title: "胡桃木报价", text: `${longPreamble}胡桃木单价 68 元/块` }],
      }),
    })).status, 200);
    const persistedLongManual = listHardMems(spManualLong.id);
    assert.equal(persistedLongManual.length, 1);
    assert.ok(persistedLongManual[0]!.content.indexOf("68") > 900, "R4-NB1: persisted manual price offset must exceed 900 chars");
    const longConflictRes = await hApi("/api/memory/distill", {
      method: "POST",
      body: JSON.stringify({
        spaceId: spManualLong.id,
        items: [{ sourceKind: "daily_note", sourceId: "long_v2", compartmentId: spManualLong.compartmentId, spaceId: spManualLong.id, title: "胡桃木报价", text: `${longPreamble}胡桃木单价 92 元/块` }],
      }),
    });
    assert.equal(longConflictRes.status, 200);
    assert.equal(
      (longConflictRes.json as { result: { conflictCandidateIds: string[] } }).result.conflictCandidateIds.length,
      1,
      "R3-B3: manual price change after >900 chars must detect 1 conflict",
    );

    // R3-B3(b): Manual price change against 5 prior prices must detect all 5 conflicts (no unconditional 4-conflict ceiling)
    const spManualFive = hardDaemon.store.createSpace(
      { name: "手动五冲突空间", description: "R3-B3b", status: "active", mountedFolders: [], tags: ["五冲突"] },
      hardDaemon.kernel.getAuthorityEpoch(),
    );
    for (let pi = 0; pi < 5; pi++) {
      assert.equal((await hApi("/api/memory/distill", {
        method: "POST",
        body: JSON.stringify({
          spaceId: spManualFive.id,
          items: [{ sourceKind: "daily_note", sourceId: `five_p_${pi}`, compartmentId: spManualFive.compartmentId, spaceId: spManualFive.id, title: "樱桃木报价", text: `樱桃木单价 ${51 + pi} 元/块` }],
        }),
      })).status, 200);
    }
    const fiveConflictRes = await hApi("/api/memory/distill", {
      method: "POST",
      body: JSON.stringify({
        spaceId: spManualFive.id,
        items: [{ sourceKind: "daily_note", sourceId: "five_p_new", compartmentId: spManualFive.compartmentId, spaceId: spManualFive.id, title: "樱桃木报价", text: "樱桃木单价 99 元/块" }],
      }),
    });
    assert.equal(fiveConflictRes.status, 200);
    assert.equal(
      (fiveConflictRes.json as { result: { conflictCandidateIds: string[] } }).result.conflictCandidateIds.length,
      5,
      "R3-B3: manual price change against 5 prior prices must detect all 5 conflicts",
    );

    // R3-B3(c) & R4-NB1: Post-turn price change after >480 characters in a SINGLE uninterrupted segment must still detect conflict
    const spPostLongConflict = hardDaemon.store.createSpace(
      { name: "回合长文冲突空间", description: "R3-B3c", status: "active", mountedFolders: [], tags: ["回合冲突"] },
      hardDaemon.kernel.getAuthorityEpoch(),
    );
    const pad520 = "门店日常盘点与仓库整理记录背景信息摘要，".repeat(28);
    assert.ok(pad520.length > 500 && !/[。！？!?\n]/.test(pad520), "R4-NB1: post-turn preamble must be uninterrupted single segment");
    assert.equal((await hApi("/api/runtime/turn", { method: "POST", body: JSON.stringify({ spaceId: spPostLongConflict.id, prompt: `${pad520}松木板材单价 68 元/张` }) })).status, 200);
    await waitUntil(() => listHardMems(spPostLongConflict.id).length >= 1);
    const persistedPostLong = listHardMems(spPostLongConflict.id);
    assert.equal(persistedPostLong.length, 1);
    assert.ok(persistedPostLong[0]!.content.indexOf("68") > 480, "R4-NB1: persisted post-turn price offset must exceed 480 chars");
    assert.equal((await hApi("/api/runtime/turn", { method: "POST", body: JSON.stringify({ spaceId: spPostLongConflict.id, prompt: `${pad520}松木板材单价改为 92 元/张` }) })).status, 200);
    await waitUntil(() => {
      const c = popDb.prepare(`SELECT COUNT(*) AS c FROM memory_conflict_candidates WHERE compartment_id = ? AND status = 'pending'`).get(spPostLongConflict.compartmentId) as { c: number };
      return c.c >= 1;
    });
    const postLongConflicts = popDb
      .prepare(`SELECT COUNT(*) AS c FROM memory_conflict_candidates WHERE compartment_id = ? AND status = 'pending'`)
      .get(spPostLongConflict.compartmentId) as { c: number };
    assert.ok(postLongConflicts.c >= 1, "R3-B3: post-turn price change after >480 chars must detect conflict");

    // R4-B4: Leading decimal prices (12.50 USD / 19.50 USD) MUST NOT be stripped by bullet-prefix regex
    const spDecPrice = hardDaemon.store.createSpace(
      { name: "小数报价保真空间", description: "R4-B4", status: "active", mountedFolders: [], tags: ["小数报价"] },
      hardDaemon.kernel.getAuthorityEpoch(),
    );
    assert.equal((await hApi("/api/runtime/turn", { method: "POST", body: JSON.stringify({ spaceId: spDecPrice.id, prompt: "12.50 USD per box for maple planks." }) })).status, 200);
    await waitUntil(() => listHardMems(spDecPrice.id).length >= 1);
    assert.equal((await hApi("/api/runtime/turn", { method: "POST", body: JSON.stringify({ spaceId: spDecPrice.id, prompt: "19.50 USD per box for maple planks." }) })).status, 200);
    await waitUntil(() => listHardMems(spDecPrice.id).length >= 2);
    const decMems = listHardMems(spDecPrice.id);
    assert.equal(decMems.length, 2, "R4-B4: 12.50 USD and 19.50 USD must stay distinct facts");
    assert.ok(decMems.some((m) => m.content.includes("12.50 USD")), "R4-B4: 12.50 USD must not be corrupted to 50 USD");
    assert.ok(decMems.some((m) => m.content.includes("19.50 USD")), "R4-B4: 19.50 USD must not be corrupted to 50 USD");
    const decConflicts = popDb
      .prepare(`SELECT COUNT(*) AS c FROM memory_conflict_candidates WHERE compartment_id = ? AND status = 'pending'`)
      .get(spDecPrice.compartmentId) as { c: number };
    assert.equal(decConflicts.c, 1, "R4-B4: 12.50 USD vs 19.50 USD must produce 1 conflict candidate");

    // R4-B3: Idle daemon (ZERO polling timer / ZERO setInterval) MUST complete populated-space yields promptly
    const spIdle = hardDaemon.store.createSpace(
      { name: "空闲守护进程推进空间", description: "R4-B3", status: "active", mountedFolders: [], tags: ["空闲推进"] },
      hardDaemon.kernel.getAuthorityEpoch(),
    );
    popDb.exec("BEGIN IMMEDIATE");
    for (let i = 0; i < 200; i++) {
      insPop.run(`mem_idle_${i}`, `lin_idle_${i}`, spIdle.compartmentId, spIdle.id, `空闲历史${i}`, `${fillerBody} 空闲${i}`, popNow - i * 1000, popNow - i * 1000, `空闲引文${i}`);
    }
    popDb.exec("COMMIT");
    assert.equal((await hApi("/api/runtime/turn", { method: "POST", body: JSON.stringify({ spaceId: spIdle.id, prompt: priceLines }) })).status, 200);
    // Single passive wait — NO setInterval or short polling loop prodding libuv!
    await new Promise((r) => setTimeout(r, 700));
    const idleWm = popDb.prepare(`SELECT COUNT(*) AS c FROM ingest_watermarks WHERE compartment_id = ?`).get(spIdle.compartmentId) as { c: number };
    assert.equal(listHardMems(spIdle.id).length, 206, "R4-B3: idle daemon must finish all 6 facts without polling timer");
    assert.equal(idleWm.c, 1, "R4-B3: idle daemon must write watermark without polling timer");

    // R4-B2: Partial failure (3 concurrent turns with fault on 3rd insert) & archive-wake replay MUST recover with exact 6 unique facts and 0 spurious conflicts
    const spFault = hardDaemon.store.createSpace(
      { name: "部分失败幂等恢复空间", description: "R4-B2a", status: "active", mountedFolders: [], tags: ["恢复"] },
      hardDaemon.kernel.getAuthorityEpoch(),
    );
    const faultPrompt = [
      "红松报价：当前 111 元/张。",
      "白橡报价：当前 222 元/张。",
      "黑胡桃报价：当前 333 元/张。",
      "水曲柳报价：当前 444 元/张。",
      "柚木报价：当前 555 元/张。",
      "我来跟进明天核对全部板材报价 666 元。",
    ].join("\n");
    const origFaultUpsert = hardDaemon.memoryStore.upsertEntry.bind(hardDaemon.memoryStore);
    let faultCalls = 0;
    let injectedFault = false;
    hardDaemon.memoryStore.upsertEntry = ((entryInput) => {
      if (entryInput.spaceId === spFault.id) {
        faultCalls += 1;
        if (faultCalls === 3 && !injectedFault) {
          injectedFault = true;
          throw new Error("SQLITE_BUSY: synthetic transient write fault");
        }
      }
      return origFaultUpsert(entryInput);
    }) as typeof hardDaemon.memoryStore.upsertEntry;
    try {
      const succeededBeforeFault = getPostTurnDistillDiagnostics().judgeSucceeded;
      const faultRes = await Promise.all([
        hApi("/api/runtime/turn", { method: "POST", body: JSON.stringify({ spaceId: spFault.id, prompt: faultPrompt }) }),
        hApi("/api/runtime/turn", { method: "POST", body: JSON.stringify({ spaceId: spFault.id, prompt: faultPrompt }) }),
        hApi("/api/runtime/turn", { method: "POST", body: JSON.stringify({ spaceId: spFault.id, prompt: faultPrompt }) }),
      ]);
      assert.ok(faultRes.every((r) => r.status === 200));
      await waitUntil(() => {
        const wm = popDb.prepare(`SELECT COUNT(*) AS c FROM ingest_watermarks WHERE compartment_id = ?`).get(spFault.compartmentId) as { c: number };
        return wm.c >= 1 && getPostTurnDistillDiagnostics().judgeSucceeded >= succeededBeforeFault + 3;
      }, 3_000, "R4-B2a fault recovery watermark + all 3 concurrent judges");
      await flushEventLoopTicks(4);
      assert.equal(injectedFault, true);
      assert.equal(listHardMems(spFault.id).length, 6, `R4-B2a: fault recovery must yield exact 6 unique facts, got ${listHardMems(spFault.id).length}`);
      const faultConflicts = popDb.prepare(`SELECT COUNT(*) AS c FROM memory_conflict_candidates WHERE compartment_id = ?`).get(spFault.compartmentId) as { c: number };
      assert.equal(faultConflicts.c, 0, `R4-B2a: fault recovery must yield 0 spurious conflicts, got ${faultConflicts.c}`);
      assert.equal(hardDaemon.commitmentStore.listCommitments({ spaceId: spFault.id }).length, 1, "R4-B2a: fault recovery must yield 1 commitment");
    } finally {
      hardDaemon.memoryStore.upsertEntry = origFaultUpsert;
    }

    // R4-B1: Queued manual POST /api/memory/distill waiting behind in-flight turn MUST abort with 409/410 when archived or ShredPending
    for (const qMode of ["archive", "shred_pending"] as const) {
      const spQ = hardDaemon.store.createSpace(
        { name: `排队手动止写空间_${qMode}`, description: "R4-B1", status: "active", mountedFolders: [], tags: ["排队"] },
        hardDaemon.kernel.getAuthorityEpoch(),
      );
      let qHeldRecId: string | null = null;
      if (qMode === "shred_pending") {
        const r = await hApi(`/api/compartments/${spQ.compartmentId}/records`, { method: "POST", body: JSON.stringify({ plaintext: "R4-B1 hold anchor" }) });
        assert.equal(r.status, 201);
        qHeldRecId = (r.json as { record: { id: string } }).record.id;
        assert.equal((await hApi("/api/holds", { method: "POST", body: JSON.stringify({ recordId: qHeldRecId, holder: "r4-b1" }) })).status, 201);
      }
      const qPrompt = [
        "黄铜报价：当前 71 元/件。",
        "白钢报价：当前 82 元/件。",
        "锌合金报价：当前 93 元/件。",
        "钛合金报价：当前 104 元/件。",
        "紫铜报价：当前 115 元/件。",
        "我来跟进明天确认金属配件报价 126 元。",
      ].join("\n");
      const qSourceId = `turn_${crypto.createHash("sha256").update(qPrompt, "utf8").digest("hex").slice(0, 16)}`;
      const origQUpsert = hardDaemon.memoryStore.upsertEntry.bind(hardDaemon.memoryStore);
      let qCount = 0;
      let queuedManualPromise: Promise<{ status: number; text: string; json: unknown }> | null = null;
      hardDaemon.memoryStore.upsertEntry = ((entryInput) => {
        const res = origQUpsert(entryInput);
        if (entryInput.spaceId === spQ.id) {
          qCount += 1;
          if (qCount === 1 && !queuedManualPromise) {
            // Queue manual distill on the SAME sourceId while post-turn holds the lock!
            queuedManualPromise = hApi("/api/memory/distill", {
              method: "POST",
              body: JSON.stringify({
                spaceId: spQ.id,
                items: [{ sourceKind: "chat_turn", sourceId: qSourceId, compartmentId: spQ.compartmentId, spaceId: spQ.id, text: qPrompt }],
              }),
            });
          } else if (qCount === 3) {
            if (qMode === "archive") {
              hardDaemon.memoryStore.archiveCompartmentMemories(spQ.compartmentId);
              hardDaemon.store.bots.archiveSpace(spQ.id, hardDaemon.kernel.getAuthorityEpoch(), "r4-b1");
            } else if (qHeldRecId) {
              hardDaemon.store.markPendingShredCompartment(spQ.compartmentId, spQ.id, [qHeldRecId]);
              hardDaemon.kernel.shredRecord(qHeldRecId);
            }
          }
        }
        return res;
      }) as typeof hardDaemon.memoryStore.upsertEntry;
      try {
        assert.equal((await hApi("/api/runtime/turn", { method: "POST", body: JSON.stringify({ spaceId: spQ.id, prompt: qPrompt }) })).status, 200);
        await waitUntil(() => queuedManualPromise !== null);
        const manualQueuedRes = await queuedManualPromise!;
        assert.equal(manualQueuedRes.status, qMode === "archive" ? 409 : 410, `R4-B1 (${qMode}): queued manual distill must reject with ${qMode === "archive" ? 409 : 410}, got ${manualQueuedRes.status}`);
        const activeAfterQ = popDb
          .prepare(`SELECT COUNT(*) AS c FROM memory_entries WHERE space_id = ? AND lifecycle_state = 'active'`)
          .get(spQ.id) as { c: number };
        if (qMode === "archive") {
          assert.equal(activeAfterQ.c, 0, "R4-B1 (archive): queued manual distill must write 0 new active facts");
        } else {
          assert.equal(listHardMems(spQ.id).length, 3, "R4-B1 (shred_pending): queued manual distill must write 0 additional facts");
        }
        assert.equal(hardDaemon.commitmentStore.listCommitments({ spaceId: spQ.id }).length, 0, `R4-B1 (${qMode}): 0 commitments may be written`);
        const qWm = popDb.prepare(`SELECT COUNT(*) AS c FROM ingest_watermarks WHERE compartment_id = ?`).get(spQ.compartmentId) as { c: number };
        assert.equal(qWm.c, 0, `R4-B1 (${qMode}): 0 watermarks may be written`);
      } finally {
        hardDaemon.memoryStore.upsertEntry = origQUpsert;
      }
    }

    // R3-B2: Concurrent identical 6-fact HTTP turns MUST coalesce via in-flight source lock (exact 6 memories, 0 conflicts, 1 watermark)
    const spConcurrent = hardDaemon.store.createSpace(
      { name: "并发同内容去重空间", description: "R3-B2", status: "active", mountedFolders: [], tags: ["并发"] },
      hardDaemon.kernel.getAuthorityEpoch(),
    );
    const sixFactPrompt = [
      "松木报价：当前 41 元/张。",
      "玻璃报价：当前 52 元/片。",
      "油漆报价：当前 63 元/桶。",
      "胶水报价：当前 74 元/瓶。",
      "铰链报价：当前 85 元/副。",
      "拉手报价：当前 96 元/套。",
    ].join("\n");
    const succeededBeforeConc = getPostTurnDistillDiagnostics().judgeSucceeded;
    const [concA, concB] = await Promise.all([
      hApi("/api/runtime/turn", { method: "POST", body: JSON.stringify({ spaceId: spConcurrent.id, prompt: sixFactPrompt }) }),
      hApi("/api/runtime/turn", { method: "POST", body: JSON.stringify({ spaceId: spConcurrent.id, prompt: sixFactPrompt }) }),
    ]);
    assert.equal(concA.status, 200);
    assert.equal(concB.status, 200);
    await waitUntil(() => {
      const wm = popDb.prepare(`SELECT COUNT(*) AS c FROM ingest_watermarks WHERE compartment_id = ?`).get(spConcurrent.compartmentId) as { c: number };
      return wm.c >= 1 && getPostTurnDistillDiagnostics().judgeSucceeded >= succeededBeforeConc + 2;
    }, 3_000, "R3-B2 concurrent turns watermark + both judges");
    await flushEventLoopTicks(4);
    assert.equal(listHardMems(spConcurrent.id).length, 6, `R3-B2: concurrent identical turns must write exactly 6 facts, got ${listHardMems(spConcurrent.id).length}`);
    const concConflicts = popDb
      .prepare(`SELECT COUNT(*) AS c FROM memory_conflict_candidates WHERE compartment_id = ?`)
      .get(spConcurrent.compartmentId) as { c: number };
    assert.equal(concConflicts.c, 0, `R3-B2: concurrent identical turns must create 0 spurious conflicts, got ${concConflicts.c}`);
    const concWms = popDb
      .prepare(`SELECT COUNT(*) AS c FROM ingest_watermarks WHERE compartment_id = ?`)
      .get(spConcurrent.compartmentId) as { c: number };
    assert.equal(concWms.c, 1, "R3-B2: concurrent identical turns must write 1 watermark");

    // R3-B1: Mid-yield archive and Hold-gated ShredPending MUST halt remaining facts, commitments, and watermark writes
    for (const mode of ["archive", "shred_pending"] as const) {
      const spMid = hardDaemon.store.createSpace(
        { name: `中断验证空间_${mode}`, description: "R3-B1", status: "active", mountedFolders: [], tags: ["中断"] },
        hardDaemon.kernel.getAuthorityEpoch(),
      );
      let heldRecordId: string | null = null;
      if (mode === "shred_pending") {
        const recRes = await hApi(`/api/compartments/${spMid.compartmentId}/records`, {
          method: "POST",
          body: JSON.stringify({ plaintext: "R3-B1 legal-hold anchor record" }),
        });
        assert.equal(recRes.status, 201);
        heldRecordId = (recRes.json as { record: { id: string } }).record.id;
        const holdRes = await hApi("/api/holds", {
          method: "POST",
          body: JSON.stringify({ recordId: heldRecordId, holder: "r3-b1-qa" }),
        });
        assert.equal(holdRes.status, 201);
      }
      const midPrompt = [
        "钢板报价：当前 101 元/张。",
        "铝材报价：当前 202 元/根。",
        "铜线报价：当前 303 元/卷。",
        "螺丝报价：当前 404 元/盒。",
        "垫片报价：当前 505 元/袋。",
        "我来跟进明天确认全部五金清单报价 606 元。",
      ].join("\n");
      const origUpsert = hardDaemon.memoryStore.upsertEntry.bind(hardDaemon.memoryStore);
      let persistedForMid = 0;
      let triggeredCut = false;
      hardDaemon.memoryStore.upsertEntry = ((entryInput) => {
        const res = origUpsert(entryInput);
        if (entryInput.spaceId === spMid.id) {
          persistedForMid += 1;
          if (persistedForMid === 2 && !triggeredCut) {
            triggeredCut = true;
            if (mode === "archive") {
              hardDaemon.store.bots.archiveSpace(spMid.id, hardDaemon.kernel.getAuthorityEpoch(), "r3-b1");
            } else if (heldRecordId) {
              hardDaemon.store.markPendingShredCompartment(spMid.compartmentId, spMid.id, [heldRecordId]);
              hardDaemon.kernel.shredRecord(heldRecordId);
            }
          }
        }
        return res;
      }) as typeof hardDaemon.memoryStore.upsertEntry;
      try {
        assert.equal((await hApi("/api/runtime/turn", { method: "POST", body: JSON.stringify({ spaceId: spMid.id, prompt: midPrompt }) })).status, 200);
        await waitUntil(() => triggeredCut, 3_000, `R3-B1 (${mode}) triggeredCut`);
        await flushEventLoopTicks(6);
        assert.equal(listHardMems(spMid.id).length, 2, `R3-B1 (${mode}): distillation must stop at 2 facts after mid-yield ${mode}, got ${listHardMems(spMid.id).length}`);
        assert.equal(hardDaemon.commitmentStore.listCommitments({ spaceId: spMid.id }).length, 0, `R3-B1 (${mode}): 0 commitments may be written after mid-yield ${mode}`);
        const midWm = popDb.prepare(`SELECT COUNT(*) AS c FROM ingest_watermarks WHERE compartment_id = ?`).get(spMid.compartmentId) as { c: number };
        assert.equal(midWm.c, 0, `R3-B1 (${mode}): 0 watermarks may be written after mid-yield ${mode}`);
        if (mode === "archive") {
          // R4-B2b: Wake space and replay identical turn -> must complete to exact 6 unique facts, 0 conflicts, 1 commitment, 1 watermark!
          hardDaemon.memoryStore.archiveCompartmentMemories(spMid.compartmentId);
          hardDaemon.memoryStore.wakeCompartmentMemories(spMid.compartmentId);
          hardDaemon.store.bots.wakeSpace(spMid.id, hardDaemon.kernel.getAuthorityEpoch(), "r4-b2b");
          hardDaemon.memoryStore.upsertEntry = origUpsert;
          assert.equal((await hApi("/api/runtime/turn", { method: "POST", body: JSON.stringify({ spaceId: spMid.id, prompt: midPrompt }) })).status, 200);
          await waitUntil(() => {
            const wm = popDb.prepare(`SELECT COUNT(*) AS c FROM ingest_watermarks WHERE compartment_id = ?`).get(spMid.compartmentId) as { c: number };
            return wm.c >= 1;
          });
          assert.equal(listHardMems(spMid.id).length, 6, `R4-B2b: wake+replay must yield exact 6 unique facts, got ${listHardMems(spMid.id).length}`);
          const wakeConflicts = popDb.prepare(`SELECT COUNT(*) AS c FROM memory_conflict_candidates WHERE compartment_id = ?`).get(spMid.compartmentId) as { c: number };
          assert.equal(wakeConflicts.c, 0, `R4-B2b: wake+replay must yield 0 spurious conflicts, got ${wakeConflicts.c}`);
          assert.equal(hardDaemon.commitmentStore.listCommitments({ spaceId: spMid.id }).length, 1, "R4-B2b: wake+replay must yield 1 commitment");
        }
      } finally {
        hardDaemon.memoryStore.upsertEntry = origUpsert;
      }
    }

    // R2-NB1: Preference at the tail of a 1,952-char segment MUST NOT be chopped off by 1,500-char head truncation
    const spSegTail = hardDaemon.store.createSpace(
      { name: "长段尾部偏好空间", description: "R2-NB1", status: "active", mountedFolders: [], tags: ["尾部"] },
      hardDaemon.kernel.getAuthorityEpoch(),
    );
    const tailSegPrompt = `${"background narrative context ".repeat(65)}I prefer single-origin washed Ethiopian beans`;
    assert.ok(tailSegPrompt.length > 1800 && tailSegPrompt.length < 2200);
    assert.equal((await hApi("/api/runtime/turn", { method: "POST", body: JSON.stringify({ spaceId: spSegTail.id, prompt: tailSegPrompt }) })).status, 200);
    await waitUntil(() => listHardMems(spSegTail.id).length >= 1);
    assert.ok(listHardMems(spSegTail.id).some((m) => m.content.includes("washed Ethiopian beans")), "R2-NB1: tail preference in >1500-char segment must be preserved");

    // R2-NB2: Semicolon commitment burst in a single post-turn MUST be bounded <= 6 proposed commitments
    const spCmtBurst = hardDaemon.store.createSpace(
      { name: "承诺限流空间", description: "R2-NB2", status: "active", mountedFolders: [], tags: ["承诺"] },
      hardDaemon.kernel.getAuthorityEpoch(),
    );
    const cmtBurstPrompt = Array.from({ length: 40 }, (_, i) => `我来跟进确认物料清单第${i + 1}号`).join("；");
    assert.equal((await hApi("/api/runtime/turn", { method: "POST", body: JSON.stringify({ spaceId: spCmtBurst.id, prompt: cmtBurstPrompt }) })).status, 200);
    await waitUntil(() => {
      const wm = popDb.prepare(`SELECT COUNT(*) AS c FROM ingest_watermarks WHERE compartment_id = ?`).get(spCmtBurst.compartmentId) as { c: number };
      return wm.c >= 1;
    }, 3_000, "R2-NB2 commitment burst watermark");
    const burstCmts = hardDaemon.commitmentStore.listCommitments({ spaceId: spCmtBurst.id });
    assert.ok(burstCmts.length >= 1 && burstCmts.length <= 6, `R2-NB2: post-turn commitments must be bounded <= 6, got ${burstCmts.length}`);
  } finally {
    await hardDaemon.close();
    fs.rmSync(hardTmpDir, { recursive: true, force: true });
  }

  // 9. Mid-yield & immediate daemon.close() race safety for BOTH JSON AND SSE (`stream: true`) multi-fact turns (0 unhandled rejections, 0 unexpected errors)
  const multiFactClosePrompt = [
    "快速关闭竞态测试一：纸箱报价 39 元/箱。",
    "快速关闭竞态测试二：胶带报价 19 元/卷。",
    "快速关闭竞态测试三：气泡膜报价 29 元/捆。",
    "快速关闭竞态测试四：标签纸报价 49 元/盒。",
    "快速关闭竞态测试五：托盘报价 89 元/个。",
    "我来跟进明天确认全部包装耗材样品报价 99 元。",
  ].join("\n");
  for (const useStream of [false, true]) {
    const closeTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `silan-m2-w2-close-${useStream ? "sse" : "json"}-`));
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
    process.on("unhandledRejection", onUnhandled);
    const diagBefore = getPostTurnDistillDiagnostics();
    const closeDaemon = await createDaemon({
      host: "127.0.0.1",
      port: 0,
      dataDir: closeTmpDir,
      authToken,
      postTurnMemoryJudge: m2w2SemanticJudge,
      disableExternalHarnesses: true,
      watchS2Assets: false,
    });
    try {
      const spRace = closeDaemon.store.createSpace(
        { name: "关闭竞态空间", description: "验证多事实中断与立即关闭", status: "active", mountedFolders: [], tags: ["竞态"] },
        closeDaemon.kernel.getAuthorityEpoch(),
      );
      const origCloseUpsert = closeDaemon.memoryStore.upsertEntry.bind(closeDaemon.memoryStore);
      let closePromise: Promise<void> | null = null;
      closeDaemon.memoryStore.upsertEntry = ((entryInput) => {
        const res = origCloseUpsert(entryInput);
        if (!closePromise && entryInput.spaceId === spRace.id) {
          closePromise = closeDaemon.close();
        }
        return res;
      }) as typeof closeDaemon.memoryStore.upsertEntry;
      const raceRes = await fetch(`${closeDaemon.url}/api/runtime/turn`, {
        method: "POST",
        headers: { Authorization: `Bearer ${authToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ spaceId: spRace.id, prompt: multiFactClosePrompt, stream: useStream }),
      });
      assert.equal(raceRes.status, 200);
      await raceRes.text();
      await waitUntil(() => closePromise !== null, 3_000, "mid-yield closePromise trigger");
      await (closePromise ?? closeDaemon.close());
      await flushEventLoopTicks(6);
      assert.equal(unhandled.length, 0, `mid-yield daemon.close() (${useStream ? "SSE" : "JSON"}) MUST produce 0 unhandled rejections`);
      assert.equal(getPostTurnDistillDiagnostics().failedUnexpected, diagBefore.failedUnexpected, "Mid-yield shutdown race must never record unexpected failure");
    } finally {
      process.off("unhandledRejection", onUnhandled);
      await closeDaemon.close().catch(() => {});
      fs.rmSync(closeTmpDir, { recursive: true, force: true });
    }
  }
});
