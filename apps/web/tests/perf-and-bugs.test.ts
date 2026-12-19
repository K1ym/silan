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
const { resolveMemoryJumpTarget } = await import("../src/hooks/storeDefaults.ts");
const { SilanDaemonClient } = await import("../src/api/silanClient.ts");
const { MAIN_BRAIN_BOT } = await import("../src/types/domain.ts");

test("B-1: Exhaustive table-driven check across ALL 79 backend DAEMON_EVENT_TYPES + payload variants", () => {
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
    "collaboration.created": [],
    "collaboration.round_completed": ["spend"],
    "collaboration.evidence_rejected": ["spend"],
    "collaboration.paused_recoverable": [],
    "collaboration.resumed": [],
    "collaboration.stalled": [],
    "collaboration.completed": ["spend"],
    "collaboration.revoked": [],
    "collaboration.cancelled": [],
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

test("R2-B1: getLatestEventCursor fast path (1 req), 15,000+ log, rollback (15,000->12,345), and space-scoped empty events", async () => {
  const origFetch = globalThis.fetch;
  let trueLatest = 15_432;
  let filterAllEvents = false;
  let reqCount = 0;

  // Simulates exact daemon store.ts:170-180 + routes.ts:157-160 semantics
  globalThis.fetch = (async (input: string | URL | Request) => {
    reqCount += 1;
    const u = new URL(typeof input === "string" ? input : input.toString());
    const after = Number(u.searchParams.get("afterCursor") ?? "0");
    const limit = Number(u.searchParams.get("limit") ?? "100");
    const remaining = Math.max(0, trueLatest - after);
    const take = Math.min(limit, remaining);
    const hasMore = remaining > limit;
    const cursor = take > 0 ? after + take : Math.max(after, trueLatest);
    const events = filterAllEvents
      ? []
      : Array.from({ length: take }, (_, i) => ({
          cursor: after + i + 1,
          type: "memory.upserted",
          spaceId: "sp-other",
          authorityEpoch: 1,
          timestampMs: 1,
          payload: {},
        }));
    return new Response(JSON.stringify({ cursor, events, hasMore }), { status: 200 });
  }) as typeof fetch;

  try {
    const client = new SilanDaemonClient({ baseUrl: "http://127.0.0.1:4731" });

    // 1. Fresh login on 15,432-event DB (previously failed > 10,000!)
    reqCount = 0;
    const c1 = await client.getLatestEventCursor();
    assert.equal(c1, 15_432);
    assert.ok(reqCount <= 14, `expected O(log N) <= 14 requests, got ${reqCount}`);

    // 2. Fast path when cursor === 15,432 (must be strictly 1 request!)
    client.setCursor(15_432);
    reqCount = 0;
    const c2 = await client.getLatestEventCursor();
    assert.equal(c2, 15_432);
    assert.equal(reqCount, 1, "session fast path must take strictly 1 request");

    // 3. Rollback 15,432 -> 12,345 (e.g., backup.restored)
    trueLatest = 12_345;
    reqCount = 0;
    const c3 = await client.getLatestEventCursor();
    assert.equal(c3, 12_345);
    assert.ok(reqCount <= 10, `rollback binary search should be fast, got ${reqCount}`);

    // 4. Space-scoped session where events[] is always [] while hasMore is true
    filterAllEvents = true;
    trueLatest = 18_765;
    client.resetCursor();
    reqCount = 0;
    const c4 = await client.getLatestEventCursor();
    assert.equal(c4, 18_765, "must never stop early on space-filtered empty events[]");
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("R2-B2: setCursor rollback sends subscribe frame & WS reconnect ping/pong heals lower cursor", () => {
  const client = new SilanDaemonClient({ baseUrl: "http://127.0.0.1:4731" });
  client.setCursor(120);

  const sent: string[] = [];
  let reconnects = 0;
  let fakeWs: {
    readyState: number;
    send: (d: string) => void;
    close: () => void;
    onopen?: () => void;
    onclose?: () => void;
    onerror?: () => void;
    onmessage?: (evt: { data: string }) => void;
  } | null = null;

  const unsub = client.subscribeEvents(() => {}, {
    onReconnect: () => {
      reconnects += 1;
    },
    wsFactory: () => {
      fakeWs = {
        readyState: 1,
        send: (d: string) => sent.push(d),
        close: () => {},
      };
      return fakeWs as unknown as WebSocket;
    },
  });

  // Initial connect opens -> NOT a reconnect, no ping yet
  fakeWs!.onopen?.();
  assert.deepEqual(sent, []);
  assert.equal(reconnects, 0);

  // Explicit rollback via setCursor(15) sends subscribe { afterCursor: 15 } to open socket
  client.setCursor(15);
  assert.deepEqual(sent, [JSON.stringify({ type: "subscribe", afterCursor: 15 })]);

  // Advance cursor back to 90, simulate reconnect onopen + server pong { cursor: 12 }
  client.setCursor(90);
  sent.length = 0;
  fakeWs!.onopen?.();
  assert.equal(sent[0], JSON.stringify({ type: "ping" }), "reconnect onopen must send ping");
  assert.equal(reconnects, 1);

  fakeWs!.onmessage?.({ data: JSON.stringify({ type: "pong", cursor: 12 }) });
  assert.equal(client.getCursor(), 12, "pong with lower cursor must roll back local cursor");
  assert.equal(
    sent[1],
    JSON.stringify({ type: "subscribe", afterCursor: 12 }),
    "pong rollback must send subscribe to reset WsHub lastSentCursor",
  );
  assert.equal(reconnects, 2, "pong rollback must trigger snapshot heal callback");
  unsub();
});

test("R2-B3, R2-B4 & R2-NB1..3: loadedArchivedSpaceIds preserved across hydrate, explicit archived refresh, spend catch fallback, jump-with-filter & copy checks", async () => {
  // 1. hydrateFromDaemon preserves already-loaded archived space while keeping unopened archived space lazy
  const noteCalls: string[] = [];
  const fakeHydrateClient = {
    health: async () => ({ ok: true, version: "0.4.0" }),
    getAuthSession: async () => ({ authenticated: true, principal: "human", isHuman: true, spaceId: null }),
    listSpaces: async () => ({
      spaces: [
        { id: "sp-arch-loaded", name: "LoadedArch", mountedFolders: [], compartmentId: "c1", lifecycleState: "archived", isCodeSpace: false, updatedAtMs: 1 },
        { id: "sp-arch-cold", name: "ColdArch", mountedFolders: [], compartmentId: "c2", lifecycleState: "archived", isCodeSpace: false, updatedAtMs: 1 },
      ],
    }),
    listBots: async () => ({ bots: [] }),
    listMemories: async () => ({ entries: [], total: 0, limit: 200, offset: 0, hasMore: false }),
    listMemoryConflicts: async () => ({ conflicts: [] }),
    listCommitments: async () => ({ commitments: [] }),
    listEffects: async () => ({ effects: [] }),
    listSecrets: async () => ({ secrets: [] }),
    getPrivacyAudit: async () => null,
    getSpendSummary: async () => null,
    probeProviders: async () => null,
    getModelSettings: async () => null,
    listNotes: async (id: string) => {
      noteCalls.push(id);
      return { notes: [] };
    },
    listDeliberations: async () => ({ deliberations: [] }),
  };

  const hydrated = await hydrateFromDaemon(fakeHydrateClient as never, MAIN_BRAIN_BOT, {
    loadedArchivedSpaceIds: new Set(["sp-arch-loaded"]),
  });
  assert.equal(hydrated.state, "ready");
  assert.deepEqual(noteCalls, ["sp-arch-loaded"]);

  // 2. Explicit refreshSlices on archived space + spend catch fallback (R2-NB2)
  const batch = createEmptyBatch();
  addSlicesToBatch(batch, ["notes"], ["sp-arch-cold"], true);
  addSlicesToBatch(batch, ["spend"]);
  const incNoteCalls: string[] = [];
  const fallbackSpend = { dailySpentUsd: 3.5, budget: { dailyLimitUsd: 10, perTaskLimitUsd: 2 } };
  const patch = await fetchIncrementalSlices(
    {
      listNotes: async (id: string) => {
        incNoteCalls.push(id);
        return { notes: [] };
      },
      getSpendSummary: async () => {
        throw new Error("spend endpoint unavailable");
      },
    } as never,
    batch,
    {
      spaces: [
        { id: "sp-arch-cold", name: "ColdArch", monogram: "C", mountedFolders: [], lifecycleState: "archived" },
      ],
      bots: [MAIN_BRAIN_BOT],
      privacyAudit: { spend: fallbackSpend } as never,
    },
  );
  assert.deepEqual(incNoteCalls, ["sp-arch-cold"]);
  assert.deepEqual(patch.spendSummary, fallbackSpend);

  // 3. R2-B4: Jump to memory #55 while filter active -> deferred until filters cleared, then expands page >= 94
  const mems = Array.from({ length: 80 }, (_, i) => ({
    id: `m-${i + 1}`,
    status: "active" as const,
  }));
  const jump = { id: "m-55", nonce: 999 };
  assert.equal(resolveMemoryJumpTarget(mems, jump, null, "stale-query", null), null);
  assert.equal(resolveMemoryJumpTarget(mems, jump, null, "", "sp-other"), null);
  const resolved = resolveMemoryJumpTarget(mems, jump, null, "", null);
  assert.deepEqual(resolved, { nextTab: "active", neededLimit: 94, consumedNonce: 999 });
  assert.equal(resolveMemoryJumpTarget(mems, jump, 999, "", null), null);

  // 4. Source checks for R2-B4 render-phase reset, R2-NB1 canonicalRootsRef, R2-NB3 brand copy
  const kwSrc = fs.readFileSync(path.join(srcRoot, "features/knowledge/KnowledgeWorkspace.tsx"), "utf8");
  assert.match(kwSrc, /lastJumpNonce/, "KnowledgeWorkspace must reset filters synchronously in render via lastJumpNonce");
  const docSrc = fs.readFileSync(path.join(srcRoot, "components/workbench/DocumentSurface.tsx"), "utf8");
  assert.match(docSrc, /canonicalRootsRef/, "DocumentSurface must merge canonical mount roots into parentDirectory");
  const memSrc = fs.readFileSync(path.join(srcRoot, "features/knowledge/MemoryGovernancePane.tsx"), "utf8");
  assert.match(memSrc, /协作者私有舱/);
  assert.match(memSrc, /协作者空间舱/);
  assert.doesNotMatch(memSrc, /Bot 私有舱|Bot 空间舱/);
});
