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

const { QueryObserver } = await import("@tanstack/react-query");
const { DAEMON_EVENT_TYPES } = await import("../../../packages/contracts/src/runtime.ts");
const { applyDaemonEventToQueryClient, planDaemonEventInvalidation } = await import(
  "../src/lib/wsQueryPatcher.ts"
);
const { queryKeys } = await import("../src/lib/queryKeys.ts");
const { createSilanQueryClient } = await import("../src/lib/queryClient.ts");
const {
  refetchLoadedSpaceSnapshots,
  refreshWorkspaceBootstrap,
  seedBootstrapChildCaches,
} = await import("../src/hooks/useWorkspaceQueries.ts");
const { mapSlicesToQueryKeys } = await import("../src/hooks/daemonIncremental.ts");
const { runLoginSession } = await import("../src/hooks/daemonActions.ts");
const {
  clearSectionErrorKeys,
  matchesPaletteQuery,
  mergeMapIfChanged,
  mergeWorkspaceCommitments,
  mergeWorkspaceEffects,
  pruneMapByKeys,
  sameJsonValue,
  selectSpacesToWarm,
} = await import("../src/hooks/daemonSlices.ts");
const { hydrateFromDaemon } = await import("../src/hooks/daemonHydrate.ts");
const {
  prefersReducedMotion,
  readInitialQuery,
  resolveMemoryJumpTarget,
  scrubSettingsViewFromUrl,
  scrubStaleSpaceFromUrl,
} = await import("../src/hooks/storeDefaults.ts");
const { translateModelError } = await import("../src/lib/modelErrorTranslator.ts");
const { consumeSseStream, SilanDaemonClient } = await import("../src/api/silanClient.ts");
const { useStreamStore } = await import("../src/stores/useStreamStore.ts");
const { hydrateUiDomPreferences, useUiStore } = await import("../src/stores/useUiStore.ts");
const { MAIN_BRAIN_BOT } = await import("../src/types/domain.ts");

function makeBootstrapFixture(overrides?: Partial<Record<string, unknown>>) {
  return {
    generatedAtMs: Date.now(),
    includeArchived: true,
    cursor: 42,
    health: { ok: true, status: "ready", version: "0.4.0", chainValid: true, authorityEpoch: 1, latestCursor: 42 },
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

test("B-1 & Step1-WS: Exhaustive 1-to-1 check across ALL 99 backend DAEMON_EVENT_TYPES + payload escalations", () => {
  const spKey = queryKeys.spaceSnapshot("sp-1");
  const colKeys = [queryKeys.collaboration("sp-1"), queryKeys.spend];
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
    "effect.prepared": { keys: [queryKeys.effects, queryKeys.workspaceBootstrap] },
    "effect.authorized": { keys: [queryKeys.effects, queryKeys.workspaceBootstrap] },
    "effect.dispatched": { keys: [queryKeys.effects, queryKeys.workspaceBootstrap] },
    "effect.cancelled": { keys: [queryKeys.effects, queryKeys.workspaceBootstrap] },
    "effect.reconciled": { keys: [queryKeys.effects, queryKeys.workspaceBootstrap] },
    "runtime.turn": { keys: [queryKeys.workspaceBootstrap, queryKeys.spend, queryKeys.memories, spKey] },
    "runtime.reflected": { keys: [queryKeys.commitments, queryKeys.memories, spKey] },
    "playbook.executed": { keys: [queryKeys.workspaceBootstrap, queryKeys.spend, queryKeys.memories, spKey] },
    "playbook.v2_created": { keys: [spKey] },
    "playbook.v2_run_completed": { keys: [queryKeys.workspaceBootstrap, queryKeys.spend, queryKeys.memories, spKey] },
    "playbook.proposal_created": { keys: [spKey] },
    "playbook.version_published": { keys: [spKey] },
    "conversation.deleted": { keys: [queryKeys.workspaceBootstrap, spKey] },
    "settings.model_updated": { keys: [queryKeys.modelSettings, queryKeys.onboardingProbe] },
    "secret.stored": { keys: [queryKeys.workspaceBootstrap, queryKeys.onboardingProbe] },
    "secret.rotated": { keys: [queryKeys.workspaceBootstrap, queryKeys.onboardingProbe] },
    "secret.revoked": { keys: [queryKeys.workspaceBootstrap, queryKeys.onboardingProbe] },
    "secret.accident_scrubbed": { keys: [queryKeys.workspaceBootstrap, queryKeys.onboardingProbe] },
    "plan.created": { keys: [spKey] },
    "plan.step_verified": { keys: [spKey] },
    "plan.assumption_falsified": { keys: [spKey] },
    "plan.replanned": { keys: [spKey] },
    "plan.paused_epoch_flip": { keys: [spKey] },
    "plan.deliberation_flip_candidate": { keys: [spKey] },
    "trust_cell.auto_executed": { keys: [spKey] },
    "trust_cell.revoked": { keys: [spKey] },
    "workspace_grant.created": { keys: [spKey] },
    "workspace_grant.revoked": { keys: [spKey] },
    "connector.synced": { keys: [spKey] },
    "connector.draft_staged": { keys: [spKey] },
    "connector.dispatched": { keys: [spKey] },
    "s2.fiber_suspended": { keys: [queryKeys.effects, queryKeys.workspaceBootstrap, spKey] },
    "s2.fiber_resumed": { keys: [queryKeys.effects, queryKeys.workspaceBootstrap, spKey] },
    "batch_coedit.committed": { keys: [spKey] },
    "batch_coedit.rolled_back": { keys: [spKey] },
    "batch_coedit.undone": { keys: [spKey] },
    "executor.failover": { keys: [queryKeys.spend, spKey] },
    "mcp_memory.client_created": { keys: [queryKeys.privacyAudit] },
    "mcp_memory.client_revoked": { keys: [queryKeys.privacyAudit] },
    "mcp_memory.proposal_created": { keys: [queryKeys.privacyAudit, queryKeys.memories] },
    "mcp_memory.proposal_resolved": { keys: [queryKeys.privacyAudit, queryKeys.memories] },
    "shared_space.created": { keys: [queryKeys.workspaceBootstrap, spKey] },
    "shared_space.member_updated": { keys: [queryKeys.workspaceBootstrap, spKey] },
    "shared_space.key_rotated": { keys: [queryKeys.workspaceBootstrap, spKey] },
    "shared_space.excerpt_published": { keys: [queryKeys.workspaceBootstrap, queryKeys.privacyAudit, spKey] },
    "shared_space.tombstoned": { keys: [queryKeys.workspaceBootstrap, queryKeys.privacyAudit, spKey] },
    "shared_space.host_promoted": { keys: [queryKeys.workspaceBootstrap, spKey] },
    "node.paired": { keys: [queryKeys.workspaceBootstrap, spKey] },
    "node.lease_dispatched": { keys: [queryKeys.workspaceBootstrap, spKey] },
    "node.lease_revoked": { keys: [queryKeys.workspaceBootstrap, spKey] },
    "node.revoked": { keys: [queryKeys.workspaceBootstrap, spKey] },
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
    "collaboration.created": { keys: colKeys },
    "collaboration.round_completed": { keys: colKeys },
    "collaboration.evidence_rejected": { keys: colKeys },
    "collaboration.paused_recoverable": { keys: colKeys },
    "collaboration.resumed": { keys: colKeys },
    "collaboration.stalled": { keys: colKeys },
    "collaboration.completed": { keys: colKeys },
    "collaboration.revoked": { keys: colKeys },
    "collaboration.cancelled": { keys: colKeys },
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
  // Unscoped space thread events (spaceId === null) omit spaceSnapshot (FE1-NB3)
  assert.deepEqual(
    planDaemonEventInvalidation({
      cursor: 4, type: "conversation.deleted", spaceId: null, authorityEpoch: 1, timestampMs: Date.now(),
      payload: {},
    }),
    { fullReset: false, keys: [queryKeys.workspaceBootstrap] },
  );
  assert.deepEqual(
    planDaemonEventInvalidation({
      cursor: 4, type: "runtime.turn", spaceId: null, authorityEpoch: 1, timestampMs: Date.now(),
      payload: {},
    }),
    { fullReset: false, keys: [queryKeys.workspaceBootstrap, queryKeys.spend, queryKeys.memories] },
  );
  assert.deepEqual(
    planDaemonEventInvalidation({
      cursor: 4, type: "executor.failover", spaceId: null, authorityEpoch: 1, timestampMs: Date.now(),
      payload: {},
    }),
    { fullReset: false, keys: [queryKeys.spend] },
  );
  // Collaboration events invalidate both collaboration(spaceId) and spend (FE1-NB3)
  for (const colType of ["collaboration.round_completed", "collaboration.evidence_rejected", "collaboration.completed", "collaboration.run_completed"]) {
    assert.deepEqual(
      planDaemonEventInvalidation({
        cursor: 4, type: colType, spaceId: "sp-1", authorityEpoch: 1, timestampMs: Date.now(),
        payload: {},
      }),
      { fullReset: false, keys: [queryKeys.collaboration("sp-1"), queryKeys.spend] },
    );
  }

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

    // 5. seedBootstrapChildCaches populates only complete child caches (spend/modelSettings)
    // and MUST NOT clobber full commitments/effects caches with partial bootstrap subsets (FE1-B3, FE1-NB1)
    const qc = createSilanQueryClient();
    try {
      seedBootstrapChildCaches(qc, recovered410.data);
      assert.ok(qc.getQueryData(queryKeys.spend));
      assert.ok(qc.getQueryData(queryKeys.modelSettings));
      assert.equal(qc.getQueryData(queryKeys.effects), undefined, "must not seed partial approvals into effects cache");
      assert.equal(qc.getQueryData(queryKeys.commitments), undefined, "must not seed open-only commitments into commitments cache");
      assert.equal(qc.getQueryData(queryKeys.secrets), undefined, "secrets derived from bootstrap directly");
      assert.equal(qc.getQueryData(queryKeys.threads), undefined, "threads derived from bootstrap directly");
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
  assert.doesNotMatch(storeSrc, /useSecretsQuery|useThreadsQuery/, "duplicate bootstrap queries must be removed (FE1-NB1)");
  assert.doesNotMatch(storeSrc, /onReconnect\s*:/, "must not fire unconditional full invalidateQueries on WS reconnect (FE1-NB1)");

  const memPaneSrc = fs.readFileSync(path.join(srcRoot, "features/knowledge/MemoryGovernancePane.tsx"), "utf8");
  assert.match(memPaneSrc, /handledJumpNonceRef/, "MemoryGovernancePane must consume jump nonce once (B-5)");
  assert.match(memPaneSrc, /__global__/, "MemoryGovernancePane must support __global__ filter (NB-3)");
  assert.match(memPaneSrc, /__bot__/, "MemoryGovernancePane must support __bot__ filter (NB-3)");

  const docSrc = fs.readFileSync(path.join(srcRoot, "components/workbench/DocumentSurface.tsx"), "utf8");
  assert.match(docSrc, /mountedKeyRef/, "DocumentSurface must reset dirPath on mountedFolders change (B-6)");
  assert.match(docSrc, /fileReqSeqRef\.current \+= 1/, "DocumentSurface must invalidate in-flight file preview requests (B-6)");

  const wbSrc = fs.readFileSync(path.join(srcRoot, "features/space/FolderWorkbench.tsx"), "utf8");
  const earlyReturnPos = wbSrc.indexOf("if (!props.open) return null;");
  const innerPos = wbSrc.indexOf("function FolderWorkbenchInner");
  assert.ok(earlyReturnPos > 0 && earlyReturnPos < innerPos, "FolderWorkbench must return null before building inner JSX (NB-1)");
  const spaceWsSrc = fs.readFileSync(path.join(srcRoot, "features/space/SpaceWorkspace.tsx"), "utf8");
  assert.match(spaceWsSrc, /from\s+["']react-resizable-panels["']/, "SpaceWorkspace must use react-resizable-panels v4");
  assert.doesNotMatch(spaceWsSrc, /transition-\[width\]/);

  const mdSrc = fs.readFileSync(path.join(srcRoot, "components/stream/StreamingMarkdown.tsx"), "utf8");
  assert.doesNotMatch(mdSrc, /行代码/, "StreamingMarkdown must stay domain-neutral (NB-5)");
  const cmSrc = fs.readFileSync(path.join(srcRoot, "features/space/LazyCodeDiffSurface.tsx"), "utf8");
  assert.doesNotMatch(cmSrc, /行代码/, "LazyCodeDiffSurface must stay domain-neutral (NB-5)");

  const uiSrcRoot = path.resolve(srcRoot, "../../../packages/ui/src");
  const cssSrc = fs.readFileSync(path.join(srcRoot, "styles/foundation.css"), "utf8");
  assert.doesNotMatch(cssSrc, /\.cv-mem-group\b/, "unused .cv-mem-group selector must be removed (NB-5)");

  const logoSrc = fs.readFileSync(path.join(uiSrcRoot, "brand/SilanLogo.tsx"), "utf8");
  assert.doesNotMatch(logoSrc, /<feGaussianBlur\b/);
  const agentMotionCss = fs.readFileSync(path.join(uiSrcRoot, "styles/silan-agent-motion.css"), "utf8");
  assert.doesNotMatch(agentMotionCss, /\[data-agent-state="idle"\]\s+\.silan-totem-blink\s*\{[^}]*infinite/);
  const sidebarSrc = fs.readFileSync(path.join(srcRoot, "components/Sidebar.tsx"), "utf8");
  assert.doesNotMatch(sidebarSrc, /transition-\[width\]/);
  assert.doesNotMatch(wbSrc, /transition-\[width\]/);
  const materialsCss = fs.readFileSync(path.join(uiSrcRoot, "styles/materials.css"), "utf8");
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

test("FE1-B1: loginSession succeeds after cold-boot 401 (authLocked=true, disabled observer) via refreshWorkspaceBootstrap", async () => {
  const origFetch = globalThis.fetch;
  let authed = false;
  const requestedPaths: string[] = [];

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const u = new URL(typeof input === "string" ? input : input.toString());
    requestedPaths.push(`${init?.method ?? "GET"} ${u.pathname}`);
    if (u.pathname === "/api/auth/session" && init?.method === "POST") {
      authed = true;
      return new Response(
        JSON.stringify({ authenticated: true, principal: "human", isHuman: true, spaceId: null }),
        { status: 200 },
      );
    }
    if (u.pathname === "/api/workspace/bootstrap") {
      if (!authed) {
        return new Response(JSON.stringify({ error: "Unauthorized", message: "Auth required" }), { status: 401 });
      }
      return new Response(JSON.stringify(makeBootstrapFixture({ cursor: 77 })), { status: 200 });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }) as typeof fetch;

  const qc = createSilanQueryClient();
  const client = new SilanDaemonClient({ baseUrl: "http://127.0.0.1:4731" });
  // Simulate disabled useWorkspaceBootstrap observer while authLocked === true after cold-boot 401
  const observer = new QueryObserver(qc, {
    queryKey: queryKeys.workspaceBootstrap,
    enabled: false,
    queryFn: async () => (await client.getWorkspaceBootstrap()).data,
  });
  const unsub = observer.subscribe(() => {});

  try {
    // Confirm refetchQueries({ type: "active" }) alone skips disabled observer (reproducing FE1-B1 root cause)
    await qc.refetchQueries({ queryKey: queryKeys.workspaceBootstrap, type: "active" });
    assert.equal(qc.getQueryData(queryKeys.workspaceBootstrap), undefined);

    // runLoginSession calls refreshFromDaemon -> refreshWorkspaceBootstrap (queryClient.fetchQuery)
    const outcome = await runLoginSession(client, "valid-daemon-token", async () => {
      try {
        await refreshWorkspaceBootstrap({ queryClient: qc, client });
        return qc.getQueryData(queryKeys.workspaceBootstrap) !== undefined;
      } catch {
        return false;
      }
    });
    assert.equal(outcome.ok, true, "loginSession must succeed even while observer is still disabled pre-rerender");
    assert.ok(qc.getQueryData(queryKeys.workspaceBootstrap), "workspaceBootstrap cache must be populated");
    assert.equal(client.getCursor(), 77, "WS cursor must align to bootstrap cursor after login");
    assert.deepEqual(requestedPaths, ["POST /api/auth/session", "GET /api/workspace/bootstrap"]);
  } finally {
    unsub();
    qc.clear();
    globalThis.fetch = origFetch;
  }
});

test("FE1-B2 & R2-B3: post-shred residue prune, route-lazy cross-space & Bot 1v1 warming, and loaded archived space refetch", async () => {
  // 1. Post-shred/delete space residue pruning preserves unaffected references
  const noteA = [{ id: "n1" }];
  const noteShredded = [{ id: "n2" }];
  const mapBefore = { "sp-keep": noteA, "sp-shredded": noteShredded };
  const pruned = pruneMapByKeys(new Set(["sp-keep"]))(mapBefore);
  assert.deepEqual(Object.keys(pruned), ["sp-keep"]);
  assert.equal(pruned["sp-keep"], noteA, "surviving space reference must stay unchanged");
  assert.equal(pruneMapByKeys(new Set(["sp-keep"]))(pruned), pruned, "no-op prune must return exact map reference");

  // 2. Route-lazy warming: cold Home => [], Knowledge/Now/Cmd+K => active spaces with notes/delibs, Bot 1v1 => mounted active spaces
  const spaces = [
    {
      id: "sp-home", name: "Home", status: "active" as const, mountedFolders: [], compartmentId: "c1",
      lifecycleState: "active" as const, archivedAtMs: null, isCodeSpace: false, tags: [], createdAtMs: 1, updatedAtMs: 1,
      mountedBotIds: ["bot-red"],
      counts: { notes: 0, deliberations: 0, mandates: 0, workstreams: 0, bots: 1, openCommitments: 0, conversations: 0, unackedDriftAlerts: 0 },
    },
    {
      id: "sp-notes", name: "Notes", status: "active" as const, mountedFolders: [], compartmentId: "c2",
      lifecycleState: "active" as const, archivedAtMs: null, isCodeSpace: false, tags: [], createdAtMs: 1, updatedAtMs: 1,
      mountedBotIds: ["bot-red"],
      counts: { notes: 3, deliberations: 0, mandates: 0, workstreams: 0, bots: 1, openCommitments: 0, conversations: 0, unackedDriftAlerts: 0 },
    },
    {
      id: "sp-delib", name: "Delib", status: "active" as const, mountedFolders: [], compartmentId: "c3",
      lifecycleState: "active" as const, archivedAtMs: null, isCodeSpace: false, tags: [], createdAtMs: 1, updatedAtMs: 1,
      mountedBotIds: [],
      counts: { notes: 0, deliberations: 2, mandates: 0, workstreams: 0, bots: 0, openCommitments: 0, conversations: 0, unackedDriftAlerts: 0 },
    },
    {
      id: "sp-arch", name: "Archived", status: "active" as const, mountedFolders: [], compartmentId: "c4",
      lifecycleState: "archived" as const, archivedAtMs: 1, isCodeSpace: false, tags: [], createdAtMs: 1, updatedAtMs: 1,
      mountedBotIds: ["bot-red"],
      counts: { notes: 9, deliberations: 4, mandates: 0, workstreams: 0, bots: 1, openCommitments: 0, conversations: 0, unackedDriftAlerts: 0 },
    },
  ];
  const bots = [
    {
      id: "bot-red", name: "红队", handle: "red", personaPrompt: "audit", compartmentId: "cb1",
      lifecycleState: "active" as const, archivedAtMs: null, tags: [],
      disclosurePolicy: { shareWithBrain: false, shareOwnPrivateInSpaces: true, allowCrossSpaceRecall: false, maxDisclosureBits: 4096 },
      createdAtMs: 1, updatedAtMs: 1,
      mountedSpaceIds: ["sp-home", "sp-notes", "sp-arch"],
    },
  ];

  assert.deepEqual(selectSpacesToWarm({ spaces, bots, activeView: "home", commandOpen: false }), []);
  assert.deepEqual(selectSpacesToWarm({ spaces, bots, activeView: "space", commandOpen: false }), []);
  assert.deepEqual(
    selectSpacesToWarm({ spaces, bots, activeView: "knowledge", alreadyLoaded: new Set(["sp-home"]) }).sort(),
    ["sp-delib", "sp-notes"],
  );
  assert.deepEqual(
    selectSpacesToWarm({ spaces, bots, activeView: "now" }).sort(),
    ["sp-delib", "sp-notes"],
  );
  assert.deepEqual(
    selectSpacesToWarm({ spaces, bots, activeView: "home", commandOpen: true }).sort(),
    ["sp-delib", "sp-notes"],
  );
  assert.deepEqual(
    selectSpacesToWarm({ spaces, bots, activeView: "home", activeBotId: "bot-red" }).sort(),
    ["sp-home", "sp-notes"],
  );

  // 3. R2-B3: refetchLoadedSpaceSnapshots refetches loaded archived space with includeArchived=true,
  // skips unopened archived space, and skips shredded/removed spaces absent from validSpaceIds
  const fetchedCalls: { spaceId: string; includeArchived?: boolean }[] = [];
  const qc = createSilanQueryClient();
  try {
    const fakeClient = {
      getSpaceSnapshot: async (spaceId: string, opts?: { includeFiles?: boolean; includeArchived?: boolean }) => {
        fetchedCalls.push({ spaceId, includeArchived: opts?.includeArchived });
        return {
          cursor: 50, authorityEpoch: 1, includeArchived: true,
          space: {
            id: spaceId, name: spaceId, status: "active" as const, mountedFolders: [], compartmentId: `c-${spaceId}`,
            lifecycleState: "archived" as const, archivedAtMs: 1, isCodeSpace: false, tags: [], createdAtMs: 1, updatedAtMs: 1,
          },
          notes: [], files: { mountedFolders: [], included: false, available: false, multiMount: false, mounts: [] },
          memories: { entries: [], total: 0, limit: 50, offset: 0, hasMore: false },
          synthesis: null, deliberations: [], mandates: [], commitments: [], marginNotes: [],
          workstreams: [], driftAlerts: [], spaceBots: [], conversations: [], secrets: [],
          counts: { notes: 0, memories: 0, deliberations: 0, mandates: 0, commitments: 0, openCommitments: 0, marginNotes: 0, workstreams: 0, unackedDriftAlerts: 0, spaceBots: 0, conversations: 0, secrets: 0 },
        };
      },
    };
    const applied: string[] = [];
    await refetchLoadedSpaceSnapshots({
      queryClient: qc,
      client: fakeClient,
      spaceIds: new Set(["sp-arch-loaded", "sp-shredded", "sp-active-seeded"]),
      validSpaceIds: new Set(["sp-arch-loaded", "sp-arch-cold", "sp-active-seeded"]),
      skipSpaceId: "sp-active-seeded",
      onSnapshot: (snap) => applied.push(snap.space.id),
    });
    assert.deepEqual(fetchedCalls, [{ spaceId: "sp-arch-loaded", includeArchived: true }]);
    assert.deepEqual(applied, ["sp-arch-loaded"]);
  } finally {
    qc.clear();
  }

  // 4. FE1-NB1: mapSlicesToQueryKeys routes threads & secrets to workspaceBootstrap (single deduplicated call)
  assert.deepEqual(mapSlicesToQueryKeys(["threads", "secrets"]), [
    queryKeys.workspaceBootstrap,
    queryKeys.workspaceBootstrap,
  ]);
});

test("FE1-B3: mergeWorkspaceCommitments preserves cold fallback + active snapshot completed items + full list without clobber", () => {
  const openItem = {
    id: "cm-open", spaceId: "sp-1", title: "Open task", direction: "owed_by_me" as const,
    posture: "drive" as const, status: "accepted" as const, createdAtMs: 1, updatedAtMs: 1,
  };
  const doneItem = {
    id: "cm-done", spaceId: "sp-1", title: "Completed task", direction: "owed_by_me" as const,
    posture: "drive" as const, status: "fulfilled" as const, createdAtMs: 1, updatedAtMs: 2,
  };
  const releasedOtherSpace = {
    id: "cm-rel", spaceId: "sp-2", title: "Released task", direction: "owed_to_me" as const,
    posture: "watch" as const, status: "released" as const, createdAtMs: 1, updatedAtMs: 3,
  };

  // Cold fallback merges open bootstrap items with active space snapshot (including completed item)
  const coldMerged = mergeWorkspaceCommitments(undefined, [openItem], [openItem, doneItem]);
  assert.deepEqual(coldMerged.map((c) => c.id), ["cm-open", "cm-done"]);

  // Full commitments query preserves completed/released items across all spaces
  const fullMerged = mergeWorkspaceCommitments([openItem, doneItem, releasedOtherSpace], [openItem], [openItem], {
    fullUpdatedAt: 200,
    snapshotUpdatedAt: 100,
  });
  assert.deepEqual(fullMerged.map((c) => c.id), ["cm-open", "cm-done", "cm-rel"]);
});

test("FE1-B5: useStreamStore cancels scheduled RAF/timeout handles with zero leaks on immediate toolCall/complete/fail/clear/start", () => {
  useStreamStore.getState().resetAll();
  const origRaf = globalThis.requestAnimationFrame;
  const origCancelRaf = globalThis.cancelAnimationFrame;

  // 1. RAF mode: track live uncancelled handles strictly
  let nextId = 1;
  const activeRafs = new Map<number, FrameRequestCallback>();
  globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
    const id = nextId++;
    activeRafs.set(id, cb);
    return id;
  }) as typeof requestAnimationFrame;
  globalThis.cancelAnimationFrame = ((id: number) => {
    activeRafs.delete(id);
  }) as typeof cancelAnimationFrame;

  try {
    const store = useStreamStore.getState();

    // pushToolCall cancels scheduled RAF before flushing, then subsequent delta in same frame coalesces cleanly into 1 RAF
    store.startStream("t1");
    store.appendTextDelta("t1", "hello ");
    assert.equal(activeRafs.size, 1);
    store.pushToolCall("t1", { name: "search" });
    assert.equal(activeRafs.size, 0, "pushToolCall must cancel scheduled RAF handle");
    assert.equal(useStreamStore.getState().buffers["t1"].text, "hello ");

    store.appendTextDelta("t1", "world");
    store.appendTextDelta("t1", "!");
    assert.equal(activeRafs.size, 1, "subsequent deltas must coalesce cleanly into 1 RAF");

    // completeStream cancels scheduled RAF before flushing
    store.completeStream("t1");
    assert.equal(activeRafs.size, 0, "completeStream must leave 0 dangling RAF callbacks");
    assert.equal(useStreamStore.getState().buffers["t1"].text, "hello world!");
    assert.equal(useStreamStore.getState().buffers["t1"].status, "done");

    // failStream cancels scheduled RAF before flushing
    store.startStream("t2");
    store.appendTextDelta("t2", "partial");
    assert.equal(activeRafs.size, 1);
    store.failStream("t2", "boom");
    assert.equal(activeRafs.size, 0, "failStream must leave 0 dangling RAF callbacks");
    assert.equal(useStreamStore.getState().buffers["t2"].status, "error");

    // clearStream cancels scheduled RAF when pendingDeltas becomes empty
    store.startStream("t3");
    store.appendTextDelta("t3", "discard");
    assert.equal(activeRafs.size, 1);
    store.clearStream("t3");
    assert.equal(activeRafs.size, 0, "clearStream must cancel RAF when last pending delta is removed");

    // startStream on same thread cancels scheduled RAF when pendingDeltas becomes empty
    store.startStream("t4");
    store.appendTextDelta("t4", "old");
    assert.equal(activeRafs.size, 1);
    store.startStream("t4");
    assert.equal(activeRafs.size, 0, "startStream must cancel RAF when pendingDeltas becomes empty");
  } finally {
    useStreamStore.getState().resetAll();
    globalThis.requestAnimationFrame = origRaf;
    globalThis.cancelAnimationFrame = origCancelRaf;
  }

  // 2. Timeout fallback mode (no RAF): verify zero dangling timers after immediate completeStream/clearStream
  const origSetTimeout = globalThis.setTimeout;
  const origClearTimeout = globalThis.clearTimeout;
  let timerSeq = 1;
  const activeTimers = new Set<number>();
  globalThis.requestAnimationFrame = undefined as unknown as typeof requestAnimationFrame;
  globalThis.cancelAnimationFrame = undefined as unknown as typeof cancelAnimationFrame;
  globalThis.setTimeout = ((() => {
    const id = timerSeq++;
    activeTimers.add(id);
    return id;
  }) as unknown) as typeof setTimeout;
  globalThis.clearTimeout = ((id: number) => {
    activeTimers.delete(id);
  }) as typeof clearTimeout;

  try {
    useStreamStore.getState().startStream("t-node");
    useStreamStore.getState().appendTextDelta("t-node", "chunk");
    assert.equal(activeTimers.size, 1);
    useStreamStore.getState().completeStream("t-node");
    assert.equal(activeTimers.size, 0, "timeout fallback must cancel timer on completeStream");

    useStreamStore.getState().startStream("t-node-2");
    useStreamStore.getState().appendTextDelta("t-node-2", "chunk2");
    assert.equal(activeTimers.size, 1);
    useStreamStore.getState().clearStream("t-node-2");
    assert.equal(activeTimers.size, 0, "timeout fallback must cancel timer on clearStream");
  } finally {
    useStreamStore.getState().resetAll();
    globalThis.setTimeout = origSetTimeout;
    globalThis.clearTimeout = origClearTimeout;
    globalThis.requestAnimationFrame = origRaf;
    globalThis.cancelAnimationFrame = origCancelRaf;
  }
});

test("FE1-NB2 & FE1-NB4: scrubStaleSpaceFromUrl removes stale ?space= & consumeSseStream aborts cleanly via AbortSignal", async () => {
  // 1. scrubStaleSpaceFromUrl removes ?space= while preserving other params
  const replaced: string[] = [];
  const fakeWin = {
    location: { href: "http://127.0.0.1:4731/?view=space&space=sp-shredded&cmdk=0" } as Location,
    history: {
      replaceState: (_state: unknown, _title: string, url?: string | URL | null) => {
        replaced.push(String(url));
      },
    } as History,
  };
  assert.equal(scrubStaleSpaceFromUrl(fakeWin), true);
  assert.deepEqual(replaced, ["/?view=space&cmdk=0"]);

  // 2. consumeSseStream forwards AbortSignal and cancels underlying ReadableStream reader
  let streamCancelled = false;
  let controllerRef: ReadableStreamDefaultController<Uint8Array> | null = null;
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controllerRef = c;
      c.enqueue(new TextEncoder().encode('event: text_delta\ndata: {"delta":"first"}\n\n'));
    },
    cancel() {
      streamCancelled = true;
    },
  });
  const res = new Response(stream, {
    status: 200,
    headers: { "content-type": "text/event-stream; charset=utf-8" },
  });
  const ac = new AbortController();
  const events: unknown[] = [];
  await consumeSseStream(
    res,
    (ev) => {
      events.push(ev);
      if (events.length === 1) ac.abort();
    },
    ac.signal,
  );
  assert.equal(streamCancelled, true, "aborting signal must cancel SSE ReadableStream reader");
  assert.deepEqual(events, [{ type: "text_delta", delta: "first" }]);
  assert.ok(controllerRef !== null);
});

test("Phase2A: modelErrorTranslator <= 85 LOC, error translations, ?view=settings modal mapping & structural invariants", () => {
  const errLines = fs.readFileSync(path.join(srcRoot, "lib/modelErrorTranslator.ts"), "utf8").split("\n").length;
  assert.ok(errLines <= 85, `modelErrorTranslator.ts must stay <= 85 LOC, got ${errLines}`);

  const e401 = translateModelError({ status: 401, message: "Unauthorized" });
  assert.equal(e401.code, "401");
  assert.equal(e401.retryable, false);
  assert.match(e401.message, /密钥无效或已过期/);

  const e402 = translateModelError({ status: 402, message: "insufficient_quota" });
  assert.equal(e402.code, "402");
  assert.equal(e402.retryable, false);
  assert.match(e402.message, /余额|额度/);

  const e429 = translateModelError({ status: 429, message: "rate_limit" });
  assert.equal(e429.code, "429");
  assert.equal(e429.retryable, true);
  assert.match(e429.message, /限流/);

  const eConn = translateModelError(new Error("connect ECONNREFUSED 127.0.0.1:11434"));
  assert.equal(eConn.code, "ECONNREFUSED");
  assert.equal(eConn.retryable, true);
  assert.match(eConn.message, /无法连接服务地址/);

  const eTime = translateModelError({ name: "AbortError", message: "Request timed out" });
  assert.equal(eTime.code, "TIMEOUT");
  assert.equal(eTime.retryable, true);
  assert.match(eTime.message, /超时/);

  const eCol = translateModelError({ status: 400, message: "BuiltinProviderCollision: openai" });
  assert.equal(eCol.code, "BUILTIN_COLLISION");
  assert.equal(eCol.retryable, false);

  const eFallback = translateModelError(new Error("Unexpected upstream error\nstack line 2"));
  assert.equal(eFallback.code, "UNKNOWN");
  assert.doesNotMatch(eFallback.message, /stack line 2/);

  // Legacy ?view=settings maps cleanly to settingsModalOpen over active canvas (NB-2)
  const origWin = globalThis.window;
  try {
    (globalThis as { window?: unknown }).window = { location: { search: "?view=settings", hash: "" } };
    const q1 = readInitialQuery();
    assert.equal(q1.settingsOpen, true);
    assert.equal(q1.view, "home");

    (globalThis as { window?: unknown }).window = { location: { search: "?view=settings&space=sp-42", hash: "" } };
    const q2 = readInitialQuery();
    assert.equal(q2.settingsOpen, true);
    assert.equal(q2.view, "space");
    assert.equal(q2.spaceId, "sp-42");
  } finally {
    (globalThis as { window?: unknown }).window = origWin;
  }

  // Structural checks: Base UI overlays, cmdk palette, Sidebar hover prefetch, zero raw HTTP route copy in settings
  const uiSrcRoot = path.resolve(srcRoot, "../../../packages/ui/src");
  const modalSrc = fs.readFileSync(path.join(uiSrcRoot, "primitives/OverlayModal.tsx"), "utf8");
  const sheetSrc = fs.readFileSync(path.join(uiSrcRoot, "primitives/OverlaySheet.tsx"), "utf8");
  assert.match(modalSrc, /@base-ui\/react\/dialog/);
  assert.match(sheetSrc, /@base-ui\/react\/drawer/);

  const cmdkSrc = fs.readFileSync(path.join(uiSrcRoot, "workspace/CommandPaletteView.tsx"), "utf8");
  assert.match(cmdkSrc, /from\s+["']cmdk["']/);

  const sideSrc = fs.readFileSync(path.join(uiSrcRoot, "workspace/SidebarView.tsx"), "utf8");
  assert.match(sideSrc, /onPointerEnter.*onPrefetchSpace/);

  const privModalsSrc = fs.readFileSync(path.join(srcRoot, "features/settings/PrivacyModals.tsx"), "utf8");
  assert.doesNotMatch(privModalsSrc, /DELETE\s+\/api\/auth\/session|POST\s+\/api\//, "no raw HTTP route paths in user copy (NB-3)");
  assert.match(privModalsSrc, /<OverlayModal\b/, "nested dialogs must compose child OverlayModal (NB-1)");

  const backupSrc = fs.readFileSync(path.join(srcRoot, "features/settings/BackupDownloadSection.tsx"), "utf8");
  assert.match(backupSrc, /activeLegalHolds\s*>\s*0/, "must enforce activeLegalHolds freeze protection");
  assert.match(backupSrc, /<OverlayModal\b/, "forget confirm must compose child OverlayModal (NB-1)");
});

test("Phase2A R1 Fixes (FE2A-B3, FE2A-B5, FE2A-NB1): effect.* invalidation, startup DOM hydration + prefersReducedMotion & scrubSettingsViewFromUrl", () => {
  // 1. FE2A-B3: effect.* WS events and refreshSlices(["effects"]) invalidate both effects and workspaceBootstrap
  for (const evType of ["effect.proposed", "effect.prepared", "effect.authorized", "effect.cancelled"]) {
    assert.deepEqual(
      planDaemonEventInvalidation({
        cursor: 9,
        type: evType,
        spaceId: "sp-1",
        authorityEpoch: 1,
        timestampMs: Date.now(),
        payload: {},
      }),
      { fullReset: false, keys: [queryKeys.effects, queryKeys.workspaceBootstrap] },
      `${evType} must invalidate both effects and workspaceBootstrap so TuckedTray updates when workbench is closed`,
    );
  }
  assert.deepEqual(mapSlicesToQueryKeys(["effects"]), [queryKeys.effects, queryKeys.workspaceBootstrap]);

  // 2. FE2A-B5: hydrateUiDomPreferences hydrates data-perf-mode, data-reduced-motion, and system dark mode at startup
  const attrs = new Map<string, string>();
  const classes = new Set<string>();
  const fakeDoc = {
    documentElement: {
      getAttribute: (k: string) => attrs.get(k) ?? null,
      setAttribute: (k: string, v: string) => { attrs.set(k, v); },
      classList: {
        add: (...names: string[]) => { for (const n of names) classes.add(n); },
        remove: (...names: string[]) => { for (const n of names) classes.delete(n); },
        toggle: (name: string, force?: boolean) => {
          const next = force === undefined ? !classes.has(name) : force;
          if (next) classes.add(name); else classes.delete(name);
          return next;
        },
      } as unknown as DOMTokenList,
    },
  };
  const storageMap = new Map<string, string>([
    ["silan-perf-mode", "smooth"],
    ["silan-reduced-motion", "true"],
    ["silan-theme", "system"],
  ]);
  const fakeWin = {
    localStorage: { getItem: (k: string) => storageMap.get(k) ?? null },
    matchMedia: ((q: string) => ({ matches: q === "(prefers-color-scheme: dark)" })) as Window["matchMedia"],
  };
  const hydrated = hydrateUiDomPreferences(fakeDoc, fakeWin);
  assert.deepEqual(hydrated, { perfMode: "smooth", reducedMotion: true, dark: true });
  assert.equal(attrs.get("data-perf-mode"), "smooth");
  assert.equal(attrs.get("data-reduced-motion"), "true");
  assert.equal(classes.has("dark"), true);

  // prefersReducedMotion respects data-reduced-motion="true" even when OS matchMedia is false
  const origDoc = globalThis.document;
  const origWin = globalThis.window;
  try {
    (globalThis as { document?: unknown }).document = fakeDoc;
    (globalThis as { window?: unknown }).window = {
      matchMedia: () => ({ matches: false }),
    };
    assert.equal(prefersReducedMotion(), true, "prefersReducedMotion must honor data-reduced-motion=\"true\"");
    attrs.set("data-reduced-motion", "false");
    assert.equal(prefersReducedMotion(), false);
  } finally {
    (globalThis as { document?: unknown }).document = origDoc;
    (globalThis as { window?: unknown }).window = origWin;
  }

  // index.html startup script also hydrates silan-perf-mode, silan-reduced-motion, and system theme
  const indexHtml = fs.readFileSync(path.resolve(srcRoot, "../index.html"), "utf8");
  assert.match(indexHtml, /silan-perf-mode/);
  assert.match(indexHtml, /silan-reduced-motion/);
  assert.match(indexHtml, /saved\s*===\s*"system"/);

  // 3. FE2A-NB1: scrubSettingsViewFromUrl removes ?view=settings & #view=settings while preserving other params
  const replaced: string[] = [];
  const makeUrlWin = (href: string) => ({
    location: { href } as Location,
    history: {
      replaceState: (_state: unknown, _title: string, url?: string | URL | null) => {
        replaced.push(String(url));
      },
    } as History,
  });
  assert.equal(scrubSettingsViewFromUrl(makeUrlWin("http://127.0.0.1:4731/?view=settings")), true);
  assert.equal(scrubSettingsViewFromUrl(makeUrlWin("http://127.0.0.1:4731/?view=settings&space=sp-42")), true);
  assert.equal(scrubSettingsViewFromUrl(makeUrlWin("http://127.0.0.1:4731/#view=settings&space=sp-42")), true);
  assert.equal(scrubSettingsViewFromUrl(makeUrlWin("http://127.0.0.1:4731/?view=knowledge&space=sp-42")), false);
  assert.deepEqual(replaced, ["/", "/?space=sp-42", "/#space=sp-42"]);
});

test("Phase2A R2 Fixes (FE2A-R2-B1, FE2A-B4, FE2A-R2-NB1/NB2): mergeWorkspaceEffects cache-shadowing, shouldFilter=false palette filtering & StrictMode ruling highlight", () => {
  const mkEff = (effectId: string, state: string) => ({
    effectId,
    spaceId: "sp-1",
    tool: "files.write",
    kind: "file_write",
    state,
    summary: effectId,
    createdAtMs: 1_000,
    updatedAtMs: 1_000,
  }) as unknown as Parameters<typeof mergeWorkspaceEffects>[0] extends readonly (infer T)[] | undefined ? T : never;

  const pendingA = mkEff("eff-a", "Proposed");
  const authPending = mkEff("eff-auth", "Authorized");
  const doneB = mkEff("eff-b", "Confirmed");
  const newPendingC = mkEff("eff-c", "Prepared");

  // 1. Cold boot (no effectsQuery yet) returns bootstrap pending items
  assert.deepEqual(
    mergeWorkspaceEffects(undefined, [pendingA], { fullUpdatedAt: 0, bootstrapUpdatedAt: 1000, effectsEnabled: false }).map((e) => e.effectId),
    ["eff-a"],
  );

  // 2. Warm -> Workbench closed: user resolves eff-a & eff-auth so bootstrap approvals becomes empty while effectsQuery stays stale
  const afterResolve = mergeWorkspaceEffects([pendingA, authPending, doneB], [], {
    fullUpdatedAt: 1000,
    bootstrapUpdatedAt: 2000,
    effectsEnabled: false,
  });
  assert.deepEqual(afterResolve.map((e) => `${e.effectId}:${e.state}`), ["eff-b:Confirmed"]);

  // 3. Warm -> Workbench closed: new WS effect.prepared arrives in bootstrap (even on same-ms timestamp)
  const afterNewArrival = mergeWorkspaceEffects([doneB], [newPendingC], {
    fullUpdatedAt: 2000,
    bootstrapUpdatedAt: 2000,
    effectsEnabled: false,
  });
  assert.deepEqual(afterNewArrival.map((e) => `${e.effectId}:${e.state}`), ["eff-b:Confirmed", "eff-c:Prepared"]);

  // 4. Active effectsQuery strictly newer than bootstrap wins cleanly
  const activeFull = mergeWorkspaceEffects([pendingA, doneB], [], {
    fullUpdatedAt: 3000,
    bootstrapUpdatedAt: 2000,
    effectsEnabled: true,
  });
  assert.deepEqual(activeFull.map((e) => `${e.effectId}:${e.state}`), ["eff-a:Proposed", "eff-b:Confirmed"]);

  // 5. FE2A-B4 & FE2A-R2-NB2: deterministic multi-token matcher + shouldFilter={false} + matchedQuery gate
  assert.equal(matchesPaletteQuery("", ["Generic Title"]), true);
  assert.equal(matchesPaletteQuery("generic 笔记", ["Generic Title", "动态笔记"]), true);
  assert.equal(matchesPaletteQuery("ZEBRA_FTS_BODY_9911", ["Generic Title", "Alpha · v1"]), false);
  const paletteSrc = fs.readFileSync(path.join(srcRoot, "components/CommandPalette.tsx"), "utf8");
  const paletteViewSrc = fs.readFileSync(path.resolve(srcRoot, "../../../packages/ui/src/workspace/CommandPaletteView.tsx"), "utf8");
  assert.match(paletteViewSrc, /shouldFilter=\{false\}/);
  assert.match(paletteSrc, /serverResult\.matchedQuery\s*===\s*q/);
  assert.match(paletteSrc, /serverMatchedIds\.has\(r\.id\)/);
  assert.match(paletteViewSrc, /value=\{item\.id\}/, "Command.Item must use immutable item.id so 180ms FTS hint enrichment never drops aria-selected/Enter (FE2A-R3-B1)");
  assert.match(paletteViewSrc, /value=\{activeValue\}/, "Command root must control activeValue with fallback to renderedIds[0] (FE2A-R3-B1)");

  // 6. FE2A-R2-NB1: SpaceWorkspace guards [p.space.id] reset with prevSpaceIdRef so StrictMode keeps highlight
  const wsSrc = fs.readFileSync(path.join(srcRoot, "features/space/SpaceWorkspace.tsx"), "utf8");
  assert.match(wsSrc, /prevSpaceIdRef\.current\s*===\s*p\.space\.id/);
});
