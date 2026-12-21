import type { Hono } from "hono";
import {
  SpaceIdSchema,
  WorkspaceBootstrapResponseSchema,
  type Bot,
  type Space,
  type WorkspaceBootstrapResponse,
  type WorkspaceThreadSummary,
} from "../../../packages/contracts/src/index.ts";
import { getMemoryEntryRawInDb } from "../../../packages/memory/src/index.ts";
import {
  isReservedCompartmentId,
  isUnrestrictedHuman,
  resolveAuthorizedSpaceId,
} from "./route-helpers.ts";
import { listVisibleRing0Effects } from "./routes-effects.ts";
import { DAEMON_VERSION, type DaemonRouterDeps, type DaemonVariables } from "./routes.ts";
import { derivePersonalSpaceCompartmentId } from "./types.ts";
import {
  isBotCompartmentShredded,
  isCompartmentShreddedAnywhere,
  isSpaceCompartmentShredded,
} from "./runtime-basis.ts";
import { PRE_REDACTED_SENTINEL_SPACE_ID, redactBySpaceScope } from "./shared-space-policy.ts";
import {
  listBotConversationsInDb,
  listSpaceConversationsInDb,
  readRuntimeModelSettings,
} from "./store-settings.ts";
import {
  buildSpaceSnapshot,
  collectHistoryExclusions,
  collectPerSpaceAggregateCounts,
  filterLiveDriftAlerts,
} from "./workspace-snapshot.ts";

const DUE_SOON_WINDOW_MS = 48 * 60 * 60 * 1000;
const PENDING_APPROVAL_STATES = new Set(["Prepared", "Authorized"]);

function parseBoundedIntQuery(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number,
  fieldName: string,
): { ok: true; value: number } | { ok: false; error: string } {
  if (raw === undefined || raw.length === 0) return { ok: true, value: fallback };
  if (!/^\d+$/.test(raw)) {
    return { ok: false, error: `InvalidQuery: ${fieldName} must be an integer between ${min} and ${max}` };
  }
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n < min || n > max) {
    return { ok: false, error: `InvalidQuery: ${fieldName} must be an integer between ${min} and ${max}` };
  }
  return { ok: true, value: n };
}

/**
 * Registers read-only aggregation endpoints that eliminate the frontend hydration request storm:
 * - `GET /api/workspace/bootstrap`: single round-trip global summary + optional active space snapshot
 * - `GET /api/spaces/:id/snapshot`: single round-trip on-demand full space snapshot
 * Zero schema changes; strictly honors auth, compartment isolation, archive, and shred invariants.
 */
export function registerWorkspaceBootstrapRoutes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: DaemonRouterDeps,
): void {
  app.get("/api/spaces/:id/snapshot", (c) => {
    const auth = c.get("auth");
    const spaceId = c.req.param("id");
    const scope = resolveAuthorizedSpaceId(auth, spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);

    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    if (isReservedCompartmentId(space.compartmentId)) {
      return c.json({ error: "ReservedCompartmentId" }, 403);
    }
    if (isSpaceCompartmentShredded(deps, space)) {
      return c.json(
        { error: `CompartmentShredded: space '${space.id}' was crypto-shredded` },
        410,
      );
    }

    const memLimitRes = parseBoundedIntQuery(c.req.query("memoryLimit"), 100, 1, 200, "memoryLimit");
    if (!memLimitRes.ok) return c.json({ error: memLimitRes.error }, 400);
    const convLimitRes = parseBoundedIntQuery(c.req.query("conversationLimit"), 30, 1, 100, "conversationLimit");
    if (!convLimitRes.ok) return c.json({ error: convLimitRes.error }, 400);

    const includeArchived = c.req.query("includeArchived") === "true";
    const includeFiles = c.req.query("includeFiles") !== "false";

    const snapshot = buildSpaceSnapshot(deps, auth, space, {
      includeArchived,
      includeFiles,
      memoryLimit: memLimitRes.value,
      conversationLimit: convLimitRes.value,
    });
    return c.json(snapshot);
  });

  app.get("/api/workspace/bootstrap", (c) => {
    const auth = c.get("auth");
    const unrestricted = isUnrestrictedHuman(auth);
    if (!unrestricted && !auth.spaceId) {
      return c.json({ error: "SovereignGateDenied: principal lacks bound spaceId" }, 403);
    }
    if (!unrestricted && auth.spaceId) {
      const boundSpace = deps.store.getSpace(auth.spaceId);
      const fallbackCmp = derivePersonalSpaceCompartmentId(auth.spaceId);
      if (
        (boundSpace && isSpaceCompartmentShredded(deps, boundSpace)) ||
        isCompartmentShreddedAnywhere(deps, boundSpace?.compartmentId ?? fallbackCmp)
      ) {
        return c.json(
          { error: `CompartmentShredded: space '${auth.spaceId}' was crypto-shredded` },
          410,
        );
      }
    }

    const includeArchived = c.req.query("includeArchived") === "true";
    const includeFiles = c.req.query("includeFiles") === "true";
    const rawActiveSpaceId = c.req.query("activeSpaceId");
    let activeSpace: Space | null = null;
    if (rawActiveSpaceId !== undefined && rawActiveSpaceId.length > 0) {
      if (!SpaceIdSchema.safeParse(rawActiveSpaceId).success) {
        return c.json({ error: "InvalidActiveSpaceId" }, 400);
      }
      const activeScope = resolveAuthorizedSpaceId(auth, rawActiveSpaceId);
      if (!activeScope.ok) return c.json({ error: activeScope.error }, activeScope.status);
      const found = deps.store.getSpace(rawActiveSpaceId);
      if (!found) return c.json({ error: "SpaceNotFound" }, 404);
      if (isReservedCompartmentId(found.compartmentId)) {
        return c.json({ error: "ReservedCompartmentId" }, 403);
      }
      if (isSpaceCompartmentShredded(deps, found)) {
        return c.json(
          { error: `CompartmentShredded: space '${found.id}' was crypto-shredded` },
          410,
        );
      }
      activeSpace = found;
    }

    const nowMs = deps.nowMs();
    const daemonDb = deps.store.getDatabase();
    const cogDb = deps.memoryStore.getDatabase();
    const historyExcl = collectHistoryExclusions(deps);
    const exclCmps = historyExcl.excludedCompartmentIds;
    const exclBots = historyExcl.excludedBotIds;

    // 1. Live non-shredded spaces visible to caller (never includes shredded/pending-shred/isolated compartments)
    const allLiveSpaces: Space[] = unrestricted
      ? deps.store
          .listSpaces({ includeArchived: true })
          .filter((s) => !isSpaceCompartmentShredded(deps, s) && !isReservedCompartmentId(s.compartmentId))
      : (() => {
          const owned = deps.store.getSpace(auth.spaceId!);
          if (!owned || isSpaceCompartmentShredded(deps, owned) || isReservedCompartmentId(owned.compartmentId)) {
            return [];
          }
          return [owned];
        })();

    const allLiveSpaceIds = new Set(allLiveSpaces.map((s) => s.id));
    const activeSpaces = allLiveSpaces.filter((s) => s.lifecycleState !== "archived");
    const archivedSpacesCount = allLiveSpaces.length - activeSpaces.length;
    const returnedSpaces = includeArchived ? allLiveSpaces : activeSpaces;
    const visibleSpaceIds = new Set(returnedSpaces.map((s) => s.id));

    // 2. Live non-shredded bots & lightweight Space <-> Bot mount index (O(1) SQL, zero N+1)
    const allLiveBots: Bot[] = deps.store.bots
      .listBots({ includeArchived: true })
      .filter((b) => !isBotCompartmentShredded(deps, b) && !isReservedCompartmentId(b.compartmentId));
    const liveBotIds = new Set(allLiveBots.map((b) => b.id));

    const mountRows = daemonDb
      .prepare(`SELECT space_id, bot_id FROM space_bots ORDER BY mounted_at_ms ASC`)
      .all() as Array<{ space_id: string; bot_id: string }>;
    const mountedBotsBySpace = new Map<string, string[]>();
    const mountedSpacesByBot = new Map<string, string[]>();
    for (const row of mountRows) {
      if (!liveBotIds.has(row.bot_id) || !allLiveSpaceIds.has(row.space_id)) continue;
      const botsArr = mountedBotsBySpace.get(row.space_id) ?? [];
      botsArr.push(row.bot_id);
      mountedBotsBySpace.set(row.space_id, botsArr);
      const spArr = mountedSpacesByBot.get(row.bot_id) ?? [];
      spArr.push(row.space_id);
      mountedSpacesByBot.set(row.bot_id, spArr);
    }

    const authorizedBots = unrestricted
      ? allLiveBots
      : allLiveBots.filter((b) => (mountedBotsBySpace.get(auth.spaceId!) ?? []).includes(b.id));
    const activeBots = authorizedBots.filter((b) => b.lifecycleState !== "archived");
    const archivedBotsCount = authorizedBots.length - activeBots.length;
    const returnedBots = includeArchived ? authorizedBots : activeBots;
    const visibleBotIds = new Set(returnedBots.map((b) => b.id));

    // 3. Lightweight O(1) aggregate counts & unacked drift alerts (active spaces only; archived spaces never expanded)
    const agg = collectPerSpaceAggregateCounts(deps, { includeArchived, excludedBotIds: exclBots });
    const driftBySpace = new Map<string, ReturnType<typeof deps.store.contracts.listUnackedDrift>>();
    const allUnackedDrift: ReturnType<typeof deps.store.contracts.listUnackedDrift> = [];
    for (const sp of activeSpaces) {
      const alerts = filterLiveDriftAlerts(
        deps,
        sp.id,
        deps.store.contracts.listUnackedDrift(sp.id, { excludedBotIds: exclBots }),
        exclBots,
      );
      driftBySpace.set(sp.id, alerts);
      allUnackedDrift.push(...alerts);
    }
    allUnackedDrift.sort((a, b) => b.eventCursor - a.eventCursor);

    const spacesSummary = returnedSpaces.map((sp) => {
      const mountedBotIds = (mountedBotsBySpace.get(sp.id) ?? []).filter((bid) => visibleBotIds.has(bid));
      return {
        ...sp,
        mountedBotIds,
        counts: {
          notes: agg.noteCounts.get(sp.id) ?? 0,
          deliberations: agg.delibCounts.get(sp.id) ?? 0,
          mandates: agg.mandateCounts.get(sp.id) ?? 0,
          workstreams: agg.wsCounts.get(sp.id) ?? 0,
          bots: mountedBotIds.length,
          openCommitments: agg.openCmtCounts.get(sp.id) ?? 0,
          conversations: agg.convCounts.get(sp.id) ?? 0,
          unackedDriftAlerts: driftBySpace.get(sp.id)?.length ?? 0,
        },
      };
    });

    const botsSummary = returnedBots.map((b) => ({
      ...b,
      mountedSpaceIds: (mountedSpacesByBot.get(b.id) ?? []).filter((sid) => visibleSpaceIds.has(sid)),
    }));

    // 4. Pending approvals, commitments, conflicts, margin notes, and recent threads
    const pendingEffects = listVisibleRing0Effects(deps, auth, {
      states: [...PENDING_APPROVAL_STATES],
      limit: 50,
    }).filter((ef) => ef.spaceId !== null && visibleSpaceIds.has(ef.spaceId));

    const openCommitments = deps.commitmentStore
      .listCommitments({ spaceId: unrestricted ? undefined : auth.spaceId!, openOnly: true })
      .filter((cm) => visibleSpaceIds.has(cm.spaceId));
    const overdueCommitments = openCommitments.filter((cm) => cm.dueAtMs !== undefined && cm.dueAtMs < nowMs).length;
    const dueSoonCommitments = openCommitments.filter(
      (cm) => cm.dueAtMs !== undefined && cm.dueAtMs >= nowMs && cm.dueAtMs <= nowMs + DUE_SOON_WINDOW_MS,
    ).length;

    const pendingConflicts = deps.memoryStore
      .listConflictCandidates({ spaceId: unrestricted ? undefined : auth.spaceId!, status: "pending" })
      .filter((item) => {
        if (exclCmps.has(item.compartmentId)) return false;
        if (item.spaceId && !visibleSpaceIds.has(item.spaceId)) return false;
        const a = getMemoryEntryRawInDb(cogDb, item.entryAId);
        const b = getMemoryEntryRawInDb(cogDb, item.entryBId);
        if (!a || !b) return false;
        if (exclCmps.has(a.compartmentId) || exclCmps.has(b.compartmentId)) return false;
        if ((a.botId && exclBots.has(a.botId)) || (b.botId && exclBots.has(b.botId))) return false;
        return true;
      });

    let activeMarginNoteCount = 0;
    for (const sp of activeSpaces) {
      activeMarginNoteCount += deps.marginNoteStore.listMarginNotes({ spaceId: sp.id, includeClosed: false }).length;
    }

    const recentThreads: WorkspaceThreadSummary[] = [];
    for (const sp of activeSpaces) {
      for (const conv of listSpaceConversationsInDb(daemonDb, sp.id, historyExcl)) {
        recentThreads.push({ scopeKind: "space", spaceId: sp.id, botId: null, ...conv });
      }
    }
    if (unrestricted) {
      for (const bot of activeBots) {
        for (const conv of listBotConversationsInDb(daemonDb, bot.id)) {
          recentThreads.push({ scopeKind: "bot", spaceId: null, botId: bot.id, ...conv });
        }
      }
    }
    recentThreads.sort((a, b) => b.lastTurnAtMs - a.lastTurnAtMs);

    // 5. Spend summary (always excludes clean-room isolated runs) & zero-plaintext vault metadata summary
    const rawSpend = deps.store.getSpendSummary(
      unrestricted
        ? { excludeIsolatedRuns: true }
        : { spaceId: auth.spaceId!, scopedDaily: true, excludeIsolatedRuns: true },
    );

    const globalSecrets = unrestricted
      ? deps.vault.listMetadata({ spaceId: null, includeGlobal: true, includeRevoked: false }).filter((s) => s.spaceId === null)
      : [];
    const activeSecrets = [...globalSecrets];
    for (const sp of returnedSpaces) {
      activeSecrets.push(...deps.vault.listMetadata({ spaceId: sp.id, includeGlobal: false, includeRevoked: false }));
    }

    const activePairedDevices = unrestricted
      ? deps.imePairing.listDeviceSessions({ includeRevoked: false }).length
      : 0;

    const activeSpaceSnapshot = activeSpace
      ? buildSpaceSnapshot(deps, auth, activeSpace, {
          includeArchived,
          includeFiles,
          memoryLimit: 100,
          conversationLimit: 30,
        })
      : null;

    const latestCursor = deps.store.getLatestCursor();
    const response: WorkspaceBootstrapResponse = WorkspaceBootstrapResponseSchema.parse({
      generatedAtMs: nowMs,
      includeArchived,
      cursor: latestCursor,
      health: {
        ok: true,
        status: "ready",
        version: DAEMON_VERSION,
        chainValid: deps.startupReport.chainValid,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        latestCursor,
      },
      session: {
        authenticated: true,
        principal: auth.principal ?? "unknown",
        isHuman: auth.isHuman === true,
        spaceId: auth.spaceId ?? null,
      },
      counts: {
        activeSpaces: activeSpaces.length,
        archivedSpaces: archivedSpacesCount,
        activeBots: activeBots.length,
        archivedBots: archivedBotsCount,
        pendingApprovals: pendingEffects.length,
        openCommitments: openCommitments.length,
        overdueCommitments,
        pendingConflicts: pendingConflicts.length,
        unackedDriftAlerts: allUnackedDrift.length,
        activeMarginNotes: activeMarginNoteCount,
        activePairedDevices,
      },
      spaces: spacesSummary.map((sp) => redactBySpaceScope(deps, auth, sp, sp.id)),
      bots: redactBySpaceScope(deps, auth, botsSummary, null),
      approvals: {
        pendingCount: pendingEffects.length,
        items: pendingEffects.slice(0, 50).map((ef) => redactBySpaceScope(deps, auth, ef, ef.spaceId)),
      },
      commitments: {
        openCount: openCommitments.length,
        overdueCount: overdueCommitments,
        dueSoonCount: dueSoonCommitments,
        items: openCommitments.slice(0, 100).map((cm) => redactBySpaceScope(deps, auth, cm, cm.spaceId)),
      },
      notifications: {
        pendingConflictCount: pendingConflicts.length,
        unackedDriftAlertCount: allUnackedDrift.length,
        activeMarginNoteCount,
        pendingConflicts: pendingConflicts.slice(0, 50).map((cf) => redactBySpaceScope(deps, auth, cf, cf.spaceId)),
        unackedDriftAlerts: allUnackedDrift.slice(0, 50).map((al) => redactBySpaceScope(deps, auth, al, al.spaceId)),
      },
      recentThreads: recentThreads.slice(0, 30).map((th) => redactBySpaceScope(deps, auth, th, th.spaceId)),
      spend: {
        utcDay: rawSpend.utcDay,
        budget: rawSpend.budget,
        dailySpentUsd: rawSpend.dailySpentUsd,
        remainingDailyUsd: rawSpend.remainingDailyUsd,
        totalSpentUsd: rawSpend.totalSpentUsd,
      },
      modelSettings: unrestricted
        ? redactBySpaceScope(deps, auth, { settings: readRuntimeModelSettings(daemonDb), activeDefaultModel: deps.defaultModel ?? null }, null)
        : null,
      vaultSummary: redactBySpaceScope(deps, auth, { globalSecretCount: globalSecrets.length, activeSecrets }, null),
      activeSpaceSnapshot: activeSpaceSnapshot && activeSpace
        ? redactBySpaceScope(deps, auth, activeSpaceSnapshot, activeSpace.id)
        : null,
    });

    c.set("sharedSpaceId", PRE_REDACTED_SENTINEL_SPACE_ID);
    return c.json(response);
  });
}
