import { z } from "zod";
import type { Space } from "../../../../packages/contracts/src/index.ts";
import { isIdentifiedHumanOwner } from "../runtime/detached-runs.ts";
import { buildDetachedRunStatus } from "../s2/run-status.ts";
import type { DaemonAuthContext } from "../types.ts";
import {
  SpaceActivityViewSchema as BaseSpaceActivityViewSchema,
  createSpaceActivitySanitizer,
  resolveSpaceActivityAccess,
  type BuildSpaceActivityOptions,
  type SpaceActivityActiveRun,
  type SpaceActivityDeps,
  type SpaceActivityEntry,
  type SpaceActivityErrorResult,
  type SpaceActivityPendingApproval,
  type SpaceActivitySanitizer,
  type SpaceActivityUnverifiedEffect,
  type VerifiedSpaceActivityAccess,
} from "./space-activity-access.ts";
import {
  loadMountedFsHashByDisplayPath,
  reconcileExternalMountedFileChanges,
} from "./space-activity-fs-sync.ts";
import {
  isEventPreExcluded,
  mapDetachedRunStatusToOutcome,
  normalizeCanonicalActorString,
  probeFiberPendingState,
  projectEventToActivityEntry,
} from "./space-activity-projectors.ts";
import { createSpaceActivityLookups, type SpaceActivityLookups } from "./space-activity-queries.ts";

export const SPACE_ACTIVITY_UNOBSERVED_ACTION_KINDS = ["passive_view"] as const;
export const SpaceActivityUnobservedActionKindSchema = z.enum(SPACE_ACTIVITY_UNOBSERVED_ACTION_KINDS);
export type SpaceActivityUnobservedActionKind = z.infer<typeof SpaceActivityUnobservedActionKindSchema>;

export const SpaceActivityViewSchema = BaseSpaceActivityViewSchema.extend({
  unobservedActionKinds: z.array(SpaceActivityUnobservedActionKindSchema),
  semantics: BaseSpaceActivityViewSchema.shape.semantics
    .extend({
      unobservedActionKinds: z.array(SpaceActivityUnobservedActionKindSchema),
    })
    .strict(),
}).strict();
export type SpaceActivityView = z.infer<typeof SpaceActivityViewSchema>;

export {
  SPACE_ACTIVITY_ACTOR_KINDS,
  SPACE_ACTIVITY_CATEGORIES,
  SPACE_ACTIVITY_OUTCOMES,
  SpaceActivityEntrySchema,
  SpaceActivityLinkedAnnotationSchema,
  type BuildSpaceActivityOptions,
  type SpaceActivityActiveRun,
  type SpaceActivityActorKind,
  type SpaceActivityCategory,
  type SpaceActivityDeps,
  type SpaceActivityEntry,
  type SpaceActivityErrorResult,
  type SpaceActivityLinkedAnnotation,
  type SpaceActivityOutcome,
  type SpaceActivityPendingApproval,
  type SpaceActivityUnverifiedEffect,
} from "./space-activity-access.ts";

const FORWARD_SCAN_PAGE_SIZE = 250;
const MAX_FORWARD_SCAN_PAGES = 10;
const TAIL_SCAN_PAGE_SIZE = 200;
const MAX_TAIL_SCAN_PAGES = 10;

function collectCurrentProgress(params: {
  deps: SpaceActivityDeps;
  access: VerifiedSpaceActivityAccess;
  lookups: SpaceActivityLookups;
  sanitizer: SpaceActivitySanitizer;
  compactForAgent: boolean;
}): SpaceActivityView["currentProgress"] {
  const { deps, access, lookups, sanitizer, compactForAgent } = params;
  const space = access.liveSpace;
  const labelMax = compactForAgent ? 120 : 200;

  const pendingApprovals: SpaceActivityPendingApproval[] = [];
  const unverifiedEffects: SpaceActivityUnverifiedEffect[] = [];
  const seenUnverifiedIds = new Set<string>();
  const effectToBatchId = new Map<string, string>();

  const pushUnverified = (item: SpaceActivityUnverifiedEffect) => {
    if (seenUnverifiedIds.has(item.effectId) || unverifiedEffects.length >= 32) return;
    seenUnverifiedIds.add(item.effectId);
    unverifiedEffects.push(item);
  };

  for (const fiber of lookups.listAllVisibleFibers()) {
    if (!probeFiberPendingState(fiber, lookups).livePending) continue;
    pendingApprovals.push({
      kind: "s2_fiber",
      id: fiber.fiberId,
      actionKind: fiber.kind,
      label: sanitizer.redactText(fiber.summary, labelMax),
      outcome: "pending_approval",
      actorKind: fiber.ownership.ownerBotId || fiber.ownership.runId ? "assistant" : "unknown",
      actorId: fiber.ownership.ownerBotId ? `bot:${fiber.ownership.ownerBotId}` : fiber.ownership.runId ? "silan:brain" : null,
      batchId: fiber.batchId,
      effectId: fiber.effectId ?? null,
      updatedAtMs: fiber.updatedAtMs,
      openEndpoint: sanitizer.safeSpaceEndpoint(`/s2/fibers/${encodeURIComponent(fiber.fiberId)}`),
    });
    if (fiber.batchId) {
      const batch = lookups.getBatch(fiber.batchId);
      if (batch) {
        for (const f of batch.files) effectToBatchId.set(f.preassignedEffectId, batch.batchId);
      }
    }
  }

  for (const eff of lookups.listVisibleRing0PendingOrUnverified()) {
    const linkedBatchId = effectToBatchId.get(eff.effectId) ?? null;
    if (eff.state === "Prepared" || eff.state === "Authorized") {
      pendingApprovals.push({
        kind: "ring0_effect",
        id: eff.effectId,
        actionKind: eff.effectiveClass,
        label: sanitizer.toSafePathLabel(eff.targetPath),
        outcome: eff.state === "Authorized" ? "approved_unverified" : "pending_approval",
        actorKind: "unknown",
        actorId: null,
        batchId: linkedBatchId,
        effectId: eff.effectId,
        updatedAtMs: eff.execExpiresWallMs,
        openEndpoint: null,
      });
    }
    if (eff.state === "Authorized" || eff.state === "Dispatched" || eff.state === "OutcomeUnknown") {
      pushUnverified({
        effectId: eff.effectId,
        ring0State: eff.state,
        outcome: eff.state === "Authorized" ? "approved_unverified" : "outcome_unknown",
        sinkId: eff.sinkId,
        targetLabel: sanitizer.toSafePathLabel(eff.targetPath),
        batchId: linkedBatchId,
        authorizeEpoch: eff.authorizeEpoch,
      });
    }
  }

  const activeRuns: SpaceActivityActiveRun[] = [];
  const normalizedViewerActorId =
    normalizeCanonicalActorString(access.viewer.actorId).actorId ?? access.viewer.actorId;
  if (
    access.isHumanViewer &&
    space.spaceKind === "personal" &&
    deps.enableDetachedRuns === true &&
    deps.store.attempts.isDetachedStorageEnabled() &&
    isIdentifiedHumanOwner(normalizedViewerActorId) &&
    deps.noteStore &&
    deps.redactor
  ) {
    const candidateOwners =
      normalizedViewerActorId === access.viewer.actorId
        ? [normalizedViewerActorId]
        : [normalizedViewerActorId, access.viewer.actorId];
    const seenRunIds = new Set<string>();
    for (const ownerActorId of candidateOwners) {
      const runs = deps.store.attempts.listDetachedRunsForOwner({
        spaceId: space.id,
        ownerActorId,
        limit: compactForAgent ? 8 : 20,
      });
      for (const att of runs) {
        if (seenRunIds.has(att.runId)) continue;
        seenRunIds.add(att.runId);
        const view = buildDetachedRunStatus(
          {
            dataDir: deps.dataDir, kernel: deps.kernel, store: deps.store, envelopeStore: deps.envelopeStore,
            noteStore: deps.noteStore, getRedactorForSpace: deps.getRedactorForSpace ?? (() => deps.redactor!), redactor: deps.redactor,
          },
          space,
          att,
        );
        if (view.runStatus === "completed" && view.unknownEffectIds.length === 0) continue;
        activeRuns.push({
          runId: view.runId,
          runStatus: view.runStatus,
          outcome: mapDetachedRunStatusToOutcome(view.runStatus),
          actorKind: "assistant",
          actorId: "silan:brain",
          suspendedFiberId: view.suspendedFiberId,
          replayForbidden: view.replayForbidden,
          unknownEffectCount: view.unknownEffectIds.length,
          touchedNoteCount: view.touchedNotes?.length ?? 0,
          startedAtMs: view.startedAtMs,
          endedAtMs: view.endedAtMs,
        });
      }
    }
  }

  return {
    pendingApprovals: pendingApprovals.slice(0, compactForAgent ? 10 : 32),
    activeRuns: activeRuns.slice(0, compactForAgent ? 8 : 20),
    activeCanvases: lookups.listActiveCanvasSummaries(compactForAgent ? 6 : 12),
    unverifiedEffects,
  };
}

/**
 * Reconstructible, read-only, authorization-filtered Space activity view with independent caller cursors.
 * Reuses existing monotonic `daemon_events`, Ring-0 effects, Living Notes, Canvases, Margin Notes,
 * S2 batch/fiber manifests, detached runs, mandates/deliberations, and workspace grants with ZERO new tables.
 */
export function buildSpaceActivityView(
  deps: SpaceActivityDeps,
  auth: DaemonAuthContext,
  space: Space,
  opts: BuildSpaceActivityOptions = {},
): { readonly ok: true; readonly view: SpaceActivityView } | SpaceActivityErrorResult {
  const access = resolveSpaceActivityAccess(deps, auth, space, opts);
  if (!access.ok) return access;

  const liveSpace = access.liveSpace;
  reconcileExternalMountedFileChanges({ deps, auth, space: liveSpace });
  const liveFsHashes = loadMountedFsHashByDisplayPath(deps, liveSpace);

  const compactForAgent = opts.compactForAgent === true;
  const limit = Math.max(1, Math.min(compactForAgent ? 25 : 100, Math.floor(opts.limit ?? (compactForAgent ? 10 : 50))));
  const windowMode = opts.window ?? "forward";
  const requestedAfterCursor = opts.afterCursor !== undefined ? Math.max(0, Math.floor(opts.afterCursor)) : null;
  const includeArchived = opts.includeArchived === true && access.isHumanViewer;
  const includeAnnotations = opts.includeAnnotations !== false;

  const sanitizer = createSpaceActivitySanitizer(deps, auth, liveSpace, opts.extraRedactor);
  const lookups = createSpaceActivityLookups(deps, auth, access, sanitizer, {
    includeArchived,
    includeAnnotations,
    compactForAgent,
    preAttenuatedMemoryCtx: opts.preAttenuatedMemoryCtx,
  });

  const latestCursor = deps.store.getLatestCursor();
  const cursorAhead = requestedAfterCursor !== null && requestedAfterCursor > latestCursor;
  const epochDrifted =
    opts.knownAuthorityEpoch !== undefined && opts.knownAuthorityEpoch !== lookups.currentAuthorityEpoch;

  const items: SpaceActivityEntry[] = [];
  let hasMore = false;
  let truncatedOlder = false;
  let nextCursor = requestedAfterCursor ?? 0;

  if (!cursorAhead && windowMode === "latest") {
    // Tail-bounded reverse scan starting at latestCursor: never scans from cursor 0 or misses events past 10k rows.
    let beforeCursor = latestCursor + 1;
    let pagesScanned = 0;
    const tailReversed: SpaceActivityEntry[] = [];
    let foundExtraVisible = false;
    let olderPagesRemain = false;

    while (pagesScanned < MAX_TAIL_SCAN_PAGES) {
      const page = deps.store.getSpaceActivityEventsBefore(liveSpace.id, beforeCursor, TAIL_SCAN_PAGE_SIZE);
      pagesScanned += 1;
      if (page.events.length === 0) {
        olderPagesRemain = false;
        break;
      }

      for (const ev of page.events) {
        beforeCursor = ev.cursor;
        if (isEventPreExcluded(ev, access, lookups)) continue;
        let belongs = ev.spaceId === liveSpace.id;
        if (!belongs && ev.spaceId === null && ev.type.startsWith("effect.") && ev.entityId) {
          const owner = lookups.resolveEffectOwner(ev.entityId);
          belongs = owner.exists && owner.owningSpaceId === liveSpace.id;
        }
        if (!belongs) continue;

        const projected = projectEventToActivityEntry({
          deps, access, lookups, sanitizer, event: ev, includeArchived, includeAnnotations, compactForAgent, liveFsHashes,
        });
        if (!projected) continue;

        if (tailReversed.length < limit) {
          tailReversed.push(projected);
        } else {
          foundExtraVisible = true;
          break;
        }
      }

      if (foundExtraVisible) break;
      olderPagesRemain = page.hasOlder;
      if (!page.hasOlder) break;
    }

    tailReversed.reverse();
    items.push(...tailReversed);
    truncatedOlder = foundExtraVisible || olderPagesRemain;
    nextCursor = latestCursor;
    hasMore = false;
  } else if (!cursorAhead) {
    let scanCursor = requestedAfterCursor ?? 0;
    let pagesScanned = 0;

    while (pagesScanned < MAX_FORWARD_SCAN_PAGES) {
      const batch = deps.store.getSpaceActivityEventsAfter(liveSpace.id, scanCursor, FORWARD_SCAN_PAGE_SIZE);
      pagesScanned += 1;
      if (batch.events.length === 0) {
        nextCursor = Math.max(nextCursor, latestCursor);
        break;
      }

      let reachedLimit = false;
      for (const ev of batch.events) {
        scanCursor = ev.cursor;
        if (isEventPreExcluded(ev, access, lookups)) continue;
        let belongs = ev.spaceId === liveSpace.id;
        if (!belongs && ev.spaceId === null && ev.type.startsWith("effect.") && ev.entityId) {
          const owner = lookups.resolveEffectOwner(ev.entityId);
          belongs = owner.exists && owner.owningSpaceId === liveSpace.id;
        }
        if (!belongs) continue;

        const projected = projectEventToActivityEntry({
          deps, access, lookups, sanitizer, event: ev, includeArchived, includeAnnotations, compactForAgent, liveFsHashes,
        });
        if (!projected) continue;

        if (items.length < limit) {
          items.push(projected);
          nextCursor = ev.cursor;
        } else {
          hasMore = true;
          reachedLimit = true;
          break;
        }
      }

      if (reachedLimit) break;
      if (!batch.hasMore) {
        nextCursor = Math.max(nextCursor, latestCursor);
        break;
      }
      if (pagesScanned >= MAX_FORWARD_SCAN_PAGES) {
        // Never jump nextCursor past unscanned space events when bounded scan budget exhausts.
        hasMore = true;
        nextCursor = Math.max(nextCursor, scanCursor);
      }
    }
  } else {
    nextCursor = latestCursor;
  }

  const currentProgress = collectCurrentProgress({ deps, access, lookups, sanitizer, compactForAgent });
  const normalizedItems: SpaceActivityEntry[] = items.map((item) =>
    item.linkedAnnotations.length === 0
      ? item
      : {
          ...item,
          linkedAnnotations: item.linkedAnnotations.map((ann) => ({
            ...ann,
            actorId: ann.actorId ? (normalizeCanonicalActorString(ann.actorId).actorId ?? ann.actorId) : null,
          })),
        },
  );
  const linkedAnnotationsCount = normalizedItems.reduce((sum, item) => sum + item.linkedAnnotations.length, 0);
  const normalizedViewer = {
    ...access.viewer,
    actorId: normalizeCanonicalActorString(access.viewer.actorId).actorId ?? access.viewer.actorId,
  };

  const view = SpaceActivityViewSchema.parse({
    viewVersion: 1,
    spaceId: liveSpace.id,
    spaceKind: liveSpace.spaceKind,
    authorityEpoch: lookups.currentAuthorityEpoch,
    generatedAtMs: lookups.nowMs,
    viewer: normalizedViewer,
    unobservedActionKinds: [...SPACE_ACTIVITY_UNOBSERVED_ACTION_KINDS],
    cursor: {
      requestedAfterCursor,
      nextCursor,
      latestCursor,
      hasMore,
      truncatedOlder,
      status: cursorAhead ? "cursor_ahead_of_latest" : "ok",
      reconcileRequired: cursorAhead || epochDrifted,
    },
    semantics: {
      reconstructibleView: true,
      containsRawEventPayloads: false,
      containsChatTranscripts: false,
      containsFileBodies: false,
      containsCredentials: false,
      containsKeyboardTelemetry: false,
      treatsActionsAsLongTermPreferences: false,
      unobservedActionKinds: [...SPACE_ACTIVITY_UNOBSERVED_ACTION_KINDS],
    },
    items: normalizedItems,
    currentProgress,
    counts: {
      returned: normalizedItems.length,
      pendingApprovals: currentProgress.pendingApprovals.length,
      activeRuns: currentProgress.activeRuns.length,
      unverifiedEffects: currentProgress.unverifiedEffects.length,
      linkedAnnotations: linkedAnnotationsCount,
    },
  });

  return { ok: true, view };
}
