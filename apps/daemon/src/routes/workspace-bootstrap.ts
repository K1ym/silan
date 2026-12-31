import crypto from "node:crypto";
import type { Context, Hono } from "hono";
import {
  isSystemPersonalInboxSpace,
  PERSONAL_CHAT_SPACE_ALIAS,
  PERSONAL_INBOX_SPACE_ID,
  SpaceIdSchema,
  SpaceSnapshotResponseSchema,
  WorkspaceBootstrapResponseSchema,
  type Bot,
  type CanvasEdgeInput,
  type CanvasNodeInput,
  type Space,
  type WorkspaceBootstrapResponse,
  type WorkspaceThreadSummary,
} from "../../../../packages/contracts/src/index.ts";
import {
  isBotCompartmentShredded,
  isCompartmentShreddedAnywhere,
  isSpaceCompartmentShredded,
} from "../runtime/basis.ts";
import { isIdentifiedHumanOwner } from "../runtime/detached-runs.ts";
import { resolveOrProvisionPersonalInboxSpace } from "../s2/space-instructions.ts";
import {
  markSharedSpaceResponse,
  PRE_REDACTED_SENTINEL_SPACE_ID,
  redactBySpaceScope,
} from "../security/shared-space-policy.ts";
import { browseSpaceMountRoot, buildSpaceContents } from "../services/space-contents.ts";
import {
  buildSpaceSnapshot,
  collectHistoryExclusions,
  collectPerSpaceAggregateCounts,
  filterLiveDriftAlerts,
} from "../services/workspace-snapshot.ts";
import { mergeDetachedConversationSummaries } from "../stores/attempts.ts";
import { resolveCognitionQueries } from "../stores/cognition-queries.ts";
import { buildCompartmentShredded410Body } from "../stores/cursor-monotonic.ts";
import { listVisibleRing0Effects } from "../stores/effects.ts";
import type { ConversationSummary } from "../stores/settings.ts";
import {
  derivePersonalSpaceCompartmentId,
  type DaemonAuthContext,
  type DaemonVariables,
  type RouteMemoryWikiDeps,
  type RouteNotesDeps,
  type RouteSafeDaemonDeps,
  type RouteStorageCoreDeps,
} from "../types.ts";
import {
  deriveActorId,
  isReservedCompartmentId,
  isUnrestrictedHuman,
  resolveAuthorizedSpaceId,
} from "./helpers.ts";
import { DAEMON_VERSION } from "./index.ts";

const DUE_SOON_WINDOW_MS = 48 * 60 * 60 * 1000;
const PENDING_APPROVAL_STATES = new Set(["Prepared", "Authorized"]);

export function copyPersonalNotesAndCanvasesToSharedSpace(params: {
  deps: Pick<RouteStorageCoreDeps, "kernel" | "store"> &
    Pick<RouteMemoryWikiDeps, "memoryStore"> &
    Partial<Pick<RouteNotesDeps, "noteStore">>;
  sourceSpace: Space;
  sharedSpaceRow: Space;
  actorId: string;
  authorityEpoch: number;
}): void {
  const { deps, sourceSpace, sharedSpaceRow, actorId, authorityEpoch } = params;
  const noteStore = deps.noteStore;
  if (!noteStore) return;

  const noteIdMap = new Map<string, string>();
  const blockIdMap = new Map<string, string>();
  const existingNotes = noteStore
    .listNotes({ spaceId: sourceSpace.id })
    .filter((n) => n.wikiStatus !== "archived" && !isCompartmentShreddedAnywhere(deps, n.compartmentId));

  for (const srcNote of existingNotes) {
    const blockDrafts = srcNote.blocks.map((blk) => {
      const newBlkId = `blk_${crypto.randomUUID().slice(0, 12)}`;
      blockIdMap.set(blk.id, newBlkId);
      return {
        id: newBlkId,
        kind: blk.kind,
        headingLevel: blk.headingLevel,
        content: blk.content,
        author: blk.attribution.author,
        actorId: blk.attribution.actorId || actorId,
        ...(blk.attribution.sourceRef ? { sourceRef: blk.attribution.sourceRef } : {}),
      };
    });
    const copiedNote = noteStore.createNote({
      spaceId: sharedSpaceRow.id,
      compartmentId: sharedSpaceRow.compartmentId,
      title: srcNote.title,
      author: "user",
      actorId,
      blocks: blockDrafts,
      tags: srcNote.tags,
    });
    noteIdMap.set(srcNote.id, copiedNote.id);
    deps.store.emitEvent({
      type: "note.created",
      spaceId: sharedSpaceRow.id,
      entityId: copiedNote.id,
      authorityEpoch,
      payload: {
        title: copiedNote.title,
        revision: copiedNote.revision,
        blockCount: copiedNote.blocks.length,
        author: "user",
        actorId,
        migratedFromNoteId: srcNote.id,
        migratedFromSpaceId: sourceSpace.id,
      },
    });
  }

  for (const cs of noteStore.listCanvases({ spaceId: sourceSpace.id })) {
    const srcCanvas = noteStore.getCanvas(cs.id, { spaceId: sourceSpace.id });
    if (!srcCanvas) continue;
    const mappedNodes: CanvasNodeInput[] = srcCanvas.nodes.map((node) => {
      const srcSilan = node.silan;
      let cleanSilan: CanvasNodeInput["silan"] | undefined;
      if (srcSilan) {
        const mappedNoteId = srcSilan.refNoteId ? noteIdMap.get(srcSilan.refNoteId) : undefined;
        const mappedBlockId =
          mappedNoteId && srcSilan.refBlockId ? blockIdMap.get(srcSilan.refBlockId) : undefined;
        const mappedSpec = srcSilan.surfaceSpec
          ? {
              ...srcSilan.surfaceSpec,
              ...(srcSilan.surfaceSpec.binding
                ? {
                    binding: {
                      ...srcSilan.surfaceSpec.binding,
                      spaceId: sharedSpaceRow.id,
                      ...("noteId" in srcSilan.surfaceSpec.binding &&
                      typeof srcSilan.surfaceSpec.binding.noteId === "string"
                        ? { noteId: noteIdMap.get(srcSilan.surfaceSpec.binding.noteId) ?? srcSilan.surfaceSpec.binding.noteId }
                        : {}),
                    },
                  }
                : {}),
              ...(srcSilan.surfaceSpec.provenance
                ? { provenance: { ...srcSilan.surfaceSpec.provenance, spaceId: sharedSpaceRow.id } }
                : {}),
            }
          : undefined;
        const candidate = {
          ...(mappedNoteId ? { refNoteId: mappedNoteId } : {}),
          ...(mappedBlockId ? { refBlockId: mappedBlockId } : {}),
          ...(srcSilan.refSurfaceId ? { refSurfaceId: srcSilan.refSurfaceId } : {}),
          ...(srcSilan.refSpaceId ? { refSpaceId: sharedSpaceRow.id } : {}),
          ...(srcSilan.sourceRef ? { sourceRef: srcSilan.sourceRef } : {}),
          ...(mappedSpec ? { surfaceSpec: mappedSpec } : {}),
        };
        if (Object.keys(candidate).length > 0) cleanSilan = candidate;
      }
      const base = {
        id: node.id,
        x: node.x,
        y: node.y,
        width: node.width,
        height: node.height,
        ...(node.color ? { color: node.color } : {}),
        ...(cleanSilan ? { silan: cleanSilan } : {}),
      };
      if (node.type === "text") return { ...base, type: "text" as const, text: node.text };
      if (node.type === "file") {
        return { ...base, type: "file" as const, file: node.file, ...(node.subpath ? { subpath: node.subpath } : {}) };
      }
      if (node.type === "link") return { ...base, type: "link" as const, url: node.url };
      return {
        ...base,
        type: "group" as const,
        ...(node.label !== undefined ? { label: node.label } : {}),
        ...(node.background ? { background: node.background } : {}),
        ...(node.backgroundStyle ? { backgroundStyle: node.backgroundStyle } : {}),
      };
    });
    const mappedEdges: CanvasEdgeInput[] = srcCanvas.edges.map((edge) => ({
      id: edge.id,
      fromNode: edge.fromNode,
      toNode: edge.toNode,
      ...(edge.fromSide ? { fromSide: edge.fromSide } : {}),
      ...(edge.toSide ? { toSide: edge.toSide } : {}),
      ...(edge.fromEnd ? { fromEnd: edge.fromEnd } : {}),
      ...(edge.toEnd ? { toEnd: edge.toEnd } : {}),
      ...(edge.color ? { color: edge.color } : {}),
      ...(edge.label ? { label: edge.label } : {}),
      ...(edge.silan?.relationKind ? { silan: { relationKind: edge.silan.relationKind } } : {}),
    }));
    const copiedCanvas = noteStore.createCanvas({
      spaceId: sharedSpaceRow.id,
      compartmentId: sharedSpaceRow.compartmentId,
      title: srcCanvas.title,
      kind: srcCanvas.kind,
      tags: srcCanvas.tags,
      nodes: mappedNodes,
      edges: mappedEdges,
      author: "user",
      actorId,
      strictCompartmentId: sharedSpaceRow.compartmentId,
    });
    deps.store.emitEvent({
      type: "canvas.created",
      spaceId: sharedSpaceRow.id,
      entityId: copiedCanvas.id,
      authorityEpoch,
      payload: {
        title: copiedCanvas.title,
        kind: copiedCanvas.kind,
        revision: copiedCanvas.revision,
        nodeCount: copiedCanvas.nodes.length,
        edgeCount: copiedCanvas.edges.length,
        author: "user",
        actorId,
        migratedFromCanvasId: srcCanvas.id,
        migratedFromSpaceId: sourceSpace.id,
      },
    });
  }
}

function isDetachedConversationListEligible(
  deps: RouteSafeDaemonDeps,
  auth: DaemonAuthContext,
  actorId: string,
  space: Space,
): boolean {
  return (
    deps.enableDetachedRuns === true &&
    deps.store.attempts.isDetachedStorageEnabled() &&
    isUnrestrictedHuman(auth) &&
    isIdentifiedHumanOwner(actorId) &&
    space.spaceKind === "personal" &&
    space.status === "active" &&
    space.lifecycleState === "active" &&
    space.archivedAtMs === null
  );
}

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

function resolveAuthorizedActiveSpaceForContents(
  c: Context<{ Variables: DaemonVariables }>,
  deps: RouteSafeDaemonDeps,
): { ok: true; space: Space } | { ok: false; res: Response } {
  const auth = c.get("auth");
  const spaceId = c.req.param("id");
  if (!spaceId) return { ok: false, res: c.json({ error: "SpaceNotFound" }, 404) };
  const scope = resolveAuthorizedSpaceId(auth, spaceId);
  if (!scope.ok) return { ok: false, res: c.json({ error: scope.error }, scope.status) };

  const space = deps.store.getSpace(spaceId);
  if (!space) return { ok: false, res: c.json({ error: "SpaceNotFound" }, 404) };
  if (isReservedCompartmentId(space.compartmentId)) {
    return { ok: false, res: c.json({ error: "ReservedCompartmentId" }, 403) };
  }
  markSharedSpaceResponse(c, deps, space.id);
  if (isSpaceCompartmentShredded(deps, space)) {
    return {
      ok: false,
      res: c.json(
        buildCompartmentShredded410Body({
          compartmentId: space.compartmentId,
          shreddedSpaceId: space.id,
          snapshotCursor: deps.store.getLatestCursor(),
        }),
        410,
      ),
    };
  }
  if (space.spaceKind === "shared" && deps.sharedSpaces.getSharedSpace(space.id)?.status === "tombstoned") {
    return {
      ok: false,
      res: c.json(
        {
          error: `ShareWithdrawn: incremental sync and shared access are blocked for '${space.id}' after share withdrawal`,
          code: "share_withdrawn",
          shareWithdrawn: true,
          incrementalSyncBlocked: true,
          previouslyDisclosedCannotBeRecalled: true,
        },
        409,
      ),
    };
  }
  if (space.lifecycleState === "archived" || space.status === "dropped") {
    return { ok: false, res: c.json({ error: `SpaceArchived: wake space '${space.id}' first` }, 409) };
  }
  return { ok: true, space };
}

/**
 * Registers read-only aggregation endpoints that eliminate the frontend hydration request storm:
 * - `GET /api/workspace/bootstrap`: single round-trip global summary + optional active space snapshot
 * - `GET /api/spaces/:id/snapshot`: single round-trip on-demand full space snapshot
 * - `GET /api/spaces/:id/contents`: lightweight storage-only space directory (lazy mount roots, note & canvas refs)
 * - `GET /api/spaces/:id/contents/mounts/:mountRef`: on-demand bounded 1-level read-only browse of a snapshot mount root
 * Zero schema changes; strictly honors auth, compartment isolation, archive, and shred invariants.
 */
export function registerWorkspaceBootstrapRoutes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: RouteSafeDaemonDeps,
): void {
  app.get("/api/spaces/:id/contents", (c) => {
    const resolved = resolveAuthorizedActiveSpaceForContents(c, deps);
    if (!resolved.ok) return resolved.res;

    const rawIncludeArchived = c.req.query("includeArchived");
    if (
      rawIncludeArchived !== undefined &&
      rawIncludeArchived !== "" &&
      rawIncludeArchived !== "true" &&
      rawIncludeArchived !== "false"
    ) {
      return c.json({ error: "InvalidQuery: includeArchived must be 'true' or 'false'" }, 400);
    }
    const includeArchived = rawIncludeArchived === "true";

    return c.json(buildSpaceContents(deps, resolved.space, { includeArchived }));
  });

  app.get("/api/spaces/:id/contents/mounts/:mountRef", (c) => {
    const resolved = resolveAuthorizedActiveSpaceForContents(c, deps);
    if (!resolved.ok) return resolved.res;

    const limitRes = parseBoundedIntQuery(c.req.query("limit"), 100, 1, 200, "limit");
    if (!limitRes.ok) return c.json({ error: limitRes.error }, 400);

    const outcome = browseSpaceMountRoot(deps, resolved.space, {
      mountRef: c.req.param("mountRef"),
      subpath: c.req.query("subpath"),
      maxEntries: limitRes.value,
    });
    if (!outcome.ok) {
      return c.json(
        outcome.code ? { error: outcome.error, code: outcome.code } : { error: outcome.error },
        outcome.status,
      );
    }
    return c.json(outcome.data);
  });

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
    const actor = deriveActorId(auth);
    if (isDetachedConversationListEligible(deps, auth, actor, space)) {
      const detached = deps.store.attempts.listDetachedConversationSummariesForOwner({
        spaceId: space.id,
        ownerActorId: actor,
        limit: 200,
      });
      if (detached.length > 0) {
        const persisted = deps.store.listSpaceConversations(space.id, collectHistoryExclusions(deps));
        const merged = mergeDetachedConversationSummaries(persisted, detached);
        if (merged.length > persisted.length) {
          return c.json(
            SpaceSnapshotResponseSchema.parse({
              ...snapshot,
              conversations: merged.slice(0, convLimitRes.value),
              counts: {
                ...snapshot.counts,
                conversations: merged.length,
              },
            }),
          );
        }
      }
    }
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
      const isPersonalAlias =
        (rawActiveSpaceId === PERSONAL_CHAT_SPACE_ALIAS &&
          deps.store.getSpace(PERSONAL_CHAT_SPACE_ALIAS) === undefined) ||
        rawActiveSpaceId === PERSONAL_INBOX_SPACE_ID;
      if (isPersonalAlias) {
        const personalRes = resolveOrProvisionPersonalInboxSpace(deps, auth);
        if (!personalRes.ok) {
          return c.json({ error: personalRes.error }, personalRes.status);
        }
        activeSpace = personalRes.space;
      } else {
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
    }

    const nowMs = deps.nowMs();
    const cogQueries = resolveCognitionQueries(deps);
    const historyExcl = collectHistoryExclusions(deps);
    const exclCmps = historyExcl.excludedCompartmentIds;
    const exclBots = historyExcl.excludedBotIds;

    // 1. Live non-shredded spaces visible to caller (excludes hidden system personal inbox and superseded upgraded personal duplicates)
    const rawVisibleSpaces: Space[] = unrestricted
      ? deps.store
          .listSpaces({ includeArchived: true })
          .filter(
            (s) =>
              !isSystemPersonalInboxSpace(s) &&
              !isSpaceCompartmentShredded(deps, s) &&
              !isReservedCompartmentId(s.compartmentId),
          )
      : (() => {
          const owned = deps.store.getSpace(auth.spaceId!);
          if (
            !owned ||
            isSystemPersonalInboxSpace(owned) ||
            isSpaceCompartmentShredded(deps, owned) ||
            isReservedCompartmentId(owned.compartmentId)
          ) {
            return [];
          }
          return [owned];
        })();
    const liveActiveSharedIds = new Set(
      rawVisibleSpaces
        .filter(
          (s) =>
            s.spaceKind === "shared" &&
            s.status === "active" &&
            s.lifecycleState === "active" &&
            deps.sharedSpaces.getSharedSpace(s.id)?.status !== "tombstoned",
        )
        .map((s) => s.id),
    );
    const allLiveSpaces: Space[] = rawVisibleSpaces.filter((s) => {
      if (s.spaceKind !== "personal") return true;
      for (const tag of s.tags) {
        const targetId = tag.startsWith("upgraded_to_shared:")
          ? tag.slice("upgraded_to_shared:".length)
          : tag.startsWith("upgraded_shared:")
            ? tag.slice("upgraded_shared:".length)
            : null;
        if (targetId && liveActiveSharedIds.has(targetId)) {
          return false;
        }
      }
      return true;
    });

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

    const mountRows = deps.store.bots.listAllSpaceBotMounts();
    const mountedBotsBySpace = new Map<string, string[]>();
    const mountedSpacesByBot = new Map<string, string[]>();
    for (const row of mountRows) {
      if (!liveBotIds.has(row.botId) || !allLiveSpaceIds.has(row.spaceId)) continue;
      const botsArr = mountedBotsBySpace.get(row.spaceId) ?? [];
      botsArr.push(row.botId);
      mountedBotsBySpace.set(row.spaceId, botsArr);
      const spArr = mountedSpacesByBot.get(row.botId) ?? [];
      spArr.push(row.spaceId);
      mountedSpacesByBot.set(row.botId, spArr);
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

    const actor = deriveActorId(auth);
    const spaceConversationsById = new Map<string, ConversationSummary[]>();
    const detachedOnlyCountBySpace = new Map<string, number>();
    for (const sp of activeSpaces) {
      const persisted = deps.store.listSpaceConversations(sp.id, historyExcl);
      if (isDetachedConversationListEligible(deps, auth, actor, sp)) {
        const detached = deps.store.attempts.listDetachedConversationSummariesForOwner({
          spaceId: sp.id,
          ownerActorId: actor,
          limit: 200,
        });
        const merged = mergeDetachedConversationSummaries(persisted, detached);
        spaceConversationsById.set(sp.id, merged);
        if (merged.length > persisted.length) {
          detachedOnlyCountBySpace.set(sp.id, merged.length - persisted.length);
        }
      } else {
        spaceConversationsById.set(sp.id, persisted);
      }
    }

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
          conversations: (agg.convCounts.get(sp.id) ?? 0) + (detachedOnlyCountBySpace.get(sp.id) ?? 0),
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
        const a = cogQueries.getMemoryEntryRaw(item.entryAId);
        const b = cogQueries.getMemoryEntryRaw(item.entryBId);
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
      for (const conv of spaceConversationsById.get(sp.id) ?? []) {
        recentThreads.push({ scopeKind: "space", spaceId: sp.id, botId: null, ...conv });
      }
    }
    if (unrestricted) {
      for (const bot of activeBots) {
        for (const conv of deps.store.listBotConversations(bot.id)) {
          recentThreads.push({ scopeKind: "bot", spaceId: null, botId: bot.id, ...conv });
        }
      }
    }
    recentThreads.sort((a, b) => b.lastTurnAtMs - a.lastTurnAtMs || a.conversationId.localeCompare(b.conversationId));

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

    let activeSpaceSnapshot = activeSpace
      ? buildSpaceSnapshot(deps, auth, activeSpace, {
          includeArchived,
          includeFiles,
          memoryLimit: 100,
          conversationLimit: 30,
        })
      : null;
    if (
      activeSpaceSnapshot &&
      activeSpace &&
      isDetachedConversationListEligible(deps, auth, actor, activeSpace) &&
      (detachedOnlyCountBySpace.get(activeSpace.id) ?? 0) > 0
    ) {
      const mergedConvs = spaceConversationsById.get(activeSpace.id);
      if (mergedConvs) {
        activeSpaceSnapshot = {
          ...activeSpaceSnapshot,
          conversations: mergedConvs.slice(0, 30),
          counts: {
            ...activeSpaceSnapshot.counts,
            conversations: mergedConvs.length,
          },
        };
      }
    }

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
        ...(auth.ok && deps.enableDetachedRuns === true && deps.store.attempts.isDetachedStorageEnabled()
          ? { detachedRunsEnabled: true }
          : {}),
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
        ? redactBySpaceScope(deps, auth, { settings: deps.store.readRuntimeModelSettings(), activeDefaultModel: deps.defaultModel ?? null }, null)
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
