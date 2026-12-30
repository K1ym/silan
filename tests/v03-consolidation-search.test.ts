import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  CommitmentStore,
  DeliberationSearchStore,
  executeGlobalSearch,
} from "../packages/cognition/src/index.ts";
import {
  ConsolidationBatchError,
  deleteMemoryLineageInDb,
  insertProvenanceEdgesInTx,
  listVisibleMemoriesPaginatedInDb,
  MemoryProjectionStore,
  type UpsertMemoryEntryInput,
} from "../packages/memory/src/index.ts";
import { NoteStore } from "../packages/notes/src/index.ts";

const T0 = 1_765_984_800_000;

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

test("CONS-1: Enforces maxItemsPerRun, maxCostUsd, and hard dailyCostCapUsd across runs", () => {
  let now = T0;
  const store = new MemoryProjectionStore({ nowMs: () => now });
  try {
    for (let i = 1; i <= 5; i++) {
      store.upsertEntry({
        id: `mem_long_${i}`,
        compartmentId: "cmp_a",
        scope: "space",
        spaceId: "spc_a",
        layer: "L2",
        title: `Long Research Note ${i}`,
        content: `Detailed architecture experiment ${i} measured throughput at ${i * 100} ops/s. `.repeat(8),
        provenance: "verified",
        evidenceQuote: `Experiment log #${i}`,
        confidence: 0.9,
      });
    }

    // Run 1: item cap stops at 2 items
    const r1 = store.runIdleConsolidation({
      compartmentId: "cmp_a",
      budget: {
        maxCostUsd: 0.1,
        dailyCostCapUsd: 0.03,
        maxItemsPerRun: 2,
        costPerItemUsd: 0.01,
        summaryMinLength: 200,
        nearDuplicateThreshold: 0.75,
      },
    });
    assert.equal(r1.batch.summarizedCount, 2);
    assert.equal(r1.batch.processedItems, 2);
    assert.equal(r1.batch.stoppedReason, "item_cap");
    assert.equal(r1.dailySpendUsdAfterRun, 0.02);

    // Run 2 on same UTC day: daily cap ($0.03) allows only 1 more item ($0.01), then stops with daily_cost_cap
    now += 60_000;
    const r2 = store.runIdleConsolidation({
      compartmentId: "cmp_a",
      budget: {
        maxCostUsd: 0.1,
        dailyCostCapUsd: 0.03,
        maxItemsPerRun: 10,
        costPerItemUsd: 0.01,
        summaryMinLength: 200,
        nearDuplicateThreshold: 0.75,
      },
    });
    assert.equal(r2.batch.summarizedCount, 1);
    assert.equal(r2.batch.stoppedReason, "daily_cost_cap");
    assert.equal(r2.dailySpendUsdAfterRun, 0.03);

    // Run 3 on same UTC day: 0 remaining daily budget -> 0 items processed
    now += 60_000;
    const r3 = store.runIdleConsolidation({
      compartmentId: "cmp_a",
      budget: {
        maxCostUsd: 0.1,
        dailyCostCapUsd: 0.03,
        maxItemsPerRun: 10,
        costPerItemUsd: 0.01,
        summaryMinLength: 200,
        nearDuplicateThreshold: 0.75,
      },
    });
    assert.equal(r3.batch.processedItems, 0);
    assert.equal(r3.batch.stoppedReason, "daily_cost_cap");
  } finally {
    store.close();
  }
});

test("CONS-2: Summarizes long L2 entries, merges near-duplicates, and restores exact prior entries via undoConsolidationBatch", () => {
  let now = T0;
  const store = new MemoryProjectionStore({ nowMs: () => now });
  try {
    const longOriginal =
      "Benchmark report shows local SQLite FTS5 unicode61 query latency stays below 4ms on 10,000 rows. " +
      "WAL mode with synchronous=FULL preserves durability across power loss. " +
      "Avoid adding heavy external vector engines in phase one until retrieval benchmarks justify the operational complexity.";

    store.upsertEntry({
      id: "mem_l2_long",
      lineageId: "lin_bench",
      compartmentId: "cmp_a",
      scope: "space",
      spaceId: "spc_a",
      layer: "L2",
      title: "FTS5 Benchmark Summary",
      content: longOriginal,
      provenance: "verified",
      evidenceQuote: "Measured in local benchmark suite.",
      confidence: 0.95,
    });

    store.upsertEntry({
      id: "mem_dup_1",
      lineageId: "lin_dup_1",
      compartmentId: "cmp_a",
      scope: "space",
      spaceId: "spc_a",
      layer: "L1",
      title: "Deployment Policy",
      content: "Keep single local daemon instance bound strictly to loopback interface.",
      provenance: "verified",
      evidenceQuote: "Security review baseline",
      confidence: 0.95,
      tags: ["security"],
    });

    store.upsertEntry({
      id: "mem_dup_2",
      lineageId: "lin_dup_2",
      compartmentId: "cmp_a",
      scope: "space",
      spaceId: "spc_a",
      layer: "L1",
      title: "Deployment Policy",
      content: "Keep single local daemon instance bound strictly to loopback interface",
      provenance: "inferred",
      evidenceQuote: "Observed daemon config",
      confidence: 0.7,
      tags: ["daemon"],
    });

    now += 1000;
    const run = store.runIdleConsolidation({
      compartmentId: "cmp_a",
      budget: {
        maxCostUsd: 1.0,
        dailyCostCapUsd: 1.0,
        maxItemsPerRun: 20,
        costPerItemUsd: 0.001,
        summaryMinLength: 180,
        nearDuplicateThreshold: 0.75,
      },
    });

    assert.equal(run.batch.summarizedCount, 1);
    assert.equal(run.batch.mergedClusterCount, 1);
    assert.equal(run.batch.conflictCandidateCount, 0);
    assert.equal(run.supersededDuplicateIds[0], "mem_dup_2");

    // Summarized entry is shorter and tagged; duplicate is superseded
    const ctx = { actorId: "human:lev", spaceId: "spc_a" };
    assert.equal(store.openMemory("mem_dup_2", ctx), null);
    const mergedHead = store.openMemory(run.mergedSurvivorIds[0], ctx);
    assert.ok(mergedHead);
    assert.ok(mergedHead.tags.includes("daemon"));
    assert.ok(mergedHead.tags.includes("consolidated:merged"));

    // Undo restores exact prior entries and FTS5 index!
    now += 1000;
    const undo = store.undoConsolidationBatch(run.batch.batchId);
    assert.equal(undo.batchId, run.batch.batchId);
    assert.ok(undo.restoredEntryIds.includes("mem_l2_long"));
    assert.ok(undo.restoredEntryIds.includes("mem_dup_1"));
    assert.ok(undo.restoredEntryIds.includes("mem_dup_2"));

    const restoredLong = store.openMemory("mem_l2_long", ctx);
    assert.ok(restoredLong);
    assert.equal(restoredLong.content, longOriginal);
    assert.ok(store.openMemory("mem_dup_1", ctx));
    assert.ok(store.openMemory("mem_dup_2", ctx));

    // Double undo fails closed
    assert.throws(() => store.undoConsolidationBatch(run.batch.batchId), ConsolidationBatchError);
  } finally {
    store.close();
  }
});

test("CONS-3: Conflicting facts NEVER silently overwrite and route strictly into memory_conflict_candidates", () => {
  let now = T0;
  const store = new MemoryProjectionStore({ nowMs: () => now });
  try {
    store.upsertEntry({
      id: "mem_num_a",
      compartmentId: "cmp_a",
      scope: "space",
      spaceId: "spc_a",
      layer: "L1",
      title: "Monthly Cloud Budget",
      content: "Monthly cloud budget cap is $200 for staging workloads.",
      provenance: "stated",
      evidenceQuote: "Budget email Jan",
      confidence: 0.9,
    });
    store.upsertEntry({
      id: "mem_num_b",
      compartmentId: "cmp_a",
      scope: "space",
      spaceId: "spc_a",
      layer: "L1",
      title: "Monthly Cloud Budget",
      content: "Monthly cloud budget cap is $500 for staging workloads.",
      provenance: "claimed",
      evidenceQuote: "Slack note Feb",
      confidence: 0.85,
    });

    store.upsertEntry({
      id: "mem_pol_a",
      compartmentId: "cmp_a",
      scope: "space",
      spaceId: "spc_a",
      layer: "L1",
      title: "Telemetry Upload",
      content: "Enable automatic crash telemetry upload to remote server.",
      provenance: "claimed",
      evidenceQuote: "Old draft",
      confidence: 0.8,
    });
    store.upsertEntry({
      id: "mem_pol_b",
      compartmentId: "cmp_a",
      scope: "space",
      spaceId: "spc_a",
      layer: "L1",
      title: "Telemetry Upload",
      content: "Never enable automatic crash telemetry upload to remote server.",
      provenance: "stated",
      evidenceQuote: "Privacy rule",
      confidence: 0.98,
    });

    now += 1000;
    const res = store.runIdleConsolidation({
      compartmentId: "cmp_a",
      budget: {
        maxCostUsd: 1,
        dailyCostCapUsd: 1,
        maxItemsPerRun: 20,
        costPerItemUsd: 0.001,
        summaryMinLength: 280,
        nearDuplicateThreshold: 0.75,
      },
    });

    assert.equal(res.batch.mergedClusterCount, 0);
    assert.equal(res.batch.conflictCandidateCount, 2);
    const pending = store.listConflictCandidates({ spaceId: "spc_a", status: "pending" });
    assert.equal(pending.length, 2);

    // ALL 4 conflicting entries remain active untouched heads
    const ctx = { actorId: "human:lev", spaceId: "spc_a" };
    assert.ok(store.openMemory("mem_num_a", ctx));
    assert.ok(store.openMemory("mem_num_b", ctx));
    assert.ok(store.openMemory("mem_pol_a", ctx));
    assert.ok(store.openMemory("mem_pol_b", ctx));

    const resolved = store.resolveConflictCandidate(pending[0].id, "resolved");
    assert.equal(resolved?.status, "resolved");
    assert.equal(store.listConflictCandidates({ spaceId: "spc_a", status: "pending" }).length, 1);
  } finally {
    store.close();
  }
});

test("CONS-4: Honors NFKC/zero-width suppressions and prevents undo from resurrecting suppressed or shredded entries (0 bytes)", () => {
  const dir = makeTempDir("silan-cons-shred-");
  const dbPath = path.join(dir, "memory.sqlite");
  const shredMarker = "CONSOLIDATION_SHRED_MARKER_77312";

  try {
    let now = T0;
    const store = new MemoryProjectionStore({ dbPath, nowMs: () => now });
    try {
      // Insert entry BEFORE adding suppression, with zero-width obfuscation in title/content
      store.upsertEntry({
        id: "mem_sup_target",
        compartmentId: "cmp_keep",
        scope: "space",
        spaceId: "spc_keep",
        layer: "L2",
        title: "Forbidden Topic",
        content: `Discussion of ｂａｎｎｅｄ\u200btopic with extensive detail. `.repeat(8),
        provenance: "inferred",
        evidenceQuote: "Agent inference",
        confidence: 0.6,
      });

      // Add suppression matching normalized form
      store.addSuppression({
        compartmentId: "cmp_keep",
        scope: "space",
        spaceId: "spc_keep",
        topicPattern: "bannedtopic",
        reason: "User forbade remembering this topic",
        createdBy: "human:lev",
      });

      // Insert entries in compartment to be consolidated then shredded
      store.upsertEntry({
        id: "mem_shred_1",
        compartmentId: "cmp_shred",
        scope: "space",
        spaceId: "spc_shred",
        layer: "L1",
        title: "Secret Plan",
        content: `Project secret code ${shredMarker} launch checklist for internal review.`,
        provenance: "verified",
        evidenceQuote: `Quote ${shredMarker}`,
        confidence: 0.9,
      });
      store.upsertEntry({
        id: "mem_shred_2",
        compartmentId: "cmp_shred",
        scope: "space",
        spaceId: "spc_shred",
        layer: "L1",
        title: "Secret Plan",
        content: `Project secret code ${shredMarker} launch checklist for internal review`,
        provenance: "inferred",
        evidenceQuote: `Dup ${shredMarker}`,
        confidence: 0.7,
      });

      now += 1000;
      const runKeep = store.runIdleConsolidation({
        compartmentId: "cmp_keep",
        budget: {
          maxCostUsd: 1,
          dailyCostCapUsd: 1,
          maxItemsPerRun: 10,
          costPerItemUsd: 0.001,
          summaryMinLength: 100,
          nearDuplicateThreshold: 0.75,
        },
      });
      assert.equal(runKeep.batch.summarizedCount, 0);
      assert.ok(runKeep.batch.skippedSuppressedCount >= 1);

      const runShred = store.runIdleConsolidation({
        compartmentId: "cmp_shred",
        budget: {
          maxCostUsd: 1,
          dailyCostCapUsd: 1,
          maxItemsPerRun: 10,
          costPerItemUsd: 0.001,
          summaryMinLength: 280,
          nearDuplicateThreshold: 0.75,
        },
      });
      assert.equal(runShred.batch.mergedClusterCount, 1);

      // Shred cmp_shred -> wipes entries, FTS5, conflict candidates, and batch undo snapshots
      now += 1000;
      store.purgeCompartmentProjection("cmp_shred");

      // Undo MUST NOT resurrect shredded entries
      assert.throws(() => store.undoConsolidationBatch(runShred.batch.batchId), ConsolidationBatchError);

      // Suppression added AFTER consolidation blocks undo from resurrecting suppressed entry
      store.upsertEntry({
        id: "mem_post_sup_1",
        compartmentId: "cmp_keep",
        scope: "space",
        spaceId: "spc_keep",
        layer: "L1",
        title: "Temporary Note",
        content: "Temporary workflow reminder about obsidian quarterly audit steps.",
        provenance: "inferred",
        evidenceQuote: "Observed workflow",
        confidence: 0.7,
      });
      store.upsertEntry({
        id: "mem_post_sup_2",
        compartmentId: "cmp_keep",
        scope: "space",
        spaceId: "spc_keep",
        layer: "L1",
        title: "Temporary Note",
        content: "Temporary workflow reminder about obsidian quarterly audit steps",
        provenance: "inferred",
        evidenceQuote: "Observed workflow 2",
        confidence: 0.65,
      });
      const runPost = store.runIdleConsolidation({
        compartmentId: "cmp_keep",
        budget: {
          maxCostUsd: 1,
          dailyCostCapUsd: 1,
          maxItemsPerRun: 10,
          costPerItemUsd: 0.001,
          summaryMinLength: 280,
          nearDuplicateThreshold: 0.75,
        },
      });
      assert.equal(runPost.batch.mergedClusterCount, 1);
      store.addSuppression({
        compartmentId: "cmp_keep",
        scope: "space",
        spaceId: "spc_keep",
        topicPattern: "obsidian quarterly audit",
        reason: "Suppress after consolidation",
        createdBy: "human:lev",
      });
      const undoPost = store.undoConsolidationBatch(runPost.batch.batchId);
      assert.equal(undoPost.restoredEntryIds.length, 0);
      assert.equal(undoPost.skippedSuppressedIds.length, 2);
    } finally {
      store.close();
    }

    // Binary scan confirms 0 plaintext bytes of shredded compartment remain in SQLite/WAL/SHM
    assert.equal(scanDbFilesForMarker(dir, "memory.sqlite", shredMarker), 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("GSEARCH-1 & GSEARCH-2: Cross-entity FTS5 global search enforces space/compartment isolation and default cross-space redaction", () => {
  const noteStore = new NoteStore({ nowMs: () => T0 });
  const memoryStore = new MemoryProjectionStore({ nowMs: () => T0 });
  const commitmentStore = new CommitmentStore({ nowMs: () => T0 });
  const deliberationStore = new DeliberationSearchStore();

  try {
    // Seed all 4 entities in spc_a and spc_b with shared keyword "meridian"
    noteStore.createNote({
      id: "note_a",
      spaceId: "spc_a",
      compartmentId: "cmp_a",
      title: "Meridian Rollout Spec",
      author: "user",
      actorId: "human:lev",
      blocks: [{ kind: "paragraph", content: "Meridian deployment requires strict 2PC checks." }],
    });
    noteStore.createNote({
      id: "note_b",
      spaceId: "spc_b",
      compartmentId: "cmp_b",
      title: "Confidential Meridian Acquisition",
      author: "user",
      actorId: "human:lev",
      blocks: [{ kind: "paragraph", content: "Top secret Meridian M&A valuation term sheet." }],
    });

    memoryStore.upsertEntry({
      id: "mem_a",
      compartmentId: "cmp_a",
      scope: "space",
      spaceId: "spc_a",
      layer: "L1",
      title: "Meridian Cache Strategy",
      content: "Meridian uses prompt prefix caching without minute timestamps.",
      provenance: "verified",
      evidenceQuote: "Perf note",
      confidence: 0.95,
    });
    memoryStore.upsertEntry({
      id: "mem_b",
      compartmentId: "cmp_b",
      scope: "space",
      spaceId: "spc_b",
      layer: "L1",
      title: "Meridian Executive Offer",
      content: "Meridian acquisition offer capped at $12M.",
      provenance: "stated",
      evidenceQuote: "Private board memo",
      confidence: 0.95,
    });

    commitmentStore.createCommitment({
      id: "cmt_a",
      spaceId: "spc_a",
      compartmentId: "cmp_a",
      direction: "owed_by_me",
      posture: "drive",
      status: "accepted",
      title: "Deliver Meridian benchmark report",
      counterparty: "Engineering Lead",
    });
    commitmentStore.createCommitment({
      id: "cmt_b",
      spaceId: "spc_b",
      compartmentId: "cmp_b",
      direction: "owed_to_me",
      posture: "watch",
      status: "accepted",
      title: "Receive signed Meridian NDA",
      counterparty: "External Counsel",
    });

    deliberationStore.indexDeliberation(
      {
        id: "dlb_a",
        spaceId: "spc_a",
        question: "Which index backs Meridian search?",
        chosenOption: "SQLite FTS5 unicode61",
        rationale: "Millisecond local search with deterministic shred optimization.",
        rejectedOptions: [],
        assumptions: ["Local corpus fits comfortably in SQLite"],
        flipConditions: [{ id: "fc_1", condition: "Corpus exceeds 50M blocks", triggered: false }],
        evidenceQuotes: ["v0.3 plan"],
        status: "active",
        authorityEpoch: 1,
        createdAtMs: T0,
        updatedAtMs: T0,
      },
      "cmp_a",
    );
    deliberationStore.indexDeliberation(
      {
        id: "dlb_b",
        spaceId: "spc_b",
        question: "Should Meridian acquisition proceed?",
        chosenOption: "Hold pending audit",
        rationale: "Need verified revenue recalculation before closing.",
        rejectedOptions: [],
        assumptions: ["Audit completes in 2 weeks"],
        flipConditions: [{ id: "fc_2", condition: "Audit finds >5% gap", triggered: false }],
        evidenceQuotes: ["Board call"],
        status: "active",
        authorityEpoch: 1,
        createdAtMs: T0,
        updatedAtMs: T0,
      },
      "cmp_b",
    );

    const sources = { noteStore, memoryStore, commitmentStore, deliberationStore };

    // 1. Strict single-space default (allowCrossSpace: false) -> ONLY spc_a across all 4 kinds!
    const singleSpace = executeGlobalSearch(
      sources,
      { query: "Meridian", limit: 20 },
      { actorId: "human:lev", callerSpaceId: "spc_a" },
    );
    assert.equal(singleSpace.hits.length, 4);
    assert.deepStrictEqual(
      singleSpace.hits.map((h) => h.entityKind).sort(),
      ["commitment", "deliberation", "memory", "note"],
    );
    assert.ok(singleSpace.hits.every((h) => h.spaceId === "spc_a" && !h.crossSpace && !h.redacted));
    assert.ok(singleSpace.hits.some((h) => h.snippet.includes("[[Meridian]]")));
    assert.ok(singleSpace.durationMs < 200);

    // 2. Entity kind filter
    const notesOnly = executeGlobalSearch(
      sources,
      { query: "Meridian", entityKinds: ["note"] },
      { actorId: "human:lev", callerSpaceId: "spc_a" },
    );
    assert.equal(notesOnly.hits.length, 1);
    assert.equal(notesOnly.hits[0].entityKind, "note");

    // 3. Cross-space allowed within allowedSpaceIds, default discloseCrossSpace=false -> REDACTED foreign hits!
    const crossRedacted = executeGlobalSearch(
      sources,
      { query: "Meridian", limit: 20 },
      {
        actorId: "human:lev",
        callerSpaceId: "spc_a",
        allowedSpaceIds: ["spc_a", "spc_b"],
        allowCrossSpace: true,
      },
    );
    assert.equal(crossRedacted.hits.length, 8);
    const foreignRedacted = crossRedacted.hits.filter((h) => h.crossSpace);
    assert.equal(foreignRedacted.length, 4);
    for (const fh of foreignRedacted) {
      assert.equal(fh.redacted, true);
      assert.equal(fh.score, 0.5);
      assert.equal(fh.spaceId, "[REDACTED_CROSS_SPACE]");
      assert.equal(fh.compartmentId, "[REDACTED]");
      assert.equal(fh.title, "[Redacted cross-space result]");
      assert.ok(!fh.snippet.includes("Acquisition") && !fh.snippet.includes("$12M") && !fh.snippet.includes("NDA"));
    }

    // 4. Hard allowedSpaceIds ceiling blocks spc_b even when allowCrossSpace=true
    const ceilingRestricted = executeGlobalSearch(
      sources,
      { query: "Meridian", limit: 20 },
      {
        actorId: "human:lev",
        callerSpaceId: "spc_a",
        allowedSpaceIds: ["spc_a"],
        allowCrossSpace: true,
        discloseCrossSpace: true,
      },
    );
    assert.equal(ceilingRestricted.hits.length, 4);
    assert.ok(ceilingRestricted.hits.every((h) => h.spaceId === "spc_a"));

    // 5. Empty allowedSpaceIds ceiling returns 0 space-scoped hits
    const emptyCeiling = executeGlobalSearch(
      sources,
      { query: "Meridian", limit: 20 },
      {
        actorId: "human:lev",
        callerSpaceId: "spc_a",
        allowedSpaceIds: [],
        allowCrossSpace: true,
      },
    );
    assert.equal(emptyCeiling.hits.length, 0);

    // 6. Explicit discloseCrossSpace=true reveals authorized cross-space results
    const crossDisclosed = executeGlobalSearch(
      sources,
      { query: "Meridian", limit: 20 },
      {
        actorId: "human:lev",
        callerSpaceId: "spc_a",
        allowedSpaceIds: ["spc_a", "spc_b"],
        allowCrossSpace: true,
        discloseCrossSpace: true,
      },
    );
    assert.equal(crossDisclosed.hits.filter((h) => h.spaceId === "spc_b" && !h.redacted).length, 4);

    // 7. Compartment filter strictly restricts to cmp_a
    const cmpOnly = executeGlobalSearch(
      sources,
      { query: "Meridian", limit: 20 },
      {
        actorId: "human:lev",
        callerSpaceId: "spc_a",
        allowedSpaceIds: ["spc_a", "spc_b"],
        compartmentId: "cmp_a",
        allowCrossSpace: true,
        discloseCrossSpace: true,
      },
    );
    assert.equal(cmpOnly.hits.length, 4);
    assert.ok(cmpOnly.hits.every((h) => h.compartmentId === "cmp_a"));

    // Real-name memory_access_log recorded audit rows
    const auditRows = memoryStore.queryAccessLog({ actorId: "human:lev" });
    assert.ok(auditRows.length > 0);
  } finally {
    noteStore.close();
    memoryStore.close();
    commitmentStore.close();
    deliberationStore.close();
  }
});

test("CONS-5 (B-1 regression): Summarizer declared cost is always charged even when over cap, empty, or suppressed", () => {
  let now = T0;
  const store = new MemoryProjectionStore({ nowMs: () => now });
  try {
    store.upsertEntry({
      id: "mem_expensive_l2",
      compartmentId: "cmp_a",
      scope: "space",
      spaceId: "spc_a",
      layer: "L2",
      title: "Expensive Long Entry",
      content: "Long technical analysis requiring expensive summarization. ".repeat(10),
      provenance: "verified",
      evidenceQuote: "Analysis doc",
      confidence: 0.9,
    });

    let calls = 0;
    const budget = {
      maxCostUsd: 0.05,
      dailyCostCapUsd: 0.05,
      maxItemsPerRun: 5,
      costPerItemUsd: 0.001,
      summaryMinLength: 100,
      nearDuplicateThreshold: 0.75,
    };

    // Run 1: summarizer declares $1.00 against $0.05 cap -> rejected AND $1.00 recorded in daily spend ledger
    const r1 = store.runIdleConsolidation({
      compartmentId: "cmp_a",
      budget,
      summarize: () => {
        calls += 1;
        return { summary: "Short summary", costUsd: 1.0 };
      },
    });
    assert.equal(calls, 1);
    assert.equal(r1.batch.summarizedCount, 0);
    assert.equal(r1.batch.stoppedReason, "daily_cost_cap");
    assert.equal(store.getDailyConsolidationSpendUsd(now), 1.0);

    // Runs 2..5: daily cap already exhausted -> summarizer MUST NOT be called again (0 additional calls)
    for (let i = 0; i < 4; i++) {
      now += 60_000;
      const rNext = store.runIdleConsolidation({
        compartmentId: "cmp_a",
        budget,
        summarize: () => {
          calls += 1;
          return { summary: "Should never run", costUsd: 1.0 };
        },
      });
      assert.equal(rNext.batch.stoppedReason, "daily_cost_cap");
    }
    assert.equal(calls, 1);
  } finally {
    store.close();
  }
});

test("CONS-6 (B-2 regression): Undo refuses to resurrect a lineage retracted via tombstone after consolidation", () => {
  let now = T0;
  const store = new MemoryProjectionStore({ nowMs: () => now });
  try {
    store.upsertEntry({
      id: "mem_ret_r1",
      lineageId: "lin_retract",
      compartmentId: "cmp_a",
      scope: "space",
      spaceId: "spc_a",
      layer: "L2",
      title: "Retractable Fact",
      content: "Long claim about vendor timeline that will be summarized then retracted by user. ".repeat(6),
      provenance: "stated",
      evidenceQuote: "Original quote",
      confidence: 0.9,
    });

    now += 1000;
    const run = store.runIdleConsolidation({
      compartmentId: "cmp_a",
      budget: {
        maxCostUsd: 1,
        dailyCostCapUsd: 1,
        maxItemsPerRun: 5,
        costPerItemUsd: 0.001,
        summaryMinLength: 100,
        nearDuplicateThreshold: 0.75,
      },
    });
    assert.equal(run.batch.summarizedCount, 1);

    // User retracts the lineage with tombstone revision r3 (supersededAtMs set => is_head = 0)
    now += 1000;
    const r3 = store.upsertEntry({
      id: "mem_ret_r3_tombstone",
      lineageId: "lin_retract",
      compartmentId: "cmp_a",
      scope: "space",
      spaceId: "spc_a",
      layer: "L2",
      title: "Retractable Fact",
      content: "Retracted by user",
      recordedAtMs: now,
      supersededAtMs: now,
      provenance: "stated",
      evidenceQuote: "User retracted this claim",
      confidence: 1.0,
    });
    assert.equal(r3.isHead, false);

    // Undo MUST abort and NEVER resurrect r1 as head
    assert.throws(() => store.undoConsolidationBatch(run.batch.batchId), ConsolidationBatchError);
    assert.equal(store.openMemory("mem_ret_r1", { actorId: "human:lev", spaceId: "spc_a" }), null);
  } finally {
    store.close();
  }
});

test("CONS-7 (B-3 regression): Swapped title/content entries with different numbers route to memory_conflict_candidates and NEVER silently merge", () => {
  const store = new MemoryProjectionStore({ nowMs: () => T0 });
  try {
    store.upsertEntry({
      id: "mem_x",
      compartmentId: "cmp_a",
      scope: "space",
      spaceId: "spc_a",
      layer: "L1",
      title: "rent 1200 monthly",
      content: "apartment payment due first day",
      provenance: "stated",
      evidenceQuote: "Lease draft A",
      confidence: 0.9,
    });
    store.upsertEntry({
      id: "mem_y",
      compartmentId: "cmp_a",
      scope: "space",
      spaceId: "spc_a",
      layer: "L1",
      title: "apartment payment due first day",
      content: "rent 1500 monthly",
      provenance: "claimed",
      evidenceQuote: "Lease draft B",
      confidence: 0.85,
    });

    const run = store.runIdleConsolidation({
      compartmentId: "cmp_a",
      budget: {
        maxCostUsd: 1,
        dailyCostCapUsd: 1,
        maxItemsPerRun: 10,
        costPerItemUsd: 0.001,
        summaryMinLength: 280,
        nearDuplicateThreshold: 0.75,
      },
    });
    assert.equal(run.batch.mergedClusterCount, 0);
    assert.equal(run.batch.conflictCandidateCount, 1);
    const ctx = { actorId: "human:lev", spaceId: "spc_a" };
    assert.ok(store.openMemory("mem_x", ctx));
    assert.ok(store.openMemory("mem_y", ctx));
  } finally {
    store.close();
  }
});

test("CONS-8 (B-7 regression): Shredding a compartment preserves daily consolidation spend cap", () => {
  const store = new MemoryProjectionStore({ nowMs: () => T0 });
  try {
    store.upsertEntry({
      id: "mem_cap_1",
      compartmentId: "cmp_ephemeral",
      scope: "space",
      spaceId: "spc_ephemeral",
      layer: "L2",
      title: "Long Ephemeral",
      content: "Long ephemeral entry text to consume daily consolidation budget. ".repeat(8),
      provenance: "verified",
      evidenceQuote: "Source",
      confidence: 0.9,
    });
    store.runIdleConsolidation({
      compartmentId: "cmp_ephemeral",
      budget: {
        maxCostUsd: 0.1,
        dailyCostCapUsd: 0.05,
        maxItemsPerRun: 5,
        costPerItemUsd: 0.04,
        summaryMinLength: 100,
        nearDuplicateThreshold: 0.75,
      },
    });
    assert.equal(store.getDailyConsolidationSpendUsd(T0), 0.04);

    store.purgeCompartmentProjection("cmp_ephemeral");
    // Daily spend MUST remain $0.04 after shredding cmp_ephemeral!
    assert.equal(store.getDailyConsolidationSpendUsd(T0), 0.04);
  } finally {
    store.close();
  }
});

const DAY_MS = 86_400_000;
const DEFAULT_CONSOLIDATION_BUDGET = {
  maxCostUsd: 1,
  dailyCostCapUsd: 1,
  maxItemsPerRun: 20,
  costPerItemUsd: 0.001,
  summaryMinLength: 280,
  nearDuplicateThreshold: 0.75,
} as const;

const deliveryContext = { actorId: "human:lev", spaceId: "spc_delivery" };
const deadline = T0 + DAY_MS;
const delivery = {
  compartmentId: "cmp_delivery", scope: "space", spaceId: deliveryContext.spaceId, layer: "L1",
  title: "收货地点", content: "包裹请寄到单位前台", provenance: "verified", confidence: 0.95,
} as const;
const consolidation = {
  compartmentId: delivery.compartmentId, budget: DEFAULT_CONSOLIDATION_BUDGET, utilityPruning: { enabled: false },
};
const longId = "mem_delivery_long";
const shortId = "mem_delivery_short";
const writeOrders = [[longId, shortId], [shortId, longId]] as const;
type DeadlineField = "expiresAtMs" | "validToMs";

function deliveryRecord(id: string, bound: DeadlineField, withSource: boolean): UpsertMemoryEntryInput {
  const temporary = id === shortId;
  return {
    ...delivery, id, lineageId: "lin_" + id,
    evidenceQuote: temporary ? "今日急件临时备注：包裹请寄到单位前台" : "长期默认收货说明：包裹请寄到单位前台",
    ...(withSource ? { sourceRef: temporary ? "msg:today_order" : "note:delivery_preference" } : {}),
    ...(temporary ? { [bound]: deadline } : {}),
  };
}

function checkDelivery(
  store: MemoryProjectionStore, now: number, expected: readonly string[], label: string,
  bound: DeadlineField = "expiresAtMs", withSource = true,
) {
  const ctx = deliveryContext;
  for (const id of [longId, shortId]) {
    const entry = store.openMemory(id, ctx);
    const evidence = store.readMemoryEvidence(id, ctx);
    if (!expected.includes(id)) {
      assert.equal(entry, null, label);
      assert.equal(evidence, null, label);
      continue;
    }
    assert.ok(entry && evidence, label);
    const record = deliveryRecord(id, bound, withSource);
    assert.equal(entry.content, record.content, label);
    assert.equal(entry.validToMs, record.validToMs ?? null, label);
    assert.equal(entry.expiresAtMs, record.expiresAtMs ?? null, label);
    assert.equal(evidence.sourceRef ?? null, record.sourceRef ?? null, label);
  }
  const query = { query: "单位前台" };
  const list = listVisibleMemoriesPaginatedInDb(store.getDatabase(), ctx, now);
  assert.equal(list.total, expected.length, label);
  const ids = [...expected].sort();
  assert.deepEqual(list.entries.map(e => e.id).sort(), ids, label);
  assert.deepEqual(store.assembleL1(128_000, ctx).items.map(e => e.id).sort(), ids, label);
  assert.deepEqual(store.searchMemory(query, ctx).map(h => h.entry.id).sort(), ids, label);
  assert.deepEqual(store.searchHybrid(query, ctx).hits.map(h => h.memoryId).sort(), ids, label);
}

test("CONS-9: consolidation preserves both lifetimes through expiry and SQLite reopen", () => {
  for (const bound of ["expiresAtMs", "validToMs"] as const) {
    for (const withSource of [true, false]) {
      for (const order of writeOrders) {
        const label = `${bound}, source=${withSource}, first=${order[0]}`;
        const dir = makeTempDir("silan-delivery-");
        let now = T0;
        const open = (name: string) => new MemoryProjectionStore({ dbPath: path.join(dir, name), nowMs: () => now });
        const control = open("control.sqlite");
        let store = open("consolidated.sqlite");
        try {
          for (const id of order) {
            const record = deliveryRecord(id, bound, withSource);
            control.upsertEntry(record);
            store.upsertEntry(record);
            now += 1_000;
          }
          const { batch } = store.runIdleConsolidation(consolidation);
          assert.equal(batch.conflictCandidateCount, 0, label);
          assert.equal(batch.mergedClusterCount, 0, label);
          for (const at of [now, deadline - 1, deadline, T0 + 2 * DAY_MS]) {
            now = at;
            if (now > deadline) {
              store.close();
              store = open("consolidated.sqlite");
            }
            const expected = now < deadline ? order : [longId];
            checkDelivery(control, now, expected, `control ${label} at ${at}`, bound, withSource);
            checkDelivery(store, now, expected, `consolidated ${label} at ${at}`, bound, withSource);
          }
        } finally {
          control.close();
          store.close();
          fs.rmSync(dir, { recursive: true, force: true });
        }
      }
    }
  }
});

test("CONS-10: retracting one source leaves the other effective only under its own deadline", () => {
  for (const mode of ["tombstone", "archive", "delete_lineage"]) {
    for (const order of writeOrders) {
      for (const target of order) {
        const label = `${mode}, first=${order[0]}, retract=${target}`;
        let now = T0;
        const store = new MemoryProjectionStore({ nowMs: () => now });
        try {
          for (const id of order) {
            store.upsertEntry(deliveryRecord(id, "expiresAtMs", true));
            now += 1_000;
          }
          store.runIdleConsolidation(consolidation);
          now += 1_000;
          if (mode === "tombstone") {
            store.upsertEntry({
              ...delivery, id: target + "_tomb", lineageId: "lin_" + target, supersededAtMs: now,
              content: "已撤回", evidenceQuote: "用户撤回该来源",
            });
          } else if (mode === "archive") {
            store.archiveMemory(target, { nowMs: now });
          } else {
            deleteMemoryLineageInDb(store.getDatabase(), target, now);
          }
          checkDelivery(store, now, [target === longId ? shortId : longId], label);
          for (const at of [deadline, T0 + 2 * DAY_MS]) {
            now = at;
            checkDelivery(store, now, target === longId ? [] : [longId], label);
          }
        } finally {
          store.close();
        }
      }
    }
  }
});

test("CONS-10b: independent references and provenance links survive equal-lifetime deduplication", () => {
  let now = T0;
  const store = new MemoryProjectionStore({ nowMs: () => now });
  try {
    for (const suffix of ["a", "b"]) {
      store.upsertEntry({
        ...delivery, id: "mem_ref_" + suffix, evidenceQuote: "寄到单位前台",
        sourceRef: suffix === "a" ? "note:admin_handbook" : "conv:turn_42",
      });
      const upstream = store.upsertEntry({
        ...delivery, id: "mem_up_" + suffix, layer: "L2",
        title: "原始备忘", content: "大件统一放一楼驿站货架", evidenceQuote: "原始通知",
      });
      const derived = store.upsertEntry({
        ...delivery, id: "mem_derived_" + suffix,
        title: "门禁取件约定", content: "大件统一放一楼驿站货架", evidenceQuote: "统一放一楼驿站货架",
      });
      insertProvenanceEdgesInTx(store.getDatabase(), [{
        compartmentId: delivery.compartmentId, srcId: derived.id, srcLineageId: derived.lineageId,
        dstId: upstream.id, dstCompartmentId: delivery.compartmentId, relation: "derived_from", createdAtMs: now,
      }]);
      now += 1_000;
    }
    assert.equal(store.runIdleConsolidation(consolidation).batch.mergedClusterCount, 0);
    for (const prefix of ["mem_ref_", "mem_derived_", "mem_up_"]) {
      deleteMemoryLineageInDb(store.getDatabase(), prefix + "b", now);
      assert.ok(store.openMemory(prefix + "a", deliveryContext));
    }
    assert.equal(store.openMemory("mem_ref_a", deliveryContext)?.sourceRef, "note:admin_handbook");
  } finally {
    store.close();
  }
});

test("CONS-11: scheduled starts and temporal roles stay separate, compatible duplicates merge and undo", () => {
  let now = T0;
  const store = new MemoryProjectionStore({ nowMs: () => now });
  const put = (id: string, text: string, options: Partial<UpsertMemoryEntryInput>) =>
    store.upsertEntry({ ...delivery, id, title: text, content: text, evidenceQuote: text, ...options });
  try {
    const contact = "工作日联络统一走值班群";
    put("mem_now", contact, { validFromMs: T0 });
    put("mem_later", contact, { recordedAtMs: T0 + 1_000, validFromMs: T0 + 6 * 3_600_000 });
    const room = "周例会在三楼小会议室召开";
    put("mem_base", room, { tags: ["temporal:long_term_preference"] });
    put("mem_once", room, { tags: ["temporal:current_period_exception"], recordedAtMs: T0 + 2_000 });
    const guest = "来访客人连接二楼访客无线网";
    const sameSource = { sourceRef: "note:reception_guide", expiresAtMs: T0 + 3 * DAY_MS };
    put("mem_guest_a", guest, sameSource);
    put("mem_guest_b", guest, { ...sameSource, recordedAtMs: T0 + 15_000, provenance: "inferred" });
    const invoice = "报销发票须填写完整统一信用代码";
    const sameStart = { validFromMs: T0 - DAY_MS };
    put("mem_invoice_a", invoice, sameStart);
    put("mem_invoice_b", invoice, { ...sameStart, recordedAtMs: T0 + 20_000, provenance: "claimed" });

    now += 7 * 3_600_000;
    const run = store.runIdleConsolidation(consolidation);
    assert.equal(run.batch.mergedClusterCount, 2);
    for (const id of ["mem_now", "mem_later", "mem_base", "mem_once"]) assert.ok(store.openMemory(id, deliveryContext));
    const early = store.searchMemory({ query: "值班群", validAtMs: T0 + 2 * 3_600_000 }, deliveryContext);
    assert.deepEqual(early.map(h => h.entry.id), ["mem_now"]);
    for (const id of ["mem_guest_b", "mem_invoice_b"]) assert.equal(store.openMemory(id, deliveryContext), null);
    for (const id of run.mergedSurvivorIds) {
      const entry = store.openMemory(id, deliveryContext);
      assert.ok(entry?.tags.includes("consolidated:merged"));
      if (entry?.content === guest) {
        assert.equal(entry.sourceRef, sameSource.sourceRef);
        assert.equal(entry.expiresAtMs, sameSource.expiresAtMs);
      } else {
        assert.equal(entry?.content, invoice);
        assert.equal(entry?.validFromMs, sameStart.validFromMs);
      }
    }
    now += 1_000;
    assert.equal(store.undoConsolidationBatch(run.batch.batchId).restoredEntryIds.length, 4);
    for (const id of ["mem_guest_a", "mem_guest_b", "mem_invoice_a", "mem_invoice_b"]) {
      assert.ok(store.openMemory(id, deliveryContext));
    }
  } finally {
    store.close();
  }
});

test("CONS-11b: an inherited ordinary start still permits later deduplication", () => {
  let now = T0;
  const store = new MemoryProjectionStore({ nowMs: () => now });
  const record = { ...delivery, evidenceQuote: "行政补货单", title: "咖啡豆", content: "默认使用中度烘焙咖啡豆" };
  try {
    store.upsertEntry(record);
    now += 2_000;
    store.upsertEntry(record);
    now += 1_000;
    assert.equal(store.runIdleConsolidation(consolidation).batch.mergedClusterCount, 1);
    now += 5_000;
    const third = store.upsertEntry({ ...record, provenance: "inferred", confidence: 0.8 });
    now += 1_000;
    const temporary = store.upsertEntry({ ...record, expiresAtMs: now + DAY_MS });
    now += 1_000;
    const pass2 = store.runIdleConsolidation(consolidation);
    assert.equal(pass2.batch.mergedClusterCount, 1);
    assert.equal(store.openMemory(third.id, deliveryContext), null);
    assert.ok(store.openMemory(temporary.id, deliveryContext));
    assert.equal(store.openMemory(pass2.mergedSurvivorIds[0]!, deliveryContext)?.validFromMs, T0);
  } finally {
    store.close();
  }
});
