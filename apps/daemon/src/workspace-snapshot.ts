import path from "node:path";
import {
  SpaceSnapshotResponseSchema,
  type ContractDriftAlert,
  type Space,
  type SpaceFilesSnapshot,
  type SpaceMountSnapshot,
  type SpaceSnapshotResponse,
} from "../../../packages/contracts/src/index.ts";
import { listVisibleMemoriesPaginatedInDb } from "../../../packages/memory/src/index.ts";
import { PathGuard, scanDirBoundedChecked } from "../../../packages/ports/src/fs/index.ts";
import { isUnrestrictedHuman } from "./route-helpers.ts";
import type { DaemonRouterDeps } from "./routes.ts";
import { isBotCompartmentShredded } from "./runtime-basis.ts";
import { collectLiveMemoryExclusions, resolveMemoryReadAccess } from "./runtime-bot-turn.ts";
import { listSpaceConversationsInDb } from "./store-settings.ts";
import type { DaemonAuthContext } from "./types.ts";

const OPEN_COMMITMENT_STATUSES = new Set(["proposed", "acknowledged", "accepted", "disputed"]);
const SNAPSHOT_FILES_MAX_DURATION_MS = 250;

export function collectHistoryExclusions(deps: DaemonRouterDeps): {
  excludedBotIds: Set<string>;
  excludedCompartmentIds: Set<string>;
} {
  const excl = collectLiveMemoryExclusions(deps);
  return {
    excludedBotIds: new Set(excl.excludedBotIds ?? []),
    excludedCompartmentIds: new Set(excl.excludedCompartmentIds ?? []),
  };
}

/**
 * Whitelist-sanitizes drift alerts against live, non-excluded workstreams and bots in `spaceId`.
 * Prevents both `ShredPending` ghost alerts AND post-`Shredded` resurrection of deleted workstream/bot IDs.
 */
export function filterLiveDriftAlerts(
  deps: DaemonRouterDeps,
  spaceId: string,
  rawAlerts: readonly ContractDriftAlert[],
  excludedBotIds: ReadonlySet<string>,
): ContractDriftAlert[] {
  if (rawAlerts.length === 0) return [];
  const allWorkstreams = deps.store.bots.listWorkstreamBindings(spaceId, { includeArchived: true });
  const liveWsIds = new Set<string>();
  const liveActiveWsIds = new Set<string>();
  for (const ws of allWorkstreams) {
    if (ws.botId && excludedBotIds.has(ws.botId)) continue;
    liveWsIds.add(ws.id);
    if (ws.lifecycleState === "active") liveActiveWsIds.add(ws.id);
  }
  const liveBotIds = new Set<string>(
    deps.store.bots
      .listBots({ includeArchived: true })
      .filter((b) => !isBotCompartmentShredded(deps, b) && !excludedBotIds.has(b.id))
      .map((b) => b.id),
  );

  const out: ContractDriftAlert[] = [];
  for (const alert of rawAlerts) {
    const affectedWorkstreamIds = alert.affectedWorkstreamIds.filter((wid) => liveActiveWsIds.has(wid));
    if (affectedWorkstreamIds.length === 0) continue;
    const affectedBotIds = alert.affectedBotIds.filter((bid) => liveBotIds.has(bid));
    const sourceWorkstreamId =
      alert.sourceWorkstreamId && liveWsIds.has(alert.sourceWorkstreamId) ? alert.sourceWorkstreamId : null;
    out.push({
      ...alert,
      sourceWorkstreamId,
      affectedWorkstreamIds,
      affectedBotIds,
    });
  }
  return out;
}

/**
 * Strictly read-only per-mount bounded directory scan using `PathGuard` directly
 * (never creates `preimages/`, isolates single-mount failures, and shares a 250ms budget).
 */
export function buildSpaceFilesSnapshot(
  deps: DaemonRouterDeps,
  space: Space,
  includeFiles: boolean,
): SpaceFilesSnapshot {
  const mountedFolders = [...space.mountedFolders];
  if (!includeFiles || mountedFolders.length === 0) {
    return {
      mountedFolders,
      included: includeFiles,
      available: false,
      multiMount: mountedFolders.length >= 2,
      mounts: [],
    };
  }

  const preimageDir = path.join(deps.kernel.dir, "preimages");
  const startedAtMs = deps.nowMs();
  let anyAvailable = false;

  const mounts: SpaceMountSnapshot[] = mountedFolders.map((rawMountPath, idx) => {
    try {
      const guard = new PathGuard({
        mountedFolders: [rawMountPath],
        secretsDir: deps.kekManager.secretsDir,
        preimageDir,
        kernelDir: deps.kernel.dir,
      });
      const canonicalMount = guard.getCanonicalMounts()[0] ?? rawMountPath;
      const scanned = scanDirBoundedChecked(guard, canonicalMount, {
        maxEntries: 100,
        startedAtMs,
        maxDurationMs: SNAPSHOT_FILES_MAX_DURATION_MS,
        nowMs: deps.nowMs,
      });
      anyAvailable = true;
      return {
        mountId: `mnt_${idx}`,
        name: path.basename(canonicalMount) || canonicalMount,
        path: canonicalMount,
        entries: scanned.entries,
        truncated: scanned.truncated,
      };
    } catch (err) {
      return {
        mountId: `mnt_${idx}`,
        name: path.basename(rawMountPath) || rawMountPath,
        path: rawMountPath,
        entries: [],
        truncated: false,
        error: err instanceof Error ? err.message : "MountUnavailable",
      };
    }
  });

  return {
    mountedFolders,
    included: true,
    available: anyAvailable,
    multiMount: mountedFolders.length >= 2,
    mounts,
  };
}

export function buildSpaceSnapshot(
  deps: DaemonRouterDeps,
  auth: DaemonAuthContext,
  space: Space,
  opts: {
    includeArchived: boolean;
    includeFiles: boolean;
    memoryLimit: number;
    conversationLimit: number;
  },
): SpaceSnapshotResponse {
  const unrestricted = isUnrestrictedHuman(auth);
  const historyExcl = collectHistoryExclusions(deps);
  const notes = deps.noteStore.listNotes({ spaceId: space.id });
  const files = buildSpaceFilesSnapshot(deps, space, opts.includeFiles);

  const memAccess = resolveMemoryReadAccess(deps, auth, {
    spaceId: space.id,
    callerMode: unrestricted ? "silan_brain" : undefined,
    allowCrossSpace: false,
    includeArchived: opts.includeArchived,
  });
  const rawMemPage = memAccess.ok
    ? listVisibleMemoriesPaginatedInDb(deps.memoryStore.getDatabase(), memAccess.ctx, deps.nowMs(), {
        includeArchived: opts.includeArchived,
        limit: opts.memoryLimit,
        offset: 0,
      })
    : { entries: [], total: 0, limit: opts.memoryLimit, offset: 0 };
  const memPage = {
    ...rawMemPage,
    hasMore: rawMemPage.offset + rawMemPage.entries.length < rawMemPage.total,
  };

  const synthesis = deps.synthesisStore.getLatest(space.id);
  const deliberations = deps.store.listDeliberations(space.id);
  const mandates = deps.store.listMandates(space.id);
  const commitments = deps.commitmentStore.listCommitments({ spaceId: space.id });
  const marginNotes = deps.marginNoteStore.listMarginNotes({
    spaceId: space.id,
    includeClosed: opts.includeArchived,
  });
  const workstreams = deps.store.bots
    .listWorkstreamBindings(space.id, { includeArchived: opts.includeArchived })
    .filter((w) => !(w.botId && historyExcl.excludedBotIds.has(w.botId)));
  const driftAlerts = filterLiveDriftAlerts(
    deps,
    space.id,
    deps.store.contracts.listUnackedDrift(space.id, { excludedBotIds: historyExcl.excludedBotIds }),
    historyExcl.excludedBotIds,
  );
  const spaceBots = deps.store.bots
    .listSpaceBots(space.id)
    .flatMap((sb) => {
      const rawBot = deps.store.bots.getBot(sb.botId);
      if (!rawBot || isBotCompartmentShredded(deps, rawBot)) return [];
      if (!opts.includeArchived && rawBot.lifecycleState === "archived") return [];
      return [{ ...sb, bot: rawBot }];
    });
  const allConversations = listSpaceConversationsInDb(
    deps.store.getDatabase(),
    space.id,
    historyExcl,
  );
  const conversations = allConversations.slice(0, opts.conversationLimit);
  // Strictly metadata only — ZERO plaintext secrets!
  const secrets = deps.vault.listMetadata({
    spaceId: space.id,
    includeGlobal: false,
    includeRevoked: false,
  });

  const openCommitments = commitments.filter((cm) => OPEN_COMMITMENT_STATUSES.has(cm.status)).length;
  return SpaceSnapshotResponseSchema.parse({
    cursor: deps.store.getLatestCursor(),
    authorityEpoch: deps.kernel.getAuthorityEpoch(),
    includeArchived: opts.includeArchived,
    space,
    notes,
    files,
    memories: memPage,
    synthesis,
    deliberations,
    mandates,
    commitments,
    marginNotes,
    workstreams,
    driftAlerts,
    spaceBots,
    conversations,
    secrets,
    counts: {
      notes: notes.length,
      memories: memPage.total,
      deliberations: deliberations.length,
      mandates: mandates.length,
      commitments: commitments.length,
      openCommitments,
      marginNotes: marginNotes.length,
      workstreams: workstreams.length,
      unackedDriftAlerts: driftAlerts.length,
      spaceBots: spaceBots.length,
      conversations: allConversations.length,
      secrets: secrets.length,
    },
  });
}

function queryCountBySpace(rows: Array<{ space_id: string | null; cnt: number }>): Map<string, number> {
  const map = new Map<string, number>();
  for (const r of rows) {
    if (r.space_id) map.set(r.space_id, Number(r.cnt));
  }
  return map;
}

/** O(1) aggregate SQL count maps per space — avoids expanding note blocks, memories, or archived spaces. */
export function collectPerSpaceAggregateCounts(
  deps: DaemonRouterDeps,
  opts: { includeArchived: boolean; excludedBotIds: ReadonlySet<string> },
): {
  noteCounts: Map<string, number>;
  delibCounts: Map<string, number>;
  mandateCounts: Map<string, number>;
  wsCounts: Map<string, number>;
  openCmtCounts: Map<string, number>;
  convCounts: Map<string, number>;
} {
  const daemonDb = deps.store.getDatabase();
  const cogDb = deps.memoryStore.getDatabase();
  const excludedBotArr = [...opts.excludedBotIds];
  const convBotFilter =
    excludedBotArr.length > 0
      ? ` WHERE (speaker_json IS NULL OR COALESCE(json_extract(speaker_json, '$.botId'), '') NOT IN (${excludedBotArr.map(() => "?").join(", ")}))`
      : "";

  const wsWhereParts: string[] = [];
  if (!opts.includeArchived) wsWhereParts.push(`lifecycle_state = 'active'`);
  if (excludedBotArr.length > 0) {
    wsWhereParts.push(`(bot_id IS NULL OR bot_id NOT IN (${excludedBotArr.map(() => "?").join(", ")}))`);
  }
  const wsWhereSql = wsWhereParts.length > 0 ? ` WHERE ${wsWhereParts.join(" AND ")}` : "";

  return {
    noteCounts: queryCountBySpace(
      cogDb.prepare(`SELECT space_id, COUNT(*) AS cnt FROM notes GROUP BY space_id`).all() as Array<{
        space_id: string | null;
        cnt: number;
      }>,
    ),
    delibCounts: queryCountBySpace(
      daemonDb.prepare(`SELECT space_id, COUNT(*) AS cnt FROM deliberations GROUP BY space_id`).all() as Array<{
        space_id: string | null;
        cnt: number;
      }>,
    ),
    mandateCounts: queryCountBySpace(
      daemonDb.prepare(`SELECT space_id, COUNT(*) AS cnt FROM mandates GROUP BY space_id`).all() as Array<{
        space_id: string | null;
        cnt: number;
      }>,
    ),
    wsCounts: queryCountBySpace(
      daemonDb
        .prepare(`SELECT space_id, COUNT(*) AS cnt FROM workstream_bindings${wsWhereSql} GROUP BY space_id`)
        .all(...excludedBotArr) as Array<{ space_id: string | null; cnt: number }>,
    ),
    openCmtCounts: queryCountBySpace(
      cogDb
        .prepare(
          `SELECT space_id, COUNT(*) AS cnt FROM commitment_ledger
           WHERE status IN ('proposed', 'acknowledged', 'accepted', 'disputed')
           GROUP BY space_id`,
        )
        .all() as Array<{ space_id: string | null; cnt: number }>,
    ),
    convCounts: queryCountBySpace(
      daemonDb
        .prepare(
          `SELECT space_id, COUNT(DISTINCT conversation_id) AS cnt FROM chat_turns${convBotFilter} GROUP BY space_id`,
        )
        .all(...excludedBotArr) as Array<{ space_id: string | null; cnt: number }>,
    ),
  };
}
