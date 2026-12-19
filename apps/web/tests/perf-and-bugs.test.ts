import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import module from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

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
});

const { DAEMON_EVENT_TYPES } = await import("../../../packages/contracts/src/runtime.ts");
const {
  accumulateDaemonEvent,
  addSlicesToBatch,
  classifyDaemonEvent,
  createEmptyBatch,
} = await import("../src/hooks/daemonIncremental.ts");
const {
  clearSectionErrorKeys,
  fetchIncrementalSlices,
  mergeMapIfChanged,
  sameJsonValue,
} = await import("../src/hooks/daemonSlices.ts");
const { hydrateFromDaemon } = await import("../src/hooks/daemonHydrate.ts");
const { SilanDaemonClient } = await import("../src/api/silanClient.ts");
const { MAIN_BRAIN_BOT } = await import("../src/types/domain.ts");

test("B-1: Exhaustive table-driven check across ALL 70 backend DAEMON_EVENT_TYPES + payload variants", () => {
  const expectedByType: Record<string, string[]> = {
    "daemon.started": [],
    "secret.scan_blocked": [],
    "backup.exported": [],
    "backup.open_exported": [],
    "clip.created": [],
    "spend.recorded": ["spend"],
    "isolated_run.created": ["spend"],
    "isolated_run.executed": ["spend"],
    "isolated_run.revealed": ["spend"],
    "isolated_run.shredded": ["spend"],
    "memory.upserted": ["memories"],
    "memory.suppressed": ["memories"],
    "memory.consolidated": ["memories"],
    "memory.consolidation_undone": ["memories"],
    "memory.archived": ["memories"],
    "memory.woken": ["memories"],
    "memory.deleted": ["memories"],
    "memory.suppression_deleted": ["memories"],
    "provenance.linked": ["memories"],
    "preference.recorded": ["memories"],
    "note.created": ["notes"],
    "note.updated": ["notes"],
    "note.deleted": ["notes"],
    "margin_note.created": ["notes"],
    "margin_note.updated": ["notes"],
    "deliberation.created": ["deliberations"],
    "deliberation.flipped": ["deliberations"],
    "mandate.created": ["deliberations"],
    "mandate.flipped": ["deliberations"],
    "synthesis.created": ["deliberations"],
    "synthesis.revised": ["deliberations"],
    "tension.extracted": ["deliberations"],
    "workstream.bound": ["workstreams"],
    "workstream.archived": ["workstreams"],
    "workstream.acked": ["workstreams"],
    "contract.changed": ["workstreams"],
    "commitment.created": ["commitments"],
    "commitment.updated": ["commitments"],
    "effect.prepared": ["effects"],
    "effect.authorized": ["effects"],
    "effect.dispatched": ["effects"],
    "effect.cancelled": ["effects"],
    "effect.reconciled": ["effects"],
    "runtime.turn": ["threads", "spend", "memories"],
    "runtime.reflected": ["deliberations", "commitments", "memories"],
    "playbook.executed": ["threads", "spend", "memories"],
    "conversation.deleted": ["threads"],
    "settings.model_updated": ["modelSettings", "providers"],
    "secret.stored": ["secrets", "providers"],
    "secret.rotated": ["secrets", "providers"],
    "secret.revoked": ["secrets", "providers"],
    "ime.paired": ["privacy"],
    "ime.device_revoked": ["privacy"],
    "ime.event_ingested": ["privacy", "memories", "commitments"],
    "space.created": ["full"],
    "space.updated": ["full"],
    "space.deleted": ["full"],
    "space.archived": ["full"],
    "space.woken": ["full"],
    "bot.created": ["full"],
    "bot.updated": ["full"],
    "bot.archived": ["full"],
    "bot.woken": ["full"],
    "space_bot.attached": ["full"],
    "space_bot.updated": ["full"],
    "space_bot.detached": ["full"],
    "compartment.shredded": ["full"],
    "hold.placed": ["full"],
    "hold.released": ["full"],
    "backup.restored": ["full"],
  };

  assert.equal(
    Object.keys(expectedByType).length,
    DAEMON_EVENT_TYPES.length,
    "expectedByType table must stay in 1-to-1 lockstep with packages/contracts DAEMON_EVENT_TYPES",
  );

  for (const evType of DAEMON_EVENT_TYPES) {
    const got = classifyDaemonEvent({
      cursor: 1,
      type: evType,
      spaceId: "sp-1",
      authorityEpoch: 1,
      timestampMs: Date.now(),
      payload: {},
    });
    assert.deepEqual(got, expectedByType[evType], `Event type '${evType}' mapped unexpectedly`);
  }

  // Payload-conditional escalations
  assert.deepEqual(
    classifyDaemonEvent({
      cursor: 2,
      type: "runtime.turn",
      spaceId: "sp-1",
      authorityEpoch: 1,
      timestampMs: Date.now(),
      payload: { autoAttachedBot: true },
    }),
    ["full"],
  );
  assert.deepEqual(
    classifyDaemonEvent({
      cursor: 3,
      type: "ime.device_revoked",
      spaceId: null,
      authorityEpoch: 1,
      timestampMs: Date.now(),
      payload: { shredded: true },
    }),
    ["full"],
  );
  assert.deepEqual(
    classifyDaemonEvent({
      cursor: 4,
      type: "future.unknown.event",
      spaceId: null,
      authorityEpoch: 1,
      timestampMs: Date.now(),
      payload: {},
    }),
    ["full"],
  );
});

test("B-2, B-7 & NB-2: Per-slice spaceScopes isolation, sectionErrors clearing, spend fallback & per-key mergeMapIfChanged", async () => {
  const batch = createEmptyBatch();
  // Archived space note event + active space deliberation event + unscoped workstream event in SAME batch
  accumulateDaemonEvent(batch, {
    cursor: 10,
    type: "note.updated",
    spaceId: "sp-arch",
    authorityEpoch: 1,
    timestampMs: Date.now(),
    payload: {},
  });
  accumulateDaemonEvent(batch, {
    cursor: 11,
    type: "deliberation.created",
    spaceId: "sp-active-1",
    authorityEpoch: 1,
    timestampMs: Date.now(),
    payload: {},
  });
  accumulateDaemonEvent(batch, {
    cursor: 12,
    type: "workstream.bound",
    spaceId: null,
    authorityEpoch: 1,
    timestampMs: Date.now(),
    payload: {},
  });
  addSlicesToBatch(batch, ["spend", "memories"]);

  const calls: string[] = [];
  const fakeClient = {
    listNotes: async (id: string) => {
      calls.push(`notes:${id}`);
      return { notes: [] };
    },
    listDeliberations: async (id: string) => {
      calls.push(`delibs:${id}`);
      return { deliberations: [] };
    },
    listWorkstreams: async (id: string) => {
      calls.push(`ws:${id}`);
      return { workstreams: [] };
    },
    listMemories: async () => {
      calls.push("memories");
      return { entries: [], total: 0, limit: 200, offset: 0, hasMore: false };
    },
    listMemoryConflicts: async () => {
      calls.push("conflicts");
      return { conflicts: [] };
    },
    getSpendSummary: async () => {
      calls.push("spend");
      return null;
    },
  };

  const spaces = [
    { id: "sp-active-1", name: "A1", monogram: "A", mountedFolders: [], lifecycleState: "active" as const },
    { id: "sp-active-2", name: "A2", monogram: "A", mountedFolders: [], lifecycleState: "active" as const },
    { id: "sp-arch", name: "Arch", monogram: "X", mountedFolders: [], lifecycleState: "archived" as const },
  ];

  const fallbackSpend = { dailySpentUsd: 1.25, budget: { dailyLimitUsd: 10, perTaskLimitUsd: 2 } };
  const patch = await fetchIncrementalSlices(fakeClient as never, batch, {
    spaces,
    bots: [MAIN_BRAIN_BOT],
    privacyAudit: { spend: fallbackSpend } as never,
  });

  // notes skipped unloaded archived sp-arch; delibs hit ONLY sp-active-1; workstreams hit ALL active spaces
  assert.equal(calls.some((c) => c.startsWith("notes:")), false);
  assert.deepEqual(
    calls.filter((c) => c.startsWith("delibs:")),
    ["delibs:sp-active-1"],
  );
  assert.deepEqual(
    calls.filter((c) => c.startsWith("ws:")).sort(),
    ["ws:sp-active-1", "ws:sp-active-2"],
  );
  // B-7: spend fallback preserved
  assert.deepEqual(patch.spendSummary, fallbackSpend);
  // B-2: clearedErrors contains succeeded slices
  assert.ok(patch.clearedErrors.includes("memories"));
  assert.ok(patch.clearedErrors.includes("spend"));

  const cleared = clearSectionErrorKeys(patch.clearedErrors)({
    memories: "HTTP 500",
    spend: "HTTP 500",
    effects: "HTTP 403",
  });
  assert.deepEqual(cleared, { effects: "HTTP 403" });

  // NB-2: mergeMapIfChanged preserves untouched key references & identity on no-op
  const arrA = [{ id: "1" }];
  const arrB = [{ id: "2" }];
  const curMap = { a: arrA, b: arrB };
  assert.equal(mergeMapIfChanged({ a: [{ id: "1" }] })(curMap), curMap);
  const updatedMap = mergeMapIfChanged({ b: [{ id: "2b" }] })(curMap);
  assert.equal(updatedMap.a, arrA, "unchanged key must preserve exact reference");
  assert.notEqual(updatedMap.b, arrB);
  assert.equal(sameJsonValue(arrA, [{ id: "1" }]), true);
});

test("B-3 & B-4: preHydrateCursor aligns initial cursor, heals backup.restored rollback, and preserves archived space secrets", async () => {
  const callOrder: string[] = [];
  let hostLatestCursor = 42;
  const realClient = new SilanDaemonClient({ baseUrl: "http://127.0.0.1:4731" });
  const origFetch = globalThis.fetch;

  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input.toString();
    const p = new URL(url).pathname + new URL(url).search;
    callOrder.push(p);
    if (p === "/health") return new Response(JSON.stringify({ ok: true, version: "0.4.0" }));
    if (p === "/api/auth/session") {
      return new Response(JSON.stringify({ authenticated: true, principal: "human", isHuman: true, spaceId: null }));
    }
    if (p.startsWith("/api/events")) {
      return new Response(JSON.stringify({ cursor: hostLatestCursor, events: [], hasMore: false }));
    }
    if (p.startsWith("/api/spaces?includeArchived=true")) {
      return new Response(
        JSON.stringify({
          spaces: [
            { id: "sp-active", name: "Active", mountedFolders: [], compartmentId: "c1", lifecycleState: "active", isCodeSpace: false, updatedAtMs: 1 },
            { id: "sp-archived", name: "Archived", mountedFolders: [], compartmentId: "c2", lifecycleState: "archived", isCodeSpace: false, updatedAtMs: 1 },
          ],
        }),
      );
    }
    if (p.startsWith("/api/bots?includeArchived=true")) return new Response(JSON.stringify({ bots: [] }));
    if (p.startsWith("/api/memory/conflicts")) return new Response(JSON.stringify({ conflicts: [] }));
    if (p.startsWith("/api/memory")) return new Response(JSON.stringify({ entries: [], total: 0, limit: 200, offset: 0, hasMore: false }));
    if (p.startsWith("/api/commitments")) return new Response(JSON.stringify({ commitments: [] }));
    if (p.startsWith("/api/effects")) return new Response(JSON.stringify({ effects: [] }));
    if (p === "/api/secrets?spaceId=sp-archived") {
      return new Response(
        JSON.stringify({
          secrets: [
            { id: "sec-arch", name: "ARCHIVED_TOKEN", kind: "api_key", spaceId: "sp-archived", version: 1, revoked: false, updatedAtMs: Date.now() },
          ],
        }),
      );
    }
    if (p.startsWith("/api/secrets")) return new Response(JSON.stringify({ secrets: [] }));
    if (p.startsWith("/api/privacy/audit")) return new Response(JSON.stringify({ imeDevices: [], compartments: [], botCompartments: [], memoryAccessLog: [], ring0ChainValid: true, authorityEpoch: 1 }));
    if (p.startsWith("/api/spend")) return new Response(JSON.stringify({ dailySpentUsd: 0, budget: { dailyLimitUsd: 10, perTaskLimitUsd: 2 } }));
    if (p.startsWith("/api/onboarding/probe")) return new Response(JSON.stringify({ anyConfigured: false, providers: [], configuredProviders: [] }));
    if (p.startsWith("/api/settings/model")) return new Response(JSON.stringify({ settings: { defaultProvider: null, defaultModelId: null, customGateways: [] }, activeDefaultModel: null }));
    if (p.includes("/notes")) return new Response(JSON.stringify({ notes: [] }));
    if (p.includes("/deliberations")) return new Response(JSON.stringify({ deliberations: [] }));
    if (p.includes("/bots")) return new Response(JSON.stringify({ spaceBots: [] }));
    if (p.includes("/workstreams")) return new Response(JSON.stringify({ workstreams: [] }));
    if (p.includes("/conversations")) return new Response(JSON.stringify({ spaceId: "sp-active", conversations: [] }));
    return new Response(JSON.stringify({ ok: true }));
  }) as typeof fetch;

  try {
    // 1. Initial hydrate aligns cursor to 42 BEFORE listSpaces/slices; archived space notes skipped, secrets KEPT
    const res1 = await hydrateFromDaemon(realClient, MAIN_BRAIN_BOT);
    assert.equal(res1.state, "ready");
    assert.equal(realClient.getCursor(), 42);
    assert.equal(realClient.buildWsUrl(), "ws://127.0.0.1:4731/ws?afterCursor=42");
    const eventsIdx = callOrder.findIndex((p) => p.startsWith("/api/events"));
    const spacesIdx = callOrder.findIndex((p) => p.startsWith("/api/spaces?includeArchived=true"));
    assert.ok(eventsIdx >= 0 && eventsIdx < spacesIdx, "preHydrateCursor must be queried BEFORE fetching slices");
    assert.equal(callOrder.some((p) => p.includes("/spaces/sp-archived/notes")), false, "archived notes stay lazy");
    assert.equal(callOrder.some((p) => p === "/api/secrets?spaceId=sp-archived"), true, "archived secrets must stay visible");
    if (res1.state === "ready") {
      assert.equal(res1.snapshot.vaultKeys.some((k) => k.id === "sec-arch"), true);
    }

    // 2. Live event advances cursor to 43 without any skipInitialReplay drop
    const seen: number[] = [];
    realClient.handleWsRawFrame(
      JSON.stringify({
        type: "event",
        event: { cursor: 43, type: "memory.upserted", spaceId: "sp-active", authorityEpoch: 1, timestampMs: Date.now(), payload: {} },
      }),
      { onEvent: (e) => seen.push(e.cursor) },
    );
    assert.deepEqual(seen, [43]);
    assert.equal(realClient.getCursor(), 43);

    // 3. Simulated backup.restored where daemon cursor rolls back to 12 -> hydrateFromDaemon heals cursor to 12
    hostLatestCursor = 12;
    const res2 = await hydrateFromDaemon(realClient, MAIN_BRAIN_BOT);
    assert.equal(res2.state, "ready");
    assert.equal(realClient.getCursor(), 12, "cursor rollback after backup.restored must self-heal");
    realClient.handleWsRawFrame(
      JSON.stringify({
        type: "event",
        event: { cursor: 13, type: "spend.recorded", spaceId: "sp-active", authorityEpoch: 1, timestampMs: Date.now(), payload: {} },
      }),
      { onEvent: (e) => seen.push(e.cursor) },
    );
    assert.deepEqual(seen, [43, 13], "new events after rollback must be delivered");
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("B-5, B-6, B-7 & NB-1..5: LOC ratchet (daemonIncremental <= 100), zero skipInitialReplay, nonce jump, race guards & copy hygiene", () => {
  const incLines = fs.readFileSync(path.join(srcRoot, "hooks/daemonIncremental.ts"), "utf8").split("\n").length;
  assert.ok(incLines <= 100, `daemonIncremental.ts must stay <= 100 LOC, got ${incLines}`);

  const storeSrc = fs.readFileSync(path.join(srcRoot, "hooks/useSilanStore.ts"), "utf8");
  assert.doesNotMatch(storeSrc, /skipInitialReplay/, "skipInitialReplay must be completely removed (B-3)");

  const memPaneSrc = fs.readFileSync(path.join(srcRoot, "features/knowledge/MemoryGovernancePane.tsx"), "utf8");
  assert.match(memPaneSrc, /handledJumpNonceRef/, "MemoryGovernancePane must consume jump nonce once (B-5)");
  assert.match(memPaneSrc, /__global__/, "MemoryGovernancePane must support __global__ filter (NB-3)");
  assert.match(memPaneSrc, /__bot__/, "MemoryGovernancePane must support __bot__ filter (NB-3)");

  const docSrc = fs.readFileSync(path.join(srcRoot, "components/workbench/DocumentSurface.tsx"), "utf8");
  assert.match(docSrc, /mountedKeyRef/, "DocumentSurface must reset dirPath on mountedFolders change (B-6)");
  assert.match(docSrc, /fileReqSeqRef\.current \+= 1/, "DocumentSurface must invalidate in-flight file preview requests (B-6)");

  const wbSrc = fs.readFileSync(path.join(srcRoot, "components/workbench/WorkbenchHost.tsx"), "utf8");
  const earlyReturnPos = wbSrc.indexOf("if (!open) return null;");
  const sheetInnerPos = wbSrc.indexOf("const sheetInner =");
  assert.ok(earlyReturnPos > 0 && earlyReturnPos < sheetInnerPos, "WorkbenchHost must return null before building sheetInner (NB-1)");

  const mdSrc = fs.readFileSync(path.join(srcRoot, "components/workbench/MarkdownPreview.tsx"), "utf8");
  assert.doesNotMatch(mdSrc, /行代码/, "MarkdownPreview must stay domain-neutral (NB-5)");

  const cssSrc = fs.readFileSync(path.join(srcRoot, "styles/foundation.css"), "utf8");
  assert.doesNotMatch(cssSrc, /\.cv-mem-group\b/, "unused .cv-mem-group selector must be removed (NB-5)");

  const logoSrc = fs.readFileSync(path.join(srcRoot, "ui/SilanLogo.tsx"), "utf8");
  assert.doesNotMatch(logoSrc, /<feGaussianBlur\b/);
  const agentMotionCss = fs.readFileSync(path.join(srcRoot, "styles/silan-agent-motion.css"), "utf8");
  assert.doesNotMatch(agentMotionCss, /\[data-agent-state="idle"\]\s+\.silan-totem-blink\s*\{[^}]*infinite/);
  const sidebarSrc = fs.readFileSync(path.join(srcRoot, "components/Sidebar.tsx"), "utf8");
  assert.doesNotMatch(sidebarSrc, /transition-\[width\]/);
  assert.doesNotMatch(wbSrc, /transition-\[width\]/);
  const materialsCss = fs.readFileSync(path.join(srcRoot, "styles/materials.css"), "utf8");
  assert.match(materialsCss, /\[data-perf-mode="smooth"\]/);
  assert.match(materialsCss, /contain:\s*layout style paint/);
  const paletteSrc = fs.readFileSync(path.join(srcRoot, "components/CommandPalette.tsx"), "utf8");
  assert.match(paletteSrc, /if\s*\(!props\.open\)\s*return null;/);
});
