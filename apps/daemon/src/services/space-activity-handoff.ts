import crypto from "node:crypto";
import { z } from "zod";
import {
  DEFAULT_S2_PROMPT_FRAGMENTS,
  renderSafePromptTemplate,
  type S2PromptFragments,
} from "../../../../packages/cognition/src/index.ts";
import {
  BatchCoEditManifestSchema,
  IdSchema,
  NonNegativeEpochMsSchema,
  S2SuspendedFiberStateSchema,
  SpaceIdSchema,
  type Bot,
  type Space,
} from "../../../../packages/contracts/src/index.ts";
import type { MemoryAccessContext } from "../../../../packages/memory/src/index.ts";
import { assertArtifactsDirIntegrity } from "../../../../packages/ports/src/effects/index.ts";
import type { OutputRedactor } from "../../../../packages/secrets/src/index.ts";
import {
  isBotCompartmentShredded,
  isCompartmentShreddedAnywhere,
  isSpaceCompartmentShredded,
  validateRunBasis,
  type RunBasisSnapshot,
} from "../runtime/basis.ts";
import {
  ASYNC_SUBTASK_RECIPE_TAG,
  inspectCollaborationBaselineFreshness,
  isIndependentSubtaskParticipant,
} from "../runtime/collaboration-baseline.ts";
import { isIdentifiedHumanOwner } from "../runtime/detached-runs.ts";
import type { DaemonAuthContext, RouteSafeDaemonDeps } from "../types.ts";
import {
  createSpaceActivitySanitizer,
  resolveSpaceActivityAccess,
  type SpaceActivityDeps,
  type SpaceActivityEntry,
} from "./space-activity-access.ts";
import { normalizeCanonicalActorString } from "./space-activity-projectors.ts";
import { buildSpaceActivityView } from "./space-activity.ts";

const MAX_HANDOFF_ACTIVITY_ITEMS = 8;
const MAX_HANDOFF_SUBTASKS = 5;
const MAX_ACKED_SUBTASK_ENTRIES = 64;
const MAX_PENDING_RESUME_HANDOFFS = 256;

const TERMINAL_SUBTASK_STATUSES = new Set([
  "converged",
  "stalled_no_new_evidence",
  "budget_exhausted",
  "revoked_by_epoch",
  "cancelled",
  "failed",
]);

/** Workspace-change actions surfaced on Turn 1 of a fresh conversation (omits space.created/L0/L1 baseline setup). */
const INITIAL_HANDOFF_ACTION_PREFIXES = [
  "note.", "canvas.", "surface.", "effect.", "file.external_", "batch_coedit.",
  "s2.fiber_", "s2.run_", "workspace_grant.", "trust_cell.",
  "margin_note.", "plan.", "playbook.", "collaboration.",
  "connector.", "node.lease_", "workstream.",
] as const;

const INITIAL_HANDOFF_EXACT_ACTIONS = new Set([
  "mandate.flipped",
  "deliberation.flipped",
  "clip.created",
  "contract.changed",
  "space.woken",
  "memory.deleted",
  "memory.suppressed",
  "memory.consolidation_undone",
]);

const AckedSubtaskStampSchema = z
  .object({
    status: z.string().min(1).max(64),
    updatedAtMs: NonNegativeEpochMsSchema,
    latestRoundIndex: z.number().int().nonnegative(),
  })
  .strict();

const SpaceHandoffCursorStateSchema = z
  .object({
    version: z.literal(1),
    spaceId: SpaceIdSchema,
    compartmentId: z.string().min(1).max(160),
    conversationId: z.string().min(1).max(160),
    viewerActorId: z.string().min(1).max(160),
    lastActivityCursor: z.number().int().nonnegative(),
    lastAuthorityEpoch: z.number().int().min(1),
    ackedSubtaskRuns: z.record(IdSchema, AckedSubtaskStampSchema),
    updatedAtMs: NonNegativeEpochMsSchema,
  })
  .strict();
type SpaceHandoffCursorState = z.infer<typeof SpaceHandoffCursorStateSchema>;

interface SubtaskHandoffNotice {
  readonly runId: string;
  readonly goal: string;
  readonly status: string;
  readonly executor: string;
  readonly latestRoundIndex: number;
  readonly evidenceCount: number;
  readonly evidenceAccepted: boolean | null;
  readonly disagreementCount: number;
  readonly revokedOrCancelled: boolean;
  readonly freshnessStatus: "current" | "stale" | "unknown";
  readonly driftedTargets: string[];
  readonly stamp: { readonly status: string; readonly updatedAtMs: number; readonly latestRoundIndex: number };
}

export interface PrepareSpaceActivityHandoffParams {
  readonly deps: SpaceActivityDeps;
  readonly auth: DaemonAuthContext;
  readonly space: Space;
  readonly bot?: Bot | null;
  readonly conversationId: string;
  readonly memoryCtx?: MemoryAccessContext;
  readonly extraRedactor?: OutputRedactor;
  readonly promptFragments?: S2PromptFragments;
  readonly excludeRunId?: string | null;
  readonly excludeFiberId?: string | null;
  readonly resumeMode?: boolean;
  readonly snapshotCreatedAtMs?: number;
  /** Optional key (e.g. turnId) staging a deferred commit for resume continuation without mutating cursor on failure. */
  readonly pendingTurnKey?: string | null;
  /** Optional dynamicParts array to receive `promptBlock` when non-empty. */
  readonly appendTo?: string[];
}

export interface PreparedSpaceActivityHandoff {
  readonly active: boolean;
  readonly promptBlock: string;
  readonly activityCount: number;
  readonly subtaskCount: number;
  readonly reconcileRequired: boolean;
  /** Persists the observed handoff watermark strictly AFTER turn/resume succeeds cleanly (in-flight failures skip commit). */
  readonly commit: () => void;
}

interface PendingResumeHandoffEntry {
  readonly commit: () => void;
}

const pendingResumeHandoffs = new WeakMap<object, Map<string, PendingResumeHandoffEntry>>();
const activePendingStoreRefs = new Set<WeakRef<object>>();

function makePendingKey(spaceId: string, turnId: string): string {
  return `${spaceId}\0${turnId}`;
}

function getOrCreateStorePendingHandoffs(store: object): Map<string, PendingResumeHandoffEntry> {
  let map = pendingResumeHandoffs.get(store);
  if (!map) {
    map = new Map<string, PendingResumeHandoffEntry>();
    pendingResumeHandoffs.set(store, map);
  }
  let hasLiveRef = false;
  for (const ref of activePendingStoreRefs) {
    const alive = ref.deref();
    if (!alive) {
      activePendingStoreRefs.delete(ref);
      continue;
    }
    if (alive === store) {
      hasLiveRef = true;
    } else if ((pendingResumeHandoffs.get(alive)?.size ?? 0) === 0) {
      activePendingStoreRefs.delete(ref);
    }
  }
  if (!hasLiveRef) {
    activePendingStoreRefs.add(new WeakRef(store));
  }
  return map;
}

function resolvePendingHandoffMap(
  key: string,
  store?: object | null,
): Map<string, PendingResumeHandoffEntry> | null {
  if (store && typeof store === "object") {
    return pendingResumeHandoffs.get(store) ?? null;
  }
  let matched: Map<string, PendingResumeHandoffEntry> | null = null;
  let matchCount = 0;
  for (const ref of activePendingStoreRefs) {
    const alive = ref.deref();
    if (!alive) {
      activePendingStoreRefs.delete(ref);
      continue;
    }
    const map = pendingResumeHandoffs.get(alive);
    if (!map || map.size === 0) {
      activePendingStoreRefs.delete(ref);
      continue;
    }
    if (map.has(key)) {
      matched = map;
      matchCount += 1;
    }
  }
  // Never cross-contaminate when multiple live DaemonStore instances hold the same (spaceId, turnId) without explicit store.
  return matchCount === 1 ? matched : null;
}

function makeCursorArtifactId(spaceId: string, viewerActorId: string, conversationId: string): string {
  const digest = crypto.createHash("sha256").update(`${spaceId}\0${viewerActorId}\0${conversationId}`, "utf8").digest("hex");
  return `space_handoff_${digest.slice(0, 24)}`;
}

function loadCursorState(
  deps: SpaceActivityDeps,
  space: Space,
  viewerActorId: string,
  conversationId: string,
): SpaceHandoffCursorState | null {
  try {
    assertArtifactsDirIntegrity(deps.dataDir, space.compartmentId);
    const raw = deps.envelopeStore.loadCompartmentArtifact<unknown>(
      space.compartmentId,
      "sessions",
      makeCursorArtifactId(space.id, viewerActorId, conversationId),
    );
    if (!raw) return null;
    const parsed = SpaceHandoffCursorStateSchema.safeParse(raw);
    if (!parsed.success) return null;
    const st = parsed.data;
    if (
      st.spaceId !== space.id ||
      st.compartmentId !== space.compartmentId ||
      st.conversationId !== conversationId ||
      st.viewerActorId !== viewerActorId
    ) {
      return null;
    }
    return st;
  } catch {
    return null;
  }
}

function persistCursorState(deps: SpaceActivityDeps, space: Space, state: SpaceHandoffCursorState): void {
  const liveSpace = deps.store.getSpace(space.id);
  if (!liveSpace || liveSpace.compartmentId !== space.compartmentId) return;
  if (isSpaceCompartmentShredded(deps, liveSpace) || liveSpace.lifecycleState === "archived" || liveSpace.status === "dropped") {
    return;
  }
  try {
    assertArtifactsDirIntegrity(deps.dataDir, liveSpace.compartmentId);
    const entries = Object.entries(state.ackedSubtaskRuns);
    const boundedAcked =
      entries.length > MAX_ACKED_SUBTASK_ENTRIES
        ? Object.fromEntries(entries.sort((a, b) => b[1].updatedAtMs - a[1].updatedAtMs).slice(0, MAX_ACKED_SUBTASK_ENTRIES))
        : state.ackedSubtaskRuns;
    const cleanState = SpaceHandoffCursorStateSchema.parse({
      ...state,
      ackedSubtaskRuns: boundedAcked,
      updatedAtMs: typeof deps.nowMs === "function" ? deps.nowMs() : Date.now(),
    });
    deps.envelopeStore.saveCompartmentArtifact(
      liveSpace.compartmentId,
      "sessions",
      makeCursorArtifactId(liveSpace.id, cleanState.viewerActorId, cleanState.conversationId),
      cleanState,
      cleanState.updatedAtMs,
    );
  } catch {
    /* fail-closed on shred/lock/integrity errors */
  }
}

function isInitialWorkspaceAction(action: string): boolean {
  if (INITIAL_HANDOFF_EXACT_ACTIONS.has(action)) return true;
  return INITIAL_HANDOFF_ACTION_PREFIXES.some((p) => action.startsWith(p));
}

function parseCapturedBasis(rawJson: string): RunBasisSnapshot | null {
  try {
    const parsed = JSON.parse(rawJson) as RunBasisSnapshot;
    return parsed && typeof parsed === "object" && typeof parsed.authorityEpoch === "number" ? parsed : null;
  } catch {
    return null;
  }
}

function collectTerminalSubtaskNotices(params: {
  readonly deps: SpaceActivityDeps;
  readonly space: Space;
  readonly viewerActorId: string;
  readonly isHumanViewer: boolean;
  readonly cursorState: SpaceHandoffCursorState | null;
  readonly resumeMode: boolean;
  readonly snapshotCreatedAtMs?: number;
  readonly redact: (raw: string, maxLen?: number) => string;
}): { readonly notices: SubtaskHandoffNotice[]; readonly nextAcked: Record<string, { status: string; updatedAtMs: number; latestRoundIndex: number }> } {
  const { deps, space, viewerActorId, isHumanViewer, cursorState, resumeMode, snapshotCreatedAtMs, redact } = params;
  const nextAcked: Record<string, { status: string; updatedAtMs: number; latestRoundIndex: number }> = {
    ...(cursorState?.ackedSubtaskRuns ?? {}),
  };
  if (
    deps.enableDetachedRuns !== true ||
    !isHumanViewer ||
    space.spaceKind !== "personal" ||
    !isIdentifiedHumanOwner(viewerActorId)
  ) {
    return { notices: [], nextAcked };
  }

  const excluded = deps.store.collectExcludedState();
  const runs = deps.store.collaborations.listRunsBySpace(space.id, {
    excludedBotIds: excluded.botIds,
    excludedCompartmentIds: excluded.compartmentIds,
  });

  const notices: SubtaskHandoffNotice[] = [];
  for (const bundle of runs) {
    if (bundle.run.recipeTag !== ASYNC_SUBTASK_RECIPE_TAG) continue;
    const normInit = normalizeCanonicalActorString(bundle.run.initiatorActor).actorId ?? bundle.run.initiatorActor;
    if (normInit !== viewerActorId) continue;
    if (!TERMINAL_SUBTASK_STATUSES.has(bundle.run.status)) continue;
    if (isCompartmentShreddedAnywhere(deps, bundle.run.compartmentId)) continue;

    let participantShredded = false;
    for (const p of bundle.participants) {
      if (isCompartmentShreddedAnywhere(deps, p.botCompartmentId)) {
        participantShredded = true;
        break;
      }
      if (
        isIndependentSubtaskParticipant({
          recipeTag: bundle.run.recipeTag,
          spaceCompartmentId: bundle.run.compartmentId,
          participant: p,
          runBasisJson: bundle.runBasisJson,
        })
      ) {
        continue;
      }
      const bot = deps.store.bots.getBot(p.botId);
      if (!bot || isBotCompartmentShredded(deps, bot)) {
        participantShredded = true;
        break;
      }
    }
    if (participantShredded) continue;

    const latestRound = bundle.rounds.length > 0 ? bundle.rounds[bundle.rounds.length - 1]! : null;
    const latestRoundIndex = latestRound?.roundIndex ?? 0;
    const stamp = { status: bundle.run.status, updatedAtMs: bundle.run.updatedAtMs, latestRoundIndex };
    const prior = cursorState?.ackedSubtaskRuns[bundle.run.id];
    if (prior && prior.status === stamp.status && prior.updatedAtMs === stamp.updatedAtMs && prior.latestRoundIndex === stamp.latestRoundIndex) {
      continue;
    }
    if (cursorState === null && resumeMode && snapshotCreatedAtMs !== undefined) {
      const settledTs = bundle.run.completedAtMs ?? bundle.run.updatedAtMs;
      if (settledTs <= snapshotCreatedAtMs) {
        nextAcked[bundle.run.id] = stamp;
        continue;
      }
    }

    const basis = parseCapturedBasis(bundle.runBasisJson);
    const basisValid = basis ? validateRunBasis(deps, basis).ok : false;
    const revokedOrCancelled =
      bundle.run.status === "revoked_by_epoch" || bundle.run.status === "cancelled" || !basisValid;

    let freshnessStatus: "current" | "stale" | "unknown" = "unknown";
    const driftedTargets: string[] = [];
    if (!revokedOrCancelled && deps.noteStore) {
      try {
        const freshness = inspectCollaborationBaselineFreshness(
          deps as unknown as RouteSafeDaemonDeps,
          space,
          bundle.run.id,
          (t) => redact(t, 120),
        );
        freshnessStatus = freshness.freshnessStatus;
        for (const n of freshness.staleNotes) {
          driftedTargets.push(`note:${n.title}(v${n.baselineRevision}->${n.deleted ? "deleted" : `v${n.currentRevision}`})`);
        }
        for (const f of freshness.staleFiles) {
          driftedTargets.push(`file:${f.path}(${f.deleted ? "deleted" : "modified"})`);
        }
      } catch {
        freshnessStatus = "unknown";
      }
    }

    if (notices.length >= MAX_HANDOFF_SUBTASKS) continue;
    nextAcked[bundle.run.id] = stamp;
    notices.push({
      runId: bundle.run.id,
      goal: redact(bundle.run.goal, 96),
      status: bundle.run.status,
      executor: latestRound?.harness ?? bundle.participants[0]?.harness ?? "unknown",
      latestRoundIndex,
      evidenceCount: latestRound?.evidenceBundle.length ?? 0,
      evidenceAccepted: latestRound ? latestRound.evidenceAccepted : null,
      disagreementCount: bundle.run.disagreements.length,
      revokedOrCancelled,
      freshnessStatus,
      driftedTargets: driftedTargets.slice(0, 4).map((t) => redact(t, 120)),
      stamp,
    });
  }

  return { notices, nextAcked };
}

function formatActivityLine(item: SpaceActivityEntry): string {
  const actorDesc = item.actor.actorId
    ? item.actor.actorId.startsWith(`${item.actor.kind}:`)
      ? item.actor.actorId
      : `${item.actor.kind}:${item.actor.actorId}`
    : item.actor.kind === "unknown"
      ? "unknown"
      : `${item.actor.kind}(${item.actor.certainty})`;
  const labelPart = item.target.label ? ` "${item.target.label}"` : "";
  const verPart =
    item.target.observedVersion && item.target.currentVersion && item.target.observedVersion !== item.target.currentVersion
      ? `${item.target.observedVersion}->${item.target.currentVersion}${item.target.superseded ? ",superseded" : ""}`
      : (item.target.observedVersion ?? item.target.currentVersion ?? item.target.currentState ?? "");
  const annPart =
    item.linkedAnnotations.length > 0
      ? ` annotations=[${item.linkedAnnotations
          .slice(0, 3)
          .map((a) => `${a.kind}${a.label ? `:"${a.label}"` : ""}`)
          .join("; ")}]`
      : "";
  return `- [c=${item.cursor ?? "?"}] ${item.action} ${item.target.kind}:${item.target.id}${labelPart} (${verPart ? `${verPart}, ` : ""}outcome=${item.outcome}, actor=${actorDesc})${annPart}`;
}

/**
 * Prepares an authorization-filtered, per-conversation independent-cursor handoff block for turn start
 * or resume. Does NOT advance the persisted watermark until `commit()` is invoked after successful settlement.
 */
export function prepareSpaceActivityHandoff(params: PrepareSpaceActivityHandoffParams): PreparedSpaceActivityHandoff {
  const noop: PreparedSpaceActivityHandoff = {
    active: false,
    promptBlock: "",
    activityCount: 0,
    subtaskCount: 0,
    reconcileRequired: false,
    commit: () => {},
  };

  const access = resolveSpaceActivityAccess(params.deps, params.auth, params.space, {
    explicitBot: params.bot ?? null,
    includeArchived: false,
    preAttenuatedMemoryCtx: params.memoryCtx ?? null,
  });
  if (!access.ok) return noop;

  const liveSpace = access.liveSpace;
  const canonicalViewerActorId =
    normalizeCanonicalActorString(access.viewer.actorId).actorId ?? access.viewer.actorId;
  const cursorState =
    loadCursorState(params.deps, liveSpace, canonicalViewerActorId, params.conversationId) ??
    (canonicalViewerActorId !== access.viewer.actorId
      ? loadCursorState(params.deps, liveSpace, access.viewer.actorId, params.conversationId)
      : null);
  const resumeMode = params.resumeMode === true;

  const viewRes = buildSpaceActivityView(params.deps, params.auth, liveSpace, {
    ...(cursorState !== null
      ? { afterCursor: cursorState.lastActivityCursor, window: "forward" as const, knownAuthorityEpoch: cursorState.lastAuthorityEpoch }
      : { window: "latest" as const }),
    limit: cursorState !== null ? 20 : 12,
    includeAnnotations: access.isHumanViewer,
    includeArchived: false,
    explicitBot: params.bot ?? null,
    compactForAgent: true,
    extraRedactor: params.extraRedactor,
    preAttenuatedMemoryCtx: params.memoryCtx ?? null,
  });
  if (!viewRes.ok) return noop;
  const view = viewRes.view;

  // On resume, collect the fiber's own batchId & preassigned effectIds so Phase 1's own settlement never self-echoes.
  let excludeBatchId: string | null = null;
  const excludeEffectIds = new Set<string>();
  if (resumeMode && params.excludeFiberId) {
    try {
      const rawFib = params.deps.envelopeStore.loadCompartmentArtifact<unknown>(
        liveSpace.compartmentId,
        "sessions",
        `s2_fiber_${params.excludeFiberId}`,
      );
      const parsedFib = S2SuspendedFiberStateSchema.safeParse(rawFib);
      if (parsedFib.success) {
        if (parsedFib.data.effectId) excludeEffectIds.add(parsedFib.data.effectId);
        if (parsedFib.data.batchId) {
          excludeBatchId = parsedFib.data.batchId;
          const rawBatch = params.deps.envelopeStore.loadCompartmentArtifact<unknown>(
            liveSpace.compartmentId,
            "sessions",
            `batch_${parsedFib.data.batchId}`,
          );
          const parsedBatch = BatchCoEditManifestSchema.safeParse(rawBatch);
          if (parsedBatch.success) {
            for (const f of parsedBatch.data.files) excludeEffectIds.add(f.preassignedEffectId);
          }
        }
      }
    } catch { /* best-effort */ }
  }

  const isSameConversationFiber = (fiberId: string | null): boolean => {
    if (!fiberId) return false;
    try {
      const rawFib = params.deps.envelopeStore.loadCompartmentArtifact<unknown>(
        liveSpace.compartmentId,
        "sessions",
        `s2_fiber_${fiberId}`,
      );
      const parsedFib = S2SuspendedFiberStateSchema.safeParse(rawFib);
      if (!parsedFib.success) return false;
      if (parsedFib.data.conversationId === params.conversationId) return true;
      if (parsedFib.data.turnId) {
        const turn = params.deps.store.getChatTurnById(liveSpace.id, parsedFib.data.turnId);
        if (turn && turn.conversationId === params.conversationId) return true;
      }
    } catch { /* keep non-self */ }
    return false;
  };

  // Filter out self-echo events (this conversation's own chat turns and this conversation's own fiber suspend/resume settlement).
  const filteredItems = view.items.filter((item) => {
    if (item.action === "runtime.turn") {
      try {
        const turn = params.deps.store.getChatTurnById(liveSpace.id, item.target.id);
        if (turn && turn.conversationId === params.conversationId) return false;
      } catch { /* keep non-self */ }
    }
    if ((item.action === "s2.fiber_suspended" || item.action === "s2.fiber_resumed") && isSameConversationFiber(item.runRef.fiberId)) {
      return false;
    }
    if (resumeMode) {
      if (params.excludeFiberId && item.runRef.fiberId === params.excludeFiberId) return false;
      if (excludeBatchId && item.runRef.batchId === excludeBatchId) return false;
      if (item.runRef.effectId && excludeEffectIds.has(item.runRef.effectId)) return false;
      if (
        params.excludeRunId &&
        item.runRef.runId === params.excludeRunId &&
        (item.action === "s2.fiber_resumed" ||
          item.action === "batch_coedit.committed" ||
          item.action === "s2.fiber_suspended" ||
          item.action === "s2.run_started")
      ) {
        return false;
      }
      if (cursorState === null && params.snapshotCreatedAtMs !== undefined && item.occurredAtMs <= params.snapshotCreatedAtMs) {
        return false;
      }
    }
    if (cursorState === null && !isInitialWorkspaceAction(item.action)) {
      return false;
    }
    return true;
  });

  const sanitizer = createSpaceActivitySanitizer(params.deps, params.auth, liveSpace, params.extraRedactor);
  const { notices: subtaskNotices, nextAcked } = collectTerminalSubtaskNotices({
    deps: params.deps,
    space: liveSpace,
    viewerActorId: canonicalViewerActorId,
    isHumanViewer: access.isHumanViewer,
    cursorState,
    resumeMode,
    snapshotCreatedAtMs: params.snapshotCreatedAtMs,
    redact: sanitizer.redactText,
  });

  // Never jump the watermark past events appended concurrently while this turn is in flight:
  // commit strictly `view.cursor.nextCursor` (the exact observed snapshot bound).
  const nextState: SpaceHandoffCursorState = {
    version: 1,
    spaceId: liveSpace.id,
    compartmentId: liveSpace.compartmentId,
    conversationId: params.conversationId,
    viewerActorId: canonicalViewerActorId,
    lastActivityCursor: view.cursor.nextCursor,
    lastAuthorityEpoch: view.authorityEpoch,
    ackedSubtaskRuns: nextAcked,
    updatedAtMs: typeof params.deps.nowMs === "function" ? params.deps.nowMs() : Date.now(),
  };

  let committed = false;
  const commit = () => {
    if (committed) return;
    committed = true;
    persistCursorState(params.deps, liveSpace, nextState);
  };

  if (params.pendingTurnKey) {
    const key = makePendingKey(liveSpace.id, params.pendingTurnKey);
    const storePending = getOrCreateStorePendingHandoffs(params.deps.store);
    if (storePending.size >= MAX_PENDING_RESUME_HANDOFFS) {
      const oldest = storePending.keys().next().value;
      if (oldest !== undefined) storePending.delete(oldest);
    }
    storePending.set(key, { commit });
  }

  const displayedItems = filteredItems.slice(-MAX_HANDOFF_ACTIVITY_ITEMS);
  const shouldEmit = displayedItems.length > 0 || subtaskNotices.length > 0 || view.cursor.reconcileRequired;
  if (!shouldEmit) {
    return { active: true, promptBlock: "", activityCount: 0, subtaskCount: 0, reconcileRequired: false, commit };
  }

  const frags = (params.promptFragments ?? DEFAULT_S2_PROMPT_FRAGMENTS).spaceHandoff;
  const lines: string[] = [frags.header, frags.guidance];
  if (view.cursor.reconcileRequired) lines.push(frags.reconcileNotice);

  if (displayedItems.length > 0) {
    lines.push(
      renderSafePromptTemplate(frags.activityHeading, {
        fromCursor: cursorState?.lastActivityCursor ?? 0,
        toCursor: view.cursor.nextCursor,
      }),
    );
    if (filteredItems.length > displayedItems.length || view.cursor.hasMore) {
      const omitted = Math.max(0, filteredItems.length - displayedItems.length);
      lines.push(
        `- (${omitted > 0 ? `+${omitted} earlier changes` : "additional changes"} omitted; inspect full range via doc_catalog(includeActivity=true, activityAfterCursor=${cursorState?.lastActivityCursor ?? 0}).)`,
      );
    }
    for (const item of displayedItems) lines.push(formatActivityLine(item));
  }

  if (subtaskNotices.length > 0) {
    lines.push(frags.subtasksHeading);
    for (const st of subtaskNotices) {
      let suffix = "";
      if (st.revokedOrCancelled) {
        suffix += frags.subtaskRevokedSuffix;
      } else if (st.freshnessStatus === "stale") {
        suffix += renderSafePromptTemplate(frags.subtaskStaleSuffix, {
          driftedTargets: st.driftedTargets.join(", ") || "workspace",
        });
      } else if (st.freshnessStatus === "unknown") {
        suffix += frags.subtaskUnknownBasisSuffix;
      }
      if (st.disagreementCount > 0) {
        suffix += renderSafePromptTemplate(frags.subtaskDisagreementsSuffix, { count: st.disagreementCount });
      }
      lines.push(
        `- subtask runId=${st.runId} "${st.goal}" (status=${st.status}, executor=${st.executor}, round=${st.latestRoundIndex}, evidence=${st.evidenceCount}${st.evidenceAccepted !== null ? `, accepted=${st.evidenceAccepted}` : ""})${suffix}`,
      );
    }
  }

  if (view.currentProgress.pendingApprovals.length > 0 || view.currentProgress.unverifiedEffects.length > 0) {
    lines.push(
      `Live unverified/pending state: pendingApprovals=${view.currentProgress.pendingApprovals.length}, unverifiedEffects=${view.currentProgress.unverifiedEffects.length}.`,
    );
  }

  const promptBlock = lines.join("\n");
  if (params.appendTo && promptBlock) params.appendTo.push(promptBlock);
  return {
    active: true,
    promptBlock,
    activityCount: displayedItems.length,
    subtaskCount: subtaskNotices.length,
    reconcileRequired: view.cursor.reconcileRequired,
    commit,
  };
}

/** Commits a staged resume handoff cursor strictly when Phase 2 settles cleanly, isolated per DaemonStore instance. */
export function commitPendingSpaceActivityHandoff(
  spaceId: string,
  turnId: string,
  store?: object | null,
): void {
  const key = makePendingKey(spaceId, turnId);
  const storePending = resolvePendingHandoffMap(key, store);
  if (!storePending) return;
  const pending = storePending.get(key);
  if (!pending) return;
  storePending.delete(key);
  pending.commit();
}

/** Discards a staged resume handoff entry without advancing persisted cursor so retries re-read missed deltas. */
export function discardPendingSpaceActivityHandoff(
  spaceId: string,
  turnId: string,
  store?: object | null,
): void {
  const key = makePendingKey(spaceId, turnId);
  const storePending = resolvePendingHandoffMap(key, store);
  if (!storePending) return;
  storePending.delete(key);
}
