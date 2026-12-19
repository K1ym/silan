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
const { applyDaemonEventToQueryClient, planDaemonEventInvalidation } = await import(
  "../src/lib/wsQueryPatcher.ts"
);
const { queryKeys } = await import("../src/lib/queryKeys.ts");
const { createSilanQueryClient } = await import("../src/lib/queryClient.ts");
const { seedBootstrapChildCaches } = await import("../src/hooks/useWorkspaceQueries.ts");
const { clearSectionErrorKeys, mergeMapIfChanged, sameJsonValue } = await import(
  "../src/hooks/daemonSlices.ts"
);
const { hydrateFromDaemon } = await import("../src/hooks/daemonHydrate.ts");
const { resolveMemoryJumpTarget } = await import("../src/hooks/storeDefaults.ts");
const { SilanDaemonClient } = await import("../src/api/silanClient.ts");
const { useStreamStore } = await import("../src/stores/useStreamStore.ts");
const { useUiStore } = await import("../src/stores/useUiStore.ts");
const { MAIN_BRAIN_BOT } = await import("../src/types/domain.ts");

function makeBootstrapFixture(overrides?: Partial<Record<string, unknown>>) {
  return {
    generatedAtMs: Date.now(),
    includeArchived: true,
    cursor: 42,
    health: { ok: true, status: "ready", version: "0.4.0-waveB-backend", chainValid: true, authorityEpoch: 1, latestCursor: 42 },
    session: { authenticated: true as const, principal: "human", isHuman: true, spaceId: null },
    counts: {
      activeSpaces: 1, archivedSpaces: 1, activeBots: 0, archivedBots: 0,
      pendingApprovals: 0, openCommitments: 0, overdueCommitments: 0,
      pendingConflicts: 0, unackedDriftAlerts: 0, activeMarginNotes: 0, activePairedDevices: 0,
    },
    spaces: [
      {
        id: "sp-active", name: "Active", status: "active" as const, mountedFolders: [], compartmentId: "c1",
        lifecycleState: "active" as const, archivedAtMs: null, isCodeSpace: false, tags: [], createdAtMs: 1, updatedAtMs: 1,
        mountedBotIds: [],
        counts: { notes: 0, deliberations: 0, mandates: 0, workstreams: 0, bots: 0, openCommitments: 0, conversations: 0, unackedDriftAlerts: 0 },
      },
      {
        id: "sp-archived", name: "Archived", status: "active" as const, mountedFolders: [], compartmentId: "c2",
        lifecycleState: "archived" as const, archivedAtMs: 1, isCodeSpace: false, tags: [], createdAtMs: 1, updatedAtMs: 1,
        mountedBotIds: [],
        counts: { notes: 0, deliberations: 0, mandates: 0, workstreams: 0, bots: 0, openCommitments: 0, conversations: 0, unackedDriftAlerts: 0 },
      },
    ],
    bots: [],
    approvals: { pendingCount: 0, items: [] },
    commitments: { openCount: 0, overdueCount: 0, dueSoonCount: 0, items: [] },
    notifications: { pendingConflictCount: 0, unackedDriftAlertCount: 0, activeMarginNoteCount: 0, pendingConflicts: [], unackedDriftAlerts: [] },
    recentThreads: [],
    spend: { utcDay: "2026-12-19", dailySpentUsd: 0, remainingDailyUsd: 10, totalSpentUsd: 0, budget: { dailyLimitUsd: 10, perTaskLimitUsd: 2 } },
    modelSettings: { settings: { defaultProvider: null, defaultModelId: null, customGateways: [] }, activeDefaultModel: null },
    vaultSummary: {
      globalSecretCount: 0,
      activeSecrets: [
        { id: "sec-arch", name: "ARCHIVED_TOKEN", kind: "api_key", spaceId: "sp-archived", version: 1, revoked: false, updatedAtMs: Date.now() },
      ],
    },
    activeSpaceSnapshot: null,
    ...overrides,
  };
}

test("B-1 & Step1-WS: Exhaustive 1-to-1 check across ALL 70 backend DAEMON_EVENT_TYPES + collaboration.* + payload escalations", () => {
  const spKey = queryKeys.spaceSnapshot("sp-1");
  const expectedByType: Record<string, { fullReset?: boolean; keys: readonly (readonly unknown[])[] }> = {
    "daemon.started": { keys: [] },
    "secret.scan_blocked": { keys: [] },
    "backup.exported": { keys: [] },
    "backup.open_exported": { keys: [] },
    "clip.created": { keys: [] },
    "spend.recorded": { keys: [queryKeys.spend] },
    "isolated_run.created": { keys: [queryKeys.spend] },
    "isolated_run.executed": { keys: [queryKeys.spend] },
    "isolated_run.revealed": { keys: [queryKeys.spend] },
    "isolated_run.shredded": { keys: [queryKeys.spend] },
    "memory.upserted": { keys: [queryKeys.memories] },
    "memory.suppressed": { keys: [queryKeys.memories] },
    "memory.consolidated": { keys: [queryKeys.memories] },
    "memory.consolidation_undone": { keys: [queryKeys.memories] },
    "memory.archived": { keys: [queryKeys.memories] },
    "memory.woken": { keys: [queryKeys.memories] },
    "memory.deleted": { keys: [queryKeys.memories] },
    "memory.suppression_deleted": { keys: [queryKeys.memories] },
    "provenance.linked": { keys: [queryKeys.memories] },
    "preference.recorded": { keys: [queryKeys.memories] },
    "note.created": { keys: [spKey] },
    "note.updated": { keys: [spKey] },
    "note.deleted": { keys: [spKey] },
    "margin_note.created": { keys: [spKey] },
    "margin_note.updated": { keys: [spKey] },
    "deliberation.created": { keys: [spKey] },
    "deliberation.flipped": { keys: [spKey] },
    "mandate.created": { keys: [spKey] },
    "mandate.flipped": { keys: [spKey] },
    "synthesis.created": { keys: [spKey] },
    "synthesis.revised": { keys: [spKey] },
    "tension.extracted": { keys: [spKey] },
    "workstream.bound": { keys: [spKey] },
    "workstream.archived": { keys: [spKey] },
    "workstream.acked": { keys: [spKey] },
    "contract.changed": { keys: [spKey] },
    "commitment.created": { keys: [queryKeys.commitments, spKey] },
    "commitment.updated": { keys: [queryKeys.commitments, spKey] },
    "effect.prepared": { keys: [queryKeys.effects] },
    "effect.authorized": { keys: [queryKeys.effects] },
    "effect.dispatched": { keys: [queryKeys.effects] },
    "effect.cancelled": { keys: [queryKeys.effects] },
    "effect.reconciled": { keys: [queryKeys.effects] },
    "runtime.turn": { keys: [queryKeys.threads, queryKeys.spend, queryKeys.memories] },
    "runtime.reflected": { keys: [queryKeys.commitments, queryKeys.memories, spKey] },
    "playbook.executed": { keys: [queryKeys.threads, queryKeys.spend, queryKeys.memories] },
    "conversation.deleted": { keys: [queryKeys.threads] },
    "settings.model_updated": { keys: [queryKeys.modelSettings, queryKeys.onboardingProbe] },
    "secret.stored": { keys: [queryKeys.secrets, queryKeys.onboardingProbe] },
    "secret.rotated": { keys: [queryKeys.secrets, queryKeys.onboardingProbe] },
    "secret.revoked": { keys: [queryKeys.secrets, queryKeys.onboardingProbe] },
    "ime.paired": { keys: [queryKeys.privacyAudit] },
    "ime.device_revoked": { keys: [queryKeys.privacyAudit] },
    "ime.event_ingested": { keys: [queryKeys.privacyAudit, queryKeys.memories, queryKeys.commitments] },
    "space.created": { keys: [queryKeys.workspaceBootstrap, spKey] },
    "space.updated": { keys: [queryKeys.workspaceBootstrap, spKey] },
    "space.deleted": { keys: [queryKeys.workspaceBootstrap, spKey] },
    "space.archived": { keys: [queryKeys.workspaceBootstrap, spKey] },
    "space.woken": { keys: [queryKeys.workspaceBootstrap, spKey] },
    "bot.created": { keys: [queryKeys.workspaceBootstrap] },
    "bot.updated": { keys: [queryKeys.workspaceBootstrap] },
    "bot.archived": { keys: [queryKeys.workspaceBootstrap] },
    "bot.woken": { keys: [queryKeys.workspaceBootstrap] },
    "space_bot.attached": { keys: [queryKeys.workspaceBootstrap, spKey] },
    "space_bot.updated": { keys: [queryKeys.workspaceBootstrap, spKey] },
    "space_bot.detached": { keys: [queryKeys.workspaceBootstrap, spKey] },
    "compartment.shredded": { keys: [queryKeys.workspaceBootstrap, queryKeys.privacyAudit, spKey] },
    "hold.placed": { keys: [queryKeys.workspaceBootstrap, queryKeys.privacyAudit, spKey] },
    "hold.released": { keys: [queryKeys.workspaceBootstrap, queryKeys.privacyAudit, spKey] },
    "backup.restored": { fullReset: true, keys: [] },
  };

  assert.equal(
    Object.keys(expectedByType).length,
    DAEMON_EVENT_TYPES.length,
    "expectedByType table must stay in 1-to-1 lockstep with packages/contracts DAEMON_EVENT_TYPES",
  );

  for (const evType of DAEMON_EVENT_TYPES) {
    const got = planDaemonEventInvalidation({
      cursor: 1,
      type: evType,
      spaceId: "sp-1",
      authorityEpoch: 1,
      timestampMs: Date.now(),
      payload: {},
    });
    assert.equal(got.fullReset, expectedByType[evType].fullReset === true, `fullReset mismatch for '${evType}'`);
    assert.deepEqual(got.keys, expectedByType[evType].keys, `Event type '${evType}' mapped unexpectedly`);
  }

  // Payload-conditional escalations & Wave C collaboration.* future-proofing
  assert.deepEqual(
    planDaemonEventInvalidation({
      cursor: 2, type: "runtime.turn", spaceId: "sp-1", authorityEpoch: 1, timestampMs: Date.now(),
      payload: { autoAttachedBot: true },
    }),
    { fullReset: false, keys: [queryKeys.workspaceBootstrap, spKey] },
  );
  assert.deepEqual(
    planDaemonEventInvalidation({
      cursor: 3, type: "ime.device_revoked", spaceId: null, authorityEpoch: 1, timestampMs: Date.now(),
      payload: { shredded: true },
    }),
    { fullReset: false, keys: [queryKeys.workspaceBootstrap, queryKeys.privacyAudit] },
  );
  assert.deepEqual(
    planDaemonEventInvalidation({
      cursor: 4, type: "collaboration.run_completed", spaceId: "sp-1", authorityEpoch: 1, timestampMs: Date.now(),
      payload: {},
    }),
    { fullReset: false, keys: [queryKeys.collaboration("sp-1")] },
  );

  // Verify applyDaemonEventToQueryClient triggers fullReset callback + invalidateQueries() on backup.restored
  const invalidated: unknown[] = [];
  let resets = 0;
  const fakeQc = {
    invalidateQueries: async (arg?: { queryKey?: readonly unknown[] }) => {
      invalidated.push(arg?.queryKey ?? "__ALL__");
    },
  };
  applyDaemonEventToQueryClient(
    fakeQc,
    { cursor: 5, type: "backup.restored", spaceId: null, authorityEpoch: 1, timestampMs: Date.now(), payload: {} },
    { onFullReset: () => { resets += 1; } },
  );
  assert.equal(resets, 1);
  assert.deepEqual(invalidated, ["__ALL__"]);
});

test("B-2 & NB-2: clearSectionErrorKeys & per-key mergeMapIfChanged preserve identity references", () => {
  const cleared = clearSectionErrorKeys(["memories", "spend"])({
    memories: "HTTP 500",
    spend: "HTTP 500",
    effects: "HTTP 403",
  });
  assert.deepEqual(cleared, { effects: "HTTP 403" });

  const arrA = [{ id: "1" }];
  const arrB = [{ id: "2" }];
  const curMap = { a: arrA, b: arrB };
  assert.equal(mergeMapIfChanged({ a: [{ id: "1" }] })(curMap), curMap);
  const updatedMap = mergeMapIfChanged({ b: [{ id: "2b" }] })(curMap);
  assert.equal(updatedMap.a, arrA, "unchanged key must preserve exact reference");
  assert.notEqual(updatedMap.b, arrB);
  assert.equal(sameJsonValue(arrA, [{ id: "1" }]), true);
});

test("B-3, B-4 & Step1-Bootstrap: Single-request bootstrap?includeArchived=true preserves archived Vault keys, self-heals 404/410 stale activeSpaceId & cursor rollback, and seeds QueryClient caches", async () => {
  const callPaths: string[] = [];
  let hostCursor = 42;
  let staleStatus: 404 | 410 = 410;
  const origFetch = globalThis.fetch;

  globalThis.fetch = (async (input: string | URL | Request) => {
    const u = new URL(typeof input === "string" ? input : input.toString());
    const p = u.pathname + u.search;
    callPaths.push(p);
    if (u.pathname === "/api/workspace/bootstrap") {
      if (u.searchParams.get("activeSpaceId") === "sp-shredded") {
        return new Response(
          JSON.stringify({ error: staleStatus === 410 ? "CompartmentShredded" : "SpaceNotFound" }),
          { status: staleStatus },
        );
      }
      return new Response(JSON.stringify(makeBootstrapFixture({ cursor: hostCursor })), { status: 200 });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }) as typeof fetch;

  try {
    const client = new SilanDaemonClient({ baseUrl: "http://127.0.0.1:4731" });

    // 1. Cold bootstrap executes strictly 1 HTTP request with includeArchived=true, aligns cursor, keeps archived secret
    const res1 = await hydrateFromDaemon(client, MAIN_BRAIN_BOT);
    assert.equal(res1.state, "ready");
    assert.equal(callPaths.length, 1, "cold hydrate must execute strictly 1 HTTP request");
    assert.equal(callPaths[0], "/api/workspace/bootstrap?includeArchived=true&includeFiles=false");
    assert.equal(client.getCursor(), 42);
    if (res1.state === "ready") {
      assert.equal(res1.snapshot.vaultKeys.some((k) => k.id === "sec-arch"), true, "archived Vault secret must stay visible");
      assert.equal("sp-archived" in res1.snapshot.notesBySpace, false, "archived space notes stay lazy");
    }

    // 2. 410 CompartmentShredded stale activeSpaceId recovers automatically without deadlock
    callPaths.length = 0;
    staleStatus = 410;
    const recovered410 = await client.getWorkspaceBootstrap({ activeSpaceId: "sp-shredded" });
    assert.equal(recovered410.clearedStaleSpaceId, true);
    assert.deepEqual(callPaths, [
      "/api/workspace/bootstrap?includeArchived=true&includeFiles=false&activeSpaceId=sp-shredded",
      "/api/workspace/bootstrap?includeArchived=true&includeFiles=false",
    ]);

    // 3. 404 SpaceNotFound stale activeSpaceId also recovers automatically
    callPaths.length = 0;
    staleStatus = 404;
    const recovered404 = await client.getWorkspaceBootstrap({ activeSpaceId: "sp-shredded" });
    assert.equal(recovered404.clearedStaleSpaceId, true);
    assert.equal(callPaths.length, 2);

    // 4. Cursor rollback (42 -> 12 after backup.restored) heals cleanly via bootstrap.cursor
    hostCursor = 12;
    const res2 = await hydrateFromDaemon(client, MAIN_BRAIN_BOT);
    assert.equal(res2.state, "ready");
    assert.equal(client.getCursor(), 12);

    // 5. seedBootstrapChildCaches populates child QueryClient caches so zero duplicate requests fire
    const qc = createSilanQueryClient();
    try {
      seedBootstrapChildCaches(qc, recovered410.data);
      assert.ok(qc.getQueryData(queryKeys.spend));
      assert.ok(qc.getQueryData(queryKeys.secrets));
      assert.ok(qc.getQueryData(queryKeys.effects));
      assert.ok(qc.getQueryData(queryKeys.commitments));
      assert.ok(qc.getQueryData(queryKeys.threads));
    } finally {
      qc.clear();
    }
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("B-5, B-6, B-7 & NB-1..5: LOC ratchets (wsQueryPatcher <= 100, daemonIncremental <= 100), zero skipInitialReplay, nonce jump, race guards & copy hygiene", () => {
  const patcherLines = fs.readFileSync(path.join(srcRoot, "lib/wsQueryPatcher.ts"), "utf8").split("\n").length;
  assert.ok(patcherLines <= 100, `wsQueryPatcher.ts must stay <= 100 LOC, got ${patcherLines}`);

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
          cursor: after + i + 1, type: "memory.upserted", spaceId: "sp-other",
          authorityEpoch: 1, timestampMs: 1, payload: {},
        }));
    return new Response(JSON.stringify({ cursor, events, hasMore }), { status: 200 });
  }) as typeof fetch;

  try {
    const client = new SilanDaemonClient({ baseUrl: "http://127.0.0.1:4731" });
    reqCount = 0;
    assert.equal(await client.getLatestEventCursor(), 15_432);
    assert.ok(reqCount <= 14, `expected O(log N) <= 14 requests, got ${reqCount}`);

    client.setCursor(15_432);
    reqCount = 0;
    assert.equal(await client.getLatestEventCursor(), 15_432);
    assert.equal(reqCount, 1, "session fast path must take strictly 1 request");

    trueLatest = 12_345;
    reqCount = 0;
    assert.equal(await client.getLatestEventCursor(), 12_345);
    assert.ok(reqCount <= 10, `rollback binary search should be fast, got ${reqCount}`);

    filterAllEvents = true;
    trueLatest = 18_765;
    client.resetCursor();
    assert.equal(await client.getLatestEventCursor(), 18_765);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("R2-B2 & Step1-PartySocket: Fresh single-use WS ticket on EVERY connect & reconnect, ping/pong rollback + subscribe, and 401 halt", async () => {
  const origFetch = globalThis.fetch;
  let ticketSeq = 0;
  let ticketStatus = 201;

  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.endsWith("/api/ws/ticket")) {
      if (ticketStatus !== 201) {
        return new Response(JSON.stringify({ error: "Unauthorized" }), { status: ticketStatus });
      }
      ticketSeq += 1;
      return new Response(
        JSON.stringify({ ticket: `wst_single_use_${ticketSeq}`, expiresAtMs: Date.now() + 30_000 }),
        { status: 201 },
      );
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }) as typeof fetch;

  const createdSockets: MockWs[] = [];
  class MockWs extends EventTarget {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    readyState = 0;
    binaryType = "blob";
    url: string;
    sent: string[] = [];
    constructor(url: string) {
      super();
      this.url = url;
      createdSockets.push(this);
    }
    send(data: string) { this.sent.push(data); }
    close() { this.readyState = 3; }
    emitOpen() {
      this.readyState = 1;
      this.dispatchEvent(new Event("open"));
    }
    emitMessage(data: string) {
      this.dispatchEvent(new MessageEvent("message", { data }));
    }
    emitClose() {
      this.readyState = 3;
      this.dispatchEvent(new Event("close"));
    }
  }

  const waitForSockets = async (count: number) => {
    for (let i = 0; i < 40 && createdSockets.length < count; i += 1) {
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.ok(createdSockets.length >= count, `expected at least ${count} sockets, got ${createdSockets.length}`);
  };

  try {
    const client = new SilanDaemonClient({ baseUrl: "http://127.0.0.1:4731" });
    client.setCursor(120);

    const rollbacks: number[] = [];
    let reconnects = 0;
    const unsub = client.subscribeEvents(() => {}, {
      WebSocket: MockWs,
      minReconnectionDelay: 15,
      maxReconnectionDelay: 25,
      onReconnect: () => { reconnects += 1; },
      onCursorRollback: (cursor) => { rollbacks.push(cursor); },
    });

    // 1. Initial connect fetches ticket #1 and sends ping on open
    await waitForSockets(1);
    const ws1 = createdSockets[0];
    assert.equal(ws1.url, "ws://127.0.0.1:4731/ws?afterCursor=120&ticket=wst_single_use_1");
    ws1.emitOpen();
    assert.deepEqual(ws1.sent, [JSON.stringify({ type: "ping" })]);
    assert.equal(reconnects, 0);

    // 2. Explicit setCursor(15) rollback sends subscribe { afterCursor: 15 }
    client.setCursor(15);
    assert.equal(ws1.sent[1], JSON.stringify({ type: "subscribe", afterCursor: 15 }));

    // 3. Advance cursor to 90, close ws1 -> PartySocket fetches FRESH ticket #2 on reconnect!
    client.setCursor(90);
    ws1.emitClose();
    await waitForSockets(2);
    const ws2 = createdSockets[1];
    assert.equal(
      ws2.url,
      "ws://127.0.0.1:4731/ws?afterCursor=90&ticket=wst_single_use_2",
      "reconnect MUST fetch a fresh single-use ticket instead of reusing ticket #1",
    );
    ws2.emitOpen();
    assert.equal(ws2.sent[0], JSON.stringify({ type: "ping" }));
    assert.equal(reconnects, 1);

    // 4. Server pong with lower cursor (12 < 90) rolls back cursor, sends subscribe, invokes onCursorRollback
    ws2.emitMessage(JSON.stringify({ type: "pong", cursor: 12 }));
    assert.equal(client.getCursor(), 12);
    assert.equal(ws2.sent[1], JSON.stringify({ type: "subscribe", afterCursor: 12 }));
    assert.deepEqual(rollbacks, [12]);
    unsub();

    // 5. 401 on /api/ws/ticket stops reconnection and fires onAuthExpired
    ticketStatus = 401;
    let authExpiredHits = 0;
    const beforeCount = createdSockets.length;
    const unsub2 = client.subscribeEvents(() => {}, {
      WebSocket: MockWs,
      minReconnectionDelay: 10,
      maxReconnectionDelay: 15,
      onAuthExpired: () => { authExpiredHits += 1; },
    });
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(authExpiredHits, 1, "401 on ws ticket must invoke onAuthExpired once and halt");
    assert.equal(createdSockets.length, beforeCount, "must not open WS socket after 401 ticket failure");
    unsub2();
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("Step1-SSE & Zustand: eventsource-parser split-chunk CJK SSE streaming + useStreamStore RAF-coalesced per-thread isolation + useUiStore", async () => {
  // 1. Spec-compliant SSE parsing across arbitrary split UTF-8/CRLF boundaries
  const origFetch = globalThis.fetch;
  const rawSse = [
    'event: meta\r\ndata: {"turnId":"t-1","conversationId":"c-1"}\r\n\r\n',
    'event: thinking_delta\ndata: {"delta":"思考中…"}\n\n',
    'event: text_delta\ndata: {"delta":"你好，思兰"}\n\n',
    'event: tool_call\ndata: {"toolCall":{"name":"read_note","args":{"id":"n1"}}}\n\n',
    'event: done\ndata: {"turnId":"t-1","replyText":"你好，思兰"}\n\n',
  ].join("");
  const bytes = new TextEncoder().encode(rawSse);

  globalThis.fetch = (async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        // Slice into tiny 7-byte chunks splitting mid-UTF-8 multibyte chars and CRLF lines!
        for (let i = 0; i < bytes.length; i += 7) {
          controller.enqueue(bytes.slice(i, i + 7));
        }
        controller.close();
      },
    });
    return new Response(stream, {
      status: 200,
      headers: { "content-type": "text/event-stream; charset=utf-8" },
    });
  }) as typeof fetch;

  try {
    const client = new SilanDaemonClient({ baseUrl: "http://127.0.0.1:4731" });
    const received: unknown[] = [];
    await client.streamRuntimeTurn({ spaceId: "sp-1", prompt: "测试" }, (ev) => received.push(ev));
    assert.deepEqual(received, [
      { type: "meta", data: { turnId: "t-1", conversationId: "c-1" } },
      { type: "thinking_delta", delta: "思考中…" },
      { type: "text_delta", delta: "你好，思兰" },
      { type: "tool_call", toolCall: { name: "read_note", args: { id: "n1" } } },
      { type: "done", data: { turnId: "t-1", replyText: "你好，思兰" } },
    ]);
  } finally {
    globalThis.fetch = origFetch;
  }

  // 2. useStreamStore RAF-coalesced per-thread isolation (0 unrelated subscriber updates)
  useStreamStore.getState().resetAll();
  const origRaf = globalThis.requestAnimationFrame;
  const origCancelRaf = globalThis.cancelAnimationFrame;
  const rafQueue: FrameRequestCallback[] = [];
  globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
    rafQueue.push(cb);
    return rafQueue.length;
  }) as typeof requestAnimationFrame;
  globalThis.cancelAnimationFrame = (() => {}) as typeof cancelAnimationFrame;

  try {
    useStreamStore.getState().startStream("thread-A", { turnId: "t-a", spaceId: "sp-1" });
    useStreamStore.getState().startStream("thread-B", { turnId: "t-b", spaceId: "sp-2" });

    let prevA = useStreamStore.getState().buffers["thread-A"];
    let prevB = useStreamStore.getState().buffers["thread-B"];
    let commitsA = 0;
    let commitsB = 0;
    const unsub = useStreamStore.subscribe((state) => {
      if (state.buffers["thread-A"] !== prevA) {
        prevA = state.buffers["thread-A"];
        commitsA += 1;
      }
      if (state.buffers["thread-B"] !== prevB) {
        prevB = state.buffers["thread-B"];
        commitsB += 1;
      }
    });

    // Push 10 text deltas + 5 thinking deltas in a single frame -> 0 immediate commits, 1 scheduled RAF
    for (let i = 0; i < 10; i += 1) useStreamStore.getState().appendTextDelta("thread-A", `字${i}`);
    for (let i = 0; i < 5; i += 1) useStreamStore.getState().appendThinkingDelta("thread-A", `想${i}`);
    assert.equal(commitsA, 0, "deltas must buffer until animation frame");
    assert.equal(rafQueue.length, 1, "multiple deltas in one frame must coalesce into 1 RAF");

    // Fire RAF -> strictly 1 commit on thread-A, 0 commits on thread-B (exact ref preserved!)
    rafQueue.shift()!(16);
    assert.equal(commitsA, 1);
    assert.equal(commitsB, 0, "unrelated thread-B must receive 0 commits");
    assert.equal(useStreamStore.getState().buffers["thread-A"].text, "字0字1字2字3字4字5字6字7字8字9");
    assert.equal(useStreamStore.getState().buffers["thread-A"].thinking, "想0想1想2想3想4");

    unsub();
    useStreamStore.getState().resetAll();
  } finally {
    globalThis.requestAnimationFrame = origRaf;
    globalThis.cancelAnimationFrame = origCancelRaf;
  }

  // 3. useUiStore clamps workbenchWidth (296..560) and toggles perfMode
  useUiStore.getState().resetUi();
  useUiStore.getState().setWorkbenchWidth(900);
  assert.equal(useUiStore.getState().workbenchWidth, 560);
  useUiStore.getState().setWorkbenchWidth(100);
  assert.equal(useUiStore.getState().workbenchWidth, 296);
  useUiStore.getState().setPerfMode("smooth");
  assert.equal(useUiStore.getState().perfMode, "smooth");
  useUiStore.getState().setPerfMode("balanced");
});

test("R2-B4 & R2-NB1..3: jump-with-filter deferred resolution & source hygiene checks", () => {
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

  const kwSrc = fs.readFileSync(path.join(srcRoot, "features/knowledge/KnowledgeWorkspace.tsx"), "utf8");
  assert.match(kwSrc, /lastJumpNonce/, "KnowledgeWorkspace must reset filters synchronously in render via lastJumpNonce");
  const docSrc = fs.readFileSync(path.join(srcRoot, "components/workbench/DocumentSurface.tsx"), "utf8");
  assert.match(docSrc, /canonicalRootsRef/, "DocumentSurface must merge canonical mount roots into parentDirectory");
  const memSrc = fs.readFileSync(path.join(srcRoot, "features/knowledge/MemoryGovernancePane.tsx"), "utf8");
  assert.match(memSrc, /协作者私有舱/);
  assert.match(memSrc, /协作者空间舱/);
  assert.doesNotMatch(memSrc, /Bot 私有舱|Bot 空间舱/);
});
